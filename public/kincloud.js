// kincloud：kinXs の資料置き場（2026-12-15 田中さん「打ち合わせをした順に企業カードが出てきて、資料を格納させることができる。
//   トラッキングのリンク発行はもちろん」）。会社は CS の会社（kinXs の会社）だけ。
//   資料の登録・リンクの発行は、今の資料トラッキングの仕組み（/api/docs・/api/doc-links）をそのまま使う。
//   閲覧の記録や「開かれました」の通知も、資料トラッキングと同じものが動く
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const OK_EXT = /\.(pdf|pptx|ppt|xlsx|xls|zip|png|jpe?g|gif|webp|txt|csv|tsv|md|mp4|mov|webm|mp3|m4a|wav|ogg|aac)$/i;
let items = [];
let shown = 40;          // 一度に描くカードの数（240社を一度に描くとスマホで重いため、下まで見たら足す）
let addFor = "";         // いま資料を入れようとしている会社の ID
let addFolder = null;    // いま資料を入れようとしているフォルダ（null はフォルダの外）
const openFolders = new Set();   // 開いているフォルダ（描き直しても開いたままにする）
const SMALL = 25 * 1024 * 1024, BIG_MAX = 1024 * 1024 * 1024;

const ICO = {
  eye: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>',
  link: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
  copy: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/></svg>',
  out: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/></svg>',
  plus: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  folder: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.6l2 2.2H18a2.5 2.5 0 0 1 2.5 2.5v7.8A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5z"/></svg>',
  move: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.6l2 2.2H18a2.5 2.5 0 0 1 2.5 2.5v7.8A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M10 13.5h5M13 11.3l2.2 2.2-2.2 2.2"/></svg>',
  pen: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 5.5l3 3L9 18H6v-3z"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"/></svg>',
  chev: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6l6 6-6 6"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6l-6 6 6 6"/></svg>',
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

// 送ったリンクが入っているフォルダ（中の資料がぜんぶ同じフォルダに入っていれば、そのフォルダ。違えば null）
//   （2026-12-16 田中さん「送ったリンクはフォルダに移したらそこに移動するように」）
function linkFolder(x, l) {
  // フォルダのリンク（あとから入れた資料も見られる）は、中身に関係なくそのフォルダのもの。中身はいまのフォルダの資料
  if (l.folderId) { if (!x.folders.some((f) => f.id === l.folderId)) return null; l.docIds = x.docs.filter((d) => d.folder === l.folderId).map((d) => d.id); l.bundle = l.docIds.length; return l.folderId; }
  const ids = l.docIds || []; if (!ids.length) return null;
  const fs = ids.map((id) => { const d = x.docs.find((y) => y.id === id); return d && d.folder && x.folders.some((f) => f.id === d.folder) ? d.folder : null; });
  return fs.every((f) => f && f === fs[0]) ? fs[0] : null;
}
function card(x) {
  const ini = esc((x.name || "？").replace(/^(株式会社|有限会社|社会福祉法人|医療法人社団|医療法人|一般社団法人)\s*/, "").slice(0, 1));
  // ロゴが読めないときは、会社名の1文字目を出す
  const logo = x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" onerror="this.parentNode.textContent=this.parentNode.dataset.ini" />` : ini;
  const meet = x.lastMeetAt ? `<span class="kc-meet" title="${esc(x.lastMeetTitle)}">${ICO.cal}打ち合わせ ${ymd(x.lastMeetAt)}</span>` : '<span class="kc-meet none">打ち合わせの記録なし</span>';
  const docRow = (d) => `<div class="kc-row" data-doc="${d.id}" data-drag="doc:${d.id}">
      <span class="t" title="${esc(d.filename || d.name)}">${esc(d.name)}</span><span class="m">${kb(d.size)}</span>
      <button class="kc-ic" data-pv="${d.id}" title="中身を見る">${ICO.eye}</button>
      <button class="kc-ic" data-issue="d:${d.id}" title="トラッキングのリンクを発行する">${ICO.link}</button>
      ${x.folders.length ? `<button class="kc-ic" data-mv="${d.id}" title="フォルダに移す">${ICO.move}</button>` : ""}
      <button class="kc-ic red" data-detach="${d.id}" title="このカードから外す（資料そのものと、送ったリンク・閲覧の記録は残ります）">${ICO.out}</button>
    </div><div class="kc-issue" data-issuebox="d:${d.id}" hidden></div>`;
  const loose = x.docs.filter((d) => !d.folder || !x.folders.some((f) => f.id === d.folder));
  // フォルダ：カードには名前と件数だけ。押すとフォルダの画面が開く（2026-12-15 田中さん「フォルダをクリックするとフォルダの中身が見れて、
  //   それぞれのリンクをコピーできたり、フォルダ全体をトラッキングのリンクにして、プレビューも見れたり」）。つかんだ資料はここに落とせる
  const folders = x.folders.map((f) => { const ds = x.docs.filter((d) => d.folder === f.id); const nl = x.links.filter((l) => linkFolder(x, l) === f.id).length;
    return `<div class="kc-fold" data-fold="${f.id}" data-drop="${f.id}">
      <div class="kc-row kc-fhd" data-fsheet="${f.id}" style="cursor:pointer"><span class="kc-ic" aria-hidden="true">${ICO.folder}</span><span class="t" style="font-weight:700">${esc(f.name)}</span><span class="m">${ds.length}件${nl ? `・リンク${nl}` : ""}</span><span class="kc-ic" aria-hidden="true">${ICO.chev}</span></div>
    </div>`; }).join("");
  const docs = (folders + loose.map(docRow).join("")) || '<div class="kc-empty">まだ資料がありません</div>';
  const ls = x.links.filter((l) => !linkFolder(x, l));   // フォルダに入れたリンクは、フォルダの中に出す
  const linkRow = (l) => `<div class="kc-row"${(l.docIds || []).length ? ` data-drag="link:${esc((l.docIds || []).join(","))}"` : ""}><span class="kc-dot ${l.views ? "on" : ""}" title="${l.views ? `${l.views}回開かれました（最後 ${ymd(l.viewedAt)}）` : "まだ開かれていません"}"></span>
      <span class="t" title="${esc(l.doc)}${l.to ? ` → ${esc(l.to)}` : ""}">${esc(l.doc)}</span><span class="m">${md(l.at)}${l.views ? ` ・${l.views}回` : ""}</span>
      ${l.docId ? `<button class="kc-ic" data-lpv="${l.docId}" data-lids="${(l.docIds || []).join(",")}" data-lname="${esc(l.doc)}" data-lmime="${esc(l.mime || "")}" data-lfile="${esc(l.filename || "")}" title="${l.bundle > 1 ? `中身を見る（${l.bundle}点）` : "中身を見る"}">${ICO.eye}</button>` : ""}
      ${(l.docIds || []).length ? `<button class="kc-ic" data-lin="${esc((l.docIds || []).join(","))}" data-lname="${esc(l.doc)}" title="この資料をカード・フォルダに入れる">${ICO.move}</button>` : ""}
      <button class="kc-ic" data-copy="${esc(l.url)}" title="リンクをコピー">${ICO.copy}</button></div><div class="kc-issue" data-linbox hidden></div>`;
  return `<div class="kc-card" data-id="${esc(x.id)}">
    <div class="kc-hd"><div class="kc-logo" data-ini="${ini}">${logo}</div><div style="min-width:0;flex:1"><div class="kc-name" title="${esc(x.name)}">${esc(x.name)}</div><div class="kc-sub">${x.cs ? `CS ${esc(x.cs)}` : "CS 未定"}${x.contact ? ` ・先方 ${esc(x.contact)}` : ""}</div></div></div>
    <div>${meet}</div>
    <div class="kc-sec kc-drop" data-drop="0">資料<span class="kc-hint">（行をつかんでフォルダへ。スマホは長押し）</span></div>
    <div class="kc-list">${docs}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="kc-add" data-add="${esc(x.id)}">${ICO.plus}資料を入れる</button><button class="kc-add" data-fnew="${esc(x.id)}">${ICO.folder}フォルダを作る</button></div>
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

const isPpt = (d) => /presentationml|ms-powerpoint/i.test(String((d && d.mime) || "")) || /\.pptx?$/i.test(String((d && d.filename) || ""));
// 発行する資料の id（d:資料 → その1つ、f:フォルダ → 中の資料ぜんぶを1つのリンクに）
const idsOf = (x, key) => { const [k, v] = String(key).split(":"); return k === "f" ? x.docs.filter((d) => d.folder === +v).map((d) => d.id) : [+v]; };
const nameOf = (x, key) => { const [k, v] = String(key).split(":"); if (k === "f") { const f = x.folders.find((y) => y.id === +v); return f ? `フォルダ「${f.name}」` : "フォルダ"; } const d = x.docs.find((y) => y.id === +v); return d ? d.name : "資料"; };

// 資料の中身を見る（カードの資料・送ったリンクの資料のどちらからも）。PowerPoint はブラウザだけでは開けないので、ダウンロードして見てもらう
//   （お客様に送ったリンクでは、スライドとして見られます）
// PDF はページを画面の幅に合わせて描く（2026-12-15 田中さん「スマホからでもみやすくして」）。
//   iPhone はページの中に PDF をそのまま埋めると、原寸のまま横にはみ出して読めないため。お客様の画面（doc.html）と同じ PDF.js を使う
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
let _pdfjsP = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!_pdfjsP) _pdfjsP = new Promise((ok, ng) => { const sc = document.createElement("script"); sc.src = PDFJS; sc.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS.replace("pdf.min.js", "pdf.worker.min.js"); ok(window.pdfjsLib); }; sc.onerror = () => { _pdfjsP = null; ng(new Error("PDF の表示の部品を読めませんでした")); }; document.head.appendChild(sc); });
  return _pdfjsP;
}
const isPdf = (d) => /pdf/i.test(String((d && d.mime) || "")) || /\.pdf$/i.test(String((d && d.filename) || ""));
const isImg = (d) => /^image\//i.test(String((d && d.mime) || "")) || /\.(png|jpe?g|gif|webp)$/i.test(String((d && d.filename) || ""));
async function drawPdf(box, src) {
  box.innerHTML = '<div class="kc-pvmsg">読み込み中…</div>';
  try {
    const lib = await loadPdfJs();
    const pdf = await lib.getDocument(src).promise;   // src は URL か { data }（先に読んだ中身）
    box.innerHTML = "";
    const w = Math.max(200, box.clientWidth - 2), dpr = Math.min(2, window.devicePixelRatio || 1);
    for (let n = 1; n <= pdf.numPages; n++) {
      if (!box.isConnected) return;   // 途中で閉じた
      const page = await pdf.getPage(n);
      const vp = page.getViewport({ scale: (w / page.getViewport({ scale: 1 }).width) * dpr });
      const cv = document.createElement("canvas"); cv.width = vp.width; cv.height = vp.height; cv.className = "kc-pvpage";
      box.appendChild(cv);
      await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
    }
  } catch (err) { box.innerHTML = `<div class="kc-pvmsg">うまく表示できませんでした（${esc(err.message)}）。<br><a class="kc-btn" style="text-decoration:none;display:inline-block;margin-top:10px" href="${typeof src === "string" ? src : "#"}" target="_blank" rel="noopener">別の画面で開く</a></div>`; }
}
// 種類がはっきりしない資料（種類の印が空・テキスト・CSV）は、中身を読んでから見せ方を決める（2026-12-21 田中さん「フォルダにしたらこうなってしまった」）。
//   前は種類の印が空だと PDF と決めつけていたので、CSV などが「Invalid PDF structure」になっていた。
//   PDF（先頭が %PDF）→ ページを描く／画像 → そのまま／文字（CSV は表にする）→ そのまま読める形／それ以外 → 別の画面で開く
const isZip = (d) => /zip/i.test(String((d && d.mime) || "")) || /\.zip$/i.test(String((d && d.filename) || ""));
// zip の中身を読む（新しい道具を足さず、ブラウザの解凍だけで）。中のファイルの一覧を出し、押すとその場で中身を見せる（2026-12-21 田中さん「フォルダにしたらこうなってしまった」）。
//   Windows で作った zip の日本語の名前（Shift_JIS）にも対応する
function zipEntries(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("zip の目次が見つかりません");
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = [];
  for (let k = 0; k < n && p + 46 <= buf.length; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const flag = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const raw = buf.subarray(p + 46, p + 46 + nl);
    let name; try { name = new TextDecoder(flag & 0x800 ? "utf-8" : "shift_jis").decode(raw); } catch { name = new TextDecoder("utf-8").decode(raw); }
    if (!/\/$/.test(name) && !/(^|\/)(__MACOSX|\.DS_Store)/.test(name)) out.push({ name, method, csize, size, off });
    p += 46 + nl + xl + cl;
  }
  return out;
}
async function zipRead(buf, en) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const st = en.off + 30 + dv.getUint16(en.off + 26, true) + dv.getUint16(en.off + 28, true);
  const part = buf.subarray(st, st + en.csize);
  if (en.method === 0) return part;
  if (en.method !== 8 || typeof DecompressionStream === "undefined") throw new Error("この zip の形は、ここでは開けません");
  return new Uint8Array(await new Response(new Blob([part]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}
async function drawZip(box, buf, src) {
  const list = zipEntries(buf);
  if (!list.length) { box.innerHTML = '<div class="kc-pvmsg">zip の中にファイルがありません。</div>'; return; }
  const kb = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`);
  box.innerHTML = `<div class="kc-pvzip"><div class="kc-pvziph">zip の中身（${list.length}件）。押すと下に出ます</div>${list.map((en, i) => `<button type="button" class="kc-pvzipi" data-zi="${i}"><span>${esc(en.name)}</span><small>${kb(en.size)}</small></button>`).join("")}</div><div data-zbody></div>`;
  const body = box.querySelector("[data-zbody]");
  const open = async (i) => {
    box.querySelectorAll("[data-zi]").forEach((b) => b.classList.toggle("on", +b.dataset.zi === i));
    const en = list[i]; body.innerHTML = '<div class="kc-pvmsg">読み込み中…</div>';
    try {
      const bytes = await zipRead(buf, en);
      const ext = (en.name.match(/\.([a-z0-9]+)$/i) || [])[1] || "";
      const mime = /^(png|jpe?g|gif|webp)$/i.test(ext) ? `image/${ext.toLowerCase().replace("jpg", "jpeg")}` : /^pdf$/i.test(ext) ? "application/pdf" : "";
      await drawBytes(body, bytes, mime, { filename: en.name }, src);
    } catch (err) { body.innerHTML = `<div class="kc-pvmsg">うまく開けませんでした（${esc(err.message)}）。</div>`; }
  };
  box.querySelectorAll("[data-zi]").forEach((b) => b.addEventListener("click", () => open(+b.dataset.zi)));
  open(0);
}
const isText = (d) => /^text\//i.test(String((d && d.mime) || "")) || /\.(csv|tsv|txt|md|log)$/i.test(String((d && d.filename) || ""));
function csvRows(t) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v !== ""));
}
async function drawSniffed(box, src, d) {
  box.innerHTML = '<div class="kc-pvmsg">読み込み中…</div>';
  const fail = (m) => { box.innerHTML = `<div class="kc-pvmsg">${esc(m)}<br><a class="kc-btn" style="text-decoration:none;display:inline-block;margin-top:10px" href="${src}" target="_blank" rel="noopener">別の画面で開く</a></div>`; };
  try {
    const r = await fetch(src, { credentials: "same-origin" }); if (!r.ok) return fail("資料を読み込めませんでした。");
    const ct = String(r.headers.get("content-type") || ""); const buf = new Uint8Array(await r.arrayBuffer());
    await drawBytes(box, buf, ct, d, src);
  } catch (err) { fail(`うまく表示できませんでした（${err.message}）。`); }
}
async function drawBytes(box, buf, ct, d, src) {
  const fail = (m) => { box.innerHTML = `<div class="kc-pvmsg">${esc(m)}<br><a class="kc-btn" style="text-decoration:none;display:inline-block;margin-top:10px" href="${src}" target="_blank" rel="noopener">別の画面で開く</a></div>`; };
  {
    const head = String.fromCharCode(...buf.subarray(0, 5));
    if (head.startsWith("PK\x03\x04") && /\.(pptx|xlsx|docx)$/i.test(String((d && d.filename) || ""))) return fail("この資料は、ここではそのまま開けません。別の画面で開くか、ダウンロードして開いてください。");
    if (head.startsWith("PK\x03\x04")) return drawZip(box, buf, src);
    if (head === "%PDF-") return drawPdf(box, { data: buf });
    if (/^image\//i.test(ct)) { const u = URL.createObjectURL(new Blob([buf], { type: ct })); box.innerHTML = `<img src="${u}" alt="" class="kc-pvpage" />`; return; }
    const looksText = /^text\//i.test(ct) || isText(d) || buf.subarray(0, 4096).indexOf(0) === -1;
    if (!looksText) return fail("この資料は、ここでは表示できません。");
    let t = new TextDecoder("utf-8").decode(buf).replace(/^\uFEFF/, "");
    if (/\uFFFD/.test(t.slice(0, 2000))) { try { t = new TextDecoder("shift_jis").decode(buf); } catch {} }   // Excel で作った CSV（Shift_JIS）にも対応
    const isCsv = /\.(csv|tsv)$/i.test(String((d && d.filename) || "")) || /csv/i.test(String((d && d.mime) || "")) || (/^[^\n]*,[^\n]*,/.test(t) && t.split("\n").length > 1);
    if (isCsv) {
      const rows = csvRows(/\.tsv$/i.test(String((d && d.filename) || "")) ? t.replace(/\t/g, ",") : t).slice(0, 2000);
      if (rows.length) {
        const [h, ...rs] = rows;
        box.innerHTML = `<div class="kc-pvtbl"><table><thead><tr>${h.map((v) => `<th>${esc(v)}</th>`).join("")}</tr></thead><tbody>${rs.map((r0) => `<tr>${h.map((_, i) => `<td>${esc(r0[i] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
        return;
      }
    }
    box.innerHTML = `<pre class="kc-pvtext">${esc(t.slice(0, 300000))}</pre>`;
  }
}
// 資料のプレビュー。group（同じフォルダ・同じリンクの資料）があれば、上に全部の名前を並べて切り替えられる
//   （2026-12-22 田中さん「４つくらい資料いれているのに一つしかみれない」。前は、まとめたリンクでも1つめしか出なかった）。← → のキーでも移れる。Esc で閉じる
function showPreview(docId, d, group) {
  const list = Array.isArray(group) && group.length ? group : [{ ...(d || {}), id: docId }];
  let at = Math.max(0, list.findIndex((y) => String(y.id) === String(docId)));
  document.querySelectorAll(".kc-pv").forEach((e) => e.remove());
  const pv = document.createElement("div"); pv.className = "kc-pv"; pv.tabIndex = -1;
  const many = list.length > 1;
  pv.innerHTML = `<div class="bar"><b data-pvname></b>${many ? `<button class="kc-btn ghost" data-pvgo="-1">前へ</button><span class="kc-pvn" data-pvn></span><button class="kc-btn ghost" data-pvgo="1">次へ</button>` : ""}<button class="kc-btn ghost" data-pvclose>閉じる</button></div>
    ${many ? `<div class="kc-pvtabs">${list.map((y, i) => `<button type="button" data-pvi="${i}" title="${esc(y.name || "資料")}"><span>${i + 1}</span>${esc(y.name || "資料")}</button>`).join("")}</div>` : ""}<div class="kc-pvslot" data-pvslot></div>`;
  const slot = pv.querySelector("[data-pvslot]");
  const draw = () => {
    const y = list[at]; const src = `/api/kincloud/docs/${encodeURIComponent(y.id)}/preview`;
    pv.querySelector("[data-pvname]").textContent = y.name || "資料";
    if (many) {
      pv.querySelector("[data-pvn]").textContent = `${at + 1} / ${list.length}`;
      pv.querySelector('[data-pvgo="-1"]').disabled = at === 0; pv.querySelector('[data-pvgo="1"]').disabled = at === list.length - 1;
      pv.querySelectorAll("[data-pvi]").forEach((b) => { const on = +b.dataset.pvi === at; b.classList.toggle("on", on); if (on) b.scrollIntoView({ block: "nearest", inline: "nearest" }); });
    }
    //   毎回新しい箱に描く（読み込み中に次へ移ったとき、前の資料があとから上書きしないように）
    const box = document.createElement("div"); box.className = "kc-pvbody"; slot.replaceChildren(box);
    if (isPpt(y)) box.innerHTML = `<div class="kc-pvmsg">PowerPoint は、ここではそのまま開けません。<br>ダウンロードして開いてください（お客様に送ったリンクでは、スライドとして見られます）。<br><br><a class="kc-btn" style="text-decoration:none;display:inline-block" href="${src}" download="${esc(y.filename || "資料.pptx")}">ダウンロード</a></div>`;
    else if (isImg(y)) { box.classList.add("img"); box.innerHTML = `<img src="${src}" alt="" class="kc-pvimg" title="押すと、大きく・画面に合わせる を切り替えます" />`; box.firstChild.onclick = () => box.classList.toggle("big"); }
    else if (isText(y) || isZip(y) || isPdf(y) || !y.mime) drawSniffed(box, src, y);
    else { const f = document.createElement("iframe"); f.src = src; slot.replaceChildren(f); }
  };
  const go = (i) => { if (i < 0 || i >= list.length || i === at) return; at = i; draw(); };
  const close = () => { pv.remove(); document.removeEventListener("keydown", key); };
  const key = (ev) => { if (!pv.isConnected) { document.removeEventListener("keydown", key); return; } if (ev.key === "Escape") close(); else if (ev.key === "ArrowRight") go(at + 1); else if (ev.key === "ArrowLeft") go(at - 1); };
  pv.addEventListener("click", (ev) => {
    if (ev.target === pv || ev.target.closest("[data-pvclose]")) { close(); return; }
    const t = ev.target.closest("[data-pvi]"); if (t) { go(+t.dataset.pvi); return; }
    const g = ev.target.closest("[data-pvgo]"); if (g) go(at + +g.dataset.pvgo);
  });
  document.addEventListener("keydown", key); document.body.appendChild(pv); pv.focus({ preventScroll: true }); draw();
}
// プレビューで一緒に見られる資料：フォルダの中なら、そのフォルダの資料ぜんぶ。フォルダの外なら、カードに直接入っている資料
const groupOfDoc = (x, d) => { const inF = (y) => (y.folder && x.folders.some((f) => f.id === y.folder) ? y.folder : 0); return d ? x.docs.filter((y) => inF(y) === inF(d)) : []; };
function openLinkPv(x, b, id) { const d = { id: +id, name: b.dataset.lname, mime: b.dataset.lmime, filename: b.dataset.lfile }; const ids = String(b.dataset.lids || "").split(",").map(Number).filter(Boolean); showPreview(id, d, groupOfLink(x, ids.length ? ids : [+id], d)); }
//   リンクから開いたときは、そのリンクに入っている資料ぜんぶ（お客様に見えている順）
const groupOfLink = (x, ids, first) => ids.map((id, i) => x.docs.find((y) => y.id === id) || (String(id) === String(first.id) ? first : { id, name: `資料 ${i + 1}` }));

// ── フォルダの画面（2026-12-15 田中さん）。中の資料ごとに、プレビュー・リンクのコピー（まだなら発行してコピー）・フォルダから出す。
//   上の「フォルダ全体をリンクにしてコピー」で、中の資料をまとめて1つのトラッキングのリンクにする。宛先は kinXs の先方の担当者を入れておく（変えられる）
let sheet = null;   // { x, fid, el, to, mail }
function latestLinkFor(x, docId) {
  // その資料だけを送ったリンクのうち、いちばん新しいもの（まとめて送ったリンクは、その資料だけのリンクではないので使わない）
  return x.links.find((l) => !l.folderId && (l.docIds || []).length === 1 && l.docIds[0] === docId && l.url);
}
async function issueAndCopy(x, ids, label, folderId = null) {
  const d = await api("/api/doc-links", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ docId: ids[0], docIds: ids, kcFolderId: folderId, rows: [{ company: x.name, contact: sheet.to, email: sheet.mail }], expiry: "0" }) });
  const url = (d.links && d.links[0] && d.links[0].url) || "";
  x.links.unshift({ slug: "", url, folderId, doc: label, docId: ids[0], docIds: ids, to: sheet.to, at: new Date().toISOString(), views: 0 });
  return url;
}
async function copyText(url) { try { await navigator.clipboard.writeText(url); return true; } catch { prompt("コピーしてください", url); return false; } }
function sheetSay(m) { const st = sheet && sheet.el.querySelector("[data-sst]"); if (st) st.textContent = m; }
function renderSheet() {
  const { x, fid, el } = sheet; const f = x.folders.find((y) => y.id === fid);
  if (!f) { closeSheet(); return; }
  const ds = x.docs.filter((d) => d.folder === fid);
  el.innerHTML = `<div class="kc-shd"><button class="kc-ic" data-sclose title="戻る">${ICO.back}</button><div style="min-width:0;flex:1"><div class="kc-stitle">${ICO.folder} ${esc(f.name)}</div><div class="kc-sub">${esc(x.name)} ・ ${ds.length}件</div></div>
      <button class="kc-ic" data-sren title="名前を変える">${ICO.pen}</button><button class="kc-ic red" data-sdel title="フォルダを消す（中の資料は消さず、カードに戻します）">${ICO.trash}</button></div>
    <div class="kc-sbody">
      <div class="kc-sto"><span>宛先</span><input data-sto placeholder="先方の担当者（任意）" value="${esc(sheet.to)}" /><input data-smail placeholder="メール（任意）" value="${esc(sheet.mail)}" /></div>
      ${ds.length ? `<button class="kc-big" data-sall>${ICO.link}フォルダ全体を1つのリンクにしてコピー（${ds.length}件）</button><div class="kc-sub" style="margin:-2px 2px 0">あとからこのフォルダに入れた資料も、送ったリンクでそのまま見られます。フォルダから出すと、リンクからも消えます。</div>` : ""}
      <div class="kc-st" data-sst></div>
      <div class="kc-slist">${ds.length ? ds.map((d) => { const l = latestLinkFor(x, d.id); return `<div class="kc-sdoc">
          <div class="kc-sname">${esc(d.name)}</div>
          <div class="kc-sub">${d.size ? kb(d.size) : ""}${l ? ` ・ 前のリンク ${md(l.at)}${l.views ? `（${l.views}回開かれた）` : "（まだ開かれていない）"}` : " ・ まだリンクを出していない"}</div>
          <div class="kc-sbtns"><button class="kc-pill" data-spv="${d.id}">${ICO.eye}プレビュー</button><button class="kc-pill pri" data-scopy="${d.id}">${ICO.copy}${l ? "リンクをコピー" : "リンクを出してコピー"}</button>${l ? `<button class="kc-pill" data-snew="${d.id}" title="新しいリンクを出す（開かれた記録をこの送り先で分けたいとき）">${ICO.link}新しく出す</button>` : ""}<button class="kc-pill" data-sout="${d.id}" title="フォルダから出す（カードには残ります）">${ICO.out}出す</button></div>
        </div>`; }).join("") : '<div class="kc-empty" style="padding:8px 2px">まだ資料がありません。下の「資料を入れる」か、カードの資料・送ったリンクをつかんでこのフォルダに落としてください。</div>'}</div>
      <button class="kc-add" data-sadd>${ICO.plus}このフォルダに資料を入れる</button>
      ${(() => { const fl = x.links.filter((l) => linkFolder(x, l) === fid); return fl.length ? `<div class="kc-sec" style="margin-top:6px">送ったリンク（${fl.length}）</div><div class="kc-slist">${fl.map((l) => `<div class="kc-sdoc">
          <div class="kc-sname"><span class="kc-dot ${l.views ? "on" : ""}" style="display:inline-block;margin-right:6px"></span>${esc(l.doc)}</div>
          <div class="kc-sub">${md(l.at)} に送った${l.to ? `（${esc(l.to)}）` : ""} ・ ${l.views ? `${l.views}回開かれた（最後 ${ymd(l.viewedAt)}）` : "まだ開かれていない"}${l.folderId ? ` ・ フォルダのリンク（いま${l.bundle}点。入れた資料は自動で増えます）` : l.bundle > 1 ? ` ・ ${l.bundle}点をまとめたリンク（送ったときの中身のまま）` : ""}</div>
          <div class="kc-sbtns">${l.docId ? `<button class="kc-pill" data-slpv="${l.docId}" data-lids="${(l.docIds || []).join(",")}" data-lname="${esc(l.doc)}" data-lmime="${esc(l.mime || "")}" data-lfile="${esc(l.filename || "")}">${ICO.eye}プレビュー</button>` : ""}<button class="kc-pill pri" data-slcopy="${esc(l.url)}">${ICO.copy}リンクをコピー</button></div>
        </div>`).join("")}</div>` : ""; })()}
    </div>`;
}
function openFolderSheet(x, fid) {
  closeSheet();
  const el = document.createElement("div"); el.className = "kc-sheet";
  document.body.appendChild(el); document.body.classList.add("kc-lock");
  sheet = { x, fid, el, to: x.contact || "", mail: x.email || "" };
  renderSheet();
  el.addEventListener("input", (e) => { if (e.target.matches("[data-sto]")) sheet.to = e.target.value.trim(); if (e.target.matches("[data-smail]")) sheet.mail = e.target.value.trim(); });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b || !sheet) return;
    const { x: xx, fid: ff } = sheet;
    if (b.hasAttribute("data-sclose")) { closeSheet(); return; }
    if (b.dataset.slpv) { openLinkPv(xx, b, b.dataset.slpv); return; }
    if (b.dataset.slcopy) { const ok = await copyText(b.dataset.slcopy); sheetSay(ok ? `コピーしました（${b.dataset.slcopy}）` : ""); return; }
    if (b.dataset.spv) { const d = xx.docs.find((y) => y.id === +b.dataset.spv); showPreview(d.id, d, groupOfDoc(xx, d)); return; }
    if (b.hasAttribute("data-sadd")) { addFor = xx.id; addFolder = ff; $("kcFile").click(); return; }
    try {
      if (b.hasAttribute("data-sall")) {
        const ds = xx.docs.filter((d) => d.folder === ff); const f = xx.folders.find((y) => y.id === ff);
        b.disabled = true; sheetSay("リンクを出しています…");
        const url = await issueAndCopy(xx, ds.map((d) => d.id), `フォルダ「${f ? f.name : ""}」`, ff);
        const ok = await copyText(url); renderSheet(); sheetSay(ok ? `フォルダ全体のリンクをコピーしました：${url}` : `リンクを出しました：${url}`);
        return;
      }
      if (b.dataset.scopy || b.dataset.snew) {
        const id = +(b.dataset.scopy || b.dataset.snew); const d = xx.docs.find((y) => y.id === id); const l = b.dataset.scopy ? latestLinkFor(xx, id) : null;
        b.disabled = true; let url = l && l.url;
        if (!url) { sheetSay("リンクを出しています…"); url = await issueAndCopy(xx, [id], d ? d.name : "資料"); }
        const ok = await copyText(url); renderSheet(); sheetSay(`${ok ? "コピーしました" : "リンクです"}：${d ? d.name : "資料"}（${url}）`);
        return;
      }
      if (b.dataset.sout) {
        const nl = xx.links.filter((l) => l.folderId === ff).length; if (nl && !confirm(`この資料をフォルダから出すと、送ったフォルダのリンク（${nl}本）でも見られなくなります。出しますか？`)) return;
        await api(`/api/kincloud/companies/${encodeURIComponent(xx.id)}/docs/${+b.dataset.sout}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: null }) });
        const d = xx.docs.find((y) => y.id === +b.dataset.sout); if (d) d.folder = null; renderSheet(); render(); sheetSay("フォルダから出しました（カードには残っています）");
        return;
      }
      if (b.hasAttribute("data-sren")) {
        const f = xx.folders.find((y) => y.id === ff); const name = (prompt("フォルダの新しい名前", f ? f.name : "") || "").trim(); if (!name || !f) return;
        await api(`/api/kincloud/folders/${f.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }); f.name = name; renderSheet(); render();
        return;
      }
      if (b.hasAttribute("data-sdel")) {
        const f = xx.folders.find((y) => y.id === ff); if (!f || !confirm(`フォルダ「${f.name}」を消しますか？\\n中の資料は消えず、カードに戻ります。送ったリンクは、いまの中身のまま残ります（このあと入れた資料は増えません）。`)) return;
        await api(`/api/kincloud/folders/${f.id}`, { method: "DELETE" }); xx.folders = xx.folders.filter((y) => y.id !== f.id); xx.docs.forEach((d) => { if (d.folder === f.id) d.folder = null; }); closeSheet(); render();
        return;
      }
    } catch (err) { b.disabled = false; sheetSay(`できませんでした：${err.message}`); }
  });
}
function closeSheet() { if (sheet) { sheet.el.remove(); sheet = null; document.body.classList.remove("kc-lock"); } }

