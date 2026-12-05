// SF 立ち上げ：リード元と業種を SF の選択肢に寄せる決まりの確かめ（2026-12-02 オーナー決定・Item 12）。使い方：node dev/mcleadsrc_check.mjs
//   見ること：BALES のリードごとのリード元が SF の選択肢に寄る／寄らない・空は「アウトバウンド」／CSV・DOC はリストのリード元、無ければ「アウトバウンド」／
//   BALES の業種のタグ「【0831】大分類(小分類)」が、SF に入っている全角の値（選択肢に無い値も書けるとき）か、いま選べる選択肢1つに寄る／
//   1つに決まらない小分類は要確認に残る／実行は夜の窓（21時〜朝7時）だけ
// DB も通信も使わない（本番の SF で 12/2 に確かめた実際の値を見本に使う）
import assert from "node:assert/strict";
import { launchSource, resolveSource, sourceIndex, sourceSummary, balesSourceWords, isBlankSource, DEFAULT_SOURCE, SRC_BY } from "../server/mcleadsrc.js";
import { pickIndustry, balesCat, balesCatValue, BALES_CATS, WORD_TO_CAT, WORD_CLASH, wordCat, wordKey, asIsIndustry, isBlankIndustry, industrySummary, IND_HOW, AS_IS_MAX } from "../server/mcindustry.js";
import { nightWindowOpen } from "../server/mcsfjob.js";
import { planCsv } from "../server/mcmql.js";

let n = 0; const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

// SF のリード元（本番の Mochica リードに入っている主な値）
const SOURCES = ["アウトバウンド", "soraプロジェクト", "失注リサイクル", "Sitoke", "ListA", "HR-EXPO", "BPOアウトバウンド", "Mochicaサイト", "新卒研修", "HR-EXPO東京20250625", "CRM", "KIJI",
  "RIハウスリード", "HR EXPO 東京_20230510", "HRオンライン展示会", "新卒WATCH", "Hrog", "DXPO", "Google Natural Search", "Website", "HR-NOTE", "BOXIL EXPO", "過去ユーザー", "日本の人事部",
  "不明", "その他", "九州EXPO", "BOXIL", "＠人事", "Bing Natural Search", "アウトバウンド(内定者)", "電話問い合わせ"];
const IDX = sourceIndex(new Set(SOURCES));
const src = (x) => launchSource(x, IDX);
const bales = (d, more = {}) => src({ src: "bales", data: d, ...more });

