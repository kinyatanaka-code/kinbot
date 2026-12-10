// MOCHICALL：リードの精度と鮮度を、だれも見ていなくても保ち続ける仕組み（2026-12-01 福井さん「ASUMO の 1・3・4 を移植して」）。
//   ASUMO で自動で回していた3本を、MOCHICALL のリード（mc_call_leads）に合わせて持ってきた：
//     ・項目ごとの鮮度（ASUMO lib/freshness）……電話・担当者名・採用ニーズ・公式サイト・事前調査を「いつ確かめたか」で採点する
//     ・リストの自動精査（ASUMO lib/jobs/audit.ts）……全リードを古い順に巡回し、欠けている項目・おかしな電話番号に印と点数を付ける。
//       かけられる番号が1つも無い・会社名が無いリードは「要確認」にして、かける順から外す（消さない）
//     ・リストの精度担保（ASUMO lib/jobs/accuracy.ts）……要確認のリードを短い間隔で見直し、データが直っていれば自動で戻す。
//       元のデータの業界と Web 調べの業界の食い違いに印を付ける（どちらも人が入れた値なので書き換えない）。リスト全体の健全さを数字で残す
//
// ASUMO と変えたところ（MOCHICALL の作りに合わせた）：
//   ・重複は見直さない。MOCHICALL はリードを入れるときに「会社名＋電話／メール／Web／法人番号」で止めており（mccall.js の mc_lead_keys）、
//     「別の会社として残す」の判断（dup_ok）もある。精査で別の基準を当てると、その判断を黙って上書きしてしまう
//   ・アプローチ禁止の当て直しはしない。かける直前に毎回 SF の禁止を見ている（approachBanHitLead）ので、ここで二重にしない
//   ・結果はリードの表ではなく別の表（mc_lead_quality）に置く。リードの値（会社名・電話・担当者）には一切書かない
//   ・人が「このままかける」を押したリード（ok_）は、要確認でもかける順から外さない
//
// 外にはつながらない（DB の中を数えるだけ）・AI も使わない。止めるのは管理者パネルか MCCALL_QUALITY=0。
//   初回の起動で自動で始める（MCCALL_QUALITY_AUTOSTART=0 なら止めておく）。

import { jstDay } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { inNight, regNightJob } from "./mcnight.js";
import { dbPool } from "./db.js";
import { webKey } from "./mccall.js";
import { realName } from "./mchearing.js";
import { scoreLead, freshnessOfLead, QFLAG_LABEL, FFLAG_LABEL, FRESHNESS_FIELDS, FRESHNESS_KEYS, STATE_LABEL } from "./mcqpolicy.js";

const P = () => dbPool();
const BIZ = "MOCHICA";
// 1回に見るリードの数と間隔。DB を数えるだけなので、7万件でも数時間で一巡する（ASUMO は1,200社に200件/時間だった）
const BATCH = Math.max(50, Math.min(10000, Number(process.env.MCCALL_QUALITY_BATCH) || 2000));
const EVERY_MS = 5 * 60e3;
const HELD_EVERY_MS = 30 * 60e3, HEALTH_EVERY_MS = 60 * 60e3;
const killed = () => process.env.MCCALL_QUALITY === "0";
// 見る範囲：MOCHICA のリード（キャリミキのリストは別の商材なので外す）。重複で止めたリードは、元のリードを見れば足りるので外す
const SCOPE = `l.biz = '${BIZ}' AND COALESCE(l.product,'mochica') <> 'careermixer' AND c.dup_of IS NULL`;

