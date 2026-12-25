// SHOBO のダッシュボード（2026-11-17 福井）
//
// なぜ作ったか：
//   商談プロセス（インサイドのコール〜セールスの受注）を、月・週・日で計画と実績のずれまで一目で見たい。
//   手元で作った HTML はデータを手で集めていたので古くなる。そこで、開くたびに正本（SF・Zoom Phone・シフト表）を
//   サーバーが直接読んで返す。インサイド画面で使う Zoom の発信履歴は、概要とは別に読む。
//
// 返す形は public/mcdash.html がそのまま使う DATA（手元の dashboard/build.py と同じ形）。
//   sf.deals（今月に関係する新規商談＋ステージ履歴）、detail.deals（直近6か月の新規商談の項目）、
//   log（架電画面に記録した結果を担当者×日に集計。インサイドのコール・接続・担当者到達・アポ・ホットの正本。server/mcdashlog.js）、
//   calls / callsPrev（Zoom Phone の発信を担当者×日に集計。通話秒数の参考と、記録もれの確認だけに使う）、
//   pace（Zoom Phone の通話から、実通話時間とコール間隔を担当者×日に集計。server/mcdashpace.js）、
//   shifts（インターンのシフト）、sources（データ源ごとの成否）
//
// 黙った失敗を作らない：データ源ごとに ok / ng とエラーの文、0件のときも sources に残し、画面は赤で出す。

import { zoomPhoneConfigured, zoomPhoneUsers, zoomGet } from "./zoomphone.js";
import { dbPool, listUsers } from "./db.js";
import { aggregateLogs, whoOf } from "./mcdashlog.js";
import { loadPeople } from "./mcpeople.js";
import { paceRows, BREAK_MIN, RE_PRESS_SEC } from "./mcdashpace.js";
import { loadCallAna } from "./mccallana.js";
import { swrCache, sendCached } from "./mcswr.js";
import { registerMcCust } from "./mccust.js";
import { registerMcCs } from "./mccs.js";

// 対象メンバー（2026-11-16 福井さん指定）。key/sf は SF の氏名（空白なし）、zoom は Zoom の表示名（空白なし）
// team は IS と FS の組の既定（2026-11-23 福井さん：餌取チーム＝森・趙・重永・内藤／斎藤チーム＝小賀坂・大沢・岩浪・足立）。
//   設定 → メンバー管理の「チーム」を入れた人は、そちらが優先（server/mcteam.js）
export const MCDASH_ROSTER = {
  sales: [{ key: "齊藤玲耶", name: "齊藤", team: "斎藤" }, { key: "餌取鴻志", name: "餌取", team: "餌取" }, { key: "本炭更紗", name: "本炭" }],
  is: [
    { name: "趙", sf: "趙彩娟", zoom: "彩娟趙", team: "餌取" },
    { name: "岩浪", sf: "岩浪大己", zoom: "岩浪大己", team: "斎藤" },
    { name: "大沢", sf: "大沢瑛太", zoom: "大沢瑛太", team: "斎藤" },
    { name: "森", sf: "森康晴", zoom: "森康晴", team: "餌取" },
    { name: "足立", sf: "足立瞬弥", zoom: "足立瞬弥", team: "斎藤" },
    { name: "内藤", sf: "内藤賴郁亜", zoom: "らいあないとう", team: "餌取" },
    { name: "小賀坂", sf: "小賀坂和也", zoom: "小賀坂和也", team: "斎藤" },
    { name: "重永", sf: "重永浩汰", zoom: "浩汰重永", team: "餌取" },
  ],
};
// インターンのシフト（Google スプレッドシート「MOCHICAインターン用シフト データ」）。読むのは福井さんの Google 連携（2026-11-17 了承）
const SHIFT_SHEET_ID = "1K2n885sLPX97-e7uITA4oIfXDRX24mcbMxbkBTDzmjI";
const SHIFT_OWNER = String(process.env.MCDASH_SHIFT_OWNER || "sho.fukui@neo-career.co.jp").toLowerCase();
const HOLIDAYS = ["2026-01-01", "2026-01-12", "2026-02-11", "2026-02-23", "2026-03-20", "2026-04-29", "2026-05-04", "2026-05-05", "2026-05-06",
  "2026-07-20", "2026-08-11", "2026-09-21", "2026-09-22", "2026-09-23", "2026-10-12", "2026-11-03", "2026-11-23",
  "2027-01-01", "2027-01-11", "2027-02-11", "2027-02-23", "2027-03-22", "2027-04-29", "2027-05-03", "2027-05-04", "2027-05-05"];

const nz = (v) => String(v || "").replace(/[\s　]/g, "");
const jst = (iso) => (iso ? new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 10) : null);
const dateOnly = (v) => (!v ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : jst(v));
import { jstDay as todayJst } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
const monthStart = (d) => d.slice(0, 8) + "01";
const addMonths = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const stageCode = (s) => { const m = String(s || "").match(/^(\d\d)/); return m ? (m[1] === "11" ? "08" : m[1]) : null; };
const num = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v));
const memoClean = (s) => String(s || "").replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "［メール］").replace(/0\d{1,4}-?\d{1,4}-?\d{3,4}/g, "［電話］").slice(0, 200);

