// 元リードをコネクタから取り込む道具（server/mcleadimpmcp.js）の試験（2026-12-21 福井さん「Claude から元リード追加」）
//
// 確かめること：
//   ・行の確かめはリードを作ると同じ（会社名・電話かメール）。練習の名前・同じ会社（会社名か電話）の重なりは外し、理由を返す
//   ・アプローチ禁止に当たった行は取り込む行に残し、印（ban）を付けて数える（取り込んだあとの照合で、かけるリストから外れる）
//   ・既定は下見：confirm が無ければ取り込まない（mcBalesImportList を呼ばない）。confirm で担当なしのリストとして取り込む
//   ・2,000行を超えたら止める
//   ・重さ：2,000行の確かめで、サーバーを 50ms 以上止めない
// 使い方：node --experimental-test-module-mocks dev/mcleadimp_test.mjs
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
import { perf, rowsOf } from "./mcperf.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const S = (p) => pathToFileURL(path.join(ROOT, p)).href;
let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log("OK ", name); } catch (e) { ng++; console.log("NG ", name, "\n   ", e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n    ") : e); } };

const realDb = await import(S("server/db.js") + "?real=1");
const imported = [], appended = [];
mock.module(S("server/db.js"), { namedExports: { ...realDb, loadApproachBans: async () => {},
  approachBanHitSync: (x) => (/禁止商事/.test(x.company || "") ? { reason: "SF のアプローチ禁止" } : null),
  //   既存のリストへ足す道（2026-12-22）：リストに「メールだけ商会」がもう入っている
  dbPool: () => ({ query: async (q, v) => (/FROM mochica_bales_lists/.test(q) ? { rows: v[0] === "csv:have" || v[0] === "bales:x" ? [{ name: "検討時期アツい", run_at: "2026-12-22" }] : [] } : { rows: [{ co: "メールだけ商会" }] }) }),
  mcBalesAppendRows: async (key, recs) => { appended.push({ key, recs }); return 1 + recs.length; },
  mcBalesImportList: async (key, name, src, recs) => { let n = 0, header = null; for await (const r of recs) { if (r.header) header = r.header; else { n++; imported.push(r); } } imported.header = header; imported.key = key; imported.src = src; return n; } } });
const M = await import(S("server/mcleadimpmcp.js"));
const calls = [];
globalThis.__mcCallApi = async (method, p, from, opt = {}) => { calls.push(p); return { ok: true, items: [] }; };
globalThis.__mcNgApply = async () => 0;
const req = { user: "admin@t" };

const rows = [
  { company: "株式会社あおぞら", phone: "03-1111-2222", extra: { employees: "120" } },
  { company: "株式会社 あおぞら", phone: "03-9999-8888" },        // 会社名が同じ
  { company: "みどり工業", phone: "0311112222" },                // 電話が同じ
  { company: "テスト", phone: "03-3333-4444" },                  // 練習の名前
  { company: "電話なし", email: "" },                             // 電話もメールもない
  { company: "メールだけ商会", email: "info@mail.example.jp" },
  { company: "禁止商事", phone: "06-5555-6666" },
];
await t("planRows：重なり・練習の名前・電話なしを理由つきで外し、禁止は印を付けて残す", async () => {
  const r = M.planRows(rows, { leadSource: "展示会", banHit: (x) => (/禁止/.test(x.company) ? { reason: "禁止" } : null) });
  assert.deepEqual(r.ok.map((x) => x.d.companyName), ["株式会社あおぞら", "メールだけ商会", "禁止商事"]);
  assert.equal(r.bad.length, 4);
  assert.match(r.bad.find((x) => x.i === 1).why, /1行目/);
  assert.equal(r.ok[0].d.leadSource, "展示会"); assert.equal(r.ok[0].d.employees, "120");
  assert.equal(r.ok[2].ban, "禁止");
});
await t("既定は下見：取り込まない", async () => {
  const r = await M.leadImportCall({ action: "add", name: "12月展示会", leadSource: "展示会", rows }, req);
  assert.equal(r.preview, true); assert.equal(r.add, 3); assert.equal(r.banN, 1); assert.equal(imported.length, 0);
});
await t("confirm：担当なしの新しいリストとして取り込む（鍵は名前と中身から）", async () => {
  const r = await M.leadImportCall({ action: "add", name: "12月展示会", leadSource: "展示会", rows, confirm: true }, req);
  assert.equal(r.count, 3); assert.match(r.listKey, /^csv:[0-9a-f]{64}$/); assert.equal(imported.src, "csv");
  assert.ok(imported.header.includes("companyName")); assert.ok(!imported.some((x) => x.d.assign_name));
});
await t("2,000行を超えたら止める・名前が無ければ止める", async () => {
  await assert.rejects(() => M.leadImportCall({ action: "add", name: "x", rows: rowsOf(2001, (i) => ({ company: "会社" + i, phone: "03" + String(10000000 + i) })) }, req), /2,000/);
  await assert.rejects(() => M.leadImportCall({ action: "add", rows }, req), /リスト名/);
});
await t("list を渡すと、そのリストに足す（新しいリストは作らない・もう入っている会社は外す・下見では足さない）", async () => {
  const n0 = imported.length;
  const p = await M.leadImportCall({ action: "add", list: "csv:have", rows }, req);
  assert.equal(p.preview, true); assert.equal(p.add, 2); assert.equal(appended.length, 0);
  const r = await M.leadImportCall({ action: "add", list: "csv:have", rows, confirm: true }, req);
  assert.equal(r.listKey, "csv:have"); assert.equal(r.count, 3); assert.equal(imported.length, n0);
  assert.deepEqual(appended[0].recs.map((d) => d.companyName), ["株式会社あおぞら", "禁止商事"]);
  await assert.rejects(() => M.leadImportCall({ action: "add", list: "csv:none", rows }, req), /見つかりません/);
  await assert.rejects(() => M.leadImportCall({ action: "add", list: "bales:x", rows }, req), /見つかりません/);   // BALES の取り込みには足さない
});
await t("prepare は下見では動かさない", async () => {
  calls.length = 0;
  const r = await M.leadImportCall({ action: "prepare" }, req);
  assert.equal(r.preview, true); assert.ok(!calls.includes("/api/mccall/flow"));
});
await t("重さ：2,000行の確かめ", async () => {
  const big = rowsOf(2000, (i) => ({ company: "株式会社サンプル" + i, phone: "03" + String(10000000 + i), address: "東京都千代田区" + i }));
  const r = await perf("planRows 2000行", async () => M.planRows(big, {}), { ms: 1000 });
  assert.equal(r.ok.length, 2000);
});
console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
