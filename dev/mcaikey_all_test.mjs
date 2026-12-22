// MOCHICA の AI が、Claude・Groq・DOC の Gemini へ1つも流れないかの確かめ（2026-12-22 福井さん「全件 MOCHICA 負担に」）
//   本物の AI は呼ばない。送る直前の fetch を偽物にして、送り先と鍵を見る。鍵はすべて偽の文字列。
//   node dev/mcaikey_all_test.mjs
import assert from "node:assert/strict";
import express from "express";
const sent = []; let fail = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const u = typeof input === "string" ? input : input.url;
  if (u.startsWith("http://127.0.0.1")) return realFetch(input, init);
  sent.push(u);
  if (fail) return new Response(JSON.stringify({ error: { code: 429, message: "Quota exceeded" } }), { status: 429 });
  const text = '{"industry":"製造業"}';
  return new Response(JSON.stringify(u.includes("anthropic") ? { content: [{ type: "text", text }], usage: {} } : { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] }), { status: 200, headers: { "content-type": "application/json" } });
};
Object.assign(process.env, { GEMINI_API_KEY: "common-dummy", MOCHCA_GEMINI_API_KEY: "mochica-dummy", ANTHROPIC_API_KEY: "claude-dummy", GROQ_API_KEY: "groq-dummy", DATABASE_URL: "" });
for (const k of ["SHOBO_GEMINI_API_KEY", "MOCHICA_GEMINI_API_KEY", "GEMINI_API_KEY_BACKUP", "LLM_PROVIDER", "FALLBACK_PROVIDER", "OPENAI_API_KEY"]) delete process.env[k];
const gf = await import("../server/gemini_failover.js");
const { callLLMPublic } = await import("../server/analyzer.js");
const mcOnly = () => sent.length > 0 && sent.every((u) => u.includes("generativelanguage") && u.includes("key=mochica-dummy"));
let n = 0; const t = async (name, fn) => { sent.length = 0; fail = false; await fn(); n++; console.log("ok", name); };
gf.setShoboOwners(["mc@example.test"]);

await t("MOCHICA：Claude を名指ししても MOCHICA の Gemini へ送る", async () => { await gf.runForOwner("mc@example.test", () => callLLMPublic("s", "u", 100, { provider: "anthropic", model: "claude-x" })); assert.ok(mcOnly(), sent.join()); });
await t("MOCHICA：Groq を名指ししても同じ", async () => { await gf.runAsShobo(() => callLLMPublic("s", "u", 100, { provider: "groq" })); assert.ok(mcOnly(), sent.join()); });
await t("MOCHICA：失敗しても Claude・Groq・DOC の鍵に回さない", async () => { fail = true; await assert.rejects(gf.runAsShobo(() => callLLMPublic("s", "u", 100, { json: true }))); assert.ok(mcOnly(), sent.join()); });
await t("DOC：Claude の名指しは今までどおり Claude", async () => { await gf.runForOwner("doc@example.test", () => callLLMPublic("s", "u", 100, { provider: "anthropic" })); assert.ok(sent.length && sent.every((u) => u.includes("anthropic")), sent.join()); });
await t("DOC：Gemini は今までどおり DOC の鍵", async () => { await callLLMPublic("s", "u", 100, { provider: "gemini" }); assert.ok(sent.every((u) => u.includes("key=common-dummy")), sent.join()); });

// index.js の入口と同じ形：開いた人が DOC でも、商談の持ち主が MOCHICA なら MOCHICA の鍵
await t("DOC の人が MOCHICA の商談を開いて作り直しても、持ち主で鍵が決まる", async () => {
  const app = express(); app.use(express.json()); app.use((req, _r, next) => { req.user = "doc@example.test"; next(); }); app.use(gf.shoboContextMiddleware);
  app.use("/api/meetings/:id", async (req, _r, next) => { await new Promise((r) => setTimeout(r, 5)); return gf.runForOwner(req.params.id === "mc1" ? "mc@example.test" : "doc@example.test", () => next()); });
  app.post("/api/meetings/:id/analyze", async (_q, res) => { await new Promise((r) => setTimeout(r, 5)); await callLLMPublic("s", "u", 100, {}); res.json({ ok: true }); });
  const sv = app.listen(0, "127.0.0.1"); await new Promise((r) => sv.once("listening", r)); const base = `http://127.0.0.1:${sv.address().port}`;
  await realFetch(`${base}/api/meetings/mc1/analyze`, { method: "POST" }); assert.ok(mcOnly(), sent.join());
  sent.length = 0; await realFetch(`${base}/api/meetings/doc1/analyze`, { method: "POST" }); assert.ok(sent.length && sent.every((u) => u.includes("key=common-dummy")), sent.join());
  sv.closeAllConnections(); await new Promise((r) => sv.close(r));
});
console.log(`\n${n} 件 ok`); setTimeout(() => process.exit(0), 200);