// ───────────── THE MODEL（売上の内訳：新規・更新・アップセル・キャンセル）2026-11-30 ─────────────
// 事業の「THE MODEL」タブで、レベニューモデルの図と CS の実績を出すための月別集計（SF 全体・受注日＝CloseDate の月）。
//   新規＝RecordType「新規」の受注（GP__c > 0：受注修正と社内代理店のマイナス計上を除く。キックオフ資料と同じ定義）
//   更新＝「リピート用」の 07：更新／解約＝同 99：解約／未確認＝同 02 などで閉じていないもの
//   アップセル＝「追加商談_MOCHICA」の受注、キャンセル＝「MOCHICA（キャンセル）」の確定（金額はマイナス）
const MODEL_RT = { "新規": "new", "リピート用": "renew", "追加商談_MOCHICA": "up", "MOCHICA（キャンセル）": "cancel" };
async function loadModel(sfQueryAll, owner, asOf) {
  const mStart = monthStart(asOf), from = addMonths(mStart, -12), mEnd = addMonths(mStart, 1);
  const rows = await sfQueryAll(owner,
    `SELECT RecordType.Name rt, CALENDAR_YEAR(CloseDate) y, CALENDAR_MONTH(CloseDate) m, StageName st, IsClosed c, COUNT(Id) n, SUM(Amount) amt FROM Opportunity ` +
    `WHERE CloseDate >= ${from} AND CloseDate < ${mEnd} AND RecordType.Name IN ('新規','リピート用','追加商談_MOCHICA','MOCHICA（キャンセル）') ` +
    `AND (RecordType.Name = 'リピート用' OR (IsWon = true AND (RecordType.Name != '新規' OR GP__c > 0))) ` +
    `AND (NOT (StageName = '99：解約' AND order_reason_detail__c LIKE '%重複%')) ` +   // 二重にできた更新商談を閉じただけのものは、会社の解約ではないので数えない（2026-12-24 福井さん）
    `GROUP BY RecordType.Name, CALENDAR_YEAR(CloseDate), CALENDAR_MONTH(CloseDate), StageName, IsClosed`, 2000);
  const months = {}; const blank = () => ({ n: 0, amt: 0 });
  for (let d = from; d < mEnd; d = addMonths(d, 1)) months[d.slice(0, 7)] = { new: blank(), renew: blank(), churn: blank(), pending: blank(), up: blank(), cancel: blank() };
  for (const r of rows) {
    const k = MODEL_RT[r.rt]; const ym = `${r.y}-${String(r.m).padStart(2, "0")}`; const o = months[ym]; if (!k || !o) continue;
    const kind = k !== "renew" ? k : /^07/.test(r.st || "") ? "renew" : /^99/.test(r.st || "") ? "churn" : r.c ? null : "pending";
    if (!kind) continue;
    o[kind].n += Number(r.n) || 0; o[kind].amt += Number(r.amt) || 0;
  }
  // 今月〜来月の更新期限のうち、まだ閉じていないもの（期限を過ぎた＝対応もれ／今月これから／来月）
  const open = await sfQueryAll(owner, `SELECT CloseDate d, COUNT(Id) n FROM Opportunity WHERE RecordType.Name = 'リピート用' AND IsClosed = false AND CloseDate >= ${mStart} AND CloseDate < ${addMonths(mStart, 2)} GROUP BY CloseDate`, 100);
  const renewOpen = { overdue: 0, ahead: 0, next: 0 };
  for (const r of open) { const d = String(r.d), n = Number(r.n) || 0; if (d <= asOf) renewOpen.overdue += n; else if (d < mEnd) renewOpen.ahead += n; else renewOpen.next += n; }
  return { months, renewOpen };
}

// ───────────── Salesforce ─────────────
const OPP_FIELDS = "Id, Name, Account.Name, Owner.Name, StageName, CreatedDate, CloseDate, IsClosed, IsWon, Amount, LastModifiedDate, LeadSource, " +
  "Loss_Reason__c, Loss_Reason1__c, Lost_before_stage__c, employee__c, employee2__c, contact2__c, purpose_of_use__c, ATS__c, Conflict__c, " +
  "Account.Industry, Account.NumberOfEmployees, Internship_apo__c, appointment__c, nextstep_2__c, negotiation_memo__c";

