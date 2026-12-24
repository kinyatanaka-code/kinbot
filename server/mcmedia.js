// 新卒媒体の掲載状況（2026-11-30 福井さん「全110新卒媒体の掲載状態を調べる仕組みを作って、リード全件の新卒採用状況有無を埋める」）
//
// しくみ：
//   1. 媒体ごとの読み取り（server/mcmediaads.js の ADAPTERS["<id>"]）が、その媒体に「いま載っている会社」の一覧を読む。
//      1社ずつ検索するのではなく、媒体の一覧をまとめて読む（リード16万件を1件ずつ調べると媒体に迷惑がかかり、時間も終わらない）。
//      robots.txt を守り、同じサイトには間をあけて1本ずつ（server/mcmediafetch.js）。AI・有料の検索は使わない。
//   2. 読んだ会社は mc_media_corpus に「最後に見た日」と一緒に置く。直近 WINDOW_DAYS 日に見た会社を「いま掲載中」とみなす
//      （途中でサーバーが入れ替わって1周読み切れなくても、読めた分はそのまま生きる）。
//   3. 全リードの社名（＋電話・Web・都道府県）と突き合わせ、mc_call_leads.newgrad に結果を書く。
//      見つからないリードは「無」にしない（福井さん決定：読める媒体に限りがあるので、見つからない＝採用していない、とは言えない）。
//   媒体の読み直しは1つずつ順番に、媒体ごとの間隔（既定7日）で。MC_MEDIA_OFF=1 で止められる。
import { dbPool } from "./db.js";
import { companyKey, phoneKey, webKey } from "./mccall.js";
import { MEDIA } from "./mcmediacatalog.js";
import { collect } from "./mcmediacollect.js";
import { ADAPTERS } from "./mcmediaads.js";
import { inNight, nightDeny, nightForced, regNightJob } from "./mcnight.js";   // 媒体を読むのは夜の窓（21:00〜翌7:00）だけ（2026-12-02 福井さん）

const P = () => dbPool();
const WINDOW_DAYS = 21;     // 3週（読み直しは7日おき。2回失敗しても掲載中のまま扱える長さ）
const PRUNE_DAYS = 120;     // これより前に見たきりの会社は消す（表を大きくしない）
const RETRY_H = 24;         // 失敗した媒体は1日あけてやり直す
const LOCK = 7300114;       // 同時に2台で読まないための鍵（pg_advisory_lock）
//   読めた会社を DB に書くまでの最長の間（ミリ秒）。再起動で消える分を小さくするため（試験では MCMEDIA_FLUSH_MS で短くする）
const FLUSH_MS = () => { const n = Number(process.env.MCMEDIA_FLUSH_MS); return Number.isFinite(n) && n >= 0 && process.env.MCMEDIA_FLUSH_MS !== "" && process.env.MCMEDIA_FLUSH_MS != null ? n : 60e3; };

