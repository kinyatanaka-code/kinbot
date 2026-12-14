// 毎朝その日出勤の人に、アポ確率・接続率がそろうように配る（2026-12-14 福井さん）を確かめる
//   ①出勤の人の選び方（mctodayall.js shiftReceivers） ②交互の取り方（mcfair.js strideTake）で出勤の人の間の平均がそろうか
//     （「行って戻る」順も試したが、アポ確率が同じ値の固まりの境目でずれて、交互より差が大きかったので使わない）
//   ③全員そろえるで、出勤でない人には k を数えず・結果に配ったかどうかと一言が出るか ④現場の量（リード3万件・30人）での重さ
// 実行：node dev/mcshiftdeal_test.mjs
import assert from "node:assert/strict";
import { shiftReceivers, registerMcTodayAll } from "../server/mctodayall.js";
import { strideTake, fairOrd } from "../server/mcfair.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

let n = 0; const ok = (name) => { n++; console.log("OK", name); };

// ① 出勤の人
const P = ["a", "b", "c", "d"].map((x) => ({ email: `${x}@x.jp` }));
{
  const of = new Map([["a@x.jp", { type: "A", hours: 5 }], ["b@x.jp", { type: "off", hours: 0 }], ["c@x.jp", { type: "B", hours: 3 }]]);
  const r = shiftReceivers(P, { err: "", of, absent: new Set(["c@x.jp"]) });
  assert.deepEqual([...r.set], ["a@x.jp"]);   // b は休み・c はインサイド画面で休み・d はシフトの行が無い
  ok("シフトに入っていて休みでない人だけ");
  assert.equal(shiftReceivers(P, { err: "読めません" }).set, null);
  assert.equal(shiftReceivers(P, null).set, null);
  ok("シフト表を読めないときは絞らない");
  assert.equal(shiftReceivers(P, { err: "", of: new Map(), absent: new Set() }).set, null);
  ok("今日の行が1人も無いときは絞らない");
  const allOff = shiftReceivers(P, { err: "", of: new Map(P.map((p) => [p.email, { type: "off" }])), absent: new Set() });
  assert.equal(allOff.set.size, 0);
  ok("全員休みなら、だれにも配らない");
}

// ② 交互：1人ずつ順に取っても（i 人目は k＝人数−i）、全部をちょうど1回ずつ配り、件数・見込みアポ・接続率がそろう
function deal(people, rows) {
  let rest = [...rows].sort(fairOrd); const per = [];
  for (let i = 0; i < people; i++) { const g = strideTake(rest, Infinity, people - i); per.push(g); const s = new Set(g); rest = rest.filter((x) => !s.has(x)); }
  return per;
}
const avg = (a, f) => a.reduce((t, x) => t + f(x), 0) / a.length;
{
  // アポ確率は会社の種類（リード元・過去失注・ホット）ごとの決まった値なので同じ値が多い（ここでは 0.1〜0.6% の6段）。接続率 5〜40% はばらつく（決まった乱数）
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rows = rowsOf(3000, (i) => ({ id: i, p: (1 + Math.floor(rnd() * 6)) / 1000, cn: 0.05 + rnd() * 0.35, due: false, lc: 0 }));
  for (const k of [3, 7]) {
    const per = deal(k, rows);
    assert.equal(per.flat().length, rows.length); assert.equal(new Set(per.flat()).size, rows.length);
    const spread = (f) => { const v = per.map((a) => avg(a, f)); return Math.max(...v) / Math.min(...v); };
    console.log(`  ${k}人：最大/最小 見込みアポ ${spread((x) => x.p).toFixed(4)}・接続率 ${spread((x) => x.cn).toFixed(4)}・件数 ${per.map((a) => a.length).join(",")}`);
    assert.ok(spread((x) => x.p) < 1.01 && spread((x) => x.cn) < 1.02, "人の間の差は見込みアポ1%・接続率2%未満");
    assert.ok(Math.max(...per.map((a) => a.length)) - Math.min(...per.map((a) => a.length)) <= 1, "件数の差は1件まで");
  }
  ok("交互に配ると、件数・見込みアポ・接続率が人の間でそろう");
}

// ③ 全員そろえる：出勤でない人は k に数えず、結果に gets と一言が出る
{
  const routes = {}, calls = [];
  const app = { get: (p, h) => (routes["GET " + p] = h), post: (p, h) => (routes["POST " + p] = h) };
  const people = ["a", "b", "c", "d", "e"].map((x) => ({ name: x, email: `${x}@x.jp` }));
  registerMcTodayAll(app, {
    adminOnly: (fn) => fn, me: () => "t", getSettings: async () => ({}), saveSettings: async () => {},
    mcBalesToday: async (lk, o) => { calls.push({ who: o.val, k: o.fairK }); return { keys: ["1"], exp: 0.002, conn: 0.2 }; },
    balesMain: async () => ({ listKey: "L", col: "C" }), todayList: async () => 1,
    todayOwnerOf: async (em) => em.split("@")[0], syncToday: async () => {}, todayDay: () => "2026-12-15",
    roster: async () => people, flight: new Map(), syncMemo: new Map(), offDay: async () => () => false,
    fairOnly: async () => new Set(["a@x.jp", "c@x.jp", "e@x.jp"]), fairNote: () => "今日シフトに入っている 3人に配りました",
  });
  const res = { json: () => {}, status: () => res };
  await routes["POST /api/mccall/today/all"]({ body: { confirm: true } }, res);
  let last = null;
  for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 10)); await routes["GET /api/mccall/today/all"]({}, { json: (j) => (last = j) }); if (last && last.last) break; }
  const L = last.last;
  assert.equal(L.note, "今日シフトに入っている 3人に配りました");
  assert.deepEqual(L.people.filter((p) => p.gets).map((p) => p.name).sort(), ["a", "c", "e"]);
  assert.deepEqual(calls.filter((c) => ["a", "c", "e"].includes(c.who)).map((c) => c.k).sort(), [1, 2, 3]);
  assert.equal(L.people[0].conn, 0.2);
  ok("出勤の人だけ k を数え、結果に配ったかどうか・接続率・一言が出る");
}

// ④ 重さ：未割り振り3万件から30人おきに1人ぶん取る＋出勤の人を選ぶ（30人）
{
  const rows = rowsOf(SCALE.leads, (i) => ({ id: i, p: (i % 600) / 1e5, cn: (i % 40) / 100, due: false, lc: 0 })).sort(fairOrd);
  await perf(`1人ぶん取る（${SCALE.leads}件・${SCALE.users}人おき）`, () => strideTake(rows, Infinity, SCALE.users), { ms: 50 });
  const ppl = rowsOf(SCALE.users, (i) => ({ email: `p${i}@x.jp` }));
  const sh = { err: "", of: new Map(ppl.map((p, i) => [p.email, i % 3 ? { type: "A" } : { type: "off" }])), absent: new Set() };
  await perf(`出勤の人を選ぶ（${SCALE.users}人）`, () => shiftReceivers(ppl, sh), { ms: 50 });
  ok("重さ");
}
console.log(`OK mcshiftdeal_test（${n}件）`);
setTimeout(() => process.exit(0), 10).unref?.();
