// CS管理の「更新進捗シートの取り込み」と「納品管理」の試験（2026-12-15 福井さん）
// 確かめること：
//   ・シートの見出しを名前で当てる（全角・改行入りの見出し／同じ名前の別の列に当てない）・選択肢にない値は入れない
//   ・会社への当て方：シートの ID（会社ID）→ 社名。当たらない会社は「リスト外」の鍵で入れる
//   ・入れ方：fill は SHOBO で入れた値を変えない／over はシートの値で上書き（シートが空の項目は残す）／回収済みなら進捗も最後の段
//   ・今期にもう更新を済ませた会社・リスト外の会社も、シートの月の行で更新管理に出て、その行を直せる
//   ・前の更新で確度✕の会社は、次の期の行に印（lostPrev）が付く（画面は出さない）
//   ・納品管理：新規受注に SF のオンボーディングを当てる・直すと SF に書く・知らない項目／一覧にない段階は断る・済で日付が空なら今日を入れる
//   ・現場の量（顧客2万社・シート3000行）で重くないか
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccssheet_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf, SCALE, BUDGET } from "./mcperf.mjs";
import { registerMcCs, RENEW_STAGES, aidOf, sheetOverlay, renewMap } from "../server/mccs.js";
import { sheetParse, sheetMatch, sheetPatch, manualEdits, lostIndex, lostBefore, offAid, SHEET_ID } from "../server/mccssheet.js";
import { deliverRows, deliverPatch, STEPS, EDIT, onbSoql } from "../server/mccsdeliver.js";

let pass = 0;
const ok = (name) => { pass++; console.log("ok", name); };
const LAST = RENEW_STAGES[RENEW_STAGES.length - 1];

// いまのシートと同じ形（1行目はまとめの見出し、2行目が見出し。「プラン」「開始月」は LINE の列で、同じ名前が別にある）
const HEAD1 = ["", "", "更新月", "計上月", "プラン_更新前", "", "", "", "", "", "", "", "確度", "", "Sarcus回収", "計上"];
const HEAD2 = ["ID", "企業名", "更新月", "計上月", "プラン_更新前", "プラン_更新後", "内部取引率", "※非表示※\nMRR", "※非表示※\n内部取引マイナス分", "※非表示※\n商品粗利", "【目標】\n年間受注粗利", "【着地／実績】\n年間受注粗利",
  "確度", "状況", "Sarcus回収", "計上", "初回\n契約年月", "契約年数", "アップグレードプラン①", "アップグレード①\n開始月", "アップグレードプラン②", "アップグレード②\n開始月", "プラン", "開始月", "売上", "粗利",
  "利用有無", "開始月", "利用有無", "開始月", "ＷＦ\n有無", "ＷＦ\n進捗", "サーカスNo.", "他社検討状況", "受失注項目", "メモ", "受失注項目補助列"];
const sr = (o) => { const r = Array(37).fill(""); Object.entries(o).forEach(([k, v]) => { r[HEAD2.indexOf(k)] = v; }); r[22] = "ライトプラン（クラブネッツ）"; return r; };
const SHEET = [HEAD1, HEAD2,
  sr({ ID: "336", 企業名: "株式会社あおば工業", 更新月: "2026/09", プラン_更新前: "ミニマムプラン", プラン_更新後: "スタンダード", 内部取引率: "0.3", 確度: "〇", 状況: "稟議OK", Sarcus回収: "TRUE", 計上: "TRUE",
    "ＷＦ\n有無": "あり", "ＷＦ\n進捗": "済み", "サーカスNo.": "https://sarcus.example.com/x?id=1", 受失注項目: "コミュニケーションのみ活用（レベル2）", メモ: "1202 担当不在\n1215 更新OK" }),
  sr({ ID: "263", 企業名: "日鉄テスト株式会社", 更新月: "2026/03", プラン_更新前: "スタンダード", プラン_更新後: "スタンダード", 確度: "✕", 状況: "懸念点あり", Sarcus回収: "FALSE", 計上: "FALSE", "ＷＦ\n有無": "なし", 受失注項目: "リプレイス（その他）", メモ: "他社へ" }),
  sr({ ID: "999", 企業名: "解約した会社", 更新月: "2026/05", プラン_更新前: "ミニマムプラン", 確度: "✕", 状況: "ー", 受失注項目: "採用縮小・ストップ" }),
  sr({ ID: "348", 企業名: "（株）みなと物流", 更新月: "2027/01", プラン_更新前: "ミドルプラン", 確度: "△", 状況: "ありえない値", 内部取引率: "70%", 受失注項目: "（リッチメッセージ、選考機能、自動アクション）の機能を2つ使っている（リッチメッセージ、選考機能、自動アクション）（レベル4）" }),
  sr({ ID: "", 企業名: "", 更新月: "2026/04" }),
  sr({ ID: "1", 企業名: "月の読めない会社", 更新月: "未定" }),
];

