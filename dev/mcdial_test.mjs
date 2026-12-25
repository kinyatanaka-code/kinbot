// 発信が Zoom に届いたかの見張り（public/mcdial.js）の試験（2026-12-24 福井さん「たまに Zoom とつながらなくなる」）
//   Zoom は開かない・電話はかからない（画面の部品だけを、にせの window で動かす）。  node dev/mcdial_test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

let pass = 0; const ok = (n) => { pass++; console.log(`  ok  ${n}`); };
function make({ focus = true, hist } = {}) {
  const store = new Map(); if (hist) store.set("mcc_zoomfg", JSON.stringify(hist));
  const on = new Map(); let timers = [];
  const add = (k, f) => { if (!on.has(k)) on.set(k, new Set()); on.get(k).add(f); };
  const del = (k, f) => on.get(k) && on.get(k).delete(f);
  const win = { addEventListener: add, removeEventListener: del };
  const document = { hidden: false, hasFocus: () => focus, addEventListener: add, removeEventListener: del };
  vm.runInNewContext(readFileSync(new URL("../public/mcdial.js", import.meta.url), "utf8"), { window: win, document,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    setTimeout: (f) => { timers.push(f); return f; }, clearTimeout: (f) => { timers = timers.filter((x) => x !== f); } });
  return { d: win.mcDial, blur: () => [...(on.get("blur") || [])].forEach((f) => f()), wait: () => { const t = timers; timers = []; t.forEach((f) => f()); },
    timers: () => timers.length, hist: () => JSON.parse(store.get("mcc_zoomfg") || "[]"), left: () => [...on.values()].reduce((n, s) => n + s.size, 0) };
}

// ---- 番号 ----
const { d } = make();
for (const [v, want] of [["052-804-0480→3", "0528040480"], ["044-276-7600→4", "0442767600"], ["03-1234-5678 内線12", "0312345678"], ["03-1234-5678 / 03-8765-4321", "0312345678"],
  ["03-1234-5678", "0312345678"], ["(03)1234-5678", "0312345678"], ["０８０－１２３４－５６７８", "08012345678"], ["+81-3-1234-5678", "+81312345678"], ["03/1234/5678", "0312345678"], ["", ""], [null, ""]])
  assert.equal(d.dialNumber(v), want, String(v));
ok("書き足しのある番号は手前だけを使い、ふつうの番号は今までと同じ");

// ---- 見張り ----
const good = Array(10).fill(1);
{ const x = make({ hist: good }); let n = 0; x.d.watch(() => n++); x.blur(); x.wait(); assert.equal(n, 0); assert.equal(x.hist().length, 11); assert.equal(x.left(), 0); ok("Zoom が前に出たら知らせない"); }
{ const x = make({ hist: good }); let n = 0; x.d.watch(() => n++); x.wait(); assert.equal(n, 1); assert.equal(x.left(), 0); ok("前に出なければ1回だけ知らせる"); }
{ const x = make(); let n = 0; for (let i = 0; i < 30; i++) { x.d.watch(() => n++); x.wait(); } assert.equal(n, 0); assert.equal(x.hist().length, 20); ok("Zoom が前に出てこないパソコンでは知らせない（控えは20回まで）"); }
{ const x = make({ hist: good, focus: false }); let n = 0; x.d.watch(() => n++); x.wait(); assert.equal(n, 0); assert.equal(x.hist().length, 10); ok("はじめから別の窓を見ているときは判定しない"); }
{ const x = make({ hist: good }); let a = 0, b = 0; x.d.watch(() => a++); x.d.watch(() => b++); assert.equal(x.timers(), 1); x.wait(); assert.deepEqual([a, b], [0, 1]); ok("続けて発信したら、前の見張りは捨てる"); }
console.log(`\n${pass} 件すべて通りました`);
