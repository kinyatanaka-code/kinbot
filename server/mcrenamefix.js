// 社名変更の書き換え：調べ（server/mcrename.js）で国税庁の変更履歴に裏付けられた会社だけを、今の社名に直す（2026-12-24 福井さん「最新のものにして」）
//
// なぜ気をつけるか：
//   社名は、禁止の名簿・商談中の取引先・マイナビの証拠・従業員数の調べなどを結ぶ鍵にもなっている。社名だけを書き換えると、
//   「旧社名で禁止になっていた会社」にかけてしまう・「旧社名で集めた証拠」が見えなくなって、かけるリストから落ちる。
//
// 決まり：
//   ・直すのは調べの結果が ok（社名変更）のものだけ。履歴をまだ全部読んでいないうちは直さない
//   ・旧社名だけが、禁止の名簿・禁止企業のシート・商談中や利用中の取引先・今日以降の商談の予定に当たる会社は直さない（hold。理由を付けて返す）
//   ・直すのは、リスト管理の行（データの社名の項目）と、その行につながる MOCHICALL のリードの社名。SF・BALES には書かない
//   ・旧社名は残す：行は nameWas・nameWasAt・nameWasNo、リードは info.nameWas（旧社名でも検索で見つかる）
//   ・社名の鍵で持っている調べ（証拠）は、新しい社名の分が無いときだけ写す（元の分は消さない）
//   ・読んだときと同じ社名のままの行だけを直す（その間に人が直した行には触らない）
//   ・1回ごとに番号（run）を付けて控え（mc_rename_log）を残し、丸ごと戻せる。戻すときも、直したあとに人が変えた社名には触らない
import { dbPool, loadApproachBans, approachBanHitSync, approachCoKey } from "./db.js";
import { companyKeyOf } from "./mcmodel_company.js";
import { renameItems, invalidateRenamePlan } from "./mcrename.js";

const P = () => dbPool();
const LOG = "mc_rename_log";
export const NAME_COLS = ["companyName", "company_name", "会社情報：会社名"];
// 社名の鍵（ckey）を主キーに持つ調べの表。無い表は飛ばす。禁止を確かめて OK にした記録（mc_ban_ok）は写さない（止まる側に倒す）
export const EVIDENCE = ["mc_mynavi", "mc_cut_web", "mc_size", "mc_ats", "mc_hires_free", "mc_biz_hours", "mc_flow_force", "mc_intent_snap", "mc_intent_media"];
const HOLD = { ban: "旧社名で禁止の名簿にある", ng: "アプローチ禁止企業のシートで止めている", busy: "旧社名で商談中・利用中の取引先にある", meet: "旧社名で今日以降の商談の予定がある" };

let _tables = null;
function ensureLog() {
  if (!_tables) _tables = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS ${LOG} (id BIGSERIAL PRIMARY KEY, run TEXT NOT NULL, kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL DEFAULT '', old_v JSONB, new_v TEXT, corp_no TEXT, by_who TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), undone BOOLEAN NOT NULL DEFAULT false)`);
    await P().query(`CREATE INDEX IF NOT EXISTS mc_rename_log_run ON ${LOG} (run)`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}
const chunks = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
const breathe = () => new Promise((r) => setTimeout(r, 30));   // 架電画面を待たせないよう、まとまりごとに一度ゆずる

/** 旧社名だけが当たる守りの理由（新しい社名でも同じに止まるなら、直しても守りは外れないので理由にしない） */
export function holdWhy({ co, now, ng }, g) {
  if (ng) return "ng";
  const nameBan = (c) => !!g.ban(c), k0 = approachCoKey(co), k1 = approachCoKey(now);
  if (nameBan(co) && !nameBan(now)) return "ban";
  if (g.busy.has(k0) && !g.busy.has(k1)) return "busy";
  const c0 = companyKeyOf(co), c1 = companyKeyOf(now);
  if (g.meet.has(c0) && !g.meet.has(c1)) return "meet";
  return "";
}
async function guards() {
  await loadApproachBans(true);   // 読めなければここで止まる（守りを確かめられないまま直さない）
  const busy = new Set((await P().query(`SELECT ckey FROM mc_sf_accts`)).rows.map((r) => r.ckey).filter((k) => k && k.length >= 2));
  const meet = new Set((await P().query(`SELECT DISTINCT l.company FROM mc_call_logs g JOIN mc_call_leads l ON l.id = g.lead_id
    WHERE NOT g.undone AND g.apo_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')`)).rows.map((r) => companyKeyOf(r.company || "")).filter((k) => k.length >= 3));
  return { ban: (c) => approachBanHitSync({ company: c }), busy, meet };
}

