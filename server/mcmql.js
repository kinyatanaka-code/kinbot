// MOCHICALL：「かける」に出すリードの条件（MQL）と、並びの点（2026-11-23 オーナー決定・定義案 mochicall-mql.md）
//
// なぜ作ったか：
//   いままで「かける」に出る条件は、トーク・企業調査・アプローチ禁止など「架電の準備」だけで、
//   「かけてはいけない・かけても無駄」なリード（オプトアウト・番号が使えない・商談中の会社・実績ゼロのリード元など）を外す条件が無かった。
//   インターンの手数と迷いを減らすため、SF の過去180日の数字で根拠のあるものだけを必須の条件にし、
//   「アポが取れやすい」ほうは外さずに並びの点に回す（量を割らないため）。
//
// 決めごと（2026-11-23 オーナー）：
//   ・必須は M1〜M7・M9。M8（FS が追っている失注を外す）は入れない＝FS が追っている失注も「かける」に出す。
//   ・SF の状態が「アーカイブ」でも、アプローチ禁止に当たらなければ出す（アーカイブを理由に外さない）。
//   ・外れたリードは消さない。印（mql）を持たせて「かける」に出さないだけ。管理者の絞り込みで理由が分かる。
//
// 2026-11-30 福井さん「MQL 定義を8つに」：アプローチ禁止（kinbot の名簿・SF）・MOCHICA ユーザー・使えない番号（SF の印・フリーダイヤルだけ・番号なし）・
//   商談中・利用中の会社・実績ゼロ帯のリード元だけにした。コンバート済み・オプトアウト・退職・失注理由・14日以内の接触では外さない
//   （かけてよいかどうかを広く取り、細かい外し方は流れの段3「かけられる」で管理者が選ぶ）。名簿と MOCHICA ユーザーは呼ぶ側（名簿・BALES の印）で見る。
//
// DB も通信も使わない純粋な関数だけにして、node で直接試せるようにしている（mccadence.js と同じ作り）。

import { PhoneNumber } from "./mcmodel_phone.js";
import { SRC_BY } from "./mcleadsrc.js";   // 試しの CSV に出す「リード元の決め方」の名前（mcleadsrc.js も DB・通信なし）

// 計算のしかたを変えたら上げる（上がると、次に読んだときに全部やり直す）。2＝8つの定義（2026-11-30）
export const MQL_V = 2;

import { nk as nk } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const DAY = 86400e3;
const JST = 9 * 3600e3;
// 日本時間の日付は server/mcmodel_jst.js（読めない値は例外にせず ""）
import { jstYmd } from "./mcmodel_jst.js";
import { SF_EMPTY_SOURCE } from "./mcmodel_leadsource.js";

// ---- 判定に使う SF のリードの項目（夜にまとめて読み直す。SF から足すときにも読む） ----
//   アプローチ禁止・コンバート・オプトアウト・退職・電話の除外・前回の結果・人の最終活動日・失注・MA・採用人数・取引先への結びつき
export const MQL_SF_FIELDS = ["Id", "IsConverted", "Status", "LeadSource", "Phone", "MobilePhone", "Ban_Type__c",
  "Mochica_optout_check__c", "Retire_check__c", "ExclusionFlag_Phone__c", "last_action_status__c", "Last_ActiveDate__c",
  "Lostopp_reason1__c", "LostOpp_lostdate__c", "Number_of_hires__c", "Pardot_score_contact__c", "pi__last_activity__c", "relationacctID__c",
  // 2026-11-29 福井さん（切り口とアポ確率の材料）：失注の次回アクション日・失注理由（中）。「リスケのため未商談」は大・中のどちらかに入る
  "Lostopp_reason2__c", "Lostopp_nextaction__c"];
