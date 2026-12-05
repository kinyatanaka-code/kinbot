// NEOEN（全社の接点ナビ）を開いているあいだ、kincall のリストの会社の接点を少しずつ読んで kinbot に送る（2026-12-05 田中さん）
//   ・一番上の画面（script.google.com）で動かす。中の枠は Apps Script が書き直すたびに中身が消えるので、
//     関数を呼ぶときだけ background が中の枠に入って呼ぶ（kb-neoen-run）。こちらは消えないので、読み続けられる
//   ・kinbot に「次に読む会社」を聞く（かけるで開いた会社・kincall で「先に読む」にした会社が先）
//     → NEOEN で会社名を検索 → 名前が合う会社の接点の中身を読む → kinbot に送る
//   ・1社ずつ、間をあけて読む（NEOEN に負担をかけない）。NEOEN 側のデータは何も変えない
(function () {
  if (window.top !== window || window.__kbNeoenTop) return; window.__kbNeoenTop = true;
  if (!/\/macros\//.test(location.pathname)) return;
  const C = { deep: "#0d5b47", line: "#5DCAA5" };
  const ver = chrome.runtime.getManifest().version;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  //   会社名の照らし合わせ：「株式会社」などと空白を除いて小文字に（kinbot と同じ決まり）
  const key = (s) => String(s || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|\(株\)|\s/g, "").toLowerCase();
  const send = (m) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage(m, (r) => resolve(chrome.runtime.lastError || !r ? { ok: false, error: "拡張機能を読み込み直してください（chrome://extensions の更新ボタン）" } : r)); }
    catch { resolve({ ok: false, error: "拡張機能を読み込み直してください（chrome://extensions の更新ボタン）" }); }
  });
  const run = (fn, args, ms = 60000) => send({ type: "kb-neoen-run", fn, args, ms });
  const kb = (path, method = "GET", body) => send({ type: "kb-neoen-api", path, method, body });

  //   右下の小さな表示（いま何をしているか）
  const el = document.createElement("div");
  el.style.cssText = `position:fixed;right:14px;bottom:14px;z-index:2147483000;max-width:360px;padding:9px 12px;border-radius:12px;background:#fff;border:1.5px solid ${C.line};color:${C.deep};font:12.5px/1.5 sans-serif;box-shadow:0 4px 14px rgba(13,91,71,.15)`;
  const toast = (text, ok = true) => {
    if (document.body && !el.isConnected) document.body.appendChild(el);
    el.style.borderColor = ok ? C.line : "#e7b37a"; el.style.color = ok ? C.deep : "#7a4310";
    el.textContent = `kinbot 連携 ${ver}：${text}`;
  };

  async function one(name, prev) {
    const s = await run("navSearch", [name]);
    if (!s.ok) return { name, status: "err", data: { error: s.error } };
    const cands = Array.isArray(s.v) ? s.v : [];
    const k = key(name);
    let pick = cands.find((c) => key(c && c.name) === k);
    //   名前がぴったり合わなくても、候補が1社で、どちらかの名前がもう一方を含むなら同じ会社とみなす
    if (!pick && cands.length === 1) { const ck = key(cands[0].name); if (ck && k && (ck.includes(k) || k.includes(ck))) pick = cands[0]; }
    if (!pick) return { name, status: cands.length ? "many" : "none", data: { cands: cands.slice(0, 10) } };
    //   前に読んだときと接点の数・最後の日が同じなら、中身は読まない（毎日の確かめを軽く）
    if (prev && prev.total != null && String(prev.total) === String(pick.total) && String(prev.last || "") === String(pick.last || "")) return { name, status: "same" };
    const p = await run("navParts", [pick.nkey, ["head", "people", "pairs", "history", "deals"]]);
    return { name, status: "ok", v: 2, data: { pick, cands: cands.slice(0, 5), parts: p.ok ? p.v : null, partsErr: p.ok ? "" : p.error } };
  }

  //   NEOEN の全社数：「リスト作成」の条件で絞り込みを、条件なしで呼んだときの数（6時間に1回 kinbot に送る）
  let countedAt = 0;
  async function countAll() {
    if (Date.now() - countedAt < 6 * 3600000) return; countedAt = Date.now();
    const f = await run("navFilter", [{ ind: "", kw: "", last: "", minUnits: "", deal: "", metUnit: "", notUnit: "" }], 120000);
    const n = f.ok && f.v && Number(f.v.count);
    if (n) await kb("/api/neoen/meta", "POST", { total: n });
  }
  //   kinbot から頼まれた仕事（まとめて接点を付ける・一覧を取るなど）を先にやる。結果はそのまま kinbot へ
  async function jobs() {
    let did = 0;
    for (;;) {
      const j = await kb("/api/neoen/jobs?limit=1");
      const list = (j.ok && j.jobs) || []; if (!list.length) return did;
      for (const x of list) {
        toast(`まとめて読んでいます…（${x.fn}・${did + 1}件目）`);
        const r = await run(x.fn, x.args || [], 330000);
        if (r.nohere) { toast("NEOEN の画面が出るのを待っています…", false); await sleep(5000); return did; }
        const s = await kb("/api/neoen/job-result", "POST", { id: x.id, ok: !!r.ok, v: r.v, error: r.error });
        if (!s.ok) toast(`結果を送れませんでした：${s.error}`, false);
        did++; await sleep(1000);
      }
    }
  }
  let total = 0;
  async function loop() {
    for (;;) {
      await countAll();
      if (await jobs()) continue;
      const t = await kb("/api/neoen/todo?limit=10");
      if (!t.ok) { toast(`${t.error}（1分後にやり直します）`, false); await sleep(60000); continue; }
      const items = t.items || (t.names || []).map((name) => ({ name }));
      if (!items.length) {
        toast(`読む会社はいまありません（これまで ${total}社 送りました）`);
        //   毎日の自動で開いたタブなら、ここで閉じる
        const d = await send({ type: "kb-neoen-done" }); if (d && d.closed) return;
        await sleep(10 * 60000); continue;
      }
      const out = [];
      for (const it of items) {
        const n = it.name;
        toast(`「${n}」を${it.total != null ? "確かめて" : "読んで"}います…（これまで ${total}社）`);
        const r = await one(n, it);
        //   画面が読み込み直し中などで中の枠が無いときは、その会社は送らずに少し待つ
        if (r.status === "err" && /画面がまだ出ていません/.test(r.data.error || "")) { toast("NEOEN の画面が出るのを待っています…", false); await sleep(5000); continue; }
        out.push(r); await sleep(1500);
      }
      if (!out.length) continue;
      const r = await kb("/api/neoen/save", "POST", { items: out });
      const bad = out.filter((x) => x.status === "err");
      if (r.ok) { total += out.length - bad.length; toast(`${r.saved || 0}社 送りました（これまで ${total}社）${bad.length ? `／読めなかった ${bad.length}社：${String(bad[0].data.error).slice(0, 60)}` : ""}`, !bad.length); }
      else toast(`送れませんでした：${r.error}`, false);
      await sleep(3000);
    }
  }

  //   NEOEN の画面が出るのを待ってから始める（タブの名前が NEOEN のときだけ。ほかの Apps Script の画面では動かない）
  (async () => {
    for (let i = 0; ; i++) {
      if (/NEOEN/.test(document.title)) {
        const p = await run("probe", []);
        if (p.ok && p.v) { toast("NEOEN の画面を見つけました。読み始めます"); return loop(); }
        if (i > 3) toast(p.ok ? "NEOEN の画面が描き終わるのを待っています…" : `中の画面を待っています…（${p.error}）`, p.ok);
      } else if (i > 10) return;   // NEOEN ではない Apps Script の画面
      await sleep(2000);
    }
  })();
})();
