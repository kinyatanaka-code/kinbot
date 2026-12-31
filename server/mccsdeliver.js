// CS管理の「納品管理」（2026-12-15 福井さん「受注した企業はすべて SF をもとに納品管理に表示」「納品管理では納品管理を行う」）
//   出す会社：SF の新規の商談が受注（IsWon）になった会社（福井さんの答え「新規受注だけ」）。直近2年。
//   中身：SF のオンボーディング（Onboading__c。綴りは SF のまま）を、その商談（無ければ同じ取引先のいちばん新しいもの）に当てて出す。
//   直したもの（段階・各ステップの済/日付・納品日・次回アクション）は SF のオンボーディングに書き戻す（福井さんの答え「SF に書き戻す」）。
//     SF に書くのは押した人の SF のつながり（無ければ運用のアカウント）。SHOBO 側には活動記録に1行だけ残す（だれが・何を変えたか）。
//   SF を読むのは画面を開いたとき・読み直したとき（3分は控えを返す）。自動では回さない。
//   オンボーディングが無い受注は「SF にオンボーディングがありません」と出す（SHOBO からは作らない。作る決まりは SF 側のフローにある）
import { sfUpdateRecord, describeObject } from "./salesforce.js";
import { custId15 } from "./mccust.js";

const TTL = 3 * 60e3;
const DAYS = 730;
// 納品のステップ：[鍵, 画面の名前, 済のチェック, 済んだ日]。SF の画面の並びと同じ順
export const STEPS = [
  ["acct", "MOCHICAアカウント発行", "MOCHICA_Account_issuing_finish__c", "MOCHICA_Account_issuing_finishdate__c"],
  ["line", "LINEアカウント発行", "LINE_Account_issuing_finish__c", "LINE_Account_issuing_finishdate__c"],
  ["rich", "リッチメニュー", "richmenu_finish__c", "richmenu_finishdate__c"],
  ["lec", "初回レクチャー", "finish_first_lecture__c", "Firstlecture_activitydate__c"],
  ["flag", "フラグ設定", "finish_frag_set__c", "Flag_setting_finishdate__c"],
  ["use", "初回利用", "finish_first_use__c", "First_use_activitydate__c"],
  ["done", "オンボーディング完了", "finish_onboarding__c", "Onboarding_finishdate__c"],
];
// 画面から直せる項目（これ以外は受け付けない）。型は SF の項目の定義（describe）でも確かめる
export const EDIT = {
  Onboarding_Process__c: ["段階", "picklist"], delivery_date__c: ["納品日", "date"], Scheduled_date_of_first_lecture__c: ["初回レクチャー予定日", "date"],
  nextaction__c: ["次回アクション", "text"], nextactiondate__c: ["次回アクション日", "date"],
  ...Object.fromEntries(STEPS.flatMap(([, l, chk, d]) => [[chk, [l, "boolean"]], [d, [l + "の日", "date"]]])),
};
const READ = ["Id", "Name", "Account__c", "Opptunity__c", "CreatedDate", "LastModifiedDate", "CS_representative__r.Name", "winopp_owner__c", "Plan__c", "MOCHICA_plan__c",
  "Paid_operation_start__c", "Paid_operation_end__c", "Accountsheet_Deadline__c", "Accountsheet_collectiondate__c", "initial_setting__c", "option__c", ...Object.keys(EDIT)];
const OPP_SOQL = `SELECT Id, Name, AccountId, Account.Name, CloseDate, Amount, Owner.Name FROM Opportunity WHERE RecordType.Name = '新規' AND IsWon = true AND CloseDate = LAST_N_DAYS:${DAYS} ORDER BY CloseDate DESC`;
// 読む項目は、SF の項目定義（describe）で読み手に見えるものだけにする。
//   SF は見えない項目が1つでも入ると全体を断る（本番で 2026-12-15 に「No such column」で納品管理が開けなかった）
// 営業からの引き継ぎの項目（CS への引き継ぎ・申し送り事項・顧客へのヒアリング内容・期待すること）。「営業からの引き継ぎ」の画面が同じ1回の読み込みを使う（2027-01-01 福井さん）。
//   項目の定義で「見える」と確かめられたときだけ読む。確かめられないときに足すと、見えない項目1つで納品管理ごと開けなくなるため
export const HAND = ["memo__c", "message_sending__c", "hearing_memo__c", "expectation__c"];
export function onbSoql(have) {
  const ok = (f) => !have || have.has(f.split(".")[0].replace(/__r$/, "__c"));
  return `SELECT ${[...new Set([...READ, ...(have ? HAND.filter((f) => have.has(f)) : [])])].filter(ok).join(", ")} FROM Onboading__c WHERE Account__c IN (SELECT AccountId FROM Opportunity WHERE RecordType.Name = '新規' AND IsWon = true AND CloseDate = LAST_N_DAYS:${DAYS})`;
}

const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const ymd = (v) => { const s = String(v ?? "").trim().slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : ""; };
const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

