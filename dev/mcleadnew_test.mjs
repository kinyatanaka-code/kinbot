// リスト管理からリードを1社ずつ作る（2026-12-08 福井さん）の試験
//
// 何を確かめるか：
//   1. 管理者だけ。足りない値（会社名・電話・入れる人・メールの形）は 400 で、直し方の分かる言葉を返す
//   2. 作る：生リード「手で作ったリード」（src=csv）に1行。選んだ人の担当（assign_name）になり、今日の分（ext）にも足す。
//      主のリスト（今日の分を作る元）は入れ替わらない。行の中身は Bales と同じ項目名
//   3. はじく：同じ会社（手で作ったリストにある・MOCHICALL にある）・アプローチ禁止・練習の名前。はじいたら行は増えない
//   3b. アプローチ禁止に当たっても、確かめて OK なら作れて、MOCHICALL でかけられる（その会社・その電話・そのときの禁止だけ。kincall は今までどおり止める）
//   4. 手持ちが300件でいっぱいの人には入れない（作りかけの行も残さない）。上限を止めている間（HOLD_ENFORCE=false）は入る
//   5. 重さ：主のリスト2万件・手で作ったリスト5千件・30人で、1社作るのが重くない（dev/mcperf.mjs）
//
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcleadnew_test.mjs
//   親のプロセスで PGlite をポート 8627 に立て、試験は子のプロセスで本物のサーバー（ポート 8617）を起こして走らせる
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8617, PG_PORT = 8627;

