// リードソースと過去失注をメンバー間でそろえて配る部品（server/mcfair.js strideTakeBal）と、確かめの道具の計算（server/mcalloccheck.js）の確かめ
//   （2026-12-14 福井さん 12/9「リードソースと過去失注が均等になるように配る」）
//   node dev/mcfairbal_test.mjs
import assert from "node:assert/strict";
import { fairOrd, strideTake, strideTakeBal, balKey } from "../server/mcfair.js";
import { spreadOf, orderCheck } from "../server/mcalloccheck.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// 朝の配り方をまねる：7人が順に開き、i 人目は（7−i）人おきに取る。取った会社は候補から消える
function deal(cands, take, people = 7) {
  let left = [...cands].sort(fairOrd); const out = [];
  for (let i = 0; i < people; i++) {
    const got = take(left, Infinity, people - i); const ids = new Set(got.map((x) => x.id));
    left = left.filter((x) => !ids.has(x.id)); out.push(got);
  }
  return out;
}
const shareOf = (got, f) => got.filter(f).length / Math.max(1, got.length);

// ① 上位がひとつのソースに固まっているとき（本番に近い：リード元ごとにアポ確率が大きく違う）
{
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const srcs = ["インターン最新版", "フロッグ", "ベールズ", "エキスポ", "メルマガ"];
  const c = rowsOf(3500, (i) => { const s = srcs[i % 5]; const pl = rnd() < 0.2;
    return { id: i, s, pl, p: (s === "フロッグ" ? 0.02 : 0.004) + rnd() * 0.004 + (pl ? 0.001 : 0), cn: rnd() * 0.3, lc: 0 }; });
  const old = deal(c, strideTake), now = deal(c, strideTakeBal);
  const gap = (per, f) => { const r = per.map((g) => shareOf(g, f)); return Math.max(...r) - Math.min(...r); };
  for (const s of srcs) {
    const g0 = gap(old, (x) => x.s === s), g1 = gap(now, (x) => x.s === s);
    assert.ok(g1 <= 0.01, `${s} の割合の差は1ポイント以内（今 ${(g1 * 100).toFixed(1)}）`);
    assert.ok(g1 <= Math.max(g0, 0.01), `${s}：前より広がらない（前 ${(g0 * 100).toFixed(1)}・今 ${(g1 * 100).toFixed(1)}）`);
  }
  const p0 = gap(old, (x) => x.pl), p1 = gap(now, (x) => x.pl);
  assert.ok(p1 <= 0.01, `過去失注の割合の差は1ポイント以内（今 ${(p1 * 100).toFixed(1)}）`);
  const n1 = now.map((g) => g.length); assert.ok(Math.max(...n1) - Math.min(...n1) <= 10, "件数もそろう（組の数＝10 の端数まで）");
  const ap = now.map((g) => g.reduce((t, x) => t + x.p, 0) / g.length); assert.ok(Math.max(...ap) / Math.min(...ap) < 1.05, "見込みアポ率もそろう");
  console.log(`ok ソース・過去失注がそろう（フロッグの割合の差 前 ${(gap(old, (x) => x.s === "フロッグ") * 100).toFixed(1)}→今 ${(gap(now, (x) => x.s === "フロッグ") * 100).toFixed(1)}ポイント・過去失注 前 ${(p0 * 100).toFixed(1)}→今 ${(p1 * 100).toFixed(1)}）`);
}

// ② 決まりの細かいところ：返す順は元の並び・組が k より小さいと先の人だけに行く・used は飛ばす・1人なら全部
{
  const s = [{ id: 1, s: "A", pl: false }, { id: 2, s: "A", pl: false }, { id: 3, s: "B", pl: true }, { id: 4, s: "A", pl: false }, { id: 5, s: "B", pl: true }];
  assert.deepEqual(strideTakeBal(s, Infinity, 2).map((x) => x.id), [1, 3, 4], "A は 1・4、B（過去失注）は 3。元の並びで返す");
  assert.deepEqual(strideTakeBal(s, Infinity, 1).map((x) => x.id), [1, 2, 3, 4, 5], "最後の人は残りを全部");
  assert.deepEqual(strideTakeBal(s, Infinity, 2, new Set([1])).map((x) => x.id), [2, 3], "used は飛ばす");
  assert.equal(strideTakeBal(s, 0, 2).length, 0);
  assert.equal(balKey({ s: "", pl: 1 }), "-|1");
  console.log("ok 細かい決まり");
}

