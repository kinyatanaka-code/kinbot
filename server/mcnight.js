// mcnight.js — 重い裏の処理を「夜の窓」（日本時間 21:00〜翌7:00）の間だけ動かす（2026-12-02 福井さん Item 26）
//
// なぜ作ったか：
//   新卒媒体の掲載調べ・利用 ATS の推定・インテント・企業調査の先回り・リードの精査・SF の読み直し・アポ確率の学び直しなど、
//   リストの鮮度と精度を保つ裏の処理が、業務時間中に DB と通信をふさいで架電の画面が重くなった（12/1 福井さん
//   「業務時間中に動かすには重すぎた。毎日夜の9時以降から朝の7時までの間にのみ動かす」）。
//   処理ごとに時刻を持つと決まりがずれるので、「いま動いてよいか」の判定をここ1か所に置き、どの処理もここを通す。
//
// 決まり：
//   ・窓の中（既定 21:00〜翌7:00）だけ、重い裏の処理を始める。窓の外では新しく始めない。
//   ・窓が閉じたとき動いている処理は、きりのよい所（1社・1ページ・1まとまり）で止まり、続きは次の夜に DB に残した印から始める。
//   ・1日の上限は「夜ごと」に数える（窓が始まった時刻 nightSince から数える。0時をまたいでも2日分を使わない）。
//   ・人が待っているもの（架電中に開いた1社の企業調査など）・見張り・朝の通知・記録の保存はここを通さない（業務時間中も動く）。
//   ・管理者が画面や道具から押す重い処理は、窓の外では始めない。どうしても今すぐなら force=1 を付ける（nightDeny）。
//
// 変え方（環境変数。再起動が要る）：
//   MCCALL_NIGHT_START … 始まり（既定 21:00。「21」「21:30」の形）
//   MCCALL_NIGHT_END   … 終わり（既定 07:00）
//   MCCALL_NIGHT_OFF=1 … 窓を使わない（重い処理がいつでも動く。困ったときの戻し方）
const JST = 9 * 3600e3, DAY = 86400e3;
let _now = null;   // 試験で時刻を差し替える
const NOW = (now) => (now != null ? new Date(now).getTime() : _now != null ? _now : Date.now());

// "21"・"21:30" を「0時からの分」にする。読めない形は既定のまま（間違った設定で一日じゅう動く・止まることがないように）
function minutesOf(v, def) {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(v ?? "").trim());
  if (!m) return def;
  const h = Number(m[1]), mi = Number(m[2] || 0);
  if (h > 24 || mi > 59) return def;
  return (h % 24) * 60 + mi;
}
const hhmm = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
export function nightWindow() {
  let start = minutesOf(process.env.MCCALL_NIGHT_START, 21 * 60), end = minutesOf(process.env.MCCALL_NIGHT_END, 7 * 60);
  if (start === end) { start = 21 * 60; end = 7 * 60; }   // 始まりと終わりが同じ（長さ0）は設定の間違いとして既定に戻す
  return { start, end, len: ((end - start + 1440) % 1440) * 60e3, off: process.env.MCCALL_NIGHT_OFF === "1", from: hhmm(start), to: hhmm(end), overnight: start > end };
}

// いちばん近い「窓の始まり」（今より前）。1日の上限はここから数える
export function nightSince(now) {
  const t = NOW(now), w = nightWindow();
  const day0 = Math.floor((t + JST) / DAY) * DAY - JST;   // 日本時間の今日の 0:00
  let s = day0 + w.start * 60e3;
  if (s > t) s -= DAY;
  return new Date(s);
}
// その窓の終わり（窓の外で呼ぶと、もう過ぎた時刻が返る）
export function nightUntil(now) { return new Date(nightSince(now).getTime() + nightWindow().len); }
// 次に窓が始まる時刻
export function nightNext(now) { return new Date(nightSince(now).getTime() + DAY); }
// 窓の中か（MCCALL_NIGHT_OFF=1 のときはいつも中）
export function inNight(now) {
  if (nightWindow().off) return true;
  return NOW(now) < nightUntil(now).getTime();
}
// いまの日本時間の「時」（0〜23）。夜の前半（21時〜）か後半（0時〜）かを見分けるのに使う
export function jstHourNow(now) { return new Date(NOW(now) + JST).getUTCHours(); }
// その夜の名前（窓が始まった日。日本時間）。「この夜はもう回したか」を覚える印に使う
export function nightKey(now) { return new Date(nightSince(now).getTime() + JST).toISOString().slice(0, 10); }

