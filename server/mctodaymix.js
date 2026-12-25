// 今日の100件の配分（メンバーごとに「どのグループから何件」）（2026-12-06 福井さん）
//
// なぜ要るか：
//   今日かけるリストは、手持ち300件から「全力でアポ・バランス・コールド育成」の3つの割合で選ぶだけだった。
//   オーナーの依頼：「リスト管理の画面から、メンバーごとに、今日かけるリスト100件をどのグループ（リード）から、どのくらいの配分で作るかを決めたい」。
//   例：過去失注 20／ホット 30／検討時期今月 10／インテント 20／コールド 20。
//
// 作り：
//   ・グループ＝会社のまとまり。すでにあるもの（温度・過去失注・ナーチャリング・切り口の値・切り口で保存したグループ）は作り直さずに参照する。
//     まとまりが無かったもの（熱い・激アツ・リサイクルから復活・カレンダー）だけ、ここで足す。カレンダーは枠だけ（まだリードが入らない）。
//   ・2026-12-07：決める場所を、リスト管理の「割り振りの優先順位」の「① 今日かける100件の枠の割合（％）」にまとめた（別の札・窓はやめた）。件数ではなく％で決める。
//   ・配分は人ごとに mc_today_mix に持つ（今日の分そのものとは別の表なので、朝の作り直しで消えない）。変えた記録は mc_today_mix_log。
//   ・今日の分を作るとき（db.js mcTodayHold）に、配分があればここで選ぶ。配分が無い人は今までの選び方のまま。
//   ・選び方：本人のコネクト情報・追いかけ（今までも必ず入れていた会社）→ 配分の行を上から、各グループのアポ確率の高い順 →
//     足りない分は、ほかの会社からアポ確率の順で埋める（どこから埋めたかを内訳に残す）。今日の件数＝配分の合計。
//   ・どこから取るか：まずその人の手持ち（300件）。手持ちに空きがあるときだけ、担当のいない会社から、足りないグループに当たる会社を先に配る
//     （今までの補充と同じ場所・同じ決まり。ほかの人の会社は取らない）。
//   ・掛け直しの約束（「かける」が時刻どおりに先に出す）と、今日入れない会社（server/mctodayout.js）は、配分より先に効く（候補から外れたあとで選ぶ）。
//   ・変えられるのは管理者（架電の管理者）だけ。AI・有料の API・SF への書き込み・自動の見回りは足していない（DB だけ）。
import { dbPool, setTodayMix, mcTodayItems, mcBalesToday, mcBalesTodayPeek, TODAY_N, listUsers, BALES_TIER } from "./db.js";
import { heatOf } from "./mcheat.js";
import { DOC_BOOK_SQL } from "./mcdocfollow.js";   // 資料（doc-room）の予約画面も日程調整の動きに数える（2026-12-15）
import { loadPeople } from "./mcpeople.js";
import { RESCH_ORDER, LINE_ORDER, EVENT_ORDER, INTENT_ORDER } from "./mcxmark.js";
import { OwnerName } from "./mcmodel_owner.js";

