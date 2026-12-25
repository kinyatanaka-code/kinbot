// MOCHICALL：アポ禁（アプローチ禁止）の申請を、チームの社員に出して承認してもらう（2026-12-07 福井さん）
//   現場の声「アポ禁申請依頼を社員に出せるように」→「チームの社員にフォームを埋めて URL をチャットに送る形式」
//
// 流れ
//   1) インターン生が架電画面の「アポ禁を申請」を押し、理由とメモを送る（mc_ban_requests に残す）
//   2) 申請した人のチームの社員（MOCHICA のクローザー）に Chat で1通。申請を開く URL つき
//      チームが分からない・チームに社員がいないときは、見張り（mcwatch）と同じ送り先（管理者）に送る
//   3) URL を開いた社員・管理者が、中身を見て「承認」「却下」を押す。結果は申請した人に Chat で返す
//   4) 承認したときだけ、いまあるアポ禁の名簿への登録（addApproachBans）をそのまま呼ぶ。新しい禁止の判定は作らない
//
// 作りの決め
//   ・押した人だけが動かす。AI も有料 API も自動で回る処理も使わない（Chat は人が押したときの1通だけ）
//   ・禁止を付けるのは取り消しにくいので、承認できるのは「管理者」か「申請者のチームの社員」だけ（インターン生は承認できない）
//   ・同じリードに「申請中」があれば二重に出さない（部分ユニーク索引で、同時に押されても1件だけ）
import { dbPool, loadApproachBans } from "./db.js";
import { notifyPerson } from "./mcchat.js";
import { loadBanOk, addBanOk, leadBansAll, leadBanPhones, banShow } from "./mcbanok.js";

const P = () => dbPool();
export const BAN_REASONS = ["先方から断り", "取引NG", "競合", "その他"];
const MEMO_MAX = 200;

