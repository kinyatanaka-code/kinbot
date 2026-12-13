// mcsizeai.js — かけるリストの「従業員数」「採用人数」のうち、まだ分からない会社を、公式サイトのページを AI（Gemini）に読ませて埋める
//   2026-12-14 田中さん（オーナー）の決定：かけるリストだけ・約1.3万件・合計 約2,700円まで（全件には広げない）。
//
// なぜ作ったか：
//   無料の調べ（server/mcsize.js）は「会社名 従業員数」の Web 検索から始まるが、検索先に止められて1晩に数十社しか進まず、
//   かけるリストの約6,000社が順番待ちのままだった。ここでは検索を使わず、もう分かっている公式サイト（企業調査・リストの元データ）と
//   採用ページ（インテントの巡回が見つけたもの）を直接読み、人数が書かれていそうな所の前後だけを AI に渡して読ませる（1社 約0.2円）。
//
// 決まり：
//   ・AI の答えは「候補」。出どころ（AI）・根拠の文（ページにそのまま書かれた所）・URL・使った額を mc_size.ai に残す（1か所）。
//     入れた値は mc_size の従業員数・採用人数にも入り、出どころは「AI（Gemini）が…読んだ」と書く（人が見て分かるように）。
//   ・根拠の文がページに無い・AI の自信が低い・人数の書き方が決まりに合わない答えは入れない（未確認のまま。理由を残す）。
//     従業員数は、根拠の文を切り口と同じ読み方（mcmodel_band.js の empParse：語や「名」「人」に付いた数だけ）で読んだ数にする。
//   ・正規表現で読めた会社は AI を呼ばない（お金がかからない）。
//   ・夜の窓（21:00〜翌7:00）だけ動く。合計の額が MCCALL_SIZE_AI_CAP_JPY（既定2,700円）、AI に聞いた会社が MCCALL_SIZE_AI_MAX
//     （既定13,000社）に達したら止める。1晩に AI に聞くのは MCCALL_SIZE_AI_NIGHT（既定3,000社）まで。MCCALL_SIZE_AI=0 で止める。
//   ・額は Gemini の答えに付く使用量（usageMetadata）から、SHOBO の数え方（gemini_failover.js と同じ単価の環境変数）で円にする。
//   ・SF には書かない（SF に書くのは、これまでどおり埋める作業で人が答えたときだけ）。
import { dbPool } from "./db.js";
import { inNight, nightSince, regNightJob, onNightTick } from "./mcnight.js";
import { politeGet, pickDeepLink } from "./mcintent_fetch.js";
import { ensureSize, applySize, empFromText, plannedFromText, nameKey } from "./mcsize.js";
import { empParse, empNorm } from "./mcmodel_band.js";

const P = () => dbPool();
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== "" && v != null ? Math.max(lo, Math.min(hi, n)) : d; };
export const aiSizeCfg = (env = process.env) => ({
  on: env.MCCALL_SIZE_AI !== "0" && env.MCCALL_SIZE !== "0",
  capJpy: num(env.MCCALL_SIZE_AI_CAP_JPY, 2700, 0, 2700),     // オーナーの決めた上限を超える値は入れられないようにする
  max: num(env.MCCALL_SIZE_AI_MAX, 13000, 0, 13000),
  night: num(env.MCCALL_SIZE_AI_NIGHT, 3000, 0, 13000),
  conc: num(env.MCCALL_SIZE_AI_CONC, 3, 1, 4),
});
const MAX_MS = 150e3;          // 1社にかける時間の上限（ページの間あけ待ちも入る）
const MARGIN_JPY = 1;          // 1回の AI でかかる額の多めの見込み（上限の手前で止めるため）
const EX_CHARS = 2000;         // AI に渡す抜粋の合計の文字数（1社 約0.2円に収めるため）
//   読み方の版。上げると、前の版で AI に聞かなかった会社（サイトが分からない など）を30日を待たずに見直す（AI に聞いた会社は聞き直さない）
//   2：公式サイトを Bales の行の URL・会社のメールのドメインからも探す（2026-12-14）
export const AI_V = 2;