// ---------- 1. DB を使わない部品 ----------
{
  const p = sheetParse(SHEET);
  assert.equal(p.rows.length, 4);
  const a = p.rows[0];
  assert.deepEqual([a.coid, a.name, a.cycle, a.planBefore, a.planAfter, a.rate, a.kakudo, a.joukyou, a.sarcus, a.keijo, a.wf, a.result], ["336", "株式会社あおば工業", "2026-09", "ミニマムプラン", "スタンダード", 0.3, "〇", "稟議OK", true, true, "済み", "コミュニケーションのみ活用（レベル2）"]);
  assert.equal(a.memo, "1202 担当不在\n1215 更新OK");
  assert.equal(p.rows[1].wf, "不要");
  assert.deepEqual([p.rows[3].joukyou, p.rows[3].rate, p.rows[3].result], ["", 0.7, "（リッチメッセージ、選考機能、自動アクション）の機能を2つ使っている（レベル4）"]);   // シートの文言のちがいはレベルの番号で当てる
  assert.ok(p.odd.some((x) => x.includes("ありえない値")) && p.odd.some((x) => x.includes("未定")));
  assert.ok(sheetParse([["a", "b"]]).error);
  ok("シートの見出しを名前で当てる・WF の2列を1列に・選択肢にない値は入れない");

  const cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", inCsv: true, csvRow: { coid: "336" } }, { id: "", key: "みなと物流", name: "みなと物流", inCsv: true, csvRow: {} },
    { id: "001000000000002AAA", name: "日鉄テスト", inCsv: true, csvRow: { coid: "" } }];
  const m = await sheetMatch(p.rows, cust, [], aidOf);
  assert.deepEqual(m.n, { byId: 1, byName: 2, off: 1, dup: 0 });
  assert.deepEqual(m.rows.map((x) => [x.aid, x.inList]), [["001000000000001", true], ["001000000000002", true], [offAid("解約した会社"), false], ["n:みなと物流", true]]);
  // 会社ID はアカウントの一覧でも当たる（社名がシートと違っていても）
  const m2 = await sheetMatch([{ coid: "777", name: "全然ちがう名前", cycle: "2026-06" }], cust, [{ aid: "001000000000002", coid: "777" }], aidOf);
  assert.deepEqual([m2.rows[0].aid, m2.rows[0].how], ["001000000000002", "id"]);
  ok("会社への当て方：会社ID → 社名・当たらない会社はリスト外の鍵");

  const s = p.rows[0];
  assert.deepEqual(sheetPatch(null, s), { plan_after: "スタンダード", kakudo: "〇", joukyou: "稟議OK", wf: "済み", sarcus_no: "https://sarcus.example.com/x?id=1", result: "コミュニケーションのみ活用（レベル2）", memo: "1202 担当不在\n1215 更新OK", rate: 0.3, sarcus: true, keijo: true, stage: LAST });
  const cur = { kakudo: "△", joukyou: "", memo: "SHOBO で書いた", rate: 0.5, sarcus: true, keijo: false, stage: LAST, plan_after: "", wf: "", sarcus_no: "", rival: "", result: "" };
  const f = sheetPatch(cur, s, "fill");
  assert.equal(f.kakudo, undefined); assert.equal(f.memo, undefined); assert.equal(f.rate, undefined); assert.equal(f.joukyou, "稟議OK"); assert.equal(f.sarcus, undefined); assert.equal(f.stage, undefined);
  const o = sheetPatch(cur, s, "over");
  assert.deepEqual([o.kakudo, o.memo, o.rate], ["〇", "1202 担当不在\n1215 更新OK", 0.3]);
  // シートが空・未の項目は、上書きでも SHOBO の値を消さない
  assert.deepEqual(sheetPatch({ rival: "他社A", sarcus: true }, { ...p.rows[1], rival: "" }, "over").rival, undefined);
  assert.equal(sheetPatch({ sarcus: true }, { ...p.rows[1] }, "over").sarcus, undefined);
  ok("fill は SHOBO の値を変えない・over はシートの値で上書き・空と未は消さない・回収済みは進捗も最後へ");

  const lost = lostIndex([{ aid: "A", cycle: "2026-03", kakudo: "✕" }, { aid: "B", cycle: "2026-09", kakudo: "〇" }, { aid: "C", cycle: "2024-01", kakudo: "✕" }]);
  assert.equal(lostBefore(lost, "A", "2027-03"), "2026-03");
  assert.equal(lostBefore(lost, "A", "2026-03"), "");          // 同じ月（今期の行そのもの）は出す
  assert.equal(lostBefore(lost, "B", "2027-09"), "");
  assert.equal(lostBefore(lost, "C", "2026-06"), "");          // 12か月より先に別の契約で戻った会社は出す
  ok("前の更新で✕の会社は次の期に印が付く（同じ月・12か月より先は付けない）");

  // シートの行を重ねる：いまの更新月と同じ月はその行に印、ちがう月は別の行に
  const rows = [{ aid: "A", name: "A社", end: "2027-09", plan: "CSVのプラン", live: true }, { aid: "B", name: "B社", end: "2026-12", plan: "", live: true }];
  const rnM = renewMap([{ aid: "A", cycle: "2026-09", kakudo: "〇", stage: LAST }, { aid: "B", cycle: "2026-12", kakudo: "✕" }]);
  const ex = sheetOverlay(rows, [{ aid: "A", cycle: "2026-09", name: "A社", coid: "1", plan_before: "ミニマムプラン" }, { aid: "B", cycle: "2026-12", name: "B社", plan_before: "ミドルプラン" },
    { aid: "n:ないかいしゃ", cycle: "2026-05", name: "無い会社", coid: "9", plan_before: "" }], rnM, lostIndex([{ aid: "B", cycle: "2026-12", kakudo: "✕" }]));
  assert.deepEqual(ex.map((x) => [x.aid, x.end, x.off, x.live, x.rn.kakudo, x.rnStage, x.plan]), [["A", "2026-09", false, false, "〇", LAST, "ミニマムプラン"], ["n:ないかいしゃ", "2026-05", true, false, "", "", ""]]);
  assert.deepEqual([rows[1].sheet, rows[1].plan, rows[0].sheet], [true, "ミドルプラン", undefined]);
  ok("シートの行の重ね方：同じ月は印・ちがう月とリスト外は別の行（顧客一覧の数には入れない）");

  // 納品管理：商談で当てる → 無ければ同じ取引先の商談の付いていないもの
  const opps = [{ Id: "006A00000000001AAA", Name: "商談1", AccountId: "001A00000000001AAA", Account: { Name: "甲社" }, CloseDate: "2026-12-01", Owner: { Name: "営業A" } },
    { Id: "006A00000000002AAA", Name: "商談2", AccountId: "001A00000000002AAA", Account: { Name: "乙社" }, CloseDate: "2026-11-01", Owner: { Name: "営業B" } },
    { Id: "006A00000000003AAA", Name: "商談3", AccountId: "001A00000000003AAA", Account: { Name: "丙社" }, CloseDate: "2026-10-01", Owner: { Name: "営業C" } }];
  const onbs = [{ Id: "a0P000000000001AAA", Opptunity__c: "006A00000000001AAA", Account__c: "001A00000000001AAA", Onboarding_Process__c: "00：受注/契約", CreatedDate: "2026-12-02", CS_representative__r: { Name: "CS山田" }, MOCHICA_Account_issuing_finish__c: true },
    { Id: "a0P000000000002AAA", Opptunity__c: null, Account__c: "001A00000000002AAA", Onboarding_Process__c: "03：初回レクチャー完了", CreatedDate: "2026-11-02", finish_onboarding__c: true }];
  const d = deliverRows(opps, onbs);
  assert.deepEqual(d.map((x) => [x.name, x.onb && x.onb.id, x.aid]), [["甲社", "a0P000000000001AAA", "001A00000000001"], ["乙社", "a0P000000000002AAA", "001A00000000002"], ["丙社", null, "001A00000000003"]]);
  assert.deepEqual([d[0].onb.cs, d[0].onb.v.MOCHICA_Account_issuing_finish__c, d[0].onb.v.finish_onboarding__c], ["CS山田", true, false]);
  assert.ok(deliverPatch("OwnerId", "x").error);
  assert.ok(deliverPatch("Onboarding_Process__c", "勝手な段階", { Onboarding_Process__c: ["00：受注/契約"] }).error);
  assert.deepEqual(deliverPatch("Onboarding_Process__c", "00：受注/契約", { Onboarding_Process__c: ["00：受注/契約"] }).f, { Onboarding_Process__c: "00：受注/契約" });
  assert.ok(deliverPatch("delivery_date__c", "12/21").error);
  assert.deepEqual(deliverPatch("delivery_date__c", "").f, { delivery_date__c: null });
  assert.deepEqual(deliverPatch("finish_onboarding__c", "true").f, { finish_onboarding__c: true });
  // 読み手に見えない項目は SOQL に入れない（関係の項目は元の参照の項目で見る）
  const q = onbSoql(new Set(["Id", "Account__c", "CS_representative__c", "finish_onboarding__c"]));
  assert.ok(q.includes("CS_representative__r.Name") && q.includes("finish_onboarding__c") && !q.includes("Onboarding_finishdate__c") && !q.includes("Plan__c"));
  assert.ok(onbSoql(null).includes("Onboarding_finishdate__c"));
  ok("納品管理：受注にオンボーディングを当てる・直せる項目と値を絞る・見えない項目は読まない");
}

