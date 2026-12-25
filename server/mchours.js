// MOCHICALL：会社の営業時間（つながる時間）を1つにまとめ、掛け直しの時間帯に使う（2026-12-01 福井さん・第5段「営業時間の一括取得」）
//
// 営業時間の出どころは3つ。どれも同じ読み方（hoursOf）で1つの「営業時間」にまとめる：
//   ① 架電で人が聞いた・自動音声で分かった … mc_call_leads.gate.biz（結果「営業時間外」のときに入れる欄。いる時間は gate.hours＝施策①）
//   ② 公式サイトに書いてある（無料）         … mc_cut_web.data.bizHours（足りない情報の Web 調べが、読んだページのついでに拾う）
//   ③ Google の地図の情報（お金がかかる）    … mc_biz_hours（ここの「まとめて取る」。作ってあるが既定で止めている）
//   確かさの順は ①→③→②（人が聞いた値がいちばん確か。サイトの「受付時間」は問い合わせ窓口の時間のことがある）。
//
// 使い道：
//   ・架電画面の左に「営業時間／いる時間」を出す
//   ・自動の掛け直し（不在・コールのみ・営業時間外など）の時刻が営業時間の外なら、営業時間の中へ寄せる（fitToHours）。
//     人が選んだ時刻・相手が指定した時刻は動かさない
//
// ③ のお金（田中さんの許可が要る。2026-11-20 の決まり）：
//   Google Places API（New）の Text Search で営業時間を読む。営業時間の入ったフィールドは料金表の「Enterprise」で、
//   1回 0.035 ドル（1,000回 35 ドル。Google の料金表での見込み。月 1,000回までの無料枠があれば、その分は 0 円）。
//   1社あたり 1〜2回（電話番号 → 会社名＋都道府県。MCCALL_HOURS_MAXQ）＝ 約 5.5〜11 円。
//   1日の上限は 100社（MCCALL_HOURS_DAILY）＝ 最大でも 1日 約 1,100 円。AI（Gemini の検索）での補いは入れていない。
//   動かす鍵は3つ：環境変数 MCCALL_HOURS=1（田中さんの許可のあとで入れる）・MOCHICA_PLACES_API_KEY（MOCHICA の契約の鍵。DOC の鍵は使わない）・管理者が画面で件数を確かめて押す。
//   自動では回さない（押したときだけ）。kincall が前に取った営業時間（place_hours）があれば、Google を呼ばずにそれを使う（0 円）。
import { dbPool, getPlaceHoursByCompanies } from "./db.js";
import { jstAt, nextWeekday } from "./mccadence.js";
import { ckeyOf } from "./mcseg.js";

const P = () => dbPool();
const BIZ = "MOCHICA";
const JST = 9 * 3600e3;
import { nk as nk } from "./mcmodel_text.js";   // 空白をつめる文字の入口は mcmodel_text.js
const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

