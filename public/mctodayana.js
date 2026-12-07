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
  let day = "", member = "", focus = "n", busy = false;

  // 上の数字を押すと、その数に入る会社だけで下の切り口を並べ直す（2026-12-01 福井さん「割り振った・かけた・担当につながった・アポを押すと、該当企業のリード属性を下に」）
  //   cnt＝その値の会社の数、rate＝[分子, 分母]（値ごとの率）。率は「どこまで進んだか」が分かる分母にする（接続率・アポ率は、かけた会社のうち）
  //   rel＝率が小さい（アポは数%）ので、色の境目を「全体の率の半分」にする。bad＝率が高いほど悪い（かけ残し）
  //   lc＝今日かけるリストの中でかけた会社、out＝リストの外でかけた会社、called＝その両方（2026-12-01 リスト外を足した）。
  //   かけた率・かけ残しは、リストの中（n と lc）だけで出す。かけた会社の切り口は、リスト外も入れて「かけた中で担当者につながった割合」を見る
  const FOC = {
    n: { lbl: "割り振った会社", short: "割り振り", cnt: (x) => x.n, rate: (x) => [x.lc, x.n], rl: "かけた率" },
    called: { lbl: "かけた会社", short: "かけた", cnt: (x) => x.called, rate: (x) => [x.person, x.called], rl: "接続率", rel: true, why: "接続率＝その値でかけた会社のうち、担当者につながった会社。リスト外でかけた会社（掛け直し・追いかけなど）も入っています" },
    left: { lbl: "かけ残しの会社", short: "かけ残し", cnt: (x) => x.n - x.lc, rate: (x) => [x.n - x.lc, x.n], rl: "残し率", bad: true, why: "残し率＝その値で割り振った会社のうち、その日に1回もかけていない会社" },
    person: { lbl: "担当者につながった会社", short: "担当者接続", cnt: (x) => x.person, rate: (x) => [x.person, x.called], rl: "接続率", rel: true, why: "接続率＝その値でかけた会社のうち、担当者につながった会社" },
    apo: { lbl: "アポの会社", short: "アポ", cnt: (x) => x.apo, rate: (x) => [x.apo, x.called], rl: "アポ率", rel: true, why: "アポ率＝その値でかけた会社のうち、アポになった会社" },
  };
  const rateOf = (F, x) => { const [a, b] = F.rate(x); return pct(a, b); };
  const thrOf = (F, base) => (F.rel ? Math.max(3, Math.round(base / 2)) : 15);
  // 率の色：母数が少ない値（5件未満）は色を付けない（1〜2件で 0% や 100% と目立たせないため）。橙＝よくない側、緑＝よい側
  const tone = (F, x, base) => { const [a, b] = F.rate(x); if (b < 5) return ""; const up = (pct(a, b) - base) * (F.bad ? -1 : 1), t = thrOf(F, base); return up <= -t ? "lo" : up >= t ? "hi" : ""; };
  const tip = (x) => `割り振り ${nf(x.n)}件・リストからかけた ${nf(x.lc)}件・リスト外でかけた ${nf(x.out)}件・かけ残し ${nf(x.n - x.lc)}件・担当者につながった ${nf(x.person)}件・アポ ${nf(x.apo)}件`;

  //   fresh＝「読み直す」を押したとき（サーバーの控えを使わずに数え直す。10秒以内に数えたばかりならそれを使う）
  async function render(root, fresh) {
    if (!root) return;
    if (!root.querySelector("[data-ta]")) root.innerHTML = '<div data-ta><div class="mc-note">数えています…</div></div>';
    const box = root.querySelector("[data-ta]");
    let d;
    try { busy = true; d = await api(`/api/mccall/today-ana?day=${encodeURIComponent(day)}&member=${encodeURIComponent(member)}&focus=${encodeURIComponent(focus)}${fresh ? "&fresh=1" : ""}`); }
    catch (e) { if (box.isConnected) box.innerHTML = `<div class="ct-box"><p class="mc-note">かけ先分析を数えられませんでした：${esc(e.message)}　少し待ってから「読み直す」を押すか、ページを読み直してください。</p><button type="button" class="mt-btn ghost" data-tare>${RELOAD} 読み直す</button></div>`; box.querySelector("[data-tare]")?.addEventListener("click", () => render(root, true)); return; }
    finally { busy = false; }
    if (!box.isConnected) return;
    day = d.day; member = d.member || ""; focus = FOC[d.focus] ? d.focus : "n";
    draw(root, box, d);
  }

  function draw(root, box, d) {
    const T = d.total || {}, base = pct(T.lc, T.n), F = FOC[focus], fBase = rateOf(F, T), fTot = F.cnt(T);
    if (!(d.days || []).length) { box.innerHTML = '<div class="ct-box"><p class="mc-note">まだ今日かけるリストを作った日がありません。インサイドが MOCHICALL で「今日かける」を開くと、その日の分が作られます。</p></div>'; return; }
    const dayOpts = d.days.map((x) => `<option value="${esc(x.day)}" ${x.day === d.day ? "selected" : ""}>${esc(dayTxt(x.day, d.today))}・${nf(x.members)}人・${nf(x.n)}件</option>`).join("");
    const mems = d.members || [];
    const memOpts = `<option value="">全員（${nf(mems.length)}人）</option>` + mems.map((m) => `<option value="${esc(m.who)}" ${m.who === member ? "selected" : ""}>${esc(m.who)}（${nf(m.n)}件${m.out ? `・リスト外 ${nf(m.out)}` : ""}）</option>`).join("");
    //   上の数字は押せる。押したものは枠を濃くして「下に表示中」と出す
    const kpi = (f, lbl, v, sub, cls = "") => `<button type="button" class="ta-k ${cls} ${f === focus ? "on" : ""}" data-tafoc="${f}" aria-pressed="${f === focus}" title="押すと、${esc(FOC[f].lbl)}のリード属性を下の切り口に出します">
      <span>${lbl}${f === focus ? '<em class="ta-on">下に表示中</em>' : ""}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ""}</button>`;
    // メンバーごとの表：押すとその人で絞る。かけた率（リストからかけた÷割り振り）の帯で、だれの分が残っているかを見る。
    //   その日に今日かけるリストが無かった人（リスト外だけ）は、かけた率を「—」にする
    //   主は「かけた会社」（リスト＋リスト外）。リストから外れた会社もかけた会社に入るので、リストの作り直しで数が低く見えない（2026-12-07 福井さん）。
    //   帯は、メンバーの中でいちばん多い人を100%にした長さ。割り振り・リストからかけた・かけた率は、右に小さく出す
    const maxCalled = Math.max(1, ...(d.members || []).map((x) => x.called || 0));
    const memRow = (m) => { const r = pct(m.lc, m.n); return `<tr class="${m.who === member ? "on" : ""}" data-tamem="${esc(m.who)}" tabindex="0" title="押すと、${esc(m.who)} さんの分で切り口を見ます\n${esc(tip(m))}">
      <th>${esc(m.who)}</th><td><span class="ta-rt"><span class="ta-bar"><i style="width:${Math.round((m.called || 0) / maxCalled * 100)}%"></i></span><b>${nf(m.called)}</b></span></td>
      <td>${nf(m.lc)}</td><td>${nf(m.out)}</td><td>${nf(m.n)}</td><td>${m.n ? `${r}%` : '<span class="mc-note">—</span>'}</td>
      <td>${nf(m.person)}</td><td>${nf(m.apo)}</td><td>${nf(m.calls)}</td></tr>`; };
    //   割り振った会社（focus＝n）はいままでどおり「割り振り・かけた・かけた率」。
    //   ほかを押したときは「その会社の数・割合（押した数のうち）・その値の率」。帯は会社の数の長さ
    const card = (c) => {
      const max = Math.max(1, ...c.items.map((x) => F.cnt(x)));
      const body = c.items.length ? c.items.map((x) => { const n = F.cnt(x), r = rateOf(F, x), t = x.rest ? "" : tone(F, x, fBase);
        const cols = focus === "n" ? `<em>${nf(x.n)}</em><em class="c">${nf(x.lc)}</em><small>${r}%</small>` : `<em class="c">${nf(n)}</em><em>${pct(n, fTot)}%</em><small>${r}%</small>`;
        return `<div class="ta-v ${x.rest ? "rest" : ""} ${t}" title="${esc(`${x.rest ? x.label : x.v}\n${tip(x)}`)}"><span>${esc(x.rest ? x.label : x.v)}</span>${cols}
          <i class="ta-vb" style="width:${Math.round(n / max * 100)}%"><i style="width:${focus === "n" ? r : 100}%"></i></i></div>`; }).join("")
        : `<div class="ct-empty">${esc(F.lbl)}がありません</div>`;
      const head = focus === "n" ? "<em>割り振り</em><em>かけた</em>" : `<em>${esc(F.short)}</em><em>割合</em>`;
      return `<div class="ct-card"><div class="ct-card-h"><span class="ct-no">${c.no}</span><b>${esc(c.label)}</b></div><div class="ta-v h"><span>値</span>${head}<small>${esc(F.rl)}</small></div>${body}</div>`;
    };
    //   切り口の見出しの横にも同じ切り替えを置く（下まで見たあと、上に戻らずに切り替えられるように）
    const chips = Object.entries(FOC).map(([f, o]) => `<button type="button" class="ta-chip" data-tafoc="${f}" aria-pressed="${f === focus}">${esc(o.short)} ${nf(o.cnt(T))}</button>`).join("");
    const thr = thrOf(F, fBase);
    const legend = focus === "n"
      ? `緑の帯＝割り振った数、濃い緑＝そのうちかけた数（リスト外でかけた会社は入れていません）。<b class="ta-lo">橙</b>はかけた率が全体（${base}%）より15ポイント以上低い値＝後回しにされている会社、<b class="ta-hi">緑</b>は15ポイント以上高い値（5件未満は色なし）`
      : `${esc(F.lbl)} ${nf(fTot)}件の属性です。割合＝${nf(fTot)}件のうちその値の会社（採用区分のように1社に値がいくつもある切り口は、足すと100%を超えます）。${esc(F.why)}。`
        + `<b class="ta-lo">橙</b>は${esc(F.rl)}が全体（${fBase}%）より${thr}ポイント以上${F.bad ? "高い" : "低い"}値、<b class="ta-hi">緑</b>は${thr}ポイント以上${F.bad ? "低い" : "高い"}値（母数5件未満は色なし）`;
    box.innerHTML = `<div class="ct-bar">
        <div class="ct-row"><span class="mc-note">日付</span><select class="ct-inp" data-taday aria-label="日付">${dayOpts}</select>
          <span class="mc-note">メンバー</span><select class="ct-inp" data-tamsel aria-label="メンバー">${memOpts}</select>
          <span style="flex:1"></span><button type="button" class="mt-btn ghost" data-tare title="いまの架電を数え直します（今日の分は1分ごとに新しくなります）">${RELOAD} 読み直す</button></div>
        <div class="ta-kpis">${kpi("n", "割り振った会社", `${nf(T.n)}<small>件</small>`, member ? esc(member) : "全員の今日かけるリスト")}${kpi("called", "かけた会社", `${nf(T.called)}<small>件</small>`, `リストから ${nf(T.lc)}（${base}%）・リスト外 ${nf(T.out)}・架電 ${nf(T.calls)}回`, "c")}
          ${kpi("left", "かけ残し", `${nf(Math.max(0, T.n - T.lc))}<small>件</small>`, "リストの中で、その日に1回もかけていない", "lo")}${kpi("person", "担当者につながった", `${nf(T.person)}<small>件</small>`, `かけた会社の ${pct(T.person, T.called)}%`)}${kpi("apo", "アポ", `${nf(T.apo)}<small>件</small>`, `かけた会社の ${pct(T.apo, T.called)}%`, "apo")}</div>
        <p class="ta-note">かけた＝その日（0〜24時）に MOCHICALL でだれかが1回以上かけた会社。今日かけるリストの外でかけた会社（掛け直し・追いかけ・リストを作り直して外れた会社・リストが無い人がかけた会社）も<b>リスト外</b>として、かけた・担当者接続・アポに入れます（割り振り・かけた率・かけ残しはリストの中だけ）。リスト外はかけた人の分です。切り口の値は<b>いまの値</b>です（その日の値は残っていないため）。かけると値が書き換わる切り口（${esc((d.skipped || []).join("・"))}）は外し、ステージは取り込んだときの値だけで見ます。${T.nolead ? `MOCHICALL のリードに結びつかない ${nf(T.nolead)}件は、件数には入れ、切り口には入れていません。` : ""}</p>
      </div>
      <div class="ct-box ta-mem"><div class="ct-gh" style="margin-top:0"><h4>メンバーごと</h4><span class="mc-note">押すと、その人の分で下の切り口を見ます${member ? `　<button type="button" class="bl-lc-sub" data-taall>全員に戻す</button>` : ""}</span></div>
        <div class="ta-tblw"><table class="ta-tbl"><thead><tr><th>メンバー</th><th>かけた会社</th><th>うちリストから</th><th>うちリスト外</th><th>割り振り</th><th>リストのかけた率</th><th>担当者接続</th><th>アポ</th><th>架電数</th></tr></thead><tbody>${mems.map(memRow).join("")}</tbody></table></div></div>
      <div class="ct-gh ta-gh" data-tacuts><h4>切り口ごと・${esc(F.lbl)}${member ? `（${esc(member)}）` : ""}</h4><div class="ta-chips" role="group" aria-label="どの会社の属性を見るか">${chips}</div></div>
      <p class="ta-note ta-leg">${legend}</p>
      <div class="ct-board">${(d.cuts || []).map(card).join("")}</div>`;
    //   上の数字を押したときだけ、下の切り口まで動かす（見出しの切り替えから押したときは、その場のまま）
    const go = async (o) => { if (busy) return; if (o.day != null) day = o.day; if (o.member != null) member = o.member; if (o.focus != null) focus = o.focus;
      await render(root); if (o.scroll) root.querySelector("[data-tacuts]")?.scrollIntoView({ behavior: "smooth", block: "start" }); };
    box.querySelectorAll("[data-tafoc]").forEach((b) => b.addEventListener("click", () => go({ focus: b.dataset.tafoc, scroll: b.classList.contains("ta-k") })));
    box.querySelector("[data-taday]").addEventListener("change", (e) => go({ day: e.target.value, member: "" }));
    box.querySelector("[data-tamsel]").addEventListener("change", (e) => go({ member: e.target.value }));
    box.querySelector("[data-taall]")?.addEventListener("click", () => go({ member: "" }));
    box.querySelector("[data-tare]").addEventListener("click", (e) => { if (busy) return; e.currentTarget.disabled = true; render(root, true); });
    box.querySelectorAll("[data-tamem]").forEach((tr) => { const pick = () => go({ member: tr.dataset.tamem === member ? "" : tr.dataset.tamem });
      tr.addEventListener("click", pick); tr.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); }); });
  }

  window.mcTodayAna = { render };
})();
