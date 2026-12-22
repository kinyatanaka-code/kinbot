// kinXs のタスクと Google ToDo（Google Tasks）を両方向でそろえる（2026-12-22 田中さん「kinXsのタスクはGoogleのtodoで連携させたい」）
//
// 決め：
//   ・つなぐのは人ごと。つないだ人の Google ToDo に「kinXs」というリストを1つ作り、そこだけを読み書きする（ほかのリストは触らない）
//   ・kinXs → Google：自分のタスク（次回アクション・手で足したもの・議事録などから作ったもの）を足す・直す・済みにする
//   ・Google → kinXs：済み・期日・題を変えたら kinXs も変える。「kinXs」リストに新しく足したものは kinXs のタスクになる
//   ・Google で消したら、kinXs でも消す（2026-12-22 田中さん「kinXsのタスクも消してほしい」）。Google で元に戻したら、kinXs にも戻す
//     「kinXs」のリストごと消したときと、済みのものを片づけたときは、kinXs のタスクは消さない（リストは作り直す）
//   ・返していないメール・チャットは入れない（自動で出たり消えたりするので、Google 側が落ち着かなくなるため）
//   ・Google から知らせは来ないので、5分ごとと kinXs を開いたときに見に行く。kinXs で変えたときは、すぐ送る
//
// 前にそろえたときの中身（snap）を覚えておき、それと違う側を「変えた側」とみなす。両方で変えていたら Google を優先する。
import { dbPool } from "./db.js";

const API = "https://tasks.googleapis.com/tasks/v1";
export const GTASKS_SCOPE = "https://www.googleapis.com/auth/tasks";
export function gtasksApi(token) {
  return async (method, path, body) => {
    const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    if (r.status === 204) return {};
    const t = await r.text(); let d = {}; try { d = t ? JSON.parse(t) : {}; } catch {}
    if (r.ok) return d;
    const e = new Error(`Google ToDo ${r.status}：${String((d.error && d.error.message) || t).slice(0, 200)}`); e.status = r.status;
    if (r.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(t)) e.serviceDisabled = true;
    else if (r.status === 401 || (r.status === 403 && /insufficient|SCOPE/i.test(t))) e.needScope = true;
    throw e;
  };
}

