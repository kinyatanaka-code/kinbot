// リスト管理の表示項目（public/mccols.js・server/mcprefs.js）の確かめと、現場の量で重くないかの確かめ（2026-12-01 福井さん）
//   node dev/mccols_test.mjs
import assert from "node:assert/strict";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";
import "../public/mccols.js";
import { cleanCols, registerMcPrefs } from "../server/mcprefs.js";

const C = globalThis.mcCols;
const labelOf = (k) => ({ companyTel1: "電話番号", personalTel: "電話" }[k] || k);
// Bales のリスト（電話は companyTel1）と、電話の項目名が違うリスト（personalTel）
const VIEW = [["会社名", "companyName"], ["電話番号", "companyTel1"], ["担当者名", "targetName"], ["最終活動日", "lastActivityAt"], ["最終活動タイプ", "lastActivityTypeText"], ["最終活動コメント", "lastActivityComment"], ["所有者", "operatorName"]].map(([label, key]) => ({ label, key }));
const A = { list_key: "bales:a", view: VIEW, cols: [...VIEW.map((v) => ({ key: v.key, n: 10 })), { key: "industry", n: 8 }, { key: "email", n: 3 }] };
const B = { list_key: "csv:b", view: VIEW.map((v) => (v.key === "companyTel1" ? { ...v, key: "personalTel" } : v)), cols: [{ key: "companyName", n: 5 }, { key: "personalTel", n: 5 }] };

// おすすめの並び：今までの表と同じ（アポ確率・SF が左、次回アクションは入っている行があるときだけ）
const base = VIEW.map((v) => ({ key: v.key, label: v.label }));
assert.deepEqual(C.defaults(base, false).map((c) => c.label), ["アポ確率", "SF", "会社名", "電話番号", "担当者名", "最終活動日", "最終架電結果", "最終活動コメント", "所有者"]);
assert.deepEqual(C.defaults(base, true).map((c) => c.key).slice(-2), ["__nx", "operatorName"]);
// 見出しが1つも当たらないリストは、そのリストの列をそのまま
assert.deepEqual(C.defaults([{ key: "x", label: "X" }], false).map((c) => c.key), ["__apo", "__sf", "x", "__cr"]);
// 前の作り（リストごとに覚えた列）：最終活動日の右に最終架電結果を入れ、アポ確率・SF を左に
assert.deepEqual(C.legacy([{ key: "companyName", label: "会社名" }, { key: "lastActivityAt", label: "最終活動日" }, { key: "email", label: "email" }], true).map((c) => c.key),
  ["__apo", "__sf", "companyName", "lastActivityAt", "__cr", "email", "__nx"]);
console.log("ok おすすめ・前の作り");

// 選んだ並びを、どのリストにも同じ順で当てはめる。項目名が違っても見出しが同じなら当てる。無い項目は出さない
const pref = [{ key: "__cr", label: "最終架電結果" }, { key: "companyTel1", label: "電話番号" }, { key: "companyName", label: "会社名" }, { key: "industry", label: "業種" }, { key: "__hot", label: "ホット度" }];
assert.deepEqual(C.resolve(pref, A, labelOf).map((c) => c.key), ["__cr", "companyTel1", "companyName", "industry", "__hot"]);
assert.deepEqual(C.resolve(pref, B, labelOf).map((c) => c.key), ["__cr", "personalTel", "companyName", "__hot"]);   // 電話は personalTel で・業種は B に無いので出さない
assert.equal(C.resolve(pref, A, labelOf).find((c) => c.key === "industry").label, "業種");   // そのほかの項目は、選んだときの見出しのまま
// 「そのほか」の見出しは当て推量なので、見出しでは当てない（電話・メールが別の項目に化けない）
assert.deepEqual(C.resolve([{ key: "zzz", label: "電話" }], B, labelOf), []);
// 同じ項目を2回は出さない（key と見出しの両方で当たっても1つ）
assert.deepEqual(C.resolve([{ key: "personalTel", label: "電話番号" }, { key: "companyTel1", label: "電話番号" }], B, labelOf).map((c) => c.key), ["personalTel"]);
console.log("ok 全部の表で同じ並び");

