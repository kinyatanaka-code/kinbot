// MOCHICALL：MQL の判定に要る SF の項目の読み直しと、SF に無いリードの SF 立ち上げ（2026-11-23 オーナー決定）
//
// なぜ作ったか：
//   MQL（server/mcmql.js）の判定には、オプトアウト・電話の除外・前回の結果・人の最終活動日・取引先への結びつきなど、
//   取り込んだときには読んでいない SF の項目が要る。SF の値は人が直すので、sf_lead_id で夜に1回まとめて読み直す（1回200件ずつ）。
//   SF から足すとき・CSV や DOC から入れたリードに SF のリードが分かっているときにも、その場で読む。
//
//   また、CSV・DOC などから入れた SF に無いリードは、SF にリードを立ち上げて「MOCHICALL のリードは全件 SF のリードと結びついている」状態にする。
//   先に SF の Mochica リード・取引先と重複を確かめ（禁止名簿と同じ鍵：電話の末尾10けた・会社名の正規化）、当たったものは作らずに結びつける。
//   SF に書く前に必ず「試し」（作る件数・結びつける件数・中身の見本 CSV）を出す。SF に書くのは、オーナーの承認後に
//   環境変数 MCCALL_SF_LAUNCH=1 を入れたときだけ（取り込みのたびに自動で立ち上げるのは、さらに MCCALL_SF_LAUNCH_AUTO=1 のときだけ）。
//
// 止め方（環境変数。再起動が要る）：
//   MCCALL_MQL_GATE=0     … MQL で「かける」から外すのをやめる（印は付け続ける）
//   MCCALL_MQL_NIGHTLY=0  … 夜の読み直しを止める。MCCALL_MQL_HOUR で時刻（日本時間・既定 2 時）
import { jstShift } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { dbPool, getSettings, saveSettings, approachKeys, approachCoKey, loadApproachBans, approachBanHitLeadSync, mcBalesMqlRows } from "./db.js";
import { loadBanOk, banLeft } from "./mcbanok.js";   // 人が確かめて「禁止ではない」とした会社は止めない（2026-12-08・MOCHICALL と同じ）
import { sfQuery, sfQueryAll, sfCreateRecord, describeObject } from "./salesforce.js";
import { makePlanJob, readByIdPages, NIGHT_LABEL } from "./mcsfjob.js";   // 試しを裏で1つだけ回す・SF を少しずつ読む（2026-12-01）・夜の窓（2026-12-02）
import { MQL_V, MQL_SF_FIELDS, sfxOf, mqlOf, buildIndex, buildIndexAsync, matchLead, leadFields, planCsv, phoneCands, MQL_WHY, LAUNCH_ACTION, launchJunkRow, junkSummary } from "./mcmql.js";
import { segOf, SEG_V, prefFromAddress } from "./mcseg.js";
import { Industry } from "./mcmodel_industry.js";
import { refreshXd } from "./mcxdata.js";
import { industryWordKey, industrySummary } from "./mcindustry.js";
import { rowOfLead, listKeyOfLead, lazySql } from "./mcrowlink.js";   // リードと行の結び方の入口（前は SQL に直書き）
import { launchSource, sourceIndex, sourceSummary } from "./mcleadsrc.js";   // リード元を SF の選択肢に寄せる（2026-12-02 Item 12）
import zlib from "node:zlib";
import { promisify } from "node:util";
import { inNight, nightState, nightDeny, nightRefuse, nightForced, regNightJob, onNightTick } from "./mcnight.js";   // 重い読み直し・試し・立ち上げは夜の窓（21:00〜翌7:00）だけ（2026-12-02 福井さん）

const P = () => dbPool();
const SF_ID = /^00Q[0-9A-Za-z]{12,15}$/;
const soqlId = (v) => `'${String(v).replace(/[^0-9A-Za-z]/g, "")}'`;
const chunks = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
const BATCH = 200;   // SF に1回で聞くリードの数（オーナー決定：1回200件ずつ）

export const mqlGateOn = () => process.env.MCCALL_MQL_GATE !== "0";
// 実行してよいか（2026-12-06 福井さん「あんたがやって」）：
//   オーナーは Railway の設定に触れない管理者（SHOBO のコネクタ）に実行を任せた。そこで環境変数 MCCALL_SF_LAUNCH=1 のほかに、
//   管理者がコネクタの道具（mochicall_sf_launch_run）で confirm=true を付けて呼んだときに残す「実行を許可した（だれが・いつ）」（設定 mccallSfLaunchGrant）でも通す。
//   画面の「実行する」も、この許可があれば押せる（同じ launchOn を見るため）。
//   MCCALL_SF_LAUNCH=0 と明示したときは、許可があっても止める（止める手段を残すため）。
//   取り込みのたびの自動の立ち上げ（AUTO）は、許可では通さず、今までどおり環境変数 =1 のときだけ
let _grant = null;   // { by, at }。設定から読むのは queueLoad（控えと一緒に読む）
export const launchEnvOff = () => process.env.MCCALL_SF_LAUNCH === "0";
export const launchOn = () => process.env.MCCALL_SF_LAUNCH === "1" || (!launchEnvOff() && !!_grant);
export const launchAutoOn = () => process.env.MCCALL_SF_LAUNCH === "1" && process.env.MCCALL_SF_LAUNCH_AUTO === "1";
export const launchGrant = () => (_grant ? { ..._grant } : null);
// 「かける」の SQL に足す1条件（列名は mc_call_leads のもの。まだ判定していないリードは出す＝デプロイ直後に全員の「かける」が空にならないように。
//   出す直前に呼ぶ側でその場で判定する）。M9 のように時間がたてば外れる理由だけなら、until を過ぎたら出す
//   until の形が崩れていても SQL ごと止まらないよう、日時の形のときだけ比べる（止まると全員の「かける」が出なくなるため）
export const untilPassed = (m) => `(CASE WHEN ${m}->>'until' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (${m}->>'until')::timestamptz <= now() ELSE false END)`;
export const MQL_OK_SQL = `(mql IS NULL OR COALESCE((mql->>'ok')::boolean, true) OR ${untilPassed("mql")})`;
export const mqlPass = (m, now = Date.now()) => !m || m.ok || (m.until && Date.parse(m.until) <= now);

export async function ensureMql(q) {
  // sfx：判定に使う SF のリードの項目を読んだもの（sfx_at：読んだ日時）。mql：判定の印 { v, ok, why, until, src, p, at }
  await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS sfx JSONB`);
  await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS sfx_at TIMESTAMPTZ`);
  await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS mql JSONB`);
  // SF のリードが無く、取引先だけに当たったときの結びつき（SF 立ち上げの試しで「取引先だけ」と出たもの）
  await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS sf_acct_id TEXT`);
  // リストに付けた SF のリード元（CSV・DOC のリードの MQL の判定と、SF に立ち上げるときのリード元に使う）
  await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS lead_source TEXT`);
  // 商談中・利用中の取引先（M5）。夜に入れ替える。id は 15 けた（リードの relationacctID__c と比べる）、ckey は禁止名簿と同じ会社名の鍵
  await q(`CREATE TABLE IF NOT EXISTS mc_sf_accts (id TEXT PRIMARY KEY, name TEXT, ckey TEXT, status TEXT, at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_sf_accts_ckey ON mc_sf_accts(ckey)`);
}

// ---- M5：商談中・利用中の取引先 ----
//   進行中・受注の商談がある会社は、アプローチ禁止の名簿（server/index.js の同期）ですでに止めている。ここは取引先の状態（ユーザー・商談進行中）を見る
let _busy = { at: 0, ids: new Set(), names: new Set() };
async function busyAccts() {
  if (_busy.at && Date.now() - _busy.at < 10 * 60e3) return _busy;
  const rows = (await P().query(`SELECT id, ckey FROM mc_sf_accts`)).rows;
  _busy = { at: Date.now(), ids: new Set(rows.map((r) => r.id)), names: new Set(rows.map((r) => r.ckey).filter((k) => k && k.length >= 2)) };
  return _busy;
}
// 取引先への結びつき（relationacctID__c）があればそれで見る。無ければ会社名（禁止名簿と同じ正規化）で当てる。当たらなければ出す
function isBusy(B, sfx, company) {
  const a = sfx && !sfx._missing && sfx.relationacctID__c ? String(sfx.relationacctID__c).slice(0, 15) : "";
  if (a) return B.ids.has(a);
  const k = approachCoKey(company); return !!k && k.length >= 2 && B.names.has(k);
}
//   「商談進行中」は、進行中か受注の商談が本当にある会社だけを外す（2026-12-24 福井さん「失注から誰も架電してない」）。
//   SF の取引先の状態は、失注しても「商談進行中」のまま残る（595社のうち406社は商談が残っていなかった）。状態だけで外すと、失注した会社に二度とかけられない。
//   「ユーザー」は商談の有無を見ずに、今までどおり外す。SF は「状態 OR 商談がある」を1つの問い合わせに書けないので、2つに分けて読む
export async function refreshBusyAccts(owner) {
  const read = (w) => sfQueryAll(owner, `SELECT Id, Name, acount_status__c FROM Account WHERE ${w}`, 100000);
  const users = await read("acount_status__c = 'ユーザー'");
  const deals = await read("acount_status__c = '商談進行中' AND Id IN (SELECT AccountId FROM Opportunity WHERE IsClosed = false OR IsWon = true)");
  // どちらかが0件なら入れ替えない（SF が読めなかっただけで、利用中・商談中の会社に急にかかり始めないように）
  if (!users.length || !deals.length) return { n: 0, replaced: false };
  const recs = [...users, ...deals];
  const c = await P().connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM mc_sf_accts`);
    for (const s of chunks(recs, 2000)) await c.query(`INSERT INTO mc_sf_accts (id, name, ckey, status) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) ON CONFLICT (id) DO NOTHING`,
      [s.map((r) => String(r.Id).slice(0, 15)), s.map((r) => String(r.Name || "").slice(0, 200)), s.map((r) => approachCoKey(r.Name)), s.map((r) => String(r.acount_status__c || ""))]);
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
  _busy.at = 0;
  return { n: recs.length, replaced: true };
}
// 1日以上読み直していなければ読む（デプロイ直後・取り込みの直後に、夜を待たずに商談中の会社を外すため。SF の呼び出しは1回）
async function busyFresh(owner) {
  if (!owner) return;
  const r = (await P().query(`SELECT max(at) AS at FROM mc_sf_accts`)).rows[0];
  if (r && r.at && Date.now() - new Date(r.at).getTime() < 24 * 3600e3) return;
  await refreshBusyAccts(owner).catch((e) => console.error("[mcmql] 商談中の取引先を読めませんでした（前のまま）", e.message));
}

