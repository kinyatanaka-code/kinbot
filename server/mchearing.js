// ---- アポ獲得〜商談への引き継ぎで聞くこと（2026-11-23 福井さん「必須のヒアリングを埋めないとアポを取れないように」「メールでヒアリングできるように」） ----
//   2026-12-01 福井さん「ヒヤリング項目を、カレンダーに書くヒヤリングの型（■基本情報〜■担当者情報）にそろえて」：
//   画面で聞く項目と、アポのカレンダーの本文に書く型を同じ並びにした（FS が予定を開いたときに、いつもの型で読めるように）。
//   アポにするのに埋める項目は「基本情報（担当者名・メール・電話）＋27卒採用状況（Must）の4つ」だけにした（福井さん選択）。
//   項目の並び・聞き方・選択肢はここだけで決め、画面（public/mccall.js）には /api/mccall/meta で渡す（画面とサーバーで項目が食い違わないように）。
//   値は mc_call_leads.hearing（JSONB）に入れる。前からある鍵はそのまま使う（SF の補完＝mcsffill.js・ホットの条件・リストの条件がこの鍵を読んでいるため）。
//     when＝検討時期（SF の「検討開始時期」と同じ 1月〜12月・未定。リストの条件・かける順番も「検討時期」としてこの鍵を読む）、
//     target＝27卒の採用目標人数、hired＝内定承諾人数、contact＝接触人数、
//     need＝「困りごと：〜／ほしい人：〜」の1つの文（27卒の課題＝困りごとの側）。
//   前の型で聞いていた項目（予算・優先課題・採用対象・役職など）は group:"old" にして画面から外した。
//   消すと前に聞いた値が読めなくなるので、定義は残す（値も消さない。mergeHearing は新しく聞けた値だけを重ねる）

const MONTHS = [...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "未定"];
export const PRIORITY_ENTRY = "そもそものエントリー数を増やしたい";
export const BUDGET_NONE = "3カ月以内に検討できる予算は無い";

// カレンダーに書く型の見出し（この順で並べる）。items の sec がどの見出しに入るか
export const HEAR_SECS = [
  { k: "basic", title: "基本情報" },
  { k: "when", title: "検討時期" },
  { k: "y27", title: "27卒採用状況（Must）" },
  { k: "y28", title: "28卒（できれば）" },
  { k: "tool", title: "LINEやATSの利用" },
  { k: "why", title: "アポをとった際の経緯、\n何に興味を持ってアポをくれたか" },
  { k: "who", title: "担当者情報" },
];
// group：basic＝担当者の基本（必須）／req＝必須／more＝任意／old＝前の型の項目（画面にもカレンダーにも出さない）。
// type：text・num・mail・tel・choice（opts から1つ）・month（MONTHS）・need（採用ニーズの選択肢で選ぶ）・long（長い文）。
// show：ほかの項目の答えで出し分ける条件。mail：ヒアリングのメールで聞けるか（担当者の性別・雰囲気・社内の管理用の値は聞かない）。
// ask：メールで聞くときの文。unit：記録の本文に付ける単位。
// cal：カレンダーの型での行の書き方（"・" 付きの項目名。"" は見出しの下に値だけを書く）
// 採用管理ツールを「使っている」ときに選べるツール名（2026-12-07 現場の声「何を使っているかを埋められるように」）。
//   名前は server/mcats_vendor.js の ATS の一覧からよく出るものを短い呼び名で。ここに無いものは「その他」で20字まで自由記入
//   記録の値は「利用している：HRMOS」の形（既存の「利用している／利用していない」の前方一致で今までの集計もそのまま動く）
export const ATS_NAMES = ["HRMOS", "ジョブカン", "採用一括かんりくん", "i-web", "sonar", "HERP", "MOCHICA", "e2R", "AOL"];
export const ATS_OTHER = "その他";
// 値を「状態」と「ツール名」に分ける（名前が無ければ name は空）
export function atsSplit(v) {
  const t = String(v ?? "").trim(); const m = /^(利用している|利用していない)(?:：(.*))?$/.exec(t);
  if (!m) return { state: "", name: "" };
  return { state: m[1], name: m[1] === "利用している" ? clipName(m[2]) : "" };
}
// 「／」は記録の区切りに使うので名前に入れない。20字まで
const clipName = (s) => String(s ?? "").replace(/[／\s]+/g, " ").trim().slice(0, 20);
export function atsJoin({ state, name }) { return state === "利用している" && name ? `利用している：${name}` : state || ""; }
export const atsIsUsing = (v) => atsSplit(v).state === "利用している";

