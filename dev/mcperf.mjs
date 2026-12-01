// 「現場の量で重くないか」を確かめる道具（2026-12-01 福井さん「実運用でのバックグラウンド処理が重すぎて現場で使い物にならない。
//   今後の一切の実装ではそのような視点のテストも実装するようにして」）
//
// なぜ要るか：手元のテストは数件のデータで通るので、本番の数千〜数万件・何十人が同時に開いた状態での重さに気づけない。
//   Node のサーバーは1本の流れで全員の頼みをさばくので、同期の重い処理が 1 回 0.2 秒止まると、その間だれの画面も返事が来ない。
//   画面の定期処理（setInterval）は「開いている人数 × 回数」でサーバーに届くので、4 秒ごとでも 30 人なら毎秒 7 回になる。
//
// 使い方は2つ。
//   ① テストの中で使う（新しい機能のテストには必ず1つ入れる）
//        import { perf, rowsOf } from "./mcperf.mjs";
//        await perf("CSV 2万行の取り込み", () => csvRows(head, rowsOf(20000, (i) => [...])), { ms: 300 });
//      → 現場の量（下の SCALE を目安）で、かかった時間と「サーバーが止まっていた一番長い時間」を測り、上限を超えたら落とす。
//   ② 単独で回す：  node dev/mcperf.mjs
//      → MOCHICA の画面とサーバーの定期処理を一覧にし、間隔が短すぎるもの・画面を閉じていても回るものに印を付ける。
import { performance } from "node:perf_hooks";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 現場の量の目安（迷ったら多い方で測る）。数件で通っても、ここで落ちれば本番で重い
export const SCALE = {
  users: 30,            // 同時に MOCHICALL を開いている人数
  customers: 20000,     // 顧客リスト・CSV の行数
  history: 50000,       // 架電履歴の行数
  leads: 30000,         // リスト管理のリード数
};
// 上限の目安：1 回で止めてよいのは 50ms まで（それを超えると、ほかの人のクリックが待たされるのが分かる）
//   onceMs＝データが変わったときに1回だけ動く処理（取り込み・控えの作り直し）は 100ms まで。人数×回数で動く処理には使わない
export const BUDGET = { blockMs: 50, onceMs: 100, apiMs: 1000 };

export const rowsOf = (n, make) => Array.from({ length: n }, (_, i) => make(i));

// fn にかかった時間と、そのあいだサーバー（イベントループ）が止まっていた一番長い時間を測る。
//   同期の処理はまるごと「止まっていた時間」になる。await でこまめに手放していれば止まる時間は短くなる
export async function measure(fn) {
  let last = performance.now(), maxGap = 0;
  const iv = setInterval(() => { const t = performance.now(); maxGap = Math.max(maxGap, t - last); last = t; }, 5);
  const t0 = performance.now();
  let out;
  try { out = await fn(); } finally {
    const ms = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 6));   // 最後の止まりを数えるため、もう一度だけ時計を回す
    clearInterval(iv);
    measure.last = { ms, blockMs: Math.max(0, maxGap - 5) };
  }
  return { out, ...measure.last };
}

// 上限つきで測る。ms＝全体の上限、block＝1回で止めてよい上限（既定 50ms）。超えたら例外で落とす
//   手元のパソコンはほかの作業で混むことがあるので、runs 回測って一番速かった回で判定する（混み具合でたまたま落ちないように）
export async function perf(name, fn, { ms = BUDGET.apiMs, block = BUDGET.blockMs, runs = 3 } = {}) {
  let r = null;
  for (let k = 0; k < runs; k++) { const x = await measure(fn); if (!r || x.blockMs < r.blockMs) r = x; }
  const line = `${name}：${r.ms.toFixed(0)}ms（止まった最長 ${r.blockMs.toFixed(0)}ms）`;
  if (r.ms > ms) throw new Error(`重すぎ ${line} … 全体の上限 ${ms}ms を超えました`);
  if (r.blockMs > block) throw new Error(`重すぎ ${line} … サーバーを ${block}ms 以上止めています。分けて await で手放すか、先に控えておく作りにしてください`);
  console.log("perf ok", line);
  return r.out;
}

