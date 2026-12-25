// kinbot for MOCHICA：架電の「掛け直しの設計」と「かける順番」（2026-11-19 福井さん「架電を科学的にアポが取れるものに」）
//
// なぜ作ったか：
//   これまでの掛け直しは「2時間後に何度でも」で、回数の上限も、時間帯の考えも無かった。
//   ナレッジ資料（テレアポ成功の科学的ナレッジまとめ）と MOCHICA のテレアポ科学化（探索問題・時間軸）に合わせて、次の3つを決める。
//     ① 掛け直しの型：1〜2日あけて、前回と違う時間帯に、担当者に届かないまま 8回 になったら一度休ませる
//        （資料：1リード6〜8回・間隔1〜2日が最も接触率が高い。7回を超えると接触率が落ちる。93%の成約は6回目以降のフォロー後）
//     ② 時間帯：つながりやすい時間は MOCHICA 自身の記録（担当者と話せた割合）から出す。記録が少ないうちは資料の目安で補う
//        （資料：始業直後と終業前が平均より約47%つながりやすい）
//     ③ 順番：約束の掛け直し → 時刻が来た掛け直し → ホット度・検討時期・在席時間の合う順
//   「科学的」にするため、数字の根拠と、自分たちの記録で確かめる道具（何回目の架電でアポが取れたか）を画面に出す。
//
// 根拠の強さ（MOCHICA 科学化の印）：①②の上限・間隔・始業前後の目安は資料（★★ 他社の大規模データ）。
//   ③の点の重みは経験則（★）。自分たちの記録で確かめて、合わなければ直す前提。
//
// DB も通信も使わない純粋な関数だけにして、node で直接試せるようにしている（mchot.js と同じ作り）。
import { mqlPoints } from "./mcmql.js";
import { OUT_DAYS } from "./mccallable.js";   // かけるリストの「最近かけた」の日数（2026-12-14。受付ブロックの掛け直しも同じ日数）   // 優先条件（失注の新しさ・前回の結果など）の点（2026-11-23）

// ---- 掛け直しの型（ここの数字を変えると、全員の次の掛け直しから変わる） ----
export const CADENCE = {
  maxMiss: 8,                    // 担当者に届かないまま続けて掛ける回数の上限（資料：6〜8回。8回で一度休ませる）
  gapDays: [1, 1, 1, 1, 1, 2, 2], // 次に掛けるまでの営業日（資料：1〜2日。6回目以降は少しあける）
  parkDays: 45,                  // 休ませる日数（相手の採用の時期が動くのを待って、時期を変えて再開）
  firstHour: 9, lastHour: 17,    // 掛ける時間帯（日本時間・開始の時）
  // 資料の「8〜9時と16〜17時が平均より約47%つながりやすい」を、日本の営業時間に置き換えた見立て（始業直後＝9時台、終業前＝16時台）。
  // 実測が貯まるほど実測が優先される（weight は「実測 weight 件ぶんの重み」）
  prior: { boost: { 9: 1.47, 16: 1.47 }, weight: 30 },
};
// 数字の目安（資料：B2B のコールドコール→商談化率の平均 2〜3%、上位 5〜8%）
export const BENCH = { avg: [0.02, 0.03], top: 0.05 };
// 人が決めた掛け直しの印（約束の掛け直しは、自動の掛け直しより先に並べる）
export const WHY_HUMAN = "記録した人が決めた時刻";

// ---- 日本時間の道具 ----
const JST = 9 * 3600e3;
export function jstDayStart(d = new Date()) {
  const j = new Date(d.getTime() + JST); j.setUTCHours(0, 0, 0, 0); return new Date(j.getTime() - JST);
}
export function jstAt(base, h, m) { const s = jstDayStart(base); return new Date(s.getTime() + (h * 60 + m) * 60e3); }
export function nextWeekday(d) { let x = new Date(d.getTime() + 86400e3); while ([0, 6].includes(new Date(x.getTime() + JST).getUTCDay())) x = new Date(x.getTime() + 86400e3); return x; }
export function addBizDays(d, n) { let x = d; for (let i = 0; i < n; i++) x = nextWeekday(x); return x; }
export const jstHour = (d) => new Date(new Date(d).getTime() + JST).getUTCHours();
const jstMonth = (d) => new Date(new Date(d).getTime() + JST).getUTCMonth() + 1;

