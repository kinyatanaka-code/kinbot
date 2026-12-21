// CS管理の「採用担当者の顔」（server/mccsface.js）の試験（2026-12-21 福井さん「MiiTel 録画から相手の Zoom の顔を切り抜いて担当者の欄に」）
// 確かめること：
//   ・AI の答えから、先方の人で、箱が正しいものだけ残す（当社の人・小さすぎる箱・画面いっぱいの箱・番号の外れた絵は捨てる）。同じ名前は大きい1つ
//   ・AI は既定で止まっている（MCCS_FACE_AI が無ければ 403）。会社の録画でないもの・見た録画は AI を呼ばない。1日の上限
//   ・保存：同じ名前は新しい録画で置きかえ、古い録画では置きかえない。外した顔はよみがえらない。JPEG でないもの・大きすぎるものは入れない
//   ・メンバーでない人は使えない
//   ・現場の量（会議3万件・顔2000枚）で重くないか
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccsface_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, SCALE } from "./mcperf.mjs";
import { faceKey, faceParse } from "../server/mccsface.js";
import { registerMcCs } from "../server/mccs.js";

let pass = 0;
const ok = (name) => { pass++; console.log("ok", name); };

// ---------- 1. 部品 ----------
{
  assert.equal(faceKey("山田　太郎 さん"), "山田太郎");
  assert.equal(faceKey("Ｙａｍａｄａ Taro"), "yamadataro");
  assert.equal(faceKey(""), "");
  const ans = { faces: [
    { frame: 0, name: "野口 一仁", side: "customer", box: [100, 100, 300, 260] },
    { frame: 2, name: "野口一仁", side: "customer", box: [100, 100, 400, 360] },   // 同じ人で大きい方を残す
    { frame: 1, name: "担当A", side: "staff", box: [100, 100, 300, 260] },        // 当社の人
    { frame: 1, name: "", side: "customer", box: [500, 500, 520, 510] },          // 小さすぎる
    { frame: 1, name: "画面共有", side: "customer", box: [0, 0, 1000, 1000] },     // 画面いっぱい
    { frame: 5, name: "外れ", side: "customer", box: [100, 100, 300, 300] },       // 無い絵
    { frame: 0, name: "箱がおかしい", side: "customer", box: [100, 100, 1300, 300] },
    { frame: 1, name: "", side: "customer", box: [600, 600, 800, 760] },
  ] };
  const f = faceParse(ans, 3);
  assert.deepEqual(f.map((x) => [x.frame, x.name]), [[2, "野口一仁"], [1, ""]]);
  assert.deepEqual(faceParse("```json\n" + JSON.stringify(ans) + "\n```", 3).length, 2, "コードの囲みがあっても読む");
  assert.deepEqual(faceParse("壊れた", 3), []);
  assert.deepEqual(faceParse(null, 3), []);
  ok("AI の答えのそろえ方");
}

