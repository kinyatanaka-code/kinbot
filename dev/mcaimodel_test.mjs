// MOCHICA の Gemini のモデル（server/mcaimodel.js）の試験（2026-12-22 福井さん「最新の最安モデルに」）。本物の Gemini は呼ばない
//   node dev/mcaimodel_test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { perf } from "./mcperf.mjs";
const sent = []; globalThis.fetch = async (u) => { sent.push(String(u)); return new Response(JSON.stringify({ usageMetadata: {} }), { status: 200 }); };
for (const k of ["SHOBO_GEMINI_MODEL", "GEMINI_API_KEY_BACKUP"]) delete process.env[k];
process.env.MOCHCA_GEMINI_API_KEY = "mc-dummy"; process.env.GEMINI_API_KEY = "doc-dummy";
const gf = await import("../server/gemini_failover.js"); const { applyMcModel, MC_MODEL } = await import("../server/mcaimodel.js");
const { geminiPrice } = await import("../server/doccap.js");
const U = (m) => `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=doc-dummy`, post = { method: "POST", body: "{}" };
const model = () => sent.at(-1).match(/models\/([^:]+):/)[1];

await gf.runAsShobo(() => fetch(U("gemini-2.5-flash"), post)); assert.equal(model(), "gemini-3.5-flash-lite"); assert.ok(sent.at(-1).includes("mc-dummy"));
assert.equal(gf.shoboGeminiStatus().model, MC_MODEL); console.log("ok MOCHICA は gemini-3.5-flash-lite で送る（鍵も MOCHICA のもの）");
await gf.runAsShobo(() => fetch(U("gemini-3.8-flash-tts"), post)); assert.equal(model(), "gemini-3.8-flash-tts"); console.log("ok 読み上げは専用のモデルのまま");
await (async function analyzeMeeting() { await fetch(U("gemini-2.5-flash"), post); })(); assert.ok(sent.at(-1).includes("doc-dummy")); assert.equal(model(), "gemini-2.5-flash"); console.log("ok DOC のモデルは変わらない");
assert.equal(applyMcModel({ SHOBO_GEMINI_MODEL: "gemini-3.6-flash" }), "gemini-3.6-flash"); assert.equal(applyMcModel({ SHOBO_GEMINI_MODEL: "gemini-3.5-flash" }), MC_MODEL); assert.equal(applyMcModel({}), MC_MODEL); console.log("ok Railway で入れた値が先。受け付けを終えた前の既定は替える");
const a = geminiPrice(MC_MODEL, "2026-12-22"), b = geminiPrice("gemini-3.6-flash", "2026-12-22"); assert.ok(a.every((x, i) => x < b[i])); console.log("ok 値段表でも前より安い", a, b);
assert.ok(/import "\.\/mcaimodel\.js"/.test(fs.readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8"))); console.log("ok サーバーの起動で読まれる");
await perf("モデルを決める 1万回", async () => { for (let i = 0; i < 10000; i++) applyMcModel({}); });
