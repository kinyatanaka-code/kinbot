// 足りないデータの取り込み（Item 14）と SF 一括立ち上げの管理画面（Item 12）を、本物のサーバーと手元のデータベース・偽の SF・偽の会社のサイトで通す試験（2026-11-29 福井さん）
//
// 何を確かめるか：
//   1. 夜の読み直しで、失注の次回アクション日・失注理由（中）・採用人数・前回の結果と、キャンペーンメンバー（子の問い合わせ）を一緒に読む（SF の回数は増えない）。
//      キャンペーンが読めない組織では子の問い合わせだけ外して読み直す
//   2. 外から足した印（xd）：失注の次回アクション日（入力ミスの疑い）・採用イベント（参加／申込のみ）・リスケ（新しい日程あり／日程未確定／リスケで未商談）・
//      公式 LINE（企業調査・聞いた答え）・SF の採用人数・インテント（2026-11-30 から ASUMO の URL ではなく SHOBO が採用ページを読む：前回比でシグナル・robots.txt を守る・会社名の鍵で結ぶ・管理者が1社だけ今すぐ読む）
//   3. 「切り口で見る」で上の切り口が数えられ（まだ無い → 本番で数えられる／一部だけ）、条件で絞れる。予算検討時期（㉖）が「来月」に出て、時期待ちにも効く
//   4. アポ確率の材料（featuresOf）に新しい印が入る
//   5. 生リードの段に DOC の取り込みが出る
//   6. SF 立ち上げ：業種を決まりで寄せる・寄せられないものは要確認（言葉ごとに直せる）・実行は MCCALL_SF_LAUNCH=1 のときだけ・上限の件数で止まる・途中で止められる・
//      レコードタイプは必ず「Mochica（リード）」
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る（会社のサイトも手元の偽物）。鍵の入った環境変数は消す。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（dev/demo など）> node dev/mcxdata_flow_test.mjs
import net from "node:net";
import os from "node:os";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8393, PG_PORT = 18393, SITE_PORT = 18394;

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
const FAKE = { calls: { lead: 0, leadIds: [], soql: [], recordType: 0, busy: 0, idxLead: 0, idxAcct: 0, describe: 0, create: 0 }, leads: new Map(), mochicaLeads: [], accts: [], busy: [], denyCm: false, created: [], createMs: 0 };
globalThis.__mcFakeSf = {
  async sfQuery(owner, soql) {
    if (/FROM RecordType/.test(soql)) { FAKE.calls.recordType++; return { records: [{ Id: "012000000000MCX", Name: "Mochica旧（使わない）" }, { Id: "012000000000MOC", Name: "Mochica（リード）" }] }; }
    const m = /FROM Lead WHERE Id IN \(([^)]*)\)/.exec(soql);
    if (m) {
      FAKE.calls.soql.push(soql);
      if (FAKE.denyCm && /CampaignMembers/.test(soql)) throw new Error("INVALID_TYPE: Didn't understand relationship 'CampaignMembers' in FROM part of query call");
      const ids = m[1].split(",").map((s) => s.replace(/'/g, "").trim());
      FAKE.calls.lead++; FAKE.calls.leadIds.push(ids.length);
      const cm = /CampaignMembers/.test(soql);
      return { records: ids.map((id) => FAKE.leads.get(id)).filter(Boolean).map((r) => { const o = { ...r }; if (!cm) delete o.CampaignMembers; else if (!("CampaignMembers" in o)) o.CampaignMembers = null; return o; }) };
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
  async describeObject(owner, so) { FAKE.calls.describe++; return { fields: [{ name: "LeadSource", picklistValues: ["アウトバウンド", "失注リサイクル"].map((value) => ({ value, active: true })) },
    ...["RecordTypeId", "Company", "LastName", "Phone", "Email", "Website", "Title", "Street"].map((name) => ({ name, createable: true })),
    { name: "Industry", picklistValues: ["製造", "IT・通信", "医療・福祉", "サービス", "その他"].map((value) => ({ value, active: true })) }] }; },
  async sfCreateRecord(owner, so, fields) { FAKE.calls.create++; if (FAKE.createMs) await new Promise((r) => setTimeout(r, FAKE.createMs)); const id = `00Q7${String(FAKE.calls.create).padStart(11, "0")}`; FAKE.created.push({ id, fields }); return { id }; },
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
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_NIGHT_OFF: "1",   // この試験は時刻に関係なく回す（重い処理を夜の窓だけにする決まりは dev/mcnight_test.mjs で確かめる）
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_MQL_NIGHTLY: "0",
  // インテント：裏の巡回は止めて、試験の中で1社ずつ読む。手元の偽のサイト（127.0.0.1）を読めるようにし、同じサイトの間あけは短く
  MCCALL_INTENT_SWEEP: "0", MCCALL_INTENT_ALLOW_PRIVATE: "1", MCCALL_INTENT_HOST_GAP_MS: "1000",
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
  if (process.env.TEST_TRACE) process.stderr.write(`… ${name.slice(0, 60)}\n`);   // 止まったときにどこで止まったか分かるように
  try { await fn(); n++; out.push(`ok  ${name}`); }
  catch (e) { failed++; out.push(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (i, w) => String(i).padStart(w, "0");
const sfId = (i) => `00Q${pad(i, 12)}`;

const ym = (m) => { const d = new Date(Date.now() + 9 * 3600e3); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m); return d; };
const dayIn = (m, day = 15) => { const d = ym(m); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}-${pad(day, 2)}`; };
const monthName = (m) => `${ym(m).getUTCMonth() + 1}月`;
const NOW = Date.now(); const ago = (d) => new Date(NOW - d * 864e5).toISOString().slice(0, 10);

// ---------- 偽の会社のサイト（手元の http。会社ごとにポートを分ける＝公式サイトはトップから読むため） ----------
//   a は2回目に秋採用と募集人数の増加・b は通年採用・c は動きなし・ng は robots.txt で全部断る・sj は Shift_JIS のサイト
const http = await import("node:http");
// Shift_JIS に直す（Node には書き出しの道具が無いので、試験に使う字だけの表を TextDecoder で作る）
const SJ = new Map(); { const dec = new TextDecoder("shift_jis"); for (let a = 0x81; a <= 0xef; a++) for (let b = 0x40; b <= 0xfc; b++) { const ch = dec.decode(new Uint8Array([a, b])); if (ch.length === 1 && !SJ.has(ch)) SJ.set(ch, [a, b]); } }
function TextEncoderSJ(str) { const out = []; for (const ch of str) { if (ch.charCodeAt(0) < 0x80) out.push(ch.charCodeAt(0)); else { const b = SJ.get(ch); if (!b) throw new Error(`Shift_JIS にない字：${ch}`); out.push(...b); } } return Buffer.from(out); }
const SITE = { v: 1, hits: [], ua: new Set() };
const SITE_KEYS = ["a", "b", "c", "ng", "sj"];
const page = (title, body, links = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${links}<p>${body}</p></body></html>`;
const siteSrv = http.createServer((req, res) => {
  const k = SITE_KEYS[req.socket.localPort - SITE_PORT];
  SITE.hits.push(`${k}${req.url}`); SITE.ua.add(req.headers["user-agent"] || "");
  if (req.url === "/robots.txt") { res.setHeader("content-type", "text/plain"); return res.end(["User-agent: *", k === "ng" ? "Disallow: /" : "Disallow: /private/", ""].join(String.fromCharCode(10))); }
  if (req.url !== "/" && req.url !== "/recruit/") { res.writeHead(404); return res.end("not found"); }
  if (k === "sj") {   // Shift_JIS のサイト（日本の古い会社のサイトに多い）。文字化けせずに読めるか
    res.setHeader("content-type", "text/html");
    const html = req.url === "/" ? '<html><head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"></head><body><a href="/recruit/">採用情報</a></body></html>'
      : '<html><head><meta charset="shift_jis"></head><body><p>新卒採用 27卒 秋採用を実施しています。</p></body></html>';
    return res.end(new TextEncoderSJ(html));
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url === "/") return res.end(page("会社のトップ", "私たちは製造業の会社です。", `<a href="/recruit/">採用情報</a>`));
  const body = k === "a" ? (SITE.v === 1 ? "新卒採用 27卒 募集人数 5名 総合職を募集しています。" : "新卒採用 27卒 秋採用を実施しています。追加募集の受付中です。募集人数 12名 総合職を募集しています。")
    : k === "b" ? "新卒採用 27卒 通年採用で随時受け付けています。" : "新卒採用 27卒 総合職。";
  res.end(page("採用情報", body));
});
for (let i = 0; i < SITE_KEYS.length; i++) await new Promise((r) => { const sv = http.createServer(siteSrv.listeners("request")[0]); sv.listen(SITE_PORT + i, "127.0.0.1", r); SITE[`srv${i}`] = sv; });
const siteUrl = (k) => `http://127.0.0.1:${SITE_PORT + SITE_KEYS.indexOf(k)}/`;

// ---------- 準備 ----------
await q(`CREATE TABLE IF NOT EXISTS mochica_bales_rows (seq BIGSERIAL, list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, raw JSONB, detail JSONB, detail_at TIMESTAMPTZ,
  dup_of TEXT, dup_note TEXT, dup_n INT, hot SMALLINT, hot_at TIMESTAMPTZ, hot_d JSONB, hot_v SMALLINT, ng BOOLEAN, sf JSONB, sf_at TIMESTAMPTZ, w_at TIMESTAMPTZ, w_err TEXT,
  assign_email TEXT, assign_name TEXT, PRIMARY KEY (list_key, row_key))`);
for (const u of [ADMIN, INTERN]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, I = INTERN.email;
const LA = (await call(A, "POST", "/api/mccall/lists", { name: "試験 SF のリード", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${LA}/from-csv`, { rows: Array.from({ length: 8 }, (_, i) => ({ company: `株式会社 夜読${i}`, phone: `03-2${pad(i, 3)}-${pad(i + 1000, 4)}`, person: "担当" })) });
await sleep(1500);
const idsA = (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [LA])).rows.map((r) => r.id);
// 0〜5 は SF に結びつける。6・7 は SF に無い（分からない）
for (let i = 0; i < 6; i++) { await q(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1`, [idsA[i], sfId(i)]); FAKE.leads.set(sfId(i), { Id: sfId(i), IsConverted: false, Status: "未対応", LeadSource: "アウトバウンド", Phone: `03-2${pad(i, 3)}-${pad(i + 1000, 4)}` }); }
Object.assign(FAKE.leads.get(sfId(0)), { Lostopp_nextaction__c: dayIn(1), Number_of_hires__c: 4, last_action_status__c: "担当者接触：営業フォロー",
  CampaignMembers: { totalSize: 2, done: true, records: [{ Status: "申込", HasResponded: false, CreatedDate: `${ago(40)}T00:00:00.000+0000`, Campaign: { Name: "説明会 秋" } },
    { Status: "参加", HasResponded: true, CreatedDate: `${ago(60)}T00:00:00.000+0000`, Campaign: { Name: "HR-EXPO 2026", StartDate: ago(30) } }] } });
Object.assign(FAKE.leads.get(sfId(1)), { Lostopp_nextaction__c: "2124-03-01", Lostopp_reason1__c: "その他", Lostopp_reason2__c: "リスケのため未商談",
  CampaignMembers: { totalSize: 1, done: true, records: [{ Status: "申込", HasResponded: false, CreatedDate: `${ago(10)}T00:00:00.000+0000`, Campaign: { Name: "オンライン説明会" } }] } });
Object.assign(FAKE.leads.get(sfId(2)), { Lostopp_nextaction__c: ago(20) });
// リスケ：#3 はアポの日程を直して先の日に・#4 はアポのあとに「リスケ」と記録
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, outcome, apo_at, created_at, apo_flow) VALUES ($1, $2, $3, 'apo', now() + interval '10 days', now() - interval '3 days', $4)`,
  [idsA[3], LA, I, JSON.stringify({ moved: [{ from: new Date(NOW + 2 * 864e5).toISOString(), to: new Date(NOW + 10 * 864e5).toISOString() }] })]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, outcome, apo_at, created_at) VALUES ($1, $2, $3, 'apo', now() + interval '1 days', now() - interval '5 days')`, [idsA[4], LA, I]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, reach, outcome, memo, created_at) VALUES ($1, $2, $3, 'person', 'callback_req', '先方都合でリスケ希望。日程は改めて', now() - interval '1 days')`, [idsA[4], LA, I]);
// 公式 LINE：#0 は企業調査で見つかった・#5 は調べたが無い・#6 は架電で「利用していない」と聞いた
await q(`UPDATE mc_call_leads SET research = jsonb_build_object('status','ok','line', jsonb_build_object('st','あり','url','https://lin.ee/abc')) WHERE id=$1`, [idsA[0]]);
await q(`UPDATE mc_call_leads SET research = jsonb_build_object('status','ok','line', jsonb_build_object('st','なし')) WHERE id=$1`, [idsA[5]]);
// 予算検討時期：#6 は来月（㉖）・#7 は5か月後（㉖）で ④ は無し → 時期待ち
await q(`UPDATE mc_call_leads SET hearing = jsonb_build_object('budgetWhen', $2::text, 'line', '利用していない', 'target', '12', 'at', now()) WHERE id=$1`, [idsA[6], monthName(1)]);
await q(`UPDATE mc_call_leads SET hearing = jsonb_build_object('budgetWhen', $2::text, 'at', now()) WHERE id=$1`, [idsA[7], monthName(5)]);
const xdOf = async (i) => (await q(`SELECT xd FROM mc_call_leads WHERE id=$1`, [idsA[i]])).rows[0].xd || {};

// ---------- 0. インテント：会社の採用ページを読む（夜の読み直しで印になる） ----------
const IT = await import(pathToFileURL(path.join(ROOT, "server", "mcintent.js")).href);   // サーバーと同じもの
const { ckeyOf } = await import(pathToFileURL(path.join(ROOT, "server", "mcseg.js")).href);
const ckOf = async (i) => { const r = (await q(`SELECT company, seg->>'ckey' AS k FROM mc_call_leads WHERE id=$1`, [idsA[i]])).rows[0]; return r.k || ckeyOf(r.company); };
await t("インテント：採用ページを前回と比べてシグナルを起こす（初回は差を起こさない・robots.txt で断られたページは読まない）", async () => {
  // #0〜#2 は企業調査で公式サイトが見つかった形、#3 はリストの元データの URL（robots.txt で断られる）
  //   #0 は前の企業調査（site が無く sources だけ）、#1 は今の企業調査（site あり）、#2 はリストの元データの「ホームページ」列
  await q(`UPDATE mc_call_leads SET research = COALESCE(research,'{}'::jsonb) || jsonb_build_object('sources', jsonb_build_array('https://info.gbiz.go.jp/hojin/ichiran?hojinBango=1', 'https://job.mynavi.jp/27/pc/search/corp1/outline.html', $2::text)) WHERE id=$1`, [idsA[0], siteUrl("a") + "company/"]);
  await q(`UPDATE mc_call_leads SET research = COALESCE(research,'{}'::jsonb) || jsonb_build_object('site', $2::text, 'sources', jsonb_build_array('https://job.mynavi.jp/27/pc/x')) WHERE id=$1`, [idsA[1], siteUrl("b")]);
  await q(`UPDATE mc_call_leads SET data = COALESCE(data,'{}'::jsonb) || jsonb_build_object('ホームページ', $2::text, '求人URL', 'https://job.mynavi.jp/28/pc/y') WHERE id=$1`, [idsA[2], siteUrl("c")]);
  await q(`UPDATE mc_call_leads SET data = COALESCE(data,'{}'::jsonb) || jsonb_build_object('url', $2::text) WHERE id=$1`, [idsA[3], siteUrl("ng")]);
  const queue = await IT.buildQueue();
  const ck = await Promise.all([0, 1, 2, 3].map(ckOf));
  assert.deepEqual(queue.map((x) => x.ckey).sort(), [...ck].sort(), "公式サイトが分かる4社だけを読む（gBizINFO の URL は公式サイトにしない）");
  assert.equal(queue.find((x) => x.ckey === ck[0]).site, siteUrl("a"), "gBizINFO・マイナビの URL は公式サイトにしない。公式サイトはトップから読む");
  // 公式サイトでないもの（gBizINFO・求人媒体・BALES・SNS）は、どこに入っていても公式サイトにしない
  for (const u of ["https://info.gbiz.go.jp/hojin/x", "https://job.mynavi.jp/28/pc/x", "https://bales.example.jp/lead/1", "https://www.facebook.com/x", "https://jp.indeed.com/x"]) {
    assert.equal(IT.siteOfLead({ info: { web: u } }), "", u); assert.equal(IT.siteOfLead({ data: { url: u } }), "", u); assert.equal(IT.siteOfLead({ sources: [u] }), "", u);
  }
  assert.equal(IT.siteOfLead({ data: { "求人URL": "https://www.example-corp.co.jp/recruit/" } }), "", "公式サイトの列でないところは見ない");
  assert.equal(IT.siteOfLead({ data: { "HP": "www.example-corp.co.jp/recruit/indeed-ad" } }), "https://www.example-corp.co.jp/", "公式サイトは、パスに媒体の名前があっても落とさない");
  const first = await IT.observeCompany(queue.find((x) => x.ckey === ck[0]));
  assert.ok(first.ok && first.first, JSON.stringify(first)); assert.equal(first.signals, 0, "初回は差を起こさない（初回に全社がホットにならないように）");
  SITE.v = 2;
  const again = await IT.observeCompany(queue.find((x) => x.ckey === ck[0]), { at: new Date(Date.now() + 1000).toISOString() });
  assert.ok(again.ok && again.changed, JSON.stringify(again)); assert.deepEqual(again.kinds.sort(), ["autumnHiring", "headcountUp"]);
  for (const i of [1, 2]) { const r = await IT.observeCompany(queue.find((x) => x.ckey === ck[i])); assert.ok(r.ok, JSON.stringify(r)); }
  const ng = await IT.observeCompany(queue.find((x) => x.ckey === ck[3]));
  assert.equal(ng.ok, false);
  assert.deepEqual(SITE.hits.filter((u) => u.startsWith("ng")), ["ng/robots.txt"], "robots.txt で断られたサイトは robots.txt のほかは読まない：" + SITE.hits.join(","));
  const snap = (await q(`SELECT fail_count FROM mc_intent_snap WHERE ckey=$1`, [ck[3]])).rows[0]; assert.equal(snap.fail_count, 1);
  assert.ok([...SITE.ua].every((u) => /MochicallIntentBot/.test(u) && !/asumo/i.test(u)), [...SITE.ua].join(" | "));
  assert.equal((await IT.buildQueue()).length, 0, "読んだ会社は30日読まない・読めなかった会社も間をあける");
  out.push(`    （インテント：サイトに ${SITE.hits.length}回・会社 ${queue.length}社）`);
});

await t("インテント：Shift_JIS の採用ページも文字化けせずに読む・管理者は1社だけ今すぐ読める（インターンは使えない）", async () => {
  await q(`UPDATE mc_call_leads SET data = COALESCE(data,'{}'::jsonb) || jsonb_build_object('url', $2::text) WHERE id=$1`, [idsA[4], siteUrl("sj")]);
  const r = await call(A, "POST", "/api/mccall/intent/check", { leadId: idsA[4] });
  assert.equal(r.site, siteUrl("sj")); assert.ok(r.read.ok, JSON.stringify(r)); assert.equal(r.read.first, true);
  assert.equal(r.intent.band, "窓が開いている", JSON.stringify(r.intent)); assert.deepEqual(r.intent.triggers, ["前年の採用が失敗した"]); assert.match(r.intent.why, /秋採用/);
  const no = await call(I, "POST", "/api/mccall/intent/check", { leadId: idsA[4] }, true); assert.equal(no.status, 403);
  const st = await call(A, "GET", "/api/mccall/intent/state");
  assert.equal(st.on, false, "試験では裏の巡回を止めている"); assert.equal(st.companies, 5); assert.equal(st.read, 4); assert.ok(st.hits >= 3, JSON.stringify(st));
  await q(`UPDATE mc_call_leads SET data = data - 'url' WHERE id=$1`, [idsA[4]]);
  await q(`DELETE FROM mc_intent_hits WHERE ckey=$1`, [await ckOf(4)]); await q(`DELETE FROM mc_intent_snap WHERE ckey=$1`, [await ckOf(4)]);   // 下の数え方を変えないように戻す
});

// ---------- 1. 夜の読み直し ----------
let night;
await t("夜の読み直し：SF の項目とキャンペーンメンバーを同じ SOQL で読む（6件で SF に1回）。インテントは外に聞かずに印にする", async () => {
  FAKE.calls.soql = []; FAKE.calls.leadIds = [];
  night = await mq.runNightly(async () => "fake-operator@test.local", "試験の夜の読み直し", { staleHours: 0 });
  assert.ok(!night.error && !night.sfxError && !night.xdError, JSON.stringify(night));
  assert.deepEqual(FAKE.calls.leadIds, [6]);
  const s = FAKE.calls.soql[0]; assert.match(s, /Lostopp_nextaction__c/); assert.match(s, /Lostopp_reason2__c/); assert.match(s, /Number_of_hires__c/); assert.match(s, /last_action_status__c/); assert.match(s, /FROM CampaignMembers/);
  assert.equal(night.asumo, undefined, "ASUMO には聞かない");
  assert.ok(night.xd && night.xd.n >= 8, JSON.stringify(night.xd));
  out.push(`    （夜の読み直し：SF ${FAKE.calls.leadIds.length}回・印 ${night.xd.n}件・${night.ms}ms）`);
});
await t("外から足した印：失注の次回アクション日・採用イベント・リスケ・公式 LINE・SF の採用人数・インテント", async () => {
  const x = await Promise.all(idsA.map((_, i) => xdOf(i)));
  assert.equal(x[0].lostNext, "1〜3か月後"); assert.equal(x[1].lostNext, "入力ミスの疑い"); assert.equal(x[2].lostNext, "過ぎた"); assert.equal(x[3].lostNext, "なし"); assert.equal(x[6].lostNext, "分からない（SF 未連携）");
  assert.equal(x[0].event, "参加（半年以内）"); assert.equal(x[0].eventN, "HR-EXPO 2026"); assert.equal(x[1].event, "申込のみ"); assert.equal(x[2].event, "参加の記録なし"); assert.equal(x[7].event, "分からない（SF 未連携）");
  assert.equal(x[3].resch, "新しい日程あり"); assert.equal(x[4].resch, "日程未確定"); assert.equal(x[1].resch, "リスケで未商談"); assert.equal(x[0].resch, "リスケなし");
  assert.equal(x[0].line, "公式 LINE あり（企業調査）"); assert.equal(x[5].line, "見つからない（企業調査）"); assert.equal(x[2].line, undefined);
  assert.equal(x[0].hiresSf, "3〜5名");
  assert.equal(x[0].intent, "窓が開いている"); assert.deepEqual(x[0].intentTr, ["前年の採用が失敗した", "採用計画が急拡大した"]); assert.ok(x[0].intentScore >= 70, String(x[0].intentScore));
  assert.match(x[0].intentWhy, /秋採用/); assert.match(x[0].intentTalk, /御社/);
  assert.equal(x[1].intent, "予兆あり"); assert.equal(x[1].intentScore, 45); assert.equal(x[2].intent, "静か"); assert.equal(x[3].intent, "採用ページを読めていない"); assert.equal(x[7].intent, "採用ページを読めていない");
});
await t("キャンペーンが読めない組織では、子の問い合わせだけ外して読み直す（ほかの項目は読める）", async () => {
  FAKE.denyCm = true; FAKE.calls.soql = [];
  const r = await mq.refreshSfx("fake-operator@test.local", { leadIds: [idsA[0]] });
  assert.equal(r.read, 1); assert.ok(r.dropped.includes("CampaignMembers"), JSON.stringify(r));
  assert.equal(FAKE.calls.soql.length, 2); assert.doesNotMatch(FAKE.calls.soql[1], /CampaignMembers/);
  const sfx = (await q(`SELECT sfx FROM mc_call_leads WHERE id=$1`, [idsA[0]])).rows[0].sfx; assert.equal(sfx.Lostopp_nextaction__c, dayIn(1)); assert.equal(sfx._cm, undefined);
  FAKE.denyCm = false;
});

// ---------- 3. 切り口 ----------
let cuts;
await t("切り口：失注の次回アクション日・リスケ・公式 LINE・採用イベント・インテント・採用人数が数えられる（まだ無い ではなくなる）", async () => {
  cuts = await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  const by = Object.fromEntries(cuts.cuts.map((c) => [c.k, c]));
  const vals = (k) => Object.fromEntries(by[k].items.map((x) => [x.v, x.n]));
  for (const k of ["lostNext", "resch", "line", "event", "intent", "hires", "trigger"]) assert.ok(by[k] && by[k].st !== "none", `${k}：${JSON.stringify(by[k])}`);
  assert.equal(vals("lostNext")["入力ミスの疑い"], 1); assert.equal(vals("lostNext")["1〜3か月後"], 1);
  assert.equal(vals("event")["参加（半年以内）"], 1); assert.equal(vals("event")["申込のみ"], 1);
  assert.equal(vals("resch")["新しい日程あり"], 1); assert.equal(vals("resch")["日程未確定"], 1); assert.equal(vals("resch")["リスケで未商談"], 1);
  assert.equal(vals("line")["公式 LINE あり（企業調査）"], 1); assert.equal(vals("line")["使っていない（聞いた）"], 1); assert.equal(vals("line")["見つからない（企業調査）"], 1);
  assert.equal(vals("intent")["窓が開いている"], 1); assert.equal(vals("intent")["予兆あり"], 1);
  assert.equal(vals("hires")["3〜5名"], 1); assert.equal(vals("hires")["11〜20名"], 1);
  assert.equal(vals("lastResult")["SF：担当者接触：営業フォロー"], 1);
  assert.equal(vals("when")["来月"], 1, JSON.stringify(by.when.items));
  //   SF にリードが無い2件は「失注の次回日なし」（確かめた結果、無い。2026-11-30 充足率 Item 15）も値が分かる側に数える
  assert.ok(by.lostNext.cov && by.lostNext.cov.known === 8, JSON.stringify(by.lostNext.cov));
  out.push(`    （切り口の状態：${["lostNext", "resch", "line", "event", "intent", "hires", "when"].map((k) => `${k}=${by[k].st}`).join("・")}）`);
});
await t("切り口の条件で絞れる（インテント＝窓が開いている → 1件・リスケ＝日程未確定を除く）", async () => {
  const a = await call(A, "POST", "/api/mccall/cuts", { filters: { inc: { intent: ["窓が開いている"] } } }); assert.equal(a.total, 1); assert.equal(a.rows[0].id, idsA[0]);
  const b = await call(A, "POST", "/api/mccall/cuts", { filters: { exc: { resch: ["日程未確定"] } } }); assert.equal(b.total, cuts.total - 1);
});
await t("切り口に業界・業種があり、その値で絞ると件数どおりに残る（含む・除く）", async () => {
  // 試験のリードは業種が空なので、1件だけ業界・業種を入れてから数える（不明だけでなく値のある項目でも絞れるか）
  await q(`UPDATE mc_call_leads SET seg = COALESCE(seg,'{}'::jsonb) || '{"gyokai":"製造業","gyoshu":"金属加工"}'::jsonb WHERE id = $1`, [idsA[0]]);
  const all = await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  for (const k of ["gyokai", "gyoshu"]) {
    const c = all.cuts.find((x) => x.k === k);
    assert.equal((c.items.find((x) => x.v === (k === "gyokai" ? "製造業" : "金属加工")) || {}).n, 1, JSON.stringify(c.items));
    assert.equal(c.st, "part"); assert.ok(c && c.items && c.items.length, `${k}：${JSON.stringify(c)}`);
    const top = c.items[0];
    const a = await call(A, "POST", "/api/mccall/cuts", { filters: { inc: { [k]: [top.v] } } }); assert.equal(a.total, top.n, `${k} 含む ${top.v}`);
    const b = await call(A, "POST", "/api/mccall/cuts", { filters: { exc: { [k]: [top.v] } } }); assert.equal(b.total, all.total - top.n, `${k} 除く ${top.v}`);
    out.push(`    （${k}：${c.st}・${c.items.map((x) => `${x.v} ${x.n}`).join("・")}）`);
  }
});
await t("予算検討時期（㉖）が時期待ちにも効く：来月は「かける時期」、5か月後は「時期待ち」", async () => {
  const mc = await import(pathToFileURL(path.join(ROOT, "server", "mccall.js")).href);
  const r = (await q(`SELECT c.id, ${mc.whenStateSql("c")} AS st FROM mc_call_leads c WHERE c.id = ANY($1)`, [[idsA[6], idsA[7]]])).rows;
  const st = Object.fromEntries(r.map((x) => [x.id, x.st])); assert.equal(st[idsA[6]], "ok"); assert.equal(st[idsA[7]], "hold");
});

// ---------- 4. アポ確率の材料 ----------
await t("アポ確率の材料：SF の前回の結果・採用人数（SF）・失注の次回アクション日・採用イベント・リスケ・公式 LINE・インテントが入る（過去の作り直しでは入れない）", async () => {
  const ap = await import(pathToFileURL(path.join(ROOT, "server", "mcapo.js")).href);
  const c = (await q(`SELECT seg, sfx, xd, hearing FROM mc_call_leads WHERE id=$1`, [idsA[0]])).rows[0];
  const x = ap.featuresOf({ seg: c.seg, sfx: c.sfx, xd: c.xd, hearing: c.hearing || {} });
  assert.equal(x.sfLast, "営業フォロー"); assert.equal(x.hiresSf, "3〜5名"); assert.equal(x.lostNext, "1〜3か月後"); assert.equal(x.event, "参加（半年以内）"); assert.equal(x.resch, "リスケなし");
  assert.equal(x.line, "公式 LINE あり（企業調査）"); assert.equal(x.intent, "窓が開いている");
  const y = ap.featuresOf({ seg: c.seg, sfx: c.sfx, xd: c.xd, hearing: {}, safe: true, at: NOW - 864e5 });
  for (const k of ["sfLast", "hiresSf", "lostNext", "event", "resch", "line", "intent"]) assert.equal(y[k], undefined, k);
  const h = ap.featuresOf({ seg: {}, hearing: { budgetWhen: monthName(1), when: monthName(6) } }); assert.equal(h.budget, "今月・来月");
});

// ---------- 5. 生リードの DOC ----------
await t("生リードの段に DOC の取り込みが出る（統合リードの合計には足さない）", async () => {
  const LD = (await call(A, "POST", "/api/mccall/lists", { name: "試験 DOC から", members: [] })).id;
  await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone) VALUES ($1,'doc','901','株式会社 DOC一号','03-9000-0001'), ($1,'doc','902','株式会社 DOC二号','03-9000-0002')`, [LD]);
  const tr = await call(A, "GET", "/api/mochica/bales/tiers");
  assert.ok(tr.doc, JSON.stringify(tr).slice(0, 300)); assert.equal(tr.doc.n, 2); assert.equal(tr.doc.lists[0].name, "試験 DOC から"); assert.equal(tr.doc.lists[0].n, 2);
});

// ---------- 6. SF 立ち上げ ----------
const LB = (await call(A, "POST", "/api/mccall/lists", { name: "試験 立ち上げ", members: [] })).id;
await call(A, "POST", `/api/mccall/lists/${LB}/from-csv`, { rows: [
  { company: "株式会社 金属加工A", phone: "06-1000-0001", person: "田中", extra: { 業種: "金属加工" } },     // 決まり：製造業 → 製造
  { company: "株式会社 ソフトB", phone: "06-1000-0002", person: "担当", extra: { 業種: "ソフトウェア開発" } },  // 決まり：情報通信業 → IT・通信
  { company: "社会福祉法人 C会", phone: "06-1000-0003", person: "担当", extra: { 業種: "保育" } },          // 決まり：医療，福祉 → 医療・福祉
  { company: "株式会社 なんでもD", phone: "06-1000-0004", person: "担当", extra: { 業種: "よろず屋" } },     // 決まらない → 要確認
  { company: "株式会社 なんでもE", phone: "06-1000-0005", person: "担当", extra: { 業種: "よろず屋" } },     // 同じ言葉 → まとめて直る
  { company: "株式会社 製造F", phone: "06-1000-0006", person: "担当", extra: { 業種: "製造" } },            // 同じ言葉
] });
await call(A, "PATCH", `/api/mccall/lists/${LB}`, { leadSource: "アウトバウンド" });
await q(`UPDATE mc_call_leads SET done=true WHERE list_id=ANY($1)`, [[LA]]);
// ほかのリストの SF に無いリードは、前は「リストにリード元が無い」で対象外だった。2026-12-02 からは「アウトバウンド」で作る側に入るので、
//   この試験（業種の寄せ方を LB の6件で数える）では、取引先に結びつけ済みにして対象から外す
await q(`UPDATE mc_call_leads SET sf_acct_id='001000000000SKP' WHERE list_id <> $1 AND sf_acct_id IS NULL AND (sf_lead_id IS NULL OR sf_lead_id !~ '^00Q')`, [LB]);
await sleep(800);
let plan;
await t("試し：業種を決まりで寄せる（製造・IT・通信・医療・福祉）。寄せられない「よろず屋」は要確認に言葉ごとにまとまる。SF には書かない", async () => {
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan?fresh=1");
  const ind = Object.fromEntries((plan.samples.create || []).map((r) => [r.company, r.fields.Industry]));
  assert.equal(plan.count.create, 4, JSON.stringify(plan.count)); assert.equal(plan.count.need_industry, 2);
  assert.equal(ind["株式会社 金属加工A"], "製造"); assert.equal(ind["株式会社 ソフトB"], "IT・通信"); assert.equal(ind["社会福祉法人 C会"], "医療・福祉"); assert.equal(ind["株式会社 製造F"], "製造");
  assert.equal(plan.needIndustry.length, 1); assert.equal(plan.needIndustry[0].word, "よろず屋"); assert.equal(plan.needIndustry[0].n, 2);
  assert.ok(plan.indBy["決まりで寄せた"] === 3 && plan.indBy["同じ言葉"] === 1, JSON.stringify(plan.indBy));
  for (const r of plan.samples.create) assert.equal(r.fields.RecordTypeId, "012000000000MOC", "レコードタイプは必ず Mochica（リード）");
  assert.equal(FAKE.calls.create, 0); assert.equal(plan.launch.on, false);
});
await t("要確認を言葉ごとに直すと、同じ言葉の2件がまとめて「作る」になる。選択肢に無い業種は断る", async () => {
  await assert.rejects(call(A, "POST", "/api/mccall/sf-launch/fix", { items: [{ word: "よろず屋", industry: "宇宙" }] }), /選択肢に無い/);
  await call(A, "POST", "/api/mccall/sf-launch/fix", { items: [{ word: "よろず屋", industry: "サービス" }] });
  plan = await call(A, "GET", "/api/mccall/sf-launch/plan");
  assert.equal(plan.count.create, 6, JSON.stringify(plan.count)); assert.ok(!plan.count.need_industry); assert.equal(plan.indBy["人が決めた"], 2);
  await assert.rejects(call(I, "GET", "/api/mccall/sf-launch/plan"), /403/, "管理者だけ");
});
await t("実行：MCCALL_SF_LAUNCH=1 でなければ断る。有効にすると、上限の件数だけ1件ずつ作り、進み具合と結果が見える", async () => {
  await assert.rejects(call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る", max: 2 }), /403/);
  process.env.MCCALL_SF_LAUNCH = "1"; process.env.MCCALL_SF_LAUNCH_ANYTIME = "1";   // 実行は夜の窓（21時〜朝7時）だけ進む（2026-12-02）。試験は時計に頼らないよう、窓を外す
  await assert.rejects(call(A, "POST", "/api/mccall/sf-launch/run", { max: 2 }), /確認の言葉/);
  const r = await call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る", max: 2 }); assert.equal(r.started, true);
  let s; for (let i = 0; i < 60; i++) { s = await call(A, "GET", "/api/mccall/sf-launch/status"); if (!s.running) break; await sleep(300); }
  assert.equal(s.running, false); assert.equal(s.last.created, 2, JSON.stringify(s.last)); assert.equal(s.last.total, 2); assert.equal(s.last.left, 4); assert.equal(s.last.failed, 0);
  assert.equal(FAKE.calls.create, 2); for (const c of FAKE.created) assert.equal(c.fields.RecordTypeId, "012000000000MOC");
  const linked = +(await q(`SELECT count(*) FROM mc_call_leads WHERE list_id=$1 AND sf_lead_id LIKE '00Q7%'`, [LB])).rows[0].count; assert.equal(linked, 2);
  out.push(`    （1回目：${JSON.stringify({ created: s.last.created, left: s.last.left, calls: s.last.calls, ms: s.last.ms })}）`);
});
await t("途中で止める：止めると、いま作っている1件で止まり、残りは作らない", async () => {
  FAKE.createMs = 400;
  await call(A, "POST", "/api/mccall/sf-launch/run", { confirm: "SF に作る", max: 4 });
  for (let i = 0; i < 40; i++) { const s = await call(A, "GET", "/api/mccall/sf-launch/status"); if (s.cur && s.cur.created >= 1) break; await sleep(100); }
  const st = await call(A, "POST", "/api/mccall/sf-launch/stop", {}); assert.equal(st.stopping, true);
  let s; for (let i = 0; i < 60; i++) { s = await call(A, "GET", "/api/mccall/sf-launch/status"); if (!s.running) break; await sleep(200); }
  assert.equal(s.last.stopped, true, JSON.stringify(s.last)); assert.ok(s.last.created >= 1 && s.last.created < 4, JSON.stringify(s.last));
  out.push(`    （止めたとき：作った ${s.last.created}件・${s.last.phase}）`);
  delete process.env.MCCALL_SF_LAUNCH; delete process.env.MCCALL_SF_LAUNCH_ANYTIME; FAKE.createMs = 0;
});

// ---------- 7. インテント：求人媒体（マイナビ）の企業ページ（2026-11-30 Item 14）。外にはつながない（読み取りは偽物を渡す） ----------
//   ほかの試験の数え方を変えないよう、いちばん最後に、別のリストで行う
const MED = await import(pathToFileURL(path.join(ROOT, "server", "mcintent_media.js")).href);
const fakeMedia = (gy, planned, pay) => ({ kind: "マイナビ", sourceGradYear: gy, isPreviousCycle: false,
  hiring: [{ year: 2025, hired: 4, left: 2, retention: 50 }, { year: 2024, hired: 6, left: 2, retention: 66.7 }, { year: 2023, hired: 9, left: 1, retention: 88.9 }],
  planned: { value: planned, text: `${planned}名` }, plannedBreakdown: "", target: "", selection: "", documents: "", contactChannels: [], briefing: "", entryRoute: { opsScore: 0 },
  quotes: [{ label: "初任給", value: `大卒 月給${pay}円` }] });
await t("インテント（マイナビ）：採用データがクエリ付きに転送されたら、パス形式の同じ面を読む。終了ページに着いたら読めなかった扱い。Crawl-delay は120秒まで待つ", async () => {
  const seen = [];
  const get = async (u, o) => {
    seen.push([u, o.maxCrawlDelayMs]);
    if (/outline\.html$/.test(u)) return { html: "<table><tr><th>募集人数</th><td>12名</td></tr><tr><th>従業員数</th><td>250名</td></tr></table>", finalUrl: u };
    if (/employment\.html$/.test(u)) return { finalUrl: "https://job.mynavi.jp/27/pc/corpinfo/displayEmployment/index?corpId=555&recruitingCourseId=27001", blocked: true, error: "robots-disallow" };
    return { html: "<table><tr><th>初任給</th><td>大卒 月給250,000円</td></tr></table>", finalUrl: u };
  };
  const r = await MED.fetchMediaSnapshot("https://job.mynavi.jp/27/pc/search/corp555/outline.html", undefined, { get });
  assert.deepEqual(seen.map((x) => x[0]), ["https://job.mynavi.jp/27/pc/search/corp555/outline.html", "https://job.mynavi.jp/27/pc/search/corp555/employment.html",
    "https://job.mynavi.jp/27/pc/search/corp555/recruiting_course27001/recruiting_course.html"]);
  assert.ok(seen.every((x) => x[1] >= 120e3), "マイナビの Crawl-delay（120秒）を待って読む");
  assert.equal(r.media.planned.value, 12); assert.ok(r.media.quotes.some((x) => x.label === "初任給")); assert.equal(r.outline.employees.value, 250);
  const fin = await MED.fetchMediaSnapshot("https://job.mynavi.jp/26/pc/search/corp9/outline.html", undefined, { get: async () => ({ html: "<p>終了</p>", finalUrl: "https://job.mynavi.jp/finish/2026/finish26.html" }) });
  assert.ok(fin.error && !fin.media, JSON.stringify(fin));
  assert.ok((await MED.fetchMediaSnapshot("https://www.example.co.jp/", undefined, { get })).error, "媒体の企業ページでない URL は読まない");
});
await t("インテント（マイナビ）：今日の100件→手持ちの順に読み、前年の計画未達などを起こす。2回目は前回の控えと比べる。切り口・充足率に出る", async () => {
  const LM = (await call(A, "POST", "/api/mccall/lists", { name: "試験 マイナビ", members: [] })).id;
  await call(A, "POST", `/api/mccall/lists/${LM}/from-csv`, { rows: ["株式会社 媒体甲", "株式会社 媒体乙", "株式会社 媒体丙"].map((company, i) => ({ company, phone: `03-3${pad(i, 3)}-${pad(i + 2000, 4)}`, person: "担当" })) });
  await sleep(1500);
  // 会社名の鍵（seg.ckey）は取り込みのあとの seg の作り直しで入る（本番は取り込み・夜の処理で入る）
  await (await import(pathToFileURL(path.join(ROOT, "server", "mccall.js")).href)).refreshSeg(LM);
  const L = (await q(`SELECT id, company, seg->>'ckey' AS ck FROM mc_call_leads WHERE list_id=$1 ORDER BY id`, [LM])).rows;
  assert.equal(L.length, 3); assert.ok(L.every((r) => r.ck), JSON.stringify(L));
  // マイナビの調べ：甲・乙は企業ページが分かっている。丙は企業ページの形でない URL（読まない）
  for (const [i, url] of [[0, "https://job.mynavi.jp/27/pc/search/corp501/outline.html"], [1, "https://job.mynavi.jp/27/pc/search/corp502/outline.html"], [2, "https://job.mynavi.jp/27/pc/search/query.html"]])
    await q(`INSERT INTO mc_mynavi (ckey, company, data) VALUES ($1,$2,$3) ON CONFLICT (ckey) DO UPDATE SET data=$3`, [L[i].ck, L[i].company, JSON.stringify({ status: "listed", url, industry: "製造業" })]);
  // 甲は手持ち、乙は今日の100件（BALES の行）
  await q(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
  await q(`CREATE TABLE IF NOT EXISTS mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, info JSONB, made_at TIMESTAMPTZ DEFAULT now(), ext JSONB, PRIMARY KEY (list_key, owner_key, day))`);
  await q(`UPDATE mc_call_leads SET src='bales', src_key=$2 WHERE id=$1`, [L[0].id, "試験表|r0"]); await q(`UPDATE mc_call_leads SET src='bales', src_key=$2 WHERE id=$1`, [L[1].id, "試験表|r1"]);
  await q(`INSERT INTO mochica_bales_hold (list_key, row_key) VALUES ('試験表','r0') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys) VALUES ('試験表','mori',$1,'["r1"]') ON CONFLICT DO NOTHING`, [new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)]);
  const prio = await IT.priorityCkeys();
  assert.equal(prio.get(L[1].ck), 2, "今日の100件"); assert.equal(prio.get(L[0].ck), 1, "手持ち"); assert.equal(prio.get(L[2].ck), undefined);
  const mq = await IT.buildMediaQueue();
  assert.deepEqual(mq.filter((x) => L.some((l) => l.ck === x.ckey)).map((x) => x.ckey), [L[1].ck, L[0].ck], "今日の100件 → 手持ちの順。企業ページの形でない URL は読まない");
  // 1回目：27卒の面（前年の採用の失敗が3つ立つ）。乙は読めなかった
  const t0 = new Date(Date.now() - 40 * 864e5).toISOString();
  const r1 = await IT.observeMedia(mq.find((x) => x.ckey === L[0].ck), { at: t0, fetchMedia: async () => ({ media: fakeMedia(2027, 10, 230000), url: "https://job.mynavi.jp/27/pc/search/corp501/outline.html", outline: null }) });
  assert.ok(r1.ok && r1.first, JSON.stringify(r1)); assert.deepEqual(r1.kinds.sort(), ["earlyTurnover", "hireDowntrend", "planOverActual"]);
  const r0 = await IT.observeMedia(mq.find((x) => x.ckey === L[1].ck), { fetchMedia: async () => ({ error: "http-503" }) });
  assert.equal(r0.ok, false); assert.equal((await q(`SELECT fail_count FROM mc_intent_media WHERE ckey=$1`, [L[1].ck])).rows[0].fail_count, 1);
  // 2回目：28卒の面で募集人数が倍（前回の控えの 27卒と比べて「卒年面の募集人数が増えた」）
  const r2 = await IT.observeMedia(mq.find((x) => x.ckey === L[0].ck), { fetchMedia: async () => ({ media: fakeMedia(2028, 20, 250000), url: "https://job.mynavi.jp/28/pc/search/corp501/outline.html", outline: null }) });
  assert.ok(r2.ok && r2.changed && !r2.first, JSON.stringify(r2)); assert.ok(r2.kinds.includes("faceHeadcountUp"), JSON.stringify(r2.kinds));
  const st = (await q(`SELECT state FROM mc_intent_media WHERE ckey=$1`, [L[0].ck])).rows[0].state;
  assert.deepEqual(Object.keys(st.faces).sort(), ["27", "28"], "卒年面の履歴を持ち越す"); assert.ok(!JSON.stringify(st).includes("<"), "ページの本文（HTML）は持たない");
  assert.ok(!(await IT.buildMediaQueue()).some((x) => x.ckey === L[0].ck), "読めた会社は30日読まない");
  // 夜の作り直し（refreshXd）で印になる
  const { refreshXd } = await import(pathToFileURL(path.join(ROOT, "server", "mcxdata.js")).href);
  await refreshXd({ leadIds: L.map((l) => l.id) });
  const xs = (await q(`SELECT xd FROM mc_call_leads WHERE id = ANY($1::int[]) ORDER BY id`, [L.map((l) => l.id)])).rows.map((r) => r.xd || {});
  assert.equal(xs[0].intent, "窓が開いている", JSON.stringify(xs[0])); assert.ok(xs[0].intentScore >= 70);
  assert.deepEqual(xs[0].intentTr, ["前年の採用が失敗した", "採用計画が急拡大した"]); assert.ok(xs[0].intentWhy && xs[0].intentTalk, JSON.stringify(xs[0]));
  assert.equal(xs[1].intent, IT.INTENT_UNREAD); assert.equal(xs[2].intent, IT.INTENT_UNREAD);
  // 切り口：インテント＝窓が開いている・トリガー＝前年の採用が失敗した で絞れる
  const a = await call(A, "POST", "/api/mccall/cuts", { filters: { inc: { intent: ["窓が開いている"], trigger: ["前年の採用が失敗した"] } } });
  assert.ok(a.rows.some((r) => r.id === L[0].id), JSON.stringify(a).slice(0, 300));
  // 充足率：甲のインテント・トリガーは「分かっている」。乙・丙は未確認（乙はマイナビが分かっているので「自動で調べ中」）
  const fs1 = await call(A, "GET", "/api/mccall/fill/stats?scope=all&fresh=1");
  const lr = fs1.lists.find((x) => x.id === LM); assert.ok(lr, JSON.stringify(fs1.lists.map((x) => x.id)));
  assert.equal(lr.by.intent[0], 1, JSON.stringify(lr.by.intent)); assert.equal(lr.by.trigger[0], 1, JSON.stringify(lr.by.trigger));
  assert.equal(lr.by.intent[2] + lr.by.intent[3], 2, JSON.stringify(lr.by.intent));
  const s = await call(A, "GET", "/api/mccall/intent/state");
  assert.equal(s.media.companies, 2); assert.equal(s.media.read, 1); assert.equal(s.media.on, false, "試験では裏の巡回を止めている"); assert.equal(s.find.on, false, "お金のかかる材料探しは既定で止めている");
  out.push(`    （マイナビ：甲 ${xs[0].intentScore}点・${xs[0].intentTr.join("／")}・充足率のインテント ${JSON.stringify(lr.by.intent)}）`);
});

console.log = quiet;
console.log(out.join("\n"));
console.log(`\nSF に聞いた回数：リードの項目 ${FAKE.calls.lead}回・索引（リード ${FAKE.calls.idxLead}・取引先 ${FAKE.calls.idxAcct}）・作る ${FAKE.calls.create}回／会社のサイト ${SITE.hits.length}回`);
console.log(failed ? `${failed} 件 失敗（通った ${n} 件）` : `すべて通りました（通った ${n} 件）`);
await pool.end().catch(() => {}); for (let i = 0; i < SITE_KEYS.length; i++) SITE[`srv${i}`].close();
process.exit(failed ? 1 : 0);
