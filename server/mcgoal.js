// MOCHICALL のデイリー目標と朝の通知（2026-12-01 福井さん「第3段：デイリー目標と朝の通知」）
//
// なぜ作ったか：
//   1時間17コール・間隔2分以内・今日の100件は決まっていたが、「今日の自分はコール何本・担当者何件・アポ何件を目指すのか」が
//   画面にも Chat にも出ておらず、インターン生は終わってからレポートで知るだけだった。
//   そこで、シフト表の今日の時間から1人ずつの目標を決め、架電の前（朝9:30）に本人とチームへ Google Chat で知らせる。
//   前日の実績と目標の比べも1行つける（昨日の自分と比べて今日の動きを決められるように）。
//
// 目標の決め方（数字を変えるときは管理者の画面か settings.mcGoal。ここに既定を集めておく）：
//   コール　　＝ シフトの時間（休憩を除く。シフト表の shiftTypes）× 1時間17本（mcpace.js の PACE.perHour）
//   担当者接続＝ コール × 接続率（直近30日の MOCHICALL のインターン生全員の「担当者と話せた ÷ コール」。決めたいときは設定で固定）
//   アポ　　　＝ シフトの時間 ÷ アポ1件あたりの時間（シフト表の settings「アポ目標時間」。ダッシュボードの計画と同じ。無ければ3時間）
//   今日の分　＝ 2026-12-09 から毎朝の切り出し（100〜200件）をやめ、かけるリストを上から順にかける形になったので、件数の目標は出さない
//               （2026-12-10 見直し。切り出しに戻すスイッチ MC_TODAY_CUT=1 のときだけ、前と同じく db.js の TODAY_N 件を出す）
//   数え方（実績）はレポート・見張りと同じ：取り消していない MOCHICALL の記録。間隔は mcpace.js の測り方
//
// 送る仕組み：見張り（mcwatch.js）の10分ごとの処理に乗せる（自動で回る処理を増やさない）。平日（祝日・休業日・年末年始を除く）の
//   9:30 を過ぎた最初の見回りで1回だけ。送った印は settings.mcGoalSent（再起動で重ねて届かない）。
//   本人へは1対1の Chat。チームへは、設定で選んだ Chat の通知先（chat_targets）へ。選んでいなければ見張りの送り先（管理者）へ。
//   DOC のデイリー目標（kincall・通知の種類 daily）とは混ぜない（2026-11-19 田中さん「DOC の毎日の報告に MOCHICA が入らないように」）。
// AI・有料の API は使わない。読むのは DB とシフト表（Google スプレッドシート。福井さんの Google 連携で読む＝無料）だけ。
import { getSettings, saveSettings, listMembers, listChatTargets, TODAY_N, TODAY_CUT } from "./db.js";
// 今日の分の件数の目標。切り出していない（ふだん）は null＝件数を出さず「かけるリストを上から順に」と書く
export const TODAY_GOAL = TODAY_CUT ? TODAY_N : null;
export const todayGoalText = (n) => (n ? `かけるリスト ${n}件をかけ切る` : "かけるリストを上から順にかける");
import { notifyTargets } from "./chat.js";
import { notifyPerson } from "./mcchat.js";
import { PACE, gapStats, hourStats } from "./mcpace.js";
import { _loadShifts } from "./mcdash.js";
import { foldPersonName, rosterHit } from "./mcname.js";
import { teamOf, teamLabel } from "./mcteam.js";
import { addWatchJob, sendWatch } from "./mcwatch.js";

export const GOAL_DEFAULT = {
  on: true,            // 朝の通知を送るか（画面の目標はいつも出す）
  personal: true,      // 本人に1対1で送るか
  at: 9 * 60 + 30,     // 送る時刻（日本時間・分。架電は10時から）
  perHour: null,       // 1時間のコール数（null＝PACE.perHour＝17）
  connRate: null,      // 担当者接続の率（null＝直近30日の実績）
  apoHours: null,      // アポ1件あたりのシフト時間（null＝シフト表の「アポ目標時間」）
  to: [],              // チームの知らせを送る Chat の通知先（chat_targets の id）。空なら見張りの送り先（管理者）へ
  eveningOn: false,    // 夕方の「今日の実績と目標の比べ」をチームへ送るか（自動で回る処理が増えるので、田中さんの許可が出るまで既定はオフ）
  eveningAt: 18 * 60 + 30,   // 夕方に送る時刻（日本時間・分。朝の at と同じ数え方）
};
const CONN_FALLBACK = 0.08;   // 直近30日に記録が無いときの接続率（立ち上げ直後の実績に近い値）
const CONN_DAYS = 30;

