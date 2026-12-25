// リスト管理の「リスト分析」タブの下の「コール分析」（2026-12-18 餌取さん。はじめは「右隣に新しいタブ」→「リスト分析のタブで見れるように」。
//   ①組織全体 ②組織全体の週ごと ③個人ごと ④個人ごと週ごと の、コール数・接続数・アポ数・コール→接続率・接続→アポ率・コール→アポ率。
//   期間は月単位で選べるように」）。
//
// 何を数えるか：
//   隣の「リスト分析」（server/mclistana.js）と同じ決まりにして、同じ期間なら数がそろうようにする。
//   MOCHICALL の架電の記録（mc_call_logs・取り消しを除く・biz=MOCHICA・会社のある記録）。
//   コール＝記録の数、接続＝担当者と話せた（reach='person'）、アポ＝outcome='apo'。
//   週は月曜はじまり（日本時間）。期間の端で切れた週は、期間の中の日だけで数える。
//   週の見出しの日付は、その週で実際にかけた最初の日〜最後の日（土日にかけていなければ平日だけになる）。
//
// 期間とグループ（2026-12-25 福井さん「期間とグループの欄を1つにまとめ、重なっている表を消す」）：
//   「分析」の上の欄（public/mcanabar.js）から、日付（YYYY-MM-DD）とグループの番号で頼まれる。月（YYYY-MM）で頼む前の形もそのまま受ける。
//   グループを選んだときは、施策・会社の属性と同じ決まり：そのグループから配った会社に、配った日以降にかけた記録だけ（server/mcpushcount.js）。
//   リスト分析にあった「担当接続率の差」は個人ごとの表と重なるので、③に1本化した。そこで要る お断り・時期一致・かけた日数 もここで数える。
//
// 重さ：人×日ごとの数を1回の集計で読み、あとは JS で足すだけ（AI・有料の API は使わない。読むだけで何も書き換えない）。
//   同じ期間は5分だけ覚えて、何人が開いても DB を読むのは1回にする。
import { dbPool } from "./db.js";
import { jstDay as ymdJst } from "./mcnormalize.js";
import { dayMs, listanaRange } from "./mcanarange.js";
import { grpMemberWith } from "./mcpushcount.js";

const P = () => dbPool();
// 長い期間は1回の集計が重くなるので、12か月まで
export const CALLSTATS_MAX_MONTHS = 12;
const KEEP_MS = 5 * 60 * 1000;
const MEMO_MAX = 8;

// 画面から来た月（YYYY-MM）を確かめて、日付の範囲にする。無いときは今月。おかしな値は理由を返す（画面にそのまま出す）
export function callstatsRange(fromM, toM, now = Date.now()) {
  const today = ymdJst(now), thisM = today.slice(0, 7);
  if (!fromM && !toM) fromM = toM = thisM;
  const re = /^(\d{4})-(0[1-9]|1[0-2])$/;
  if (!re.test(fromM || "") || !re.test(toM || "")) return { error: "期間の月が読めません。開始月と終了月を選び直してください。" };
  if (fromM > toM) return { error: "開始月が終了月より後になっています。月を入れ替えてください。" };
  if (fromM > thisM) return { error: "まだ来ていない月です。今月より前の月を選んでください。" };
  const [fy, fm] = fromM.split("-").map(Number), [ty, tm] = toM.split("-").map(Number);
  const months = (ty - fy) * 12 + (tm - fm) + 1;
  if (months > CALLSTATS_MAX_MONTHS) return { error: `期間が長すぎます（${months}か月）。重くなるので${CALLSTATS_MAX_MONTHS}か月までにしてください。` };
  const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();   // 終了月の最後の日
  let to = `${toM}-${String(last).padStart(2, "0")}`;
  if (to > today) to = today;   // 今月は今日まで
  return { fromM, toM, from: `${fromM}-01`, to, months };
}

// 画面からの頼み：日付なら分析の共通の決まり（1年まで）、月か何も無いときは前と同じ月の決まり
export function callstatsSpan(from, to, now = Date.now()) {
  const day = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
  if (!day(from) && !day(to)) return callstatsRange(from, to, now);
  const r = listanaRange(from, to, now);
  return r.error ? r : { fromM: r.from.slice(0, 7), toM: r.to.slice(0, 7), from: r.from, to: r.to, days: r.days };
}

// その日の週の月曜（YYYY-MM-DD）。日付だけの計算なので UTC で数える（時差でずれない）
export function mondayOf(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d)); const wd = (t.getUTCDay() + 6) % 7;   // 月=0 … 日=6
  t.setUTCDate(t.getUTCDate() - wd);
  return t.toISOString().slice(0, 10);
}

