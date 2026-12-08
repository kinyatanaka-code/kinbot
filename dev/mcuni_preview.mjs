// 統合リード（mcBalesUniEnsure）の電話の鍵を新しい決まりにしたとき、まとまる件数がどれだけ変わるかの下見＋試験。
//   使い方：node dev/mcuni_preview.mjs           … 試験だけ（DB なし）
//           DATABASE_URL=（手元の使い捨て DB）node dev/mcuni_preview.mjs --db   … 取り込み済みの行で前後の統合リード数を出す（読むだけ・件数だけ・本番には使わない）
//   前の決まり＝10桁以上だけ・+81 はそのまま下10桁。新しい決まり＝+81 を 0 始まりにそろえ、9桁も対象。どちらも「同じ数字だけの番号」は使わない
import assert from "node:assert/strict";
import { companyKeyOf } from "../server/mcmodel_company.js";
import { phoneTail10 } from "../server/mcmodel_phone.js";

export const oldTel = (v) => { const d = String(v || "").normalize("NFKC").replace(/[^0-9]/g, ""); if (d.length < 10) return ""; const t = d.slice(-10); return /^(\d)\1+$/.test(t) ? "" : t; };
// db.js の統合の作り方と同じ（会社名の鍵か電話のどちらかが同じなら1つにつなぐ）。返すのは統合後の件数
export function uniCount(rows, telFn) {
  const par = rows.map((_, i) => i); const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const seen = new Map();
  rows.forEach((r, i) => { const ks = []; const ck = companyKeyOf(r.co); if (ck.length >= 2) ks.push("c" + ck); const t = telFn(r.tel); if (t) ks.push("t" + t);
    for (const k of ks) { if (!seen.has(k)) { seen.set(k, i); continue; } const a = find(seen.get(k)), b = find(i); if (a !== b) { if (a < b) par[b] = a; else par[a] = b; } } });
  return rows.filter((_, i) => find(i) === i).length;
}

if (process.argv[1] && process.argv[1].endsWith("mcuni_preview.mjs")) {
  if (!process.argv.includes("--db")) {
    // ---- 試験（DB なし）：新しい決まりは、前にまとまっていたものを離さず、まとまる向きにしか動かない ----
    let n = 0; const t = (name, fn) => { n++; fn(); console.log("ok ", name); };
    const R = (co, tel) => ({ co, tel });
    t("+81 形式と 0 始まりが1件にまとまる（前は別々）", () => {
      const rows = [R("甲商事", "03-1234-5678"), R("乙工業", "+81 3 1234 5678")];
      assert.equal(uniCount(rows, oldTel), 2); assert.equal(uniCount(rows, phoneTail10), 1);
    });
    t("9桁の番号どうしも同じならまとまる（前は対象外）", () => {
      const rows = [R("丙", "012-345-678"), R("丁", "012345678")];
      assert.equal(uniCount(rows, oldTel), 2); assert.equal(uniCount(rows, phoneTail10), 1);
    });
    t("同じ数字だけの仮の番号ではまとまらない（前と同じ）", () => {
      const rows = [R("A社", "0000000000"), R("B社", "0000000000"), R("C社", "1111111111"), R("D社", "1111111111")];
      assert.equal(uniCount(rows, oldTel), 4); assert.equal(uniCount(rows, phoneTail10), 4);
    });
    t("会社名の鍵が同じなら、電話が違っても前と同じにまとまる", () => {
      const rows = [R("株式会社戊己商会", "03-1111-2222"), R("戊己商会(株)", "06-3333-4444")];
      assert.equal(uniCount(rows, oldTel), 1); assert.equal(uniCount(rows, phoneTail10), 1);
    });
    t("0 始まりの普通の番号だけの集まりでは、前と同じ結果（増えも減りもしない）", () => {
      const rows = []; for (let i = 0; i < 300; i++) rows.push(R(`会社${i % 120}`, `0${3 + (i % 7)}-${1000 + (i % 90)}-${2000 + (i % 55)}`));
      assert.equal(uniCount(rows, oldTel), uniCount(rows, phoneTail10));
    });
    t("どんな集まりでも、新しい決まりの統合数は前より増えない（二重に別件として残らない）", () => {
      let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const pool = ["03-1234-5678", "+81312345678", "0312345678", "090-1111-2222", "+819011112222", "012345678", "0120-123-456", "0000000000", ""];
      for (let k = 0; k < 200; k++) {
        const rows = []; const m = 5 + Math.floor(rnd() * 25);
        for (let i = 0; i < m; i++) rows.push(R(`社${Math.floor(rnd() * 8)}`, pool[Math.floor(rnd() * pool.length)]));
        assert.ok(uniCount(rows, phoneTail10) <= uniCount(rows, oldTel), `集まり ${k}`);
      }
    });
    console.log(`mcuni_preview 試験: ${n}/${n} 合格`);
  } else {
    const url = process.env.DATABASE_URL || "";
    if (!/localhost|127\.0\.0\.1/.test(url)) { console.log("DATABASE_URL に、手元（localhost）の使い捨ての PostgreSQL を指定してください。本番にはつなぎません。"); process.exit(1); }
    const pg = (await import("pg")).default; const pool = new pg.Pool({ connectionString: url });
    const rows = (await pool.query(`SELECT COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co,
      COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel FROM mochica_bales_rows r`)).rows;
    const a = uniCount(rows, oldTel), b = uniCount(rows, phoneTail10);
    console.log(`生リード ${rows.length} 件 → 統合リード 前 ${a} 件・新しい決まり ${b} 件（変わる件数 ${a - b}）`); await pool.end();
  }
}