// ---------- 1b. 表を正にする入れ方（2026-12-25 オーナー「表の〇✕を正」） ----------
{
  assert.equal(SHEET_ID, "1OhL73E1necBElUJYwB0faYQfCWDDZFsXnwprrX4AcBI");
  const s = { planAfter: "スタンダード", kakudo: "✕", joukyou: "懸念点あり", keijo: false, memo: "表のメモ", rate: null, sarcus: false };
  const cur = { plan_after: "ミニマムプラン", kakudo: "〇", joukyou: "稟議OK", keijo: true, memo: "" };
  // 確度・状況・計上は表の値に（計上は済→未も）。プランは SHOBO の値を残し、空のメモだけ埋める
  assert.deepEqual(sheetPatch(cur, s, "truth"), { kakudo: "✕", joukyou: "懸念点あり", keijo: false, memo: "表のメモ" });
  assert.deepEqual(sheetPatch(cur, s, "fill"), { memo: "表のメモ" });
  // まだ行の無い会社で表が未なら書かない・済なら書く・同じ値なら書かない
  assert.deepEqual(sheetPatch(null, { ...s, kakudo: "", joukyou: "" }, "truth"), { plan_after: "スタンダード", memo: "表のメモ" });
  assert.deepEqual(sheetPatch(null, { ...s, kakudo: "", joukyou: "", keijo: true }, "truth").keijo, true);
  assert.deepEqual(sheetPatch({ ...cur, kakudo: "✕", joukyou: "懸念点あり", keijo: false, memo: "x" }, s, "truth"), {});
  // 表が空の確度は SHOBO の値を消さない
  assert.equal("kakudo" in sheetPatch(cur, { ...s, kakudo: "" }, "truth"), false);
  ok("表を正にする入れ方：確度・状況・計上は表の値に・ほかは空だけ埋める");

  const m = manualEdits([
    { aid: "A", at: "2026-12-20T01:00:00Z", by_user: "CS山田", body: "更新（2026/12 終了分）：確度 △ → 〇、計上 未 → 済" },
    { aid: "A", at: "2026-12-22T01:00:00Z", by_user: "CS鈴木", body: "更新（2026/12 終了分）：確度 〇 → ✕" },
    { aid: "A", at: "2026-12-23T01:00:00Z", by_user: "管理者", body: "更新（2026/12 終了分）：更新進捗シートから 3 項目を入れた（シートの値で上書き）" },
    { aid: "B", at: "2026-12-21T01:00:00Z", by_user: "CS山田", body: "更新（2027/01 終了分）：メモ （直した） → （直した）、状況 ー → 稟議OK" },
    { aid: "C", at: "2026-12-21T01:00:00Z", by_user: "CS山田", body: "架電：つながった" },
  ]);
  assert.deepEqual([...m.keys()].sort(), ["A|2026-12|kakudo", "A|2026-12|keijo", "B|2027-01|joukyou"]);
  assert.deepEqual([m.get("A|2026-12|kakudo").by, m.get("A|2026-12|kakudo").to, m.get("B|2027-01|joukyou").to], ["CS鈴木", "✕", "稟議OK"]);
  ok("人が画面で直した確度・状況・計上を活動記録から拾う（シートの取り込みは数えない・最後の1回）");
}