let _ready = null;
export function ensureQuality() {
  if (_ready) return _ready;
  _ready = (async () => {
    // 1リード1行。flags＝欠けている・おかしい項目、hold＝要確認（かける順から外す）、ok_＝人が「このままかける」を押した、
    //   fresh＝項目ごとの鮮度（{ 項目: { s: 状態, n: 点, a: 確かめた日, b: 何で確かめたか } }）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_lead_quality (lead_id INT PRIMARY KEY, score SMALLINT, flags JSONB, hold BOOLEAN NOT NULL DEFAULT false, hold_why TEXT,
      hold_at TIMESTAMPTZ, ok_ BOOLEAN NOT NULL DEFAULT false, ok_by TEXT, ok_at TIMESTAMPTZ,
      fresh_score SMALLINT, fresh_known SMALLINT, fresh_total SMALLINT, fresh_flags JSONB, fresh JSONB, audited_at TIMESTAMPTZ)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_lead_quality_at ON mc_lead_quality(audited_at)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_lead_quality_hold ON mc_lead_quality(lead_id) WHERE hold AND NOT ok_`);
    // 自動で回すかどうか（1行だけ）と、いちばん新しいリスト全体の健全さ
    await P().query(`CREATE TABLE IF NOT EXISTS mc_lead_quality_ctl (id INT PRIMARY KEY, on_ BOOLEAN NOT NULL DEFAULT false, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), health JSONB, health_at TIMESTAMPTZ)`);
    // 日ごとの健全さ（その日の最後の数字）。ASUMO は最新しか持っていなかったが、良くなっているかを見るには日ごとの並びが要る
    await P().query(`CREATE TABLE IF NOT EXISTS mc_lead_quality_daily (day TEXT PRIMARY KEY, health JSONB, at TIMESTAMPTZ DEFAULT now())`);
    //   一度でも管理者が止めた・始めたら、その選び方を守る（ON CONFLICT で上書きしない）
    if (process.env.MCCALL_QUALITY_AUTOSTART !== "0") await P().query(`INSERT INTO mc_lead_quality_ctl (id, on_, by_user) VALUES (1, true, '初回の起動') ON CONFLICT (id) DO NOTHING`);
    else await P().query(`INSERT INTO mc_lead_quality_ctl (id, on_, by_user) VALUES (1, false, '初回の起動（止めておく設定）') ON CONFLICT (id) DO NOTHING`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// 「かける」の SQL から同期で読むので、オンかどうかは覚えておく（1分ごとに読み直す）
let _on = { v: false, at: 0 };
async function readOn() {
  const r = (await P().query(`SELECT on_ FROM mc_lead_quality_ctl WHERE id=1`).catch(() => ({ rows: [] }))).rows[0];
  _on = { v: !!(r && r.on_) && !killed(), at: Date.now() }; return _on.v;
}
// 要確認のリードを「かける」から外す条件（mccall.js の queueBaseSql が使う）。止めているあいだは何も外さない
export function qualityHoldSql(t = "mc_call_leads") {
  if (!_on.v || killed()) return "";
  return ` AND NOT EXISTS (SELECT 1 FROM mc_lead_quality qh WHERE qh.lead_id = ${t}.id AND qh.hold AND NOT qh.ok_)`;
}

// ───── 1件の材料を集める ─────
const strs = (o, re) => Object.entries(o || {}).filter(([k, v]) => (typeof v === "string" || typeof v === "number") && re.test(k) && !/operator|owner|user|staff|creat|updat|setter|rep_|sender|担当|所有|作成|更新/i.test(k)).map(([, v]) => String(v));
const TEL_FIELD = /tel|phone|電話/i, WEB_FIELD = /url|web|hp$|homepage|site|ホームページ|サイト/i;
// 1社にある電話番号を全部（形がおかしいものも入れる。おかしいかどうかはここで見るため）。mccall.js の phonesOf と同じ置き場所を読む
function phonesOf(c) {
  const out = []; const add = (v) => { const s = String(v ?? "").trim(); if (s) out.push(s); };
  add(c.phone);
  for (const [k, v] of Object.entries(c.data || {})) if (TEL_FIELD.test(k) && !/fax/i.test(k) && (typeof v === "string" || typeof v === "number")) add(v);
  if (c.gate && c.gate.direct) add(c.gate.direct);
  const I = c.info || {};
  for (const p of I.phones || []) add(p && p.number);
  for (const x of I.contacts || []) add(x && x.phone);
  return out;
}
const HEAR_NEED = ["need", "target", "when", "priority", "budget3m", "hired", "source", "soon", "source28", "start28"];   // source28・start28 は 2026-12-01 の型で足した28卒の項目
const heardNeed = (h) => !!h && HEAR_NEED.some((k) => h[k] !== "" && h[k] != null);

// リードの行（＋その会社の架電の記録・Web 調べ・インテントの巡回）から、点数・印・鮮度を出す
export function judgeLead(c, { logs = [], web = null, snap = null, now = new Date() } = {}) {
  const seg = c.seg || {}, wd = (web && web.data) || {}, I = c.info || {}, data = c.data || {};
  const calls = logs.map((g) => ({ at: g.created_at, reach: g.reach, outcome: g.outcome, memo: g.memo, phone: g.phone }));
  //   Bales で最後にかけた結果（MOCHICALL へ移したときに持ってきたもの）も、電話・担当者の確かめになる
  const bs = c.bales_seen || {};
  if (bs.at && bs.result) calls.push({ at: bs.at, result: bs.result });
  else if (data.lastCalledAt && data.callResult) calls.push({ at: data.lastCalledAt, result: String(data.callResult) });
  const hearAt = logs.filter((g) => heardNeed(g.hearing)).map((g) => g.created_at).sort((a, b) => new Date(b) - new Date(a))[0] || null;
  const siteAt = snap && snap.checked_at && !(snap.fail_count > 0) ? snap.checked_at : null;
  const fr = freshnessOfLead({ calls, mainPhone: c.phone, hearingAt: hearAt, siteAt, researchAt: c.research_at }, now);
  const ph = fr.results.find((r) => r.key === "companyPhone") || {};
  const mainDead = ph.state === "expired" && /使われて/.test(ph.by || "");
  const web1 = [I.web, ...strs(data, WEB_FIELD)].map(webKey).find(Boolean) || (snap && snap.site) || ((wd.sources || [])[0]) || "";
  const person = [c.person, (c.hearing || {}).name, ...(I.contacts || []).map((x) => x && x.name)].map((v) => realName(v)).find(Boolean) || "";
  const q = scoreLead({ company: c.company, phones: phonesOf(c), mainPhone: c.phone, pref: seg.pref || wd.pref || "", gyoshu: seg.gyoshu || wd.gyoshu || wd.gyokai || "",
    web: web1, person, mainDead });
  //   業界の食い違い：元のデータ（SF・Bales）の業界と、公式サイトから読んだ業界が両方あって違う。どちらも書き換えず、印だけ付ける
  if (seg.gyokai && wd.gyokai && seg.gyokai !== wd.gyokai) q.flags.push("gyokai_mismatch");
  const fresh = Object.fromEntries(fr.results.map((r) => [r.key, { s: r.state, n: r.score, a: r.at, b: r.by }]));
  return { ...q, fresh, freshScore: fr.score, freshKnown: fr.known, freshTotal: fr.total, freshFlags: fr.flags };
}

// 選んだリードをまとめて採点して保存する（精査も見直しも同じ道を通す）
async function judgeAndSave(rows) {
  if (!rows.length) return { n: 0, held: 0, revived: 0 };
  const ids = rows.map((r) => r.id);
  const logs = (await P().query(`SELECT lead_id, created_at, reach, outcome, memo, phone, hearing FROM mc_call_logs WHERE lead_id = ANY($1::int[]) AND NOT undone`, [ids])).rows;
  const byLead = new Map(); for (const g of logs) { if (!byLead.has(g.lead_id)) byLead.set(g.lead_id, []); byLead.get(g.lead_id).push(g); }
  const ckeys = [...new Set(rows.map((r) => (r.seg || {}).ckey).filter(Boolean))];
  const webs = new Map((await P().query(`SELECT ckey, data FROM mc_cut_web WHERE ckey = ANY($1::text[])`, [ckeys]).catch(() => ({ rows: [] }))).rows.map((r) => [r.ckey, r]));
  const snaps = new Map((await P().query(`SELECT ckey, site, checked_at, fail_count FROM mc_intent_snap WHERE ckey = ANY($1::text[])`, [ckeys]).catch(() => ({ rows: [] }))).rows.map((r) => [r.ckey, r]));
  const out = { ids: [], score: [], flags: [], hold: [], why: [], fs: [], fk: [], ft: [], ff: [], fr: [] };
  let held = 0, revived = 0;
  for (const c of rows) {
    const ck = (c.seg || {}).ckey;
    const j = judgeLead(c, { logs: byLead.get(c.id) || [], web: webs.get(ck) || null, snap: snaps.get(ck) || null });
    if (j.hold) held++; if (c.q_hold && !j.hold) revived++;
    out.ids.push(c.id); out.score.push(j.score); out.flags.push(JSON.stringify(j.flags)); out.hold.push(j.hold); out.why.push(j.holdWhy || null);
    out.fs.push(j.freshScore); out.fk.push(j.freshKnown); out.ft.push(j.freshTotal); out.ff.push(JSON.stringify(j.freshFlags)); out.fr.push(JSON.stringify(j.fresh));
  }
  //   hold_at は要確認に入ったときだけ付け直す（いつから外れているかを見るため）。ok_（人の判断）はここでは触らない
  await P().query(`INSERT INTO mc_lead_quality (lead_id, score, flags, hold, hold_why, hold_at, fresh_score, fresh_known, fresh_total, fresh_flags, fresh, audited_at)
    SELECT u.id, u.score, u.flags::jsonb, u.hold, u.why, CASE WHEN u.hold THEN now() END, u.fs, u.fk, u.ft, u.ff::jsonb, u.fr::jsonb, now()
    FROM unnest($1::int[], $2::int[], $3::text[], $4::boolean[], $5::text[], $6::int[], $7::int[], $8::int[], $9::text[], $10::text[]) AS u(id, score, flags, hold, why, fs, fk, ft, ff, fr)
    ON CONFLICT (lead_id) DO UPDATE SET score=EXCLUDED.score, flags=EXCLUDED.flags, hold=EXCLUDED.hold, hold_why=EXCLUDED.hold_why,
      hold_at = CASE WHEN EXCLUDED.hold AND NOT mc_lead_quality.hold THEN now() WHEN EXCLUDED.hold THEN mc_lead_quality.hold_at END,
      fresh_score=EXCLUDED.fresh_score, fresh_known=EXCLUDED.fresh_known, fresh_total=EXCLUDED.fresh_total, fresh_flags=EXCLUDED.fresh_flags, fresh=EXCLUDED.fresh, audited_at=now()`,
    [out.ids, out.score, out.flags, out.hold, out.why, out.fs, out.fk, out.ft, out.ff, out.fr]);
  return { n: rows.length, held, revived };
}
const LEAD_COLS = `c.id, c.company, c.phone, c.person, c.data, c.info, c.gate, c.seg, c.hearing, c.bales_seen, c.research_at, q.hold AS q_hold`;

// 精査：まだ見ていないリード → 見たのが古いリードの順に、BATCH 件ずつ（ASUMO の round-robin と同じ）
export async function auditBatch(limit = BATCH) {
  await ensureQuality();
  const rows = (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id LEFT JOIN mc_lead_quality q ON q.lead_id = c.id
    WHERE ${SCOPE} ORDER BY q.audited_at NULLS FIRST, c.id LIMIT $1`, [limit])).rows;
  return judgeAndSave(rows);
}
// 精度担保の1つめ：要確認のリードだけを見直す（電話番号が足された・会社名が直ったら、次の精査を待たずに戻す）。
//   消えたリード・重複になったリードの行はここで片付ける
export async function recheckHeld() {
  await ensureQuality();
  const gone = await P().query(`DELETE FROM mc_lead_quality q WHERE NOT EXISTS (SELECT 1 FROM mc_call_leads c WHERE c.id = q.lead_id AND c.dup_of IS NULL)`);
  let r = { n: 0, held: 0, revived: 0 };
  for (let i = 0; i < 20; i++) {
    const rows = (await P().query(`SELECT ${LEAD_COLS} FROM mc_lead_quality q JOIN mc_call_leads c ON c.id = q.lead_id JOIN mc_call_lists l ON l.id = c.list_id
      WHERE q.hold AND ${SCOPE} AND q.audited_at < now() - interval '1 minute' ORDER BY q.audited_at LIMIT 2000`)).rows;
    if (!rows.length) break;
    const x = await judgeAndSave(rows); r = { n: r.n + x.n, held: r.held + x.held, revived: r.revived + x.revived };
  }
  return { ...r, removed: gone.rowCount || 0 };
}

