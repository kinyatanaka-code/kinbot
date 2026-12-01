// リスト管理の「かけ先分析」タブ（2026-12-01 福井さん「デイリー単位で、今日かけるリストに割り振った会社の切り口ごとの数と、その中で実際にかけた数の属性分析。メンバーごとにも」）
//   その日に「今日かけるリスト」（mochica_bales_today）へ割り振った会社を、切り口タブと同じ式（server/mccuts.js cutDefs）で分け、
//   値ごとに「割り振った数・かけた数・担当者につながった数・アポ」を出す。どんな会社が後回しにされているかを見るため。
//   かけた＝その日（日本時間 0〜24 時）に MOCHICALL の架電記録が1回以上ある会社。だれがかけても数える（2026-12-01 福井さんが選んだ）。
//   属性は「いまの値」で数える（その日の値は残っていないため）。かけた結果で書き換わる切り口（最終架電の結果・空き日数・次回アクション）は、
//   かけた会社だけ値が変わって比べられなくなるので外す。ステージも、取り込んだときの値だけを使う（無いときに MOCHICALL の「未架電／架電中」で埋めると同じ理由で比べられない）。
//   読むのは DB だけ。AI・外のサービスは呼ばない。
import { dbPool } from "./db.js";
import { cutDefs } from "./mccuts.js";
import { ensureXd } from "./mcxdata.js";

const P = () => dbPool();
const SKIP = new Set(["lastResult", "last", "followup"]);
const STAGE_NONE = "取り込み時のステージなし";
const OVERRIDE = { stage: `COALESCE(NULLIF(c.seg->>'stage',''), '${STAGE_NONE}')` };
const jstDay = (t = Date.now()) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);
export const anaDefs = () => cutDefs().filter((c) => !SKIP.has(c.k)).map((c) => (OVERRIDE[c.k] ? { ...c, sql: OVERRIDE[c.k], order: null } : c));