// 受付で聞いた「いる時間」の言い方と、その掛け直しの時刻
const SLOT = { 午前: [10, 0], 昼: [12, 30], 午後: [14, 0], 夕方: [17, 0] };
// 時間帯の呼び名（受付で聞いた「いる時間」と同じ4つ）
export function bandOf(h) { return h < 12 ? "午前" : h < 13 ? "昼" : h < 16 ? "午後" : "夕方"; }

// ---- ② 時間帯ごとのつながりやすさ ----
// rows：[{ hour, calls, person, apo }]（MOCHICA の記録を日本時間の「時」ごとに数えたもの）
// 「担当者と話せた割合」を、資料の目安を事前の見立て（weight 件ぶん）として足して滑らかにする。
//   少ない件数で「この時間は100%」のような極端な値が出て、全員の掛け直しがそこに集まるのを防ぐため
export function hourRates(rows = []) {
  const by = new Map(rows.map((r) => [Number(r.hour), r]));
  let calls = 0, person = 0;
  for (const r of rows) { calls += +r.calls || 0; person += +r.person || 0; }
  const base = calls >= 50 ? person / calls : 0.3;   // 記録が50件に満たないうちは仮の平均
  const K = CADENCE.prior.weight;
  const hours = [];
  for (let h = CADENCE.firstHour; h <= CADENCE.lastHour; h++) {
    const r = by.get(h) || {}; const n = +r.calls || 0, x = +r.person || 0;
    const boost = CADENCE.prior.boost[h] || 1;
    const prior = Math.min(0.95, base * boost);
    const rate = (x + K * prior) / (n + K);
    hours.push({ hour: h, calls: n, person: x, apo: +r.apo || 0, raw: n ? x / n : null, rate, lift: base > 0 ? rate / base : 1, prior: boost > 1 });
  }
  return { base, calls, hours };
}
// いまの時間帯が、つながりやすいか（画面の上に出す1行用）
export function slotNow(rates, now = new Date()) {
  const h = jstHour(now); const x = (rates && rates.hours || []).find((r) => r.hour === h);
  if (!x) return { hour: h, tier: "off", lift: null, rate: null };
  return { hour: h, tier: x.lift >= 1.15 ? "good" : x.lift <= 0.85 ? "low" : "normal", lift: x.lift, rate: x.rate };
}

// ---- ① 担当者に届かなかったあとの、次の掛け直し ----
// streak：今回を含めて、担当者に届かないまま続けた回数
// 戻り値：{ at, why, parked, hour }。parked＝上限に達したので休ませる（呼ぶ側は streak を 0 に戻す）
export function nextMissAt({ now = new Date(), streak = 1, gateHours = "", rates = null } = {}) {
  const k = Math.max(1, streak | 0); const max = CADENCE.maxMiss;
  if (k >= max) {
    const at = jstAt(nextWeekday(new Date(now.getTime() + (CADENCE.parkDays - 1) * 86400e3)), 10, 0);
    return { at, parked: true, why: `担当者に${k}回続けてつながらなかったので、いったん休ませて${CADENCE.parkDays}日後に時期を変えて再開（${k}/${max}回）` };
  }
  const left = `あと${max - k}回まで`;
  // 受付で「いる時間」を聞けているなら、その時間に合わせる（聞けた情報がいちばん確か）
  const slot = SLOT[String(gateHours || "").replace(/\s/g, "")];
  if (slot) {
    const t = jstAt(now, slot[0], slot[1]);
    if (t.getTime() - now.getTime() > 30 * 60e3) return { at: t, parked: false, hour: slot[0], why: `受付で聞いた「${gateHours}」に掛け直し（${k}/${max}回・${left}）` };
    return { at: jstAt(nextWeekday(now), slot[0], slot[1]), parked: false, hour: slot[0], why: `受付で聞いた「${gateHours}」（次の平日）に掛け直し（${k}/${max}回・${left}）` };
  }
  // 聞けていないときは、1〜2日あけて、前回と違う時間帯のうち、いちばんつながりやすい時の頭に
  const gap = CADENCE.gapDays[Math.min(k - 1, CADENCE.gapDays.length - 1)];
  const last = bandOf(jstHour(now));
  const hs = (rates && rates.hours && rates.hours.length ? rates : hourRates([])).hours;
  const pick = hs.filter((h) => bandOf(h.hour) !== last).sort((a, b) => b.rate - a.rate)[0] || hs[0];
  return { at: jstAt(addBizDays(now, gap), pick.hour, 0), parked: false, hour: pick.hour,
    why: `${k}回続けてつながらなかったので、${gap === 1 ? "翌営業日" : `${gap}営業日後`}の${pick.hour}時台（前回と違う時間帯で、つながりやすさ ${Math.round(pick.rate * 100)}%）に掛け直し（${k}/${max}回・${left}）` };
}

