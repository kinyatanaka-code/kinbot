// SHOBO の CS管理の「架電」（2026-12-14 福井さん「更新連絡架電は SF のオンボーディングに活動履歴を残す」
//   「架電時の表示もすべて CS 仕様に刷新して、今のその企業の状態と、過去のやり取りなど関係構築に寄ったものに」
//   「更新架電とその他の架電に分類」「更新架電はすべて直近の更新企業から日程調整できていない順番にアプローチする」）
//
// 福井さんが選んだ答え（2026-12-14）：
//   ・並び＝更新日（SF のリピート用の商談の完了予定日）が近い順。更新日を過ぎた会社は出さない。期間では区切らない
//   ・日程調整できたか＝架電の結果「日程確定」＋CS メンバーの Google カレンダーに会社名の入った予定があるか
//     （SF には、これからの予定も次回活動日も1件も入っていなかったので、SF だけでは決められない）
//   ・その他の架電＝しばらく接点がない会社・要望/問い合わせが未対応の会社
//   ・置き場所＝CS管理の中に新しく作る（MOCHICALL の新規営業の画面には手を入れない）
//
// SF の読み書き：
//   ・オンボーディングは SF の Onboading__c（綴りが1字ちがうのは SF 側の名前のまま）。今の CS の架電（Bales 経由）も
//     「日付_電話_名前」の件名でここに活動を付けているので、同じ形で残す（SF のレポートがそのまま数えられるように）。
//   ・オンボーディングが無い会社は、取引先に残す（画面にそう出す）。
//   ・一覧に要る SF の値は10分おきに読み直す控えから出す（開くたびに SF を読まない）。会社を開いたときだけ、その会社の詳しい中身を読む。
//   ・カレンダーは30分おきに読み直す控え。読めないメンバーがいても止めず、画面に断りを出す。
//   ・AI は使わない。お金のかかる外のサービスも呼ばない（SF と Google カレンダーの読み書きだけ）。
import { createTask as sfCreateTask, updateTask as sfUpdateTask, sfUserIdByEmail } from "./salesforce.js";
import { listCalendarEvents, createCalendarEvent, deleteCalendarEvent } from "./google.js";
import { likeWords } from "./mccust.js";
import { HOJIN, WORD_CH, RENEW_STAGES, fyOfYm } from "./mccs.js";
import { lostIndex, lostBefore } from "./mccssheet.js";
import { PhoneNumber } from "./mcmodel_phone.js";

// 架電の結果。言葉は CS が電話のあとに選ぶもの。sched は日時が要る
export const RESULTS = {
  sched: "日程確定",
  talked: "話せた（日程は未定）",
  absent: "不在・つながらない",
  callback: "折り返し待ち",
  later: "かけ直す（日時を決める）",
  norenew: "更新しない意向",
  other: "その他",
};
export const KINDS = { renew: "更新架電", other: "その他の架電" };
const RESULT_KEYS = { renew: ["sched", "talked", "absent", "callback", "later", "norenew", "other"], other: ["talked", "absent", "callback", "later", "sched", "other"] };
export const QUIET_DAYS_DEFAULT = 60;      // 「しばらく接点がない」の日数（管理者が画面で変えられる）
export const SCHED_WINDOW_DAYS = 120;      // 更新日の何日前からの打ち合わせを「更新の日程」とみなすか（それより前の定例のフォローを数えないため）
const SF_TTL = 10 * 60e3, CAL_TTL = 30 * 60e3, DETAIL_TTL = 2 * 60e3;

