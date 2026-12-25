// SHOBO の左の並び「AI利用状況」（2026-12-22 福井さん「SHOBO・MOCHICALL の福井聖側の Gemini API の利用状況を全件把握するタブを」）
//   今月の額と上限・機能ごと・日ごと・動いた記録の一覧。数えるのはサーバー（server/mcaiuse.js・管理者だけ）。この画面も AI は呼ばない。
//   自動の読み直しはしない（開いたとき・「読み直す」を押したときだけ）。見ていない画面がサーバーを呼び続けないようにするため。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString("ja-JP");
  const yen = (n) => (n > 0 && n < 1 ? "1円未満" : `${nf(Math.round(n))}円`);
  const yen2 = (n) => (n >= 10 ? `${nf(Math.round(n))}円` : n > 0 ? `${n.toFixed(2)}円` : "0円");
  const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${+m}/${+d}`; };
  const p2 = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const hm = (s) => { const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `エラー ${r.status}`); return j; };
  const PRESETS = [
    { k: "td", label: "今日", r: (t) => [ymd(t), ymd(t)] },
    { k: "d7", label: "直近7日", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 6)), ymd(t)] },
    { k: "tm", label: "今月", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)] },
    { k: "lm", label: "先月", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), ymd(new Date(t.getFullYear(), t.getMonth(), 0))] },
    { k: "d90", label: "直近90日", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 89)), ymd(t)] },
  ];
  let per = { k: "tm" }, flt = { keys: [], label: "", err: false }, data = null, logs = null, seq = 0, logSeq = 0, root = null;
  const range = () => (per.k === "custom" ? [per.from, per.to] : PRESETS.find((p) => p.k === per.k).r(new Date()));
  const qs = () => { const [f, t] = range(); return `from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`; };
  const logQs = () => `${qs()}${flt.keys.length ? `&keys=${encodeURIComponent(flt.keys.join(","))}` : ""}${flt.err ? "&err=1" : ""}`;

  function bar() {
    const [f, t] = range();
    return `<div class="la-per"><div class="la-chips" role="tablist" aria-label="期間">${PRESETS.map((p) => `<button type="button" role="tab" data-aiper="${p.k}" class="${per.k === p.k ? "on" : ""}">${p.label}</button>`).join("")}</div>
      <span class="la-pd${per.k === "custom" ? " on" : ""}"><input type="date" data-aif value="${esc(f)}" aria-label="開始日"><span>〜</span><input type="date" data-ait value="${esc(t)}" aria-label="終了日"><button type="button" class="ai-btn" data-aigo>この期間で見る</button><button type="button" class="ai-btn" data-aire>読み直す</button></span></div>`;
  }
  function monthBox(d) {
    const s = d.status, m = d.month, lim = s.limitJpy || 0, p = lim ? Math.min(100, (m.watch / lim) * 100) : 0;
    const st = s.off ? ["ng", "止めています"] : !s.configured ? ["ng", "キーが未設定"] : s.stopped ? ["ng", "上限で止まっています"] : ["ok", "動いています"];
    const over = lim && m.watch >= lim, near = lim && !over && m.watch >= lim * 0.8;
    //   上限の見張りのいまの数えが、記録から同じ数え方で出した額より大きく少ないとき（再起動で 0 に戻る）。上限で止まらないので、はっきり知らせる
    const gap = m.watch - s.spentJpy > Math.max(100, m.watch * 0.2);
    return `<section class="ai-box"><div class="ai-mh"><h3>今月の請求の目安</h3><span class="ai-st ${st[0]}">${st[1]}</span></div>
      <div class="ai-m"><b>${yen(m.jpy)}</b><span class="ai-sub">このままなら月末に約 ${yen(m.forecast)}（${m.day}日目／${m.days}日）</span></div>
      <div class="ai-sub">Google 検索 ${nf(m.search)}回（月 ${nf(m.searchFree)}回まで無料${m.searchJpy ? `・超えた分 ${yen(m.searchJpy)}` : ""}）　｜　モデル ${esc(s.model)}　｜　キー ${esc(s.keyName || "なし")}</div>
      <div class="ai-lim"><b>自動で止める上限</b><span>${yen(m.watch)}／${nf(lim)}円</span><span class="ai-sub">検索も1回目から有料とみる、多めの数え方です</span></div>
      <div class="ai-g" role="img" aria-label="上限の${Math.round(p)}パーセント"><i class="${over ? "over" : near ? "near" : ""}" style="width:${p.toFixed(1)}%"></i></div>
      ${gap ? `<div class="ai-warn"><b>上限の見張りの数えが少なくなっています。</b>見張りはいま ${yen(s.spentJpy)}（${nf(s.calls)}回）と数えていますが、記録から同じ数え方で出すと ${yen(m.watch)} です。サーバーが再起動すると見張りの数えが 0 に戻るためで、このままだと ${nf(lim)}円 に達しても自動では止まりません。</div>` : ""}</section>`;
  }
  function chart(d) {
    const max = Math.max(...d.daily.map((x) => x.jpy), 0);
    if (d.daily.length < 2) return "";
    const every = Math.ceil(d.daily.length / 12);
    return `<section class="ai-box"><div class="ai-mh"><h3>日ごとの額</h3><span class="ai-sub">いちばん多い日 ${yen(max)}</span></div>
      <div class="ai-ch">${d.daily.map((x, i) => `<div class="c" tabindex="0" data-tipx="${esc(`${md(x.day)}　${yen2(x.jpy)}\n${nf(x.calls)}回（失敗 ${nf(x.errors)}）\nGoogle 検索 ${nf(x.search)}回`)}"><div class="p">${x.jpy ? `<i style="height:${((x.jpy / max) * 100).toFixed(2)}%"></i>` : ""}</div><em>${i % every === 0 ? md(x.day) : ""}</em></div>`).join("")}</div></section>`;
  }
  const swTag = (f) => (f.on === undefined ? "" : f.on ? '<small class="ai-tag on">オン</small>' : '<small class="ai-tag off">止めている</small>');
  function featRow(f, max, click) {
    return `<tr${click ? ` class="go${flt.label === f.label ? " on" : ""}" tabindex="0" data-aifeat="${esc(f.keys.join(","))}" data-l="${esc(f.label)}"` : ""}><th><span>${esc(f.label)}</span>${swTag(f)}<small class="ai-fn">${esc(f.area)}${f.auto ? `・自動（${esc(f.auto)}）` : ""}・${esc(f.keys.map((k) => k.replace("SHOBO:", "")).join("・"))}</small></th>
      <td>${nf(f.calls)}</td><td class="${f.errors ? "ng" : ""}">${nf(f.errors)}</td><td>${nf(f.search)}</td><td>${tok(f.tokIn)}${f.tokAudio ? `<small>音声 ${tok(f.tokAudio)}</small>` : ""}</td><td>${tok(f.tokOut)}</td>
      <td class="y"><b>${yen2(f.jpy)}</b><span class="ai-hb"><i style="width:${max ? Math.max(1, (f.jpy / max) * 100).toFixed(1) : 0}%"></i></span></td></tr>`;
  }
  const HEAD = "<thead><tr><th>機能</th><th>回数</th><th>失敗</th><th>検索</th><th>入力トークン</th><th>出力トークン</th><th>目安の額</th></tr></thead>";
  function feats(d) {
    const max = Math.max(...d.features.map((f) => f.jpy), 0);
    return `<section class="ai-box"><div class="ai-mh"><h3>機能ごと</h3><span class="ai-sub">行を押すと、下の記録がその機能だけになります</span></div>
      <div class="cs-tw"><table class="cs-tbl ai-tbl">${HEAD}<tbody>${d.features.map((f) => featRow(f, max, true)).join("") || '<tr><td colspan="7" class="e">この期間に AI は動いていません</td></tr>'}</tbody></table></div>
      ${d.unused.length ? `<details class="ai-un"><summary>この期間に動いていない機能（${d.unused.length}）</summary><ul>${d.unused.map((f) => `<li>${esc(f.label)}<small>${esc(f.area)}${f.auto ? `・自動（${esc(f.auto)}）` : ""}</small>${swTag(f)}</li>`).join("")}</ul></details>` : ""}</section>
      ${d.doc.length ? `<section class="ai-box"><div class="ai-mh"><h3>kinbot（DOC）のキーで動いた MOCHICA の処理</h3><span class="ai-sub">請求は DOC 側です。上の合計には入れていません（${yen2(d.docTotal.jpy)}）</span></div>
        <div class="cs-tw"><table class="cs-tbl ai-tbl">${HEAD}<tbody>${d.doc.map((f) => featRow(f, Math.max(...d.doc.map((x) => x.jpy), 0), true)).join("")}</tbody></table></div></section>` : ""}`;
  }
  function logHtml() {
    const l = logs, chips = `${flt.label ? `<button type="button" class="ai-btn on" data-aiclr>${esc(flt.label)} ×</button>` : ""}<label class="ai-ck"><input type="checkbox" data-aierr${flt.err ? " checked" : ""}>失敗・送らなかった分だけ</label><a class="ai-btn" href="/api/mccall/ai-use/log.csv?${esc(logQs())}">CSV</a>`;
    const head = `<div class="ai-mh"><h3>動いた記録</h3><span class="ai-sub">${l && !l.error ? `${nf(l.calls)}回分・${nf(l.rows)}行` : ""}</span><span class="ai-r">${chips}</span></div>`;
    if (!l) return `${head}<div class="mc-note">読み込んでいます…</div>`;
    if (l.error) return `${head}<div class="mc-note">読み込めませんでした：${esc(l.error)}。「読み直す」を押してください。</div>`;
    return `${head}<div class="cs-tw ai-log"><table class="cs-tbl ai-tbl"><thead><tr><th>時刻</th><th class="w">機能</th><th>回数</th><th>検索</th><th>入力</th><th>出力</th><th>目安の額</th><th class="w">結果</th></tr></thead><tbody>${l.items.map((x) => `<tr><th>${x.bulk ? `${md(x.day)}<small class="ai-fn">記録を始める前の分</small>` : hm(x.at)}</th><td class="w">${esc(x.label)}${x.doc ? '<small class="ai-tag off">DOC のキー</small>' : ""}<small class="ai-fn">${esc(x.via || x.fn)}${x.model ? `・${esc(x.model)}` : ""}</small></td>
      <td>${x.calls ? nf(x.calls) : "-"}</td><td>${nf(x.search)}</td><td>${tok(x.tokIn + x.tokAudio)}</td><td>${tok(x.tokOut)}</td><td>${yen2(x.jpy)}</td><td class="w">${x.blocked ? `<span class="ai-ng">送らなかった ${nf(x.blocked)}</span>` : x.errors ? `<span class="ai-ng">失敗 ${nf(x.errors)}</span>` : "成功"}</td></tr>`).join("") || '<tr><td colspan="8" class="e">この条件の記録はありません</td></tr>'}</tbody></table></div>
      ${l.more ? '<button type="button" class="ai-btn ai-more" data-aimore>もっと見る</button>' : ""}`;
  }
  function draw() {
    if (!root) return; const d = data;
    root.innerHTML = `<div class="la ai">${bar()}${monthBox(d)}
      <div class="la-kpis"><div class="la-k tm"><span>この期間の額（目安）</span><b>${yen(d.total.jpy)}</b><small>${md(d.from)}〜${md(d.to)}</small></div><div class="la-k"><span>呼んだ回数</span><b>${nf(d.total.calls)}</b><small>${d.features.length}機能</small></div>
        <div class="la-k"><span>Google 検索</span><b>${nf(d.total.search)}</b><small>月 ${nf(d.month.searchFree)}回まで無料${d.total.searchJpy ? `・超過 ${yen(d.total.searchJpy)}` : ""}</small></div><div class="la-k rj"><span>失敗</span><b>${nf(d.total.errors)}</b><small>${d.total.calls ? `${((d.total.errors / d.total.calls) * 100).toFixed(1)}%` : "-"}</small></div></div>
      ${chart(d)}${feats(d)}<section class="ai-box" data-ailog>${logHtml()}</section>
      <section class="ai-box"><div class="ai-mh"><h3>モデルごと</h3></div>${d.models.map((m) => `<div class="ai-mo"><span>${esc(m.model)}</span><span>${nf(m.calls)}回</span><b>${yen2(m.jpy)}</b></div>`).join("") || '<div class="mc-note">この期間はありません</div>'}</section>
      <p class="ai-sub">・額は Google の値段表（1ドル＝${d.rate}円・税抜き）から出した目安です。正しい請求額は Google の「お支払い」で見てください。<br>・検索の回数は、12/21 までは「頼んだ回数」、12/22 からは「実際に検索した回数」です（1回の頼みで何回も検索することがあります）。<br>・動いた記録は1分ごとに書くので、同じ1分に続けて動いた分は1行にまとまり「回数」に出ます。${d.logFrom ? `時刻が分かるのは ${hm(d.logFrom)} からです（それより前は日ごとの数だけ残っています）。` : "時刻つきの記録は、これから動いた分から残ります。"}<br>・混み合って自動で送り直した分は1回と数えます。送る途中で通信が切れた分は残りません。</p></div>`;
    bind();
  }
  function bindLog() {
    const b = root.querySelector("[data-ailog]"); if (!b) return;
    const clr = b.querySelector("[data-aiclr]"), er = b.querySelector("[data-aierr]"), mo = b.querySelector("[data-aimore]");
    if (clr) clr.addEventListener("click", () => { flt.keys = []; flt.label = ""; draw(); loadLog(); });
    if (er) er.addEventListener("change", () => { flt.err = er.checked; loadLog(); });
    if (mo) mo.addEventListener("click", async () => { mo.disabled = true; const my = logSeq;
      try { const j = await api(`/api/mccall/ai-use/log?${logQs()}&before=${logs.items[logs.items.length - 1].id}`); if (my !== logSeq) return; logs.items.push(...j.items); logs.more = j.more; drawLog(); } catch (e) { mo.disabled = false; mo.textContent = `読み込めませんでした（${e.message}）。もう一度押す`; } });
  }
  function drawLog() { const b = root && root.querySelector("[data-ailog]"); if (b) { b.innerHTML = logHtml(); bindLog(); } }
  function bindBar() {
    root.querySelectorAll("[data-aiper]").forEach((b) => b.addEventListener("click", () => { per = { k: b.dataset.aiper }; load(); }));
    const go = root.querySelector("[data-aigo]"), re = root.querySelector("[data-aire]");
    if (go) go.addEventListener("click", () => { const f = root.querySelector("[data-aif]").value, t = root.querySelector("[data-ait]").value; if (f && t) { per = { k: "custom", from: f, to: t }; load(); } });
    if (re) re.addEventListener("click", () => load());
  }
  function bind() {
    bindBar(); bindLog();
    root.querySelectorAll("[data-aifeat]").forEach((r) => { const f = () => { const same = flt.label === r.dataset.l; flt.keys = same ? [] : r.dataset.aifeat.split(","); flt.label = same ? "" : r.dataset.l; draw(); loadLog(); if (!same) root.querySelector("[data-ailog]").scrollIntoView({ behavior: "smooth", block: "start" }); };
      r.addEventListener("click", f); r.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); f(); } }); });
  }
  async function loadLog() {
    const my = ++logSeq; logs = null; drawLog();
    let j; try { j = await api(`/api/mccall/ai-use/log?${logQs()}`); } catch (e) { j = { error: e.message }; }
    if (my !== logSeq) return; logs = j; drawLog();
  }
  async function load() {
    const my = ++seq; root.innerHTML = `<div class="la ai">${bar()}<div class="mc-note">数えています…</div></div>`; bindBar();
    try { const j = await api(`/api/mccall/ai-use?${qs()}`); if (my !== seq) return; data = j; logs = null; draw(); loadLog(); }
    catch (e) { if (my !== seq) return; root.innerHTML = `<div class="la ai">${bar()}<div class="mc-note">読み込めませんでした：${esc(e.message)}</div></div>`; bindBar(); }
  }
  window.mcAiUse = { render: (el) => { root = el; load(); } };
})();
