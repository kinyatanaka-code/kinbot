// 同じ人の所有者の書き方（「趙」と「趙彩娟」）を本人とみなす試験（2026-12-09 福井さん「青山商事が趙のリードなのに趙のリードになっていない」）
//
// 何を確かめるか（server/db.js・server/mctransfer.js の本物の関数を動かす。DB は使わない）：
//   A. ownerAliasMap：名字だけの名前は、その名字で始まる長い名前が1つだけのときに別名。同じ名字が2人なら当てない
//   B. mcOwnedByOther（「かける」で外す見分け）：本人が「趙彩娟」でも「趙」の会社を外さない。ほかの人の会社は今までどおり外す
//   C. judgeOwner（探してかける）：本人には「あなたのリード」、ほかの人には「趙さんのリード」のまま
//   D. 重さ：所有者3万行・30人で別名を作り、1件の見分けが Node を止めない
//
// 使い方：node dev/mcowner_alias_test.mjs
import assert from "node:assert/strict";
import { ownerAliasMap, mcOwnedByOther, normCompanyKey } from "../server/db.js";
import { judgeOwner } from "../server/mctransfer.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

let ok = 0, ng = 0;
const t = async (name, fn) => { try { await fn(); ok++; console.log(`OK  ${name}`); } catch (e) { ng++; console.log(`NG  ${name}\n    ${e.message}`); } };

// 本番（2026-12-09）の所有者の書き方そのまま
const VALS = ["小賀坂", "岩浪 大己", "足立", "内藤 賴郁亜", "森康晴", "重永 浩汰", "大沢 瑛太", "本炭更紗", "趙", "福井", "趙彩娟", "岩浪大己", "内藤賴郁亜", "重永浩汰"];
const PEOPLE = ["趙彩娟", "福井聖", "小賀坂和也", "足立 瞬弥", "岩浪大己", "森康晴", "山田光治"];

await t("A1 「趙」と「趙彩娟」は同じ人", () => {
  const m = ownerAliasMap(VALS, PEOPLE);
  assert.deepEqual([...m.get("趙彩娟")].sort(), ["趙", "趙彩娟"].sort());
  assert.deepEqual([...m.get("趙")].sort(), ["趙", "趙彩娟"].sort());
});
await t("A2 kinbot の名前だけにあるフルネームでも当たる（福井→福井聖）", () => {
  const m = ownerAliasMap(VALS, PEOPLE);
  assert.ok(m.get("福井").has("福井聖"));
});
await t("A3 同じ名字の人が2人いたら当てない", () => {
  const m = ownerAliasMap(["趙", "趙彩娟"], ["趙彩娟", "趙太郎"]);
  assert.equal(m.get("趙"), undefined);
  assert.equal(m.get("趙彩娟"), undefined);
});
await t("A4 空白だけ違う名前どうしは別名にしない（空白を外して同じ名前として扱う）", () => {
  const m = ownerAliasMap(["岩浪 大己", "岩浪大己"], ["岩浪大己"]);
  assert.equal(m.get("岩浪大己"), undefined);
});
await t("A5 ほかの人どうしは混ざらない（森康晴と小賀坂）", () => {
  const m = ownerAliasMap(VALS, PEOPLE);
  assert.ok(!m.get("小賀坂") || !m.get("小賀坂").has("森康晴"));
  assert.equal(m.get("森康晴"), undefined);
});

// 主のリストの索引（db.js mcBalesOwnerIndex と同じ形）
const LK = "bales:すべてのリード";
function idxOf(rows) {
  const row = new Map(), co = new Map(), lid = new Map();
  const put = (m, k, o) => { if (!k) return; const s = m.get(k) || new Set(); s.add(String(o).replace(/[\s　]+/g, "")); m.set(k, s); };
  for (const r of rows) { row.set(r.k, String(r.o).replace(/[\s　]+/g, "")); put(co, normCompanyKey(r.cn), r.o); if (r.lid) put(lid, r.lid.slice(0, 15), r.o); }
  return { listKey: LK, row, co, lid, alias: ownerAliasMap(rows.map((r) => r.o), PEOPLE) };
}
const ROWS = [
  { k: "aoyama", o: "趙", cn: "青山商事グループ", lid: "00QA9000003YB9BMAW" },
  { k: "x1", o: "趙彩娟", cn: "株式会社エックス" },
  { k: "s1", o: "大沢 瑛太", cn: "親和電機株式会社" },
];
const IDX = idxOf(ROWS);

