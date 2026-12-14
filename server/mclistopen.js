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
import { dbPool, mcBalesRows } from "./db.js";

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
// 1行を画面に出す形にする（data を丸ごと返さない）
export function shapeRow(r, now = Date.now()) {
  return {
    k: r.__k, l: r.__l,
    company: pick(r, "companyName", "company_name"),
    tel: pick(r, "companyTel1", "company_tel1", "personalTel", "personal_tel"),
    person: pick(r, "targetName", "target_name"),
    stage: pick(r, "lastLeadStageName", "last_lead_stage_name"),
    result: pick(r, "callResult", "call_result"),
    lastAt: pick(r, "lastActivityAt", "last_activity_at"),
    lastNote: cut(pick(r, "lastActivityComment", "last_activity_comment"), 200),
    next: nextAt(r, now),
    src: pick(r, "leadSources.0.name"),
    apo: r.__apo == null ? null : r.__apo,
  };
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

  // 本人の担当の会社を全件（ページごと）。管理者は who でほかの人の見え方を確かめられる
  app.get("/api/mccall/my-list", guard(async (req, res) => {
    const admin = !!isAdmin(req);
    const who = admin && req.query.who ? String(req.query.who).trim().toLowerCase() : me(req);
    if (!admin && !(await store.list()).has(who)) return res.status(403).json({ error: "自分のリストは、管理者が開いた人だけが見られます。見たいときは管理者に頼んでください" });
    const o = await ownerOf(who);
    if (!o || !o.listKey) return res.json({ ok: true, owner: "", total: 0, rows: [], why: "リスト管理にまだリストがありません" });
    if (!o.name) return res.json({ ok: true, owner: "", total: 0, rows: [], why: "リスト管理の所有者の名前と、あなたのアカウントが結びついていません。管理者に、名簿へのメールの登録を頼んでください" });
    const stg = STG_OK.has(String(req.query.stg || "")) ? String(req.query.stg || "") : "";
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);   // 1回に読むのは200件まで（全件は次のページで）
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const q = String(req.query.q || "").trim().slice(0, 80);
    const sort = req.query.sort === "apo" ? "apo" : "";
    const got = await rowsOf(o.listKey, { col: o.col, val: o.name, q, stg, offset, limit, sort });
    const now = Date.now();
    res.json({ ok: true, owner: o.name, total: got.total, offset, limit, rows: (got.rows || []).map((r) => shapeRow(r, now)) });
  }));
}