// ---- 担当者と話せたあとの、次の日時（2026-11-23 福井さん「アポ施策③ 担当者と話せた会社に必ず次の日時」。11/30 今の作りに入れ直し）----
// なぜ：時刻を選ばないと「また話す」はすぐ「かける」に戻り（同じ日に二重で架ける）、時刻の無い資料送付は終わり扱い、
//   「時期が合わない」「今は必要ない」の断りは二度と出なかった。担当者と話せたのに、次の約束が宙に浮いていた。
//   入力は増やさず、既定の日時を自動で入れる（人が時刻を選んだとき・相手が日時を指定したときは、そちらが優先）。
//   受付で断られた（受付ブロック）は、ここでは扱わない（下の nextAfterBlock）。
export const AFTER = { followDays: 2, docDays: 2, laterDays: 90 };
// 終わりにせず、時期を変えて再開する断り理由（REJECT_REASONS と同じ書き方）
export const PAUSE_REASONS = ["時期が合わない", "今は必要ない"];
const clampHour = (h) => Math.min(CADENCE.lastHour, Math.max(CADENCE.firstHour, h));
// JST の y年 m月1日 10時。土日なら次の平日
function monthStart(y, m) {
  let x = new Date(Date.UTC(y, m - 1, 1, 10) - JST);
  while ([0, 6].includes(new Date(x.getTime() + JST).getUTCDay())) x = new Date(x.getTime() + 86400e3);
  return x;
}
// outcome：今回の結果／reason：断り理由／when：ヒアリングの検討時期（「4月」など。④選考開始時期と㉖予算検討時期の先に来るほう）
// 戻り値：{ at, why, parked } か null（既定を入れない結果）
export function nextAfterTalk({ now = new Date(), outcome = "", reason = "", when = "" } = {}) {
  const h = clampHour(jstHour(now));
  if (outcome === "follow") return { at: jstAt(addBizDays(now, AFTER.followDays), h, 0), parked: false, why: `また話す：担当者と話せた時間（${h}時台）に合わせて、${AFTER.followDays}営業日後に掛け直し` };
  if (outcome === "doc_send") return { at: jstAt(addBizDays(now, AFTER.docDays), h, 0), parked: false, why: `資料を送ったので、${AFTER.docDays}営業日後の${h}時台（担当者と話せた時間）に掛け直し` };
  if (outcome === "reject" && PAUSE_REASONS.includes(reason)) {
    // 検討時期（月）が分かれば、その前月の頭に再開（決める前に話せるように）。分からない・今月なら90日後
    const m = parseInt(String(when || "").normalize("NFKC").replace(/[^0-9]/g, ""), 10);
    const cur = jstMonth(now); const y = new Date(now.getTime() + JST).getUTCFullYear();
    if (m >= 1 && m <= 12 && m !== cur) {
      const pm = m === 1 ? 12 : m - 1; const ahead = (pm - cur + 12) % 12;
      // 前月がもう今月なら（来月が検討時期）、すぐ架け直すと早すぎるので10営業日あける
      const at = ahead === 0 ? jstAt(addBizDays(now, 10), 10, 0) : monthStart(pm < cur ? y + 1 : y, pm);
      return { at, parked: true, why: `「${reason}」と断られたので、検討時期（${m}月）の${ahead === 0 ? "前に" : "前月に"}再開（それまで休ませます）` };
    }
    const at = jstAt(nextWeekday(new Date(now.getTime() + (AFTER.laterDays - 1) * 86400e3)), 10, 0);
    return { at, parked: true, why: `「${reason}」と断られたので、${AFTER.laterDays}日後に再開（それまで休ませます）` };
  }
  return null;
}
// ---- 受付ブロックのあとの掛け直し（2026-12-09 福井さん「受付ブロックを定期的にアプローチするようにして」）----
// なぜ：11/26 から受付ブロックは「もうかけない（お断りと同じ）」にしていたが、受付で止められただけで担当者には一度も届いていない。
//   受付の人・時間帯・相手の採用の時期が変われば通ることがあるので、間をあけて回し直す。
// 決めたこと（福井さん）：30日後に、前回と違う時間帯（午前に断られたら15時台・午後なら10時台）。何回続いても終わりにしない（上限なし）。
//   人が掛け直しの時刻を選んだとき・BALES に次回アクションの予約があるときは、そちらが優先。
//   2026-12-14 福井さん「受付ブロックも90日にそろえる」（かけるリストの「最近かけた」の日数 RECENT_DAYS と同じ）。
//   30日のままだと、掛け直しの時刻が「約束」として直近の例外になり、受付ブロックの会社だけ30日で戻ってしまうため
//   2026-12-22 「最近かけた」は30日に縮めたが、受付ブロックは断りなので90日のまま（OUT_DAYS）
export const BLOCK = { days: OUT_DAYS };
//   BALES の最終架電結果で受付ブロックと見なす書き方（mcbalessync.js・mctodayout.js と同じ式を使う）
export const BLOCK_RE = /受付(?:ブロック|NG|ＮＧ|拒否)/;
export function nextAfterBlock(now = new Date()) {
  const hour = jstHour(now) < 12 ? 15 : 10;
  let d = new Date(now.getTime() + BLOCK.days * 86400e3);
  while ([0, 6].includes(new Date(d.getTime() + JST).getUTCDay())) d = new Date(d.getTime() + 86400e3);   // 土日なら次の平日
  return { at: jstAt(d, hour, 0), why: `受付ブロック：${BLOCK.days}日後に、前回と違う時間帯（${hour}時台）で掛け直し` };
}
// 2つの検討時期（「4月」など）のうち、今から見て先に来るほう（mccall.js の HEARD_M と同じ考え方）
export function nearerWhen(a, b, now = new Date()) {
  const n = (x) => { const m = parseInt(String(x || "").normalize("NFKC").replace(/[^0-9]/g, ""), 10); return m >= 1 && m <= 12 && /月$/.test(String(x).trim()) ? m : 0; };
  const ma = n(a), mb = n(b); if (!ma || !mb) return ma ? a : mb ? b : "";
  const cur = jstMonth(now); return (ma - cur + 12) % 12 <= (mb - cur + 12) % 12 ? a : b;
}

