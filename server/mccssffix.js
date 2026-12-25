// CS管理の「SF の直し」（2026-12-24 福井さん「SF の CS のデータをすべて対処してきれいにして」）
//   解約したのに「ユーザー」のままの取引先・期限が切れたまま開いている更新商談などを、まとめて直すための入口。
//   なぜ専用の入口を作るか：
//     ・SHOBO のほかの「SF を更新」は、商談の所有者を押した人に変えたり、代わりの人の名前で書いたりする。
//       何百件も直すと「だれが直したか」が分からなくなるので、必ず本人の SF の名前で書く（代わりの人では書かない）。
//     ・調べたときと書くときのあいだに、だれかが SF を直しているかもしれない。書く直前に今の値を読み、違っていたら触らない。
//     ・まちがえたときに戻せるよう、1件ずつ「前の値・書いた値」を残し、回（run）ごとにまとめて戻せるようにする。
//   書けるのは下の FIELDS だけ。受注した商談には書かない（SF の自動処理が動いて、次の更新商談が二重にできるため）。
//   画面は無い。管理者だけが呼べる。自動では回さない。
import { sfUpdateMany as sfUpdateManyReal, sfCreateRecord as sfCreateReal } from "./salesforce.js";

export const MAX = 200;   // 1回に受ける件数（SF のまとめ書きの上限と同じ）
const RENEW = "リピート用";  // 直してよい商談の種類（更新の商談の、SF のレコードタイプの名前）
const CLOSED = "99：解約";
const PAST = "過去ユーザー";
// SF の「プロセス/フロー起動不要フラグ」。更新商談を解約で閉じると、SF の自動処理が担当者から新しいリード（リードソース「過去ユーザー」）を作る。
//   古い商談をまとめて閉じると、いまのお客様の会社にまで営業用のリードができてしまう（2026-12-24 に414件できた）ので、閉じる・戻すときは必ず立てる
const STOP = "Process_flow_stopfrag__c";

const text = (n) => (v) => (typeof v === "string" && v.trim() && v.length <= n ? null : `${n}文字までの文字で入れてください`);
const oneOf = (...l) => (v) => (l.includes(v) ? null : `「${l.join("」「")}」のどれかで入れてください`);
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v)) ? null : "日付（2026-12-24 の形）で入れてください");
// 直せる項目：[画面での呼び名, 値の確かめ, 空にしてよいか]
export const FIELDS = {
  Account: {
    acount_status__c: ["取引先の状態", oneOf("ユーザー", "過去ユーザー")],
    ID_Mochica_account__c: ["企業ID(ログインID)", (v) => (/^\d{1,8}$/.test(String(v)) ? null : "数字で入れてください"), true],
    chance_to_close__c: ["最新リピート確度", oneOf("◯", "△", "×")],
  },
  Opportunity: {
    StageName: ["段階", oneOf(CLOSED)],
    CloseDate: ["完了予定日", day],
    OwnerId: ["所有者", (v) => (/^005[A-Za-z0-9]{12,15}$/.test(String(v)) ? null : "SF のユーザーの ID で入れてください")],
    Loss_Reason__c: ["失注理由", text(255)],
    Loss_Reason1__c: ["失注理由（大）", text(255)],
    Loss_Reason2__c: ["失注理由（小）", text(255)],
    order_reason_detail__c: ["受失注理由の詳細", text(255)],
    Replace__c: ["リプレイス", oneOf("あり", "なし")],
    Replace_detail__c: ["リプレイス先", text(255)],
    order_date__c: ["受失注日", day],
    LostOpp_nextactiondate__c: ["失注後の次回アクション日", day],
  },
  // リードは、ここで閉じた商談から SF が自動で作ったものをしまう（アーカイブにする）ときだけ。ほかのリードには書かない（onlyMyLeads）
  Lead: { Status: ["リードの状況", oneOf("アーカイブ")] },
};
// 新しく作れるのは「更新」の商談だけ。前の商談につないだものに限る（つなぎの無い更新商談を増やさない）
const MAKE = { Name: text(120), AccountId: null, RecordTypeId: null, StageName: null, CloseDate: day, OwnerId: null, before_opp__c: null, before_opp_ammount__c: null, salestype__c: text(40), ContactId: null };

