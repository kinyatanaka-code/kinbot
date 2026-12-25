// 会社どうしの見分け（会社データの正規化だけで使う。2026-12-25 オーナー「組み立ての正しさを確かめて直す」）
//
// なぜ別に作ったか：
//   段階2の companyRelation（mcmodel_company.js）は「名前の頭が同じなら親子・グループ」とみなすので、正規化では次の誤りが出ていた。
//     ・旧社名の注記・英字の略称・部署名が付いただけの同じ会社が「親子」になる
//     ・頭の地名だけが同じ会社（「北海道〇〇」と「北海道△△」）が「グループ」になる
//   companyRelation は段階2・社名の変更の調べも使うので変えず、正規化の側だけに、ここの決まりを使う。
//   DB・通信なし。例は dev/mccorprel_test.mjs。
//
// 決まり（オーナー）：支店・グループ会社・別の法人番号の会社はまとめない（法人番号の違いは、呼ぶ側の mcentity.js が見る）。
import { normName, foldText, nfkc } from "./mcnorm.js";
import { PREFS } from "./mcseg.js";

const lcp = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
const alt = (a) => [...new Set(a.map(foldText))].filter(Boolean).sort((x, y) => y.length - x.length).join("|");
// 地名・広い地域・「どこにでも付く言葉」。これだけが同じでも、会社どうしに関係があるとは言えない
const PLACES = [...PREFS, ...PREFS.map((p) => p.replace(/[都府県]$/, "")),
  "東北", "関東", "甲信越", "北陸", "東海", "中部", "近畿", "関西", "中国", "四国", "九州", "首都圏", "東日本", "西日本", "中日本", "北日本", "南日本", "北関東", "南関東", "北九州", "道央", "道東", "道南", "道北", "山陰", "山陽", "信州", "湘南", "多摩", "瀬戸内",
  "札幌", "函館", "旭川", "釧路", "帯広", "苫小牧", "小樽", "仙台", "盛岡", "郡山", "水戸", "宇都宮", "前橋", "高崎", "川越", "大宮", "船橋", "横浜", "川崎", "相模原", "横須賀", "八王子", "立川", "新宿", "渋谷", "池袋", "品川", "銀座", "日本橋", "丸の内", "甲府", "松本", "浜松", "名古屋", "豊橋", "豊田", "岡崎", "四日市", "大津", "神戸", "姫路", "尼崎", "西宮", "堺", "難波", "梅田", "倉敷", "福山", "下関", "松山", "博多", "久留米", "那覇", "金沢"];
const GENERIC = ["日本", "ニッポン", "ジャパン", "japan", "全国", "全日本", "国際", "中央", "第一", "第二", "第三", "新", "東", "西", "南", "北", "東洋", "太平洋", "大和", "国立", "公立", "都立", "道立", "府立", "県立", "市立", "区立", "町立", "村立", "地方", "総合"];
const HEAD_RE = new RegExp(`^(${alt([...PLACES, ...GENERIC])})`);
// 役所の名前の終わり（地名のあとに残るもの）
const GOV_REST = new RegExp(`^(${alt(["都", "道", "府", "県", "市", "区", "町", "村", "庁", "都庁", "道庁", "府庁", "県庁", "市役所", "区役所", "役所", "役場", "町役場", "村役場", "警察", "議会", "教育委員会"])})+$`);
/** 頭の地名・どこにでも付く言葉・役所の言葉を外して残る文字（会社を見分ける力のある部分） */
export function tellingPart(core) {
  let s = String(core || "");
  for (let m; (m = s.match(HEAD_RE)); ) s = s.slice(m[0].length);
  if (GOV_REST.test(s)) return "";
  return core !== s ? s.replace(/^[都道府県市区町村立]/, "") : s;   // 「札幌市〇〇」の「市」
}