// SF のリード1件 → 手元に持つ形（値のある項目だけ。読んだ日時も付ける）。
//   採用イベントの参加（キャンペーンメンバー）は、同じ SOQL の中の子の問い合わせ（CampaignMembers）で一緒に読んだものを _cm に新しい順で5件まで持つ
//   （別に問い合わせると SF の API の回数が倍になるため）。n＝キャンペーン名・st＝参加状況・r＝応答済み・d＝日付（キャンペーンの開始日→応答日→登録日）
export function sfxOf(rec, at = new Date()) {
  const o = { _at: new Date(at).toISOString() };
  for (const k of MQL_SF_FIELDS) { const v = rec && rec[k]; if (v != null && v !== "") o[k] = typeof v === "string" ? v.slice(0, 200) : v; }
  const cms = rec && rec.CampaignMembers && Array.isArray(rec.CampaignMembers.records) ? rec.CampaignMembers.records : null;
  //   子の問い合わせで読んだのに参加が無いリードは SF では null が返る。読んでいない（古い sfx）と分けるため、空の配列にする
  if (!cms && rec && Object.prototype.hasOwnProperty.call(rec, "CampaignMembers")) o._cm = [];
  if (cms) o._cm = cms.slice(0, 5).map((m) => ({ n: nk((m.Campaign && m.Campaign.Name) || "").slice(0, 80), st: nk(m.Status).slice(0, 40), r: !!m.HasResponded,
    d: String((m.Campaign && m.Campaign.StartDate) || m.FirstRespondedDate || m.CreatedDate || "").slice(0, 10) }));
  return o;
}

// ---- M6：実績ゼロ帯のリード元（SF の過去180日：100件以上あって、コンバート率 0.35% 未満の16の元。約1.3万件で17件だけ） ----
//   リード元が空（SF で「なし」）も 2,112件で0件なので同じ扱い（下の effectiveSource で空を「（なし）」にする）
export const ZERO_SOURCES = ["HR-EXPO", "BPOアウトバウンド", "新卒研修", "HR-EXPO東京20250625", "HR EXPO 東京_20230510", "RIハウスリード", "HRオンライン展示会",
  "Hrog", "DXPO", "新卒WATCH", "HRオンライン展示会202012", "Bスポンサーズ", "不明", "九州EXPO", "BOXIL", SF_EMPTY_SOURCE];
// 並びの点を足すリード元（アウトバウンド 1.16%・失注リサイクル 4.17%・自然検索 9〜20%・過去ユーザー 2.46%。平均 1.04%）
export const GOOD_SOURCES = ["アウトバウンド", "失注リサイクル", "Google Natural Search", "Bing Natural Search", "過去ユーザー"];
// M7：かけても戻らない失注理由（合わせて 491件中1件。同じ失注リサイクルの平均なら約25件は出るはず）
export const LOST_DEAD = ["機能面", "価格", "親会社の意向", "LINENG", "運用イメージ"];
// 並びの点を足す失注理由（タイミング・検討時期 26.8%／予算・リソース制約 17.5%／情報収集・温度感低 11.0%）
export const LOST_GOOD = ["タイミング・検討時期", "予算・リソース制約", "情報収集・温度感低"];
const setOf = (a) => new Set(a.map((x) => nk(x).toLowerCase()));
const ZERO = setOf(ZERO_SOURCES), GOOD = setOf(GOOD_SOURCES), DEAD = setOf(LOST_DEAD), LGOOD = setOf(LOST_GOOD);
const has = (S, v) => S.has(nk(v).toLowerCase());

// 外れた理由（管理者の絞り込み「MQL 外の理由」に出す名前）。上から重い順
export const MQL_WHY = {
  ban: "アプローチ禁止（SF）",
  phone_sf: "SF で使えない番号の印（電話の除外・現アナ）",
  phone_free: "フリーダイヤル（0120・0800）しか無い",
  phone_none: "発信できる番号が無い",
  account: "商談中・利用中の会社（SF の取引先）",
  source: "実績ゼロ帯のリード元（展示会など）",
};
// 前の版（MQL_V 1）で付けた印のうち、今の定義に残っている理由だけを見る（夜に付け直すまでの間、古い理由で外さないため）
export function mqlWhyNow(why) { return (Array.isArray(why) ? why : []).filter((w) => Object.prototype.hasOwnProperty.call(MQL_WHY, w)); }
export const MQL_OK_LABEL = "MQL（かけるに出る）";
export const MQL_NONE_LABEL = "まだ判定していない";

