// リスト管理から、リードを1社ずつ作る（2026-12-08 福井さん「リスト管理からリード追加作成機能を実装して」）
//
// なぜ作ったか：
//   今までは、すでにあるリードを SF・BALES・SHOBO・CSV から持ってくる作りしかなく、
//   電話で知った会社・紹介された会社などを1社だけ足したいときに、CSV を作って取り込むしかなかった。
//
// 決め（福井さん 2026-12-08）：
//   ・作る先は MOCHICALL だけ。SF にはリードを作らない（SF への書き込みは増やさない）
//   ・作ったリードは、選んだ人のかけるリストに入れる（その人の担当にして、今日の分にも足す）
//
// 作り：
//   ・リスト管理の生リード「手で作ったリード」（server/db.js mcBalesHandAdd）に1行足し、
//     いつもの「かけるリストに追加」（mcBalesHandoff）で選んだ人に付ける。手持ち300件の上限もそこで守る。
//     「かける」を開いたとき、今日の分の行から MOCHICALL のリードが作られる（mccall.js syncToday）ので、そこから先は今までと同じ
//   ・はじくもの：会社名でない名前（テスト・ロープレ）、アプローチ禁止（SF の Ban_Type__c と手動の名簿・企業リストのシート）、
//     MOCHICALL にもうある会社（会社名＋電話・メール・Web の鍵）、手で作ったリストにもうある会社（会社名の形か電話が同じ）
//   ・はじけなかった（禁止のシートに当たった・手持ちがいっぱい）ときは、作った行を取り消す（だれにも渡っていない行だけ）
// 人が押したときだけ動く（定期処理は足さない）。AI・有料の API・SF は呼ばない
import { mcBalesHandAdd, mcBalesHandDrop, mcBalesHandNg, mcBalesHandoff, loadApproachBans, approachBanHitSync, MC_HAND_KEY } from "./db.js";
import { balesMemoClear } from "./mcbalescache.js";
import { isJunkCompany } from "./mcjunk.js";
import { writeAudit } from "./mcaudit.js";

const MAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const one = (v, n) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, n);
const digits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");

// 画面から届いた値を、リスト管理の行（Bales と同じ項目名）にする。足りない・おかしい値は、直し方の分かる言葉で返す
export function leadRowOf(b = {}, { by = "", now = new Date() } = {}) {
  const company = one(b.company, 200), phone = one(b.phone, 40), email = one(b.email, 200).toLowerCase(), url = one(b.url, 300);
  if (!company) return { error: "会社名を入れてください" };
  if (digits(phone).length < 9 || digits(phone).length > 13) return { error: "電話番号を入れてください（市外局番から、9〜13けたの数字。ハイフンはあってもなくても大丈夫です）" };
  if (email && !MAIL_RE.test(email)) return { error: "メールアドレスの形が正しくありません（例：taro@example.co.jp）。分からなければ空のままにしてください" };
  if (url && !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(url)) return { error: "会社 URL の形が正しくありません（例：https://example.co.jp）。分からなければ空のままにしてください" };
  const src = one(b.leadSource, 80) || "手入力";
  const d = { companyName: company, companyTel1: phone, targetName: one(b.person, 100), position: one(b.title, 100), department: one(b.dept, 100), personalTel: one(b.personalTel, 40),
    email, companyAddress: one(b.address, 300), companyUrl: url, businessCategory: one(b.industry, 100), leadSource: src, "leadSources.0.name": src,
    memo: String(b.memo == null ? "" : b.memo).trim().slice(0, 1000), createdBy: by, createdAt: now.toISOString() };
  for (const k of Object.keys(d)) if (d[k] === "") delete d[k];
  return { d };
}

// 手で作ったリストに、同じ会社がもうあるか（会社名の形が同じ、または電話の数字が同じ）
export function sameIn(rows, d, companyKey) {
  const ck = companyKey(d.companyName), ph = digits(d.companyTel1).slice(-10);
  return rows.find((r) => (ck.length >= 2 && companyKey(r.company) === ck) || (ph.length >= 9 && digits(r.phone).slice(-10) === ph)) || null;
}