t("BALES のリード元が SF の選択肢と同じ言葉なら、それを使う（リストにリード元が無くても作れる）", () => {
  const r = bales({ "leadSources.0.name": "失注リサイクル" });
  assert.deepEqual([r.v, r.by, r.how, r.ok], ["失注リサイクル", "bales", "同じ言葉", true]);
  assert.equal(bales({ "leadSources.0.name": "KIJI" }, { listSource: "アウトバウンド" }).v, "KIJI", "リストの元より、リードごとの元が先");
});
t("書き方の違いだけ（大文字小文字・全角半角・空白・ハイフン・かっこ）は SF の書き方にそろえる", () => {
  assert.equal(bales({ "leadSources.0.name": "HRog" }).v, "Hrog");
  assert.equal(bales({ "leadSources.0.name": "ＨＲ－ＥＸＰＯ" }).v, "HR-EXPO");
  assert.equal(bales({ "leadSources.0.name": "HR EXPO" }).v, "HR-EXPO");
  assert.equal(bales({ "leadSources.0.name": "アウトバウンド（内定者）" }).v, "アウトバウンド(内定者)");
  assert.equal(bales({ "leadSources.0.name": " google natural search " }).v, "Google Natural Search");
  assert.equal(bales({ "leadSources.0.name": "@人事" }).v, "＠人事");
  assert.equal(bales({ "leadSources.0.name": "HRog" }).how, "書き方をそろえた");
});
t("よくある別名は SF の選択肢に寄せる。SF の言葉を含むときは、いちばん長いもの1つに寄せる", () => {
  for (const [w, v] of [["テレアポ", "アウトバウンド"], ["過去失注", "失注リサイクル"], ["フロッグ", "Hrog"], ["自然検索", "Google Natural Search"], ["解約ユーザー", "過去ユーザー"], ["ボクシル", "BOXIL"]])
    assert.deepEqual([bales({ "leadSources.0.name": w }).v, bales({ "leadSources.0.name": w }).how], [v, "別名"], w);
  assert.equal(bales({ "leadSources.0.name": "BPOアウトバウンド2025" }).v, "BPOアウトバウンド");   // 「アウトバウンド」も含むが、長いほう
  assert.equal(bales({ "leadSources.0.name": "Sitoke 11月分" }).v, "Sitoke");
  assert.equal(bales({ "leadSources.0.name": "sora" }).v, "soraプロジェクト");                      // SF の選択肢の中に1つだけ含まれる
  //   2つ以上の選択肢に含まれる言葉（EXPO）は決められない → アウトバウンド
  assert.deepEqual([bales({ "leadSources.0.name": "EXPO" }).v, bales({ "leadSources.0.name": "EXPO" }).by], ["アウトバウンド", "default_unmapped"]);
});
t("BALES のリード元が SF の選択肢に寄せられないとき・空のときは「アウトバウンド」", () => {
  const a = bales({ "leadSources.0.name": "どこにも無い展示会" });
  assert.deepEqual([a.v, a.by, a.raw, a.ok], ["アウトバウンド", "default_unmapped", "どこにも無い展示会", true]);
  const b = bales({ companyName: "株式会社 空" });
  assert.deepEqual([b.v, b.by, b.raw, b.ok], ["アウトバウンド", "default_empty", "", true]);
  //   「不明」「Bales（ソースなし）」は空と同じ（SF の「不明」は実績ゼロ帯なので、わざわざ寄せない）
  assert.equal(bales({ "leadSources.0.name": "不明" }).by, "default_empty");
  assert.equal(bales({}, { seg: { source: "Bales（ソースなし）" } }).by, "default_empty");
  assert.ok(isBlankSource("（なし）") && isBlankSource("なし") && isBlankSource(" 未設定 ") && !isBlankSource("その他"));
});
t("BALES：リード元が2つ以上あれば、寄せられる最初のもの。行に無ければ 取り込みに付けた元 → リストに付けた元 → アウトバウンド", () => {
  assert.equal(bales({ "leadSources.0.name": "謎の元", "leadSources.1.name": "Sitoke" }).v, "Sitoke");
  assert.equal(bales({ leadSource: "KIJI" }).v, "KIJI", "SF レポートから入れた行の leadSource");
  assert.deepEqual(balesSourceWords({ "leadSources.0.name": "A", "leadSources.1.name": "a", leadSource: "B" }, { "leadSources.0.name": "C" }), ["A", "B", "C"]);
  const a = bales({}, { balesListSource: "KIJI", listSource: "失注リサイクル" }); assert.deepEqual([a.v, a.by], ["KIJI", "bales_list"]);
  const b = bales({}, { balesListSource: "12月の取り込み", listSource: "失注リサイクル" }); assert.deepEqual([b.v, b.by], ["失注リサイクル", "list"]);
  //   BALES はリストに付けた元が SF に無くても止めない（アウトバウンドで作る）
  const c = bales({}, { listSource: "社内の呼び名" }); assert.deepEqual([c.v, c.by, c.ok], ["アウトバウンド", "default_unmapped", true]);
  //   MOCHICALL に持っている写し（data2）と seg のリード元も見る
  assert.equal(src({ src: "bales", data: {}, data2: { "leadSources.0.name": "CRM" } }).v, "CRM");
  assert.equal(src({ src: "bales", data: {}, seg: { source: "ListA" } }).v, "ListA");
});
t("CSV・DOC：これまでどおりリードの列 → リストのリード元。どちらも無ければ「アウトバウンド」。リストの元が SF に無いときだけ作らない", () => {
  const a = src({ src: "csv", seg: { source: "CSV 取り込み" }, listSource: "失注リサイクル" }); assert.deepEqual([a.v, a.by], ["失注リサイクル", "list"]);
  const b = src({ src: "csv", seg: { source: "CSV 取り込み" } }); assert.deepEqual([b.v, b.by, b.ok], ["アウトバウンド", "default_empty", true]);
  const c = src({ src: "doc", seg: { source: "DOC（ソースなし）" }, listSource: "" }); assert.deepEqual([c.v, c.by], ["アウトバウンド", "default_empty"]);
  const d = src({ src: "csv", seg: { source: "HR-EXPO" }, listSource: "アウトバウンド" }); assert.deepEqual([d.v, d.by], ["HR-EXPO", "lead"]);
  const e = src({ src: "csv", seg: { source: "CSV 取り込み" }, listSource: "社内の呼び名" }); assert.deepEqual([e.by, e.ok, e.v], ["bad_list", false, "社内の呼び名"]);
  //   CSV の列の言葉が SF に無いときは、リストの元へ（無ければアウトバウンド）
  const f = src({ src: "csv", seg: { source: "謎の列の値" } }); assert.deepEqual([f.v, f.by], ["アウトバウンド", "default_unmapped"]);
  //   BALES のリードごとの列（leadSources）は、CSV では見ない
  assert.equal(src({ src: "csv", data: { "leadSources.0.name": "KIJI" }, seg: { source: "CSV 取り込み" } }).by, "default_empty");
});
t("SF の選択肢に「アウトバウンド」が無ければ作らない。選択肢を読めなかったときは言葉をそのまま（前と同じ）", () => {
  const idx = sourceIndex(new Set(["Sitoke"]));
  const a = launchSource({ src: "bales", data: {} }, idx); assert.deepEqual([a.by, a.ok], ["bad_default", false]);
  const b = launchSource({ src: "bales", data: { "leadSources.0.name": "なんでも" } }, null); assert.deepEqual([b.v, b.by, b.ok], ["なんでも", "bales", true]);
  assert.equal(launchSource({ src: "csv", seg: { source: "CSV 取り込み" } }, null).v, DEFAULT_SOURCE);
  assert.equal(resolveSource("", IDX), null); assert.equal(sourceIndex(null), null);
});
t("試しのまとめ：BALES から決めた件数・アウトバウンドにした件数・決め方ごとの見本・寄せられなかった言葉", () => {
  const rows = [
    { company: "A", list: "L", srcBy: "bales", srcRaw: "HRog", srcHow: "書き方をそろえた", fields: { LeadSource: "Hrog" } },
    { company: "B", list: "L", srcBy: "bales_list", srcRaw: "KIJI", fields: { LeadSource: "KIJI" } },
    { company: "C", list: "L", srcBy: "default_unmapped", srcRaw: "謎", fields: { LeadSource: "アウトバウンド" } },
    { company: "D", list: "L", srcBy: "default_unmapped", srcRaw: "謎", fields: { LeadSource: "アウトバウンド" } },
    { company: "E", list: "L", srcBy: "default_empty", srcRaw: "", fields: { LeadSource: "アウトバウンド" } },
    { company: "F", list: "L", srcBy: "list", srcRaw: "失注リサイクル", fields: { LeadSource: "失注リサイクル" } },
    { company: "G", list: "L" },   // リード元を決めていない行（結びつける など）は数えない
  ];
  const s = sourceSummary(rows);
  assert.deepEqual([s.total, s.bales, s.list, s.outbound, s.outboundUnmapped, s.outboundEmpty], [6, 2, 1, 3, 2, 1]);
  assert.deepEqual(s.unmapped, [{ word: "謎", n: 2 }]);
  assert.deepEqual(s.samples.bales[0], { company: "A", list: "L", raw: "HRog", source: "Hrog", how: "書き方をそろえた" });
  assert.equal(s.labels.default_empty, SRC_BY.default_empty);
  const csv = planCsv([{ id: 1, list: "L", src: "bales", company: "A", action: "create", why: "x", fields: { LeadSource: "Hrog" }, srcBy: "bales", srcRaw: "HRog", indBy: "同じ言葉", word: "製造" }]);
  assert.ok(csv.includes("リード元の決め方") && csv.includes(SRC_BY.bales) && csv.includes("HRog"));
});

