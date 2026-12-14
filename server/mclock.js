// 「同じ処理を2つ同時に走らせない」ための共通部品。2026-12-10 データ構造の整理 第2弾（findings.md 手順3）
//
// なぜ作ったか：
//   夜の処理や定期の処理は、前の回が終わる前に次の回が来ると、同じリードを二重に書き換えてしまう。
//   それを防ぐ「走っている印（_busy・_running）」が mc*.js ごとに手で書いてあり、印を戻し忘れると二度と動かなくなるため、形を1つにする。
//   動きは前の手書きと同じ（印が立っていたら何もしない／走っている間に頼まれたら同じ答えを待つ）。
//
// 気をつけること（設計のメモ）：印はこのプロセスのメモリだけにある。再起動の直後や、2つ以上のプロセスで動かすと、
//   それぞれが「だれも走っていない」とみなして二重に走る。本当に1回だけにしたい処理は、DB の印（settings の日付など）と組み合わせる。
// 置き場所が server/lib/ でないのは、福井さんのコミットは server/mc*.js の外を直せない決まり（dev/owner-guard.mjs）があるため。
// DB・通信なし。

/**
 * 走っている印。前の `let _busy = false; if (_busy) return; _busy = true; try { … } finally { _busy = false; }` と同じ。
 *   if (!lock.enter()) return;  try { … } finally { lock.leave(); }
 */
export function busyFlag() {
  let on = false;
  return {
    /** いま走っているか（画面・夜の処理の一覧に出す） */
    get busy() { return on; },
    /** 走っていなければ印を立てて true。走っていれば何もせず false */
    enter() { if (on) return false; on = true; return true; },
    /** 印を下ろす（finally で必ず呼ぶ） */
    leave() { on = false; },
  };
}

/**
 * 走っている間に頼まれたら、同じ答え（Promise）を返す。
 * 前の `if (_running) return _running; _running = (async () => { … })().finally(() => { _running = null; });` と同じ。
 */
export function sharedRun() {
  let p = null;
  return {
    get running() { return !!p; },
    /** @template T @param {() => Promise<T>|T} fn @returns {Promise<T>} */
    run(fn) {
      if (p) return p;
      p = (async () => fn())().finally(() => { p = null; });
      return p;
    },
  };
}
