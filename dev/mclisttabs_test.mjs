// リスト管理のタブのまとめ（全体像／リストを選ぶ／分析）と「リストを選ぶ」の画面の試験（2026-12-25 福井さん「やりたいことが同じものは統合」「直感的でごちゃつかないように」）
//   A. サーバーの切り口が、どれも左の目次のどこかに1回だけ出る（画面を畳んだせいで見られなくなる切り口を作らない）
//   B. 前のタブの名前を覚えているブラウザでも、同じ画面が開く。はじめて開く人の「分析」は、管理者でなくても見られる「今日の進み」
//   C. 画面の部品（data-…）と、押したときの動きの付け忘れが無い
//   D. 現場の量（切り口26×12値・一覧500件）の組み立てが重くない
// 使い方：node dev/mclisttabs_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8").replaceAll("\r\n", "\n");
let ng = 0;
const t = async (name, fn) => { try { await fn(); console.log("OK ", name); } catch (e) { ng++; console.log("NG ", name, "\n   ", e.message); } };
const cuts = read("public/mccuts.js"), bales = read("public/mcbales.js");
const { cutDefsAll } = await import(pathToFileURL(path.join(ROOT, "server/mccuts.js")).href);
const keys = cutDefsAll().map((c) => c.k);

// 画面の部品を取り出して動かす（DOM は要らない、文字を組み立てるところだけ）
const src = cuts.slice(cuts.indexOf("  const CATS = ["), cuts.indexOf("  function draw(root, o = {}) {"));
const box = { localStorage: { getItem: () => null, setItem() {} }, out: {} };
const pre = cuts.slice(cuts.indexOf("  const esc ="), cuts.indexOf("  // 中身を変える操作をしたら")) + cuts.slice(cuts.indexOf("  const nf ="), cuts.indexOf("  async function render(root) {"));
vm.runInNewContext(`${pre}; admin = true; const fill = { badge: () => "" };\n${src}\nout.api = { CATS, catsOf, navHtml, panelHtml, quickHtml, boardHtml, setPick, toggle, set: (v) => { f = fOf(v); } };`, box);
const A = box.out.api;
const V = Array.from({ length: 12 }, (_, i) => ({ v: `値${i}<b>`, n: 4000 - i * 300, called: 900, conn: 100, apo: 9 }));
const D = { cuts: keys.map((k) => ({ k, label: `切り口${k}`, st: "ok", src: "出どころ", items: [...V, { rest: true, label: "ほか 3種類", n: 50, called: 1, conn: 0, apo: 0 }] })) };
const byK = Object.fromEntries(D.cuts.map((c) => [c.k, c]));

await t(`A. サーバーの切り口 ${keys.length}個が、目次に1回ずつ出る`, () => {
  const all = A.catsOf(D).flatMap((g) => [...g.cuts]);
  assert.deepEqual([...all].sort(), [...keys].sort());
  assert.ok(!A.catsOf(D).some((g) => g.k === "etc"), "分類に入れていない切り口がある（CATS に足す）");
});
await t("A. あとから増えた切り口は「そのほか」に出る", () => {
  const x = A.catsOf({ cuts: [...D.cuts, { k: "zzz", items: [] }] }).at(-1);
  assert.equal(x.k, "etc"); assert.deepEqual([...x.cuts], ["zzz"]);
});
await t("A. 選んだ切り口だけを出す・値の文字はそのまま HTML にならない・選んだ値／除いた値の印", () => {
  A.set({ inc: { gyokai: ["値0<b>"] }, exc: { gyokai: ["値1<b>"] } });
  const h = A.panelHtml(byK.gyokai);
  assert.equal(h.split('class="cx-r ').length - 1, 13); assert.ok(!h.includes("値0<b>"));
  assert.equal(h.split('class="cx-r inc"').length - 1, 1); assert.equal(h.split('class="cx-r exc"').length - 1, 1);
  const nav = A.navHtml(D, byK); assert.ok(/data-cat="co"[^]*?<em>2<\/em>/.test(nav), "選んだ数が分類に出ない");
  A.set({});
});
await t("B. 前のタブの名前（ana・meas・cana・lana）が「分析」の中に全部ある・先頭は管理者でなくても見られるもの", () => {
  const m = bales.match(/const ANA_TABS = \[([^]*?)\n  \];/)[1]; const ks = [...m.matchAll(/k: "(\w+)"/g)].map((x) => x[1]);
  assert.deepEqual([...ks].sort(), ["ana", "cana", "lana", "meas"]); assert.equal(ks[0], "ana");
  const kept = bales.match(/let homeTab = "tiers";.*/)[0]; for (const k of ks) assert.ok(kept.includes(`t === "${k}"`), `${k} を覚えたブラウザで開けない`);
  for (const k of ks) assert.ok(bales.includes(`if (homeTab === "${k}")`), `${k} の中身を描くところが無い`);
  assert.ok(/registerMcTodayAna[^]*?app\.get\("\/api\/mccall\/today-ana", guard\(/.test(read("server/mctodayana.js")), "今日の進みが管理者だけになっている");
});
await t("C. 押せる部品に、押したときの動きが付いている", () => {
  const ui = cuts.slice(cuts.indexOf("  const CATS = ["), cuts.indexOf("  function wire(root) {")), wire = cuts.slice(cuts.indexOf("  function wire(root) {"), cuts.indexOf("  // ---- データの充足率と「埋める作業」"));
  const btn = [...ui.matchAll(/<(?:button|select|input)[^>]*?\sdata-([a-z]+)/g)].map((x) => x[1]);
  const miss = [...new Set(btn)].filter((k) => !wire.includes(`[data-${k}`));
  assert.ok(btn.length > 15); assert.deepEqual(miss, []);
});
await t("C. 検索は、日本語の変換が終わるまで描き直さない", () => assert.ok(/compositionstart/.test(cuts) && /if \(composing \|\| /.test(cuts)));

await perf(`目次＋選んだ切り口の組み立て（${keys.length}×12値）`, () => A.navHtml(D, byK) + A.panelHtml(byK.gyokai) + A.quickHtml(byK), { ms: 20 });
await perf(`全部を並べる表示の組み立て（${keys.length}×12値）`, () => A.boardHtml(D), { ms: 50 });
console.log(ng ? `NG ${ng}件` : "全部 OK"); process.exit(ng ? 1 : 0);