// オンボーディングの1件を画面の形にする
export function onbOut(o) {
  if (!o) return null;
  const v = {}; for (const k of Object.keys(EDIT)) v[k] = o[k] ?? (EDIT[k][1] === "boolean" ? false : "");
  return { id: o.Id, name: o.Name || "", cs: (o.CS_representative__r && o.CS_representative__r.Name) || "", seller: o.winopp_owner__c || "", plan: o.Plan__c || o.MOCHICA_plan__c || "",
    paidStart: o.Paid_operation_start__c || "", paidEnd: o.Paid_operation_end__c || "", sheetDue: o.Accountsheet_Deadline__c || "", sheetGot: o.Accountsheet_collectiondate__c || "",
    init: o.initial_setting__c || "", option: o.option__c || "", at: o.LastModifiedDate || "", v };
}
// 受注の商談にオンボーディングを当てる。商談で当たるものを先に、無ければ同じ取引先でいちばん新しいもの（同じものを2つの商談に当てない）
export function deliverRows(opps, onbs) {
  const byOpp = new Map(), byAcct = new Map();
  for (const o of onbs || []) {
    if (o.Opptunity__c) byOpp.set(String(o.Opptunity__c).slice(0, 15), o);
    const a = String(o.Account__c || "").slice(0, 15); if (!a) continue;
    (byAcct.get(a) || byAcct.set(a, []).get(a)).push(o);
  }
  for (const l of byAcct.values()) l.sort((x, y) => (String(x.CreatedDate) < String(y.CreatedDate) ? 1 : -1));
  const used = new Set(), out = [];
  const list = (opps || []).slice();
  for (const p of list) { const o = byOpp.get(String(p.Id).slice(0, 15)); if (o) used.add(o.Id); }
  for (const p of list) {
    let o = byOpp.get(String(p.Id).slice(0, 15)) || null;
    if (!o) { o = (byAcct.get(String(p.AccountId || "").slice(0, 15)) || []).find((x) => !used.has(x.Id) && !x.Opptunity__c) || null; if (o) used.add(o.Id); }
    out.push({ oppId: p.Id, opp: p.Name || "", acctId: p.AccountId || "", aid: p.AccountId ? custId15(p.AccountId) : "", name: (p.Account && p.Account.Name) || "",
      close: p.CloseDate || "", amount: p.Amount ?? null, owner: (p.Owner && p.Owner.Name) || "", onb: onbOut(o) });
  }
  return out;
}
// 画面から届いた1項目を、SF に書ける形にする。型が合わない・選択肢にない値は断る
export function deliverPatch(field, value, picks = {}) {
  const e = EDIT[field]; if (!e) return { error: "その項目は直せません。画面を読み直してください。" };
  const [label, type] = e;
  if (type === "boolean") return { f: { [field]: value === true || value === "true" }, label };
  if (type === "date") { const d = value ? ymd(value) : ""; if (value && !d) return { error: `${label}の日付を読めませんでした。カレンダーから選び直してください。` }; return { f: { [field]: d || null }, label }; }
  if (type === "picklist") { const v = line(value, 120); const list = picks[field] || []; if (!v || (list.length && !list.includes(v))) return { error: `${label}は一覧から選んでください。` }; return { f: { [field]: v }, label }; }
  return { f: { [field]: line(value, 250) || null }, label };
}

