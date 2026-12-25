// 採用人数を検索なしで読む道（server/mchires.js）の当たり率を、サンプルの会社で測る。DB は使わない・本番には書かない。
//   node dev/mchires_probe.mjs <サンプル.json> [同時に調べる社数=2]
//   サンプル：[{ c: 会社名, site: 公式サイト, media: [新卒媒体の企業ページの URL...] }]（本番の採用人数が空の会社から無作為に選んだもの）
//   出力：道ごとの当たり・若干名・読んだページ数・1社の時間
import fs from "node:fs";
import { readHiresFree, hiresFreeStats, keyOf } from "../server/mchires.js";

const file = process.argv[2];
const conc = Math.max(1, Number(process.argv[3]) || 2);
const rows = JSON.parse(fs.readFileSync(file, "utf8"));
const res = [];
let i = 0;
const t0 = Date.now();
//   ページの待ち（politeGet の間あけ）は unref のタイマーなので、待ちのあいだに node が終わらないよう保つ
const keep = setInterval(() => {}, 1000);
async function worker() {
  while (i < rows.length) {
    const x = rows[i++];
    const s = Date.now();
    const r = await readHiresFree({ company: x.c, key: keyOf(x.c), site: x.site, mailDomain: x.mail, media: x.media || [] }).catch((e) => ({ err: String(e.message || e) }));
    res.push({ c: x.c, hasSite: !!x.site, hasMail: !x.site && !!x.mail, hasMedia: (x.media || []).length > 0, ms: Date.now() - s, ...r });
    const h = r.hires;
    console.log(`${res.length}/${rows.length} ${x.c.slice(0, 20)} → ${h ? `${h.n}名 ${h.year} ${h.kind} ${h.src} ${h.raw}` : r.few ? `若干名 ${r.few.src}` : "なし"}（${r.pages}枚・${Math.round((Date.now() - s) / 1000)}秒）`);
  }
}
await Promise.all(Array.from({ length: conc }, worker));
clearInterval(keep);
const by = (f) => { const g = res.filter(f); return { n: g.length, hit: g.filter((x) => x.hires).length, few: g.filter((x) => !x.hires && x.few).length }; };
const src = {};
for (const x of res) if (x.hires) { const k = /新卒媒体/.test(x.hires.src) ? x.hires.src.replace(/（.*/, "") : "公式サイト"; src[k] = (src[k] || 0) + 1; }
const out = {
  n: res.length, hit: res.filter((x) => x.hires).length, few: res.filter((x) => !x.hires && x.few).length,
  withMedia: by((x) => x.hasMedia), siteOnly: by((x) => x.hasSite && !x.hasMedia), mailOnly: by((x) => x.hasMail && !x.hasMedia), neither: by((x) => !x.hasSite && !x.hasMail && !x.hasMedia),
  bySrc: src, pages: res.reduce((a, x) => a + (x.pages || 0), 0), avgSec: Math.round(res.reduce((a, x) => a + x.ms, 0) / Math.max(1, res.length) / 100) / 10,
  wallSec: Math.round((Date.now() - t0) / 1000), fetch: hiresFreeStats,
  kinds: res.filter((x) => x.hires).reduce((a, x) => { a[x.hires.kind] = (a[x.hires.kind] || 0) + 1; return a; }, {}),
  small: res.filter((x) => x.hires && x.hires.n < 6).length,
};
console.log(JSON.stringify(out, null, 1));
fs.writeFileSync(file.replace(/\.json$/, "") + ".result.json", JSON.stringify(res, null, 1));
