// 補充を人の間で公平にする部品（server/mcfair.js）の確かめ（2026-12-10 福井さん「リストの均等化と接続率・アポ率の最大化」）
//   node dev/mcfair_test.mjs
import assert from "node:assert/strict";
import { fairOrd, fairK, strideTake, fairKOf } from "../server/mcfair.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// ① 並び：約束の日 → アポ確率（0.1% きざみ）→ 接続率 → アポ確率 → 最後にかけたのが古い順
{
  const a = { id: "a", p: 0.0121, cn: 0.10, lc: 0 }, b = { id: "b", p: 0.0124, cn: 0.30, lc: 0 }, c = { id: "c", p: 0.0300, cn: 0.05, lc: 0 }, d = { id: "d", p: 0.001, cn: 0.01, lc: 0, due: true };
  assert.deepEqual([a, b, c, d].sort(fairOrd).map((x) => x.id), ["d", "c", "b", "a"], "約束の日が先・アポ確率が高い順・同じ 0.1% きざみの中は接続率の高い順");
  const e = { id: "e", p: 0.02, cn: null, lc: 100 }, f = { id: "f", p: 0.02, cn: null, lc: 50 };
  assert.deepEqual([e, f].sort(fairOrd).map((x) => x.id), ["f", "e"], "同じなら最後にかけたのが古い順");
  console.log("ok 並び");
}

// ② k おきに取る・足りなければ上から足す・used は飛ばす
{
  const s = rowsOf(10, (i) => ({ id: i }));
  assert.deepEqual(strideTake(s, 3, 3).map((x) => x.id), [0, 3, 6]);
  assert.deepEqual(strideTake(s, 5, 3).map((x) => x.id), [0, 3, 6, 9], "候補が足りないときは取り分だけ（上から足さない）");
  assert.deepEqual(strideTake(s, 3, 1).map((x) => x.id), [0, 1, 2], "1人なら上から");
  assert.deepEqual(strideTake(s, 20, 1).length, 10, "最後の人（1人）は残りを全部取れる");
  assert.deepEqual(strideTake(s, 3, 2, new Set([0])).map((x) => x.id), [1, 3, 5], "used は飛ばす");
  assert.equal(strideTake(s, 20, 4).length, 3, "4人おきなら候補10件のうち3件（0・4・8）");
  assert.equal(strideTake(s, 0, 4).length, 0);
  assert.equal(fairK(0), 1); assert.equal(fairK(500), 50); assert.equal(fairK("3"), 3);
  assert.deepEqual(strideTake(s, Infinity, 3).map((x) => x.id), [0, 3, 6, 9], "件数の目標なし（Infinity）＝自分の取り分を全部（2026-12-10 上限の撤廃）");
  assert.equal(strideTake(s, Infinity, 1).length, 10, "最後の人は残りを全部");
  console.log("ok k おきに取る");
}

// ③ 何人おきか：朝は自分＋まだ作っていない人、日中の作り直し・足しはふだん動いている人＋自分
{
  const rows = [{ m: "A", today: true }, { m: "B", today: false }, { m: "C", today: false }, { m: "D", today: true }];
  assert.equal(fairKOf(rows, "B"), 2, "朝：B と C（A・D はもう取り終えた）");
  assert.equal(fairKOf(rows, "E"), 3, "記録に無い人も自分は数える");
  assert.equal(fairKOf(rows, "A", { topup: true }), 4, "日中の作り直し：ふだん動いている A・B・C・D（今日作った人だけで数えると、朝すぐ作り直した人が残りを全部取る）");
  assert.equal(fairKOf(rows, "E", { topup: true }), 5, "日中：ふだん動いている4人と自分");
  assert.equal(fairKOf([{ m: "A", today: true }], "A", { topup: true }), 1, "自分しか動いていなければ全部");
  assert.equal(fairKOf([], "A"), 1);
  console.log("ok 何人おきか");
}

