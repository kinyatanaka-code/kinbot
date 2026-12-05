// NEOEN（全社の接点ナビ）を開いているあいだ、kincall のリストの会社の接点を少しずつ読んで kinbot に送る（2026-12-05 田中さん）
//   ・kinbot に「次に読む会社」を聞く（かけるで開いた会社が先）→ NEOEN で会社名を検索 → 名前が合う会社の接点の中身を読む → kinbot に送る
//   ・1社ずつ、間をあけて読む（NEOEN に負担をかけない）。NEOEN 側のデータは何も変えない
(function () {
  //   Apps Script の画面の枠（…-script.googleusercontent.com と、その中の白紙の枠）だけで動く
  if (!/-script\.googleusercontent\.com$/.test(location.hostname) && !/-script\.googleusercontent\.com$/.test((() => { try { return window.parent.location.hostname; } catch { return ''; } })()) && location.protocol !== 'about:') return;
  if (window.__kbNeoen) return; window.__kbNeoen = true;
  const C = { deep: "#0d5b47", main: "#1d9e75", line: "#5DCAA5" };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  //   NEOEN の画面か：中の枠の文字に「NEOEN」と「接点ナビ」がある（Apps Script の画面は白紙の枠の中に書かれる）
  const isNeoen = () => { const t = String(document.body ? document.body.innerText.slice(0, 1500) : ""); return /NEOEN/.test(t) && /接点/.test(t); };
  //   会社名の照らし合わせ：「株式会社」などと空白を除いて小文字に（kinbot と同じ決まり）
  const key = (s) => String(s || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|\(株\)|\s/g, "").toLowerCase();

  let seq = 0; const pend = new Map();
  const onRes = (e) => { if (e.source !== window) return; const m = e.data; if (!m || m.kbNeoen !== "res") return; const p = pend.get(m.id); if (p) { pend.delete(m.id); p(m); } };
  //   書き直しで受け口が消えても付け直す（neoen-hook.js と同じ）
  setInterval(() => { const r = document.documentElement; if (r && r.dataset.kbNeoenIso !== "1") { r.dataset.kbNeoenIso = "1"; window.addEventListener("message", onRes); } }, 500);
  const call = (fn, args, ms = 60000) => new Promise((res) => { const id = ++seq; const t = setTimeout(() => { pend.delete(id); res({ ok: false, error: "時間切れ" }); }, ms); pend.set(id, (m) => { clearTimeout(t); res(m); }); window.postMessage({ kbNeoen: "call", id, fn, args }, "*"); });
  const kb = (path, method = "GET", body) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage({ type: "kb-neoen-api", path, method, body }, (r) => resolve(chrome.runtime.lastError || !r ? { ok: false, error: "拡張機能を読み込み直してください" } : r)); }
    catch { resolve({ ok: false, error: "拡張機能を読み込み直してください" }); }
  });

  //   この枠で拡張機能が動いていることを、一番上の NEOEN の画面に知らせる（右上の小さな表示。うまく動かないときの手がかり）
  const status = (text) => { try { chrome.runtime.sendMessage({ type: "kb-neoen-status", text: `${text}（${location.host.slice(0, 12)}…${location.pathname.slice(0, 20)}）` }); } catch {} };
  function toast(text, ok) {
    let el = document.getElementById("kbNeoenToast");
    if (!el) { el = document.createElement("div"); el.id = "kbNeoenToast"; el.style.cssText = `position:fixed;right:14px;bottom:14px;z-index:2147483000;max-width:340px;padding:9px 12px;border-radius:12px;background:#fff;border:1.5px solid ${C.line};color:${C.deep};font:12.5px/1.5 sans-serif;box-shadow:0 4px 14px rgba(13,91,71,.15)`; document.body.appendChild(el); }
    el.style.borderColor = ok ? C.line : "#e7b37a"; el.style.color = ok ? C.deep : "#7a4310";
    el.textContent = `kinbot 連携：${text}`;
  }

  async function one(name) {
    const s = await call("navSearch", [name]);
    if (!s.ok) return { name, status: "err", data: { error: s.error } };
    const cands = Array.isArray(s.v) ? s.v : [];
    const k = key(name);
    let pick = cands.find((c) => key(c && c.name) === k);
    //   名前がぴったり合わなくても、候補が1社で、どちらかの名前がもう一方を含むなら同じ会社とみなす
    if (!pick && cands.length === 1) { const ck = key(cands[0].name); if (ck && k && (ck.includes(k) || k.includes(ck))) pick = cands[0]; }
    if (!pick) return { name, status: cands.length ? "many" : "none", data: { cands: cands.slice(0, 10) } };
    const p = await call("navParts", [pick.nkey, ["head", "people", "pairs", "history", "deals"]]);
    return { name, status: "ok", v: 1, data: { pick, cands: cands.slice(0, 5), parts: p.ok ? p.v : null, partsErr: p.ok ? "" : p.error } };
  }

  let total = 0;
  async function loop() {
    toast("NEOEN の接点を kincall に送る準備をしています…", true);
    for (;;) {
      const t = await kb("/api/neoen/todo?limit=10");
      if (!t.ok) { toast(`${t.error}（1分後にやり直します）`, false); await sleep(60000); continue; }
      const names = t.names || [];
      if (!names.length) { toast(`読む会社はいまありません（これまで ${total}社 送りました）`, true); await sleep(60000); continue; }
      const out = [];
      for (const n of names) { toast(`「${n}」を読んでいます…（これまで ${total}社）`, true); out.push(await one(n)); await sleep(1500); }
      const r = await kb("/api/neoen/save", "POST", { items: out });
      if (r.ok) { total += r.saved || 0; toast(`${r.saved || 0}社 送りました（これまで ${total}社）`, true); } else toast(`送れませんでした：${r.error}`, false);
      await sleep(3000);
    }
  }
  //   NEOEN の画面が描き終わるのを待ってから始める（中の画面だけで動く）
  let tries = 0;
  status("拡張機能が枠に入りました");
  const t0 = setInterval(() => { tries++; if (isNeoen()) { clearInterval(t0); status("NEOEN の画面を見つけました。読み始めます"); loop(); } else if (tries > 40) { clearInterval(t0); status("この枠は NEOEN の画面ではありません"); } }, 1500);
})();
