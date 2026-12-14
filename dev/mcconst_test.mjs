// 決まった言葉の一覧（server/mcconst.js）の試験。DB・通信なし。node dev/mcconst_test.mjs
// 2026-12-10 データ構造の整理 第2弾：都道府県（5か所）と架電の結果（REACH・AUTO_RETRY・FINAL）の写しを mcconst.js に1つにした。
// 移す前の中身と同じかを、git の1つ前の版（移す前の mccall.js・mcseg.js ほか）から読んで比べる。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as K from "../server/mcconst.js";

let n = 0, ng = 0;
const t = async (name, fn) => { n++; try { await fn(); } catch (e) { ng++; console.log("NG", name, "\n   ", String(e.message).split("\n")[0]); } };
// 移す前の版：整理を始める前の main（8c371e787。main の歴史に残るので rebase しても消えない）。無ければ（浅い clone など）比べる試験は飛ばす
const BASE = process.env.MCCONST_BASE || "8c371e787";
const old = (f) => { try { return execFileSync("git", ["show", `${BASE}:server/${f}`], { encoding: "utf8", maxBuffer: 64 << 20 }); } catch { return null; } };
const lit = (src, name) => { const i = src.indexOf(name + " = "); const q = src.indexOf('"', i), a = src.indexOf("[", i);
  if (src[i + name.length + 3] === '"') return src.slice(q + 1, src.indexOf('"', q + 1)).split(" ");
  return eval(src.slice(a, src.indexOf("]", a) + 1)); };
const objLit = (src, name) => { const i = src.indexOf(`export const ${name} = {`); const a = src.indexOf("{", i); let d = 0, j = a;
  for (; j < src.length; j++) { if (src[j] === "{") d++; else if (src[j] === "}" && --d === 0) break; } return eval("(" + src.slice(a, j + 1) + ")"); };

await t("都道府県は移す前の5か所の写しと同じ", () => {
  const seg = old("mcseg.js"); if (!seg) return console.log("  （前の版が読めないので飛ばす）");
  assert.equal(K.PREFS.length, 47);
  assert.deepEqual([...K.PREFS], lit(seg, "PREFS"));
  assert.deepEqual([...K.PREFS], lit(old("mcmediafetch.js"), "PREFS"));
  assert.deepEqual([...K.PREFS], lit(old("mcqpolicy.js"), "PREFECTURES"));
  assert.deepEqual([...K.PREFS], lit(old("mcshobomcp.js"), "CS_PREFS"));
  assert.deepEqual([...K.PREF_STEMS], lit(old("mcintent_media.js"), "PREFS"));
});
await t("架電の結果は移す前の mccall.js と同じ", () => {
  const mc = old("mccall.js"); if (!mc) return console.log("  （前の版が読めないので飛ばす）");
  assert.deepEqual(K.REACH, objLit(mc, "REACH"));
  assert.deepEqual([...K.AUTO_RETRY], ["no_answer", "busy", "voicemail", "absent", "closed"]);
  assert.deepEqual([...K.FINAL], ["invalid", "apo", "reject", "ban", "single"]);
});
await t("一覧は書き換えられない（みんなで1つを使うため）", () => { assert.throws(() => { K.PREFS.push("x"); }); assert.throws(() => { K.PREF_STEMS[0] = "x"; }); });
await t("今までの読み口（mcseg・mcmediafetch・mccall）から同じものが読める", async () => {
  assert.equal((await import("../server/mcseg.js")).PREFS, K.PREFS);
  assert.equal((await import("../server/mcmediafetch.js")).PREFS, K.PREFS);
  assert.equal((await import("../server/mccall.js")).REACH, K.REACH);
});
await t("都道府県を使う関数の答えが変わらない", async () => {
  const { prefFromAddress } = await import("../server/mcseg.js"); const { prefOf } = await import("../server/mcmediafetch.js");
  assert.equal(prefFromAddress("東京都新宿区西新宿1-1"), "東京都"); assert.equal(prefFromAddress("大阪市北区梅田"), "大阪府");
  assert.equal(prefOf("本社：北海道札幌市／支店：福岡県"), "北海道");
});
for (const f of ["mcqpolicy", "mcintent_media", "mcshobomcp", "mcfill", "mcmediaads"]) await t("読み込み " + f, () => import(`../server/${f}.js`));
console.log(`mcconst_test: ${n - ng}/${n} 合格`);
process.exit(ng ? 1 : 0);
