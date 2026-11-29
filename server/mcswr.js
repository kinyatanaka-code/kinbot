// ダッシュボードを待たせずに出すための控え（2026-11-30 福井さん「ダッシュボードの表示を1秒以内に」）
//
// なぜ作ったか：
//   ダッシュボード（/api/mcdash/data）とインサイドの数（/api/mcdash/callana）は、SF・Zoom Phone・シフト表を
//   何十ページもめくって集計するので、作り直しに数十秒かかる。これまでは控えの期限（5分・10分）が切れるたびに、
//   開いた人がその作り直しを最後まで待っていた。デプロイで控えが消えた直後も同じだった。
//   そこで、
//     1. 控えがあれば、古くてもまずそれを返す（画面はすぐ出る）。期限切れなら裏で作り直し、画面があとで差し替える。
//     2. 控えは圧縮した形で持つ（毎回 JSON に直して送らない・送る量を小さくする）。
//     3. 控えを DB（mc_dash_cache）にも置き、デプロイ直後もすぐ出せるようにする。
//   作り直しは今までどおり「だれかが開いたとき」だけ。SF・Zoom を読む回数は増えない（自動で回す処理は足していない）。

import zlib from "node:zlib";
import { promisify } from "node:util";
import { dbPool } from "./db.js";

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const KEEP_DAYS = 14;   // 期間を変えて読んだインサイドの数の控えが DB に溜まり続けないように

let _table = null;
function table() {
  const pool = dbPool();
  if (!pool) return null;
  if (!_table) _table = pool.query(`CREATE TABLE IF NOT EXISTS mc_dash_cache (key text PRIMARY KEY, at timestamptz NOT NULL, meta jsonb, body bytea NOT NULL)`)
    .then(() => pool).catch((e) => { _table = null; throw e; });
  return _table;
}

// key：控えの名前。ttlMs：この時間までは新しいとみなす。build()：中身を作る（オブジェクトを返す）。
// metaOf(data, 作り始めた時刻)：DB に一緒に置く小さな印（例：{ asOf }）。isCurrent(meta)：false なら期限内でも古いとみなす（日付が変わったときなど）。
export function swrCache({ key, ttlMs, build, metaOf = () => ({}), isCurrent = () => true, label = key }) {
  const st = { gz: null, at: 0, meta: null, building: null, restored: null };

  // デプロイ直後の最初の1回だけ、DB に置いた控えを読み戻す
  function restore() {
    if (!dbPool()) return null;   // 起動直後で DB がまだつながっていないときは、次に開かれたときにもう一度試す
    if (!st.restored) st.restored = (async () => {
      const pool = await table(); if (!pool) return;
      const r = (await pool.query(`SELECT at, meta, body FROM mc_dash_cache WHERE key=$1`, [key])).rows[0];
      if (r && !st.gz) Object.assign(st, { gz: r.body, at: +new Date(r.at), meta: r.meta || {} });
    })().catch((e) => console.warn(`[mcswr] ${label} の控えを DB から読めませんでした:`, e.message));
    return st.restored;
  }

  function rebuild() {
    if (st.building) return st.building;
    const p = (async () => {
      const startedAt = Date.now();
      const data = await build();
      const at = Date.now();
      const gz = await gzip(Buffer.from(JSON.stringify({ ...data, cachedAt: new Date(at).toISOString() })));
      const meta = metaOf(data, startedAt) || {};   // 印は作り始めた時点で付ける（日付をまたいで作り終えたとき、新しい日付の印にしない）
      Object.assign(st, { gz, at, meta });
      // DB に置くのは失敗しても画面は困らない（次のデプロイ直後に待つだけ）
      table()?.then((pool) => pool.query(`INSERT INTO mc_dash_cache(key, at, meta, body) VALUES ($1, to_timestamp($2 / 1000.0), $3, $4)
          ON CONFLICT (key) DO UPDATE SET at=EXCLUDED.at, meta=EXCLUDED.meta, body=EXCLUDED.body`, [key, at, meta, gz])
        .then(() => pool.query(`DELETE FROM mc_dash_cache WHERE at < now() - interval '${KEEP_DAYS} days'`)))
        .catch((e) => console.warn(`[mcswr] ${label} の控えを DB に置けませんでした:`, e.message));
    })().finally(() => { if (st.building === p) st.building = null; });
    st.building = p;
    return p;
  }

  // refresh：更新ボタン（30秒以内の連打では作り直さない）。wait：作り直しが終わるまで待って新しい中身を返す。
  // 返す stale が true のときは、古い控えを返していて裏で作り直している。
  async function get({ refresh = false, wait = false } = {}) {
    await restore();
    const age = Date.now() - st.at;
    const fresh = !!st.gz && isCurrent(st.meta || {}) && age <= ttlMs && !(refresh && age > 30000);
    if (fresh) return { gz: st.gz, at: st.at, stale: false };
    // 作り直しの途中で日付が変わったときは、できた中身も前の日付のもの。古い印のまま返し、画面にもう一度取り直させる
    if (!st.gz || wait) { await rebuild(); return { gz: st.gz, at: st.at, stale: !isCurrent(st.meta || {}) }; }
    rebuild().catch((e) => console.warn(`[mcswr] ${label} を作り直せませんでした（古い控えを出し続けます）:`, e.message));
    return { gz: st.gz, at: st.at, stale: true };
  }
  return { get, busy: () => !!st.building };
}

// 圧縮した控えをそのまま送る。圧縮を受け取れない相手には戻してから送る。
export async function sendCached(req, res, c) {
  res.set({ "cache-control": "no-store", "content-type": "application/json; charset=utf-8", vary: "Accept-Encoding",
    "x-cache-stale": c.stale ? "1" : "0", "x-cache-at": new Date(c.at).toISOString(), "access-control-expose-headers": "x-cache-stale, x-cache-at" });
  if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) return res.set("content-encoding", "gzip").send(c.gz);
  return res.send(await gunzip(c.gz));
}
