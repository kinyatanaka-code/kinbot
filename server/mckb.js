// SHOBO の「MOCHICA ナレッジ」（2026-12-14 福井さん）
// Obsidian の vault（GitHub の非公開リポジトリ shofukui-neo/mochica-market-kb）を読んで、SHOBO の人ならだれでも引けるようにする。
//   ・読むだけ（vault にも SF にも書かない）。顧客名・個人名・連絡先は vault 側に入れない決まり（00_定義/匿名化ルール）
//   ・取り込み：GitHub の tarball を読み取り専用トークン（SHOBO_KB_TOKEN）で取り、メモリ上に索引を作る。SHOBO_KB_TTL_MIN 分（既定10）ごとに裏で取り直す
//   ・ツール：kb_search（探す）／kb_get（1本読む）／kb_neighbors（つながり）。ふつうの新しいツールと同じく、コネクタをつなぎ直すと見える
// 環境変数：SHOBO_KB_TOKEN（必須・Contents 読み取りだけの細かい権限のトークン）／SHOBO_KB_REPO（既定 shofukui-neo/mochica-market-kb）／SHOBO_KB_BRANCH（既定 main）
//           SHOBO_KB_DIR（開発用：GitHub でなく手元のフォルダを読む）
import { gunzipSync } from "node:zlib";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const REPO = () => process.env.SHOBO_KB_REPO || "shofukui-neo/mochica-market-kb";
const BRANCH = () => process.env.SHOBO_KB_BRANCH || "main";
const TTL_MS = () => Math.max(1, Number(process.env.SHOBO_KB_TTL_MIN) || 10) * 60e3;

// ---------- 取り込み ----------
// 索引に入れるのは .md だけ。テンプレ・生データ置き場・Obsidian の設定は入れない
const keep = (p) => /\.md$/i.test(p) && !/^(99_templates|data|\.obsidian|\.git)\//.test(p);

// tar（展開済み）から .md を取り出す。長い日本語のファイル名は pax（x）／GNU（L）／ustar の prefix のどれでも来るので全部読む
export function untarMd(buf) {
  const files = new Map();
  let top = "", off = 0, longName = null, paxPath = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (s, e) => { const x = h.subarray(s, e); const z = x.indexOf(0); return x.subarray(0, z < 0 ? x.length : z).toString("utf8"); };
    let name = str(0, 100);
    const size = parseInt(str(124, 136).trim() || "0", 8) || 0;
    const type = String.fromCharCode(h[156] || 48);
    if (/^ustar/.test(str(257, 263)) && str(345, 500)) name = str(345, 500) + "/" + name;
    off += 512;
    const body = buf.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
    if (type === "L") { longName = body.toString("utf8").replace(/\0+$/, ""); continue; }
    if (type === "x") { const m = [...body.toString("utf8").matchAll(/\d+ path=([^\n]*)\n/g)].pop(); if (m) paxPath = m[1]; continue; }
    if (type === "g") continue;
    const full = (longName || paxPath || name).normalize("NFC"); longName = paxPath = null;
    if (!top) top = full.split("/")[0];
    if (type !== "0") continue;
    const rel = full.split("/").slice(1).join("/");   // 先頭の「owner-repo-sha/」を外す
    if (keep(rel)) files.set(rel, body.toString("utf8"));
  }
  return { files, top };
}

function readDirMd(root) {
  const files = new Map();
  const walk = (d, rel) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n), r = rel ? `${rel}/${n}` : n;
      if (statSync(p).isDirectory()) { if (!/^(\.git|\.obsidian|node_modules)$/.test(n)) walk(p, r); }
      else if (keep(r.normalize("NFC"))) files.set(r.normalize("NFC"), readFileSync(p, "utf8"));
    }
  };
  walk(root, "");
  return files;
}