export const HEAR_ITEMS = [
  { k: "name", sec: "basic", group: "basic", label: "担当者名", cal: "担当者名", type: "text", hint: "名字だけでも可（漢字で）", mail: false },
  { k: "mail", sec: "basic", group: "basic", label: "メールアドレス", cal: "メールアドレス", type: "mail", hint: "案内の送り先", mail: false },
  { k: "tel", sec: "basic", group: "basic", label: "電話番号", cal: "電話番号", type: "tel", hint: "担当者への連絡先（直通・携帯など）", ask: "ご担当者様に直接つながるお電話番号（直通・携帯など）" },
  { k: "when", sec: "when", group: "more", label: "検討時期", cal: "", type: "month", hint: "いつごろ検討するか（未定でも「未定」を選ぶ）", ask: "採用ツールのご検討時期（○月ごろ・未定でも構いません）" },
  { k: "target", sec: "y27", group: "req", label: "採用目標人数", cal: "・採用目標人数", type: "num", unit: "名", hint: "27卒の採用目標", ask: "27卒の採用目標人数" },
  { k: "hired", sec: "y27", group: "req", label: "内定承諾人数", cal: "・内定承諾人数", type: "num", unit: "名", hint: "27卒でいま内定を承諾している人数（0人も可）", ask: "27卒の現在の内定承諾人数" },
  { k: "contact", sec: "y27", group: "req", label: "接触人数", cal: "・接触人数", type: "num", unit: "名", hint: "27卒で実際に接触できている人数（少なくても、そのままの人数を入れる。0人も可）", ask: "27卒で、実際に接触できている学生様のおおよその人数" },
  { k: "need_pains", sec: "y27", group: "req", label: "27卒の課題", cal: "・27卒の課題", type: "need", part: "pains", hint: "27卒の採用で困っていること", ask: "27卒の採用活動でお困りのこと" },
  { k: "source28", sec: "y28", group: "more", label: "母集団形成手法", cal: "・母集団形成手法", type: "text", hint: "28卒の集め方。例：マイナビ、リクナビ、学内説明会、紹介", ask: "28卒の母集団形成の方法（例：マイナビ、リクナビ、学内説明会、紹介など）" },
  { k: "start28", sec: "y28", group: "more", label: "選考開始時期", cal: "・選考開始時期", type: "month", hint: "28卒の選考を始める月（未定も可）", ask: "28卒の選考開始のご予定時期（未定でも構いません）" },
  { k: "line", sec: "tool", group: "more", label: "LINEを使っているか", cal: "・LINEを使っているか", type: "choice", opts: ["利用している", "利用していない"], ask: "採用活動での LINE のご利用の有無" },
  { k: "ats", sec: "tool", group: "more", label: "採用管理ツールを社内で使っているか", cal: "・今回ご紹介させていただくのがLINEと連携した採用管理システムなのですが、現状採用管理ツールを社内で使っていますか？", type: "choice", opts: ["利用している", "利用していない"], names: ATS_NAMES, hint: "聞き方：今回ご紹介させていただくのがLINEと連携した採用管理システムなのですが、現状採用管理ツールを社内で使っていますか？", ask: "採用管理ツールのご利用の有無（ご利用中ならツール名も）" },
  { k: "atsRenew", sec: "tool", group: "more", label: "（ATSを使っている場合）更新時期", cal: "・（ATSを使っている場合）更新時期", type: "text", show: { k: "ats", eq: "利用している" }, hint: "例：2027年3月", ask: "ご利用中の採用管理ツールの契約更新時期" },
  { k: "why", sec: "why", group: "more", label: "アポをとった際の経緯", cal: "", type: "long", hint: "何に興味を持ってアポをくれたか", mail: false },
  { k: "gender", sec: "who", group: "more", label: "性別", cal: "・性別", type: "choice", opts: ["男性", "女性", "わからない"], mail: false },
  { k: "mood", sec: "who", group: "more", label: "雰囲気", cal: "・雰囲気", type: "text", hint: "例：穏やかで聞き役、早口で結論から、情報収集段階", mail: false },
  // ---- 前の型（ASUMO の28項目）で聞いていた項目。画面・カレンダー・メールには出さない（前に聞いた値を読めるように残す） ----
  { k: "priority", group: "old", label: "提案の優先課題", type: "choice", opts: ["エントリー後の移行率を上げたい", "どちらも取り組みたい", PRIORITY_ENTRY] },
  { k: "budget3m", group: "old", label: "3カ月以内の導入予算", type: "choice", opts: ["3カ月以内に検討できる予算がある", BUDGET_NONE] },
  { k: "need_who", group: "old", label: "採用対象", type: "need", part: "who" },
  { k: "source", group: "old", label: "現卒の母集団形成の方法", type: "text" },
  { k: "atsLine", group: "old", label: "採用管理ツールのLINE連携", type: "choice", opts: ["連携している", "連携していない"] },
  { k: "lineImage", group: "old", label: "LINEの印象", type: "text" },
  { k: "snsLimit", group: "old", label: "SNS利用の制限", type: "text" },
  { k: "role", group: "old", label: "役職名", type: "text" },
  { k: "cond", group: "old", label: "採用条件", type: "text" },
  { k: "budgetYear", group: "old", label: "想定年間採用予算", type: "text" },
  { k: "budgetWhen", group: "old", label: "予算検討時期", type: "month" },
  { k: "soon", group: "old", label: "直近採用時期", type: "text" },
  { k: "soonWhy", group: "old", label: "直近採用の理由", type: "text" },
  { k: "sfRank", group: "old", label: "SFランク", type: "text" },
  { k: "deals", group: "old", label: "商談回数", type: "num", unit: "回" },
  { k: "note", group: "old", label: "備考", type: "long" },
];
const BY_K = new Map(HEAR_ITEMS.map((x) => [x.k, x]));
// 値として持つ鍵（⑥⑦は need の1つの文に入るので、need_who・need_pains という鍵は持たない）
export const HEAR_KEYS = [...new Set(HEAR_ITEMS.map((x) => (x.type === "need" ? "need" : x.k)))];

