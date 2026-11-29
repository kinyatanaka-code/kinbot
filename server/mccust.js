// SHOBO の顧客リスト：MOCHICA を使っている会社（SF の取引先の状態が「ユーザー」）の一覧（2026-11-30 福井さん）
//   SF の取引先は事業ごと（Mochica・DOC・BPO など）に分かれているので、レコードタイプ「Mochica」のものだけを出す。
//   ほかの事業で「ユーザー」の取引先は、数だけ返す（Mochica が0社のとき、絞り方がずれていないか確かめられるように）。
//   次の更新日は「リピート用」の閉じていない商談の完了予定日、直近の受注は 新規・リピート用（07：更新）・追加商談_MOCHICA から取る。
//   今の有効ユーザー＝上のうち、契約が続いている会社（解約・更新を過ぎた会社を引く）。決め方は build の中
//   読むのは開いたとき（10分は控えを返す）。SF の呼び出しは1回あたり3本だけで、自動では回さない。

const TTL = 10 * 60e3;
const ACCT_SOQL = "SELECT Id, Name, RecordType.Name, Owner.Name, Industry, NumberOfEmployees, BillingState, BillingCity, Website, Phone, account_date__c " +
  "FROM Account WHERE acount_status__c = 'ユーザー'";
const USER_ACCT = "AccountId IN (SELECT Id FROM Account WHERE acount_status__c = 'ユーザー')";
const RENEW_SOQL = `SELECT AccountId, CloseDate, StageName, Amount FROM Opportunity WHERE RecordType.Name = 'リピート用' AND IsClosed = false AND ${USER_ACCT}`;
//   キャンセル（MOCHICA（キャンセル）の確定）も読む：解約はほぼ「99：解約」ではなくキャンセル側に入るため（THE MODEL で確認・2026-11-30）
const WON_SOQL = "SELECT AccountId, CloseDate, StageName, IsWon, IsClosed, Amount, RecordType.Name FROM Opportunity " +
  `WHERE RecordType.Name IN ('新規','リピート用','追加商談_MOCHICA','MOCHICA（キャンセル）') AND (IsWon = true OR RecordType.Name = 'リピート用') AND CloseDate = LAST_N_DAYS:1095 AND ${USER_ACCT}`;

