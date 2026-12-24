// EDINET（金融庁の電子開示）の有価証券報告書から、上場会社などの親会社・子会社・関連会社を読む（2026-12-24 オーナー「EDINET の親子・子会社を使う」）
//
// なぜ作ったか：
//   会社どうしの親子・グループは、これまで社名の形・電話・ドメインで見分けていて、名前の似ていない子会社は分からなかった。
//   有価証券報告書の「関係会社の状況」には、会社が自分で書いた親会社・子会社の名前と住所が載っている。
//
// 何をするか：
//   ・提出された書類の一覧（1日1回ぶんずつ）から有価証券報告書を控え、うちに法人（mc_corp の法人番号）がある提出会社の、いちばん新しい1通だけを読む。
//   ・書類の中の「関係会社の状況」の表から、名称・住所・種類（親会社／子会社／関連会社）を取り出して控える。法人どうしの関係（mc_corp_rel）にするのは、組み立て（mcentity.js）のとき。
//   ・夜の窓の中だけ。管理者が手で動かしたときだけ（自動では回らない）。窓が閉じたら止まり、もう一度動かすと続きから読む。
//   ・API キーは環境変数 EDINET_API_KEY から読む。無ければ何もしない。キーは画面・ログ・DB・エラーの文に出さない。
//   ・API は無料。AI・お金のかかるサービスは使わない。
//
// 置き場所：
//   mc_edinet_doc … 提出会社（法人番号）ごとの、いちばん新しい有価証券報告書と、読んだかどうか
//   mc_edinet_rel … その書類に書かれた関係会社（名称・住所・種類）
//   一覧をどの日まで読んだかは mc_rebuild_check の id=EDINET_CHK_ID
import zlib from "node:zlib";
import { dbPool } from "./db.js";
import { inNight, nightRefuse } from "./mcnight.js";
import { normName, nfkc } from "./mcnorm.js";

const P = () => dbPool();
const CHK = "mc_rebuild_check", EDINET_CHK_ID = 50;
const API = "https://api.edinet-fsa.go.jp/api/v2/";
const UA = "Mozilla/5.0 (compatible; data-reader/1.0)";   // 外のサイトへの名乗りに、社内の名前・プロジェクト名は入れない
const FIRST_DAYS = 400;   // 初めての回にさかのぼる日数（有価証券報告書は年1回なので、1年と少しで全社が1通ずつそろう）
const DAY = 86400e3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const edinetKeyOn = () => !!String(process.env.EDINET_API_KEY || "").trim();
export const EDINET_HOW = "EDINET の API キーがまだありません。金融庁の登録ページ（https://api.edinet-fsa.go.jp/api/auth/index.aspx?mode=1）で無料のキーを作り、Railway の kinbot の環境変数 EDINET_API_KEY に入れてください";

// ---- zip（DB・通信なし） ----
/** zip（Buffer）の中から、名前が want に合うファイルを取り出す。目次（中央ディレクトリ）を読む。 */
export function unzipSome(buf, want, { maxBytes = 60e6 } = {}) {
  let e = -1; for (let i = buf.length - 22; i >= 0 && i > buf.length - 65600; i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("zip の目次が見つかりません");
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16), used = 0; const out = [];
  for (let k = 0; k < n && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString("utf8"); p += 46 + nl + xl + cl;
    if (!want(name)) continue;
    used += size; if (used > maxBytes) throw new Error("zip の中身が大きすぎます");
    const s = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), raw = buf.subarray(s, s + csize);
    out.push({ name, data: method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: maxBytes }) });
  }
  return out;
}

