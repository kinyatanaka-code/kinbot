// CS管理の「SF の直し」（server/mccssffix.js）の試験（2026-12-24 福井さん）
// 確かめること：
//   ・管理者だけ／本人の SF がつながっていないときは書かない／dry を false と書かないと下見になる
//   ・決めた項目・決めた値だけ。受注した商談・更新でない商談には書かない
//   ・調べたときと値が変わっていたら飛ばす／書いた前後の値が残る／SF に断られた分は失敗として残る
//   ・回ごとに戻せる。書いたあとに人が直したものは戻さない
//   ・更新商談を作るのは、受注した前の商談につなぐときだけ・二重には作らない
//   ・解約で閉じる・戻すときは起動不要フラグを立てる（立てないと SF が新しいリードを作る）。できたリードの数を返す
//   ・リードをしまえるのは、この入口で閉じた商談からできた「過去ユーザー」のリードだけ。戻せる
//   ・200件でサーバーを止めない
// 使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mccssffix_test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";
import { _loadModel } from "../server/mcdash.js";
import { badItem, planItems, same, registerMcCsSfFix, MAX } from "../server/mccssffix.js";

let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
const A = (n) => "001" + String(n).padStart(12, "0") + "AAA", O = (n) => "006" + String(n).padStart(12, "0") + "AAA", U = "00510000007UvQ5AAK";
const acct = (n, to = "過去ユーザー") => ({ so: "Account", id: A(n), set: { acount_status__c: to }, expect: { acount_status__c: "ユーザー" } });

// ---------- 1. 部品 ----------
assert.equal(badItem(acct(1)), null);
assert.match(badItem(acct(1, "解約")), /取引先の状態は/);
assert.match(badItem({ so: "Contact", id: A(1), set: { Status: "x" } }), /直せるのは/);
assert.match(badItem({ so: "Lead", id: A(1), set: { Status: "NEW" }, expect: { Status: "アーカイブ" } }), /リードの状況は/);
assert.match(badItem({ so: "Account", id: "x' OR 1=1", set: { acount_status__c: "ユーザー" }, expect: {} }), /ID が正しく/);
assert.match(badItem({ so: "Account", id: A(1), set: { OwnerId: U }, expect: { OwnerId: U } }), /ここからは直せません/);
assert.match(badItem({ so: "Account", id: A(1), set: { constructor: "x" }, expect: {} }), /ここからは直せません/);
assert.match(badItem({ so: "Account", id: A(1), set: { acount_status__c: "ユーザー" } }), /expect/);
assert.match(badItem({ so: "Account", id: A(1), set: { acount_status__c: null }, expect: { acount_status__c: "ユーザー" } }), /空にできません/);
assert.equal(badItem({ so: "Account", id: A(1), set: { ID_Mochica_account__c: null }, expect: { ID_Mochica_account__c: "458" } }), null);
assert.match(badItem({ so: "Opportunity", id: O(1), set: { StageName: "07：更新" }, expect: { StageName: "02" } }), /段階は/);
assert.match(badItem({ so: "Opportunity", id: O(1), set: { CloseDate: "2027/07/01" }, expect: { CloseDate: "2027-08-06" } }), /日付/);
assert.ok(same(null, "") && same(36, "36") && !same("36", "543"));
ok("決めた項目・決めた値だけを受け付ける");

{
  const cl = (n) => ({ so: "Opportunity", id: O(n), set: { StageName: "99：解約" }, expect: { StageName: "02：更新意志未確認" } });
  const cur = [{ Id: O(1), Name: "a", StageName: "02：更新意志未確認", IsWon: false, RecordType: { Name: "リピート用" } }, { Id: O(2), Name: "b", StageName: "02：更新意志未確認", IsWon: true, RecordType: { Name: "リピート用" } },
    { Id: O(3), Name: "c", StageName: "02：更新意志未確認", IsWon: false, RecordType: { Name: "新規" } }, { Id: O(4), Name: "d", StageName: "05：日程調整", IsWon: false, RecordType: { Name: "リピート用" } }, { Id: O(5), Name: "e", StageName: "99：解約", IsWon: false, RecordType: { Name: "リピート用" } }];
  const p = planItems([1, 2, 3, 4, 5, 6, 1].map(cl), cur);
  assert.deepEqual(p.map((x) => !!x.after), [true, false, false, false, false, false, false]);
  assert.deepEqual([p[0].before, p[0].after], [{ StageName: "02：更新意志未確認" }, { StageName: "99：解約" }]);
  assert.match(p[1].skip, /受注/); assert.match(p[2].skip, /更新の商談ではありません/); assert.match(p[3].skip, /変わっています：段階＝05：日程調整/); assert.match(p[4].skip, /もう直って/); assert.match(p[5].skip, /見つかりません/); assert.match(p[6].skip, /2回/);
  ok("受注・更新以外・値が変わったもの・もう直ったものは飛ばす");
  const items = rowsOf(MAX, cl), now = rowsOf(MAX, (n) => ({ ...cur[0], Id: O(n) }));
  await perf("200件を確かめて分ける", () => { items.forEach(badItem); return planItems(items, now); });
}

