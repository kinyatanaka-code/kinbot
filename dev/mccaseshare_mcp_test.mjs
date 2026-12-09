// MOCHICALL のコネクタの案件共有（mochicall_case_share・server/mcshobomcp.js）の確かめ（2026-12-09 福井さん）
//   DB は PGlite、SF・kinbot の共通の関数は偽物に差し替える（本物の SF・フォームには何も送らない）。
//   見ること：MOCHICALL のリードから連絡先が埋まる／人が決めた値が優先／選択肢に無い値は入れない／共有先は既定を入れない／
//            入力済みの URL に欄の番号で入る／リード3万件でも重くない
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mccaseshare_mcp_test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, SCALE } from "./mcperf.mjs";

const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log("skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）がありません"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };

const sfCalls = [];
let local = {};
const S = (p) => pathToFileURL(path.resolve(import.meta.dirname, "../server", p)).href;
mock.module(S("db.js"), { namedExports: {
  dbPool: () => pool, mcMiitelGet: async () => null, getSettings: async () => ({}),
  listUsers: async () => [{ name: "山田 太郎", email: "yamada@corp.test" }, { name: "山田 花子", email: "hanako@corp.test" }, { name: "佐藤 一郎", email: "sato@corp.test" }],
  caseSharePrefillLocal: async () => local,
} });
mock.module(S("mcp.js"), { namedExports: { callTool: async () => ({}), mcpHooks: { mochica: { pickSfUser: async () => ({ id: "sf" }) } } } });
mock.module(S("salesforce.js"), { namedExports: { sfQuery: async (u, soql) => {
  sfCalls.push(soql);
  if (/FROM Account/.test(soql)) return { records: [{ Id: "001000000000001", Website: "sf.example.jp", Phone: "03-0000-0000", BillingState: "大阪府", BillingCity: "大阪市", BillingStreet: "1-1" }] };
  if (/FROM Contact/.test(soql)) return { records: [{ Name: "SF 担当", Email: "sf@client.test", Phone: "06-1111-1111" }] };
  return { records: [] };
} } });
const { shoboMcpCall } = await import("../server/mcshobomcp.js");
const req = { user: "me@corp.test" };
const call = (a) => shoboMcpCall("mochicall_case_share", a, req);
const entriesOf = (u) => { const q = new URL(u).searchParams; const o = {}; for (const [k, v] of q) (o[k] ||= []).push(v); return o; };

