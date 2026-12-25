// CS管理の更新管理「来期以降」の試験（2026-12-16 福井さん「来期の更新管理画面で、すでに打ち合わせ予定があるものは進捗変更／来期以降の企業はすべて確度△をデフォルトに」）
// 確かめること：
//   ・来期以降の行は、確度が空なら △（DB には書かない）。手で「-」を選んだ行・今期の行はそのまま
//   ・来期以降で今より先の打ち合わせ予定（CS のカレンダー・架電の日程確定）がある会社は「日程調整済み」へ進む。
//     前へだけ進める・今期の会社は動かさない・前の更新で✕の会社は動かさない・下見（dry）は書かない・管理者だけ
//   ・CS管理を開くと裏で同じことをする
//   ・現場の量（顧客2万社・架電の日程3000件・予定2000件）で重くないか
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccsnext_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";
import { nextTermBooked, nextTermItems } from "../server/mccscall.js";
import { registerMcCs, rnOut, isNextTerm } from "../server/mccs.js";

let pass = 0;
const ok = (name) => { pass++; console.log("ok", name); };
const DAY = 864e5;
const NOW = Date.parse("2026-12-16T10:00:00+09:00");
const iso = (n, base = NOW) => new Date(base + n * DAY).toISOString();

// ---------- 1. 部品 ----------
{
  assert.equal(isNextTerm("2027-03", "2026-12-16"), true);
  assert.equal(isNextTerm("2027-02", "2026-12-16"), false, "2027/2 は今期（FY27＝2026/3〜2027/2）");
  assert.equal(isNextTerm("2028-05", "2026-12-16"), true, "再来期も来期以降");
  assert.equal(isNextTerm("2027-03", "2027-03-01"), false, "期が変われば今期");
  assert.equal(isNextTerm("", "2026-12-16"), false);
  ok("来期以降の見分け（3月はじまり）");

  const nx = `${new Date(Date.now() + 9 * 3600e3).getUTCFullYear() + 2}-05`;   // いつ回しても来期以降
  assert.deepEqual([rnOut({}, null, nx).kakudo, rnOut({}, null, nx).kakudoDef], ["△", true]);
  assert.deepEqual([rnOut({ kakudo: "-" }, null, nx).kakudo, rnOut({ kakudo: "〇" }, null, nx).kakudo, rnOut({ kakudo: "✕" }, null, nx).kakudoDef], ["-", "〇", false], "手で選んだ値は変えない");
  assert.equal(rnOut({}, null, "2020-05").kakudo, "", "過去・今期は空のまま");
  assert.equal(rnOut({}).kakudo, "", "更新月を渡さなければ既定は当てない（保存の前後の比べに使う）");
  ok("確度の既定 △");

  const items = [
    { aid: "A", cycle: "2027-05", stage: "", name: "あ" },
    { aid: "B", cycle: "2027-06", stage: "アプローチ中", name: "い" },
    { aid: "C", cycle: "2027-07", stage: "見積もり送付済み", name: "う" },
    { aid: "D", cycle: "2027-08", stage: "", name: "え" },
    { aid: "E", cycle: "2027-09", stage: "", name: "お" },
  ];
  const cal = new Map([["A", [{ start: iso(-3), title: "過ぎた予定" }, { start: iso(40), title: "あ 更新のお打ち合わせ", who: "担当A" }, { start: iso(10), title: "あ 定例" }]],
    ["C", [{ start: iso(5), title: "う 打ち合わせ" }]], ["D", [{ start: iso(-1), title: "え 昨日" }]]]);
  const scheds = new Map([["B", [{ sched_at: new Date(NOW + 3 * DAY), by_user: "担当B" }]], ["E", [{ sched_at: iso(-2) }]]]);
  const hits = nextTermBooked({ items, scheds, cal, now: NOW });
  assert.deepEqual(hits.map((h) => [h.aid, h.from, h.sched.src, h.sched.title]), [["A", "未アプローチ", "cal", "あ 定例"], ["B", "アプローチ中", "call", ""]],
    "先の予定がある会社だけ・いちばん近い予定・日程調整済みより先は除く・過ぎた予定は数えない");
  ok("打ち合わせ予定のある来期の会社");

  const rows = [{ aid: "A", end: "2027-05", live: true, name: "あ" }, { aid: "B", end: "2027-04", live: true, name: "い" }, { aid: "C", end: "2027-01", live: true, name: "う" },
    { aid: "D", end: "2027-06", live: false, name: "え" }, { aid: "L", end: "2027-06", live: true, name: "✕の会社" }];
  const sheet = [{ aid: "B", cycle: "2027-03", name: "い（シート）" }, { aid: "X", cycle: "2027-10", name: "リスト外" }, { aid: "C", cycle: "2026-06", name: "う" }];
  const renew = [{ aid: "B", cycle: "2027-03", stage: "アプローチ中" }, { aid: "L", cycle: "2026-07", stage: "", kakudo: "✕" }];
  const it = nextTermItems({ rows, sheet, renew, today: "2026-12-16" });
  assert.deepEqual(it.map((x) => [x.aid, x.cycle, x.stage, x.name]), [["A", "2027-05", "", "あ"], ["B", "2027-03", "アプローチ中", "い"], ["X", "2027-10", "", "リスト外"]],
    "今期の会社・live でない会社・前の更新で✕の会社は除く・同じ期にシートの行があればシートの月だけ");
  ok("来期の行のそろえ方（画面と同じ）");
}

