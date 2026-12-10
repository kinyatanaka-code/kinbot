// 期限つきの控え（server/mcttl.js）と、二重に走らせない印（server/mclock.js）の試験。DB・通信なし。node dev/mcttl_lock_test.mjs
// 2026-12-10 データ構造の整理 第2弾：各ファイルの手書き（{ at, v }・_busy・_running）を部品に替えた。
// 下の legacy* は替える前の手書きを写した見本。同じ時刻・同じ順で動かして、同じ答えになるかを比べる。
import assert from "node:assert/strict";
import { ttlBox, ttlMap } from "../server/mcttl.js";
import { busyFlag, sharedRun } from "../server/mclock.js";

let n = 0, ng = 0;
const t = async (name, fn) => { n++; try { await fn(); } catch (e) { ng++; console.log("NG", name, "\n   ", String(e.message).split("\n")[0]); } };

// ---- 替える前の手書き（見本） ----
function legacyBox(ttl) { let _memo = { at: 0, v: null };
  return { get: (now) => (_memo.v && now - _memo.at < ttl ? _memo.v : null), set: (v, now) => { _memo = { at: now, v }; return v; }, invalidate: () => { _memo.at = 0; } }; }
function legacyMap(ttl) { const _memo = new Map();
  return { get: (k, now) => { const m = _memo.get(k); return m && now - m.at < ttl ? m.v : undefined; }, set: (k, v, now) => { _memo.set(k, { at: now, v }); return v; }, clear: () => _memo.clear() }; }

await t("1つの控え：入れる・期限・捨てる・空の値が見本と同じ", () => {
  const TTL = 3 * 60e3, a = ttlBox(TTL), b = legacyBox(TTL);
  const steps = [["get", 0], ["set", { x: 1 }, 1000], ["get", 1000 + TTL - 1], ["get", 1000 + TTL], ["set", { x: 2 }, 5e5], ["invalidate"], ["get", 5e5 + 1],
    ["set", { x: 3 }, 6e5], ["get", 6e5 + 10], ["set", null, 7e5], ["get", 7e5 + 1], ["set", 0, 8e5], ["get", 8e5 + 1], ["set", "", 9e5], ["get", 9e5]];
  for (const [op, x, y] of steps) {
    const r1 = op === "set" ? a.set(x, y) : op === "get" ? a.get(x) : a.invalidate();
    const r2 = op === "set" ? b.set(x, y) : op === "get" ? b.get(x) : b.invalidate();
    assert.deepEqual(r1, r2, `${op} ${JSON.stringify(x)} ${y ?? ""}`);
  }
});
await t("キーつきの控え：期限・空の値・消すが見本と同じ", () => {
  const TTL = 10 * 60e3, a = ttlMap(TTL), b = legacyMap(TTL);
  for (const [k, v, at, q] of [["a", 1, 0, 1], ["b", null, 0, TTL - 1], ["a", 2, 100, TTL + 99], ["c", 0, 50, TTL + 50]]) {
    assert.equal(a.set(k, v, at), b.set(k, v, at)); assert.deepEqual(a.get(k, q), b.get(k, q), `${k}@${q}`);
  }
  for (const k of ["a", "b", "c", "x"]) assert.deepEqual(a.get(k, TTL - 1), b.get(k, TTL - 1), k);
  a.clear(); b.clear(); assert.equal(a.get("a", 101), b.get("a", 101));
});
await t("キーつきの控え：max を超えたら古く入れた順に捨てる", () => {
  const m = ttlMap(60e3, { max: 2 }); m.set("a", 1, 0); m.set("b", 2, 0); m.set("c", 3, 0);
  assert.equal(m.size, 2); assert.equal(m.get("a", 1), undefined); assert.equal(m.get("c", 1), 3);
});
await t("走っている印：立っていたら入れない・下ろしたら入れる", () => {
  const f = busyFlag(); assert.equal(f.busy, false); assert.equal(f.enter(), true); assert.equal(f.busy, true);
  assert.equal(f.enter(), false); f.leave(); assert.equal(f.busy, false); assert.equal(f.enter(), true);
});
await t("走っている印：途中で失敗しても finally で下ろせる", async () => {
  const f = busyFlag(); const job = async () => { if (!f.enter()) return "skip"; try { throw new Error("x"); } finally { f.leave(); } };
  await assert.rejects(job()); assert.equal(f.busy, false);
});
await t("同じ答えを待つ：走っている間の2回目は同じ Promise・終われば次が走る", async () => {
  const s = sharedRun(); let calls = 0; let open; const gate = new Promise((r) => (open = r));
  const p1 = s.run(async () => { calls++; await gate; return "A"; }); const p2 = s.run(async () => { calls++; return "B"; });
  assert.equal(p1, p2); assert.equal(s.running, true); open(); assert.equal(await p2, "A"); assert.equal(calls, 1);
  await Promise.resolve(); assert.equal(s.running, false);
  assert.equal(await s.run(() => "C"), "C"); assert.equal(calls, 1);
});
await t("同じ答えを待つ：失敗しても印は下りる（見本と同じく例外はそのまま返る）", async () => {
  const s = sharedRun(); await assert.rejects(s.run(async () => { throw new Error("boom"); })); assert.equal(s.running, false);
});
await t("同じ答えを待つ：fn はその場で始まる（見本の async の即時呼び出しと同じ）", async () => {
  const s = sharedRun(); let started = false; const p = s.run(async () => { started = true; }); assert.equal(started, true); await p;
});
console.log(`mcttl_lock_test: ${n - ng}/${n} 合格`);
process.exit(ng ? 1 : 0);
