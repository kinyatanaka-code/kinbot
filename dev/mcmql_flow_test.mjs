// MOCHICALL の「かける」に出す条件（MQL）・夜の読み直し・SF 立ち上げの試しを、本物のサーバーと手元のデータベース・偽の SF で通す試験（2026-11-23 福井さん）
//
// 何を確かめるか：
//   1. 夜の読み直しが、SF に結びついたリードを sf_lead_id で 200件ずつ読む（203件なら SF に2回）。SF で見つからないリードは「見つからない」と残す
//   2. 読んだ項目で印が付き、オプトアウト・退職・実績ゼロ帯のリード元・戻らない失注理由・商談中の会社は「かける」に出ない。状態「アーカイブ」は出す
//   3. 外れたリードは消えない（行はそのまま）。管理者の状態と「MQL 外の理由」の軸で理由ごとの数が見える
//   4. SF 立ち上げの試し：SF の Mochica リード・取引先と重複を確かめ、結びつける・取引先だけ・要確認・作る を分ける。
//      リード元（2026-12-02 オーナー決定）：BALES はリードごとのリード元を SF の選択肢に寄せ、寄せられない・空は「アウトバウンド」。CSV はリストのリード元、無ければ「アウトバウンド」。
//      BALES の業種のタグ「【0831】大分類(小分類)」は、SF の業種が選択肢に無い値も書ける項目なら SF に入っている全角の値、そうでなければ今の選択肢に寄せる。
//      試しの結果は DB に残り、サーバーが再起動しても読める（何分前の結果か・かかった時間つき）。作っている途中の再起動で消えた試しは、起動のあと自動で作り直す（2026-12-02）。
//      実行は夜の窓（21時〜朝7時）の中だけ進む：昼に押すと控えになり、窓が開くと始まり、窓が閉じると止まって残りを次の夜に続ける。
//      架電画面の「SF にリードを作る」と同じ決まり（業種は必須・コンバート済みのリードには結びつけない）（2026-11-27）。
//      試しでは SF に1件も書かない（作る API が呼ばれない）。本番の実行は MCCALL_SF_LAUNCH=1 でなければ断る
//   5. 手持ち300件・今日の100件（リスト管理の BALES の行から作る）にも MQL が効く。外れた行は消さず・担当も変えず、理由は /api/mccall/mql/out で見られる（2026-11-27）
//
// 本番に何も届かないように：
//   データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消す。
//   SF は server/mcsfsync.js が読む salesforce.js だけを、この試験の偽物に差し替える（ほかの機能は SF につながらないまま）。
//
// 使い方：
//   PGlite はデモ環境（dev/demo）の部品を借りる。初回だけ  cd dev/demo && npm install
//   node dev/mcmql_flow_test.mjs   （1分ほど）
process.env.MC_TODAY_N = "100";   // 今日の分を100件として確かめる（本番は200件）
process.env.MC_TODAY_CUT = "1";   // この試験は前の「切り出す」作り方（今日の分は100件）の決まりを確かめる。ふだんの作り方（切り出さない）は dev/mccalllist_test.mjs（2026-12-09）
import net from "node:net";
import os from "node:os";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8391, PG_PORT = 18391;

// ---------- 外への通信を断る ----------
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0)$/i;
const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let o = args[0]; if (Array.isArray(o)) o = o[0];
  let host = "localhost", pipe = false;
  if (o && typeof o === "object") { if (o.path) pipe = true; else host = String(o.host || "localhost"); }
  else if (typeof o === "string" && !/^\d+$/.test(o)) pipe = true;
  else if (typeof args[1] === "string") host = args[1];
  if (pipe || LOCAL.test(host.replace(/^\[|\]$/g, ""))) return origConnect.apply(this, args);
  process.nextTick(() => this.destroy(new Error(`試験のため外部（${host}）にはつなぎません`)));
  return this;
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  if (/(^|\.)(search\.yahoo\.co\.jp|duckduckgo\.com|bing\.com)$/.test(url.hostname)) return new Promise(() => {});
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};

// ---------- 偽の SF（mcsfsync.js が読む salesforce.js だけ差し替える） ----------
const FAKE = { calls: { lead: 0, leadIds: [], recordType: 0, busy: 0, idxLead: 0, idxAcct: 0, describe: 0, create: 0 }, leads: new Map(), mochicaLeads: [], accts: [], busy: [],
  industryRestricted: undefined, createOk: false, created: [], hidden: [] };   // hidden：代理アカウントから見えない項目（describe に出ない。2026-12-06 本番では Description）   // industryRestricted：SF の業種が「選択肢の値しか書けない」か（undefined＝describe に出ない）。createOk：作る API を通すか
globalThis.__mcFakeSf = {
  async sfQuery(owner, soql) {
    if (/FROM RecordType/.test(soql)) { FAKE.calls.recordType++; return { records: [{ Id: "012000000000MOC", Name: "Mochica（リード）" }, { Id: "012000000000MCX", Name: "Mochica旧（使わない）" }] }; }
    const m = /FROM Lead WHERE Id IN \(([^)]*)\)/.exec(soql);
    if (m) {
      const ids = m[1].split(",").map((s) => s.replace(/'/g, "").trim());
      FAKE.calls.lead++; FAKE.calls.leadIds.push(ids.length);
      return { records: ids.map((id) => FAKE.leads.get(id)).filter(Boolean) };
    }
    // 索引の作り直し（2026-12-01 から Id の順に 2000 件ずつ読む。server/mcsfjob.js readByIdPages）
    const pg = /Id > '(\w+)'/.exec(soql); const page = (recs) => ({ records: recs.filter((r) => !pg || r.Id > pg[1]).sort((a, b) => (a.Id < b.Id ? -1 : 1)) });
    if (/FROM Lead WHERE RecordType\.Name/.test(soql) && /ORDER BY Id LIMIT/.test(soql)) { if (!pg) FAKE.calls.idxLead++; return page(FAKE.mochicaLeads); }
    if (/FROM Account/.test(soql) && /ORDER BY Id LIMIT/.test(soql)) { if (!pg) FAKE.calls.idxAcct++; return page(FAKE.accts); }
    throw new Error(`偽の SF が知らない SOQL：${soql.slice(0, 120)}`);
  },
  async sfQueryAll(owner, soql) {
    if (/acount_status__c = 'ユーザー'/.test(soql)) return FAKE.busy.filter((r) => r.acount_status__c === "ユーザー");
    //   「商談進行中」は、商談の条件が付いていれば、進行中・受注の商談がある会社だけを返す（本番の SF と同じ）
    if (/acount_status__c = '商談進行中'/.test(soql)) { FAKE.calls.busy++; const open = /Id IN \(SELECT AccountId FROM Opportunity WHERE IsClosed = false OR IsWon = true\)/.test(soql);
      return FAKE.busy.filter((r) => r.acount_status__c === "商談進行中" && (!open || !r._lost)); }
    if (/FROM Lead WHERE RecordType\.Name/.test(soql)) { FAKE.calls.idxLead++; return FAKE.mochicaLeads; }
    if (/FROM Account/.test(soql)) { FAKE.calls.idxAcct++; return FAKE.accts; }
    throw new Error(`偽の SF が知らない SOQL：${soql.slice(0, 120)}`);
  },
  async describeObject(owner, so) { FAKE.calls.describe++; return { fields: [{ name: "LeadSource", picklistValues: ["アウトバウンド", "失注リサイクル", "HR-EXPO"].map((value) => ({ value, active: true })) },
    { name: "Industry", ...(FAKE.industryRestricted === undefined ? {} : { restrictedPicklist: FAKE.industryRestricted }), picklistValues: ["製造", "IT・通信"].map((value) => ({ value, active: true })) },
    //   本番と同じく Description は見えない（describe に出ない）。ほかの標準の項目は作れる。CreatedDate は見えるが作れない
    ...["RecordTypeId", "Company", "LastName", "Phone", "Email", "Website", "Title", "Street"].filter((n) => !(FAKE.hidden || []).includes(n)).map((name) => ({ name, createable: true })), { name: "CreatedDate", createable: false }] }; },
  async sfCreateRecord(owner, so, fields) { FAKE.calls.create++; if (!FAKE.createOk) throw new Error("試しなのに SF に作ろうとした");
    //   見えない項目を送ると、本番と同じく INVALID_FIELD で断る
    const bad = Object.keys(fields).find((k) => k === "Description" || (FAKE.hidden || []).includes(k) || k === "CreatedDate");
    if (bad) throw new Error(`SF create 400: No such column ${bad} on sobject of type Lead（INVALID_FIELD）`);
    const id = `00Q8${String(FAKE.created.length + 1).padStart(11, "0")}`; FAKE.created.push({ id, fields }); return { id }; },
};
const realSf = pathToFileURL(path.join(ROOT, "server", "salesforce.js")).href;
const fakeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mcmql-fake-")), "salesforce-fake.mjs");
fs.writeFileSync(fakeFile, `export * from ${JSON.stringify(realSf)};
export const sfQuery = (...a) => globalThis.__mcFakeSf.sfQuery(...a);
export const sfQueryAll = (...a) => globalThis.__mcFakeSf.sfQueryAll(...a);
export const describeObject = (...a) => globalThis.__mcFakeSf.describeObject(...a);
export const sfCreateRecord = (...a) => globalThis.__mcFakeSf.sfCreateRecord(...a);
`);
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  if (s === "./salesforce.js" && c.parentURL && c.parentURL.endsWith("/server/mcsfsync.js")) return { url: ${JSON.stringify(pathToFileURL(fakeFile).href)}, shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");   // 鍵を消す前に読む
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
const INTERN = { email: "mori@test.local", name: "森 康晴" };
const PASS = "test-pass-1";
process.env.MC_MUST_OFF ??= "1";   // 必須の証拠（server/mcmust.js。2026-12-11）は止めて、前からの決まりだけを確かめる。必須の条件は dev/mcmust_test.mjs・dev/mcmust_db_test.mjs で見る
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_NIGHT_OFF: "1",   // この試験は時刻に関係なく回す（重い処理を夜の窓だけにする決まりは dev/mcnight_test.mjs で確かめる）
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_MQL_NIGHTLY: "0",
});

