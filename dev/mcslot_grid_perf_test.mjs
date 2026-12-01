// 2週間の空きの一覧表（/api/mccall/slots の grid）が、現場の人数・予定の量で重くならないかを確かめる（2026-12-01 福井さん）
//   一覧表はカレンダーを読み直さず、おすすめと同じ読み取り結果（busy）から作る。ここでは作る部分だけを同じ書き方でまねて測る。
//   使い方: node dev/mcslot_grid_perf_test.mjs
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// FS は多めに見積もって30人（実際は数人）。1人あたり2週間で200件の予定が入っているとする
const members = rowsOf(SCALE.users || 30, (i) => ({ email: `fs${i}@example.com`, name: `FS${i}`, team: i % 2 ? "A" : "B" }));
const now = Date.now();
const busy = new Map(members.map((m, i) => [m.email, rowsOf(200, (k) => { const s = now + ((k * 97 + i * 13) % (16 * 24)) * 3600e3; return [s, s + 3600e3]; })]));
const freeAt = (t, mins) => members.filter((m) => { const b = busy.get(m.email); return Array.isArray(b) && !b.some(([bs, be]) => bs < t + mins * 60e3 && be > t); });

function buildGrid() {
  const today = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime(); const days = [];
  for (let d = 1; d <= 15; d++) {
    const day = today + d * 86400e3; const wd = new Date(day).getDay(); if (wd === 0 || wd === 6) continue;
    const slots = []; for (let h = 10; h < 18; h++) { const t = day + h * 3600e3; slots.push({ t, h, free: freeAt(t, 60) }); }
    days.push({ day, week: d <= 7 ? 1 : 2, slots });
  }
  return days.map((d) => ({ week: d.week, cells: d.slots.map((s) => ({ at: new Date(s.t).toISOString(), freeN: s.free.length, free: s.free.map((m) => m.name) })) }));
}

let fail = 0;
const grid = buildGrid();
const cells = grid.reduce((n, d) => n + d.cells.length, 0);
if (grid.length < 9 || grid.length > 11) { console.log(`FAIL 平日の日数がおかしい：${grid.length}`); fail++; }
if (grid.some((d) => d.cells.length !== 8)) { console.log("FAIL 1日の枠が8つ（10〜17時）になっていない"); fail++; }
const bytes = JSON.stringify(grid).length;
console.log(`一覧表：${grid.length}日 × 8枠 = ${cells}枠・返す大きさ ${(bytes / 1024).toFixed(1)}KB（FS ${members.length}人・予定 ${members.length * 200}件）`);
if (bytes > 200 * 1024) { console.log("FAIL 返す大きさが200KBを超える"); fail++; }
const r = await perf(`一覧表を作る（FS ${members.length}人・予定 ${members.length * 200}件）`, buildGrid, { ms: 50 });
if (r && r.ok === false) fail++;
console.log(fail ? `FAIL ${fail}件` : "OK");
process.exit(fail ? 1 : 0);
