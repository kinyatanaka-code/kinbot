// リスト管理のメンバー別で、同じ人が2枚（ドッペルゲンガー）にならないことの試験（2026-12-08 福井さん「仕組みとして2つ作れないように」）
//
// 何を確かめるか（public/mcbales.js・server/index.js の本物のコードを取り出して動かす）：
//   A. 名簿（メンバー別に出す人）の保存・読み出し（mcMemberList）：空白だけ違う名前は最初の書き方1つだけ。順番と書き方は変えない
//   B. ホームのメンバー別：名簿に「足立」と「足立瞬弥」、「趙」と「趙彩娟」のように同じ人が2通りで入っていても、名簿の名前に寄せて1枚
//   C. 段で見る・グループ／温度のメンバー（memMerge・memUniq）：空白だけ違う名前は1枚にまとめ、件数・率は足す
//   D. 重さ：30人・60通りの名前で、カードを作る計算が Node を止めない
//
// 使い方：node dev/mcmember_dup_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { perf } from "./mcperf.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = fs.readFileSync(path.join(ROOT, "public/mcbales.js"), "utf8");
const srv = fs.readFileSync(path.join(ROOT, "server/index.js"), "utf8");
const pick = (src, re, what) => { const m = src.match(re); assert.ok(m, `${what} がコードに見つかりません（書き方が変わったら、この試験も直してください）`); return m[0]; };

// 本物のコードを取り出す
const memSrc = pick(pub, /const memKey = [\s\S]*?\n  const memUniq = [^\n]*\n/, "memKey・memMerge・memUniq");
const { memKey, memMerge, memUniq } = new Function(`${memSrc}; return { memKey, memMerge, memUniq };`)();
const mcMemberList = new Function(`${pick(srv, /const mcMemberList = [\s\S]*?return out\.slice\(0, 60\); \};/, "mcMemberList")}; return mcMemberList;`)();
const canonSrc = pick(pub, /const nz = \(x\) => [^\n]*canon = [^\n]*\n/, "名簿の名前に寄せる canon");
const shownSrc = pick(pub, /const seenM = new Set\(\)[^\n]*\n[^\n]*const shown0 = [^\n]*\n/, "ホームのメンバー別のカード（shown0）");
const homeCards = new Function("members", "vals", "ros", `${canonSrc}${shownSrc}; return shown0;`);
const mxSrc = pick(pub, /members = \(members \|\| \[\]\)\.filter\(\(x\) => nz\(canon\(x\)\) !== nz\(b\.dataset\.mx\)\);/, "× で外す");
const removeCard = new Function("members", "ros", "b", `${canonSrc}${mxSrc} return members;`);

let n = 0, failed = 0;
const t = async (name, fn) => { n++; try { await fn(); console.log("ok", name); } catch (e) { failed++; console.log("NG", name, "\n  ", e.message); } };
const ROS = ["趙彩娟", "岩浪大己", "足立 瞬弥", "森康晴"];

await t("A. 名簿の保存・読み出し：空白だけ違う名前は最初の1つだけ（書き方・順番はそのまま）", () => {
  assert.deepEqual(mcMemberList(["足立 瞬弥", "足立瞬弥", " 岩浪大己 ", "岩浪　大己", "", null, "趙"]), ["足立 瞬弥", "岩浪大己", "趙"]);
  assert.deepEqual(mcMemberList("x"), []);
  assert.equal(mcMemberList(Array.from({ length: 80 }, (_, i) => `人${i}`)).length, 60);
});

await t("B. ホームのメンバー別：同じ人が2通りで名簿に入っていても1枚（名簿の名前に寄せる）", () => {
  const vals = [{ v: "趙彩娟", n: 30 }, { v: "岩浪大己", n: 20 }, { v: "足立 瞬弥", n: 10 }];   // サーバーの件数は寄せて合算ずみ
  const cards = homeCards(["趙", "趙彩娟", "岩浪 大己", "岩浪大己", "足立", "足立瞬弥", "森康晴"], vals, ROS);
  assert.deepEqual(cards.map((c) => c.v), ["趙彩娟", "岩浪大己", "足立 瞬弥", "森康晴"]);
  assert.deepEqual(cards.map((c) => c.n), [30, 20, 10, 0]);
  // 名簿が空なら、件数のある人がそのまま（重なりなし）
  assert.deepEqual(homeCards([], vals, ROS).map((c) => c.v), ["趙彩娟", "岩浪大己", "足立 瞬弥"]);
});

await t("B2. × で外すと、同じ人の別の書き方もまとめて名簿から外れる（外したのにカードが残らない）", () => {
  assert.deepEqual(removeCard(["趙", "趙彩娟", "足立", "足立瞬弥", "森康晴"], ROS, { dataset: { mx: "足立 瞬弥" } }), ["趙", "趙彩娟", "森康晴"]);
});

await t("C. 段で見る・グループ／温度：空白だけ違う名前は1枚にまとめ、件数・率は足す", () => {
  const items = [{ v: "岩浪 大己", n: 3, apo: 1, called: 2, conn: 1 }, { v: "岩浪大己", n: 5, apo: 0, called: 4, conn: 2 }, { v: "森康晴", n: 2, apo: 0, called: 1, conn: 0 }];
  const m = memMerge(items);
  assert.deepEqual(m, [{ v: "岩浪 大己", n: 8, apo: 1, called: 6, conn: 3 }, { v: "森康晴", n: 2, apo: 0, called: 1, conn: 0 }]);
  assert.equal(items[0].n, 3, "元のデータを書き換えている");
  assert.deepEqual(memUniq(["岩浪大己", "岩浪 大己", "森康晴", "", "森　康晴"]), ["岩浪大己", "森康晴"]);
  assert.equal(memKey("足立　瞬弥"), "足立瞬弥");
});

await t("D. 重さ：30人・60通りの名前で、カードを作る計算が Node を止めない", async () => {
  const people = Array.from({ length: 30 }, (_, i) => `重さ${String(i).padStart(2, "0")}太郎`);
  const ros = people.map((p) => p.replace("太郎", " 太郎"));
  const members = people.flatMap((p) => [p, p.replace("太郎", "　太郎")]);
  const vals = people.flatMap((p, i) => [{ v: p, n: i, apo: 1, called: 2, conn: 1 }, { v: p.replace("太郎", " 太郎"), n: 1, apo: 0, called: 1, conn: 0 }]);
  const cards = await perf("メンバー別のカード 30人・60通り", async () => [homeCards(members, memMerge(vals), ros), memMerge(vals), memUniq(members)], { ms: 500 });
  assert.equal(cards[1].length, 30); assert.equal(cards[2].length, 30);
});

console.log(`\n${n - failed}/${n} 通りました`);
process.exit(failed ? 1 : 0);