export async function ensureMcBan(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_ban_requests (
    id SERIAL PRIMARY KEY, lead_id INT, company TEXT, phone TEXT, reason TEXT, memo TEXT,
    requester TEXT, team TEXT, status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT, decided_at TIMESTAMPTZ, note TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS mc_ban_requests_pending ON mc_ban_requests(lead_id) WHERE status = 'pending'`);
  await q(`CREATE INDEX IF NOT EXISTS mc_ban_requests_status ON mc_ban_requests(status, created_at DESC)`);
  // 逆向き：「アプローチ禁止に当たっているが、本当は禁止ではない」の確認依頼（2026-12-09 福井さん）。bans は頼んだときに当たっていた禁止（見るだけ）
  await q(`CREATE TABLE IF NOT EXISTS mc_ban_ok_requests (
    id SERIAL PRIMARY KEY, lead_id INT, company TEXT, phone TEXT, bans JSONB, memo TEXT,
    requester TEXT, team TEXT, status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT, decided_at TIMESTAMPTZ, note TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS mc_ban_ok_requests_pending ON mc_ban_ok_requests(lead_id) WHERE status = 'pending'`);
}

// 申請を受ける人：申請者と同じチームの、有効な MOCHICA のクローザー（申請者本人は除く）
export function teamEmployees(members, team, requester, teamOf) {
  if (!team) return [];
  const ms = members || [];
  return ms.filter((m) => m && m.email && m.active !== false && (m.businesses || []).includes("MOCHICA") && (m.roles || []).includes("closer")
    && teamOf(m, ms) === team && String(m.email).toLowerCase() !== requester)
    .map((m) => String(m.email).toLowerCase());
}

export function registerMcBan(app, { guard, isAdmin, me, nameMap, listMembers, teamOf, watchTo, banAdd, banHit, publicUrl }) {
  // 申請を受ける人と、承認できる人（同じ一覧）。チームの社員がいなければ見張りの送り先
  async function approversOf(reqRow) {
    const ms = await listMembers().catch(() => []);
    const emp = teamEmployees(ms, reqRow.team, String(reqRow.requester || "").toLowerCase(), teamOf);
    if (emp.length) return { to: emp, team: true };
    return { to: (await watchTo().catch(() => [])).map((e) => String(e).toLowerCase()), team: false };
  }
  const urlOf = (id) => `${(publicUrl && publicUrl()) || ""}/mochica.html#call/ban/${id}`;
  const view = (r, names) => ({ id: r.id, leadId: r.lead_id, company: r.company || "", phone: r.phone || "", reason: r.reason || "", memo: r.memo || "",
    requester: r.requester, requesterName: names.get(r.requester) || r.requester, team: r.team || "", status: r.status,
    decidedBy: r.decided_by ? names.get(r.decided_by) || r.decided_by : "", decidedAt: r.decided_at, note: r.note || "", at: r.created_at });

  // 申請を出す（インターン生を含め、ログインしている人なら誰でも）
  app.post("/api/mccall/ban-requests", guard(async (req, res) => {
    const b = req.body || {};
    const leadId = parseInt(b.leadId, 10);
    const reason = String(b.reason || "").trim();
    const memo = String(b.memo || "").trim().slice(0, MEMO_MAX);
    if (!leadId) return res.status(400).json({ error: "どの会社か分かりません。会社を開いてからもう一度押してください" });
    if (!BAN_REASONS.includes(reason)) return res.status(400).json({ error: `理由を選んでください（${BAN_REASONS.join("・")}）` });
    const lead = (await P().query(`SELECT id, company, phone, sf_lead_id FROM mc_call_leads WHERE id=$1`, [leadId])).rows[0];
    if (!lead) return res.status(404).json({ error: "この会社が見つかりません。画面を読み直してください" });
    if (await banHit(lead).catch(() => null)) return res.status(409).json({ error: "この会社はすでにアポ禁（アプローチ禁止）になっています", already: true });
    const u = me(req), names = await nameMap().catch(() => new Map()), ms = await listMembers().catch(() => []);
    const team = teamOf({ email: u, name: names.get(u) || "" }, ms) || "";
    let row;
    try {
      row = (await P().query(`INSERT INTO mc_ban_requests (lead_id, company, phone, reason, memo, requester, team) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [lead.id, lead.company || "", lead.phone || "", reason, memo, u, team])).rows[0];
    } catch (e) {
      if (e && e.code === "23505") return res.status(409).json({ error: "この会社は申請中です。社員の承認をお待ちください", pending: true });
      throw e;
    }
    // Chat：失敗しても申請は残る（申請した人に「届いていない」と伝え、直接伝えてもらう）
    const ap = await approversOf(row);
    const text = [`アポ禁の申請：${row.company}（${reason}）`, `${names.get(u) || u}さんから申請がありました。${memo ? `\n相手の言葉・メモ：${memo}` : ""}`, `承認・却下はこちら：${urlOf(row.id)}`].join("\n");
    let sent = 0;
    for (const e of ap.to) { const r = await notifyPerson(e, text).catch(() => null); if (r && r.ok) sent++; }
    console.log(`[mcban] アポ禁の申請 ${row.id}：${row.company}（${reason}）by ${u}・知らせ ${sent}/${ap.to.length}人（${ap.team ? "チームの社員" : "管理者"}）`);
    res.json({ ok: true, id: row.id, told: sent ? `${sent}人に Chat で知らせました` : "", warn: sent ? "" : "Chat で知らせられませんでした。社員に直接伝えてください", url: urlOf(row.id) });
  }));

  // 申請を開く（申請者・承認できる人だけ）
  async function load(req, res) {
    const id = parseInt(req.params.id, 10);
    const r = (await P().query(`SELECT * FROM mc_ban_requests WHERE id=$1`, [id])).rows[0];
    if (!r) { res.status(404).json({ error: "この申請は見つかりません" }); return null; }
    const u = me(req), ap = await approversOf(r);
    const canDecide = isAdmin(req) || ap.to.includes(u);
    if (!canDecide && u !== r.requester) { res.status(403).json({ error: "この申請を開けるのは、申請した人・チームの社員・管理者だけです" }); return null; }
    return { r, u, canDecide };
  }
  app.get("/api/mccall/ban-requests/:id", guard(async (req, res) => {
    const x = await load(req, res); if (!x) return;
    res.json({ ok: true, item: view(x.r, await nameMap().catch(() => new Map())), canDecide: x.canDecide && x.r.status === "pending" });
  }));

  // 承認・却下（承認できる人だけ。承認のときだけ、いまあるアポ禁の名簿に登録する）
  app.post("/api/mccall/ban-requests/:id/decide", guard(async (req, res) => {
    const x = await load(req, res); if (!x) return;
    const approve = String((req.body || {}).decision) === "approve";
    if (!approve && String((req.body || {}).decision) !== "reject") return res.status(400).json({ error: "承認か却下かを選んでください" });
    if (!x.canDecide) return res.status(403).json({ error: "承認・却下できるのは、申請した人のチームの社員と管理者だけです" });
    if (x.r.status !== "pending") return res.status(409).json({ error: `この申請はもう${x.r.status === "approved" ? "承認" : "却下"}されています` });
    const note = String((req.body || {}).note || "").trim().slice(0, MEMO_MAX);
    let ban = null;
    if (approve) {
      ban = await banAdd([{ company: x.r.company, phone: x.r.phone, reason: `アポ禁申請：${x.r.reason}${x.r.memo ? `（${x.r.memo}）` : ""}` }], x.u);
    }
    const st = approve ? "approved" : "rejected";
    const up = await P().query(`UPDATE mc_ban_requests SET status=$2, decided_by=$3, decided_at=now(), note=$4 WHERE id=$1 AND status='pending'`, [x.r.id, st, x.u, note]);
    if (!up.rowCount) return res.status(409).json({ error: "同じ時に、ほかの人が先に決めました。開き直してください" });
    const names = await nameMap().catch(() => new Map()), by = names.get(x.u) || x.u;
    const text = approve ? `アポ禁の申請を承認しました：${x.r.company}\n${by}さんが承認し、アポ禁（アプローチ禁止）の名簿に登録しました。この会社にはもうかかりません。`
      : `アポ禁の申請は却下されました：${x.r.company}\n${by}さんが却下しました。${note ? `\n理由：${note}` : ""}\n架電は続けられます。迷うときは直接聞いてください。`;
    const r = x.r.requester && x.r.requester !== x.u ? await notifyPerson(x.r.requester, text).catch(() => null) : null;
    console.log(`[mcban] アポ禁の申請 ${x.r.id}：${st}（${x.r.company}）by ${x.u}${approve ? `・名簿に ${ban && ban.added ? "追加" : "登録済み"}` : ""}`);
    res.json({ ok: true, result: st, ban, told: r && r.ok ? "申請した人に知らせました" : x.r.requester === x.u ? "" : "申請した人に Chat で知らせられませんでした" });
  }));

  // ---- 「禁止ではない」の確認依頼（2026-12-09 福井さん「アプローチ禁止企業で架けられない（実際にはアプローチ禁止ではないのに）。社員が確認して許可するフローを」） ----
  //   禁止の名簿は、会社名をそろえた形や電話の末尾で当てるので、名前が同じ・電話が同じだけの別の会社にも当たることがある
  //   （例：禁止はグループの別の会社）。これまで外せるのは管理者のリスト管理（mctransfer.js の ban-ok）だけで、架電する人は止まったままだった。
  //   流れはアポ禁の申請と同じ：架電する人が「なぜ禁止ではないと思うか」を書いて頼む → チームの社員（いなければ管理者）に Chat →
  //   社員が当たっている禁止を見比べて「許可」→ 例外の表（mcbanok.js の mc_ban_ok）に入り、MOCHICALL の中だけかけられる。
  //   効くのは許可したときに当たっていた禁止だけ（あとで別の禁止が付けばまた止まる）。kincall などほかの判定は変えない
  const okUrlOf = (id) => `${(publicUrl && publicUrl()) || ""}/mochica.html#call/banok/${id}`;
  // 顧客リストの会社は「SF商談あり」を禁止に数えない（mccall.js の csBanSkip と同じ決まり）
  const okSkip = (lead) => (h) => !!h && lead.src === "cust" && /^SF商談あり/.test(String(h.reason || ""));
  const okLead = async (id) => (await P().query(`SELECT id, company, phone, sf_lead_id, info, src FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
  async function okBans(lead) { await loadApproachBans(); await loadBanOk(true); return leadBansAll(lead, okSkip(lead)); }
  const okView = (r, names) => ({ id: r.id, leadId: r.lead_id, company: r.company || "", phone: r.phone || "", memo: r.memo || "", bans: Array.isArray(r.bans) ? r.bans : [],
    requester: r.requester, requesterName: names.get(r.requester) || r.requester, team: r.team || "", status: r.status,
    decidedBy: r.decided_by ? names.get(r.decided_by) || r.decided_by : "", decidedAt: r.decided_at, note: r.note || "", at: r.created_at });

  app.post("/api/mccall/ban-ok-requests", guard(async (req, res) => {
    const b = req.body || {};
    const leadId = parseInt(b.leadId, 10), memo = String(b.memo || "").trim().slice(0, MEMO_MAX);
    if (!leadId) return res.status(400).json({ error: "どの会社か分かりません。会社を開いてからもう一度押してください" });
    if (!memo) return res.status(400).json({ error: "なぜ禁止ではないと思うかを書いてください（社員が確かめるときの手がかりになります）" });
    const lead = await okLead(leadId);
    if (!lead) return res.status(404).json({ error: "この会社が見つかりません。画面を読み直してください" });
    let bans;
    try { bans = await okBans(lead); } catch { return res.status(503).json({ error: "アプローチ禁止の名簿を読めませんでした。少し待ってからもう一度押してください" }); }
    if (!bans.length) return res.status(409).json({ error: "この会社は、いまはアプローチ禁止に当たっていません。画面を読み直してください", none: true });
    const u = me(req), names = await nameMap().catch(() => new Map()), ms = await listMembers().catch(() => []);
    const team = teamOf({ email: u, name: names.get(u) || "" }, ms) || "";
    let row;
    try {
      row = (await P().query(`INSERT INTO mc_ban_ok_requests (lead_id, company, phone, bans, memo, requester, team) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [lead.id, lead.company || "", lead.phone || "", JSON.stringify(bans.map(banShow)), memo, u, team])).rows[0];
    } catch (e) {
      if (e && e.code === "23505") return res.status(409).json({ error: "この会社は確認を頼んでいるところです。社員の返事をお待ちください", pending: true });
      throw e;
    }
    const ap = await approversOf(row);
    const hit = bans.map(banShow).map((h) => `・${h.company || "（会社名なし）"}（${h.source}・${h.by}で一致${h.reason ? `・${h.reason}` : ""}）`).join("\n");
    const text = [`「禁止ではない」の確認依頼：${row.company}`, `${names.get(u) || u}さんから。アプローチ禁止に当たってかけられませんが、禁止ではないと思うそうです。`,
      `理由：${memo}`, `当たっている禁止：\n${hit}`, `確かめて許可・却下はこちら：${okUrlOf(row.id)}`].join("\n");
    let sent = 0;
    for (const e of ap.to) { const r = await notifyPerson(e, text).catch(() => null); if (r && r.ok) sent++; }
    console.log(`[mcban] 禁止ではないの確認依頼 ${row.id}：${row.company} by ${u}・知らせ ${sent}/${ap.to.length}人（${ap.team ? "チームの社員" : "管理者"}）`);
    res.json({ ok: true, id: row.id, told: sent ? `${sent}人に Chat で知らせました` : "", warn: sent ? "" : "Chat で知らせられませんでした。社員に直接伝えてください", url: okUrlOf(row.id) });
  }));

  async function okLoad(req, res) {
    const r = (await P().query(`SELECT * FROM mc_ban_ok_requests WHERE id=$1`, [parseInt(req.params.id, 10)])).rows[0];
    if (!r) { res.status(404).json({ error: "この確認依頼は見つかりません" }); return null; }
    const u = me(req), ap = await approversOf(r);
    const canDecide = isAdmin(req) || ap.to.includes(u);
    if (!canDecide && u !== r.requester) { res.status(403).json({ error: "この確認依頼を開けるのは、頼んだ人・チームの社員・管理者だけです" }); return null; }
    return { r, u, canDecide };
  }
  // 開く：まだ決まっていなければ、いま当たっている禁止を読み直して出す（頼んだあとに別の禁止が付いていないか、許可する人が見られるように）
  app.get("/api/mccall/ban-ok-requests/:id", guard(async (req, res) => {
    const x = await okLoad(req, res); if (!x) return;
    const item = okView(x.r, await nameMap().catch(() => new Map()));
    let now = null;
    if (x.r.status === "pending") { const lead = await okLead(x.r.lead_id); if (lead) now = await okBans(lead).then((bs) => bs.map(banShow)).catch(() => null); }
    res.json({ ok: true, item, now, canDecide: x.canDecide && x.r.status === "pending" });
  }));

  // 許可・却下。許可のときは、いま当たっている禁止を読み直してから例外に入れる（名簿が読めなければ何も変えない）
  app.post("/api/mccall/ban-ok-requests/:id/decide", guard(async (req, res) => {
    const x = await okLoad(req, res); if (!x) return;
    const dec = String((req.body || {}).decision), approve = dec === "approve";
    if (!approve && dec !== "reject") return res.status(400).json({ error: "許可か却下かを選んでください" });
    if (!x.canDecide) return res.status(403).json({ error: "許可・却下できるのは、頼んだ人のチームの社員と管理者だけです" });
    if (x.r.status !== "pending") return res.status(409).json({ error: `この確認依頼はもう${x.r.status === "approved" ? "許可" : "却下"}されています` });
    const note = String((req.body || {}).note || "").trim().slice(0, MEMO_MAX);
    let okId = null, bans = [];
    if (approve) {
      const lead = await okLead(x.r.lead_id);
      if (!lead) return res.status(404).json({ error: "この会社がもう MOCHICALL にありません（リストから外された可能性があります）。何も変えていません" });
      try { bans = await okBans(lead); } catch { return res.status(503).json({ error: "アプローチ禁止の名簿を読めなかったので、何も変えていません。少し待ってからもう一度押してください" }); }
      if (bans.length) {
        okId = await addBanOk({ company: lead.company, phones: leadBanPhones(lead), bans, by: x.u, note: `架電画面の確認依頼 ${x.r.id} を社員が許可：${x.r.memo}${note ? `／${note}` : ""}` });
        if (!okId) return res.status(500).json({ error: "例外を残せませんでした（会社名が短すぎる可能性があります）。何も変えていません。管理者に知らせてください" });
      }
    }
    const st = approve ? "approved" : "rejected";
    const up = await P().query(`UPDATE mc_ban_ok_requests SET status=$2, decided_by=$3, decided_at=now(), note=$4 WHERE id=$1 AND status='pending'`, [x.r.id, st, x.u, note]);
    if (!up.rowCount) return res.status(409).json({ error: "同じ時に、ほかの人が先に決めました。開き直してください" });
    const names = await nameMap().catch(() => new Map()), by = names.get(x.u) || x.u;
    const text = approve ? `「禁止ではない」の確認依頼が許可されました：${x.r.company}\n${by}さんが確かめて許可しました。MOCHICALL からかけられます（画面を読み直してください）。`
      : `「禁止ではない」の確認依頼は却下されました：${x.r.company}\n${by}さんが確かめた結果、アプローチ禁止のままです。${note ? `\n理由：${note}` : ""}\nかけずに「飛ばす」を押してください。`;
    const r = x.r.requester && x.r.requester !== x.u ? await notifyPerson(x.r.requester, text).catch(() => null) : null;
    console.log(`[mcban] 禁止ではないの確認依頼 ${x.r.id}：${st}（${x.r.company}）by ${x.u}${approve ? `・例外 ${okId || "（もう当たっていない）"}` : ""}`);
    res.json({ ok: true, result: st, okId, bans: bans.map(banShow), told: r && r.ok ? "頼んだ人に知らせました" : x.r.requester === x.u ? "" : "頼んだ人に Chat で知らせられませんでした" });
  }));
}
