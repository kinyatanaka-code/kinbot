// MOCHICALL：アポの録音の一覧（2026-12-01 福井さん・第6段 Item 23「アポの録音の一覧」）
//
// なぜ：アポになった通話は、いちばんの手本で、FS が商談の前に聞いておきたいもの。
//   これまでは会社を1社ずつ開いて「これまで」から探すか、予定の説明のリンクから1本ずつ開くしかなかった。
//   アポになった通話だけを1つの一覧にして、人・チーム・日付・リストで絞り、その場で録音と文字起こし・記録の中身を見られるようにする。
//
// 録音は 11/24 のアポ後の自動化・11/29 の録音の作り（mc_call_logs.rec。mcplay.js が記録と結びつける）をそのまま使う。
//   ここは一覧を返すだけで、Zoom も AI も呼ばない（聞くときに /api/mccall/logs/:id/audio・transcript が今までどおり読む）。お金は増えない。
//
// 見える範囲（アポイントの一覧＝/api/mccall/apos と同じ考え方に、FS を足した）：
//   管理者・MOCHICA の FS（クローザー）は全員分（FS は自分の商談でなくても、手本として・引き継ぎで聞くため）。
//   ほかの人（インターンなど）は、自分が取ったアポと、自分が担当 FS のアポだけ。
//   過去の履歴を伏せるリスト（mcblind.js）の録音は、伏せる相手には本人の分と担当 FS の分だけ聞ける（一覧には出すが「聞けません」と出す）。
import { dbPool } from "./db.js";
import { jstDayStart } from "./mccadence.js";
import { blindOn, recAllowed } from "./mcblind.js";
import { impText } from "./mcimp.js";

const P = () => dbPool();
const dayOf = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : null; };
// 録音の様子：ok＝聞ける／wait＝まだ結びついていない（記録から5分ほど）／none＝Zoom に録音が無い通話／mail＝メールからの予約（通話なし）
export function recState(g) {
  if (g.via === "mail") return "mail";
  if (g.rec && g.rec.recId) return "ok";
  return g.rec && g.rec.status === "none" ? "none" : "wait";
}
// 絞り込み（DB を読まない・試験用）。f：{ user, team, list, q }
export function filterApoRecs(items, f = {}) {
  const q = String(f.q || "").trim().toLowerCase();
  return items.filter((a) => (!f.user || a.setterKey === f.user) && (!f.team || a.team === f.team) && (!f.list || String(a.listId) === String(f.list))
    && (!f.rec || a.rec === "ok") && (!q || `${a.company} ${a.person} ${a.setter} ${a.fs} ${a.list}`.toLowerCase().includes(q)));
}
// 選ぶ欄に出す人・チーム・リスト（絞る前の、見える範囲の全部から作る）
export function apoRecFacets(items) {
  const uniq = (pairs) => [...new Map(pairs.filter(([k]) => k).map(([k, v]) => [String(k), v])).entries()];
  return {
    people: uniq(items.map((a) => [a.setterKey, a.setter])).map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name, "ja")),
    teams: [...new Set(items.map((a) => a.team).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja")),
    lists: uniq(items.map((a) => [a.listId, a.list])).map(([id, name]) => ({ id: Number(id), name })).sort((a, b) => a.name.localeCompare(b.name, "ja")),
  };
}

export function registerMcApoRec(app, { guard, isAdmin, me, nameMap, closers, viewerOf, hearingLines, apoContact }) {
  app.get("/api/mccall/apo-recs", guard(async (req, res) => {
    const u = me(req);
    // 期間はアポを取った日（通話の日）。既定は直近30日、長くても1年
    const to0 = dayOf(req.query.to) || jstDayStart();
    const from = dayOf(req.query.from) || new Date(to0.getTime() - 29 * 86400e3);
    const to = new Date(to0.getTime() + 86400e3);
    if (to <= from || to - from > 366 * 86400e3) return res.status(400).json({ error: "期間は1日から1年までで選んでください" });
    const [cl, names, viewer] = await Promise.all([Promise.resolve(closers()).catch(() => []), nameMap().catch(() => new Map()), viewerOf(req)]);
    const all = isAdmin(req) || cl.some((c) => String(c.email || "").toLowerCase() === u);
    const p = [from, to]; let w = "NOT g.undone AND g.outcome='apo' AND g.created_at >= $1 AND g.created_at < $2";
    if (!all) { p.push(u); w += ` AND (lower(g.caller)=$${p.length} OR g.apo_flow->'fs'->>'email'=$${p.length})`; }
    const LIMIT = 500;
    const rows = (await P().query(`SELECT g.id, g.lead_id, g.caller, g.created_at, g.apo_at, g.apo_who, g.apo_flow, g.memo, g.hearing, g.gate, g.rec, g.imp, g.via, g.list_id,
        c.company, c.person, c.data, c.hearing AS lead_hearing, c.gate AS lead_gate, l.name AS list_name, l.hide_history, l.hide_scope
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=g.list_id
      WHERE ${w} ORDER BY g.created_at DESC LIMIT ${LIMIT}`, p)).rows;
    const items = rows.map((g) => {
      const f = g.apo_flow || {}; const caller = String(g.caller || "").toLowerCase(); const fsEmail = String((f.fs && f.fs.email) || "").toLowerCase();
      const gt = g.gate || g.lead_gate || {};
      const rec = recState(g);
      return { id: g.id, leadId: g.lead_id, gotAt: g.created_at, apoAt: g.apo_at, company: g.company || "", person: apoContact(g).person || "",
        setter: names.get(caller) || caller, setterKey: caller, mine: caller === u, fs: (f.fs && f.fs.name) || g.apo_who || "", fsMine: !!fsEmail && fsEmail === u,
        team: f.team || "", list: g.list_name || "", listId: g.list_id || 0, rec, sec: (g.rec && Number(g.rec.duration)) || null,
        // 記録の中身：メモ・ヒアリング・受付で聞けたこと・担当者の印象（予定の説明に載せているものと同じ）
        memo: String(g.memo || "").slice(0, 2000), hearing: hearingLines(g.hearing || g.lead_hearing).slice(0, 40),
        gate: [gt.name && `担当 ${gt.name}`, gt.hours && `在席 ${gt.hours}`, gt.direct && `直通 ${gt.direct}`].filter(Boolean).join("・"), imp: impText(g.imp),
        canHear: rec === "ok" && recAllowed({ blind: blindOn(g, viewer), caller, fsEmail, u }) };
    });
    const f = { user: String(req.query.user || "").toLowerCase().trim(), team: String(req.query.team || "").trim(), list: parseInt(req.query.list, 10) || "", q: req.query.q, rec: req.query.rec === "1" };
    const out = filterApoRecs(items, f);
    res.json({ ok: true, from, to: to0, all, more: rows.length >= LIMIT, total: items.length, withRec: out.filter((a) => a.rec === "ok").length, items: out, ...apoRecFacets(items) });
  }));
}