// ── ② 定期処理の一覧（単独で回したとき）
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = [["public", /^(mc|mochica)[^/]*\.js$/], ["server", /^mc(?!p\.js$)[^/]*\.js$/]];
const msOf = (s) => {
  const t = s.replace(/_/g, "").trim();
  let m = t.match(/^(\d+(?:\.\d+)?)\s*\*\s*60e3$/); if (m) return +m[1] * 60000;
  m = t.match(/^(\d+(?:\.\d+)?)e3$/); if (m) return +m[1] * 1000;
  m = t.match(/^\d+$/); if (m) return +t;
  return null;   // 変数（SCAN_MS など）は読めないので「?」で出す
};
export function scanTimers() {
  const out = [];
  for (const [dir, re] of TARGET) {
    for (const f of readdirSync(path.join(ROOT, dir)).filter((x) => re.test(x))) {
      const lines = readFileSync(path.join(ROOT, dir, f), "utf8").split("\n");
      lines.forEach((ln, i) => {
        for (const m of ln.matchAll(/setInterval\(([\s\S]*?),\s*([\w.*\s]+)\)/g)) {
          const ms = msOf(m[2]);
          const side = dir === "public" ? "画面" : "サーバー";
          // 画面は「開いている人数分」サーバーに届く。隠れたタブで止めていなければ、見ていない人の分まで回る
          //   setInterval(pollInbound, …) のように名前だけ渡しているときは、その関数の中身（30行）も見る
          //   関数の終わりは「定義と同じ字下げの }」で見る（その先のほかの処理まで拾って誤って印を付けないように）
          let body = m[1];
          const fn = m[1].trim().match(/^[A-Za-z_$][\w$]*$/) ? m[1].trim() : null;
          if (fn) {
            // 同じ名前（tick など）があちこちにあるので、その setInterval にいちばん近い上の定義を使う
            const defRe = new RegExp(`(function\\s+${fn}\\s*\\(|\\b${fn}\\s*=\\s*(async\\s*)?\\()`);
            let d = -1; for (let k = i; k >= 0; k--) if (defRe.test(lines[k])) { d = k; break; }
            if (d < 0) d = lines.findIndex((l) => defRe.test(l));
            if (d >= 0) {
              const ind = lines[d].match(/^\s*/)[0].length;
              const bal = (s) => (s.match(/\{/g) || []).length - (s.match(/\}/g) || []).length;
              let e = bal(lines[d]) <= 0 ? d : d + 1; while (e > d &&e < lines.length && e < d + 80 && !(new RegExp(`^\\s{${ind}}\\}`).test(lines[e]))) e++;
              body = lines.slice(d, e + 1).join("\n");
            }
          }
          const ctx = lines.slice(Math.max(0, i - 3), i + 4).join("\n");
          const hiddenOk = side === "サーバー" || /document\.hidden|visibilityState/.test(body + "\n" + ctx);
          const callsServer = side === "画面" && /fetch\(|\bapi\(|\bget\(|\bpost\(|\/api\/|\bload[A-Z]\w*\(|\brefresh[A-Z]\w*\(/.test(body);
          const perSec = ms && side === "画面" && callsServer ? (SCALE.users * 1000) / ms : null;
          const flag = [];
          if (side === "画面" && callsServer && ms != null && ms < 30000) flag.push(`30人で毎秒${perSec.toFixed(1)}回サーバーへ`);
          if (side === "画面" && callsServer && !hiddenOk) flag.push("隠れたタブでも回る");
          if (side === "サーバー" && ms != null && ms < 60000) flag.push("1分より短い間隔");
          // 確かめた上で短くしているものは、すぐ上に「perf-ok: 理由」を書けば印を外す（理由の無い短い間隔を増やさないため）
          if (flag.length && /perf-ok:\s*\S/.test(lines.slice(Math.max(0, i - 3), i + 1).join("\n"))) { flag.length = 0; out.push({ file: `${dir}/${f}:${i + 1}`, side, ms, flag, ok: "perf-ok", code: m[0].slice(0, 90) }); continue; }
          out.push({ file: `${dir}/${f}:${i + 1}`, side, ms, flag, code: m[0].slice(0, 90) });
        }
      });
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const list = scanTimers();
  const bad = list.filter((x) => x.flag.length);
  for (const x of list) console.log(`${x.flag.length ? "WARN" : "ok  "} ${x.side}${x.ok ? "（確認済み）" : ""} ${x.ms == null ? "?" : x.ms / 1000 + "秒"}  ${x.file}  ${x.flag.join("・")}`);
  console.log(`\n定期処理 ${list.length} 件のうち、気を付けるもの ${bad.length} 件`);
}
