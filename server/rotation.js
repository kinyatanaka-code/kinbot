// ───────────────────────────────────────────────────────────
// クローザーの自動割り振り（ローテーション）
//
// 順番は closer_rotation の sort_order（例：植野1 → 田中2 → 江田3 → 森田4）。
// 次に回ってくる人は settings.apoRotationNextOrder に保存され、日付が変わっても
// 前日の続きから始まる。
//
// 割り振りの規則（GAS版の仕様をそのまま踏襲）
//   1. 「代打で飛ばされた人（priority）」がいれば、その人を最優先で試す
//   2. それ以外は、次に回ってくる人から順番に試す
//   3. 商談の時間帯にカレンダーが埋まっていたら飛ばして次の人へ（＝代打）
//      飛ばされた人には priority を立て、次のアポで最優先に戻す
//   4. 代打も順番に回るので、特定の人に偏らない
//   5. 「予備」に印を付けた人（チームリーダー等）は通常の順番に入らず、
//      通常メンバー全員が埋まっているときだけ回る。予備が複数いる場合は、
//      所属チームのアポ累計が少ない側を先に試す。
//   6. 全員埋まっていたら未割り当てのまま残す（画面で手動対応）
// ───────────────────────────────────────────────────────────
import { isNoMeetingTitle, isReschedResetTitle } from "./apotitle.js";
import { freeBusy, isSlotFree, listCalendarEvents } from "./google.js";
import {
  getSettings, saveSettings,
  listClosers, markCloserAssigned, markCloserSkipped,
  countAssignedOnDate, countDistributedOnDate, logAssign, clearCloserPriority,
  listTeams, syncTeamsFromClosers, markTeamAssigned, markTeamsSkipped, clearTeamPriority, setTeamNext,
  teamAssignStats, closerAssignStats, suspendedNow, eligibleDays, listSuspensions, countDistributedBetween,
} from "./db.js";

// JSTの「YYYY-MM-DD」
function jstDate(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function getRotationConfig() {
  const s = (await getSettings().catch(() => ({}))) || {};
  return {
    // 自動割り振りのON/OFF（既定OFF）
    autoAssign: s.apoRotationAuto === true,
    // 15分おきの自動スキャンのON/OFF（既定OFF）
    autoScan: s.apoAutoScan === true,
    // 商談の前後に確保したい余白（分）。移動や準備の時間。
    bufferMin: Number.isFinite(+s.apoRotationBufferMin) ? Math.max(0, +s.apoRotationBufferMin) : 0,
    // 次に回ってくる人の sort_order（事業ごとに別で持つ）
    nextOrder: Number.isFinite(+s.apoRotationNextOrder) ? +s.apoRotationNextOrder : 1,
    nextOrderByBiz: (s.apoRotationNextByBiz && typeof s.apoRotationNextByBiz === "object") ? s.apoRotationNextByBiz : {},
    // 1回のスキャンで自動割り振りする上限（暴走時の保険）
    maxPerRun: Number.isFinite(+s.apoRotationMaxPerRun) ? Math.max(1, +s.apoRotationMaxPerRun) : 30,
    // 自動スキャンの間隔（秒）。短くすると反映が速いが、Googleへの問い合わせが増える。
    scanIntervalSec: Number.isFinite(+s.apoScanIntervalSec)
      ? Math.min(900, Math.max(30, +s.apoScanIntervalSec)) : 60,
    // チーム単位の均等化
    //   off     … チームを見ない（個人のローテーションだけ）
    //   total   … チームの合計件数が少ないチームを優先
    //   perHead … 1人あたりの件数が少ないチームを優先
    //   perDay  … 稼働1日あたりの件数が少ないチームを優先（停止期間を分母から除く）
    //             停止していた人・チームを、あとから優先して埋め合わせないのでこれが公平。
    teamBalance: ["off", "total", "perHead", "perDay"].includes(s.apoTeamBalance) ? s.apoTeamBalance : "off",
    // その日の件数を平らにする（既定ON）。
    // 少ない人から順に試すので、1日の終わりに件数がほぼ同じになる。
    dayBalance: s.apoDayBalance !== false,
    // 稼働日を数える起点（未設定なら90日前から）
    fairnessStart: /^\d{4}-\d{2}-\d{2}$/.test(String(s.apoFairnessStart || "")) ? String(s.apoFairnessStart) : "",
    // 均等化を判断する期間（month=当月・all=通算）
    //   2month＝先月と今月（2026-12-07 田中さん「その月でリセットするのではなく、前月の差も鑑みて均等になるように」）
    balanceWindow: ["all", "2month"].includes(s.apoBalanceWindow) ? s.apoBalanceWindow : "month",
  };
}

// 均等化に使う期間（JSTの当月、または通算=null）
export function balanceRange(window, fairnessStart = "") {
  if (window === "all") {
    // 通算のときは「稼働日を数える起点」から今日までを見る。
    // 未設定なら90日前から（SQL側の既定と揃える）。
    const to = new Date(Date.now() + 9 * 3600 * 1000);
    const toStr = new Date(to.getTime() + 86400000).toISOString().slice(0, 10);
    if (fairnessStart) return { from: fairnessStart, to: toStr, label: `${fairnessStart}以降` };
    const from = new Date(to.getTime() - 90 * 86400000).toISOString().slice(0, 10);
    return { from, to: toStr, label: "直近90日" };
  }
  const nowJst = new Date(Date.now() + 9 * 3600 * 1000);
  const y = nowJst.getUTCFullYear(), m = nowJst.getUTCMonth();
  //   先月と今月：先月1日から数える。月が変わっても、先月に残った差を今月の割り振りで埋め合わせる（毎月1日に0へ戻さない）。
  //   1件あたりは「件数÷稼働日」で比べるので、先月の分が足されても人ごとの比べ方は変わらない
  if (window === "2month") {
    const f2 = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0) - 9 * 3600 * 1000);
    const t2 = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0) - 9 * 3600 * 1000);
    const pm = new Date(Date.UTC(y, m - 1, 1));
    return { from: f2.toISOString(), to: t2.toISOString(), label: `${pm.getUTCMonth() + 1}月と${m + 1}月` };
  }
  const from = new Date(Date.UTC(y, m, 1, 0, 0, 0) - 9 * 3600 * 1000);
  const to = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0) - 9 * 3600 * 1000);
  return { from: from.toISOString(), to: to.toISOString(), label: `${y}年${m + 1}月` };
}

