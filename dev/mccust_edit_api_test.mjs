// 顧客リストに1社ずつ足す・外す・戻す API の試験（2026-12-10 福井さん「この CSV の企業が正しい顧客リスト。削除追加できるようにして」）
// 確かめること：
//   ・見出しの無い MOCHICA の書き出しを取り込むと、その会社が顧客リストになる
//   ・外す・足す・戻すが一覧に効き、CSV を取り込み直しても手の直しが残る（行は消さずに off を立てる）
//   ・手で足しただけの会社を外すと、足した印が取り消されるだけ（外した会社の一覧に残らない）
//   ・メンバーでない人は直せない
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mccust_edit_api_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";

const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log("skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）が無いので、この試験は飛ばします"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };

// 会社名キーは本物を使い、DB だけ PGlite に差し替える
const real = await import("../server/db.js");
mock.module(new URL("../server/db.js", import.meta.url).href, { namedExports: { ...real, dbPool: () => pool } });
const { registerMcCust } = await import("../server/mccust.js");

const routes = [];
const app = Object.fromEntries(["get", "post"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), p, fn })]));
const call = async (m, url, { user = "cs@example.com", body } = {}) => {
  const r = routes.find((x) => x.m === m && x.p === url); assert.ok(r, `道がありません：${m} ${url}`);
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; return this; }, send(s) { this.body = JSON.parse(s); return this; } };
  await r.fn({ user, body, query: {} }, res);
  return { code: res.code, ...res.body };
};
const SF = [{ Id: "001000000000001AAA", Name: "株式会社あおば工業", RecordType: { Name: "Mochica" }, Owner: { Name: "営業A" } },
  { Id: "001000000000002AAA", Name: "株式会社SFだけ", RecordType: { Name: "Mochica" }, Owner: { Name: "営業B" } }];
let sfCalls = 0;
// あおば工業だけ今日受注した＝SF で有効（CSV が無いときの顧客リストの元になる）
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const WON = [{ AccountId: "001000000000001AAA", CloseDate: today, StageName: "受注", IsWon: true, IsClosed: true, Amount: 1, RecordType: { Name: "新規" } }];
registerMcCust(app, {
  sfQueryAll: async (_o, soql) => { sfCalls++; const from = soql.split("FROM")[1] || ""; return /^\s*Account/.test(from) ? SF : /IsWon/.test(soql) ? WON : []; },
  sfOperator: async () => "op", sfActor: async () => "op", sfInfo: async () => ({ instanceUrl: "https://example.my.salesforce.com" }),
  mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: () => false,
});
const names = async () => { const j = await call("GET", "/api/mochica/customers"); return j.rows.filter((r) => r.inCsv).map((r) => r.name).sort(); };

// MOCHICA の書き出し（見出しの行が途中に紛れている）
const HEAD = ["ログインID", "アカウント", "アカウント納品", "アカウント納品日", "会社ID", "法人名", "LINEアカウント登録企業名", "基本年間プラン", "現在利用プラン", "更新前プラン",
  "アップグレードプラン①", "アップグレード①開始月", "アップグレードプラン②", "アップグレード②開始月", "Email", "LINE@ID", "無料開始月", "有料開始月", "有料終了月", "利用期間", "作成日", "備考欄", "12月"];
const mc = (id, name) => [id, "有効", "済み", "2020/01/06", "9" + id, name, name, "ミニマムプラン", "スタンダード", "", "", "", "", "", "x@example.com", "@x", "", "2026/02", "2027/01", "0", "2020/01/05", "", "01月"];
const rows = [mc("1", "株式会社あおば工業"), HEAD, mc("2", "株式会社ネオキャリア"), mc("3", "株式会社ネオキャリア"), mc("4", "みなと物流株式会社")];

assert.equal((await call("POST", "/api/mochica/customers/edit", { user: "other@example.com", body: { op: "add", name: "x" } })).code, 403);
let j = await call("POST", "/api/mochica/customers/csv", { body: { file: "list.csv", head: rows[0], rows: rows.slice(1) } });
assert.equal(j.ok, true); assert.equal(j.n, 4); assert.equal(j.kind, "mochica"); assert.equal(j.cols.name, "法人名");
assert.deepEqual(await names(), ["みなと物流株式会社", "株式会社あおば工業", "株式会社ネオキャリア"].sort());
console.log("ok 見出しの無い MOCHICA の書き出しが顧客リストになる（同じ会社のアカウントは1社）");

