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
console.log("すべて ok");
