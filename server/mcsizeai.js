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
//   ・公式サイトがどこにも無い会社は、Gemini の Google 検索つき（1回 約2円）で公式サイトを探してから同じように読む（2026-12-14 オーナーの予算の中で）。
//     答えの URL は、検索の根拠（groundingChunks）に出たドメインと同じものだけ使う（AI が作った URL を使わない）。求人・就活サイト・会社の名簿・SNS は使わない。
//     2026-12-15：根拠に出ていない URL も、そのサイト（同じドメイン）のページに社名があれば使う（MCCALL_SIZE_AI_UNGROUNDED=0 で前の決まりに戻す）。
//     前の決まりで捨てた会社は、残してある答えの URL を検索し直さずに確かめる（お金はかからない）。
//     見つけたサイトも、ページに社名が無ければ読まない（今までと同じ）。1社に1回だけ探す（結果は mc_size.ai.search に残し、額の数えに入れる）。
//     検索に使えるのは合計の上限から AI の読みの分（MCCALL_SIZE_AI_SEARCH_KEEP_JPY、既定100円）を引いた額まで・1晩 MCCALL_SIZE_AI_SEARCH_NIGHT 社
//     （既定800社）まで。SHOBO の月の上限の残りが MCCALL_SIZE_AI_SHOBO_KEEP_JPY（既定1,000円）を切ったら探さない（架電画面の AI を止めないため）。
//     MCCALL_SIZE_AI_SEARCH=0 で探さない。2026-12-15 からはオーナーの決定で止めていて、MCCALL_SIZE_AI_SEARCH_RESUME=1 を入れたときだけ探す。今日かける分・手持ち・担当のいる会社・アポ確率の高い会社から先に回す。
import { dbPool } from "./db.js";
import { inNight, nightSince, regNightJob, onNightTick } from "./mcnight.js";
import { politeGet, pickDeepLink } from "./mcintent_fetch.js";
import { ensureSize, applySize, empFromText, plannedFromText, nameKey } from "./mcsize.js";
import { empParse, empNorm } from "./mcmodel_band.js";
import { siteFitsMn, mnSite } from "./mcmnid.js";   // マイナビの問合せ先のメールのドメイン（同じ名前の別の会社のサイトを使わない。2026-12-15）

