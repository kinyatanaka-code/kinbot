// 「探してかける」とリスト管理の検索の対象をそろえた（2026-12-22 福井さん「完全一致するように」）の試験。中身は server/mcfind.js
//
// 何を確かめるか：
//   1. リスト管理で開ける行の会社は、どのリストのものでも・全角や空白入りでも・禁止やお客様でも、全部検索に出る（1社ずつ照らし合わせる）
//   2. まとめた重複・前の取り込みの行は出ない（リスト管理でも開けないため）。探しただけではリードは増えない
//   3. 開くとリードになり、もう一度開いても増えない。先頭の 0 の落ちた電話は直して入れる。電話が同じ会社は今あるリードを返す。保管のリストのリードはかけるリストへ移す
//   4. 禁止：開けない。管理者が確かめて外したときだけ開ける（シートの印も外れ、付け直しでも戻らない）。管理者でない人は外せない
//   5. ほかの人の会社は、電話・担当者を伏せて開けない。移行申請はできる
//   6. 重さ：行3万・リード2万で1秒以内
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcfind_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8717, PG_PORT = 8727;

// ---------- 親：PGlite を立てて、子で試験を走らせる ----------
if (!process.env.MCFIND_CHILD) {
  const pgDir = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
  let PGlite, PGLiteSocketServer;
  try {
    const req = createRequire(path.join(pgDir, "package.json"));
    ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
    ({ PGLiteSocketServer } = await import(pathToFileURL(req.resolve("@electric-sql/pglite-socket")).href));
  } catch {
    console.error(`PGlite が見つかりません（${pgDir}）。作業用フォルダに @electric-sql/pglite と @electric-sql/pglite-socket を入れて、MCCALL_TEST_PGLITE で場所を教えてください。`);
    process.exit(2);
  }
  const db = await PGlite.create();
  const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
  await pgs.start();
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { stdio: "inherit",
    env: { ...process.env, MCFIND_CHILD: "1", MCFIND_DB: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable` } });
  const code = await new Promise((r) => child.on("exit", r));
  await pgs.stop().catch(() => {});
  process.exit(code ?? 1);
}

// ---------- 子：外への通信を断る ----------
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

// ---------- 環境変数（鍵は全部消して、手元の DB だけにつなぐ） ----------
const DBURL = process.env.MCFIND_DB;
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, MORI_U = { email: "mori@test.local", name: "森 康晴" };
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: DBURL, SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_RESEARCH_CONC: "1",
});
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const say = console.log; if (!process.env.MCFIND_DEBUG) { console.log = () => {}; console.warn = () => {}; console.error = () => {}; }
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
process.on("uncaughtException", (e) => { if (String(e && e.stack).includes("mcfind_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
process.on("unhandledRejection", (e) => { if (String(e && e.stack).includes("mcfind_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
const T0 = Date.now(), step = (m) => say(`  …${m}（${((Date.now() - T0) / 1000).toFixed(1)}秒）`);
step("サーバーが起きました");
const { perf, SCALE } = await import("./mcperf.mjs");
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: DBURL, max: 2 });
const q = (s, p) => pool.query(s, p);
const db = await import(pathToFileURL(path.join(ROOT, "server/db.js")).href);
const mcc = await import(pathToFileURL(path.join(ROOT, "server/mccall.js")).href);

const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) { const e = new Error(`${method} ${url} → ${r.status} ${t.slice(0, 300)}`); e.status = r.status; e.body = j; throw e; }
  return j;
}
let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; say(`ok  ${name}`); }
  catch (e) { failed++; say(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}
const fails = async (p, status, re) => { try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(String(e.body && e.body.error), re); return e.body; } assert.fail(`${status} になるはずが通りました`); };

// ---------- 準備 ----------
const { findWords, groupRows, telOf } = await import(pathToFileURL(path.join(ROOT, "server/mcfind.js")).href);
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" }, mochicaMembers: [MORI_U.email] })]);
for (const u of [ADMIN, MORI_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: "test-pass-1", displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email;
await call(A, "GET", "/api/mochica/bales/lists"); await call(A, "GET", "/api/mccall/callsplit");
const cols = JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }]);
const mkList = async (key, name, src, ago) => { await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at, count) VALUES ($1,$2,$3,'done',$4, now() - $5::interval, 0)`, [key, name, src, cols, ago]); return (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [key])).rows[0].run_at; };
const M = "bales:主", C = "csv:統合", Z = "csv:今日";
const runs = { [M]: await mkList(M, "すべてのリード", "bales", "3 hours"), [C]: await mkList(C, "全リード統合", "csv", "2 hours"), [Z]: await mkList(Z, "検討時期アツい", "csv", "1 hour") };
const put = (l, k, d, o = {}) => q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, ng, dup_of, assign_name, sf) VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8)`, [l, k, JSON.stringify(d), o.run || runs[l], o.ng || null, o.dup || null, o.as || null, o.sf ? JSON.stringify(o.sf) : null]);
await put(M, "a", { companyName: "株式会社アサヒノ製菓", companyTel1: "03-1234-1111", targetName: "山本 花子", operatorName: "大沢 瑛太" });
await put(C, "b", { companyName: "株式会社　アサヒノライフ", companyTel1: "357701698", targetName: "柴田 和弥" });   // 空白入り・0 落ち
await put(C, "c", { companyName: "ＴＥＳＴ商事株式会社", companyTel1: "06-2222-3333" });                          // 全角
await put(Z, "d", { companyName: "アサヒノ禁止株式会社", companyTel1: "03-9999-0001" }, { ng: true });
await put(Z, "e", { companyName: "アサヒノのお客様株式会社", companyTel1: "03-9999-0002" }, { sf: { opps: [{ name: "_新規_アサヒノ", stage: "08：受注処理完了" }] } });
await put(Z, "f", { companyName: "アサヒノ小規模株式会社", companyTel1: "03-9999-0003", numberOfEmployees: "20" });
await put(Z, "g", { companyName: "株式会社アサヒノ製菓", companyTel1: "052-333-4444" });   // 同じ名前の別の会社（電話が違う）
await put(Z, "h", { companyName: "株式会社アサヒノ製菓", companyTel1: "0312341111" });     // a と同じ会社
await put(Z, "i", { companyName: "アサヒノまとめ済み", companyTel1: "03-9999-0009" }, { dup: "f" });
await put(Z, "j", { companyName: "アサヒノ前の取り込み", companyTel1: "03-9999-0008" }, { run: new Date(0) });
await put(Z, "k", { companyName: "アサヒノ保管株式会社", companyTel1: "03-9999-0010" });
await put(Z, "m", { companyName: "アサヒノメール株式会社", companyTel1: "03-9999-0011", email: "saiyo@mail-test.example.jp" });
await put(Z, "n", { companyName: "アサヒノ重複の会社", companyTel1: "03-9999-0012", email: "x@dup-test.example.jp" });
const LIST = (await q(`INSERT INTO mc_call_lists (name, stock) VALUES ('保管',true) RETURNING id`)).rows[0].id, OPEN = (await q(`INSERT INTO mc_call_lists (name) VALUES ('かけるリスト') RETURNING id`)).rows[0].id;
await mcc.addLeadUnique({ list_id: LIST, src: "bales", src_key: `${Z}|k`, company: "アサヒノ保管株式会社", phone: "03-9999-0010" });
const only = (await mcc.addLeadUnique({ list_id: OPEN, src: "csv", src_key: "z1", company: "アサヒノMOCHICALLだけ株式会社", phone: "03-9999-0020" })).id;
const dupId = (await mcc.addLeadUnique({ list_id: OPEN, src: "csv", src_key: "z2", company: "アサヒノ重複の会社", phone: "03-9999-7777" }, { data: { email: "x@dup-test.example.jp" } })).id;
assert.ok(only && dupId, "準備のリードが入らない");
await db.mcBalesFactsReady().catch(() => {});
const leads = async () => Number((await q(`SELECT count(*) FROM mc_call_leads`)).rows[0].count);
const find = async (who, s, extra = {}) => { let out = [], off = 0, j; do { j = await call(who, "GET", `/api/mccall/find?${new URLSearchParams({ q: s, offset: off, ...extra })}`); out = out.concat(j.items); off = j.next; } while (off != null); return Object.assign(out, { total: j.total }); };
const openRow = (who, ref, more = {}) => call(who, "POST", "/api/mccall/find/open", { ...ref, ...more });

await t("0. 打った文字の形：全角・半角・空白・電話の先頭の0", async () => {
  assert.ok(findWords("ＴＥＳＴ").co.includes("%TEST%") && findWords("TEST").co.includes("%ＴＥＳＴ%")); assert.equal(findWords("03-5770-1698").tel, "357701698"); assert.equal(findWords("+81 3 5770 1698").tel, "357701698");
  assert.equal(findWords("アサヒノ").tel, ""); assert.equal(telOf("357701698"), "0357701698"); assert.equal(telOf("03-1234-1111"), "03-1234-1111");
  assert.equal(groupRows([], [{ l: "x", k: "1", company: "A社", phone: "" }, { l: "x", k: "2", company: "A社", phone: "03-1111-2222" }]).length, 1);
});
await t("1. リスト管理で開ける行の会社は、1社残らず検索に出る。MOCHICALL だけの会社も出る（リスト管理の検索も同じ API を使う）", async () => {
  const n0 = await leads();
  const rows = (await q(`SELECT r.data->>'companyName' AS co, r.data->>'companyTel1' AS tel FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at WHERE r.dup_of IS NULL`)).rows;
  for (const r of rows) for (const s of [r.co, r.co.normalize("NFKC"), r.co.replace(/[\s　]/g, ""), r.tel]) { const f = await find(A, s); assert.ok(f.some((x) => x.company === r.co || x.alias === r.co), `「${s}」で ${r.co} が出ない：${f.map((x) => x.company)}`); }
  const all = await find(A, "アサヒノ"); assert.ok(all.some((x) => x.id === only));
  assert.equal(all.filter((x) => x.company === "株式会社アサヒノ製菓").length, 2, "同じ会社は1つ・電話の違う会社は別に出す");
  assert.ok((await find(A, "柴田和弥")).some((x) => /アサヒノライフ/.test(x.company)), "担当者の名前で出ない"); assert.ok((await find(A, "saiyo@mail-test")).some((x) => x.company === "アサヒノメール株式会社"), "メールで出ない");
  assert.equal((await find(A, "アサヒノライフ"))[0].phone, "0357701698"); assert.equal(await leads(), n0, "探しただけでリードが増えた");
  // もとの表で数えるとき（集計用の写しが使えないとき）も同じ答え
  const a = all.map((x) => x.company).sort(); db.mcBalesFactsUse(false); await new Promise((r) => setTimeout(r, 0)); const b = (await find(A, "アサヒノ ")).map((x) => x.company).sort(); db.mcBalesFactsUse(null); assert.deepEqual(b, a);
});
await t("2. まとめた重複・前の取り込みの行は出ない。会社名がぴったりのものが先頭。キャリミキでは混ぜない", async () => {
  const co = (await find(A, "アサヒノ")).map((x) => x.company); assert.ok(!co.includes("アサヒノまとめ済み") && !co.includes("アサヒノ前の取り込み"));
  assert.equal((await find(A, "アサヒノの"))[0].company, "アサヒノのお客様株式会社"); assert.equal((await find(A, "アサヒノ", { prod: "careermixer" })).length, 0);
});
await t("3. 開くとリードになる・2回目は増えない・重複は今あるリード・保管はかけるリストへ移す", async () => {
  const it = (await find(A, "アサヒノライフ"))[0]; assert.equal(it.id, null); const n0 = await leads();
  const j = await openRow(A, it.ref); assert.ok(j.id > 0 && j.made && j.item.open); assert.equal(await leads(), n0 + 1);
  const c = (await q(`SELECT phone, src_key, assigned_to FROM mc_call_leads WHERE id=$1`, [j.id])).rows[0]; assert.deepEqual(c, { phone: "0357701698", src_key: `${C}|b`, assigned_to: null });
  assert.equal((await openRow(A, it.ref)).id, j.id); assert.equal(await leads(), n0 + 1);
  assert.equal((await find(A, "アサヒノライフ"))[0].id, j.id); assert.equal((await call(A, "GET", `/api/mccall/leads/${j.id}?lock=1`)).lead.id, j.id, "架電画面で開けない");
  const du = await find(A, "アサヒノ重複の会社"); assert.ok(du.length && du.every((x) => x.id === dupId), JSON.stringify([dupId, du, (await q(`SELECT * FROM mc_lead_keys WHERE lead_id=$1`, [dupId])).rows])); assert.equal((await openRow(A, { l: Z, k: "n" })).id, dupId);
  const h = (await find(A, "アサヒノ保管"))[0]; assert.equal(h.id, null); const hj = await openRow(A, h.ref); assert.equal((await q(`SELECT l.stock FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE c.id=$1`, [hj.id])).rows[0].stock, false);
  const both = await Promise.all([openRow(A, { l: Z, k: "f" }), openRow(A, { l: Z, k: "f" })]); assert.equal(both[0].id, both[1].id, "同時に開いて2つできた");
  await fails(openRow(A, { l: Z, k: "zzz" }), 404); await fails(openRow(A, { l: Z, k: "i" }), 404); await fails(openRow(A, {}), 400);
});
await t("4. 禁止：理由を出して止める。管理者が確かめて外したときだけ開ける。付け直しでもシートの印は戻らない", async () => {
  await q(`INSERT INTO approach_bans (company, phone, reason, source) VALUES ('アサヒノ禁止株式会社','03-9999-0099','SF：ネオキャリア側窓口一本化','sf')`); await db.loadApproachBans(true);
  const it = (await find(A, "アサヒノ禁止"))[0]; assert.equal(it.open, false); assert.equal(it.bans.length, 2, JSON.stringify(it.bans));
  await fails(openRow(A, it.ref), 409, /窓口一本化/); await fails(openRow(MORI, it.ref, { banOk: true }), 403);
  const j = await openRow(A, it.ref, { banOk: true }); assert.ok(j.id > 0 && j.item.open); assert.deepEqual(j.item.bans, []);
  await db.mcBalesNgSet(Z, ["d"]); assert.equal((await q(`SELECT ng FROM mochica_bales_rows WHERE list_key=$1 AND row_key='d'`, [Z])).rows[0].ng, null);
  assert.ok(await db.approachBanHit({ company: "アサヒノ禁止株式会社" }), "kincall 側の禁止まで外れた");
});
await t("5. 管理者でない人：ほかの人の会社は伏せて開けず、移行申請はできる", async () => {
  const it = (await find(MORI, "アサヒノ製菓")).find((x) => x.ref && x.ref.l === M) || (await find(MORI, "アサヒノ製菓")).find((x) => x.owner === "other"); assert.equal(it.open, false); assert.equal(it.owner, "other"); assert.ok(!("phone" in it) && !("person" in it));
  const j = await openRow(MORI, it.ref); assert.equal(j.item.open, false); assert.ok(!("phone" in j.item));
  assert.ok((await call(MORI, "POST", "/api/mccall/moves", { leadId: j.id, kind: "ask" })).id > 0);
});
await t("6. 重さ：行3万・リード2万で探す", async () => {
  await q(`INSERT INTO mochica_bales_rows (list_key,row_key,data,run_at) SELECT $1, 'p'||i, jsonb_build_object('companyName','株式会社量産'||i,'companyTel1','04'||lpad(i::text,8,'0'),'targetName','担当'||i), $2 FROM generate_series(1,${SCALE.leads}) i`, [C, runs[C]]);
  await q(`INSERT INTO mc_call_leads (list_id,src,src_key,company,phone) SELECT $1,'csv','p'||i,'量産リード'||i,'07'||lpad(i::text,8,'0') FROM generate_series(1,20000) i`, [OPEN]);
  await q("ANALYZE"); console.log = say; let i = 0;   // 30秒の控えが効かないよう、言葉ごとに1回だけ測る
   const words = ["量産29", "量産12345", "量産", "0412345", "量産1", "担当77"];
  for (const s of words) await perf(`探す「${s}」`, () => call(A, "GET", `/api/mccall/find?${new URLSearchParams({ q: s + " ".repeat(++i % 5) })}`), { ms: 3000, block: 100, runs: 1 });
});
say(`${n}件 ok・${failed}件 NG`); process.exit(failed ? 1 : 0);