// その事業で次に回ってくる人の順番。事業を指定しない場合は全体の値を使う。
export function nextOrderFor(cfg, business) {
  const b = String(business || "").trim();
  if (b && Number.isFinite(+cfg.nextOrderByBiz[b])) return +cfg.nextOrderByBiz[b];
  return cfg.nextOrder;
}
async function saveNextOrder(cfg, business, order) {
  const b = String(business || "").trim();
  if (b) {
    const map = { ...cfg.nextOrderByBiz, [b]: order };
    await saveSettings({ apoRotationNextByBiz: map });
  } else {
    await saveSettings({ apoRotationNextOrder: order });
  }
}

export function teamOf(closer) {
  return String((closer && closer.team) || "").trim() || "未設定";
}

// チームの「配りたい度合い」を数値にする。小さいほど優先。
export function teamScore(stat, mode) {
  if (!stat) return 0;
  if (mode === "perDay") {
    // 稼働人日で割る。停止していた期間は分母に入っていないので、
    // 停止で件数が少なくなっただけのチームが優先されることはない。
    const d = stat.personDays || 0;
    return d ? stat.count / d : Number.POSITIVE_INFINITY;
  }
  if (mode === "perHead") {
    const n = stat.activeMembers || stat.members || 0;
    return n ? stat.count / n : Number.POSITIVE_INFINITY; // 稼働者0のチームは最後
  }
  return stat.count;
}

// 「次に回ってくる人」を起点に、候補を順番に並べた配列を作る。
// teamBalance が off 以外なら、件数の少ないチームを先に持ってくる。
//
// opts:
//   teamBalance … "off" | "total" | "perHead"
//   teamStats   … teamAssignStats() の結果（チーム名→件数・人数）
//   teams       … team_rotation の行（active=false のチームは外す）
// 今日の件数が少ない人を先に試す並びを作る。
//
// これまでは決まった順番で回していたので、空きが無くて飛ばされた人は
// その日ずっと少ないまま、という偏りが出ていた。
// 「今日いちばん少ない人」から順に見るようにすると、1日の中で平らになる。
export function orderByToday(cands, todayCount = {}) {
  const n = (c) => Number(todayCount[String(c.email || "").toLowerCase()] ?? 0);
  return cands.slice().sort((a, b) => {
    const na = n(a), nb = n(b);
    if (na !== nb) return na - nb;                 // 今日が少ない人を先に
    // 同じ件数なら、これまでの順番（ローテーション）に従う
    if (a._rot !== b._rot) return (a._rot ?? 0) - (b._rot ?? 0);
    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  });
}