const P = () => dbPool();
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== "" && v != null ? Math.max(lo, Math.min(hi, n)) : d; };
export const aiSizeCfg = (env = process.env) => ({
  on: env.MCCALL_SIZE_AI !== "0" && env.MCCALL_SIZE !== "0",
  capJpy: num(env.MCCALL_SIZE_AI_CAP_JPY, 2700, 0, 2700),     // オーナーの決めた上限を超える値は入れられないようにする
  max: num(env.MCCALL_SIZE_AI_MAX, 13000, 0, 13000),
  night: num(env.MCCALL_SIZE_AI_NIGHT, 3000, 0, 13000),
  conc: num(env.MCCALL_SIZE_AI_CONC, 3, 1, 4),
  //   Google 検索で公式サイトを探すか。2026-12-15 オーナー「今夜の Gemini 検索は止める」：払い済みの答え（672社）の確かめ直しの結果を見て、
  //   残りの予算の使い道をオーナーが決めるまで止めたままにする。前からある MCCALL_SIZE_AI_SEARCH は本番で 1 や未設定のことがあり、それでは動かないように、
  //   戻すときは新しい MCCALL_SIZE_AI_SEARCH_RESUME=1 を入れる（MCCALL_SIZE_AI_SEARCH=0 なら、こちらがあっても止まる）。AI の読み・確かめ直しは止めない
  search: env.MCCALL_SIZE_AI_SEARCH_RESUME === "1" && env.MCCALL_SIZE_AI_SEARCH !== "0",
  searchHeld: env.MCCALL_SIZE_AI_SEARCH_RESUME !== "1",
  searchNight: num(env.MCCALL_SIZE_AI_SEARCH_NIGHT, 800, 0, 13000),
  searchKeep: num(env.MCCALL_SIZE_AI_SEARCH_KEEP_JPY, 100, 0, 2700),
  shoboKeep: num(env.MCCALL_SIZE_AI_SHOBO_KEEP_JPY, 1000, 0, 1e6),
  //   検索の答えの URL が根拠（groundingChunks）に出ていなくても、そのサイトのページに社名があれば使う（2026-12-15。0 で前の決まりに戻す）
  ungrounded: env.MCCALL_SIZE_AI_UNGROUNDED !== "0",
});
const MAX_MS = 150e3;          // 1社にかける時間の上限（ページの間あけ待ちも入る）
const MARGIN_JPY = 1;          // 1回の AI でかかる額の多めの見込み（上限の手前で止めるため）
const EX_CHARS = 2000;         // AI に渡す抜粋の合計の文字数（1社 約0.2円に収めるため）
const SEARCH_MARGIN_JPY = 5;   // Google 検索つき1回でかかる額の多めの見込み（検索2回ぶん＋読んだ量。上限の手前で止めるため）
//   公式サイトが分からなかった理由（mc_size.ai.why に残す。選び直すかどうかを文で見分けるので、変えるときは pickAi も見る）
export const NOSITE = "公式サイトが分からない（読む材料が無い）";                     // 検索を使っていない（MCCALL_SIZE_AI_SEARCH=0・前の版）。検索を使えるようになったら選び直す
export const NOSITE_NEXT = "公式サイトが分からない（次の夜に Google 検索で探す";          // この夜は探せなかった。次の夜に選び直す（あとに理由が続く）
export const NOSITE_CAP = "公式サイトが分からない（Google 検索に使える額〔合計の上限〕に達した）";   // 選び直さない（上限を上げたら版を上げて見直す）
export const NOSITE_NF = "公式サイトが分からない（Google 検索でも見つからない）";          // 探した。2度は探さない
//   検索の答えの URL が根拠に出ていなかったが、そのサイトのページに社名があったので使った（2026-12-15）
//   なぜ：2026-12-14 の夜、検索した 800社のうち 672社が「答えの URL が根拠に無い」で捨てられ、見つかったのは 72社だけだった。
//   答えの URL が本物かどうかは、根拠に出たかどうかより、そのサイトを開いて社名が書かれているかで確かめるほうが確か（作られた URL は開けないか、社名が無い）
//   検索を止めている間に、充足率の道具と夜の様子に出す文（2026-12-15 オーナーの決定）
export const SEARCH_HELD = "Google 検索はオーナーの決定で止めています（2026-12-15。払い済みの答えの確かめ直しの結果を見て決める。戻すのは MCCALL_SIZE_AI_SEARCH_RESUME=1）";
export const UNGROUNDED_BY ="Gemini の Google 検索（答えの URL。根拠には出ていないが、ページの社名で確かめた）";
//   読み方の版。上げると、前の版で AI に聞かなかった会社（サイトが分からない など）を30日を待たずに見直す（AI に聞いた会社は聞き直さない）
//   2：公式サイトを Bales の行の URL・会社のメールのドメインからも探す（2026-12-14）
export const AI_V = 2;
// 検索の答えの URL が根拠に無いだけで捨てた会社のうち、まだページで確かめていないもの（s＝mc_size）。選ぶ側と数える側で同じ式を使う
const UNG_WAIT = "(COALESCE(s.ai->'search'->>'site', '') = '' AND s.ai->'search'->'cand' IS NULL AND s.ai->'search'->>'why' LIKE '%根拠に無い%')";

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
// ───── Google 検索つきで公式サイトを探す ─────
//   公式サイトとして使わないドメイン（mcintent.js の ownSiteUrl・mccall.js の webKey が外すもの〔求人・就活・SNS・検索・名簿の一部〕に足して、会社の名簿・地図・口コミ・株価）
const NOT_SITE = /(^|\.)(houjin\.info|houjin\.jp|alarmbox\.jp|musubu\.in|jpnumber\.com|telnavi\.jp|i-note\.jp|ekiten\.jp|tabelog\.com|hotpepper\.jp|mapfan\.com|jbplt\.jp|catr\.jp|kaisharesearch\.com|labbase\.jp|stanby\.com|hatarako\.net|careerconnection\.jp|kyujinbox\.com|r-agent\.com|minkabu\.jp|kabutan\.jp|irbank\.net|ullet\.com|buffett-code\.com|tsr-net\.co\.jp|tdb\.co\.jp|google\.com|googleusercontent\.com|vertexaisearch\.cloud\.google\.com|gstatic\.com|wikipedia\.org|weblio\.jp|mapion\.co\.jp|navitime\.co\.jp|jobtalk\.jp|en-hyouban\.com|openwork\.jp|mynavi-agent\.jp|doda\.jp|green-japan\.com)$/i;
const hostKey = (h) => String(h || "").toLowerCase().replace(/^www\d*\./, "").replace(/\.$/, "");
const sameSite = (a, b) => !!a && !!b && (a === b || a.endsWith("." + b) || b.endsWith("." + a));
export function sitePrompt(company, pref = "") {
  return `会社「${String(company || "").slice(0, 60)}」${pref && !/未登録/.test(pref) ? `（${String(pref).slice(0, 8)}）` : ""}の公式サイト（その会社が自分で出しているホームページ）のトップページの URL を、Google 検索で調べてください。
求人サイト・就活サイト・会社の名簿やデータベース・地図・口コミ・SNS・ニュースのページは公式サイトではありません。同じ名前の別の会社のサイトも違います。
見つかったら URL を1つだけ、見つからなければ「なし」とだけ答えてください。説明は書かないでください。`;
}
//   検索の根拠に出たドメイン（groundingChunks の web.title・web.domain・URL）。根拠の URL は Google の転送の URL なので、そのホストは使わない
export function groundHosts(chunks) {
  const out = new Set();
  for (const c of Array.isArray(chunks) ? chunks : []) {
    const w = (c && c.web) || {};
    for (const v of [w.domain, w.title]) { const h = hostKey(v); if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) out.add(h); }
    try { const h = hostKey(new URL(String(w.uri || "")).host); if (h && !/(^|\.)vertexaisearch\.cloud\.google\.com$/.test(h)) out.add(h); } catch {}
  }
  return [...out];
}
//   答えの文から公式サイトのトップを取り出す。検索の根拠に出たドメインと同じサイトのものだけ（AI が作った URL を使わない）。
//   webKey（mccall.js。うちのドメイン・よくあるサービスを外す）と ownSiteUrl（mcintent.js。求人媒体・名簿などを外す）を通ったものだけ
export function siteFromAnswer(text, hosts, { webKey = (h) => h, ownSiteUrl = (u) => u } = {}) {
  const s = String(text || "").normalize("NFKC");
  const cands = [...(s.match(/https?:\/\/[^\s"'<>()「」、。]+/gi) || []), ...(s.match(/(?:^|[^a-z0-9.@/-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[^a-z0-9.-])/gi) || []).map((x) => x.replace(/^[^a-z0-9]+/i, ""))];
  if (!cands.length) return { site: "", why: /なし|見つかりません|見つからない|ありません|不明/.test(s) ? "検索でも見つからないと答えた" : "答えに URL が無い" };
  let seen = "", cand = "";
  for (const raw of cands) {
    let u; try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { continue; }
    const h = hostKey(u.hostname); if (!h || !/\.[a-z]{2,}$/.test(h)) continue;
    if (NOT_SITE.test(h) || !webKey(h) || !ownSiteUrl(`${u.protocol}//${u.host}/`)) { seen = seen || "求人・就活サイト・名簿などで、公式サイトではない"; continue; }
    //   根拠に無い URL は site にしない。ただし求人・名簿でない最初のものを cand（候補）として返す（呼んだ側がページの社名で確かめてから使う）
    if (!hosts.some((g) => sameSite(h, g))) { seen = seen || "答えの URL が検索の根拠に無い（AI が作った URL かもしれない）"; cand = cand || `${u.protocol}//${u.host}/`; continue; }
    return { site: `${u.protocol}//${u.host}/`, why: "" };
  }
  return { site: "", why: seen || "答えに URL が無い", ...(cand ? { cand } : {}) };
}
//   使った額（円）：読んだ量（検索の結果を読んだ分 toolUsePromptTokenCount も入れる）＋ Google 検索1回あたり SHOBO_GEMINI_SEARCH_USD（既定 0.014 USD。SHOBO の数え方と同じ）
//   × 検索した回数（1回の問いで2回検索することがある。少なくとも1回と数える）
export function searchYen(um, queries, env = process.env) {
  const tok = um ? yenOf({ ...um, promptTokenCount: (Number(um.promptTokenCount) || 0) + (Number(um.toolUsePromptTokenCount) || 0) }, env) : yenOf(null, env, 2000);
  const usd = Number(env.SHOBO_GEMINI_SEARCH_USD || 0.014); const usdJpy = Number(env.AI_USD_JPY || 150) || 150;
  return tok + (Number.isFinite(usd) && usd >= 0 ? usd : 0.014) * Math.max(1, Number(queries) || 0) * usdJpy;
}
// Gemini の Google 検索つきで聞く（SHOBO の鍵・モデル・月の上限の数えに乗る）。思考は使わない（できないモデルは思考の指定なしで1回だけ聞き直す）
export async function askSearch(prompt, { signal } = {}) {
  const { runAsShobo } = await import("./gemini_failover.js");
  const send = (gc) => runAsShobo(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : signal || AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ google_search: {} }], generationConfig: { maxOutputTokens: 300, temperature: 0, ...gc } }) }));
  let res = await send({ thinkingConfig: { thinkingBudget: 0 } });
  if (res.status === 400) res = await send({ maxOutputTokens: 1024 });
  if (!res.ok) return { status: res.status, err: (await res.text().catch(() => "")).slice(0, 200) };
  const j = await res.json();
  const c = (j.candidates || [])[0] || {}; const gm = c.groundingMetadata || {};
  return { status: 200, text: ((c.content || {}).parts || []).map((x) => x.text || "").join(""), chunks: gm.groundingChunks || [], queries: Array.isArray(gm.webSearchQueries) ? gm.webSearchQueries : [], um: j.usageMetadata || null, model: j.modelVersion || "" };
}
//   根拠の URL（Google の転送の URL）の行き先のホスト。答えのドメインが根拠の題名に無いときだけ、3つまで確かめる
export async function resolveGrounding(uri, { signal } = {}) {
  try {
    if (!/^https:\/\/vertexaisearch\.cloud\.google\.com\//.test(String(uri || ""))) return "";
    const r = await fetch(uri, { method: "HEAD", redirect: "manual", signal: signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
    const loc = r.headers.get("location") || ""; try { await r.body?.cancel(); } catch {}
    return loc ? hostKey(new URL(loc).host) : "";
  } catch { return ""; }
}
//   1社ぶん：検索して、答えを確かめる。返り値 { status, site, why, yen, queries, hosts, model }
export async function findSite(t, { search = askSearch, resolve = resolveGrounding, signal, keys = null } = {}) {
  const a = await search(sitePrompt(t.company, t.pref), { signal }).catch((e) => ({ status: 0, err: String(e && e.message || e).slice(0, 120) }));
  if (a.status !== 200) return { status: a.status, err: a.err || "" };
  const qs = Array.isArray(a.queries) ? a.queries : [];
  //   額が数えられない答えの形でも、払った分は多めの見込み（予約と同じ額）で数える（上限を超えない側に倒す）
  let yen = SEARCH_MARGIN_JPY;
  try { yen = searchYen(a.um, qs.length); } catch {}
  let hosts = [], r;
  //   検索はもう払っているので、ここから先で失敗しても「探した（見つからない）」として返す（額を数えから漏らさない・2度探さない）
  try {
    hosts = groundHosts(a.chunks);
    const K = keys || (await siteKeys());
    r = siteFromAnswer(a.text, hosts, K);
    if (!r.site && /根拠に無い/.test(r.why)) {
      //   根拠の題名がドメインでないこともあるので、転送の行き先を見て足す
      for (const c of (a.chunks || []).slice(0, 3)) { const h = await resolve(c && c.web && c.web.uri, { signal }); if (h) hosts = [...new Set([...hosts, h])]; }
      r = siteFromAnswer(a.text, hosts, K);
    }
  } catch (e) { r = { site: "", why: `答えを確かめられなかった（${String(e && e.message || e).slice(0, 60)}）` }; }
  //   chunks＝根拠の数（0 なら、検索の根拠が1つも返らなかった＝どんな答えも「根拠に無い」になる。あとで原因を見分けるために残す）
  return { status: 200, site: r.site, why: r.why, cand: r.cand || "", yen, queries: qs.map((q) => String(q).slice(0, 80)).slice(0, 3), hosts: hosts.slice(0, 5), chunks: Array.isArray(a.chunks) ? a.chunks.length : 0, model: a.model || "", answer: String(a.text || "").slice(0, 120) };
}
let _keys = null;
async function siteKeys() {
  if (_keys) return _keys;
  const [{ webKey }, { ownSiteUrl }] = await Promise.all([import("./mccall.js"), import("./mcintent.js")]);
  return (_keys = { webKey, ownSiteUrl });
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
//   searchBudget()：Google 検索で公式サイトを探してよいか（"" ＝よい／{ why } ＝探さない理由／{ stop } ＝この夜は全部止める）。searchSpend(yen)：探した分（失敗は null）
export async function aiSizeOne(t, { get = politeGet, ask = askGemini, budget = () => "", spend = () => {}, signal,
  search = askSearch, resolve = resolveGrounding, searchBudget = () => ({ why: NOSITE }), searchSpend = () => {}, onSearch = async () => {},
  ungrounded = aiSizeCfg().ungrounded, keys = null } = {}) {
  const need = { emp: !!t.needEmp, hires: !!t.needHires };
  const at = new Date().toISOString();
  const whyAll = (w) => Object.fromEntries(Object.keys(need).filter((k) => need[k]).map((k) => [k, w]));
  let site = t.site || "", siteBy = t.siteBy || "", noSite = NOSITE, sr = t.search || null;   // sr＝前に探した結果（持ち越す。2度は探さない・額の数えから消さない）
  let cand = "";   // 検索の答えの URL のうち、根拠に出ていなかったもの（ページの社名で確かめてから使う）
  //   マイナビの問合せ先のメールのドメインと合うか（分からなければ合う）。合わない検索の結果は、同じ名前の別の会社のサイトかもしれないので使わない（2026-12-15）
  const mnFit = (u) => siteFitsMn(u, t.mnDomains || []);
  const MN_OTHER = "Google 検索で見つけたサイトのドメインがマイナビの問合せ先のメールと違う（同じ名前の別の会社かもしれない）";
  if (!site && sr && sr.site && mnFit(sr.site)) { site = sr.site; siteBy = sr.ungrounded ? UNGROUNDED_BY : "Gemini の Google 検索"; }
  const wantSite = need.emp || (need.hires && !t.recruitUrl);
  //   2度は探さない。答えの URL が根拠に無かっただけの会社は、残してある答え（もう払った分）からその URL を取り出す（検索し直さないので、お金はかからない）。
  //   取り出したかどうかは sr.cand（空の文＝取り出せなかった）に、確かめたかどうかは sr.candOk に残す。公式サイトがほかから分かった会社にも印は付ける
  //   （印が無いまま保存すると、選ぶ式 pickAi の recheck が同じ会社を選び直し続けるため）
  if (sr && !sr.site && ungrounded && sr.cand == null && /根拠に無い/.test(String(sr.why || ""))) {
    let c = ""; try { c = siteFromAnswer(sr.answer, [], keys || (await siteKeys())).cand || ""; } catch {}
    sr = { ...sr, cand: c };
  }
  //   候補がマイナビのドメインと合わなければ、確かめた（使えない）印を付ける（付けないと選び直し続ける）
  if (sr && !sr.site && sr.cand && sr.candOk == null && !mnFit(sr.cand)) { sr = { ...sr, candOk: false }; noSite = MN_OTHER; }
  //   まだ確かめていない候補を公式サイトとして読む（検索のあと AI の読みが止まって保存し直した会社もここに来る）
  if (!site && sr && !sr.site && ungrounded && sr.cand && sr.candOk == null && wantSite) { cand = sr.cand; site = cand; siteBy = UNGROUNDED_BY; }
  if (!site && wantSite) {
    if (sr) noSite = (sr.site && !mnFit(sr.site)) || noSite === MN_OTHER ? MN_OTHER : NOSITE_NF;
    else {
      const sb = await searchBudget();
      if (sb && sb.stop) return { skip: true, stop: sb.stop };
      if (sb) noSite = sb.why || NOSITE;
      else {
        let f;
        try { f = await findSite(t, { search, resolve, signal }); } catch (e) { searchSpend(null); throw e; }
        if (f.status !== 200) {
          searchSpend(null);
          if (f.status === 429) return { skip: true, stop: "SHOBO の Gemini が今月の上限に達した（来月1日に戻る）" };
          if (f.status === 401 || f.status === 403 || f.status === 503) return { skip: true, stop: `AI の鍵が使えない（${f.status}）` };
          if (f.status === 400) return { skip: true, stop: "Google 検索つきが使えない（400。モデルが検索に対応していないかもしれない）" };
          return { skip: true, fail: `Google 検索つきの呼び出しに失敗（${f.status}）` };
        }
        searchSpend(f.yen);
        //   cand は、根拠に無い URL を使う決まり（ungrounded）のときだけ残す（使わない決まりのときは残さず、あとで使うようにしたときに答えから確かめ直せるように）
        sr = { at, site: f.site, why: f.why, yen: Math.round(f.yen * 1000) / 1000, q: f.queries, hosts: f.hosts, chunks: f.chunks, model: f.model, answer: f.answer, ...(ungrounded && !f.site && f.cand ? { cand: f.cand } : {}) };
        //   探した結果はすぐ残す（このあと AI の読みが上限・鍵・失敗で止まっても、額が数えに残り、次に選んだときも探し直さない）
        await onSearch(sr);
        if (f.site && mnFit(f.site)) { site = f.site; siteBy = "Gemini の Google 検索"; }
        else if (f.site) noSite = MN_OTHER;
        else if (sr.cand && mnFit(sr.cand)) { cand = sr.cand; site = cand; siteBy = UNGROUNDED_BY; }
        else if (sr.cand) { sr.candOk = false; noSite = MN_OTHER; }
        else noSite = NOSITE_NF;
      }
    }
  }
  const S = sr ? { search: sr } : {};
  if (!site && !(need.hires && t.recruitUrl)) return { ai: { at, v: AI_V, called: false, need, ...S, why: whyAll(noSite) } };
  const { pages } = await readPages({ ...t, site }, need, { get, signal });
  const ai = { at, v: AI_V, called: false, need, siteBy, ...S, pages: pages.map((p) => p.url).slice(0, 6), why: {} };
  //   根拠に無い URL は、そのサイト（同じドメイン）のページに社名があるときだけ使う（採用ページなどほかのサイトの社名では確かめたことにしない）
  if (cand) sr.candOk = false;
  if (!pages.length) return { ai: { ...ai, why: whyAll("公式サイトを読めなかった（つながらない・robots.txt で断られた）") } };
  const k = nameKey(t.company);
  const own = cand ? pages.filter((p) => sameSite(hostKey(hostOf(p.url)), hostKey(hostOf(cand)))) : pages;
  if (k.length < 2 || !own.some((p) => nameKey(p.text.slice(0, 30000)).includes(k))) return { ai: { ...ai, why: whyAll("ページに社名が無い（別の会社のサイトかもしれない）") } };
  //   社名で確かめられた：見つけた公式サイトとして残す（次に選んだときも、このサイトを使う。why は元の理由のまま残す）
  if (cand) Object.assign(sr, { candOk: true, site: cand, ungrounded: true });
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
//   探した結果だけを先に残す。読み終わっていないので版（v）は0にして、次に選び直されるようにする（読み終われば saveAi が全体を書き直す）
export async function saveSearch(t, sr) {
  await ensureAi();
  await P().query(`INSERT INTO mc_size (ckey, company, ai, at) VALUES ($1,$2,$3,now())
    ON CONFLICT (ckey) DO UPDATE SET ai = jsonb_set(jsonb_set(COALESCE(mc_size.ai, '{}'::jsonb), '{search}', $4::jsonb), '{v}', '0'::jsonb)`,
    [t.ckey, t.company, JSON.stringify({ at: sr.at, v: 0, called: false, search: sr, why: {} }), JSON.stringify(sr)]);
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

// 今日かける分（いちばん新しい日の今日の分）と手持ちの会社の鍵。夜は次の朝の今日の分がまだ無いので、いちばん新しい日の分を使う
//   （かけ終わっていない会社は手持ちに残り、次の朝の今日の分にも入る）。表が無い環境では空
async function callSoon() {
  try {
    const d = (await P().query(`SELECT max(day) AS d FROM mochica_bales_today WHERE right(owner_key, 1) <> '|'`)).rows[0];
    const { priorityCkeys } = await import("./mcintent.js");
    const m = await priorityCkeys(...(d && d.d ? [d.d] : []));
    const today = [], hold = []; for (const [k, v] of m) (v === 2 ? today : hold).push(k);
    return { today, hold };
  } catch { return { today: [], hold: [] }; }
}
// ───── 選ぶ：かけるリストで、従業員数か採用人数が未確認（自動で調べ中・自動では分からない）の会社 ─────
//   並び（2026-12-14 福井さん「今日かける分・アポ確率の高いリードから先に」）：今日かける分 → 手持ち → 担当のいる会社 → 今日のリスト（7） → そのほか、
//   同じ段の中はアポ確率（apo_p）の高い順。Google 検索で公式サイトを探す額に限りがあるので、かける見込みの高い会社から使う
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
  //   前の版で「公式サイトが分からない」とした会社は、Google 検索で探せるようになったら選び直す（まだ探していない会社だけ）。
  //   「次の夜に探す」とした会社は、次の夜（この夜が始まる前に見た会社）から選び直す
  const cfg = aiSizeCfg();
  //   理由の無い項目（入った項目・聞かなかった項目）は空の文として比べる（NULL のままだと式全体が NULL になり、見た会社を選び直してしまう）
  const NS = (op) => `(COALESCE(s.ai->'why'->>'emp', '') ${op} OR COALESCE(s.ai->'why'->>'hires', '') ${op})`;
  //   $8＝検索を使うか（使わないときも $5〜$7 を式に残す。使わない引数があると DB に断られるため）
  const retry = `COALESCE($8::boolean AND s.ai->'search' IS NULL AND (${NS("= $6::text")} OR (${NS("LIKE $7::text")} AND (s.ai->>'at')::timestamptz < $5::timestamptz)), false)`;
  //   $9＝根拠に無い URL を使うか。検索の答えの URL が根拠に無いだけで捨てた会社（まだ確かめていない＝cand が無い）を選び直す。
  //   検索はし直さず、残してある答えの URL のページを社名で確かめる（aiSizeOne）。検索を止めていても選ぶ（お金がかからないため）
  const recheck = `COALESCE($9::boolean AND ${UNG_WAIT}, false)`;
  const soon = await callSoon();   // つなぎを持つ前に読む（持ったまま別のつなぎで読むと、つなぎを使い切ったときに止まる）
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '180s'");
    //   選ぶのは n 社だけ（リストの元データ data を全社ぶん Node に運ばないため）
    //   mc_size にもう値がある項目は聞かない（切り口が元の行の読めない値を先に見て未確認になっている会社。AI に聞いても入れないので額のむだになる）
    const r = await cl.query(`SELECT * FROM (SELECT DISTINCT ON (k) * FROM (
        SELECT c.seg->>'ckey' AS k, c.company, c.info, ${urlish("c.data")} AS data, NULLIF(c.seg->>'pref','') AS pref, c.apo_p AS ap,
          (SELECT s4.ai->'search' FROM mc_size s4 WHERE s4.ckey = c.seg->>'ckey') AS search,
          (SELECT m.data->'mailDomains' FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey' AND m.data->>'status' = 'listed') AS mn_doms,
          CASE WHEN c.src = 'bales' THEN (SELECT ${urlish("b.data")} FROM mochica_bales_rows b WHERE ${rowOfLead("c", "b")} LIMIT 1) END AS bdata, c.research->>'site' AS rsite, c.research->'sources' AS sources, ${wsite} AS wsite, ${rurl} AS rurl,
          ((${C.get("emp")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s2 WHERE s2.ckey = c.seg->>'ckey' AND s2.emp IS NOT NULL)) AS need_emp,
          ((${C.get("hires")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s3 WHERE s3.ckey = c.seg->>'ckey' AND s3.hires IS NOT NULL)) AS need_hires,
          CASE WHEN c.seg->>'ckey' = ANY($3::text[]) THEN 0 WHEN c.seg->>'ckey' = ANY($4::text[]) THEN 1 WHEN (${WHO}) IS NOT NULL THEN 2 WHEN c.list_id = 7 THEN 3 ELSE 4 END AS pri, c.id
        FROM mc_call_leads c
        WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2
          AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND s.ai IS NOT NULL
            AND (s.ai->>'called' = 'true' OR ((s.ai->>'at')::timestamptz > now() - interval '30 days' AND COALESCE((s.ai->>'v')::int, 0) >= ${AI_V} AND NOT (${retry} OR ${recheck}))))) x
      WHERE need_emp OR need_hires ORDER BY k, pri, ap DESC NULLS LAST, id) y ORDER BY pri, ap DESC NULLS LAST, id LIMIT $2`,
      [ids, n, soon.today, soon.hold, nightSince().toISOString(), NOSITE, NOSITE_NEXT + "%", !!cfg.search, !!cfg.ungrounded]);
    await cl.query("COMMIT");
    const { webKey } = await import("./mccall.js");
    const apo = (x) => (x.ap == null ? -1 : Number(x.ap));
    return r.rows.sort((a, b) => a.pri - b.pri || apo(b) - apo(a) || a.id - b.id).slice(0, n).map((x) => {
      //   マイナビの問合せ先のメールのドメイン（分かっている会社だけ）。企業調査・Web 調べ・Google 検索が見つけたサイト（検索で見つけたもの）は、
      //   このドメインと違えば同じ名前の別の会社のサイトかもしれないので使わない。リードの元の行の Web・メールは、そのリード自身の手がかりなのでそのまま使う
      const mnd = Array.isArray(x.mn_doms) ? x.mn_doms : [];
      const fit = (u) => siteFitsMn(u, mnd);
      const sources = [...(Array.isArray(x.sources) ? x.sources : []), x.wsite].filter((u) => u && fit(u));
      let site = siteOfLead({ info: x.info || {}, rsite: fit(x.rsite) ? x.rsite : "", data: x.data || {}, sources }), siteBy = site ? "元の行・企業調査" : "";
      if (!site && x.bdata) { site = siteOfLead({ info: {}, data: x.bdata }); siteBy = site ? "Bales の行" : ""; }
      if (!site) { site = mailSite([x.info && x.info.email, ...Object.values(x.data || {}), ...Object.values(x.bdata || {})], webKey); siteBy = site ? "会社のメールのドメイン" : ""; }
      //   マイナビの問合せ先のメールのドメイン（Google 検索で探す前に。探す額もかからない）
      if (!site && mnSite(mnd)) { site = mnSite(mnd); siteBy = "マイナビの問合せ先のメールのドメイン"; }
      //   前に Google 検索で見つけた公式サイト（探すのは1社に1回だけ）
      const search = x.search && typeof x.search === "object" ? x.search : null;
      if (!site && search && search.site && fit(search.site)) { site = search.site; siteBy = search.ungrounded ? UNGROUNDED_BY : "Gemini の Google 検索"; }
      return { mnDomains: mnd, ckey: x.k, company: x.company, pref: x.pref || "", pri: x.pri, apo: x.ap == null ? null : Number(x.ap), needEmp: !!x.need_emp, needHires: !!x.need_hires, recruitUrl: x.rurl || "", site, siteBy, search };
    });
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}

// ───── 数え（充足率の道具・夜の様子に出す） ─────
//   確かめ直しの残りのうち、いま選べる会社（2026-12-25 オーナー）。前は mc_size の全体を数えていたので、かけるリストの外の会社・もう値が入った会社・
//   AI に聞き済みの会社まで「残り」に出て、何晩たっても減らなかった。pickAi と同じ条件（かけるリスト・未確認の項目がある・まだ聞いていない）で数える
async function recheckNow() {
  const ks = (await P().query(`SELECT s.ckey FROM mc_size s WHERE s.ai IS NOT NULL AND COALESCE(s.ai->>'called','') <> 'true' AND ${UNG_WAIT}`)).rows.map((r) => r.ckey);
  if (!ks.length) return 0;
  const { cutsScope, BASE, callableSql, cutsEnsureFlow, fillCuts } = await import("./mccuts.js");
  await cutsEnsureFlow();
  const ids = await cutsScope(); const C = new Map(fillCuts().map((c) => [c.k, c.st]));
  if (!C.has("emp") || !C.has("hires")) return null;
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '60s'");
    const r = await cl.query(`SELECT count(DISTINCT c.seg->>'ckey')::int AS n FROM mc_call_leads c
      WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2 AND c.seg->>'ckey' = ANY($2::text[])
        AND (((${C.get("emp")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s2 WHERE s2.ckey = c.seg->>'ckey' AND s2.emp IS NOT NULL))
          OR ((${C.get("hires")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s3 WHERE s3.ckey = c.seg->>'ckey' AND s3.hires IS NOT NULL)))`, [ids, ks]);
    await cl.query("COMMIT"); return r.rows[0].n;
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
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
  //   Google 検索で公式サイトを探した分（2026-12-14）。left＝まだ探していない「公式サイトが分からない」会社（見た会社の分＋まだ見ていない会社の見込み）と、探し切るのにかかる額の見込み
  const x = (await P().query(`SELECT count(*) FILTER (WHERE ai->'search' IS NOT NULL)::int AS n, count(*) FILTER (WHERE COALESCE(ai->'search'->>'site','') <> '')::int AS found,
      COALESCE(sum((ai->'search'->>'yen')::numeric), 0)::float AS yen, count(*) FILTER (WHERE (ai->'search'->>'at')::timestamptz >= $1)::int AS night,
      count(*) FILTER (WHERE COALESCE(ai->'search'->>'site','') <> '' AND (ai->'emp' IS NOT NULL OR ai->'hires' IS NOT NULL))::int AS filled,
      count(*) FILTER (WHERE COALESCE(ai->'search'->>'site','') <> '' AND ai->'emp' IS NOT NULL)::int AS filled_emp,
      count(*) FILTER (WHERE COALESCE(ai->'search'->>'site','') <> '' AND ai->'hires' IS NOT NULL)::int AS filled_hires,
      count(*) FILTER (WHERE ai->'search' IS NULL AND (ai->'why'->>'emp' LIKE '公式サイトが分からない（%' OR ai->'why'->>'hires' LIKE '公式サイトが分からない（%'))::int AS left_known,
      count(*) FILTER (WHERE ai->'search' IS NOT NULL OR ai->'why'->>'emp' LIKE '公式サイトが分からない（%' OR ai->'why'->>'hires' LIKE '公式サイトが分からない（%')::int AS nosite_all,
      count(*) FILTER (WHERE ai->'search' ? 'candOk')::int AS ung_tried, count(*) FILTER (WHERE ai->'search'->>'ungrounded' = 'true')::int AS ung_ok,
      count(*) FILTER (WHERE ai->'search'->>'ungrounded' = 'true' AND (ai->'emp' IS NOT NULL OR ai->'hires' IS NOT NULL))::int AS ung_filled,
      count(*) FILTER (WHERE ${UNG_WAIT})::int AS ung_left,
      count(*) FILTER (WHERE ai->'search'->>'chunks' = '0')::int AS no_chunks
    FROM mc_size s WHERE ai IS NOT NULL`, [nightSince()])).rows[0];
  const nf = (await P().query(`SELECT ai->'search'->>'why' AS w, count(*)::int AS n FROM mc_size WHERE ai->'search' IS NOT NULL AND COALESCE(ai->'search'->>'site','') = '' GROUP BY 1 ORDER BY 2 DESC`)).rows;
  //   「答えの URL が根拠に無い」の中身（2026-12-15）：根拠のドメイン（hosts）が1つも無かった数・検索の問い（q）が1つも無かった数と、新しい順の見本5件。
  //   hosts が空なら、検索の根拠が返っていない（どんな答えも「根拠に無い」になる）。q も空なら、AI が検索せずに答えている
  const alen = (x) => `CASE WHEN jsonb_typeof(${x}) = 'array' THEN jsonb_array_length(${x}) ELSE 0 END`;
  const ug = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ${alen("ai->'search'->'hosts'")} = 0)::int AS no_hosts,
      count(*) FILTER (WHERE ${alen("ai->'search'->'q'")} = 0)::int AS no_q
    FROM mc_size WHERE ai->'search'->>'why' LIKE '%根拠に無い%'`)).rows[0];
  const ugs = (await P().query(`SELECT company, ai->'search'->>'answer' AS answer, ai->'search'->'hosts' AS hosts, ai->'search'->'q' AS q, ai->'search'->>'model' AS model
    FROM mc_size WHERE ai->'search'->>'why' LIKE '%根拠に無い%' ORDER BY ai->'search'->>'at' DESC LIMIT 5`)).rows;
  //   日ごとの検索の数と額（2026-12-25 オーナー「止めている間に額が増えた理由を確かめて」）。止めたあとの日に数があれば、その日に検索が走っている
  const days = (await P().query(`SELECT to_char((ai->'search'->>'at')::timestamptz AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS day, count(*)::int AS n, COALESCE(sum((ai->'search'->>'yen')::numeric), 0)::float AS yen
    FROM mc_size WHERE ai->'search' IS NOT NULL GROUP BY 1 ORDER BY 1 DESC NULLS LAST LIMIT 40`)).rows.map((r) => ({ day: r.day || "（時刻なし）", n: r.n, yen: Math.round(r.yen * 10) / 10 }));
  const ungNow = c.ungrounded ? await recheckNow().catch((e) => { console.warn("[mcsizeai] 確かめ直しの残りを数えられませんでした", e.message); return null; }) : 0;
  const unseen = await unseenCount().catch(() => null);
  const per = x.n ? x.yen / x.n : 2.2;   // 1社あたりの額（まだ探していなければ見込みの約2.2円）
  const leftEst = x.left_known + (unseen != null && s.seen ? Math.round((unseen * x.nosite_all) / s.seen) : 0);
  const sh = await shoboNow();
  //   held＝オーナーの決定で止めている理由（2026-12-15。戻したら空）
  const search = { on: c.on && c.search, held: c.searchHeld ? SEARCH_HELD : "", n: x.n, found: x.found, filled: { any: x.filled, emp: x.filled_emp, hires: x.filled_hires }, yen: Math.round(x.yen * 10) / 10, night: x.night,
    nightCap: c.searchNight, keepJpy: c.searchKeep, perJpy: Math.round(per * 100) / 100, notFound: Object.fromEntries(nf.map((r) => [r.w || "（理由なし）", r.n])),
    left: { known: x.left_known, unseen, est: leftEst, estJpy: Math.round(leftEst * per) },
    //   根拠に無い URL をページの社名で確かめた分（2026-12-15）。tried＝確かめた会社・ok＝社名があって使った・filled＝そのサイトで入った・left＝まだ確かめていない会社のうち、いま選べる会社（かけるリストで未確認。数えられなければ null）・
    //   outside＝まだ確かめていないが、かけるリストの外・もう値がある・AI に聞き済みのどれかで選ばない会社
    //   noChunks＝検索の根拠が1つも返らなかった答えの数（数え始めたのは 2026-12-15 から）
    ungrounded: { on: c.ungrounded, tried: x.ung_tried, ok: x.ung_ok, filled: x.ung_filled, left: ungNow, outside: ungNow == null ? null : Math.max(0, x.ung_left - ungNow) }, noChunks: x.no_chunks, days,
    notGrounded: { n: ug.n, noHosts: ug.no_hosts, noQueries: ug.no_q, samples: ugs.map((r) => ({ company: r.company, answer: r.answer || "", hosts: r.hosts || [], q: r.q || [], model: r.model || "" })) },
    shobo: sh ? { month: sh.month, spentJpy: sh.spentJpy, limitJpy: sh.limitJpy, keepJpy: c.shoboKeep } : null,
    note: "n＝Google 検索で探した会社・found＝公式サイトが見つかった・filled＝見つけたサイトで従業員数か採用人数が入った・yen＝検索に使った額（合計の yen に含む）・left.known＝見た会社のうち、公式サイトが分からずまだ探していない会社・left.unseen＝まだ見ていない会社・left.est＝探す必要がありそうな会社の見込み・left.estJpy＝その額の見込み" };
  return { on: c.on, capJpy: c.capJpy, max: c.max, nightCap: c.night, seen: s.seen, calls: s.calls, yen: Math.round((s.yen + x.yen) * 10) / 10, aiYen: Math.round(s.yen * 10) / 10, night: s.night,
    filled: { emp: { ai: s.emp_ai, regex: s.emp_regex }, hires: { ai: s.hires_ai, regex: s.hires_regex } }, notIn: by, search, stop: _stop || "",
    note: "seen＝見た会社・calls＝AI に聞いた会社・yen＝使った額（円。AI の読み aiYen と Google 検索 search.yen の合計。上限 capJpy はこの合計で見る）・filled＝入れた件数（ai＝AI が読んだ・regex＝AI を呼ばずに読めた）・notIn＝入れなかった理由ごとの件数" };
}
//   かけるリストで従業員数か採用人数が未確認なのに、まだこの列が見ていない会社の数（数えに使うだけ。30分覚える）
let _unseen = null;
async function unseenCount() {
  if (_unseen && Date.now() - _unseen.at < 30 * 60e3) return _unseen.n;
  const { cutsScope, BASE, callableSql, cutsEnsureFlow, fillCuts } = await import("./mccuts.js");
  await cutsEnsureFlow();
  const ids = await cutsScope(); const C = new Map(fillCuts().map((c) => [c.k, c.st]));
  if (!C.has("emp") || !C.has("hires")) return null;
  const cl = await P().connect();
  try {
    await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); await cl.query("SET LOCAL statement_timeout = '120s'");
    const r = await cl.query(`SELECT count(DISTINCT c.seg->>'ckey')::int AS n FROM mc_call_leads c
      WHERE ${[...BASE, callableSql()].join(" AND ")} AND length(COALESCE(c.seg->>'ckey','')) >= 2
        AND NOT EXISTS (SELECT 1 FROM mc_size s WHERE s.ckey = c.seg->>'ckey' AND s.ai IS NOT NULL)
        AND (((${C.get("emp")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s2 WHERE s2.ckey = c.seg->>'ckey' AND s2.emp IS NOT NULL))
          OR ((${C.get("hires")}) IN ('a','u') AND NOT EXISTS (SELECT 1 FROM mc_size s3 WHERE s3.ckey = c.seg->>'ckey' AND s3.hires IS NOT NULL)))`, [ids]);
    await cl.query("COMMIT");
    _unseen = { at: Date.now(), n: r.rows[0].n }; return _unseen.n;
  } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
//   SHOBO の今月の AI の使用額（gemini_failover.js が数えている。鍵が無ければ null）
async function shoboNow() {
  try { const { shoboGeminiStatus } = await import("./gemini_failover.js"); const s = shoboGeminiStatus(); return s && s.configured ? s : null; } catch { return null; }
}

// ───── 夜の窓で回す ─────
let _run = 0, _busy = new Set(), _q = [], _pumping = false, _pause = 0, _stop = "", _stopKey = "", _led = null, _fails = 0, _last = null, _deps = {};
async function ledger() {
  //   額は AI の読み（ai.yen）と Google 検索（ai.search.yen）の合計。検索の結果は会社を見直しても持ち越すので、額の数えから消えない
  const r = (await P().query(`SELECT count(*) FILTER (WHERE ai->>'called' = 'true')::int AS calls,
    (COALESCE(sum((ai->>'yen')::numeric), 0) + COALESCE(sum((ai->'search'->>'yen')::numeric), 0))::float AS yen,
    count(*) FILTER (WHERE ai->>'called' = 'true' AND (ai->>'at')::timestamptz >= $1)::int AS night,
    count(*) FILTER (WHERE (ai->'search'->>'at')::timestamptz >= $1)::int AS snight FROM mc_size WHERE ai IS NOT NULL`, [nightSince()])).rows[0];
  return { calls: r.calls, yen: r.yen, night: r.night, snight: r.snight, resv: 0, key: nightSince().toISOString() };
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
//   Google 検索で探してよいか（"" ＝よい／{ why }＝探さない理由。会社の理由として残る）。sh＝SHOBO の今月の使用額（先に読んでおき、ここは待たずに決める＝同時に来ても上限を超えない）
export function searchGate(sh, c = aiSizeCfg(), L = _led) {
  if (!c.search) return { why: NOSITE };
  if (!L) return { why: `${NOSITE_NEXT}：まだ数えていない）` };
  if (L.yen + L.resv + SEARCH_MARGIN_JPY > c.capJpy - c.searchKeep) return { why: NOSITE_CAP };
  if ((L.snight || 0) >= c.searchNight) return { why: `${NOSITE_NEXT}：この夜の検索の上限 ${c.searchNight.toLocaleString()}社に達した）` };
  if (sh && sh.spentJpy + SEARCH_MARGIN_JPY > sh.limitJpy - c.shoboKeep) return { why: `${NOSITE_NEXT}：SHOBO の今月の AI の残りが ${c.shoboKeep.toLocaleString()}円を切った）` };
  return "";
}
const sHold = () => { _led.snight = (_led.snight || 0) + 1; _led.resv += SEARCH_MARGIN_JPY; };
const sUnhold = () => { _led.snight--; _led.resv -= SEARCH_MARGIN_JPY; };
async function oneAi(t) {
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), MAX_MS);
  let asking = false, searching = false;
  try {
    let r;
    try {
      r = await aiSizeOne(t, { ..._deps, signal: ac.signal, budget: () => { const w = overCap(); if (!w) { asking = true; hold(); } return w; }, spend: (y) => { _led.resv -= MARGIN_JPY; _led.yen += y; asking = false; },
        searchBudget: async () => { const sh = await shoboNow(); const w = searchGate(sh); if (!w) { searching = true; sHold(); } return w; },
        searchSpend: (y) => { if (!searching) return; searching = false; if (y == null) sUnhold(); else { _led.resv -= SEARCH_MARGIN_JPY; _led.yen += y; } },
        //   払った検索が残らないと次にまた払うので、データベースが一瞬つまったときに備えて1回だけやり直す
        onSearch: (sr) => saveSearch(t, sr).catch(() => new Promise((ok) => setTimeout(ok, 2000)).then(() => saveSearch(t, sr))) });
    } catch (e) { if (asking) unhold(); if (searching) sUnhold(); throw e; }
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
  const L = _led ? `合計 AI に聞いた ${_led.calls}社・${Math.round(_led.yen)}円（Google 検索の分を含む）／上限 ${c.capJpy.toLocaleString()}円・この夜 ${_led.night}/${c.night}社${c.search ? `・Google 検索 この夜 ${_led.snight || 0}/${c.searchNight}社` : c.searchHeld ? `・${SEARCH_HELD}` : "・Google 検索は使わない"}` : "この夜はまだ数えていない";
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
