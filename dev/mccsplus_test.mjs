// CS管理の第2段階（年間施策・営業からの引き継ぎ・営業に入力を頼む）の試験（2027-01-01 福井さん）
// 確かめること：
//   年間施策：どの月にどの会社が対象か（有料開始の◯か月後・更新月の◯か月前・毎年◯月）／12か月の帯と表の数え方がそろう／状況は変わったものだけ書く・まとめて書ける／
//             施策は管理者だけが決められる・消えずに「止めた」形で残る／顧客リストに無い会社には書かない
//   引き継ぎ：納品管理と同じ SF の読み込みを使う（SF を読む回数が増えない）／空の項目／「受け取った」の印とメモ／項目を読めないときは「空」と言わない
//   頼む　　：下見（dry）では送らない／宛先が1人に決まらないときは送らない／7日以内は重ねて送らない／送れなかったら控えに残して文を返す／空の項目が無ければ頼まない
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccsplus_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";
import { ymAdd, fyOf, fyMonths, whenText, cleanMeasures, planTargets, planBuild, pickMember, askText, MEASURES_DEFAULT, PLAN_STATUSES } from "../server/mccsplus.js";
import { onbSoql, HAND } from "../server/mccsdeliver.js";
import { registerMcCs } from "../server/mccs.js";

let pass = 0; const ok = (m) => { pass++; console.log("ok " + m); };

// ---------- 1. 部品 ----------
{
  assert.deepEqual([ymAdd("2026-12", 1), ymAdd("2027-01", -2), ymAdd("2026-03", 11), ymAdd("2026-03", 0)], ["2027-01", "2026-11", "2027-02", "2026-03"]);
  assert.deepEqual([fyOf("2026-03"), fyOf("2027-02"), fyOf("2027-03")], [2026, 2026, 2027]);
  assert.deepEqual([fyMonths(2026)[0], fyMonths(2026)[11], fyMonths(2026).length], ["2026-03", "2027-02", 12]);
  const rows = [{ aid: "a", start: "2026-10", end: "2027-09" }, { aid: "b", start: "2026-12", end: "2027-03" }, { aid: "c", start: "", end: "" }];
  const [s1, , r2] = MEASURES_DEFAULT;
  assert.deepEqual(planTargets(s1, rows, "2027-01").map((r) => r.aid), ["b"]);          // 12月開始の会社は、1か月後の1月が対象
  assert.deepEqual(planTargets(s1, rows, "2026-11").map((r) => r.aid), ["a"]);
  assert.deepEqual(planTargets(r2, rows, "2027-01").map((r) => r.aid), ["b"]);          // 3月が更新月の会社は、2か月前の1月が対象
  assert.deepEqual(planTargets(r2, rows, "2027-07").map((r) => r.aid), ["a"]);
  assert.deepEqual(planTargets({ when: { type: "month", list: [1, 6] } }, rows, "2027-01").length, 3);   // 毎年1月・6月は契約中の全社
  assert.deepEqual(planTargets({ when: { type: "month", list: [1, 6] } }, rows, "2027-02").length, 0);
  assert.deepEqual([whenText(s1), whenText(r2), whenText({ when: { type: "month", list: [1, 6] } }), whenText({ when: { type: "start", months: 0 } })], ["有料開始の1か月後", "更新月の2か月前", "毎年 1・6月（契約中の全社）", "有料開始の月"]);
  // 画面の組み立て（束ねた作り）は、1社ずつ確かめる planTargets と同じ会社を返す
  const all3 = [...MEASURES_DEFAULT, { key: "mon", name: "毎年", ch: "メール", when: { type: "month", list: [1, 6] } }];
  for (const mk of fyMonths(2026)) {
    const b = planBuild(rows, all3, [{ aid: "b", mkey: "start1", ym: "2027-01", status: "完了", memo: "m" }, { aid: "c", mkey: "mon", ym: "2027-01", status: "対象外", memo: "" }], mk, fyMonths(2026));
    assert.deepEqual(b.measures.map((m) => m.rows.map((r) => r.aid)), all3.map((m) => planTargets(m, rows, mk).map((r) => r.aid)), mk);
    assert.deepEqual(b.months.find((x) => x.ym === mk), { ym: mk, total: b.measures.reduce((n, m) => n + m.total, 0), done: b.measures.reduce((n, m) => n + m.done, 0) }, mk);   // 帯の数＝表の合計
  }
  ok("月の足し引き・期・対象の会社（有料開始の後／更新月の前／毎年の月）・帯と表の数がそろう");

  let n = 0; const mk = () => "new" + ++n;
  const c = cleanMeasures([{ key: "start1", name: " 活用状況の確認 ", ch: "電話", when: { type: "start", months: 1 } }, { name: "年賀のごあいさつ", ch: "はがき", when: { type: "month", list: [12, 12, 13, "1"] } },
    { key: "start1", name: "鍵が重なった", when: { type: "renew", months: 3 }, active: false }, { name: "", when: { type: "start", months: 1 } }, { name: "時期なし", when: {} }, { name: "先すぎる", when: { type: "renew", months: 13 } }], mk);
  assert.deepEqual(c, [{ key: "start1", name: "活用状況の確認", ch: "電話", when: { type: "start", months: 1 }, active: true }, { key: "new1", name: "年賀のごあいさつ", ch: "そのほか", when: { type: "month", list: [1, 12] }, active: true },
    { key: "new2", name: "鍵が重なった", ch: "そのほか", when: { type: "renew", months: 3 }, active: false }]);
  assert.deepEqual(cleanMeasures(MEASURES_DEFAULT), MEASURES_DEFAULT);   // はじめの施策は、そのまま保存できる形
  assert.deepEqual(cleanMeasures("x"), []);
  ok("施策の整え方（鍵は変えない・重なりと無いものにだけ付ける・直せない形は落とす）");

  const ms = [{ email: "Sato@example.com", name: "佐藤 太郎", active: true }, { email: "sato2@example.com", name: "佐藤太郎", active: false }, { email: "a@example.com", name: "田中 花子" }, { email: "b@example.com", name: "田中花子" }, { name: "メール無し" }];
  assert.deepEqual(pickMember("佐藤太郎", ms), { email: "sato@example.com", name: "佐藤 太郎" });   // 空白の有無は同じ人。やめた人は数えない
  assert.deepEqual([pickMember("田中 花子", ms).why, pickMember("山田", ms).why, pickMember("", ms).why, pickMember("メール無し", ms).why], ["same", "none", "noname", "none"]);
  const t = askText({ to: "佐藤 太郎", by: "担当A", company: "株式会社あおば工業", items: ["業種", "電話"], url: "https://example.my.salesforce.com/001" });
  assert.match(t, /^【SHOBO CS管理】SF の入力のお願い\n佐藤 太郎さん、担当Aです。\n株式会社あおば工業 の次の項目/); assert.match(t, /・業種\n・電話\nSF：https:\/\/example\.my\.salesforce\.com\/001/);
  assert.ok(!askText({ to: "x", by: "y", company: "z", items: ["業種"], url: "" }).includes("SF："));
  ok("頼む相手の決め方（同じ名前が2人・名簿に無いときは決めない）・頼む文");

  // 引き継ぎの項目は、項目の定義で見えると分かったときだけ読む（分からないときに足すと、見えない項目1つで納品管理ごと開けなくなる）
  assert.ok(!HAND.some((f) => onbSoql(null).includes(f)));
  const q = onbSoql(new Set(["Id", "Account__c", "memo__c", "hearing_memo__c"]));
  assert.ok(q.includes("memo__c") && q.includes("hearing_memo__c") && !q.includes("message_sending__c"));
  ok("SF の引き継ぎの項目は、見えると確かめられたものだけ読む");
}

