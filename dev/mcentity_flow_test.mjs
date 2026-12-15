// 会社データの正規化（法人番号の取り込み mchoujin.js ＋ 法人・事業所・電話の持ち主・関係 mcentity.js）の流れの試験（2026-12-14）：本物のサーバーと PGlite で通す
//   確かめること：表ができる／昼（窓の外）は動かない・管理者以外は 403／国税庁の全件データ（作り物の zip）から、うちの社名に合う法人だけを残す／
//   段階1の行の番号が揃うまで待つ／force で組み立てる／法人番号で同定・同じ法人の支店は1つの法人の別の事業所／1番号は1法人だけ（一意の制約）／
//   架電の記録の「番号違い」・行の数と新しさで持ち主を決め、持ち主でない行は消さずに外した記録へ／決めきれない番号は候補を残す／
//   持株会社・合併の承継の関係／2回目は番号を引き継ぎ、手で確かめた関係は消さない／段階2の表と読み先は変えない／check=normalize と道具
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcentity_flow_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { Readable } from "node:stream";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.MCENTITY_TEST_PORT || 8487), PG_PORT = PORT + 10000;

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
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_|^MC_MEDIA/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
const jstMin = () => { const j = new Date(Date.now() + 9 * 3600e3); return j.getUTCHours() * 60 + j.getUTCMinutes(); };
const hm = (m) => { m = ((m % 1440) + 1440) % 1440; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_QUALITY_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0", MC_MEDIA_OFF: "1",
  MCCALL_NIGHT_START: hm(jstMin() + 240), MCCALL_NIGHT_END: hm(jstMin() + 300),   // 昼（窓の外）にしておく
});

