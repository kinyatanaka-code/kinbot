// 「配る人」を絞ったとき（mcFairOnly。2026-12-14）、全員そろえるの「何人おき」が配る人だけで数えられるかを確かめる
// 実行：node dev/mcfair3_test.mjs
import assert from "node:assert/strict";
import { registerMcTodayAll } from "../server/mctodayall.js";

async function run(onlyEmails) {
  const routes = {}, calls = [];
  const app = { get: (p, h) => (routes["GET " + p] = h), post: (p, h) => (routes["POST " + p] = h) };
  const people = ["a", "b", "c", "d", "e", "f", "g"].map((x) => ({ name: x, email: `${x}@x.jp` }));
  registerMcTodayAll(app, {
    adminOnly: (fn) => fn, me: () => "t", getSettings: async () => ({}), saveSettings: async () => {},
    mcBalesToday: async (lk, o) => { calls.push({ who: o.val, k: o.fairK }); return { keys: [] }; },
    balesMain: async () => ({ listKey: "L", col: "C" }), todayList: async () => 1,
    todayOwnerOf: async (em) => em.split("@")[0], syncToday: async () => {}, todayDay: () => "2026-12-14",
    roster: async () => people, flight: new Map(), syncMemo: new Map(), offDay: async () => () => false,
    fairOnly: onlyEmails ? async () => new Set(onlyEmails) : undefined,
  });
  const res = { json: () => {}, status: () => res };
  await routes["POST /api/mccall/today/all"]({ body: { confirm: true } }, res);
  for (let i = 0; i < 50 && calls.length < people.length; i++) await new Promise((r) => setTimeout(r, 10));
  return calls;
}

// 絞らないとき：前と同じ 7,6,5…1
const all = await run(null);
assert.deepEqual(all.map((c) => c.k), [7, 6, 5, 4, 3, 2, 1]);
// 3人だけ：配る人の k は 3・2・1 を1回ずつ（順番は日ごとに替わる）、配らない人の k は残りの配る人数
const three = await run(["b@x.jp", "d@x.jp", "f@x.jp"]);
const got = three.filter((c) => ["b", "d", "f"].includes(c.who)).map((c) => c.k);
assert.deepEqual([...got].sort(), [1, 2, 3]);
assert.equal(three.length, 7);
console.log("OK mcfair3_test（2件）");
setTimeout(() => process.exit(0), 10).unref?.();
