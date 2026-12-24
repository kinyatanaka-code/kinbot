import assert from "node:assert/strict";
import { callMochicaAI, mochicaAiStatus, _test } from "../server/mcai_router.js";

const BASE_ENV = { MCCALL_OLLAMA_URL: "http://127.0.0.1:11434", MCCALL_OLLAMA_MODEL: "qwen2.5:7b" };
let n = 0;
async function t(name, fn) {
  await fn(); n++; console.log(`ok  ${name}`);
}

await t("社内データは Ollama のみを使い、失敗しても外部へ送らない", async () => {
  const calls = [];
  const env = { ...BASE_ENV, MCCALL_AI_EXTERNAL_TESTS: "1", GROQ_API_KEY: "test", MCCALL_GROQ_MODEL: "test-model" };
  await assert.rejects(callMochicaAI("system", "社内の文字起こし", {
    classification: "internal", env, fetchImpl: async (url) => {
      calls.push(url); return new Response("offline", { status: 503 });
    },
  }), /利用できる AI が応答しませんでした/);
  assert.deepEqual(calls, ["http://127.0.0.1:11434/api/chat"]);
});

await t("社内データ用の Ollama が未設定なら送信せずに停止する", async () => {
  let called = false;
  await assert.rejects(callMochicaAI("system", "内部データ", {
    classification: "internal", env: {}, fetchImpl: async () => { called = true; },
  }), /Ollama が未設定/);
  assert.equal(called, false);
});

await t("社内リクエストは Ollama のみで応答を返す", async () => {
  const result = await callMochicaAI("system rules", "internal text", {
    classification: "internal", env: BASE_ENV, maxTokens: 123, json: true,
    fetchImpl: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/api/chat");
      const request = JSON.parse(init.body);
      assert.equal(request.model, "qwen2.5:7b");
      assert.equal(request.options.num_predict, 123);
      assert.equal(request.format, "json");
      assert.equal(request.messages[1].content, "internal text");
      return Response.json({ message: { content: '{"asked":false}' } });
    },
  });
  assert.deepEqual(result, { text: '{"asked":false}', provider: "ollama", model: "qwen2.5:7b" });
});

await t("合成テストだけ外部許可し、障害時は次の設定済み無料枠へ切り替える", async () => {
  const calls = [];
  const env = {
    MCCALL_AI_EXTERNAL_TESTS: "1", MCCALL_GROQ_FREE: "1", MCCALL_AI_TEST_PROVIDERS: "groq,openrouter",
    GROQ_API_KEY: "groq-test", MCCALL_GROQ_MODEL: "llama-test",
    OPENROUTER_API_KEY: "router-test", MCCALL_OPENROUTER_MODEL: "vendor/model:free",
  };
  const result = await callMochicaAI("system", "synthetic test only", {
    classification: "synthetic_test", env, fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.includes("groq.com")) return new Response("busy", { status: 503 });
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    }, json: true,
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(result.text, '{"ok":true}');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(calls[1].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(calls[1].body.model, "vendor/model:free");
});

await t("外部プロバイダーは明示許可・APIキー・無料モデル指定がそろわないと使わない", async () => {
  const env = {
    ...BASE_ENV, GROQ_API_KEY: "key", MCCALL_GROQ_MODEL: "model",
    OPENROUTER_API_KEY: "key2", MCCALL_OPENROUTER_MODEL: "vendor/model",
  };
  assert.deepEqual(_test.testProviders({ ...env, MCCALL_GROQ_FREE: "0" }), []);
  assert.deepEqual(_test.testProviders({ ...env, MCCALL_AI_EXTERNAL_TESTS: "1", MCCALL_GROQ_FREE: "1" }), [{ name: "groq", key: "key", model: "model" }]);
  assert.equal(mochicaAiStatus(env).externalTestsEnabled, false);
});

await t("Ollama 接続先は localhost または社内ネットワークに限定する", async () => {
  assert.equal(_test.localConfig({ MCCALL_OLLAMA_URL: "https://api.example.com", MCCALL_OLLAMA_MODEL: "m" }), null);
  assert.equal(_test.localConfig({ MCCALL_OLLAMA_URL: "http://10.2.3.4:11434", MCCALL_OLLAMA_MODEL: "m" }).model, "m");
  assert.equal(_test.localConfig({ MCCALL_OLLAMA_URL: "http://ollama.railway.internal:11434", MCCALL_OLLAMA_MODEL: "m" }).model, "m");
});

await t("データ区分の指定漏れは拒否する", async () => {
  await assert.rejects(callMochicaAI("system", "input"), /データ区分/);
});

await t("Ollama 未設定時の日程分類は再試行枠を消費せず待機する", async () => {
  const url = process.env.MCCALL_OLLAMA_URL, model = process.env.MCCALL_OLLAMA_MODEL;
  delete process.env.MCCALL_OLLAMA_URL; delete process.env.MCCALL_OLLAMA_MODEL;
  try {
    const { schedPump, schedState } = await import("../server/mcsched.js");
    await schedPump();
    assert.match(schedState.lastErr, /Ollama の接続先.*未設定/);
  } finally {
    if (url == null) delete process.env.MCCALL_OLLAMA_URL; else process.env.MCCALL_OLLAMA_URL = url;
    if (model == null) delete process.env.MCCALL_OLLAMA_MODEL; else process.env.MCCALL_OLLAMA_MODEL = model;
  }
});

console.log(`合計 ${n} 件成功`);
