// 国税庁の法人番号の全件データを取り込む（2026-12-14 オーナー「法人番号で同定する」）
//
// なぜ作ったか：
//   会社名だけで同じ会社かを決めると、同じ名前の別の会社（同名他社）をまとめたり、書き方の違う同じ会社を分けたりする。
//   国の法人番号（13けた）は1法人に1つなので、正規化した社名＋都道府県・市区町村で突き合わせて番号を付ければ、法人を1つに決められる。
//
// 何をするか：
//   ・国税庁の法人番号公表サイトの「全件データ（CSV・Unicode・全国）」（無料・登録も鍵も要らない。月末に作り直される zip 約260MB）を、
//     夜の窓（21:00〜翌7:00）に読む（いまは管理者が手で動かす。週1回の自動は MCCALL_HOUJIN_AUTO=1 のときだけ）。zip はディスクに置かず、流しながら解いて1行ずつ読む（メモリをほとんど使わない）。
//   ・全国の約560万法人のうち、うちのリスト管理の行（mochica_bales_rows）の社名と同じ形（mcnorm.js の normName の full）か、
//     カタカナだけの社名とふりがなが合う法人を集め、そのうち、うちの行に付く法人と、しぼり切れない候補だけを mc_houjin に置く（narrowHoujin。DB を大きくしないため）。
//   ・表に無い社名を「見つからない」「全国で1つ」と読み違えないよう、突き合わせた組の印を mc_houjin_seen に残す（取り込みのあとに来た社名は、次の取り込みまで決めない）。
//   ・取り込んだ回の様子（ファイルの日付・読んだ数・置いた数）は mc_rebuild_check の id=4 に置く。
//   ・AI・お金のかかるサービスは使わない。
//
// 置き場所（法人番号のデータはここだけ。ほかの表に写さない）：
//   mc_houjin … 法人番号・登記の名前・法人種別・所在地（都道府県・市区町村・番地・郵便番号）・閉鎖の日と理由・承継先の法人番号・ふりがな・比べる形（nkey・kkey）
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { dbPool } from "./db.js";
import { inNight, nightRefuse, onNightTick, regNightJob, nightKey } from "./mcnight.js";
import { normName, normPhone, normAddress, sameCity, houjinKey, foldText, NORM_VERSION } from "./mcnorm.js";
import { rowSkipKind } from "./mcrebuild.js";

const P = () => dbPool();
const T = "mc_houjin", NEXT = "mc_houjin_next", SEEN = "mc_houjin_seen", CHK = "mc_rebuild_check";
const PAGE = "https://www.houjin-bangou.nta.go.jp/download/zenken/index.html";
const UA = "Mozilla/5.0 (compatible; data-reader/1.0)";   // 外のサイトへの名乗りに、社内の名前・プロジェクト名は入れない
const EVERY_DAYS = Number(process.env.MCCALL_HOUJIN_DAYS || 7);   // 何日ごとに読み直すか（全件データは月末に作り直され、毎日の差分もある）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 国税庁の CSV の列（全件データ・Unicode。0 から数える）
export const COL = { no: 1, process: 2, update: 4, name: 6, kind: 8, pref: 9, city: 10, street: 11, post: 15, closeDate: 18, closeCause: 19, successor: 20, kana: 28, hidden: 29 };
export const KIND_LABEL = { 101: "国の機関", 201: "地方公共団体", 301: "株式会社", 302: "有限会社", 303: "合名会社", 304: "合資会社", 305: "合同会社", 399: "その他の設立登記法人", 401: "外国会社等", 499: "その他" };
export const CLOSE_LABEL = { "01": "清算の結了等", "11": "合併による解散等", "21": "登記官による閉鎖", "31": "その他の清算の結了等" };

