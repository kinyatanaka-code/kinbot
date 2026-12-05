// 今日の100件の配分を決める窓（2026-12-06 福井さん「リスト管理から、メンバーごとに、どのグループからどのくらいの配分で作るかを決めたい」）
//   決まりと API は server/mctodaymix.js。開くのはリスト管理の「メンバー別」のカードの「選び方」の札から（public/mcbales.js）。
//   メンバー別の見た目は変えない決まりなので、カードには何も足さず、札を押して出る窓の中から開く。管理者にだけ出る。
//   見た目はリスト管理の窓（mochica.html の bl-sheet・mt-btn・mc-note）をそのまま使い、行の並びだけここで足す。
(function () {
  "use strict";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(url, method, body) {
    const r = await fetch(url, body ? { method: method || "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { method: method || "GET" });
    let j = {}; try { j = await r.json(); } catch { /* 返事が JSON でないとき */ }
    if (!r.ok) throw new Error(j.error || `サーバーが応えませんでした（${r.status}）。少し待ってからもう一度押してください`);
    return j;
  }
  const ico = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const I = { x: ico('<path d="M6 6l12 12M18 6L6 18"/>'), plus: ico('<path d="M12 5v14M5 12h14"/>') };
  const CSS = `
.mx-rows{display:flex;flex-direction:column;gap:8px;margin:12px 0 8px;}
.mx-row{display:grid;grid-template-columns:minmax(0,1fr) 76px 92px 32px;gap:8px;align-items:center;}
.mx-row select,.mx-row input{height:36px;border:1px solid #CFE6EA;border-radius:10px;padding:0 8px;font:inherit;font-size:13px;background:#fff;color:#0F3D44;min-width:0;width:100%;box-sizing:border-box;}
.mx-row input{text-align:right;font-variant-numeric:tabular-nums;} .mx-row select:focus-visible,.mx-row input:focus-visible,.mx-ib:focus-visible{outline:2px solid #0E9AA7;outline-offset:1px;}
.mx-av{font-size:12px;color:#5C7377;white-space:nowrap;font-variant-numeric:tabular-nums;} .mx-av.lack{color:#B4441F;font-weight:700;}
.mx-ib{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:10px;background:transparent;color:#5C7377;cursor:pointer;padding:0;} .mx-ib:hover{background:#FDECE6;color:#B4441F;}
.mx-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;} .mx-sum{margin-left:auto;font-size:13px;color:#5C7377;} .mx-sum b{font-size:18px;color:#0F3D44;font-variant-numeric:tabular-nums;}
.mx-pre{border:1px solid #DDEFF2;border-radius:12px;padding:12px;margin:12px 0;background:#F7FCFC;min-height:72px;} .mx-pre h4{margin:0 0 8px;font-size:13px;color:#0B6E78;}
.mx-pre table{width:100%;border-collapse:collapse;font-size:13px;} .mx-pre th{font-weight:700;color:#5C7377;text-align:right;padding:4px 8px;border-bottom:1px solid #DDEFF2;white-space:nowrap;font-size:12px;} .mx-pre th:first-child,.mx-pre td:first-child{text-align:left;}
.mx-pre td{padding:4px 8px;border-bottom:1px solid #EEF6F7;text-align:right;font-variant-numeric:tabular-nums;color:#0F3D44;} .mx-pre td.lack{color:#B4441F;font-weight:700;} .mx-pre p{margin:8px 0 0;font-size:12px;color:#5C7377;line-height:1.7;}
.mx-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;} .mx-foot .sp{flex:1;}
.mx-copy{border:1px solid #DDEFF2;border-radius:12px;padding:8px 12px;margin-top:8px;} .mx-copy summary{cursor:pointer;font-size:13px;font-weight:700;color:#0B6E78;} .mx-copy label{display:inline-flex;align-items:center;gap:8px;font-size:13px;margin:8px 12px 0 0;cursor:pointer;}
.mx-msg{font-size:13px;border-radius:10px;padding:8px 12px;margin-top:8px;} .mx-msg.ng{background:#FDECE6;color:#B4441F;} .mx-msg.ok{background:#E3F4EC;color:#0d5b47;}
.mx-log{margin:12px 0 0;padding:0;list-style:none;font-size:12px;color:#5C7377;} .mx-log li{padding:4px 0;border-top:1px solid #EEF6F7;overflow-wrap:anywhere;}
@media (max-width:560px){.mx-row{grid-template-columns:minmax(0,1fr) 64px 40px;} .mx-row select,.mx-row input{height:40px;} .mx-ib{width:40px;height:40px;grid-column:3;grid-row:1;}
  .mx-av{display:none;} .mx-av.lack{display:block;grid-column:1/-1;grid-row:2;margin-top:-4px;}}`;   /* 狭い画面：使える件数は選ぶ欄の中に出ているので、足りないときだけ行の下に赤で出す */
  function style() { if (document.getElementById("mxStyle")) return; const s = document.createElement("style"); s.id = "mxStyle"; s.textContent = CSS; document.head.appendChild(s); }

  // v＝サーバーが返したグループと使える件数、rows＝いま画面で組んでいる配分、pre＝下見の結果
  const T = { el: null, member: "", v: null, rows: [], pre: null, preErr: "", msg: null, busy: false, done: null, tm: 0, seq: 0 };
  function close() { if (!T.el) return; T.el.remove(); T.el = null; document.removeEventListener("keydown", onKey, true); }
  function onKey(e) { if (T.el && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }
  function open(o = {}) {
    style(); close();
    Object.assign(T, { member: o.member || "", v: null, rows: [], pre: null, preErr: "", msg: null, busy: false, done: o.done || null });
    T.el = document.createElement("div"); T.el.className = "bl-sheet-bg";
    T.el.innerHTML = `<div class="bl-sheet" role="dialog" aria-modal="true" aria-label="今日の100件の配分"><button type="button" class="bl-x" aria-label="閉じる" data-x>×</button><div class="bl-sheet-in" data-in></div></div>`;
    T.el.addEventListener("mousedown", (e) => { if (e.target === T.el) close(); });
    document.body.appendChild(T.el); document.addEventListener("keydown", onKey, true);
    T.el.querySelector("[data-x]").addEventListener("click", close);
    draw(); load();
  }
  async function load() {
    try { T.v = await api(`/api/mccall/today-mix?member=${encodeURIComponent(T.member)}`); T.rows = (T.v.items || []).map((x) => ({ g: x.g, n: x.n })); T.pre = T.v.preview || null; }
    catch (e) { T.v = { error: e.message }; }
    draw();
  }
  const sum = () => T.rows.reduce((a, r) => a + (parseInt(r.n, 10) || 0), 0);
  const grp = (k) => (T.v.groups || []).find((g) => g.k === k) || null;
  function options(sel) {
    const gs = T.v.groups || [], used = new Set(T.rows.map((r) => r.g));
    const sec = [["温度・ステージ", (g) => ["pl", "hot", "warm", "cold", "nur", "revive"].includes(g.k)], ["熱さ・時期", (g) => ["heat", "heatmax", "when0", "resch", "cal"].includes(g.k)],
      ["切り口", (g) => ["line", "event", "ats", "intent"].includes(g.k)], ["業界", (g) => g.dim === "業界"], ["職種", (g) => g.dim === "職種"], ["保存したグループ", (g) => g.dim === "保存したグループ"]];
    const opt = (g) => `<option value="${esc(g.k)}" ${g.k === sel ? "selected" : ""} ${used.has(g.k) && g.k !== sel ? "disabled" : ""}>${esc(g.label)}（${g.empty ? "まだリードが入りません" : `使える ${g.avail}件`}）</option>`;
    //   保存してある配分のグループが、いまの一覧に無いとき（業界の値が手持ちから無くなった など）も、行は消さずに出す
    const miss = sel && !gs.some((g) => g.k === sel) ? `<option value="${esc(sel)}" selected>${esc(sel.replace(/^(gyokai|roles|saved):/, ""))}（いまは使える会社がありません）</option>` : "";
    return `<option value="">グループを選ぶ</option>${miss}${sec.map(([name, f]) => { const xs = gs.filter(f); return xs.length ? `<optgroup label="${esc(name)}">${xs.map(opt).join("")}</optgroup>` : ""; }).join("")}`;
  }
  function preHtml() {
    const p = T.pre;
    if (T.preErr) return `<div class="mx-pre"><h4>この配分で作ると</h4><p style="color:#B4441F">${esc(T.preErr)}</p></div>`;
    if (!p) return `<div class="mx-pre"><h4>この配分で作ると</h4><p>グループと件数を入れると、ここに「取れる件数」が出ます。</p></div>`;
    const fb = p.fillBy || {};
    return `<div class="mx-pre"><h4>この配分で作ると（今日の分 ${p.n}件）</h4>
      <table><thead><tr><th>グループ</th><th>決めた</th><th>取れる</th><th>使える</th></tr></thead><tbody>
      ${(p.rows || []).map((r) => `<tr><td>${esc(r.label)}</td><td>${r.want}</td><td class="${r.got < r.want ? "lack" : ""}">${r.got}</td><td>${r.avail}</td></tr>`).join("")}</tbody></table>
      <p>${p.fill ? `足りない分は、ほかの会社からアポ確率の順で <b>${p.fill}件</b> 埋めます（ホット ${fb.hot || 0}・ウォーム ${fb.warm || 0}・コールド ${fb.cold || 0}）。` : "決めた件数どおりに取れます。"}
      ${p.pins ? `本人のコネクト情報・追いかけ ${p.pins}件は必ず入ります${p.pinFree ? `（うち ${p.pinFree}件は、どのグループにも当たらないので合計の中から先に入ります）` : ""}。` : ""}
      ${p.short ? `<span style="color:#B4441F">手持ちの候補が足りず、合計より ${p.short}件 少なくなります。</span>` : ""}</p></div>`;
  }
  function draw() {
    if (!T.el) return; const box = T.el.querySelector("[data-in]"), v = T.v;
    const head = `<h3 class="bl-sh-t">${esc(T.member)} さんの今日の100件の配分</h3>`;
    if (!v) { box.innerHTML = `${head}<div class="bl-empty">手持ちを数えています…</div>`; return; }
    if (v.error) { box.innerHTML = `${head}<div class="mx-msg ng">${esc(v.error)}</div><div class="mx-foot"><button type="button" class="mt-btn ghost" data-reload>もう一度読む</button></div>`; box.querySelector("[data-reload]").addEventListener("click", () => { T.v = null; draw(); load(); }); return; }
    const s = sum(), others = (v.members || []).filter((m) => m.name !== v.member), m = T.msg;
    box.innerHTML = `${head}
      <p class="mc-note" style="line-height:1.8">グループごとの件数で、今日かけるリストを作ります。各グループからアポ確率の高い順に取り、足りない分はほかの会社からアポ確率の順で埋めます。<br>
        手持ち ${v.hold}／${v.holdMax}件（今日かけられる候補 ${v.cand}件）。${v.room ? `手持ちに空きが ${v.room}件 あるので、足りないグループは担当のいない会社からも先に配ります。` : "手持ちがいっぱいなので、手持ちの中から選びます。"}
        ${v.items.length ? `<br>いまの配分：${esc(v.by)} が ${esc(new Date(v.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))} に決めたもの。` : "<br>いまは配分を決めていません（今までの選び方で作っています）。"}</p>
      <div class="mx-rows">${T.rows.map((r, i) => { const g = grp(r.g), n = parseInt(r.n, 10) || 0;
        return `<div class="mx-row"><select data-g="${i}" aria-label="グループ">${options(r.g)}</select><input type="number" min="0" max="300" step="5" inputmode="numeric" value="${esc(r.n)}" data-n="${i}" aria-label="件数">
          <span class="mx-av${g && n > g.avail ? " lack" : ""}">${g ? (g.empty ? "入りません" : `使える ${g.avail}件`) : ""}</span><button type="button" class="mx-ib" data-del="${i}" title="この行を外す" aria-label="この行を外す">${I.x}</button></div>`; }).join("")}</div>
      <div class="mx-bar"><button type="button" class="mt-btn ghost" data-add>${I.plus} グループを足す</button>${T.rows.length ? "" : '<button type="button" class="mt-btn ghost" data-eg title="過去失注 20・ホット 30・検討時期今月 10・インテント 20・コールド 20">例を入れる</button>'}
        <span class="mx-sum">合計 <b>${s}</b>件<span style="margin-left:8px">（今までは ${v.def}件）</span></span></div>
      <div data-pre>${preHtml()}</div>
      ${others.length ? `<details class="mx-copy"><summary>ほかのメンバーにも同じ配分にする</summary>${others.map((o) => `<label><input type="checkbox" data-copy="${esc(o.name)}">${esc(o.name)}${o.mix ? `<small style="color:#5C7377">（いま配分 ${o.mix}件）</small>` : ""}</label>`).join("")}</details>` : ""}
      <label class="mc-note" style="display:flex;gap:8px;align-items:center;margin-top:12px;cursor:pointer"><input type="checkbox" data-re>今日の分も今すぐ作り直す（入れなければ、次の朝の作り直しから効きます）</label>
      ${m ? `<div class="mx-msg ${m.kind}" role="status">${esc(m.text)}</div>` : ""}
      <div class="mx-foot">${v.items.length ? '<button type="button" class="mt-btn ghost" data-clear title="配分をやめて、今までの選び方（全力でアポ・バランス・コールド育成）に戻します">既定に戻す</button>' : ""}<span class="sp"></span><button type="button" class="mt-btn" data-save ${s > 0 && !T.busy ? "" : "disabled"}>保存する</button></div>
      ${(v.log || []).length ? `<ul class="mx-log">${v.log.map((l) => `<li>${esc(new Date(l.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))} ${esc(l.by)}：${esc(l.text)}</li>`).join("")}</ul>` : ""}`;
    bind(box);
  }
  // 下見：打っている途中で毎回は聞かない（少し待ってから）。入力中の欄を描き直さないよう、下見の囲みだけ入れ替える
  function preview() {
    clearTimeout(T.tm); const items = T.rows.filter((r) => r.g && (parseInt(r.n, 10) || 0) > 0).map((r) => ({ g: r.g, n: parseInt(r.n, 10) }));
    const put = () => { const el = T.el && T.el.querySelector("[data-pre]"); if (el) el.innerHTML = preHtml(); };
    if (!items.length) { T.pre = null; T.preErr = ""; put(); return; }
    const seq = ++T.seq;
    T.tm = setTimeout(async () => {
      try { const j = await api("/api/mccall/today-mix/preview", "POST", { member: T.member, items }); if (seq === T.seq) { T.pre = j.preview; T.preErr = ""; } }
      catch (e) { if (seq === T.seq) { T.pre = null; T.preErr = e.message; } }
      if (seq === T.seq) put();
    }, 400);
  }
  function bind(box) {
    const on = (sel, ev, fn) => box.querySelectorAll(sel).forEach((x) => x.addEventListener(ev, (e) => fn(x, e)));
    const sumPut = () => { const b = box.querySelector(".mx-sum b"); if (b) b.textContent = String(sum()); const sv = box.querySelector("[data-save]"); if (sv) sv.disabled = !(sum() > 0) || T.busy; };
    on("[data-g]", "change", (x) => { T.rows[+x.dataset.g].g = x.value; draw(); preview(); });
    on("[data-n]", "input", (x) => { const r = T.rows[+x.dataset.n]; r.n = x.value; const g = grp(r.g), av = x.parentElement.querySelector(".mx-av"); if (av && g) av.classList.toggle("lack", (parseInt(r.n, 10) || 0) > g.avail); sumPut(); preview(); });
    on("[data-del]", "click", (x) => { T.rows.splice(+x.dataset.del, 1); draw(); preview(); });
    on("[data-add]", "click", () => { T.rows.push({ g: "", n: 10 }); draw(); const s = box.querySelectorAll("[data-g]"); if (s.length) s[s.length - 1].focus(); });
    on("[data-eg]", "click", () => { T.rows = [["pl", 20], ["hot", 30], ["when0", 10], ["intent", 20], ["cold", 20]].map(([g, n]) => ({ g, n })); draw(); preview(); });
    on("[data-save]", "click", async () => {
      const items = T.rows.filter((r) => (parseInt(r.n, 10) || 0) > 0).map((r) => ({ g: r.g, n: parseInt(r.n, 10) }));
      if (items.some((r) => !r.g)) { T.msg = { kind: "ng", text: "グループを選んでいない行があります。選ぶか、行を外してください" }; draw(); return; }
      const copyTo = [...box.querySelectorAll("[data-copy]")].filter((c) => c.checked).map((c) => c.dataset.copy), rebuild = box.querySelector("[data-re]").checked;
      T.busy = true; T.msg = { kind: "ok", text: rebuild ? "保存して、今日の分を作り直しています…" : "保存しています…" }; draw();
      try { const j = await api("/api/mccall/today-mix", "PUT", { member: T.member, items, copyTo, rebuild });
        const ng = (j.rebuilt || []).filter((r) => r.error);
        T.msg = { kind: ng.length ? "ng" : "ok", text: `保存しました（${j.members.join("・")}・合計 ${j.sum}件）。${rebuild ? (ng.length ? `今日の分を作り直せなかった人：${ng.map((r) => r.member).join("・")}` : `今日の分を作り直しました（${(j.rebuilt || []).map((r) => `${r.member} ${r.n}件`).join("・")}）`) : "次の朝の作り直しから効きます"}` };
        T.busy = false; await load(); if (T.done) T.done(); }
      catch (e) { T.busy = false; T.msg = { kind: "ng", text: `保存できませんでした：${e.message}` }; draw(); }
    });
    on("[data-clear]", "click", async () => {
      const rebuild = box.querySelector("[data-re]").checked; T.busy = true;
      try { await api("/api/mccall/today-mix/clear", "POST", { member: T.member, rebuild }); T.msg = { kind: "ok", text: `既定に戻しました（今までの選び方で作ります）。${rebuild ? "今日の分を作り直しました" : "次の朝の作り直しから効きます"}` }; T.busy = false; await load(); if (T.done) T.done(); }
      catch (e) { T.busy = false; T.msg = { kind: "ng", text: `戻せませんでした：${e.message}` }; draw(); }
    });
  }
  window.mcMix = { open };
})();
