// リスト管理の「かけ先分析」タブ（2026-12-01 福井さん「デイリー単位で、今日かけるリストに割り振った会社の切り口ごとの数と、
//   その中で実際にかけた数の属性分析。メンバーごとにも」）。数えるのはサーバー（server/mctodayana.js）。
//   日付とメンバーを選ぶと、その日の今日かけるリストの会社を、切り口ごとに「割り振った数・かけた数・かけた率」で並べる。
//   かけた率が全体より目立って低い値は橙にする（どんな会社が後回しにされているかが一目で分かるように）
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const pct = (a, b) => (b ? Math.round(a / b * 100) : 0);
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const WD = "日月火水木金土";
  const dayTxt = (d, today) => { const t = new Date(`${d}T00:00:00+09:00`); return `${t.getMonth() + 1}/${t.getDate()}（${WD[t.getDay()]}）${d === today ? " 今日" : ""}`; };
  const RELOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  let day = "", member = "", busy = false;

  // かけた率の色：件数が少ない値（5件未満）は色を付けない（1〜2件で 0% や 100% と目立たせないため）
  const tone = (x, base) => { if (x.n < 5) return ""; const r = pct(x.called, x.n); return r <= base - 15 ? "lo" : r >= base + 15 ? "hi" : ""; };
  const tip = (x) => `割り振り ${nf(x.n)}件・かけた ${nf(x.called)}件・担当者につながった ${nf(x.person)}件・アポ ${nf(x.apo)}件`;

  //   fresh＝「読み直す」を押したとき（サーバーの控えを使わずに数え直す。10秒以内に数えたばかりならそれを使う）
  async function render(root, fresh) {
    if (!root) return;
    if (!root.querySelector("[data-ta]")) root.innerHTML = '<div data-ta><div class="mc-note">数えています…</div></div>';
    const box = root.querySelector("[data-ta]");
    let d;
    try { busy = true; d = await api(`/api/mccall/today-ana?day=${encodeURIComponent(day)}&member=${encodeURIComponent(member)}${fresh ? "&fresh=1" : ""}`); }
    catch (e) { if (box.isConnected) box.innerHTML = `<div class="ct-box"><p class="mc-note">かけ先分析を数えられませんでした：${esc(e.message)}　少し待ってから「読み直す」を押すか、ページを読み直してください。</p><button type="button" class="mt-btn ghost" data-tare>${RELOAD} 読み直す</button></div>`; box.querySelector("[data-tare]")?.addEventListener("click", () => render(root, true)); return; }
    finally { busy = false; }
    if (!box.isConnected) return;
    day = d.day; member = d.member || "";
    draw(root, box, d);
  }

  function draw(root, box, d) {
    const T = d.total || {}, base = pct(T.called, T.n);
    if (!(d.days || []).length) { box.innerHTML = '<div class="ct-box"><p class="mc-note">まだ今日かけるリストを作った日がありません。インサイドが MOCHICALL で「今日かける」を開くと、その日の分が作られます。</p></div>'; return; }
    const dayOpts = d.days.map((x) => `<option value="${esc(x.day)}" ${x.day === d.day ? "selected" : ""}>${esc(dayTxt(x.day, d.today))}・${nf(x.members)}人・${nf(x.n)}件</option>`).join("");
    const mems = d.members || [];
    const memOpts = `<option value="">全員（${nf(mems.length)}人）</option>` + mems.map((m) => `<option value="${esc(m.who)}" ${m.who === member ? "selected" : ""}>${esc(m.who)}（${nf(m.n)}件）</option>`).join("");
    const kpi = (lbl, v, sub, cls = "") => `<div class="ta-k ${cls}"><span>${lbl}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
    // メンバーごとの表：押すとその人で絞る。かけた率の帯で、だれの分が残っているかを見る
    const memRow = (m) => { const r = pct(m.called, m.n); return `<tr class="${m.who === member ? "on" : ""}" data-tamem="${esc(m.who)}" tabindex="0" title="押すと、${esc(m.who)} さんの今日かけるリストで切り口を見ます">
      <th>${esc(m.who)}</th><td>${nf(m.n)}</td><td>${nf(m.called)}</td><td><span class="ta-rt"><span class="ta-bar"><i style="width:${Math.min(100, r)}%"></i></span><b>${r}%</b></span></td><td>${nf(m.person)}</td><td>${nf(m.apo)}</td><td>${nf(m.calls)}</td></tr>`; };
    const card = (c) => {
      const max = Math.max(1, ...c.items.map((x) => x.n));
      const body = c.items.length ? c.items.map((x) => { const r = pct(x.called, x.n), t = x.rest ? "" : tone(x, base);
        return `<div class="ta-v ${x.rest ? "rest" : ""} ${t}" title="${esc(`${x.rest ? x.label : x.v}\n${tip(x)}`)}"><span>${esc(x.rest ? x.label : x.v)}</span><em>${nf(x.n)}</em><em class="c">${nf(x.called)}</em><small>${r}%</small>
          <i class="ta-vb" style="width:${Math.round(x.n / max * 100)}%"><i style="width:${r}%"></i></i></div>`; }).join("")
        : '<div class="ct-empty">当てはまる会社がありません</div>';
      return `<div class="ct-card"><div class="ct-card-h"><span class="ct-no">${c.no}</span><b>${esc(c.label)}</b></div><div class="ta-v h"><span>値</span><em>割り振り</em><em>かけた</em><small>かけた率</small></div>${body}</div>`;
    };
    box.innerHTML = `<div class="ct-bar">
        <div class="ct-row"><span class="mc-note">日付</span><select class="ct-inp" data-taday aria-label="日付">${dayOpts}</select>
          <span class="mc-note">メンバー</span><select class="ct-inp" data-tamsel aria-label="メンバー">${memOpts}</select>
          <span style="flex:1"></span><button type="button" class="mt-btn ghost" data-tare title="いまの架電を数え直します（今日の分は1分ごとに新しくなります）">${RELOAD} 読み直す</button></div>
        <div class="ta-kpis">${kpi("割り振った会社", `${nf(T.n)}<small>件</small>`, member ? esc(member) : "全員の今日かけるリスト")}${kpi("かけた会社", `${nf(T.called)}<small>件</small>`, `かけた率 ${base}%・架電 ${nf(T.calls)}回`, "c")}
          ${kpi("かけ残し", `${nf(Math.max(0, T.n - T.called))}<small>件</small>`, "その日に1回もかけていない", "lo")}${kpi("担当者につながった", `${nf(T.person)}<small>件</small>`, `かけた会社の ${pct(T.person, T.called)}%`)}${kpi("アポ", `${nf(T.apo)}<small>件</small>`, `かけた会社の ${pct(T.apo, T.called)}%`, "apo")}</div>
        <p class="ta-note">かけた＝その日（0〜24時）に MOCHICALL でだれかが1回以上かけた会社。切り口の値は<b>いまの値</b>です（その日の値は残っていないため）。かけると値が書き換わる切り口（${esc((d.skipped || []).join("・"))}）は外し、ステージは取り込んだときの値だけで見ます。${T.nolead ? `MOCHICALL のリードに結びつかない ${nf(T.nolead)}件は、件数には入れ、切り口には入れていません。` : ""}</p>
      </div>
      <div class="ct-box ta-mem"><div class="ct-gh" style="margin-top:0"><h4>メンバーごと</h4><span class="mc-note">押すと、その人の分で下の切り口を見ます${member ? `　<button type="button" class="bl-lc-sub" data-taall>全員に戻す</button>` : ""}</span></div>
        <div class="ta-tblw"><table class="ta-tbl"><thead><tr><th>メンバー</th><th>割り振り</th><th>かけた</th><th>かけた率</th><th>担当者接続</th><th>アポ</th><th>架電数</th></tr></thead><tbody>${mems.map(memRow).join("")}</tbody></table></div></div>
      <div class="ct-gh"><h4>切り口ごと${member ? `（${esc(member)}）` : ""}</h4><span class="mc-note">緑の帯＝割り振った数、濃い緑＝そのうちかけた数。<b class="ta-lo">橙</b>はかけた率が全体（${base}%）より15ポイント以上低い値＝後回しにされている会社、<b class="ta-hi">緑</b>は15ポイント以上高い値（5件未満は色なし）</span></div>
      <div class="ct-board">${(d.cuts || []).map(card).join("")}</div>`;
    const go = (o) => { if (busy) return; if (o.day != null) day = o.day; if (o.member != null) member = o.member; render(root); };
    box.querySelector("[data-taday]").addEventListener("change", (e) => go({ day: e.target.value, member: "" }));
    box.querySelector("[data-tamsel]").addEventListener("change", (e) => go({ member: e.target.value }));
    box.querySelector("[data-taall]")?.addEventListener("click", () => go({ member: "" }));
    box.querySelector("[data-tare]").addEventListener("click", (e) => { if (busy) return; e.currentTarget.disabled = true; render(root, true); });
    box.querySelectorAll("[data-tamem]").forEach((tr) => { const pick = () => go({ member: tr.dataset.tamem === member ? "" : tr.dataset.tamem });
      tr.addEventListener("click", pick); tr.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); }); });
  }

  window.mcTodayAna = { render };
})();
