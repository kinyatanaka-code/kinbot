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
// 重さ：人×日ごとの数を1回の集計で読み、あとは JS で足すだけ（AI・有料の API は使わない。読むだけで何も書き換えない）。
//   同じ期間は5分だけ覚えて、何人が開いても DB を読むのは1回にする。
import { dbPool } from "./db.js";
import { jstDay as ymdJst } from "./mcnormalize.js";

const P = () => dbPool();
// 長い期間は1回の集計が重くなるので、12か月まで
export const CALLSTATS_MAX_MONTHS = 12;
const KEEP_MS = 5 * 60 * 1000;
const MEMO_MAX = 8;
const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00+09:00`);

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

// その日の週の月曜（YYYY-MM-DD）。日付だけの計算なので UTC で数える（時差でずれない）
export function mondayOf(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d)); const wd = (t.getUTCDay() + 6) % 7;   // 月=0 … 日=6
  t.setUTCDate(t.getUTCDate() - wd);
  return t.toISOString().slice(0, 10);
}

// ───── 純関数（DB を使わない。dev/mccallstats_test.mjs で直接試す） ─────
const z = () => ({ calls: 0, conn: 0, apo: 0 });
const add = (a, r) => { a.calls += r.calls; a.conn += r.conn; a.apo += r.apo; };
const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
//   rows：人×日ごとの数 { who, d: YYYY-MM-DD, calls, conn, apo }。roster：期間中にかけていなくても③に並べる人のメール。names：メール → 名前
export function summarizeCalls({ rows, roster = [], names = new Map() }) {
  const tot = z(), wk = new Map(), per = new Map();
  const nameOf = (w) => names.get(w) || String(w || "").split("@")[0] || "（不明）";
  const pOf = (w) => { let p = per.get(w); if (!p) per.set(w, (p = { who: w, name: nameOf(w), ...z(), weeks: new Map() })); return p; };
  for (const r of rows) {
    const mon = mondayOf(r.d);
    add(tot, r);
    let w = wk.get(mon); if (!w) wk.set(mon, (w = { mon, first: r.d, last: r.d, ...z() }));
    add(w, r); if (r.d < w.first) w.first = r.d; if (r.d > w.last) w.last = r.d;
    const p = pOf(r.who); add(p, r);
    let pw = p.weeks.get(mon); if (!pw) p.weeks.set(mon, (pw = { mon, ...z() })); add(pw, r);
  }
  for (const e of roster) if (e) pOf(String(e).toLowerCase());
  // 週は古い順に W1, W2…。見出しは「W1（12/1〜12/4）」
  const weeks = [...wk.values()].sort((a, b) => (a.mon < b.mon ? -1 : 1))
    .map((w, i) => ({ no: i + 1, mon: w.mon, label: `W${i + 1}（${md(w.first)}〜${md(w.last)}）`, calls: w.calls, conn: w.conn, apo: w.apo }));
  const lab = new Map(weeks.map((w) => [w.mon, w.label]));
  // 個人はアポの多い順（同じならコールの多い順・それも同じなら名前順）
  const members = [...per.values()].sort((a, b) => b.apo - a.apo || b.calls - a.calls || a.name.localeCompare(b.name, "ja"))
    .map((p) => ({ who: p.who, name: p.name, calls: p.calls, conn: p.conn, apo: p.apo,
      weeks: [...p.weeks.values()].sort((a, b) => (a.mon < b.mon ? -1 : 1)).map((w) => ({ mon: w.mon, label: lab.get(w.mon) || w.mon, calls: w.calls, conn: w.conn, apo: w.apo })) }));
  return { tot, weeks, members };
}

// ───── DB から読む ─────
async function compute(rg, nameMap) {
  const since = new Date(dayMs(rg.from)), until = new Date(dayMs(rg.to) + 864e5);
  const W = `NOT g.undone AND g.biz = 'MOCHICA' AND g.created_at >= $1 AND g.created_at < $2 AND g.lead_id IS NOT NULL`;
  const [rows, roster, names] = await Promise.all([
    P().query(`SELECT lower(g.caller) AS who, to_char((g.created_at AT TIME ZONE 'Asia/Tokyo')::date, 'YYYY-MM-DD') AS d,
        count(*)::int AS calls, count(*) FILTER (WHERE g.reach = 'person')::int AS conn, count(*) FILTER (WHERE g.outcome = 'apo')::int AS apo
      FROM mc_call_logs g WHERE ${W} GROUP BY 1, 2`, [since, until]).then((r) => r.rows),
    // 名簿のかける人（インサイド）は、期間中に0本でも③に並べる（だれがかけていないかも分かるように）。表が無くても止めない
    P().query(`SELECT DISTINCT lower(email) AS e FROM mc_people WHERE kind = 'is'`).then((r) => r.rows.map((x) => x.e)).catch(() => []),
    nameMap().catch(() => new Map()),
  ]);
  return { from: rg.from, to: rg.to, fromM: rg.fromM, toM: rg.toM, ...summarizeCalls({ rows: rows.filter((r) => r.who), roster, names }) };
}

const _memos = new Map();
export const callstatsReset = () => { _memos.clear(); };

export function registerMcCallStats(app, { adminOnly, nameMap }) {
  // 管理者だけ（メンバー全員の数字が並ぶため。リスト分析と同じ扱い）
  app.get("/api/mccall/callstats", adminOnly(async (req, res) => {
    const rg = callstatsRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const key = `${rg.from}_${rg.to}`;
    let m = _memos.get(key);
    if (!m || req.query.fresh === "1" || Date.now() - m.at > KEEP_MS) {
      if (!m || !m.run) {
        const run = compute(rg, nameMap);
        m = { at: m ? m.at : 0, v: m ? m.v : null, run };
        _memos.set(key, m);
        for (const k of _memos.keys()) { if (_memos.size <= MEMO_MAX) break; if (k !== key) _memos.delete(k); }
        try { m.v = await run; m.at = Date.now(); }
        catch (e) { console.error("[mccallstats] コール分析を数えられませんでした", e.message); _memos.delete(key); return res.status(500).json({ ok: false, error: "コール分析を数えられませんでした。少し待ってから、もう一度開いてください。" }); }
        finally { m.run = null; }
      } else { try { await m.run; } catch {} }
    }
    if (!m.v) return res.status(500).json({ ok: false, error: "コール分析を数えられませんでした。少し待ってから、もう一度開いてください。" });
    res.json({ ok: true, at: new Date(m.at).toISOString(), ...m.v });
  }));
}