async function loadSf(sfQueryAll, owner, asOf) {
  const mStart = monthStart(asOf), histFrom = addMonths(mStart, -6);
  const where = `RecordType.Name = '新規' AND (CreatedDate >= ${histFrom}T00:00:00+09:00 OR IsClosed = false OR LastModifiedDate >= ${mStart}T00:00:00+09:00)`;
  // 主キャンペーンソース（Campaign.Name）が読めない環境でもダッシュボード全体は止めない
  let opps;
  try { opps = await sfQueryAll(owner, `SELECT ${OPP_FIELDS}, Campaign.Name FROM Opportunity WHERE ${where}`, 20000); }
  catch (e) { console.warn("[mcdash] 主キャンペーンソースを取れませんでした:", e.message); opps = await sfQueryAll(owner, `SELECT ${OPP_FIELDS} FROM Opportunity WHERE ${where}`, 20000); }
  const hist = await sfQueryAll(owner, `SELECT OpportunityId, StageName, CreatedDate FROM OpportunityHistory WHERE Opportunity.${where.replace(/\(CreatedDate/, "(Opportunity.CreatedDate").replace(/OR IsClosed/, "OR Opportunity.IsClosed").replace(/OR LastModifiedDate/, "OR Opportunity.LastModifiedDate")} ORDER BY CreatedDate`, 80000);
  const byOpp = new Map();
  for (const h of hist) { const c = stageCode(h.StageName); if (!c) continue; const a = byOpp.get(h.OpportunityId) || []; a.push({ stage: c, date: jst(h.CreatedDate) }); byOpp.set(h.OpportunityId, a); }

  const deals = [], detail = {};
  for (const o of opps) {
    const created = jst(o.CreatedDate), lastModified = jst(o.LastModifiedDate);
    const history = byOpp.get(o.Id) || [];
    const status = o.IsWon ? "won" : o.IsClosed ? "lost" : "open";
    detail[o.Id] = {
      company: o.Account?.Name || o.Name, owner: o.Owner?.Name || "", stage: o.StageName, created, closeDate: o.CloseDate,
      isClosed: !!o.IsClosed, isWon: !!o.IsWon, amount: o.Amount, leadSource: o.LeadSource, campaign: o.Campaign?.Name || null, lossReason: o.Loss_Reason__c, lossReason1: o.Loss_Reason1__c,
      lostBeforeStage: o.Lost_before_stage__c, recruiters: o.employee__c, recruitersNum: num(o.employee2__c), contacts: num(o.contact2__c), purpose: o.purpose_of_use__c,
      ats: o.ATS__c, competitor: o.Conflict__c, industry: o.Account?.Industry || null, employees: num(o.Account?.NumberOfEmployees),
      apoSetter: o.Internship_apo__c, appointment: dateOnly(o.appointment__c), nextStep: o.nextstep_2__c, memo: o.negotiation_memo__c ? memoClean(o.negotiation_memo__c) : null,
    };
    // 今月に関係する案件（進行中・今月作成・今月に動いた）だけを sf.deals に入れる
    if (status === "open" || created >= mStart || (lastModified && lastModified >= mStart) || history.some((h) => h.date >= mStart)) {
      deals.push({ id: o.Id, name: o.Name, company: o.Account?.Name || o.Name, owner: o.Owner?.Name || "", amount: o.Amount, created, closeDate: o.CloseDate,
        stage: o.StageName, status, lastModified, history });
    }
  }
  // 段ごとの平均所要日数（直近6か月に作成された案件の履歴から）
  const ORDER = ["01", "02", "03", "04", "05"]; const sum = {}, cnt = {};
  for (const o of opps) {
    const c = jst(o.CreatedDate); if (c < histFrom || c >= mStart) continue;
    const first = {}; for (const h of byOpp.get(o.Id) || []) if (!first[h.stage] || h.date < first[h.stage]) first[h.stage] = h.date;
    if (!first["01"]) first["01"] = c;
    for (let i = 0; i < ORDER.length - 1; i++) {
      const a = first[ORDER[i]], b = first[ORDER[i + 1]]; if (!a || !b || b < a) continue;
      const k = `${ORDER[i]}-${ORDER[i + 1]}`; sum[k] = (sum[k] || 0) + (Date.parse(b) - Date.parse(a)) / 86400000; cnt[k] = (cnt[k] || 0) + 1;
    }
  }
  const avgDays = {}; for (const k of Object.keys(sum)) avgDays[k] = Math.round((sum[k] / cnt[k]) * 10) / 10;
  return { sf: { fetchedAt: new Date().toISOString(), deals, historical: { team: { avgDays, avgDaysN: cnt } } }, detail: { deals: detail }, n: opps.length, nHist: hist.length };
}

