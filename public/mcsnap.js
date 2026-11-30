// SHOBO：読み取りの答えの控え（2026-12-01 福井さん「リスト管理・ダッシュボードの表示を、いつも0.5秒以内に」）
//
// なぜ作ったか：
//   画面を開く・戻るたびに、サーバーへ何本も読みに行って答えを待っていた。サーバーは日本の外にあり、1往復だけで 0.15 秒ほどかかる。
//   読み取りが順に3〜4本つながると、サーバーがどれだけ速くても 0.5 秒を超える。
//   そこで、前に読んだ答えをこのブラウザに控えておき、
//     1. 次に同じものを読むときは、まず控えをすぐ返す（画面はすぐ出る）
//     2. 控えが少し古ければ、裏でサーバーに読みに行き、答えが変わっていたら画面に知らせる（画面が出し直す）
//     3. 割り振り・取り込みなど中身を変える操作をしたら、控えを全部捨てる（古い数を出さないため）
//   控えはメモリと、このブラウザの localStorage（小さい答えだけ・合計 2.5MB まで）に置く。ページを読み直しても、次の日に開いても、まず前回の答えが出る。
//   控えはログインした人ごとに分け、ログアウト・別の人でのログインで消す。サーバーが読む回数は増えない（今までも開くたびに読んでいた）。
(function () {
  const FRESH_MS = 15 * 1000;            // これより新しい控えは、読み直さずにそのまま使う（出し直しがぐるぐる続かないようにする役目もある）
  const KEEP_MS = 3 * 24 * 3600 * 1000;  // これより古い控えは出さない（何日も前の数を出さない）
  const LS_ITEM_MAX = 200 * 1024;        // これより大きい答え（表の1ページなど）はメモリだけに置く
  const LS_TOTAL_MAX = 2.5 * 1024 * 1024;
  const MEM_MAX = 80;
  const PRE = "mcsnap1:";
  const mem = new Map();        // url → { at, txt, stale, p }（Map は入れた順。使うたびに入れ直して、古く使ったものから捨てる）
  const subs = new Set();
  let who = ""; try { who = localStorage.getItem(PRE + "who") || ""; } catch {}
  const lsKey = (url) => PRE + "d:" + url;
  const lsEach = (fn) => { try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith(PRE + "d:")) fn(k); } } catch {} };
  function lsPut(url, at, txt) {
    if (txt.length > LS_ITEM_MAX) { try { localStorage.removeItem(lsKey(url)); } catch {} return; }
    const v = at + "\n" + txt;
    const put = () => localStorage.setItem(lsKey(url), v);
    try {
      // 合計が大きくなりすぎたら、古いものから捨てる
      const items = []; let sum = 0; lsEach((k) => { const x = localStorage.getItem(k) || ""; sum += x.length; items.push([k, Number(x.slice(0, x.indexOf("\n"))) || 0, x.length]); });
      items.sort((a, b) => a[1] - b[1]);
      while (sum + v.length > LS_TOTAL_MAX && items.length) { const [k, , n] = items.shift(); localStorage.removeItem(k); sum -= n; }
      put();
    } catch { try { lsEach((k) => localStorage.removeItem(k)); put(); } catch {} }   // 置けなくても画面は困らない（メモリの控えは残る）
  }
  function lsGet(url) {
    try { const x = localStorage.getItem(lsKey(url)); if (!x) return null; const i = x.indexOf("\n"); const at = Number(x.slice(0, i)) || 0;
      if (Date.now() - at > KEEP_MS) { localStorage.removeItem(lsKey(url)); return null; } return { at, txt: x.slice(i + 1), stale: false, p: null }; } catch { return null; }
  }
  function entry(url) {
    let e = mem.get(url);
    if (!e) { e = lsGet(url); if (e) mem.set(url, e); }
    if (e && e.txt != null && Date.now() - e.at > KEEP_MS) { mem.delete(url); return null; }
    return e || null;
  }
  function keep(url, e) { mem.delete(url); mem.set(url, e); if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value); }
  //   bg＝控えを出したあとの裏の読み直し。サーバーに印（x-mcsnap: bg）を付け、少し待ってでも最新の答えをもらう（画面はもう出ているので待っても困らない）
  async function load(url, gen0, bg) {
    const r = await fetch(url, { credentials: "include", ...(bg ? { headers: { "x-mcsnap": "bg" } } : {}) });
    const txt = await r.text();
    let j = {}; try { j = JSON.parse(txt); } catch {}
    if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status });
    return { txt, j, ok: gen0 === gen };
  }
  let gen = 0;   // 控えを捨てるたびに進める（捨てる前に読み始めた答えを、あとから控えに入れないため）
  // url の答えを返す。控えがあればすぐ返し、古ければ裏で読み直して、変わっていたら on() で知らせる。
  //   skip(j)：true を返した答えは控えない（取り込み中の進み具合など、いつも新しく読みたいもの）
  async function get(url, { skip } = {}) {
    const e = entry(url);
    if (e && e.txt != null) {
      keep(url, e);
      if ((e.stale || Date.now() - e.at > FRESH_MS) && !e.p) {
        const g = gen;
        e.p = load(url, g, true).then(({ txt, j, ok }) => {
          e.p = null; if (!ok) return;
          if (skip && skip(j)) { mem.delete(url); try { localStorage.removeItem(lsKey(url)); } catch {} tell(url); return; }
          const changed = txt !== e.txt;
          e.at = Date.now(); e.stale = false; e.txt = txt; lsPut(url, e.at, txt);
          if (changed) tell(url);
        }).catch((err) => { e.p = null;
          // ログインが切れた・見られなくなったときは、控えを出し続けない（捨てて画面に知らせ、画面が読み直して「ログインしてください」などを出す）
          if (err && (err.status === 401 || err.status === 403)) { mem.delete(url); try { localStorage.removeItem(lsKey(url)); } catch {} tell(url); }
        });   // それ以外（通信の失敗など）で読み直せなくても、控えを出したままにする
      }
      // 呼んだ側が中身を書きかえても控えが変わらないよう、毎回あたらしく読み解いて渡す
      try { return JSON.parse(e.txt); } catch { mem.delete(url); }
    }
    if (e && e.p && e.txt == null) return (await e.p).j;   // 同じものを読んでいる途中なら、それを待つ
    const g = gen, ne = { at: 0, txt: null, stale: false, p: null };
    ne.p = load(url, g); mem.set(url, ne);
    try {
      const { txt, j, ok } = await ne.p;
      if (ok && !(skip && skip(j))) { ne.at = Date.now(); ne.txt = txt; ne.p = null; keep(url, ne); lsPut(url, ne.at, txt); }
      else if (mem.get(url) === ne) mem.delete(url);
      return j;
    } catch (err) { if (mem.get(url) === ne) mem.delete(url); throw err; }
  }
  let tellT = 0; const told = new Set();
  function tell(url) { told.add(url); clearTimeout(tellT); tellT = setTimeout(() => { const urls = new Set(told); told.clear(); subs.forEach((fn) => { try { fn(urls); } catch (e) { console.warn("[mcsnap]", e); } }); }, 120); }
  // 中身を変える操作をしたとき：控えを全部捨てる（次は必ずサーバーの答えを待つ）
  function clear() { gen++; mem.clear(); lsEach((k) => { try { localStorage.removeItem(k); } catch {} }); }
  // ダッシュボードの前回の集計（public/mcdash.html が IndexedDB に置く控え）も、人が変わる・ログアウトするときに消す
  function dashDrop() { try { indexedDB.deleteDatabase("mcdash-snap"); } catch {} }
  // ほかの画面（架電の記録など）で中身が変わったかもしれないとき：控えは出すが、次に使うときに必ず読み直す
  //   （ページを読み直したあとの控えは、15秒より古ければどれも読み直すので、印を付けるのはメモリの控えだけでよい）
  function stale() { mem.forEach((e) => { e.stale = true; }); }
  // ほかの部品（切り口・流れ・MOCHICALL）が書き込みをしたときに呼ぶ。リスト管理の件数が変わる操作（サーバーの mcbalescache.js の WRITE_RE と同じ範囲）なら捨て、
  //   それ以外の書き込み（架電の記録など）は「次に使うときに読み直す」印だけ付ける
  //   グループを今日かけるリストに入れる（flow/push：2026-12-01 のあとから入った操作）も、今日の分の数が変わるので捨てる
  const WRITE_RE = /^\/api\/(mochica\/bales\/(?!feeds)|mccall\/(bales|from-bales|flow\/(assign\/(run|undo)|cfg|push)|today-mode|callable-import|nurture-handover|sources\/distribute|lists\/[^/]+\/(assign|from-bales|move)|mql\/refresh|cuts\/saved|junk-leads|stage-norm|apo\/run|sf-link\/(fix|undo)|sf-report\/import|member-clear))/;
  function wrote(url, method) { if (!method || String(method).toUpperCase() === "GET") return; if (WRITE_RE.test(String(url || ""))) clear(); else if (/^\/api\/(mccall|mochica)\//.test(String(url || ""))) stale(); }
  // ログインしている人を知らせる。前の人と違えば、前の人の控えを消す
  function setUser(email) {
    const u = String(email || "").toLowerCase(); if (!u || u === who) return false;
    const had = !!who; who = u; if (had) { clear(); dashDrop(); } try { localStorage.setItem(PRE + "who", u); } catch {}
    return had;
  }
  function signOut() { who = ""; clear(); dashDrop(); try { localStorage.removeItem(PRE + "who"); } catch {} }
  window.mcSnap = { get, clear, stale, wrote, setUser, signOut, on: (fn) => { subs.add(fn); return () => subs.delete(fn); }, has: (url) => { const e = entry(url); return !!(e && e.txt != null); } };
})();
