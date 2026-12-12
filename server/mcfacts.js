// MOCHICALL：会社の項目を1か所にまとめる（2026-12-01 福井さん・第5段「会社の項目の自動取得（ASUMO 移植とまとめる）」）
//
// なぜ作ったか：
//   会社の項目（従業員数・業種・所在地・採用人数・採用区分 など）は、もう何か所もで集めている。
//     ・元のデータ（SF・BALES・CSV・DOC）            … mc_call_leads.seg / data
//     ・架電で聞いた（ヒアリング）・埋める作業       … mc_call_leads.hearing / fill（mcfill.js）
//     ・足りない情報の Web 調べ（公式サイト・gBizINFO）… mc_cut_web（mccutweb.js）
//     ・マイナビの企業ページ（ASUMO の移植）          … mc_intent_media.state.evidence（mcintent.js。会社概要・募集人数・採用実績）
//     ・マイナビの調べ・企業調査                      … mc_mynavi / mc_call_leads.research
//   ところが架電画面には「どこで分かった値か」をまとめて見る場所が無く、従業員数・設立・資本金はインテントの点にしか使っていなかった。
//   ここでは新しく調べに行かず、いまある値を決まった順に重ねて「値・出どころ・いつ」を1つの一覧にする。
//
// 重ねる順（ASUMO lib/company-facts.ts の決まりと同じ：人が入れた値を機械の値で上書きしない）：
//   人が入れた値 → 元のデータ → 架電で聞いた → マイナビの企業ページ → Web 調べ → 企業調査 → 推定（市外局番など）
//   値は保存し直さない（元の置き場所のまま読むだけ）。どれにも無い項目は「未取得」と出す（それらしい値で埋めない）。
//
// お金：かからない。AI・有料の API は呼ばない（DB を読むだけ）。
import { dbPool } from "./db.js";
import { prefFromAddress, cityFromAddress, prefFromPhone, ckeyOf } from "./mcseg.js";
import { rowOfLead } from "./mcrowlink.js";   // リード⇄行の結び方（server/mcrowlink.js）

const P = () => dbPool();
import { nk as nk } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const digits = (v) => String(v ?? "").normalize("NFKC").replace(/[^0-9+]/g, "").replace(/^\+81/, "0").replace(/\D/g, "");

// ---- 電話の種類（番号の頭で決まる。総務省の番号の割り当てどおり）----
//   なぜ要るか：フリーダイヤル・ナビダイヤルは「お客様窓口」で採用担当につながりにくく、携帯は担当者の直通のことが多い。
//   かける前に分かれば、代表番号を探す・話し方を変える、の判断ができる
export function phoneKind(v) {
  const d = digits(v);
  if (d.length < 9) return { kind: "", note: "" };
  if (/^(0120|0800)/.test(d)) return { kind: "フリーダイヤル", note: "お客様窓口のことが多い番号です。代表番号が分かればそちらが先" };
  if (/^0570/.test(d)) return { kind: "ナビダイヤル", note: "相手に通話料がかかる窓口の番号です。代表番号が分かればそちらが先" };
  if (/^050/.test(d)) return { kind: "IP電話", note: "場所によらない番号なので、所在地は番号からは分かりません" };
  if (/^0[789]0/.test(d)) return { kind: "携帯", note: "担当者・代表者の直通のことが多い番号です" };
  if (/^0[1-9]/.test(d) && d.length === 10) return { kind: "固定電話", note: prefFromPhone(d) ? `市外局番は${prefFromPhone(d)}` : "" };
  return { kind: "不明", note: "番号の形が見分けられません" };
}

