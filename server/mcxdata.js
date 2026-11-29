// MOCHICALL：外から足した印（mc_call_leads.xd）を DB に書く・インテントを付ける（2026-11-29 福井さん「足りないデータの取り込み」）
//
// 夜の処理は増やさない：SF の項目の読み直し（mcsfsync.js runNightly・夜1回）の最後に、ここの refreshXd を呼ぶ。
//   refreshXd は DB だけ（SF にも外にも聞かない）。
// xd の中身（切り口の値そのまま。決まりは mcxmark.js）：
//   lostNext・lostNextD（失注の次回アクション日）／event・eventN・eventD（採用イベント）／resch・reschAt・reschBy（リスケ）／
//   line・lineUrl（企業調査の公式 LINE）／hiresSf（SF の採用人数）／intent・intentScore・intentTr・intentAt・intentWhy・intentTalk（インテント。mcintent.js）／at（作った日時）
// seg に入れないのは、seg が取り込んだ元のデータから作り直される（SEG_V を上げると全部書き直す）ため。xd は夜に作り直す
//
// インテント（2026-11-30 福井さん「ASUMO の URL を使わず、ASUMO の実装を SHOBO に移して」）：
//   前は ASUMO の URL（MCCALL_ASUMO_URL・MCCALL_ASUMO_KEY）から写していたが、やめた。採用ページを SHOBO が自分で月1回読み（mcintent.js）、
//   ここでは保存したシグナルからリードごとに点と帯を作るだけ（外には聞かない）
import { dbPool } from "./db.js";
import { ckeyOf } from "./mcseg.js";
import { lostNextOf, eventOf, reschOf, lineOf, hiresOf, companyOfApoLabel, RESCH_MEMO_RE, XV } from "./mcxmark.js";
import { ensureIntent, loadHits, loadSeen, intentForLead } from "./mcintent.js";

const P = () => dbPool();
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

let _ready = null;
export function ensureXd() {
  if (_ready) return _ready;
  _ready = (async () => {
    await P().query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS xd JSONB`);
    //   人・自動の調べで足した切り口の値（2026-11-30 充足率 Item 15。書くのは mcfill.js）。切り口の式が読むので、ここで一緒に作る
    await P().query(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS fill JSONB`);
    //   切り口の充足の式が Web 調べの表を読むので、まだ作られていない環境でも読めるようにする（作りは mccutweb.js と同じ。中身は入れない）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_cut_web (ckey TEXT PRIMARY KEY, company TEXT, data JSONB, steps JSONB, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_cut_web_ctl (id INT PRIMARY KEY, on_ BOOLEAN NOT NULL DEFAULT false, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await ensureIntent();
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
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
export function xdOf(c, { intent = null, smart = null, now = Date.now() } = {}) {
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
  // インテント（採用ページの観測＋ATS の更改期・人事の薄さ。会社名の鍵で結ぶ）
  if (intent) Object.assign(x, intentForLead(c, { ...intent, now: new Date(now) }));
  else if (c.xd) for (const k of ["intent", "intentScore", "intentTr", "intentAt", "intentWhy", "intentTalk"]) if (c.xd[k] !== undefined) x[k] = c.xd[k];   // 読めなかった夜は前の値を残す
  return x;
}

// ---- 印を作り直す（leadIds が無ければ、閉じていないリストの終わっていない・重複でないリード全部） ----
export async function refreshXd({ leadIds = null, now = Date.now() } = {}) {
  await ensureXd();
  const t0 = Date.now();
  const smart = await smartResch();
  // インテント：保存したシグナル（会社ごと・シグナルごとに最新1件）と「読めたことがある会社」。読めなくても、ほかの印は作る
  let intent = null;
  try { intent = { hits: await loadHits(), seen: await loadSeen() }; } catch (e) { console.error("[mcxdata] インテントを読めませんでした（前のまま）", e.message); }
  const ids = leadIds ? leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0) : null;
  if (ids && !ids.length) return { n: 0 };
  let n = 0;
  for (let after = 0, round = 0; round < 1000; round++) {
    const p = [after]; let w = `c.id > $1`;
    if (ids) { p.push(ids); w += ` AND c.id = ANY($2::int[])`; } else w += ` AND NOT c.done AND c.dup_of IS NULL AND NOT l.closed`;
    const rs = (await P().query(`SELECT c.id, c.company, c.seg, c.sfx, c.research, c.hearing, c.xd,
        (SELECT json_agg(json_build_object('at', g.apo_at, 'c', g.created_at, 'moved', CASE WHEN jsonb_typeof(g.apo_flow->'moved') = 'array' THEN jsonb_array_length(g.apo_flow->'moved') ELSE 0 END) ORDER BY g.created_at DESC)
          FROM mc_call_logs g WHERE g.lead_id = c.id AND g.outcome = 'apo' AND NOT g.undone) AS apos,
        (SELECT max(g.created_at) FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND COALESCE(g.outcome,'') <> 'apo' AND COALESCE(g.memo,'') ~ ${lit(RESCH_MEMO_RE)}) AS rmemo
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE ${w} ORDER BY c.id LIMIT 2000`, p)).rows;
    if (!rs.length) break;
    const items = rs.map((c) => ({ id: c.id, xd: xdOf(c, { intent, smart, now }) }));
    await P().query(`UPDATE mc_call_leads c SET xd = x.xd FROM jsonb_to_recordset($1::jsonb) AS x(id int, xd jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
    n += rs.length; after = rs[rs.length - 1].id;
    if (rs.length < 2000) break;
  }
  return { n, intents: intent ? intent.hits.size : null, smart: smart.size, ms: Date.now() - t0 };
}