const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const intOrNull = (v) => { const n = parseInt(String(v ?? "").normalize("NFKC").replace(/[^0-9]/g, ""), 10); return Number.isFinite(n) && n >= 0 && n < 1e6 ? n : null; };
import { digitsOnly as digits } from "./mcmodel_text.js";   // 数字だけにする入口は mcmodel_text.js
const isMail = (v) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(v || "").trim());
const KANJI = /[㐀-鿿豈-﫿々]/;
// SF・Bales の仮置きの名前（「担当者」「採用担当」など）は、聞けた名前に数えない
const PLACEHOLDER = /^(ご?担当者?様?|採用(ご)?担当(者)?様?|人事(ご)?担当(者)?様?|不明|なし|\[\[Unknown\]\]|unknown)$/i;
export const realName = (v) => { const s = clip(v, 60); return s && !PLACEHOLDER.test(s) ? s : ""; };

// 画面から来た値を、項目ごとの形にそろえる（決まった選択肢にない値・形の崩れた値は入れない）
export function cleanHearing(h = {}) {
  const o = {};
  for (const it of HEAR_ITEMS) {
    if (it.type === "need") continue;
    const v = h[it.k];
    if (it.type === "num") o[it.k] = intOrNull(v);
    else if (it.type === "month") { const s = clip(v, 10); o[it.k] = MONTHS.includes(s) ? s : ""; }
    else if (it.type === "choice") { const s = clip(v, 60); o[it.k] = it.opts.includes(s) ? s : (it.names ? atsJoin(atsSplit(s)) : ""); }
    else if (it.type === "long") o[it.k] = String(v ?? "").trim().slice(0, 1000);
    else if (it.type === "mail") { const s = clip(v, 120); o[it.k] = isMail(s) ? s : ""; }
    else o[it.k] = clip(v, it.type === "tel" ? 40 : 200);
  }
  o.need = clip(h.need, 400);
  return Object.values(o).some((v) => v != null && v !== "") ? o : null;
}
// 前の値に、新しく聞けた項目だけを重ねる（空のまま記録しても、前に聞いた値を消さないため）
export function mergeHearing(old, neu) {
  if (!neu) return old || null; const o = { ...(old || {}) };
  for (const k of HEAR_KEYS) if (neu[k] !== "" && neu[k] != null) o[k] = neu[k];
  return o;
}
// 採用ニーズの文（「困りごと：〜／ほしい人：〜」）から ⑥⑦ を読む。前に自由に書いた文（選択肢に当たらない）は課題感に数える
// 「その他」を選んだときは「その他：〈書いた文〉」で持つ（2026-12-07 課題に「その他」を足した）。文は「／」の手前まで
export function needParts(need, choices) {
  const t = String(need || ""); const C = choices || { pains: [], who: [] };
  const p = { pains: C.pains.filter((x) => t.includes(x)), who: C.who.filter((x) => t.includes(x)) };
  const o = /その他：([^／]*)/.exec(t);
  if (o && p.pains.includes("その他") && o[1].trim()) p.other = o[1].trim();
  if (t && !p.pains.length && !p.who.length) p.free = t;
  return p;
}
// 出し分けの条件に合っているか（③ は目標が4名未満のとき、⑪〜⑭ は採用管理ツール・LINE の答えしだい）
export function shown(it, h) {
  const s = it.show; if (!s) return true; const v = (h || {})[s.k];
  if (s.lt != null) return v != null && v !== "" && Number(v) < s.lt;
  // 「利用している：HRMOS」のようにツール名が付いていても「利用している」の答えとして数える（2026-12-07）
  return v === s.eq || (typeof v === "string" && v.startsWith(`${s.eq}：`));
}
// 1項目の値を文字にする（記録の本文・メールの下書き・画面で同じ見せ方にする）
export function valueText(it, h, choices) {
  if (it.type === "need") {
    const p = needParts(h.need, choices);
    // 「その他」は書いた文を付けて出す（文が無ければ「その他」だけ）
    if (it.part !== "who") return p.pains.map((x) => (x === "その他" && p.other ? `その他：${p.other}` : x)).join("・") || p.free || "";
    return p.who.join("・");
  }
  const v = (h || {})[it.k]; if (v == null || v === "") return "";
  return `${v}${it.unit || ""}`;
}