async function fetchVault() {
  const token = process.env.SHOBO_KB_TOKEN;
  if (!token) throw new Error("ナレッジの読み込み用トークン（SHOBO_KB_TOKEN）が Railway に入っていません。管理者に設定してもらってください");
  if (!/^[\w.-]+\/[\w.-]+$/.test(REPO())) throw new Error("SHOBO_KB_REPO は owner/repo の形で書いてください");
  const r = await fetch(`https://api.github.com/repos/${REPO()}/tarball/${encodeURIComponent(BRANCH())}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "shobo-kb" },
    signal: AbortSignal.timeout(45000),
  });
  if (r.status === 401 || r.status === 403) throw new Error(`GitHub がトークンを受け付けません（${r.status}）。期限切れか、権限（Contents の読み取り）が足りない可能性があります`);
  if (r.status === 404) throw new Error(`GitHub に ${REPO()}（${BRANCH()}）が見えません（404）。トークンがこのリポジトリに届いていないか、名前が違います`);
  if (!r.ok) throw new Error(`GitHub からの取り込みに失敗しました（${r.status}）`);
  return untarMd(gunzipSync(Buffer.from(await r.arrayBuffer())));
}

// ---------- 索引 ----------
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
const unq = (s) => String(s).trim().replace(/^["']|["']$/g, "");

function parseFm(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { fm: {}, body: text };
  const fm = {}; let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([^\s:#-][^:]*):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1].trim(); const v = kv[2].trim();
      if (v === "") fm[key] = [];
      else if (v.startsWith("[") && v.endsWith("]")) fm[key] = v.slice(1, -1).split(",").map(unq).filter(Boolean);
      else fm[key] = unq(v);
    } else if (key && /^\s*-\s+/.test(line)) {
      if (!Array.isArray(fm[key])) fm[key] = [fm[key]].filter(Boolean);
      fm[key].push(unq(line.replace(/^\s*-\s+/, "")));
    }
  }
  return { fm, body: text.slice(m[0].length) };
}

export function buildIndex(files) {
  const notes = [], byPath = new Map(), byStem = new Map(), byAlias = new Map();
  const push = (map, k, v) => { k = k.toLowerCase(); if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  for (const [path, text] of files) {
    const { fm, body } = parseFm(text);
    const stem = path.replace(/^.*\//, "").replace(/\.md$/i, "");
    const h1 = /^#\s+(.+)$/m.exec(body);
    const title = h1 ? h1[1].trim() : stem;
    const aliases = asList(fm.aliases);
    const n = { path, stem, title, fm, body, low: body.toLowerCase(), links: [], back: [],
      meta: [stem, title, ...aliases, ...asList(fm.tags), ...asList(fm["業種"])].join(" ").toLowerCase() };
    notes.push(n); byPath.set(path, n); push(byStem, stem, n);
    for (const a of aliases) push(byAlias, a, n);
  }
  const resolve = (t) => {
    const norm = t.trim().normalize("NFC").replace(/\.md$/i, "");
    if (byPath.has(norm + ".md")) return byPath.get(norm + ".md");
    const stem = norm.split("/").pop(), c = byStem.get(stem.toLowerCase()) || byAlias.get(stem.toLowerCase());
    if (!c) return null;
    return (c.length > 1 && norm.includes("/") && c.find((x) => x.path.endsWith(norm + ".md"))) || c[0];
  };
  for (const n of notes) {
    for (const m of n.body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      const t = resolve(m[1]);
      if (t && t !== n && !n.links.includes(t.path)) { n.links.push(t.path); t.back.push(n.path); }
    }
  }
  const folders = {};
  for (const n of notes) { const f = n.path.includes("/") ? n.path.split("/")[0] : "(直下)"; folders[f] = (folders[f] || 0) + 1; }
  return { notes, byPath, byStem, byAlias, folders };
}

// ---------- キャッシュ（古くなったら裏で取り直す。取り直しに失敗しても前の索引で答える） ----------
let cache = null, loading = null;

async function refresh() {
  try {
    let files, top = "";
    if (process.env.SHOBO_KB_DIR) files = readDirMd(process.env.SHOBO_KB_DIR);
    else ({ files, top } = await fetchVault());
    if (!files.size) throw new Error("vault にノート（.md）が見つかりませんでした");
    cache = { idx: buildIndex(files), at: Date.now(), commit: top.split("-").pop().slice(0, 7), err: "" };
  } catch (e) {
    if (!cache) throw e;
    cache.err = String(e.message || e);   // 前の索引のまま続ける
  }
}

async function ensure(force) {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && !(force && age > 60e3) && age < TTL_MS()) return cache;
  if (!loading) loading = refresh().finally(() => { loading = null; });
  if (cache && !force) { loading.catch(() => {}); return cache; }   // 古いまま先に答えて、裏で取り直す
  await loading;
  return cache;
}

const info = (c) => ({ notes: c.idx.notes.length, loaded_at: new Date(c.at).toISOString(), commit: c.commit || undefined, ...(c.err ? { refresh_error: c.err } : {}) });
const brief = (n) => ({ path: n.path, title: n.title, kind: n.fm.kind || undefined, as_of: n.fm.as_of || undefined });

// ---------- 探す・読む ----------
const terms = (q) => String(q || "").toLowerCase().split(/[\s　,、]+/).filter(Boolean).slice(0, 8);

function scoreNote(n, ts) {
  let total = 0, hit = 0;
  for (const t of ts) {
    let s = 0;
    if (n.meta.includes(t)) s += 10;
    if (n.path.toLowerCase().includes(t)) s += 4;
    let i = n.low.indexOf(t), c = 0;
    while (i >= 0 && c < 5) { c++; i = n.low.indexOf(t, i + t.length); }
    s += c;
    if (s > 0) hit++;
    total += s;
  }
  return { total, hit };
}

function snippet(n, ts) {
  for (const t of ts) {
    const i = n.low.indexOf(t);
    if (i >= 0) return n.body.slice(Math.max(0, i - 60), i + 100).replace(/\s+/g, " ").trim();
  }
  return n.body.slice(0, 120).replace(/\s+/g, " ").trim();
}

function search(idx, a) {
  const ts = terms(a.query);
  const folder = a.folder ? String(a.folder).normalize("NFC") : "", kind = a.kind ? String(a.kind) : "", ind = a.industry ? String(a.industry).toLowerCase() : "";
  const limit = Math.min(30, Math.max(1, parseInt(a.limit, 10) || 10));
  const pool = idx.notes.filter((n) => (!folder || n.path.startsWith(folder)) && (!kind || n.fm.kind === kind) && (!ind || asList(n.fm["業種"]).join(" ").toLowerCase().includes(ind)));
  const scored = pool.map((n) => ({ n, ...scoreNote(n, ts) }));
  let hits = scored.filter((x) => x.hit === ts.length), mode = "all";
  if (!hits.length && ts.length > 1) { hits = scored.filter((x) => x.hit > 0); mode = "any"; }
  hits.sort((x, y) => y.total - x.total || (x.n.path < y.n.path ? -1 : 1));
  return { match: mode, total: hits.length, results: hits.slice(0, limit).map((x) => ({ ...brief(x.n), score: x.total, snippet: snippet(x.n, ts) })) };
}

function find(idx, ref) {
  const r = String(ref || "").trim().normalize("NFC");
  if (!r) return { err: "path か name を指定してください" };
  const low = r.toLowerCase().replace(/\.md$/, "");
  const exact = idx.byPath.get(r) || idx.byPath.get(r + ".md");
  if (exact) return { note: exact };
  const c = idx.byStem.get(low) || idx.byAlias.get(low) || idx.notes.filter((n) => n.title.toLowerCase() === low);
  if (c && c.length === 1) return { note: c[0] };
  const cand = (c && c.length ? c : idx.notes.filter((n) => n.meta.includes(low) || n.path.toLowerCase().includes(low))).slice(0, 8);
  if (cand.length === 1) return { note: cand[0] };
  return cand.length ? { cand: cand.map(brief) } : { err: `「${r}」に当たるノートが見つかりません。kb_search で探してください` };
}

export const KB_TOOLS = [
  { name: "kb_search", description: "MOCHICA ナレッジ（機能・仕様、CS の対応、導入事例、営業・料金、市況、業種ごとの知識、市場データ）をキーワードで探す（読み取り）。空白区切りで複数語を入れると全部入っているノートを優先。query を空にすると、ナレッジの全体像（フォルダごとの件数と入口）を返す。顧客名は入っていない（事例は業種＋規模＋地域）。kind=推計 のものは根拠つきの目安で、顧客に断定として言わない。as_of（時点）も見ること。",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "探す言葉（空白区切りで複数可）。空なら全体像" }, folder: { type: "string", description: "このフォルダの中だけ（例：70_プロダクト知識、30_業種）" }, kind: { type: "string", enum: ["事実", "推計", "社内見解"], description: "ノートの種類で絞る" }, industry: { type: "string", description: "業種で絞る（SF の業種区分の言い方）" }, limit: { type: "number", description: "件数（既定 10・最大 30）" }, refresh: { type: "boolean", description: "GitHub から取り直す（1分に1回まで）" } } } },
  { name: "kb_get", description: "MOCHICA ナレッジのノートを1本読む（読み取り）。本文・frontmatter（種類・時点・出典）・リンク先・リンク元を返す。path（kb_search の結果のもの）か、ノート名・別名で指定。",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "kb_search で返った path、またはノート名" }, max_chars: { type: "number", description: "本文の最大文字数（既定 20000・最大 60000）" } }, required: ["path"] } },
  { name: "kb_neighbors", description: "MOCHICA ナレッジで、あるノートとつながっているノート（リンク先・リンク元）を返す（読み取り）。業種→関連する機能・事例、機能→関連する Q&A、のように関連を辿るときに使う。depth=2 でさらにその先まで。",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "kb_search で返った path、またはノート名" }, depth: { type: "number", description: "1 または 2（既定 1）" }, limit: { type: "number", description: "各階層の最大件数（既定 30・最大 100）" } }, required: ["path"] } },
];

export async function kbCall(name, args) {
  const a = args || {};
  const c = await ensure(name === "kb_search" && !!a.refresh);
  const idx = c.idx;
  if (name === "kb_search") {
    if (!String(a.query || "").trim()) {
      const entry = ["README", "70_プロダクト知識/_取り込みルール", "00_定義/要確認_資料間の食い違い"].map((p) => idx.byPath.get(p + ".md")).filter(Boolean).map(brief);
      return { index: info(c), folders: idx.folders, entry_points: entry, hint: "kb_search に query を入れて探す／kb_get で本文／kb_neighbors でつながり" };
    }
    return { index: info(c), ...search(idx, a) };
  }
  if (name === "kb_get") {
    const f = find(idx, a.path);
    if (f.err) throw new Error(f.err);
    if (f.cand) return { ambiguous: true, candidates: f.cand };
    const n = f.note, max = Math.min(60000, Math.max(1000, parseInt(a.max_chars, 10) || 20000));
    return { ...brief(n), frontmatter: n.fm, body: n.body.length > max ? n.body.slice(0, max) : n.body, truncated: n.body.length > max,
      links: n.links.map((p) => brief(idx.byPath.get(p))), backlinks: n.back.map((p) => brief(idx.byPath.get(p))), index: info(c) };
  }
  if (name === "kb_neighbors") {
    const f = find(idx, a.path);
    if (f.err) throw new Error(f.err);
    if (f.cand) return { ambiguous: true, candidates: f.cand };
    const depth = a.depth === 2 ? 2 : 1, lim = Math.min(100, Math.max(1, parseInt(a.limit, 10) || 30));
    const seen = new Set([f.note.path]), layers = [];
    let front = [f.note];
    for (let d = 1; d <= depth; d++) {
      const next = [], layer = [];
      for (const n of front) {
        for (const [p, dir] of [...n.links.map((p) => [p, "out"]), ...n.back.map((p) => [p, "in"])]) {
          if (seen.has(p)) continue;
          seen.add(p); const m = idx.byPath.get(p); next.push(m);
          layer.push({ ...brief(m), dir, via: n.path === f.note.path ? undefined : n.path });
        }
      }
      layers.push({ depth: d, total: layer.length, notes: layer.slice(0, lim) });
      front = next;
    }
    return { from: brief(f.note), layers, index: info(c) };
  }
  throw new Error(`未対応のツール: ${name}`);
}

// テスト用
export const _t = { parseFm, search, find };