// ---------- 2. 重さ（現場の量） ----------
{
  const big = [HEAD1, HEAD2, ...rowsOf(3000, (i) => sr({ ID: String(i), 企業名: `株式会社テスト${i}`, 更新月: `2026/${String((i % 12) + 1).padStart(2, "0")}`, プラン_更新前: "ミニマムプラン", 確度: "〇", 状況: "稟議OK", メモ: "x".repeat(300) }))];
  const cust = rowsOf(SCALE.customers, (i) => ({ id: `001${String(i).padStart(12, "0")}AAA`, name: `株式会社テスト${i}`, inCsv: true, csvRow: { coid: i % 2 ? String(i) : "" } }));
  let parsed;
  await perf("更新進捗シート 3000行を読む", () => { parsed = sheetParse(big); }, { ms: BUDGET.onceMs });
  await perf("シート 3000行を顧客2万社に当てる", async () => sheetMatch(parsed.rows, cust, [], aidOf), { ms: BUDGET.onceMs * 2 });
  const rows = cust.map((r, i) => ({ aid: aidOf(r), name: r.name, end: `2027-${String((i % 12) + 1).padStart(2, "0")}`, live: true }));
  const sh = parsed.rows.map((s, i) => ({ aid: aidOf(cust[i]), cycle: s.cycle, name: s.name, plan_before: s.planBefore }));
  await perf("顧客2万社にシート3000行を重ねる（全体を読むたび）", () => sheetOverlay(rows, sh, new Map(), lostIndex(sh.map((x) => ({ ...x, kakudo: "✕" })))), { ms: BUDGET.blockMs });
  const opps = rowsOf(400, (i) => ({ Id: `006${String(i).padStart(12, "0")}AAA`, AccountId: `001${String(i).padStart(12, "0")}AAA`, Account: { Name: `会社${i}` }, CloseDate: "2026-01-01" }));
  const onbs = rowsOf(400, (i) => ({ Id: `a0P${String(i).padStart(12, "0")}AAA`, Opptunity__c: i % 3 ? `006${String(i).padStart(12, "0")}AAA` : null, Account__c: `001${String(i).padStart(12, "0")}AAA`, CreatedDate: "2026-01-02" }));
  await perf("納品管理 受注400件にオンボーディングを当てる", () => deliverRows(opps, onbs), { ms: BUDGET.blockMs });
  // 表を正にする下見：30日分の活動記録（多めに2万行）から手直しを拾い、3000行の入れ方を決める
  const hist = rowsOf(20000, (i) => ({ aid: `A${i % 3000}`, at: new Date(Date.now() - i * 60000).toISOString(), by_user: "CS", body: `更新（2026/${String((i % 12) + 1).padStart(2, "0")} 終了分）：確度 △ → 〇、計上 未 → 済` }));
  await perf("活動記録2万行から手直しを拾う", () => manualEdits(hist), { ms: BUDGET.onceMs });
  await perf("3000行の表を正にする入れ方を決める", () => parsed.rows.map((r) => sheetPatch({ kakudo: "△", joukyou: "ー", keijo: true }, r, "truth")), { ms: BUDGET.blockMs });
  ok("現場の量で重くない");
}