// ---------- 2. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log(`skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`);
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body, query = {} } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, `道がありません：${m} ${url}`);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query }, res);
    return { code: res.code, ...res.body };
  };
  // 今日から見た今期・来期の月（いつ回しても同じ意味になるように）
  const t = new Date(Date.now() + 9 * 3600e3); const y = t.getUTCFullYear(), mo = t.getUTCMonth() + 1, fy0 = mo >= 3 ? y : y - 1;
  const NEXT1 = `${fy0 + 1}-05`, NEXT2 = `${fy0 + 1}-08`, NEXT3 = `${fy0 + 1}-10`, CUR = `${fy0 + 1}-02`;
  const cust = [
    { id: "001000000000001AAA", name: "株式会社あおば工業", active: true, inCsv: true, csvRow: { end: NEXT1 } },
    { id: "001000000000002AAA", name: "みなと物流株式会社", active: true, inCsv: true, csvRow: { end: NEXT2 } },
    { id: "001000000000003AAA", name: "株式会社さくら食品", active: true, inCsv: true, csvRow: { end: CUR } },
    { id: "001000000000004AAA", name: "株式会社つばめ電機", active: true, inCsv: true, csvRow: { end: NEXT3 } },
  ];
  const later = (n) => new Date(Date.now() + n * DAY).toISOString();
  let calReads = 0;
  const events = [
    { id: "e1", title: "【MOCHICA】株式会社あおば工業様 お打ち合わせ", start: later(20) },
    { id: "e2", title: "株式会社さくら食品様 定例", start: later(7) },                 // 今期の会社：動かさない
    { id: "e3", title: "株式会社つばめ電機様 定例", start: later(9) },                 // 段階がもう先：動かさない
    { id: "e4", title: "みなと物流様 打ち合わせ（辞退）", start: later(3), selfResponse: "declined" },   // 断った予定は数えない
  ];
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: (req) => req.user === "admin@example.com",
    custData: async () => ({ rows: cust, csv: true, sfBase: "", notes: [] }),
    listMembers: async () => [{ email: "cs@example.com", name: "担当A", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } }],
    sfQueryAll: async () => [], sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
    listCalendarEvents: async (owner, calId) => { if (calId !== "primary") throw new Error("x"); calReads++; return events; } });
  const [A, B, C, D] = ["001000000000001", "001000000000002", "001000000000003", "001000000000004"];
  const stageOf = async (aid, cy) => ((await pool.query(`SELECT stage FROM mc_cs_renew WHERE aid=$1 AND cycle=$2`, [aid, cy])).rows[0] || {}).stage || "";

  // 確度の既定（開く前に、つばめ電機の段階を先へ・みなと物流の確度を手で「-」にしておく）
  let ov = await call("GET", "/api/mochica/cs/overview");
  assert.equal(ov.code, 200);
  await new Promise((r) => setTimeout(r, 200));   // 開いたついでの裏の処理（1回目）が終わるのを待つ
  assert.equal(await stageOf(A, NEXT1), "日程調整済み", "開くと裏で、来期の打ち合わせ予定から進む");
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${D}`, { body: { stage: "見積もり送付済み", cycle: NEXT3 } })).code, 200);
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${B}`, { body: { kakudo: "-", cycle: NEXT2 } })).code, 200);
  const pr = await call("PUT", `/api/mochica/cs/renew/${D}`, { body: { memo: "見積もり待ち", cycle: NEXT3 } });
  assert.deepEqual([pr.rn.kakudo, pr.rn.kakudoDef], ["△", true], "別の列を直した返事でも、確度は既定の △");
  ov = await call("GET", "/api/mochica/cs/overview");
  const kk = Object.fromEntries(ov.rows.map((r) => [r.aid, r.rn.kakudo]));
  assert.deepEqual([kk[A], kk[B], kk[C], kk[D]], ["△", "-", "", "△"], "来期以降の空は △・手で「-」はそのまま・今期は空");
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mc_cs_renew WHERE kakudo='△'`)).rows[0].n, 0, "既定の △ は DB に書かない");
  ok("確度の既定 △（画面に出る形）");

  assert.equal((await call("POST", "/api/mochica/cs/renew/book-next", { body: { dry: true } })).code, 403, "管理者だけ");
  // 架電の日程確定（みなと物流）を足す：カレンダーは辞退した予定しか無いが、架電の日程で進む
  await pool.query(`INSERT INTO mc_cs_calls (aid, kind, result, sched_at, by_user) VALUES ($1,'renew','sched',$2,'担当A')`, [B, later(12)]);
  const dry = await call("POST", "/api/mochica/cs/renew/book-next", { user: "admin@example.com", body: { dry: true } });
  assert.deepEqual(dry.hits.map((h) => [h.aid, h.sched.src]), [[B, "call"]], "あおばは済み・さくらは今期・つばめは先の段階・辞退した予定は数えない");
  assert.equal(await stageOf(B, NEXT2), "", "下見では書かない");
  const run = await call("POST", "/api/mochica/cs/renew/book-next", { user: "admin@example.com", body: {} });
  assert.deepEqual(run.done.map((h) => [h.aid, h.from]), [[B, "未アプローチ"]]);
  assert.deepEqual([await stageOf(B, NEXT2), await stageOf(C, CUR), await stageOf(D, NEXT3)], ["日程調整済み", "", "見積もり送付済み"]);
  const h = await call("GET", `/api/mochica/cs/accounts/${A}`);
  assert.ok(h.history.some((x) => x.by_user === "自動（打ち合わせの予定）" && /未アプローチ → 日程調整済み（打ち合わせの予定 .*あおば工業様 お打ち合わせ」から）/.test(x.body)), "活動記録に理由を残す");
  const again = await call("POST", "/api/mochica/cs/renew/book-next", { user: "admin@example.com", body: {} });
  assert.equal(again.done.length, 0, "2回目は何もしない（前へだけ）");
  const reads = calReads;
  await call("GET", "/api/mochica/cs/overview"); await new Promise((r) => setTimeout(r, 50));
  assert.equal(calReads, reads, "裏の処理は30分に1回（カレンダーを読み直さない）");
  ok("来期の打ち合わせ予定から「日程調整済み」へ（下見・実行・前へだけ・管理者だけ）");
}

// ---------- 3. 重さ（顧客2万社・架電の日程3000件・予定2000件） ----------
{
  const N = SCALE.customers;
  const rows = rowsOf(N, (i) => ({ aid: "001" + String(i).padStart(12, "0"), name: `株式会社テスト${i}商事`, live: true, end: `20${26 + (i % 3)}-${String((i % 12) + 1).padStart(2, "0")}` }));
  const sheet = rowsOf(500, (i) => ({ aid: rows[i * 7].aid, cycle: "2027-04", name: rows[i * 7].name }));
  const renew = rowsOf(SCALE.history, (i) => ({ aid: rows[i % N].aid, cycle: rows[i % N].end, stage: i % 5 ? "" : "アプローチ中", kakudo: i % 50 ? "" : "✕" }));
  const items = await perf(`顧客 ${N} 社から来期の行をそろえる`, () => nextTermItems({ rows, sheet, renew, today: "2026-12-16" }), { ms: 300, block: BUDGET.onceMs });
  const scheds = new Map(rowsOf(3000, (i) => [rows[i * 5].aid, [{ sched_at: iso((i % 40) - 20) }]]));
  const cal = new Map(rowsOf(2000, (i) => [rows[i * 9].aid, [{ start: iso((i % 60) - 10), title: "t" }]]));
  const hits = await perf(`来期 ${items.length} 行で予定を当てる`, () => nextTermBooked({ items, scheds, cal, now: NOW }), { ms: 100, block: BUDGET.onceMs });
  assert.ok(hits.length > 0);
  ok(`重さ（顧客${N}社・来期${items.length}行・当たり${hits.length}社）`);
}
console.log(`\nすべて ok（${pass} 件）`);