// 「なし」「解除」はアプローチ禁止ではない（server/index.js の同期と同じ考え）
const NOT_BAN = /^(なし|無し|解除|-|ー|－|なし（解除）)$/;
// SF のリード元のうち、MOCHICALL が付けた「ソースなし」の置き換え（segOf の既定値）。分からないのと同じ
//   比べるときは NFKC でそろえる（全角のかっこが半角になるため）
const SEG_PLACEHOLDER = new Set(["Bales（ソースなし）", "CSV 取り込み", "DOC（ソースなし）", "不明"].map(nk));
const SF_PLACEHOLDER = nk("SF（ソースなし）");

// どのリード元で判定するか：SF のリード（いちばん確か）→ リードに書いてあった元（CSV の列・BALES・DOC）→ リストに付けた元 → 分からない
//   SF のリードと結びついていて元が空なら「（なし）」（ゼロ帯）。SF に無いリードで分からないものは外さない（known=false）
export function effectiveSource({ sfx, seg, src, listSource } = {}) {
  const S = sfx && !sfx._missing ? sfx : null;
  if (S) return { v: nk(S.LeadSource) || SF_EMPTY_SOURCE, known: true, by: "SF" };
  const s = nk(seg && seg.source);
  if (src === "sf") return { v: s && s !== SF_PLACEHOLDER ? s : SF_EMPTY_SOURCE, known: true, by: "SF" };
  if (s && !SEG_PLACEHOLDER.has(s)) return { v: s, known: true, by: "リード" };
  const l = nk(listSource);
  if (l) return { v: l, known: true, by: "リスト" };
  return { v: "", known: false, by: "" };
}

// ---- 電話番号（M4） ----
const digitsOf = (v) => PhoneNumber.parse(v).digits;   // 電話の入口は server/mcmodel_*.jsphone.js
const tail10 = (v) => PhoneNumber.parse(v).tail10;
// 1社にある番号の候補（画面で発信できる番号と同じ：代表・元のデータの電話・受付で聞いた直通・追加の番号・担当者の番号）
export function phoneCands({ phone, data, gate, info } = {}) {
  const out = [];
  const add = (v) => { if (v != null && typeof v !== "object" && String(v).trim()) out.push(String(v)); };
  add(phone);
  for (const [k, v] of Object.entries(data || {})) if (/tel|phone/i.test(k)) add(v);
  if (gate && gate.direct) add(gate.direct);
  const I = info || {};
  for (const p of I.phones || []) add(p && p.number);
  for (const c of I.contacts || []) add(c && c.phone);
  return out;
}
// MOCHICALL で相手に届いた結果（番号が生きている証拠）。SF の「現アナ」より新しいので、そちらを信じる
const REACHED = new Set(["absent", "blocked", "callback_req", "inquiry", "apo", "doc_send", "follow", "reject", "ban", "single"]);
export function phoneJudge(cands, sfx, lastOutcome) {
  const S = sfx && !sfx._missing ? sfx : null;
  const bad = new Set();
  if (S) {
    // 電話の除外フラグは「この番号にかけない」の印なのでいつも守る。現アナは MOCHICALL で届いていれば古い情報として無視
    const dead = /現アナ|現在使われていない/.test(String(S.last_action_status__c || "")) && !REACHED.has(lastOutcome);
    if (S.ExclusionFlag_Phone__c === true || dead) { const t = tail10(S.Phone || cands[0]); if (t) bad.add(t); }
  }
  let free = false, marked = false; const ok = [];
  for (const c of cands) {
    const d = digitsOf(c);
    if (!/^0\d{9,10}$/.test(d)) continue;
    if (/^0(120|800)/.test(d)) { free = true; continue; }
    if (bad.has(d.slice(-10))) { marked = true; continue; }
    ok.push(d);
  }
  if (ok.length) return { ok: true, n: ok.length };
  return { ok: false, why: marked ? "phone_sf" : free ? "phone_free" : "phone_none" };
}

