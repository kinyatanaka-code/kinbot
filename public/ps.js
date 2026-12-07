// kinbot for PS（2026-12-02 田中さん）
//   メディアの部署のメンバーの Gemini メモを、DOC サポートのアカウントで読み、会社ごとのカードで議事録・文字起こしを見る。
//   kinbot・kinXs・kincall とは別の箱（メンバー表もここだけ）。
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ymd = (d) => { if (!d) return ""; const t = new Date(new Date(d).getTime() + 9 * 3600000); return `${t.getUTCFullYear()}/${t.getUTCMonth() + 1}/${t.getUTCDate()}`; };
const api = async (url, opt = {}) => {
  const r = await fetch(url, { ...opt, headers: { "Content-Type": "application/json", ...(opt.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `うまく読めませんでした（${r.status}）`);
  return j;
};
const ICON_BACK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>';
const ICON_SYNC = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/></svg>';

let view = new URLSearchParams(location.search).get("v") || "co";
let coKey = new URLSearchParams(location.search).get("co") || "";
let q = "", companies = null, grpF = "", showAll = false;   // showAll：社外の人が参加していない会議（社内の会議・メモが開けないもの）も出す   // grpF：会社の一覧を部署・チームでしぼる（"RM東" か "RM東/NEXT"）

function go(v, key = "") {
  view = v; coKey = key;
  const p = new URLSearchParams(); if (v !== "co") p.set("v", v); if (key) p.set("co", key);
  history.replaceState(null, "", `/ps${p.toString() ? "?" + p : ""}`);
  render();
}
document.querySelectorAll(".ps-ni").forEach((b) => b.addEventListener("click", () => go(b.dataset.v)));

async function render() {
  document.querySelectorAll(".ps-ni").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
  const box = $("psMain");
  try {
    if (view === "mem") return await renderMembers(box);
    if (view === "link") return await renderLink(box);
    if (view === "prop" && !coKey) return await renderProposals(box);
    if (view === "quote") return await renderQuotes(box);
    if (view === "sf") return await renderSfLaunchPage(box);
    if (PS_SOON[view]) return renderSoon(box, view);
    if (coKey) return await renderCompany(box);
    await renderCompanies(box);
  } catch (e) { box.innerHTML = `<div class="ps-empty">${esc(e.message)}<br>時間をおいて、もう一度開いてください。</div>`; }
}

//   まだ中身を決めていないメニュー（2026-12-02 メニューだけ先に作った）
const PS_SOON = { case: ["導入事例", "DOCの導入事例をまとめて見られる場所です。"], doc: ["資料作成", "DOCの提案資料を作る場所です。"] };
function renderSoon(box, v) { const [t, d] = PS_SOON[v]; box.innerHTML = `<h2 class="ps-h">${esc(t)}</h2><div class="ps-empty">${esc(d)}<br>いま準備中です。</div>`; }
//   DOC提案履歴（2026-12-02 田中さん「DOC・どこでもオープンカンパニー・AIカジュアル面談・AIチャットボットの話をしている記録が残っているもの。
//   そのうえで『見積ください』『送付します』という言葉が出ている企業も分かるように」）
//   さがす欄：日本語の変換中は描き直さない（変換中に描き直すと、文字が消えたり二重になったりしていた・2026-12-07 田中さん「テキストがバグる」）。
//   打った文字は空白も含めてそのまま残し（前は空白を消していて、カーソルが飛んだ）、さがすときだけ前後の空白を外す。少し待ってからまとめて描き直す
function psBindSearch(id, set, redraw) {
  const el = $(id); if (!el) return;
  let comp = false, t = 0;
  const go = () => { clearTimeout(t); t = setTimeout(async () => {
    const i0 = $(id); const raw = i0 ? i0.value : ""; const pos = i0 ? i0.selectionStart : raw.length;
    set(raw); await redraw();
    const i = $(id); if (i) { i.value = raw; i.focus(); try { i.setSelectionRange(pos, pos); } catch {} }
  }, 200); };
  el.addEventListener("compositionstart", () => { comp = true; clearTimeout(t); });
  el.addEventListener("compositionend", () => { comp = false; go(); });
  el.addEventListener("input", (e) => { if (comp || e.isComposing) return; go(); });
}
let props = null, propQ = "", propOnlyQuote = false, propGrp = "", propCust = false;   // propCust：DOC の導入企業も出す
async function renderProposals(box) {
  if (!props) { box.innerHTML = '<div class="ps-note">読み込み中…</div>'; props = await api("/api/ps/proposals"); }
  if (!qMaster) await quoteMaster().catch(() => {});   // 作った見積をカードに出すため
  const j = props;
  const base = (j.items || []).filter((c) => propCust || !c.customer);
  const list = base.filter((c) => (!propQ.trim() || `${c.name} ${(c.members || []).join(" ")}`.includes(propQ.trim())) && (!propOnlyQuote || c.nQuote > 0) && (!propGrp || (c.groups || []).some((g) => g === propGrp || g.startsWith(propGrp + "/"))));
  const nPs = base.filter((c) => c.ps).length, nQ = base.filter((c) => c.nQuote > 0).length, nCust = (j.items || []).filter((c) => c.customer).length;
  const chips = [["", "すべて"], ...(j.depts || []).flatMap((d) => [[d, d], ...((j.teams || {})[d] || []).map((t) => [`${d}/${t}`, t])])];
  box.innerHTML = `<h2 class="ps-h">DOC提案履歴</h2>
    <div class="ps-note" style="margin-bottom:8px">DOC・どこでもオープンカンパニー・AIカジュアル面談・AIチャットボットの話が出た、社外の人が参加した会議がある会社 ${base.length}社（うち「見積をお送りします」「見積をください」などの言葉が出た見積見込み ${nQ}社）。DOC の導入企業 ${nCust}社は${propCust ? "入れています" : "外しています"}。kinXs の PS管理に載っている会社（${nPs}社）は、DOC の言葉が無くても出しています。</div>
    <div class="ps-chips">${chips.map(([v, l]) => `<button class="ps-chip${v === propGrp ? " on" : ""}${v.includes("/") ? " sub" : ""}" data-pg="${esc(v)}">${esc(l)}</button>`).join("")}</div>
    <div class="ps-bar"><input id="propQ" class="ps-in" placeholder="会社名・メンバーでさがす" value="${esc(propQ)}" /><button id="propQuote" class="ps-chip${propOnlyQuote ? " on" : ""}">見積見込みだけ（${nQ}）</button><label class="ps-note" style="display:inline-flex;gap:4px;align-items:center;cursor:pointer"><input type="checkbox" id="propCust"${propCust ? " checked" : ""}/>DOC の導入企業も出す</label></div>`
    + (list.length ? `<div class="ps-grid">${list.map((c) => `<div class="ps-card${c.nQuote ? " q" : ""}" data-pk="${esc(c.key)}"><div class="nm">${esc(c.name)}</div>
        <div class="meta"><span class="ps-pill" title="DOC の話が出た会議の数・言葉が出た回数">会議 ${c.n}回・言葉 ${c.docN}回</span>${c.nQuote ? `<span class="ps-qt">見積見込み</span>` : ""}${c.customer ? '<span class="ps-dept">導入企業</span>' : ""}${c.ps ? `<span class="ps-psm" title="kinXs の PS管理に載っている会社">PS管理${c.ps.quote ? `・見積 ${Number(c.ps.quote.slice(5, 7))}/${Number(c.ps.quote.slice(8, 10)) || ""}` : ""}${c.ps.state === "won" ? "・受注" : ""}</span>` : ""}<span>${esc(ymd(c.last))}</span></div>
        ${c.docSnip ? `<div class="ps-snip ds">DOC：「…${esc(c.docSnip)}…」</div>` : c.psOnly ? `<div class="ps-note">${c.n ? `Gemini のメモ ${c.n}件（DOC の言葉は見つかりませんでした）` : "Gemini のメモが見つかりません（担当がメンバーにいない・メモが共有されていない など）"}</div>` : ""}
        ${c.snip ? `<div class="ps-snip">見積：「…${esc(c.snip)}…」</div>` : ""}
        <div class="meta">${esc((c.members || []).join("・"))}</div>${psActsHtml(c.key, c.name)}</div>`).join("")}</div>` : '<div class="ps-empty">当てはまる会社がありません</div>');
  psBindSearch("propQ", (v) => { propQ = v; }, () => renderProposals(box));
  $("propQuote").addEventListener("click", () => { propOnlyQuote = !propOnlyQuote; renderProposals(box); });
  $("propCust").addEventListener("change", (e) => { propCust = e.target.checked; renderProposals(box); });
  box.querySelectorAll("[data-pg]").forEach((b) => b.addEventListener("click", () => { propGrp = b.dataset.pg; renderProposals(box); }));
  box.querySelectorAll("[data-pk]").forEach((el) => el.addEventListener("click", () => go("prop", el.dataset.pk)));
  bindActs(box);
}

//   外部連携：Gemini のメモを読むアカウント（DOC サポート）と、読み取りの様子
async function renderLink(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const j = await api("/api/ps/link");
  box.innerHTML = `<h2 class="ps-h">外部連携</h2>
    <div class="ps-box"><h2>Google（Gemini のメモ・録画の読み取り）</h2>
      <div class="ps-lrow"><span class="ps-dot ${j.connected ? "ok" : "ng"}"></span><b>${j.connected ? "つながっています" : j.owner ? "つながっていません" : "読み取りに使うアカウントが決まっていません"}</b></div>
      <div class="ps-note" style="margin-top:6px">${j.owner ? `読み取りに使うアカウント：${esc(j.owner)}（DOC サポート）。` : ""}メンバーのカレンダーの予定に付いた「Gemini によるメモ」と録画を、このアカウントで読みます。メンバー本人の Google 連携は要りません。</div>
      ${j.connected ? "" : '<div class="ps-note" style="margin-top:6px">kinbot に DOC サポートのアカウントでログインし、設定から Google 連携をしてください。</div>'}
      <div class="ps-note" style="margin-top:8px">読んだメモ ${Number(j.notes || 0).toLocaleString()}件・録画 ${Number(j.videos || 0).toLocaleString()}件・開けなかったメモ ${Number(j.failed || 0).toLocaleString()}件。2時間ごとに、ここ2週間の分を読み直します。</div></div>
    <div id="psProg"></div>`;
  renderProgress();
}

//   読み取りの進み具合（2026-12-02 田中さん「読み取り進捗わかるようにして」）。読んでいる間は15秒ごとに更新する
let bfTimer = null;
async function renderProgress() {
  const el = $("psProg"); if (!el) return;
  let g; try { g = await api("/api/ps/backfill"); } catch { return; }
  const months = []; if (g.from) { let [y, m] = g.from.split("-").map(Number); const now = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
    for (let i = 0; i < 24; i++) { const ym = `${y}-${String(m).padStart(2, "0")}`; if (ym > now) break; months.push(ym); m++; if (m > 12) { m = 1; y++; } } }
  const done = new Map((g.done || []).map((d) => [d.ym, d]));
  const cur = g.current, active = g.running || g.scanning;
  const curYm = cur && cur.range ? cur.range.slice(0, 7) : "";
  const pct = cur && cur.total ? Math.round((cur.members / cur.total) * 100) : 0;
  const head = !g.from ? "" : g.finishedAt ? `${g.from.replace("-", "年")}月からの読み取りは終わりました` : active ? `${g.from.replace("-", "年")}月から読んでいます（${done.size}/${months.length}か月 終わり）` : `${g.from.replace("-", "年")}月からの読み取りは止まっています（${done.size}/${months.length}か月 終わり。サーバーが動き出すと続きから読みます）`;
  el.innerHTML = !g.from && !active ? "" : `<div class="ps-box ps-prog"><div class="ps-prog-h">${esc(head || "最近の分を読んでいます")}</div>`
    + (months.length ? `<div class="ps-prog-ms">${months.map((ym) => { const d = done.get(ym); const now = !d && (ym === curYm || ym === g.next) && active;
        return `<span class="ps-pm${d ? " done" : now ? " now" : ""}" title="${d ? `メモ ${d.saved}件・開けない ${d.failed}件・録画 ${d.videos}件` : ""}">${Number(ym.slice(5))}月${d ? `<small>${d.saved + d.videos}</small>` : ""}</span>`; }).join("")}</div>` : "")
    + (cur ? `<div class="ps-note" style="margin-top:6px">いま ${esc(cur.range)}：メンバー ${cur.members}/${cur.total}人（${pct}%）・新しく読んだメモ ${cur.saved}件・開けない ${cur.failed}件・録画 ${cur.videos}件</div><div class="ps-bar-o"><div class="ps-bar-i" style="width:${pct}%"></div></div>` : "")
    + "</div>";
  clearTimeout(bfTimer); if (active && view === "co" && !coKey) bfTimer = setTimeout(() => { renderProgress(); }, 15000);
}

async function renderCompanies(box) {
  if (!companies) { box.innerHTML = '<div class="ps-note">読み込み中…</div>'; const j = await api("/api/ps/companies"); companies = j; }
  const j = companies, list = (j.items || []).filter((c) => (!q.trim() || `${c.name} ${(c.members || []).join(" ")}`.includes(q.trim())) && (!grpF || (c.groups || []).some((g) => g === grpF || g.startsWith(grpF + "/"))) && (showAll || c.nExt > 0));
  //   部署・チームのしぼりこみ（RM東 の中は NEXT・FRONTIER・GROWTH・CORE）
  const chips = [["", "すべて"], ...(j.depts || []).flatMap((d) => [[d, d], ...((j.teams || {})[d] || []).map((t) => [`${d}/${t}`, t])])];
  const chipHtml = `<div class="ps-chips">${chips.map(([v, l]) => `<button class="ps-chip${v === grpF ? " on" : ""}${v.includes("/") ? " sub" : ""}" data-g="${esc(v)}">${esc(l)}</button>`).join("")}</div>`;
  const sc = j.scan;
  const scanTxt = j.busy ? "いまメモを読んでいます…" : sc ? `最後に読んだのは ${new Date(sc.at).toLocaleString("ja-JP")}（新しく ${sc.saved} 件）` : "";
  box.innerHTML = `<div id="psProg"></div>` + chipHtml + `<div class="ps-bar"><input id="psQ" class="ps-in" placeholder="会社名・メンバーでさがす" value="${esc(q)}" /><label class="ps-note" style="display:inline-flex;gap:4px;align-items:center;cursor:pointer"><input type="checkbox" id="psAll"${showAll ? " checked" : ""}/>社内の会議・開けないメモも出す</label><button id="psScan" class="ps-btn ghost">${ICON_SYNC}いま読む</button><span class="ps-note">${esc(scanTxt)}</span></div>`
    + (list.length ? `<div class="ps-grid">${list.map((c) => `<div class="ps-card" data-k="${esc(c.key)}"><div class="nm">${esc(c.name)}</div><div class="meta"><span class="ps-pill">${showAll ? `会議 ${c.n}件` : `社外あり ${c.nExt}件`}</span><span>${esc(ymd(c.last))}</span></div><div class="meta">${esc((c.members || []).join("・"))}</div>${(c.groups || []).filter(Boolean).length ? `<div class="meta">${(c.groups || []).filter(Boolean).map((g) => `<span class="ps-dept">${esc(g.replace("/", " "))}</span>`).join("")}</div>` : ""}</div>`).join("")}</div>`
      : `<div class="ps-empty">${(j.items || []).length ? "当てはまる会社がありません" : (j.items || []).length ? "当てはまる会社がありません" : "まだメモがありません。メンバーを入れてから「いま読む」を押してください。"}</div>`);
  psBindSearch("psQ", (v) => { q = v; }, () => renderCompanies(box));
  $("psScan").addEventListener("click", scanNow);
  renderProgress();
  $("psAll").addEventListener("change", (e) => { showAll = e.target.checked; renderCompanies(box); });
  box.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => { grpF = b.dataset.g; renderCompanies(box); }));
  box.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("click", () => go("co", el.dataset.k)));
}

