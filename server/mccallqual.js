// リスト管理の「コール分析」→「定性面」（2026-12-18 餌取さん）
//
// なぜ作ったか：
//   「各人のトークの文字起こしを元に、アポに繋がっていない行動を分析して文章で出して。①担当者につながるまで ②担当者に繋がったあと」
//   「Zoom Phone の文字起こしから直接分析したい」。数字（定量面）だけでは、なぜアポにならないのかが分からないため。
//
// だれが分析するか（2026-12-18 餌取さん「定性面の分析は自分の Claude で、Zoom Phone の分析内容のクオリティで出したい」）：
//   はじめはサーバーが MOCHICA の Gemini を呼んでいたが、やめた。いまは kinbot のコネクタの道具 mochicall_callqual（server/mcshobomcp.js）を使い、
//   管理者の Claude が文字起こしを読んで書く。kinbot のサーバーは AI を呼ばない（Gemini の費用はかからない）。
//   流れ：①一覧（期間にかけた人）→ ②1人・1段ぶんの文字起こしを読む → ③分析を書く（この表 mc_call_qual に残り、画面の定性面に出る）。
//     ①担当者につながるまで   ：担当者と話せなかった通話（reach が person 以外）
//     ②担当者につながったあと：担当者と話せたが、アポにならなかった通話（reach='person' かつ outcome が apo 以外）
//   数え方の決まりは定量面（server/mccallstats.js）と同じ（取り消し以外・biz=MOCHICA・会社のある記録）。
//   文字起こしは server/mcrec.js の transcriptLinesOf で読む（一度読んだ通話は mc_call_logs.transcript に控えがあり、Zoom を呼び直さない）。
import { dbPool } from "./db.js";
import { transcriptLinesOf } from "./mcrec.js";
import { callstatsRange } from "./mccallstats.js";

const P = () => dbPool();
export const QUAL_MAX = 30;        // 1回に返す通話の上限（Claude が読み切れる量）
export const QUAL_CHARS = 2500;    // 1通話の文字起こしの字数の上限（長い通話は頭から）
const QUAL_MIN_CHARS = 40;         // これより短い文字起こし（すぐ切られた・無音）は返さない
export const PHASES = [
  { k: "gate", label: "①担当者につながるまで", where: "COALESCE(g.reach, '') <> 'person'" },
  { k: "person", label: "②担当者につながったあと", where: "g.reach = 'person' AND COALESCE(g.outcome, '') <> 'apo'" },
];
const phaseOf = (k) => PHASES.find((p) => p.k === k) || null;

let _ready = null;
function ensure() {
  if (!_ready) _ready = P().query(`CREATE TABLE IF NOT EXISTS mc_call_qual (pkey TEXT PRIMARY KEY, res JSONB, at TIMESTAMPTZ, by_user TEXT)`).catch((e) => { _ready = null; throw e; });
  return _ready;
}

// ───── 純関数（DB・通信を使わない。dev/mccallqual_test.mjs で試す） ─────
// 文字起こしの行を「話し手：中身」の文にして、上限の字数で切る
export function transcriptText(lines, max = QUAL_CHARS) {
  const s = (Array.isArray(lines) ? lines : []).map((x) => `${String((x && x.who) || "").trim() || "（話し手不明）"}：${String((x && x.text) || "").replace(/\s+/g, " ").trim()}`).filter((l) => !/：$/.test(l)).join("\n");
  return s.length > max ? `${s.slice(0, max)}…（以下略）` : s;
}
// Claude に「何を見て、どう書くか」を渡す（毎回同じ物差しで書けるように）
export function qualGuide(k) {
  const focus = k === "gate"
    ? "「担当者（採用の担当者・決める人）につながるまで」の行動を見る。受付・代表・自動音声とのやりとりで、名乗り方・用件の伝え方・担当者名や部署の確かめ方・不在のときの聞き方（戻る時間・直通・折り返し）・断られたときの返し方など、担当者につながらなかった原因になっている営業側の行動。"
    : "「担当者につながったあと」の行動を見る。担当者と話せたのにアポにならなかった原因として、切り出し方・ヒアリング（採用の状況・時期・人数・困りごと）・相手の反応への返し方・断り文句への切り返し・アポの打診の有無と打診の仕方など、営業側の行動。";
  return `${focus}
決まり：文字起こしに書かれていることだけを根拠にする（想像で足さない）。相手の会社名・人名は書かない。何度も出てくる行動を優先し、多いものから最大5つ。やさしい日本語で、本人が読んで次の電話で直せる書き方にする。
書く形：overview＝全体のまとめ（2〜3文）。items＝[{act: アポにつながっていない行動（1文）, why: なぜアポにつながらないか（1文）, fix: 次はこうする（1文・言い方の例があれば「」で）, n: 当てはまった通話のおよその本数}]`;
}
// 書かれた分析を決まった形にそろえる（長すぎる文・変な値は切る）。形が違えば null
export function qualClean(j) {
  const s = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  if (!j || typeof j !== "object") return null;
  const items = (Array.isArray(j.items) ? j.items : []).map((x) => ({ act: s(x && x.act, 200), why: s(x && x.why, 200), fix: s(x && x.fix, 240), n: Math.max(0, Math.min(999, parseInt(x && x.n, 10) || 0)) }))
    .filter((x) => x.act).slice(0, 5);
  const overview = s(j.overview, 600);
  return overview || items.length ? { overview, items } : null;
}
// 期間の答え（res）に、1人・1段の分析を入れる。前の答えの、ほかの人・ほかの段はそのまま残す
export function mergeQual(res, { rg, who, name, calls, k, analysis, n, by, at }) {
  const r = res && Array.isArray(res.members) ? { ...res, members: res.members.map((m) => ({ ...m })) } : { members: [] };
  Object.assign(r, { from: rg.from, to: rg.to, fromM: rg.fromM, toM: rg.toM, max: QUAL_MAX, src: "claude" });
  let m = r.members.find((x) => x.who === who);
  if (!m) r.members.push((m = { who }));
  if (name) m.name = name; if (calls != null) m.calls = calls;
  m[k] = { n: Math.max(0, parseInt(n, 10) || 0), ...analysis, by: by || "", at: at || new Date().toISOString() };
  r.members.sort((a, b) => (b.calls || 0) - (a.calls || 0));
  return r;
}

