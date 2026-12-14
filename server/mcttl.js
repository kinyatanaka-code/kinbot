// 期限つきの控え（キャッシュ）の共通部品。2026-12-10 データ構造の整理 第2弾（findings.md 手順3）
//
// なぜ作ったか：
//   「{ at, v } を持って、期限内ならそれを返す」という同じ形の控えが mc*.js のあちこちに手で書いてあった。
//   書くたびに期限の比べ方や「捨てる」の書き方が少しずつ違い、読み違いのもとになるため、形を1つにする。
//   動きは前の手書きと同じにしてある（v が空なら控え無し扱い・捨てるは時刻だけ 0 に戻す）。
//
// 控えはこのプロセスのメモリだけにある。デプロイ・再起動で消え、2つ以上のプロセスでは別々に持つ（DB に置くものは mcswr.js）。
// 置き場所が server/lib/ でないのは、福井さんのコミットは server/mc*.js の外を直せない決まり（dev/owner-guard.mjs）があるため。
// DB・通信なし。

/**
 * 値を1つだけ持つ控え。
 * @param {number} ttlMs この時間（ミリ秒）までは新しいとみなす
 */
export function ttlBox(ttlMs) {
  let at = 0, v = null;
  return {
    /** 期限内の値。無い・空・期限切れなら null（前の `_memo.v && Date.now() - _memo.at < ttl` と同じ） */
    get(now = Date.now()) { return v && now - at < ttlMs ? v : null; },
    /** 値を入れて、そのまま返す */
    set(val, now = Date.now()) { v = val; at = now; return val; },
    /** 次は作り直させる（前の `_memo.at = 0` と同じ。値そのものは残る） */
    invalidate() { at = 0; },
  };
}

/**
 * キーごとに値を持つ控え。
 * @param {number} ttlMs この時間（ミリ秒）までは新しいとみなす
 * @param {{ max?: number }} [o] max を超えたら古く入れたものから捨てる（メモリを食いすぎないように）。0 は上限なし
 */
export function ttlMap(ttlMs, { max = 0 } = {}) {
  const m = new Map();   // key → { at, v }
  return {
    /** 期限内の値。無い・期限切れなら undefined（値が空でも期限内なら返す。前の `m && Date.now() - m.at < ttl` と同じ） */
    get(key, now = Date.now()) { const x = m.get(key); return x && now - x.at < ttlMs ? x.v : undefined; },
    has(key, now = Date.now()) { const x = m.get(key); return !!(x && now - x.at < ttlMs); },
    set(key, val, now = Date.now()) {
      m.set(key, { at: now, v: val });
      if (max > 0) while (m.size > max) m.delete(m.keys().next().value);
      return val;
    },
    delete(key) { return m.delete(key); },
    clear() { m.clear(); },
    get size() { return m.size; },
  };
}
