// 自分のリスト（2026-12-09 福井さん「特定のユーザーにリスト管理を開放して、自分所有のリストを全件見れるように」）
//   管理者が開いた人（インターン生など、ふだんリスト管理を開けない人）に、自分が担当の会社だけを全件、読むだけで見せる。
//   サーバーは server/mclistopen.js（/api/mccall/my-list）。だれに開くかは、リスト管理の「リストを見せる人」（管理者だけ）で決める。
//   定期的に読みに行く処理は入れない（開いたとき・探したとき・ページを変えたときだけ読む）
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (u, o = {}) => { const r = await fetch(u, { credentials: "include", headers: { "content-type": "application/json" }, ...o }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const fmt = (t) => { const d = new Date(t); if (!t || isNaN(d)) return ""; const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear() === new Date().getFullYear() ? "" : d.getFullYear() + "/"}${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  const LIST_ICO = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="#0d5b47" stroke-width="2"/><path d="M8 9.5h8M8 13h8M8 16.5h5" stroke="#1d9e75" stroke-width="2" stroke-linecap="round"/></svg>';
  const FIND_ICO = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6" fill="none" stroke="#0d5b47" stroke-width="2"/><path d="m15.5 15.5 4 4" stroke="#0d5b47" stroke-width="2" stroke-linecap="round"/></svg>';
  const EYE_ICO = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" fill="none" stroke="#1d9e75" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6" fill="#1d9e75"/></svg>';
  const STGS = [["", "すべて", "アーカイブ以外の、担当の会社すべて"], ["followup", "追いかけ", "次回アクションか掛け直しの約束が残っている会社"], ["today", "かけるリスト", "今日の「かける」に入っている会社"], ["archive", "アーカイブ", "MOCHICA ユーザー・アプローチ禁止・対象外などで、ふだんはかけない会社"]];
  const PAGE = 100;

  // 見た目（この画面だけ。ほかの画面の作りとぶつからないよう ml- を頭に付ける）
  if (!document.getElementById("mcMyListCss")) {
    const st = document.createElement("style"); st.id = "mcMyListCss";
    st.textContent = `.ml-wrap{display:flex;flex-direction:column;gap:10px}
.ml-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid #d6ece4;border-radius:14px;padding:12px 14px}
.ml-head h2{margin:0;font-size:17px;display:flex;align-items:center;gap:6px;color:#0d5b47}
.ml-num{font-size:13px;color:#4b5b55}.ml-num b{font-size:20px;color:#0d5b47;margin:0 2px}
.ml-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}
.ml-find{display:flex;align-items:center;gap:6px;border:1px solid #cfe5dc;border-radius:99px;padding:4px 10px;background:#fff}
.ml-find input{border:0;outline:0;font-size:13px;width:220px;max-width:50vw;background:transparent}
.ml-chips{display:flex;gap:6px;flex-wrap:wrap}
.ml-chip{border:1px solid #cfe5dc;background:#fff;color:#0d5b47;border-radius:99px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer}
.ml-chip.on{background:#0d5b47;border-color:#0d5b47;color:#fff}
.ml-sort{font-size:12px;border:1px solid #cfe5dc;border-radius:8px;padding:4px 6px;background:#fff;color:#0d5b47}
.ml-card{background:#fff;border:1px solid #d6ece4;border-radius:14px;overflow:auto}
.ml-tbl{border-collapse:collapse;width:100%;font-size:12.5px}
.ml-tbl th{position:sticky;top:0;background:#eef8f4;color:#0d5b47;text-align:left;font-weight:800;padding:7px 8px;white-space:nowrap;border-bottom:1px solid #d6ece4}
.ml-tbl td{padding:6px 8px;border-bottom:1px solid #eef3f1;vertical-align:top}
.ml-tbl td.co{font-weight:700;min-width:160px}.ml-tbl td.nw{white-space:nowrap}.ml-tbl td.memo{color:#4b5b55;min-width:200px;max-width:340px}
.ml-tag{display:inline-block;border-radius:99px;padding:1px 8px;font-size:11px;font-weight:700;background:#e3f5ee;color:#0d5b47;white-space:nowrap}
.ml-tag.nx{background:#fff3df;color:#8a5a00}
.ml-none{color:#9aa8a3}.ml-sub{color:#6b7c76;font-size:11px}.ml-tbl a{color:#0d5b47}
.ml-pager{display:flex;align-items:center;justify-content:flex-end;gap:8px;font-size:12px;color:#4b5b55}
.ml-empty{padding:18px;color:#4b5b55;font-size:13px;line-height:1.8}
.ml-err{padding:14px;color:#A8322A;font-size:13px}
.ml-pp{display:flex;flex-direction:column;gap:6px;margin-top:8px;max-height:60vh;overflow:auto}
.ml-pp label{display:flex;align-items:center;gap:8px;border:1px solid #d6ece4;border-radius:10px;padding:7px 10px;font-size:13px}
.ml-pp label small{color:#6b7c76}.ml-pp label .sp{margin-left:auto}
.ml-pp button{border:1px solid #5DCAA5;background:#fff;color:#0d5b47;border-radius:99px;padding:2px 10px;font-size:12px;display:inline-flex;align-items:center;gap:4px;cursor:pointer}`;
    document.head.appendChild(st);
  }

  // 表を描く。el＝入れ先。who＝管理者がほかの人の見え方を確かめるときだけ（本人は空）
  function view(el, who = "") {
    if (!el) return;
    const S = { q: "", stg: "", sort: "", mco: "", src: "", offset: 0, seq: 0 };
    el.innerHTML = `<div class="ml-wrap">
      <div class="ml-head"><h2>${LIST_ICO}${who ? "見え方" : "自分のリスト"}</h2><span class="ml-num" data-num></span>
        <div class="ml-tools"><label class="ml-find">${FIND_ICO}<input type="search" data-q placeholder="会社名・名前・電話番号で探す" autocomplete="off"></label>
          <select class="ml-sort" data-mco title="MOCHICALL の最後の架電結果で絞る"><option value="">架電結果：すべて</option></select>
          <select class="ml-sort" data-src title="リードソースで絞る"><option value="">リードソース：すべて</option></select>
          <select class="ml-sort" data-sort title="並べる順"><option value="">いつもの順</option><option value="apo">アポ確率の高い順</option></select></div>
        <div class="ml-chips" style="flex-basis:100%">${STGS.map(([k, l, t]) => `<button type="button" class="ml-chip${k ? "" : " on"}" data-stg="${k}" title="${esc(t)}">${l}</button>`).join("")}</div></div>
      <div data-arules></div>
      <div class="ml-card" data-body><div class="ml-empty">読み込んでいます…</div></div>
      <div class="ml-pager" data-pager></div></div>`;
    const body = el.querySelector("[data-body]"), num = el.querySelector("[data-num]"), pager = el.querySelector("[data-pager]");
    // 配るリストの条件（2026-12-09 福井さん）：インターン生にも「どういう会社が配られているか」を表の上に大きく見せる（中身は public/mcflow.js rules）
    if (window.mcFlow && window.mcFlow.rules) window.mcFlow.rules(el.querySelector("[data-arules]"));
    const load = async () => {
      const my = ++S.seq;
      const qs = new URLSearchParams({ offset: S.offset, limit: PAGE }); if (S.q) qs.set("q", S.q); if (S.stg) qs.set("stg", S.stg); if (S.sort) qs.set("sort", S.sort); if (S.mco) qs.set("mco", S.mco); if (S.src) qs.set("src", S.src); if (who) qs.set("who", who);
      body.style.opacity = ".55";
      try {
        const j = await api("/api/mccall/my-list?" + qs);
        if (my !== S.seq) return;   // あとから頼んだほうを出す（速く打ったときに古い答えで上書きしない）
        body.style.opacity = "";
        num.innerHTML = j.owner ? `所有者 ${esc(j.owner)}・<b>${Number(j.total || 0).toLocaleString()}</b>件` : "";
        if (!j.owner) { body.innerHTML = `<div class="ml-empty">${esc(j.why || "見られる会社がありません")}</div>`; pager.innerHTML = ""; return; }
        if (!j.rows.length) { body.innerHTML = `<div class="ml-empty">${S.q ? "探した言葉に当たる会社がありません。" : "この絞り込みに入る会社はありません。"}</div>`; pager.innerHTML = ""; return; }
        // SF から取り込んだ会社は BALES の活動の項目が空なので、サーバーが MOCHICALL の記録（結果・かけた日・メモ・次にかける日）と SF の状況で埋めて返す（2026-12-18）。
        //   それでも無いところは「-」を出す（空欄だと、読み込めていないのか、まだ何も無いのかが分からないため）
        const dash = '<span class="ml-none">-</span>';
        const v = (s) => (s ? esc(s) : dash);
        body.innerHTML = `<table class="ml-tbl"><thead><tr><th>会社名</th><th>電話番号</th><th>担当者</th><th>メール</th><th>状況</th><th>架電結果</th><th>次にかける日</th><th>最終架電日</th><th>メモ</th><th>リードソース</th><th>アポ確率</th></tr></thead><tbody>${j.rows.map((r) => `<tr>
          <td class="co">${esc(r.company || "（会社名なし）")}</td><td class="nw">${v(r.tel)}</td>
          <td class="nw">${r.person ? esc(r.person) : dash}${r.pos ? `<br><small class="ml-sub">${esc(r.pos)}</small>` : ""}</td>
          <td class="nw">${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : dash}</td>
          <td class="nw">${r.stage || r.sfStatus ? `<span class="ml-tag" title="${r.stage ? "BALES のステージ" : "SF のリードの状況"}">${esc(r.stage || r.sfStatus)}</span>` : dash}</td>
          <td class="nw">${r.result ? esc(r.result) : r.tries === 0 || r.tries == null ? '<span class="ml-none">未架電</span>' : dash}${r.tries ? `<br><small class="ml-sub">${Number(r.tries)}回</small>` : ""}</td>
          <td class="nw">${r.next ? `<span class="ml-tag nx">${esc(fmt(r.next))}</span>` : dash}</td><td class="nw">${r.lastAt ? esc(fmt(r.lastAt)) : dash}</td>
          <td class="memo">${v(r.lastNote)}</td><td class="nw">${v(r.src)}</td>
          <td class="nw">${r.apo == null ? dash : `${(Number(r.apo) * 100).toFixed(1)}%`}</td></tr>`).join("")}</tbody></table>`;
        const from = S.offset + 1, to = S.offset + j.rows.length;
        pager.innerHTML = `<span>${from.toLocaleString()}〜${to.toLocaleString()}件目 / ${Number(j.total).toLocaleString()}件</span>
          <button type="button" class="mt-btn ghost" data-pg="-1" ${S.offset ? "" : "disabled"}>前へ</button><button type="button" class="mt-btn ghost" data-pg="1" ${to < j.total ? "" : "disabled"}>次へ</button>`;
      } catch (e) {
        if (my !== S.seq) return; body.style.opacity = "";
        body.innerHTML = `<div class="ml-err">読み込めませんでした：${esc(e.message)}<br>少し待ってから、画面を読み直してください。</div>`; pager.innerHTML = "";
      }
    };
    let tm = null; const qi = el.querySelector("[data-q]");
    qi.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(() => { S.q = qi.value.trim(); S.offset = 0; load(); }, 400); });
    el.querySelector("[data-sort]").addEventListener("change", (e) => { S.sort = e.target.value; S.offset = 0; load(); });
    el.querySelector("[data-mco]").addEventListener("change", (e) => { S.mco = e.target.value; S.offset = 0; load(); });
    el.querySelector("[data-src]").addEventListener("change", (e) => { S.src = e.target.value; S.offset = 0; load(); });
    // 絞り込みの選択肢は開いたときに1回だけ読む（読めなくても表は出す。選択欄が「すべて」だけになる）
    api("/api/mccall/my-list/opts" + (who ? "?who=" + encodeURIComponent(who) : "")).then((o) => {
      el.querySelector("[data-mco]").insertAdjacentHTML("beforeend", (o.mco || []).map((x) => `<option value="${esc(x.k)}">${esc(x.l)}</option>`).join(""));
      el.querySelector("[data-src]").insertAdjacentHTML("beforeend", (o.srcs || []).map((x) => `<option value="${esc(x.v)}">${esc(x.v === "-" ? "リードソースなし" : x.v)}（${Number(x.n).toLocaleString()}）</option>`).join(""));
    }).catch(() => {});
    el.querySelectorAll("[data-stg]").forEach((b) => b.addEventListener("click", () => {
      S.stg = b.dataset.stg; S.offset = 0; el.querySelectorAll("[data-stg]").forEach((x) => x.classList.toggle("on", x === b)); load(); }));
    pager.addEventListener("click", (e) => { const b = e.target.closest("[data-pg]"); if (!b || b.disabled) return; S.offset = Math.max(0, S.offset + Number(b.dataset.pg) * PAGE); load(); el.scrollIntoView({ block: "start" }); });
    load();
  }

  // 管理者：だれに「自分のリスト」を開くか（リスト管理の「リストを見せる人」から開く窓）
  async function sheet() {
    document.querySelectorAll(".ml-sheet-bg").forEach((x) => x.remove());
    const bg = document.createElement("div"); bg.className = "bl-sheet-bg ml-sheet-bg";
    bg.innerHTML = `<div class="bl-sheet"><button type="button" class="bl-x" aria-label="閉じる">×</button><div class="bl-sheet-in">
      <h3 class="bl-sh-t">リストを見せる人</h3>
      <p class="mc-note" style="line-height:1.8;margin-top:0">印を付けた人は、MOCHICA の左の「リスト管理」から、自分が担当している会社だけを全件見られます（読むだけ。割り振りなどの操作はできません）。<br>ここに並ぶのは、ふだんリスト管理を開けない人（MOCHICALL だけの人）です。</p>
      <div class="ml-pp" data-pp><div class="mc-note">読み込んでいます…</div></div><div data-prev style="margin-top:12px"></div></div></div>`;
    const close = () => bg.remove();
    bg.addEventListener("click", (e) => { if (e.target === bg) close(); }); bg.querySelector(".bl-x").addEventListener("click", close);
    document.body.appendChild(bg);
    const pp = bg.querySelector("[data-pp]"), prev = bg.querySelector("[data-prev]");
    try {
      const j = await api("/api/mccall/list-open");
      if (!j.people.length) { pp.innerHTML = '<div class="mc-note">MOCHICALL だけの人が見つかりません。メンバー管理で役割を確かめてください。</div>'; return; }
      pp.innerHTML = j.people.map((p) => `<label><input type="checkbox" data-em="${esc(p.email)}" ${p.open ? "checked" : ""}><span>${esc(p.name)} <small>${esc(p.email)}</small></span>
        <span class="sp"><button type="button" data-pv="${esc(p.email)}" title="この人に見えている表を、下に出します">${EYE_ICO}見え方</button></span></label>`).join("");
      pp.addEventListener("change", async (e) => {
        const cb = e.target.closest("[data-em]"); if (!cb) return; cb.disabled = true;
        try { await api("/api/mccall/list-open", { method: "PUT", body: JSON.stringify({ email: cb.dataset.em, open: cb.checked }) }); }
        catch (er) { cb.checked = !cb.checked; alert("変えられませんでした：" + er.message + "\nもう一度押してください。"); }
        finally { cb.disabled = false; }
      });
      pp.addEventListener("click", (e) => { const b = e.target.closest("[data-pv]"); if (!b) return; e.preventDefault(); view(prev, b.dataset.pv); });
    } catch (e) { pp.innerHTML = `<div class="ml-err">読み込めませんでした：${esc(e.message)}</div>`; }
  }

  window.mcMyList = { view, sheet };
})();
