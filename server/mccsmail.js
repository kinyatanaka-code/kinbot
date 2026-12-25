// CS管理：ワンボタンの「日程調整メール」と「更新見積もり」（2026-12-25 福井さん・オーナー「このままで進める」）。
//   送るのは、人が確認画面を見て「この1通を送る」を押したときの1通だけ。自動送信・一斉送信は無い（このファイルに繰り返し送る処理を足さないこと）。
//   流れ：draft（たたき台）→ check（最終の中身を mc_cs_mails に下書きとして控える）→ 人が見る → send（控えた中身をそのまま送る）。
//     send は控えの番号しか受け取らない。画面で見たものと違う宛先・本文・金額が送られる道を作らないため。
//   使える範囲は、だれのボタンかではなくサーバー側の段階（gate）で決める。画面だけで隠すと、直接呼べば送れてしまうため。
//   SF には何も書かない。お金のかかる API・AI も使わない。決めごと：dev/mccs-mail-plan.md
import { randomBytes } from "node:crypto";
import { getSettings } from "./db.js";
import { isConnected, gmailSend as gmailSendRaw, getPrimaryEmail } from "./google.js";
import { apoMailSig, rosterSei } from "./mcapomail.js";
import { isLeadMail } from "./mcmail.js";
import { picStates } from "./mccspeople.js";
import { pickOnb } from "./mccscall.js";
import { lostIndex, lostBefore } from "./mccssheet.js";

// ---- 段階（どこまで送ってよいか）----
//   1＝試し送り：福井さんが自分あてに送るだけ／2＝福井さんがお客様5社まで／3＝CS管理を使える全員。
//   設定（mc_cs_conf の mailStage）が無い・読めない・おかしな値のときは、いちばんせまい1にする
export const TRIAL_USER = "sho.fukui@neo-career.co.jp";
export const STAGES = { 1: "福井さんの自分あて試し送りだけ", 2: "福井さんがお客様5社まで", 3: "CS管理を使える全員" };
export const STAGE2_MAX = 5;
// お客様が見積書ページをログインなしで開けるか。server/index.js のログインの例外に /mq/ を足したら true にする。
//   足す前にお客様へ送ると、URL を開いてもログイン画面になってしまうので、false の間は見積もりをお客様に送れなくしてある
export const PAGE_OPEN = false;
const low = (v) => String(v || "").trim().toLowerCase();
export const stageOf = (v) => { const n = v && typeof v === "object" ? v.stage : null; return n === 2 || n === 3 ? n : 1; };
export const canUse = (stage, user) => stage === 3 || low(user) === TRIAL_USER;
// 送ってよいか。trial＝自分あて（お客様には届かない）。aids＝これまでにお客様へ送った会社
export function gate({ stage, user, to, kind, aid, aids = [], pageOpen = PAGE_OPEN }) {
  const trial = !!low(to) && low(to) === low(user);
  if (!canUse(stage, user)) return { trial, stop: "この機能は、いまは試し送りの段階なので使えません。" };
  if (trial) return { trial };
  if (stage === 1) return { trial, stop: "いまは試し送りの段階です。自分のメールアドレスあてにだけ送れます。" };
  if (kind === "quote" && !pageOpen) return { trial, stop: "お客様が見積書ページを開けるようにする設定がまだなので、見積もりはお客様に送れません（自分あての試し送りはできます）。" };
  const set = new Set(aids);
  if (stage === 2 && !set.has(aid) && set.size >= STAGE2_MAX) return { trial, stop: `いまの段階で送れるのは ${STAGE2_MAX} 社までです。もう ${set.size} 社に送っています。` };
  return { trial };
}
export const KINDS = { sched: "日程調整メール", quote: "更新見積もり" };
const STAGE_OF = { sched: "日程調整メール", quote: "見積もり送付済み" };
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const p15 = (v) => String(v || "").slice(0, 15);
const idOf = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : 0);
const obj = (v) => (typeof v === "string" ? JSON.parse(v) : v || null);
const canon = (q) => (q ? JSON.stringify([q.plan, q.opts, q.items.map((x) => [x.key, x.name, x.price]), q.sum, q.tax, q.total, q.date, q.from, q.to, q.valid]) : "");   // JSONB は鍵の順が変わるので、並びを決めて比べる
const jaAt = (t) => jaDate(new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(0, 10));
// ページを見せてよいか：送る操作をしたもの・取り消していない・有効期限の日まで
export const live = (m, today) => !!m.token && ["sending", "sent", "unknown"].includes(m.status) && !m.revoked_at && !!m.valid && m.valid >= today;
const TAX = 0.1, VALID_DAYS = 30;
const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const para = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, n);
export const yen = (n) => Math.round(Number(n) || 0).toLocaleString("ja-JP") + "円";

// ---- 金額 ----
//   出どころは SF の価格表「Mochica標準用」だけ。コードに金額を書かない（値上げのときに直し忘れるため）。
//   更新管理の planPrice は粗利を出すための値（スタンダード72万）で、お客様の価格（78万）とちがう。見積もりに使ってはいけない。
//   SF の更新の商談の金額も使えない（更新前は 1円 などの仮の値が入っている）。
export const PRICEBOOK = "Mochica標準用";
export const ITEMS = {
  "スタンダード": { sf: "【ＭＯＣＨＩＣＡ】スタンダードプラン年間パック/20220201～使用分", label: "MOCHICA スタンダードプラン（年間）", plan: true },
  "ミドルプラン": { sf: "【ＭＯＣＨＩＣＡ】ミドルプラン年間パック", label: "MOCHICA ミドルプラン（年間）", plan: true },
  "ミニマムプラン": { sf: "【ＭＯＣＨＩＣＡ】ミニマムプラン年間パック", label: "MOCHICA ミニマムプラン（年間）", plan: true },
  "データ利用プラン": { sf: "【ＭＯＣＨＩＣＡ】データ利用プラン年間パック", label: "MOCHICA データ利用プラン（年間）", plan: true },
  lineLight: { sf: "ＬＩＮＥ公式アカウント（ライトプラン）利用料（12ヶ月分）（クラブネッツ）", label: "LINE公式アカウント ライトプラン利用料（12か月分）" },
  lineStd: { sf: "ＬＩＮＥ公式アカウント（スタンダードプラン）利用料（12ヶ月分）（クラブネッツ）", label: "LINE公式アカウント スタンダードプラン利用料（12か月分）" },
  richMenu: { sf: "リッチメニュー出し分け機能オプション（12ヶ月分）", label: "リッチメニュー出し分けオプション（12か月分）" },
};
export const PLANS = Object.keys(ITEMS).filter((k) => ITEMS[k].plan);
export const OPTS = Object.keys(ITEMS).filter((k) => !ITEMS[k].plan);

