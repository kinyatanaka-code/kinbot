// MOCHICALL のインテント（＝その会社に「今、窓が開いているか」）を SHOBO の中で作る（2026-11-30 福井さん
//   「インテントを ASUMO の URL を使わず、ASUMO 側の実装を SHOBO に移す形で」）。
//
// 前は ASUMO が作ったインテントを、ASUMO の URL（MCCALL_ASUMO_URL）から夜に写していた。URL も鍵も本番に無く、ずっと空だった。
// いまは ASUMO と同じやり方を SHOBO の中で回す：
//   ① 会社の採用ページを月1回だけ読む（mcintent_fetch.js。robots.txt を守る・1社最大4枚・同じサイトは3秒あける）
//   ② 読んだ中身を前回と比べ、決まった言い回しと差だけでシグナルを起こす（mcintent_detect.js。AI は使わない）
//   ③ シグナルを9つのトリガーに分け、古いものは減らして 0〜100点にする（mcintent_triggers.js。70点以上＝窓が開いている・40点以上＝予兆あり）
//   ④ 夜の「外から足した印」（mcxdata.js refreshXd）で、リードごとの印 xd.intent・intentScore・intentTr に入れる
// ASUMO と同じく、点は ICP（だれが良い客か）とは別の軸で持つ（混ぜると「良い会社だから高いのか、今動いているから高いのか」が分からなくなる）。
//
// 表（どちらも会社名の鍵 ckeyOf で結ぶ。同じ会社がいくつかのリストにいても1回しか読まない）：
//   mc_intent_snap … 1社1行。最後に読めた採用ページの中身（extract）と指紋（fp）・最後に見た日・続けて読めなかった回数
//   mc_intent_hits … 起きたシグナル。同じ会社・同じシグナルは月に1件だけ（ASUMO の signalDedupeKey と同じ）
//
// 環境変数（どれも無くてよい）：
//   MCCALL_INTENT_SWEEP=0 … 採用ページを読みに行くのを止める（点の計算は残る）
//   MCCALL_INTENT_DAILY   … 1日に読む会社の数の上限（既定 300 社。1社最大4枚なので 1日1,200枚まで）
//   MCCALL_INTENT_CONC    … 同時に読む会社の数（既定 2）
import { dbPool } from "./db.js";
import { ckeyOf } from "./mcseg.js";
import { fetchRecruitSnapshot, politeStats } from "./mcintent_fetch.js";
import { diffRecruit, extractFingerprint, hasV2Fields, SIGNAL_DEFS, atsRenewalSignal, hrThinSignal, applyPreemptive } from "./mcintent_detect.js";
import { summarizeIntent, TRIGGERS } from "./mcintent_triggers.js";

const P = () => dbPool();

// 切り口・ICP の条件で使う言葉は mcxmark.js（帯3つは ASUMO と同じ。最後の1つは「読めていないので分からない」＝静かとは分ける）
import { INTENT_UNREAD, INTENT_ORDER } from "./mcxmark.js";
export { INTENT_UNREAD, INTENT_ORDER };

// 巡回の間隔（ASUMO lib/signals/repo.ts と同じ）：月1回。続けて読めなければ間をのばし、4回続けて読めなければ諦める
export const SWEEP_INTERVAL_DAYS = 30;
export const SWEEP_FAIL_BACKOFF_DAYS = 30;
export const SWEEP_MAX_FAILS = 4;

