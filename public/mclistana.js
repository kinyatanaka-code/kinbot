// リスト管理の「リスト分析」タブ（2026-12-09 福井さん：リスト管理へのフィードバック）。
//   「担当接続に差が出すぎている。その中身が知りたい」「各メンバーはこういうところにかけた、その結果○○だった」
//   「セールスフォースのダッシュボードを参考に、円グラフや図解で直感的に」「説明文じゃなく図で」。
//   数えるのはサーバー（server/mclistana.js・直近90日の MOCHICALL の記録・管理者だけ）。図は SVG と CSS だけで描く（ライブラリを足さない）。
//   上から：数字のタイル → 担当接続率の差（メンバーの横棒）→ お断り理由（ドーナツ）→ 属性を選んで「どこにかけて・どうだったか」（属性ごとの率・メンバーごとのかけ先の割合・メンバー×属性の接続率の表）
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const pc = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : "-");
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j; };
  const tm = (s) => { const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const RELOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  // 値ごとの色（kinbot の緑を軸に、隣どうしが見分けられる順）。不明はいつも薄い灰色
  const PAL = ["#0d5b47", "#1d9e75", "#5DCAA5", "#0B6E78", "#9FD9DF", "#3E8E9E", "#D9A35B", "#E8C07D", "#7C9A92", "#B8C9C4", "#5C7377"];
  const UNK = "#DCE3E4";
  const colOf = (items) => { let i = 0; const m = new Map(); for (const it of items) m.set(it.v, it.v === "不明" || it.v === "分からない" ? UNK : PAL[i++ % PAL.length]); return m; };
  let dimK = "list", data = null;
  try { dimK = localStorage.getItem("kb_lana_dim") || "list"; } catch {}

  // ドーナツ（お断り理由）。中央に合計
  function donut(items, total) {
    const R = 52, C = 2 * Math.PI * R; let off = 0;
    const cm = colOf(items.map((x) => ({ v: x.k })));
    const arcs = items.map((x) => { const len = total ? x.n / total * C : 0; const s = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${cm.get(x.k)}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(x.k)} ${nf(x.n)}件（${pc(x.n, total)}）</title></circle>`; off += len; return s; }).join("");
    return `<div class="la-donut"><svg viewBox="0 0 140 140" width="140" height="140" role="img" aria-label="お断り理由の割合">${arcs || `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${UNK}" stroke-width="22"/>`}<text x="70" y="66" text-anchor="middle" class="la-dn">${nf(total)}</text><text x="70" y="84" text-anchor="middle" class="la-dl">件</text></svg>
      <ul class="la-leg">${items.map((x) => `<li><i style="background:${cm.get(x.k)}"></i><span>${esc(x.k)}</span><b>${pc(x.n, total)}</b><small>${nf(x.n)}</small></li>`).join("") || '<li class="mc-note">まだありません</li>'}</ul></div>`;
  }

  // 担当接続率の差：メンバーの横棒。点線はチームの平均。30本未満の人は薄く（率がぶれるため）
  function connBars(d) {
    const avg = d.tot.calls ? d.tot.conn / d.tot.calls : 0;
    const max = Math.max(avg, ...d.members.map((m) => (m.calls ? m.conn / m.calls : 0)), 0.0001);
    const w = (r) => `${Math.min(100, r / max * 100).toFixed(1)}%`;
    const rows = d.members.map((m) => { const r = m.calls ? m.conn / m.calls : 0; const few = m.calls < 30;
      const top = (d.reasonsBy[m.who] || [])[0];
      return `<div class="la-bar${few ? " few" : ""}" title="${esc(m.name)}：コール ${nf(m.calls)}・接続 ${nf(m.conn)}・アポ ${nf(m.apo)}・お断り ${nf(m.rej)}・${nf(m.days)}日（1日 ${m.perDay}本）${top ? `・いちばん多いお断り「${esc(top.k)}」` : ""}${few ? "\n30本未満なので率はぶれやすい" : ""}">
        <span class="nm">${esc(m.name)}</span>
        <span class="tr"><i style="width:${w(r)}" class="${r >= avg ? "up" : "dn"}"></i><em style="left:${w(avg)}"></em></span>
        <b>${pc(m.conn, m.calls)}</b><small>${nf(m.calls)}本・アポ ${pc(m.apo, m.conn)}・1日${m.perDay}本</small></div>`; }).join("");
    const g = d.gap;
    return `<div class="la-gap">${g ? `<span>最大 <b>${(g.max * 100).toFixed(1)}%</b></span><span>最小 <b>${(g.min * 100).toFixed(1)}%</b></span><span class="dif">差 <b>${((g.max - g.min) * 100).toFixed(1)}</b> ポイント</span>` : ""}<span class="avg"><em></em>チーム平均 ${(avg * 100).toFixed(1)}%</span></div>${rows || '<div class="mc-note">まだ記録がありません</div>'}`;
  }

  // 属性ごとの結果：値ごとにコールの量（棒）と接続率・接続→アポ・アポ率
  function dimRates(dm, cm) {
    const mx = Math.max(1, ...dm.items.map((x) => x.calls));
    return `<div class="la-dr"><div class="la-dr-h"><span></span><span>コール</span><span title="担当者と話せた ÷ コール">接続率</span><span title="アポ ÷ 担当者と話せた">接続→アポ</span><span title="お断り ÷ 担当者と話せた">お断り</span></div>
      ${dm.items.map((x) => `<div class="la-dr-r"><span class="v"><i style="background:${cm.get(x.v)}"></i>${esc(x.v)}</span>
        <span class="c"><i style="width:${(x.calls / mx * 100).toFixed(1)}%"></i><small>${nf(x.calls)}</small></span>
        <b class="cn">${pc(x.conn, x.calls)}</b><b class="ca">${pc(x.apo, x.conn)}</b><b class="rj">${pc(x.rej, x.conn)}</b></div>`).join("")}</div>`;
  }

  // メンバーごとのかけ先の割合（100% の積み上げ棒）：リストの種類の分配が均一かを見る
  function mixBars(d, dm, cm) {
    return d.members.map((m) => { const mx = m.mix[dm.k] || {}; const tot = Object.values(mx).reduce((a, b) => a + b, 0) || 1;
      const segs = dm.items.map((x) => { let n = mx[x.v] || 0; if (x.rest) n = x.by.find((b) => b.who === m.who)?.calls || 0; return [x, n]; }).filter(([, n]) => n > 0);
      return `<div class="la-mix"><span class="nm">${esc(m.name)}</span><span class="st">${segs.map(([x, n]) => `<i style="width:${(n / tot * 100).toFixed(2)}%;background:${cm.get(x.v)}" title="${esc(x.v)} ${nf(n)}本（${pc(n, tot)}）"></i>`).join("")}</span></div>`; }).join("");
  }

  // メンバー×属性の接続率の表（色が濃いほど接続率が高い）。「どこにかけて、どうだったか」
  function heat(d, dm) {
    const cols = dm.items;
    const avg = d.tot.calls ? d.tot.conn / d.tot.calls : 0;
    const cell = (b) => { if (!b || !b.calls) return '<td class="e">-</td>'; const r = b.conn / b.calls; const a = Math.min(1, r / Math.max(avg * 2, 0.0001));
      return `<td style="background:rgba(29,158,117,${(0.08 + a * 0.62).toFixed(2)});color:${a > 0.6 ? "#fff" : "#0F3D44"}" title="コール ${nf(b.calls)}・接続 ${nf(b.conn)}・アポ ${nf(b.apo)}"><b>${(r * 100).toFixed(0)}%</b><small>${nf(b.calls)}</small></td>`; };
    return `<div class="la-heat"><table><thead><tr><th></th>${cols.map((x) => `<th title="${esc(x.v)}">${esc(x.v)}</th>`).join("")}</tr></thead>
      <tbody>${d.members.map((m) => `<tr><th>${esc(m.name)}</th>${cols.map((x) => cell(x.by.find((b) => b.who === m.who))).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function draw(el) {
    const d = data;
    const dm = d.dims.find((x) => x.k === dimK) || d.dims[0]; dimK = dm.k;
    const cm = colOf(dm.items);
    const t = d.tot;
    el.innerHTML = `<div class="la">
      <div class="la-head"><span class="mc-note">直近${d.days}日・MOCHICALL の記録・${esc(tm(d.at))} 時点</span><button type="button" class="mt-btn ghost" data-lrel title="いまの記録で数え直します（30分ごとに自動で数え直しています）">${RELOAD}数え直す</button></div>
      <div class="la-kpis">
        <div class="la-k"><span>コール</span><b>${nf(t.calls)}</b></div>
        <div class="la-k cn"><span>接続率</span><b>${pc(t.conn, t.calls)}</b><small>${nf(t.conn)}</small></div>
        <div class="la-k ca"><span>接続→アポ</span><b>${pc(t.apo, t.conn)}</b><small>${nf(t.apo)}</small></div>
        <div class="la-k"><span>アポ率</span><b>${pc(t.apo, t.calls)}</b></div>
        <div class="la-k rj"><span>お断り</span><b>${nf(t.rej)}</b><small>接続の ${pc(t.rej, t.conn)}</small></div></div>
      <div class="la-grid">
        <section class="la-card"><h4>担当接続率の差</h4>${connBars(d)}</section>
        <section class="la-card"><h4>お断り理由</h4>${donut(d.reasons, d.reasons.reduce((a, x) => a + x.n, 0))}</section>
      </div>
      <section class="la-card"><div class="la-ch"><h4>どこにかけて、どうだったか</h4><div class="la-chips" role="tablist">${d.dims.map((x) => `<button type="button" role="tab" data-ldim="${x.k}" class="${x.k === dm.k ? "on" : ""}">${esc(x.label)}</button>`).join("")}</div></div>
        <div class="la-two"><div><h5>${esc(dm.label)}ごとの結果</h5>${dimRates(dm, cm)}</div>
          <div><h5>メンバーごとのかけ先の割合</h5>${mixBars(d, dm, cm)}<div class="la-leg2">${dm.items.map((x) => `<span><i style="background:${cm.get(x.v)}"></i>${esc(x.v)}</span>`).join("")}</div></div></div>
        <h5>メンバー × ${esc(dm.label)}：接続率</h5>${heat(d, dm)}</section></div>`;
    el.querySelector("[data-lrel]").onclick = () => load(el, true);
    el.querySelectorAll("[data-ldim]").forEach((b) => b.addEventListener("click", () => { dimK = b.dataset.ldim; try { localStorage.setItem("kb_lana_dim", dimK); } catch {} draw(el); }));
  }

  async function load(el, fresh) {
    if (!data || fresh) el.innerHTML = '<div class="mc-note">数えています…（直近90日の記録を会社の属性と突き合わせています。はじめは少し時間がかかります）</div>';
    try {
      let j = await api(`/api/mccall/listana${fresh ? "?fresh=1&wait=1" : ""}`);
      if (j.state === "counting") j = await api("/api/mccall/listana?wait=1");   // まだ数えていないときは、数え終わるまで1回だけ待つ（何度も聞き直さない）
      if (!el.isConnected) return;
      if (!j.tot) { el.innerHTML = `<div class="mc-note">数えられませんでした：${esc(j.error || "もう一度開いてください")}。少し待って「数え直す」を押してください。</div>`; return; }
      data = j; draw(el);
    } catch (e) {
      el.innerHTML = e.status === 403 ? '<div class="mc-note">リスト分析は、メンバー全員の数字が並ぶので管理者だけが見られます。</div>'
        : `<div class="mc-note">読み込めませんでした：${esc(e.message)}。ページを読み直してください。</div>`;
    }
  }
  window.mcListAna = { render: (el) => { if (data) draw(el); load(el, false); } };
})();
