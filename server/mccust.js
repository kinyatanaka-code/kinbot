// SHOBO の顧客リスト：MOCHICA を使っている会社（SF の取引先の状態が「ユーザー」）の一覧（2026-11-30 福井さん）
//   SF の取引先は事業ごと（Mochica・DOC・BPO など）に分かれているので、レコードタイプ「Mochica」のものだけを出す。
//   ほかの事業で「ユーザー」の取引先は、数だけ返す（Mochica が0社のとき、絞り方がずれていないか確かめられるように）。
//   次の更新日は「リピート用」の閉じていない商談の完了予定日、直近の受注は 新規・リピート用（07：更新）・追加商談_MOCHICA から取る。
//   今の有効ユーザー＝上のうち、これからの更新の商談があるか、12か月以内に受注した会社。決め方は build の中
//   顧客リストの正解は取り込んだ CSV（2026-12-02 福井さん）。SF の決め方は CSV に合うように決めている
//   読むのは開いたとき（10分は控えを返す）。SF の呼び出しは1回あたり3本だけで、自動では回さない。

import { dbPool, normCompanyKey } from "./db.js";
import { prefFromAddress } from "./mcseg.js";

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
import { jstDay as todayJst } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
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
      renew: "", renewStage: "", won: "", wonAmt: null, wonType: "", cancel: "", lastRenewClosed: "", lastRenewStage: "", state: "", why: "", active: false });
  }
  const by = new Map(rows.map((r) => [id15(r.id), r]));
  const t = todayJst(), yearAgo = shiftDays(t, -365);
  // 次の更新日：閉じていない更新の商談のうち、今日以降でいちばん近い完了予定日。
  //   今日以降が無いときだけ、期限を過ぎて閉じていないもの（いちばん古いもの）を出す＝対応もれに気づけるように。
  //   （前は過ぎたものを先に拾っていたので、閉じ忘れの古い商談が1つあるだけで、次の更新があっても「更新日を過ぎた」になっていた）
  for (const o of renews || []) {
    const r = by.get(id15(o.AccountId)); const d = d10(o.CloseDate); if (!r || !d) continue;
    const cur = r.renew, curFut = !!cur && cur >= t, fut = d >= t;
    if (!cur || (fut ? !curFut || d < cur : !curFut && d < cur)) { r.renew = d; r.renewStage = o.StageName || ""; }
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
  // 今の有効ユーザーかどうか（2026-12-02 福井さん「顧客リストは CSV の企業が正。SF からの抽出条件を明確に」）
  //   取引先の状態「ユーザー」は解約しても残るので、商談から決める。
  //   有効＝A か B に当たり、C に当たらない会社。
  //     A. 完了予定日が今日以降の、閉じていない更新の商談がある
  //     B. 12か月以内に受注（新規・更新07・追加）がある
  //     C. 除く：最後の受注より後にキャンセルが確定していて、閉じていない更新の商談も無い
  //   本番の CSV（425社）と突き合わせて決めた（12-01）：前の決め方は CSV の会社を85社取りこぼしていた。
  //     ・期限を過ぎて閉じていない更新の商談は、ほぼ閉じ忘れ（CSV の41社のうち38社は1年内に別の商談で受注）→ 有効かどうかに使わない
  //     ・キャンセルの確定は会社ごとの解約とは限らない（CSV の40社は全社に1年内の受注と更新の商談あり）→ 更新の商談が無いときだけ解約とみなす
  for (const r of rows) {
    const canceled = !!r.cancel && (!r.won || r.cancel >= r.won);
    if (r.renew && r.renew >= t) { r.state = "active"; r.why = "renew"; }                           // A
    else if (r.won && r.won >= yearAgo && !(canceled && !r.renew)) { r.state = "active"; r.why = "won"; }   // B（C は除く）
    else if (canceled) r.state = "cancel";                                                           // 最後の受注より後にキャンセルが確定
    else if (/^99/.test(r.lastRenewStage)) r.state = "churn";                                        // 最後の更新が 99：解約
    else if (r.renew) r.state = "overdue";                                                           // 更新日を過ぎても閉じていない・12か月受注なし
    else r.state = "none";                                                                           // 12か月以上、受注も更新の予定も無い
    r.active = r.state === "active";
  }
  // localeCompare(…, "ja") は1回ごとに並べ方の表を作るので、作っておいた JA を使い回す
  rows.sort((x, y) => JA.compare(x.name, y.name));
  let sfBase = ""; try { sfBase = String((await sfInfo(owner))?.instanceUrl || "").replace(/\/+$/, ""); } catch {}
  const notes = [];
  if (!renews) notes.push("更新の商談を SF から読めなかったので、次の更新日は空です。");
  if (!wons) notes.push("受注の商談を SF から読めなかったので、直近の受注は空です。");
  if (!renews || !wons) notes.push("商談を読めなかったので、有効ユーザーの判定は正しくありません。「SF から読み直す」を押してください。");
  return { rows, other, sfBase, notes, at: new Date().toISOString() };
}