let _ready = null;
export function ensureIntent() {
  if (_ready) return _ready;
  _ready = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS mc_intent_snap (ckey TEXT PRIMARY KEY, name TEXT, site TEXT, url TEXT, fp TEXT, extract JSONB,
      first_seen TIMESTAMPTZ, last_seen TIMESTAMPTZ, changed_at TIMESTAMPTZ, checked_at TIMESTAMPTZ, fail_count INT NOT NULL DEFAULT 0, last_error TEXT)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_intent_hits (ckey TEXT NOT NULL, signal TEXT NOT NULL, ym TEXT NOT NULL, observed_at TIMESTAMPTZ NOT NULL, hit JSONB,
      created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (ckey, signal, ym))`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_intent_hits_at ON mc_intent_hits(ckey, observed_at DESC)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

/* ============================ 巡回するかどうか（ASUMO isDueForSweep） ============================ */
export function isDue(s, now = new Date()) {
  if (!s) return true;
  if ((s.fail_count || 0) >= SWEEP_MAX_FAILS) return false;
  if (s.fp && !hasV2Fields(s.extract)) return true;
  if (!s.checked_at) return true;
  const t = new Date(s.checked_at).getTime();
  if (!Number.isFinite(t)) return true;
  return (now.getTime() - t) / 86400000 >= SWEEP_INTERVAL_DAYS + (s.fail_count || 0) * SWEEP_FAIL_BACKOFF_DAYS;
}

/* ============================ 会社の公式サイト ============================ */
// 読む先は「その会社の公式サイト」だけ。求人媒体・gBizINFO・BALES・検索・SNS・ニュースのページを公式サイトとして読むと、
//   よその会社の掲載を「この会社の動き」と取り違え、第三者のサイトにも毎月当てることになる（2026-11-30 の見直しで直した）。
//   見分けはホスト名だけで行う（パスで見ると、公式サイトの /recruit/indeed-... のようなページまで落としてしまう）
const NOT_OWN_HOST = /(^|\.)(gbiz\.go\.jp|houjin-bangou\.nta\.go\.jp|mynavi\.jp|rikunabi\.com|career-tasu\.jp|gakujo\.ne\.jp|onecareer\.jp|wantedly\.com|doda\.jp|type\.jp|en-japan\.com|en-gage\.net|green-japan\.com|indeed\.com|indeed\.jp|hellowork\.mhlw\.go\.jp|hellowork\.go\.jp|townwork\.net|baitoru\.com|jobcan\.jp|jobcan\.ne\.jp|herp\.careers|openwork\.jp|vorkers\.com|en-hyouban\.com|bizreach\.jp|airwork\.net|arwrk\.net|offerbox\.jp|careerticket\.jp|kyujinbox\.com|job-medley\.com|baseconnect\.in|salesnow\.jp|bales\.[a-z.]+|duckduckgo\.com|bing\.com|yahoo\.co\.jp|google\.[a-z.]+|goo\.gl|facebook\.com|twitter\.com|x\.com|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|line\.me|lin\.ee|prtimes\.jp|nikkei\.com|wikipedia\.org|mapion\.co\.jp|navitime\.co\.jp|itp\.ne\.jp|salesforce\.com|force\.com|zoom\.us|notion\.site|note\.com|ameblo\.jp|hatenablog\.com)$/i;
// 元データの列名で、公式サイトを入れる列だけを見る（求人の URL・BALES のページなどの列は見ない）
const SITE_KEY = /^(url|web|website|hp|homepage|home_page|companyurl|company_url|corporateurl|site|siteurl|ホームページ|ホームページurl|hp url|会社url|企業url|会社hp|企業hp|公式サイト|会社サイト|企業サイト|サイト|webサイト|webサイトurl|ウェブサイト)$/i;
export function ownSiteUrl(raw) {
  let s = String(raw || "").trim();
  if (!s || /@/.test(s) || /\s/.test(s)) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    const ipOk = process.env.MCCALL_INTENT_ALLOW_PRIVATE === "1" && /^127\./.test(u.hostname);   // 手元の試験の偽のサイトだけ
    if ((!ipOk && !/\.[a-z]{2,}$/i.test(u.hostname)) || NOT_OWN_HOST.test(u.hostname)) return "";
    return `${u.protocol}//${u.host}/`;   // 公式サイトはトップから読む（採用ページはトップのリンクからたどる）
  } catch { return ""; }
}
// 公式サイト：企業調査が見つけたもの（research.site）→ リストの元データ（info.web・公式サイトの列）→ 企業調査の根拠の URL（公式サイト以外を除く）
export function siteOfLead(lead) {
  const I = lead.info || {};
  const cands = [lead.rsite, I.web];
  for (const [k, v] of Object.entries(lead.data || {})) if (typeof v === "string" && SITE_KEY.test(String(k).replace(/\s+/g, "").trim())) cands.push(v);
  for (const u of Array.isArray(lead.sources) ? lead.sources : []) cands.push(u);
  for (const c of cands) { const u = ownSiteUrl(c); if (u) return u; }
  return "";
}

