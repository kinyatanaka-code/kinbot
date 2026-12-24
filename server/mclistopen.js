// 自分のリスト（2026-12-09 福井さん「特定のユーザーにリスト管理を開放して、自分所有のリストを全件見れるように」）
//
// なぜ要るか：
//   インターン生（MOCHICALL だけの人）は、リスト管理の画面を開けない（ほかの人の会社・数字が並ぶため）。
//   架電画面の「かける」には今日の分（200件ほど）しか出ないので、自分が担当している会社が全部で何社あるか・
//   どんな会社かを見る手段が無かった。
//   そこで、管理者が選んだ人だけに「自分が担当の会社」だけを全件、読むだけで見せる。
//
// 決めたこと：
//   - 開くかどうかは人ごとに管理者が決める（表 mc_list_open。名前の行があれば開いている）
//   - 見せるのは本人の担当の会社だけ。担当の決め方はリスト管理のメンバー別と同じ（kinbot の割り振り → 無ければ BALES の所有者。
//     ほかのリストから足した会社も入る＝db.js mcBalesRows の所有者の絞り込みをそのまま使う）
//   - 読むだけ。割り振り・没収・CSV などの操作は出さない
//   - API は /api/mccall/ の下に置く（インターン生が通れる道。共通のログインの決まりは変えない）
//   - 中身は全部の項目を返さず、表に出す項目だけにする（ほかの人の名前などを余計に渡さない）
//
// 表は mc_list_open を足すだけ（既存の表は変えない）。前の版に戻しても、この表が使われなくなるだけで壊れない。
import { dbPool, mcBalesRows, mcBalesSources } from "./db.js";
import { REACH } from "./mcconst.js";