// ---------- 手元のデータベース ----------
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch {
  console.error(`PGlite が見つかりません（${pgDir}）。先に  cd dev/demo && npm install  を実行するか、MCCALL_TEST_PGLITE で場所を教えてください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();

// ---------- 本物のサーバーを起動 ----------
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = console.log; console.log = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
const mq = await import(pathToFileURL(path.join(ROOT, "server", "mcsfsync.js")).href);   // サーバーと同じもの（偽の SF につながっている）
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

const jar = {};
async function call(who, method, url, body, raw = false) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); if (raw) return { status: r.status, text: t };
  let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${t.slice(0, 300)}`);
  return j;
}
let n = 0, failed = 0; const out = [];
async function t(name, fn) {
  try { await fn(); n++; out.push(`ok  ${name}`); }
  catch (e) { failed++; out.push(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (i, w) => String(i).padStart(w, "0");
const sfId = (i) => `00Q${pad(i, 12)}`;

// ---------- 準備 ----------
// 本番には Bales の取り込みの表があり、絞り込みの数え方がそれを読む（手元では Bales を取り込まないので、空の表だけ作る）
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_rows (seq BIGSERIAL, list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, raw JSONB, detail JSONB, detail_at TIMESTAMPTZ,
  dup_of TEXT, dup_note TEXT, dup_n INT, hot SMALLINT, hot_at TIMESTAMPTZ, hot_d JSONB, hot_v SMALLINT, ng BOOLEAN, sf JSONB, sf_at TIMESTAMPTZ, w_at TIMESTAMPTZ, w_err TEXT,
  assign_email TEXT, assign_name TEXT, PRIMARY KEY (list_key, row_key))`);
for (const u of [ADMIN, INTERN]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, I = INTERN.email;
// リスト A：SF から来たリード（203件。200件ずつ読むのを確かめる）
const LA = (await call(A, "POST", "/api/mccall/lists", { name: "試験 SF のリード", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${LA}/from-csv`, { rows: Array.from({ length: 203 }, (_, i) => ({ company: `株式会社 夜読${i}`, phone: `03-2${pad(i, 3)}-${pad(i + 1000, 4)}`, person: "担当" })) });
await call(A, "PUT", `/api/mccall/lists/${LA}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
// リスト B：CSV から入れた SF に無いリード（立ち上げの試し）
const LB = (await call(A, "POST", "/api/mccall/lists", { name: "試験 CSV のリード", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${LB}/from-csv`, { rows: [
  { company: "株式会社 結び先", phone: "06-1111-2222", person: "田中 一郎" },   // SF の Mochica リードと電話・会社名が同じ → 結びつける
  { company: "有限会社 取引先だけ", phone: "06-3333-4444", person: "担当" },   // 取引先だけに当たる → 作らない
  { company: "株式会社 電話だけ同じ", phone: "06-5555-6666", person: "担当" },  // 電話だけ SF のリードと同じ → 要確認
  { company: "株式会社 まったく新しい", phone: "06-7777-8888", person: "鈴木 花子", extra: { 住所: "大阪府大阪市北区1-1", 業種: "製造" } },   // SF に無い → 作る（リード元があれば）
  { company: "株式会社 業種なし", phone: "06-1212-3434", person: "担当" },   // SF に無いが業種が決まらない → 作らない（SF で必須）
  { company: "株式会社 コンバート先", phone: "06-9999-0000", person: "担当" },   // SF の同じ会社のリードはコンバート済み → 結びつけない
] });
await call(A, "PUT", `/api/mccall/lists/${LB}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
await sleep(1500);   // 取り込みのあとの印付け（afterImport）を待つ
const idsA = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [LA])).rows.map((r) => r.id);
const idsB = (await q(`SELECT id, company FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [LB])).rows;
// A のリードを SF のリードに結びつける。203件のうち1件（最後）は SF で見つからない（消された・統合された）
for (let i = 0; i < idsA.length; i++) await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [idsA[i], sfId(i)]);
const NOW = Date.now(); const ago = (d) => new Date(NOW - d * 864e5).toISOString().slice(0, 10);
for (let i = 0; i < idsA.length - 1; i++) FAKE.leads.set(sfId(i), { Id: sfId(i), IsConverted: false, Status: "未対応", LeadSource: "アウトバウンド", Phone: `03-2${pad(i, 3)}-${pad(i + 1000, 4)}` });
const special = {
  1: { Mochica_optout_check__c: true },                 // オプトアウト：2026-11-30 の8つの定義では外さない
  2: { Retire_check__c: true },                         // 退職：同じく外さない
  4: { LeadSource: "HR-EXPO" },                         // M6 実績ゼロ帯
  5: { Lostopp_reason1__c: "価格", LostOpp_lostdate__c: ago(200) },   // 失注理由：同じく外さない
  6: { relationacctID__c: "001000000000BSY" },          // M5 商談中の取引先
  3: { Status: "アーカイブ", relationacctID__c: "001000000000LST" },   // 失注したのに取引先が「商談進行中」のまま：出す（2026-12-24）
  7: { Lostopp_reason1__c: "タイミング・検討時期", LostOpp_lostdate__c: ago(40) },   // 出す・並びの点が上がる
};
for (const [i, o] of Object.entries(special)) Object.assign(FAKE.leads.get(sfId(+i)), o);
FAKE.busy = [{ Id: "001000000000BSYAAA", Name: "株式会社 商談中", acount_status__c: "商談進行中" },
  { Id: "001000000000LSTAAA", Name: "株式会社 失注済み", acount_status__c: "商談進行中", _lost: true },
  { Id: "001000000000USRAAA", Name: "株式会社 利用中", acount_status__c: "ユーザー" }];
FAKE.mochicaLeads = [
  { Id: "00Q900000000001", Company: "株式会社結び先", Phone: "0611112222", IsConverted: false, LastModifiedDate: "2026-11-01T00:00:00Z" },
  { Id: "00Q900000000002", Company: "株式会社 別の会社", Phone: "06-5555-6666", IsConverted: false, LastModifiedDate: "2026-11-01T00:00:00Z" },
  { Id: "00Q900000000003", Company: "株式会社コンバート先", Phone: "0699990000", IsConverted: true, ConvertedAccountId: "001900000000009", LastModifiedDate: "2026-11-01T00:00:00Z" },
];
FAKE.accts = [{ Id: "001900000000001", Name: "取引先だけ", Phone: "", LastModifiedDate: "2026-11-01T00:00:00Z" }];

