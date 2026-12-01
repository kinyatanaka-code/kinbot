// MOCHICALL の SF 一括立ち上げ：リードのリード元を、SF のリード元（LeadSource）の選択肢に寄せる決まり（2026-12-02 オーナー決定・Item 12）
//
// なぜ：本番の試し（12/1）で、SF に無いリード 7,128件のうち 6,803件が「リストに SF のリード元が付いていない」で作れなかった。
//   BALES のリードは1件ずつリード元（leadSources）を持っているので、リストに付けるのを待たずに、それを SF の選択肢に寄せて使う。
// 決めごと（オーナー）：
//   ・BALES のリード：リードごとのリード元 → 取り込み（リスト管理）に付けたリード元 → MOCHICALL のリストに付けたリード元 の順に、
//     SF の選択肢に寄せられた最初のものを使う。どれも寄せられない・空なら「アウトバウンド」。
//   ・CSV・DOC のリード：これまでどおり（リードに書いてあった元 → リストに付けた元）。どちらも無ければ「アウトバウンド」。
//     リストに付けた元が SF の選択肢に無いときだけは、作らずに知らせる（人が付けた値なので、直してもらう）。
// 寄せ方（上から順に。AI は使わない）：
//   ① SF の選択肢と同じ言葉 → ② 書き方の違いだけ（大文字・小文字・全角半角・空白・ハイフン・かっこ）→ ③ よくある別名（下の表）
//   → ④ SF の選択肢の言葉を含む（いちばん長いものが1つに決まるとき）／SF の選択肢の中に1つだけ含まれる
// DB も通信も使わない関数だけ（node で直接試せる）

export const DEFAULT_SOURCE = "アウトバウンド";