// 今も売っているプランの名前に直す。ライト・エントリーなど売っていないプランは ""（どれに替えるかは人が決める）
export function planOf(name) {
  const n = String(name || "").normalize("NFKC");
  if (/→/.test(n)) return "";
  return /スタンダード/.test(n) ? "スタンダード" : /ミドル/.test(n) ? "ミドルプラン" : /ミニマム/.test(n) ? "ミニマムプラン" : /データ/.test(n) ? "データ利用プラン" : "";
}
// 価格表の行 → 品目の鍵ごとの金額。同じ商品に違う金額が2つあるときは、どちらが正しいか分からないので使わない
export function priceMap(rows) {
  const out = {};
  for (const [k, it] of Object.entries(ITEMS)) {
    const ps = [...new Set((rows || []).filter((r) => (r.Product2 || {}).Name === it.sf).map((r) => Number(r.UnitPrice)))];
    if (ps.length === 1 && ps[0] > 0) out[k] = ps[0];
  }
  return out;
}
// 前に受注した品目（いちばん新しい、年間パックの入った商談）。プランとオプションの初期値と、見くらべ用の表示に使う
export function lastDeal(rows) {
  const by = new Map();
  for (const r of rows || []) { if (!by.has(r.OpportunityId)) by.set(r.OpportunityId, []); by.get(r.OpportunityId).push(r); }
  const nm = (r) => String((r.Product2 || {}).Name || "");
  for (const list of by.values()) {
    const pack = list.find((r) => /年間パック/.test(nm(r)) && Number(r.UnitPrice) > 0);
    if (!pack) continue;
    const names = list.map(nm), has = (re) => names.some((n) => re.test(n));
    return { at: (pack.Opportunity || {}).CloseDate || "", plan: planOf(nm(pack)), opts: [has(/^ＬＩＮＥ公式アカウント（ライトプラン）/) && "lineLight", has(/^ＬＩＮＥ公式アカウント（スタンダードプラン）/) && "lineStd", has(/^リッチメニュー出し分け/) && "richMenu"].filter(Boolean),
      items: list.map((r) => ({ name: nm(r), price: Number(r.UnitPrice) || 0 })) };
  }
  return null;
}
const ymdUtc = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
export const jaDate = (s) => { const [y, m, d] = String(s).split("-").map(Number); return `${y}年${m}月${d}日`; };
// 新しい契約の期間：有料終了月の次の月の1日から1年。有効期限は30日後、ただし今の契約が終わる日より先にはしない
export function termOf(cycle, today) {
  const [y, m] = cycle.split("-").map(Number), [ty, tm, td] = today.split("-").map(Number);
  const end = ymdUtc(y, m, 0), v = ymdUtc(ty, tm - 1, td + VALID_DAYS);
  return { end, from: ymdUtc(y, m, 1), to: ymdUtc(y + 1, m, 0), valid: end >= today && end < v ? end : v };
}
export function quoteOf({ plan, opts = [], prices, cycle, today }) {
  if (!PLANS.includes(plan)) return { error: "更新後のプランを選んでください。" };
  const list = [...new Set(opts)];
  if (list.some((k) => !OPTS.includes(k))) return { error: "オプションは一覧から選んでください。" };
  if (list.includes("lineLight") && list.includes("lineStd")) return { error: "LINE公式アカウントの利用料は、ライトとスタンダードのどちらか1つだけを選んでください。" };
  if (list.includes("richMenu") && (plan === "ミドルプラン" || plan === "スタンダード")) return { error: "ミドル・スタンダードには、リッチメニュー出し分けがはじめから付いています。オプションを外してください。" };
  const keys = [plan, ...OPTS.filter((k) => list.includes(k))], miss = keys.filter((k) => !prices || !prices[k]);
  if (miss.length) return { error: `SF の価格表「${PRICEBOOK}」で ${miss.map((k) => ITEMS[k].label).join("・")} の金額を確かめられませんでした。少し待ってから、もう一度開いてください。` };
  const items = keys.map((k) => ({ key: k, name: ITEMS[k].label, price: prices[k] }));
  const sum = items.reduce((a, x) => a + x.price, 0), tax = Math.round(sum * TAX);
  return { v: { plan, opts: keys.slice(1), items, sum, tax, total: sum + tax, date: today, ...termOf(cycle, today) } };
}

// ---- 文面 ----
export const URL_MARK = "{日程調整URL}", PAGE_MARK = "{見積書ページURL}";
export function draftText({ kind, company, person, nanori, sig, url, cycle, quote }) {
  const head = `${company}\n${person ? `${person} 様` : "採用ご担当者 様"}\n\nいつもお世話になっております。${nanori}です。\n\n`;
  const ym = jaDate(cycle + "-01").replace(/1日$/, "");
  if (kind === "sched") return { subject: "MOCHICAご契約更新に関するお打ち合わせのお願い",
    body: `${head}ご利用いただいているMOCHICAのご契約が、${ym}末に更新の時期を迎えます。\nつきましては、これまでのご利用状況の振り返りと、来期のご活用についてお話しするお時間をいただけますと幸いです。\n\n下記のURLから、ご都合のよい日時をお選びください。\n${url || URL_MARK}\n\n合う日時がない場合は、このメールにご希望の日時をご返信ください。\n何卒よろしくお願いいたします。\n\n${sig}` };
  const q = quote;
  return { subject: "MOCHICAご契約更新のお見積もり",
    body: `${head}${ym}末に迎えるMOCHICAのご契約更新について、お見積もりをお送りいたします。\n\n${q ? [`■ご契約期間：${jaDate(q.from)}〜${jaDate(q.to)}`, "■お見積もり（税抜）", ...q.items.map((x) => `・${x.name}：${yen(x.price)}`), `小計：${yen(q.sum)}`, `消費税（10%）：${yen(q.tax)}`, `合計（税込）：${yen(q.total)}`, `■お見積もりの有効期限：${jaDate(q.valid)}`].join("\n") : "{お見積もり}"}\n\n■お見積書（下記のURLからご覧いただけます）\n${PAGE_MARK}\n\n内容をご確認のうえ、ご不明な点がございましたら、このメールにご返信ください。\n何卒よろしくお願いいたします。\n\n${sig}` };
}