/* ============================ 1社を読む（ASUMO observeRecruitPage） ============================ */
const hitRow = (h) => ({ evidence: h.evidence, url: h.url || "", detail: h.detail || {}, ...(h.strength != null ? { strength: h.strength } : {}), ...(h.quote ? { quote: h.quote } : {}) });

export async function observeCompany({ ckey, name = "", site }, { signal, at = new Date().toISOString(), fetchSnap = fetchRecruitSnapshot } = {}) {
  await ensureIntent();
  const cur = (await P().query(`SELECT url, fp, extract, fail_count FROM mc_intent_snap WHERE ckey=$1`, [ckey])).rows[0] || null;
  let snap = null, err = "";
  try { snap = await fetchSnap({ siteUrl: site, knownRecruitUrl: cur && cur.fp ? cur.url : "" }, signal || new AbortController().signal); }
  catch (e) { err = String(e && e.message || e).slice(0, 120); }
  if (!snap) {
    // 読めなかった回も残す（残さないと、URL が死んでいる会社を毎回引いて、ほかの会社が読まれない）
    await P().query(`INSERT INTO mc_intent_snap (ckey, name, site, url, fp, extract, first_seen, last_seen, checked_at, fail_count, last_error)
      VALUES ($1,$2,$3,$3,'','{}'::jsonb,$4,$4,$4,1,$5)
      ON CONFLICT (ckey) DO UPDATE SET checked_at=$4, fail_count=mc_intent_snap.fail_count+1, last_error=$5, site=$3, name=COALESCE(NULLIF($2,''), mc_intent_snap.name)`,
      [ckey, name, site, at, err || "採用ページを読めませんでした（URL が違う・つながらない・robots.txt で断られた）"]);
    return { ok: false, signals: 0, reason: err || "読めませんでした" };
  }
  const prev = cur && cur.fp && cur.extract && Object.keys(cur.extract).length ? cur.extract : null;
  const hits = diffRecruit({ prev, next: snap.extract, observedAt: at, url: snap.url, prevUrl: cur && cur.fp ? cur.url || undefined : undefined });
  const fp = extractFingerprint(snap.extract);
  const changed = !cur || cur.fp !== fp;
  await P().query(`INSERT INTO mc_intent_snap (ckey, name, site, url, fp, extract, first_seen, last_seen, changed_at, checked_at, fail_count, last_error)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$7,$7,0,NULL)
    ON CONFLICT (ckey) DO UPDATE SET name=COALESCE(NULLIF($2,''), mc_intent_snap.name), site=$3, url=$4, fp=$5, extract=$6, last_seen=$7, checked_at=$7, fail_count=0, last_error=NULL,
      first_seen=CASE WHEN COALESCE(mc_intent_snap.fp,'') = '' THEN $7 ELSE mc_intent_snap.first_seen END,
      changed_at=CASE WHEN mc_intent_snap.fp IS DISTINCT FROM $5 THEN $7 ELSE mc_intent_snap.changed_at END`,
    [ckey, name, site, snap.url, fp, JSON.stringify(snap.extract), at]);
  let n = 0;
  if (hits.length) {
    const rows = hits.map((h) => ({ s: h.signal, ym: String(h.observedAt).slice(0, 7), at: h.observedAt, hit: hitRow(h) }));
    const r = await P().query(`INSERT INTO mc_intent_hits (ckey, signal, ym, observed_at, hit)
      SELECT $1, x.s, x.ym, x.at, x.hit FROM jsonb_to_recordset($2::jsonb) AS x(s text, ym text, at timestamptz, hit jsonb)
      ON CONFLICT (ckey, signal, ym) DO NOTHING`, [ckey, JSON.stringify(rows)]);
    n = r.rowCount || 0;
  }
  return { ok: true, url: snap.url, changed, first: !prev, signals: n, kinds: [...new Set(hits.map((h) => h.signal))] };
}