const P = () => dbPool();
let _ready = false;
async function ensure() {
  if (_ready) return;
  await P().query(`CREATE TABLE IF NOT EXISTS mc_list_open (
    email TEXT PRIMARY KEY, by_user TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  _ready = true;
}
// 開いている人のメールの集まり。30秒は覚えておく（画面を開くたびに読むため）
let _memo = null;
export const dbStore = {
  async list() {
    if (!P()) return new Set();
    if (_memo && Date.now() - _memo.at < 30 * 1000) return _memo.v;
    await ensure();
    const v = new Set((await P().query(`SELECT email FROM mc_list_open`)).rows.map((r) => String(r.email).toLowerCase()));
    _memo = { at: Date.now(), v }; return v;
  },
  async set(email, open, by) {
    await ensure();
    if (open) await P().query(`INSERT INTO mc_list_open (email, by_user, updated_at) VALUES ($1,$2,now())
      ON CONFLICT (email) DO UPDATE SET by_user=$2, updated_at=now()`, [email, by || null]);
    else await P().query(`DELETE FROM mc_list_open WHERE email=$1`, [email]);
    _memo = null;
  },
};

// 表に出す項目（BALES のリード一覧の名前。snake_case で取り込まれたリストもあるので両方見る）
const pick = (r, ...ks) => { for (const k of ks) { const v = r[k]; if (v != null && String(v).trim() !== "") return String(v); } return ""; };
const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
// 終わっていない次回アクションのうち、いちばん早い日時（BALES の nextActions.0〜29。90日より前は古い約束として見ない＝追いかけリストと同じ）
export function nextAt(r, now = Date.now()) {
  let best = "";
  for (let i = 0; i < 30; i++) {
    const t = r[`nextActions.${i}.reservedAt`]; if (!t) { if (i > 3) break; continue; }
    if (String(r[`nextActions.${i}.isDone`]) === "true" || !/^\d{4}-\d{2}-\d{2}T/.test(String(t))) continue;
    const ms = Date.parse(t); if (!Number.isFinite(ms) || ms < now - 90 * 864e5) continue;
    if (!best || ms < Date.parse(best)) best = String(t);
  }
  return best;
}
// MOCHICALL の結果の key → 名前（受付・担当者の両方にある key は同じ名前なので、どちらを取ってもよい）
const OUT_LABEL = Object.fromEntries(Object.values(REACH).flatMap((r) => Object.entries(r.outcomes)));
// 架電結果の絞り込みの選択肢（画面の選択欄）。key は MOCHICALL の結果の key のまとまり。「-」＝まだかけていない
export const MCO_GROUPS = [
  ["-", "未架電", ["-"]],
  ["none", "つながらない", Object.keys(REACH.none.outcomes)],
  ["gate", "受付まで（不在・ブロック・掛け直し指定）", ["absent", "blocked", "callback_req"]],
  ["follow", "営業フォロー・資料送付", ["follow", "doc_send"]],
  ["reject", "お断り", ["reject"]],
  ["apo", "アポ獲得", ["apo"]],
  ["stop", "禁止・窓口一本化・問い合わせ", ["ban", "single", "inquiry"]],
];
const mcoKeys = (v) => [...new Set(String(v || "").split("|").flatMap((g) => (MCO_GROUPS.find((x) => x[0] === g) || [, , []])[2]))].join("|");

// 1行を画面に出す形にする（data を丸ごと返さない）
//   mc＝MOCHICALL のそのリードの記録（callsOf の答え）。SF から取り込んだリストの行は、BALES のステージ・架電結果・活動の項目が
//   もともと空なので（2026-12-18 福井さん「リストを見せる人の表が白紙」）、MOCHICALL の記録と SF の状況で埋める。BALES の値があればそちらを先に出す
export function shapeRow(r, now = Date.now(), mc = null) {
  const mcNext = mc && !mc.done && mc.next_at ? new Date(mc.next_at).toISOString() : "";
  const mcLast = mc && mc.last_at ? new Date(mc.last_at).toISOString() : "";
  return {
    k: r.__k, l: r.__l,
    company: pick(r, "companyName", "company_name"),
    tel: pick(r, "companyTel1", "company_tel1", "personalTel", "personal_tel"),
    person: pick(r, "targetName", "target_name"),
    pos: cut(pick(r, "position", "targetPosition", "target_position"), 40),
    email: cut(pick(r, "email", "targetEmail", "target_email"), 80),
    stage: pick(r, "lastLeadStageName", "last_lead_stage_name"),
    sfStatus: pick(r, "status") || String((r.__sf && r.__sf.status) || ""),
    result: (mc && mc.last_outcome && OUT_LABEL[mc.last_outcome]) || pick(r, "callResult", "call_result"),
    tries: mc ? Number(mc.attempts || 0) : null,
    lastAt: mcLast || pick(r, "lastActivityAt", "last_activity_at"),
    lastNote: cut((mc && mc.memo) || pick(r, "lastActivityComment", "last_activity_comment"), 200),
    next: mcNext || nextAt(r, now),
    src: pick(r, "leadSources.0.name", "leadSource", "lead_source"),
    apo: r.__apo == null ? null : r.__apo,
  };
}
// そのページの行に結びつく MOCHICALL のリードと、いちばん新しいメモを読む（1ページ＝200件まで。2回の問い合わせで済ませる）
//   行とリードは src_key（リストの鍵|行の鍵）か SF のリード ID でつながる（SF から取り込んだ行は、別の取り込みから入ったリードが多く、SF のリード ID でしか当たらない）。
//   同じ行に複数のリードが当たったら、いちばん最近かけたものを出す。重複でまとめたリード（dup_of）は後ろに回す
export async function dbCallsOf(rows) {
  const out = new Map(); if (!P() || !rows.length) return out;
  const sk = rows.map((r) => `${r.__l}|${r.__k}`);
  const sfOf = (r) => { const v = pick(r, "sfLeadId", "sf_lead_id") || (/^00Q[0-9A-Za-z]{12}([0-9A-Za-z]{3})?$/.test(String(r.__k)) ? String(r.__k) : ""); return v; };
  const sf = [...new Set(rows.map(sfOf).filter(Boolean))];
  const leads = (await P().query(`SELECT id, src_key, sf_lead_id, last_outcome, last_at, next_at, attempts, done, dup_of FROM mc_call_leads
    WHERE src_key = ANY($1::text[]) OR (sf_lead_id IS NOT NULL AND sf_lead_id = ANY($2::text[]))`, [sk, sf])).rows;
  if (!leads.length) return out;
  const memo = new Map((await P().query(`SELECT DISTINCT ON (lead_id) lead_id, memo FROM mc_call_logs
    WHERE lead_id = ANY($1::int[]) AND NOT undone AND COALESCE(memo, '') <> '' ORDER BY lead_id, created_at DESC`, [leads.map((x) => x.id)])).rows.map((x) => [x.lead_id, x.memo]));
  const better = (a, b) => !a || (a.dup_of != null && b.dup_of == null) || ((a.dup_of == null) === (b.dup_of == null) && (Date.parse(b.last_at || 0) || 0) > (Date.parse(a.last_at || 0) || 0));
  for (const r of rows) {
    const key = `${r.__l}|${r.__k}`, id = sfOf(r); let best = null;
    for (const x of leads) if (x.src_key === key || (id && x.sf_lead_id === id)) if (better(best, x)) best = x;
    if (best) out.set(key, { ...best, memo: memo.get(best.id) || "" });
  }
  return out;
}
// 見られる絞り込み（すべて＝アーカイブ以外・追いかけ・今日の分・アーカイブ）。それ以外は「すべて」に寄せる
const STG_OK = new Set(["", "followup", "today", "archive"]);

// deps：
//   guard / adminOnly … mccall.js の包み（ログインの確かめ・エラーの返し方をそろえる）
//   isAdmin(req) … 架電の管理者か
//   isMcIntern(email) … MOCHICALL だけの人か（管理者の画面で候補に並べる）
//   nameMap() … メール → kinbot の名前
//   ownerOf(email) … { listKey, col, name }（リスト管理の主のリスト・所有者の列・その人の所有者としての名前）
//   store・rowsOf … 試験で差し替える（ふだんは DB）
export function registerMcListOpen(app, deps) {
  const { guard, adminOnly, isAdmin, isMcIntern, nameMap, ownerOf } = deps;
  const store = deps.store || dbStore;
  const rowsOf = deps.rowsOf || mcBalesRows;
  const callsOf = deps.callsOf || dbCallsOf;
  const srcsOf = deps.srcsOf || mcBalesSources;
  const me = (req) => String(req.user || "").toLowerCase();

  // 本人が開けるか（画面の左の「リスト管理」を出すかどうか）
  app.get("/api/mccall/list-open/me", guard(async (req, res) => {
    const listed = (await store.list()).has(me(req));
    res.json({ ok: true, open: listed || !!isAdmin(req), listed });
  }));

  // 管理者：だれに開くかの一覧（MOCHICALL だけの人＋もう開いている人）
  app.get("/api/mccall/list-open", adminOnly(async (req, res) => {
    const open = await store.list(); const names = await nameMap();
    const people = [];
    for (const [email, name] of names) {
      const on = open.has(email);
      if (!on && !(await isMcIntern(email).catch(() => false))) continue;
      people.push({ email, name, open: on });
    }
    // 名前がもう無い（アカウントを消した）人でも、開いたままなら出す（閉じられるように）
    for (const email of open) if (!names.has(email)) people.push({ email, name: email, open: true });
    people.sort((a, b) => Number(b.open) - Number(a.open) || a.name.localeCompare(b.name, "ja"));
    res.json({ ok: true, people });
  }));

  // 管理者：開く・閉じる
  app.put("/api/mccall/list-open", adminOnly(async (req, res) => {
    const email = String((req.body && req.body.email) || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) return res.status(400).json({ error: "だれに開くかが分かりません。一覧から人を選び直してください" });
    await store.set(email, !!(req.body && req.body.open), me(req));
    console.log(`[mclistopen] ${me(req)} が ${email} の「自分のリスト」を${req.body && req.body.open ? "開きました" : "閉じました"}`);
    res.json({ ok: true });
  }));

  // 見てよい人か・だれの分か（本人。管理者は who でほかの人の見え方を確かめられる）。見てはいけないときは null（答えはもう返した）
  const whoOf = async (req, res) => {
    const admin = !!isAdmin(req);
    const who = admin && req.query.who ? String(req.query.who).trim().toLowerCase() : me(req);
    if (!admin && !(await store.list()).has(who)) { res.status(403).json({ error: "自分のリストは、管理者が開いた人だけが見られます。見たいときは管理者に頼んでください" }); return null; }
    return who;
  };

  // 絞り込みの選択肢（架電結果のまとまり・その人の担当の会社にあるリードソース）。画面を開いたときに1回だけ読む
  app.get("/api/mccall/my-list/opts", guard(async (req, res) => {
    const who = await whoOf(req, res); if (who == null) return;
    const o = await ownerOf(who);
    let srcs = [];
    if (o && o.listKey && o.name) srcs = (await srcsOf(o.listKey, { col: o.col, val: o.name }).catch(() => [])).map((x) => ({ v: x.v, n: Number(x.n || 0) })).filter((x) => x.v);
    res.json({ ok: true, mco: MCO_GROUPS.map(([k, l]) => ({ k, l })), srcs });
  }));

  // 本人の担当の会社を全件（ページごと）。管理者は who でほかの人の見え方を確かめられる
  app.get("/api/mccall/my-list", guard(async (req, res) => {
    const who = await whoOf(req, res); if (who == null) return;
    const o = await ownerOf(who);
    if (!o || !o.listKey) return res.json({ ok: true, owner: "", total: 0, rows: [], why: "リスト管理にまだリストがありません" });
    if (!o.name) return res.json({ ok: true, owner: "", total: 0, rows: [], why: "リスト管理の所有者の名前と、あなたのアカウントが結びついていません。管理者に、名簿へのメールの登録を頼んでください" });
    const stg = STG_OK.has(String(req.query.stg || "")) ? String(req.query.stg || "") : "";
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);   // 1回に読むのは200件まで（全件は次のページで）
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const q = String(req.query.q || "").trim().slice(0, 80);
    const sort = req.query.sort === "apo" ? "apo" : "";
    //   架電結果（MOCHICALL の最後の結果のまとまり）とリードソースでも絞れる（2026-12-18 福井さん）。知らない値は無視する
    const mco = mcoKeys(req.query.mco);
    const src = String(req.query.src || "").split("|").map((x) => x.trim().slice(0, 80)).filter(Boolean).slice(0, 20).join("|");
    const got = await rowsOf(o.listKey, { col: o.col, val: o.name, q, stg, offset, limit, sort, ...(mco ? { mco } : {}), ...(src ? { src } : {}) });
    const now = Date.now(); const list = got.rows || [];
    //   MOCHICALL の記録が読めなくても、表は出す（結果・メモの列が空になるだけ）
    const mc = await callsOf(list).catch((e) => { console.warn("[mclistopen] MOCHICALL の記録を読めませんでした:", e.message); return new Map(); });
    res.json({ ok: true, owner: o.name, total: got.total, offset, limit, rows: list.map((r) => shapeRow(r, now, mc.get(`${r.__l}|${r.__k}`) || null)) });
  }));
}