// ---- 宛先 ----
//   画面の並び（今の採用担当 → SF の窓口）で選ばれたものを受け取り、ここでは「送ってよい相手か」だけを見る。
//   だれが窓口かの決め方はここに持たない（CS管理の架電画面と2か所に分かれて、食い違うのを防ぐため）
export function checkTo(to, { people = [], contacts = [] } = {}) {
  const a = String(to || "").trim().toLowerCase();
  if (!a) return { stop: "宛先のメールアドレスを入れてください。" };
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(a)) return { stop: "宛先のメールアドレスの形が正しくありません（1つだけ入れてください）。" };
  if (!isLeadMail(a)) return { stop: "宛先が社内のメールアドレスになっています。" };
  const cs = contacts.filter((c) => low(c.Email) === a), ids = new Set(cs.map((c) => String(c.Id).slice(0, 15)));
  const ps = people.filter((p) => p.status !== "void" && (low(p.email) === a || (p.sfid && ids.has(p.sfid))));
  const left = ps.find((p) => p.status === "left");
  // 同じアドレスを今いる人も使っているとき（採用の共用アドレスなど）は止めない
  const alive = ps.some((p) => p.status === "active") || cs.some((c) => !people.some((p) => p.status === "left" && p.sfid === String(c.Id).slice(0, 15)));
  if (left && !alive) return { stop: `${left.name} さんは「担当を外れた」と記録されています（${left.reason || "理由は不明"}）。今の担当を選んでください。` };
  if (!ps.length && !cs.length) return { warn: "この宛先は、SF の取引先責任者にも採用担当者の一覧にもありません。打ちまちがいがないか確かめてください。" };
  return {};
}

// ---- 窓口 ----
//   一覧と同じ選び方（pickOnb：解約の印が無い、いちばん新しいオンボーディング）で窓口を1人決め、気をつけることを文にする。
//   別の取引先の人・空・古いオンボーディングのときも止めずに知らせる（SF の直しがまだの会社があり、正しいかどうかは人にしか分からないため）
const FRONT_OLD_DAYS = 365;
export function frontOf(onbs, sfId, today) {
  const id = String(sfId || "").slice(0, 15), o = id ? pickOnb((onbs || []).map((x) => ({ ...x, Account__c: x.Account__c || id }))).get(id) : null;
  if (!o) return { front: null, notes: ["SF にオンボーディングが無い会社なので、窓口が分かりません。宛先を確かめてください。"] };
  const f = o.front_PIC__r || {}, at = String(o.CreatedDate || "").slice(0, 10), notes = [];
  const other = o.front_PIC__c && f.AccountId && String(f.AccountId).slice(0, 15) !== id ? (f.Account || {}).Name || "名前の分からない取引先" : "";
  if (!o.front_PIC__c) notes.push("SF のオンボーディングの窓口が空です。宛先を確かめてください。");
  else if (!f.Email) notes.push(`窓口の ${f.Name || "人"} さんに、メールアドレスが入っていません。`);
  if (other) notes.push(`窓口の ${f.Name || "人"} さんは、SF では別の取引先「${other}」の人です。この会社の担当か確かめてください。`);
  if (o.OB_Cancellation__c) notes.push("窓口を取ったオンボーディングに、解約の印が付いています。");
  else if (at && (Date.parse(today) - Date.parse(at)) / 864e5 > FRONT_OLD_DAYS) notes.push(`窓口を取ったオンボーディングは ${jaDate(at)} に作られた古いものです。担当が変わっていないか確かめてください。`);
  return { front: o.front_PIC__c ? { id: String(o.front_PIC__c), name: f.Name || "", email: f.Email || "", other, at } : null, notes };
}