// ───── 文字の扱い（DB を使わない。dev/mcsizeai_test.mjs で試す） ─────
const nk = (s) => String(s ?? "").normalize("NFKC");
const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
const NON_HTML = /\.(pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|gif|svg|webp|mp4|mp3|csv)(\?|#|$)/i;
function toPage(html, url) {
  const h = String(html || "").slice(0, 800000);
  const text = h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#40;|&lpar;/g, "(").replace(/&#41;|&rpar;/g, ")").replace(/\s+/g, " ").trim();
  const links = []; const re = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(h)) && links.length < 400) { try { links.push({ href: new URL(m[1], url).href, text: m[2].replace(/<[^>]+>/g, "").trim().slice(0, 60) }); } catch {} }
  return { url, text, links };
}
const COMPANY_LINK = /(会社概要|会社案内|企業情報|会社情報|企業概要|about|company|corporate|profile|outline|gaiyou|gaiyo)/i;
const RECRUIT_LINK = /(採用|リクルート|recruit|career|新卒|募集要項|求人)/i;
//   人数が書かれていそうな所の目印。従業員数は「〜数」などの語、採用人数は採用・募集の語
const EMP_KW = /従業員|社員数|職員数|従業者数|スタッフ数|正社員|総人員/g;
const HIRE_KW = /採用予定|募集人数|採用人数|採用実績|採用数|募集予定|入社実績|採用者数|名採用|名募集|名程度採用/g;