let n = 0, failed = 0;
async function t(name, fn) { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 5).join("\n    ")}`); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, step = 300) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } };

const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch { console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`); process.exit(2); }
const db = await PGlite.create();
await new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 }).start();
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = () => {}; console.warn = () => {}; console.error = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await sleep(500); }
await sleep(3000);
console.log = quiet.log; console.error = quiet.error;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => Promise.race([pool.query(s, p), new Promise((_, rej) => setTimeout(() => rej(new Error("SQL が20秒で返りません: " + String(s).slice(0, 80))), 20000))]);
const jar = {};
async function call(who, method, url, body, { ok = true } = {}) {
  const r = await realFetch(base + url, { signal: AbortSignal.timeout(30000), method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
const soft = (who, method, url, body) => call(who, method, url, body, { ok: false });
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");


// ---------- データを仕込む ----------
const LK = "bales:正規化の試験";
const ROWS = [
  ["r1", "株式会社山田製作所", "03-3201-1111", "https://www.yamada-ss.co.jp/", "東京都千代田区丸の内1-1"],
  ["r2", "山田製作所", "03-3201-1111", "", ""],                              // 法人格なし・同じ電話 → 同じ法人
  ["r3", "株式会社山田製作所 大阪支店", "06-6201-2222", "", "大阪府大阪市北区梅田1-1"],   // 同じ法人の別の事業所
  ["r4", "株式会社青空商事", "03-3201-3333", "", "東京都港区"],
  ["r5", "青空商事株式会社", "03-3201-3333", "", ""],
  ["r6", "株式会社みどり物産", "03-3201-3333", "", ""],                     // 行の数で青空商事が持ち主 → みどり物産の行から外す
  ["r7", "株式会社北山", "03-3201-4444", "", ""],                           // MOCHICALL の架電の記録で「番号違い」
  ["r8", "株式会社南川", "03-3201-4444", "", ""],
  ["r9", "株式会社東山", "03-3201-6666", "", ""],                           // 差がつかない → 決めきれない
  ["r10", "株式会社西山", "03-3201-6666", "", ""],
  ["r11", "株式会社ミナトホールディングス", "03-3201-5555", "https://minato.co.jp/", ""],
  ["r12", "株式会社ミナト", "03-3201-5555", "https://www.minato.co.jp/", ""],   // グループの代表番号 → 持株会社
  ["r13", "株式会社旧名商事", "03-3201-9991", "", ""],
  ["r14", "株式会社新名商事", "03-3201-9992", "", ""],                       // 合併の承継（法人番号データ）
];
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, count, total, got) VALUES ($1,'正規化の試験','bales','done', now(), $2, $2, $2)`, [LK, ROWS.length]);
for (const [k, co, tel, url, addr] of ROWS) await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3::jsonb, (SELECT run_at FROM mochica_bales_lists WHERE list_key=$1))`, [LK, k, JSON.stringify({ companyName: co, companyTel1: tel, companyUrl: url, companyAddress: addr })]);
await until(async () => (await q(`SELECT to_regclass('mc_call_leads') AS a, to_regclass('mc_call_lists') AS b`)).rows[0].b, 60000); await sleep(2000);
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('正規化の試験', $1) RETURNING id`, [[A, U]])).rows[0].id;
const ids = {};
for (const [k, co] of ROWS) ids[k] = (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, seg) VALUES ($1,'bales',$2,$3,'0300000000','{}','{}') RETURNING id`, [L1, `${LK}|${k}`, co])).rows[0].id;
await q(`INSERT INTO mc_call_logs (lead_id, list_id, phone, outcome, memo) VALUES ($1, $2, '03-3201-4444', 'ng', '番号違いでした（別の会社につながる）')`, [ids.r7, L1]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, phone, outcome, memo, undone) VALUES ($1, $2, '03-3201-5555', 'ng', '番号違い', true)`, [ids.r12, L1]);   // 取り消した記録は見ない

// 国税庁の全件データの作り物（zip・deflate・データ記述子つき。本物と同じ列）。うちの社名に合わない法人も 1,200 件まぜる
const csvLine = (f) => f.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",");
const HREC = ({ no, name, kind = "301", pref, city, close = "", cause = "", succ = "", kana = "" }) => { const f = new Array(30).fill(""); Object.assign(f, { 0: "1", 1: no, 2: "01", 4: "2026-11-30", 6: name, 8: kind, 9: pref, 10: city, 11: "1-1", 18: close, 19: cause, 20: succ, 28: kana, 29: "0" }); return csvLine(f); };
const HJ = [
  { no: "3000000000001", name: "株式会社山田製作所", pref: "東京都", city: "千代田区" },
  { no: "3000000000002", name: "株式会社山田製作所", pref: "北海道", city: "札幌市中央区" },   // 同じ名前の別の法人（ほかの県）
  { no: "3000000000003", name: "株式会社青空商事", pref: "東京都", city: "港区" },
  { no: "3000000000004", name: "株式会社ミナトホールディングス", pref: "東京都", city: "港区" },
  { no: "3000000000005", name: "株式会社ミナト", pref: "東京都", city: "港区" },
  { no: "3000000000006", name: "株式会社旧名商事", pref: "東京都", city: "新宿区", close: "2024-04-01", cause: "11", succ: "3000000000007" },
  { no: "3000000000007", name: "株式会社新名商事", pref: "東京都", city: "新宿区" },
];
const fakeZip = () => {
  const lines = [...HJ.map(HREC)]; for (let i = 0; i < 1200; i++) lines.push(HREC({ no: String(4000000000000 + i), name: `株式会社関係の無い会社${i}`, pref: "沖縄県", city: "那覇市" }));
  const body = zlib.deflateRawSync(Buffer.from(lines.join("\r\n") + "\r\n", "utf8")), name = Buffer.from("00_zenkoku_all_test.csv");
  const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(name.length, 26);
  const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0);
  const all = Buffer.concat([h, name, body, dd, Buffer.from("PK\x03\x04 2つ目（.asc）は読まない")]);
  return async () => ({ stream: Readable.from([all.subarray(0, 50), all.subarray(50)]), file: "00_zenkoku_all_test.zip", fileNo: "1", size: all.length });
};

const E = await import(pathToFileURL(path.join(ROOT, "server", "mcentity.js")).href);
const HJM = await import(pathToFileURL(path.join(ROOT, "server", "mchoujin.js")).href);
const C = await import(pathToFileURL(path.join(ROOT, "server", "mccompany.js")).href);
const CL = await import(pathToFileURL(path.join(ROOT, "server", "mccompanylink.js")).href);
const RID = await import(pathToFileURL(path.join(ROOT, "server", "mcrowid.js")).href);
const rowId = async (k) => (await q(`SELECT id::text AS id FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [LK, k])).rows[0].id;
const corpOfRow = async (k) => (await q(`SELECT s.corp_id::text AS c, s.id::text AS s, s.kind, s.label, c.corp_no FROM mc_site_row sr JOIN mc_site s ON s.id = sr.site_id JOIN mc_corp c ON c.id = s.corp_id WHERE sr.row_id = $1`, [await rowId(k)])).rows[0] || null;
const ownerOf = async (tel) => (await q(`SELECT s.corp_id::text AS c, p.how FROM mc_phone p JOIN mc_site s ON s.id = p.site_id WHERE p.tel = $1`, [tel])).rows[0] || null;
const stepAll = async () => { let r; for (let i = 0; i < 30; i++) { r = await E.entityStep({ force: true }); if (r.done || !/いま動いています/.test(r.note)) return r; await sleep(300); } return r; };