// 1人ずつの「比べる期間の 稼働1日あたりの件数」がいちばん少ない人から試す並び（2026-10-02〜）。
// これまでは「今日配られた件数」と「代打の最優先」で並べていたため、日ごとには平らでも
// 月の累計（画面の 件数／稼働日）が人によって開いていた。
// 並び：①稼働1日あたりの件数が少ない ②今日配られた件数が少ない ③代打で飛ばされた人 ④ローテーション順。予備は最後のまま。
export function orderByBalance(cands, { perDay = {}, todayCount = {} } = {}) {
  const key = (c) => String(c.email || "").toLowerCase();
  const pd = (c) => { const v = perDay[key(c)]; return v == null ? Number.POSITIVE_INFINITY : Math.round(v * 1000) / 1000; };
  const td = (c) => Number(todayCount[key(c)] ?? 0);
  const normal = cands.filter((c) => !c.fallback), fb = cands.filter((c) => c.fallback);
  normal.sort((a, b) => {
    if (pd(a) !== pd(b)) return pd(a) - pd(b);
    if (td(a) !== td(b)) return td(a) - td(b);
    if (!!a.priority !== !!b.priority) return a.priority ? -1 : 1;
    if (a._rot !== b._rot) return (a._rot ?? 0) - (b._rot ?? 0);
    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  });
  return [...normal, ...fb];
}
// 比べる期間の、1人ずつの「割り振った件数 ÷ 稼働日」（画面の「割り振り件数／稼働日」と同じ数え方）
// 割り振った件数＝その期間に配った数（自分で取ったアポ・外したアポは入れない）。停止していない人は稼働日が同じなので、実質「割り振り件数をそろえる」。
export async function personPerDay(cfg) {
  const range = balanceRange(cfg.balanceWindow, cfg.fairnessStart);
  const [byCloser, days] = await Promise.all([countDistributedBetween(range.from, range.to), eligibleDays(range.from, range.to)]);
  const out = {};
  const emails = new Set([...Object.keys(byCloser || {}), ...Object.keys(days || {})].map((e) => String(e).toLowerCase()));
  for (const e of emails) {
    const cnt = Number((byCloser || {})[e] || 0);
    const d = Number(((days || {})[e] || {}).days || 0);
    out[e] = d ? cnt / d : cnt;
  }
  return out;
}

export function orderCandidates(closers, nextOrder, opts = {}) {
  const mode = opts.teamBalance || "off";
  const stats = {};
  for (const t of opts.teamStats || []) stats[t.team] = t;
  const teamActive = {};
  for (const t of opts.teams || []) teamActive[t.team_name] = t.active !== false;
  const teamPriority = {};
  for (const t of opts.teams || []) teamPriority[t.team_name] = !!t.priority;

  // 休みの人と、休止中のチームの人は外す
  const enabled = closers.filter((c) => c.active && (mode === "off" || teamActive[teamOf(c)] !== false));
  if (!enabled.length) return [];

  // 予備メンバーは通常の順番から外し、最後にまとめて足す
  const list = enabled.filter((c) => !c.fallback);
  const fallbacks = enabled.filter((c) => c.fallback).sort((a, b) => {
    // 所属チームのアポ累計が少ない側を先に試す
    const ca = (stats[teamOf(a)] || {}).count ?? 0;
    const cb = (stats[teamOf(b)] || {}).count ?? 0;
    if (ca !== cb) return ca - cb;
    return a.sort_order - b.sort_order;
  });
  // 通常メンバーが1人もいなければ、予備だけで回す
  if (!list.length) return fallbacks;

  // sort_order が nextOrder 以上の人 → その後に前半の人、で1周分の順番を作る
  const after = list.filter((c) => c.sort_order >= nextOrder);
  const before = list.filter((c) => c.sort_order < nextOrder);
  let rotated = [...after, ...before];

  if (mode !== "off") {
    // チームごとにまとめ、チームの件数が少ない順に並べ替える。
    // チーム内の順番は上のローテーション順をそのまま保つ。
    const groups = new Map();
    for (const c of rotated) {
      const t = teamOf(c);
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(c);
    }
    // チーム内は、そのチームの「次の人」を先頭に回す。
    // 全体で1つのポインタだけだとチーム内で同じ人に偏るため、チームごとに持つ。
    const teamNext = {};
    for (const t of opts.teams || []) teamNext[t.team_name] = t.next_email || "";
    for (const [t, members] of groups) {
      // チーム内はローテーション順（sort_order）に整える
      members.sort((a, b) => a.sort_order - b.sort_order);
      const at = members.findIndex((m) => m.email === teamNext[t]);
      if (at > 0) groups.set(t, [...members.slice(at), ...members.slice(0, at)]);
    }
    const order = [...groups.keys()].sort((a, b) => {
      // 代打で飛ばされたチームは最優先で戻す
      if (teamPriority[a] !== teamPriority[b]) return teamPriority[a] ? -1 : 1;
      const d = teamScore(stats[a], mode) - teamScore(stats[b], mode);
      if (d !== 0) return d;
      // 同数なら、そのチームの先頭の人のローテーション順で決める（毎回同じ結果になるように）
      return rotated.indexOf(groups.get(a)[0]) - rotated.indexOf(groups.get(b)[0]);
    });
    rotated = order.flatMap((t) => groups.get(t));
  }

  // 代打で飛ばされた人（priority）は、チームより優先して先頭へ。
  // 予備メンバーはこの対象にせず、必ず最後に置く。
  const pri = rotated.filter((c) => c.priority).sort((a, b) => a.sort_order - b.sort_order);
  const rest = rotated.filter((c) => !c.priority);
  return [...pri, ...rest, ...fallbacks];
}

