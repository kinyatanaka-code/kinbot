// 切り口に足りない情報の Web 調べ（server/mccutweb.js）の試験（2026-11-30 福井さん「Claude や Gemini に頼らずに、Web 検索とスクレイピングで
//   切り口の不足情報をすべてのかけるリストで」）
//
// 何を確かめるか：
//   A. 抜き出し（通信なし）：会社概要の表の住所 → 都道府県・市区町村（支店は拾わない・郵便番号の行でも）／事業内容（メニューの並びは拾わない）／
//      ATS のリンク（会社ごとのページだけ・ベンダーのトップや勤怠のジョブカンは数えない・MOCHICA は競合と分ける）／会社概要・採用ページの選び方／
//      危ない先（localhost・IP の直書き・変なポート）は読まない／robots.txt／Shift_JIS のサイトを文字化けせずに読む
//   B. 1社の流れ（偽のサイト・偽の検索・偽の gBizINFO）：足りない項目だけ調べる・検索は上限の内側だけ・robots.txt で断られたら読まない・
//      足りないものが無い会社は何もしない
//   C. 本物のサーバーと手元の DB：調べる会社は切り口と同じ範囲（閉じたリストは外す・保管のリストは入れる）、同じ会社は1回だけ、
//      保存した値が切り口（都道府県・業種・業界・競合 ATS・公式 LINE・採用区分・採用人数）に出る（元のデータの住所があればそちらが先）、
//      状態の API・始める／止める（管理者だけ）・1社だけ試す（外につながらなくても落ちない）
//
// 本番に何も届かないように：データベースは手元の PGlite（メモリの中だけ）。外への通信は Node の入口で全部断る。鍵の入った環境変数は消してから起動する。
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ（dev/demo など）> node dev/mccutweb_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8395, PG_PORT = 18395;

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
const outside = [];
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  outside.push(url.hostname);
  throw new TypeError(`試験のため外部（${url.hostname}）にはつなぎません`);
};
const stub = "export const chromium={launch:async()=>{throw new Error('試験ではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数 ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";   // 下で MCCALL_ の環境変数を消す前に読む
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" }, USER = { email: "is@test.local", name: "試験 インサイド" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_NIGHT_OFF: "1", MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_SEARCH_GAP_MS: "300",
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}

// ====================== A. 抜き出し（通信なし） ======================
const W = await import(pathToFileURL(path.join(ROOT, "server", "mccutweb.js")).href);
const ABOUT = `<html><body><nav><a href="/">トップ</a> <a href="/company/">会社概要</a> <a href="/recruit/">採用情報</a></nav>
  <table><tr><th>会社名</th><td>株式会社テスト製作所</td></tr><tr><th>大阪支店</th><td>〒530-0001 大阪府大阪市北区梅田1-1</td></tr>
  <tr><th>本社所在地</th><td>〒600-8000<br>京都府京都市下京区四条通1-1</td></tr><tr><th>事業内容</th><td>金属部品の製造。自動車向けの部品を作っています</td></tr>
  <tr><th>従業員数</th><td>120名（2026年4月）</td></tr></table></body></html>`;
