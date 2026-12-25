// リスト管理のタブのまとめ（全体像／リストを選ぶ／分析）と「リストを選ぶ」の画面の試験（2026-12-25 福井さん「やりたいことが同じものは統合」「直感的でごちゃつかないように」）
//   A. サーバーの切り口が、どれも左の目次のどこかに1回だけ出る（画面を畳んだせいで見られなくなる切り口を作らない）
//   B. 前のタブの名前を覚えているブラウザでも、同じ画面が開く。はじめて開く人の「分析」は、管理者でなくても見られる「今日の進み」
//   C. 画面の部品（data-…）と、押したときの動きの付け忘れが無い
//   E. 分析の期間とグループの欄は1つだけ（public/mcanabar.js）。施策・人・会社の属性が同じ期間・同じグループで頼む
//   F. 重なっていた表が片方にだけ出る。グループを今日に入れる・止めるボタンは「全体像」と「施策」だけ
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

// ---------- 分析の共通の欄（期間とグループ） ----------
//   画面のファイルをそのまま読み込み、描いた文字と、サーバーへの頼み方を見る（DOM は、中身の文字を覚えるだけの代わりのもの）
const NOW = new Date(2026, 11, 25), GS = [{ id: 7, name: "製造<b>", n: 40, gone: false }, { id: 9, name: "未配布", n: 0, gone: false }];
const rr = { conn: 0.2, ca: 0.3, apo: 0.06, rej: 0.1 }, few = { calls: 60, few: false, r: rr };
const mrow = (id, v) => ({ id, v, n: 40, leads: 30, calls: 60, conn: 12, apo: 4, rej: 1, today: 5, todayLeft: 2, left: 9, who: ["森"], few: false, r: rr, d: rr, dp: rr, other: { r: rr }, prev: { calls: 50, few: false, r: rr } });
const adds = [{ id: 7, v: "製造<b>", hidden: 0, sum: mrow(7, "x"), items: [{ ...mrow(7, "x"), kind: "p", eid: 3, at: NOW, by: "福井", live: true, byWho: [{ v: "森", ...few }], byList: [{ v: "L", ...few }] }] }, { id: 8, v: "物流", hidden: 0, sum: mrow(8, "y"), items: [{ ...mrow(8, "y"), kind: "b", eid: 4, at: NOW, by: "福井", byWho: [], byList: [] }] }];
const sum = { n: 1, calls: 60, r: rr, dp: rr, prev: { calls: 5, few: false, r: rr } };
const people = (n) => Array.from({ length: n }, (_, i) => ({ who: `u${i}`, name: `人${i}`, calls: i ? 20 + i * 10 : 0, conn: i, apo: 1, rej: 1, tm: 2, days: i ? 5 : 0, topRej: i ? { k: "他社<i>", n: 2 } : null, weeks: [{ label: "W1", calls: 9, conn: 1, apo: 0 }], mix: { list: { L1: 5 }, source: { S1: 5 } } }));
const dimOf = (k, label) => ({ k, label, items: [{ v: k === "list" ? "L1" : "S1", calls: 5, conn: 1, apo: 0, rej: 0, tk: 1, tm: 1, tma: 0, by: [{ who: "u1", calls: 5, conn: 1, apo: 0 }] }] });
const ANS = {
  "/api/mccall/ana-groups": { ok: true, items: GS },
  "/api/mccall/measana": { ok: true, state: "ready", from: "2026-11-26", to: "2026-12-25", days: 30, today: "2026-12-25", at: NOW, minCalls: 30, on: [mrow(0, "リストA")], off: [], idle: [], onSum: sum, offSum: sum, adds, allGroups: GS, pushes: [{ id: 3, group: 7, n: 40, at: NOW }], groups: { on: [mrow(7, "製造<b>"), mrow(8, "物流")], off: [], idle: [], onSum: sum, offSum: sum } },
  "/api/mccall/callstats": { ok: true, from: "2026-11-26", to: "2026-12-25", at: NOW, tot: { calls: 300, conn: 30, apo: 6, rej: 5, tm: 9 }, weeks: [{ label: "W1", calls: 9, conn: 1, apo: 0 }], members: people(9) },
  "/api/mccall/callqual": { ok: true, members: null },
  "/api/mccall/listana": { ok: true, state: "ready", from: "2026-11-26", to: "2026-12-25", days: 30, at: NOW, tot: { calls: 300, conn: 30, apo: 6, rej: 5, tk: 9, tm: 9, tma: 1 }, members: people(9), reasons: [{ k: "他社", n: 5 }], reasonsBy: {}, dims: [dimOf("list", "リストの種類"), dimOf("group", "グループ"), dimOf("source", "リードソース"), dimOf("gyokai", "業界")] },
};
function screen(store = {}) {
  const urls = [], node = () => { const x = { innerHTML: "", isConnected: true, hidden: false, dataset: {}, classList: { toggle() {} }, on: {}, addEventListener(k, f) { this.on[k] = f; }, focus() {}, contains: () => false, matches: () => false, setAttribute() {}, querySelector: (s) => (x.subs[s] ||= node()), querySelectorAll: () => [], subs: {} }; return x; };
  const D0 = class extends Date { constructor(...a) { if (a.length) super(...a); else super(NOW.getTime()); } };
  const w = { localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } }, document: { activeElement: null }, Date: D0, console, setTimeout, encodeURIComponent, alert() {}, confirm: () => true, scrollTo() {},
    fetch: async (u) => { urls.push(u); const j = ANS[u.split("?")[0]]; return { ok: !!j, status: j ? 200 : 404, json: async () => j || {} }; } };
  w.window = w; vm.createContext(w);
  for (const f of ["mcanabar", "mclistana", "mccallstats", "mcmeasana"]) vm.runInContext(read(`public/${f}.js`), w);
  const body = node(), bar = node(), mod = { meas: w.mcMeasAna, cana: w.mcCallStats, lana: w.mcListAna };
  const open = async (tab) => { w.mcAnaBar.render(bar, { tab, onChange: () => mod[tab].render(body) }); mod[tab].render(body); await wait(); return body.innerHTML; };
  const wait = async () => { for (let i = 0; i < 12; i++) await new Promise((ok) => setImmediate(ok)); };
  return { w, urls, body, bar, open, wait, store };
}
const only = (urls, p) => urls.filter((u) => u.startsWith(p));
await t("E. 期間：ボタン・月・日付のどれで選んでも、正しい日付になる。定性面には月で渡す", () => {
  const of = (per) => { const { w } = screen({ kb_ana_per: JSON.stringify(per) }); return [w.mcAnaBar.range().join("〜"), w.mcAnaBar.months().join("〜")]; };
  assert.deepEqual(of(null), ["2026-11-26〜2026-12-25", "2026-12〜2026-12"]);
  assert.deepEqual(of({ k: "d7" }), ["2026-12-19〜2026-12-25", "2026-12〜2026-12"]); assert.deepEqual(of({ k: "lm" }), ["2026-11-01〜2026-11-30", "2026-11〜2026-11"]);
  assert.deepEqual(of({ k: "m3" }), ["2026-10-01〜2026-12-25", "2026-10〜2026-12"]); assert.deepEqual(of({ k: "m", m: "2026-02" }), ["2026-02-01〜2026-02-28", "2026-02〜2026-02"]);
  assert.deepEqual(of({ k: "m", m: "2026-12" })[0], "2026-12-01〜2026-12-25", "今月を選んだら今日まで"); assert.deepEqual(of({ k: "custom", from: "2026-10-05", to: "2026-11-02" }), ["2026-10-05〜2026-11-02", "2026-10〜2026-11"]);
  assert.deepEqual(of({ k: "へん" })[0], "2026-11-26〜2026-12-25", "読めない覚えは、はじめの期間に戻す");
});
await t("E. 3つの画面が同じ期間・同じグループで頼む。グループは覚えない・期間は覚える", async () => {
  const s = screen(); for (const k of ["meas", "cana", "lana"]) await s.open(k);
  const per = "from=2026-11-26&to=2026-12-25"; for (const p of ["measana", "callstats", "listana"]) assert.equal(only(s.urls, `/api/mccall/${p}`)[0], `/api/mccall/${p}?${per}`);
  assert.equal(only(s.urls, "/api/mccall/ana-groups").length, 1, "グループの一覧は画面を切り替えても1回だけ読む");
  s.urls.length = 0; s.w.mcAnaBar.setGid(7); await s.wait(); await s.open("cana");
  assert.deepEqual(s.urls.map((u) => u), [`/api/mccall/listana?${per}&group=7`, `/api/mccall/callstats?${per}&group=7`]);
  assert.ok(!Object.keys(s.store).some((k) => /grp|gid/.test(k)) && !JSON.stringify(s.store).includes('7"'), "グループをブラウザに覚えている");
  assert.ok(/data-bgrp/.test(s.bar.innerHTML) && s.bar.innerHTML.includes("製造&lt;b&gt;（40社）") && s.bar.innerHTML.includes("未配布（まだ配っていません）") && !s.bar.innerHTML.includes("製造<b>"));
  assert.ok(s.bar.innerHTML.includes("配った日以降にかけた記録だけ"), "一部だけの数字だと分かる文が無い");
});
await t("E. 期間・グループを選ぶ欄は1つだけ（各画面に自分の欄が残っていない）", async () => {
  const s = screen(); for (const k of ["meas", "cana", "lana"]) { const h = await s.open(k); assert.ok(h.length > 500, `${k} が描けていない：${h}`); assert.ok(!/type="(date|month)"|<select|aria-label="期間"/.test(h), `${k} に自分の欄が残っている`); }
  assert.ok(/homeTab === "ana" \? "" : '<div data-anabar><\/div>'/.test(bales), "今日の進みには共通の欄を出さない");
  const html = read("public/mochica.html"); assert.ok(html.indexOf("/mcanabar.js?v=") > 0 && ["mclistana", "mccallstats", "mcmeasana"].every((f) => html.indexOf("/mcanabar.js?v=") < html.indexOf(`/${f}.js?v=`)), "共通の欄を先に読み込む");
});
await t("F. 担当接続率の差は「人」だけ・リストとグループの表は「施策」だけ・お断り理由は「会社の属性」だけ", async () => {
  const s = screen(), h = {}; for (const k of ["meas", "cana", "lana"]) h[k] = await s.open(k);
  assert.ok(h.cana.includes("接続率の比べ") && h.cana.includes("la-gap") && !h.lana.includes("la-gap") && !h.lana.includes("担当接続率"));
  assert.ok(h.lana.includes('data-ldim="source"') && !h.lana.includes('data-ldim="list"') && !h.lana.includes('data-ldim="group"') && h.lana.includes("お断り理由"));
  assert.ok(h.cana.includes("他社&lt;i&gt;") && !h.cana.includes("他社<i>")); assert.ok(h.cana.includes("メンバーごとのかけ先の割合"));
  assert.equal(only(s.urls, "/api/mccall/listana").length, 1, "「人」を開いただけでは、重い集計（リスト分析）を頼まない");
  const bx = { innerHTML: "", isConnected: true }; await s.w.mcListAna.mix(bx); assert.ok(bx.innerHTML.includes("la-mix") && bx.innerHTML.includes("la-heat") && bx.innerHTML.includes("L1"));
});
await t("F. グループを選ぶと、施策はそのグループの成績と入れた回だけ。まだ配っていないグループからも今日に入れられる", async () => {
  const s = screen({ kb_meas_unit: "grp" }); let h = await s.open("meas");
  assert.ok(h.includes('data-mgsel="7"') && h.includes('data-mpush="7"') && h.includes("物流"));
  s.w.mcAnaBar.setGid(7); await s.wait(); h = s.body.innerHTML;
  assert.ok(h.includes("このグループの成績") && h.includes('data-mpush="7"') && h.includes('data-mstop="3"') && h.includes('data-mev="p3"') && !h.includes("物流") && !h.includes('data-mev="b4"') && !h.includes("data-munit") && !h.includes("ms-gr"));
  s.w.mcAnaBar.setGid(9); await s.wait(); h = s.body.innerHTML; assert.ok(h.includes("まだ会社を配っていません") && h.includes('data-mpush="9"') && h.includes("未配布"));
  assert.equal(only(s.urls, "/api/mccall/measana").length, 3); assert.ok(!only(s.urls, "/api/mccall/measana").some((u) => u.includes("group=")));
});
await t("F. 今日に入れる・止めるは「全体像」と「施策」だけ", () => {
  const at = fs.readdirSync(path.join(ROOT, "public")).filter((f) => /^mc.*\.js$/.test(f) && /mcFlow\.push\(|flow\/push\/stop/.test(read(`public/${f}`).replace(/^\s*\/\/.*$/gm, "")));
  assert.deepEqual(at.sort(), ["mcbales.js", "mcmeasana.js"]);
  assert.ok(!/data-bpush|data-bstop/.test(read("public/mcanabar.js")));
});
await t("F. 共通の欄と3つの画面：押せる部品に動きが付いている", () => {
  for (const [f, ex] of [["mcanabar", []], ["mclistana", []], ["mccallstats", []], ["mcmeasana", ["mname"]]]) { const x = read(`public/${f}.js`);
    const ks = [...new Set([...x.matchAll(/<(?:button|select|input|details)[^>]*?\sdata-([a-z]+[0-9]?)/g)].map((m) => m[1]))].filter((k) => !ex.includes(k)); assert.ok(ks.length, f);
    assert.deepEqual(ks.filter((k) => !x.includes(`[data-${k}`)), [], f); }
});
{ const s = screen(); s.w.mcAnaBar.render(s.bar, { tab: "cana" }); ANS["/api/mccall/ana-groups"].items = Array.from({ length: 200 }, (_, i) => ({ id: i + 10, name: `グループ${i}`, n: i })); await s.w.mcAnaBar.reloadGroups();
  await perf("共通の欄の組み立て（グループ200個）", () => s.w.mcAnaBar.html(), { ms: 20 });
  ANS["/api/mccall/callstats"].members = people(30).map((m) => ({ ...m, weeks: Array.from({ length: 53 }, (_, i) => ({ label: `W${i}`, calls: 9, conn: 1, apo: 0 })) }));
  await perf("「人」の画面の組み立て（30人×53週）", () => s.open("cana"), { ms: 200 }); }
await perf(`目次＋選んだ切り口の組み立て（${keys.length}×12値）`, () => A.navHtml(D, byK) + A.panelHtml(byK.gyokai) + A.quickHtml(byK), { ms: 20 });
await perf(`全部を並べる表示の組み立て（${keys.length}×12値）`, () => A.boardHtml(D), { ms: 50 });
console.log(ng ? `NG ${ng}件` : "全部 OK"); process.exit(ng ? 1 : 0);