// 採用人数の下限（「6～10名」→6、「301名～」→301、「不明」→null）
export function hiresLow(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = nk(v).match(/(\d+)/); return m ? parseInt(m[1], 10) : null;
}

// ---- MQL の判定（1件） ----
// x：{ src, seg, sfx, listSource, phone, data, gate, info, lastAt, lastOutcome, busyAcct }
//   sfx：SF のリードを読んだもの（sfxOf）。SF に無い／まだ読んでいないリードは null。SF で見つからなかったら { _missing: true }
//   busyAcct：商談中・利用中の取引先に当たったか（SF の取引先の状態から、呼ぶ側が決める）
// 戻り値：{ v, ok, why:[理由], until, src, p:{並びの点の材料}, at }
//   until：時間がたてば外れる理由（M9）だけのとき、その日時。その日時を過ぎれば「かける」に出る（夜の読み直しを待たない）
export function mqlOf(x = {}, now = new Date()) {
  // 顧客リスト（CS がかける今のお客様）は新規営業の MQL の決まりで外さない（2026-12-01 福井さん「CS のかけ先に顧客リストを」）。
  //   お客様は SF で「商談中・取引先あり」などに当たって全部外れてしまうため。アプローチ禁止は「かける」の名簿で毎回はじく
  if (x.src === "cust") return { v: MQL_V, ok: true, why: [], until: null, src: null, p: {}, at: now.toISOString() };
  const S = x.sfx && !x.sfx._missing ? x.sfx : null;
  const why = [];
  // M1：アプローチ禁止（名簿でも毎回はじいているが、理由が分かるように印にも残す）
  if (S && nk(S.Ban_Type__c) && !NOT_BAN.test(nk(S.Ban_Type__c))) why.push("ban");
  // M4：発信できる番号がある（ほかの番号が生きていれば、その番号で出す）
  const ph = phoneJudge(phoneCands(x), S, x.lastOutcome);
  if (!ph.ok) why.push(ph.why);
  // M5：商談中・利用中の会社ではない
  if (x.busyAcct) why.push("account");
  // M6：実績ゼロ帯のリード元ではない（分からないものは外さない）
  const es = effectiveSource(x);
  if (es.known && has(ZERO, es.v)) why.push("source");
  // 失注理由（M7）は外す条件から外した（2026-11-30）。並びの点には使う
  const lostReason = nk((S && S.Lostopp_reason1__c) || (x.seg && x.seg.lost && x.seg.lost.reason !== "理由なし" ? x.seg.lost.reason : ""));
  // M9（14日以内の接触）も外す条件から外した（2026-11-30）。until は前の版との形をそろえるため残す（いつも null）
  const until = null;
  const ok = why.length === 0;
  // 並びの点の材料（時間で変わる点は rank のときに now で計算する）
  const lostDate = nk((S && S.LostOpp_lostdate__c) || (x.seg && x.seg.lost && x.seg.lost.date) || "").slice(0, 10);
  const p = {};
  if (/^\d{4}-\d{2}-\d{2}$/.test(lostDate)) p.lost = lostDate;
  if (lostReason && has(LGOOD, lostReason)) p.lostGood = true;
  if (S && nk(S.last_action_status__c)) p.sfStatus = nk(S.last_action_status__c).slice(0, 40);
  if (S && S.Pardot_score_contact__c != null && Number.isFinite(+S.Pardot_score_contact__c)) p.ma = +S.Pardot_score_contact__c;
  if (S && /^\d{4}-\d{2}-\d{2}/.test(String(S.pi__last_activity__c || ""))) p.maAt = String(S.pi__last_activity__c).slice(0, 10);
  const h = S ? hiresLow(S.Number_of_hires__c) : null; if (h != null) p.hires = h;
  if (es.known && has(GOOD, es.v)) p.srcGood = true;
  return { v: MQL_V, ok, why, until, src: es.v || null, p, at: now.toISOString() };
}