await t("A1 会社概要の表から本社の住所（支店は拾わない）・事業内容・従業員数", () => {
  const L = W.textLines(ABOUT);
  assert.equal(W.addressOf(L).city, "京都府京都市");
  assert.equal(W.addressOf(L).pref, "京都府");
  assert.equal(W.industryOf(L), "金属部品の製造");
});
await t("A2 見出しが無くても郵便番号の行から住所／メニューの並びは事業内容にしない", () => {
  assert.equal(W.addressOf(W.textLines("<p>お問い合わせ</p><p>〒460-0001 愛知県名古屋市中区三の丸1-1 TEL 052-000-0000</p>")).pref, "愛知県");
  assert.equal(W.industryOf(W.textLines("<p>事業内容 会社概要 採用情報 お問い合わせ</p>")), "");
  assert.equal(W.addressOf(W.textLines("<p>電話 03-0000-0000</p>")), null);
});
await t("A3 ATS は会社ごとのページだけ（ベンダーのトップ・勤怠のジョブカンは数えない）・MOCHICA は分ける", () => {
  const a = W.atsOfUrls(["https://hrmos.co/pages/abc/jobs", "https://hrmos.co/", "https://www.en-gage.net/", "https://jobcan.jp/", "https://snar.jp/abc", "https://mochica.jp/entry/x", "https://example.com/"]);
  assert.deepEqual(a.map((x) => x.name), ["HRMOS", "sonar ATS", "MOCHICA"]);
});
await t("A4 会社概要・採用のページを選ぶ（同じ会社のサイトの中だけ。PDF は選ばない）", () => {
  const ls = W.linksOf(`<a href="/company/">会社概要</a><a href="/recruit/">採用情報</a><a href="https://other.example.com/about">他社の会社概要</a><a href="/a.pdf">会社案内PDF</a>`, "https://www.test.co.jp/");
  assert.deepEqual(W.pickPages(ls, "https://www.test.co.jp/"), { about: "https://www.test.co.jp/company/", recruit: "https://www.test.co.jp/recruit/" });
});
await t("A5 危ない先（localhost・IP の直書き・変なポート・社内の名前）は読まない", () => {
  for (const u of ["http://localhost/", "http://127.0.0.1/", "http://10.0.0.5/", "http://foo.railway.internal/", "https://www.test.co.jp:8080/", "file:///etc/passwd", "https://user:pw@test.co.jp/"]) assert.equal(W.safeUrl(u), "", u);
  assert.equal(W.safeUrl("https://www.test.co.jp/a"), "https://www.test.co.jp/a");
});
await t("A5b 末尾のドット・社内の IP を指す名前・社内への飛び先は読まない", async () => {
  for (const u of ["http://localhost./", "http://LOCALHOST../x", "https://10.0.0.1.nip.io/", "http://0x7f000001/"]) assert.equal(W.safeUrl(u), "", u);
  for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "::1", "::ffff:127.0.0.1", "fd00::1"]) assert.equal(W.privateIp(ip), true, ip);
  assert.equal(W.privateIp("203.0.113.7"), false);
  let hits = 0; const ok = async () => { hits++; return new Response("<p>x</p>", { status: 200, headers: { "content-type": "text/html" } }); };
  const r1 = await W.fetchHtml("https://evil.example.com/", { lookup: async () => ["10.0.0.5"], fetchFn: ok });
  assert.equal(r1.err, "社内向けの IP を指している"); assert.equal(hits, 0);
  const r2 = await W.fetchHtml("https://www.go.example.com/", { lookup: async () => ["203.0.113.7"], fetchFn: async () => new Response("", { status: 302, headers: { location: "http://localhost./admin" } }) });
  assert.equal(r2.err, "読まない先に飛ばされた");
  const r3 = await W.fetchHtml("https://www.go.example.com/", { lookup: async () => ["203.0.113.7"], allow: async () => false, fetchFn: async () => new Response("", { status: 301, headers: { location: "https://other.example.org/" } }) });
  assert.equal(r3.err, "飛び先の robots.txt で断られた");
});
await t("A6 robots.txt（すべてのロボット向けの Disallow を守る・Allow が長ければ読める）", () => {
  const txt = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nAllow: /private/ok/";
  assert.equal(W.robotsAllows(txt, "/company/"), true);
  assert.equal(W.robotsAllows(txt, "/private/x"), false);
  assert.equal(W.robotsAllows(txt, "/private/ok/y"), true);
  assert.equal(W.robotsAllows("", "/x"), true);
  //   続けて書いた User-agent は1つの組／* と $ のパターン
  assert.equal(W.robotsAllows("User-agent: a\nUser-agent: *\nDisallow: /x/", "/x/1"), false);
  assert.equal(W.robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/company/"), true);
  assert.equal(W.robotsAllows("User-agent: *\nDisallow: /*.pdf$", "/a/b.pdf"), false);
});
await t("A7 Shift_JIS のサイトも文字化けせずに読む", async () => {
  const sj = Buffer.from("967b8ed08f8a8ddd926e8146938c8b9e93738d608be6", "hex");
  const html = Buffer.concat([Buffer.from('<html><head><meta charset="Shift_JIS"></head><body><p>'), sj, Buffer.from("</p></body></html>")]);
  const r = await W.fetchHtml("https://www.sjis.co.jp/", { lookup: async () => ["203.0.113.7"], fetchFn: async () => new Response(html, { status: 200, headers: { "content-type": "text/html" } }) });
  assert.equal(W.addressOf(W.textLines(r.html)).pref, "東京都");
});

// ====================== B. 1社の流れ（偽のサイト・偽の検索） ======================
const SITE = "https://www.test-seisakusho.co.jp";
const PAGES = {
  [`${SITE}/robots.txt`]: "User-agent: *\nDisallow: /private/",
  [`${SITE}/`]: `<html><head><meta name="description" content="金属加工の会社です"></head><body><a href="/company/">会社概要</a> <a href="/recruit/">採用情報</a> <a href="https://lin.ee/abcdEF">LINE で友だち追加</a></body></html>`,
  [`${SITE}/company/`]: ABOUT,
  [`${SITE}/recruit/`]: `<html><body><h1>新卒採用</h1><p>2028年卒 新卒採用 エントリー受付中です。</p><p>募集職種：製造スタッフ</p><a href="https://hrmos.co/pages/testseisaku/jobs">応募する</a></body></html>`,
  "https://www.robots-ng.co.jp/robots.txt": "User-agent: *\nDisallow: /",
};
const seen = [];
const fakeFetch = async (u) => { seen.push(u); const b = PAGES[u]; if (b == null) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
  return new Response(b, { status: 200, headers: { "content-type": u.endsWith("robots.txt") ? "text/plain" : "text/html; charset=utf-8" } }); };
let searches = 0, enq = [];
const deps = { fetchFn: fakeFetch, lookup: async () => ["203.0.113.7"], gap: 0, gbizOn: false, now: new Date("2026-11-30T03:00:00Z"), enqueueMynavi: (c) => { enq.push(c); return 1; },
  search: async (q) => { searches++; return [{ url: `${SITE}/`, title: "株式会社テスト製作所｜会社概要", desc: "株式会社テスト製作所 〒600-8000 京都府京都市下京区" }, { url: "https://job.mynavi.jp/28/pc/search/corp1/outline.html", title: "株式会社テスト製作所 マイナビ", desc: "" }]; } };
const ALL = { pref: true, gyoshu: true, recruit: true, ats: true, line: true, mynavi: true };
let B1;
await t("B1 足りない項目をすべて：検索で公式サイト → トップ・会社概要・採用ページを読んで埋める", async () => {
  B1 = await W.runCompany({ company: "株式会社テスト製作所", need: { ...ALL } }, deps);
  const d = B1.data;
  assert.equal(searches, 1);
  assert.equal(d.searched, true);
  assert.equal(d.pref, "京都府"); assert.equal(d.city, "京都府京都市");
  assert.ok(/検索|公式サイト/.test(d.prefBy), d.prefBy);
  assert.equal(d.gyoshu, "金属部品の製造"); assert.equal(d.gyokai, "製造業");
  assert.deepEqual(d.ats, ["HRMOS"]); assert.equal(d.atsOther, "HRMOS"); assert.equal(d.mochica, false);
  assert.equal(d.line, "あり"); assert.equal(d.lineUrl, "https://lin.ee/abcdEF");
  assert.ok(/新卒/.test(d.hiring || ""), `採用：${d.hiring}`);
  assert.equal(d.employees, "120名");
  assert.deepEqual(enq, ["株式会社テスト製作所"]);
  assert.ok(seen.includes(`${SITE}/robots.txt`), "robots.txt を先に読む");
  assert.ok(d.pages <= 3, `ページ ${d.pages}`);
  assert.deepEqual(B1.steps.map((s) => s.k), ["need", "have", "gbiz", "site", "read", "mynavi"]);
  assert.equal(B1.steps.find((s) => s.k === "read").st, "ok");
});
await t("B1b 自動の調べ（enqueueMynavi: null）では、AI と有料の検索を使うマイナビの調べに回さない（2026-12-25）", async () => {
  const n = enq.length; const r = await W.runCompany({ company: "株式会社テスト製作所", need: { mynavi: true } }, { ...deps, enqueueMynavi: null });
  assert.equal(enq.length, n); assert.equal(r.steps.find((x) => x.k === "mynavi").st, "skip"); assert.deepEqual(r.data.left, []);
  //   自動で回すところは必ず null を渡し、夜の窓の外では会社を選ばない
  const src = fs.readFileSync(path.join(ROOT, "server", "mccutweb.js"), "utf8");
  assert.match(src, /one\(t, \{ enqueueMynavi: null, \.\.\.deps \}\)/); assert.match(src, /if \(!inNight\(\)\) \{ _queue = \[\]; return; \}/);
});
await t("B2 検索の上限に達していたら検索しない（明日に回す）", async () => {
  const before = searches;
  const r = await W.runCompany({ company: "株式会社上限", need: { pref: true } }, { ...deps, canSearch: () => false });
  assert.equal(searches, before);
  assert.equal(r.steps.find((s) => s.k === "site").st, "none");
  assert.deepEqual(r.data.left, ["pref"]);
});
await t("B3 robots.txt で断られたサイトは読まない", async () => {
  const r = await W.runCompany({ company: "株式会社ロボ", web: "www.robots-ng.co.jp", need: { pref: true, ats: true } }, deps);
  assert.equal(r.steps.find((s) => s.k === "read").st, "fail");
  assert.ok(!seen.includes("https://www.robots-ng.co.jp/"), "トップを読んでいない");
});
await t("B4 足りないものが無い会社は何もしない／手持ちの企業調査だけで埋まればサイトを読まない", async () => {
  const before = seen.length;
  const r0 = await W.runCompany({ company: "株式会社十分", need: {} }, deps);
  assert.equal(r0.steps[0].st, "skip"); assert.deepEqual(r0.data.filled, []);
  const r1 = await W.runCompany({ company: "株式会社手持ち", need: { pref: true, gyoshu: true }, research: { location: "福岡県福岡市博多区1-1", biz: "建設業（土木工事）" } }, deps);
  assert.equal(r1.data.pref, "福岡県"); assert.equal(r1.data.gyokai, "建設業");
  assert.equal(r1.steps.find((s) => s.k === "read").st, "skip");
  assert.equal(seen.length, before, "通信していない");
});

// ====================== C. 本物のサーバーと手元の DB ======================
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
await call(A, "GET", "/api/mochica/bales/lists");   // リスト管理の表を作らせる（属性の計算が読む）
await call(A, "GET", "/api/mccall/cutweb");   // 表を作らせる
// 起動の120秒後に BALES のリストを SHOBO へ自動で移す処理が走ると、試験の途中でリードが増えて数がずれる。試験では移さない
await q(`INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = settings.data || EXCLUDED.data`, [JSON.stringify({ mcBalesMigrate: { at: new Date().toISOString(), by: "試験では移さない" } })]);
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('Web 調べ 試験','{}') RETURNING id`)).rows[0].id;
const LS = (await q(`INSERT INTO mc_call_lists (name, members, stock) VALUES ('保管 試験','{}',true) RETURNING id`)).rows[0].id;
const LC = (await q(`INSERT INTO mc_call_lists (name, members, closed) VALUES ('閉じた 試験','{}',true) RETURNING id`)).rows[0].id;
const lead = async (list, key, company, phone, data = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data) VALUES ($1,'csv',$2,$3,$4,$5) RETURNING id`, [list, key, company, phone, JSON.stringify(data)])).rows[0].id;
await lead(L1, "x1", "株式会社テスト製作所", "06-1234-5678");                                   // 電話は大阪 → Web の住所（京都）が先
await lead(LS, "x1b", "株式会社テスト製作所", "06-1234-5679");                                  // 同じ会社が保管のリストにも（1回だけ調べる）
await lead(L1, "x2", "株式会社住所あり", "03-1111-2222", { 住所: "東京都千代田区丸の内1-1", 業種: "ソフトウェア" });
await lead(LS, "x3", "株式会社保管だけ", "052-111-2222");
await lead(LC, "x4", "株式会社閉じた", "011-111-2222");
await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 属性（seg）を計算させる
const cutVals = async (k) => { const d = await call(A, "POST", "/api/mccall/cuts", { filters: {} }); return Object.fromEntries(((d.cuts.find((c) => c.k === k) || {}).items || []).map((x) => [x.v, x.n])); };

