// MOCHICALL の発信が Zoom に届いたかの見張りと、Zoom に渡す番号の整え（2026-12-24 福井さん「たまに Zoom とつながらなくなる課題を解決して」）
//
// なぜ作ったか：発信は zoomphonecall:// で Zoom アプリに渡すだけで、Zoom は結果を画面に返さない。
//   そのため、渡らなかったときも「発信しました」と出て、かけた人は待ってから気づき、かけ直すのにも2回押す必要があった。
//   12/16〜12/24 の記録を Zoom の通話履歴と突き合わせると、ふつうは5秒以内に発信されるのに、
//   ときどき押し直すまで15〜120秒かかっていた（12/17 11:28 岩浪さんの「zoomにつながらなく」）。
//   同じ時刻にほかの人は発信できていたので、サーバーではなく、その人のパソコンの Chrome → Zoom の受け渡しで切れている。
//
// どう見分けるか：Zoom に渡ると Zoom の窓（または Chrome の「Zoom を開きますか？」）が前に出て、この画面から操作が外れる。
//   数秒待っても外れなければ、渡っていないとみる。ただし Zoom が前に出てこないパソコンでは毎回まちがえてしまうので、
//   そのパソコンで「いつもは外れる」と分かっているときだけ、画面から知らせる。
(function () {
  const WAIT = 6000;      // 5秒以内に発信されるのがふつうなので、それより少しだけ長く待つ
  const KEEP = 20, NEED = 5, RATE = 0.8;   // 直近20回のうち5回以上・8割以上で外れていたパソコンだけ、知らせを出す
  const KEY = "mcc_zoomfg";

  // Zoom に渡す番号。「052-804-0480→3」（つながったら3を押す）のような書き足しまで数字としてつなげると、
  //   05280404803 という無い番号になって必ず失敗していた。書き足しの手前までを番号として使う
  const digits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9+]/g, "");
  function dialNumber(v) {
    const s = String(v || "").normalize("NFKC");
    const head = s.split(/→|⇒|⇨|->|=>|➡|内線|ext|[,、;/#*]|\n/i)[0];
    const n = digits(head);
    return n.length >= 9 ? n : digits(s);   // 手前だけでは番号にならないときは、今までどおり全部の数字を使う
  }

  const read = () => { try { const a = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
  const save = (hit) => { try { localStorage.setItem(KEY, JSON.stringify([...read(), hit ? 1 : 0].slice(-KEEP))); } catch { /* 覚えられなくても発信には関係ない */ } };
  const trust = (a) => { const n = a.filter(Boolean).length; return n >= NEED && n / a.length >= RATE; };

  let stop = null;   // 動いている見張りは1つだけ（かけ直し・次の会社の発信で、前の見張りは捨てる）
  // 発信した瞬間に呼ぶ。onMiss＝渡っていないとみたときに呼ぶ
  function watch(onMiss) {
    cancel();
    if (!document.hasFocus()) return;   // はじめから別の窓を見ているときは、見分けられない
    const end = (hit) => { cancel(); const known = trust(read()); save(hit); if (!hit && known) onMiss(); };
    const left = () => end(true);
    const vis = () => { if (document.hidden) left(); };
    window.addEventListener("blur", left); document.addEventListener("visibilitychange", vis);
    const t = setTimeout(() => end(false), WAIT);
    stop = () => { clearTimeout(t); window.removeEventListener("blur", left); document.removeEventListener("visibilitychange", vis); };
  }
  function cancel() { if (stop) stop(); stop = null; }

  window.mcDial = { dialNumber, watch, cancel, _t: { trust, WAIT, KEY } };
})();
