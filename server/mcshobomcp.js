// SHOBO（kinbot for MOCHICA）のコネクタ（2026-11-29 田中さん「SHOBO は SHOBO で MCP を作ってほしい。MOCHICALL も分析できるように」）
//   Claude.ai から /shobo/mcp で読む。DOC の kinbot（/mcp）と混ざらないよう、MOCHICA の道具だけを出す。
//   すべて読み取り。AI も有料の外のサービスも呼ばない（データベースと、すでにある SHOBO の読み取りを使うだけ）
import { dbPool, listUsers } from "./db.js";
import { callTool } from "./mcp.js";

const P = () => dbPool();
const jstDay = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? `${m[1]}-${m[2]}-${m[3]}` : def; };
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + "01";
// 「YYYY-MM-DD」（日本の日付）を、その日の 0 時（日本）の時刻に
const dayStartUtc = (d) => new Date(Date.parse(d + "T00:00:00+09:00"));
async function nameMap() {
  const m = new Map();
  for (const u of await listUsers().catch(() => [])) if (u && u.email) m.set(String(u.email).toLowerCase(), u.name || u.email);
  return m;
}

export const SHOBO_TOOLS = [
  // ---- 商談（MiiTel の会議）・Bales のリスト：kinbot のコネクタにあるものと同じ中身 ----
  { name: "mochica_list_meetings", description: "SHOBO の商談（MiiTel の会議）の一覧（読み取り）。日付・会社名・担当で絞れる。各商談の id・題名・会社名・担当・日時・長さ・文字起こしの有無・SF の結びつきを返す。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "この日から YYYY-MM-DD" }, to: { type: "string", description: "この日まで YYYY-MM-DD" }, company: { type: "string", description: "会社名の一部" }, owner: { type: "string", description: "担当（名前かメール）" }, limit: { type: "number" } } } },
  { name: "mochica_get_meeting", description: "SHOBO の商談を1件読む（読み取り）。文字起こし全文・MiiTel の議事録・要約・営業フィードバック・AI 分析・段階・参加者・SF のリード／商談。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" }, transcript: { type: "boolean", description: "文字起こし全文を含めるか（既定 true）" } }, required: ["id"] } },
  { name: "mochica_bales_leads", description: "SHOBO に取り込んだ Bales のリスト（リード）を読む（読み取り）。list を省くとリストの一覧と項目名。list と id でリード1件。q で探す。",
    inputSchema: { type: "object", properties: { list: { type: "string", description: "リストの印（例 bales:すべてのリード）" }, id: { type: "string" }, q: { type: "string" }, limit: { type: "number" } } } },
  { name: "mochica_sf_form", description: "SHOBO の商談に結びついた SF の商談と、ステージごとに入れる項目・いまの値・必須を返す（読み取り）。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" } }, required: ["id"] } },
  // ---- MOCHICALL（架電）の分析 ----
  { name: "mochicall_report", description: "MOCHICALL の架電レポート（読み取り）。期間の、人ごと（by=user）・リストごと（by=list）・日ごと（by=day）のコール数・つながった数・担当者と話せた数・アポ・資料送付・フォロー・お断り・クロス・リード数、前の同じ長さの期間、お断り理由・受付での断り文句、SF の項目を埋めた数、ペース（1時間のコール数・間隔）。MOCHICALL の画面のレポートと同じ数え方。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "開始日 YYYY-MM-DD（省略で7日前）" }, to: { type: "string", description: "終了日 YYYY-MM-DD（省略で今日）" }, by: { type: "string", enum: ["user", "list", "day"], description: "分け方（既定 user）" }, user: { type: "string", description: "1人だけ見るときのメール" }, list: { type: "number", description: "1つのリストだけ見るときのリスト id" } } } },
  { name: "mochicall_call_logs", description: "MOCHICALL の架電記録を新しい順で返す（読み取り）。1件ずつ、日時・かけた人・会社名・担当者・リスト・つながり（reach）・結果（outcome：apo/doc_send/follow/reject/blocked/invalid など）・理由・メモ・次にかける日時・アポ日時・聞いたこと（hearing）。トーク内容や断り理由の傾向を読むのに使う。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "開始日 YYYY-MM-DD（省略で今月1日）" }, to: { type: "string", description: "終了日 YYYY-MM-DD（省略で今日）" }, caller: { type: "string", description: "かけた人のメール" }, outcome: { type: "string", description: "結果でしぼる（apo・reject など）" }, list: { type: "number", description: "リスト id" }, q: { type: "string", description: "会社名・メモの一部" }, limit: { type: "number", description: "最大件数（既定300・最大2000）" } } } },
  { name: "mochicall_lists", description: "MOCHICALL のリストの現状（読み取り）。リストごとに、リード数・済み・まだ・今日かける予定・アポ数・最後にかけた日・メンバー。",
    inputSchema: { type: "object", properties: { closed: { type: "boolean", description: "閉じたリストも含める" } } } },
];

export async function shoboMcpCall(name, args, req) {
  const a = args || {};
  if (["mochica_list_meetings", "mochica_get_meeting", "mochica_bales_leads", "mochica_sf_form"].includes(name)) return callTool(name, a, req);
  if (name === "mochicall_report") {
    const run = globalThis.__mcRunReport;
    if (typeof run !== "function") throw new Error("MOCHICALL のレポートがまだ準備できていません。少し待ってからもう一度お試しください");
    const q = {};
    if (a.from) q.from = jstDay(a.from, ""); if (a.to) q.to = jstDay(a.to, "");
    if (a.by) q.by = String(a.by); if (a.user) q.user = String(a.user); if (a.list) q.list = String(a.list);
    return run(q, String(req.user || ""));
  }
  if (name === "mochicall_call_logs") {
    const from = dayStartUtc(jstDay(a.from, monthStart())), to = new Date(dayStartUtc(jstDay(a.to, today())).getTime() + 86400e3);
    const p = [from, to]; let w = "NOT g.undone AND g.created_at >= $1 AND g.created_at < $2";
    if (a.caller) { p.push(String(a.caller).toLowerCase()); w += ` AND lower(g.caller) = $${p.length}`; }
    if (a.outcome) { p.push(String(a.outcome)); w += ` AND g.outcome = $${p.length}`; }
    if (a.list) { p.push(parseInt(a.list, 10)); w += ` AND g.list_id = $${p.length}`; }
    if (a.q) { p.push(`%${String(a.q)}%`); w += ` AND (l.company ILIKE $${p.length} OR g.memo ILIKE $${p.length})`; }
    p.push(Math.min(2000, Math.max(1, parseInt(a.limit, 10) || 300)));
    const { rows } = await P().query(`SELECT g.id, g.created_at, g.caller, g.reach, g.outcome, g.reason, g.memo, g.next_at, g.apo_at, g.hearing, g.product,
        l.company, l.person, l.phone, l.sf_lead_id, g.list_id, c.name AS list_name
      FROM mc_call_logs g LEFT JOIN mc_call_leads l ON l.id = g.lead_id LEFT JOIN mc_call_lists c ON c.id = g.list_id
      WHERE ${w} ORDER BY g.created_at DESC LIMIT $${p.length}`, p);
    const nm = await nameMap();
    return { from: jstDay(a.from, monthStart()), to: jstDay(a.to, today()), count: rows.length, items: rows.map((r) => ({ ...r, caller_name: nm.get(String(r.caller || "").toLowerCase()) || r.caller })) };
  }
  if (name === "mochicall_lists") {
    const { rows } = await P().query(`SELECT c.id, c.name, c.biz, c.members, c.closed, c.created_at,
        count(l.id)::int AS leads, count(l.id) FILTER (WHERE l.done)::int AS done, count(l.id) FILTER (WHERE NOT l.done)::int AS remaining,
        count(l.id) FILTER (WHERE NOT l.done AND l.next_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') + interval '1 day') AT TIME ZONE 'Asia/Tokyo')::int AS due_today,
        count(l.id) FILTER (WHERE l.last_outcome = 'apo')::int AS apo, max(l.last_at) AS last_call_at
      FROM mc_call_lists c LEFT JOIN mc_call_leads l ON l.list_id = c.id
      ${a.closed ? "" : "WHERE NOT c.closed"} GROUP BY c.id ORDER BY c.id`);
    return { count: rows.length, items: rows };
  }
  throw new Error(`道具が見つかりません: ${name}`);
}
