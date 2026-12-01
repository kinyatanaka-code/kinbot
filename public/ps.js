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
let q = "", companies = null;

function go(v, key = "") {
  view = v; coKey = key;
  const p = new URLSearchParams(); if (v !== "co") p.set("v", v); if (key) p.set("co", key);
  history.replaceState(null, "", `/ps${p.toString() ? "?" + p : ""}`);
  render();
}
document.querySelectorAll(".ps-tab").forEach((b) => b.addEventListener("click", () => go(b.dataset.v)));

async function render() {
  document.querySelectorAll(".ps-tab").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
  const box = $("psMain");
  try {
    if (view === "mem") return await renderMembers(box);
    if (coKey) return await renderCompany(box);
    await renderCompanies(box);
  } catch (e) { box.innerHTML = `<div class="ps-empty">${esc(e.message)}<br>時間をおいて、もう一度開いてください。</div>`; }
}

async function renderCompanies(box) {
  if (!companies) { box.innerHTML = '<div class="ps-note">読み込み中…</div>'; const j = await api("/api/ps/companies"); companies = j; }
  const j = companies, list = (j.items || []).filter((c) => !q || `${c.name} ${(c.members || []).join(" ")}`.includes(q));
  const sc = j.scan;
  const scanTxt = j.busy ? "いまメモを読んでいます…" : sc ? `最後に読んだのは ${new Date(sc.at).toLocaleString("ja-JP")}（新しく ${sc.saved} 件）` : "";
  box.innerHTML = `<div class="ps-bar"><input id="psQ" class="ps-in" placeholder="会社名・メンバーでさがす" value="${esc(q)}" /><button id="psScan" class="ps-btn ghost">${ICON_SYNC}いま読む</button><span class="ps-note">${esc(scanTxt)}</span></div>`
    + (list.length ? `<div class="ps-grid">${list.map((c) => `<div class="ps-card" data-k="${esc(c.key)}"><div class="nm">${esc(c.name)}</div><div class="meta"><span class="ps-pill">メモ ${c.n}件</span><span>${esc(ymd(c.last))}</span></div><div class="meta">${esc((c.members || []).join("・"))}</div></div>`).join("")}</div>`
      : `<div class="ps-empty">${(j.items || []).length ? "当てはまる会社がありません" : "まだメモがありません。メンバーを入れてから「いま読む」を押してください。"}</div>`);
  $("psQ").addEventListener("input", (e) => { q = e.target.value.trim(); const pos = e.target.selectionStart; renderCompanies(box).then(() => { const i = $("psQ"); i.focus(); i.setSelectionRange(pos, pos); }); });
  $("psScan").addEventListener("click", scanNow);
  box.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("click", () => go("co", el.dataset.k)));
}

async function scanNow(ev) {
  const b = ev.currentTarget; b.disabled = true; b.innerHTML = `${ICON_SYNC}読んでいます…（数分かかります）`;
  try { const r = await api("/api/ps/scan", { method: "POST", body: JSON.stringify({ days: 30 }) }); if (r.err) alert(r.err); companies = null; render(); }
  catch (e) { alert(`読めませんでした：${e.message}`); b.disabled = false; }
}

async function renderCompany(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const j = await api(`/api/ps/companies/${encodeURIComponent(coKey)}`);
  const name = (j.items[0] && (companies?.items || []).find((c) => c.key === coKey)?.name) || (j.items[0] && j.items[0].title) || "";
  box.innerHTML = `<div class="ps-back" id="psBack">${ICON_BACK}会社の一覧へ</div><h2 style="margin:0 0 10px;font-size:18px;color:#0d5b47">${esc(name)}</h2>`
    + j.items.map((m, i) => `<div class="ps-mt"><h3>${esc(m.title)}</h3><div class="meta"><span>${esc(ymd(m.start))}</span><span class="ps-pill">${esc(m.member)}</span><a href="${esc(m.url)}" target="_blank" rel="noopener">Gemini のメモを開く</a></div>`
      + (m.err && !m.notes ? `<div class="ps-note">このメモは開けませんでした（${esc(m.err)}）。メモの共有の設定を確かめてください。</div>`
        : `<div class="ps-sw"><button class="on" data-i="${i}" data-t="notes">議事録</button><button data-i="${i}" data-t="tr"${m.transcript ? "" : " disabled"}>文字起こし${m.transcript ? "" : "（なし）"}</button></div><div class="ps-txt" id="psT${i}">${esc(m.notes || "（中身がありません）")}</div>`)
      + "</div>").join("");
  $("psBack").addEventListener("click", () => go("co"));
  box.querySelectorAll(".ps-sw button").forEach((b) => b.addEventListener("click", () => {
    const m = j.items[Number(b.dataset.i)]; b.parentNode.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    $(`psT${b.dataset.i}`).textContent = b.dataset.t === "tr" ? m.transcript : (m.notes || "（中身がありません）");
  }));
}

async function renderMembers(box) {
  box.innerHTML = '<div class="ps-note">読み込み中…</div>';
  const j = await api("/api/ps/members");
  box.innerHTML = `<div class="ps-box"><h2>メンバーを一括で入れる</h2><div class="ps-note" style="margin-bottom:6px">1行に1人、「名前 アドレス」を入れてください（スプレッドシートからそのまま貼り付けられます）。ここに入れた人は kinbot・kinXs・kincall のメンバーにはなりません。</div>
      <textarea id="psBulk" class="ps-in" placeholder="山田太郎　（その人のアドレス）"></textarea><div class="ps-bar" style="margin:8px 0 0"><button id="psAdd" class="ps-btn">入れる</button><span id="psAddMsg" class="ps-note"></span></div></div>`
    + `<div class="ps-box"><h2>メンバー ${j.items.filter((m) => m.active).length}人</h2>${j.items.length ? `<table class="ps-tbl"><tr><th>名前</th><th>アドレス</th><th></th></tr>${j.items.map((m) => `<tr class="${m.active ? "" : "off"}"><td>${esc(m.name)}</td><td>${esc(m.email)}</td><td style="text-align:right"><button class="ps-btn ghost" data-em="${esc(m.email)}" data-on="${m.active ? "0" : "1"}">${m.active ? "外す" : "戻す"}</button></td></tr>`).join("")}</table>` : '<div class="ps-note">まだいません</div>'}</div>`;
  $("psAdd").addEventListener("click", async () => {
    const msg = $("psAddMsg");
    try { const r = await api("/api/ps/members", { method: "POST", body: JSON.stringify({ text: $("psBulk").value }) });
      msg.textContent = `${r.saved}人を入れました${r.bad.length ? `。アドレスが無くて入れられなかった行：${r.bad.join("／")}` : ""}`; companies = null; setTimeout(() => renderMembers(box), r.bad.length ? 4000 : 800); }
    catch (e) { msg.textContent = `入れられませんでした：${e.message}`; }
  });
  box.querySelectorAll("[data-em]").forEach((b) => b.addEventListener("click", async () => {
    try { await api("/api/ps/members/active", { method: "POST", body: JSON.stringify({ email: b.dataset.em, active: b.dataset.on === "1" }) }); renderMembers(box); }
    catch (e) { alert(e.message); }
  }));
}

render();