const HQ = new RegExp(`^(${alt(PLACES)})?(${alt(["本社", "本店", "総本社", "総本店", "本社オフィス", "本社事務所", "本社工場"])})`);
const DEPT_WORD = alt(["総務", "人事", "経理", "管理", "企画", "広報", "採用", "教育", "労務", "庶務", "財務", "業務", "法務", "人材", "人財", "人材開発", "経営企画", "経営管理", "秘書", "研修", "厚生", "新卒", "中途", "担当", "本社", "オフィス", "経営統括", "統括"]);
//   「部・課・係」まで付いたものだけを部署とみなす（「〇〇企画」「〇〇人材」「〇〇研修センター」は別の会社の名前にもなる）。「室・担当」は、両方に法人格があるときは使わない（「株式会社〇〇企画室」という会社がある）
const DEPT = new RegExp(`^(${DEPT_WORD}|部|課|係)*(${DEPT_WORD})(部|課|係)$`), DEPT_LOOSE = new RegExp(`^(${DEPT_WORD}|部|課|係)*(${DEPT_WORD})(室|${foldText("担当")})$`);
const DEPT_PART = new RegExp(`^(${DEPT_WORD}|部|課|係|室|局|本部)+$`);   // 「/」で区切って書かれた部署（「〇〇/本社オフィス/人事・教育」）
// 地名を頭に付ける公の団体。頭の地名（どの市区町村でも）が同じでも、役所・ほかの団体・地元の会社とはグループではない
const BODY = new RegExp(`(${alt(["市役所", "区役所", "町役場", "村役場", "役場", "都庁", "道庁", "府庁", "県庁", "市", "区", "教育委員会", "商工会議所", "商工会", "医師会", "歯科医師会", "薬剤師会", "社会福祉協議会", "シルバー人材センター", "観光協会", "体育協会", "スポーツ協会", "文化協会", "国際交流協会", "消防本部", "消防署", "警察署", "土地改良区", "森林組合", "漁業協同組合", "農業協同組合", "青年会議所", "法人会", "振興公社", "観光公社", "文化振興財団"])})$`);
/** 公の団体の名前なら、頭の地名の長さ（「市・区・町・村」を含む）。違えば 0 */
const placeLen = (X) => { const m = X.core.match(BODY); if (!m || /^(kk|yk|gm|gs|gd)$/.test(X.cls)) return 0; return /^[市区]$/.test(m[0]) ? X.core.length : m.index + (/^[市区町村]/.test(m[0]) ? 1 : 0); };
// 英字を1字ずつ読んだかな（「UK」＝「ユーケイ」）。同じ番号を使う会社どうしで、片方だけが英字のときの見分けに使う
const LETTER = Object.fromEntries(Object.entries({ a: "エー", b: "ビー", c: "シー", d: "ディー", e: "イー", f: "エフ", g: "ジー", h: "エイチ", i: "アイ", j: "ジェイ", k: "ケイ", l: "エル", m: "エム", n: "エヌ", o: "オー", p: "ピー", q: "キュー", r: "アール", s: "エス", t: "ティー", u: "ユー", v: "ブイ", w: "ダブリュー", x: "エックス", y: "ワイ", z: "ゼット" }).map(([k, v]) => [k, foldText(v)]));
const readKey = (core) => core.replace(/[a-z]/g, (c) => LETTER[c]).replace(/([エケ])イ/g, "$1");   // 「エー／エイ」「ケー／ケイ」の揺れもそろえる
const JA_COOP = foldText("農業協同組合"), GROUP_EN = /(?<=.{2})group$/, GROUP_JA = foldText("グループ");
const OLD_NOTE = /[(【\[]\s*(?:旧社名|旧商号|旧称|旧名|旧)\s*[::]?\s*((?:[^()【】\[\]]|\((?:株|有|名|資|同|社|財|医|福|学|宗)\))+)(?:[)】\]]|$)/g;
/** 社名に「旧社名：〇〇」の注記があれば、その名前（芯と法人格）。持株会社・グループになった会社は、旧社名の会社が別に残っていることが多いので使わない */
export function oldNames(raw) {
  const s = nfkc(raw); if (!s.includes("旧")) return [];
  const now = relName(raw).core, out = [];
  if (HD_END.test(now) || now.endsWith(GROUP_JA)) return out;
  for (const m of s.matchAll(OLD_NOTE)) { const n = normName(m[1]); if (n.core.length >= 3 && tellingPart(n.core).length >= 2 && n.core !== now) out.push({ core: n.core, cls: n.cls }); }
  return out;
}
const COMMERCIAL = new Set(["kk", "yk", "gm", "gs", "gd", "en"]);
//   法人格の組が違うか。株式・有限・合同などの間は、組織変更や書き間違いが多いので同じ会社とみなしてよい（両方に別の法人番号があるときは、呼ぶ側がまとめない）。医療法人と株式会社などは別の法人
export const clsGroup = (cls) => (COMMERCIAL.has(cls) ? "co" : cls || "");
export const clsDiffer = (X, Y) => !!X.cls && !!Y.cls && clsGroup(X.cls) !== clsGroup(Y.cls);
/** 法人番号データの市区町村（「〇〇市△△区」「〇〇郡△△町」）から、頭に付く地名の一覧を作る。地名の表に無い市区町村も、グループの見分けで地名として扱うため */
export function placeSet(cities) {
  const out = new Set(), add = (x) => { const full = foldText(x), base = full.slice(0, -1); if (full.length >= 2) out.add(full); if (base.length >= 2) out.add(base); };   // 「〇〇町」と「〇〇」の両方
  for (const c of cities) {
    const s = String(c || "").replace(/^.{1,5}郡(?=.+[町村]$)/, ""), m = s.match(/^(.+市)(.+区)$/);
    if (m) { add(m[1]); add(m[2]); } else if (/[市区町村]$/.test(s)) add(s);
  }
  return out;
}
/** 名前の頭の「〇〇市」「△△区」「□□町」を、一覧にある市区町村のときだけ外す（「古市屋」「〇〇市場」のように、社名の中の「市」では切らない） */
function dropPlaces(head, places) {
  for (let again = !!places; again; ) { again = false; for (let n = Math.min(8, head.length); n >= 2; n--) if (/[市区町村]/.test(head[n - 1]) && places.has(head.slice(0, n))) { head = head.slice(n); again = true; break; } }
  return places && places.has(head) ? "" : head;
}
const HOLDING = new RegExp(`^(${alt(["ホールディングス", "ホルディングス", "ホールディング", "グループホールディングス", "hd", "holdings"])})$`);
const HD_END = new RegExp(`(${alt(["ホールディングス", "ホルディングス", "ホールディング", "hd", "holdings"])})$`);
const BRANCH = new RegExp(`(${alt(["支店", "支社", "支部", "営業所", "出張所", "事業所", "事務所", "事務局", "本部", "事業部", "営業部", "工場", "分室", "分院", "分校", "キャンパス"])})`);
// 1字だけの違いが、別の会社の見分けになっている字（方角・数・上下）。書き方の揺れとみなさない
const TELLING_CHAR = /^[東西南北中新上下大小前後左右第一二三四五六七八九十0-9a-z]$/;
const FACILITY = /(店|支社|支部|支所|所|場|園|校|院|館|苑|寮|荘|局|課|室|部|センター|ホーム|クリニック|キャンパス|事業|カンパニー|グループ)\s*$/;
const HQ_END = new RegExp(`(${alt(["本店", "本所"])})$`);
const SITE_NEUTRAL = new Set(["本社", "部署・コース"]);   // 同じ場所の言いかえ・部署の名前。支店・営業所・病院・店などは別の場所
const LEGAL_ABBR = /[((](?:株|有|名|資|同|社|財|医|福|学|宗)[))]/g;
const PUBLIC_CLS = new Set(["sha", "zai", "wel", "med", "sch", "npo", "rel", "iaa", "univ"]);

