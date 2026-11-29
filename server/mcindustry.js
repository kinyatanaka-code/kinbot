// MOCHICALL の SF 一括立ち上げ：リードの業種の言葉を、SF の業種（Industry）の選択肢に寄せる決まり（2026-11-29 福井さん）
//
// なぜ：SF の業種は必須で、選択肢に無い言葉では作れない。まとめての立ち上げで AI に見立てさせると1社ごとにお金がかかるので、
//   言葉の対応表（決まり）で寄せる。寄せられないもの・候補が2つ以上に割れるものは「要確認」にして、人が画面で選ぶ。
// 寄せ方（上から順に）：
//   ① 人が画面で決めたもの（言葉ごと・リードごと）
//   ② リードの業種の言葉が SF の選択肢と同じ
//   ③ 業種の言葉・会社名・企業調査の事業内容から業界（日本標準産業分類の大分類。mcseg.js gyokaiOf と同じ表）を決め、
//      その業界の言葉を含む SF の選択肢が1つだけなら、それにする
// DB も通信も使わない関数だけ（node で直接試せる）
import { gyokaiOf } from "./mcseg.js";

const nkey = (v) => String(v ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();
// 業界 → SF の選択肢の名前に入っていそうな言葉。SF の選択肢の名前は組織ごとに違うので、言葉で探す
export const GYOKAI_TO_SF = [
  ["製造業", /製造|メーカー|ものづくり/],
  ["情報通信業", /IT|情報|通信|ソフト|インターネット|Web|システム/i],
  ["建設業", /建設|建築|土木|工事/],
  ["医療，福祉", /医療|福祉|介護|病院|ヘルスケア/],
  ["卸売業，小売業", /小売|卸|流通|商社|販売/],
  ["宿泊業，飲食サービス業", /飲食|宿泊|ホテル|外食|フード|観光/],
  ["運輸業，郵便業", /運輸|物流|運送|交通|倉庫/],
  ["金融業，保険業", /金融|保険|銀行|証券/],
  ["不動産業，物品賃貸業", /不動産|賃貸|リース/],
  ["教育，学習支援業", /教育|学習|学校|塾/],
  ["サービス業（他に分類されないもの）", /人材|派遣|警備|ビルメンテ|その他サービス/],
  ["生活関連サービス業，娯楽業", /生活関連|娯楽|美容|レジャー|冠婚葬祭/],
  ["学術研究，専門・技術サービス業", /専門|士業|コンサル|研究|技術サービス/],
  ["公務", /官公庁|公務|自治体|公共/],
  ["複合サービス事業", /協同組合|複合サービス/],
  ["電気・ガス・熱供給・水道業", /電気|ガス|エネルギー|インフラ|水道/],
  ["農業，林業", /農業|林業|農林/],
  ["漁業", /漁業|水産/],
];
// opts：SF の選択肢 [{ value, label }]。fixes：{ words: Map(言葉の鍵 → 値), leads: Map(リードの id → 値) }
//   cands：{ id, words:[業種の言葉…], company, biz（企業調査の事業内容） }
//   返すのは { value, by } か { value:"", why, cands:[候補] }
export function pickIndustry(opts, c, fixes = {}) {
  if (!opts || !opts.length) return { value: "", why: "SF の業種の選択肢を読めない" };
  const has = (v) => opts.find((o) => o.value === v);
  const lf = fixes.leads && fixes.leads.get(Number(c.id)); if (lf && has(lf)) return { value: lf, by: "人が決めた（このリード）" };
  const words = (c.words || []).map((w) => String(w || "").trim()).filter(Boolean);
  for (const w of words) { const wf = fixes.words && fixes.words.get(nkey(w)); if (wf && has(wf)) return { value: wf, by: `人が決めた（「${w}」）` }; }
  for (const w of words) { const k = nkey(w); const o = opts.find((x) => nkey(x.value) === k || nkey(x.label) === k); if (o) return { value: o.value, by: "同じ言葉" }; }
  const g = gyokaiOf(words.join(" "), "") || gyokaiOf(c.biz || "", "") || gyokaiOf("", c.company || "");
  if (!g) return { value: "", why: `業種「${words[0] || "（空）"}」から業界を決められない` };
  const rule = GYOKAI_TO_SF.find(([k]) => k === g);
  const hit = rule ? opts.filter((o) => rule[1].test(`${o.value} ${o.label || ""}`)) : [];
  if (hit.length === 1) return { value: hit[0].value, by: `決まり（${g}）` };
  return { value: "", why: hit.length ? `業界「${g}」に当たる SF の業種が ${hit.length}つある（選んでください）` : `業界「${g}」に当たる SF の業種が無い`, cands: hit.map((o) => o.value), gyokai: g };
}
export const industryWordKey = nkey;
