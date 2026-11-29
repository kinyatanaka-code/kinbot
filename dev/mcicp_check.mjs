// 流れの段4〜6（server/mcicp.js）の判定の試験（2026-11-29 福井さん）。DB も通信も使わない。
//   node dev/mcicp_check.mjs
import assert from "node:assert/strict";
import { icpAttrs, icpOut, icpScore, compileCond, condVars, stageOf, preApply, CALL_RULES, funnelOf, cleanCfg, ICP_DEFAULT, COND_DEFAULT, empBand, hireBand, needsOf } from "../server/mcicp.js";

let n = 0, failed = 0;
const t = (name, fn) => { try { fn(); n++; console.log(`ok  ${name}`); } catch (e) { failed++; console.log(`NG  ${name}\n    ${e.message.split("\n").join("\n    ")}`); } };
const cfg = cleanCfg(ICP_DEFAULT);

t("帯：従業員数の書き方（120名・50～100人未満・～50人未満・～20人未満・不明）", () => {
  assert.equal(empBand("120名"), "100〜299人"); assert.equal(empBand("50～100人未満"), "30〜99人"); assert.equal(empBand("～50人未満"), null);
  assert.equal(empBand("～20人未満"), "1〜29人"); assert.equal(empBand("1,200"), "1000人以上"); assert.equal(empBand("不明"), null); assert.equal(empBand(""), null);
  assert.equal(hireBand(2), "1〜2名"); assert.equal(hireBand(15), "11〜20名"); assert.equal(hireBand(0), null);
  assert.deepEqual(needsOf("中途の経験者を募集"), ["中途"]); assert.deepEqual(needsOf("", true), ["新卒"]); assert.equal(needsOf(""), null);
});
t("段4：公務・採用1〜2名・従業員30人未満・新卒高卒なしで外す。不明は外さない", () => {
  assert.equal(icpOut(icpAttrs({ gyokai: "公務" }), cfg), "公務（官公庁）");
  assert.equal(icpOut(icpAttrs({ hires: 2 }), cfg), "採用1〜2名");
  assert.equal(icpOut(icpAttrs({ empText: "10名" }), cfg), "従業員30人未満");
  assert.equal(icpOut(icpAttrs({ needText: "中途・パート" }), cfg), "新卒・高卒の採用が無い（中途・パートだけ）");
  assert.equal(icpOut(icpAttrs({ needText: "新卒と中途" }), cfg), "");
  assert.equal(icpOut(icpAttrs({}), cfg), "", "何も分からない会社を外した");
});
t("段4：管理者が外す条件を切ると外さない", () => {
  const c2 = cleanCfg({ ...cfg, out: { ...cfg.out, emp30: false } });
  assert.equal(icpOut(icpAttrs({ empText: "10名" }), c2), "");
});
t("段5：デモと同じ点（土台25＋採用6〜10名18＋新卒12＋従業員100〜299人14＋製造業8＋マイナビ8＝85・A）", () => {
  const a = icpAttrs({ gyokai: "製造業", hires: 8, empText: "150名", needText: "新卒・高卒", mynavi: "listed", source: "BALES（ソースなし）" });
  const s = icpScore(a, cfg);
  assert.equal(s.s, 85); assert.equal(s.band, "A");
  assert.ok(s.why.length <= 4 && s.why[0].v === 18, JSON.stringify(s.why));
  assert.equal(icpScore(icpAttrs({ needText: "高卒" }), cfg).s, 31, "高卒だけは +6");
  assert.equal(icpScore(icpAttrs({ source: "失注リサイクル（2025）" }), cfg).s, 39, "リード元は「含む」で当てる");
  assert.equal(icpScore(icpAttrs({}), cfg).band, "D");
});
t("段5：重みと帯を管理者が直せる（範囲外の値はそろえる）", () => {
  const c2 = cleanCfg({ ...cfg, base: 60, w: [{ k: "industry", v: "製造業", pts: 999 }], band: { A: 90, B: 60, C: 10 } });
  assert.equal(c2.w[0].pts, 50); const s = icpScore(icpAttrs({ gyokai: "製造業" }), c2);
  assert.equal(s.s, 100); assert.equal(s.band, "A");
  assert.deepEqual(cleanCfg({ band: { A: 10, B: 50, C: 30 } }).band, ICP_DEFAULT.band, "A<B の帯は既定に戻す");
});
t("段6：既定の条件（ホット・検討時期・失注理由・前回の結果）", () => {
  const fn = compileCond(COND_DEFAULT).fn;
  const v = (o) => condVars({ days_since_call: null, hot: "コールド", budget_month_offset: null, lost_months: null, lost_reason: null, last_result: "未架電", ...o }, {}, { s: 60, band: "B" });
  assert.equal(fn(v({})), false, "理由が無いのに当たった");
  assert.equal(fn(v({ hot: "ウォーム" })), true);
  assert.equal(fn(v({ hot: "ウォーム", days_since_call: 3 })), false, "7日以内にかけたのに当たった");
  assert.equal(fn(v({ budget_month_offset: 1 })), true);
  assert.equal(fn(v({ budget_month_offset: 3 })), false);
  assert.equal(fn(v({ lost_months: 6, lost_reason: "予算・リソース制約" })), true);
  assert.equal(fn(v({ lost_months: 20, lost_reason: "予算・リソース制約" })), false);
  assert.equal(fn(v({ last_result: "営業フォロー", days_since_call: 30 })), true);
  assert.equal(fn(condVars({ hot: "ホット" }, {}, { s: 40, band: "C" })), false, "ICP 50点未満で当たった");
});
t("段6：書き直し（配列・LIKE・NOT IN・IS NOT NULL・-数・コメント）", () => {
  const fn = compileCond("recruit_needs = '新卒' AND lead_source LIKE '%リサイクル%' AND prefecture NOT IN ('沖縄県') -- 九州以外\n AND apo_rate IS NOT NULL AND budget_month_offset >= -2").fn;
  const ok = condVars({ lead_source: "失注リサイクル", prefecture: "愛知県", apo_rate: 2.1, budget_month_offset: -1 }, { needs: ["新卒", "中途"] }, { s: 50, band: "B" });
  assert.equal(fn(ok), true);
  assert.equal(fn({ ...ok, prefecture: "沖縄県" }), false);
  assert.equal(fn({ ...ok, recruit_needs: ["中途"] }), false);
  assert.equal(compileCond("has_person_name AND NOT (hot = 'コールド')").fn(condVars({ has_person_name: true, hot: "ウォーム" })), true);
  assert.equal(compileCond("").fn({}), true, "空の条件はすべて当てはまる");
});
t("段6：危ない書き方・間違いはエラー（DB に流さない）", () => {
  for (const [src, re] of [["icp_score >= 50; DROP TABLE mc_call_leads", /読めない文字/], ["foo = 1", /「foo」という項目はありません/], ["icp_score >=", /途中で終わって/],
    ["(hot = 'ホット'", /「\)」がありません/], ["hot IN ('a' 'b')", /「,」で区切って/], ["icp_score >= 50 hot = 'ホット'", /後ろが読めません/], ["pg_sleep(10)", /項目はありません/],
    ["icp_score >= (SELECT 1)", /SELECT|項目|値が必要/], ["'a'", /比べる記号/]])
    assert.throws(() => compileCond(src), re, src);
});
t("段6：データがまだ無い項目（インテント・MA）は NULL＝当たらない", () => {
  assert.equal(compileCond("intent_band = '窓が開いている' OR ma_score >= 50").fn(condVars({ intent_band: null }, { ma: null })), false);
});
t("1件の段：段2・段3の理由はそのまま、段4〜6は判定", () => {
  const fn = compileCond(COND_DEFAULT).fn;
  assert.deepEqual(stageOf({ st: 1, drop: "MQL 外" }, {}, cfg, fn, {}).st, 1);
  assert.equal(stageOf(null, icpAttrs({ gyokai: "公務" }), cfg, fn, {}).st, 3);
  assert.equal(stageOf(null, icpAttrs({}), cfg, fn, {}).st, 4, "ICP 25点は段4どまり");
  const a = icpAttrs({ gyokai: "製造業", hires: 8, empText: "150名" });
  assert.equal(stageOf(null, a, cfg, fn, { hot: "コールド", last_result: "未架電" }).st, 5);
  assert.equal(stageOf(null, a, cfg, fn, { hot: "ホット", last_result: "未架電" }).st, 6);
});
t("流れの数え上げ：段ごとの件数・落ちた件数・理由の上位・段7＝段6で担当あり", () => {
  const f = funnelOf([{ st: 1, drop: "MQL 外" }, { st: 2, drop: "お断り" }, { st: 4, drop: "ICP スコア50点未満" }, { st: 6, drop: "", asg: true }, { st: 6, drop: "", asg: false }, { st: 5, drop: "アポ獲得条件に当てはまらない" }]);
  assert.deepEqual(f.map((x) => x.n), [6, 5, 4, 4, 3, 2, 1]);
  assert.deepEqual(f.map((x) => x.drop), [0, 1, 1, 0, 1, 1, 1]);
  assert.equal(f[1].top[0].why, "MQL 外"); assert.equal(f[6].top[0].why, "まだ配っていない"); assert.equal(f[0].no, 1);
});