const isId = (v) => /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(String(v || ""));
const id15 = (v) => String(v || "").slice(0, 15);
// 空（null・""）と、数と文字の違い（36 と "36"）は同じとみなす。日付は日だけで比べる
export const same = (a, b) => String(a ?? "").trim() === String(b ?? "").trim();

// 送られてきた1件を確かめる。だめなら理由の文を返す
export function badItem(it) {
  const F = FIELDS[it && it.so];
  if (!F) return "直せるのは取引先・商談・自動でできたリードだけです";
  if (!isId(it.id)) return "SF の ID が正しくありません";
  if (it.contact !== undefined && (it.so !== "Opportunity" || !/^003[A-Za-z0-9]{12,15}$/.test(String(it.contact)))) return "主担当は、商談に SF の取引先責任者の ID で入れてください";
  const keys = Object.keys(it.set || {});
  if (!keys.length) return "直す項目がありません";
  for (const k of keys) {
    if (!Object.hasOwn(F, k)) return `${k} はここからは直せません`;
    const v = it.set[k];
    if (v === null || v === "") { if (!F[k][2]) return `${F[k][0]}は空にできません`; }
    else { const e = F[k][1](v); if (e) return `${F[k][0]}は${e}`; }
    // 「前はこうだったはず」を必ず付けてもらう。付け忘れると、だれかの直しを上書きしても気づけない
    if (!it.expect || !Object.hasOwn(it.expect, k)) return `${F[k][0]}の今の値（expect）がありません`;
  }
  return null;
}

// 今の SF の値と突き合わせて、書くもの・飛ばすものに分ける
export function planItems(items, cur) {
  const now = new Map((cur || []).map((r) => [id15(r.Id), r]));
  const seen = new Set();
  return items.map((it) => {
    const F = FIELDS[it.so]; const r = now.get(id15(it.id)); const base = { so: it.so, id: it.id, name: r ? r.Name || "" : "" };
    if (seen.has(id15(it.id))) return { ...base, skip: "同じものが2回入っています" };
    seen.add(id15(it.id));
    if (!r) return { ...base, skip: "SF に見つかりません" };
    if (it.so === "Opportunity") {
      if (r.IsWon) return { ...base, skip: "受注した商談なので触りません" };
      if (!r.RecordType || r.RecordType.Name !== RENEW) return { ...base, skip: "更新の商談ではありません" };
    }
    if (it.so === "Lead" && (r.IsConverted || r.LeadSource !== PAST)) return { ...base, skip: "解約で自動でできたリードではありません" };
    const off = Object.keys(it.set).filter((k) => !same(r[k], it.expect[k]) && !same(r[k], it.set[k]));
    if (off.length) return { ...base, skip: "調べたときと値が変わっています：" + off.map((k) => `${F[k][0]}＝${r[k] ?? "空"}`).join("、") };
    const ch = Object.keys(it.set).filter((k) => !same(r[k], it.set[k]));
    if (!ch.length) return { ...base, skip: "もう直っています" };
    return { ...base, ...(it.contact && !r.ContactId ? { contact: it.contact, acct: r.AccountId } : {}), before: Object.fromEntries(ch.map((k) => [k, r[k] ?? null])), after: Object.fromEntries(ch.map((k) => [k, it.set[k] === "" ? null : it.set[k]])) };
  });
}

let ready = null;
const ensure = (P) => (ready ||= (async () => {
  await P().query(`CREATE TABLE IF NOT EXISTS mc_cs_sffix_log (
    id bigserial PRIMARY KEY, run text NOT NULL, so text NOT NULL, rec_id text NOT NULL, name text NOT NULL DEFAULT '',
    before_v jsonb, after_v jsonb NOT NULL, ok boolean, err text NOT NULL DEFAULT '', by_user text NOT NULL DEFAULT '',
    at timestamptz NOT NULL DEFAULT now(), undone_at timestamptz, undone_by text NOT NULL DEFAULT '')`);
  await P().query(`CREATE INDEX IF NOT EXISTS mc_cs_sffix_log_run ON mc_cs_sffix_log (run)`);
})().catch((e) => { ready = null; throw e; }));

