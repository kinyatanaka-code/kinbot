// 人ごとの「過去の履歴を伏せる」の確かめ（2026-12-09 福井さん「小賀坂さんの MOCHICALL には架電履歴を出さない。kincall 準拠で」）
//   node dev/mcblind_person_test.mjs
import assert from "node:assert/strict";
import { blindOn } from "../server/mcblind.js";
import { blindPersonOf } from "../server/mcprefs.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} ${name}`); };

const show = { hide_history: false, hide_scope: "all" }, intern = { hide_history: true, hide_scope: "intern" };
await ok("伏せる人：どのリストでも伏せる（見せるリスト・インターンだけのリスト・リストなしでも）", () => {
  assert.equal(blindOn(show, { person: true, intern: false }), true);
  assert.equal(blindOn(intern, { person: true, intern: false }), true);
  assert.equal(blindOn(null, { person: true }), true);
});
await ok("管理者は伏せる人にしても見える・伏せる人でなければ今までどおり", () => {
  assert.equal(blindOn(show, { admin: true, person: true }), false);
  assert.equal(blindOn(show, { person: false }), false);
  assert.equal(blindOn(intern, { person: false, intern: false }), false);
  assert.equal(blindOn(intern, { person: false, intern: true }), true);
});

// 偽物の DB：mc_ui_prefs の key='blind' の行だけ返す。何回読みに来たかを数える
let reads = 0;
const people = rowsOf(SCALE.people || 30, (i) => ({ who: `p${i}@x.jp`, val: { on: i % 3 === 0 } }));
const pool = { query: async () => { reads++; return { rows: people }; } };
await ok("オンの人だけ伏せる・メールの大文字小文字はそろえる・空は伏せない", async () => {
  assert.equal(await blindPersonOf("P0@x.jp", pool), true);
  assert.equal(await blindPersonOf("p1@x.jp", pool), false);
  assert.equal(await blindPersonOf("", pool), false);
});
await ok("1分は覚えておき、架電画面を開くたびに DB を読みに行かない", async () => {
  const r0 = reads;
  for (let i = 0; i < 100; i++) await blindPersonOf(`p${i % 30}@x.jp`, pool);
  assert.equal(reads, r0);
});
// 重さ：30人が同時に架電画面を開く × 3万件のリードで伏せるかを決める
await perf(`伏せるかの判定 ${SCALE.leads || 30000} 件 × 30人`, async () => {
  const leads = rowsOf(SCALE.leads || 30000, (i) => (i % 5 ? show : intern));
  for (let p = 0; p < 30; p++) { const person = await blindPersonOf(`p${p}@x.jp`, pool); for (const l of leads) blindOn(l, { person, intern: false }); }
}, { ms: 300 });
console.log(`done ${n}`);
