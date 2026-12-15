// kincloud：kinXs の資料置き場（2026-12-15 田中さん「打ち合わせをした順に企業カードが出てきて、資料を格納させることができる。
//   トラッキングのリンク発行はもちろん」）。会社は CS の会社（kinXs の会社）だけ。
//   資料の登録・リンクの発行は、今の資料トラッキングの仕組み（/api/docs・/api/doc-links）をそのまま使う。
//   閲覧の記録や「開かれました」の通知も、資料トラッキングと同じものが動く
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAX = 25 * 1024 * 1024;
const OK_EXT = /\.(pdf|xlsx|xls|zip|png|jpe?g|gif|webp|txt|csv|tsv|md|mp4|mov|webm|mp3|m4a|wav|ogg|aac)$/i;
let items = [];
let shown = 40;          // 一度に描くカードの数（240社を一度に描くとスマホで重いため、下まで見たら足す）
let addFor = "";         // いま資料を入れようとしている会社の ID

const ICO = {
  eye: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
  link: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
  copy: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
  out: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/></svg>',
  plus: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  cal: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
};

const ymd = (v) => { const t = Date.parse(v || ""); if (!isFinite(t)) return ""; const d = new Date(t + 9 * 3600000); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const md = (v) => { const t = Date.parse(v || ""); if (!isFinite(t)) return ""; const d = new Date(t + 9 * 3600000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round((n || 0) / 1024))}KB`);

async function api(url, opts = {}) {
  const r = await fetch(url, opts);
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { (window.top || window).location.href = `/login.html?next=${encodeURIComponent(encodeURIComponent("/kinxs?p=docs"))}`; throw new Error("ログインしてください"); }
  if (!r.ok) throw new Error(d.error || `エラー（${r.status}）`);
  return d;
}

async function load() {
  try {
    const d = await api("/api/kincloud/companies");
    items = d.items || [];
    render();
  } catch (e) { $("kcGrid").innerHTML = `<div class="kc-load">読み込めませんでした：${esc(e.message)}。少し待ってからページを開き直してください。</div>`; }
}

function filtered() {
  const q = String($("kcQ").value || "").normalize("NFKC").toLowerCase().trim();
  if (!q) return items;
  return items.filter((x) => [x.name, x.cs, ...x.docs.map((d) => d.name), ...x.links.map((l) => l.doc)].join(" ").normalize("NFKC").toLowerCase().includes(q));
}

function card(x) {
  const ini = esc((x.name || "？").replace(/^(株式会社|有限会社|社会福祉法人|医療法人社団|医療法人|一般社団法人)\s*/, "").slice(0, 1));
  // ロゴが読めないときは、会社名の1文字目を出す
  const logo = x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" onerror="this.parentNode.textContent=this.parentNode.dataset.ini" />` : ini;
  const meet = x.lastMeetAt ? `<span class="kc-meet" title="${esc(x.lastMeetTitle)}">${ICO.cal}打ち合わせ ${ymd(x.lastMeetAt)}</span>` : '<span class="kc-meet none">打ち合わせの記録なし</span>';
  const docs = x.docs.length ? x.docs.map((d) => `<div class="kc-row" data-doc="${d.id}">
      <span class="t" title="${esc(d.filename || d.name)}">${esc(d.name)}</span><span class="m">${kb(d.size)}</span>
      <button class="kc-ic" data-pv="${d.id}" title="中身を見る">${ICO.eye}</button>
      <button class="kc-ic" data-issue="${d.id}" title="トラッキングのリンクを発行する">${ICO.link}</button>
      <button class="kc-ic red" data-detach="${d.id}" title="このカードから外す（資料そのものと、送ったリンク・閲覧の記録は残ります）">${ICO.out}</button>
    </div><div class="kc-issue" data-issuebox="${d.id}" hidden></div>`).join("") : '<div class="kc-empty">まだ資料がありません</div>';
  const ls = x.links;
  const linkRow = (l) => `<div class="kc-row"><span class="kc-dot ${l.views ? "on" : ""}" title="${l.views ? `${l.views}回開かれました（最後 ${ymd(l.viewedAt)}）` : "まだ開かれていません"}"></span>
      <span class="t" title="${esc(l.doc)}${l.to ? ` → ${esc(l.to)}` : ""}">${esc(l.doc)}</span><span class="m">${md(l.at)}${l.views ? ` ・${l.views}回` : ""}</span>
      <button class="kc-ic" data-copy="${esc(l.url)}" title="リンクをコピー">${ICO.copy}</button></div>`;
  return `<div class="kc-card" data-id="${esc(x.id)}">
    <div class="kc-hd"><div class="kc-logo" data-ini="${ini}">${logo}</div><div style="min-width:0;flex:1"><div class="kc-name" title="${esc(x.name)}">${esc(x.name)}</div><div class="kc-sub">${x.cs ? `CS ${esc(x.cs)}` : "CS 未定"}${x.contact ? ` ・先方 ${esc(x.contact)}` : ""}</div></div></div>
    <div>${meet}</div>
    <div class="kc-sec">資料</div>
    <div class="kc-list">${docs}</div>
    <button class="kc-add" data-add="${esc(x.id)}">${ICO.plus}資料を入れる</button>
    <div class="kc-st" data-st></div>
    ${ls.length ? `<div class="kc-sec">送ったリンク</div><div class="kc-list">${ls.slice(0, 3).map(linkRow).join("")}${ls.length > 3 ? `<div data-morebox hidden class="kc-list">${ls.slice(3).map(linkRow).join("")}</div><button class="kc-more" data-more>ほか ${ls.length - 3} 件を見る</button>` : ""}</div>` : ""}
  </div>`;
}

