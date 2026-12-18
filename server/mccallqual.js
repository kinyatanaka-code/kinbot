// リスト管理の「コール分析」→「定性面」（2026-12-18 餌取さん）
//
// なぜ作ったか：
//   「各人のトークの文字起こしを元に、アポに繋がっていない行動を分析して文章で出して。①担当者につながるまで ②担当者に繋がったあと」
//   「Zoom Phone の文字起こしから直接分析したい」。数字（定量面）だけでは、なぜアポにならないのかが分からないため。
//
// 何をするか：
//   選んだ月の範囲で、人ごとに「アポにならなかった通話」の Zoom Phone の文字起こしを読み、Gemini に分析させて文章にする。
//     ①担当者につながるまで   ：担当者と話せなかった通話（reach が person 以外）
//     ②担当者につながったあと：担当者と話せたが、アポにならなかった通話（reach='person' かつ outcome が apo 以外）
//   数え方の決まりは定量面（server/mccallstats.js）と同じ（取り消し以外・biz=MOCHICA・会社のある記録）。
//
// お金（2026-12-18 餌取さん「MOCHICALL の AI 課金は kinbot と切り離されている。田中さんの許可も得た。MOCHICALL の Gemini API から」）：
//   Gemini はこのファイル（server/mc*.js）から呼ぶので、server/gemini_failover.js が MOCHICA 専用キーに差し替え、
//   MOCHICA の月の上限（SHOBO_GEMINI_MONTHLY_LIMIT_JPY）の中で動く。DOC 側の共通キーには流れない。
//   使いすぎないように：
//     ・画面を開くだけでは AI を呼ばない。管理者が「分析する」を押したときだけ作り、答えは表 mc_call_qual に残す（次からは読むだけ）
//     ・1人・1段あたり、新しい順に最大 QUAL_MAX 通話（1通話は QUAL_CHARS 字まで）。AI を呼ぶのは 1人・1段につき1回
//     ・同じ期間の作り直しは QUAL_COOLDOWN_MS あける
//   文字起こしは server/mcrec.js の transcriptLinesOf で読む（一度読んだ通話は mc_call_logs.transcript に控えがあり、Zoom を呼び直さない）。
import { dbPool } from "./db.js";
import { transcriptLinesOf } from "./mcrec.js";
import { callstatsRange } from "./mccallstats.js";

const P = () => dbPool();
export const QUAL_MAX = 30;        // 1人・1段で読む通話の上限
export const QUAL_CHARS = 1500;    // 1通話から AI に渡す字数の上限（長い通話は頭から）
const QUAL_MIN_CHARS = 40;         // これより短い文字起こし（すぐ切られた・無音）は読まない
const SCAN_MAX = QUAL_MAX * 3;     // 文字起こしの無い通話が続いても、Zoom を呼びすぎないよう探す本数の上限
const QUAL_COOLDOWN_MS = 10 * 60 * 1000;
const PHASES = [
  { k: "gate", label: "①担当者につながるまで", where: "COALESCE(g.reach, '') <> 'person'" },
  { k: "person", label: "②担当者につながったあと", where: "g.reach = 'person' AND COALESCE(g.outcome, '') <> 'apo'" },
];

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
export function qualPrompt(phase, name, calls) {
  const focus = phase === "gate"
    ? `「担当者（採用の担当者・決める人）につながるまで」の行動を見てください。受付・代表・自動音声とのやりとりで、名乗り方・用件の伝え方・担当者名や部署の確かめ方・不在のときの聞き方（戻る時間・直通・折り返し）・断られたときの返し方など、担当者につながらなかった原因になっている営業側の行動を挙げてください。`
    : `「担当者につながったあと」の行動を見てください。担当者と話せたのにアポにならなかった原因として、切り出し方・ヒアリング（採用の状況・時期・人数・困りごと）・相手の反応への返し方・断り文句への切り返し・アポの打診の有無と打診の仕方など、営業側の行動を挙げてください。`;
  return `あなたは採用支援サービス（新卒採用）のテレアポを指導するマネージャーです。
次は、インサイドセールスの「${name}」さんがかけて、アポにならなかった通話 ${calls.length} 本の文字起こしです（話し手の名前が分からないときは、「ネオキャリア」と名乗っている側が${name}さんです）。
${focus}

決まり：
- 文字起こしに書かれていることだけを根拠にする。想像で足さない。相手の会社名・人名は書かない。
- 何度も出てくる行動を優先し、多いものから最大5つ。1本だけの出来事は、目立つものだけ。
- やさしい日本語で、本人が読んで次の電話で直せる書き方にする。
- 次の JSON だけを返す：
{"overview": "全体のまとめ（2〜3文）", "items": [{"act": "アポにつながっていない行動（1文）", "why": "なぜアポにつながらないか（1文）", "fix": "次はこうする（1文・言い方の例があれば「」で）", "n": 当てはまった通話のおよその本数}]}

文字起こし：
${calls.map((c, i) => `――― 通話${i + 1} ―――\n${c}`).join("\n")}`;
}
// AI の答えを決まった形にそろえる（長すぎる文・変な値は切る）
export function qualClean(j) {
  const s = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  if (!j || typeof j !== "object") return null;
  const items = (Array.isArray(j.items) ? j.items : []).map((x) => ({ act: s(x && x.act, 200), why: s(x && x.why, 200), fix: s(x && x.fix, 240), n: Math.max(0, Math.min(999, parseInt(x && x.n, 10) || 0)) }))
    .filter((x) => x.act).slice(0, 5);
  const overview = s(j.overview, 400);
  return overview || items.length ? { overview, items } : null;
}