// ---------- 親：PGlite を立てて、子で試験を走らせる ----------
if (!process.env.MCLEADNEW_CHILD) {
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
    env: { ...process.env, MCLEADNEW_CHILD: "1", MCLEADNEW_DB: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable` } });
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
const DBURL = process.env.MCLEADNEW_DB;
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, MORI_U = { email: "mori@test.local", name: "森 康晴" };
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: DBURL, SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_RESEARCH_CONC: "1",
});
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-試験では読まない");
const say = console.log; if (!process.env.MCLEADNEW_DEBUG) { console.log = () => {}; console.warn = () => {}; console.error = () => {}; }
await import(pathToFileURL(path.join(ROOT, "server", "index.js")).href);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${base}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
process.on("uncaughtException", (e) => { if (String(e && e.stack).includes("mcleadnew_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
process.on("unhandledRejection", (e) => { if (String(e && e.stack).includes("mcleadnew_test")) { say(`NG 試験の準備で止まりました：${e.message}`); process.exit(1); } });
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
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
for (const u of [ADMIN, MORI_U]) await call(u.email, "POST", "/api/register", { email: u.email, password: "test-pass-1", displayName: u.name });
const A = ADMIN.email, MORI = MORI_U.email;
await call(A, "GET", "/api/mochica/bales/lists");
await call(A, "GET", "/api/mccall/callsplit");
const LK = "bales:主", cols = JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "operatorName" }, { key: "lastLeadStageName" }, { key: "callResult" }]);
await q(`INSERT INTO mochica_bales_lists (list_key, name, src, status, cols, run_at, count) VALUES ($1,'すべてのリード','bales','done',$2, now() - interval '1 hour', 0)`, [LK, cols]);
const RUN = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
await db.mcBalesSeize({ name: "（表を作らせるだけ）", dry: true });
const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const NM = "作成 一郎", NB = "作成 満子";
// 一郎さん：担当20社。満子さん：担当300社（手持ちがいっぱい）
const putMany = async (nm, pre, cnt) => { for (let i = 0; i < cnt; i += 500) {
  const rows = Array.from({ length: Math.min(500, cnt - i) }, (_, j) => { const x = i + j; return { k: `${pre}${x}`, d: { companyName: `株式会社 ${pre}${x}`, companyTel1: `06-${String(1000 + (x % 9000)).padStart(4, "0")}-${String(x % 10000).padStart(4, "0")}`, operatorName: nm, lastLeadStageName: "01：新規", numberOfEmployees: "300" } }; });
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot) SELECT $1, x.k, x.d, $2, 1 FROM jsonb_to_recordset($3::jsonb) AS x(k text, d jsonb)`, [LK, RUN, JSON.stringify(rows)]); } };
await putMany(NM, "i", 20); await putMany(NB, "m", 300);
await q(`UPDATE mochica_bales_lists SET count=320 WHERE list_key=$1`, [LK]);
await q(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, ext, info) VALUES ($1,$2,$3,'["i1","i2"]','[]','{"v":999}')`, [LK, `operatorName|${NM}`, day]);
await call(A, "PUT", "/api/mochica/bales/members", { members: [NM, NB] });
await db.mcBalesFactsReady().catch(() => {});
step("試験のデータを入れました");
const MAIN0 = await db.mcBalesMainKey();
const HK = "hand:new";
const handRows = async () => (await q(`SELECT row_key, data, assign_name FROM mochica_bales_rows WHERE list_key=$1 ORDER BY seq`, [HK])).rows;
const handCount = async () => Number(((await q(`SELECT count FROM mochica_bales_lists WHERE list_key=$1`, [HK])).rows[0] || {}).count || 0);
const NEW = { company: "株式会社 手作り商事", phone: "03-9876-5432", person: "山本 花子", title: "人事部長", email: "hanako@tezukuri.example.co.jp", url: "https://tezukuri.example.co.jp", memo: "展示会で名刺交換", member: NM };

// ---------- 1. 管理者だけ・足りない値 ----------
await t("1. 管理者でない人は 403。会社名・電話・入れる人・メールの形が足りないと 400（直し方の言葉つき）", async () => {
  await fails(call(MORI, "POST", "/api/mccall/lead-new", NEW), 403);
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "" }), 400, /会社名/);
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, phone: "123" }), 400, /電話番号/);
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, member: "" }), 400, /だれのかけるリスト/);
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, email: "hanako@" }), 400, /メールアドレス/);
  assert.equal((await handRows()).length, 0, "はじいたのに行ができた");
});

// ---------- 2. 作る ----------
let made;
await t("2. 作る：手で作ったリード（src=csv）に1行・選んだ人の担当・今日の分（ext）に足す。主のリストは入れ替わらない", async () => {
  made = await call(A, "POST", "/api/mccall/lead-new", NEW);
  assert.equal(made.ok, true); assert.equal(made.listKey, HK); assert.equal(made.today, 1, "今日の分に足していない");
  const l = (await q(`SELECT name, src, status, view FROM mochica_bales_lists WHERE list_key=$1`, [HK])).rows[0];
  assert.deepEqual({ name: l.name, src: l.src, status: l.status }, { name: "手で作ったリード", src: "csv", status: "done" });
  assert.ok(Array.isArray(l.view) && l.view.some((x) => x.label === "会社名" && x.key === "companyName"), "見出しが無い");
  const rs = await handRows(); assert.equal(rs.length, 1); assert.equal(await handCount(), 1);
  const d = rs[0].data;
  assert.deepEqual({ c: d.companyName, p: d.companyTel1, n: d.targetName, ls: d.leadSource, by: d.createdBy }, { c: NEW.company, p: NEW.phone, n: NEW.person, ls: "手入力", by: A });
  assert.equal(rs[0].assign_name, NM, "選んだ人の担当になっていない");
  assert.equal((await q(`SELECT member FROM mochica_bales_handoff WHERE list_key=$1 AND row_key=$2`, [HK, made.rowKey])).rows[0].member, NM, "かけるリストに追加した印が無い");
  const td = (await q(`SELECT ext FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [LK, `operatorName|${NM}`, day])).rows[0];
  assert.deepEqual(td.ext, [[HK, made.rowKey]], "今日の分に入っていない");
  assert.equal(await db.mcBalesMainKey(), MAIN0, "主のリストが手で作ったリストに入れ替わった");
  //   リスト管理の一覧・その人の担当の数え方にも出る
  const ls = await call(A, "GET", "/api/mochica/bales/lists");
  assert.equal((ls.items.find((x) => x.list_key === HK) || {}).count, 1, "リスト管理の一覧に出ない");
  const own = await db.mcBalesHandoffList(NM); assert.ok(JSON.stringify(own).includes(HK), "その人の追加した会社に出ない");
});
// ---------- 2b. 作ったその場で MOCHICALL のリードになり、架電画面の検索に出る（2026-12-15 福井さん「検索画面で出てこない」）----------
await t("2b. 作った直後（担当の人が「かける」を開く前）でも MOCHICALL のリードがあり、探してかける（browse）に出る", async () => {
  assert.ok(made && made.leadId > 0, "作ったときに MOCHICALL のリードの番号が返らない");
  const c = (await q(`SELECT src, src_key, company FROM mc_call_leads WHERE id=$1`, [made.leadId])).rows[0];
  assert.deepEqual({ src: c.src, sk: c.src_key, co: c.company }, { src: "bales", sk: `${HK}|${made.rowKey}`, co: NEW.company });
  const b = await call(A, "GET", `/api/mccall/browse?q=${encodeURIComponent("手作り商事")}&st=all`);
  assert.ok(b.items.some((x) => x.id === made.leadId), "検索に出ない");
  const b2 = await call(A, "GET", `/api/mccall/browse?q=${encodeURIComponent("9876")}&st=all`);
  assert.ok(b2.items.some((x) => x.id === made.leadId), "電話番号で探して出ない");
});

