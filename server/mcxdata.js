// MOCHICALL：外から足した印（mc_call_leads.xd）を DB に書く・ASUMO のインテントを写す（2026-11-29 福井さん「足りないデータの取り込み」）
//
// 夜の処理は増やさない：SF の項目の読み直し（mcsfsync.js runNightly・夜1回）の最後に、ここの refreshXd と asumoSync を続けて呼ぶ。
//   refreshXd は DB だけ（SF にも外にも聞かない）。asumoSync は ASUMO の読み取り先が設定されているときだけ ASUMO に聞く。
// xd の中身（切り口の値そのまま。決まりは mcxmark.js）：
//   lostNext・lostNextD（失注の次回アクション日）／event・eventN・eventD（採用イベント）／resch・reschAt・reschBy（リスケ）／
//   line・lineUrl（企業調査の公式 LINE）／hiresSf（SF の採用人数）／intent・intentScore・intentTr・intentAt（ASUMO）／at（作った日時）
// seg に入れないのは、seg が取り込んだ元のデータから作り直される（SEG_V を上げると全部書き直す）ため。xd は夜に作り直す
//
// ASUMO（環境変数。どちらも無ければ ASUMO には聞かない＝インテントは「まだ無い」のまま）：
//   MCCALL_ASUMO_URL … ASUMO のインテントを返す URL（JSON：{ items:[{ name, score, band, triggers, at }], next }。next があれば ?after=next で続きを読む）
//   MCCALL_ASUMO_KEY … その URL の鍵（Authorization: Bearer で送る。ログには出さない）
import { dbPool } from "./db.js";
import { ckeyOf } from "./mcseg.js";
import { lostNextOf, eventOf, reschOf, lineOf, hiresOf, companyOfApoLabel, intentNorm, RESCH_MEMO_RE, XV } from "./mcxmark.js";

const P = () => dbPool();
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