const jstText = (d) => { const j = new Date(new Date(d).getTime() + JST); return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${j.getUTCHours()}:${String(j.getUTCMinutes()).padStart(2, "0")}`; };

// ---- 管理者が押す重い処理 ----
// force=1（URL か本文）が付いていれば、窓の外でも動かす
export function nightForced(req) {
  const q = (req && req.query) || {}, b = (req && req.body) || {};
  return q.force === "1" || q.force === "true" || b.force === true || b.force === 1 || b.force === "1";
}
// 窓の外で force も無ければ、断る文を返す（動かしてよければ ""）
export function nightRefuse(req, label, now) {
  if (inNight(now) || nightForced(req)) return "";
  const w = nightWindow();
  return `「${label}」は重い処理なので、業務時間中は始めません（動かすのは ${w.from}〜${w.overnight ? "翌" : ""}${w.to}。次は ${jstText(nightNext(now))} から）。どうしても今すぐ動かすときは、管理者が確かめたうえで force=1 を付けてください`;
}
// 断ったら true（呼んだ側はそこで終わる）。画面は night:true を見て「それでも今すぐ動かすか」を聞ける
export function nightDeny(req, res, label) {
  const why = nightRefuse(req, label);
  if (!why) return false;
  res.status(409).json({ error: why, night: true, canForce: true, nextAt: nightNext().toISOString() });
  return true;
}

// ---- 状態（管理者が見る1行と、処理ごとの様子） ----
const _jobs = new Map();   // key → { label, fn }。fn は { running, note } を返す（DB は読まない＝状態を見るだけで重くしない）
export function regNightJob(key, label, fn) { _jobs.set(key, { label, fn }); }
export function nightLine(now) {
  const w = nightWindow();
  const span = `${w.from}〜${w.overnight ? "翌" : ""}${w.to}`;
  if (w.off) return "夜の窓は使っていません（MCCALL_NIGHT_OFF=1）。重い裏の処理はいつでも動きます";
  if (inNight(now)) return `夜の窓の中なので動いています（${span}。${jstText(nightUntil(now))} にきりのよい所で止まり、続きは次の夜）`;
  return `夜の窓の外なので止まっています（重い裏の処理は ${span} だけ動きます。次に動くのは ${jstText(nightNext(now))}）`;
}
export function nightState(now, { jobs = true } = {}) {
  const w = nightWindow(), on = inNight(now);
  const out = { text: nightLine(now), inWindow: on, off: w.off, from: w.from, to: w.to,
    since: nightSince(now).toISOString(), until: nightUntil(now).toISOString(), nextStart: (on && !w.off ? nightSince(now) : nightNext(now)).toISOString() };
  if (jobs) {
    out.jobs = [..._jobs.entries()].map(([key, j]) => {
      let s = {}; try { s = j.fn() || {}; } catch (e) { s = { note: `様子を読めませんでした（${String(e.message).slice(0, 80)}）` }; }
      return { key, label: j.label, running: !!s.running, note: String(s.note || "") };
    });
  }
  return out;
}

// ---- 窓の中のあいだ、1分ごとに呼ぶもの（夜まで持っておいた列を流し始めるため。DB は読まない） ----
const _ticks = []; let _timer = null;
export function onNightTick(fn) {
  _ticks.push(fn);
  if (_timer) return;
  _timer = setInterval(() => { if (!inNight()) return; for (const f of _ticks) { try { const p = f(); if (p && p.catch) p.catch(() => {}); } catch {} } }, 60e3);
  _timer.unref?.();
}

// 試験だけで使う（時刻を差し替える）
export const _test = { setNow(d) { _now = d == null ? null : new Date(d).getTime(); } };
