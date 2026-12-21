// リスト管理の「施策分析」タブ（2026-12-21 福井さん「今かけさせていないリスト・今かけさせているリストを整理して表示。
//   どのリスト・どのグループごとに、架電結果がこれまでと比べてどう数字が変わったかを見えるように」）
//
// 決めたこと（福井さんの答え）：
//   ・単位は「取り込んだリスト」（リスト管理のリスト名。切り口「取り込んだリスト」と同じ式＝mccuts.js の list）
//   ・「今かけさせている」＝だれかの今日の分（today_day＝今日・担当あり）に、そのリストの会社が1社でも入っている
//   ・比べる相手は「そのほかの施策」＝同じ期間の、そのリスト以外のリストを全部まとめた数字
//
// 何を数えるか：
//   隣の「リスト分析」（server/mclistana.js）と同じ決まりにして、同じ期間なら数がそろうようにする。
//   MOCHICALL の架電の記録（mc_call_logs・取り消しを除く・biz=MOCHICA・会社のある記録）。
//   コール＝記録の数、接続＝担当者と話せた（reach='person'）、アポ＝outcome='apo'、お断り＝outcome='reject'。
//   リストは記録の会社の「いまの」取り込んだリスト（会社を別のリストへ移すと、過去の記録も移した先のリストで数える。リスト分析と同じ）。
//   本数が少ないリストは率がぶれるので、30本未満は「参考」として差の色を付けない（リスト分析の担当接続率の差と同じ線）。
//
// 重さ（2026-12-01 福井さん「実運用でのバックグラウンド処理が重すぎる」）：
//   画面を開くたびには数えない。裏で1回だけ数えて10分覚え、呼んだ人にはすぐ返す（今日の分は1日の中で動くので、リスト分析の30分より短くする）。
//   同時に何人が開いても数えるのは1回。集計は切り口と同じ「サーバー全体で3本まで」の順番待ちに入る。読むだけで何も書き換えない。AI・有料 API は使わない。
import { dbPool } from "./db.js";
import { cutDefsAll, cutsSlot, cutsScope } from "./mccuts.js";
import { listanaRange } from "./mclistana.js";
import { jstDay as ymdJst } from "./mcnormalize.js";

