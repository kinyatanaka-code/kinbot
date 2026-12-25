// MOCHICA の商談（動画の下の段階・要約・AI分析）を、MOCHICA 専用の Gemini キーで作っているかの確かめ（2026-12-15 福井さん「DOC 側の API は切る」）
//   振り分けは server/gemini_failover.js：/api/mochica・/api/mccall などから来た呼び出しと server/mc*.js からの呼び出しは、
//   URL の鍵を MOCHICA 専用キー（SHOBO_GEMINI_API_KEY／MOCHICA_GEMINI_API_KEY／MOCHCA_GEMINI_API_KEY）に差し替えて送る。
//   ここでは本物の Gemini は呼ばず、送る直前の fetch を偽物にして「どの鍵で送ったか」「失敗の文」を見る。鍵はすべて偽の文字列。
//   node dev/mcaikey_test.mjs
import assert from "node:assert/strict";

// 偽の Gemini：届いた URL を覚え、決めた答えを返す
const sent = [];
let reply = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "要約の本文" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => { const u = typeof input === "string" ? input : input.url; sent.push(u); return reply(u); };

const COMMON = "common-dummy-key", MC = "mochica-dummy-key";
for (const k of ["SHOBO_GEMINI_API_KEY", "MOCHICA_GEMINI_API_KEY", "MOCHCA_GEMINI_API_KEY", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY", "LLM_PROVIDER", "GEMINI_API_KEY_BACKUP"]) delete process.env[k];
process.env.GEMINI_API_KEY = COMMON;
process.env.SHOBO_GEMINI_MODEL = "gemini-mc-model";
process.env.DATABASE_URL = process.env.DATABASE_URL || "postgres://dummy@127.0.0.1:1/dummy";   // analyzer.js が db.js を読むため（つながない）

const gf = await import("../server/gemini_failover.js");
const { runCustomAnalysis } = await import("../server/analyzer.js");
const keyOf = (u) => decodeURIComponent((String(u).match(/[?&]key=([^&]*)/) || [])[1] || "");
const modelOf = (u) => (String(u).match(/\/models\/([^:\/?]+):/) || [])[1] || "";
const URL0 = (k) => `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${k}`;
const post = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "x" }] }] }) };

let n = 0;
const t = async (name, fn) => { sent.length = 0; await fn(); n++; console.log("ok", name); };

// ① キーあり：MOCHICA の呼び出しは専用キー・専用モデルで送り、共通のキーは送らない
await t("キーあり：MOCHICA の呼び出しは MOCHICA 専用キーで送る", async () => {
  process.env.MOCHCA_GEMINI_API_KEY = MC;   // 本番はこの名前で入っている（綴りちがいでも読む）
  const r = await gf.runAsShobo(() => fetch(URL0(COMMON), post));
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(keyOf(sent[0]), MC);
  assert.equal(modelOf(sent[0]), "gemini-mc-model");
  const st = gf.shoboGeminiStatus();
  assert.equal(st.configured, true); assert.equal(st.keyName, "MOCHCA_GEMINI_API_KEY"); assert.equal(st.model, "gemini-mc-model");
});
await t("キーあり：MOCHICA 以外（DOC など）は今までどおり共通のキー", async () => {
  await fetch(URL0(COMMON), post);
  assert.equal(keyOf(sent[0]), COMMON);
  assert.equal(modelOf(sent[0]), "gemini-2.5-flash");
});
await t("キーあり：要約（runCustomAnalysis）を MOCHICA の中から作ると専用キーで送る", async () => {
  const out = await gf.runAsShobo(() => runCustomAnalysis("営業: こんにちは\n相手: よろしくお願いします", "要約して"));
  assert.equal(out, "要約の本文");
  assert.ok(sent.length >= 1); assert.ok(sent.every((u) => keyOf(u) === MC), "共通のキーで送った呼び出しがある");
});
await t("キーあり：DOC 側のキーが止められても（403）、MOCHICA の要約は作れる", async () => {
  reply = (u) => keyOf(u) === COMMON ? new Response(JSON.stringify({ error: { code: 403, message: "API key not valid" } }), { status: 403 }) : new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "要約の本文" }] }, finishReason: "STOP" }] }), { status: 200 });
  const out = await gf.runAsShobo(() => runCustomAnalysis("営業: a\n相手: b", "要約して"));
  assert.equal(out, "要約の本文");
  assert.ok(!sent.some((u) => keyOf(u) === COMMON));
});