// ---- 業種 ----
// 本番の試し（12/1 3:42）で「業種が決まらない」になった BALES の言葉 28種類（半角のかっこ）
const TRIAL_WORDS = ["【0831】メーカー(建設・設備関連)", "【0831】サービス・インフラ(福祉サービス)", "【0831】商社(商社)", "【0831】メーカー(食品)", "【0831】官公庁・公社・団体(官公庁・公社・団体)",
  "【0831】メーカー(住宅・インテリア)", "【0831】広告・出版・マスコミ(マスコミ(放送・新聞))", "【0831】メーカー(その他メーカー・製造関連)", "【0831】サービス・インフラ(医療機関・調剤薬局)", "【0831】流通・小売(専門店)",
  "【0831】メーカー(自動車・輸送用機器)", "【0831】ソフトウエア・通信(ソフトウエア・情報処理・ネット関連)", "【0831】流通・小売(百貨店・スーパー・コンビニ)", "【0831】サービス・インフラ(専門・その他サービス)", "【0831】メーカー(鉄鋼・金属・鉱業)",
  "【0831】サービス・インフラ(人材サービス(派遣・紹介))", "【0831】金融(クレジット・信販・リース・その他金融)", "【0831】メーカー(プラント・エンジニアリング・環境)", "【0831】サービス・インフラ(陸運・海運・物流)", "【0831】サービス・インフラ(鉄道・航空・道路)",
  "【0831】メーカー(化学・石油)", "【0831】ソフトウエア・通信(ゲームソフト)", "【0831】サービス・インフラ(フィットネスクラブ・エステ・理美容)", "【0831】サービス・インフラ(コンサルティング・シンクタンク・調査)", "【0831】サービス・インフラ(ホテル・旅行)",
  "【0831】サービス・インフラ(レストラン・給食・フードサービス)", "【0831】メーカー(機械)", "【0831】メーカー(農林・水産)"];
