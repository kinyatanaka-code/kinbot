// MOCHICA の画面の「その人ごとの設定」を覚える（2026-12-01 福井さん「リスト管理の表示項目を SF みたいに・ログインした人ごとに」）
//   いまはリスト管理の表の表示項目（bales-cols）だけ。ブラウザに覚えると、別のパソコンで開いたときに選び直しになるので、
//   ログインした人ごとに DB に置く。1人1設定で1行（mc_ui_prefs）。
//   読むのは画面を開いたときの1回（画面が覚えておく）、書くのは「保存」を押したときだけ。AI も外のサービスも呼ばない。
import { dbPool } from "./db.js";

// 覚えてよい設定の名前と、中身のそろえ方。知らない名前は断る（DB に何でも溜めないように）
const MAX_COLS = 30;   // 画面（public/mccols.js MAX）と同じ数
export function cleanCols(v) {
  if (!Array.isArray(v)) return null;
  const out = [], seen = new Set();
  for (const x of v) {
    const key = String((x && x.key) || "").trim().slice(0, 200); if (!key || seen.has(key)) continue;
    seen.add(key); out.push({ key, label: String((x && x.label) || key).trim().slice(0, 80) });
    if (out.length >= MAX_COLS) break;
  }
  return out.length ? out : null;
}
// コールモード（2026-12-05 福井さん「架電結果入力したら自動で次の架電が始まるコールモード」）のオン・オフ。
//   2026-12-06 福井さん（オーナー決定）：かける人は自分でオン・オフを変えられない。架電の管理者が、リスト管理のメンバー別から人ごとに決める。
//   発信までの秒数は選ばせず3秒で固定（画面 public/mccm.js）。まだ決めていない人は行が無い＝オフ。
//   置き場所はほかの「その人ごとの設定」と同じ mc_ui_prefs（who＝その人のメール）。だれがいつ変えたかは val の by・at と、mc_callmode_log に残す
export function cleanCallMode(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return { on: v.on === true };
}
const KEYS = { "bales-cols": cleanCols, callmode: cleanCallMode, blind: cleanCallMode };
// 本人が自分では変えられない設定（管理者だけが、下の専用の API から変える）
const ADMIN_SET = { callmode: "コールモードのオン・オフは、管理者がリスト管理の「メンバー別」で決めます。変えたいときは管理者に頼んでください。",
  blind: "過去の履歴を伏せるかどうかは、管理者がリスト管理の「メンバー別」で決めます。変えたいときは管理者に頼んでください。" };

// 人ごとの「過去の履歴を伏せる」（2026-12-09 福井さん「小賀坂さんの MOCHICALL には架電履歴を出さない。kincall 準拠で」）。
//   オンの人は、どのリストでも架電画面の「これまで」が自分の記録だけになる（決まりは mcblind.js の person）。
//   架電画面を開くたびに読むので、1分だけ覚えておく（DB を何度も読まないため）。管理者が変えたらすぐ忘れる
let _blindMemo = null, _blindAt = 0;
export async function blindPersonOf(email, pool = null) {
  const who = String(email || "").trim().toLowerCase(); if (!who) return false;
  const P = pool || dbPool(); if (!P) return false;
  if (!_blindMemo || Date.now() - _blindAt > 60e3) {
    const rows = (await P.query(`SELECT who, val FROM mc_ui_prefs WHERE key='blind'`).catch(() => ({ rows: [] }))).rows;
    _blindMemo = new Set(rows.filter((r) => r.val && r.val.on === true).map((r) => String(r.who).toLowerCase())); _blindAt = Date.now();
  }
  return _blindMemo.has(who);
}

