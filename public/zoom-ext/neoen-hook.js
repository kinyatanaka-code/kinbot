// NEOEN（全社の接点ナビ・Apps Script）の画面の中で動く（ページと同じ世界）。2026-12-05 田中さん「NEOEN の接点を kincall で」
//   NEOEN の元データ（BigQuery）は外から読めないので、NEOEN の画面が使っている関数（google.script.run）を、
//   開いている人のログインのまま呼ぶ。読むだけの関数（検索・接点の中身・事業部と業種の一覧）しか呼ばない
(function () {
  //   Apps Script の画面の枠（…-script.googleusercontent.com と、その中の白紙の枠）だけで動く
  if (!/-script\.googleusercontent\.com$/.test(location.hostname) && !/-script\.googleusercontent\.com$/.test((() => { try { return window.parent.location.hostname; } catch { return ''; } })()) && location.protocol !== 'about:') return;
  if (window.__kbNeoenHook) return; window.__kbNeoenHook = true;
  const OK = new Set(["navSearch", "navParts", "navUnits", "navIndustries"]);
  window.addEventListener("message", (e) => {
    if (e.source !== window) return;
    const m = e.data; if (!m || m.kbNeoen !== "call") return;
    const reply = (o) => window.postMessage({ kbNeoen: "res", id: m.id, ...o }, "*");
    try {
      if (!OK.has(m.fn)) return reply({ ok: false, error: "使えない関数です" });
      const g = window.google && window.google.script && window.google.script.run;
      if (!g) return reply({ ok: false, error: "NEOEN の画面ではありません" });
      g.withSuccessHandler((v) => reply({ ok: true, v })).withFailureHandler((err) => reply({ ok: false, error: String((err && err.message) || err) }))[m.fn](...(Array.isArray(m.args) ? m.args : []));
    } catch (err) { reply({ ok: false, error: String((err && err.message) || err) }); }
  });
})();
