// SHOBO の「メール一斉配信」「フォーム営業」の、DB にも通信にも触れない部品（試験しやすいように分けてある）（2026-12-24 福井さん）
//
// なぜ作ったか：
//   ASUMO で作っていたメール一斉配信とフォーム営業を、SHOBO に移した。ASUMO のコード（lib/mail-compliance.ts・lib/formprobe/*・lib/form-anatomy.ts）を
//   読んで、必要な考え方だけを JavaScript にして持ってきた（ASUMO を鍵や API で呼ぶことはしない）。
//   ここは「特定電子メール法の表示」「配信停止の判定」「営業お断りの検出」「文面の検査」「送ってよい相手かの判定」を、
//   時計も DB もネットワークも使わない関数だけで持つ。送るかどうかの最後の関門（フラグ）もここに1か所で置く。
import crypto from "node:crypto";

/* ====================== 外へ送るフラグ（既定は OFF） ====================== */
// 本番で外に送り始めるのはオーナーが決めてから。環境変数が "1" のときだけ、実際に送る。
//   MC_BULK_MAIL_SEND=1 … メール一斉配信を実際に送る
//   MC_FORMSALES_SEND=1 … フォーム営業を実際に送る
// OFF のあいだは「送ったことにする」記録（dry）だけを残し、メールもフォームも1通も外へ出ない。
export const flagOn = (name, env = process.env) => String(env[name] || "") === "1";
export const mailSendOn = (env = process.env) => flagOn("MC_BULK_MAIL_SEND", env);
export const formSendOn = (env = process.env) => flagOn("MC_FORMSALES_SEND", env);
// 1日の上限（日本時間の1日）。環境変数で下げられる。0 以下や読めない値は既定に戻す
const posInt = (v, d) => { const n = parseInt(v, 10); return n > 0 ? n : d; };
export const mailDailyCap = (env = process.env) => posInt(env.MC_BULK_MAIL_DAILY, 100);
export const formDailyCap = (env = process.env) => posInt(env.MC_FORMSALES_DAILY, 20);
// 送信の間隔（ミリ秒）。メールは数秒、フォームは相手のサイトに負担をかけないよう1分以上あける
export const mailGapMs = (env = process.env) => posInt(env.MC_BULK_MAIL_GAP_MS, 4000);
export const formGapMs = (env = process.env) => Math.max(60000, posInt(env.MC_FORMSALES_GAP_MS, 90000));

/* ====================== 宛先 ====================== */
const MAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
export const normAddr = (v) => String(v ?? "").trim().replace(/^mailto:/i, "").toLowerCase();
export const isAddr = (v) => { const a = normAddr(v); return a.length <= 254 && MAIL_RE.test(a); };
// 社内の宛先（試し送信はここだけ）。mcmail.js の OWN_DOMAIN と同じ範囲
export const OWN_DOMAIN = /@(?:[a-z0-9-]+\.)*(neo-career|c-career|neocareer)\./i;
export const isOwnAddr = (v) => OWN_DOMAIN.test(normAddr(v));
// ヘッダーに改行を混ぜられないようにする（件名・宛先に \r\n が入ると別のヘッダーを足せてしまう）
export const noBreaks = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").trim();