// ───── 純関数（DB を使わない。dev/mccallstats_test.mjs で直接試す） ─────
//   rej＝お断り（outcome='reject'）、tm＝時期一致（かけた月から見て検討時期が当月か翌月。server/mclistana.js と同じ）
const z = () => ({ calls: 0, conn: 0, apo: 0, rej: 0, tm: 0 });
const add = (a, r) => { a.calls += r.calls; a.conn += r.conn; a.apo += r.apo; a.rej += r.rej || 0; a.tm += r.tm || 0; };
const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
//   rows：人×日ごとの数 { who, d: YYYY-MM-DD, calls, conn, apo, rej, tm }。roster：期間中にかけていなくても③に並べる人のメール。names：メール → 名前。
//   reasons：お断りの理由 { who, k, n }（人ごとに、いちばん多いものだけを返す）
export function summarizeCalls({ rows, roster = [], names = new Map(), reasons = [] }) {
  const tot = z(), wk = new Map(), per = new Map();
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const pOf = (w) => { let p = per.get(w); if (!p) per.set(w, (p = { who: w, name: nameOf(w), ...z(), ds: new Set(), weeks: new Map() })); return p; };
  for (const r of rows) {
    const mon = mondayOf(r.d);
    add(tot, r);
    let w = wk.get(mon); if (!w) wk.set(mon, (w = { mon, first: r.d, last: r.d, ...z() }));
    add(w, r); if (r.d < w.first) w.first = r.d; if (r.d > w.last) w.last = r.d;
    const p = pOf(r.who); add(p, r); p.ds.add(r.d);
    let pw = p.weeks.get(mon); if (!pw) p.weeks.set(mon, (pw = { mon, ...z() })); add(pw, r);
  }
  for (const e of roster) if (e) pOf(String(e).toLowerCase());
  const top = new Map();
  for (const x of reasons) if (x.k && !(top.get(x.who)?.n >= x.n)) top.set(x.who, { k: x.k, n: x.n });
  // 週は古い順に W1, W2…。見出しは「W1（12/1〜12/4）」
  const weeks = [...wk.values()].sort((a, b) => (a.mon < b.mon ? -1 : 1))
    .map((w, i) => ({ no: i + 1, mon: w.mon, label: `W${i + 1}（${md(w.first)}〜${md(w.last)}）`, calls: w.calls, conn: w.conn, apo: w.apo }));
  const lab = new Map(weeks.map((w) => [w.mon, w.label]));
  // 個人はアポの多い順（同じならコールの多い順・それも同じなら名前順）
  const members = [...per.values()].sort((a, b) => b.apo - a.apo || b.calls - a.calls || a.name.localeCompare(b.name, "ja"))
    .map((p) => ({ who: p.who, name: p.name, calls: p.calls, conn: p.conn, apo: p.apo, rej: p.rej, tm: p.tm, days: p.ds.size, topRej: top.get(p.who) || null,
      weeks: [...p.weeks.values()].sort((a, b) => (a.mon < b.mon ? -1 : 1)).map((w) => ({ mon: w.mon, label: lab.get(w.mon) || w.mon, calls: w.calls, conn: w.conn, apo: w.apo })) }));
  return { tot, weeks, members };
}

