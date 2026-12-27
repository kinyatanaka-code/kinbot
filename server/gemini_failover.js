// Gemini APIキーの予備への自動切り替え。
// GEMINI_API_KEY（いつものキー）で、支払いの停止・キーの無効・使いすぎ（403 / 400 のキー無効 / 429）が返ってきたら、
// GEMINI_API_KEY_BACKUP（予備のキー）に差し替えてもう一度送る。切り替えたら30分は予備のキーを使い続ける。
// どの機能も URL の ?key= で Gemini を呼んでいるので、fetch の手前でまとめて差し替える（各機能のコードは触らない）。
import { AsyncLocalStorage } from "node:async_hooks";
import { docCapPlan, docCapAdd, docThinkBody, docThinkRefused } from "./doccap.js";
const HOST = "generativelanguage.googleapis.com";
const HOLD_MS = 30 * 60 * 1000;
let useBackupUntil = 0;
let lastReason = "";

function keys() {
  return { main: String(process.env.GEMINI_API_KEY || "").trim(), backup: String(process.env.GEMINI_API_KEY_BACKUP || "").trim() };
}
function swapKey(url, from, to) {
  if (!from || !to) return url;
  return url.replace(`key=${encodeURIComponent(from)}`, `key=${encodeURIComponent(to)}`).replace(`key=${from}`, `key=${to}`);
}
async function shouldFailover(res) {
  if (res.status === 429 || res.status === 403 || res.status === 402) return true;   // 402＝前払いの残高切れ（2026-12-27）
  if (res.status === 400) {
    const t = await res.clone().text().catch(() => "");
    return /API_KEY_INVALID|API key not valid|API key expired|BILLING|billing/i.test(t);
  }
  return false;
}

export function geminiFailoverStatus() {
  const { main, backup } = keys();
  return { hasBackup: !!backup, usingBackup: !!backup && Date.now() < useBackupUntil, until: useBackupUntil ? new Date(useBackupUntil).toISOString() : "", reason: lastReason, hasMain: !!main };
}

// ───── 文章だけの処理をGroqで動かす（一時的な切り替え） ─────
// Geminiへの generateContent のうち、本文が文字だけ（画像・PDF・音声・ファイル・Google検索なし）のものを、
// Groq（OpenAI互換）に送って、Geminiと同じ形の返事に直して返す。呼び出し側のコードは変えない。
// 2026-10-04 Geminiの支払いが戻ったので既定OFF（文章もGeminiで動かす）。必要なら /api/ai-text-groq で入れる。
let textViaGroq = false;
export function setTextViaGroq(on) { textViaGroq = !!on; }
export function textViaGroqOn() { return textViaGroq && !!String(process.env.GROQ_API_KEY || "").trim(); }
let groqCount = 0, groqFail = 0, groqSkipped = 0;
export function groqRouteStats() { return { on: textViaGroqOn(), routed: groqCount, failed: groqFail, longToGemini: groqSkipped }; }