let _ready = null;
async function ensure() {
  if (_ready) return _ready;
  _ready = (async () => {
    const q = (s) => P().query(s);
    await q(`CREATE TABLE IF NOT EXISTS mc_media_corpus (media TEXT NOT NULL, item TEXT NOT NULL, mkey TEXT NOT NULL, company TEXT, pref TEXT, phone TEXT, web TEXT,
      url TEXT, grad TEXT, first_at TIMESTAMPTZ DEFAULT now(), seen_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (media, item))`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_media_corpus_mkey ON mc_media_corpus(mkey)`);
    await q(`CREATE TABLE IF NOT EXISTS mc_media_runs (id SERIAL PRIMARY KEY, media TEXT NOT NULL, started_at TIMESTAMPTZ DEFAULT now(), finished_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'running', n INT NOT NULL DEFAULT 0, pages INT NOT NULL DEFAULT 0, error TEXT, by TEXT, resume TEXT)`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_media_runs_media ON mc_media_runs(media, started_at DESC)`);
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS newgrad JSONB`);
    //   unknown＝その回の終わりに、一覧に載っているのに社名の分からない会社の数（2026-12-14。切り口のマイナビ掲載・新卒媒体が「無し」と言い切れるかに使う）
    await q(`ALTER TABLE mc_media_runs ADD COLUMN IF NOT EXISTS unknown INT`);
    //   names＝その回の初めの社名の分からない会社の数・開いて社名が分かった数・ページが消えていた数（{ start, named, gone }。マイナビだけ。2026-12-14）
    await q(`ALTER TABLE mc_media_runs ADD COLUMN IF NOT EXISTS names JSONB`);
    //   opened_at＝同名の会社を見分けるために会社概要を開いた時刻（2026-12-25）。所在地が書いていないページを毎晩開き直さないため
    await q(`ALTER TABLE mc_media_corpus ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
//   切り口の式（server/mccuts.js のマイナビ掲載）が mc_media_runs を読むので、切り口を数える前にも表を作る
export const ensureMedia = () => ensure();

// ---- 社名の突き合わせ ----
// 媒体は「【28卒】」「＜ブランド名＞」「（旧◯◯）」のような飾りを付けるので、かっこの中を外してから会社名の形（companyKey）にそろえる。
//   かっこを外すと何も残らない名前（「（株）」だけ等）は、外さない形を使う
export function mediaKey(name) {
  const s = String(name || "").normalize("NFKC").replace(/\((株|有|同|合|資|名|社|医|学|財|特非|一社|公社|福)\)/g, " ");
  const bare = s.replace(/【[^】]*】|<[^>]*>|〈[^〉]*〉|《[^》]*》|\[[^\]]*\]|\([^)]*\)|「[^」]*」/g, " ");
  const k = companyKey(bare); return k.length >= 2 ? k : companyKey(s);
}
// 社名だけでしか比べられないとき、法人格を外して4文字以下の社名（「ソルト」「リブレ」など）は同名の別会社が多いので「有」にしない（2026-11-30 全リード統合の見本で確かめた）
const SHORT_NAME = 4;
const NAME_MIN = 3;   // 2文字以下の社名（「ABC」より短い）は同名の別会社が多すぎるので、電話か Web が一致したときだけ「有」にする（2026-12-25 オーナー。前は一致していても見ていなかった）
// 媒体の所在地は「東京都、愛知県」のように本社を2つ以上書くことがある。1つずつに分けて比べる（丸ごと比べると、どの県とも合わず別の会社に見えていた。2026-12-25）
const prefsOf = (v) => String(v || "").split(/[、,，・／/\s]+/).filter(Boolean);

// 1件のリードの判定。hits＝同じ社名の形で、いま掲載中の会社（媒体ごとの行）
//   電話かWebが一致 → 確か。都道府県が分かっていて一致 → 有。都道府県が違う会社しか無い → 別の会社とみなして空欄。
//   都道府県が分からない・媒体側も分からない → 社名だけで有（根拠にそう書く）。同名で都道府県の違う会社が複数あるときは決められないので空欄
export function judgeLead(lead, hits, names = {}) {
  if (!hits || !hits.length) return null;
  // 長期インターン（学生のアルバイト型）の募集は新卒採用の根拠にしない。それしか無ければ空欄のまま、載っていることだけ添える
  const main = hits.filter((h) => !String(h.grad || "").split("・").filter(Boolean).every((g) => g.trim() === "長期インターン") || !String(h.grad || "").trim());
  if (!main.length) return { st: null, note: "長期インターンの募集だけ載っている（新卒採用をしているとは限らない）" };
  hits = main;
  const tel = new Set(lead.phones || []); const web = new Set(lead.webs || []);
  const strong = hits.filter((h) => (h.phone && tel.has(phoneKey(h.phone))) || (h.web && web.has(webKey(h.web))));
  const withPref = hits.filter((h) => prefsOf(h.pref).length);
  const prefs = new Set(withPref.flatMap((h) => prefsOf(h.pref)));
  //   どの媒体の行にも共通の県が1つでもあれば（本社が2つの会社を含む）、所在地は食い違っていない
  const onePlace = withPref.length === 0 || prefsOf(withPref[0].pref).some((p) => withPref.every((h) => prefsOf(h.pref).includes(p)));
  const short = String(hits[0].mkey || "").length > 0 && String(hits[0].mkey).length < NAME_MIN;
  let use = null, basis = "", note = "";
  if (strong.length) {
    const sp = prefsOf(strong[0].pref);
    //   2文字以下の社名は、電話・Web が一致した行だけを使う（県や社名だけでは、同じ県の別の会社を結ぶおそれがある）
    use = hits.filter((h) => strong.includes(h) || (!short && (!prefsOf(h.pref).length || !sp.length || prefsOf(h.pref).some((p) => sp.includes(p))))); basis = "社名と電話・Web が一致";
  }
  else if (short) note = "社名が短く（2文字以下）、電話・Web が一致しないので、同じ名前の別の会社かもしれない";
  else if (lead.pref && prefs.size) {
    const same = hits.filter((h) => prefsOf(h.pref).includes(lead.pref));
    if (same.length) { use = [...same, ...hits.filter((h) => !h.pref)]; basis = "社名と都道府県が一致"; }
    else note = `同じ名前の会社が載っているが所在地が違う（${[...prefs].slice(0, 3).join("・")}）`;
  } else if (onePlace && String(hits[0].mkey || "").length <= SHORT_NAME) note = "社名が短く、同じ名前の別の会社かもしれない（電話・Web・都道府県で確かめられない）";
  else if (onePlace) { use = hits; basis = "社名が一致"; }
  else note = `同じ名前の会社が複数の都道府県で載っている（${[...prefs].slice(0, 3).join("・")}）`;
  //   amb＝どの媒体に載っている同名の会社か（2026-12-25）。マイナビが入っていなければ、マイナビには載っていないと言い切れる（mccuts.js の NG_CHECKED）
  if (!use) return { st: null, note, amb: [...new Set(hits.map((h) => h.media).filter(Boolean))].sort() };
  const by = new Map();
  for (const h of use) { const m = by.get(h.media) || { id: h.media, name: names[h.media] || h.media, grad: new Set(), url: h.url || "" }; for (const g of String(h.grad || "").split(/[・,、\s]+/)) if (g) m.grad.add(g); by.set(h.media, m); }
  const media = [...by.values()].map((m) => ({ id: m.id, name: m.name, grad: [...m.grad].join("・"), url: m.url }));
  return { st: "有", basis, media };
}

// リードの比べる材料（電話・Web・都道府県）。電話と Web は重複の鍵と同じ形にする
function leadFacts(r) {
  const I = r.info || {}; const D = r.data || {};
  const phones = new Set([r.phone, ...(I.phones || []).map((x) => x.number), ...(I.contacts || []).map((x) => x.phone)].map(phoneKey).filter(Boolean));
  const webs = new Set([I.web, ...Object.entries(D).filter(([k, v]) => typeof v === "string" && /url|web|hp$|homepage|site|ホームページ|サイト/i.test(k) && !/owner|user|担当|所有|作成|更新/i.test(k)).map(([, v]) => v)].map(webKey).filter(Boolean));
  return { phones: [...phones], webs: [...webs], pref: r.pref || "" };
}

const nameMap = () => Object.fromEntries(MEDIA.map((m) => [m.id, m.name]));
async function currentHits(mkeys, pool = P()) {
  if (!mkeys.length) return new Map();
  const rows = (await pool.query(`SELECT media, mkey, company, pref, phone, web, url, grad FROM mc_media_corpus WHERE mkey = ANY($1::text[]) AND seen_at > now() - make_interval(days => $2)`, [mkeys, WINDOW_DAYS])).rows;
  const m = new Map(); for (const r of rows) { if (!m.has(r.mkey)) m.set(r.mkey, []); m.get(r.mkey).push(r); }
  return m;
}

// MOCHICALL のリードになっていない会社（リスト管理の BALES・CSV・SF の行）も、今の掲載でまとめて判定する
//   （2026-12-11 福井さん「新卒媒体の照合を、MOCHICALL に入っていない会社にも広げてから配って」。server/mcmust.js の必須の証拠が使う）。
//   前は全リードの書き直し（refreshLeads）が mc_call_leads にしか書かず、まだ MOCHICALL に入っていない会社には証拠が付かなかった。
//   ここは読むだけ（表には書かない・媒体は読みに行かない）。媒体の一覧（mc_media_corpus）を社名の形で引き、リードと同じ judgeLead で確かめる。
//   rows＝[{ company, phone, data, pref }]（data＝行の中身。Web の列を探す）。pool＝呼ぶ側の DB のつなぎ。戻り値は同じ順の判定（無ければ null）
export async function mediaMatchRows(rows, pool = P()) {
  const keys = rows.map((r) => mediaKey(r.company));
  const hitMap = await currentHits([...new Set(keys.filter(Boolean))], pool);
  const names = nameMap();
  return rows.map((r, i) => (keys[i] ? judgeLead(leadFacts(r), hitMap.get(keys[i]), names) : null));
}

// 1件のリードを今の掲載で判定する（リードを開いたときに使う。表の値が古くても最新を見せる）
export async function newgradOf(lead) {
  await ensure();
  const k = mediaKey(lead.company); if (!k) return null;
  const hits = (await currentHits([k])).get(k) || [];
  const v = judgeLead(leadFacts(lead), hits, nameMap());
  return v ? { ...v, at: new Date().toISOString() } : { st: null, at: new Date().toISOString() };
}

// 全リードの newgrad を書き直す（媒体を1つ読み終えるたび）。変わったものだけ書く
//   allDay でなければ、夜の窓が閉じたら 5000件の切れ目で止まり、どこまで書いたか（_refreshFrom）を覚えて次の夜に続きから書く（2026-12-02）
let _refreshing = null, _refreshFrom = 0, _refreshOwed = false;
export const refreshOwed = () => _refreshOwed;
export function refreshLeads({ allDay = false } = {}) {
  if (_refreshing) return _refreshing;
  _refreshing = (async () => {
    await ensure();
    const names = nameMap(); const t0 = Date.now(); let lastId = _refreshFrom, seen = 0, changed = 0, yes = 0, stopped = false;
    for (;;) {
      if (!allDay && !inNight()) { stopped = true; break; }
      const rows = (await P().query(`SELECT id, company, phone, info, data, seg->>'pref' AS pref, seg->>'ckey' AS ckey, newgrad FROM mc_call_leads WHERE id > $1 ORDER BY id LIMIT 5000`, [lastId])).rows;
      if (!rows.length) break; lastId = rows[rows.length - 1].id; seen += rows.length;
      const keyOf = new Map(rows.map((r) => [r.id, mediaKey(r.company)]));
      const hitMap = await currentHits([...new Set([...keyOf.values()].filter(Boolean))]);
      const ids = [], vals = [];
      for (const r of rows) {
        const k = keyOf.get(r.id); const v = k ? judgeLead(leadFacts(r), hitMap.get(k), names) : null;
        const next = v && v.st ? v : (v && v.note ? { st: null, note: v.note, ...(v.amb ? { amb: v.amb } : {}) } : { st: null });
        //   sc＝短い社名も突き合わせた印（2026-12-25）。これが無い古い判定の短い社名は「まだ突き合わせていない」のまま（切り口の「無し」に数えない）
        if (k && (k.length < NAME_MIN || String(r.ckey || "").length < NAME_MIN)) next.sc = true;
        if (next.st) yes++;
        // JSONB はキーの順を並べ替えて返すので、比べるときは決まった形の文字にしてから比べる
        const sig = (m) => (m || []).map((x) => `${x.id}|${x.name}|${x.grad}|${x.url}`).join("\n");
        const prev = r.newgrad; const same = !!prev && (prev.st || null) === next.st && (prev.note || "") === (next.note || "") && sig(prev.media) === sig(next.media) && (prev.basis || "") === (next.basis || "")
          && (prev.amb || []).join() === (next.amb || []).join() && !!prev.sc === !!next.sc;
        if (same) continue;
        ids.push(r.id); vals.push(JSON.stringify({ ...next, at: new Date().toISOString() }));
      }
      if (ids.length) { await P().query(`UPDATE mc_call_leads c SET newgrad = u.v::jsonb FROM unnest($1::int[], $2::text[]) AS u(id, v) WHERE c.id = u.id`, [ids, vals]); changed += ids.length; }
    }
    _refreshFrom = stopped ? lastId : 0; _refreshOwed = stopped;
    if (stopped) { console.log(`[mcmedia] 夜の窓の外なので、全リードへの書き直しは次の夜に続きから行います（今回 ${seen}件まで）`); return { seen, yes, changed, stopped: true }; }
    console.log(`[mcmedia] 全リードの新卒媒体の掲載を書き直しました（${seen}件・掲載あり ${yes}件・変わった ${changed}件・${Math.round((Date.now() - t0) / 1000)}秒）`);
    return { seen, yes, changed };
  })().finally(() => { _refreshing = null; });
  return _refreshing;
}

// ---- 同名の会社を見分けるための所在地・電話（2026-12-25 オーナーの決定） ----
//   マイナビの社名の一覧（種）は、約半分の会社で所在地が空。社名が短い会社は、それが空だと同じ会社か確かめられず「自動では分からない」のまま残る。
//   かけるリストの会社と同名の、手がかりが空の企業ページだけを、夜の社名読みの前に開いて埋める（robots の2分に1回の枠の中。お金はかからない）。
//   開いた HTML は採用人数の控え（stashHires）にも回るので、その会社の採用人数の読み取りも兼ねる。
const FILL_AGAIN_DAYS = 60;   // 開いても所在地が分からなかった会社を、次に開いてよいまでの日数
export async function mynaviFillTargets(limit = 90) {
  await ensure();
  if (_refreshing) await _refreshing.catch(() => {});   // 判定を書いている途中なら、終わってから選ぶ（新しい判定の amb を見るため）
  const { cutsScope, BASE, callableSql, WHO, cutsEnsureFlow } = await import("./mccuts.js");
  await cutsEnsureFlow(); const ids = await cutsScope();
  const leads = (await P().query(`SELECT c.company, (${WHO}) IS NOT NULL AS owned FROM mc_call_leads c
    WHERE ${[...BASE, callableSql()].join(" AND ")} AND c.newgrad->'amb' @> '["job-mynavi"]'::jsonb`, [ids])).rows;
  const pri = new Map(); for (const r of leads) { const k = mediaKey(r.company); if (k) pri.set(k, Math.min(pri.get(k) ?? 9, r.owned ? 0 : 1)); }
  if (!pri.size) return [];
  const rows = (await P().query(`SELECT item, mkey FROM mc_media_corpus WHERE media = 'job-mynavi' AND mkey = ANY($1::text[]) AND COALESCE(pref,'') = ''
    AND seen_at > now() - make_interval(days => $2) AND (opened_at IS NULL OR opened_at < now() - make_interval(days => $3))`, [[...pri.keys()], WINDOW_DAYS, FILL_AGAIN_DAYS])).rows;
  return rows.sort((a, b) => pri.get(a.mkey) - pri.get(b.mkey) || Number(a.item) - Number(b.item)).slice(0, limit).map((r) => r.item);
}
export async function mynaviFillSave(item, { pref = "", phone = "", web = "" } = {}) {
  await P().query(`UPDATE mc_media_corpus SET pref = COALESCE(NULLIF($2,''), pref), phone = COALESCE(NULLIF($3,''), phone), web = COALESCE(NULLIF($4,''), web), opened_at = now()
    WHERE media = 'job-mynavi' AND item = $1`, [String(item), String(pref).slice(0, 40), String(phone).slice(0, 40), String(web).slice(0, 300)]);
}

// ---- 媒体の読み直し ----
const _adapters = new Map();   // 試験で差し替えた媒体
async function adapterOf(id) { return _adapters.has(id) ? _adapters.get(id) : (ADAPTERS[id] || null); }

export function _setAdapterForTest(id, a) { _adapters.set(id, a); }   // 試験（dev/mcmedia_check.mjs）で偽の媒体を差し込む
let _lastRefresh = 0;   // 読み取りの途中で全リードへ書いた時刻
// 読む列は2つ（2026-12-01）：ふつうの列と、ゆっくりの列（lane: "slow"。robots の間隔が長く1回に何時間もかかるマイナビなど）。
//   ゆっくりの媒体が12時間読んでいる間も、ほかの媒体を待たせないため。同じ列の中は1つずつ。列ごとに別の鍵で、2台で同じ列を読まない
const _runningBy = new Map();   // 列 → いま読んでいる媒体 { id, runId, n, startedAt, lane }
const laneOf = (ad) => (ad && ad.lane === "slow" ? "slow" : "main");
const LANES = ["main", "slow"];
const lockOf = (lane) => LOCK + LANES.indexOf(lane);
export function mediaRunning() { const v = [..._runningBy.values()].map((x) => ({ ...x })); return v.length ? { ...v[0], all: v } : null; }

//   allDay でなければ、夜の窓が閉じたらページの切れ目で止まる（中断＝aborted として続きの印を残し、次の夜にそこから読む）
export async function runMedia(id, { by = "auto", fetchImpl, allDay = false } = {}) {   // fetchImpl は試験で外につながずに取得を差し替えるため
  await ensure();
  const ad = await adapterOf(id); if (!ad || ad.kind !== "list") throw new Error("この媒体は一覧を読めません");
  const lane = laneOf(ad); const busy = _runningBy.get(lane);
  if (busy) throw new Error(`いま「${(MEDIA.find((m) => m.id === busy.id) || {}).name || busy.id}」を読んでいます。終わってからにしてください`);
  const c = await P().connect(); let locked = false;
  try {
    locked = (await c.query(`SELECT pg_try_advisory_lock($1) AS ok`, [lockOf(lane)])).rows[0].ok;
    if (!locked) throw new Error("ほかのサーバーが媒体を読んでいます");
    // 前回が途中で止まっていれば、続きの印を引き継ぐ
    const prev = (await P().query(`SELECT id, resume FROM mc_media_runs WHERE media=$1 AND status IN ('running','aborted') AND COALESCE(resume,'') <> '' ORDER BY id DESC LIMIT 1`, [id])).rows[0];
    const run = (await P().query(`INSERT INTO mc_media_runs (media, by, resume) VALUES ($1,$2,$3) RETURNING id, started_at`, [id, by, prev ? prev.resume : null])).rows[0];
    const R = { id, runId: run.id, n: 0, startedAt: run.started_at, lane }; _runningBy.set(lane, R);
    let buf = [], lastFlush = Date.now();
    const flush = async () => {
      lastFlush = Date.now();
      if (!buf.length) return;
      // 同じ会社が別の卒年で出し直されると1回のまとめ書きに同じ key が2度入り、DB に断られる（ON CONFLICT は1行に1回だけ）。後のほう（卒年をまとめたほう）を残す
      const b = [...new Map(buf.map((x) => [x.key, x])).values()]; buf = [];
      await P().query(`INSERT INTO mc_media_corpus (media, item, mkey, company, pref, phone, web, url, grad)
        SELECT $1, u.item, u.mkey, u.company, u.pref, u.phone, u.web, u.url, u.grad FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[]) AS u(item, mkey, company, pref, phone, web, url, grad)
        ON CONFLICT (media, item) DO UPDATE SET mkey=EXCLUDED.mkey, company=EXCLUDED.company, pref=COALESCE(NULLIF(EXCLUDED.pref,''), mc_media_corpus.pref), phone=COALESCE(NULLIF(EXCLUDED.phone,''), mc_media_corpus.phone),
          web=COALESCE(NULLIF(EXCLUDED.web,''), mc_media_corpus.web), url=EXCLUDED.url, grad=EXCLUDED.grad, seen_at=now()`,
        [id, ...["key", "mkey", "name", "pref", "phone", "web", "url", "grad"].map((k) => b.map((x) => x[k] || ""))]);
      await P().query(`UPDATE mc_media_runs SET n=$2 WHERE id=$1`, [run.id, R.n]);
    };
    // 前に読んだ会社（1社ずつ開かないと社名が分からない媒体が、開かずに済ませるため）
    const knownMap = new Map((await P().query(`SELECT item, company, pref, phone, web, url, grad FROM mc_media_corpus WHERE media=$1`, [id])).rows.map((x) => [x.item, { name: x.company, pref: x.pref, phone: x.phone, web: x.web, url: x.url, grad: x.grad }]));
    //   onCtx：読んでいる途中の残り（ctx.unknown）を mynaviNamesFirst が見られるように、いまの回の印 R に持たせる
    const r = await collect(ad, { fetchImpl, shouldStop: allDay ? null : () => !inNight(), resume: prev ? prev.resume : "", known: async (key) => knownMap.get(String(key)) || null, log: (m) => console.log(`[mcmedia] ${id}: ${m}`),
      onCtx: (ctx) => { Object.defineProperty(R, "ctx", { value: ctx, enumerable: false });
        if (id === "job-mynavi") { ctx.fillTargets = mynaviFillTargets; ctx.fillSave = mynaviFillSave; } },
      onItem: async (it) => {
        buf.push({ ...it, mkey: mediaKey(it.name) }); R.n++;
        //   500社たまるのを待つだけだと、マイナビのように2分に1社ずつ開く会社は一晩たまり切らず、途中で再起動（デプロイ）されると
        //   その夜に開いて分かった社名が全部消えて、次の回にまた同じ会社を開いていた（2026-12-14 の夜、回 362〜365 がそうなった）。
        //   前に書いてから FLUSH_MS（既定1分）たっていれば、たまった数にかかわらず書く
        if (buf.length >= 500 || Date.now() - lastFlush >= FLUSH_MS()) {
          await flush();
          // 長くかかる読み取り（マイナビは新しい会社を開く分で12時間）でも、読めた会社は30分ごとに全リードへ書く（読み終わりを待たせない）
          if (Date.now() - _lastRefresh > 30 * 60e3) { _lastRefresh = Date.now(); refreshLeads().catch((e) => console.warn("[mcmedia] 途中の書き込みでつまずきました:", e.message)); }
        }
      },
      onCheckpoint: async (mark) => { await flush(); await P().query(`UPDATE mc_media_runs SET resume=$2 WHERE id=$1`, [run.id, mark]); } });
    await flush();
    // 夜の窓が閉じて止めた：失敗でも「少ない」でもない。中断（aborted）として続きの印（resume）を残す。nextDue は中断をいちばん先に選ぶので、次の夜はこの媒体の続きから始まる
    if (r.stopped === "window") {
      await P().query(`UPDATE mc_media_runs SET finished_at=now(), status='aborted', pages=$2, n=$3, error=$4, unknown=$5, names=$6 WHERE id=$1`, [run.id, r.pages, r.n, "夜の窓（21:00〜翌7:00）が終わったので止めました。続きは次の夜に読みます", r.unknown ?? null, r.names ? JSON.stringify(r.names) : null]);
      if (prev) await P().query(`UPDATE mc_media_runs SET resume=NULL WHERE id=$1`, [prev.id]);
      console.log(`[mcmedia] ${id} は夜の窓が終わったので途中で止めました（${r.n}社・${r.pages}ページまで。続きは次の夜）`);
      return { status: "aborted", n: r.n, pages: r.pages, error: null, stopped: "window" };
    }
    // 一回り読めたのに見込みの3割にも届かないときは、媒体の作りが変わった疑いがあるので失敗として残す（黙って「少ない」を正にしない）
    // 新しい会社を次の回に回した（pending）ときは、少ないのは決まりどおりなので判定しない
    const short = r.ok && ad.expect && r.n < ad.expect * 0.3 && !(prev && prev.resume) && !r.pending;
    // 1社も読めず、200 以外（403 など）が返ってきていたら、媒体がこのサーバーからの取得を断っている。無理に読まず、その旨を残す
    const bad = Object.entries(r.statuses || {}).filter(([k]) => !/^2/.test(k)).sort((a, b) => b[1] - a[1]);
    const refused = r.ok && r.n === 0 && bad.length ? `媒体がこのサーバーからの取得を断っています（HTTP ${bad.map(([k, v]) => `${k} を ${v}回`).join("・")}）。robots を守ったうえで断られているので、無理に読みません` : null;
    const status = !r.ok || refused ? "error" : short ? "short" : "ok";
    const pendNote = r.ok && r.pending ? `新しい会社 ${r.pending}社は次の回に開きます` : null;
    const error = refused || (!r.ok ? r.error : short ? `読めた社数（${r.n}社）が見込み（${ad.expect}社）よりずっと少ない。媒体の作りが変わったかもしれません` : null);
    //   読み切れなかった回（error）は社名の分からない会社の数を残さない（一覧を全部見ていないので、数が少なく出る）
    await P().query(`UPDATE mc_media_runs SET finished_at=now(), status=$2, pages=$3, n=$4, error=$5, resume=CASE WHEN $2='error' THEN resume ELSE NULL END, unknown=$6, names=$7 WHERE id=$1`, [run.id, status, r.pages, r.n, error || pendNote, status === "error" ? null : r.unknown ?? null, r.names ? JSON.stringify(r.names) : null]);
    if (prev) await P().query(`UPDATE mc_media_runs SET resume=NULL WHERE id=$1`, [prev.id]);
    console.log(`[mcmedia] ${id} を読みました：${status}・${r.n}社・${r.pages}ページ${error ? `（${error}）` : ""}`);
    return { status, n: r.n, pages: r.pages, error };
  } finally {
    if (_runningBy.get(lane) && _runningBy.get(lane).id === id) _runningBy.delete(lane);
    if (locked) await c.query(`SELECT pg_advisory_unlock($1)`, [lockOf(lane)]).catch(() => {});
    c.release();
  }
}

// 次に読む媒体（列ごと）：途中で止まったもの（再起動で切れた）をすぐ → 一度も読んでいないものを見込み社数の多い順（早く多くのリードが埋まる）
//   → 前回から間隔（everyDays）が過ぎた順。失敗・少なすぎるは1日あけて
async function nextDue(lane) {
  const last = new Map((await P().query(`SELECT DISTINCT ON (media) media, status, started_at, finished_at, resume FROM mc_media_runs ORDER BY media, id DESC`)).rows.map((r) => [r.media, r]));
  let best = null; const now = Date.now();
  for (const m of MEDIA) {
    const ad = await adapterOf(m.id); if (!ad || ad.kind !== "list" || laneOf(ad) !== lane) continue;
    const L = last.get(m.id); let dueAt, rank;
    if (L && (L.status === "aborted" || (L.status === "error" && L.resume))) { dueAt = 0; rank = [0, new Date(L.started_at).getTime()]; }
    else if (!L) { dueAt = 0; rank = [1, -(ad.expect || 0)]; }
    else if (L.status === "error" || L.status === "short") { dueAt = new Date(L.finished_at || L.started_at).getTime() + RETRY_H * 3600e3; rank = [2, dueAt]; }
    else { dueAt = new Date(L.started_at).getTime() + (ad.everyDays || 7) * 86400e3; rank = [2, dueAt]; }
    if (dueAt > now) continue;
    if (!best || rank[0] < best.rank[0] || (rank[0] === best.rank[0] && rank[1] < best.rank[1])) best = { id: m.id, rank };
  }
  return best ? best.id : null;
}

regNightJob("media", "新卒媒体の掲載調べ（106媒体）と全リードへの書き込み", () => { const r = mediaRunning();
  return { running: !!r || !!_refreshing, note: `${r ? `いま読んでいる：${r.all.map((x) => `${(MEDIA.find((m) => m.id === x.id) || {}).name || x.id}（${x.n}社）`).join("・")}` : "いま読んでいる媒体はありません"}${_refreshOwed ? "・全リードへの書き込みの続きが次の夜に残っています" : ""}${_nfLast && _nfLast.on && r && r.all.some((x) => x.id === "job-mynavi") ? `・${_nfLast.why}（従業員数の調べとインテントのマイナビ読みは控えています）` : ""}${process.env.MC_MEDIA_OFF === "1" ? "・環境変数 MC_MEDIA_OFF=1 で止めています" : ""}` }; });
let _timer = null;
export function startMediaJob() {
  if (process.env.MC_MEDIA_OFF === "1" || _timer) return;
  const tick = async () => {
    if (!process.env.DATABASE_URL) return;
    // 夜の窓の外では、媒体を読み始めず、全リードへの書き直しもしない（読みかけの媒体は runMedia がページの切れ目で止まる）
    if (!inNight()) return;
    try {
      await ensure();
      // 前の夜に書き切れなかった分（朝に止めた・止めた媒体で読めた会社）を、夜の最初に書く
      if (_refreshOwed && !_runningBy.size) { _lastRefresh = Date.now(); await refreshLeads().catch((e) => console.warn("[mcmedia] 前の夜の続きの書き込みでつまずきました:", e.message)); }
      // 長い読み取りの最中（マイナビが新しい会社を2分に1社ずつ開いている間は、まとめ書きが何時間も起きない）でも、
      //   すでに置いた会社で30分ごとに全リードを書き直す（読み終わりを待たせない）
      if (_runningBy.size && Date.now() - _lastRefresh > 30 * 60e3) { _lastRefresh = Date.now(); await refreshLeads().catch((e) => console.warn("[mcmedia] 途中の書き込みでつまずきました:", e.message)); }
      await P().query(`DELETE FROM mc_media_corpus WHERE seen_at < now() - make_interval(days => $1)`, [PRUNE_DAYS]);
      for (const lane of LANES) {
        if (_runningBy.has(lane)) continue;
        const ids = []; for (const m of MEDIA) { const ad = await adapterOf(m.id); if (ad && ad.kind === "list" && laneOf(ad) === lane) ids.push(m.id); }
        // サーバーが入れ替わって途中で止まった読み取りは「中断」にする（続きの印は残す）。ほかのサーバーがこの列を読んでいる（鍵を持っている）なら触らない
        const c = await P().connect(); let free = false;
        try {
          free = (await c.query(`SELECT pg_try_advisory_lock($1) AS ok`, [lockOf(lane)])).rows[0].ok;
          if (free) { await c.query(`UPDATE mc_media_runs SET status='aborted', finished_at=now() WHERE status='running' AND media = ANY($1::text[])`, [ids]); await c.query(`SELECT pg_advisory_unlock($1)`, [lockOf(lane)]); }
        } finally { c.release(); }
        if (!free) continue;
        const id = await nextDue(lane); if (!id) continue;
        // 列どうしは並べて読む（待たない）。読み終えたら全リードを書き直す
        runMedia(id).then((r) => { if (!r.n) return null; if (r.stopped) { _refreshOwed = true; return null; } return refreshLeads(); }).catch((e) => console.warn("[mcmedia]", id, "の読み直しでつまずきました:", e.message));
      }
    } catch (e) { console.warn("[mcmedia] 媒体の読み直しでつまずきました:", e.message); }
  };
  // 起動直後は他の準備と重ねない。そのあと10分ごとに、空いている列で「次に読む媒体」を1つ始める（同じ列は1つ読み終えるまで次を始めない）
  _timer = setTimeout(() => { tick(); _timer = setInterval(tick, 10 * 60e3); }, 3 * 60e3);   // 待つあいだも印を立てて、二重に始めない
}

// ---- マイナビの一覧の社名の分からない会社の進み（充足率の道具 mochicall_fill_stats の mynaviNames。2026-12-14 福井さん） ----
//   回ごとに：初めの社名の分からない会社の数（start）・開いて社名が分かった数（named）・ページが消えていた数（gone）・終わりの残り（unknown）
export async function mynaviNameStats() {
  await ensure();
  const runs = (await P().query(`SELECT id, started_at, finished_at, status, n, unknown, names FROM mc_media_runs WHERE media = 'job-mynavi' ORDER BY id DESC LIMIT 10`)).rows
    .map((r) => ({ id: r.id, started: r.started_at, finished: r.finished_at, status: r.status, n: r.n, unknown: r.unknown, ...(r.names || {}) }));
  const last = runs.find((r) => r.unknown != null && r.n >= 30000) || null;
  const { myUnknownPct } = await import("./mccuts.js");
  const first = await mynaviNamesFirst().catch((e) => ({ on: false, why: `決められませんでした（${String(e.message || e).slice(0, 80)}）` }));
  return { unknown: last ? last.unknown : null, n: last ? last.n : null, at: last ? last.finished : null, okPct: myUnknownPct(), first, runs,
    note: "unknown＝最後に3万社以上を読めた回の終わりの、社名の分からない会社の数（0 になるか、一覧の okPct ％以下になると「無し」と言い切る）・runs の start＝その回の初めの数・named＝開いて社名が分かった数・gone＝ページが消えていた数・estWrong＝残りのせいで、かけるリストのリードを「無し」と誤るおそれのある件数の見込み（残り × かけるリストの掲載ありのリード ÷ 一覧の社数）・first＝社名読みを優先しているか（on＝従業員数の調べとインテントのマイナビ読みを控えている・limit＝戻す基準の社数）" };
}

// ---- マイナビの社名読みを優先する（2026-12-15 オーナーの決定3） ----
//   マイナビは robots.txt で2分に1回しか開けない。その枠を、社名読み（ここの job-mynavi の回）・従業員数の調べのマイナビの列
//   （mcsize.js mynaviLane）・インテントのマイナビ読み（mcintent.js mediaStep）の3つで分け合っていたので、社名読みは1晩70〜90社しか
//   進まなかった（約1,500社が残っていて、0.5％まで減らすのに約15晩）。社名の分からない会社が残っていると、一覧に載っていないリードも
//   「掲載なし」と言い切れないので、社名読みの回が動いている間はほかの2つを控える（1晩 約250〜290社の見込み）。
//   残りが一覧の myUnknownPct()％（既定0.5％。切り口が「無し」と言い切るのと同じ基準）以下になったら、元の分け合いに自動で戻す。
//   MCCALL_MYNAVI_NAMES_FIRST=0 で優先を外す。新しい自動の処理は足さず、2つの列が次の会社を選ぶ前にこれを見るだけ
//   返す値：on（控えるか）・why（理由の文）・unknown（残り）・total（一覧の社数）・limit（戻す基準の社数）・by（残りをどこから数えたか）
let _nfDb = null;   // いまの回が残りを数える前に使う、最後の回の数（10分覚える）
let _nfLast = null; // 最後に決めた結果（夜の様子の文に DB を読まずに出すため）
export async function mynaviNamesFirst() {
  const done = (x) => { _nfLast = { ...x, at: new Date().toISOString() }; return _nfLast; };
  if (process.env.MCCALL_MYNAVI_NAMES_FIRST === "0") return done({ on: false, why: "環境変数 MCCALL_MYNAVI_NAMES_FIRST=0 で優先を外しています（今までどおり分け合う）" });
  const R = [..._runningBy.values()].find((x) => x.id === "job-mynavi");
  if (!R) return done({ on: false, why: "マイナビの社名読みの回が動いていないので、今までどおり分け合う" });
  const { myUnknownPct } = await import("./mccuts.js");
  const pct = myUnknownPct();
  let unknown = null, total = null, by = "";
  //   いまの回が残りを数え終わっていれば、それを使う（読めた会社 R.n＋残り＝一覧の社数。開いて社名が分かるたびに残りが減る）
  if (R.ctx && R.ctx.unknown != null) { unknown = R.ctx.unknown; total = R.n + R.ctx.unknown; by = "いまの回"; }
  else {
    //   まだ数えていない（サイトマップと前に読んだ会社を読んでいる最初の数分）：最後に3万社以上を読めた回の数を使う
    if (!_nfDb || Date.now() - _nfDb.at > 10 * 60e3) {
      const x = (await P().query(`SELECT n, unknown FROM mc_media_runs WHERE media = 'job-mynavi' AND unknown IS NOT NULL AND n >= 30000 ORDER BY id DESC LIMIT 1`)).rows[0];
      _nfDb = { at: Date.now(), x: x || null };
    }
    if (_nfDb.x) { unknown = _nfDb.x.unknown; total = _nfDb.x.n + _nfDb.x.unknown; by = "前の回"; }
  }
  //   数が無い（初めての回）：社名読みを先にする（残りが分からないうちは戻さない）
  if (unknown == null) return done({ on: true, why: "マイナビの社名読みを先にしています（残りはまだ数えていない）", unknown: null, total: null, limit: null, pct, by: "" });
  const limit = Math.floor((total * pct) / 100);
  if (unknown <= limit) return done({ on: false, why: `社名の分からない会社が ${unknown}社で、一覧の ${pct}％（${limit}社）以下になったので、今までどおり分け合う`, unknown, total, limit, pct, by });
  return done({ on: true, why: `マイナビの社名読みを先にしています（社名の分からない会社 ${unknown}社。一覧の ${pct}％＝${limit}社以下になったら戻す）`, unknown, total, limit, pct, by });
}
//   夜の様子の文に出す（DB を読まない。最後に決めた結果）
export function mynaviNamesFirstLast() { return _nfLast; }

// ---- 画面（管理者）：媒体ごとの読み取りの様子 ----
export async function mediaStatus() {
  await ensure();
  const last = new Map((await P().query(`SELECT DISTINCT ON (media) media, status, started_at, finished_at, n, pages, error, by FROM mc_media_runs ORDER BY media, id DESC`)).rows.map((r) => [r.media, r]));
  const okLast = new Map((await P().query(`SELECT DISTINCT ON (media) media, finished_at, n FROM mc_media_runs WHERE status='ok' ORDER BY media, id DESC`)).rows.map((r) => [r.media, r]));
  const cur = new Map((await P().query(`SELECT media, COUNT(*)::int AS n FROM mc_media_corpus WHERE seen_at > now() - make_interval(days => $1) GROUP BY media`, [WINDOW_DAYS])).rows.map((r) => [r.media, r.n]));
  const media = [];
  for (const m of MEDIA) {
    const ad = await adapterOf(m.id);
    media.push({ ...m, kind: ad ? ad.kind : "missing", how: ad ? (ad.kind === "list" ? ad.how : ad.reason) : "読み取りがまだありません", expect: ad && ad.expect || null,
      everyDays: ad && ad.everyDays || 7, last: last.get(m.id) || null, lastOk: okLast.get(m.id) || null, current: cur.get(m.id) || 0 });
  }
  const leads = (await P().query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE newgrad->>'st' = '有')::int AS yes, COUNT(*) FILTER (WHERE newgrad IS NULL)::int AS unchecked,
    COUNT(*) FILTER (WHERE newgrad->>'note' IS NOT NULL AND newgrad->>'note' NOT LIKE '長期インターン%')::int AS unsure FROM mc_call_leads`)).rows[0];
  const companies = (await P().query(`SELECT COUNT(DISTINCT mkey)::int AS n FROM mc_media_corpus WHERE seen_at > now() - make_interval(days => $1)`, [WINDOW_DAYS])).rows[0].n;
  return { media, leads, companies, running: mediaRunning(), windowDays: WINDOW_DAYS, off: process.env.MC_MEDIA_OFF === "1" };
}

export function registerMcMedia(app, { adminOnly, guard }) {
  app.get("/api/mccall/media", adminOnly(async (req, res) => { res.json({ ok: true, ...(await mediaStatus()) }); }));
  // 今すぐ1つ読む（終わるまで待たずに返す。様子は上の一覧で見る）
  app.post("/api/mccall/media/run", adminOnly(async (req, res) => {
    const id = String((req.body && req.body.id) || "");
    if (!MEDIA.find((m) => m.id === id)) return res.status(400).json({ error: "媒体が見つかりません" });
    const ad = await adapterOf(id); if (!ad || ad.kind !== "list") return res.status(400).json({ error: "この媒体は一覧を読めません" });
    if (_runningBy.has(laneOf(ad))) return res.status(409).json({ error: "いまほかの媒体を読んでいます。終わってからにしてください" });
    if (nightDeny(req, res, "新卒媒体の読み取り")) return;   // 何千ページも読むので、業務時間中は始めない（force=1 で今すぐ・最後まで）
    const allDay = nightForced(req);
    runMedia(id, { by: String(req.user || ""), allDay }).then((r) => { if (!r.n) return null; if (r.stopped) { _refreshOwed = true; return null; } return refreshLeads({ allDay }); }).catch((e) => console.warn("[mcmedia]", id, e.message));
    res.json({ ok: true });
  }));
  app.post("/api/mccall/media/refresh", adminOnly(async (req, res) => { if (nightDeny(req, res, "全リードの新卒媒体の掲載の書き直し")) return; res.json({ ok: true, ...(await refreshLeads({ allDay: nightForced(req) })) }); }));
  // 1社の掲載（リードを開いたときなど）
  app.get("/api/mccall/media/company", guard(async (req, res) => {
    const lead = { company: String(req.query.company || "").slice(0, 120), phone: String(req.query.phone || ""), seg: null, pref: String(req.query.pref || "") };
    res.json({ ok: true, newgrad: await newgradOf(lead) });
  }));
}