// アポにしてよいか（2026-11-23 福井さん「必須ヒアリングを埋めないとアポが取れないように」）。
//   contact：担当者の名前・メール・電話の、ヒアリング欄が空のときに使う値（受付で聞いた名前・会社の情報・かけた番号）。
//   block＝これが残っているとアポにできない／warn＝記録はできるが、知らせること
//   opt.byMail：電話でヒアリングできず、メールで聞くことにしたアポ（2026-12-15 福井さん「メールでヒヤリングの選択肢を選べるように・
//   その選択の時はヒヤリングを埋めなくてもアポ記録を残せるように」）。担当者の基本（名前・メール・電話）だけ確かめる（メールを送る先が要るため）
export function apoCheck(h0, contact = {}, choices, opt = {}) {
  const h = { ...(h0 || {}) };
  const name = realName(h.name) || realName(contact.name); const mail = h.mail || contact.mail || ""; const tel = h.tel || contact.tel || "";
  const block = [], warn = [];
  if (!name) block.push("担当者氏名"); else if (!KANJI.test(name)) block.push("担当者氏名（漢字で）");
  if (!isMail(mail)) block.push("担当者メール");
  if (digits(tel).length < 9) block.push("担当者電話");
  for (const it of HEAR_ITEMS) {
    if (it.group !== "req" || !shown(it, h) || opt.byMail) continue;
    if (!valueText(it, h, choices)) block.push(it.label);
  }
  // 予算が無いときに止める決まりと、優先課題の知らせは、2026-12-01 の型で予算・優先課題を聞かなくなったのでやめた。
  //   残すと、前の型で「予算無し」と入れた会社だけが、画面に欄が無いのにアポにできなくなるため
  // 接触人数は30人未満でも知らせない（2026-11-30 福井さん「接触人数が30人以下でも埋められるように」）
  return { block, warn, name, mail, tel };
}

