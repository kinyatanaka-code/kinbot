// リードの精度と鮮度を保つ自動の精査（server/mcqpolicy.js・server/mcquality.js）の試験（2026-12-01 福井さん「ASUMO の 1・3・4 を移植して」）
//
// 何を確かめるか：
//   A. 判定（DB なし）：電話番号の種類・入力例の番号・市外局番と県の食い違い／欠けている項目の点数と「要確認」／
//      項目ごとの鮮度（半減期・失効・未確認と切れたを分ける）／担当者が変わったメモの読み方（否定・「移動中」は拾わない）／
//      架電の記録からの「まだ生きている」（代表と違う番号の不通は代表の死にしない・コールのみは確かめにならない・Bales の結果も読む）
//   B. 本物のサーバーと手元の DB：精査で要確認が付き、かける順の条件から外れる／番号を直すと見直しで戻る／「このままかける」で戻る／
//      止めると何も外さない／範囲（キャリミキ・重複は見ない）／健全さの数字／管理者だけ／リードの値は書き換えない
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから起動する。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（kinbot-demo/dev/demo など）> node dev/mcquality_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8412, PG_PORT = 18412;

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
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_QUALITY_AUTOSTART: "0",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.stack || e.message).split("\n").slice(0, 4).join("\n    ")}`); }
}

// ====================== A. 判定（DB なし） ======================
const Q = await import(pathToFileURL(path.join(ROOT, "server", "mcqpolicy.js")).href);
const NOW = new Date("2026-12-01T03:00:00Z");
const ago = (d) => new Date(NOW.getTime() - d * 864e5).toISOString();

await t("A1 番号の種類（0800 は携帯にしない・0120/0570/050/固定）", () => {
  assert.equal(Q.phoneKind("0120-123-457"), "tollfree");
  assert.equal(Q.phoneKind("0800-123-4567"), "tollfree");
  assert.equal(Q.phoneKind("0570-01-2345"), "navi");
  assert.equal(Q.phoneKind("090-1111-2223"), "mobile");
  assert.equal(Q.phoneKind("050-1234-9876"), "ip");
  assert.equal(Q.phoneKind("03-3211-4455"), "landline");
  assert.equal(Q.phoneKind("＋81 3 3211 4455"), "landline");
});
await t("A2 入力例の番号（03-1234-5678・同じ数字の並び）は見分け、ふつうの番号は疑わない", () => {
  for (const p of ["03-1234-5678", "0120-000-000", "03-1111-1111", "090-1234-5678"]) assert.equal(Q.isPlaceholderPhone(p), true, p);
  for (const p of ["03-3211-4455", "076-237-0002", "06-6344-1234"]) assert.equal(Q.isPlaceholderPhone(p), false, p);
});
await t("A3 市外局番と県：県をまたぐ局番は両方を正しいとする・「東京」の書き方でも合う・県が無ければ判断しない", () => {
  assert.equal(Q.areaMatch("076-237-0002", "富山県富山市"), "match");
  assert.equal(Q.areaMatch("076-237-0002", "石川県"), "match");
  assert.equal(Q.areaMatch("03-3211-4455", "東京"), "match");
  assert.equal(Q.areaMatch("03-3211-4455", "大阪府大阪市"), "mismatch");
  assert.equal(Q.areaMatch("03-3211-4455", ""), "unknown");
  assert.equal(Q.areaMatch("0120-123-457", "東京都"), "unknown");
});
await t("A4 完全さ：かけられる番号が無い・会社名が無いときだけ要確認。フリーダイヤルや県違いは印だけ", () => {
  const base = { company: "株式会社テスト", pref: "東京都", gyoshu: "製造", web: "test.co.jp", person: "田中" };
  let r = Q.scoreLead({ ...base, phones: [], mainPhone: "" });
  assert.equal(r.hold, true); assert.equal(r.holdWhy, "電話番号が無い"); assert.ok(r.flags.includes("phone_missing"));
  r = Q.scoreLead({ ...base, phones: ["12345"], mainPhone: "12345" });
  assert.equal(r.hold, true); assert.ok(r.flags.includes("phone_invalid"));
  r = Q.scoreLead({ ...base, phones: ["03-1234-5678"], mainPhone: "03-1234-5678" });
  assert.equal(r.hold, true); assert.ok(r.flags.includes("phone_placeholder"));
  r = Q.scoreLead({ ...base, phones: ["0120-123-457"], mainPhone: "0120-123-457" });
  assert.equal(r.hold, false); assert.ok(r.flags.includes("phone_tollfree"));
  r = Q.scoreLead({ ...base, pref: "大阪府", phones: ["12345", "03-3211-4455"], mainPhone: "12345" });   // 代表がおかしくても、ほかにかけられる番号があれば外さない
  assert.equal(r.hold, false); assert.ok(r.flags.includes("phone_area_mismatch"), r.flags.join(","));
  r = Q.scoreLead({ ...base, company: "  ", phones: ["03-3211-4455"], mainPhone: "03-3211-4455" });
  assert.equal(r.hold, true); assert.equal(r.holdWhy, "会社名が無い");
  r = Q.scoreLead({ ...base, phones: ["03-3211-4455"], mainPhone: "03-3211-4455" });
  assert.deepEqual(r, { score: 100, flags: [], hold: false, holdWhy: "" });
  r = Q.scoreLead({ company: "株式会社テスト", phones: ["03-3211-4455"], mainPhone: "03-3211-4455" });
  assert.equal(r.score, 100 - 6 - 8 - 4 - 6); assert.deepEqual(r.flags, ["pref_missing", "gyoshu_missing", "web_missing", "person_missing"]);
});
await t("A5 鮮度：半減期で半分・失効日数を超えたら切れる・記録が無ければ未確認（切れたと混ぜない）・不通は即切れ", () => {
  let r = Q.freshnessOf("companyPhone", { observedAt: ago(540), now: NOW });
  assert.equal(r.score, 50); assert.equal(r.state, "aging");
  r = Q.freshnessOf("contactName", { observedAt: ago(10), now: NOW }); assert.equal(r.state, "fresh");
  r = Q.freshnessOf("contactName", { observedAt: ago(600), now: NOW }); assert.equal(r.state, "expired"); assert.equal(r.score, 0);
  r = Q.freshnessOf("recruitNeed", { observedAt: ago(200), now: NOW }); assert.equal(r.state, "stale");
  r = Q.freshnessOf("url", { now: NOW }); assert.equal(r.state, "unknown"); assert.equal(r.score, null);
  r = Q.freshnessOf("companyPhone", { observedAt: ago(1), dead: true, by: "架電で「現在使われておりません」", now: NOW }); assert.equal(r.state, "expired");
  assert.equal(Q.relativeAge(400), "1年1か月前");
});
await t("A6 担当者が変わったメモ：退職・異動・後任は拾う。否定の節・「移動中」は拾わない", () => {
  assert.equal(Q.contactChangedInMemo("受付：田中様は先月退職されました。後任は未定"), "退職");
  assert.equal(Q.contactChangedInMemo("牧原さんは移動になったとのこと"), "異動");
  assert.equal(Q.contactChangedInMemo("退職や異動ではないが、しばらく不在"), null);
  assert.equal(Q.contactChangedInMemo("担当者は移動中のため夕方に掛け直し"), null);
  assert.equal(Q.contactChangedInMemo(""), null);
});
await t("A7 記録からの確かめ：代表と違う番号の不通は代表を殺さない・コールのみは確かめにならない・Bales の結果も読む・あとで出れば生き返る", () => {
  const main = "03-3211-4455";
  let v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(30), reach: "none", outcome: "no_answer", phone: main }] });
  assert.equal(v.companyPhone.at, null);
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(30), reach: "gate", outcome: "absent", phone: main }, { at: ago(5), reach: "none", outcome: "invalid", phone: "03-9999-8888" }] });
  assert.equal(v.companyPhone.dead, false); assert.equal(v.companyPhone.at, ago(30));
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(30), reach: "gate", outcome: "absent", phone: main }, { at: ago(5), reach: "none", outcome: "invalid", phone: main }] });
  assert.equal(v.companyPhone.dead, true);
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(50), reach: "none", outcome: "invalid", phone: main }, { at: ago(5), reach: "person", outcome: "reject", phone: main }] });
  assert.equal(v.companyPhone.dead, false); assert.equal(v.contactName.at, ago(5));
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(100), result: "担当者接触：お断り" }] });
  assert.equal(v.contactName.at, ago(100)); assert.equal(v.companyPhone.at, ago(100));
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(100), result: "現在使われておりません" }] });
  assert.equal(v.companyPhone.dead, true);
  v = Q.verifyFromActivity({ mainPhone: main, calls: [{ at: ago(40), reach: "person", outcome: "follow" }, { at: ago(3), reach: "gate", outcome: "absent", memo: "佐藤様は退職" }] });
  assert.equal(v.contactName.dead, true); assert.match(v.contactName.by, /退職/);
});
await t("A8 まとめ：分かる項目だけで平均し、未確認が残れば必ず印を付ける（全部未確認の会社を満点に見せない）", () => {
  let s = Q.freshnessOfLead({ mainPhone: "03-3211-4455" }, NOW);
  assert.equal(s.score, null); assert.equal(s.known, 0); assert.equal(s.total, 5); assert.deepEqual(s.flags, ["observed_at_missing"]);
  s = Q.freshnessOfLead({ mainPhone: "03-3211-4455", calls: [{ at: ago(0), reach: "person", outcome: "follow" }], hearingAt: ago(400) }, NOW);
  assert.equal(s.known, 3); assert.ok(s.flags.includes("needs_stale")); assert.equal(s.score, Math.round((100 * 3 + 100 * 3 + 0 * 3) / 9));
});

// ====================== B. 本物のサーバーと手元の DB ======================
const pgDir = PGLITE_DIR || path.join(HERE, "demo");
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(pgDir, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
} catch {
  console.error(`PGlite が見つかりません（${pgDir}）。MCCALL_TEST_PGLITE で場所を教えてください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const quiet = console.log; console.log = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