/** 比べる形。normName の決まり（法人番号の鍵にも使う）は変えずに、比べるときだけの直しを足す */
export function relName(raw) {
  let s = nfkc(raw);
  // 求人媒体・手元のリストで社名に付いた文字（「PICK UP」「<紹介の文>」。支店・工場・園などの名前なら別の場所なので残す「2026優先リストA 」）と、「株式」の欠けた「会社〇〇」
  const s0 = s.replace(/\s*PICK\s?UP\s*$/i, "").replace(/(?:<|&lt;)([^<>&]*)(?:>|&gt;)/g, (m, t) => (FACILITY.test(t) ? m : " ")).replace(/^20\d\d[^\s]{0,6}リスト[A-Za-z0-9]?\s+/, "").replace(/^会社(?=[^\s]{3})/, "").trim(); if (s0) s = s0;
  // 注記の中の「(株)」でかっこが入れ子になると、注記を外せない（「〇〇(株)（旧：△△(株)）」）。先に、旧社名の注記を丸ごと外す
  s = s.replace(/[(【\[]\s*(?:旧社名|旧商号|旧称|旧名|旧|元(?!町|住吉|八王子))\s*[::]?\s*(?:[^()【】\[\]]|\((?:株|有|名|資|同|社|財|医|福|学|宗)\))*[)】\]]/g, " ").trim();
  const parts = s.split(/\s*[/／]\s*/); if (parts.length > 1 && parts.slice(1).every((x) => DEPT_PART.test(foldText(x)))) s = parts[0];
  let n = normName(s);
  if (!n.usable) n = normName(raw);
  let core = n.core;
  // 区切りのあとの英字の略称（「公益財団法人〇〇協会 ABCD」）。会社の法人格では英字が社名の一部のことがある（「〇〇 BB」）ので、社団・財団などだけ
  if (PUBLIC_CLS.has(n.cls)) { const m = n.body.match(/^(.*[^\x00-\x7f].*?)[\s・/]+[A-Za-z][A-Za-z.&-]{1,11}$/); if (m && foldText(m[1]).length >= 5) core = foldText(m[1]); }
  // 頭の英字の略称と区切り（「ABC・〇〇放送」）
  const am = n.body.match(/^[A-Za-z]{2,6}\s*[・/／]\s*([^\x00-\x7f].*)$/);
  const alias = am && foldText(am[1]).length >= 5 ? foldText(am[1]) : "";
  const fix = (x) => x.replace(/共同組合/g, "協同組合").replace(/農業共同/g, "農業協同").replace(/付属/g, "附属").replace(GROUP_EN, GROUP_JA).replace(/^国立研究開発法人(?=.{3})/, "");   // 書き間違いの多い言葉
  const amp = /&/.test(n.body) ? foldText(n.body.replace(/\s*&\s*/g, "アンド")) : "";
  return { core: fix(core), alias: fix(alias), amp, cls: n.cls, site: n.site && !SITE_NEUTRAL.has(n.site.kind) ? foldText(n.site.label) : foldText(n.notes.find((x) => /(店|営業所|工場|病院)$/.test(x) && !/^(旧|元(?!町|住吉|八王子)|前(?!橋|原|田))/.test(x)) || "") };   // 「(元町店)」は normName では注記になるので、ここで店とみなす
}

