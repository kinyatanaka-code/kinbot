// 顧客リストの CSV 取り込みが、現場の量（2万行 × SF 2万社）で重くないかの確かめ（2026-12-01 福井さん「実運用で重すぎる」）
//   node dev/mccust_csv_perf_test.mjs
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";
import { csvRows, mergeCsv, warmNameKeys, applyEdits, custKeys } from "../server/mccust.js";

const N = SCALE.customers;
const head = ["取引先ID", "取引先名", "営業担当", "住所", "契約開始日", "契約更新日", "状態"];
const raw = rowsOf(N, (i) => [i % 3 ? "" : `001${String(i).padStart(12, "0")}`, `株式会社テスト${i}`, `担当${i % 40}`,
  `東京都千代田区丸の内${i % 9}-1`, "2025/4/1", "2026年4月1日", i % 5 ? "有効" : "解約"]);

// 取り込みは CSV を選んだときの1回だけなので、止まってよい上限は onceMs（100ms）
const parsed = await perf(`CSV ${N} 行を顧客の形に`, () => csvRows(head, raw), { ms: 500, block: BUDGET.onceMs });
const data = { rows: rowsOf(N, (i) => ({ id: `001${String(i * 2).padStart(12, "0")}AAA`, name: `株式会社テスト${i * 2}`, active: i % 4 !== 0 })) };
// 本番では SF の控えを作るとき・CSV を読んだときに、会社名キーを2000社ずつ手を放しながら先に作っておく（warmNameKeys）
await perf(`会社名キーの下ごしらえ ${N * 2} 社`, () => warmNameKeys([...data.rows.map((r) => r.name), ...parsed.rows.map((c) => c.name)]), { ms: 500 });
// 突き合わせは SF の控え（10分ごと）か CSV が変わったときの1回だけ。一覧を開くたびには控えた文字列を返すだけ（mergedBody）
await perf(`SF ${N} 社と CSV ${parsed.rows.length} 行を突き合わせ`, () => mergeCsv(data, { id: 1, rows: parsed.rows }), { ms: 300, block: BUDGET.onceMs });
// 手で外した・足した会社を重ねる（2026-12-10 福井さん「削除追加できるようにして」）。CSV か手の直しが変わったときだけ。直しは多くても数百件だが、2000件で測る
const edits = rowsOf(2000, (i) => i % 2 ? { id: i, op: "del", keys: custKeys({ names: [`株式会社テスト${i * 3}`] }), name: "", sfid: "" }
  : { id: i, op: "add", keys: custKeys({ names: [`手で足した会社${i}`] }), name: `手で足した会社${i}`, sfid: "" });
const eff = await perf(`CSV ${parsed.rows.length} 行に手の直し 2000 件を重ねる`, () => applyEdits({ id: 1, rows: parsed.rows }, edits), { ms: 300, block: BUDGET.onceMs });
await perf(`手の直しを重ねた ${eff.rows.length} 行と SF ${N} 社を突き合わせ`, () => mergeCsv(data, eff), { ms: 300, block: BUDGET.onceMs });
// CSV が無いとき（2026-12-14）：SF で有効な会社を元に手の直しを重ねる。SF の控えか直しが変わったときの1回だけ（mergedBody が控える）
//   外す側は SF の会社名（偶数の番号）に当てる
const sfEdits = edits.map((e) => (e.op === "del" ? { ...e, keys: custKeys({ names: [`株式会社テスト${e.id * 2}`] }) } : e));
const noCsv = await perf(`CSV なし：SF ${N} 社に手の直し 2000 件を重ねて突き合わせ`, () => mergeCsv(data, applyEdits(null, sfEdits)), { ms: 300, block: BUDGET.onceMs });
if (!noCsv.csv.sfBase || !noCsv.csv.removedN) throw new Error("CSV なしの顧客リストに手の直しが効いていません");
console.log("done");
