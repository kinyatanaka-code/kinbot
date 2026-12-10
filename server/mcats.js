// mcats.js — 利用ATSの推定を MOCHICALL の全リードで回す（2026-11-30 福井さん「ASUMO の利用ATS推定システムを MOCHICALL に移植して」）
//
// なぜ作ったか：
//   切り口の「競合 ATS の利用」は、SF の利用中ATS（ATS__c）・架電で聞いた値・足りない情報の Web 調べ（mccutweb.js）でしか埋まらない。
//   Web 調べは「公式サイトから ATS へのリンクがある」までしか言えず、中途用の ATS を拾うこともあるので「要確認」止まりだった。
//   ASUMO の利用ATS推定（lib/ats）は、ATS の URL・応募画面そのものに新卒の証拠（卒年など）があるときだけ ATS 名を確定し、
//   ATS が無い会社は応募の受け方（メール・電話・Google フォーム・媒体だけ）から「無し」「母集団形成の媒体で管理」まで言える。
//   旧来の「サイトのどこかに hrmos.co があればその会社の ATS」は目視35社で当たり45.7%だったため、ASUMO はこの厳しい関所に作り替えている。
//
// 何を移したか：
//   判定（mcats_*.js）は kinbot-for-mochica の src/core/ats（ASUMO lib/ats から判定規則を1文字も変えずに移したもの）を型だけ外して写した。
//   通信は MOCHICALL のインテントと同じ politeGet（robots.txt・社内の住所を読まない・同じサイトは間を空ける・Crawl-delay を守る）。
//   ASUMO の取得係・DB・対象選び（probe.ts・repo.ts）は移さず、ここで MOCHICALL の表に合わせて書いた。
//
// 流れ（会社名の鍵 ckey ごとに1回。同じ会社がいくつのリストにあっても重ねて読まない）：
//   ① SF の利用中ATS が空の会社を、かけるリストに早く出る順に選ぶ（mccutweb.js と同じ並び）
//   ② 公式サイトを決める：リードの Web → 企業調査で見つけたサイト → 足りない情報の Web 調べで読めたサイト（ここでは検索しない）
//   ③ 公式サイト → 採用ページ → 応募画面まで、1社4ページまで読む（scanCompanyAts）
//   ④ SF の選択肢の値にする（toSfAtsValue）。分からないものは空のまま（それらしい値を出さない）
//   ⑤ mc_ats に保存。切り口（mccall.js の SEG_DIMS.competitor・mccuts.js）と架電画面の「ひと目で」が、SF の値が無いときだけ読む
//
// 大事にしていること：
//   ・AI・有料の API は使わない。SF には書かない（SF の呼び出し予算を使わない。人が入れた値も上書きしない）
//   ・1日の上限は DB の「今日調べた数」から数える（再起動で 0 に戻って上限を超えないように）
//   ・環境変数 MCCALL_ATS=0 で全部止まる。管理者は切り口タブのパネルで止める・始めるを切り替えられる
import { dbPool } from "./db.js";
import { politeGet } from "./mcintent_fetch.js";
import { scanCompanyAts, DEFAULT_MAX_FETCH } from "./mcats_company.js";
import { toSfAtsValue, SF_ATS_NONE, SF_ATS_MEDIA } from "./mcats_sfpick.js";
import { isMediaHost } from "./mcats_detect.js";
import { hostOfUrl } from "./mcats_vendor.js";
import { ckeyOf, SEG_V } from "./mcseg.js";
import { refreshSeg } from "./mccall.js";
import { inNight, nightSince, regNightJob } from "./mcnight.js";   // 夜の窓（21:00〜翌7:00）だけ回す。1日の上限も夜ごとに数える（2026-12-02 福井さん）