// ---- 日本時間の道具 ----
let _now = null;   // 試験だけで使う「いま」
const NOW = () => (_now ? new Date(_now) : new Date());
const J = (d = NOW()) => new Date(d.getTime() + 9 * 3600e3);
export const jstDay = (d = NOW()) => J(d).toISOString().slice(0, 10);
const dayStart = (day) => new Date(Date.parse(day + "T00:00:00Z") - 9 * 3600e3);
const addDay = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const WD = "日月火水木金土";
const md = (day) => { const d = new Date(day + "T00:00:00Z"); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WD[d.getUTCDay()]}）`; };
const r1 = (x) => Math.round(x * 10) / 10;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "—");

// 休みの日（土日・祝日・休業日・年末年始）。アポの日程調整（mccall.js bookOffDays）と同じ決まり
export function isOffDay(day, hol = {}, closed = []) {
  const wd = new Date(day + "T00:00:00Z").getUTCDay();
  return wd === 0 || wd === 6 || !!hol[day] || (closed || []).includes(day) || /-(12-(29|30|31)|01-0[1-3])$/.test(day);
}
// 前の営業日（月曜なら金曜。7日さかのぼっても無ければ空）
export function prevWorkDay(day, hol = {}, closed = []) {
  for (let i = 1; i <= 7; i++) { const d = addDay(day, -i); if (!isOffDay(d, hol, closed)) return d; }
  return "";
}

// 設定（数字の決め方）。画面・試験から読む
export async function goalCfg() {
  const st = await getSettings().catch(() => ({}));
  const g = { ...GOAL_DEFAULT, ...(st.mcGoal && typeof st.mcGoal === "object" ? st.mcGoal : {}) };
  g.to = Array.isArray(g.to) ? g.to.map(String).filter(Boolean).slice(0, 10) : [];
  return g;
}
// 1人ぶんの目標の数字（シフトの時間から）。hours が無い（シフトが無い）人は null
export function planNumbers(hours, { perHour, connRate, apoHours }) {
  if (!(hours > 0)) return null;
  const calls = Math.round(hours * perHour);
  return { hours: r1(hours), calls, person: Math.max(1, Math.round(calls * connRate)), apo: r1(hours / apoHours), today: TODAY_GOAL };
}

// シフト表の名前 → この人か（名簿の行・kinbot の名前のどちらかで当たれば）。同じ名前に2人当たるときは決めつけない（呼ぶ側で1人だけのものを使う）
const shiftHits = (shiftName, p) => {
  const f = foldPersonName(shiftName); if (!f) return false;
  if (f === foldPersonName(p.name)) return true;
  if (p.row && (rosterHit(shiftName, [p.row]) || f === foldPersonName(p.row.name))) return true;
  return false;
};
// シフト表（月ごとに10分持つ）
const _shiftMemo = new Map();
async function shiftsOf(readSheet, day) {
  const k = day.slice(0, 7); const m = _shiftMemo.get(k);
  if (m && Date.now() - m.at < 10 * 60e3) return m.v;
  const v = _loadShifts(readSheet, day); _shiftMemo.set(k, { at: Date.now(), v });
  v.catch(() => _shiftMemo.delete(k));
  return v;
}
// その日の、その人のシフト（種類と時間）。見つからなければ null
export function shiftOfDay(sh, people, p, day) {
  if (!sh || !sh.shifts) return null;
  for (const [name, byDay] of Object.entries(sh.shifts)) {
    if (!byDay || !(day in byDay)) continue;
    if (!shiftHits(name, p)) continue;
    if (people.filter((o) => shiftHits(name, o)).length !== 1) continue;   // 2人に当たる名前（同じ名字など）は使わない
    const type = byDay[day]; if (type === "off") return { type, hours: 0, name };
    return { type, hours: Number(sh.hoursByType[type]) || 0, name };
  }
  return null;
}

// 期間（from〜to）の、だれが・どの日に・どのシフトで入っているか（インターン生の進捗・server/mcintern.js が使う）。
//   planDay を日の数だけ呼ぶと、名前の照合と接続率を毎日ぶんやり直して重いので、月に1回だけ名前を当ててから日を並べる。
//   決まり（休憩を除いた時間 × 1時間の本数・アポ1件あたりの時間・同じ名前に2人当たるときは使わない）は planDay と同じ
export async function shiftRange(from, to) {
  const cfg = await goalCfg();
  const people = (await C.people()).filter((p) => p.email);
  const by = new Map(people.map((p) => [p.email, {}]));
  let shErr = "", apoTarget = 0;
  const months = []; for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDay(m + "-28", 5).slice(0, 7)) months.push(m);
  for (const m of months) {
    let sh; try { sh = await shiftsOf(C.readSheet, m + "-01"); } catch (e) { shErr = `シフト表を読めませんでした（${String(e.message).slice(0, 80)}）`; continue; }
    apoTarget = sh.apoTargetHours || apoTarget;
    for (const [name, byDay] of Object.entries(sh.shifts || {})) {
      const hit = people.filter((p) => shiftHits(name, p)); if (hit.length !== 1) continue;
      const mine = by.get(hit[0].email);
      for (const [day, type] of Object.entries(byDay || {})) if (day >= from && day <= to && !(day in mine))
        mine[day] = { type, hours: type === "off" ? 0 : Number(sh.hoursByType[type]) || 0, span: (sh.spanByType || {})[type] || null };
    }
  }
  const rule = { perHour: Number(cfg.perHour) > 0 ? Number(cfg.perHour) : PACE.perHour, apoHours: Number(cfg.apoHours) > 0 ? Number(cfg.apoHours) : apoTarget || 3 };
  return { people, by, rule, shErr };
}

let C = null;   // mccall.js から渡される道具（P・people・readSheet・gapSql・jpHolidays・nameMap）

// 直近30日の接続率（インターン生の記録だけ。管理者の試しがけを混ぜない）
let _connMemo = null;
async function connRate(emails) {
  if (_connMemo && Date.now() - _connMemo.at < 30 * 60e3 && _connMemo.key === emails.join(",")) return _connMemo.v;
  const r = (await C.P().query(`SELECT count(*)::int AS calls, count(*) FILTER (WHERE reach='person')::int AS person FROM mc_call_logs
    WHERE NOT undone AND created_at >= now() - make_interval(days => $2::int) AND lower(caller) = ANY($1::text[])`, [emails, CONN_DAYS])).rows[0];
  const v = { rate: r.calls >= 200 ? r.person / r.calls : CONN_FALLBACK, calls: r.calls, person: r.person, from: r.calls >= 200 ? "実績" : "既定" };
  _connMemo = { at: Date.now(), key: emails.join(","), v };
  return v;
}

// その日の実績（人ごと）：コール・担当者と話せた・アポ・1時間あたり・間隔2分以内
export async function actualOf(day, emails) {
  const from = dayStart(day), to = dayStart(addDay(day, 1));
  const rows = (await C.P().query(`SELECT lower(caller) AS u, count(*)::int AS calls, count(*) FILTER (WHERE reach='person')::int AS person, count(*) FILTER (WHERE outcome='apo')::int AS apo
    FROM mc_call_logs WHERE NOT undone AND created_at >= $1 AND created_at < $2 AND lower(caller) = ANY($3::text[]) GROUP BY 1`, [from, to, emails])).rows;
  const cells = (await C.P().query(`SELECT lower(caller) AS u, EXTRACT(HOUR FROM created_at AT TIME ZONE 'Asia/Tokyo')::int AS h, count(*)::int AS n
    FROM mc_call_logs WHERE NOT undone AND created_at >= $1 AND created_at < $2 AND lower(caller) = ANY($3::text[]) GROUP BY 1,2`, [from, to, emails])).rows;
  const gaps = (await C.P().query(`SELECT lower(caller) AS u, array_agg(round(gap)::int) FILTER (WHERE gap IS NOT NULL) AS g
    FROM (${C.gapSql("NOT g.undone AND g.created_at >= $1 AND g.created_at < $2")}) x WHERE lower(caller) = ANY($3::text[]) GROUP BY 1`, [from, to, emails])).rows;
  const out = new Map();
  for (const r of rows) out.set(r.u, { calls: r.calls, person: r.person, apo: r.apo });
  for (const e of emails) if (!out.has(e)) out.set(e, { calls: 0, person: 0, apo: 0 });
  const byU = new Map(); for (const c of cells) { if (!byU.has(c.u)) byU.set(c.u, []); byU.get(c.u).push({ day, h: c.h, n: c.n }); }
  for (const [u, cs] of byU) { const h = hourStats(cs); Object.assign(out.get(u) || {}, { perHour: h.perHour, hours: h.hours }); }
  for (const g of gaps) { const s = gapStats(g.g || []); const o = out.get(g.u); if (o) o.gap = { n: s.n, ok: s.ok, med: s.med }; }
  return out;
}

// その日の全員の目標（と、あれば実績）。people は mccall.js の internRoster と同じ人（メールのある人だけ）
export async function planDay(day, { withActual = false } = {}) {
  const cfg = await goalCfg();
  const people = (await C.people()).filter((p) => p.email);
  const emails = people.map((p) => p.email);
  const conn = cfg.connRate != null && Number(cfg.connRate) > 0 ? { rate: Number(cfg.connRate), from: "設定" } : await connRate(emails);
  let sh = null, shErr = "";
  try { sh = await shiftsOf(C.readSheet, day); } catch (e) { shErr = `シフト表を読めませんでした（${String(e.message).slice(0, 80)}）`; }
  const apoHours = Number(cfg.apoHours) > 0 ? Number(cfg.apoHours) : (sh && sh.apoTargetHours) || 3;
  const rule = { perHour: Number(cfg.perHour) > 0 ? Number(cfg.perHour) : PACE.perHour, connRate: conn.rate, apoHours };
  const members = await listMembers().catch(() => []);
  const act = withActual ? await actualOf(day, emails) : null;
  const rows = people.map((p) => {
    const s = shiftOfDay(sh, people, p, day);
    const team = teamOf({ email: p.email, name: p.name }, members) || "";
    return { email: p.email, name: p.name, team, teamLabel: team ? teamLabel(team) : "チームなし", shift: s, goal: s ? planNumbers(s.hours, rule) : null, actual: act ? act.get(p.email) : null };
  });
  return { day, rule: { ...rule, connFrom: conn.from, gapSec: PACE.gapSec, todayN: TODAY_GOAL }, shErr, rows };
}

// 1行の「目標と実績」（昨日の比べに使う）
const vs = (a, g) => (g ? `${a}/${g}` : `${a}`);
export function compareLine(a, g) {
  if (!a || !(a.calls > 0)) return g ? "記録なし" : "シフトなし・記録なし";
  const parts = [`コール ${vs(a.calls, g && g.calls)}${g ? `（${pct(a.calls, g.calls)}）` : ""}`, `担当者 ${vs(a.person, g && g.person)}`, `アポ ${vs(a.apo, g && g.apo)}`];
  if (a.perHour != null) parts.push(`1時間 ${a.perHour}本`);
  if (a.gap && a.gap.n) parts.push(`${Math.round(PACE.gapSec / 60)}分以内 ${pct(a.gap.ok, a.gap.n)}`);
  return parts.join("・");
}

// 朝の知らせの本文（本人あて・チームあて）。today・prev は planDay の答え（prev は実績つき）
export function personText(row, prevRow, today, prev) {
  const g = row.goal; const R = today.rule;
  const lines = [`☀️ *今日の目標（${md(today.day)}）* ${row.name}さん`];
  if (!g) lines.push(row.shift && row.shift.type === "off" ? "今日はシフトがお休みです。" : "シフト表に今日の行が見つかりませんでした（出勤なら管理者に伝えてください）。");
  else {
    lines.push(`シフト ${g.hours}時間（${row.shift.type}）`,
      `・コール ${g.calls}本（1時間${R.perHour}本・間隔${Math.round(R.gapSec / 60)}分以内）`,
      `・担当者と話す ${g.person}件（接続率 ${(R.connRate * 100).toFixed(1)}%${R.connFrom === "実績" ? "・直近30日" : ""}）`,
      `・アポ ${g.apo}件（${R.apoHours}時間に1件）`,
      `・${todayGoalText(g.today)}`);
  }
  if (prev && prevRow) lines.push(`前日（${md(prev.day)}）：${compareLine(prevRow.actual, prevRow.goal)}`);
  return lines.join("\n");
}
export function teamText(today, prev) {
  const prevBy = new Map(((prev && prev.rows) || []).map((r) => [r.email, r]));
  const on = today.rows.filter((r) => r.goal);
  const sum = (arr, f) => arr.reduce((a, r) => a + (r.goal ? r.goal[f] : 0), 0);
  const R = today.rule;
  const lines = [`☀️ *MOCHICALL 今日の目標（${md(today.day)}）* 出勤 ${on.length}人・シフト ${r1(sum(on, "hours"))}時間`,
    `合計：コール ${sum(on, "calls")}・担当者 ${sum(on, "person")}・アポ ${r1(sum(on, "apo"))}（1時間${R.perHour}本・接続率 ${(R.connRate * 100).toFixed(1)}%・${R.apoHours}時間に1アポ${R.todayN ? `・かけるリスト ${R.todayN}件` : "・かけるリストを上から順に"}）`];
  const teams = new Map(); for (const r of today.rows) { const k = r.teamLabel; if (!teams.has(k)) teams.set(k, []); teams.get(k).push(r); }
  for (const [k, arr] of [...teams].sort((a, b) => (a[0] === "チームなし") - (b[0] === "チームなし") || a[0].localeCompare(b[0], "ja"))) {
    const w = arr.filter((r) => r.goal); if (!w.length) continue;
    lines.push(`*${k}*（${w.length}人）`);
    for (const r of w) { const p = prevBy.get(r.email);
      lines.push(`・${r.name} ${r.goal.hours}h：コール ${r.goal.calls}・担当者 ${r.goal.person}・アポ ${r.goal.apo}${p ? `｜前日 ${compareLine(p.actual, p.goal)}` : ""}`); }
  }
  const none = today.rows.filter((r) => !r.shift).map((r) => r.name);
  if (none.length) lines.push(`シフト表に今日の行が無い人：${none.join("・")}`);
  if (today.shErr) lines.push(`⚠️ ${today.shErr}。目標を出せませんでした`);
  if (prev) lines.push(`前日＝${md(prev.day)}（数え方はレポートと同じ）`);
  return lines.join("\n");
}

// 夕方の知らせの本文（チームあてだけ・本人には送らない）。today は planDay(day,{withActual:true}) の答え。
//   なぜ1人1行か：チームの Chat で「今日だれがどこまで進んだか」をひと目で比べられるようにするため。休みの人（目標なし）は出さない。
const EVENING_MAX = 21 * 60;   // 夜遅くに再起動しても、翌朝までに古い知らせが届かないように（この時刻を過ぎたら送らない）
export function eveningText(today) {
  const on = today.rows.filter((r) => r.goal);
  const z = { calls: 0, person: 0, apo: 0 };
  const lines = [`🌆 *MOCHICALL 今日の実績と目標（${md(today.day)}）* 出勤 ${on.length}人`];
  const tot = { a: { ...z }, g: { ...z } };
  const teams = new Map(); for (const r of on) { const k = r.teamLabel; if (!teams.has(k)) teams.set(k, []); teams.get(k).push(r); }
  for (const [k, arr] of [...teams].sort((a, b) => (a[0] === "チームなし") - (b[0] === "チームなし") || a[0].localeCompare(b[0], "ja"))) {
    lines.push(`*${k}*（${arr.length}人）`);
    for (const r of arr) {
      const a = { ...z, ...(r.actual || {}) }, g = r.goal;
      for (const f of Object.keys(z)) { tot.a[f] += a[f] || 0; tot.g[f] += g[f] || 0; }
      lines.push(`・${r.name}　コール ${a.calls}/${g.calls}（${pct(a.calls, g.calls)}）　接続 ${a.person}/${g.person}　アポ ${a.apo}/${r1(g.apo)}`);
    }
  }
  if (on.length) lines.push(`合計　コール ${tot.a.calls}/${tot.g.calls}（${pct(tot.a.calls, tot.g.calls)}）　接続 ${tot.a.person}/${tot.g.person}　アポ ${tot.a.apo}/${r1(tot.g.apo)}`);
  else lines.push("今日はシフトの入っている人がいません。");
  if (today.shErr) lines.push(`⚠️ ${today.shErr}。目標を出せませんでした`);
  lines.push("（接続＝担当者と話せた件数。数え方はレポートと同じ）");
  return lines.join("\n");
}
export async function eveningBuild(day = jstDay()) {
  const today = await planDay(day, { withActual: true });
  return { day, today, team: eveningText(today) };
}
export async function eveningSend(day = jstDay()) {
  const cfg = await goalCfg();
  const b = await eveningBuild(day);
  const team = await sendTeam(cfg, b.team);
  console.log(`[mc-goal] ${day} 夕方の目標比べ：チーム ${team.ok ? "送った" : "送れなかった"}`);
  return { day, team };
}
// 見張りの10分ごとから呼ぶ：オンで、平日の送る時刻を過ぎていて、今日まだ送っていなければ1回だけ送る
export async function checkEvening({ now = NOW() } = {}) {
  const cfg = await goalCfg(); if (!cfg.eveningOn || !C) return false;
  const j = J(now); const min = j.getUTCHours() * 60 + j.getUTCMinutes();
  if (min < cfg.eveningAt || min >= EVENING_MAX) return false;
  const day = jstDay(now);
  const st = await getSettings().catch(() => ({}));
  if (isOffDay(day, C.jpHolidays || {}, Array.isArray(st.closedDays) ? st.closedDays : [])) return false;
  if (st.mcGoalEveningSent === day) return false;
  await saveSettings({ mcGoalEveningSent: day }).catch(() => {});   // 先に印を付ける（失敗しても10分ごとに送り直さない）
  await eveningSend(day);
  return true;
}

// 朝の知らせを作る（送らない）。画面の下見と、送る処理の両方で使う
export async function morningBuild(day = jstDay()) {
  const st = await getSettings().catch(() => ({}));
  const hol = (C && C.jpHolidays) || {}; const closed = Array.isArray(st.closedDays) ? st.closedDays : [];
  const today = await planDay(day);
  const pd = prevWorkDay(day, hol, closed);
  const prev = pd ? await planDay(pd, { withActual: true }) : null;
  const prevBy = new Map(((prev && prev.rows) || []).map((r) => [r.email, r]));
  const people = today.rows.map((r) => ({ email: r.email, name: r.name, send: !!r.goal, text: personText(r, prevBy.get(r.email), today, prev) }));
  return { day, prevDay: pd, today, prev, people, team: teamText(today, prev) };
}

// チームあての送り先：選んだ Chat の通知先。無ければ見張りの送り先（管理者）へ1対1で
async function sendTeam(cfg, text) {
  if (cfg.to.length) { const r = await notifyTargets(text, cfg.to).catch((e) => ({ ok: false, reason: e.message })); return { ok: !!r.ok, where: "chat", n: r.sent || 0 }; }
  return { ok: await sendWatch("goal", text).catch(() => false), where: "admin" };
}
let _notify = notifyPerson;
const _log = [];
export async function morningSend(day = jstDay(), { onlyTo = "" } = {}) {
  const cfg = await goalCfg();
  const b = await morningBuild(day);
  const res = { day, people: [], team: null };
  if (onlyTo) {   // 試し：自分にだけ（チームの分と、自分の分か最初の人の分）
    const mine = b.people.find((p) => p.email === onlyTo) || b.people.find((p) => p.send) || null;
    const ra = await _notify(onlyTo, b.team).catch((e) => ({ ok: false, reason: e.message }));
    const rb = mine ? await _notify(onlyTo, `（試し：${mine.name}さんに届く文）\n${mine.text}`).catch((e) => ({ ok: false, reason: e.message })) : { ok: true };
    return { ...res, test: true, ok: !!(ra.ok && rb.ok), reason: ra.reason || rb.reason || "" };
  }
  if (cfg.personal) for (const p of b.people.filter((x) => x.send)) {
    const r = await _notify(p.email, p.text).catch((e) => ({ ok: false, reason: e.message }));
    res.people.push({ email: p.email, ok: !!r.ok, reason: r.ok ? "" : r.reason || "" });
  }
  res.team = await sendTeam(cfg, b.team);
  _log.unshift({ at: new Date().toISOString(), day, sent: res.people.filter((x) => x.ok).length, failed: res.people.filter((x) => !x.ok).map((x) => `${x.email}：${x.reason}`).slice(0, 10), team: res.team });
  _log.length = Math.min(_log.length, 10);
  const bad = res.people.filter((x) => !x.ok);
  console.log(`[mc-goal] ${day} 朝の目標：本人 ${res.people.length - bad.length}/${res.people.length}人・チーム ${res.team.ok ? "送った" : "送れなかった"}${bad.length ? `（送れなかった人は kinbot の Chat アプリに話しかけていない見込み：${bad.map((x) => x.email).join(", ")}）` : ""}`);
  return res;
}
// 見張りの10分ごとから呼ぶ：平日の送る時刻を過ぎていて、今日まだ送っていなければ送る（お昼を過ぎたら送らない＝遅れて朝の知らせが届かないように）
export async function checkMorning({ now = NOW() } = {}) {
  const cfg = await goalCfg(); if (!cfg.on || !C) return false;
  const j = J(now); const min = j.getUTCHours() * 60 + j.getUTCMinutes();
  if (min < cfg.at || min >= 12 * 60) return false;
  const day = jstDay(now);
  const st = await getSettings().catch(() => ({}));
  if (isOffDay(day, C.jpHolidays || {}, Array.isArray(st.closedDays) ? st.closedDays : [])) return false;
  if (st.mcGoalSent === day) return false;
  await saveSettings({ mcGoalSent: day }).catch(() => {});   // 先に印を付ける（失敗しても10分ごとに送り直さない）
  await morningSend(day);
  return true;
}

// 架電画面の上の「今日の数字」に添える自分の目標（10分持つ）
let _dayMemo = { key: "", at: 0, v: null };
export async function goalOf(email) {
  if (!C) return null;
  const day = jstDay(); const e = String(email || "").toLowerCase();
  if (_dayMemo.key !== day || Date.now() - _dayMemo.at > 10 * 60e3) {
    const v = await planDay(day).catch(() => null); if (!v) return null;
    _dayMemo = { key: day, at: Date.now(), v };
  }
  const r = _dayMemo.v.rows.find((x) => x.email === e);
  return r && r.goal ? { ...r.goal, shift: r.shift ? r.shift.type : "", rule: _dayMemo.v.rule } : null;
}

// ---- 画面（API） ----
export function registerMcGoal(app, ctx) {
  C = ctx;
  const { adminOnly, guard, isAdmin, me } = ctx;
  addWatchJob("朝の目標", () => checkMorning());
  addWatchJob("夕方の目標比べ", () => checkEvening());   // 既定はオフ（eveningOn）。新しい setInterval は作らず、見張りの10分ごとに乗る
  // 今日（day）の目標と実績。インターン生は自分の行だけ、管理者は全員と設定・送った記録
  app.get("/api/mccall/goal", guard(async (req, res) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || "")) ? String(req.query.day) : jstDay();
    const v = await planDay(day, { withActual: true });
    const adm = !!isAdmin(req);
    if (!adm) v.rows = v.rows.filter((r) => r.email === me(req));
    const out = { ok: true, admin: adm, ...v };
    if (adm) {
      out.cfg = await goalCfg(); out.log = _log.slice(0, 10);
      out.targets = (await listChatTargets({ onlyActive: true }).catch(() => [])).map((t) => ({ id: String(t.id), name: t.name || String(t.id) }));
      out.sent = (await getSettings().catch(() => ({}))).mcGoalSent || "";
    }
    res.json(out);
  }));
  // 管理者：数字の決め方・送り先を変える（空にすると既定に戻す）
  app.post("/api/mccall/goal/config", adminOnly(async (req, res) => {
    const b = req.body || {}; const cur = await goalCfg(); const n = (v, lo, hi) => (v === "" || v == null ? null : Number.isFinite(+v) && +v >= lo && +v <= hi ? +v : undefined);
    const next = { ...cur };
    if ("on" in b) next.on = !!b.on;
    if ("personal" in b) next.personal = !!b.personal;
    if ("at" in b) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(b.at || "")); if (!m || +m[1] > 11) return res.status(400).json({ error: "送る時刻は 6:00〜11:59 の「時:分」で入れてください（架電の前に届くように）" }); next.at = +m[1] * 60 + +m[2]; if (next.at < 360) return res.status(400).json({ error: "送る時刻は 6:00 より後にしてください" }); }
    for (const [k, lo, hi, msg] of [["perHour", 1, 60, "1時間のコール数は 1〜60 で"], ["connRate", 0.001, 0.9, "接続率は 0.1%〜90% で"], ["apoHours", 0.5, 40, "アポ1件あたりの時間は 0.5〜40 時間で"]]) {
      if (!(k in b)) continue; const v = n(k === "connRate" && b[k] !== "" && b[k] != null ? +b[k] / 100 : b[k], lo, hi);
      if (v === undefined) return res.status(400).json({ error: `${msg}入れてください（空にすると既定に戻ります）` }); next[k] = v;
    }
    if ("eveningOn" in b) next.eveningOn = !!b.eveningOn;
    if ("eveningAt" in b) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(b.eveningAt || "")); const t = m ? +m[1] * 60 + +m[2] : -1; if (t < 15 * 60 || t >= 21 * 60) return res.status(400).json({ error: "夕方に送る時刻は 15:00〜20:59 の「時:分」で入れてください" }); next.eveningAt = t; }
    if ("to" in b) next.to = (Array.isArray(b.to) ? b.to : []).map(String).filter(Boolean).slice(0, 10);
    await saveSettings({ mcGoal: next });
    _dayMemo = { key: "", at: 0, v: null }; _connMemo = null;
    console.log(`[mc-goal] 設定を変えた ${JSON.stringify(next)} by ${me(req)}`);
    res.json({ ok: true, cfg: next });
  }));
  // 管理者：朝の知らせの下見（send="me" で自分にだけ試しに送る。みんなに送り直すのは send="all"＝今日の印も付ける）
  app.post("/api/mccall/goal/send", adminOnly(async (req, res) => {
    const b = req.body || {}; const day = jstDay();
    if (b.send === "me") return res.json({ ok: true, ...(await morningSend(day, { onlyTo: me(req) })) });
    if (b.send === "all") { await saveSettings({ mcGoalSent: day }).catch(() => {}); return res.json({ ok: true, ...(await morningSend(day)) }); }
    const v = await morningBuild(day);
    res.json({ ok: true, day: v.day, prevDay: v.prevDay, team: v.team, people: v.people });
  }));
  // 管理者：夕方の知らせの下見（送らない・印も付けない）
  app.get("/api/mccall/goal/evening-preview", adminOnly(async (req, res) => {
    const v = await eveningBuild(jstDay());
    res.json({ ok: true, day: v.day, team: v.team });
  }));
}

// 試験だけで使う
export const _test = {
  setCtx(c) { C = c; _dayMemo = { key: "", at: 0, v: null }; _connMemo = null; _shiftMemo.clear(); },
  setNotify(fn) { _notify = fn; },
  setNow(d) { _now = d ? new Date(d).getTime() : null; },
  // シフト表の代わり（月 "YYYY-MM" → loadShifts と同じ形）。本物の Google スプレッドシートは読まない
  setShifts(month, v) { _shiftMemo.set(month, { at: Date.now() + 365 * 86400e3, v: Promise.resolve(v) }); _dayMemo = { key: "", at: 0, v: null }; },
  clearMemo() { _dayMemo = { key: "", at: 0, v: null }; _connMemo = null; },
};
