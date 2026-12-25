// 会社データの正規化（法人番号の取り込み mchoujin.js ＋ 法人・事業所・電話の持ち主・関係 mcentity.js）の流れの試験（2026-12-14）：本物のサーバーと PGlite で通す
//   確かめること：表ができる／昼（窓の外）は動かない・管理者以外は 403／国税庁の全件データ（作り物の zip）から、うちの社名に合う法人だけを残す／
//   段階1の行の番号が揃うまで待つ／force で組み立てる／法人番号で同定・同じ法人の支店は1つの法人の別の事業所／1番号は1法人だけ（一意の制約）／
//   架電の記録の「番号違い」・行の数と新しさで持ち主を決め、持ち主でない行は消さずに外した記録へ／決めきれない番号は候補を残す／
//   持株会社・合併の承継の関係／2回目は番号を引き継ぎ、手で確かめた関係は消さない／段階2の表と読み先は変えない／check=normalize と道具
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcentity_flow_test.mjs
import { readFileSync } from "node:fs";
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
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" }, OTHER = { email: "other@test.local", name: "試験 ほかの人" };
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
for (const u of [ADMIN, USER, OTHER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email, O = OTHER.email;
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
  { no: "3000000000013", name: "有限会社青空商事", pref: "東京都", city: "港区", drop: true },   // 法人格が違うので選ばれない → 残さない
  { no: "3000000000023", name: "株式会社青空商事", pref: "沖縄県", city: "那覇市", drop: true },   // 所在地・市外局番の県が違うので選ばれない → 残さない
  { no: "3000000000004", name: "株式会社ミナトホールディングス", pref: "東京都", city: "港区" },
  { no: "3000000000005", name: "株式会社ミナト", pref: "東京都", city: "港区" },
  { no: "3000000000006", name: "株式会社旧名商事", pref: "東京都", city: "新宿区", close: "2024-04-01", cause: "11", succ: "3000000000007" },
  { no: "3000000000007", name: "株式会社新名商事", pref: "東京都", city: "新宿区" },
];
const KEEP = HJ.filter((x) => !x.drop).map((x) => x.no).sort();
const fakeZip = () => {
  const lines = [...HJ.map(HREC)]; for (let i = 0; i < 1200; i++) lines.push(HREC({ no: String(4000000000000 + i), name: `株式会社関係の無い会社${i}`, pref: "沖縄県", city: "那覇市" }));
  const body = zlib.deflateRawSync(Buffer.from(lines.join("\r\n") + "\r\n", "utf8")), name = Buffer.from("00_zenkoku_all_test.csv");
  const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0808, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(name.length, 26);
  const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0);
  const all = Buffer.concat([h, name, body, dd, Buffer.from("PK\x03\x04 2つ目（.asc）は読まない")]);
  return async () => ({ stream: Readable.from([all.subarray(0, 50), all.subarray(50)]), file: "00_zenkoku_all_test.zip", fileNo: "1", size: all.length });
};

// 目次（中央ディレクトリ）つきの zip（1ファイル）
const zipOf = (name, text) => { const nb = Buffer.from(name), d = zlib.deflateRawSync(Buffer.from(text, "utf8")), h = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt16LE(nb.length, 26);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(Buffer.byteLength(text), 24); c.writeUInt16LE(nb.length, 28);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + nb.length, 12); e.writeUInt32LE(30 + nb.length + d.length, 16); return Buffer.concat([h, nb, d, c, nb, e]); };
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
  assert.deepEqual(nos, KEEP);
  const m = await HJM.houjinMeta(); assert.ok(m && m.madeAt); assert.equal(m.read, HJ.length + 1200);
  assert.equal(m.slim.nameHit, HJ.length); assert.equal(m.slim.after, KEEP.length); assert.equal(m.slim.before, 0); assert.equal(m.slim.diff, 0, "しぼっても突き合わせの答えは変わらない");
  assert.equal((await call(A, "GET", "/api/mccall/houjin")).needImport, false);
  const bad = await HJM.importHoujin({ force: true, open: async () => ({ stream: Readable.from([Buffer.from("not a zip at all, 30 bytes or more....")]), file: "x", fileNo: "1", size: 1 }) });
  assert.equal(bad.done, false); assert.equal((await q(`SELECT count(*)::int n FROM mc_houjin`)).rows[0].n, KEEP.length, "壊れたデータでは置き換えない");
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