// ダッシュボードの月別の「解約」：重複で閉じた分は SF に聞く時点で外す（会社の解約ではないため）
{
  const qs = []; const m = await _loadModel(async (o, q) => { qs.push(q); return /GROUP BY RecordType/.test(q) ? [{ rt: "リピート用", y: 2026, m: 12, st: "99：解約", c: true, n: 2, amt: 0 }] : []; }, "o", "2026-12-24");
  assert.ok(qs[0].includes("(NOT (StageName = '99：解約' AND order_reason_detail__c LIKE '%重複%'))")); assert.equal(m.months["2026-12"].churn.n, 2);
  ok("ダッシュボードの解約に、重複で閉じた更新商談を数えない");
}

// ---------- 2. API を通しで（PGlite） ----------
const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) console.log(`skip：MCCALL_TEST_PGLITE が無いので、API の試験は飛ばします（部品 ${pass} 件は ok）`);
else {
  const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
  const db = new PGlite();
  const pool = { query: async (q, p) => { const r = await db.query(q, p); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  const routes = {}; const app = { get: (p, f) => { routes["GET " + p] = f; }, post: (p, f) => { routes["POST " + p] = f; } };
  // 偽の SF：書かれたら本当に値が変わる。A(3) だけは入力規則で断る
  const SF = { Account: rowsOf(MAX + 5, (n) => ({ Id: A(n), Name: `会社${n}`, acount_status__c: "ユーザー", ID_Mochica_account__c: null })),
    Opportunity: [{ Id: O(1), Name: "前の商談", AccountId: A(1), ContactId: "003000000000001AAA", IsWon: true, StageName: "07：更新", RecordType: { Name: "リピート用" } }, { Id: O(2), Name: "負けた商談", AccountId: A(1), IsWon: false, StageName: "99：解約", RecordType: { Name: "リピート用" } }] };
  let actor = null, hook = null, writes = 0; const made = [];
  registerMcCsSfFix(app, { P: () => pool, guard: (fn) => fn, who: async () => "福井 聖", isAdmin: (r) => r.user !== "cs@example.com", sfActor: async (r) => actor || r.user,
    sfQueryAll: async (o, q) => { const so = /FROM (\w+)/.exec(q)[1]; if (q.includes("opp_primarycheck__c = false")) return SF[so].filter((r) => q.includes(r.Id) && r.opp_primarycheck__c === false); if (q.includes("Process_flow_stopfrag__c = true")) return SF[so].filter((r) => q.includes(r.Id) && r.Process_flow_stopfrag__c === true); const w = /(\w+) IN \(/.exec(q); if (w && w[1] !== "Id") { const v = new Set([...q.matchAll(/'(\w{15,18})'/g)].map((x) => x[1])); return SF[so].filter((r) => v.has(r[w[1]])); } const m = /WHERE before_opp__c = '(\w+)'/.exec(q); if (m) return SF[so].filter((r) => r.before_opp__c === m[1]);
      const ids = new Set([...q.matchAll(/'(\w{15,18})'/g)].map((x) => x[1])); return SF[so].filter((r) => ids.has(r.Id)).map((r) => ({ ...r })); },
    sfUpdateMany: async (o, so, recs) => { writes++; assert.equal(new Set(recs.map((r) => r.Id)).size, recs.length); return recs.map(({ Id, ...f }) => { if (Id === A(3)) return { id: Id, ok: false, error: "FIELD_CUSTOM_VALIDATION_EXCEPTION: 入力してください" }; const row = SF[so].find((r) => r.Id === Id); if (so === "OpportunityContactRole" && f.IsPrimary === false) row.off = true; Object.assign(row, f); if (hook) hook(so, f, Id); return { id: Id, ok: true, error: "" }; }); },
    sfCreate: async (o, so, f) => { const id = O(900 + made.length); made.push(f); (SF[so] ||= []).push({ Id: id, ...f }); return { ok: true, id }; } });
  const call = async (k, { user = "admin@example.com", body, query = {} } = {}) => { const res = { code: 200, status(c) { this.code = c; return this; }, json(j) { this.body = j; return this; } }; await routes[k]({ user, body, query }, res); return { code: res.code, ...res.body }; };
  const AP = "POST /api/mochica/cs/sffix/apply", UN = "POST /api/mochica/cs/sffix/undo", CR = "POST /api/mochica/cs/sffix/create", RU = "GET /api/mochica/cs/sffix/runs";
  const st = (n) => SF.Account.find((r) => r.Id === A(n)).acount_status__c;

  assert.equal((await call(AP, { user: "cs@example.com", body: { run: "t", dry: false, items: [acct(1)] } })).code, 403);
  actor = "daiko@example.com"; let r = await call(AP, { body: { run: "t", dry: false, items: [acct(1)] } });
  assert.equal(r.code, 400); assert.match(r.error, /ご自分の Salesforce/); actor = null;
  r = await call(AP, { body: { run: "t", items: [acct(1)] } }); assert.deepEqual([r.dry, r.write, r.done, writes], [true, 1, 0, 0]);
  assert.equal((await call(AP, { body: { dry: false, items: [acct(1)] } })).code, 400);
  assert.equal((await call(AP, { body: { run: "t", dry: false, items: rowsOf(MAX + 1, acct) } })).code, 400);
  assert.equal((await call(AP, { body: { run: "t", dry: false, items: [acct(1), { so: "Opportunity", id: O(1), set: { StageName: "99：解約" }, expect: { StageName: "x" } }] } })).code, 400);
  assert.equal(writes, 0);
  ok("管理者以外・代わりの人の名前・回の名前なし・201件・混ぜ書きは断る。既定は下見");

  SF.Account.find((x) => x.Id === A(4)).acount_status__c = "休眠";
  r = await call(AP, { body: { run: "t1", dry: false, items: [1, 2, 3, 4].map((n) => acct(n)) } });
  assert.deepEqual([r.write, r.done, r.failed, r.skipped], [3, 2, 1, 1]); assert.match(r.rows[2].err, /入力してください/);
  assert.deepEqual([st(1), st(2), st(3), st(4)], ["過去ユーザー", "過去ユーザー", "ユーザー", "休眠"]);
  r = await call(RU, { query: { run: "t1" } }); assert.deepEqual(r.rows.map((x) => [x.rec_id, x.ok, x.before_v.acount_status__c, x.by_user]), [[A(1), true, "ユーザー", "福井 聖"], [A(2), true, "ユーザー", "福井 聖"], [A(3), false, "ユーザー", "福井 聖"]]);
  ok("書けた分・断られた分・飛ばした分が分かれ、前の値が残る");

  SF.Account.find((x) => x.Id === A(2)).acount_status__c = "商談進行中";
  r = await call(UN, { body: { run: "t1" } }); assert.deepEqual([r.dry, r.write, r.skipped], [true, 1, 1]); assert.equal(st(1), "過去ユーザー");
  r = await call(UN, { body: { run: "t1", dry: false } }); assert.deepEqual([r.done, r.skipped, st(1), st(2)], [1, 1, "ユーザー", "商談進行中"]);
  r = await call(UN, { body: { run: "t1", dry: false } }); assert.deepEqual([r.done, r.write], [0, 0]);
  // 同じ会社を同じ回で2回直したとき：新しい方から順に戻る
  const idf = (v, e) => ({ so: "Account", id: A(6), set: { ID_Mochica_account__c: v }, expect: { ID_Mochica_account__c: e } });
  for (const it of [idf("36", null), idf("543", "36")]) await call(AP, { body: { run: "t2", dry: false, items: [it] } });
  r = await call(UN, { body: { run: "t2", dry: false } }); assert.deepEqual([r.done, r.rest], [1, 1]);
  r = await call(UN, { body: { run: "t2", dry: false } }); assert.equal(r.done, 1); assert.equal(SF.Account.find((x) => x.Id === A(6)).ID_Mochica_account__c, null);
  ok("回ごとに戻せる。あとで人が直したものは戻さない。2回直したものは元の値まで戻る");

  const f = { Name: "直販_リピート用_会社1", AccountId: A(1), RecordTypeId: "01210000000FGlaAAG", StageName: "02：更新意志未確認", CloseDate: "2027-02-01", OwnerId: U, before_opp__c: O(1), before_opp_ammount__c: 100, salestype__c: "直販", ContactId: "003000000000001AAA" };
  assert.match((await call(CR, { body: { run: "t3", dry: false, fields: { ...f, ContactId: "003000000000002AAA" } } })).error, /前の商談の主担当/);
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: { ...f, Amount: 1 } } })).code, 400);
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: { ...f, StageName: "07：更新" } } })).code, 400);
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: { ...f, before_opp__c: O(2) } } })).code, 400);
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: { ...f, AccountId: A(2) } } })).code, 400);
  assert.equal((await call(CR, { body: { run: "t3", fields: f } })).dry, true); assert.equal(made.length, 0);
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: f } })).id, O(900));
  assert.equal((await call(CR, { body: { run: "t3", dry: false, fields: f } })).code, 409); assert.equal(made.length, 1);
  ok("更新商談を作るのは受注した前の商談につなぐときだけ・二重には作らない");

  // 主担当：無い商談には付けてから閉じる／役割にいる人は主担当へ変える／もういる商談はさわらない／関係のない人は付けない
  const C1 = "003000000000001AAA", C2 = "003000000000002AAA", C9 = "003000000000009AAA";
  SF.Contact = [{ Id: C1, AccountId: A(1) }, { Id: C2, AccountId: A(2) }, { Id: C9, AccountId: A(9) }];
  SF.OpportunityContactRole = [{ Id: "00K000000000001AAA", OpportunityId: O(12), ContactId: C1, IsPrimary: false }];
  for (const n of [11, 12, 13, 14, 15]) SF.Opportunity.push({ Id: O(n), Name: `更新${n}`, AccountId: A(1), ContactId: n === 13 ? C1 : null, IsWon: false, StageName: "02：更新意志未確認", RecordType: { Name: "リピート用" } });
  SF.Opportunity.push({ Id: O(20), Name: "昔の商談", AccountId: A(1), ContactId: C2, IsWon: true, StageName: "07：更新", RecordType: { Name: "リピート用" } });
  const cl = (n, contact) => ({ so: "Opportunity", id: O(n), contact, set: { StageName: "99：解約" }, expect: { StageName: "02：更新意志未確認" } });
  assert.equal((await call(AP, { body: { run: "t4", dry: false, items: [{ ...acct(1), contact: C1 }] } })).code, 400);
  made.length = 0; r = await call(AP, { body: { run: "t4", items: [cl(11, C1), cl(12, C1), cl(13, C1), cl(14, C9), cl(15, C2)] } });
  assert.deepEqual([r.write, r.roles, r.skipped, made.length], [4, 3, 1, 0]); assert.match(r.rows[3].skip, /ほかの商談の主担当でもありません/);
  r = await call(AP, { body: { run: "t4", dry: false, items: [cl(11, C1), cl(12, C1), cl(13, C1), cl(14, C9), cl(15, C2)] } });
  assert.deepEqual([r.done, r.failed, r.skipped], [4, 0, 1]);
  assert.deepEqual(made.map((m) => [m.OpportunityId, m.ContactId, m.IsPrimary]), [[O(11), C1, true], [O(15), C2, true]]);
  assert.equal(SF.OpportunityContactRole[0].IsPrimary, true);
  assert.equal(SF.Opportunity.find((x) => x.Id === O(14)).StageName, "02：更新意志未確認");
  r = await call(UN, { body: { run: "t4", dry: false } }); assert.equal(r.done, 4); assert.equal(SF.Opportunity.find((x) => x.Id === O(11)).StageName, "02：更新意志未確認");
  ok("主担当を付けてから閉じる・関係のない人は付けない・戻すのは商談の値だけ");

  // 主担当はいるのに SF の確認の印が無い商談：主担当を保存し直して印を付けてもらってから閉じる
  for (const n of [31, 32]) { SF.Opportunity.push({ Id: O(n), Name: `古い更新${n}`, AccountId: A(1), ContactId: C1, IsWon: false, StageName: "02：更新意志未確認", RecordType: { Name: "リピート用" }, opp_primarycheck__c: false });
    SF.OpportunityContactRole.push({ Id: "00K0000000000" + n + "AAA", OpportunityId: O(n), ContactId: C1, IsPrimary: true }); }
  hook = (so, f, Id) => { if (so !== "OpportunityContactRole" || !f.IsPrimary) return; const r = SF[so].find((x) => x.Id === Id); const o = SF.Opportunity.find((x) => x.Id === r.OpportunityId); if (o.Id === O(31) || r.off) o.opp_primarycheck__c = true; };
  r = await call(AP, { body: { run: "t5", dry: false, items: [cl(31), cl(32)].map(({ contact, ...x }) => x) } });
  assert.deepEqual([r.done, r.failed], [2, 0]); assert.ok(SF.Opportunity.filter((x) => [O(31), O(32)].includes(x.Id)).every((o) => o.opp_primarycheck__c));
  assert.ok(SF.OpportunityContactRole.every((x) => x.IsPrimary)); hook = null;
  ok("主担当がいる古い商談は、保存し直して SF の印を付けてから閉じる（外したままにしない）");

  // 解約で閉じたとき：フラグがあれば SF はリードを作らない。無ければ作る（偽の SF も同じ動きにする）
  const L = (n) => "00Q" + String(n).padStart(12, "0") + "AAA"; SF.Lead = [];
  hook = (so, f, Id) => { if (so !== "Opportunity" || f.StageName !== "99：解約") return; const o = SF.Opportunity.find((x) => x.Id === Id); if (f.Process_flow_stopfrag__c !== true || Id === O(42)) SF.Lead.push({ Id: L(SF.Lead.length + 1), Name: "担当", Status: "NEW", LeadSource: "過去ユーザー", IsConverted: false, LostOppID__c: Id }); o.Process_flow_stopfrag__c = Id === O(42); };
  for (const n of [41, 42]) SF.Opportunity.push({ Id: O(n), Name: `更新${n}`, AccountId: A(1), ContactId: C1, IsWon: false, StageName: "02：更新意志未確認", RecordType: { Name: "リピート用" } });
  const bare = (n) => { const { contact, ...x } = cl(n); return x; };
  r = await call(AP, { body: { run: "t6", dry: false, items: [bare(41)] } }); assert.deepEqual([r.done, r.newLeads, r.flagLeft], [1, 0, 0]);
  r = await call(AP, { body: { run: "t6", dry: false, items: [bare(42)] } }); assert.deepEqual([r.done, r.newLeads], [1, 1]);
  assert.ok(!JSON.stringify((await call(RU, { query: { run: "t6" } })).rows).includes("Process_flow"));
  ok("解約で閉じるときは起動不要フラグを立て、できてしまったリードの数を返す");

  SF.Lead.push({ Id: L(7), Name: "前からいる", Status: "NEW", LeadSource: "過去ユーザー", IsConverted: false, LostOppID__c: O(1) }, { Id: L(8), Name: "人が作った", Status: "NEW", LeadSource: "アウトバウンド", IsConverted: false, LostOppID__c: O(42) });
  const ar = (n) => ({ so: "Lead", id: L(n), set: { Status: "アーカイブ" }, expect: { Status: "NEW" } });
  r = await call(AP, { body: { run: "t7", items: [ar(1), ar(7), ar(8)] } }); assert.deepEqual([r.write, r.skipped], [1, 2]); assert.match(r.rows[1].skip, /この入口で閉じた商談から/);
  r = await call(AP, { body: { run: "t7", dry: false, items: [ar(1), ar(7), ar(8)] } }); assert.deepEqual([r.done, SF.Lead.map((x) => x.Status)], [1, ["アーカイブ", "NEW", "NEW"]]);
  r = await call(UN, { body: { run: "t7", dry: false } }); assert.deepEqual([r.done, SF.Lead[0].Status], [1, "NEW"]);
  r = await call(UN, { body: { run: "t6", dry: false } }); assert.equal(r.done, 2); assert.equal(SF.Lead.length, 3); hook = null;
  ok("しまえるのは自動でできたリードだけ・戻せる・商談を戻してもリードは増えない");

  const many = rowsOf(MAX, (n) => acct(n + 5)); let k = 0;
  await perf("200件を書いて控えを残す", async () => { const x = await call(AP, { body: { run: `p${k++}`, dry: false, items: many } }); assert.equal(x.code, 200); }, { block: 150 });
  r = await call(RU); assert.ok(r.runs.some((x) => x.run === "t1" && x.done === 2 && x.failed === 1 && x.undone === 1));
  ok("200件を一度に書ける・回ごとの数が出る");
}
console.log(`\n${pass} 件すべて ok`);
