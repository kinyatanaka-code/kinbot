// NEOEN（script.google.com）の一番上の画面：中の枠で動いている kinbot 連携の様子を右上に小さく出す（2026-12-05 うまく動かないときの手がかり）
(function () {
  if (window.top !== window || window.__kbNeoenTop) return; window.__kbNeoenTop = true;
  if (!/\/macros\//.test(location.pathname)) return;
  const el = document.createElement("div");
  el.style.cssText = "position:fixed;right:10px;top:10px;z-index:2147483000;max-width:360px;padding:6px 10px;border-radius:10px;background:#fff;border:1.5px solid #5DCAA5;color:#0d5b47;font:12px/1.5 sans-serif;box-shadow:0 3px 10px rgba(13,91,71,.15)";
  el.textContent = `kinbot 連携 ${chrome.runtime.getManifest().version}：中の画面を待っています…`;
  const add = () => document.body && !el.isConnected && document.body.appendChild(el);
  add(); document.addEventListener("DOMContentLoaded", add);
  chrome.runtime.onMessage.addListener((m) => { if (m && m.type === "kb-neoen-status") { add(); el.textContent = `kinbot 連携：${m.text}`; } });
})();