let _ready = null;
function ensure() {
  const pool = dbPool(); if (!pool) return Promise.reject(new Error("データベースにつながっていません"));
  if (!_ready) _ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS kx_gtasks_users (owner TEXT PRIMARY KEY, active BOOLEAN NOT NULL DEFAULT false, list_id TEXT, seen_at TIMESTAMPTZ, last_at TIMESTAMPTZ, last_error TEXT, err_kind TEXT, updated_at TIMESTAMPTZ DEFAULT now())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS kx_gtasks (owner TEXT NOT NULL, key TEXT NOT NULL, gid TEXT NOT NULL, title TEXT, due TEXT, done BOOLEAN NOT NULL DEFAULT false, off BOOLEAN NOT NULL DEFAULT false, held_at TIMESTAMPTZ, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (owner, key))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ix_kx_gtasks_gid ON kx_gtasks (owner, gid)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
const lc = (s) => String(s || "").toLowerCase();
export async function gtUser(owner) { await ensure(); return (await dbPool().query(`SELECT * FROM kx_gtasks_users WHERE owner = $1`, [lc(owner)])).rows[0] || null; }
export async function gtActive() { await ensure(); return (await dbPool().query(`SELECT owner FROM kx_gtasks_users WHERE active AND COALESCE(err_kind,'') <> 'scope'`)).rows.map((r) => r.owner); }
export async function gtSet(owner, p) {
  await ensure(); const ks = Object.keys(p);
  await dbPool().query(`INSERT INTO kx_gtasks_users (owner, ${ks.join(", ")}) VALUES ($1, ${ks.map((_, i) => `$${i + 2}`).join(", ")}) ON CONFLICT (owner) DO UPDATE SET ${ks.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now()`, [lc(owner), ...ks.map((k) => p[k])]);
}

// 題は「【会社名】内容」。Google の側で直して戻ってきたときは、会社名の部分を外して中身だけにする
export const gTitle = (t) => `${t.account ? `【${t.account}】` : ""}${String(t.title || "").replace(/\s+/g, " ").trim()}`.slice(0, 900);
export const bareTitle = (title, account) => { const p = account ? `【${account}】` : ""; const s = String(title || "").trim(); return (p && s.startsWith(p) ? s.slice(p.length) : s).trim(); };
const gDue = (d) => (d ? `${String(d).slice(0, 10)}T00:00:00.000Z` : null);
const ymd = (d) => (d ? String(d).slice(0, 10) : "");
const HOLD = 3 * 60 * 1000;   // Google の変更を kinXs に入れた直後は、kinXs の一覧の控えがまだ古いことがあるので、その間は送り返さない

// 1人分をそろえる。k（kinXs 側の口）：load()＝今の自分のタスク［{key,title,account,accountId,due,status,note,link,dups}］／fate(key)＝一覧から消えた理由 done・gone／done・del・due・title(t, v)／add({title,due,note,company})→{key}
const _busy = new Map();
export function gtSync(owner, api, k) {
  const o = lc(owner); if (_busy.has(o)) return _busy.get(o);
  const p = run(o, api, k).finally(() => _busy.delete(o)); _busy.set(o, p); return p;
}
async function run(owner, api, k) {
  await ensure(); const pool = dbPool(); const q = (s, v) => pool.query(s, v).then((r) => r.rows);
  const out = { pushed: 0, updated: 0, closed: 0, fromGoogle: 0, added: 0 };
  let u = await gtUser(owner); if (!u || !u.active) return { ...out, off: true };
  const startedAt = new Date();
  // ① 「kinXs」のリスト（消されていたら作り直す）
  let listId = u.list_id;
  if (listId) { try { await api("GET", `/users/@me/lists/${encodeURIComponent(listId)}`); } catch (e) { if (e.status !== 404) throw e; listId = null; } }
  if (!listId) {
    const all = (await api("GET", `/users/@me/lists?maxResults=100`)).items || [];
    const hit = u.list_id ? null : all.find((l) => l.title === "kinXs");   // 前につないだときのリストがあれば使う
    listId = (hit || (await api("POST", `/users/@me/lists`, { title: "kinXs" }))).id;
    if (!hit) await q(`DELETE FROM kx_gtasks WHERE owner = $1 AND NOT off`, [owner]);
    await gtSet(owner, { list_id: listId, seen_at: null }); u = { ...u, list_id: listId, seen_at: null };
  }
  const base = `/lists/${encodeURIComponent(listId)}/tasks`;
  // ② Google で変わったもの（前に見たときから。時計のずれを見て2分前から）
  const since = u.seen_at ? `&updatedMin=${encodeURIComponent(new Date(new Date(u.seen_at).getTime() - 120000).toISOString())}` : "";
  const ch = []; let page = "";
  do { const d = await api("GET", `${base}?maxResults=100&showCompleted=true&showHidden=true&showDeleted=true${since}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`); ch.push(...(d.items || [])); page = d.nextPageToken || ""; } while (page && ch.length < 5000);
  let rows = await q(`SELECT * FROM kx_gtasks WHERE owner = $1`, [owner]);
  let tasks = await k.load(); let byKey = new Map(tasks.map((t) => [t.key, t]));
  const byGid = () => new Map(rows.map((r) => [r.gid, r]));
  const save = async (r) => { await q(`INSERT INTO kx_gtasks (owner, key, gid, title, due, done, off, held_at, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()) ON CONFLICT (owner, key) DO UPDATE SET gid=$3, title=$4, due=$5, done=$6, off=$7, held_at=$8, at=now()`, [owner, r.key, r.gid, r.title || "", r.due || "", !!r.done, !!r.off, r.held_at || null]); const i = rows.findIndex((x) => x.key === r.key); if (i >= 0) rows[i] = r; else rows.push(r); };
  let gm = byGid(); let bad = "";
  // 会社名つきの題（【会社名】内容）を分ける
  const cut = (s) => { const m = String(s).match(/^【([^】]+)】\s*(.+)$/); return { title: m ? m[2] : s, company: m ? m[1] : "" }; };
  for (const g of ch) { try {
    const done = g.status === "completed", due = ymd(g.due), title = String(g.title || "").trim(); const r = gm.get(g.id);
    if (r) {
      const t = byKey.get(r.key); const now = new Date();
      if (g.deleted) { if (!r.done && !r.off) { if (t && t.status !== "完了") { await k.del(t); out.fromGoogle++; } await save({ ...r, off: true, held_at: now }); } continue; }
      if (r.off) {   // Google で消したものを、元に戻した
        if (done) continue;
        const n = await k.add({ ...cut(title), due, reopen: r.key }); await q(`DELETE FROM kx_gtasks WHERE owner=$1 AND key=$2`, [owner, r.key]); rows = rows.filter((x) => x.key !== r.key);
        await save({ key: n.key, gid: g.id, title, due, done: false, held_at: now }); out.fromGoogle++; continue;
      }
      if (done && !r.done) { if (t && t.status !== "完了") { await k.done(t); out.fromGoogle++; } await save({ ...r, done: true, held_at: now }); continue; }
      if (!done && r.done) {   // Google で「済み」を外した：kinXs では新しいタスクとして戻す（次回アクションは、もう次のものに変わっていることがあるため）
        const n = await k.add({ ...cut(title), due, reopen: r.key }); await q(`DELETE FROM kx_gtasks WHERE owner=$1 AND key=$2`, [owner, r.key]); rows = rows.filter((x) => x.key !== r.key);
        await save({ key: n.key, gid: g.id, title, due, done: false, held_at: now }); out.fromGoogle++; continue;
      }
      if (done || !t) continue;
      const x = { ...r }; let c = false;
      if (due !== (r.due || "")) { await k.due(t, due); x.due = due; c = true; }
      if (title && title !== r.title) { await k.title(t, bareTitle(title, t.account)); x.title = title; c = true; }
      if (c) { await save({ ...x, held_at: now }); out.fromGoogle++; }
      continue;
    }
    if (g.deleted || done || !title || g.parent) continue;
    // 送った直後に止まって、対応づけが残らなかったもの（説明の印で見分ける）は、二重に取り込まずにつなぎ直す
    const mark0 = (String(g.notes || "").match(/kinXs#(\S+)/) || [])[1]; const mark = mark0 ? decodeURIComponent(mark0) : "";
    if (mark) { const row = rows.find((y) => y.key === mark); if (!row) await save({ key: mark, gid: g.id, title, due, done: false }); else if (row.gid !== g.id) await api("DELETE", `${base}/${g.id}`).catch(() => {}); continue; }
    const n = await k.add({ ...cut(title), due, note: String(g.notes || "").slice(0, 900) });
    await save({ key: n.key, gid: g.id, title, due, done: false, held_at: new Date() }); out.added++;
  } catch (e) { bad = String(e.message || e).slice(0, 200); console.warn(`[kinxs-gtasks] ${owner} 「${String(g.title || "").slice(0, 40)}」を kinXs に入れられません:`, bad); } }   // 1件つまずいても、ほかは進める
  // ③ kinXs の今のタスクを Google へ
  if (out.fromGoogle || out.added) { tasks = await k.load(); byKey = new Map(tasks.map((t) => [t.key, t])); }
  const rowOf = new Map(rows.map((r) => [r.key, r])); const used = new Set(); const held = (r) => r.held_at && Date.now() - new Date(r.held_at).getTime() < HOLD;
  for (const t of tasks) {
    if (t.status === "完了") continue;
    let r = rowOf.get(t.key);
    if (!r) for (const d of t.dups || []) { const y = rowOf.get(d.key); if (y && !byKey.has(d.key) && !used.has(y.key)) { await q(`DELETE FROM kx_gtasks WHERE owner=$1 AND key=$2`, [owner, y.key]); rows = rows.filter((x) => x.key !== y.key); rowOf.delete(y.key); r = { ...y, key: t.key }; await save(r); rowOf.set(t.key, r); break; } }   // 同じ内容をまとめたとき、代表が入れ替わっただけなら同じものとして続ける
    used.add(t.key); if (r && held(r)) continue;
    if (r && r.off) r = null;   // 前のは Google で消えている。kinXs に出ているのは、そのあと新しく入った（戻した）もの
    const title = gTitle(t), due = ymd(t.due); if (!title) continue;
    if (r && !r.done && t.renewed && t.renewed(r.title)) { await api("PATCH", `${base}/${r.gid}`, { status: "completed" }).catch((e) => { if (e.status !== 404) throw e; }); out.closed++; r = null; }   // 次回アクションが別の内容に変わった：前のは済みにして、新しく足す
    if (!r || r.done) {
      const g = await api("POST", base, { title, ...(due ? { due: gDue(due) } : {}), notes: [t.note, t.link, `kinXs#${encodeURIComponent(t.key)}`].filter(Boolean).join("\n").slice(0, 4000) });
      await save({ key: t.key, gid: g.id, title, due, done: false }); out.pushed++; continue;
    }
    if (title !== r.title || due !== (r.due || "")) {
      try { await api("PATCH", `${base}/${r.gid}`, { title, due: gDue(due) }); await save({ ...r, title, due, held_at: null }); out.updated++; }
      catch (e) { if (e.status !== 404) throw e; await save({ ...r, off: true, held_at: null }); }
    }
  }
  // ④ kinXs の一覧から消えたもの：済みなら Google も済み、消した・ほかの人に移したなら Google から外す
  for (const r of rows.slice()) {
    if (used.has(r.key) || r.done || r.off || held(r)) continue;
    const f = byKey.has(r.key) ? "done" : await k.fate(r.key);
    if (f === "keep") continue;
    try { if (f === "done") await api("PATCH", `${base}/${r.gid}`, { status: "completed" }); else await api("DELETE", `${base}/${r.gid}`); } catch (e) { if (e.status !== 404) throw e; }
    if (f === "done") await save({ ...r, done: true, held_at: null }); else await q(`DELETE FROM kx_gtasks WHERE owner=$1 AND key=$2`, [owner, r.key]);
    out.closed++;
  }
  //   入れられなかったものがあれば、見た時刻を進めない（次のときにもう一度読む）
  await gtSet(owner, { ...(bad ? {} : { seen_at: startedAt }), last_at: new Date(), last_error: bad || null, err_kind: bad ? "part" : null });
  return out;
}
