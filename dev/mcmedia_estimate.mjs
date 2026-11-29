// 手元の DB に読み込んだ掲載企業と、リードの CSV（全リード統合など）を本番と同じ判定で突き合わせ、何件埋まるかを数える（数だけ出す）。
//   DATABASE_URL=... node dev/mcmedia_estimate.mjs <CSV> [--sample 結果の一部を書く先.csv]
//   CSV の列は「会社名」「電話」「Webサイト」「都道府県」を含む名前で探す。「統合_新卒」の列があれば、これまでの新卒の根拠との重なりも数える
import fs from "node:fs";
const db = await import("../server/db.js"); await db.initDb();
const M = await import("../server/mcmedia.js");
const { phoneKey, webKey } = await import("../server/mccall.js");
const P = db.dbPool();

function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; } else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const file = process.argv[2]; const so = process.argv.indexOf("--sample");
const rows = parseCsv(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
const head = rows.shift(); const col = (re) => head.findIndex((h) => re.test(h));
const C = { name: col(/会社名$/), tel: col(/会社情報：電話$|^電話/), web: col(/Webサイト/), pref: col(/都道府県/), ng: col(/タグ：統合_新卒$/) };
console.log("列", C);
const corpus = new Map();
for (const r of (await P.query(`SELECT media, mkey, company, pref, phone, web, url, grad FROM mc_media_corpus`)).rows) { if (!corpus.has(r.mkey)) corpus.set(r.mkey, []); corpus.get(r.mkey).push(r); }
const names = {}; for (const m of (await import("../server/mcmediacatalog.js")).MEDIA) names[m.id] = m.name;
const cnt = { total: 0, yes: 0, basis: {}, note: 0, intern: 0, byMedia: {}, ngTag: 0, ngTagYes: 0, yesNoTag: 0 };
const sample = [];
for (const r of rows) {
  if (!r[C.name]) continue; cnt.total++;
  const k = M.mediaKey(r[C.name]); const hits = k.length >= 3 ? corpus.get(k) : null;
  const v = M.judgeLead({ phones: [phoneKey(r[C.tel])].filter(Boolean), webs: [webKey(r[C.web])].filter(Boolean), pref: r[C.pref] || "" }, hits, names);
  const tag = C.ng >= 0 && String(r[C.ng] || "").trim() !== "";
  if (tag) cnt.ngTag++;
  if (v && v.st === "有") { cnt.yes++; cnt.basis[v.basis] = (cnt.basis[v.basis] || 0) + 1; for (const m of v.media) cnt.byMedia[m.name] = (cnt.byMedia[m.name] || 0) + 1; if (tag) cnt.ngTagYes++; else cnt.yesNoTag++;
    if (sample.length < 300 && Math.random() < 0.01) sample.push([r[C.name], r[C.pref], v.basis, v.media.map((m) => `${m.name}:${(hits.find((h) => h.media === m.id) || {}).company}`).join(" / ")]); }
  else if (v && v.note) { if (/長期インターン/.test(v.note)) cnt.intern++; else cnt.note++; }
}
cnt.byMedia = Object.fromEntries(Object.entries(cnt.byMedia).sort((a, b) => b[1] - a[1]));
console.log(JSON.stringify(cnt, null, 1));
if (so > 0) fs.writeFileSync(process.argv[so + 1], "﻿リードの社名,都道府県,根拠,媒体:媒体側の社名\n" + sample.map((x) => x.map((v) => `"${String(v || "").replace(/"/g, '""')}"`).join(",")).join("\n"));
await P.end();