const P = () => dbPool();
// 割合は％で持つ（2026-12-07 福井さん「① 今日かける100件の枠の割合（％）に統合。全員の既定と、メンバーごとに変える割合を同じ場所で」）。
//   mc_today_mix の member が「*」の行＝全員の既定、名前の行＝その人だけの割合。その人だけの割合が無ければ全員の既定、それも無ければ今までの選び方。
//   件数は 今日の件数（TODAY_N）× ％。合計が100％に足りない分は、ほかの会社からアポ確率の順で埋める（今までの埋め方と同じ）。100％を超える割合は保存させない
export const MIX_MAX_ROWS = 20, MIX_MAX_N = 100, MIX_ALL = "*";
// 配分で選べるグループ。ref＝すでにあるまとまりを参照（true）か、ここで新しく作ったか（false）。from＝中身の決め方（画面に出す）
//   dim＝MOCHICALL のリードから読む値（切り口と同じ式）。ok＝その値がこのグループに当たるか
const has = (list) => (v) => list.includes(String(v || ""));
export const MIX_GROUPS = [
  { k: "pl", label: "過去失注", ref: true, from: "リスト管理の「過去失注リスト」と同じ（SF に新規の商談がある会社）", base: (x) => !!x.pl },
  { k: "hot", label: "ホット", ref: true, from: "ホット度（担当者・ニーズ・時期がそろった会社）", base: (x) => x.h >= 3 },
  { k: "warm", label: "ウォーム", ref: true, from: "ホット度（2つが分かっている会社）", base: (x) => x.h === 2 },
  { k: "cold", label: "コールド", ref: true, from: "ホット度（判定前も含む）", base: (x) => x.h <= 1 },
  { k: "nur", label: "ナーチャリング", ref: true, from: "ステージがジャッジ・コネクト情報、または最終結果が営業フォロー・資料送付", base: (x) => !!x.nur },
  { k: "revive", label: "リサイクル", ref: false, from: "リサイクルから復活した会社（リサイクルのままの会社はかけないので入りません）", mc: (m) => !!m.revived_at },
  //   段で見るの「そのほか」（2026-12-07 福井さん「段ごとに今日かける枠の割合を」。段＝リスト管理の『段で見る』の段）。
  //   ナーチャリング・リサイクル（復活）はグループにあったが、どちらでもない会社（新規・未接触など）を選ぶグループが無かったので足した。
  //   中身は段で見ると同じ式（db.js BALES_TIER.other）をそのまま使って決める（式を写すと、段で見るの数え方を直したときに食い違うため）。
  //   tier＝BALES_TIER のどの段か。今までのグループ（ナーチャリング など）の決め方は変えていない（12/7 から現場が使っているため）
  { k: "tother", label: "そのほか（全体像）", ref: true, from: "リスト管理の全体像の『そのほか』と同じ数え方（ナーチャリング・リサイクル・アーカイブのどれでもない会社＝新規・未接触など）", tier: "other" },
  { k: "heat", label: "熱い", ref: false, from: "架電画面の「アツい」の帯と同じ（時期の条件があって3〜4点）", mc: (m) => m.heat === "hot" },
  { k: "heatmax", label: "激アツ", ref: false, from: "架電画面の「激アツ」の帯と同じ点数（5点以上）", mc: (m) => m.heat === "max" },
  { k: "when0", label: "検討時期今月", ref: true, from: "切り口「予算検討時期」＝今月", dim: "when", ok: has(["今月"]) },
  { k: "resch", label: "リスケ", ref: true, from: "切り口「リスケ企業」＝新しい日程あり・日程未確定・リスケで未商談", dim: "resch", ok: has(RESCH_ORDER.slice(0, 3)) },
  { k: "cal", label: "カレンダー", ref: false, from: "枠だけ用意しています。まだリードが入りません", empty: true },
  { k: "line", label: "LINE 利用", ref: true, from: "切り口「公式 LINE の利用」＝使っている（聞いた）・公式 LINE あり（企業調査）", dim: "line", ok: has(LINE_ORDER.slice(0, 2)) },
  { k: "event", label: "イベント参加", ref: true, from: "切り口「採用イベントの参加」＝参加・申込", dim: "event", ok: has(EVENT_ORDER.slice(0, 3)) },
  { k: "ats", label: "ATS 利用", ref: true, from: "切り口「競合 ATS の利用」で ATS が分かっている会社", dim: "competitor", ok: (v) => !!v && !/なし|不明|分から|未確認|未取得|^（/.test(String(v)) },
  { k: "intent", label: "インテント", ref: true, from: "切り口「インテント」＝窓が開いている・予兆あり", dim: "intent", ok: has(INTENT_ORDER.slice(0, 2)) },
];
// 値ごとに選ぶグループ（業界＝医療・福祉 など）。鍵は「gyokai:値」「roles:値」
export const MIX_VALUE_DIMS = { gyokai: { label: "業界", from: "切り口「業界」の値ごと" }, roles: { label: "職種", from: "企業調査の「募集職種」の値ごと" } };
const BY_K = new Map(MIX_GROUPS.map((g) => [g.k, g]));
const NOVAL = /^(不明|（未取得）|分からない|未確認|)$/;
// グループの鍵が正しい形か（保存の前に確かめる）
export function mixKeyOk(k) {
  const s = String(k || "");
  return BY_K.has(s) || /^saved:[0-9]{1,9}$/.test(s) || (/^(gyokai|roles):.{1,60}$/.test(s) && !NOVAL.test(s.slice(s.indexOf(":") + 1)));
}
export function mixLabel(k, savedNames = new Map()) {
  const s = String(k || ""), g = BY_K.get(s); if (g) return g.label;
  if (s.startsWith("saved:")) return savedNames.get(s.slice(6)) || `保存したグループ ${s.slice(6)}`;
  const i = s.indexOf(":"), d = MIX_VALUE_DIMS[s.slice(0, i)]; return d ? `${d.label}：${s.slice(i + 1)}` : s;
}
// 画面から来た配分をそろえる：[{ g: グループの鍵, n: 件数 }]。同じグループは1行に、0件の行は捨てる。だめなら理由の文を返す
export function cleanMix(items) {
  if (!Array.isArray(items)) return { error: "配分の形が正しくありません。画面を読み直してください" };
  const out = [], seen = new Set();
  for (const it of items) {
    const g = String((it && it.g) || ""), n = parseInt(it && it.n, 10);
    if (!mixKeyOk(g)) return { error: `選べないグループが入っています（${g.slice(0, 30)}）。画面を読み直してください` };
    if (!(n >= 0 && n <= MIX_MAX_N)) return { error: `割合は 0〜${MIX_MAX_N} の数（％）で入れてください` };
    if (seen.has(g)) return { error: `同じグループが2行あります（${mixLabel(g)}）。1行にまとめてください` };
    seen.add(g); if (n > 0) out.push({ g, n });
  }
  if (out.length > MIX_MAX_ROWS) return { error: `グループは ${MIX_MAX_ROWS} 行までにしてください` };
  const sum = out.reduce((a, x) => a + x.n, 0);
  if (!out.length || sum < 1) return { error: "割合を1％以上入れてください（やめるときは「割合を外す」）" };
  if (sum > MIX_MAX_N) return { error: `合計が100％を超えています（いま ${sum}％）。100％以下にしてください` };
  return { items: out, sum };
}
// 配分どおりに選ぶ（DB を使わない関数。試験で決まりだけを確かめられるように）。
//   items＝候補（{ id, pin, … }）、tags＝グループの鍵 → 当てはまる候補の id の集まり、ord＝並べ方（アポ確率の順）
//   1. 本人のコネクト情報・追いかけ（pin）は必ず入れる。当てはまる行があれば、その行の件数に数える
//   2. 行を上から、当てはまる会社をアポ確率の順に、行の件数まで
//   3. 合計に足りない分は、残りの会社からアポ確率の順で埋める
export function pickByMix({ items = [], rows = [], tags = new Map(), ord = () => 0, total: tot = null }) {
  //   total＝今日の件数。渡さなければ行の件数の合計（行の合計が今日の件数より少なければ、残りはほかの会社で埋める）
  const total = tot != null ? tot : rows.reduce((a, r) => a + r.n, 0), taken = new Set(), out = [], res = [];
  const pins = items.filter((x) => x.pin).sort(ord), used = new Map(rows.map((r) => [r.g, 0]));
  let pinFree = 0;
  for (const x of pins) { taken.add(x.id); out.push(x);
    const r = rows.find((y) => (tags.get(y.g) || new Set()).has(x.id) && used.get(y.g) < y.n);
    if (r) used.set(r.g, used.get(r.g) + 1); else pinFree++; }
  for (const r of rows) {
    const set = tags.get(r.g) || new Set(); let got = used.get(r.g);
    for (const x of items.filter((y) => set.has(y.id) && !taken.has(y.id)).sort(ord)) { if (got >= r.n || out.length >= Math.max(total, pins.length)) break; taken.add(x.id); out.push(x); got++; }
    res.push({ g: r.g, want: r.n, got, avail: set.size });
  }
  const fill = [];
  for (const x of items.filter((y) => !taken.has(y.id)).sort(ord)) { if (out.length >= total) break; taken.add(x.id); out.push(x); fill.push(x); }
  //   埋めた先：温度で数える（どこから埋まったかを見せるため）
  const by = { hot: 0, warm: 0, cold: 0 }; for (const x of fill) by[x.h >= 3 ? "hot" : x.h === 2 ? "warm" : "cold"]++;
  return { items: out, rows: res, total, n: out.length, pins: pins.length, pinFree, fill: fill.length, fillBy: by, short: Math.max(0, total - out.length) };
}

