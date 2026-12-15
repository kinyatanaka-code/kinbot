// SHOBO の CS管理（server/mccs.js）の試験（2026-12-10 福井さん「第1段階を中心に実装」）
// 確かめること：
//   ・顧客リストの会社に、担当・フェーズ・タスクの数が重なる／直した項目だけが変わり、活動記録に残る
//   ・タスクと要望は消さずに「完了」の印で残る／メンバーでない人は使えない／フェーズの列は管理者だけ
//   ・CSV の取り込み：下見では書かない・「空いている項目だけ」は手で入れた内容を変えない・「上書き」でも CSV が空の項目は消さない
//   ・AI（議事録から要望を拾う）は既定で止まっている／動かしても同じ議事録は1回だけ読み、1日の上限で止まる
//   ・現場の量（顧客2万社）で重くないか
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccs_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";
import { registerMcCs, titleHasCompany, csMerge, acctIndex, RENEW_STAGES, planPrice, rnGross, cleanPatch, cleanPhases, impMap, impRows, impPlan, voiceParse, meetingText, aidOk, aidOf, PHASES_DEFAULT, prevMon, fitEnd, rowEnd } from "../server/mccs.js";

let pass = 0;
const ok = (name) => { pass++; console.log("ok", name); };

// ---------- 1. DB を使わない部品 ----------
{
  assert.equal(aidOk("001000000000001"), true); assert.equal(aidOk("n:あおば工業"), true); assert.equal(aidOk("00Q000000000001"), false); assert.equal(aidOk(""), false);
  assert.equal(aidOf({ id: "001000000000001AAA" }), "001000000000001"); assert.equal(aidOf({ id: "", key: "あおば工業" }), "n:あおば工業"); assert.equal(aidOf({}), "");
  const rows = csMerge([{ id: "001000000000001AAA", name: "株式会社あおば工業", active: true, owner: "営業A", renew: "2027-01-31" }, { id: "", key: "みなと物流", name: "みなと物流", inCsv: true }, { id: "001000000000003AAA", name: "解約した会社", active: false }, { name: "鍵のない行" }],
    new Map([["001000000000001", { cs_owner: "担当A", phase: "定着", rank: "A", next_action: "更新の意向を聞く", next_due: "2026-12-20", memo: "m" }]]), new Map([["001000000000001", 2]]), new Map([["n:みなと物流", 1]]));
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0].owner, rows[0].phase, rows[0].rank, rows[0].due, rows[0].tasks, rows[0].live, rows[0].sfOwner], ["担当A", "定着", "A", "2026-12-20", 2, true, "営業A"]);
  assert.deepEqual([rows[1].aid, rows[1].live, rows[1].voices, rows[1].owner], ["n:みなと物流", true, 1, ""]);
  assert.equal(rows[2].live, false);
  // 顧客リストがあれば、SF で有効でも顧客リストに無い会社はお客様にしない（2026-12-10 福井さん「この CSV の企業が正しい顧客リスト」）
  //   2026-12-14 福井さん「それ以外の企業は入れないで」：CSV に無い会社は行ごと返さない
  assert.deepEqual(csMerge([{ id: "001000000000001AAA", name: "A", active: true }, { id: "001000000000002AAA", name: "B", active: false, inCsv: true }], undefined, undefined, undefined, true).map((r) => [r.name, r.live]), [["B", true]]);
  // 更新の段階は「会社|有料終了月」で当てる。終了月が進むと前の段階は使わない。アカウントの数も重ねる
  const cr = [{ id: "001000000000002AAA", name: "B", inCsv: true, csvRow: { name: "株式会社B", end: "2027-02", plan: "スタンダード" } }];
  const rn = new Map([["001000000000002|2027-02", { stage: "日程調整済み", updated_by: "担当A" }], ["001000000000002|2026-02", { stage: "サーカス回収" }]]);
  const m1 = csMerge(cr, undefined, undefined, undefined, true, rn, new Map([["001000000000002", 2]]))[0];
  assert.deepEqual([m1.end, m1.plan, m1.rnStage, m1.rnBy, m1.users], ["2027-02", "スタンダード", "日程調整済み", "担当A", 2]);
  assert.equal(csMerge([{ ...cr[0], csvRow: { end: "2028-02" } }], undefined, undefined, undefined, true, rn)[0].rnStage, "");
  assert.equal(RENEW_STAGES.length, 8); assert.equal(RENEW_STAGES[0], "未アプローチ"); assert.equal(RENEW_STAGES[7], "サーカス回収");
  // CSV のアカウント（同じ会社に2つ）を会社に当てる。CSV に無い会社のアカウント・外した会社のものは数えない
  const ai = acctIndex([...cr, { id: "001000000000003AAA", name: "SFだけ", active: true }], [{ name: "株式会社B", mcid: "1" }, { name: "Ｂ株式会社", mcid: "2" }, { name: "SFだけ", mcid: "3" }]);
  assert.deepEqual(ai.rows.map((x) => [x.aid, x.mcid]), [["001000000000002", "1"], ["001000000000002", "2"]]); assert.equal(ai.count.get("001000000000002"), 2);
  ok("会社に CS の項目を重ねる");

  assert.deepEqual(cleanPatch({ rank: "ａ", due: "2026-12-20", owner: "  担当A\n", zzz: 1 }).p, { rank: "A", next_due: "2026-12-20", cs_owner: "担当A" });
  assert.ok(cleanPatch({ rank: "Z" }).error); assert.ok(cleanPatch({ due: "12/20" }).error);
  assert.deepEqual(cleanPatch({ due: "" }).p, { next_due: null });
  assert.deepEqual(cleanPhases("導入準備、 初期設定,運用開始\n導入準備"), ["導入準備", "初期設定", "運用開始"]);
  ok("直す項目のそろえ方");

  const head = ["取引先ID", "会社名", "担当", "担当者", "フェーズ", "確度", "次回アクション", "次回アクション日", "備考", "最終更新日"];
  const m = impMap(head);
  assert.deepEqual([m.sfid, m.name, m.owner, m.phase, m.rank, m.next, m.due, m.memo], [0, 1, 2, 4, 5, 6, 7, 8]);   // 「担当者」（先方の人）は担当にしない
  const p = impRows(head, [["001000000000001AAA", "", "担当B", "先方の人", "運用開始", "ｓ", "相談会の案内", "2026/12/5", "備考\nです", ""], ["", "みなと物流（株）", "", "", "", "X", "", "45000", "", ""], ["", "", "x", "", "", "", "", "", "", ""]]);
  assert.equal(p.rows.length, 2);
  assert.deepEqual([p.rows[0].sfid, p.rows[0].cs_owner, p.rows[0].rank, p.rows[0].next_due, p.rows[0].memo], ["001000000000001", "担当B", "S", "2026-12-05", "備考\nです"]);
  assert.deepEqual([p.rows[1].rank, p.rows[1].next_due], ["", "2023-03-15"]);
  assert.ok(impRows(["担当", "フェーズ"], [["a", "b"]]).error); assert.ok(impRows(["会社名", "電話"], [["a", "b"]]).error);
  const plan = await impPlan([...p.rows, { sfid: "", name: "株式会社みなと物流" }, { sfid: "", name: "知らない会社" }], [{ id: "001000000000001AAA", name: "株式会社あおば工業" }, { id: "", key: "みなと物流", name: "みなと物流" }]);
  assert.deepEqual([plan.hit.length, plan.miss, plan.dup, plan.hit[1].aid], [2, ["知らない会社"], 1, "n:みなと物流"]);
  ok("CSV の列の当て方・会社の当て方");

  assert.deepEqual(voiceParse('```json\n{"items":[{"kind":"問い合わせ","title":"面接の日程をまとめて送れるか","detail":"d","quote":"q"},{"kind":"ほか","title":"x"},{"title":""},"文字"]}\n```').map((v) => [v.kind, v.title]), [["問い合わせ", "面接の日程をまとめて送れるか"], ["要望", "x"]]);
  assert.deepEqual(voiceParse("JSON ではない"), []);
  const mt = meetingText({ mt_summary: [{ title: "決まったこと", content: "来月から使う" }], mt_phrases: { list: [{ speaker_name: "先方", text: "一覧を絞りたい" }, { speaker: { name: "当社" }, phrase: "確認します" }] } });
  assert.equal(mt.minutes, "決まったこと\n来月から使う"); assert.equal(mt.transcript, "先方：一覧を絞りたい\n当社：確認します");
  assert.deepEqual(meetingText(null), { minutes: "", transcript: "" });
  for (const [t, hit] of [["あおば工業様 定例", true], ["【CS】株式会社あおば工業 相談", true], ["あおば工業_フォロー", true], ["あおば工業所 定例", false], ["東あおば工業 定例", false], ["べつの会社 定例", false]])
    assert.equal(titleHasCompany(t, "株式会社あおば工業"), hit, t);
  ok("AI の返事・議事録の文字の取り出し・会議の題名と会社の当て方");
}

