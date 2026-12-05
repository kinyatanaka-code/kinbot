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
// コールモード（2026-12-05 福井さん「架電結果入力したら自動で次の架電が始まるコールモード」）のオン・オフと、発信までの秒数。
//   本人ごとに覚える。まだ選んでいない人は行が無い＝オフ・3秒（画面 public/mccm.js の既定と同じ）
export const CALLMODE_SECS = [0, 3, 5, 10];
export function cleanCallMode(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const sec = Number(v.sec);
  return { on: v.on === true, sec: CALLMODE_SECS.includes(sec) ? sec : 3 };
}
const KEYS = { "bales-cols": cleanCols, callmode: cleanCallMode };

export function registerMcPrefs(app, { guard, me, pool }) {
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
}
