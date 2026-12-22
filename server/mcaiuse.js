// SHOBO の「AI利用状況」タブ（2026-12-22 福井さん「SHOBO・MOCHICALL の福井聖側の Gemini API の利用状況を全件把握するタブを」）
//
// なぜ作ったか：
//   いままでの使用量の画面（/ai-usage.html）は kinbot 全体の日ごとの合計で、MOCHICA のキーで何にいくら使ったか・いつ動いたかが追えなかった。
//   ここでは MOCHICA のキーで送った分（gemini_failover.js が機能名の頭に「SHOBO:」を付けて数えている）だけを、
//   ①今月の額と上限 ②機能ごと・日ごと ③動いた記録の一覧（1分ごと） で見せる。
//
// 作りの決まり：
//   ・AI は1回も呼ばない（数えて見せるだけ）。gemini_failover.js・index.js・db.js（みんなで使う作り）は変えない。
//   ・時刻つきの一覧（mc_ai_log）は、1分ごとに「ai_usage の数 − 一覧にもう書いた数」の差を書き足して作る。
//     メモリの数だけで作ると、index.js のほうが先に DB へ移した分や、再起動の前の分が抜ける。差で作れば、合計がいつも ai_usage とそろう。
//   ・額は ai_usage から数える。上限の見張り（shoboGeminiStatus）の数えは、起動のとき DB につながる前に読みに行くため
//     再起動で 0 に戻る（2026-12-22 に本番で確かめた）。食い違いは画面に出して、上限が効いていないことに気づけるようにする。
import { dbPool, aiUsageAdd, aiUsageList } from "./db.js";
import { geminiUsageDrain, shoboGeminiStatus } from "./gemini_failover.js";
import { geminiPrice } from "./doccap.js";   // Google の値段表（田中さんが 2026-12-22 に確かめたもの）。写しを持たず、同じ表を使う
import { jstDay } from "./mcnormalize.js";

const P = () => dbPool();
const PRE = "SHOBO:";
const STOP = "SHOBO:（上限・停止で送らなかった）";

// 数える行：①MOCHICA のキーの分 ②MOCHICA の処理なのに kinbot（DOC）共通のキーで動いた分（請求は DOC 側。見落とさないように別に出す）
//   mcAuditMiddleware は全部の頼みが通る入口なので、名前に mc が付いていても MOCHICA の処理とはみなさない。Claude・Groq は Gemini ではないので外す
const NAME = "(^mc|Mc)[A-Z]";
const SCOPE = `(u.feature LIKE '${PRE}%' OR u.feature ~ '${NAME}' OR (u.via ~ '${NAME}' AND u.via <> 'mcAuditMiddleware')) AND u.model !~ '^(anthropic|groq)'`;
export const isShobo = (r) => String(r.feature || "").startsWith(PRE);

