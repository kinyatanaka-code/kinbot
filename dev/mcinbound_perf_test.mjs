// 架電画面の「着信は来た？」の確かめが、着信の無い人には DB を読まないか（2026-12-01 福井さん「実運用で重すぎる」）
//   30人が8秒ごとに聞いても、DB に行くのは着信があった人だけにする
//   node dev/mcinbound_perf_test.mjs
import assert from "node:assert/strict";
import { inboundMaybe } from "../server/mcplay.js";
import { scanTimers } from "./mcperf.mjs";

const later = Date.now() + 10 * 60e3;   // 立ち上げ直後の3分（控えが空なので DB を読む）を過ぎたころ
assert.equal(inboundMaybe("a@example.com", Date.now()), true, "立ち上げ直後は DB を読む");
assert.equal(inboundMaybe("a@example.com", later), false, "着信の無い人は DB を読まない");
console.log("ok 着信の無い人は DB を読まない");

const t = scanTimers().find((x) => /public\/mccall\.js/.test(x.file) && /pollInbound/.test(x.code));
assert.ok(t && t.ms >= 8000, "着信の確認は8秒以上の間隔");
console.log("ok 着信の確認は", t.ms / 1000, "秒ごと");
