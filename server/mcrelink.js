// 古いリードを、リスト管理のいまの行につなぎ直す（2026-12-22 福井さん「全件アツい企業なのに、なぜかけるリストに該当しないの？」「つながりも直して」）
//
// なぜ要るか：
//   11月の初期の BALES 取り込みは、行の鍵を中身の sha1 で作っていた。いまの取り込みは BALES のリード番号で作るので、同じ会社でも鍵が合わず、
//   そのリードは「リスト管理に行が無い」扱いになる。グループを今日に入れる・配るときに missing で飛ばされ、「かける」でも関所で止まり、
//   ナーチャリングの例外も効かなかった（12/16 の調べ gateNone で担当ありの約4,800件）。
//
// 決まり：
//   ・つなぐのは相手が1行に決まるときだけ。SF のリード ID が同じ行か、電話と会社名の両方が同じ行。会社名だけ・電話だけではつながない（別の会社に付けないため）。
//   ・SF のリード ID が同じでも、会社名も電話も違うときはつながない（古い ID の付き間違いを広げないため）。
//   ・相手の行にもうリードがあるときはつながない（同じ会社が2件並ばないように）。1つの行に古いリードが2件以上当たるときは、最後にかけたほうだけ。
//   ・変えるのは src_key だけ。担当・履歴・次にかける日時・リストは触らない。かけてよいかは、つないだあとも関所（mcGateRows）が決める。
//   ・元の鍵を mc_relink_log に控え、undo で戻せる。既定は下見（何も書かない）。DB だけ（AI・外の API は呼ばない）
import crypto from "node:crypto";
import { dbPool, mcBalesMainKey, mcGateRows } from "./db.js";
import { noneMatch } from "./mcalloccheck.js";
import { listKeyOfLead, rowKeyOfLead } from "./mcrowlink.js";

const P = () => dbPool();
const dig = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");
const tick = () => new Promise((r) => setImmediate(r));
const CHUNK = 500;

/** つなぐ相手を決める（DB なし）。leads＝古いリード、main＝いまの主のリストの行、taken＝もうリードがある行の鍵の Set */
export async function relinkPlan(leads, main, taken, coKey) {
  const idx = { sid: new Map(), tel: new Map(), co: new Map() }, by = new Map();
  const push = (m, v, k) => { if (!v) return; const a = m.get(v); if (!a) m.set(v, [k]); else if (!a.includes(k)) a.push(k); };
  for (let i = 0; i < main.length; i++) {
    const r = main[i], tels = [dig(r.t1), dig(r.t2)].filter((t) => t.length >= 9), ck = coKey(r.co || "");
    by.set(r.k, { ck, tels }); push(idx.sid, r.sid, r.k); for (const t of tels) push(idx.tel, t, r.k);
    if (i % 5000 === 4999) await tick();   // 2万行を1回で回すとほかの人の画面が待つので、手放しながら進める
  }
  const skip = {}, no = (why) => { skip[why] = (skip[why] || 0) + 1; }, best = new Map();
  for (let i = 0; i < leads.length; i++) {
    if (i % 2000 === 1999) await tick();
    const c = leads[i], m = noneMatch(c, idx, () => "");   // 会社名だけでは決めない
    if (!m.k) { no(m.how); continue; }
    const t = by.get(m.k), ck = coKey(c.company || ""), sameCo = !!ck && ck === t.ck, sameTel = t.tels.includes(dig(c.phone));
    if (m.how === "電話" && !sameCo) { no("電話は同じだが会社名が違う"); continue; }
    if (m.how !== "電話" && !sameCo && !sameTel) { no("SF のリード ID は同じだが会社名も電話も違う"); continue; }
    if (taken.has(m.k)) { no("相手の行にもうリードがある"); continue; }
    const x = { id: c.id, old: c.src_key, k: m.k, how: m.how, at: c.last_at ? new Date(c.last_at).getTime() : 0, company: c.company || "" }, p = best.get(m.k);
    if (p) no("同じ行に当たる古いリードがほかにもある");
    if (!p || x.at > p.at || (x.at === p.at && x.id < p.id)) best.set(m.k, x);
  }
  return { items: [...best.values()], skip };
}

async function read() {
  const mk = await mcBalesMainKey().catch(() => ""); if (!mk) throw new Error("リスト管理の主のリストがありません");
  const ml = (await P().query(`SELECT run_at, status FROM mochica_bales_lists WHERE list_key = $1`, [mk])).rows[0];
  if (!ml || ml.status === "running") throw new Error("リスト管理の取り込みの途中です。終わってからもう一度お試しください");
  //   古いリード：鍵が sha1 で、いまの取り込みに行が無いもの。保管のリスト・担当なしも入れる（グループの会社の多くが担当なしのため）
  const leads = (await P().query(`SELECT c.id, c.src_key, c.company, c.phone, c.sf_lead_id, c.last_at
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id AND NOT l.closed AND COALESCE(l.product, 'mochica') <> 'careermixer'
    WHERE c.src = 'bales' AND NOT c.done AND c.dup_of IS NULL AND ${rowKeyOfLead("c")} ~* '^[0-9a-f]{40}$'
      AND NOT EXISTS (SELECT 1 FROM mochica_bales_rows r JOIN mochica_bales_lists b ON b.list_key = r.list_key AND b.run_at = r.run_at
        WHERE r.list_key = ${listKeyOfLead("c")} AND r.row_key = ${rowKeyOfLead("c")})`)).rows;
  const main = (await P().query(`SELECT r.row_key AS k, left(COALESCE(r.sf->'lead'->>'id', ''), 15) AS sid, COALESCE(r.data->>'companyTel1', '') AS t1, COALESCE(r.data->>'personalTel', '') AS t2, r.data->>'companyName' AS co
    FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.run_at = $2 AND r.dup_of IS NULL`, [mk, ml.run_at])).rows;
  const taken = new Set((await P().query(`SELECT ${rowKeyOfLead("c")} AS k FROM mc_call_leads c WHERE c.src = 'bales' AND ${listKeyOfLead("c")} = $1`, [mk])).rows.map((r) => r.k));
  const { companyKeyOf } = await import("./mcmodel_company.js");
  return { mk, leads, main, ...(await relinkPlan(leads, main, taken, (v) => companyKeyOf(v || ""))) };
}