async function scanNow(ev) {
  const b = ev.currentTarget; b.disabled = true; b.innerHTML = `${ICON_SYNC}読んでいます…（数分かかります）`;
  //   読み取りは裏で進むので、10秒ごとに終わったかを見る
  try { await api("/api/ps/scan", { method: "POST", body: JSON.stringify({ days: 30 }) });
    for (let i = 0; i < 90; i++) { await new Promise((r) => setTimeout(r, 10000)); const j = await api("/api/ps/companies"); if (!j.busy) { if (j.scan && j.scan.err) alert(j.scan.err); companies = j; break; } }
    companies = null; render(); }
  catch (e) { alert(`読めませんでした：${e.message}`); b.disabled = false; }
}

async function renderCompany(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const j = await api(`/api/ps/companies/${encodeURIComponent(coKey)}`);
  //   DOC提案履歴から開いたときは、DOC の話をした会議だけを出す
  if (view === "prop" && j.items.some((m) => m.doc)) j.items = j.items.filter((m) => m.doc);   // DOC の話が1件も無い会社（PS管理だけの会社）は全部の会議を出す
  if (!j.items.length) { box.innerHTML = `<div class="ps-back" id="psBack">${ICON_BACK}${view === "prop" ? "DOC提案履歴へ" : "会社の一覧へ"}</div><div class="ps-empty">この会社の Gemini のメモは見つかりませんでした。担当の人が kinbot for PS のメンバーに入っていないか、メモが DOC サポートに共有されていない可能性があります。</div>${view === "prop" ? psActsHtml(coKey, ((props?.items || []).find((c) => c.key === coKey)?.name) || "") : ""}`; $("psBack").addEventListener("click", () => go(view === "prop" ? "prop" : "co")); bindActs(box); return; }
  const name = ((companies?.items || []).find((c) => c.key === coKey)?.name) || ((props?.items || []).find((c) => c.key === coKey)?.name) || (j.items[0] && j.items[0].title) || "";
  box.innerHTML = `<div class="ps-back" id="psBack">${ICON_BACK}${view === "prop" ? "DOC提案履歴へ" : "会社の一覧へ"}</div><h2 style="margin:0 0 10px;font-size:18px;color:#c93f78">${esc(name)}</h2>${view === "prop" ? psActsHtml(coKey, name) : ""}`
    + j.items.map((m, i) => `<div class="ps-mt"><h3>${esc(m.title)}</h3><div class="meta"><span>${esc(ymd(m.start))}</span><span class="ps-pill">${esc(m.member)}</span>${m.extJoined ? `<span class="ps-dept">社外：${esc(String(m.extNames || "").slice(0, 60))}</span>` : ""}${m.doc ? '<span class="ps-pill">DOC の話</span>' : ""}${m.quoteSnip ? `<span class="ps-qt" title="${esc(m.quoteSnip)}">見積見込み</span>` : ""}${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">Gemini のメモを開く</a>` : ""}${m.trUrl ? `<a href="${esc(m.trUrl)}" target="_blank" rel="noopener">文字起こしを開く</a>` : ""}${m.videoUrl ? `<a href="${esc(m.videoUrl)}" target="_blank" rel="noopener">録画を見る</a>` : ""}</div>` + (m.docSnip ? `<div class="ps-snip ds" style="margin-bottom:6px">DOC（${m.docN || 1}回）：「…${esc(m.docSnip)}…」</div>` : "") + (m.quoteSnip ? `<div class="ps-snip" style="margin-bottom:8px">見積：「…${esc(m.quoteSnip)}…」</div>` : "")
      + (!m.notes && !m.transcript && m.videoUrl && !m.err ? `<div class="ps-note">この会議は録画だけがあります。</div>` : m.err && !m.notes && !m.transcript ? `<div class="ps-note">このメモは DOC サポートに共有されていないため開けませんでした。会議に DOC サポートを招待するか、メモの共有を「社内のだれでも見られる」にすると読めるようになります。</div>`
        : `<div class="ps-sw"><button class="${m.notes || !m.transcript ? "on" : ""}" data-i="${i}" data-t="notes"${m.notes ? "" : " disabled"}>議事録${m.notes ? "" : "（なし）"}</button><button class="${!m.notes && m.transcript ? "on" : ""}" data-i="${i}" data-t="tr"${m.transcript ? "" : " disabled"}>文字起こし${m.transcript ? "" : "（なし）"}</button></div><div class="ps-txt" id="psT${i}">${esc(m.notes || m.transcript || "（中身がありません）")}</div>`)
      + "</div>").join("");
  $("psBack").addEventListener("click", () => go(view === "prop" ? "prop" : "co"));
  bindActs(box);
  box.querySelectorAll(".ps-sw button").forEach((b) => b.addEventListener("click", () => {
    const m = j.items[Number(b.dataset.i)]; b.parentNode.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    $(`psT${b.dataset.i}`).textContent = b.dataset.t === "tr" ? m.transcript : (m.notes || "（中身がありません）");
  }));
}

async function renderMembers(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const j = await api("/api/ps/members");
  const depts = j.depts || [], teams = j.teams || {};
  //   部署とチームの選び方（RM東 を選んだときだけチームを選べる）
  const deptSel = (id, v) => `<select id="${id}" class="ps-in ps-sel"><option value="">部署を選ぶ</option>${depts.map((d) => `<option${d === v ? " selected" : ""}>${esc(d)}</option>`).join("")}</select>`;
  const teamSel = (id, d, v) => (teams[d] || []).length ? `<select id="${id}" class="ps-in ps-sel"><option value="">チームを選ぶ</option>${teams[d].map((t) => `<option${t === v ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>` : "";
  //   一覧は部署 → チームの順にまとめる
  const groups = [];
  for (const d of [...depts, ""]) {
    const inD = j.items.filter((m) => (m.dept || "") === d); if (!inD.length) continue;
    const ts = [...(teams[d] || []), ""];
    for (const t of ts) { const inT = inD.filter((m) => (m.team || "") === t); if (inT.length) groups.push({ label: d ? (t ? `${d}　${t}` : (teams[d] ? `${d}（チーム未設定）` : d)) : "部署未設定", items: inT }); }
  }
  const row = (m) => `<tr class="${m.active ? "" : "off"}"><td>${esc(m.name)}</td><td>${esc(m.email)}</td>`
    + `<td><select class="ps-in ps-sel" data-dept="${esc(m.email)}"><option value="">部署</option>${depts.map((d) => `<option${d === m.dept ? " selected" : ""}>${esc(d)}</option>`).join("")}</select>`
    + ((teams[m.dept] || []).length ? ` <select class="ps-in ps-sel" data-team="${esc(m.email)}"><option value="">チーム</option>${teams[m.dept].map((t) => `<option${t === m.team ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>` : "")
    + `</td><td style="text-align:right"><button class="ps-btn ghost" data-em="${esc(m.email)}" data-on="${m.active ? "0" : "1"}">${m.active ? "外す" : "戻す"}</button></td></tr>`;
  box.innerHTML = `<div class="ps-box"><h2>メンバーを一括で入れる</h2><div class="ps-note" style="margin-bottom:6px">部署（RM東はチームも）を選んでから、1行に1人「名前 アドレス」を入れてください（スプレッドシートからそのまま貼り付けられます）。ここに入れた人は kinbot・kinXs・kincall のメンバーにはなりません。</div>
      <div class="ps-bar" style="margin-bottom:6px">${deptSel("psDept", "")}<span id="psTeamBox"></span></div>
      <textarea id="psBulk" class="ps-in" placeholder="山田太郎　（その人のアドレス）"></textarea><div class="ps-bar" style="margin:8px 0 0"><button id="psAdd" class="ps-btn">入れる</button><span id="psAddMsg" class="ps-note"></span></div></div>`
    + `<div class="ps-box"><h2>メンバー ${j.items.filter((m) => m.active).length}人</h2>${groups.length ? groups.map((g) => `<div class="ps-gh">${esc(g.label)}<span>${g.items.filter((m) => m.active).length}人</span></div><table class="ps-tbl">${g.items.map(row).join("")}</table>`).join("") : '<div class="ps-note">まだいません</div>'}</div>`;
  $("psDept").addEventListener("change", () => { $("psTeamBox").innerHTML = teamSel("psTeam", $("psDept").value, ""); });
  $("psAdd").addEventListener("click", async () => {
    const msg = $("psAddMsg"), dept = $("psDept").value, team = $("psTeam") ? $("psTeam").value : "";
    if (!dept) { msg.textContent = "先に部署を選んでください"; return; }
    if ((teams[dept] || []).length && !team) { msg.textContent = `${dept} はチームも選んでください`; return; }
    try { const r = await api("/api/ps/members", { method: "POST", body: JSON.stringify({ text: $("psBulk").value, dept, team }) });
      msg.textContent = `${r.saved}人を ${dept}${team ? " " + team : ""} に入れました${r.bad.length ? `。アドレスが無くて入れられなかった行：${r.bad.join("／")}` : ""}`; companies = null; setTimeout(() => renderMembers(box), r.bad.length ? 4000 : 900); }
    catch (e) { msg.textContent = `入れられませんでした：${e.message}`; }
  });
  //   1人ずつ部署・チームを直す（部署を変えたらチームは選び直し）
  const save = async (email, dept, team) => { try { await api("/api/ps/members/dept", { method: "POST", body: JSON.stringify({ email, dept, team }) }); companies = null; renderMembers(box); } catch (e) { alert(e.message); } };
  box.querySelectorAll("[data-dept]").forEach((sel) => sel.addEventListener("change", () => save(sel.dataset.dept, sel.value, "")));
  box.querySelectorAll("[data-team]").forEach((sel) => sel.addEventListener("change", () => { const d = box.querySelector(`[data-dept="${CSS.escape(sel.dataset.team)}"]`).value; save(sel.dataset.team, d, sel.value); }));
  box.querySelectorAll("[data-em]").forEach((b) => b.addEventListener("click", async () => {
    try { await api("/api/ps/members/active", { method: "POST", body: JSON.stringify({ email: b.dataset.em, active: b.dataset.on === "1" }) }); renderMembers(box); }
    catch (e) { alert(e.message); }
  }));
}


//   見積作成・ネオステ申請（2026-12-06 田中さん「ここから、見積もりとかネオステ申請ができるようにしたい」「kinbotから商品マスタを選んで見積もりを作りたい」
//   →「スプレッドシートを動かすよりはkinbotが作っちゃう仕様に」）
//   見積：商品マスタ（Salesforce の商品＋自分で足した品目）から選ぶと、kinbot が見積書を作る（/ps/quote/<id>。PDF は印刷で保存）。
//   ネオステ申請：NeoSTAGE の企業検索を、この会社を入れた状態で開く（拡張機能 kinbot-ext が入力を手伝う。申請ボタンは自分で押す）
const ICON_QUOTE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M9.5 13h5M9.5 17h5"/></svg>';
const ICON_NEO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h12"/><path d="M13 7l5 5-5 5"/><rect x="3" y="4" width="18" height="16" rx="4" opacity=".35"/></svg>';
const ICON_SF = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7.2 9.1 4.5 4.5 0 0 0 7 18z"/><path d="M12 11v5M9.5 13.5 12 11l2.5 2.5"/></svg>';
//   SF立ち上げ（2026-12-07 田中さん「PSの方からでもSFを立ちあげれるようにしたい／主キャンペーンソースは他部署案件共有／種別は社内代理店」）。
//   リードのコンバートは取り消せないので、窓で中身を確かめてから押してもらう
function openSfLaunch(key, name) {
  const it = ((props && props.items) || []).find((c) => c.key === key) || {};
  const ov = document.createElement("div"); ov.className = "ps-ov";
  ov.innerHTML = `<div class="ps-modal" style="width:min(520px,100%)"><div class="ps-mh"><b>Salesforce に商談を立ち上げる</b><button class="ps-x" id="sfClose" title="閉じる">×</button></div>
    <div class="ps-mgrid" style="grid-template-columns:1fr">
      <label>会社名<input class="ps-in" id="sfCo" value="${esc(name)}"/></label>
      <label>先方の担当者名<input class="ps-in" id="sfPerson" placeholder="例：山田太郎（分からなければ空でよい）"/></label>
      <label>先方のメール（任意）<input class="ps-in" id="sfMail" placeholder="例：yamada@example.co.jp"/></label>
      <label>商談日<input type="date" class="ps-in" id="sfDate" value="${esc(it.last ? ymd(it.last) : "")}"/></label>
    </div>
    <div class="ps-note" style="margin:10px 0">主キャンペーンソースは「他部署案件共有」、営業種別は「社内代理店」で立ち上げます。リードのコンバートは取り消せません。</div>
    <div class="ps-mfoot"><span style="flex:1"></span><span class="ps-note" id="sfMsg"></span><button class="ps-btn" id="sfGo">${ICON_SF}立ち上げる</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  $("sfClose").addEventListener("click", close); ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  $("sfGo").addEventListener("click", async () => {
    const co = $("sfCo").value.trim(); if (!co) { $("sfMsg").textContent = "会社名を入れてください"; return; }
    if (!confirm(`${co} を Salesforce に立ち上げます。よろしいですか？（取り消せません）`)) return;
    const btn = $("sfGo"); btn.disabled = true; $("sfMsg").textContent = "立ち上げています…（1分ほどかかります）";
    try {
      const r = await api("/api/ps/sf-launch", { method: "POST", body: JSON.stringify({ key, company: co, person: $("sfPerson").value.trim(), email: $("sfMail").value.trim(), meetingDate: $("sfDate").value }) });
      if (!r.ok) throw new Error(r.reasonText || r.detail || "立ち上げられませんでした");
      ov.querySelector(".ps-modal").innerHTML = `<div class="ps-mh"><b>立ち上げました</b><button class="ps-x" id="sfClose2">×</button></div>
        <div class="ps-note" style="margin:6px 0 12px">${esc(r.oppName || co)}${r.salesType ? `（営業種別：${esc(r.salesType)}）` : ""}${r.salesTypeErr ? `<br>営業種別を社内代理店にできませんでした。SF で直してください：${esc(r.salesTypeErr)}` : ""}</div>
        <a class="ps-btn" href="https://neo-media.lightning.force.com/lightning/r/Opportunity/${esc(r.oppId)}/view" target="_blank" rel="noopener">${ICON_SF}Salesforce で開く</a>`;
      ov.querySelector("#sfClose2").addEventListener("click", () => { close(); if (view === "sf") render(); });   // SF立ち上げのページなら履歴を読み直す
    } catch (e) { $("sfMsg").textContent = e.message; btn.disabled = false; }
  });
}
let qMaster = null;
async function quoteMaster(force = false) { if (!qMaster || force) qMaster = await api("/api/ps/quote/master"); return qMaster; }
const yen = (n) => `¥${Math.round(Number(n) || 0).toLocaleString("ja-JP")}`;
const neoUrl = (name) => `https://neo-crm.net/corp_search#kbq=${encodeURIComponent(name || "")}&kbname=${encodeURIComponent(name || "")}`;
//   カード・会社の画面に置くボタン。押してもカードが開かないようにする
function psActsHtml(key, name) {
  const docs = ((qMaster && qMaster.docs) || []).filter((d) => (key && d.key === key) || d.name === name).slice(0, 3);
  return `<div class="ps-acts"><button class="ps-act q" data-qk="${esc(key)}" data-qn="${esc(name)}" title="商品マスタから選んで、見積書を作ります">${ICON_QUOTE}見積を作る</button>`
    + `<button class="ps-act s" data-sfk="${esc(key)}" data-sfn="${esc(name)}" title="Salesforce に商談を立ち上げます（主キャンペーンソース：他部署案件共有・営業種別：社内代理店）">${ICON_SF}SF立ち上げ</button>`
    + `<a class="ps-act n" href="${esc(neoUrl(name))}" target="_blank" rel="noopener" title="NeoSTAGE の企業検索を、この会社を入れて開きます（拡張機能 kinbot-ext が要ります。申請ボタンは自分で押してください）">${ICON_NEO}ネオステ申請</a>`
    + docs.map((d) => `<a class="ps-act d" href="${esc(d.url)}" target="_blank" rel="noopener" title="見積書を開く">見積 ${esc(ymd(d.at).slice(5))}・${esc(yen(d.total))}</a>`).join("") + "</div>";
}
function bindActs(root) {
  root.querySelectorAll("[data-qk]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openQuote(b.dataset.qk, b.dataset.qn); }));
  root.querySelectorAll(".ps-act[href]").forEach((a) => a.addEventListener("click", (e) => e.stopPropagation()));
  root.querySelectorAll("[data-sfk]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openSfLaunch(b.dataset.sfk, b.dataset.sfn); }));
}
//   有効期限の既定：次の平日（いまのテンプレの使い方に合わせる）
function nextWeekday() { const t = new Date(Date.now() + 9 * 3600000); do { t.setUTCDate(t.getUTCDate() + 1); } while ([0, 6].includes(t.getUTCDay())); return t.toISOString().slice(0, 10); }
//   担当者は苗字だけ（2026-12-06 田中さん「担当者は苗字だけでいいよ」）。名前にすき間があればその前、無ければ前の2文字（佐々木のように「々」があれば3文字）。
//   当てずっぽうになるので、直した苗字はこのブラウザで覚えて次から使う
const surname = (n) => { const t = String(n || "").trim(); if (!t) return ""; const sp = t.split(/[\s　]+/); if (sp.length > 1) return sp[0]; return t.length <= 2 ? t : t[1] === "々" ? t.slice(0, 3) : t.slice(0, 2); };
const staffDefault = (me) => { try { return localStorage.getItem("psQuoteStaff") || surname(me); } catch { return surname(me); } };
//   editId があれば、その見積を直す（同じ見積書の中身を書き換える）
async function openQuote(key, name, editId = "") {
  let m, prev = null;
  try { m = await quoteMaster(); if (editId) prev = await api(`/api/ps/quote/${encodeURIComponent(editId)}`); } catch (e) { alert(`読めませんでした：${e.message}`); return; }
  const d0 = prev ? prev.data : null;
  const t0 = m.templates.find((t) => t.id === (d0 && d0.tpl)) || m.templates[0];
  const st = { tpl: t0.id, rows: d0 ? d0.items.map((x) => ({ ...x })) : [], q: "" };
  const ov = document.createElement("div"); ov.className = "ps-ov";
  ov.innerHTML = `<div class="ps-modal"><div class="ps-mh"><b>${prev ? "見積を直す" : "見積を作る"}</b><button class="ps-x" id="qClose" title="閉じる">×</button></div>
    <div class="ps-mgrid">
      <label>宛名<input class="ps-in" id="qCo" value="${esc(d0 ? d0.company : name)}"/></label>
      <label>型<select class="ps-in" id="qTpl">${m.templates.map((t) => `<option value="${t.id}"${t.id === t0.id ? " selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
      <label>プラン名<input class="ps-in" id="qPlan" value="${esc(String(d0 ? d0.plan : t0.plan).replace(/\n/g, " / "))}"/></label>
      <label>有効期限（18時お申込迄）<input type="date" class="ps-in" id="qUntil" value="${esc(d0 ? d0.until : nextWeekday())}"/></label>
      <label>担当者<input class="ps-in" id="qStaff" value="${esc(d0 ? d0.staff : staffDefault(m.me))}"/></label>
      <label>支払条件<input class="ps-in" id="qPay" value="${esc(d0 ? d0.pay : m.pay)}"/></label>
    </div>
    <div class="ps-msec">商品マスタ${m.sfErr ? `<span class="ps-note">（${esc(m.sfErr)}）</span>` : ""}</div>
    <input class="ps-in" id="qQ" placeholder="商品名でさがす" style="width:100%;box-sizing:border-box"/>
    <div class="ps-mlist" id="qList"></div>
    <div class="ps-msec">見積に入れる品目 <button class="ps-btn ghost" id="qAdd" style="padding:4px 10px;font-size:12px">自分で品目を足す</button></div>
    <div id="qRows"></div>
    <div class="ps-msec">備考・特記事項</div>
    <textarea class="ps-in" id="qNotes" style="width:100%;box-sizing:border-box;min-height:54px">${esc(d0 ? d0.notes : t0.notes)}</textarea>
    <div class="ps-mfoot"><span id="qSum"></span><span style="flex:1"></span><span class="ps-note" id="qMsg"></span><button class="ps-btn" id="qGo">${ICON_QUOTE}${prev ? "直した見積書を出す" : "見積書を作る"}</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  $("qClose").addEventListener("click", close);
  ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  const drawList = () => {
    const hit = m.items.filter((x) => !st.q || x.name.includes(st.q));
    $("qList").innerHTML = hit.length ? hit.map((x) => `<button class="ps-mi" data-mi="${m.items.indexOf(x)}"><span>${esc(x.name)}${x.src === "own" ? '<em>自分で足した品目</em>' : ""}</span><b>${esc(yen(x.price))}</b></button>`).join("") : '<div class="ps-note">当てはまる商品がありません。「自分で品目を足す」で入れられます。</div>';
    $("qList").querySelectorAll("[data-mi]").forEach((b) => b.addEventListener("click", () => { const x = m.items[Number(b.dataset.mi)]; st.rows.push({ name: x.name, note: x.note || "", price: x.price, qty: 1 }); drawRows(); }));
  };
  const drawRows = () => {
    $("qRows").innerHTML = st.rows.length ? `<div class="ps-qr h"><span>品目</span><span>備考</span><span>単価</span><span>数量</span><span>金額</span><span></span></div>` + st.rows.map((r, i) => `<div class="ps-qr">
      <input class="ps-in" data-r="${i}" data-f="name" value="${esc(r.name)}"/><input class="ps-in" data-r="${i}" data-f="note" value="${esc(r.note)}" placeholder="例：月額10,000円"/>
      <input class="ps-in" type="number" data-r="${i}" data-f="price" value="${r.price}"/><input class="ps-in" type="number" min="1" max="999" data-r="${i}" data-f="qty" value="${r.qty}"/>
      <b>${esc(yen(r.price * r.qty))}</b><button class="ps-x" data-del="${i}" title="この品目を外す">×</button></div>`).join("") : '<div class="ps-note">上の商品マスタから選んでください。</div>';
    $("qRows").querySelectorAll("[data-r]").forEach((el) => el.addEventListener("change", () => { const r = st.rows[Number(el.dataset.r)]; const f = el.dataset.f; r[f] = f === "price" || f === "qty" ? Number(el.value) || 0 : el.value; drawRows(); }));
    $("qRows").querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { st.rows.splice(Number(b.dataset.del), 1); drawRows(); }));
    const sum = st.rows.reduce((s, r) => s + r.price * Math.max(1, r.qty), 0);
    $("qSum").innerHTML = `合計（税抜き）<b>${esc(yen(sum))}</b>　税込み <b>${esc(yen(Math.round(sum * 1.1)))}</b>`;
  };
  $("qQ").addEventListener("input", (e) => { st.q = e.target.value.trim(); drawList(); });
  $("qTpl").addEventListener("change", (e) => { const t = m.templates.find((x) => x.id === e.target.value); st.tpl = t.id; $("qPlan").value = t.plan.replace(/\n/g, " / "); $("qNotes").value = t.notes; });
  $("qAdd").addEventListener("click", () => { st.rows.push({ name: "", note: "", price: 0, qty: 1, own: true }); drawRows(); });
  $("qGo").addEventListener("click", async () => {
    const btn = $("qGo"); btn.disabled = true; $("qMsg").textContent = "見積書を作っています…";
    try { if ($("qStaff").value.trim()) localStorage.setItem("psQuoteStaff", $("qStaff").value.trim()); } catch {}
    try {
      const r = await api("/api/ps/quote", { method: "POST", body: JSON.stringify({ id: editId || undefined, key, company: $("qCo").value, tpl: st.tpl, plan: $("qPlan").value.replace(/\s*\/\s*/g, "\n"), until: $("qUntil").value, staff: $("qStaff").value, pay: $("qPay").value, notes: $("qNotes").value, items: st.rows }) });
      close();
      if (editId) { location.href = r.url; return; }   // 直したら、その見積書を開き直す
      window.open(r.url, "_blank", "noopener");
      await quoteMaster(true).catch(() => {}); if (typeof render === "function") render();
    } catch (e) { $("qMsg").textContent = e.message; btn.disabled = false; }
  });
  drawList(); drawRows();
}
//   見積作成のメニュー：作った見積の一覧と、会社名を入れて新しく作る入口（2026-12-06）
async function renderQuotes(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const m = await quoteMaster(true);
  box.innerHTML = `<h2 class="ps-h">見積作成</h2>
    <div class="ps-note" style="margin-bottom:8px">商品マスタ（Salesforce の商品と、自分で足した品目）から選ぶと、kinbot が見積書を作ります。開いた見積書の「PDF で保存」で PDF にできます。DOC提案履歴のカードからも作れます。</div>
    <div class="ps-bar"><input id="qNewCo" class="ps-in" placeholder="宛名（会社名）"/><button class="ps-btn" id="qNew">${ICON_QUOTE}見積を作る</button></div>`
    + ((m.docs || []).length ? `<div class="ps-grid">${m.docs.map((d) => `<a class="ps-card" href="${esc(d.url)}" target="_blank" rel="noopener" style="text-decoration:none"><div class="nm">${esc(d.name)}</div><div class="meta"><span>${esc(ymd(d.at))}</span><span class="ps-pill">税抜き ${esc(yen(d.total))}</span></div><div class="meta">${esc(d.id)}</div></a>`).join("")}</div>` : '<div class="ps-empty">まだ kinbot から作った見積はありません</div>');
  $("qNew").addEventListener("click", () => openQuote("", $("qNewCo").value.trim()));
}

//   見積書の画面の「直す」から来たとき（/ps?v=quote&qedit=<id>）は、その見積を直す窓を開く
{ const qe = new URLSearchParams(location.search).get("qedit"); if (qe) setTimeout(() => openQuote("", "", qe), 300); }

//   SF立ち上げのページ（2026-12-07 田中さん「SF立ち上げのページをつくってほしい」）。
//   会社名を入れて立ち上げる入口と、DOC提案履歴の会社から選ぶ一覧、PS から立ち上げた（立ち上げようとした）履歴
let sfQ = "";
async function renderSfLaunchPage(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  if (!props) props = await api("/api/ps/proposals");
  const hist = await api("/api/ps/sf-launch/list").catch(() => ({ items: [] }));
  const done = new Map((hist.items || []).filter((h) => h.ok).map((h) => [h.company, h]));
  const draw = () => {
    const qq = sfQ.trim();
    const list = (props.items || []).filter((c) => !qq || c.name.includes(qq)).slice(0, 60);
    $("sfList").innerHTML = list.length ? list.map((c) => { const h = done.get(c.name);
      return `<div class="ps-card" style="cursor:default"><div class="nm">${esc(c.name)}</div><div class="meta"><span>${esc(ymd(c.last))}</span>${c.nQuote ? '<span class="ps-pill">見積見込み</span>' : ""}</div><div class="meta">${esc((c.members || []).join("・"))}</div>
        <div class="ps-acts">${h ? `<a class="ps-act d" href="https://neo-media.lightning.force.com/lightning/r/Opportunity/${esc(h.oppId)}/view" target="_blank" rel="noopener">立ち上げ済み ${esc(ymd(h.at).slice(5))}</a>` : `<button class="ps-act s" data-sfk="${esc(c.key)}" data-sfn="${esc(c.name)}">${ICON_SF}SF立ち上げ</button>`}</div></div>`; }).join("") : '<div class="ps-empty">当てはまる会社がありません。上の欄に会社名を入れて立ち上げられます。</div>';
    bindActs($("sfList"));
  };
  box.innerHTML = `<h2 class="ps-h">SF立ち上げ</h2>
    <div class="ps-note" style="margin-bottom:8px">PS から立ち上げる商談は、主キャンペーンソース「他部署案件共有」・営業種別「社内代理店」で作ります。リードのコンバートは取り消せないので、立ち上げる前に中身を確かめる窓が出ます。</div>
    <div class="ps-bar"><input id="sfQ" class="ps-in" placeholder="会社名でさがす・入れる" value="${esc(sfQ)}"/><button class="ps-btn" id="sfNew">${ICON_SF}この会社名で立ち上げる</button></div>
    ${(hist.items || []).length ? `<div class="ps-msec">PS から立ち上げた履歴</div><div class="ps-hist">${hist.items.slice(0, 30).map((h) => `<div class="ps-hr${h.ok ? "" : " ng"}"><b>${esc(h.company)}</b><span>${esc(h.person || "")}</span><span>${esc(ymd(h.at))}</span>${h.ok ? `<a href="https://neo-media.lightning.force.com/lightning/r/Opportunity/${esc(h.oppId)}/view" target="_blank" rel="noopener">${esc(h.oppName || "SF で開く")}</a>` : `<span class="ps-ng-t">できませんでした：${esc(h.reasonText || h.reason || "")}</span>`}</div>`).join("")}</div>` : ""}
    <div class="ps-msec">DOC提案履歴の会社から選ぶ</div><div class="ps-grid" id="sfList"></div>`;
  psBindSearch("sfQ", (v) => { sfQ = v; }, async () => draw());
  $("sfNew").addEventListener("click", () => { const n = $("sfQ").value.trim(); if (!n) { $("sfQ").focus(); return; } openSfLaunch("", n); });
  draw();
}
//   最初の表示は、ファイルの終わりで（見積の変数などをすべて用意してから。途中で呼ぶと「初期化の前」で止まる）
render();
