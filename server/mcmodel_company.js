// 会社名の入口。なぜ：会社名を比べる形が 4 系統（companyKey・ckeyOf・normCompanyKey・インライン）あり、全角半角や法人格で結果がずれていたため。
// key は今の companyKey と完全に同じ（保存済みの重複の鍵 mc_lead_keys と同じ形を保つため。変えると既存の鍵とずれて同じ会社が入ってしまう）。
// kincall・kinbot と共通の db.js の normCompanyKey は使わない・変えない。DB・通信なし。
const LEGAL = /株式会社|有限会社|合同会社|合資会社|合名会社|\(株\)|\(有\)|\(同\)|㈱|㈲/g;
const SYMBOLS = /[\s・,.、。'"「」()（）\-ー‐]/g;

export class CompanyName {
  constructor(raw, key) { this.raw = raw; this.key = key; Object.freeze(this); }
  static of(v) {
    const raw = String(v ?? "");
    const key = raw.normalize("NFKC").toLowerCase().replace(LEGAL, "").replace(SYMBOLS, "");
    return new CompanyName(raw, key);
  }
  /** 重複の判定に使えるか（2 文字未満は鍵にしない＝別の会社を止めないため） */
  get isUsable() { return this.key.length >= 2; }
  same(o) { const b = o instanceof CompanyName ? o : CompanyName.of(o); return this.isUsable && this.key === b.key; }
  toString() { return this.raw; }
}
export const companyKeyOf = (v) => CompanyName.of(v).key;

// ---- 会社を見分けるのに使わない名前（2026-12-14 福井さん「データの作り直し」段階2の直し）----
// 仮置きの名前：Bales は会社名が分からない行に「[[Unknown]]」を入れる。鍵（companyKeyOf）では2文字以上の名前に見えるので、
//   そのままだと会社名の分からない行が全部1社にまとまり、電話でほかの会社も巻き込んでいた（段階2の本番で、上限で止めた相手がみな [[Unknown]]）。
//   括弧・記号を外して、下の言葉だけになるものは「名前が無い」とみなす。生の名前でも鍵（companyKeyOf の形）でも同じ答えになる
const PLACEHOLDER = new Set(["unknown", "不明", "なし", "無し", "未設定", "未入力", "未記入", "該当なし", "null", "undefined", "会社名不明", "企業名不明"]);
export function isPlaceholderName(v) {
  const s = String(v ?? "").normalize("NFKC").toLowerCase().replace(/[\s\[\]【】()（）「」<>{}*_\-ー‐・.。、,'"/?!]/g, "");
  return !s || PLACEHOLDER.has(s);
}
// 自社（ネオキャリア）の名前：リードの会社名に自社の部署（インサイドセールス部・保育ひろば事業部など）が入っている行がある。
//   その行の電話・ドメインは自社のものなので、お客さまの会社どうしを結ぶ鍵にしてはいけない（段階2の本番で、自社の電話で川崎重工業と
//   自社の部署が「親会社・子会社」「支店」になっていた）。足すときはここだけに書く
const OWN_NAME = /(ネオキャリア|ネオ・キャリア|neocareer|neo-career|neo career)/;
export const OWN_DOMAINS = ["neo-career.co.jp"];
export const isOwnCompanyName = (v) => OWN_NAME.test(String(v ?? "").normalize("NFKC").toLowerCase());

// ---- 会社どうしの関係（2026-12-14 福井さん「データの作り直し」段階2・オーナー決定）----
// なぜ：電話・会社 URL のドメインが同じでも、支店・グループ会社・子会社（日本赤十字社と各県支部、パナソニックとグループ会社、
//   積水ハウスとリフォームなど）は1社にまとめない。名前の形から「同じ会社の書き方の違い」か「支店」「親子」「グループ」かを見分け、
//   まとめずに関係として残すため。名前だけで決める（AI・通信は使わない）。決めかねるときは kind を "" で返す（呼ぶ側が今までどおりに扱う）。
//   key（companyKeyOf）は変えない（保存済みの鍵とずれるため）。ここは比べるときだけの「芯」。

// 法人の種類（芯からは外す）。長いものを先に並べる（「医療法人社団」を「医療法人」より先に外す）
const LEGAL_ALL = /(有限責任監査法人|特定非営利活動法人|地方独立行政法人|社会保険労務士法人|一般社団法人|公益社団法人|一般財団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人財団|社会医療法人|国立大学法人|公立大学法人|独立行政法人|有限責任事業組合|司法書士法人|行政書士法人|税理士法人|弁護士法人|監査法人|医療法人|学校法人|宗教法人|社団法人|財団法人|npo法人|株式会社|有限会社|合同会社|合資会社|合名会社)/g;
// 支店・事業所を表す言葉。名前の付け足しに入っていたら「同じ会社の支店・事業所」とみなす。
//   「センター」「店」「研究所」は子会社の社名にもよく入る（〇〇物流センター株式会社・〇〇商店）ので入れない
const BRANCH = /(支店|支社|支部|営業所|出張所|事業所|事務所|事務局|本部|事業部|営業部|工場|分室|分院|分校|キャンパス)/;
// 持株会社を表す付け足し（長い方が親会社）
const HOLDING = /^(ホールディングス|ホルディングス|ホールディング|ホルディング|hd|holdings|グループホールディングス|グループホルディングス)$/;
// 本社・本店だけの付け足し（「〇〇 本社」「〇〇東京本社」は同じ会社）
const HQ = /^.{0,6}(本社|本店)$/;
const CORE_SYMBOLS = /[\s・,.、。'"()\-ー‐_/&!?:;~*+]/g;
// かっこ（NFKC のあと）。中に支店の言葉があれば名前の一部として残し（「全国農業協同組合連合会（徳島県本部）」）、ほかは外す（店名・ブランド・注記「【IDEX】」「(JA全農)」）
const BRACKETS = /[【\[(〈《「『〔]([^【\]()〈〉《》「」『』〔〕】]*)[】\])〉》」』〕]/g;

/** 比べるための会社名の芯（法人の種類・かっこの注記・記号を外す）。DB の鍵には使わない */
export function companyCore(v) {
  let s = String(v ?? "").normalize("NFKC").toLowerCase();
  // ひらがなはカタカナにそろえる（2026-12-14 段階2の直し）：「ともいき福祉会」と「トモイキ福祉会」のような書き方の違いを同じ名前とみなす。
  //   電話でまとめるのは会社名にも共通点があるときだけにしたので、かなの違いだけで同じ会社を分けないように
  s = s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  s = s.replace(BRACKETS, (m, inner) => (BRANCH.test(inner) ? inner : ""));
  return s.replace(LEGAL_ALL, "").replace(CORE_SYMBOLS, "");
}
const lcp = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

/**
 * 2つの会社名の関係を名前の形だけで見分ける。
 * 返り値 { kind, top, unknown }：
 *   kind = "same"（同じ会社の書き方の違い）／"branch"（片方が支店・事業所）／"parent"（親会社と子会社・グループ会社）／
 *          "branch_sib"（同じ会社の支店どうし）／"group"（名前の頭が同じ別の会社＝グループ）／""（名前からは分からない）
 *   top  = branch・parent のとき、本社・親会社の側（"a" か "b"）
 *   unknown = どちらかの名前が読めない（2文字未満）
 *   near = kind が "" のうち、名前の終わりの1字だけが違う（「山田商事」と「山田商会」、「〇〇株式会」の書き損じ）。
 *          会社名に共通点がある（書き方の揺れかもしれない）とみなす。電話が同じなら同じ会社にする（mcrebuild.js の groupCompanies）
 */
export function companyRelation(a, b) {
  const x = companyCore(a), y = companyCore(b);
  if (x.length < 2 || y.length < 2) return { kind: "", unknown: true };
  if (x === y) return { kind: "same" };
  const aShort = x.length <= y.length, s = aShort ? x : y, l = aShort ? y : x;
  const shortSide = aShort ? "a" : "b", longSide = aShort ? "b" : "a";
  if (l.startsWith(s)) {
    const extra = l.slice(s.length);
    if (HQ.test(extra)) return { kind: "same" };
    if (BRANCH.test(extra)) return { kind: "branch", top: shortSide };   // 長い方が、短い方の支店・事業所
    if (HOLDING.test(extra)) return { kind: "parent", top: longSide };    // 長い方が持株会社（親会社）
    if (extra.length < 2) return { kind: "", near: true };                // 1字だけの違いは書き方の揺れかもしれない（決めかねる）
    return { kind: "parent", top: shortSide };                            // 短い名前の会社が親会社、長い方が子会社・グループ会社
  }
  const p = lcp(x, y), ex = x.slice(p), ey = y.slice(p);
  if (p >= 3 && BRANCH.test(ex) && BRANCH.test(ey)) return { kind: "branch_sib" };
  if (p >= 3 && ex.length >= 2 && ey.length >= 2) return { kind: "group" };
  if (p >= 3 && ex.length <= 1 && ey.length <= 1) return { kind: "", near: true };   // 終わりの1字だけ違う（「山田商事」と「山田商会」）
  return { kind: "" };
}