/* ============================ 保存したシグナルを読む（ASUMO hitFromEvent・loadSignalHits） ============================ */
// 重みは保存せず、今の定義（SIGNAL_DEFS）から取り直す（直したときに、前に見つけた会社だけ古い重みで残らないように）。
// 定義から消したシグナルは読まない
export function hitFromRow(r) {
  const def = SIGNAL_DEFS[r.signal]; if (!def) return null;
  const p = r.hit || {};
  const st = p.strength != null && Number.isFinite(Number(p.strength)) ? Math.max(0, Math.min(1, Number(p.strength))) : null;
  return { signal: r.signal, kind: def.kind, confidence: def.confidence, weight: (def.weight ?? 1) * (st ?? 1),
    observedAt: new Date(r.observed_at).toISOString(), evidence: String(p.evidence ?? def.label), url: p.url || undefined, detail: p.detail || undefined,
    ...(st != null ? { strength: st } : {}), ...(p.quote ? { quote: String(p.quote) } : {}) };
}
// 会社ごと・シグナルごとに一番新しい1件だけ（同じ掲載が3か月並んでも、点が積み上がらないように）
export async function loadHits(ckeys = null) {
  await ensureIntent();
  const rs = (await P().query(`SELECT DISTINCT ON (ckey, signal) ckey, signal, observed_at, hit FROM mc_intent_hits
    ${ckeys ? "WHERE ckey = ANY($1::text[])" : ""} ORDER BY ckey, signal, observed_at DESC`, ckeys ? [ckeys] : [])).rows;
  const m = new Map();
  for (const r of rs) { const h = hitFromRow(r); if (!h) continue; if (!m.has(r.ckey)) m.set(r.ckey, []); m.get(r.ckey).push(h); }
  return m;
}
// 読めたことがあるか（＝「静か」と言ってよいか）。読めていない会社は「静か」ではなく「読めていない」にする
export async function loadSeen(ckeys = null) {
  await ensureIntent();
  const rs = (await P().query(`SELECT ckey FROM mc_intent_snap WHERE COALESCE(fp,'') <> '' ${ckeys ? "AND ckey = ANY($1::text[])" : ""}`, ckeys ? [ckeys] : [])).rows;
  return new Set(rs.map((r) => r.ckey));
}