// 本番の DB の共有メモリが小さいので、並列のワーカーを使わずに流す（mccuts.js・mcfill.js と同じ理由）
async function qs(sql, params) {
  const c = await P().connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL max_parallel_workers_per_gather = 0"); const r = await c.query(sql, params); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}

// その日の今日かけるリスト（人の分だけ。名前が空＝未割り振りの入れ物は数えない）を、会社1社1行にして、切り口の値と架電の数を付ける
//   1社が2人の今日の分に入っていたら、人ごとに1行ずつ（メンバーで絞ったときに、その人の分として数えるため）
//   列の名前は ta_ を頭に付ける（切り口の式の中の l・k などの名前とぶつからないように）
const TD = `td AS (SELECT t.list_key AS ta_l, k.v AS ta_k, substr(t.owner_key, strpos(t.owner_key, '|') + 1) AS ta_who FROM mochica_bales_today t,
    jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.keys) = 'array' THEN t.keys ELSE '[]'::jsonb END) AS k(v) WHERE t.day = $1 AND right(t.owner_key, 1) <> '|'
  UNION SELECT e->>0, e->>1, substr(t.owner_key, strpos(t.owner_key, '|') + 1) FROM mochica_bales_today t,
    jsonb_array_elements(CASE WHEN jsonb_typeof(t.ext) = 'array' THEN t.ext ELSE '[]'::jsonb END) AS e WHERE t.day = $1 AND right(t.owner_key, 1) <> '|')`;
//   MOCHICALL のリードは src_key＝「リストの鍵|行の鍵」で引く（索引 ix_mc_call_leads_srckey）。重複の印が付いたものより元のリードを先に使う。
//   架電は重複の元（dup_of）にかけた記録も数える。$1＝日・$2〜$3＝その日の0時〜次の日の0時（日本時間）。試験で SQL だけ作れるよう分けておく
export function anaSql(D = anaDefs()) {
  const xs = D.map((c) => `(${c.sql}) AS "x_${c.k}"`).join(", ");
  return `WITH ${TD}
    SELECT td.ta_l, td.ta_k, td.ta_who, c.id AS ta_lead, COALESCE(g.ta_calls, 0) AS ta_calls, COALESCE(g.ta_person, 0) AS ta_person, COALESCE(g.ta_apo, 0) AS ta_apo, ${xs}
    FROM td
    LEFT JOIN LATERAL (SELECT c0.* FROM mc_call_leads c0 WHERE c0.src = 'bales' AND c0.src_key = td.ta_l || '|' || td.ta_k ORDER BY (c0.dup_of IS NULL) DESC, c0.id DESC LIMIT 1) c ON true
    LEFT JOIN LATERAL (SELECT count(*) AS ta_calls, count(*) FILTER (WHERE lg.reach = 'person') AS ta_person, count(*) FILTER (WHERE lg.outcome = 'apo') AS ta_apo
      FROM mc_call_logs lg WHERE lg.lead_id IN (c.id, c.dup_of) AND NOT lg.undone AND lg.created_at >= $2::timestamptz AND lg.created_at < $3::timestamptz) g ON c.id IS NOT NULL`;
}
export const anaParams = (day) => [day, `${day}T00:00:00+09:00`, `${nextDay(day)}T00:00:00+09:00`];
async function dayRows(day) {
  await ensureXd().catch(() => {});
  const D = anaDefs();
  const r = await qs(anaSql(D), anaParams(day));
  return r.rows.map((row) => {
    const x = {}; for (const c of D) x[c.k] = row[`x_${c.k}`];
    return { l: row.ta_l, k: row.ta_k, who: row.ta_who || "", has: row.ta_lead != null, calls: +row.ta_calls, person: +row.ta_person, apo: +row.ta_apo, x };
  });
}

// 足し上げ（DB なし・試験で重さを測る）。member が空なら全員（同じ会社は1回だけ数える）
const z = () => ({ n: 0, called: 0, person: 0, apo: 0 });
const add = (o, r) => { o.n++; if (r.calls > 0) o.called++; if (r.person > 0) o.person++; if (r.apo > 0) o.apo++; };
//   focus＝上の数字のどれを押したか（2026-12-01 福井さん「割り振った・かけた・担当につながった・アポを押すと、その会社のリード属性を下に」）。
//   押した数に入る会社だけで値を並べ直す。並びと「そのほか」を割り振りの数で切ると、アポの会社がそのほかに埋もれるので、押した数で切る
export const FOCUS = { n: (o) => o.n, called: (o) => o.called, person: (o) => o.person, apo: (o) => o.apo, left: (o) => o.n - o.called };
export function aggregateAna(rows, defs, member = "", focus = "n") {
  const fk = FOCUS[focus] ? focus : "n", fv = FOCUS[fk];
  const memMap = new Map();
  for (const r of rows) { const m = memMap.get(r.who) || { who: r.who, ...z(), calls: 0 }; add(m, r); m.calls += r.calls; memMap.set(r.who, m); }
  const seen = new Set(), pick = [];
  for (const r of rows) { if (member && r.who !== member) continue; const id = `${r.l}\t${r.k}`; if (seen.has(id)) continue; seen.add(id); pick.push(r); }
  const total = { ...z(), calls: 0, nolead: 0 };
  for (const r of pick) { add(total, r); total.calls += r.calls; if (!r.has) total.nolead++; }
  const cuts = defs.map((c) => {
    const m = new Map();
    for (const r of pick) {
      if (!r.has) continue;
      let v = r.x[c.k];
      const vs = c.multi ? (Array.isArray(v) && v.length ? [...new Set(v)] : [c.none || "不明"]) : [v == null || v === "" ? "（空）" : String(v)];
      for (const one of vs) { const o = m.get(one) || { v: one, ...z() }; add(o, r); m.set(one, o); }
    }
    let items = [...m.values()].filter((x) => fv(x) > 0).sort((a, b) => fv(b) - fv(a) || b.n - a.n);
    if (c.order) items.sort((a, b) => (c.order.indexOf(a.v) + 1 || 99) - (c.order.indexOf(b.v) + 1 || 99));
    const top = c.top || 12;
    if (items.length > top) { const rest = items.slice(top); const o = { v: "", label: `そのほか ${rest.length}種類`, rest: true, ...z() };
      for (const x of rest) { o.n += x.n; o.called += x.called; o.person += x.person; o.apo += x.apo; } items = [...items.slice(0, top), o]; }
    return { k: c.k, no: c.no, label: c.label, multi: c.multi, items };
  });
  return { total, focus: fk, members: [...memMap.values()].sort((a, b) => b.n - a.n), cuts };
}

// 控え：同じ日を何人が開いても、DB に聞くのは今日なら1分・過去の日なら15分に1回（同時に来た頼みは1本の答えを待つ）
const _memo = new Map();
async function dayRowsMemo(day, fresh) {
  const ttl = day === jstDay() ? 60e3 : 15 * 60e3, m = _memo.get(day);
  //   「読み直す」（fresh）でも、10秒以内に数えたばかりならそれを返す（押し続けても DB に聞きに行かない）
  if (m && (m.p || Date.now() - m.at < (fresh ? 10e3 : ttl))) return m.p || m.rows;
  const p = dayRows(day);
  _memo.set(day, { ...(m || {}), p });
  try { const rows = await p; _memo.set(day, { at: Date.now(), rows }); if (_memo.size > 20) _memo.delete(_memo.keys().next().value); return rows; }
  catch (e) { _memo.delete(day); throw e; }
}
//   今日かけるリストがある日の一覧（新しい順・60日まで）。1分ためる
let _days = null;
async function daysList() {
  if (_days && Date.now() - _days.at < 60e3) return _days.v;
  const v = (await P().query(`SELECT day, count(DISTINCT owner_key) AS members,
      sum(jsonb_array_length(CASE WHEN jsonb_typeof(keys) = 'array' THEN keys ELSE '[]'::jsonb END) + jsonb_array_length(CASE WHEN jsonb_typeof(ext) = 'array' THEN ext ELSE '[]'::jsonb END)) AS n
    FROM mochica_bales_today WHERE right(owner_key, 1) <> '|' GROUP BY day ORDER BY day DESC LIMIT 60`).catch(() => ({ rows: [] }))).rows.map((r) => ({ day: r.day, members: +r.members, n: +r.n }));
  _days = { at: Date.now(), v }; return v;
}

export function registerMcTodayAna(app, { guard }) {
  // 日付（day＝YYYY-MM-DD。無ければ今日がある日のいちばん新しい日）とメンバー（member＝名前。空なら全員）・focus（上の数字のどれで絞るか。n／called／person／apo／left）
  //   focus を変えても DB には聞かない（控えた行を数え直すだけ）
  app.get("/api/mccall/today-ana", guard(async (req, res) => {
    const days = await daysList();
    const want = String(req.query.day || ""), day = /^\d{4}-\d{2}-\d{2}$/.test(want) ? want : ((days[0] || {}).day || jstDay());
    const member = String(req.query.member || "").slice(0, 200);
    const t0 = Date.now();
    const rows = await dayRowsMemo(day, req.query.fresh === "1");
    const a = aggregateAna(rows, anaDefs(), member, String(req.query.focus || "n"));
    res.json({ ok: true, day, today: jstDay(), member, days, ms: Date.now() - t0, skipped: ["最終架電の結果", "最終架電からの空き日数", "設定済みの次回アクション"], ...a });
  }));
}