// ───────────── Zoom Phone ─────────────
// 1日ごとに生の行（担当・相手番号・秒・応答）を持つ。過ぎた日は取り直さない。今日は5分ごと。
const _zoomDays = new Map();   // day -> { at, rows: [{o, n, s, a}] }
let _zoomNames = { at: 0, map: new Map() };   // email -> 表示名（空白なし）
let _zoomNamesPending = null;
async function zoomNameMap() {
  if (Date.now() - _zoomNames.at < 6 * 3600000 && _zoomNames.map.size) return _zoomNames.map;
  // 架電記録の名寄せと通話の集計で、同じユーザー一覧を重ねて取りに行かない。
  if (!_zoomNamesPending) {
    _zoomNamesPending = zoomPhoneUsers().then(us => {
      _zoomNames = { at: Date.now(), map: new Map(Object.entries(us).map(([e, u]) => [e, nz(u.name)])) };
      return _zoomNames.map;
    }).finally(() => { _zoomNamesPending = null; });
  }
  return _zoomNamesPending;
}
async function zoomFetchRange(from, to) {
  const names = await zoomNameMap().catch(() => new Map());
  const out = new Map();
  let token = "";
  for (let page = 0; page < 300; page++) {
    let d = await zoomGet("/phone/call_logs", { from, to, page_size: 300, type: "all", next_page_token: token }).catch(() => null);
    let key = "call_logs";
    if (!d) { d = await zoomGet("/phone/call_history", { from, to, page_size: 300, next_page_token: token }); key = "call_history"; }
    for (const c of d[key] || d.call_logs || d.call_history || []) {
      const dir = String(c.direction || c.call_direction || "").toLowerCase();
      if (!/out/.test(dir)) continue;
      const day = jst(c.date_time || c.start_time); if (!day) continue;
      const email = String((c.owner && c.owner.email) || c.caller_email || c.user_email || "").toLowerCase();
      const o = nz((c.owner && c.owner.name) || c.caller_name || names.get(email) || email);
      const s = Number(c.duration || 0);
      const r = String(c.result || c.call_result || "");
      const a = s > 0 && !/cancel|no.?answer|reject|busy|miss|voicemail/i.test(r) ? 1 : 0;
      const n = String(c.callee_number || c.callee_did_number || (c.callee && c.callee.phone_number) || "");
      // 発信の開始時刻（UNIX秒）。コール間隔（server/mcdashpace.js）を作るのに使う。読めなければ 0
      const ts = Date.parse(c.date_time || c.start_time); const t = Number.isFinite(ts) ? Math.round(ts / 1000) : 0;
      const arr = out.get(day) || []; arr.push({ o, n, s, a, t }); out.set(day, arr);
    }
    token = d.next_page_token || ""; if (!token) break;
  }
  return out;
}
async function zoomRows(from, to) {
  const today = todayJst(); const need = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const c = _zoomDays.get(d);
    if (!c || (d >= today && Date.now() - c.at > 5 * 60000)) need.push(d);
  }
  if (need.length) {
    const got = await zoomFetchRange(addDays(need[0], -1), addDays(need[need.length - 1], 1));
    for (const d of need) _zoomDays.set(d, { at: Date.now(), rows: got.get(d) || [] });
  }
  const rows = []; for (let d = from; d <= to; d = addDays(d, 1)) for (const r of _zoomDays.get(d)?.rows || []) rows.push({ ...r, d });
  return rows;
}
// 列：[発信, 10秒以上, 30秒以上, 60秒以上, 180秒以上, 初回架電の企業, 初めて10秒以上の企業, 初めて180秒以上の企業, 応答, 120秒以上]
function aggregateCalls(rows, label) {
  const by = {}; const seen = new Map();
  rows.sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : 0));
  for (const r of rows) {
    const a = ((by[r.o] = by[r.o] || {})[r.d] = by[r.o][r.d] || new Array(10).fill(0));
    a[0]++; a[1] += r.s >= 10; a[2] += r.s >= 30; a[3] += r.s >= 60; a[4] += r.s >= 180; a[8] += r.a; a[9] += r.s >= 120;
    const k = r.o + "|" + r.d.slice(0, 7); const sv = seen.get(k) || [new Set(), new Set(), new Set()]; seen.set(k, sv);
    [true, r.s >= 10, r.s >= 180].forEach((ok, i) => { if (ok && !sv[i].has(r.n)) { sv[i].add(r.n); a[5 + i]++; } });
  }
  return { source: "zoom_phone", period: label, cols: ["calls", "ge10", "ge30", "ge60", "ge180", "uniq", "uniq10", "uniq180", "answered", "ge120"], byOwnerDay: by };
}

// ───────────── 架電の記録（kinbot for MOCHICA の架電画面） ─────────────
// インサイドのコール・接続・担当者到達・アポ・ホットは、Zoom の通話秒数からの推定ではなく、
// 架電画面に記録した結果（mc_call_logs）を数える（2026-11-19 福井「ダッシュボードの数字を実際の架電結果に」）。
// 元に戻した記録（undone）は数えない。集計の中身は server/mcdashlog.js。
async function loadCallLogs(from, to) {
  const pool = dbPool();
  if (!pool) throw new Error("データベースにつながっていません");
  const has = (await pool.query(`SELECT to_regclass('public.mc_call_logs') AS t`)).rows[0]?.t;
  if (!has) return { empty: true, rows: [] };
  const rows = (await pool.query(
    `SELECT caller, lead_id, reach, outcome, hearing, to_char(created_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS day
       FROM mc_call_logs
      WHERE NOT undone AND biz = 'MOCHICA' AND created_at >= $1::timestamptz AND created_at < $2::timestamptz
      ORDER BY created_at`,
    [`${from}T00:00:00+09:00`, `${addDays(to, 1)}T00:00:00+09:00`])).rows;
  return { empty: false, rows };
}
// メール → 名前の候補（kinbot の利用者名・Zoom Phone の表示名）。名簿の人に結びつけるのに使う
async function emailNames() {
  const m = new Map();
  const add = (e, n) => { const k = String(e || "").toLowerCase(); if (!k || !n) return; const a = m.get(k) || []; if (!a.includes(n)) a.push(n); m.set(k, a); };
  const [users, zoomNames] = await Promise.all([listUsers().catch(() => []), zoomNameMap().catch(() => new Map())]);
  for (const u of users) add(u && u.email, u && u.name);
  for (const [e, n] of zoomNames) add(e, n);
  return m;
}

