// リスト管理の「リスト分析」タブの下に出す「コール分析」（2026-12-18 餌取さん。はじめは「リスト分析の右隣に新しいタブ」だったが、
//   「リスト分析のタブで見れるように。新しくタブを作る必要はない」となった。リスト分析とは期間の選び方が違う（こちらは月単位）ので、期間の欄は別に持つ）。
//   ①組織全体 ②組織全体（週ごと）③個人ごと ④個人ごと（週ごと）を、コール数・接続数・アポ数・コール→接続率・接続→アポ率・コール→アポ率で並べる。
//   「期間は月単位で選べるように」：開始月と終了月を選ぶ（はじめは今月。よく使う区切りはボタン）。選んだ期間はこのブラウザに覚える。
//   数えるのはサーバー（server/mccallstats.js・管理者だけ）。数え方は隣のリスト分析と同じ（同じ期間なら数がそろう）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const pc = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : "-");
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j; };
  const tm = (s) => { const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${Number(m)}/${Number(d)}`; };
  const RELOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  // 月（YYYY-MM）。t からずらした月
  const ym = (t, add = 0) => { const d = new Date(t.getFullYear(), t.getMonth() + add, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const PRESETS = [
    { k: "tm", label: "今月", r: (t) => [ym(t), ym(t)] },
    { k: "lm", label: "先月", r: (t) => [ym(t, -1), ym(t, -1)] },
    { k: "m3", label: "直近3か月", r: (t) => [ym(t, -2), ym(t)] },
  ];
  let per = { k: "tm" }, data = null;
  try { const s = JSON.parse(localStorage.getItem("kb_cana_per") || "null"); if (s && (PRESETS.some((p) => p.k === s.k) || (s.k === "custom" && s.from && s.to))) per = s; } catch {}
  const range = () => { if (per.k === "custom") return [per.from, per.to]; return (PRESETS.find((p) => p.k === per.k) || PRESETS[0]).r(new Date()); };
  const setPer = (p, el) => { per = p; try { localStorage.setItem("kb_cana_per", JSON.stringify(per)); } catch {} data = null; load(el, false); };
  const monthTx = (m) => { const [y, mo] = String(m).split("-"); return `${y}年${Number(mo)}月`; };
  function perBar() {
    const [f, t] = range(), now = ym(new Date());
    return `<div class="la-per"><div class="la-chips" role="tablist" aria-label="期間">${PRESETS.map((p) => `<button type="button" role="tab" data-cper="${p.k}" class="${per.k === p.k ? "on" : ""}">${p.label}</button>`).join("")}</div>
      <span class="la-pd${per.k === "custom" ? " on" : ""}"><input type="month" data-cf value="${esc(f)}" max="${now}" aria-label="開始月"><span>〜</span><input type="month" data-ct value="${esc(t)}" max="${now}" aria-label="終了月"><button type="button" class="mt-btn ghost" data-cgo>この期間で見る</button></span></div>`;
  }
  function bindPer(el) {
    el.querySelectorAll("[data-cper]").forEach((b) => b.addEventListener("click", () => setPer({ k: b.dataset.cper }, el)));
    const go = el.querySelector("[data-cgo]");
    if (go) go.onclick = () => { const f = el.querySelector("[data-cf]").value, t = el.querySelector("[data-ct]").value;
      if (!f || !t) return; setPer({ k: "custom", from: f <= t ? f : t, to: f <= t ? t : f }, el); };
  }
  // 6つの数（コール・接続・アポ・3つの率）を表の1行の右側にする
  const nums = (x) => `<td>${nf(x.calls)}</td><td>${nf(x.conn)}</td><td>${nf(x.apo)}</td><td class="cn">${pc(x.conn, x.calls)}</td><td class="ca">${pc(x.apo, x.conn)}</td><td class="ap">${pc(x.apo, x.calls)}</td>`;
  // リスト分析の下に続けて出すので、区切りの見出しを付ける
  const TITLE = '<h3 class="cs-title">コール分析<small>月ごとのコール・接続・アポ</small></h3>';
  const HEAD = '<th>コール</th><th>接続</th><th>アポ</th><th title="接続 ÷ コール">コール→接続率</th><th title="アポ ÷ 接続">接続→アポ率</th><th title="アポ ÷ コール">コール→アポ率</th>';
  function draw(el) {
    const d = data, t = d.tot;
    const active = d.members.filter((m) => m.calls > 0);
    el.innerHTML = `<div class="la cs">${TITLE}
      ${perBar()}
      <div class="la-head"><span class="mc-note">${esc(d.fromM === d.toM ? monthTx(d.fromM) : `${monthTx(d.fromM)}〜${monthTx(d.toM)}`)}（${esc(md(d.from))}〜${esc(md(d.to))}）・MOCHICALL の記録・${esc(tm(d.at))} 時点</span><button type="button" class="mt-btn ghost" data-crel title="いまの記録で数え直します（5分ごとに自動で数え直しています）">${RELOAD}数え直す</button></div>
      <section><h4 class="cs-h">① 組織全体</h4>
        <div class="la-kpis cs-kpis">
          <div class="la-k"><span>コール数</span><b>${nf(t.calls)}</b></div>
          <div class="la-k"><span>接続数</span><b>${nf(t.conn)}</b></div>
          <div class="la-k"><span>アポ数</span><b>${nf(t.apo)}</b></div>
          <div class="la-k cn"><span>コール→接続率</span><b>${pc(t.conn, t.calls)}</b><small>接続数 ÷ コール数</small></div>
          <div class="la-k ca"><span>接続→アポ率</span><b>${pc(t.apo, t.conn)}</b><small>アポ数 ÷ 接続数</small></div>
          <div class="la-k tm"><span>コール→アポ率</span><b>${pc(t.apo, t.calls)}</b><small>アポ数 ÷ コール数</small></div>
        </div></section>
      <section><h4 class="cs-h">② 組織全体（週ごと）</h4><small class="cs-sub">週は月曜はじまり。日付はその週に実際にかけた最初の日〜最後の日</small>
        <div class="cs-tw"><table class="cs-tbl"><thead><tr><th>週</th>${HEAD}</tr></thead>
          <tbody>${d.weeks.map((w) => `<tr><th>${esc(w.label)}</th>${nums(w)}</tr>`).join("") || '<tr><td colspan="7" class="e">この期間の記録はまだありません</td></tr>'}</tbody></table></div></section>
      <section><h4 class="cs-h">③ 個人ごと</h4><small class="cs-sub">アポ数の多い順（同じならコール数の多い順）</small>
        <div class="cs-tw"><table class="cs-tbl"><thead><tr><th>名前</th>${HEAD}</tr></thead>
          <tbody>${d.members.map((m) => `<tr${m.calls ? "" : ' class="zero"'}><th>${esc(m.name)}</th>${nums(m)}</tr>`).join("") || '<tr><td colspan="7" class="e">この期間の記録はまだありません</td></tr>'}</tbody></table></div></section>
      <section><h4 class="cs-h">④ 個人ごと（週ごと）</h4><small class="cs-sub">期間中に実績のある人のみ</small>
        <div class="cs-tw"><table class="cs-tbl cs-pw"><thead><tr><th>名前</th><th class="w">週</th>${HEAD}</tr></thead>
          <tbody>${active.map((m) => m.weeks.map((w, i) => `<tr${i === 0 ? ' class="top"' : ""}>${i === 0 ? `<th rowspan="${m.weeks.length}">${esc(m.name)}</th>` : ""}<td class="w">${esc(w.label)}</td>${nums(w)}</tr>`).join("")).join("") || '<tr><td colspan="8" class="e">この期間の記録はまだありません</td></tr>'}</tbody></table></div></section>
    </div>`;
    el.querySelector("[data-crel]").onclick = () => load(el, true);
    bindPer(el);
  }
  // 期間を続けて切り替えたとき、前の期間の答えがあとから届いて上書きしないように、いちばん新しい頼みだけを描く
  let seq = 0;
  async function load(el, fresh) {
    const my = ++seq, [f, t] = range();
    const msg = (h) => { el.innerHTML = `<div class="la cs">${TITLE}${perBar()}${h}</div>`; bindPer(el); };
    if (!data || fresh) msg('<div class="mc-note">数えています…</div>');
    try {
      const j = await api(`/api/mccall/callstats?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}${fresh ? "&fresh=1" : ""}`);
      if (!el.isConnected || my !== seq) return;
      data = j; draw(el);
    } catch (e) {
      if (my !== seq) return;
      if (e.status === 403) { el.innerHTML = '<div class="mc-note" style="margin-top:14px">コール分析は、メンバー全員の数字が並ぶので管理者だけが見られます。</div>'; return; }
      msg(e.status === 400 ? `<div class="mc-note">${esc(e.message)}</div>` : `<div class="mc-note">読み込めませんでした：${esc(e.message)}。ページを読み直してください。</div>`);
    }
  }
  window.mcCallStats = { render: (el) => { if (data) draw(el); load(el, false); } };
})();
