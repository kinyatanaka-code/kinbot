// kinbot MiiTel 連携（2026-12-06 田中さん「ミーテるの拡張機能は今の拡張機能ファイルから分けてダウンロードできるように。めちゃくちゃ重たい」）。
//   kinbot-ext から MiiTel の部分だけを取り出した拡張機能。MiiTel を使う人（MOCHICA の営業）だけが入れる。
//   MiiTel の画面で読んだ文字起こし・議事録・録画を kinbot に送り、20分ごと（平日10〜19時）に新しい会議を裏のタブで開いて読む
// kinbot の合言葉：無ければ、この Chrome の kinbot のログインで取りにいく（拡張機能を入れ直した直後に「合言葉がありません」で止まらないように）（2026-11-15）
async function kbTok() {
  try {
    const t = (await chrome.storage.local.get(["kbExtToken"])).kbExtToken; if (t) return t;
    const r = await fetch("https://kinbot-production-225f.up.railway.app/api/mochica/miitel/ext-token", { credentials: "include", redirect: "manual" });
    const j = await r.json().catch(() => null); if (j && j.token) { await chrome.storage.local.set({ kbExtToken: j.token }); return j.token; }
  } catch {}
  return "";
}
// MiiTel の文字起こし・議事録を kinbot へ（2026-11-12）
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.type !== "kb-miitel-capture") return;
  (async () => {
    try {
      const tk = (await kbTok());
      const r = await fetch("https://kinbot-production-225f.up.railway.app/api/mochica/miitel/ext/capture", { method: "POST", credentials: "include", redirect: "manual", headers: { "content-type": "application/json", "x-kb-ext": tk }, body: JSON.stringify({ items: msg.items || [] }) });
      const j = await r.json().catch(() => null); reply({ ok: !!(j && j.ok), status: r.status });
    } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
  })();
  return true;
});
// MiiTel の会議のページを裏で1件ずつ開いて、文字起こし・議事録を読ませる（SHOBO の「MiiTel から読む」）（2026-11-12）
let kbMtCrawling = false;
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.type !== "kb-miitel-crawl") return;
  const urls = (msg.urls || []).filter((u) => /^https:\/\/[a-z0-9.-]+\.miitel\.com\/app\/video\//i.test(u)).slice(0, 300);
  if (kbMtCrawling) { reply({ ok: false, error: "いま読んでいる最中です" }); return; }
  reply({ ok: true, count: urls.length });
  kbMtCrawl(urls);
  return true;
});
async function kbMtCrawl(urls) {
  if (kbMtCrawling) return; kbMtCrawling = true;
  try {
    let done = 0;
    for (const u of urls) {
      try {
        const tab = await chrome.tabs.create({ url: u, active: false });
        if (/#kbGrabVideo/.test(u)) {
          // 録画：ページが「終わった」と知らせるまで待つ（最長20分）
          await chrome.storage.local.set({ kbMtVidDone: "", kbMtVidProg: null }); const t0 = Date.now();
          // 終わったら次へ。進み具合が2分止まったら（録画が無い・読めない）あきらめて次へ。最長15分
          for (let k = 0; k < 180; k++) { await new Promise((r) => setTimeout(r, 5000)); const st0 = await chrome.storage.local.get(["kbMtVidDone", "kbMtVidProg"]); if (st0.kbMtVidDone) break;
            const lastAt = (st0.kbMtVidProg && st0.kbMtVidProg.at) || t0; if (Date.now() - lastAt > 120000) break; }
        } else await new Promise((r) => setTimeout(r, 14000));   // ページが文字起こし・議事録を取ってくるまで待つ
        await chrome.tabs.remove(tab.id).catch(() => {});
      } catch {}
      done++; await chrome.storage.local.set({ kbMiitelCrawl: { done, total: urls.length, at: Date.now() } });
    }
  } finally { kbMtCrawling = false; }
}
// 自動：20分ごとに kinbot から「次に読む会議」をもらって、裏で読む（Chrome が開いていて、MiiTel にログインしていれば動く）（2026-11-12）
// 見張る時間：平日の10時〜19時（このパソコンの時計で）（2026-11-15 田中さん）
const kbWorkHours = () => { const d = new Date(); const w = d.getDay(), h = d.getHours(); return w >= 1 && w <= 5 && h >= 10 && h < 19; };
async function kbMtAuto() {
  try {
    if (kbMtCrawling || !kbWorkHours()) return;
    const tk = (await kbTok()); if (!tk) return;
    const r = await fetch("https://kinbot-production-225f.up.railway.app/api/mochica/miitel/ext/todo?limit=6", { headers: { "x-kb-ext": tk } });
    const j = await r.json().catch(() => null); if (!j || !j.ok || !(j.urls || []).length) return;
    await chrome.storage.local.set({ kbMtAutoAt: Date.now() });
    await kbMtCrawl(j.urls);
  } catch {}
}
chrome.alarms.create("kb-miitel-auto", { periodInMinutes: 20, delayInMinutes: 2 });
chrome.alarms.onAlarm.addListener((a) => { if (a && a.name === "kb-miitel-auto") kbMtAuto(); });
chrome.runtime.onMessage.addListener((msg, sender, reply) => { if (msg && msg.type === "kb-miitel-auto-now") { kbMtAuto(); reply({ ok: true }); return true; } });

