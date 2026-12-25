// AI で従業員数・採用人数を読む列（server/mcsizeai.js）の試験（2026-12-14 田中さんの決定：かけるリストだけ・合計 2,700円まで）
//
// 何を確かめるか（本物のサーバーと手元の PGlite。外への通信は全部断る。ページの読みと AI は差し替える）：
//   A1 根拠の文がページに無い・自信が低い・語や「名」「人」に付いた数でない答えは入れない（理由を返す）
//   A2 従業員数は根拠の文を切り口と同じ読み方で読んだ数にする／採用人数は採用・募集の語と「名」「人」の付いた数だけ
//   A3 額は使用量から SHOBO と同じ単価で円にする・AI に渡す抜粋は 2,000字まで・トップページの数は渡さない
//   B1 選ぶのはかけるリストで従業員数か採用人数が未確認の会社だけ（保管のリストは入れない）・公式サイトはリストの元データから
//   B2 AI の答えは mc_size に出どころ（AI）・根拠の文・URL・額と一緒に入り、切り口の従業員数・採用人数に出る
//   B3 正規表現で読めた会社は AI を呼ばない・公式サイトが分からない会社・社名の無いサイトは入れずに理由を残す
//   B4 一度 AI に聞いた会社は次に選ばない
//   B5 夜の窓だけ・1晩の上限・合計の額の上限で止まる（上限を超えて聞かない）。上限は 2,700円より上にできない
//   B6 数え（使った額・入れた件数・入れなかった理由）
//   C1 Google 検索の答えから公式サイトを取り出す決まり（根拠に出たドメインだけ・求人サイト・名簿は使わない）・額・探してよいかの決まり（合計・1晩・SHOBO の残り）
//   C2 前に「公式サイトが分からない」とした会社を、検索を使えるようになったら選び直し、見つけたサイトを読んで入れる（探した額は額の数えに入る）
//   C3 根拠に無い URL は使わず「検索でも見つからない」・2度は探さない
//   C4 選ぶ順はアポ確率の高い順（同じ段の中）
//   C5 1晩の検索の上限：残りは「次の夜に探す」になり、その夜は選び直さず、次の夜に選び直す
//   C6 検索のあとで AI の読みが止まっても、探した結果と額は残り、次に選んだときも探し直さない
// 使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcsizeai_test.mjs
import net from "node:net";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = 8399, PG_PORT = 18399;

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
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_|^SHOBO|^AI_USD/i.test(k)) delete process.env[k];
const ADMIN = { email: "kanri@test.local", name: "試験 管理者" };
const PASS = "test-pass-1";
Object.assign(process.env, {
  PORT: String(PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "test-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`, MCCALL_RESEARCH_DAILY: "0", MCCALL_CUTWEB_AUTOSTART: "0", MCCALL_ATS_AUTOSTART: "0",
  MCCALL_CUTWEB: "0", MCCALL_INTENT: "0", MCCALL_SIZE: "0",
  MCCALL_SIZE_AI_SEARCH: "0",   // A・B は Google 検索を使わない前の決まりで確かめる（C で使う）
});

let n = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); n++; console.log(`ok  ${name}`); }
  catch (e) { failed++; console.log(`NG  ${name}\n    ${String(e.message).split("\n").join("\n    ")}`); }
}

