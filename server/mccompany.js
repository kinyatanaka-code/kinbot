// 会社に番号を付ける（2026-12-14 福井さん「データの作り直し」段階2。オーナーが段階0の数字を見て「実行」）
//
// なぜ作ったか：
//   リスト管理の行（mochica_bales_rows）は、同じ会社が何本ものリストに入っている。今は「統合」（会社名の鍵か電話が同じなら同じ会社）を
//   その場で計算して数えているだけで、会社そのものに番号が無い。番号を付けて、同じ会社の行を1つにまとめ、
//   支店・グループ会社・子会社は1社にまとめずに「関係」として持つ。まとめ方の決まりは server/mcrebuild.js の groupCompanies（1か所）。
//
// 置き場所（会社の番号と関係は、ここの3つの表だけに置く。ほかの表・変数に写さない）：
//   mc_company      … 会社（番号・代表の行・なくなった日と移った先）。名前は代表の行から読む（写さない）
//   mc_company_row  … 行の番号（段階1の mochica_bales_rows.id）→ 会社の番号
//   mc_company_rel  … 会社どうしの関係（a・b・種類）。branch＝b が a の支店・事業所／parent＝a が親会社で b が子会社・グループ会社／
//                     branch_sib＝同じ会社の支店どうし／group＝グループ（ドメインが同じ・名前の頭が同じ別の会社）／
//                     phone＝電話が同じだが会社名に共通点が無い（別の会社。架電画面では親子・支店と分けて「電話が同じ」のリンクで出す）
//   作った晩の数字（確かめに使う）は、段階0と同じ表 mc_rebuild_check の id=2 に置く。
//
// 動き方：
//   ・番号の付け直しは夜の窓（21:00〜翌7:00）だけ（mcnight.js の onNightTick）。毎晩1回、全行を読んでまとめ直し、
//     前の晩の番号を、いちばん多くの行が持っていた会社に引き継ぐ（番号がなるべく変わらないように）。書くのは変わった行だけ（1万行ずつ）。
//   ・昼に取り込んだ行は、その夜まで番号が無い。読み先が新のとき、統合リードの控えは、番号の無い行を今までどおり会社名・電話でつなぐ（mccompanylink.js）。
//   ・読み先のフラグ（統合リードの控えを番号で作るか）は既定が旧。新にできるのは、確かめ（check=company_id）が ok のときだけ。旧にはいつでも戻せる。
//   ・持ち越し（hold）と渡し（handoff）が別の人を指す会社の担当の決め方は mcmodel_owner.js の1か所（既定は handoff）。ここでは数えて見せるだけ。
//   ・AI・外のサービスは呼ばない。
import { dbPool, getSettings, saveSettings } from "./db.js";
import { inNight, nightKey, nightRefuse, onNightTick, regNightJob } from "./mcnight.js";
import { compareRules, loadRows, loadMembers, memberConflicts, REL_LABEL } from "./mcrebuild.js";
import { companyReadMode, setCompanyReadMode } from "./mccompanylink.js";
import { holdHandoffPrefer, setHoldHandoffPrefer } from "./mcmodel_owner.js";

const P = () => dbPool();
const ROWS = "mochica_bales_rows", CO = "mc_company", MAP = "mc_company_row", REL = "mc_company_rel", SEQ = "mc_company_id_seq", CHK = "mc_rebuild_check";
const BATCH = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 会社の番号を、前の晩の番号をなるべく引き継いで決める（DB なし）。
 * groups＝[[行の番号...]]（新しいまとめの会社ごと）、prev＝Map(行の番号 → 前の会社の番号)。番号は文字で扱う。
 * 決まり：前の番号は、その番号の行をいちばん多く持つ会社が引き継ぐ（多い組から順に。1つの番号は1社だけ）。引き継げなかった会社は null（新しい番号を付ける）。
 * 引き継がれなかった前の番号は retired に入れ、行がいちばん多く移った先の会社（intoGroup）を添える（あとで「どこへまとまったか」を辿れるように）
 */
