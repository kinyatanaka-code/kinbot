// 全社員のカレンダーから、MOCHICA の SF リードの空欄（担当者名・メール・電話・役職・部門）を埋める（2026-11-30 福井さん「全社員カレンダー参照によるリード情報埋め」）
//
// ── なぜカレンダーか ──
//   商談・アポの予定には、IS のヒアリングシート（■基本情報 担当者名:… メールアドレス:… 電話番号:…）や、
//   日程調整の自動登録（会社名・氏名・メールアドレス）、招待したお客様のメールが入っている。
//   DOC の人の予定も含めて全員分を読めば、MOCHICA のリードで空のままの担当者・連絡先をまとめて埋められる。
//
// ── 読み方（AI は使わない。決まった読み方だけ。mcsffill.js と同じ方針） ──
//   ・読む人：kinbot に登録した全員。「会社の全員」を選ぶと Google の社内名簿の全員も読む
//   ・読む権限：本人が Google 連携していれば本人の権限で、まだなら代表者（カレンダー照合の代表者）の権限で読む。
//     予定の詳細を共有していない人のカレンダーは読めないので、読めなかった人数と理由を画面に出す
//   ・商談らしい予定だけ使う（index.js の mcDealLevel と同じ見分け方＋ヒアリングシートの形）。【議事録投入】は複数社の写しなので使わない
//
// ── 書いてよい・書かないの決まり ──
//   ・書く先は MOCHICA のリード（Mochica（リード）・コンバート前・アプローチ禁止でない）だけ
//   ・最初からチェックが入るのは空の項目だけ。すでに値がある項目の書き換えは、画面で人がチェックしたときだけ
//   ・読むのも書くのも管理者が押したときだけ（自動では回さない）。書いた前後の値は mc_cal_fill_runs に残し、戻せるようにする
//
// SF の呼び出し：読むのはリードの一覧（2,000件ずつ）だけ、書くのは 200件ずつまとめて。Google・SF とも有料の呼び出しは無い。

import { jstDay } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { dbPool, listUsers, listGoogleConnectedOwners, getSettings } from "./db.js";
import { driveAccessToken } from "./google.js";
import { sfQuery, sfQueryAll, sfUpdateMany } from "./salesforce.js";
import { planFills,isPlaceholderName, splitName, phoneCand, FILL_KIND_LABEL } from "./mcsffill.js";

const nfkc = (v) => String(v ?? "").normalize("NFKC");
const OWN_MAIL = /@(neo-career|c-career|neocareer)\./i;
// このしくみで埋める項目（mcsffill.js の FILL_FIELDS のうち、予定から読めるもの）
export const CAL_APIS = ["LastName", "FirstName", "Title", "Department_Category__c", "Email", "MobilePhone", "phone2__c"];
const LEAD_SOQL = "Id, Company, Phone, IsConverted, Website, LastName, FirstName, Title, Department_Category__c, Email, MobilePhone, phone2__c";
const LEAD_WHERE = "RecordType.Name = 'Mochica（リード）' AND IsConverted = false AND Ban_Type__c = null";

// ── 予定の説明欄（HTML）を文にする。改行が <br> で入っているので、先に改行へ直してからタグを外す（CLAUDE.md の決まり） ──
export function htmlText(html) {
  return String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").slice(0, 20000);
}