// ───── DB から読む ─────
const rangeTimes = (rg) => [new Date(Date.parse(`${rg.from}T00:00:00+09:00`)), new Date(Date.parse(`${rg.to}T00:00:00+09:00`) + 864e5)];
const BASE = `NOT g.undone AND g.biz = 'MOCHICA' AND g.lead_id IS NOT NULL AND g.created_at >= $1 AND g.created_at < $2`;
// 期間にかけた人と、段ごとの「読める見込みのある通話」（録音か文字起こしのある、アポ以外）の数
async function membersOf(rg, nameMap) {
  const [since, until] = rangeTimes(rg);
  const rows = (await P().query(`SELECT lower(g.caller) AS who, count(*)::int AS calls,
      count(*) FILTER (WHERE COALESCE(g.outcome, '') <> 'apo' AND ${PHASES[0].where} AND (g.transcript IS NOT NULL OR g.rec->>'recId' IS NOT NULL))::int AS gate,
      count(*) FILTER (WHERE COALESCE(g.outcome, '') <> 'apo' AND ${PHASES[1].where} AND (g.transcript IS NOT NULL OR g.rec->>'recId' IS NOT NULL))::int AS person
    FROM mc_call_logs g WHERE ${BASE} AND COALESCE(g.caller, '') <> '' GROUP BY 1 ORDER BY 2 DESC`, [since, until])).rows;
  const names = await nameMap().catch(() => new Map());
  return rows.map((r) => ({ who: r.who, name: names.get(r.who) || r.who.split("@")[0], calls: r.calls, recorded: { gate: r.gate, person: r.person } }));
}
// 1人・1段の、アポにならなかった通話の文字起こし（新しい順）
async function sourceOf(rg, who, ph, limit, chars) {
  const [since, until] = rangeTimes(rg);
  const rows = (await P().query(`SELECT g.id, g.created_at, g.reach, g.outcome, g.reason, g.rec, g.transcript FROM mc_call_logs g
    WHERE ${BASE} AND lower(g.caller) = $3 AND COALESCE(g.outcome, '') <> 'apo' AND ${ph.where} AND (g.transcript IS NOT NULL OR g.rec->>'recId' IS NOT NULL)
    ORDER BY g.created_at DESC LIMIT ${limit * 3}`, [since, until, who])).rows;   // 文字起こしの無い通話が続いても Zoom を呼びすぎないよう、探すのは3倍まで
  const out = [];
  for (const g of rows) {
    if (out.length >= limit) break;
    const { lines } = await transcriptLinesOf(g).catch(() => ({ lines: [] }));
    const text = transcriptText(lines, chars);
    if (text.replace(/\s/g, "").length < QUAL_MIN_CHARS) continue;
    out.push({ log: g.id, at: new Date(g.created_at).toISOString(), reach: g.reach || "", outcome: g.outcome || "", reason: g.reason || "", transcript: text });
  }
  return out;
}