// ---- まだ MOCHICALL に入っていない BALES の行の判定（手持ち300件・今日の100件を選ぶとき）（2026-11-27） ----
//   MOCHICALL に入った会社は夜に SF の項目（オプトアウト・退職など）まで読んで印を付けるが、入る前の行にはそれが無い。
//   そこで BALES の行に付いている SF の値（アプローチ禁止の種類）と、電話・リード元・商談中の会社だけで見る。
//   分からないもの（SF の項目が無い）は外さない＝あとで MOCHICALL に入ってから、いつもの判定で外れる。
//   d：BALES の行の data（電話・リード元・会社名の列だけでよい）。lead：行の sf.lead（日本語の見出しで持っている）
export function mqlOfBales({ d, lead, busyAcct } = {}, now = new Date()) {
  const D = d || {}, L = lead || {};
  const reason = nk(L["失注商談失注理由大"]);
  const m = mqlOf({ src: "bales", seg: { source: nk(D["leadSources.0.name"]) || "Bales（ソースなし）", lost: reason ? { reason } : null }, data: D, busyAcct }, now);
  const pre = [];
  const ban = nk(L["アプローチ禁止の種類"]); if (ban && !NOT_BAN.test(ban)) pre.push("ban");
  return pre.length ? { ...m, ok: false, why: [...pre, ...m.why], until: null } : m;
}

// ---- 優先条件（並びの点）。tier 2（約束・時刻が来た掛け直し以外）の中だけに効く ----
// m：mqlOf の結果。l：かける候補の行（last_outcome・hearing）
//   点（案どおり）：失注から6か月以内 +40／12か月以内 +30、失注理由が時期・予算・温度感 +20、前回の結果が営業フォロー +20、
//   MA スコア50以上か MA の最終の反応が今年 +15、採用人数6名以上 +10／1〜2名 −10、リード元がアウトバウンドなど +10、前回の結果が受付ブロック −10
export function mqlPoints(m, l = {}, now = new Date()) {
  const p = (m && m.p) || {}; let score = 0; const reasons = [];
  if (p.lost) {
    const days = (now.getTime() - Date.parse(`${p.lost}T00:00:00+09:00`)) / DAY;
    if (days >= 0 && days <= 183) { score += 40; reasons.push("失注から半年以内"); }
    else if (days >= 0 && days <= 366) { score += 30; reasons.push("失注から1年以内"); }
  }
  if (p.lostGood) { score += 20; reasons.push("失注理由が時期・予算・温度感"); }
  // 前回の結果：MOCHICALL でかけていればそれが新しい。まだなら SF の「前回の結果」
  const mine = l.last_outcome || "";
  const follow = mine ? mine === "follow" : /営業フォロー/.test(p.sfStatus || "");
  const block = mine ? mine === "blocked" : /受付ブロック/.test(p.sfStatus || "");
  if (follow) { score += 20; reasons.push("前回の結果が営業フォロー"); }
  if (block) score -= 10;
  const year = String(new Date(now.getTime() + JST).getUTCFullYear());
  if ((p.ma || 0) >= 50 || (p.maAt && p.maAt.slice(0, 4) === year)) { score += 15; reasons.push("MA で反応あり"); }
  // 採用人数：架電で聞いた採用目標人数（新しい）→ SF の採用人数
  const heard = l.hearing && l.hearing.target != null && Number.isFinite(+l.hearing.target) ? +l.hearing.target : null;
  const hires = heard != null ? heard : p.hires;
  if (hires != null && hires >= 6) { score += 10; reasons.push("採用人数6名以上"); } else if (hires != null && hires >= 1 && hires <= 2) score -= 10;
  if (p.srcGood) { score += 10; reasons.push("アポにつながりやすいリード元"); }
  return { score, reasons };
}

