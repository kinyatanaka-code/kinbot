// MOCHICALL：記録を後から直す・CSV で項目をまとめて直す・リストの整理（2026-12-01 福井さん 第4段 Item 22）
//   サーバーは server/mcedit.js・mcbulkfix.js・mctidy.js。画面はこの1つにまとめ、ほかの画面からは window.mcFix で呼ぶ：
//     mcFix.editLog(記録の番号, { onDone })……レポートの架電の一覧・架電画面の「これまで」から
//     mcFix.wireHome(置き場所)……リスト管理のホームに「CSV でまとめて直す」「リストの整理」のボタンを出す（管理者だけ）
//   見た目はこのファイルの中で完結させる（ほかの画面の CSS を変えると、そちらの見た目がずれるため）
(function () {
  "use strict";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (u, o = {}) => {
    const r = await fetch(u, { credentials: "include", headers: { "content-type": "application/json" }, ...o });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `うまくいきませんでした（${r.status}）`), { status: r.status, data: j });
    return j;
  };
  const post = (u, b) => api(u, { method: "POST", body: JSON.stringify(b || {}) });
  const WD = "日月火水木金土";
  const dt = (d) => { if (!d) return ""; const x = new Date(d); if (isNaN(x)) return ""; return `${x.getMonth() + 1}/${x.getDate()}（${WD[x.getDay()]}）${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  const p2 = (n) => String(n).padStart(2, "0");
  // 日時の入力欄（datetime-local）の形に。画面を見ている人の時計（日本時間）で出す
  const toLocal = (d) => { if (!d) return ""; const x = new Date(d); if (isNaN(x)) return ""; return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}T${p2(x.getHours())}:${p2(x.getMinutes())}`; };
  const fromLocal = (s) => { if (!s) return ""; const x = new Date(s); return isNaN(x) ? "" : x.toISOString(); };
  const num = (n) => Number(n || 0).toLocaleString();

  // ---- アイコン（kinbot の緑・丸みのある線）----
  const svg = (p, w = 14) => `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const ICO = {
    pen: svg('<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="m13.5 7.5 3 3"/>'),
    csv: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>'),
    tidy: svg('<rect x="3" y="4" width="18" height="5" rx="2"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>'),
    back: svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
    ok: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.8"/>'),
    warn: svg('<path d="M12 3 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.1"/>'),
  };

  // ---- 見た目 ----
  const CSS = `