// SF のいま選べる業種の見本：日本標準産業分類の中分類の名前（試しの「候補」に出た書き方＝全角のかっこ・コンマ）＋会社で足した大きな区分
const JSIC = ["農業", "林業", "漁業（水産養殖業を除く）", "水産養殖業", "鉱業，採石業，砂利採取業", "総合工事業", "職別工事業（設備工事業を除く）", "設備工事業", "食料品製造業", "飲料・たばこ・飼料製造業", "繊維工業",
  "木材・木製品製造業（家具を除く）", "家具・装備品製造業", "パルプ・紙・紙加工品製造業", "印刷・同関連業", "化学工業", "石油製品・石炭製品製造業", "ゴム製品製造業", "窯業・土石製品製造業", "鉄鋼業", "非鉄金属製造業", "金属製品製造業",
  "はん用機械器具製造業", "生産用機械器具製造業", "業務用機械器具製造業", "電子部品・デバイス・電子回路製造業", "電気機械器具製造業", "情報通信機械器具製造業", "輸送用機械器具製造業", "その他の製造業", "電気業", "ガス業",
  "通信業", "放送業", "情報サービス業", "インターネット附随サービス業", "映像・音声・文字情報制作業", "鉄道業", "道路旅客運送業", "道路貨物運送業", "水運業", "航空運輸業", "倉庫業", "運輸に附帯するサービス業",
  "各種商品卸売業", "繊維・衣服等卸売業", "飲食料品卸売業", "建築材料，鉱物・金属材料等卸売業", "機械器具卸売業", "その他の卸売業", "各種商品小売業", "飲食料品小売業", "その他の小売業", "銀行業", "協同組織金融業",
  "貸金業，クレジットカード業等非預金信用機関", "金融商品取引業，商品先物取引業", "保険業（保険媒介代理業，保険サービス業を含む）", "不動産取引業", "不動産賃貸業・管理業", "物品賃貸業", "学術・開発研究機関",
  "専門サービス業（他に分類されないもの）", "広告業", "技術サービス業（他に分類されないもの）", "宿泊業", "飲食店", "持ち帰り・配達飲食サービス業", "洗濯・理容・美容・浴場業", "その他の生活関連サービス業", "娯楽業",
  "学校教育", "その他の教育，学習支援業", "医療業", "社会保険・社会福祉・介護事業", "職業紹介・労働者派遣業", "その他の事業サービス業", "政治・経済・文化団体", "その他のサービス業", "外国公務", "国家公務", "地方公務"];
const CUSTOM = ["不動産・建設・設備", "介護・保育・医療法人等", "公共インフラ・エネルギー・環境", "コンサルティング"];
const opts = (a) => a.map((value) => ({ value, label: value }));
const OPTS = opts([...JSIC, ...CUSTOM]);
const ind = (word, o = {}, fixes = {}, more = {}) => pickIndustry(o.opts || OPTS, { id: 1, words: [word], company: "", ...more }, fixes, { restricted: o.restricted });