// ---------- 3. はじく ----------
await t("3. はじく：同じ会社（会社名・電話）・MOCHICALL にある会社・アプローチ禁止・練習の名前。行は増えない", async () => {
  //   作ったその場で MOCHICALL のリードにもなる（2b）ので、先に「もうある会社」で止まる。どちらで止まっても行は増えない
  await fails(call(A, "POST", "/api/mccall/lead-new", NEW), 409, /前に手で作っています|もうある会社/);
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "別の名前の会社", email: "" }), 409, /前に手で作っています/);   // 電話が同じ
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, phone: "03-1111-0000", email: "", url: "" }), 409, /前に手で作っています/);   // 会社名が同じ
  const L1 = (await q(`INSERT INTO mc_call_lists (name) VALUES ('作成の試験') RETURNING id`)).rows[0].id;
  const x = await mcc.addLeadUnique({ list_id: L1, src: "csv", src_key: "0422223333", company: "株式会社 既存工業", phone: "0422-22-3333" });
  assert.equal(x.added, true, "準備の MOCHICALL のリードが入らない");
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "株式会社 既存工業", phone: "0422223333", email: "", url: "" }), 409, /もうある会社/);
  await q(`INSERT INTO approach_bans (company, phone, reason, source) VALUES ('株式会社 禁止物産', '', '試験', 'manual')`);
  await db.loadApproachBans(true);
  const bs = await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "株式会社 禁止物産", phone: "045-111-2222", email: "", url: "" }), 409, /アプローチ禁止/);
  assert.equal(bs.banSuspect.kind, "ban"); assert.equal(bs.banSuspect.items[0].company, "株式会社 禁止物産", "当たった相手を返していない");
  await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "テスト", phone: "045-333-4444", email: "", url: "" }), 400, /練習・試し/);
  assert.equal((await handRows()).length, 1, "はじいたのに行が増えた"); assert.equal(await handCount(), 1);
});