// 比べるための形：全角半角・大文字小文字・空白・記号（ハイフン・長音・かっこ・中黒など）の違いをなくす
export const srcKey = (v) => String(v ?? "").normalize("NFKC").toLowerCase().replace(/[\s\-_‐‑–—―ー・.,、。/:;()\[\]【】「」'"@]/g, "");
const nk = (v) => String(v ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();

// 分からないのと同じ言葉（空として扱う）。「不明」は SF の選択肢にもあるが、実績ゼロ帯で「かける」から外れる元なので、わざわざ寄せない
const BLANK = new Set(["", "不明", "なし", "無し", "未設定", "未入力", "ソースなし", "balesソースなし", "csv取り込み", "docソースなし", "sfソースなし", "none", "null", "undefined", "na", "未定"].map(srcKey));
export const isBlankSource = (v) => BLANK.has(srcKey(v));

// よくある別名 → SF の選択肢の言葉（その選択肢が SF にあるときだけ使う。無ければ次の決まりへ）
export const SOURCE_ALIASES = [
  ["アウトバウンド", ["outbound", "アウトバンド", "アウトバウンドコール", "アウトバウンド営業", "アウトバウンドリスト", "テレアポ", "架電", "架電リスト", "コールドコール", "コールドリスト", "コールド", "新規開拓", "新規リスト", "購入リスト", "自社リスト", "リスト", "OB"]],
  ["失注リサイクル", ["失注", "過去失注", "失注リスト", "失注リード", "失注掘り起こし", "失注掘起こし", "リサイクル", "MO過去失注", "MO失注", "recycle"]],
  ["過去ユーザー", ["旧ユーザー", "元ユーザー", "解約ユーザー", "解約企業", "解約", "過去利用"]],
  ["Hrog", ["フロッグ", "HRogリスト", "Hrogリスト", "HRog（フロッグ）"]],
  ["BOXIL", ["ボクシル", "BOXIL SaaS", "ボクシルSaaS"]],
  ["HR-EXPO", ["HRエキスポ", "HR EXPO", "HREXPO"]],
  ["HR-NOTE", ["hrnote", "HRノート", "HR NOTE"]],
  ["Google Natural Search", ["Google自然検索", "自然検索", "オーガニック検索", "オーガニック", "organic", "Google検索", "SEO"]],
  ["Bing Natural Search", ["Bing自然検索", "Bing検索"]],
  ["Google AdWords", ["Google広告", "リスティング広告", "リスティング", "AdWords"]],
  ["Mochicaサイト", ["MOCHICAサイト", "サービスサイト", "Mochica サイト", "MOCHICA HP"]],
  ["Website", ["Web", "Webサイト", "ホームページ", "HP", "コーポレートサイト"]],
  ["電話問い合わせ", ["電話問合せ", "電話問い合せ", "入電", "電話"]],
  ["日本の人事部", ["日本の人事部リード"]],
  ["＠人事", ["アット人事", "@人事"]],
  ["ITトレンド", ["IT トレンド", "ITtrend"]],
  ["新卒WATCH", ["新卒ウォッチ"]],
  ["RIハウスリード", ["ハウスリード", "RIハウス"]],
  ["パートナーセールス", ["パートナー", "代理店", "パートナー紹介"]],
  ["他部署案件共有", ["他部署", "他部署共有", "社内紹介", "他事業部"]],
];
const ALIAS = new Map();
for (const [to, list] of SOURCE_ALIASES) for (const a of list) if (!ALIAS.has(srcKey(a))) ALIAS.set(srcKey(a), to);

// SF の選択肢（Set か配列）→ 寄せるための索引。読めなかったとき（null）は null を返す
export function sourceIndex(sources) {
  if (!sources) return null;
  const vals = [...sources].map((v) => String(v)).filter((v) => v.trim());
  const byKey = new Map();
  for (const v of vals) { const k = srcKey(v); if (k && !byKey.has(k)) byKey.set(k, v); }
  return { set: new Set(vals), byKey, keys: [...byKey.keys()] };
}
// 言葉1つを SF の選択肢に寄せる。返すのは { v, how } か null（寄せられない）
export function resolveSource(word, idx) {
  const w = nk(word); if (!w || isBlankSource(w)) return null;
  //   SF の選択肢を読めなかったとき：確かめられないので、言葉をそのまま使う（前と同じ。SF が断れば「作れなかった」に出る）
  if (!idx) return { v: w.slice(0, 80), how: "そのまま（SF の選択肢を読めない）" };
  if (idx.set.has(w)) return { v: w, how: "同じ言葉" };
  const k = srcKey(w); if (!k) return null;
  if (idx.byKey.has(k)) return { v: idx.byKey.get(k), how: "書き方をそろえた" };
  const al = ALIAS.get(k);
  if (al) { const t = idx.set.has(al) ? al : idx.byKey.get(srcKey(al)); if (t) return { v: t, how: "別名" }; }
  //   SF の選択肢の言葉を含む：いちばん長いものが1つに決まるときだけ（「BPOアウトバウンド2025」→「BPOアウトバウンド」）。短い言葉（3文字未満）は見ない
  const inWord = idx.keys.filter((x) => x.length >= 3 && k.includes(x)).sort((a, b) => b.length - a.length);
  if (inWord.length && (inWord.length === 1 || inWord[0].length > inWord[1].length)) return { v: idx.byKey.get(inWord[0]), how: "言葉を含む" };
  if (inWord.length) return null;   // 同じ長さで割れる（決められない）
  if (k.length >= 3) { const has = idx.keys.filter((x) => x.includes(k)); if (has.length === 1) return { v: idx.byKey.get(has[0]), how: "言葉を含む" }; }
  return null;
}

// BALES の行（取り込んだ元のデータ）から、リードごとのリード元の言葉を並べる（leadSources.0〜4.name・SF レポートから入れた leadSource）
export function balesSourceWords(...datas) {
  const out = [], seen = new Set();
  const add = (v) => { if (v == null || typeof v === "object") return; const s = nk(v).slice(0, 80); const k = srcKey(s); if (!s || isBlankSource(s) || seen.has(k)) return; seen.add(k); out.push(s); };
  for (const d of datas) { if (!d || typeof d !== "object") continue; for (let i = 0; i < 5; i++) add(d[`leadSources.${i}.name`]); add(d.leadSource); add(d["リードソース"]); }
  return out;
}

// どうやって決めたか（試しの結果・CSV に出す名前）
export const SRC_BY = {
  bales: "BALES のリードのリード元から",
  bales_list: "BALES の取り込みに付けたリード元から",
  lead: "リードに書いてあったリード元から（CSV の列・DOC）",
  list: "リストに付けたリード元から",
  default_unmapped: "アウトバウンド（リード元が SF の選択肢に寄せられない）",
  default_empty: "アウトバウンド（リード元が空）",
  bad_list: "作らない（リストに付けたリード元が SF の選択肢に無い）",
  bad_default: "作らない（SF の選択肢に「アウトバウンド」が無い）",
};
// 1件のリード元を決める。x：{ src, data（取り込んだ元の行。BALES は行のデータ）, data2（MOCHICALL に持っている写し）, seg, balesListSource, listSource }
//   返すのは { v, by, raw（元の言葉）, how（寄せ方）, ok }。ok=false は作らない（by が bad_…）
export function launchSource(x = {}, idx = null) {
  const src = x.src || "";
  const segSrc = nk(x.seg && x.seg.source);
  const words = src === "bales" ? balesSourceWords(x.data, x.data2) : [];
  if (segSrc && !isBlankSource(segSrc) && !words.some((w) => srcKey(w) === srcKey(segSrc))) words.push(segSrc);
  for (const w of words) { const r = resolveSource(w, idx); if (r) return { ...r, by: src === "bales" ? "bales" : "lead", raw: w, ok: true }; }
  const bl = src === "bales" ? nk(x.balesListSource) : "";
  if (bl) { const r = resolveSource(bl, idx); if (r) return { ...r, by: "bales_list", raw: bl, ok: true }; }
  const ls = nk(x.listSource);
  if (ls && !isBlankSource(ls)) {
    const r = resolveSource(ls, idx); if (r) return { ...r, by: "list", raw: ls, ok: true };
    //   CSV・DOC：人がリストに付けた値が SF に無い → これまでどおり作らずに知らせる（BALES は決めごとどおりアウトバウンドへ）
    if (src !== "bales") return { v: ls, by: "bad_list", raw: ls, how: "", ok: false };
  }
  const raw = words[0] || bl || (ls && !isBlankSource(ls) ? ls : "");
  const d = idx ? resolveSource(DEFAULT_SOURCE, idx) : { v: DEFAULT_SOURCE };
  if (!d) return { v: DEFAULT_SOURCE, by: "bad_default", raw, how: "", ok: false };
  return { v: d.v, by: raw ? "default_unmapped" : "default_empty", raw, how: raw ? "寄せられない" : "空", ok: true };
}

// 試しの結果に足すまとめ：決め方ごとの件数・見本・寄せられなかった言葉（多い順）。rows：[{ srcBy, srcRaw, srcHow, company, list, fields }]
export function sourceSummary(rows, { samples = 5, words = 50 } = {}) {
  const by = {}, sm = {}, un = new Map();
  for (const r of rows) {
    if (!r.srcBy) continue;
    by[r.srcBy] = (by[r.srcBy] || 0) + 1;
    const a = sm[r.srcBy] || (sm[r.srcBy] = []);
    if (a.length < samples) a.push({ company: r.company, list: r.list, raw: r.srcRaw || "", source: (r.fields && r.fields.LeadSource) || "", how: r.srcHow || "" });
    if (r.srcBy === "default_unmapped" && r.srcRaw) un.set(r.srcRaw, (un.get(r.srcRaw) || 0) + 1);
  }
  const n = (...ks) => ks.reduce((s, k) => s + (by[k] || 0), 0);
  return { total: n(...Object.keys(by)), bales: n("bales", "bales_list"), list: n("list", "lead"), outbound: n("default_unmapped", "default_empty"),
    outboundUnmapped: n("default_unmapped"), outboundEmpty: n("default_empty"), by, labels: SRC_BY, samples: sm,
    unmapped: [...un.entries()].sort((a, b) => b[1] - a[1]).slice(0, words).map(([word, c]) => ({ word, n: c })) };
}