// ───── Gemini（MOCHICA 専用キーに差し替わる） ─────
async function askGemini(prompt) {
  // 鍵とモデルは送る直前に server/gemini_failover.js が MOCHICA 専用のものへ差し替える（共通キーには流れない）
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(120000),
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: 4096, temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } } }) });
  if (!res.ok) {
    const b = await res.text().catch(() => "");
    throw new Error(res.status === 429 ? "MOCHICA の AI の今月の上限に達したか、混み合っています。時間をおいてください" : `Gemini ${res.status} ${b.slice(0, 120)}`);
  }
  const j = await res.json();
  const t = (((j.candidates || [])[0] || {}).content || {}).parts?.map((p) => p.text || "").join("") || "";
  const o = qualClean(JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, "")));
  if (!o) throw new Error("AI の答えが読めませんでした");
  return o;
}

// ───── 作る ─────
async function readCalls(who, rg, phase) {
  const since = new Date(Date.parse(`${rg.from}T00:00:00+09:00`)), until = new Date(Date.parse(`${rg.to}T00:00:00+09:00`) + 864e5);
  const rows = (await P().query(`SELECT g.id, g.rec, g.transcript FROM mc_call_logs g
    WHERE NOT g.undone AND g.biz = 'MOCHICA' AND g.lead_id IS NOT NULL AND g.created_at >= $1 AND g.created_at < $2 AND lower(g.caller) = $3
      AND COALESCE(g.outcome, '') <> 'apo' AND ${phase.where} AND (g.transcript IS NOT NULL OR g.rec->>'recId' IS NOT NULL)
    ORDER BY g.created_at DESC LIMIT ${SCAN_MAX}`, [since, until, who])).rows;
  const out = [];
  for (const g of rows) {
    if (out.length >= QUAL_MAX) break;
    const { lines } = await transcriptLinesOf(g).catch(() => ({ lines: [] }));
    const t = transcriptText(lines);
    if (t.replace(/\s/g, "").length >= QUAL_MIN_CHARS) out.push(t);
  }
  return out;
}