t("試しで決まらなかった 28種類は、全部「【0831】大分類(小分類)」の形として読める（半角・全角のかっこ、印の有る無しを問わない）", () => {
  for (const w of TRIAL_WORDS) { const b = balesCat(w); assert.ok(b && b.known, w); }
  assert.equal(BALES_CATS.length, 48);
  assert.equal(new Set(BALES_CATS.map(([a, b]) => balesCatValue(a, b))).size, 48);
  assert.equal(balesCat("【0831】メーカー（建設・設備関連）").minor, "建設・設備関連");
  assert.equal(balesCat("メーカー(食品)").minor, "食品");
  assert.equal(balesCat("【1130】サービス・インフラ（人材サービス（派遣・紹介））").e.sf, "【0831】サービス・インフラ（人材サービス（派遣・紹介））");
  assert.equal(balesCat("製造業"), null); assert.equal(balesCat(""), null);
  assert.deepEqual([balesCat("メーカー(半導体)").known, balesCat("メーカー(半導体)").minor], [false, "半導体"]);
});
t("SF の業種が「選択肢に無い値も書ける」項目なら、SF に入っている全角の値をそのまま書く（28種類すべて決まる）", () => {
  for (const w of TRIAL_WORDS) {
    const r = ind(w, { restricted: false });
    assert.ok(r.value.startsWith("【0831】") && r.value.includes("（") && !/[()]/.test(r.value), `${w} → ${JSON.stringify(r)}`);
    assert.match(r.by, /^SF に入っている値/);
  }
  assert.equal(ind("【0831】メーカー(建設・設備関連)", { restricted: false }).value, "【0831】メーカー（建設・設備関連）");
  assert.equal(ind("【0831】広告・出版・マスコミ(マスコミ(放送・新聞))", { restricted: false }).value, "【0831】広告・出版・マスコミ（マスコミ（放送・新聞））");
  //   いま選べる選択肢に同じ言葉があれば、そちらが先（書き方は SF の選択肢のまま）
  const o2 = opts([...JSIC, "【0831】メーカー（食品）"]);
  assert.deepEqual([ind("【0831】メーカー(食品)", { opts: o2, restricted: true }).value, ind("【0831】メーカー(食品)", { opts: o2, restricted: true }).by], ["【0831】メーカー（食品）", "同じ言葉"]);
});
t("SF の業種が「選択肢の値しか書けない」項目（分からないときも）なら、小分類の言葉で、いま選べる選択肢1つに寄せる", () => {
  const want = { "【0831】メーカー(建設・設備関連)": "不動産・建設・設備", "【0831】メーカー(住宅・インテリア)": "不動産・建設・設備", "【0831】サービス・インフラ(福祉サービス)": "社会保険・社会福祉・介護事業",
    "【0831】商社(商社)": "各種商品卸売業", "【0831】メーカー(食品)": "食料品製造業", "【0831】メーカー(その他メーカー・製造関連)": "その他の製造業", "【0831】サービス・インフラ(医療機関・調剤薬局)": "医療業",
    "【0831】流通・小売(専門店)": "その他の小売業", "【0831】メーカー(自動車・輸送用機器)": "輸送用機械器具製造業", "【0831】ソフトウエア・通信(ソフトウエア・情報処理・ネット関連)": "情報サービス業",
    "【0831】流通・小売(百貨店・スーパー・コンビニ)": "各種商品小売業", "【0831】サービス・インフラ(人材サービス(派遣・紹介))": "職業紹介・労働者派遣業",
    "【0831】金融(クレジット・信販・リース・その他金融)": "貸金業，クレジットカード業等非預金信用機関", "【0831】メーカー(プラント・エンジニアリング・環境)": "技術サービス業（他に分類されないもの）",
    "【0831】サービス・インフラ(陸運・海運・物流)": "道路貨物運送業", "【0831】メーカー(化学・石油)": "化学工業", "【0831】ソフトウエア・通信(ゲームソフト)": "情報サービス業",
    "【0831】サービス・インフラ(フィットネスクラブ・エステ・理美容)": "洗濯・理容・美容・浴場業", "【0831】サービス・インフラ(コンサルティング・シンクタンク・調査)": "コンサルティング",
    "【0831】サービス・インフラ(ホテル・旅行)": "宿泊業", "【0831】サービス・インフラ(レストラン・給食・フードサービス)": "飲食店", "【0831】メーカー(機械)": "生産用機械器具製造業",
    "【0831】広告・出版・マスコミ(マスコミ(放送・新聞))": "放送業" };
  for (const [w, v] of Object.entries(want)) for (const restricted of [true, undefined]) {
    const r = ind(w, { restricted }); assert.equal(r.value, v, `${w} → ${JSON.stringify(r)}`); assert.match(r.by, /^決まり（小分類「/);
  }
  //   会社で足した大きな区分が無い SF では、次の寄せ先へ
  const plain = opts(JSIC);
  assert.equal(ind("【0831】サービス・インフラ(コンサルティング・シンクタンク・調査)", { opts: plain }).value, "専門サービス業（他に分類されないもの）");
  assert.equal(ind("【0831】サービス・インフラ(不動産)", { opts: plain }).value, "不動産取引業");
  //   寄せ先が1つも無い SF（選択肢の名前が違う）では決めない
  assert.equal(ind("【0831】メーカー(食品)", { opts: opts(["製造", "IT・通信"]) }).value, "製造", "前からの決まり（業界 → 選択肢1つ）は残る");
});
t("小分類が2つ以上の業種にまたがるもの（5種類）は決めずに要確認へ。候補は SF にあるものだけ出す", () => {
  const amb = ["【0831】官公庁・公社・団体(官公庁・公社・団体)", "【0831】サービス・インフラ(専門・その他サービス)", "【0831】メーカー(鉄鋼・金属・鉱業)", "【0831】サービス・インフラ(鉄道・航空・道路)", "【0831】メーカー(農林・水産)"];
  for (const w of amb) { const r = ind(w); assert.equal(r.value, "", w); assert.ok(r.cands.length >= 2 && r.cands.every((c) => OPTS.some((o) => o.value === c)), `${w} → ${JSON.stringify(r)}`); assert.match(r.why, /1つに決められない/); }
  assert.deepEqual(ind("【0831】メーカー(鉄鋼・金属・鉱業)").cands, ["金属製品製造業", "鉄鋼業", "非鉄金属製造業", "鉱業，採石業，砂利採取業"]);
  //   試しの 28種類のうち、決まる 23・要確認 5
  const got = TRIAL_WORDS.map((w) => ind(w).value); assert.equal(got.filter(Boolean).length, 23); assert.equal(got.filter((v) => !v).length, 5);
  //   建設・設備関連：会社で足した区分が無ければ、工事業3つのどれかは決められないので要確認
  const r = ind("【0831】メーカー(建設・設備関連)", { opts: opts(JSIC) }); assert.equal(r.value, ""); assert.deepEqual(r.cands, ["総合工事業", "設備工事業", "職別工事業（設備工事業を除く）"]);
});
t("人が決めたもの・同じ言葉が先。表に無い小分類は、小分類 → 大分類の順に業界を見る。言葉が空なら会社名から", () => {
  const fixes = { words: new Map([["【0831】メーカー(食品)", "飲料・たばこ・飼料製造業"]]), leads: new Map() };
  assert.equal(ind("【0831】メーカー(食品)", {}, fixes).value, "飲料・たばこ・飼料製造業");
  assert.equal(ind("【0831】メーカー(食品)", { restricted: false }, fixes).by, "人が決めた（「【0831】メーカー(食品)」）");
  assert.equal(ind("情報サービス業").by, "同じ言葉");
  //   表に無い小分類：選択肢の値しか書けない項目では、業界の見立てで今の選択肢へ。書ける項目では、BALES の言葉をそのまま書く（2026-12-05）
  const u = ind("【0831】サービス・インフラ(保育園)", { restricted: true, opts: opts(["製造", "医療・福祉", "IT・通信"]) }); assert.deepEqual([u.value, u.by], ["医療・福祉", "決まり（医療，福祉）"]);
  const u2 = ind("【0831】サービス・インフラ(保育園)", { restricted: false, opts: opts(["製造", "医療・福祉", "IT・通信"]) }); assert.deepEqual([u2.value, u2.how], ["【0831】サービス・インフラ(保育園)", "asis"]);
  assert.equal(ind("", { opts: opts(["製造", "IT・通信"]) }, {}, { company: "山田製作所" }).value, "製造");
  assert.equal(ind("", {}, {}, { company: "株式会社 なにか" }).value, "");
  assert.equal(pickIndustry([], { words: ["【0831】メーカー(食品)"] }, {}, { restricted: false }).value, "", "SF の選択肢を読めないときは決めない");
});