function render() {
  const list = filtered();
  $("kcGrid").innerHTML = list.length ? list.slice(0, shown).map(card).join("") + (list.length > shown ? `<div class="kc-load" id="kcMore">ほか ${list.length - shown} 社（下まで見ると出ます）</div>` : "") : '<div class="kc-load">当てはまる会社がありません</div>';
  const m = $("kcMore");
  if (m && "IntersectionObserver" in window) { const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); shown += 40; render(); } }); io.observe(m); }
}

const itemOf = (el) => items.find((x) => x.id === el.closest("[data-id]").dataset.id);
const stOf = (el) => el.closest(".kc-card").querySelector("[data-st]");

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.add) { addFor = b.dataset.add; $("kcFile").click(); return; }
  if (b.hasAttribute("data-more")) { b.previousElementSibling.hidden = false; b.remove(); return; }
  if (b.dataset.copy) { try { await navigator.clipboard.writeText(b.dataset.copy); stOf(b).textContent = "リンクをコピーしました"; } catch { prompt("コピーしてください", b.dataset.copy); } return; }
  if (b.dataset.pv) {
    const x = itemOf(b); const d = x.docs.find((y) => String(y.id) === b.dataset.pv);
    const pv = document.createElement("div"); pv.className = "kc-pv";
    pv.innerHTML = `<div class="bar"><b>${esc(d ? d.name : "資料")}</b><button class="kc-btn ghost" data-pvclose>閉じる</button></div><iframe src="/api/docs/${encodeURIComponent(b.dataset.pv)}/preview"></iframe>`;
    pv.addEventListener("click", (ev) => { if (ev.target === pv || ev.target.closest("[data-pvclose]")) pv.remove(); });
    document.body.appendChild(pv); return;
  }
  if (b.dataset.detach) {
    const x = itemOf(b); const d = x.docs.find((y) => String(y.id) === b.dataset.detach);
    if (!confirm(`「${d ? d.name : "この資料"}」をこのカードから外しますか？\n資料そのものと、送ったリンク・閲覧の記録は残ります。`)) return;
    try { await api(`/api/kincloud/docs/${encodeURIComponent(b.dataset.detach)}/detach`, { method: "POST" }); x.docs = x.docs.filter((y) => String(y.id) !== b.dataset.detach); render(); } catch (err) { stOf(b).textContent = `外せませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.issue) {
    // 宛先（先方の担当者）は kinXs の企業情報から入れておく。変えてもよい
    const x = itemOf(b); const box = b.closest(".kc-list").querySelector(`[data-issuebox="${b.dataset.issue}"]`);
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<div class="r"><input data-to placeholder="先方の担当者（任意）" value="${esc(x.contact)}" /><input data-mail placeholder="メール（任意）" value="${esc(x.email)}" /></div>
      <div class="r" style="align-items:center"><button class="kc-btn" data-go="${b.dataset.issue}">リンクを発行</button><span class="kc-st" data-ist></span></div>`;
    return;
  }
  if (b.dataset.go) {
    const x = itemOf(b); const box = b.closest(".kc-issue"); const st = box.querySelector("[data-ist]");
    b.disabled = true; st.textContent = "発行中…";
    const to = box.querySelector("[data-to]").value.trim(), mail = box.querySelector("[data-mail]").value.trim();
    try {
      const d = await api("/api/doc-links", { method: "POST", headers: { "content-type": "application/json" },
        // 期限は付けない（資料トラッキングと同じ。25MB を超える資料だけ、サーバー側で1週間になる）
        body: JSON.stringify({ docId: +b.dataset.go, docIds: [+b.dataset.go], rows: [{ company: x.name, contact: to, email: mail }], expiry: "0" }) });
      const url = (d.links && d.links[0] && d.links[0].url) || "";
      box.innerHTML = `<div class="r"><input readonly value="${esc(url)}" /><button class="kc-btn" data-copy="${esc(url)}">コピー</button></div><div class="kc-st">発行しました。このリンクを先方に送ってください。開かれると記録されます。</div>`;
      const inp = box.querySelector("input"); inp.focus(); inp.select();
      try { await navigator.clipboard.writeText(url); box.querySelector(".kc-st").textContent = "発行して、リンクをコピーしました。先方に送ってください。開かれると記録されます。"; } catch {}
      // 送ったリンクの一覧にも足す（読み直さずに）
      const doc = x.docs.find((y) => y.id === +b.dataset.go);
      x.links.unshift({ slug: "", url, doc: doc ? doc.name : "資料", to, at: new Date().toISOString(), views: 0 });
    } catch (err) { b.disabled = false; st.textContent = `発行できませんでした：${err.message}`; }
  }
});