export function registerMcCsSfFix(app, deps) {
  const { P, guard, who, isAdmin, sfQueryAll, sfActor = async (req) => req.user } = deps;
  const updateMany = deps.sfUpdateMany || sfUpdateManyReal;
  const create = deps.sfCreate || sfCreateReal;
  let busy = "";   // 2つの直しが重なると「今の値」の確かめが崩れるので、1つずつ
  const admin = (fn) => guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "SF をまとめて直せるのは管理者だけです。" });
    return fn(req, res);
  });
  // 本人の SF の名前で書く。つながっていなければ、代わりの人では書かずに断る
  const own = async (req) => {
    const a = await sfActor(req);
    if (!a || String(a).toLowerCase() !== String(req.user).toLowerCase()) throw Object.assign(new Error("ご自分の Salesforce がつながっていません。SF 連携をしてから、もう一度実行してください（ほかの人の名前では書きません）。"), { status: 400 });
    return a;
  };
  const alone = (fn) => admin(async (req, res) => {
    if (busy) return res.status(409).json({ error: `ほかの直し（${busy}）が動いています。終わってから、もう一度実行してください。` });
    busy = String((req.body || {}).run || "直し").slice(0, 60);
    try { return await fn(req, res); }
    catch (e) { console.warn("[mccs-sffix]", String(e.message || e).slice(0, 200)); return res.status(e.status || 502).json({ error: String(e.message || e).slice(0, 400) }); }
    finally { busy = ""; }
  });
  const readNow = async (owner, so, ids) => {
    const f = ["Id", "Name", ...Object.keys(FIELDS[so]), ...(so === "Opportunity" ? ["IsWon", "RecordType.Name", "AccountId", "ContactId"] : []), ...(so === "Lead" ? ["IsConverted", "LeadSource", "LostOppID__c"] : [])];
    return sfQueryAll(owner, `SELECT ${f.join(", ")} FROM ${so} WHERE Id IN (${ids.map((i) => `'${i}'`).join(",")})`, 1000);
  };
  // リードは、この入口で解約にした商談からできたものだけに絞る（人が作ったリード・前からある過去ユーザーのリードをしまわない）
  async function onlyMyLeads(cur, plan) {
    const opp = new Map(cur.map((r) => [id15(r.Id), id15(r.LostOppID__c)]));
    const mine = new Set((await P().query(`SELECT DISTINCT left(rec_id, 15) AS k FROM mc_cs_sffix_log WHERE so = 'Opportunity' AND ok AND after_v->>'StageName' = $1 AND left(rec_id, 15) = ANY($2::text[])`, [CLOSED, [...opp.values()].filter(Boolean)])).rows.map((x) => x.k));
    for (const p of plan) if (p.after && !mine.has(opp.get(id15(p.id)))) { p.skip = "この入口で閉じた商談からできたリードではありません"; delete p.after; delete p.before; }
  }
  // 閉じたあとの確かめ：自動でできたリードの数と、起動不要フラグが立ったままの商談の数。0 でなければ、続きを止めて調べる
  async function afterClose(owner, plan) {
    const t = plan.filter((p) => p.ok && p.after && p.after.StageName === CLOSED); if (!t.length) return {};
    const [l, f] = await Promise.all([sfQueryAll(owner, `SELECT Id FROM Lead WHERE LostOppID__c IN (${inIds(t.map((p) => p.id))}) AND CreatedDate = TODAY`, 2000), sfQueryAll(owner, `SELECT Id FROM Opportunity WHERE ${STOP} = true AND Id IN (${inIds(t.map((p) => p.id))})`, 1000)]);
    return { newLeads: l.length, flagLeft: f.length };
  }
  // 商談の「主担当（取引先責任者の役割）」を付ける。SF の決まりで、主担当の無い商談は解約にできないため（2026-12-24）。
  //   付けてよいのは、同じ取引先の責任者か、その取引先のほかの商談で実際に主担当だった人だけ（関係のない人を付けない）。
  //   もう役割に入っている人なら、新しく作らずに主担当へ変える。もう主担当がいる商談は planItems で外してある
  const inIds = (l) => [...new Set(l)].map((i) => `'${i}'`).join(",");
  async function readRoles(owner, plan) {
    const t = plan.filter((p) => p.after && p.contact); if (!t.length) return;
    const [has, ppl, used] = await Promise.all([
      sfQueryAll(owner, `SELECT Id, OpportunityId, ContactId, IsPrimary FROM OpportunityContactRole WHERE OpportunityId IN (${inIds(t.map((p) => p.id))})`, 5000),
      sfQueryAll(owner, `SELECT Id, AccountId FROM Contact WHERE Id IN (${inIds(t.map((p) => p.contact))})`, 1000),
      sfQueryAll(owner, `SELECT AccountId, ContactId FROM Opportunity WHERE ContactId IN (${inIds(t.map((p) => p.contact))})`, 10000)]);
    const good = new Set([...ppl.map((c) => id15(c.AccountId) + id15(c.Id)), ...used.map((o) => id15(o.AccountId) + id15(o.ContactId))]);
    for (const p of t) {
      const mine = has.filter((r) => id15(r.OpportunityId) === id15(p.id));
      if (mine.some((r) => r.IsPrimary)) { p.role = "ある"; continue; }
      if (!good.has(id15(p.acct) + id15(p.contact))) { p.skip = "主担当にする人が、この取引先の責任者でも、ほかの商談の主担当でもありません"; delete p.after; delete p.before; continue; }
      const r = mine.find((x) => id15(x.ContactId) === id15(p.contact)); p.role = r ? "主担当に変える" : "付ける"; if (r) p.roleId = r.Id;
    }
  }
  // 主担当がいるのに、SF の「主担当を確認した」印（opp_primarycheck__c）が付いていない古い商談がある（印を付ける自動処理が後からできたため）。
  //   印を直に書かず、いまの主担当を保存し直して、SF の自動処理に付けてもらう
  async function markRoles(owner, plan) {
    const t = plan.filter((p) => p.after && p.after.StageName === CLOSED && !p.role); if (!t.length) return;
    const look = async (l) => new Set((await sfQueryAll(owner, `SELECT Id FROM Opportunity WHERE opp_primarycheck__c = false AND Id IN (${inIds(l.map((p) => p.id))})`, 1000)).map((o) => id15(o.Id)));
    let no = await look(t); if (!no.size) return;
    const rows = (await sfQueryAll(owner, `SELECT Id, OpportunityId, IsPrimary FROM OpportunityContactRole WHERE IsPrimary = true AND OpportunityId IN (${inIds(t.map((p) => p.id))})`, 1000)).filter((r) => no.has(id15(r.OpportunityId)));
    if (!rows.length) return;
    await updateMany(owner, "OpportunityContactRole", rows.map((r) => ({ Id: r.Id, IsPrimary: true })));
    no = await look(t); const left = rows.filter((r) => no.has(id15(r.OpportunityId))); if (!left.length) return;
    // 保存し直すだけでは動かなければ、いったん外してすぐ付け直す。付け直しに失敗した分は、その商談を失敗として出す
    await updateMany(owner, "OpportunityContactRole", left.map((r) => ({ Id: r.Id, IsPrimary: false })));
    const back = await updateMany(owner, "OpportunityContactRole", left.map((r) => ({ Id: r.Id, IsPrimary: true })));
    for (const b of back) if (!b.ok) { const r = left.find((x) => id15(x.Id) === id15(b.id)); const p = r && t.find((x) => id15(x.id) === id15(r.OpportunityId)); if (p) p.roleErr = `主担当（${r.Id}）を外したあと戻せませんでした。SF で付け直してください：${b.error}`; }
  }
  async function writeRoles(owner, run, by, plan) {
    const t = plan.filter((p) => p.after && p.role && p.role !== "ある"); let i = 0;
    const one = async (p) => {
      try {
        if (p.roleId) { const [o] = await updateMany(owner, "OpportunityContactRole", [{ Id: p.roleId, IsPrimary: true }]); if (!o || !o.ok) throw new Error((o && o.error) || "SF に断られました"); }
        else p.roleId = (await create(owner, "OpportunityContactRole", { OpportunityId: p.id, ContactId: p.contact, IsPrimary: true })).id;
      } catch (e) { p.roleErr = String(e.message || e).slice(0, 200); }
    };
    // 1件ずつしか作れないので、5件ずつ並べて送る（SF に一度に詰めかけない）
    await Promise.all(Array.from({ length: 5 }, async () => { while (i < t.length) await one(t[i++]); }));
    if (t.length) await P().query(`INSERT INTO mc_cs_sffix_log (run, so, rec_id, name, after_v, ok, err, by_user)
      SELECT $1, 'OpportunityContactRole', x.rec_id, x.name, x.after_v, x.ok, x.err, $2 FROM jsonb_to_recordset($3::jsonb) AS x(rec_id text, name text, after_v jsonb, ok boolean, err text)`,
      [run, by, JSON.stringify(t.map((p) => ({ rec_id: p.roleId || "", name: p.name.slice(0, 200), after_v: { OpportunityId: p.id, ContactId: p.contact, IsPrimary: true }, ok: !p.roleErr, err: p.roleErr || "" })))]);
  }
  // 書く。先に控えを残してから SF に書く（途中で落ちても、何を書こうとしたかが残る）
  async function write(owner, run, by, so, plan) {
    for (const p of plan) if (p.roleErr) { p.ok = false; p.err = "主担当を付けられませんでした：" + p.roleErr; }
    const todo = plan.filter((p) => p.after && !p.roleErr); if (!todo.length) return;
    const ins = await P().query(`INSERT INTO mc_cs_sffix_log (run, so, rec_id, name, before_v, after_v, by_user)
      SELECT $1, $2, x.rec_id, x.name, x.before_v, x.after_v, $3 FROM jsonb_to_recordset($4::jsonb) AS x(rec_id text, name text, before_v jsonb, after_v jsonb) RETURNING id, rec_id`,
      [run, so, by, JSON.stringify(todo.map((p) => ({ rec_id: p.id, name: p.name.slice(0, 200), before_v: p.before, after_v: p.after })))]);
    const logId = new Map(ins.rows.map((r) => [r.rec_id, r.id]));
    let out;
    try { out = await updateMany(owner, so, todo.map((p) => ({ Id: p.id, ...p.after, ...([p.before, p.after].some((v) => v && v.StageName === CLOSED) ? { [STOP]: true } : {}) }))); }
    catch (e) { out = todo.map((p) => ({ id: p.id, ok: false, error: String(e.message || e).slice(0, 200) })); }
    const by15 = new Map(out.map((o) => [id15(o.id), o]));
    for (const p of todo) { const o = by15.get(id15(p.id)) || { ok: false, error: "SF から返事がありません" }; p.ok = !!o.ok; if (!o.ok) p.err = o.error || "SF に断られました"; }
    await P().query(`UPDATE mc_cs_sffix_log l SET ok = x.ok, err = x.err FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, ok boolean, err text) WHERE l.id = x.id`,
      [JSON.stringify(todo.map((p) => ({ id: logId.get(p.id), ok: p.ok, err: p.err || "" })))]);
  }
  const sum = (plan) => ({ write: plan.filter((p) => p.after).length, done: plan.filter((p) => p.ok === true).length, failed: plan.filter((p) => p.ok === false).length, skipped: plan.filter((p) => p.skip).length, roles: plan.filter((p) => p.after && p.role && p.role !== "ある").length });

  // 直す。dry を false と書いたときだけ SF に書く（書き忘れたときは下見になる）
  app.post("/api/mochica/cs/sffix/apply", alone(async (req, res) => {
    const b = req.body || {}; const run = String(b.run || "").trim().slice(0, 60); const items = Array.isArray(b.items) ? b.items : [];
    if (!run) return res.status(400).json({ error: "回の名前（run）を付けてください。戻すときに使います。" });
    if (!items.length || items.length > MAX) return res.status(400).json({ error: `1回に送れるのは1〜${MAX}件です。` });
    const so = items[0].so;
    for (const it of items) { const e = it.so !== so ? "取引先と商談は分けて送ってください" : badItem(it); if (e) return res.status(400).json({ error: `${it.id || "?"}：${e}` }); }
    const owner = await own(req);
    const cur = await readNow(owner, so, items.map((i) => i.id)), plan = planItems(items, cur); let more = {};
    if (so === "Lead") { await ensure(P); await onlyMyLeads(cur, plan); }
    await readRoles(owner, plan);
    if (b.dry === false) { await ensure(P); const by = await who(req); await writeRoles(owner, run, by, plan); await markRoles(owner, plan); await write(owner, run, by, so, plan);
      more = await afterClose(owner, plan).catch((e) => ({ checkErr: String(e.message || e).slice(0, 200) })); }
    res.json({ ok: true, dry: b.dry !== false, run, ...sum(plan), ...more, rows: plan });
  }));

  // 戻す。書いたあとにだれかが直したもの（今の値が書いた値と違うもの）は、その人の直しを消さないために触らない
  app.post("/api/mochica/cs/sffix/undo", alone(async (req, res) => {
    const b = req.body || {}; const run = String(b.run || "").trim(); const only = new Set((Array.isArray(b.ids) ? b.ids : []).map(id15));
    if (!run) return res.status(400).json({ error: "どの回を戻すか（run）を入れてください。" });
    await ensure(P);
    const logs = (await P().query(`SELECT id, so, rec_id, name, before_v, after_v FROM mc_cs_sffix_log WHERE run = $1 AND ok AND undone_at IS NULL AND before_v IS NOT NULL ORDER BY id DESC LIMIT 5000`, [run])).rows
      .filter((l) => !only.size || only.has(id15(l.rec_id)));
    // 同じものを2回直していたら、新しい方から1つずつ戻す（SF は同じものを1回に2つ受け付けない）
    const once = new Set();
    const batch = logs.filter((l) => l.so === (logs[0] || {}).so && !once.has(id15(l.rec_id)) && once.add(id15(l.rec_id))).slice(0, MAX);
    if (!batch.length) return res.json({ ok: true, dry: b.dry !== false, run, write: 0, done: 0, failed: 0, skipped: 0, rest: 0, rows: [] });
    const owner = await own(req); const so = batch[0].so;
    const now = new Map((await readNow(owner, so, [...new Set(batch.map((l) => l.rec_id))])).map((r) => [id15(r.Id), r]));
    const plan = batch.map((l) => {
      const r = now.get(id15(l.rec_id)); const base = { logId: l.id, so, id: l.rec_id, name: l.name };
      if (!r) return { ...base, skip: "SF に見つかりません" };
      const off = Object.keys(l.after_v).filter((k) => !same(r[k], l.after_v[k]));
      if (off.length) return { ...base, skip: "書いたあとに変わっています：" + off.map((k) => `${FIELDS[so][k][0]}＝${r[k] ?? "空"}`).join("、") };
      return { ...base, before: l.after_v, after: l.before_v };
    });
    if (b.dry === false) {
      const by = await who(req);
      await write(owner, `${run}（戻し）`.slice(0, 70), by, so, plan);
      const ids = plan.filter((p) => p.ok).map((p) => p.logId);
      if (ids.length) await P().query(`UPDATE mc_cs_sffix_log SET undone_at = now(), undone_by = $2 WHERE id = ANY($1::bigint[])`, [ids, by]);
    }
    res.json({ ok: true, dry: b.dry !== false, run, ...sum(plan), rest: logs.length - batch.length, rows: plan });
  }));

  // 抜けている更新商談を1件作る。SF の自動処理と同じ形（前の商談につなぐ）だけを受け付ける
  app.post("/api/mochica/cs/sffix/create", alone(async (req, res) => {
    const b = req.body || {}; const run = String(b.run || "").trim().slice(0, 60); const f = b.fields || {};
    const bad = !run ? "回の名前（run）を付けてください" : Object.keys(f).find((k) => !Object.hasOwn(MAKE, k)) ? "使えない項目が入っています"
      : MAKE.Name(f.Name) || MAKE.CloseDate(f.CloseDate) || (["AccountId", "RecordTypeId", "OwnerId", "before_opp__c", "ContactId"].some((k) => !isId(f[k])) ? "取引先・種類・所有者・前の商談・主担当の ID を入れてください" : null)
      || MAKE.salestype__c(f.salestype__c) || (/^0[12]：/.test(String(f.StageName || "")) ? null : "段階は更新の最初の段で入れてください");
    if (bad) return res.status(400).json({ error: `${bad}。` });
    const owner = await own(req);
    const prev = (await sfQueryAll(owner, `SELECT Id, AccountId, ContactId, IsWon FROM Opportunity WHERE Id = '${f.before_opp__c}'`, 1))[0];
    if (!prev || !prev.IsWon || id15(prev.AccountId) !== id15(f.AccountId)) return res.status(400).json({ error: "前の商談が、この取引先の受注した商談ではありません。" });
    if (id15(prev.ContactId) !== id15(f.ContactId)) return res.status(400).json({ error: "主担当は、前の商談の主担当と同じ人を入れてください。" });
    const dup = await sfQueryAll(owner, `SELECT Id, Name FROM Opportunity WHERE before_opp__c = '${f.before_opp__c}'`, 5);
    if (dup.length) return res.status(409).json({ error: `この商談から作った更新がもうあります（${dup[0].Name}）。` });
    if (b.dry !== false) return res.json({ ok: true, dry: true, run, fields: f });
    await ensure(P);
    const by = await who(req);
    const log = (await P().query(`INSERT INTO mc_cs_sffix_log (run, so, rec_id, name, after_v, by_user) VALUES ($1,'Opportunity','',$2,$3,$4) RETURNING id`, [run, f.Name, JSON.stringify(f), by])).rows[0];
    try { const r = await create(owner, "Opportunity", f); await P().query(`UPDATE mc_cs_sffix_log SET ok = true, rec_id = $2 WHERE id = $1`, [log.id, r.id]); res.json({ ok: true, run, id: r.id }); }
    catch (e) { await P().query(`UPDATE mc_cs_sffix_log SET ok = false, err = $2 WHERE id = $1`, [log.id, String(e.message || e).slice(0, 300)]); throw e; }
  }));

  // これまでの直し。run を付けると1件ずつ、付けなければ回ごとの数
  app.get("/api/mochica/cs/sffix/runs", admin(async (req, res) => {
    await ensure(P);
    const run = String(req.query.run || "");
    if (run) return res.json({ ok: true, run, rows: (await P().query(`SELECT so, rec_id, name, before_v, after_v, ok, err, by_user, at, undone_at FROM mc_cs_sffix_log WHERE run = $1 ORDER BY id LIMIT 5000`, [run])).rows });
    res.json({ ok: true, runs: (await P().query(`SELECT run, so, min(at) AS at, max(by_user) AS by_user, count(*)::int AS n, count(*) FILTER (WHERE ok)::int AS done, count(*) FILTER (WHERE ok IS NOT TRUE)::int AS failed, count(undone_at)::int AS undone
      FROM mc_cs_sffix_log GROUP BY run, so ORDER BY min(at) DESC LIMIT 200`)).rows });
  }));
}
export const _resetForTest = () => { ready = null; };