// 1件のアポについてクローザーを決める。
// 戻り値: { email, name, reason, skipped:[{email,name,reason}] } / 割り当て不可なら email=null
export async function pickCloser(link, { inviteOwner, closers = null, cfg = null, teamCtx = null, business = "" } = {}) {
  const conf = cfg || (await getRotationConfig());
  // その事業を担当するクローザーだけを候補にする
  const biz = String(business || link.business || "").trim();
  let all = closers || (await listClosers({ business: biz }));
  // 停止中の人は候補から外す（順番も飛ばす。復帰後に埋め合わせはしない）
  const susp = (teamCtx && teamCtx.suspended) || (await suspendedNow());
  all = all.map((c) => ({ ...c, suspended: !!susp[c.email], suspendReason: susp[c.email] || "" }))
           .filter((c) => !c.suspended);
  const ctx = teamCtx || (await loadTeamContext(conf, biz));
  const cands = orderCandidates(all, nextOrderFor(conf, biz), {
    teamBalance: conf.teamBalance, teamStats: ctx.teamStats, teams: ctx.teams,
  });
  // ローテーション順を覚えておく（同じ件数のときに使う）
  cands.forEach((c, i) => { c._rot = i; });

  if (!cands.length) {
    return { email: null, name: "",
      reason: biz ? `${biz}を担当するクローザーが登録されていません` : "有効なクローザーが登録されていません",
      skipped: [] };
  }
  if (!link.start_time) {
    return { email: null, name: "", reason: "商談の開始時刻が分かりません", skipped: [] };
  }

  const startISO = new Date(link.start_time).toISOString();
  const endISO = link.end_time
    ? new Date(link.end_time).toISOString()
    : new Date(new Date(link.start_time).getTime() + 60 * 60 * 1000).toISOString();

  // 空き状況：各人の予定を取り、リスケ・キャンセル・参加拒否・終日は空きとして扱う（＝埋まり扱いにしない）。
  const buf = (conf.bufferMin || 0) * 60000;
  const winS = new Date(new Date(startISO).getTime() - buf - 3600000).toISOString();
  const winE = new Date(new Date(endISO).getTime() + buf + 3600000).toISOString();
  const busyByEmail = new Map();
  for (const c of cands) {
    const em = String(c.email || "").toLowerCase(); if (!em) continue;
    let evs;
    try { evs = await listCalendarEvents(inviteOwner, em, { timeMin: winS, timeMax: winE }); }
    catch { busyByEmail.set(em, null); continue; }   // 読めない人は据え置き（下で「読めません」扱い）
    const arr = [];
    for (const e of evs || []) {
      if (e.allDay || e.selfResponse === "declined") continue;
      if (isNoMeetingTitle(e.title)) continue;   // リスケ・キャンセルは空き（リスケ再設定は商談あり）
      const s = Date.parse(e.start), en = Date.parse(e.end);
      if (!isNaN(s) && !isNaN(en) && en > s) arr.push([s, en]);
    }
    busyByEmail.set(em, arr);
  }
  const slotFree = (arr, sISO, eISO) => {
    if (arr == null) return { free: false, reason: "カレンダーを読めませんでした" };
    const s = Date.parse(sISO) - buf, e = Date.parse(eISO) + buf;
    return arr.some(([bs, be]) => bs < e && be > s)
      ? { free: false, reason: "この時間帯に別の予定が入っています" } : { free: true };
  };

  const day = jstDate(startISO);
  // 割り振りの平等は「配られた日（今日）」で見る。商談の開催日ではない。
  const balanceDay = jstDate(new Date().toISOString());

  // その日に割り振られた件数を全員分数えて、少ない人から試す。
  // 「配られた日」で数えるので、割り振ったのに0件のまま積み増す不具合は起きない。
  // 自分で取ったアポは平等の計算に入れない（割り振りぶんだけ数える）。
  // 設定で「その日を平らにする」を切っているときは、これまでの順番のまま。
  // 並び：比べる期間の「稼働1日あたりの件数」が少ない人 → 今日配られた件数が少ない人 → 代打で飛ばされた人 → ローテーション順
  const todayCount = {};
  if (conf.dayBalance !== false) {
    for (const c of cands) {
      todayCount[String(c.email).toLowerCase()] = await countDistributedOnDate(c.email, balanceDay).catch(() => 0);
    }
  }
  const perDayMap = (teamCtx && teamCtx.perDay) || (await personPerDay(conf).catch(() => ({})));
  const order = orderByBalance(cands, { perDay: perDayMap, todayCount });
  // なぜその人になったかを言えるよう、件数を持たせる
  for (const c of order) {
    c._today = todayCount[String(c.email).toLowerCase()] ?? 0;
    c._perDay = perDayMap[String(c.email).toLowerCase()];
  }

  const skipped = [];
  for (const c of order) {
    // 1日の上限件数（設定していれば）
    if (c.daily_cap) {
      const n = await countAssignedOnDate(c.email, day);
      if (n >= c.daily_cap) {
        skipped.push({ email: c.email, name: c.name, team: teamOf(c), reason: `1日の上限${c.daily_cap}件に達しています` });
        continue;
      }
    }
    const chk = slotFree(busyByEmail.get(String(c.email).toLowerCase()), startISO, endISO);
    if (!chk.free) {
      skipped.push({ email: c.email, name: c.name, team: teamOf(c), reason: chk.reason });
      continue;
    }
    const st = (ctx.teamStats || []).find((t) => t.team === teamOf(c));
    let why;
    if (c.fallback) {
      // 通常メンバーが全員埋まっていたので予備に回った
      why = `予備（通常メンバーが全員埋まっていたため）／${teamOf(c)}のアポ累計${st ? st.count : 0}件で最少`;
    } else {
      why = (c._perDay != null && isFinite(c._perDay))
        ? `稼働1日あたり${Math.round(c._perDay * 100) / 100}件でいちばん少ない`
        : (conf.dayBalance !== false && c._today !== undefined)
          ? `今日${c._today}件でいちばん少ない`
          : "ローテーション順";
      if (c.priority) why += "（前回代打で飛ばされた）";
      if (conf.teamBalance !== "off" && st) {
        if (conf.teamBalance === "perDay") {
          why += `／${st.team}が稼働1日あたり${st.perDay ?? 0}件で最少（稼働${st.personDays ?? 0}人日）`;
        } else if (conf.teamBalance === "perHead") {
          why += `／${st.team}が1人あたり${st.perHead ?? 0}件で最少`;
        } else {
          why += `／${st.team}が${st.count}件で最少`;
        }
      }
    }
    return {
      email: c.email,
      name: c.name,
      team: teamOf(c),
      business: biz,
      sortOrder: c.sort_order,
      reason: why,
      skipped,
    };
  }
  return { email: null, name: "", team: "", reason: "全員この時間帯に予定が入っています", skipped };
}