// ── CSV の顧客リスト（2026-11-30 福井さん「顧客リストを CSV で読み取れるように」）
//   手元の顧客の一覧（契約の一覧など）を取り込み、SF の一覧と会社ごとに突き合わせる。
//   取り込むたびに1行足して、いちばん新しいものを使う（前の取り込みは消さない＝間違えて上げても戻せるように）。
//   見出しの名前で列を当てる。会社名の列が見つからない CSV は受け取らない。
const CSV_MAX = 20000;
const CSV_COLS = [
  ["sfid", /取引先\s*id|アカウント\s*id|account\s*id|sf\s*id|salesforce\s*id/i],
  ["name", /会社名|企業名|取引先名|顧客名|法人名|社名|^会社$|^企業$|^取引先$|company|account\s*name/i],
  // 「担当者名」は先方の担当者のことが多いので当てない（自社の担当とはっきり分かる名前だけ）
  ["owner", /営業担当|担当営業|自社担当|社内担当|^担当$|所有者|^owner$/i],
  ["industry", /業種|業界|industry/i],
  ["pref", /都道府県|所在地|住所|address/i],
  ["since", /取引開始|契約開始|利用開始|導入日|開始日|^start/i],
  // 「最終更新日時」「更新者」は SF などの書き出しに付く記録の列なので、次の更新日にしない
  ["renew", /^(?!.*(最終更新|更新者|更新日時)).*(更新|契約終了|終了日|満了)|^end/i],
  ["status", /状態|ステータス|契約状況|status/i],
];
const cell = (v, n = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
// 日付は 2026/1/5・2026-01-05・2026年1月5日・Excel の通し番号（45000 など）を読む。読めなければ空にする
function csvDate(v) {
  const s = cell(v, 40).normalize("NFKC"); if (!s) return "";
  let m = s.match(/^(\d{4})[\/\-.年](\d{1,2})(?:[\/\-.月](\d{1,2}))?/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${(m[3] || "1").padStart(2, "0")}`;
  if (/^\d{5}(\.\d+)?$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 864e5); return d.toISOString().slice(0, 10); }
  return "";
}
const sfKey = (v) => { const s = cell(v, 18); return /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(s) ? s.slice(0, 15) : ""; };

// 見出しから、どの列がどの項目かを決める（同じ項目に当たる列が2つあれば左を使う）
export function csvMap(head) {
  const map = {};
  head.forEach((h, i) => {
    const t = cell(h, 60).normalize("NFKC");
    if (!t) return;
    // 「取引先ID」が会社名に当たらないよう、ID の列を先に見る
    for (const [k, re] of CSV_COLS) { if (re.test(t)) { if (map[k] == null) map[k] = i; break; } }
  });
  return map;
}

// MOCHICA の管理画面から書き出した企業一覧（2026-12-10 福井さん「この CSV に登録されている企業が正しい顧客リスト」）
//   シートで並べかえてから書き出すと、見出しの行（ログインID・アカウント・…・法人名…）が途中に紛れ、1行目からいきなり会社が並ぶ。
//   見出しがあればその名前で、無ければ書き出しの決まった場所で列を当てる。
//   見分け方：見出しに「ログインID」と「法人名」がある、または1列目が数字（ログインID）・2列目が「有効」などの状態
const MC_EXPORT_HEAD = { mcid: "ログインID", status: "アカウント", pay: "アカウント納品", made: "アカウント納品日", coid: "会社ID", name: "法人名",
  account: "LINEアカウント登録企業名", plan: "現在利用プラン", start: "有料開始月", end: "有料終了月", signed: "作成日" };
const MC_EXPORT_POS = { mcid: 0, status: 1, pay: 2, made: 3, coid: 4, name: 5, account: 6, plan: 8, start: 17, end: 18, signed: 20 };
const isMcHead = (r) => Array.isArray(r) && r.some((c) => cell(c, 20) === "ログインID") && r.some((c) => cell(c, 20) === "法人名");
export const isMcExport = (r) => isMcHead(r) || (Array.isArray(r) && r.length >= 19 && /^\d{1,9}$/.test(cell(r[0], 12)) && /^(有効|無効|停止|解約|休止)/.test(cell(r[1], 10)) && !!cell(r[5]));
function mcExportRows(rows) {
  const head = rows.find(isMcHead);
  const map = { ...MC_EXPORT_POS };
  if (head) for (const [k, label] of Object.entries(MC_EXPORT_HEAD)) { const i = head.findIndex((c) => cell(c, 40) === label); if (i >= 0) map[k] = i; }
  const labels = Object.fromEntries(["mcid", "status", "name", "account", "plan", "end"].map((k) => [k, head ? MC_EXPORT_HEAD[k] : `${map[k] + 1}列目`]));
  const out = []; let skipped = 0;
  for (const r of rows) {
    // 見出しの行（途中に紛れたものも）は会社ではないので飛ばす
    if (!Array.isArray(r) || r.length < 19 || isMcHead(r)) continue;
    const g = (k, n) => cell(r[map[k]], n);
    const name = g("name", 120); if (!name) continue;
    // 有効でないアカウント（解約・停止など）は顧客に入れない。数だけ返して、取り込みのあとに知らせる
    const status = g("status", 20);
    if (status && status !== "有効") { skipped++; continue; }
    out.push({ name, sfid: "", owner: "", industry: "", pref: "", since: csvDate(g("signed", 40)) || csvDate(g("made", 40)), renew: "", status,
      mcid: g("mcid", 12), coid: g("coid", 12), account: g("account", 120), plan: g("plan", 40), pay: g("pay", 20), start: csvDate(g("start", 40)).slice(0, 7), end: csvDate(g("end", 40)).slice(0, 7) });
    if (out.length >= CSV_MAX) break;
  }
  return { map, labels, rows: out, skipped, kind: "mochica" };
}

// CSV の行を顧客の形にする。会社名もSFのIDも無い行は数えない
export function csvRows(head, rows) {
  // MOCHICA の書き出しは見出しの名前（更新前プラン など）がふつうの当て方だと別の項目に当たるので、先に見分ける
  if (isMcExport(head)) return mcExportRows([head, ...rows]);
  const map = csvMap(head);
  if (map.name == null && map.sfid == null) return { map, rows: [], error: "会社名の列が見つかりません。1行目（見出し）に「会社名」「企業名」「取引先名」のどれかを入れてください。" };
  const out = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const g = (k, n) => (map[k] == null ? "" : cell(r[map[k]], n));
    const name = g("name"), sfid = sfKey(g("sfid", 18));
    if (!name && !sfid) continue;
    const addr = g("pref");
    out.push({ name, sfid, owner: g("owner", 60), industry: g("industry", 80), pref: prefFromAddress(addr) || addr.slice(0, 30),
      since: csvDate(g("since", 40)), renew: csvDate(g("renew", 40)), status: g("status", 40) });
    if (out.length >= CSV_MAX) break;
  }
  return { map, rows: out };
}

let _csvTable = null;
const csvTable = () => {
  const pool = dbPool(); if (!pool) return null;
  // look＝CSV にだけある会社を SF の取引先・リードで探した答え（2026-11-30 福井さん「CSV にあるのに SF に無い…を振り分けて」）
  if (!_csvTable) _csvTable = pool.query(`CREATE TABLE IF NOT EXISTS mc_cust_csv (id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), by_user text, file text, cols jsonb, rows jsonb NOT NULL)`)
    .then(() => pool.query(`ALTER TABLE mc_cust_csv ADD COLUMN IF NOT EXISTS look jsonb, ADD COLUMN IF NOT EXISTS look_at timestamptz`))
    .then(() => pool).catch((e) => { _csvTable = null; throw e; });
  return _csvTable;
};
const csvMem = { loaded: false, data: null, prev: null };
// 顧客リストの中身（CSV・手の直し）が変わった回数。CS管理の一覧の控えが、変わったことにすぐ気づけるように（2026-12-14 CSV を入れても1分は空のままに見えた）
let custVerN = 0;
export const custVer = () => custVerN;

// ── 顧客リストに1社ずつ足す・外す（2026-12-10 福井さん「削除追加できるようにして」）
//   CSV とは別の表に残す：CSV を取り込み直しても、手で外した会社（社内の試験用アカウントなど）と手で足した会社がそのまま効くように。
//   行は消さずに off を立てる（戻す・足し直すを何度でも行き来でき、だれがいつ直したかも残る）。
//   keys＝その会社に当たる鍵（SF の取引先ID 15桁・会社名キー）。どれか1つでも当たれば同じ会社とみなす
let _editTable = null;
const editTable = () => {
  const pool = dbPool(); if (!pool) return null;
  if (!_editTable) _editTable = pool.query(`CREATE TABLE IF NOT EXISTS mc_cust_edit (id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), by_user text, op text NOT NULL, keys jsonb NOT NULL, name text, sfid text, off boolean NOT NULL DEFAULT false, off_at timestamptz, off_by text)`)
    .then(() => pool).catch((e) => { _editTable = null; throw e; });
  return _editTable;
};
const editMem = { loaded: false, rows: [] };
async function editsNow() {
  if (editMem.loaded) return editMem.rows;
  const t = editTable(); if (!t) return [];
  const pool = await t;
  editMem.rows = (await pool.query(`SELECT id, at, by_user, op, keys, name, sfid FROM mc_cust_edit WHERE off = false ORDER BY id`)).rows
    .map((e) => ({ id: e.id, at: e.at, by: e.by_user || "", op: e.op, keys: Array.isArray(e.keys) ? e.keys : [], name: e.name || "", sfid: e.sfid || "" }));
  editMem.loaded = true;
  return editMem.rows;
}
// SF の取引先ID（URL からでも）と会社名から、その会社の鍵を作る
const sfIdIn = (v) => { const m = String(v || "").match(/001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?/); return m ? m[0].slice(0, 15) : ""; };
export const custKeys = ({ sfid, names }) => [...new Set([sfIdIn(sfid), ...(names || []).map((n) => nameKey(n))].filter(Boolean))];

// 取り込んだ CSV に、手で外した・足した会社を重ねる。
//   CSV が無いとき（2026-12-14 福井さん「CSV が無いときも外せるように」）は、顧客リスト＝SF で有効な会社＋手で足した−手で外した。
//   前は CSV が無いと手で外した印が効かず、表にも「外す」が出なかった。SF の会社はここでは持っていないので、
//   印（sfBase）だけ立てて、mergeCsv で SF の有効な会社を元にする
//   2026-12-14（夕）福井さん「ユーザー CSV の企業を正しいユーザーとして、それ以外の企業は顧客リストに入れないで」「手で足すのもやめる」：
//   CSV があるときの顧客リスト＝CSV の会社−手で外した会社だけ。手で足した印（op:add）は DB に残すが、もう効かせない。
//   2026-12-14（夜）福井さん「CSV は必須にしなくていい」：CSV が無いときは空にせず、SF で有効な会社−手で外した会社を出す
//   （印 sfBase を立て、mergeCsv で SF の有効な会社を元にする。noCsv は「CSV が入っていない」と画面で知らせるための印）
export function applyEdits(csv, edits) {
  const del = (edits || []).filter((e) => e.op === "del");
  const delKeys = new Set(del.flatMap((e) => e.keys));
  if (!csv) return { id: 0, at: null, by: "", file: "", cols: {}, look: null, lookAt: null, sfBase: true, noCsv: true, rows: [], delKeys, removedN: 0, rawN: 0,
    added: [], removed: del.map(editOut) };
  if (!del.length) return csv;
  const base = csv.rows;
  const rows = base.filter((c) => !((c.sfid && delKeys.has(c.sfid)) || delKeys.has(nameKey(c.name))));
  return { ...csv, rows, delKeys, removedN: base.length - rows.length, rawN: base.length, added: [], removed: del.map(editOut) };
}
const editOut = (e) => ({ id: e.id, name: e.name, sfid: e.sfid, by: e.by, at: e.at });
// 返すたびに作り直すと、顧客一覧の控え（同じものなら作り直さない）が毎回外れるので、CSV と手の直しが同じあいだは同じものを返す
const effMem = { raw: undefined, edits: undefined, prev: undefined, data: null };
async function csvLatest() {
  const [raw, edits] = await Promise.all([csvRaw(), editsNow()]);
  if (effMem.raw !== raw || effMem.edits !== edits || effMem.prev !== csvMem.prev) {
    const data = applyEdits(raw, edits);
    if (data && data.noCsv) data.prev = csvMem.prev;   // noCsv のときは applyEdits が新しく作ったものなので、書き足してよい
    Object.assign(effMem, { raw, edits, prev: csvMem.prev, data });
  }
  return effMem.data;
}

async function csvRaw() {
  if (csvMem.loaded) return csvMem.data;
  const t = csvTable(); if (!t) return null;
  const pool = await t;
  const r = (await pool.query(`SELECT id, at, by_user, file, cols, rows, look, look_at FROM mc_cust_csv ORDER BY id DESC LIMIT 1`)).rows[0];
  // rows が空の行は「CSV を使うのをやめた」印
  csvMem.data = r && Array.isArray(r.rows) && r.rows.length ? { id: r.id, at: r.at, by: r.by_user || "", file: r.file || "", cols: r.cols || {}, rows: r.rows,
    look: r.look && typeof r.look === "object" ? r.look : null, lookAt: r.look_at || null } : null;
  // いまの CSV が無い（取り込んでいない・「やめる」を押した）とき、前に取り込んだ CSV が DB に残っていれば知らせる（2026-12-14 福井さん「本番で確認できない」）。
  //   顧客リストを CSV の企業だけにしてから、CSV が無いと顧客リストも CS管理も空になる。空の理由と、1回押せば戻せる道を画面に出すため
  csvMem.prev = null;
  if (!csvMem.data) {
    const pv = (await pool.query(`SELECT id, at, by_user, file, jsonb_array_length(rows)::int AS n,
        (SELECT count(*)::int FROM jsonb_array_elements(rows) e WHERE coalesce(e->>'end','') <> '') AS ends
      FROM mc_cust_csv WHERE jsonb_typeof(rows) = 'array' AND jsonb_array_length(rows) > 0 ORDER BY id DESC LIMIT 1`)).rows[0];
    if (pv) csvMem.prev = { id: pv.id, at: pv.at, by: pv.by_user || "", file: pv.file || "", n: pv.n, ends: pv.ends };
  }
  csvMem.loaded = true;
  if (csvMem.data) await warmNameKeys(csvMem.data.rows.map((c) => c.name));
  return csvMem.data;
}

// CSV と SF の振り分け（2026-11-30 福井さん「CSV にあるのに SF に無い、SF にあるのに CSV に無いなどを振り分けて、精緻な顧客リストを作れるように」）
//   both＝両方にあり SF でも有効／csvgone＝CSV にあるが SF では解約・更新切れ／csvonly＝CSV にだけある
//   nocsv＝SF で有効なのに CSV に無い／gone＝SF で解約済みで CSV にも無い（＝両方とも顧客ではないので、そろっている）
export const BUCKETS = ["both", "csvgone", "csvonly", "nocsv", "gone"];
// 会社名キーの計算は1社あたり軽いが、2万社×毎回だと数十ms になる。名前はほぼ毎回同じなので答えを覚えておく
//   （覚えすぎてメモリを食わないよう、5万件を超えたら空にしてやり直す。2026-12-01 福井さん「実運用で重すぎる」）
const nameKeys = new Map();
const nameKey = (v) => {
  const s = String(v || ""); let k = nameKeys.get(s);
  if (k === undefined) { if (nameKeys.size > 50000) nameKeys.clear(); k = normCompanyKey(s); nameKeys.set(s, k); }
  return k;
};
const csvKey = (c) => c.sfid || nameKey(c.name);
// ほかの人の頼みを先に通すため、ひと区切りごとに手を放す
const yieldNow = () => new Promise((r) => setImmediate(r));
// 会社名キーを先に作っておく。2万社をまとめて作ると数十ms 止まるので、2000社ずつ手を放しながら作る
export async function warmNameKeys(names) {
  let i = 0; for (const n of names) { nameKey(n); if (++i % 2000 === 0) await yieldNow(); }
}
const JA = new Intl.Collator("ja");

// SF の一覧に CSV を重ねる。SF の取引先 ID → 会社名の順で当てる。SF に無い会社は src:"csv" の行で足す
export function mergeCsv(data, csv) {
  if (!csv) return { ...data, csv: null };
  // CSV が無いときは、SF で有効な会社（手で外した会社を除く）を顧客リストの元にする（applyEdits の sfBase）
  const sfBase = !!csv.sfBase;
  if (sfBase) {
    const dk = csv.delKeys || new Set();
    const base = data.rows.filter((r) => r.active).map((r) => ({ name: r.name, sfid: id15(r.id), owner: "", industry: "", pref: "", since: "", renew: "", status: "" }));
    const kept = base.filter((c) => !(dk.has(c.sfid) || dk.has(nameKey(c.name))));
    csv = { ...csv, rows: kept.concat(csv.rows), rawN: base.length, removedN: base.length - kept.length };
  }
  const rows = data.rows.map((r) => ({ ...r, inCsv: false, csvRow: null }));
  const byId = new Map(rows.map((r) => [id15(r.id), r]));
  const byName = new Map(); for (const r of rows) { const k = nameKey(r.name); if (k && !byName.has(k)) byName.set(k, r); }
  let matched = 0, dup = 0; const only = []; const seen = new Set();
  const look = csv.look || {};
  for (const c of csv.rows) {
    const k = nameKey(c.name);
    const hit = (c.sfid && byId.get(c.sfid)) || (k && byName.get(k)) || null;
    if (hit) { if (!hit.inCsv) { hit.inCsv = true; hit.csvRow = c; matched++; } else dup++; continue; }
    const dk = c.sfid || k; if (seen.has(dk)) { dup++; continue; } seen.add(dk);   // 同じ会社が CSV に2行あっても1社にする
    only.push({ id: "", name: c.name, owner: c.owner, industry: c.industry, emp: null, pref: c.pref, city: "", web: "", phone: "", since: c.since,
      renew: c.renew, renewStage: "", won: "", wonAmt: null, wonType: "", state: "csv", active: false, src: "csv", inCsv: true, csvRow: c,
      key: dk, look: look[dk] || null });
  }
  // localeCompare(…, "ja") は1回ごとに並べ方の表を作り直すので2万社で約60ms止まる。作っておいた1つを使い回す（2026-12-01 重さの確かめで判明）
  only.sort((x, y) => JA.compare(x.name, y.name));
  const all = rows.concat(only);
  const buckets = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
  const looks = { acct: 0, lead: 0, none: 0, unknown: 0 };
  const delKeys = csv.delKeys || null;
  for (const r of all) {
    r.bucket = r.src === "csv" ? "csvonly" : r.inCsv ? (r.active ? "both" : "csvgone") : (r.active ? "nocsv" : "gone");
    buckets[r.bucket]++;
    if (r.src === "csv") looks[r.look ? r.look.kind : "unknown"]++;
    // 手で外した会社には印（SF で有効でも、外したと分かるように）
    if (delKeys && !r.inCsv && (delKeys.has(id15(r.id)) || delKeys.has(nameKey(r.name)))) r.removed = true;
  }
  return { ...data, rows: all, csv: { id: csv.id, at: csv.at, by: csv.by, file: csv.file, sfBase, n: csv.rows.length, matched, only: only.length, dup, buckets, looks, lookAt: csv.lookAt || null,
    rawN: csv.rawN ?? csv.rows.length, removedN: csv.removedN || 0, added: csv.added || [], removed: csv.removed || [], noCsv: !!csv.noCsv, prev: csv.prev || null } };
}

// ── CSV にだけある会社を、SF の取引先（状態が「ユーザー」以外も）とリード（コンバートしていないもの）から探す
//   「CSV にあるのに SF に無い」が、①取引先はある（状態のつけ忘れ・別の事業）②リードのまま ③SF にまったく無い のどれかを分けるため。
//   押したときだけ動く（自動では回さない）。名前を20社ずつ LIKE でまとめて聞き、会社名キー（株式会社などを外す）が同じものだけを当たりにする
//   （LIKE は「含む」なので、そのままだと別の会社も拾う）
const LOOK_MAX = 1000, LOOK_CHUNK = 20;
const HOJIN = /株式会社|（株）|\(株\)|㈱|有限会社|（有）|\(有\)|合同会社|合資会社|一般社団法人|公益社団法人|一般財団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人|学校法人/g;
const likeEsc = (v) => String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/%/g, "\\%").replace(/_/g, "\\_");
// LIKE で探す言葉：法人格を外し、空白があればいちばん長いかたまり（SF の名前に空白が無くても当たるように）。全角のままと半角にしたものの両方
export function likeWords(name) {
  const out = new Set();
  for (const v of [String(name || ""), String(name || "").normalize("NFKC")]) {
    const w = v.replace(HOJIN, " ").trim().split(/[\s　]+/).filter(Boolean).sort((a, b) => b.length - a.length)[0] || "";
    if (w.length >= 2) out.add(w.slice(0, 40));
  }
  return [...out];
}
async function inPool(items, n, fn) {
  let i = 0; const run = async () => { while (i < items.length) { const k = i++; await fn(items[k]); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
}
export async function lookupSf(sfQueryAll, owner, onlyRows) {
  const targets = onlyRows.slice(0, LOOK_MAX);
  const want = new Map();   // 会社名キー → CSV のキー
  for (const r of targets) { const k = normCompanyKey(r.name); if (k && !want.has(k)) want.set(k, r.key); }
  const acct = new Map(), lead = new Map();   // CSV のキー → 見つかったもの
  const better = (cur, nu, mine) => !cur || (nu.rt === mine && cur.rt !== mine);   // MOCHICA のものを優先
  const takeA = (a, key) => {
    const v = { kind: "acct", id: a.Id, name: a.Name || "", rt: (a.RecordType && a.RecordType.Name) || "", status: a.acount_status__c || "", owner: (a.Owner && a.Owner.Name) || "" };
    if (better(acct.get(key), v, "Mochica")) acct.set(key, v);
  };
  const ACF = "SELECT Id, Name, RecordType.Name, acount_status__c, Owner.Name FROM Account";
  // SF の取引先ID が CSV にある行は ID で直接聞く（状態が「ユーザー」でない・Mochica でない取引先）
  const byIdKey = new Map(targets.filter((r) => r.csvRow && r.csvRow.sfid).map((r) => [r.csvRow.sfid, r.key]));
  const ids = [...byIdKey.keys()];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push({ ids: ids.slice(i, i + 100) });
  const named = targets.filter((r) => !(r.csvRow && r.csvRow.sfid));
  for (let i = 0; i < named.length; i += LOOK_CHUNK) chunks.push({ names: named.slice(i, i + LOOK_CHUNK) });
  // 聞けなかったかたまりの会社は「SF に無い」と決めつけず、まだ探していない扱いのまま残す
  let failed = 0; const failedKeys = new Set();
  await inPool(chunks, 3, async (ch) => {
    try {
      if (ch.ids) {
        const recs = await sfQueryAll(owner, `${ACF} WHERE Id IN (${ch.ids.map((x) => `'${x.replace(/[^0-9A-Za-z]/g, "")}'`).join(",")})`, 200);
        for (const a of recs) { const key = byIdKey.get(id15(a.Id)); if (key) takeA(a, key); }
        return;
      }
      const words = [...new Set(ch.names.flatMap((r) => likeWords(r.name)))];
      if (!words.length) return;
      const [accs, leads] = await Promise.all([
        sfQueryAll(owner, `${ACF} WHERE ${words.map((w) => `Name LIKE '%${likeEsc(w)}%'`).join(" OR ")} LIMIT 2000`, 2000),
        sfQueryAll(owner, `SELECT Id, Company, Status, RecordType.Name, Owner.Name FROM Lead WHERE IsConverted = false AND (${words.map((w) => `Company LIKE '%${likeEsc(w)}%'`).join(" OR ")}) LIMIT 2000`, 2000),
      ]);
      for (const a of accs) { const key = want.get(normCompanyKey(a.Name)); if (key) takeA(a, key); }
      for (const l of leads) {
        const key = want.get(normCompanyKey(l.Company)); if (!key) continue;
        const v = { kind: "lead", id: l.Id, name: l.Company || "", rt: (l.RecordType && l.RecordType.Name) || "", status: l.Status || "", owner: (l.Owner && l.Owner.Name) || "" };
        if (better(lead.get(key), v, "Mochica（リード）")) lead.set(key, v);
      }
    } catch (e) {
      failed++;
      if (ch.ids) for (const id of ch.ids) failedKeys.add(byIdKey.get(id)); else for (const r of ch.names) failedKeys.add(r.key);
      console.warn("[mccust] CSV だけの会社を SF で探せませんでした:", String(e.message || e).slice(0, 200));
    }
  });
  const look = {};
  for (const r of targets) {
    if (failedKeys.has(r.key)) continue;
    const a = acct.get(r.key), l = lead.get(r.key);
    look[r.key] = a ? { ...a, ...(l ? { lead: { id: l.id, rt: l.rt, status: l.status } } : {}) } : l || { kind: "none" };
  }
  return { look, n: targets.length, more: Math.max(0, onlyRows.length - targets.length), failed };
}

// CS管理の「ユーザー」（アカウント一覧）用：CSV の行をアカウントごとのまま返す（顧客リストは同じ会社を1社にまとめるので、2つ目以降のアカウントが見えなくなるため）。
//   手で外した会社の行は除く。CSV が無ければ空
export async function custCsvAccounts() { const c = await csvLatest(); return c && !c.noCsv ? c.rows : []; }

let custLoader = null;
//   顧客リスト（SF＋CSV を重ねたもの）。顧客リストの画面がまだ用意されていない（registerMcCust の前）ときは null
export async function custData(req) { return custLoader ? custLoader(req) : null; }
export { id15 as custId15 };

export function registerMcCust(app, { sfQueryAll, sfOperator, sfActor, sfInfo, mochicaSet, isAdmin }) {
  // 見られるのはダッシュボードと同じ人（MOCHICA のメンバーと管理者）。インターンはサーバーの入口で止まる
  const allowed = async (req) => !!req.user && (isAdmin(req) || (await mochicaSet().catch(() => new Set())).has(String(req.user).toLowerCase()));
  const cache = { at: 0, data: null, building: null };
  const merged = { sf: null, csv: undefined, body: "", building: null };   // 顧客一覧の返事の控え（SF の控え・CSV のどちらかが入れ替わったら作り直す）
  //   突き合わせと JSON 化は2万社で合わせて100ms 近くサーバーを止め、その間ほかの人の画面も待たされる。
  //   SF の控えと CSV が同じあいだは答えも同じなので、1回作った文字列を返す。間で一度手を放し、同時に開かれても作るのは1回
  const mergedBody = async (sf, csv) => {
    if (merged.sf === sf && merged.csv === csv) return merged.body;
    if (!merged.building || merged.building.sf !== sf || merged.building.csv !== csv) {
      const p = (async () => { const m = mergeCsv(sf, csv); await yieldNow(); return JSON.stringify(m); })();
      merged.building = { sf, csv, p };
      p.then((body) => { if (merged.building && merged.building.p === p) Object.assign(merged, { sf, csv, body, building: null }); }, () => { merged.building = null; });
    }
    return merged.building.p;
  };
  const sfOwner = async (req) => (await sfOperator().catch(() => "")) || (await sfActor(req));
  // SF の一覧（控え）。「読み直す」でも30秒以内は同じ結果を返す（何度も押して SF を叩きすぎないように）
  const sfData = async (req, refresh) => {
    const fresh = cache.data && Date.now() - cache.at < (refresh ? 30e3 : TTL);
    if (!fresh) {
      if (!cache.building) {
        cache.building = (async () => {
          const d = await build(sfQueryAll, sfInfo, await sfOwner(req));
          await warmNameKeys((d.rows || []).map((r) => r.name));   // CSV との突き合わせで一度に作らなくて済むように
          Object.assign(cache, { at: Date.now(), data: d });
          return d;
        })().finally(() => { cache.building = null; });
      }
      await cache.building;
    }
    return cache.data;
  };
  // CS のかけ先に入れるとき（server/mccall.js）も、画面と同じ一覧（SF の控え＋CSV）を使う（2026-12-01 福井さん）
  custLoader = async (req) => {
    if (!cache.data || Date.now() - cache.at >= TTL) {
      if (!cache.building) cache.building = (async () => {
        const owner = (await sfOperator().catch(() => "")) || (await sfActor(req));
        const d = await build(sfQueryAll, sfInfo, owner); await warmNameKeys((d.rows || []).map((r) => r.name));
        Object.assign(cache, { at: Date.now(), data: d }); return d;
      })().finally(() => { cache.building = null; });
      await cache.building;
    }
    return mergeCsv(cache.data, await csvLatest());
  };
  app.get("/api/mochica/customers", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "顧客リストは MOCHICA のメンバーだけが見られます" });
      await sfData(req, req.query.refresh === "1");
      // CSV は SF の控えとは別に持ち、返すときに重ねる（CSV を取り込み直しても SF を読み直さなくてよいように）
      let csv = null, csvErr = "";
      try { csv = await csvLatest(); } catch (e) { csvErr = "取り込んだ CSV を読めませんでした（" + String(e.message || e).slice(0, 120) + "）。"; }
      // 突き合わせと JSON 化は2万社で100ms以上サーバーを止め、その間ほかの人の画面も待たされる。
      //   SF の控えと CSV が同じあいだは答えも同じなので、1回作った文字列を使い回す（2026-12-01 福井さん「実運用で重すぎる」）
      if (csvErr) { const out = mergeCsv(cache.data, csv); out.notes = [...(out.notes || []), csvErr]; return res.json(out); }
      res.type("json").send(await mergedBody(cache.data, csv));
    } catch (e) { res.status(500).json({ error: "SF から顧客を読めませんでした：" + String(e.message || e).slice(0, 200) }); }
  });

  // CSV の取り込み。画面で読んだ表（見出し＋行）を受け取り、列を当てて残す。off:true は「CSV を使うのをやめる」
  //   消さずに空の取り込みを1行足すだけなので、前の CSV は DB に残る
  app.post("/api/mochica/customers/csv", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "顧客リストは MOCHICA のメンバーだけが取り込めます" });
      const t = csvTable(); if (!t) return res.status(503).json({ error: "データベースにつながっていないので取り込めません。少し待ってからもう一度試してください。" });
      const b = req.body || {};
      const file = cell(b.file, 120);
      // 前に取り込んだ CSV に戻す：いちばん新しい中身のある CSV を、新しい取り込みとして1行足す（前の行は消さない・「やめた」印も残る）
      if (b.restore) {
        if (await csvRaw()) return res.status(400).json({ error: "いまも CSV が使われています。画面を読み直してください。" });
        const pool = await t;
        const r = (await pool.query(`INSERT INTO mc_cust_csv (by_user, file, cols, rows, look, look_at)
          SELECT $1, file, cols, rows, look, look_at FROM mc_cust_csv WHERE jsonb_typeof(rows) = 'array' AND jsonb_array_length(rows) > 0 ORDER BY id DESC LIMIT 1
          RETURNING file, jsonb_array_length(rows)::int AS n`, [String(req.user).toLowerCase()])).rows[0];
        if (!r) return res.status(404).json({ error: "前に取り込んだ CSV が残っていませんでした。「CSV を取り込む」で、MOCHICA の管理画面から書き出した企業一覧を入れてください。" });
        csvMem.loaded = false; custVerN++;
        return res.json({ ok: true, restored: true, n: r.n, file: r.file || "" });
      }
      let parsed = { map: {}, rows: [] };
      if (!b.off) {
        if (!Array.isArray(b.head) || !Array.isArray(b.rows)) return res.status(400).json({ error: "CSV の中身が届きませんでした。ファイルを選び直してください。" });
        if (b.rows.length > CSV_MAX) return res.status(400).json({ error: `行が多すぎます（${b.rows.length}行）。${CSV_MAX}行までに分けてください。` });
        parsed = csvRows(b.head, b.rows);
        if (parsed.error) return res.status(400).json({ error: parsed.error });
        if (!parsed.rows.length) return res.status(400).json({ error: "会社名の入った行がありませんでした。2行目から下に会社を1社1行で入れてください。" });
      }
      const pool = await t;
      await pool.query(`INSERT INTO mc_cust_csv (by_user, file, cols, rows) VALUES ($1, $2, $3, $4)`,
        [String(req.user).toLowerCase(), b.off ? "（CSV を使うのをやめた）" : file, JSON.stringify(parsed.map), JSON.stringify(parsed.rows)]);
      csvMem.loaded = false; custVerN++;
      // 見出しの無い MOCHICA の書き出しは、1行目が会社なので列の場所の名前を返す
      const cols = parsed.labels ? { ...parsed.labels } : Object.fromEntries(Object.entries(parsed.map).map(([k, i]) => [k, cell(b.head[i], 60)]));
      const edits = await editsNow().catch(() => []);
      res.json({ ok: true, n: parsed.rows.length, cols, skipped: parsed.skipped || 0, kind: parsed.kind || "",
        removed: edits.filter((e) => e.op === "del").length, added: edits.filter((e) => e.op === "add").length });
    } catch (e) { res.status(500).json({ error: "CSV を残せませんでした：" + String(e.message || e).slice(0, 200) }); }
  });

  // CSV にだけある会社を SF の取引先・リードで探して、答えをいまの CSV の行に残す（押したときだけ・同時に1つだけ）
  let looking = null;
  app.post("/api/mochica/customers/csv/lookup", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "顧客リストは MOCHICA のメンバーだけが使えます" });
      if (looking) return res.status(409).json({ error: "いま別の人が SF で探しています。終わるまで1〜2分待ってから、もう一度押してください。" });
      const csv = await csvLatest();
      if (!csv || !csv.id) return res.status(400).json({ error: "CSV を取り込んでいません。先に「CSV を取り込む」で取り込んでください。" });
      const merged = mergeCsv(await sfData(req, false), csv);
      // まだ探していない会社を先に（1回に探すのは1000社まで。多いときは、もう一度押すと続きを探す）。探し済みの会社は探し直す（SF を直したあとに押す想定）
      const only = merged.rows.filter((r) => r.src === "csv").sort((a, b) => (a.look ? 1 : 0) - (b.look ? 1 : 0));
      if (!only.length) return res.json({ ok: true, n: 0, more: 0, failed: 0 });
      looking = lookupSf(sfQueryAll, await sfOwner(req), only);
      const out = await looking.finally(() => { looking = null; });
      out.more = Math.max(0, only.filter((r) => !r.look).length - out.n);
      // 前に探した答えに重ねて残す（今回探さなかった会社の答えは消さない）
      const pool = await csvTable();
      await pool.query(`UPDATE mc_cust_csv SET look = $1, look_at = now() WHERE id = $2`, [JSON.stringify({ ...(csv.look || {}), ...out.look }), csv.id]);
      csvMem.loaded = false;
      res.json({ ok: true, n: out.n, more: out.more, failed: out.failed });
    } catch (e) { res.status(500).json({ error: "SF で探せませんでした：" + String(e.message || e).slice(0, 200) }); }
  });

  // 顧客リストに1社ずつ足す・外す・戻す（2026-12-10 福井さん「削除追加できるようにして」）
  //   op: "add"＝足す（会社名か SF の取引先ID／URL）／"del"＝外す（その会社の SF の ID と会社名）／"undo"＝その直しを取り消す（id）。
  //   足すときは、同じ会社を外した印を取り消し、外すときは、同じ会社を足した印を取り消す（行は消さず off を立てる）
  app.post("/api/mochica/customers/edit", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "顧客リストは MOCHICA のメンバーだけが直せます" });
      const t = editTable(); if (!t) return res.status(503).json({ error: "データベースにつながっていないので直せません。少し待ってからもう一度試してください。" });
      const pool = await t;
      const b = req.body || {}, who = String(req.user).toLowerCase();
      const turnOff = (ids) => (ids.length ? pool.query(`UPDATE mc_cust_edit SET off = true, off_at = now(), off_by = $2 WHERE id = ANY($1::int[]) AND off = false`, [ids, who]) : null);
      if (b.op === "undo") {
        const id = Number(b.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "取り消す直しが分かりませんでした。画面を開き直してください。" });
        await turnOff([id]);
      } else if (b.op === "add") {
        // 顧客リストは CSV の会社だけ（2026-12-14 福井さん「手で足すのもやめる」）。足したいときは MOCHICA の管理画面の書き出しを取り込み直す
        return res.status(400).json({ error: "顧客リストは MOCHICA の利用企業一覧（CSV）の会社だけです。足したい会社は、MOCHICA の管理画面で企業一覧を書き出して「CSV を取り込む」から入れ直してください。" });
      } else if (b.op === "del") {
        const sfid = sfIdIn(b.sfid);
        let name = cell(b.name, 120);
        // ID だけ入れたときは、SF の一覧（控え）から会社名を引く
        if (!name && sfid && cache.data) { const r = cache.data.rows.find((x) => id15(x.id) === sfid); if (r) name = r.name; }
        if (b.op === "add" && !name) return res.status(400).json({ error: sfid ? "その SF の取引先が顧客リストの元（SF の Mochica ユーザー）に見つかりませんでした。会社名も入れてください。" : "足す会社名を入れてください。" });
        const names = [name, ...(Array.isArray(b.names) ? b.names.slice(0, 5).map((v) => cell(v, 120)) : [])].filter(Boolean);
        const keys = custKeys({ sfid, names });
        if (!keys.length) return res.status(400).json({ error: "会社名か SF の取引先ID を入れてください。" });
        const ks = new Set(keys);
        // 同じ会社に当たる、反対の直し（足すなら外した印・外すなら足した印）と、同じ直しの重なりを取り消す
        const hitE = (await editsNow()).filter((e) => e.keys.some((k) => ks.has(k)));
        await turnOff(hitE.map((e) => e.id));
        // 手で足しただけの会社（CSV に無い）を外すときは、足した印を取り消すだけにする（外した印を残すと、戻しても一覧に出てこないため）
        if (b.op === "del" && hitE.some((e) => e.op === "add")) {
          const raw = await csvRaw().catch(() => null);
          //   CSV が無いときの元は SF で有効な会社なので、そこに入っている会社なら外した印も残す
          const inBase = raw ? raw.rows.some((c) => (c.sfid && ks.has(c.sfid)) || ks.has(nameKey(c.name)))
            : !!(cache.data && cache.data.rows.some((r) => r.active && (ks.has(id15(r.id)) || ks.has(nameKey(r.name)))));
          if (!inBase) { editMem.loaded = false; custVerN++; return res.json({ ok: true }); }
        }
        await pool.query(`INSERT INTO mc_cust_edit (by_user, op, keys, name, sfid) VALUES ($1, $2, $3, $4, $5)`, [who, b.op, JSON.stringify(keys), name || names[0] || "", sfid]);
      } else return res.status(400).json({ error: "直し方が分かりませんでした（足す・外す・戻すのどれか）。" });
      editMem.loaded = false; custVerN++;
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: "顧客リストを直せませんでした：" + String(e.message || e).slice(0, 200) }); }
  });
}

export { build as _build };   // 確かめ（dev）用