// 外す：ネオキャリア（CSV だけの会社）と、あおば工業（SF とも当たる会社。SF の ID と会社名で外す）
j = await call("POST", "/api/mochica/customers/edit", { body: { op: "del", name: "株式会社ネオキャリア" } }); assert.equal(j.ok, true);
j = await call("POST", "/api/mochica/customers/edit", { body: { op: "del", sfid: "001000000000001AAA", name: "株式会社あおば工業" } }); assert.equal(j.ok, true);
assert.deepEqual(await names(), ["みなと物流株式会社"]);
let all = await call("GET", "/api/mochica/customers");
assert.equal(all.csv.removed.length, 2); assert.equal(all.csv.removedN, 3);
assert.equal(all.rows.find((r) => r.name === "株式会社あおば工業").removed, true);
console.log("ok 外す（同じ会社のアカウントはまとめて外れる・SF の会社には外した印）");

// 足す：顧客リストは CSV の会社だけなので断る（2026-12-14 福井さん「手で足すのもやめる」）
assert.equal((await call("POST", "/api/mochica/customers/edit", { body: { op: "add", name: "手で足した会社" } })).code, 400);
assert.equal((await call("POST", "/api/mochica/customers/edit", { body: { op: "add", sfid: "001000000000002AAA" } })).code, 400);
assert.deepEqual(await names(), ["みなと物流株式会社"]);
console.log("ok 足すは断る");

// 戻す：あおば工業を外したのを取り消す
all = await call("GET", "/api/mochica/customers");
const aoba = all.csv.removed.find((e) => e.name === "株式会社あおば工業");
j = await call("POST", "/api/mochica/customers/edit", { body: { op: "undo", id: aoba.id } }); assert.equal(j.ok, true);
assert.ok((await names()).includes("株式会社あおば工業"));
console.log("ok 戻す");

// CSV を取り込み直しても、手で外した印は残る
j = await call("POST", "/api/mochica/customers/csv", { body: { file: "list2.csv", head: rows[0], rows: [...rows.slice(1), mc("5", "株式会社あたらしい")] } });
assert.equal(j.removed, 1);
assert.deepEqual(await names(), ["みなと物流株式会社", "株式会社あおば工業", "株式会社あたらしい"].sort());
const log = (await pool.query(`SELECT op, off FROM mc_cust_edit ORDER BY id`)).rows;
assert.equal(log.length, 2); assert.equal(log.filter((r) => !r.off).length, 1);
console.log("ok CSV を取り込み直しても外した印が残る・直しの記録は消さない");

// CSV を使うのをやめたら、顧客リスト＝SF で有効な会社（2026-12-14 夜「CSV は必須にしなくていい」）
j = await call("POST", "/api/mochica/customers/csv", { body: { off: true } }); assert.equal(j.ok, true);
all = await call("GET", "/api/mochica/customers");
assert.equal(all.csv.noCsv, true); assert.equal(all.csv.sfBase, true);
assert.ok((await names()).length > 0);
assert.ok(!(await names()).includes("みなと物流株式会社"));   // CSV にしか無い会社は出ない
console.log("ok CSV が無ければ SF で有効な会社");

// 前に取り込んだ CSV が残っていれば知らせ、1回で戻せる（2026-12-14 福井さん「本番で確認できない」）。戻しても、手で外した印は効いたまま
assert.deepEqual([all.csv.prev.file, all.csv.prev.n, all.csv.prev.ends], ["list2.csv", 5, 5]);
assert.equal((await call("POST", "/api/mochica/customers/csv", { user: "other@example.com", body: { restore: true } })).code, 403);
j = await call("POST", "/api/mochica/customers/csv", { body: { restore: true } });
assert.deepEqual([j.ok, j.restored, j.n, j.file], [true, true, 5, "list2.csv"]);
all = await call("GET", "/api/mochica/customers");
assert.equal(all.csv.noCsv, false); assert.equal(all.csv.prev, null);
assert.deepEqual(await names(), ["みなと物流株式会社", "株式会社あおば工業", "株式会社あたらしい"].sort());
assert.equal((await call("POST", "/api/mochica/customers/csv", { body: { restore: true } })).code, 400);   // いま CSV があるときは戻さない
assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mc_cust_csv`)).rows[0].n, 4);   // 取り込み2回・やめた印・戻した分。行は消していない
console.log("ok 前に取り込んだ CSV に戻す");
console.log(`done（SF を読んだ回数 ${sfCalls}：一覧の控えで済んでいる）`);
