// SHOBO ダッシュボードのインサイドを、架空のデータで手元に描く（2026-12-22）。
//   なぜ：本番の数字を手元に持ち出さずに、並び・色・タブの切り替えを目で確かめるため。
//   使い方： node dev/mcdash_inside_preview.mjs <出す html> [空] → できた html をブラウザで開く（#is・#is-talk・#is-pace・#is-days・#is-quality）
import { readFileSync, writeFileSync } from "node:fs";
import { summarize } from "../server/mccallana.js";
const out = process.argv[2], empty = process.argv[3] === "空";
if (!out) { console.error("出す html の場所を付けてください"); process.exit(1); }
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const AS = "2026-12-22", names = ["青木", "井上", "上田", "江口", "小川", "加藤", "木村", "工藤"];
const is = names.map((n) => ({ zoom: n + " 太郎", sf: n + "太郎", name: n }));
const days = []; for (let t = Date.parse("2026-11-01"); t <= Date.parse(AS); t += 864e5) { const d = new Date(t); if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10)); }
const shifts = {}, log = {}, pace = {}, rows = [];
is.forEach((p, i) => { shifts[p.name] = {}; log[p.zoom] = {}; pace[p.zoom] = {};
  for (let d = 1; d <= 31; d++) if (rnd() < 0.7) shifts[p.name]["2026-12-" + String(d).padStart(2, "0")] = "A";
  for (const day of days) { if (day >= "2026-12-01" ? !shifts[p.name][day] : rnd() < 0.4) continue;
    const n = 45 + Math.floor(rnd() * 60) - i * 4; let per = 0, apo = 0;
    for (let k = 0; k < n; k++) {
      const reached = rnd() < 0.07 + i * 0.012, dur = reached ? 20 + rnd() * 400 : rnd() * 40, noRec = i === 5 && rnd() < 0.65;
      const dims = reached ? ["卒年", "採用人数", "検討時期", "課題", "媒体", "ATS"].filter(() => rnd() < 0.3) : [];
      const status = reached ? pick(["断り", "断り", "前向き", "担当者と会話"]) : pick(["未接続", "未接続", "未接続", "受付ブロック", "リスト不備"]);
      if (reached) per++; const won = reached && rnd() < 0.07; if (won) apo++;
      rows.push({ day, person: p.name, dur, ok: dur > 5, memo: noRec ? null : { src: "mochicall", c: { status, reached, dims, reasons: status === "断り" ? [pick(["時期が合わない", "他社を利用中", "予算がない", "理由の記載なし"])] : [], schedule: reached && rnd() < 0.35, hot: dims.length > 2, schedSrc: reached ? "call" : "", rebJudged: reached, refCall: status === "断り", rebut: status === "断り" && rnd() < 0.3 } } });
    }
    log[p.zoom][day] = [n, per * 2, per, apo, n, per * 2, per, 0, 0];
    pace[p.zoom][day] = { calls: n, answered: Math.round(n * 0.6), talkSec: n * 45, rePress: 1, endGaps: Array.from({ length: n - 1 }, () => 20 + rnd() * 200).concat(3000), startGaps: Array.from({ length: n - 1 }, () => 60 + rnd() * 200) };
  } });
rows.push(...Array.from({ length: 12 }, () => ({ day: AS, person: "営業の人", dur: 100, ok: true, memo: { src: "bales", c: { status: "未接続", reached: false, dims: [], reasons: [] } } })));
const deals = [], detail = {};
for (let i = 0; i < 220; i++) { const created = new Date(Date.parse("2026-06-05") + rnd() * 200 * 864e5).toISOString().slice(0, 10), id = "D" + i, won = rnd() < 0.1;
  detail[id] = { id, owner: "営業一郎", created, stage: won ? "08" : pick(["01", "02", "03"]), isWon: won, apoSetter: rnd() < 0.85 ? pick(is).sf : "", appointment: created, employees: 50 + rnd() * 500, contacts: 40 + rnd() * 90, recruitersNum: 3 + rnd() * 20, industry: "製造", purpose: "新卒" };
  if (created >= "2026-12-01") deals.push({ id, owner: "営業一郎", company: "会社" + i, created, lastModified: created, stage: detail[id].stage, status: "open", history: [{ date: created, stage: "01" }] }); }
const DATA = { asOf: AS, holidays: [], staleBefore: "2026-09-01", roster: { sales: [{ key: "営業一郎", name: "営業一郎" }], is }, sf: { deals: empty ? [] : deals, historical: { team: {} } }, detail: { deals: empty ? {} : detail },
  log: { cols: ["calls", "reached", "person", "apo", "uniq", "uniqReached", "uniqHot", "gate", "none"], byOwnerDay: empty ? {} : log }, pace: empty ? null : { byOwnerDay: pace, breakMin: 30, rePressSec: 20 },
  shifts: { shifts: empty ? {} : shifts, hoursByType: { A: 5 }, apoTargetHours: 3 }, sources: {}, notes: [] };
let html = readFileSync(new URL("../public/mcdash.html", import.meta.url), "utf8");
const stub = `window.ROWS=${JSON.stringify(empty ? [] : rows)};window.fetch=async u=>{const q=new URL(u,'http://x').searchParams,f=q.get('from'),t=q.get('to');
  const j={...window.SUM(window.ROWS.filter(r=>r.day>=f&&r.day<=t)),from:f,to:t,builtAt:new Date().toISOString(),sources:{'MOCHICALL の記録':{status:'ok',note:'架空のデータ'}},notes:['架空のデータです']};return new Response(JSON.stringify(j));};`;
// 集計は本物（server/mccallana.js の summarize）を画面の中で動かす。数え方がずれたら気づけるように
const src = readFileSync(new URL("../server/mccallana.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sum = src.slice(src.indexOf("const MIN2 = 120;"), src.indexOf("// ───────── 読み込み（本番のデータ）")).replace("export function summarize", "window.SUM = function summarize");
if (typeof summarize !== "function" || !sum.includes("window.SUM")) throw new Error("集計の部分を取り出せません");
html = html.replace("/*__DATA__*/null", () => JSON.stringify(DATA) + `;{${sum}}${stub}`);
writeFileSync(out, html); console.log("書き出しました", rows.length, "件");
