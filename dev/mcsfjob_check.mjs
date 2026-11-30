// SF 立ち上げの試しを裏で回す仕組み（server/mcsfjob.js・2026-12-01）の確かめ。使い方：node dev/mcsfjob_check.mjs
//   見ること：SF を少しずつ全部読む／同時に1つだけ／止められる／メモリ・時間の上限で止まる／作っている間もほかの返事が出る／索引の中身が変わらない
import assert from "node:assert/strict";
import { readByIdPages, makePlanJob, makeCtl, JobStopped } from "../server/mcsfjob.js";
import { buildIndex, buildIndexAsync } from "../server/mcmql.js";
import { approachKeys } from "../server/db.js";

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 偽の SF：Id の順に並んだ recs から「Id > '…' ORDER BY Id LIMIT n」で返す
const fakeSf = (recs) => { const calls = []; const q = async (soql) => { calls.push(soql); const m = /Id > '(\w+)'/.exec(soql); const lim = +/LIMIT (\d+)/.exec(soql)[1]; return { records: recs.filter((r) => !m || r.Id > m[1]).slice(0, lim) }; }; q.calls = calls; return q; };
const ids = (k) => Array.from({ length: k }, (_, i) => ({ Id: `00Q${String(i).padStart(12, "0")}`, Company: `会社${i}` }));

await t("SF を Id の順に 2000 件ずつ、取りこぼし・重なりなく全部読む（WHERE の有る無しで AND／WHERE を付け分ける）", async () => {
  const q = fakeSf(ids(4500));
  const out = await readByIdPages(q, "SELECT Id FROM Lead WHERE X = 1", { hasWhere: true, map: (r) => r.Id });
  assert.equal(out.length, 4500); assert.equal(new Set(out).size, 4500); assert.equal(q.calls.length, 3);
  assert.match(q.calls[1], /WHERE X = 1 AND Id > '00Q000000001999' ORDER BY Id LIMIT 2000$/);
  const q2 = fakeSf(ids(2000)); await readByIdPages(q2, "SELECT Id FROM Account", { map: (r) => r });
  assert.equal(q2.calls.length, 2); assert.match(q2.calls[1], /FROM Account WHERE Id > '/);
  const q3 = fakeSf(ids(9000)); assert.equal((await readByIdPages(q3, "SELECT Id FROM Account", { max: 4000 })).length, 4000);
});
await t("同時に1つだけ作る（2回目は同じものを待つ）。できたら前回の結果として持つ", async () => {
  let built = 0;
  const job = makePlanJob(async ({ ctl }) => { built++; for (let i = 0; i < 3; i++) { await ctl.pause(); await sleep(10); } return { n: 1 }; }, { heap: () => 0.1 });
  const p1 = job.start({}, "a"); const p2 = job.start({}, "b");
  assert.equal(p1, p2); assert.equal(job.state().running, true); assert.equal(job.state().by, "a");
  assert.deepEqual(await p1, { n: 1 }); assert.equal(built, 1); assert.equal(job.running(), false);
  assert.deepEqual(job.last().plan, { n: 1 }); assert.equal(job.state().phase, "できました");
});
await t("止められる。作りかけは捨て、前にできた試しはそのまま", async () => {
  let k = 0;
  const job = makePlanJob(async ({ ctl }) => { k++; if (k === 1) return { first: true }; for (let i = 0; ; i++) { await ctl.tick(i, 1); await sleep(2); } }, { heap: () => 0.1 });
  await job.start();
  const p = job.start(); await sleep(20); assert.equal(job.stop(), true);
  await assert.rejects(p, (e) => e instanceof JobStopped);
  const s = job.state(); assert.equal(s.running, false); assert.equal(s.stopped, true); assert.match(s.error, /止めました/);
  assert.deepEqual(job.last().plan, { first: true }); assert.equal(job.stop(), false);
});
await t("メモリに余裕がないときは始めない／作っている途中で上限を超えたら止める", async () => {
  const j1 = makePlanJob(async () => ({}), { heap: () => 0.7, startHeapMax: 0.6 });
  assert.throws(() => j1.start(), /メモリに余裕がない/); assert.equal(j1.running(), false);
  let h = 0.3; const j2 = makePlanJob(async ({ ctl }) => { for (let i = 0; ; i++) { if (i === 5) h = 0.95; await ctl.tick(i, 1); } }, { heap: () => h, heapMax: 0.8 });
  await assert.rejects(j2.start(), /メモリが足りなくなりそう/); assert.equal(j2.state().stopped, true);
});
await t("時間の上限を過ぎたら止める", async () => {
  const job = makePlanJob(async ({ ctl }) => { for (let i = 0; ; i++) { await ctl.tick(i, 1); await sleep(5); } }, { heap: () => 0.1, maxMs: 40 });
  await assert.rejects(job.start(), /時間の上限/);
});
await t("作っている間も、ほかの返事（タイマー）が先に動く＝サーバー全体を止めない", async () => {
  const st = {}; const ctl = makeCtl(st, { heap: () => 0.1 });
  let fired = 0; const timer = setInterval(() => fired++, 1);
  const t0 = Date.now(); let x = 0;
  for (let i = 0; i < 400000; i++) { await ctl.tick(i, 2000); x += Math.sqrt(i); }   // 手元の計算だけの長い繰り返し
  clearInterval(timer);
  assert.ok(fired > 0, `繰り返しの間にタイマーが1回も動きませんでした（${Date.now() - t0}ms）`); assert.ok(x > 0);
});
await t("索引は少しずつ作っても、前と同じ中身", async () => {
  const recs = Array.from({ length: 12000 }, (_, i) => ({ type: i % 3 ? "lead" : "acct", id: `x${i}`, company: `株式会社テスト${i % 4000}`, phones: [`03-0${String(i % 5000).padStart(3, "0")}-${String(i).padStart(4, "0").slice(-4)}`], conv: i % 7 === 0, convAcct: i % 7 === 0 ? `001${i % 50}` : "", mod: String(i) }));
  const a = buildIndex(recs, approachKeys); let paused = 0;
  const b = await buildIndexAsync(recs, approachKeys, async () => { paused++; }, 1000);
  assert.equal(paused, 12); assert.equal(a.n, b.n); assert.deepEqual([...a.by.keys()], [...b.by.keys()]);
  for (const [k, v] of a.by) assert.deepEqual(v.map((r) => r.id), b.by.get(k).map((r) => r.id));
  assert.deepEqual([...a.convByAcct].map(([k, v]) => [k, v.id]), [...b.convByAcct].map(([k, v]) => [k, v.id]));
});
console.log(`\nすべて通りました（${n} 件）`);
process.exit(0);
