// CS管理：ワンボタンの「日程調整メール」と「更新見積もり」（2026-12-25 福井さん・オーナー「このままで進める」）。
//   送るのは、人が確認画面を見て「この1通を送る」を押したときの1通だけ。自動送信・一斉送信は無い（このファイルに繰り返し送る処理を足さないこと）。
//   流れ：draft（たたき台）→ check（最終の中身を mc_cs_mails に下書きとして控える）→ 人が見る → send（控えた中身をそのまま送る）。
//     send は控えの番号しか受け取らない。画面で見たものと違う宛先・本文・金額が送られる道を作らないため。
//   使える範囲は、だれのボタンかではなくサーバー側の段階（gate）で決める。画面だけで隠すと、直接呼べば送れてしまうため。
//   SF に書くのは、お客様に実際に送れた1通の活動だけ（writeSf）。試し送り・失敗・下書きでは書かない（12/25 オーナー「送ったメールの記録は SF にも残す」）。
//   迷ったら送らない：設定・SF・配信停止の台帳のどれかが読めないときは、止める理由に入れる。お金のかかる API・AI は使わない。決めごと：dev/mccs-mail-plan.md
import { createHash, randomBytes } from "node:crypto";
import { getSettings } from "./db.js";
import { isConnected, gmailSend as gmailSendRaw, getPrimaryEmail } from "./google.js";
import { createTask as sfCreateTask, sfUserIdByEmail } from "./salesforce.js";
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
// 段階を上げる・止めたものを再開するときに打ってもらう言葉。押しまちがいでお客様に送れるようにならないため
export const STAGE_WORDS = { 2: "お客様5社まで送れるようにする", 3: "全員がお客様に送れるようにする" }, RESUME_WORDS = "メールを再開する";
// 設定の行から、段階と「止まっている理由」を出す。行が無いのは初めの状態（段階1）。行があるのに読み取れないときは、どこまで許したのか分からないので全部止める
//   MC_CS_MAIL_OFF は、空・0・false・off のほかは何が入っていても止める（yes や「オン」と入れた人は、止めたつもりでいるため）
export function confOf(rows, env = {}) {
  const g = (k) => (rows || []).find((r) => r.key === k), s = g("mailStage"), x = g("mailStop"), n = s && s.val && typeof s.val === "object" ? s.val.stage : null;
  const bad = !!s && ![1, 2, 3].includes(n);
  const stop = !/^(|0|false|off)$/i.test(String(env.MC_CS_MAIL_OFF ?? "").trim()) ? "サーバーの設定（MC_CS_MAIL_OFF）で、お客様へのメールを全部止めています。"
    : bad ? "メールの段階の設定が読み取れないので、全部止めています。管理者が「試し送りだけに戻す」を押すと直ります。"
    : x && !(x.val && x.val.stop === false) ? `お客様へのメールを全部止めています${x.updated_by ? `（${x.updated_by} さんが止めました）` : ""}。` : "";
  return { stage: stageOf(s && s.val), stop, bad };
}
// 1日の上限（日本時間）。更新は月に100社ほどなので、ふつうの仕事では当たらず、作りの誤りや押しすぎのときに広がらない数にした
export const DAY = { me: 10, all: 30, company: 3, trial: 30 };
// c：今日の数と、これまでに送った会社。add：これから送る数（送る印を付けたあとに数え直すときは 0）
export function capStop({ stage, trial, aid, c, add = 1 }) {
  if (trial) return c.trial + add > DAY.trial ? `今日の試し送りが上限（${DAY.trial} 通）になりました。` : "";
  if (c.me + add > DAY.me) return `あなたが今日お客様に送れる上限（${DAY.me} 通）になりました。続きは明日送ってください。`;
  if (c.all + add > DAY.all) return `CS管理から今日お客様に送れる上限（全員で ${DAY.all} 通）になりました。続きは明日送ってください。`;
  if (c.company + add > DAY.company) return `この会社に今日送れる上限（${DAY.company} 通）になりました。`;
  const set = new Set(c.aids); set.add(aid);
  return stage === 2 && set.size > STAGE2_MAX ? `いまの段階で送れるのは ${STAGE2_MAX} 社までです。` : "";
}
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
//   宛先は、人の番号（SF の取引先責任者の Id か、採用担当者の控えの番号）で選ぶ。名前・メール・並び順では選ばない。
//   画面から届くのも番号だけで、名前とアドレスはサーバーがその番号から引き直す（会社の画面の並びが変わっても、別の人に送らないため。2026-12-25 夜に窓口の並びが変わる）
const nameKey = (v) => String(v || "").normalize("NFKC").replace(/\(.*?\)|\s+/g, "");
export const goneName = (c) => /退職|退社|異動|転籍/.test(String(c.Name || "")) || /退職|退社/.test(String(c.Title || ""));   // SF では名前に「（退職）」と書いて残している人がいる
// 宛名の「山田様」に、文面の「様」を重ねない
export const bareName = (v) => line(v, 60).replace(/[\s　]*(様|さま|さん|殿)$/, "").trim();
export function checkTo(to, { people = [], contacts = [], person = "" } = {}) {
  const a = String(to || "").trim().toLowerCase();
  if (!a) return { stop: "宛先を選んでください。" };
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(a)) return { stop: "宛先のメールアドレスの形が正しくありません（1つだけ入れてください）。" };
  if (!isLeadMail(a)) return { stop: "宛先が社内のメールアドレスになっています。" };
  const cs = contacts.filter((c) => low(c.Email) === a), ids = new Set(cs.map((c) => String(c.Id).slice(0, 15)));
  const ps = people.filter((p) => p.status !== "void" && (low(p.email) === a || (p.sfid && ids.has(p.sfid))));
  const left = ps.find((p) => p.status === "left");
  // 同じアドレスを今いる人も使っているとき（採用の共用アドレスなど）は止めない
  const alive = ps.some((p) => p.status === "active") || cs.some((c) => !people.some((p) => p.status === "left" && p.sfid === String(c.Id).slice(0, 15)));
  if (left && !alive) return { stop: `${left.name} さんは「担当を外れた」と記録されています（${left.reason || "理由は不明"}）。今の担当を選んでください。` };
  const now = ps.some((p) => p.status === "active");
  if (cs.length && cs.every(goneName) && !now) return { stop: `この宛先の人は、SF で「${line(cs[0].Name, 40)}」となっていて、退職か異動をしたようです。今の担当を選んでください。` };
  // 外れた人の控えに番号もメールも無いと上では当たらないので、名前でも見る
  const nm = new Set(cs.map((c) => nameKey(c.Name)).filter(Boolean)), lost = people.find((p) => p.status === "left" && nm.has(nameKey(p.name)));
  if (lost && !now && cs.length === 1) return { stop: `${lost.name} さんは「担当を外れた」と記録されています（${lost.reason || "理由は不明"}）。今の担当を選んでください。` };
  if (cs.some((c) => c.HasOptedOutOfEmail === true)) return { stop: "この宛先は、SF で「メール送信の除外（配信停止）」になっています。送ってよいか電話などで確かめて、SF の印を直してから送ってください。" };
  const alerts = [];
  if (cs.some((c) => c.IsEmailBounced === true)) alerts.push("この宛先は、SF に「前に送ったメールが届かなかった」と記録されています。アドレスが今も使われているか確かめてください。");
  const names = [...cs.map((c) => c.Name), ...ps.map((p) => p.name)].filter(Boolean), key = nameKey(person);
  if (key && names.length && !names.some((n) => { const k = nameKey(n); return k === key || k.startsWith(key) || key.startsWith(k); })) alerts.push(`この宛先は ${names[0]} さんのものですが、宛名は「${person} 様」になっています。宛先と宛名が合っているか確かめてください。`);
  if (!ps.length && !cs.length) return { stop: "この宛先は、この会社の取引先責任者にも採用担当者の一覧にもいません。" };
  return alerts.length ? { alerts } : {};
}
// この会社に送れる人の一覧と、はじめに選んでおく人。
//   SF の人は、取引先の Id（AccountId）が送る会社と同じ人だけ。窓口でも、別の取引先に付いている人は入れない（会社を取り違えて送らないため。直すのは SF の取引先）。
//   SF の番号が付いているのにこの会社の責任者にいない人（別の取引先の人を「今の採用担当」にしたとき）も入れない。
//   はじめに選ぶのは窓口、だめなら「今の採用担当」。どちらも番号で決め、どちらもいなければ空にして人が選ぶ（先頭の人を代わりに入れない）
export function recipientsOf({ sfId = "", people = [], contacts = [], front = null } = {}) {
  const acc = p15(sfId), own = new Map(), used = new Set(), list = [];
  for (const c of [...contacts, front]) if (acc && c && c.Id && p15(c.AccountId) === acc && !own.has(p15(c.Id))) own.set(p15(c.Id), c);
  const act = people.filter((p) => p.status === "active"), fid = front && front.Id ? p15(front.Id) : "";
  for (const [id, c] of own) {
    if (people.some((p) => p.status === "left" && p.sfid === id)) continue;
    // 同じ人が SF の番号なしで控えにも入っていることがある。名前もアドレスも同じときだけ1人にまとめる
    const p = act.find((x) => x.sfid === id) || act.find((x) => !x.sfid && !used.has(x.id) && nameKey(x.name) === nameKey(c.Name) && low(x.email) === low(c.Email)), email = String(c.Email || (p && p.email) || "").trim();
    if (p) used.add(p.id);
    if (email && (!goneName(c) || p)) list.push({ id: `c:${id}`, name: String(c.Name || ""), email, contactId: String(c.Id), front: id === fid, main: !!(p && p.main) });
  }
  for (const p of act) if (!p.sfid && !used.has(p.id) && String(p.email || "").trim()) list.push({ id: `p:${p.id}`, name: p.name, email: String(p.email).trim(), contactId: "", front: false, main: !!p.main });
  return { list, own: [...own.values()], first: (list.find((x) => x.front) || list.find((x) => x.main) || { id: "" }).id };
}
// 送る文面に、差し込みの抜けや別の会社の中身が残っていないか。止める理由を返す
export function textStops({ subject = "", body = "", company = "", person = "", kind, url = "", base = "" }) {
  const out = [], all = `${subject}\n${body}`, to = person ? `${person} 様` : "採用ご担当者 様";
  if (!company) out.push("会社名が空です。");
  // 1行目がこの会社の名前そのものか。「含まれているか」で見ると、「株式会社テスト商事」あての文面が「株式会社テスト」に送れてしまう
  else if (line(body.split("\n").find((x) => x.trim()) || "", 300).replace(/[\s　]*御中$/, "") !== line(company, 300)) out.push(`本文の1行目が、この会社の名前（${company}）だけになっていません。別の会社の文面が入っていないか確かめて、「文面を作り直す」を押してください。`);
  if (!body.includes(to)) out.push(`本文の宛名が「${to}」になっていません。「文面を作り直す」を押してください。`);
  if (/^[\s　]*(様|さま|さん|御中)[\s　]*$/m.test(body)) out.push("本文の宛名が空のまま（「様」だけ）になっています。");
  if (/\b(undefined|null|NaN)\b|Invalid Date|\[object /.test(all)) out.push("件名か本文に、差し込みに失敗した文字（undefined など）が残っています。");
  if (/(^|[^\d,.])[0０]円/.test(all)) out.push("件名か本文に「0円」があります。金額を確かめてください。");
  if (/[{｛][^{}｛｝]*[}｝]/.test(all)) out.push("件名か本文に、差し込みの印（{ }）が残っています。");
  const links = [...all.matchAll(/https?:\/\/[^\s　「」（）]+/g)].map((x) => x[0]).filter((u) => base && u.startsWith(base));
  if (links.some((u) => (/\/mb\//.test(u) && u !== url) || (kind !== "quote" && /\/mq\//.test(u)))) out.push("本文に、別の日程調整 URL か別の見積書の URL が入っています。「文面を作り直す」を押してください。");
  return out;
}
// 止めるほどではないが、人に見てもらう文面。本文を手で直したときに起きる。赤い注意（読んだ印を付けないと送れない）にする
//   金額は、見積もりに出てくる数のほかは全部知らせる（正しい見積もりの下に「特別価格 100,000円」と足された、など）
const UNIT = { 億: 1e8, 万: 1e4, 千: 1e3 };
export function textAlerts({ subject = "", body = "", quote = null } = {}) {
  const out = [], all = `${subject}\n${body}`.normalize("NFKC"), known = new Set(quote ? [quote.sum, quote.tax, quote.total, ...quote.items.map((x) => x.price)] : []);
  const marks = [...new Set([...(all.match(/【[^【】\n]*名[^【】\n]*】/g) || []), ...(all.match(/[○〇◯●]{2,}/g) || [])])];
  if (marks.length) out.push(`件名か本文に、書きかえ忘れに見える所があります（${marks.slice(0, 3).map((x) => line(x, 30)).join("・")}）。`);
  const money = [...all.matchAll(/([\d,.]*\d)[ \t]*([億万千]?)[ \t]*円/g), ...all.matchAll(/[¥\\][ \t]*([\d,.]*\d)([億万千]?)/g)].filter((x) => !known.has(Number(x[1].replace(/,/g, "")) * (UNIT[x[2]] || 1))).map((x) => x[0].trim());
  if (/(?<![\d,.])[一二三四五六七八九十百千]+[百千万億]*円/.test(all)) money.push("漢字で書いた金額");
  if (money.length) out.push(`件名か本文に、${quote ? "見積もりに無い" : ""}金額が書かれています（${[...new Set(money)].slice(0, 3).map((x) => line(x, 30)).join("・")}）。お客様に伝えてよい金額か確かめてください。`);
  return out;
}
// 確認画面に出した中身の印。送るときに同じ印が返ってこなければ、見せたものと違うので送らない
export const sealOf = (m) => createHash("sha256").update(JSON.stringify([Number(m.id), String(m.who_id || ""), low(m.to_addr), m.person || "", m.subject, m.body, canon(obj(m.quote)), !!m.trial])).digest("hex").slice(0, 32);

// ---- SF に残す活動 ----
//   付け先と件名は、CS の架電の記録（mccscall.js の sfTaskOf）と、CS が今まで手で残してきた「日付_メール_名前」にそろえる。
//   付け先はオンボーディング（無ければ取引先）。取引先責任者は、この会社の人のときだけ付ける（別の取引先の人を付けると、活動がその会社のものになるため）。
//   見積書の URL は残さない（SF を見られる人が、お客様向けのページを開けてしまうため）。控え番号は、同じ1通の活動を2件作らないための目印
export const sfMark = (id) => `CSMAIL-${Number(id)}`;
const NO_URL = (v) => String(v || "").replace(/https?:\/\/\S*\/mq\/\S*/g, "（見積書の URL は省きました）").replace(/\/mq\/[A-Za-z0-9_-]{20,}/g, "（省きました）");
export function sfMailTask(m, day) {
  const q = obj(m.quote);
  return { WhatId: m.what_id, ...(m.contact_id ? { WhoId: m.contact_id } : {}), Subject: `${day}_メール_${m.sender_name}`.slice(0, 255), Status: "完了", ActivityDate: day,
    Description: NO_URL([`[CS 更新] ${KINDS[m.kind]}を送った（更新 ${m.cycle.replace("-", "/")} 終了分）`, `宛先：${[m.person, m.to_addr].filter(Boolean).join("・")}`, `件名：${m.subject}`,
      q ? `お見積もり：${q.items.map((x) => x.name).join("、")}・税込 ${yen(q.total)}（有効期限 ${jaDate(q.valid)}）` : "", m.resend_why ? `送り直した理由：${m.resend_why}` : "", `（SHOBO の CS管理から記録・控え番号 ${sfMark(m.id)}）`].filter(Boolean).join("\n")) };
}

// ---- 窓口 ----
//   一覧と同じ選び方（pickOnb：解約の印が無い、いちばん新しいオンボーディング）で窓口を1人決め、気をつけることを文にする。
//   別の取引先の人・空・古いオンボーディングのときも止めずに知らせる（SF の直しがまだの会社があり、正しいかどうかは人にしか分からないため）
const FRONT_OLD_DAYS = 365;
export function frontOf(onbs, sfId, today) {
  const id = String(sfId || "").slice(0, 15), o = id ? pickOnb((onbs || []).map((x) => ({ ...x, Account__c: x.Account__c || id }))).get(id) : null;
  if (!o) return { front: null, onbId: "", canceled: false, notes: ["SF にオンボーディングが無い会社なので、窓口が分かりません。宛先を確かめてください。"] };
  const f = o.front_PIC__r || {}, at = String(o.CreatedDate || "").slice(0, 10), notes = [];
  const other = o.front_PIC__c && f.AccountId && String(f.AccountId).slice(0, 15) !== id ? (f.Account || {}).Name || "名前の分からない取引先" : "";
  if (!o.front_PIC__c) notes.push("SF のオンボーディングの窓口が空です。宛先を確かめてください。");
  else if (!f.Email) notes.push(`窓口の ${f.Name || "人"} さんに、メールアドレスが入っていません。`);
  if (other) notes.push(`窓口の ${f.Name || "人"} さんは、SF では別の取引先「${other}」の人です。別の取引先の人には、ここからは送れません。この会社の担当なら、SF でその人の取引先を直してください。`);
  if (o.OB_Cancellation__c) notes.push("窓口を取ったオンボーディングに、解約の印が付いています。");
  else if (at && (Date.parse(today) - Date.parse(at)) / 864e5 > FRONT_OLD_DAYS) notes.push(`窓口を取ったオンボーディングは ${jaDate(at)} に作られた古いものです。担当が変わっていないか確かめてください。`);
  return { front: o.front_PIC__c ? { id: String(o.front_PIC__c), name: f.Name || "", email: f.Email || "", other, at } : null, notes, onbId: String(o.Id || ""), canceled: !!o.OB_Cancellation__c,
    contact: o.front_PIC__c ? { Id: String(o.front_PIC__c), AccountId: f.AccountId, Name: f.Name, Title: f.Title, Email: f.Email, HasOptedOutOfEmail: f.HasOptedOutOfEmail, IsEmailBounced: f.IsEmailBounced } : null };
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
  // SF の活動（付け先・相手・活動の番号・書けなかった理由・最後に書こうとした時刻）と、確認画面に出した注意。列を足すのは数十行の小さな表だけ
  `ALTER TABLE mc_cs_mails ADD COLUMN IF NOT EXISTS what_id TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS contact_id TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS who_id TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS sf_task_id TEXT,
     ADD COLUMN IF NOT EXISTS sf_err TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS sf_try_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS seen JSONB`,
];
// 書けたか分からないまま切れたとき、SF 側の処理が終わるのを待ってから探し直す。
//   サーバーの通信は、返事が無くても5分ほどつながったままになる（こちらからは切れない）。その間に書き直すと活動が2件になるので、それより長く待つ
const SF_WAIT_MIN = 10, SF_TIMEOUT_MS = 60e3;   // 画面を待たせるのは1分まで
// SF に「作られていない」と言い切れるエラーか。言い切れないときは、少し待って、もう作られていないかを探してから書く
export const surelyNoTask = (e) => /未連携|^SF task 4(?!08)\d\d|^SF task: 項目を調整/.test(String((e && e.message) || ""));
const DRAFT_MIN = 30, STUCK_MIN = 10, SAME_MAX = 200;   // SAME_MAX：同じアドレスの人を SF から読む数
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
  const sfTimeout = deps.sfTimeoutMs || SF_TIMEOUT_MS;
  const createTask = deps.createTask || sfCreateTask, userIdByEmail = deps.sfUserIdByEmail || sfUserIdByEmail;
  // 設定はおぼえずに毎回読む（止めた・下げた直後の1通も止めるため）。読めなければここで失敗し、送らない
  const confNow = async () => confOf((await P().query(`SELECT key, val, updated_by FROM mc_cs_conf WHERE key IN ('mailStage','mailStop')`)).rows, process.env);
  const SENT = `status IN ('sending','sent','unknown')`;
  // 今日の数（日本時間）と、これまでにお客様へ送った会社
  async function counts(me, aid) {
    const [a, d] = await Promise.all([P().query(`SELECT DISTINCT aid FROM mc_cs_mails WHERE NOT trial AND ${SENT}`),
      P().query(`SELECT count(*) FILTER (WHERE NOT trial)::int AS all, count(*) FILTER (WHERE NOT trial AND sender=$1)::int AS me, count(*) FILTER (WHERE NOT trial AND aid=$2)::int AS company, count(*) FILTER (WHERE trial AND sender=$1)::int AS trial
        FROM mc_cs_mails WHERE ${SENT} AND (at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date`, [me, aid])]);
    return { ...d.rows[0], aids: a.rows.map((r) => r.aid) };
  }
  // 配信停止の台帳は2つある（メルマガの mail_optout・一斉配信の mc_mail_optout）。まだ作られていない表は「だれも止めていない」と読み、それ以外で読めないときは止める
  async function optedOut(addr) {
    for (const q of [`SELECT 1 FROM mail_optout WHERE email=$1`, `SELECT 1 FROM mc_mail_optout WHERE addr=$1`]) {
      try { if ((await P().query(q, [addr])).rows[0]) return true; } catch (e) { if (e.code !== "42P01") throw e; }
    }
    return false;
  }
  const pageUrl = (t) => `${base()}/mq/${t}`;
  const bad = (status, m) => Object.assign(new Error(m), { status });
  // 代理ログイン中は、本人になりすまして本人の Gmail から送れてしまう。段階1の「福井さんだけ」もすり抜けるので止める
  const byKey = (req) => !!req.viaToken || !/@/.test(String(req.user));   // API の鍵か、サーバーの中からの呼び出し
  const notProxy = (req) => { if (req.impersonatorFrom) throw bad(403, "代理ログイン中は、お客様へのメールの送信・取り消し・設定の変更はできません。自分のアカウントに戻ってください。");
    // API の鍵（AI や外の道具が使うもの）とサーバーの中からの呼び出しも通さない。送るのは、画面で確認した人だけ
    if (byKey(req)) throw bad(403, "お客様へのメールの送信・取り消し・設定の変更は、SHOBO の画面にログインした本人だけができます。"); };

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
    const u = String(req.user).toLowerCase(), name = await who(req), st = await settings().catch(() => null), own = ((st && st.mcSenders) || {})[u] || {};
    const sei = own.sei || rosterSei(name, []) || String(name).trim().split(/[\s　]+/)[0];
    const stop = !st ? "署名の設定を読めませんでした。少し待ってから、もう一度開いてください。" : !sei || /@/.test(name) ? "あなたの名前が登録されていないので、名乗りと署名を作れません。管理者にメンバーの名前を入れてもらってください。" : "";
    return { stop, name, nanori: `株式会社ネオキャリアの${sei}`, sig: own.sig ? String(own.sig).replace(/\{メール\}/g, u) : apoMailSig({ name, sei, romaji: own.romaji || "", email: u, mobile: own.mobile || "" }) };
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
    const me = low(req.user);
    const [people, contacts0, sender, conn, onbs, acs, conf, cnt, mails, from] = await Promise.all([peopleOf(acct.aid), sf(`SELECT Id, AccountId, Name, Title, Email, HasOptedOutOfEmail, IsEmailBounced FROM Contact WHERE AccountId = ${esc(sfId)} LIMIT 1000`, 1000, "取引先責任者"), senderOf(req), google(req.user).catch(() => false),
      sf(`SELECT Id, Account__c, CreatedDate, OB_Cancellation__c, front_PIC__c, front_PIC__r.Name, front_PIC__r.Title, front_PIC__r.Email, front_PIC__r.HasOptedOutOfEmail, front_PIC__r.IsEmailBounced, front_PIC__r.AccountId, front_PIC__r.Account.Name FROM Onboading__c WHERE Account__c = ${esc(sfId)} ORDER BY CreatedDate DESC, Id LIMIT 20`, 20, "窓口"),
      sf(`SELECT Id, acount_status__c FROM Account WHERE Id = ${esc(sfId)}`, 1, "取引先の状態"), confNow(), counts(me, acct.aid), P().query(`SELECT id, cycle, status, to_addr, sender_name, at, sent_at FROM mc_cs_mails WHERE aid=$1 AND kind=$2 AND NOT trial AND status IN ('sending','sent','unknown') ORDER BY id DESC LIMIT 20`, [acct.aid, kind]), Promise.resolve(fromOf(req.user)).catch(() => "")]);
    // 宛先のはじめの値は窓口。試し送りの段階では自分だけ
    const fr = frontOf(onbs, sfId, today()), front = fr.front, stage = conf.stage;
    if (conf.stop) stops.push(conf.stop);
    if (sender.stop) stops.push(sender.stop);
    const R = recipientsOf({ sfId, people, contacts: contacts0, front: fr.contact }), contacts = R.own, main = people.find((p) => p.status === "active" && p.main);
    const frontLeft = !!front && people.some((p) => p.status === "left" && p.sfid && p.sfid === p15(front.id));
    // 選ばれた番号から、名前とアドレスを引き直す。self は自分あての試し送り（宛名は、本番で入るはずの人の名前で見せる）
    const whoId = String(b.who !== undefined ? b.who : stage === 1 ? "self" : R.first), one = R.list.find((x) => x.id === (whoId === "self" ? R.first : whoId)) || null;
    const to = whoId === "self" ? me : one ? one.email : "", person = bareName(one ? one.name : "");
    if (whoId && whoId !== "self" && !one) stops.push("選んだ人は、いまこの会社に送れる相手ではありません（担当を外れた・退職した・別の取引先の人・メールアドレスが無い、のどれかです）。宛先を選び直してください。");
    // 画面に出していた相手と、いま引き直した相手が違えば止める（開いている間に SF や控えが直されたとき）
    if ((b.to !== undefined && low(b.to) !== low(to)) || (b.person !== undefined && bareName(b.person) !== person)) stops.push("画面に出していた宛先と、いまの宛先が違います。「文面を作り直す」を押して、もう一度確かめてください。");
    const g = gate({ stage, user: me, to, kind, aid: acct.aid, aids: cnt.aids, pageOpen }), cap = g.stop ? "" : capStop({ stage, trial: g.trial, aid: acct.aid, c: cnt });
    if (g.stop) stops.push(g.stop); if (cap) stops.push(cap);
    // 返信は送信元に届く。つないである Google が別の人のものだと、別の人の名前で届き、返信もその人へ行く
    if (conn && low(from) !== me) stops.push(from ? `つないである Google（${from}）が、あなたのアドレスと違います。このまま送ると、返信が別の受信箱に届きます。設定 → 外部連携 → Google で自分のアカウントにつなぎ直してください。` : "送信元のアドレスを確かめられませんでした。少し待ってから、もう一度開いてください。");
    if (!g.trial) {
      const t = checkTo(to, { people, contacts, person }), status = (acs[0] || {}).acount_status__c || "";
      if (t.stop) stops.push(t.stop); alerts.push(...(t.alerts || []));
      if (!t.stop && front && front.email && low(front.email) !== low(to)) warns.push(`SF の窓口（${front.name} ${front.email}）とは別の宛先です。`);
      // 同じアドレスの人を SF 全体から探す。会社に付いた人だけを見ると、重複や旧名の取引先のほうにだけ付いた配信停止・退職の印を見落とす
      if (to) {
        let read = true;
        const rows = (await sfQueryAll(await owner(req), `SELECT Id, Name, Title, AccountId, Account.Name, HasOptedOutOfEmail, IsEmailBounced FROM Contact WHERE Email = '${low(to).replace(/[\\']/g, "\\$&")}' LIMIT ${SAME_MAX}`, SAME_MAX).catch(() => { stops.push("SF で宛先の会社を確かめられませんでした。少し待ってから、もう一度開いてください。"); read = false; return []; })) || [];
        const mine = (x) => !!sfId && p15(x.AccountId) === p15(sfId), far = rows.filter((x) => !mine(x)), o = far[0], at = (x) => `別の取引先「${(x.Account || {}).Name || "名前の分からない取引先"}」`;
        // リードにだけ印が付いていることもある（商談になる前に断った人など）。本人が断っているのは同じなので止める
        const lead = (await sfQueryAll(await owner(req), `SELECT Id FROM Lead WHERE Email = '${low(to).replace(/[\\']/g, "\\$&")}' AND HasOptedOutOfEmail = true LIMIT 1`, 1).catch(() => { stops.push("SF のリードの配信停止を確かめられませんでした。少し待ってから、もう一度開いてください。"); return []; })) || [];
        if (lead.length) stops.push("この宛先は、SF のリードで「メール送信の除外（配信停止）」になっています。送ってよいか電話などで確かめてください。");
        if (rows.length >= SAME_MAX) stops.push("この宛先のアドレスは SF に多すぎて、配信停止の人がいるかを確かめきれません。別の宛先を選んでください。");
        // この会社の人も、この検索の結果で見る（会社の一覧は1,000人までなので、それより多い会社では見落とす）。一覧のほうでもう止まっていれば、同じことを2回出さない
        const out = far.find((x) => x.HasOptedOutOfEmail === true) || rows.find((x) => x.HasOptedOutOfEmail === true);
        if (out && !(t.stop && mine(out))) stops.push(`この宛先は、SF の${mine(out) ? "この会社の取引先責任者" : at(out)}のほうで「メール送信の除外（配信停止）」になっています。送ってよいか電話などで確かめて、SF の印を直してから送ってください。`);
        const gone = far.find(goneName), back = far.find((x) => x.IsEmailBounced === true);
        if (gone) alerts.push(`同じアドレスの人が、SF の${at(gone)}のほうでは「${line([gone.Name, gone.Title].filter(Boolean).join("・"), 60)}」となっていて、退職か異動をしたようです。今もこの会社の担当か確かめてください。`);
        if (back) alerts.push(`この宛先は、SF の${at(back)}のほうに「前に送ったメールが届かなかった」と記録されています。アドレスが今も使われているか確かめてください。`);
        if (read && !rows.length) alerts.push("SF に無い手入力のアドレスです。打ちまちがいがないか、この会社の人のものか確かめてください。");
        if (o && !rows.some(mine)) stops.push(`この宛先は、SF では${at(o)}の ${o.Name} さんのものなので送れません。この会社の担当なら、SF でその人の取引先を直してください。`);
      }
      if (await optedOut(low(to)).catch(() => { stops.push("配信停止の台帳を読めませんでした。少し待ってから、もう一度開いてください。"); return false; })) stops.push("この宛先は、当社からのメールの配信停止を申し出ています。送る必要があるときは、電話などで本人に確かめてください。");
      else if (!t.stop && contacts.some((c) => c.HasOptedOutOfEmail === true)) warns.push("この会社には、SF でメールの配信停止になっている人がほかにいます。");
      if (fr.canceled) stops.push("SF のオンボーディングに解約の印が付いている会社です。");
      if (status === "過去ユーザー") stops.push("SF の取引先が「過去ユーザー」（解約した会社）になっています。");
      else if (sfId && status !== "ユーザー") alerts.push(`SF の取引先の状態が「${status || "空"}」で、「ユーザー」になっていません。今も契約中の会社か確かめてください。`);
      const dup = (await P().query(`SELECT company FROM mc_cs_mails WHERE NOT trial AND ${SENT} AND lower(to_addr)=$1 AND aid<>$2 ORDER BY id DESC LIMIT 1`, [low(to), acct.aid])).rows[0];
      if (dup) alerts.push(`同じ宛先に、別の会社（${dup.company}）としてメールを送っています。会社を取り違えていないか確かめてください。`);
    }
    // SF に残すときの付け先。取引先責任者は、送る相手として選んだ人そのもの
    const whatId = fr.onbId || sfId, contactId = whoId !== "self" && one ? one.contactId : "";
    warns.push(...fr.notes);
    if (frontLeft) warns.push(`窓口の ${front.name} さんは「担当を外れた」と記録されています。`);
    if (main && front && main.sfid !== p15(front.id)) warns.push(`CS管理で「今の採用担当」になっているのは、窓口とは別の ${main.name} さんです。`);
    // 前に送っていないか。同じ更新月なら理由を入れたときだけ送り直せる。更新月があとから直されると鍵が変わるので、直近90日の別の月の分も知らせる
    const prev = mails.rows.find((x) => x.cycle === cycle) || null, near = mails.rows.find((x) => x.cycle !== cycle && now() - new Date(x.at).getTime() < 90 * 864e5), why = line(b.why, 200);
    if (prev && !g.trial) {
      if (prev.status !== "sent") stops.push(`${jaAt(prev.at)} に送った前の1通が、届いたか分からないままです。先に「お客様へのメール」の控えで、届いたかどうかを選んでください。`);
      else { warns.push(`もう ${jaAt(prev.sent_at || prev.at)} に ${prev.sender_name} さんが ${prev.to_addr} へ送っています。`); if (!why) stops.push("送り直しになります。送り直す理由を入れてください。"); if (kind === "quote") warns.push("送れたら、前に送った見積書ページは自動で見られなくなります。"); }
    }
    if (near && !g.trial) alerts.push(`この会社には、${jaAt(near.at)} にも別の更新月（${near.cycle}）の同じ種類のメールを送っています。${kind === "quote" ? "そのときの見積書ページは自動では取り消しません。まちがいなら、控えの「見積書を取り消す」を押してください。" : ""}`);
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
    return { acct, out: { ok: true, kind, title: KINDS[kind], aid: acct.aid, company: acct.name, cycle, from: from || String(req.user), who: whoId, to, self: me, person, list: R.list.map(({ id, name, email, front: f, main: m }) => ({ id, name, email, tag: f ? "窓口" : m ? "今の採用担当" : "" })), trial: g.trial, stage, front, senderName: sender.name, prev, why, ...text, url, quote, form, stops, warns, alerts, whatId, contactId, sfTo: g.trial ? "" : fr.onbId ? "オンボーディング" : sfId ? "取引先" : "" } };
  }
  // after：送ったあとの始末（見積書の取り消し・届いたかの決め・SF への記録）。段階を下げたあとでも、送った本人ができるようにする
  const run = (fn, after = false) => guard(async (req, res) => {
    try { await ready(); if (!after && !canUse((await confNow()).stage, req.user)) throw bad(403, "この機能は、いまは試し送りの段階なので使えません。"); await fn(req, res); }
    catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
  });
  // 1) 宛先と文面のたたき台
  app.post("/api/mochica/cs/mail/draft", run(async (req, res) => { res.json((await build(req)).out); }));
  // 2) 直したあとの最終の中身。止める理由が無ければ、見せたものをそのまま控えて番号を返す（まだ送らない）
  app.post("/api/mochica/cs/mail/check", run(async (req, res) => {
    notProxy(req);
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
    r.stops.push(...textStops({ subject, body, company: r.company, person: r.person, kind: r.kind, url: r.url, base: base() }));
    r.alerts.push(...textAlerts({ subject, body, quote: r.quote }));
    if (r.quote && !(r.quote.total > 0 && r.quote.items.every((x) => x.price > 0))) r.stops.push("見積もりの金額が0円です。");
    if (r.url && !body.includes(r.url)) r.stops.push("本文に、日程調整の URL がありません。");
    // 本文を手で直して、見積もりの中身と食い違ったまま送らないように
    if (r.quote && ![yen(r.quote.sum), yen(r.quote.tax), yen(r.quote.total), jaDate(r.quote.from), jaDate(r.quote.to), jaDate(r.quote.valid), ...r.quote.items.map((x) => `${x.name}：${yen(x.price)}`)].every((s) => body.includes(s))) r.stops.push("本文の金額・契約期間・有効期限が、選んだプランの見積もりと合っていません。「文面を作り直す」を押してください。");
    let id = null, seal = "";
    if (!r.stops.length) id = Number((await P().query(`INSERT INTO mc_cs_mails (aid, cycle, kind, trial, to_addr, person, company, subject, body, quote, token, valid, sender, sender_name, resend_of, resend_why, what_id, contact_id, seen, who_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::date,$13,$14,$15,$16,$17,$18,$19::jsonb,$20) RETURNING id`,
      [r.aid, r.cycle, r.kind, r.trial, r.to, r.person, r.company, subject, body, r.quote ? JSON.stringify(r.quote) : null, token, r.quote ? r.quote.valid : null, low(req.user), r.senderName, !r.trial && r.prev ? r.prev.id : null, r.trial ? "" : r.why, r.whatId, r.contactId, JSON.stringify({ alerts: r.alerts, warns: r.warns }), r.who])).rows[0].id);
    if (id) {
      // 前に開いた確認画面（別のタブなど）からは送れなくする。古い宛先・古い文面で送ってしまわないため
      await P().query(`UPDATE mc_cs_mails SET status='void' WHERE sender=$1 AND aid=$2 AND kind=$3 AND status='draft' AND id<$4`, [low(req.user), r.aid, r.kind, id]);
      seal = sealOf({ id, who_id: r.who, to_addr: r.to, person: r.person, subject, body, quote: r.quote, trial: r.trial });
    }
    res.json({ ...r, subject, body, pageUrl: token ? pageUrl(token) : "", id, seal, ready: !!id });
  }));
  // 確認画面から、お客様に見えるページを先に見る（下書きの間は /mq/ では開けない）。見られるのは作った本人だけ
  app.get("/api/mochica/cs/mail/preview/:id", run(async (req, res) => {
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND sender=$2 AND quote IS NOT NULL`, [idOf(req.params.id), low(req.user)])).rows[0];
    if (!m) throw bad(404, "見積書が見つかりませんでした。");
    res.set(PAGE_HEAD).type("html").send(quoteHtml({ ...m, quote: obj(m.quote) }));
  }));
  // 送れたあとの控え：活動記録に残し、更新管理の段階を前へだけ進める。ここで失敗してもメールは送り直さない
  async function afterSent(req, m) {
    const old = await retirePrev(m), note = await afterLocal(req, m), sf = await writeSf(req, m.id);
    return [old, note, sf.ok ? "" : sf.err].filter(Boolean).join("\n");
  }
  // 見積もりを送り直せたら、前の見積書ページを見られなくする。古い金額のページが残ると、お客様がそちらで申し込めてしまうため。
  //   届いたか分からない間は取り消さない（お客様の手元に、見られる見積書が1つも無くなるため）。「届いていた」と決めたときに取り消す
  async function retirePrev(m) {
    if (m.trial || m.kind !== "quote") return "";
    try {
      const u = await P().query(`UPDATE mc_cs_mails SET revoked_at=now(), revoked_by=$4 WHERE aid=$1 AND cycle=$2 AND kind='quote' AND NOT trial AND id<$3 AND token IS NOT NULL AND revoked_at IS NULL AND ${SENT} AND EXISTS (SELECT 1 FROM mc_cs_mails n WHERE n.id=$3 AND n.status='sent') RETURNING id`, [m.aid, m.cycle, m.id, `${m.sender_name}（送り直し）`]);
      if (u.rows.length) await hist(m.aid, m.sender_name, "mail", "見積もりを送り直したので、前の見積書ページを見られなくした").catch(() => {});
      return "";
    } catch (e) { console.error("[mccsmail] 前の見積書ページ", m.id, e.message); return "メールは送れましたが、前の見積書ページを取り消せませんでした。控えの、前の1通の「見積書を取り消す」を押してください（送り直さないでください）。"; }
  }
  // SF に活動を1件残す。メールを送ることとは切り離してあり、何度呼んでもメールは送られない。
  //   同じ1通で2件作らないための順番：①書く番を1人だけが取る ②控え番号の付いた活動がもう無いかを SF で探す ③無ければ作る。
  //   作れたか分からないまま切れたときは、番を持ったままにして SF_WAIT_MIN 分は書き直させない（SF 側が遅れて作り終えるのを待つ）
  async function writeSf(req, id) {
    const m = (await P().query(`UPDATE mc_cs_mails SET sf_try_at=now() WHERE id=$1 AND NOT trial AND status='sent' AND sf_task_id IS NULL AND what_id<>'' AND (sf_try_at IS NULL OR sf_try_at < now() - make_interval(mins => ${SF_WAIT_MIN})) RETURNING *, sf_try_at::text AS turn`, [id])).rows[0];
    if (!m) {
      const c = (await P().query(`SELECT trial, status, sf_task_id, what_id FROM mc_cs_mails WHERE id=$1`, [id])).rows[0] || {};
      if (c.sf_task_id) return { ok: true, already: true };
      return { ok: false, err: c.trial || c.status !== "sent" ? "SF に残すのは、お客様に送れたメールだけです。" : !c.what_id ? "SF の取引先が無い会社なので、SF には残していません（CS管理にだけ残しました）。" : `SF に書いている途中か、書けたか確かめている途中です。${SF_WAIT_MIN}分ほど待ってから「SF に記録する」を押してください。` };
    }
    let made = false, timer = null;
    const inTime = (p) => Promise.race([p, new Promise((_, no) => { clearTimeout(timer); timer = setTimeout(() => no(new Error("SF の返事が遅いので待つのをやめました")), sfTimeout); })]);
    try {
      const actor = await sfActor(req), day = new Date(new Date(m.sent_at || m.at).getTime() + 9 * 3600e3).toISOString().slice(0, 10), mark = new RegExp(sfMark(id) + "(?!\\d)");
      const old = ((await inTime(sfQueryAll(actor, `SELECT Id, Description FROM Task WHERE WhatId = ${esc(m.what_id)} AND ActivityDate = ${day} LIMIT 500`, 500))) || []).find((t) => mark.test(String(t.Description || "")));
      let tid = old ? String(old.Id) : "";
      if (!tid) {
        const task = sfMailTask(m, day);
        // 別の人の鍵で書くときは、活動の持ち主を送った本人にする（架電の記録と同じ）
        if (actor && low(actor) !== m.sender) { const uid = await userIdByEmail(actor, m.sender).catch(() => ""); if (uid) task.OwnerId = uid; }
        // ここまでに時間がかかって、ほかの人が書く番を取り直していたら作らない。取られていなければ、待つ時間をここから数え直す
        const mine = await P().query(`UPDATE mc_cs_mails SET sf_try_at=now() WHERE id=$1 AND sf_task_id IS NULL AND sf_try_at=$2::timestamptz RETURNING id`, [id, m.turn]);
        if (!mine.rows[0]) return { ok: false, err: "SF への記録は、ほかの画面で進めています。画面を読み直してください。" };
        made = true;
        const job = createTask(actor, task);
        // 待つのをやめたあとに返事が来たら、その番号を残す（次に「SF に記録する」を押したとき、2件目を作らないため）
        job.then((t) => { const late = String((t && (t.id || t.Id)) || ""); return late && P().query(`UPDATE mc_cs_mails SET sf_task_id=$2, sf_err='' WHERE id=$1 AND sf_task_id IS NULL`, [id, late]); }).catch(() => {});
        const t = await inTime(job); tid = String((t && (t.id || t.Id)) || "");
        if (!tid) throw new Error("SF から活動の番号が返ってきませんでした");
      }
      await P().query(`UPDATE mc_cs_mails SET sf_task_id=$2, sf_err='' WHERE id=$1`, [id, tid]);
      return { ok: true, taskId: tid };
    } catch (e) {
      const err = line(e.message, 200), retry = !made || surelyNoTask(e);
      await P().query(`UPDATE mc_cs_mails SET sf_err=$2, sf_try_at=CASE WHEN $3::boolean THEN NULL ELSE sf_try_at END WHERE id=$1`, [id, err, retry]).catch(() => {});
      console.error("[mccsmail] SF に活動を書けませんでした", id, err);
      return { ok: false, err: `メールは送れています。SF の活動には書けませんでした（${err.slice(0, 100)}）。${retry ? "" : `${SF_WAIT_MIN}分ほど待ってから、`}控えの「SF に記録する」を押してください（メールは送り直しません）。` };
    } finally { clearTimeout(timer); }
  }
  async function afterLocal(req, m) {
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
    notProxy(req);
    const id = idOf((req.body || {}).id), me = low(req.user);
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND sender=$2`, [id, me])).rows[0];
    if (!m) throw bad(404, "確認した内容が見つかりませんでした。もう一度「この内容を確かめる」からやり直してください。");
    if (m.status === "void") throw bad(409, "この確認画面は古くなっています（あとから、同じ会社の別の内容を確かめています）。送っていません。画面を読み直してください。");
    if (m.status !== "draft") throw bad(409, "この1通は、もう送る操作が済んでいます。二重には送りません。");
    const seen = obj(m.seen) || {};
    if (String(req.body.seal || "") !== sealOf(m)) throw bad(409, "確認画面に出した内容と、控えてある内容が合いません。送らずに止めています。もう一度確かめてください。");
    if ((seen.alerts || []).length && req.body.ack !== true) throw bad(409, "赤い注意を読んで、「注意を確かめました」に印を付けてから送ってください。");
    if (now() - new Date(m.at).getTime() > DRAFT_MIN * 60e3) throw bad(409, `確認してから${DRAFT_MIN}分たちました。もう一度「この内容を確かめる」を押してください。`);
    // 見せてから押すまでに、宛先・段階・価格・会社の状態が変わっていないか、作り直して比べる
    const q = obj(m.quote), { out: n } = await build(Object.assign(Object.create(req), { body: { kind: m.kind, aid: m.aid, cycle: m.cycle, who: m.who_id, to: m.to_addr, person: m.person, why: m.resend_why, ...(q ? { plan: q.plan, opts: q.opts } : {}) } }));
    if (n.stops.length) throw bad(409, `送りませんでした：${n.stops[0]}`);
    // 確認画面に無かった注意が増えていたら、人が見ていないので送らない（確度が ✕ に変わった・窓口が替わったなど）
    const more = [...n.alerts, ...n.warns].find((s) => ![...(seen.alerts || []), ...(seen.warns || [])].includes(s));
    if (more) throw bad(409, `送りませんでした。確認したあとに、新しい注意が出ました：${more} もう一度確かめてください。`);
    const same = n.trial === m.trial && n.who === m.who_id && low(n.to) === low(m.to_addr) && n.company === m.company && n.person === m.person && n.whatId === m.what_id && n.contactId === m.contact_id && canon(n.quote) === canon(q) && (!n.url || m.body.includes(n.url)) && (m.trial || String((n.prev || {}).id || "") === String(m.resend_of || ""));
    if (!same) throw bad(409, "確認したあとに内容が変わりました。送らずに止めています。もう一度確かめてください。");
    await inTurn(async () => {
      // add：これから足す数。送る印を付けたあとの2回目は 0（自分の1通がもう数に入っているため）
      const okNow = async (add) => {
        const c = await confNow(), n2 = await counts(me, m.aid), g = gate({ stage: c.stage, user: me, to: m.to_addr, kind: m.kind, aid: m.aid, aids: n2.aids, pageOpen });
        return c.stop || g.stop || (g.trial !== m.trial ? "宛先を確かめ直してください。" : "") || capStop({ stage: c.stage, trial: m.trial, aid: m.aid, c: n2, add });
      };
      const s1 = await okNow(1); if (s1) throw bad(409, `送りませんでした：${s1}`);
      let got; try { got = await P().query(`UPDATE mc_cs_mails SET status='sending', at=now() WHERE id=$1 AND status='draft' RETURNING id`, [id]); }
      catch (e) { if (e.code === "23505") throw bad(409, "ほかの人が、同じメールを先に送っています。二重には送りません。画面を読み直してください。"); throw e; }
      if (!got.rows[0]) throw bad(409, "この1通は、もう送る操作が済んでいます。二重には送りません。");
      // デプロイの入れ替わりでサーバーが2つ動く間は、上の「順番に」だけでは上限を守れない。印を付けたあとに数え直し、止めるスイッチももう一度見る
      const s2 = await okNow(0).catch((e) => `設定を読めませんでした（${line(e.message, 80)}）。`);
      if (s2) { await P().query(`UPDATE mc_cs_mails SET status='failed', err='送る直前に止めた' WHERE id=$1 AND status='sending'`, [id]); throw bad(409, `送りませんでした：${s2}`); }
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
    const rows = (await P().query(`SELECT id, cycle, kind, trial, status, to_addr, subject, sender, sender_name, err, token, to_char(valid,'YYYY-MM-DD') AS valid, revoked_at, at, sent_at, sf_task_id, sf_err, what_id FROM mc_cs_mails WHERE aid=$1 AND status NOT IN ('draft','void') ORDER BY id DESC LIMIT 20`, [acct.aid])).rows;
    // API の鍵で読むときは、見積書の URL を返さない（知っていればだれでも開けるので、外の道具や AI に渡さない）
    const key = byKey(req);
    // sf：SF の活動の様子（done＝残した／none＝SF に取引先が無い／todo＝まだ残せていない）。お客様に送れた1通だけに付ける
    res.json({ ok: true, rows: rows.map(({ token, sender, sf_task_id, what_id, ...x }) => ({ ...x, sf: x.trial || x.status !== "sent" ? "" : sf_task_id ? "done" : what_id ? "todo" : "none", status: stuck(x) ? "unknown" : x.status, mine: sender === low(req.user) || !!isAdmin(req), page: !key && token && live({ ...x, token }, today()) ? pageUrl(token) : "", ended: !!token && !live({ ...x, token }, today()) })) });
  }, true));
  const stuck = (m) => m.status === "sending" && now() - new Date(m.at).getTime() > STUCK_MIN * 60e3;   // 送っている途中でサーバーが入れ替わったもの
  const own = async (req) => {
    const m = (await P().query(`SELECT * FROM mc_cs_mails WHERE id=$1 AND status NOT IN ('draft','void')`, [idOf((req.body || {}).id)])).rows[0];
    if (!m) throw bad(404, "その控えが見つかりませんでした。画面を読み直してください。");
    if (m.sender !== low(req.user) && !isAdmin(req)) throw bad(403, "送った本人か管理者だけができます。");
    return m;
  };
  // 見積書ページを見られなくする（まちがえて送ったとき）
  app.post("/api/mochica/cs/mail/revoke", run(async (req, res) => {
    notProxy(req);
    const m = await own(req); if (!m.token) throw bad(400, "見積書ページの無いメールです。");
    const by = await who(req), u = await P().query(`UPDATE mc_cs_mails SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL RETURNING id`, [m.id, by]);
    if (u.rows[0] && !m.trial) await hist(m.aid, by, "mail", `見積書ページを見られなくした（${m.to_addr} に送った分）`).catch(() => {});
    res.json({ ok: true });
  }, true));
  // SF の活動だけを残し直す。メールは送らない
  app.post("/api/mochica/cs/mail/sf", run(async (req, res) => {
    notProxy(req);
    const m = await own(req), r = await writeSf(req, m.id);
    if (!r.ok) throw bad(409, r.err);
    res.json({ ok: true, already: !!r.already });
  }, true));
  // 届いたか分からない1通を、人が Gmail の送信済みを見て決める
  app.post("/api/mochica/cs/mail/settle", run(async (req, res) => {
    notProxy(req);
    const m = await own(req), yes = req.body.sent === true;
    if (m.status !== "unknown" && !stuck(m)) throw bad(409, "この1通は、もう決まっています。画面を読み直してください。");
    const u = await P().query(`UPDATE mc_cs_mails SET status=$2, sent_at=CASE WHEN $3::boolean THEN at END WHERE id=$1 AND status=$4 RETURNING id`, [m.id, yes ? "sent" : "failed", yes, m.status]);
    if (!u.rows[0]) throw bad(409, "ほかの人が先に決めました。画面を読み直してください。");
    res.json({ ok: true, warn: yes && !m.trial ? await afterSent(req, m) : "" });
  }, true));
  const saveConf = (key, val, by) => P().query(`INSERT INTO mc_cs_conf (key, val, updated_by) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val, updated_by=EXCLUDED.updated_by, updated_at=now()`, [key, JSON.stringify(val), by]);
  // 段階を変える（管理者だけ）。上げるのは1つずつで、決まった言葉を打ったときだけ。下げるのはいつでも
  app.put("/api/mochica/cs/mail/stage", run(async (req, res) => {
    if (!isAdmin(req)) throw bad(403, "段階を変えられるのは管理者だけです。");
    const b = req.body || {}, to = b.stage, conf = await confNow(), cur = conf.stage;
    if (![1, 2, 3].includes(to)) throw bad(400, "段階は 1・2・3 のどれかにしてください。");
    if (to > cur) {
      notProxy(req);
      if (to > cur + 1) throw bad(400, "段階は1つずつ上げてください。");
      if (b.from !== cur) throw bad(409, "画面の段階が古くなっています。画面を読み直してください。");
      if (conf.stop) throw bad(409, `${conf.stop}再開してから段階を上げてください。`);
      if (String(b.words || "").trim() !== STAGE_WORDS[to]) throw bad(400, `段階を上げるには、「${STAGE_WORDS[to]}」とそのまま打ってください。`);
      // 順番（試し送り → 5社 → 全員）を飛ばさない
      const done = (await P().query(`SELECT count(*)::int AS n FROM mc_cs_mails WHERE status='sent' AND trial=$1`, [to === 2])).rows[0].n;
      if (!done) throw bad(409, to === 2 ? "まだ自分あての試し送りが1通も済んでいません。先に試し送りをして、届いた中身を確かめてください。" : "まだお客様に1通も送っていません。先に段階2で送って、問題がないか確かめてください。");
    }
    const by = await who(req);
    await saveConf("mailStage", { stage: to }, by);
    await hist("*", by, "edit", `お客様へのメールの段階：${cur}（${STAGES[cur]}）→ ${to}（${STAGES[to]}）`).catch(() => {});
    res.json({ ok: true, stage: to });
  }, true));
  // すぐ全部止める。止めるのは CS管理を使える人ならだれでも1回で。再開は管理者が言葉を打ったときだけ
  app.put("/api/mochica/cs/mail/stop", run(async (req, res) => {
    const b = req.body || {}, on = b.stop !== false;
    if (!on) {
      notProxy(req);
      if (!isAdmin(req)) throw bad(403, "再開できるのは管理者だけです。");
      if (String(b.words || "").trim() !== RESUME_WORDS) throw bad(400, `再開するには、「${RESUME_WORDS}」とそのまま打ってください。`);
    }
    const by = await who(req);
    await saveConf("mailStop", { stop: on }, by);
    await hist("*", by, "edit", on ? "お客様へのメールを全部止めた" : "お客様へのメールを再開した").catch(() => {});
    res.json({ ok: true, stopped: (await confNow()).stop });
  }, true));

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
  return { me: async (req) => { 
    const c = await confNow().catch(() => ({ stage: 1, stop: "メールの設定を読めないので、いまは送れません。画面を読み直してください。" }));
    // 段階を下げたあとも、自分が送った分の始末（取り消し・SF への記録）はできるようにカードを出す
    const sent = canUse(c.stage, req.user) || !!(await ready().then(() => P().query(`SELECT 1 FROM mc_cs_mails WHERE sender=$1 AND NOT trial AND ${SENT} LIMIT 1`, [low(req.user)])).catch(() => ({ rows: [] }))).rows[0];
    return { mail: sent, mailStage: c.stage, mailStages: STAGES, mailStop: c.stop, mailBad: !!c.bad, mailWords: { ...STAGE_WORDS, resume: RESUME_WORDS } };
  } };
}