// 会社のメールのドメイン → 公式サイトのトップ（info@abc.co.jp → https://abc.co.jp/）。フリーメール・携帯・プロバイダのメールは使わない。
//   webKey（mccall.js）は、うちのドメイン・よくあるサービスのドメインを外す。別の会社のサイトだったときは、読むときに社名が無いので弾かれる
const FREE_MAIL = /^(gmail\.com|googlemail\.com|yahoo\.co\.jp|ymail\.ne\.jp|icloud\.com|me\.com|mac\.com|hotmail\.(com|co\.jp)|outlook\.(com|jp)|live\.(com|jp)|msn\.com|aol\.com|nifty\.com|biglobe\.ne\.jp|ocn\.ne\.jp|so-net\.ne\.jp|docomo\.ne\.jp|ezweb\.ne\.jp|au\.com|softbank\.ne\.jp|i\.softbank\.jp|ybb\.ne\.jp|excite\.co\.jp|zoho\.com|proton\.me|protonmail\.com|plala\.or\.jp|dion\.ne\.jp|odn\.ne\.jp|infoseek\.jp|mail\.goo\.ne\.jp|.*\.(ne\.jp|or\.jp))$/i;
export function mailSite(values, webKey) {
  for (const v of values) {
    const m = String(v || "").trim().toLowerCase().match(/^[^\s@<>]+@([a-z0-9.-]+\.[a-z]{2,})$/);
    if (!m || FREE_MAIL.test(m[1])) continue;
    const h = webKey ? webKey(m[1]) : m[1];
    if (h) return `https://${h}/`;
  }
  return "";
}
// 公式サイトを読む（トップ → 会社概要2枚まで／採用ページ → 募集要項1枚。合わせて5枚まで）。トップは人数を読まない（お知らせの数を拾うため）
export async function readPages(t, need, { get = politeGet, signal } = {}) {
  const pages = []; let tries = 0, top = null;
  const read = async (u) => {
    if (!u || tries >= 5 || (signal && signal.aborted) || NON_HTML.test(u) || pages.some((p) => p.url === u)) return null;
    tries++;
    const r = await get(u, { signal }).catch(() => null);
    if (!r || !r.html) return null;
    const p = toPage(r.html, r.finalUrl || u); pages.push(p); return p;
  };
  const base = String(t.site || "").replace(/\/+$/, "");
  if (base) top = await read(base + "/");
  const same = (l) => top && hostOf(l.href) === hostOf(top.url) && !NON_HTML.test(l.href);
  if (need.emp && base) {
    const cs = [...new Set((top ? top.links : []).filter((l) => same(l) && COMPANY_LINK.test(`${l.href} ${l.text}`)).map((l) => l.href))].slice(0, 2);
    if (!cs.length) cs.push(`${base}/company/`);
    for (const u of cs) await read(u);
  }
  if (need.hires) {
    const ru = t.recruitUrl || ((top ? top.links : []).find((l) => same(l) && RECRUIT_LINK.test(`${l.href} ${l.text}`)) || {}).href || "";
    const rp = await read(ru);
    if (rp) await read(pickDeepLink(rp.url, rp.links));
  }
  return { pages: pages.map((p) => ({ url: p.url, text: p.text, top: p === top })), tries };
}
//   キーワードの前後を切り出す（重なりはまとめる・数字の無い所は捨てる）
function windows(text, re, { before = 30, after = 130, max = 3 } = {}) {
  const s = String(text || ""), out = []; const g = new RegExp(re.source, "g"); let m;
  while ((m = g.exec(s)) && out.length < 20) {
    const a = Math.max(0, m.index - before), b = Math.min(s.length, m.index + m[0].length + after), last = out[out.length - 1];
    if (last && a <= last.b) last.b = Math.max(last.b, b); else out.push({ a, b });
  }
  return out.map((w) => nk(s.slice(w.a, w.b)).replace(/\s+/g, " ").trim()).filter((x) => /[0-9]/.test(x)).slice(0, max);
}
// AI に渡す抜粋：ページごとに番号を付ける。従業員数は会社概要、採用人数は採用ページを先に入れ、合わせて EX_CHARS 字まで
export function excerpts(pages, need) {
  const out = []; let used = 0;
  const add = (p, kind, ws) => {
    for (const w of ws) {
      if (used + w.length > EX_CHARS) return;
      let e = out.find((x) => x.url === p.url);
      if (!e) { e = { i: out.length + 1, url: p.url, parts: [], kinds: new Set() }; out.push(e); }
      if (e.parts.includes(w)) continue;
      e.parts.push(w); e.kinds.add(kind); used += w.length;
    }
  };
  const body = pages.filter((p) => !p.top);
  if (need.emp) for (const p of body) add(p, "emp", windows(p.text, EMP_KW));
  if (need.hires) for (const p of [...body].sort((a, b) => (RECRUIT_LINK.test(b.url) ? 1 : 0) - (RECRUIT_LINK.test(a.url) ? 1 : 0))) add(p, "hires", windows(p.text, HIRE_KW, { max: 4 }));
  return out.map((e) => ({ i: e.i, url: e.url, text: e.parts.join(" … "), kinds: [...e.kinds] }));
}
//   正規表現で読めるものは先に読む（AI を呼ばない）
export function regexPass(ex, need) {
  const r = {};
  if (need.emp) for (const e of ex) { if (!e.kinds.includes("emp")) continue; const n = empFromText(e.text); if (n) { r.emp = { n, quote: (e.text.match(/(?:従業員|社員数|職員数|従業者数)[^。]{0,40}/) || [e.text.slice(0, 40)])[0].slice(0, 60), url: e.url, by: "regex" }; break; } }
  if (need.hires) for (const e of ex) { if (!e.kinds.includes("hires")) continue; const p = plannedFromText(e.text); if (p) { r.hires = { n: p.n, quote: p.text, url: e.url, kind: "採用予定", year: "", by: "regex" }; break; } }
  return r;
}
export function aiSizePrompt(company, ex, need) {
  const what = [need.emp ? "この会社の従業員数" : "", need.hires ? "採用人数（今年か来年の募集・採用予定の人数。無ければ直近の採用実績）" : ""].filter(Boolean).join("と");
  const spec = [need.emp ? `"emp": {"quote": "人数が書かれた所を抜粋からそのまま写す（40字まで）", "src": 抜粋の番号, "sure": true か false} または null` : `"emp": null`,
    need.hires ? `"hires": {"n": 人数, "quote": "人数が書かれた所を抜粋からそのまま写す（40字まで）", "src": 抜粋の番号, "kind": "新卒の募集" か "中途の募集" か "新卒の採用実績" か "採用予定", "year": "2027年卒 など。無ければ空", "sure": true か false} または null` : `"hires": null`];
  return `次は会社「${String(company || "").slice(0, 60)}」の公式サイトから、人数が書かれていそうな所だけを抜き出したものです。
${what}が抜粋にはっきり書かれているときだけ答えてください。推測はしないでください。書かれていなければ null。
決まり：ほかの会社・グループ全体・取引先・お客さまの数は使わない。「若干名」「多数」は null。sure は、この会社の数だとはっきり言えるときだけ true。
JSON だけを返す：{${spec.join(", ")}}
${ex.map((e) => `[${e.i}] ${e.url}\n${e.text}`).join("\n")}`;
}
const KIND = { "新卒の募集": "新卒・募集人数", "中途の募集": "中途・募集人数", "新卒の採用実績": "新卒・採用実績", "採用予定": "採用予定" };
// AI の答えを確かめる。入れてよいものだけを返し、入れないものは理由を書く
export function judgeAi(ans, ex, need) {
  const out = { why: {} };
  const inEx = (q, src) => {
    const qq = empNorm(q); if (qq.length < 3) return null;
    const first = ex.find((e) => e.i === Number(src));
    if (first && empNorm(first.text).includes(qq)) return first;
    return ex.find((e) => empNorm(e.text).includes(qq)) || null;
  };
  const obj = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : null);
  const sure = (o) => o.sure === true || o.sure === "true";
  if (need.emp) {
    const o = obj(ans && ans.emp); let e = null;
    if (!o) out.why.emp = "AI もページに書かれていないと答えた";
    else if (!sure(o)) out.why.emp = "AI の自信が低い";
    else if (!(e = inEx(o.quote, o.src))) out.why.emp = "根拠の文がページに無い";
    else {
      const q = empNorm(o.quote), p = empParse(q);
      if (!p.n || !/[0-9](名|人)|従業員|社員|職員|従業者|スタッフ/.test(q)) out.why.emp = "人数の書き方が決まりに合わない（語や「名」「人」に付いた数でない）";
      else out.emp = { n: p.n, quote: String(o.quote).slice(0, 80), url: e.url, by: "ai" };
    }
  }
  if (need.hires) {
    const o = obj(ans && ans.hires); let e = null; const n = o ? Number(o.n) : NaN;
    if (!o) out.why.hires = "AI もページに書かれていないと答えた";
    else if (!sure(o)) out.why.hires = "AI の自信が低い";
    else if (!(e = inEx(o.quote, o.src))) out.why.hires = "根拠の文がページに無い";
    else {
      const q = empNorm(o.quote);
      const has = Number.isInteger(n) && n >= 1 && n <= 5000 && new RegExp(`(^|[^0-9])${n}(名|人|(名|人)?[～-][0-9]{1,4}(名|人))`).test(q);
      if (!has || !/採用|募集|入社|内定/.test(q)) out.why.hires = "人数の書き方が決まりに合わない（採用・募集の語と「名」「人」の付いた数でない）";
      else out.hires = { n, quote: String(o.quote).slice(0, 80), url: e.url, kind: KIND[o.kind] || "採用予定", year: String(o.year || "").slice(0, 20), by: "ai" };
    }
  }
  return out;
}
// 使った額（円）。SHOBO の数え方と同じ単価（1M トークンあたり USD [入力, 音声, 出力(思考込み)]・AI_USD_JPY）
export function yenOf(um, env = process.env, promptChars = 0) {
  const pr = String(env.SHOBO_GEMINI_PRICE || "0.50,1.00,3.00").split(",").map(Number);
  const p = pr.length === 3 && pr.every((x) => x >= 0) ? pr : [0.5, 1, 3];
  const usdJpy = Number(env.AI_USD_JPY || 150) || 150;
  //   使用量が返らなかったときは多めに見る（文字数＝トークン数・出力は上限いっぱい）
  const inT = um ? Number(um.promptTokenCount) || 0 : promptChars, outT = um ? (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0) : 400;
  return ((inT * p[0] + outT * p[2]) / 1e6) * usdJpy;
}
// Gemini に聞く（SHOBO の呼び出しとして、専用の鍵・モデル・月の上限の数えに乗る）。思考は使わない
export async function askGemini(prompt, { signal } = {}) {
  const { runAsShobo } = await import("./gemini_failover.js");
  const send = (gc) => runAsShobo(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(40000)]) : signal || AbortSignal.timeout(40000),
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 400, temperature: 0, ...gc } }) }));
  let res = await send({ thinkingConfig: { thinkingBudget: 0 } });
  //   モデルによっては思考を0にできず 400 になるので、思考の指定なしで1回だけ聞き直す（思考の分も額に数える）
  //   思考の分は出力の枠を食うので、枠を広げる（使った分だけ額になる）
  if (res.status === 400) res = await send({ maxOutputTokens: 1024 });
  if (!res.ok) return { status: res.status, err: (await res.text().catch(() => "")).slice(0, 200) };
  const j = await res.json();
  const text = (((j.candidates || [])[0] || {}).content || {}).parts?.map((x) => x.text || "").join("") || "";
  let json = null; try { json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch {}
  return { status: 200, json, um: j.usageMetadata || null, model: j.modelVersion || "" };
}