// ctx：mccall.js の道具（adminOnly・me・dupHit・dupText・companyKey）。mccall.js を読み込むと輪になるので、受け取って使う
export function registerMcLeadNew(app, { adminOnly, me, dupHit, dupText, companyKey }) {
  app.post("/api/mccall/lead-new", adminOnly(async (req, res) => {
    const b = req.body || {};
    const member = one(b.member, 80), memberEmail = one(b.memberEmail, 200).toLowerCase();
    if (!member) return res.status(400).json({ error: "だれのかけるリストに入れるかを選んでください" });
    const by = me(req);
    const { d, error } = leadRowOf(b, { by });
    if (error) return res.status(400).json({ error });
    if (isJunkCompany(d.companyName)) return res.status(400).json({ error: `「${d.companyName}」は練習・試し用の名前に見えるので作れません。本当の会社名を入れてください` });
    // アプローチ禁止：名簿が読めないまま作ると禁止の会社が混ざるので、読めなければ止める（取り込みと同じ決まり）
    try { await loadApproachBans(); }
    catch (e) { console.error("[mcleadnew] アプローチ禁止の名簿が読めないため止めました", e.message); return res.status(503).json({ error: "アプローチ禁止の名簿を確かめられなかったので、作っていません。少し待ってからもう一度押してください" }); }
    if (approachBanHitSync({ company: d.companyName, phone: d.companyTel1 }) || (d.personalTel && approachBanHitSync({ company: d.companyName, phone: d.personalTel })))
      return res.status(400).json({ error: `「${d.companyName}」はアプローチ禁止の会社なので作れません` });
    // MOCHICALL にもうある会社（リードは MOCHICA 全体で1件だけ）
    const hit = await dupHit({ company: d.companyName, phone: d.companyTel1 }, d);
    if (hit) return res.status(409).json({ error: `もうある会社なので作っていません（${dupText(hit)}）。リスト管理の上の欄で会社名を探し、その会社を「かけるリストに追加」してください`, dup: true });
    const r = await mcBalesHandAdd(d, (rows) => sameIn(rows, d, companyKey));
    if (r.dup) return res.status(409).json({ error: `「${r.dup.company || "同じ電話番号の会社"}」を前に手で作っています（電話 ${r.dup.phone || "－"}）。リスト管理の上の欄で探し、その会社を「かけるリストに追加」してください`, dup: true });
    const row = { l: r.listKey, k: r.rowKey };
    let ok = false;
    try {
      // 企業リストのシート（②企業リスト_All）のアプローチ禁止は、行に印を付ける形でしか確かめられないので、入れてから見る
      if (globalThis.__mcNgApply) {
        await globalThis.__mcNgApply(r.listKey);
        if (await mcBalesHandNg(r.rowKey)) return res.status(400).json({ error: `「${d.companyName}」はアプローチ禁止企業（企業リスト）に入っているので作れません` });
      }
      const h = await mcBalesHandoff([row], member, { email: memberEmail, by });
      if (!Number(h.n || 0)) {
        if (h.over) return res.status(409).json({ error: `${member} さんの手持ちは ${Number(h.hold || 0).toLocaleString()}件で、上限 ${h.cap || 300}件に届いているため作っていません。先に手持ちを減らすか、ほかの人を選んでください`, full: true });
        return res.status(500).json({ error: "作ったリードを、かけるリストに入れられませんでした。もう一度押してください" });
      }
      ok = true;
      balesMemoClear();   // 生リードの件数・メンバー別の数を数え直させる
      writeAudit({ actor: req.impersonatorFrom || by, asUser: by, source: "web", method: "POST", path: req.path, action: "リスト管理でリードを作った", target: d.companyName,
        params: { member, row: r.rowKey, today: h.today || 0 }, status: 200, ok: true });
      console.log(`[mcleadnew] リードを作りました：${d.companyName}（${r.rowKey}）→ ${member} のかけるリスト（今日の分${h.today ? "に足した" : "は次に作るときから"}）by ${by}`);
      res.json({ ok: true, listKey: r.listKey, rowKey: r.rowKey, member, today: Number(h.today || 0), company: d.companyName });
    } finally {
      //   入れられなかった行は残さない（だれの担当でもない、手で作ったリストの行だけ消す）
      if (!ok) await mcBalesHandDrop(r.rowKey).catch((e) => console.error("[mcleadnew] 作りかけの行を消せませんでした", r.rowKey, e.message));
    }
  }));
}
export { MC_HAND_KEY };