// 機能の一覧。使われていないものも「0回」で出して、AI を使う所を全部見えるようにする。
//   k＝呼んだ関数の名前（gemini_failover.js が呼び出しの道すじから取る）。via＝同じ関数を違う用途で呼ぶときの見分け。sw＝オン・オフ
const on1 = (n) => () => process.env[n] === "1";
const not0 = (...ns) => () => ns.every((n) => process.env[n] !== "0");
export const FEATURES = [
  { k: "analyzeMcCallRecording", area: "MOCHICALL", label: "通話の録音の要約・文字起こし", auto: "3分ごと" },
  { k: "judgeSchedule", area: "MOCHICALL", label: "日程を打診したかの判定", auto: "3分ごと" },
  { k: "askGemini", area: "リスト管理", label: "従業員数・採用人数の読み取り", auto: "夜の窓", sw: not0("MCCALL_SIZE_AI", "MCCALL_SIZE") },
  { k: "askSearch", area: "リスト管理", label: "公式サイトを探す", search: true, auto: "夜の窓", sw: () => process.env.MCCALL_SIZE_AI_SEARCH_RESUME === "1" && process.env.MCCALL_SIZE_AI_SEARCH !== "0" },
  { k: "aiSuggest", area: "リスト管理", label: "通話から空欄を埋める候補", auto: "夜の窓", sw: on1("MCCALL_FILL_AI") },
  { k: "lookupIndustryPick", area: "リスト管理", label: "業種の見立て（検索）", search: true },
  { k: "pick", via: "lookupIndustryPick", area: "リスト管理", label: "業種の見立て（選ぶ）" },
  { k: "enrichCompany", area: "リスト管理", label: "会社の情報を補う", search: true },
  { k: "extractFromText", area: "リスト管理", label: "会社のページの読み取り" },
  { k: "splitPhases", area: "商談", label: "商談の段階分け" },
  { k: "analyzeMeeting", area: "商談", label: "商談の要約" },
  { k: "analyzeDeep", area: "商談", label: "商談の深い分析" },
  { k: "runCustomAnalysis", area: "商談", label: "商談の分析（プロンプト設定）" },
  { k: "generateThanks", area: "商談", label: "お礼メールの下書き" },
  { k: "askBot", area: "共通", label: "AI チャット" },
  { k: "embedOne", area: "共通", label: "社内ナレッジの検索" },
  { k: "askVision", area: "CS管理", label: "採用担当者の顔の切り抜き", sw: on1("MCCS_FACE_AI") },
  //   名前の無い関数から呼ぶので、動いたときは「（不明）」に数えられる。スイッチが見えるように一覧には出す
  { k: "", area: "CS管理", label: "議事録から要望を読む（動くと「（不明）」に数えます）", sw: on1("MCCS_VOICE_AI") },
  { k: "mcCoFromTranscript", area: "商談", label: "文字起こしから会社名を読む" },
];
export function featureOf(feature, via = "") {
  const k = String(feature || "").replace(PRE, "");
  if (feature === STOP) return { area: "共通", label: "上限・停止で送らなかった分" };
  return FEATURES.find((f) => f.k === k && f.via && f.via === via) || FEATURES.find((f) => f.k === k && !f.via) || FEATURES.find((f) => f.k === k) || { area: "そのほか", label: k || "（不明）" };
}

// ───── 金額の目安 ─────
//   jpy  ＝請求の目安。Google の値段表 × トークン数。検索は月5,000回まで無料なので1行ごとには足さず、月ごとに超えた分だけ足す（summarize）
//   watch＝上限の見張り（gemini_failover.js の shoboAddCost）と同じ数え方。設定の値段・検索は1回目から有料とみるので、jpy より大きく出ることがある。
//          上限で止まるかどうかはこちらで決まるため、分けて出す
const num = (v, d) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) && n >= 0 ? n : d; };
export const SEARCH_FREE = 5000;
const priceNow = (env = process.env) => { const x = String(env.SHOBO_GEMINI_PRICE || "0.50,1.00,3.00").split(",").map(Number);
  return { mc: x.length === 3 && x.every((n) => n >= 0) ? x : [0.5, 1, 3], rate: num(env.AI_USD_JPY, 150) || 150, search: num(env.SHOBO_GEMINI_SEARCH_USD, 0.014) }; };
export function costOf(r, pr = priceNow()) {
  const n = (k) => Number(r[k]) || 0, i = n("in_text") + n("in_other"), a = n("in_audio"), o = n("out_tokens") + n("thoughts");
  const yen = (p) => ((i * p[0] + a * p[1] + o * p[2]) / 1e6) * pr.rate, okCalls = Math.max(0, n("calls") - n("errors"));
  //   検索の回数：2026-12-22 からは ai_usage に「実際に検索した回数」（失敗は抜き）が入る。それより前は「頼んだ回数」（失敗も入る）なので、成功した分までにする
  const search = String(r.day) >= "2026-12-22" ? n("search") : Math.min(n("search"), okCalls);
  return { jpy: yen(geminiPrice(r.model, r.day)), search, watch: isShobo(r) ? yen(pr.mc) + Math.min(n("search"), okCalls) * pr.search * pr.rate : 0 };
}