$("kcFile").addEventListener("change", async (e) => {
  const files = [...(e.target.files || [])]; e.target.value = "";
  const x = items.find((y) => y.id === addFor); if (!x || !files.length) return;
  const cardEl = document.querySelector(`.kc-card[data-id="${CSS.escape(x.id)}"]`); const st = cardEl && cardEl.querySelector("[data-st]");
  const say = (m) => { if (st) st.textContent = m; };
  for (const f of files) {
    if (!OK_EXT.test(f.name)) { say(`「${f.name}」は入れられない種類です（PDF・Excel・画像・zip・テキスト・動画・音声が使えます）`); continue; }
    if (f.size > MAX) { say(`「${f.name}」は 25MB を超えています。軽くするか、kinbot の資料トラッキングから入れてください`); continue; }
    try {
      say(`「${f.name}」を入れています…`);
      const fd = new FormData(); fd.append("file", f); fd.append("name", f.name.replace(/\.[a-z0-9]{1,5}$/i, "")); fd.append("template", "false");
      const r = await api("/api/docs", { method: "POST", body: fd });
      await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/attach`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ docId: r.doc.id }) });
      x.docs.unshift({ id: r.doc.id, name: r.doc.name, filename: f.name, size: f.size, at: new Date().toISOString() });
    } catch (err) { say(`「${f.name}」を入れられませんでした：${err.message}`); return; }
  }
  render();
  const st2 = document.querySelector(`.kc-card[data-id="${CSS.escape(x.id)}"] [data-st]`); if (st2) st2.textContent = "資料を入れました";
});

let qT = 0;
$("kcQ").addEventListener("input", () => { clearTimeout(qT); qT = setTimeout(() => { shown = 40; render(); }, 150); });
load();
