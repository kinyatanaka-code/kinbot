// 行に番号を付ける（2026-12-13 福井さん「データの作り直し」段階1・単位1）
//   リスト管理の行（mochica_bales_rows）に id を、MOCHICALL のリード（mc_call_leads）に row_id（その行の id）を持たせる。
//   今まで、リードと行は src_key＝「リストの鍵|行の鍵」という文字でつながっていた。番号でつなげるようにして、割る・つなぐ書き方を無くすための土台。
//
// 「ADD COLUMN id BIGSERIAL」は流さない（既存の十数万行を全部書き直して、表がロックされるため）。4手に分ける：
//   ① id BIGINT を空のまま足す（行は書き直さない・一瞬で終わる）
//   ② 1万行ずつ埋める（夜の窓 21:00〜翌7:00 の中だけ。mcnight.js の onNightTick から。途中で止まっても、id が空の行から続きをやる）
//   ③ 既定値（シーケンス）を付ける ← 埋める前に付ける（あとから入る行が空のままにならないよう。既存の行は書き直されない）
//   ④ CREATE UNIQUE INDEX CONCURRENTLY（書き込みを止めずに作る）
//   そのあとリードの row_id を src_key から埋め、外部キーは NOT VALID で付けてから VALIDATE する（検証の間も書き込みは止まらない）。
//
// 両方に書く：リードを入れる・src_key を変えるときは DB の決まり（トリガー）が row_id を付け、行があとから入るときも
//   行側の決まりがリードの row_id を付ける。書く側のコード（addLeadUnique など）は変えていない。決まりは例外で止めない（失敗してもリードは入る）。
//
// 読み先は変えない：mcrowlink.js のフラグが「新」になるまで、読む側は今までどおり src_key。
//   外部キーは ON DELETE SET NULL（行を消してもリードは残り、row_id が空になる）。
import { dbPool, getSettings, saveSettings } from "./db.js";
import { inNight, nightKey, nightRefuse, onNightTick, regNightJob } from "./mcnight.js";
import { rowOfLead, leadOfRow, setRowLinkMode, rowLinkMode } from "./mcrowlink.js";

const P = () => dbPool();
const ROWS = "mochica_bales_rows", LEADS = "mc_call_leads", SEQ = "mochica_bales_rows_id_seq";
const BATCH = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1文ずつ、ロックを待つ時間に上限を付けて流す（長い取り込みの最中に、DDL が待ち行列の先頭に居座って全部を止めないため）
async function ddl(sql, ms = 3000) {
  const c = await P().connect();
  try { await c.query(`SET lock_timeout = '${ms}ms'`); await c.query(sql); return ""; }
  catch (e) { return String(e && e.message || e).slice(0, 200); }
  finally { await c.query("RESET lock_timeout").catch(() => {}); c.release(); }
}
const has = async (sql, p) => ((await P().query(sql, p)).rows.length > 0);
const colExists = (t, c) => has(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [t, c]);
const trgExists = (t, n) => has(`SELECT 1 FROM pg_trigger WHERE tgname = $1 AND tgrelid = $2::regclass AND NOT tgisinternal`, [n, t]);

// 進み具合（メモリ。再起動したら DB の様子から続きを数え直す）
const _st = { running: false, step: "", note: "", rowsFilled: 0, leadsFilled: 0, at: null, error: "" };
export const rowIdProgress = () => ({ ..._st });

