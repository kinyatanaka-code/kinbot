// SHOBO の左の並び「インターン生」（2026-12-25 福井さん）。中は「進捗」と「コンテンツ」の2つ。
//
// 進捗：なぜ作ったか
//   目標・出勤時間・いるはずのコール数とアポ数・いまの数が、Chat・架電画面・レポートに分かれていて、
//   「自分はいま足りているのか」「ほかの人と比べてどうか」がひと目で分からなかった。
//   ・目標＝出勤時間（シフト表・休憩を除く）× 1時間の本数。アポは出勤時間 ÷ アポ1件あたりの時間。朝の目標の Chat（mcgoal.js）と同じ決まり
//   ・目安＝いままでに出勤した時間ぶんの目標。1日の終わりの目標とだけ比べると、朝はだれでも大きく遅れて見えるため
//   ・欠席（出勤管理の印）の日は数えない。ただし、その日に架電の記録があれば出勤とみなす（印の消し忘れで目標が消えないように）
//   ・実績＝取り消していない MOCHICALL の記録（レポート・朝の Chat と同じ数え方）
//   ・インターン生にも全員の数字を見せる（「他人と自分の比較も一目で」との依頼）。メールアドレスは返さない
//
// コンテンツ：Claude の Artifact を毎月のせる場所
//   ・HTML を貼る（どのプランの Artifact でも出せる）か、公開した Artifact の URL を入れる。作れるのは架電の管理者だけ
//   ・貼った HTML は中のプログラムも動くので、kinbot のログインや情報に触れないよう、必ず隔離（CSP の sandbox）して返す。
//     画面の枠（iframe）だけで隔離すると、URL を直に開いたときに隔離が外れるので、サーバーの返事のほうにも付ける
//   ・消しても行は残す（消した印だけ）。押し間違いで1か月分の資料が無くならないように
// AI・有料の API・定期処理は使わない
import { shiftRange, jstDay } from "./mcgoal.js";

const r1 = (x) => Math.round(x * 10) / 10;
const addDay = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const dayStart = (day) => new Date(Date.parse(day + "T00:00:00Z") - 9 * 3600e3);
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
export const isMonth = (s) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(String(s || ""));

// 見る期間（今日・週＝月曜〜日曜・月）
export function rangeOf(per, at) {
  if (per === "month") { const f = at.slice(0, 8) + "01"; return [f, addDay(addDay(f, 31).slice(0, 8) + "01", -1)]; }
  if (per === "week") { const wd = (new Date(at + "T00:00:00Z").getUTCDay() + 6) % 7; const f = addDay(at, -wd); return [f, addDay(f, 6)]; }
  return [at, at];
}
// その日のいままでに働いた時間（休憩を除く）。min＝日本時間の、0時からの分
export function workedHours(shift, min) {
  if (!shift || !(shift.hours > 0)) return 0;
  const p = shift.span; if (!p) return null;   // 始まりの時刻が分からない種類（シフト表に定義が無い）
  let m = Math.min(Math.max(min, p.s), p.e) - p.s;
  if (p.bs != null && min > p.bs) m -= Math.min(min, p.be) - p.bs;
  return Math.min(shift.hours, Math.max(0, m / 60));
}

// 1人ぶんをまとめる。days＝{ 日: {type,hours,span} }、logs＝{ 日: {calls,person,apo} }、absent＝欠席の日の集まり
export function rowOf({ days, logs, absent, rule, today, min }) {
  let plan = 0, due = 0, noSpan = false; const strip = []; let todayShift = null;
  const actual = { calls: 0, person: 0, apo: 0 };
  for (const l of Object.values(logs)) for (const k of Object.keys(actual)) actual[k] += l[k] || 0;
  for (const day of [...new Set([...Object.keys(days), ...Object.keys(logs)])].sort()) {
    const s = days[day] || null, l = logs[day] || null;
    const off = !!s && s.hours > 0 && absent.has(day) && !(l && l.calls > 0);
    const h = s && !off ? s.hours : 0; plan += h;
    let w = 0;
    if (h > 0) { if (day < today) w = h; else if (day === today) { w = workedHours(s, min); if (w == null) { noSpan = true; w = 0; } } }
    due += w;
    strip.push({ d: day, h: r1(h), c: l ? l.calls : 0, a: l ? l.apo : 0, ...(off ? { ab: 1 } : {}) });
    if (day === today || strip.length === 1) todayShift = s ? { type: s.type, span: s.span, hours: r1(h), absent: off } : null;
  }
  const num = (h) => ({ hours: r1(h), calls: Math.round(h * rule.perHour), apo: r1(h / rule.apoHours) });
  return { goal: plan > 0 ? num(plan) : null, due: noSpan ? null : num(due), actual, days: strip, shift: todayShift };
}