// ---- SF に無いリードの SF 立ち上げ（試しの計画） ----
// 計画の判定（画面・CSV に出す名前）
export const LAUNCH_ACTION = {
  link: "結びつける（SF の Mochica リードに当たった）",
  acct: "取引先だけに当たった（作らない・要判断）",
  review: "要確認（電話だけ一致・会社名が違う）",
  create: "SF にリードを作る",
  skip_ban: "作らない（アプローチ禁止）",
  skip_nocompany: "作れない（会社名が無い）",
  //   2026-12-05：テスト・練習・確認用のリードと、CSV の見出しの行（会社名が「会社名」）は SF に作らない（launchJunkRow）
  skip_test: "作らない（テスト・練習・見出しの行）",
  //   need_source は 2026-12-02 から出ない（リード元が決まらないものは「アウトバウンド」で作る＝オーナー決定）。前の試しの結果を読むために名前だけ残す
  need_source: "作らない（リード元が決まっていない）",
  bad_source: "作らない（リストに付けたリード元が SF の選択肢に無い など）",
  // 架電画面の「SF にリードを作る」（2026-11-24）と同じ決まりにそろえた（2026-11-27）：業種は SF で必須・コンバート済みとアプローチ禁止のリードには結びつけない
  //   2026-12-05 から、SF の業種が選択肢に無い値も書けるときは「業種が空」のリードだけがここに入る（言葉があれば、寄せるか、そのまま書く）
  need_industry: "作らない（業種が空・決まらない。SF で必須）",
  skip_conv: "結びつけない（SF の同じ会社のリードはコンバート済み・要判断）",
};
// SF の側の索引：鍵（禁止名簿と同じ「tel:末尾10けた」「co:／cl:会社名」）→ その鍵を持つ SF のレコード
//   recs：[{ type:"lead"|"acct", id, company, phones:[], conv, convAcct, mod }]。keyFn(phone, company) は禁止名簿の鍵を返す関数
function indexAdd(by, convByAcct, r, keyFn) {
  const ks = new Set();
  for (const ph of r.phones && r.phones.length ? r.phones : [""]) for (const k of keyFn(ph, r.company)) ks.add(k);
  for (const k of ks) { if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  if (r.type === "lead" && r.conv && r.convAcct) {
    const a = String(r.convAcct).slice(0, 15); const o = convByAcct.get(a);
    if (!o || String(r.mod || "") > String(o.mod || "")) convByAcct.set(a, r);
  }
}
export function buildIndex(recs, keyFn) {
  const by = new Map(); const convByAcct = new Map();
  for (const r of recs) indexAdd(by, convByAcct, r, keyFn);
  return { by, convByAcct, n: recs.length };
}
//   同じ中身を、何千件ごとに手を離しながら作る（数十万件だとサーバーが数秒止まり、ほかの人の画面が待たされるため・2026-12-01）
export async function buildIndexAsync(recs, keyFn, pause = null, every = 5000) {
  const by = new Map(); const convByAcct = new Map();
  for (let i = 0; i < recs.length; i++) { if (pause && i % every === 0) await pause(); indexAdd(by, convByAcct, recs[i], keyFn); }
  return { by, convByAcct, n: recs.length };
}
// 同じ会社のリードが SF にいくつかあるときに、どれに結びつけるか：コンバートしていない → 新しく直されたもの
const better = (a, b) => (!!a.conv - !!b.conv) || String(b.mod || "").localeCompare(String(a.mod || ""));
// 1件の判定。t：{ company, phones:[], banned }。返すのは { action, why, hit }
export function matchLead(t, index, keyFn) {
  if (t.banned) return { action: "skip_ban", why: "アプローチ禁止の名簿に当たる" };
  if (nk(t.company).length < 2) return { action: "skip_nocompany", why: "会社名が無い（SF のリードは会社名が要る）" };
  const tel = new Set(), co = new Set();
  for (const ph of t.phones && t.phones.length ? t.phones : [""]) for (const k of keyFn(ph, t.company)) (k.startsWith("tel:") ? tel : k.startsWith("co:") || k.startsWith("cl:") ? co : null)?.add(k);
  const hits = new Map();   // SF の Id → { r, tel, co }
  const look = (keys, kind) => { for (const k of keys) for (const r of index.by.get(k) || []) { const h = hits.get(r.id) || { r, tel: false, co: false }; h[kind] = true; hits.set(r.id, h); } };
  look(tel, "tel"); look(co, "co");
  const leads = [...hits.values()].filter((h) => h.r.type === "lead"), accts = [...hits.values()].filter((h) => h.r.type === "acct");
  const pick = (hs) => hs.map((h) => h.r).sort(better)[0];
  const both = leads.filter((h) => h.tel && h.co);
  if (both.length) return { action: "link", why: "電話と会社名が同じ SF のリード", hit: pick(both) };
  const byCo = leads.filter((h) => h.co);
  if (byCo.length) return { action: "link", why: byCo.length > 1 ? `会社名が同じ SF のリード（${byCo.length}件のうち、コンバート前で新しいもの）` : "会社名が同じ SF のリード（電話は違う・SF に無い）", hit: pick(byCo) };
  // 取引先に当たったら、その取引先にコンバートしたリードがあればそれに結びつける（活動は今までどおりコンバート先に付け替えて書ける）
  const acCo = accts.filter((h) => h.co);
  for (const h of acCo) { const c = index.convByAcct.get(String(h.r.id).slice(0, 15)); if (c) return { action: "link", why: "取引先にコンバートしたリード", hit: c }; }
  if (acCo.length) return { action: "acct", why: "会社名が同じ取引先がある（リードは無い）", hit: pick(acCo) };
  const tl = leads.filter((h) => h.tel), ta = accts.filter((h) => h.tel);
  if (tl.length || ta.length) return { action: "review", why: `電話番号だけが同じ（SF では「${(pick(tl.length ? tl : ta) || {}).company || ""}」）`, hit: pick(tl.length ? tl : ta) };
  return { action: "create", why: "SF に同じ会社が見つからない" };
}
// ---- テスト・練習・確認用のリードと、CSV の見出しの行は SF に作らない（2026-12-05） ----
//   なぜ：本番の試し（12/5 21:03）で、作る 5,842件の見本に、会社名が「会社名」（CSV の見出しの行がそのまま入ったもの）や
//   「ロープレ…練習」「【確認用】ロープレ…」（架電の練習・確認のために作ったリード）が混ざっていた。SF に作ったリードは取り消せないので、作る前に外す。
//   決まりは控えめに（外しすぎて本物の会社を作りそこねないように）：
//     ・会社名が見出しの言葉そのもの（会社名・企業名・社名・会社 など。全角半角・空白の違いはそろえる）
//     ・会社名に「ロープレ」「確認用」「ダミー」「練習」を含む（「ゴルフ練習場」のような施設の名前は外さない）
//   「テスト」は実在の会社名にも入る（テスト技研・○○テストセンター）ので、それだけでは外さない
//   返すのは理由の文（外さないときは ""）。DB も通信も使わない
const HEADER_COMPANY = /^(会社名|企業名|社名|会社|法人名|貴社名|会社名称|企業名称|会社・団体名|company|companyname|company_name)$/;
const HEADER_PHONE = /^(電話|電話番号|代表電話|代表電話番号|tel|phone|telephone)$/;
const JUNK_WORDS = [[/ロープレ/, "ロープレ"], [/確認用/, "確認用"], [/ダミー/, "ダミー"], [/練習(?![場所室])/, "練習"]];
export function launchJunkRow(company, phone = "") {
  const c = nk(company).replace(/\s+/g, "").toLowerCase();
  if (!c) return "";
  if (HEADER_COMPANY.test(c)) return `会社名が「${nk(company)}」（取り込んだ表の見出しの行）`;
  if (HEADER_PHONE.test(nk(phone).replace(/\s+/g, "").toLowerCase())) return `電話の欄が「${nk(phone)}」（取り込んだ表の見出しの行）`;
  for (const [re, w] of JUNK_WORDS) if (re.test(c)) return `会社名に「${w}」がある（テスト・練習・確認用のリード）`;
  return "";
}
// 試しのまとめ：外した行の件数と見本（会社名・理由・件数・リスト。多い順に top 種類）
export function junkSummary(rows, top = 20) {
  const g = new Map(); let n = 0;
  for (const r of rows || []) { n++; const k = `${r.company}|${r.why}`; const e = g.get(k) || { company: r.company || "", why: r.why || "", list: r.list || "", n: 0 }; e.n++; g.set(k, e); }
  const a = [...g.values()].sort((x, y) => y.n - x.n || x.company.localeCompare(y.company, "ja"));
  return { n, kinds: a.length, samples: a.slice(0, top), top };
}

// ---- SF に作るリードの中身（まとめての立ち上げと、架電画面の「SF にリードを作る」で同じものを使う。作り方を2通りにしない）（2026-11-27） ----
//   姓は架電画面の作り方に合わせて、担当者名をそのまま姓に入れる（分けない）。名前が無い・「不明」などは「ご担当者」
const JUNK_PERSON = /^(不明|なし|無し|-+|ー+|(採用|人事|総務)?(ご)?担当(者)?|代表(者)?)$/;
export function personName(v) {
  const s = nk(v).replace(/(様|さま|さん|殿)$/u, "").trim();
  if (!s || JUNK_PERSON.test(s) || s.length > 80) return { LastName: "ご担当者" };
  return { LastName: s.slice(0, 80) };
}
// t：{ company, phone, person, title, email, web, industry, pref, address, source, list, src }。list・src はまとめての立ち上げのときだけ（説明に残す）
export function leadFields(t, recordTypeId) {
  const f = { RecordTypeId: recordTypeId, Company: String(t.company ?? "").trim().slice(0, 255), ...personName(t.person) };
  if (t.industry) f.Industry = String(t.industry).slice(0, 80);
  const ph = String(t.phone || "").trim(); if (ph) f.Phone = ph.slice(0, 40);
  if (t.title) f.Title = nk(t.title).slice(0, 128);
  if (t.email) f.Email = String(t.email).trim().slice(0, 80);
  if (t.web) f.Website = String(t.web).trim().slice(0, 255);
  if (t.source) f.LeadSource = t.source;
  // 住所は「住所（番地）」の欄にまとめて入れる。都道府県の欄（State）は、SF で国・都道府県の選択リストを使っていると国が無いと断られるので入れない
  const addr = nk(t.address); if (addr) f.Street = (t.pref && !addr.startsWith(t.pref) ? t.pref + addr : addr).slice(0, 255);
  //   説明（Description）に「MOCHICALL から立ち上げ（リスト・取り込み元）」を入れていたが、本番の代理アカウントから Lead の Description が見えず
  //   300件すべてが INVALID_FIELD で失敗した（2026-12-06）。代わりに書ける項目は決まっていないので書かない（リスト・取り込み元は MOCHICALL のリードに残っている）
  return f;
}

// ---- CSV（試しの見本）----
//   リード元・業種をどう決めたか（決め方と元の言葉）も出す（2026-12-02。オーナーが中身を確かめてから実行するため）
const cell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const PLAN_COLS = [["id", "MOCHICALL のリード"], ["list", "リスト"], ["src", "取り込み元"], ["done", "終わったリード"], ["company", "会社名"], ["phone", "電話"],
  ["action", "判定"], ["why", "理由"], ["hitId", "結びつける SF の ID"], ["hitType", "SF の種類"], ["hitCompany", "SF の会社名"],
  ["f.Company", "作る：会社名"], ["f.LastName", "作る：姓"], ["f.Industry", "作る：業種"], ["f.Phone", "作る：電話"], ["f.Email", "作る：メール"], ["f.Website", "作る：Web"],
  ["f.LeadSource", "作る：リード元"], ["f.Street", "作る：住所"], ["f.Title", "作る：役職"],
  ["srcBy", "リード元の決め方"], ["srcRaw", "元のリード元の言葉"], ["indBy", "業種の決め方"], ["word", "元の業種の言葉"]];
export function planCsv(rows) {
  const get = (r, k) => (k.startsWith("f.") ? (r.fields || {})[k.slice(2)] : k === "action" ? LAUNCH_ACTION[r.action] || r.action : k === "done" ? (r.done ? "はい" : "") : k === "srcBy" ? SRC_BY[r.srcBy] || r.srcBy : r[k]);
  return "﻿" + [PLAN_COLS.map((c) => c[1]), ...rows.map((r) => PLAN_COLS.map(([k]) => get(r, k)))].map((a) => a.map(cell).join(",")).join("\r\n");
}