// ---------- 夜の読み直し ----------
let night;
FAKE.calls.busy = 0;   // 取り込みのあと（afterImport）にも読むので、夜の分だけ数える
await t("夜の読み直し：SF に結びついた203件を200件ずつ（SF に2回）読み、見つからない1件は「見つからない」と残す", async () => {
  night = await mq.runNightly(async () => "fake-operator@test.local", "試験の夜の読み直し", { staleHours: 0 });
  assert.ok(!night.error && !night.sfxError, JSON.stringify(night));
  assert.deepEqual(FAKE.calls.leadIds, [200, 3], `SF に聞いた件数：${FAKE.calls.leadIds}`);
  assert.equal(night.sfx.read, 202); assert.equal(night.sfx.missing, 1); assert.equal(night.sfx.batches, 2);
  assert.equal(FAKE.calls.busy, 1, "商談中の取引先は1回だけ読む");
  const miss = (await q(`SELECT sfx FROM mc_call_leads WHERE id=$1`, [idsA[202]])).rows[0].sfx; assert.equal(miss._missing, true);
  const r = (await q(`SELECT count(*) FILTER (WHERE sfx IS NOT NULL) AS read, count(*) FILTER (WHERE mql IS NOT NULL) AS judged FROM mc_call_leads WHERE list_id=$1`, [LA])).rows[0];
  assert.equal(+r.read, 203); assert.equal(+r.judged, 203);
});
const mqlOfId = async (id) => (await q(`SELECT mql FROM mc_call_leads WHERE id=$1`, [id])).rows[0].mql;
await t("商談中の取引先：進行中・受注の商談がある会社と「ユーザー」だけ入る。失注した会社は入らない。片方が0件・途中で失敗なら前の名簿のまま（2026-12-24）", async () => {
  const names = async () => (await q(`SELECT name FROM mc_sf_accts ORDER BY name`)).rows.map((r) => r.name);
  const want = ["株式会社 利用中", "株式会社 商談中"].sort(), same = async (m) => assert.deepEqual((await names()).sort(), want, m);
  await same("読み直しのあと");
  const keep = FAKE.busy;
  try {
    for (const st of ["ユーザー", "商談進行中"]) { FAKE.busy = keep.filter((r) => r.acount_status__c !== st); assert.equal((await mq.refreshBusyAccts("x")).replaced, false); await same(`${st}が0件`); }
    FAKE.busy = null; await assert.rejects(() => mq.refreshBusyAccts("x")); await same("読み取りに失敗");
    //   重さ：現場は約1,200社。その10倍でも、読み終えてからの入れ替えが2秒以内
    FAKE.busy = Array.from({ length: 12000 }, (_, i) => ({ Id: `0019${String(i).padStart(11, "0")}AAA`, Name: `株式会社量の試し${i}`, acount_status__c: i % 5 ? "ユーザー" : "商談進行中" }));
    const t0 = Date.now(); assert.equal((await mq.refreshBusyAccts("x")).n, 12000); const ms = Date.now() - t0;
    out.push(`    （12,000社の入れ替え ${ms}ms）`); assert.ok(ms < 2000, `${ms}ms`);
  } finally { FAKE.busy = keep; await mq.refreshBusyAccts("x"); }
  await same("元に戻したあと");
});
await t("印：実績ゼロ帯のリード元・商談中の会社は外れる。オプトアウト・退職・失注理由・アーカイブ・時期の失注・SF で見つからないものは出す（2026-11-30 の8つの定義）", async () => {
  const want = { 0: [], 1: [], 2: [], 3: [], 4: ["source"], 5: [], 6: ["account"], 7: [], 202: [] };
  for (const [i, why] of Object.entries(want)) { const m = await mqlOfId(idsA[+i]); assert.deepEqual(m.why, why, `#${i}：${JSON.stringify(m)}`); assert.equal(m.ok, !why.length, `#${i}`); }
});
await t("「かける」：外れたリードは出ない・消えない。並びは時期の失注（点が高い）が先", async () => {
  // 203件だと「かける」の60件に入りきらないので、見たい9件以外は終わったことにする
  await q(`UPDATE mc_call_leads SET done=true WHERE list_id=$1 AND NOT (id = ANY($2))`, [LA, [0, 1, 2, 3, 4, 5, 6, 7, 202].map((i) => idsA[i])]);
  await q(`UPDATE mc_call_leads SET done=true WHERE list_id=$1`, [LB]);
  const j = await call(I, "GET", "/api/mccall/queue");
  const got = new Set(j.items.map((x) => x.id));
  for (const i of [0, 1, 2, 3, 5, 7, 202]) assert.ok(got.has(idsA[i]), `#${i} が「かける」に出ない`);
  for (const i of [4, 6]) assert.ok(!got.has(idsA[i]), `#${i} が「かける」に出ている`);
  assert.equal(j.items[0].id, idsA[7], `先頭は時期の失注（#7）のはず：${j.items.map((x) => x.id)}`);
  assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE list_id=$1`, [LA])).rows[0].count, 203, "行は消えていない");
});
await t("管理者：状態に外れた数と理由、「MQL 外の理由」の軸に理由ごとの数", async () => {
  const s = await call(A, "GET", "/api/mccall/mql/status");
  assert.equal(s.out, 2, JSON.stringify(s)); assert.equal(s.gate, true);
  assert.deepEqual(s.why.map((x) => x.k).sort(), ["account", "source"]);
  const g = await call(A, "POST", `/api/mccall/lists/${LA}/segments`, { filters: {} });
  const dim = g.dims && g.dims.mql; assert.ok(dim, `mql の軸が無い：${Object.keys(g.dims || {})}`);
  out.push(`    （「MQL 外の理由」の軸：${JSON.stringify(dim).slice(0, 300)}）`);
});

// ---------- SF 立ち上げの試し ----------
await q(`UPDATE mc_call_leads SET done=false WHERE list_id=$1`, [LB]);
let plan;
await t("試し：結びつける1・取引先だけ1・要確認1。リストにリード元が無い新しい会社は「アウトバウンド」で作る（2026-12-02 オーナー決定）。SF には書かない", async () => {
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1");
  const by = Object.fromEntries(plan.samples ? Object.entries(plan.samples).flatMap(([k, a]) => a.map((r) => [r.company, k])) : []);
  assert.equal(by["株式会社 結び先"], "link"); assert.equal(by["有限会社 取引先だけ"], "acct"); assert.equal(by["株式会社 電話だけ同じ"], "review");
  assert.equal(by["株式会社 まったく新しい"], "create"); assert.equal(by["株式会社 業種なし"], "need_industry"); assert.equal(by["株式会社 コンバート先"], "skip_conv");
  assert.ok(!plan.count.need_source, JSON.stringify(plan.count));
  const c0 = plan.samples.create[0]; assert.equal(c0.fields.LeadSource, "アウトバウンド"); assert.equal(c0.srcBy, "default_empty");
  //   リード元のまとめ：作る1件＋業種の要確認1件が、どちらも「空なのでアウトバウンド」
  assert.deepEqual([plan.source.total, plan.source.bales, plan.source.outbound, plan.source.outboundEmpty], [2, 0, 2, 2], JSON.stringify(plan.source));
  assert.equal(plan.sf.industryRestricted, null); assert.deepEqual(plan.sourceValues, ["アウトバウンド", "失注リサイクル", "HR-EXPO"]);
  assert.equal(plan.dryRun, true); assert.equal(FAKE.calls.create, 0);
  // A のリードは SF に結びついているので対象にならない
  assert.equal(plan.targets, 6, JSON.stringify(plan.count));
});
await t("リストに SF のリード元を付けると、それで作る（書き方の違いは SF にそろえる）。作る中身はレコードタイプ Mochica・会社名・電話・姓名・リード元", async () => {
  //   リストに付けた元が SF の選択肢に無いときは、作らずに知らせる（人が付けた値なので直してもらう）
  await call(A, "PATCH", `/api/mccall/lists/${LB}`, { leadSource: "社内の呼び名" });
  await sleep(500);
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan");
  assert.equal(plan.count.bad_source, 2, JSON.stringify(plan.count)); assert.match(plan.samples.bad_source[0].why, /リストに付けたリード元「社内の呼び名」/);
  await call(A, "PATCH", `/api/mccall/lists/${LB}`, { leadSource: "ｈｒ　ｅｘｐｏ" });
  await sleep(500);
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan");
  assert.deepEqual([plan.samples.create[0].fields.LeadSource, plan.samples.create[0].srcBy], ["HR-EXPO", "list"]);
  await call(A, "PATCH", `/api/mccall/lists/${LB}`, { leadSource: "アウトバウンド" });
  await sleep(500);
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan");
  const c = (plan.samples.create || [])[0]; assert.ok(c, JSON.stringify(plan.count));
  assert.equal(c.company, "株式会社 まったく新しい");
  const f = c.fields; assert.equal(f.RecordTypeId, "012000000000MOC"); assert.equal(f.Company, "株式会社 まったく新しい"); assert.equal(f.LeadSource, "アウトバウンド");
  assert.equal(f.LastName, "鈴木 花子"); assert.equal(f.Industry, "製造"); assert.ok(f.Phone);
  const ni = (plan.samples.need_industry || []).map((r) => r.company); assert.deepEqual(ni, ["株式会社 業種なし"], JSON.stringify(plan.count));
  assert.equal(FAKE.calls.create, 0, "試しなのに作る API が呼ばれた");
  out.push(`    （試しの件数：${JSON.stringify(plan.count)}・作る中身の見本：${JSON.stringify(f)}）`);
});
await t("試しの CSV が落とせる（全件・判定・理由・SF の当たり）", async () => {
  const r = await call(A, "GET", "/api/mccall/sf-launch/plan?format=csv", null, true);
  assert.equal(r.status, 200); const lines = r.text.replace(/^﻿/, "").trim().split(/\r?\n/);
  assert.equal(lines.length, 7, r.text.slice(0, 400)); out.push(`    （CSV の見本：\n      ${lines.join("\n      ")}）`);
});
await t("本番の実行は MCCALL_SF_LAUNCH=1 でなければ断る（SF に書かない）", async () => {
  const r = await call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る" }, true);
  assert.equal(r.status, 403); assert.equal(FAKE.calls.create, 0);
});
await t("SF とつなぐだけ（2026-12-01）：MCCALL_SF_LAUNCH が無くても動き、リード・取引先・コンバート先の取引先につなぐ。名前の違う要確認はつながない。SF には書かない", async () => {
  await call(A, "POST", "/api/mccall/sf-launch/link", {});
  let s; for (let i = 0; i < 60; i++) { s = await call(A, "GET", "/api/mccall/sf-launch/status"); if (s.link && !s.link.running && s.link.last) break; await sleep(300); }
  const L = s.link.last; assert.ok(!L.error, L.error);
  const row = async (co) => (await q(`SELECT sf_lead_id, sf_acct_id FROM mc_call_leads WHERE company=$1 AND list_id=$2`, [co, LB])).rows[0];
  assert.equal((await row("株式会社 結び先")).sf_lead_id, "00Q900000000001");
  assert.equal((await row("有限会社 取引先だけ")).sf_acct_id, "001900000000001");
  assert.equal((await row("株式会社 コンバート先")).sf_acct_id, "001900000000009");
  const rv = await row("株式会社 電話だけ同じ"); assert.ok(!rv.sf_lead_id && !rv.sf_acct_id, JSON.stringify(rv));
  assert.equal(L.lead, 1); assert.equal(L.acct, 1); assert.equal(L.conv, 1); assert.equal(L.reviewSkip, 1);
  assert.equal(FAKE.calls.create, 0, "つなぐだけなのに作る API が呼ばれた");
  const again = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1");
  assert.ok(!again.count.link && !again.count.acct && !again.count.skip_conv, JSON.stringify(again.count));
});
await t("MQL を止める（MCCALL_MQL_GATE=0）と、外れたリードも「かける」に出る", async () => {
  process.env.MCCALL_MQL_GATE = "0";
  try {
    await q(`UPDATE mc_call_leads SET done=true WHERE list_id=$1`, [LB]);
    const j = await call(I, "GET", "/api/mccall/queue"); const got = new Set(j.items.map((x) => x.id));
    for (const i of [1, 2, 4, 5, 6]) assert.ok(got.has(idsA[i]), `#${i} が出ない`);
  } finally { delete process.env.MCCALL_MQL_GATE; }
});