const P = () => dbPool();
const KEEP_MS = 10 * 60 * 1000;
const MEMO_MAX = 8;
export const MEAS_MIN_CALLS = 30;   // これより少ない本数のリストは「参考」（差の色を付けない）
const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00+09:00`);
export { listanaRange as measRange };

// ───── 純関数（DB を使わない。dev/mcmeasana_test.mjs で直接試す） ─────
const z = () => ({ calls: 0, conn: 0, apo: 0, rej: 0, leads: 0 });
const rate = (a, b) => (b ? a / b : null);
//   4つの率。お断り率は「話せた相手に断られた割合」なので接続で割る
export const measRates = (x) => ({ conn: rate(x.conn, x.calls), apo: rate(x.apo, x.calls), ca: rate(x.apo, x.conn), rej: rate(x.rej, x.conn) });
//   差（ポイント）。どちらかの率が出ないときは null
const diffOf = (a, b) => { const o = {}; for (const k of Object.keys(a)) o[k] = a[k] == null || b[k] == null ? null : a[k] - b[k]; return o; };
//   rows：会社ごとの数 { lead, calls, conn, apo, rej }。listOf：会社 → リスト名。stats：リスト名 → { today, todayLeft, left, who:[] }
//   数万社になるので、2000社ごとに手放して、ほかの人の頼みを止めない
export async function measSummarize({ rows, listOf, stats = new Map(), names = new Map(), minCalls = MEAS_MIN_CALLS }) {
  const tot = z(), per = new Map();
  const get = (v) => { let it = per.get(v); if (!it) per.set(v, (it = { v, ...z() })); return it; };
  let i = 0;
  for (const r of rows) {
    if (++i % 2000 === 0) await new Promise((ok) => setImmediate(ok));
    const it = get(listOf.get(r.lead) || "不明");
    it.calls += r.calls; it.conn += r.conn; it.apo += r.apo; it.rej += r.rej; it.leads += 1;
    tot.calls += r.calls; tot.conn += r.conn; tot.apo += r.apo; tot.rej += r.rej; tot.leads += 1;
  }
  for (const v of stats.keys()) get(v);   // 期間中にかけていないリストも、今日の分・残りがあれば並べる
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const items = [...per.values()].map((it) => {
    const s = stats.get(it.v) || {};
    const o = { calls: tot.calls - it.calls, conn: tot.conn - it.conn, apo: tot.apo - it.apo, rej: tot.rej - it.rej, leads: tot.leads - it.leads };
    const r = measRates(it), ro = measRates(o);
    return { ...it, today: +s.today || 0, todayLeft: +s.todayLeft || 0, left: +s.left || 0,
      who: (s.who || []).filter(Boolean).map(nameOf), on: (+s.today || 0) > 0, few: it.calls < minCalls,
      r, other: { calls: o.calls, r: ro }, d: diffOf(r, ro) };
  });
  // かけさせているリスト／かけさせていないリスト（期間中にかけた分）／期間中にかけていないリスト
  const on = items.filter((x) => x.on).sort((a, b) => b.today - a.today || b.calls - a.calls);
  const off = items.filter((x) => !x.on && x.calls > 0).sort((a, b) => b.calls - a.calls);
  const idle = items.filter((x) => !x.on && !x.calls && x.left > 0).sort((a, b) => b.left - a.left);
  // かけさせている組とかけさせていない組をまとめた数字（上のカードで、2つの組を比べる）
  const sum = (xs) => { const a = z(); for (const x of xs) { a.calls += x.calls; a.conn += x.conn; a.apo += x.apo; a.rej += x.rej; a.leads += x.leads; } return { ...a, r: measRates(a), n: xs.length }; };
  return { tot: { ...tot, r: measRates(tot) }, onSum: sum(on), offSum: sum(off), on, off, idle };
}

// ───── DB から読む ─────
async function compute(rg, nameMap = async () => new Map(), now = Date.now()) {
  const since = new Date(dayMs(rg.from)), until = new Date(dayMs(rg.to) + 864e5);
  const today = ymdJst(now), today0 = new Date(dayMs(today));
  const def = cutDefsAll().find((c) => c.k === "list");
  if (!def) throw new Error("取り込んだリストの式が見つかりません");
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.created_at < $2 AND g.lead_id IS NOT NULL`;
  const scope = await cutsScope();
  await cutsSlot.wait();
  const cx = await P().connect();
  let rows, at, st;
  try {
    await cx.query("BEGIN"); await cx.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cx.query("SET LOCAL statement_timeout = '600s'");
    rows = (await cx.query(`SELECT g.lead_id AS lead, count(*)::int AS calls,
        count(*) FILTER (WHERE g.reach = 'person')::int AS conn, count(*) FILTER (WHERE g.outcome = 'apo')::int AS apo,
        count(*) FILTER (WHERE g.outcome = 'reject')::int AS rej
      FROM mc_call_logs g WHERE ${W} GROUP BY 1`, [since, until])).rows;
    const ids = rows.map((r) => r.lead);
    at = ids.length ? (await cx.query(`SELECT c.id, (${def.sql}) AS v FROM mc_call_leads c WHERE c.id = ANY($1::int[])`, [ids])).rows : [];
    //   リストごとの「いま」：今日の分（担当あり）・そのうちまだ今日かけていない会社・残り（数える範囲の終わっていない会社）・今日の分を持っている人
    //   今日の分は終わった会社（done）も入れる（今日かけて終わった会社も「今日かけさせた」うちなので）
    st = (await cx.query(`SELECT (${def.sql}) AS v,
        count(*) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL)::int AS today,
        count(*) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL AND NOT c.done AND (c.last_at IS NULL OR c.last_at < $3))::int AS "todayLeft",
        count(*) FILTER (WHERE c.list_id = ANY($1::int[]) AND NOT c.done AND c.dup_of IS NULL)::int AS "left",
        (array_agg(DISTINCT lower(c.assigned_to)) FILTER (WHERE c.today_day = $2 AND c.assigned_to IS NOT NULL))[1:12] AS who
      FROM mc_call_leads c
      WHERE (c.list_id = ANY($1::int[]) AND NOT c.done AND c.dup_of IS NULL) OR (c.today_day = $2 AND c.assigned_to IS NOT NULL)
      GROUP BY 1`, [scope, today, today0])).rows;
    await cx.query("COMMIT");
  } catch (e) { await cx.query("ROLLBACK").catch(() => {}); throw e; } finally { cx.release(); cutsSlot.done(); }
  const names = await nameMap().catch(() => new Map());
  const v = await measSummarize({ rows, listOf: new Map(at.map((r) => [r.id, r.v])), stats: new Map(st.map((r) => [r.v || "不明", r])), names });
  return { days: rg.days, from: rg.from, to: rg.to, today, minCalls: MEAS_MIN_CALLS, ...v };
}

// 期間（from_to）ごとに覚える。同じ期間を何人が開いても数えるのは1回
const _memos = new Map();
function memoOf(rg) {
  const key = `${rg.from}_${rg.to}`;
  let m = _memos.get(key);
  if (!m) {
    _memos.set(key, (m = { at: 0, day: "", v: null, err: "", run: null }));
    for (const [k, x] of _memos) { if (_memos.size <= MEMO_MAX) break; if (!x.run && k !== key) _memos.delete(k); }
  }
  return m;
}
function kick(m, rg, nameMap) {
  if (m.run) return m.run;
  const t0 = Date.now();
  m.run = compute(rg, nameMap)
    .then((v) => { m.v = v; m.at = Date.now(); m.day = v.today; m.err = ""; console.log(`[mcmeasana] 施策分析を数えました ${rg.from}〜${rg.to} ${Date.now() - t0}ms（リスト ${v.on.length + v.off.length + v.idle.length}本）`); })
    .catch((e) => { m.err = e.message; console.error("[mcmeasana] 施策分析を数えられませんでした", e.message); })
    .finally(() => { m.run = null; });
  return m.run;
}
export const measanaReset = () => { _memos.clear(); };

export function registerMcMeasAna(app, { adminOnly, nameMap }) {
  // 管理者だけ（メンバーの今日の分・リストごとの数字が並ぶため。リスト分析と同じ扱い）
  app.get("/api/mccall/measana", adminOnly(async (req, res) => {
    const rg = listanaRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const m = memoOf(rg);
    //   日をまたいだら、覚えた「今日の分」は前の日のものなので数え直す
    const old = !m.v || Date.now() - m.at > KEEP_MS || m.day !== ymdJst();
    if (req.query.fresh === "1" || old) { const p = kick(m, rg, nameMap); if (req.query.wait === "1") await p; }
    if (!m.v) return res.json({ ok: true, state: m.err && !m.run ? "error" : "counting", error: m.err || "", from: rg.from, to: rg.to, days: rg.days });
    res.json({ ok: true, state: m.run ? "refreshing" : "ready", at: new Date(m.at).toISOString(), ...m.v });
  }));
}
