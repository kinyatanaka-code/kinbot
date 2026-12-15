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
//     いつもの「かけるリストに追加」（mcBalesHandoff）で選んだ人に付ける。（手持ちの件数の上限は 2026-12-10 になくした）
//     作ったその場で MOCHICALL のリードにもする（mccall.js handToCall。2026-12-15 から。前は「かける」を開くまで無く、検索に出なかった）。
//     「かける」を開いたときは、今日の分の行から同じリードを使う（mccall.js syncToday）ので、そこから先は今までと同じ
//   ・はじくもの：会社名でない名前（テスト・ロープレ）、アプローチ禁止（SF の Ban_Type__c と手動の名簿・企業リストのシート）、
//     MOCHICALL にもうある会社（会社名＋電話・メール・Web の鍵）、手で作ったリストにもうある会社（会社名の形か電話が同じ）
//   ・はじけなかった（禁止のシートに当たった・手持ちがいっぱい）ときは、作った行を取り消す（だれにも渡っていない行だけ）
//   ・アプローチ禁止は「疑い」として当たった相手を見せ、人が確かめて「作る」を押したら作る（2026-12-08 福井さん「確認してOKならリードを作れて、かけられるように」）。
//     OK にした禁止は MOCHICALL だけの例外（server/mcbanok.js）に残すので、かける画面・今日の分でも止まらない
// 人が押したときだけ動く（定期処理は足さない）。AI・有料の API・SF は呼ばない
import { mcBalesHandAdd, mcBalesHandDrop, mcBalesHandNg, mcBalesHandoff, loadApproachBans, approachBanHitSync, MC_HAND_KEY } from "./db.js";
import { balesMemoClear } from "./mcbalescache.js";
import { isJunkCompany } from "./mcjunk.js";
import { writeAudit } from "./mcaudit.js";
import { loadBanOk, banOkSync, banSig, addBanOk } from "./mcbanok.js";

// 画面に出す「当たった禁止」（どの名簿の・どの会社に・何で当たったか）
const BAN_SRC = { sf: "SF のアプローチ禁止", manual: "kinbot で手入力した禁止", sheet: "企業リストのシート" };
const BAN_BY = { tel: "電話番号", co: "会社名", cl: "会社名（書き方をそろえた形）", lead: "SF のリード" };
const banShow = (h) => ({ company: String(h.company || ""), reason: String(h.reason || ""), source: BAN_SRC[h.source] || String(h.source || ""), by: BAN_BY[h.by] || String(h.by || "") });

const MAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const one = (v, n) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, n);
import { digitsOnly as digits } from "./mcmodel_text.js";   // 数字だけにする入口は mcmodel_text.js