/* ====================== 送信者の表示（特定電子メール法） ====================== */
export const EMPTY_IDENTITY = { legalName: "", postalCode: "", address: "", contactPhone: "", contactEmail: "", contactUrl: "" };
export function normalizeIdentity(raw) {
  const s = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").replace(/[\s　]+/g, " ").trim();
  const r = raw || {};
  return { legalName: s(r.legalName), postalCode: s(r.postalCode), address: s(r.address), contactPhone: s(r.contactPhone), contactEmail: s(r.contactEmail).toLowerCase(), contactUrl: s(r.contactUrl) };
}
const CORP_FORM = /(株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|Inc\.|Corp\.|Co\.,? ?Ltd\.|K\.K\.)/i;
// errors があるうちは、予約も送信もさせない。warnings は止めない（屋号だけの登録などまで止めないため）
export function validateIdentity(raw) {
  const id = normalizeIdentity(raw); const errors = []; const warnings = [];
  if (!id.legalName) errors.push("送信者の正式名称（登記上の法人名）が未設定です");
  else if (id.legalName.length > 100) errors.push("正式名称が長すぎます（100文字以内）");
  else if (!CORP_FORM.test(id.legalName)) warnings.push("正式名称に法人格（株式会社など）が入っていません。ブランド名だけでは表示義務を満たしません");
  if (!id.address) errors.push("送信者の住所が未設定です（番地・ビル名まで）");
  else if (!/\d/.test(id.address)) warnings.push("住所に番地（数字）がありません");
  if (!id.contactPhone && !id.contactEmail && !id.contactUrl) errors.push("苦情・問い合わせの受付窓口（電話・メール・URLのどれか）が未設定です");
  if (id.contactUrl && !/^https?:\/\//i.test(id.contactUrl)) errors.push("受付窓口のURLは http:// か https:// で始めてください");
  if (id.contactEmail && !isAddr(id.contactEmail)) errors.push("受付窓口のメールアドレスの形式が正しくありません");
  return { errors, warnings, ok: errors.length === 0 };
}

/* ====================== 配信停止 ====================== */
export const OPT_OUT_WORD = "配信停止";
export const DELIM = "════════════════════════════";
const MARK = "配信停止・送信者情報";

// 配信停止リンクの目印。宛先と配信の番号を署名つきで包む（SESSION_SECRET を使う。新しい鍵は作らない）。
//   署名が合わないリンクは受け付けない＝他人のアドレスを勝手に止められない
const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s) => Buffer.from(String(s), "base64url").toString("utf8");
const sign = (body, secret) => crypto.createHmac("sha256", String(secret || "")).update(body).digest("base64url").slice(0, 22);
export function makeUnsubToken(addr, campaignId, secret) {
  if (!secret) throw new Error("署名に使う秘密（SESSION_SECRET）が設定されていません");
  const body = b64(`${normAddr(addr)}|${campaignId || 0}`);
  return `${body}.${sign(body, secret)}`;
}
export function readUnsubToken(token, secret) {
  const t = String(token || ""); const i = t.lastIndexOf(".");
  if (i < 1 || !secret) return null;
  const body = t.slice(0, i), sig = t.slice(i + 1);
  const want = sign(body, secret);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const [addr, cid] = unb64(body).split("|");
  return isAddr(addr) ? { addr: normAddr(addr), campaignId: parseInt(cid, 10) || 0 } : null;
}