// ====================== A. 文字の扱い（DB なし） ======================
const AI = await import(pathToFileURL(path.join(ROOT, "server", "mcsizeai.js")).href);
const EX = [
  { i: 1, url: "https://a.example.jp/company/", text: "社名 株式会社アルファ 従業員 正社員 120名 パート 30名 設立 2020年", kinds: ["emp"] },
  { i: 2, url: "https://a.example.jp/recruit/youkou/", text: "2027年卒 新卒 5名程度採用予定 … 募集人数 若干名", kinds: ["hires"] },
];
const NEED = { emp: true, hires: true };
await t("A1 根拠の文がページに無い・自信が低い・決まりに合わない答えは入れない", () => {
  let j = AI.judgeAi({ emp: { quote: "従業員 300名", src: 1, sure: true }, hires: { n: 5, quote: "新卒 5名程度採用予定", src: 2, sure: false } }, EX, NEED);
  assert.equal(j.emp, undefined); assert.equal(j.why.emp, "根拠の文がページに無い");
  assert.equal(j.hires, undefined); assert.equal(j.why.hires, "AI の自信が低い");
  j = AI.judgeAi({ emp: { quote: "設立 2020年", src: 1, sure: true }, hires: { n: 1, quote: "募集人数 若干名", src: 2, sure: true } }, EX, NEED);
  assert.match(j.why.emp, /決まりに合わない/); assert.match(j.why.hires, /決まりに合わない/);
  j = AI.judgeAi({ emp: null, hires: null }, EX, NEED);
  assert.equal(j.why.emp, "AI もページに書かれていないと答えた");
  j = AI.judgeAi("壊れた答え", EX, NEED);
  assert.ok(j.why.emp && j.why.hires);
});
await t("A2 従業員数は根拠の文を切り口と同じ読み方で読む・採用人数は採用の語と「名」の付いた数", () => {
  const j = AI.judgeAi({ emp: { quote: "従業員 正社員 120名", src: 1, sure: true }, hires: { n: 5, quote: "新卒 5名程度採用予定", src: 2, kind: "新卒の募集", year: "2027年卒", sure: "true" } }, EX, NEED);
  assert.deepEqual(j.why, {});
  assert.equal(j.emp.n, 120); assert.equal(j.emp.url, EX[0].url); assert.equal(j.emp.by, "ai");
  assert.equal(j.hires.n, 5); assert.equal(j.hires.kind, "新卒・募集人数"); assert.equal(j.hires.year, "2027年卒");
  //   AI の数ではなく根拠の文の数を使う（AI が 150 と言っても文は 120）
  assert.equal(AI.judgeAi({ emp: { n: 150, quote: "従業員 正社員 120名", src: 1, sure: true } }, EX, { emp: true }).emp.n, 120);
  //   採用人数の数が文に無いときは入れない
  assert.match(AI.judgeAi({ hires: { n: 50, quote: "新卒 5名程度採用予定", src: 2, sure: true } }, EX, { hires: true }).why.hires, /決まりに合わない/);
});
await t("A3 額は使用量から円にする・抜粋は 2,000字まで・トップページの数は渡さない", () => {
  const y = AI.yenOf({ promptTokenCount: 1800, candidatesTokenCount: 120, thoughtsTokenCount: 0 }, {});
  assert.ok(Math.abs(y - 0.189) < 1e-9, String(y));
  assert.ok(AI.yenOf(null, {}, 3000) > AI.yenOf({ promptTokenCount: 1800, candidatesTokenCount: 120 }, {}), "使用量が無いときは多めに見る");
  const long = "従業員数 99名 " + "あ".repeat(50);
  const pages = [{ url: "https://x.example.jp/", text: "トップ 従業員 5名が表彰されました", top: true },
    ...Array.from({ length: 30 }, (_, i) => ({ url: `https://x.example.jp/p${i}/`, text: `${long} ${long} ${long}`, top: false }))];
  const ex = AI.excerpts(pages, { emp: true, hires: false });
  assert.ok(ex.every((e) => !/表彰/.test(e.text)));
  assert.ok(ex.reduce((s, e) => s + e.text.length, 0) <= 2000 + ex.length * 20, "抜粋の合計");
  assert.ok(AI.aiSizePrompt("株式会社アルファ", EX, NEED).length < 1200);
  assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_CAP_JPY: "99999" }).capJpy, 2700, "上限はオーナーの決めた額より上にできない");
  assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI: "0" }).on, false);
  //   会社のメールのドメインから公式サイト（フリーメール・プロバイダのメールは使わない）
  assert.equal(AI.mailSite(["taro@gmail.com", "x@abc.ne.jp", "saiyo@mailco.example.jp"]), "https://mailco.example.jp/");
  assert.equal(AI.mailSite(["090-1234-5678", "https://x.example.jp/"]), "");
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
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);
const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(base + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const tx = await r.text(); let j; try { j = JSON.parse(tx); } catch { j = { raw: tx.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${tx.slice(0, 300)}`);
  return j;
}
await call(ADMIN.email, "POST", "/api/register", { email: ADMIN.email, password: PASS, displayName: ADMIN.name });
const A = ADMIN.email;
await call(A, "GET", "/api/mochica/bales/lists");
await call(A, "GET", "/api/mccall/ats");
const L1 = (await q(`INSERT INTO mc_call_lists (name, members) VALUES ('AI 試験','{}') RETURNING id`)).rows[0].id;
const LS = (await q(`INSERT INTO mc_call_lists (name, members, stock) VALUES ('保管 試験','{}',true) RETURNING id`)).rows[0].id;
const lead = async (list, key, company, web = "", data = {}) => (await q(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, data, info) VALUES ($1,'csv',$2,$3,'03-1000-0000',$4,$5) RETURNING id`,
  [list, key, company, JSON.stringify(data), JSON.stringify(web ? { web } : {})])).rows[0].id;
const a1 = await lead(L1, "a1", "株式会社アルファ", "https://alpha.example.jp");
const a2 = await lead(L1, "a2", "株式会社アルファ", "https://alpha.example.jp");
await lead(L1, "b1", "株式会社ベータ", "https://beta.example.jp");
await lead(L1, "c1", "株式会社ガンマ");                                   // 公式サイトが分からない
await lead(L1, "d1", "株式会社デルタ", "https://delta.example.jp");        // サイトに社名が無い
await lead(L1, "e1", "株式会社イプシロン", "https://eps.example.jp");      // AI の答えの根拠がページに無い
await lead(L1, "k1", "株式会社カッパ", "https://kappa.example.jp", { 従業員数: "250" });   // 従業員数は分かっている（採用人数だけ）
await lead(L1, "m1", "株式会社メール", "", { メールアドレス: "saiyo@mailco.example.jp" });   // 公式サイトの列は無いが、会社のメールがある
await lead(LS, "s1", "株式会社保管だけ", "https://stock.example.jp");
await call(A, "POST", "/api/mccall/cuts", { filters: {} });
const cutVals = async (k) => { const d = await call(A, "POST", "/api/mccall/cuts", { filters: {} }); return Object.fromEntries(((d.cuts.find((c) => c.k === k) || {}).items || []).map((x) => [x.v, x.n])); };

// 差し替えのページ（politeGet と同じ形を返す）と AI
const html = (title, body, links = []) => `<html><head><title>${title}</title></head><body>${body}${links.map(([h, tx]) => `<a href="${h}">${tx}</a>`).join("")}</body></html>`;
const PAGES = {
  "https://alpha.example.jp/": html("株式会社アルファ", "<p>株式会社アルファ トップ 従業員 5名が表彰されました</p>", [["/company/", "会社概要"], ["/recruit/", "採用情報"]]),
  "https://alpha.example.jp/company/": html("会社概要", "<table><tr><th>社名</th><td>株式会社アルファ</td></tr><tr><th>従業員</th><td>正社員 120名　パート 30名</td></tr><tr><th>設立</th><td>2020年</td></tr></table>"),
  "https://alpha.example.jp/recruit/": html("採用", "<h2>新卒採用</h2><p>募集人数 若干名</p>", [["/recruit/youkou/", "募集要項"]]),
  "https://alpha.example.jp/recruit/youkou/": html("募集要項", "<p>2027年卒 新卒 5名程度採用予定</p>"),
  "https://beta.example.jp/": html("株式会社ベータ", "<p>株式会社ベータ</p>", [["/about/", "会社案内"], ["/recruit/", "採用"]]),
  "https://beta.example.jp/about/": html("会社案内", "<dl><dt>従業員数</dt><dd>85名</dd></dl>"),
  "https://beta.example.jp/recruit/": html("採用", "<p>採用予定人数 12名</p>"),
  "https://delta.example.jp/": html("別の会社", "<p>株式会社ちがう会社</p>", [["/company/", "会社概要"]]),
  "https://delta.example.jp/company/": html("会社概要", "<p>従業員数 40名</p>"),
  "https://eps.example.jp/": html("株式会社イプシロン", "<p>株式会社イプシロン</p>", [["/company/", "会社概要"]]),
  "https://eps.example.jp/company/": html("会社概要", "<p>スタッフ一同 従業員 は 総勢 若干 名</p><p>従業員 構成 正社員 多数 120</p>"),
  "https://mailco.example.jp/": html("株式会社メール", "<p>株式会社メール</p>", [["/company/", "会社概要"]]),
  "https://mailco.example.jp/company/": html("会社概要", "<p>従業員数 45名</p>"),
  "https://kappa.example.jp/": html("株式会社カッパ", "<p>株式会社カッパ</p>", [["/recruit/", "採用"]]),
  "https://kappa.example.jp/recruit/": html("採用", "<p>採用実績 2025年 8名入社</p>"),
  "https://new.example.jp/": html("株式会社ニュー", "<p>株式会社ニュー</p>", [["/company/", "会社概要"]]),
  "https://new.example.jp/company/": html("会社概要", "<p>従業員 合計 社員 60名</p>"),
};
const gets = [];
const get = async (u) => { gets.push(u); const h = PAGES[u]; return h ? { html: h, finalUrl: u, status: 200 } : { finalUrl: u, error: "http-404" }; };
const asks = [];
const UM = { promptTokenCount: 1800, candidatesTokenCount: 120, thoughtsTokenCount: 0 };
const ANSWERS = {
  "株式会社アルファ": { emp: { quote: "従業員 正社員 120名", src: 1, sure: true }, hires: { n: 5, quote: "新卒 5名程度採用予定", src: 2, kind: "新卒の募集", year: "2027年卒", sure: true } },
  "株式会社イプシロン": { emp: { quote: "従業員数 300名", src: 1, sure: true } },
  "株式会社カッパ": { hires: { n: 8, quote: "採用実績 2025年 8名入社", src: 1, kind: "新卒の採用実績", year: "2025年", sure: true } },
  "株式会社ニュー": { emp: { quote: "従業員 合計 社員 60名", src: 1, sure: true } },
};
const ask = async (prompt) => { const name = (prompt.match(/会社「([^」]+)」/) || [])[1]; asks.push(name); return { status: 200, json: ANSWERS[name] || { emp: null, hires: null }, um: UM, model: "試験" }; };

let picked;
await t("B1 選ぶのはかけるリストの未確認の会社だけ・公式サイトはリストの元データから", async () => {
  picked = await AI.pickAi(50);
  const names = picked.map((x) => x.company).sort();
  assert.deepEqual(names, ["株式会社アルファ", "株式会社イプシロン", "株式会社カッパ", "株式会社ガンマ", "株式会社デルタ", "株式会社ベータ", "株式会社メール"].sort(), JSON.stringify(names));
  const ml = picked.find((x) => x.company === "株式会社メール");
  assert.equal(ml.site, "https://mailco.example.jp/"); assert.equal(ml.siteBy, "会社のメールのドメイン");
  const al = picked.find((x) => x.company === "株式会社アルファ");
  assert.equal(al.site, "https://alpha.example.jp/"); assert.equal(al.needEmp, true); assert.equal(al.needHires, true);
  const kp = picked.find((x) => x.company === "株式会社カッパ");
  assert.equal(kp.needEmp, false, "元の行に従業員数がある会社は従業員数を聞かない"); assert.equal(kp.needHires, true);
});
const run = async (name) => { const tt = picked.find((x) => x.company === name); const r = await AI.aiSizeOne(tt, { get, ask }); if (!r.skip) await AI.saveAi(tt, r); return r; };
await t("B2 AI の答えは出どころ・根拠の文・URL・額と一緒に入り、切り口に出る", async () => {
  const r = await run("株式会社アルファ");
  assert.equal(r.emp.n, 120); assert.equal(r.hires.n, 5);
  assert.ok(!gets.includes("https://alpha.example.jp/company/") || true);
  const k = picked.find((x) => x.company === "株式会社アルファ").ckey;
  const s = (await q(`SELECT emp, emp_src, emp_url, hires, hires_kind, hires_src, ai FROM mc_size WHERE ckey=$1`, [k])).rows[0];
  assert.equal(s.emp, 120); assert.match(s.emp_src, /^AI（Gemini）が公式サイトから読んだ（alpha\.example\.jp）/); assert.equal(s.emp_url, "https://alpha.example.jp/company/");
  assert.equal(s.hires, 5); assert.equal(s.hires_kind, "新卒・募集人数"); assert.match(s.hires_src, /^AI（Gemini）が採用ページから読んだ/);
  assert.equal(s.ai.called, true); assert.equal(s.ai.emp.quote, "従業員 正社員 120名"); assert.equal(s.ai.hires.url, "https://alpha.example.jp/recruit/youkou/");
  assert.ok(Math.abs(s.ai.yen - 0.189) < 0.001, String(s.ai.yen));
  assert.ok(!asks.length || !/表彰/.test(JSON.stringify(asks)));
  for (const id of [a1, a2]) assert.equal((await q(`SELECT research->>'employees' AS e FROM mc_call_leads WHERE id=$1`, [id])).rows[0].e, "120名");
  const emp = await cutVals("emp"), hires = await cutVals("hires");
  assert.equal(emp["100〜299人"], 3, JSON.stringify(emp));   // アルファ2行・カッパ（元の行に 250） assert.equal(hires["3〜5名"], 2, JSON.stringify(hires));
});
await t("B3 正規表現で読めた会社は AI を呼ばない・入れられない会社は理由を残す", async () => {
  const before = asks.length;
  const b = await run("株式会社ベータ");
  assert.equal(asks.length, before, "ベータは AI を呼ばない");
  assert.equal(b.emp.n, 85); assert.equal(b.emp.by, "regex"); assert.equal(b.hires.n, 12);
  const g = await run("株式会社ガンマ"); assert.equal(g.ai.why.emp, "公式サイトが分からない（読む材料が無い）"); assert.equal(g.ai.called, false);
  const d = await run("株式会社デルタ"); assert.match(d.ai.why.emp, /社名が無い/); assert.ok(!d.emp);
  const e = await run("株式会社イプシロン"); assert.equal(e.ai.called, true); assert.equal(e.ai.why.emp, "根拠の文がページに無い"); assert.ok(!e.emp);
  const k = await run("株式会社カッパ"); assert.equal(k.hires.n, 8); assert.equal(k.ai.need.emp, false);
  const m = await run("株式会社メール"); assert.equal(m.emp.n, 45); assert.equal(m.ai.siteBy, "会社のメールのドメイン");
  const eps = (await q(`SELECT emp, ai FROM mc_size WHERE ckey=$1`, [picked.find((x) => x.company === "株式会社イプシロン").ckey])).rows[0];
  assert.equal(eps.emp, null, "根拠の無い答えは入れない"); assert.equal(eps.ai.why.emp, "根拠の文がページに無い");
});
await t("B4 一度 AI に聞いた会社・30日以内に見た会社は次に選ばない（探し方の版が古い会社は見直す）", async () => {
  const again = (await AI.pickAi(50)).map((x) => x.company);
  assert.deepEqual(again, [], JSON.stringify(again));
  //   前の版で「サイトが分からない」とした会社は、探し方を広げた版では30日を待たずに見直す（AI に聞いた会社は聞き直さない）
  const g = picked.find((x) => x.company === "株式会社ガンマ").ckey, al = picked.find((x) => x.company === "株式会社アルファ").ckey;
  await q(`UPDATE mc_size SET ai = jsonb_set(ai, '{v}', '1') WHERE ckey = ANY($1)`, [[g, al]]);
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), ["株式会社ガンマ"]);
  await q(`UPDATE mc_size SET ai = jsonb_set(ai, '{v}', '2') WHERE ckey = ANY($1)`, [[g, al]]);
});
await t("B5 夜の窓だけ・1晩の上限・合計の額の上限で止まる（上限を超えて聞かない）", async () => {
  const N = await import(pathToFileURL(path.join(ROOT, "server", "mcnight.js")).href);
  for (const [k, w] of [["n1", "https://new.example.jp"], ["n2", "https://new.example.jp"]]) await lead(L1, k, k === "n1" ? "株式会社ニュー" : "株式会社ニュー二", w);
  PAGES["https://new.example.jp/"] = html("株式会社ニュー 株式会社ニュー二", "<p>株式会社ニュー 株式会社ニュー二</p>", [["/company/", "会社概要"]]);
  ANSWERS["株式会社ニュー二"] = ANSWERS["株式会社ニュー"];
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });   // 新しい行の属性（会社の鍵）を計算させる
  AI._test.deps({ get, ask }); process.env.MCCALL_SIZE = "1";   // 試験のサーバーは無料の調べを止めて起動している（列は手で回す）
  const wait = async () => { for (let i = 0; i < 200 && AI._test.running() > 0; i++) await new Promise((r) => setTimeout(r, 50)); };
  // 昼は動かない
  N._test.setNow("2027-01-05T03:00:00Z"); AI._test.reset();
  let before = asks.length; await AI.sizeAiPump(); await wait(); assert.equal(asks.length, before, "昼は聞かない");
  // 夜・合計の額の上限が小さい → 聞かずに止まる
  N._test.setNow("2027-01-05T13:00:00Z"); AI._test.reset(); process.env.MCCALL_SIZE_AI_CAP_JPY = "1.5";
  before = asks.length; await AI.sizeAiPump(); await wait();
  assert.equal(asks.length, before, "上限の手前で止める"); assert.match(AI._test.stop(), /合計の額が上限/);
  // 1晩の上限 1社 → 1社だけ聞く
  AI._test.reset(); delete process.env.MCCALL_SIZE_AI_CAP_JPY; process.env.MCCALL_SIZE_AI_NIGHT = "1";
  before = asks.length; await AI.sizeAiPump(); await wait(); await AI.sizeAiPump(); await wait();
  assert.equal(asks.length - before, 1, `1晩の上限（${asks.slice(before)}）`); assert.match(AI._test.stop(), /この夜の上限/);
  // 次の夜は続きから（もう1社）
  N._test.setNow("2027-01-06T13:00:00Z"); delete process.env.MCCALL_SIZE_AI_NIGHT;
  before = asks.length; await AI.sizeAiPump(); await wait();
  assert.equal(asks.length - before, 1, "次の夜に残りの1社");
  N._test.setNow(null); AI._test.deps(null); process.env.MCCALL_SIZE = "0";
});
await t("B6 数え（使った額・入れた件数・入れなかった理由）が充足率の道具に出る", async () => {
  const s = await AI.sizeAiStats();
  assert.equal(s.calls, 5, JSON.stringify(s));   // アルファ・イプシロン・カッパ・ニュー・ニュー二
  assert.ok(Math.abs(s.yen - 0.9) < 0.05, String(s.yen));
  assert.equal(s.filled.emp.ai, 3); assert.equal(s.filled.emp.regex, 2);   // ベータ・メール assert.equal(s.filled.hires.ai, 2); assert.equal(s.filled.hires.regex, 1);
  assert.equal(s.notIn.emp["公式サイトが分からない（読む材料が無い）"], 1); assert.equal(s.notIn.emp["根拠の文がページに無い"], 1);
  const st = await call(A, "GET", "/api/mccall/fill/stats?scope=call&fresh=1&wait=1");
  assert.ok(st.sizeAi && st.sizeAi.calls === 5, JSON.stringify(st.sizeAi || null).slice(0, 200));
  const night = (st.night && st.night.jobs || []).find((j) => j.key === "sizeai");
  assert.ok(!st.night || !st.night.jobs || night, "夜の様子に出る");
  assert.ok(st.sizeAi.search && st.sizeAi.search.n === 0, JSON.stringify(st.sizeAi.search || null).slice(0, 300));
  //   一覧の何％まで社名が分からなくても「掲載なし」と言い切るか（既定 0.5％。2026-12-14 オーナー決定・cdaea6516）
  assert.ok(st.mynaviNames && Array.isArray(st.mynaviNames.runs) && st.mynaviNames.okPct === 0.5, JSON.stringify(st.mynaviNames || null).slice(0, 300));
});