// ───── DB から読む ─────
//   グループから配った会社と、最初に配った日時。先に会社の一覧だけを取り、架電はその会社に絞って読む
//   （DB の中で割り振りの記録と一度につなぐと、件数を見誤って総当たりになる。server/mclistana.js で見つけた）
async function groupLeads(gid) {
  const MEM = await grpMemberWith();
  return MEM ? (await P().query(`${MEM} SELECT lead, since FROM mem WHERE g = $1`, [gid])).rows : [];
}
async function compute(rg, gid, { nameMap, whenAt }) {
  const since = new Date(dayMs(rg.from)), until = new Date(dayMs(rg.to) + 864e5);
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.created_at < $2 AND g.lead_id IS NOT NULL`;
  const mem = gid ? await groupLeads(gid) : null;
  const args = [since, until, ...(mem ? [mem.map((r) => r.lead), mem.map((r) => r.since)] : [])];
  const G = mem ? "JOIN unnest($3::int[], $4::timestamptz[]) AS m(lead, since) ON m.lead = g.lead_id AND g.created_at >= m.since" : "";
  const TM = `(${whenAt("c", "g.created_at")}) BETWEEN 0 AND 1`;
  const none = mem && !mem.length;   // まだ配っていないグループ。読むものが無い
  const [rows, reasons, roster, names] = await Promise.all([
    none ? [] : P().query(`SELECT lower(g.caller) AS who, to_char((g.created_at AT TIME ZONE 'Asia/Tokyo')::date, 'YYYY-MM-DD') AS d,
        count(*)::int AS calls, count(*) FILTER (WHERE g.reach = 'person')::int AS conn, count(*) FILTER (WHERE g.outcome = 'apo')::int AS apo,
        count(*) FILTER (WHERE g.outcome = 'reject')::int AS rej, count(*) FILTER (WHERE ${TM})::int AS tm
      FROM mc_call_logs g ${G} LEFT JOIN mc_call_leads c ON c.id = g.lead_id WHERE ${W} GROUP BY 1, 2`, args).then((r) => r.rows),
    none ? [] : P().query(`SELECT lower(g.caller) AS who, NULLIF(g.reason, '') AS k, count(*)::int AS n FROM mc_call_logs g ${G} WHERE ${W} AND g.outcome = 'reject' GROUP BY 1, 2`, args).then((r) => r.rows),
    // 名簿のかける人（インサイド）は、期間中に0本でも③に並べる（だれがかけていないかも分かるように）。表が無くても止めない。
    //   グループを選んだときは、渡していない人まで0本で並ぶと読みにくいので、かけた人だけにする
    gid ? [] : P().query(`SELECT DISTINCT lower(email) AS e FROM mc_people WHERE kind = 'is'`).then((r) => r.rows.map((x) => x.e)).catch(() => []),
    nameMap().catch(() => new Map()),
  ]);
  return { from: rg.from, to: rg.to, fromM: rg.fromM, toM: rg.toM, group: gid, ...summarizeCalls({ rows: rows.filter((r) => r.who), roster, names, reasons }) };
}
// 分析の上の欄に並べるグループ：配った会社の多い順ではなく、配ったもの（新しい順）→ まだ配っていないもの → 消したが配った記録の残るもの
async function anaGroups() {
  const has = (await P().query(`SELECT to_regclass('mc_cut_saved') IS NOT NULL AS s`)).rows[0].s;
  const saved = has ? (await P().query(`SELECT id, name FROM mc_cut_saved ORDER BY created_at DESC, id DESC`)).rows : [];
  const MEM = await grpMemberWith();
  const n = new Map(MEM ? (await P().query(`${MEM} SELECT g, count(*)::int AS n FROM mem GROUP BY 1`)).rows.map((r) => [+r.g, r.n]) : []);
  const items = saved.map((r) => ({ id: +r.id, name: r.name, n: n.get(+r.id) || 0, gone: false })), known = new Set(items.map((x) => x.id));
  return [...items.filter((x) => x.n), ...items.filter((x) => !x.n), ...[...n].filter(([g]) => !known.has(g)).map(([g, c]) => ({ id: g, name: `グループ ${g}（消したグループ）`, n: c, gone: true }))];
}

const _memos = new Map();
export const callstatsReset = () => { _memos.clear(); };
//   key ごとに5分だけ覚える。同じものを同時に何人が開いても、DB を読むのは1回
async function memo(key, fresh, run) {
  let m = _memos.get(key);
  if (m && !fresh && m.v && Date.now() - m.at <= KEEP_MS) return m;
  if (!m || !m.run) {
    m = { at: m ? m.at : 0, v: m ? m.v : null, run: null }; _memos.set(key, m);
    const self = m;
    self.run = run().then((v) => { self.v = v; self.at = Date.now(); }).finally(() => { self.run = null; });
    for (const k of _memos.keys()) { if (_memos.size <= MEMO_MAX) break; if (k !== key) _memos.delete(k); }
  }
  try { await m.run; } catch (e) { if (_memos.get(key) === m) _memos.delete(key); throw e; }
  return m;
}

export function registerMcCallStats(app, { adminOnly, nameMap, whenAt }) {
  // 管理者だけ（メンバー全員の数字が並ぶため。リスト分析と同じ扱い）
  app.get("/api/mccall/callstats", adminOnly(async (req, res) => {
    const rg = callstatsSpan(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const gid = parseInt(req.query.group, 10) || 0;
    try {
      const m = await memo(`${rg.from}_${rg.to}_${gid}`, req.query.fresh === "1", () => compute(rg, gid, { nameMap, whenAt }));
      res.json({ ok: true, at: new Date(m.at).toISOString(), ...m.v });
    } catch (e) { console.error("[mccallstats] コール分析を数えられませんでした", e.message); res.status(500).json({ ok: false, error: "コール分析を数えられませんでした。少し待ってから、もう一度開いてください。" }); }
  }));
  // 分析の上の欄（期間とグループ）に出すグループの一覧。3つの画面とも管理者だけなので、これも同じ
  app.get("/api/mccall/ana-groups", adminOnly(async (req, res) => {
    try { const m = await memo("groups", req.query.fresh === "1", anaGroups); res.json({ ok: true, items: m.v }); }
    catch (e) { console.error("[mccallstats] グループの一覧を読めませんでした", e.message); res.status(500).json({ ok: false, error: "グループの一覧を読めませんでした。少し待ってから、もう一度開いてください。" }); }
  }));
}