// ───── 1社 ─────
//   budget()：AI に聞いてよいか（上限の手前なら理由を返す）。spend(yen)：聞いた分を足す
export async function aiSizeOne(t, { get = politeGet, ask = askGemini, budget = () => "", spend = () => {}, signal } = {}) {
  const need = { emp: !!t.needEmp, hires: !!t.needHires };
  const at = new Date().toISOString();
  const whyAll = (w) => Object.fromEntries(Object.keys(need).filter((k) => need[k]).map((k) => [k, w]));
  if (!t.site && !(need.hires && t.recruitUrl)) return { ai: { at, v: AI_V, called: false, need, why: whyAll("公式サイトが分からない（読む材料が無い）") } };
  const { pages } = await readPages(t, need, { get, signal });
  const ai = { at, v: AI_V, called: false, need, siteBy: t.siteBy || "", pages: pages.map((p) => p.url).slice(0, 6), why: {} };
  if (!pages.length) return { ai: { ...ai, why: whyAll("公式サイトを読めなかった（つながらない・robots.txt で断られた）") } };
  const k = nameKey(t.company);
  if (k.length < 2 || !pages.some((p) => nameKey(p.text.slice(0, 30000)).includes(k))) return { ai: { ...ai, why: whyAll("ページに社名が無い（別の会社のサイトかもしれない）") } };
  const ex = excerpts(pages, need);
  const got = regexPass(ex, need);
  const left = { emp: need.emp && !got.emp, hires: need.hires && !got.hires };
  const r = { emp: got.emp || null, hires: got.hires || null, ai };
  if (got.emp) ai.emp = got.emp; if (got.hires) ai.hires = got.hires;
  for (const kk of ["emp", "hires"]) if (left[kk] && !ex.some((e) => e.kinds.includes(kk))) { ai.why[kk] = "人数の書かれた所がページに無い"; left[kk] = false; }
  if (!left.emp && !left.hires) return r;
  const stop = budget(); if (stop) return { skip: true, stop };
  const sub = ex.filter((e) => (left.emp && e.kinds.includes("emp")) || (left.hires && e.kinds.includes("hires")));
  const prompt = aiSizePrompt(t.company, sub, left);
  const a = await ask(prompt, { signal }).catch((e) => ({ status: 0, err: String(e && e.message || e).slice(0, 120) }));
  if (a.status === 429) return { skip: true, stop: "SHOBO の Gemini が今月の上限に達した（来月1日に戻る）" };
  if (a.status === 401 || a.status === 403 || a.status === 503) return { skip: true, stop: `AI の鍵が使えない（${a.status}）` };
  if (a.status !== 200) return { skip: true, fail: `AI の呼び出しに失敗（${a.status}）` };
  const yen = yenOf(a.um, process.env, prompt.length); spend(yen);
  Object.assign(ai, { called: true, yen: Math.round(yen * 1000) / 1000, model: a.model || "", tok: a.um ? { in: a.um.promptTokenCount || 0, out: a.um.candidatesTokenCount || 0, think: a.um.thoughtsTokenCount || 0 } : null });
  if (!a.json) { for (const kk of ["emp", "hires"]) if (left[kk]) ai.why[kk] = "AI の答えが読めなかった"; return r; }
  const j = judgeAi(a.json, sub, left);
  if (j.emp) { r.emp = j.emp; ai.emp = j.emp; }
  if (j.hires) { r.hires = j.hires; ai.hires = j.hires; }
  Object.assign(ai.why, j.why);
  return r;
}