console.log = quiet;
const M = await import(pathToFileURL(path.join(ROOT, "server", "mcquality.js")).href);   // サーバーと同じもの
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);
const jar = {};
async function call(who, method, url, body, { ok = true } = {}) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (ok && !r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return { status: r.status, ...j };
}
for (const u of [ADMIN, USER]) await call(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
const A = ADMIN.email, U = USER.email;
await call(A, "GET", "/api/mochica/bales/lists");
await call(A, "GET", "/api/mccall/cutweb");
const st0 = await call(A, "GET", "/api/mccall/quality");
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('精査 試験','{}') RETURNING id`)).rows[0].id;
const LCM = (await q(`INSERT INTO mc_call_lists (name, members, product) VALUES ('キャリミキ 試験','{}','careermixer') RETURNING id`)).rows[0].id;
const lead = async (list, key, company, phone, { data = {}, info = null, seg = {}, person = null } = {}) =>
  (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, person, data, info, seg) VALUES ($1,'csv',$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [list, key, company, phone, person, JSON.stringify(data), info ? JSON.stringify(info) : null, JSON.stringify(seg)])).rows[0].id;
const TOKYO = { pref: "東京都", gyoshu: "製造", gyokai: "メーカー" };
const good = await lead(L1, "g", "株式会社よい会社", "03-3211-4455", { seg: TOKYO, person: "田中 一郎", info: { web: "https://www.yoi.co.jp/" } });
const nophone = await lead(L1, "np", "株式会社番号なし", null, { seg: TOKYO });
const dummy = await lead(L1, "dm", "株式会社入力例", "03-1234-5678", { seg: TOKYO });
const free = await lead(L1, "fr", "株式会社フリー", "0120-123-457", { seg: TOKYO });
const extra = await lead(L1, "ex", "株式会社追加あり", "999", { seg: TOKYO, info: { phones: [{ label: "支店", number: "03-5555-1212" }] } });
const changed = await lead(L1, "ch", "株式会社担当交代", "03-6666-7777", { seg: TOKYO, person: "佐藤 次郎" });
const cm = await lead(LCM, "cm", "株式会社キャリミキ先", null, { seg: TOKYO });
const dupe = await lead(L1, "du", "株式会社番号なし", null, { seg: TOKYO });
await q(`UPDATE mc_call_leads SET dup_of=$1 WHERE id=$2`, [nophone, dupe]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, created_at) VALUES ($1,$2,'is@test.local','03-6666-7777','person','follow', now() - interval '40 days')`, [changed, L1]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, memo, created_at) VALUES ($1,$2,'is@test.local','03-6666-7777','gate','absent','佐藤様は先月退職されたとのこと', now() - interval '2 days')`, [changed, L1]);
await q(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, hearing, created_at) VALUES ($1,$2,'is@test.local','03-3211-4455','person','follow','{"need":"母集団が足りない","target":5}', now() - interval '3 days')`, [good, L1]);
const before = (await q(`SELECT id, company, phone, person, info FROM mc_call_leads ORDER BY id`)).rows;
const run = async () => { for (let i = 0; i < 20; i++) { const r = await call(A, "POST", "/api/mccall/quality/run", {}, { ok: false }); if (r.status !== 409) { assert.equal(r.status, 200, JSON.stringify(r)); return r; } await new Promise((x) => setTimeout(x, 300)); } throw new Error("ずっと 409"); };
const row = async (id) => (await q(`SELECT * FROM mc_lead_quality WHERE lead_id=$1`, [id])).rows[0];
const queueIds = async () => (await q(`SELECT id FROM mc_call_leads WHERE list_id=$1 AND NOT done AND dup_of IS NULL${M.qualityHoldSql("mc_call_leads")} ORDER BY id`, [L1])).rows.map((r) => r.id);