// ───────────── シフト ─────────────
export async function callbackShiftWindows(readSheet) {
  const [rows, types] = await Promise.all([
    readSheet(SHIFT_OWNER, SHIFT_SHEET_ID, "shifts!A1:C5000"),
    readSheet(SHIFT_OWNER, SHIFT_SHEET_ID, "shiftTypes!A1:F30"),
  ]);
  const minute = value => {
    const m = String(value || "").trim().match(/^(\d{1,2}):([0-5]\d)(?::00)?$/);
    return m && +m[1] <= 24 ? Number(m[1])*60 + Number(m[2]) : null;
  };
  const periods = new Map(types.slice(1).map(r => {
    const [start,end,bs,be] = r.slice(1,5).map(minute);
    const rest = r[3] || r[4];
    const windows = start == null || end == null || start >= end ? [] : rest ?
      (bs != null && be != null && start <= bs && bs <= be && be <= end ? [[start,bs],[be,end]] : []) : [[start,end]];
    return [String(r[0]).trim(),windows];
  }));
  const latest = new Map();
  for (const [name,day,type] of rows.slice(1)) {
    if (name && /^\d{4}-\d{2}-\d{2}$/.test(day)) latest.set(name+"|"+day,{name,day,type:String(type).trim()});
  }
  return [...latest.values()].flatMap(({name,day,type}) => (type==="off"?[]:periods.get(type)||[]).map(([start_min,end_min])=>({
    email:"shift:"+name,name,day,start_min,end_min
  })));
}
async function loadShifts(readSheet, asOf) {
  const [rows, types, sets] = await Promise.all([
    readSheet(SHIFT_OWNER, SHIFT_SHEET_ID, "shifts!A1:C5000"),
    readSheet(SHIFT_OWNER, SHIFT_SHEET_ID, "shiftTypes!A1:F30").catch(() => []),
    readSheet(SHIFT_OWNER, SHIFT_SHEET_ID, "settings!A1:B30").catch(() => []),
  ]);
  const min = (t) => { const m = String(t || "").match(/(\d+):(\d+)/); return m ? +m[1] * 60 + +m[2] : null; };
  //   spanByType：シフト種類の始まり・終わり・休憩（分）。「いまの時点で何時間働いたか」を出すのに使う（インターン生の進捗・server/mcintern.js）
  const hoursByType = {}, spanByType = {}; const missing = [];
  for (const r of (types || []).slice(1)) {
    const s = min(r[1]), e = min(r[2]), bs = min(r[3]), be = min(r[4]); if (!r[0] || s == null || e == null) continue;
    hoursByType[String(r[0]).trim()] = Math.round(((e - s) - (bs != null && be != null ? be - bs : 0)) / 6) / 10;
    spanByType[String(r[0]).trim()] = { s, e, bs: bs != null && be != null ? bs : null, be: bs != null && be != null ? be : null };
  }
  // 列の見出しはずれている（key＝名前・memberId＝日付・date＝シフト種類）
  const ms = monthStart(asOf).slice(0, 7); const shifts = {};
  for (const r of (rows || []).slice(1)) {
    const name = String(r[0] || "").trim(), day = String(r[1] || "").trim(), t = String(r[2] || "").trim();
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.slice(0, 7) !== ms) continue;
    (shifts[name] = shifts[name] || {})[day] = t;
    if (t !== "off" && !(t in hoursByType) && !missing.includes(t)) missing.push(t);
  }
  for (const t of missing) hoursByType[t] = 5;
  const apo = (sets || []).find((r) => /アポ目標時間/.test(String(r[0] || "")));
  return {
    source: "MOCHICAインターン用シフト データ（shifts シート）", hoursByType, spanByType,
    typeNote: missing.length ? `シフト種類 ${missing.join("・")} は shiftTypes に定義が無いため5時間とみなしています` : "シフト種類ごとの時間は shiftTypes シートから",
    apoTargetHours: num(apo && apo[1]) || 3, shifts,
  };
}

