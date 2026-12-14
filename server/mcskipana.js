// 飛ばした会社の切り口ごとの傾向（2026-12-10 福井さん「飛ばされた企業の各種切り口の傾向を出して」）
//   期間の中で「飛ばした会社」（mc_call_skips）と「かけた会社」（mc_call_logs）を、かけ先分析と同じ切り口（mctodayana.js の anaDefs）で分け、
//   値ごとに 飛ばした社数・かけた社数・どちらかで触った社数・飛ばされやすさ（飛ばした÷触った）を出す。どんな会社が避けられているかを見るため。
//   同じ会社は元のリード（dup_of があればその先）で1社に数える。飛ばしてから同じ期間にかけた会社は、両方に入る（both で分かる）。
//   属性は「いまの値」で数える（その時の値は残っていないため）。かけた結果で書き換わる切り口は anaDefs が外している。
//   読むのは DB だけ。AI・外のサービスは呼ばない。管理者だけが読む（画面はまだ無い。API で読む）
import { jstDay } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { dbPool } from "./db.js";
import { anaDefs } from "./mctodayana.js";
import { ensureXd } from "./mcxdata.js";

const P = () => dbPool();

// 本番の DB の共有メモリが小さいので、並列のワーカーを使わずに流す（mctodayana.js と同じ理由）
async function qs(sql, params) {
  const c = await P().connect();
  try { await c.query("BEGIN"); await c.query("SET LOCAL max_parallel_workers_per_gather = 0"); const r = await c.query(sql, params); await c.query("COMMIT"); return r; }
  catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}

//   $1〜$2＝期間（timestamptz）。$3＝かけた人のメール（小文字）で絞るとき。絞らないときは空文字。試験で SQL だけ作れるよう分けておく
export function skipAnaSql(D = anaDefs()) {
  const xs = D.map((c) => `(${c.sql}) AS "x_${c.k}"`).join(", ");
  return `WITH sa_s AS (SELECT COALESCE(c1.dup_of, c1.id) AS sa_root, count(*) AS sa_n FROM mc_call_skips g JOIN mc_call_leads c1 ON c1.id = g.lead_id
      WHERE g.created_at >= $1::timestamptz AND g.created_at < $2::timestamptz AND ($3 = '' OR lower(g.caller) = $3) GROUP BY 1),
    sa_c AS (SELECT COALESCE(c2.dup_of, c2.id) AS sa_root, count(*) AS sa_calls, bool_or(lg.reach = 'person') AS sa_person, bool_or(lg.outcome = 'apo') AS sa_apo
      FROM mc_call_logs lg JOIN mc_call_leads c2 ON c2.id = lg.lead_id
      WHERE NOT lg.undone AND lg.created_at >= $1::timestamptz AND lg.created_at < $2::timestamptz AND ($3 = '' OR lower(lg.caller) = $3) GROUP BY 1),
    sa_u AS (SELECT sa_root FROM sa_s UNION SELECT sa_root FROM sa_c)
    SELECT sa_u.sa_root, COALESCE(sa_s.sa_n, 0) AS sa_skips, COALESCE(sa_c.sa_calls, 0) AS sa_calls,
      COALESCE(sa_c.sa_person, false) AS sa_person, COALESCE(sa_c.sa_apo, false) AS sa_apo, ${xs}
    FROM sa_u JOIN mc_call_leads c ON c.id = sa_u.sa_root LEFT JOIN sa_s ON sa_s.sa_root = sa_u.sa_root LEFT JOIN sa_c ON sa_c.sa_root = sa_u.sa_root`;
}
export const skipAnaRows = (rows, D) => rows.map((r) => {
  const x = {}; for (const c of D) x[c.k] = r[`x_${c.k}`];
  return { id: r.sa_root, skip: +r.sa_skips > 0, call: +r.sa_calls > 0, person: !!r.sa_person, apo: !!r.sa_apo, x };
});