export function assignCompanyIds(groups, prev) {
  const cand = [];   // [行の数, 会社の位置, 前の番号]
  groups.forEach((ids, gi) => {
    const cnt = new Map();
    for (const r of ids) { const p = prev.get(String(r)); if (p != null) cnt.set(String(p), (cnt.get(String(p)) || 0) + 1); }
    for (const [id, c] of cnt) cand.push([c, gi, id]);
  });
  cand.sort((x, y) => y[0] - x[0] || Number(x[2]) - Number(y[2]) || x[1] - y[1]);
  const idOf = new Array(groups.length).fill(null), taken = new Set();
  for (const [, gi, id] of cand) { if (idOf[gi] != null || taken.has(id)) continue; idOf[gi] = id; taken.add(id); }
  const best = new Map();   // 引き継がれなかった番号 → いちばん多く移った先
  for (const [c, gi, id] of cand) { if (taken.has(id)) continue; const b = best.get(id); if (!b || c > b.c) best.set(id, { c, gi }); }
  const retired = [...best].map(([id, b]) => ({ id, intoGroup: b.gi }));
  return { idOf, retired };
}

// ---- 表 ----
//   作り終わるまでの約束（Promise）を共有する。同時に呼ばれても、作り終わる前に表を読みに行かないように（印だけ先に立てると、2つ目の呼び出しが表の無いまま進む）
let _tables = null;
export function ensureCompanyTables() {
  if (!_tables) _tables = makeCompanyTables().catch((e) => { _tables = null; throw e; });
  return _tables;
}
async function makeCompanyTables() {
  await P().query(`CREATE SEQUENCE IF NOT EXISTS ${SEQ}`);
  await P().query(`CREATE TABLE IF NOT EXISTS ${CO} (id BIGINT PRIMARY KEY, rep_row_id BIGINT, made_at TIMESTAMPTZ DEFAULT now(), gone_at TIMESTAMPTZ, merged_into BIGINT)`);
  await P().query(`CREATE TABLE IF NOT EXISTS ${MAP} (row_id BIGINT PRIMARY KEY, company_id BIGINT NOT NULL, at TIMESTAMPTZ DEFAULT now())`);
  await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_company_row_co ON ${MAP} (company_id)`);
  await P().query(`CREATE TABLE IF NOT EXISTS ${REL} (a BIGINT NOT NULL, b BIGINT NOT NULL, kind TEXT NOT NULL, via TEXT, hint TEXT, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (a, b))`);
  await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_company_rel_b ON ${REL} (b)`);
  await P().query(`CREATE TABLE IF NOT EXISTS ${CHK} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
}
const has = async (sql, p) => ((await P().query(sql, p)).rows.length > 0);
const colExists = (t, c) => has(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [t, c]);

// ---- 夜の窓の番号付け ----
const _st = { running: false, step: "", note: "", at: null, error: "", plan: null };
export const companyProgress = () => ({ running: _st.running, step: _st.step, note: _st.note, at: _st.at, error: _st.error,
  writing: _st.plan && !_st.plan.done ? { rows: _st.plan.writes.length, done: _st.plan.wi } : null });

const nameOfRow = (rows) => (i) => String((rows[i] && rows[i].co) || "").slice(0, 60);

/** まとめ直して、書く中身を決める（全行を読む。書かない。番号のシーケンスだけ進める） */
async function computePlan(now) {
  const t0 = Date.now();
  const rows = await loadRows({ withId: true });
  const cmp = compareRules(rows);
  const nu = cmp._new, name = nameOfRow(rows);
  // 会社ごとの行の番号。代表＝その会社で、名前の読める行のうちいちばん先に並んだ行（groupCompanies の rep。会社名の無い行を代表にしない）
  const gIndex = new Map(), groups = [], repOf = [];
  for (let i = 0; i < rows.length; i++) {
    const r = nu.root[i]; let g = gIndex.get(r);
    if (g == null) { g = groups.length; gIndex.set(r, g); groups.push([]); repOf.push(nu.rep[r]); }
    if (rows[i].id != null) groups[g].push(rows[i].id);
  }
  const prev = new Map((await P().query(`SELECT row_id::text AS r, company_id::text AS c FROM ${MAP}`)).rows.map((x) => [x.r, x.c]));
  const { idOf, retired } = assignCompanyIds(groups, prev);
  const need = idOf.filter((x) => x == null).length;
  const fresh = need ? (await P().query(`SELECT nextval('${SEQ}')::text AS id FROM generate_series(1, $1)`, [need])).rows.map((x) => x.id) : [];
  let k = 0; for (let g = 0; g < idOf.length; g++) if (idOf[g] == null) idOf[g] = fresh[k++];
  // 書く行：番号が変わった行・初めての行だけ
  const writes = [];
  groups.forEach((ids, g) => { for (const r of ids) if (prev.get(r) !== idOf[g]) writes.push([r, idOf[g]]); });
  // 会社の表：新しい会社と、代表の行が変わった会社・なくなっていた番号がまた使われた会社だけ
  const old = new Map((await P().query(`SELECT id::text AS id, rep_row_id::text AS rep, gone_at FROM ${CO}`)).rows.map((x) => [x.id, x]));
  const coWrites = [];
  for (let g = 0; g < groups.length; g++) { const rep = rows[repOf[g]].id; const o = old.get(idOf[g]); if (!o || o.rep !== rep || o.gone_at) coWrites.push([idOf[g], rep]); }
  const gone = retired.filter((x) => { const o = old.get(x.id); return o && !o.gone_at; }).map((x) => [x.id, idOf[x.intoGroup]]);
  //   行がどれも今の取り込みに残っていない会社も、なくなった印を付ける（移った先は無い）
  const used = new Set(idOf), goneIds = new Set(gone.map((x) => x[0]));
  for (const [id, o] of old) if (!o.gone_at && !used.has(id) && !goneIds.has(id)) gone.push([id, null]);
  const rels = nu.relations.map((e) => [idOf[gIndex.get(e.p)], idOf[gIndex.get(e.c)], e.kind, e.via, e.hint || ""]);
  // 持ち越し（hold）と渡し（handoff）：新しいまとめで、別の人を指す会社と、その担当の決め（mcmodel_owner.js の1か所）
  const idx = new Map(rows.map((r, i) => [`${r.lk}\u0000${r.rk}`, i]));
  const mem = await loadMembers(idx);
  const hh = memberConflicts(nu.root, mem.holds, mem.handoffs, name);
  const { _old, _new, ...res } = cmp;
  const stats = { ...res, holdHandoff: { ...hh, unmatchedRecords: mem.lost },
    numbering: { companies: groups.length, keptIds: groups.length - need, newIds: need, retiredIds: gone.length, rowsToWrite: writes.length, companiesToWrite: coWrites.length, relations: rels.length },
    computeMs: Date.now() - t0 };
  return { key: nightKey(now), writes, wi: 0, coWrites, ci: 0, gone, rels, stats, done: false };
}

/** 1回ぶん進める。夜の窓の中だけ（force なら窓の外でも）。同時には1つだけ。戻り値＝{ done, step, note } */
export async function companyStep({ force = false, now, maxMs = 8 * 60e3, batch = BATCH, fresh = false } = {}) {
  if (_st.running) return { done: false, step: _st.step, note: "いま動いています" };
  if (!force && !inNight(now)) return { done: false, step: "待ち", note: "夜の窓の外なので動きません" };
  const t0 = Date.now(), over = () => (!force && !inNight(now)) || Date.now() - t0 > maxMs;
  _st.running = true; _st.error = ""; _st.at = new Date().toISOString();
  const fail = (why) => { _st.error = why; _st.note = `止まりました（${_st.step}）：${why}`; return { done: false, step: _st.step, note: _st.note }; };
  try {
    _st.step = "表を用意";
    const t = (await P().query(`SELECT to_regclass('${ROWS}') AS r, to_regclass('mochica_bales_lists') AS l`)).rows[0];
    if (!t.r || !t.l) { _st.step = "表待ち"; _st.note = "リスト管理の表がまだありません"; return { done: false, step: _st.step, note: _st.note }; }
    await ensureCompanyTables();
    // 段階1の行の番号が揃ってから（番号で会社に結ぶため）
    if (!(await colExists(ROWS, "id")) || (await has(`SELECT 1 FROM ${ROWS} WHERE id IS NULL LIMIT 1`))) {
      _st.step = "行の番号待ち"; _st.note = "段階1の行の番号（mochica_bales_rows.id）がまだ揃っていません。揃った夜から始めます";
      return { done: false, step: _st.step, note: _st.note };
    }
    // ① まとめ直す（その夜に1回。force の fresh で作り直す）
    if (!_st.plan || _st.plan.key !== nightKey(now) || (fresh && _st.plan.done)) {
      _st.step = "①まとめ直す"; _st.plan = await computePlan(now);
    }
    const pl = _st.plan;
    if (pl.done) { _st.step = "完了"; _st.note = `今夜の番号付けは終わっています（${pl.stats.numbering.companies}社）`; return { done: true, step: _st.step, note: _st.note }; }
    // ② 会社の表（新しい会社・代表の行が変わった会社）
    _st.step = "②会社を書く";
    while (pl.ci < pl.coWrites.length) {
      if (over()) { _st.note = `会社を書いている途中です（${pl.ci}/${pl.coWrites.length}）。続きは次の見回りで`; return { done: false, step: _st.step, note: _st.note }; }
      const ch = pl.coWrites.slice(pl.ci, pl.ci + batch);
      await P().query(`INSERT INTO ${CO} (id, rep_row_id) SELECT * FROM unnest($1::bigint[], $2::bigint[])
        ON CONFLICT (id) DO UPDATE SET rep_row_id = EXCLUDED.rep_row_id, gone_at = NULL, merged_into = NULL`, [ch.map((x) => x[0]), ch.map((x) => x[1])]);
      pl.ci += ch.length; await sleep(100);
    }
    // ③ 行の番号 → 会社（変わった行だけ。1万行ずつ）
    _st.step = "③行に会社の番号を書く";
    while (pl.wi < pl.writes.length) {
      if (over()) { _st.note = `行に会社の番号を書いている途中です（${pl.wi}/${pl.writes.length}）。続きは次の見回りで`; return { done: false, step: _st.step, note: _st.note }; }
      const ch = pl.writes.slice(pl.wi, pl.wi + batch);
      await P().query(`INSERT INTO ${MAP} (row_id, company_id, at) SELECT x.r, x.c, now() FROM unnest($1::bigint[], $2::bigint[]) AS x(r, c)
        ON CONFLICT (row_id) DO UPDATE SET company_id = EXCLUDED.company_id, at = now()`, [ch.map((x) => x[0]), ch.map((x) => x[1])]);
      pl.wi += ch.length; await sleep(150);   // 取り込みなどの書き込みに順番を譲る
    }
    // ④ 消えた行の番号を外す（行そのものが無くなったときだけ。古い取り込みの行は残っている間は番号も残す＝番号が変わらないように）
    _st.step = "④消えた行を外す";
    await P().query(`DELETE FROM ${MAP} m WHERE NOT EXISTS (SELECT 1 FROM ${ROWS} r WHERE r.id = m.row_id)`);
    // ⑤ ほかの会社にまとまった・行が無くなった番号に印（消さない。移った先を残す）と、関係の入れ替え（毎晩まとめ直す。1つの取引でまとめて入れ替える）
    _st.step = "⑤関係を入れ替える";
    const c = await P().connect();
    try {
      await c.query("BEGIN");
      if (pl.gone.length) await c.query(`UPDATE ${CO} o SET gone_at = now(), merged_into = x.dst FROM unnest($1::bigint[], $2::bigint[]) AS x(id, dst) WHERE o.id = x.id AND o.gone_at IS NULL`,
        [pl.gone.map((x) => x[0]), pl.gone.map((x) => x[1])]);
      await c.query(`DELETE FROM ${REL}`);
      for (let i = 0; i < pl.rels.length; i += 5000) {
        const ch = pl.rels.slice(i, i + 5000);
        await c.query(`INSERT INTO ${REL} (a, b, kind, via, hint) SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::text[], $5::text[]) ON CONFLICT (a, b) DO NOTHING`,
          [ch.map((x) => x[0]), ch.map((x) => x[1]), ch.map((x) => x[2]), ch.map((x) => x[3]), ch.map((x) => x[4])]);
      }
      await c.query(`INSERT INTO ${CHK} (id, result, made_at) VALUES (2, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`,
        [JSON.stringify({ ...pl.stats, done: true, at: new Date().toISOString() })]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    pl.done = true;
    _st.step = "完了"; _st.note = `会社に番号を付けました（${pl.stats.numbering.companies}社・関係 ${pl.rels.length}組。読み先は ${companyReadMode() === "company" ? "新（会社の番号）" : "旧（今の統合）"} のままです）`;
    return { done: true, step: _st.step, note: _st.note };
  } catch (e) { return fail(String(e && e.message || e).slice(0, 200)); }
  finally { _st.running = false; }
}

// ---- 確かめ（check=company_id）----
/**
 * 新旧の確かめ。夜に作った数字（会社の数の新旧・差の上位・関係・除外した鍵・hold/handoff）と、いまの表の様子（番号の無い行・なくなった会社を指す行）を返す。
 * ok＝今夜の番号付けが終わっていて、いま有効な行が全部会社の番号を持ち、なくなった会社を指す行が無い（＝読み先を新にしてよい状態）
 */
export async function companyCheck() {
  const t = (await P().query(`SELECT to_regclass('${ROWS}') AS r, to_regclass('${MAP}') AS m`)).rows[0];
  if (!t.r || !t.m || !(await colExists(ROWS, "id"))) return { ok: false, mode: companyReadMode(), prefer: holdHandoffPrefer(), progress: companyProgress(), note: "会社の番号の表がまだありません（夜の窓で作ります）" };
  const live = (await P().query(`SELECT
      count(*)::int AS rows_now,
      count(m.row_id)::int AS rows_with_company,
      count(*) FILTER (WHERE m.row_id IS NULL)::int AS rows_without_company,
      count(DISTINCT m.company_id)::int AS companies_in_use,
      count(*) FILTER (WHERE co.gone_at IS NOT NULL)::int AS rows_to_gone_company
    FROM ${ROWS} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
    LEFT JOIN ${MAP} m ON m.row_id = r.id LEFT JOIN ${CO} co ON co.id = m.company_id`)).rows[0];
  const rel = (await P().query(`SELECT kind, count(*)::int AS n FROM ${REL} GROUP BY 1`)).rows;
  live.relations = Object.fromEntries(rel.map((x) => [REL_LABEL[x.kind] || x.kind, x.n]));
  live.companies_live = (await P().query(`SELECT count(*)::int AS n FROM ${CO} WHERE gone_at IS NULL`)).rows[0].n;
  const saved = (await P().query(`SELECT result, made_at FROM ${CHK} WHERE id = 2`).catch(() => ({ rows: [] }))).rows[0] || null;
  const last = saved ? saved.result : null;
  const ok = !!(last && last.done) && live.rows_without_company === 0 && live.rows_to_gone_company === 0;
  const note = !last ? "まだ番号を付けていません（夜の窓で自動に付けます）"
    : ok ? "会社の番号は揃っています（統合リードを会社の番号で読んでよい状態です）"
      : live.rows_without_company ? `番号の無い行が ${live.rows_without_company} 行あります（昼に取り込んだ行は、その夜に番号が付きます）`
        : live.rows_to_gone_company ? `なくなった会社を指す行が ${live.rows_to_gone_company} 行あります（番号付けの途中です）` : "今夜の番号付けが終わっていません";
  return { ok, mode: companyReadMode(), prefer: holdHandoffPrefer(), progress: companyProgress(), live, last, lastAt: saved ? saved.made_at : null, note };
}

// ---- 読み先のフラグ（管理者が決める。既定は旧）と、hold/handoff の決め ----
const KEY = "mcCompanyReadMode", PREF = "mcHoldHandoffPrefer";
export async function loadCompanySettings() {
  let s = {}; try { s = (await getSettings()) || {}; } catch { /* 読めなければ既定のまま */ }
  setHoldHandoffPrefer(s[PREF] === "hold" ? "hold" : "handoff");
  if (process.env.MCCALL_COMPANY_READ === "0") return setCompanyReadMode("uni");
  if (process.env.MCCALL_COMPANY_READ === "1") return setCompanyReadMode("company");
  return setCompanyReadMode(s[KEY] === "company" ? "company" : "uni");
}
/** フラグを変える。新（company）にするのは、確かめが ok のときだけ。旧（uni）に戻すのはいつでも */
export async function changeCompanyReadMode(want, by = "") {
  if (process.env.MCCALL_COMPANY_READ === "0" || process.env.MCCALL_COMPANY_READ === "1") throw new Error("環境変数 MCCALL_COMPANY_READ で固定されています。Railway の設定から外すと、ここで切り替えられます");
  if (want === "company") {
    const c = await companyCheck();
    if (!c.ok) throw new Error(`会社の番号で読む前の確かめが通っていません：${c.note}`);
  }
  await saveSettings({ [KEY]: want === "company" ? "company" : "uni" });
  setCompanyReadMode(want);
  console.log(`[mccompany] 統合リードのまとめ方を ${companyReadMode() === "company" ? "会社の番号" : "今の統合（会社名・電話）"} にしました by ${by || "?"}`);
  return companyReadMode();
}
/** hold と handoff が別の人を指すときの決め（handoff／hold）を変える。数字は次の夜の番号付けから変わる */
export async function changeHoldHandoffPrefer(want, by = "") {
  const v = want === "hold" ? "hold" : "handoff";
  await saveSettings({ [PREF]: v });
  setHoldHandoffPrefer(v);
  console.log(`[mccompany] hold と handoff が別の人のときの担当を ${v} にしました by ${by || "?"}`);
  return holdHandoffPrefer();
}

// ---- 架電画面：関係のある会社（あるときだけ出す）----
// 見る側から見た相手の呼び方。branch・parent は向きがある（a＝本社・親会社）。phone は会社名に共通点の無い「電話が同じ」会社
const viewLabel = (kind, meIsA) => kind === "branch" ? (meIsA ? "支店" : "本社")
  : kind === "parent" ? (meIsA ? "子会社" : "親会社") : kind === "branch_sib" ? "同じ会社の支店" : kind === "phone" ? "電話が同じ" : "グループ会社";
const VIEW_ORDER = { 本社: 0, 親会社: 1, 子会社: 2, 支店: 3, 同じ会社の支店: 4, グループ会社: 5, 電話が同じ: 6 };
/**
 * リードの会社と関係のある会社のうち、同じ事業・商材の MOCHICALL のリードがある会社（押すと移れる会社）だけを返す。
 * lead＝mc_call_leads の行（row_id・list_id を使う）。表がまだ無い・番号がまだ無いときは空。
 * 返り値 { items:[{ label, company, lead_id }], more, phone:[{ label, company, lead_id }], phoneMore }
 *   items＝親子・支店・グループ、phone＝「電話が同じ」（会社名に共通点が無いので別の会社にした相手。2026-12-14 オーナー決定）。
 *   画面で親子・支店と見分けられるよう、分けて返す
 */
export async function relatedOfLead(lead, { limit = 6, phoneLimit = 4 } = {}) {
  const none = { items: [], more: 0, phone: [], phoneMore: 0 };
  if (!lead || lead.row_id == null) return none;
  await ensureCompanyTables();   // 起動の直後は DB の用意がまだで表を作れていないことがある。初めての夜より前でも、空の表を読んで「関係なし」を返す（1回だけ）
  const me =(await P().query(`SELECT company_id::text AS cid FROM ${MAP} WHERE row_id = $1`, [lead.row_id])).rows[0];
  if (!me) return none;
  const rs = (await P().query(`SELECT a::text AS a, b::text AS b, kind FROM ${REL} WHERE (a = $1 OR b = $1) LIMIT 60`, [me.cid])).rows;
  if (!rs.length) return none;
  const lab = new Map(rs.map((r) => { const meIsA = r.a === me.cid; return [meIsA ? r.b : r.a, viewLabel(r.kind, meIsA)]; }));
  // その会社の、同じ事業・商材の MOCHICALL のリード（いまのリストを先に。重複にした・閉じたリストは除く）
  const ls = (await P().query(`SELECT DISTINCT ON (m.company_id) m.company_id::text AS cid, c.id AS lead_id, c.company
      FROM ${MAP} m JOIN ${CO} co ON co.id = m.company_id AND co.gone_at IS NULL
      JOIN mc_call_leads c ON c.row_id = m.row_id JOIN mc_call_lists l ON l.id = c.list_id
      JOIN mc_call_lists me ON me.id = $2
      WHERE m.company_id = ANY($1::bigint[]) AND c.dup_of IS NULL AND NOT COALESCE(l.closed, false)
        AND l.biz IS NOT DISTINCT FROM me.biz AND COALESCE(l.product, 'mochica') = COALESCE(me.product, 'mochica')
      ORDER BY m.company_id, (c.list_id = $2) DESC, c.done, c.id`, [[...lab.keys()], lead.list_id])).rows;
  const all = ls.map((x) => ({ label: lab.get(x.cid), company: String(x.company || "").slice(0, 80), lead_id: x.lead_id }))
    .sort((x, y) => (VIEW_ORDER[x.label] ?? 9) - (VIEW_ORDER[y.label] ?? 9) || x.lead_id - y.lead_id);
  const items = all.filter((x) => x.label !== "電話が同じ"), phone = all.filter((x) => x.label === "電話が同じ");
  return { items: items.slice(0, limit), more: Math.max(0, items.length - limit), phone: phone.slice(0, phoneLimit), phoneMore: Math.max(0, phone.length - phoneLimit) };
}

/** 管理者の API と、夜の窓の自動の番号付け */
export function registerMcCompany(app, { adminOnly }) {
  loadCompanySettings().catch(() => {});
  ensureCompanyTables().catch(() => {});   // 新しい表だけ（既存の表には触らない）。架電画面の関係の読みが、表の無い間に失敗し続けないように
  app.get("/api/mccall/company", adminOnly(async (req, res) => {
    const out = { ok: true, mode: companyReadMode(), prefer: holdHandoffPrefer(), progress: companyProgress() };
    if (req.query && (req.query.check === "1" || req.query.check === "company_id")) out.check = await companyCheck();
    res.json(out);
  }));
  // 今すぐ1回進める（夜の窓の外は断る。force=1 で通す）
  app.post("/api/mccall/company/step", adminOnly(async (req, res) => {
    const why = nightRefuse(req, "会社に番号を付ける作業");
    if (why) return res.status(409).json({ error: why, night: true, canForce: true });
    res.json({ ok: true, ...(await companyStep({ force: true, maxMs: 90e3, fresh: !!(req.body && req.body.fresh) })) });
  }));
  app.put("/api/mccall/company/mode", adminOnly(async (req, res) => {
    const want = String((req.body && req.body.mode) || "");
    if (want !== "company" && want !== "uni") return res.status(400).json({ error: "mode は company か uni にしてください" });
    try { res.json({ ok: true, mode: await changeCompanyReadMode(want, req.user) }); } catch (e) { res.status(409).json({ error: String(e.message) }); }
  }));
  app.put("/api/mccall/company/owner-prefer", adminOnly(async (req, res) => {
    const want = String((req.body && req.body.prefer) || "");
    if (want !== "handoff" && want !== "hold") return res.status(400).json({ error: "prefer は handoff か hold にしてください" });
    res.json({ ok: true, prefer: await changeHoldHandoffPrefer(want, req.user), note: "数字（check=company_id の holdHandoff）は、次の夜の番号付けから変わります" });
  }));
  // 試験だけ：MCCALL_COMPANY_BOOT=1 のとき、表ができたらすぐ（夜の窓に関係なく）番号を付ける。本番では使わない
  if (process.env.MCCALL_COMPANY_BOOT === "1") (async () => { for (let i = 0; i < 90; i++) { const r = await companyStep({ force: true, maxMs: 30e3 }).catch(() => ({})); if (r.done) return; await sleep(1000); } })();
  regNightJob("company", "会社に番号を付ける", () => ({ running: _st.running, note: _st.note || _st.step || "まだ動いていません" }));
  let doneKey = "";
  onNightTick(async () => {
    if (_st.running || doneKey === nightKey()) return;
    const r = await companyStep({});
    if (r.done) doneKey = nightKey();   // 終わったら、その夜はもう動かない（翌晩にまた1回まとめ直す）
  });
}
