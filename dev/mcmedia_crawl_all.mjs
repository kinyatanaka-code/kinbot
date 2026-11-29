// 読める媒体を全部、本番と同じ runMedia で手元の DB に読み込む（通しの確かめ用。本番では定期処理が1つずつ読む）。
//   DATABASE_URL=postgres://...?sslmode=disable node dev/mcmedia_crawl_all.mjs [id ...]
//   媒体ごとの結果を1行ずつ出す。マイナビは社名の分からない会社を開く分（2分に1社）を待つと長いので、MCMEDIA_SKIP に入れて後回しにできる
import { MEDIA } from "../server/mcmediacatalog.js";
import { ADAPTERS } from "../server/mcmediaads.js";
const db = await import("../server/db.js"); await db.initDb();
const M = await import("../server/mcmedia.js");
await M.mediaStatus();
const only = process.argv.slice(2); const skip = new Set(String(process.env.MCMEDIA_SKIP || "").split(",").filter(Boolean));
for (const m of MEDIA) {
  if (only.length && !only.includes(m.id)) continue; if (skip.has(m.id)) continue;
  const a = ADAPTERS[m.id]; if (!a || a.kind !== "list") continue;
  const t0 = Date.now();
  try { const r = await M.runMedia(m.id, { by: "dev" }); console.log(`RESULT ${m.id}\t${r.status}\t${r.n}\t${r.pages}\t${Math.round((Date.now() - t0) / 1000)}s\t${r.error || ""}`); }
  catch (e) { console.log(`RESULT ${m.id}\tthrow\t0\t0\t${Math.round((Date.now() - t0) / 1000)}s\t${e.message}`); }
}
await db.dbPool().end();