// ───────────── まとめ ─────────────
async function buildZoom(asOf, roster) {
  const mStart = monthStart(asOf), pmStart = addMonths(mStart, -1);
  const sources = {};
  let calls = null, callsPrev = null, pace = null;
  if (!zoomPhoneConfigured()) sources["Zoom Phone"] = { status: "ng", at: "", note: "Zoom Phone の接続設定がありません" };
  else {
    try {
      const cur = await zoomRows(mStart, asOf); const prev = await zoomRows(pmStart, addDays(mStart, -1));
      calls = aggregateCalls(cur, mStart.slice(0, 7)); callsPrev = aggregateCalls(prev, pmStart.slice(0, 7));
      // 実通話時間とコール間隔（前月と今月を1つにまとめる。画面が期間で切り出す）
      pace = { ...paceRows([...prev, ...cur]), source: "zoom_phone", period: `${pmStart.slice(0, 7)}〜${mStart.slice(0, 7)}`, breakMin: BREAK_MIN, rePressSec: RE_PRESS_SEC };
      const isN = roster.is.reduce((a, p) => a + Object.values(calls.byOwnerDay[p.zoom] || {}).reduce((s, v) => s + v[0], 0), 0);
      sources["Zoom Phone"] = { status: isN ? "ok" : "ng", at: new Date().toISOString(), note: isN ? `今月の発信 ${cur.length}件（インサイド8名 ${isN}件）・前月 ${prev.length}件` : `インサイド8名の発信が0件でした（全体 ${cur.length}件）。名前の対応を確認してください` };
    } catch (e) { sources["Zoom Phone"] = { status: "ng", at: new Date().toISOString(), note: "Zoom Phone を読めませんでした：" + e.message }; }
  }
  return { asOf, calls, callsPrev, pace, sources };
}

async function buildLog(pmStart, asOf, roster, sources) {
  // 架電の記録（インサイドの数字の正本）。読めなかったときは sources に残し、Zoom の推定で黙って埋めない
  let log = null;
  try {
    const { empty, rows } = await loadCallLogs(pmStart, asOf);
    if (empty) sources["架電記録"] = { status: "ng", at: new Date().toISOString(), note: "MOCHICA の架電画面の記録の表がまだありません（1件も記録されていません）" };
    else {
      const [names, people] = await Promise.all([emailNames(), loadPeople().catch(() => new Map())]);
      const tagged = rows.map((r) => ({ day: r.day, caller: (names.get(String(r.caller || "").toLowerCase()) || [])[0] || r.caller, who: whoOf(r.caller, roster.is, names, people),
        leadId: r.lead_id, reach: r.reach, outcome: r.outcome, hearing: r.hearing }));
      log = aggregateLogs(tagged, `${pmStart.slice(0, 7)}〜${asOf.slice(0, 7)}`);
      const isN = roster.is.reduce((a, p) => a + Object.values(log.byOwnerDay[p.zoom] || {}).reduce((s, v) => s + v[0], 0), 0);
      const un = Object.entries(log.unmatched).sort((x, y) => y[1] - x[1]);
      const unN = un.reduce((a, [, n]) => a + n, 0);
      // 記録が0件でも「読めなかった」わけではない。画面は記録の無い人・日を Zoom Phone からの推定で出すので、赤い帯にはせず注記で伝える（2026-11-23）
      sources["架電記録"] = { status: "ok", at: new Date().toISOString(),
        note: (isN ? `前月〜今日の記録 ${log.total}件（インサイド8名 ${isN}件）` : `インサイド8名の記録は0件でした（全体 ${log.total}件）。記録の無い人・日は Zoom Phone の通話からの推定で出しています`)
          + (unN ? `。名簿にない人の記録 ${unN}件は数えていません（${un.slice(0, 4).map(([k, n]) => `${k} ${n}件`).join("・")}${un.length > 4 ? "…" : ""}）` : "") };
    }
  } catch (e) { sources["架電記録"] = { status: "ng", at: new Date().toISOString(), note: "架電の記録を読めませんでした：" + e.message }; }
  return log;
}

async function buildShifts(readSheet, asOf, sources) {
  try {
    const shifts = await loadShifts(readSheet, asOf);
    const n = Object.values(shifts.shifts).reduce((a, s) => a + Object.keys(s).length, 0);
    sources["シフト"] = { status: n ? "ok" : "ng", at: new Date().toISOString(), note: n ? `今月のシフト ${n}件（${Object.keys(shifts.shifts).length}名）` : "今月のシフトが0件でした" };
    return shifts;
  } catch (e) { sources["シフト"] = { status: "ng", at: new Date().toISOString(), note: "シフト表を読めませんでした（福井さんの Google 連携）：" + e.message }; return null; }
}

