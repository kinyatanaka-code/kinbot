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
import { leadOfKeys } from "./mcrowlink.js";   // リード⇄行の結び方（server/mcrowlink.js）

const P = () => dbPool();
const SKIP = new Set(["lastResult", "last", "followup"]);
const STAGE_NONE = "取り込み時のステージなし";
const OVERRIDE = { stage: `COALESCE(NULLIF(c.seg->>'stage',''), '${STAGE_NONE}')` };
import { jstDay } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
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
//   架電は「元のリード（dup_of があればその先）」ごとにまとめて数える（重複のどれにかけても同じ会社）。$1＝日・$2〜$3＝その日の0時〜次の日の0時（日本時間）。試験で SQL だけ作れるよう分けておく
//
//   リスト外（2026-12-01 福井さん「昨日のかけた企業が全然表示されない。6アポ、みんな MOCHICALL を使っていた」）：
//     今日かけるリストの表には「最後に作った分」しか残らない（版を上げた日・取り込み直し・作り直しで、かけ終わった会社が外れる）。
//     リストが無い人（今までの出し方でかけた人）・掛け直し・追いかけでかけた会社も入らないので、11/30 はレポート 212社に対し 3社しか出なかった。
//     そこで、その日に MOCHICALL でかけた会社のうち、リストの中に無いものも「リスト外」（ta_in＝false）として足す。
//     だれの分かは、かけた人（メールで、リスト管理の所有者の名前にそろえる）。割り振り・かけた率・かけ残しはリストの中だけで数える
export function anaSql(D = anaDefs()) {
  const xs = D.map((c) => `(${c.sql}) AS "x_${c.k}"`).join(", ");
  return `WITH ${TD},
    ta_a AS (SELECT td.ta_l, td.ta_k, td.ta_who, c0.id AS ta_lead, COALESCE(c0.dup_of, c0.id) AS ta_root FROM td
      LEFT JOIN LATERAL (SELECT c1.id, c1.dup_of FROM mc_call_leads c1 WHERE ${leadOfKeys("c1", "td.ta_l", "td.ta_k")} ORDER BY (c1.dup_of IS NULL) DESC, c1.id DESC LIMIT 1) c0 ON true),
    ta_g AS (SELECT COALESCE(c2.dup_of, c2.id) AS ta_root, lower(COALESCE(lg.caller, '')) AS ta_caller, lg.reach AS ta_reach, lg.outcome AS ta_outcome
      FROM mc_call_logs lg JOIN mc_call_leads c2 ON c2.id = lg.lead_id WHERE NOT lg.undone AND lg.created_at >= $2::timestamptz AND lg.created_at < $3::timestamptz),
    ta_gr AS (SELECT ta_root, count(*) AS ta_calls, count(*) FILTER (WHERE ta_reach = 'person') AS ta_person, count(*) FILTER (WHERE ta_outcome = 'apo') AS ta_apo FROM ta_g GROUP BY 1),
    ta_b AS (SELECT ta_root, ta_caller, count(*) AS ta_calls, count(*) FILTER (WHERE ta_reach = 'person') AS ta_person, count(*) FILTER (WHERE ta_outcome = 'apo') AS ta_apo
      FROM ta_g WHERE NOT EXISTS (SELECT 1 FROM ta_a WHERE ta_a.ta_root = ta_g.ta_root) GROUP BY 1, 2)
    SELECT true AS ta_in, ta_a.ta_l, ta_a.ta_k, ta_a.ta_who, '' AS ta_caller, ta_a.ta_lead, ta_a.ta_root,
      COALESCE(ta_gr.ta_calls, 0) AS ta_calls, COALESCE(ta_gr.ta_person, 0) AS ta_person, COALESCE(ta_gr.ta_apo, 0) AS ta_apo, ${xs}
    FROM ta_a LEFT JOIN mc_call_leads c ON c.id = ta_a.ta_lead LEFT JOIN ta_gr ON ta_gr.ta_root = ta_a.ta_root
    UNION ALL
    SELECT false, NULL, NULL, NULL, ta_b.ta_caller, ta_b.ta_root, ta_b.ta_root, ta_b.ta_calls, ta_b.ta_person, ta_b.ta_apo, ${xs}
    FROM ta_b JOIN mc_call_leads c ON c.id = ta_b.ta_root`;
}
export const anaParams = (day) => [day, `${day}T00:00:00+09:00`, `${nextDay(day)}T00:00:00+09:00`];
//   かけた人のメール → リスト管理の所有者の名前（今日かけるリストの持ち主と同じ名前にそろえて、メンバーの表で1行にまとめる）。
//   server/mccall.js から渡す（名簿・所有者の照らし合わせはそちらにあるため）。分からなければ kinbot の名前、それも無ければメールの @ の前
let _whoOf = null;
async function callerNames(emails) {
  const out = new Map();
  await Promise.all(emails.map(async (e) => {
    const v = _whoOf ? await _whoOf(e).catch(() => "") : "";
    out.set(e, v || (e ? e.split("@")[0] : "（かけた人が分からない）"));
  }));
  return out;
}
//   SQL の行 → 足し上げに渡す形（names＝かけた人のメール → 名前）。試験でも使う
export const anaCallers = (rows) => [...new Set(rows.filter((x) => !x.ta_in).map((x) => x.ta_caller || ""))];
export function anaRows(rows, D, names = new Map()) {
  return rows.map((row) => {
    const x = {}; for (const c of D) x[c.k] = row[`x_${c.k}`];
    return { in: !!row.ta_in, l: row.ta_l, k: row.ta_k, id: row.ta_root, who: row.ta_in ? row.ta_who || "" : names.get(row.ta_caller || "") || row.ta_caller || "",
      has: row.ta_lead != null, calls: +row.ta_calls, person: +row.ta_person, apo: +row.ta_apo, x };
  });
}
async function dayRows(day) {
  await ensureXd().catch(() => {});
  const D = anaDefs();
  const r = await qs(anaSql(D), anaParams(day));
  return anaRows(r.rows, D, await callerNames(anaCallers(r.rows)));
}