await t("B1 本人（趙彩娟）は、所有者「趙」の主のリストの行を外さない", () => {
  assert.equal(mcOwnedByOther(IDX, "趙彩娟", { src: "bales", src_key: `${LK}|aoyama`, company: "青山商事グループ" }), false);
});
await t("B2 本人（趙彩娟）は、会社名・SF リードで当たる「趙」の会社（MOCHICALL のほかのリスト）を外さない", () => {
  assert.equal(mcOwnedByOther(IDX, "趙彩娟", { src: "csv", src_key: "x|1", company: "青山商事グループ" }), false);
  assert.equal(mcOwnedByOther(IDX, "趙彩娟", { src: "sf", src_key: "y|1", company: "別の名前", sf_lead_id: "00QA9000003YB9BMAW" }), false);
});
await t("B3 本人が「趙」で決まっていても、「趙彩娟」の行は本人のもの", () => {
  assert.equal(mcOwnedByOther(IDX, "趙", { src: "bales", src_key: `${LK}|x1`, company: "株式会社エックス" }), false);
});
await t("B4 ほかの人（大沢 瑛太）の会社は今までどおり外す", () => {
  assert.equal(mcOwnedByOther(IDX, "趙彩娟", { src: "bales", src_key: `${LK}|s1`, company: "親和電機株式会社" }), true);
  assert.equal(mcOwnedByOther(IDX, "趙彩娟", { src: "csv", src_key: "x|2", company: "親和電機株式会社" }), true);
});
await t("B5 ほかの人には「趙」の会社はほかの人の会社のまま", () => {
  assert.equal(mcOwnedByOther(IDX, "福井", { src: "bales", src_key: `${LK}|aoyama`, company: "青山商事グループ" }), true);
});
await t("B6 alias の無い古い索引でも今までどおり動く", () => {
  const old = { ...IDX, alias: undefined };
  assert.equal(mcOwnedByOther(old, "趙", { src: "bales", src_key: `${LK}|aoyama` }), false);
  assert.equal(mcOwnedByOther(old, "趙彩娟", { src: "bales", src_key: `${LK}|aoyama` }), true);
});

const lead = { src: "bales", src_key: `${LK}|aoyama`, company: "青山商事グループ", sf_lead_id: "00QA9000003YB9BMAW", assigned_to: null };
const names = new Map([["cho@example.com", "趙彩娟"], ["fukui@example.com", "福井聖"]]);
await t("C1 探してかける：趙さん本人（BALES 名＝趙彩娟）には「あなたのリード」", () => {
  const o = judgeOwner(lead, { u: "cho@example.com", myB: "趙彩娟", idx: IDX, fmap: new Map([["趙彩娟", "cho@example.com"], ["趙", "cho@example.com"]]), names });
  assert.equal(o.st, "mine");
});
await t("C2 探してかける：ほかの人には「趙彩娟さんのリード」（申請が趙さんに届く）", () => {
  const o = judgeOwner(lead, { u: "fukui@example.com", myB: "福井", idx: IDX, fmap: new Map([["趙彩娟", "cho@example.com"], ["趙", "cho@example.com"]]), names });
  assert.equal(o.st, "other"); assert.equal(o.email, "cho@example.com"); assert.equal(o.name, "趙彩娟");
});
await t("C3 MOCHICALL の担当がほかの人なら、別名があってもほかの人のリード", () => {
  const o = judgeOwner({ ...lead, assigned_to: "fukui@example.com" }, { u: "cho@example.com", myB: "趙彩娟", idx: IDX, fmap: new Map(), names });
  assert.equal(o.st, "other");
});

// D. 重さ：所有者3万行（SCALE.leads）・30人（名字だけとフルネームが半々）
const N = SCALE.leads, P = SCALE.users;
const fulls = rowsOf(P, (i) => `姓${i}名${i}`);
const big = rowsOf(N, (i) => ({ k: `r${i}`, o: i % 2 ? fulls[i % P] : `姓${i % P}`, cn: `会社${i}`, lid: `00Q${String(i).padStart(12, "0")}` }));
await t("D1 別名を作る（3万行・30人）", async () => {
  const r = await perf("ownerAliasMap 3万行", () => ownerAliasMap(big.map((x) => x.o), fulls), { ms: 50, block: 50 });
  assert.ok(r);
});
await t("D2 1件の見分け × 3万回（「かける」の候補を全部見る量）", async () => {
  const bi = idxOf(big);
  await perf("mcOwnedByOther 3万件", () => { for (const x of big) mcOwnedByOther(bi, fulls[3], { src: "csv", src_key: "c|1", company: x.cn, sf_lead_id: x.lid }); }, { ms: 300, block: 300 });
});

console.log(`\n${ok} OK / ${ng} NG`);
process.exit(ng ? 1 : 0);