async function buildSummary(asOf, deps, sfOwner) {
  const mStart = monthStart(asOf), pmStart = addMonths(mStart, -1);
  const sources = { SF: null, "架電記録": null, "シフト": null }, notes = [];
  const t0 = Date.now();
  // 別のデータ源の応答を待ってから読み始めると、そのぶん表示が遅れる。
  const [sfResult, log, shifts] = await Promise.all([
    (async () => {
      try {
        const owner = await sfOwner();
        const part = await loadSf(deps.sfQueryAll, owner, asOf);
        sources.SF = { status: part.n ? "ok" : "ng", at: new Date().toISOString(), note: part.n ? `新規商談 ${part.n}件・ステージ履歴 ${part.nHist}件` : "新規商談が0件でした（取り方を確認してください）" };
        return { owner, part };
      } catch (e) {
        const note = "SF を読めませんでした：" + e.message;
        sources.SF = { status: "ng", at: new Date().toISOString(), note };
        throw Object.assign(new Error(note), { sources: { SF: sources.SF } });
      }
    })(),
    buildLog(pmStart, asOf, deps.roster, sources),
    buildShifts(deps.readSheet, asOf, sources),
  ]);
  const { owner, part: sfPart } = sfResult;
  // THE MODEL の月別集計は読めなくてもダッシュボード全体は止めない（タブに「読めませんでした」と出す）
  const modelP = loadModel(deps.sfQueryAll, owner, asOf).catch((e) => { console.warn("[mcdash] THE MODEL の集計を読めませんでした:", e.message); return { error: e.message }; });
  let sfBase = ""; try { sfBase = String((await deps.sfInfo(owner))?.instanceUrl || "").replace(/\/+$/, ""); } catch {}
  const model = await modelP;
  notes.push("※ インサイドのコール・接続・担当者到達・アポ（記録）・ホットは、架電画面に記録した結果を数えています（元に戻した記録は除く）。記録の無い人・日だけ、Zoom Phone の通話からの推定（つながった＝10秒以上、担当者＝30秒以上、アポ＝SF のアポ獲得者）で埋め、インサイドの画面に「推定」と出します。");
  notes.push("※ ICP・MQL・ホットリスト・SQL は【デモ定義】。SFで定義が確定したら差し替える。商談設定・商談実施は SF の商談日（appointment__c）で判定。");
  notes.push("※ インサイドの計画はシフト表の勤務時間 × 1時間あたりの目標。アポは設定シートの「アポ目標時間」。");
  notes.push("※ インサイドのアポ数は SF の「アポ獲得者」（Internship_apo__c）が入力された案件のみ。入力率が低いと実態より少なく出ます。");
  return { asOf, fetchedAt: new Date().toISOString(), buildMs: Date.now() - t0, holidays: HOLIDAYS, staleBefore: addMonths(mStart, -3), roster: deps.roster,
    sf: sfPart.sf, detail: sfPart.detail, log, shifts, sources, notes, sfBase, model };
}

function cachedData(cache, asOf, refresh, build) {
  if (cache.asOf !== asOf) Object.assign(cache, { asOf, at: 0, data: null, building: null });
  if (cache.building) return cache.building;
  const age = Date.now() - cache.at;
  // 更新ボタンでも短時間に同じ集計が重ならないようにする。
  if (cache.data && age <= (refresh ? 30000 : 5 * 60000)) return cache.data;
  const pending = build().then(data => {
    const at = Date.now();
    const result = { ...data, cachedAt: new Date(at).toISOString() };
    // 日付をまたいで完了した集計で、新しい日付のキャッシュを上書きしない。
    if (cache.building === pending) Object.assign(cache, { at, data: result });
    return result;
  }).finally(() => { if (cache.building === pending) cache.building = null; });
  cache.building = pending;
  return pending;
}