// ---------- 3b. 禁止の疑いを確かめて作る（2026-12-08 福井さん「確認してOKなら作れて、かけられるように」） ----------
await t("3b. 禁止に当たっても確かめれば作れる。MOCHICALL ではその電話の会社だけ止めない（kincall・別の電話・あとから付いた禁止は止める）", async () => {
  const BAN = { ...NEW, company: "株式会社 禁止物産", phone: "045-111-2222", email: "", url: "" };
  const r = await call(A, "POST", "/api/mccall/lead-new", { ...BAN, banOk: ["ban"] });
  assert.equal(r.ok, true);
  const row = (await handRows()).find((x) => x.row_key === r.rowKey); assert.ok(row && row.data.banOk && row.data.banOk.by === A, "確かめた印が行に無い");
  const ok = (await q(`SELECT ckey, phones, bans, by_user FROM mc_ban_ok`)).rows; assert.equal(ok.length, 1, "例外が残っていない"); assert.deepEqual(ok[0].phones, ["0451112222"]);
  //   MOCHICALL：同じ会社・同じ電話は入る（かけられる）。別の電話は止まる。
  //   作ったその場で MOCHICALL のリードにもなる（2026-12-15）ので、禁止で止まらずに入っていることを見る（もう1回入れると「もうある」になる）
  const L2 = (await q(`INSERT INTO mc_call_lists (name) VALUES ('禁止の例外の試験') RETURNING id`)).rows[0].id;
  assert.ok((await q(`SELECT 1 FROM mc_call_leads WHERE src='bales' AND company LIKE '%禁止物産%'`)).rows.length, "確かめた会社が、作ったときに MOCHICALL に入っていない");
  const a = await mcc.addLeadUnique({ list_id: L2, src: "csv", src_key: "0451112222", company: "株式会社 禁止物産", phone: "045-111-2222" });
  assert.ok(a.added || (a.dup && a.dup.kind === "tel"), `確かめた会社が禁止で止まった（${JSON.stringify(a)}）`);
  const b2 = await mcc.addLeadUnique({ list_id: L2, src: "csv", src_key: "0459990000", company: "禁止物産", phone: "045-999-0000" });
  assert.equal(b2.banned, true, "別の電話の同じ名前の会社まで通った");
  //   kincall などの判定（db.js）は今までどおり止める
  assert.ok(await db.approachBanHit({ company: "株式会社 禁止物産", phone: "045-111-2222" }), "kincall の判定まで外れた");
  //   あとから別の禁止（理由の違うもの）が付いたら、また止まる
  await q(`INSERT INTO approach_bans (company, phone, reason, source) VALUES ('', '045-111-2222', '新しく付いた禁止', 'manual')`);
  await db.loadApproachBans(true);
  //   見るのは、確かめた会社が入っているリスト（作ったときに入ったリードなら、そのリスト）
  const okId = a.added ? a.id : a.dup.lead_id;
  const okList = a.added ? L2 : (await q(`SELECT list_id FROM mc_call_leads WHERE id=$1`, [okId])).rows[0].list_id;
  const bannedIds = async () => (await mcc.withBans({ hideDnc: true }, [okList]))._banned;
  assert.deepEqual(await bannedIds(), [okId], `新しい禁止で止まらない、または確かめていない会社まで止めた`);
  await q(`DELETE FROM approach_bans WHERE reason='新しく付いた禁止'`); await db.loadApproachBans(true);
  assert.deepEqual(await bannedIds(), [], "確かめた会社がかける画面で止まる");
  //   企業リストのシートに当たったら疑いとして返し、確かめれば印（ng）を付けずに作る
  await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcNgList: { at: new Date().toISOString(), keys: ["シート商会"] } })]);
  const SH = { ...NEW, company: "株式会社 シート商会", phone: "048-222-3333", email: "", url: "" };
  const n0 = (await handRows()).length;
  const sb = await fails(call(A, "POST", "/api/mccall/lead-new", SH), 409, /企業リストのシート/);
  assert.equal(sb.banSuspect.kind, "sheet"); assert.equal((await handRows()).length, n0, "シートで止めた行が残った");
  const r2 = await call(A, "POST", "/api/mccall/lead-new", { ...SH, banOk: ["sheet"] });
  assert.equal(r2.ok, true);
  assert.equal((await q(`SELECT ng FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [HK, r2.rowKey])).rows[0].ng, null, "確かめたのにシートの印が付いた");
  await q(`UPDATE settings SET data = data - 'mcNgList' WHERE id=1`);
});

// ---------- 4. 手持ちがいっぱい ----------
await t("4. 手持ちが300件でいっぱいの人には入れない（作りかけの行も残さない）。ほかの人なら入る", async () => {
  const n0 = (await handRows()).length, c0 = await handCount();   // 3b で作った分を含めた、いまの数
  //   上限の強制は 2026-12-08 に止めた（db.js HOLD_ENFORCE=false）。止めている間は、いっぱいの人にも入ることを確かめる
  if (!db.HOLD_ENFORCE) {
    const r0 = await call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "株式会社 満杯運輸", phone: "092-555-6666", email: "", url: "", member: NB });
    assert.equal(r0.ok, true); assert.equal(await handCount(), c0 + 1); return;
  }
  const b = await fails(call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "株式会社 満杯運輸", phone: "092-555-6666", email: "", url: "", member: NB }), 409, /上限/);
  assert.equal(b.full, true);
  assert.equal((await handRows()).length, n0, "入れられなかった行が残った"); assert.equal(await handCount(), c0, "件数がずれた");
  const r = await call(A, "POST", "/api/mccall/lead-new", { ...NEW, company: "株式会社 満杯運輸", phone: "092-555-6666", email: "", url: "", member: NM });
  assert.equal(r.ok, true); assert.equal(await handCount(), c0 + 1);
});

// ---------- 5. 重さ ----------
await t(`5. 重さ：主のリスト2万件・手で作ったリスト5千件・${SCALE.users}人で、1社作るのが重くない`, async () => {
  const ppl = Array.from({ length: SCALE.users }, (_, i) => `重さ 人${i}`);
  //   1人250社（上限300の手前）＋未割り振りの残りで、主のリストを2万件にする
  for (let i = 0; i < ppl.length; i++) await putMany(ppl[i], `p${i}_`, 250);
  await putMany("", "u", 20000 - 250 * ppl.length);
  const hr = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [HK])).rows[0].run_at;
  for (let i = 0; i < 5000; i += 1000) {
    const rows = Array.from({ length: 1000 }, (_, j) => ({ k: `hz${i + j}`, d: { companyName: `株式会社 手${i + j}`, companyTel1: `011-${String(100 + ((i + j) % 900))}-${String((i + j) % 10000).padStart(4, "0")}` } }));
    await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) SELECT $1, x.k, x.d, $2 FROM jsonb_to_recordset($3::jsonb) AS x(k text, d jsonb)`, [HK, hr, JSON.stringify(rows)]);
  }
  await db.mcBalesFactsReady().catch(() => {});
  let k = 0;
  //   PGlite は同じ Node の中で DB も動くので、止まった時間に DB の時間も入る（本番の PostgreSQL では入らない）。全体の時間で判定する
  await perf("リードを1社作る（主2万・手5千・30人）", async () => {
    k++; const r = await call(A, "POST", "/api/mccall/lead-new", { company: `株式会社 重さ${k}`, phone: `0120-77-${String(1000 + k)}`, member: ppl[k % ppl.length] });
    assert.equal(r.ok, true);
  }, { ms: 3000, block: 3000 });
});