export async function progress(P, per, at, now = new Date()) {
  const [from, to] = rangeOf(per, at);
  const today = jstDay(now), j = new Date(now.getTime() + 9 * 3600e3), min = j.getUTCHours() * 60 + j.getUTCMinutes();
  const { people, by, rule, shErr } = await shiftRange(from, to);
  const emails = people.map((p) => p.email);
  // 人×日で1回だけ数える（多くても 8人×31日＝250行ほど）
  const rows = (await P().query(`SELECT lower(caller) AS u, to_char(created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS d,
      count(*)::int AS calls, count(*) FILTER (WHERE reach='person')::int AS person, count(*) FILTER (WHERE outcome='apo')::int AS apo
    FROM mc_call_logs WHERE NOT undone AND created_at >= $1 AND created_at < $2 AND lower(caller) = ANY($3::text[]) GROUP BY 1,2`, [dayStart(from), dayStart(addDay(to, 1)), emails])).rows;
  // 出勤管理の表が無い環境でも進捗は出す（欠席の印が分からないだけ）
  const ab = (await P().query(`SELECT DISTINCT lower(email) AS u, to_char(day,'YYYY-MM-DD') AS d FROM inside_shifts WHERE absent AND day >= $1::date AND day <= $2::date`, [from, to]).catch(() => ({ rows: [] }))).rows;
  const logs = new Map(emails.map((e) => [e, {}])), abs = new Map(emails.map((e) => [e, new Set()]));
  for (const r of rows) logs.get(r.u)[r.d] = { calls: r.calls, person: r.person, apo: r.apo };
  for (const r of ab) if (abs.has(r.u)) abs.get(r.u).add(r.d);
  const all = people.map((p) => ({ email: p.email, name: p.name, ...rowOf({ days: by.get(p.email), logs: logs.get(p.email), absent: abs.get(p.email), rule, today, min }) }));
  const on = all.filter((r) => r.goal || r.actual.calls > 0);
  const off = all.filter((r) => !on.includes(r)).map((r) => ({ email: r.email, name: r.name, why: r.days.some((d) => d.ab) ? "欠席" : r.days.length ? "休み" : "シフトなし" }));
  return { per, from, to, today, min, rule, shErr, rows: on, off };
}