// 足し上げ（DB なし・試験で重さを測る）。member が空なら全員（同じ会社は1回だけ数える）
//   n＝割り振った（リストの中）・lc＝リストの中でかけた・out＝リスト外でかけた・called＝かけた（lc＋out）。
//   かけた率・かけ残しは n と lc だけで出す（リスト外を混ぜると、かけた率が100%を超えたり、かけ残しがマイナスになったりするため）
const z = () => ({ n: 0, lc: 0, out: 0, called: 0, person: 0, apo: 0 });
const add = (o, r) => {
  if (r.in !== false) { o.n++; if (r.calls > 0) o.lc++; } else o.out++;
  if (r.calls > 0) o.called++; if (r.person > 0) o.person++; if (r.apo > 0) o.apo++;
};
//   focus＝上の数字のどれを押したか（2026-12-01 福井さん「割り振った・かけた・担当につながった・アポを押すと、その会社のリード属性を下に」）。
//   押した数に入る会社だけで値を並べ直す。並びと「そのほか」を割り振りの数で切ると、アポの会社がそのほかに埋もれるので、押した数で切る
export const FOCUS = { n: (o) => o.n, called: (o) => o.called, person: (o) => o.person, apo: (o) => o.apo, left: (o) => o.n - o.lc };
export function aggregateAna(rows, defs, member = "", focus = "n") {
  const fk = FOCUS[focus] ? focus : "n", fv = FOCUS[fk];
  const memMap = new Map();
  for (const r of rows) { const m = memMap.get(r.who) || { who: r.who, ...z(), calls: 0 }; add(m, r); m.calls += r.calls; memMap.set(r.who, m); }
  const seen = new Map(), pick = [];
  //   同じ会社は1回だけ：リストの中は「リスト|行」、リスト外は元のリードで見分ける（リスト外の会社を2人がかけたら、全員では1社）。
  //   リスト外の行はかけた人ごとに分かれているので、まとめるときは架電・接続・アポを足す（片方だけ見ると、もう1人がつないだ分が落ちる）。
  //   リストの中の行の架電は、だれの分でも同じ数（会社ごとに数えている）なので足さない。控えた行は書き換えない（写してから足す）
  for (const r of rows) {
    if (member && r.who !== member) continue;
    const id = r.in !== false ? `${r.l}\t${r.k}` : `r:${r.id}`, p = seen.get(id);
    if (p) { if (r.in === false) { p.calls += r.calls; p.person += r.person; p.apo += r.apo; } continue; }
    const c = r.in === false ? { ...r } : r; seen.set(id, c); pick.push(c);
  }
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
      for (const x of rest) for (const f of Object.keys(z())) o[f] += x[f]; items = [...items.slice(0, top), o]; }
    return { k: c.k, no: c.no, label: c.label, multi: c.multi, items };
  });
  return { total, focus: fk, members: [...memMap.values()].sort((a, b) => b.called - a.called || b.n - a.n), cuts };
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

export function registerMcTodayAna(app, { guard, whoOf }) {
  if (whoOf) _whoOf = whoOf;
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