// ---------- 手持ち300件・今日の100件（リスト管理の BALES の行から作る）にも MQL を効かせる（2026-11-27） ----------
const dbm = await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href);   // サーバーと同じもの
await dbm.mcBalesMainKey();   // リスト管理の表を作っておく
const TL = "tl-mql", ME = INTERN.name;
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at) VALUES ($1, '試験 主のリスト', 'bales', 'done', now())`, [TL]);
const runAt = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [TL])).rows[0].run_at;
const brow = (k, d, { mine = true, sf = null } = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, assign_name, sf) VALUES ($1,$2,$3,$4,$5,$6)`,
  [TL, k, JSON.stringify({ companyName: `株式会社 ${k}`, lastLeadStageName: "新規", operatorName: mine ? ME : "", ...d }), runAt, mine ? ME : null, sf ? JSON.stringify(sf) : null]);
await brow("r1", { companyTel1: "03-1000-0001", "leadSources.0.name": "アウトバウンド" });   // 出す
await brow("r2", { companyTel1: "0120-111-222" });                                          // フリーダイヤルしか無い
await brow("r3", { companyTel1: "03-1000-0003", "leadSources.0.name": "HR-EXPO" });          // 実績ゼロ帯のリード元
await brow("r4", { companyTel1: "03-1000-0004" }, { sf: { lead: { "アプローチ禁止の種類": "電話NG" } } });   // 行に付いた SF の値でアプローチ禁止
await brow("r5", { companyTel1: "03-1000-0005" });   // MOCHICALL の印（商談中の会社）で外れる
await brow("r6", { companyTel1: "0120-111-666" });   // その場の判定なら外れるが、MOCHICALL の印（受付で直通を聞いた）は出す → 印を先に使う
await brow("u1", { companyTel1: "03-1000-0011" }, { mine: false });   // 未割り振り：補充で配られる
await brow("u2", {}, { mine: false });                                // 未割り振り：番号が無いので配らない
await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, mql) VALUES ($1,'bales',$2,'株式会社 r5','03-1000-0005',$3), ($1,'bales',$4,'株式会社 r6','0120-111-666',$5)`,
  [LA, `${TL}|r5`, JSON.stringify({ v: 2, ok: false, why: ["account"], until: null }), `${TL}|r6`, JSON.stringify({ v: 1, ok: true, why: [], until: null })]);
await t("今日の100件：MQL で外れる行は手持ちにも今日の分にも入らず、補充の候補からも外す。外した行は消さず担当もそのまま。理由ごとの数を残す", async () => {
  const td = await dbm.mcBalesToday(TL, { col: "operatorName", val: ME, rebuild: true });
  const keys = new Set(td.keys);
  for (const k of ["r1", "r6", "u1"]) assert.ok(keys.has(k), `${k} が今日の分に無い：${[...keys]}`);
  for (const k of ["r2", "r3", "r4", "r5", "u2"]) assert.ok(!keys.has(k), `${k} が今日の分に入っている`);
  assert.deepEqual(td.mql, { hold_out: 4, why: { phone_free: 1, source: 1, ban: 1, account: 1 }, refill_out: 1 }, JSON.stringify(td.mql));
  assert.equal(td.hold, 3, `手持ち：${td.hold}`);
  const r = (await q(`SELECT row_key, assign_name FROM mochica_bales_rows WHERE list_key=$1 ORDER BY row_key`, [TL])).rows;
  assert.equal(r.length, 8, "行は消えていない");
  const an = Object.fromEntries(r.map((x) => [x.row_key, x.assign_name]));
  assert.equal(an.r2, ME, "外した行の担当は変えない"); assert.equal(an.u1, ME, "補充で配った"); assert.equal(an.u2, null, "外れる行は配らない");
  out.push(`    （今日の分：${[...keys].join("・")}・MQL で外した数：${JSON.stringify(td.mql)}）`);
});
await t("MQL 外の理由の API：BALES のリスト（行ごとの理由）と MOCHICALL のリスト（印）。管理者だけ", async () => {
  const b = await call(A, "GET", `/api/mccall/mql/out?bales=${TL}`);
  assert.equal(b.scope, "bales"); assert.equal(b.total, 8); assert.equal(b.out, 5, JSON.stringify(b));
  assert.deepEqual(b.rows.map((x) => x.row_key).sort(), ["r2", "r3", "r4", "r5", "u2"]);
  const r5 = b.rows.find((x) => x.row_key === "r5"); assert.equal(r5.by, "MOCHICALL"); assert.deepEqual(r5.labels, ["商談中・利用中の会社（SF の取引先）"]);
  assert.equal(b.rows.find((x) => x.row_key === "r4").by, "BALES");
  // 担当で絞る：u2 は配っていないので、本人の分は r2〜r5 の4件
  const me = await call(A, "GET", `/api/mccall/mql/out?bales=${TL}&name=${encodeURIComponent(ME)}`);
  assert.equal(me.out, 4, JSON.stringify(me.rows));
  const m = await call(A, "GET", `/api/mccall/mql/out?list=${LA}&limit=3`);
  assert.equal(m.scope, "mochicall"); assert.equal(m.out, 3, JSON.stringify(m)); assert.equal(m.rows.length, 3);
  assert.deepEqual(m.why.map((x) => x.k).sort(), ["account", "source"]);
  assert.equal(m.why.find((x) => x.k === "account").n, 2);
  const rj = await call(I, "GET", `/api/mccall/mql/out?list=${LA}`, null, true); assert.equal(rj.status, 403, "管理者だけ");
  out.push(`    （BALES のリストの理由：${JSON.stringify(b.why)}）`);
});
await t("MQL を止める（MCCALL_MQL_GATE=0）と、今日の分にも外れる行が入る", async () => {
  process.env.MCCALL_MQL_GATE = "0";
  try {
    const td = await dbm.mcBalesToday(TL, { col: "operatorName", val: ME, rebuild: true });
    for (const k of ["r2", "r3", "r4", "r5"]) assert.ok(td.keys.includes(k), `${k} が入らない：${td.keys}`);
    assert.equal(td.mql, null);
  } finally { delete process.env.MCCALL_MQL_GATE; }
});

// ---------- BALES のリードごとのリード元・業種のタグ（2026-12-02 オーナー決定・Item 12） ----------
const LC = (await call(A, "POST", "/api/mccall/lists", { name: "試験 BALES のリード", members: [] })).id;
const SK = "tl-src";
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, lead_source) VALUES ($1, '試験 リード元つきの取り込み', 'bales', 'done', now(), '失注')`, [SK]);
const bl = async (k, tel, d, key = TL) => {
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3,now())`, [key, k, JSON.stringify({ companyName: `株式会社 ${k}`, companyTel1: tel, ...d })]);
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'bales',$2,$3,$4)`, [LC, `${key}|${k}`, `株式会社 ${k}`, tel]);
};
await bl("元が同じ", "052-100-0001", { "leadSources.0.name": "ＨＲ－ＥＸＰＯ", businessCategory: "【0831】メーカー(食品)" });            // 書き方をそろえて HR-EXPO
await bl("元が寄らない", "052-100-0002", { "leadSources.0.name": "どこにも無い展示会", businessCategory: "ソフトウェア開発" });      // 寄せられない → アウトバウンド
await bl("元が空", "052-100-0003", { businessCategory: "【0831】メーカー(食品)" });                                              // 空 → アウトバウンド
await bl("元が2つ", "052-100-0004", { "leadSources.0.name": "謎の元", "leadSources.1.name": "過去失注", businessCategory: "製造" });   // 2つ目の別名 → 失注リサイクル
await bl("取り込みの元", "052-100-0005", { businessCategory: "製造" }, SK);                                                       // 行に無い → 取り込みに付けた元「失注」→ 失注リサイクル
const csvRows = async () => {
  const r = await call(A, "GET", "/api/mccall/sf-launch/plan?format=csv", null, true);
  const lines = r.text.replace(/^﻿/, "").trim().split(/\r?\n/).map((l) => l.split(","));
  const h = lines[0]; return Object.fromEntries(lines.slice(1).map((a) => [a[h.indexOf("会社名")], Object.fromEntries(h.map((k, i) => [k, a[i]]))]));
};
await t("BALES：リードごとのリード元を SF の選択肢に寄せて作る。寄せられない・空は「アウトバウンド」。リストにリード元が無くても作れる", async () => {
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1");
  assert.ok(!plan.count.need_source && !plan.count.bad_source, JSON.stringify(plan.count));
  const c = await csvRows();
  const got = (k) => [c[`株式会社 ${k}`]["判定"], c[`株式会社 ${k}`]["作る：リード元"], c[`株式会社 ${k}`]["リード元の決め方"]];
  assert.deepEqual(got("元が同じ"), ["SF にリードを作る", "HR-EXPO", "BALES のリードのリード元から"]);
  assert.deepEqual(got("元が寄らない"), ["SF にリードを作る", "アウトバウンド", "アウトバウンド（リード元が SF の選択肢に寄せられない）"]);
  assert.deepEqual(got("元が空"), ["SF にリードを作る", "アウトバウンド", "アウトバウンド（リード元が空）"]);
  assert.deepEqual(got("元が2つ"), ["SF にリードを作る", "失注リサイクル", "BALES のリードのリード元から"]);
  assert.deepEqual(got("取り込みの元"), ["SF にリードを作る", "失注リサイクル", "BALES の取り込みに付けたリード元から"]);
  assert.equal(c["株式会社 元が寄らない"]["元のリード元の言葉"], "どこにも無い展示会");
  //   まとめ：BALES から決めた 3件（リードごと 2・取り込み 1）。寄せられなかった言葉が多い順に出る
  const S = plan.source;
  assert.equal(S.bales, 3, JSON.stringify(S.by)); assert.equal(S.by.bales, 2); assert.equal(S.by.bales_list, 1); assert.equal(S.outboundUnmapped, 1);
  assert.deepEqual(S.unmapped, [{ word: "どこにも無い展示会", n: 1 }]);
  assert.ok(S.samples.bales.some((x) => x.company === "株式会社 元が同じ" && x.source === "HR-EXPO"), JSON.stringify(S.samples.bales));   // 全角の「ＨＲ－ＥＸＰＯ」も SF の書き方に
  assert.ok(S.samples.bales.some((x) => x.raw === "過去失注" && x.source === "失注リサイクル" && x.how === "別名"), JSON.stringify(S.samples.bales));
  assert.equal(S.total, S.bales + S.list + S.outbound);
  assert.equal(FAKE.calls.create, 0, "試しなのに作る API が呼ばれた");
  out.push(`    （リード元のまとめ：${JSON.stringify({ total: S.total, bales: S.bales, list: S.list, outbound: S.outbound, by: S.by, unmapped: S.unmapped })}）`);
});
await t("BALES の業種のタグ：SF の業種が選択肢の値しか書けない（分からない）ときは今の選択肢に寄せ、選択肢に無い値も書けるときは SF に入っている全角の値をそのまま", async () => {
  let c = await csvRows();
  assert.equal(c["株式会社 元が同じ"]["作る：業種"], "製造"); assert.equal(c["株式会社 元が寄らない"]["作る：業種"], "IT・通信");
  FAKE.industryRestricted = false;
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); c = await csvRows();
  assert.equal(plan.sf.industryRestricted, false);
  assert.equal(c["株式会社 元が同じ"]["作る：業種"], "【0831】メーカー（食品）"); assert.equal(c["株式会社 元が空"]["作る：業種"], "【0831】メーカー（食品）");
  assert.equal(plan.indBy["SF に入っている【0831】の値をそのまま"], 2, JSON.stringify(plan.indBy));
  assert.ok((plan.indSamples["SF に入っている【0831】の値をそのまま"] || []).length === 2);
  //   2026-12-05 オーナー決定：選択肢に無い値も書ける SF では、表にある言葉は SF に多い【0831】の値へ寄せ、表に無い言葉はそのまま書き、空は作らない
  assert.equal(c["株式会社 元が寄らない"]["作る：業種"], "【0831】ソフトウエア・通信（ソフトウエア・情報処理・ネット関連）"); assert.match(c["株式会社 元が寄らない"]["業種の決め方"], /^対応表/);
  const setCat = (k, v) => q(`UPDATE mochica_bales_rows SET data = jsonb_set(data, '{businessCategory}', to_jsonb($2::text)) WHERE row_key=$1`, [k, v]);
  await setCat("元が2つ", "医療，福祉"); await setCat("取り込みの元", "　");
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); c = await csvRows();
  assert.deepEqual([c["株式会社 元が2つ"]["判定"], c["株式会社 元が2つ"]["作る：業種"], c["株式会社 元が2つ"]["業種の決め方"]], ["SF にリードを作る", "医療，福祉", "そのまま書いた（対応表に無い言葉）"]);
  assert.deepEqual([c["株式会社 取り込みの元"]["判定"], c["株式会社 取り込みの元"]["作る：業種"], c["株式会社 取り込みの元"]["業種の決め方"]], [plan.labels.need_industry, "", "空なので作らない"]);
  assert.match(c["株式会社 取り込みの元"]["理由"], /業種が空なので作らない/);
  const H = plan.indHow;
  assert.deepEqual([H.asis, H.empty, H.undecided, H.total], [1, plan.count.need_industry, 0, plan.count.create + plan.count.need_industry], JSON.stringify(H));
  assert.equal(H.mapped, plan.count.create - 1); assert.ok(H.empty >= 1 && H.mapped >= 3, JSON.stringify(H));
  assert.deepEqual(H.samples.asis, [{ word: "医療，福祉", value: "医療，福祉", n: 1 }]);
  assert.ok(H.samples.mapped.some((x) => x.word === "【0831】メーカー(食品)" && x.value === "【0831】メーカー（食品）" && x.n === 2), JSON.stringify(H.samples.mapped));
  assert.ok(H.samples.mapped.some((x) => x.word === "ソフトウェア開発" && /ネット関連）$/.test(x.value)), JSON.stringify(H.samples.mapped));
  assert.equal(plan.indBy["そのまま書いた"], 1, JSON.stringify(plan.indBy)); assert.equal(plan.indBy["対応表で寄せた"], 1);
  assert.equal(FAKE.calls.create, 0, "試しなのに作る API が呼ばれた");
  out.push(`    （業種の決め方の分け：${JSON.stringify({ mapped: H.mapped, asis: H.asis, empty: H.empty, samples: H.samples })}）`);
  await setCat("元が2つ", "製造"); await setCat("取り込みの元", "製造");
  FAKE.industryRestricted = true;
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); c = await csvRows();
  assert.equal(plan.sf.industryRestricted, true); assert.equal(c["株式会社 元が同じ"]["作る：業種"], "製造");
  out.push(`    （業種の決め方：${JSON.stringify(plan.indBy)}）`);
});
// ---------- テスト・練習・確認用のリードと見出しの行は SF に作らない（2026-12-05） ----------
await t("試し：会社名が「会社名」（見出しの行）・ロープレ・確認用のリードは「作らない（テスト・練習・見出しの行）」に分かれ、件数と見本が出る。「テスト」だけの会社は作る", async () => {
  const before = (await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1")).count;
  const names = ["会社名", "ロープレインターン練習", "【確認用】ロープレ山田用", "【確認用】ロープレ山田用", "テスト技研株式会社"];
  const ids = [];
  for (const [i, c] of names.entries()) ids.push((await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'csv',$2,$3,$4) RETURNING id`, [LC, `junk-${i}`, c, `052-900-00${10 + i}`])).rows[0].id);
  try {
    plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); const c = await csvRows();
    assert.equal(plan.count.skip_test, 4, JSON.stringify(plan.count)); assert.equal(plan.labels.skip_test, "作らない（テスト・練習・見出しの行）");
    //   「テスト」だけの会社は外さない（ほかのリードと同じに、作る か 業種が空で作らない のどちらかに入る）。足した5件のうち外すのは4件だけ
    assert.equal((plan.count.create || 0) + (plan.count.need_industry || 0), (before.create || 0) + (before.need_industry || 0) + 1, JSON.stringify([before, plan.count]));
    assert.deepEqual([c["会社名"]["判定"], c["会社名"]["理由"], c["会社名"]["作る：会社名"]], ["作らない（テスト・練習・見出しの行）", "会社名が「会社名」（取り込んだ表の見出しの行）", ""]);
    assert.match(c["ロープレインターン練習"]["理由"], /会社名に「ロープレ」がある/); assert.notEqual(c["テスト技研株式会社"]["判定"], "作らない（テスト・練習・見出しの行）");
    const T = plan.testRows;
    assert.deepEqual([T.n, T.kinds, T.top], [4, 3, 20], JSON.stringify(T));
    assert.deepEqual(T.samples[0], { company: "【確認用】ロープレ山田用", why: "会社名に「ロープレ」がある（テスト・練習・確認用のリード）", list: "試験 BALES のリード", n: 2 });
    assert.ok(T.samples.some((x) => x.company === "会社名" && /見出しの行/.test(x.why) && x.n === 1));
    //   まとめ（業種・リード元）には数えない。SF には書かない
    assert.equal(plan.indHow.total, plan.count.create + plan.count.need_industry); assert.equal(FAKE.calls.create, 0, "試しなのに作る API が呼ばれた");
    out.push(`    （テスト・練習・見出しの行：${JSON.stringify(T)}）`);
    //   実行でも作らない：実行は試しの「作る」だけを作る。外した行は「作らなかった」の数に入る
    process.env.MCCALL_SF_LAUNCH = "1"; FAKE.createOk = true; const n0 = FAKE.created.length;
    try {
      const st = await mq.launchRun("fake-operator@test.local", { by: "試験", leadIds: ids.slice(0, 4), max: 10, paceMs: 0, windowOpen: () => true });
      assert.equal(st.created, 0, JSON.stringify(st)); assert.equal(st.skipped.skip_test, 4, JSON.stringify(st.skipped)); assert.equal(FAKE.created.length, n0, "テスト・練習・見出しの行を SF に作った");
    } finally { delete process.env.MCCALL_SF_LAUNCH; FAKE.createOk = false; }
    assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE id = ANY($1::int[]) AND sf_lead_id IS NOT NULL`, [ids])).rows[0].count, 0);
  } finally { await q(`DELETE FROM mc_call_leads WHERE id = ANY($1::int[])`, [ids]); }   // 試験で足した行だけ片づける（あとの試験の件数を変えないため）
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); assert.ok(!plan.count.skip_test, JSON.stringify(plan.count));
});
// ---------- 実行は夜の窓の中だけ（2026-12-02）。時計に頼らないよう、窓の開け閉めを渡して確かめる ----------
await t("実行：昼に押すと控えになり SF には書かない。夜の窓が開くと始まり、窓が閉じると止まって残りを次の夜に続ける。押した件数を超えて作らない", async () => {
  process.env.MCCALL_SF_LAUNCH = "1"; FAKE.createOk = true;
  try {
    const owner = "fake-operator@test.local";
    const nCreate = plan.count.create; assert.ok(nCreate >= 5, JSON.stringify(plan.count));
    const r = await mq.launchRequest(owner, { by: "試験", max: 3, windowOpen: () => false });
    assert.equal(r.queued, true); assert.equal(r.queue.max, 3); assert.equal(FAKE.calls.create, 0, "昼なのに作った");
    const s1 = await call(A, "GET", "/api/mccall/sf-launch/status"); assert.equal(s1.queue.max, 3); assert.equal(s1.running, false); assert.ok(s1.window && s1.window.label);
    assert.equal(await mq.launchQueueTick(async () => owner, { windowOpen: () => false }), false, "窓が閉じているのに始めた");
    await assert.rejects(mq.launchRun(owner, { windowOpen: () => false }), /夜 21時〜朝 7時/);
    //   窓が開く → 始まる。2件作ったところで窓が閉じる（見回り1・始め1・作る前の確認2回のあと閉じる）
    let left = 4; const win = () => left-- > 0;
    const k = await mq.launchQueueTick(async () => owner, { windowOpen: win, paceMs: 0 }); assert.ok(k && k.run);
    const st = await k.run;
    //   実行でも、作ったリードを業種の決め方（寄せた・そのまま書いた）ごとに数え、空で作らなかった件数を出す（試しと同じ分け）
    assert.ok(st.ind && st.ind.mapped + st.ind.asis === 2 && st.ind.empty === (plan.indHow.empty || 0), JSON.stringify(st.ind));
    assert.equal(st.created, 2, JSON.stringify(st)); assert.equal(st.stopped, true); assert.equal(st.windowClosed, true); assert.equal(st.queuedLeft, 1); assert.match(st.stopWhy, /窓が閉じた/);
    assert.equal(FAKE.calls.create, 2);
    assert.equal((await call(A, "GET", "/api/mccall/sf-launch/status")).queue.max, 1, "残りの1件が控えに残る");
    //   次の夜：残りの1件だけ作って、控えは消える
    const k2 = await mq.launchQueueTick(async () => owner, { windowOpen: () => true, paceMs: 0 }); const st2 = await k2.run;
    assert.equal(st2.created, 1, JSON.stringify(st2)); assert.equal(FAKE.calls.create, 3, "押した3件を超えて作った");
    assert.equal((await call(A, "GET", "/api/mccall/sf-launch/status")).queue, null);
    assert.equal(await mq.launchQueueTick(async () => owner, { windowOpen: () => true }), false, "控えが無いのに始めた");
    //   作った中身：レコードタイプ・リード元（アウトバウンド か BALES から寄せた元）。作ったリードは MOCHICALL のリードに結びつく
    for (const x of FAKE.created) { assert.equal(x.fields.RecordTypeId, "012000000000MOC"); assert.ok(["アウトバウンド", "HR-EXPO", "失注リサイクル"].includes(x.fields.LeadSource), x.fields.LeadSource); assert.ok(x.fields.Industry); }
    assert.equal(+(await q(`SELECT count(*) FROM mc_call_leads WHERE sf_lead_id LIKE '00Q8%'`)).rows[0].count, 3);
    //   控えは取り消せる（まだ始まっていないもの）
    await mq.launchRequest(owner, { by: "試験", max: 5, windowOpen: () => false });
    const sp = await call(A, "POST", "/api/mccall/sf-launch/stop", {}); assert.equal(sp.cancelled, true);
    assert.equal((await call(A, "GET", "/api/mccall/sf-launch/status")).queue, null);
    assert.equal(FAKE.calls.create, 3);
    out.push(`    （作った中身の見本：${JSON.stringify(FAKE.created[0].fields)}）`);
  } finally { delete process.env.MCCALL_SF_LAUNCH; FAKE.createOk = false; }
});