// ---- 人数の自由な書き方を範囲に（ASUMO lib/company-numbers.ts の parseCountRange を型だけ外して写した）----
//   "613" → 613〜613／"100〜300名" → 100〜300／"従業員 4,342人（連結）（単体：2,953人）" → 4342（括弧の中は補足なので外を先に見る）
export function parseCountRange(raw) {
  const s = String(raw ?? "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[，,]/g, "").replace(/\s+/g, "").trim();
  if (!s || /^(不明|未定|なし|無し|非公開|ー|—|-|―|\?|？)$/.test(s)) return null;
  const head = s.replace(/[（(].*$/, "") || s;
  const nums = [...head.matchAll(/(\d+)/g)].map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 0);
  if (!nums.length) return null;
  if (nums.length >= 2 && /[〜～~ー−–—]|から|-/.test(head)) return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]) };
  return { min: nums[0], max: nums[0] };
}
// 画面に出す形（「613名」「100〜300名」）。読めなければ空（元の文字をそのまま出して、年や電話番号を人数に見せない）
export function countLabel(raw) {
  const r = parseCountRange(raw); if (!r || r.max > 5000000) return "";
  return r.min === r.max ? `${r.min.toLocaleString("ja-JP")}名` : `${r.min.toLocaleString("ja-JP")}〜${r.max.toLocaleString("ja-JP")}名`;
}
// 円 → 「3,000万円」「1.2億円」
export function yenLabel(yen) {
  const n = Number(yen); if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e8) return `${(Math.round(n / 1e7) / 10).toLocaleString("ja-JP")}億円`;
  return `${Math.round(n / 1e4).toLocaleString("ja-JP")}万円`;
}

// 元のデータ（BALES は英語の名前・CSV と SF は日本語の見出し）から、名前の合う項目の値を1つ
function pick(d, re) {
  for (const [k, v] of Object.entries(d || {})) if (v != null && typeof v !== "object" && re.test(String(k).replace(/\s+/g, "")) && nk(v)) return nk(v);
  return "";
}
const SRC_NAME = { bales: "元のデータ（BALES）", sf: "元のデータ（SF）", csv: "元のデータ（CSV）", doc: "元のデータ（DOC）" };
const RE_EMP = /^(従業員数|従業員|社員数|numberOfEmployees|employees|employeeCount|employee_count)$/i;
const RE_ADDR = /^(companyAddress|address|住所|所在地|本社所在地|会社住所)$/i;

// 一覧の項目（画面の並びもこの順）。how＝値が無いとき、どうすれば埋まるか
export const FACT_ITEMS = [
  { k: "employees", label: "従業員数", how: "マイナビの企業ページ・公式サイトの会社概要を自動で読みます（Web 調べ）" },
  { k: "gyoshu", label: "業種", how: "公式サイトの事業内容・gBizINFO・マイナビの業種を自動で読みます。埋める作業でも入れられます" },
  { k: "location", label: "所在地", how: "公式サイト・gBizINFO の住所を自動で読みます" },
  { k: "hires", label: "採用人数", how: "架電で聞く（②採用目標人数）か、マイナビの募集人数を自動で読みます" },
  { k: "segments", label: "採用区分", how: "架電で聞く（⑥採用対象）か、公式サイトの今の募集を自動で読みます" },
  { k: "phoneKind", label: "電話の種類", how: "電話番号が入ると分かります" },
  { k: "founded", label: "設立", how: "公式サイトの会社概要を自動で読みます" },
  { k: "capital", label: "資本金", how: "マイナビの企業ページ・公式サイトの会社概要を自動で読みます" },
];
// 出どころの種類（画面の色分け・数えるときの見出し）
export const FACT_BY = { human: "人が入れた", src: "元のデータ", call: "架電で聞いた", media: "マイナビ", web: "Web 調べ", research: "企業調査", guess: "推定", calc: "番号から" };