const P = () => dbPool();
const BIZ = "MOCHICA";
export const ATS_V = 1;   // 判定や保存の中身を変えたら上げる（古い結果は調べ直す）
const DAILY = Math.max(0, parseInt(process.env.MCCALL_ATS_DAILY || "800", 10) || 0);   // 1日に調べる会社の上限
const CONC = Math.max(1, Math.min(4, parseInt(process.env.MCCALL_ATS_CONC || "2", 10) || 2));
const MAX_MS = 120000;   // 1社にかける時間の上限（同じサイトは間を空けて読むので、4ページで1分ほどかかることがある）
const killed = () => process.env.MCCALL_ATS === "0";
// 切り口・架電画面で「ATS を使っていない」側に数える値（それ以外の選択肢は ATS 名）
export const ATS_NO_VALUES = [SF_ATS_NONE, SF_ATS_MEDIA];

// ───── 1社の判定（通信は fetchFn で差し替えられる。試験から直接呼ぶ） ─────
// 求人媒体・法人情報のページは公式サイトの代わりにしない（媒体の応募画面をその会社の動線と取り違えるため）
const NOT_SITE = /gbiz\.go\.jp|houjin-bangou|mynavi|rikunabi|doda|indeed|en-gage|wantedly|airwork|arwrk|hellowork|townwork|baitoru|kyujinbox|offerbox|onecareer|bizreach|green-japan|type\.jp|en-japan|google\.|bing\.|yahoo\./i;
export function siteOf(cands) {
  for (const raw of cands || []) {
    let s = String(raw || "").trim(); if (!s) continue;
    if (!/^https?:\/\//i.test(s)) { if (!/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s)) continue; s = `https://${s}`; }
    let u; try { u = new URL(s); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || NOT_SITE.test(u.host) || isMediaHost(hostOfUrl(u.href))) continue;
    return `${u.protocol}//${u.host}/`;   // 入口から読む（採用ページは scanCompanyAts が探す）
  }
  return "";
}

// politeGet（{ html, finalUrl } か { error }）を、判定が受け取る形（{ html, finalUrl } か { err }）に直す
export function fetcherOf(get, signal) {
  return async (url) => {
    const r = await get(url, { signal });
    if (r && typeof r.html === "string" && !r.error) return { html: r.html, finalUrl: r.finalUrl || url };
    return { err: (r && r.error) || "fetch-failed" };
  };
}

// t：{ ckey, company, site }。返す：保存する1行ぶん
export async function judgeCompany(t, { get = politeGet, signal = null, now = new Date(), maxFetch = DEFAULT_MAX_FETCH } = {}) {
  const o = await scanCompanyAts({ name: t.company, url: t.site, recruitUrl: "", now, maxFetch }, fetcherOf(get, signal));
  const d = toSfAtsValue(o.observation);
  const ats = (o.observation && o.observation.ats) || {};
  const ent = (o.observation && o.observation.entry) || {};
  const read = (o.pages || []).length;   // 読めたページの数（読めなかったページは数えない）
  const failed = !read;
  return {
    value: d.value || null,
    vendor: (ats.confirmed && ats.confirmed.name) || "",
    reason: String(d.reason || o.skipped || "").slice(0, 300),
    evidence: d.evidenceUrl ? String(d.evidenceUrl).slice(0, 300) : "",
    grade: String(ats.grade || ""),
    entry: [ent.verdict, ent.entry_type].filter(Boolean).join("・").slice(0, 40),
    pages: read,
    failed,
  };
}

// ───── 表・選び方・回し方 ─────
let _ready = null;
export function ensureAts() {
  if (_ready) return _ready;
  _ready = (async () => {
    // 会社ごと（会社名の鍵）。value＝SF の選択肢の値（分からなければ NULL）。next_at＝次に調べ直してよい時刻
    await P().query(`CREATE TABLE IF NOT EXISTS mc_ats (ckey TEXT PRIMARY KEY, company TEXT, site TEXT, value TEXT, vendor TEXT, reason TEXT, evidence TEXT,
      grade TEXT, entry TEXT, pages INT, v INT, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_ats_at ON mc_ats(at)`);
    // 自動で回すかどうか（管理者が画面で決める。1行だけ）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_ats_ctl (id INT PRIMARY KEY, on_ BOOLEAN NOT NULL DEFAULT false, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    //   初めて表を作ったときは「調べる」にしておく（福井さん：全リードで推定する）。一度でも管理者が切り替えたら、その選び方を守る。
    //   MCCALL_ATS_AUTOSTART=0 なら最初は止めておく
    if (process.env.MCCALL_ATS_AUTOSTART !== "0") await P().query(`INSERT INTO mc_ats_ctl (id, on_, by_user) VALUES (1, true, '初回の起動（福井さん：全リードで利用ATSを推定）') ON CONFLICT (id) DO NOTHING`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
// 範囲：MOCHICA の全件のリード（mccutweb.js と同じ。キャリミキと重複は除く）
const SCOPE = `l.biz = '${BIZ}' AND COALESCE(l.product,'mochica') <> 'careermixer' AND c.dup_of IS NULL`;
async function qs(sql, params) {
  // 本番の Postgres は共有メモリが小さく、並列の集計で落ちたことがある（mccuts.js と同じ）。並列のワーカーを使わずに流す
  const cl = await P().connect();
  try { await cl.query("BEGIN"); await cl.query("SET LOCAL max_parallel_workers_per_gather = 0"); const r = await cl.query(sql, params); await cl.query("COMMIT"); return r; }
  catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
}
const srcUrls = (x) => (Array.isArray(x) ? x : []).filter((u) => typeof u === "string");
// SF の利用中ATS が空で、まだ調べていない（か、調べ直す時刻が来た）会社を、だれかの「かける」に早く出る順に n 社。公式サイトが分からない会社は選ばない
export async function pickCompanies(n, { ckey = "" } = {}) {
  await ensureAts();
  //   会社名の鍵（seg.ckey）はリストを開いたときにしか計算されない。計算していないリストがあれば先に8秒まで埋める（残りは次の回）
  const stale = (await P().query(`SELECT DISTINCT c.list_id FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
    WHERE ${SCOPE} AND (c.seg IS NULL OR COALESCE((c.seg->>'v')::int,0) < $1) LIMIT 200`, [SEG_V]).catch(() => ({ rows: [] }))).rows.map((x) => x.list_id);
  if (stale.length) await refreshSeg(stale, { budgetMs: 8000 }).catch((e) => console.error("[mcats] 会社名の鍵を計算できませんでした", e.message));
  const p = []; let only = "";
  if (ckey) { p.push(ckey); only = `AND c.seg->>'ckey' = $${p.length}`; }
  const rows = (await qs(`WITH g AS (
      SELECT c.seg->>'ckey' AS k, min(c.company) AS company, max(NULLIF(c.info->>'web','')) AS web,
        (array_agg(c.research->'sources' ORDER BY c.research_at DESC NULLS LAST) FILTER (WHERE c.research IS NOT NULL))[1] AS rsrc,
        bool_or(NOT l.closed AND NOT c.done) AS open, bool_or(l.today_src AND NOT c.done) AS today,
        bool_or(c.next_at IS NOT NULL AND c.next_at <= now() + interval '1 day') AS soon, max(COALESCE(c.hot,0)) AS hot, min(c.id) AS first_id
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      WHERE ${SCOPE} AND COALESCE(c.company,'') <> '' AND length(COALESCE(c.seg->>'ckey','')) >= 2 ${only}
      GROUP BY 1 HAVING ${ckey ? "true" : "bool_and(COALESCE(c.seg->>'ats','') = '')"})
    SELECT g.*, w.data->'sources' AS wsrc
    FROM g LEFT JOIN mc_ats a ON a.ckey = g.k LEFT JOIN mc_cut_web w ON w.ckey = g.k
    WHERE ${ckey ? "true" : `(a.ckey IS NULL OR a.next_at IS NULL OR a.next_at <= now() OR COALESCE(a.v,0) < ${ATS_V})`}
      AND (g.web IS NOT NULL OR jsonb_typeof(g.rsrc) = 'array' OR jsonb_typeof(w.data->'sources') = 'array')
    ORDER BY g.open DESC, g.today DESC, g.soon DESC, g.hot DESC, g.first_id LIMIT ${Math.max(1, (n | 0) * 3)}`, p).catch((e) => {
      // 足りない情報の Web 調べの表がまだ無い環境（mccall.js の初期化より先に呼ばれた）でも止まらないように
      if (/mc_cut_web/.test(e.message)) return { rows: [] }; throw e; })).rows;
  const out = [];
  for (const r of rows) {
    const site = siteOf([r.web, ...srcUrls(r.rsrc), ...srcUrls(r.wsrc)]);
    if (site) out.push({ ckey: r.k, company: r.company, site });
    if (out.length >= Math.max(1, n | 0)) break;
  }
  //   サイトが見つからなかった会社（媒体・gBizINFO しか無い）は、14日は選ばない（毎回同じ会社を並べて先へ進めなくならないように）
  const noSite = rows.filter((r) => !out.some((x) => x.ckey === r.k) && !siteOf([r.web, ...srcUrls(r.rsrc), ...srcUrls(r.wsrc)])).slice(0, 50);
  for (const r of noSite) await saveCompany({ ckey: r.k, company: r.company, site: "" }, { value: null, vendor: "", reason: "公式サイトが分からない（媒体・法人情報のページしか無い）", evidence: "", grade: "", entry: "", pages: 0, failed: false }).catch(() => {});
  return out;
}
// 次に調べ直す時刻：値が出た → 90日／分からなかった → 30日／読めなかった → 3日（ATS の乗り換えは年単位なので、出た値は長く使う）
function nextAfter(r) { const d = r.value ? 90 : r.failed ? 3 : 30; return new Date(Date.now() + d * 86400e3); }
export async function saveCompany(t, r) {
  // 前に出た値は、今回読めなかった・分からなかっただけでは消さない（読めない日があっても切り口の値が消えないように）。
  //   今回「分かった」（値が出た）ときだけ置き換える
  await P().query(`INSERT INTO mc_ats (ckey, company, site, value, vendor, reason, evidence, grade, entry, pages, v, at, next_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),$12)
    ON CONFLICT (ckey) DO UPDATE SET company=$2, site=COALESCE(NULLIF($3,''), mc_ats.site),
      value = CASE WHEN $4::text IS NOT NULL OR COALESCE(mc_ats.v,0) <> $11 THEN $4 ELSE mc_ats.value END,
      vendor = CASE WHEN $4::text IS NOT NULL OR COALESCE(mc_ats.v,0) <> $11 THEN $5 ELSE mc_ats.vendor END,
      evidence = CASE WHEN $4::text IS NOT NULL OR COALESCE(mc_ats.v,0) <> $11 THEN $7 ELSE mc_ats.evidence END,
      reason=$6, grade=$8, entry=$9, pages=$10, v=$11, at=now(), next_at=$12`,
  [t.ckey, t.company, t.site || "", r.value, r.vendor || "", r.reason || "", r.evidence || "", r.grade || "", r.entry || "", r.pages | 0, ATS_V, nextAfter(r)]);
}

// 1日の上限は「夜ごと」に数える（窓が始まった 21:00 から）。日付で数えると、0時をまたいだ1晩で2日分（1,600社）を読んでしまうため（2026-12-02）
async function todayCount() {
  // サイトが分からず読まなかった会社は数えない（1日の上限は「読んだ会社」の数）
  return (await P().query(`SELECT count(*)::int AS n FROM mc_ats WHERE at >= $1 AND COALESCE(site,'') <> ''`, [nightSince()])).rows[0].n;
}
let _on = { v: false, at: 0 };
async function isOn() {
  if (killed()) return false;
  if (Date.now() - _on.at < 30e3) return _on.v;
  const r = (await P().query(`SELECT on_ FROM mc_ats_ctl WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
  _on = { v: !!(r && r.on_), at: Date.now() }; return _on.v;
}
let _running = 0, _busy = new Set(), _queue = [], _last = null;
async function one(t, deps = {}) {
  const ac = new AbortController();
  const run = judgeCompany(t, { signal: ac.signal, ...deps });
  let tm; const cap = new Promise((_, no) => { tm = setTimeout(() => { ac.abort(); no(new Error(`${MAX_MS / 1000}秒を超えたので打ち切りました`)); }, MAX_MS); });
  let out;
  try { out = await Promise.race([run, cap]); }
  catch (e) {
    // 打ち切ったら読み取りも止め、止まるまで待ってから次へ（走り続ける読み取りと次の会社が重ならないように）。3日後に調べ直す
    await run.catch(() => null);
    out = { value: null, vendor: "", reason: String(e.message || e).slice(0, 200), evidence: "", grade: "", entry: "", pages: 0, failed: true };
  } finally { clearTimeout(tm); }
  await saveCompany(t, out);
  _last = { company: t.company, at: new Date().toISOString(), value: out.value };
  return out;
}
let _pumping = false, _pauseUntil = 0;
export async function atsPump(deps = {}) {
  // 夜の窓の外では新しい会社を始めない（読みかけの1社は読み切る＝きりのよい所で止まる）。続きは DB の「次に調べ直す時刻」から、次の夜に選び直す
  if (!inNight()) { _queue = []; return; }
  if (_pumping || Date.now() < _pauseUntil || !P() || !(await isOn())) return;
  _pumping = true;   // 終わった会社から続けて呼ばれても、同時に CONC 社を超えないように1本ずつ
  try {
    const n = await todayCount().catch(() => null); if (n == null || n >= DAILY) return;
    let room = Math.min(CONC - _running, DAILY - n);
    while (room-- > 0) {
      if (!_queue.length) _queue = (await pickCompanies(30).catch((e) => { console.error("[mcats] 調べる会社を選べませんでした", e.message); return []; })).filter((x) => !_busy.has(x.ckey));
      const t = _queue.shift(); if (!t) return;
      if (_busy.has(t.ckey)) continue;
      _busy.add(t.ckey); _running++;
      //   保存に失敗した（DB の不調など）ときは10分休む（次に調べ直す時刻が入らず、同じ会社を読み直し続けないように）
      one(t, deps).catch((e) => { _pauseUntil = Date.now() + 10 * 60e3; console.error("[mcats] 1社の推定を保存できなかったので10分休みます", t.company, e.message); })
        .finally(() => { _busy.delete(t.ckey); _running--; setTimeout(() => atsPump(deps).catch(() => {}), 500); });
    }
  } finally { _pumping = false; }
}
regNightJob("ats", "利用 ATS の推定", () => ({ running: _running > 0, note: `1晩の上限 ${DAILY}社・いま ${_running}社${_last ? `・最後に読んだ ${_last.company}` : ""}${killed() ? "・環境変数 MCCALL_ATS=0 で止めています" : ""}` }));
let _started = false;
export function startAts() {
  if (_started || killed()) return; _started = true;
  setInterval(() => atsPump().catch(() => {}), 60e3);
  setTimeout(() => ensureAts().then(() => atsPump()).catch((e) => console.error("[mcats] 始められませんでした", e.message)), 45e3);
}

// ───── 架電画面の「ひと目で」：その会社の推定（SF の値が無いときに画面が出す） ─────
export async function atsOfCompany(company) {
  const k = ckeyOf(company); if (k.length < 2) return null;
  const r = (await P().query(`SELECT value, vendor, reason, evidence, at FROM mc_ats WHERE ckey=$1`, [k]).catch(() => ({ rows: [] }))).rows[0];
  if (!r) return null;
  return { value: r.value || "", vendor: r.vendor || "", reason: r.reason || "", evidence: r.evidence || "", at: r.at, none: ATS_NO_VALUES.includes(r.value) };
}

// ───── 管理者の画面（切り口タブのパネル） ─────
import { ttlBox } from "./mcttl.js";   // 期限つきの控えの部品（server/mcttl.js）。前の { at, v } の手書きと同じ動き
const _sumMemo = ttlBox(3 * 60e3);
async function summary(fresh = false) {
  if (!fresh && _sumMemo.get()) return _sumMemo.get();
  const [byV, tot] = await Promise.all([
    P().query(`SELECT COALESCE(value,'（分からない）') AS value, count(*)::int AS n FROM mc_ats WHERE COALESCE(site,'') <> '' GROUP BY 1 ORDER BY 2 DESC`).then((x) => x.rows),
    qs(`SELECT count(DISTINCT c.seg->>'ckey')::int AS companies,
        count(DISTINCT c.seg->>'ckey') FILTER (WHERE COALESCE(c.seg->>'ats','') <> '')::int AS sf_known
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE ${SCOPE} AND length(COALESCE(c.seg->>'ckey','')) >= 2`).then((x) => x.rows[0]),
  ]);
  const done = (await P().query(`SELECT count(*) FILTER (WHERE COALESCE(site,'') <> '')::int AS read, count(*) FILTER (WHERE COALESCE(site,'') = '')::int AS nosite, count(*) FILTER (WHERE value IS NOT NULL)::int AS valued FROM mc_ats`)).rows[0];
  const v = { companies: tot.companies, sfKnown: tot.sf_known, read: done.read, noSite: done.nosite, valued: done.valued, byValue: byV };
  return _sumMemo.set(v);
}
import { nk as nk } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
export function registerMcAts(app, { adminOnly }) {
  app.get("/api/mccall/ats", adminOnly(async (req, res) => {
    await ensureAts();
    const [sum, today, recent, ctl] = await Promise.all([summary(req.query.fresh === "1"), todayCount(),
      P().query(`SELECT company, site, value, vendor, reason, evidence, pages, at FROM mc_ats WHERE COALESCE(site,'') <> '' ORDER BY at DESC LIMIT 15`).then((x) => x.rows),
      P().query(`SELECT on_, by_user, at FROM mc_ats_ctl WHERE id=1`).then((x) => x.rows[0] || null)]);
    res.json({ ok: true, on: !!(ctl && ctl.on_) && !killed(), killed: killed(), by: ctl ? ctl.by_user : "", switchedAt: ctl ? ctl.at : null,
      today, caps: { daily: DAILY, conc: CONC }, running: _running, last: _last, ...sum, recent });
  }));
  // 自動で回す・止める（管理者だけ）。止めても、推定した値は残る（切り口はそのまま読む）
  app.post("/api/mccall/ats/switch", adminOnly(async (req, res) => {
    await ensureAts();
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_ATS=0 で止められています。Railway の環境変数を外してから押してください" });
    const on = !!(req.body || {}).on;
    await P().query(`INSERT INTO mc_ats_ctl (id, on_, by_user, at) VALUES (1,$1,$2,now()) ON CONFLICT (id) DO UPDATE SET on_=$1, by_user=$2, at=now()`, [on, String(req.user || "").toLowerCase()]);
    _on = { v: on, at: Date.now() };
    console.log(`[mcats] 利用ATSの推定を${on ? "始めました" : "止めました"}`);
    if (on) { startAts(); atsPump().catch(() => {}); }
    res.json({ ok: true, on });
  }));
  // 1社だけ今すぐ試す（管理者だけ。自動で回していなくても使える。SF に値がある会社でも試せる）
  app.post("/api/mccall/ats/try", adminOnly(async (req, res) => {
    await ensureAts();
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_ATS=0 で止められています。Railway の環境変数を外してから押してください" });
    const name = nk((req.body || {}).company).slice(0, 80); const k = ckeyOf(name);
    if (k.length < 2) return res.status(400).json({ error: "会社名を入れてください" });
    if ((await todayCount()) >= DAILY) return res.status(429).json({ error: `この夜の分（21時から数えて ${DAILY}社＝1日の上限）をもう調べました。次の夜にもう一度押してください` });
    if (_busy.has(k)) return res.status(409).json({ error: "その会社はいま調べています。少し待ってから画面を読み直してください" });
    _busy.add(k);
    try {
      const [t] = await pickCompanies(1, { ckey: k });
      if (!t) return res.status(404).json({ error: "MOCHICA のリードにその会社名が無いか、公式サイトが分かりません（リードの Web・企業調査・足りない情報の Web 調べのどれかでサイトが分かると試せます）" });
      const out = await one(t); _sumMemo.invalidate(); res.json({ ok: true, company: t.company, site: t.site, ...out });
    } finally { _busy.delete(k); }
  }));
}