// ───── 集計（純関数。dev/mcaiuse_test.mjs で試す） ─────
const zero = () => ({ calls: 0, errors: 0, search: 0, tokIn: 0, tokAudio: 0, tokOut: 0, searchJpy: 0, jpy: 0, watch: 0 });
function add(o, r, c) {
  const n = (k) => Number(r[k]) || 0;
  o.calls += n("calls"); o.errors += n("errors"); o.search += c.search; o.tokIn += n("in_text") + n("in_other"); o.tokAudio += n("in_audio"); o.tokOut += n("out_tokens") + n("thoughts");
  o.jpy += c.jpy; o.watch += c.watch;
}
export function summarize(rows, { from, to } = {}) {
  const total = zero(), docTotal = zero(), feats = new Map(), days = new Map(), models = new Map(), months = new Map();
  if (from && to) for (let t = Date.parse(from), e = Date.parse(to), i = 0; t <= e && i < 100; t += 86400e3, i++) { const d = new Date(t).toISOString().slice(0, 10); days.set(d, { day: d, ...zero() }); }
  //   値段と機能名は先に控える（1行ごとに読み直すと、90日分でほかの人のクリックを待たせる）
  const pr = priceNow(), names = new Map();
  const nameOf = (r) => { const k = `${r.feature}|${r.via}`; let f = names.get(k); if (!f) names.set(k, (f = featureOf(r.feature, r.via))); return f; };
  for (const r of rows) {
    const c = costOf(r, pr), f = nameOf(r), sh = isShobo(r), id = `${sh ? "m" : "d"}|${f.label}`;
    const o = feats.get(id) || { label: f.label, area: f.area, doc: !sh, keys: new Set(), vias: new Set(), models: new Set(), last: "", ...zero() };
    add(o, r, c); o.keys.add(r.feature); if (r.via) o.vias.add(r.via); o.models.add(r.model); if (r.day > o.last) o.last = r.day; feats.set(id, o);
    if (!sh) { add(docTotal, r, c); continue; }   // DOC のキーの分は、MOCHICA の合計・日ごとに混ぜない（請求先が違うため）
    add(total, r, c); { const mo = String(r.day).slice(0, 7); months.set(mo, (months.get(mo) || 0) + c.search); }
    const d = days.get(r.day) || { day: r.day, ...zero() }; add(d, r, c); days.set(r.day, d);
    const m = models.get(r.model) || { model: r.model, ...zero() }; add(m, r, c); models.set(r.model, m);
  }
  //   無料の枠（月5,000回）を超えた検索の代金。どの機能の分とは分けられないので、合計にだけ足す
  total.searchJpy = [...months.values()].reduce((s, c) => s + Math.max(0, c - SEARCH_FREE), 0) * pr.search * pr.rate; total.jpy += total.searchJpy;
  const list = [...feats.values()].map((o) => ({ ...o, keys: [...o.keys], vias: [...o.vias], models: [...o.models] })).sort((a, b) => b.jpy - a.jpy || b.calls - a.calls);
  for (const o of list) { const f = FEATURES.find((x) => x.label === o.label); if (f) { o.auto = f.auto || ""; if (f.sw) o.on = !!f.sw(); } }
  const seen = new Set(list.map((o) => o.label));
  const unused = FEATURES.filter((f) => !seen.has(f.label)).map((f) => ({ label: f.label, area: f.area, auto: f.auto || "", ...(f.sw ? { on: !!f.sw() } : {}) }));
  return { total, docTotal, features: list.filter((o) => !o.doc), doc: list.filter((o) => o.doc), unused, daily: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)), models: [...models.values()].sort((a, b) => b.jpy - a.jpy) };
}
// 期間：日本時間の日付。はじめは今月。長すぎる期間は断る（92日まで）
export function rangeOf(q = {}, today = jstDay()) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !Number.isNaN(Date.parse(s)) && new Date(Date.parse(s)).toISOString().slice(0, 10) === s;
  if ((q.from && !ok(q.from)) || (q.to && !ok(q.to))) return { error: "日付は 2026-12-01 の形で入れてください" };
  const to = q.to || today, from = q.from || `${to.slice(0, 7)}-01`;
  const n = (Date.parse(to) - Date.parse(from)) / 86400e3 + 1;
  if (n < 1 || n > 92) return { error: "期間は1日から92日までで選んでください" };
  return { from, to };
}