// 人の指定は、メールでも名前でもよい（コネクタは社員のメールを名前に置き換えて返すので、Claude は名前で指すことが多い）。
//   名前は空白を無視して、そろっているものか、頭が合う1人だけ（2人以上に当たるときは選べない）
export function pickMember(members, q) {
  const k = String(q || "").trim().toLowerCase(); if (!k) return null;
  const nz = (v) => String(v || "").replace(/[\s　]/g, "").toLowerCase();
  const byMail = members.find((m) => m.who === k); if (byMail) return byMail;
  const same = members.filter((m) => nz(m.name) === nz(k)); if (same.length === 1) return same[0];
  const head = members.filter((m) => nz(m.name).startsWith(nz(k)) || nz(k).startsWith(nz(m.name))); return head.length === 1 ? head[0] : null;
}

export function registerMcCallQual(app, { adminOnly, nameMap, me }) {
  // 画面が見る：残っている分析（AI は呼ばない）。管理者だけ（メンバー全員の分析が並ぶため）
  app.get("/api/mccall/callqual", adminOnly(async (req, res) => {
    const rg = callstatsRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    await ensure();
    const r = (await P().query(`SELECT res, at, by_user FROM mc_call_qual WHERE pkey = $1`, [`${rg.fromM}_${rg.toM}`])).rows[0];
    res.json({ ok: true, fromM: rg.fromM, toM: rg.toM, at: r ? r.at : null, by: r ? r.by_user : null, max: QUAL_MAX, ...(r ? r.res : { members: null }) });
  }));
  // Claude（コネクタ）が読む：who が無ければ人の一覧、who と phase があれば、その人・その段の文字起こし
  app.get("/api/mccall/callqual/source", adminOnly(async (req, res) => {
    const rg = callstatsRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const members = await membersOf(rg, nameMap);
    if (!String(req.query.who || "").trim()) return res.json({ ok: true, from: rg.from, to: rg.to, fromM: rg.fromM, toM: rg.toM, phases: PHASES.map((p) => ({ k: p.k, label: p.label })), members });
    const mem = pickMember(members, req.query.who);
    if (!mem) return res.status(400).json({ ok: false, error: "その人はこの期間に MOCHICALL でかけていないか、名前で1人に決められません。一覧の名前をそのまま入れてください" });
    const who = mem.who;
    const ph = phaseOf(String(req.query.phase || ""));
    if (!ph) return res.status(400).json({ ok: false, error: "phase は gate（①担当者につながるまで）か person（②担当者につながったあと）にしてください" });
    const limit = Math.max(1, Math.min(QUAL_MAX, parseInt(req.query.limit, 10) || 15));
    const chars = Math.max(500, Math.min(4000, parseInt(req.query.chars, 10) || QUAL_CHARS));
    const calls = await sourceOf(rg, who, ph, limit, chars);
    res.json({ ok: true, from: rg.from, to: rg.to, who, name: mem.name, phase: ph.k, label: ph.label, guide: qualGuide(ph.k), count: calls.length, calls,
      note: calls.length ? "" : "この人・この段で読める文字起こしがありませんでした（Zoom Phone の録音・文字起こしが無い通話だけでした）" });
  }));
  // Claude（コネクタ）が書く：1人・1段の分析を、期間の答えに入れる（ほかの人・段はそのまま）
  app.put("/api/mccall/callqual/member", adminOnly(async (req, res) => {
    const b = req.body || {};
    const rg = callstatsRange(String(b.from || ""), String(b.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    const ph = phaseOf(String(b.phase || ""));
    if (!String(b.who || "").trim() || !ph) return res.status(400).json({ ok: false, error: "who（かけた人の名前かメール）と phase（gate か person）を入れてください" });
    const analysis = qualClean(b.analysis);
    if (!analysis) return res.status(400).json({ ok: false, error: "analysis に overview（まとめ）か items（行動・なぜ・次は）を入れてください" });
    await ensure();
    const key = `${rg.fromM}_${rg.toM}`;
    const mem = pickMember(await membersOf(rg, nameMap), b.who);
    if (!mem) return res.status(400).json({ ok: false, error: "その人はこの期間に MOCHICALL でかけていないか、名前で1人に決められません。一覧の名前をそのまま入れてください" });
    const who = mem.who;
    const cur = (await P().query(`SELECT res FROM mc_call_qual WHERE pkey = $1`, [key])).rows[0];
    const next = mergeQual(cur && cur.res, { rg, who, name: mem.name, calls: mem.calls, k: ph.k, analysis, n: b.n, by: me(req) });
    await P().query(`INSERT INTO mc_call_qual (pkey, res, at, by_user) VALUES ($1, $2, now(), $3) ON CONFLICT (pkey) DO UPDATE SET res = $2, at = now(), by_user = $3`, [key, JSON.stringify(next), me(req) || null]);
    res.json({ ok: true, saved: { period: key, who, name: mem.name, phase: ph.k, items: analysis.items.length } });
  }));
}
