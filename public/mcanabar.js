// リスト管理の「分析」の上に置く、期間とグループの欄（2026-12-25 福井さん「期間とグループの欄を1つにまとめて」）。
//   前は、施策・人・会社の属性がそれぞれ自分の期間の欄を持っていて、画面を切り替えると期間が変わり、数を見比べられなかった。
//   ここで選んだ期間とグループを3つの画面が一緒に使う（「今日の進み」だけは1日ごとに見る画面なので、自分の日付のまま）。
//   期間はこのブラウザに覚える。グループは覚えない（次に開いたとき、一部だけの数字を全体と見まちがえないため）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${Number(m)}/${Number(d)}`; };
  const monthTx = (m) => { const [y, mo] = String(m).split("-"); return `${y}年${Number(mo)}月`; };
  const back = (t, n) => ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - n));
  const first = (t, n) => ymd(new Date(t.getFullYear(), t.getMonth() + n, 1));
  const PRESETS = [
    { k: "d7", label: "直近7日", r: (t) => [back(t, 6), ymd(t)] },
    { k: "d30", label: "直近30日", r: (t) => [back(t, 29), ymd(t)] },
    { k: "d90", label: "直近90日", r: (t) => [back(t, 89), ymd(t)] },
    { k: "tm", label: "今月", r: (t) => [first(t, 0), ymd(t)] },
    { k: "lm", label: "先月", r: (t) => [first(t, -1), ymd(new Date(t.getFullYear(), t.getMonth(), 0))] },
    { k: "m3", label: "直近3か月", r: (t) => [first(t, -2), ymd(t)] },
  ];
  // per：{ k: 上のどれか } か { k: "m", m: "YYYY-MM" }（月で選んだ）か { k: "custom", from, to }（日付で選んだ）
  const okPer = (s) => !!s && (PRESETS.some((p) => p.k === s.k) || (s.k === "m" && /^\d{4}-\d{2}$/.test(s.m || "")) || (s.k === "custom" && !!s.from && !!s.to));
  let per = { k: "d30" }, gid = 0, groups = null, groupsAt = 0, no = false, open = false, host = null, opt = {};
  try { const s = JSON.parse(localStorage.getItem("kb_ana_per") || "null"); if (okPer(s)) per = s; } catch {}
  function range(now = new Date()) {
    if (per.k === "custom") return [per.from, per.to];
    if (per.k === "m") { const [y, m] = per.m.split("-").map(Number), end = ymd(new Date(y, m, 0)), t = ymd(now); return [`${per.m}-01`, end > t ? t : end]; }
    return (PRESETS.find((p) => p.k === per.k) || PRESETS[1]).r(now);
  }
  // 月ごとにしか無いもの（人の「定性面」）に渡す月。「直近◯日」は月をまたぐので、終わりの日の月にする
  function months(now = new Date()) { const [f, t] = range(now); return /^d\d+$/.test(per.k) ? [t.slice(0, 7), t.slice(0, 7)] : [f.slice(0, 7), t.slice(0, 7)]; }
  const key = () => `${range().join("_")}_${gid}`;
  const query = () => { const [f, t] = range(); return `from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}${gid ? `&group=${gid}` : ""}`; };
  const group = () => (groups || []).find((g) => g.id === gid) || null;
  const perTx = () => (per.k === "m" ? monthTx(per.m) : per.k === "custom" ? `${md(per.from)}〜${md(per.to)}` : "");

  function html(now = new Date()) {
    const [f, t] = range(now), picked = perTx(), g = group(), today = ymd(now);
    const ms = Array.from({ length: 12 }, (_, i) => first(now, -i).slice(0, 7));
    const opts = (groups || []).map((x) => `<option value="${x.id}"${x.id === gid ? " selected" : ""}>${esc(x.name)}（${x.n ? `${nf(x.n)}社` : "まだ配っていません"}）</option>`).join("");
    return `<div class="anb-f"><b>期間</b><div class="la-chips" role="group" aria-label="期間">${PRESETS.map((p) => `<button type="button" data-bper="${p.k}" aria-pressed="${per.k === p.k}" class="${per.k === p.k ? "on" : ""}">${p.label}</button>`).join("")}<button type="button" data-bopen aria-expanded="${open}" class="${picked ? "on" : ""}" title="月か日付を選んで見ます（1年まで）">${picked ? `${esc(picked)} を変える` : "ほかの期間"}</button></div></div>
      ${groups && groups.length ? `<label class="anb-f"><b>グループ</b><select data-bgrp><option value="0">すべての架電</option>${opts}</select></label>` : ""}
      ${open ? `<div class="anb-x"><label>月で選ぶ <select data-bm><option value="">選んでください</option>${ms.map((m) => `<option value="${m}"${per.k === "m" && per.m === m ? " selected" : ""}>${monthTx(m)}</option>`).join("")}</select></label>
        <span class="la-pd${per.k === "custom" ? " on" : ""}">日付で選ぶ <input type="date" data-bf value="${esc(f)}" max="${today}" aria-label="開始日"><span>〜</span><input type="date" data-bt value="${esc(t)}" max="${today}" aria-label="終了日"><button type="button" class="mt-btn ghost" data-bgo>この日付で見る</button></span></div>` : ""}
      ${gid ? `<div class="anb-n">${!g ? "" : g.n ? `「${esc(g.name)}」から配った会社 ${nf(g.n)}社に、配った日以降にかけた記録だけを数えています。` : `「${esc(g.name)}」からは、まだ会社を配っていません。`}${opt.tab === "meas" ? "" : '<button type="button" class="la-glink" data-bmeas>今日に入れる・止めるのは「施策」で</button>'}<button type="button" class="la-glink" data-ball>すべての架電に戻す</button></div>` : ""}`;
  }
  function draw(focus) {
    if (!host || !host.isConnected) return;
    if (no) { host.innerHTML = ""; host.hidden = true; return; }
    host.hidden = false; host.className = "anb"; host.innerHTML = html();
    const on = (s, fn) => host.querySelectorAll(s).forEach((b) => b.addEventListener("click", () => fn(b)));
    on("[data-bper]", (b) => setPer({ k: b.dataset.bper }, `[data-bper="${b.dataset.bper}"]`));
    on("[data-bopen]", () => { open = !open; draw("[data-bopen]"); });
    on("[data-bgo]", () => { const f = host.querySelector("[data-bf]").value, t = host.querySelector("[data-bt]").value; if (f && t) setPer({ k: "custom", from: f <= t ? f : t, to: f <= t ? t : f }, "[data-bgo]"); });
    on("[data-ball]", () => setGid(0));
    on("[data-bmeas]", () => { if (opt.toMeas) opt.toMeas(); });
    const m = host.querySelector("[data-bm]"); if (m) m.onchange = () => { if (m.value) setPer({ k: "m", m: m.value }, "[data-bm]"); };
    const g = host.querySelector("[data-bgrp]"); if (g) g.onchange = () => setGid(g.value, "[data-bgrp]");
    // 描き直しても、キーボードの位置が欄の先頭に戻らないようにする
    if (focus) { const x = host.querySelector(focus); if (x) x.focus(); }
  }
  const changed = (focus) => { draw(focus); if (opt.onChange) opt.onChange(); };
  function setPer(p, focus) { per = p; if (p.k !== "m" && p.k !== "custom") open = false; try { localStorage.setItem("kb_ana_per", JSON.stringify(per)); } catch {} changed(focus); }
  function setGid(id, focus) { gid = Number(id) || 0; changed(focus); }
  // グループの一覧（5分ためる。「数え直す」を押したときは読み直す）
  async function loadGroups(fresh) {
    if (!fresh && groups && Date.now() - groupsAt < 5 * 60 * 1000) return;
    try {
      const r = await fetch(`/api/mccall/ana-groups${fresh ? "?fresh=1" : ""}`, { credentials: "include" });
      if (r.status === 403) { no = true; draw(); return; }   // 3つとも管理者だけの画面。わけは下の画面に出る
      const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
      groups = (j.items || []).filter((g) => g.n || !g.gone); groupsAt = Date.now();
    } catch { if (!groups) groups = []; }   // グループが読めなくても、期間だけで使えるようにする
    const a = document.activeElement, keep = host && a && host.contains(a) && a.matches("[data-bgrp]") ? "[data-bgrp]" : "";
    if (!(host && a && host.contains(a) && a.matches("input"))) draw(keep);   // 日付を打っている途中に描き直さない
  }
  //   o.tab：いまの画面（meas／cana／lana）、o.onChange：期間かグループが変わったとき、o.toMeas：「施策」へ移る
  function render(el, o) { host = el; opt = o || {}; draw(); loadGroups(false); }
  window.mcAnaBar = { render, range, months, key, query, gid: () => gid, group, setGid, reloadGroups: () => loadGroups(true), html };
})();