// ───── 保存（mc_size の1行に入れる。前に見つかった値は上書きしない） ─────
let _ensured = false;
export async function ensureAi() {
  if (_ensured) return;
  await ensureSize();
  await P().query(`ALTER TABLE mc_size ADD COLUMN IF NOT EXISTS ai JSONB`);
  _ensured = true;
}
export async function saveAi(t, r) {
  await ensureAi();
  await P().query(`INSERT INTO mc_size (ckey, company, ai, at) VALUES ($1,$2,$3,now()) ON CONFLICT (ckey) DO UPDATE SET ai = $3`, [t.ckey, t.company, JSON.stringify(r.ai)]);
  const e = r.emp, h = r.hires, host = (u) => hostOf(u) || "公式サイト";
  if (e) await P().query(`UPDATE mc_size SET emp=$2, emp_text=$3, emp_src=$4, emp_url=$5, emp_at=now() WHERE ckey=$1 AND emp IS NULL`,
    [t.ckey, e.n, `${e.n}名`, (e.by === "ai" ? `AI（Gemini）が公式サイトから読んだ（${host(e.url)}）` : `公式サイト（会社概要）`).slice(0, 80), String(e.url).slice(0, 400)]);
  if (h) await P().query(`UPDATE mc_size SET hires=$2, hires_text=$3, hires_year=$4, hires_kind=$5, hires_src=$6, hires_url=$7, hires_at=now() WHERE ckey=$1 AND hires IS NULL`,
    [t.ckey, h.n, `${h.n}名（${[h.year, h.kind].filter(Boolean).join(" ")}・${h.by === "ai" ? "AI が読んだ" : "公式サイト"}）`.slice(0, 120), h.year || "", h.kind || "", (h.by === "ai" ? `AI（Gemini）が採用ページから読んだ（${host(h.url)}）` : `公式サイトの採用ページ`).slice(0, 80), String(h.url).slice(0, 400)]);
  if (e) await applySize({ ckeys: [t.ckey] });
}