// ---- コンテンツ ----
export const HTML_MAX = 3e6;   // 貼れる HTML の大きさ（画像を中に埋めた Artifact でも入る。サーバーが受け取る上限は 5MB）
// Artifact の URL。公開したものは、ほかの画面に埋め込むための URL も作る（公開していないものは Claude の外では開けないので、別のタブで開く）
export function artifactUrl(v) {
  let u; try { u = new URL(String(v || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.port || !/^(claude\.ai|claude\.site|[a-z0-9-]+\.claude\.site)$/.test(u.hostname)) return null;
  const m = /\/public\/artifacts\/([0-9a-f]{8}-[0-9a-f-]{27})(\/|$)/i.exec(u.pathname);
  return { url: u.href, embed: m ? `https://claude.site/public/artifacts/${m[1]}/embed` : "" };
}
// 画面から来た中身を確かめる。おかしいときは、どうすればよいかの分かる言葉で返す
export function contentOf(b = {}) {
  const one = (v, n) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, n);
  const o = { month: String(b.month || ""), title: one(b.title, 80), note: String(b.note || "").trim().slice(0, 300), open: b.open !== false, kind: b.kind === "url" ? "url" : "html", html: "", url: "" };
  if (!isMonth(o.month)) return { error: "何月のコンテンツかを選んでください" };
  if (!o.title) return { error: "タイトルを入れてください" };
  let html = String(b.html || "").trim();
  if (o.kind === "html") {
    // Claude の「埋め込みコード」を貼ったときは、URL として扱う（枠の中に枠が重ならないように）
    const f = html.length < 2000 && /^<iframe[^>]+src=["']([^"']+)["'][^>]*>\s*(<\/iframe>)?$/i.exec(html); const a = f && artifactUrl(f[1]);
    if (a) { o.kind = "url"; b = { ...b, url: a.url }; }
  }
  if (o.kind === "url") {
    const a = artifactUrl(b.url); if (!a) return { error: "Claude の Artifact の URL（https://claude.ai/… か https://claude.site/…）を入れてください" };
    o.url = a.url; return o;
  }
  const fence = /^```[a-z]*\s*\n([\s\S]*?)\n?```$/i.exec(html); if (fence) html = fence[1].trim();   // コードの囲み（```html）ごと貼っても通す
  if (!html) return { error: "Artifact の HTML を貼るか、ファイルを選んでください" };
  if (html.length > HTML_MAX) return { error: "大きすぎます（3MB まで）。中に入れた画像を小さくするよう、Claude に頼んでください" };
  if (!/<[a-z!][^>]*>/i.test(html) || (!/^</.test(html) && /^\s*(import\s|export\s|const\s|function\s|["']use client["'])/m.test(html.slice(0, 3000))))
    return { error: "HTML ではないようです（React のコードなどはそのままでは出せません）。Claude に「この Artifact を1つの HTML ファイルにして」と頼んで、出てきたものを貼ってください" };
  o.html = html; return o;
}
// 隔離した枠の中ではブラウザの保存（localStorage）に触るとエラーで止まる。Artifact がそこで真っ白にならないよう、その場かぎりの保存に差し替える
const SHIM = `<script>(function(){["localStorage","sessionStorage"].forEach(function(k){try{window[k].length}catch(e){var m={};var s={getItem:function(a){return Object.prototype.hasOwnProperty.call(m,a)?m[a]:null},setItem:function(a,v){m[a]=String(v)},removeItem:function(a){delete m[a]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}};try{Object.defineProperty(window,k,{value:s,configurable:true})}catch(e2){}}})})()</script>`;
export function pageHtml(html, title = "") {
  const t = String(title).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // <header> を <head> と取り違えないよう、タグの名前の終わりまで見る
  if (/<html[\s>]/i.test(html)) return /<head(\s[^>]*)?>/i.test(html) ? html.replace(/<head(\s[^>]*)?>/i, (m) => m + SHIM) : html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head><meta charset="utf-8">${SHIM}</head>`);
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title>${SHIM}</head><body>${html.replace(/^\s*<!doctype[^>]*>/i, "")}</body></html>`;
}
export const VIEW_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads; frame-ancestors 'self'";

let _ready = null;
const ensureTable = (P) => (_ready = _ready || (async () => {
  await P().query(`CREATE TABLE IF NOT EXISTS mc_intern_contents (
    id SERIAL PRIMARY KEY, month TEXT NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'html',
    html TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', open BOOLEAN NOT NULL DEFAULT true,
    created_by TEXT, updated_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), deleted_at TIMESTAMPTZ)`);
  await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_intern_contents ON mc_intern_contents(month, id) WHERE deleted_at IS NULL`);
})().catch((e) => { _ready = null; throw e; }));

export function registerMcIntern(app, { P, guard, adminOnly, isAdmin, me, nameMap }) {
  // 20秒は同じ答えを使い回す（朝の始まりに全員がいっせいに開いても、数えるのは1回で済むように）
  const memo = new Map();
  const cached = (per, at) => {
    const k = per + "|" + rangeOf(per, at)[0], m = memo.get(k);
    if (m && Date.now() - m.at < 20e3) return m.v;
    if (memo.size > 60) memo.clear();
    const v = progress(P, per, at); memo.set(k, { at: Date.now(), v }); v.catch(() => memo.delete(k));
    return v;
  };
  app.get("/api/mccall/intern/progress", guard(async (req, res) => {
    const per = ["day", "week", "month"].includes(req.query.per) ? req.query.per : "day";
    const at = isDay(req.query.at) ? String(req.query.at) : jstDay();
    const v = await cached(per, at), u = me(req);
    const mark = ({ email, ...r }) => ({ ...r, me: email === u });   // ほかの人のメールアドレスは画面に渡さない
    res.json({ ok: true, ...v, rows: v.rows.map(mark), off: v.off.map(mark) });
  }));

  const COLS = `id, month, title, note, kind, url, open, updated_by, created_by, to_char(updated_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day`;
  const outOf = (r, names) => { const { updated_by, created_by, ...o } = r; const a = r.kind === "url" ? artifactUrl(r.url) : null;
    return { ...o, embed: a ? a.embed : "", by: names.get(updated_by || created_by) || "" }; };
  const idOf = (req) => { const n = parseInt(req.params.id, 10); return n > 0 && n < 2 ** 31 ? n : 0; };
  // その月の一覧。インターン生には公開した分だけ
  app.get("/api/mccall/intern/contents", guard(async (req, res) => {
    await ensureTable(P); const adm = !!isAdmin(req), month = isMonth(req.query.month) ? String(req.query.month) : jstDay().slice(0, 7);
    const [items, months, names] = await Promise.all([
      P().query(`SELECT ${COLS} FROM mc_intern_contents WHERE deleted_at IS NULL AND month=$1 AND (open OR $2) ORDER BY id`, [month, adm]),
      P().query(`SELECT month, count(*)::int AS n FROM mc_intern_contents WHERE deleted_at IS NULL AND (open OR $1) GROUP BY month ORDER BY month DESC LIMIT 36`, [adm]), nameMap()]);
    res.json({ ok: true, admin: adm, month, now: jstDay().slice(0, 7), items: items.rows.map((r) => outOf(r, names)), months: months.rows });
  }));
  // 貼った HTML を、隔離した1枚の画面として返す（画面の枠と「大きく開く」の両方で使う）
  app.get("/api/mccall/intern/contents/:id/view", guard(async (req, res) => {
    await ensureTable(P);
    const r = (await P().query(`SELECT title, html, open FROM mc_intern_contents WHERE id=$1 AND kind='html' AND deleted_at IS NULL`, [idOf(req)])).rows[0];
    res.set({ "Content-Security-Policy": VIEW_CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "private, no-store" }).type("html");
    if (!r || (!r.open && !isAdmin(req))) return res.status(404).send(pageHtml("<p style='font-family:sans-serif;padding:24px'>このコンテンツは見つかりません。消されたか、まだ公開されていません。</p>"));
    res.send(pageHtml(r.html, r.title));
  }));
  // 直すときに、元の HTML を読む
  app.get("/api/mccall/intern/contents/:id", adminOnly(async (req, res) => {
    await ensureTable(P);
    const r = (await P().query(`SELECT id, month, title, note, kind, html, url, open FROM mc_intern_contents WHERE id=$1 AND deleted_at IS NULL`, [idOf(req)])).rows[0];
    if (!r) return res.status(404).json({ error: "このコンテンツは見つかりません。一覧を読み直してください" });
    res.json({ ok: true, item: r });
  }));
  app.post("/api/mccall/intern/contents", adminOnly(async (req, res) => {
    await ensureTable(P); const b = req.body || {}, c = contentOf(b); if (c.error) return res.status(400).json({ error: c.error });
    const v = [c.month, c.title, c.note, c.kind, c.html, c.url, c.open, me(req)];
    const r = b.id
      ? await P().query(`UPDATE mc_intern_contents SET month=$1, title=$2, note=$3, kind=$4, html=$5, url=$6, open=$7, updated_by=$8, updated_at=now() WHERE id=$9 AND deleted_at IS NULL RETURNING id`, [...v, parseInt(b.id, 10) || 0])
      : await P().query(`INSERT INTO mc_intern_contents (month,title,note,kind,html,url,open,created_by,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`, v);
    if (!r.rows[0]) return res.status(404).json({ error: "このコンテンツは見つかりません。ほかの人が消したかもしれません" });
    res.json({ ok: true, id: r.rows[0].id, month: c.month });
  }));
  // 消す（印を付けるだけ）・消したのを戻す
  app.post("/api/mccall/intern/contents/:id/del", adminOnly(async (req, res) => {
    await ensureTable(P); const undo = !!(req.body || {}).undo;
    const r = await P().query(`UPDATE mc_intern_contents SET deleted_at=${undo ? "NULL" : "now()"}, updated_by=$2 WHERE id=$1 AND deleted_at IS ${undo ? "NOT NULL" : "NULL"} RETURNING id`, [idOf(req), me(req)]);
    if (!r.rows[0]) return res.status(404).json({ error: "このコンテンツは見つかりません。一覧を読み直してください" });
    res.json({ ok: true });
  }));
}
