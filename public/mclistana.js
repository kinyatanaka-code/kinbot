// リスト管理の「リスト分析」タブ（2026-12-09 福井さん：リスト管理へのフィードバック）。
//   「担当接続に差が出すぎている。その中身が知りたい」「各メンバーはこういうところにかけた、その結果○○だった」
//   「セールスフォースのダッシュボードを参考に、円グラフや図解で直感的に」「説明文じゃなく図で」。
//   数えるのはサーバー（server/mclistana.js・MOCHICALL の記録・管理者だけ）。図は SVG と CSS だけで描く（ライブラリを足さない）。
//   時期一致率（2026-12-14 福井さん）：かけた月から見て検討時期が当月か翌月だったコールの割合（数えるのは server/mclistana.js）。
//   グループ（2026-12-24 福井さん「リスト分析の画面でグループごとに出せるように」）：上の欄でグループを1つ選ぶと、下の図が全部そのグループの分になる。
//   上から：数字のタイル → 属性を選んで「どこにかけて・どうだったか」（属性ごとの率・メンバーごとのかけ先の割合・メンバー×属性の接続率の表）→ お断り理由（ドーナツ）
//   2026-12-25 福井さん「重なっている表を消す」「配る・止めるは全体像と施策だけに」：期間とグループは分析の共通の欄（public/mcanabar.js）を使う。
//     担当接続率の差は「人」へ、取り込んだリスト・グループごとの成績は「施策」へ移した。リストのメンバーごとの割合は「人」から mix() で出す。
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
  const UNK_V = /^(不明|分からない|未確認|掲載の確認なし)$/;
  const colOf = (items) => { let i = 0; const m = new Map(); for (const it of items) m.set(it.v, UNK_V.test(it.v) ? UNK : PAL[i++ % PAL.length]); return m; };
  const BAR = window.mcAnaBar;   // 期間とグループの欄（分析の画面で共通）
  let dimK = "source", data = null, dkey = "";   // dkey：data がどの期間・グループの答えか
  try { dimK = localStorage.getItem("kb_lana_dim") || "source"; } catch {}
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${Number(m)}/${Number(d)}`; };
  // 取り込んだリストとグループは会社の属性ではなく「どの施策か」なので、ここには並べない（施策の画面と同じ表が2か所に出るのを避ける）
  const NOT_ATTR = ["list", "group"];

  // ドーナツ（お断り理由）。中央に合計
  function donut(items, total) {
    const R = 52, C = 2 * Math.PI * R; let off = 0;
    const cm = colOf(items.map((x) => ({ v: x.k })));
    const arcs = items.map((x) => { const len = total ? x.n / total * C : 0; const s = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${cm.get(x.k)}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(x.k)} ${nf(x.n)}件（${pc(x.n, total)}）</title></circle>`; off += len; return s; }).join("");
    return `<div class="la-donut"><svg viewBox="0 0 140 140" width="140" height="140" role="img" aria-label="お断り理由の割合">${arcs || `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${UNK}" stroke-width="22"/>`}<text x="70" y="66" text-anchor="middle" class="la-dn">${nf(total)}</text><text x="70" y="84" text-anchor="middle" class="la-dl">件</text></svg>
      <ul class="la-leg">${items.map((x) => `<li><i style="background:${cm.get(x.k)}"></i><span>${esc(x.k)}</span><b>${pc(x.n, total)}</b><small>${nf(x.n)}</small></li>`).join("") || '<li class="mc-note">まだありません</li>'}</ul></div>`;
  }

  // 属性ごとの結果：値ごとにコールの量（棒）と接続率・接続→アポ・アポ率
  function dimRates(dm, cm, total) {
    const mx = Math.max(1, ...dm.items.map((x) => x.calls)), sum = total;   // 割合＝この値にかけたコール ÷ 全コール（新卒媒体の掲載比率もここで見る）
    return `<div class="la-dr"><div class="la-dr-h"><span></span><span title="かけた本数と、全コールに占める割合">コール</span><span title="担当者と話せた ÷ コール">接続率</span><span title="アポ ÷ 担当者と話せた">接続→アポ</span><span title="お断り ÷ 担当者と話せた">お断り</span><span title="かけた月から見て、検討時期が当月か翌月だったコール ÷ コール">時期一致</span></div>
      ${dm.items.map((x) => `<div class="la-dr-r"><span class="v"><i style="background:${cm.get(x.v)}"></i>${esc(x.v)}</span>
        <span class="c"><i style="width:${(x.calls / mx * 100).toFixed(1)}%"></i><small>${nf(x.calls)}・${pc(x.calls, sum)}</small></span>
        <b class="cn">${pc(x.conn, x.calls)}</b><b class="ca">${pc(x.apo, x.conn)}</b><b class="rj">${pc(x.rej, x.conn)}</b><b class="tm" title="時期が分かるコール ${nf(x.tk)}・一致 ${nf(x.tm)}（うちアポ ${nf(x.tma)}）">${pc(x.tm, x.calls)}</b></div>`).join("")}</div>`;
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

  const mixOf = (d, dm, cm) => `${mixBars(d, dm, cm)}<div class="la-leg2">${dm.items.map((x) => `<span><i style="background:${cm.get(x.v)}"></i>${esc(x.v)}</span>`).join("")}</div>`;
  function draw(el) {
    const d = data;
    const dims = d.dims.filter((x) => !NOT_ATTR.includes(x.k)), dm = dims.find((x) => x.k === dimK) || dims[0];
    const cm = colOf(dm.items);
    const t = d.tot;
    el.innerHTML = `<div class="la">
      <div class="la-head"><span class="mc-note">${esc(md(d.from))}〜${esc(md(d.to))}（${nf(d.days)}日）・MOCHICALL の記録・${esc(tm(d.at))} 時点</span><button type="button" class="mt-btn ghost" data-lrel title="いまの記録で数え直します（30分ごとに自動で数え直しています）">${RELOAD}数え直す</button></div>
      <div class="la-kpis">
        <div class="la-k"><span>コール</span><b>${nf(t.calls)}</b></div>
        <div class="la-k cn"><span>接続率</span><b>${pc(t.conn, t.calls)}</b><small>${nf(t.conn)}</small></div>
        <div class="la-k ca"><span>接続→アポ</span><b>${pc(t.apo, t.conn)}</b><small>${nf(t.apo)}</small></div>
        <div class="la-k"><span>アポ率</span><b>${pc(t.apo, t.calls)}</b></div>
        <div class="la-k rj"><span>お断り</span><b>${nf(t.rej)}</b><small>接続の ${pc(t.rej, t.conn)}</small></div>
        <div class="la-k tm" title="かけた月から見て、検討時期（架電で聞いた④・㉖ → SF の検討開始時期）が当月か翌月だったコールの割合。&#10;その架電で初めて聞けた時期も入るので、アポの電話は一致側に寄りやすい"><span>時期一致率</span><b>${pc(t.tm, t.calls)}</b><small>時期が分かる ${pc(t.tk, t.calls)}・一致時のアポ率 ${pc(t.tma, t.tm)}</small></div></div>
      <section class="la-card"><div class="la-ch"><h4>どこにかけて、どうだったか</h4><div class="la-chips" role="tablist">${dims.map((x) => `<button type="button" role="tab" data-ldim="${x.k}" class="${x.k === dm.k ? "on" : ""}">${esc(x.label)}</button>`).join("")}</div></div>
        <div class="la-two"><div><h5>${esc(dm.label)}ごとの結果</h5>${dimRates(dm, cm, t.calls)}</div>
          <div><h5>メンバーごとのかけ先の割合</h5>${mixOf(d, dm, cm)}</div></div>
        <h5>メンバー × ${esc(dm.label)}：接続率</h5>${heat(d, dm)}</section>
      <section class="la-card la-rj"><h4>お断り理由</h4>${donut(d.reasons, d.reasons.reduce((a, x) => a + x.n, 0))}</section></div>`;
    el.querySelector("[data-lrel]").onclick = () => load(el, true);
    el.querySelectorAll("[data-ldim]").forEach((b) => b.addEventListener("click", () => { dimK = b.dataset.ldim; try { localStorage.setItem("kb_lana_dim", dimK); } catch {} draw(el); }));
  }

  // まだ数えていない期間は、数え終わるまで1回だけ待つ（何度も聞き直さない）
  async function get(q, fresh) {
    let j = await api(`/api/mccall/listana?${q}${fresh ? "&fresh=1&wait=1" : ""}`);
    if (j.state === "counting") j = await api(`/api/mccall/listana?${q}&wait=1`);
    if (!j.tot) throw new Error(`数えられませんでした。${j.error || ""}少し待って「数え直す」を押してください`);
    return j;
  }
  // 期間を続けて切り替えたとき、前の期間の答えがあとから届いて上書きしないように、いちばん新しい頼みだけを描く
  let seq = 0;
  async function load(el, fresh) {
    const my = ++seq, k = BAR.key(), [f, t] = BAR.range();
    const msg = (h) => { el.innerHTML = `<div class="la"><div class="mc-note">${h}</div></div>`; };
    if (dkey !== k || !data || fresh) msg(`数えています…（${esc(md(f))}〜${esc(md(t))} の記録を会社の属性と突き合わせています。はじめて見る期間は少し時間がかかります）`);
    if (fresh) BAR.reloadGroups();
    try {
      const j = await get(BAR.query(), fresh);
      if (!el.isConnected || my !== seq) return;
      data = j; dkey = k; draw(el);
    } catch (e) {
      if (!el.isConnected || my !== seq) return;
      if (e.status === 404 && BAR.gid()) {   // 作ったばかりのグループは、30分ためた答えにまだ無い。1回だけ数え直し、それでも無ければ（消した）全部に戻す
        if (!fresh) return load(el, true);
        alert(e.message); BAR.setGid(0); return;
      }
      msg(e.status === 403 ? "会社の属性の分析は、メンバー全員の数字が並ぶので管理者だけが見られます。" : e.status === 400 ? esc(e.message) : `読み込めませんでした：${esc(e.message)}。`);
    }
  }
  // 「人」の画面から：メンバーごとに、どの取り込んだリストへかけたか（配り方がかたよっていないか）。数え方と図はこの画面のものを使う
  async function mix(box, fresh) {
    const k = BAR.key();
    box.innerHTML = '<div class="mc-note">数えています…（はじめて見る期間は少し時間がかかります）</div>';
    try {
      const d = !fresh && dkey === k && data ? data : await get(BAR.query(), fresh);
      if (!box.isConnected || k !== BAR.key()) return;
      data = d; dkey = k;
      const dm = d.dims.find((x) => x.k === "list"), cm = colOf(dm.items);
      box.innerHTML = d.members.length ? `<div class="la-two"><div><h5>かけ先の割合</h5>${mixOf(d, dm, cm)}</div><div><h5>メンバー × リスト：接続率</h5>${heat(d, dm)}</div></div>` : '<div class="mc-note">この期間の記録はまだありません</div>';
    } catch (e) { if (box.isConnected && k === BAR.key()) box.innerHTML = `<div class="mc-note">${e.status === 404 ? "作ったばかりのグループなので、まだ数えていません。「会社の属性」で一度開くと出ます。" : `読み込めませんでした：${esc(e.message)}。`}</div>`; }
  }
  window.mcListAna = { render: (el) => { if (data && dkey === BAR.key()) draw(el); load(el, false); }, mix };
})();