// ───── 選ぶ：かけるリストで、従業員数か採用人数が未確認（自動で調べ中・自動では分からない）の会社。担当のいる会社 → 今日のリスト → そのほか ─────
export async function pickAi(n = 300) {
  await ensureAi();
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow, fillCuts } = await import("./mccuts.js");
  const { siteOfLead } = await import("./mcintent.js");
  await cutsEnsureFlow();
  const ids = await cutsScope();
  const C = new Map(fillCuts().map((c) => [c.k, c.st]));
  if (!C.has("emp") || !C.has("hires")) return [];
  const has = async (tb) => !!(await P().query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [tb])).rows[0].ok;
  const wsite = (await has("mc_cut_web")) ? `(SELECT w.data->>'site' FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey')` : `NULL::text`;
  const rurl = (await has("mc_intent_snap")) ? `(SELECT i.url FROM mc_intent_snap i WHERE i.ckey = c.seg->>'ckey' AND COALESCE(i.fp,'') <> '')` : `NULL::text`;
  const { rowOfLead } = await import("./mcrowlink.js");
  //   元データ（data）は丸ごと運ばず、URL・メールらしい値（「.」を含む短い値）だけを抜く（mcintent.js の巡回と同じ）。Bales から来たリードは Bales の行の値も見る
  const urlish = (x) => `(SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each_text(CASE WHEN jsonb_typeof(${x}) = 'object' THEN ${x} ELSE '{}'::jsonb END) e WHERE e.value ~ '[.]' AND length(e.value) < 300)`;
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '180s'");
    //   選ぶのは n 社だけ（リストの元データ data を全社ぶん Node に運ばないため）
    //   mc_size にもう値がある項目は聞かない（切り口が元の行の読めない値を先に見て未確認になっている会社。AI に聞いても入れないので額のむだになる）
    const r = await cl.query(`SELECT * FROM (SELECT DISTINCT ON (k) * FROM (
        SELECT c.seg->>'ckey' AS k, c.company, c.info, ${urlish("c.data")} AS data,
          CASE WHEN c.src = 'bales' THEN (SELECT ${urlish("b.data")} FROM mochica_bales_rows b WHERE ${rowOfLead("c", "b")} LIMIT 1) END AS bdata, c.research->>'site' AS rsite, c.research->'sources' AS sources, ${wsite} AS wsite, ${rurl} AS rurl,
          ((${C.get("emp")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s2 WHERE s2.ckey = c.seg->>'ckey' AND s2.emp IS NOT NULL)) AS need_emp,
          ((${C.get("hires")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s3 WHERE s3.ckey = c.seg->>'ckey' AND s3.hires IS NOT NULL)) AS need_hires,
          CASE WHEN (${WHO}) IS NOT NULL THEN 0 WHEN c.list_id = 7 THEN 1 ELSE 2 END AS pri, c.id
        FROM mc_call_leads c
        WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2
          AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND s.ai IS NOT NULL
            AND (s.ai->>'called' = 'true' OR ((s.ai->>'at')::timestamptz > now() - interval '30 days' AND COALESCE((s.ai->>'v')::int, 0) >= ${AI_V})))) x
      WHERE need_emp OR need_hires ORDER BY k, pri, id) y ORDER BY pri, id LIMIT $2`, [ids, n]);
    await cl.query("COMMIT");
    const { webKey } = await import("./mccall.js");
    return r.rows.sort((a, b) => a.pri - b.pri || a.id - b.id).slice(0, n).map((x) => {
      const sources = [...(Array.isArray(x.sources) ? x.sources : []), x.wsite].filter(Boolean);
      let site = siteOfLead({ info: x.info || {}, rsite: x.rsite, data: x.data || {}, sources }), siteBy = site ? "元の行・企業調査" : "";
      if (!site && x.bdata) { site = siteOfLead({ info: {}, data: x.bdata }); siteBy = site ? "Bales の行" : ""; }
      if (!site) { site = mailSite([x.info && x.info.email, ...Object.values(x.data || {}), ...Object.values(x.bdata || {})], webKey); siteBy = site ? "会社のメールのドメイン" : ""; }
      return { ckey: x.k, company: x.company, pri: x.pri, needEmp: !!x.need_emp, needHires: !!x.need_hires, recruitUrl: x.rurl || "", site, siteBy };
    });
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}