// ③ 確かめの道具の計算
{
  const sp = spreadOf([{ who: "a", n: 100, by: { X: 50, Y: 50 } }, { who: "b", n: 100, by: { X: 20, Y: 80 } }]);
  assert.deepEqual(sp[0], { k: "X", min: 20, max: 50, gap: 30 });
  const o = orderCheck([{ p: 0.01, cn: 0.1 }, { p: 0.0101, cn: 0.2 }, { p: 0.005 }, { p: 0.02, pin: true }, { p: 0.006 }]);
  assert.deepEqual([o.pairs, o.apoUp, o.connUp], [2, 0, 1], "同じ 0.1% きざみで接続率が上がるのは connUp・約束の日の会社は数えない");
  assert.equal(orderCheck([{ p: 0.001 }, { p: 0.01 }]).ok, false);
  console.log("ok 確かめの計算");
}

// ④ 重さ：候補3万件から、30人おきに取る
{
  const big = rowsOf(SCALE.leads, (i) => ({ id: i, s: `src${i % 12}`, pl: i % 5 === 0, p: Math.random() * 0.05, cn: Math.random() * 0.3, lc: i }));
  const sorted = [...big].sort(fairOrd);
  await perf(`1人分（${SCALE.users}人おき・組ごと）を取る（候補 ${SCALE.leads}件）`, () => strideTakeBal(sorted, Infinity, SCALE.users), { ms: 80 });
}

