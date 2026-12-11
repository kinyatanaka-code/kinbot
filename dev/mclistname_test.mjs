// かけるリストの名前の付け替え（server/mccall.js renameListIfOld）の試験。DB は偽物（SQL と値を覚えるだけ）。node dev/mclistname_test.mjs
// 2026-12-11 福井さん：「今日かけるリスト（リスト管理）」（list_id 7）を「かけるリスト」へ。id・today_src は変えない・戻せる形で。
import assert from "node:assert/strict";
import { renameListIfOld } from "../server/mccall.js";

let n = 0, ng = 0;
const t = async (name, fn) => { n++; try { await fn(); } catch (e) { ng++; console.log("NG", name, "\n   ", String(e.message).split("\n")[0]); } };
// 偽の DB：mc_call_lists の1行だけを持ち、UPDATE … WHERE id=$1 AND name=$3 を本物と同じ決まりで当てる
const fakeDb = (row) => { const seen = []; return { row, seen, query: async (sql, p) => { seen.push({ sql, p });
  if (!/^UPDATE mc_call_lists SET name=\$2 WHERE id=\$1 AND name=\$3$/.test(sql)) throw new Error("思っていない SQL：" + sql);
  if (row.id === p[0] && row.name === p[2]) { row.name = p[1]; return { rowCount: 1 }; } return { rowCount: 0 }; } }; };
const OLD = "今日かけるリスト（リスト管理）", NEW = "かけるリスト";

await t("前の名前のままなら付け替える（id・today_src は触らない）", async () => {
  const db = fakeDb({ id: 7, name: OLD, today_src: true });
  assert.equal(await renameListIfOld(db.query, 7, OLD, NEW), true);
  assert.deepEqual(db.row, { id: 7, name: NEW, today_src: true });
});
await t("2回目は何もしない（もう新しい名前）", async () => {
  const db = fakeDb({ id: 7, name: NEW, today_src: true });
  assert.equal(await renameListIfOld(db.query, 7, OLD, NEW), false); assert.equal(db.row.name, NEW);
});
await t("管理者が付けた別の名前は変えない", async () => {
  const db = fakeDb({ id: 7, name: "インサイドのかけるリスト", today_src: true });
  assert.equal(await renameListIfOld(db.query, 7, OLD, NEW), false); assert.equal(db.row.name, "インサイドのかけるリスト");
});
await t("戻すときは前と後を入れ替えて呼べば元の名前に戻る", async () => {
  const db = fakeDb({ id: 7, name: NEW, today_src: true });
  assert.equal(await renameListIfOld(db.query, 7, NEW, OLD), true); assert.equal(db.row.name, OLD);
});
await t("id が無い・同じ名前どうしなら DB を読まない", async () => {
  const db = fakeDb({ id: 7, name: OLD });
  assert.equal(await renameListIfOld(db.query, 0, OLD, NEW), false); assert.equal(await renameListIfOld(db.query, 7, NEW, NEW), false); assert.equal(db.seen.length, 0);
});
console.log(`mclistname_test: ${n - ng}/${n} 合格`);
process.exit(ng ? 1 : 0);