document.addEventListener("click", async (e) => {
  const fs = e.target.closest("[data-fsheet]"); if (fs && !drag) { openFolderSheet(itemOf(fs), +fs.dataset.fsheet); return; }
  const b = e.target.closest("button,[data-fopen]"); if (!b || !b.closest(".kc-card")) return;
  if (b.dataset.add) { addFor = b.dataset.add; addFolder = b.dataset.addf ? +b.dataset.addf : null; $("kcFile").click(); return; }
  if (b.dataset.fopen) { const id = +b.dataset.fopen; if (openFolders.has(id)) openFolders.delete(id); else openFolders.add(id); render(); return; }
  if (b.dataset.fnew) {
    const x = itemOf(b); const name = (prompt("フォルダの名前（例：提案資料・マニュアル）") || "").trim(); if (!name) return;
    try { const r = await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/folders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      x.folders.push({ id: r.folder.id, name: r.folder.name }); openFolders.add(r.folder.id); render(); } catch (err) { stOf(b).textContent = `フォルダを作れませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.fren) {
    const x = itemOf(b); const f = x.folders.find((y) => y.id === +b.dataset.fren); const name = (prompt("フォルダの新しい名前", f ? f.name : "") || "").trim(); if (!name || !f) return;
    try { await api(`/api/kincloud/folders/${f.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }); f.name = name; render(); } catch (err) { stOf(b).textContent = `名前を変えられませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.fdel) {
    const x = itemOf(b); const f = x.folders.find((y) => y.id === +b.dataset.fdel); if (!f) return;
    if (!confirm(`フォルダ「${f.name}」を消しますか？\n中の資料は消えず、カードに戻ります。送ったリンクは、いまの中身のまま残ります（このあと入れた資料は増えません）。`)) return;
    try { await api(`/api/kincloud/folders/${f.id}`, { method: "DELETE" }); x.folders = x.folders.filter((y) => y.id !== f.id); x.docs.forEach((d) => { if (d.folder === f.id) d.folder = null; }); render(); } catch (err) { stOf(b).textContent = `消せませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.mv) {
    // フォルダに移す：その資料の下に、行き先を選ぶ欄を出す
    const x = itemOf(b); const d = x.docs.find((y) => y.id === +b.dataset.mv); const box = b.closest(".kc-card").querySelector(`[data-issuebox="d:${b.dataset.mv}"]`);
    if (!box.hidden && box.dataset.mode === "mv") { box.hidden = true; return; }
    box.hidden = false; box.dataset.mode = "mv";
    box.innerHTML = `<div class="r" style="align-items:center"><select data-mvto style="flex:1;border:1px solid #dfe8e3;border-radius:10px;padding:7px 9px;font:inherit"><option value="">フォルダの外（カードの直下）</option>${x.folders.map((f) => `<option value="${f.id}" ${d && d.folder === f.id ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select><button class="kc-btn" data-mvgo="${b.dataset.mv}">移す</button></div>`;
    return;
  }
  if (b.dataset.mvgo) {
    const x = itemOf(b); const box = b.closest(".kc-issue"); const fid = box.querySelector("[data-mvto]").value ? +box.querySelector("[data-mvto]").value : null;
    try { await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/docs/${encodeURIComponent(b.dataset.mvgo)}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: fid }) });
      const d = x.docs.find((y) => y.id === +b.dataset.mvgo); if (d) d.folder = fid; if (fid) openFolders.add(fid); render(); } catch (err) { stOf(b).textContent = `移せませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.lin) {
    // 前に送ったリンクの資料を、このカード（またはフォルダ）に入れる（2026-12-15 田中さん「フォルダは過去に送ったリンクに格納されている資料も入れれるように」）
    const x = itemOf(b); const box = b.closest(".kc-row").nextElementSibling;
    if (!box.hidden) { box.hidden = true; return; }
    box.hidden = false;
    const n = b.dataset.lin.split(",").length;
    box.innerHTML = `${n > 1 ? `<div class="kc-st">このリンクの資料 ${n} 件をまとめて入れます</div>` : ""}<div class="r" style="align-items:center"><select data-linto style="flex:1;min-width:0;border:1px solid #dfe8e3;border-radius:10px;padding:7px 9px;font:inherit"><option value="">カード（フォルダの外）</option>${x.folders.map((f) => `<option value="${f.id}" ${openFolders.has(f.id) ? "selected" : ""}>フォルダ「${esc(f.name)}」</option>`).join("")}</select><button class="kc-btn" data-lingo="${esc(b.dataset.lin)}">入れる</button></div>`;
    return;
  }
  if (b.dataset.lingo) {
    const x = itemOf(b); const box = b.closest(".kc-issue"); const fid = box.querySelector("[data-linto]").value ? +box.querySelector("[data-linto]").value : null;
    const ids = b.dataset.lingo.split(",").map(Number).filter(Boolean); b.disabled = true;
    try {
      for (const id of ids) {
        await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/attach`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ docId: id, folderId: fid }) });
      }
      if (fid) openFolders.add(fid);
      // 名前・大きさ・種類を正しく出すため、読み直す（開いていたフォルダはそのまま）
      const keepId = x.id; await load();
      const st = document.querySelector(`.kc-card[data-id="${CSS.escape(keepId)}"] [data-st]`); if (st) st.textContent = "入れました";
    } catch (err) { b.disabled = false; stOf(b).textContent = `入れられませんでした：${err.message}`; }
    return;
  }
  if (b.hasAttribute("data-more")) { b.previousElementSibling.hidden = false; b.remove(); return; }
  if (b.dataset.copy) { try { await navigator.clipboard.writeText(b.dataset.copy); stOf(b).textContent = "リンクをコピーしました"; } catch { prompt("コピーしてください", b.dataset.copy); } return; }
  if (b.dataset.lpv) { openLinkPv(itemOf(b), b, b.dataset.lpv); return; }
  if (b.dataset.pv) { const x = itemOf(b); const d = x.docs.find((y) => String(y.id) === b.dataset.pv); showPreview(b.dataset.pv, d, groupOfDoc(x, d)); return; }
  if (b.dataset.detach) {
    const x = itemOf(b); const d = x.docs.find((y) => String(y.id) === b.dataset.detach);
    if (!confirm(`「${d ? d.name : "この資料"}」をこのカードから外しますか？\n資料そのものと、送ったリンク・閲覧の記録は残ります。`)) return;
    try { await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/docs/${encodeURIComponent(b.dataset.detach)}/detach`, { method: "POST" }); x.docs = x.docs.filter((y) => String(y.id) !== b.dataset.detach); render(); } catch (err) { stOf(b).textContent = `外せませんでした：${err.message}`; }
    return;
  }
  if (b.dataset.issue) {
    // 宛先（先方の担当者）は kinXs の企業情報から入れておく。変えてもよい
    const x = itemOf(b); const box = b.closest(".kc-card").querySelector(`[data-issuebox="${b.dataset.issue}"]`);
    if (!box.hidden && box.dataset.mode === "issue") { box.hidden = true; return; }
    box.hidden = false; box.dataset.mode = "issue";
    const n = idsOf(x, b.dataset.issue).length;
    box.innerHTML = `${b.dataset.issue.startsWith("f:") ? `<div class="kc-st">${esc(nameOf(x, b.dataset.issue))}の資料 ${n} 件を、1つのリンクにまとめて発行します</div>` : ""}<div class="r"><input data-to placeholder="先方の担当者（任意）" value="${esc(x.contact)}" /><input data-mail placeholder="メール（任意）" value="${esc(x.email)}" /></div>
      <div class="r" style="align-items:center"><button class="kc-btn" data-go="${b.dataset.issue}">リンクを発行</button><span class="kc-st" data-ist></span></div>`;
    return;
  }
  if (b.dataset.go) {
    const x = itemOf(b); const box = b.closest(".kc-issue"); const st = box.querySelector("[data-ist]");
    const ids = idsOf(x, b.dataset.go); if (!ids.length) { st.textContent = "フォルダに資料がありません"; return; }
    b.disabled = true; st.textContent = "発行中…";
    const to = box.querySelector("[data-to]").value.trim(), mail = box.querySelector("[data-mail]").value.trim();
    try {
      const d = await api("/api/doc-links", { method: "POST", headers: { "content-type": "application/json" },
        // 期限は付けない（資料トラッキングと同じ。25MB を超える資料だけ、サーバー側で1週間になる）。フォルダは中の資料を1つのリンクにまとめる
        body: JSON.stringify({ docId: ids[0], docIds: ids, kcFolderId: b.dataset.go.startsWith("f:") ? +b.dataset.go.slice(2) : null, rows: [{ company: x.name, contact: to, email: mail }], expiry: "0" }) });
      const url = (d.links && d.links[0] && d.links[0].url) || "";
      box.innerHTML = `<div class="r"><input readonly value="${esc(url)}" /><button class="kc-btn" data-copy="${esc(url)}">コピー</button></div><div class="kc-st">発行しました。このリンクを先方に送ってください。開かれると記録されます。</div>`;
      const inp = box.querySelector("input"); inp.focus(); inp.select();
      try { await navigator.clipboard.writeText(url); box.querySelector(".kc-st").textContent = "発行して、リンクをコピーしました。先方に送ってください。開かれると記録されます。"; } catch {}
      x.links.unshift({ slug: "", url, doc: nameOf(x, b.dataset.go), to, at: new Date().toISOString(), views: 0 });
    } catch (err) { b.disabled = false; st.textContent = `発行できませんでした：${err.message}`; }
  }
});

// 資料を登録する。25MB までは kinbot に、それより大きいもの（1GB まで）は入れた人の Google ドライブに置く（資料トラッキングと同じ仕組み）
async function uploadOne(f, onProg) {
  const name = f.name.replace(/\.[a-z0-9]{1,5}$/i, "");
  if (f.size <= SMALL) {
    const fd = new FormData(); fd.append("file", f); fd.append("name", name); fd.append("template", "false");
    return (await api("/api/docs", { method: "POST", body: fd })).doc;
  }
  if (f.size > BIG_MAX) throw new Error("1GB を超えています");
  const sd = await api("/api/docs/big/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ filename: f.name, size: f.size, name, template: "false" }) });
  let off = 0;
  while (off < f.size) {
    let d = null, tries = 0;
    for (;;) {   // 電波が一瞬切れても、同じところから3回まで送り直す
      try {
        const r = await fetch(`/api/docs/big/${sd.id}?offset=${off}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: f.slice(off, off + sd.chunk) });
        d = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(d.error || "送れませんでした"), { stop: r.status < 500 });
        break;
      } catch (err) { if (err.stop || ++tries >= 3) throw err; await new Promise((ok) => setTimeout(ok, 1500 * tries)); }
    }
    if (d.doc) return d.doc;
    off = Number(d.next) || 0; onProg(off / f.size);
  }
  throw new Error("最後まで送れませんでした。もう一度お試しください");
}

// 画面の下に出すお知らせ（スマホでも、入れているところ・入れられなかった理由が必ず見えるように）（2026-12-16 田中さん「開くってやっても格納されない」）
function toast(m, keep) {
  let t = document.querySelector(".kc-toast"); if (!t) { t = document.createElement("div"); t.className = "kc-toast"; document.body.appendChild(t); }
  t.textContent = m; t.hidden = false; clearTimeout(toast._t); if (!keep) toast._t = setTimeout(() => { t.hidden = true; }, 5000);
}
// 種類（mime）から拡張子を出す。iPhone では名前に拡張子が付かないことがあるため
const EXT_OF = { "application/pdf": "pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx", "application/vnd.ms-powerpoint": "ppt", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "application/vnd.ms-excel": "xls", "image/png": "png", "image/jpeg": "jpg", "application/zip": "zip", "video/mp4": "mp4", "video/quicktime": "mov" };
$("kcFile").addEventListener("change", async (e) => {
  let files = [...(e.target.files || [])]; e.target.value = "";
  const x = items.find((y) => y.id === addFor);
  if (!files.length) { toast("ファイルが届きませんでした。もう一度選んでください（Google ドライブ・iCloud のファイルは、先に端末に読み込まれるまで少し待ってください）"); return; }
  if (!x) { toast("どの会社に入れるかが分からなくなりました。ページを開き直して、もう一度お試しください"); return; }
  const folder = addFolder;
  const say = (m, keep) => { const st = document.querySelector(`.kc-card[data-id="${CSS.escape(x.id)}"] [data-st]`); if (st) st.textContent = m; if (sheet && sheet.x === x) sheetSay(m); toast(m, keep); };
  files = files.map((f) => { if (OK_EXT.test(f.name) || !EXT_OF[f.type]) return f; try { return new File([f], `${f.name}.${EXT_OF[f.type]}`, { type: f.type }); } catch { return f; } });
  for (const f of files) {
    if (/\.(gslides|gdoc|gsheet)$/i.test(f.name)) { say(`「${f.name}」は Google スライド・ドキュメントのままなので入れられません。Google ドライブで PowerPoint か PDF としてダウンロードしてから入れてください`); continue; }
    if (!OK_EXT.test(f.name)) { say(`「${f.name}」は入れられない種類です（PDF・PowerPoint・Excel・画像・zip・テキスト・動画・音声が使えます）`); continue; }
    if (!f.size) { say(`「${f.name}」の中身が空でした。iCloud・Google ドライブのファイルは、端末に読み込まれてからもう一度選んでください`); continue; }
    try {
      say(`「${f.name}」を入れています…${f.size > SMALL ? "（大きい資料なので少し時間がかかります。このページを閉じないでください）" : ""}`, true);
      const doc = await uploadOne(f, (p) => say(`「${f.name}」を送っています… ${Math.floor(p * 100)}%（このページを閉じないでください）`, true));
      await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/attach`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ docId: doc.id, folderId: folder }) });
      x.docs.unshift({ id: doc.id, name: doc.name, filename: f.name, mime: doc.mime || "", size: f.size, at: new Date().toISOString(), folder });
      if (folder) openFolders.add(folder);
    } catch (err) { say(`「${f.name}」を入れられませんでした：${err.message}`); return; }
  }
  render(); if (sheet && sheet.x === x) renderSheet();
  const nl = folder ? x.links.filter((l) => l.folderId === folder).length : 0;
  say(nl ? `資料を入れました。送ったフォルダのリンク（${nl}本）でも、もう見られます` : "資料を入れました");
});