/** 直す行の一覧を作る（書かない）。items＝調べの ok の行 */
export async function planFix(items, g) {
  g = g || await guards();
  const fix = [], hold = [], gone = [];
  for (const c of chunks(items, 1000)) {
    const cur = new Map((await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.ng, ${NAME_COLS.map((n, i) => `r.data->>'${n}' AS c${i}`).join(", ")}
      FROM unnest($1::text[], $2::text[]) AS u(l, k) JOIN mochica_bales_rows r ON r.list_key = u.l AND r.row_key = u.k`, [c.map((x) => x.l), c.map((x) => x.k)])).rows.map((r) => [`${r.l}\u0000${r.k}`, r]));
    for (const x of c) {
      const r = cur.get(`${x.l}\u0000${x.k}`), cols = r ? NAME_COLS.filter((_, i) => r[`c${i}`] === x.co) : [];
      if (!cols.length) { gone.push(x); continue; }
      const why = holdWhy({ co: x.co, now: x.now, ng: r.ng === true }, g);
      (why ? hold : fix).push({ ...x, cols, why });
    }
  }
  // 同じ会社（同じ旧社名→同じ番号）の一部の行だけが止まるときは、会社ごと止める（行によって社名がばらばらにならないように）
  const stop = new Map(hold.map((x) => [`${companyKeyOf(x.co)}|${x.no}`, x.why]));
  const ok = []; for (const x of fix) { const w = stop.get(`${companyKeyOf(x.co)}|${x.no}`); if (w) hold.push({ ...x, why: w }); else ok.push(x); }
  return { fix: ok, hold, gone };
}

let _busy = false;
/** 直す。dry なら数と例だけ */
export async function applyRenames({ dry = true, run = "", by = "", items = null, g = null, leadKeysOf = null, limit = 0 } = {}) {
  if (_busy) return { ok: false, note: "いま直しています" };
  _busy = true;
  try {
    const src = items ? { items, left: 0 } : await renameItems();
    if (src.left > 0) return { ok: false, note: `まだ読んでいない会社が ${src.left}社 あります。先に調べを終わらせてください`, left: src.left };
    const plan = await planFix(limit > 0 ? src.items.slice(0, limit) : src.items, g);
    const co = (a) => new Set(a.map((x) => `${companyKeyOf(x.co)}|${x.no}`)).size;
    const why = {}; for (const x of plan.hold) (why[HOLD[x.why]] ||= new Set()).add(`${companyKeyOf(x.co)}|${x.no}`);
    const out = { ok: true, dry, run, rows: plan.fix.length, companies: co(plan.fix), holdRows: plan.hold.length, holdCompanies: co(plan.hold), holdWhy: Object.fromEntries(Object.entries(why).map(([k, v]) => [k, v.size])), changedMeanwhile: plan.gone.length, leads: 0, evidence: {}, keys: 0 };
    const pick = (x) => ({ l: x.l, k: x.k, co: x.co, now: x.now, no: x.no, at: x.at, why: x.why || undefined });
    out.hold = plan.hold.map(pick);
    // つながるリード（同じ社名のままのものだけ）
    const leads = [];
    for (const c of chunks(plan.fix, 1000)) {
      const by2 = new Map(c.map((x) => [`${x.l}|${x.k}`, x]));
      for (const r of (await P().query(`SELECT id, src_key, company, phone, info, seg FROM mc_call_leads WHERE src = 'bales' AND src_key = ANY($1::text[])`, [[...by2.keys()]])).rows) {
        const x = by2.get(r.src_key); if (companyKeyOf(r.company || "") === companyKeyOf(x.co)) leads.push({ ...r, x });
      }
    }
    out.leads = leads.length;
    if (dry) { out.sample = plan.fix.slice(0, 200).map(pick); return out; }
    if (!run) throw new Error("run（回の名前）がありません");
    await ensureLog();
    // ① 証拠を写す（先に写しておけば、途中で止まっても、直した会社の証拠が見えない時間ができない）
    const map = new Map(); for (const x of plan.fix) { const a = companyKeyOf(x.co), b = companyKeyOf(x.now); if (a.length >= 2 && b.length >= 2 && a !== b) map.set(a, { a, b, n: x.now }); }
    const ev = [...map.values()];
    for (const t of EVIDENCE) {
      if (!(await P().query(`SELECT to_regclass($1) AS r`, [t])).rows[0].r) continue;
      const nameCol = (await P().query(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name IN ('company', 'name')`, [t])).rows.map((r) => r.c)[0] || "";
      let n = 0;
      for (const c of chunks(ev, 500)) {
        const r = await P().query(`WITH m AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(a text, b text, n text)), one AS (SELECT DISTINCT ON (m.b) m.b, m.n, to_jsonb(t) AS j FROM m JOIN ${t} t ON t.ckey = m.a ORDER BY m.b, m.a),
            ins AS (INSERT INTO ${t} SELECT (jsonb_populate_record(NULL::${t}, one.j || jsonb_build_object('ckey', one.b)${nameCol ? ` || jsonb_build_object('${nameCol}', one.n)` : ""})).* FROM one ON CONFLICT DO NOTHING RETURNING ckey)
            INSERT INTO ${LOG} (run, kind, a, b, by_who) SELECT $2, 'ev', '${t}', ckey, $3 FROM ins RETURNING id`, [JSON.stringify(c), run, by]);
        n += r.rowCount;
      }
      if (n) out.evidence[t] = n;
    }
    // ② 行を直す（読んだときと同じ社名の行だけ。控えと同じ取引で書く）
    let rows = 0;
    for (const c of chunks(plan.fix, 200)) {
      const r = await P().query(`WITH x AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(l text, k text, co text, now text, no text, at text, cols jsonb, set jsonb)),
          u AS (UPDATE mochica_bales_rows r SET data = r.data || x.set FROM x WHERE r.list_key = x.l AND r.row_key = x.k AND r.data->>(x.cols->>0) = x.co RETURNING r.list_key AS l, r.row_key AS k)
          INSERT INTO ${LOG} (run, kind, a, b, old_v, new_v, corp_no, by_who) SELECT $2, 'row', x.l, x.k, jsonb_build_object('co', x.co, 'cols', x.cols), x.now, x.no, $3 FROM u JOIN x ON x.l = u.l AND x.k = u.k RETURNING id`,
        [JSON.stringify(c.map((x) => ({ ...x, set: { ...Object.fromEntries(x.cols.map((n) => [n, x.now])), nameWas: x.co, nameWasAt: x.at || "", nameWasNo: x.no } }))), run, by]);
      rows += r.rowCount; await breathe();
    }
    out.rowsDone = rows;
    // ③ リードを直す。重複を見る鍵は、新しい社名の分を足す（旧社名の分も残す＝旧社名で取り込み直しても重複にならない）
    const keysOf = leadKeysOf || (await import("./mccall.js")).leadKeys;
    let ln = 0;
    for (const c of chunks(leads, 200)) {
      const r = await P().query(`WITH x AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id int, co text, now text, no text, ck text, was text)),
          u AS (UPDATE mc_call_leads c SET company = x.now, info = COALESCE(c.info, '{}'::jsonb) || jsonb_build_object('nameWas', x.co),
              seg = CASE WHEN c.seg ? 'ckey' THEN jsonb_set(c.seg, '{ckey}', to_jsonb(x.ck)) ELSE c.seg END FROM x WHERE c.id = x.id AND c.company = x.co RETURNING c.id)
          INSERT INTO ${LOG} (run, kind, a, old_v, new_v, corp_no, by_who) SELECT $2, 'lead', x.id::text, jsonb_build_object('co', x.co, 'ck', x.was), x.now, x.no, $3 FROM u JOIN x ON x.id = u.id RETURNING a`,
        [JSON.stringify(c.map((y) => ({ id: y.id, co: y.company, now: y.x.now, no: y.x.no, ck: companyKeyOf(y.x.now), was: (y.seg && y.seg.ckey) || "" }))), run, by]);
      ln += r.rowCount; const done = new Set(((r.rows) || []).map((z) => String(z.a)));
      const nk = c.filter((y) => done.has(String(y.id))).flatMap((y) => keysOf({ company: y.x.now, phone: y.phone, info: y.info || {}, data: {} }).map((z) => ({ ...z, id: y.id })));
      if (nk.length) { const q = await P().query(`WITH i AS (INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT DO NOTHING RETURNING kind, k)
          INSERT INTO ${LOG} (run, kind, a, b, by_who) SELECT $4, 'key', kind, k, $5 FROM i RETURNING id`, [nk.map((z) => z.kind), nk.map((z) => z.k), nk.map((z) => z.id), run, by]); out.keys += q.rowCount; }
      await breathe();
    }
    out.leadsDone = ln; invalidateRenamePlan();
    console.log(`[mcrename] ${run}：${out.companies}社（行 ${rows}・リード ${ln}）の社名を新しくしました by ${by}`);
    return out;
  } finally { _busy = false; }
}