const DAY = 864e5;
const jstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const para = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, n);
const id15 = (v) => String(v || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 15);
const soqlId = (v) => `'${String(v || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 18)}'`;
const yieldNow = () => new Promise((r) => setImmediate(r));
// 画面の日時入力（datetime-local＝日本時間の「2026-12-20T14:00」）を時刻にする
export function jstInput(v) {
  const s = String(v || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return null;
  const t = Date.parse(s + ":00+09:00");
  return Number.isNaN(t) ? null : new Date(t);
}
const jstText = (t) => { const d = new Date(new Date(t).getTime() + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };

// ---- SF のオンボーディング（一覧用の控え）----
const ONB_SOQL = "SELECT Id, Name, Account__c, Onboarding_Process__c, finish_onboarding__c, OB_Cancellation__c, healthscore__c, Probability__c, " +
  "CS_representative__r.Name, after_onboarding_CS__r.Name, LastActivityDate, CreatedDate, " +
  "front_PIC__r.Name, front_PIC__r.Phone, front_PIC__r.MobilePhone, Contact_name__r.Name, Contact_name__r.Phone, Contact_name__r.MobilePhone, corporate_phone__c " +
  "FROM Onboading__c WHERE Account__c IN (SELECT Id FROM Account WHERE acount_status__c = 'ユーザー')";
const ACT_SOQL = "SELECT Id, LastActivityDate FROM Account WHERE acount_status__c = 'ユーザー'";
// 打ち合わせをした記録（CS が SF に「日付_商談_名前」で残している）。日程の日を過ぎたあと、本当にやったかを見るのに使う
const MEET_SOQL = `SELECT WhatId, ActivityDate FROM Task WHERE What.Type = 'Onboading__c' AND Subject LIKE '%\\_商談\\_%' AND ActivityDate = LAST_N_DAYS:${SCHED_WINDOW_DAYS + 60}`;

// 会社ごとに「今のオンボーディング」を1つ選ぶ：いちばん新しく作られたもの（解約の印が付いたものは後回し）
export function pickOnb(recs) {
  const by = new Map();
  for (const o of recs || []) {
    const a = id15(o.Account__c); if (!a) continue;
    const cur = by.get(a);
    const better = !cur || (!!cur.OB_Cancellation__c && !o.OB_Cancellation__c) || (!!cur.OB_Cancellation__c === !!o.OB_Cancellation__c && String(o.CreatedDate || "") > String(cur.CreatedDate || ""));
    if (better) by.set(a, o);
  }
  return by;
}
// 会社の電話のうち、まずかける番号：先方の窓口（フロント担当）→ クライアント担当 → オンボーディングの会社の電話 → 取引先の電話
export function phoneOf(onb, acctPhone) {
  const o = onb || {}; const f = o.front_PIC__r || {}, c = o.Contact_name__r || {};
  return f.Phone || f.MobilePhone || c.Phone || c.MobilePhone || o.corporate_phone__c || acctPhone || "";
}

// ---- 追加した電話番号（2026-12-22 福井さん「CS管理の更新管理で電話番号の追加ができるように」）----
//   SF に無い番号（採用担当の直通・携帯など）を、架電画面で足せるようにする。置き場所は SHOBO の DB（mc_cs_phones）。
//   SF には書かない：MOCHICALL のかけるリストの「番号を足す」も SHOBO の中だけに持っていて、それに合わせた（SF の取引先責任者を勝手に作り替えないため）。
//   見た目は全角→半角・いろいろな横棒→「-」・+81→0 にそろえる。同じ番号かどうかは下10桁で見る（ハイフンや全角の違いで二重に入らないように）
const DASH = /[\u2010-\u2015\u2212\u30fc\uff70]/g;
export function telText(v) {
  let s = String(v ?? "").normalize("NFKC").replace(DASH, "-").replace(/[()（）]/g, "-").replace(/\s+/g, "");
  s = s.replace(/^\+81-?(0?)/, "0").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return s;
}
export const telKey = (v) => PhoneNumber.parse(v).tail10;
// 画面から届いた「番号の追加」をそろえる。known＝もう出ている番号 [{ number, label }]（SF の番号・追加済みの番号）
export function cleanPhone(b, known = []) {
  b = b || {};
  const number = telText(b.number);
  if (!number) return { error: "電話番号を入れてください。" };
  if (!/^\+?[0-9-]+$/.test(number)) return { error: "電話番号には数字とハイフンだけを入れてください（内線などはメモに書いてください）。" };
  const pn = PhoneNumber.parse(number);
  if (!pn.isValid || pn.digits.length > 13 || !pn.tail10) return { error: "電話番号の桁数が合いません。市外局番から入れてください（例：03-1234-5678）。" };
  const who = line(b.who, 40);
  if (!who) return { error: "だれの番号かを入れてください（例：人事 山田さん・代表）。" };
  const hit = (known || []).find((k) => k && telKey(k.number) === pn.tail10);
  if (hit) return { error: `この番号はもう出ています（${hit.label || "登録済み"}：${hit.number}）。`, dup: true };
  return { v: { number, digits: pn.digits, who, memo: line(b.memo, 200) } };
}

// ---- カレンダーの予定の題名から、どの会社の予定かを当てる ----
//   決まりは CS管理の titleHasCompany と同じ（会社名が「ひとかたまり」で入っているときだけ当たり）。
//   会社 × 予定を全部くらべると2万社で重いので、会社名の頭2文字で引ける箱を作り、箱の中は「語の長さ → 語 → 会社」にしておく。
//   題名の各位置で、箱にある長さの分だけ切り出して引く（「日本〇〇」のように頭がそろう会社が多くても、ちょうど当たる語だけを見る）
export function makeMatcher(companies) {
  const idx = new Map();
  for (const c of companies || []) {
    for (const w of likeWords(c.name).map((x) => x.normalize("NFKC"))) {
      const k = w.slice(0, 2); if (k.length < 2) continue;
      let box = idx.get(k); if (!box) { box = { lens: [], words: new Map() }; idx.set(k, box); }
      if (!box.words.has(w)) { box.words.set(w, []); if (!box.lens.includes(w.length)) box.lens.push(w.length); }
      box.words.get(w).push(c.aid);
    }
  }
  return (title) => {
    const t = String(title || "").normalize("NFKC").replace(HOJIN, " ");
    const hit = new Set();
    for (let i = 0; i + 1 < t.length; i++) {
      const box = idx.get(t.slice(i, i + 2)); if (!box) continue;
      if (WORD_CH.test(t[i - 1] || "")) continue;   // 前が文字で続いていたら、名前の途中
      for (const L of box.lens) {
        const aids = box.words.get(t.slice(i, i + L)); if (!aids) continue;
        const rest = t.slice(i + L).replace(/^(様|さま|御中)/, " ");
        if (!WORD_CH.test(rest[0] || "")) for (const a of aids) hit.add(a);
      }
    }
    return [...hit];
  };
}

// 更新日：CS管理の「更新管理」と同じく、顧客リスト（CSV）の有料終了月を正とする（2026-12-14 福井さん「ユーザー CSV の企業を正しいユーザーとして」）。
//   SF の更新の商談の完了予定日がその月なら、その日を使う（日まで分かるので）。月が違えば、終了月の末日。CSV に終了月が無ければ SF の日
export function renewOf(r) {
  const end = /^\d{4}-\d{2}$/.test(String(r.end || "")) ? r.end : "";
  if (!end) return r.renew || "";
  if (r.renew && String(r.renew).slice(0, 7) === end) return r.renew;
  const [y, m] = end.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
// 更新管理の段階が「日程調整済み」より先なら、日程は決まっている（関数の中で読む：mccs.js と読み合っているので、読み込みの途中では使えない）
const stageBooked = (st) => !!st && RENEW_STAGES.indexOf(st) >= RENEW_STAGES.indexOf("日程調整済み");

// ---- 来期以降の更新で、もう打ち合わせの予定がある会社（2026-12-16 福井さん「来期の更新管理画面で、すでに打ち合わせ予定があるものは進捗変更」）----
//   items＝更新管理の来期以降の行 [{ aid, cycle, stage, name }]／scheds＝aid→架電の「日程確定」／cal＝aid→CS のカレンダーの会社名の入った予定
//   今より先の予定がある行のうち、段階が「日程調整済み」より前のものを、いちばん近い予定つきで返す。
//   更新架電の「日程あり」とちがい、更新日の120日前より前の予定も数える（来期の会社は更新日が遠く、120日で切ると今ある予定がほぼ数えられないため）
export function nextTermBooked({ items, scheds = new Map(), cal = new Map(), now = Date.now() }) {
  const to = RENEW_STAGES.indexOf("日程調整済み");
  const tOf = (x) => (x instanceof Date ? x.getTime() : typeof x === "number" ? x : Date.parse(x));
  const out = [];
  for (const it of items || []) {
    if (it.stage && RENEW_STAGES.indexOf(it.stage) >= to) continue;
    let best = null;
    for (const s of scheds.get(it.aid) || []) { const at = tOf(s.sched_at); if (at >= now && (!best || at < best.at)) best = { at, src: "call", title: "", by: s.by_user || "" }; }
    for (const e of cal.get(it.aid) || []) { const at = tOf(e.start); if (at >= now && (!best || at < best.at)) best = { at, src: "cal", title: e.title || "", by: e.who || "" }; }
    if (best) out.push({ aid: it.aid, cycle: it.cycle, name: it.name || "", from: it.stage || RENEW_STAGES[0], sched: { ...best, at: new Date(best.at).toISOString() } });
  }
  return out;
}
// 更新管理の来期以降の行を、画面（public/mccs.js の rnAll）と同じ決まりでそろえる
//   rows＝CS管理の会社（live のものだけ使う）／sheet＝更新進捗シートの「会社×更新月」／renew＝mc_cs_renew の行（段階・確度）
//   ・同じ期にシートの行がある会社は、シートの行だけ　・前の更新で確度✕の会社（lostPrev）は来期に出さないので除く
export function nextTermItems({ rows, sheet = [], renew = [], today }) {
  // 今日の期は1回だけ出す（2万社で行ごとに日付を作ると重いため）
  const fyNext = fyOfYm((today || new Date(Date.now() + 9 * 3600e3).toISOString()).slice(0, 7)) + 1;
  const isNext = (ym) => /^\d{4}-\d{2}$/.test(ym || "") && fyOfYm(ym) >= fyNext;
  const st = new Map(renew.map((r) => [r.aid + "|" + r.cycle, r.stage || ""]));
  const lost = lostIndex(renew);
  const live = new Map((rows || []).filter((r) => r.live).map((r) => [r.aid, r]));
  const sheetFy = new Set(sheet.filter((s) => /^\d{4}-\d{2}$/.test(s.cycle || "")).map((s) => s.aid + "|" + fyOfYm(s.cycle)));
  const seen = new Set(), out = [];
  const add = (aid, cycle, name) => {
    const k = aid + "|" + cycle; if (seen.has(k)) return; seen.add(k);
    if (lostBefore(lost, aid, cycle)) return;
    out.push({ aid, cycle, name, stage: st.get(k) || "" });
  };
  for (const r of live.values()) if (isNext(r.end) && !sheetFy.has(r.aid + "|" + fyOfYm(r.end))) add(r.aid, r.end, r.name);
  for (const s of sheet) if (isNext(s.cycle)) add(s.aid, s.cycle, (live.get(s.aid) || {}).name || s.name);
  return out;
}

// ---- 架電のキュー（更新架電・その他の架電）を作る（DB・SF を読まない部品。試験で量を測る）----
//   in: rows＝CS管理の会社（live のものだけ使う）／onb＝取引先15桁→今のオンボーディング／lastAct＝取引先15桁→SF の最終活動日
//       meets＝オンボーディングID→打ち合わせの記録の日の一覧／lastCall＝aid→いちばん新しい架電／scheds＝aid→日程確定の一覧（架電の結果）
//       cal＝aid→カレンダーの予定／voices＝aid→未対応の要望の数と古い日／lastHist＝aid→CS管理の最後の記録／now・quietDays
export function buildQueues({ rows, onb = new Map(), lastAct = new Map(), meets = new Map(), lastCall = new Map(), scheds = new Map(), cal = new Map(), voices = new Map(), lastHist = new Map(), now = Date.now(), quietDays = QUIET_DAYS_DEFAULT }) {
  const today = jstDay(now);
  const renew = [], booked = [], norenew = [], snoozed = [], other = [];
  const inRenew = new Set();
  // 日付の変換は2万社だと積み重なって重いので、同じ日付・時刻は1回だけ計算する（並べ替えも日本語の照合はせず、文字の順で比べる）
  const dmC = new Map(), jdC = new Map();
  const dayMs = (d) => { let v = dmC.get(d); if (v === undefined) { v = Date.parse(d + "T00:00:00+09:00"); dmC.set(d, v); } return v; };
  const tOf = (x) => (x instanceof Date ? x.getTime() : typeof x === "number" ? x : Date.parse(x));
  const dayOf = (x) => { const t = tOf(x); const k = Math.floor((t + 9 * 3600e3) / DAY); let v = jdC.get(k); if (v === undefined) { v = jstDay(t); jdC.set(k, v); } return v; };
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const r of rows || []) {
    if (!r.live) continue;
    const a15 = r.id ? id15(r.id) : "";
    const o = (a15 && onb.get(a15)) || null;
    const lc = lastCall.get(r.aid) || null;
    const rd = renewOf(r);
    const base = { aid: r.aid, id: r.id || "", name: r.name, renew: rd, end: r.end || "", stage: r.rnStage || "", left: rd ? Math.round((dayMs(rd) - dayMs(today)) / DAY) : null,
      owner: r.owner || (o && ((o.after_onboarding_CS__r || {}).Name || (o.CS_representative__r || {}).Name)) || "",
      onb: o ? { id: o.Id, process: o.Onboarding_Process__c || "", health: o.healthscore__c || "" } : null,
      phone: phoneOf(o, r.phone), last: lc ? { at: lc.at, result: lc.result, by: lc.by_user, kind: lc.kind } : null };
    const nextAt = lc && lc.next_at ? tOf(lc.next_at) : 0;
    const snooze = nextAt > now;
    const recallDue = !!nextAt && nextAt <= now;   // かけ直す時間が来た（そのあと、まだかけていない）
    const calledToday = !!lc && !nextAt && dayOf(lc.at) === today;

    // 更新架電：更新日が今日以降の会社
    if (rd && rd >= today) {
      const from = dayMs(rd) - SCHED_WINDOW_DAYS * DAY;
      const cycle = (t) => t >= from;
      const lcCycle = lc && tOf(lc.at) >= from ? lc : null;
      if (lcCycle && lcCycle.result === "norenew") { norenew.push({ ...base }); inRenew.add(r.aid); continue; }
      // 日程：架電で決めたもの＋カレンダーの予定（更新日の120日前より後の日）
      const list = [
        ...(scheds.get(r.aid) || []).map((s) => ({ at: tOf(s.sched_at), src: "call", title: "", by: s.by_user })),
        ...(cal.get(r.aid) || []).map((e) => ({ at: tOf(e.start), src: "cal", title: e.title, by: e.who })),
      ].filter((s) => !Number.isNaN(s.at) && cycle(s.at)).sort((x, y) => x.at - y.at);
      const fut = list.find((s) => s.at >= now);
      if (fut) { booked.push({ ...base, sched: { at: new Date(fut.at).toISOString(), src: fut.src, title: fut.title, by: fut.by } }); inRenew.add(r.aid); continue; }
      // 更新管理で「日程調整済み」から先に進めてある会社も、日程は決まっている
      if (stageBooked(r.rnStage)) { booked.push({ ...base, sched: { at: r.rnAt ? new Date(r.rnAt).toISOString() : null, src: "stage", title: r.rnStage, by: r.rnBy || "" } }); inRenew.add(r.aid); continue; }
      const past = list.length ? list[list.length - 1] : null;
      let flag = "";
      if (past) {
        // 日程の日を過ぎた：その日以降に打ち合わせの記録（SF の「日付_商談_名前」）があれば済み。無ければ、もう一度かける
        const pd = dayOf(past.at);
        const held = !!o && (meets.get(o.Id) || []).some((d) => d >= pd);
        if (held) { booked.push({ ...base, sched: { at: new Date(past.at).toISOString(), src: past.src, title: past.title, by: past.by, held: true } }); inRenew.add(r.aid); continue; }
        flag = `予定日（${pd.slice(5).replace("-", "/")}）を過ぎた・打ち合わせの記録なし`;
      }
      inRenew.add(r.aid);
      if (snooze) { snoozed.push({ ...base, kind: "renew", nextAt: lc.next_at }); continue; }
      renew.push({ ...base, flag, recallDue, calledToday });
      continue;
    }
    // その他の架電：要望・問い合わせが未対応／しばらく接点がない
    const v = voices.get(r.aid);
    const lastSf = [o && o.LastActivityDate, a15 && lastAct.get(a15)].filter(Boolean).sort().pop() || "";
    const lastMine = [lc && lc.at, lastHist.get(r.aid)].filter(Boolean).map(dayOf).sort().pop() || "";
    const lastContact = [lastSf, lastMine].filter(Boolean).sort().pop() || "";
    const quiet = lastContact ? Math.round((dayMs(today) - dayMs(lastContact)) / DAY) : null;
    const reasons = [];
    if (v && v.n) reasons.push({ k: "voice", label: `要望・問い合わせが未対応 ${v.n} 件` });
    if (quiet == null ? !!r.since : quiet >= quietDays) reasons.push({ k: "quiet", label: quiet == null ? "接点の記録なし" : `接点なし ${quiet} 日` });
    if (!reasons.length) continue;
    if (snooze) { snoozed.push({ ...base, kind: "other", nextAt: lc.next_at, reasons }); continue; }
    other.push({ ...base, reasons, lastContact, quiet, voiceAt: v ? v.oldest : null, recallDue, calledToday });
  }
  const far = "9999-12-31";
  // 更新架電：かけ直しの時間が来たもの → 更新日が近い順。今日もうかけた（かけ直しの日時なし）ものは下へ
  renew.sort((a, b) => (b.recallDue - a.recallDue) || (a.calledToday - b.calledToday) || ((a.renew || far) < (b.renew || far) ? -1 : (a.renew || far) > (b.renew || far) ? 1 : 0) || byName(a, b));
  // その他：かけ直しの時間が来たもの → 要望が未対応（古いものから）→ 接点がない日が長い順
  const vAt = (x) => (x.voiceAt ? tOf(x.voiceAt) : Infinity);
  other.sort((a, b) => (b.recallDue - a.recallDue) || (a.calledToday - b.calledToday) || (vAt(a) - vAt(b)) || ((b.quiet ?? 1e9) - (a.quiet ?? 1e9)) || byName(a, b));
  booked.sort((a, b) => ((a.renew || far) < (b.renew || far) ? -1 : (a.renew || far) > (b.renew || far) ? 1 : 0));
  snoozed.sort((a, b) => String(a.nextAt).localeCompare(String(b.nextAt)));
  return { renew, booked, norenew, snoozed, other };
}

// 画面から届いた架電の記録をそろえる。おかしなところがあれば error
export function cleanLog(b, now = Date.now()) {
  b = b || {};
  const kind = KINDS[b.kind] ? b.kind : "";
  if (!kind) return { error: "更新架電か、その他の架電かが分かりません。画面を読み直してください。" };
  const result = RESULT_KEYS[kind].includes(b.result) ? b.result : "";
  if (!result) return { error: "架電の結果を選んでください。" };
  const sched = b.sched_at ? jstInput(b.sched_at) : null;
  if (result === "sched" && !sched) return { error: "決まった日程の日時を入れてください。" };
  if (sched && sched.getTime() < now - 30 * DAY) return { error: "日程の日時が古すぎます。入れ直してください。" };
  const next = b.next_at ? jstInput(b.next_at) : null;
  if (b.next_at && !next) return { error: "かけ直す日時を読めませんでした。入れ直してください。" };
  if (result === "later" && !next) return { error: "かけ直す日時を入れてください。" };
  if (next && next.getTime() < now - 3600e3) return { error: "かけ直す日時が過ぎています。これからの日時を入れてください。" };
  const c = b.contact || {};
  return { v: { kind, result, sched_at: result === "sched" ? sched : null, next_at: next, memo: para(b.memo, 2000),
    contact: { id: /^003[0-9A-Za-z]{12,15}$/.test(String(c.id || "")) ? String(c.id) : "", name: line(c.name, 80), phone: line(c.phone, 30) } } };
}
// 記録したあとに直せるところ（2026-12-23 福井さん「アポとった後に修正できるように」）：日時とメモだけ。
//   結果そのものの間違いは、更新管理の段階も動いているので「取り消す」で記録し直してもらう
export const NEXT_RESULTS = ["later", "absent", "callback", "talked"];   // 「かけ直す日時」を持てる結果
export function cleanEdit(row, b, now = Date.now()) {
  b = b || {};
  const same = (x, y) => (x ? new Date(x).getTime() : 0) === (y ? new Date(y).getTime() : 0);
  const isS = row.result === "sched", isN = NEXT_RESULTS.includes(row.result);
  const at = isS ? row.sched_at : row.next_at;
  const raw = isS ? b.sched_at : b.next_at;
  // 日時を変えていないなら、過ぎた日時でも通す（あとからメモだけ直せるように）
  const keep = !(isS || isN) || raw === undefined || (raw ? same(jstInput(raw), at) : !at);
  const { v, error } = cleanLog({ kind: row.kind, result: row.result, memo: b.memo === undefined ? row.memo : b.memo,
    sched_at: isS && !keep ? raw : jstField(row.sched_at), next_at: isN && !keep ? raw : jstField(row.next_at) }, keep ? 0 : now);
  if (error) return { error };
  if (keep) { v.sched_at = row.sched_at; v.next_at = row.next_at; }
  return { v, timeChanged: !keep, memoChanged: v.memo !== row.memo };
}
const jstField = (t) => (t ? new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(0, 16) : "");
// SF に残す活動の中身。件名は Bales と同じ「日付_電話_名前」にそろえる
export function sfTaskOf(v, { day, caller, whatId }) {
  return { WhatId: whatId, Subject: `${day}_電話_${caller}`.slice(0, 255), Status: "完了", ActivityDate: day, ...(v.contact.id ? { WhoId: v.contact.id } : {}),
    Description: [`[CS ${KINDS[v.kind]}] 結果：${RESULTS[v.result]}${v.sched_at ? `（${jstText(v.sched_at)}）` : ""}`,
      v.contact.name || v.contact.phone ? `話した相手：${[v.contact.name, v.contact.phone].filter(Boolean).join("・")}` : "",
      v.next_at ? `次にかける：${jstText(v.next_at)}` : "", v.memo ? `メモ：${v.memo}` : "", "（SHOBO の CS管理から記録）"].filter(Boolean).join("\n") };
}

// かけ直しの予定（2026-12-23 福井さん「CS管理画面からの架電の追いかけを Google カレンダーに追加する」）。
//   題名の頭の印は、打ち合わせの予定と取り違えないための目印。カレンダーを読む側（calLoad）はこの印の予定を飛ばす
//   （飛ばさないと、かけ直しを決めただけの会社が「日程調整済み」に進んでしまう）。
//   「株式会社」と「様」を題名に入れないのも同じ理由（商談の予定を拾うほかの自動処理が、法人の言葉や「…様」を商談の目印にしているため）
export const CAL_MARK = "【CS架電】";
export const CAL_MINS = 15;
const escHtml = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function calEventOf(row, name, base = "") {
  const start = new Date(row.next_at);
  const co = line(String(name || "").normalize("NFKC").replace(HOJIN, " ").replace(/合名会社|特定非営利活動法人|NPO法人/g, " ").replace(/\s+/g, " ").trim(), 80) || line(name, 80);
  return { summary: `${CAL_MARK}${co}（${KINDS[row.kind] || "架電"}のかけ直し）`, start: start.toISOString(), end: new Date(start.getTime() + CAL_MINS * 60e3).toISOString(),
    description: [`${line(name, 120)} にかけ直す`, `前回：${jstText(row.at)} ${RESULTS[row.result] || row.result}`, row.contact ? `相手：${row.contact}` : "", row.memo ? `メモ：${row.memo}` : "",
      base ? `CS管理：${base}/mccs.html` : "", "（SHOBO の CS管理から自動で追加。次の架電を記録するか、記録を取り消すと、この予定は消えます）"].filter(Boolean).map(escHtml).join("\n") };
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_calls (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, kind TEXT NOT NULL, result TEXT NOT NULL, sched_at TIMESTAMPTZ, next_at TIMESTAMPTZ,
     memo TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', by_email TEXT NOT NULL DEFAULT '', by_user TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now(),
     what_id TEXT NOT NULL DEFAULT '', sf_task_id TEXT, sf_err TEXT, undone BOOLEAN NOT NULL DEFAULT false)`,
  `ALTER TABLE mc_cs_calls ADD COLUMN IF NOT EXISTS cal_event_id TEXT`,
  `ALTER TABLE mc_cs_calls ADD COLUMN IF NOT EXISTS cal_err TEXT`,
  `CREATE INDEX IF NOT EXISTS mc_cs_calls_aid ON mc_cs_calls (aid, at DESC)`,
  `CREATE TABLE IF NOT EXISTS mc_cs_phones (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, number TEXT NOT NULL, digits TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', memo TEXT NOT NULL DEFAULT '',
     by_email TEXT NOT NULL DEFAULT '', by_user TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now(), removed BOOLEAN NOT NULL DEFAULT false, removed_by TEXT, removed_at TIMESTAMPTZ)`,
  `CREATE INDEX IF NOT EXISTS mc_cs_phones_aid ON mc_cs_phones (aid) WHERE NOT removed`,
];

// deps：CS管理（registerMcCs）から、入口の確かめ・名前・会社の確かめ・記録の足し方を受け取る
export function registerMcCsCall(app, deps) {
  const { P, guard, who, acctOf, hist, touch, csRows, renewAdvance = async () => null, members, isAdmin, sfQueryAll, sfOperator = async () => "", sfActor = async (req) => req.user, peopleOf = async () => [] } = deps;
  const createTask = deps.createTask || sfCreateTask;
  const updateTask = deps.updateTask || sfUpdateTask;
  const userIdByEmail = deps.sfUserIdByEmail || sfUserIdByEmail;
  const calEvents = deps.listCalendarEvents || listCalendarEvents;
  const calCreate = deps.createCalendarEvent || createCalendarEvent;
  const calDelete = deps.deleteCalendarEvent || deleteCalendarEvent;
  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  const g = (fn) => guard(async (req, res) => { await ready(); await fn(req, res); });
  const sfOwner = async (req) => (await sfOperator().catch(() => "")) || (await sfActor(req));

  async function quietDays() {
    const r = (await P().query(`SELECT val FROM mc_cs_conf WHERE key='call'`)).rows[0];
    const n = r && r.val && Number(r.val.quietDays);
    return Number.isInteger(n) && n >= 7 && n <= 365 ? n : QUIET_DAYS_DEFAULT;
  }

  // ---- SF の控え（10分）。古くなったら、古い控えをすぐ返して裏で読み直す ----
  const sf = { at: 0, data: null, building: null, err: "" };
  function sfLoad(req) {
    const stale = !sf.data || Date.now() - sf.at > SF_TTL;
    if (stale && !sf.building) {
      sf.building = (async () => {
        const owner = await sfOwner(req);
        const [onbRecs, acts, meetRecs] = await Promise.all([
          sfQueryAll(owner, ONB_SOQL, 20000),
          sfQueryAll(owner, ACT_SOQL, 50000).catch(() => []),
          sfQueryAll(owner, MEET_SOQL, 20000).catch(() => []),
        ]);
        const meets = new Map();
        for (const t of meetRecs || []) { const k = String(t.WhatId || ""); if (!meets.has(k)) meets.set(k, []); meets.get(k).push(String(t.ActivityDate || "")); }
        sf.data = { onb: pickOnb(onbRecs), lastAct: new Map((acts || []).filter((a) => a.LastActivityDate).map((a) => [id15(a.Id), a.LastActivityDate])), meets };
        sf.at = Date.now(); sf.err = "";
      })().catch((e) => { sf.err = String(e.message || e).slice(0, 160); console.warn("[mccscall] SF のオンボーディングを読めませんでした:", sf.err); })
        .finally(() => { sf.building = null; });
    }
    return sf.data ? Promise.resolve(sf.data) : sf.building ? sf.building.then(() => sf.data) : Promise.resolve(null);
  }

  // ---- カレンダーの控え（30分）。CS のメンバーそれぞれのカレンダーから、会社名の入った予定を拾う ----
  const cal = { at: 0, byAid: new Map(), building: null, notes: [], key: "" };
  async function csMembers() {
    const ms = await members().catch(() => []);
    return ms.filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA") && (deps.rolesFor ? deps.rolesFor(m) : []).includes("cs"));
  }
  function calLoad(req, companies) {
    const key = companies.length + ":" + (companies[0] || {}).aid;
    if ((Date.now() - cal.at > CAL_TTL || cal.key !== key) && !cal.building) {
      cal.building = (async () => {
        const ms = await csMembers();
        const match = makeMatcher(companies);
        const timeMin = new Date(Date.now() - SCHED_WINDOW_DAYS * DAY).toISOString(), timeMax = new Date(Date.now() + 400 * DAY).toISOString();
        const byAid = new Map(), notes = [];
        for (const m of ms) {
          let evs = null;
          // 本人が kinbot で Google をつないでいれば本人の鍵で。つないでいなければ、開いた人の鍵で（社内で予定が見えるとき）
          try { evs = await calEvents(m.email, "primary", { timeMin, timeMax }); }
          catch { try { if (req.user && req.user !== m.email) evs = await calEvents(req.user, m.email, { timeMin, timeMax }); } catch {} }
          if (!evs) { notes.push(m.name || m.email); continue; }
          let i = 0;
          for (const e of evs) {
            if (++i % 200 === 0) await yieldNow();
            if (!e.start || e.selfResponse === "declined") continue;
            if (String(e.title || "").startsWith(CAL_MARK)) continue;   // 自分たちが入れた「かけ直し」の予定は、打ち合わせではない
            for (const aid of match(e.title)) {
              if (!byAid.has(aid)) byAid.set(aid, []);
              const list = byAid.get(aid);
              if (!list.some((x) => x.id === e.id)) list.push({ id: e.id, title: line(e.title, 120), start: e.start, who: m.name || m.email });
            }
          }
        }
        Object.assign(cal, { at: Date.now(), byAid, notes, key });
      })().catch((e) => { console.warn("[mccscall] カレンダーを読めませんでした:", String(e.message || e).slice(0, 160)); cal.at = Date.now(); })
        .finally(() => { cal.building = null; });
    }
    // はじめの1回だけ読み終わるのを待つ（そのあとは古い控えを返して裏で読む）
    return cal.at ? Promise.resolve(cal) : cal.building ? cal.building.then(() => cal) : Promise.resolve(cal);
  }

  async function dbParts() {
    const [lc, sc, vo, lh] = await Promise.all([
      P().query(`SELECT DISTINCT ON (aid) aid, kind, result, next_at, at, by_user FROM mc_cs_calls WHERE NOT undone ORDER BY aid, at DESC, id DESC`),
      P().query(`SELECT aid, sched_at, by_user FROM mc_cs_calls WHERE NOT undone AND result='sched' AND sched_at > now() - interval '${SCHED_WINDOW_DAYS + 30} days'`),
      P().query(`SELECT aid, count(*)::int AS n, min(created_at) AS oldest FROM mc_cs_voices WHERE status='open' GROUP BY aid`),
      P().query(`SELECT aid, max(at) AS at FROM mc_cs_history WHERE kind IN ('memo','call') GROUP BY aid`),
    ]);
    const scheds = new Map();
    for (const s of sc.rows) { if (!scheds.has(s.aid)) scheds.set(s.aid, []); scheds.get(s.aid).push(s); }
    return { lastCall: new Map(lc.rows.map((r) => [r.aid, r])), scheds, voices: new Map(vo.rows.map((r) => [r.aid, r])), lastHist: new Map(lh.rows.map((r) => [r.aid, r.at])) };
  }

  // ---- キュー ----
  //   作った答えは、だれかが記録する（qv が進む）・SF やカレンダーを読み直す・30秒たつ、まで使い回す（同時に開かれても作るのは1回）
  let qv = 0; const qc = { key: "", at: 0, p: null };
  async function queueOf(req) {
    const key = [qv, sf.at, cal.at].join(":");
    if (qc.p && qc.key === key && Date.now() - qc.at < 30e3) return qc.p;
    Object.assign(qc, { key, at: Date.now(), p: (async () => {
      const { rows, sfBase } = await csRows(req);
      const live = rows.filter((r) => r.live);
      const [sfd, c, parts, qd] = await Promise.all([sfLoad(req), calLoad(req, live.map((r) => ({ aid: r.aid, name: r.name }))), dbParts(), quietDays()]);
      await yieldNow();
      return { q: buildQueues({ rows: live, ...(sfd || {}), cal: c.byAid, ...parts, quietDays: qd }), sfd, c, qd, sfBase };
    })() });
    qc.p.catch(() => { qc.p = null; });
    return qc.p;
  }
  app.get("/api/mochica/cs/call/queue", g(async (req, res) => {
    if (req.query.fresh === "1") qv++;
    const { q, sfd, c, qd, sfBase } = await queueOf(req);
    const notes = [];
    if (!sfd) notes.push(`SF のオンボーディングを読めませんでした${sf.err ? `（${sf.err}）` : ""}。担当・フェーズ・電話は顧客リストの値で出しています。少し待ってから「読み直す」を押してください。`);
    if (c.notes.length) notes.push(`${c.notes.join("・")} さんのカレンダーを読めませんでした（kinbot で Google をつないでいないため）。この人の予定は「日程あり」に数えていません。`);
    res.json({ ok: true, ...q, results: RESULTS, resultKeys: RESULT_KEYS, kinds: KINDS, quietDays: qd, windowDays: SCHED_WINDOW_DAYS, sfBase: sfBase || "",
      sfAt: sf.at ? new Date(sf.at).toISOString() : null, calAt: cal.at ? new Date(cal.at).toISOString() : null, notes, admin: !!isAdmin(req) });
  }));

  // ---- 追加した電話番号（読む・足す・外す）----
  const PH_SEL = `SELECT id, aid, number, who, memo, by_user, by_email, at FROM mc_cs_phones`;
  const phonesOf = async (aid) => (await P().query(PH_SEL + ` WHERE aid=$1 AND NOT removed ORDER BY id LIMIT 30`, [aid])).rows;
  // その会社でもう出ている番号：顧客リストの電話・SF の控え（オンボーディングの窓口・担当・会社の電話）・開いたときに読んだ取引先責任者・追加済みの番号
  function knownPhones(acct, added) {
    const r = acct.row || {}; const out = [];
    const add = (number, label) => { if (number) out.push({ number: String(number), label }); };
    add(r.phone, "会社の電話");
    const o = sf.data && r.id ? sf.data.onb.get(id15(r.id)) : null;
    if (o) { const f = o.front_PIC__r || {}, c = o.Contact_name__r || {}; add(f.Phone, f.Name); add(f.MobilePhone, f.Name); add(c.Phone, c.Name); add(c.MobilePhone, c.Name); add(o.corporate_phone__c, "会社の電話"); }
    const hit = detailCache.get(acct.aid);
    for (const c of (hit && hit.v.contacts) || []) { add(c.Phone, c.Name); add(c.MobilePhone, c.Name); }
    for (const p of added) add(p.number, `${p.who}（追加した番号）`);
    return out;
  }
  app.post("/api/mochica/cs/call/account/:aid/phones", g(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const added = await phonesOf(acct.aid);
    if (added.length >= 30) return res.status(400).json({ error: "1社に足せる番号は30件までです。使わない番号を外してから足してください。" });
    const { v, error, dup } = cleanPhone(req.body, knownPhones(acct, added));
    if (error) return res.status(dup ? 409 : 400).json({ error });
    const by = await who(req);
    const item = (await P().query(`INSERT INTO mc_cs_phones (aid, number, digits, who, memo, by_email, by_user) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, aid, number, who, memo, by_user, by_email, at`,
      [acct.aid, v.number, v.digits, v.who, v.memo, String(req.user).toLowerCase(), by])).rows[0];
    await hist(acct.aid, by, "edit", `電話番号を追加：${v.who} ${v.number}${v.memo ? `（${v.memo}）` : ""}`).catch(() => {});
    res.json({ ok: true, item });
  }));
  // 外す：足した本人か管理者だけ（打ちまちがいを直すため）。行は消さずに印を付ける
  app.post("/api/mochica/cs/call/phones/:id/remove", g(async (req, res) => {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) && id > 0 ? (await P().query(PH_SEL + ` WHERE id=$1 AND NOT removed`, [id])).rows[0] : null;
    if (!row) return res.status(404).json({ error: "その番号は見つかりませんでした（もう外してあるかもしれません）。画面を読み直してください。" });
    const acct = await acctOf(req, row.aid);
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。" });
    if (row.by_email !== String(req.user).toLowerCase() && !isAdmin(req)) return res.status(403).json({ error: "番号を外せるのは、足した本人か管理者だけです。" });
    const by = await who(req);
    await P().query(`UPDATE mc_cs_phones SET removed=true, removed_by=$2, removed_at=now() WHERE id=$1`, [id, by]);
    await hist(row.aid, by, "edit", `電話番号を外した：${row.who} ${row.number}`).catch(() => {});
    res.json({ ok: true });
  }));

  // ---- 1社の中身（架電のときに見るもの）：会社の今の状態・先方の人・これまでのやり取り ----
  const detailCache = new Map();
  app.get("/api/mochica/cs/call/account/:aid", g(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const r = acct.row; const aid = acct.aid; const sfId = r.id ? id15(r.id) : "";
    let sfPart = { onbs: [], contacts: [], tasks: [], events: [], opps: [], err: "" };
    if (sfId) {
      const hit = detailCache.get(aid);
      if (hit && Date.now() - hit.at < DETAIL_TTL && req.query.fresh !== "1") sfPart = hit.v;
      else {
        try {
          const owner = await sfOwner(req);
          const onbs = await sfQueryAll(owner, `SELECT Id, Name, Onboarding_Process__c, finish_onboarding__c, OB_Cancellation__c, healthscore__c, Probability__c, CS_representative__r.Name, after_onboarding_CS__r.Name,
            MOCHICA_plan__c, Plan__c, fix_billing_start_date__c, Paid_operation_start_2__c, Paid_operation_end2__c, memo__c, message_sending__c, hearing_memo__c, expectation__c, freememo__c,
            new_goal__c, hiring_target2__c, WEB_entry_num__c, num_job_offers_made__c, num_offer_acceptances__c, total_num_contacts2__c, Recruitment_method__c, used_memo__c,
            ob1_memo__c, ob2_memo__c, ob3_memo__c, ob4_memo__c, nextaction__c, Last_follow_date__c, Closing_month__c, Budget_month__c, Field27__c, Field28__c, RIsalesname__c, winopp_owner__c,
            front_PIC__c, front_PIC__r.Name, Contact_name__c, Contact_name__r.Name, CreatedDate, Onboarding_finishdate__c, LastActivityDate
            FROM Onboading__c WHERE Account__c = ${soqlId(sfId)} ORDER BY CreatedDate DESC LIMIT 3`.replace(/\s+/g, " "), 3);
          const ids = (onbs || []).map((o) => soqlId(o.Id));
          const what = ids.length ? `(WhatId IN (${ids.join(",")}) OR AccountId = ${soqlId(sfId)})` : `AccountId = ${soqlId(sfId)}`;
          const [contacts, tasks, events, opps] = await Promise.all([
            sfQueryAll(owner, `SELECT Id, Name, Title, Department, Phone, MobilePhone, Email FROM Contact WHERE AccountId = ${soqlId(sfId)} ORDER BY LastModifiedDate DESC LIMIT 15`, 15).catch(() => []),
            sfQueryAll(owner, `SELECT Id, Subject, Description, ActivityDate, CreatedDate, Owner.Name, What.Type FROM Task WHERE ${what} ORDER BY CreatedDate DESC LIMIT 40`, 40).catch(() => []),
            sfQueryAll(owner, `SELECT Id, Subject, StartDateTime, Owner.Name FROM Event WHERE ${what} ORDER BY StartDateTime DESC LIMIT 15`, 15).catch(() => []),
            sfQueryAll(owner, `SELECT Id, Name, StageName, CloseDate, Amount, RecordType.Name FROM Opportunity WHERE AccountId = ${soqlId(sfId)} AND RecordType.Name IN ('新規','リピート用','追加商談_MOCHICA','MOCHICA（キャンセル）') ORDER BY CloseDate DESC LIMIT 8`, 8).catch(() => []),
          ]);
          sfPart = { onbs: onbs || [], contacts: contacts || [], tasks: (tasks || []).map((t) => ({ ...t, Description: para(t.Description, 600) })), events: events || [], opps: opps || [], err: "" };
          detailCache.set(aid, { at: Date.now(), v: sfPart });
          if (detailCache.size > 300) detailCache.delete(detailCache.keys().next().value);
        } catch (e) { sfPart.err = String(e.message || e).slice(0, 160); }
      }
    }
    const [calls, hs, vs, ts, a, ph, people] = await Promise.all([
      P().query(`SELECT id, kind, result, sched_at, next_at, memo, contact, by_user, by_email, at, what_id, sf_task_id, sf_err, undone, cal_event_id, cal_err FROM mc_cs_calls WHERE aid=$1 ORDER BY at DESC, id DESC LIMIT 60`, [aid]),
      P().query(`SELECT id, at, by_user, kind, body FROM mc_cs_history WHERE aid=$1 AND kind <> 'call' ORDER BY id DESC LIMIT 60`, [aid]),
      P().query(`SELECT id, kind, title, detail, status, created_by, created_at FROM mc_cs_voices WHERE aid=$1 AND status='open' ORDER BY id DESC LIMIT 30`, [aid]),
      P().query(`SELECT id, title, to_char(due,'YYYY-MM-DD') AS due, assignee FROM mc_cs_tasks WHERE aid=$1 AND status='open' ORDER BY due NULLS LAST, id DESC LIMIT 30`, [aid]),
      P().query(`SELECT cs_owner, phase, rank, next_action, to_char(next_due,'YYYY-MM-DD') AS next_due, memo FROM mc_cs_accounts WHERE aid=$1`, [aid]),
      phonesOf(aid), peopleOf(aid),
    ]);
    res.json({ ok: true, aid, name: acct.name, row: { id: r.id || "", renew: r.renew || "", renewStage: r.renewStage || "", won: r.won || "", wonType: r.wonType || "", since: r.since || "",
      industry: r.industry || "", emp: r.emp ?? null, pref: r.pref || "", phone: r.phone || "", web: r.web || "", sfOwner: r.owner || "", state: r.state || "" },
      cs: a.rows[0] || null, sf: sfPart, phones: ph, people, calls: calls.rows, history: hs.rows, voices: vs.rows, tasks: ts.rows, cal: cal.byAid.get(aid) || [],
      results: RESULTS, resultKeys: RESULT_KEYS, kinds: KINDS });
  }));

  // ---- 記録する（DB に残し、SF のオンボーディングに活動を書く）----
  async function writeSf(req, row, acct, v) {
    const sfId = acct.row && acct.row.id ? id15(acct.row.id) : "";
    if (!sfId) return { ok: false, err: "SF の取引先が無い会社なので、SF には残していません（SHOBO にだけ残しました）。" };
    const sfd = await sfLoad(req).catch(() => null);
    const cached = detailCache.get(acct.aid);
    const onb = (sfd && sfd.onb.get(sfId)) || (cached && cached.v.onbs[0]) || null;
    const whatId = onb ? onb.Id : sfId;
    const day = jstDay(new Date(row.at).getTime());
    try {
      const actor = await sfActor(req);
      const task = sfTaskOf(v, { day, caller: row.by_user, whatId });
      // SF につないでいない人の代わりに別の人の鍵で書くときは、活動の持ち主を本人にする
      if (actor && actor !== req.user) { const uid = await userIdByEmail(actor, req.user).catch(() => ""); if (uid) task.OwnerId = uid; }
      const t = await createTask(actor, task);
      const tid = (t && (t.id || t.Id)) || "";
      if (!tid) throw new Error("SF から活動の番号が返ってきませんでした");
      await P().query(`UPDATE mc_cs_calls SET sf_task_id=$2, sf_err=NULL, what_id=$3 WHERE id=$1`, [row.id, tid, whatId]);
      detailCache.delete(acct.aid);
      return { ok: true, where: onb ? "オンボーディング" : "取引先", taskId: tid };
    } catch (e) {
      const err = String(e.message || e).slice(0, 300);
      await P().query(`UPDATE mc_cs_calls SET sf_err=$2, what_id=$3 WHERE id=$1`, [row.id, err, whatId]).catch(() => {});
      console.error("[mccscall] SF に活動を書けませんでした", row.id, err);
      return { ok: false, err: `SF に書けませんでした（${err.slice(0, 120)}）。SHOBO には残してあります。あとで「SF に書き直す」を押してください。` };
    }
  }
  // 直した記録の中身で、SF の活動の説明を書きかえる（件名・日付・相手は変わらないので送らない）
  async function fixSf(req, row) {
    const v = { kind: row.kind, result: row.result, sched_at: row.sched_at, next_at: row.next_at, memo: row.memo, contact: { id: "", name: row.contact || "", phone: "" } };
    try {
      await updateTask(await sfActor(req), row.sf_task_id, { Description: sfTaskOf(v, { day: "", caller: "", whatId: "" }).Description });
      await P().query(`UPDATE mc_cs_calls SET sf_err=NULL WHERE id=$1`, [row.id]);
      detailCache.delete(row.aid);
      return { ok: true };
    } catch (e) {
      const err = String(e.message || e).slice(0, 300);
      await P().query(`UPDATE mc_cs_calls SET sf_err=$2 WHERE id=$1`, [row.id, err]).catch(() => {});
      console.error("[mccscall] SF の活動を直せませんでした", row.id, err);
      return { ok: false, err: `SF の活動は直せませんでした（${err.slice(0, 120)}）。SHOBO は直してあります。あとで「SF に書き直す」を押してください。` };
    }
  }
  const CALL_SEL = `SELECT id, aid, kind, result, sched_at, next_at, memo, contact, by_user, by_email, at, what_id, sf_task_id, sf_err, undone, cal_event_id, cal_err FROM mc_cs_calls`;

  // ---- かけ直しの日時を、記録した本人の Google カレンダーに入れる（2026-12-23 福井さん）----
  //   「いま正しい形」にそろえる作り：その会社のいちばん新しい記録が本人のもので、かけ直しの日時がこれからなら予定を1つ置き、
  //   それより前の記録で入れた「これからの予定」は消す。記録・取り消し・入れ直しのどこから呼んでも同じ結果になる。
  //   消すのは、この処理が作って番号を控えてある、本人の、まだ来ていない予定だけ（ほかの人の予定・手で入れた予定・過ぎた予定には触らない）
  const calBusy = new Map();
  //   redo：直した記録（{ id, was＝直す前のかけ直しの日時 }）。その記録の予定は作り直す
  function calSync(aid, name, email, redo = null) {
    const key = aid + "|" + email;   // 同じ会社・同じ人の分は順番に（同時に動くと予定が2つできるため）
    const p = (calBusy.get(key) || Promise.resolve()).then(() => calSync1(aid, name, email, redo))
      .catch((e) => { console.error("[mccscall] かけ直しの予定をそろえられませんでした", aid, String(e.message || e).slice(0, 160)); return { ok: false, err: "Google カレンダーに入れられませんでした。架電の記録は残っています。" }; });
    calBusy.set(key, p);
    p.finally(() => { if (calBusy.get(key) === p) calBusy.delete(key); });
    return p;
  }
  async function calSync1(aid, name, email, redo) {
    let redone = 0;
    if (redo) {
      const o = (await P().query(`SELECT cal_event_id FROM mc_cs_calls WHERE id=$1`, [redo.id])).rows[0];
      if (o && o.cal_event_id) {
        // 過ぎた予定は残す（番号だけ外して、新しい日時の予定を別に作る）
        const past = !redo.was || new Date(redo.was).getTime() <= Date.now();
        if (!past && !(await calDelete(email, o.cal_event_id).catch(() => false))) return { ok: false, err: "Google カレンダーの予定は前のままです（消せませんでした）。Google カレンダーで直してください。" };
        if (!past) redone = 1;
        await P().query(`UPDATE mc_cs_calls SET cal_event_id=NULL WHERE id=$1`, [redo.id]);
      }
    }
    const last = (await P().query(CALL_SEL + ` WHERE aid=$1 AND NOT undone ORDER BY at DESC, id DESC LIMIT 1`, [aid])).rows[0];
    const want = last && last.by_email === email && last.next_at && new Date(last.next_at).getTime() > Date.now() ? last : null;
    const olds = (await P().query(`SELECT id, cal_event_id FROM mc_cs_calls WHERE aid=$1 AND by_email=$2 AND cal_event_id IS NOT NULL AND next_at > now() AND id <> $3`, [aid, email, want ? want.id : 0])).rows;
    let removed = redone, left = 0;
    for (const o of olds) {
      const gone = await calDelete(email, o.cal_event_id).catch(() => false);
      if (gone) { removed++; await P().query(`UPDATE mc_cs_calls SET cal_event_id=NULL WHERE id=$1`, [o.id]); } else left++;
    }
    const note = left ? "前のかけ直しの予定をカレンダーから消せませんでした。要らなければ Google カレンダーで消してください。" : "";
    if (!want) return removed || left ? { ok: !left, removed, err: note } : null;
    if (want.cal_event_id) return { ok: !left, at: want.next_at, removed, err: note };
    try {
      const ev = await calCreate(email, { ...calEventOf(want, name, String(process.env.PUBLIC_URL || "").replace(/\/+$/, "")), guests: [], sendUpdates: "none" });
      if (!ev || !ev.id) throw new Error("Google から予定の番号が返ってきませんでした");
      await P().query(`UPDATE mc_cs_calls SET cal_event_id=$2, cal_err=NULL WHERE id=$1`, [want.id, ev.id]);
      return { ok: !left, at: want.next_at, removed, err: note };
    } catch (e) {
      const err = String(e.message || e).slice(0, 300);
      await P().query(`UPDATE mc_cs_calls SET cal_err=$2 WHERE id=$1`, [want.id, err]).catch(() => {});
      console.error("[mccscall] かけ直しの予定を作れませんでした", want.id, err);
      return { ok: false, removed, err: (/未連携|refresh 4|権限がありません/.test(err) ? "Google カレンダーに入れられませんでした。kinbot の設定 → 連携 で Google をつなぎ直してから、「カレンダーに入れる」を押してください。"
        : `Google カレンダーに入れられませんでした（${err.slice(0, 80)}）。あとで「カレンダーに入れる」を押してください。`) + note };
    }
  }
  app.post("/api/mochica/cs/call/log", g(async (req, res) => {
    const b = req.body || {};
    const acct = await acctOf(req, String(b.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const { v, error } = cleanLog(b);
    if (error) return res.status(400).json({ error });
    // 同じ人が同じ会社に、10秒以内に同じ結果を2回送ったら（二度押し）、1回目を返す
    const dup = (await P().query(CALL_SEL + ` WHERE aid=$1 AND by_email=$2 AND result=$3 AND at > now() - interval '10 seconds' AND NOT undone ORDER BY id DESC LIMIT 1`, [acct.aid, String(req.user).toLowerCase(), v.result])).rows[0];
    if (dup) return res.json({ ok: true, item: dup, sf: { ok: !!dup.sf_task_id, dup: true } });
    const by = await who(req);
    const row = (await P().query(`INSERT INTO mc_cs_calls (aid, kind, result, sched_at, next_at, memo, contact, by_email, by_user) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [acct.aid, v.kind, v.result, v.sched_at, v.next_at, v.memo, [v.contact.name, v.contact.phone].filter(Boolean).join("・"), String(req.user).toLowerCase(), by])).rows[0];
    await hist(acct.aid, by, "call", `${KINDS[v.kind]}：${RESULTS[v.result]}${v.sched_at ? `（${jstText(v.sched_at)}）` : ""}${v.next_at ? `／次にかける ${jstText(v.next_at)}` : ""}${v.memo ? `\n${v.memo}` : ""}`);
    // 更新架電なら、更新管理の段階も前へ進める（日程確定→日程調整済み／それ以外→アプローチ中。更新しない意向は段階を動かさない）
    //   更新管理の行から開いたときは、その行の更新月（来期の行なら来期）を進める（2026-12-21 福井さん「更新管理の企業から架電画面へ」）
    const cycle = /^\d{4}-\d{2}$/.test(String(b.cycle || "")) ? String(b.cycle) : undefined;
    const adv = v.kind === "renew" && v.result !== "norenew" ? await renewAdvance(acct, v.result === "sched" ? "日程調整済み" : "アプローチ中", by, { cycle }).catch(() => null) : null;
    touch(); qv++;
    const [sfr, calr] = await Promise.all([writeSf(req, row, acct, v), calSync(acct.aid, acct.name, row.by_email)]);
    res.json({ ok: true, cal: calr, item: (await P().query(CALL_SEL + ` WHERE id=$1`, [row.id])).rows[0], sf: sfr, stage: adv });
  }));
  // SF に書けなかった記録を、もう一度書く
  app.post("/api/mochica/cs/call/:id/sf-retry", g(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "どの記録かが分かりません。画面を読み直してください。" });
    const row = (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!row || row.undone) return res.status(404).json({ error: "その記録は見つかりませんでした。画面を読み直してください。" });
    if (row.sf_task_id) return res.json({ ok: true, sf: row.sf_err ? await fixSf(req, row) : { ok: true, already: true } });
    const acct = await acctOf(req, row.aid);
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。" });
    const [cn, cp] = String(row.contact || "").split("・");
    const v = { kind: row.kind, result: row.result, sched_at: row.sched_at, next_at: row.next_at, memo: row.memo, contact: { id: "", name: cn || "", phone: cp || "" } };
    res.json({ ok: true, sf: await writeSf(req, row, acct, v) });
  }));
  // かけ直しの予定を、あとからカレンダーに入れる（Google をつなぎ直したあと・前の記録の分）
  app.post("/api/mochica/cs/call/:id/cal-retry", g(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "どの記録かが分かりません。画面を読み直してください。" });
    const row = (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!row || row.undone) return res.status(404).json({ error: "その記録は見つかりませんでした。画面を読み直してください。" });
    if (row.by_email !== String(req.user).toLowerCase() && !isAdmin(req)) return res.status(403).json({ error: "カレンダーに入れられるのは、記録した本人（か管理者）だけです。" });
    const acct = await acctOf(req, row.aid);
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。" });
    const r = await calSync(acct.aid, acct.name, row.by_email);
    const cur = (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!cur.cal_event_id && !(r && r.err)) return res.status(400).json({ error: "かけ直す日時が過ぎているか、このあとに新しい架電の記録があるので、カレンダーには入れませんでした。" });
    res.json({ ok: true, cal: r });
  }));
  // 記録の日時・メモを直す（本人か管理者）。日程はあとから変わることもあるので、取り消しとちがい、その日を過ぎても直せる
  app.post("/api/mochica/cs/call/:id/edit", g(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "どの記録かが分かりません。画面を読み直してください。" });
    const row = (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!row || row.undone) return res.status(404).json({ error: "その記録は見つかりませんでした。画面を読み直してください。" });
    if (row.by_email !== String(req.user).toLowerCase() && !isAdmin(req)) return res.status(403).json({ error: "直せるのは、記録した本人（か管理者）だけです。" });
    const { v, error, timeChanged, memoChanged } = cleanEdit(row, req.body);
    if (error) return res.status(400).json({ error });
    if (!timeChanged && !memoChanged) return res.json({ ok: true, changed: false, item: row });
    const now = (await P().query(`UPDATE mc_cs_calls SET sched_at=$2, next_at=$3, memo=$4 WHERE id=$1 AND NOT undone RETURNING *`, [id, v.sched_at, v.next_at, v.memo])).rows[0];
    if (!now) return res.status(404).json({ error: "その記録は取り消されています。画面を読み直してください。" });
    const t = (x) => (x ? jstText(x) : "なし");
    const was = row.result === "sched" ? row.sched_at : row.next_at, to = row.result === "sched" ? now.sched_at : now.next_at;
    await hist(row.aid, await who(req), "call", `架電の記録を直した：${RESULTS[row.result] || row.result}（${jstText(row.at)} の記録）${timeChanged ? `\n日時：${t(was)} → ${t(to)}` : ""}${memoChanged ? `\nメモ：${now.memo || "（空にした）"}` : ""}`);
    touch(); qv++;
    // かけ直しの予定は、メモも中に書いてあるので、メモだけ直したときも作り直す。日程確定の記録はカレンダーに入れていないので触らない
    const ac = await acctOf(req, row.aid).catch(() => null);
    const [sfr, calr] = await Promise.all([row.sf_task_id ? fixSf(req, now) : null,
      row.next_at || now.next_at ? calSync(row.aid, (ac && ac.name) || row.aid, row.by_email, { id, was: row.next_at }) : null]);
    res.json({ ok: true, changed: true, item: (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0], sf: sfr, cal: calr });
  }));
  // まちがえた記録を取り消す（本人だけ・その日のうち）。行は消さず印を付ける。SF の活動は消さないので、要るときは SF で消してもらう
  app.post("/api/mochica/cs/call/:id/undo", g(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "どの記録かが分かりません。画面を読み直してください。" });
    const row = (await P().query(CALL_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!row || row.undone) return res.status(404).json({ error: "その記録は見つかりませんでした。画面を読み直してください。" });
    if (row.by_email !== String(req.user).toLowerCase() && !isAdmin(req)) return res.status(403).json({ error: "取り消せるのは、記録した本人（か管理者）だけです。" });
    if (jstDay(new Date(row.at).getTime()) !== jstDay(Date.now()) && !isAdmin(req)) return res.status(400).json({ error: "取り消せるのは、記録したその日のうちだけです。管理者に頼んでください。" });
    await P().query(`UPDATE mc_cs_calls SET undone=true WHERE id=$1`, [id]);
    await hist(row.aid, await who(req), "call", `架電の記録を取り消した：${RESULTS[row.result] || row.result}（${jstText(row.at)} の記録）`);
    touch(); qv++;
    // 取り消した記録の予定を消し、1つ前の記録のかけ直しがまだ先なら、その予定を戻す
    const ac = await acctOf(req, row.aid).catch(() => null);
    const calr = await calSync(row.aid, (ac && ac.name) || row.aid, row.by_email);
    const notes = [calr && calr.err ? calr.err : calr && calr.removed ? "Google カレンダーのかけ直しの予定も消しました。" : "", row.sf_task_id ? "SF の活動は残っています。要らなければ SF で消してください。" : "",
      row.kind === "renew" && row.result !== "norenew" ? "更新管理の段階は戻していません。違っていれば「更新管理」で戻してください。" : ""].filter(Boolean);
    res.json({ ok: true, sfNote: notes.join("") });
  }));
  // 「しばらく接点がない」の日数（管理者）
  app.put("/api/mochica/cs/call/conf", g(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "日数を変えられるのは管理者だけです。" });
    const n = Number((req.body || {}).quietDays);
    if (!Number.isInteger(n) || n < 7 || n > 365) return res.status(400).json({ error: "日数は 7〜365 の数で入れてください。" });
    await P().query(`INSERT INTO mc_cs_conf (key, val, updated_by) VALUES ('call', $1::jsonb, $2) ON CONFLICT (key) DO UPDATE SET val = EXCLUDED.val, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify({ quietDays: n }), await who(req)]);
    qv++;
    res.json({ ok: true, quietDays: n });
  }));

  // ---- 来期以降の更新：打ち合わせの予定がある会社は「日程調整済み」へ進める（2026-12-16 福井さん）----
  //   予定はカレンダーの控え（30分）と架電の「日程確定」。前へだけ進め、活動記録に「打ち合わせの予定から」と残す。
  //   CS管理を開いたついでに裏で動かす（30分に1回）。管理者は /api/mochica/cs/renew/book-next で、下見（dry）と今すぐの実行ができる
  const BOOK_BY = "自動（打ち合わせの予定）";
  const book = { at: 0, running: null, last: null };
  const ymdHm = (iso) => { const d = new Date(Date.parse(iso) + 9 * 3600e3); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
  async function bookSweep(req, dry) {
    await ready();
    const { rows } = await csRows(req);
    const live = rows.filter((r) => r.live);
    const [c, sc, sh, rn] = await Promise.all([calLoad(req, live.map((r) => ({ aid: r.aid, name: r.name }))),
      P().query(`SELECT aid, sched_at, by_user FROM mc_cs_calls WHERE NOT undone AND result='sched' AND sched_at > now()`),
      P().query(`SELECT aid, cycle, name FROM mc_cs_sheet`), P().query(`SELECT aid, cycle, stage, kakudo FROM mc_cs_renew`)]);
    await yieldNow();
    const scheds = new Map();
    for (const x of sc.rows) { if (!scheds.has(x.aid)) scheds.set(x.aid, []); scheds.get(x.aid).push(x); }
    const items = nextTermItems({ rows, sheet: sh.rows, renew: rn.rows });
    const hits = nextTermBooked({ items, scheds, cal: c.byAid });
    const done = [];
    if (!dry) {
      for (const h of hits) {
        const why = `打ち合わせの予定 ${ymdHm(h.sched.at)}${h.sched.title ? `「${line(h.sched.title, 60)}」` : "（架電の日程確定）"}から`;
        const r = await renewAdvance({ aid: h.aid, name: h.name }, "日程調整済み", BOOK_BY, { cycle: h.cycle, why }).catch((e) => { console.warn("[mccscall] 来期の段階を進められませんでした:", h.aid, String(e.message || e).slice(0, 120)); return null; });
        if (r) done.push({ ...h, from: r.from });
      }
      if (done.length) { qv++; touch(); console.log(`[mccscall] 来期の打ち合わせ予定から ${done.length} 社を「日程調整済み」へ進めた`); }
    }
    return { at: new Date().toISOString(), items: items.length, hits, done, calAt: c.at ? new Date(c.at).toISOString() : null, calNotes: c.notes || [] };
  }
  function kickBook(req) {
    if (book.running || Date.now() - book.at < CAL_TTL) return;
    book.at = Date.now();
    book.running = bookSweep(req, false).then((r) => { book.last = r; })
      .catch((e) => console.warn("[mccscall] 来期の打ち合わせ予定を見られませんでした:", String(e.message || e).slice(0, 160)))
      .finally(() => { book.running = null; });
  }
  app.post("/api/mochica/cs/renew/book-next", g(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "まとめて進められるのは管理者だけです。" });
    if (book.running) await book.running.catch(() => null);
    const dry = !!(req.body || {}).dry;
    const r = await bookSweep(req, dry);
    if (!dry) { book.at = Date.now(); book.last = r; }
    res.json({ ok: true, dry, ...r });
  }));
  return { kickBook };
}