// ── つかんでフォルダに入れる（2026-12-15 田中さん「過去のリンクもしくは資料を掴んでファイルに入れることができるように」）
//   パソコンはそのままドラッグ、スマホは行を長押し（0.35秒）してから動かす。長押しの前に指が動いたら、ふつうのスクロールにする。
//   落とせる先は、同じ会社のカードのフォルダと「資料」の見出し（フォルダの外）。資料は移す、送ったリンクはその資料をカードに入れる
let drag = null;   // { el, kind, ids, card, ghost, over, timer, sx, sy, started, pid }
function dragStart() {
  const d = drag; d.started = true;
  const r = d.el.getBoundingClientRect();
  d.ghost = d.el.cloneNode(true); d.ghost.className = "kc-row kc-ghost"; d.ghost.style.width = `${r.width}px`;
  document.body.appendChild(d.ghost); d.el.classList.add("kc-dragging"); document.body.classList.add("kc-nosel");
  if (navigator.vibrate) try { navigator.vibrate(15); } catch {}
}
function dragMove(x, y) {
  const d = drag; if (!d || !d.started) return;
  d.ghost.style.left = `${x - 20}px`; d.ghost.style.top = `${y - 18}px`;
  d.ghost.style.display = "none"; const t = document.elementFromPoint(x, y); d.ghost.style.display = "";
  const zone = t && t.closest("[data-drop]");
  const ok = zone && zone.closest(".kc-card") === d.card ? zone : null;
  if (d.over && d.over !== ok) d.over.classList.remove("kc-over");
  d.over = ok; if (ok) ok.classList.add("kc-over");
  // 画面の上下の端に来たら、少しずつスクロールする
  if (y < 60) window.scrollBy(0, -12); else if (y > window.innerHeight - 60) window.scrollBy(0, 12);
}
async function dragEnd() {
  const d = drag; drag = null; if (!d) return;
  clearTimeout(d.timer);
  if (!d.started) return;
  d.ghost.remove(); d.el.classList.remove("kc-dragging"); document.body.classList.remove("kc-nosel");
  if (!d.over) return;
  d.over.classList.remove("kc-over");
  const fid = +d.over.dataset.drop || null;
  const x = items.find((y) => y.id === d.card.dataset.id); if (!x) return;
  const st = d.card.querySelector("[data-st]");
  try {
    if (d.kind === "doc") {
      const doc = x.docs.find((y) => y.id === d.ids[0]); if (doc && (doc.folder || null) === fid) return;
      await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/docs/${d.ids[0]}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: fid }) });
      if (doc) doc.folder = fid; if (fid) openFolders.add(fid); render();
    } else {
      if (st) st.textContent = "入れています…";
      for (const id of d.ids) await api(`/api/kincloud/companies/${encodeURIComponent(x.id)}/attach`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ docId: id, folderId: fid }) });
      if (fid) openFolders.add(fid);
      await load();
    }
    const st2 = document.querySelector(`.kc-card[data-id="${CSS.escape(x.id)}"] [data-st]`);
    if (st2) st2.textContent = fid ? `フォルダ「${(x.folders.find((f) => f.id === fid) || {}).name || ""}」に入れました` : "カードに入れました（フォルダの外）";
  } catch (err) { if (st) st.textContent = `入れられませんでした：${err.message}`; }
}
document.addEventListener("pointerdown", (e) => {
  const el = e.target.closest("[data-drag]"); if (!el || e.target.closest("button,a,input,select")) return;
  if (e.button && e.button !== 0) return;
  const [kind, v] = el.dataset.drag.split(":");
  drag = { el, kind, ids: v.split(",").map(Number).filter(Boolean), card: el.closest(".kc-card"), sx: e.clientX, sy: e.clientY, started: false, pid: e.pointerId };
  // マウスはすぐ動かせる。指は長押ししてから（そのまま動かしたらスクロール）
  if (e.pointerType === "mouse") drag.mouse = true;
  else drag.timer = setTimeout(() => { if (drag && !drag.started) { dragStart(); dragMove(drag.sx, drag.sy); } }, 350);
});
document.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.started) {
    const moved = Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy);
    if (drag.mouse && moved > 6) dragStart();
    else if (!drag.mouse && moved > 10) { clearTimeout(drag.timer); drag = null; return; }
    else return;
  }
  dragMove(e.clientX, e.clientY);
});
// 指で動かしている間は、画面がスクロールしないようにする（長押しで掴んだあとだけ）
document.addEventListener("touchmove", (e) => { if (drag && drag.started) e.preventDefault(); }, { passive: false });
document.addEventListener("pointerup", () => { dragEnd(); });
document.addEventListener("pointercancel", () => { if (drag && drag.started) dragEnd(); else if (drag) { clearTimeout(drag.timer); drag = null; } });
// 長押しで出る文字選択・メニューを出さない（つかむ操作とぶつかるため）
document.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-drag]")) e.preventDefault(); });

let qT = 0;
$("kcQ").addEventListener("input", () => { clearTimeout(qT); qT = setTimeout(() => { shown = 40; render(); }, 150); });
if (window.top !== window) document.querySelector(".kc-top h1").style.display = "none";   // kinXs の中では上に「kincloud」と出ているので、二重に出さない
load();
