// リスト管理のメンバー別の画面に出す「かけるリストの内訳（リードソース別）」の帯の試験（2026-12-25）
//   管理者の「かけるの状態」の表と同じ色・同じ数になるか、名前の書き方が違っても当たるか、まだ無い人には何も出さないかを確かめる。
// 使い方：node dev/mcsrcband_test.mjs（DB も通信も使わない）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { perf, rowsOf } from "./mcperf.mjs";
const src = readFileSync(new URL("../public/mccall.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const a = src.indexOf("  function srcKit(items) {"), b = src.indexOf("  let readyBox = null;", a);
assert.ok(a > 0 && b > a, "帯の部品が mccall.js にある");
const window = {};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const { srcKit } = new Function("window", "esc", src.slice(a, b) + "\nreturn { srcKit };")(window, esc);
const P = (owner, srcs, o = {}) => ({ name: owner, owner, email: "a@x.jp", today: { made: true, inCall: srcs.reduce((s, x) => s + x.n, 0), srcs, ...o } });
const j = { items: [P("趙 彩娟", [{ v: "展示会", n: 30 }, { v: "CSV", n: 10 }]), P("足立", [{ v: "CSV", n: 100 }, { v: "そのほか", n: 5 }]), P("未作成", [], { inCall: 0 })] };

const h = window.mcTodaySrcBand(j, ["趙", "趙彩娟"]);
assert.match(h, /40件/); assert.match(h, /展示会<small>30件・75％/); assert.match(h, /CSV<small>10件・25％/);
console.log("ok 件数と％・名前の別の書き方（空白の違い・名字だけの書き方が混ざる）でも当たる");
const color = srcKit(j.items).colorOf("CSV");
assert.ok(h.includes(`<i style="background:${color}"></i>CSV`), "管理者の表と同じ色");
assert.ok(srcKit(j.items).srcCell(j.items[0]).includes(`background:${color}`));
assert.ok(window.mcTodaySrcBand(j, "足立").includes('<i style="background:#B8C4C7"></i>そのほか'), "そのほかは灰色");
console.log("ok 色は管理者の表と同じ・そのほかは灰色");
for (const x of [window.mcTodaySrcBand(j, "未作成"), window.mcTodaySrcBand(j, "いない人"), window.mcTodaySrcBand(null, "足立"), window.mcTodaySrcBand(j, "")]) assert.equal(x, "");
console.log("ok まだ無い人・いない人・管理者でない（データなし）ときは何も出さない");
assert.ok(!window.mcTodaySrcBand({ items: [P("x", [{ v: "<b>悪い</b>", n: 1 }])] }, "x").includes("<b>悪い"), "リードソースの名前は字のまま出す");
const big = { items: rowsOf(60, (i) => P("人" + i, rowsOf(40, (k) => ({ v: "ソース" + ((k + i) % 80), n: k + 1 })))) };
await perf("60人×40ソースの帯", () => window.mcTodaySrcBand(big, "人59"), { ms: 100 });
console.log("すべて OK");