await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, person TEXT, phone TEXT, sf_lead_id TEXT, data JSONB)`);
await db.query(`INSERT INTO mc_call_leads (company, person, phone, data) VALUES ('株式会社テスト商事', '', '03-9999-9999', '{}'),
  ('株式会社テスト商事', '鈴木 次郎', '03-1234-5678', $1)`, [JSON.stringify({ "メールアドレス": "suzuki@client.test", "HP": "www.test-shoji.jp", "住所": "東京都千代田区1-1", "メモ": "長い<br>文" })]);

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };

await t("会社名だけ：MOCHICALL のリードから担当者・電話・メール・URL・勤務地が埋まり、SF には聞かない", async () => {
  sfCalls.length = 0; local = {};
  const r = await call({ company: "テスト商事" });
  const d = r.下書き;
  assert.equal(d.先方担当者名, "鈴木 次郎"); assert.equal(d.先方の電話番号, "03-1234-5678"); assert.equal(d.先方のメールアドレス, "suzuki@client.test");
  assert.equal(d.企業URL, "https://www.test-shoji.jp"); assert.equal(d.募集勤務地, "東京都");
  assert.equal(r.出どころ.先方担当者名, "MOCHICALL");
  assert.equal(sfCalls.length, 0, "全部埋まったら SF に聞かない");
  // 既定値（窓と同じ）と、共有先は空のまま
  assert.equal(d.募集職種, "詳細不明"); assert.equal(d.共有元企業の属性, "新規"); assert.equal(d.希望採用_稼働時期 ?? d["希望採用/稼働時期"], "不明");
  assert.equal(d.共有先となる営業担当, "");
  assert.deepEqual(r.まだ空の必須, ["想定分野", "共有先となる営業担当"]);
  assert.ok(/人に聞いて/.test(r.次にすること));
});

await t("人が決めた値が優先・選択肢で絞る・共有先は名前からメールに・入力済みの URL に欄の番号で入る", async () => {
  const r = await call({ company: "株式会社テスト商事", values: { field: ["新卒採用(媒体)", "アルバイト採用"], job: "営業\n事務", to: "佐藤", when: "3ヶ月以内", date: "2026-12-15 14:00", person: "鈴木 次郎（すずき じろう）" } });
  assert.deepEqual(r.まだ空の必須, []); assert.equal(r.直すところ, undefined);
  assert.equal(r.下書き.共有先となる営業担当, "sato@corp.test");
  assert.equal(r.下書き.募集職種, "営業 事務", "改行は落とす");
  const e = entriesOf(r.formUrl);
  assert.ok(r.formUrl.startsWith("https://docs.google.com/forms/d/e/") && e.usp[0] === "pp_url");
  assert.deepEqual(e["entry.1254828682"], ["新卒採用(媒体)", "アルバイト採用"]);
  assert.equal(e["entry.814516665"][0], "sato@corp.test"); assert.equal(e["entry.1929083812"][0], "2026/12/15 14:00");
  assert.equal(e["entry.783636178"][0], "鈴木 次郎（すずき じろう）"); assert.equal(e["entry.1241162822"][0], "株式会社テスト商事");
  assert.ok(/formUrl を開いて/.test(r.次にすること));
});

await t("選択肢に無い値・名前で何人も当たる共有先は入れずに返す", async () => {
  const r = await call({ company: "テスト商事", values: { field: ["正社員採用"], how: "100名", to: "山田" } });
  assert.equal(r.直すところ.length, 2); assert.equal(r.共有先の候補.length, 2);
  assert.equal(r.下書き.共有先となる営業担当, "");
  assert.ok(!entriesOf(r.formUrl)["entry.1954965802"].includes("100名"), "人数は既定の不明のまま");
});

await t("MOCHICALL に無い会社は、アポ一覧・kincall のあと SF から埋める。URL が分からないと example.com", async () => {
  sfCalls.length = 0; local = { apo: { name: "アポ 太郎", email: "", phone: "" } };
  const r = await call({ company: "どこにもない会社" });
  assert.equal(r.下書き.先方担当者名, "アポ 太郎"); assert.equal(r.出どころ.先方担当者名, "アポ一覧");
  assert.equal(r.下書き.先方のメールアドレス, "sf@client.test"); assert.equal(r.下書き.企業URL, "https://sf.example.jp"); assert.equal(r.下書き.募集勤務地, "大阪府");
  assert.ok(sfCalls.some((s) => /Name LIKE '%どこにもない会社%'/.test(s)));
  local = {};
});

await t("会社名の ' や % で SOQL が壊れない・会社名なしは断る", async () => {
  sfCalls.length = 0;
  await call({ company: "O'Brien%商会" });
  assert.ok(sfCalls.some((s) => s.includes("O\\'Brien商会")));
  await assert.rejects(() => call({ company: "あ" }), /2文字以上/);
  await assert.rejects(() => shoboMcpCall("mochicall_case_share", { company: "テスト商事" }, {}), /ログイン/);
});

// 重さ：リード3万件の中から会社名で探す（本番の PostgreSQL より PGlite は遅いので、全体の時間で見る）
await db.query(`INSERT INTO mc_call_leads (company, person, phone, data) SELECT '株式会社会社' || g, '担当' || g, '03-0000-' || lpad((g % 10000)::text, 4, '0'), '{"HP":"x.jp"}'::jsonb FROM generate_series(1, $1) g`, [SCALE.leads]);
local = {};
await perf(`案件共有の下書き（リード ${SCALE.leads} 件から探す）`, () => call({ company: "会社12345" }), { ms: 1500, block: 1500 });
console.log(`\n${n} 件 OK`);
process.exit(0);