/* ============================ 毎回その場で作るシグナル（ASUMO derivedHits）。保存しない ============================ */
const num = (s) => { const m = String(s ?? "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/,/g, "").match(/\d{1,6}/); return m ? Number(m[0]) : null; };
// 利用中の ATS：SF の ATS（seg.ats）→ 架電のヒアリング（利用していない＝競合なし）
export function derivedInputOf(lead) {
  const seg = lead.seg || {}, hr = lead.hearing || {}, sfx = lead.sfx && !lead.sfx._missing ? lead.sfx : {}, rs = lead.research || {};
  let ats = String(seg.ats || "").trim();
  if (!ats && hr.ats === "利用している") ats = "採用管理ツール（ヒアリングで利用中）";
  if (hr.ats === "利用していない") ats = "";
  const hire = num(hr.target) || num(sfx.Number_of_hires__c) || num(rs.headcount);
  const employees = num(rs.employees);
  return { atsName: ats, hire: hire && hire > 0 ? hire : null, employees: employees && employees > 0 ? employees : null, hasRivalAts: !!ats && !/無し|なし|未導入|none/i.test(ats) };
}
export function derivedHits(v, now) {
  const out = [];
  const a = atsRenewalSignal(v.atsName ?? "", now); if (a) out.push(a);
  const t = hrThinSignal({ hire: v.hire ?? null, employees: v.employees ?? null, hasRivalAts: !!v.hasRivalAts }, now); if (t) out.push(t);
  return out;
}

/* ============================ 1件のリードのインテント（xd に入れる形） ============================ */
// 観測ぶんには先に「先回り」（去年の秋採用を、今年の母集団づくりの前に呼び戻す）を掛ける（ASUMO intentOf と同じ）
export function intentForLead(lead, { hits = new Map(), seen = new Set(), now = new Date() } = {}) {
  const ck = (lead.seg && lead.seg.ckey) || ckeyOf(lead.company || "");
  const observed = ck ? hits.get(ck) || [] : [];
  const all = [...applyPreemptive(observed, now), ...derivedHits(derivedInputOf(lead), now)];
  const s = all.length ? summarizeIntent(all, now) : null;
  if (s && s.hits.length) {
    return { intent: s.band, intentScore: s.score, intentTr: s.kinds.map((k) => (TRIGGERS[k] || {}).label || k), intentAt: s.latestAt || null,
      intentWhy: String(s.whyNow || "").slice(0, 200), intentTalk: String(s.opener || "").slice(0, 300) };
  }
  if (ck && seen.has(ck)) return { intent: "静か", intentScore: 0, intentTr: [], intentAt: null };
  return { intent: INTENT_UNREAD, intentTr: [] };
}

/* ============================ 巡回（ASUMO lib/jobs/signal-sweep.ts と同じく、決まった数だけ・AI なし） ============================ */
const DAILY = Math.max(0, parseInt(process.env.MCCALL_INTENT_DAILY || "300", 10) || 0);
const CONC = Math.max(1, Math.min(4, parseInt(process.env.MCCALL_INTENT_CONC || "2", 10) || 2));
export const sweepOn = () => process.env.MCCALL_INTENT_SWEEP !== "0" && DAILY > 0;
const jstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const JST_TODAY = `((now() AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo')`;
let _q = [], _qDay = "", _day = "", _count = 0, _running = 0, _last = null;
const _busy = new Set(), _touched = new Set();

// 今日読む会社の列（1日1回だけ作る）。調べる先は MOCHICALL の閉じていないリストの、終わっていない・重複でないリード。
//   並びは ASUMO と同じく「まだ一度も読んでいない会社」が先、次に最後に見た日が古い順。同じ順ならホットな会社を先に
export async function buildQueue(now = new Date()) {
  await ensureIntent();
  // 中身（extract）は読まない（会社が増えるとメモリを食うので、要る「v2 の項目があるか」だけを DB で見る）
  const snaps = new Map((await P().query(`SELECT ckey, fp, checked_at, fail_count, (extract ? 'mediaGradYear' AND jsonb_typeof(extract->'seminarDates') = 'array') AS v2 FROM mc_intent_snap`)).rows
    .map((r) => [r.ckey, { ...r, extract: r.v2 ? { mediaGradYear: 0, seminarDates: [] } : null }]));
  const by = new Map();
  for (let after = 0, round = 0; round < 500; round++) {
    //   元データ（data）は丸ごと読まず、URL らしい値の入った列だけを DB で抜き出す
    const rs = (await P().query(`SELECT c.id, c.company, c.seg->>'ckey' AS ckey, jsonb_build_object('web', c.info->>'web') AS info,
        (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each_text(CASE WHEN jsonb_typeof(c.data) = 'object' THEN c.data ELSE '{}'::jsonb END) e WHERE e.value ~ '\.' AND length(e.value) < 300) AS data,
        c.research->'sources' AS sources, c.research->>'site' AS rsite, COALESCE(c.hot,0) AS hot
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      WHERE c.id > $1 AND NOT l.closed AND NOT COALESCE(l.stock,false) AND NOT c.done AND c.dup_of IS NULL AND COALESCE(c.company,'') <> ''
      ORDER BY c.id LIMIT 3000`, [after])).rows;
    if (!rs.length) break;
    for (const c of rs) {
      const ck = c.ckey || ckeyOf(c.company); if (!ck || ck.length < 2) continue;
      const o = by.get(ck); const site = o && o.site ? o.site : siteOfLead(c);
      if (!o) by.set(ck, { ckey: ck, name: c.company, site, hot: c.hot }); else { o.site = site; o.hot = Math.max(o.hot, c.hot); }
    }
    after = rs[rs.length - 1].id;
    if (rs.length < 3000) break;
  }
  const out = [];
  for (const t of by.values()) {
    if (!t.site) continue;   // 見に行く先が無い（公式サイトは企業調査が見つける。ここで推測しない）
    const s = snaps.get(t.ckey) || null;
    if (!isDue(s, now)) continue;
    out.push({ ...t, order: s && s.checked_at ? new Date(s.checked_at).toISOString() : "" });
  }
  out.sort((a, b) => a.order.localeCompare(b.order) || b.hot - a.hot);
  return out;
}

async function afterBatch() {
  // 読んだ会社のリードだけ、印（xd）を作り直す（夜を待たずに切り口へ出す）。夜の作り直しでも全件を直す
  const ck = [..._touched]; _touched.clear(); if (!ck.length) return;
  try {
    const ids = (await P().query(`SELECT id FROM mc_call_leads WHERE seg->>'ckey' = ANY($1::text[]) AND NOT done AND dup_of IS NULL`, [ck])).rows.map((r) => r.id);
    if (ids.length) { const { refreshXd } = await import("./mcxdata.js"); await refreshXd({ leadIds: ids }); }
  } catch (e) { console.error("[mcintent] 読んだ会社の印を作り直せませんでした（夜に直ります）", e.message); }
}

export async function intentPump() {
  if (!P() || !sweepOn()) return;
  if (_day !== jstDay()) {
    // 1日の数は DB の「今日見た数」から数える（再起動で 0 に戻って上限を超えないように。mcplay.js の企業調査と同じ）
    _day = jstDay(); _count = DAILY;
    try { await ensureIntent(); _count = Number((await P().query(`SELECT count(*)::int AS n FROM mc_intent_snap WHERE checked_at >= ${JST_TODAY}`)).rows[0].n) || 0; }
    catch (e) { _day = ""; console.error("[mcintent] 今日読んだ数を数えられませんでした（あとで数え直します）", e.message); return; }
  }
  if (_qDay !== jstDay()) { _qDay = jstDay(); try { _q = await buildQueue(); } catch (e) { _qDay = ""; console.error("[mcintent] 読む会社の列を作れませんでした", e.message); return; } }
  while (_running < CONC && _count < DAILY && _q.length) {
    const t = _q.shift(); if (_busy.has(t.ckey)) continue;
    _busy.add(t.ckey); _running++; _count++;
    observeCompany(t).then((r) => { _last = { at: new Date().toISOString(), ckey: t.ckey, ok: r.ok, signals: r.signals || 0 }; if (r.ok) _touched.add(t.ckey); })
      .catch((e) => console.error("[mcintent] 採用ページ", t.ckey, e.message))
      .finally(() => {
        _busy.delete(t.ckey); _running--;
        if (_running === 0 && (_touched.size >= 50 || !_q.length || _count >= DAILY)) afterBatch().catch(() => {});
        setTimeout(() => intentPump().catch(() => {}), 500);
      });
  }
}

export async function intentState() {
  await ensureIntent();
  const r = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE COALESCE(fp,'') <> '')::int AS read,
      count(*) FILTER (WHERE fail_count >= ${SWEEP_MAX_FAILS})::int AS gaveup, count(*) FILTER (WHERE checked_at >= ${JST_TODAY})::int AS today,
      (SELECT count(*)::int FROM mc_intent_hits) AS hits FROM mc_intent_snap`)).rows[0];
  return { on: sweepOn(), daily: DAILY, conc: CONC, queue: _q.length, running: _running, companies: r.n, read: r.read, gaveUp: r.gaveup, today: r.today, hits: r.hits, last: _last, fetch: { ...politeStats } };
}

let _started = false;
export function startIntentSweep() {
  if (_started) return; _started = true;
  // 起動直後は企業調査・ほかの処理と重ならないよう少し待つ。そのあとは5分ごとに「列に残りがあれば続きを読む」だけ
  const t1 = setTimeout(() => intentPump().catch(() => {}), 90e3); if (t1.unref) t1.unref();
  const t2 = setInterval(() => intentPump().catch(() => {}), 5 * 60e3); if (t2.unref) t2.unref();
}
