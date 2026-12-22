// AI（Gemini）の使用量：機能ごと・日ごと（2026-11-18 田中さん「機能ごとの使用量数えて欲しい」）
//   金額は Google の公開の値段からの目安。正しい請求額は Google Cloud の「お支払い」で見る
(function () {
  const box = document.getElementById("au");
  const esc = (t) => String(t === null || t === undefined ? "" : t).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  const num = (n) => Number(n || 0).toLocaleString("ja-JP");
  const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n || 0));
  let days = 7;
  async function load() {
    box.innerHTML = "読み込んでいます…";
    let d; try { const r = await fetch(`/api/ai/usage?days=${days}`); d = await r.json(); if (!r.ok) throw new Error(d.error || r.status); } catch (e) { box.innerHTML = `<div class="au-sec">読めませんでした：${esc(e.message)}</div>`; return; }
    const yen = (usd) => `${Math.round(usd * d.rate).toLocaleString("ja-JP")}円`;
    const calls = d.features.reduce((n, f) => n + f.calls, 0);
    const maxF = Math.max(0.000001, ...d.features.map((f) => f.usd));
    const maxD = Math.max(0.000001, ...d.daily.map((x) => x.usd));
    const per = d.daily.length ? d.totalUsd / d.daily.length : 0;
    //   月の上限（2026-12-22 田中さん「２００００を超えない設定にしたい」）
    const c = d.cap; const pct = c ? Math.min(100, Math.round((c.spentJpy / c.limitJpy) * 100)) : 0;
    const stage = !c ? "" : !c.on ? `上限で止めるのは ${Number(c.from.slice(0, 4))}年${Number(c.from.slice(5))}月から。いまは節約だけ効いています` : c.stage >= 4 ? "上限に達したので、AI をすべて止めています。翌月1日に自動で戻ります" : c.stage === 3 ? (c.dayOver ? "今日の使いすぎを防ぐため、裏で自動で回る読み取りを止めています（明日戻ります）" : "上限が近いので、裏で自動で回る読み取りを止めています") : c.stage === 2 ? "7割をこえたので、すべて安いモデルで動かしています" : "ふだんどおり（裏で自動で回る読み取りは、安いモデルで動かしています）";
    const capHtml = !c ? "" : `<div class="au-sec"><h3>今月の上限</h3><div class="au-cap"><b>${num(c.spentJpy)}円</b> / <input id="auLim" type="number" min="1000" step="1000" value="${c.limitJpy}"> 円 <button type="button" id="auLimGo">変える</button><span id="auLimSt" class="au-note"></span></div>
      <div class="au-capbar"><i style="width:${pct}%" class="${c.on && pct >= 90 ? "ng" : pct >= 70 ? "wn" : ""}"></i></div>
      <div class="au-note">${esc(stage)}<br>今日 ${num(c.dayJpy)}円　・　Google 検索 今月 ${num(c.queries)}回（${num(c.searchMax)}回で止めて、無料の枠におさめます${c.searchStopped ? "。いまは止まっています" : ""}）<br>使った額は、消費税と1割の余裕を足した目安です。SHOBO（MOCHICA）は別の契約なので入っていません。7割で安いモデル、9割で自動の読み取りを停止、上限ですべて停止します。</div></div>`;
    box.innerHTML = `
      <div class="au-top">
        <div class="au-kpi"><small>${days}日の目安</small><b>${yen(d.totalUsd)}</b><em>$${d.totalUsd.toFixed(2)}</em></div>
        <div class="au-kpi"><small>1日あたり</small><b>${yen(per)}</b><em>1か月だと約 ${yen(per * 30)}</em></div>
        <div class="au-kpi"><small>呼んだ回数</small><b>${num(calls)}</b><em>${d.features.length} 機能</em></div>
        <div class="au-days">${[1, 7, 30].map((n) => `<button type="button" data-d="${n}" class="${n === days ? "on" : ""}">${n === 1 ? "今日" : `${n}日`}</button>`).join("")}</div>
      </div>
      ${capHtml}
      ${d.daily.length > 1 ? `<div class="au-sec"><h3>日ごと</h3><div class="au-chart">${d.daily.map((x) => `<div style="height:${Math.max(2, Math.round((x.usd / maxD) * 100))}%" title="${esc(x.day)}：${yen(x.usd)}（${num(x.calls)}回）"></div>`).join("")}</div><div class="au-axis"><span>${esc(d.daily[0].day.slice(5))}</span><span>${esc(d.daily[d.daily.length - 1].day.slice(5))}</span></div></div>` : ""}
      <div class="au-sec"><h3>機能ごと（金額の多い順）</h3>
        ${d.features.length ? d.features.map((f) => `<div class="au-row"><div class="nm"><b>${esc(f.label)}${f.tokensAudio ? '<span class="au-tag audio">音声</span>' : ""}${f.search ? `<span class="au-tag search">検索 ${num(f.search)}</span>` : ""}${f.errors ? `<span class="au-tag err">失敗 ${num(f.errors)}</span>` : ""}</b>
          <small>${f.label !== f.feature ? `${esc(f.feature)}　` : ""}入力 ${tok(f.tokensIn)}${f.tokensAudio ? `・音声 ${tok(f.tokensAudio)}` : ""}・出力 ${tok(f.tokensOut)}　${esc(f.models.join("・"))}${f.via.length ? `　｜　呼んだところ：${f.via.map((v) => esc(v.label)).join("・")}` : ""}</small>
          <div class="bar" style="width:${Math.max(1, Math.round((f.usd / maxF) * 100))}%"></div></div>
          <div class="n">${num(f.calls)}回</div><div class="y">${yen(f.usd)}</div></div>`).join("") : '<div class="au-note">まだ記録がありません。数え始めてから AI が呼ばれると、ここに出ます（2分ごとに記録）。</div>'}
        ${d.searchUsd ? `<div class="au-row"><div class="nm"><b>Google 検索つきの追加分</b><small>月5,000回をこえた分（1,000回で14ドル）。2026-12-22 より前は、止めた分・失敗した分も回数に入っています</small></div><div class="n"></div><div class="y">${yen(d.searchUsd)}</div></div>` : ""}
      </div>
      <div class="au-sec"><h3>モデルごと</h3>${d.models.map((m) => `<div class="au-row"><div class="nm"><b>${esc(m.model)}</b></div><div class="n">${num(m.calls)}回</div><div class="y">${yen(m.usd)}</div></div>`).join("") || '<div class="au-note">まだありません</div>'}</div>
      <p class="au-note">・数え始めたのは 2026-11-18 からです。それより前の分は入っていません。<br>・金額は Google の公開の値段（1ドル＝${d.rate}円）から出した目安です。無料枠や割引は入れていません。正しい請求額は Google Cloud の「お支払い」で見てください。<br>・Groq に回した分は Gemini の料金に入らないので 0円です。</p>`;
    const go = document.getElementById("auLimGo"); if (go) go.addEventListener("click", async () => {
      const n = Number(document.getElementById("auLim").value), s0 = document.getElementById("auLimSt"); if (!confirm(`AI の月の上限を ${num(n)}円にしますか？`)) return;
      try { const r = await fetch("/api/ai/limit", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ limitJpy: n }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || "変えられませんでした"); load(); } catch (e) { s0.textContent = e.message; }
    });
    box.querySelectorAll("[data-d]").forEach((b) => b.addEventListener("click", () => { days = Number(b.dataset.d); load(); }));
  }
  load();
})();