// ───── 数え（充足率の道具・夜の様子に出す） ─────
export async function sizeAiStats() {
  await ensureAi();
  const c = aiSizeCfg();
  const s = (await P().query(`SELECT count(*)::int AS seen, count(*) FILTER (WHERE ai->>'called' = 'true')::int AS calls,
      COALESCE(sum((ai->>'yen')::numeric), 0)::float AS yen, count(*) FILTER (WHERE ai->>'called' = 'true' AND (ai->>'at')::timestamptz >= $1)::int AS night,
      count(*) FILTER (WHERE ai->'emp'->>'by' = 'ai')::int AS emp_ai, count(*) FILTER (WHERE ai->'emp'->>'by' = 'regex')::int AS emp_regex,
      count(*) FILTER (WHERE ai->'hires'->>'by' = 'ai')::int AS hires_ai, count(*) FILTER (WHERE ai->'hires'->>'by' = 'regex')::int AS hires_regex
    FROM mc_size WHERE ai IS NOT NULL`, [nightSince()])).rows[0];
  const why = (await P().query(`SELECT v.k, v.w, count(*)::int AS n FROM mc_size s, LATERAL (VALUES ('emp', s.ai->'why'->>'emp'), ('hires', s.ai->'why'->>'hires')) v(k, w)
    WHERE s.ai IS NOT NULL AND v.w IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC`)).rows;
  const by = { emp: {}, hires: {} }; for (const r of why) by[r.k][r.w] = r.n;
  return { on: c.on, capJpy: c.capJpy, max: c.max, nightCap: c.night, seen: s.seen, calls: s.calls, yen: Math.round(s.yen * 10) / 10, night: s.night,
    filled: { emp: { ai: s.emp_ai, regex: s.emp_regex }, hires: { ai: s.hires_ai, regex: s.hires_regex } }, notIn: by, stop: _stop || "",
    note: "seen＝見た会社・calls＝AI に聞いた会社・yen＝使った額（円）・filled＝入れた件数（ai＝AI が読んだ・regex＝AI を呼ばずに読めた）・notIn＝入れなかった理由ごとの件数" };
}