let picked;
await t("C1 調べる会社は全件のリード（保管・閉じたリストも入る）・かけるリストの会社が先・同じ会社は1回", async () => {
  picked = await W.pickCompanies(20);
  const names = picked.map((x) => x.company);
  assert.deepEqual([...names].sort(), ["株式会社テスト製作所", "株式会社住所あり", "株式会社保管だけ", "株式会社閉じた"].sort());
  assert.equal(names[names.length - 1], "株式会社閉じた", "閉じたリストだけの会社は最後");
  const ts = picked.find((x) => x.company === "株式会社テスト製作所");
  assert.equal(ts.need.pref, true, "電話からの推定だけなので住所が足りない"); assert.equal(ts.need.gyoshu, true);
  const ad = picked.find((x) => x.company === "株式会社住所あり");
  assert.equal(ad.need.pref, false); assert.equal(ad.need.gyoshu, false);
});
await t("C2 保存した値が切り口に出る（都道府県・業種・業界・競合 ATS・公式 LINE・採用区分）", async () => {
  const before = await cutVals("pref");
  assert.equal(before["大阪府"], 2, JSON.stringify(before));
  const ts = picked.find((x) => x.company === "株式会社テスト製作所");
  const out = await W.runCompany(ts, { ...deps, now: new Date() });
  out.data.headcount = "5名";   // 採用人数の切り口も確かめる（抜き出しは recruitFacts の試験で見ている）
  await W.saveCompany(ts, out);
  const pref = await cutVals("pref");
  assert.equal(pref["京都府"], 2, JSON.stringify(pref)); assert.equal(pref["大阪府"], undefined);
  assert.equal(pref["東京都"], 1, "元のデータの住所はそのまま");
  assert.equal((await cutVals("gyoshu"))["金属部品の製造"], 2);
  assert.equal((await cutVals("gyokai"))["製造業"], 2);
  assert.equal((await cutVals("competitor"))["競合 ATS のリンクあり（Web・要確認）"], 2);
  assert.equal((await cutVals("line"))["公式 LINE あり（企業調査）"], 2);
  assert.equal((await cutVals("segments"))["新卒"], 2);
  assert.equal((await cutVals("hires"))["3〜5名"], 2);
});
await t("C3 調べ終えた会社は次に選ばれない（調べ直す時刻まで）", async () => {
  const again = await W.pickCompanies(20);
  assert.ok(!again.some((x) => x.company === "株式会社テスト製作所"));
});
await t("C4 状態の API：項目ごとの埋まり具合と段ごとの結果", async () => {
  const d = await call(A, "GET", "/api/mccall/cutweb?fresh=1");
  assert.equal(d.on, false, "デプロイしただけでは動かない");
  const f = Object.fromEntries(d.fields.map((x) => [x.k, x]));
  assert.equal(f.pref.web, 2); assert.equal(f.pref.src, 1); assert.equal(f.pref.unknown, 2);   // 保管だけ・閉じた
  assert.equal(f.gyoshu.web, 2);
  assert.equal(d.today.n, 1); assert.equal(d.today.searched, 1);
  assert.equal(d.steps.find((s) => s.k === "read").ok, 1);
  assert.equal(d.recent[0].company, "株式会社テスト製作所");
  assert.equal(d.companies, 4);   // 全件の会社（閉じたリストも入る。2つのリストにあるテスト製作所は1社）
});
await t("C5 始める／止めるは管理者だけ", async () => {
  const ng = await call(U, "POST", "/api/mccall/cutweb/switch", { on: true }, { ok: false });
  assert.ok(ng.status === 403 || ng.status === 401, `status ${ng.status}`);
  assert.equal((await call(A, "POST", "/api/mccall/cutweb/switch", { on: true })).on, true);
  assert.equal((await call(A, "GET", "/api/mccall/cutweb")).on, true);
  assert.equal((await call(A, "POST", "/api/mccall/cutweb/switch", { on: false })).on, false);
});
await t("C5b 「始める」で自動の調べが動き、止めたら新しい会社には手を付けない（動いていた分は最後まで終えて保存する）", async () => {
  for (let i = 0; i < 120 && (await call(A, "GET", "/api/mccall/cutweb")).running > 0; i++) await new Promise((r) => setTimeout(r, 1000));
  assert.equal((await call(A, "GET", "/api/mccall/cutweb")).running, 0);
  const rows = (await q(`SELECT company FROM mc_cut_web ORDER BY company`)).rows.map((r) => r.company);
  assert.ok(rows.includes("株式会社保管だけ"), JSON.stringify(rows));
});
await t("C5c 状態の API は管理者だけ・MCCALL_CUTWEB=0 のときは1社だけ試すも読まない", async () => {
  const ng = await call(U, "GET", "/api/mccall/cutweb", null, { ok: false });
  assert.ok(ng.status === 403 || ng.status === 401, `status ${ng.status}`);
  process.env.MCCALL_CUTWEB = "0";
  try { assert.equal((await call(A, "POST", "/api/mccall/cutweb/try", { company: "株式会社保管だけ" }, { ok: false })).status, 400); }
  finally { delete process.env.MCCALL_CUTWEB; }
});
await t("C6 1社だけ試す：範囲に無い会社は断る・外につながらなくても落ちずに段ごとの結果を返す", async () => {
  const nf = await call(A, "POST", "/api/mccall/cutweb/try", { company: "株式会社どこにもない" }, { ok: false });
  assert.equal(nf.status, 404);
  const r = await call(A, "POST", "/api/mccall/cutweb/try", { company: "株式会社保管だけ" });
  assert.equal(r.company, "株式会社保管だけ");
  assert.ok(r.steps.length >= 3, JSON.stringify(r.steps));
  assert.ok(["fail", "none"].includes(r.steps.find((s) => s.k === "site").st), JSON.stringify(r.steps));
  const row = (await q(`SELECT next_at FROM mc_cut_web WHERE company = '株式会社保管だけ'`)).rows[0];
  assert.ok(row && new Date(row.next_at) - Date.now() < 4 * 86400e3, "失敗は3日後に調べ直す");
});