// ---------- 6. 電話なし・メールだけでも作れる（2026-12-15 福井さん「電話なしでもメールがあればリードを作れるように」）----------
await t("6. 電話が空でもメールがあれば作れて、MOCHICALL のリードになる。電話もメールも空なら 400", async () => {
  await fails(call(A, "POST", "/api/mccall/lead-new", { company: "株式会社 連絡なし", phone: "", email: "", member: NM }), 400, /電話番号かメールアドレス/);
  const r = await call(A, "POST", "/api/mccall/lead-new", { company: "株式会社 メールだけ商会", phone: "", email: "Saiyo@MailOnly.example.co.jp", person: "佐藤", member: NM });
  assert.equal(r.ok, true); assert.ok(r.leadId > 0, "MOCHICALL のリードの番号が返らない");
  const d = (await q(`SELECT data FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [HK, r.rowKey])).rows[0].data;
  assert.equal(d.email, "saiyo@mailonly.example.co.jp"); assert.equal(d.companyTel1, undefined, "空の電話が入った");
  const c = (await q(`SELECT company, phone FROM mc_call_leads WHERE id=$1`, [r.leadId])).rows[0];
  assert.equal(c.company, "株式会社 メールだけ商会"); assert.ok(!String(c.phone || "").replace(/\D/g, ""), "電話の無いリードに番号が付いた");
  //   電話なしの2社目（別の会社）も作れる（空の電話どうしを同じ会社とみなさない）
  const r2 = await call(A, "POST", "/api/mccall/lead-new", { company: "株式会社 メールだけ工業", email: "jinji@mailonly2.example.co.jp", member: NM });
  assert.equal(r2.ok, true);
  //   同じ会社名はこれまでどおり止まる
  await fails(call(A, "POST", "/api/mccall/lead-new", { company: "株式会社 メールだけ商会", email: "x@mailonly.example.co.jp", member: NM }), 409, /前に手で作っています|もうある会社/);
});

say(`\n${failed ? "NG" : "OK"}  ${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