// 精度担保の3つめ：リスト全体の健全さ（ASUMO の list_health に、項目ごとの鮮度の内訳を足した）
export async function computeHealth() {
  await ensureQuality();
  const B = `FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id LEFT JOIN mc_lead_quality q ON q.lead_id = c.id WHERE ${SCOPE}`;
  const r = (await P().query(`SELECT count(*)::int AS total, count(q.lead_id)::int AS audited,
      count(*) FILTER (WHERE q.hold AND NOT q.ok_)::int AS held, count(*) FILTER (WHERE q.hold AND q.ok_)::int AS released,
      count(*) FILTER (WHERE q.hold AND NOT q.ok_ AND NOT c.done AND NOT l.closed)::int AS held_open,
      round(avg(q.score))::int AS avg_score, round(avg(q.fresh_score))::int AS avg_fresh,
      count(*) FILTER (WHERE c.research_at IS NOT NULL)::int AS researched ${B}`)).rows[0];
  //   印ごとの件数（完全さの印と鮮度の印。混ぜずに別の列から数える）
  const J = `FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id JOIN mc_lead_quality q ON q.lead_id = c.id`;
  const arr = (col) => `CASE WHEN jsonb_typeof(${col})='array' THEN ${col} ELSE '[]'::jsonb END`;
  const flags = Object.fromEntries((await P().query(`SELECT f AS k, count(*)::int AS n ${J} CROSS JOIN LATERAL jsonb_array_elements_text(${arr("q.flags")}) f WHERE ${SCOPE} GROUP BY 1
    UNION ALL SELECT f, count(*)::int ${J} CROSS JOIN LATERAL jsonb_array_elements_text(${arr("q.fresh_flags")}) f WHERE ${SCOPE} GROUP BY 1`)).rows.map((x) => [x.k, x.n]));
  const fr = (await P().query(`SELECT k, q.fresh->k->>'s' AS s, count(*)::int AS n ${J} CROSS JOIN unnest($1::text[]) AS k WHERE ${SCOPE} AND q.fresh IS NOT NULL GROUP BY 1, 2`, [FRESHNESS_KEYS])).rows;
  const fresh = Object.fromEntries(FRESHNESS_KEYS.map((k) => [k, Object.fromEntries(Object.keys(STATE_LABEL).map((s) => [s, 0]))]));
  for (const x of fr) if (fresh[x.k] && x.s in fresh[x.k]) fresh[x.k][x.s] = x.n;
  const pct = (n) => (r.total ? Math.round((n / r.total) * 1000) / 10 : 0);
  const h = { total: r.total, audited: r.audited, auditedPct: pct(r.audited), held: r.held, heldPct: pct(r.held), heldOpen: r.held_open, released: r.released,
    avgScore: r.avg_score, avgFresh: r.avg_fresh, researchedPct: pct(r.researched), flags, fresh, at: new Date().toISOString() };
  await P().query(`UPDATE mc_lead_quality_ctl SET health=$1, health_at=now() WHERE id=1`, [h]);
  const day = jstDay();   // 日本時間の日付
  await P().query(`INSERT INTO mc_lead_quality_daily (day, health, at) VALUES ($1,$2,now()) ON CONFLICT (day) DO UPDATE SET health=$2, at=now()`, [day, h]);
  return h;
}