/** 1回分を丸ごと戻す（直したあとに人が変えた社名には触らない） */
export async function undoRenames(run) {
  await ensureLog();
  const out = { run, rows: 0, leads: 0, keys: 0, evidence: 0 };
  const logs = (await P().query(`SELECT id::text AS id, kind, a, b, old_v, new_v FROM ${LOG} WHERE run = $1 AND NOT undone ORDER BY id`, [run])).rows;
  const of = (k) => logs.filter((x) => x.kind === k), mark = (ids) => P().query(`UPDATE ${LOG} SET undone = true WHERE id = ANY($1::bigint[])`, [ids]);
  for (const c of chunks(of("lead"), 200)) {
    const r = await P().query(`WITH x AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text, a int, co text, ck text, nw text)) UPDATE mc_call_leads c SET company = x.co, info = COALESCE(c.info, '{}'::jsonb) - 'nameWas',
        seg = CASE WHEN c.seg ? 'ckey' THEN jsonb_set(c.seg, '{ckey}', to_jsonb(x.ck)) ELSE c.seg END FROM x WHERE c.id = x.a AND c.company = x.nw RETURNING x.id`, [JSON.stringify(c.map((x) => ({ id: x.id, a: Number(x.a), co: x.old_v.co, ck: x.old_v.ck || companyKeyOf(x.old_v.co), nw: x.new_v })))]);
    out.leads += r.rowCount; await mark(r.rows.map((x) => x.id));
  }
  for (const c of chunks(of("row"), 200)) {
    const r = await P().query(`WITH x AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text, l text, k text, col text, set jsonb, nw text)) UPDATE mochica_bales_rows r SET data = (r.data - 'nameWas' - 'nameWasAt' - 'nameWasNo') || x.set
        FROM x WHERE r.list_key = x.l AND r.row_key = x.k AND r.data->>x.col = x.nw RETURNING x.id`, [JSON.stringify(c.map((x) => ({ id: x.id, l: x.a, k: x.b, col: x.old_v.cols[0], set: Object.fromEntries(x.old_v.cols.map((n) => [n, x.old_v.co])), nw: x.new_v })))]);
    out.rows += r.rowCount; await mark(r.rows.map((x) => x.id)); await breathe();
  }
  for (const c of chunks(of("key"), 1000)) { const r = await P().query(`DELETE FROM mc_lead_keys k USING unnest($1::text[], $2::text[]) AS u(kind, k) WHERE k.kind = u.kind AND k.k = u.k`, [c.map((x) => x.a), c.map((x) => x.b)]); out.keys += r.rowCount; await mark(c.map((x) => x.id)); }
  // 写した証拠は残す（元の分はそのままなので害が無く、写したあとに新しく調べ直した結果を消さないため）
  out.evidenceKept = of("ev").length; invalidateRenamePlan();
  return out;
}

