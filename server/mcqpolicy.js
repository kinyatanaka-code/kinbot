// MOCHICALL：リードの「精度」と「鮮度」を決める純関数（2026-12-01 福井さん「ASUMO の自動精査・精度担保・項目別の鮮度を MOCHICALL へ」）。
//   **DB に触らない。外にもつながらない。AI も使わない。** 同じ入力なら同じ答えを返す（試験で確かめられるように）。
//
// 出どころ（ASUMO のどこを持ってきたか）：
//   ・電話番号の種類・ダミー番号・市外局番と所在地の食い違い … lib/fetchx/phone-kind.ts（表は server/mcareacode.js）
//   ・項目ごとの鮮度（半減期・失効・「未確認」と「切れた」を混ぜない） … lib/freshness/policy.ts
//   ・「まだ生きている」と言える出来事の読み替え … lib/freshness/evidence.ts（架電結果の語は MOCHICALL と Bales の言葉に合わせた）
//   ・欠けている項目の減点 … lib/jobs/audit.ts の scoreCompleteness
//
// 大事な決め（ASUMO で失敗して直したもの。外すと元に戻る）：
//   ・鮮度は項目ごとに持つ（電話は長くもつが、担当者名・採用ニーズは早く古くなる）
//   ・「いつ聞いたか」で測る。機械が読み直しただけでは新しくしない
//   ・完全さの点数と鮮度の点数は掛け合わせない（低い理由が「空だから」か「古いから」か分からなくなる）
//   ・半減期の数字は ASUMO の実測をもとにした仮置き。MOCHICALL で実測が溜まったら見直す

import { isNonGeographic, prefecturesForNumber } from "./mcareacode.js";

// ============================ 電話番号 ============================
const KIND_LABEL = { landline: "固定電話", ip: "IP電話", tollfree: "フリーダイヤル", navi: "ナビダイヤル", mobile: "携帯", unknown: "不明" };
export const phoneKindLabel = (k) => KIND_LABEL[k] || KIND_LABEL.unknown;

// 数字だけを取り出す（全角は半角に、+81 は 0 に戻す）
export function phoneDigits(raw) {
  const s = String(raw ?? "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  let d = s.replace(/[^\d+]/g, "").replace(/^\+81/, "0").replace(/[^\d]/g, "");
  if ((d.length === 11 || d.length === 12) && d.startsWith("81")) d = "0" + d.slice(2);
  return d;
}
// かけられる形か（0 で始まる10〜11桁）
export const isValidJpPhone = (raw) => /^0\d{9,10}$/.test(phoneDigits(raw));

// 番号の種類。フリーダイヤル・ナビダイヤルは注文・お客様窓口で受付に届かず、携帯は担当者個人の番号のことが多い
export function phoneKind(raw) {
  const d = phoneDigits(raw);
  if (!d) return "unknown";
  //   0120 は10桁・0800 は11桁（まとめて書くと 0800 が携帯の 080 に当たる）
  if (/^0120\d{6}$/.test(d) || /^0800\d{7}$/.test(d)) return "tollfree";
  if (/^0570\d{6}$/.test(d)) return "navi";
  if (/^(070|080|090)\d{8}$/.test(d)) return "mobile";
  if (/^050\d{8}$/.test(d)) return "ip";
  if (d.length === 10 && d[0] === "0" && d[1] !== "0" && !isNonGeographic(d)) return "landline";
  return "unknown";
}
export const isReachableKind = (k) => k === "landline" || k === "ip";

// 実在しない「例」の番号（03-1234-5678 などの入力例・テンプレ）。ASUMO では実際に架電リストへ入っていた
const PLACEHOLDER_DIGITS = new Set(["0312345678", "0312341234", "0300000000", "0311111111", "0612345678", "0699999999",
  "0120000000", "0120123456", "0120999999", "09012345678", "08012345678", "07012345678", "0000000000", "1234567890"]);
export function isPlaceholderPhone(raw) {
  const d = phoneDigits(raw);
  if (!d || d.length < 9) return false;
  if (PLACEHOLDER_DIGITS.has(d)) return true;
  const body = d.slice(d.length >= 11 ? 3 : 2);   // 局番より後ろのだいたいの位置から見る
  if (/^(?:0123456789|123456789|12345678|1234567|2345678|3456789|87654321|9876543)/.test(body)) return true;
  if (/^(\d)\1{5,}$/.test(body)) return true;
  if (new Set(d).size <= 2) return true;
  return false;
}

const PREFECTURES = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
  "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"];