// ---- 文字の営業時間を読む（「平日 9:00〜18:00」「午前9時から午後6時」「9:00-17:30（土日祝休み）」）----
//   返す：{ open, close（0時からの分）, days: "平日"|"毎日"|"", text }。読めなければ null
const T = String.raw`(午前|午後|AM|PM|am|pm)?\s*(?<![\d.])(\d{1,2})(?!\d)(?:\s*(:|時)\s*(\d{2})?\s*分?)?`;
const RANGE = new RegExp(`${T}\\s*(?:〜|~|-|―|–|—|ー|から)\\s*${T}`, "g");
export function parseHoursText(raw) {
  const s = nk(raw); if (!s) return null;
  for (const m of s.matchAll(RANGE)) {
    //   「100-200」のような数字の並びを時刻と取り違えないよう、どちらかに「:」か「時」が付いているものだけ
    if (!m[3] && !m[7]) continue;
    let oh = +m[2], ch = +m[6]; const om = +(m[4] || 0), cm = +(m[8] || 0);
    if (/午後|pm/i.test(m[1] || "") && oh < 12) oh += 12;
    if (/午後|pm/i.test(m[5] || "") && ch < 12) ch += 12;
    if (ch <= oh && ch <= 12 && !m[5]) ch += 12;   // 「9時〜6時」
    const open = oh * 60 + om, close = ch * 60 + cm;
    if (om > 59 || cm > 59 || open < 5 * 60 || open > 13 * 60 || close > 24 * 60 || close - open < 3 * 60) continue;
    const days = /土日祝?も|年中無休|365日|無休/.test(s) ? "毎日" : /平日|月.{0,2}[〜~-].{0,2}金|土日祝?.{0,4}(休|除)|定休日?.{0,3}土/.test(s) ? "平日" : "";
    return { open, close, days, text: `${days ? `${days} ` : ""}${hm(open)}〜${hm(close)}` };
  }
  return null;
}
// 公式サイトの行の並び（mccutweb.js の textLines）から営業時間を拾う。見出しのあるものだけ（本文の「9時〜18時の間にお電話」などは拾わない）。
//   勤務時間・就業時間は社員の働く時間（求人の条件）で、電話のつながる時間とは限らないので見ない
export function siteHours(lines) {
  const re = /^(?:【|■|●|◆|・)?\s*(営業時間|受付時間|電話受付時間|電話受付|お問い?合わせ受付時間?|業務時間)\s*(?:】)?\s*[:：]?\s*(.*)$/;
  const ls = lines || [];
  for (let i = 0; i < ls.length; i++) {
    const m = String(ls[i]).match(re); if (!m) continue;
    for (const v of [m[2], ls[i + 1] || "", `${ls[i + 1] || ""} ${ls[i + 2] || ""}`]) {
      const t = nk(v).slice(0, 60); const p = t && parseHoursText(t);
      if (p) return { ...p, label: m[1], quote: t };
    }
  }
  return null;
}
// Google の periods（day: 0=日〜6=土）→ 平日のいちばん多い開店・閉店。24時間（close なし）は 0:00〜24:00
export function periodsToWin(periods) {
  const ps = (Array.isArray(periods) ? periods : []).filter((p) => p && p.open);
  if (!ps.length) return null;
  const wk = ps.filter((p) => p.open.day >= 1 && p.open.day <= 5);
  const use = wk.length ? wk : ps;
  const cnt = new Map();
  for (const p of use) {
    const o = (p.open.hour || 0) * 60 + (p.open.minute || 0);
    const c = !p.close ? 1440 : p.close.day !== p.open.day ? 1440 : (p.close.hour || 0) * 60 + (p.close.minute || 0);
    const k = `${o}-${c}`; cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  const [k] = [...cnt].sort((a, b) => b[1] - a[1])[0]; const [open, close] = k.split("-").map(Number);
  if (close - open < 60) return null;
  const days = ps.some((p) => p.open.day === 0 || p.open.day === 6) ? (wk.length ? "毎日" : "土日") : "平日";
  return { open, close, days, text: `${days} ${hm(open)}〜${hm(close)}` };
}

// ---- 3つの出どころを1つに（DB を読まない・試験用に純関数）----
//   gate：mc_call_leads.gate／places：mc_biz_hours の行／web：mc_cut_web.data
export function hoursOf({ gate = null, places = null, web = null } = {}) {
  const g = gate || {};
  const iru = nk(g.hours);   // 担当者の「いる時間」（施策①。午前・昼・午後・夕方）
  let cur = null;
  if (nk(g.biz)) cur = { text: nk(g.biz).slice(0, 60), win: parseHoursText(g.biz), by: "call", src: "架電で聞いた・自動音声で分かった", at: g.at || null };
  if (!cur && places && places.found) {
    const win = periodsToWin(places.periods) || parseHoursText(places.text || "");
    if (win) cur = { text: win.text, win, by: "places", src: places.source === "kincall" ? "Google の地図の情報（kincall が前に取った値）" : "Google の地図の情報", at: places.at || null };
  }
  if (!cur && web && nk(web.bizHours)) { const win = parseHoursText(web.bizHours); if (win) cur = { text: win.text, win, by: "web", src: `公式サイト（${web.bizHoursLabel || "営業時間"}）`, at: web.at || null }; }
  if (!cur && !iru) return null;
  return { text: cur ? cur.text : "", win: cur ? cur.win : null, by: cur ? cur.by : "", src: cur ? cur.src : "", at: cur ? cur.at : null, iru };
}

// ---- 掛け直しの時刻を営業時間の中へ寄せる ----
//   始業のすぐあと（15分）と終業の前（30分）は外す（朝礼・片付けでつながりにくく、終業ぎりぎりは話を聞いてもらえないため）。
//   同じ日に寄せられるなら同じ日、もう過ぎていれば次の平日の始まりへ
export function fitToHours(at, win, { now = new Date() } = {}) {
  const d = at ? new Date(at) : null;
  if (!d || isNaN(d) || !win || !(win.close - win.open >= 120)) return { at: d, moved: false };
  const lo = win.open + 15, hi = Math.min(win.close - 30, 19 * 60);
  const mins = Math.floor(((d.getTime() + JST) % 86400e3) / 60e3);
  if (mins >= lo && mins <= hi) return { at: d, moved: false };
  let t = jstAt(d, 0, mins < lo ? lo : hi);
  if (t.getTime() < now.getTime() + 20 * 60e3) t = jstAt(nextWeekday(d), 0, lo);
  return { at: t, moved: true, why: `営業時間（${win.text}）の中に寄せました` };
}

// ---- 表 ----
let _ready = null;
export function ensureHours() {
  if (_ready) return _ready;
  _ready = (async () => {
    // 会社ごと（会社名の鍵）。found＝営業時間が分かった。queries＝Google を呼んだ回数（お金の見積もりと実績に使う）。
    //   next_at＝見つからなかった会社を次に調べ直してよい時刻（同じ会社に何度もお金を使わない）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_biz_hours (ckey TEXT PRIMARY KEY, company TEXT, found BOOLEAN NOT NULL DEFAULT false, text TEXT, periods JSONB, weekday_desc JSONB,
      status TEXT, place_id TEXT, source TEXT, queries INT NOT NULL DEFAULT 0, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_biz_hours_at ON mc_biz_hours(at)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
export async function hoursForLead(lead) {
  const k = (lead.seg && lead.seg.ckey) || ckeyOf(lead.company);
  const one = async (sql) => (k.length >= 2 ? ((await P().query(sql, [k]).catch(() => ({ rows: [] }))).rows[0] || null) : null);
  //   架電で聞いた値があれば、ほかは読まなくてよい（いちばん確かな値なので）
  if (lead.gate && String(lead.gate.biz || "").trim()) return hoursOf({ gate: lead.gate });
  const h = await one(`SELECT found, text, periods, source, at FROM mc_biz_hours WHERE ckey=$1`);
  const w = h && h.found ? null : await one(`SELECT data, at FROM mc_cut_web WHERE ckey=$1`);
  return hoursOf({ gate: lead.gate, places: h, web: w ? { ...(w.data || {}), at: w.at } : null });
}

// ---- ③ Google の地図の情報（お金がかかる。既定で止めている）----
const DAILY = () => Math.max(0, Math.min(2000, parseInt(process.env.MCCALL_HOURS_DAILY || "100", 10) || 0));   // 1日に調べる会社の上限
const MAXQ = () => Math.max(1, Math.min(3, parseInt(process.env.MCCALL_HOURS_MAXQ || "2", 10) || 2));           // 1社で Google を呼ぶ回数の上限
const YEN_Q = () => Math.max(0, Number(process.env.MCCALL_HOURS_YEN_PER_QUERY) || 5.5);                         // 1回の見込みの値段（円）。0.035ドル×157円
//   DOC 側の Google Cloud の鍵（GOOGLE_PLACES_API_KEY）は使わない。MOCHICA の契約の鍵だけ（2026-12-22 田中さん）
const placesKey = () => String(process.env.MOCHICA_PLACES_API_KEY || "").trim();
export const hoursPaidOn = () => process.env.MCCALL_HOURS === "1" && !!placesKey();
const ENDPOINT = "https://places.googleapis.com/v1/places:searchText";
const hasHours = (p) => !!(p && p.regularOpeningHours && Array.isArray(p.regularOpeningHours.periods) && p.regularOpeningHours.periods.length);
// 1社ぶん。電話番号 → 会社名＋都道府県 の順に、上限の回数まで。名前の合わない結果は使わない（別の会社の営業時間を出さないため）
export async function placesHours({ company, phone = "", pref = "" }, { fetchFn = globalThis.fetch, key = placesKey(), maxQ = MAXQ() } = {}) {
  const co = nk(company); const ck = ckeyOf(co);
  const qs = [nk(phone), [co, nk(pref)].filter(Boolean).join(" ")].filter(Boolean).slice(0, maxQ);
  let queries = 0, status = "";
  for (const q of qs) {
    queries++;
    let res;
    try {
      res = await fetchFn(ENDPOINT, { method: "POST", signal: AbortSignal.timeout(12000),
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id,places.displayName,places.regularOpeningHours,places.businessStatus" },
        body: JSON.stringify({ textQuery: q, languageCode: "ja", regionCode: "JP", maxResultCount: 3 }) });
    } catch (e) { return { error: String(e.message || e).slice(0, 100), queries }; }
    if (res.status === 429) return { rateLimited: true, queries };
    if (!res.ok) return { error: `Google が ${res.status} を返しました`, queries };
    const places = ((await res.json().catch(() => ({}))) || {}).places || [];
    const mine = places.filter((p) => { const n = ckeyOf((p.displayName && p.displayName.text) || ""); return n.length >= 2 && ck.length >= 2 && (n.includes(ck) || ck.includes(n)); });
    const hit = mine.find(hasHours);
    if (hit) return { found: true, periods: hit.regularOpeningHours.periods, weekday_desc: hit.regularOpeningHours.weekdayDescriptions || [], status: hit.businessStatus || "", place_id: hit.id || "", queries };
    if (mine[0]) status = mine[0].businessStatus || status;
  }
  return { found: false, periods: [], weekday_desc: [], status, place_id: "", queries };
}
const SCOPE = `l.biz = '${BIZ}' AND NOT l.closed AND NOT COALESCE(l.stock,false) AND COALESCE(l.product,'mochica') <> 'careermixer' AND NOT c.done AND c.dup_of IS NULL AND length(COALESCE(c.seg->>'ckey','')) >= 2`;
const GROUPED = `SELECT c.seg->>'ckey' AS k, min(c.company) AS company, min(c.phone) AS phone, max(c.seg->>'pref') AS pref, bool_or(COALESCE(c.gate->>'biz','') <> '') AS heard,
    bool_or(c.last_outcome = 'closed') AS closed, max(COALESCE(c.hot,0)) AS hot, min(c.id) AS id
  FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE ${SCOPE} GROUP BY 1`;
// まだ営業時間が分からない会社を n 社（結果が「営業時間外」だった会社 → ホットな順。いちばん要る会社から）
export async function hoursTargets(n) {
  await ensureHours();
  return (await P().query(`WITH g AS (${GROUPED})
    SELECT g.k, g.company, g.phone, g.pref FROM g LEFT JOIN mc_biz_hours h ON h.ckey = g.k LEFT JOIN mc_cut_web w ON w.ckey = g.k
    WHERE NOT g.heard AND COALESCE(w.data->>'bizHours','') = '' AND (h.ckey IS NULL OR (NOT h.found AND h.next_at <= now()))
    ORDER BY g.closed DESC, g.hot DESC, g.id LIMIT ${Math.max(1, n | 0)}`)).rows;
}
const JST_DAY0 = `((now() AT TIME ZONE 'Asia/Tokyo')::date::timestamp AT TIME ZONE 'Asia/Tokyo')`;
export async function hoursStatus() {
  await ensureHours();
  const c = (await P().query(`WITH g AS (${GROUPED})
    SELECT count(*)::int AS all_, count(*) FILTER (WHERE g.heard)::int AS call,
      count(*) FILTER (WHERE NOT g.heard AND h.found)::int AS places,
      count(*) FILTER (WHERE NOT g.heard AND NOT COALESCE(h.found,false) AND COALESCE(w.data->>'bizHours','') <> '')::int AS web,
      count(*) FILTER (WHERE NOT g.heard AND COALESCE(w.data->>'bizHours','') = '' AND (h.ckey IS NULL OR (NOT h.found AND h.next_at <= now())))::int AS todo,
      count(*) FILTER (WHERE g.closed AND NOT g.heard AND NOT COALESCE(h.found,false) AND COALESCE(w.data->>'bizHours','') = '')::int AS closed_todo
    FROM g LEFT JOIN mc_biz_hours h ON h.ckey = g.k LEFT JOIN mc_cut_web w ON w.ckey = g.k`)).rows[0];
  const t = (await P().query(`SELECT count(*) FILTER (WHERE queries > 0)::int AS n, COALESCE(sum(queries),0)::int AS q FROM mc_biz_hours WHERE at >= ${JST_DAY0}`)).rows[0];
  const all = (await P().query(`SELECT COALESCE(sum(queries),0)::int AS q, count(*) FILTER (WHERE found)::int AS found, count(*)::int AS n FROM mc_biz_hours`)).rows[0];
  const yen = YEN_Q(), maxQ = MAXQ(), daily = DAILY();
  return { counts: { all: c.all_, call: c.call, places: c.places, web: c.web, unknown: Math.max(0, c.all_ - c.call - c.places - c.web), todo: c.todo, closedTodo: c.closed_todo },
    today: { companies: t.n, queries: t.q, yen: Math.round(t.q * yen) }, total: { companies: all.n, found: all.found, queries: all.q, yen: Math.round(all.q * yen) },
    caps: { daily, maxQ }, enabled: hoursPaidOn(), envOn: process.env.MCCALL_HOURS === "1", keyOn: !!placesKey(),
    //   お金の見込み：1社あたり（1回〜上限の回数）・1日の上限・まだ分からない会社を全部調べた場合
    cost: { yenPerQuery: yen, perCompany: [Math.round(yen * 10) / 10, Math.round(yen * maxQ * 10) / 10], perDayMax: Math.round(daily * maxQ * yen), allTodo: [Math.round(c.todo * yen), Math.round(c.todo * maxQ * yen)] } };
}
async function saveHours(t, r, { source, by }) {
  const win = r.found ? periodsToWin(r.periods) : null;
  await P().query(`INSERT INTO mc_biz_hours (ckey, company, found, text, periods, weekday_desc, status, place_id, source, queries, by_user, at, next_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(), now() + interval '90 days')
    ON CONFLICT (ckey) DO UPDATE SET company=$2, found=$3, text=$4, periods=$5, weekday_desc=$6, status=$7, place_id=$8, source=$9, queries=mc_biz_hours.queries + $10, by_user=$11, at=now(), next_at=now() + interval '90 days'`,
  [t.k, t.company, !!(r.found && win), win ? win.text : null, JSON.stringify(r.periods || []), JSON.stringify(r.weekday_desc || []), r.status || "", r.place_id || "", source, r.queries || 0, by || ""]);
  return !!(r.found && win);
}
let _run = { running: false, done: 0, total: 0, found: 0, queries: 0, free: 0, by: "", at: null, note: "" };
export const hoursRunState = () => ({ ..._run });
// まとめて取る（押したときだけ）。deps は試験用（偽の Google・偽の kincall の控え）
export async function runHours({ limit = 50, by = "" } = {}, deps = {}) {
  if (_run.running) return { ok: false, error: "いま取っている最中です。終わってからもう一度押してください" };
  const { fetchFn = globalThis.fetch, key = placesKey(), cache = getPlaceHoursByCompanies, gap = 250, paid = hoursPaidOn(), wait = false } = deps;
  const st = await hoursStatus();
  const room = Math.max(0, st.caps.daily - st.today.companies);
  const n = Math.min(Math.max(1, Number(limit) || 50), 500);
  const ts = await hoursTargets(n);
  _run = { running: true, done: 0, total: ts.length, found: 0, queries: 0, free: 0, by, at: new Date().toISOString(), note: "" };
  const work = (async () => {
    let paidLeft = paid ? room : 0;
    try {
      for (const t of ts) {
        //   kincall が前に取った営業時間（place_hours）にあれば、Google を呼ばずに使う（0 円）。
        //   鍵の作り方が kincall と違うので、1社ずつ会社名で引く
        const one = await Promise.resolve(cache([t.company])).catch(() => ({}));
        const kc = Object.values(one || {})[0];
        if (kc && kc.found && periodsToWin(kc.periods)) { if (await saveHours(t, { found: true, periods: kc.periods, weekday_desc: kc.weekday_desc, status: kc.business_status, queries: 0 }, { source: "kincall", by })) { _run.found++; _run.free++; } _run.done++; continue; }
        if (paidLeft <= 0) { _run.done++; continue; }
        const r = await placesHours(t, { fetchFn, key });
        _run.queries += r.queries || 0;
        if (r.rateLimited || r.error) { _run.note = r.rateLimited ? "Google に回数の上限で止められたので、ここでやめました" : `Google を読めなかったので、ここでやめました（${r.error}）`;
          //   読めなかった会社も、呼んだ回数だけは残す（お金の実績を合わせるため）。次に押したときにもう一度調べる
          if (r.queries) await P().query(`INSERT INTO mc_biz_hours (ckey, company, found, source, queries, by_user, next_at) VALUES ($1,$2,false,'places',$3,$4,now())
            ON CONFLICT (ckey) DO UPDATE SET queries = mc_biz_hours.queries + $3, at = now(), next_at = now()`, [t.k, t.company, r.queries, by]).catch(() => {});
          break; }
        if (await saveHours(t, r, { source: "places", by })) _run.found++;
        paidLeft--; _run.done++;
        if (gap) await new Promise((x) => setTimeout(x, gap));
      }
    } catch (e) { _run.note = `途中で止まりました（${String(e.message).slice(0, 120)}）`; console.error("[mchours] まとめて取る途中で止まりました", e.message); }
    finally { _run.running = false; console.log(`[mchours] 営業時間をまとめて取りました：${_run.done}/${_run.total}社・分かった ${_run.found}社（うち kincall の控え ${_run.free}社）・Google ${_run.queries}回 by ${by}${_run.note ? `・${_run.note}` : ""}`); }
  })();
  if (wait) await work;
  return { ok: true, total: ts.length, paid, room };
}

export function registerMcHours(app, { adminOnly, me }) {
  //   表（mc_biz_hours）は mccall.js の起動時の表づくりの中で作る（ここで別に走らせると、起動の表づくりと同時に DB を呼ぶことになるため）
  // 状態：どこまで分かっているか・今日の数・お金の見込み（管理者だけ。切り口タブの「営業時間」パネル）
  app.get("/api/mccall/hours", adminOnly(async (req, res) => { res.json({ ok: true, ...(await hoursStatus()), run: hoursRunState() }); }));
  // まとめて取る（管理者が件数を確かめて押したときだけ）。
  //   MCCALL_HOURS=1 と Google の鍵が無ければ、kincall の控えにある会社だけを 0 円で写す（Google は呼ばない）
  app.post("/api/mccall/hours/run", adminOnly(async (req, res) => {
    const b = req.body || {};
    const r = await runHours({ limit: b.limit, by: me(req) });
    if (!r.ok) return res.status(409).json({ error: r.error });
    res.json({ ...r, note: r.paid ? `${r.total}社を調べ始めました（今日はあと ${r.room}社まで Google を呼びます）` : "Google は呼びません（お金のかかる取得は止めてあります）。kincall が前に取った営業時間がある会社だけ写します" });
  }));
}