// 足し上げ（DB なし・試験で重さを測る）
//   skip＝飛ばした社数・call＝かけた社数・both＝両方・touched＝どちらか・person／apo＝かけた中で担当者につながった／アポ・rate＝skip÷touched（%）
//   lift＝全体の飛ばされやすさに比べて何倍か（1.5 なら全体の1.5倍飛ばされている）。並びは触った社数の多い順（order があればその順）
const z = () => ({ skip: 0, call: 0, both: 0, touched: 0, person: 0, apo: 0 });
const add = (o, r) => { o.touched++; if (r.skip) o.skip++; if (r.call) o.call++; if (r.skip && r.call) o.both++; if (r.person) o.person++; if (r.apo) o.apo++; };
const fin = (o, base) => { o.rate = o.touched ? Math.round((o.skip / o.touched) * 1000) / 10 : 0; o.lift = base ? Math.round((o.rate / base) * 100) / 100 : 0; return o; };
export function aggregateSkip(rows, defs) {
  const total = z(); for (const r of rows) add(total, r); fin(total, 0);
  const base = total.rate;
  const cuts = defs.map((c) => {
    const m = new Map();
    for (const r of rows) {
      const v = r.x[c.k];
      const vs = c.multi ? (Array.isArray(v) && v.length ? [...new Set(v)] : [c.none || "不明"]) : [v == null || v === "" ? "（空）" : String(v)];
      for (const one of vs) { const o = m.get(one) || { v: one, ...z() }; add(o, r); m.set(one, o); }
    }
    let items = [...m.values()].sort((a, b) => b.touched - a.touched);
    if (c.order) items.sort((a, b) => (c.order.indexOf(a.v) + 1 || 99) - (c.order.indexOf(b.v) + 1 || 99));
    const top = c.top || 15;
    if (items.length > top) { const rest = items.slice(top); const o = { v: "", label: `そのほか ${rest.length}種類`, rest: true, ...z() };
      for (const x of rest) for (const f of Object.keys(z())) o[f] += x[f]; items = [...items.slice(0, top), o]; }
    return { k: c.k, no: c.no, label: c.label, multi: c.multi, items: items.map((x) => fin(x, base)) };
  });
  return { total, cuts };
}

// 控え：同じ期間・同じ人は10分に1回だけ DB に聞く（同時に来た頼みは1本の答えを待つ）
const _memo = new Map();
async function skipAna(from, to, who) {
  const key = `${from.toISOString()}|${to.toISOString()}|${who}`, hit = _memo.get(key);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.p;
  const p = (async () => {
    await ensureXd().catch(() => {});
    const D = anaDefs();
    const r = await qs(skipAnaSql(D), [from, to, who]);
    return aggregateSkip(skipAnaRows(r.rows, D), D);
  })();
  _memo.set(key, { at: Date.now(), p }); if (_memo.size > 30) _memo.delete(_memo.keys().next().value);
  p.catch(() => _memo.delete(key));
  return p;
}

export function registerMcSkipAna(app, { adminOnly }) {
  // GET /api/mccall/skip-ana?from=YYYY-MM-DD&to=YYYY-MM-DD&user=メール（user を省くと全員）。期間は日本時間の日付で、92日まで
  app.get("/api/mccall/skip-ana", adminOnly(async (req, res) => {
    const dayOf = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : null; };
    const today = dayOf(jstDay());
    const to = new Date((dayOf(req.query.to) || today).getTime() + 86400e3);
    const from = dayOf(req.query.from) || new Date(to.getTime() - 30 * 86400e3);
    if (to <= from || to - from > 92 * 86400e3) return res.status(400).json({ error: "期間は1日から92日までで選んでください（長いと DB が重くなるため）" });
    const who = String(req.query.user || "").trim().toLowerCase().slice(0, 200);
    const t0 = Date.now();
    const a = await skipAna(from, to, who);
    res.json({ ok: true, from, to, user: who, ms: Date.now() - t0, note: "属性はいまの値。飛ばしてから同じ期間にかけた会社は both に入る。rate＝飛ばした÷触った（%）・lift＝全体の何倍か", ...a });
  }));
}
