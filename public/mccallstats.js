// リスト管理の「コール分析」タブ（2026-12-18 餌取さん。はじめ新しいタブ →「リスト分析のタブで見れるように」でリスト分析の下 →
//   「コール分析というタブを新たに作って、そのタブの中に移して」で、また別のタブにした）。2026-12-25 からは「分析」の「人」。
//   ①組織全体 ②組織全体（週ごと）③個人ごと ④個人ごと（週ごと）を、コール数・接続数・アポ数・コール→接続率・接続→アポ率・コール→アポ率で並べる。
//   期間とグループは、分析の共通の欄（public/mcanabar.js）を使う（2026-12-25 福井さん「期間とグループの欄を1つに」）。
//     「期間は月単位で選べるように」（餌取さん）は、欄の「今月・先月・直近3か月・ほかの期間 → 月で選ぶ」で続けてできる。
//   ③個人ごとには、リスト分析にあった「担当接続率の差」（チーム平均との比べ・お断り率・時期一致率・1日あたり）も一緒に出す（同じ人の接続率が2つの画面に別々に出ていたため）。
//   数えるのはサーバー（server/mccallstats.js・管理者だけ）。数え方は隣のリスト分析と同じ（同じ期間なら数がそろう）。
//   日付の下に「定量面」（上の①〜④）と「定性面」（Zoom Phone の文字起こしを管理者の Claude が読み、アポにならない行動を文章に。中身は server/mccallqual.js）のタブ（2026-12-18 餌取さん）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const pc = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : "-");
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j; };
  const tm = (s) => { const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${Number(m)}/${Number(d)}`; };
  const RELOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  const BAR = window.mcAnaBar;   // 期間とグループの欄（分析の画面で共通）
  let data = null, dkey = "";   // dkey：data がどの期間・グループの答えか
  const monthTx = (m) => { const [y, mo] = String(m).split("-"); return `${y}年${Number(mo)}月`; };
  // 右上のボタンは「更新」（2026-12-18 餌取さん「数え直すを、更新としてください」）。リスト分析の「数え直す」とは別の画面なので、こちらだけ変える
  // 6つの数（コール・接続・アポ・3つの率）を表の1行の右側にする
  const nums = (x) => `<td>${nf(x.calls)}</td><td>${nf(x.conn)}</td><td>${nf(x.apo)}</td><td class="cn">${pc(x.conn, x.calls)}</td><td class="ca">${pc(x.apo, x.conn)}</td><td class="ap">${pc(x.apo, x.calls)}</td>`;
  const HEAD = '<th>コール</th><th>接続</th><th>アポ</th><th title="接続 ÷ コール">コール→接続率</th><th title="アポ ÷ 接続">接続→アポ率</th><th title="アポ ÷ コール">コール→アポ率</th>';
  // 日付の下のタブ（2026-12-18 餌取さん「日付の下に 定量面・定性面 のタブを」）。定量面＝①〜④の数字、定性面＝文字起こしから AI が書いた文章
  let view = "quant";
  try { if (localStorage.getItem("kb_cana_view") === "qual") view = "qual"; } catch {}
  // ③個人ごと：接続率の棒はチームの平均（点線）と比べる。30本未満の人は率がぶれるので薄く出し、最大・最小にも入れない
  const FEW = 30;
  function personHtml(d) {
    const avg = d.tot.calls ? d.tot.conn / d.tot.calls : 0, rate = (m) => (m.calls ? m.conn / m.calls : 0);
    const max = Math.max(avg, ...d.members.map(rate), 0.0001), w = (r) => Math.min(100, r / max * 100).toFixed(1);
    const rs = d.members.filter((m) => m.calls >= FEW).map(rate), hi = Math.max(...rs), lo = Math.min(...rs);
    const row = (m) => { const r = rate(m), few = m.calls < FEW;
      return `<tr class="${m.calls ? (few ? "few" : "") : "zero"}"${m.calls && few ? ` title="${FEW}本未満なので率はぶれやすい"` : ""}><th>${esc(m.name)}</th>${nums(m)}
        <td class="ms-bar">${m.calls ? `<span class="tr"><i class="${few ? "n" : r >= avg ? "up" : "dn"}" style="width:${w(r)}%"></i><em style="left:${w(avg)}%"></em></span>` : ""}</td>
        <td${m.topRej ? ` title="いちばん多いお断り：${esc(m.topRej.k)}（${nf(m.topRej.n)}件）"` : ""}>${pc(m.rej, m.conn)}</td><td>${pc(m.tm, m.calls)}</td><td>${m.days ? `${(m.calls / m.days).toFixed(1)}本` : "-"}</td></tr>`; };
    return `${rs.length > 1 ? `<div class="la-gap"><span>接続率の最大 <b>${(hi * 100).toFixed(1)}%</b></span><span>最小 <b>${(lo * 100).toFixed(1)}%</b></span><span class="dif">差 <b>${((hi - lo) * 100).toFixed(1)}</b> ポイント</span><span class="avg"><em></em>チーム平均 ${(avg * 100).toFixed(1)}%</span></div>` : ""}
      <div class="cs-tw"><table class="cs-tbl"><thead><tr><th>名前</th>${HEAD}<th class="w" title="緑＝チーム平均以上／橙＝平均より下／灰色＝30本未満（参考）／点線＝チーム平均">接続率の比べ</th><th title="お断り ÷ 接続">お断り率</th><th title="かけた月から見て、検討時期が当月か翌月だったコール ÷ コール">時期一致率</th><th title="コール ÷ かけた日数">1日あたり</th></tr></thead>
        <tbody>${d.members.map(row).join("") || '<tr><td colspan="11" class="e">この期間の記録はまだありません</td></tr>'}</tbody></table></div>`;
  }
  let mixOpen = false;   // かけ先の割合を開いているか。数えるのに時間がかかるので、開いたときだけ読む
  function quantHtml(d) {
    const t = d.tot, active = d.members.filter((m) => m.calls > 0);
    return `<section><h4 class="cs-h">① 組織全体</h4>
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
        ${personHtml(d)}</section>
      <section><h4 class="cs-h">④ 個人ごと（週ごと）</h4><small class="cs-sub">期間中に実績のある人のみ</small>
        <div class="cs-tw"><table class="cs-tbl cs-pw"><thead><tr><th>名前</th><th class="w">週</th>${HEAD}</tr></thead>
          <tbody>${active.map((m) => m.weeks.map((w, i) => `<tr${i === 0 ? ' class="top"' : ""}>${i === 0 ? `<th rowspan="${m.weeks.length}">${esc(m.name)}</th>` : ""}<td class="w">${esc(w.label)}</td>${nums(w)}</tr>`).join("")).join("") || '<tr><td colspan="8" class="e">この期間の記録はまだありません</td></tr>'}</tbody></table></div></section>
      <details class="ms-idle" data-cmix${mixOpen ? " open" : ""}><summary>メンバーごとのかけ先の割合（どの取り込んだリストへかけたか）</summary><div data-cmixb></div></details>`;
  }
  function draw(el) {
    const d = data;
    el.innerHTML = `<div class="la cs">
      <div class="la-head"><span class="mc-note">${esc(md(d.from))}〜${esc(md(d.to))}・MOCHICALL の記録・${esc(tm(d.at))} 時点</span><button type="button" class="mt-btn ghost" data-crel title="いまの記録で表を新しくします（5分ごとに自動でも新しくしています）。定性面は、Claude が書いた分析を読み直します">${RELOAD}更新</button></div>
      <div class="cs-vt" role="tablist" aria-label="見方"><button type="button" role="tab" data-cview="quant" class="${view === "quant" ? "on" : ""}">定量面</button><button type="button" role="tab" data-cview="qual" class="${view === "qual" ? "on" : ""}">定性面</button></div>
      <div data-cbody>${view === "quant" ? quantHtml(d) : '<div class="mc-note">読み込んでいます…</div>'}</div>
    </div>`;
    el.querySelector("[data-crel]").onclick = () => (view === "qual" ? loadQual(el.querySelector("[data-cbody]")) : load(el, true));
    el.querySelectorAll("[data-cview]").forEach((b) => b.addEventListener("click", () => { view = b.dataset.cview; try { localStorage.setItem("kb_cana_view", view); } catch {} draw(el); }));
    const mx = el.querySelector("[data-cmix]"), mixIn = () => window.mcListAna && window.mcListAna.mix(mx.querySelector("[data-cmixb]"));
    if (mx) { if (mixOpen) mixIn(); mx.addEventListener("toggle", () => { if (mx.open === mixOpen) return; mixOpen = mx.open; if (mixOpen) mixIn(); }); }
    if (view === "qual") loadQual(el.querySelector("[data-cbody]"));
  }

  // ───── 定性面（2026-12-18 餌取さん「各人のトークの文字起こしを元に、アポに繋がっていない行動を分析して文章で。①担当者につながるまで ②担当者に繋がったあと」）
  //   書くのは管理者の Claude（kinbot のコネクタの mochicall_callqual。2026-12-18 餌取さん「自分の Claude で、Zoom Phone の分析内容のクオリティで出したい」）。
  //   この画面は残っている分析を読むだけ（AI は呼ばない）。中身は server/mccallqual.js
  const PH = [{ k: "gate", label: "① 担当者につながるまで" }, { k: "person", label: "② 担当者につながったあと" }];
  function phaseHtml(x) {
    if (!x) return '<p class="mc-note">まだありません</p>';
    return `${x.overview ? `<p class="cs-qov">${esc(x.overview)}</p>` : ""}
      <ol class="cs-qli">${(x.items || []).map((it) => `<li><b>${esc(it.act)}</b>${it.n ? `<small>（約${nf(it.n)}本）</small>` : ""}<span>${esc(it.why)}</span>${it.fix ? `<em>次は：${esc(it.fix)}</em>` : ""}</li>`).join("")}</ol>
      <small class="cs-qn">読んだ通話 ${nf(x.n)}本${x.at ? `・${esc(tm(x.at))} に作成` : ""}</small>`;
  }
  let qseq = 0;
  async function loadQual(box) {
    if (!box) return;
    const my = ++qseq, [f, t] = BAR.months();   // 定性面は月ごとに書いて残しているので、選んだ期間の月で出す
    const per = f === t ? monthTx(f) : `${monthTx(f)}〜${monthTx(t)}`;
    let j;
    try { j = await api(`/api/mccall/callqual?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`); }
    catch (e) { if (my === qseq && box.isConnected) box.innerHTML = `<div class="mc-note">${e.status === 403 ? "定性面は管理者だけが見られます。" : `読み込めませんでした：${esc(e.message)}`}</div>`; return; }
    if (my !== qseq || !box.isConnected) return;
    const has = Array.isArray(j.members) && j.members.length;
    // 作り方（Claude に頼む言い方）。コピーしてそのまま使えるように、期間の入った文にする
    const ask = `kinbot の mochicall_callqual で、${per}のコール分析の定性面を全員分作って`;
    box.innerHTML = `<div class="cs-qhead"><span class="mc-note"><b>${per}分</b>（定性面は月ごと・${BAR.gid() ? "グループでは分けず全員の通話" : "全員の通話"}）。${has ? `アポにならなかった通話の Zoom Phone の文字起こしを、Claude が読んで書いた分析です（最後に書いたのは ${esc(tm(j.at))}）。`
        : "この期間の分析はまだありません。"}作る・作り直すときは、管理者が Claude（kinbot のコネクタ）に次のように頼んでください。書き終わると、ここに出ます。</span></div>
      <div class="cs-qask"><code>${esc(ask)}</code><button type="button" class="mt-btn ghost" data-qcopy>コピー</button></div>
      ${has ? j.members.map((m) => `<section class="cs-qc"><h4>${esc(m.name || m.who)}${m.calls != null ? `<small>コール ${nf(m.calls)}本</small>` : ""}</h4>
        <div class="cs-q2">${PH.map((p) => `<div><h5>${p.label}</h5>${phaseHtml(m[p.k])}</div>`).join("")}</div></section>`).join("") : ""}`;
    const c = box.querySelector("[data-qcopy]");
    if (c) c.onclick = async () => { try { await navigator.clipboard.writeText(ask); c.textContent = "コピーしました"; } catch { c.textContent = "コピーできませんでした"; } };
  }
  // 期間を続けて切り替えたとき、前の期間の答えがあとから届いて上書きしないように、いちばん新しい頼みだけを描く
  let seq = 0;
  async function load(el, fresh) {
    const my = ++seq, k = BAR.key();
    const msg = (h) => { el.innerHTML = `<div class="la cs"><div class="mc-note">${h}</div></div>`; };
    if (dkey !== k || !data || fresh) msg("数えています…");
    if (fresh) BAR.reloadGroups();
    try {
      const j = await api(`/api/mccall/callstats?${BAR.query()}${fresh ? "&fresh=1" : ""}`);
      if (!el.isConnected || my !== seq) return;
      data = j; dkey = k; draw(el);
    } catch (e) {
      if (!el.isConnected || my !== seq) return;
      msg(e.status === 403 ? "人の分析は、メンバー全員の数字が並ぶので管理者だけが見られます。" : e.status === 400 ? esc(e.message) : `読み込めませんでした：${esc(e.message)}。ページを読み直してください。`);
    }
  }
  window.mcCallStats = { render: (el) => { if (data && dkey === BAR.key()) draw(el); load(el, false); } };
})();