// 見出し（項目名）→ 何の値か。ヒアリングシート・日程調整の自動登録・手書きのメモでよく見る書き方
const LABELS = [
  ["company", /^(会社名|企業名|貴社名|御社名|法人名|社名|会社|企業|お客様名|顧客名)$/],
  ["name", /^(担当者|担当者名|担当者氏名|ご担当者|ご担当者様|ご担当者名|ご担当者氏名|採用担当者|採用担当者名|採用ご担当者|採用ご担当者名|先方担当者?|先方|氏名|お名前|名前|ご氏名)$/],
  ["email", /^(メールアドレス|メール|e-?mail|mail|アドレス|ご担当者メールアドレス|担当者メールアドレス|連絡先メール)$/i],
  ["phone", /^(電話番号|電話|tel|携帯|携帯電話|携帯番号|携帯電話番号|直通|直通番号|直通電話|連絡先|ご連絡先|連絡先電話番号|担当者電話番号)$/i],
  ["title", /^(役職|肩書|肩書き|役職名)$/],
  ["dept", /^(部署|部署名|所属|所属部署|部門)$/],
];
// 1行を「見出し:値」に分ける。「■基本情報 担当者名:… メールアドレス:…」のように1行に並んでいても分ける（mchot.js の segs と同じ考え方）
function lines(text) {
  return String(text).replace(/\s*([■◆●▼【])/g, "\n$1").replace(/[ 　](?=[^\s\d:：■◆【][^\s:：■◆【]{1,13}[:：])/g, "\n").split(/\n+/).map((x) => x.trim()).filter(Boolean);
}
// 値の掃除：長さの上限・次の見出しの混入・URL/HTML の混入を除く（CLAUDE.md「文字列抽出は必ず上限とサニタイズ」）
function cleanVal(v) {
  const s = nfkc(v).replace(/^[\s:：\-ー]+/, "").replace(/\s+/g, " ").trim();
  if (!s || /<|>|https?:\/\//i.test(s)) return "";
  return s.slice(0, 80);
}
export function readLabeled(text) {
  const out = {};
  for (const ln of lines(nfkc(text))) {
    const x = ln.replace(/^[■◆●▼・*\-\s]+/, "");
    const m = /^【([^】]{1,14})】\s*[:：]?\s*(.+)$/.exec(x) || /^([^:：]{1,14}?)\s*[:：]\s*(.+)$/.exec(x);
    if (!m) continue;
    const key = m[1].replace(/[\s()（）]/g, "").replace(/^(先方の?|お客様の?)/, (h) => (/担当/.test(m[1]) ? h : ""));
    for (const [k, re] of LABELS) if (!out[k] && re.test(key)) { const v = cleanVal(m[2]); if (v) out[k] = v; break; }
  }
  return out;
}

// 人の名前として使ってよいか（会社名・役職だけ・仮置き・記号を弾く）
const CORP_WORD = /(株式会社|有限会社|合同会社|法人|組合|協会|\(株\)|\(有\)|会社|病院|学園|大学|事務所|センター|グループ|ホールディングス)/;
export function cleanPerson(v) {
  let s = nfkc(v).replace(/[（(][^)）]{0,20}[)）]/g, " ").replace(/(様|さま|さん|殿)\s*$/u, "").replace(/\s+/g, " ").trim();
  // 「伊藤様・堀内」「奥田様 篠原様」のように2人以上が並んでいたら、どの人か決められないので使わない（2026-12-01 本番の下見で見つけた）
  if (/(様|さま|さん)/.test(s) || /[、,，&＆]/.test(s) || (/・/.test(s) && /[一-龥]/.test(s))) return "";
  // 「人事部 山田太郎」「採用担当 山田」のように前に部署・役職が付いていたら外す
  s = s.replace(/^(\S*(部|課|室|グループ|チーム|担当|部長|課長|主任|係長|マネージャー|リーダー|代表取締役|代表|取締役|社長))\s+/u, "").trim();
  if (!s || s.length > 20 || /[@\d<>:：/／|｜_＿]/.test(s) || CORP_WORD.test(s) || isPlaceholderName(s)) return "";
  if (!/^[一-龥々〆ヶぁ-んァ-ヶーA-Za-z][一-龥々〆ヶぁ-んァ-ヶーA-Za-z .・]*$/u.test(s)) return "";
  if (/^[A-Za-z .]+$/.test(s) && s.split(" ").length < 2) return "";   // ローマ字1語（senaha など）はアカウント名のことが多い
  return s;
}
const ROLE = /(代表取締役社長|代表取締役|代表|社長|専務|常務|取締役|執行役員|本部長|人事部長|総務部長|部長|次長|人事課長|課長|係長|主任|室長|マネージャー|リーダー|人事責任者|採用責任者|人事担当|採用担当)/;
function deptOf(s) {
  const x = nfkc(s);
  if (/人事|採用|総務|労務/.test(x)) return "総務・人事・労務";
  if (/代表|社長|専務|常務|取締役|役員/.test(x)) return "経営者・役員";
  return "";
}
// 題名の「…：山田様」「…/山田様」「… 橋本 貴文様」からお客様の名前。
//   「姓 名様」は2語まとめて読む（前は「橋本 貴文様」の姓を「貴文」と読んでいた。2026-12-01 本番の下見）。
//   「様」が2つ以上ある題名（奥田様 篠原様）は、どの人か決められないので読まない
const NOT_NAME_WORD = /^(人事|採用|総務|労務|担当|ご担当|部長|課長|係長|主任|社長|代表|専務|常務|取締役|室長|男性|女性|初回|再提案|新規|商談|デモ|web|zoom|meet|オンライン|来社|訪問|御中)$/i;
export function personFromTitle(t) {
  const x0 = nfkc(t).replace(/【[^】]*】/g, " ");
  // 「株式会社システムソフト：榎本弥生/鳴海恵梨/東真菜様」のように「/」が2つ以上なら、複数の人が並んでいる（2回目の下見で見つけた）
  if ((x0.match(/[/／]/g) || []).length >= 2) return "";
  const x = x0.replace(/[_＿/／|｜]+/g, " ").replace(/\s+/g, " ").trim();
  if ((x.match(/様|さま/g) || []).length !== 1 || !/(様|さま)\s*$/.test(x)) return "";
  const w = x.replace(/(様|さま)\s*$/, "").split(/[\s:：]+/).filter(Boolean);
  if (w.length < 2) return "";   // 会社名が無い題名（「山田様」だけ）は、どの会社の人か分からない
  const last = w[w.length - 1], prev = w[w.length - 2];
  // 前の語が会社名でなく短い名前（漢字・かな 1〜4字）で、さらに前に会社名があるなら「姓 名」
  if (w.length >= 3 && last.length <= 4 && /^[一-龥々〆ヶぁ-んァ-ヶー]{1,4}$/u.test(prev) && !CORP_WORD.test(prev) && !NOT_NAME_WORD.test(prev)) {
    const both = cleanPerson(`${prev} ${last}`); if (both) return both;
  }
  return NOT_NAME_WORD.test(last) ? "" : cleanPerson(last);
}
// 商談でない予定（採用面接・学校との三者面談・説明会など。応募者の連絡先をリードに入れないため）
const NOT_DEAL = /面接|三者面談|選考|内定|説明会|インターン|入社式|内定式|研修|勉強会|セミナー|ウェビナー|webinar/i;
// 自社（ネオキャリア・MOCHICA）。自社の名前のリードには結びつけない（社内の予定がまとまって当たっていた）
export const OWN_CO = /ネオキャリア|シーキャリア|mochica|neo-?career|c-?career/i;