export function registerMcDash(app, { sfQueryAll, sfOperator, sfActor, sfInfo, readSheet, mochicaSet, isAdmin }) {
  // 顧客リスト（MOCHICA を使っている会社）も同じ見られる人・同じ SF の読み手なので、ここで一緒に登録する（2026-11-30 福井さん）
  registerMcCust(app, { sfQueryAll, sfOperator, sfActor, sfInfo, mochicaSet, isAdmin });
  // CS管理（顧客リストの会社に、担当・フェーズ・タスク・要望を重ねる）も、見られる人が同じなのでここで登録する（2026-12-10 福井さん）
  //   架電（2026-12-14）は SF のオンボーディングを読み書きするので、SF の読み手も渡す
  registerMcCs(app, { mochicaSet, isAdmin, sfQueryAll, sfOperator, sfActor });
  const deps = { sfQueryAll, readSheet, sfInfo, roster: MCDASH_ROSTER };
  const zoomCache = {};
  const allowed = async (req) => !!req.user && (isAdmin(req) || (await mochicaSet().catch(() => new Set())).has(String(req.user).toLowerCase()));
  // 概要と Zoom を1つの控えにまとめる（2026-11-30）。期限切れでも古い控えをすぐ返し、裏で作り直す（server/mcswr.js）。
  //   作り直しで使う SF の読み手は、作り直しのきっかけになった人（今までと同じ）。
  let lastReq = null, lastRefresh = false;
  const full = swrCache({ key: "mcdash:data", label: "ダッシュボード", ttlMs: 5 * 60000,
    metaOf: (d) => ({ asOf: d.asOf }), isCurrent: (m) => m.asOf === todayJst(),
    build: async () => {
      const asOf = todayJst(), req = lastReq;
      const sfOwner = async () => (await sfOperator().catch(() => "")) || (await sfActor(req));
      const [data, zoomData] = await Promise.all([buildSummary(asOf, deps, sfOwner), cachedData(zoomCache, asOf, lastRefresh, () => buildZoom(asOf, deps.roster))]);
      const { calls, callsPrev, pace, sources: zoomSources } = zoomData;
      return { ...data, calls, callsPrev, pace, sources: { ...data.sources, ...zoomSources } };
    } });
  async function serveData(req, res, zoomOnly = false) {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "MOCHICA のメンバーだけが見られます" });
      const asOf = todayJst(), refresh = req.query.refresh === "1";
      res.set("cache-control", "no-store");
      if (zoomOnly) return res.json(await cachedData(zoomCache, asOf, refresh, () => buildZoom(asOf, deps.roster)));
      lastReq = req; lastRefresh = refresh;
      // includeZoom=0 の呼び出し元にも同じ中身（Zoom の項目つき）を返す。余分な項目は使われないだけ。
      return await sendCached(req, res, await full.get({ refresh, wait: req.query.wait === "1" }));
    } catch (e) {
      console.error("[mcdash]", e);
      res.status(502).json({ error: e.message || "ダッシュボードのデータを作れませんでした", sources: e.sources || null });
    }
  }
  app.get("/api/mcdash/data", (req, res) => serveData(req, res));
  app.get("/api/mcdash/zoom", (req, res) => serveData(req, res, true));
  // 架電分析（2026-11-23 福井さん）：Zoom Phone の発信×架電メモ。SF の Task を数千件読むので、同じ期間は10分ためる
  // MOCHICALL の記録のかけた人（メール）→ 表の人の名前（2026-11-30）。Zoom と結び付かなかった記録も、その人の行に数えるため。
  //   名簿のインサイドは名簿の名前（Zoom の発信の行と同じ）、それ以外は kinbot の名前（空白なし）にそろえる
  async function callerPersonFn() {
    const [names, people] = await Promise.all([emailNames(), loadPeople().catch(() => new Map())]);
    return async (email) => {
      const z = whoOf(email, MCDASH_ROSTER.is, names, people);
      const p = z && MCDASH_ROSTER.is.find((x) => x.zoom === z);
      return p ? p.name : nz((names.get(String(email || "").toLowerCase()) || [])[0] || email);
    };
  }
  const anaCache = new Map();   // "from|to" -> { at, data, building }
  app.get("/api/mcdash/callana", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "MOCHICA のメンバーだけが見られます" });
      const day = (v, d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : d);
      const from = day(req.query.from, "2026-09-01"), to = day(req.query.to, todayJst());
      if (from > to) return res.status(400).json({ error: "期間の始まりが終わりより後になっています" });
      const key = from + "|" + to;
      // 期間を変えるたびに増え続けないように。作り直し中のものは消さない（同じ期間を二重に作り直さないため）
      if (!anaCache.has(key) && anaCache.size >= 20) { const old = [...anaCache].find(([, v]) => !v.cache.busy()); if (old) anaCache.delete(old[0]); }
      // 期限切れでも古い控えをすぐ返し、裏で作り直す（2026-11-30。server/mcswr.js）。今日を含まない期間は中身が変わりにくいので6時間持つ。
      //   ただし、その期間の最後の日のうちに作った控えは、その日の夜の分が欠けているので古い扱いにする
      let c = anaCache.get(key);
      if (!c) {
        c = { req: null };
        c.cache = swrCache({ key: "mcdash:callana2:" + key, label: "インサイドの数 " + key, ttlMs: to >= todayJst() ? 10 * 60000 : 6 * 3600000,
          metaOf: (_, t0) => ({ builtDay: new Date(t0 + 9 * 3600000).toISOString().slice(0, 10) }), isCurrent: (m) => to >= todayJst() || (m.builtDay || "") > to,
          build: async () => loadCallAna({ db: dbPool(), sfQueryAll, roster: [...MCDASH_ROSTER.is, ...MCDASH_ROSTER.sales.map((p) => ({ name: p.name, zoom: p.key }))],
            members: await mochicaSet().catch(() => new Set()), callerPerson: await callerPersonFn(), sfOwner: async () => (await sfOperator().catch(() => "")) || (await sfActor(c.req)) }, { from, to }) });
        anaCache.set(key, c);
      }
      c.req = req;
      await sendCached(req, res, await c.cache.get({ refresh: req.query.refresh === "1", wait: req.query.wait === "1" }));
    } catch (e) {
      console.error("[mcdash] 架電分析", e);
      res.status(502).json({ error: "架電分析を作れませんでした：" + (e.message || e) });
    }
  });
}
export { loadModel as _loadModel, loadSf as _loadSf, aggregateCalls as _aggregateCalls, loadShifts as _loadShifts };   // 確かめ（dev）用
