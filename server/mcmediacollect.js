// 媒体1つの掲載企業を読み切る（サーバーの定期処理と、手元で試す dev/mcmedia_try.mjs の両方から使う）。
//
// 媒体ごとの読み取り（server/mcmediaads.js の ADAPTERS["<id>"]）の決まり：
//   export default {
//     id: "job-mynavi",              // catalog.js の id と同じ
//     kind: "list" | "none",         // list＝掲載企業の一覧を外から読める／none＝読めない
//     reason: "",                    // none のときは、なぜ読めないか（例「企業一覧はログインしないと見られない」）
//     how: "",                       // どう読むか（例「28卒の企業ページをサイトマップから列挙」）
//     expect: 30000,                 // 実地で数えた、おおよその掲載社数（一回り目の結果がこれより極端に少なければ失敗とみなす）
//     delayMs: 2000,                 // 同じサイトに続けて取りに行く間隔（robots の Crawl-delay が長ければそちらに従う）
//     everyDays: 7,                  // 何日おきに読み直すか
//     async *list(ctx) { yield { name, url, key, pref, phone, web, grad } },
//   }
//   yield する1社：name（会社名。必須）、url（媒体の中の企業ページ）、key（媒体の中で会社を見分ける値。無ければ url か name）、
//   pref（都道府県）、phone（電話）、web（会社の公式サイト）、grad（「28卒」など、掲載している卒年）。分からない項目は空でよい。
//   ctx は mcmediafetch.js の makeFetcher の道具（get・getText・getJson・sitemap・pages）と log。
//   robots.txt で禁止のページは ctx.get が RobotsDenied を投げる（握りつぶさず、そのページは飛ばす）
import { makeFetcher, RobotsDenied, StopNow } from "./mcmediafetch.js";

//   長くかかる媒体（数万社）は、途中でサーバーが入れ替わっても続きから読めるように、ctx.resume（前回の続きの印。初回は ""）を見て
//   飛ばし、区切りのよいところで ctx.checkpoint("印") を呼ぶ（使わない媒体は最初から読み直すだけ）。
//   ctx.known(key) は、この媒体で前に読んだその会社（{ name, pref, phone, web, url, grad }。無ければ null）。1社ずつ開かないと社名が
//   分からない媒体は、一覧（サイトマップ）に載っている会社のうち前に読んだものは開かずに済ませられる
//   shouldStop（夜の窓が閉じた、など）が true を返したら、ページ・会社の切れ目で止まる（stopped: "window"）。読めた会社はそのまま残し、
//   止める合図のあとの「区切りの印」は残さない（読み飛ばしたページより先の印を残すと、次の夜にそこを読まずに進んでしまうため）
//   onCtx(ctx)：読み始める前に ctx を渡す。読んでいる途中の残り（ctx.unknown）を外から見るため（マイナビの社名読みを優先するか決める。2026-12-15）
export async function collect(adapter, { maxPages = Infinity, maxItems = Infinity, onItem = async () => {}, log = () => {}, fetchImpl, resume = "", onCheckpoint = async () => {}, known = async () => null, shouldStop = null, onCtx = null } = {}) {
  if (!adapter || adapter.kind !== "list") return { ok: false, n: 0, pages: 0, error: adapter ? (adapter.reason || "この媒体は一覧を読めません") : "読み取りがありません" };
  let halt = false; const stopNow = () => { if (!halt && shouldStop && shouldStop()) halt = true; return halt; };
  const f = makeFetcher({ delayMs: adapter.delayMs || 2000, log, fetchImpl, ua: adapter.ua || "", shouldStop: stopNow });   // ua：ブラウザを名乗ると断る媒体は "honest"
  const ctx = { ...f, log, known, resume: String(resume || ""), checkpoint: async (mark) => { if (stopNow()) return; await onCheckpoint(String(mark || "")); }, get pages() { return f.pages; } };
  if (onCtx) onCtx(ctx);
  const seen = new Map(); let n = 0, denied = 0, skipped = 0, stopped = "";
  try {
    for await (const raw of adapter.list(ctx)) {
      if (stopNow()) { stopped = "window"; break; }
      const it = clean(raw); if (!it) { skipped++; continue; }
      // 同じ会社が別の卒年でも載っているときは、卒年を足して出し直す（社数には数えない）
      const k = it.key; const had = seen.get(k);
      if (had) { const g = new Set([...had, ...it.grad.split("・").filter(Boolean)]); if (g.size > had.size) { seen.set(k, g); await onItem({ ...it, grad: [...g].join("・") }); } continue; }
      seen.set(k, new Set(it.grad.split("・").filter(Boolean)));
      await onItem(it); n++;
      if (n >= maxItems) { stopped = "items"; break; }
      if (f.pages >= maxPages) { stopped = "pages"; break; }
    }
  } catch (e) {
    if (e instanceof StopNow || halt) return { ok: true, n, pages: f.pages, denied, skipped, stopped: "window", pending: ctx.pending || 0, unknown: ctx.unknown ?? null, names: ctx.names || null, statuses: f.statuses };
    if (e instanceof RobotsDenied) denied++;
    return { ok: false, n, pages: f.pages, denied, skipped, statuses: f.statuses, error: String(e.message || e).slice(0, 300) };
  }
  //   媒体の読み取りが止める合図（StopNow）を握りつぶして終わったときも、「読み切った」とは扱わない
  if (halt) stopped = "window";
  //   unknown＝一覧に載っているのに社名の分からない会社の数（1社ずつ開く媒体だけ。ほかは null）
  //   names＝その回の初めの社名の分からない会社の数（start）・開いて社名が分かった数（named）・ページが消えていた数（gone）。マイナビだけ
  return { ok: true, n, pages: f.pages, denied, skipped, stopped, pending: ctx.pending || 0, unknown: ctx.unknown ?? null, names: ctx.names || null, statuses: f.statuses };
}

// 会社名らしくないもの（空・長すぎ・URL・記号だけ）は入れない
function clean(raw) {
  if (!raw) return null;
  const name = String(raw.name || "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 80 || /https?:|<|>/.test(name)) return null;
  const s = (v, n = 200) => String(v == null ? "" : v).trim().slice(0, n);
  return { name, url: s(raw.url, 500), key: s(raw.key || raw.url || name, 300), pref: s(raw.pref, 40), phone: s(raw.phone, 40), web: s(raw.web, 300), grad: s(raw.grad, 40) };
}