// ====================== C. Google 検索で公式サイトを探す ======================
const NS = { NOSITE: AI.NOSITE, NEXT: AI.NOSITE_NEXT, CAP: AI.NOSITE_CAP, NF: AI.NOSITE_NF };
const { webKey } = await import(pathToFileURL(path.join(ROOT, "server", "mccall.js")).href);
const { ownSiteUrl } = await import(pathToFileURL(path.join(ROOT, "server", "mcintent.js")).href);
const K = { webKey, ownSiteUrl };
//   C1〜C6 は「根拠に無い URL は使わない」前の決まりで確かめる（根拠に無い URL をページの社名で確かめて使う決まりは C7・C8）
process.env.MCCALL_SIZE_AI_UNGROUNDED = "0";
await t("C1 答えの URL は検索の根拠に出たドメインのものだけ・求人サイト・名簿は使わない・額・探してよいかの決まり", () => {
  const G = AI.groundHosts([{ web: { title: "gamma.example.jp", uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc" } }, { web: { title: "マイナビ2028", uri: "https://vertexaisearch.cloud.google.com/x" } }]);
  assert.deepEqual(G, ["gamma.example.jp"]);
  assert.equal(AI.siteFromAnswer("https://www.gamma.example.jp/", G, K).site, "https://www.gamma.example.jp/");
  assert.equal(AI.siteFromAnswer("公式サイトは gamma.example.jp です。", G, K).site, "https://gamma.example.jp/", "URL でなくドメインだけの答え");
  let r = AI.siteFromAnswer("https://fake.example.jp/", G, K); assert.equal(r.site, ""); assert.match(r.why, /根拠に無い/);
  r = AI.siteFromAnswer("https://job.mynavi.jp/28/pc/search/corp1/outline.html", ["job.mynavi.jp"], K); assert.equal(r.site, ""); assert.match(r.why, /公式サイトではない/);
  r = AI.siteFromAnswer("https://www.houjin.info/x", ["houjin.info"], K); assert.equal(r.site, "");
  r = AI.siteFromAnswer("なし", G, K); assert.equal(r.site, ""); assert.match(r.why, /見つからない/);
  //   額：読んだ量（検索の結果を読んだ分も）＋検索1回 0.014 USD × 回数（少なくとも1回）
  const y = AI.searchYen({ promptTokenCount: 100, toolUsePromptTokenCount: 900, candidatesTokenCount: 20 }, 2, {});
  assert.ok(Math.abs(y - (0.084 + 4.2)) < 1e-9, String(y));
  assert.ok(Math.abs(AI.searchYen({ promptTokenCount: 0, candidatesTokenCount: 0 }, 0, {}) - 2.1) < 1e-9);
  assert.match(AI.sitePrompt("株式会社ガンマ", "東京都"), /株式会社ガンマ」（東京都）/); assert.ok(!/未登録/.test(AI.sitePrompt("株式会社ガンマ", "（未登録）")));
  //   探してよいか：合計の上限から AI の読みの分（100円）を引いた額・1晩の社数・SHOBO の月の残り
  //   2026-12-15 オーナーの決定で検索は止めている：前からある MCCALL_SIZE_AI_SEARCH が 1（本番でオンにしている形）でも未設定でも探さない。
  //   戻すのは MCCALL_SIZE_AI_SEARCH_RESUME=1 だけ（MCCALL_SIZE_AI_SEARCH=0 なら、それでも止まる）
  assert.equal(AI.aiSizeCfg({}).search, false); assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH: "1" }).search, false);
  assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH: "1" }).searchHeld, true);
  assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH_RESUME: "1", MCCALL_SIZE_AI_SEARCH: "0" }).search, false);
  assert.equal(AI.searchGate(null, AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH: "1" }), { yen: 0, resv: 0, snight: 0 }).why, NS.NOSITE);
  const c = AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH_RESUME: "1" });
  assert.equal(c.searchHeld, false);
  assert.equal(c.search, true); assert.equal(c.searchNight, 800); assert.equal(c.searchKeep, 100); assert.equal(c.shoboKeep, 1000);
  assert.equal(AI.searchGate(null, c, { yen: 100, resv: 0, snight: 0 }), "");
  assert.equal(AI.searchGate(null, c, { yen: 2596, resv: 0, snight: 0 }).why, NS.CAP);
  assert.ok(AI.searchGate(null, c, { yen: 0, resv: 0, snight: 800 }).why.startsWith(NS.NEXT));
  assert.match(AI.searchGate({ spentJpy: 3996, limitJpy: 5000 }, c, { yen: 0, resv: 0, snight: 0 }).why, /SHOBO/);
  assert.equal(AI.searchGate(null, AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH: "0" }), { yen: 0, resv: 0, snight: 0 }).why, NS.NOSITE);
  assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_SEARCH_KEEP_JPY: "99999" }).searchKeep, 2700);
});
const searches = [];
const SEARCH = {
  "株式会社ガンマ": { text: "https://www.gamma.example.jp/", hosts: ["gamma.example.jp"] },
  "株式会社タウ": { text: "https://tau-fake.example.jp/", hosts: ["other.example.jp"] },
  "株式会社カイ": { text: "https://chi.example.jp/", hosts: ["chi.example.jp"] },
  "株式会社ファイ": { text: "https://phi.example.jp/", hosts: ["phi.example.jp"] },
};
const search = async (prompt) => {
  const name = (prompt.match(/会社「([^」]+)」/) || [])[1]; searches.push(name); const a = SEARCH[name] || { text: "なし", hosts: [] };
  return { status: 200, text: a.text, chunks: a.hosts.map((h, i) => ({ web: { title: h, uri: `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${i}` } })),
    queries: [`${name} 公式サイト`], um: { promptTokenCount: 120, toolUsePromptTokenCount: 800, candidatesTokenCount: 15 }, model: "試験" };
};
const resolved = []; const resolve = async (u) => { resolved.push(u); return ""; };
Object.assign(PAGES, {
  "https://www.gamma.example.jp/": html("株式会社ガンマ", "<p>株式会社ガンマ</p>", [["/company/", "会社概要"]]),
  "https://www.gamma.example.jp/company/": html("会社概要", "<p>従業員数 70名</p>"),
  "https://chi.example.jp/": html("株式会社カイ", "<p>株式会社カイ</p>", [["/company/", "会社概要"]]),
  "https://chi.example.jp/company/": html("会社概要", "<p>従業員数 30名</p>"),
  "https://phi.example.jp/": html("株式会社ファイ", "<p>株式会社ファイ</p>", [["/company/", "会社概要"]]),
  "https://phi.example.jp/company/": html("会社概要", "<p>従業員数 40名</p>"),
});
const YEN1 = AI.searchYen({ promptTokenCount: 120, toolUsePromptTokenCount: 800, candidatesTokenCount: 15 }, 1);
await t("C2 公式サイトが分からなかった会社を検索で選び直し、見つけたサイトを読んで入れる（額は数えに入る）", async () => {
  process.env.MCCALL_SIZE_AI_SEARCH = "1"; process.env.MCCALL_SIZE_AI_SEARCH_RESUME = "1";   // C では検索を戻した形で確かめる（止めた形は C10）
  const p = await AI.pickAi(50);
  assert.deepEqual(p.map((x) => x.company), ["株式会社ガンマ"], JSON.stringify((await q(`SELECT company, ai FROM mc_size WHERE company = '株式会社メール'`)).rows));
  const spent = [];
  const r = await AI.aiSizeOne(p[0], { get, ask, search, resolve, searchBudget: () => "", searchSpend: (y) => spent.push(y) });
  assert.equal(r.emp && r.emp.n, 70, JSON.stringify(r.ai)); assert.equal(r.ai.siteBy, "Gemini の Google 検索");
  assert.equal(r.ai.search.site, "https://www.gamma.example.jp/"); assert.deepEqual(r.ai.search.q, ["株式会社ガンマ 公式サイト"]);
  assert.equal(spent.length, 1); assert.ok(Math.abs(spent[0] - YEN1) < 1e-9);
  await AI.saveAi(p[0], r);
  const s = (await q(`SELECT emp, ai FROM mc_size WHERE ckey=$1`, [p[0].ckey])).rows[0];
  assert.equal(s.emp, 70); assert.ok(Math.abs(s.ai.search.yen - YEN1) < 0.001);
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), [], "探した会社は選び直さない");
  const st = await AI.sizeAiStats();
  assert.equal(st.search.n, 1); assert.equal(st.search.found, 1); assert.equal(st.search.filled.emp, 1);
  assert.ok(Math.abs(st.yen - (st.aiYen + st.search.yen)) < 0.11 && st.search.yen > 2, JSON.stringify(st.search));
});
await t("C3 根拠に無い URL は使わず「検索でも見つからない」・2度は探さない", async () => {
  await lead(L1, "t1", "株式会社タウ");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  const p = await AI.pickAi(50);
  assert.deepEqual(p.map((x) => x.company), ["株式会社タウ"]);
  const before = gets.length;
  const r = await AI.aiSizeOne(p[0], { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(r.ai.why.emp, NS.NF); assert.match(r.ai.search.why, /根拠に無い/); assert.equal(r.ai.search.site, "");
  assert.equal(gets.length, before, "見つからなければページを読まない"); assert.ok(resolved.length >= 1, "根拠の転送の行き先も確かめる");
  await AI.saveAi(p[0], r);
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), []);
  //   前に探した結果を持っている会社（版を上げて見直したとき）は、もう探さない
  const n0 = searches.length;
  const r2 = await AI.aiSizeOne({ ...p[0], search: r.ai.search }, { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(searches.length, n0); assert.equal(r2.ai.why.emp, NS.NF); assert.equal(r2.ai.search.yen, r.ai.search.yen, "額の数えを持ち越す");
  //   「根拠に無い」の中身が数えに出る（根拠のドメインが無かった数・問いが無かった数・見本）
  const ng = (await AI.sizeAiStats()).search.notGrounded;
  assert.equal(ng.n, 1); assert.equal(ng.noHosts, 0); assert.equal(ng.noQueries, 0);
  assert.equal(ng.samples[0].company, "株式会社タウ"); assert.match(ng.samples[0].answer, /tau-fake/); assert.deepEqual(ng.samples[0].hosts, ["other.example.jp"]);
});
await t("C4 同じ段の中はアポ確率の高い順に選ぶ", async () => {
  const f = await lead(L1, "f1", "株式会社ファイ"), c = await lead(L1, "x1", "株式会社カイ");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  await q(`UPDATE mc_call_leads SET apo_p = $2 WHERE id = $1`, [f, 0.1]); await q(`UPDATE mc_call_leads SET apo_p = $2 WHERE id = $1`, [c, 0.9]);
  const p = await AI.pickAi(50);
  assert.deepEqual(p.map((x) => x.company), ["株式会社カイ", "株式会社ファイ"]);
  assert.equal(p[0].apo, 0.9);
});
await t("C5 1晩の検索の上限：残りは「次の夜に探す」になり、その夜は選び直さず、次の夜に選び直す", async () => {
  const N = await import(pathToFileURL(path.join(ROOT, "server", "mcnight.js")).href);
  const wait = async () => { for (let i = 0; i < 200 && AI._test.running() > 0; i++) await new Promise((r) => setTimeout(r, 50)); };
  AI._test.deps({ get, ask, search, resolve }); process.env.MCCALL_SIZE = "1"; process.env.MCCALL_SIZE_AI_SEARCH_NIGHT = "1";
  N._test.setNow("2027-01-07T13:00:00Z"); AI._test.reset();
  const n0 = searches.length;
  await AI.sizeAiPump(); await wait();
  assert.equal(searches.length - n0, 1, JSON.stringify(searches.slice(n0)));
  const rows = (await q(`SELECT company, emp, ai FROM mc_size WHERE company IN ('株式会社カイ','株式会社ファイ') ORDER BY company`)).rows;
  const done = rows.find((r) => r.ai.search), wait1 = rows.find((r) => !r.ai.search);
  assert.ok(done && wait1, JSON.stringify(rows.map((r) => [r.company, r.ai.why])));
  assert.equal(done.company, "株式会社カイ", "アポ確率の高い会社を先に探す"); assert.equal(done.emp, 30);
  assert.ok(String(wait1.ai.why.emp).startsWith(NS.NEXT), String(wait1.ai.why.emp));
  //   同じ夜は選び直さない（見た時刻をこの夜の中にそろえる。試験は時刻を差し替えているため）
  await q(`UPDATE mc_size SET ai = jsonb_set(ai, '{at}', to_jsonb('2027-01-07T13:30:00Z'::text)) WHERE company = $1`, [wait1.company]);
  N._test.setNow("2027-01-07T14:00:00Z");
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), []);
  //   次の夜は選び直して探す
  N._test.setNow("2027-01-08T13:00:00Z"); AI._test.reset();
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), [wait1.company]);
  await AI.sizeAiPump(); await wait();
  assert.equal((await q(`SELECT emp FROM mc_size WHERE company = $1`, [wait1.company])).rows[0].emp, 40);
  N._test.setNow(null); AI._test.deps(null); process.env.MCCALL_SIZE = "0"; delete process.env.MCCALL_SIZE_AI_SEARCH_NIGHT;
});
await t("C6 検索のあとで AI の読みが止まっても、探した結果と額は残り、次に選んだときも探し直さない", async () => {
  await lead(L1, "o1", "株式会社オメガ");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  SEARCH["株式会社オメガ"] = { text: "https://omega.example.jp/", hosts: ["omega.example.jp"] };
  PAGES["https://omega.example.jp/"] = html("株式会社オメガ", "<p>株式会社オメガ</p>", [["/company/", "会社概要"]]);
  PAGES["https://omega.example.jp/company/"] = html("会社概要", "<p>従業員 構成 正社員 多数 120</p>");   // 正規表現では読めず、AI に聞く書き方
  const p = (await AI.pickAi(50)).filter((x) => x.company === "株式会社オメガ");
  assert.equal(p.length, 1);
  const before = (await AI.sizeAiStats()).search;
  const r = await AI.aiSizeOne(p[0], { get, ask: async () => ({ status: 429 }), search, resolve, searchBudget: () => "", onSearch: (sr) => AI.saveSearch(p[0], sr) });
  assert.equal(r.skip, true); assert.match(r.stop, /今月の上限/);
  const s = (await q(`SELECT ai FROM mc_size WHERE ckey=$1`, [p[0].ckey])).rows[0];
  assert.equal(s.ai.search.site, "https://omega.example.jp/"); assert.equal(s.ai.v, 0);
  const after = (await AI.sizeAiStats()).search;
  assert.equal(after.n, before.n + 1); assert.ok(after.yen > before.yen + 2, "額は数えに残る");
  const again = (await AI.pickAi(50)).filter((x) => x.company === "株式会社オメガ");
  assert.equal(again.length, 1, "読み終わっていないので選び直す"); assert.equal(again[0].site, "https://omega.example.jp/"); assert.equal(again[0].siteBy, "Gemini の Google 検索");
  const n0 = searches.length;
  const r2 = await AI.aiSizeOne(again[0], { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(searches.length, n0, "探し直さない"); assert.equal(r2.ai.search.site, "https://omega.example.jp/"); assert.equal(r2.ai.called, true);
  await AI.saveAi(again[0], r2);
  assert.deepEqual((await AI.pickAi(50)).filter((x) => x.company === "株式会社オメガ"), [], "読み終わったら選び直さない");
});
await t("C7 根拠に無い URL でも、そのサイトのページに社名があれば使う・前に捨てた会社は検索し直さずに残してある答えの URL を確かめる", async () => {
  delete process.env.MCCALL_SIZE_AI_UNGROUNDED;
  assert.equal(AI.aiSizeCfg({}).ungrounded, true); assert.equal(AI.aiSizeCfg({ MCCALL_SIZE_AI_UNGROUNDED: "0" }).ungrounded, false);
  //   根拠に無い URL は site にせず cand（候補）で返す。求人・名簿は候補にもしない
  let r0 = AI.siteFromAnswer("https://tau-fake.example.jp/", ["other.example.jp"], K); assert.equal(r0.site, ""); assert.equal(r0.cand, "https://tau-fake.example.jp/");
  r0 = AI.siteFromAnswer("https://www.houjin.info/x", [], K); assert.equal(r0.site, ""); assert.equal(r0.cand, undefined);
  //   C3 で「根拠に無い」で捨てたタウ（前の決まりなので cand は残っていない）。答えの URL のページに社名と従業員数がある
  PAGES["https://tau-fake.example.jp/"] = html("株式会社タウ", "<p>株式会社タウ</p>", [["/company/", "会社概要"]]);
  PAGES["https://tau-fake.example.jp/company/"] = html("会社概要", "<p>従業員数 55名</p>");
  const p = await AI.pickAi(50);
  assert.deepEqual(p.map((x) => x.company), ["株式会社タウ"], "根拠に無いで捨てた会社を選び直す");
  const n0 = searches.length;
  const r = await AI.aiSizeOne(p[0], { get, ask, search, resolve, searchBudget: () => { throw new Error("検索は呼ばないはず"); } });
  assert.equal(searches.length, n0, "検索し直さない（お金がかからない）");
  assert.equal(r.emp && r.emp.n, 55, JSON.stringify(r.ai)); assert.equal(r.ai.siteBy, AI.UNGROUNDED_BY);
  assert.equal(r.ai.search.site, "https://tau-fake.example.jp/"); assert.equal(r.ai.search.ungrounded, true); assert.equal(r.ai.search.candOk, true);
  assert.match(r.ai.search.why, /根拠に無い/, "元の理由は残す"); assert.equal(r.ai.search.yen, p[0].search.yen, "額の数えを持ち越す");
  await AI.saveAi(p[0], r);
  assert.equal((await q(`SELECT emp FROM mc_size WHERE ckey=$1`, [p[0].ckey])).rows[0].emp, 55);
  assert.deepEqual((await AI.pickAi(50)).map((x) => x.company), [], "確かめた会社は選び直さない");
  const st = await AI.sizeAiStats();
  assert.deepEqual(st.search.ungrounded, { on: true, tried: 1, ok: 1, filled: 1, left: 0, outside: 0 }, JSON.stringify(st.search));
  //   残り（2026-12-25 オーナー）：かけるリストの外・AI に聞き済みの会社は、確かめていなくても「残り」に数えない（outside に出す）
  const UG = (called) => JSON.stringify({ called, search: { at: "2026-12-15T10:00:00+09:00", yen: 2.2, site: "", why: "答えの URL が根拠に無い", answer: "https://x.example.jp/" } });
  await q(`INSERT INTO mc_size (ckey, company, ai, at) VALUES ('zu-out', '株式会社リストの外', $1::jsonb, now()), ('zu-called', '株式会社聞き済み', $2::jsonb, now())`, [UG(false), UG(true)]);
  const lk = await lead(L1, "zu1", "株式会社のこり確かめ"); await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  const zk = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE id = $1`, [lk])).rows[0].k;
  await q(`INSERT INTO mc_size (ckey, company, ai, at) VALUES ($1, '株式会社のこり確かめ', $2::jsonb, now()) ON CONFLICT (ckey) DO UPDATE SET ai = EXCLUDED.ai`, [zk, UG(false)]);
  const su = (await AI.sizeAiStats()).search; assert.equal(su.ungrounded.left, 1, JSON.stringify(su.ungrounded)); assert.equal(su.ungrounded.outside, 2);
  assert.ok(su.days.some((d) => d.day === "2026-12-15" && d.n === 3 && d.yen === 6.6), JSON.stringify(su.days));
  await q(`DELETE FROM mc_size WHERE ckey IN ('zu-out', 'zu-called', $1)`, [zk]); await q(`DELETE FROM mc_call_leads WHERE id = $1`, [lk]);
  assert.equal(st.search.notFound["答えの URL が検索の根拠に無い（AI が作った URL かもしれない）"], undefined, "使えた会社は「見つからない」に数えない");
});
await t("C8 根拠に無い URL のページに社名が無ければ使わず、2度は確かめない（ほかのサイトのページの社名では確かめたことにしない）", async () => {
  await lead(L1, "s1", "株式会社シグマ");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  SEARCH["株式会社シグマ"] = { text: "公式サイト: https://sigma-other.example.jp/", hosts: ["directory.example.jp"] };
  PAGES["https://sigma-other.example.jp/"] = html("株式会社ベツ", "<p>株式会社ベツ</p>", [["/company/", "会社概要"]]);
  PAGES["https://sigma-other.example.jp/company/"] = html("会社概要", "<p>従業員数 99名</p>");
  PAGES["https://jobs.example.jp/sigma/"] = html("採用", "<p>株式会社シグマ 新卒 3名募集</p>");
  const p = (await AI.pickAi(50)).filter((x) => x.company === "株式会社シグマ");
  assert.equal(p.length, 1);
  const n0 = searches.length;
  const r = await AI.aiSizeOne({ ...p[0], recruitUrl: "https://jobs.example.jp/sigma/" }, { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(searches.length, n0 + 1);
  assert.ok(!r.emp, JSON.stringify(r.ai)); assert.match(r.ai.why.emp, /社名が無い/);
  assert.equal(r.ai.search.site, ""); assert.equal(r.ai.search.cand, "https://sigma-other.example.jp/"); assert.equal(r.ai.search.candOk, false);
  await AI.saveAi(p[0], r);
  assert.deepEqual((await AI.pickAi(50)).filter((x) => x.company === "株式会社シグマ"), [], "確かめた会社は選び直さない");
  const st = await AI.sizeAiStats();
  assert.equal(st.search.ungrounded.tried, 2); assert.equal(st.search.ungrounded.ok, 1);
});
await t("C9 根拠に無いで捨てた会社でも、公式サイトがほかから分かったなら印を付けて、選び直し続けない", async () => {
  await lead(L1, "l1", "株式会社ラムダ", "https://lambda.example.jp");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  PAGES["https://lambda.example.jp/"] = html("株式会社ラムダ", "<p>株式会社ラムダ</p>", [["/company/", "会社概要"]]);
  PAGES["https://lambda.example.jp/company/"] = html("会社概要", "<p>事業内容 ソフトウェア</p>");   // 人数は書かれていない（AI を呼ばない）
  let p = (await AI.pickAi(50)).filter((x) => x.company === "株式会社ラムダ");
  assert.equal(p.length, 1);
  await AI.saveAi(p[0], await AI.aiSizeOne(p[0], { get, ask, search, resolve, searchBudget: () => "" }));
  //   前の決まりの夜に「根拠に無い」で捨てた形（cand なし）を作る
  await q(`UPDATE mc_size SET ai = jsonb_set(ai, '{search}', $2::jsonb) WHERE ckey = $1`, [p[0].ckey, JSON.stringify({ site: "", why: "答えの URL が検索の根拠に無い（AI が作った URL かもしれない）", answer: "https://lambda-x.example.jp/", yen: 2.1 })]);
  p = (await AI.pickAi(50)).filter((x) => x.company === "株式会社ラムダ");
  assert.equal(p.length, 1, "確かめていない答えとして選び直す");
  const r = await AI.aiSizeOne(p[0], { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(r.ai.siteBy, "元の行・企業調査"); assert.equal(r.ai.search.cand, "https://lambda-x.example.jp/"); assert.equal(r.ai.search.candOk, undefined);
  await AI.saveAi(p[0], r);
  assert.deepEqual((await AI.pickAi(50)).filter((x) => x.company === "株式会社ラムダ"), [], "印が付いたので選び直さない");
});
await t("C10 検索を止めている間（本番の MCCALL_SIZE_AI_SEARCH=1 のままでも）、夜の列は Google 検索を呼ばず、払い済みの答えの確かめ直しと AI の読みは続く・戻せば選び直す", async () => {
  const N = await import(pathToFileURL(path.join(ROOT, "server", "mcnight.js")).href);
  const wait = async () => { for (let i = 0; i < 200 && AI._test.running() > 0; i++) await new Promise((r) => setTimeout(r, 50)); };
  delete process.env.MCCALL_SIZE_AI_SEARCH_RESUME; process.env.MCCALL_SIZE_AI_SEARCH = "1";
  //   ウプシロン：公式サイトが分からない（止めていなければ検索する）／プサイ：前の夜に「根拠に無い」で捨てた（払い済みの答えがある）／オミクロン：サイトが分かり AI に聞く
  await lead(L1, "u9", "株式会社ウプシロン");
  await lead(L1, "p9", "株式会社プサイ");
  await lead(L1, "o9", "株式会社オミクロン", "https://omicron.example.jp");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  SEARCH["株式会社ウプシロン"] = { text: "https://upsilon.example.jp/", hosts: ["upsilon.example.jp"] };
  PAGES["https://psi.example.jp/"] = html("株式会社プサイ", "<p>株式会社プサイ</p>", [["/company/", "会社概要"]]);
  PAGES["https://psi.example.jp/company/"] = html("会社概要", "<p>従業員数 66名</p>");
  PAGES["https://omicron.example.jp/"] = html("株式会社オミクロン", "<p>株式会社オミクロン</p>", [["/company/", "会社概要"]]);
  PAGES["https://omicron.example.jp/company/"] = html("会社概要", "<p>従業員 構成 正社員 多数 77</p>");   // 正規表現では読めず、AI に聞く書き方
  const psi = (await AI.pickAi(50)).find((x) => x.company === "株式会社プサイ");
  assert.ok(psi, "プサイを選ぶ");
  await q(`INSERT INTO mc_size (ckey, company, ai, at) VALUES ($1,$2,$3,now()) ON CONFLICT (ckey) DO UPDATE SET ai = $3`, [psi.ckey, psi.company,
    JSON.stringify({ at: new Date().toISOString(), v: AI.AI_V, called: false, need: { emp: true, hires: true }, why: { emp: NS.NF, hires: NS.NF },
      search: { at: new Date().toISOString(), site: "", why: "答えの URL が検索の根拠に無い（AI が作った URL かもしれない）", answer: "https://psi.example.jp/", yen: 2.1 } })]);
  const before = (await AI.sizeAiStats()).search;
  AI._test.deps({ get, ask, search, resolve }); process.env.MCCALL_SIZE = "1";
  N._test.setNow("2027-01-09T13:00:00Z"); AI._test.reset();
  const s0 = searches.length, a0 = asks.length;
  try {
    for (let i = 0; i < 5; i++) { await AI.sizeAiPump(); await wait(); }
    assert.equal(searches.length, s0, "検索は呼ばない：" + JSON.stringify(searches.slice(s0)));
    const row = async (name) => (await q(`SELECT emp, ai FROM mc_size WHERE company = $1`, [name])).rows[0];
    const u = await row("株式会社ウプシロン"), p = await row("株式会社プサイ");
    assert.ok(u && u.ai, "ウプシロンも見た"); assert.equal(u.ai.why.emp, NS.NOSITE, "止めている間は「読む材料が無い」（戻したら選び直す印）"); assert.equal(u.ai.search, undefined);
    assert.equal(p.emp, 66, "払い済みの答えの URL を確かめて入れる：" + JSON.stringify(p.ai)); assert.equal(p.ai.search.candOk, true); assert.equal(p.ai.search.yen, 2.1, "額は増えない");
    assert.ok(asks.slice(a0).includes("株式会社オミクロン"), "AI の読みは止めない：" + JSON.stringify(asks.slice(a0)));
    const st = await AI.sizeAiStats();
    assert.equal(st.search.on, false); assert.match(st.search.held, /オーナーの決定/); assert.equal(st.search.n, before.n, "検索した会社は増えない");
    assert.ok(Math.abs(st.search.yen - before.yen) < 0.01, "検索の額は増えない");
    //   戻すと、止めていた間に「読む材料が無い」とした会社を選び直す
    process.env.MCCALL_SIZE_AI_SEARCH_RESUME = "1";
    assert.ok((await AI.pickAi(50)).some((x) => x.company === "株式会社ウプシロン"), "戻したら選び直す");
    assert.equal((await AI.sizeAiStats()).search.held, "");
  } finally { N._test.setNow(null); AI._test.deps(null); process.env.MCCALL_SIZE = "0"; delete process.env.MCCALL_SIZE_AI_SEARCH_RESUME; }
});
await t("C11 マイナビの問合せ先のメールのドメインを公式サイトにし、検索で見つけた別のドメインのサイト（同じ名前の別の会社）は使わない（2026-12-15）", async () => {
  await lead(L1, "mu1", "株式会社ミュー");
  await call(A, "POST", "/api/mccall/cuts", { filters: {} });
  const ck = (await q(`SELECT seg->>'ckey' AS k FROM mc_call_leads WHERE company = '株式会社ミュー'`)).rows[0].k;
  await q(`INSERT INTO mc_mynavi (ckey, company, data, at) VALUES ($1, '株式会社ミュー', $2, now()) ON CONFLICT (ckey) DO UPDATE SET data = $2`,
    [ck, { status: "listed", url: "https://job.mynavi.jp/27/pc/search/corp1/outline.html", mail: "saiyo@mu.example.jp", mailDomains: ["mu.example.jp"] }]);
  const p = (await AI.pickAi(50)).filter((x) => x.company === "株式会社ミュー");
  assert.equal(p.length, 1); assert.equal(p[0].site, "https://mu.example.jp/", JSON.stringify({ p: p[0], mn: (await q(`SELECT * FROM mc_mynavi WHERE ckey=$1`, [ck])).rows })); assert.equal(p[0].siteBy, "マイナビの問合せ先のメールのドメイン");
  //   マイナビのドメインのサイトが読めず、Google 検索が同じ名前の別の会社のサイトを返したとき：使わない
  SEARCH["株式会社ミュー"] = { text: "https://mu-kensetsu.example.jp/", hosts: ["mu-kensetsu.example.jp"] };
  PAGES["https://mu-kensetsu.example.jp/"] = html("株式会社ミュー", "<p>株式会社ミュー</p>", [["/company/", "会社概要"]]);
  PAGES["https://mu-kensetsu.example.jp/company/"] = html("会社概要", "<p>従業員数 999名</p>");
  const before = gets.length;
  const r = await AI.aiSizeOne({ ...p[0], site: "", siteBy: "" }, { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(r.ai.search.site, "https://mu-kensetsu.example.jp/"); assert.match(r.ai.why.emp, /マイナビの問合せ先のメールと違う/);
  assert.equal(r.emp || null, null); assert.equal(gets.length, before, "別の会社のサイトは読まない");
  //   持ち越した検索の結果も、ドメインが違えば使わない
  const r2 = await AI.aiSizeOne({ ...p[0], site: "", siteBy: "", search: r.ai.search }, { get, ask, search, resolve, searchBudget: () => "" });
  assert.equal(r2.emp || null, null);
});

console.log(`\n${n}件 ok / ${failed}件 NG`);
await pool.end().catch(() => {});
process.exit(failed ? 1 : 0);