// ───── 回し方 ─────
import { busyFlag } from "./mclock.js";   // 二重に走らせない印の部品（server/mclock.js）。前の手書きの印と同じ動き
const _lock = busyFlag(); let _lastHeld = 0, _lastHealth = 0, _last = null;
export async function qualityPump({ force = false } = {}) {
  if (_lock.busy) return null;
  // 全リードを順に採点し直す処理なので、自動で回すのは夜の窓（21:00〜翌7:00）だけ（2026-12-02 福井さん）。管理者が「今すぐ1回」を押したとき（force）は1回分だけ回す
  if (!force && !inNight()) return null;
  if (!(await readOn()) && !force) return null;
  _lock.enter();
  try {
    const t0 = Date.now();
    const a = await auditBatch();
    let h = null;
    if (force || Date.now() - _lastHeld > HELD_EVERY_MS) { h = await recheckHeld(); _lastHeld = Date.now(); }
    if (force || Date.now() - _lastHealth > HEALTH_EVERY_MS) { await computeHealth(); _lastHealth = Date.now(); }
    _last = { at: new Date().toISOString(), ms: Date.now() - t0, audited: a.n, held: a.held, revived: a.revived + (h ? h.revived : 0), removed: h ? h.removed : 0 };
    return _last;
  } catch (e) { console.error("[mcquality] リードの精査ができませんでした（次の回にやり直します）", e.message); _last = { at: new Date().toISOString(), error: e.message }; return _last; }
  finally { _lock.leave(); }
}
regNightJob("quality", "リードの精度・鮮度の精査", () => ({ running: _lock.busy, note: _last ? `前回 ${_last.at}${_last.error ? `（失敗：${_last.error}）` : `・${_last.audited ?? 0}件を見た`}` : "まだ回っていません" }));
let _started = false;
export function startQuality() {
  if (_started) return; _started = true;
  setInterval(() => { readOn().catch(() => {}); }, 60e3);
  setInterval(() => qualityPump().catch(() => {}), EVERY_MS);
  //   起動直後は他の準備（表の作成・属性の計算）が先。1分待ってから1回目
  setTimeout(() => ensureQuality().then(() => qualityPump()).catch((e) => console.error("[mcquality] 始められませんでした", e.message)), 60e3);
}