// ---------- 試しの結果を DB に残す・再起動のあと作り直す（2026-12-02 福井さん） ----------
//   12/2 の夜、作っている途中のデプロイ（再起動）で試しが3回消えた。メモリの中の試しを忘れさせて（_planForgetForTest）、再起動と同じ状態を作って確かめる
const NIGHT = await import(pathToFileURL(path.join(ROOT, "server", "mcnight.js")).href);   // サーバーと同じもの（時刻を差し替える）
const getOwnerT = async () => "fake-operator@test.local";
const storeRows = async () => Object.fromEntries((await q(`SELECT k, at, body, csv_gz IS NOT NULL AS csv FROM mc_sf_plan_store`)).rows.map((r) => [r.k, r]));
await t("できた試しは DB に残り、再起動のあとも読める（件数・見本・CSV・何分前の結果か・段階ごとにかかった時間）。SF は読み直さない", async () => {
  const p1 = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); await mq.planStoreIdle();
  assert.equal(p1.restored, false); assert.equal(p1.resultAgeMin, 0);
  assert.ok(p1.timing && p1.timing.totalSec >= 0, JSON.stringify(p1.timing));
  const names = p1.timing.phases.map((x) => x.phase.replace(/（.*$/, ""));
  for (const w of ["SF のレコードタイプと選択肢を読んでいます", "SF の Mochica リードを読んでいます", "SF の取引先を読んでいます", "SF の索引を作っています", "MOCHICALL のリードを読んでいます", "1件ずつ判定しています", "件数と見本をまとめています"])
    assert.ok(names.includes(w), `段階「${w}」が無い：${names.join("／")}`);
  const csv1 = (await call(A, "GET", "/api/mccall/sf-launch/plan?cached=1&format=csv", null, true)).text;
  let st = await storeRows(); assert.ok(st.last && st.last.csv, "結果が DB に無い"); assert.ok(!st.building, "できたのに作りかけの印が残っている");
  assert.equal(st.last.body.targets, p1.targets); assert.ok(!("rows" in st.last.body), "全件の行はまとめに入れない（CSV で持つ）");
  // ---- 再起動（メモリの中の試しと索引が消える） ----
  mq._planForgetForTest();
  const idx0 = FAKE.calls.idxLead;
  const p2 = await call(A, "GET", "/api/mccall/sf-launch/plan?cached=1");
  assert.equal(p2.restored, true, "DB から戻した結果のはず"); assert.equal(typeof p2.resultAgeMin, "number"); assert.equal(p2.resultAt, new Date(st.last.at).toISOString());
  assert.deepEqual(p2.count, p1.count); assert.equal(p2.targets, p1.targets); assert.deepEqual(p2.source.by, p1.source.by); assert.deepEqual(p2.timing, p1.timing);
  assert.deepEqual((p2.samples.create || []).map((r) => r.company), (p1.samples.create || []).map((r) => r.company));
  const csv2 = await call(A, "GET", "/api/mccall/sf-launch/plan?cached=1&format=csv", null, true);
  assert.equal(csv2.status, 200); assert.equal(csv2.text, csv1, "再起動のあとの CSV が前と違う");
  const bg = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1");
  assert.equal(bg.ready, true); assert.equal(bg.restored, true); assert.equal(bg.job.restored, true); assert.equal(typeof bg.resultAgeMin, "number"); assert.equal(bg.started, false);
  assert.equal(FAKE.calls.idxLead, idx0, "戻すだけなのに SF の索引を読み直した");
  // 業種を決める（前の試しを使わない）と、DB に残した結果も消える（古い件数が再起動のあとに戻ってこない）
  await call(A, "POST", "/api/mccall/sf-launch/fix", { items: [{ id: 999999, industry: "製造" }] }); await mq.planStoreIdle();
  st = await storeRows(); assert.ok(!st.last, "前の試しを使わないのに DB に残っている");
  await call(A, "POST", "/api/mccall/sf-launch/fix", { items: [{ id: 999999, industry: "" }] });
  out.push(`    （かかった時間：${JSON.stringify(p1.timing)}）`);
});
await t("作っている途中に再起動したら、起動のあと自動で作り直す：夜の窓の外なら待ち、窓が開いたら始める。できたら印は消える", async () => {
  mq._planForgetForTest();
  const mark = (tries, by = "試験 管理者") => q(`INSERT INTO mc_sf_plan_store (k, at, body) VALUES ('building', now(), $1::jsonb) ON CONFLICT (k) DO UPDATE SET at = now(), body = EXCLUDED.body`,
    [JSON.stringify({ by, fresh: true, owner: "fake-operator@test.local", startedAt: new Date().toISOString(), tries })]);
  await mark(0);
  const jst = (h) => new Date(Date.UTC(2026, 11, 2, h - 9, 0));
  delete process.env.MCCALL_NIGHT_OFF;
  try {
    // 昼（12時）に起動：作り直さずに待つ
    NIGHT._test.setNow(jst(12));
    const idx0 = FAKE.calls.idxLead;
    assert.equal(await mq.planBootCheck(getOwnerT), false);
    assert.equal(FAKE.calls.idxLead, idx0, "昼なのに作り直した");
    const rs = mq.planResumeState(); assert.equal(rs.waiting, true); assert.match(rs.note, /夜の窓が開いたら自動で作り直します/);
    const bg = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1"); assert.equal(bg.resume.waiting, true); assert.equal(bg.started, false);
    assert.ok((await storeRows()).building, "待っている間は、作りかけの印を残す（もう一度再起動しても忘れない）");
    assert.equal(await mq.planResumeTick(getOwnerT), false, "昼の見回りで始めた");
    // 夜（22時）：見回りで始まる
    NIGHT._test.setNow(jst(22));
    const k = await mq.planResumeTick(getOwnerT); assert.ok(k && k.run, "夜の窓が開いたのに始まらない");
    const during = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1"); assert.match(during.job.by, /試験 管理者・再起動のあと自動で作り直し/);
    const plan2 = await k.run; await mq.planStoreIdle();
    assert.ok(plan2.targets > 0); assert.equal(FAKE.calls.idxLead, idx0 + 1, "索引から作り直すはず");
    const st = await storeRows(); assert.ok(st.last && !st.building, JSON.stringify(Object.keys(st)));
    assert.equal(mq.planResumeState(), null); assert.equal(await mq.planResumeTick(getOwnerT), false, "できたのに、もう一度始めた");
    const after = await call(A, "GET", "/api/mccall/sf-launch/plan?bg=1"); assert.equal(after.ready, true); assert.equal(after.restored, false); assert.equal(after.resume, null);
    // 夜に起動：待たずにすぐ作り直す。作り直した回数（tries）を印に残す
    mq._planForgetForTest(); await mark(2);
    const b = await mq.planBootCheck(getOwnerT); assert.ok(b && b.run, "夜なのにすぐ始まらない");
    await mq.planStoreIdle(); const m = (await storeRows()).building; assert.ok(!m || m.body.tries === 3, JSON.stringify(m && m.body));
    await b.run; await mq.planStoreIdle(); assert.ok(!(await storeRows()).building);
    // 再起動が続いた（5回）：試しが重くて落ちているおそれがあるので、自動の作り直しをやめる
    mq._planForgetForTest(); await mark(mq.PLAN_RESUME_MAX);
    const idx1 = FAKE.calls.idxLead;
    assert.equal(await mq.planBootCheck(getOwnerT), null); assert.equal(FAKE.calls.idxLead, idx1);
    assert.match(mq.planResumeState().note, /自動の作り直しをやめました/); assert.ok(!(await storeRows()).building);
    // 1日より前の印は作り直さない
    mq._planForgetForTest(); await mark(0); await q(`UPDATE mc_sf_plan_store SET at = now() - interval '25 hours' WHERE k = 'building'`);
    assert.equal(await mq.planBootCheck(getOwnerT), null); assert.ok(!(await storeRows()).building); assert.equal(FAKE.calls.idxLead, idx1);
    // 待っている作り直しは、「止める」で取り消せる
    mq._planForgetForTest(); await mark(0); NIGHT._test.setNow(jst(12)); await mq.planBootCheck(getOwnerT);
    const sp = await call(A, "POST", "/api/mccall/sf-launch/plan/stop", {}); assert.equal(sp.cancelledResume, true);
    assert.equal(mq.planResumeState(), null); assert.ok(!(await storeRows()).building);
  } finally { NIGHT._test.setNow(null); process.env.MCCALL_NIGHT_OFF = "1"; }
});