await t("表ができる・まだ組み立てていなければ check は ok でない／昼は動かない・管理者以外は 403", async () => {
  const r = await call(A, "GET", "/api/mccall/normalize?check=1"); assert.equal(r.check.ok, false); assert.match(r.check.note, /まだ組み立てていません/);
  const t1 = (await q(`SELECT to_regclass('mc_corp') a, to_regclass('mc_site') b, to_regclass('mc_site_row') c, to_regclass('mc_phone') d, to_regclass('mc_phone_drop') e, to_regclass('mc_phone_open') f, to_regclass('mc_corp_rel') g, to_regclass('mc_houjin') h`)).rows[0];
  for (const [k, v] of Object.entries(t1)) assert.ok(v, `表 ${k} がある`);
  assert.ok(r.check.external.edinet && r.check.external.gbizinfo);
  assert.equal((await soft(U, "GET", "/api/mccall/normalize?check=1")).status, 403);
  assert.equal((await soft(U, "POST", "/api/mccall/houjin/import")).status, 403);
  assert.equal((await soft(A, "POST", "/api/mccall/normalize/step")).status, 409);
  assert.equal((await soft(A, "POST", "/api/mccall/houjin/import")).status, 409);
  assert.equal((await E.entityStep({})).done, false);
  assert.equal((await HJM.importHoujin({ open: fakeZip() })).done, false, "昼は取り込まない");
  const h = await call(A, "GET", "/api/mccall/houjin"); assert.equal(h.needImport, true);
});
await t("国税庁の全件データ：うちの社名に合う法人だけを残す（同じ名前のほかの県の法人も残す・関係の無い法人は捨てる）", async () => {
  const r = await HJM.importHoujin({ force: true, open: fakeZip() }); assert.equal(r.done, true, r.note);
  const nos = (await q(`SELECT no FROM mc_houjin ORDER BY no`)).rows.map((x) => x.no);
  assert.deepEqual(nos, HJ.map((x) => x.no).sort());
  const m = await HJM.houjinMeta(); assert.ok(m && m.madeAt); assert.equal(m.read, HJ.length + 1200);
  assert.equal((await call(A, "GET", "/api/mccall/houjin")).needImport, false);
  const bad = await HJM.importHoujin({ force: true, open: async () => ({ stream: Readable.from([Buffer.from("not a zip at all, 30 bytes or more....")]), file: "x", fileNo: "1", size: 1 }) });
  assert.equal(bad.done, false); assert.equal((await q(`SELECT count(*)::int n FROM mc_houjin`)).rows[0].n, HJ.length, "壊れたデータでは置き換えない");
});
await t("段階1の行の番号が揃うまでは待つ", async () => {
  const r = await E.entityStep({ force: true }); assert.equal(r.done, false); assert.match(r.note, /行の番号/);
});
let stage2Before = null;
await t("段階1・段階2を済ませてから force で組み立てる（段階2の表と読み先は変えない）", async () => {
  let r; for (let i = 0; i < 40; i++) { r = await RID.rowIdStep({ force: true, maxMs: 5000 }); if (r.done) break; }
  assert.equal(r.done, true, `段階1が終わりません：${r.note}`);
  for (let i = 0; i < 30; i++) { r = await C.companyStep({ force: true, maxMs: 20e3 }); if (r.done) break; await sleep(300); }
  assert.equal(r.done, true, r.note);
  stage2Before = (await q(`SELECT (SELECT count(*) FROM mc_company)::int a, (SELECT count(*) FROM mc_company_row)::int b, (SELECT count(*) FROM mc_company_rel)::int c, (SELECT md5(string_agg(row_id::text || ':' || company_id::text, ',' ORDER BY row_id)) FROM mc_company_row) d`)).rows[0];
  const s = await stepAll(); assert.equal(s.done, true, s.note);
  const after = (await q(`SELECT (SELECT count(*) FROM mc_company)::int a, (SELECT count(*) FROM mc_company_row)::int b, (SELECT count(*) FROM mc_company_rel)::int c, (SELECT md5(string_agg(row_id::text || ':' || company_id::text, ',' ORDER BY row_id)) FROM mc_company_row) d`)).rows[0];
  assert.deepEqual(after, stage2Before); assert.equal(CL.companyReadMode(), "uni");
});
await t("法人番号で同定し、同じ法人の行・支店は1つの法人の別の事業所（住所で同じ名前の別の法人と見分ける）", async () => {
  const [a, b, c] = [await corpOfRow("r1"), await corpOfRow("r2"), await corpOfRow("r3")];
  assert.equal(a.corp_no, "3000000000001"); assert.equal(a.c, b.c); assert.equal(a.c, c.c);
  assert.equal(a.s, b.s); assert.notEqual(a.s, c.s); assert.equal(c.kind, "支店"); assert.equal(c.label, "大阪支店");
  assert.equal((await ownerOf("0662012222")).c, a.c);
  const [x, y] = [await corpOfRow("r4"), await corpOfRow("r5")]; assert.equal(x.c, y.c); assert.equal(x.corp_no, "3000000000003");
});
await t("1番号は1法人だけ（mc_phone の主キー）。持ち主でない行は消さずに外した記録へ・決めきれない番号は候補を残す", async () => {
  const many = (await q(`SELECT count(*)::int n FROM (SELECT p.tel FROM mc_phone p JOIN mc_site s ON s.id = p.site_id GROUP BY p.tel HAVING count(DISTINCT s.corp_id) > 1) z`)).rows[0].n; assert.equal(many, 0);
  const o1 = await ownerOf("0332013333"); assert.equal(o1.c, (await corpOfRow("r4")).c); assert.equal(o1.how, "rows");
  const d = (await q(`SELECT why, owner_corp::text AS o FROM mc_phone_drop WHERE row_id = $1 AND tel = '0332013333'`, [await rowId("r6")])).rows[0];
  assert.ok(d, "みどり物産の行から外した記録"); assert.equal(d.o, o1.c);
  assert.ok((await q(`SELECT 1 FROM mochica_bales_rows WHERE id = $1 AND data->>'companyTel1' = '03-3201-3333'`, [await rowId("r6")])).rows.length, "行のデータは消さない");
  const o2 = await ownerOf("0332014444"); assert.equal(o2.c, (await corpOfRow("r8")).c); assert.equal(o2.how, "callresult", "架電の記録の「番号違い」");
  const o3 = await ownerOf("0332015555"); assert.equal(o3.c, (await corpOfRow("r11")).c); assert.equal(o3.how, "group", "取り消した番号違いは見ない・代表番号は持株会社");
  const op = (await q(`SELECT corps, why FROM mc_phone_open WHERE tel = '0332016666'`)).rows[0]; assert.ok(op); assert.equal(op.corps.length, 2); assert.match(op.why, /根拠が足りない/);
  assert.equal(await ownerOf("0332016666"), null);
});
await t("法人どうしの関係：持株会社（向き 親→子）・合併の承継（法人番号データ）", async () => {
  const hd = (await corpOfRow("r11")).c, sub = (await corpOfRow("r12")).c;
  const r = (await q(`SELECT kind, src FROM mc_corp_rel WHERE parent = $1 AND child = $2`, [hd, sub])).rows; assert.ok(r.some((x) => x.kind === "holding"), JSON.stringify(r));
  const oldc = (await corpOfRow("r13")).c, newc = (await corpOfRow("r14")).c;
  const s = (await q(`SELECT kind, src FROM mc_corp_rel WHERE parent = $1 AND child = $2`, [newc, oldc])).rows[0]; assert.deepEqual(s, { kind: "successor", src: "houjin" });
});
await t("check=normalize の数字（法人番号の割合・番号の共有の前後・持ち主・事業所・関係・会社数の前後・ルールの要約）", async () => {
  const c = (await call(A, "GET", "/api/mccall/normalize?check=1")).check;
  assert.equal(c.ok, true); const L = c.last;
  assert.equal(L.rows, ROWS.length); assert.ok(L.corps.withNo >= 6); assert.ok(L.corps.withNoPct > 0); assert.equal(L.corps.before, stage2Before.a);
  assert.equal(L.phonesShared.contestedBefore, 4); assert.equal(L.phonesShared.decided, 3); assert.equal(L.phonesShared.open, 1); assert.ok(L.phonesShared.oldShared >= 1);
  assert.equal(L.evidence.negFromCallLogs, 1);
  assert.ok(L.sites.total >= L.corps.after + 1); assert.ok(L.relations.byKind["持株会社と子会社"] >= 1); assert.ok(L.relations.bySrc["法人番号データ"] >= 1);
  assert.ok(L.rules.length >= 6); assert.ok(L.houjinFile && L.houjinFile.read);
  assert.equal(c.live.phones_on_many_corps, 0); assert.equal(c.live.rows_without_site, 0); assert.equal(c.live.phones_open, 1);
});
await t("2回目：法人と事業所の番号を引き継ぎ、手で確かめた関係（manual）は消さない", async () => {
  const before = {}; for (const [k] of ROWS) before[k] = await corpOfRow(k);
  const a = (await corpOfRow("r9")).c, b = (await corpOfRow("r10")).c;
  await q(`INSERT INTO mc_corp_rel (parent, child, kind, src, conf) VALUES ($1, $2, 'alliance', 'manual', 1)`, [a, b]);
  const s = await stepAll(); assert.equal(s.done, true, s.note);
  for (const [k] of ROWS) { const x = await corpOfRow(k); assert.equal(x.c, before[k].c, `${k} の法人の番号`); assert.equal(x.s, before[k].s, `${k} の事業所の番号`); }
  assert.ok((await q(`SELECT 1 FROM mc_corp_rel WHERE parent=$1 AND child=$2 AND src='manual'`, [a, b])).rows.length);
  assert.equal((await q(`SELECT count(*)::int n FROM mc_corp WHERE corp_no IS NOT NULL GROUP BY corp_no HAVING count(*) > 1`)).rows.length, 0, "法人番号は一意");
});
await t("道具：check=normalize（管理者だけ）", async () => {
  const S = await import(pathToFileURL(path.join(ROOT, "server", "mcshobomcp.js")).href);
  const r = await S.shoboMcpCall("mochicall_rebuild_check", { check: "normalize" }, { user: A, isAdmin: true });
  assert.equal(r.ok, true); assert.ok(r.check.last && r.check.last.phonesShared); assert.equal(r.check.ok, true);
  await assert.rejects(() => S.shoboMcpCall("mochicall_rebuild_check", { check: "normalize" }, { user: U }), /管理者/);
  const def = S.SHOBO_TOOLS.find((x) => x.name === "mochicall_rebuild_check");
  assert.ok(def.inputSchema.properties.check.enum.includes("normalize"));
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