export function registerMcRenameFix(app, { adminOnly, me }) {
  ensureLog().catch(() => {});   // 旧社名での検索（db.js の mcBalesFindRows）がこの表を見る
  // 直す。dry（既定）は下見。確定は { dry: false, confirm: true }
  app.post("/api/mccall/rename/apply", adminOnly(async (req, res) => {
    const b = req.body || {}, dry = !(b.dry === false && b.confirm === true);
    const run = `rename-${new Date().toISOString().slice(0, 16)}`;
    const r = await applyRenames({ dry, run, by: me(req), limit: Math.max(0, parseInt(b.limit, 10) || 0) });
    res.status(r.ok ? 200 : 409).json(r.ok ? r : { ...r, error: r.note });
  }));
  app.post("/api/mccall/rename/undo", adminOnly(async (req, res) => {
    const run = String((req.body || {}).run || ""); if (!/^rename-/.test(run)) return res.status(400).json({ error: "戻す回（run）を指定してください" });
    res.json({ ok: true, ...(await undoRenames(run)) });
  }));
  app.get("/api/mccall/rename/log", adminOnly(async (req, res) => {
    await ensureLog(); const run = String((req.query || {}).run || "");
    const runs = (await P().query(`SELECT run, min(at) AS at, max(by_who) AS by, count(*) FILTER (WHERE kind = 'row')::int AS rows, count(*) FILTER (WHERE kind = 'lead')::int AS leads, count(*) FILTER (WHERE undone)::int AS undone FROM ${LOG} GROUP BY run ORDER BY min(at) DESC LIMIT 50`)).rows;
    const items = run ? (await P().query(`SELECT kind, a, b, old_v->>'co' AS co, new_v AS now, corp_no AS no, undone FROM ${LOG} WHERE run = $1 AND kind IN ('row', 'lead') ORDER BY id LIMIT 20000`, [run])).rows : undefined;
    res.json({ ok: true, runs, items });
  }));
}