// アポの先方の担当者・メール・電話を決める、ただ1つの場所（2026-12-01 福井さん Item 24）。
//   前は server/mccall.js に同じ名前の関数が2つあった（11/23「必須確認で補う値」と 11/30「予定・知らせに出す値」）。
//   同じ名前だとあとに書いたほうだけが効くので、必須確認が受付で聞いた名前・かけた番号で補われなくなっていた。
//   二度と片方が消えないよう、1つの関数が両方の値を返す形にして、ここ（試験できる所）に置く。
//   row  ：mc_call_leads の行（person・gate・hearing・info・data・phone）か、
//          mc_call_logs にリードの列を足した行（gate・hearing・phone は記録の値、lead_gate・lead_hearing・lead_phone はリードの値）
//   gate ：今回の記録で受付から聞いたこと（まだ保存していない値）。無ければ省く
//   phone：今回かけた番号。無ければ省く
//   返す値
//     person・email ＝ 予定・FS への知らせ・商談名・案内メールに出す値（ヒアリングで本人に確かめた値 → 受付で聞いた名前 → 元のデータ。11/30）
//     name・mail・tel ＝ アポの必須確認（apoCheck）で、ヒアリング欄が空のときに補う値（受付で聞いた名前・直した会社の情報・かけた番号。11/23）
export function apoContact(row, gate, phone) {
  const r = row || {};
  const noTag = (v, n) => String(v ?? "").replace(/<[^>]*>/g, "").trim().slice(0, n);
  const nm = (v) => realName(String(v || "").replace(/\s*(様|さん|殿)$/, ""));
  // 受付で聞いた名前：今回聞いた値 → 記録の値 → リードに残っている値。無ければ元のデータの担当者（「担当者」などの仮置きは数えない）
  const name = nm(gate && gate.name) || nm(r.gate && r.gate.name) || nm(r.lead_gate && r.lead_gate.name) || nm(r.person);
  const h = { ...(r.lead_hearing || {}), ...(r.hearing || {}) };
  const person = noTag(nm(h.name) || name, 40);
  const hm = String(h.mail || "").normalize("NFKC").trim();
  let dataMail = "";
  for (const [k, v] of Object.entries(r.data && typeof r.data === "object" ? r.data : {})) {
    if (/メール|e-?mail/i.test(k) && v != null && typeof v !== "object" && String(v).trim()) { dataMail = noTag(v, 200); break; }
  }
  const email = isMail(hm) ? hm.slice(0, 200) : dataMail;
  const inf = r.info || {};
  const mail = inf.email || ((inf.contacts || []).find((c) => c && c.email) || {}).email || "";
  const tel = phone || r.phone || r.lead_phone || "";
  return { person, email, name, mail, tel };
}

// 記録の本文（SF の活動）に入れる行。いまの型で聞けた項目だけを並びの順に出す（前の型の項目は、その時の記録に書いてあるので繰り返さない）
export function hearingLines(h, choices) {
  if (!h) return [];
  return HEAR_ITEMS.filter((it) => it.group !== "old" && shown(it, h)).map((it) => { const v = valueText(it, h, choices); return v ? `${it.label}：${v}` : ""; }).filter(Boolean);
}

// 卒年：アポを取った日で決める（4月から翌年卒が「今の卒年」。12月なら27卒が今・28卒が次）。
//   項目の名前は「27卒」「28卒」で書いておき、型に書くときにこの卒年へ置きかえる（来年の4月に直さなくてよいように）
function gradYears(at) {
  const d = at && !isNaN(new Date(at)) ? new Date(at) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "numeric" }).formatToParts(d).map((x) => [x.type, x.value]));
  const cur = (Number(p.month) >= 4 ? Number(p.year) + 1 : Number(p.year)) % 100;
  return { cur, next: (cur + 1) % 100 };
}
const yearText = (t, y) => String(t).replace(/(27|28)卒/g, (_, n) => `${n === "27" ? y.cur : y.next}卒`);   // 1回で置きかえる（2回に分けると27→28→29と二重にずれる）

// メールで聞くことにしたアポの予定に出す印（返信を読んだら「メールで回答あり」に書きかえる）
export const BYMAIL_NOTE = "※ ヒアリングはメールで確認中（先方から返信が来たら、ここに自動で入ります）";
// アポのカレンダーの本文と、SF の商談の「顧客の現状」に書くヒアリングの型（2026-12-01 福井さん）。
//   ■基本情報〜■担当者情報 の決まった形で、聞けていない行も空けて全部出す（どこを聞けていないかが FS に分かり、
//   商談の前後に同じ型で書き足せるように）。basic：担当者名・メール・電話がヒアリング欄に無いときに使う値
//   （受付で聞いた名前・元のデータのメール・かけた番号）。apo：商談日程の文字。at：アポを取った日（卒年を決める）
export function hearingCalText(h0, choices, basic = {}, apo = "", at = null) {
  const h = { ...(h0 || {}) }; const y = gradYears(at);
  const one = (v) => String(v || "").replace(/\r\n?/g, "\n").trim();
  return HEAR_SECS.map((s) => {
    const rows = HEAR_ITEMS.filter((it) => it.sec === s.k).map((it) => {
      const v = one(valueText(it, h, choices) || (it.group === "basic" ? basic[it.k] : ""));
      return it.cal ? `${yearText(it.cal, y)}：${v}` : v;
    });
    if (s.k === "basic") rows.push(`商談日程：${one(apo)}`);
    if (s.k === "y27" && h.byMail) rows.unshift(BYMAIL_NOTE);
    return [`■${yearText(s.title, y)}`, ...rows].join("\n");
  }).join("\n\n");
}