await t("C7 調査表（CSV）の公式 LINE あり：確かめだけでは書かない・書くと切り口に出る・自動読みの「なし」で戻らない・管理者だけ", async () => {
  const rows = [{ company: "保管だけ 採用担当", names: ["株式会社保管だけ", "保管だけ"], url: "https://lin.ee/zzzz" }, { company: "株式会社住所あり", names: ["株式会社住所あり"] },
    { company: "株式会社どこにもない", names: ["株式会社どこにもない"] }, { company: "媒体", names: ["あいう媒体"] }];
  const ng = await call(U, "POST", "/api/mccall/cuts/line-import", { rows }, { ok: false });
  assert.ok(ng.status === 403 || ng.status === 401, `status ${ng.status}`);
  const AR = "公式 LINE あり（企業調査）";
  const before = (await cutVals("line"))[AR] || 0;
  const dry = await call(A, "POST", "/api/mccall/cuts/line-import", { rows });
  assert.equal(dry.apply, false); assert.equal(dry.written, 0); assert.equal(dry.matched, 2, JSON.stringify(dry));
  assert.deepEqual(dry.unmatched.sort(), ["媒体", "株式会社どこにもない"].sort());
  assert.equal((await cutVals("line"))[AR] || 0, before, "確かめだけでは数が変わらない");
  const r = await call(A, "POST", "/api/mccall/cuts/line-import", { rows, apply: true });
  assert.equal(r.written, 2, JSON.stringify(r));
  const after = (await cutVals("line"))[AR] || 0;
  assert.equal(after - before, 2, `切り口に出る（${before}→${after}）`);
  const row = (await q(`SELECT data FROM mc_cut_web WHERE company = '株式会社保管だけ'`)).rows[0].data;
  assert.equal(row.line, "あり"); assert.equal(row.lineSrc, "csv"); assert.equal(row.lineUrl, "https://lin.ee/zzzz");
  const again = await call(A, "POST", "/api/mccall/cuts/line-import", { rows, apply: true });
  assert.equal(again.written, 0); assert.equal(again.already, 2, "2回目は触らない");
  // その後の自動読みが「なし」と読んでも、調査表の「あり」は戻らない
  await W.saveCompany({ ckey: "保管だけ", company: "株式会社保管だけ" }, { data: { v: W.WEB_V, line: "なし", filled: ["line"], need: [] }, steps: [] });
  assert.equal((await q(`SELECT data->>'line' AS l FROM mc_cut_web WHERE ckey = '保管だけ'`)).rows[0].l, "あり");
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