// ===== 過去の会議の文字起こし・議事録をまとめて読む（2026-11-15）=====
//   kinbot に「まだの会議」（録画は後回し・同じ会議は2回まで）を10件ずつ聞き、裏のタブで順に開く。止めるまで、または無くなるまで続ける
let kbMtBackStop = false;
async function kbMtBackfill(days) {
  const st0 = await chrome.storage.local.get(["kbMtBackDet"]); if (st0.kbMtBackDet && st0.kbMtBackDet.running && Date.now() - st0.kbMtBackDet.at < 600000) return;
  kbMtBackStop = false; let done = 0;
  await chrome.storage.local.set({ kbMtBackDet: { running: true, done, at: Date.now() } });
  try {
    const tk = (await kbTok()); if (!tk) throw new Error("no token");
    for (let k = 0; k < 3000 && !kbMtBackStop; k++) {
      while (kbMtCrawling) await new Promise((r) => setTimeout(r, 5000));   // 自動の読み込みが動いていれば待つ
      const r = await fetch(`https://kinbot-production-225f.up.railway.app/api/mochica/miitel/ext/todo?limit=10&novideo=1&days=${days}`, { headers: { "x-kb-ext": tk } });
      const j = await r.json().catch(() => null); const urls = (j && j.urls) || []; if (!urls.length) break;
      await chrome.storage.local.set({ kbMtBackDet: { running: true, done, at: Date.now(), left: j.left ?? null }, kbMiitelCrawl: { done: 0, total: urls.length, at: Date.now() } });
      await kbMtCrawl(urls); done += urls.length;
      await chrome.storage.local.set({ kbMtBackDet: { running: true, done, at: Date.now(), left: j.left != null ? Math.max(0, j.left - urls.length) : null } });
    }
  } catch {}
  await chrome.storage.local.set({ kbMtBackDet: { running: false, done, stopped: kbMtBackStop, at: Date.now() } });
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg) return;
  if (msg.type === "kb-miitel-backfill") { kbMtBackfill(Math.max(1, Math.min(3650, Number(msg.days) || 3650))); reply({ ok: true }); return true; }
  if (msg.type === "kb-miitel-backfill-stop") { kbMtBackStop = true; reply({ ok: true }); return true; }
});

// 自分で新しい版に入れ替わる：フォルダの manifest.json の版が変わっていたら読み込み直す（MiiTel を読んでいる最中はやめる）
async function kbSelfUpdate() {
  try {
    if (kbMtCrawling) return;
    const r = await fetch(chrome.runtime.getURL("manifest.json") + "?t=" + Date.now(), { cache: "no-store" }); const m = await r.json();
    if (m && m.version && m.version !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch {}
}
chrome.alarms.create("kb-self-update", { periodInMinutes: 10, delayInMinutes: 3 });
chrome.alarms.onAlarm.addListener((a) => { if (a && a.name === "kb-self-update") kbSelfUpdate(); });