// ある人が、その時間に空いているか（割り振りと同じ見方：終日・参加拒否・リスケ・キャンセルは空き扱い）
export async function isPersonFree(inviteOwner, email, startISO, endISO, bufferMin = 0) {
  const em = String(email || "").toLowerCase(); if (!em || !startISO) return { free: false, reason: "時間が分かりません" };
  const eISO = endISO || new Date(new Date(startISO).getTime() + 3600000).toISOString();
  const buf = (bufferMin || 0) * 60000;
  let evs;
  try { evs = await listCalendarEvents(inviteOwner, em, { timeMin: new Date(Date.parse(startISO) - buf - 3600000).toISOString(), timeMax: new Date(Date.parse(eISO) + buf + 3600000).toISOString() }); }
  catch { return { free: false, reason: "カレンダーを読めませんでした" }; }
  const s = Date.parse(startISO) - buf, e = Date.parse(eISO) + buf;
  for (const ev of evs || []) {
    if (ev.allDay || ev.selfResponse === "declined") continue;
    if (isNoMeetingTitle(ev.title)) continue;
    const bs = Date.parse(ev.start), be = Date.parse(ev.end);
    if (!isNaN(bs) && !isNaN(be) && bs < e && be > s) return { free: false, reason: "この時間帯に別の予定が入っています" };
  }
  return { free: true };
}