// ---- 業種：SF に多い値へ寄せる・そのまま書く・空は作らない（2026-12-05 オーナー決定） ----
const V = (major, minor) => balesCatValue(major, minor);
const open = (word, more = {}, fixes = {}) => ind(word, { restricted: false }, fixes, more);
t("寄せる：日本標準産業分類の名前・よくある言い方は、SF に多い【0831】の値1つになる（本番の試しで多かった言葉）", () => {
  const want = { "老人福祉・介護事業": V("サービス・インフラ", "福祉サービス"), "児童福祉事業": V("サービス・インフラ", "福祉サービス"), "障害者福祉事業": V("サービス・インフラ", "福祉サービス"),
    "介護・福祉サービス": V("サービス・インフラ", "福祉サービス"), "病院": V("サービス・インフラ", "医療機関・調剤薬局"), "病院・医療": V("サービス・インフラ", "医療機関・調剤薬局"), "一般診療所": V("サービス・インフラ", "医療機関・調剤薬局"),
    "建設業": V("メーカー", "建設・設備関連"), "建設": V("メーカー", "建設・設備関連"), "一般土木建築工事業": V("メーカー", "建設・設備関連"), "食品": V("メーカー", "食品"), "パン・菓子製造業": V("メーカー", "食品"),
    "教育,学習支援業": V("サービス・インフラ", "教育"), "旅館,ホテル": V("サービス・インフラ", "ホテル・旅行"), "一般貨物自動車運送業": V("サービス・インフラ", "陸運・海運・物流"),
    "自動車・同附属品製造業": V("メーカー", "自動車・輸送用機器"), "財団法人・社団法人・宗教法人": V("官公庁・公社・団体", "官公庁・公社・団体"), "その他サービス": V("サービス・インフラ", "専門・その他サービス"),
    "警備業": V("サービス・インフラ", "専門・その他サービス"), "人材派遣・人材紹介": V("サービス・インフラ", "人材サービス（派遣・紹介）"), "各種食料品小売業": V("流通・小売", "百貨店・スーパー・コンビニ"),
    "燃料小売業": V("流通・小売", "専門店"), "信用金庫・労働金庫・信用組合": V("金融", "信金・労金・信組"), "損害保険": V("金融", "生保・損保"), "放送": V("広告・出版・マスコミ", "マスコミ（放送・新聞）"),
    "広告": V("広告・出版・マスコミ", "マスコミ（出版・広告）"), "電気・ガス・熱供給・水道業": V("サービス・インフラ", "電力・ガス・エネルギー"), "インターネット関連": V("ソフトウエア・通信", "ソフトウエア・情報処理・ネット関連") };
  for (const [w, v] of Object.entries(want)) { const r = open(w); assert.deepEqual([r.value, r.how, r.word], [v, "mapped", w], `${w} → ${JSON.stringify(r)}`); assert.match(r.by, /^対応表/); }
  //   寄せる先は、SF のリードに実際に入っている【0831】の値（全角のかっこ）だけ。表に書き間違い（同じ言葉が2つの値にある・無い小分類）は無い
  const sfValues = new Set(BALES_CATS.map(([a, b]) => balesCatValue(a, b)));
  for (const [minor, ws] of WORD_TO_CAT) for (const w of ws.split(/\s+/)) { const e = wordCat(w); assert.ok(e && sfValues.has(e.sf) && e.minor === minor, `${minor}：${w}`); assert.ok(!/[()]/.test(e.sf)); }
  assert.deepEqual(WORD_CLASH, []);
  //   【0831】の小分類の名前だけの言葉も、その値へ
  assert.equal(open("福祉サービス").value, V("サービス・インフラ", "福祉サービス")); assert.equal(open("農林・水産").value, V("メーカー", "農林・水産"));
});
t("寄せる：後ろの「(…)」を取った言葉でも探す（求人サイトの言い方・「…を除く」）。頭の分類の記号は外す", () => {
  for (const w of ["商社(食品・農林・水産)", "商社(自動車関連・輸送用機器)", "商社(複合)", "総合商社・専門商社・卸売"]) assert.equal(open(w).value, V("商社", "商社"), w);
  assert.equal(open("陸運(貨物・バス・タクシー)").value, V("サービス・インフラ", "陸運・海運・物流"));
  assert.equal(open("専門店(自動車販売・自動車関連)").value, V("流通・小売", "専門店"));
  assert.equal(open("倉庫業(冷蔵倉庫業を除く)").value, V("サービス・インフラ", "陸運・海運・物流"));
  assert.equal(open("食堂,レストラン(専門料理店を除く)").value, V("サービス・インフラ", "レストラン・給食・フードサービス"));
  assert.equal(open("不動産(管理)").value, V("サービス・インフラ", "不動産")); assert.equal(open("住宅(リフォーム)").value, V("メーカー", "住宅・インテリア"));
  assert.equal(open("S5 公務").value, V("官公庁・公社・団体", "官公庁・公社・団体")); assert.equal(wordKey("L7 学術研究・専門"), "学術研究専門");
  //   手前の言葉が表に無ければ寄せない（「サービス業」「製造業」は1つに決められない）
  assert.equal(open("サービス業(他に分類されないもの)").how, "asis"); assert.equal(open("製造業(食料品を除く)").how, "asis"); assert.equal(open("メーカー(半導体)").how, "asis");
});
t("全角半角・かっこ・空白・区切り（, 、 ・ ／）のゆれは、そろえてから比べる", () => {
  const fukushi = V("サービス・インフラ", "福祉サービス");
  for (const w of ["老人福祉・介護事業", "老人福祉･介護事業", " 老人福祉・介護事業 ", "老人福祉 ・ 介護事業", "老人福祉、介護事業", "老人福祉／介護事業", "【0831】老人福祉・介護事業"]) assert.equal(open(w).value, fukushi, JSON.stringify(w));
  const kyoiku = V("サービス・インフラ", "教育");
  for (const w of ["教育,学習支援業", "教育，学習支援業", "教育、学習支援業", "教育・学習支援業", "教育　学習支援業"]) assert.equal(open(w).value, kyoiku, JSON.stringify(w));
  assert.equal(open("ＩＴ").value, V("ソフトウエア・通信", "ソフトウエア・情報処理・ネット関連")); assert.equal(open("it").value, open("IT").value);
  assert.equal(open("サービス（その他）").value, V("サービス・インフラ", "専門・その他サービス")); assert.equal(open("サービス(その他)").value, open("サービス（その他）").value);
  assert.equal(open("商社（食品・農林・水産）").value, V("商社", "商社"));
  //   BALES のタグは半角・全角のかっこのどちらでも、SF の全角の値に
  assert.equal(open("【0831】メーカー(食品)").value, V("メーカー", "食品")); assert.equal(open("【0831】メーカー（食品）").value, V("メーカー", "食品")); assert.equal(open("【0831】メーカー(食品)").how, "mapped");
});
t("そのまま書く：2つ以上の値にまたがって1つに決められない言葉・表に無い言葉は、BALES の言葉をそのまま書く", () => {
  for (const w of ["医療,福祉", "医療・福祉", "医療、福祉", "製造業", "製造", "サービス業", "サービス業(他に分類されないもの)", "情報通信", "情報通信業", "宿泊業,飲食サービス業", "卸売業,小売業", "商業(卸売業、小売業)",
    "運輸業,郵便業", "L7 学術研究・専門", "生活関連サービス業,娯楽業", "農業協同組合(JA金融機関含む)", "複合サービス事業", "幼保連携型認定こども園", "メーカー", "小売業", "機械操作", "よろず屋"]) {
    const r = open(w); assert.deepEqual([r.value, r.how, r.word], [w, "asis", w], `${w} → ${JSON.stringify(r)}`); assert.match(r.by, /^そのまま書いた/);
  }
  //   そのまま書くときは、前後の空白だけ取る（言葉は変えない）。会社名から業界を見立てて別の値にはしない
  assert.equal(open("  医療,福祉  ").value, "医療,福祉");
  assert.equal(open("よろず屋", { company: "山田製作所", biz: "金属部品の製造" }).value, "よろず屋");
  //   長い文・URL・HTML は業種ではないので書かない（要確認に残して人が選ぶ）
  const long = "当社は創業以来、地域のみなさまに寄り添う総合サービスを、関東を中心に幅広く展開しております";
  assert.ok(long.length > AS_IS_MAX); assert.deepEqual([open(long).value, open(long).how], ["", "undecided"]); assert.match(open(long).why, /そのまま書けない/);
  //   事業内容の文から取った言葉（業種として書かれていない）は、そのままは書かない。表で寄るなら寄せる・ほかに業種の言葉が無ければ空と同じ
  const nb = (words, noAsIs) => pickIndustry(OPTS, { id: 1, words, company: "" }, {}, { restricted: false, noAsIs });
  assert.deepEqual([nb(["求人広告の企画と販売"], ["求人広告の企画と販売"]).value, nb(["求人広告の企画と販売"], ["求人広告の企画と販売"]).how], ["", "empty"]);
  assert.equal(nb(["病院"], ["病院"]).value, V("サービス・インフラ", "医療機関・調剤薬局")); assert.equal(nb(["求人広告の企画と販売", "よろず屋"], ["求人広告の企画と販売"]).value, "よろず屋");
  assert.equal(asIsIndustry("https://example.com/about"), ""); assert.equal(asIsIndustry("<b>製造</b>"), ""); assert.equal(asIsIndustry("金属部品を作っています。"), ""); assert.equal(asIsIndustry("金属 　部品"), "金属 部品");
});
t("空は作らない：業種の言葉が無い・「不明」「-」などは、会社名から見立てずに「空なので作らない」", () => {
  for (const w of ["", "   ", "不明", "-", "ー", "なし", "未設定", "N/A", "null"]) {
    const r = open(w, { company: "山田製作所", biz: "金属部品の製造" }); assert.deepEqual([r.value, r.how, r.why], ["", "empty", "業種が空なので作らない"], JSON.stringify(w));
  }
  assert.ok(isBlankIndustry("　") && isBlankIndustry("不明") && !isBlankIndustry("その他") && !isBlankIndustry("製造"));
  //   2つ目の言葉があれば、それで決める（1つ目が空・「不明」でも）
  const r = pickIndustry(OPTS, { id: 1, words: ["不明", "", "病院"], company: "" }, {}, { restricted: false }); assert.deepEqual([r.value, r.word], [V("サービス・インフラ", "医療機関・調剤薬局"), "病院"]);
  //   人がこのリードに決めたものは、空でも作れる
  const f = { words: new Map(), leads: new Map([[1, "医療業"]]) }; assert.deepEqual([open("", {}, f).value, open("", {}, f).how], ["医療業", "mapped"]);
});
t("決める順：人が決めた → SF の選択肢と同じ言葉 → BALES のタグ → 対応表 → そのまま。選択肢の値しか書けない SF では、これまでどおり（そのままは書かない）", () => {
  assert.deepEqual([open("医療業").value, open("医療業").by], ["医療業", "同じ言葉"]);                                  // SF の選択肢にある言葉は、そのまま選択肢の値
  const fx = { words: new Map([["建設業", "総合工事業"]]), leads: new Map() }; assert.equal(open("建設業", {}, fx).value, "総合工事業");
  for (const restricted of [true, undefined]) {
    const a = ind("老人福祉・介護事業", { restricted }); assert.notEqual(a.how, "asis"); assert.ok(!String(a.value).startsWith("【0831】"), JSON.stringify(a));
    const b = ind("よろず屋", { restricted }); assert.deepEqual([b.value, b.how], ["", "undecided"]);
    assert.equal(ind("", { restricted, opts: opts(["製造", "IT・通信"]) }, {}, { company: "山田製作所" }).value, "製造", "選択肢の値しか書けない SF では、空のときの会社名からの見立てを残す");
  }
});
t("試しのまとめ：寄せた・そのまま書いた・空なので作らない の件数と、言葉 → 書く値の見本（多い順に20種類）", () => {
  const mk = (word, n) => Array.from({ length: n }, (_, i) => { const r = open(word); return { id: i, company: "X", action: r.value ? "create" : "need_industry", word: r.word || word, indHow: r.how, fields: r.value ? { Industry: r.value } : {} }; });
  const rows = [...mk("病院", 5), ...mk("老人福祉・介護事業", 9), ...mk("医療,福祉", 7), ...mk("製造業", 3), ...mk("", 4), ...mk("建設業", 2), { id: 99, company: "結びつける行（業種を決めていない）" }];
  const s = industrySummary(rows);
  assert.deepEqual([s.total, s.mapped, s.asis, s.empty, s.undecided], [30, 16, 10, 4, 0]);
  assert.deepEqual(s.samples.mapped.map((x) => [x.word, x.n]), [["老人福祉・介護事業", 9], ["病院", 5], ["建設業", 2]]);
  assert.equal(s.samples.mapped[0].value, V("サービス・インフラ", "福祉サービス"));
  assert.deepEqual(s.samples.asis, [{ word: "医療,福祉", value: "医療,福祉", n: 7 }, { word: "製造業", value: "製造業", n: 3 }]);
  assert.deepEqual([s.kinds.mapped, s.kinds.asis, s.labels.mapped, s.labels.asis, s.labels.empty], [3, 2, "寄せた", "そのまま書いた", "空なので作らない"]); assert.equal(s.labels, IND_HOW);
  //   見本は多い順に20種類まで（件数は全部数える）
  const many = industrySummary(Array.from({ length: 30 }, (_, i) => ({ word: `言葉${i}`, indHow: "asis", fields: { Industry: `言葉${i}` } })));
  assert.deepEqual([many.asis, many.kinds.asis, many.samples.asis.length, many.top], [30, 30, 20, 20]);
  //   CSV にも決め方が出る
  const csv = planCsv([{ id: 1, list: "L", src: "bales", company: "A", action: "create", why: "x", fields: { Industry: "医療,福祉" }, indBy: open("医療,福祉").by, word: "医療,福祉" }]);
  assert.ok(csv.includes("そのまま書いた（対応表に無い言葉）") && csv.includes('"医療,福祉"'));
});

// ---- 夜の窓 ----
t("夜の窓：日本時間 21時〜朝7時だけ開く（昼に押した実行は、夜に進む）", () => {
  const jst = (h, m = 0) => new Date(Date.UTC(2026, 11, 2, h - 9, m));
  for (const h of [21, 22, 23, 24, 25, 30]) assert.equal(nightWindowOpen(jst(h)), true, `${h % 24}時`);
  for (const h of [7, 9, 10, 12, 15, 19, 20]) assert.equal(nightWindowOpen(jst(h)), false, `${h}時`);
  assert.equal(nightWindowOpen(jst(6, 59)), true); assert.equal(nightWindowOpen(jst(20, 59)), false);
});

console.log(`\nすべて通りました（${n} 件）`);