await t("B1 はじめは止めておく設定（MCCALL_QUALITY_AUTOSTART=0）・止めている間は何も外さない", async () => {
  assert.equal(st0.on, false);
  assert.equal(M.qualityHoldSql(), "");
});
await t("B2 管理者だけ（インサイドは見られない・押せない）", async () => {
  assert.equal((await call(U, "GET", "/api/mccall/quality", null, { ok: false })).status, 403);
  assert.equal((await call(U, "POST", "/api/mccall/quality/switch", { on: true }, { ok: false })).status, 403);
  assert.equal((await call(U, "POST", "/api/mccall/quality/release", { leadId: good, ok: true }, { ok: false })).status, 403);
});
await t("B3 今すぐ1回：番号なし・入力例は要確認。フリーダイヤル・追加の番号があるものは外さない。キャリミキ・重複は見ない", async () => {
  await run();
  assert.equal((await row(nophone)).hold, true); assert.equal((await row(nophone)).hold_why, "電話番号が無い");
  assert.equal((await row(dummy)).hold, true); assert.equal((await row(dummy)).hold_why, "電話番号が入力例（ダミー）");
  assert.equal((await row(free)).hold, false); assert.ok((await row(free)).flags.includes("phone_tollfree"));
  assert.equal((await row(extra)).hold, false); assert.equal((await row(good)).hold, false);
  assert.equal(await row(cm), undefined, "キャリミキは見ない"); assert.equal(await row(dupe), undefined, "重複は見ない");
});
await t("B4 鮮度：退職のメモで担当者名が切れる・ヒアリングで採用ニーズが新しい・記録の無い項目は未確認", async () => {
  const c = await row(changed);
  assert.equal(c.fresh.contactName.s, "expired"); assert.match(c.fresh.contactName.b, /退職/);
  assert.equal(c.fresh.companyPhone.s, "fresh");
  assert.ok(c.fresh_flags.includes("contact_stale"));
  const g = await row(good);
  assert.equal(g.fresh.recruitNeed.s, "fresh"); assert.equal(g.fresh.url.s, "unknown"); assert.ok(g.fresh_flags.includes("observed_at_missing"));
  assert.equal(g.score, 100, JSON.stringify(g.flags));
});
await t("B5 オンにすると、要確認のリードだけかける順の条件から外れる", async () => {
  await call(A, "POST", "/api/mccall/quality/switch", { on: true });
  assert.notEqual(M.qualityHoldSql(), "");
  const ids = await queueIds();
  assert.ok(!ids.includes(nophone) && !ids.includes(dummy), ids.join(","));
  for (const id of [good, free, extra, changed]) assert.ok(ids.includes(id), `${id} が外れている`);
});
await t("B5b 本物の「かける」（/api/mccall/queue）も、足した条件のまま動き、要確認を出さない", async () => {
  await q(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [L1, [U]]);
  await call(A, "PUT", `/api/mccall/lists/${L1}/talks`, { talks: [{ label: "A", body: "試験のトーク" }] });
  const j = await call(U, "GET", "/api/mccall/queue");
  console.log(`    （かけるの応答：items ${(j.items || []).length}件${j.stop ? `・stop=${j.stop}` : ""}）`);
  if (j.stop) return;   // SF の禁止名簿が無い環境では、条件の前で止まる（安全側）。その場合は B5 の SQL で確かめた分だけになる
  const got = new Set((j.items || []).map((x) => x.id));
  assert.ok(!got.has(nophone) && !got.has(dummy), [...got].join(","));
});
await t("B6 番号を足すと、次の見直しで自動で戻る（消さない・戻した数に入る）", async () => {
  await q(`UPDATE mc_call_leads SET phone='03-3211-9876' WHERE id=$1`, [nophone]);
  await q(`UPDATE mc_lead_quality SET audited_at = now() - interval '2 minutes' WHERE lead_id=$1`, [nophone]);
  const r = await run();
  assert.ok(r.last.revived >= 1, JSON.stringify(r.last));
  assert.equal((await row(nophone)).hold, false);
  assert.ok((await queueIds()).includes(nophone));
});
await t("B7 「このままかける」で外さなくなり、「要確認に戻す」でまた外れる。精査し直しても人の判断は消えない", async () => {
  await call(A, "POST", "/api/mccall/quality/release", { leadId: dummy, ok: true });
  assert.ok((await queueIds()).includes(dummy));
  await run();
  assert.equal((await row(dummy)).ok_, true); assert.ok((await queueIds()).includes(dummy));
  await call(A, "POST", "/api/mccall/quality/release", { leadId: dummy, ok: false });
  assert.ok(!(await queueIds()).includes(dummy));
  assert.equal((await call(A, "POST", "/api/mccall/quality/release", { leadId: 999999, ok: true }, { ok: false })).status, 404);
});
await t("B8 健全さ：見直した数・要確認・印・項目ごとの鮮度・日ごとの数字", async () => {
  const s = await call(A, "GET", "/api/mccall/quality?fresh=1");
  assert.equal(s.health.total, 6); assert.equal(s.health.audited, 6);
  assert.equal(s.health.held, 1); assert.equal(s.health.heldOpen, 1);
  assert.equal(s.health.flags.phone_placeholder, 1); assert.equal(s.health.flags.phone_tollfree, 1); assert.equal(s.health.flags.contact_stale, 1);
  assert.equal(s.health.fresh.contactName.expired, 1);
  assert.equal(s.held.length, 1); assert.equal(s.held[0].company, "株式会社入力例");
  assert.equal(s.days.length, 1); assert.ok(s.labels.flags.phone_missing);
});
await t("B9 リードの値（会社名・電話・担当者・追加の情報）には書き込まない（属性は「かける」が計算し直すので見ない）", async () => {
  const after = (await q(`SELECT id, company, phone, person, info FROM mc_call_leads ORDER BY id`)).rows;
  const fix = (rs) => rs.map((r) => (r.id === nophone ? { ...r, phone: null } : r));   // 番号は試験で人が足したもの
  assert.deepEqual(fix(after), fix(before));
});
await t("B10 止めると何も外さない（印と点数は残る）", async () => {
  await call(A, "POST", "/api/mccall/quality/switch", { on: false });
  assert.equal(M.qualityHoldSql(), "");
  assert.ok((await queueIds()).includes(dummy));
  assert.equal((await row(dummy)).hold, true);
});
await t("B11 消えたリードの行は見直しで片付ける", async () => {
  await q(`DELETE FROM mc_call_leads WHERE id=$1`, [free]);
  await run();
  assert.equal(await row(free), undefined);
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