// チームの状態と件数をまとめて読む（1件ごとに何度も引かないようにキャッシュして渡す）
export async function loadTeamContext(cfg, business = "") {
  const conf = cfg || (await getRotationConfig());
  // teamBalance が off でも、予備メンバーの優先順（チームのアポ累計）に使うので常に集計する
  await syncTeamsFromClosers();
  const range = balanceRange(conf.balanceWindow, conf.fairnessStart);
  const [teams, teamStats, suspended] = await Promise.all([
    listTeams(),
    teamAssignStats(range.from, range.to, business),
    suspendedNow(),
  ]);
  return { teams, teamStats, range, business, suspended };
}

// 割り当てを確定し、ローテーションの状態を進める
export async function commitAssignment(link, pick, { actor = "auto" } = {}) {
  const cfg = await getRotationConfig();
  const biz = String(pick.business || link.business || "").trim();
  const all = await listClosers({ business: biz });
  const active = all.filter((c) => c.active).sort((a, b) => a.sort_order - b.sort_order);

  // 飛ばされた人には最優先の印を立てる
  // 予備メンバーは常に最後なので、飛ばされた印（次は最優先）は付けない
  const fallbackSet = new Set(all.filter((c) => c.fallback).map((c) => c.email));
  const skippedEmails = (pick.skipped || []).map((s) => s.email).filter((e) => !fallbackSet.has(e));
  if (skippedEmails.length) await markCloserSkipped(skippedEmails);

  // チーム単位の状態も進める。
  // 飛ばされたチームのうち、1人も割り当てられなかったチームだけ「次は優先」にする。
  if (cfg.teamBalance !== "off") {
    const assignedTeam = pick.team || "未設定";
    const skippedTeams = [...new Set((pick.skipped || []).map((s) => s.team).filter(Boolean))]
      .filter((t) => t !== assignedTeam);
    if (skippedTeams.length) await markTeamsSkipped(skippedTeams);
    await markTeamAssigned(assignedTeam);

    // そのチームの次の人へポインタを進める（チーム内で順番に回るようにする）
    const mates = all
      .filter((c) => c.active && !c.fallback && (String(c.team || "").trim() || "未設定") === assignedTeam)
      .sort((a, b) => a.sort_order - b.sort_order);
    const isFallbackPick = all.some((c) => c.email === pick.email && c.fallback);
    if (mates.length && !isFallbackPick) {
      const at = mates.findIndex((m) => m.email === pick.email);
      const nextMate = mates[(at + 1) % mates.length];
      await setTeamNext(assignedTeam, nextMate ? nextMate.email : null);
    }
  }

  // 割り当てられた人の印を外し、件数を進める
  await markCloserAssigned(pick.email);

  // 次に回ってくる人＝割り当てた人の次（予備に配ったときは通常の順番を動かさない）
  const normals = active.filter((c) => !c.fallback);
  const pickedIsFallback = all.some((c) => c.email === pick.email && c.fallback);
  let next = null;
  if (!pickedIsFallback && normals.length) {
    const idx = normals.findIndex((c) => c.email === pick.email);
    next = idx >= 0 ? normals[(idx + 1) % normals.length] : normals[0];
    await saveNextOrder(cfg, biz, next.sort_order);
  } else if (normals.length) {
    // 予備に配った場合は、通常の順番を動かさず、現在の「次の人」をそのまま返す
    const curOrder = nextOrderFor(cfg, biz);
    next = normals.find((c) => c.sort_order >= curOrder) || normals[0];
  }

  await logAssign({
    slug: link.slug,
    assigned: pick.email,
    team: pick.team || null,
    reason: (biz ? `[${biz}] ` : "") + pick.reason,
    skipped: pick.skipped || [],
    actor,
  });
  return { nextOrder: next ? next.sort_order : null, nextName: next ? next.name : "" };
}