// ② キーなし：共通のキーに戻さず、送らずに理由を返す（専用キーを作った意味がなくなるので、DOC 側で黙って動かさない）
await t("キーなし：送らずに『専用キーが未設定』と返す", async () => {
  delete process.env.MOCHCA_GEMINI_API_KEY;
  const r = await gf.runAsShobo(() => fetch(URL0(COMMON), post));
  assert.equal(r.status, 503); assert.equal(sent.length, 0);
  const msg = gf.geminiErrorText(r.status, await r.text());
  assert.match(msg, /SHOBO 用の Gemini キー.*未設定です/);
  assert.equal(gf.shoboGeminiStatus().configured, false);
});
await t("キーなし：要約の画面には理由の文が出る（空にならない）", async () => {
  await assert.rejects(gf.runAsShobo(() => runCustomAnalysis("営業: a\n相手: b", "要約して")), /未設定です/);
  assert.equal(sent.length, 0);
});

// ③ 失敗：401・403・429・クォータ切れは、その状態のまま返り、読める文になる（共通のキーで送り直さない）
await t("失敗：429・403・401 は共通のキーで送り直さず、理由の文になる", async () => {
  process.env.SHOBO_GEMINI_API_KEY = MC;
  for (const [code, body, re] of [
    [429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }, /利用回数の上限/],
    [403, { error: { code: 403, message: "Your project has been denied access. BILLING" } }, /支払い/],
    [401, { error: { code: 401, message: "API key not valid" } }, /Gemini 401/],
  ]) {
    sent.length = 0; reply = () => new Response(JSON.stringify(body), { status: code });
    const r = await gf.runAsShobo(() => fetch(URL0(COMMON), post));
    assert.equal(r.status, code);
    assert.ok(sent.length >= 1 && sent.every((u) => keyOf(u) === MC), `${code}：共通のキーで送り直した`);
    assert.match(gf.geminiErrorText(r.status, await r.text()), re);
  }
});
await t("失敗：要約の画面に『作れませんでした』の理由が届く", async () => {
  reply = () => new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }), { status: 429 });
  await assert.rejects(gf.runAsShobo(() => runCustomAnalysis("営業: a\n相手: b", "要約して")), /利用回数の上限/);
});

// 共通の作りの穴（直すのは analyzer.js＝田中さんの持ち場）：GEMINI_API_KEY の「名前ごと」消すと、MOCHICA 専用キーがあっても送る前に止まる
await t("共通の作りの穴：GEMINI_API_KEY を消すと要約が送る前に止まる（差分案を報告）", async () => {
  reply = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "要約の本文" }] }, finishReason: "STOP" }] }), { status: 200 });
  delete process.env.GEMINI_API_KEY;
  await assert.rejects(gf.runAsShobo(() => runCustomAnalysis("営業: a\n相手: b", "要約して")), /GEMINI_API_KEY が未設定/);
  assert.equal(sent.length, 0);
  process.env.GEMINI_API_KEY = COMMON;
});

// MOCHICALL の未確認項目の AI（mcfill）：共通のキーが無くても、専用キーがあればオンのまま
await t("mcfill：専用キーだけでも AI の候補はオンのまま", async () => {
  const { aiOn } = await import("../server/mcfill.js");
  process.env.MCCALL_FILL_AI = "1";
  delete process.env.GEMINI_API_KEY; process.env.SHOBO_GEMINI_API_KEY = MC;
  assert.equal(aiOn(), true);
  delete process.env.SHOBO_GEMINI_API_KEY;
  assert.equal(aiOn(), false);
  process.env.MCCALL_FILL_AI = "0"; process.env.SHOBO_GEMINI_API_KEY = MC;
  assert.equal(aiOn(), false);   // 既定のオフは変えない
});
// 重さ：鍵の差し替えは Gemini を呼ぶたびに通る。1日の呼び出し（数千回）を足しても、待たせない速さであること
await t("重さ：鍵の差し替え 5,000 回", async () => {
  const { perf, BUDGET } = await import("./mcperf.mjs");
  reply = () => new Response("{}", { status: 200 });
  await perf("MOCHICA 専用キーへの差し替え 5,000 回", async () => { for (let i = 0; i < 5000; i++) await gf.runAsShobo(() => fetch(URL0(COMMON), post)); }, { ms: BUDGET.apiMs * 2, block: BUDGET.apiMs * 2, runs: 1 });
});

console.log(`\n${n} 件 ok`);
process.exit(0);