await t("標本（読むだけ・管理者だけ）：同じ種なら同じ標本・電話番号は出さない・id で引き直せる・読み先を変えたときの見込み", async () => {
  const S = await import("../server/mcshobomcp.js"), call = (a, u = A) => S.shoboMcpCall("mochicall_rebuild_check", { check: "normalize", ...a }, { user: u, isAdmin: u === A });
  for (const kind of ["rows", "open", "rel"]) {
    const r = await call({ sample: kind, seed: "s1", n: 5 }); assert.ok(r.total >= 1 && r.items.length >= 1, kind);
    assert.deepEqual((await call({ sample: kind, seed: "s1", n: 5 })).items, r.items); assert.ok(!/(?<!\d)0\d{9,10}(?!\d)/.test(JSON.stringify(r.items)), "電話番号は出さない");
    const again = await call({ sample: kind, seed: "s1", ids: [r.items[0].id] }); assert.equal(again.items.length, 1); assert.equal(again.items[0].id, r.items[0].id);
    const x = r.items[0]; assert.ok(kind === "rel" ? x.now && x.parent.names.length && x.child : kind === "open" ? x.why && x.others.length >= 2 : x.owner.here.length && x.others.length);
  }
  await q(`CREATE TABLE IF NOT EXISTS mc_owner (k TEXT PRIMARY KEY, cid BIGINT, lk TEXT, rk TEXT, name TEXT NOT NULL, email TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), why TEXT)`);   // 担当の表は起動の少しあとに作られるので、先に同じ形で作っておく
  const d = await call({ sample: "diff" }); for (const k of ["size", "split", "merge", "owner", "leads", "leadCorps"]) assert.ok(d[k] && !d[k].error, k + JSON.stringify(d[k])); assert.ok(d.size.corps > 0 && d.size.stage2 > 0);
  const sh = await call({ sample: "short" }); assert.ok(sh.corps >= 0 && Array.isArray(sh.examples), JSON.stringify(sh));
  await assert.rejects(() => call({ sample: "rows" }, U), /管理者/);
});
await t("取り込みのあとに来た社名は「全国で1つ」と読み違えず、次の取り込みで決まる（いま使っている法人は、しぼっても残る）", async () => {
  await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, count, total, got) VALUES ('bales:あと','あと','bales','done', now(), 1, 1, 1)`);
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ('bales:あと','n1',$1::jsonb,(SELECT run_at FROM mochica_bales_lists WHERE list_key='bales:あと'))`, [JSON.stringify({ companyName: "有限会社青空商事", companyTel1: "03-3201-7777", companyAddress: "東京都港区" })]);
  let r; for (let i = 0; i < 40; i++) { r = await RID.rowIdStep({ force: true, maxMs: 5000 }); if (r.done) break; }
  const no = async () => (await q(`SELECT c.corp_no FROM mochica_bales_rows b JOIN mc_site_row sr ON sr.row_id = b.id JOIN mc_site s ON s.id = sr.site_id JOIN mc_corp c ON c.id = s.corp_id WHERE b.list_key = 'bales:あと'`)).rows[0].corp_no;
  assert.equal((await stepAll()).done, true); assert.equal(await no(), null, "まだ突き合わせていない");
  assert.equal((await call(A, "GET", "/api/mccall/normalize?check=1")).check.last.houjin.new, 1);
  assert.equal((await call(A, "GET", "/api/mccall/houjin")).needImport, true, "新しいリストが入ったら取り込み直す");
  const im = await HJM.importHoujin({ force: true, open: fakeZip() }); assert.equal(im.done, true, im.note);
  const m = await HJM.houjinMeta(); assert.equal(m.slim.before, KEEP.length); assert.equal(m.slim.after, KEEP.length + 1); assert.equal(m.slim.refsMissing, 0);
  assert.equal((await stepAll()).done, true); assert.equal(await no(), "3000000000013");
  const c = (await call(A, "GET", "/api/mccall/normalize?check=1")).check; assert.equal(c.live.corp_no_not_in_houjin, 0); assert.ok(c.last.prevRun && c.last.prevRun.open === 1);
});
await t("決めきれない番号：かける画面に候補が出て、1回の選択で持ち主が決まる・取り消せる・組み立て直しても残る", async () => {
  const all = async (who) => (await call(who, "GET", `/api/mccall/leads/${ids.r9}`)).phoneOpen, D = async (who) => (await all(who)).filter((x) => !x.done), url = `/api/mccall/leads/${ids.r9}/phone-owner`;
  await q(`UPDATE mc_call_leads SET phone = '03-3201-6666' WHERE id = ANY($1)`, [[ids.r9, ids.r10]]);
  const o = (await D(U))[0]; assert.ok(o, "候補が出る"); assert.equal(o.tel, "0332016666"); assert.deepEqual(o.items.map((x) => x.name), ["株式会社東山", "株式会社西山"], "いま開いている会社が先頭"); assert.equal(o.items[0].mine, true); assert.equal(o.items[1].mine, false);
  const west = o.items[1].corp;
  assert.equal((await soft(O, "POST", url, { tel: o.tel, corp: west })).status, 403, "担当でない人は決められない");
  assert.equal((await soft(U, "POST", url, { tel: o.tel, corp: "999999" })).status, 400, "候補に無い会社");
  await q(`INSERT INTO mc_phone_open (tel, corps, why) SELECT '0332019999', corps, why FROM mc_phone_open WHERE tel = $1`, [o.tel]);
  assert.equal((await soft(U, "POST", url, { tel: "0332019999", corp: west })).status, 400, "この会社に無い番号は、担当の会社を開いていても決められない"); await q(`DELETE FROM mc_phone_open WHERE tel = '0332019999'`);
  const p = await call(U, "POST", url, { tel: o.tel, corp: west }); assert.equal(p.name, "株式会社西山"); assert.equal(p.dropped, 1);
  const own = await ownerOf(o.tel); assert.equal(own.c, west); assert.equal(own.how, "person"); assert.deepEqual(await D(U), []); assert.equal((await all(U))[0].done, "株式会社西山", "決めた本人には、開き直しても「元に戻す」が出せる"); assert.deepEqual(await all(A), [], "ほかの人には出さない");
  assert.equal((await q(`SELECT owner_corp::text AS o FROM mc_phone_drop WHERE row_id = $1 AND tel = $2`, [await rowId("r9"), o.tel])).rows[0].o, west);
  assert.equal((await soft(U, "POST", url, { tel: o.tel, corp: west })).status, 409, "もう決まっている");
  await q(`UPDATE mc_phone_pick SET by_email = $1`, [O]); assert.equal((await soft(U, "POST", url, { tel: o.tel, undo: true })).status, 403, "ほかの人の決定は戻せない"); await q(`UPDATE mc_phone_pick SET by_email = $1`, [U]);
  await call(U, "POST", url, { tel: o.tel, undo: true }); assert.equal(await ownerOf(o.tel), null); assert.equal((await D(U)).length, 1, "取り消すと、また聞く");
  assert.equal((await q(`SELECT count(*)::int n FROM mc_phone_drop WHERE tel = $1`, [o.tel])).rows[0].n, 0);
  await call(U, "POST", url, { tel: o.tel, corp: west });
  assert.equal((await stepAll()).done, true);
  const again = await ownerOf(o.tel); assert.equal(again.c, west); assert.equal(again.how, "person"); assert.deepEqual(await D(U), []);
  const c = (await call(A, "GET", "/api/mccall/normalize?check=1")).check; assert.equal(c.live.phones_open, 0); assert.equal(c.live.phones_picked, 1); assert.equal(c.live.phones_on_many_corps, 0); assert.equal(c.last.phonesShared.picksLost, 0); assert.equal(c.last.phonesShared.byHow["電話で確かめた（架電画面）"], 1);
});
await t("組み立てと重なったとき：組み立て中の「戻す」「決める」が組み立てのあとに残る・書いている間は待たせずに断る", async () => {
  const tel = "0332016666", url = `/api/mccall/leads/${ids.r9}/phone-owner`, src = readFileSync(path.join(ROOT, "server", "mcentity.js"), "utf8");
  // 組み立ての途中（番号を配る直前）で止めて、その間に画面から押す
  const sp = (await import(pathToFileURL(path.join(ROOT, "server", "db.js")).href)).dbPool();   // サーバーが使っているつなぎ
  const during = async (fn) => { const real = sp.query; let hit = false; sp.query = async function (sql, ...a) { if (!hit && /nextval\('mc_corp_id_seq'\)|SELECT result FROM mc_rebuild_check WHERE id = 3/.test(String(sql))) { hit = true; await fn(); } return real.call(this, sql, ...a); };
    try { let r; for (let i = 0; i < 30; i++) { r = await E.entityStep({ force: true }); if (r.done) break; await sleep(200); } assert.equal(r.done, true, r.note); assert.ok(hit); } finally { sp.query = real; } };
  const west = (await ownerOf(tel)).c;
  await during(() => call(U, "POST", url, { tel, undo: true })); assert.equal(await ownerOf(tel), null, "組み立て中に戻したら、戻ったまま");
  const o = (await call(U, "GET", `/api/mccall/leads/${ids.r9}`)).phoneOpen[0]; assert.equal(o.items.length, 2); assert.ok(!o.done);
  assert.equal((await q(`SELECT count(*)::int n FROM mc_phone_drop WHERE tel = $1`, [tel])).rows[0].n, 0);
  await during(() => call(U, "POST", url, { tel, corp: west })); const w = await ownerOf(tel); assert.equal(w.c, west, "組み立て中に決めたら、決まったまま"); assert.equal(w.how, "person");
  assert.equal((await q(`SELECT count(*)::int n FROM mc_phone_open WHERE tel = $1`, [tel])).rows[0].n, 0);
  await call(U, "POST", url, { tel, undo: true }); assert.equal((await call(U, "GET", `/api/mccall/leads/${ids.r9}`)).phoneOpen[0].items.length, 2, "組み立て直したあとに戻しても、候補はいまの会社"); await call(U, "POST", url, { tel, corp: west });
  assert.match(src, /pg_advisory_xact_lock\(/); assert.match(src, /pg_try_advisory_xact_lock_shared\(/);
});
await t("取り込み：社名の合わなくなった法人番号も、使っているうちは残る・2回続けて取り込んでも表と索引の名前は同じ", async () => {
  const r = (await q(`SELECT c.id::text AS id, c.corp_no AS no, b.list_key AS l, b.row_key AS k, b.data AS d FROM mc_corp c JOIN mochica_bales_rows b ON b.id = c.rep_row_id JOIN mc_houjin h ON h.no = c.corp_no WHERE c.gone_at IS NULL AND NOT EXISTS (SELECT 1 FROM mc_site s JOIN mc_site_row sr ON sr.site_id = s.id WHERE s.corp_id = c.id AND sr.row_id <> b.id) LIMIT 1`)).rows[0]; assert.ok(r);
  await q(`UPDATE mochica_bales_rows SET data = data || '{"companyName":"株式会社まったくちがう名前"}'::jsonb WHERE list_key = $1 AND row_key = $2`, [r.l, r.k]);
  for (let i = 0; i < 2; i++) { const im = await HJM.importHoujin({ force: true, open: fakeZip() }); assert.equal(im.done, true, im.note); }
  assert.equal((await q(`SELECT count(*)::int n FROM mc_houjin WHERE no = $1`, [r.no])).rows[0].n, 1); assert.equal((await HJM.houjinMeta()).slim.refsMissing, 0);
  assert.deepEqual((await q(`SELECT indexname AS n FROM pg_indexes WHERE tablename LIKE 'mc_houjin%' AND tablename NOT LIKE '%seen' AND tablename NOT LIKE '%hist' ORDER BY 1`)).rows.map((x) => x.n), ["ix_mc_houjin_nkey", "mc_houjin_pkey"]);
  await q(`UPDATE mochica_bales_rows SET data = $3 WHERE list_key = $1 AND row_key = $2`, [r.l, r.k, r.d]); const im = await HJM.importHoujin({ force: true, open: fakeZip() }); assert.equal(im.done, true, im.note);
});
await t("SF の取引先：つながらないときは使わずに組み立て、理由を残す（夜の自動・既定では読まない）", async () => {
  let r; for (let i = 0; i < 30; i++) { r = await E.entityStep({ force: true, sf: true }); if (r.done || !/いま動いています/.test(r.note)) break; await sleep(300); }
  assert.equal(r.done, true, r.note); const s = (await call(A, "GET", "/api/mccall/normalize?check=1")).check.last; assert.equal(s.evidence.sf.asked, true); assert.ok(s.evidence.sf.error); assert.equal(s.phonesShared.sfIndex.used, false);
  assert.equal((await stepAll()).done, true); assert.equal((await call(A, "GET", "/api/mccall/normalize?check=1")).check.last.evidence.sf.asked, false);
});
await t("EDINET：キーが無ければ動かない／一覧→書類の順に読み、続きから再開し、組み立てで親子の関係になる", async () => {
  const ED = await import(pathToFileURL(path.join(ROOT, "server", "mcedinet.js")).href);
  assert.equal((await soft(U, "GET", "/api/mccall/edinet")).status, 403); assert.equal((await call(A, "GET", "/api/mccall/edinet")).key, false);
  const no = await soft(A, "POST", "/api/mccall/edinet/import", { force: true }); assert.equal(no.status, 409); assert.match(no.error, /EDINET_API_KEY/);
  assert.equal((await ED.importEdinet({ force: true, call: async () => { throw new Error("呼ばない"); } })).done, false);
  process.env.EDINET_API_KEY = "secret-key-123";
  try {
    assert.equal((await soft(A, "POST", "/api/mccall/edinet/import")).status, 409, "昼は断る");
    const html = `<html><ix:nonNumeric name="jpcrp_cor:OverviewOfAffiliatedEntitiesTextBlock" contextRef="x"><h3>４【関係会社の状況】</h3><table><tr><td>名称</td><td>住所</td></tr><tr><td>（連結子会社）</td><td></td></tr><tr><td>株式会社青空商事(注)１</td><td>東京都港区</td></tr><tr><td>株式会社どこにもない</td><td>東京都</td></tr></table></ix:nonNumeric></html>`;
    const zip = zipOf("S1/XBRL/PublicDoc/0101010_honbun_jpcrp030000-asr-001_ixbrl.htm", html), seen = [];
    const doc = (x) => ({ docTypeCode: "120", withdrawalStatus: "0", xbrlFlag: "1", legalStatus: "1", submitDateTime: "2026-06-25 09:00", filerName: "f", ...x });
    let fail = true;
    const callApi = async (p, a) => { seen.push(p); if (p === "documents.json") return { results: a.date === "2026-06-25" ? [doc({ JCN: "3000000000001", docID: "S1" }), doc({ JCN: "9999999999999", docID: "S9" }), doc({ JCN: "3000000000003", docID: "S3", docTypeCode: "140" })] : [] }; if (fail) throw new Error("だめ"); return zip; };
    const r1 = await ED.importEdinet({ force: true, pace: 0, call: callApi, today: "2026-12-24" }); assert.equal(r1.done, false); assert.equal(seen.filter((x) => x === "documents.json").length, 400);
    fail = false; seen.length = 0; const r2 = await ED.importEdinet({ force: true, pace: 0, call: callApi, today: "2026-12-24" }); assert.equal(r2.done, true, r2.note); assert.deepEqual(seen, ["documents/S1"], "一覧は読み直さない・うちに無い会社の書類は読まない");
    assert.equal((await stepAll()).done, true);
    const e = (await q(`SELECT kind, src FROM mc_corp_rel WHERE parent = $1 AND child = $2`, [(await corpOfRow("r1")).c, (await corpOfRow("r4")).c])).rows; assert.ok(e.some((x) => x.kind === "parent" && x.src === "edinet"), JSON.stringify(e));
    const c = (await call(A, "GET", "/api/mccall/normalize?check=1")).check; assert.equal(c.edinet.relations, 2); assert.equal(c.last.relations.edinet.used, 1); assert.ok(!JSON.stringify(c).includes("secret-key-123"), "キーは出さない");
  } finally { delete process.env.EDINET_API_KEY; }
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