// 「東京」「東京都中央区…」のような揃っていない書き方から、都道府県の正式名を1つ取り出す（揃えないと正しい番号まで「県違い」に見える）
export function prefectureOf(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  for (const p of PREFECTURES) if (s.includes(p)) return p;
  for (const p of PREFECTURES) { const stem = p === "北海道" ? p : p.slice(0, -1); if (stem.length >= 2 && s.startsWith(stem)) return p; }
  return "";
}
// 市外局番の地域と所在地が合うか。合わない＝支社・関連会社・同名の別の会社の番号かもしれない。
//   **捨てる理由には使わない**（本社の移転・登記と拠点の違いはふつうにある）。印を付けて人が見られるようにするだけ
export function areaMatch(phone, pref) {
  const p = prefectureOf(pref);
  if (!p) return "unknown";
  const list = prefecturesForNumber(phone ?? "");
  if (!list.length) return "unknown";
  return list.includes(p) ? "match" : "mismatch";
}

// ============================ 完全さ（ASUMO の scoreCompleteness） ============================
//   100点から、欠けている・おかしい項目を引く。点の重さは ASUMO と同じ（電話・会社名が重い）。
//   hold＝「要確認」。かけられる番号が1つも無い・会社名が無いリードだけ。かける順から外すが、データが直れば次の見直しで自動で戻る
export const QFLAG_LABEL = {
  phone_missing: "電話番号が無い", phone_invalid: "電話番号の形がおかしい", phone_placeholder: "電話番号が入力例（ダミー）",
  phone_tollfree: "代表がフリーダイヤル", phone_navi: "代表がナビダイヤル", phone_mobile: "代表が携帯", phone_unknown: "代表の番号の種類が分からない",
  phone_area_mismatch: "市外局番と所在地の県が違う", phone_dead: "代表が「現在使われておりません」",
  name_missing: "会社名が無い", pref_missing: "都道府県が分からない", gyoshu_missing: "業種が分からない", web_missing: "Web サイトが分からない",
  person_missing: "担当者名が分からない", gyokai_mismatch: "元のデータの業界と Web の業界が違う",
};
export function scoreLead({ company, phones = [], mainPhone = "", pref = "", gyoshu = "", web = "", person = "", mainDead = false } = {}) {
  const flags = []; let score = 100;
  const valid = phones.filter((p) => isValidJpPhone(p));
  const real = valid.filter((p) => !isPlaceholderPhone(p));
  if (!phones.some((p) => phoneDigits(p))) { flags.push("phone_missing"); score -= 30; }
  else if (!valid.length) { flags.push("phone_invalid"); score -= 30; }
  else if (!real.length) { flags.push("phone_placeholder"); score -= 30; }
  //   代表（いちばん最初にかける番号）の種類と県。かけられる番号がほかにあるかもしれないので、外さずに印だけ
  const main = isValidJpPhone(mainPhone) && !isPlaceholderPhone(mainPhone) ? mainPhone : real[0] || "";
  if (main) {
    const k = phoneKind(main);
    if (!isReachableKind(k)) flags.push(`phone_${k}`);
    if (areaMatch(main, pref) === "mismatch") { flags.push("phone_area_mismatch"); score -= 5; }
  }
  if (mainDead) { flags.push("phone_dead"); score -= 10; }
  if (!String(company || "").trim()) { flags.push("name_missing"); score -= 40; }
  if (!String(pref || "").trim()) { flags.push("pref_missing"); score -= 6; }
  if (!String(gyoshu || "").trim()) { flags.push("gyoshu_missing"); score -= 8; }
  if (!String(web || "").trim()) { flags.push("web_missing"); score -= 4; }
  if (!String(person || "").trim()) { flags.push("person_missing"); score -= 6; }
  const hold = !real.length || !String(company || "").trim();
  const holdWhy = !String(company || "").trim() ? "会社名が無い" : flags.includes("phone_missing") ? "電話番号が無い" : flags.includes("phone_invalid") ? "電話番号の形がおかしい" : flags.includes("phone_placeholder") ? "電話番号が入力例（ダミー）" : "";
  return { score: Math.max(0, score), flags, hold, holdWhy: hold ? holdWhy : "" };
}