let _ready = null;
function ensure() {
  if (!P()) return Promise.reject(new Error("データベースに接続できません"));
  if (!_ready) _ready = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS mc_today_mix (member TEXT PRIMARY KEY, items JSONB NOT NULL DEFAULT '[]', by_user TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_today_mix_log (id SERIAL PRIMARY KEY, member TEXT NOT NULL, act TEXT NOT NULL, items JSONB, by_user TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
// 配分は30秒ためる（今日の分を作るたび・「かける」を開くたびに表を読まないため）。保存・消したら捨てる
let _cfg = null;
async function cfgAll() {
  if (_cfg && Date.now() - _cfg.at < 30e3) return _cfg.m;
  await ensure();
  const m = new Map((await P().query(`SELECT member, items, by_user, at FROM mc_today_mix`)).rows.map((r) => [r.member, { items: (Array.isArray(r.items) ? r.items : []).filter((x) => x && mixKeyOk(x.g) && x.n > 0), by: r.by_user, at: r.at }]));
  _cfg = { at: Date.now(), m }; return m;
}
const nz = (s) => OwnerName.of(s).key;   // 担当者名の比べ方は server/mcmodel_owner.js（全角半角・空白・大文字小文字の違いは同じ人）
async function cfgOwn(member) { const m = await cfgAll(); for (const [k, v] of m) if (k !== MIX_ALL && nz(k) === nz(member) && v.items.length) return v; return null; }
// その人に効く割合：その人だけの割合 → 無ければ全員の既定 → どちらも無ければ null（今までの選び方）
async function cfgOf(member) { const o = await cfgOwn(member); if (o) return { ...o, own: true }; const d = (await cfgAll()).get(MIX_ALL); return d && d.items.length ? { ...d, own: false } : null; }
// ％ → 件数（今日の件数 × ％）。pct は画面に出すために残す
export const rowsOf = (items) => (items || []).map((x) => ({ g: x.g, n: Math.round(TODAY_N * Math.min(100, Number(x.n) || 0) / 100), pct: Number(x.n) || 0 }));

// 候補の会社に、グループの印を付ける。keys＝使うグループの鍵（空なら全部＝画面の「使える件数」用）。
//   返すもの：{ tags: Map(鍵 → id の集まり), vals: { gyokai: Map(値 → id の集まり), roles: … }, err: [数えられなかった値の名前] }
async function tagItems(items, keys = null) {
  const want = keys ? new Set(keys.map(String)) : null, need = (k) => !want || want.has(k);
  const tags = new Map(), vals = { gyokai: new Map(), roles: new Map() }, err = [];
  for (const g of MIX_GROUPS) if (g.base && need(g.k)) tags.set(g.k, new Set(items.filter(g.base).map((x) => x.id)));
  for (const g of MIX_GROUPS) if (g.empty && need(g.k)) tags.set(g.k, new Set());
  const idOf = new Map(items.map((x) => [`${x.l}|${x.k}`, x.id])), sks = [...idOf.keys()];
  const needDim = (d) => !want || [...want].some((k) => k.startsWith(`${d}:`)) || MIX_GROUPS.some((g) => g.dim === d && want.has(g.k));
  const needMc = !want || MIX_GROUPS.some((g) => g.mc && want.has(g.k));
  // 段で見るの段（「そのほか」）：候補の行が、段で見ると同じ式（BALES_TIER）に当たるかを行の表で確かめる。
  //   今日の分の候補（db.js mcTodayHold）には段の印を持たせず、ここで読む（今日の100件の作りそのものを触らずに済むように）。
  //   割合にその段が入っているときだけ読む（入っていない人の今日の分づくりは、今までと同じ問い合わせだけで終わる）。読めなければ、その段だけ0件にして続ける
  for (const g of MIX_GROUPS) if (g.tier && need(g.k)) {
    const set = new Set(); tags.set(g.k, set); if (!sks.length) continue;
    try {
      const rows = (await P().query(`SELECT r.list_key, r.row_key FROM mochica_bales_rows r WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b))
          AND ${BALES_TIER[g.tier].replace(/data->>/g, "r.data->>")}`, [items.map((x) => String(x.l)), items.map((x) => String(x.k))])).rows;
      for (const r of rows) { const id = idOf.get(`${r.list_key}|${r.row_key}`); if (id != null) set.add(id); }
    } catch (e) { console.warn(`[mctodaymix] 段で見るの「${g.label}」を読めませんでした`, e.message); err.push(g.k); }
  }
  if (!sks.length) return { tags, vals, err };
  const FROM = `FROM mc_call_leads c0 JOIN mc_call_leads c ON c.id = COALESCE(c0.dup_of, c0.id) WHERE c0.src = 'bales' AND c0.src_key = ANY($1::text[])`;
  // 切り口と同じ式で値を読む（式は server/mccuts.js・mccall.js のものを借りる。写さない）。式が読めない値は、そのグループだけ0件にして続ける
  const { cutDefs } = await import("./mccuts.js"), { SEG_DIMS } = await import("./mccall.js");
  const sqlOf = (d) => (d === "roles" ? (SEG_DIMS.roles || {}).sql : (cutDefs().find((c) => c.k === d) || {}).sql);
  for (const d of ["when", "resch", "line", "event", "competitor", "intent", "gyokai", "roles"]) {
    if (!needDim(d)) continue;
    const sql = sqlOf(d);
    const rows = sql && !/\$[0-9]/.test(sql) ? await P().query(`SELECT c0.src_key AS sk, to_jsonb(${sql}) AS v ${FROM}`, [sks]).then((r) => r.rows).catch((e) => { console.warn(`[mctodaymix] ${d} の値を読めませんでした`, e.message); return null; }) : null;
    if (!rows) { err.push(d); continue; }
    for (const r of rows) { const id = idOf.get(r.sk); if (id == null) continue;
      for (const v of Array.isArray(r.v) ? r.v : [r.v]) { if (v == null) continue; const s = String(v);
        for (const g of MIX_GROUPS) if (g.dim === d && need(g.k) && g.ok(s)) { if (!tags.has(g.k)) tags.set(g.k, new Set()); tags.get(g.k).add(id); }
        if (vals[d] && !NOVAL.test(s)) { if (!vals[d].has(s)) vals[d].set(s, new Set()); vals[d].get(s).add(id); } } }
    for (const g of MIX_GROUPS) if (g.dim === d && need(g.k) && !tags.has(g.k)) tags.set(g.k, new Set());
  }
  for (const d of ["gyokai", "roles"]) for (const [v, set] of vals[d]) if (need(`${d}:${v}`)) tags.set(`${d}:${v}`, set);
  // リサイクルから復活・熱さ：リードの行と、最後の記録・日程調整メール（熱さの決め方は server/mcheat.js。画面の帯と同じ関数）
  if (needMc) {
    try {
      const leads = (await P().query(`SELECT c0.src_key AS sk, c.id, c.done, c.dup_of, c.hot, c.apo_p, c.seg, c.xd, c.hearing, c.revived_at ${FROM}`, [sks])).rows;
      const ids = leads.map((r) => r.id);
      const last = new Map((await P().query(`SELECT DISTINCT ON (lead_id) lead_id, outcome, created_at FROM mc_call_logs WHERE lead_id = ANY($1::int[]) AND NOT undone ORDER BY lead_id, created_at DESC`, [ids])).rows.map((r) => [r.lead_id, r]));
      const books = new Map();
      for (const b of (await P().query(`SELECT lead_id, opened_at, booked_at, open_n FROM mc_book_links WHERE lead_id = ANY($1::int[]) AND opened_at >= now() - interval '14 days'`, [ids]).catch(() => ({ rows: [] }))).rows) books.set(b.lead_id, [...(books.get(b.lead_id) || []), b]);
      for (const b of (await P().query(DOC_BOOK_SQL, [ids]).catch(() => ({ rows: [] }))).rows) books.set(b.lead_id, [...(books.get(b.lead_id) || []), b]);
      for (const g of MIX_GROUPS) if (g.mc && need(g.k)) tags.set(g.k, new Set());
      for (const r of leads) { const id = idOf.get(r.sk); if (id == null) continue;
        const m = { revived_at: r.revived_at, heat: heatOf({ lead: r, logs: last.has(r.id) ? [last.get(r.id)] : [], books: books.get(r.id) || [] }).lv };
        for (const g of MIX_GROUPS) if (g.mc && need(g.k) && g.mc(m)) tags.get(g.k).add(id); }
    } catch (e) { console.warn("[mctodaymix] 熱さ・リサイクルから復活を読めませんでした", e.message); err.push("heat"); for (const g of MIX_GROUPS) if (g.mc && need(g.k) && !tags.has(g.k)) tags.set(g.k, new Set()); }
  }
  // 切り口で保存したグループ：条件で数え直す（server/mccuts.js。会社の一覧を写して持たない）
  const saved = want ? [...want].filter((k) => k.startsWith("saved:")) : [];
  if (saved.length) {
    const { groupRepo } = await import("./mccuts.js");
    for (const k of saved) {
      const set = new Set();
      try { const g = await groupRepo.find(k.slice(6)); if (g) for (const [l, rk] of await groupRepo.balesKeys(g.filters)) { const id = idOf.get(`${l}|${rk}`); if (id != null) set.add(id); } }
      catch (e) { console.warn(`[mctodaymix] 保存したグループ ${k} を数えられませんでした`, e.message); err.push(k); }
      tags.set(k, set);
    }
  }
  return { tags, vals, err };
}
async function savedGroups() {
  return (await P().query(`SELECT id, name FROM mc_cut_saved ORDER BY created_at DESC LIMIT 30`).catch(() => ({ rows: [] }))).rows.map((r) => ({ id: String(r.id), name: r.name }));
}

// ---- db.js mcTodayHold から呼ばれる3つ ----
setTodayMix({
  cfg: cfgOf,
  // 今日の分を選ぶ
  pick: async ({ cfg, items, ord, total = TODAY_N }) => {   // total＝選ぶ件数（日中の補充では足す件数）
    const rows = rowsOf(cfg.items).map((x) => ({ ...x, n: Math.round(total * x.pct / 100) })), { tags, err } = await tagItems(items, rows.map((x) => x.g));
    const r = pickByMix({ items, rows, tags, ord, total });
    const names = new Map((await savedGroups()).map((g) => [g.id, g.name]));
    return { items: r.items, info: { n: r.n, total: r.total, rows: r.rows.map((x, i) => ({ ...x, pct: rows[i].pct, label: mixLabel(x.g, names) })), pins: r.pins, pinFree: r.pinFree, fill: r.fill, fillBy: r.fillBy, short: r.short, err, own: !!cfg.own, by: cfg.by || "", at: cfg.at || null } };
  },
  // 手持ちに空きがあるとき、担当のいない会社（pool）から、配分で足りないグループに当たる会社を先に配る（アポ確率の順・need 件まで）
  prefer: async ({ cfg, hold, pool, need }) => {
    if (!(need > 0) || !pool.length) return [];
    const keys = cfg.items.map((x) => x.g), top = [...pool].sort((a, b) => b.p - a.p).slice(0, 1500);
    const h = await tagItems(hold, keys), p = await tagItems(top, keys), out = [], used = new Set();
    for (const r of rowsOf(cfg.items)) {
      let lack = r.n - (h.tags.get(r.g) || new Set()).size; const set = p.tags.get(r.g) || new Set();
      for (const x of top) { if (lack <= 0 || out.length >= need) break; if (!set.has(x.id) || used.has(x.id)) continue; used.add(x.id); out.push(x); lack--; }
    }
    return out;
  },
});

export function registerMcTodayMix(app, { adminOnly, me, balesMain, todayOwnerOf, internRoster, nameMap }) {
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  // インサイドの一覧（リスト管理での名前）。own＝その人だけの割合を決めてあるか
  async function members(bm) {
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email), out = [], seen = new Set();
    for (const p of await internRoster(users, await loadPeople())) {
      if (!p.email) continue;
      const owner = await todayOwnerOf(p.email, bm).catch(() => ""); if (!owner || seen.has(owner)) continue; seen.add(owner);
      out.push({ name: owner, own: !!(await cfgOwn(owner)) });
    }
    return out;
  }
  const savedNames = async () => new Map((await savedGroups()).map((g) => [g.id, g.name]));
  // 下見：いまの候補で、この割合だと何が何件取れるか（今日の分は作らない・担当も付けない）
  async function simulate(bm, member, items) {
    const it = await mcTodayItems(bm.listKey, bm.col, member); if (!it) return null;
    const rows = rowsOf(items), { tags, err } = await tagItems(it.all, rows.map((x) => x.g)), r = pickByMix({ items: it.all, rows, tags, ord: it.ord, total: TODAY_N });
    const names = await savedNames();
    return { n: r.n, total: r.total, rows: r.rows.map((x, i) => ({ ...x, pct: rows[i].pct, label: mixLabel(x.g, names) })), pins: r.pins, pinFree: r.pinFree, fill: r.fill, fillBy: r.fillBy, short: r.short, err, cand: it.all.length, hold: it.hold };
  }
  // 全員の既定の画面で、業界・職種の値を選べるように、かけられる会社全体でよくある値を出す（人を選んだときは、その人の手持ちにある値と件数を出す）
  async function valueOptions() {
    const { cutDefs } = await import("./mccuts.js"), { SEG_DIMS } = await import("./mccall.js"), out = [];
    for (const d of ["gyokai", "roles"]) {
      const sql = d === "roles" ? (SEG_DIMS.roles || {}).sql : (cutDefs().find((c) => c.k === d) || {}).sql; if (!sql || /\$[0-9]/.test(sql)) continue;
      const rows = (await P().query(`SELECT v, count(*)::int AS n FROM (SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(to_jsonb(${sql})) = 'array' THEN to_jsonb(${sql}) ELSE jsonb_build_array(${sql}) END) AS v
          FROM mc_call_leads c WHERE c.src = 'bales' AND NOT c.done AND c.dup_of IS NULL) t WHERE v IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 60`)
        .catch((e) => { console.warn(`[mctodaymix] ${d} の値の一覧を読めませんでした`, e.message); return { rows: [] }; })).rows;
      for (const r of rows) if (!NOVAL.test(String(r.v))) out.push({ k: `${d}:${r.v}`, label: `${MIX_VALUE_DIMS[d].label}：${r.v}`, kind: "ref", dim: MIX_VALUE_DIMS[d].label, from: MIX_VALUE_DIMS[d].from, avail: null });
    }
    return out.slice(0, 80);
  }
  // 画面を開いたとき。member が「*」なら全員の既定、名前ならその人（使える件数と下見つき）
  app.get("/api/mccall/today-mix", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return bad(res, "リスト管理の主のリストがありません。先に BALES から取り込んでください", 404);
    const member = String(req.query.member || MIX_ALL).trim() || MIX_ALL, all = member === MIX_ALL;
    await ensure();
    const saved = await savedGroups(), names = new Map(saved.map((g) => [g.id, g.name])), who = await nameMap();
    const nm = (e) => who.get(String(e || "").toLowerCase()) || String(e || "").split("@")[0];
    const lab = (items) => (items || []).map((x) => ({ g: x.g, n: x.n, label: mixLabel(x.g, names) }));
    const def = (await cfgAll()).get(MIX_ALL), defItems = def && def.items.length ? lab(def.items) : [];
    const logOf = async (m) => (await P().query(`SELECT act, items, by_user, at FROM mc_today_mix_log WHERE member = $1 ORDER BY id DESC LIMIT 6`, [m])).rows
      .map((l) => ({ text: l.act === "clear" ? "割合を外した" : (Array.isArray(l.items) ? l.items : []).map((x) => `${mixLabel(x.g, names)} ${x.n}％`).join("／"), by: nm(l.by_user), at: l.at }));
    const base = { ok: true, member, n: TODAY_N, holdMax: null, def: defItems, members: await members(bm) };
    if (all) {
      const groups = [...MIX_GROUPS.map((g) => ({ k: g.k, label: g.label, kind: g.ref ? "ref" : "new", from: g.from, avail: null, empty: !!g.empty })), ...(await valueOptions()),
        ...saved.map((g) => ({ k: `saved:${g.id}`, label: g.name, kind: "ref", dim: "保存したグループ", from: "切り口で保存したグループ（条件で数え直します）", avail: null }))];
      return res.json({ ...base, groups, items: defItems, by: def && def.items.length ? nm(def.by) : "", at: def && def.items.length ? def.at : null, preview: null, log: await logOf(MIX_ALL) });
    }
    const it = await mcTodayItems(bm.listKey, bm.col, member); if (!it) return bad(res, "この人の手持ちを読めませんでした。リスト管理を読み直してください", 404);
    const { tags, vals, err } = await tagItems(it.all, [...MIX_GROUPS.map((g) => g.k), ...saved.map((g) => `saved:${g.id}`), "gyokai:*", "roles:*"]);
    const cnt = (k) => (tags.get(k) || new Set()).size;
    const groups = [
      ...MIX_GROUPS.map((g) => ({ k: g.k, label: g.label, kind: g.ref ? "ref" : "new", from: g.from, avail: cnt(g.k), empty: !!g.empty })),
      ...["gyokai", "roles"].flatMap((d) => [...vals[d]].sort((a, b) => b[1].size - a[1].size).slice(0, 40).map(([v, set]) => ({ k: `${d}:${v}`, label: `${MIX_VALUE_DIMS[d].label}：${v}`, kind: "ref", dim: MIX_VALUE_DIMS[d].label, from: MIX_VALUE_DIMS[d].from, avail: set.size }))),
      ...saved.map((g) => ({ k: `saved:${g.id}`, label: g.name, kind: "ref", dim: "保存したグループ", from: "切り口で保存したグループ（条件で数え直します）", avail: cnt(`saved:${g.id}`) })),
    ];
    const own = await cfgOwn(member), use = own || (defItems.length ? def : null);
    const peek = await mcBalesTodayPeek(bm.listKey, { col: bm.col, val: member }).catch(() => null);
    res.json({ ...base, hold: it.hold, cand: it.all.length, room: null, err, groups,
      items: own ? lab(own.items) : [], by: own ? nm(own.by) : "", at: own ? own.at : null,
      preview: use ? await simulate(bm, member, use.items) : null, today: peek ? { n: peek.n, made_at: peek.made_at, mix: (peek.info || {}).mix || null } : null, log: await logOf(member) });
  }));
  app.post("/api/mccall/today-mix/preview", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return bad(res, "リスト管理の主のリストがありません", 404);
    const b = req.body || {}, c = cleanMix(b.items); if (c.error) return bad(res, c.error);
    const r = await simulate(bm, String(b.member || ""), c.items); if (!r) return bad(res, "この人の手持ちを読めませんでした", 404);
    res.json({ ok: true, preview: r });
  }));
  // その割合で今日の分を作り直す人：全員の既定なら、自分だけの割合を持っていない人みんな。人ならその人だけ
  const targets = async (bm, member) => (member === MIX_ALL ? (await members(bm)).filter((m) => !m.own).map((m) => m.name) : [member]);
  const rebuildFor = async (bm, list) => { const out = [];
    for (const m of list) { const t = await mcBalesToday(bm.listKey, { col: bm.col, val: m, rebuild: true }).catch((e) => ({ error: e.message })); out.push({ member: m, n: t && t.n, error: t && t.error }); }
    return out; };
  // 保存：member が「*」なら全員の既定、名前ならその人だけの割合。rebuild＝今日の分をいますぐ作り直す（付けなければ次の作り直し＝明日の朝から効く）
  app.put("/api/mccall/today-mix", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return bad(res, "リスト管理の主のリストがありません", 404);
    const b = req.body || {}, c = cleanMix(b.items); if (c.error) return bad(res, c.error);
    let member = String(b.member || "").trim();
    if (member !== MIX_ALL) { member = ((await members(bm)).find((x) => nz(x.name) === nz(member)) || {}).name || ""; if (!member) return bad(res, "その人が見つかりません（インサイドの名簿とリスト管理の名前を確かめてください）", 404); }
    await ensure();
    await P().query(`INSERT INTO mc_today_mix (member, items, by_user) VALUES ($1,$2,$3) ON CONFLICT (member) DO UPDATE SET items = EXCLUDED.items, by_user = EXCLUDED.by_user, at = now()`, [member, JSON.stringify(c.items), me(req)]);
    await P().query(`INSERT INTO mc_today_mix_log (member, act, items, by_user) VALUES ($1,'set',$2,$3)`, [member, JSON.stringify(c.items), me(req)]);
    _cfg = null;
    console.log(`[mctodaymix] 今日の100件の割合を決めました：${member === MIX_ALL ? "全員の既定" : member} ← ${c.items.map((x) => `${mixLabel(x.g)} ${x.n}％`).join("／")}（合計 ${c.sum}％）by ${me(req)}`);
    res.json({ ok: true, member, sum: c.sum, rebuilt: b.rebuild ? await rebuildFor(bm, await targets(bm, member)) : [] });
  }));
  // 割合を外す：その人だけの割合を外すと全員の既定に、全員の既定を外すと今までの選び方（全力でアポ・バランス・コールド育成）に戻る。
  //   行は消さずに空にする（だれがいつ外したかを残す）
  app.post("/api/mccall/today-mix/clear", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return bad(res, "リスト管理の主のリストがありません", 404);
    const member = String((req.body || {}).member || "").trim(); if (!member) return bad(res, "だれの割合かを選んでください");
    await ensure();
    await P().query(`UPDATE mc_today_mix SET items = '[]', by_user = $2, at = now() WHERE member = $1`, [member, me(req)]);
    await P().query(`INSERT INTO mc_today_mix_log (member, act, items, by_user) VALUES ($1,'clear','[]',$2)`, [member, me(req)]);
    _cfg = null;
    console.log(`[mctodaymix] 今日の100件の割合を外しました：${member === MIX_ALL ? "全員の既定" : member} by ${me(req)}`);
    res.json({ ok: true, member, rebuilt: (req.body || {}).rebuild ? await rebuildFor(bm, await targets(bm, member)) : [] });
  }));
}
