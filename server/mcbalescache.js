// リスト管理の読み取りの控え（2026-11-30 福井さん「リスト管理の表示が重い。起動・画面の行き来を1秒未満に」）
//   リスト管理は、開くたび・戻るたびに件数を数える重い SQL（何万行を数える）を10本以上やり直していて、数秒〜十数秒待たせていた。
//   そこで、答えをサーバーのメモリに控えておき、次からは控えをすぐ返す。
//   - 30秒以内の控え：そのまま返す（同じときに何人が開いても、数えるのは1回だけ）
//   - 30秒〜2時間の控え：まず控えを返して待たせず、裏で数え直して次に備える（取り込みやホット度の付け直しも、次に開いたときには入る）
//     ただし、前に数えたときにすぐ終わった（0.25秒以内）ものは、数え直してから新しい答えを返す
//     （2026-12-01：集計用の細い写しで数えるようになり、数え直しが一瞬で済むので、わざわざ古い数を出さない。写しが使えず遅いときは今までどおり控えを先に返す）
//   - 割り振り・取り込みなど、リスト管理の中身を変える操作があったら、控えを全部捨てる（古い数を出さないため）
//   データベースには何も足さない（読む回数が減るだけ）。サーバーを立ち上げ直すと控えは消え、最初の1回だけ今までどおり数える。
//   画面が「控えを出したあと、裏で読み直している」とき（public/mcsnap.js が x-mcsnap: bg の印を付けて読む）は、待たせても困らないので、
//     30秒より古い控えは数え直してから新しい答えを返す（古い数を返すと、ほかの人の変更が画面に出るのが1回分おくれるため）（2026-12-01）
import { AsyncLocalStorage } from "node:async_hooks";
const bgRead = new AsyncLocalStorage();   // いまの読み取りが、画面の裏の読み直しかどうか
const FRESH_MS = 30 * 1000;
const MAX_MS = 2 * 60 * 60 * 1000;
const QUICK_MS = 250;
// 表の行（rows）は1件が大きいので、控えておく数を少なくする（メモリを使いすぎないため）
const CAP = { rows: 40, other: 300 };
const memo = new Map();   // key → { at, val, gen, p }
let gen = 0;

const kindOf = (key) => (String(key).startsWith("rows|") ? "rows" : "other");
function trim(kind) {
  const ks = [...memo.keys()].filter((k) => kindOf(k) === kind);
  if (ks.length <= CAP[kind]) return;
  // 古く使ったものから捨てる（Map は入れた順なので、使うたびに入れ直している）
  for (const k of ks.slice(0, ks.length - CAP[kind])) memo.delete(k);
}
function run(key, fn) {
  const g = gen, t0 = Date.now();
  const e = memo.get(key) || {};
  e.p = Promise.resolve().then(fn).then((val) => {
    // 数えている間に中身が変わった（控えを捨てた）ときは、古い答えを控えにしない
    if (g === gen) { memo.delete(key); memo.set(key, { at: Date.now(), val, gen: g, p: null, ms: Date.now() - t0 }); trim(kindOf(key)); }
    else { const cur = memo.get(key); if (cur && cur.p === e.p) cur.p = null; }
    return val;
  }, (err) => { const cur = memo.get(key); if (cur && cur.p === e.p) cur.p = null; if (cur && cur.val === undefined) memo.delete(key); throw err; });
  if (!memo.has(key)) memo.set(key, e);
  return e.p;
}
// key：同じ答えになる呼び方なら同じ文字にする。fn：本当に数える関数（Promise を返す）
export async function balesMemo(key, fn) {
  const e = memo.get(key);
  if (e && e.val !== undefined && e.gen === gen) {
    const age = Date.now() - e.at;
    if (age < FRESH_MS) { memo.delete(key); memo.set(key, e); return e.val; }
    if (age < MAX_MS) {
      //   すぐ数えられるものは、新しい答えを待って返す（数え直しに失敗したら前の控えを返す）
      if ((e.ms != null && e.ms <= QUICK_MS) || bgRead.getStore()) return (e.p || run(key, fn)).catch((err) => { console.warn("[bales-memo] 数え直しに失敗（前の控えを返します）:", key.slice(0, 80), err.message); return e.val; });
      if (!e.p) run(key, fn).catch((err) => console.warn("[bales-memo] 裏での数え直しに失敗（前の控えを使い続けます）:", key.slice(0, 80), err.message));
      return e.val;
    }
  }
  if (e && e.p) return e.p;   // 同じものを数えている途中なら、それを待つ（同時に何本も数えない）
  return run(key, fn);
}
// リスト管理の中身が変わったとき：控えを全部捨てる
export function balesMemoClear() { gen++; memo.clear(); }
// 中身を変える書き込みか（GET 以外）。見張り（feeds）・下見（preview）・テストは件数を変えないので外す
const WRITE_RE = /^\/api\/(mochica\/bales\/(?!feeds)|mccall\/(bales|from-bales|flow\/assign\/(run|undo)|today-mode|callable-import|nurture-handover|sources\/distribute|lists\/[^/]+\/(assign|from-bales|move)|mql\/refresh|cuts\/saved|junk-leads|stage-norm|apo\/run|sf-link\/(fix|undo)|sf-report\/import|member-clear))/;
export function balesMemoMiddleware(req, res, next) {
  if (req.method !== "GET" && WRITE_RE.test(req.path)) {
    // 書く前と、書き終わったあとの両方で捨てる（書いている途中に数え直した古い答えを残さないため）
    balesMemoClear(); res.on("finish", balesMemoClear);
  }
  if (req.method === "GET" && req.headers["x-mcsnap"] === "bg") return bgRead.run(true, next);
  next();
}