/** 1回ぶん進める。夜の窓の中だけ（force なら窓の外でも）。同時には1つだけ。戻り値＝{ done, step, note } */
export async function rowIdStep({ force = false, now, maxMs = 4 * 60e3, batch = BATCH } = {}) {
  if (_st.running) return { done: false, step: _st.step, note: "いま動いています" };
  if (!force && !inNight(now)) return { done: false, step: "待ち", note: "夜の窓の外なので動きません" };
  const stop = () => !force && !inNight(now);   // 窓が閉じたら、きりのよい所（1まとまり）で止まる
  const t0 = Date.now(), over = () => stop() || Date.now() - t0 > maxMs;
  _st.running = true; _st.error = ""; _st.at = new Date().toISOString();
  const fail = (step, why) => { _st.step = step; _st.error = why; _st.note = `止まりました（${step}）：${why}`; return { done: false, step, note: _st.note }; };
  try {
    // 表が無ければ何もしない（取り込みもリードもまだ無い）
    const t = (await P().query(`SELECT to_regclass('${ROWS}') AS r, to_regclass('${LEADS}') AS l`)).rows[0];
    if (!t.r || !t.l) return { done: false, step: "表待ち", note: "リスト管理の表かリードの表がまだありません" };
    let e;
    // ① 列（空のまま足す）
    if (!(await colExists(ROWS, "id"))) { _st.step = "①行の id を足す"; if ((e = await ddl(`ALTER TABLE ${ROWS} ADD COLUMN id BIGINT`))) return fail(_st.step, e); }
    if (!(await colExists(LEADS, "row_id"))) { _st.step = "①リードの row_id を足す"; if ((e = await ddl(`ALTER TABLE ${LEADS} ADD COLUMN row_id BIGINT`))) return fail(_st.step, e); }
    // ③ 既定値（シーケンス）。埋める前に付けて、あとから入る行に番号が付くようにする
    if (!(await has(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind = 'S'`, [SEQ]))) { _st.step = "③シーケンスを作る"; if ((e = await ddl(`CREATE SEQUENCE IF NOT EXISTS ${SEQ}`))) return fail(_st.step, e); }
    if (!(await has(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'id' AND column_default IS NOT NULL AND table_schema = current_schema()`, [ROWS]))) {
      _st.step = "③既定値を付ける"; if ((e = await ddl(`ALTER TABLE ${ROWS} ALTER COLUMN id SET DEFAULT nextval('${SEQ}')`))) return fail(_st.step, e);
    }
    // 両方に書く決まり（トリガー）
    if (!(await trgExists(LEADS, "mc_call_leads_row_id_trg"))) {
      _st.step = "リードの row_id を付ける決まり";
      await P().query(`CREATE OR REPLACE FUNCTION mc_call_leads_row_id_fn() RETURNS trigger LANGUAGE plpgsql AS $f$
        DECLARE l TEXT;
        BEGIN
          BEGIN
            IF NEW.src = 'bales' AND position('|' in NEW.src_key) > 0 THEN
              l := split_part(NEW.src_key, '|', 1);
              NEW.row_id := (SELECT r.id FROM ${ROWS} r WHERE r.list_key = l AND r.row_key = substr(NEW.src_key, length(l) + 2) LIMIT 1);
            ELSE NEW.row_id := NULL; END IF;
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
          RETURN NEW;
        END $f$`);
      if ((e = await ddl(`CREATE TRIGGER mc_call_leads_row_id_trg BEFORE INSERT OR UPDATE OF src, src_key ON ${LEADS} FOR EACH ROW EXECUTE FUNCTION mc_call_leads_row_id_fn()`))) return fail(_st.step, e);
    }
    if (!(await trgExists(ROWS, "mochica_bales_rows_id_link_trg"))) {
      _st.step = "行があとから入るときにリードの row_id を付ける決まり";
      await P().query(`CREATE OR REPLACE FUNCTION mochica_bales_rows_id_link_fn() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN
          BEGIN
            UPDATE ${LEADS} c SET row_id = n.id FROM nt n
              WHERE c.src = 'bales' AND c.row_id IS NULL AND n.id IS NOT NULL AND c.src_key = n.list_key || '|' || n.row_key;
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
          RETURN NULL;
        END $f$`);
      if ((e = await ddl(`CREATE TRIGGER mochica_bales_rows_id_link_trg AFTER INSERT ON ${ROWS} REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION mochica_bales_rows_id_link_fn()`))) return fail(_st.step, e);
    }
    // ② 行の id を 1万行ずつ埋める（id が空の行だけ。途中で止まっても続きから）
    _st.step = "②行の id を埋める";
    for (;;) {
      if (over()) { _st.note = `行の id を埋めている途中です（ここまで ${_st.rowsFilled} 行）。次の夜に続きから`; return { done: false, step: _st.step, note: _st.note }; }
      const r = await P().query(`UPDATE ${ROWS} r SET id = nextval('${SEQ}') FROM (SELECT list_key, row_key FROM ${ROWS} WHERE id IS NULL LIMIT $1) x
        WHERE r.list_key = x.list_key AND r.row_key = x.row_key AND r.id IS NULL`, [batch]);
      _st.rowsFilled += r.rowCount;
      if (r.rowCount < batch) break;
      await sleep(150);   // 取り込みなどの書き込みに順番を譲る
    }
    // リードの row_id を src_key から埋める（リードの id の順に1万件ずつ。行が見つからないリードは空のまま）
    _st.step = "②リードの row_id を埋める";
    for (let cursor = 0;;) {
      if (over()) { _st.note = `リードの row_id を埋めている途中です（ここまで ${_st.leadsFilled} 件）。次の夜に続きから`; return { done: false, step: _st.step, note: _st.note }; }
      const hi = (await P().query(`SELECT max(id) AS hi FROM (SELECT id FROM ${LEADS} WHERE src = 'bales' AND id > $1 ORDER BY id LIMIT $2) t`, [cursor, batch])).rows[0].hi;
      if (hi == null) break;
      const r = await P().query(`UPDATE ${LEADS} c SET row_id = r.id FROM ${ROWS} r
        WHERE c.src = 'bales' AND c.id > $1 AND c.id <= $2 AND c.row_id IS DISTINCT FROM r.id AND r.id IS NOT NULL
          AND r.list_key = split_part(c.src_key, '|', 1) AND r.row_key = substr(c.src_key, length(split_part(c.src_key, '|', 1)) + 2) AND c.src_key = r.list_key || '|' || r.row_key`, [cursor, hi]);
      _st.leadsFilled += r.rowCount; cursor = hi;
      await sleep(150);
    }
    // ④ 索引（書き込みを止めずに作る）。途中で失敗して「無効」のまま残った索引は消して作り直す
    for (const [name, sql] of [["mochica_bales_rows_id_uq", `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS mochica_bales_rows_id_uq ON ${ROWS} (id)`],
      ["ix_mc_call_leads_row_id", `CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_mc_call_leads_row_id ON ${LEADS} (row_id) WHERE row_id IS NOT NULL`]]) {
      _st.step = `④索引 ${name}`;
      const bad = (await P().query(`SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1 AND NOT i.indisvalid`, [name])).rowCount;
      if (bad) { if ((e = await ddl(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`))) return fail(_st.step, e); }
      if (over()) return { done: false, step: _st.step, note: "夜の窓が閉じたので、索引は次の夜に作ります" };
      if ((e = await ddl(sql, 5000))) return fail(_st.step, e);
    }
    // 外部キー（NOT VALID で付けてから VALIDATE）
    _st.step = "外部キー";
    if (!(await has(`SELECT 1 FROM pg_constraint WHERE conname = 'mc_call_leads_row_fk'`))) {
      if ((e = await ddl(`ALTER TABLE ${LEADS} ADD CONSTRAINT mc_call_leads_row_fk FOREIGN KEY (row_id) REFERENCES ${ROWS} (id) ON DELETE SET NULL NOT VALID`))) return fail(_st.step, e);
    }
    if (await has(`SELECT 1 FROM pg_constraint WHERE conname = 'mc_call_leads_row_fk' AND NOT convalidated`)) {
      // 埋めている間に行が消えて、番号だけ残ったリードは空に戻す（検証が落ちないように）
      await P().query(`UPDATE ${LEADS} c SET row_id = NULL WHERE c.row_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${ROWS} r WHERE r.id = c.row_id)`);
      if (over()) return { done: false, step: _st.step, note: "夜の窓が閉じたので、外部キーの検証は次の夜に行います" };
      if ((e = await ddl(`ALTER TABLE ${LEADS} VALIDATE CONSTRAINT mc_call_leads_row_fk`, 60000))) return fail("外部キーの検証", e);
    }
    _st.step = "完了"; _st.note = "行の id・リードの row_id・索引・外部キーが揃いました（読み先はまだ旧のままです）";
    return { done: true, step: _st.step, note: _st.note };
  } catch (e) { return fail(_st.step || "不明", String(e && e.message || e).slice(0, 200)); }
  finally { _st.running = false; }
}

/** 新旧の結合が一致するかを、クエリ1本で見る（読み取り）。行の id の空き・リードの row_id の食い違い・実際の結合の件数 */
export async function rowIdCheck() {
  const t = (await P().query(`SELECT to_regclass('${ROWS}') AS r, to_regclass('${LEADS}') AS l`)).rows[0];
  if (!t.r || !t.l) return { ok: false, note: "表がまだありません" };
  if (!(await colExists(ROWS, "id")) || !(await colExists(LEADS, "row_id"))) return { ok: false, note: "id・row_id の列がまだありません（夜の窓で作ります）" };
  const kMatch = `k.list_key = split_part(c.src_key, '|', 1) AND k.row_key = substr(c.src_key, length(split_part(c.src_key, '|', 1)) + 2) AND c.src_key = k.list_key || '|' || k.row_key`;
  const r = (await P().query(`SELECT
      (SELECT count(*) FROM ${ROWS}) AS rows_total,
      (SELECT count(*) FROM ${ROWS} WHERE id IS NULL) AS rows_no_id,
      (SELECT count(*) FROM (SELECT id FROM ${ROWS} WHERE id IS NOT NULL GROUP BY id HAVING count(*) > 1) d) AS rows_dup_id,
      count(*) AS leads_bales,
      count(*) FILTER (WHERE k.list_key IS NOT NULL) AS by_key,
      count(*) FILTER (WHERE c.row_id IS NOT NULL) AS by_id,
      count(*) FILTER (WHERE k.list_key IS NOT NULL AND c.row_id IS DISTINCT FROM k.id) AS key_not_id,
      count(*) FILTER (WHERE c.row_id IS NOT NULL AND k.list_key IS NULL) AS id_not_key
    FROM ${LEADS} c LEFT JOIN ${ROWS} k ON ${kMatch} WHERE c.src = 'bales'`)).rows[0];
  // 実際の結合の件数：リードから行を引く・行からリードを引く、を旧と新で数える（ヘルパーが作る式そのもの）
  const j = (await P().query(`SELECT
      (SELECT count(*) FROM ${LEADS} c JOIN ${ROWS} r ON ${rowOfLead("c", "r", { mode: "src_key" })}) AS lead_to_row_old,
      (SELECT count(*) FROM ${LEADS} c JOIN ${ROWS} r ON ${rowOfLead("c", "r", { mode: "id" })}) AS lead_to_row_new,
      (SELECT count(*) FROM ${ROWS} r JOIN ${LEADS} c ON ${leadOfRow("c", "r", { mode: "src_key" })}) AS row_to_lead_old,
      (SELECT count(*) FROM ${ROWS} r JOIN ${LEADS} c ON ${leadOfRow("c", "r", { mode: "id" })}) AS row_to_lead_new`)).rows[0];
  const n = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]));
  const out = { ...n(r), ...n(j) };
  out.ok = out.rows_no_id === 0 && out.rows_dup_id === 0 && out.key_not_id === 0 && out.id_not_key === 0 && out.lead_to_row_old === out.lead_to_row_new && out.row_to_lead_old === out.row_to_lead_new;
  out.note = out.ok ? "新旧の結合は一致しています（番号で読んでよい状態です）" : "一致していません。行の id の空き（rows_no_id）・リードの row_id の食い違い（key_not_id・id_not_key）・結合の件数の差を見てください";
  return out;
}

// ---- 読み先のフラグ（管理者が決める。既定は旧） ----
const KEY = "mcRowLinkMode";
export async function loadRowLinkMode() {
  if (process.env.MCCALL_ROWID_READ === "0") return setRowLinkMode("src_key");
  if (process.env.MCCALL_ROWID_READ === "1") return setRowLinkMode("id");
  try { const s = await getSettings(); return setRowLinkMode(s && s[KEY] === "id" ? "id" : "src_key"); } catch { return rowLinkMode(); }
}
/** フラグを変える。新（id）にするのは、新旧の結合が一致しているときだけ。旧に戻すのはいつでも */
export async function changeRowLinkMode(want, by = "") {
  if (process.env.MCCALL_ROWID_READ === "0" || process.env.MCCALL_ROWID_READ === "1") throw new Error("環境変数 MCCALL_ROWID_READ で固定されています。Railway の設定から外すと、ここで切り替えられます");
  if (want === "id") {
    const c = await rowIdCheck();
    if (!c.ok) throw new Error(`番号で読む前の確かめが通っていません：${c.note}`);
  }
  await saveSettings({ [KEY]: want === "id" ? "id" : "src_key" });
  setRowLinkMode(want);
  console.log(`[mcrowid] 行とリードの結び方を ${rowLinkMode() === "id" ? "番号（row_id）" : "文字（src_key）"} にしました by ${by || "?"}`);
  return rowLinkMode();
}

/** 管理者の API と、夜の窓の自動の進め */
export function registerMcRowId(app, { adminOnly }) {
  loadRowLinkMode().catch(() => {});
  app.get("/api/mccall/rowid", adminOnly(async (req, res) => {
    const out = { ok: true, mode: rowLinkMode(), progress: rowIdProgress() };
    if (req.query && (req.query.check === "1" || req.query.check === "row_id")) out.check = await rowIdCheck();
    res.json(out);
  }));
  // 今すぐ1回進める（夜の窓の外は断る。force=1 で通す）
  app.post("/api/mccall/rowid/step", adminOnly(async (req, res) => {
    const why = nightRefuse(req, "行に番号を付ける作業");
    if (why) return res.status(409).json({ error: why, night: true, canForce: true });
    res.json({ ok: true, ...(await rowIdStep({ force: true, maxMs: 60e3 })) });
  }));
  app.put("/api/mccall/rowid/mode", adminOnly(async (req, res) => {
    const want = String((req.body && req.body.mode) || "");
    if (want !== "id" && want !== "src_key") return res.status(400).json({ error: "mode は id か src_key にしてください" });
    try { res.json({ ok: true, mode: await changeRowLinkMode(want, req.user) }); } catch (e) { res.status(409).json({ error: String(e.message) }); }
  }));
  // 試験だけ：MCCALL_ROWID_BOOT=1 のとき、表ができたらすぐ（夜の窓に関係なく）番号を付けて決まり（トリガー）を入れる。
  //   既存の流れの試験を MCCALL_ROWID_READ=1（番号で読む）でも回して、旧と同じ結果になるかを比べるため。本番では使わない
  if (process.env.MCCALL_ROWID_BOOT === "1") (async () => { for (let i = 0; i < 90; i++) { const r = await rowIdStep({ force: true, maxMs: 30e3 }).catch(() => ({})); if (r.done) return; await sleep(1000); } })();
  regNightJob("rowid", "行に番号を付ける", () => ({ running: _st.running, note: _st.note || _st.step || "まだ動いていません" }));
  let doneKey = "";
  onNightTick(async () => {
    if (_st.running || doneKey === nightKey()) return;
    const r = await rowIdStep({});
    if (r.done) doneKey = nightKey();   // 揃ったら、その夜はもう見に行かない（翌晩はまた1回だけ見る。揃っていれば何もせず終わる）
  });
}