// ④ 均等になるか：5人が順に開いて50件ずつ補充する。前の作り方（上から取る）と、k おきとで、人ごとの見込みアポ（アポ確率の合計）を比べる
const simulate = (people, need, poolN, stride) => {
  let pool = rowsOf(poolN, (i) => ({ id: i, p: 0.05 * Math.exp(-i / 400), cn: 0.2, lc: 0 })).sort(fairOrd);
  const done = new Set(), out = {};
  for (const m of people) {
    const k = stride ? fairKOf(people.map((x) => ({ m: x, today: done.has(x) })), m) : 1;
    const got = strideTake(pool, need, k);
    const g = new Set(got.map((x) => x.id)); pool = pool.filter((x) => !g.has(x.id));
    out[m] = got.reduce((t, x) => t + x.p, 0); done.add(m);
  }
  return out;
};
{
  const ppl = ["A", "B", "C", "D", "E"];
  const old = simulate(ppl, 50, 2000, false), now = simulate(ppl, 50, 2000, true);
  const gap = (o) => { const v = Object.values(o); return Math.max(...v) / Math.min(...v); };
  const sum = (o) => Object.values(o).reduce((t, x) => t + x, 0);
  console.log(`  前：人ごとの見込みアポ ${ppl.map((m) => old[m].toFixed(2)).join("・")}（いちばん多い人は少ない人の ${gap(old).toFixed(2)} 倍）`);
  console.log(`  今：人ごとの見込みアポ ${ppl.map((m) => now[m].toFixed(2)).join("・")}（${gap(now).toFixed(2)} 倍）`);
  assert.ok(gap(old) > 1.5, "前は先に開いた人に偏っていた");
  assert.ok(gap(now) < 1.05, "k おきなら、開いた順に関係なくそろう");
  assert.ok(Math.abs(sum(old) - sum(now)) < 1e-9, "チーム全体の見込みアポは変わらない（上位250件を5人で分けるだけ）");
  console.log("ok 均等になる（チーム全体のアポ確率は落とさない）");
  // 会社が足りないとき：3人が300件ずつ欲しいのに600件しかない → 前は1人目が上位300件を全部取り、3人目は0件。今は200件ずつ・質もそろう
  const cnt = (stride) => { let pool = rowsOf(600, (i) => ({ id: i, p: 0.05 - i * 0.00005, cn: 0.2, lc: 0 })).sort(fairOrd); const done = new Set(), o = {};
    for (const m of ["A", "B", "C"]) { const k = stride ? fairKOf(["A", "B", "C"].map((x) => ({ m: x, today: done.has(x) })), m) : 1;
      const got = strideTake(pool, 300, k), g = new Set(got.map((x) => x.id)); pool = pool.filter((x) => !g.has(x.id)); o[m] = { n: got.length, p: got.reduce((t, x) => t + x.p, 0) }; done.add(m); }
    return o; };
  const o0 = cnt(false), o1 = cnt(true);
  console.log(`  足りないとき 前：${["A", "B", "C"].map((m) => `${o0[m].n}件`).join("・")}／今：${["A", "B", "C"].map((m) => `${o1[m].n}件（見込み ${o1[m].p.toFixed(2)}）`).join("・")}`);
  assert.deepEqual([o0.A.n, o0.B.n, o0.C.n], [300, 300, 0], "前は3人目に1件も回らなかった");
  assert.deepEqual([o1.A.n, o1.B.n, o1.C.n], [200, 200, 200], "今は同じ件数ずつ");
  assert.ok(o1.A.p / o1.C.p < 1.01, "質もそろう");
  console.log("ok 会社が足りないときも同じ件数・同じ質で分ける");
}

// ⑤ 重さ：リード3万件の候補を並べて、30人が順に300件ずつ取る
{
  const big = rowsOf(SCALE.leads, (i) => ({ id: i, p: Math.random() * 0.05, cn: Math.random() * 0.3, lc: i, due: i % 97 === 0 }));
  await perf(`候補 ${SCALE.leads}件を並べる`, () => [...big].sort(fairOrd), { ms: 150 });
  const sorted = [...big].sort(fairOrd);
  await perf(`1人分（${SCALE.users}人おきに300件）を取る`, () => strideTake(sorted, 300, SCALE.users), { ms: 50 });
}
console.log("すべて ok");