// ---------- 2. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log(`skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`);
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, participants TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put", "delete"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body, query = {} } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, `道がありません：${m} ${url}`);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query }, res);
    return { code: res.code, ...res.body };
  };
  const cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", active: true, inCsv: true }, { id: "001000000000002AAA", name: "みなと物流", active: true, inCsv: true }];
  const asked = [];
  let answer = { faces: [{ frame: 0, name: "野口 一仁", side: "customer", box: [100, 100, 300, 260] }, { frame: 1, name: "担当A", side: "staff", box: [100, 100, 300, 260] }] };
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: () => false,
    custData: async () => ({ rows: cust, csv: true, sfBase: "", notes: [] }), csvAccounts: async () => [], custVer: () => 0,
    listMembers: async () => [{ email: "cs@example.com", name: "担当A", active: true, businesses: ["MOCHICA"], biz_roles: { MOCHICA: ["cs"] } },
      { email: "doc@example.com", name: "DOCの人", active: true, businesses: ["DOC"] }],
    faceAccTtl: 0,   // 試験では SF の取引先の一覧を毎回読み直す
    askVision: async (prompt, frames) => { asked.push({ prompt, n: frames.length }); return { status: 200, json: answer }; } });
  const A = "001000000000001", B = "001000000000002";
  const jpg = (n) => "data:image/jpeg;base64," + "A".repeat(n);
  await pool.query(`INSERT INTO mochica_miitel_events (id, title, started_at, payload) VALUES
    ('v1', '【MOCHICA】株式会社あおば工業様 定例', now() - interval '3 days', '{"mt_video":{"fileId":"f1"}}'),
    ('v2', '【MOCHICA】株式会社あおば工業様 初回レクチャー', now() - interval '40 days', '{"mt_video":{"fileId":"f2"}}'),
    ('v3', '【MOCHICA】株式会社あおば工業様 録画なし', now() - interval '5 days', '{}'),
    ('v4', 'みなと物流 定例', now() - interval '2 days', '{"mt_video":{"fileId":"f4"}}')`);

  await pool.query(`UPDATE mochica_miitel_events SET participants = 'ネオキャリア 担当A, あおば 野口' WHERE id = 'v1'`);
  assert.equal((await call("GET", `/api/mochica/cs/faces/${A}`, { user: "other@example.com" })).code, 403, "メンバーでない人");
  let g = await call("GET", `/api/mochica/cs/faces/${A}`);
  assert.equal(g.code, 200);
  assert.deepEqual([g.ai, g.faces.length, g.videos.map((v) => v.id)], [false, 0, ["v1", "v2"]], "録画のある会議だけ・新しい順");
  delete process.env.MCCS_FACE_AI;
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v1", frames: [jpg(100)] } })).code, 403, "AI は既定で止まっている");
  assert.equal(asked.length, 0);
  ok("AI は既定で止まっている");

  process.env.MCCS_FACE_AI = "1"; process.env.MCCS_FACE_AI_DAILY = "2";
  g = await call("GET", `/api/mochica/cs/faces/${A}`);
  assert.deepEqual([g.ai, g.left], [true, 2]);
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v4", frames: [jpg(100)] } })).code, 400, "よその会社の録画");
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v1", frames: ["data:image/png;base64,AAAA"] } })).code, 400, "JPEG でない絵");
  assert.equal(asked.length, 0);
  let f = await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v1", frames: [jpg(100), jpg(100)], hint: ["野口 一仁"] } });
  assert.equal(f.code, 200);
  assert.deepEqual(f.faces.map((x) => x.name), ["野口 一仁"], "当社の人は外す");
  assert.equal(asked.length, 1); assert.equal(asked[0].n, 2);
  assert.match(asked[0].prompt, /株式会社あおば工業/); assert.match(asked[0].prompt, /担当A/); assert.match(asked[0].prompt, /野口 一仁/);
  assert.match(asked[0].prompt, /あおば 野口/, "MiiTel の参加者の名前も渡す");
  assert.doesNotMatch(asked[0].prompt, /DOCの人/, "当社の人の名前は MOCHICA のメンバーだけ");
  f = await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v1", frames: [jpg(100)] } });
  assert.deepEqual([f.code, f.already, asked.length], [200, true, 1], "見た録画は AI を呼ばない");
  ok("録画を AI に見せる（会社の録画だけ・1回だけ）");

  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}`, { body: { meeting: "v1", items: [{ name: "x", img: "javascript:alert(1)" }] } })).code, 400, "JPEG でない");
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}`, { body: { meeting: "v1", items: [{ name: "x", img: jpg(50000) }] } })).code, 400, "大きすぎる");
  const t1 = new Date(Date.now() - 3 * 864e5).toISOString(), t0 = new Date(Date.now() - 40 * 864e5).toISOString();
  let s = await call("POST", `/api/mochica/cs/faces/${A}`, { body: { meeting: "v1", meetingAt: t1, items: [{ name: "野口 一仁", img: jpg(10) }, { name: "", img: jpg(11) }] } });
  assert.deepEqual([s.code, s.saved], [200, 2]);
  s = await call("POST", `/api/mochica/cs/faces/${A}`, { body: { meeting: "v2", meetingAt: t0, items: [{ name: "野口一仁さん", img: jpg(12) }] } });
  assert.equal(s.saved, 0, "古い録画の顔では置きかえない");
  g = await call("GET", `/api/mochica/cs/faces/${A}`);
  assert.deepEqual(g.faces.map((x) => x.name).sort(), ["", "野口 一仁"]);
  assert.equal(g.faces.find((x) => x.name === "野口 一仁").img, jpg(10));
  assert.deepEqual(g.videos.map((v) => [v.id, v.scanned]), [["v1", true], ["v2", false]]);
  assert.equal((await call("GET", `/api/mochica/cs/faces/${B}`)).faces.length, 0, "よその会社には出ない");
  ok("顔を保存する（新しい録画で置きかえ・古い録画では置きかえない）");

  const id = g.faces.find((x) => x.name === "野口 一仁").id;
  assert.equal((await call("POST", `/api/mochica/cs/faces/${B}/${id}/hide`)).hidden, 0, "よその会社の顔は外せない");
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}/${id}/hide`)).hidden, 1);
  s = await call("POST", `/api/mochica/cs/faces/${A}`, { body: { meeting: "v9", meetingAt: new Date().toISOString(), items: [{ name: "野口 一仁", img: jpg(13) }] } });
  assert.equal(s.saved, 0, "外した顔は新しい録画でもよみがえらない");
  assert.deepEqual((await call("GET", `/api/mochica/cs/faces/${A}`)).faces.map((x) => x.name), [""]);
  ok("違う顔を外す");

  // 1日の上限（v1 で1本使った。上限2なので v2 まで）
  answer = { faces: [] };
  f = await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v2", frames: [jpg(100)] } });
  assert.deepEqual([f.code, f.faces.length], [200, 0]);
  await pool.query(`INSERT INTO mochica_miitel_events (id, title, started_at, payload) VALUES ('v5', '株式会社あおば工業 定例', now() - interval '1 days', '{"mt_video":{"fileId":"f5"}}')`);
  assert.equal((await call("POST", `/api/mochica/cs/faces/${A}/find`, { body: { meeting: "v5", frames: [jpg(100)] } })).code, 429, "1日の上限");
  assert.equal((await call("GET", `/api/mochica/cs/faces/${A}`)).left, 0);
  ok("1日の上限");

  // SF の取引先 ID でも当てる（題名に会社名が無い会議）
  await pool.query(`INSERT INTO mochica_miitel_events (id, title, started_at, payload) VALUES
    ('s1', '定例（担当：山田）', now() - interval '1 hours', '{"mt_video":{"fileId":"s1"},"mt_cal":{"sf":{"accountId":"001000000000001AAA"}}}'),
    ('s2', '定例', now() - interval '2 hours', '{"mt_video":{"fileId":"s2"},"mt_cal":{"sf":{"accountId":"001000000000002AAA"}}}'),
    ('s3', '録画なし', now() - interval '3 hours', '{"mt_cal":{"sf":{"accountId":"001000000000001AAA"}}}'),
    ('v1x', '株式会社あおば工業 再掲', now() - interval '4 hours', '{"mt_video":{"fileId":"x"},"mt_cal":{"sf":{"accountId":"001000000000001AAA"}}}')`);
  g = await call("GET", `/api/mochica/cs/faces/${A}`);
  assert.deepEqual(g.videos.map((v) => v.id).slice(0, 2), ["s1", "v1x"], "取引先で当たる録画も新しい順に入る・同じ会議は1つ");
  assert.ok(!g.videos.some((v) => ["s2", "s3"].includes(v.id)), "よその取引先・録画の無い会議は入らない");
  assert.equal(new Set(g.videos.map((v) => v.id)).size, g.videos.length);
  assert.deepEqual((await call("GET", `/api/mochica/cs/faces/${B}`)).videos.map((v) => v.id), ["s2", "v4"]);
  ok("SF の取引先 ID でも録画を当てる");

  // ---------- 3. 重さ（会議3万件・顔2000枚） ----------
  await pool.query(`INSERT INTO mochica_miitel_events (id, title, started_at, payload)
    SELECT 'w' || g, CASE WHEN g % 300 = 0 THEN '株式会社あおば工業 定例 ' || g ELSE '会社' || g || ' 打ち合わせ' END, now() - (g % 700) * interval '1 day',
      jsonb_build_object('mt_video', jsonb_build_object('fileId', 'f' || g), 'mt_phrases', repeat('文字起こし', 200)) FROM generate_series(1, ${SCALE.leads}) g`);
  await pool.query(`INSERT INTO mc_cs_faces (aid, nkey, name, img) SELECT 'n:' || (g % 500), 'k' || g, '人' || g, '${jpg(4000)}' FROM generate_series(1, 2000) g`);
  // PGlite は同じ Node の中で動くので、DB の時間も「止まった時間」に入る（本番の PostgreSQL では入らない）。止まった時間の上限は広げ、全体の時間で見る
  const p = await perf(`会議 ${SCALE.leads} 件・顔 2000 枚で会社の顔と録画を読む`, () => call("GET", `/api/mochica/cs/faces/${A}`), { ms: 1000, block: 1000 });
  assert.ok(p.videos.length > 0 && p.videos.length <= 10);
  ok("重さ");
}
console.log(`\n${pass} 件 ok`);
