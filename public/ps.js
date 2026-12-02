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
    if (PS_SOON[view]) return renderSoon(box, view);
    if (coKey) return await renderCompany(box);
    await renderCompanies(box);
  } catch (e) { box.innerHTML = `<div class="ps-empty">${esc(e.message)}<br>時間をおいて、もう一度開いてください。</div>`; }
}

//   まだ中身を決めていないメニュー（2026-12-02 メニューだけ先に作った）
const PS_SOON = { case: ["導入事例", "DOCの導入事例をまとめて見られる場所です。"], doc: ["資料作成", "DOCの提案資料を作る場所です。"], quote: ["見積作成", "DOCの見積を作る場所です。"] };
function renderSoon(box, v) { const [t, d] = PS_SOON[v]; box.innerHTML = `<h2 class="ps-h">${esc(t)}</h2><div class="ps-empty">${esc(d)}<br>いま準備中です。</div>`; }
//   DOC提案履歴（2026-12-02 田中さん「DOC・どこでもオープンカンパニー・AIカジュアル面談・AIチャットボットの話をしている記録が残っているもの。
//   そのうえで『見積ください』『送付します』という言葉が出ている企業も分かるように」）
let props = null, propQ = "", propOnlyQuote = false, propGrp = "", propCust = false;   // propCust：DOC の導入企業も出す
async function renderProposals(box) {
  if (!props) { box.innerHTML = '<div class="ps-note">読み込み中…</div>'; props = await api("/api/ps/proposals"); }
  const j = props;
  const base = (j.items || []).filter((c) => propCust || !c.customer);
  const list = base.filter((c) => (!propQ || `${c.name} ${(c.members || []).join(" ")}`.includes(propQ)) && (!propOnlyQuote || c.nQuote > 0) && (!propGrp || (c.groups || []).some((g) => g === propGrp || g.startsWith(propGrp + "/"))));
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
        <div class="meta">${esc((c.members || []).join("・"))}</div></div>`).join("")}</div>` : '<div class="ps-empty">当てはまる会社がありません</div>');
  $("propQ").addEventListener("input", (e) => { propQ = e.target.value.trim(); const pos = e.target.selectionStart; renderProposals(box).then(() => { const i = $("propQ"); i.focus(); i.setSelectionRange(pos, pos); }); });
  $("propQuote").addEventListener("click", () => { propOnlyQuote = !propOnlyQuote; renderProposals(box); });
  $("propCust").addEventListener("change", (e) => { propCust = e.target.checked; renderProposals(box); });
  box.querySelectorAll("[data-pg]").forEach((b) => b.addEventListener("click", () => { propGrp = b.dataset.pg; renderProposals(box); }));
  box.querySelectorAll("[data-pk]").forEach((el) => el.addEventListener("click", () => go("prop", el.dataset.pk)));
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
  const j = companies, list = (j.items || []).filter((c) => (!q || `${c.name} ${(c.members || []).join(" ")}`.includes(q)) && (!grpF || (c.groups || []).some((g) => g === grpF || g.startsWith(grpF + "/"))) && (showAll || c.nExt > 0));
  //   部署・チームのしぼりこみ（RM東 の中は NEXT・FRONTIER・GROWTH・CORE）
  const chips = [["", "すべて"], ...(j.depts || []).flatMap((d) => [[d, d], ...((j.teams || {})[d] || []).map((t) => [`${d}/${t}`, t])])];
  const chipHtml = `<div class="ps-chips">${chips.map(([v, l]) => `<button class="ps-chip${v === grpF ? " on" : ""}${v.includes("/") ? " sub" : ""}" data-g="${esc(v)}">${esc(l)}</button>`).join("")}</div>`;
  const sc = j.scan;
  const scanTxt = j.busy ? "いまメモを読んでいます…" : sc ? `最後に読んだのは ${new Date(sc.at).toLocaleString("ja-JP")}（新しく ${sc.saved} 件）` : "";
  box.innerHTML = `<div id="psProg"></div>` + chipHtml + `<div class="ps-bar"><input id="psQ" class="ps-in" placeholder="会社名・メンバーでさがす" value="${esc(q)}" /><label class="ps-note" style="display:inline-flex;gap:4px;align-items:center;cursor:pointer"><input type="checkbox" id="psAll"${showAll ? " checked" : ""}/>社内の会議・開けないメモも出す</label><button id="psScan" class="ps-btn ghost">${ICON_SYNC}いま読む</button><span class="ps-note">${esc(scanTxt)}</span></div>`
    + (list.length ? `<div class="ps-grid">${list.map((c) => `<div class="ps-card" data-k="${esc(c.key)}"><div class="nm">${esc(c.name)}</div><div class="meta"><span class="ps-pill">${showAll ? `会議 ${c.n}件` : `社外あり ${c.nExt}件`}</span><span>${esc(ymd(c.last))}</span></div><div class="meta">${esc((c.members || []).join("・"))}</div>${(c.groups || []).filter(Boolean).length ? `<div class="meta">${(c.groups || []).filter(Boolean).map((g) => `<span class="ps-dept">${esc(g.replace("/", " "))}</span>`).join("")}</div>` : ""}</div>`).join("")}</div>`
      : `<div class="ps-empty">${(j.items || []).length ? "当てはまる会社がありません" : (j.items || []).length ? "当てはまる会社がありません" : "まだメモがありません。メンバーを入れてから「いま読む」を押してください。"}</div>`);
  $("psQ").addEventListener("input", (e) => { q = e.target.value.trim(); const pos = e.target.selectionStart; renderCompanies(box).then(() => { const i = $("psQ"); i.focus(); i.setSelectionRange(pos, pos); }); });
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
  if (!j.items.length) { box.innerHTML = `<div class="ps-back" id="psBack">${ICON_BACK}${view === "prop" ? "DOC提案履歴へ" : "会社の一覧へ"}</div><div class="ps-empty">この会社の Gemini のメモは見つかりませんでした。担当の人が kinbot for PS のメンバーに入っていないか、メモが DOC サポートに共有されていない可能性があります。</div>`; $("psBack").addEventListener("click", () => go(view === "prop" ? "prop" : "co")); return; }
  const name = ((companies?.items || []).find((c) => c.key === coKey)?.name) || ((props?.items || []).find((c) => c.key === coKey)?.name) || (j.items[0] && j.items[0].title) || "";
  box.innerHTML = `<div class="ps-back" id="psBack">${ICON_BACK}${view === "prop" ? "DOC提案履歴へ" : "会社の一覧へ"}</div><h2 style="margin:0 0 10px;font-size:18px;color:#c93f78">${esc(name)}</h2>`
    + j.items.map((m, i) => `<div class="ps-mt"><h3>${esc(m.title)}</h3><div class="meta"><span>${esc(ymd(m.start))}</span><span class="ps-pill">${esc(m.member)}</span>${m.extJoined ? `<span class="ps-dept">社外：${esc(String(m.extNames || "").slice(0, 60))}</span>` : ""}${m.doc ? '<span class="ps-pill">DOC の話</span>' : ""}${m.quoteSnip ? `<span class="ps-qt" title="${esc(m.quoteSnip)}">見積見込み</span>` : ""}${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">Gemini のメモを開く</a>` : ""}${m.trUrl ? `<a href="${esc(m.trUrl)}" target="_blank" rel="noopener">文字起こしを開く</a>` : ""}${m.videoUrl ? `<a href="${esc(m.videoUrl)}" target="_blank" rel="noopener">録画を見る</a>` : ""}</div>` + (m.docSnip ? `<div class="ps-snip ds" style="margin-bottom:6px">DOC（${m.docN || 1}回）：「…${esc(m.docSnip)}…」</div>` : "") + (m.quoteSnip ? `<div class="ps-snip" style="margin-bottom:8px">見積：「…${esc(m.quoteSnip)}…」</div>` : "")
      + (!m.notes && !m.transcript && m.videoUrl && !m.err ? `<div class="ps-note">この会議は録画だけがあります。</div>` : m.err && !m.notes && !m.transcript ? `<div class="ps-note">このメモは DOC サポートに共有されていないため開けませんでした。会議に DOC サポートを招待するか、メモの共有を「社内のだれでも見られる」にすると読めるようになります。</div>`
        : `<div class="ps-sw"><button class="${m.notes || !m.transcript ? "on" : ""}" data-i="${i}" data-t="notes"${m.notes ? "" : " disabled"}>議事録${m.notes ? "" : "（なし）"}</button><button class="${!m.notes && m.transcript ? "on" : ""}" data-i="${i}" data-t="tr"${m.transcript ? "" : " disabled"}>文字起こし${m.transcript ? "" : "（なし）"}</button></div><div class="ps-txt" id="psT${i}">${esc(m.notes || m.transcript || "（中身がありません）")}</div>`)
      + "</div>").join("");
  $("psBack").addEventListener("click", () => go(view === "prop" ? "prop" : "co"));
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

render();
