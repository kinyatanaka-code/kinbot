// ===== BALES の所有者を kinbot の担当へ書き写して、BALES の所有者を見なくする（2026-12-22 福井さん） =====
// 「リスト管理で検索したときの所有者表示と MOCHICALL 画面で検索したときのリードの持ち主が違う。BALES 所有者の表記を一切しないように。
//   表示されるのは常に今の所有者情報のみ」→ 判定も BALES を見ない／先に引き継いでから外す（福井さんが選んだ）。
//
// なぜ書き写すか：
//   kinbot の割り振り（assign_name）が無い会社は、BALES の所有者（もう BALES ではかけていないので古い値）を持ち主として出し・数えていた。
//   本番ではコネクト情報の会社だけで、kinbot の担当あり 468社に対して BALES の所有者だけで持っている会社が 814社あった。
//   そのまま BALES を見なくすると、その会社が「担当なし」になって毎朝ほかの人へ配られてしまう（ナーチャリングをはがさない決まりに反する）。
//   そこで、BALES の所有者しかいない行は、その名前を kinbot の割り振りとして書き写してから、BALES の所有者を見なくする（だれの持ちも変わらない）。
//
// やること（主のリストのいまの取り込みの行だけ）：
//   copy：assign_name が空で、BALES の所有者が入っている行 → assign_name に BALES の所有者の名前をそのまま入れる
//         （今日の分・補充は BALES の書き方の名前（「趙」「岩浪 大己」）で数えているので、名前は変えない）
//   prev：未割り振りに戻した行（assign_name＝__none__）で、戻す前の控え（assign_prev の n）が空のもの → 控えの n に BALES の所有者を入れる
//         （控えの n が空＝「BALES の所有者に戻す」意味だったので、取り消したときに持ち主が消えないように）
//   済んだらスイッチ（設定 mcOwnNoBales）を入れる。入っている間は、主のリストの BALES の所有者の列を空として読む（server/mcmodel_owner.js balesOwnSql）。
//
// 既定は下見（何も書かない）。confirm で書く。書いた行は mc_ownnb_log に控え、undo で元に戻せる（書いたあとで人が変えた行は戻さない）。
// 一度に 1,000 行ずつ書く（行を変えると控えの表 mochica_bales_facts も行ごとに書き直されるため、大きな1回にしない）。
// 環境変数 MC_OWN_BALES=1 で、スイッチを切ったときと同じ（BALES の所有者を今までどおり読む）に戻せる。AI・有料の API は使わない。
import { dbPool, getSettings, saveSettings, mcBalesMainKey, mcBalesMainCol, BALES_NONE, mcOwnerIndexReset } from "./db.js";
import { ownNoBales, ownNoBalesKey, setOwnNoBales } from "./mcmodel_owner.js";

const P = () => dbPool();
const KEY = "mcOwnNoBales";
const CHUNK = 1000;