// ───── 夜の窓で回す ─────
let _run = 0, _busy = new Set(), _q = [], _pumping = false, _pause = 0, _stop = "", _stopKey = "", _led = null, _fails = 0, _last = null, _deps = {};
async function ledger() {
  const r = (await P().query(`SELECT count(*) FILTER (WHERE ai->>'called' = 'true')::int AS calls, COALESCE(sum((ai->>'yen')::numeric), 0)::float AS yen,
    count(*) FILTER (WHERE ai->>'called' = 'true' AND (ai->>'at')::timestamptz >= $1)::int AS night FROM mc_size WHERE ai IS NOT NULL`, [nightSince()])).rows[0];
  return { calls: r.calls, yen: r.yen, night: r.night, resv: 0, key: nightSince().toISOString() };
}
//   上限の手前か（AI に聞く前に毎回見る）。聞くと決めた会社は、答えが返る前に1社と多めの額（MARGIN_JPY）を先に取っておく（resv）。
//   同時に聞いている会社があっても、合計が上限を超えないようにするため
function overCap() {
  const c = aiSizeCfg();
  if (!_led) return "まだ数えていない";
  if (_led.yen + _led.resv + MARGIN_JPY > c.capJpy) return `合計の額が上限（${c.capJpy.toLocaleString()}円）に達した`;
  if (_led.calls >= c.max) return `AI に聞いた会社が上限（${c.max.toLocaleString()}社）に達した`;
  if (_led.night >= c.night) return `この夜の上限（${c.night.toLocaleString()}社）に達した（続きは次の夜）`;
  return "";
}
const hold = () => { _led.calls++; _led.night++; _led.resv += MARGIN_JPY; };
const unhold = () => { _led.calls--; _led.night--; _led.resv -= MARGIN_JPY; };
async function oneAi(t) {
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), MAX_MS);
  let asking = false;
  try {
    let r;
    try { r = await aiSizeOne(t, { ..._deps, signal: ac.signal, budget: () => { const w = overCap(); if (!w) { asking = true; hold(); } return w; }, spend: (y) => { _led.resv -= MARGIN_JPY; _led.yen += y; asking = false; } }); } catch (e) { if (asking) unhold(); throw e; }
    if (r.skip) {
      if (asking) unhold();
      if (r.stop) { _stop = r.stop; _stopKey = nightSince().toISOString(); _q = []; console.error(`[mcsizeai] 止めました：${r.stop}`); }
      if (r.fail) { console.error(`[mcsizeai] ${t.company}：${r.fail}`); if (++_fails >= 5) { _pause = Date.now() + 10 * 60e3; _fails = 0; } }
      return;
    }
    _fails = 0;
    await saveAi(t, r);
    _last = { company: t.company, at: new Date().toISOString(), emp: r.emp ? r.emp.n : null, hires: r.hires ? r.hires.n : null };
  } finally { clearTimeout(tm); }
}
export async function sizeAiPump() {
  const c = aiSizeCfg();
  if (!c.on || !inNight() || _pumping || Date.now() < _pause || !P()) return;
  const key = nightSince().toISOString();
  //   夜が変わったら、止めた理由（この夜の上限・月の上限など）を外して数え直す（合計の上限は数え直しても超えたまま）
  if (_stopKey && _stopKey !== key) { _stop = ""; _stopKey = ""; }
  if (_stop) return;
  _pumping = true;
  try {
    if (!_led || _led.key !== key) { if (_run > 0) return; _led = await ledger(); }
    let room = c.conc - _run;
    while (room-- > 0) {
      const w = overCap(); if (w) { _stop = w; _stopKey = key; return; }
      if (!_q.length) _q = (await pickAi(300).catch((e) => { console.error("[mcsizeai] 読む会社を選べませんでした（10分休みます）", e.message); _pause = Date.now() + 10 * 60e3; return []; })).filter((x) => !_busy.has(x.ckey));
      const t = _q.shift(); if (!t) return;
      if (_busy.has(t.ckey)) continue;
      _busy.add(t.ckey); _run++;
      oneAi(t).catch((e) => { _pause = Date.now() + 10 * 60e3; console.error("[mcsizeai] 保存できなかったので10分休みます", t.company, e.message); })
        .finally(() => { _busy.delete(t.ckey); _run--; setTimeout(() => sizeAiPump().catch(() => {}), 300); });
    }
  } finally { _pumping = false; }
}
regNightJob("sizeai", "AI で従業員数・採用人数を読む（かけるリストだけ・合計 2,700円まで）", () => {
  const c = aiSizeCfg();
  if (!c.on) return { running: false, note: "止めています（MCCALL_SIZE_AI=0）" };
  const L = _led ? `合計 AI に聞いた ${_led.calls}社・${Math.round(_led.yen)}円／上限 ${c.capJpy.toLocaleString()}円・この夜 ${_led.night}/${c.night}社` : "この夜はまだ数えていない";
  return { running: _run > 0, note: `${L}${_stop ? `・止めた理由：${_stop}` : ""}${_last ? `・最後 ${_last.company}` : ""}` };
});
let _started = false;
export function startSizeAi() {
  if (_started || !aiSizeCfg().on) return; _started = true;
  onNightTick(() => sizeAiPump());
  setTimeout(() => ensureAi().catch((e) => console.error("[mcsizeai] 列を足せませんでした", e.message)), 55e3);
}
// 試験だけで使う（ページの読み・AI を差し替える・止めた理由を外す）
export const _test = { deps(d) { _deps = d || {}; }, reset() { _stop = ""; _stopKey = ""; _led = null; _q = []; _pause = 0; _fails = 0; }, running: () => _run, stop: () => _stop };
