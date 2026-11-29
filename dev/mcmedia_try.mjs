// 媒体の読み取りを手元で試す（DB は使わない）。
//   node dev/mcmedia_try.mjs <媒体の id> [--pages 30] [--items 300] [--out 結果.json]
//   読めた社数・取ったページ数・項目の埋まり方・最初の5社を出す。--pages を大きくすれば全件も読める
import { collect } from "../server/mcmediacollect.js";
import { MEDIA } from "../server/mcmediacatalog.js";
import { ADAPTERS } from "../server/mcmediaads.js";
import fs from "node:fs";

const args = process.argv.slice(2);
const id = args[0];
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
if (!id || !MEDIA.find((m) => m.id === id)) { console.error("媒体の id を指定してください：", MEDIA.map((m) => m.id).join(" ")); process.exit(2); }
const ad = ADAPTERS[id];
const items = []; const t0 = Date.now();
const r = await collect(ad, { maxPages: +opt("--pages", 30), maxItems: +opt("--items", 300), onItem: async (it) => { items.push(it); },
  log: (m) => console.error("  ", m) });
const fill = {}; for (const k of ["url", "pref", "phone", "web", "grad"]) fill[k] = items.length ? Math.round(100 * items.filter((x) => x[k]).length / items.length) + "%" : "-";
const out = { id, kind: ad.kind, how: ad.how || ad.reason, expect: ad.expect, ...r, sec: Math.round((Date.now() - t0) / 1000), fill, sample: items.slice(0, 5) };
console.log(JSON.stringify(out, null, 1));
if (opt("--out")) fs.writeFileSync(opt("--out"), JSON.stringify(items));