// ───── 管理者の画面 ─────
export function registerMcQuality(app, { adminOnly }) {
  // 状態：自動で回っているか・健全さ・要確認のリード（新しい順）
  app.get("/api/mccall/quality", adminOnly(async (req, res) => {
    await ensureQuality();
    const ctl = (await P().query(`SELECT on_, by_user, at, health, health_at FROM mc_lead_quality_ctl WHERE id=1`)).rows[0] || {};
    let health = ctl.health || null;
    if (req.query.fresh === "1" || !health) health = await computeHealth();
    const held = (await P().query(`SELECT c.id, c.company, c.phone, l.name AS list, q.hold_why, q.hold_at, q.ok_, q.flags
      FROM mc_lead_quality q JOIN mc_call_leads c ON c.id = q.lead_id JOIN mc_call_lists l ON l.id = c.list_id
      WHERE q.hold AND ${SCOPE} AND NOT c.done AND NOT l.closed ORDER BY q.ok_, q.hold_at DESC NULLS LAST, c.id LIMIT 60`)).rows;
    const days = (await P().query(`SELECT day, health FROM mc_lead_quality_daily ORDER BY day DESC LIMIT 14`)).rows.reverse()
      .map((d) => ({ day: d.day, heldPct: d.health.heldPct, avgScore: d.health.avgScore, avgFresh: d.health.avgFresh, auditedPct: d.health.auditedPct }));
    res.json({ ok: true, on: !!ctl.on_ && !killed(), killed: killed(), by: ctl.by_user || "", switchedAt: ctl.at || null, healthAt: ctl.health_at || null,
      health, held, days, last: _last, running: _lock.busy, batch: BATCH, everyMin: EVERY_MS / 60e3,
      labels: { flags: { ...QFLAG_LABEL, ...FFLAG_LABEL }, fresh: Object.fromEntries(FRESHNESS_KEYS.map((k) => [k, { label: FRESHNESS_FIELDS[k].label, halfLifeDays: FRESHNESS_FIELDS[k].halfLifeDays, expireDays: FRESHNESS_FIELDS[k].expireDays, verifiedBy: FRESHNESS_FIELDS[k].verifiedBy }])), states: STATE_LABEL } });
  }));
  // 自動で回す・止める。止めると、要確認のリードも「かける」に戻る（印と点数は残る）
  app.post("/api/mccall/quality/switch", adminOnly(async (req, res) => {
    await ensureQuality();
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_QUALITY=0 で止められています。Railway の環境変数を外してから押してください" });
    const on = !!(req.body || {}).on;
    await P().query(`INSERT INTO mc_lead_quality_ctl (id, on_, by_user, at) VALUES (1,$1,$2,now()) ON CONFLICT (id) DO UPDATE SET on_=$1, by_user=$2, at=now()`, [on, String(req.user || "").toLowerCase()]);
    await readOn();
    console.log(`[mcquality] リードの精査を${on ? "始めました" : "止めました"} by ${req.user}`);
    if (on) qualityPump().catch(() => {});
    res.json({ ok: true, on });
  }));
  // 今すぐ1回まわす（精査1回分・要確認の見直し・健全さ）
  app.post("/api/mccall/quality/run", adminOnly(async (req, res) => {
    await ensureQuality();
    if (killed()) return res.status(400).json({ error: "環境変数 MCCALL_QUALITY=0 で止められています" });
    if (_lock.busy) return res.status(409).json({ error: "いま精査しています。少し待ってから読み直してください" });
    const r = await qualityPump({ force: true });
    if (r && r.error) return res.status(500).json({ error: `精査できませんでした：${r.error}` });
    res.json({ ok: true, last: r });
  }));
  // 要確認のリードを「このままかける」（人の判断。番号が別の所にある・会社名は後で直す など）。戻すこともできる
  app.post("/api/mccall/quality/release", adminOnly(async (req, res) => {
    await ensureQuality();
    const id = Number((req.body || {}).leadId); const ok = (req.body || {}).ok !== false;
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "リードの番号がありません" });
    const r = await P().query(`UPDATE mc_lead_quality SET ok_=$2, ok_by=$3, ok_at=now() WHERE lead_id=$1`, [id, ok, String(req.user || "").toLowerCase()]);
    if (!r.rowCount) return res.status(404).json({ error: "そのリードはまだ精査していません" });
    console.log(`[mcquality] 要確認のリード ${id} を${ok ? "このままかける" : "要確認に戻す"} by ${req.user}`);
    res.json({ ok: true, leadId: id, released: ok });
  }));
}