// ---- ③ かける順番 ----
import { whyText as apoWhyText } from "./mcapo.js";   // アポ確率の「何で上がった・下がったか」（2026-11-27）
// l：{ next_at, next_why, hot, attempts, miss_streak, hearing, gate }
// tier 0＝人が決めた約束の掛け直し／1＝時刻が来た自動の掛け直し／2＝それ以外（点の高い順）。
//   約束と掛け直しの時刻を先に守るのは、型（間隔）を崩さないため。点は tier 2 の中の並びだけに効く
// 90日より前に過ぎた予定は「予定なし」と同じに扱う（2026-11-25 福井さん）。BALES から写した何年も前の次回アクションが、
//   「時刻が来た掛け直し」として毎日先頭を占めていたため
export const STALE_NEXT_DAYS = 90;
export function priorityOf(l, now = new Date()) {
  const t = l.next_at ? new Date(l.next_at).getTime() : NaN;
  const due = Number.isFinite(t) && t <= now.getTime();
  const stale = due && now.getTime() - t > STALE_NEXT_DAYS * 86400e3;
  if (due && !stale) return { tier: l.next_why === WHY_HUMAN ? 0 : 1, score: 0, reasons: [l.next_why === WHY_HUMAN ? "約束の掛け直し" : "掛け直しの時刻が来ました"] };
  let score = 0; const reasons = stale ? ["前の予定（90日より前）"] : [];
  const hot = Number(l.hot || 0);
  if (hot >= 3) { score += 30; reasons.push("ホット（担当者名・ニーズ・時期が分かる）"); } else if (hot === 2) { score += 20; reasons.push("ウォーム"); } else score += hot * 10;
  // 検討時期が近い会社は、採用の意思決定の窓が開いている（MOCHICA 科学化：採用暦に合わせる）
  const m = parseInt(String((l.hearing || {}).when || "").replace(/[^0-9]/g, ""), 10);
  if (m >= 1 && m <= 12) {
    const d = (m - jstMonth(now) + 12) % 12;
    if (d <= 1) { score += 25; reasons.push(d === 0 ? "検討時期が今月" : "検討時期が来月"); } else if (d <= 3) { score += 12; reasons.push(`検討時期が${d}か月後`); }
  }
  // 受付で聞いた「いる時間」に合うか（合うときにかけるほうがつながる）
  const hrs = String(((l.gate || {}).hours) || "").replace(/\s/g, "");
  if (SLOT[hrs]) { if (hrs === bandOf(jstHour(now))) { score += 20; reasons.push(`いる時間（${hrs}）に合う`); } else score -= 10; }
  score -= 3 * (l.miss_streak || 0);
  // 優先条件（MQL の定義案 3-2）：SF の数字でアポにつながりやすいものに点を足す。並びの考え方（tier）は変えない
  if (l.mql) { const m = mqlPoints(l.mql, l, now); score += m.score; reasons.push(...m.reasons); }
  return { tier: 2, score, reasons: reasons.slice(0, 3) };
}
// 約束（tier 0）は時刻の早い順。時刻が来た掛け直し（tier 1）は最近過ぎたものから（2026-11-25 福井さん「新しく過ぎた順に出す」）
//   tier 2 は、夜に学んだアポ確率（apo_p。mcapo.js）の高い順。確率がまだ無いリード（取り込んだばかり）は後ろで、点の高い順（2026-11-27 オーナー「並びはアポ確率で」）。
//   理由（reasons）も確率の「何で上がった・下がったか」に替える（画面の『なぜこの順か』）
//   施策（リスト管理の「今日に入れる」で管理者が入れたグループ）の会社は、人が決めた約束（tier 0）のすぐ後ろ・自動の掛け直し（tier 1）より前に出す
//   （2026-12-23 福井さん「施策が優先的に回るようにして」。足立さんの施策80社が、時刻の過ぎた掛け直し約100件の後ろに並び、丸1日1件もかからなかった）。
//   meas＝リードの id → { name: 施策の名前, at: 入れた時刻（ミリ秒） }。入れたあとに1回かけた会社は施策としては終わり（db.js mcGrpPushRowsOf と同じ決まり）なので、いつもの順に戻す
export function measureOf(r, meas) {
  const m = meas && meas.get(Number(r.id)); if (!m) return "";
  return r.last_at && new Date(r.last_at).getTime() >= m.at ? "" : m.name || "施策";
}
export function rankQueue(rows, now = new Date(), meas = null) {
  const ap = (r) => (r.apo_p == null ? -1 : Number(r.apo_p));
  //   今日の分（かけるリスト）に入っている会社は、作ったときの並び（today_ord＝アポ確率→接続率）の順に出す（2026-12-09 福井さん「上から順にかける」）。並びの無い会社は、その後ろでいつもの並び
  const od = (r) => (r.today_ord == null ? 1e9 : Number(r.today_ord));
  //   前の日までに時刻を過ぎた約束は、施策の後ろ・自動の掛け直しの前に回す（2026-12-23 福井さん「前の日までの約束は施策の後ろに回して」。
  //   たまった約束（足立さん27件・岩浪さん55件）を終えるまで施策が1件も出なかったため）。今日の約束は最優先のまま。施策の残りが無い人の並びは変えない
  const day0 = jstDayStart(now).getTime(), hasM = !!meas && rows.some((r) => measureOf(r, meas));
  const oldP = (r) => hasM && r.tier === 0 && new Date(r.next_at).getTime() < day0;
  const rk = (r) => (r.measure && (r.tier > 0 || oldP(r)) ? 0.5 : oldP(r) ? 0.7 : r.tier);
  return rows.map((r) => { const q = { ...r, ...priorityOf(r, now) }; if (q.tier === 2 && Array.isArray(r.apo_why) && r.apo_why.length) q.reasons = r.apo_why.map(apoWhyText);
    const mn = measureOf(r, meas); if (mn) { q.measure = mn; q.reasons = [`施策：${mn}`, ...(q.reasons || [])].slice(0, 3); }
    return q; }).sort((a, b) =>
    rk(a) - rk(b) || (rk(a) === 0.5 ? od(a) - od(b) || ap(b) - ap(a) : a.tier === 0 ? new Date(a.next_at) - new Date(b.next_at) : a.tier === 1 ? new Date(b.next_at) - new Date(a.next_at) : od(a) - od(b) || ap(b) - ap(a) || b.score - a.score) || (a.attempts || 0) - (b.attempts || 0) || a.id - b.id);
}