// ---------- 2. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log(`skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`); }
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  const routes = [];
  const app = Object.fromEntries(["get", "post", "put"].map((m) => [m, (p, fn) => routes.push({ m: m.toUpperCase(), re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
  const call = async (m, url, { user = "cs@example.com", body } = {}) => {
    const [pathOnly, qs = ""] = url.split("?");
    const r = routes.find((x) => x.m === m && x.re.test(pathOnly)); assert.ok(r, `道がありません：${m} ${pathOnly}`);
    const params = Object.fromEntries(Object.entries(pathOnly.match(r.re).groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const res = { code: 200, body: null, headersSent: false, status(c) { this.code = c; return this; }, type() { return this; }, json(j) { this.body = j; this.headersSent = true; return this; }, send(s) { this.body = JSON.parse(s); this.headersSent = true; return this; } };
    await r.fn({ user, params, body, query: Object.fromEntries(new URLSearchParams(qs)) }, res);
    return { code: res.code, ...res.body };
  };
  const A = "001000000000001", B = "001000000000002", C = "001000000000003";
  const cust = [
    { id: A + "AAA", name: "株式会社あおば工業", active: true, inCsv: true, owner: "佐藤 太郎", industry: "", emp: null, phone: "03-0000-0000", renew: "2027-04-01", csvRow: { name: "株式会社あおば工業", start: "2026-12", end: "2027-03" } },
    { id: B + "AAA", name: "みなと物流株式会社", active: true, inCsv: true, owner: "田中 花子", industry: "運輸", emp: 120, phone: "", renew: "2027-10-01", csvRow: { name: "みなと物流株式会社", start: "2026-10", end: "2027-09" } },
    { id: C + "AAA", name: "項目のそろった会社", active: true, inCsv: true, owner: "佐藤 太郎", industry: "製造", emp: 50, phone: "06-0000-0000", renew: "2027-06-01", csvRow: { name: "項目のそろった会社", start: "2026-06", end: "2027-05" } },
    { id: "", key: "sfなし", name: "SF に無い会社", inCsv: true, csvRow: { name: "SF に無い会社", start: "2026-12", end: "2027-11" } }];
  const opps = [{ Id: "006000000000001AAA", Name: "新規_あおば", AccountId: A + "AAA", Account: { Name: "株式会社あおば工業" }, CloseDate: "2026-12-10", Amount: 600000, Owner: { Name: "佐藤 太郎" } },
    { Id: "006000000000002AAA", Name: "新規_みなと", AccountId: B + "AAA", Account: { Name: "みなと物流株式会社" }, CloseDate: "2026-10-05", Amount: 480000, Owner: { Name: "田中 花子" } },
    { Id: "006000000000003AAA", Name: "新規_オンボなし", AccountId: "001000000000009AAA", Account: { Name: "オンボーディングの無い会社" }, CloseDate: "2026-11-01", Amount: 1, Owner: { Name: "佐藤 太郎" } }];
  const onbs = [{ Id: "a0P000000000001AAA", Name: "OB-1", Account__c: A + "AAA", Opptunity__c: "006000000000001AAA", CreatedDate: "2026-12-10T00:00:00Z", memo__c: "決裁は部長。LINE は未開設", message_sending__c: "", hearing_memo__c: " ", expectation__c: "内定承諾率を上げたい", winopp_owner__c: "佐藤 太郎" },
    { Id: "a0P000000000002AAA", Name: "OB-2", Account__c: B + "AAA", Opptunity__c: "006000000000002AAA", CreatedDate: "2026-10-05T00:00:00Z", memo__c: "あり", message_sending__c: "あり", hearing_memo__c: "あり" }];
  let sfReads = 0, seeHand = true; const sent = []; let chatOk = true, clock = Date.parse("2027-01-05T03:00:00Z");
  registerMcCs(app, { pool, mochicaSet: async () => new Set(["cs@example.com", "cs2@example.com"]), isAdmin: (req) => req.user === "admin@example.com",
    custData: async () => ({ rows: cust, sfBase: "https://example.my.salesforce.com", notes: [], csv: { n: cust.length } }), csvAccounts: async () => [], custVer: () => 0,
    listMembers: async () => [{ email: "cs@example.com", name: "担当A", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } }, { email: "cs2@example.com", name: "担当B", active: true, businesses: ["MOCHICA"], roles: [], biz_roles: { MOCHICA: ["cs"] } },
      { email: "sato@example.com", name: "佐藤太郎", active: true, businesses: ["MOCHICA"] }, { email: "t1@example.com", name: "田中 花子", active: true }, { email: "t2@example.com", name: "田中花子", active: true }],
    sfQueryAll: async (owner, soql) => { sfReads++; return /FROM Onboading__c/.test(soql) ? onbs : opps; }, sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
    sfDescribe: async () => ({ fields: ["Id", "Name", "Account__c", "Opptunity__c", "CreatedDate", ...(seeHand ? HAND : [])].map((name) => ({ name, type: "string", updateable: false })) }),
    notifyPerson: async (email, text) => { sent.push({ email, text }); return chatOk ? { ok: true } : { ok: false, reason: "kinbot とのやり取りが見つかりません" }; }, plusNow: () => clock });

  // ---- 年間施策 ----
  assert.equal((await call("GET", "/api/mochica/cs/plan?ym=2027-01", { user: "" })).code, 401);
  assert.equal((await call("GET", "/api/mochica/cs/plan?ym=2027-01", { user: "other@example.com" })).code, 403);
  let p = await call("GET", "/api/mochica/cs/plan?ym=2027-01");
  assert.deepEqual([p.code, p.ym, p.fy, p.tentative, p.n, p.statuses], [200, "2027-01", 2026, true, 4, PLAN_STATUSES]);
  assert.deepEqual(p.measures.map((m) => [m.key, m.rows.map((r) => r.name), m.total, m.done]), [["start1", ["株式会社あおば工業", "SF に無い会社"], 2, 0], ["start3", ["みなと物流株式会社"], 1, 0], ["renew2", ["株式会社あおば工業"], 1, 0]]);
  assert.deepEqual(p.months.find((x) => x.ym === "2027-01"), { ym: "2027-01", total: 4, done: 0 });   // 帯の数＝下の表の合計
  assert.equal(p.months.length, 12);
  assert.deepEqual((await call("GET", "/api/mochica/cs/plan?ym=なにか")).ym, "2027-01");   // 月が読めなければ今月（試験の時計は 2027-01）
  ok("年間施策：メンバーだけが見られる・その月の対象の会社・帯と表の数がそろう・月が無ければ今月");

  let r = await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start1", ym: "2027-01", aid: A, status: "完了" } });
  assert.deepEqual([r.code, r.changed], [200, 1]);
  assert.equal((await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start1", ym: "2027-01", aid: A, status: "完了" } })).changed, 0);   // 同じ値は書かない
  assert.equal((await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start1", ym: "2027-01", aid: A, memo: "1/8 に電話。\n活用は順調" } })).changed, 1);
  assert.equal((await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "renew2", ym: "2027-01", aid: A, status: "対象外" } })).changed, 1);
  for (const [body, code] of [[{ mkey: "start1", ym: "2027-1", aid: A, status: "完了" }, 400], [{ mkey: "無い施策", ym: "2027-01", aid: A, status: "完了" }, 404], [{ mkey: "start1", ym: "2027-01", aid: A, status: "済み" }, 400],
    [{ mkey: "start1", ym: "2027-01", aid: "001999999999999", status: "完了" }, 404], [{ mkey: "start1", ym: "2027-01", aid: A }, 400], [{ mkey: "start1", ym: "2027-01", aids: [A], memo: "x" }, 400]])
    assert.equal((await call("PUT", "/api/mochica/cs/plan/act", { body })).code, code, JSON.stringify(body));
  p = await call("GET", "/api/mochica/cs/plan?ym=2027-01");
  const a1 = p.measures[0].rows[0];
  assert.deepEqual([a1.status, a1.memo, a1.by, p.measures[0].done, p.measures[2].total, p.measures[2].rows[0].status], ["完了", "1/8 に電話。\n活用は順調", "担当A", 1, 0, "対象外"]);
  assert.deepEqual(p.months.find((x) => x.ym === "2027-01"), { ym: "2027-01", total: 3, done: 1 });   // 対象外は数えない
  let h = (await pool.query(`SELECT body, by_user FROM mc_cs_history WHERE aid=$1 AND kind='plan' ORDER BY id`, [A])).rows;
  assert.deepEqual(h.map((x) => x.body), ["年間施策「活用状況の確認」（2027年1月）：未対応 → 完了", "年間施策「更新前の振り返り」（2027年1月）：未対応 → 対象外"]);   // メモだけの直しは活動記録に残さない
  // まとめて：顧客リストに無い会社は飛ばし、変わった会社だけ書く
  r = await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start1", ym: "2027-01", aids: [A, "n:sfなし", "001999999999999", A], status: "完了" } });
  assert.deepEqual([r.code, r.changed, r.skipped], [200, 1, 1]);
  p = await call("GET", "/api/mochica/cs/plan?ym=2027-01");
  assert.deepEqual([p.measures[0].done, p.measures[0].rows[0].memo], [2, "1/8 に電話。\n活用は順調"]);   // まとめて変えても、前のメモは消えない
  // メモと状況の保存が重なっても、どちらも残る（メモを打ってすぐ状況を選ぶと、2つの保存がほぼ同時に届く。2027-01-01 レビューで見つけた形）
  await Promise.all([call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start3", ym: "2027-01", aid: B, memo: "先に打ったメモ" } }), call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start3", ym: "2027-01", aid: B, status: "対応中" } })]);
  await Promise.all([call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start3", ym: "2027-01", aid: B, status: "完了" } }), call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "start3", ym: "2027-01", aid: B, memo: "あとから直したメモ" } })]);
  assert.deepEqual((await pool.query(`SELECT status, memo FROM mc_cs_plan WHERE aid=$1 AND mkey='start3' AND ym='2027-01'`, [B])).rows[0], { status: "完了", memo: "あとから直したメモ" });
  ok("年間施策：状況とメモを書く・同じ値は書かない・対象外は数えない・まとめて書く・活動記録・重なった保存でも消えない");

  const mine = [{ key: "start1", name: "活用の電話", ch: "電話", when: { type: "start", months: 1 } }, { name: "お役立ちメール", ch: "メール", when: { type: "month", list: [1, 6] } }];
  assert.equal((await call("PUT", "/api/mochica/cs/plan/measures", { body: { measures: mine } })).code, 403);
  assert.equal((await call("PUT", "/api/mochica/cs/plan/measures", { user: "admin@example.com", body: { measures: [] } })).code, 400);
  assert.equal((await call("PUT", "/api/mochica/cs/plan/measures", { user: "admin@example.com", body: { measures: [...mine, { name: "時期なし" }] } })).code, 400);   // 落ちる施策があるときは、黙って捨てずに断る
  r = await call("PUT", "/api/mochica/cs/plan/measures", { user: "admin@example.com", body: { measures: mine } });
  assert.deepEqual([r.code, r.all.map((m) => [m.name, m.active]), /^m[a-z0-9]+$/.test(r.all[1].key)], [200, [["活用の電話", true], ["お役立ちメール", true], ["活用の振り返り", false], ["更新前の振り返り", false]], true]);
  p = await call("GET", "/api/mochica/cs/plan?ym=2027-01");
  assert.deepEqual([p.tentative, p.measures.map((m) => [m.name, m.rows.length, m.done]), p.all.length], [false, [["活用の電話", 2, 2], ["お役立ちメール", 4, 0]], 4]);   // 名前を変えても前の記録はつながったまま・止めた施策は出さない
  assert.equal((await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: "renew2", ym: "2027-01", aid: A, status: "未対応" } })).changed, 1);   // 止めた施策の記録も直せる（鍵が残っている）
  ok("年間施策：施策は管理者だけが決める・名前を変えても記録はつながる・外した施策は「止めた」形で残る");

  // ---- 営業からの引き継ぎ ----
  sfReads = 0;
  let hd = await call("GET", "/api/mochica/cs/hand");
  assert.deepEqual([hd.code, hd.handOk, hd.rows.length, sfReads], [200, true, 3, 2]);
  const byName = (j) => Object.fromEntries(j.rows.map((x) => [x.name, x]));
  let hr = byName(hd);
  assert.deepEqual([hr["株式会社あおば工業"].miss, hr["株式会社あおば工業"].hand.memo, hr["株式会社あおば工業"].owner, hr["株式会社あおば工業"].inList, hr["みなと物流株式会社"].miss, hr["オンボーディングの無い会社"].hand, hr["オンボーディングの無い会社"].miss, hr["オンボーディングの無い会社"].inList],
    [["申し送り事項", "顧客へのヒアリング内容"], "決裁は部長。LINE は未開設", "佐藤 太郎", true, [], null, [], false]);
  await call("GET", "/api/mochica/cs/deliver"); await call("GET", "/api/mochica/cs/hand");
  assert.equal(sfReads, 2);   // 納品管理と同じ1回の読み込み（3分の控え）を使う
  assert.ok(!JSON.stringify((await call("GET", "/api/mochica/cs/deliver")).rows).includes("決裁は部長"));   // 納品管理の返事には長い文を入れない
  r = await call("PUT", "/api/mochica/cs/hand/006000000000001AAA", { body: { got: true, note: "LINE の開設から案内する" } });
  assert.deepEqual([r.code, r.got.by, r.note], [200, "担当A", "LINE の開設から案内する"]);
  r = await call("PUT", "/api/mochica/cs/hand/006000000000001AAA", { user: "cs2@example.com", body: { note: "メモだけ直した" } });
  assert.deepEqual([r.got.by, r.note], ["担当A", "メモだけ直した"]);   // メモだけ直しても、受け取った人は変わらない
  assert.equal((await call("PUT", "/api/mochica/cs/hand/006000000000009AAA", { body: { got: true } })).code, 404);
  assert.equal((await call("PUT", "/api/mochica/cs/hand/x", { body: { got: true } })).code, 400);
  assert.equal((await call("PUT", "/api/mochica/cs/hand/006000000000001AAA", { body: {} })).code, 400);
  hr = byName(await call("GET", "/api/mochica/cs/hand"));
  assert.deepEqual([hr["株式会社あおば工業"].got.by, hr["株式会社あおば工業"].note, hr["みなと物流株式会社"].got], ["担当A", "メモだけ直した", null]);
  r = await call("PUT", "/api/mochica/cs/hand/006000000000001AAA", { body: { got: false } });
  assert.equal(r.got, null);
  h = (await pool.query(`SELECT body FROM mc_cs_history WHERE aid=$1 AND kind='hand' ORDER BY id`, [A])).rows.map((x) => x.body);
  assert.deepEqual(h, ["営業からの引き継ぎを受け取った（受注 2026/12/10）", "営業からの引き継ぎの「受け取った」を取り消した"]);
  // 印とメモの保存が重なっても、どちらも残る（メモを打ってすぐ「受け取った」を押した形）
  await Promise.all([call("PUT", "/api/mochica/cs/hand/006000000000002AAA", { body: { note: "打ったメモ" } }), call("PUT", "/api/mochica/cs/hand/006000000000002AAA", { body: { got: true } })]);
  await Promise.all([call("PUT", "/api/mochica/cs/hand/006000000000002AAA", { body: { got: true } }), call("PUT", "/api/mochica/cs/hand/006000000000002AAA", { user: "cs2@example.com", body: { note: "直したメモ" } })]);
  assert.deepEqual((await pool.query(`SELECT got, note, got_by FROM mc_cs_hand WHERE opp_id='006000000000002AAA'`)).rows[0], { got: true, note: "直したメモ", got_by: "担当A" });
  ok("引き継ぎ：納品管理と同じ SF の読み込み・空の項目・受け取った印とメモ・活動記録・重なった保存でも消えない");

  // ---- 営業に入力を頼む ----
  const ASK = "/api/mochica/cs/ask";
  r = await call("POST", ASK, { body: { kind: "hand", oppId: "006000000000001AAA", dry: true } });
  assert.deepEqual([r.code, r.dry, r.to, r.items, r.last, sent.length], [200, true, { name: "佐藤太郎" }, ["申し送り事項", "顧客へのヒアリング内容"], null, 0]);   // 下見では送らない
  assert.match(r.text, /佐藤 太郎さん、担当Aです。\n株式会社あおば工業 の次の項目[\s\S]*SF：https:\/\/example\.my\.salesforce\.com\/a0P000000000001AAA/);
  r = await call("POST", ASK, { body: { kind: "hand", oppId: "006000000000001AAA" } });
  assert.deepEqual([r.code, r.to, sent.length, sent[0].email], [200, { name: "佐藤太郎" }, 1, "sato@example.com"]);
  r = await call("POST", ASK, { body: { kind: "hand", oppId: "006000000000001AAA" } });
  assert.deepEqual([r.code, r.dup, sent.length], [409, true, 1]); assert.match(r.error, /01\/05 に 担当Aさんが 佐藤太郎さんへ頼んでいます/);   // 7日以内は重ねて送らない
  assert.equal((await call("POST", ASK, { body: { kind: "hand", oppId: "006000000000001AAA", again: true } })).code, 200);   // 「もう一度頼む」を選んだときだけ
  assert.equal(sent.length, 2);
  hr = byName(await call("GET", "/api/mochica/cs/hand"));
  assert.deepEqual([hr["株式会社あおば工業"].ask.to, hr["株式会社あおば工業"].ask.by], ["佐藤太郎", "担当A"]);
  for (const [body, code] of [[{ kind: "hand", oppId: "006000000000002AAA" }, 400], [{ kind: "hand", oppId: "006000000000003AAA" }, 400], [{ kind: "hand", oppId: "006000000000009AAA" }, 404], [{ kind: "x" }, 400],
    [{ kind: "sf", aid: C }, 400], [{ kind: "sf", aid: "n:sfなし" }, 400], [{ kind: "sf", aid: "001999999999999" }, 404]])
    assert.equal((await call("POST", ASK, { body })).code, code, JSON.stringify(body));   // 空の項目が無い・オンボーディングが無い・SF に取引先が無い会社は頼まない
  assert.equal(sent.length, 2);
  r = await call("POST", ASK, { body: { kind: "sf", aid: B, dry: true } });
  assert.deepEqual([r.to, r.items, r.toName], [null, ["電話"], "田中 花子"]); assert.match(r.why, /2人以上いて/);
  r = await call("POST", ASK, { body: { kind: "sf", aid: B } });
  assert.deepEqual([r.code, r.noto, sent.length], [409, true, 2]); assert.match(r.text, /みなと物流株式会社 の次の項目[\s\S]*・電話/);   // 同じ名前が2人いるときは送らず、文を返す
  chatOk = false;
  r = await call("POST", ASK, { body: { kind: "sf", aid: A } });
  assert.deepEqual([r.code, r.noto, sent.length], [502, true, 3]); assert.match(r.error, /佐藤太郎さんに Chat で送れませんでした（kinbot とのやり取りが見つかりません）/); assert.match(r.text, /・業種\n・従業員数/);
  chatOk = true;
  assert.equal((await call("POST", ASK, { body: { kind: "sf", aid: A } })).code, 200);   // 送れなかった控えは「頼んだ」に数えない（すぐ送り直せる）
  let al = await call("GET", ASK);
  assert.deepEqual(al.items.map((x) => [x.aid, x.to, x.by]), [[A, "佐藤太郎", "担当A"]]);
  clock += 8 * 864e5;
  assert.equal((await call("POST", ASK, { body: { kind: "sf", aid: A } })).code, 200);   // 7日を過ぎたら、また頼める
  const rowsDb = (await pool.query(`SELECT kind, ok FROM mc_cs_asks ORDER BY id`)).rows.map((x) => `${x.kind}:${x.ok}`);
  assert.deepEqual(rowsDb, ["hand:true", "hand:true", "sf:false", "sf:true", "sf:true"]);
  h = (await pool.query(`SELECT body FROM mc_cs_history WHERE aid=$1 AND kind='ask' ORDER BY id`, [A])).rows.map((x) => x.body);
  assert.deepEqual([h.length, h[0], h[2]], [4, "営業（佐藤太郎さん）に SF の入力を頼んだ：申し送り事項・顧客へのヒアリング内容", "営業（佐藤太郎さん）に SF の入力を頼んだ：業種・従業員数"]);
  ok("頼む：下見では送らない・宛先が決まらなければ送らない・7日以内は重ねない・送れなかったら文を返す・控えと活動記録");

  // 同じ会社への依頼を2人がほぼ同時に押しても、届くのは1通（送っている間は、次の依頼を断る）
  {
    cust[2].phone = ""; const n0 = sent.length;   // 「項目のそろった会社」の電話を空にして、頼める会社にする
    const two = await Promise.all([call("POST", ASK, { body: { kind: "sf", aid: C } }), call("POST", ASK, { user: "cs2@example.com", body: { kind: "sf", aid: C } })]);
    assert.deepEqual([two.map((x) => x.code).sort(), sent.length - n0], [[200, 409], 1]);
    cust[2].phone = "06-0000-0000";
  }
  ok("頼む：同じ会社へ同時に2人が押しても1通だけ");

  // 1日に頼める数の上限（連打で同じ人に何十通も届かないように）
  await pool.query(`INSERT INTO mc_cs_asks (kind, ref, by_email, ok, at) SELECT 'sf', 'x' || i, 'cs2@example.com', true, $1::timestamptz FROM generate_series(1, 40) i`, [new Date(clock - 3600e3)]);
  assert.equal((await call("POST", ASK, { user: "cs2@example.com", body: { kind: "sf", aid: A, again: true } })).code, 429);
  ok("頼む：1日40件まで");

  // 引き継ぎの項目を読めないとき（項目の定義に無い）は、「空」と言わない・頼ませない。納品管理は今までどおり開く
  {
    const routes2 = []; const app2 = Object.fromEntries(["get", "post", "put"].map((m) => [m, (pp, fn) => routes2.push({ m: m.toUpperCase(), re: new RegExp("^" + pp.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
    const call2 = async (m, url, body) => { const rt = routes2.find((x) => x.m === m && x.re.test(url)); const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } }; await rt.fn({ user: "cs@example.com", params: {}, body, query: {} }, res); return { code: res.code, ...res.body }; };
    registerMcCs(app2, { pool, mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: () => false, custData: async () => ({ rows: cust, sfBase: "", notes: [], csv: { n: 4 } }), csvAccounts: async () => [], custVer: () => 0, listMembers: async () => [],
      sfQueryAll: async (o, soql) => (/FROM Onboading__c/.test(soql) ? (assert.ok(!soql.includes("memo__c")), onbs.map(({ memo__c, message_sending__c, hearing_memo__c, expectation__c, ...x }) => x)) : opps), sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
      sfDescribe: async () => { throw new Error("項目の定義を読めない"); }, notifyPerson: async () => { throw new Error("送ってはいけない"); } });
    const j = await call2("GET", "/api/mochica/cs/hand");
    assert.deepEqual([j.code, j.handOk, j.rows.map((x) => x.miss.length), j.rows.map((x) => x.hand)], [200, false, [0, 0, 0], [null, null, null]]);   // 読めていないのに「（空）」と出さないよう、中身は返さない
    assert.equal((await call2("POST", ASK, { kind: "hand", oppId: "006000000000001AAA" })).code, 400);
    assert.equal((await call2("GET", "/api/mochica/cs/deliver")).code, 200);
  }
  // 3つのうち1つだけ読めるとき：読めた項目だけで「空」を決める（読めない項目を空と取り違えて、入っているのに頼まない）
  {
    const routes3 = []; const app3 = Object.fromEntries(["get", "post", "put"].map((m) => [m, (pp, fn) => routes3.push({ m: m.toUpperCase(), re: new RegExp("^" + pp.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn })]));
    const call3 = async (m, url, body) => { const rt = routes3.find((x) => x.m === m && x.re.test(url)); const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } }; await rt.fn({ user: "cs@example.com", params: {}, body, query: {} }, res); return { code: res.code, ...res.body }; };
    registerMcCs(app3, { pool, mochicaSet: async () => new Set(["cs@example.com"]), isAdmin: () => false, custData: async () => ({ rows: cust, sfBase: "", notes: [], csv: { n: 4 } }), csvAccounts: async () => [], custVer: () => 0, listMembers: async () => [],
      sfQueryAll: async (o, soql) => (/FROM Onboading__c/.test(soql) ? onbs.map(({ message_sending__c, hearing_memo__c, expectation__c, ...x }) => x) : opps), sfOperator: async () => "op@example.com", sfActor: async (req) => req.user,
      sfDescribe: async () => ({ fields: ["Id", "Name", "Account__c", "Opptunity__c", "CreatedDate", "memo__c"].map((name) => ({ name, type: "string", updateable: false })) }), notifyPerson: async () => { throw new Error("送ってはいけない"); } });
    const j = await call3("GET", "/api/mochica/cs/hand");
    const by3 = Object.fromEntries(j.rows.map((x) => [x.name, x]));
    assert.deepEqual([j.handOk, j.see, by3["株式会社あおば工業"].miss, by3["みなと物流株式会社"].miss], [true, { memo: true, msg: false, hearing: false, expect: false }, [], []]);   // あおば工業は「CS への引き継ぎ」が入っている＝頼む項目なし
    assert.equal((await call3("POST", ASK, { kind: "hand", oppId: "006000000000001AAA" })).code, 400);
  }
  ok("引き継ぎ：SF の項目を読めないときは「空」と言わない・一部だけ読めるときは読めた項目だけで決める・納品管理は開く");

  // ---- 重さ：2,000社・施策10個・記録2万件で、年間施策を1回開く ----
  {
    const big = Array.from({ length: 2000 }, (_, i) => ({ id: `001${String(i).padStart(12, "0")}AAA`, name: `会社${i}`, active: true, inCsv: true, owner: "佐藤 太郎", csvRow: { name: `会社${i}`, start: `2026-${String((i % 12) + 1).padStart(2, "0")}`, end: `2027-${String((i % 12) + 1).padStart(2, "0")}` } }));
    cust.length = 0; cust.push(...big);
    const ms = [...Array.from({ length: 4 }, (_, i) => ({ name: `開始後${i}`, ch: "電話", when: { type: "start", months: i } })), ...Array.from({ length: 4 }, (_, i) => ({ name: `更新前${i}`, ch: "メール", when: { type: "renew", months: i } })),
      { name: "毎年A", ch: "メール", when: { type: "month", list: [1, 4, 7, 10] } }, { name: "毎年B", ch: "手紙", when: { type: "month", list: [1, 8, 12] } }];
    const sv = await call("PUT", "/api/mochica/cs/plan/measures", { user: "admin@example.com", body: { measures: ms } });
    const keyA = sv.all.find((m) => m.name === "毎年A").key;
    await pool.query(`INSERT INTO mc_cs_plan (aid, mkey, ym, status) SELECT '001' || lpad(i::text, 12, '0'), $1, m, '完了' FROM generate_series(0, 1999) i, unnest(ARRAY['2026-04','2026-07','2026-10','2027-01','2026-03','2026-05','2026-06','2026-08','2026-09','2026-11']) m`, [keyA]);
    let j;
    // 組み立て（サーバーが自分で止まる部分）は、現場の5倍の量でも 50ms より短いこと
    const acts2 = (await pool.query(`SELECT aid, mkey, ym, status, memo, updated_by, updated_at FROM mc_cs_plan WHERE ym >= '2026-03' AND ym <= '2027-02'`)).rows;
    const live = big.map((x) => ({ aid: x.id.slice(0, 15), name: x.name, owner: "", start: x.csvRow.start, end: x.csvRow.end }));
    assert.ok(acts2.length >= 20000);
    await perf("年間施策の組み立て（2,000社・施策10個・記録2万件）", () => planBuild(live, sv.all.filter((m) => m.active), acts2, "2027-01", fyMonths(2026)), { ms: 200 });
    // 通しの時間。止まった時間は見ない：試験の DB（PGlite）は同じ流れの中で動くので、2万行を読む間は必ず止まる（本番の PostgreSQL は別の流れ）
    await perf("年間施策を開く（2,000社・施策10個・記録2万件）", async () => { j = await call("GET", "/api/mochica/cs/plan?ym=2027-01"); }, { ms: 1500, block: 1500 });
    assert.deepEqual([j.code, j.n, j.measures.find((m) => m.name === "毎年A").done], [200, 2000, 2000]);
    await perf("まとめて500社を完了にする", async () => { j = await call("PUT", "/api/mochica/cs/plan/act", { body: { mkey: sv.all.find((m) => m.name === "毎年B").key, ym: "2027-01", aids: big.slice(0, 600).map((x) => x.id.slice(0, 15)), status: "完了" } }); }, { ms: 3000, block: 3000, runs: 1 });
    assert.deepEqual([j.code, j.changed], [200, 500]);   // 1回は500社まで
  }
  ok("重さ：2,000社でも年間施策がすぐ開く・まとめて書ける");
}
console.log(`\nすべて ok（${pass} 件）`);