const d10 = (v) => (v ? String(v).slice(0, 10) : "");
const id15 = (v) => String(v || "").slice(0, 15);
const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const shiftDays = (ymd, n) => { const d = new Date(ymd + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const num = (v) => (v == null || v === "" || !Number.isFinite(+v) ? null : +v);

async function build(sfQueryAll, sfInfo, owner) {
  const [accts, renews, wons] = await Promise.all([
    sfQueryAll(owner, ACCT_SOQL, 50000),
    // 更新・受注は読めなくても一覧は出す（その列だけ空にして、画面に断りを出す）
    sfQueryAll(owner, RENEW_SOQL, 50000).catch((e) => { console.warn("[mccust] 更新の商談を読めませんでした:", e.message); return null; }),
    sfQueryAll(owner, WON_SOQL, 100000).catch((e) => { console.warn("[mccust] 受注の商談を読めませんでした:", e.message); return null; }),
  ]);
  const other = {};
  const rows = [];
  for (const a of accts) {
    const rt = (a.RecordType && a.RecordType.Name) || "（レコードタイプなし）";
    if (rt !== "Mochica") { other[rt] = (other[rt] || 0) + 1; continue; }
    rows.push({ id: a.Id, name: a.Name || "", owner: (a.Owner && a.Owner.Name) || "", industry: a.Industry || "", emp: num(a.NumberOfEmployees),
      pref: a.BillingState || "", city: a.BillingCity || "", web: a.Website || "", phone: a.Phone || "", since: d10(a.account_date__c),
      renew: "", renewStage: "", won: "", wonAmt: null, wonType: "", cancel: "", lastRenewClosed: "", lastRenewStage: "", state: "", active: false });
  }
  const by = new Map(rows.map((r) => [id15(r.id), r]));
  // 次の更新日：閉じていない更新の商談のうち、いちばん近い完了予定日（期限を過ぎて閉じていないものも、そのまま出す＝対応もれに気づけるように）
  for (const o of renews || []) {
    const r = by.get(id15(o.AccountId)); const d = d10(o.CloseDate); if (!r || !d) continue;
    if (!r.renew || d < r.renew) { r.renew = d; r.renewStage = o.StageName || ""; }
  }
  // 直近の受注：リピート用は 07：更新 だけを受注として数える（THE MODEL の数え方と同じ）
  for (const o of wons || []) {
    const r = by.get(id15(o.AccountId)); const d = d10(o.CloseDate); if (!r || !d) continue;
    const type = (o.RecordType && o.RecordType.Name) || "";
    if (type === "MOCHICA（キャンセル）") { if (o.IsWon && d > r.cancel) r.cancel = d; continue; }
    // 閉じた更新の商談のうちいちばん新しいもの（99：解約で閉じたかを見るため）
    if (type === "リピート用" && o.IsClosed && d > r.lastRenewClosed) { r.lastRenewClosed = d; r.lastRenewStage = o.StageName || ""; }
    if (type === "リピート用" ? !/^07/.test(o.StageName || "") : !o.IsWon) continue;
    if (!r.won || d > r.won) { r.won = d; r.wonAmt = num(o.Amount); r.wonType = type === "リピート用" ? "更新" : type === "新規" ? "新規" : "追加"; }
  }
  // 今の有効ユーザーかどうか（2026-11-30 福井さん「過去利用ユーザー − 更新を過ぎた企業（解約企業）＝今のユーザー企業」）
  //   取引先の状態「ユーザー」は解約しても残るので、商談から決める。上から順に当てはめる
  const t = todayJst(), yearAgo = shiftDays(t, -365);
  for (const r of rows) {
    if (r.cancel && (!r.won || r.cancel >= r.won)) r.state = "cancel";                 // 最後の受注より後にキャンセルが確定＝解約
    else if (r.renew && r.renew >= t) r.state = "active";                               // これからの更新の商談がある＝契約中
    else if (r.renew) r.state = "overdue";                                              // 更新日を過ぎても閉じていない＝更新されていない
    else if (/^99/.test(r.lastRenewStage)) r.state = "churn";                           // 最後の更新が 99：解約
    else if (r.won && r.won >= yearAgo) r.state = "active";                             // 1年以内に受注（更新の商談がまだ無い新しい会社）
    else r.state = "none";                                                              // 1年以上、受注も更新の予定も無い
    r.active = r.state === "active";
  }
  rows.sort((x, y) => x.name.localeCompare(y.name, "ja"));
  let sfBase = ""; try { sfBase = String((await sfInfo(owner))?.instanceUrl || "").replace(/\/+$/, ""); } catch {}
  const notes = [];
  if (!renews) notes.push("更新の商談を SF から読めなかったので、次の更新日は空です。");
  if (!wons) notes.push("受注の商談を SF から読めなかったので、直近の受注は空です。");
  if (!renews || !wons) notes.push("商談を読めなかったので、有効ユーザーの判定は正しくありません。「SF から読み直す」を押してください。");
  return { rows, other, sfBase, notes, at: new Date().toISOString() };
}

export function registerMcCust(app, { sfQueryAll, sfOperator, sfActor, sfInfo, mochicaSet, isAdmin }) {
  // 見られるのはダッシュボードと同じ人（MOCHICA のメンバーと管理者）。インターンはサーバーの入口で止まる
  const allowed = async (req) => !!req.user && (isAdmin(req) || (await mochicaSet().catch(() => new Set())).has(String(req.user).toLowerCase()));
  const cache = { at: 0, data: null, building: null };
  app.get("/api/mochica/customers", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "顧客リストは MOCHICA のメンバーだけが見られます" });
      // 「読み直す」でも30秒以内は同じ結果を返す（何度も押して SF を叩きすぎないように）
      const age = Date.now() - cache.at;
      const fresh = cache.data && age < (req.query.refresh === "1" ? 30e3 : TTL);
      if (!fresh) {
        if (!cache.building) {
          cache.building = (async () => {
            const owner = (await sfOperator().catch(() => "")) || (await sfActor(req));
            const d = await build(sfQueryAll, sfInfo, owner);
            Object.assign(cache, { at: Date.now(), data: d });
            return d;
          })().finally(() => { cache.building = null; });
        }
        await cache.building;
      }
      res.json(cache.data);
    } catch (e) { res.status(500).json({ error: "SF から顧客を読めませんでした：" + String(e.message || e).slice(0, 200) }); }
  });
}

export { build as _build };   // 確かめ（dev）用