// ---- 「関係会社の状況」を読む（DB・通信なし） ----
const ENT = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (h) => String(h).replace(/<[^>]+>/g, "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, c) => (c[0] === "#" ? String.fromCodePoint(/^#x/i.test(c) ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10)) : ENT[c.toLowerCase()] ?? m));
const linesOf = (h) => String(h).replace(/[\r\n]+/g, "").split(/<br\s*\/?>|<\/(?:p|div|h\d|li)>/i).map((x) => plain(x).replace(/[\s　]+/g, " ").trim()).filter(Boolean);
const SEC_ONLY = /^(?=.*(会社|共同支配))(連結|非|重要な|主要な|特定|持分法|適用|対象|その他|国内|海外|在外|親会社|子会社|関連会社|関係会社|共同支配企業|等|の|及び|または|又は|名称|状況)+$/;
/** 見出しの言葉から種類を決める。sub＝子会社／parent＝親会社／aff＝関連会社（混ざった見出しも、弱い方のこちら） */
function sectionOf(t) {
  // 見出しの言葉だけでできている行に限る（「〇〇子会社一号」のような社名の一部を、見出しと読まない）
  const s = nfkc(t).replace(/[\s()\[\]【】〔〕<>＜＞、,.・:：①-⑳]|注|\d+社?/g, ""); if (!SEC_ONLY.test(s)) return "";
  if (/関連会社|関係会社|共同支配/.test(s)) return /状況|名称/.test(s) ? "" : "aff";
  if (/子会社/.test(s)) return "sub";
  return /親会社/.test(s) ? "parent" : "";
}
/** 本文の HTML から「関係会社の状況」の部分だけを取り出す（XBRL の印。続き〔continuation〕も追う） */
export function affiliateBlock(html) {
  const tagEnd = (from, tag) => { const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi"); re.lastIndex = from; let d = 0, m; while ((m = re.exec(html))) { if (m[2]) continue; d += m[1] ? -1 : 1; if (d === 0) return m.index; } return -1; };
  const m = /<ix:nonNumeric\b[^>]*name="[^"]*:OverviewOfAffiliatedEntitiesTextBlock"[^>]*>/i.exec(html); if (!m) return "";
  let e = tagEnd(m.index, "ix:nonNumeric"), out = html.slice(m.index + m[0].length, e < 0 ? undefined : e), next = (m[0].match(/continuedAt="([^"]+)"/i) || [])[1];
  for (let k = 0; next && k < 50; k++) {
    const at = html.search(new RegExp(`<ix:continuation\\b[^>]*\\bid="${next.replace(/[^\w.-]/g, "")}"`, "i")); if (at < 0) break;
    const open = html.slice(at, html.indexOf(">", at) + 1); e = tagEnd(at, "ix:continuation");
    out += html.slice(at + open.length, e < 0 ? undefined : e); next = (open.match(/continuedAt="([^"]+)"/i) || [])[1];
  }
  return out;
}
/** 「関係会社の状況」の HTML → [{ name, addr, kind }]。会社の形（法人格）の無い名前（「その他35社」など）は取らない */
export function parseAffiliates(block) {
  const out = [], seen = new Set(); let sec = "", nc = -1, ac = -1;
  const parts = String(block || "").split(/(<table\b[\s\S]*?<\/table>)/i);
  for (const part of parts) {
    if (!/^<table\b/i.test(part)) { for (const l of linesOf(part)) sec = sectionOf(l) || sec; continue; }
    const carry = [];   // 縦に結合したセル（rowspan）。下の行の同じ列を埋めて、列の番号がずれないようにする
    for (const tr of part.match(/<tr\b[\s\S]*?<\/tr>/gi) || []) {
      const cells = []; let c = 0;
      const skip = () => { while (carry[c] > 0) { carry[c]--; cells[c] = null; c++; } };
      for (const td of tr.match(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi) || []) {
        skip(); const open = td.slice(0, td.indexOf(">") + 1), span = (k) => Math.min(200, Math.max(1, Number((open.match(new RegExp(`${k}="?(\\d+)`, "i")) || [])[1]) || 1)), rs = span("rowspan"), cs = span("colspan");
        const ls = linesOf(td.slice(open.length));
        for (let k = 0; k < cs; k++) { cells[c] = k ? null : ls; if (rs > 1) carry[c] = rs - 1; c++; }
      }
      skip();
      const texts = cells.map((x) => (x ? x.join("") : "")), flat = texts.map((t) => nfkc(t).replace(/\s/g, ""));
      const h = flat.findIndex((t) => t.length < 20 && /^(会社の?)?名称|^会社名/.test(t));
      if (h >= 0) { nc = h; ac = flat.findIndex((t) => t.length < 20 && /住所|所在地/.test(t)); continue; }
      const filled = texts.filter(Boolean);
      if (filled.length === 1) { const s = sectionOf(filled[0]); if (s) { sec = s; continue; } }
      if (nc < 0 || !cells[nc]) continue;
      const keep = []; for (const l of cells[nc]) { const s = sectionOf(l); if (s) sec = s; else keep.push(l); }
      const name = nfkc(keep.join("")).replace(/[(（]?注[)）]?\s*[\d,、.\s]*(?=$|[(（※*])/g, "").replace(/[※*＊][\d,、\s]*/g, "").replace(/\s+/g, " ").trim();
      if (!sec || !name || name.length > 60 || (name.match(/(株式|有限|合同)会社/g) || []).length > 1) continue;
      const n = normName(name); if (!n.usable || !n.cls) continue;
      const addr = ac >= 0 && cells[ac] ? cells[ac].join("").replace(/\s/g, "").slice(0, 60) : "", k = `${sec}|${n.core}|${n.cls}|${addr}`;
      if (!seen.has(k)) { seen.add(k); out.push({ name, addr, kind: sec }); }
    }
  }
  return out;
}
/** 書類の zip → 関係会社の一覧 */
export function affiliatesOfZip(buf) {
  const files = unzipSome(buf, (n) => /PublicDoc\/[^/]*honbun[^/]*\.htm$/i.test(n)).sort((a, b) => (a.name < b.name ? -1 : 1));
  return parseAffiliates(affiliateBlock(files.map((f) => f.data.toString("utf8")).join("\n")));
}
/** 一覧の1件が「読む書類」か：有価証券報告書（120）・法人番号あり・取り下げでない・XBRL あり */
export const isAnnual = (d) => !!d && d.docTypeCode === "120" && /^\d{13}$/.test(d.JCN || "") && d.withdrawalStatus === "0" && d.xbrlFlag === "1" && d.legalStatus !== "0";

// ---- API ----
export class EdinetStop extends Error {}
export async function ask(path, q, { json = false } = {}) {
  const u = new URL(API + path); for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  u.searchParams.set("Subscription-Key", String(process.env.EDINET_API_KEY || "").trim());
  let r; try { r = await fetch(u, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(90e3) }); }
  catch (e) { throw new Error(`EDINET につながりません（${e && e.name === "TimeoutError" ? "時間切れ" : "通信の失敗"}）`); }   // 元のエラーの文には URL（キー入り）が混ざりうるので、そのまま出さない
  const isJson = /json/i.test(r.headers.get("content-type") || ""), body = isJson ? await r.json().catch(() => ({})) : null;
  const st = Number((body && (body.StatusCode || (body.metadata && body.metadata.status))) || r.status);   // 断られたときも HTTP は 200 で、中身に番号が入って返る
  if (st === 401 || st === 403) throw new EdinetStop("EDINET の API キーが使えません。EDINET_API_KEY の値を確かめてください");
  if (st === 429) throw new EdinetStop("EDINET の回数の上限に当たりました。時間をおいてもう一度動かすと、続きから読みます");
  if (st === 404) return null;
  if (st !== 200) throw new Error(`EDINET が答えません（${st}）`);
  if (json !== isJson) throw new Error("EDINET の返事の形が違います");
  return json ? body : Buffer.from(await r.arrayBuffer());
}

// ---- 表 ----
let _tables = null;
export function ensureEdinetTables() {
  if (!_tables) _tables = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS mc_edinet_doc (jcn TEXT PRIMARY KEY, doc_id TEXT NOT NULL, filer TEXT, submitted TEXT, read_doc TEXT, n INT, err TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_edinet_rel (jcn TEXT NOT NULL, name TEXT NOT NULL, addr TEXT, kind TEXT NOT NULL)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_edinet_rel ON mc_edinet_rel (jcn)`);
    await P().query(`CREATE TABLE IF NOT EXISTS ${CHK} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}
const TODO = `FROM mc_edinet_doc d WHERE d.read_doc IS DISTINCT FROM d.doc_id AND EXISTS (SELECT 1 FROM mc_corp c WHERE c.corp_no = d.jcn AND c.gone_at IS NULL)`;
const _st = { running: false, step: "", note: "", at: null, error: "", calls: 0, read: 0 };
let _stop = false;
export const edinetStop = () => { if (!_st.running) return false; _stop = true; return true; };
/** 様子（キーの有無・一覧を読んだ日・控えた書類・読んだ書類・関係会社の数） */
export async function edinetState() {
  await ensureEdinetTables();
  const r = (await P().query(`SELECT (SELECT count(*) FROM mc_edinet_doc)::int AS docs, (SELECT count(*) FROM mc_edinet_doc WHERE read_doc = doc_id)::int AS read, (SELECT count(*) FROM mc_edinet_rel)::int AS rels, (SELECT result FROM ${CHK} WHERE id = ${EDINET_CHK_ID}) AS last`)).rows[0];
  const todo = (await P().query(`SELECT count(*)::int AS n ${TODO}`).catch(() => ({ rows: [{ n: null }] }))).rows[0].n;
  return { key: edinetKeyOn(), ...(edinetKeyOn() ? {} : { how: EDINET_HOW }), progress: { ..._st }, listedThrough: (r.last && r.last.through) || null, docs: r.docs, read: r.read, todo, relations: r.rels };
}
/** 組み立てに渡す関係会社（無ければ空） */
export async function edinetRels() { await ensureEdinetTables(); return (await P().query(`SELECT jcn, name, addr, kind FROM mc_edinet_rel ORDER BY jcn, name`)).rows; }

/** 一覧 → 書類の順に読む（続きから）。pace＝1回ごとに空ける時間。call は試験で差し替える */
export async function importEdinet({ force = false, now, pace = 1000, maxMs = 5 * 3600e3, call = ask, today = null } = {}) {
  if (!edinetKeyOn()) return { done: false, note: EDINET_HOW };
  if (_st.running) return { done: false, note: "いま動いています" };
  if (!force && !inNight(now)) return { done: false, note: "夜の窓の外なので動きません" };
  const t0 = Date.now(); _stop = false;
  Object.assign(_st, { running: true, step: "書類の一覧を読む", note: "", at: new Date().toISOString(), error: "", calls: 0, read: 0 });
  const go = () => !_stop && Date.now() - t0 < maxMs && (force || inNight(now));
  try {
    await ensureEdinetTables();
    const ymd = (t) => new Date(t).toISOString().slice(0, 10), end = Date.parse(today || ymd(Date.now() + 9 * 3600e3)) - DAY;   // 昨日まで（今日の分はまだ増える）
    const last = (await P().query(`SELECT result FROM ${CHK} WHERE id = ${EDINET_CHK_ID}`)).rows[0];
    let bad = 0; const ask1 = async (...a) => { _st.calls++; try { const r = await call(...a); bad = 0; return r; } catch (e) { if (e instanceof EdinetStop || ++bad >= 3) throw e; _st.error = String(e.message).slice(0, 200); return undefined; } finally { await sleep(pace); } };
    for (let t = last && last.result.through ? Date.parse(last.result.through) + DAY : end - (FIRST_DAYS - 1) * DAY; t <= end && go();) {
      const day = ymd(t), j = await ask1("documents.json", { date: day, type: "2" }, { json: true }); if (j === undefined) continue;   // 失敗した日はもう一度読む（続けて3回だめなら止まる）
      const ds = ((j && j.results) || []).filter(isAnnual);
      for (const d of ds) await P().query(`INSERT INTO mc_edinet_doc (jcn, doc_id, filer, submitted) VALUES ($1,$2,$3,$4) ON CONFLICT (jcn) DO UPDATE SET doc_id = EXCLUDED.doc_id, filer = EXCLUDED.filer, submitted = EXCLUDED.submitted, err = NULL, at = now() WHERE EXCLUDED.submitted > COALESCE(mc_edinet_doc.submitted, '')`,
        [d.JCN, String(d.docID).slice(0, 20), String(d.filerName || "").slice(0, 120), String(d.submitDateTime || day)]);
      await P().query(`INSERT INTO ${CHK} (id, result, made_at) VALUES (${EDINET_CHK_ID}, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`, [JSON.stringify({ through: day })]);
      t += DAY;
    }
    _st.step = "有価証券報告書を読む";
    for (const d of (await P().query(`SELECT d.jcn, d.doc_id ${TODO} ORDER BY (d.err IS NOT NULL), d.submitted DESC`)).rows) {
      if (!go()) break;
      const zip = await ask1(`documents/${encodeURIComponent(d.doc_id)}`, { type: "1" }); if (zip === undefined) { await P().query(`UPDATE mc_edinet_doc SET err = $2, at = now() WHERE jcn = $1`, [d.jcn, _st.error]); continue; }
      let rel = [], err = null; try { rel = zip ? affiliatesOfZip(zip) : []; if (!zip) err = "書類がありません"; } catch (e) { err = String(e.message).slice(0, 200); }
      const c = await P().connect();
      try {
        await c.query("BEGIN"); await c.query(`DELETE FROM mc_edinet_rel WHERE jcn = $1`, [d.jcn]);
        await c.query(`INSERT INTO mc_edinet_rel (jcn, name, addr, kind) SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[])`, [d.jcn, rel.map((x) => x.name), rel.map((x) => x.addr), rel.map((x) => x.kind)]);
        await c.query(`UPDATE mc_edinet_doc SET read_doc = $2, n = $3, err = $4, at = now() WHERE jcn = $1`, [d.jcn, d.doc_id, rel.length, err]); await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
      _st.read++;
    }
    const left = (await P().query(`SELECT count(*)::int AS n ${TODO}`)).rows[0].n, through = (await P().query(`SELECT result->>'through' AS t FROM ${CHK} WHERE id = ${EDINET_CHK_ID}`)).rows[0], done = !left && !!through && through.t === ymd(end);
    _st.step = done ? "完了" : "途中"; _st.note = `EDINET を読みました（呼んだ回数 ${_st.calls}・読んだ書類 ${_st.read}・残り ${left}）${done ? "" : "。もう一度動かすと続きから読みます"}`;
    console.log(`[mcedinet] ${_st.note}`);
    return { done, note: _st.note };
  } catch (e) {
    _st.error = String(e && e.message || e).slice(0, 200); _st.note = `止まりました（${_st.step}）：${_st.error}`; console.warn("[mcedinet]", _st.note);
    return { done: false, note: _st.note };
  } finally { _st.running = false; }
}

/** 管理者の API（自動では回さない。2026-12-24 オーナー：自動化は田中さんの許可がまだ） */
export function registerMcEdinet(app, { adminOnly }) {
  ensureEdinetTables().catch(() => {});
  app.get("/api/mccall/edinet", adminOnly(async (req, res) => { res.json({ ok: true, ...(await edinetState()) }); }));
  app.post("/api/mccall/edinet/import", adminOnly(async (req, res) => {
    if (req.body && req.body.stop) return res.json({ ok: true, stopping: edinetStop() });
    if (!edinetKeyOn()) return res.status(409).json({ error: EDINET_HOW, noKey: true });
    const why = nightRefuse(req, "EDINET の有価証券報告書の読み込み");
    if (why) return res.status(409).json({ error: why, night: true, canForce: true });
    if (_st.running) return res.json({ ok: true, started: false, progress: { ..._st } });
    importEdinet({ force: !inNight() }).catch(() => {});   // 夜の窓の中で始めたものは、窓が閉じたら止まる
    res.json({ ok: true, started: true, note: "裏で読み始めました。読み終わったら check=normalize（fresh=true）で組み立てると、関係に入ります" });
  }));
}