// SF の商談の「顧客の現状」に入れる文（2026-12-01 福井さん「このフォーマットに従って」）。カレンダーと同じ hearingCalText の型。
//   型に欄の無い前の型の項目（予算・採用対象・役職など）は、聞けたものだけ ■その他 に足す（せっかく聞いた答えを落とさないため）。
//   商談日程の長さは担当 FS の枠（mins）で出す
export function apoStatusText({ h = {}, person = "", email = "", tel = "", start = null, mins = 60, at = null }, choices) {
  const tz = (d, o) => Object.fromEntries(new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hourCycle: "h23", ...o }).formatToParts(d).map((x) => [x.type, x.value]));
  let when = "";
  if (start && !isNaN(new Date(start))) {
    const s = new Date(start), e = new Date(s.getTime() + (Number(mins) || 60) * 60e3);
    const a = tz(s, { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" }), b = tz(e, { hour: "2-digit", minute: "2-digit" });
    when = `${a.month}/${a.day}（${a.weekday}）${a.hour}:${a.minute}〜${b.hour}:${b.minute}`;
  }
  const extra = HEAR_ITEMS.filter((it) => it.group === "old").map((it) => [it.label, valueText(it, h || {}, choices)]).filter(([, x]) => x);
  return [
    hearingCalText(h, choices, { name: person, mail: email, tel }, when, at),
    ...(extra.length ? ["", "■その他", ...extra.map(([l, x]) => `・${l}：${x}`)] : []),
  ].join("\n");
}

// ---- ヒアリングのメール（電話で聞ききれなかったことを、メールで答えてもらう） ----
export const MAIL_ITEMS = HEAR_ITEMS.filter((it) => it.mail !== false && it.group !== "old");
// 最初にチェックを入れておく項目：必須でまだ聞けていないもの（出し分けの条件に合うものだけ）
export function mailDefaults(h, choices) {
  return MAIL_ITEMS.filter((it) => (it.group === "basic" || it.group === "req") && shown(it, h || {}) && !valueText(it, h || {}, choices) && it.k !== "tel").map((it) => it.k);
}
export const HEAR_MAIL_SUBJECT = "【MOCHICA】ご面談に向けた事前のご質問（{会社名}様）";
// nanori：「株式会社ネオキャリアの福井」のような名乗り（2026-11-25 福井さん。会社名＋名字で名乗るのが礼儀なので）
export function hearMailBody({ company, person, sender, nanori, keys }) {
  const qs = keys.map((k) => BY_K.get(k)).filter((it) => it && it.mail !== false);
  const list = qs.map((it, i) => `${i + 1}. ${it.ask || it.label}\n　→ `).join("\n\n");
  return `${company ? `${company}\n` : ""}${person || "ご担当者"}様\n\nお世話になっております。${nanori || `MOCHICA の${sender || ""}`}です。\n先ほどはお電話にてお時間をいただき、ありがとうございました。\n\nより貴社に合ったご提案をご用意するため、差し支えのない範囲で\n下記についてご返信いただけますと幸いです。\n（分かる項目だけで構いません。「→」の後ろにご記入ください）\n\n${list}\n\nお忙しいところ恐縮ですが、何卒よろしくお願いいたします。`;
}

// ---- ヒアリングのメールへの返信を読む（2026-12-15 福井さん「ヒヤリングメール返信来た時にアポカレンダーにヒヤリング内容を自動で埋める」） ----
//   AI は使わない。送ったメールは「1. 質問\n　→ 」の形なので、先方が「→」の後ろに書いた答えを、質問の文で項目に結びつける。
//   先方が「採用目標人数：30名」のように自分の形で書いたときも、項目の名前で拾う。
//   返す値：raw＝項目ごとの答えの文（そのまま）、h＝ヒアリング欄に入れられる形にそろえた値（形にできない答えは入れない）
const sq = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "");
const ANS_MAX = 300;
// 「本社10名、地方3名」のように場所ごとに書かれたら足す（12/15 木村化工機の返信で10名と読んでいた）。「30〜40名」の幅は小さいほう
function firstNum(s) {
  const t = String(s).normalize("NFKC").replace(/,/g, "");
  const ns = [...t.matchAll(/(\d+)\s*(名|人)/g)].map((m) => parseInt(m[1], 10));
  if (ns.length >= 2 && !/\d\s*(名|人)?\s*[〜~～\-ー]\s*\d/.test(t)) { const n = ns.reduce((a, b) => a + b, 0); return n < 1e6 ? n : null; }
  const m = /\d+/.exec(t); if (!m) return null; const n = parseInt(m[0], 10); return n < 1e6 ? n : null;
}
function monthOf(s) {
  const t = String(s).normalize("NFKC");
  const m = /(?<!\d)(\d{1,2})\s*月/.exec(t); if (m && +m[1] >= 1 && +m[1] <= 12) return `${+m[1]}月`;
  return /未定|わから|分から|決まって(い)?ない|検討中/.test(t) ? "未定" : "";
}
const NO_RE = /(利用|使用|使っ|導入|活用)(し)?(て)?(おり|い)?(ない|ません)|未(利用|使用|導入)|なし|無し|ありません|いいえ|特に(ない|無い|なし)/;
const YES_RE = /利用|使用|使って|導入|活用|あり|有り|はい/;
function yesNo(s) { const t = String(s).normalize("NFKC"); return NO_RE.test(t) ? "利用していない" : YES_RE.test(t) ? "利用している" : ""; }
// 答えの文 → ヒアリング欄の値（形にできなければ undefined）
export function hearValueOf(it, ans) {
  const s = String(ans ?? "").trim(); if (!s) return undefined;
  if (it.type === "num") { const n = firstNum(s); return n == null ? undefined : n; }
  if (it.type === "month") return monthOf(s) || undefined;
  if (it.type === "tel") return digits(s).length >= 9 ? clip(s, 40) : undefined;
  if (it.type === "choice") {
    const st = yesNo(s); if (!st) return undefined;
    if (it.names && st === "利用している") { const low = s.normalize("NFKC").toLowerCase(); const nm = it.names.find((x) => low.includes(x.toLowerCase())); return atsJoin({ state: st, name: nm || "" }); }
    return st;
  }
  if (it.type === "need") return clip(s, 400);
  return clip(s, 200);
}
export function parseHearReply(text, keys) {
  const items = (Array.isArray(keys) && keys.length ? keys : MAIL_ITEMS.map((x) => x.k)).map((k) => BY_K.get(k)).filter((it) => it && it.mail !== false);
  const qs = items.map((it) => ({ it, a: sq(it.ask || it.label).slice(0, 14) }));
  // 引用の「>」を外して1行ずつ見る（先方が引用の中に書き込む返し方も多いため）
  const lines = String(text || "").normalize("NFKC").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/^(\s*>)+\s?/, "").trim());
  const raw = {};
  const isQ = (l) => qs.find((q) => q.a && sq(l).includes(q.a));
  let cur = null, buf = null;
  const flush = () => { if (cur && buf != null) { const v = buf.join(" ").replace(/\s+/g, " ").trim().slice(0, ANS_MAX); if (v && !raw[cur.k]) raw[cur.k] = v; } buf = null; };
  for (const l of lines) {
    const q = isQ(l);
    if (q) { flush(); cur = q.it; const i = l.indexOf("→"); buf = i >= 0 ? [l.slice(i + 1)] : null; continue; }
    if (!cur) continue;
    if (/^→/.test(l)) { flush(); buf = [l.slice(1)]; continue; }
    if (buf == null) continue;
    // 答えは空の行・次の番号（「2.」）・署名の線までにする
    if (!l || /^\d+[.．、)]/.test(l) || /^[-=_─━*]{3,}/.test(l)) { flush(); if (!l || /^[-=_─━*]{3,}/.test(l)) cur = null; continue; }
    buf.push(l);
  }
  flush();
  // 自分の形で書いた答え（「項目名：答え」）
  for (const it of items) {
    if (raw[it.k]) continue;
    const lab = it.label.replace(/[（(][^）)]*[）)]/g, "").trim(); if (!lab) continue;
    for (const l of lines) { const i = l.indexOf(lab); if (i < 0) continue; const m = /^\s*[:：]\s*(.+)$/.exec(l.slice(i + lab.length)); if (m && m[1].trim()) { raw[it.k] = m[1].trim().slice(0, ANS_MAX); break; } }
  }
  const h = {};
  for (const [k, v] of Object.entries(raw)) { const it = BY_K.get(k); const x = hearValueOf(it, v); if (x === undefined) continue; if (it.type === "need") h.need = x; else h[k] = x; }
  return { raw, h };
}
// 返信で聞けた値をヒアリング欄に入れる。メールで聞いた項目は先方の答えで置きかえる（2026-12-15 福井さん。前は空いている項目だけだった）。
//   形にできなかった答え（「まだ決めていません」など）は入れないので、そのときは電話で聞いた値が残る。「メールで確認中」の印も外す
export function fillEmptyHearing(old, add) {
  const o = { ...(old || {}) }; const put = [];
  for (const [k, v] of Object.entries(add || {})) { if (v === "" || v == null || o[k] === v) continue; o[k] = v; put.push(k); }
  if (o.byMail && Object.keys(add || {}).length) delete o.byMail;
  return { h: o, put };
}

