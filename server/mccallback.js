// Dates and shift boundaries are Japan local time. One promise is one source call log.
import { rosterHit, foldPersonName } from "./mcname.js";

const WINDOW = 15 * 60_000;
function localSlot(t) {
  const japan = new Date(+new Date(t) + 9 * 3600_000);
  return { day: japan.toISOString().slice(0, 10), minute: japan.getUTCHours() * 60 + japan.getUTCMinutes() };
}

export function callbackTiming(promise, now) {
  const due = +new Date(promise.next_at);
  const actual = promise.actual_at && +new Date(promise.actual_at);
  return { eligible: now >= due + WINDOW, onTime: !!actual && actual >= due && actual < due + WINDOW };
}

export function callbackBoard(promises, shifts, members, now = Date.now()) {
  const loads = new Map();
  const identifies = (s,m) => s.email === m.email || (s.email.startsWith("shift:") &&
    (foldPersonName(s.name) === foldPersonName(m.name) || (m.p && (rosterHit(s.name,[m.p]) ||
      foldPersonName(s.name) === foldPersonName(m.p.name)))));
  // シフトの名前と人の突き合わせは名前ごとに1回だけ（約束ごと・人ごとに全シフトを名前で比べると、約束300件で6秒かかっていた）。
  //   2人以上に当たる名前は、だれのシフトか決められないので使わない（前と同じ）
  const who = new Map(), byDayMember = new Map();
  for (const s of shifts) {
    const k = s.email + "\u0000" + (s.name || "");
    if (!who.has(k)) { const hit = members.filter(m => identifies(s,m)); who.set(k, hit.length === 1 ? hit[0].email : null); }
    const e = who.get(k); if (!e) continue;
    const dk = s.day + "|" + e;
    (byDayMember.get(dk) || byDayMember.set(dk, []).get(dk)).push(s);
  }
  return promises.map(p => {
    const due = +new Date(p.next_at);
    const { eligible: late, onTime } = callbackTiming(p, now);
    const when = localSlot(!p.attempt ? Math.max(due,now) : due);
    // 候補は「指定日に出勤している人」（2026-12-22 福井さん「指定日に出勤している人に割り振る」）。
    //   以前は指定時刻ちょうどにシフトが入っている人だけで、休憩中・勤務の前後の時刻だと出勤者がいても「未割当」になっていた。
    //   近い順に 1＝その時刻に勤務中 → 2＝その日のあとの時間に勤務がある（休憩明け・遅番） → 3＝その日に出勤している、の段で選ぶ
    const tierOf = m => {
      const matching = byDayMember.get(when.day + "|" + m.email) || [];
      const work = matching.filter(s => s.start_min != null && s.end_min != null);
      if (matching.some(s => s.absent) || !work.length) return 0;
      if (work.some(s => s.start_min <= when.minute && when.minute < s.end_min)) return 1;
      return work.some(s => when.minute < s.end_min) ? 2 : 3;
    };
    const tiers = new Map(members.map(m => [m.email, tierOf(m)]));
    const best = Math.min(...[...tiers.values()].filter(Boolean), 9);
    const candidates = members.filter(m => tiers.get(m.email) === best);
    const loadKey = m => when.day + "|" + m.email;
    candidates.sort((a,b) => (loads.get(loadKey(a)) || 0) - (loads.get(loadKey(b)) || 0) ||
      Number(b.email === p.caller) - Number(a.email === p.caller) || a.email.localeCompare(b.email));
    const member = candidates.find(m=>m.email === p.callback_owner) || candidates[0];
    if (member) loads.set(loadKey(member), (loads.get(loadKey(member)) || 0) + 1);
    const owner = p.actual_caller || member?.email || "";
    const actual = p.actual_at && +new Date(p.actual_at);
    // Zoom の履歴と1日たっても合わない発信（前の記録をあとから約束に結びつけたもの・Zoom 以外の電話）は、
    //   「照合待ち」に残し続けると一覧が埋まるので、かけたことだけ認めて閉じる（期限内には数えない）
    const unmatched = p.attempt && !actual && p.attempt_at && now - +new Date(p.attempt_at) > 86400_000;
    return { ...p, owner, ownerName: members.find(m => m.email === owner)?.name || owner,
      offHours: !p.actual_caller && !!member && best > 1,
      eligible: late, onTime, status: actual ? (onTime ? "期限内発信" : actual < due ? "指定前発信" : "遅延発信") :
        unmatched ? "発信済み（照合なし）" : p.attempt ? "発信照合待ち" : !owner ? "未割当" : late ? "期限超過" : now >= due ? "今かける" : "予定" };
  });
}