// ---- お客様が開く見積書ページ ----
//   番号（token）は 32 バイトの乱数。会社の番号や連番を使わないので、URL を変えてもほかの会社の見積もりには当たらない。
//   ページは控えた中身を出すだけ。開いた回数も記録しない（開いただけで何かが書き換わらないように）
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const newToken = () => randomBytes(32).toString("base64url");
const PAGE_HEAD = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noarchive", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
const h = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shell = (title, body) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${h(title)}</title><style>
*{box-sizing:border-box}body{margin:0;background:#eef3f1;color:#1d2b27;font:15px/1.8 "Hiragino Kaku Gothic ProN","Yu Gothic UI",Meiryo,sans-serif}main{max-width:760px;margin:28px auto;background:#fff;border-radius:16px;padding:36px 40px}
h1{margin:0 0 22px;font-size:24px;letter-spacing:.3em;text-align:center;color:#0d5b47}.top{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}.to{font-size:17px;font-weight:700}.from{font-size:13px}.sum{margin:24px 0 14px;padding:12px 18px;border-radius:12px;background:#e4f4ed;display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}.sum b{font-size:25px;color:#0d5b47}
table{width:100%;border-collapse:collapse}th,td{padding:9px 8px;border-bottom:1px solid #d5e1dc;text-align:left}th{font-size:13px;color:#4d6961}.n{text-align:right;white-space:nowrap}dl{display:grid;grid-template-columns:auto 1fr;gap:4px 18px;margin:22px 0 0}dt{color:#4d6961}dd{margin:0}.p{margin:22px 0 0;font-size:13px;color:#4d6961}
@media(max-width:600px){main{margin:0;border-radius:0;padding:26px 18px}}@media print{body{background:#fff}main{margin:0;max-width:none}.sum{border:1px solid #0d5b47}}</style></head><body><main>${body}</main></body></html>`;
export const goneHtml = () => shell("お見積書", `<p>このお見積書は、いまはご覧いただけません（有効期限が過ぎたか、取り下げられています）。</p><p>お手数ですが、メールの送り主までご連絡ください。</p>`);
export function quoteHtml(m) {
  const q = m.quote;
  return shell("お見積書（MOCHICA ご契約更新）", `<h1>御見積書</h1><div class="top"><div><div class="to">${h(m.company)} 御中</div>${m.person ? `<div>${h(m.person)} 様</div>` : ""}</div>
<div class="from">発行日：${jaDate(q.date)}<br>株式会社ネオキャリア<br>MOCHICA事業部　${h(m.sender_name)}<br>${h(m.sender)}</div></div>
<div class="sum"><span>お見積もり金額（税込）</span><b>${yen(q.total)}</b></div>
<table><thead><tr><th>品目</th><th class="n">数量</th><th class="n">金額（税抜）</th></tr></thead><tbody>${q.items.map((x) => `<tr><td>${h(x.name)}</td><td class="n">1</td><td class="n">${yen(x.price)}</td></tr>`).join("")}
<tr><td colspan="2" class="n">小計</td><td class="n">${yen(q.sum)}</td></tr><tr><td colspan="2" class="n">消費税（10%）</td><td class="n">${yen(q.tax)}</td></tr><tr><td colspan="2" class="n"><strong>合計（税込）</strong></td><td class="n"><strong>${yen(q.total)}</strong></td></tr></tbody></table>
<dl><dt>ご契約期間</dt><dd>${jaDate(q.from)}〜${jaDate(q.to)}</dd><dt>有効期限</dt><dd>${jaDate(q.valid)}</dd></dl>
<p class="p">お申し込みのお手続きは、担当者よりご案内いたします。ご不明な点は、メールへのご返信でお問い合わせください。</p>`);
}

// 送ったメールの控え。draft＝確認画面に出しただけ／sending＝送っている途中／unknown＝届いたか分からない／failed＝送れなかった
//   お客様あての1通目は「会社×更新月×種類」で1つ、送り直しは「どの1通の送り直しか」で1つ。同時に2人が押しても、2通目はここで止まる
const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_mails (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, cycle TEXT NOT NULL, kind TEXT NOT NULL, trial BOOLEAN NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
     to_addr TEXT NOT NULL, person TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL, body TEXT NOT NULL, quote JSONB, token TEXT, valid DATE,
     sender TEXT NOT NULL, sender_name TEXT NOT NULL DEFAULT '', gmail_id TEXT NOT NULL DEFAULT '', err TEXT NOT NULL DEFAULT '', resend_of BIGINT, resend_why TEXT NOT NULL DEFAULT '',
     revoked_at TIMESTAMPTZ, revoked_by TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mc_cs_mails_one ON mc_cs_mails (aid, cycle, kind) WHERE NOT trial AND resend_of IS NULL AND status IN ('sending','sent','unknown')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mc_cs_mails_re ON mc_cs_mails (resend_of) WHERE NOT trial AND resend_of IS NOT NULL AND status IN ('sending','sent','unknown')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mc_cs_mails_token ON mc_cs_mails (token)`,
  `CREATE INDEX IF NOT EXISTS mc_cs_mails_aid ON mc_cs_mails (aid, id DESC)`,
];
const DRAFT_MIN = 30, STUCK_MIN = 10;
// 送れなかったと言い切れるエラーか。言い切れないもの（途中で切れた・Gmail 側の 5xx）は、届いているかもしれないので「分からない」にする
export const surelyFailed = (e) => !!(e && (e.needScope || /未連携|^Google refresh \d|^Gmail送信 4(?!08)\d\d/.test(String(e.message || ""))));

export function registerMcCsMail(app, deps) {
  const { P, guard, who, acctOf, rowEnd, stages, sfQueryAll, isAdmin = () => false, hist = async () => {}, touch = () => {}, renewAdvance = async () => null, peopleOf = async () => [], sfOperator = async () => "", sfActor = async (req) => req.user } = deps;
  const settings = deps.getSettings || getSettings, google = deps.isConnected || isConnected, gmail = deps.gmailSend || gmailSendRaw, fromOf = deps.fromOf || getPrimaryEmail, pageOpen = deps.pageOpen ?? PAGE_OPEN;
  const now = deps.now || Date.now, base = () => String(process.env.PUBLIC_URL || "").replace(/\/+$/, "");
  const today = () => new Date(now() + 9 * 3600e3).toISOString().slice(0, 10);
  const esc = (v) => "'" + String(v).replace(/[^0-9A-Za-z]/g, "") + "'";
  const owner = async (req) => (await sfOperator().catch(() => "")) || (await sfActor(req));
  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  const stageNow = async () => stageOf(((await P().query(`SELECT val FROM mc_cs_conf WHERE key='mailStage'`)).rows[0] || {}).val);
  const sentAids = async () => (await P().query(`SELECT DISTINCT aid FROM mc_cs_mails WHERE NOT trial AND status IN ('sending','sent','unknown')`)).rows.map((r) => r.aid);
  const pageUrl = (t) => `${base()}/mq/${t}`;
  const bad = (status, m) => Object.assign(new Error(m), { status });

  // 価格表はめったに変わらないので1時間おぼえる。読めなかったときは、古い金額で出さずに止める
  let price = { at: 0, v: null };
  async function prices(req) {
    if (price.v && now() - price.at < 3600e3) return price.v;
    const names = Object.values(ITEMS).map((x) => `'${x.sf}'`).join(",");
    const rows = await sfQueryAll(await owner(req), `SELECT Product2.Name, UnitPrice FROM PricebookEntry WHERE Pricebook2.Name = '${PRICEBOOK}' AND IsActive = true AND Product2.Name IN (${names})`, 50);
    price = { at: now(), v: priceMap(rows) };
    return price.v;
  }
  async function senderOf(req) {
    const u = String(req.user).toLowerCase(), name = await who(req), st = await settings().catch(() => ({})), own = ((st && st.mcSenders) || {})[u] || {};
    const sei = own.sei || rosterSei(name, []) || String(name).trim().split(/[\s　]+/)[0];
    return { name, nanori: `株式会社ネオキャリアの${sei}`, sig: own.sig ? String(own.sig).replace(/\{メール\}/g, u) : apoMailSig({ name, sei, romaji: own.romaji || "", email: u, mobile: own.mobile || "" }) };
  }
  // 自分の日程調整 URL（mcbookme.js の表を読むだけ）。まだだれも作っていなければ表も無い
  async function bookUrl(req) {
    try {
      const p = (await P().query(`SELECT slug, closed FROM mc_book_me WHERE owner=$1`, [String(req.user).toLowerCase()])).rows[0];
      if (!p) return { stop: "自分の日程調整 URL がまだありません。MOCHICALL の「自分の日程調整URL」で作ってください。" };
      if (p.closed) return { stop: "自分の日程調整 URL は受付を止めています。MOCHICALL の「自分の日程調整URL」で再開してください。" };
      if (!base()) return { stop: "サーバーの公開 URL（PUBLIC_URL）が設定されていないので、日程調整 URL を出せません。管理者に伝えてください。" };
      return { url: `${base()}/mb/${p.slug}` };
    } catch (e) { if (e.code === "42P01") return { stop: "自分の日程調整 URL がまだありません。MOCHICALL の「自分の日程調整URL」で作ってください。" }; throw e; }
  }

  // どちらの入口も同じものを作り直す（金額・期間・止める理由は画面から受け取らない）
  async function build(req) {
    await ready();
    const b = req.body || {}, kind = String(b.kind || ""), cycle = String(b.cycle || "");
    if (!KINDS[kind]) throw bad(400, "メールの種類が分かりません。画面を読み直してください。");
    const acct = await acctOf(req, String(b.aid || ""));
    if (!acct) throw bad(404, "その会社は顧客リストに見つかりませんでした。画面を読み直してください。");
    if (!YM.test(cycle)) throw bad(400, "この会社は更新月が分からないので、更新のメールを作れません。更新月を確かめてください。");
    const [sh, rnr] = await Promise.all([P().query(`SELECT plan_before FROM mc_cs_sheet WHERE aid=$1 AND cycle=$2`, [acct.aid, cycle]), P().query(`SELECT aid, cycle, stage, plan_after, rate, kakudo FROM mc_cs_renew WHERE aid=$1`, [acct.aid])]);
    if (!sh.rows[0] && rowEnd(acct.row) !== cycle) throw bad(409, "更新月が変わっています。画面を読み直してから、もう一度開いてください。");
    const rn = rnr.rows.find((x) => x.cycle === cycle) || {}, sfId = /^001/.test(acct.aid) ? acct.aid : "", stops = [], warns = [], alerts = [];
    const sf = async (q, n, what) => { if (!sfId) return []; try { return await sfQueryAll(await owner(req), q, n); } catch { stops.push(`SF の${what}を読めませんでした。少し待ってから、もう一度開いてください。`); return []; } };
    const [people, contacts0, sender, conn, onbs, stage, aids, mails, from] = await Promise.all([peopleOf(acct.aid), sf(`SELECT Id, Name, Email FROM Contact WHERE AccountId = ${esc(sfId)} AND Email != null LIMIT 200`, 200, "取引先責任者"), senderOf(req), google(req.user).catch(() => false),
      sf(`SELECT Id, Account__c, CreatedDate, OB_Cancellation__c, front_PIC__c, front_PIC__r.Name, front_PIC__r.Email, front_PIC__r.AccountId, front_PIC__r.Account.Name FROM Onboading__c WHERE Account__c = ${esc(sfId)} ORDER BY CreatedDate DESC LIMIT 20`, 20, "窓口"),
      stageNow(), sentAids(), P().query(`SELECT id, cycle, status, to_addr, sender_name, at, sent_at FROM mc_cs_mails WHERE aid=$1 AND kind=$2 AND NOT trial AND status IN ('sending','sent','unknown') ORDER BY id DESC LIMIT 20`, [acct.aid, kind]), Promise.resolve(fromOf(req.user)).catch(() => "")]);
    // 宛先のはじめの値は窓口。試し送りの段階では自分だけ
    const fr = frontOf(onbs, sfId, today()), front = fr.front, me = low(req.user);
    const contacts = front && front.email && !contacts0.some((c) => String(c.Id).slice(0, 15) === front.id.slice(0, 15)) ? [{ Id: front.id, Name: front.name, Email: front.email }, ...contacts0] : contacts0;
    const main = people.find((p) => p.status === "active" && p.main), mainMail = main ? main.email || (contacts.find((c) => p15(c.Id) === main.sfid) || {}).Email || "" : "";
    const frontLeft = !!front && people.some((p) => p.status === "left" && p.sfid && p.sfid === p15(front.id));
    const first = front && front.email && !frontLeft ? front : mainMail ? { name: main.name, email: mainMail } : { name: front && !frontLeft ? front.name : "", email: "" };
    const to = String(b.to !== undefined ? b.to : stage === 1 ? me : first.email).trim(), person = line(b.person !== undefined ? b.person : first.name, 60);
    const g = gate({ stage, user: me, to, kind, aid: acct.aid, aids, pageOpen });
    if (g.stop) stops.push(g.stop);
    if (!g.trial) { const t = checkTo(to, { people, contacts }); if (t.stop) stops.push(t.stop); if (t.warn) warns.push(t.warn); if (!t.stop && front && front.email && low(front.email) !== low(to)) warns.push(`SF の窓口（${front.name} ${front.email}）とは別の宛先です。`); }
    warns.push(...fr.notes);
    if (frontLeft) warns.push(`窓口の ${front.name} さんは「担当を外れた」と記録されています。`);
    if (main && front && main.sfid !== p15(front.id)) warns.push(`CS管理で「今の採用担当」になっているのは、窓口とは別の ${main.name} さんです。`);
    // 前に送っていないか。同じ更新月なら理由を入れたときだけ送り直せる。更新月があとから直されると鍵が変わるので、直近90日の別の月の分も知らせる
    const prev = mails.rows.find((x) => x.cycle === cycle) || null, near = mails.rows.find((x) => x.cycle !== cycle && now() - new Date(x.at).getTime() < 90 * 864e5), why = line(b.why, 200);
    if (prev && !g.trial) {
      if (prev.status !== "sent") stops.push(`${jaAt(prev.at)} に送った前の1通が、届いたか分からないままです。先に「お客様へのメール」の控えで、届いたかどうかを選んでください。`);
      else { warns.push(`もう ${jaAt(prev.sent_at || prev.at)} に ${prev.sender_name} さんが ${prev.to_addr} へ送っています。`); if (!why) stops.push("送り直しになります。送り直す理由を入れてください。"); }
    }
    if (near && !g.trial) warns.push(`この会社には、${jaAt(near.at)} にも別の更新月（${near.cycle}）の同じ種類のメールを送っています。`);
    if ((picStates(people).get(acct.aid) || {}).k === "vacant") warns.push("前の採用担当が外れて、後任が分かっていない会社です。宛先を確かめてください。");
    if (!conn) stops.push("あなたの Google 連携がまだです。設定 → 外部連携 → Google でつないでください。");
    if (["churn", "cancel"].includes(acct.row.state)) stops.push("解約・キャンセルになっている会社です。");
    if (rn.kakudo === "✕") alerts.push(`CS管理シートの確度が ✕（更新しない）の会社です。${kind === "quote" ? "更新の見積もり" : "更新の日程調整メール"}を送ってよいか、もう一度確かめてください。`);
    else { const lost = lostBefore(lostIndex(rnr.rows), acct.aid, cycle); if (lost) alerts.push(`前の更新（${lost}）の確度が ✕ になっている会社です。送ってよいか、もう一度確かめてください。`); }
    if (termOf(cycle, today()).end < today()) warns.push("有料終了月を過ぎています。更新月が正しいか確かめてください。");
    const at = stages.indexOf(rn.stage || stages[0]), sentAt = stages.indexOf(STAGE_OF[kind]);
    if (at >= sentAt) warns.push(`更新管理は、もう「${rn.stage}」まで進んでいます。同じメールを前に送っていないか確かめてください。`);
    let url = "", quote = null, form = null;
    if (kind === "sched") { const u = await bookUrl(req); url = u.url || ""; if (u.stop) stops.push(u.stop); }
    else {
      const before = (sh.rows[0] && sh.rows[0].plan_before) || (acct.row.csvRow || {}).plan || "";
      const last = lastDeal(await sf(`SELECT OpportunityId, Opportunity.CloseDate, Product2.Name, UnitPrice FROM OpportunityLineItem WHERE Opportunity.AccountId = ${esc(sfId)} AND Opportunity.IsWon = true ORDER BY Opportunity.CloseDate DESC LIMIT 60`, 60, "前回の受注の品目"));
      const plan = b.plan !== undefined ? String(b.plan) : planOf(rn.plan_after) || (before ? planOf(before) : last && last.plan) || "";   // もう売っていないプランの会社は空にして、人に選んでもらう（12/25 オーナー）
      const opts = Array.isArray(b.opts) ? b.opts.map(String) : ((last && last.opts) || []).filter((k) => k !== "richMenu" || plan === "ミニマムプラン");
      const pr = await prices(req).catch(() => null);
      const q = quoteOf({ plan, opts, prices: pr, cycle, today: today() });
      if (q.error) stops.push(q.error); else quote = q.v;
      if (!planOf(before) && before) warns.push(`今のプラン「${line(before, 60)}」は、もう売っていません。更新後のプランを確かめてください。`);
      if (last && last.plan && plan && last.plan !== plan) warns.push(`前回の受注（${last.at}）は${last.plan}でした。`);
      if (Number(rn.rate) > 0) warns.push("内部取引率が入っている会社です。お客様に出す金額が定価でよいか確かめてください。");
      form = { plan, opts, before, last, plans: PLANS.map((k) => ({ k, label: ITEMS[k].label, price: (pr || {})[k] || null })), options: OPTS.map((k) => ({ k, label: ITEMS[k].label, price: (pr || {})[k] || null })) };
    }
    const text = draftText({ kind, company: acct.name, person, ...sender, url, cycle, quote });
    if (kind === "quote" && !base()) stops.push("サーバーの公開 URL（PUBLIC_URL）が設定されていないので、見積書ページの URL を出せません。管理者に伝えてください。");
    return { acct, out: { ok: true, kind, title: KINDS[kind], aid: acct.aid, company: acct.name, cycle, from: from || String(req.user), to, self: me, person, trial: g.trial, stage, front, senderName: sender.name, prev, why, ...text, url, quote, form, stops, warns, alerts } };
  }
  const run = (fn) => guard(async (req, res) => {
    try { await ready(); if (!canUse(await stageNow(), req.user)) throw bad(403, "この機能は、いまは試し送りの段階なので使えません。"); await fn(req, res); }
    catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
  });
  // 1) 宛先と文面のたたき台
  app.post("/api/mochica/cs/mail/draft", run(async (req, res) => { res.json((await build(req)).out); }));
  // 2) 直したあとの最終の中身。止める理由が無ければ、見せたものをそのまま控えて番号を返す（まだ送らない）
  app.post("/api/mochica/cs/mail/check", run(async (req, res) => {
    const { out: r } = await build(req), subject = line(req.body.subject, 200), token = r.quote ? newToken() : null;
    let body = para(req.body.body, 8000);
    if (token) {
      // 「直す」で戻って確かめ直すと、前の URL が本文に残っている。いったん印に戻してから、新しい URL を入れる
      const old = new RegExp(`${base().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/mq/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`, "g");
      body = body.replace(old, PAGE_MARK);
      if (!body.includes(PAGE_MARK)) r.stops.push("本文に、見積書ページの URL がありません。「文面を作り直す」を押してください。");
      body = body.split(PAGE_MARK).join(pageUrl(token));
    }
    if (!subject || !body) r.stops.push("件名と本文を入れてください。");
    if (/\{[^{}\n]{1,20}\}/.test(subject + body)) r.stops.push("本文に、差し込みの印（{ }）が残っています。");
    if (r.url && !body.includes(r.url)) r.stops.push("本文に、日程調整の URL がありません。");
    // 本文を手で直して、見積もりの中身と食い違ったまま送らないように
    if (r.quote && ![yen(r.quote.sum), yen(r.quote.tax), yen(r.quote.total), jaDate(r.quote.from), jaDate(r.quote.to), jaDate(r.quote.valid), ...r.quote.items.map((x) => `${x.name}：${yen(x.price)}`)].every((s) => body.includes(s))) r.stops.push("本文の金額・契約期間・有効期限が、選んだプランの見積もりと合っていません。「文面を作り直す」を押してください。");
    let id = null;
    if (!r.stops.length) id = Number((await P().query(`INSERT INTO mc_cs_mails (aid, cycle, kind, trial, to_addr, person, company, subject, body, quote, token, valid, sender, sender_name, resend_of, resend_why) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::date,$13,$14,$15,$16) RETURNING id`,
      [r.aid, r.cycle, r.kind, r.trial, r.to, r.person, r.company, subject, body, r.quote ? JSON.stringify(r.quote) : null, token, r.quote ? r.quote.valid : null, low(req.user), r.senderName, !r.trial && r.prev ? r.prev.id : null, r.trial ? "" : r.why])).rows[0].id);
    res.json({ ...r, subject, body, pageUrl: token ? pageUrl(token) : "", id, ready: !!id });
  }));
  // 確認画面から、お客様に見えるページを先に見る（下書きの間は /mq/ では開けない）。見られるのは作った本人だけ
  app.get("/api/mochica/cs/mail/preview/:id", run(async (req, res) => {
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND sender=$2 AND quote IS NOT NULL`, [idOf(req.params.id), low(req.user)])).rows[0];
    if (!m) throw bad(404, "見積書が見つかりませんでした。");
    res.set(PAGE_HEAD).type("html").send(quoteHtml({ ...m, quote: obj(m.quote) }));
  }));
  // 送れたあとの控え：活動記録に残し、更新管理の段階を前へだけ進める。ここで失敗してもメールは送り直さない
  async function afterSent(req, m) {
    try {
      await hist(m.aid, m.sender_name, "mail", `${KINDS[m.kind]}を ${m.to_addr} に送った（更新 ${m.cycle}）${m.quote ? `・税込 ${yen(obj(m.quote).total)}` : ""}${m.resend_why ? `・送り直し：${m.resend_why}` : ""}`);
      const acct = await acctOf(req, m.aid);
      if (acct) await renewAdvance(acct, STAGE_OF[m.kind], m.sender_name, { cycle: m.cycle, why: `${KINDS[m.kind]}を送った` });
      touch(); return "";
    } catch (e) { console.error("[mccsmail] 送ったあとの控え", m.id, e.message); return "メールは送れましたが、更新管理の段階を進められませんでした。手で直してください（送り直さないでください）。"; }
  }
  // 段階2の「5社まで」を数えてから押さえるまでに、ほかの1通が割り込まないよう、1件ずつ順番に
  let tail = Promise.resolve();
  const inTurn = (fn) => { const r = tail.then(fn); tail = r.catch(() => {}); return r; };
  // 3) 送る。受け取るのは控えの番号だけ。送るのは、確認画面に出した中身そのもの
  app.post("/api/mochica/cs/mail/send", run(async (req, res) => {
    const id = idOf((req.body || {}).id), me = low(req.user);
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND sender=$2`, [id, me])).rows[0];
    if (!m) throw bad(404, "確認した内容が見つかりませんでした。もう一度「この内容を確かめる」からやり直してください。");
    if (m.status !== "draft") throw bad(409, "この1通は、もう送る操作が済んでいます。二重には送りません。");
    if (now() - new Date(m.at).getTime() > DRAFT_MIN * 60e3) throw bad(409, `確認してから${DRAFT_MIN}分たちました。もう一度「この内容を確かめる」を押してください。`);
    // 見せてから押すまでに、宛先・段階・価格・会社の状態が変わっていないか、作り直して比べる
    const q = obj(m.quote), { out: n } = await build(Object.assign(Object.create(req), { body: { kind: m.kind, aid: m.aid, cycle: m.cycle, to: m.to_addr, person: m.person, why: m.resend_why, ...(q ? { plan: q.plan, opts: q.opts } : {}) } }));
    if (n.stops.length) throw bad(409, `送りませんでした：${n.stops[0]}`);
    const same = n.trial === m.trial && canon(n.quote) === canon(q) && (!n.url || m.body.includes(n.url)) && (m.trial || String((n.prev || {}).id || "") === String(m.resend_of || ""));
    if (!same) throw bad(409, "確認したあとに内容が変わりました。送らずに止めています。もう一度確かめてください。");
    await inTurn(async () => {
      const g = gate({ stage: await stageNow(), user: me, to: m.to_addr, kind: m.kind, aid: m.aid, aids: await sentAids(), pageOpen });
      if (g.stop || g.trial !== m.trial) throw bad(409, `送りませんでした：${g.stop || "宛先を確かめ直してください。"}`);
      let got; try { got = await P().query(`UPDATE mc_cs_mails SET status='sending', at=now() WHERE id=$1 AND status='draft' RETURNING id`, [id]); }
      catch (e) { if (e.code === "23505") throw bad(409, "ほかの人が、同じメールを先に送っています。二重には送りません。画面を読み直してください。"); throw e; }
      if (!got.rows[0]) throw bad(409, "この1通は、もう送る操作が済んでいます。二重には送りません。");
    });
    let sent;
    try { sent = await gmail(me, { to: m.to_addr, subject: m.subject, bodyText: m.body }); }
    catch (e) {
      const fail = surelyFailed(e), err = line(e.message, 200);
      await P().query(`UPDATE mc_cs_mails SET status=$2, err=$3 WHERE id=$1`, [id, fail ? "failed" : "unknown", err]).catch(() => {});
      console.error("[mccsmail] 送れませんでした", id, fail ? "failed" : "unknown", err);
      throw bad(502, fail ? `メールは送れていません（${err}）。直してから、もう一度確かめて送ってください。` : "送れたかどうか分かりませんでした。Gmail の「送信済み」を見て、控えの「届いていた」「送れていなかった」を選んでください。選ぶまで送り直しはできません。");
    }
    let warn = "";
    try { await P().query(`UPDATE mc_cs_mails SET status='sent', sent_at=now(), gmail_id=$2 WHERE id=$1`, [id, String((sent && sent.id) || "")]); }
    catch (e) { console.error("[mccsmail] 送った印を残せませんでした", id, e.message); warn = "メールは送れましたが、送った印を残せませんでした。送り直さないでください。"; }
    if (!m.trial) warn = warn || (await afterSent(req, m));   // 試し送りは、お客様に送ったことにしない（活動記録・段階は動かさない）
    console.log(`[mccsmail] 送信 ${id} ${m.kind}${m.trial ? "（試し送り）" : ""} 会社 ${m.aid}`);
    res.json({ ok: true, sent: true, trial: m.trial, to: m.to_addr, warn });
  }));
  // その会社の控え（下書きは出さない）
  app.get("/api/mochica/cs/mail/log/:aid", run(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || "")); if (!acct) throw bad(404, "その会社は顧客リストに見つかりませんでした。");
    const rows = (await P().query(`SELECT id, cycle, kind, trial, status, to_addr, subject, sender, sender_name, err, token, to_char(valid,'YYYY-MM-DD') AS valid, revoked_at, at, sent_at FROM mc_cs_mails WHERE aid=$1 AND status <> 'draft' ORDER BY id DESC LIMIT 20`, [acct.aid])).rows;
    res.json({ ok: true, rows: rows.map(({ token, sender, ...x }) => ({ ...x, status: stuck(x) ? "unknown" : x.status, mine: sender === low(req.user) || !!isAdmin(req), page: token && live({ ...x, token }, today()) ? pageUrl(token) : "", ended: !!token && !live({ ...x, token }, today()) })) });
  }));
  const stuck = (m) => m.status === "sending" && now() - new Date(m.at).getTime() > STUCK_MIN * 60e3;   // 送っている途中でサーバーが入れ替わったもの
  const own = async (req) => {
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND status <> 'draft'`, [idOf((req.body || {}).id)])).rows[0];
    if (!m) throw bad(404, "その控えが見つかりませんでした。画面を読み直してください。");
    if (m.sender !== low(req.user) && !isAdmin(req)) throw bad(403, "送った本人か管理者だけができます。");
    return m;
  };
  // 見積書ページを見られなくする（まちがえて送ったとき）
  app.post("/api/mochica/cs/mail/revoke", run(async (req, res) => {
    const m = await own(req); if (!m.token) throw bad(400, "見積書ページの無いメールです。");
    const by = await who(req), u = await P().query(`UPDATE mc_cs_mails SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL RETURNING id`, [m.id, by]);
    if (u.rows[0] && !m.trial) await hist(m.aid, by, "mail", `見積書ページを見られなくした（${m.to_addr} に送った分）`).catch(() => {});
    res.json({ ok: true });
  }));
  // 届いたか分からない1通を、人が Gmail の送信済みを見て決める
  app.post("/api/mochica/cs/mail/settle", run(async (req, res) => {
    const m = await own(req), yes = req.body.sent === true;
    if (m.status !== "unknown" && !stuck(m)) throw bad(409, "この1通は、もう決まっています。画面を読み直してください。");
    const u = await P().query(`UPDATE mc_cs_mails SET status=$2, sent_at=CASE WHEN $3::boolean THEN at END WHERE id=$1 AND status=$4 RETURNING id`, [m.id, yes ? "sent" : "failed", yes, m.status]);
    if (!u.rows[0]) throw bad(409, "ほかの人が先に決めました。画面を読み直してください。");
    res.json({ ok: true, warn: yes && !m.trial ? await afterSent(req, m) : "" });
  }));
  // 段階を変える（管理者だけ）。上げるのは1つずつ。下げるのはいつでも
  app.put("/api/mochica/cs/mail/stage", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "段階を変えられるのは管理者だけです。" });
    const to = Number((req.body || {}).stage), cur = await stageNow();
    if (!STAGES[to]) return res.status(400).json({ error: "段階は 1・2・3 のどれかにしてください。" });
    if (to > cur + 1) return res.status(400).json({ error: "段階は1つずつ上げてください。" });
    const by = await who(req);
    await P().query(`INSERT INTO mc_cs_conf (key, val, updated_by) VALUES ('mailStage', $1::jsonb, $2) ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val, updated_by=EXCLUDED.updated_by, updated_at=now()`, [JSON.stringify({ stage: to }), by]);
    await hist("*", by, "edit", `お客様へのメールの段階：${cur}（${STAGES[cur]}）→ ${to}（${STAGES[to]}）`).catch(() => {});
    res.json({ ok: true, stage: to });
  }));

  // ---- お客様が開く見積書ページ。読むだけで、何も書かない ----
  app.get("/mq/:token", async (req, res) => {
    res.set(PAGE_HEAD).type("html");
    try {
      const t = String(req.params.token || "");
      const m = TOKEN_RE.test(t) ? (await P().query(`SELECT *, to_char(valid,'YYYY-MM-DD') AS valid FROM mc_cs_mails WHERE token=$1`, [t])).rows[0] : null;
      if (!m || !live(m, today())) return res.status(m ? 410 : 404).send(goneHtml());
      res.send(quoteHtml({ ...m, quote: obj(m.quote) }));
    } catch (e) {
      if (e.code === "42P01") return res.status(404).send(goneHtml());   // まだ1通も作っていない
      console.error("[mccsmail] 見積書ページ", e.message);
      res.status(500).send(shell("お見積書", "<p>いまページを表示できませんでした。少し時間をおいて、もう一度お開きください。</p>"));
    }
  });
  return { me: async (req) => { const stage = await stageNow().catch(() => 1); return { mail: canUse(stage, req.user), mailStage: stage, mailStages: STAGES }; } };
}