// ---------- コネクタの道具 mochicall_sf_launch_run（2026-12-06 福井さん「あんたがやって」）----------
//   MCCALL_SF_LAUNCH が無くても、管理者が道具で confirm=true を付けたら（許可を DB に残して）実行できる。=0 なら止める
const { shoboMcpCall } = await import(pathToFileURL(path.join(ROOT, "server", "mcshobomcp.js")).href);
const tool = (who, args) => shoboMcpCall("mochicall_sf_launch_run", args, { user: who });
await t("コネクタの道具で SF にリードを作る：下見は書かない・confirm で作る・limit が効く・窓の外では進まない・stop で止まる・=0 で止まる・管理者でない人は呼べない", async () => {
  // 作る候補を足す（業種つきの新しい会社 8件）
  const LC = (await call(A, "POST", "/api/mccall/lists", { name: "道具で作る", members: [] })).id;
  await call(A, "POST", `/api/mccall/lists/${LC}/from-csv`, { rows: Array.from({ length: 25 }, (_, i) => ({ company: `株式会社 夜作り${i}`, phone: `045-5${pad(i, 2)}-${pad(i + 3000, 4)}`, person: "担当", extra: { 住所: "神奈川県横浜市1-1", 業種: "製造" } })) });
  await call(A, "PUT", `/api/mccall/lists/${LC}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
  await sleep(1000);
  const p = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1"); assert.ok(p.count.create >= 6, JSON.stringify(p.count));
  delete process.env.MCCALL_SF_LAUNCH; FAKE.createOk = true; const c0 = FAKE.calls.create;
  const jst = (h) => new Date(Date.UTC(2026, 11, 6, h - 9, 0));
  delete process.env.MCCALL_NIGHT_OFF;
  try {
    //   管理者でない人は、下見も実行も止めるも呼べない
    for (const args of [{}, { confirm: true, limit: 1 }, { stop: true }]) await assert.rejects(tool(I, args), /管理者だけ/);
    //   下見：書かない。次の件数・1回の件数・窓・前回の結果。許可も控えも残らない
    NIGHT._test.setNow(jst(12));
    const pv = await tool(A, {});
    assert.equal(pv.preview, true); assert.equal(pv.on, false); assert.equal(pv.grant, null); assert.equal(pv.next.create, p.count.create); assert.equal(pv.limit.def, 300); assert.equal(pv.limit.max, 2000);
    assert.equal(pv.window.open, false); assert.equal(pv.queue, null); assert.equal(FAKE.calls.create, c0, "下見なのに作った");
    assert.ok(pv.last && pv.last.ids, "前回の結果（作った Id の見本）が無い");
    //   画面の「実行する」は、まだ許可が無いので断る
    assert.equal((await call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る", force: true }, true)).status, 403);
    //   窓の外で confirm：控えるだけで進まない（許可は残る）
    const q1 = await tool(A, { confirm: true, limit: 2 }); assert.equal(q1.queued, true, JSON.stringify(q1)); assert.equal(q1.limit, 2);
    assert.equal(FAKE.calls.create, c0, "窓の外なのに作った");
    assert.equal(await mq.launchQueueTick(getOwnerT, { paceMs: 0 }), false, "窓の外なのに始めた");
    const pv2 = await tool(A, {}); assert.equal(pv2.on, true); assert.match(pv2.grant.by, /コネクタで実行/); assert.equal(pv2.queue.max, 2);
    //   窓が開く（22時）→ 見回りで始まり、limit の2件だけ作る
    NIGHT._test.setNow(jst(22));
    const k = await mq.launchQueueTick(getOwnerT, { paceMs: 0 }); assert.ok(k && k.run); const r1 = await k.run;
    assert.equal(r1.created, 2, JSON.stringify(r1)); assert.equal(FAKE.calls.create, c0 + 2, "limit を超えて作った"); assert.match(r1.by, /コネクタで実行/);
    const pv3 = await tool(A, {}); assert.equal(pv3.last.created, 2); assert.equal(pv3.last.ids.length, 2); assert.ok(pv3.last.ids.every((x) => /^00Q8/.test(x)), JSON.stringify(pv3.last.ids)); assert.equal(pv3.queue, null);
    //   窓の中で confirm：すぐ始まる（0.6秒に1件）。1件作ったら stop → 止まる
    const s1 = await tool(A, { confirm: true, limit: 3 }); assert.equal(s1.started, true, JSON.stringify(s1));
    for (let i = 0; i < 100 && FAKE.calls.create < c0 + 3; i++) await sleep(50);
    const sp = await tool(A, { stop: true }); assert.equal(sp.stopping, true);
    let pv4; for (let i = 0; i < 60; i++) { pv4 = await tool(A, {}); if (!pv4.running) break; await sleep(100); }
    assert.equal(pv4.running, false); assert.equal(pv4.last.stopped, true); assert.ok(pv4.last.created >= 1 && pv4.last.created < 3, JSON.stringify(pv4.last));
    //   失敗の件数と理由（会社名は外す）
    FAKE.createOk = false;
    const s2 = await tool(A, { confirm: true, limit: 1 }); assert.equal(s2.started, true);
    let pv5; for (let i = 0; i < 60; i++) { pv5 = await tool(A, {}); if (!pv5.running) break; await sleep(100); }
    assert.equal(pv5.last.failed, 1, JSON.stringify(pv5.last)); assert.match(pv5.last.reasons[0].reason, /試しなのに SF に作ろうとした/); assert.ok(!/夜作り/.test(pv5.last.reasons[0].reason));
    FAKE.createOk = true;
    //   見えない項目（2026-12-06 本番の Description）：試しで分かり（外した項目の名前と件数）、作るときは送らない。作ったリードには入っていない
    FAKE.hidden = ["Street"];
    const tr = await shoboMcpCall("mochicall_sf_launch_trial", { fresh: true, force: true }, { user: A });
    let tr2 = tr; for (let i = 0; i < 100 && !(tr2.state === "最新" && tr2.dropFields); i++) { await sleep(100); tr2 = await shoboMcpCall("mochicall_sf_launch_trial", {}, { user: A }); }
    assert.equal(tr2.fieldsChecked, true); assert.ok(tr2.dropFields.some((x) => x.field === "Street" && x.n > 0), JSON.stringify(tr2.dropFields));
    assert.ok(!tr2.dropFields.some((x) => x.field === "Description"), "Description はもう作る項目に入れない");
    const nC = FAKE.created.length;
    const s3 = await tool(A, { confirm: true, limit: 1 }); assert.equal(s3.started, true);
    let pv6; for (let i = 0; i < 60; i++) { pv6 = await tool(A, {}); if (!pv6.running) break; await sleep(100); }
    assert.equal(pv6.last.created, 1, JSON.stringify(pv6.last)); assert.ok(pv6.last.droppedFields.some((x) => x.field === "Street"), JSON.stringify(pv6.last.droppedFields));
    const made = FAKE.created.slice(nC); assert.equal(made.length, 1); assert.ok(!("Street" in made[0].fields) && !("Description" in made[0].fields), JSON.stringify(made[0].fields));
    FAKE.hidden = [];
    //   同じ理由の失敗が10件続いたら止める（300件むだに試さない）
    FAKE.createOk = false; const cS = FAKE.calls.create;
    const s4 = await mq.launchRun("fake-operator@test.local", { by: "試験", max: 300, paceMs: 0, windowOpen: () => true });
    assert.equal(FAKE.calls.create - cS, 10, `10件で止まるはず：${FAKE.calls.create - cS}`); assert.equal(s4.failed, 10); assert.equal(s4.stopped, true); assert.match(s4.stopWhy, /同じ理由の失敗が 10件続いた/);
    FAKE.createOk = true;
    //   =0 と明示したら、許可があっても止める（道具・画面・控えのどれでも）
    process.env.MCCALL_SF_LAUNCH = "0"; const c1 = FAKE.calls.create;
    await assert.rejects(tool(A, { confirm: true, limit: 1 }), /MCCALL_SF_LAUNCH=0/);
    assert.equal((await call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る" }, true)).status, 403);
    assert.equal((await tool(A, {})).on, false);
    NIGHT._test.setNow(jst(12)); delete process.env.MCCALL_SF_LAUNCH; await tool(A, { confirm: true, limit: 1 }); process.env.MCCALL_SF_LAUNCH = "0"; NIGHT._test.setNow(jst(22));
    assert.equal(await mq.launchQueueTick(getOwnerT, { paceMs: 0 }), false, "=0 なのに控えから始めた"); assert.equal(FAKE.calls.create, c1);
    await tool(A, { stop: true });
    //   画面の API（コネクタでない）からは許可を作れない
    delete process.env.MCCALL_SF_LAUNCH;
    assert.equal((await call(A, "POST", "/api/mccall/sf-launch/run/grant", { limit: 1 }, true)).status, 403);
    out.push(`    （道具の下見：${JSON.stringify({ next: pv3.next, last: { created: pv3.last.created, ids: pv3.last.ids } })}）`);
  } finally { NIGHT._test.setNow(null); process.env.MCCALL_NIGHT_OFF = "1"; delete process.env.MCCALL_SF_LAUNCH; FAKE.createOk = false; }
});

console.log = quiet;
console.log(out.join("\n"));
console.log(`\nSF に聞いた回数：リードの項目 ${FAKE.calls.lead}回（${FAKE.calls.leadIds.join("・")}件）・商談中の取引先 ${FAKE.calls.busy}回・索引（リード ${FAKE.calls.idxLead}・取引先 ${FAKE.calls.idxAcct}）・作る ${FAKE.calls.create}回`);
console.log(`${failed ? `${failed} 件 失敗` : "すべて通りました"}（通った ${n} 件）`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