export function registerMcCsDeliver(app, deps) {
  const { guard, who, hist, sfQueryAll, sfOperator = async () => "", sfActor = async (req) => req.user } = deps;
  const sfUpdate = deps.sfUpdate || sfUpdateRecord;
  const sfDescribe = deps.sfDescribe || describeObject;
  const sfOwner = async (req) => (await sfOperator().catch(() => "")) || (await sfActor(req));
  const cache = { at: 0, rows: null, loading: null, picks: null, pickAt: 0, have: null };

  // 段階の選択肢は SF の項目の定義から取る（1時間は覚えておく）。取れなければ、いま使われている値だけを出す
  async function picks(owner) {
    if (cache.picks && Date.now() - cache.pickAt < 3600e3) return cache.picks;
    try {
      const d = await sfDescribe(owner, "Onboading__c");
      const p = {}; for (const f of d.fields || []) if (EDIT[f.name] && f.type === "picklist") p[f.name] = (f.picklistValues || []).filter((x) => x.active !== false).map((x) => x.value);
      cache.picks = p; cache.pickAt = Date.now();
      // 見える項目の一覧（読む SOQL と、直せる項目を絞るのに使う）。直せない項目（updateable=false）は画面から書かない
      cache.have = new Set((d.fields || []).map((f) => f.name));
      cache.canEdit = new Set((d.fields || []).filter((f) => f.updateable).map((f) => f.name));
    } catch (e) { console.warn("[mccs-deliver] オンボーディングの項目定義を読めませんでした:", String(e.message || e).slice(0, 160)); }
    return cache.picks || {};
  }
  async function load(req, force) {
    if (!force && cache.rows && Date.now() - cache.at < TTL) return cache;
    if (!cache.loading) cache.loading = (async () => {
      if (typeof sfQueryAll !== "function") throw new Error("SF を読む道具がありません");
      const owner = await sfOwner(req);
      if (!owner) throw new Error("SF につながっている人がいません。SF 連携をしてから開き直してください。");
      await picks(owner);
      const [opps, onbs] = await Promise.all([sfQueryAll(owner, OPP_SOQL, 5000), sfQueryAll(owner, onbSoql(cache.have), 10000)]);
      // 引き継ぎの項目は、納品管理の返事には入れない（長い文で重くなる）。オンボーディングの番号で引ける形で別に持つ
      //   handSee＝項目ごとに「読めたか」。読めなかった項目を「空」と取り違えないために持つ（1つだけ見えない、もありうる）
      const see = (f) => !!cache.have && cache.have.has(f);
      const handSee = { memo: see("memo__c"), msg: see("message_sending__c"), hearing: see("hearing_memo__c"), expect: see("expectation__c") };
      const handOk = handSee.memo || handSee.msg || handSee.hearing;
      const hand = new Map((onbs || []).map((o) => [o.Id, { memo: o.memo__c || "", msg: o.message_sending__c || "", hearing: o.hearing_memo__c || "", expect: o.expectation__c || "" }]));
      Object.assign(cache, { rows: deliverRows(opps, onbs), hand, handOk, handSee, at: Date.now() });
      return cache;
    })().finally(() => { cache.loading = null; });
    return cache.loading;
  }

  app.get("/api/mochica/cs/deliver", guard(async (req, res) => {
    let c;
    try { c = await load(req, req.query.refresh === "1"); }
    // SF の断りの理由は文の後ろ（「No such column …」など）にあるので、後ろを残して見せる
    catch (e) { const m = String(e.message || e).replace(/\n|\s+/g, " "); return res.status(502).json({ error: "SF の受注を読めませんでした（" + (m.length > 220 ? "…" + m.slice(-220) : m) + "）。少し待ってから「読み直す」を押してください。" }); }
    res.json({ ok: true, rows: c.rows, picks: c.picks || {}, canEdit: c.canEdit ? [...c.canEdit].filter((k) => EDIT[k]) : null, steps: STEPS.map(([k, l, chk, d]) => ({ k, l, chk, d })), edit: Object.fromEntries(Object.entries(EDIT).map(([k, [l, t]]) => [k, { l, t }])),
      at: new Date(c.at).toISOString(), days: DAYS });
  }));

  // 1つの項目を SF のオンボーディングに書く。済のチェックを入れて日付が空なら、今日の日付も一緒に入れる（SF で日付を入れ忘れないように）
  app.put("/api/mochica/cs/deliver/:id", guard(async (req, res) => {
    const id = String(req.params.id || "");
    if (!/^[A-Za-z0-9]{15,18}$/.test(id)) return res.status(400).json({ error: "どのオンボーディングかが分かりません。画面を読み直してください。" });
    const c = await load(req).catch(() => null);
    const row = c && c.rows && c.rows.find((r) => r.onb && r.onb.id === id);
    if (!row) return res.status(404).json({ error: "そのオンボーディングは納品管理の一覧に見つかりませんでした。「読み直す」を押してから、もう一度入れてください。" });
    const b = req.body || {};
    const pk = await picks(await sfOwner(req));
    const { f, label, error } = deliverPatch(String(b.field || ""), b.value, pk);
    if (error) return res.status(400).json({ error });
    if (cache.canEdit && !cache.canEdit.has(String(b.field))) return res.status(403).json({ error: `${label}は SF で直せない項目になっています。SF の画面で直すか、管理者に伝えてください。` });
    const step = STEPS.find((s) => s[2] === b.field);
    if (step && f[b.field] === true && !row.onb.v[step[3]] && (!cache.canEdit || cache.canEdit.has(step[3]))) f[step[3]] = todayJst();
    const before = { ...row.onb.v };
    const changed = Object.keys(f).filter((k) => String(before[k] ?? "") !== String(f[k] ?? ""));
    if (!changed.length) return res.json({ ok: true, same: true, onb: row.onb });
    const actor = await sfActor(req);
    try { await sfUpdate(actor, "Onboading__c", id, Object.fromEntries(changed.map((k) => [k, f[k]]))); }
    catch (e) { return res.status(502).json({ error: "SF に書けませんでした（" + String(e.message || e).slice(0, 200) + "）。SF の画面で直すか、管理者に伝えてください。" }); }
    for (const k of changed) row.onb.v[k] = f[k] ?? (EDIT[k][1] === "boolean" ? false : "");
    const by = await who(req);
    const show = (k, v) => (EDIT[k][1] === "boolean" ? (v ? "済" : "未") : String(v || "空"));
    if (row.aid) await hist(row.aid, by, "deliver", `納品（SF のオンボーディング）：` + changed.map((k) => `${EDIT[k][0]} ${show(k, before[k])} → ${show(k, f[k])}`).join("、")).catch(() => {});
    res.json({ ok: true, onb: row.onb, label });
  }));
  // 「営業からの引き継ぎ」が、同じ読み込み（3分の控え）を使えるように返す
  return { load };
}