// ── 予定1件から、お客様の会社・担当者・連絡先を読む ──
//   deps：index.js の見分け方をそのまま使う（domOf＝会社のドメイン・coFromTitle＝題名の会社名・dealLevel＝商談らしさ）
export function extractEvent(ev, deps) {
  const title = String(ev.title || "");
  if (!title || ev.allDay || /議事録投入/.test(title) || NOT_DEAL.test(nfkc(title))) return null;   // 【議事録投入】は複数社の写し
  const atts = (ev.attendees || []).filter((a) => a && a.email);
  if (atts.length > 12) return null;   // 説明会・セミナーなど、お客様1社の商談ではない
  const lab = readLabeled(htmlText(ev.description));
  const lv = deps.dealLevel(ev);
  if (!lv && !(lab.name || lab.email)) return null;
  // 社外の参加者（自社・会議室を除く。フリーメールのお客様も入れる）
  const ext = atts.filter((a) => !a.self && !OWN_MAIL.test(a.email) && !/calendar\.google|resource\.calendar|group\.calendar/i.test(a.email));
  const extDoms = [...new Set(ext.map((a) => deps.domOf(a.email)).filter(Boolean))];
  const descMails = (htmlText(ev.description).match(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{2,120}\.[A-Za-z]{2,10}/g) || []).filter((e) => !OWN_MAIL.test(e));
  const domains = [...new Set([...extDoms, ...descMails.map((e) => deps.domOf(e)).filter(Boolean)])];
  const company = cleanVal(lab.company) || deps.coFromTitle(title) || "";
  if (OWN_CO.test(nfkc(company))) return null;   // 題名の会社が自社なら、お客様がどこか分からない
  // メール：見出しつきの値 → 社外の参加者が1人ならその人（招待客のフリーメールは応募者・個人のことが多いので使わない）
  let email = "";
  { const m = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{2,120}\.[A-Za-z]{2,10}/.exec(lab.email || ""); if (m && !OWN_MAIL.test(m[0])) email = m[0].toLowerCase(); }
  if (!email && ext.length === 1 && deps.domOf(ext[0].email)) email = String(ext[0].email).toLowerCase();
  // 担当者名：見出しつきの値 → 題名の「〇〇様」→ 社外の参加者が1人ならその表示名
  let person = cleanPerson(lab.name) || personFromTitle(title);
  if (!person && ext.length === 1 && ext[0].name) person = cleanPerson(ext[0].name);
  // 題名で会社名を「株式会社」なしで書くと（「アクセス 土屋様」「湖池屋 小原様」）、会社名を姓と読んでしまう。
  //   会社名と同じ語は人の名前から外す（2回目の下見で見つけた）
  { const cc = deps.coCore(company); const isCo = (w) => { const k = deps.coCore(w); return k.length >= 2 && cc.length >= 2 && k.includes(cc); };   // 「佐藤工業の佐藤様」の姓は消さないよう、会社名を丸ごと含む語だけ外す
    const ws = person.split(" ").filter((w) => !isCo(w)); person = ws.length ? cleanPerson(ws.join(" ")) : ""; }
  const phone = lab.phone ? phoneCand(lab.phone, "calendar", lab.phone) : null;
  const role = (lab.title && (ROLE.exec(lab.title) || [])[0]) || (lab.name && (ROLE.exec(lab.name) || [])[0]) || "";
  const dept = deptOf(lab.dept || "") || deptOf(role);
  if (!company && !domains.length) return null;   // どの会社か分からなければ使えない
  if (!person && !email && !phone && !role) return null;   // 埋めるものが無い
  return { company, domains, person, email, phone, title: role ? cleanVal(lab.title || role).slice(0, 40) : "", dept,
    evTitle: title.slice(0, 80), start: ev.start || "", strong: lv === 2 || !!(lab.name || lab.email) };
}