const _runs = new Map();   // 期間の鍵 → 作っている途中の様子（同じ期間を2人が押しても、作るのは1回）
async function build(key, rg, nameMap, by) {
  const st = _runs.get(key);
  const since = new Date(Date.parse(`${rg.from}T00:00:00+09:00`)), until = new Date(Date.parse(`${rg.to}T00:00:00+09:00`) + 864e5);
  const whos = (await P().query(`SELECT lower(g.caller) AS who, count(*)::int AS n FROM mc_call_logs g
    WHERE NOT g.undone AND g.biz = 'MOCHICA' AND g.lead_id IS NOT NULL AND g.created_at >= $1 AND g.created_at < $2 AND COALESCE(g.caller, '') <> ''
    GROUP BY 1 ORDER BY 2 DESC`, [since, until])).rows;
  const names = await nameMap().catch(() => new Map());
  st.total = whos.length;
  const members = [];
  for (const w of whos) {
    const name = names.get(w.who) || w.who.split("@")[0];
    st.now = name;
    const m = { who: w.who, name, calls: w.n };
    for (const ph of PHASES) {
      const calls = await readCalls(w.who, rg, ph);
      if (!calls.length) { m[ph.k] = { n: 0, note: "読める文字起こしがありませんでした（Zoom Phone の録音・文字起こしが無い通話だけでした）" }; continue; }
      try { m[ph.k] = { n: calls.length, ...(await askGemini(qualPrompt(ph.k, name, calls))) }; }
      catch (e) { console.error("[mccallqual] 分析できませんでした", w.who, ph.k, e.message); m[ph.k] = { n: calls.length, error: e.message.slice(0, 200) }; }
    }
    members.push(m); st.done = members.length;
  }
  const res = { from: rg.from, to: rg.to, fromM: rg.fromM, toM: rg.toM, members, max: QUAL_MAX };
  await P().query(`INSERT INTO mc_call_qual (pkey, res, at, by_user) VALUES ($1, $2, now(), $3) ON CONFLICT (pkey) DO UPDATE SET res = $2, at = now(), by_user = $3`, [key, JSON.stringify(res), by || null]);
  console.log(`[mccallqual] 定性面を作りました ${key}（${members.length}人）`);
}

export function registerMcCallQual(app, { adminOnly, nameMap, me }) {
  // 見る：残っている答えと、作っている途中の様子を返す（AI は呼ばない）。管理者だけ（メンバー全員の分析が並ぶため）
  app.get("/api/mccall/callqual", adminOnly(async (req, res) => {
    const rg = callstatsRange(String(req.query.from || ""), String(req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    await ensure();
    const key = `${rg.fromM}_${rg.toM}`;
    const r = (await P().query(`SELECT res, at, by_user FROM mc_call_qual WHERE pkey = $1`, [key])).rows[0];
    const st = _runs.get(key);
    res.json({ ok: true, fromM: rg.fromM, toM: rg.toM, running: st && !st.end ? { done: st.done, total: st.total, now: st.now } : null, lastError: st && st.err ? st.err : "",
      at: r ? r.at : null, by: r ? r.by_user : null, ...(r ? r.res : { members: null }) });
  }));
  // 作る（AI を呼ぶ）：押したときだけ。裏で作り、画面は GET で様子を見る
  app.post("/api/mccall/callqual/run", adminOnly(async (req, res) => {
    const b = req.body || {};
    const rg = callstatsRange(String(b.from || req.query.from || ""), String(b.to || req.query.to || ""));
    if (rg.error) return res.status(400).json({ ok: false, error: rg.error });
    await ensure();
    const key = `${rg.fromM}_${rg.toM}`;
    const cur = _runs.get(key);
    if (cur && !cur.end) return res.json({ ok: true, running: true });
    const last = (await P().query(`SELECT at FROM mc_call_qual WHERE pkey = $1`, [key])).rows[0];
    const wait = last ? QUAL_COOLDOWN_MS - (Date.now() - new Date(last.at).getTime()) : 0;
    if (wait > 0) return res.status(429).json({ ok: false, error: `さっき作ったばかりです。AI の費用を抑えるため、あと${Math.ceil(wait / 60000)}分おいてから押してください。` });
    const st = { done: 0, total: 0, now: "", end: false, err: "" };
    _runs.set(key, st);
    build(key, rg, nameMap, me(req)).catch((e) => { st.err = `作れませんでした：${e.message}`; console.error("[mccallqual]", e.message); }).finally(() => { st.end = true; });
    res.json({ ok: true, running: true });
  }));
}