// ============================ 鮮度（ASUMO の policy.ts） ============================
//   MOCHICALL に「いつ確かめたか」の材料がある項目だけを持つ（メールの開封・バウンスはまだ記録が無いので入れない）
export const FRESHNESS_FIELDS = {
  companyPhone: { label: "会社電話", halfLifeDays: 540, expireDays: 0, weight: 3, verifiedBy: "架電で相手が出た（「現在使われておりません」は即切れ）" },
  contactName: { label: "担当者名", halfLifeDays: 270, expireDays: 540, weight: 3, verifiedBy: "担当者と話せた（記録のメモに退職・異動・担当変更があれば即切れ）" },
  recruitNeed: { label: "採用ニーズ", halfLifeDays: 90, expireDays: 270, weight: 3, verifiedBy: "ヒアリングで聞けた" },
  url: { label: "公式サイト", halfLifeDays: 365, expireDays: 0, weight: 1, verifiedBy: "インテントの巡回で採用ページが読めた" },
  research: { label: "事前調査", halfLifeDays: 180, expireDays: 0, weight: 1, verifiedBy: "企業調査を作った" },
};
export const FRESHNESS_KEYS = Object.keys(FRESHNESS_FIELDS);
// 「未確認（いつ確かめたか記録が無い）」と「切れた（確かめたが古い）」は混ぜない。混ぜると、まだだれも確かめていない会社が古い会社と同じ顔になる
export const STATE_LABEL = { fresh: "新しい", aging: "そろそろ", stale: "古い", expired: "切れた", unknown: "未確認" };
const FRESH_AT = 70, AGING_AT = 40, DAY = 86400e3;

export function relativeAge(days) {
  if (days === null || days === undefined) return "未確認";
  if (days <= 0) return "今日";
  if (days === 1) return "昨日";
  if (days < 31) return `${days}日前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}か月前`;
  const years = Math.floor(months / 12), rest = months % 12;
  return rest ? `${years}年${rest}か月前` : `${years}年前`;
}
const tOf = (v) => { if (!v) return null; const t = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? t : null; };

// 1項目の鮮度。残り = 100 × 0.5^(経った日数 / 半減期)。失効日数を超えたら 0。dead（不通・退職など）は日数を待たずに 0
export function freshnessOf(key, { observedAt = null, dead = false, by = "", now = new Date() } = {}) {
  const def = FRESHNESS_FIELDS[key];
  const at = tOf(observedAt);
  const ageDays = at === null ? null : Math.max(0, Math.floor((tOf(now) - at) / DAY));
  const base = { key, label: def.label, ageDays, ageLabel: relativeAge(ageDays), at: at === null ? null : new Date(at).toISOString(), by };
  if (dead) return { ...base, state: "expired", score: 0, reason: `${def.label}は使えないと分かっている（${by || "記録あり"}）` };
  if (at === null) return { ...base, state: "unknown", score: null, reason: `${def.label}をいつ確かめたかの記録が無い` };
  if (def.expireDays > 0 && ageDays > def.expireDays) return { ...base, state: "expired", score: 0, reason: `${def.label}を確かめたのが${base.ageLabel}（${def.expireDays}日を超えた）` };
  const score = Math.round(def.halfLifeDays > 0 ? 100 * Math.pow(0.5, ageDays / def.halfLifeDays) : 100);
  return { ...base, state: score >= FRESH_AT ? "fresh" : score >= AGING_AT ? "aging" : "stale", score, reason: `${def.label}を確かめたのが${base.ageLabel}` };
}

const FLAG_OF = { companyPhone: "phone_stale", contactName: "contact_stale", recruitNeed: "needs_stale", url: "url_stale", research: "research_stale" };
export const FFLAG_LABEL = { phone_stale: "電話の確認が古い・不通", contact_stale: "担当者名が古い・変わった", needs_stale: "採用ニーズが古い",
  url_stale: "サイトの確認が古い", research_stale: "事前調査が古い", observed_at_missing: "確かめた日が分からない項目がある" };
// 1社ぶんをまとめる。score は「分かっている項目だけ」の重み付き平均で、必ず known/total と一緒に出す（全部未確認の会社が満点に見えないように）
export function summarize(results) {
  const flags = []; let w = 0, ws = 0, known = 0, missing = 0;
  for (const r of results) {
    const def = FRESHNESS_FIELDS[r.key];
    if (r.state === "unknown") { missing++; continue; }
    known++; w += (r.score ?? 0) * def.weight; ws += def.weight;
    if ((r.state === "stale" || r.state === "expired") && FLAG_OF[r.key] && !flags.includes(FLAG_OF[r.key])) flags.push(FLAG_OF[r.key]);
  }
  if (missing) flags.push("observed_at_missing");
  return { score: ws ? Math.round(w / ws) : null, known, total: known + missing, flags };
}