// ---------- 3. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log(`skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`); }
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body, query = {} } = {}) => {
    const r = routes.find((x) => x.m === m && x.re.test(url)); assert.ok(r, `道がありません：${m} ${url}`);
    const params = Object.fromEntries(Object.entries(url.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query }, res);
    return { code: res.code, ...res.body };
  };
  // 顧客リスト：あおば工業（いまの更新月は来期＝今期にもう更新済み）・日鉄テスト（今期の月と同じ）・みなと物流（CSV のみ）
  const cust = [{ id: "001000000000001AAA", name: "株式会社あおば工業", inCsv: true, csvRow: { coid: "336", end: "2027-09", plan: "スタンダード" } },
    { id: "001000000000002AAA", name: "日鉄テスト株式会社", inCsv: true, csvRow: { coid: "263", end: "2026-03", plan: "スタンダード" } },
    { id: "", key: "みなと物流", name: "みなと物流", inCsv: true, csvRow: { end: "2027-01" } }];
  let sheetCalls = 0, sfWrites = [];
  const opps = [{ Id: "006A00000000001AAA", Name: "商談1", AccountId: "001000000000001AAA", Account: { Name: "株式会社あおば工業" }, CloseDate: "2026-12-01", Owner: { Name: "営業A" } }];
  const onbs = [{ Id: "a0P000000000001AAA", Opptunity__c: "006A00000000001AAA", Account__c: "001000000000001AAA", Onboarding_Process__c: "00：受注/契約", CreatedDate: "2026-12-02" }];
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com", "admin@example.com"]), isAdmin: (req) => req.user === "admin@example.com",
    custData: async () => ({ rows: cust, sfBase: "", notes: [], csv: { file: "x.csv", n: 3 } }), csvAccounts: async () => [], custVer: () => 0, listMembers: async () => [],
    readSheet: async (owner, id, range) => { sheetCalls++; assert.match(range, /ユーザー更新進捗一覧/); return SHEET; },
    sfQueryAll: async (owner, soql) => (/FROM Onboading__c/.test(soql) ? (assert.ok(!soql.includes("Onboarding_finishdate__c")), onbs) : opps), sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
    sfUpdate: async (owner, so, id, f) => { sfWrites.push({ owner, so, id, f }); return { ok: true }; },
    // 読み手に見えない項目（Onboarding_finishdate__c）と、直せない項目（nextaction__c）を混ぜておく
    sfDescribe: async () => ({ fields: [{ name: "Onboarding_Process__c", type: "picklist", updateable: true, picklistValues: [{ value: "00：受注/契約", active: true }, { value: "01：事前打ち合わせ実施", active: true }] },
      ...["Id", "Name", "Account__c", "Opptunity__c", "CreatedDate", "LastModifiedDate", "CS_representative__c", ...Object.keys(EDIT)].filter((n) => n !== "Onboarding_Process__c" && n !== "Onboarding_finishdate__c")
        .map((name) => ({ name, type: "string", updateable: !["Id", "Name", "CreatedDate", "LastModifiedDate", "nextaction__c"].includes(name) }))] }),
  });

  assert.equal((await call("POST", "/api/mochica/cs/sheet-import", { body: { dry: true } })).code, 403);
  let r = await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { dry: true } });
  assert.deepEqual([r.code, r.n, r.match.off, r.change, r.applied], [200, 4, 1, 4, undefined]);
  assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mc_cs_sheet`)).rows[0].n, 0);
  ok("取り込み：管理者だけ・下見では書かない");

  // SHOBO で先に入れていた値（日鉄テストの確度）は fill で変わらない
  await pool.query(`INSERT INTO mc_cs_renew (aid, cycle, kakudo, updated_by) VALUES ('001000000000002','2026-03','△','cs')`);
  r = await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: {} });
  assert.deepEqual([r.code, r.applied, r.n], [200, true, 4]);
  let o = await call("GET", "/api/mochica/cs/overview");
  const nittetsu = o.rows.find((x) => x.aid === "001000000000002");
  assert.deepEqual([nittetsu.sheet, nittetsu.rn.kakudo, nittetsu.rn.joukyou, nittetsu.end], [true, "△", "懸念点あり", "2026-03"]);
  const aoba = o.rnExtra.find((x) => x.aid === "001000000000001");
  assert.deepEqual([aoba.end, aoba.rn.kakudo, aoba.rn.sarcus, aoba.rnStage, aoba.plan, aoba.live, aoba.off], ["2026-09", "〇", true, LAST, "ミニマムプラン", false, false]);
  const off = o.rnExtra.find((x) => x.off);
  assert.deepEqual([off.name, off.end, off.rn.kakudo, off.rn.result], ["解約した会社", "2026-05", "✕", "採用縮小・ストップ"]);
  assert.equal(o.rows.length, 3);   // 顧客一覧の会社の数は変わらない
  ok("取り込み：fill は先に入れた値を残す・済ませた会社とリスト外の会社は今期の行で出る");

  // 今期の行（シートの月）を直せる。いまの更新月の行とは別に残る
  r = await call("PUT", `/api/mochica/cs/renew/001000000000001`, { body: { kakudo: "△", cycle: "2026-09" } });
  assert.deepEqual([r.code, r.cycle], [200, "2026-09"]);
  r = await call("PUT", `/api/mochica/cs/renew/001000000000001`, { body: { kakudo: "〇", cycle: "2027-09" } });
  assert.deepEqual([r.code, r.cycle], [200, "2027-09"]);
  r = await call("PUT", `/api/mochica/cs/renew/${encodeURIComponent(offAid("解約した会社"))}`, { body: { memo: "解約済み", cycle: "2026-05" } });
  assert.deepEqual([r.code, r.rn.memo], [200, "解約済み"]);
  assert.equal((await call("PUT", `/api/mochica/cs/renew/${encodeURIComponent(offAid("解約した会社"))}`, { body: { memo: "x", cycle: "2026-06" } })).code, 404);
  const kk = (await pool.query(`SELECT cycle, kakudo FROM mc_cs_renew WHERE aid='001000000000001' ORDER BY cycle`)).rows.map((x) => x.cycle + x.kakudo);
  assert.deepEqual(kk, ["2026-09△", "2027-09〇"]);
  ok("今期の行（シートの月）とリスト外の会社の行を直せる・ほかの月は断る");

  // 前の更新で✕の会社：日鉄テストを✕にして、次の更新（2027-03）に進めると印が付く
  await call("PUT", `/api/mochica/cs/renew/001000000000002`, { body: { kakudo: "✕", cycle: "2026-03" } });
  cust[1].csvRow.end = "2027-03";
  o = await call("GET", "/api/mochica/cs/overview");
  assert.equal(o.rows.find((x) => x.aid === "001000000000002").lostPrev, "2026-03");
  assert.equal(o.rnExtra.find((x) => x.aid === "001000000000002").lostPrev, "");   // 今期の行そのものは出す
  ok("前の更新で✕の会社は次の期の行に印が付く");

  // 上書き：シートの値で SHOBO の値を変える（シートが空の項目は残す）
  r = await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { mode: "over" } });
  assert.equal((await pool.query(`SELECT kakudo, memo FROM mc_cs_renew WHERE aid='001000000000001' AND cycle='2026-09'`)).rows[0].kakudo, "〇");
  assert.equal((await pool.query(`SELECT memo FROM mc_cs_renew WHERE aid=$1 AND cycle='2026-05'`, [offAid("解約した会社")])).rows[0].memo, "解約済み");
  assert.equal(sheetCalls, 3);
  ok("上書き：シートに値がある項目だけ変える");

  // 表を正にする入れ方（truth）：人が最近直した値は残して一覧に出す・控えから戻せる
  //   あおば工業（2026-09）は人が画面で確度を「-」に直す → 表は〇だが上書きしない
  //   日鉄テスト（2026-03）は計上を DB で済にしておく（人の記録なし）→ 表は未なので未に戻す
  //   みなと物流（2027-01）は確度を DB で〇にしておく → 表の△に
  r = await call("PUT", `/api/mochica/cs/renew/001000000000001`, { body: { kakudo: "-", cycle: "2026-09" } });
  assert.equal(r.code, 200);
  await pool.query(`UPDATE mc_cs_renew SET keijo=true WHERE aid='001000000000002' AND cycle='2026-03'`);
  const minato = (await pool.query(`SELECT aid FROM mc_cs_sheet WHERE cycle='2027-01'`)).rows[0].aid;
  await pool.query(`UPDATE mc_cs_renew SET kakudo='〇' WHERE aid=$1 AND cycle='2027-01'`, [minato]);
  const before = (await pool.query(`SELECT aid, cycle, kakudo, joukyou, keijo, memo FROM mc_cs_renew ORDER BY aid, cycle`)).rows;
  r = await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { dry: true, mode: "truth" } });
  assert.deepEqual([r.code, r.mode, r.dry, r.applied], [200, "truth", true, undefined]);
  assert.deepEqual(r.kept.map((x) => [x.aid, x.cycle, x.col, x.shobo, x.sheet]), [["001000000000001", "2026-09", "kakudo", "-", "〇"]]);
  assert.deepEqual(r.diffs.map((x) => [x.cycle, x.col, x.shobo, x.sheet]).sort(), [["2026-03", "keijo", true, false], ["2027-01", "kakudo", "〇", "△"]]);
  assert.deepEqual(r.diffN, { keijo: 1, kakudo: 1 });
  assert.deepEqual((await pool.query(`SELECT aid, cycle, kakudo, joukyou, keijo, memo FROM mc_cs_renew ORDER BY aid, cycle`)).rows, before);   // 下見では書かない
  // 30日より前の手直しは守らない（days で狭める）
  await pool.query(`UPDATE mc_cs_history SET at = now() - interval '40 days' WHERE aid='001000000000001' AND body LIKE '%確度%' AND body NOT LIKE '%更新進捗シート%'`);
  assert.equal((await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { dry: true, mode: "truth" } })).kept.length, 0);
  await pool.query(`UPDATE mc_cs_history SET at = now() WHERE aid='001000000000001' AND body LIKE '%確度%' AND body NOT LIKE '%更新進捗シート%'`);
  ok("表を正にする下見：変わる中身と、人が最近直したので残す値を返す・書かない");

  r = await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { mode: "truth" } });
  assert.deepEqual([r.code, r.applied, r.kept.length, /^sheet-/.test(r.run)], [200, true, 1, true]);
  const rv = async (aid, cycle) => (await pool.query(`SELECT kakudo, keijo FROM mc_cs_renew WHERE aid=$1 AND cycle=$2`, [aid, cycle])).rows[0];
  assert.deepEqual(await rv("001000000000001", "2026-09"), { kakudo: "-", keijo: true });
  assert.deepEqual(await rv("001000000000002", "2026-03"), { kakudo: "✕", keijo: false });
  assert.equal((await rv(minato, "2027-01")).kakudo, "△");
  const runRow = (await pool.query(`SELECT n, mode, sheet_id FROM mc_cs_sheet_runs WHERE id=$1`, [r.run])).rows[0];
  assert.deepEqual([runRow.n, runRow.mode, runRow.sheet_id], [4, "truth", SHEET_ID]);
  // もう一度やっても変わらない（同じ値は書かない）
  assert.equal((await call("POST", "/api/mochica/cs/sheet-import", { user: "admin@example.com", body: { dry: true, mode: "truth" } })).diffs.length, 0);
  ok("表を正にして取り込む：確度・計上が表の値になる・人が直した値は残る・控えが残る");

  // 戻す：取り込みのあとに人が直した列（みなと物流の確度）は戻さない
  assert.equal((await call("POST", "/api/mochica/cs/sheet-import/undo", { body: { run: r.run } })).code, 403);
  await pool.query(`UPDATE mc_cs_renew SET kakudo='✕' WHERE aid=$1 AND cycle='2027-01'`, [minato]);
  let u = await call("POST", "/api/mochica/cs/sheet-import/undo", { user: "admin@example.com", body: { run: r.run, dry: true } });
  assert.deepEqual([u.code, u.renew, u.skipped.map((x) => x.col)], [200, 1, ["kakudo"]]);
  assert.equal((await rv("001000000000002", "2026-03")).keijo, false);   // 下見では戻さない
  u = await call("POST", "/api/mochica/cs/sheet-import/undo", { user: "admin@example.com", body: { run: r.run } });
  assert.deepEqual([u.code, u.applied], [200, true]);
  assert.equal((await rv("001000000000002", "2026-03")).keijo, true);
  assert.equal((await rv(minato, "2027-01")).kakudo, "✕");
  assert.equal((await call("POST", "/api/mochica/cs/sheet-import/undo", { user: "admin@example.com", body: { run: r.run } })).code, 409);
  assert.equal((await call("POST", "/api/mochica/cs/sheet-import/undo", { user: "admin@example.com", body: { run: "sheet-nai" } })).code, 404);
  const g = await call("GET", "/api/mochica/cs/sheet-import");
  assert.ok(g.runs.some((x) => x.id === r.run && x.undone_at));
  ok("取り込みを戻す：控えの値に戻す・あとから直された列は残す・2回は戻さない");

  // 納品管理
  let d = await call("GET", "/api/mochica/cs/deliver");
  assert.deepEqual([d.code, d.rows.length, d.rows[0].onb.id, d.picks.Onboarding_Process__c.length, d.steps.length], [200, 1, "a0P000000000001AAA", 2, STEPS.length]);
  assert.ok(!d.canEdit.includes("nextaction__c") && d.canEdit.includes("delivery_date__c"));
  assert.equal((await call("PUT", "/api/mochica/cs/deliver/a0P000000000001AAA", { body: { field: "nextaction__c", value: "x" } })).code, 403);
  r = await call("PUT", "/api/mochica/cs/deliver/a0P000000000001AAA", { body: { field: "Onboarding_Process__c", value: "勝手な段階" } });
  assert.equal(r.code, 400);
  r = await call("PUT", "/api/mochica/cs/deliver/a0P000000000009AAA", { body: { field: "Onboarding_Process__c", value: "01：事前打ち合わせ実施" } });
  assert.equal(r.code, 404);
  r = await call("PUT", "/api/mochica/cs/deliver/a0P000000000001AAA", { body: { field: "finish_first_lecture__c", value: true } });
  assert.equal(r.code, 200);
  assert.equal(sfWrites.length, 1);
  assert.deepEqual([sfWrites[0].owner, sfWrites[0].so, sfWrites[0].f.finish_first_lecture__c, /^\d{4}-\d{2}-\d{2}$/.test(sfWrites[0].f.Firstlecture_activitydate__c)], ["cs@example.com", "Onboading__c", true, true]);
  r = await call("PUT", "/api/mochica/cs/deliver/a0P000000000001AAA", { body: { field: "finish_first_lecture__c", value: true } });
  assert.deepEqual([r.code, r.same, sfWrites.length], [200, true, 1]);
  const h = (await pool.query(`SELECT body FROM mc_cs_history WHERE aid='001000000000001' AND kind='deliver'`)).rows;
  assert.ok(h.length === 1 && /初回レクチャー 未 → 済/.test(h[0].body));
  ok("納品管理：SF に書く・済で日付を足す・同じ値は書かない・一覧にない段階と知らないオンボーディングは断る・活動記録に残る");
}
console.log(`\n${pass} 件 ok`);