// ---- 1社ぶんを重ねる（DB を読まない・試験用に純関数）----
//   lead：mc_call_leads の行／data：元のデータ（BALES は mochica_bales_rows.data）／sfLead：BALES の行に付いた SF のリード（日本語の見出し）
//   web：mc_cut_web.data／media：{ ev: mc_intent_media.state.evidence, url, at }／mynavi：mc_mynavi.data／research：画面に出してよい企業調査
export function mergeFacts({ lead = {}, data = {}, sfLead = null, web = null, media = null, mynavi = null, research = null } = {}) {
  const seg = lead.seg || {}, H = lead.hearing || {}, F = lead.fill || {}, W = web || {}, R = research || {}, M = mynavi || {};
  const ev = (media && media.ev) || {};
  const srcName = SRC_NAME[lead.src] || "元のデータ";
  const webUrl = (Array.isArray(W.sources) ? W.sources : []).find((u) => /^https?:/.test(u) && !/gbiz\.go\.jp/.test(u)) || "";
  const human = (k) => (F[k] && F[k].by === "human" && F[k].v != null && F[k].v !== "" ? F[k] : null);
  const first = (cands) => cands.find((c) => c && c.v) || null;
  const out = {};

  // 従業員数
  out.employees = first([
    { v: countLabel(pick(data, RE_EMP)), by: "src", src: srcName },
    { v: countLabel(pick(sfLead, RE_EMP)), by: "src", src: "元のデータ（SF）" },
    { v: ev.会社データ && ev.会社データ.従業員数 ? countLabel(ev.会社データ.従業員数) : "", by: "media", src: "マイナビの企業ページ（会社概要）", url: media && media.url, at: media && media.at },
    { v: countLabel(W.employees), by: "web", src: "Web 調べ（公式サイト・gBizINFO）", url: webUrl, at: W.at },
    { v: countLabel(R.employees), by: "research", src: "企業調査", at: R.at },
  ]);
  // 業種（業界は添え書き）
  const gk = seg.gyokai || (F.gyokai && F.gyokai.v) || W.gyokai || "";
  out.gyoshu = first([
    human("gyoshu") && { v: nk(F.gyoshu.v), by: "human", src: "埋める作業で人が入れた値", at: F.gyoshu.at },
    { v: nk(seg.gyoshu), by: "src", src: srcName },
    { v: M.status === "listed" ? nk(M.industry) : "", by: "media", src: "マイナビの業種", url: M.url },
    { v: nk(ev.業種), by: "media", src: "マイナビの企業ページ", url: media && media.url, at: media && media.at },
    { v: nk(W.gyoshu), by: "web", src: `Web 調べ（${W.gyoshuBy || "公式サイト・gBizINFO"}）`, url: webUrl, at: W.at },
    { v: nk(R.biz).slice(0, 40), by: "research", src: "企業調査（事業内容）", at: R.at },
    F.gyoshu && F.gyoshu.v && { v: nk(F.gyoshu.v), by: "web", src: F.gyoshu.src || "自動で埋めた値", at: F.gyoshu.at },
  ]);
  if (out.gyoshu && gk) out.gyoshu.note = `業界：${gk}`;
  else if (!out.gyoshu && gk) out.gyoshu = { v: `（業界：${gk}）`, by: seg.gyokai ? "src" : "web", src: seg.gyokai ? "会社名・業種の言葉から" : "Web 調べ（説明文から業界だけ）" };
  // 所在地
  const addr = pick(data, RE_ADDR) || pick(sfLead, RE_ADDR);
  const wAddr = W.pref ? (nk(W.addr) || `${W.pref}${W.city || ""}`) : "";
  out.location = first([
    human("pref") && { v: nk(F.pref.v), by: "human", src: "埋める作業で人が選んだ値", at: F.pref.at },
    { v: prefFromAddress(addr) ? addr.slice(0, 60) : "", by: "src", src: srcName },
    { v: wAddr, by: "web", src: `Web 調べ（${W.prefBy || "公式サイト・gBizINFO"}）`, url: webUrl, at: W.at },
    { v: prefFromAddress(R.location) ? nk(R.location).slice(0, 60) : "", by: "research", src: "企業調査（gBizINFO の住所）", at: R.at },
    { v: seg.pref && seg.prefBy === "電話" ? seg.pref : "", by: "guess", src: "市外局番からの推定（都道府県だけ）" },
    F.pref && F.pref.v && { v: nk(F.pref.v), by: "web", src: F.pref.src || "自動で埋めた値", at: F.pref.at },
  ]);
  if (out.location) { const p = prefFromAddress(out.location.v) || (seg.pref || ""); if (p) { out.location.pref = p; const c = cityFromAddress(out.location.v, p); if (c) out.location.city = c; } }
  // 採用人数：聞いた値 → マイナビの募集人数（新しい卒年）→ マイナビの採用実績 → Web 調べ → 企業調査
  const faces = Object.entries(ev.卒年面 || {}).filter(([, f]) => f && f.募集人数).sort((a, b) => parseInt(b[0], 10) - parseInt(a[0], 10));
  const face = faces[0];
  const acts = (Array.isArray(ev.採用実績系列) ? ev.採用実績系列 : []).filter((x) => x && Number(x.人数) > 0).sort((a, b) => Number(b.年) - Number(a.年))[0];
  out.hires = first([
    { v: H.target != null && H.target !== "" ? `${H.target}名` : "", by: "call", src: "架電で聞いた（②採用目標人数）", at: H.at },
    human("hires") && { v: nk(F.hires.v), by: "human", src: "埋める作業で人が入れた値", at: F.hires.at },
    face && { v: nk(face[1].募集人数.表記) || `${face[1].募集人数.下限}名`, by: "media", src: `マイナビの募集人数（${face[0]}卒）`, url: face[1].url || (media && media.url), at: media && media.at },
    acts && { v: `${acts.人数}名`, by: "media", src: `マイナビ掲載の採用実績（${acts.年}年）`, url: media && media.url, at: media && media.at, note: "計画ではなく実績の人数です" },
    { v: nk(W.headcount), by: "web", src: "Web 調べ（公式サイトの今の募集）", url: webUrl, at: W.recruitAt || W.at },
    { v: nk(R.headcount), by: "research", src: "企業調査（今の募集と確かめたもの）", at: R.at },
  ]);
  // 採用区分：人が選んだ値 → 聞いた「ほしい人」→ マイナビ掲載（新卒）→ Web 調べ → 企業調査
  const want = (/ほしい人：([^／]*)/.exec(String(H.need || "")) || [])[1] || "";
  const hs = (s) => nk(s).replace(/採用の情報あり/g, "").replace(/・+$/, "");
  out.segments = first([
    human("segments") && { v: (Array.isArray(F.segments.v) ? F.segments.v : [F.segments.v]).join("・"), by: "human", src: "埋める作業・架電で人が選んだ値", at: F.segments.at },
    { v: nk(want), by: "call", src: "架電で聞いた（⑥採用対象）", at: H.at },
    { v: M.status === "listed" ? "新卒" : "", by: "media", src: "マイナビに掲載あり", url: M.url },
    { v: hs(W.hiring), by: "web", src: "Web 調べ（公式サイトの今の募集）", url: webUrl, at: W.recruitAt || W.at },
    { v: hs(R.hiring), by: "research", src: "企業調査（今の募集と確かめたもの）", at: R.at },
  ]);
  // 電話の種類
  const pk = phoneKind(lead.phone);
  out.phoneKind = pk.kind ? { v: pk.kind, by: "calc", src: "電話番号の頭の数字", note: pk.note } : null;
  // 設立・資本金（ASUMO の会社概要の読み取り＝outline。マイナビの企業ページと公式サイト）
  out.founded = first([{ v: W.founded ? `${W.founded}年` : "", by: "web", src: "Web 調べ（公式サイトの会社概要）", url: webUrl, at: W.at }]);
  out.capital = first([
    { v: ev.会社データ && ev.会社データ.資本金 ? yenLabel(ev.会社データ.資本金) : "", by: "media", src: "マイナビの企業ページ（会社概要）", url: media && media.url, at: media && media.at },
    { v: W.capitalManYen ? yenLabel(Number(W.capitalManYen) * 1e4) : "", by: "web", src: "Web 調べ（公式サイトの会社概要）", url: webUrl, at: W.at },
  ]);
  return FACT_ITEMS.map((it) => {
    const x = out[it.k];
    if (!x) return { k: it.k, label: it.label, v: "", by: "", src: "", how: it.how };
    return { k: it.k, label: it.label, v: String(x.v).slice(0, 80), by: x.by, src: x.src || "", ...(x.url ? { url: String(x.url).slice(0, 300) } : {}), ...(x.at ? { at: x.at } : {}), ...(x.note ? { note: x.note } : {}),
      ...(x.pref ? { pref: x.pref } : {}), ...(x.city ? { city: x.city } : {}) };
  });
}