let _busy = false;
/** 下見・実行。confirm のときは下見の件数（expect）と同じでなければ動かさない */
export async function relinkRun({ confirm = false, expect = null, by = "" } = {}) {
  if (_busy) return { error: "いまつなぎ直しています。少し待ってからもう一度お試しください" };
  _busy = true;
  try {
    const R = await read(), how = R.items.reduce((o, x) => { o[x.how] = (o[x.how] || 0) + 1; return o; }, {});
    const g = R.items.length ? await mcGateRows(R.items.map((x) => ({ l: R.mk, k: x.k })), { stage: "relink", log: false }) : { ok: [], ng: [] };
    const drop = g.ng.reduce((o, x) => { const k = x.drop || x.text || x.why; o[k] = (o[k] || 0) + 1; return o; }, {});
    const head = { old: R.leads.length, n: R.items.length, how, skip: R.skip, gatePass: g.ok.length, gateDrop: drop };
    if (!confirm) return { preview: true, ...head, sample: R.items.slice(0, 20).map((x) => ({ id: x.id, company: x.company, how: x.how })), note: "まだ何も変えていません。よければ relink=true・confirm=true・expect（この n）で実行してください" };
    if (Number(expect) !== R.items.length) return { ...head, error: `下見の件数と違います（いま ${R.items.length}件）。もう一度下見してください` };
    await P().query(`CREATE TABLE IF NOT EXISTS mc_relink_log (run_id TEXT NOT NULL, lead_id INT NOT NULL, old_key TEXT NOT NULL, new_key TEXT NOT NULL, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), undone_at TIMESTAMPTZ, PRIMARY KEY (run_id, lead_id))`);
    const runId = `relink-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
    let done = 0;
    for (let i = 0; i < R.items.length; i += CHUNK) {
      const ch = R.items.slice(i, i + CHUNK);
      //   控えと付け替えは1つの文で（控えだけ・付け替えだけが残らないように）。読んだあとに鍵が変わったリード・リードができた行は飛ばす
      done += (await P().query(`WITH u AS (SELECT * FROM unnest($1::int[], $2::text[], $3::text[]) AS x(id, o, n)),
          up AS (UPDATE mc_call_leads c SET src_key = u.n FROM u WHERE c.id = u.id AND c.src = 'bales' AND c.src_key = u.o
            AND NOT EXISTS (SELECT 1 FROM mc_call_leads k WHERE k.src = 'bales' AND k.src_key = u.n) RETURNING c.id, u.o, u.n)
        INSERT INTO mc_relink_log (run_id, lead_id, old_key, new_key, by_user) SELECT $4, id, o, n, $5 FROM up`,
      [ch.map((x) => x.id), ch.map((x) => x.old), ch.map((x) => `${R.mk}|${x.k}`), runId, String(by || "").slice(0, 200)])).rowCount;
      await tick();
    }
    console.log(`[mcrelink] 古いリード ${done}件をいまの行につなぎ直しました（${runId}）by ${by}`);
    return { ok: true, runId, done, ...head, note: "戻すときは relinkUndo にこの runId" };
  } finally { _busy = false; }
}

/** 取り消し：つなぎ直したあとで鍵がまた変わったリードは触らない */
export async function relinkUndo({ runId, confirm = false, by = "" } = {}) {
  if (!(await P().query(`SELECT to_regclass('mc_relink_log') AS t`)).rows[0].t) return { error: "つなぎ直しの控えがありません" };
  const n = +(await P().query(`SELECT count(*) AS n FROM mc_relink_log g JOIN mc_call_leads c ON c.id = g.lead_id AND c.src_key = g.new_key WHERE g.run_id = $1 AND g.undone_at IS NULL`, [runId])).rows[0].n;
  if (!confirm) return { preview: true, runId, n, note: "よければ confirm=true で元の鍵に戻します" };
  const r = await P().query(`WITH g AS (SELECT lead_id, old_key, new_key FROM mc_relink_log WHERE run_id = $1 AND undone_at IS NULL),
      up AS (UPDATE mc_call_leads c SET src_key = g.old_key FROM g WHERE c.id = g.lead_id AND c.src_key = g.new_key RETURNING c.id)
    UPDATE mc_relink_log l SET undone_at = now() FROM up WHERE l.run_id = $1 AND l.lead_id = up.id`, [runId]);
  console.log(`[mcrelink] つなぎ直しを ${r.rowCount}件 戻しました（${runId}）by ${by}`);
  return { ok: true, runId, undone: r.rowCount };
}