/** CSV の1行を読む（"…" の中のカンマ・"" を扱う。改行を含む値は全件データには無い） */
export function parseCsvLine(line) {
  const out = []; let i = 0; const n = line.length;
  while (i <= n) {
    if (line[i] === '"') {
      let v = ""; i++;
      for (;;) { const j = line.indexOf('"', i); if (j < 0) { v += line.slice(i); i = n + 1; break; } v += line.slice(i, j); if (line[j + 1] === '"') { v += '"'; i = j + 2; } else { i = j + 1; break; } }
      out.push(v); if (line[i] === ",") i++; else i = n + 1;
    } else {
      const j = line.indexOf(",", i); if (j < 0) { out.push(line.slice(i).replace(/\r$/, "")); break; } out.push(line.slice(i, j)); i = j + 1;
      if (i === n) { out.push(""); break; }
    }
  }
  return out;
}
/** CSV の1行 → 置く形。読めない行は null */
export function recOf(f) {
  const no = f[COL.no] || ""; if (!/^\d{13}$/.test(no)) return null;
  const name = f[COL.name] || ""; const hk = houjinKey(name);
  return { no, name, kind: f[COL.kind] || "", pref: f[COL.pref] || "", city: f[COL.city] || "", street: (f[COL.street] || "").slice(0, 120), post: f[COL.post] || "",
    closeDate: f[COL.closeDate] || "", closeCause: f[COL.closeCause] || "", successor: /^\d{13}$/.test(f[COL.successor] || "") ? f[COL.successor] : "",
    kana: f[COL.kana] || "", update: f[COL.update] || "", hidden: f[COL.hidden] === "1", nkey: hk.full, cls: hk.cls, kkey: f[COL.kana] ? "k:" + foldText(f[COL.kana]) : "" };
}

/**
 * zip（最初の1つのファイルだけ）を流しながら解いて、1行ずつ返す。zip の中の2つ目（電子署名 .asc）は読まない。
 * src は Node の Readable（バイト）。中のファイル名は info.name に入る
 */
export async function* zipFirstEntryLines(src, info = {}) {
  const inflate = zlib.createInflateRaw();
  let head = Buffer.alloc(0), started = false, ended = false, error = null;
  inflate.on("end", () => { ended = true; });
  inflate.on("error", (e) => { error = e; });
  const feed = (async () => {
    try {
      for await (const ch of src) {
        if (ended || error) break;
        let data = ch;
        if (!started) {
          head = Buffer.concat([head, ch]); if (head.length < 30) continue;
          if (head.readUInt32LE(0) !== 0x04034b50) throw new Error("zip ではありません（先頭の印が違う）");
          const method = head.readUInt16LE(8), nl = head.readUInt16LE(26), el = head.readUInt16LE(28);
          if (method !== 8) throw new Error(`zip の圧縮の形が deflate ではありません（${method}）`);
          if (head.length < 30 + nl + el) continue;
          info.name = head.subarray(30, 30 + nl).toString("utf8");
          data = head.subarray(30 + nl + el); started = true; head = null;
        }
        if (!inflate.write(data)) await new Promise((r) => { const done = () => { inflate.off("drain", done); inflate.off("end", done); inflate.off("error", done); r(); }; inflate.on("drain", done); inflate.on("end", done); inflate.on("error", done); });
      }
      if (!ended && !error) inflate.end();
    } catch (e) { error = error || e; inflate.destroy(e); }
    finally { if (typeof src.destroy === "function") src.destroy(); }
  })();
  const dec = new StringDecoder("utf8"); let rest = "";
  try {
    for await (const out of inflate) {
      const parts = (rest + dec.write(out)).split("\n"); rest = parts.pop();
      for (const p of parts) if (p) yield p;
    }
  } catch (e) { if (!ended) throw error || e; }
  rest += dec.end(); if (rest) yield rest;
  await feed;
  if (error && !ended) throw error;
}