// 次に誰に回るかを見る（GAS版の checkRotation 相当）
export async function rotationStatus(business = "") {
  const cfg = await getRotationConfig();
  const biz = String(business || "").trim();
  const all = await listClosers({ business: biz });
  // チーム表示は均等化がOFFでも見たいので、常に集計する
  await syncTeamsFromClosers();
  const range = balanceRange(cfg.balanceWindow, cfg.fairnessStart);
  const [teams, teamStats, byCloser0, susp, days, suspList] = await Promise.all([
    listTeams(), teamAssignStats(range.from, range.to, biz), countDistributedBetween(range.from, range.to),
    suspendedNow(), eligibleDays(range.from, range.to), listSuspensions(),
  ]);
  // メールの大文字小文字をそろえて引けるようにする
  const byCloser = new Proxy(byCloser0 || {}, { get: (o, k) => o[String(k).toLowerCase()] });
  const cands0 = orderCandidates(all.filter((c) => !susp[c.email]), nextOrderFor(cfg, biz), {
    teamBalance: cfg.teamBalance, teamStats, teams,
  });
  cands0.forEach((c, i) => { c._rot = i; });
  // 画面の「次に割り振られるのは」も、実際の割り振りと同じ並び（稼働1日あたりの件数が少ない人から）で出す
  const perDayMap = {};
  for (const c of all) { const d = (days[c.email] || {}).days || 0; const n = byCloser[c.email] || 0; perDayMap[String(c.email).toLowerCase()] = d ? n / d : n; }
  const todayCount = {};
  if (cfg.dayBalance !== false) {
    const today = jstDate(new Date().toISOString());
    for (const c of cands0) todayCount[String(c.email).toLowerCase()] = await countDistributedOnDate(c.email, today).catch(() => 0);
  }
  const cands = orderByBalance(cands0, { perDay: perDayMap, todayCount });
  return {
    config: cfg,
    closers: all.map((c) => {
      const d = days[c.email] || { days: 0, suspendedDays: 0 };
      // 予備（フォールバック）は割り振り数に数えない → 0で見せる
      const cnt = c.fallback ? 0 : (byCloser[c.email] || 0);
      return { ...c, team: teamOf(c), fallback: !!c.fallback,
        baseline_count: c.baseline_count || 0, period_count: cnt,
        suspended: !!susp[c.email], suspend_reason: susp[c.email] || "",
        eligible_days: d.days, suspended_days: d.suspendedDays,
        per_day: c.fallback ? null : (d.days ? +(cnt / d.days).toFixed(3) : null) };
    }),
    suspensions: suspList,
    teams, teamStats,
    period: { window: cfg.balanceWindow, label: range.label || "通算", from: range.from, to: range.to },
    business: biz,
    // 実際に次に試される順番（代打の最優先を反映済み）
    order: cands.map((c) => ({
      email: c.email, name: c.name, team: teamOf(c), fallback: !!c.fallback,
      sort_order: c.sort_order, priority: c.priority,
      assigned_count: c.assigned_count, period_count: c.fallback ? 0 : (byCloser[c.email] || 0), daily_cap: c.daily_cap,
    })),
    next: cands[0] ? { email: cands[0].email, name: cands[0].name, team: teamOf(cands[0]),
                       fallback: !!cands[0].fallback, priority: cands[0].priority } : null,
  };
}

// 次を特定の人から始める（GAS版の setNextUeno 相当。誰でも指定できるようにした）
export async function setNextCloser(email, business = "") {
  const cfg = await getRotationConfig();
  const biz = String(business || "").trim();
  const all = await listClosers({ business: biz });
  const target = all.find((c) => c.email === String(email || "").toLowerCase());
  if (!target) throw new Error("そのクローザーは登録されていません");
  // 最優先フラグ（代打で飛ばされた印）は全員分クリアしてから、指定の人を起点にする
  await clearCloserPriority();
  await clearTeamPriority();
  await saveNextOrder(cfg, biz, target.sort_order);
  return rotationStatus(biz);
}