// ---- 1社ぶんを DB から読んで重ねる（架電画面の「会社の項目」）----
export async function factsForLead(lead, { data = {}, sfLead = null, research = null } = {}) {
  const k = (lead.seg && lead.seg.ckey) || ckeyOf(lead.company);
  const one = async (sql) => (k.length >= 2 ? ((await P().query(sql, [k]).catch(() => ({ rows: [] }))).rows[0] || null) : null);
  //   主キーで1行ずつ読むだけなので、順に読む（同時に読んでも速さは変わらず、接続を3本使うだけになる）
  const w = await one(`SELECT data, at FROM mc_cut_web WHERE ckey=$1`);
  const im = await one(`SELECT state->'evidence' AS ev, url, checked_at FROM mc_intent_media WHERE ckey=$1 AND COALESCE(fp,'') <> ''`);
  const mn = await one(`SELECT data FROM mc_mynavi WHERE ckey=$1`);
  const items = mergeFacts({ lead, data, sfLead, web: w ? { ...(w.data || {}), at: w.at } : null, media: im ? { ev: im.ev || {}, url: im.url, at: im.checked_at } : null, mynavi: mn ? mn.data : null, research });
  const have = items.filter((x) => x.v).length;
  return { items, have, all: items.length };
}

// ---- 埋まり具合（かけるリストの会社で、項目ごとに「どこで分かったか」を数える）----
//   式は mergeFacts と同じ順。BALES のリードは元のデータが mochica_bales_rows にあるので、表があるときだけそこも見る
const J = (x) => `COALESCE(${x},'') <> ''`;
function statSql(hasBales) {
  const D = (...ks) => `COALESCE(${[...ks.map((k) => `NULLIF(c.data->>'${k}','')`), ...(hasBales ? ks.map((k) => `NULLIF(br.data->>'${k}','')`) : []), ...(hasBales ? [`NULLIF(br.sf->'lead'->>'従業員数','')`] : [])].join(", ")})`;
  const EV = `im.state->'evidence'`;
  const cs = (pairs) => `CASE ${pairs.map(([by, cond]) => `WHEN ${cond} THEN '${by}'`).join(" ")} ELSE '-' END`;
  return {
    employees: cs([["src", `${D("従業員数", "numberOfEmployees")} IS NOT NULL`], ["media", `(${EV}->'会社データ'->>'従業員数') IS NOT NULL`], ["web", J(`w.data->>'employees'`)], ["research", J(`c.research->>'employees'`)]]),
    gyoshu: cs([["human", `c.fill->'gyoshu'->>'by' = 'human'`], ["src", J(`c.seg->>'gyoshu'`)], ["media", `(m.data->>'status' = 'listed' AND ${J(`m.data->>'industry'`)}) OR ${J(`${EV}->>'業種'`)}`],
      ["web", `${J(`w.data->>'gyoshu'`)} OR ${J(`c.fill->'gyoshu'->>'v'`)}`], ["research", J(`c.research->>'biz'`)]]),
    location: cs([["human", `c.fill->'pref'->>'by' = 'human'`], ["src", `c.seg->>'prefBy' = '住所'`], ["web", J(`w.data->>'pref'`)], ["research", J(`c.research->>'location'`)], ["guess", `c.seg->>'prefBy' = '電話'`]]),
    hires: cs([["call", J(`c.hearing->>'target'`)], ["human", `c.fill->'hires'->>'by' = 'human'`], ["media", `jsonb_typeof(${EV}->'卒年面') = 'object' OR jsonb_typeof(${EV}->'採用実績系列') = 'array'`],
      ["web", J(`w.data->>'headcount'`)], ["research", J(`c.research->>'headcount'`)]]),
    segments: cs([["human", `c.fill->'segments'->>'by' = 'human'`], ["call", `COALESCE(c.hearing->>'need','') LIKE '%ほしい人：%'`], ["media", `m.data->>'status' = 'listed'`], ["web", J(`w.data->>'hiring'`)], ["research", J(`c.research->>'hiring'`)]]),
    phoneKind: cs([["calc", `length(regexp_replace(COALESCE(c.phone,''),'[^0-9]','','g')) >= 9`]]),
    founded: cs([["web", J(`w.data->>'founded'`)]]),
    capital: cs([["media", `(${EV}->'会社データ'->>'資本金') IS NOT NULL`], ["web", J(`w.data->>'capitalManYen'`)]]),
  };
}
// GROUP BY した行（項目ごとの出どころの並び・件数）を足し上げる（DB なし・試験用）
export function tallyFacts(rows) {
  const items = FACT_ITEMS.map((it) => ({ k: it.k, label: it.label, by: {}, have: 0, none: 0 }));
  let all = 0;
  for (const r of rows) {
    const n = Number(r.n) || 0; all += n;
    items.forEach((it) => { const by = r[it.k] || "-"; if (by === "-") it.none += n; else { it.by[by] = (it.by[by] || 0) + n; it.have += n; } });
  }
  for (const it of items) it.rate = all ? it.have / all : null;
  return { all, items };
}
import { ttlBox } from "./mcttl.js";   // 期限つきの控えの部品（server/mcttl.js）。前の { at, v } の手書きと同じ動き
const _memo = ttlBox(10 * 60e3);
export async function factsStats({ fresh = false, scope = null } = {}) {
  if (!fresh && _memo.get()) return _memo.get();
  const { cutsScope, BASE, callableSql, RL, RK, cutsEnsureFlow } = await import("./mccuts.js");   // mccuts.js は mccall.js を読むので、使うときに読む
  await cutsEnsureFlow();
  const ids = scope || (await cutsScope());
  const run = async (hasBales) => {
    const S = statSql(hasBales);
    const cl = await P().connect();
    try {
      //   本番の DB の共有メモリが小さいので並列のワーカーを使わない（mccuts.js・mcfill.js と同じ理由）
      await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0");
      //   列の名前は " " で囲む（囲まないと Postgres が小文字にして、phoneKind が読めなくなる）
      const r = await cl.query(`SELECT ${Object.entries(S).map(([k, s]) => `${s} AS "${k}"`).join(", ")}, count(*)::int AS n
        FROM mc_call_leads c
          LEFT JOIN mc_cut_web w ON w.ckey = c.seg->>'ckey' LEFT JOIN mc_mynavi m ON m.ckey = c.seg->>'ckey'
          LEFT JOIN mc_intent_media im ON im.ckey = c.seg->>'ckey' AND COALESCE(im.fp,'') <> ''
          ${hasBales ? `LEFT JOIN mochica_bales_rows br ON ${rowOfLead("c", "br")}` : ""}
        WHERE ${[...BASE, callableSql()].join(" AND ")} GROUP BY ${Object.keys(S).map((_, i) => i + 1).join(", ")}`, [ids]);
      await cl.query("COMMIT"); return r.rows;
    } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
  };
  let rows, partial = "";
  try { rows = await run(true); } catch (e) { partial = String(e.message).slice(0, 160); rows = await run(false); }   // リスト管理（BALES）の表が無い環境
  const v = { ok: true, at: new Date().toISOString(), partial, byLabel: FACT_BY, ...tallyFacts(rows) };
  return _memo.set(v);
}

export function registerMcFacts(app, { adminOnly }) {
  // 埋まり具合（管理者だけ。切り口タブの「会社の項目」パネル）
  app.get("/api/mccall/facts/stats", adminOnly(async (req, res) => { res.json(await factsStats({ fresh: req.query.fresh === "1" })); }));
}