// ⑤ 書き方違いの名前の組・配り直しの下見（2026-12-14）
{
  const { aliasGroups, redealPlan } = await import("../server/mcalloccheck.js");
  assert.deepEqual(aliasGroups(["岩浪大己", "岩浪 大己", "足立", "足立 瞬弥", "趙", "趙彩娟"]), [["岩浪大己", "岩浪 大己"], ["足立", "足立 瞬弥"], ["趙", "趙彩娟"]], "空白違い・名字だけ（1文字も）は組");
  const mk = (who, n, s, pl, fixN) => ({ who, rows: rowsOf(n, (i) => ({ id: `${who}${i}`, s, pl: i < pl, p: 0.01 - i * 1e-6, fix: i < fixN })) });
  const r = redealPlan([mk("A", 1400, "ASUMO", 20, 10), mk("B", 100, "フロッグ", 50, 30), mk("C", 100, "メルマガ", 40, 0)]);
  const nA = r.after.map((x) => x.n); assert.ok(Math.max(...nA) - Math.min(...nA) <= 3, `件数がそろう（組ごとの端数まで）（${nA.join("・")}）`);
  assert.equal(r.after.find((x) => x.who === "B").fixed, 30, "動かさない会社は元の人に残る");
  assert.equal(r.before.reduce((t, x) => t + x.n, 0), r.after.reduce((t, x) => t + x.n, 0), "合計は変わらない");
  const gapPl = (arr) => { const v = arr.map((x) => x.pl / x.n); return Math.max(...v) - Math.min(...v); };
  assert.ok(gapPl(r.after) < gapPl(r.before) / 2, `過去失注の割合の差が縮む（動かさない会社の分は残る。前 ${(gapPl(r.before) * 100).toFixed(1)}→後 ${(gapPl(r.after) * 100).toFixed(1)}）`);
  const giv = new Set(r.moves.map((m) => m.k.split("→")[0])), rec = new Set(r.moves.map((m) => m.k.split("→")[1]));
  assert.ok(![...giv].some((g) => rec.has(g)), "出す人と受け取る人が重ならない（多い人どうしの行き来をしない）");
  assert.equal(r.moved, r.before.reduce((t, x, i) => t + Math.max(0, x.n - r.after[i].n), 0), "動く件数＝多い人が減らした分だけ");
  console.log(`ok 配り直しの下見（動く ${r.moved}件・${r.moves.slice(0, 3).map((x) => `${x.k} ${x.n}`).join("・")}）`);
}
// ⑥ 書き方違いの名前を名簿の名前にそろえる（2026-12-14）
{
  const { canonName } = await import("../server/mcfair.js");
  const R = new Set(["岩浪 大己", "足立 瞬弥", "内藤 賴郁亜", "小賀坂", "趙彩娟", "森康晴", "重永 浩汰"]);
  assert.equal(canonName("岩浪大己", R), "岩浪 大己");
  assert.equal(canonName("足立", R), "足立 瞬弥", "名字だけ");
  assert.equal(canonName("内藤賴郁亜", R), "内藤 賴郁亜");
  assert.equal(canonName("小賀坂和也", R), "小賀坂", "名字＋名前→名簿の名字だけ");
  assert.equal(canonName("趙", R), "趙彩娟", "1文字の名字も、名簿でその頭の人が1人だけなら当てる");
  assert.equal(canonName("福井", R), "福井", "名簿にない人は変えない");
  assert.equal(canonName("足立", new Set(["足立 瞬弥", "足立 花子"])), "足立", "2人に当たれば変えない");
  assert.equal(canonName("", R), "");
  console.log("ok 書き方違いの名前");
}
// ⑦ はがされたコネクト情報の会社の戻し先：名簿の全員から引き、持ち主の名前で戻す（2026-12-14）
{
  const { restorePick } = await import("../server/mcalloccheck.js");
  const R = [{ name: "岩浪 大己", owner: "岩浪 大己" }, { name: "小賀坂和也", owner: "小賀坂" }, { name: "趙彩娟", owner: "趙彩娟" }];
  const r = restorePick([
    { l: "a", k: "1", prev: { n: "岩浪大己", why: "cap" } }, { l: "a", k: "2", prev: { n: "", m: "小賀坂和也", why: "seize" } },
    { l: "a", k: "3", prev: { n: "小賀坂", why: "clear" } }, { l: "a", k: "4", prev: { n: "退職した人" } }, { l: "a", k: "5", prev: {} },
    { l: "a", k: "6", prev: { n: "趙", why: "cap" } }], R);
  assert.deepEqual(r.ok.map((x) => `${x.k}:${x.n}`), ["1:岩浪 大己", "2:小賀坂", "6:趙彩娟"], "書き方違い・1文字の名字も持ち主の名前で戻す");
  assert.equal(Object.values(r.skip).reduce((t, n) => t + n, 0), 3, "clear・名簿にいない・名前なしは戻さない");
  console.log("ok コネクト情報の戻し先");
}
// ⑧ 配り直しの相手は名簿の全員（フルネームで1人1つ・0件の人も）
{
  const { redealPeople } = await import("../server/mcalloccheck.js");
  const R = [{ name: "小賀坂和也", owner: "小賀坂" }, { name: "重永浩汰", owner: "重永 浩汰" }, { name: "趙彩娟", owner: "趙彩娟" }];
  const ps = redealPeople([{ who: "小賀坂", rows: [{ id: "a" }] }, { who: "小賀坂和也", rows: [{ id: "a" }, { id: "b" }] }, { who: "趙", rows: [{ id: "c" }] }, { who: "福井", rows: [{ id: "d" }] }], R);
  assert.deepEqual(ps.map((p) => `${p.who}:${p.rows.length}`).sort(), ["小賀坂和也:2", "趙彩娟:1", "重永浩汰:0"].sort(), "別の書き方はまとめる・同じ会社は1回・名簿にいない人は外す・0件の人も入る");
  console.log("ok 配り直しの相手");
}
console.log("すべて ok");