// ── SF のリードの索引（会社名の芯・メールのドメイン・Web サイトのドメイン） ──
export function buildIndex(leads, deps) {
  const byCore = new Map(), byDom = new Map();
  const push = (m, k, l) => { if (!k) return; const a = m.get(k) || []; if (a.length < 50) a.push(l); m.set(k, a); };
  for (const l of leads) {
    if (OWN_CO.test(nfkc(l.Company))) continue;   // 自社の名前のリード（社内のテスト・まちがって作られたもの）には当てない
    const core = deps.coCore(l.Company); l.__core = core; l.__doms = [];
    if (core.length >= 2) push(byCore, core, l);
    const d1 = l.Email ? deps.domOf(l.Email) : "";
    let host = ""; try { host = l.Website ? new URL(/^https?:/i.test(l.Website) ? l.Website : `https://${l.Website}`).hostname.replace(/^www\./, "") : ""; } catch { /* 読めない URL は使わない */ }
    const d2 = host ? deps.domOf(`x@${host}`) : "";
    for (const d of new Set([d1, d2].filter(Boolean))) { l.__doms.push(d); push(byDom, d, l); }
  }
  return { byCore, byDom };
}
// 予定から読んだ会社に当たるリード。①ドメイン（同じドメインのリードが1社の芯にまとまるときだけ）②会社名の芯がぴったり同じ
//   芯だけで当てたときは、リードにある会社のドメインが予定のドメインと違えば別の会社とみなして外す
export function matchLeads(info, idx, deps) {
  const want = deps.coCore(info.company);
  for (const d of info.domains) {
    const ls = idx.byDom.get(d) || []; if (!ls.length) continue;
    const cores = [...new Set(ls.map((l) => l.__core))];
    // ドメインのリードが別の名前の会社1社だけでも、予定の会社名と同じ名前のリードが SF にあるなら、そちらを信じる（会社名の照合に回す）
    const hit = want && cores.includes(want) ? ls.filter((l) => l.__core === want) : cores.length === 1 && !(want && (idx.byCore.get(want) || []).length) ? ls : [];
    if (hit.length) return { how: "メールのドメイン", leads: hit.slice(0, 5) };
  }
  // 英字だけの短い名前（「JAPAN」）は、ほかの会社名（BYD JAPAN）の一部でも同じ芯になるので、会社名だけでは当てない
  if (want.length >= 3 && !(/^[a-z0-9&.\-]+$/.test(want) && want.length < 6)) {
    const ls = (idx.byCore.get(want) || []).filter((l) => !info.domains.length || !l.__doms.length || l.__doms.some((d) => info.domains.includes(d)));
    if (ls.length) return { how: "会社名", leads: ls.slice(0, 5) };
  }
  return { how: "", leads: [] };
}
// 1つのリードに当たった予定（新しい順）から、項目ごとの候補（mcsffill.js の形）。名前と役職は同じ予定から取る
export function candsFor(infos) {
  const out = []; const add = (api, value, why) => { if (value && !out.some((c) => c.api === api)) out.push({ api, value, src: "calendar", why }); };
  const why = (x) => `予定「${x.evTitle.slice(0, 30)}」${x.start ? `（${String(x.start).slice(0, 10).replace(/-/g, "/")}・${x.ownerName || x.owner || ""}）` : ""}`;
  const sorted = [...infos].sort((a, b) => (b.strong - a.strong) || String(b.start).localeCompare(String(a.start)));
  const p = sorted.find((x) => x.person);
  if (p) { const sp = splitName(p.person); if (sp) { add("LastName", sp.last, why(p)); if (sp.first) add("FirstName", sp.first, why(p)); }
    if (p.title) add("Title", p.title, why(p)); }
  // メール・電話・部門は、名前を取った予定から取る。ほかの予定から足すのは、その予定に別の人の名前が無いときだけ
  //   （別の人の予定のメールを、この人のものとして入れないため。2026-12-01 本番の下見で、名前とメールが別々の予定から来ていた）
  const from = p ? [p, ...sorted.filter((x) => x !== p && (!x.person || x.person === p.person))] : sorted;
  const e = from.find((x) => x.email); if (e) add("Email", e.email, why(e));
  for (const x of from) if (x.phone && !out.some((c) => c.api === x.phone.api)) add(x.phone.api, x.phone.value, why(x));
  const d = from.find((x) => x.dept); if (d) add("Department_Category__c", d.dept, why(d));
  return out;
}

