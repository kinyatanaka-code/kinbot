// 行とリードの結び方（旧 src_key／新 row_id）の同等試験（2026-12-13 福井さん「データの作り直し」段階1・単位3）
//   既存の流れの試験を、旧（既定）と新（MCCALL_ROWID_BOOT=1 で番号を付け、MCCALL_ROWID_READ=1 で番号で読む）の2通りで回し、
//   試験ごとの ok／NG の名前の集まりが同じかを比べる。違う試験があれば、新旧で結果が変わる結合があるということ。
//   使い方：MCCALL_TEST_PGLITE=<PGlite の入ったフォルダ> node dev/mcrowlink_equiv.mjs [試験ファイル名…]
//   既定の試験：リード・行の結合を通る流れの試験（下の TESTS）。1本ずつ順に回す（ポートが決め打ちのため）
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = process.argv.slice(2).length ? process.argv.slice(2) : ["mcmql_flow_test.mjs", "mcxdata_flow_test.mjs", "mccall_flow_test.mjs"];

const run = (file, env) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join("dev", file)], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  const to = setTimeout(() => p.kill(), 20 * 60e3);
  p.on("close", (code) => { clearTimeout(to); resolve({ code, out }); });
});
const names = (out) => { const ok = new Set(), ng = new Set(); for (const l of out.split(/\r?\n/)) { const m = /^(ok|NG|FAIL|PASS)\s+(.*)$/.exec(l.trim()); if (m) (m[1] === "ok" || m[1] === "PASS" ? ok : ng).add(m[2].trim().slice(0, 120)); } return { ok, ng }; };

let bad = 0;
for (const f of TESTS) {
  const a = await run(f, {}), b = await run(f, { MCCALL_ROWID_BOOT: "1", MCCALL_ROWID_READ: "1" });
  const A = names(a.out), B = names(b.out);
  const onlyNew = [...B.ng].filter((x) => !A.ng.has(x)), onlyOld = [...A.ng].filter((x) => !B.ng.has(x));
  const okDiff = [...A.ok].filter((x) => !B.ok.has(x));
  console.log(`${f}：旧 ok ${A.ok.size}／NG ${A.ng.size}　新 ok ${B.ok.size}／NG ${B.ng.size}`);
  if (onlyNew.length || okDiff.length) { bad++; console.log("  新だけで落ちた：", onlyNew.join(" / ") || "(なし)", "\n  旧では ok・新に無い：", okDiff.join(" / ") || "(なし)"); }
  if (onlyOld.length) console.log("  旧だけで落ちた（新は通った）：", onlyOld.join(" / "));
  if (!A.ok.size && !A.ng.size) console.log("  （旧の出力から試験の結果が読み取れませんでした。末尾）", a.out.split(/\r?\n/).slice(-3).join(" | ").slice(0, 300));
}
console.log(bad ? `\n新旧で結果が違う試験が ${bad} 本あります` : "\n新旧で結果が同じでした");
process.exit(bad ? 1 : 0);