let _ready = null;
export function ensureXd() {
  if (_ready) return _ready;
  _ready = (async () => {
    await P().query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS xd JSONB`);
    // ASUMO のインテント（会社名の鍵 ckeyOf で結ぶ。マイナビの調べ mc_mynavi と同じ結び方）。got_at＝ASUMO から読んだ日時
    await P().query(`CREATE TABLE IF NOT EXISTS mc_asumo_intent (ckey TEXT PRIMARY KEY, name TEXT, score REAL, band TEXT, triggers JSONB, at TIMESTAMPTZ, got_at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// ---- ASUMO ----
export const asumoConfigured = () => !!(process.env.MCCALL_ASUMO_URL && process.env.MCCALL_ASUMO_KEY);
const ASUMO_FRESH_DAYS = 3;   // この日数より前に読んだインテントは使わない（インテントは数週間で古くなるので、読めない日が続いたら出さない）
export async function asumoSync({ fetchFn = globalThis.fetch, maxPages = 100 } = {}) {
  if (!asumoConfigured()) return { skipped: "ASUMO の読み取り先（MCCALL_ASUMO_URL・MCCALL_ASUMO_KEY）が設定されていません" };
  await ensureXd();
  const t0 = Date.now(); let pages = 0, got = 0, bad = 0, after = "";
  for (; pages < maxPages; ) {
    const u = new URL(process.env.MCCALL_ASUMO_URL); if (after) u.searchParams.set("after", after);
    const c = new AbortController(); const tm = setTimeout(() => c.abort(), 20000); if (tm.unref) tm.unref();
    let j;
    try {
      const r = await fetchFn(u.toString(), { headers: { authorization: `Bearer ${process.env.MCCALL_ASUMO_KEY}`, accept: "application/json" }, signal: c.signal });
      if (!r.ok) throw new Error(`ASUMO が ${r.status} を返しました`);
      j = await r.json();
    } finally { clearTimeout(tm); }
    pages++;
    const items = (Array.isArray(j) ? j : (j && j.items) || []).map(intentNorm);
    const rows = []; const seen = new Set();
    for (const it of items) { if (!it) { bad++; continue; } const k = ckeyOf(it.name); if (k.length < 2 || seen.has(k)) continue; seen.add(k); rows.push({ k, ...it }); }
    if (rows.length) await P().query(`INSERT INTO mc_asumo_intent (ckey, name, score, band, triggers, at, got_at)
        SELECT x.k, x.name, x.score, x.band, x.triggers, x.at, now() FROM jsonb_to_recordset($1::jsonb) AS x(k text, name text, score real, band text, triggers jsonb, at timestamptz)
        ON CONFLICT (ckey) DO UPDATE SET name=EXCLUDED.name, score=EXCLUDED.score, band=EXCLUDED.band, triggers=EXCLUDED.triggers, at=EXCLUDED.at, got_at=now()`, [JSON.stringify(rows)]);
    got += rows.length;
    after = j && !Array.isArray(j) && j.next ? String(j.next).slice(0, 200) : "";
    if (!after) break;
  }
  return { pages, got, bad, ms: Date.now() - t0 };
}

// ---- kinbot のアポ（MOCHICA）で「リスケ」で外れたもの。読むだけ（smart_links は kinbot のアポの表。書かない） ----
async function smartResch() {
  const m = new Map();
  try {
    const rs = (await P().query(`SELECT s.label, COALESCE(s.apo_at, s.created_at) AS taken,
        (SELECT min(z.start_time) FROM smart_links z WHERE z.resched_of = s.slug AND NOT COALESCE(z.excluded,false)) AS new_at
      FROM smart_links s WHERE COALESCE(s.business,'') = 'MOCHICA' AND s.excluded AND s.excluded_reason = 'リスケ'
        AND COALESCE(s.apo_at, s.created_at) > now() - interval '180 days' ORDER BY 2`)).rows;
    for (const r of rs) {
      const k = ckeyOf(companyOfApoLabel(r.label)); if (k.length < 2) continue;
      const v = r.new_at && new Date(r.new_at).getTime() > Date.now() ? { st: "新しい日程あり", at: new Date(r.new_at).toISOString() } : r.new_at ? null : { st: "日程未確定", at: new Date(r.taken).toISOString() };
      if (v) m.set(k, v); else m.delete(k);
    }
  } catch (e) { if (!/smart_links/.test(String(e.message))) console.error("[mcxdata] kinbot のアポのリスケを読めませんでした", e.message); }
  return m;
}

// ---- 1件の xd を作る（DB の行 → 印） ----
export function xdOf(c, { intents = null, smart = null, now = Date.now() } = {}) {
  const sfx = c.sfx && !c.sfx._missing ? c.sfx : null, seg = c.seg || {};
  const x = { v: 1, at: new Date(now).toISOString() };
  // 失注の次回アクション日：SF 未連携は分からない
  if (!sfx) x.lostNext = XV.unknownSf;
  else { const l = lostNextOf(sfx.Lostopp_nextaction__c, now); x.lostNext = l ? l.st : XV.none; if (l) x.lostNextD = l.d; }
  // 採用イベント：子の問い合わせで読めたリードだけ（_cm が無いのは、まだ読んでいない・キャンペーンを読めない）
  const ev = sfx ? eventOf(sfx._cm, now) : null;
  x.event = ev ? ev.st : XV.unknownSf; if (ev && ev.n) { x.eventN = ev.n; x.eventD = ev.d; }
  // リスケ
  const lost = [sfx && sfx.Lostopp_reason1__c, sfx && sfx.Lostopp_reason2__c, seg.lost && seg.lost.reason, seg.lost && seg.lost.reason2];
  const r = reschOf({ apos: c.apos || [], rmemo: c.rmemo, smart: smart && seg.ckey ? smart.get(seg.ckey) : null, lost, now });
  x.resch = r ? r.st : "リスケなし"; if (r) { x.reschAt = r.at || null; x.reschBy = r.by; }
  // 公式 LINE（企業調査の分だけ。架電で聞いた答えは切り口の式でその場で見る）
  const ln = lineOf(c.research, null); if (ln) { x.line = ln; if (c.research.line.url) x.lineUrl = String(c.research.line.url).slice(0, 200); }
  // SF の採用人数（架電で聞いた目標は切り口の式でその場で見る）
  const h = hiresOf(null, sfx); if (h) x.hiresSf = h.st;
  // ASUMO のインテント（読み取り先が設定されていて、会社名の鍵が当たったものだけ）
  if (intents) { const it = seg.ckey ? intents.get(seg.ckey) : null;
    if (it) { x.intent = it.band; x.intentScore = it.score; x.intentTr = it.triggers || []; x.intentAt = it.at; } else x.intent = "ASUMO に無い会社"; }
  return x;
}

// ---- 印を作り直す（leadIds が無ければ、閉じていないリストの終わっていない・重複でないリード全部） ----
export async function refreshXd({ leadIds = null, now = Date.now() } = {}) {
  await ensureXd();
  const t0 = Date.now();
  const smart = await smartResch();
  let intents = null;
  //   ASUMO の読み取り先があるときだけインテントを付ける（無いときは「ASUMO に無い会社」と誤って出さない）
  if (asumoConfigured()) {
    intents = new Map((await P().query(`SELECT ckey, score, band, triggers, at FROM mc_asumo_intent WHERE got_at > now() - interval '${ASUMO_FRESH_DAYS} days'`)).rows
      .map((r) => [r.ckey, { score: Number(r.score), band: r.band, triggers: r.triggers || [], at: r.at ? new Date(r.at).toISOString() : null }]));
  }
  const ids = leadIds ? leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0) : null;
  if (ids && !ids.length) return { n: 0 };
  let n = 0;
  for (let after = 0, round = 0; round < 1000; round++) {
    const p = [after]; let w = `c.id > $1`;
    if (ids) { p.push(ids); w += ` AND c.id = ANY($2::int[])`; } else w += ` AND NOT c.done AND c.dup_of IS NULL AND NOT l.closed`;
    const rs = (await P().query(`SELECT c.id, c.seg, c.sfx, c.research,
        (SELECT json_agg(json_build_object('at', g.apo_at, 'c', g.created_at, 'moved', CASE WHEN jsonb_typeof(g.apo_flow->'moved') = 'array' THEN jsonb_array_length(g.apo_flow->'moved') ELSE 0 END) ORDER BY g.created_at DESC)
          FROM mc_call_logs g WHERE g.lead_id = c.id AND g.outcome = 'apo' AND NOT g.undone) AS apos,
        (SELECT max(g.created_at) FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND COALESCE(g.outcome,'') <> 'apo' AND COALESCE(g.memo,'') ~ ${lit(RESCH_MEMO_RE)}) AS rmemo
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE ${w} ORDER BY c.id LIMIT 2000`, p)).rows;
    if (!rs.length) break;
    const items = rs.map((c) => ({ id: c.id, xd: xdOf(c, { intents, smart, now }) }));
    await P().query(`UPDATE mc_call_leads c SET xd = x.xd FROM jsonb_to_recordset($1::jsonb) AS x(id int, xd jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
    n += rs.length; after = rs[rs.length - 1].id;
    if (rs.length < 2000) break;
  }
  return { n, intents: intents ? intents.size : null, smart: smart.size, ms: Date.now() - t0 };
}