.mfx-bg{position:fixed;inset:0;z-index:90;background:rgba(18,41,44,.38);display:flex;align-items:flex-start;justify-content:center;padding:28px 14px;overflow:auto;}
.mfx{background:#fff;border-radius:16px;width:min(760px,100%);padding:18px 20px 16px;color:#12292C;font-size:13.5px;line-height:1.6;box-shadow:0 12px 40px rgba(13,91,71,.18);}
.mfx.wide{width:min(980px,100%);}
.mfx h2{margin:0 0 2px;font-size:17px;display:flex;align-items:center;gap:8px;color:#0d5b47;}
.mfx h3{margin:16px 0 6px;font-size:13.5px;color:#0d5b47;}
.mfx-sub{color:#5C7377;font-size:12.5px;margin:0 0 10px;}
.mfx-x{float:right;border:0;background:#EEF6F3;color:#0d5b47;width:30px;height:30px;border-radius:99px;font-size:17px;cursor:pointer;line-height:1;}
.mfx label{display:block;font-size:12px;font-weight:800;color:#35555A;margin:10px 0 3px;}
.mfx input[type=text],.mfx input[type=number],.mfx input[type=datetime-local],.mfx select,.mfx textarea{width:100%;box-sizing:border-box;border:1px solid #CFE3DC;border-radius:10px;padding:7px 10px;font:inherit;font-size:13.5px;background:#fff;color:#12292C;}
.mfx textarea{min-height:76px;resize:vertical;}
.mfx input:disabled,.mfx select:disabled{background:#F1F5F4;color:#7A8F92;}
.mfx-row{display:flex;gap:10px;flex-wrap:wrap;} .mfx-row > div{flex:1 1 220px;min-width:0;}
.mfx-btns{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap;align-items:center;}
.mfx-btn{display:inline-flex;align-items:center;gap:6px;height:36px;border-radius:10px;padding:0 15px;font:inherit;font-size:13px;font-weight:800;cursor:pointer;border:1px solid #CFE3DC;background:#fff;color:#0d5b47;text-decoration:none;}
.mfx-btn.pri{background:#0d5b47;border-color:#0d5b47;color:#fff;} .mfx-btn.warn{background:#fff;border-color:#E3B9A6;color:#B4441F;}
.mfx-btn.sm{height:28px;padding:0 10px;font-size:12px;border-radius:8px;} .mfx-btn:disabled{opacity:.5;cursor:default;}
.mfx-note{color:#5C7377;font-size:12.5px;margin:6px 0;} .mfx-err{color:#B4441F;font-size:12.5px;font-weight:700;margin:8px 0 0;}
.mfx-box{border:1px solid #DCEBE5;border-radius:12px;padding:10px 12px;margin:8px 0;background:#FAFDFC;}
.mfx-box.ok{border-color:#9FDBC3;background:#F1FBF6;} .mfx-box.ng{border-color:#EBC7B8;background:#FFF7F3;}
.mfx-kpis{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;} .mfx-kpis > div{flex:1 1 110px;border:1px solid #DCEBE5;border-radius:12px;padding:8px 10px;background:#fff;}
.mfx-kpis small{display:block;color:#5C7377;font-size:11.5px;} .mfx-kpis b{font-size:19px;color:#0d5b47;} .mfx-kpis .ng b{color:#B4441F;}
.mfx-tbl{width:100%;border-collapse:collapse;font-size:12.5px;} .mfx-tbl th{text-align:left;color:#5C7377;font-weight:700;border-bottom:1px solid #DCEBE5;padding:5px 6px;white-space:nowrap;}
.mfx-tbl td{border-bottom:1px solid #EEF4F1;padding:5px 6px;vertical-align:top;word-break:break-word;}
.mfx-scroll{max-height:300px;overflow:auto;border:1px solid #DCEBE5;border-radius:12px;}
.mfx-old{color:#7A8F92;text-decoration:line-through;} .mfx-new{color:#0d5b47;font-weight:800;}
.mfx-tag{display:inline-block;border-radius:99px;padding:1px 8px;font-size:11px;font-weight:800;background:#E3F5EE;color:#0d5b47;margin-left:4px;white-space:nowrap;}
.mfx-tag.h{background:#FFF0D9;color:#8A5300;} .mfx-tag.c{background:#FDE7DF;color:#B4441F;} .mfx-tag.g{background:#EEF1F1;color:#5C7377;}
.mfx-hist{margin:0;padding:0;list-style:none;} .mfx-hist li{border-top:1px dashed #DCEBE5;padding:6px 0;font-size:12.5px;}
.mfx details{border:1px solid #DCEBE5;border-radius:12px;padding:6px 12px;margin-top:10px;} .mfx summary{cursor:pointer;font-weight:800;color:#0d5b47;font-size:13px;}
.mfx-card{border:1px solid #DCEBE5;border-radius:12px;padding:10px 12px;margin:8px 0;background:#fff;}
.mfx-card b{font-size:14px;} .mfx-card .acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px;} .mfx-card select{width:auto;max-width:260px;height:28px;padding:0 8px;font-size:12px;}
.mfx-home{display:inline-flex;gap:6px;margin-right:6px;}
.mfx-edit-b{display:inline-flex;align-items:center;gap:4px;height:26px;border:1px solid #CFE3DC;border-radius:99px;background:#fff;padding:0 10px;font:inherit;font-size:12px;font-weight:700;color:#0d5b47;cursor:pointer;}
.mfx-edited{display:inline-block;border-radius:99px;padding:0 7px;font-size:11px;font-weight:800;background:#FFF0D9;color:#8A5300;}`;
  function css() { if (document.getElementById("mfxCss")) return; const s = document.createElement("style"); s.id = "mfxCss"; s.textContent = CSS; document.head.appendChild(s); }

  // 窓を開く。外側を押す・×・Esc で閉じる（書いている途中の誤操作を減らすため、外側は入力のない窓だけ）
  function modal(html, { wide = false, outside = true } = {}) {
    css();
    const bg = document.createElement("div"); bg.className = "mfx-bg"; bg.setAttribute("role", "dialog"); bg.setAttribute("aria-modal", "true");
    bg.innerHTML = `<div class="mfx${wide ? " wide" : ""}"><button type="button" class="mfx-x" aria-label="閉じる">×</button>${html}</div>`;
    const close = () => { bg.remove(); document.removeEventListener("keydown", onKey, true); };
    const onKey = (e) => { if (e.key === "Escape" && document.body.lastElementChild === bg) { e.stopPropagation(); close(); } };
    bg.querySelector(".mfx-x").addEventListener("click", close);
    if (outside) bg.addEventListener("mousedown", (e) => { if (e.target === bg) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(bg);
    return { el: bg.querySelector(".mfx"), close, $: (s) => bg.querySelector(s), $$: (s) => [...bg.querySelectorAll(s)] };
  }
  // 画面の中の確認（ブラウザの confirm は使わない）
  function ask(title, bodyHtml, okLabel, { warn = false } = {}) {
    return new Promise((resolve) => {
      const m = modal(`<h2>${esc(title)}</h2><div>${bodyHtml}</div><div class="mfx-btns"><button type="button" class="mfx-btn" data-no>やめる</button><button type="button" class="mfx-btn ${warn ? "warn" : "pri"}" data-yes>${esc(okLabel)}</button></div>`, { outside: false });
      const done = (v) => { m.close(); resolve(v); };
      m.$("[data-no]").addEventListener("click", () => done(false)); m.$("[data-yes]").addEventListener("click", () => done(true)); m.$(".mfx-x").addEventListener("click", () => resolve(false));
      setTimeout(() => m.$("[data-yes]").focus(), 0);
    });
  }
  let _meta = null;
  const meta = async () => (_meta || (_meta = api("/api/mccall/meta").catch((e) => { _meta = null; throw e; })));

  // ====================== 1. 記録を後から直す ======================
  const MONTHS = [...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "未定"];
  async function editLog(logId, { onDone } = {}) {
    const m = modal(`<h2>${ICO.pen}記録を直す</h2><p class="mfx-sub">読み込んでいます…</p>`, { outside: false });
    let j, mt;
    try { [j, mt] = await Promise.all([api(`/api/mccall/logs/${logId}/edit`), meta()]); }
    catch (e) { m.el.querySelector(".mfx-sub").innerHTML = `<span class="mfx-err">${esc(e.message)}</span>`; return; }
    const g = j.log; const REACH = mt.reach || {}; const items = (mt.hearItems || []).filter((x) => x.type !== "need");
    const resultOpts = Object.entries(REACH).map(([rk, r]) => `<optgroup label="${esc(r.label)}">${Object.entries(r.outcomes).map(([ok, ol]) => `<option value="${rk}|${ok}" ${g.reach === rk && g.outcome === ok ? "selected" : ""}>${esc(ol)}</option>`).join("")}</optgroup>`).join("");
    const hearField = (it) => {
      const v = g.hearing[it.k]; const id = `mfxH_${it.k}`; const lab = `${it.no || ""}${it.label}`;
      if (it.type === "choice" || it.type === "month") { const opts = it.type === "month" ? MONTHS : it.opts || [];
        return `<div><label for="${id}">${esc(lab)}</label><select id="${id}" data-h="${it.k}"><option value="">（なし）</option>${opts.map((o) => `<option ${String(v ?? "") === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></div>`; }
      if (it.type === "long") return `<div style="flex-basis:100%"><label for="${id}">${esc(lab)}</label><textarea id="${id}" data-h="${it.k}">${esc(v ?? "")}</textarea></div>`;
      return `<div><label for="${id}">${esc(lab)}</label><input type="${it.type === "num" ? "number" : "text"}" id="${id}" data-h="${it.k}" value="${esc(v ?? "")}" ${it.type === "num" ? 'min="0"' : ""}></div>`;
    };
    m.el.innerHTML = `<button type="button" class="mfx-x" aria-label="閉じる">×</button><h2>${ICO.pen}記録を直す</h2>
      <p class="mfx-sub">${esc(j.company || "（会社名なし）")}　${esc(dt(g.at))} にかけた記録（${esc(g.caller)}）${g.edited ? `<span class="mfx-tag h">${g.edited}回直した</span>` : ""}<br>かけた日時は変えません。直すと、SF の活動・アポの予定・レポートの数にも反映します。</p>
      ${g.sfErr ? `<div class="mfx-box ng">${ICO.warn} 前に直したとき、SF の活動に書けていません（${esc(g.sfErr)}）。<button type="button" class="mfx-btn sm" data-sfretry>SF に書き直す</button></div>` : ""}
      ${j.lockResult ? `<p class="mfx-note">${esc(j.lockResult)}</p>` : ""}
      <div class="mfx-row"><div><label for="mfxRes">結果</label><select id="mfxRes" ${j.lockResult ? "disabled" : ""}>${resultOpts}</select></div>
        <div id="mfxReasonBox"><label for="mfxReason">理由</label><select id="mfxReason"></select></div></div>
      <div class="mfx-row"><div><label for="mfxNext">次にかける日時</label><input type="datetime-local" id="mfxNext" step="900" value="${toLocal(g.nextAt)}"><div class="mfx-note" id="mfxNextNote"></div></div>
        <div id="mfxApoBox"><label for="mfxApo">アポの日時</label><input type="datetime-local" id="mfxApo" step="900" value="${toLocal(g.apoAt)}"></div></div>
      <label for="mfxMemo">メモ</label><textarea id="mfxMemo">${esc(g.memo)}</textarea>
      <details id="mfxHear"><summary>ヒアリング（担当者と話せた記録だけ）</summary>
        <div class="mfx-row"><div style="flex-basis:100%"><label for="mfxH_need">⑥採用対象・⑦課題感（「困りごと：〜／ほしい人：〜」の形）</label><input type="text" id="mfxH_need" data-h="need" value="${esc(g.hearing.need ?? "")}"></div>${items.map(hearField).join("")}</div>
        <p class="mfx-note">空にした項目は、この記録から消します。</p></details>
      ${j.launched ? `<p class="mfx-note">${ICO.warn} このアポは SF の商談をもう立ち上げてあります。アポでない結果に直しても、SF の商談は戻りません（SF で失注にするか消してください）。</p>` : ""}
      <p class="mfx-err" id="mfxErr" hidden></p>
      <div class="mfx-btns"><button type="button" class="mfx-btn" data-x2>やめる</button><button type="button" class="mfx-btn pri" id="mfxSave">${ICO.ok}直す</button></div>
      <h3>直した履歴</h3>${(j.history || []).length ? `<ul class="mfx-hist">${j.history.map((h) => `<li><b>${esc(dt(h.at))}　${esc(h.by)}</b><br>${(h.changes || []).map((c) => `${esc(c.label)}：<span class="mfx-old">${esc(c.old)}</span> → <span class="mfx-new">${esc(c.new)}</span>`).join("<br>")}</li>`).join("")}</ul>` : '<p class="mfx-note">まだ直していません。</p>'}`;
    const $ = (id) => m.el.querySelector(`#${id}`);
    m.el.querySelector(".mfx-x").addEventListener("click", m.close); m.el.querySelector("[data-x2]").addEventListener("click", m.close);
    let nextDirty = false;
    $("mfxNext").addEventListener("input", () => { nextDirty = true; sync(); });
    const cur = () => { const [reach, outcome] = $("mfxRes").value.split("|"); return { reach, outcome }; };
    function sync() {
      const { reach, outcome } = cur(); const changed = reach !== g.reach || outcome !== g.outcome;
      const rs = outcome === "reject" ? mt.rejectReasons || [] : outcome === "blocked" ? mt.gateReasons || [] : null;
      $("mfxReasonBox").hidden = !rs;
      if (rs) { const keep = $("mfxReason").value || g.reason; const list = keep && !rs.includes(keep) ? [keep, ...rs] : rs;
        $("mfxReason").innerHTML = `<option value="">${outcome === "reject" ? "（選んでください）" : "（なし）"}</option>${list.map((x) => `<option ${x === keep ? "selected" : ""}>${esc(x)}</option>`).join("")}`; }
      $("mfxApoBox").hidden = outcome !== "apo";
      $("mfxHear").hidden = reach !== "person";
      $("mfxNextNote").textContent = changed && !nextDirty ? "結果を変えたので、このままなら決まりどおりに選び直します（自分で決めるときは日時を入れてください）" : "空にすると「なし」になります";
    }
    $("mfxRes").addEventListener("change", sync); sync();
    const rt = m.el.querySelector("[data-sfretry]");
    if (rt) rt.addEventListener("click", async () => { rt.disabled = true; try { const r = await post(`/api/mccall/logs/${logId}/edit/sf-retry`); rt.closest(".mfx-box").className = `mfx-box ${r.ok ? "ok" : "ng"}`; rt.closest(".mfx-box").textContent = r.sf || (r.ok ? "SF に書き直しました" : r.sfErr); } catch (e) { rt.disabled = false; rt.closest(".mfx-box").append(` ${e.message}`); } });
    $("mfxSave").addEventListener("click", async () => {
      const { reach, outcome } = cur(); const body = {}; const err = $("mfxErr"); err.hidden = true;
      const changed = reach !== g.reach || outcome !== g.outcome;
      if (changed) { body.reach = reach; body.outcome = outcome; }
      if (!$("mfxReasonBox").hidden && ($("mfxReason").value !== g.reason || changed)) body.reason = $("mfxReason").value;
      if ($("mfxMemo").value.trim() !== String(g.memo || "").trim()) body.memo = $("mfxMemo").value;
      if (nextDirty && $("mfxNext").value !== toLocal(g.nextAt)) body.nextAt = fromLocal($("mfxNext").value);
      if (outcome === "apo" && $("mfxApo").value !== toLocal(g.apoAt)) body.apoAt = fromLocal($("mfxApo").value);
      if (reach === "person") { const h = {}; m.el.querySelectorAll("[data-h]").forEach((el) => { const k = el.dataset.h; const v = String(el.value ?? "").trim(); if (v !== String(g.hearing[k] ?? "").trim()) h[k] = v; }); if (Object.keys(h).length) body.hearing = h; }
      if (!Object.keys(body).length) { err.textContent = "変わったところがありません"; err.hidden = false; return; }
      const b = $("mfxSave"); b.disabled = true; b.textContent = "直しています…";
      try {
        const r = await post(`/api/mccall/logs/${logId}/edit`, body);
        m.el.innerHTML = `<button type="button" class="mfx-x" aria-label="閉じる">×</button><h2>${ICO.ok}直しました</h2>
          <div class="mfx-box ok">${(r.changes || []).map((c) => `${esc(c.label)}：<span class="mfx-old">${esc(c.old)}</span> → <span class="mfx-new">${esc(c.new)}</span>`).join("<br>")}</div>
          ${[r.leadNote, ...(r.notes || []), r.sf].filter(Boolean).map((t) => `<p class="mfx-note">${esc(t)}</p>`).join("")}
          <div class="mfx-btns"><button type="button" class="mfx-btn pri" data-x2>閉じる</button></div>`;
        m.el.querySelector(".mfx-x").addEventListener("click", m.close); m.el.querySelector("[data-x2]").addEventListener("click", m.close);
        if (typeof onDone === "function") try { onDone(r); } catch {}
      } catch (e) { b.disabled = false; b.innerHTML = `${ICO.ok}直す`; err.textContent = e.message; err.hidden = false; }
    });
  }

  // ====================== 2. CSV で項目をまとめて直す ======================
  const STATE = { preview: "下見", applying: "確定しています…", applied: "確定済み", undoing: "取り消しています…", undone: "取り消し済み" };
  // 表計算ソフトの CSV は Shift_JIS のことが多いので、UTF-8 で読めなければ Shift_JIS で読む
  async function readCsv(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return new TextDecoder("shift_jis").decode(buf); }
  }
  async function openBulk() {
    const m = modal(`<h2>${ICO.csv}CSV で項目をまとめて直す</h2><div data-body><p class="mfx-sub">読み込んでいます…</p></div>`, { wide: true, outside: false });
    const body = m.$("[data-body]"); let info, lists;
    try { [info, lists] = await Promise.all([api("/api/mccall/bulkfix"), api("/api/mccall/lists?stock=1").catch(() => ({ items: [] }))]); }
    catch (e) { body.innerHTML = `<p class="mfx-err">${esc(e.message)}</p>`; return; }
    const runRow = (r) => { const s = r.summary || {}, x = r.result || {}; const u = x.undo;
      return `<tr><td>${esc(dt(r.appliedAt || r.at))}</td><td>${esc(r.by)}</td><td>${esc(r.file || "")}</td><td>${esc(STATE[r.state] || r.state)}</td>
        <td>${num(x.done)}社・${num(x.cells)}か所${x.stale ? `／古い下見で飛ばした ${num(x.stale)}` : ""}${x.human ? `／人の値で飛ばした ${num(x.human)}` : ""}${x.failed ? `／失敗 ${num(x.failed)}` : ""}${u ? `<br>取り消し：戻した ${num(u.back)}社・残した ${num(u.kept)}社` : ""}<span class="mfx-note">（下見 ${num(s.leads)}社）</span></td>
        <td>${r.state === "applied" ? `<button type="button" class="mfx-btn sm warn" data-undo="${r.id}">${ICO.back}取り消す</button>` : ""}</td></tr>`; };
    function home() {
      body.innerHTML = `<p class="mfx-sub">今の値を CSV で書き出し、表計算ソフトで直して読ませます。読ませるとまず「下見」が出て、確定するまで何も変わりません。</p>
        <div class="mfx-box"><b>① 今の値を書き出す</b>
          <div class="mfx-row" style="align-items:flex-end;margin-top:4px"><div><label for="mfxBList">リスト</label><select id="mfxBList"><option value="">すべてのリスト（${num(info.max)}件まで）</option>${(lists.items || []).map((l) => `<option value="${l.id}">${esc(l.name)}（${num(l.total)}社）</option>`).join("")}</select></div>
          <div style="flex:0 0 auto"><label style="font-weight:600"><input type="checkbox" id="mfxBOpen" checked> 終わっていない会社だけ</label></div>
          <div style="flex:0 0 auto"><button type="button" class="mfx-btn" id="mfxBExp">${ICO.csv}書き出す</button></div></div><p class="mfx-note" id="mfxBExpNote"></p></div>
        <div class="mfx-box"><b>② 直した CSV を読ませて下見する</b>
          <p class="mfx-note">直せる列：${info.fields.map((f) => esc(f.label)).join("・")}。「ID」（か「SFリードID」）の列でリードを決めます。<br>
          <b>空のマスは変えません。</b>消したいマスには <b>${esc(info.clear)}</b> と書きます。要らない列は消して構いません（残した列だけ見ます）。1回 ${num(info.max)} 行まで。</p>
          <input type="file" id="mfxBFile" accept=".csv,text/csv"><p class="mfx-err" id="mfxBErr" hidden></p></div>
        <h3>これまでの確定（新しい順）</h3>${(info.runs || []).length ? `<div class="mfx-scroll"><table class="mfx-tbl"><thead><tr><th>日時</th><th>人</th><th>ファイル</th><th>状態</th><th>結果</th><th></th></tr></thead><tbody>${info.runs.map(runRow).join("")}</tbody></table></div>` : '<p class="mfx-note">まだありません。</p>'}`;
      m.$("#mfxBExp").addEventListener("click", async () => {
        const b = m.$("#mfxBExp"); b.disabled = true; const note = m.$("#mfxBExpNote"); note.textContent = "書き出しています…";
        try {
          const r = await fetch(`/api/mccall/bulkfix/export?${new URLSearchParams({ list: m.$("#mfxBList").value, open: m.$("#mfxBOpen").checked ? "1" : "" })}`, { credentials: "include" });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `書き出せませんでした（${r.status}）`);
          const total = +r.headers.get("X-Total") || 0, n = +r.headers.get("X-Rows") || 0;
          const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = `mochicall-leads-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          note.textContent = total > n ? `${num(total)}件のうち、先頭の ${num(n)}件を書き出しました。リストを選んで分けてください。` : `${num(n)}件を書き出しました。`;
        } catch (e) { note.textContent = e.message; }
        b.disabled = false;
      });
      m.$("#mfxBFile").addEventListener("change", async (ev) => {
        const f = ev.target.files[0]; if (!f) return; const err = m.$("#mfxBErr"); err.hidden = true;
        try { body.insertAdjacentHTML("beforeend", '<p class="mfx-note" data-wait>下見を作っています…</p>'); preview(await post("/api/mccall/bulkfix/preview", { csv: await readCsv(f), name: f.name })); }
        catch (e) { const w = body.querySelector("[data-wait]"); if (w) w.remove(); err.textContent = e.message; err.hidden = false; ev.target.value = ""; }
      });
      m.$$("[data-undo]").forEach((b) => b.addEventListener("click", () => undo(+b.dataset.undo)));
    }
    function preview(pv) {
      const s = pv.summary; const by = Object.entries(s.by || {});
      body.innerHTML = `<p class="mfx-sub">まだ何も変えていません。中身を確かめてから確定してください（確定は1回だけ・あとで1回だけ取り消せます）。</p>
        <div class="mfx-kpis"><div><small>CSV の行</small><b>${num(s.rows)}</b></div><div><small>直す会社</small><b>${num(s.leads)}</b></div><div><small>直すか所</small><b>${num(s.cells)}</b></div>
          <div><small>今と同じ（変えない）</small><b>${num(s.same)}</b></div><div class="${s.err ? "ng" : ""}"><small>直せない</small><b>${num(s.err)}</b></div></div>
        ${by.length ? `<p class="mfx-note">項目ごと：${by.map(([l, n]) => `${esc(l)} ${num(n)}`).join("・")}${s.sf ? `　／　SF にも書く会社：${num(s.sf)}（今の決まりどおり。リードソース・担当などは SF に書きません）` : ""}</p>` : ""}
        ${(s.unknown || []).length ? `<p class="mfx-note">${ICO.warn} 読まない列（直せる項目ではありません）：${s.unknown.map(esc).join("・")}</p>` : ""}
        ${s.human ? `<div class="mfx-box ng"><label style="margin:0;font-size:13px"><input type="checkbox" id="mfxBHuman"> 人が入れた値 <b>${num(s.human)}か所</b>も書き換える${s.clear ? `（うち消す ${num(s.clear)}か所）` : ""}</label>
          <p class="mfx-note" style="margin:2px 0 0">架電で聞いた値・埋める作業で入れた値・人が付けた担当です。チェックを入れなければ、その分は飛ばして残します。下の一覧の<span class="mfx-tag h">人の値</span>が対象です。</p></div>` : s.clear ? `<div class="mfx-box ng">消すか所：<b>${num(s.clear)}</b></div>` : ""}
        ${(s.errors || []).length ? `<h3>直せない行（${num(s.err)}）</h3><div class="mfx-scroll"><table class="mfx-tbl"><thead><tr><th>行</th><th>会社</th><th>理由</th></tr></thead><tbody>${s.errors.map((e) => `<tr><td>${e.line}</td><td>${esc(e.company)}</td><td>${esc(e.why)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        <h3>何をどう変えるか${pv.sample.length < s.leads ? `（先頭の ${num(pv.sample.length)}社）` : ""}</h3>
        ${pv.sample.length ? `<div class="mfx-scroll"><table class="mfx-tbl"><thead><tr><th>行</th><th>会社</th><th>項目</th><th>今</th><th>直したあと</th></tr></thead><tbody>${pv.sample.map((x) => x.changes.map((c, i) => `<tr>${i ? "" : `<td rowspan="${x.changes.length}">${x.line}</td><td rowspan="${x.changes.length}">${esc(x.company)}</td>`}<td>${esc(c.label)}${c.human ? '<span class="mfx-tag h">人の値</span>' : ""}${c.clear ? '<span class="mfx-tag c">消す</span>' : ""}</td><td class="mfx-old">${esc(c.old || "（なし）")}</td><td class="mfx-new">${esc(c.new)}</td></tr>`).join("")).join("")}</tbody></table></div>` : '<p class="mfx-note">直すところがありません（今の値と同じか、直せない行だけでした）。</p>'}
        <p class="mfx-err" id="mfxBErr" hidden></p>
        <div class="mfx-btns"><button type="button" class="mfx-btn" data-backhome>やめる（何も変えない）</button>${s.leads ? `<button type="button" class="mfx-btn pri" id="mfxBGo">${ICO.ok}${num(s.leads)}社を直す（確定）</button>` : ""}</div>`;
      m.$("[data-backhome]").addEventListener("click", reload);
      const go = m.$("#mfxBGo");
      if (go) go.addEventListener("click", async () => {
        const allow = !!(m.$("#mfxBHuman") && m.$("#mfxBHuman").checked);
        go.disabled = true;
        try { await post(`/api/mccall/bulkfix/${pv.run}/apply`, { allowHuman: allow }); watch(pv.run, "確定しています"); }
        catch (e) { go.disabled = false; const er = m.$("#mfxBErr"); er.textContent = e.message; er.hidden = false; }
      });
    }
    // 裏で書いている間、進み具合を出す
    async function watch(id, label) {
      body.innerHTML = `<p class="mfx-sub" data-prog>${esc(label)}…</p>`;
      for (let i = 0; i < 1200 && document.body.contains(body); i++) {
        await new Promise((r) => setTimeout(r, 1500));
        let j; try { j = await api(`/api/mccall/bulkfix/${id}`); } catch { continue; }
        const r = j.run, x = r.result || {};
        if (r.state === "applying" || r.state === "undoing") { const p = body.querySelector("[data-prog]"); if (p) p.textContent = `${label}…（${num((x.done || 0) + (x.failed || 0))} / ${num(x.total || 0)}社）`; continue; }
        const u = x.undo;
        body.innerHTML = `<div class="mfx-box ok"><b>${ICO.ok}${r.state === "undone" ? "取り消しました" : "確定しました"}</b><br>
          ${r.state === "undone" && u ? `戻した ${num(u.back)}社・そのあとで直されていたので残した ${num(u.kept)}社${u.sfBack ? `・SF も戻した ${num(u.sfBack)}社` : ""}${u.failed ? `・戻せなかった ${num(u.failed)}社` : ""}`
            : `直した ${num(x.done)}社・${num(x.cells)}か所${x.sfWritten ? `（SF にも書いた ${num(x.sfWritten)}社）` : ""}${x.human ? `／人が入れた値なので飛ばした ${num(x.human)}か所` : ""}${x.stale ? `／下見のあとに変わっていたので飛ばした ${num(x.stale)}` : ""}${x.failed ? `／失敗 ${num(x.failed)}` : ""}${x.sfErr ? `／SF に書けなかった ${num(x.sfErr)}社` : ""}`}</div>
          ${(x.notes || []).map((t) => `<p class="mfx-err">${esc(t)}</p>`).join("")}
          ${(j.notes || []).length ? `<h3>飛ばした・書けなかったところ</h3><div class="mfx-scroll"><table class="mfx-tbl"><thead><tr><th>行</th><th>会社</th><th>理由</th></tr></thead><tbody>${j.notes.map((n) => `<tr><td>${n.line}</td><td>${esc(n.company)}</td><td>${esc(n.note)}</td></tr>`).join("")}</tbody></table></div>` : ""}
          <div class="mfx-btns">${r.state === "applied" ? `<button type="button" class="mfx-btn warn" data-undo="${r.id}">${ICO.back}この確定を取り消す</button>` : ""}<button type="button" class="mfx-btn pri" data-backhome>一覧に戻る</button></div>`;
        m.$("[data-backhome]").addEventListener("click", reload);
        const ub = m.$("[data-undo]"); if (ub) ub.addEventListener("click", () => undo(+ub.dataset.undo));
        return;
      }
    }
    async function undo(id) {
      if (!(await ask("この確定を取り消しますか？", '<p class="mfx-note">確定で書いた値がそのまま残っている項目だけ、前の値に戻します（そのあとでほかの人が直した値には触りません）。取り消しは1回だけです。</p>', "取り消す", { warn: true }))) return;
      try { await post(`/api/mccall/bulkfix/${id}/undo`); watch(id, "取り消しています"); } catch (e) { await ask("取り消せませんでした", `<p class="mfx-err">${esc(e.message)}</p>`, "閉じる"); }
    }
    async function reload() { try { info = await api("/api/mccall/bulkfix"); } catch {} home(); }
    home();
  }

  // ====================== 3. リストの整理 ======================
  const KIND = { empty: "空", finished: "全部終わった", idle: "使っていない", dup: "重複" };
  async function openTidy() {
    const m = modal(`<h2>${ICO.tidy}リストの整理</h2><div data-body><p class="mfx-sub">読み込んでいます…</p></div>`, { wide: true });
    const body = m.$("[data-body]"); let lastMsg = "";
    async function load() {
      let j; try { j = await api("/api/mccall/tidy"); } catch (e) { body.innerHTML = `<p class="mfx-err">${esc(e.message)}</p>`; return; }
      const open = j.lists; const cands = open.filter((l) => l.cand);
      // まとめ先にできるリスト：同じ商材・同じ保管かどうかで、仕組みが使っているリスト（今日かけるリストの入れ先など）でないもの
      const targets = (l) => open.filter((t) => t.id !== l.id && t.product === l.product && t.stock === l.stock && !t.guard);
      const card = (l) => { const c = l.cand; const ts = targets(l);
        return `<div class="mfx-card" data-l="${l.id}"><b>${esc(l.name)}</b>${l.stock ? '<span class="mfx-tag g">保管</span>' : ""}${l.product === "careermixer" ? '<span class="mfx-tag g">キャリミキ</span>' : ""}${c ? c.kinds.map((k) => `<span class="mfx-tag ${k === "dup" ? "h" : ""}">${esc(KIND[k] || k)}</span>`).join("") : ""}${l.guard ? `<span class="mfx-tag g">${esc(l.guard)}</span>` : ""}
          <div class="mfx-note" style="margin:2px 0">全 ${num(l.total)}社・未完了 ${num(l.open)}社（うち担当つき ${num(l.assignedOpen)}社）・最後の架電 ${l.lastCall ? esc(dt(l.lastCall)) : "なし"}・作った日 ${esc(dt(l.createdAt))}${c ? `<br>${esc(c.why)}` : ""}</div>
          ${l.guard ? '<div class="mfx-note">仕組みが使っているリストなので、整理できません。</div>' : `<div class="acts">
            <button type="button" class="mfx-btn sm" data-close="${l.id}" ${l.assignedOpen ? 'disabled title="担当が付いている未完了の会社があるので、先にまとめてください"' : ""}>閉じる</button>
            ${ts.length ? `<select data-to="${l.id}" aria-label="まとめ先">${ts.map((t) => `<option value="${t.id}" ${c && c.mergeTo === t.id ? "selected" : ""}>${esc(t.name)}（${num(t.total)}社）</option>`).join("")}</select><button type="button" class="mfx-btn sm" data-merge="${l.id}">ここへまとめる</button>` : '<span class="mfx-note">まとめ先にできるリストがありません</span>'}
            ${c ? `<span class="mfx-note">おすすめ：${c.suggest === "merge" ? "まとめる" : "閉じる"}</span>` : ""}</div>`}</div>`; };
      body.innerHTML = `<p class="mfx-sub">使っていない・空・重複したリストを見つけます。<b>自動では何もしません</b>。1件ずつ「閉じる」か「まとめる」を選んでください。<br>
          閉じる＝リストを閉じるだけ（会社も記録も消しません）。まとめる＝会社を別のリストへ移して閉じます（<b>担当は変えません</b>＝メンバー別の表示はそのまま）。どちらも元に戻せます。</p>
        ${lastMsg}
        <div class="mfx-kpis"><div><small>開いているリスト</small><b>${num(open.length)}</b></div><div><small>整理の候補</small><b>${num(cands.length)}</b></div><div><small>全部の会社（閉じたリストも含む）</small><b>${num(j.total)}</b></div></div>
        <h3>整理の候補（${num(cands.length)}）</h3>${cands.length ? cands.map(card).join("") : `<p class="mfx-note">候補はありません（空・全部終わった・${j.idleDays}日以上使っていない・同じ名前のリストは見つかりませんでした）。</p>`}
        <details><summary>ほかのリストも見る（${num(open.length - cands.length)}）</summary>${open.filter((l) => !l.cand).map(card).join("") || '<p class="mfx-note">ありません。</p>'}</details>
        <h3>整理の履歴（新しい順）</h3>${(j.log || []).length ? `<div class="mfx-scroll"><table class="mfx-tbl"><thead><tr><th>日時</th><th>人</th><th>したこと</th><th>件数（前→後）</th><th></th></tr></thead><tbody>${j.log.map((x) => `<tr><td>${esc(dt(x.at))}</td><td>${esc(x.by)}</td>
          <td>${x.kind === "merge" ? `「${esc(x.from)}」を「${esc(x.to)}」へまとめた（${num(x.n)}社）` : `「${esc(x.from)}」を閉じた`}</td><td>${num(x.info.before)} → ${num(x.info.after)}</td>
          <td>${x.undone ? '<span class="mfx-tag g">元に戻した</span>' : `<button type="button" class="mfx-btn sm" data-tundo="${x.id}">${ICO.back}元に戻す</button>`}</td></tr>`).join("")}</tbody></table></div>` : '<p class="mfx-note">まだありません。</p>'}`;
      const say = (ok, html) => { lastMsg = `<div class="mfx-box ${ok ? "ok" : "ng"}">${html}</div>`; };
      m.$$("[data-close]").forEach((b) => b.addEventListener("click", async () => {
        const id = +b.dataset.close;
        try {
          const d = await post("/api/mccall/tidy/close", { id, dryRun: true });
          if (!(await ask(`「${d.name}」を閉じますか？`, `<p class="mfx-note">全 ${num(d.total)}社・未完了 ${num(d.open)}社。会社も架電の記録も消しません。あとで元に戻せます。</p>${(d.warn || []).map((w) => `<p class="mfx-err">${esc(w)}</p>`).join("")}`, "閉じる"))) return;
          const r = await post("/api/mccall/tidy/close", { id });
          say(true, `${ICO.ok}「${esc(r.name)}」を閉じました。全部の会社は前 ${num(r.before)}件 → 後 ${num(r.after)}件（${r.match ? "合っています" : "合っていません。管理者に知らせてください"}）`);
        } catch (e) { say(false, esc(e.message)); }
        load();
      }));
      m.$$("[data-merge]").forEach((b) => b.addEventListener("click", async () => {
        const from = +b.dataset.merge; const to = +m.$(`[data-to="${from}"]`).value;
        try {
          const d = await post("/api/mccall/tidy/merge", { from, to, dryRun: true });
          if (!(await ask(`「${d.from}」を「${d.to}」へまとめますか？`, `<table class="mfx-tbl"><thead><tr><th></th><th>前</th><th>後</th></tr></thead><tbody>
            <tr><td>${esc(d.from)}（閉じます）</td><td>${num(d.fromBefore)}</td><td>${num(d.fromAfter)}</td></tr><tr><td>${esc(d.to)}</td><td>${num(d.toBefore)}</td><td>${num(d.toAfter)}</td></tr>
            <tr><td><b>合計</b></td><td><b>${num(d.fromBefore + d.toBefore)}</b></td><td><b>${num(d.fromAfter + d.toAfter)}</b></td></tr></tbody></table>
            <p class="mfx-note">移す ${num(d.move)}社（うち担当つきの未完了 ${num(d.assigned)}社。担当はそのまま）。あとで元に戻せます。</p>${(d.warn || []).map((w) => `<p class="mfx-err">${esc(w)}</p>`).join("")}`, "まとめる"))) return;
          const r = await post("/api/mccall/tidy/merge", { from, to });
          say(true, `${ICO.ok}「${esc(r.from)}」の ${num(r.moved)}社を「${esc(r.to)}」へまとめました。2つのリストの合計は前 ${num(r.fromBefore + r.toBefore)}件 → 後 ${num(r.fromAfter + r.toAfter)}件、全部の会社は ${num(r.before)} → ${num(r.after)}件（合っています）`);
        } catch (e) { say(false, esc(e.message)); }
        load();
      }));
      m.$$("[data-tundo]").forEach((b) => b.addEventListener("click", async () => {
        if (!(await ask("この整理を元に戻しますか？", '<p class="mfx-note">閉じたリストを開きます。まとめた会社は元のリストへ戻します（そのあとでほかへ移した会社は動かしません）。</p>', "元に戻す"))) return;
        try { const r = await post("/api/mccall/tidy/undo", { id: +b.dataset.tundo }); say(true, `${ICO.ok}「${esc(r.name)}」を元に戻しました${r.kind === "merge" ? `（戻した ${num(r.back)}社${r.kept ? `・動かさなかった ${num(r.kept)}社` : ""}）` : ""}。全部の会社は ${num(r.before)} → ${num(r.after)}件`); }
        catch (e) { say(false, esc(e.message)); }
        load();
      }));
    }
    load();
  }

  // リスト管理のホームに、管理者だけ2つのボタンを出す
  async function wireHome(slot) {
    if (!slot || slot.dataset.mfx) return; slot.dataset.mfx = "1";
    let mt; try { mt = await meta(); } catch { return; }
    if (!mt.admin || !slot.isConnected) return;
    css();
    slot.className = "mfx-home";
    slot.innerHTML = `<button type="button" class="bl-add" data-mfx-bulk title="リードの項目（リードソース・担当・ステージ・採用区分・検討時期など）を CSV でまとめて直す（管理者だけ）">${ICO.csv}CSV でまとめて直す</button><button type="button" class="bl-add" data-mfx-tidy title="使っていない・空・重複したリストを閉じる・まとめる（管理者だけ）">${ICO.tidy}リストの整理</button>`;
    slot.querySelector("[data-mfx-bulk]").addEventListener("click", openBulk);
    slot.querySelector("[data-mfx-tidy]").addEventListener("click", openTidy);
  }
  // 「直す」ボタンと「直した」の印（レポートの一覧・架電画面のこれまでで同じ見た目にする）
  const editBtn = (logId) => { css(); return `<button type="button" class="mfx-edit-b" data-mfx-edit="${esc(logId)}" title="この記録を後から直す（結果・理由・メモ・日時・ヒアリング）">${ICO.pen}直す</button>`; };
  const editedTag = (n) => { css(); return n ? `<span class="mfx-edited" title="後から直した記録です">直した${n > 1 ? ` ${n}回` : ""}</span>` : ""; };

  window.mcFix = { editLog, openBulk, openTidy, wireHome, editBtn, editedTag };
})();