// アポの予定の本文（hearingCalText の型）に、先方の答えを書く（2026-12-15）。
//   FS が予定に書き足していても消さないよう、本文を作り直さず、型の「・項目名：」の行と「■検討時期」の下の行だけを書きかえる。
//   型に行が無い答えは、末尾の「■メールでの回答」にまとめる（せっかくの答えを落とさないため）。
//   答えが1つも読めなかった返信は、返信の本文をそのまま「■メールでの回答」に付ける。
//   raw：parseHearReply の raw、h：そろえた値（あれば型の見せ方で書く）、at：アポを取った日（卒年）、got：受信日の文字、body：返信の本文
export function fillCalHearing(desc, { raw = {}, h = {}, at = null, got = "", body = "" } = {}, choices) {
  const y = gradYears(at);
  const ls = String(desc || "").replace(/\r\n?/g, "\n").split("\n");
  const rest = [];
  // 型の行を探すのは、前に付けた「■メールでの回答」より上だけ（その塊の中の行を型の行と取り違えると、塊ごと消すときに答えも消えるため）
  const endAt = ls.findIndex((l) => l.trim().startsWith("■メールでの回答")); const lim = endAt < 0 ? ls.length : endAt;
  const findLine = (fn) => { const i = ls.findIndex(fn); return i >= 0 && i < lim ? i : -1; };
  for (const [k, ans] of Object.entries(raw)) {
    const it = BY_K.get(k); if (!it || !ans) continue;
    // 予定には先方の書いた文をそのまま出す（「本社10名、地方10名」の内訳を落とさない）。選択肢と月だけは型の書き方にそろえる
    const shownV = ((it.type === "choice" || it.type === "month") && h[k] != null && h[k] !== "" ? valueText(it, h, choices) : "") || ans;
    if (it.cal) {
      const lab = `${yearText(it.cal, y)}：`;
      const i = findLine((l) => l.trim().startsWith(lab));
      // 型の行は先方の答えで書く（入っている値も置きかえる。メールで聞いた項目は、先方が書いた答えがいちばん確かなため。
      //   2026-12-15 福井さん「メール返信の内容でアポとったときに作成されるフォーマットを埋めて」）
      if (i >= 0) { ls[i] = `${lab}${shownV}`; continue; }
    } else {
      const sec = HEAR_SECS.find((s) => s.k === it.sec);
      const i = sec ? findLine((l) => l.trim() === `■${yearText(sec.title, y).split("\n")[0]}`) : -1;
      if (i >= 0 && (i + 1 >= ls.length || !ls[i + 1].trim() || ls[i + 1].trim().startsWith("■"))) { ls.splice(i + 1, 0, shownV); continue; }
      if (i >= 0) { ls[i + 1] = shownV; continue; }
    }
    rest.push(`・${it.label}：${shownV}`);
  }
  const head = `■メールでの回答${got ? `（${got} 受信）` : ""}`;
  if (!Object.keys(raw).length && String(body).trim()) rest.push(String(body).trim().slice(0, 1500));
  // 「メールで確認中」の印は、返信を読んだら書きかえる
  const ni = ls.findIndex((l) => l.trim() === BYMAIL_NOTE);
  if (ni >= 0) ls[ni] = `※ ヒアリングはメールで回答あり${got ? `（${got} 受信）` : ""}`;
  let out = ls.join("\n");
  // やり直し（同じ日の返信をもう一度書く）で「■メールでの回答」が2つにならないよう、同じ見出しの塊は置きかえる
  const at0 = out.indexOf(`\n\n${head}\n`);
  if (at0 >= 0) { const nx = out.indexOf("\n\n", at0 + 2 + head.length); out = out.slice(0, at0) + (nx >= 0 ? out.slice(nx) : ""); }
  if (rest.length) out = `${out.replace(/\s+$/, "")}\n\n${head}\n${rest.join("\n")}`;
  return out;
}
