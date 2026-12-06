// kinbot の画面：MiiTel 連携が入っていることを知らせ、SHOBO の「MiiTel から読む」を受け取る（2026-12-06 kinbot-ext から分けた）
// MiiTel：送れなかった文字起こし・議事録を、kinbot の画面から送り直す（2026-11-12）
async function kbFlushMiitel() {
  try { const st = await chrome.storage.local.get(["kbMiitelPending", "kbMiitelCrawl", "kbMiitelSeen", "kbMiitelLast", "kbMtVidProg"]); if (st.kbMtVidProg) document.documentElement.dataset.kbMtVid = JSON.stringify(st.kbMtVidProg); if (st.kbMiitelCrawl) document.documentElement.dataset.kbMtCrawl = JSON.stringify(st.kbMiitelCrawl);
    document.documentElement.dataset.kbMtDiag = JSON.stringify({ seen: (st.kbMiitelSeen || []).slice(-30), last: (st.kbMiitelLast || []).slice(-10), pending: (st.kbMiitelPending || []).length });
    const items = st.kbMiitelPending || []; if (!items.length) return;
    // 1件ずつ送って、送れたものから消す（1件の失敗で全部が残り続けないように）
    const left = [];
    for (const it of items) { try { const r = await fetch("/api/mochica/miitel/capture", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: [it] }) }); const j = await r.json().catch(() => null); if (!(j && j.ok)) left.push(it); } catch { left.push(it); } }
    await chrome.storage.local.set({ kbMiitelPending: left.slice(-60) }); } catch {}
}
setTimeout(kbFlushMiitel, 3000); setInterval(kbFlushMiitel, 15 * 1000);
document.documentElement.dataset.kbMiitelExt = "1";
window.addEventListener("message", (e) => { const d = e.data; if (!d || !d.__kbMiitelCrawl || e.source !== window) return;
  chrome.runtime.sendMessage({ type: "kb-miitel-crawl", urls: d.urls || [] }, (x) => window.postMessage({ __kbMiitelCrawlRes: true, ...(x || {}) }, "*")); });

// 拡張機能の合言葉（MiiTel の画面から kinbot へ送るときに使う）をもらっておく
(async () => { try { const r = await fetch("/api/mochica/miitel/ext-token", { credentials: "include" }); const j = await r.json().catch(() => null); if (j && j.token) await chrome.storage.local.set({ kbExtToken: j.token }); } catch {} })();
window.addEventListener("message", (e) => { const d = e.data; if (!d || !d.__kbMiitelAutoNow || e.source !== window) return; chrome.runtime.sendMessage({ type: "kb-miitel-auto-now" }, () => {}); });
try { document.documentElement.dataset.kbMiitelExtVer = chrome.runtime.getManifest().version; } catch {}