// ---- 国税庁のページからダウンロードする ----
const cookiesOf = (res) => {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : String(res.headers.get("set-cookie") || "").split(/,(?=\s*[A-Za-z0-9_-]+=)/);
  return list.map((c) => c.split(";")[0].trim()).filter(Boolean);
};
/** ダウンロードのページを読み、CSV（Unicode）の「全国」のファイル番号と、送り返す印（token・クッキー）を取る */
export function pickZenkoku(html) {
  const tok = (html.match(/name="([^"]*CNSFWTokenProcessor\.request\.token)"\s+value="([^"]+)"/) || []);
  const at = html.indexOf('id="csv-unicode"'); if (at < 0) return null;
  const end = html.indexOf('id="xml-unicode"', at);
  const sec = html.slice(at, end > at ? end : undefined);
  const m = sec.match(/doDownload\((\d+)\)/);   // その節の最初のファイルが「全国」
  return m && tok[1] ? { fileNo: m[1], tokenName: tok[1], token: tok[2] } : null;
}
export async function openZenkoku({ timeoutMs = 20 * 60e3 } = {}) {
  const r1 = await fetch(PAGE, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30e3) });
  if (!r1.ok) throw new Error(`国税庁のページを読めません（${r1.status}）`);
  const html = await r1.text();
  const pick = pickZenkoku(html); if (!pick) throw new Error("国税庁のページの形が変わったようです（全国の CSV が見つかりません）");
  const body = new URLSearchParams({ [pick.tokenName]: pick.token, event: "download", selDlFileNo: pick.fileNo });
  const res = await fetch(PAGE, { method: "POST", body, headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded", referer: PAGE, cookie: cookiesOf(r1).join("; ") }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) throw new Error(`全件データを読めません（${res.status}）`);
  const cd = res.headers.get("content-disposition") || ""; const fm = cd.match(/filename\*?=(?:utf-8'[^']*')?"?([^";]+)/i);
  if (/text\/html/.test(res.headers.get("content-type") || "")) throw new Error("全件データの代わりにページが返りました（印の期限切れかもしれません）");
  return { stream: Readable.fromWeb(res.body), file: fm ? decodeURIComponent(fm[1]) : "", fileNo: pick.fileNo, size: Number(res.headers.get("content-length") || 0) };
}

// ---- 表 ----
let _tables = null;
export function ensureHoujinTables() {
  if (!_tables) _tables = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS ${T} (no TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, pref TEXT, city TEXT, street TEXT, post TEXT,
      close_date TEXT, close_cause TEXT, successor TEXT, kana TEXT, nkey TEXT NOT NULL, cls TEXT, kkey TEXT, upd TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_houjin_nkey ON ${T} (nkey)`);
    await P().query(`CREATE TABLE IF NOT EXISTS ${SEEN} (id INT PRIMARY KEY, n INT, keys BYTEA, at TIMESTAMPTZ DEFAULT now())`);   // 取り込みのときに突き合わせた組の印（1行に6バイトずつ並べる）
    await P().query(`CREATE TABLE IF NOT EXISTS ${CHK} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}

/** 突き合わせる組（lookupsOf）から、いったん取っておく法人の鍵（比べる形）を作る：full・core・カタカナだけの社名はふりがなの鍵 */
export function wantedKeys(looks) {
  const want = new Set();
  for (const { n } of looks.values()) {
    want.add(n.full); want.add(n.core);
    if (/^[ァ-ヶー]+$/.test(n.core)) want.add("k:" + n.core);
  }
  return want;
}

// ---- 突き合わせと、表のしぼり込み（DB・通信なし） ----
/**
 * 法人番号の候補から1つに決める（DB なし）。n＝normName、a＝normAddress、p＝normPhone。idx＝{ byKey: Map(nkey→[法人]), byKana: Map(kkey→[法人]) }
 *   idx.seen（取り込みのときに突き合わせた組。loadSeen）があって、そこに無い組は { st: "new" }：表は候補だけにしぼってあるので、取り込みのあとに来た社名を「全国で1つ」と読み違えないように、次の取り込みまで決めない
 *   keep＝答えを決めるのに要る法人（表をしぼるときに残すもの。narrowHoujin）
 * 返り値 { st: "ok"（決まった）| "many"（候補が複数）| "none"（見つからない）| "far"（1つだけ見つかったが所在地が合わない・法人格が書かれていない）, h, how, n（候補の数）, prefs }
 */
export function matchHoujin(n, a, p, idx) {
  if (!n || !n.usable) return { st: "none" };
  if (idx.seen && !idx.seen.has(lookKey(n, a, p))) return { st: "new" };
  let cands = idx.byKey.get(n.full) || [], via = "";
  if (!cands.length && n.core !== n.full) cands = idx.byKey.get(n.core) || [];
  if (!cands.length && /^[ァ-ヶ]+$/.test(n.core)) { cands = idx.byKana.get("k:" + n.core) || []; via = "（ふりがな）"; }
  if (!cands.length) return { st: "none" };
  let clsNote = "";
  if (n.cls) { const same = cands.filter((h) => !h.cls || h.cls === n.cls); if (same.length) cands = same; else clsNote = "（法人格が違う）"; }
  const open = cands.filter((h) => !h.closeDate); if (open.length) cands = open;
  const ok = (h, how, keep) => ({ st: "ok", h, how: how + via + clsNote, n: cands.length, keep });
  const prefs = a.pref ? [a.pref] : p && p.kind === "fixed" ? p.prefs : [];
  const byAddr = !!a.pref;
  if (prefs.length) {
    const inP = cands.filter((h) => prefs.includes(h.pref));
    if (inP.length === 1) return ok(inP[0], byAddr ? "社名＋都道府県" : "社名＋市外局番", inP);
    if (inP.length > 1) {
      if (a.city) { const inC = inP.filter((h) => sameCity(h.city, a.city)); if (inC.length === 1) return ok(inC[0], "社名＋市区町村", inP); }
      return { st: "many", n: inP.length, prefs: [...new Set(inP.map((h) => h.pref))].slice(0, 5), keep: inP };
    }
    // 所在地の県に候補が無い：候補が1つで、法人格も書かれて合っているなら、その法人の支店・営業所とみなす（法人格が無いと、登記の無い同じ名前のお店かもしれない）
    if (cands.length === 1) return n.cls && !clsNote ? ok(cands[0], "社名だけ（所在地はほかの県）", cands) : { st: "far", n: 1, prefs: [cands[0].pref], keep: cands };
    return { st: "many", n: cands.length, prefs: [...new Set(cands.map((h) => h.pref))].slice(0, 5), keep: cands };
  }
  if (cands.length === 1) return ok(cands[0], "社名だけ（全国で1つ）", cands);
  return { st: "many", n: cands.length, prefs: [...new Set(cands.map((h) => h.pref))].slice(0, 5), keep: cands };
}


/** 突き合わせの答えを決めるものだけを並べた鍵（社名の比べる形・法人格の組・所在地か市外局番の県） */
export const lookKey = (n, a, p) => [n.full, n.core, n.cls, a.pref ? `a${a.pref}/${a.city}` : p && p.kind === "fixed" ? "t" + p.prefs.join(",") : ""].join("|");
const hash48 = (s) => createHash("sha1").update(s).digest().readUIntBE(0, 6);
/** うちの行（{ co, tel, addr }）を、突き合わせる組（同じ答えになるものは1つ）にまとめる */
export function lookupsOf(rows) {
  const m = new Map();
  for (const r of rows) {
    if (rowSkipKind(r.co)) continue;   // 自社・テスト・社名の無い行は突き合わせない
    const n = normName(r.co); if (!n.usable) continue;
    const a = normAddress(r.addr), p = normPhone(r.tel), k = lookKey(n, a, p);
    if (!m.has(k)) m.set(k, { n, a, p });
  }
  return m;
}
const indexOf = (recs) => { const byKey = new Map(), byKana = new Map(); const put = (m, k, h) => { const x = m.get(k); if (x) x.push(h); else m.set(k, [h]); }; for (const h of recs) { put(byKey, h.nkey, h); if (h.kkey) put(byKana, h.kkey, h); } return { byKey, byKana }; };
/**
 * 社名の合った法人のうち、うちの行に付く法人と、しぼり切れずに残った候補だけを残す（2026-12-24 オーナー「合った法人と候補だけを残す」）。
 *   同じ名前でも、法人格・県が違って選ばれないと分かっている法人と、読みがなだけが合う法人は残さない（12/14 は 106万法人になっていた）。
 *   残したものだけで突き合わせ直し、答えが1つでも変わるなら diff に数える（0 でなければ置き換えない）。
 * refs＝いま使っている法人番号（mc_corp など）。突き合わせで残らなくても残す。返り値 { keep:[法人], byMatch, byRef, refsMissing, diff }
 */
export async function narrowHoujin(recs, looks, refs = []) {
  const full = indexOf(recs), keep = new Map(); let i = 0;
  const ans = (m) => `${m.st}|${m.h ? m.h.no : ""}|${m.how || ""}|${m.st === "ok" ? "" : m.n || 0}|${(m.prefs || []).length}`;
  for (const x of looks.values()) { if (++i % 20000 === 0) await sleep(0); for (const h of matchHoujin(x.n, x.a, x.p, full).keep || []) keep.set(h.no, h); }
  const byMatch = keep.size, rest = new Set(refs.filter((no) => !keep.has(no)));
  if (rest.size) for (const h of recs) if (rest.delete(h.no)) keep.set(h.no, h);
  const refsMissing = rest.size;
  const small = indexOf(keep.values()); let diff = 0;
  for (const x of looks.values()) { if (++i % 20000 === 0) await sleep(0); if (ans(matchHoujin(x.n, x.a, x.p, full)) !== ans(matchHoujin(x.n, x.a, x.p, small))) diff++; }
  return { keep: [...keep.values()], byMatch, byRef: keep.size - byMatch, refsMissing, diff };
}

const _st = { running: false, step: "", note: "", at: null, error: "", read: 0, kept: 0 };
export const houjinProgress = () => ({ ..._st });

/**
 * 全件データを読み、うちの社名に合う法人だけを mc_houjin に置き直す（1つの取引で入れ替える。途中で失敗したら前のまま）。
 * open＝ダウンロードの代わり（試験用。{ stream, file } を返す関数）
 */
export async function importHoujin({ force = false, now, open = openZenkoku, maxMs = 40 * 60e3 } = {}) {
  if (_st.running) return { done: false, note: "いま動いています" };
  if (!force && !inNight(now)) return { done: false, note: "夜の窓の外なので動きません" };
  const t0 = Date.now();
  Object.assign(_st, { running: true, step: "うちの社名を読む", note: "", at: new Date().toISOString(), error: "", read: 0, kept: 0 });
  try {
    await ensureHoujinTables();
    const t = (await P().query(`SELECT to_regclass('mochica_bales_rows') AS r`)).rows[0];
    if (!t.r) { _st.note = "リスト管理の表がまだありません"; return { done: false, note: _st.note }; }
    //   組み立て（mcentity.js）と社名変更の調べ（mcrename.js）の、どちらの読み方の社名・電話でも突き合わせておく
    const looks = lookupsOf((await P().query(`SELECT DISTINCT v.co, v.tel, COALESCE(NULLIF(r.data->>'companyAddress',''), NULLIF(r.data->>'住所',''), NULLIF(r.data->>'所在地',''), NULLIF(r.data->>'本社所在地',''), NULLIF(r.data->>'address',''), NULLIF(r.data->>'都道府県',''), '') AS addr
      FROM mochica_bales_rows r CROSS JOIN LATERAL (VALUES
        (COALESCE(r.data->>'companyName', r.data->>'company_name', ''), COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '')),
        (COALESCE(NULLIF(r.data->>'companyName',''), NULLIF(r.data->>'company_name',''), NULLIF(r.data->>'会社情報：会社名',''), ''), COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), NULLIF(r.data->>'会社情報：電話',''), ''))) AS v(co, tel)`)).rows);
    const want = wantedKeys(looks);
    //   いま会社に付いている法人番号と、人が決めた番号の持ち主の法人番号は、社名が合わなくなっていても残す（社名を直した行・消した行があると、参照先が無くなるため）
    const refs = []; for (const [t, w] of [["mc_corp", "AND gone_at IS NULL"], ["mc_phone_pick", ""]]) if ((await P().query(`SELECT to_regclass($1) AS r`, [t])).rows[0].r) for (const r of (await P().query(`SELECT corp_no FROM ${t} WHERE corp_no IS NOT NULL ${w}`)).rows) refs.push(r.corp_no);
    const refSet = new Set(refs);
    _st.step = "国税庁の全件データを読む";
    const src = await open();
    const info = {}; const keep = new Map(); let read = 0, bad = 0;
    for await (const line of zipFirstEntryLines(src.stream, info)) {
      read++;
      if (read % 20000 === 0) { _st.read = read; _st.kept = keep.size; if (Date.now() - t0 > maxMs) throw new Error(`時間の上限（${Math.round(maxMs / 60e3)}分）を超えました`); if (!force && !inNight(now)) throw new Error("夜の窓が閉じたので止めました（次の夜にやり直します）"); await sleep(0); }
      const f = parseCsvLine(line); const r = recOf(f); if (!r) { bad++; continue; }
      if (want.has(r.nkey) || (r.kkey && want.has(r.kkey)) || refSet.has(r.no)) keep.set(r.no, r);
    }
    _st.read = read; _st.kept = keep.size;
    if (read < 1000) throw new Error(`全件データが短すぎます（${read}行）。置き換えません`);
    _st.step = "合った法人と候補だけにしぼる";
    const before = (await P().query(`SELECT count(*)::int AS n FROM ${T}`)).rows[0].n;
    const all = [...keep.values()], nameHit = all.length; keep.clear();   // 同じものを2つの入れ物で持たない（100万件あるため）
    const nw = await narrowHoujin(all, looks, refs);
    if (nw.diff) throw new Error(`しぼると突き合わせの答えが ${nw.diff}組で変わります。置き換えません`);
    _st.step = "置き直す"; _st.kept = nw.keep.length;
    const recs = nw.keep, seen = Buffer.alloc(looks.size * 6); let si = 0;
    for (const k of looks.keys()) seen.writeUIntBE(hash48(k), 6 * si++, 6);
    //   別の表に作り終えてから、名前を入れ替える。かける画面も会社を開くたびに mc_houjin を読むことがあるので、置き直す間ずっと待たせない（入れ替えの一瞬だけ）。
    //   DELETE で入れ替えると、消した分の場所が DB に残ったままになる（106万行→しぼった数）
    await P().query(`DROP TABLE IF EXISTS ${NEXT}`);
    await P().query(`CREATE TABLE ${NEXT} (LIKE ${T} INCLUDING DEFAULTS)`);
    for (let i = 0; i < recs.length; i += 5000) {
      const ch = recs.slice(i, i + 5000), col = (k) => ch.map((x) => x[k]);
      await P().query(`INSERT INTO ${NEXT} (no, name, kind, pref, city, street, post, close_date, close_cause, successor, kana, nkey, cls, kkey, upd)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::text[])`,
        [col("no"), col("name"), col("kind"), col("pref"), col("city"), col("street"), col("post"), col("closeDate"), col("closeCause"), col("successor"), col("kana"), col("nkey"), col("cls"), col("kkey"), col("update")]);
    }
    const w = await P().connect();   // db.js の入口（P().query）は、一度流した ALTER TABLE・CREATE INDEX と同じ文を2回目から省くので、毎回作り直すこの表では使わない
    try { await w.query(`ALTER TABLE ${NEXT} ADD CONSTRAINT ${NEXT}_pkey PRIMARY KEY (no)`); await w.query(`CREATE INDEX ix_${NEXT}_nkey ON ${NEXT} (nkey)`); } finally { w.release(); }
    for (let tries = 1; ; tries++) {
      const c = await P().connect();
      try {
        await c.query("BEGIN");
        await c.query(`SET LOCAL lock_timeout = '3s'`);   // 待つ間は、あとから読みに来た人も待たせてしまうので、短く待って取り直す
        await c.query(`DROP TABLE ${T}`);
        await c.query(`ALTER TABLE ${NEXT} RENAME TO ${T}`);
        await c.query(`ALTER INDEX ${NEXT}_pkey RENAME TO ${T}_pkey`); await c.query(`ALTER INDEX ix_${NEXT}_nkey RENAME TO ix_${T}_nkey`);
        const meta = { file: src.file || info.name || "", fileNo: src.fileNo || "", entry: info.name || "", read, bad, kept: recs.length, wantedKeys: want.size,
          slim: { nameHit, before, after: recs.length, byMatch: nw.byMatch, byRef: nw.byRef, refs: refs.length, refsMissing: nw.refsMissing, lookups: looks.size, diff: nw.diff }, normVersion: NORM_VERSION, ms: Date.now() - t0, at: new Date().toISOString() };
        await c.query(`INSERT INTO ${CHK} (id, result, made_at) VALUES (4, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`, [JSON.stringify(meta)]);
        await c.query(`INSERT INTO ${SEEN} (id, n, keys, at) VALUES (1, $1, $2, now()) ON CONFLICT (id) DO UPDATE SET n = EXCLUDED.n, keys = EXCLUDED.keys, at = EXCLUDED.at`, [looks.size, seen]);
        await c.query("COMMIT"); break;
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); if (e.code !== "55P03" || tries >= 20) throw e; } finally { c.release(); }
      await sleep(3000);   // ほかの読み書きとぶつかった：少しおいて取り直す
    }
    _st.step = "完了"; _st.note = `法人番号の全件データを取り込みました（${read.toLocaleString()}行を読み、社名の合った ${nameHit.toLocaleString()}法人のうち、付く法人と候補の ${recs.length.toLocaleString()}法人を置きました。前は ${before.toLocaleString()}法人）`;
    console.log(`[mchoujin] ${_st.note}`);
    return { done: true, note: _st.note, read, kept: recs.length };
  } catch (e) {
    _st.error = String(e && e.message || e).slice(0, 200); _st.note = `止まりました（${_st.step}）：${_st.error}`;
    console.warn("[mchoujin]", _st.note);
    return { done: false, note: _st.note };
  } finally { _st.running = false; }
}

/** 取り込みのときに突き合わせた組の印（Set）。しぼる前の取り込みなら null（全部の候補が表にある） */
export async function loadSeen() {
  await ensureHoujinTables();
  const r = (await P().query(`SELECT keys, at::text AS at FROM ${SEEN} WHERE id = 1`)).rows[0]; if (!r || !r.keys) return null;
  const s = new Set(); for (let i = 0; i + 6 <= r.keys.length; i += 6) s.add(r.keys.readUIntBE(i, 6));
  return { size: s.size, at: r.at, has: (k) => s.has(hash48(k)) };
}

/** 法人番号の表と突き合わせずみの印を、同じ回の取り込みの組で読む（読む間に取り込みが入れ替えたら読み直す。古い印と新しい表を混ぜると「全国で1つ」と読み違える） */
export async function withSeen(read) {
  for (let i = 0; i < 3; i++) {
    const seen = await loadSeen(), out = await read(seen), now = (await P().query(`SELECT at::text AS at FROM ${SEEN} WHERE id = 1`)).rows[0];
    if ((now ? now.at : null) === (seen ? seen.at : null)) return { seen, out };
  }
  throw new Error("法人番号の取り込みと重なりました。取り込みが終わってから、もう一度動かしてください");
}

// この夜に取り込みを試したか（済み・要らなかった・失敗のどれでも）。会社データの組み立て（mcentity.js）は、試し終わってから動く
let _tried = "";
export const houjinSettledTonight = () => !_st.running && _tried === nightKey();
// 夜の自動の取り込みは、MCCALL_HOUJIN_AUTO=1 のときだけ動かす（2026-12-14：自動で回る処理を増やす直しは田中さんの許可が要る決まり。許可が出るまでは、管理者が手で動かす）
export const houjinDisabled = () => process.env.MCCALL_HOUJIN_AUTO !== "1";

/** 取り込んだ回の様子（無ければ null） */
export async function houjinMeta() {
  await ensureHoujinTables();
  const r = (await P().query(`SELECT result, made_at FROM ${CHK} WHERE id = 4`)).rows[0];
  return r ? { ...r.result, madeAt: r.made_at } : null;
}

/** 管理者の API と、夜の窓の自動の取り込み（週1回。MCCALL_HOUJIN_AUTO=1 のときだけ） */
export function registerMcHoujin(app, { adminOnly }) {
  ensureHoujinTables().catch(() => {});
  app.get("/api/mccall/houjin", adminOnly(async (req, res) => {
    const last = await houjinMeta();
    // 正規化ルールの版が変わったら、置いてある比べる鍵が古いので取り込み直す。しぼる前の取り込み・取り込みのあとに新しいリストが入ったとき（まだ突き合わせていない社名がある）も
    const newer = !!(last && last.madeAt) && (await P().query(`SELECT max(run_at) > $1 AS n FROM mochica_bales_lists`, [last.madeAt]).catch(() => ({ rows: [{}] }))).rows[0].n === true;
    res.json({ ok: true, progress: houjinProgress(), last, needImport: !last || !last.madeAt || !last.slim || newer || last.normVersion !== NORM_VERSION || Date.now() - new Date(last.madeAt).getTime() >= EVERY_DAYS * 86400e3 });
  }));
  // 今すぐ取り込む（夜の窓の外は断る。force=1 で通す）。数分かかるので裏で動かし、すぐ返す
  app.post("/api/mccall/houjin/import", adminOnly(async (req, res) => {
    const why = nightRefuse(req, "法人番号の全件データの取り込み");
    if (why) return res.status(409).json({ error: why, night: true, canForce: true });
    if (_st.running) return res.json({ ok: true, started: false, progress: houjinProgress() });
    // thenNormalize：取り込みのあとに、続けて会社データの組み立て（mcentity.js）も動かす。mcentity.js はこのファイルを読み込むので、ここでは使うときに読む（読み込みの輪を作らない）
    const then = !!(req.body && req.body.thenNormalize);
    importHoujin({ force: true }).then(() => then ? import("./mcentity.js").then((m) => m.entityStep({ force: true, sf: true })) : null).catch(() => {});
    res.json({ ok: true, started: true, note: then ? "裏で取り込みを始めました。終わったら続けて会社データを組み立てます。数分おいて check=normalize で様子を見てください" : "裏で取り込みを始めました。数分おいて GET /api/mccall/houjin で様子を見てください" });
  }));
  if (houjinDisabled()) return;   // 夜の自動は止めてある（手で動かすのは上の POST）
  regNightJob("houjin", "法人番号の全件データの取り込み（週1回）", () => ({ running: _st.running, note: _st.note || _st.step || "まだ動いていません" }));
  onNightTick(async () => {
    if (_st.running || _tried === nightKey() || !inNight()) return;
    const m = await houjinMeta().catch(() => null);
    if (m && m.madeAt && m.normVersion === NORM_VERSION && Date.now() - new Date(m.madeAt).getTime() < EVERY_DAYS * 86400e3) { _tried = nightKey(); return; }
    _tried = nightKey();   // 1つの夜に1回だけ試す（失敗しても次の夜まで待つ）。importHoujin はすぐ running の印を立てるので、その間は settled にならない
    await importHoujin({});
  });
}