// SF のリードの担当者と、予定の担当者が同じ人か（SF が仮置き・空なら同じとみなす）。
//   別の人なら、役職・メール・電話など人に付く項目は空欄でも最初はチェックしない（鈴木さんのリードに佐藤さんの役職が入らないように）
export function samePerson(lead, cands) {
  const ln = (cands.find((c) => c.api === "LastName") || {}).value;
  if (isPlaceholderName(lead.LastName, lead.Company)) return true;
  if (!ln) return true;   // 予定に名前が無ければ比べられない（メールのドメインで当てた連絡先として扱う）
  const z = (v) => nfkc(v).replace(/\s+/g, "");
  return z(lead.LastName) === z(ln);
}
export function defaultOn(p, same) { return p.kind === "new" && !!p.on && (same || !["FirstName", "Title", "Department_Category__c", "Email", "MobilePhone", "phone2__c"].includes(p.api)); }

// ── Google：カレンダーと社内名簿を読む（読む項目を絞って軽くする。混んでいると言われたら少し待って読み直す） ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function gget(token, url) {
  for (let k = 0; ; k++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) return r.json();
    const t = await r.text();
    if (k < 3 && (r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimit|userRateLimit|quotaExceeded/i.test(t)))) { await sleep(1500 * (k + 1)); continue; }
    throw new Error(`${r.status}：${t.replace(/\s+/g, " ").slice(0, 120)}`);
  }
}
async function readCal(token, calId, timeMin, timeMax) {
  const out = []; let pt = "";
  for (let g = 0; g < 6; g++) {
    const p = new URLSearchParams({ singleEvents: "true", maxResults: "2500", timeMin, timeMax,
      fields: "nextPageToken,items(id,status,summary,description,start,attendees(email,displayName,self,resource))" });
    if (pt) p.set("pageToken", pt);
    const d = await gget(token, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?${p}`);
    for (const ev of d.items || []) {
      if (ev.status === "cancelled") continue;
      out.push({ id: ev.id, title: ev.summary || "", start: (ev.start && (ev.start.dateTime || ev.start.date)) || "", allDay: !(ev.start && ev.start.dateTime), description: ev.description || "",
        attendees: (ev.attendees || []).filter((a) => a && a.email && !a.resource).map((a) => ({ email: a.email, name: a.displayName || "", self: !!a.self })) });
    }
    if (!d.nextPageToken) break; pt = d.nextPageToken;
  }
  return out;
}
async function listDirectory(token) {
  const out = []; let pt = "";
  for (let g = 0; g < 30; g++) {
    const p = new URLSearchParams({ readMask: "names,emailAddresses", sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE", pageSize: "1000" }); if (pt) p.set("pageToken", pt);
    const d = await gget(token, `https://people.googleapis.com/v1/people:listDirectoryPeople?${p}`);
    for (const x of d.people || []) { const email = String(((x.emailAddresses || [])[0] || {}).value || "").toLowerCase(); if (email) out.push({ email, name: ((x.names || [])[0] || {}).displayName || "" }); }
    if (!d.nextPageToken) break; pt = d.nextPageToken;
  }
  return out;
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }

// ── 登録 ──
//   deps：isAdmin(req)・sfActor(req)・domOf・coCore・coFromTitle・dealLevel（index.js の MOCHICA のカレンダー照合と同じもの）
export function registerMcCalFill(app, deps) {
  const P = () => dbPool();
  let ready = null;
  const ensure = () => (ready = ready || P().query(`CREATE TABLE IF NOT EXISTS mc_cal_fill_runs (id SERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), by_user TEXT, stat JSONB, items JSONB, written JSONB)`).catch((e) => { ready = null; throw e; }));
  let job = null;   // いま動いている読み取り・書き込み（1つだけ）
  const me = (req) => String(req.user || "").toLowerCase();
  const guard = (fn) => async (req, res) => {
    try { if (!req.user) return res.status(401).json({ error: "ログインしてください" }); if (!deps.isAdmin(req)) return res.status(403).json({ error: "カレンダーからの補完は MOCHICALL の管理者だけが使えます" }); await ensure(); await fn(req, res); }
    catch (e) { console.error("[mccalfill]", req.path, e.message); res.status(500).json({ error: `うまくいきませんでした：${e.message}` }); }
  };

  async function scan({ by, sfOwner, scope, days, ahead }) {
    const st = { scope, days, ahead, people: 0, read: 0, readOwn: 0, readRep: 0, unread: 0, unreadWhy: {}, events: 0, deals: 0, matched: 0, leads: 0, fields: 0, dirErr: "" };
    job.phase = "読む人を集めています";
    const s0 = await getSettings().catch(() => ({}));
    const readers = [...new Set([s0.apoScanOwner, s0.apoInviteOwner, s0.apoCalendarOwner, by].map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))];
    const conn = await listGoogleConnectedOwners().catch(() => []);
    const ownOf = new Map(); for (const c of conn) { ownOf.set(String(c.owner).toLowerCase(), c.owner); if (c.google_email) ownOf.set(String(c.google_email).toLowerCase(), c.owner); }
    const people = new Map();
    for (const u of await listUsers().catch(() => [])) { const e = String(u.email || "").toLowerCase(); if (/@/.test(e)) people.set(e, u.name || e); }
    if (scope === "all") {
      let ok = false;
      for (const r of readers) { try { const tk = await driveAccessToken(r); if (!tk) continue; for (const p of await listDirectory(tk)) if (!people.has(p.email)) people.set(p.email, p.name || p.email); ok = true; break; } catch (e) { st.dirErr = String(e.message).slice(0, 160); } }
      if (ok) st.dirErr = "";
    }
    const list = [...people.entries()].map(([email, name]) => ({ email, name }));
    st.people = list.length; job.total = list.length; job.done = 0; job.phase = "カレンダーを読んでいます";
    const now = Date.now(); const timeMin = new Date(now - days * 86400e3).toISOString(), timeMax = new Date(now + ahead * 86400e3).toISOString();
    const toks = new Map(); const tok = async (o) => { if (!toks.has(o)) toks.set(o, await driveAccessToken(o).catch(() => null)); return toks.get(o); };
    const infos = [];
    await pool(list, 4, async (p) => {
      let evs = null, how = "", why = "";
      const own = ownOf.get(p.email);
      if (own) { try { const tk = await tok(own); if (tk) { evs = await readCal(tk, "primary", timeMin, timeMax); how = "own"; } } catch (e) { why = String(e.message).slice(0, 40); } }
      if (!evs) for (const r of readers.slice(0, 2)) { try { const tk = await tok(r); if (!tk) continue; evs = await readCal(tk, p.email, timeMin, timeMax); how = "rep"; break; } catch (e) { why = why || String(e.message).slice(0, 40); } }
      if (!evs) { st.unread++; const k = /^40[34]/.test(why) ? "予定の詳細が共有されていない" : why ? why.slice(0, 30) : "読む権限のある人がいない"; st.unreadWhy[k] = (st.unreadWhy[k] || 0) + 1; }
      else if (evs.length && !evs.some((ev) => ev.title)) {
        // 「空き時間だけ共有」のカレンダーは、題名の無い予定だけが返る。中身を読めないので読めなかった数に入れる
        st.unread++; const k = "予定の詳細が共有されていない"; st.unreadWhy[k] = (st.unreadWhy[k] || 0) + 1;
      } else {
        st.read++; if (how === "own") st.readOwn++; else st.readRep++;
        st.events += evs.length;
        for (const ev of evs) { const x = extractEvent(ev, deps); if (x) { x.owner = p.email; x.ownerName = p.name; infos.push(x); } }
      }
      job.done++;
    });
    st.deals = infos.length;
    job.phase = "SF のリードを読んでいます"; job.done = 0; job.total = 0;
    const leads = await sfQueryAll(sfOwner, `SELECT ${LEAD_SOQL} FROM Lead WHERE ${LEAD_WHERE}`, 200000, (n, t) => { job.done = n; job.total = t; });
    job.phase = "突き合わせています";
    const idx = buildIndex(leads, deps); const byLead = new Map();
    for (const x of infos) {
      const m = matchLeads(x, idx, deps); if (!m.leads.length) continue; st.matched++;
      for (const l of m.leads) { const a = byLead.get(l.Id) || { lead: l, how: m.how, infos: [] }; a.infos.push(x); byLead.set(l.Id, a); }
    }
    const day = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
    const items = [];
    for (const [id, a] of byLead) {
      const cands = candsFor(a.infos);
      const plan = planFills(cands, a.lead, { day }).filter((p) => p.kind !== "same" && CAL_APIS.includes(p.api));
      if (!plan.length) continue;
      const same = samePerson(a.lead, cands);
      items.push({ id, company: a.lead.Company || "", how: a.how, n: a.infos.length, other: same ? "" : String(a.lead.LastName || ""), cands,
        plan: plan.map((p) => ({ api: p.api, label: p.label, cur: p.cur, value: p.value, kind: p.kind, why: p.why, on: defaultOn(p, same) })) });
    }
    items.sort((x, y) => y.plan.filter((p) => p.on).length - x.plan.filter((p) => p.on).length || String(x.company).localeCompare(String(y.company), "ja"));
    st.leads = items.length; st.fields = items.reduce((s, it) => s + it.plan.filter((p) => p.on).length, 0);
    const r = await P().query(`INSERT INTO mc_cal_fill_runs (by_user, stat, items, written) VALUES ($1,$2,$3,'{}'::jsonb) RETURNING id`, [by, JSON.stringify(st), JSON.stringify(items)]);
    console.log(`[mccalfill] ${st.people}人（読めた${st.read}）・商談の予定${st.deals}件 → リード${st.leads}件・空欄${st.fields}項目`);
    return r.rows[0].id;
  }

  // 書く直前に SF の今の値を読み直して比べ直す（下見のあとに人が直していることがあるため）。picks が無い項目は「空欄だけ」
  async function write({ runId, sfOwner, ids, picks }) {
    const run = (await P().query(`SELECT id, items, written FROM mc_cal_fill_runs WHERE id=$1`, [runId])).rows[0];
    if (!run) throw new Error("下見が見つかりません。もう一度カレンダーを読んでください");
    const want = ids && ids.length ? new Set(ids) : null;
    const items = (run.items || []).filter((it) => !want || want.has(it.id));
    const written = run.written || {}; const day = jstDay();
    job.total = items.length; job.done = 0; job.phase = "SF に書いています";
    let ok = 0, ng = 0, nf = 0;
    for (let i = 0; i < items.length; i += 200) {
      const part = items.slice(i, i + 200);
      const q = part.map((it) => `'${String(it.id).replace(/[^A-Za-z0-9]/g, "")}'`).join(",");
      const cur = new Map((((await sfQuery(sfOwner, `SELECT ${LEAD_SOQL} FROM Lead WHERE Id IN (${q}) AND ${LEAD_WHERE}`)) || {}).records || []).map((l) => [l.Id, l]));
      const recs = []; const used = new Map();
      for (const it of part) {
        const c = cur.get(it.id);
        if (!c) { written[it.id] = { at: Date.now(), ok: false, err: "SF で MOCHICA のリードでなくなった（コンバート・禁止・削除）ので書いていません" }; ng++; continue; }
        const pk = (picks && picks[it.id]) || {};
        const plan = planFills(it.cands, c, { day }).filter((p) => CAL_APIS.includes(p.api) && p.kind !== "same" && p.send != null);
        // 姓を書き換えると決めたら、同じ予定の名も一緒に入れる（姓だけ変わって前の人の名が残らないように）
        const has = (api) => Object.prototype.hasOwnProperty.call(pk, api);
        const same = pk.LastName ? true : samePerson(c, it.cands);   // 姓を予定の人に書き換えるなら、その人の役職・部門なども入れてよい
        const use = plan.filter((p) => (has(p.api) ? !!pk[p.api] : p.api === "FirstName" && pk.LastName ? true : defaultOn(p, same)));
        if (!use.length) { written[it.id] = { at: Date.now(), ok: true, fields: [], note: "書く項目がありませんでした（SF がもう埋まっている）" }; continue; }
        const rec = { Id: it.id }; for (const p of use) rec[p.api] = p.send; recs.push(rec);
        used.set(it.id, use.map((p) => ({ api: p.api, label: p.label, before: p.cur, after: p.value })));
      }
      if (recs.length) for (const r of await sfUpdateMany(sfOwner, "Lead", recs)) {
        if (r.ok) { ok++; nf += (used.get(r.id) || []).length; written[r.id] = { at: Date.now(), ok: true, fields: used.get(r.id) }; }
        else { ng++; written[r.id] = { at: Date.now(), ok: false, err: r.error, fields: used.get(r.id) }; }
      }
      job.done = Math.min(items.length, i + 200);
      await P().query(`UPDATE mc_cal_fill_runs SET written=$2 WHERE id=$1`, [runId, JSON.stringify(written)]);
    }
    console.log(`[mccalfill] SF に書きました：リード${ok}件・${nf}項目（書けなかった${ng}件）`);
    return { ok, ng, fields: nf };
  }

  // 時間がかかる（全員のカレンダー・数万件のリード）ので、押したらすぐ返し、画面は様子を読みに来る
  const start = (kind, fn) => {
    if (job && job.running) return false;
    job = { kind, running: true, phase: "始めています", done: 0, total: 0, at: Date.now(), err: "", result: null };
    fn().then((r) => { job.result = r; }).catch((e) => { job.err = String(e.message || e).slice(0, 300); console.error("[mccalfill]", kind, e.message); }).finally(() => { job.running = false; job.end = Date.now(); });
    return true;
  };

  app.get("/api/mccall/cal-fill", guard(async (req, res) => {
    const id = parseInt(req.query.run, 10);
    // 様子は DB を読む前に写しておく。読んでいる間に終わると「終わった」のに古い結果を返し、画面が書いた結果を出さなくなるため
    const jb = job && { ...job };
    const r = (await P().query(id ? `SELECT * FROM mc_cal_fill_runs WHERE id=$1` : `SELECT * FROM mc_cal_fill_runs ORDER BY id DESC LIMIT 1`, id ? [id] : [])).rows[0];
    const q = nfkc(req.query.q || "").trim().toLowerCase();
    const items = r ? (r.items || []).filter((it) => !q || nfkc(it.company).toLowerCase().includes(q)) : [];
    const off = Math.max(0, parseInt(req.query.offset, 10) || 0), lim = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 300));
    res.json({ ok: true, job: jb, kinds: FILL_KIND_LABEL, run: r ? { id: r.id, at: r.at, by: r.by_user, stat: r.stat, total: items.length, written: r.written || {}, items: items.slice(off, off + lim) } : null });
  }));
  app.post("/api/mccall/cal-fill/scan", guard(async (req, res) => {
    const b = req.body || {};
    const scope = b.scope === "all" ? "all" : "kinbot";
    const days = Math.max(7, Math.min(365, parseInt(b.days, 10) || 180)), ahead = Math.max(0, Math.min(90, parseInt(b.ahead, 10) || 30));
    const sfOwner = await deps.sfActor(req);
    if (!start("scan", () => scan({ by: me(req), sfOwner, scope, days, ahead }))) return res.status(409).json({ error: "ほかの読み取りか書き込みが動いています。終わってからもう一度押してください" });
    res.json({ ok: true, job });
  }));
  app.post("/api/mccall/cal-fill/write", guard(async (req, res) => {
    const b = req.body || {}; const runId = parseInt(b.run, 10);
    if (!runId) return res.status(400).json({ error: "どの下見を書くかが分かりません。画面を読み直してください" });
    const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 20000) : null;
    const sfOwner = await deps.sfActor(req);
    if (!start("write", () => write({ runId, sfOwner, ids, picks: b.picks && typeof b.picks === "object" ? b.picks : null }))) return res.status(409).json({ error: "ほかの読み取りか書き込みが動いています。終わってからもう一度押してください" });
    res.json({ ok: true, job });
  }));
}
