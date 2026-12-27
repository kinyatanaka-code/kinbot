// 新しいモデルに断られても、MOCHICA の AI が止まらないかの確かめ（2026-12-22 福井さん「モデルを最新の最安モデルに」）
//   なぜ：gemini-3.5-flash-lite に替えた直後、録音の読み取りが続けて失敗した。出す前の試験は送り先と値段しか見ていなかった。
//   ここでは本物の Gemini は呼ばず、送る直前の fetch を偽物にして、断られ方ごとに「最後に答えが返るか」を見る。鍵はすべて偽の文字列。
//   node dev/mcmodelfallback_test.mjs
import assert from "node:assert/strict";
import { perf } from "./mcperf.mjs";

const LITE = "gemini-3.5-flash-lite", SAFE = "gemini-3.5-flash";
const sent = []; let rule = () => 0;   // rule が数字を返したら、その番号で断る
const modelOf = (u) => (String(u).match(/\/models\/([^:\/?]+):/) || [])[1] || "";
const answer = JSON.stringify({ ivr: [{ press: "1", for: "採用" }] });
globalThis.fetch = async (input, init) => {
  const u = String(input), b = JSON.parse(init.body); const x = { model: modelOf(u), key: new URL(u).searchParams.get("key"), think: b.generationConfig?.thinkingConfig, max: b.generationConfig?.maxOutputTokens };
  sent.push(x); const ng = rule(x);
  return ng ? new Response(JSON.stringify({ error: { code: ng, message: "偽の断り" } }), { status: ng })
    : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: answer }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, modelVersion: x.model }), { status: 200 });
};
for (const k of ["SHOBO_GEMINI_API_KEY", "MOCHICA_GEMINI_API_KEY", "GEMINI_API_KEY_BACKUP", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "LLM_PROVIDER", "GEMINI_CALL_MODEL"]) delete process.env[k];
process.env.GEMINI_API_KEY = "common-dummy"; process.env.MOCHCA_GEMINI_API_KEY = "mc-dummy"; process.env.SHOBO_GEMINI_MODEL = LITE;
process.env.DATABASE_URL = "postgres://dummy@127.0.0.1:1/dummy";   // analyzer.js が db.js を読むため（つながない）
const gf = await import("../server/gemini_failover.js");
const { analyzeMcCallRecording } = await import("../server/analyzer.js");
const rec = () => gf.runAsShobo(() => analyzeMcCallRecording({ buf: Buffer.from("x"), mimeType: "audio/mpeg" }));
const zero = (x) => x.think && x.think.thinkingBudget === 0;
const call = (body, model = "gemini-2.5-flash") => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=common-dummy`, { method: "POST", body: JSON.stringify(body) });
const warns = []; console.warn = (...a) => warns.push(a.join(" "));

let ng = 0;
const t = async (name, fn) => { sent.length = 0; warns.length = 0; rule = () => 0; try { await fn(); console.log("ok", name); } catch (e) { ng++; console.log("NG", name, "—", String(e.message).split("\n")[0]); } };
await new Promise((r) => setTimeout(r, 20)); gf.geminiUsageDrain();

await t("新しいモデルでも枠切れ・権限なし・モデルなしなら、前から動いているモデルで答えが返る", async () => {
  for (const code of [403, 404, 429]) { sent.length = 0; rule = (x) => (x.model === LITE ? code : 0); const o = await rec(); assert.equal(o?.ivr?.length, 1, `${code} で答えが無い`); assert.deepEqual(sent.map((x) => x.model), [LITE, SAFE]); }
});
await t("400 が考える量のせいでないときも、前から動いているモデルで答えが返る", async () => {
  rule = (x) => (x.model === LITE ? 400 : 0); const o = await rec();
  assert.equal(o?.ivr?.length, 1); assert.equal(sent.at(-1).model, SAFE); assert.ok(zero(sent.at(-1)), "前のモデルには元の指定のまま送る"); assert.equal(sent.length, 3);
});
await t("考える量 0 を断られたら、書き方を替えて同じ安いモデルで答えが返る", async () => {
  rule = (x) => (x.model === LITE && zero(x) ? 400 : 0); const o = await rec();
  assert.equal(o?.ivr?.length, 1); assert.deepEqual(sent.map((x) => x.model), [LITE, LITE]);
  assert.deepEqual(sent[1].think, { thinkingLevel: "minimal" }); assert.equal(sent[1].max, 1024, "ほかの指定は変えない");
  assert.ok(warns.some((w) => /400/.test(w) && /偽の断り/.test(w)), "断られた理由を残す"); assert.ok(!warns.some((w) => /mc-dummy/.test(w)), "鍵は残さない");
});
await t("2回目からは、断られる1回目を省く", async () => { rule = (x) => (x.model === LITE && zero(x) ? 400 : 0); await rec(); assert.equal(sent.length, 1); });
await t("動いたモデルの名前で数える", async () => {
  gf.geminiUsageDrain(); rule = (x) => (x.model === LITE ? 429 : 0); await rec(); await new Promise((r) => setTimeout(r, 20));
  const rows = gf.geminiUsageDrain(); assert.equal(rows.length, 1); assert.equal(rows[0].model, SAFE); assert.equal(rows[0].errors, 0);
});
await t("どちらのモデルでもだめなら、失敗をそのまま返す（回り続けない）", async () => {
  rule = () => 400; const r = await gf.runAsShobo(() => call({ contents: [], generationConfig: {} })); assert.equal(r.status, 400); assert.equal(sent.length, 2);
});
await t("いまの設定（前からのモデル）では、送る回数も中身も変わらない", async () => {
  process.env.SHOBO_GEMINI_MODEL = SAFE; await rec(); assert.equal(sent.length, 1); assert.ok(zero(sent[0])); assert.equal(sent[0].key, "mc-dummy");
  sent.length = 0; rule = () => 429; await gf.runAsShobo(() => call({ contents: [] })); assert.equal(sent.length, 1, "枠切れで送り直さない");
  process.env.SHOBO_GEMINI_MODEL = LITE;
});
await t("DOC の呼び出しは変わらない（400 はそのまま返る）", async () => {
  rule = () => 400; const r = await call({ contents: [], generationConfig: { thinkingConfig: { thinkingBudget: 0 } } });
  assert.equal(r.status, 400); assert.equal(sent.length, 1); assert.equal(sent[0].model, "gemini-2.5-flash"); assert.equal(sent[0].key, "common-dummy");
});
rule = () => 0; const big = { contents: [{ parts: [{ inline_data: { mime_type: "audio/mpeg", data: "A".repeat(4e6) } }] }], generationConfig: { thinkingConfig: { thinkingBudget: 0 } } };
await perf("4MB の録音を送る形に直す", () => gf.runAsShobo(() => call(big)), { ms: 300 });
console.log(ng ? `NG ${ng}件` : "すべて ok"); process.exit(ng ? 1 : 0);