let _ready = null;
async function ensure() {
  if (_ready) return _ready;
  _ready = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS mc_ownnb_log (
      id SERIAL PRIMARY KEY, run_id TEXT NOT NULL, list_key TEXT NOT NULL, row_key TEXT NOT NULL, kind TEXT NOT NULL,
      val TEXT, old_prev JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now(), by_email TEXT)`);
    await P().query(`CREATE INDEX IF NOT EXISTS mc_ownnb_log_run ON mc_ownnb_log (run_id)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

/** 起動したときにスイッチを読む（読めなければ今までどおり BALES の所有者を読む） */
export async function loadOwnNoBales() {
  if (process.env.MC_OWN_BALES === "1") return setOwnNoBales(false);
  let s = {}; try { s = (await getSettings()) || {}; } catch { return ownNoBales(); }
  const v = s[KEY];
  setOwnNoBales(!!(v && v.on && v.listKey), v && v.listKey);
  mcOwnerIndexReset();
  return ownNoBales();
}

async function main() {
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : "";
  if (!listKey || !col) throw Object.assign(new Error("主のリスト（BALES）が見つかりません"), { code: 404 });
  const l = (await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0];
  if (!l) throw Object.assign(new Error("主のリストが見つかりません"), { code: 404 });
  return { listKey, col, run_at: l.run_at };
}
// 書き写す行の条件（下見と書くときで同じものを使う）。BALES の所有者は data の列をそのまま読む（スイッチに左右されない）
const OWN = `btrim(COALESCE(r.data->>$3,''))`;
const COPY_W = `r.list_key=$1 AND r.run_at=$2 AND COALESCE(r.assign_name,'') = '' AND ${OWN} <> ''`;
const PREV_W = `r.list_key=$1 AND r.run_at=$2 AND r.assign_name = '${BALES_NONE}' AND r.assign_prev IS NOT NULL AND COALESCE(r.assign_prev->>'n','') = '' AND ${OWN} <> ''`;

/** 下見：何行を書き写すか（人ごと）・コネクト情報の会社の数・スイッチの状態。何も書かない */
export async function ownNbPreview() {
  const m = await main(); const p = [m.listKey, m.run_at, m.col];
  const [by, prev, auto, last] = await Promise.all([
    P().query(`SELECT ${OWN} AS who, count(*)::int AS n,
        count(*) FILTER (WHERE COALESCE(r.data->>'lastLeadStageName','') ~ '(コネクト情報|ジャッジ)')::int AS connect
      FROM mochica_bales_rows r WHERE ${COPY_W} GROUP BY 1 ORDER BY 2 DESC`, p).then((x) => x.rows),
    P().query(`SELECT count(*)::int AS n FROM mochica_bales_rows r WHERE ${PREV_W}`, p).then((x) => x.rows[0].n),
    //   補充で自動に付いた担当（auto:）と BALES の所有者が別の人の行：今は「かける」で BALES の所有者のほうを持ち主に見ている。
    //   スイッチを入れると、表・今日の分と同じく自動で付いた担当の持ちになる（書き写しはしない。数だけ見せる）
    P().query(`SELECT count(*)::int AS n FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND COALESCE(r.assign_name,'') NOT IN ('', '${BALES_NONE}') AND ${OWN} <> ''
        AND regexp_replace(r.assign_name, '[\\s　]+', '', 'g') <> regexp_replace(${OWN}, '[\\s　]+', '', 'g')
        AND EXISTS (SELECT 1 FROM mochica_bales_hold h WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = r.assign_name AND h.src LIKE 'auto:%')`, p).then((x) => x.rows[0].n),
    ensure().then(() => P().query(`SELECT run_id, count(*)::int AS n, max(at) AS at, max(by_email) AS by FROM mc_ownnb_log GROUP BY run_id ORDER BY max(at) DESC LIMIT 3`)).then((x) => x.rows),
  ]);
  const copy = by.reduce((t, x) => t + x.n, 0);
  return { listKey: m.listKey, col: m.col, on: ownNoBales(), envOff: process.env.MC_OWN_BALES === "1",
    copy, connect: by.reduce((t, x) => t + x.connect, 0), prev, autoDiffer: auto, by, runs: last,
    note: ownNoBales() ? "スイッチは入っています（BALES の所有者は見ていません）。取り消すときは undo に runId を渡してください"
      : `下見だけ。confirm=true で、${copy.toLocaleString()}行の BALES の所有者を kinbot の担当へ書き写し、${prev.toLocaleString()}行の控えを直してから、BALES の所有者を見なくします` };
}

/** 書き写してスイッチを入れる。expect（下見の copy）と合わなければ書かない（下見のあとで中身が変わったときに気づけるように） */
export async function ownNbRun({ expect, by = "" } = {}) {
  await ensure();
  const m = await main(); const p = [m.listKey, m.run_at, m.col];
  const pv = await ownNbPreview();
  if (expect == null || Number(expect) !== pv.copy) throw Object.assign(new Error(`下見の件数（${pv.copy}行）を expect に入れてください（いま渡された値：${expect ?? "なし"}）`), { code: 409 });
  const runId = `ownnb-${Date.now()}`;
  let copied = 0, fixed = 0;
  // copy：1,000 行ずつ。書いた行と名前を控えに残す（同じ1回の SQL の中で控えと書き込みをするので、途中で止まっても控えと中身はずれない）
  for (;;) {
    const r = await P().query(`WITH t AS (SELECT r.list_key, r.row_key, ${OWN} AS v FROM mochica_bales_rows r WHERE ${COPY_W} LIMIT ${CHUNK} FOR UPDATE SKIP LOCKED),
        u AS (UPDATE mochica_bales_rows r SET assign_name = t.v FROM t WHERE r.list_key = t.list_key AND r.row_key = t.row_key AND COALESCE(r.assign_name,'') = '' RETURNING r.list_key, r.row_key, t.v)
      INSERT INTO mc_ownnb_log (run_id, list_key, row_key, kind, val, by_email) SELECT $4, list_key, row_key, 'copy', v, $5 FROM u`, [...p, runId, by]);
    copied += r.rowCount; if (r.rowCount < CHUNK) break;
  }
  // prev：未割り振りに戻した行の控え（戻すと BALES の所有者に戻る意味だったもの）に名前を入れる
  for (;;) {
    const r = await P().query(`WITH t AS (SELECT r.list_key, r.row_key, ${OWN} AS v, r.assign_prev AS op FROM mochica_bales_rows r WHERE ${PREV_W} LIMIT ${CHUNK} FOR UPDATE SKIP LOCKED),
        u AS (UPDATE mochica_bales_rows r SET assign_prev = jsonb_set(r.assign_prev, '{n}', to_jsonb(t.v)) FROM t WHERE r.list_key = t.list_key AND r.row_key = t.row_key RETURNING r.list_key, r.row_key, t.v, t.op)
      INSERT INTO mc_ownnb_log (run_id, list_key, row_key, kind, val, old_prev, by_email) SELECT $4, list_key, row_key, 'prev', v, op, $5 FROM u`, [...p, runId, by]);
    fixed += r.rowCount; if (r.rowCount < CHUNK) break;
  }
  await saveSettings({ [KEY]: { on: true, listKey: m.listKey, runId, at: new Date().toISOString(), by } });
  if (process.env.MC_OWN_BALES !== "1") setOwnNoBales(true, m.listKey);
  mcOwnerIndexReset();
  console.log(`[mcownnb] BALES の所有者を kinbot の担当へ書き写しました：${copied}行・控え ${fixed}行（${runId}）by ${by || "?"}`);
  return { ok: true, runId, copied, fixed, on: ownNoBales() };
}

/** 取り消し：スイッチを切り、その回に書いた行を戻す（書いたあとで人が変えた行はそのまま） */
export async function ownNbUndo({ runId, by = "" } = {}) {
  await ensure();
  if (!/^ownnb-\d+$/.test(String(runId || ""))) throw Object.assign(new Error("runId（ownnb-…）を渡してください"), { code: 400 });
  await saveSettings({ [KEY]: { on: false, listKey: ownNoBalesKey(), undoneRun: runId, at: new Date().toISOString(), by } });
  setOwnNoBales(false);
  const a = await P().query(`UPDATE mochica_bales_rows r SET assign_name = NULL FROM mc_ownnb_log g
      WHERE g.run_id = $1 AND g.kind = 'copy' AND r.list_key = g.list_key AND r.row_key = g.row_key AND r.assign_name = g.val`, [runId]);
  const b = await P().query(`UPDATE mochica_bales_rows r SET assign_prev = g.old_prev FROM mc_ownnb_log g
      WHERE g.run_id = $1 AND g.kind = 'prev' AND r.list_key = g.list_key AND r.row_key = g.row_key AND r.assign_prev->>'n' = g.val`, [runId]);
  mcOwnerIndexReset();
  console.log(`[mcownnb] 書き写しを取り消しました：${a.rowCount}行・控え ${b.rowCount}行（${runId}）by ${by || "?"}`);
  return { ok: true, runId, restored: a.rowCount, prevRestored: b.rowCount, on: ownNoBales() };
}

export function registerMcOwnNb(app, { adminOnly, me }) {
  loadOwnNoBales().catch((e) => console.warn("[mcownnb] スイッチを読めませんでした（BALES の所有者を今までどおり読みます）", e.message));
  const fail = (res, e) => res.status(e.code || 500).json({ error: e.message });
  //   下見（読むだけ）
  app.get("/api/mccall/owner-nobales", adminOnly(async (req, res) => { try { res.json({ ok: true, ...(await ownNbPreview()) }); } catch (e) { fail(res, e); } }));
  //   書き写してスイッチを入れる（confirm=true と expect＝下見の copy が要る）
  app.post("/api/mccall/owner-nobales", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (b.confirm !== true) return res.status(400).json({ error: "confirm=true と expect（下見の copy の件数）を付けてください" });
    try { res.json(await ownNbRun({ expect: b.expect, by: me(req) })); } catch (e) { fail(res, e); }
  }));
  //   取り消し
  app.post("/api/mccall/owner-nobales/undo", adminOnly(async (req, res) => {
    try { res.json(await ownNbUndo({ runId: (req.body || {}).runId, by: me(req) })); } catch (e) { fail(res, e); }
  }));
}