// 並べ替え・保存の形
assert.deepEqual(C.move(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
assert.deepEqual(C.move(["a", "b", "c"], 2, -5), ["c", "a", "b"]);   // はみ出したら端へ
assert.deepEqual(C.move(["a", "b"], 5, 0), ["a", "b"]);
const many = rowsOf(50, (i) => ({ key: `k${i % 40}`, label: "x".repeat(200) }));
assert.equal(C.clean(many).length, C.MAX); assert.equal(C.clean(many)[0].label.length, 80);
assert.deepEqual(cleanCols(many), C.clean(many));   // 画面とサーバーで同じ決まり
assert.equal(cleanCols("x"), null); assert.equal(cleanCols([]), null); assert.equal(cleanCols([{ key: " " }]), null);
console.log("ok 並べ替え・保存の形");

// サーバーの道：人ごとに分かれる・知らない設定は断る・空で送ると消える
function fakeDb() {
  const m = new Map(); let q = 0;
  return { m, get q() { return q; }, query: async (sql, p = []) => { q++; const s = sql.replace(/\s+/g, " ");
    if (/^CREATE TABLE/.test(s)) return { rows: [] };
    if (/^SELECT val/.test(s)) { const v = m.get(p[0] + "|" + p[1]); return { rows: v ? [{ val: JSON.parse(v), updated_at: new Date() }] : [] }; }
    if (/^DELETE/.test(s)) { m.delete(p[0] + "|" + p[1]); return { rows: [] }; }
    if (/^INSERT/.test(s)) { m.set(p[0] + "|" + p[1], p[2]); return { rows: [] }; }
    throw new Error("想定外の SQL: " + s); } };
}
const routes = {}, db = fakeDb();
const app = { get: (p, h) => { routes["GET " + p] = h; }, put: (p, h) => { routes["PUT " + p] = h; } };
const guard = (fn) => async (req, res) => { if (!req.user) return res.status(401).json({ error: "ログインしてください" }); await fn(req, res); };
registerMcPrefs(app, { guard, me: (req) => String(req.user || "").toLowerCase(), pool: db });
const call = async (m, user, key, body) => { let st = 200, out = null; const res = { status(s) { st = s; return this; }, json(j) { out = j; return this; } };
  await routes[`${m} /api/mccall/ui-prefs/:key`]({ user, params: { key }, body }, res); return { st, out }; };
assert.equal((await call("GET", "a@x", "bales-cols")).out.val, null);
assert.equal((await call("PUT", "a@x", "bales-cols", { val: pref })).st, 200);
assert.deepEqual((await call("GET", "A@x", "bales-cols")).out.val, cleanCols(pref));   // メールの大文字小文字は同じ人
assert.equal((await call("GET", "b@x", "bales-cols")).out.val, null);                 // ほかの人には効かない
assert.equal((await call("PUT", "a@x", "other", { val: pref })).st, 400);             // 知らない設定は断る
assert.equal((await call("PUT", "a@x", "bales-cols", { val: "x" })).st, 400);         // 形が違うものは断る
assert.equal((await call("PUT", "a@x", "bales-cols", { val: rowsOf(400, (i) => ({ key: `k${i}`, label: "x".repeat(80) })) })).st, 413);
assert.equal((await call("GET", "", "bales-cols")).st, 401);
assert.equal((await call("PUT", "a@x", "bales-cols", { val: null })).st, 200);        // おすすめに戻す＝行を消す
assert.equal((await call("GET", "a@x", "bales-cols")).out.val, null);
console.log("ok サーバーの道");

// 重さ：リストの項目は Bales の取り込みで数百〜千ほど（次回アクションの番号付きの項目が増える）。多い方で 3,000 項目で測る
//   ① 表を開くたびに走る当てはめ（30項目×3,000項目）② 表示項目の窓を開いたときの選べる項目づくり ③ 1ページ100行×30列の並べ替えで使う move
const bigCols = rowsOf(3000, (i) => ({ key: `nextActions.${i}.content`, n: 3000 - i }));
const BIG = { ...A, cols: [...A.cols, ...bigCols] };
const bigPref = C.clean([...pref, ...rowsOf(30, (i) => ({ key: `nextActions.${i * 50}.content`, label: `次回${i}` }))]);
await perf(`表を開くときの当てはめ ${C.MAX}項目×${BIG.cols.length}項目`, () => { for (let k = 0; k < 10; k++) C.resolve(bigPref, BIG, labelOf); }, { ms: 50 });
await perf(`表示項目の窓の選べる項目 ${BIG.cols.length}項目`, () => C.choices(BIG, labelOf), { ms: 50 });
// ④ サーバー：30人が同時に開く（読む）＋保存する。1回は主キーで1行だけ読み書きする
const users = rowsOf(SCALE.users, (i) => `u${i}@x`);
await perf(`サーバーの読み書き ${SCALE.users}人が同時に開いて保存`, () => Promise.all(users.flatMap((u) => [call("GET", u, "bales-cols"), call("PUT", u, "bales-cols", { val: bigPref })])), { ms: 200 });
assert.equal(db.m.size, SCALE.users);
console.log("done");
