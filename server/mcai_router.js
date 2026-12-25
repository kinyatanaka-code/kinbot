const LOCAL_HOST = (hostname) => {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal")) return true;
  const parts = h.split(".").map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return parts[0] === 10 || parts[0] === 127 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) || (parts[0] === 169 && parts[1] === 254);
  }
  return h === "::1" || /^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h);
};

function localConfig(env = process.env) {
  const raw = String(env.MCCALL_OLLAMA_URL || "").trim();
  const model = String(env.MCCALL_OLLAMA_MODEL || "").trim();
  if (!raw || !model) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !LOCAL_HOST(url.hostname)) return null;
  return { url: url.href.replace(/\/+$/, ""), model };
}

function testProviders(env = process.env) {
  if (env.MCCALL_AI_EXTERNAL_TESTS !== "1") return [];
  const keys = {
    groq: String(env.GROQ_API_KEY || "").trim(),
    openrouter: String(env.OPENROUTER_API_KEY || "").trim(),
  };
  const models = {
    groq: String(env.MCCALL_GROQ_MODEL || "").trim(),
    openrouter: String(env.MCCALL_OPENROUTER_MODEL || "").trim(),
  };
  return String(env.MCCALL_AI_TEST_PROVIDERS || "groq,openrouter").split(",").map((x) => x.trim().toLowerCase())
    .filter((name, i, all) => all.indexOf(name) === i && keys[name] && models[name] &&
      ((name === "groq" && env.MCCALL_GROQ_FREE === "1") || (name === "openrouter" && models[name].endsWith(":free"))))
    .map((name) => ({ name, key: keys[name], model: models[name] }));
}

export function mochicaAiStatus(env = process.env) {
  const local = localConfig(env);
  const external = testProviders(env);
  return {
    localConfigured: !!local,
    localModel: local ? local.model : "",
    externalTestsEnabled: env.MCCALL_AI_EXTERNAL_TESTS === "1",
    configuredTestProviders: external.map((p) => p.name),
  };
}

function parseContent(body, provider) {
  if (provider === "ollama") return String(body && body.message && body.message.content || "");
  return String(body && body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content || "");
}

async function requestProvider(provider, system, prompt, { maxTokens, json, signal, fetchImpl }) {
  let url, headers, body;
  if (provider.name === "ollama") {
    url = `${provider.url}/api/chat`;
    headers = { "content-type": "application/json" };
    body = { model: provider.model, stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      options: { num_predict: maxTokens, temperature: 0 }, ...(json ? { format: "json" } : {}) };
  } else {
    url = provider.name === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://openrouter.ai/api/v1/chat/completions";
    headers = { "content-type": "application/json", authorization: `Bearer ${provider.key}` };
    if (provider.name === "openrouter") headers["x-title"] = "MOCHICALL AI Router";
    body = { model: provider.model, messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      max_tokens: maxTokens, temperature: 0, ...(json ? { response_format: { type: "json_object" } } : {}) };
  }
  const response = await fetchImpl(url, {
    method: "POST", headers, signal: signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : signal || AbortSignal.timeout(45000),
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${provider.name} が HTTP ${response.status} を返しました`);
  const result = await response.json();
  const text = parseContent(result, provider.name);
  if (!text.trim()) throw new Error(`${provider.name} の返答が空でした`);
  return { text, provider: provider.name, model: provider.model };
}

export async function callMochicaAI(system, prompt, {
  classification, maxTokens = 512, json = false, signal, env = process.env, fetchImpl = globalThis.fetch,
} = {}) {
  if (classification !== "internal" && classification !== "synthetic_test") {
    throw new Error("AI データ区分を internal または synthetic_test で指定してください");
  }
  if (String(system || "").length > 10000 || String(prompt || "").length > 50000) {
    throw new Error("AI 入力が上限を超えています（指示は1万字、本文は5万字まで）");
  }
  const local = localConfig(env);
  const providers = [];
  if (local) providers.push({ name: "ollama", ...local });
  if (classification === "synthetic_test") providers.push(...testProviders(env));
  if (!providers.length) {
    throw new Error(classification === "internal"
      ? "社内データ用の Ollama が未設定です（MCCALL_OLLAMA_URL・MCCALL_OLLAMA_MODEL）"
      : "合成テスト用 AI が未設定です（外部接続は MCCALL_AI_EXTERNAL_TESTS=1 のときだけ許可）");
  }
  const options = { maxTokens: Math.max(1, Math.min(4096, Number(maxTokens) || 512)), json: !!json, signal, fetchImpl };
  const errors = [];
  for (const provider of providers) {
    try { return await requestProvider(provider, String(system || ""), String(prompt || ""), options); }
    catch (e) { errors.push(`${provider.name}: ${String(e && e.message || e).slice(0, 120)}`); }
  }
  throw new Error(`利用できる AI が応答しませんでした（${errors.join(" / ")}）`);
}

export const _test = { localHostAllowed: LOCAL_HOST, localConfig, testProviders };