t("段3の外す条件（2026-11-30）：既定は全部オン・前の設定（call が無い）も全部オン・オフにした条件では外さない", () => {
  assert.deepEqual(Object.values(cfg.call), CALL_RULES.map(() => true));
  const old = cleanCfg({ out: { kobu: false } }); assert.deepEqual(Object.values(old.call), CALL_RULES.map(() => true));
  const pre = { st: 2, flags: ["rej", "arch"] };
  assert.deepEqual(preApply(pre, cfg), { st: 2, drop: "お断り" });
  assert.deepEqual(preApply(pre, cleanCfg({ call: { rej: false } })), { st: 2, drop: "アーカイブ・リサイクル" });
  assert.equal(preApply(pre, cleanCfg({ call: { rej: false, arch: false } })), null);
  // MQL で落ちたもの（段1止まり）は段3の設定に関係なくそのまま
  assert.deepEqual(preApply({ st: 1, drop: "アプローチ禁止（SF）" }, cleanCfg({ call: {} })), { st: 1, drop: "アプローチ禁止（SF）" });
  assert.equal(preApply(null, cfg), null);
  // 段3を通れば段4以降の判定に進む
  const a = icpAttrs({ hires: 15, empText: "120名" });
  assert.equal(stageOf(preApply(pre, cleanCfg({ call: { rej: false, arch: false } })), a, cfg, () => true, {}).st >= 3, true);
  assert.equal(stageOf(preApply(pre, cfg), a, cfg, () => true, {}).st, 2);
});

console.log(`\n${n} ok / ${failed} NG`);
process.exit(failed ? 1 : 0);