// ───── 1分ごとに書き足す ─────
let _ready = null;
function ensure() {
  if (!_ready) _ready = (async () => {
    await aiUsageList(1);   // もとの表（ai_usage）がまだ無い DB でも読めるように、先に作ってもらう
    await P().query(`CREATE TABLE IF NOT EXISTS mc_ai_log (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), day DATE NOT NULL, feature TEXT NOT NULL, via TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      calls INT NOT NULL DEFAULT 0, in_text BIGINT NOT NULL DEFAULT 0, in_audio BIGINT NOT NULL DEFAULT 0, in_other BIGINT NOT NULL DEFAULT 0, out_tokens BIGINT NOT NULL DEFAULT 0, thoughts BIGINT NOT NULL DEFAULT 0,
      search INT NOT NULL DEFAULT 0, errors INT NOT NULL DEFAULT 0, blocked INT NOT NULL DEFAULT 0, bulk BOOLEAN NOT NULL DEFAULT false)`);
    await P().query(`CREATE INDEX IF NOT EXISTS mc_ai_log_day ON mc_ai_log (day, id)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
const COLS = ["calls", "in_text", "in_audio", "in_other", "out_tokens", "thoughts", "search", "errors"];
// ai_usage と一覧の差を書き足す。デプロイの入れ替わりで2つのサーバーが同時に動いても二重に書かないよう、DB の鍵で1つずつにする
export async function syncLog() {
  await ensure();
  const c = await P().connect();
  try {
    await c.query("BEGIN"); await c.query("SELECT pg_advisory_xact_lock(20261222, 1)");
    //   はじめて動いた日の分は、いつ動いたか分からないので「まとめて」の印を付ける
    const bulk = !(await c.query("SELECT 1 FROM mc_ai_log LIMIT 1")).rows.length;
    const r = await c.query(`INSERT INTO mc_ai_log (day, feature, via, model, ${COLS.join(", ")}, bulk)
      SELECT u.day, u.feature, u.via, u.model, ${COLS.map((k) => `GREATEST(0, u.${k} - COALESCE(l.${k}, 0))`).join(", ")}, $2
      FROM ai_usage u LEFT JOIN (SELECT day, feature, via, model, ${COLS.map((k) => `sum(${k}) AS ${k}`).join(", ")} FROM mc_ai_log WHERE day >= $1::date GROUP BY day, feature, via, model) l
        ON l.day = u.day AND l.feature = u.feature AND l.via = u.via AND l.model = u.model
      WHERE u.day >= $1::date AND ${SCOPE} AND u.calls > COALESCE(l.calls, 0) ORDER BY u.day`, [jstDay(Date.now() - 86400e3), bulk]);
    await c.query("COMMIT"); return r.rowCount || 0;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
let _pend = [], _blocked = null, _busy = null;
async function tickOnce() {
  if (!P()) return 0;   // DB につながる前に取り出すと、数えた分が消えるので待つ
  await ensure();
  _pend.push(...geminiUsageDrain());
  while (_pend.length) { await aiUsageAdd([_pend[0]]); _pend.shift(); }   // 1行ずつ。途中で失敗したら残りは次の回に書く
  const b = shoboGeminiStatus().blocked, d = _blocked == null ? 0 : b >= _blocked ? b - _blocked : b; _blocked = b;
  if (d > 0) await P().query(`INSERT INTO mc_ai_log (day, feature, blocked) VALUES ($1, $2, $3)`, [jstDay(), STOP, d]);
  return syncLog();
}
// 同時に来た頼み（定期の分と、画面を開いた人たち）は1本にまとめる
export function tick() { if (!_busy) _busy = tickOnce().finally(() => { _busy = null; }); return _busy; }
let _timer = null;
export function startAiUse() {
  if (_timer) return; _timer = setInterval(() => tick().catch((e) => console.warn("[AI利用状況] 記録を書けませんでした：", e.message)), 60e3); _timer.unref?.();
}

const DAY = "to_char(u.day, 'YYYY-MM-DD') AS day";
const usage = async (from, to) => (await P().query(`SELECT ${DAY}, u.feature, u.via, u.model, ${COLS.map((k) => `u.${k}`).join(", ")} FROM ai_usage u WHERE u.day BETWEEN $1::date AND $2::date AND ${SCOPE}`, [from, to])).rows;
function logWhere(q, rg) {
  const a = [rg.from, rg.to], w = ["u.day BETWEEN $1::date AND $2::date"];
  if (q.keys) { a.push(String(q.keys).split(",").slice(0, 20)); w.push(`u.feature = ANY($${a.length})`); }
  if (q.err === "1") w.push("(u.errors > 0 OR u.blocked > 0)");
  return { a, w };
}
const logRow = (r) => { const f = featureOf(r.feature, r.via), c = costOf(r); return { id: Number(r.id), at: r.at, day: r.day, label: f.label, area: f.area, doc: !isShobo(r), fn: String(r.feature).replace(PRE, ""), via: r.via, model: r.model, calls: r.calls, errors: r.errors, blocked: r.blocked, search: c.search, tokIn: Number(r.in_text) + Number(r.in_other), tokAudio: Number(r.in_audio), tokOut: Number(r.out_tokens) + Number(r.thoughts), jpy: c.jpy, bulk: r.bulk }; };
const LOGSEL = `SELECT u.id, u.at, ${DAY}, u.feature, u.via, u.model, ${COLS.map((k) => `u.${k}`).join(", ")}, u.blocked, u.bulk FROM mc_ai_log u`;

export function registerMcAiUse(app, { adminOnly, guard, isAdmin }) {
  // 左の並びに出すかどうか（管理者だけ。金額が出るため）
  app.get("/api/mccall/ai-use/me", guard(async (req, res) => res.json({ ok: true, show: !!isAdmin(req) })));
  const need = (fn) => adminOnly(async (req, res) => {
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから開き直してください" });
    const rg = rangeOf(req.query); if (rg.error) return res.status(400).json({ error: rg.error });
    await fn(req, res, rg);
  });
  // GET /api/mccall/ai-use?from=&to=：まとめ
  app.get("/api/mccall/ai-use", need(async (req, res, rg) => {
    await tick();   // 開いた時点までの分を入れてから数える
    const today = jstDay(), m0 = `${today.slice(0, 7)}-01`;
    const [rows, mon, first] = await Promise.all([usage(rg.from, rg.to), usage(m0, today), P().query("SELECT min(at) AS at FROM mc_ai_log WHERE NOT bulk")]);
    const { keyLast4, ...st } = shoboGeminiStatus();   // 鍵の一部も画面には送らない
    const month = summarize(mon).total, d = Number(today.slice(8)), dn = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).getUTCDate();
    res.json({ ok: true, ...rg, today, status: st, month: { ...month, day: d, days: dn, forecast: (month.jpy / d) * dn, searchFree: SEARCH_FREE }, logFrom: first.rows[0]?.at || null, rate: num(process.env.AI_USD_JPY, 150) || 150, ...summarize(rows, rg) });
  }));
  // GET /api/mccall/ai-use/log?from=&to=&keys=&err=1&before=：動いた記録（新しい順に100行ずつ）
  app.get("/api/mccall/ai-use/log", need(async (req, res, rg) => {
    await ensure(); const { a, w } = logWhere(req.query, rg), cnt = [...a], cw = w.join(" AND ");
    const b = parseInt(req.query.before, 10); if (b > 0) { a.push(b); w.push(`u.id < $${a.length}`); }
    const [r, n] = await Promise.all([P().query(`${LOGSEL} WHERE ${w.join(" AND ")} ORDER BY u.id DESC LIMIT 101`, a), b > 0 ? null : P().query(`SELECT count(*)::int AS n, COALESCE(sum(u.calls), 0)::int AS calls FROM mc_ai_log u WHERE ${cw}`, cnt)]);
    res.json({ ok: true, items: r.rows.slice(0, 100).map(logRow), more: r.rows.length > 100, ...(n ? { rows: n.rows[0].n, calls: n.rows[0].calls } : {}) });
  }));
  // GET /api/mccall/ai-use/log.csv：同じ絞り込みで全部（Excel で開けるように BOM つき）
  app.get("/api/mccall/ai-use/log.csv", need(async (req, res, rg) => {
    await ensure(); const { a, w } = logWhere(req.query, rg);
    const rows = (await P().query(`${LOGSEL} WHERE ${w.join(" AND ")} ORDER BY u.id DESC LIMIT 50000`, a)).rows;
    const cell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const out = [["記録した時刻", "日付", "場所", "機能", "関数", "呼んだところ", "モデル", "キー", "回数", "失敗", "送らなかった", "検索", "入力トークン", "音声トークン", "出力トークン", "目安（円・検索の代金は別）"].join(",")];
    for (let i = 0; i < rows.length; i++) {
      const x = logRow(rows[i]);
      out.push([x.bulk ? "（記録を始める前の分）" : new Date(new Date(x.at).getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " "), x.day, x.area, x.label, x.fn, x.via, x.model, x.doc ? "kinbot（DOC）" : "MOCHICA", x.calls, x.errors, x.blocked, x.search, x.tokIn, x.tokAudio, x.tokOut, x.jpy.toFixed(3)].map(cell).join(","));
      if (i % 2000 === 1999) await new Promise((r) => setImmediate(r));   // 行が多いとき、ほかの人のクリックを待たせない
    }
    res.set({ "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="shobo-ai-${rg.from}_${rg.to}.csv"` }).send("\ufeff" + out.join("\r\n"));
  }));
  startAiUse();
}
