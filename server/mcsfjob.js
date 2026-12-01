// SF 立ち上げの「試し」を裏で回すための仕組み（2026-12-01 福井さん）
//   なぜ：コネクタの道具（mochicall_sf_launch_trial）から試しを呼ぶと、SF の索引（リード・取引先 数十万件）を作り終わるまで
//   返事を待たせるので、1回目は時間切れ、2回目は Cloudflare の 502 になった（12/1 3:21〜3:23）。
//   そこで、試しは裏で1つだけ回し、呼ばれたらすぐ「作成中（進み具合）」か前回の結果を返す。
//   重い処理でサーバー全体が止まらないように、
//     ・同時に作るのは1つだけ（2回目の呼び出しは、いま作っているものを待つ／見るだけ）
//     ・メモリ（Node のヒープ）が上限に近づいたら途中で止める（落ちて全員の架電が止まるより、試しが止まるほうがよい）
//     ・時間の上限（既定 20 分）を過ぎたら止める。管理者は「止める」で止められる
//     ・何百件ごとに手を離して、ほかの人の画面や架電の返事を先に返す
//   この中では SF も DB も呼ばない（呼び方は外から渡す）。試験（dev/mcsfjob_check.mjs）でそのまま確かめられるように。
import v8 from "node:v8";

export class JobStopped extends Error {}

// ヒープの使っている割合（0〜1）。Railway の箱のメモリより先に、Node のヒープの上限で落ちるため、こちらを見る
export function heapRatio() {
  const h = v8.getHeapStatistics();
  return h.heap_size_limit ? h.used_heap_size / h.heap_size_limit : 0;
}
const yieldNow = () => new Promise((r) => setImmediate(r));

// 進み具合と「止める・メモリ・時間」の見張りを1つにまとめたもの。build の中から ctl.check() / ctl.tick() を呼ぶ
export function makeCtl(st, { maxMs = 20 * 60e3, heapMax = 0.8, heap = heapRatio } = {}) {
  const t0 = Date.now();
  const ctl = {
    phase(p) { st.phase = p; },
    progress(done, total) { st.done = done; if (total != null) st.total = total; },
    check() {
      if (st.stop) throw new JobStopped("止めました（途中まで作ったものは捨てました）");
      if (Date.now() - t0 > maxMs) throw new JobStopped(`時間の上限（${Math.round(maxMs / 60e3)}分）を過ぎたので止めました。SF が混んでいる時間を避けて、もう一度お試しください`);
      const r = heap();
      if (r > heapMax) throw new JobStopped(`サーバーのメモリが足りなくなりそうなので止めました（使っている割合 ${Math.round(r * 100)}%）。ほかの重い処理が終わってから、もう一度お試しください`);
    },
    // n 件ごとに見張り、手を離す（ほかの要求を先に返す）
    async tick(i, every = 200) { if (i % every === 0) { ctl.check(); await yieldNow(); } },
    async pause() { ctl.check(); await yieldNow(); },
  };
  return ctl;
}

// SF を Id の順に 2000 件ずつ読む（読んだらすぐ小さな形に変えて、SF の生の返事は持たない＝メモリを抑える）。
//   query(soql) は SF の1回の問い合わせ（{ records }）。base は SELECT … FROM …（WHERE があれば hasWhere=true）
export async function readByIdPages(query, base, { hasWhere = false, map = (r) => r, max = 1e6, ctl = null, page = 2000, onPage = null } = {}) {
  const out = []; let last = "";
  while (out.length < max) {
    if (ctl) await ctl.pause();
    const w = last ? `${hasWhere ? " AND" : " WHERE"} Id > '${String(last).replace(/[^0-9A-Za-z]/g, "")}'` : "";
    const d = await query(`${base}${w} ORDER BY Id LIMIT ${page}`);
    const rs = (d && d.records) || [];
    for (const r of rs) out.push(map(r));
    if (onPage) onPage(out.length);
    if (rs.length < page) break;
    last = rs[rs.length - 1].Id;
    if (!last) break;
  }
  return out;
}

// ---- 夜の窓（2026-12-02 オーナー決定「重い裏の処理は夜21時〜朝7時だけ」）----
//   なぜ：SF にリードを作る実行は、SF へ1件ずつ書く長い処理。昼（架電の時間）に回すと SF の API とサーバーを取り合うので、
//   夜の窓の中だけ進める。昼に押されたものは控えておき、窓が開いたら始める（server/mcsfsync.js）。時刻は日本時間
export const NIGHT_FROM = 21, NIGHT_TO = 7;
export const NIGHT_LABEL = `夜 ${NIGHT_FROM}時〜朝 ${NIGHT_TO}時`;
export function nightWindowOpen(now = new Date()) {
  const h = new Date(new Date(now).getTime() + 9 * 3600e3).getUTCHours();
  return h >= NIGHT_FROM || h < NIGHT_TO;
}

// 裏で1つだけ回す試し。build({ ...opts, ctl }) が試しの中身を返す
export function makePlanJob(build, { maxMs, heapMax, startHeapMax = 0.6, heap = heapRatio } = {}) {
  let cur = null, last = null;
  let st = { running: false, phase: "", done: 0, total: 0, startedAt: null, finishedAt: null, by: "", fresh: false, stop: false, error: "", stopped: false };
  const job = {
    running: () => !!cur,
    last: () => last,                 // { t, plan } 前回できた試し（止めた・失敗したときは前の試しのまま）
    clear() { last = null; },         // 業種を決めた・結びつけたあとは、前の試しを使わない
    state() {
      const now = Date.now();
      return { running: st.running, phase: st.phase, done: st.done, total: st.total, by: st.by, fresh: st.fresh, error: st.error, stopped: st.stopped, stopping: st.running && st.stop,
        startedAt: st.startedAt ? new Date(st.startedAt).toISOString() : null, finishedAt: st.finishedAt ? new Date(st.finishedAt).toISOString() : null,
        elapsedSec: st.startedAt ? Math.round(((st.running ? now : st.finishedAt || now) - st.startedAt) / 1000) : null,
        resultAt: last ? new Date(last.t).toISOString() : null, resultAgeMin: last ? Math.round((now - last.t) / 60e3) : null };
    },
    // 始める（もう作っているなら、それを返す＝2つ目は作らない）。返すのは出来上がりの Promise
    start(opts = {}, by = "") {
      if (cur) return cur;
      const r = heap();
      if (r > startHeapMax) throw new Error(`いまサーバーのメモリに余裕がないので、試しを始めませんでした（使っている割合 ${Math.round(r * 100)}%）。少し待ってから、もう一度お試しください`);
      st = { running: true, phase: "始めています", done: 0, total: 0, startedAt: Date.now(), finishedAt: null, by: String(by || ""), fresh: !!opts.fresh, stop: false, error: "", stopped: false };
      const ctl = makeCtl(st, { maxMs, heapMax, heap });
      const p = (async () => build({ ...opts, ctl }))()
        .then((plan) => { last = { t: Date.now(), plan }; st.phase = "できました"; return plan; })
        .catch((e) => { st.stopped = e instanceof JobStopped; st.error = String((e && e.message) || e).slice(0, 300); st.phase = st.stopped ? "止まりました" : "止まりました（エラー）"; throw e; })
        .finally(() => { st.running = false; st.finishedAt = Date.now(); cur = null; });
      p.catch(() => {});   // 裏で回すときに、だれも待っていなくても落ちないように
      cur = p;
      return p;
    },
    stop() { if (!cur) return false; st.stop = true; return true; },
  };
  return job;
}