// 画面から届いた値を、リスト管理の行（Bales と同じ項目名）にする。足りない・おかしい値は、直し方の分かる言葉で返す
export function leadRowOf(b = {}, { by = "", now = new Date() } = {}) {
  const company = one(b.company, 200), phone = one(b.phone, 40), email = one(b.email, 200).toLowerCase(), url = one(b.url, 300);
  if (!company) return { error: "会社名を入れてください" };
  //   電話番号が分からず、メールアドレスだけ分かっている会社もある（2026-12-15 福井さん「電話なしでもメールがあればリードを作れるように」）。
  //   メールがあれば電話は空でもよい。入れた電話はこれまでどおり桁数を確かめる（書き間違いのまま作らないため）
  const pd = digits(phone).length;
  if (pd ? pd < 9 || pd > 13 : !email) return { error: pd ? "電話番号を入れてください（市外局番から、9〜13けたの数字。ハイフンはあってもなくても大丈夫です）"
    : "電話番号かメールアドレスのどちらかを入れてください（電話番号は市外局番から、9〜13けたの数字）" };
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
export function registerMcLeadNew(app, { adminOnly, me, dupHit, dupText, companyKey, toCall = null }) {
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
    //   当たっても「疑い」として当たった相手を見せ、人が確かめて OK（banOk）なら作る（2026-12-08 福井さん）。
    //   OK にした禁止は MOCHICALL の例外（server/mcbanok.js）に残し、かける画面・今日の分でも止めない。前に OK にした禁止はもう聞かない
    const conf = new Set(Array.isArray(b.banOk) ? b.banOk.map(String) : []);
    await loadBanOk().catch((e) => console.warn("[mcleadnew] 禁止の例外が読めません（例外なしで確かめます）", e.message));
    const phones = [d.companyTel1, d.personalTel].filter(Boolean);
    const bans = [];
    //   判定は最初の1件しか返さないので、会社名だけ・電話ごとにも当てて、当たった禁止を全部見せる（確かめていない禁止を残さないため）
    for (const x of [{ company: d.companyName }, ...phones.map((phone) => ({ phone }))]) {
      const h = approachBanHitSync(x);
      if (h && !banOkSync({ company: d.companyName, phones }, h) && !bans.some((y) => banSig(y) === banSig(h))) bans.push(h);
    }
    if (bans.length && !conf.has("ban")) return res.status(409).json({ error: `「${d.companyName}」はアプローチ禁止の名簿に当たりました。別の会社か確かめてください`, banSuspect: { kind: "ban", items: bans.map(banShow) } });
    if (conf.size) d.banOk = { by, at: new Date().toISOString(), ban: bans.map(banShow), sheet: conf.has("sheet") };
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
        //   確かめて OK にした行は印が付かない（db.js mcBalesNgSet）。付いたら、まだ確かめていないので当たった相手を見せる
        if (await mcBalesHandNg(r.rowKey)) return res.status(409).json({ error: `「${d.companyName}」はアプローチ禁止企業（企業リストのシート）に当たりました。別の会社か確かめてください`,
          banSuspect: { kind: "sheet", items: [{ company: d.companyName, reason: "企業リストのシート（②企業リスト_All）に同じ会社名があります", source: BAN_SRC.sheet, by: BAN_BY.co }] } });
      }
      //   人に渡す前に例外を残す（残せなかったら作らない。残さずに渡すと、かける画面で止まって電話できないため）
      if (bans.length && !(await addBanOk({ company: d.companyName, phones, bans, by, note: `リスト管理でリードを作るときに確認（${r.rowKey}）` }))) throw new Error("禁止の例外を残せませんでした");
      const h = await mcBalesHandoff([row], member, { email: memberEmail, by, stage: "lead-new" });   // 作ったばかりの会社は流れの判定がまだなので、関所で弾かれることがある（refused。2026-12-15）
      if (!Number(h.n || 0)) {
        if (h.over) return res.status(409).json({ error: `${member} さんの手持ちは ${Number(h.hold || 0).toLocaleString()}件で、上限 ${h.cap || 300}件に届いているため作っていません。先に手持ちを減らすか、ほかの人を選んでください`, full: true });
        return res.status(500).json({ error: "作ったリードを、かけるリストに入れられませんでした。もう一度押してください" });
      }
      ok = true;
      //   その場で MOCHICALL のリードにもする（担当の人が「かける」を開く前でも、探してかける・検索に出るように。2026-12-15 福井さん）。
      //   入れられなくても作ったことは取り消さない（開いたときの今日の分の移しで、あとから入る）
      const leadId = toCall ? await toCall({ listKey: r.listKey, rowKey: r.rowKey, email: memberEmail }).catch((e) => { console.warn("[mcleadnew] MOCHICALL のリードにできませんでした（開いたときに入ります）", r.rowKey, e.message); return null; }) : null;
      balesMemoClear();   // 生リードの件数・メンバー別の数を数え直させる
      writeAudit({ actor: req.impersonatorFrom || by, asUser: by, source: "web", method: "POST", path: req.path, action: "リスト管理でリードを作った", target: d.companyName,
        params: { member, row: r.rowKey, today: h.today || 0, ...(d.banOk ? { banOk: { ban: d.banOk.ban, sheet: d.banOk.sheet } } : {}) }, status: 200, ok: true });
      console.log(`[mcleadnew] リードを作りました：${d.companyName}（${r.rowKey}）→ ${member} のかけるリスト（${h.today ? "すぐ足した" : "次に作るときから入る"}）by ${by}`);
      res.json({ ok: true, listKey: r.listKey, rowKey: r.rowKey, member, today: Number(h.today || 0), company: d.companyName, leadId: leadId || null });
    } finally {
      //   入れられなかった行は残さない（だれの担当でもない、手で作ったリストの行だけ消す）
      if (!ok) await mcBalesHandDrop(r.rowKey).catch((e) => console.error("[mcleadnew] 作りかけの行を消せませんでした", r.rowKey, e.message));
    }
  }));
}
export { MC_HAND_KEY };
