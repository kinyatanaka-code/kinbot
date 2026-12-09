// リードの流れ（切り口タブの上）・流れの条件を直す窓・インサイドに配る窓（2026-11-29 福井さん）
//   流れ：全件統合 → 架けるリスト → ICP スコア B 以上 → アポ獲得条件 → 割り振り済み（server/mcflow.js・server/mcicp.js）
//   2026-11-30 福井さん：MQL・かけられる・ICP 該当を分けず「架けるリスト」1つに。外す条件は「条件を直す」で3つを混ぜて選ぶ。
//   段の no はサーバーの段の番号（1・4・5・6・7）、画面に見せる番号は idx（1〜5）。
//   段を押すと、下の切り口をその段まで来た会社で絞る。管理者は「条件を直す」で架けるリスト〜アポ獲得条件を書き直し、「この段を配る」でインサイドに配れる。
//   配る前に各人の持ち・今日の100件の内訳・見込みアポを見せ、確定は1回。直前の1回だけ取り消せる
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // 中身を変える操作をしたら、リスト管理の読み取りの控え（public/mcsnap.js）を捨てる・読み直させる（2026-12-01 福井さん「表示を0.5秒以内に」）
  const api = async (u, o = {}) => { const r = await fetch(u, { credentials: "include", ...o }); const j = await r.json().catch(() => ({})); if (o.method && window.mcSnap) window.mcSnap.wrote(u, o.method); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const send = (m, u, b) => api(u, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  const nf = (n) => Number(n || 0).toLocaleString();
  const tm = (t) => { const d = new Date(t); return Number.isFinite(d.getTime()) ? d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""; };
  const SVG = (p, s = 14) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const I = {
    redo: SVG('<path d="M20 11.5a8 8 0 1 1-2.6-5.9"/><path d="M20 4.5v4.5h-4.5"/>'),
    gear: SVG('<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6"/>'),
    give: SVG('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 9.5h5M18.5 7v5"/>'),
    back: SVG('<path d="M9 7.5 4.5 12 9 16.5"/><path d="M5 12h9.5a5 5 0 0 1 0 10H12"/>'),
    ok: SVG('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    list: SVG('<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.5" cy="6.5" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="17.5" r="1.2"/>'),
    today: SVG('<rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9 15.2h6M13 13l2.2 2.2L13 17.4"/>'),
  };
  // ===== 配るリストの条件（2026-12-09 福井さん「割り振りリストの条件を常に明示的にリスト管理の画面に大き目で表示」）=====
  //   リスト管理（管理者）・自分のリスト（インターン生）・配る窓の上に、同じカードを出す。文はサーバーの allocRules から（条件を変えたら画面も変わる）
  //   2026-12-09 同日 福井さん「表示大きすぎる」「かけるリストで絞っている条件の詳細も明確に」「管理者が編集できるように」：
  //   1行の小さな札にし、説明は押す前の吹き出し（title）に。架けるリストで外している条件は折りたたみで全部並べる。管理者には「直す」を出す
  const RULE_ICO = SVG('<path d="M6 12.5l4 4L18 8"/>', 12);
  const RULES_ICO = SVG('<rect x="4.5" y="3.5" width="15" height="17" rx="3.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4.5"/>', 15);
  let kakeOpen = false; try { kakeOpen = localStorage.getItem("kb_alloc_kake") === "1"; } catch {}
  function rulesHtml(rules, foot = "", admin = false) {
    if (!rules || !rules.length) return "";
    const call = rules.find((r) => r.k === "call"), sub = (call && call.sub) || [];
    const nOn = sub.reduce((t, g) => t + g.on.length, 0);
    const kake = sub.length ? `<details class="fl-rules-k" data-kake ${kakeOpen ? "open" : ""}><summary>架けるリストで外している条件（${nOn}個）</summary>
        ${sub.map((g) => `<div class="fl-rk-g"><small>${esc(g.label)}</small><span>${g.on.length ? g.on.map((x) => `<i>${esc(x)}</i>`).join("") : '<em>なし</em>'}${g.off.length ? `<em title="${esc("使っていない条件：" + g.off.join("・"))}">使っていない ${g.off.length}個</em>` : ""}</span></div>`).join("")}
        ${admin ? `<button type="button" class="fl-ib" data-kake-edit>${I.gear}<span>架けるリストの条件を直す</span></button>` : ""}</details>` : "";
    return `<section class="fl-rules" aria-label="配るリストの条件"><div class="fl-rules-h">${RULES_ICO}<b>配るリストの条件</b>
      ${rules.map((r) => `<span class="fl-rc" data-rk="${esc(r.k)}" title="${esc(r.d)}">${RULE_ICO}${esc(r.t)}</span>`).join("")}
      ${admin ? `<button type="button" class="fl-ib" data-alloc-edit title="配る条件（最終架電の日数・検討時期・採用人数・従業員数・新卒）を直します">${I.gear}<span>直す</span></button>` : ""}</div>
      ${kake}${foot ? `<div class="fl-rules-f">${foot}</div>` : ""}</section>`;
  }
  function wireRules(el, again) {
    el.querySelector("[data-kake]")?.addEventListener("toggle", (e) => { kakeOpen = e.target.open; try { localStorage.setItem("kb_alloc_kake", kakeOpen ? "1" : "0"); } catch {} });
    el.querySelector("[data-kake-edit]")?.addEventListener("click", () => openCfg(again));
    el.querySelector("[data-alloc-edit]")?.addEventListener("click", () => editAlloc(again));
  }
  async function rules(el) {
    if (!el) return;
    try {
      const j = await api("/api/mccall/flow/assign/rules");
      if (!el.isConnected) return;
      const L = j.last, diff = L && L.recentDays != null && L.recentDays !== j.recentDays;
      el.innerHTML = rulesHtml(j.rules, L ? `前回配ったのは ${esc(tm(L.at))}（${esc(L.by)}・${nf(L.n)}件）${diff ? `。<b>このときは${L.recentDays ? `${nf(L.recentDays)}日以内にかけた会社だけ` : "最後にかけた日を見ずに"}外していたので、それより前に配った会社には今の条件に合わないものが残っています</b>` : ""}` : "", j.admin);
      wireRules(el, () => rules(el));
    } catch { el.innerHTML = ""; }
  }
  // 配る条件を直す（管理者だけ）。保存すると次に配るときから効く
  async function editAlloc(done) {
    let j; try { j = await api("/api/mccall/flow/assign/rules"); } catch (e) { alert("配る条件を読めませんでした：" + e.message); return; }
    if (!j.admin || !j.alloc) { alert("配る条件は管理者だけが直せます。"); return; }
    const a = j.alloc, d = j.def || {};
    const W = [[-1, "使わない"], [0, "今月"], [1, "今月・来月"], [2, "今月〜2か月後"], [3, "今月〜3か月後"]];
    const sh = sheet(`<h3 class="bl-sh-t">配る条件を直す</h3>
      <p class="mc-note">「メンバーを選んで配る」で使う条件です。保存すると次に配るときから効きます（もう配った会社は入れ替えません）。${j.by ? `最後に直した人：${esc(j.by)}（${esc(tm(j.at))}）` : "まだだれも直していません（既定の条件）"}</p>
      <div class="fl-ae">
        <label><span>最終架電から</span><input type="number" min="0" max="${j.max || 365}" data-a="recentDays" value="${a.recentDays}"><span>日以上たった会社を配る（0＝見ない）</span></label>
        <label><input type="checkbox" data-a="never" ${a.never ? "checked" : ""}><span>一度もかけていない会社も配る</span></label>
        <label><span>検討時期が</span><select data-a="whenM">${W.map(([v, t]) => `<option value="${v}" ${a.whenM === v ? "selected" : ""}>${t}</option>`).join("")}</select><span>の会社は、直近にかけていても配る</span></label>
        <label><span>採用目標</span><input type="number" min="0" max="100" data-a="hires" value="${a.hires}"><span>名以上（0＝見ない）</span></label>
        <label><span>従業員</span><input type="number" min="0" max="10000" data-a="emp" value="${a.emp}"><span>名以上（0＝見ない）</span></label>
        <label><input type="checkbox" data-a="newgrad" ${a.newgrad ? "checked" : ""}><span>新卒採用ありの会社だけ（高卒だけは含めない）</span></label>
      </div>
      <p class="mc-note">採用目標・従業員・新卒は、はっきり外れる会社だけ外します。分からない会社は配ります。</p>
      <div class="fl-foot"><button type="button" class="mt-btn ghost" data-def>${I.back}<span style="margin-left:4px">既定に戻す</span></button><span style="flex:1"></span>
        <button type="button" class="mt-btn" data-save>${I.ok}<span style="margin-left:4px">保存する</span></button></div>`);
    const val = () => { const o = {}; sh.querySelectorAll("[data-a]").forEach((x) => { o[x.dataset.a] = x.type === "checkbox" ? x.checked : Number(x.value); }); return o; };
    sh.querySelector("[data-def]").addEventListener("click", () => { sh.querySelectorAll("[data-a]").forEach((x) => { const v = d[x.dataset.a]; if (x.type === "checkbox") x.checked = !!v; else x.value = v; }); });
    sh.querySelector("[data-save]").addEventListener("click", async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await send("PUT", "/api/mccall/flow/alloc", { alloc: val() }); close(); if (done) done(); }
      catch (er) { btn.disabled = false; alert("保存できませんでした：" + er.message); }
    });
  }

  // 帯の数は1分ためる（切り口の条件を押すたびに数え直さない）
  let F = null, fAt = 0, loading = null;
  async function load(fresh) {
    if (!fresh && F && Date.now() - fAt < 60e3) return F;
    if (!fresh && loading) return loading;
    loading = api(`/api/mccall/flow${fresh ? "?fresh=1" : ""}`).then((j) => { F = j; fAt = Date.now(); return j; }).finally(() => { loading = null; });
    return loading;
  }

  // ===== 流れの帯 =====
  //   o.stage：いま下を絞っている段（0＝絞っていない）／o.onStage(n)：段を押したとき（同じ段をもう一度押すと 0）／o.cuts：いまの切り口の条件（配るとき使う）
  //   2026-11-30 福井さん（デモの「ここで落ちた」「段の定義」を本番に）：o.drop＝その段で落ちた会社で絞る／o.why＝落ちた理由を1つに絞る。
  //   o.onStage(n, { drop, why }) で切り口に伝える。段の定義の表は開いたかどうかをこのブラウザに覚える
  let defsOpen = false; try { defsOpen = localStorage.getItem("kb_flow_defs") === "1"; } catch {}
  function defsHtml(d) {
    const s = d.steps || [], defs = d.defs || [];
    if (!defs.length) return "";
    return `<div class="ct-tbl fl-defs"><table><thead><tr><th>段</th><th>入る条件（落ちる理由を上から順に見る）</th><th>使うデータ</th></tr></thead><tbody>
      ${defs.map((x) => { const st = s.find((y) => y.no === x.no) || {}; return `<tr><td><span class="fl-dno">${st.idx || x.no}</span><b>${esc(st.name || "")}</b><div class="mc-note">${esc(st.desc || "")}</div></td>
        <td>${x.rules.length ? `<ol>${x.rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ol>` : '<span class="mc-note">（外す条件なし）</span>'}${x.note ? `<div class="mc-note">${esc(x.note)}</div>` : ""}${x.cond ? `<pre class="fl-cond">${esc(x.cond)}</pre>` : ""}</td>
        <td class="mc-note">${esc(x.data)}</td></tr>`; }).join("")}</tbody></table></div>`;
  }
  async function bar(el, o = {}) {
    if (!el) return;
    if (!F) el.innerHTML = '<div class="fl-bar"><div class="mc-note">リードの流れを数えています…（初めてのときは少しかかります）</div></div>';
    let d; try { d = await load(o.fresh); } catch (e) { if (el.isConnected) el.innerHTML = `<div class="fl-bar"><div class="mc-note">リードの流れを数えられませんでした：${esc(e.message)}　少し待ってから、もう一度タブを押してください。</div></div>`; return; }
    if (!el.isConnected) return;
    const sel = Number(o.stage) || 0, s = d.steps || [], cur = s.find((x) => x.no === sel);
    const drop = !!(o.drop && cur && cur.no > 1), why = drop ? String(o.why || "") : "";
    const whyN = why && cur ? (cur.top.find((w) => w.why === why) || {}).n : null;
    // 2026-11-30 福井さん「総数は架けるリストに」：段を1枚ずつ並べ、架けるリストより先の段には「架けるリストの何%」を添える
    const all = s[0] || { n: 0 }, kk = s[1] || { n: 0, drop: 0, top: [] }, base = kk.n;
    const ix = (x) => x.idx || x.no;
    const pct = (n) => (base ? `${Math.round((n / base) * 1000) / 10}%` : "-");
    const pctAll = (n) => (all.n ? `${Math.round((n / all.n) * 1000) / 10}%` : "-");
    const share = (x) => (ix(x) === 1 ? "" : ix(x) === 2 ? `総合リードの ${pctAll(x.n)}` : `架けるリストの ${pct(x.n)}`);
    const nameOf = (x) => (ix(x) === 1 ? "総合リード" : x.name);
    const cardOf = (x) => `<button type="button" role="listitem" class="fl-st ${x.no === sel ? (drop ? "on dropped" : "on") : ""}" data-fl-st="${x.no}" title="${esc(x.desc)}${ix(x) >= 3 ? `
架けるリスト ${nf(base)}件のうち ${nf(x.n)}件（${pct(x.n)}）` : ""}${x.no > 1 ? `
前の段から ${nf(x.drop)}件が落ちました` : ""}">
          <span class="no">${ix(x)}</span><b>${esc(nameOf(x))}</b><span class="n">${nf(x.n)}<small>件</small></span>${x.no > 1 ? `<small class="sh">${share(x)}</small><small class="dr">−${nf(x.drop)}</small>` : ""}</button>`;
    const whyChips = (st, click) => st.top.length ? st.top.map((w) => click
      ? `<button type="button" class="fl-w ${w.why === why ? "on" : ""}" data-fl-why="${esc(w.why)}" title="${w.why === why ? "理由で絞るのをやめる" : "この理由で落ちた会社だけ"}">${esc(w.why)}<em>${nf(w.n)}</em></button>`
      : `<span class="fl-w">${esc(w.why)}<em>${nf(w.n)}</em></span>`).join("") : '<span class="mc-note">落ちた会社はありません</span>';
    const curName = cur ? nameOf(cur) : "";
    el.innerHTML = `<div class="fl-bar">
      <div class="fl-head"><h4>リードの流れ</h4><span class="mc-note">統合リード（リスト管理の全取り込みを1社1件に）で数えています・${esc(tm(d.at))}時点</span><span style="flex:1"></span>
        <button type="button" class="fl-ib ${defsOpen ? "on" : ""}" data-fl-defs title="各段に入る条件と使うデータの表を開く・閉じる" aria-expanded="${defsOpen}">${I.list}<span>段の定義</span></button>
        <button type="button" class="fl-ib" data-fl-redo title="いまの中身で数え直す">${I.redo}<span>数え直す</span></button>
        ${d.admin ? `<button type="button" class="fl-ib" data-fl-cfg title="架けるリストの外す条件・ICP スコア・アポ獲得条件を直す">${I.gear}<span>条件を直す</span></button>` : ""}</div>
      ${d.cfgErr ? `<div class="fl-err">アポ獲得条件が読めないため、段4「アポ獲得条件」は0件になっています：${esc(d.cfgErr)}（「条件を直す」で直してください）</div>` : ""}
      <div class="fl-steps" role="list">${s.map(cardOf).join("")}</div>
      ${defsOpen ? defsHtml(d) : ""}
      ${cur ? `<div class="fl-det"><div class="fl-det-h">
          ${cur.no > 1 ? `<div class="ct-seg"><button type="button" data-fl-mode="reach" class="${drop ? "" : "on"}">ここまで来た ${nf(cur.n)}件</button><button type="button" data-fl-mode="drop" class="${drop ? "on" : ""}">ここで落ちた ${nf(cur.drop)}件</button></div>` : ""}
          <b>${drop ? `段${ix(cur)}「${esc(curName)}」で落ちた ${nf(why ? whyN : cur.drop)}件${why ? `（${esc(why)}）` : ""}で、下の切り口を絞っています`
            : ix(cur) <= 2 ? `${esc(curName)} ${nf(cur.n)}件で、下の切り口を絞っています`
            : `段${ix(cur)}「${esc(cur.name)}」まで来た ${nf(cur.n)}件（架けるリスト ${nf(base)}件の ${pct(cur.n)}）で、下の切り口を絞っています`}</b><span class="mc-note">${esc(cur.desc)}</span></div>
        ${cur.no > 1 ? `<div class="fl-why"><span class="mc-note">前の段から落ちた理由${drop && cur.no <= 6 ? "（押すとその理由だけ）" : ""}</span>${whyChips(cur, drop && cur.no <= 6)}</div>` : ""}
        <div class="fl-acts"><button type="button" class="mt-btn ghost" data-fl-off>絞るのをやめる</button>${d.admin && !drop ? `<button type="button" class="mt-btn" data-fl-give>${I.give}<span style="margin-left:4px">この段の未割り振りをインサイドに配る</span></button>` : ""}</div></div>`
        : '<div class="mc-note fl-hint">段を押すと、下の切り口をその段まで来た会社で絞ります。段を押したあと「ここで落ちた」に切り替えると、その段で落ちた会社だけを見られます。MOCHICALL に入っていない会社は切り口には出ません（配るのは流れの件数のまま）。</div>'}
    </div>`;
    const go = (n, x = {}) => o.onStage && o.onStage(n, x);
    el.querySelectorAll("[data-fl-st]").forEach((b) => b.addEventListener("click", () => { const n = Number(b.dataset.flSt), on = n === sel; go(on ? 0 : n, on ? {} : { drop: drop && n > 1 }); }));
    el.querySelectorAll("[data-fl-mode]").forEach((b) => b.addEventListener("click", () => { const dr = b.dataset.flMode === "drop"; if (dr !== drop) go(sel, { drop: dr }); }));
    el.querySelectorAll("[data-fl-why]").forEach((b) => b.addEventListener("click", () => go(sel, { drop: true, why: b.dataset.flWhy === why ? "" : b.dataset.flWhy })));
    el.querySelector("[data-fl-defs]")?.addEventListener("click", () => { defsOpen = !defsOpen; try { localStorage.setItem("kb_flow_defs", defsOpen ? "1" : "0"); } catch {} bar(el, o); });
    el.querySelector("[data-fl-off]")?.addEventListener("click", () => go(0));
    el.querySelector("[data-fl-redo]")?.addEventListener("click", async (e) => { e.currentTarget.disabled = true; await bar(el, { ...o, fresh: true }); });
    el.querySelector("[data-fl-cfg]")?.addEventListener("click", () => openCfg(() => bar(el, { ...o, fresh: false })));
    el.querySelector("[data-fl-give]")?.addEventListener("click", () => assign({ stage: sel }, () => { F = null; bar(el, o); }));
  }

  // ===== 横から出る窓（リスト管理の bl-sheet と同じ見た目） =====
  let sheetEl = null;
  function sheet(html) {
    close(); sheetEl = document.createElement("div"); sheetEl.className = "bl-sheet-bg";
    sheetEl.innerHTML = `<div class="bl-sheet"><button type="button" class="bl-x" aria-label="閉じる">×</button><div class="bl-sheet-in">${html}</div></div>`;
    sheetEl.addEventListener("click", (e) => { if (e.target === sheetEl) close(); }); sheetEl.querySelector(".bl-x").addEventListener("click", close);
    document.body.appendChild(sheetEl); return sheetEl.querySelector(".bl-sheet-in");
  }
  function close() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } }

  // ===== 流れの条件を直す（管理者） =====
  async function openCfg(done) {
    let d; try { d = await load(true); } catch (e) { alert("設定を読めませんでした：" + e.message); return; }
    if (!d.admin || !d.cfg) { alert("流れの条件は管理者だけが直せます。"); return; }
    let cfg = JSON.parse(JSON.stringify(d.cfg));
    const AL = d.attrLabel || {}, AV = d.attrValues || {};
    for (const g of ["mql", "call", "out"]) if (!cfg[g]) cfg[g] = {};
    const sh = sheet(`<h3 class="bl-sh-t">流れの条件を直す<small>架けるリスト・ICP スコア・アポ獲得条件</small></h3>
      <p class="mc-note">保存すると、全員の流れの件数と、次に作る今日の100件の枠（アポ獲得条件に当てはまる会社はウォームの枠・ICP B 以上で今かける理由が無い会社はコールド育成の枠の先頭）に効きます。並び順はアポ確率のままです。${d.cfgBy ? `<br>最後に直した人：${esc(String(d.cfgBy).split("@")[0])}（${esc(tm(d.cfgAt))}）` : ""}</p>
      <div class="fl-sec"><h4><span class="no">2</span>架けるリスト（統合リードから外す条件）</h4><div data-kake></div><p class="mc-note">チェックした条件に1つでも当たる会社を外します。チェックを外した条件では外しません。アプローチ禁止の2つは外せません。売れる形かどうかが分からない会社は外しません。</p></div>
      <div class="fl-sec"><h4><span class="no">3</span>ICP スコア（静的な属性の点。時期とインテントは混ぜない）</h4>
        <div class="fl-row">土台 <input class="ct-inp fl-num" type="number" data-base> 点　A <input class="ct-inp fl-num" type="number" data-ba> 点〜　B <input class="ct-inp fl-num" type="number" data-bb> 点〜　C <input class="ct-inp fl-num" type="number" data-bc> 点〜</div>
        <div class="ct-tbl" style="margin-top:8px;max-height:300px"><table><thead><tr><th>項目</th><th>値</th><th>点</th><th></th></tr></thead><tbody data-w></tbody></table></div>
        <div class="fl-row" style="margin-top:6px"><button type="button" class="mt-btn ghost" data-addw="source">リード元の行を足す</button><button type="button" class="mt-btn ghost" data-addw="industry">業界の行を足す</button><span class="mc-note">リード元・業界は「値を含む」で当てます。同じ項目は上の行から1つだけ当てます。</span></div></div>
      <div class="fl-sec"><h4><span class="no">4</span>アポ獲得条件（今かける理由）</h4>
        <div class="fl-code">… WHERE</div><textarea class="fl-sql" data-cond spellcheck="false" aria-label="アポ獲得条件"></textarea>
        <div class="fl-live" data-live><span class="mc-note">数えています…</span></div>
        <details class="fl-fields"><summary>使える項目（項目名・意味・値の例）</summary><div class="ct-tbl" style="margin-top:6px;max-height:320px"><table><thead><tr><th>項目</th><th>意味</th><th>例</th></tr></thead><tbody>
          ${Object.entries(d.fields || {}).map(([k, f]) => `<tr><td><code>${esc(k)}</code></td><td style="white-space:normal">${esc(f.d)}${f.none ? ' <span class="ct-st none">まだ無い（いつも NULL）</span>' : ""}</td><td><code>${esc(f.ex)}</code></td></tr>`).join("")}</tbody></table></div>
          <p class="mc-note" style="margin-top:6px">書けるもの：= != &lt;&gt; &gt;= &lt;= &gt; &lt;・AND・OR・NOT・( )・IN (…)・BETWEEN … AND …・IS NULL・IS NOT NULL・LIKE '%…%'・TRUE／FALSE・-- のあとはメモ。データベースには流さず、kinbot の中で1社ずつ判定します。</p></details></div>
      <div class="fl-foot"><button type="button" class="mt-btn ghost" data-def>はじめの設定に戻す</button><span style="flex:1"></span><button type="button" class="mt-btn" data-save>${I.ok}<span style="margin-left:4px">保存する</span></button></div>`);
    const draw = () => {
      //   3つ（前の MQL・かけられる・ICP 該当）を1つの欄に、まとまりの小見出しを付けて並べる
      const KR = d.kakeRules || [], KG = d.kakeGroups || {};
      sh.querySelector("[data-kake]").innerHTML = Object.keys(KG).map((g) => `<div class="fl-kg"><div class="mc-note">${esc(KG[g])}</div>${KR.filter((r) => r.g === g).map((r) =>
        `<label class="fl-chk"><input type="checkbox" data-kg="${esc(g)}" data-kk="${esc(r.k)}" ${r.lock || (cfg[g] || {})[r.k] ? "checked" : ""} ${r.lock ? "disabled title=\"アプローチ禁止は外せません\"" : ""}>${esc(r.label)}</label>`).join("")}</div>`).join("");
      sh.querySelector("[data-base]").value = cfg.base; sh.querySelector("[data-ba]").value = cfg.band.A; sh.querySelector("[data-bb]").value = cfg.band.B; sh.querySelector("[data-bc]").value = cfg.band.C;
      sh.querySelector("[data-w]").innerHTML = cfg.w.map((r, i) => { const free = r.k === "source" || r.k === "industry";
        return `<tr><td>${esc(AL[r.k] || r.k)}</td><td>${free ? `<input class="ct-inp" data-wv="${i}" value="${esc(r.v)}" maxlength="40" style="width:160px">` : esc(r.v)}</td>
          <td><input class="ct-inp fl-num" type="number" data-wp="${i}" value="${esc(r.pts)}" min="-50" max="50"></td><td>${free ? `<button type="button" class="fl-x" data-wx="${i}" aria-label="この行を消す" title="この行を消す">×</button>` : ""}</td></tr>`; }).join("");
      sh.querySelector("[data-cond]").value = cfg.cond;
      bind();
    };
    const collect = () => {
      sh.querySelectorAll("[data-kk]").forEach((x) => { (cfg[x.dataset.kg] = cfg[x.dataset.kg] || {})[x.dataset.kk] = x.checked; });
      cfg.base = Number(sh.querySelector("[data-base]").value); cfg.band = { A: Number(sh.querySelector("[data-ba]").value), B: Number(sh.querySelector("[data-bb]").value), C: Number(sh.querySelector("[data-bc]").value) };
      sh.querySelectorAll("[data-wp]").forEach((x) => { cfg.w[Number(x.dataset.wp)].pts = Number(x.value); });
      sh.querySelectorAll("[data-wv]").forEach((x) => { cfg.w[Number(x.dataset.wv)].v = x.value.trim(); });
      cfg.cond = sh.querySelector("[data-cond]").value;
      return cfg;
    };
    let tmr = null, seq = 0;
    const live = () => { clearTimeout(tmr); tmr = setTimeout(async () => { const my = ++seq; const box = sh.querySelector("[data-live]"); if (!box) return;
      try { const j = await send("POST", "/api/mccall/flow/test", { cfg: collect() }); if (my !== seq) return;
        const st = j.steps || [];
        box.className = "fl-live";
        box.innerHTML = `<div><span class="mc-note">当てはまる件数</span> <b class="fl-big">${nf(j.n)}</b><span class="mc-note">件（ICP B 以上まで来た ${nf(j.of)}件のうち）</span></div>
          <div class="mc-note">この設定だと：架けるリスト ${nf((st[1] || {}).n)}件 → ICP B 以上 ${nf((st[2] || {}).n)}件 → アポ獲得条件 ${nf((st[3] || {}).n)}件</div>
          ${j.sample && j.sample.length ? `<div class="fl-smp">${j.sample.map((x) => `<span>${esc(x.company || "（社名なし）")}<em>${x.band ? `ICP ${esc(x.band)}・${x.icp}点` : ""}${x.apo != null ? `・アポ確率 ${x.apo}%` : ""}</em></span>`).join("")}</div>` : ""}`; }
      catch (e) { if (my !== seq) return; box.className = "fl-live ng"; box.innerHTML = `<b>条件が読めません</b><div>${esc(e.message)}</div>`; } }, 450); };
    function bind() {
      sh.querySelectorAll("input,textarea").forEach((x) => x.addEventListener("input", live));
      sh.querySelectorAll("[data-wx]").forEach((b) => b.addEventListener("click", () => { collect(); cfg.w.splice(Number(b.dataset.wx), 1); draw(); live(); }));
    }
    sh.querySelectorAll("[data-addw]").forEach((b) => b.addEventListener("click", () => { collect(); cfg.w.push({ k: b.dataset.addw, v: "", pts: 0 }); draw(); const v = sh.querySelectorAll("[data-wv]"); if (v.length) v[v.length - 1].focus(); }));
    sh.querySelector("[data-def]").addEventListener("click", () => { if (!confirm("はじめの設定（デモの報告の重みと条件）に戻しますか？（保存するまでは変わりません）")) return; cfg = JSON.parse(JSON.stringify(d.def)); draw(); live(); });
    sh.querySelector("[data-save]").addEventListener("click", async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await send("PUT", "/api/mccall/flow/cfg", { cfg: collect() }); F = null; close(); if (done) done(); }
      catch (er) { btn.disabled = false; alert("保存できませんでした：" + er.message); }
    });
    draw(); live();
  }

  // ===== インサイドに配る（管理者） =====
  //   src：{ stage } か { cuts } か { items: [{ l, k }] }。done：配った・取り消したあとに呼ぶ
  //   opt.choose（2026-12-08 福井さん）：選んだメンバーに、同じ件数ずつ配る（最初はだれも選ばない）。直近にかけた会社は配らない。配ったあと今日の分を作り直す
  async function assign(src, done, opt = {}) {
    const choose = !!opt.choose;
    const sh = sheet(`<h3 class="bl-sh-t">${choose ? "メンバーを選んで配る" : "インサイドに配る"}</h3><div data-last></div><div data-body><div class="mc-note">下見しています…（各人の持ちと今日の分を数えています）</div></div>`);
    let how = choose ? "even" : "fill", pick = null, pv = null, tmr = null, busy = false, recentDays = null;   // null＝サーバーの既定（180日・2026-12-09）
    const lastBox = sh.querySelector("[data-last]");
    const showLast = async () => {
      try { const { last } = await api("/api/mccall/flow/assign/last");
        if (!last || last.undone_at || !sheetEl) { lastBox.innerHTML = ""; return; }
        lastBox.innerHTML = `<div class="fl-last"><span>前回の割り振り（${esc(tm(last.at))}・${nf(last.n)}件・${esc(String(last.by_user || "").split("@")[0])}）は取り消せます</span><button type="button" class="mt-btn ghost" data-undo="${last.id}">${I.back}<span style="margin-left:4px">前回の割り振りを取り消す</span></button></div>`;
        lastBox.querySelector("[data-undo]").addEventListener("click", (e) => undo(Number(e.currentTarget.dataset.undo), e.currentTarget));
      } catch { lastBox.innerHTML = ""; }
    };
    const undo = async (id, btn) => {
      if (!confirm("前回の割り振りを取り消しますか？\n配った会社は前の担当（だれの持ちでもない状態）に戻り、今日の100件からも外れます（もうかけた会社の記録は残ります）。取り消しは1回だけです。")) return;
      btn.disabled = true;
      try { const r = await send("POST", "/api/mccall/flow/assign/undo", { id }); alert(`取り消しました（${nf(r.back)}件を前の担当に戻しました）。`); F = null; await showLast(); if (done) done(); preview(); }
      catch (e) { btn.disabled = false; alert("取り消せませんでした：" + e.message); }
    };
    const body = sh.querySelector("[data-body]");
    const view = (x) => (x ? `${nf(x.cats[0])}／${nf(x.cats[1])}／${nf(x.cats[2])}` : "-");
    const apoTxt = (x) => (!x ? "-" : x.ap_n ? `${x.ap_sum.toFixed(1)}件<small>（確率のある ${nf(x.ap_n)}件）</small>` : `${nf(x.n)}件<small>（確率はまだ）</small>`);
    async function preview() {
      if (busy) return; busy = true;
      try { pv = await send("POST", "/api/mccall/flow/assign/preview", { src, how, people: pick, ...(choose ? { choose: true, ...(recentDays != null ? { recentDays } : {}) } : {}) }); }
      catch (e) { busy = false; body.innerHTML = `<div class="fl-err">下見できませんでした：${esc(e.message)}</div>`; return; }
      busy = false; if (!sheetEl) return;
      if (!pick) pick = pv.per.filter((p) => p.ok && p.sel).map((p) => p.email);
      if (choose) recentDays = pv.recentDays;
      const sk = pv.skip || {};
      const skipTxt = [sk.assigned && `ほかの人の持ち ${nf(sk.assigned)}件`, sk.owned && `BALES の所有者がほかの人 ${nf(sk.owned)}件`, sk.notCallable && `架けるリストの外 ${nf(sk.notCallable)}件`,
        sk.full && (pv.cap ? `持ちが${pv.cap}件でいっぱい ${nf(sk.full)}件` : `同じ件数ずつの上限で配れなかった ${nf(sk.full)}件`), sk.recent && `${nf(pv.recentDays)}日以内にかけた ${nf(sk.recent)}件`, sk.missing && `いまの取り込みに無い ${nf(sk.missing)}件`,
        sk.never && `一度もかけていない ${nf(sk.never)}件`,
        sk.icp && `${((pv.rules || []).find((r) => r.k === "icp") || {}).t || "採用人数・従業員数・新卒"}に外れる ${nf(sk.icp)}件`].filter(Boolean);
      const kw = pv.keep && pv.keep.when ? `<p class="mc-note" style="margin-top:4px">検討時期が近いので、${nf(pv.recentDays)}日以内にかけていても配る ${nf(pv.keep.when)}件を入れています</p>` : "";
      body.innerHTML = `${choose ? rulesHtml(pv.rules) : ""}<p class="mc-note">配るもの：<b>${esc(pv.label)}</b>　候補 ${nf(pv.cand)}件のうち、だれの持ちでもない ${nf(pv.free)}件</p>
        <div class="fl-row"><span class="mc-note">配り方</span><div class="ct-seg"><button type="button" data-how="fill" class="${how === "fill" ? "on" : ""}">${pv.cap ? `空きに合わせる（1人${pv.cap}件まで）` : "全部配る"}</button><button type="button" data-how="even" class="${how === "even" ? "on" : ""}">同じ件数ずつ</button></div>
          <span class="mc-note">アポ確率の高い順に、人の順番を折り返しながら1件ずつ配ります（よいリードが1人に偏らない）${choose ? "。同じくらいのアポ確率なら、接続率（リードソース×ホット度）の高い会社を先にします" : ""}</span></div>
        ${choose ? `<div class="fl-row"><label class="mc-note">直近にかけた会社は配らない：<input type="number" min="0" max="${pv.recentMax || 365}" value="${recentDays}" data-recent style="width:64px">日以内（0＝外さない・この回だけ。いつもの日数は条件の「直す」で）</label>
          <span class="mc-note">${pick && pick.length ? `選んだ ${nf(pick.length)}人に配ります` : "<b>下の表の「配る」で、配るメンバーにチェックを入れてください</b>（選んだ人に同じ件数ずつ配ります）"}</span></div>` : ""}
        <div class="ct-tbl" style="margin-top:10px"><table class="fl-at"><thead><tr><th>配る</th><th>名前<br><small>チーム・今日の選び方</small></th><th class="r">足す</th><th class="r">持ち（枠に数える分）<br><small>今 → 配った後${pv.cap ? `（${pv.cap}件まで）` : ""}</small></th>
          <th>今日の100件の内訳<br><small>ナーチャリング・ホット／ウォーム／コールド</small></th><th class="r">見込みアポ<br><small>今日の100件</small></th></tr></thead><tbody>
          ${pv.per.map((p) => p.ok ? `<tr class="${p.sel ? "" : "off"}"><td><input type="checkbox" data-pp="${esc(p.email)}" ${p.sel ? "checked" : ""} aria-label="${esc(p.name)}に配る"></td>
              <td>${esc(p.name)}<br><small>${esc(p.team || "チームなし")}・${esc((p.after || p.before || {}).mode || "バランス")}</small></td><td class="r"><b class="${p.add ? "fl-add" : ""}">${p.add ? `+${nf(p.add)}` : "0"}</b></td>
              <td class="r" title="300件の枠に数える持ち（今日かけられない会社・グループの会社は数えない）${p.before && p.before.all != null ? `。手持ちの全部は ${nf(p.before.all)}件` : ""}">${p.before ? nf(p.before.hold) : "-"}${p.add && p.after ? ` → <b>${nf(p.after.hold)}</b>` : ""}</td>
              <td>${view(p.before)}${p.add ? (p.after && p.after.est ? ' <small>→ 確定のときに作り直します</small>' : ` → <b>${view(p.after)}</b>`) : ""}</td><td class="r">${apoTxt(p.after && p.after.est ? p.before : p.add ? p.after : p.before)}</td></tr>`
            : `<tr class="off"><td><input type="checkbox" disabled aria-label="配れません"></td><td>${esc(p.name)}<br><small>${esc(p.team || "チームなし")}</small></td><td colspan="4" class="mc-note" style="white-space:normal">配れません：${esc(p.why)}</td></tr>`).join("")}</tbody></table></div>
        ${skipTxt.length ? `<p class="mc-note" style="margin-top:6px">配らないもの：${esc(skipTxt.join("・"))}</p>` : ""}${kw}
        <div class="fl-foot"><button type="button" class="mt-btn ghost" data-re>${I.redo}<span style="margin-left:4px">下見し直す</span></button><span style="flex:1"></span>
          <button type="button" class="mt-btn" data-go ${pv.placed ? "" : "disabled"}>${I.ok}<span style="margin-left:4px">確定する（${nf(pv.placed)}件を配る）</span></button></div>
        <p class="mc-note">確定すると、配った人の持ち（kinbot の中の担当）に入り、${choose ? "配った人の今日かけるリストを作り直します（もうかけた会社は残ります）。" : "今日かけるリストにも空きの分を足します。"}配った人には Google Chat で知らせます。BALES の所有者は変えません。直前の1回だけ取り消せます。</p>`;
      body.querySelectorAll("[data-how]").forEach((b) => b.addEventListener("click", () => { if (how === b.dataset.how) return; how = b.dataset.how; preview(); }));
      body.querySelector("[data-recent]")?.addEventListener("change", (e) => { const v = Math.max(0, Math.min(pv.recentMax || 365, parseInt(e.target.value, 10) || 0)); if (v === recentDays) return; recentDays = v; preview(); });
      body.querySelectorAll("[data-pp]").forEach((x) => x.addEventListener("change", () => { const s = new Set(pick); if (x.checked) s.add(x.dataset.pp); else s.delete(x.dataset.pp); pick = [...s];
        clearTimeout(tmr); tmr = setTimeout(() => { if (!pick.length) { body.querySelector("[data-go]").disabled = true; return; } preview(); }, 400); }));
      body.querySelector("[data-re]").addEventListener("click", () => preview());
      body.querySelector("[data-go]").addEventListener("click", async (e) => {
        const btn = e.currentTarget; if (!pv || !pv.placed) return;
        if (!confirm(`${nf(pv.placed)}件を配りますか？（直前の1回だけ取り消せます）`)) return;
        btn.disabled = true; btn.lastElementChild.textContent = "配っています…";
        try { const r = await send("POST", "/api/mccall/flow/assign/run", { token: pv.token });
          const sent = Object.values(r.notified || {}).filter((v) => v === "ok").length;
          body.innerHTML = `<div class="fl-done"><b>${nf(r.n)}件を配りました</b>${r.gone ? `<div class="mc-note">下見のあとにほかで割り振られた ${nf(r.gone)}件は配っていません。</div>` : ""}
            <div class="mc-note">${(r.per || []).map((x) => `${esc(x.to)} ${nf(x.n)}件${x.todayN != null ? `（今日の分 ${nf(x.todayN)}件に作り直し）` : x.today ? `（今日の分に ${nf(x.today)}件）` : ""}`).join("・")}</div>
            <div class="mc-note">Google Chat で知らせた人：${nf(sent)}人${sent < (r.per || []).length ? "（届かなかった人には口頭で伝えてください）" : ""}</div></div>`;
          F = null; await showLast(); if (done) done(); }
        catch (er) { btn.disabled = false; btn.lastElementChild.textContent = `確定する（${nf(pv.placed)}件を配る）`; alert("配れませんでした：" + er.message); }
      });
    }
    showLast(); preview();
  }

  // ===== グループを今日かけるリストに入れる（管理者・2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る」） =====
  //   2026-12-02 福井さん「配られるリードが少なすぎる。すでに設定されている今日かけるリストを上書きする形ですべて配って」：
  //   所有者が選んだ人の会社はその人へ。それ以外（所有者なし・所有者が選んだ人にいない）は全部、選んだ人に同じ件数ずつ（持ちの300件の空きは見ない）。
  //   今日の分はグループの会社で上書き（件数の上限なし）。同じグループを止めずに入れ直すと、前の分を止めて置きかえる（server/mcflow.js・db.js mcTodayHold）
  async function push(gid, done) {
    const sh = sheet(`<h3 class="bl-sh-t">今日かけるリストに入れる（上書き）</h3><div data-body><div class="mc-note">下見しています…（グループの会社の所有者を数えています）</div></div>`);
    let pick = null, pv = null, tmr = null, busy = false;
    const body = sh.querySelector("[data-body]");
    async function preview() {
      if (busy) return; busy = true;
      try { pv = await send("POST", "/api/mccall/flow/push/preview", { group: gid, people: pick }); }
      catch (e) { busy = false; body.innerHTML = `<div class="fl-err">下見できませんでした：${esc(e.message)}</div>`; return; }
      busy = false; if (!sheetEl) return;
      if (!pick) pick = pv.per.filter((p) => p.ok && p.sel).map((p) => p.email);
      const sk = pv.skip || {};
      const skipTxt = [sk.notCallable && `架けるリストの外（お断り・アポ獲得など）${nf(sk.notCallable)}件`, sk.missing && `いまの取り込みに無い ${nf(sk.missing)}件`].filter(Boolean);
      const goTxt = `確定する（${nf(pv.placed)}件を入れる）`;
      body.innerHTML = `<p class="mc-note">入れるもの：<b>${esc(pv.name || pv.label)}</b>　候補 ${nf(pv.cand)}件のうち <b>${nf(pv.placed)}件</b>を入れます（所有者が選んだ人の会社 ${nf(pv.own)}件・配る会社 ${nf(pv.give)}件）</p>
        ${pv.live ? `<div class="fl-last"><span>このグループはいま今日かけるリストに入れています（${esc(tm(pv.live.at))}・${nf(pv.live.n)}件）。確定すると、その分を止めてこちらで入れ直します。</span></div>` : ""}
        <div class="fl-rule">
          <div><b>今日の分</b><span>グループの会社で上書きします（件数の上限なし・アポ確率の高い順）。グループが100件に満たない人だけ、残りをいつもの選び方で100件まで埋めます</span></div>
          <div><b>配り方</b><span>所有者が選んだ人の会社はその人へ。それ以外（所有者がいない・所有者が選んだ人の中にいない）は全部、選んだ人に同じ件数ずつ配ります。持ちの300件の空きは見ません（グループの会社は300件の枠の外）</span></div>
          <div><b>いつまで</b><span>グループの会社をかけ終わるまで毎朝つづきます（1回かけた会社は終わり）。グループのカードの「止める」でいつでも止められます</span></div></div>
        ${pv.reown ? `<p class="mc-note">所有者がほかの人の会社 ${nf(pv.reown)}件も配ります（kinbot の担当を付け替え・BALES の所有者は変えません）：${esc((pv.others || []).map((o) => `${o.who} ${nf(o.n)}件`).join("・"))}</p>` : ""}
        <div class="ct-tbl" style="margin-top:10px"><table class="fl-at"><thead><tr><th>入れる</th><th>名前<br><small>チーム</small></th><th class="r">所有者の<br>会社</th><th class="r">配る</th><th class="r">今日の分に<br><small>入るグループの会社</small></th></tr></thead><tbody>
          ${pv.per.map((p) => p.ok ? `<tr class="${p.sel ? "" : "off"}"><td><input type="checkbox" data-pp="${esc(p.email)}" ${p.sel ? "checked" : ""} aria-label="${esc(p.name)}に入れる"></td>
              <td>${esc(p.name)}<br><small>${esc(p.team || "チームなし")}</small></td>
              <td class="r">${nf(p.own)}</td><td class="r"><b class="${p.add ? "fl-add" : ""}">${p.add ? `+${nf(p.add)}` : "0"}</b></td><td class="r"><b>${p.total ? `${nf(p.total)}件` : "-"}</b></td></tr>`
            : `<tr class="off"><td><input type="checkbox" disabled aria-label="入れられません"></td><td>${esc(p.name)}<br><small>${esc(p.team || "チームなし")}</small></td><td colspan="3" class="mc-note" style="white-space:normal">入れられません：${esc(p.why)}</td></tr>`).join("")}</tbody></table></div>
        ${skipTxt.length ? `<p class="mc-note" style="margin-top:6px">入れないもの：${esc(skipTxt.join("・"))}</p>` : ""}
        <div class="fl-foot"><button type="button" class="mt-btn ghost" data-re>${I.redo}<span style="margin-left:4px">下見し直す</span></button><span style="flex:1"></span>
          <button type="button" class="mt-btn" data-go ${pv.placed ? "" : "disabled"}>${I.today}<span style="margin-left:4px">${goTxt}</span></button></div>
        <p class="mc-note">確定すると、今日の分をもう作ってある人はその場で作り直します（もうかけた会社は今日の分に残ります）。入れた人と、担当を付け替えた前の人には Google Chat で知らせます。</p>`;
      body.querySelectorAll("[data-pp]").forEach((x) => x.addEventListener("change", () => { const s = new Set(pick); if (x.checked) s.add(x.dataset.pp); else s.delete(x.dataset.pp); pick = [...s];
        clearTimeout(tmr); tmr = setTimeout(() => { if (!pick.length) { body.querySelector("[data-go]").disabled = true; return; } preview(); }, 400); }));
      body.querySelector("[data-re]").addEventListener("click", () => preview());
      body.querySelector("[data-go]").addEventListener("click", async (e) => {
        const btn = e.currentTarget; if (!pv || !pv.placed) return;
        if (!confirm(`グループ「${pv.name}」の ${nf(pv.placed)}件を、今日かけるリストに上書きで入れますか？\n選んだ人の今日の分はグループの会社が先になります${pv.reown ? `（所有者がほかの人の会社 ${nf(pv.reown)}件も付け替えて配ります）` : ""}。かけ終わるまで毎朝つづきます（カードの「止める」で止められます）。`)) return;
        btn.disabled = true; btn.lastElementChild.textContent = "入れています…";
        try { const r = await send("POST", "/api/mccall/flow/push/run", { token: pv.token });
          //   今日の分の作り直しと Chat の知らせは裏で1人ずつ（1人15秒ほど）。途中で切れても、本人が「かける」を開くと作り直す（2026-12-02）
          body.innerHTML = `<div class="fl-done"><b>${nf(r.n)}件を今日かけるリストに入れました（上書き）</b>${r.gone ? `<div class="mc-note">下見のあとにほかで担当が変わった ${nf(r.gone)}件は入れていません。</div>` : ""}
            <div class="mc-note">${(r.per || []).map((x) => `${esc(x.member)} ${nf(x.own + x.give)}件（配った ${nf(x.give)}件）`).join("<br>")}</div>
            ${(r.moved || []).length ? `<div class="mc-note">担当を付け替えた前の人：${esc(r.moved.map((m) => `${m.who} ${nf(m.n)}件`).join("・"))}</div>` : ""}
            <div class="mc-note">各人の今日の分は、いま裏で1人ずつ作り直し、終わった人から Google Chat で知らせます（1人15秒ほど）。もう一度押す必要はありません。途中で止まっても、本人が「かける」を開いたときに作り直します。</div></div>`;
          F = null; if (done) done(); }
        catch (er) { btn.disabled = false; btn.lastElementChild.textContent = goTxt; alert("入れられませんでした：" + er.message); }
      });
    }
    preview();
  }
  window.mcFlow = { bar, assign, push, openCfg, rules };
})();
