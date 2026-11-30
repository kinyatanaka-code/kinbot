// 「かける」に出さない会社の決まり（mcicp.js queueOut）の確かめ（2026-12-02 困ったボタン「リード状況アーカイブが出てくる 従業員13人とか出る」）
//   ・従業員数99名以下は出さない（2026-11-30）
//   ・今日かけるリストの人には、SF のリードの状況がアーカイブの会社を出さない（2026-12-02）
//   ・現場の量（30人が同時に開き、1回の「かける」で候補360件）で、サーバーを止めないか
//   node dev/mcqueue_gate_test.mjs
import assert from "node:assert/strict";
import { queueOut, sfArchived, empSmall99 } from "../server/mcicp.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const H = "人が決めた掛け直し";
const T = { today: true, human: H };

// 従業員数の読み方
assert.equal(empSmall99("13"), true);
assert.equal(empSmall99("１３人"), true, "全角の数字も読む");
assert.equal(empSmall99("従業員13名"), true);
assert.equal(empSmall99("10～50人"), true, "上も下も99以下の幅");
assert.equal(empSmall99("100～300"), false);
assert.equal(empSmall99("50～150"), null, "99をまたぐ幅は分からない");
assert.equal(empSmall99("50名以上"), null);
assert.equal(empSmall99(""), null);
console.log("ok 従業員数の読み方");

// SF のアーカイブの書き方
for (const v of ["アーカイブ", "99：アーカイブ", "99:アーカイブ", "LS:99", "99_trashlead"]) assert.equal(sfArchived(v), true, v);
for (const v of ["", null, "ジャッジ", "04：ジャッジ", "89：リサイクル", "NEW", "999"]) assert.equal(sfArchived(v), false, String(v));
console.log("ok アーカイブの書き方");

// 従業員数99名以下
assert.equal(queueOut({ emp_t: "13" }, T), "emp");
assert.equal(queueOut({ emp_t: "", emp_r: "13" }, T), "emp", "元の行に無ければ企業調査の人数");
assert.equal(queueOut({ emp_t: "250", emp_r: "13" }, T), "", "元の行の人数が先");
assert.equal(queueOut({ emp_t: "", emp_r: "" }, T), "", "分からない会社は出す");
assert.equal(queueOut({ emp_t: "13", next_at: new Date(), next_why: H }, T), "", "本人が決めた掛け直しは出す");
assert.equal(queueOut({ emp_t: "13", next_at: new Date(), next_why: "不在" }, T), "emp", "自動の掛け直しは外す");
assert.equal(queueOut({ emp_t: "13" }, { ...T, careermixer: true }), "", "キャリミキは外さない");
assert.equal(queueOut({ emp_t: "13", src: "cust" }, T), "", "顧客リストは外さない");
assert.equal(queueOut({ emp_t: "13" }, { today: false, human: H }), "emp", "今日かけるリストでない人も従業員数では外す");
console.log("ok 従業員数99名以下");

// SF のアーカイブ（今日かけるリストの人だけ）
assert.equal(queueOut({ emp_t: "300", st_sf: "アーカイブ" }, T), "arch");
assert.equal(queueOut({ emp_t: "300", st_b: "アーカイブ" }, T), "arch", "夜の読み直しが無ければ BALES の行の値");
assert.equal(queueOut({ emp_t: "300", st_sf: "04：ジャッジ", st_b: "アーカイブ" }, T), "", "夜に読み直した SF の値が先");
assert.equal(queueOut({ emp_t: "300", st_sf: "アーカイブ" }, { today: false, human: H }), "", "今日かけるリストでない人は今までどおり出す（オーナー決定 11/23）");
assert.equal(queueOut({ st_sf: "アーカイブ", next_at: new Date(), next_why: H }, T), "arch", "BALES から写した約束でもアーカイブは出さない");
assert.equal(queueOut({ st_sf: "アーカイブ" }, { ...T, careermixer: true }), "", "キャリミキは外さない");
assert.equal(queueOut({ st_sf: "アーカイブ", src: "cust" }, T), "", "顧客リストは外さない");
assert.equal(queueOut({ st_sf: "89：リサイクル" }, T), "", "リサイクルはここでは外さない（14日寝かせる決まりのほうで扱う）");
console.log("ok アーカイブ");

// 重さ：30人が同時に「かける」を開く（1人あたり候補は最大 300＋60 件）
const cand = rowsOf(360, (i) => ({ id: i, emp_t: i % 3 ? String(50 + i) : "", emp_r: i % 5 ? "120名" : "～50人未満",
  st_sf: i % 7 ? "02：担当者未接触" : null, st_b: i % 11 ? "" : "アーカイブ", next_at: i % 4 ? null : new Date(), next_why: i % 8 ? "不在" : H }));
const n = await perf(`候補360件×${SCALE.users}人の判定`, () => {
  let k = 0; for (let u = 0; u < SCALE.users; u++) k += cand.filter((r) => !queueOut(r, T)).length; return k;
}, { ms: 200 });
assert.ok(n > 0 && n < 360 * SCALE.users);
console.log("ok すべて合格");
