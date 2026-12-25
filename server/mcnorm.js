// 会社データの正規化ルール（2026-12-14 オーナー「会社データを、ちゃんとした正規化の処理と正規化ルールに従ってきれいにする」）
//
// なぜ作ったか：
//   会社名・電話・ドメイン・住所をそろえる決まりが、段階2（mcmodel_company.js の companyCore・mcrebuild.js の urlHost・
//   mcmodel_phone.js の tail10）とあちこちに散っていて、法人格の表記ゆれ・支店名の付け足し・内線・フリーダイヤルなどを
//   場所ごとに違う形で扱っていた。新しい会社のモデル（法人 → 事業所 → 電話 → 行。server/mcentity.js）は、ここの決まりだけを使う。
//   決まりを足す・直すときはここだけを直し、dev/mcnorm_test.mjs に例を足す。
//
// 大事にしていること：
//   ・DB・通信なし（node で直接試せる）。
//   ・段階2の鍵（companyKeyOf・phoneTail10・保存済みの mc_lead_keys）は変えない。ここは新しいモデル用の「比べる形」を作るだけ。
//   ・分からないものは分からないまま返す（それらしい値で別の会社をまとめない）。
//
// 1枚の要約（オーナーに見せる形は dev/mcnorm-rules.md ではなく、check=normalize の rules に同じ文を返す：RULES_SUMMARY）
import { prefFromAddress, cityFromAddress } from "./mcseg.js";
import { prefecturesForNumber, matchAreaCode } from "./mcareacode.js";