// ---------- 2. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log(`skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`); }
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await pool.query(`CREATE TABLE mochica_miitel_events (id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), title TEXT, started_at TIMESTAMPTZ, payload JSONB)`);

  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, `道がありません：${m} ${url}`);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query: {} }, res);
    return { code: res.code, ...res.body };
  };
  let cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", active: true, owner: "営業A", since: "2026-01-01", renew: "2027-01-31" },
    { id: "", key: "みなと物流", name: "みなと物流", inCsv: true }, { id: "001000000000003AAA", name: "解約した会社", active: false }];
  let custCsv = null, accList = [], custV = 0;
  let llmCalls = 0, llmAns = '{"items":[{"kind":"要望","title":"応募者の一覧を選考の段階で絞りたい","detail":"","quote":"一覧を絞りたい"}]}';
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: (req) => req.user === "admin@example.com",
    custData: async () => ({ rows: cust, sfBase: "https://example.my.salesforce.com", notes: [], ...(custCsv ? { csv: custCsv } : {}) }),
    csvAccounts: async () => accList, custVer: () => custV,
    listMembers: async () => [{ email: "cs@example.com", name: "担当A", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } }, { email: "doc@example.com", name: "DOCの人", active: true, businesses: ["DOC"], roles: ["cs"] }],
    getMeeting: async (id) => (await pool.query(`SELECT * FROM mochica_miitel_events WHERE id=$1`, [id])).rows[0] || null,
    llm: async () => { llmCalls++; return llmAns; } });
  const A = "001000000000001";

  assert.equal((await call("GET", "/api/mochica/cs/overview", { user: "" })).code, 401);
  assert.equal((await call("GET", "/api/mochica/cs/overview", { user: "other@example.com" })).code, 403);
  let o = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([o.code, o.rows.length, o.phases, o.members, o.ai.voice], [200, 3, PHASES_DEFAULT, ["担当A"], false]);
  assert.deepEqual(await call("GET", "/api/mochica/cs/me").then((r) => [r.name, r.admin]), ["担当A", false]);
  ok("全体を読む・メンバーでない人は使えない・担当の選択肢は MOCHICA の CS だけ");

  let r = await call("PUT", `/api/mochica/cs/accounts/${A}`, { body: { owner: "担当A", phase: "定着", rank: "a", next: "更新の意向を聞く", due: "2026-12-20" } });
  assert.deepEqual([r.code, r.changed, r.cs.rank, r.cs.next_due], [200, 5, "A", "2026-12-20"]);
  r = await call("PUT", `/api/mochica/cs/accounts/${A}`, { body: { phase: "更新前", rank: "A" } });
  assert.equal(r.changed, 1);   // 変わったのはフェーズだけ
  assert.equal((await call("PUT", "/api/mochica/cs/accounts/001999999999999", { body: { phase: "x" } })).code, 404);   // 顧客リストに無い会社には書かない
  assert.equal((await call("PUT", `/api/mochica/cs/accounts/${A}`, { body: { rank: "Z" } })).code, 400);
  o = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([o.rows[0].owner, o.rows[0].phase, o.rows[0].due], ["担当A", "更新前", "2026-12-20"]);   // 書いたらすぐ全体に出る
  let d = await call("GET", `/api/mochica/cs/accounts/${A}`);
  assert.equal(d.history.length, 2); assert.match(d.history[0].body, /フェーズ：定着 → 更新前/); assert.equal(d.history[0].by_user, "担当A");
  r = await call("POST", `/api/mochica/cs/accounts/${A}/memo`, { body: { body: "電話で話した。\n来週もう一度。" } });
  assert.equal(r.item.body, "電話で話した。\n来週もう一度。");
  assert.equal((await call("POST", `/api/mochica/cs/accounts/${A}/memo`, { body: { body: "  " } })).code, 400);
  ok("会社の項目を直す・変えた項目だけ活動記録に残る");

  r = await call("POST", "/api/mochica/cs/tasks", { body: { aid: A, title: "管理者の追加", due: "2026-12-15" } });
  const tid = r.item.id; assert.deepEqual([r.item.assignee, r.item.status, r.item.due], ["担当A", "open", "2026-12-15"]);
  await call("POST", "/api/mochica/cs/tasks", { body: { aid: "n:みなと物流", title: "相談会の日程を送る" } });
  assert.equal((await call("POST", "/api/mochica/cs/tasks", { body: { aid: A, title: "" } })).code, 400);
  assert.equal((await call("GET", "/api/mochica/cs/tasks")).items.length, 2);
  assert.equal((await call("GET", "/api/mochica/cs/overview")).rows[0].tasks, 1);
  r = await call("PUT", `/api/mochica/cs/tasks/${tid}`, { body: { status: "done" } });
  assert.deepEqual([r.item.status, r.item.done_by], ["done", "担当A"]);
  assert.equal((await call("GET", "/api/mochica/cs/tasks")).items.length, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mc_cs_tasks`)).rows[0].n, 2);   // 完了にしても行は残る
  assert.equal((await call("GET", "/api/mochica/cs/overview")).rows[0].tasks, 0);
  ok("タスクを足す・完了にする（行は消さない）");

  r = await call("POST", "/api/mochica/cs/voices", { body: { aid: A, kind: "問い合わせ", title: "管理者を増やす手順" } });
  const vid = r.item.id; assert.deepEqual([r.item.kind, r.item.manual, r.item.status], ["問い合わせ", true, "open"]);
  assert.equal((await call("GET", "/api/mochica/cs/overview")).rows[0].voices, 1);
  r = await call("PUT", `/api/mochica/cs/voices/${vid}`, { body: { status: "done" } });
  assert.equal(r.item.status, "done"); assert.equal((await call("GET", "/api/mochica/cs/voices")).items.length, 1);
  ok("要望・問い合わせを足す・対応済みにする");

  assert.equal((await call("PUT", "/api/mochica/cs/phases", { body: { phases: "A、B" } })).code, 403);
  r = await call("PUT", "/api/mochica/cs/phases", { user: "admin@example.com", body: { phases: "導入、運用、 更新前" } });
  assert.deepEqual(r.phases, ["導入", "運用", "更新前"]);
  assert.deepEqual((await call("GET", "/api/mochica/cs/overview")).phases, ["導入", "運用", "更新前"]);
  ok("フェーズの列は管理者だけが直せる");

  // CSV：あおば工業は手で入れてある（担当A・更新前・A・次回アクションあり）。みなと物流は空
  const head = ["会社名", "担当", "フェーズ", "確度", "次回アクション", "期限", "メモ"];
  const rowsCsv = [["あおば工業株式会社", "担当B", "運用", "C", "", "", "CSV のメモ"], ["みなと物流", "担当B", "導入", "B", "初回の案内", "2026/12/25", ""], ["知らない会社", "x", "", "", "", "", ""]];
  r = await call("POST", "/api/mochica/cs/import", { body: { head, rows: rowsCsv, file: "管理シート.csv" } });
  assert.deepEqual([r.code, r.hit, r.miss, r.missNames, r.applied], [200, 2, 1, ["知らない会社"], undefined]);
  assert.equal((await call("GET", "/api/mochica/cs/overview")).rows[1].owner, "");   // 下見では書かない
  r = await call("POST", "/api/mochica/cs/import", { body: { head, rows: rowsCsv, file: "管理シート.csv", apply: true } });
  assert.equal(r.applied, true);
  o = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([o.rows[0].owner, o.rows[0].phase, o.rows[0].rank, o.rows[0].next, o.rows[0].memo], ["担当A", "更新前", "A", "更新の意向を聞く", "CSV のメモ"]);   // 手で入れた項目はそのまま・空だったメモだけ入る
  assert.deepEqual([o.rows[1].owner, o.rows[1].phase, o.rows[1].rank, o.rows[1].due], ["担当B", "導入", "B", "2026-12-25"]);
  r = await call("POST", "/api/mochica/cs/import", { body: { head, rows: rowsCsv, mode: "over", apply: true } });
  o = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([o.rows[0].owner, o.rows[0].phase, o.rows[0].rank, o.rows[0].next, o.rows[0].due], ["担当B", "運用", "C", "更新の意向を聞く", "2026-12-20"]);   // 上書きでも、CSV が空の項目は消さない
  ok("CSV の取り込み（下見・空いている項目だけ・上書き）");

  // AI：既定では止まっている
  await pool.query(`INSERT INTO mochica_miitel_events (id, title, started_at, payload) VALUES
    ('m1', 'あおば工業様 定例', '2026-11-01', '{"mt_phrases":[{"speaker_name":"先方","text":"一覧を絞りたい"}]}'),
    ('m2', '【CS】株式会社あおば工業 相談', '2026-10-01', '{"mt_phrases":[{"speaker_name":"先方","text":"一覧を絞りたい"}]}'),
    ('m3', 'あおば工業様 フォロー', '2026-09-01', '{"mt_phrases":[{"speaker_name":"先方","text":"通知を変えたい"}]}'),
    ('m0', 'あおば工業様 初回商談', '2025-11-20', '{"mt_phrases":[{"text":"取引の前の商談"}]}'),
    ('mx', 'あおば工業所 定例', '2026-11-02', '{}'), ('my', 'べつの会社 定例', '2026-11-03', '{}')`);
  delete process.env.MCCS_VOICE_AI;
  assert.equal((await call("POST", "/api/mochica/cs/voices/scan", { body: { aid: A } })).code, 403); assert.equal(llmCalls, 0);
  process.env.MCCS_VOICE_AI = "1"; process.env.MCCS_VOICE_AI_DAILY = "3";
  r = await call("POST", "/api/mochica/cs/voices/scan", { body: { aid: A } });
  assert.deepEqual([r.code, r.read, r.added, r.rest, llmCalls], [200, 2, 1, 1, 2]);   // 1回に2件まで。同じ中身は1件にまとめる。取引の前（m0）と空の議事録の会議は数えない
  r = await call("POST", "/api/mochica/cs/voices/scan", { body: { aid: A } });
  assert.deepEqual([r.read, r.added, r.rest, llmCalls], [1, 0, 0, 3]);   // 残りの1件だけ読む（読んだ議事録は読み直さない）。今日の上限3件に達した
  r = await call("POST", "/api/mochica/cs/voices/scan", { body: { aid: A } });
  assert.equal(r.code, 429); assert.equal(llmCalls, 3);   // 上限に達したら AI を呼ばない
  d = await call("GET", `/api/mochica/cs/accounts/${A}`);
  assert.equal(d.voices.filter((v) => !v.manual).length, 1); assert.equal(d.voices.find((v) => !v.manual).src_title, "あおば工業様 定例");
  ok("議事録から要望を拾う（既定で止まる・同じ議事録は1回・1日の上限）");

  // 更新管理・ユーザー（2026-12-14 福井さん）：顧客リストは CSV の会社だけ。段階は CSV の有料終了月ごと
  cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", active: true, inCsv: true, csvRow: { name: "株式会社あおば工業", end: "2027-02", plan: "スタンダード" } },
    { id: "001000000000003AAA", name: "SF だけの会社", active: true }, { id: "", key: "みなと物流", name: "みなと物流", inCsv: true, csvRow: { name: "みなと物流", end: "" } }];
  custCsv = { file: "list.csv", n: 2 };
  accList = [{ name: "株式会社あおば工業", mcid: "11", plan: "スタンダード", end: "2027-02" }, { name: "あおば工業株式会社", mcid: "12" }, { name: "SF だけの会社", mcid: "13" }];
  let ov = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual(ov.rows.map((x) => x.name).sort(), ["みなと物流", "株式会社あおば工業"].sort());   // SF だけの会社は入らない
  assert.equal(ov.renewStages.length, 8); assert.equal(ov.renewAhead, 3);
  assert.deepEqual([ov.rows.find((x) => x.aid === A).rnStage, ov.rows.find((x) => x.aid === A).users], ["", 2]);
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${A}`, { body: { stage: "知らない段階" } })).code, 400);
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${A}`, { body: { stage: "アプローチ中", cycle: "2026-02" } })).code, 409);   // 古い画面の月
  assert.equal((await call("PUT", `/api/mochica/cs/renew/001000000000003`, { body: { stage: "アプローチ中" } })).code, 404);   // CSV に無い会社
  assert.equal((await call("PUT", `/api/mochica/cs/renew/n:みなと物流`, { body: { stage: "アプローチ中" } })).code, 400);   // 有料終了月が無い
  r = await call("PUT", `/api/mochica/cs/renew/${A}`, { body: { stage: "日程調整メール", cycle: "2027-02" } });
  assert.deepEqual([r.ok, r.from, r.stage, r.cycle], [true, "未アプローチ", "日程調整メール", "2027-02"]);
  ov = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([ov.rows.find((x) => x.aid === A).rnStage, ov.rows.find((x) => x.aid === A).rnBy], ["日程調整メール", "担当A"]);
  d = await call("GET", `/api/mochica/cs/accounts/${A}`);
  assert.ok(d.history.some((h) => h.kind === "renew" && h.body.includes("未アプローチ → 日程調整メール")));
  // CSV を取り込み直して終了月が来年に進むと、新しい更新は未アプローチから
  cust[0].csvRow = { ...cust[0].csvRow, end: "2028-02" };
  await call("PUT", `/api/mochica/cs/phases`, { user: "admin@example.com", body: { phases: PHASES_DEFAULT } });   // 書き込みで一覧の控えを作り直させる
  ov = await call("GET", "/api/mochica/cs/overview");
  assert.equal(ov.rows.find((x) => x.aid === A).rnStage, "");
  // シートの列（2026-12-14 福井さん「今のシートとほとんど変わらない使用感で」）：届いた項目だけ書く・選択肢の外は断る・Sarcus回収と進捗はつながる
  const A2 = A; cust[0].csvRow = { ...cust[0].csvRow, end: "2027-02" };
  await call("PUT", `/api/mochica/cs/phases`, { user: "admin@example.com", body: { phases: PHASES_DEFAULT } });
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { kakudo: "◎" } })).code, 400);
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { rate: "150%" } })).code, 400);
  r = await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { kakudo: "〇", joukyou: "稟議OK", rate: "30%", planAfter: "スタンダード" } });
  assert.deepEqual([r.rn.kakudo, r.rn.joukyou, r.rn.rate, r.rn.planAfter, r.stage], ["〇", "稟議OK", 0.3, "スタンダード", "日程調整メール"]);
  r = await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { sarcus: true } });
  assert.deepEqual([r.rn.sarcus, r.stage, r.rn.kakudo], [true, "サーカス回収", "〇"]);   // ほかの列は消えない
  r = await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { memo: "稟議は1/20", sarcusNo: "https://sarcus.example.com/x?id=1", result: "競合負け" } });
  assert.equal(r.rn.memo, "稟議は1/20");
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${A2}`, { body: { sarcusNo: "<script>" } })).code, 400);
  ov = await call("GET", "/api/mochica/cs/overview");
  const rA = ov.rows.find((x) => x.aid === A2);
  assert.deepEqual([rA.rn.rate, rA.rn.sarcus, rA.rn.keijo, rA.rn.result, rA.rnStage], [0.3, true, false, "競合負け", "サーカス回収"]);
  assert.ok(ov.rnOpts.kakudo.includes("✕") && ov.rnOpts.lost.length > 20);
  // 次の年の更新では、率は「前回」として出る（打ち直さなくてよい）
  cust[0].csvRow = { ...cust[0].csvRow, end: "2029-02" };
  await call("PUT", `/api/mochica/cs/phases`, { user: "admin@example.com", body: { phases: PHASES_DEFAULT } });
  ov = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([ov.rows.find((x) => x.aid === A2).rn.rate, ov.rows.find((x) => x.aid === A2).rn.ratePrev, ov.rows.find((x) => x.aid === A2).rnStage], [null, 0.3, ""]);
  d = await call("GET", `/api/mochica/cs/accounts/${A2}`);
  assert.ok(d.history.some((h) => h.kind === "renew" && h.body.includes("確度 空 → 〇")));
  assert.deepEqual([planPrice("ミニマムプラン"), planPrice("ライト"), planPrice("ライトプラン700"), rnGross("ミニマムプラン", 0.7), rnGross("スタンダード", null)], [360000, 240000, 480000, 108000, 720000]);
  const u = await call("GET", "/api/mochica/cs/users");
  assert.deepEqual(u.rows.map((x) => x.mcid), ["11", "12"]);
  // 顧客リストの CSV が無いと全部の画面が空になるので、理由（noCsv）と前の CSV（prev）を一覧に付けて返す。
  //   顧客リストが変わったら（custVer）、だれも CS管理に書いていなくても、1分待たずに作り直す
  custCsv = { noCsv: true, file: "", n: 0, prev: { id: 3, file: "list.csv", n: 420, ends: 400, at: "2026-12-10T03:00:00Z" } };
  const saved = cust; cust = cust.map((x) => ({ ...x, inCsv: false }));
  assert.equal((await call("GET", "/api/mochica/cs/overview")).rows.length, 2);   // 顧客リストが変わった印が無いあいだは控えのまま
  custV++;
  ov = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([ov.rows.length, ov.noCsv, ov.csv.noCsv, ov.csv.prev.file, ov.csv.prev.n], [0, true, true, "list.csv", 420]);
  cust = saved; custCsv = { file: "list.csv", n: 2 }; custV++;
  ov = await call("GET", "/api/mochica/cs/overview");
  assert.deepEqual([ov.rows.length, ov.noCsv, ov.csv.prev], [2, false, null]);
  ok("更新管理（段階・更新月ごと・活動記録）とユーザー（CSV のアカウント）・CSV に無い会社は入らない・CSV が無いときの知らせ");

  // ---- 更新月：SF の完了予定日の前の月／CS管理シートの月を正にする（2026-12-15 福井さん「更新月がひと月づつずれている」）----
  {
    assert.deepEqual([prevMon("2027-04"), prevMon("2027-01"), prevMon("")], ["2027-03", "2026-12", ""]);
    assert.deepEqual([fitEnd("2026-03", "2027-03"), fitEnd("2026-07", "2027-06"), fitEnd("2026-12", "2027-01"), fitEnd("2026-11", ""), fitEnd("", "2027-02")], ["2027-03", "2027-07", "2026-12", "2026-11", "2027-02"]);
    assert.equal(rowEnd({ id: "001000000000099AAA", renew: "2027-04-01" }), "2027-03");   // SF の完了予定日（計上月）の前の月
    const keep = { cust, custCsv };
    const sid = (n) => `0010000000000${n}AAA`;
    cust = [{ id: sid(11), name: "株式会社みどり産業", active: true, renew: "2027-04-01" }, { id: sid(12), name: "あさひ建設株式会社", active: true, renew: "2027-07-01" },
      { id: sid(13), name: "株式会社ひかり", active: true, renew: "2024-01-06" }, { id: sid(14), name: "そら商事", active: true, renew: "" }, { id: sid(15), name: "株式会社うみ", active: true, renew: "2027-02-01" }].map((x) => ({ ...x, inCsv: true }));
    custCsv = { file: "list.csv", n: 5 }; custV++;   // 本番と同じく顧客リスト（CSV）がある形
    const items = [{ name: "みどり産業株式会社", ym: "2026/03" }, { name: "あさひ建設", ym: "2026/07" }, { name: "株式会社ひかり", ym: "2026/11" }, { name: "そら商事 \n", ym: "2027/1" },
      { name: "見つからない会社", ym: "2026/05" }, { name: "株式会社うみ", ym: "あとで" }];
    assert.equal((await call("POST", "/api/mochica/cs/endfix", { body: { items } })).code, 403);   // 管理者だけ
    assert.equal((await call("GET", "/api/mochica/cs/endfix")).code, 403);
    let e = await call("POST", "/api/mochica/cs/endfix", { user: "admin@example.com", body: { items, dry: true } });
    assert.deepEqual([e.code, e.n, e.miss, e.bad], [200, 4, ["見つからない会社"], ["株式会社うみ"]]);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mc_cs_endfix`)).rows[0].n, 0);   // 下見では書かない
    e = await call("POST", "/api/mochica/cs/endfix", { user: "admin@example.com", body: { items } });
    assert.deepEqual([e.code, e.n], [200, 4]);
    const g = await call("GET", "/api/mochica/cs/endfix", { user: "admin@example.com" });
    const kinds = Object.fromEntries(g.rows.map((x) => [x.name, [x.kind, x.end]]));
    assert.deepEqual(kinds, { "株式会社みどり産業": ["ok", "2027-03"], "あさひ建設株式会社": ["month", "2027-07"], "株式会社ひかり": ["stale", "2026-11"], "そら商事": ["nosf", "2027-01"], "株式会社うみ": ["nosheet", "2027-01"] });
    const ovE = await call("GET", "/api/mochica/cs/overview");
    assert.deepEqual(Object.fromEntries(ovE.rows.map((x) => [x.name, x.end])), Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v[1]])));   // 一覧も同じ更新月
    r = await call("PUT", `/api/mochica/cs/renew/${sid(12).slice(0, 15)}`, { body: { stage: "アプローチ中", cycle: "2027-07" } });   // 更新管理もシートの月で持つ
    assert.deepEqual([r.code, r.cycle], [200, "2027-07"]);
    e = await call("POST", "/api/mochica/cs/endfix", { user: "admin@example.com", body: { items: [{ name: "あさひ建設", ym: "" }] } });   // 空で送ると外れる
    assert.equal((await call("GET", "/api/mochica/cs/endfix", { user: "admin@example.com" })).rows.find((x) => x.name === "あさひ建設株式会社").end, "2027-06");
    await pool.query(`DELETE FROM mc_cs_endfix`); await pool.query(`DELETE FROM mc_cs_renew WHERE aid=$1`, [sid(12).slice(0, 15)]);
    await call("GET", "/api/mochica/cs/endfix", { user: "admin@example.com" });   // 覚えている月を読み直させる
    cust = keep.cust; custCsv = keep.custCsv; custV++;
  }
  ok("更新月：SF の完了予定日の前の月・CS管理シートの月を正にする（取り込み・食い違いの一覧・一覧と更新管理も同じ月）");

  // ---------- 3. 現場の量で重くないか ----------
  const N = SCALE.customers;
  const big = rowsOf(N, (i) => ({ id: `001${String(i).padStart(12, "0")}AAA`, name: `株式会社テスト${i}`, active: i % 4 !== 0, owner: `営業${i % 40}`, industry: "メーカー", pref: "東京都", renew: "2027-01-31", since: "2025-04-01" }));
  const accts = new Map(rowsOf(N, (i) => [`001${String(i).padStart(12, "0")}`, { cs_owner: `担当${i % 8}`, phase: PHASES_DEFAULT[i % 5], rank: "SABC"[i % 4], next_action: "更新の意向を聞く", next_due: "2026-12-20", memo: "" }]));
  // 重ねるのは、だれかが書いたあとの1回だけ（返事は控えた文字列を使い回す）ので、止まってよい上限は onceMs
  const merged = await perf(`顧客 ${N} 社に CS の項目を重ねる`, () => csMerge(big, accts, new Map(), new Map()), { ms: 300, block: BUDGET.onceMs });
  assert.equal(merged.length, N);
  const headB = ["取引先ID", "会社名", "担当", "フェーズ", "確度", "次回アクション", "期限", "メモ"];
  const rawB = rowsOf(5000, (i) => [i % 2 ? "" : `001${String(i).padStart(12, "0")}AAA`, `株式会社テスト${i}`, `担当${i % 8}`, "定着", "A", "案内を送る", "2026/12/20", ""]);
  const parsedB = await perf("CSV 5000 行を読む", () => impRows(headB, rawB), { ms: 300, block: BUDGET.onceMs });
  await perf(`CSV 5000 行を顧客 ${N} 社に当てる`, () => impPlan(parsedB.rows, big), { ms: 500 });   // 2000社ごとに手を放すので、長くは止めない
  await perf(`全体 ${N} 社を JSON にする`, () => JSON.stringify({ rows: merged }), { ms: 300, block: BUDGET.onceMs });   // だれかが書いたあとの1回だけ
  // 全体の返事：だれも書いていなければ、控えた文字列を返すだけ（30人が同時に開いても作り直さない）
  cust = big; await call("PUT", `/api/mochica/cs/accounts/${A}`, { body: { memo: "控えを作り直させる" } }).catch(() => {});
  await call("GET", "/api/mochica/cs/overview");
  await perf(`全体を ${SCALE.users} 人が同時に読む（控え）`, () => Promise.all(rowsOf(SCALE.users, () => routes.find((x) => x.re.test("/api/mochica/cs/overview")).fn({ user: "cs@example.com", params: {}, query: {} }, { status() { return this; }, type() { return this; }, send() {}, json() {} }))), { ms: 200 });
  ok("重さ（顧客2万社）");
}
console.log(`\nすべて ok（${pass} 件）`);