/**
 * 2つの会社名の見分け。返り値 { kind, top, near }（companyRelation と同じ形）
 *   same＝書き方・本社・部署・旧社名の注記だけの違い／branch・branch_sib＝支店・事業所／parent＝親子／group＝グループ／""＝名前からは分からない
 */
export function corpRelation(a, b, places = null) {
  const X = relName(a), Y = relName(b); let x = X.core, y = Y.core;
  if (!x || !y || (x !== y && (x.length < 2 || y.length < 2))) return { kind: "", unknown: true };
  if (X.alias && X.alias === y) x = y; else if (Y.alias && Y.alias === x) y = x;
  const cd = clsDiffer(X, Y);
  //   英字の略称と、1字ずつ読んだかな（「UKアオバ」と「ユーケイアオバ」）、「JA〇〇」と「〇〇農業協同組合」は、同じ名前とみなす
  if (x !== y && !cd) {
    const rd = (Z, z) => [z, Z.amp].filter(Boolean).map(readKey), ltr = (Z, z) => /[a-z]{2}/.test(z) || !!Z.amp;   // 1字だけの英字（「Cアオバ」）は読みで比べない
    if (ltr(X, x) !== ltr(Y, y) || X.amp || Y.amp) { const A = rd(X, x), B = rd(Y, y); if (A[0].length >= 4 && A.some((v) => B.includes(v))) y = x; }
    const ja = (z, Z, w) => !Z.cls && z.length >= 4 && z.startsWith("ja") && z.slice(2).replace(HQ_END, "") + JA_COOP === w;
    if (x !== y && (ja(x, X, y) || ja(y, Y, x))) y = x;
  }
  if (x === y && cd) return { kind: tellingPart(x).length >= 2 ? "group" : "" };                                      // 名前は同じで、医療法人と株式会社のように別の法人
  if (x === y) {
    if (X.site === Y.site) return { kind: "same" };
    if (!X.site || !Y.site) return { kind: "branch", top: X.site ? "b" : "a" };
    return { kind: "branch_sib" };
  }
  //   「〇〇市」と「〇〇市役所」、社会福祉法人などの公益の法人と「〇〇会法人本部」は同じ所
  if (!cd && !X.site && !Y.site) {
    const [u, v, U] = x.length < y.length ? [x, y, X] : [y, x, Y], w = v.startsWith(u) ? v.slice(u.length) : "";
    if ((/[市区町村]$/.test(u) && !U.cls && /^役[所場]$/.test(w)) || (/^法人(本部|事務局)$/.test(w) && (PUBLIC_CLS.has(X.cls) || PUBLIC_CLS.has(Y.cls)))) return { kind: "same" };
  }
  const aShort = x.length <= y.length, s = aShort ? x : y, l = aShort ? y : x, shortSide = aShort ? "a" : "b", longSide = aShort ? "b" : "a";
  const pl = Math.max(placeLen(X), placeLen(Y)), p = lcp(x, y);
  if (pl && p <= pl && !(l.startsWith(s) && /^立(?!川)/.test(l.slice(s.length)))) return { kind: "" };                                           // 同じなのは市区町村の名前だけ
  if (l.startsWith(s)) {
    const extra = l.slice(s.length), bothLegal = !!X.cls && !!Y.cls;
    if (!cd && HQ.test(extra) && (DEPT.test(extra) || HQ.exec(extra)[0] === extra)) return { kind: "same" };
    if (HOLDING.test(extra)) return { kind: "parent", top: longSide };
    if (/^立(?!川)/.test(extra) && /[都道府県市区町村]$/.test(s) && !(aShort ? X : Y).cls) return { kind: "parent", top: shortSide };   // 「〇〇市」と「〇〇市立病院」
    if (!tellingPart(s)) return { kind: "" };                                       // 短い方が地名・役所の名前だけ
    if (!cd && (DEPT.test(extra) || (!bothLegal && DEPT_LOOSE.test(extra)))) return { kind: "same" };                                  // 部署の名前だけの違い
    if (extra === foldText("グループ") && !bothLegal) return { kind: "same" };      // 「〇〇」と「〇〇グループ」。両方に法人格があれば別の法人かもしれないので、まとめない
    if (BRANCH.test(extra)) return { kind: "branch", top: shortSide };
    if ((aShort ? Y : X).site && !(aShort ? X : Y).site && (/^(支店|支社|支部|支所|営業所|出張所)$/.test((aShort ? Y : X).site) || !tellingPart(extra) || (places && places.has(extra)))) return { kind: "branch", top: shortSide };   // 「〇〇立川支店」は normName が「支店」だけを切るので、残った地名も支店の名前とみなす
    if (extra.length < 2) return cd || TELLING_CHAR.test(extra) ? { kind: "" } : { kind: "", near: true };
    if (tellingPart(s).length < 2) return { kind: "" };
    return { kind: "parent", top: shortSide };
  }
  const ex = x.slice(p), ey = y.slice(p), tell = tellingPart(dropPlaces(x.slice(0, p), places));
  if (p >= 3 && ex.length <= 1 && ey.length <= 1) return cd || TELLING_CHAR.test(ex) || TELLING_CHAR.test(ey) ? { kind: "" } : { kind: "", near: true };
  if (p < 3 || tell.length < 2) return { kind: "" };                                // 同じなのは地名・どこにでも付く言葉だけ
  if (BRANCH.test(ex) && BRANCH.test(ey)) return { kind: "branch_sib" };
  if (ex.length >= 2 && ey.length >= 2) return { kind: "group" };
  return { kind: "" };
}