// ---------------------------------------------------------------------------
// 文字をそろえる
// ---------------------------------------------------------------------------
// 旧字体・異体字 → 新字体（社名に残りやすいものだけ。国税庁の登記名と行の書き方の違いを吸収する。比べる形だけに使い、表示は元のまま）
const OLD_NEW = "髙高﨑崎嵜崎齋斎齊斉邊辺邉辺濱浜國国澤沢德徳廣広櫻桜藏蔵會会學学實実眞真嶋島嶌島槇槙栁柳黑黒圓円惠恵兒児縣県鐵鉄藝芸驛駅舘館塲場寳宝寶宝龍竜萬万與与舊旧壽寿榮栄營営發発傳伝對対團団豐豊禮礼靈霊樂楽來来亞亜爲為醫医壹壱稻稲衞衛鹽塩應応歐欧價価畫画擴拡覺覚嶽岳卷巻關関觀観歸帰氣気據拠擧挙峽峡狹狭曉暁區区徑径繼継輕軽鷄鶏劍剣圈圏檢検權権獻献險険顯顕驗験嚴厳效効恆恒鑛鉱號号濟済碎砕劑剤雜雑參参贊賛殘残絲糸齒歯辭辞濕湿寫写釋釈收収從従澁渋獸獣縱縦處処將将燒焼稱称證証乘乗淨浄疊畳讓譲釀醸觸触囑嘱愼慎寢寝盡尽圖図粹粋醉酔隨随髓髄數数樞枢聲声靜静攝摂專専淺浅戰戦踐践錢銭潛潜纖繊禪禅雙双壯壮爭争莊荘搜捜插挿巢巣總総聰聡裝装騷騒增増臟臓卽即屬属續続體体帶帯滯滞臺台瀧滝擇択單単擔担膽胆彈弾斷断遲遅晝昼蟲虫鑄鋳廳庁聽聴鎭鎮遞逓轉転點点黨党盜盗燈灯當当鬭闘獨独讀読屆届繩縄貳弐腦脳霸覇廢廃拜拝賣売麥麦髮髪拔抜蠻蛮祕秘甁瓶拂払佛仏竝並變変辨弁瓣弁辯弁舖舗步歩穗穂沒没飜翻每毎滿満默黙彌弥譯訳藥薬豫予餘余譽誉搖揺樣様謠謡賴頼亂乱覽覧兩両獵猟綠緑壘塁淚涙勵励隸隷齡齢戀恋爐炉勞労樓楼錄録灣湾槗橋鄕郷冨富";
const OLD_MAP = new Map(); for (let i = 0; i + 1 < OLD_NEW.length; i += 2) OLD_MAP.set(OLD_NEW[i], OLD_NEW[i + 1]);
const OLD_RE = new RegExp(`[${[...OLD_MAP.keys()].join("")}]`, "g");
// 小さいかな → 大きいかな（登記名・ふりがなは「キヤノン」「キユーピー」のように大きい字で書くため）
const SMALL = { ァ: "ア", ィ: "イ", ゥ: "ウ", ェ: "エ", ォ: "オ", ッ: "ツ", ャ: "ヤ", ュ: "ユ", ョ: "ヨ", ヮ: "ワ", ヵ: "カ", ヶ: "ケ" };
const SMALL_RE = /[ァィゥェォッャュョヮヵヶ]/g;
// 比べるときに捨てる記号（ー・空白・中黒・かっこ・句読点・アンド）。かな・漢字・英数字だけが残る
const CORE_DROP = /[\s・･,.、。，．'"`’‘“”()（）\[\]［］{}【】〔〕〈〉《》「」『』<>＜＞\-ー‐－―—~〜～_/／\\&＆!！?？:：;；*＊+＋=＝#＃@＠%％|｜^＾]/g;

/** 全角半角・空白をそろえる（NFKC・空白の連なりを1つ・前後を切る） */
export const nfkc = (v) => String(v ?? "").normalize("NFKC").replace(/[　\s]+/g, " ").trim();
/** 比べるための形：NFKC → 小文字 → ひらがなをカタカナ → 旧字体を新字体 → 小さいかなを大きく → 記号・空白・長音を捨てる */
export function foldText(v) {
  let s = nfkc(v).toLowerCase();
  s = s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  s = s.replace(OLD_RE, (c) => OLD_MAP.get(c) || c).replace(SMALL_RE, (c) => SMALL[c] || c);
  return s.replace(CORE_DROP, "");
}

// ---------------------------------------------------------------------------
// 会社名
// ---------------------------------------------------------------------------
// 法人格。[正式名, 国税庁の法人種別, 比べる組, かっこの中の略し方, かなの書き方]。長いものを先に（「医療法人社団」を「医療法人」より先に）
//   組（cls）：同じ組どうしだけを同じ法人とみなす（「株式会社山田」と「有限会社山田」は別の法人。社団・財団・医療は細かい種類を問わない）
export const LEGAL_FORMS = [
  ["有限責任監査法人", "399", "audit", [], []],
  ["特定非営利活動法人", "399", "npo", ["特非", "npo"], []],
  ["地方独立行政法人", "399", "iaa", ["地独"], []],
  ["社会保険労務士法人", "399", "prof", [], []],
  ["一般社団法人", "399", "sha", ["一社", "一般社"], []],
  ["公益社団法人", "399", "sha", ["公社"], []],
  ["一般財団法人", "399", "zai", ["一財"], []],
  ["公益財団法人", "399", "zai", ["公財"], []],
  ["社会福祉法人", "399", "wel", ["福", "社福"], []],
  ["特定医療法人社団", "399", "med", [], []],   // 特定医療法人（租税特別措置法の承認を受けた医療法人）。「特定」を社名と読まない（2026-12-14 本番で「特定」1社に27の病院がまとまっていた）
  ["特定医療法人財団", "399", "med", [], []],
  ["特定医療法人", "399", "med", [], []],
  ["医療法人社団", "399", "med", ["医社"], []],
  ["医療法人財団", "399", "med", ["医財"], []],
  ["社会医療法人社団", "399", "med", [], []],
  ["社会医療法人財団", "399", "med", [], []],
  ["社会医療法人", "399", "med", [], []],
  ["国立大学法人", "399", "univ", [], []],
  ["公立大学法人", "399", "univ", [], []],
  ["独立行政法人", "399", "iaa", ["独"], []],
  ["有限責任事業組合", "399", "llp", [], []],
  ["特許業務法人", "399", "prof", [], []],
  ["司法書士法人", "399", "prof", [], []],
  ["行政書士法人", "399", "prof", [], []],
  ["土地家屋調査士法人", "399", "prof", [], []],
  ["税理士法人", "399", "prof", ["税"], []],
  ["弁護士法人", "399", "prof", [], []],
  ["監査法人", "399", "audit", ["監"], []],
  ["医療法人", "399", "med", ["医"], []],
  ["学校法人", "399", "sch", ["学"], []],
  ["宗教法人", "399", "rel", ["宗"], []],
  ["社団法人", "399", "sha", ["社"], []],
  ["財団法人", "399", "zai", ["財"], []],
  ["npo法人", "399", "npo", [], []],
  ["相互会社", "399", "mutual", [], []],
  ["株式会社", "301", "kk", ["株"], ["カブシキガイシャ", "カブシキカイシャ"]],
  ["有限会社", "302", "yk", ["有"], ["ユウゲンガイシャ", "ユウゲンカイシャ"]],
  ["合名会社", "303", "gm", ["名"], ["ゴウメイガイシャ"]],
  ["合資会社", "304", "gs", ["資"], ["ゴウシガイシャ"]],
  ["合同会社", "305", "gd", ["同"], ["ゴウドウガイシャ", "ゴウドウカイシャ"]],
];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LEGAL_BY_WORD = new Map(); const ABBR = new Map();
for (const f of LEGAL_FORMS) { LEGAL_BY_WORD.set(f[0], f); for (const k of f[4]) LEGAL_BY_WORD.set(k, f); for (const a of f[3]) ABBR.set(a, f); }
// 正式名・かなの書き方（NFKC・小文字のあと）。「npo法人」は小文字で比べる
const LEGAL_WORD_RE = new RegExp(`(${[...LEGAL_BY_WORD.keys()].sort((a, b) => b.length - a.length).map(esc).join("|")})`);
// かっこの略し方：(株)・(有)・(医社) など。NFKC で「㈱」も「(株)」になる。片方のかっこが欠けた「株)」「(株」も拾う
const ABBR_RE = new RegExp(`\\((${[...ABBR.keys()].sort((a, b) => b.length - a.length).map(esc).join("|")})\\)|(?:^|\\s)\\((株|有)(?=[^)]|$)|(?<!\\()(株|有)\\)`);
// 英字の会社の種類（名前の終わりだけ）
const EN_LEGAL_RE = /[\s,.]*(co\.?,?\s*ltd\.?|company\s+limited|corporation|corp\.?|incorporated|inc\.?|limited|ltd\.?|llc|l\.l\.c\.|k\.k\.?|g\.k\.?|co\.)$/i;

// 事業所・部署を表す言葉 → 種類。支店名・営業所名・病院名・部署名・コース名などの付け足しを、社名から切り出して「事業所・部署」として持つ
const SITE_KINDS = [
  ["本社", /(本社|本店)$/],
  ["支店", /(支店|支社|支部|分室|分院|分校|統括支社|地区本部|県本部|府本部|都本部|道本部|エリア|ブロック|地域本部)$/],
  ["営業所", /(営業所|出張所|駐在所|営業本部)$/],
  ["工場", /(工場|製造所|製作部|プラント)$/],
  ["事業所", /(事業所|事務所|事務局|センター|研究所|倉庫|物流センター|開発センター|ラボ)$/],
  ["病院・診療所", /(病院|医院|クリニック|診療所|歯科|薬局|調剤薬局|訪問看護ステーション|ステーション)$/],
  ["施設・学校", /(保育園|保育所|幼稚園|こども園|学園|学校|高校|中学校|小学校|大学院|学部|キャンパス|園|ホーム|施設|デイサービス|ケアセンター)$/],
  ["店舗", /(店|ショップ|ショールーム|営業店)$/],
  ["部署・コース", /(コース|職|採用|募集|新卒|中途|インターン|部門|事業部|本部|部|課|室|局|グループ|チーム|担当|係|プロジェクト)$/],
];
const siteKindOf = (s) => { for (const [k, re] of SITE_KINDS) if (re.test(s)) return k; return ""; };
// 区切りの無い付け足し（「株式会社山田東京支店」）で切り出してよい言葉：支店・営業所など、社名の終わりにはまず来ないものだけ。
//   「製作所」「センター」「店」「病院」「本部」は社名の一部のことが多い（日立製作所・〇〇物流センター・〇〇商店・〇〇病院）ので、空白やかっこが無いときは切らない
const GLUED_SITE = /(支店|支社|支部|支所|営業所|出張所|分室|分院|統括支社|都本部|道本部|府本部|県本部)$/;
// 付け足しの頭に来る地名（「東京支店」の「東京」）。都道府県・地方・大きな市の名前だけ。ほかの字は社名の一部として残す
const PLACE = /(北海道|東北|関東|甲信越|北陸|東海|中部|近畿|関西|中国|四国|九州|沖縄|首都圏|東日本|西日本|中日本|(?:青森|岩手|宮城|秋田|山形|福島|茨城|栃木|群馬|埼玉|千葉|東京|神奈川|新潟|富山|石川|福井|山梨|長野|岐阜|静岡|愛知|三重|滋賀|京都|大阪|兵庫|奈良|和歌山|鳥取|島根|岡山|広島|山口|徳島|香川|愛媛|高知|福岡|佐賀|長崎|熊本|大分|宮崎|鹿児島)[都道府県]?|札幌|仙台|横浜|川崎|名古屋|神戸|博多|北九州|新宿|渋谷|池袋|品川|梅田|難波|天神|浜松|堺|岡崎|豊田|姫路|金沢|新潟|熊本|那覇|中央|東|西|南|北)$/;
// 社名と言えない注記（かっこの中）：旧社名・グループ名・読みがな・媒体名など。名前の比べからは外して notes に残す
const NOTE_IN_BRACKET = /^(旧|旧社名|旧商号|元|前|グループ|.*グループ$|.*ホールディングス$|.*hd$|[ァ-ヶー・\s]+$|[a-z0-9 .&'-]+$)/i;

/**
 * 会社名を正規化する。
 * 返り値 {
 *   raw, display（NFKC して空白をそろえた形）,
 *   legal（法人格の正式名。無ければ ""）, legalNo（国税庁の法人種別。無ければ ""）, cls（比べる組）, legalPos（"pre"＝前株／"post"＝後株／""）,
 *   body（法人格と付け足しを外した社名。表示用）, site（{ label, kind }＝事業所・部署の付け足し。無ければ null）, notes（外した注記）,
 *   full（付け足しも含めた比べる形）, core（付け足しを外した比べる形。法人の同一判定に使う）, usable（core が2文字以上）
 * }
 * full と core の両方を返すのは、「株式会社山田本店」のように付け足しに見える言葉が登記名の一部のことがあるため（法人番号の突き合わせで full を先に見る）。
 */
// 正規化ルールの版。ルールを変えたら上げる（国税庁のデータの比べる鍵はこのルールで作って DB に置くので、版が変わったら取り込み直す）
export const NORM_VERSION = "2026-12-14b";
export function normName(raw) {
  const display = nfkc(raw);
  let s = display.toLowerCase();
  const notes = []; let siteParts = [];
  let legal = null, legalPos = "";
  // ① かっこの略し方（(株)・(医社)）→ 法人格。前に付いていれば前株
  const am = s.match(ABBR_RE);
  if (am) {
    const key = am[1] || am[2] || am[3]; legal = ABBR.get(key) || null;
    const before = s.slice(0, am.index).trim();
    legalPos = !before ? "pre" : "post";
    s = (s.slice(0, am.index) + " " + s.slice(am.index + am[0].length)).trim();
  }
  // ② かっこの中身：事業所・部署の言葉なら事業所、法人格の正式名ならそれを拾い、ほかは注記として外す
  s = s.replace(/[【\[〔《〈≪「『(]([^【\]〔〕《》〈〉≪≫「」『』()】]*)[】\]〕》〉≫」』)]/g, (m, inner) => {
    const t = inner.trim(); if (!t) return " ";
    if (!legal) { const lm = t.match(LEGAL_WORD_RE); if (lm && lm[0] === t) { legal = LEGAL_BY_WORD.get(lm[0]); return " "; } }
    if (siteKindOf(t) && !NOTE_IN_BRACKET.test(t)) { siteParts.push(t); return " "; }
    notes.push(t); return " ";
  }).replace(/[【\[〔《〈≪「『(]([^【\]〔〕《》〈〉≪≫「」『』()】]*)$/, (m, inner) => { if (inner.trim()) notes.push(inner.trim()); return " "; })   // 閉じていないかっこ
    .replace(/[】\]〕》〉≫」』)【\[〔《〈≪「『(]/g, " ")   // 対になっていないかっこの字（「(株)プレジィール】」の 】）は捨てる
    .replace(/\s+/g, " ").trim();
  // ③ 法人格の正式名（株式会社・医療法人社団・カブシキガイシャ…）。最初の1つを法人格にし、残りの同じ言葉も外す
  let head = s, tail = "";
  const lm = s.match(LEGAL_WORD_RE);
  if (lm) {
    if (!legal) legal = LEGAL_BY_WORD.get(lm[0]);
    const before = s.slice(0, lm.index).trim(), after = s.slice(lm.index + lm[0].length).trim();
    // 法人格の前が1字だけ・数字や記号だけ（「1株式会社 ホテル…」「祝株式会社ミヤチク」）なら、それは番号・飾りで、前株とみなす
    //   （後株と読むと社名が「1」「祝」になり、別々の会社が1社にまとまっていた。2026-12-14 本番の数字で見つけた）
    const junkBefore = before && after && (foldText(before).length <= 1 || /^[\d\s.．、,，・:：#＃\-]+$/.test(before));
    if (!before || junkBefore) { legalPos = legalPos || "pre"; head = after; if (junkBefore) notes.push(before); }
    else { legalPos = legalPos || "post"; head = before; tail = after; }   // 後株：法人格のあとの文字は付け足し（「山田株式会社 東京支店」）
    head = head.replace(new RegExp(LEGAL_WORD_RE.source, "g"), " ").replace(/\s+/g, " ").trim();
  }
  // ④ 英字の会社の種類（Co., Ltd. など）
  if (!legal) { const em = head.match(EN_LEGAL_RE); if (em && head.length > em[0].length + 1) { head = head.slice(0, em.index).trim(); legal = ["(英字)", "", "en", [], []]; legalPos = "post"; } }
  // ⑤ 付け足し：後株の残り・空白のあと・区切りの無い支店の言葉
  if (tail) { if (siteKindOf(tail) || /^[^\s]{1,20}$/.test(tail)) siteParts.unshift(tail); else notes.push(tail); }
  const toks = head.split(" ").filter(Boolean);
  if (toks.length >= 2) {
    // 2つ目の塊から後ろに事業所・部署の言葉があれば、そこから後ろを付け足しにする（「日本赤十字社 大阪府支部」「マイナビ キャリアサポート部門」）
    let k = -1; for (let i = 1; i < toks.length; i++) if (siteKindOf(toks[i])) { k = i; break; }
    if (k > 0) { siteParts.unshift(toks.slice(k).join(" ")); head = toks.slice(0, k).join(" "); }
  }
  if (!siteParts.length) {
    const g = head.replace(/\s+/g, "").match(GLUED_SITE);
    if (g) {
      const h = head.replace(/\s+/g, ""); let cut = h.length - g[0].length;
      const pm = h.slice(0, cut).match(PLACE); if (pm) cut -= pm[0].length;
      if (cut >= 2) { siteParts.push(h.slice(cut)); head = h.slice(0, cut); }
    }
  }
  // 「本社」「東京本社」だけの付け足しは、事業所は本社（同じ会社の代表の場所）
  const siteLabel = siteParts.join(" ").replace(/\s+/g, " ").trim().slice(0, 60);
  const site = siteLabel ? { label: siteLabel, kind: siteKindOf(siteLabel.split(" ").pop()) || siteKindOf(siteLabel) || "その他" } : null;
  const body = head.replace(/\s+/g, " ").trim();
  const core = foldText(body);
  const full = site ? foldText(body + site.label) : core;
  return {
    raw: String(raw ?? ""), display, legal: legal ? legal[0] : "", legalNo: legal ? legal[1] : "", cls: legal ? legal[2] : "", legalPos,
    body: display ? restoreCase(display, body) : "", site, notes, full, core, usable: core.length >= 2,
  };
}
// 表示用の社名は小文字にしたものではなく元の大文字・小文字で返す（「NTT」を「ntt」にしない）
function restoreCase(display, lower) {
  if (!lower) return "";
  const i = display.toLowerCase().indexOf(lower);
  return i >= 0 ? display.slice(i, i + lower.length) : lower;
}
/** 国税庁の登記名を比べる形にする（登記名に支店名は無いので、付け足しを切らずに full を使う） */
export function houjinKey(name) { const n = normName(name); return { full: n.full, core: n.core, cls: n.cls }; }

// ---------------------------------------------------------------------------
// 電話
// ---------------------------------------------------------------------------
// 種類と、正しい桁の数（先頭の 0 を含む）
const PHONE_KINDS = [
  ["free", /^0120\d{6}$/, "フリーダイヤル（0120）"],
  ["free", /^0800\d{7}$/, "フリーダイヤル（0800）"],
  ["navi", /^0570\d{6}$/, "ナビダイヤル（0570）"],
  ["service", /^0(180|990)\d{6}$/, "情報・案内の番号（0180・0990）"],
  ["ip", /^050\d{8}$/, "IP 電話（050）"],
  ["mobile", /^0[789]0\d{8}$/, "携帯（070・080・090）"],
  ["service", /^020\d{8}$/, "ポケベル・機械の番号（020）"],
  // 固定は10けた。050・070/080/090・020・0120・0800・0570・0180・0990 で始まる10けたは固定ではない（桁の誤り）
  ["fixed", /^0(?!(?:[5789]0|20|120|800|570|180|990))[1-9]\d{8}$/, "固定電話"],
];
// 見本・仮置きの番号（本物の会社の番号ではない）
const DUMMY = /^(0+|0?1234567890?|0?123456789|0?9876543210?|0[1-9]0?12345678|0[1-9]0?00000000|0[1-9]0?11111111|0[1-9]0?99999999)$/;
const EXT_RE = /(?:内線|内|ext\.?|ex\.?|x|#)\s*[:：.]?\s*(\d{1,6})\s*$/i;

/**
 * 電話番号を正規化する。
 * 返り値 { raw, digits（数字だけ・先頭の0つき・国番号を外した国内の形）, ext（内線）, kind, kindLabel, valid, why（誤りのわけ）, fixed0（先頭の0を補った）, prefs（市外局番の都道府県。固定電話だけ）, key（valid のときの鍵＝digits）, others（2つ目からの番号） }
 *   kind：fixed（固定）・free（0120/0800）・navi（0570）・ip（050）・mobile（070/080/090）・service（0180/0990/020）・intl（海外）・invalid（誤り）・none（空）
 *   桁の誤り・見本の番号は invalid にして外す（鍵にしない）。Excel などで先頭の 0 が落ちた番号は 0 を補う（fixed0）。
 */
export function normPhone(raw) {
  const out = { raw: String(raw ?? ""), digits: "", ext: "", kind: "none", kindLabel: "", valid: false, why: "", fixed0: false, prefs: [], key: "", others: [] };
  let s = nfkc(raw);
  if (!s) return out;
  // 2つ以上の番号（「03-1111-2222 / 03-3333-4444」）は最初の番号を使い、残りは others に
  s = s.replace(/\s*(?:fax|ファックス|ファクス|ﾌｧｯｸｽ)[\s\S]*$/i, "");   // 「TEL 03-… FAX 03-…」の FAX から後ろは捨てる
  const parts = s.split(/\s*(?:[\/、,;|]|または|or|\n)\s*/i).filter((x) => /\d{4}/.test(x));
  if (parts.length > 1) { out.others = parts.slice(1).map((x) => x.replace(/[^\d+]/g, "")).filter(Boolean); s = parts[0]; }
  const em = s.match(EXT_RE);
  if (em && s.slice(0, em.index).replace(/\D/g, "").length >= 9) { out.ext = em[1]; s = s.slice(0, em.index); }
  const plus = /^\s*\+/.test(s) || /^\s*\(\s*\+/.test(s);
  let d = s.replace(/[^\d]/g, "");
  if (!d) { out.kind = "invalid"; out.why = "数字が無い"; return out; }
  if (/^0+$/.test(d)) { out.digits = d; out.kind = "invalid"; out.why = "見本・仮置きの番号"; return out; }
  // 国番号：+81・0081・81（81 のあとに 9〜10 桁）は国内の形に。ほかの国番号は海外
  if (plus || /^00/.test(d)) {
    const x = d.replace(/^0{2,3}/, "");
    if (/^81\d{9,10}$/.test(x)) d = "0" + x.slice(2);
    else { out.digits = x; out.kind = "intl"; out.kindLabel = "海外の番号"; out.valid = x.length >= 8 && x.length <= 15; out.why = out.valid ? "" : "海外の番号の桁が合わない"; out.key = out.valid ? "+" + x : ""; if (!out.valid) out.kind = "invalid"; return out; }
  } else if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2);
  // 先頭の 0 が落ちた番号（9けたの固定電話・10けたの携帯や 050・0120 の 9けた）
  if (/^[1-9]\d{8}$/.test(d) && matchAreaCode("0" + d)) { d = "0" + d; out.fixed0 = true; }
  else if (/^[5789]0\d{8}$/.test(d)) { d = "0" + d; out.fixed0 = true; }
  else if (/^120\d{6}$/.test(d)) { d = "0" + d; out.fixed0 = true; }
  out.digits = d;
  if (DUMMY.test(d) || /^0\d?(\d)\1{7,}$/.test(d)) { out.kind = "invalid"; out.why = "見本・仮置きの番号"; return out; }
  for (const [k, re, label] of PHONE_KINDS) if (re.test(d)) {
    out.kind = k; out.kindLabel = label; out.valid = true; out.key = d;
    if (k === "fixed") out.prefs = prefecturesForNumber(d);
    return out;
  }
  out.kind = "invalid";
  out.why = !/^0/.test(d) ? "0 で始まらない" : d.length < 10 ? "桁が足りない" : d.length > 11 ? "桁が多い" : "番号の形が合わない（局番と桁の数）";
  return out;
}

// ---------------------------------------------------------------------------
// ドメイン
// ---------------------------------------------------------------------------
// 会社を見分ける鍵に使わないドメイン（2026-12-14 オーナー決定。段階2の mcrebuild.js から移した。中身・順は1文字も変えていない）：
//   ホームページの貸し場所・求人サイト・SNS・地図・口コミ。ここに書いたドメインと、その下のドメイン（tenshoku.mynavi.jp など）は、2社だけの共有でも使わない。
export const JOB_DOMAINS = [
  "mynavi.jp", "rikunabi.com", "en-japan.com", "en-gage.net", "doda.jp", "indeed.com", "townwork.net", "baitoru.com", "hellowork.mhlw.go.jp",
  "wantedly.com", "green-japan.com", "type.jp", "bizreach.jp", "i-note.jp", "gakujo.ne.jp", "onecareer.jp", "offerbox.jp", "labbase.jp",
  "syukatsu-kaigi.jp", "unistyleinc.com", "career-tasu.jp", "hatarako.net", "airwork.net", "jobcan.jp", "jobcan.ne.jp", "hrmos.co", "herp.cloud",
  "talentio.com", "kyujinbox.com", "stanby.com", "jobtalk.jp", "openwork.jp", "vorkers.com", "en-hyouban.com", "careerconnection.jp", "re-katsu.jp",
  "jobmedley.com", "job-medley.com", "kaigojob.com", "shigoto-in.jp", "jobhouse.jp", "an-pro.jp", "froma.com", "mynavi-agent.jp",
];
export const HOSTING_DOMAINS = [
  "jimdo.com", "jimdofree.com", "jimdosite.com", "wixsite.com", "wix.com", "wordpress.com", "fc2.com", "ameblo.jp", "ameba.jp", "amebaownd.com",
  "blogspot.com", "goo.ne.jp", "livedoor.jp", "livedoor.blog", "hatenablog.com", "hatenablog.jp", "note.com", "studio.site", "peraichi.com",
  "crayonsite.net", "crayonsite.com", "weebly.com", "strikingly.com", "google.com", "business.site", "square.site", "shopinfo.jp", "thebase.in",
  "base.shop", "stores.jp", "coocan.jp", "sakura.ne.jp", "xsrv.jp", "lolipop.jp", "main.jp", "chicappa.jp", "heteml.jp", "ocn.ne.jp", "nifty.com",
  "biglobe.ne.jp", "so-net.ne.jp", "plala.or.jp", "dion.ne.jp", "eonet.ne.jp", "yahoo.co.jp", "geocities.jp", "web.fc2.com",
];
export const SNS_DOMAINS = [
  "facebook.com", "instagram.com", "twitter.com", "x.com", "youtube.com", "line.me", "tiktok.com", "linkedin.com", "goo.gl", "bit.ly",
  "tabelog.com", "hotpepper.jp", "ekiten.jp", "itp.ne.jp", "mapion.co.jp", "navitime.co.jp", "baseconnect.in", "salesnow.jp", "houjin.info",
];
export const BLOCK_DOMAINS = [...JOB_DOMAINS, ...HOSTING_DOMAINS, ...SNS_DOMAINS];
// フリーメール・携帯のメール（新しいモデルだけで使う。段階2の除外リストには入れていない＝段階2の結果を変えないため）
export const FREE_MAIL_DOMAINS = [
  "gmail.com", "googlemail.com", "yahoo.co.jp", "yahoo.com", "ymail.ne.jp", "ybb.ne.jp", "hotmail.com", "hotmail.co.jp", "outlook.com", "outlook.jp", "live.jp", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "mail.com", "gmx.com", "protonmail.com", "proton.me", "zoho.com", "excite.co.jp", "infoseek.jp",
  "docomo.ne.jp", "ezweb.ne.jp", "au.com", "softbank.ne.jp", "i.softbank.jp", "disney.ne.jp", "ymobile.ne.jp", "y-mobile.ne.jp", "emobile.ne.jp", "willcom.com",
  "pdx.ne.jp", "mopera.net", "mineo.jp", "rakuten.jp", "zaq.ne.jp", "hi-ho.ne.jp", "odn.ne.jp", "tiki.ne.jp", "kcn.ne.jp", "163.com", "qq.com", "naver.com",
];
const setOf = (a) => new Set(a);
const S_JOB = setOf(JOB_DOMAINS), S_HOST = setOf(HOSTING_DOMAINS), S_SNS = setOf(SNS_DOMAINS), S_BLOCK = setOf(BLOCK_DOMAINS), S_FREE = setOf(FREE_MAIL_DOMAINS);
const inSet = (set, h) => { const s = String(h || ""); if (!s) return false; for (let i = -1; ; ) { if (set.has(s.slice(i + 1))) return true; i = s.indexOf(".", i + 1); if (i < 0) return false; } };
/** 除外リストのドメインか（そのドメインそのものか、その下のドメイン）。段階2と同じ答え */
export const blockedDomain = (h) => inSet(S_BLOCK, h);
/** 会社 URL からドメインだけを取り出す（www や http:// を落とす。読めなければ空）。段階2と同じ答え */
export function urlHost(v) {
  let s = String(v ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\d*\./, "");
  const h = s.split(/[/?#\s]/)[0].replace(/:\d+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : "";
}
// 2階層の国のドメイン（co.jp など）。この下の1つまでが「会社のドメイン」
const JP_SLD = new Set(["co", "or", "ne", "ac", "ad", "ed", "go", "gr", "lg"]);
const CC_SLD = new Set(["co", "com", "net", "org", "ac", "gov", "edu", "or", "ne"]);
/**
 * 会社 URL・メールアドレス・ホスト名を正規化する。
 * 返り値 { host（www を落とした名前）, domain（会社のドメイン＝登録の単位。recruit.example.co.jp → example.co.jp）, kind, usable }
 *   kind：corp（会社のドメイン）・free（フリーメール）・job（求人サイト）・hosting（貸しサーバ・ブログ）・sns（SNS・地図・口コミ）・""（読めない）
 *   usable：会社を見分ける鍵に使えるか（corp のときだけ）。貸しサーバの下のドメイン（xxx.wixsite.com）は会社の鍵にしない
 */
export function normDomain(v) {
  const t = nfkc(v).toLowerCase();
  const host = t.includes("@") && !/^[a-z][a-z0-9+.-]*:\/\//.test(t) ? urlHost(t.split("@").pop()) : urlHost(t);
  if (!host) return { host: "", domain: "", kind: "", usable: false };
  const p = host.split(".");
  let n = 2;
  if (p.length >= 3) {
    const tld = p[p.length - 1], sld = p[p.length - 2];
    if (tld === "jp" && sld === "lg" && p.length >= 4) n = 4;
    else if (tld === "jp" && JP_SLD.has(sld)) n = 3;
    else if (tld.length === 2 && tld !== "jp" && CC_SLD.has(sld)) n = 3;
  }
  const domain = p.slice(-n).join(".");
  const kind = inSet(S_FREE, host) ? "free" : inSet(S_JOB, host) ? "job" : inSet(S_HOST, host) ? "hosting" : inSet(S_SNS, host) ? "sns" : "corp";
  return { host, domain, kind, usable: kind === "corp" };
}

// ---------------------------------------------------------------------------
// 住所
// ---------------------------------------------------------------------------
/** 住所から都道府県・市区町村を切り出す（都道府県の取り方は mcseg.js の prefFromAddress・cityFromAddress の1か所）。分からなければ "" */
export function normAddress(raw) {
  const s = nfkc(raw);
  const pref = prefFromAddress(s);
  if (!pref) return { pref: "", city: "" };
  // 都道府県が書いてある住所は mcseg.js の cityFromAddress。都道府県を省いた住所（「大阪市北区…」）は、あちらだと市の字を落とすので、頭から市区町村を読む
  const stem = pref === "北海道" ? pref : pref.slice(0, -1);
  const flat = s.replace(/\s+/g, "");
  const prefWritten = s.includes(pref) || (flat.startsWith(stem) && !flat.startsWith(stem + "市"));   // 「東京千代田区」は都を省いただけ。「大阪市」「京都市」は市の名前
  if (prefWritten) { const pc = cityFromAddress(s, pref); return { pref, city: pc ? pc.slice(pref.length) : "" }; }
  const m = flat.match(/^(.{1,6}?郡.{1,6}?[町村]|.{1,8}?[市区町村])/);
  return { pref, city: m ? m[1] : "" };
}
/** 市区町村が同じか（「横浜市」と「横浜市中区」は同じとみなす。片方が空なら分からない＝null） */
export function sameCity(a, b) {
  const x = foldText(a), y = foldText(b);
  if (!x || !y) return null;
  return x.startsWith(y) || y.startsWith(x);
}

// オーナーに見せる1枚の要約（check=normalize の rules で返す。決まりを変えたらここも直す）
export const RULES_SUMMARY = [
  "会社名：全角半角・空白をそろえ（NFKC）、ひらがなはカタカナ、旧字体は新字体（髙→高・﨑→崎など約250字）、小さいかなは大きいかな（キャノン＝キヤノン）にして比べる。記号・空白・長音は比べるときだけ捨てる。",
  "法人格：株式会社・有限会社・合同会社・合資会社・合名会社・相互会社・医療法人（社団・財団）・社会福祉法人・学校法人・宗教法人・一般/公益社団・財団法人・NPO法人・独立行政法人・士業法人など35種。(株)・㈱・カブシキガイシャ・Co., Ltd. も同じに扱う。前株・後株を見分ける。株式会社と有限会社のように組が違う名前は、法人番号の突き合わせでは別の法人とみなす。",
  "付け足し：支店・支社・支部・営業所・工場・センター・病院・クリニック・園・店舗・部署・コース名など（かっこの中・空白のあと・後株のあと・区切りの無い「〇〇支店」）は社名から切り出して「事業所・部署」として別に持つ。旧社名・グループ名・読みがな・媒体名などのかっこの注記は外して残す。",
  "電話：数字だけにし（+81・0081 は 0 に）、内線（内線・ext・#）を切り出す。種類は固定（10けた・市外局番から都道府県）・フリーダイヤル（0120 は10けた・0800 は11けた）・ナビダイヤル（0570）・IP（050・11けた）・携帯（070/080/090・11けた）・海外。桁の合わないもの・見本の番号（03-1234-5678 など）は「誤り」として鍵にしない。先頭の0が落ちたもの（9けたの固定など）は0を補う。",
  "ドメイン：http・www・ポート・パスを外し、会社のドメインは登録の単位にそろえる（recruit.example.co.jp → example.co.jp）。フリーメール・携帯のメール（約45）、求人サイト・貸しサーバ・SNS・地図・口コミ（今の除外リスト110）は会社の鍵にしない。",
  "住所：都道府県（「東京」のように都道府県を省いた書き方・大きな市の名前からも）と市区町村を切り出す。",
];