// ============================ 「まだ生きている」の読み替え（ASUMO の evidence.ts） ============================
//   担当者が変わったと分かる言い回し。ASUMO の現場の記録から作った語（「移動」は異動の意味で実際に使われていたので、形を絞って拾う）
const CONTACT_CHANGED = [
  { re: /退職/, label: "退職" }, { re: /異動/, label: "異動" }, { re: /部署移動/, label: "部署移動" }, { re: /移動になっ/, label: "異動" },
  { re: /移動→/, label: "異動" }, { re: /[さ様][んま]?移動/, label: "異動" }, { re: /担当(者)?が?変わ/, label: "担当者変更" },
  { re: /担当者変更/, label: "担当者変更" }, { re: /後任/, label: "後任あり" }, { re: /前任/, label: "前任者の記録" },
];
// 「退職や異動ではないが」を退職と読まないよう、否定のある節は捨てる
const NEGATION = /(ではない|ではありません|じゃない|ではなく)/;
export function contactChangedInMemo(memo) {
  const text = String(memo ?? "");
  if (!text.trim()) return null;
  for (const clause of text.split(/[\n。/]/).map((s) => s.trim()).filter(Boolean)) {
    if (NEGATION.test(clause)) continue;
    for (const p of CONTACT_CHANGED) if (p.re.test(clause)) return p.label;
  }
  return null;
}

// 架電の記録1件が、電話・担当者について何を言っているか。
//   MOCHICALL の記録は reach（none/gate/person）と outcome の key、Bales から移した最後の結果は SF・Bales の言葉（「担当者接触：お断り」など）で来る。
//   「コールのみ」「話し中」「留守電」「営業時間外」は相手が出ていないので、番号が生きている証拠にしない（死んだ番号でもコール音は鳴る）
const DEAD_TEXT = /現在使われて(い)?(ない|おりません)/;
const ALIVE_TEXT = /^(担当者不在|受付ブロック|担当者接触|問い合わせ|資料送付|掛け直しを指定された|アプローチ禁止|窓口一本化)/;
function readCall(c) {
  const out = String(c.outcome || ""), res = String(c.result || "");
  const dead = out === "invalid" || DEAD_TEXT.test(res);
  const alive = !dead && (c.reach === "gate" || c.reach === "person" || ALIVE_TEXT.test(res));
  const person = c.reach === "person" || /^担当者接触/.test(res);
  return { dead, alive, person };
}

// 1社の記録から、項目ごとに「最後に生きていると確かめた日」と「死んだと分かっているか」を組み立てる。
//   calls: [{ at, reach, outcome, result, memo, phone }]（phone はその記録でかけた番号。代表と違う番号の不通は代表の死にしない）
//   hearingAt: ヒアリングで採用の話を聞けた最後の日時 / siteAt: 採用ページが読めた最後の日時 / researchAt: 企業調査を作った日時
export function verifyFromActivity({ calls = [], mainPhone = "", hearingAt = null, siteAt = null, researchAt = null } = {}) {
  const main = phoneDigits(mainPhone);
  const sorted = [...calls].filter((c) => tOf(c.at) !== null).sort((a, b) => tOf(a.at) - tOf(b.at));
  let phone = { at: null, dead: false, by: "" }, contact = { at: null, dead: false, by: "" };
  for (const c of sorted) {
    const r = readCall(c);
    const samePhone = !c.phone || !main || phoneDigits(c.phone) === main;
    if (samePhone && r.dead) phone = { at: c.at, dead: true, by: "架電で「現在使われておりません」" };
    else if (samePhone && r.alive) phone = { at: c.at, dead: false, by: "架電で相手が出た" };
    //   担当者が変わったと言われた時点で、いまの名前は使えない（名前そのものは消さない。「前は〇〇様でした」は受付で使える）
    const changed = contactChangedInMemo(c.memo);
    if (changed) contact = { at: c.at, dead: true, by: `架電メモに「${changed}」` };
    else if (r.person) contact = { at: c.at, dead: false, by: "担当者と話せた" };
  }
  return {
    companyPhone: phone, contactName: contact,
    recruitNeed: { at: hearingAt || null, dead: false, by: hearingAt ? "ヒアリングで聞けた" : "" },
    url: { at: siteAt || null, dead: false, by: siteAt ? "採用ページが読めた" : "" },
    research: { at: researchAt || null, dead: false, by: researchAt ? "企業調査を作った" : "" },
  };
}

// 1社の鮮度をまとめて出す（画面とジョブで同じものを使う）
export function freshnessOfLead(input, now = new Date()) {
  const v = verifyFromActivity(input);
  const results = FRESHNESS_KEYS.map((k) => freshnessOf(k, { observedAt: v[k].at, dead: v[k].dead, by: v[k].by, now }));
  return { ...summarize(results), results };
}