// 業種・どこにでも付く言葉。これだけが同じでも、ドメインが同じ会社をグループとは言えない（求人サイトの会社ごとのページは、別々の会社が同じドメインになる）
const TRADE = ["工業", "産業", "商事", "商会", "商店", "建設", "興業", "運輸", "運送", "物流", "倉庫", "電機", "電気", "機械", "製作所", "製作", "製造", "販売", "不動産", "住宅", "食品", "薬品", "印刷", "開発", "設備", "技研", "工務店", "企画", "管理", "協会", "組合", "病院", "事務所", "会計", "薬局", "学園", "大学", "サービス", "システム", "システムズ", "テクノ", "テック", "ネットワーク", "エンジニアリング", "ソリューション", "ソリューションズ", "コーポレーション", "グループ", "ホールディングス", "マネジメント", "マネージメント", "パートナーズ", "プランニング", "デザイン", "センター", "サポート", "カンパニー", "インターナショナル", "ホーム", "フーズ", "メディカル", "ケア", "group", "holdings", "system", "service"];
const COMMON_RE = new RegExp(alt([...PLACES, ...GENERIC.filter((w) => w.length >= 2), ...TRADE]), "g");
/** 2つの会社名に、会社を見分ける力のある言葉が共通で入っているか（漢字は2字、かな・英字は3字から） */
export function shareWord(a, b) {
  const p = relName(a).core.replace(COMMON_RE, " "), q = relName(b).core.replace(COMMON_RE, " ");
  for (let i = 0; i + 2 <= p.length; i++) {
    const w = p.slice(i, i + 2), v = p.slice(i, i + 3);
    if (/^\p{Script=Han}{2}$/u.test(w) && q.includes(w)) return true;
    if (v.length === 3 && !/\s/.test(v) && q.includes(v)) return true;
  }
  return false;
}