export function registerMcPrefs(app, { guard, me, pool, isAdmin = () => false }) {
  const P = () => pool || dbPool();
  let _ready = null;
  const ready = () => (_ready ||= P().query(`CREATE TABLE IF NOT EXISTS mc_ui_prefs (who TEXT NOT NULL, key TEXT NOT NULL, val JSONB, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (who, key))`).catch((e) => { _ready = null; throw e; }));
  const pick = (req, res) => {
    const key = String(req.params.key || "");
    if (!KEYS[key]) { res.status(400).json({ error: "この設定は覚えられません。画面を読み直してください。" }); return null; }
    if (!P()) { res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度押してください。" }); return null; }
    return key;
  };
  // 自分の設定を読む（まだ選んでいなければ val は null。画面はおすすめの並びを使う）
  app.get("/api/mccall/ui-prefs/:key", guard(async (req, res) => {
    const key = pick(req, res); if (!key) return;
    await ready();
    const r = await P().query(`SELECT val, updated_at FROM mc_ui_prefs WHERE who=$1 AND key=$2`, [me(req), key]);
    res.json({ ok: true, key, val: r.rows[0] ? r.rows[0].val : null, at: r.rows[0] ? r.rows[0].updated_at : null });
  }));
  // 自分の設定を保存する。val が空（null・空の並び）なら行を消して、おすすめの並びに戻す
  app.put("/api/mccall/ui-prefs/:key", guard(async (req, res) => {
    const key = pick(req, res); if (!key) return;
    if (ADMIN_SET[key]) return res.status(403).json({ error: ADMIN_SET[key] });
    const raw = req.body ? req.body.val : null;
    if (JSON.stringify(raw ?? null).length > 20000) return res.status(413).json({ error: "項目が多すぎます。表示する項目を減らしてから保存してください。" });
    const val = raw == null ? null : KEYS[key](raw);
    if (raw != null && !val && !(Array.isArray(raw) && !raw.length)) return res.status(400).json({ error: "保存する形が違います。画面を読み直してから、もう一度選んでください。" });
    await ready();
    if (!val) await P().query(`DELETE FROM mc_ui_prefs WHERE who=$1 AND key=$2`, [me(req), key]);
    else await P().query(`INSERT INTO mc_ui_prefs (who, key, val, updated_at) VALUES ($1, $2, $3::jsonb, now())
      ON CONFLICT (who, key) DO UPDATE SET val = EXCLUDED.val, updated_at = now()`, [me(req), key, JSON.stringify(val)]);
    res.json({ ok: true, key, val });
  }));
  // ---- コールモードのオン・オフ（管理者が人ごとに決める）----
  //   読む：リスト管理のメンバー別に出すため、決めてある人の一覧を返す（だれでも見られる。変えた人・日時は管理者にだけ返す）
  //   変える：架電の管理者だけ。変えるたびに mc_callmode_log に「だれの・オンかオフか・だれが・いつ」を1行足す（消さない）
  let _logReady = null;
  const logReady = () => (_logReady ||= P().query(`CREATE TABLE IF NOT EXISTS mc_callmode_log (id BIGSERIAL PRIMARY KEY, who TEXT NOT NULL, is_on BOOLEAN NOT NULL, by TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now())`).catch((e) => { _logReady = null; throw e; }));
  app.get("/api/mccall/callmode/members", guard(async (req, res) => {
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度開いてください。" });
    await ready(); const admin = !!isAdmin(req);
    const rows = (await P().query(`SELECT who, val, updated_at FROM mc_ui_prefs WHERE key='callmode'`)).rows;
    const map = {};
    for (const r of rows) { const v = r.val || {}; map[r.who] = admin ? { on: v.on === true, by: v.by || "", at: v.at || r.updated_at } : { on: v.on === true }; }
    res.json({ ok: true, admin, map });
  }));
  app.post("/api/mccall/callmode/member", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "コールモードのオン・オフを変えられるのは、架電の管理者だけです。" });
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度押してください。" });
    const b = req.body || {}; const who = String(b.email || "").trim().toLowerCase().slice(0, 200);
    // \s（空白）の「\」が抜けて [^s@] になり、英字の s を含むメールの人をオンにできなかった（2026-12-07）
    if (!/^[^\s@]+@[^\s@]+$/.test(who)) return res.status(400).json({ error: "だれのコールモードかが分かりません（kinbot のアカウントのメールが要ります）。画面を読み直してください。" });
    if (typeof b.on !== "boolean") return res.status(400).json({ error: "オンかオフかを選んでください。" });
    await ready(); await logReady();
    const val = { on: b.on, by: me(req), at: new Date().toISOString() };
    await P().query(`INSERT INTO mc_ui_prefs (who, key, val, updated_at) VALUES ($1, 'callmode', $2::jsonb, now())
      ON CONFLICT (who, key) DO UPDATE SET val = EXCLUDED.val, updated_at = now()`, [who, JSON.stringify(val)]);
    await P().query(`INSERT INTO mc_callmode_log (who, is_on, by) VALUES ($1, $2, $3)`, [who, b.on, me(req)]);
    console.log(`[mccall] コールモード：1人を${b.on ? "オン" : "オフ"}にしました（管理者の操作）`);   // だれの分かは mc_callmode_log に残す（ログにメールを出さない）
    res.json({ ok: true, email: who, ...val });
  }));
  // ---- 過去の履歴を伏せる（管理者が人ごとに決める。2026-12-09）----
  //   コールモードと同じ形：読むのはだれでも（変えた人・日時は管理者にだけ）、変えるのは架電の管理者だけ。
  //   だれがいつ変えたかは val の by・at と mc_blind_log に残す（消さない）
  let _bLogReady = null;
  const bLogReady = () => (_bLogReady ||= P().query(`CREATE TABLE IF NOT EXISTS mc_blind_log (id BIGSERIAL PRIMARY KEY, who TEXT NOT NULL, is_on BOOLEAN NOT NULL, by TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now())`).catch((e) => { _bLogReady = null; throw e; }));
  app.get("/api/mccall/blind/members", guard(async (req, res) => {
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度開いてください。" });
    await ready(); const admin = !!isAdmin(req);
    const rows = (await P().query(`SELECT who, val, updated_at FROM mc_ui_prefs WHERE key='blind'`)).rows;
    const map = {};
    for (const r of rows) { const v = r.val || {}; map[r.who] = admin ? { on: v.on === true, by: v.by || "", at: v.at || r.updated_at } : { on: v.on === true }; }
    res.json({ ok: true, admin, map });
  }));
  app.post("/api/mccall/blind/member", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "過去の履歴を伏せるかどうかを変えられるのは、架電の管理者だけです。" });
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度押してください。" });
    const b = req.body || {}; const who = String(b.email || "").trim().toLowerCase().slice(0, 200);
    if (!/^[^\s@]+@[^\s@]+$/.test(who)) return res.status(400).json({ error: "だれの設定かが分かりません（kinbot のアカウントのメールが要ります）。画面を読み直してください。" });
    if (typeof b.on !== "boolean") return res.status(400).json({ error: "伏せるか見せるかを選んでください。" });
    await ready(); await bLogReady();
    const val = { on: b.on, by: me(req), at: new Date().toISOString() };
    await P().query(`INSERT INTO mc_ui_prefs (who, key, val, updated_at) VALUES ($1, 'blind', $2::jsonb, now())
      ON CONFLICT (who, key) DO UPDATE SET val = EXCLUDED.val, updated_at = now()`, [who, JSON.stringify(val)]);
    await P().query(`INSERT INTO mc_blind_log (who, is_on, by) VALUES ($1, $2, $3)`, [who, b.on, me(req)]);
    _blindMemo = null;   // すぐ効くように、覚えていた一覧を忘れる
    console.log(`[mccall] 過去の履歴：1人を${b.on ? "伏せる" : "見せる"}にしました（管理者の操作）`);   // だれの分かは mc_blind_log に残す
    res.json({ ok: true, email: who, ...val });
  }));
}