function textOnlyGeminiBody(url, body) {
  if (!/:generateContent\b/.test(url) || typeof body !== "string") return null;
  let b; try { b = JSON.parse(body); } catch { return null; }
  if (!b || !Array.isArray(b.contents)) return null;
  if (Array.isArray(b.tools) && b.tools.length) return null;   // Google検索などの道具つきはGeminiのまま
  const partsOk = (parts) => (parts || []).every((p) => p && typeof p.text === "string" && Object.keys(p).every((k) => k === "text" || k === "thought"));
  if (!b.contents.every((c) => partsOk(c.parts))) return null;
  const sys = b.systemInstruction || b.system_instruction;
  if (sys && !partsOk(sys.parts)) return null;
  return b;
}
async function viaGroq(b) {
  const gc = b.generationConfig || b.generation_config || {};
  const messages = [];
  const sys = b.systemInstruction || b.system_instruction;
  const sysText = sys ? (sys.parts || []).map((p) => p.text).join("\n") : "";
  const wantJson = /json/i.test(String(gc.responseMimeType || gc.response_mime_type || ""));
  const sysAll = [sysText, wantJson ? "出力はJSONだけにしてください。説明文やコードフェンス（```）は書かないでください。" : ""].filter(Boolean).join("\n\n");
  if (sysAll) messages.push({ role: "system", content: sysAll });
  for (const c of b.contents) messages.push({ role: c.role === "model" ? "assistant" : "user", content: (c.parts || []).map((p) => p.text).join("\n") });
  const model = (process.env.GROQ_TEXT_MODEL || process.env.GROQ_MODEL || "llama-3.3-70b-versatile").replace(/.*(whisper|orpheus|tts).*/i, "llama-3.3-70b-versatile");
  const maxTok = Math.min(4000, Math.max(256, Number(gc.maxOutputTokens || gc.max_output_tokens || 2048)));
  const payload = JSON.stringify({ model, messages, temperature: typeof gc.temperature === "number" ? gc.temperature : 0.4, max_tokens: maxTok });
  // 1分あたりの上限（429）に当たったら、言われた秒数だけ待ってやり直す（最大3回・1回60秒まで）
  let r, j;
  for (let i = 0; i < 4; i++) {
    r = await _fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: payload,
    });
    j = await r.json().catch(() => ({}));
    if (r.status !== 429 || i === 3) break;
    const msg = JSON.stringify(j);
    if (/tokens per day|requests per day|TPD|RPD/i.test(msg)) break;   // 1日の上限はいくら待ってもだめ
    const m = msg.match(/try again in\s+(?:(\d+)m)?([\d.]+)\s*s/i);
    const waitMs = Math.min(60000, Math.max(3000, m ? ((Number(m[1] || 0) * 60) + Number(m[2])) * 1000 + 500 : 10000));
    console.warn(`[AI] Groqの1分あたりの上限に当たったので ${Math.round(waitMs / 1000)}秒待ってやり直します`);
    await new Promise((res) => setTimeout(res, waitMs));
  }
  if (!r.ok) throw new Error(`Groq ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
  const text = String((((j.choices || [])[0] || {}).message || {}).content || "");
  const fin = ((j.choices || [])[0] || {}).finish_reason === "length" ? "MAX_TOKENS" : "STOP";
  return new Response(JSON.stringify({
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: fin, index: 0 }],
    usageMetadata: { promptTokenCount: (j.usage || {}).prompt_tokens || 0, candidatesTokenCount: (j.usage || {}).completion_tokens || 0 },
    modelVersion: `groq:${model}`,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

// ───── Geminiの混雑（503・UNAVAILABLE・overloaded）への対処 ─────
// 少し待って同じモデルでもう一度 → まだ混んでいれば、別のモデル（GEMINI_FALLBACK_MODELS）で送り直す。
// 混雑は一時的で、モデルごとに起きるので、別のモデルなら通ることが多い。
const FALLBACK_MODELS = String(process.env.GEMINI_FALLBACK_MODELS || "gemini-2.5-flash-lite,gemini-2.0-flash").split(",").map((x) => x.trim()).filter(Boolean);
let busyRetried = 0, busyModelSwitched = 0;
export function geminiBusyStats() { return { retried: busyRetried, modelSwitched: busyModelSwitched, fallbackModels: FALLBACK_MODELS }; }
async function isBusy(res) {
  if (res.status === 503 || res.status === 529) return true;
  if (res.status === 500) { const t = await res.clone().text().catch(() => ""); return /UNAVAILABLE|overloaded|high demand|INTERNAL/i.test(t); }
  return false;
}
function withModel(url, body, model) {
  const u = url.replace(/\/models\/[^:\/?]+:/, `/models/${model}:`);
  if (typeof body !== "string") return { url: u, body };
  // 2.0系などは「思考」の設定を受け付けないので外す
  if (!/2\.5|3\./.test(model)) {
    try {
      const b = JSON.parse(body);
      const gc = b.generationConfig || b.generation_config;
      if (gc && gc.thinkingConfig) delete gc.thinkingConfig;
      return { url: u, body: JSON.stringify(b) };
    } catch {}
  }
  return { url: u, body };
}
async function sendWithBusyRetry(url, init) {
  let res = await _fetch(url, init);
  if (!/:generateContent\b/.test(url) || !(await isBusy(res))) return res;
  const body = init && init.body;
  if (body != null && typeof body !== "string") return res;   // 送り直せない本文
  // 1) 同じモデルで、少し待ってもう一度（2回）
  for (const wait of [2000, 6000]) {
    await new Promise((r) => setTimeout(r, wait));
    busyRetried++;
    res = await _fetch(url, init);
    if (!(await isBusy(res))) return res;
  }
  // 2) 別のモデルで
  const cur = (url.match(/\/models\/([^:\/?]+):/) || [])[1] || "";
  for (const m of FALLBACK_MODELS) {
    if (m === cur) continue;
    const w = withModel(url, body, m);
    console.warn(`[Gemini] ${cur} が混雑しているため、${m} で送り直します`);
    busyModelSwitched++;
    const r2 = await _fetch(w.url, { ...(init || {}), body: w.body });
    if (r2.ok || !(await isBusy(r2))) return r2;
    res = r2;
  }
  return res;
}

const _fetch = globalThis.fetch;

// ───── 機能ごとの使用量を数える（2026-11-18 田中さん「機能ごとの使用量数えて欲しい」）─────
//   どの機能が呼んだかは、呼び出しの道すじ（スタック）から、Gemini を呼ぶ共通の部品をとばした最初の関数名で決める。
//   返事の usageMetadata（入力・出力・思考のトークン数、音声かどうか）を足していき、index.js が数分ごとに DB へ移す
const GENERIC = new Set(["fetch", "globalThis.fetch", "routed", "sendWithBusyRetry", "callGemini", "callGeminiOnce", "callOnce", "callLLM", "callLLMPublic", "withRetry", "fetchWithTimeout",
  "judgeWithRetry", "generate", "geminiGrounded", "viaGroq", "Promise.all", "new Promise", "Object.<anonymous>", "process.processTicksAndRejections", "runMicrotasks", "Array.map", "Timeout._onTimeout", "listOnTimeout", "process.processTimers"]);
function featureFromStack() {
  const lim = Error.stackTraceLimit; Error.stackTraceLimit = 40; const st = String(new Error().stack || ""); Error.stackTraceLimit = lim;
  const out = [];
  for (const line of st.split("\n").slice(1)) {
    const m = line.match(/at (?:async )?([^\s(]+)? ?\(?(?:file:\/\/)?[^()]*?\/server\/([\w.-]+\.js):\d+:\d+\)?/); if (!m) continue;
    const fn = /^file:|^\//.test(m[1] || "") ? "" : (m[1] || ""); const file = m[2];   // 名前の無い関数（「at file:///app/…」）はとばす
    if (file === "gemini_failover.js" || !fn || GENERIC.has(fn) || /^call[A-Z]/.test(fn) || /anonymous/.test(fn)) continue;
    const name = fn.replace(/^Object\./, "").replace(/^async /, "");
    if (!out.length || out[out.length - 1] !== name) out.push(name);
    if (out.length >= 2) break;
  }
  return { feature: out[0] || "（不明）", via: out[1] || "" };
}
const _usage = new Map();
const jstDay = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function addUsage(meta, um, modelVersion, err) {
  const model = String(modelVersion || meta.model || "").replace(/^models\//, "") || "（不明）";
  const key = `${jstDay()}|${meta.feature}|${meta.via}|${model}`;
  const a = _usage.get(key) || { day: jstDay(), feature: meta.feature, via: meta.via, model, calls: 0, inText: 0, inAudio: 0, inOther: 0, out: 0, thoughts: 0, search: 0, errors: 0 };
  //   検索の数は「検索した回数」（Gemini 3 は1回の頼みで何回も検索し、その回数で請求される）。止めた・失敗した分は数えない（2026-12-22）
  a.calls++; const nq = meta.search && !err ? Math.max(1, Number(meta.queries) || 0) : 0; a.search += nq; if (err) a.errors++;
  if (um && !String(meta.feature).startsWith("SHOBO:") && !/^(anthropic|groq)/.test(model)) {
    const au = (Array.isArray(um.promptTokensDetails) ? um.promptTokensDetails : []).filter((d) => String(d.modality || "").toUpperCase() === "AUDIO").reduce((n, d) => n + (Number(d.tokenCount) || 0), 0);
    docCapAdd(model, { inText: Math.max(0, (Number(um.promptTokenCount) || 0) - au), inAudio: au, out: (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0), queries: nq });
  }
  if (um) {
    const det = Array.isArray(um.promptTokensDetails) ? um.promptTokensDetails : null;
    if (det && det.length) { for (const d of det) { const n = Number(d.tokenCount) || 0; const mo = String(d.modality || "").toUpperCase(); if (mo === "AUDIO") a.inAudio += n; else if (mo === "TEXT") a.inText += n; else a.inOther += n; } }
    else a.inText += Number(um.promptTokenCount) || 0;
    a.out += Number(um.candidatesTokenCount) || 0; a.thoughts += Number(um.thoughtsTokenCount) || 0;
  }
  _usage.set(key, a);
}
// index.js が DB へ移すときに呼ぶ（中身を渡して空にする）
export function geminiUsageDrain() { const rows = [..._usage.values()]; _usage.clear(); return rows; }
function trackResponse(meta, res) {
  try {
    if (!res) return;
    if (!res.ok) { addUsage(meta, null, "", true); return; }
    const c = res.clone();
    if (/alt=sse/.test(meta.url)) {
      c.text().then((t) => { let um = null, mv = ""; for (const line of t.split("\n")) { const m = line.match(/^data:\s*(\{.*\})\s*$/); if (!m) continue; try { const j = JSON.parse(m[1]); if (j.usageMetadata) um = j.usageMetadata; if (j.modelVersion) mv = j.modelVersion; } catch {} } addUsage(meta, um, mv); }).catch(() => addUsage(meta, null, ""));
    } else {
      c.json().then((j) => { if (meta.search) meta.queries = ((((j && j.candidates) || [])[0] || {}).groundingMetadata || {}).webSearchQueries?.length || 0; addUsage(meta, j && j.usageMetadata, j && j.modelVersion); }).catch(() => addUsage(meta, null, ""));
    }
  } catch {}
}

// ───── SHOBO（kinbot for MOCHICA）の Gemini は専用キー・専用モデル・月の上限つき（2026-11-20）─────
//   SHOBO の呼び出し＝①SHOBO の画面・API（/mochica・/api/mochica・/api/mccall・/api/mcdash・/api/mcaudit）から来たもの
//   ②呼び出しの道すじに server/mc*.js があるもの（裏の見回りなど）。index.js の裏処理は runAsShobo(fn) で包む。
//   専用キー SHOBO_GEMINI_API_KEY に差し替え、モデルを SHOBO_GEMINI_MODEL（既定 gemini-3.5-flash）に揃える。
//   使った額（円）を月ごとに数え、SHOBO_GEMINI_MONTHLY_LIMIT_JPY（既定 5000）に達したら Gemini に送らず 429 を返す（黙って止めない）。
const shoboAls = new AsyncLocalStorage();
const SHOBO_PATH = /^\/(mochica|api\/mochica|api\/mccall|api\/mcdash|api\/mcaudit)(\/|$|\?)/;
export function shoboContextMiddleware(req, _res, next) {
  if (SHOBO_PATH.test(req.path || req.url || "") || isShoboOwner(req.user)) return shoboAls.run({ shobo: true }, next);
  next();
}
export function runAsShobo(fn) { return shoboAls.run({ shobo: true }, fn); }
// ───── MOCHICA の人の分は、DOC のキーを使わない（2026-12-22 田中さん「SHOBO,MOCHICALLにDOC側のGooglecloudの一切APIは使わない」）─────
//   画面の場所だけで見分けていたので、MOCHICA の担当の商談（録画ボットの要約など）・Zoom の通話の要約・kinbot の共通の画面を MOCHICA の人が使ったときは、
//   DOC のキーで動いていた。だれの分か（持ち主のメール）でも見分け、MOCHICA だけの人なら SHOBO のキーに回す。
//   両方の事業を持つ人は DOC として扱う。名簿は index.js が 10分ごとに入れる
let shoboOwners = new Set();
export function setShoboOwners(emails) { shoboOwners = new Set([...(emails || [])].map((e) => String(e || "").toLowerCase()).filter(Boolean)); }
export function isShoboOwner(email) { return !!email && shoboOwners.has(String(email).toLowerCase()); }
export function runForOwner(email, fn) { return isShoboOwner(email) ? runAsShobo(fn) : fn(); }
// 専用キーの名前は SHOBO_GEMINI_API_KEY が正。ただし Railway に MOCHICA の名前で入れられることがあるので（2026-11-23 福井さん）、
// その名前でも読む。名前違いで「未設定」になり、SHOBO の AI が全部止まるのを防ぐため。
const SHOBO_KEY_NAMES = ["SHOBO_GEMINI_API_KEY", "MOCHICA_GEMINI_API_KEY", "MOCHCA_GEMINI_API_KEY"];
function shoboKey(env) {
  for (const name of SHOBO_KEY_NAMES) { const v = String(env[name] || "").trim(); if (v) return { key: v, keyName: name }; }
  return { key: "", keyName: "" };
}
// SHOBO の Gemini を止めるスイッチ（2026-12-15）。
//   はじめ田中さん「shobo の全部の GEMINI API はきって」で止めたが、同じ日に
//   「MOCHCA_GEMINI_API_KEY はつなげていいよ」（MOCHICA の契約のキー）となったので、ふだんは動かす。
//   DOC の共通キー（GEMINI_API_KEY）には SHOBO から流れない（専用キーが無いときは 503 で止まり、共通キーに戻さない）。
//   また止めたいときは SHOBO_GEMINI_ENABLED=0 にすると、コードを直さずに止められる。
function shoboOff() { return String(process.env.SHOBO_GEMINI_ENABLED || "").trim() === "0"; }
const SHOBO_OFF_MSG = "SHOBO の AI（Gemini）は止めています（SHOBO_GEMINI_ENABLED=0）。動かすときは管理者が SHOBO_GEMINI_ENABLED を外してください。";
let shoboOffWarned = false;
function shoboCfg() {
  const env = process.env;
  const price = String(env.SHOBO_GEMINI_PRICE || "0.50,1.00,3.00").split(",").map(Number);   // 1M トークンあたり USD [入力, 音声入力, 出力(思考込み)]
  return {
    ...shoboKey(env),
    model: String(env.SHOBO_GEMINI_MODEL || "gemini-3.5-flash").trim(),
    limitJpy: Number(env.SHOBO_GEMINI_MONTHLY_LIMIT_JPY || 5000),
    usdJpy: Number(env.AI_USD_JPY || 150),
    searchUsd: Number(env.SHOBO_GEMINI_SEARCH_USD || 0.014),   // Google 検索つき1回あたり
    price: price.length === 3 && price.every((n) => n >= 0) ? price : [0.5, 1, 3],
  };
}
function isShoboCall() {
  if (shoboAls.getStore()?.shobo) return true;
  const lim = Error.stackTraceLimit; Error.stackTraceLimit = 40; const st = String(new Error().stack || ""); Error.stackTraceLimit = lim;
  // mcp.js（kinbot のコネクタ）は名前が mc で始まるだけで SHOBO ではない。SHOBO を止めたときに
  //   コネクタの AI まで止まらないよう外す（2026-12-15）。MOCHICALL の道具は mc*.js を通るので、そちらで SHOBO と分かる
  //   index.js の中の MOCHICA の処理（mcCalMatchOne など、mc＋大文字の関数）も SHOBO。操作の記録（mcAuditMiddleware）は全部の画面が通るので外す
  return /\/server\/mc(?!p\.js|audit\.js)[a-z]+\.js:\d+/.test(st) || /\bat (?:async )?mc(?!AuditMiddleware)[A-Z]\w* \([^)]*\/server\/index\.js:/.test(st);
}
const jstMonth = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
let shoboSpend = { month: jstMonth(), jpy: 0, calls: 0, blocked: 0 };
let shoboDirty = false, shoboWarned = "";
function shoboRoll() { const m = jstMonth(); if (shoboSpend.month !== m) { shoboSpend = { month: m, jpy: 0, calls: 0, blocked: 0 }; shoboDirty = true; } }
// index.js が起動時に DB の値を戻し、数分ごとに保存する
export function shoboSpendLoad(s) { shoboRoll(); if (s && s.month === shoboSpend.month) { shoboSpend.jpy += Number(s.jpy) || 0; shoboSpend.calls += Number(s.calls) || 0; shoboSpend.blocked += Number(s.blocked) || 0; shoboDirty = true; } }   // 起動直後に数えた分も足して残す
export function shoboSpendSnapshot() { shoboRoll(); const d = shoboDirty; shoboDirty = false; return d ? { ...shoboSpend } : null; }
export function shoboGeminiStatus() {
  shoboRoll(); const c = shoboCfg();
  const off = shoboOff();
  return { off, configured: !!c.key, keyName: c.keyName, keyLast4: c.key ? c.key.slice(-4) : "", model: c.model, month: shoboSpend.month, spentJpy: Math.round(shoboSpend.jpy), limitJpy: c.limitJpy, calls: shoboSpend.calls, blocked: shoboSpend.blocked, stopped: off || shoboSpend.jpy >= c.limitJpy };
}
function shoboAddCost(um, search) {
  const c = shoboCfg(); shoboRoll();
  let usd = search ? c.searchUsd : 0;
  if (um) {
    const det = Array.isArray(um.promptTokensDetails) ? um.promptTokensDetails : [];
    const audio = det.filter((d) => String(d.modality || "").toUpperCase() === "AUDIO").reduce((s, d) => s + (Number(d.tokenCount) || 0), 0);
    const inAll = Number(um.promptTokenCount) || 0;
    usd += ((inAll - audio) * c.price[0] + audio * c.price[1] + ((Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0)) * c.price[2]) / 1e6;
  }
  shoboSpend.jpy += usd * c.usdJpy; shoboSpend.calls++; shoboDirty = true;
}
function shoboTrack(res, url, search) {
  if (!res || !res.ok) return;
  try {
    const c = res.clone();
    if (/alt=sse/.test(url)) c.text().then((t) => { let um = null; for (const line of t.split("\n")) { const m = line.match(/^data:\s*(\{.*\})\s*$/); if (!m) continue; try { const j = JSON.parse(m[1]); if (j.usageMetadata) um = j.usageMetadata; } catch {} } shoboAddCost(um, search); }).catch(() => {});
    else c.json().then((j) => shoboAddCost(j && j.usageMetadata, search)).catch(() => {});
  } catch {}
}
function shoboRewriteUrl(url, key, model) {
  let u = url.replace(/([?&])key=[^&]*/, `$1key=${encodeURIComponent(key)}`);
  if (!/[?&]key=/.test(u)) u += (u.includes("?") ? "&" : "?") + `key=${encodeURIComponent(key)}`;
  // 文章を作る呼び出しだけモデルを揃える（読み上げ・ベクトル化は専用モデルなのでそのまま）
  const cur = (u.match(/\/models\/([^:\/?]+):/) || [])[1] || "";
  if (/:(generateContent|streamGenerateContent)\b/.test(u) && !/tts|embedding|image/i.test(cur)) u = u.replace(/\/models\/[^:\/?]+:/, `/models/${model}:`);
  return u;
}
function shoboStoppedResponse(c) {
  const msg = `SHOBO の Gemini 利用額が今月の上限（${c.limitJpy.toLocaleString()}円）に達したため、AI 処理を止めています（${shoboSpend.month}・使用 ${Math.round(shoboSpend.jpy).toLocaleString()}円）。来月1日に自動で再開します。急ぎの場合は管理者が SHOBO_GEMINI_MONTHLY_LIMIT_JPY を見直してください。`;
  return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: msg } }), { status: 429, headers: { "content-type": "application/json" } });
}
// ───── 新しいモデルに断られても止まらないようにする（2026-12-22 福井さん「モデルを最新の最安モデルに」）─────
//   なぜ：SHOBO_GEMINI_MODEL を gemini-3.5-flash-lite にしたら、録音の読み取りが続けて失敗した。analyzer.js などは
//   「考える量 0」（thinkingBudget:0）を固定で送っていて、断られたときの送り直しが無い。呼ぶ側を1つずつ直すと漏れるので、
//   MOCHICA の呼び出しが必ず通るここで受け止める。DOC の呼び出しはここを通らないので、変わらない。
//   1) 400 で、考える量 0 を付けていたら、新しい書き方（thinkingLevel:"minimal"）に替えて送り直す
//   2) それでもだめ、または使えないモデル・モデルごとの枠切れなら、前から動いているモデルで1回だけ送り直す
const SHOBO_SAFE_MODEL = "gemini-3.5-flash";
const shoboMinimal = new Set();   // 1) で通ったモデル。次からは断られる1回目を省く
function shoboMinimalBody(body) {
  if (typeof body !== "string" || !/thinking_?[bB]udget/.test(body)) return null;
  try {
    const b = JSON.parse(body); const gc = b.generationConfig || b.generation_config; const t = gc && (gc.thinkingConfig || gc.thinking_config);
    if (!t || Number(t.thinkingBudget ?? t.thinking_budget) !== 0) return null;
    delete gc.thinking_config; gc.thinkingConfig = { thinkingLevel: "minimal" };
    return JSON.stringify(b);
  } catch { return null; }
}
async function shoboSend(url, init) {
  const model = (url.match(/\/models\/([^:\/?]+):/) || [])[1] || "";
  const body = init && init.body;
  if (!/:(generateContent|streamGenerateContent)\b/.test(url) || typeof body !== "string" || /tts|embedding|image/i.test(model)) return { url, res: await sendWithBusyRetry(url, init) };
  const mini = shoboMinimalBody(body);
  const known = !!mini && shoboMinimal.has(model);
  let res = await sendWithBusyRetry(url, known ? { ...init, body: mini } : init);
  if (res.ok) return { url, res };
  // 断られた理由を必ず残す（呼ぶ側は理由を捨てて次へ進むものが多く、あとから原因が分からなかったため）
  const why = async (r) => `${r.status} ${(await r.clone().text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200)}`;
  if (res.status === 400 && mini && !known) {
    console.warn(`[SHOBO Gemini] ${model} に断られたので、考える量の書き方を替えて送り直します：${await why(res)}`);
    res = await sendWithBusyRetry(url, { ...init, body: mini });
    if (res.ok) { shoboMinimal.add(model); return { url, res }; }
  }
  if (model !== SHOBO_SAFE_MODEL && [400, 403, 404, 429].includes(res.status)) {
    console.warn(`[SHOBO Gemini] ${model} では送れないので、${SHOBO_SAFE_MODEL} で送り直します：${await why(res)}`);
    const u = url.replace(/\/models\/[^:\/?]+:/, `/models/${SHOBO_SAFE_MODEL}:`);
    return { url: u, res: await sendWithBusyRetry(u, init) };
  }
  return { url, res };
}
async function shoboFetch(input, init) {
  const c = shoboCfg();
  const url = typeof input === "string" ? input : (input && input.url) || "";
  // 止めているときは送らずに返す。月の上限と同じ 429 にしたのは、裏の見回り（従業員数の読み取りなど）が
  // 429 を「止まった」と受け取って、同じ会社を何度も試さずに休むようにできているため
  if (shoboOff()) {
    shoboSpend.blocked++; shoboDirty = true;
    if (!shoboOffWarned) { shoboOffWarned = true; console.warn("[SHOBO Gemini] SHOBO_GEMINI_ENABLED=0 のため、SHOBO から Gemini には送りません"); }
    return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: SHOBO_OFF_MSG } }), { status: 429, headers: { "content-type": "application/json" } });
  }
  if (!c.key) { console.error("[SHOBO Gemini] SHOBO_GEMINI_API_KEY が未設定のため送れません"); return new Response(JSON.stringify({ error: { code: 503, message: "SHOBO 用の Gemini キー（SHOBO_GEMINI_API_KEY）が未設定です。管理者に連絡してください。" } }), { status: 503, headers: { "content-type": "application/json" } }); }
  shoboRoll();
  const counted = /:(generateContent|streamGenerateContent|embedContent|batchEmbedContents)\b/.test(url);
  if (counted && shoboSpend.jpy >= c.limitJpy) {
    shoboSpend.blocked++; shoboDirty = true;
    if (shoboWarned !== shoboSpend.month) { shoboWarned = shoboSpend.month; console.error(`[SHOBO Gemini] 今月の上限 ${c.limitJpy}円 に達したので止めました（${Math.round(shoboSpend.jpy)}円）`); }
    return shoboStoppedResponse(c);
  }
  let u = shoboRewriteUrl(url, c.key, c.model);
  const body = init && init.body;
  const search = typeof body === "string" && /google_?[sS]earch/.test(body);
  const send = typeof input === "string" ? u : new Request(u, input);
  let res;
  if (typeof send === "string") ({ url: u, res } = await shoboSend(send, init));   // 送り直したときは、実際に動いたモデルで数える
  else res = await _fetch(send, init);
  if (counted) {
    const meta = { ...featureFromStack(), url: u, model: (u.match(/\/models\/([^:\/?]+):/) || [])[1] || "", search };
    meta.feature = `SHOBO:${meta.feature}`;
    trackResponse(meta, res); shoboTrack(res, u, search);
  }
  return res;
}

//   Claude（Anthropic）も同じ表で数える（2026-12-02 田中さん「Claude の API がごりごり減ってる。何にお金を使っているか」）
//   キャッシュの読み込みは定価の1/10、書き込みは1.25倍なので、その分に直してから入力として数える（金額の目安を合わせるため）
async function anthropicTracked(input, init) {
  let model = ""; try { model = String(JSON.parse(String((init && init.body) || "{}")).model || ""); } catch {}
  const meta = { ...featureFromStack(), url: "", model: model ? `anthropic:${model}` : "anthropic", search: false };
  let res;
  try { res = await _fetch(input, init); } catch (e) { addUsage(meta, null, "", true); throw e; }
  try {
    if (!res.ok) addUsage(meta, null, "", true);
    else res.clone().json().then((j) => { const u = (j && j.usage) || {};
      addUsage(meta, { promptTokenCount: Math.round((Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) * 1.25 + (Number(u.cache_read_input_tokens) || 0) * 0.1), candidatesTokenCount: Number(u.output_tokens) || 0 }, meta.model); }).catch(() => addUsage(meta, null, ""));
  } catch {}
  return res;
}
// ───── Google 検索つきの1日の上限（2026-12-02 田中さん「1営業日1000円までの上限つけとこうか」）─────
//   検索つきは1回あたり約 0.014 USD（Gemini 3 の Google 検索の値段）。その日（日本時間）の検索代の目安が上限に達したら、
//   その日はもう検索つきでは送らず、429 と理由を返す（呼んだ側は「調べられなかった」として空で続ける）。次の日に自動で戻る。
//   上限の円は環境変数 GEMINI_SEARCH_DAILY_JPY（既定 1000）。SHOBO は別のキー・別の月の上限があるので、ここでは数えない
const searchCap = { day: "", count: 0, blocked: 0 };
function searchCapCfg() { const usd = Number(process.env.GEMINI_SEARCH_USD || 0.014), rate = Number(process.env.AI_USD_JPY || 150), jpy = Number(process.env.GEMINI_SEARCH_DAILY_JPY || 1000); return { jpy, perJpy: usd * rate, max: Math.max(0, Math.floor(jpy / (usd * rate))) }; }
function searchCapRoll() { const d = jstDay(); if (searchCap.day !== d) { searchCap.day = d; searchCap.count = 0; searchCap.blocked = 0; } }
// index.js が起動したときに、今日すでに使った回数を DB から戻す（再起動で数え直しにならないように）
export function geminiSearchCapLoad(countToday) { searchCapRoll(); searchCap.count = Math.max(searchCap.count, Number(countToday) || 0); }
export function geminiSearchCapStatus() { searchCapRoll(); const c = searchCapCfg(); return { day: searchCap.day, count: searchCap.count, max: c.max, limitJpy: c.jpy, spentJpy: Math.round(searchCap.count * c.perJpy), blocked: searchCap.blocked, stopped: searchCap.count >= c.max }; }
function searchCapStopped() {
  const c = searchCapCfg();
  const msg = `今日の Google 検索つきの調べものが上限（1日 ${c.jpy.toLocaleString()}円・${c.max}回）に達したので、今日はもう検索しません。明日の0時に自動で戻ります。`;
  return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: msg } }), { status: 429, headers: { "content-type": "application/json" } });
}
globalThis.fetch = async function (input, init) {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  if (url.startsWith("https://api.anthropic.com/v1/messages")) return anthropicTracked(input, init);
  if (!url.includes(HOST)) return _fetch(input, init);
  if (isShoboCall()) return shoboFetch(input, init);
  // 数えるのは、文章・音声を作らせる呼び出しと、ベクトル化（埋め込み）
  if (!/:(generateContent|streamGenerateContent|embedContent|batchEmbedContents)\b/.test(url)) return routed(input, init);
  const body = init && init.body;
  const meta = { ...featureFromStack(), url, model: (url.match(/\/models\/([^:\/?]+):/) || [])[1] || "", search: typeof body === "string" && /google_?[sS]earch/.test(body) };
  //   月の上限（server/doccap.js）：止めるときは送らずに理由を返す。節約のときは安いモデルで送る
  const plan = docCapPlan(meta); if (plan.blocked) return plan.blocked;
  if (meta.search) {
    searchCapRoll();
    if (searchCap.count >= searchCapCfg().max) { searchCap.blocked++; if (searchCap.blocked === 1) console.warn(`[Gemini] 今日の検索の上限に達しました（${searchCap.count}回）。明日まで検索つきは送りません`); return searchCapStopped(); }
    searchCap.count++;
  }
  let res;
  try {
    if (plan.model && typeof input === "string" && /:(generateContent|streamGenerateContent)\b/.test(url)) {
      const w = withModel(url, body, plan.model); res = await routed(w.url, { ...(init || {}), body: w.body });
      if (res.status === 400 || res.status === 404) { console.warn(`[Gemini] ${meta.feature}：${plan.model} では送れない（${res.status}）ので、元のモデルで送り直します`); res = await routed(input, init); }
    } else {
      const slim = typeof input === "string" ? docThinkBody(meta, body) : null;   // 考える量をへらす（doccap.js）
      res = await routed(input, slim ? { ...init, body: slim } : init);
      if (slim && res.status === 400) { console.warn(`[Gemini] ${meta.model} は考える量の指定を受け付けないので、指定なしで送り直します`); docThinkRefused(meta.model); res = await routed(input, init); }
    }
  } catch (e) { addUsage(meta, null, "", true); throw e; }
  trackResponse(meta, res);
  return res;
};
async function routed(input, init) {
  const url = typeof input === "string" ? input : (input && input.url) || "";
  // 文章だけの処理はGroqへ（失敗したらGeminiに送る）。
  // ただし長い文章（商談の要約など）はGroqの無料枠（1回・1分あたりの量）に入らないので、最初からGeminiに送る。
  if (textViaGroqOn() && typeof input === "string") {
    let b = textOnlyGeminiBody(url, init && init.body);
    if (b) {
      const chars = JSON.stringify(b.contents || []).length + JSON.stringify(b.systemInstruction || b.system_instruction || "").length;
      if (chars > Number(process.env.GROQ_MAX_CHARS || 7000)) { groqSkipped++; b = null; }
    }
    if (b) {
      try { const r = await viaGroq(b); groqCount++; return r; }
      catch (e) { groqFail++; console.warn("[AI] Groqで失敗したのでGeminiに送ります:", e.message); }
    }
  }
  const { main, backup } = keys();
  if (!backup || !main) return typeof input === "string" ? sendWithBusyRetry(input, init) : _fetch(input, init);
  const body = init && init.body;
  const retryable = body == null || typeof body === "string";   // 送り直せる本文だけ（ストリームは送り直せない）
  // 予備に切り替え中なら、最初から予備のキーで送る
  if (Date.now() < useBackupUntil && typeof input === "string" && url.includes(main)) {
    return sendWithBusyRetry(swapKey(url, main, backup), init);
  }
  const res = typeof input === "string" ? await sendWithBusyRetry(input, init) : await _fetch(input, init);
  if (typeof input !== "string" || !url.includes(main) || !retryable) return res;
  if (!(await shouldFailover(res))) return res;
  lastReason = `HTTP ${res.status}`;
  useBackupUntil = Date.now() + HOLD_MS;
  console.warn(`[Gemini] いつものキーで ${res.status} のため、予備のキー（GEMINI_API_KEY_BACKUP）に切り替えます（30分）`);
  return sendWithBusyRetry(swapKey(url, main, backup), init);
}

// 使う人に見せるエラー文：支払い停止（dunning / billing）のときは、技術的な英文ではなく理由がわかる文にする
export function geminiErrorText(status, text) {
  const t = String(text || "");
  // SHOBO 専用キーの未設定（503）・月の上限（429）は、混雑や回数の上限とは別の話。そのままの文で返す
  //   （2026-11-23：キー未設定の 503 まで「混み合って」と出てしまい、画面からは原因の見分けがつかなかった）
  const shobo = t.match(/SHOBO[^"\\]*(?:未設定です|止めています)[^"\\]*/);
  if (shobo) return shobo[0];
  const cap = t.match(/kinbot の AI は、[^"\\]*/); if (cap) return cap[0];
  if (status === 503 || /UNAVAILABLE|high demand|overloaded/i.test(t)) return "AI（Gemini）が混み合っていて、いま処理できませんでした（別のモデルでも試しました）。少し時間をおいてもう一度お試しください。自動の見回りでもやり直します。";
  //   前払いの残高がなくなったとき（402・2026-12-27 に実際に起きた）。何をすれば戻るかが分かる文にする
  if (status === 402 || /prepayment credits/i.test(t)) return "AI（Gemini）の前払いの残高がなくなったため、いま AI の読み取り・作成が使えません。Google AI Studio の請求の画面で残高を足すと戻ります（管理者の方へお伝えください）。";
  if (status === 403 && /dunning|BILLING|billing/i.test(t)) {
    const b = String(process.env.GEMINI_API_KEY_BACKUP || "").trim();
    return "AI（Gemini）の利用料金の支払いが止まっているため、いまAIの読み取り・作成が使えません。管理者が対応中です。少し時間をおいてお試しください。" +
      (b ? "（予備のキーでも止められています。予備のキーが、止まっている請求先とは別のアカウント・プロジェクトで作られているか確認してください）" : "（予備のキー GEMINI_API_KEY_BACKUP がまだ入っていません）");
  }
  if (status === 429) return "AI（Gemini）の利用回数の上限に当たりました。少し時間をおいてお試しください。";
  return `Gemini ${status}: ${t.slice(0, 200)}`;
}