// 本文の末尾に付ける法定表示。並びは ①名称 ②住所 ③窓口 ④配信停止（相手が最初に探す④を最後に、見出し付きで）
export function buildFooter(idRaw, opt = {}) {
  const id = normalizeIdentity(idRaw);
  const lines = [DELIM, `【${MARK}】`, id.legalName];
  const addr = [id.postalCode ? (id.postalCode.startsWith("〒") ? id.postalCode : `〒${id.postalCode}`) : "", id.address].filter(Boolean).join(" ");
  if (addr) lines.push(addr);
  const desk = [id.contactPhone ? `TEL: ${id.contactPhone}` : "", id.contactEmail ? `Mail: ${id.contactEmail}` : ""].filter(Boolean).join(" / ");
  if (desk) lines.push(`お問い合わせ窓口: ${desk}`);
  if (id.contactUrl) lines.push(`お問い合わせ: ${id.contactUrl}`);
  lines.push("", "今後このようなご案内が不要な場合は、お手数ですが下記より配信停止のお手続きをお願いいたします。");
  if (opt.url) lines.push(`▼配信停止はこちら\n${opt.url}`);
  if (opt.replyTo) lines.push(opt.url ? `※本メールに「${OPT_OUT_WORD}」とご返信いただく方法でも承ります（${opt.replyTo}）。` : `本メールに「${OPT_OUT_WORD}」とご返信ください（${opt.replyTo}）。以後の送信を停止いたします。`);
  lines.push(DELIM);
  return lines.join("\n");
}
export const hasFooter = (body) => String(body ?? "").includes(MARK);
export const withFooter = (body, footer) => (hasFooter(body) ? String(body) : `${String(body ?? "").replace(/\s+$/, "")}\n\n${String(footer || "").trim()}\n`);
// List-Unsubscribe（RFC 2369/8058）。メーラーの「配信停止」ボタンで止められると、迷惑メール報告を押されにくい
export function unsubHeaders(opt = {}) {
  const t = [];
  if (opt.url) t.push(`<${opt.url}>`);
  if (opt.replyTo) t.push(`<mailto:${opt.replyTo}?subject=${encodeURIComponent(OPT_OUT_WORD)}>`);
  if (!t.length) return {};
  const h = { "List-Unsubscribe": t.join(", ") };
  if (opt.url) h["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  return h;
}

// 返信の文が「配信停止の依頼」か。取りこぼし（法令違反）より取りすぎ（台帳から戻せる）のほうが軽いので、迷ったら止める側。
//   引用された自社の表示・相手の署名のメルマガ解除リンクは、本人の言葉ではないので数えない
export const NEGATION = /(配信停止|購読停止)(の|を)?(解除|取り?消|撤回)|配信(の|を)?再開|(停止|止め)(し)?ないで|(配信|購読)停止(の(お)?手続き)?(は|も)(不要|しなくて|いりません)|re-?subscribe/i;
const OPT_PATTERNS = [
  /配信(を)?(停止|不要|解除|中止|拒否|お断り)|配信(を)?(止め|とめ)|購読(を)?(停止|解除)|受信(を)?拒否/,
  /(今後|以後|以降|二度と|一切|これ以上)[^。\n]{0,12}(ご?案内|ご?連絡|メール|メルマガ|配信|送付|送信)[^。\n]{0,8}(不要|結構(です|でございます)|お断り|ご?遠慮|お?控え|送らないで|送付しないで|送信しないで|しないで|いりません|必要ありません|停止|止めて|やめて)/,
  /(営業|勧誘|宣伝|広告|セールス)(目的|活動)?(の)?(メール|ご?連絡|ご?案内)?(は|を|も)?(一切|今後)?(お断り|不要|ご?遠慮|結構(です|でございます))/,
  /(メルマガ|メールマガジン|ダイレクトメール|DM|ＤＭ)[^。\n]{0,6}(不要|停止|解除|結構|お断り|ご?遠慮|止めて|やめて)/,
  /(リスト|名簿)から(は)?(外して|はずして|除外して|削除して)|(送ってこないで|送らないで)/,
  /\bunsubscribe\b|\bopt[- ]?out\b|\bremove (me|us)\b|\bstop (sending|emailing)\b|\bdo not (contact|email)\b/i,
];
export function ownWords(body) {
  const out = [];
  for (const line of String(body ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*>/.test(line) || line.includes(DELIM.slice(0, 6))) break;
    if (/配信停止・送信者情報|配信停止のお手続き|ご案内が不要な場合は|とご返信(いただく|ください)|▼配信停止はこちら/.test(line)) continue;
    if (/https?:\/\/|はこちら/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}
export function detectOptOut({ subject = "", body = "" } = {}) {
  const subj = String(subject).replace(/^\s*((re|fw|fwd|返信|転送)\s*[:：]\s*)+/i, "").trim();
  for (const [text, where] of [[subj, "件名"], [ownWords(body), "本文"]]) {
    if (!text || NEGATION.test(text)) continue;
    for (const re of OPT_PATTERNS) { const m = text.match(re); if (m) return { matched: true, evidence: `${where}「${m[0].slice(0, 60)}」` }; }
  }
  return { matched: false, evidence: "" };
}

/* ====================== 差し込み ====================== */
// {会社名} {担当者} {差出人} {差出人の会社名}。埋まらないものは空にせず、そのまま残して検査で止める（相手に「{担当者}」と出さないため）
export const MERGE_KEYS = ["会社名", "担当者", "差出人", "差出人の会社名"];
export function mergeText(text, vars = {}) {
  return String(text ?? "").replace(/\{([^{}\n]{1,20})\}/g, (m, k) => (MERGE_KEYS.includes(k) && String(vars[k] ?? "").trim() ? String(vars[k]).trim() : m));
}
// 宛名：担当者の名前が分かれば「○○様」、無ければ「ご担当者様」（会社名の「御中」は使わない＝人あての文面に合わせる）
export const addressee = (person) => { const p = String(person ?? "").replace(/[\s　]+/g, " ").trim(); return p ? (/(様|さま)$/.test(p) ? p : `${p}様`) : "ご担当者様"; };
const UNRESOLVED = /\{[^}\n]{1,20}\}|〇〇|○○|△△|××/;

/* ====================== 文面の検査（フォーム営業・メール共通） ====================== */
// 数える文字数は空白・改行を除く。URL は本数も数える。指摘は警告で、止めるのは error だけ（差し込み残り・本文なし・相手を欺く件名）
const URL_RE = /https?:\/\/[^\s<>「」（）()、。]+/g;
export const countChars = (s) => String(s ?? "").replace(/[\s　]+/g, "").length;
const DECEPTIVE = [
  [/^\s*(re|fwd|fw)\s*[:：]/i, "返信・転送に見せかけた件名"],
  [/(先日|昨日|過日|前回)の(件|ご連絡|お話)/, "やり取りが無いのに続きに見せる件名"],
  [/^(重要|至急|緊急|【重要】|【至急】)/, "用件と関係なく緊急性を装う件名"],
];
export const FORM_LIMITS = { bodyMin: 250, bodyTarget: 500, bodyMax: 600, subjectMax: 20, urlMax: 2 };
export const MAIL_LIMITS = { bodyMax: 800, subjectMax: 40, urlMax: 3 };
export function checkText({ subject, body, kind = "form" }) {
  const L = kind === "mail" ? MAIL_LIMITS : FORM_LIMITS;
  const issues = [];
  const add = (severity, where, message, fix) => issues.push({ severity, where, message, fix });
  const sc = countChars(subject), bc = countChars(body);
  const urls = new Set(String(body ?? "").match(URL_RE) || []);
  if (!sc) add("warn", "subject", "件名がありません", `用件を${L.subjectMax}文字以内で書いてください`);
  else if (sc > L.subjectMax) add("warn", "subject", `件名が${sc}文字です（${L.subjectMax}文字前後までしか見えません）`, "用件だけを残してください");
  for (const [re, why] of DECEPTIVE) if (re.test(String(subject ?? ""))) { add("error", "subject", `${why}です`, "相手を誤認させる件名は使えません。用件をそのまま書いてください"); break; }
  if (UNRESOLVED.test(String(subject ?? ""))) add("error", "subject", "件名に差し込みが埋まらないまま残っています", "{ } や 〇〇 を実際の言葉に直してください");
  if (!bc) add("error", "body", "本文が空です", "本文を書いてください");
  else if (bc > L.bodyMax) add("error", "body", `本文が${bc}文字です（${L.bodyMax}文字まで）`, "自社の説明から削ってください");
  else if (kind === "form" && bc > L.bodyTarget) add("warn", "body", `本文が${bc}文字です（返信されやすいのは${L.bodyMin}〜${L.bodyTarget}文字）`, "自社の説明を1文減らしてください");
  else if (kind === "form" && bc < L.bodyMin) add("warn", "body", `本文が${bc}文字です（短いと「なぜ御社か」が伝わりません）`, "相手の会社についての一文を足してください");
  if (UNRESOLVED.test(String(body ?? ""))) add("error", "body", "本文に差し込みが埋まらないまま残っています", "{ } や 〇〇 を実際の言葉に直してください");
  if (urls.size > L.urlMax) add("warn", "body", `本文にURLが${urls.size}本あります`, `${L.urlMax}本までに絞ってください`);
  return { subjectChars: sc, bodyChars: bc, urlCount: urls.size, issues, clean: !issues.some((i) => i.severity === "error") };
}

/* ====================== 営業お断り・問い合わせページ・フォームの読み取り（フォーム営業） ====================== */
export function htmlToText(html) {
  return String(html ?? "").replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t　]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}
const BAN_RULES = [
  ["営業お断り", /(営業|セールス|勧誘|売り込み|売込み)[^。\n]{0,12}(お断り|お断わり|ご遠慮|禁止|受け付けており?ません|受け付けていません|受付けません)/],
  ["営業目的の連絡禁止", /(営業|勧誘|販売|セールス)(目的|活動)[^。\n]{0,16}(お断り|ご遠慮|禁止|不可|しないで|控えて)/],
  ["売り込み禁止", /(商品|サービス)[^。\n]{0,10}(ご提案|提案|紹介|案内|売り込み)[^。\n]{0,12}(お断り|ご遠慮|禁止|不可)/],
  ["業者からの連絡禁止", /(業者|企業)(様|さま)?(から)?の[^。\n]{0,10}(営業|勧誘|売り込み|ご提案)[^。\n]{0,12}(お断り|ご遠慮|禁止)/],
  ["迷惑料・損害賠償の明示", /(迷惑料|損害賠償|違約金)[^。\n]{0,20}(請求|申し受け|頂戴|いただき)/],
  ["英語の営業拒否", /\b(no|not|never)\s+(accept\w*|welcome|solicit\w*)?[^.\n]{0,30}\b(unsolicited|sales|marketing|cold\s+call)/i],
];
const WARN_RULES = [
  ["既存顧客・会員専用", /(ご契約(者|中)|会員|ユーザー|既にご利用)[^。\n]{0,8}(の方|様)[^。\n]{0,10}(専用|限定|のみ)/],
  ["採用応募の窓口", /(応募|エントリー)[^。\n]{0,6}(専用|フォーム|窓口)/],
  ["注文・修理の窓口", /(ご注文|注文|修理|故障|返品|交換)[^。\n]{0,6}(専用|窓口)/],
  ["報道・取材の窓口", /(報道|取材|プレス|メディア)[^。\n]{0,6}(関係者|専用|窓口)/],
];
// ページ本文から営業お断りを探す。HTML のままではなく、見えている文字に直してから当てる（スクリプトの中の語で会社を1社落とさない）
export function detectSalesBan(htmlOrText) {
  const raw = String(htmlOrText ?? "");
  const flat = (/<[a-z!/]/i.test(raw) ? htmlToText(raw) : raw).replace(/[ \t　]+/g, " ");
  const cut = (at, len) => { const s = Math.max(0, at - 40), e = Math.min(flat.length, at + len + 40); return (s > 0 ? "…" : "") + flat.slice(s, e).trim() + (e < flat.length ? "…" : ""); };
  for (const [rule, re] of BAN_RULES) { const m = flat.match(re); if (m) return { level: "ban", rule, evidence: cut(m.index ?? 0, m[0].length) }; }
  for (const [rule, re] of WARN_RULES) { const m = flat.match(re); if (m) return { level: "warn", rule, evidence: cut(m.index ?? 0, m[0].length) }; }
  return { level: "none", rule: "", evidence: "" };
}
export const GUESS_PATHS = ["/contact/", "/contact", "/inquiry/", "/contact.html", "/otoiawase/", "/form/"];
const CONTACT_TEXT = /(お問い?合わ?せ|問合せ|お問合せ|コンタクト|ご相談|contact|inquiry|enquiry)/i;
const CONTACT_HREF = /(contact|inquiry|enquiry|otoiawase|toiawase|form|mail)/i;
const NOT_CONTACT = /(recruit|saiyo|career|entry|application|shop|cart|order|login|mypage|search|faq)/i;
// トップページから問い合わせページのリンクを、確からしい順に拾う（相手が実際に張っているリンクだけ。別ドメインへは出ない）
export function findContactLinks(baseUrl, html) {
  let host; try { host = new URL(baseUrl).hostname; } catch { return []; }
  const out = new Map(); const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(html))) {
    const href = m[1].trim(); if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    let abs; try { const u = new URL(href, baseUrl); if (u.hostname !== host) continue; u.hash = ""; abs = u.toString(); } catch { continue; }
    const text = htmlToText(m[2]).replace(/\s+/g, " ").trim().slice(0, 40); const path = abs.replace(/^https?:\/\/[^/]+/, "");
    if (NOT_CONTACT.test(path)) continue;
    let score = 0; if (CONTACT_TEXT.test(text)) score += 3; if (CONTACT_HREF.test(path)) score += 2; if (/^(お問い?合わ?せ|お問合せ|contact)$/i.test(text.replace(/\s/g, ""))) score += 2;
    if (score <= 0) continue;
    const prev = out.get(abs); if (!prev || prev.score < score) out.set(abs, { url: abs, text, score });
  }
  return [...out.values()].sort((a, b) => b.score - a.score || a.url.length - b.url.length);
}
// フォームかどうか：メール欄＋本文欄、または本文欄＋入力欄2つ以上（サイト内検索・ログイン・メルマガ登録を問い合わせ先にしない）
export function looksLikeInquiryForm(html) {
  const forms = [...String(html ?? "").matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)].map((m) => m[1]);
  return forms.some((inner) => {
    const hasBody = /<textarea\b/i.test(inner);
    const inputs = [...inner.matchAll(/<input\b([^>]*)>/gi)].map((x) => (/type\s*=\s*["']?(\w+)/i.exec(x[1]) || [, "text"])[1].toLowerCase()).filter((t) => /^(text|email|tel|url)$/.test(t));
    const hasMail = inputs.includes("email") || /<input\b[^>]*name\s*=\s*["'][^"']*(mail)[^"']*["']/i.test(inner);
    return hasBody && (hasMail || inputs.length >= 2);
  });
}
// ロボット確認（CAPTCHA）の有無。破らない：あれば送らず人に回す
export const hasCaptcha = (html) => /g-recaptcha|grecaptcha|h-captcha|hcaptcha|cf-turnstile|captcha/i.test(String(html ?? ""));
// robots.txt（User-agent: * の Disallow だけ読む簡易版）。当たったら取りに行かない
export function robotsAllows(robotsTxt, path) {
  let star = false; const dis = [];
  for (const line of String(robotsTxt ?? "").split(/\r?\n/)) {
    const l = line.replace(/#.*/, "").trim(); const m = /^(user-agent|disallow|allow)\s*:\s*(.*)$/i.exec(l); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === "user-agent") star = v === "*";
    else if (star && k === "disallow" && v) dis.push(v);
  }
  return !dis.some((d) => path.startsWith(d));
}

/* ====================== 送ってよい相手かの判定（メール・フォーム共通） ====================== */
export const RECENT_DECLINE_DAYS = 90;   // 直近3か月以内に断られた会社は送り先から外す
export const MAIL_REPEAT_DAYS = 30;      // 同じ会社へ重ねて送らない日数
export const FORM_REPEAT_DAYS = 30;
// 1社ぶんの事実から「送る／外す（理由）」を決める。理由は人に見せる言葉で返す。
//   f: { banned, bannedWhy, declinedAt(Date|null), recentSent(Date|null), pendingElsewhere, optedOut, addr, url, ban(level), now }
export function decideTarget(kind, f) {
  const now = f.now ? new Date(f.now).getTime() : Date.now(); const day = 86400e3;
  if (f.banned) return { ok: false, code: "ban", why: `アプローチ禁止の名簿に入っています${f.bannedWhy ? `（${f.bannedWhy}）` : ""}` };
  if (f.declinedAt && now - new Date(f.declinedAt).getTime() < RECENT_DECLINE_DAYS * day) return { ok: false, code: "declined", why: "直近3か月以内に断られています" };
  if (kind === "mail") {
    if (!f.addr) return { ok: false, code: "noaddr", why: "メールアドレスが分かりません" };
    if (!isAddr(f.addr)) return { ok: false, code: "badaddr", why: "メールアドレスの形式が正しくありません" };
    if (isOwnAddr(f.addr)) return { ok: false, code: "own", why: "社内のアドレスです" };
    if (f.optedOut) return { ok: false, code: "optout", why: "配信停止の申し出があるため、二度と送りません" };
    // SF でメール配信を断っている印（HasOptedOutOfEmail）。SF は読むだけで、こちらの台帳には書かない
    if (f.sfOptedOut) return { ok: false, code: "sfoptout", why: "SF でメール配信を断っている印があるため、送りません" };
    // 先方の返信で「配信停止かもしれない」と読んだもの。人が確かめるまで次の送信から外す
    if (f.held) return { ok: false, code: "hold", why: "返信に配信停止らしい言葉があり、確認待ちです（結果の画面で確かめてください）" };
    if (f.bounced) return { ok: false, code: "bounced", why: "前に送ったとき届かなかった（不達）アドレスのため、送りません" };
  } else {
    if (!f.url) return { ok: false, code: "nourl", why: "会社のホームページが分かりません" };
    if (f.ban === "ban") return { ok: false, code: "salesban", why: "問い合わせ窓口に営業お断りの記載があります" };
    if (f.captcha) return { ok: false, code: "captcha", why: "ロボット確認（CAPTCHA）があるため、自動では送りません" };
  }
  const rep = kind === "mail" ? MAIL_REPEAT_DAYS : FORM_REPEAT_DAYS;
  if (f.recentSent && now - new Date(f.recentSent).getTime() < rep * day) return { ok: false, code: "recent", why: `${rep}日以内に、すでに送っています` };
  if (f.pendingElsewhere) return { ok: false, code: "pending", why: "ほかの配信で送る予定になっています" };
  return { ok: true, code: "ok", why: "" };
}

/* ====================== 送る直前の最後の関門 ====================== */
// 実際に外へ出してよいか。呼ぶ側はここが {send:false} のとき、外へは何も出さずに「送ったことにする」記録だけ残す。
//   flag：その種類の送信フラグ。used：今日すでに実際に送った数。cap：1日の上限
export function sendGate({ kind, flag, used = 0, cap }) {
  if (!flag) return { send: false, dry: true, why: "送信フラグが OFF のため、実際には送っていません（送ったことにする記録だけ残します）" };
  if (used >= cap) return { send: false, dry: false, stop: true, why: `今日の上限（${cap}${kind === "mail" ? "通" : "件"}）に達したので、残りは明日にします` };
  return { send: true, dry: false, why: "" };
}

/* ====================== 送る前の準備（画面に出す・送るのを断る） ====================== */
// 値は返さない（画面にもログにも出さない）。「設定してあるか」の真偽だけを見る。
//   blockers：実際に送るとき（フラグ ON）に1つでもあれば断る。PUBLIC_URL と SESSION_SECRET のどちらが欠けても、配信停止リンクが作れない
export function sendBlockers({ kind, publicUrl, secret }) {
  const out = [];
  if (kind !== "mail") return out;
  if (!String(publicUrl || "").trim()) out.push({ key: "publicUrl", why: "配信停止のページの住所（PUBLIC_URL）が決まっていないので、実際には送れません" });
  if (!String(secret || "").trim()) out.push({ key: "secret", why: "配信停止リンクの署名の鍵（SESSION_SECRET）が空なので、実際には送れません" });
  return out;
}