// ---- SF のリードの項目を読み直す（1回200件ずつ） ----
//   leadIds を渡せばそのリードだけ（取り込んだ直後）。渡さなければ、終わっていない・閉じていないリストのリードのうち、20時間以上読んでいないもの。
//   かけるリスト（保管ではない）のリードから先に読む。SF で見つからない（消された・統合された）リードは { _missing: true } と残す
let _fields = [...MQL_SF_FIELDS]; const _dropped = new Set();
// 採用イベントの参加（2026-11-29 福井さん）：キャンペーンメンバーを同じ SOQL の子の問い合わせで読む（SF の API の回数は増えない）。
//   キャンペーンを見る権限が無いなどで断られたら、子の問い合わせだけ外して読み直す（ほかの項目の読み直しは止めない）
let _cmOn = true;
const CM_SUB = "(SELECT Status, HasResponded, FirstRespondedDate, CreatedDate, Campaign.Name, Campaign.StartDate FROM CampaignMembers ORDER BY CreatedDate DESC LIMIT 5)";
async function readLeads(owner, ids) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try { return (await sfQuery(owner, `SELECT ${_fields.join(", ")}${_cmOn ? `, ${CM_SUB}` : ""} FROM Lead WHERE Id IN (${ids.map(soqlId).join(",")})`)).records || []; }
    catch (e) {
      if (_cmOn && /Campaign/i.test(String(e.message))) { _cmOn = false; _dropped.add("CampaignMembers"); console.error("[mcmql] SF のキャンペーンメンバーが読めないので外して読み直します", String(e.message).slice(0, 160)); continue; }
      // 見る権限の無い項目・無い項目があると SOQL ごと断られるので、その項目だけ外して読み直す（外した項目は状態に出す）
      const m = /No such column '?([A-Za-z0-9_]+)'?/.exec(String(e.message));
      if (m && m[1] !== "Id" && _fields.includes(m[1])) { _fields = _fields.filter((f) => f !== m[1]); _dropped.add(m[1]); console.error(`[mcmql] SF の項目 ${m[1]} が読めないので外して読み直します`); continue; }
      if (attempt === 0 && /\b(5\d\d|ECONNRESET|fetch failed|timeout)\b/i.test(String(e.message))) { await new Promise((r) => setTimeout(r, 3000)); continue; }
      throw e;
    }
  }
  throw new Error("SF のリードの項目を読めませんでした");
}
export async function refreshSfx(owner, { leadIds = null, staleHours = 20, max = 300000, shouldStop = null } = {}) {
  const p = []; let w;
  if (leadIds) { p.push(leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0)); w = `c.id = ANY($1::int[])`; if (!p[0].length) return { leads: 0, batches: 0, missing: 0 }; }
  else { p.push(staleHours); w = `NOT c.done AND c.dup_of IS NULL AND NOT l.closed AND (c.sfx_at IS NULL OR c.sfx_at < now() - make_interval(hours => $1::int))`; }
  p.push(max);
  const rows = (await P().query(`SELECT c.id, c.sf_lead_id FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE c.sf_lead_id ~ '^00Q[0-9A-Za-z]{12,15}$' AND ${w} ORDER BY l.stock, c.sfx_at NULLS FIRST, c.id LIMIT $${p.length}`, p)).rows;
  // 同じ SF のリードに結びついた MOCHICALL のリードが複数あっても、SF には1回だけ聞く
  const by = new Map();
  for (const r of rows) { const k = String(r.sf_lead_id).slice(0, 15); if (!by.has(k)) by.set(k, []); by.get(k).push(r.id); }
  let batches = 0, missing = 0, read = 0, stopped = false;
  for (const ids of chunks([...by.keys()], BATCH)) {
    // 夜の窓が閉じたら、200件のまとまりの切れ目で止まる。読んだ分は sfx_at に残り、次の夜は読んでいない（古い）リードから先に読む
    if (shouldStop && shouldStop()) { stopped = true; break; }
    const recs = await readLeads(owner, ids); batches++;
    const got = new Map(recs.map((r) => [String(r.Id).slice(0, 15), r]));
    const at = new Date(); const items = [];
    for (const k of ids) {
      const rec = got.get(k); const sfx = rec ? sfxOf(rec, at) : { _missing: true, _at: at.toISOString() };
      if (rec) read++; else missing++;
      for (const id of by.get(k)) items.push({ id, sfx });
    }
    await P().query(`UPDATE mc_call_leads c SET sfx = x.sfx, sfx_at = now() FROM jsonb_to_recordset($1::jsonb) AS x(id int, sfx jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
  }
  return { leads: rows.length, sfLeads: by.size, read, missing, batches, dropped: [..._dropped], ...(stopped ? { stopped: true } : {}) };
}

// ---- MQL の印を付ける ----
//   leadIds：そのリードだけ（終わったリードでも）。listIds：そのリストの終わっていないリード。どちらも無ければ、閉じていないリスト全部。
//   force でなければ、まだ判定していない・計算のしかたが古いものだけ。戻り値の map は leadIds のときの id → 印
let _balesJoin = true;
const MQL_COLS = `c.id, c.src, c.company, c.phone, c.info, c.gate, c.data, c.seg, c.sfx, c.last_at, c.last_outcome, l.lead_source`;
const BALES_JOIN = lazySql(() => `LEFT JOIN mochica_bales_rows b ON ${rowOfLead("c", "b")}`);
async function mqlRows(where, p) {
  if (_balesJoin) {
    try { return (await P().query(`SELECT ${MQL_COLS}, b.data AS b_data FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id ${BALES_JOIN} WHERE ${where} ORDER BY c.id LIMIT 1000`, p)).rows; }
    catch (e) { if (!/mochica_bales_rows/.test(String(e.message))) throw e; _balesJoin = false; }
  }
  return (await P().query(`SELECT ${MQL_COLS}, NULL::jsonb AS b_data FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE ${where} ORDER BY c.id LIMIT 1000`, p)).rows;
}
export function judgeRow(r, B, now = new Date()) {
  // seg（リード元・失注）がまだ無い・古いときは、手元のデータでその場で作って使う（書き残すのは refreshSeg。DOC の元のソースはここでは読まない）
  const data = r.src === "bales" ? (r.b_data || r.data) : r.data;
  const seg = r.seg && (r.seg.v || 0) >= SEG_V ? r.seg : segOf({ src: r.src, data, company: r.company, phone: r.phone, person: "" });
  return mqlOf({ src: r.src, seg, sfx: r.sfx, listSource: r.lead_source, phone: r.phone, data,
    gate: r.gate, info: r.info, lastAt: r.last_at, lastOutcome: r.last_outcome, busyAcct: isBusy(B, r.sfx, r.company) }, now);
}
export async function computeMql({ leadIds = null, listIds = null, force = false, now = new Date() } = {}) {
  const B = await busyAccts();
  const map = new Map(); let after = 0, n = 0;
  for (let round = 0; round < 1000; round++) {
    const p = [after]; const w = ["c.id > $1"];
    if (leadIds) { p.push(leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0)); w.push(`c.id = ANY($${p.length}::int[])`); }
    else { w.push("NOT c.done", "c.dup_of IS NULL", "NOT l.closed"); if (listIds) { p.push(listIds); w.push(`c.list_id = ANY($${p.length}::int[])`); } }
    if (!force && !leadIds) { p.push(MQL_V); w.push(`(c.mql IS NULL OR COALESCE((c.mql->>'v')::int, 0) < $${p.length})`); }
    const rows = await mqlRows(w.join(" AND "), p);
    if (!rows.length) break;
    const seen = new Set(); const items = [];
    for (const r of rows) { if (seen.has(r.id)) continue; seen.add(r.id); const m = judgeRow(r, B, now); items.push({ id: r.id, mql: m }); if (leadIds) map.set(r.id, m); }
    await P().query(`UPDATE mc_call_leads c SET mql = x.mql FROM jsonb_to_recordset($1::jsonb) AS x(id int, mql jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
    n += items.length; after = rows[rows.length - 1].id;
    if (rows.length < 1000) break;
  }
  return { n, map };
}

// ---- 夜の読み直し（取引先の状態 → リードの項目 → 印の付け直し） ----
const _hooks = { refreshSeg: null, listIds: null, ensure: async () => {} };
let _night = { running: false, last: null };
export async function runNightly(getOwner, why = "夜の読み直し", { staleHours = 1, untilMorning = false } = {}) {
  if (_night.running) return { running: true };
  _night.running = true; const t0 = Date.now(); const st = { why, at: new Date().toISOString() };
  // 自動で回したとき（untilMorning）は、夜の窓が閉じたら段の切れ目で止まる。読んだ分・付けた印は残り、続きは次の夜に古いものから読む
  const closed = () => untilMorning && !inNight();
  const stopHere = (where) => { if (!closed()) return false; if (!st.stopped) st.stopped = `夜の窓が終わったので「${where}」の前で止めました（続きは次の夜）`; return true; };
  try {
    await _hooks.ensure();
    const owner = await getOwner();
    if (!owner) throw new Error("Salesforce につながっている運用者がいません（読み直しはせず、手元の値で印だけ付け直します）");
    try { st.accts = await refreshBusyAccts(owner); } catch (e) { st.acctError = String(e.message).slice(0, 200); console.error("[mcmql] 商談中の取引先を読めませんでした（前のまま）", e.message); }
    // 夜はまとめて全部読み直す（1時間以内に読んだものだけ飛ばす＝途中で止まってやり直したときに、読んだ分をもう一度読まないため）
    try { st.sfx = await refreshSfx(owner, { staleHours, shouldStop: closed }); } catch (e) { st.sfxError = String(e.message).slice(0, 200); console.error("[mcmql] SF のリードの項目を読み直せませんでした（読めた分だけ）", e.message); }
  } catch (e) { st.error = String(e.message).slice(0, 200); }
  try {
    // リード元・失注は seg から読むので、古い seg を先に直す（直せなくても印は付ける）
    if (!stopHere("印の付け直し")) {
      if (_hooks.refreshSeg && _hooks.listIds) await _hooks.refreshSeg(await _hooks.listIds()).catch((e) => console.error("[mcmql] seg を直せませんでした", e.message));
      st.mql = (await computeMql({ force: true })).n;
    }
  } catch (e) { st.mqlError = String(e.message).slice(0, 200); console.error("[mcmql] 印を付け直せませんでした", e.message); }
  finally {
    // 外から足した印（失注の次回アクション日・採用イベント・リスケ・公式 LINE・インテント）。夜の処理を増やさないよう、この読み直しの続きで作る（2026-11-29）。
    //   インテントは SHOBO が採用ページを読んで作る（mcintent.js。2026-11-30 に ASUMO の URL から写すのをやめた）。失敗しても、ほかは止めない
    if (!stopHere("外から足した印")) try { st.xd = await refreshXd(); } catch (e) { st.xdError = String(e.message).slice(0, 200); console.error("[mcmql] 外から足した印を作れませんでした", e.message); }
    // 充足率（2026-11-30 Item 15）：足りない項目を無料の手元のデータで埋め、手持ちの会社の調べを先に回し、充足率を数えて控えに残す。新しい定時処理は作らず、この続きで回す
    if (!stopHere("充足率の夜の処理")) try { st.fill = await (await import("./mcfill.js")).fillNight(); } catch (e) { st.fillError = String(e.message).slice(0, 200); console.error("[mcmql] 充足率の夜の処理ができませんでした", e.message); }
    if (st.stopped) console.log(`[mcmql] ${st.stopped}`);
    st.ms = Date.now() - t0; _night = { running: false, last: st };
    const cur = (await getSettings().catch(() => ({}))).mccallMqlNightly || {};
    await saveSettings({ mccallMqlNightly: { ...cur, last: st } }).catch(() => {});
    console.log(`[mcmql] ${why}：SF のリード ${st.sfx ? `${st.sfx.read}件（見つからない ${st.sfx.missing}・${st.sfx.batches}回）` : "読まず"}・取引先 ${st.accts ? st.accts.n : "-"}件・印 ${st.mql ?? "-"}件・外の印 ${st.xd ? st.xd.n : "-"}件・インテント ${st.xd && st.xd.intents != null ? `${st.xd.intents}社` : "-"}・${Math.round(st.ms / 1000)}秒${st.error || st.sfxError ? `（${st.error || st.sfxError}）` : ""}`);
  }
  return st;
}
export function startMql({ getOwner, refreshSeg, listIds, ensure }) {
  Object.assign(_hooks, { refreshSeg, listIds, ensure: ensure || _hooks.ensure });
  const hour = Math.min(23, Math.max(0, parseInt(process.env.MCCALL_MQL_HOUR || "2", 10) || 2));
  // 起動したら、まだ判定していないリードにだけ印を付ける（SF は読まない）
  setTimeout(() => { _hooks.ensure().then(async () => { await busyFresh(await getOwner().catch(() => "")); return computeMql({}); }).then((r) => r.n && console.log(`[mcmql] まだ判定していなかったリード ${r.n}件に印を付けました`)).catch((e) => console.error("[mcmql] 起動時の判定ができませんでした", e.message)); }, 45e3);
  // 夜に1回（日本時間の hour 時台）。再起動しても同じ日に2回走らないよう、走らせた日を設定に残す
  //   試し（2026-12-02）：デプロイで再起動すると、メモリの中の試しは消える。起動して少ししたら、DB に残した結果を戻し、
  //   作りかけで消えたものがあれば作り直す（夜の窓の外なら、窓が開いたときに。1分ごとの見回りは窓の中だけ動き、DB は読まない）
  setTimeout(() => { planBootCheck(getOwner).catch((e) => console.error("[mcmql] 残しておいた試しを戻せませんでした", e.message)); }, PLAN_BOOT_WAIT_MS).unref?.();
  onNightTick(() => planResumeTick(getOwner));
  setInterval(async () => {
    //   昼に押された SF 立ち上げの控えを、夜の窓が開いたら始める（同じ見回りに足す＝新しい定時処理は作らない）
    await launchQueueTick(getOwner).catch((e) => console.error("[mcmql] 控えていた SF 立ち上げを始められませんでした", e.message));
    try {
      if (process.env.MCCALL_MQL_NIGHTLY === "0" || _night.running) return;
      if (!inNight()) return;   // 夜の窓（21:00〜翌7:00）の外では始めない（MCCALL_MQL_HOUR を窓の外にしていると動かないので、状態に出す）
      const j = jstShift(); if (j.getUTCHours() !== hour) return;
      const day = j.toISOString().slice(0, 10);
      const cur = (await getSettings().catch(() => ({}))).mccallMqlNightly || {};
      if (cur.day === day) return;
      await saveSettings({ mccallMqlNightly: { ...cur, day } });
      runNightly(getOwner, "夜の読み直し", { untilMorning: true }).catch(() => {});
    } catch (e) { console.error("[mcmql] 夜の読み直しを始められませんでした", e.message); }
  }, 5 * 60e3);
  regNightJob("mql", `MQL と SF の項目の読み直し・外の印・充足率の自動で埋める処理（毎晩 ${hour}時台）`, () => ({ running: _night.running,
    note: `${process.env.MCCALL_MQL_NIGHTLY === "0" ? "環境変数 MCCALL_MQL_NIGHTLY=0 で止めています・" : ""}前回 ${(_night.last && _night.last.at) || "（起動してからまだ）"}${_night.last && _night.last.stopped ? `・${_night.last.stopped}` : ""}` }));
  regNightJob("sflaunch", "SF にリードを作る（試し・結びつけ・実行）", () => ({ running: _planJob.running() || _launch.running || linkState().running,
    note: "管理者が押したときだけ動きます。夜の窓の外では始めません（force=1 で今すぐ）" }));
}

// ---- 取り込んだあと（SF から足す・CSV・DOC）：SF のリードが分かっていれば項目を読み、印を付ける。立ち上げが有効なら SF に立ち上げる ----
export async function afterImport(owner, ids, why = "取り込み") {
  const list = (ids || []).filter(Boolean); if (!list.length) return;
  try { if (owner) { await busyFresh(owner); await refreshSfx(owner, { leadIds: list }); } }
  catch (e) { console.error(`[mcmql] ${why}のあと SF の項目を読めませんでした（夜に読み直します）`, e.message); }
  await computeMql({ leadIds: list }).catch((e) => console.error(`[mcmql] ${why}のあと印を付けられませんでした`, e.message));
  await refreshXd({ leadIds: list }).catch((e) => console.error(`[mcmql] ${why}のあと外から足した印を作れませんでした`, e.message));
  //   足りない項目を手元のデータで埋める（充足率 Item 15。外には聞かない）
  await import("./mcfill.js").then((m) => m.autoFill({ leadIds: list })).catch((e) => console.error(`[mcmql] ${why}のあと足りない項目を埋められませんでした`, e.message));
  //   取り込みのたびの自動の立ち上げも、夜の窓の中だけ（昼に取り込んだ分は、次にまとめて実行したときに作られる）
  if (owner && launchAutoOn() && launchWindowOpen()) await launchRun(owner, { leadIds: list, by: why }).catch((e) => console.error(`[mcmql] ${why}のあと SF に立ち上げられませんでした`, e.message));
}

// ---- SF 立ち上げ ----
// SF の Mochica リードと取引先の索引（会社名・電話番号）。作るのは重い（数万件を読む）ので6時間持つ。
//   持っている間は、前に作った時刻より後に直されたものだけ読み足す（その間に SF で人が作ったリードを取りこぼさないように）
let _idx = null;
// いま持っている索引だけを返す（無ければ null。SF は呼ばない）。会社データの正規化（mcentity.js）が、電話の持ち主の根拠に使う（2026-12-14）
export const sfIndexCached = () => _idx;
/**
 * SF の取引先を Id の順に 2000件ずつ読み、want(電話) に合うものだけを { company, phones } で返す（会社データの正規化が、番号の持ち主の根拠に使う。2026-12-24）。
 *   索引（_idx）が6時間以内にあればそれを使い、SF は呼ばない。リードは使わない（MOCHICALL から作ったリードが混ざり、うちの行の写しを根拠にしてしまうため）。
 *   maxCalls＝SF を呼ぶ回数の上限（取引先 20万件で約102回）。超えたら、途中までの偏った中身は使わずに失敗にする
 */
export async function sfAcctPhones(owner, want, { maxCalls = 200, query = sfQuery } = {}) {
  if (_idx && Date.now() - _idx.at < 6 * 3600e3) return { recs: _idx.recs.filter((r) => r.type === "acct" && r.phones.some(want)), calls: 0, read: _idx.accts, cached: true };
  if (!owner) throw new Error("SF につながる人がいません");
  let calls = 0, read = 0; const recs = [];
  await readByIdPages((soql) => { if (++calls > maxCalls) throw new Error(`SF を呼ぶ回数の上限（${maxCalls}回）を超えました`); return query(owner, soql); }, "SELECT Id, Name, Phone FROM Account WHERE Phone != null",
    { hasWhere: true, map: (r) => { read++; if (want(r.Phone)) recs.push({ company: r.Name || "", phones: [r.Phone] }); return 0; } });
  return { recs, calls, read, cached: false };
}
const LEAD_SOQL =`SELECT Id, Company, Phone, MobilePhone, IsConverted, ConvertedAccountId, Ban_Type__c, LastModifiedDate FROM Lead WHERE RecordType.Name = 'Mochica（リード）'`;
const ACCT_SOQL = `SELECT Id, Name, Phone, LastModifiedDate FROM Account`;
const toRec = (type) => (r) => (type === "lead"
  ? { type, id: String(r.Id), company: r.Company || "", phones: [r.Phone, r.MobilePhone].filter(Boolean), conv: !!r.IsConverted, convAcct: r.ConvertedAccountId || "", ban: r.Ban_Type__c || "", mod: r.LastModifiedDate || "" }
  : { type, id: String(r.Id), company: r.Name || "", phones: [r.Phone].filter(Boolean), mod: r.LastModifiedDate || "" });
let _idxBuilding = null;   // いま作っている索引（同時に2つ作らない：重く、メモリを2倍使うため）
export async function sfIndex(owner, { fresh = false, ctl = null } = {}) {
  if (_idxBuilding) { if (ctl) ctl.phase("ほかで作っている SF の索引を待っています"); await _idxBuilding.catch(() => {}); fresh = false; }
  const now = new Date();
  if (!fresh && _idx && Date.now() - _idx.at < 6 * 3600e3) {
    const since = new Date(_idx.since - 5 * 60e3).toISOString().replace(/\.\d{3}Z$/, "Z");
    const nl = await sfQueryAll(owner, `${LEAD_SOQL} AND LastModifiedDate > ${since}`, 50000);
    const na = await sfQueryAll(owner, `${ACCT_SOQL} WHERE LastModifiedDate > ${since}`, 50000);
    if (nl.length || na.length) {
      const m = new Map(_idx.recs.map((r) => [r.id, r]));
      for (const r of nl.map(toRec("lead")).concat(na.map(toRec("acct")))) m.set(r.id, r);
      _idx = { ..._idx, recs: [...m.values()], index: buildIndex([...m.values()], approachKeys) };
    }
    _idx.since = now.getTime();
    return _idx;
  }
  //   作り直し：Id の順に 2000 件ずつ読み、読んだらすぐ小さな形にする（SF の生の返事をまとめて持たない）。
  //   途中で「止める」・メモリ・時間の上限を見る（ctl）。読む件数の上限は前と同じ（リード 50万・取引先 80万）
  _idxBuilding = (async () => {
    const q = (soql) => sfQuery(owner, soql);
    if (ctl) ctl.phase("SF の Mochica リードを読んでいます");
    const leads = await readByIdPages(q, LEAD_SOQL, { hasWhere: true, map: toRec("lead"), max: 500000, ctl, onPage: (n) => ctl && ctl.progress(n) });
    if (ctl) ctl.phase(`SF の取引先を読んでいます（リード ${leads.length}件 読み終わり）`);
    const accts = await readByIdPages(q, ACCT_SOQL, { hasWhere: false, map: toRec("acct"), max: 800000, ctl, onPage: (n) => ctl && ctl.progress(leads.length + n) });
    if (ctl) { await ctl.pause(); ctl.phase(`SF の索引を作っています（リード ${leads.length}件・取引先 ${accts.length}件）`); }
    const recs = leads.concat(accts);
    const index = await buildIndexAsync(recs, approachKeys, ctl ? () => ctl.pause() : () => new Promise((r) => setImmediate(r)));
    _idx = { at: Date.now(), since: now.getTime(), recs, leads: leads.length, accts: accts.length, index };
    return _idx;
  })();
  try { return await _idxBuilding; } finally { _idxBuilding = null; }
}
// SF に作るリードのレコードタイプ。架電画面の「SF にリードを作る」（server/mccall.js）もこれを使う（作り方を2通りにしない・2026-11-27）。
//   必ず「Mochica（リード）」（DOC のリードと混ざらないように）。名前が少し違うときは Mochica を含むものを使う
export const MC_RT = "Mochica（リード）";
export async function mochicaRtId(owner) {
  const d = await sfQuery(owner, `SELECT Id, Name FROM RecordType WHERE SobjectType = 'Lead' AND IsActive = true AND Name LIKE '%Mochica%'`);
  //   必ず「Mochica（リード）」だけ（2026-11-29 福井さん）。全角・半角のかっこの違いだけは同じとみなす。ほかの Mochica を含む名前には作らない
  const nrt = (v) => String(v || "").normalize("NFKC").replace(/\s+/g, "");
  const rs = d.records || []; const r = rs.find((x) => x.Name === MC_RT) || rs.find((x) => nrt(x.Name) === nrt(MC_RT));
  return r ? r.Id : "";
}
// SF のリードの選択肢（リード元・業種）。読めなければ null（リード元は確かめずに進む・業種は決められないので作らない）
//   restricted：その項目が「選択肢の値しか書けない」か（describe の restrictedPicklist）。分からないときは null＝選択肢の値だけ書く側に倒す。
//   業種は、SF に入っている「【0831】…」の値がいま選べる選択肢に無いので、false のときだけその値をそのまま書く（2026-12-02）
async function leadPicklists(owner) {
  try {
    const d = await describeObject(owner, "Lead");
    const field = (name) => (d.fields || []).find((x) => x.name === name);
    const vals = (f) => (f ? (f.picklistValues || []).filter((v) => v.active !== false) : null);
    const rst = (f) => (f && typeof f.restrictedPicklist === "boolean" ? f.restrictedPicklist : null);
    const fs = field("LeadSource"), fi = field("Industry"); const src = vals(fs), ind = vals(fi);
    //   作れる項目（2026-12-06 本番の実行で、代理アカウントから Lead の Description が見えず 300件全部が INVALID_FIELD で失敗した）。
    //   describe には、その人に見える項目しか出ない。出ていない項目・createable でない項目は、作るときに送らない
    const writable = (d.fields || []).length ? new Set(d.fields.filter((x) => x && x.name && x.createable !== false).map((x) => x.name)) : null;
    return { sources: src ? new Set(src.map((v) => v.value)) : null, industries: ind ? ind.map((v) => ({ value: v.value, label: v.label || v.value })) : null,
      sourceRestricted: rst(fs), industryRestricted: rst(fi), writable };
  } catch (e) { console.error("[mcmql] リードの選択肢を読めませんでした", e.message); return { sources: null, industries: null, sourceRestricted: null, industryRestricted: null, writable: null }; }
}
// 業種：リードに書いてある業種の言葉を、決まり（mcindustry.js の対応表）で SF の選択肢に寄せる（2026-11-29 福井さん）。
//   架電画面のように AI で見立てると1社ごとにお金がかかるので、まとめての立ち上げではしない。寄せられないものは「要確認」に残し、
//   管理者が画面で選ぶ（言葉ごと＝同じ言葉のリードにまとめて効く／リードごと）。選んだものは mc_sf_launch_fix に残す
let _fixReady = null;
function ensureFix() {
  if (!_fixReady) _fixReady = P().query(`CREATE TABLE IF NOT EXISTS mc_sf_launch_fix (k TEXT PRIMARY KEY, industry TEXT NOT NULL, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`).catch((e) => { _fixReady = null; throw e; });
  return _fixReady;
}
async function loadFixes() {
  await ensureFix();
  const words = new Map(), leads = new Map();
  for (const r of (await P().query(`SELECT k, industry FROM mc_sf_launch_fix`)).rows) {
    if (r.k.startsWith("w:")) words.set(r.k.slice(2), r.industry); else if (r.k.startsWith("l:")) leads.set(Number(r.k.slice(2)), r.industry);
  }
  return { words, leads };
}
export async function saveFixes(items = [], by = "") {
  await ensureFix();
  const rows = (Array.isArray(items) ? items : []).slice(0, 2000).map((x) => {
    const k = x && x.word != null && String(x.word).trim() ? `w:${industryWordKey(x.word)}` : x && parseInt(x.id, 10) > 0 ? `l:${parseInt(x.id, 10)}` : "";
    return { k: k.slice(0, 200), v: String((x && x.industry) || "").slice(0, 80) };
  }).filter((x) => x.k);
  if (!rows.length) return 0;
  //   空の業種は「決めたのをやめる」（消すのは決めた業種の控えだけ。リードには何もしない）
  const del = rows.filter((x) => !x.v).map((x) => x.k), up = rows.filter((x) => x.v);
  if (del.length) await P().query(`DELETE FROM mc_sf_launch_fix WHERE k = ANY($1::text[])`, [del]);
  if (up.length) await P().query(`INSERT INTO mc_sf_launch_fix (k, industry, by_user, at) SELECT x.k, x.v, $2, now() FROM jsonb_to_recordset($1::jsonb) AS x(k text, v text)
    ON CONFLICT (k) DO UPDATE SET industry = EXCLUDED.industry, by_user = EXCLUDED.by_user, at = now()`, [JSON.stringify(up), String(by || "").toLowerCase()]);
  return rows.length;
}
const MAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const OWN = /(^|[@.])(neo-career|c-career|neocareer)\./i;
function pickData(d, re, ok = () => true) { for (const [k, v] of Object.entries(d || {})) if (v != null && typeof v !== "object" && re.test(k) && String(v).trim() && ok(String(v).trim())) return String(v).trim(); return ""; }
// 立ち上げの対象：SF のリードと結びついていない（取引先にも結びつけていない）、重複で止めていない、閉じていないリストのリード
async function launchTargets(leadIds) {
  //   顧客リスト（CS）の会社は今のお客様なので、SF にリードを作らない（2026-12-01 福井さん）
  const p = []; const w = ["c.dup_of IS NULL", "NOT l.closed", "(c.sf_lead_id IS NULL OR c.sf_lead_id !~ '^00Q')", "c.sf_acct_id IS NULL", "c.src <> 'cust'"];
  if (leadIds) { p.push(leadIds); w.push(`c.id = ANY($${p.length}::int[])`); }
  const sel = `SELECT c.id, c.src, c.company, c.phone, c.person, c.info, c.gate, c.data, c.seg, c.done, c.research->>'biz' AS biz, l.name AS list, l.lead_source`;
  //   BALES のリードは、行のデータ（リードごとのリード元 leadSources）と、取り込みに付けたリード元（リスト管理の lead_source）も読む（2026-12-02）
  const BL = `(SELECT NULLIF(bl.lead_source, '') FROM mochica_bales_lists bl WHERE c.src = 'bales' AND bl.list_key = ${listKeyOfLead("c")})`;
  //   リスト管理の表がまだ無い環境（手元・作りたて）でも読めるよう、読めるところまで順に落とす
  const tries = [[`b.data AS b_data, ${BL} AS b_list_source`, BALES_JOIN], ["b.data AS b_data, NULL::text AS b_list_source", BALES_JOIN], ["NULL::jsonb AS b_data, NULL::text AS b_list_source", ""]];
  for (let i = 0; i < tries.length; i++) {
    try { return (await P().query(`${sel}, ${tries[i][0]} FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id ${tries[i][1]} WHERE ${w.join(" AND ")} ORDER BY c.id`, p)).rows; }
    catch (e) { if (i === tries.length - 1 || !/mochica_bales_(rows|lists)|lead_source/.test(String(e.message))) throw e; }
  }
  return [];
}
// 試し：SF には書かない。件数・判定ごとの見本・全件の行（CSV 用）を返す
export async function launchPlan(owner, { leadIds = null, fresh = false, ctl = null } = {}) {
  const t0 = Date.now();
  if (ctl) ctl.phase("SF のレコードタイプと選択肢を読んでいます");
  const [rt, pick, idx, fixes] = [await mochicaRtId(owner), await leadPicklists(owner), await sfIndex(owner, { fresh, ctl }), await loadFixes()];
  const sources = pick.sources; const sidx = sourceIndex(sources);
  await loadApproachBans();
  await loadBanOk().catch(() => {});
  if (ctl) { await ctl.pause(); ctl.phase("MOCHICALL のリードを読んでいます"); }
  const targets = await launchTargets(leadIds);
  const rows = []; const dropFields = {};
  if (ctl) { await ctl.pause(); ctl.phase("1件ずつ判定しています"); ctl.progress(0, targets.length); }
  for (const t of targets) {
    //   何百件ごとに手を離す（判定は手元の計算だけで長く続くので、ほかの人の画面・架電の返事を止めないように）
    if (ctl) { await ctl.tick(rows.length); ctl.progress(rows.length); }
    const data = t.src === "bales" ? (t.b_data || t.data || {}) : (t.data || {});
    const phones = phoneCands({ phone: t.phone, data, gate: t.gate, info: t.info });
    const bh = approachBanHitLeadSync({ company: t.company, phone: t.phone, info: t.info }, phones);
    const banned = !!banLeft({ company: t.company, phone: t.phone }, bh, phones);
    const m = matchLead({ company: t.company, phones, banned }, idx.index, approachKeys);
    //   テスト・練習・確認用のリードと、取り込んだ表の見出しの行は SF に作らない（2026-12-05）。「作る」になったものだけ外す
    //   （既存の SF のリードへの結びつけは SF に書かないので、そのまま）。実行は試しの「作る」だけを作るので、実行でも作られない
    if (m.action === "create") { const junk = launchJunkRow(t.company, t.phone); if (junk) { m.action = "skip_test"; m.why = junk; } }
    //   架電画面の「結びつける」と同じ決まり：コンバート済み・アプローチ禁止の SF のリードには結びつけない（あとで書けない・かけてはいけないため）（2026-11-27）
    if (m.action === "link" && m.hit && m.hit.conv) { m.action = "skip_conv"; m.why = `${m.why}（SF ではコンバート済み）`; }
    else if (m.action === "link" && m.hit && m.hit.ban && !/^(なし|無し|解除)$/.test(String(m.hit.ban).trim())) { m.action = "skip_ban"; m.why = `当たった SF のリードがアプローチ禁止（${m.hit.ban}）`; }
    const row = { id: t.id, list: t.list, src: t.src, done: t.done, company: t.company || "", phone: t.phone || "", action: m.action, why: m.why,
      hitId: m.hit ? m.hit.id : "", hitType: m.hit ? (m.hit.type === "lead" ? (m.hit.conv ? "リード（コンバート済み）" : "リード") : "取引先") : "", hitCompany: m.hit ? m.hit.company : "", hitConvAcct: m.hit && m.hit.conv && m.hit.convAcct ? String(m.hit.convAcct) : "" };
    if (m.action === "create") {
      const sg = t.seg && (t.seg.v || 0) >= SEG_V ? t.seg : segOf({ src: t.src, data, company: t.company, phone: t.phone, person: t.person });
      //   リード元（2026-12-02 オーナー決定）：BALES はリードごとのリード元を SF の選択肢に寄せて使い、寄せられない・空は「アウトバウンド」。
      //   CSV・DOC はリードに書いてあった元 → リストに付けた元、無ければ「アウトバウンド」（寄せ方は server/mcleadsrc.js）
      const es = launchSource({ src: t.src, data, data2: t.data, seg: sg, balesListSource: t.b_list_source, listSource: t.lead_source }, sidx);
      row.srcBy = es.by; row.srcRaw = String(es.raw || "").slice(0, 80); row.srcHow = es.how || "";
      if (es.by === "bad_list") { row.action = "bad_source"; row.why = `リストに付けたリード元「${es.v}」は SF のリード元の選択肢に無い（リストのリード元を直すと作れます）`; }
      else if (es.by === "bad_default") { row.action = "bad_source"; row.why = `SF のリード元の選択肢に「${es.v}」が無い（作らない）`; }
      else if (!rt) { row.action = "bad_source"; row.why = "SF に「Mochica（リード）」のレコードタイプが見つからない（作らない）"; }
      const I = t.info || {}; const seg = sg || {};
      const word = seg.gyoshu || pickData(data, /^(業種|業種名|industry|businessCategory)$/i) || I.industry || "";
      //   言葉の順：行に書いてあるままの言葉を先に（seg.gyoshu は全角半角をそろえた形なので、そのまま書くときに BALES の書き方が変わらないように）（2026-12-05）
      const ind = Industry.pick(pick.industries, { id: t.id, words: [pickData(data, /^(業種|業種名|industry|businessCategory)$/i), seg.gyoshu, I.industry], company: t.company, biz: t.biz }, fixes, { restricted: pick.industryRestricted !== false,
        //   業種の列が無く「事業内容」の文から取った言葉（seg.gyoshu）は、業種として書かれたものではないので、そのままは書かない（表で寄るなら寄せる）
        noAsIs: ((b) => (b && seg.gyoshu && industryWordKey(b).startsWith(industryWordKey(seg.gyoshu)) ? [seg.gyoshu] : []))(pickData(data, /^事業内容$/i)) });
      //   決め方の分け（寄せた・そのまま書いた・空なので作らない）と、決め手になった言葉を行に残す（2026-12-05）
      const industry = ind.value; row.word = String(ind.word || word).slice(0, 60); row.indHow = ind.how || ""; row.indBy = ind.by || (ind.how === "empty" ? "空なので作らない" : ""); row.gyokai = ind.gyokai || seg.gyokai || Industry.gyokai(word, t.company) || "";
      if (row.action === "create" && !industry) { row.action = "need_industry"; row.why = `${ind.why || "業種が決まらない"}（下の「要確認」で選ぶと作れるようになります）`; row.cands = ind.cands || []; }
      row.fields = leadFields({
        company: t.company, phone: t.phone || phones[0] || "", person: t.person || ((I.contacts || [])[0] || {}).name || "",
        title: pickData(data, /^(役職|title|position|部署)$/i),
        email: [I.email, pickData(data, /mail|メール/i, (v) => MAIL_RE.test(v) && !OWN.test(v))].find((v) => v && MAIL_RE.test(String(v))) || "",
        web: I.web || pickData(data, /^(url|web|webサイト|hp|ホームページ|サイト|website|homepage)$/i, (v) => /\.[a-z]{2,}/i.test(v) && !OWN.test(v)),
        pref: seg.prefBy === "住所" ? seg.pref : prefFromAddress(pickData(data, /^(companyAddress|address|住所|所在地|本社所在地|会社住所)$/i)), address: pickData(data, /^(companyAddress|address|住所|所在地|本社所在地|会社住所)$/i),
        industry, source: es.v, list: t.list, src: t.src,
      }, rt);
      //   この人が作れない項目（見えない・createable でない）は送らない。外した項目の名前は試しと実行の結果に出す（作る前に分かるように）
      if (pick.writable) for (const k of Object.keys(row.fields)) if (!pick.writable.has(k)) { delete row.fields[k]; dropFields[k] = (dropFields[k] || 0) + 1; }
    }
    rows.push(row);
  }
  if (ctl) { await ctl.pause(); ctl.phase("件数と見本をまとめています"); }
  const count = {}; for (const r of rows) count[r.action] = (count[r.action] || 0) + 1;
  const bySrc = {}; for (const r of rows) { const o = bySrc[r.src] || (bySrc[r.src] = {}); o[r.action] = (o[r.action] || 0) + 1; }
  const samples = {}; for (const r of rows) { const a = samples[r.action] || (samples[r.action] = []); if (a.length < 5) a.push(r); }
  // 要確認（業種が決まらない）は、業種の言葉ごとにまとめる（同じ言葉をまとめて1回で直せるように）
  const need = new Map();
  for (const r of rows.filter((x) => x.action === "need_industry")) { const k = r.word || ""; const g = need.get(k) || { word: k, n: 0, gyokai: r.gyokai, cands: r.cands || [], ids: [], examples: [] }; g.n++; if (g.ids.length < 500) g.ids.push(r.id); if (g.examples.length < 3) g.examples.push(r.company); need.set(k, g); }
  const indKind = (by) => (/^決まり（小分類/.test(by) ? "小分類の決まりで寄せた" : /^決まり/.test(by) ? "決まりで寄せた" : /^人が/.test(by) ? "人が決めた" : /^SF に入っている値/.test(by) ? "SF に入っている【0831】の値をそのまま" : /^対応表/.test(by) ? "対応表で寄せた" : /^そのまま/.test(by) ? "そのまま書いた" : "同じ言葉");
  const indBy = {}, indSamples = {};
  for (const r of rows.filter((x) => x.action === "create")) { const k = indKind(r.indBy); indBy[k] = (indBy[k] || 0) + 1;
    const a = indSamples[k] || (indSamples[k] = []); if (a.length < 5) a.push({ company: r.company, word: r.word, industry: r.fields && r.fields.Industry, by: r.indBy }); }
  //   リード元の決め方ごとの件数と見本（SF に同じ会社が無く、作る判定まで進んだリード＝「作る」と業種の要確認を合わせた数）
  const source = sourceSummary(rows.filter((x) => x.srcBy && ["create", "need_industry"].includes(x.action)));
  //   業種の決め方の3つの分け（寄せた・そのまま書いた・空なので作らない）の件数と、言葉 → 書く値の見本（多い順に20種類）（2026-12-05 オーナー決定）
  const indHow = industrySummary(rows.filter((x) => x.indHow && ["create", "need_industry"].includes(x.action)));
  //   テスト・練習・見出しの行として外したものの件数と見本（会社名と理由。多い順に20種類）
  const testRows = junkSummary(rows.filter((x) => x.action === "skip_test"));
  return { at: new Date().toISOString(), ms: Date.now() - t0, targets: rows.length, count, bySrc, samples, rows, labels: LAUNCH_ACTION,
    //   作れないので外した項目（項目の名前と、外したリードの数）。SF の describe が読めず確かめられなかったときは fieldsChecked=false
    dropFields: Object.entries(dropFields).sort((a, b) => b[1] - a[1]).map(([field, n]) => ({ field, n })), fieldsChecked: !!pick.writable,
    needIndustry: [...need.values()].sort((a, b) => b.n - a.n).slice(0, 200), indBy, indSamples, indHow, testRows, source, industries: (pick.industries || []).map((o) => o.value), sourceValues: sources ? [...sources] : null,
    sf: { leads: idx.leads, accts: idx.accts, indexAt: new Date(idx.at).toISOString(), recordType: !!rt, sources: sources ? sources.size : null, industries: pick.industries ? pick.industries.length : null,
      sourceRestricted: pick.sourceRestricted, industryRestricted: pick.industryRestricted }, dropped: [..._dropped] };
}
// 本番の立ち上げ（MCCALL_SF_LAUNCH=1 のときだけ・管理者が画面で押したときだけ）。試しと同じ判定で、結びつける・取引先を残す・1件ずつ作る。
//   始める前に索引を作り直す（途中で止まってやり直しても、前に作ったリードを「結びつける」に回して二重に作らないため）。
//   SF の API の回数を守るため、作るのは1件ずつ間をあけて（PACE_MS）・1回の実行で max 件まで。止める（stop）を押すと、いま作っている1件で止まる
export const LAUNCH_PACE_MS = 600, LAUNCH_MAX = 2000, LAUNCH_DEFAULT = 300, LAUNCH_SAME_FAIL_MAX = 10;
let _launch = { running: false, stop: false, last: null, cur: null };
// 実行は夜の窓（日本時間 21時〜朝7時）の中だけ進める（2026-12-02 オーナー決定「重い裏の処理は夜だけ」）。
//   昼に押されたら控え（_queue。再起動しても消えないよう設定にも残す）に入れ、窓が開いたら始める。窓が閉じたら止めて、残りを次の夜に続ける。
//   どうしても昼に回すときだけ、環境変数 MCCALL_SF_LAUNCH_ANYTIME=1（再起動が要る）
//   窓の判定は、ほかの重い処理と同じ server/mcnight.js の inNight（MCCALL_NIGHT_START・END・OFF で変えられる）にそろえた
export const launchWindowOpen = (now) => process.env.MCCALL_SF_LAUNCH_ANYTIME === "1" || inNight(now);
let _queue = null, _queueLoaded = false;
async function queueLoad() {
  if (_queueLoaded) return _queue;
  const st = await getSettings().catch(() => null); if (!st) return _queue;   // 読めなかったら、次にもう一度読む
  const q = st.mccallSfLaunchQueue; _queue = q && q.max > 0 ? q : null; _queueLoaded = true;
  const g = st.mccallSfLaunchGrant; _grant = g && g.by ? g : null;   // 再起動のあとも、許可を覚えている
  return _queue;
}
// 実行の許可を残す（コネクタの道具で confirm=true のとき）。だれが・いつ
async function grantSave(by) {
  const g = { by: String(by || ""), at: new Date().toISOString() };
  await saveSettings({ mccallSfLaunchGrant: g });   // 残せなかったら実行もしない（呼んだ側にエラーを返す）
  _grant = g; return g;
}
async function queueSave(q) { _queue = q; _queueLoaded = true; await saveSettings({ mccallSfLaunchQueue: q }).catch((e) => console.error("[mcmql] SF 立ち上げの控えを残せませんでした", e.message)); }
export const launchState = () => ({ running: _launch.running, stopping: _launch.running && _launch.stop, cur: _launch.cur, last: _launch.last,
  queue: _queue ? { by: _queue.by, max: _queue.max, at: _queue.at } : null, window: { open: launchWindowOpen(), label: NIGHT_LABEL } });
// 実行の結果のまとめ（コネクタの道具の下見に出す）：作った・結びつけた・失敗の件数と、失敗の理由の上位（会社名は外して理由だけ数える）・作った Id の見本
export function summarizeRun(st) {
  if (!st) return null;
  const why = {};
  for (const e of st.errors || []) { const k = String(e).replace(/^[^：]*：/, "").slice(0, 120) || "（理由なし）"; why[k] = (why[k] || 0) + 1; }
  return { by: st.by, at: st.at, phase: st.phase, max: st.max, total: st.total, created: st.created || 0, linked: st.linked || 0, acct: st.acct || 0, failed: st.failed || 0,
    reasons: Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, n]) => ({ reason, n })), ids: (st.ids || []).slice(0, 10),
    droppedFields: st.droppedFields || [], left: st.left, queuedLeft: st.queuedLeft, stopped: !!st.stopped, stopWhy: st.stopWhy || "", windowClosed: !!st.windowClosed, error: st.error || "", ms: st.ms, ind: st.ind, skipped: st.skipped };
}
// 管理者が「実行する」を押したとき：夜の窓の中ならすぐ始め、外なら控えに入れる（返すのは { started } か { queued }）
export async function launchRequest(owner, { by = "", max = LAUNCH_DEFAULT, windowOpen = launchWindowOpen } = {}) {
  if (!launchOn()) throw new Error("SF への立ち上げは、オーナーの承認後に有効にします（いまは試しだけです）");
  const lim = Math.max(1, Math.min(LAUNCH_MAX, parseInt(max, 10) || LAUNCH_DEFAULT));
  if (_launch.running) return { running: true };
  await queueSave({ owner: String(owner || ""), by: String(by || ""), max: lim, at: new Date().toISOString() });
  if (!windowOpen()) { console.log(`[mcmql] SF 立ち上げを控えました（${NIGHT_LABEL} に始めます・最大 ${lim}件）by ${by}`); return { queued: true, queue: launchState().queue }; }
  launchRun(owner, { by, max: lim, fromQueue: true, windowOpen }).catch((e) => console.error("[mcmql] SF 立ち上げが止まりました", e.message));
  return { started: true };
}
// 控えがあって夜の窓が開いていれば始める（5分ごとの見回りから呼ぶ。新しい定時処理は作らない）
//   返すのは { run: 始めた実行の Promise }（始めなければ false。呼ぶ側は実行の終わりを待たない）。paceMs・windowOpen は試験から渡せるように
export async function launchQueueTick(getOwner, { windowOpen = launchWindowOpen, paceMs = LAUNCH_PACE_MS } = {}) {
  if (_launch.running || _linkRun.running) return false;
  const q = await queueLoad(); if (!launchOn() || !q || !windowOpen()) return false;   // 許可は控えと一緒に読むので、読んでから見る
  const owner = q.owner || (await getOwner().catch(() => ""));
  if (!owner) return false;
  const by = /夜の窓で開始$/.test(q.by || "") ? q.by : `${q.by || "控え"}・夜の窓で開始`;
  const p = launchRun(owner, { by, max: q.max, fromQueue: true, windowOpen, paceMs });
  p.catch((e) => console.error("[mcmql] 控えていた SF 立ち上げが止まりました", e.message));
  return { run: p };
}
// 控えを取り消す（まだ始まっていないもの。作ったリードには何もしない）
export async function launchQueueCancel() { if (!(await queueLoad())) return false; await queueSave(null); return true; }
// ---- 結びつけるだけ（2026-12-01 福井さん「全件 SF とつながっている状態を作って」）----
//   SF には書かず、MOCHICALL のリードに SF のリード・取引先の Id を入れるだけ（MCCALL_SF_LAUNCH が無くても動く。手元の DB だけで、あとで外せる）。
//   ・link：電話と会社名が同じ SF のリード → sf_lead_id
//   ・acct：同じ会社名の取引先（リードは無い）→ sf_acct_id（取引先がある会社にリードを作ると SF で二重になるため、作らずに取引先とつなぐ）
//   ・skip_conv：同じ会社の SF のリードがコンバート済み → コンバート先の取引先 → sf_acct_id（コンバート済みのリードには書けないため）
//   ・review（電話だけ同じ）：【…】や（…）・株式会社などを外した会社名が同じときだけ当たった先へ（名前が違う会社はつながない）
const coreName = (s) => String(s ?? "").normalize("NFKC").replace(/【[^】]*】|\([^)]*\)|（[^）]*）|\[[^\]]*\]/g, "").replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)|㈱|㈲|[\s・.,、。'"\-ー‐]/g, "").toLowerCase();
let _linkRun = { running: false, last: null };
export const linkState = () => ({ ..._linkRun });
export async function linkOnlyRun(owner, { by = "" } = {}) {
  if (_linkRun.running || _launch.running) throw new Error("いま SF との結びつけ・立ち上げを実行中です。終わってからやり直してください");
  _linkRun = { running: true, last: _linkRun.last };
  const t0 = Date.now(); const st = { by, at: new Date().toISOString(), lead: 0, acct: 0, conv: 0, review: 0, reviewSkip: 0, ban: 0, left: {} };
  try {
    const plan = await launchPlan(owner, { fresh: true });
    const changed = [];
    const setLead = async (r, id) => { const x = await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1 AND (sf_lead_id IS NULL OR sf_lead_id !~ '^00Q')`, [r.id, id]); if (x.rowCount) changed.push(r.id); return x.rowCount; };
    const setAcct = async (r, id) => (await P().query(`UPDATE mc_call_leads SET sf_acct_id=$2 WHERE id=$1 AND sf_acct_id IS NULL`, [r.id, id])).rowCount;
    for (const r of plan.rows) {
      const isLead = SF_ID.test(r.hitId), isAcct = /^001[0-9A-Za-z]{12,15}$/.test(r.hitId);
      if (r.action === "link" && isLead) st.lead += await setLead(r, r.hitId);
      else if (r.action === "acct" && isAcct) st.acct += await setAcct(r, r.hitId);
      else if (r.action === "skip_conv" && /^001/.test(r.hitConvAcct)) st.conv += await setAcct(r, r.hitConvAcct);
      //   アプローチ禁止の SF のリードに当たったもの：かけないが、どの SF のリードか分かるようにつなぐ（MQL で外れるので「かける」には出ない）
      else if (r.action === "skip_ban" && isLead) st.ban += await setLead(r, r.hitId);
      else if (r.action === "review" && (isLead || isAcct)) {
        if (coreName(r.company) && coreName(r.company) === coreName(r.hitCompany)) st.review += isLead ? await setLead(r, r.hitId) : await setAcct(r, r.hitId);
        else st.reviewSkip++;
      } else st.left[r.action] = (st.left[r.action] || 0) + 1;
    }
    if (changed.length) { await refreshSfx(owner, { leadIds: changed }).catch(() => {}); await computeMql({ leadIds: changed }).catch(() => {}); }
    _plan_reset();
    st.ms = Date.now() - t0; st.phase = "終わりました";
    console.log(`[mcmql] SF と結びつけるだけ（${by}）：リード ${st.lead}・取引先 ${st.acct}・コンバート先 ${st.conv}・要確認 ${st.review}（名前違いで外した ${st.reviewSkip}）・禁止 ${st.ban}`);
    return st;
  } catch (e) { st.error = String(e.message).slice(0, 300); st.phase = "止まりました（エラー）"; throw e; }
  finally { _linkRun = { running: false, last: st }; }
}
export function launchStop() { if (!_launch.running) return false; _launch.stop = true; return true; }
export async function launchRun(owner, { leadIds = null, by = "", max = LAUNCH_DEFAULT, paceMs = LAUNCH_PACE_MS, fromQueue = false, windowOpen = launchWindowOpen } = {}) {
  if (!launchOn()) throw new Error("SF への立ち上げは、オーナーの承認後に有効にします（いまは試しだけです）");
  if (_launch.running) throw new Error("いま SF への立ち上げを実行中です。終わってからやり直してください");
  if (!windowOpen()) throw new Error(`SF にリードを作るのは ${NIGHT_LABEL} の間だけです（昼は架電と SF を取り合わないため）。「実行する」を押しておくと、夜に自動で始まります`);
  const lim = Math.max(1, Math.min(LAUNCH_MAX, parseInt(max, 10) || LAUNCH_DEFAULT));
  _launch = { running: true, stop: false, last: _launch.last, cur: null };
  const t0 = Date.now(); const st = { by, at: new Date().toISOString(), phase: "試しと同じ判定を作り直しています", max: lim, total: 0, linked: 0, acct: 0, created: 0, failed: 0, errors: [], ids: [], stopped: false, calls: 0 };
  _launch.cur = st;
  try {
    const plan = await launchPlan(owner, { leadIds, fresh: !leadIds });
    const creates = plan.rows.filter((x) => x.action === "create");
    st.total = Math.min(creates.length, lim); st.left = Math.max(0, creates.length - lim); st.phase = "結びつけています";
    //   業種の決め方ごとの数（試しと同じ分け）：作ったリードのうち寄せた・そのまま書いた件数と、業種が空で作らなかった件数
    st.ind = { mapped: 0, asis: 0, empty: (plan.indHow && plan.indHow.empty) || 0 };
    //   作れないので送らなかった項目（試しと同じ。SF の describe で見えない・createable でない項目）
    st.droppedFields = plan.dropFields || []; st.fieldsChecked = plan.fieldsChecked !== false;
    const changed = [];
    //   同じ理由の失敗が続いたら止める（2026-12-06：Description が見えず 300件すべて同じ理由で失敗した。10件続いたら残りも同じなので、むだに試さない）
    let streak = 0, lastWhy = "";
    const failed = (r, msg) => {
      st.failed++; if (st.errors.length < 50) st.errors.push(`${r.company}：${msg}`);
      const why = String(msg).replace(/0[0-9A-Za-z]{14,17}/g, "…").slice(0, 200);
      streak = why === lastWhy ? streak + 1 : 1; lastWhy = why;
      if (streak >= LAUNCH_SAME_FAIL_MAX) { st.stopped = true; st.stopWhy = `同じ理由の失敗が ${LAUNCH_SAME_FAIL_MAX}件続いたので止めました：${why}`; return true; }
      return false;
    };
    for (const r of plan.rows) {
      if (_launch.stop) break;
      if (r.action === "link" && SF_ID.test(r.hitId)) {
        const x = await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1 AND (sf_lead_id IS NULL OR sf_lead_id !~ '^00Q')`, [r.id, r.hitId]);
        if (x.rowCount) { st.linked++; changed.push(r.id); }
      } else if (r.action === "acct" && r.hitId) {
        const x = await P().query(`UPDATE mc_call_leads SET sf_acct_id=$2 WHERE id=$1 AND sf_acct_id IS NULL`, [r.id, r.hitId]);
        if (x.rowCount) st.acct++;
      }
    }
    //   作るのは架電画面の「SF にリードを作る」と同じ sfCreateRecord で1件ずつ（2026-11-27）。
    //   salesforce.js はみんなで使う作りで MOCHICA の側では足せないため、まとめて作る API は使わない（SF の呼び出しは件数ぶんになる）
    st.phase = "SF にリードを作っています";
    let tried = 0;
    for (const r of creates.slice(0, lim)) {
      if (_launch.stop) { st.stopped = true; break; }
      //   夜の窓が閉じたら止める（残りは控えに残り、次の夜に続ける）
      if (!windowOpen()) { st.stopped = true; st.windowClosed = true; st.stopWhy = `${NIGHT_LABEL} の窓が閉じたので止めました${fromQueue ? "。残りは次の夜に続けます" : ""}`; break; }
      //   途中で再起動しても押した件数を超えて作らないよう、控えの残りの件数を25件ごとに書き直す
      if (fromQueue && tried && tried % 25 === 0 && _queue) await queueSave({ ..._queue, max: Math.max(1, lim - tried) });
      tried++;
      //   レコードタイプは必ず「Mochica（リード）」（試しで見つからなければ create にならないが、念のため作る直前にも確かめる）
      if (!r.fields || !r.fields.RecordTypeId) { if (failed(r, `レコードタイプ「${MC_RT}」が無いので作りませんでした`)) break; continue; }
      let id = ""; st.calls++;
      try { id = String(((await sfCreateRecord(owner, "Lead", r.fields)) || {}).id || ""); }
      catch (e) {
        const stop = failed(r, String(e.message).slice(0, 200));
        //   SF の API の回数の上限・権限切れ・つなぎ切れは、続けても全部失敗するので止める
        if (/REQUEST_LIMIT_EXCEEDED|TotalRequests|INVALID_SESSION_ID|401|つなが|連携/i.test(String(e.message))) { st.stopped = true; st.stopWhy = "SF の API の上限か、つなぎが切れたので止めました"; break; }
        if (stop) break;
        await new Promise((res) => setTimeout(res, paceMs)); continue;
      }
      if (!SF_ID.test(id)) { if (failed(r, "作れませんでした")) break; continue; }
      streak = 0; lastWhy = "";
      await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1 AND (sf_lead_id IS NULL OR sf_lead_id !~ '^00Q')`, [r.id, id]);
      st.created++; changed.push(r.id); if (r.indHow === "mapped" || r.indHow === "asis") st.ind[r.indHow]++;
      if (st.ids.length < 10) st.ids.push(id);   // 作った SF のリードの Id の見本（SF で開いて確かめられるように。2026-12-06）
      if (paceMs > 0) await new Promise((res) => setTimeout(res, paceMs));
    }
    if (_launch.stop) st.stopped = true;
    //   控え：窓が閉じて止まったときだけ残り（押した件数 − 試した件数）を残す。終わった・人が止めた・SF の上限で止まったときは消す
    if (fromQueue) { const rest = st.windowClosed ? Math.min(lim - tried, creates.length - tried) : 0; st.queuedLeft = Math.max(0, rest); await queueSave(rest > 0 && _queue ? { ..._queue, max: rest } : null); }
    _idx = null;   // 作ったリードを次の判定で必ず見るように
    st.phase = "作ったリードの SF の項目を読み直しています";
    if (changed.length) { await refreshSfx(owner, { leadIds: changed }).catch(() => {}); await computeMql({ leadIds: changed }).catch(() => {}); await refreshXd({ leadIds: changed }).catch(() => {}); }
    st.skipped = Object.fromEntries(Object.entries(plan.count).filter(([k]) => !["link", "create"].includes(k)));
    st.phase = st.stopped ? "止めました" : "終わりました";
  } catch (e) {
    st.error = String(e.message).slice(0, 300); st.phase = "止まりました（エラー）";
    //   控えから始めて失敗したとき：5分ごとに重い作り直しをくり返さないよう、3回失敗したら控えを消す（もう一度押してもらう）
    if (fromQueue && _queue) { const n = (_queue.tries || 0) + 1; await queueSave(n >= 3 ? null : { ..._queue, tries: n }); }
    throw e;
  }
  finally {
    st.ms = Date.now() - t0; _launch = { running: false, stop: false, last: st, cur: null };
    await saveSettings({ mccallSfLaunchLast: st }).catch(() => {});
    console.log(`[mcmql] SF 立ち上げ（${by}）：結びつけた ${st.linked}・作った ${st.created}・取引先だけ ${st.acct}・作れなかった ${st.failed}${st.ind ? `・業種：寄せた ${st.ind.mapped}・そのまま書いた ${st.ind.asis}・空で作らなかった ${st.ind.empty}` : ""}${st.stopped ? "・途中で止めた" : ""}`);
  }
  return st;
}

// ---- 画面（API）。画面は増やさない：管理者が状態を見る・今すぐ読み直す・試しの CSV を落とす・承認後に実行する ----
// 画面・コネクタの試し。裏で1つだけ作り、できたものを持つ（画面の cached=1 は10分以内のものを使う）
//
// 試しの結果を DB に残す（2026-12-02 福井さん）
//   なぜ：試しはメモリの中で作るので、デプロイでサーバーが再起動するたびに消えた（12/2 2:06・2:17・2:28 に始めた試しが、
//   2:13・2:20・2:52 の再起動で3回とも結果を残さずに消えた）。そこで
//     ① できた試しを mc_sf_plan_store の「last」の行に残す（件数・見本などのまとめ＝body、全件の CSV＝csv_gz。1行を上書きするだけで増えない）。
//        再起動のあとはここから戻し、いつ作った結果か（何分前か）を返す
//     ② 作り始めたら「building」の行に印を残し、できた・止めた・失敗したら消す。起動したときに印が残っていれば、
//        前のサーバーが作りかけで消えたということなので、作り直す（夜の窓の中ならすぐ、外なら次の夜に）。
//        試しそのものがサーバーを落としていた場合に落ち続けないよう、続けて作り直すのは PLAN_RESUME_MAX 回まで
//     ③ どの段階に何秒かかったか（timing）は mcsfjob.js が結果に入れる
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
export const PLAN_RESUME_MAX = 5;                       // 再起動で消えた試しを、続けて自動で作り直す回数の上限
const PLAN_BOOT_WAIT_MS = 120e3;                        // 起動してから作り直すまで待つ時間（起動の直後は、ほかの読み込みで重いため）
const PLAN_MARK_MAX_AGE_MS = 24 * 3600e3;               // これより古い「作りかけ」の印は、もう作り直さない
const PLAN_CSV_MAX = 40 * 1024 * 1024;                  // これより大きい CSV は残さない（DB を太らせない。まとめだけ残す）
let _storeReady = null;
function ensurePlanStore() {
  if (!_storeReady) _storeReady = P().query(`CREATE TABLE IF NOT EXISTS mc_sf_plan_store (k TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), body JSONB, csv_gz BYTEA)`).catch((e) => { _storeReady = null; throw e; });
  return _storeReady;
}
//   JSONB に入らない文字（\u0000）は外す
const toJsonb = (o) => JSON.stringify(o).replace(/\\u0000/g, "");
async function planStoreSave(plan, info = {}) {
  await ensurePlanStore();
  const { rows, ...rest } = plan || {};
  let csv = null;
  if (Array.isArray(rows)) { const text = planCsv(rows); if (Buffer.byteLength(text) <= PLAN_CSV_MAX) csv = await gzip(Buffer.from(text, "utf8")); }
  await P().query(`INSERT INTO mc_sf_plan_store (k, at, body, csv_gz) VALUES ('last', $1, $2::jsonb, $3)
    ON CONFLICT (k) DO UPDATE SET at = EXCLUDED.at, body = EXCLUDED.body, csv_gz = EXCLUDED.csv_gz`, [new Date(info.t || Date.now()), toJsonb({ ...rest, by: info.by || "" }), csv]);
  await P().query(`DELETE FROM mc_sf_plan_store WHERE k = 'building'`);
}
async function planStoreLoad() {
  await ensurePlanStore();
  const r = (await P().query(`SELECT at, body, csv_gz IS NOT NULL AS has_csv FROM mc_sf_plan_store WHERE k = 'last'`)).rows[0];
  return r && r.body ? { t: new Date(r.at).getTime(), plan: { ...r.body, hasCsv: !!r.has_csv } } : null;
}
async function planStoreCsv() {
  await ensurePlanStore();
  const r = (await P().query(`SELECT csv_gz FROM mc_sf_plan_store WHERE k = 'last'`)).rows[0];
  return r && r.csv_gz ? (await gunzip(r.csv_gz)).toString("utf8") : "";
}
const planMarkSet = async (m) => { await ensurePlanStore(); await P().query(`INSERT INTO mc_sf_plan_store (k, at, body) VALUES ('building', now(), $1::jsonb) ON CONFLICT (k) DO UPDATE SET at = now(), body = EXCLUDED.body, csv_gz = NULL`, [toJsonb(m)]); };
const planMarkDel = async () => { await ensurePlanStore(); await P().query(`DELETE FROM mc_sf_plan_store WHERE k = 'building'`); };
const planMarkGet = async () => { await ensurePlanStore(); const r = (await P().query(`SELECT at, body FROM mc_sf_plan_store WHERE k = 'building'`)).rows[0]; return r && r.body ? { ...r.body, at: new Date(r.at).getTime() } : null; };

//   DB への書き込みは1つずつ順番に（すぐ終わる試しで、作り始めの印を書く前に「できた」の片づけが走らないように）
let _storeQ = Promise.resolve();
const inOrder = (fn) => { const p = _storeQ.then(fn, fn); _storeQ = p.catch(() => {}); return p; };
export const planStoreIdle = () => _storeQ;   // 試験用：書き込みが落ち着くのを待つ
const _planJob = makePlanJob(({ owner, fresh, ctl }) => launchPlan(owner, { fresh, ctl }), { hooks: {
  //   作りかけの印：だれが・どう作っていたか（起動のあとの作り直しに使う）。tries＝再起動で消えて作り直した回数
  onStart: (i) => { _resume = null; _resumeNote = ""; return inOrder(() => planMarkSet({ by: i.by, fresh: !!i.fresh, owner: String((i.opts && i.opts.owner) || ""), startedAt: new Date(i.startedAt).toISOString(), tries: (i.opts && i.opts.tries) || 0 })); },
  onDone: (plan, i) => inOrder(() => planStoreSave(plan, i)).then(() => console.log(`[mcmql] SF 立ち上げの試しを DB に残しました（対象 ${plan && plan.targets}件・${plan && plan.timing ? plan.timing.totalSec : "-"}秒）`)),
  onEnd: () => inOrder(() => planMarkDel()),
  onClear: () => inOrder(() => ensurePlanStore().then(() => P().query(`DELETE FROM mc_sf_plan_store WHERE k = 'last'`))),
} });
// 試験用：再起動したのと同じ状態にする（メモリの中の試し・索引・戻した印を忘れる。DB は触らない）
export function _planForgetForTest() { _planRestored = false; _planJob._forget(); _idx = null; _resume = null; _resumeNote = ""; }
function _plan_reset() { _planJob.clear(); }
const PLAN_FRESH_MS = 10 * 60e3;
// 再起動のあと、DB に残した結果を1回だけ戻す（読めなかったら、次に呼ばれたときにもう一度）
let _planRestored = false;
export async function planRestore() {
  if (_planRestored) return;
  const x = await planStoreLoad(); _planRestored = true;
  if (x && _planJob.restore(x)) console.log(`[mcmql] 再起動の前に作った SF 立ち上げの試しを戻しました（${Math.round((Date.now() - x.t) / 60e3)}分前の結果）`);
}
// 作りかけで消えた試し（起動のときに印から読む）。夜の窓の外なら、窓が開くまでここに持つ
let _resume = null, _resumeNote = "";
export const planResumeState = () => (_resume ? { waiting: true, by: _resume.by, startedAt: _resume.startedAt, tries: _resume.tries || 0,
  note: `作っている途中でサーバーが再起動したので、${inNight() ? "まもなく自動で作り直します" : "夜の窓が開いたら自動で作り直します"}` } : _resumeNote ? { waiting: false, note: _resumeNote } : null);
// 起動のあとに1回：残した結果を戻し、「作りかけ」の印が残っていれば作り直す
export async function planBootCheck(getOwner) {
  await planRestore().catch((e) => console.error("[mcmql] 残しておいた試しを読めませんでした", e.message));
  if (_planJob.running()) return null;                 // 起動してすぐ人が作り始めていたら、その印なので触らない
  const m = await planMarkGet(); if (!m) return null;
  if (Date.now() - m.at > PLAN_MARK_MAX_AGE_MS) { await planMarkDel(); return null; }
  if ((m.tries || 0) >= PLAN_RESUME_MAX) {
    await planMarkDel();
    _resumeNote = `作っている途中の再起動が ${PLAN_RESUME_MAX}回続いたので、自動の作り直しをやめました（試しが重くてサーバーが落ちているおそれがあります）。様子を見てから、手でもう一度作ってください`;
    console.error(`[mcmql] SF 立ち上げの試し：${_resumeNote}`);
    return null;
  }
  _resume = m;
  console.log(`[mcmql] SF 立ち上げの試しが、作っている途中の再起動で消えていました（${m.by}・${(m.tries || 0) + 1}回目の作り直し）。${inNight() ? "作り直します" : "夜の窓が開いたら作り直します"}`);
  return planResumeTick(getOwner);
}
// 作り直しを始める（夜の窓の中だけ。メモリに余裕がなければ、次の見回りでもう一度）。返すのは { run: Promise } か false
export async function planResumeTick(getOwner) {
  if (!_resume || _planJob.running() || !inNight()) return false;
  const m = _resume;
  const owner = m.owner || (await getOwner().catch(() => ""));
  if (!owner || !_resume) return false;
  const by = `${String(m.by || "").replace(/・再起動のあと自動で作り直し$/, "")}・再起動のあと自動で作り直し`;
  let p;
  try { p = _planJob.start({ owner, fresh: !!m.fresh, tries: (m.tries || 0) + 1 }, by); }
  catch (e) { console.error("[mcmql] SF 立ち上げの試しの作り直しを、まだ始められません（次の見回りでもう一度）", e.message); return false; }
  p.catch((e) => console.error("[mcmql] 作り直した SF 立ち上げの試しが止まりました", e.message));
  return { run: p };
}
export function registerMcMql(app, { adminOnly, sfActor, getOwner, me }) {
  app.get("/api/mccall/mql/status", adminOnly(async (req, res) => {
    const t = (await P().query(`SELECT count(*) AS n, count(*) FILTER (WHERE c.mql IS NULL) AS unjudged,
        count(*) FILTER (WHERE c.mql IS NOT NULL AND NOT (COALESCE((c.mql->>'ok')::boolean,false) OR ${untilPassed("c.mql")})) AS out,
        count(*) FILTER (WHERE c.sf_lead_id ~ '^00Q') AS linked, count(*) FILTER (WHERE c.sfx IS NOT NULL) AS read, count(*) FILTER (WHERE c.sfx ? '_missing') AS missing
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE NOT c.done AND c.dup_of IS NULL AND NOT l.closed`)).rows[0];
    const why = (await P().query(`SELECT w, count(*) AS n FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id, jsonb_array_elements_text(COALESCE(c.mql->'why','[]'::jsonb)) AS w
      WHERE NOT c.done AND c.dup_of IS NULL AND NOT l.closed AND NOT (COALESCE((c.mql->>'ok')::boolean,false) OR ${untilPassed("c.mql")}) GROUP BY 1 ORDER BY 2 DESC`)).rows;
    const st = (await getSettings().catch(() => ({}))).mccallMqlNightly || {};
    res.json({ ok: true, gate: mqlGateOn(), nightly: process.env.MCCALL_MQL_NIGHTLY !== "0", running: _night.running, last: _night.last || st.last || null,
      night: nightState(),   // 夜の窓：いま止まっているか・動いているか・次に動く時刻・処理ごとの様子
      total: +t.n, unjudged: +t.unjudged, out: +t.out, sf: { linked: +t.linked, read: +t.read, missing: +t.missing, dropped: [..._dropped] },
      why: why.map((r) => ({ k: r.w, label: MQL_WHY[r.w] || r.w, n: +r.n })), launch: { on: launchOn(), auto: launchAutoOn(), ...launchState(), last: _launch.last || (await getSettings().catch(() => ({}))).mccallSfLaunchLast || null } });
  }));
  // MQL 外の理由（2026-11-27）：リスト管理の分け口タブから使う（画面はこちらでは作らない）。外れたリードは消していないので、ここで理由ごと・1件ずつ見られる。
  //   ?list=MOCHICALL のリストの id ／ ?member=担当のメール … MOCHICALL に入っているリード（印 mc_call_leads.mql）
  //   ?bales=リスト管理のリストの印（list_key）／ ?name=kinbot の担当名 … BALES のリストの、かけられる行のうち外れる行（手持ち300件・今日の100件に入れない行）
  //   ?limit=… 返す行の数（既定 500・最大 5000）。数（out・why）はいつも全件で数える
  app.get("/api/mccall/mql/out", adminOnly(async (req, res) => {
    const lim = Math.min(5000, Math.max(0, parseInt(req.query.limit, 10) || 500));
    const label = (k) => MQL_WHY[k] || k;
    const countWhy = (rows) => { const m = {}; for (const r of rows) for (const w of r.why || []) m[w] = (m[w] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ k, label: label(k), n })); };
    if (req.query.bales) {
      const b = await mcBalesMqlRows(String(req.query.bales).slice(0, 200), { name: String(req.query.name || "") });
      if (!b) return res.status(404).json({ error: "そのリスト（リスト管理）が見つかりません。リストの印（list_key）を確かめてください" });
      return res.json({ ok: true, gate: mqlGateOn(), scope: "bales", total: b.total, out: b.out, why: countWhy(b.rows),
        rows: b.rows.slice(0, lim).map((r) => ({ ...r, labels: (r.why || []).map(label) })) });
    }
    const p = []; const w = ["NOT c.done", "c.dup_of IS NULL", "NOT l.closed"];
    if (req.query.list) { p.push(parseInt(req.query.list, 10) || 0); w.push(`c.list_id = $${p.length}`); }
    if (req.query.member) { p.push(String(req.query.member).toLowerCase().slice(0, 200)); w.push(`lower(c.assigned_to) = $${p.length}`); }
    const OUT = `c.mql IS NOT NULL AND NOT (COALESCE((c.mql->>'ok')::boolean,false) OR ${untilPassed("c.mql")})`;
    const t = (await P().query(`SELECT count(*) AS n, count(*) FILTER (WHERE c.mql IS NULL) AS unjudged, count(*) FILTER (WHERE ${OUT}) AS out
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE ${w.join(" AND ")}`, p)).rows[0];
    const why = (await P().query(`SELECT x AS k, count(*) AS n FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id, jsonb_array_elements_text(COALESCE(c.mql->'why','[]'::jsonb)) AS x
      WHERE ${w.join(" AND ")} AND ${OUT} GROUP BY 1 ORDER BY 2 DESC`, p)).rows;
    const rows = lim ? (await P().query(`SELECT c.id, c.company, c.assigned_to, c.list_id, l.name AS list, c.mql->'why' AS why, c.mql->>'until' AS until, c.mql->>'at' AS at
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE ${w.join(" AND ")} AND ${OUT} ORDER BY c.id LIMIT ${lim}`, p)).rows : [];
    res.json({ ok: true, gate: mqlGateOn(), scope: "mochicall", total: +t.n, unjudged: +t.unjudged, out: +t.out,
      why: why.map((r) => ({ k: r.k, label: label(r.k), n: +r.n })), rows: rows.map((r) => ({ ...r, labels: (r.why || []).map(label) })) });
  }));
  // 今すぐ読み直す（夜の読み直しと同じ。裏で走らせて、終わったら status の last に出る）
  app.post("/api/mccall/mql/refresh", adminOnly(async (req, res) => {
    if (_night.running) return res.json({ ok: true, running: true });
    if (nightDeny(req, res, "SF の項目の読み直し（MQL の付け直し）")) return;   // SF の全リードを読み直すので、業務時間中は始めない
    const owner = await sfActor(req).catch(() => "");
    //   force で昼に始めたものは最後まで回す。夜に押したものは、朝になったら段の切れ目で止まる
    runNightly(async () => owner || (await getOwner()), `手で読み直し（${me(req)}）`, { staleHours: 0, untilMorning: !nightForced(req) }).catch(() => {});
    res.json({ ok: true, started: true });
  }));
  // 試し（SF には書かない）。format=csv で全件の CSV、それ以外は件数と見本・要確認（業種の言葉ごと）
  //   試しは数万件の SF の索引を読むので重い。画面を開き直しただけ（cached=1）のときは、10分以内に作った試しを使う。
  //   fresh=1 は SF の索引ごと作り直す（ふだんは前に作った索引に、そのあと直されたものだけ読み足す）
  app.get("/api/mccall/sf-launch/plan", adminOnly(async (req, res) => {
    const owner = await sfActor(req);
    const fresh = req.query.fresh === "1";
    await planRestore().catch((e) => console.error("[mcmql] 残しておいた試しを読めませんでした", e.message));   // 再起動のあとは、DB に残した結果から
    await queueLoad();   // 再起動のあとでも、実行の許可（launch.on）と控えが正しく出るように
    const last = _planJob.last();
    //   いつ作った結果か（何分前か）・再起動の前に作って DB から戻したものか・作りかけで消えて作り直しを待っているか
    const age = (l) => (l ? { resultAt: new Date(l.t).toISOString(), resultAgeMin: Math.round((Date.now() - l.t) / 60e3), restored: !!l.restored } : {});
    //   bg=1（コネクタの道具）：待たずに返す。作っていなければ裏で始め、前回の結果があればそれと進み具合を返す（もう一度呼ぶと新しい結果）
    if (req.query.bg === "1") {
      let started = false, startError = "";
      //   SF の索引（リード・取引先 数十万件）を読むので、夜の窓の外では新しく作らず、前回の結果だけ返す（force=1 で今すぐ作る）
      const deny = _planJob.running() ? "" : nightRefuse(req, "SF 立ち上げの試し");
      if (deny) startError = deny;
      else if (!_planJob.running() && (fresh || !last || Date.now() - last.t >= PLAN_FRESH_MS)) {
        try {
          _planJob.start({ owner, fresh }, me(req)).catch((e) => console.error("[mcmql] SF 立ち上げの試しが止まりました", e.message));
          started = true;
          console.log(`[mcmql] SF 立ち上げの試しを裏で始めました（${fresh ? "索引から作り直し" : "ふだん"}）by ${me(req)}`);
        } catch (e) { startError = String(e.message).slice(0, 300); }   // メモリに余裕がないときは始めない（前回の結果だけ返す）
      }
      const job = _planJob.state();
      const base = { ok: true, dryRun: true, bg: true, started, startError, job, resume: planResumeState(), launch: { on: launchOn(), ...launchState(), paceMs: LAUNCH_PACE_MS, max: LAUNCH_MAX, def: LAUNCH_DEFAULT },
        server: { uptimeMin: Math.round(process.uptime() / 60), heapMB: Math.round(process.memoryUsage().heapUsed / 1048576), rssMB: Math.round(process.memoryUsage().rss / 1048576) } };
      if (!last) return res.json({ ...base, ready: false });
      const { rows, ...rest } = last.plan;
      return res.json({ ...base, ready: true, stale: job.running || Date.now() - last.t >= PLAN_FRESH_MS, ...rest, ...age(last) });
    }
    //   画面：前と同じく出来上がりを待つ。ただし作っている途中なら、それを待つ（2つ目は作らない）
    let plan = req.query.cached === "1" && last && Date.now() - last.t < PLAN_FRESH_MS ? last.plan : null;
    //   夜の窓の外：開き直しただけ（cached=1）なら、古くても前の試しを見せる（開くたびに SF を数十万件読まない）。作り直しは断る（画面は確かめてから force=1 で押し直せる）
    let nightNote = "";
    if (!plan && !_planJob.running() && nightRefuse(req, "SF 立ち上げの試し")) {
      if (req.query.cached === "1" && last) { plan = last.plan; nightNote = "業務時間中なので、前に作った試しを出しています（作り直すのは夜の窓の中か、「試しを作り直す」で確かめてから）"; }
      else if (nightDeny(req, res, "SF 立ち上げの試し")) return;
    }
    if (!plan) plan = await _planJob.start({ owner, fresh }, me(req));
    if (req.query.format === "csv") {
      //   再起動の前に作った試しは、全件の行をメモリに持っていない。DB に残した CSV を出す
      const csv = Array.isArray(plan.rows) ? planCsv(plan.rows) : await planStoreCsv().catch(() => "");
      if (!csv) return res.status(409).json({ error: "この試しの全件の CSV は残っていません（サーバーの再起動で消えました）。「試しを作り直す」を押してから、もう一度落としてください" });
      res.setHeader("content-type", "text/csv; charset=utf-8");
      res.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`MOCHICALL_SF立ち上げの試し_${plan.at.slice(0, 10)}.csv`)}`);
      return res.end(csv);
    }
    const { rows, ...rest } = plan;
    const cur = _planJob.last();
    res.json({ ok: true, dryRun: true, ...rest, ...age(cur && cur.plan === plan ? cur : null), resume: planResumeState(), ...(nightNote ? { nightNote } : {}), launch: { on: launchOn(), ...launchState(), paceMs: LAUNCH_PACE_MS, max: LAUNCH_MAX, def: LAUNCH_DEFAULT } });
  }));
  // 試しを途中で止める（作りかけは捨てる。前にできた試しはそのまま）
  app.post("/api/mccall/sf-launch/plan/stop", adminOnly(async (req, res) => {
    const ok = _planJob.stop(); if (ok) console.log(`[mcmql] SF 立ち上げの試しを止めます by ${me(req)}`);
    //   作りかけで消えて、作り直しを待っているもの（夜の窓が開くのを待っている）も取り消す
    const waiting = !!_resume; if (waiting) { _resume = null; await planMarkDel().catch(() => {}); console.log(`[mcmql] SF 立ち上げの試しの作り直しを取り消しました by ${me(req)}`); }
    res.json({ ok: true, stopping: ok, cancelledResume: waiting, job: _planJob.state() });
  }));
  // 要確認の業種を決める（言葉ごと＝同じ言葉のリードにまとめて効く／リードごと）。SF には書かない。業種が SF の選択肢に無いものは断る
  app.post("/api/mccall/sf-launch/fix", adminOnly(async (req, res) => {
    const items = Array.isArray((req.body || {}).items) ? req.body.items : [];
    await planRestore().catch(() => {});
    const lp = (_planJob.last() || {}).plan;
    const okSet = lp && lp.industries && lp.industries.length ? new Set(lp.industries) : null;
    const bad = items.filter((x) => x && x.industry && okSet && !okSet.has(String(x.industry)));
    if (bad.length) return res.status(400).json({ error: `SF の業種の選択肢に無い値があります：${bad.slice(0, 3).map((x) => x.industry).join("・")}。選び直してください` });
    const n = await saveFixes(items, me(req));
    _plan_reset();   // 決めた業種で試しを作り直す
    console.log(`[mcmql] SF 立ち上げの業種を決めました ${n}件 by ${me(req)}`);
    res.json({ ok: true, saved: n });
  }));
  // 結びつけるだけ（SF には書かない。MCCALL_SF_LAUNCH が無くても使える）。終わるまで待たずに返し、/api/mccall/sf-launch/status の link で様子を見る
  app.post("/api/mccall/sf-launch/link", adminOnly(async (req, res) => {
    if (linkState().running) return res.json({ ok: true, running: true });
    if (nightDeny(req, res, "SF との結びつけ")) return;   // SF の索引（数十万件）を読むので、業務時間中は始めない
    const owner = await sfActor(req);
    linkOnlyRun(owner, { by: `手で実行（${me(req)}）` }).catch((e) => console.error("[mcmql] SF との結びつけが止まりました", e.message));
    res.json({ ok: true, started: true });
  }));
  app.get("/api/mccall/sf-launch/status", adminOnly(async (req, res) => {
    await queueLoad();   // 再起動のあとでも、夜に始める控えが画面に出るように
    res.json({ ok: true, on: launchOn(), ...launchState(), link: linkState(), last: launchState().last || (await getSettings().catch(() => ({}))).mccallSfLaunchLast || null });
  }));
  app.post("/api/mccall/sf-launch/run", adminOnly(async (req, res) => {
    if (!launchOn()) return res.status(403).json({ error: launchEnvOff() ? "Railway の環境変数で MCCALL_SF_LAUNCH=0（止める）になっているので、実行しません"
      : "SF への立ち上げは、オーナーの承認後に有効にします（いまは試しだけです）。Railway の環境変数 MCCALL_SF_LAUNCH=1 を入れるか、管理者がコネクタの道具 mochicall_sf_launch_run で実行を許可してから、もう一度押してください" });
    if (String((req.body || {}).confirm || "") !== "SF に作る") return res.status(400).json({ error: "確認の言葉（SF に作る）が入っていません" });
    if (_launch.running) return res.json({ ok: true, running: true });
    if (nightDeny(req, res, "SF にリードを作る（実行）")) return;   // 索引の作り直しと SF への書き込みが続くので、業務時間中は始めない
    const owner = await sfActor(req);
    _plan_reset();
    //   夜の窓（21時〜朝7時）の中ならすぐ始める。昼に押されたら控えて、夜に始める
    //   force=1（確かめたうえで業務時間中に今すぐ）で通ってきたものは、控えずにそのまま始めて最後まで回す
    const r = await launchRequest(owner, { by: `手で実行（${me(req)}）`, max: (req.body || {}).max, ...(nightForced(req) ? { windowOpen: () => true } : {}) });
    res.json({ ok: true, ...r, window: launchState().window });
  }));
  // ---- コネクタの道具 mochicall_sf_launch_run から（2026-12-06 福井さん「あんたがやって」）----
  //   下見（SF にも DB にも書かない）：次に実行したら作る・結びつける件数（前回の試しから）・1回の件数・夜の窓・いまの実行の様子と前回の結果
  app.get("/api/mccall/sf-launch/run/preview", adminOnly(async (req, res) => {
    await queueLoad(); await planRestore().catch(() => {});
    const lp = _planJob.last();
    const c = (lp && lp.plan && lp.plan.count) || null;
    const last = launchState().last || (await getSettings().catch(() => ({}))).mccallSfLaunchLast || null;
    res.json({ ok: true, preview: true, env: process.env.MCCALL_SF_LAUNCH ?? "", on: launchOn(), envOff: launchEnvOff(), grant: launchGrant(),
      next: c ? { create: c.create || 0, link: c.link || 0, acct: c.acct || 0, dropFields: lp.plan.dropFields || [], fieldsChecked: lp.plan.fieldsChecked, planAt: new Date(lp.t).toISOString(), planAgeMin: Math.round((Date.now() - lp.t) / 60e3),
        note: "前回の試しの件数です。実行するときは、始める前に試しと同じ判定を作り直すので、少し変わることがあります" }
        : { create: null, link: null, note: "試しの結果がありません（実行のあとや業種を決めたあとは消えます）。mochicall_sf_launch_trial で作ってから見てください" },
      limit: { def: LAUNCH_DEFAULT, max: LAUNCH_MAX }, paceMs: LAUNCH_PACE_MS, window: launchState().window,
      running: _launch.running, stopping: _launch.running && _launch.stop, cur: summarizeRun(_launch.cur), queue: launchState().queue, link: { running: linkState().running },
      last: summarizeRun(last) });
  }));
  //   実行（confirm=true）：許可（だれが・いつ）を残してから、画面の「実行する」と同じ launchRequest を通す。
  //   夜の窓の中ならすぐ始め、外なら控えに入れて夜に始める（窓の外でも今すぐ回す force はコネクタからは受けない）
  app.post("/api/mccall/sf-launch/run/grant", adminOnly(async (req, res) => {
    if (!req.viaMcp) return res.status(403).json({ error: "これはコネクタの道具（mochicall_sf_launch_run）から呼ぶ API です。画面からは「実行する」を押してください" });
    if (launchEnvOff()) return res.status(403).json({ error: "Railway の環境変数で MCCALL_SF_LAUNCH=0（止める）になっているので、実行しません。動かすときは、オーナーがその設定を外してください" });
    if (_launch.running) return res.json({ ok: true, running: true, cur: summarizeRun(_launch.cur) });
    const lim = Math.max(1, Math.min(LAUNCH_MAX, parseInt((req.body || {}).limit, 10) || LAUNCH_DEFAULT));
    const by = `コネクタで実行（${me(req)}）`;
    const grant = await grantSave(by);
    console.log(`[mcmql] SF 立ち上げの実行を許可しました（${lim}件まで）by ${me(req)}`);
    const owner = await sfActor(req);
    _plan_reset();
    const r = await launchRequest(owner, { by, max: lim });
    res.json({ ok: true, ...r, limit: lim, grant, window: launchState().window });
  }));
  // 途中で止める（いま作っている1件が終わったところで止まる。作ったリードはそのまま）
  app.post("/api/mccall/sf-launch/stop", adminOnly(async (req, res) => {
    const ok = launchStop(); if (ok) console.log(`[mcmql] SF 立ち上げを止めます by ${me(req)}`);
    //   まだ始まっていない控え（夜に始める分）も取り消す
    const cancelled = await launchQueueCancel(); if (cancelled) console.log(`[mcmql] SF 立ち上げの控えを取り消しました by ${me(req)}`);
    res.json({ ok: true, stopping: ok, cancelled });
  }));
}
