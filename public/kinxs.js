// kinXs と、そのコピー（kincs：/kincs）で同じ画面を使う。ページの移動先はここで切りかえる（2026-11-07）
const KX_BASE = window.KX_COPY ? "/kincs" : "/kinxs";
// 電話番号は Zoom Phone でかける（Zoom の連携が入っていれば zoomphonecall://、無ければ tel:）（2026-11-09 田中さん「kincs・販売管理など kincall 以外の人も Zoom Phone を」）
let KX_ZOOM = true;
fetch("/api/zoom-phone/status").then((r) => r.json()).then((z) => { KX_ZOOM = !!(z && z.設定済み && z.接続 !== false && z.clickToCall !== false); }).catch(() => {});
function kxTelLink(v) {
  const s = String(v || "").trim(); const d = s.replace(/[^0-9+]/g, "");
  if (!d) return esc(s);
  // 「端末」のリンクはやめ、📞 は1つだけ（2026-11-10 田中さん）
  return KX_ZOOM ? `<a href="zoomphonecall://${esc(d)}" class="kx-zcall" title="Zoom Phone でかける">📞 ${esc(s)}</a>` : `<a href="tel:${esc(d)}">📞 ${esc(s)}</a>`;
}
// kinXs 更新管理（更新月×更新確度）
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const RANKS = [["S", "更新確定"], ["A", "更新予定"], ["B", "検討中"], ["C", "解約検討"], ["Z", "未設定"], ["F", "解約企業"]];
//   Z は「まだ確度を決めていない」の印で、段としては使っていない。画面では「未」と出す（2026-12-27 田中さん「Zとか使っていないステージが残っている」）。中の値は Z のまま
const kxRk = (r) => (!r || r === "Z" ? "未" : r);
let data = null;
async function api(url, opts = {}) {
  // kincs（コピー）から呼ぶときは、その印を付ける（kincs だけに保存した内容を重ねて返してもらう）
  const r = await fetch(url, { headers: { "content-type": "application/json", ...(window.KX_COPY ? { "x-kx-app": "kincs" } : {}) }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `エラー（${r.status}）`);
  return d;
}
// CS担当は苗字だけにそろえる（「鶴川」「鶴川 夏海」「久野沙織」などが混ざっていても、同じ人は1つに）
function kxSurnameMap(names) {
  const base = (n) => String(n || "").normalize("NFKC").trim().split(/[\s　]+/)[0];
  const bases = [...new Set(names.map(base).filter(Boolean))].sort((a, b) => a.length - b.length);
  const map = new Map();
  for (const n of names) {
    const b = base(n); if (!b) continue;
    const shorter = bases.find((x) => x !== b && x.length >= 2 && b.startsWith(x));
    map.set(n, shorter || (b.length >= 4 && /^[\p{Script=Han}]{2}/u.test(b) && !/[\s　]/.test(String(n).trim()) ? b.slice(0, 2) : b));
  }
  return map;
}
let kxSur = new Map();
// 苗字：早見表（kxSur）に無い名前でも、空白の無い漢字4文字以上の名前は頭の2文字にする（「皆葉優ブラッド」→「皆葉」）（2026-11-07：ホームで苗字とフルネームが混ざっていた）
const kxSurname = (n) => { if (!n) return ""; if (kxSur.has(n)) return kxSur.get(n); const t = String(n).normalize("NFKC").trim(); const b = t.split(/[\s　]+/)[0]; return /[\s　]/.test(t) ? b : (b.length >= 4 && /^[\p{Script=Han}]{2}/u.test(b) ? b.slice(0, 2) : b); };
// 検索：入れた文字を含む会社を全部出す（大文字・小文字、カタカナ・ひらがな、全角・半角、空白・記号の違いは気にしない。空白で区切ると全部を含むもの）
function kxNormQ(t) {
  return String(t || "").normalize("NFKC").toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s・\-ー‐－_.,，、。()（）「」『』【】\[\]'"’”&＆/／]/g, "");
}
function kxMatch(qRaw, ...fields) {
  const terms = String(qRaw || "").normalize("NFKC").split(/[\s　]+/).map(kxNormQ).filter(Boolean);
  if (!terms.length) return true;
  const hay = kxNormQ(fields.flat().filter(Boolean).join(" "));
  return terms.every((t) => hay.includes(t));
}
const ymLabel = (ym) => ym ? `${ym.slice(0, 4)}/${ym.slice(5, 7)}` : "未定";
function addMonths(ym, n) { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }
async function load() {
  try { data = await api("/api/kinxs/renewals"); render(); }
  catch (e) { $("kxTable").innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; }
}
function render() {
  const d = data; if (!d) return;
  if ($("kxDays")) $("kxDays").textContent = d.warnDays;
  // CS担当の選択肢
  const sel = $("kxCs"), cur = sel.value;
  kxSur = kxSurnameMap(d.items.map((x) => x.cs).filter(Boolean));
  const css = [...new Set(d.items.map((x) => kxSurname(x.cs)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  sel.innerHTML = `<option value="">CS担当：全員</option>` + css.map((c) => `<option ${c === cur ? "selected" : ""}>${esc(c)}</option>`).join("") + `<option value="__none" ${cur === "__none" ? "selected" : ""}>CS担当：未定</option>`;
  const q = $("kxQ").value || "";
  // DOC更新管理の対象は、受注商品に「アチコチバース」が入っている会社だけ（2026-11-06 久野さん）
  //   oVice がまだ契約中の会社も出す（DOC の商品が無くても）（2026-12-03 田中さん）
  const items = d.items.filter((x) => (kxTrackGet() === "oVice" ? kxTrackOk(x) : ((kxIsAchiX(x) && kxTrackOk(x)) || (x.ovice && x.ovice.active && kxTrackGet() !== "SNS"))) && kxMatch(q, x.name, x.formerNames || [], x.cs, x.fs, x.products) && (!sel.value || (sel.value === "__none" ? !x.cs : kxSurname(x.cs) === sel.value)));
  // KPI（90日以内）
  const near = items.filter((x) => x.left != null && x.left >= -31 && x.left <= d.warnDays && x.rank !== "F");
  const warn = near.filter((x) => x.warn);
  const kpis = [
    { l: "3か月以内に更新月", v: `${near.length}社`, s: `今日から${d.warnDays}日以内に更新月が来る会社（解約企業を除く）。うち確度B以下 ${warn.length}社` },
    { l: "うち要注意（確度B以下）", v: `${warn.length}社`, s: `確度が未設定の会社が ${warn.filter((x) => x.rank === "Z").length}社`, st: "color:#7A3300" },
    { l: "うち更新確定・予定（S・A）", v: `${near.filter((x) => ["S", "A"].includes(x.rank)).length}社`, s: `3か月以内に更新月が来る ${near.length}社のうち、確度がSかA`, st: "color:#0A5440" },
    { l: "解約検討（C）", v: `${items.filter((x) => x.rank === "C").length}社`, s: items.filter((x) => x.rank === "C").slice(0, 2).map((x) => x.name).join("・") || "—", st: "color:#8C1F1F" },
  ];
  $("kxKpis").innerHTML = kpis.map((k) => `<div class="kx-kpi" title="${esc(k.s)}"><div class="l">${esc(k.l)}</div><div class="v" style="${k.st || ""}">${esc(k.v)}</div><div class="s">${esc(k.s)}</div></div>`).join("");
  if (kxRenewV2(items)) return;   // UI刷新（第1弾）：今月・来月・再来月のカード＋解約企業＋更新表の窓
  // ===== 案2：月ごとの行に、会社をチップで並べる =====
  const flt = window.__kxFilter || "all";
  const myName = window.__kxMe || "";
  // 確度で絞る（凡例の S〜F を押す。複数選べる、もう一度押すと外す）
  const rsel = window.__kxRanks || new Set();
  const shown = items.filter((x) => (flt === "all" ? true : flt === "warn" ? x.warn : flt === "mine" ? (myName && String(x.cs || "").replace(/\s/g, "").includes(myName.replace(/\s/g, ""))) : flt === "Z" ? x.rank === "Z" : true) && (!rsel.size || rsel.has(x.rank)));
  // 更新月を過ぎた会社も、いつも出す（いちばん古い更新月から）
  const start = [items.map((x) => x.renew).filter(Boolean).sort()[0], addMonths(d.thisMonth, -1)].filter(Boolean).sort()[0];
  const months = []; for (let m = start; m <= addMonths(d.thisMonth, 12); m = addMonths(m, 1)) months.push(m);
  const noMonth = shown.filter((x) => !x.renew);
  const rows = months.map((m) => ({ m, list: shown.filter((x) => x.renew === m) })).filter((r) => r.list.length || (r.m >= d.thisMonth && r.m <= addMonths(d.thisMonth, 3)));
  const rankOrder = { S: 0, A: 1, B: 2, C: 3, Z: 4, F: 5 };
  const RC = { S: "#0E6B4E", A: "#178A66", B: "#E0A100", C: "#C43D3D", Z: "#9AA8B8", F: "#3A3F3D" };
  const mono1 = (n) => String(n || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人|学校法人)\s*/, "").trim().slice(0, 1) || "？";
  // 会社のチップ：左の色の帯＝確度、ロゴ、会社名。要注意は小さな橙の点だけ（枠で光らせない）
  const chip = (x) => `<button type="button" class="kx-chipco v2" data-rk="${esc(x.rank)}" style="--rc:${RC[x.rank] || "#9AA8B8"}" draggable="true" data-id="${esc(x.id)}" title="${esc(`${x.name}${(x.formerNames || []).length ? `（旧：${x.formerNames.join("・")}）` : ""}\n確度 ${kxRk(x.rank)}・CS ${kxSurname(x.cs) || "未定"}${x.estimated ? "・終了日は推定" : ""}${x.warn ? "\n要注意（更新月が近いのに確度がB以下）" : ""}\n押すと詳細／ドラッグで確度・更新月を変える／右クリックで確度を選ぶ`)}">`
    + `<span class="lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" data-mono="${esc(mono1(x.name))}" />` : esc(mono1(x.name))}</span>`
    + `<span class="nm">${esc(x.name)}${kxArTag(x)}${kxOvTag(x)}</span><span class="rk">${kxRk(x.rank)}</span>${x.warn ? '<i class="dot" aria-label="要注意"></i>' : ""}</button>`;
  const rowHtml = (m, list, label, dl, cls) => `<div class="kx-mrow v2 ${cls}" data-month="${esc(m || "")}">
      <div class="kx-mhead"><b>${esc(label)}</b><span class="pill">${esc(dl)}</span><div class="n">${list.length}社</div></div>
      <div class="kx-chips2">${list.sort((a, b) => (rankOrder[a.rank] - rankOrder[b.rank]) || a.name.localeCompare(b.name, "ja")).map(chip).join("") || '<span class="kx-note">この月の会社はありません</span>'}</div></div>`;
  const rowsInfo = rows.map((r) => {
    const left = Math.round((Date.parse(`${r.m}-01T00:00:00+09:00`) - Date.now()) / 86400000);
    const isNow = r.m === d.thisMonth;
    const cls = isNow ? "now" : left < 0 ? "past" : left <= d.warnDays ? "warn" : "";
    return { ...r, html: rowHtml(r.m, r.list, ymLabel(r.m), isNow ? "今月" : left < 0 ? `${-left}日過ぎ` : `あと${left}日`, cls), past: !isNow && left < 0 };
  });
  const pastRows = rowsInfo.filter((r) => r.past), nextRows = rowsInfo.filter((r) => !r.past);
  const pastN = pastRows.reduce((a, r) => a + r.list.length, 0), nextN = nextRows.reduce((a, r) => a + r.list.length, 0);
  const pastOpen = window.__kxPastOpen !== false;
  // 更新月を過ぎた会社は、月ごとの行にせず、1つの箱にまとめて並べる（チップに月を小さく付ける）。行が長くなって見づらかったので（2026-10-27）
  const pastChips = pastRows.slice().sort((a2, b2) => String(a2.m).localeCompare(String(b2.m))).flatMap((r) => r.list.slice().sort((a3, b3) => (rankOrder[a3.rank] - rankOrder[b3.rank]) || a3.name.localeCompare(b3.name, "ja")).map((x) => chip(x).replace('<span class="nm">', `<span class="mo">${esc(String(r.m).slice(2).replace("-", "/"))}</span><span class="nm">`)));
  const body = (pastRows.length ? `<div class="kx-sec-h past kx-band" data-past-toggle role="button" tabindex="0"><span>${pastOpen ? "▾" : "▸"}</span>更新月を過ぎた会社<em>${pastN}社</em><small>古い月から・チップの左が更新月／押すとたたむ・開く</small></div>${pastOpen ? `<div class="kx-mrow v2 past kx-pastbox" data-month=""><div class="kx-chips2">${pastChips.join("")}</div></div>` : ""}` : "")
    + `<div class="kx-sec-h kx-band next">これからの更新<em>${nextN}社</em></div>${nextRows.map((r) => r.html).join("")}`
    + (noMonth.length ? `<div class="kx-sec-h">更新月が未定<em>${noMonth.length}社</em></div>${rowHtml("", noMonth, "未定", "契約終了日が無い", "past")}` : "");
  const fcount = { warn: items.filter((x) => x.warn).length, all: items.length, Z: items.filter((x) => x.rank === "Z").length, mine: myName ? items.filter((x) => String(x.cs || "").replace(/\s/g, "").includes(myName.replace(/\s/g, ""))).length : 0 };
  const fbtn = (k, t) => `<button type="button" class="kx-chip ${flt === k ? "on" : ""}" data-flt="${k}">${t} ${fcount[k]}</button>`;
  const rcount = {}; for (const x of items) rcount[x.rank] = (rcount[x.rank] || 0) + 1;
  const legend = RANKS.map(([k, l]) => `<button type="button" class="kx-drop v2 ${rsel.has(k) ? "on" : ""} ${rsel.size && !rsel.has(k) ? "dim" : ""}" style="--rc:${RC[k]}" data-rank-drop="${k}" data-rank-pick="${k}" aria-pressed="${rsel.has(k)}" title="押すと「${esc(l)}」の会社だけを出します（もう一度押すと外す）。会社をここにドラッグすると「${esc(l)}」になります"><span class="kx-rank r-${k}">${kxRk(k)}</span>${esc(l)}<span class="kx-rc">${rcount[k] || 0}</span></button>`).join("")
    + (rsel.size ? `<button type="button" class="kx-chip" data-rank-clear style="height:28px">外す</button>` : "");
  const trk = kxTrackSeg(() => render());
  $("kxTable").innerHTML = d.items.length ? `<div class="kx-tools"><div class="f">${trk.html}${fbtn("all", "すべて")}${fbtn("warn", "要注意だけ")}${myName ? fbtn("mine", "自分の担当") : ""}</div><div class="r">${legend}</div></div>
    <div class="kx-mrows">${body || '<div class="kx-empty">当てはまる会社がありません</div>'}</div>` : `<div class="kx-empty">まだ会社がありません。「SFから取り込み直す」を押すと、申込書回収（06）以降の、空間デザイン制作かアチコチバースの商談から取り込みます。</div>`;
  trk.wire($("kxTable"));
  document.querySelectorAll("#kxTable img[data-mono]").forEach((im) => im.addEventListener("error", () => { const p0 = im.parentNode; p0.textContent = im.dataset.mono; }));
  const pt = document.querySelector("#kxTable [data-past-toggle]"); if (pt) pt.addEventListener("click", () => { window.__kxPastOpen = !(window.__kxPastOpen !== false); render(); });

  const box = $("kxTable");
  kxFitRows();
  box.querySelectorAll("[data-flt]").forEach((b) => b.addEventListener("click", () => { window.__kxFilter = b.dataset.flt; render(); }));
  box.querySelectorAll("[data-rank-pick]").forEach((b) => b.addEventListener("click", () => {
    const set = window.__kxRanks || (window.__kxRanks = new Set());
    const k = b.dataset.rankPick; if (set.has(k)) set.delete(k); else set.add(k); render();
  }));
  const rc = box.querySelector("[data-rank-clear]"); if (rc) rc.addEventListener("click", () => { window.__kxRanks = new Set(); render(); });
  box.querySelectorAll(".kx-chipco").forEach((b) => {
    b.addEventListener("click", () => openDetail(b.dataset.id));
    b.addEventListener("contextmenu", (e) => { e.preventDefault(); kxRankMenu(b.dataset.id, e.clientX, e.clientY); });
    b.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", b.dataset.id); e.dataTransfer.effectAllowed = "move"; b.classList.add("dragging"); document.body.classList.add("kx-dragging"); });
    b.addEventListener("dragend", () => { b.classList.remove("dragging"); document.body.classList.remove("kx-dragging"); box.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); });
  });
  const dropOn = (el, fn) => {
    el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("over"); });
    el.addEventListener("dragleave", () => el.classList.remove("over"));
    el.addEventListener("drop", async (e) => { e.preventDefault(); el.classList.remove("over"); const id = e.dataTransfer.getData("text/plain"); if (id) await fn(id); });
  };
  box.querySelectorAll("[data-rank-drop]").forEach((el) => dropOn(el, (id) => kxSetRank(id, el.dataset.rankDrop)));
  box.querySelectorAll(".kx-mrow[data-month]").forEach((el) => dropOn(el, async (id) => {
    const m = el.dataset.month; const x = d.items.find((i2) => i2.id === id);
    if (!m || !x || x.renew === m) return;
    if (!confirm(`「${x.name}」の更新月を ${ymLabel(m)} にしますか？（手で決めた更新月になり、SFの取り込みで上書きしません）`)) return;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ renew_month: m, renew_locked: true }) }); await load(); } catch (er) { alert(er.message); }
  }));

  const f = d.fields || {};
  $("kxFoot").textContent = `全${d.items.length}社。契約終了日は${f.end ? `SFの「${f.end}」から取っています。` : "SFの商談に値の入った項目が見つからないので、計上日から1年で推定しています（カードに「終了日は推定」と出ます）。"}${d.sync ? `　最後に取り込んだ時刻：${new Date(d.sync.at).toLocaleString("ja-JP")}` : ""}`;
}
// スマホでは「画面を止めて中だけスクロール」をしない（2026-11-24 田中さん「スクロールできない」）。
//   パソコン用に html の overflow を hidden にしていたため、スマホではホームなどが下へ動かせなかった。スマホはページごとふつうにスクロールする
const kxPhone = () => window.matchMedia("(max-width:860px)").matches;
// フェーズ別：画面は止めて、列ごとに縦スクロール（列の並びは横スクロール）。ユーザー一覧の担当別と同じ動き
function kxFitBoard() {
  const wrap = document.querySelector("#vBoard .kx-board-wrap");
  if (!wrap || VIEW !== "board") return;
  wrap.scrollTop = 0;
  wrap.style.height = `${Math.max(260, window.innerHeight - wrap.getBoundingClientRect().top - 16)}px`;
  document.documentElement.style.overflow = "hidden";
  if (!wrap._wired) {
    wrap._wired = true;
    wrap.addEventListener("wheel", (e) => {
      if (wrap.querySelector(".v2-board")) return;   // UI刷新：縦の表は、ふつうに縦へスクロール
      const inCol = !!e.target.closest(".kx-col-b");
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { wrap.scrollLeft += e.deltaX; e.preventDefault(); return; }
      if (e.shiftKey) { wrap.scrollLeft += e.deltaY; e.preventDefault(); return; }
      if (inCol) return;
      wrap.scrollLeft += e.deltaY; e.preventDefault();
    }, { passive: false });
    wrap.addEventListener("dragover", (e) => { const r0 = wrap.getBoundingClientRect(); if (e.clientX > r0.right - 70) wrap.scrollLeft += 18; else if (e.clientX < r0.left + 70) wrap.scrollLeft -= 18; });
  }
}
window.addEventListener("resize", () => kxFitBoard());
// 更新管理：画面は止めて、月ごとの行（会社のチップ）のところだけをスクロールする
function kxFitRows() {
  const el = document.querySelector("#kxTable .kx-mrows");
  if (!el || VIEW !== "renew" || kxPhone()) return;
  const top = el.getBoundingClientRect().top;
  el.style.maxHeight = `${Math.max(220, window.innerHeight - top - 18)}px`;
  el.style.overflowY = "auto";
  document.documentElement.style.overflow = "hidden";   // ページ全体はスクロールしない
}
// ユーザー一覧：画面は止めて、カードのところだけスクロールする
function kxFitCards() {
  const el = $("lsTable");
  if (!el || VIEW !== "list" || kxPhone()) return;
  const top = el.getBoundingClientRect().top;
  el.style.maxHeight = `${Math.max(220, window.innerHeight - top - 16)}px`;
  el.style.overflowY = "auto";
  el.style.overscrollBehavior = "contain";
  el.style.paddingRight = "4px";
  document.documentElement.style.overflow = "hidden";
}
window.addEventListener("resize", () => { kxFitRows(); kxFitCards(); });
async function kxSetRank(id, rank) {
  const x = data && data.items.find((i) => i.id === id);
  if (!x || x.rank === rank) return;
  try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/rank`, { method: "PUT", body: JSON.stringify({ rank }) }); x.rank = rank; await load(); }
  catch (e) { alert(e.message); }
}
function kxRankMenu(id, x, y) {
  document.querySelectorAll(".kx-ctx").forEach((m) => m.remove());
  const m = document.createElement("div"); m.className = "kx-ctx";
  m.style.left = `${Math.min(x, innerWidth - 200)}px`; m.style.top = `${Math.min(y, innerHeight - 260)}px`;
  m.innerHTML = `<div class="kx-note" style="padding:4px 8px">確度を変える</div>` + RANKS.map(([k, l]) => `<button type="button" data-r="${k}"><span class="kx-rank r-${k}">${kxRk(k)}</span>${esc(l)}</button>`).join("") + `<button type="button" data-open>詳細を開く</button>`;
  document.body.appendChild(m);
  const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener("mousedown", off); } };
  setTimeout(() => document.addEventListener("mousedown", off), 0);
  m.querySelectorAll("[data-r]").forEach((b) => b.addEventListener("click", () => { m.remove(); kxSetRank(id, b.dataset.r); }));
  m.querySelector("[data-open]").addEventListener("click", () => { m.remove(); openDetail(id); });
}
async function openCo(id) {
  const x = data.items.find((i) => i.id === id); if (!x) return;
  let hist = [];
  try { hist = (await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/history`)).items || []; } catch {}
  const bg = document.createElement("div"); bg.className = "kx-drawer-bg";
  bg.innerHTML = `<aside class="kx-drawer" role="dialog" aria-label="${esc(x.name)}">
    <div style="display:flex;align-items:flex-start;gap:10px"><h2>${esc(x.name)}</h2><button type="button" class="kx-btn" data-x style="margin-left:auto" aria-label="閉じる">閉じる</button></div>
    ${x.warn ? `<div class="kx-sec" style="background:#FFF7EA;border-color:#F0D5B0;color:#6B3700;font-weight:700;font-size:13px">要注意：更新月接近（${esc(ymLabel(x.renew))}・あと${x.left}日・確度${esc(kxRk(x.rank))}）</div>` : ""}
    <div class="kx-sec"><div class="lb">更新確度</div><div class="kx-ranks">${RANKS.map(([k, l]) => `<button type="button" class="r-${k} ${x.rank === k ? "on" : ""}" data-rank="${k}" title="${esc(l)}" aria-label="${kxRk(k)} ${esc(l)}">${kxRk(k)}</button>`).join("")}</div>
      <div class="kx-note" style="margin-top:6px" data-st>${x.rankAt ? `${new Date(x.rankAt).toLocaleString("ja-JP")} に ${esc(x.rankBy)} が変更` : "まだ決めていません"}</div></div>
    <div class="kx-sec kx-kv"><span>更新月</span><span>${esc(ymLabel(x.renew))}${x.left != null ? `（${x.left < 0 ? `${-x.left}日過ぎ` : `あと${x.left}日`}）` : ""}</span>
      <span>契約終了</span><span>${esc(x.end || "—")}${x.estimated ? "（計上日から推定）" : ""}</span><span>計上日</span><span>${esc(x.booked || "—")}</span>
      <span>契約商品</span><span>${x.products.map(esc).join("<br>") || "—"}</span><span>CS担当</span><span>${esc(x.cs || "未定")}</span><span>FS担当</span><span>${esc(x.fs || "—")}</span></div>
    <div class="kx-sec"><div class="lb">変更の履歴</div><div class="kx-hist">${hist.length ? hist.map((h) => `<div>${esc(new Date(h.at).toLocaleString("ja-JP"))}　更新確度 ${esc(kxRk(h.from_v))} → <b>${esc(kxRk(h.to_v))}</b>（${esc(h.by_user || "")}${h.auto ? "・自動" : ""}）</div>`).join("") : "まだありません"}</div></div>
    <a class="kx-btn" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none" href="https://neo-media.my.salesforce.com/lightning/r/Account/${encodeURIComponent(x.id)}/view" target="_blank" rel="noopener">SFの取引先を開く ↗</a>
  </aside>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelectorAll("[data-rank]").forEach((b) => b.addEventListener("click", async () => {
    const st = bg.querySelector("[data-st]");
    try {
      await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/rank`, { method: "PUT", body: JSON.stringify({ rank: b.dataset.rank }) });
      st.textContent = `更新確度を ${b.dataset.rank} にしました`;
      bg.querySelectorAll("[data-rank]").forEach((x2) => x2.classList.toggle("on", x2 === b));
      await load();
    } catch (e) { st.textContent = "変えられませんでした：" + e.message; }
  }));
}
kxSearchWire($("kxQ"), render);
$("kxCs").addEventListener("change", render);
if ($("kxPast")) $("kxPast").addEventListener("change", render);
$("kxSync").addEventListener("click", async () => {
  const b = $("kxSync"); b.disabled = true; $("kxSt").textContent = "SFから取り込んでいます…（1〜2分かかることがあります）";
  try { const r = (await api("/api/kinxs/sync", { method: "POST" })).result || {}; $("kxSt").textContent = `取り込みました：新しく ${r.added || 0}社・更新 ${r.updated || 0}社${r.removed ? `・対象外で外した ${r.removed}社` : ""}${(r.errors || []).length ? `・エラー ${r.errors.join("／")}` : ""}`; await load(); }
  catch (e) { $("kxSt").textContent = "取り込めませんでした：" + e.message; }
  b.disabled = false;
});

// ===== 画面の切りかえ（更新管理／ユーザー一覧）=====
// テスト用の会社を出すか（このブラウザだけ。DOC自動更新の上の「🧪 テスト」で切りかえ）（2026-11-10）
const KX_TEST = (() => { try { return localStorage.getItem("kxTest") === "1"; } catch { return false; } })();
const kxUsersUrl = () => `/api/kinxs/users${KX_TEST ? "?test=1" : ""}`;
//   会社の一覧（700KB ほどある）を、開いたときに2回読んでいたので、30秒以内は同じ読み込みを使い回す（2026-11-30 重い対策）
let _kxUsersP = null, _kxUsersAt = 0;
function kxUsersOnce() { if (!_kxUsersP || Date.now() - _kxUsersAt > 30000) { _kxUsersAt = Date.now(); _kxUsersP = api(kxUsersUrl()).catch((e) => { _kxUsersP = null; throw e; }); } return _kxUsersP; }
const VIEW = ({ mail: "mail", ar: "ar", missing: "missing", home: "home", renew: "renew", list: "list", import: "import", cs: "cs", board: "board", settings: "settings", plan: "plan", trend: "trend", call: "call", pub: "pub", mine: "mine", voice: "voice", access: "access", docai: "docai", ps: "ps", rec: "rec", docs: "docs", space: "space", task: "task" })[new URLSearchParams(location.search).get("p")] || "home";
document.querySelectorAll(".kx-nav[data-view], .kx-side-set[data-view], .kx-stool[data-view]").forEach((a) => a.classList.toggle("on", a.dataset.view === VIEW));
// メニューの親子（2026-11-23 田中さん「kinbot みたいにサブメニューはカーソルを合わせたら横に出てくる感じに」）：
//   パソコンでは、親にカーソルを合わせると子が右に出る（左メニューは巻き取れるので、出す場所は親の高さに合わせてここで決める）。
//   スマホ（幅860px以下）は今まで通り全部並べる。いまのページがある組は親を点灯する
(function kxNavGroups() {
  const side = document.querySelector(".kx-side");
  const wide = () => window.matchMedia("(min-width:861px)").matches;
  document.querySelectorAll(".kx-grp").forEach((g) => {
    g.classList.toggle("has-on", !!g.querySelector(`.kx-nav[data-view="${VIEW}"]`));
    const h = g.querySelector(".kx-grp-h"), sub = g.querySelector(".kx-sub"); if (!h || !sub) return;
    if (!sub.querySelector(".kx-sub-head")) { const hd = document.createElement("div"); hd.className = "kx-sub-head"; hd.textContent = ((h.querySelector(".kx-nav") || {}).textContent || "").trim(); sub.prepend(hd); }
    let tm = 0;
    const show = () => { if (!wide()) return; clearTimeout(tm);
      document.querySelectorAll(".kx-grp.fly").forEach((o) => { if (o !== g) o.classList.remove("fly"); });
      const r = h.getBoundingClientRect(), sr = side ? side.getBoundingClientRect() : r;
      sub.style.left = `${Math.round(sr.right + 8)}px`; sub.style.top = `${Math.round(r.top - 12)}px`;
      g.classList.add("fly");
      // 画面の下からはみ出すときは上にずらす
      const hh = sub.offsetHeight; if (r.top - 12 + hh > window.innerHeight - 8) sub.style.top = `${Math.max(8, Math.round(window.innerHeight - hh - 8))}px`; };
    const hide = () => { clearTimeout(tm); tm = setTimeout(() => g.classList.remove("fly"), 250); };   // 親から子へ移る間に消えないよう少し待つ（ゆっくり動かしても消えないよう 0.25秒）
    g.addEventListener("mouseenter", show); g.addEventListener("mouseleave", hide);
    g.addEventListener("focusin", show); g.addEventListener("focusout", () => setTimeout(() => { if (!g.contains(document.activeElement)) g.classList.remove("fly"); }, 0));
  });
  // 左メニューを巻き取ったら、出ている子は閉じる（置いた場所がずれるため）
  if (side) side.addEventListener("scroll", () => document.querySelectorAll(".kx-grp.fly").forEach((o) => o.classList.remove("fly")), { passive: true });
})();
if ($("vAr")) $("vAr").hidden = VIEW !== "ar"; if ($("vMail")) $("vMail").hidden = VIEW !== "mail"; $("vList").hidden = VIEW !== "list"; if ($("vHome")) $("vHome").hidden = VIEW !== "home"; if ($("vMissing")) $("vMissing").hidden = VIEW !== "missing"; $("vRenew").hidden = VIEW !== "renew"; $("vImport").hidden = VIEW !== "import"; $("vCs").hidden = VIEW !== "cs"; $("vBoard").hidden = VIEW !== "board"; $("vSet").hidden = VIEW !== "settings"; if ($("vPlan")) $("vPlan").hidden = VIEW !== "plan"; if ($("vTrend")) $("vTrend").hidden = VIEW !== "trend"; if ($("vAccess")) $("vAccess").hidden = VIEW !== "access"; if ($("vDocAi")) $("vDocAi").hidden = VIEW !== "docai"; if ($("vCall")) $("vCall").hidden = VIEW !== "call"; if ($("vPub")) $("vPub").hidden = VIEW !== "pub"; if ($("vMine")) $("vMine").hidden = VIEW !== "mine"; if ($("vVoice")) $("vVoice").hidden = VIEW !== "voice"; if ($("vPs")) $("vPs").hidden = VIEW !== "ps"; if ($("vRec")) $("vRec").hidden = VIEW !== "rec"; if ($("vDocs")) $("vDocs").hidden = VIEW !== "docs"; if ($("vSpace")) $("vSpace").hidden = VIEW !== "space"; if ($("vTask")) $("vTask").hidden = VIEW !== "task";
// ブラウザのタブは、どの画面でも「kinXs」だけ
document.title = window.KX_COPY ? "kincs" : "kinXs";   // コピー（kincs）ではタブの題名も kincs（2026-11-07）
// ヘッダー：今の画面の名前、画面に合わせたボタン、ログインしている人
$("kxPageName").textContent = ({ settings: "設定", board: "フェーズ別", renew: "年間更新", list: "ユーザー一覧", import: "CS管理ボードから取り込む", cs: "CS連携", access: "アクセス分析", docai: "候補者の質問", voice: "要望・問い合わせ", rec: "レコーディング", docs: "kincloud", space: "Editor", task: "タスク" })[VIEW] || "DOC更新管理";
document.querySelectorAll("[data-top-act]").forEach((b) => { b.hidden = !["renew", "list", "board"].includes(VIEW); });
if ($("kxSyncTop")) $("kxSyncTop").hidden = !["renew", "list"].includes(VIEW);
if ($("kxSyncTop")) $("kxSyncTop").addEventListener("click", () => $("kxSync").click());
api("/api/me").then((me) => {
  // Editor は kinbot のアカウント全員が使える（2026-12-17 田中さん）。ボタンの「準備中」の印は外した（2026-12-26 田中さん）
  const n = (me && (me.name || me.email)) || "";
  $("kxMeName").textContent = n; $("kxMeAv").textContent = n ? n.slice(0, 1) : "・"; $("kxMe").title = (me && me.email) || "";
  if ($("kxSideName")) { $("kxSideName").textContent = n; $("kxSideAv").textContent = n ? n.slice(0, 1) : "・"; }
}).catch(() => {});
// 要注意の社数をヘッダーに（押すと、ユーザー一覧の要注意企業へ）
kxUsersOnce().then((u) => {
  // 今月の受注・先月の受注（SS06昇格日）・今月の納品予定。押すと、ユーザー一覧でその会社だけ
  const items0 = ((u && u.items) || []).filter((x) => !x.archived);
  const nowJ = new Date(Date.now() + 9 * 3600000); const ym = nowJ.toISOString().slice(0, 7);
  const pm = new Date(Date.UTC(nowJ.getUTCFullYear(), nowJ.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const bm = (x) => String(x.lastBooked || x.booked || "").slice(0, 7);
  const cnt = { won: items0.filter((x) => bm(x) === ym).length, last: items0.filter((x) => bm(x) === pm).length, del: items0.filter((x) => x.deliveryMonth === ym).length };
  const tk = $("kxTopKpis");
  if (tk) {
    const cur = VIEW === "list" ? (window.__lsKpi || "") : "";
    tk.innerHTML = [["won", "今月受注"], ["last", "先月受注"], ["del", "今月納品予定"]].map(([k, t]) => `<button type="button" class="kx-tk ${cur === k ? "on" : ""}" data-tk="${k}">${t}<b>${cnt[k]}</b>社</button>`).join("");
    tk.querySelectorAll("[data-tk]").forEach((b) => b.addEventListener("click", () => {
      if (VIEW === "list") { window.__lsKpi = window.__lsKpi === b.dataset.tk ? "" : b.dataset.tk; tk.querySelectorAll("[data-tk]").forEach((x) => x.classList.toggle("on", x.dataset.tk === window.__lsKpi)); window.__lsTab = "all"; renderList(); }
      else location.href = `${KX_BASE}?p=list&kpi=${b.dataset.tk}`;
    }));
  }
  const n = ((u && u.items) || []).filter((x) => (x.alerts || []).length).length;
  const c = $("kxTopChip"); if (!c || !n) return;
  if (!window.KX_SHOW_TOP_ALERT) return;   // ヘッダーの「要注意 ○社」は、いまは出さない（2026-10-26）
  c.hidden = false; c.textContent = `要注意 ${n}社`;
  c.addEventListener("click", () => { location.href = KX_BASE + "?p=list"; });
}).catch(() => {});
if (VIEW === "settings") {
  // kinbotの設定（Google連携・アカウントなど）を、kinXsの中に埋め込んで開く
  $("kxSetFrame").src = "/settings.html?embed=1";
  document.querySelector(".kx-main").style.padding = "14px 16px 0";
}
// レコーディングと資料トラッキング（kinXs では「kincloud」という名前・2026-12-15 田中さん）も、kinXs の中に埋め込んで開く（2026-12-15 田中さん「いちいち kinbot にもどってっていうのがめんどくさい」）。
//   from=kinxs を付けるのは、あとで資料トラッキングを CS 用に変えるとき、kinXs から開いたときだけ見た目や中身を変えられるようにするため
if (VIEW === "rec") {
  $("kxRecFrame").src = "/index.html?embed=1&from=kinxs";
  document.querySelector(".kx-main").style.padding = "14px 16px 0";
}
if (VIEW === "docs") {
  $("kxDocsFrame").src = "/kincloud.html";   // kincloud は CS 用の別の画面（2026-12-15 田中さん「打ち合わせをした順に企業カード」）。kinbot の資料トラッキングはそのまま
  document.querySelector(".kx-main").style.padding = "14px 16px 0";
}
if (VIEW === "task") setTimeout(() => { tbModeInit(); tbInit(); }, 0);
else if ($("tbMode")) $("tbMode").remove();   // 件数の印（data-tk-n）がホームのカードと2つになり、ホームの「すべて ○件」が「…」のまま残ることがあったため
if (VIEW === "space") {
  // 空間エディタも kinXs の中に埋め込んで開く（2026-12-17 田中さん「kinXsにエディタを設置して欲しい」）
  $("kxSpaceFrame").src = "/spaceedit.html?embed=1";
  document.querySelector(".kx-main").style.padding = "8px 10px 0";   // 3D をできるだけ大きく
}
if (VIEW === "cs") {
  // CS連携は、kinXsの中に埋め込んで開く（kinbotのメニューは出さない）。企業カードを指定されたらそのまま開く
  const bot = new URLSearchParams(location.search).get("bot");
  $("kxCsFrame").src = `/cs.html?embed=1${bot ? `&bot=${encodeURIComponent(bot)}` : ""}`;
  document.querySelector(".kx-main").style.padding = "14px 16px 0";
}

// ===== ユーザー一覧 =====
let lsData = null, lsLabel = "";
const fmtD = (t) => { if (!t) return "—"; const d = new Date(t); return isNaN(d) ? "—" : `${d.getMonth() + 1}/${d.getDate()}`; };
async function loadList() {
  try { lsData = await api(kxUsersUrl()); renderList(); }
  catch (e) { $("lsTable").innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; }
}
// 商品ラベルの小さな札（DOC＝緑、SNS＝紫）
const KX_DOC_L = ["空間", "AI"], KX_SNS_L = ["SNS", "Instagram", "配信代行", "動画制作"];
//   oVice を使っている会社は oVice のタグ（2026-12-03 田中さん）。受注月から1年を過ぎた会社はうすく（解約あつかい）
function kxOvTag(x) { const o = x && x.ovice; if (!o) return ""; const ym = (v) => `${v.slice(0, 4)}/${Number(v.slice(5, 7))}`;
  return `<span class="kx-pl ovice${o.active ? "" : " off"}" title="oVice（受注 ${esc(o.booked)}・${o.active ? `更新月 ${ym(o.renew)}` : "1年を過ぎたので解約あつかい"}）">oVice</span>`; }
// DOC の契約のプラン区分の札（2026-12-21 田中さん「自動更新プランの場合は企業カードのタブに自動とつけて、年間の場合は年間とつけて」）
function kxArTag(x) { const p = x && x.arPlan; if (p === "自動更新") return '<span class="kx-pl ar-auto" title="DOCの契約：自動更新プラン（1か月ごと）">自動</span>'; if (p === "年間") return '<span class="kx-pl ar-year" title="DOCの契約：年間プラン">年間</span>'; return ""; }
// 担当者の名前を「苗字」「名前」に分ける（2026-12-21 田中さん「担当者かえるやつは苗字と名前を分けてほしい」）。
//   保存は今までどおり「苗字 名前」（半角スペース）の1つの名前にする。SF の取引先責任者も、このスペースで姓・名に分けて入る
function kxNameParts(n) { const p = String(n || "").trim().replace(/様$/, "").trim().split(/[\s　]+/).filter(Boolean); return [p[0] || "", p.slice(1).join(" ")]; }
function kxPlTags(x) { const l = (x.prodLabels || []).map((t) => (t === "インスタ" ? "Instagram" : t)); return (l.length || x.manual || x.ovice || x.arPlan) ? `<span class="kx-pltags">${l.map((t) => `<span class="kx-pl ${KX_SNS_L.includes(t) ? "sns" : "doc"}">${esc(t)}</span>`).join("")}${kxArTag(x)}${kxOvTag(x)}${x.manual ? '<span class="kx-pl nosf" title="SFの商談に紐づいていません（モーダルの企業情報で紐づけられます）">SF未連携</span>' : ""}</span>` : ""; }
// ユーザー一覧・更新管理の「すべて／DOC／SNS」（2026-10-27）
function kxTrackGet() { try { return localStorage.getItem("kxTrack") || "all"; } catch { return "all"; } }
function kxTrackSet(v) { try { localStorage.setItem("kxTrack", v); } catch {} }
// DOC を選んだときは、さらに「すべて／直販／PS」で絞れる（2026-11-11 田中さん）
function kxChanGet() { try { return localStorage.getItem("kxChan") || "all"; } catch { return "all"; } }
function kxChanSet(v) { try { localStorage.setItem("kxChan", v); } catch {} }
function kxInitGet() { try { return localStorage.getItem("kxInit") || "all"; } catch { return "all"; } }
function kxInitSet(v) { try { localStorage.setItem("kxInit", v); } catch {} }
function kxTrackOk(x) { const t = kxTrackGet(); if (t === "DOC") { const c = kxChanGet(), ii = kxInitGet(); return kxHasDoc(x) && (c === "all" || x.channel === c) && (ii === "all" || (ii === "yes" ? x.initFee === true : x.initFee === false)); } if (t === "oVice") return !!(x && x.ovice && x.ovice.active);   // oVice で絞る（契約中＝受注月から1年以内）（2026-12-03 田中さん）
  return t === "SNS" ? kxHasSns(x) : true; }
function kxTrackSeg(onChange) {
  const t = kxTrackGet(), c = kxChanGet();
  const html = `<div class="kx-seg kx-trackseg" role="tablist">${[["all", "すべて"], ["DOC", "DOC"], ["SNS", "SNS"], ["oVice", "oVice"]].map(([k, l]) => `<button type="button" class="${t === k ? "on" : ""}" data-kxtrack="${k}">${l}</button>`).join("")}</div>${t === "DOC" ? `<div class="kx-seg kx-trackseg kx-chanseg" role="tablist" title="販売区分">${(() => { const src = (typeof lsData !== "undefined" && lsData && lsData.items) ? lsData.items.filter((x) => !x.archived && kxHasDoc(x)) : null;
      return [["all", "すべて"], ["直販", "直販"], ["PS", "PS"]].map(([k, l]) => `<button type="button" class="${c === k ? "on" : ""}" data-kxchan="${k}">${l}${src ? `<small style="margin-left:3px;opacity:.75">${k === "all" ? src.length : src.filter((x) => x.channel === k).length}</small>` : ""}</button>`).join(""); })()}</div>
      <div class="kx-seg kx-trackseg kx-chanseg" role="tablist" title="初期費用">${(() => { const ii = kxInitGet(); const src = (typeof lsData !== "undefined" && lsData && lsData.items) ? lsData.items.filter((x) => !x.archived && kxHasDoc(x) && (c === "all" || x.channel === c)) : null;
        return [["all", "初期：すべて"], ["yes", "初期あり"], ["no", "初期なし"]].map(([k, l]) => `<button type="button" class="${ii === k ? "on" : ""}" data-kxinit="${k}">${l}${src ? `<small style="margin-left:3px;opacity:.75">${k === "all" ? src.length : src.filter((x) => x.initFee === (k === "yes")).length}</small>` : ""}</button>`).join(""); })()}</div>` : ""}`;
  return { html, wire: (root) => { root.querySelectorAll("[data-kxtrack]").forEach((b) => b.addEventListener("click", () => { kxTrackSet(b.dataset.kxtrack); onChange(); }));
    root.querySelectorAll("[data-kxchan]").forEach((b) => b.addEventListener("click", () => { kxChanSet(b.dataset.kxchan); onChange(); }));
    root.querySelectorAll("[data-kxinit]").forEach((b) => b.addEventListener("click", () => { kxInitSet(b.dataset.kxinit); onChange(); })); } };
}
//   更新確度は、更新の時期になった会社だけに出す（2026-12-07 田中さん「更新確度とかはもういらないかも。更新の時になったら表示されるだけで」）。
//   更新の時期＝更新月まで決まりの日数（既定90日）以内・過ぎた、フェーズが更新検討時期・解約予定。更新管理の画面は今のまま
const kxRenewNear = (x) => !!x && (["更新検討時期", "解約予定"].includes(x.label) || (x.left != null && x.left <= Number((lsData && lsData.rules && lsData.rules.renewDays) || 90)));
const kxHasSns = (x) => (x.prodLabels || []).some((t) => KX_SNS_L.includes(t));
// 納品前の会社か（2026-11-17 田中さん「納品前の企業はタグ付けてほしい」）。納品＝検収書を回収した（または前からの契約）。解約・キャンセルの会社は付けない
//   納品一覧の M列（納品予定日）がまだ先の会社は、納品済みでも「オンボーディング中」に入れる（2026-12-03 田中さん「納品予定はオンボーディングにいれてほしい」）
//   掲載先一覧の納品日（2026-12-04 田中さん「全企業を納品日に。まだ納品していないのは受注から。納品予定も変更できるように」）
//   手で直した日 → 納品一覧の M列 → 納品済みなら kinXs の納品日。どれも無ければ、まだ納品していない（受注からの日数を出す）
const kxDelivDate = (x) => String((x && (x.delivManual || x.delivSheet || (x.delivered ? x.deliveredOn : ""))) || "").slice(0, 10);
const kxBookedOf = (x) => (x.productItems || []).map((p) => p.booked).filter(Boolean).sort()[0] || x.booked || "";
const kxPubFut = (x) => { const d = kxDelivDate(x); return !!(d && d > new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)); };
//   カードの目安の文字：「納品から○日」／まだ先なら「納品予定 ○/○」／納品日が無ければ「受注から○日」。日数は並べ替えにも使う（先の予定・不明は -1）
function kxDelivInfo(x) {
  const now = Date.now(), daysOf = (d) => { const t = d ? Date.parse(String(d).slice(0, 10) + "T00:00:00+09:00") : NaN; return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86400000)) : null; };
  const d = kxDelivDate(x), md = (v) => `${Number(v.slice(5, 7))}/${Number(v.slice(8, 10))}`;
  //   納品済み（kinXs）で、納品日が今日までなら「納品から○日」
  if (x.delivered && d && !kxPubFut(x)) { const n = daysOf(d); return { label: n == null ? "" : `納品から ${n}日`, days: n ?? -1, date: d, kind: "done" }; }
  //   まだ納品していない会社は「受注から○日」。納品予定の日があれば並べて出す（過ぎていれば赤）
  const n = daysOf(kxBookedOf(x)), late = d && !kxPubFut(x);
  return { label: `${n == null ? "" : `受注から ${n}日`}${d ? `${n == null ? "" : "・"}納品予定 ${md(d)}` : ""}`, days: n ?? -1, date: d, kind: late ? "late" : d ? "plan" : "booked" };
}

//   未掲載に出すのは、納品から60日以上たった会社だけ。それより短い会社はオンボーディング中に入れる（2026-12-04 田中さん）
const KX_NOPL_DAYS = 60;
const kxPubDone = (x) => { if (!(x && x.delivered && !kxPubFut(x))) return false; const d = kxDelivDate(x); if (!d) return true;
  const t = Date.parse(d + "T00:00:00+09:00"); return !Number.isFinite(t) || (Date.now() - t) / 86400000 >= KX_NOPL_DAYS; };
//   掲載先一覧の未掲載・オンボーディング中（ホームの未掲載の枠も同じ）。掲載先が無く、未掲載の印・掲載した印・SF の札が利用中・納品前のどれか。
//   納品から60日以上が未掲載、それより短い（納品前も）がオンボーディング中。
//   （2026-12-07 に担当企業の段で決める形にしたが、田中さん「未掲載の22社が正しい」で、この決め方に戻した）
const kxNoPl = (x) => !!x && !(x.places || []).length;
const kxPlIn = (x) => kxNoPl(x) && (x.noPlace || kxPreDeliv(x) || x.publishedOn || x.label === "利用中");
const kxIsNopl = (x) => kxPlIn(x) && kxPubDone(x);
const kxIsOnb = (x) => kxPlIn(x) && !kxPubDone(x);
const kxPreDeliv = (x) => x && x.delivered === false && !x.archived && !["解約済み", "キャンセル"].includes(x.label);
//   oVice などの DOC ではないツールだけの会社（nonDoc）は DOC にしない（2026-11-26 久野さん）
//   札が1つもない会社（取材費だけなど）は DOC にしない（2026-11-26 田中さん：NB の管理表の 195社と合わせる）
const kxHasDoc = (x) => (x.groupParent && !x.nonDoc) || (!x.nonDoc && (x.prodLabels || []).some((t) => KX_DOC_L.includes(t)));
function renderList() {
  const d = lsData; if (!d) return;
  const sel = $("lsCs"), cur = sel.value;
  kxSur = kxSurnameMap(d.items.map((x) => x.cs).filter(Boolean));
  const css = [...new Set(d.items.map((x) => kxSurname(x.cs)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  sel.innerHTML = `<option value="">CS担当：全員</option>` + css.map((c) => `<option ${c === cur ? "selected" : ""}>${esc(c)}</option>`).join("") + `<option value="__none" ${cur === "__none" ? "selected" : ""}>CS担当：未定</option>`;
  const q = $("lsQ").value || "";
  // 今月の受注・今月の納品予定（上の数字。押すとその会社だけ）／アーカイブ（動いていない会社は、ふだん出さない）
  const ym = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  const live = d.items.filter((x) => !x.archived);
  const wonM = live.filter((x) => String(x.lastBooked || x.booked || "").slice(0, 7) === ym);
  const pmK = (() => { const n0 = new Date(Date.now() + 9 * 3600000); return new Date(Date.UTC(n0.getUTCFullYear(), n0.getUTCMonth() - 1, 1)).toISOString().slice(0, 7); })();
  const lastM = live.filter((x) => String(x.lastBooked || x.booked || "").slice(0, 7) === pmK);
  const delM = live.filter((x) => x.deliveryMonth === ym);
  const arcN = d.items.filter((x) => x.archived).length;
  { const holder = $("lsTrack"); if (holder) { const sg = kxTrackSeg(() => renderList()); holder.innerHTML = sg.html; sg.wire(holder); } }
  if (window.__lsKpi === undefined) { const qk = new URLSearchParams(location.search).get("kpi"); window.__lsKpi = ["won", "last", "del", "arc"].includes(qk) ? qk : ""; }
  const kp = window.__lsKpi || "";
  const kb = $("lsKpi");
  if (kb) {
    // 数はヘッダーに出す。ここは、絞り込み中の表示と、アーカイブを見る入口だけ
    const nm = { won: "今月受注", last: "先月受注", del: "今月納品予定", arc: "アーカイブ" }[kp];
    kb.innerHTML = `${kp ? `<span class="kx-chip on" style="cursor:default">${esc(nm)}の会社だけ</span><button type="button" class="kx-chip" data-kpi="">絞り込みを外す</button>` : ""}`;   // 「SF未連携を自動で紐づける」はなくし、「アーカイブを見る」はヘッダーへ（2026-11-11 田中さん）
    { const ab = $("kxArcTop"); if (ab) { ab.hidden = VIEW !== "list"; ab.textContent = kp === "arc" ? "アーカイブを閉じる" : `アーカイブを見る${arcN ? `（${arcN}）` : ""}`; ab.classList.toggle("on", kp === "arc");
      if (!ab.dataset.wired) { ab.dataset.wired = "1"; ab.addEventListener("click", () => { window.__lsKpi = window.__lsKpi === "arc" ? "" : "arc"; document.querySelectorAll("#kxTopKpis [data-tk]").forEach((x) => x.classList.toggle("on", x.dataset.tk === window.__lsKpi)); renderList(); }); } } }
    const la = kb.querySelector("[data-link-auto]");
    if (la) la.addEventListener("click", async () => {
      if (!confirm("取引先名がぴったり同じで、クロスの商談で受注している商談に、まとめて紐づけます。よろしいですか？（手で入れた中身は、SFの会社に引き継ぎます）")) return;
      la.disabled = true; la.textContent = "SFを探しています…";
      try { const r = await api("/api/kinxs/link-sf-auto", { method: "POST" }); alert(`紐づけました：${r.linked.length}社${r.linked.some((n) => n.includes("商談")) ? `（${r.linked.filter((n) => n.includes("商談")).join("、")}）` : ""}\n${r.notFound.length ? `SFで見つからない・クロスの受注の商談が無い：${r.notFound.join("、")}（モーダルの企業情報で、名前を変えて探せます）` : ""}`); await loadList(); }
      catch (e) { alert(e.message); la.disabled = false; }
    });
    kb.querySelectorAll("[data-kpi]").forEach((b) => b.addEventListener("click", () => { window.__lsKpi = window.__lsKpi === b.dataset.kpi ? "" : b.dataset.kpi; document.querySelectorAll("#kxTopKpis [data-tk]").forEach((x) => x.classList.toggle("on", x.dataset.tk === window.__lsKpi)); renderList(); }));
  }
  const pool0 = kp === "arc" ? d.items.filter((x) => x.archived) : kp === "won" ? wonM : kp === "last" ? lastM : kp === "del" ? delM : live;
  const base = pool0.filter((x) => kxTrackOk(x)).filter((x) => kxMatch(q, x.name, x.formerNames || [], x.cs, x.fs, x.products, x.label, (x.prodLabels || []).join(" ")) && (!sel.value || (sel.value === "__none" ? !x.cs : kxSurname(x.cs) === sel.value)));
  // ラベルの絞り込み
  const counts = {}; for (const x of base) counts[x.label] = (counts[x.label] || 0) + 1;
  $("lsChips").hidden = true;
  $("lsChips").innerHTML = [["", `すべて ${base.length}`], ...d.labels.filter((l) => counts[l]).map((l) => [l, `${l} ${counts[l]}`])]
    .map(([v, t]) => `<button type="button" class="kx-chip ${lsLabel === v ? "on" : ""}" data-lab="${esc(v)}">${esc(t)}</button>`).join("");
  $("lsChips").querySelectorAll("[data-lab]").forEach((b) => b.addEventListener("click", () => { lsLabel = b.dataset.lab; renderList(); }));
  // 受注日（計上日）が新しい順。日付が無い会社は最後
  const items = base.filter((x) => !lsLabel || x.label === lsLabel).slice().sort((a, b) => String(b.booked || "").localeCompare(String(a.booked || "")) || a.name.localeCompare(b.name, "ja"));
  window.__lsShown = items;   // CSVで書き出す用（いま表示している会社）
  // 要注意企業（上に固定）
  const al = base.filter((x) => x.alerts.length).sort((a, b) => b.score - a.score);
  $("lsAlerts").innerHTML = `<h2><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#9A5B00" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>要注意企業 <span class="kx-note">${al.length}社・上ほど急ぎ</span></h2>` +
    (al.length ? `<div class="kx-alerts">${al.slice(0, 12).map((x) => `<div class="kx-al">
      <div style="display:flex;align-items:center;gap:8px"><button type="button" class="n" data-open="${esc(x.id)}">${esc(x.name)}</button><span class="kx-rank r-${x.rank}" style="margin-left:auto">${kxRk(x.rank)}</span></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${x.alerts.map((a) => `<span class="kx-rule">${esc(a.rule)}</span>`).join("")}</div>
      <div class="kx-note">${x.alerts.map((a) => esc(a.detail)).join("／")}</div>
      <div style="display:flex;align-items:center;gap:8px" class="kx-note">CS ${esc(kxSurname(x.cs) || "未定")}<button type="button" class="kx-btn" style="height:30px;font-size:11.5px;margin-left:auto" data-dis="${esc(x.id)}" data-rule="${esc(x.alerts.map((a) => a.rule).join(","))}">対応済みにする</button></div>
    </div>`).join("")}</div>${al.length > 12 ? `<div class="kx-note" style="margin-top:8px">ほか ${al.length - 12}社</div>` : ""}` : `<div class="kx-note">いま要注意の会社はありません</div>`);
  // 会社のカード（シンプルに：会社名・ラベル・確度・CS・更新月・次回アクション）
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  // 会社名だけのカード（詳細は押すと開くモーダルで）
  // 会社名だけのカード（左の色はフェーズ、頭文字のマーク）
  const PH = { "計上予定": "#7C8AA5", "キックオフMTG済": "#D9822B", "フォローMTG設定済": "#3F72C9", "オンボーディング中": "#7A55C7", "利用中": "#1D9E75", "更新検討時期": "#E07A1F", "解約予定": "#C43D3D", "解約済み": "#3A3F3D", "キャンセル": "#9AA5A0", "エラー": "#A51F16" };
  const mono = (n) => { const t = String(n || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|一般社団法人|公益社団法人|一般財団法人|社会福祉法人|医療法人社団|医療法人|学校法人|\(株\)|（株）|[\s　]/g, ""); return t.slice(0, 1) || "・"; };
  // ロゴ（会社のHPから）があれば白い四角に、読めなければ頭文字
  const card = (x) => `<div class="kx-uc kx-uc-lux" style="--accent:${PH[x.label] || "#1D9E75"}" data-open="${esc(x.id)}" role="button" tabindex="0" title="${esc(`${x.name}（${x.label}）`)}">${x.logo
      ? `<span class="mono logo" aria-hidden="true"><img src="${esc(x.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('logo');this.parentNode.textContent='${esc(mono(x.name)).replace(/'/g, "")}'"></span>`
      : `<span class="mono" aria-hidden="true">${esc(mono(x.name))}</span>`}<div class="nm has-former"><span class="t">${esc(x.name)}</span>${(x.formerNames || []).length ? `<span class="kx-former" title="旧社名：${esc(x.formerNames.join("・"))}">旧：${esc(x.formerNames[x.formerNames.length - 1])}</span>` : ""}<span class="kx-uc-tags2">${kxCoTags(x)}</span></div></div>`;
  const lsTab = window.__lsTab || "all";
  const lsTabPrevSeen = window.__lsTabSeen; window.__lsTabPrev = lsTabPrevSeen; window.__lsTabSeen = lsTab;
  document.querySelectorAll("[data-lstab]").forEach((b) => b.classList.toggle("on", b.dataset.lstab === lsTab));
  if (lsTab === "cs") {
    // 担当別：CS担当ごとの列。カードを別の列にドラッグすると、その人の担当になる
    const sur = (n) => kxSurname(n);
    const opts = [...new Set((d.csOptions || []).filter(Boolean))];
    const cols = opts.map((o) => ({ name: o, key: sur(o), list: [] }));
    const none = { name: "", key: "", list: [] };
    for (const x of items) {
      const k = sur(x.cs);
      if (!k) { none.list.push(x); continue; }
      let c = cols.find((c2) => c2.key === k);
      if (!c) { c = { name: x.cs, key: k, list: [] }; cols.push(c); }
      c.list.push(x);
    }
    // 列の並び：見出しをつかんで動かせる（このブラウザに覚える）
    let colOrder = []; try { colOrder = JSON.parse(localStorage.getItem("kxCsColOrder") || "[]"); } catch {}
    const allCols = [{ ...none, key: "__none", isNone: true }, ...cols.map((c) => ({ ...c, isNone: false }))];
    allCols.sort((a2, b2) => { const ia = colOrder.indexOf(a2.key), ib = colOrder.indexOf(b2.key); return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib); });
    const colHtml = (c, isNone) => `<section class="kx-cscol${isNone ? " none" : ""}" data-cscol="${esc(c.name)}" data-colkey="${esc(isNone ? "__none" : c.key)}" draggable="true" title="列のどこでもつかむと、列を動かせます（会社のカードをつかむと、その会社が動きます）"><div class="kx-cscol-h"><span class="kx-grip" aria-hidden="true">⋮⋮</span><span class="av">${isNone ? "？" : esc(c.key.slice(0, 1))}</span><b>${isNone ? "未定" : esc(c.key)}</b><span class="n">${c.list.length}</span></div><div class="kx-cscol-b">${c.list.map((x) => card(x).replace('<div class="kx-uc ', '<div draggable="true" class="kx-uc ')).join("") || '<div class="kx-note" style="padding:6px 2px">ここにカードを動かすと、この人の担当になります</div>'}</div></section>`;
    $("lsTable").innerHTML = `<div class="kx-cswrap"><button type="button" class="kx-csnav l" data-csnav="-1" aria-label="左の担当へ" hidden>‹</button><div class="kx-csboard">${allCols.map((c) => colHtml(c, c.isNone)).join("")}</div><button type="button" class="kx-csnav r" data-csnav="1" aria-label="右の担当へ" hidden>›</button></div>`;
    kxFitCards();
    const board = $("lsTable").querySelector(".kx-csboard");
    // 画面は止めて、列ごとにスクロール。一覧で下までスクロールしていた位置が残ると、列の見出しが上に隠れるので戻す
    $("lsTable").style.overflowY = "hidden";
    $("lsTable").scrollTop = 0; board.scrollTop = 0;
    board.style.height = `${Math.max(260, window.innerHeight - board.getBoundingClientRect().top - 16)}px`;
    // まとめて選ぶ：Shiftを押しながらクリック、または右クリックで選ぶ／外す。選んだカードのどれかをつかむと、まとめて動く
    const sel = window.__csSel || (window.__csSel = new Set());
    for (const id of [...sel]) if (!d.items.some((i2) => i2.id === id)) sel.delete(id);
    const paintSel = () => {
      board.querySelectorAll("[data-open]").forEach((c) => c.classList.toggle("kx-picked", sel.has(c.dataset.open)));
      let bar = $("lsTable").querySelector(".kx-selbar");
      if (!sel.size) { if (bar) { bar.remove(); board.style.height = `${Math.max(260, window.innerHeight - board.getBoundingClientRect().top - 16)}px`; } return; }
      if (!bar) { bar = document.createElement("div"); bar.className = "kx-selbar"; $("lsTable").prepend(bar); }
      bar.innerHTML = `<b>${sel.size}社を選んでいます</b><span class="kx-note">選んだカードのどれかをつかんで、別の担当の列に動かすと、まとめて担当が変わります</span><button type="button" class="hp-b" data-sel-clear>選ぶのをやめる</button>`;
      bar.querySelector("[data-sel-clear]").onclick = () => { sel.clear(); paintSel(); };
      board.style.height = `${Math.max(260, window.innerHeight - board.getBoundingClientRect().top - 16)}px`;
    };
    const toggle = (id) => { if (sel.has(id)) sel.delete(id); else sel.add(id); paintSel(); };
    board.querySelectorAll("[data-open]").forEach((c) => {
      // Shift＋クリックは選ぶ（詳細は開かない）
      c.addEventListener("click", (e) => { if (e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); toggle(c.dataset.open); } }, true);
      c.addEventListener("contextmenu", (e) => { e.preventDefault(); toggle(c.dataset.open); });
      c.addEventListener("dragstart", (e) => {
        const ids = sel.has(c.dataset.open) ? [...sel] : [c.dataset.open];
        e.dataTransfer.setData("text/plain", ids.join(","));
        board.querySelectorAll("[data-open]").forEach((x) => { if (ids.includes(x.dataset.open)) x.classList.add("dragging"); });
        if (ids.length > 1) { const g = document.createElement("div"); g.className = "kx-dragghost"; g.textContent = `${ids.length}社`; document.body.appendChild(g); e.dataTransfer.setDragImage(g, 20, 20); setTimeout(() => g.remove(), 0); }
      });
      c.addEventListener("dragend", () => { board.querySelectorAll(".dragging").forEach((x) => x.classList.remove("dragging")); board.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); });
    });
    paintSel();
    // 横にスクロール：左右のボタン・Shift＋ホイール・カードを運びながら端に近づけると流れる
    const navs = $("lsTable").querySelectorAll("[data-csnav]");
    const paintNav = () => { const max = board.scrollWidth - board.clientWidth - 2; navs[0].hidden = board.scrollLeft <= 2; navs[1].hidden = board.scrollLeft >= max; };
    navs.forEach((b) => b.addEventListener("click", () => { board.scrollBy({ left: Number(b.dataset.csnav) * Math.max(280, board.clientWidth - 280), behavior: "smooth" }); setTimeout(paintNav, 450); }));
    window.addEventListener("resize", paintNav);
    board.addEventListener("scroll", paintNav);
    // 横に動かす：列の中でも、横向きのスワイプ（トラックパッド）・Shift＋ホイールなら横に。列の外ではふつうのホイールも横に
    board.addEventListener("wheel", (e) => {
      const inCol = !!e.target.closest(".kx-cscol-b");
      const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (horiz) return;   // 横向きのスワイプは、ブラウザにそのまま任せる（自分で動かすと引っかかる）
      if (e.shiftKey) { board.scrollLeft += e.deltaY; e.preventDefault(); return; }
      if (inCol) {   // 列の中のふつうのホイールは、その列を縦に。ただし、その列がもう縦に動かないとき（短い列・端まで来た）は横に
        const cb = e.target.closest(".kx-cscol-b");
        const canV = e.deltaY > 0 ? cb.scrollTop + cb.clientHeight < cb.scrollHeight - 1 : cb.scrollTop > 0;
        if (canV) return;
      }
      board.scrollLeft += e.deltaY; e.preventDefault();
    }, { passive: false });
    board.addEventListener("dragover", (e) => { const r0 = board.getBoundingClientRect(); if (e.clientX > r0.right - 70) board.scrollLeft += 18; else if (e.clientX < r0.left + 70) board.scrollLeft -= 18; });
    setTimeout(paintNav, 0);
    const COLT = "application/x-kx-col";
    // 列そのもの（どこでも）をつかむと列が動く。会社のカードをつかんだときは、カードの方
    board.querySelectorAll(".kx-cscol[draggable]").forEach((col0) => {
      col0.addEventListener("dragstart", (e) => {
        if (e.target.closest && e.target.closest("[data-open]")) return;
        e.dataTransfer.setData(COLT, col0.dataset.colkey); e.dataTransfer.effectAllowed = "move"; col0.classList.add("col-dragging");
      });
      col0.addEventListener("dragend", () => { board.querySelectorAll(".col-dragging,.col-over-l,.col-over-r").forEach((x) => x.classList.remove("col-dragging", "col-over-l", "col-over-r")); });
    });
    const isColDrag = (e) => [...(e.dataTransfer.types || [])].includes(COLT);
    board.querySelectorAll("[data-cscol]").forEach((col) => {
      col.addEventListener("dragover", (e) => {
        if (!isColDrag(e)) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const r0 = col.getBoundingClientRect(); const left = e.clientX < r0.left + r0.width / 2;
        col.classList.toggle("col-over-l", left); col.classList.toggle("col-over-r", !left);
      }, true);
      col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("col-over-l", "col-over-r"); }, true);
      col.addEventListener("drop", (e) => {
        if (!isColDrag(e)) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const from = e.dataTransfer.getData(COLT); const to = col.dataset.colkey;
        const left = col.classList.contains("col-over-l");
        col.classList.remove("col-over-l", "col-over-r");
        if (!from || from === to) return;
        const keys = [...board.querySelectorAll("[data-colkey]")].map((x) => x.dataset.colkey).filter((k2) => k2 !== from);
        const at = keys.indexOf(to) + (left ? 0 : 1);
        keys.splice(at, 0, from);
        try { localStorage.setItem("kxCsColOrder", JSON.stringify(keys)); } catch {}
        const sl = board.scrollLeft; renderList(); const nb = $("lsTable").querySelector(".kx-csboard"); if (nb) nb.scrollLeft = sl;
      }, true);
    });
    board.querySelectorAll("[data-cscol]").forEach((col) => {
      col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("over"); });
      col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
      col.addEventListener("drop", async (e) => {
        e.preventDefault(); col.classList.remove("over");
        const ids = String(e.dataTransfer.getData("text/plain") || "").split(",").filter(Boolean);
        const to = col.dataset.cscol;
        const moving = ids.map((id2) => d.items.find((i2) => i2.id === id2)).filter((x) => x && sur(x.cs) !== sur(to));
        if (!moving.length) return;
        if (moving.length > 1 && !confirm(`${moving.length}社の担当を「${to ? sur(to) : "未定"}」にします。よろしいですか？`)) return;
        let ng = 0;
        for (const x of moving) {
          try { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ cs_name: to }) }); x.cs = to; }
          catch { ng++; }
        }
        sel.clear();
        renderList();
        if (ng) alert(`${ng}社は変えられませんでした。もう一度ためしてください`);
      });
    });
  } else {
    $("lsTable").style.overflowY = "";
    if (window.__lsTabPrev && window.__lsTabPrev !== "all") $("lsTable").scrollTop = 0;
    $("lsTable").innerHTML = items.length ? `<div class="kx-ucards">${items.map(card).join("")}</div>` : `<div class="kx-empty">${d.items.length ? "当てはまる会社がありません" : "まだ会社がありません。「SFから取り込み直す」か「＋ ユーザーを追加」で入れられます。"}</div>`;
    kxFitCards();
  }
  document.querySelectorAll("#vList [data-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.open)));
  document.querySelectorAll("#vList [data-dis]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    try { for (const rule of b.dataset.rule.split(",")) await api(`/api/kinxs/accounts/${encodeURIComponent(b.dataset.dis)}`, { method: "PUT", body: JSON.stringify({ dismiss: rule }) }); await loadList(); }
    catch (er) { alert(er.message); }
  }));
  // 絞り込んだときの社数（2026-11-11 田中さん）
  { const shown = items.length; const live0 = d.items.filter((x) => !x.archived).length;
    $("lsSt").innerHTML = shown != null && shown !== live0 ? `<b style="color:#0E6B4E;font-size:13px">${shown}社</b> ／ 全${d.items.length}社` : `全${d.items.length}社`; }
}
// 検索：日本語の変換中は描き直さない（変換が途中で消える）。打ち終わって少し待ってから描き直す（2026-11-26 田中さん「検索の変換が拒否られることがある」）
function kxSearchWire(el, fn) {
  if (!el) return; let tm = 0;
  el.addEventListener("input", (e) => { if (e.isComposing) return; clearTimeout(tm); tm = setTimeout(fn, 180); });
  el.addEventListener("compositionend", () => { clearTimeout(tm); tm = setTimeout(fn, 180); });
}
kxSearchWire($("lsQ"), renderList);
document.querySelectorAll("[data-lstab]").forEach((b) => b.addEventListener("click", () => { window.__lsTab = b.dataset.lstab; renderList(); }));
$("lsCs").addEventListener("change", renderList);

// ===== 企業詳細（どちらの画面からも開く）=====
// ① 企業情報（HP・住所・電話・担当者／受注日・受注者／ヘルプサイト／DOCのURL：VR・AI）
function kxLinkBox(d) {
  const x = d.item || {};
  if (!x.manual) return "";
  return `<section class="kx-c2 kx-linkbox"><div class="kx-c2h"><b>SFの商談に紐づいていません</b><span class="kx-note">クロスの商談で受注しているもの（申込書回収（06）以降）か、追加商談（追加商談_X_）を選ぶと、その商談の商品・受注日・契約終了日、取引先のHPなどがSFから入ります（手で入れた中身は引き継ぎます）</span></div>
    <div class="row"><input class="kx-in" data-lk-q value="${esc(x.name)}" placeholder="会社名・商談名で探す" /><button type="button" class="hp-b" data-lk-search>探す</button></div>
    <div data-lk-list class="kx-lk-list"><span class="kx-note">探しています…</span></div>
    <div class="row"><input class="kx-in" data-lk-id placeholder="または、SFの商談のURL・ID（006…）を貼る（いくつでも、空白で区切る）" /><button type="button" class="hp-b" data-lk-id-go>この商談と紐づける</button></div>
  </section>`;
}
function kxCoPane(d) {
  const f = d.info || {}; const src = f.source || {};
  const tag = (k) => (src[k] ? `<span class="kx-src">${esc(src[k])}</span>` : "");
  const href = (u) => (/^https?:/.test(u) ? u : `https://${u}`);
  const val = (v, kind) => !v ? '<span class="kx-none">未登録</span>' : kind === "url" ? `<a href="${esc(href(v))}" target="_blank" rel="noopener">${esc(String(v).replace(/^https?:\/\//, "").replace(/\/$/, ""))} ↗</a>` : kind === "tel" ? kxTelLink(v) : kind === "mail" ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : esc(v);
  //   主担当（main）をいちばん上に出す（2026-12-21 田中さん「主担当を必ず選択して上に表示させれるようにしたい」）。印が無い会社は、今の1人めを主担当とみなす
  const contacts = (() => { const a = (f.contacts || []).slice(); const i = a.findIndex((c) => c && c.main); if (i > 0) a.unshift(a.splice(i, 1)[0]); return a; })();
  const pw = (v) => `<span class="kx-pw" data-pw="${esc(v || "")}">••••••••</span><button type="button" class="hp-b" data-pw-show>見る</button><button type="button" class="hp-b" data-copy="${esc(v || "")}">コピー</button>`;
  const head = (t, edit) => `<div class="kx-c2h"><b>${t}</b>${edit ? '<button type="button" class="kx-ed" data-edit>編集</button>' : ""}</div>`;
  return `${kxLinkBox(d)}<div class="kx-co-grid">
    <div class="kx-co-col">
      <section class="kx-c2" data-sec>
        ${head("企業情報", true)}
        <div class="kx-view">
          <div class="kx-dl"><span>HP</span><div>${val(f.website, "url")} ${tag("website")}</div><span>住所</span><div>${val(f.address)} ${tag("address")}</div><span>電話番号</span><div>${val(f.phone, "tel")} ${tag("phone")}</div>
            <span>販売区分</span><div data-sales="channel"><span class="kx-note">SFを読んでいます…</span></div><span>サーカスNo</span><div data-sales="circus"><span class="kx-note">…</span></div><span>初期費用</span><div data-sales="initial"><span class="kx-note">…</span></div></div>
          ${f.sfNote && (!f.website || !f.address || !f.phone) ? `<div class="kx-note" style="margin-top:8px">${esc(f.sfNote)}${/見つかりません/.test(f.sfNote) ? "。「編集」で入れられます" : ""}</div>` : ""}
        </div>
        <div class="kx-editbox kx-form">
          <label>HP</label><input class="kx-in" data-info="website" data-src="${esc(src.website || "")}" value="${esc(f.website || "")}" placeholder="https://" />
          <label>住所</label><input class="kx-in" data-info="address" data-src="${esc(src.address || "")}" value="${esc(f.address || "")}" />
          <label>電話番号</label><input class="kx-in" data-info="phone" data-src="${esc(src.phone || "")}" value="${esc(f.phone || "")}" />
          <div class="kx-edact"><button type="button" class="hp-b" data-cancel>やめる</button><button type="button" class="kx-btn kx-pri" data-save-info>保存</button></div>
        </div>
      </section>
      <section class="kx-c2" data-sec>
        ${head(`先方の担当者 ${tag("contacts")}`, true)}
        <div class="kx-view">${contacts.length ? contacts.map((c, ci) => `<div class="kx-person"><div class="av">${esc((c.name || "？").slice(0, 1))}</div><div style="min-width:0"><div class="nm">${ci === 0 ? '<em class="kx-mainb">主担当</em>' : ""}${esc(c.name || "（お名前なし）")}${c.title ? `<span>${esc(c.title)}</span>` : ""}</div><div class="ct">${c.phone ? val(c.phone, "tel") : ""}${c.email ? `　✉ ${val(c.email, "mail")}` : ""}</div></div></div>`).join("") : '<span class="kx-none">未登録</span>'}</div>
        <div class="kx-editbox">
          <div data-ct-rows>${(contacts.length ? contacts : [{}]).map((c, ci) => `<div class="kx-ct" data-sfid="${esc(c.sf_id || "")}"><label class="kx-ctmain" title="主担当（いちばん上に出ます）"><input type="radio" name="kxCtMain" data-ct="main" ${ci === 0 ? "checked" : ""} />主</label><input class="kx-in" data-ct="last" value="${esc(kxNameParts(c.name)[0])}" placeholder="苗字" /><input class="kx-in" data-ct="first" value="${esc(kxNameParts(c.name)[1])}" placeholder="名前" /><input class="kx-in" data-ct="title" value="${esc(c.title || "")}" placeholder="部署・役職" /><input class="kx-in" data-ct="phone" value="${esc(c.phone || "")}" placeholder="電話番号" /><input class="kx-in" data-ct="email" value="${esc(c.email || "")}" placeholder="メールアドレス" /><button type="button" class="hp-b" data-ct-del>消す</button></div>`).join("")}</div>
          <div class="kx-edact"><button type="button" class="hp-b" data-ct-add style="margin-right:auto">＋ 担当者を追加</button><button type="button" class="hp-b" data-cancel>やめる</button><button type="button" class="kx-btn kx-pri" data-save-info>保存</button></div>
        </div>
      </section>
      ${kxLabelSchedPane(d, "label")}
    </div>
    <div class="kx-co-col">
      <section class="kx-c2">
        ${head("受注")}
        <div class="kx-kpi2"><div><span>受注日</span><b>${f.booked ? esc(f.booked.replace(/-/g, "/")) : "—"}</b></div><div><span>受注者</span><b>${esc(f.bookedBy || "—")}</b></div></div>
      </section>
      <!-- ヘルプサイトのカードは、UI刷新（2026-11-04 久野さんの要望書）で外した -->
      <section class="kx-c2" data-sec>
        ${head("掲載先", true)}
        <div class="kx-view">${(f.places || []).length ? `<div>${f.places.map((p) => kxPlaceChip(p, true)).join("")}</div>` : '<span class="kx-none">まだ入っていません（「編集」で、どこに掲載しているかを入れられます）</span>'}</div>
        <div class="kx-editbox">
          <div class="kx-note" style="margin-bottom:6px">どこに掲載しているか（採用サイト・マイナビ・Instagram など）と、そのページの URL。何件でも入れられます</div>
          <div data-plc-rows>${((f.places || []).length ? f.places : [{}]).map((p) => kxPlaceRow(p)).join("")}</div>
          <datalist id="kxPlaceList">${KX_PLACES.map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist>
          <div class="kx-edact"><button type="button" class="hp-b" data-plc-add style="margin-right:auto">＋ 掲載先を追加</button><button type="button" class="hp-b" data-cancel>やめる</button><button type="button" class="kx-btn kx-pri" data-save-info>保存</button></div>
        </div>
      </section>
      <section class="kx-c2" data-sec>
        ${head("DOC", true)}
        <div class="kx-view"><div class="kx-dl"><span>VR</span><div>${val(f.vrUrl, "url")} ${tag("vrUrl")}</div><span>AI<br><small>候補者画面</small></span><div>${val(f.aiUrl, "url")} ${tag("aiUrl")}</div><span>AI<br><small>管理画面</small></span><div>${val(f.adminUrl || "https://casual-interview-api.brainverse-ai.com/", "url")} <span class="kx-none">（全社共通）</span></div></div></div>
        <div class="kx-editbox kx-form">
          <label>VR（URL）</label><input class="kx-in" data-info="vr_url" value="${esc(f.vrUrl || "")}" placeholder="https://" />
          <label>AI（候補者画面のURL）</label><input class="kx-in" data-info="ai_url" value="${esc(f.aiUrl || "")}" placeholder="https://" />
          <div class="kx-edact"><button type="button" class="hp-b" data-cancel>やめる</button><button type="button" class="kx-btn kx-pri" data-save-info>保存</button></div>
        </div>
        <div class="kx-sub2">AIの管理者のログイン情報</div>
        ${(f.docAiUsers || []).length ? `<div class="kx-note" style="margin:2px 0 6px">管理画面のユーザー管理から（${esc(String(f.docAiUsersAt || "").slice(0, 10).replace(/-/g, "/"))} 時点）。パスワードは管理画面にも出ないため、ここには出ません</div>`
          + f.docAiUsers.map((u) => `<div class="kx-acc"><div class="lb2">${esc(u.role || "ユーザー")}</div><div class="v"><span class="id">${esc(u.email)}</span><button type="button" class="hp-b" data-copy="${esc(u.email)}">コピー</button></div></div>`).join("") : ""}
        ${(f.ai || []).length ? f.ai.map((a) => `<div class="kx-acc" data-ai-i="${esc(a.id)}"><div class="lb2">${esc(a.label || "アカウント")}</div><div class="v"><span class="id">${esc(a.login || "—")}</span>${a.login ? `<button type="button" class="hp-b" data-copy="${esc(a.login)}">IDコピー</button>` : ""}</div>${a.has_pass ? `<div class="v"><span class="kx-pw" data-ai-pw>••••••••</span><button type="button" class="hp-b" data-ai-show>見る</button><button type="button" class="hp-b" data-ai-copy>コピー</button></div>` : ""}</div>`).join("")
          : (f.docAiUsers || []).length ? "" : `<span class="kx-none">まだありません（拡張機能を入れたパソコンで AI の管理画面の「ユーザー管理」を開くと、ここにメールが入ります。CS連携の企業カードの「AIアカウント」でも入れられます）</span>`}
      </section>
    </div>
  </div>`;
}
// ② ステータス（CS担当・利用目的・活用）。フェーズ・次回アクションは下に続く
function kxLabelSchedPane(d, part = "all") {
  const x = d.item || {}; const labs = new Set(x.prodLabels || []);
  const chip = (t, g) => `<button type="button" class="kx-us ${labs.has(t) ? "on" : ""}" data-pl="${esc(t)}" data-plg="${g}">${esc(t)}</button>`;
  const sns = (x.prodLabels || []).some((t) => KX_SNS_L.includes(t));
  const doc = (x.prodLabels || []).some((t) => KX_DOC_L.includes(t)) || !(x.prodLabels || []).length;
  const phases = (lsData && lsData.snsPhases) || (bdData && bdData.snsPhases) || ["計上", "コンテンツfix", "素材回収済", "制作指示出し済み", "初稿チェック前", "お客様初稿確認", "修正中", "修正チェック", "お客様修正案確認", "投稿依頼", "契約終了"];
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const order = ["計上予定", "フォローMTG設定済", "オンボーディング中", "利用中"]; const cur = order.indexOf(x.label);
  const sc = x.schedule;
  const schRows = sc && Array.isArray(sc.steps) ? sc.steps.map((st0) => { const pi = order.indexOf(st0.phase); const done = cur >= 0 && pi >= 0 && cur >= pi; const late = !done && st0.due < today; return `<div class="kx-sch-r ${done ? "done" : late ? "late" : "todo"}"><span class="d">${esc(st0.due.slice(5).replace("-", "/"))}${st0.estimated ? '<small class="kx-note">（目安）</small>' : ""}</span><span class="n">${esc(st0.name)}</span><span class="kx-note">${esc(st0.note || "")}</span><span class="st">${done ? "済" : late ? "遅れ" : "予定"}</span></div>`; }).join("") : "";
  const pis = x.productItems || [];
  const clsTag = (c, nm) => (c ? `<span class="kx-pl ${KX_SNS_L.includes(c) ? "sns" : "doc"}">${esc(c)}</span>` : /イベント/.test(String(nm || "")) ? '<span class="kx-pl nosf" title="商品ラベルには入れない商品">イベント</span>' : '<span class="kx-pl nosf" title="商品ラベルには入れない商品（取材費など）">対象外</span>');
  const prodTbl = `<div class="kx-sec"><div class="lb">SFの商談の商品<span class="kx-note" style="margin-left:8px">空間デザイン制作・スタンダード・ライト→空間／エントリー・アチコチバース→AI／取材費→対象外／それ以外→SNS</span></div>
      ${pis.length ? `<div class="kx-ptbl"><div class="h"><span>商品</span><span>区別</span><span>計上日</span><span>サーカスNo</span><span>SF商談ID</span><span>商談</span></div>${pis.map((p0) => `<div class="r"><span class="nm">${esc(p0.name)}</span><span>${clsTag(p0.cls, p0.name)}</span><span>${esc(String(p0.booked || "").replace(/-/g, "/") || "—")}</span><span data-circus-opp="${esc(p0.opp || "")}" data-circus-name="${esc(p0.oppName || "")}" style="font-variant-numeric:tabular-nums">…</span><span class="kx-oppid">${p0.opp ? `<a href="https://neo-media.my.salesforce.com/lightning/r/Opportunity/${encodeURIComponent(p0.opp)}/view" target="_blank" rel="noopener" title="SFの商談を開く">${esc(p0.opp)}</a><button type="button" class="kx-oppcp" data-copy="${esc(p0.opp)}" title="商談IDをコピー" aria-label="商談IDをコピー">⧉</button>` : "—"}</span><span class="kx-note">${esc(p0.oppName || p0.stage || "")}</span></div>`).join("")}</div>` : '<div class="kx-note">SFの商談の商品がありません（手で追加した会社か、まだ取り込んでいません）</div>'}
    </div>`;
  const kenSec = `<div class="kx-sec" data-ken-sec><div class="lb">検収書<span class="kx-note" style="margin-left:8px">PDFを企業ごとに残し、回収をチャットで知らせます</span></div><div data-ken-list data-ken-mode="list" class="kx-note">読み込んでいます…</div></div>`;
  const labelSec = `<div class="kx-sec kx-form"><div class="lb">商品ラベル${x.prodLabelsAuto ? '<span class="kx-src" style="margin-left:6px">自動（SFの商品から）</span>' : ""}</div>
      <label>DOC</label><div class="kx-usage">${KX_DOC_L.map((t) => chip(t, "DOC")).join("")}</div>
      <label>SNS</label><div class="kx-usage">${KX_SNS_L.map((t) => chip(t, "SNS")).join("")}</div>
      <div class="kx-edact">${!x.prodLabelsAuto ? '<button type="button" class="hp-b" data-pl-auto>自動に戻す</button>' : ""}<button type="button" class="kx-btn kx-pri" data-pl-save>ラベルを保存</button></div>
      ${sns ? `<label>SNSのフェーズ</label><div><select class="kx-in" data-sns-phase>${phases.map((p0) => `<option ${p0 === (x.snsPhase || "計上") ? "selected" : ""}>${esc(p0)}</option>`).join("")}</select></div>` : ""}
    </div>`;
  const schedSec = `${doc ? `<div class="kx-sec"><div class="lb" style="display:flex;align-items:center;gap:8px">掲載までのスケジュール（DOC）${sc ? `<span class="kx-note">${esc(new Date(sc.at).toLocaleDateString("ja-JP"))} に議事録から作成</span>` : ""}<span style="margin-left:auto;display:flex;gap:6px">${sc ? '<button type="button" class="hp-b" data-sch-doc>スケジュール資料を開く</button>' : ""}<button type="button" class="hp-b" data-sch-make>${sc ? "議事録から作り直す" : "議事録から作る"}</button></span></div>
      ${sc ? `<div class="kx-sch">${schRows}</div>` : '<div class="kx-note">まだありません。キックオフ・フォローの議事録から、掲載までの段取りと日付を作ります（予定より遅れると要注意に出ます）。</div>'}<span class="kx-note" data-sch-st></span></div>` : ""}`;
  if (part === "prod") return prodTbl;   // 企業情報のタブ（2026-11-10 田中さん：SFの商品は企業情報へ。検収書はステータスで扱う）
  if (part === "label") return labelSec;   // 先方の担当者の下（2026-11-10 田中さん）
  if (part === "sched") return schedSec;
  return prodTbl + kenSec + labelSec + schedSec;
}
function kxStatusPane(d) {
  const st = d.status || {}; const x = d.item || {}; const au = st.auto || {};
  const usages = (lsData && lsData.usages) || ["活用：公開掲載", "活用：限定公開", "活用予定", "活用検討中", "不明", "発生済み未納品", "解約企業"];
  const autoTag = (k) => (au[k] ? `<span class="kx-src">自動（${esc(au[k])}）</span>` : "");
  const none = '<span class="kx-none">未入力</span>';
  const naWhen = x.naAt ? new Date(x.naAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" }) : x.naDue ? x.naDue.slice(5).replace("-", "/") : "";
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const late = x.naDue && x.naDue < today;
  // ふだんの表示（文字で見やすく）
  const view = `<section class="kx-c2 kx-view kx-stsum">
      <div class="kx-c2h"><b>ステータス</b><button type="button" class="kx-ed" data-read-all style="margin-left:auto">議事録・メールから読み取る</button><button type="button" class="kx-ed" data-edit style="margin-left:6px">編集</button></div>
      <div class="kx-stgrid">
        <div class="cell"><span>CS担当</span><b>${st.cs ? esc(st.cs) : none}</b>${autoTag("cs")}</div>
        <div class="cell"><span>フェーズ</span><b><span class="kx-lab l-${esc(st.phase || "")}">${esc(st.phase || "—")}</span></b>${st.locked ? '<span class="kx-src">手で決めた</span>' : '<span class="kx-src">自動</span>'}</div>
        <div class="cell wide"><span>利用目的</span><b>${st.purpose ? esc(st.purpose) : none}</b>${autoTag("purpose")}</div>
        <div class="cell wide"><span>活用</span><b>${st.usage ? `<span class="kx-usage-v">${esc(st.usage)}</span>` : none}</b>${autoTag("usage")}</div>
      </div>
      <div class="kx-nabox${late ? " late" : ""}">
        <div class="h"><span>次回アクション</span>${String(st.naSource || "").startsWith("auto") ? `<span class="kx-src">自動（${esc(String(st.naSource).replace("auto:", ""))}）</span>` : ""}</div>
        ${x.na ? `<div class="t">${x.naType ? `<span class="kx-natag">${esc(x.naType)}</span>` : ""}${esc(x.na)}</div><div class="w">${naWhen ? `${late ? "⚠ 期日を過ぎています　" : ""}${esc(naWhen)}` : "日時：未定"}</div>` : '<div class="kx-none">まだありません（「議事録・メールから読み取る」で自動で入れられます）</div>'}
        ${x.naSuggest ? `<div class="kx-note" style="margin-top:6px">提案があります（編集で確認できます）：${esc(x.naSuggest.content)}</div>` : ""}
      </div>
      <span class="kx-note" data-read-st></span>
    </section>`;
  // 編集（今までの入力欄）
  const edit = `<div class="kx-sec kx-form kx-editbox"><div class="lb">ステータスを編集</div>
      <label>CS担当</label>${(() => {
        const opts = [...new Set((st.csOptions || []).filter(Boolean))];
        const sur = (n) => String(n || "").normalize("NFKC").trim().split(/[\s　]+/)[0];
        let cur = st.cs || "";
        if (cur && !opts.includes(cur)) { const hit = opts.find((o) => sur(o) === sur(cur) || o.startsWith(sur(cur)) || sur(cur).startsWith(sur(o))); if (hit) cur = hit; else opts.push(cur); }
        return `<select class="kx-in" data-st="cs_name"><option value="">（未定）</option>${opts.map((o) => `<option ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
      })()}
      <label>利用目的</label><input class="kx-in" data-st="purpose" value="${esc(st.purpose || "")}" placeholder="例：採用サイト掲載・カジュアル面談" />
      <label>活用</label><div class="kx-usage">${usages.map((u) => `<button type="button" class="kx-us ${st.usage === u ? "on" : ""}" data-usage="${esc(u)}">${esc(u)}</button>`).join("")}</div>
      <div class="kx-edact"><button type="button" class="hp-b" data-cancel>やめる</button><button type="button" class="kx-btn kx-pri" data-save-status>保存</button></div>
    </div>`;
  return view + edit;
}
// 会社の中身（detail）を先に取っておく・覚えておく（2026-11-25 田中さん「kinXs は全体的に動きが重たい。クリックしたらすぐモーダルが開かれてほしい」）。
//   detail は 1〜2 秒かかる（SF の取引先・担当者も読むため）。カーソルを会社に乗せた時点で読み始め、
//   押したらすぐ枠を出し、届いたら中身を入れる。一度開いた会社は 2 分間覚えておき、すぐ出してから裏で新しいものに入れ替える
const _kxDetail = new Map();   // id -> { at, p（読み込み中の Promise）, d }
function kxDetailGet(id, fresh) {
  const c = _kxDetail.get(id);
  if (!fresh && c && (c.p || Date.now() - c.at < 120000)) return c.p || Promise.resolve(c.d);
  //   保存のあとも、ふつうに読む（保存するとサーバーの覚えが捨てられるので、新しい中身が返る。一覧の読み直しと作り直しを1回にまとめられる）
  const p = api(`/api/kinxs/accounts/${encodeURIComponent(id)}/detail`).then((d) => { _kxDetail.set(id, { at: Date.now(), d }); return d; }).catch((e) => { _kxDetail.delete(id); throw e; });
  _kxDetail.set(id, { at: Date.now(), p, d: c && c.d });
  return p;
}
// 会社のカード・行（data-open などに会社の ID が付いているもの）にカーソルが乗ったら、先に読み始める
document.addEventListener("pointerover", (e) => {
  const el = e.target && e.target.closest && e.target.closest("[data-open],[data-id],[data-card],[data-kh-open],[data-ms-open],[data-tk-co],[data-tk-open]");
  const id = el && (el.dataset.open || el.dataset.id || el.dataset.card || el.dataset.khOpen || el.dataset.msOpen || el.dataset.tkCo || el.dataset.tkOpen);
  if (id && /^(001[0-9A-Za-z]{12,15}|manual-[\w-]+)$/.test(id) && !_kxDetail.has(id)) kxDetailGet(id).catch(() => {});
}, { passive: true });
// 企業モーダルの見出しの2段目に「CS担当（その場で変えられる）」と「DOC の企業ID（押すとコピー）」を出す（2026-11-25 田中さん）。
//   企業ID は AI（候補者画面）の URL の最後（brainverse-ai.com/<企業ID>）。無ければ CS連携のポータルの企業ID
function kxDocCompanyId(d) {
  const ai = (d.info && d.info.aiUrl) || "";
  // VR だけの会社は、VR の URL の「.aticoti」の前（polus.aticoti.com → polus）（2026-11-25 田中さん）
  const vr = (d.info && d.info.vrUrl) || "";
  return (/brainverse-ai\.com\/([A-Za-z0-9_-]+)/.exec(ai) || [])[1] || (/(?:^|\/\/|\.)([A-Za-z0-9_-]+)\.aticoti\./i.exec(vr) || [])[1] || (d.info && d.info.portal && d.info.portal.id) || "";
}
function kxHeadExtra(d) {
  const x = d.item, st = d.status || {};
  const opts = [...new Set((st.csOptions || []).filter(Boolean))];
  const sur = (n) => String(n || "").normalize("NFKC").trim().split(/[\s　]+/)[0];
  let cur = x.cs || "";
  if (cur && !opts.includes(cur)) { const hit = opts.find((o) => sur(o) === sur(cur) || o.startsWith(sur(cur)) || sur(cur).startsWith(sur(o))); if (hit) cur = hit; else opts.push(cur); }
  return `<span class="kx-hx"><span class="kx-note">CS担当</span><select class="kx-hx-cs" data-hx-cs title="CS担当を変える（すぐ保存）"><option value="">（未定）</option>${opts.map((o) => `<option ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></span>`;
}
// 社名のとなりの企業ID（押すとコピー）（2026-11-25 田中さん「会社名のとなりに企業IDをおいて」）
function kxHeadId(d) {
  const cid = kxDocCompanyId(d); if (!cid) return "";
  const ico = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="3"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>';
  return `<button type="button" class="kx-hx-id" data-hx-copy="${esc(cid)}" title="押すと DOC の企業IDをコピーします"><span class="kx-note">企業ID</span><b>${esc(cid)}</b>${ico}</button>`;
}
// 社名の下：NeoSTAGE と Salesforce の小さなマーク。押すとその会社のページを開く（2026-11-25 田中さん「社名の下のプラン名はいらない。ネオステ・SF のマークを小さく入れて、それぞれ企業のページへ」）。
//   NeoSTAGE は企業検索をこの会社で開く（拡張機能 kinbot-ext が入っていれば、そのまま検索まで進む）。SF は取引先のページ
function kxGoLinks(d) {
  const x = d.item;
  const sfId = /^001[0-9A-Za-z]{12,15}$/.test(x.id) ? x.id : ((d.info && d.info.sfAccountId) || "");
  const neo = `https://neo-crm.net/corp_search#kbsf=${encodeURIComponent(sfId || "")}&kbq=${encodeURIComponent(x.name || "")}&kbname=${encodeURIComponent(x.name || "")}`;
  return `<a class="kx-go" href="${esc(neo)}" target="_blank" rel="noopener" title="NeoSTAGE でこの会社を開く"><img src="/logo-neostage.png" alt="NeoSTAGE" class="neo" /></a>`
    + (sfId ? `<a class="kx-go" href="https://neo-media.lightning.force.com/lightning/r/Account/${esc(sfId)}/view" target="_blank" rel="noopener" title="Salesforce でこの会社（取引先）を開く"><img src="/logo-salesforce.png" alt="Salesforce" class="sf" /></a>` : "");
}
//   はじめに開くのは企業情報（2026-12-27 田中さん「企業カードを選択して一番見るのは企業情報。一番左に持ってきて」）。
//   タスクの行から開いたときだけは、押したタスクがすぐ見えるようにタスクのタブで開く（first="task"）
async function openDetail(id, reuse, first) {
  // 押したらすぐ枠を出す（中身は届いてから）。保存のあとの描き直し（reuse）は今の画面のまま
  let bg0 = reuse && reuse.bg;
  if (!bg0) {
    bg0 = document.createElement("div"); bg0.className = "kx-drawer-bg";
    const row = ((lsData && lsData.items) || []).find((y) => y.id === id) || {};
    bg0.innerHTML = `<aside class="kx-drawer" role="dialog" aria-busy="true" style="width:min(560px,100%)"><div style="display:flex;align-items:center;gap:14px"><div class="kx-dlogo">${row.logo ? `<img src="${esc(row.logo)}" alt="" />` : ""}</div><div style="min-width:0"><h2>${esc(row.name || "")}</h2><div class="kx-note">読み込んでいます…</div></div></div><div class="kx-sec" style="height:120px;opacity:.5"></div><div class="kx-sec" style="height:220px;opacity:.35"></div></aside>`;
    bg0.addEventListener("click", (e) => { if (e.target === bg0 && bg0.querySelector('[aria-busy="true"]')) bg0.remove(); });
    document.body.appendChild(bg0);
  }
  let d;
  const cached = !reuse && _kxDetail.get(id) && _kxDetail.get(id).d;
  try { d = reuse ? await kxDetailGet(id, "save") : (cached || await kxDetailGet(id)); } catch (e) { if (!reuse) bg0.remove(); alert(e.message); return; }
  if (!bg0.isConnected) return;   // 読み込み中に閉じた
  // 覚えていたものを出したときは、裏で新しいものを読み、変わっていたら描き直す（開いているタブ・スクロールはそのまま）
  if (cached) kxDetailGet(id, true).then((d2) => { if (bg0.isConnected && JSON.stringify(d2) !== JSON.stringify(cached)) { const on = bg0.querySelector("[data-tab].on"); const dr = bg0.querySelector(".kx-drawer"); openDetail(id, { bg: bg0, tab: on && on.dataset.tab, scroll: dr && dr.scrollTop }); } }).catch(() => {});
  const x = d.item;
  // 保存したあとは、モーダルを閉じずに中身だけ描き直す（開いていたタブ・スクロールの位置もそのまま）
  const bg = bg0; bg.className = "kx-drawer-bg";
  const tog = (key, val, opts) => `<div class="kx-tog" data-tog="${key}">${opts.map(([v, t]) => `<button type="button" data-v="${v}" class="${String(val) === String(v) ? "on" : ""}">${t}</button>`).join("")}</div>`;
  bg.innerHTML = `<aside class="kx-drawer" role="dialog" aria-label="${esc(x.name)}" style="width:min(560px,100%)">
    <div style="display:flex;align-items:center;gap:14px">
      <div class="kx-dlogo" data-logo-btn role="button" tabindex="0" title="押すと、ロゴを取り直す・手で入れる">${x.logo ? `<img src="${esc(x.logo)}" alt="" data-logo-img" />` : `<span class="mono">${esc((x.name || "？").replace(/^(株式会社|有限会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|公益財団法人|学校法人)\s*/, "").slice(0, 1))}</span>`}<span class="ed">ロゴ</span></div>
      <div style="min-width:0"><h2>${esc(x.name)}${(x.formerNames || []).length ? `<span class="kx-former-h">（旧：${esc(x.formerNames.slice().reverse().join("・旧："))}）</span>` : ""} <button type="button" class="kx-ren kx-pen" data-ren-open title="社名を変える（社名が変わったとき）" aria-label="社名を変える"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg></button>${kxHeadId(d)}</h2>
        <div class="kx-golinks">${kxGoLinks(d)}<span class="kx-uc-tags2 kx-head-tags">${kxCoTags(x)}</span>${d.info && d.info.groupParent ? `<button type="button" class="kx-chtag" style="background:#E1F5EE;color:#0d5b47;border:1px solid #9FD9C2;cursor:pointer" data-open-parent="${esc(d.info.groupParent.id)}" title="グループ会社。商品・企業ID・SF の取引先と商談は親の会社のものを使います。押すと親の会社を開きます">グループ：${esc(d.info.groupParent.name)}</button>` : ""}</div></div><button type="button" class="kx-btn" data-archive style="margin-left:auto" title="${x.archived ? "ユーザー一覧・フェーズ別に戻す" : "動いていない会社を、ユーザー一覧・フェーズ別から見えなくする（あとで戻せる）"}">${x.archived ? "アーカイブから戻す" : "アーカイブする"}</button><button type="button" class="kx-btn" data-x>閉じる</button></div>
    ${x.archived ? '<div class="kh-warn" style="margin:0">この会社はアーカイブしています（ユーザー一覧・フェーズ別には出ません）</div>' : ""}
    <div class="kx-logo-menu" data-ren-box hidden>
      <div class="h" style="width:100%"><b>社名を変える</b><span class="kx-note">今の名前は「旧社名」として残り、「新しい社名（旧：今の社名）」と出ます</span><button type="button" class="hp-b" data-ren-close style="margin-left:auto">しまう ▲</button></div>
      <div class="row"><input class="kx-in" data-ren-name placeholder="新しい社名（例：株式会社ASCare）" /><button type="button" class="hp-b" data-ren-save>変える</button></div>
      <div class="row"><input class="kx-in" data-ren-former value="${esc((x.formerNames || []).join("、"))}" placeholder="旧社名（、で区切る）" /><button type="button" class="hp-b" data-ren-former-save>旧社名を直す</button><span class="kx-note" data-ren-st></span></div>
    </div>
    <div class="kx-logo-menu" data-logo-menu hidden>
      <div class="h" style="width:100%"><b>ロゴ</b>${x.logoManual ? '<span class="kx-src">手で決めたロゴ</span>' : '<span class="kx-src">自動（HPから）</span>'}<button type="button" class="hp-b" data-logo-close style="margin-left:auto">しまう ▲</button></div>
      <button type="button" class="hp-b" data-logo="refetch">HPから取り直す</button>
      <div class="row"><input class="kx-in" data-logo-url placeholder="画像のURLを貼る（https://…）" /><button type="button" class="hp-b" data-logo="url">使う</button></div>
      <div class="row"><label class="hp-b" style="cursor:pointer">画像ファイルを選ぶ<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" data-logo-file hidden /></label><span class="kx-note">1MBまで。画面のスクリーンショットの切り抜きでも大丈夫です</span></div>
      <div class="row"><button type="button" class="hp-b" data-logo="clear">ロゴなし（頭文字）にする</button><span class="kx-note" data-logo-st style="margin-left:auto"></span></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="kx-lab l-${esc(x.label)}">${esc(x.label)}</span>${kxRenewNear(x) ? `<button type="button" class="kx-rank r-${x.rank} kx-rank-btn" data-rank-open title="押すと更新確度を変えられます" aria-expanded="false">${kxRk(x.rank)} <small>▾</small></button>` : ""}<span class="kx-note">更新月 ${x.renew ? esc(x.renew.replace("-", "/")) : "—"}${x.left != null ? `（${x.left < 0 ? `${-x.left}日過ぎ` : `あと${x.left}日`}）` : ""}${x.renewLocked ? "・手で決めた" : ""}</span>
      <button type="button" class="kx-ren" data-renew-open>更新月を変える</button>
      <span class="kx-renew-ed" data-renew-box hidden><input type="month" class="kx-in" data-renew-in value="${esc(x.renew || "")}" style="width:150px;height:30px" /><button type="button" class="hp-b" data-renew-save>保存</button>${x.renewLocked ? '<button type="button" class="hp-b" data-renew-auto title="手で決めた更新月をやめて、契約終了日の前月に戻す">自動に戻す</button>' : ""}<button type="button" class="hp-b" data-renew-cancel>やめる</button></span>${kxHeadExtra(d)}</div>
    <div class="kx-rank-pop" data-rank-pop hidden></div>
    ${x.alerts.length ? `<div class="kx-sec" style="background:#FFF7EA;border-color:#F0D5B0;color:#6B3700;font-size:12.5px"><b>要注意：</b>${x.alerts.map((a) => `${esc(a.rule)}（${esc(a.detail)}）`).join("／")}</div>` : ""}
    <div class="kx-tabs"><button type="button" class="on" data-tab="co">企業情報</button><button type="button" data-tab="task">タスク</button><button type="button" data-tab="info">活動記録</button><button type="button" data-tab="hire">採用状況</button><button type="button" data-tab="docai">候補者の質問</button></div>
    <div data-pane="hire" hidden style="display:flex;flex-direction:column;gap:12px"><div class="kx-sec" data-hire-box><div class="kx-note">「採用状況」を押すと、議事録から読み取ります…</div></div></div>
    <div data-pane="docai" hidden style="display:flex;flex-direction:column;gap:12px"><div class="kx-sec" data-docai-box><div class="kx-note">読み込んでいます…</div></div></div>
    <div data-pane="task" hidden style="display:flex;flex-direction:column;gap:12px">
      <section class="kx-tm">
        <div class="kx-tm-add">${window.KX_COPY ? "" : `<span class="kx-tm-plus">＋</span><input data-ctask-t placeholder="タスクを追加（例：検収書の回収をお願いする）　Enterで追加"><label class="kx-tm-due add" title="期日（なくてもよい）">期日<input type="date" data-ctask-d></label><label class="kx-tm-who add" title="だれのタスクにするか（CS担当以外にも託せます）"><span data-ctask-wl>自分</span><select data-ctask-who></select></label><button type="button" class="kx-btn kx-pri" data-ctask-add>追加</button>`}</div>
        <div data-ctask class="kx-note" style="padding:10px 4px">読み込んでいます…</div>
      </section>
      <details class="kx-more" data-na-more><summary>次回アクションの中身（目的・当日に確認すること・前回の宿題）</summary>${kxNextActSection(x)}</details>
    </div>
    <div data-pane="co" style="display:flex;flex-direction:column;gap:12px">${kxCoPane(d)}${kxLabelSchedPane(d, "prod")}</div>
    <div data-pane="info" hidden style="display:flex;flex-direction:column;gap:12px">
      ${kxNowCard(d)}
      ${kxGuideSec(d)}
      <details class="kx-more"><summary>CS担当・フェーズ・利用目的・活用を見る・直す</summary>${kxStatusPane(d)}</details>
      ${kxLabelSchedPane(d, "sched")}
      <details class="kx-more"><summary>請求・納品（フェーズの判定に使う項目）</summary>${kxOpsSection(x)}</details>
      ${kxRenewNear(x) ? `<div class="kx-sec"><div class="lb">更新確度</div><div class="kx-ranks">${RANKS.map(([k, l]) => `<button type="button" class="r-${k} ${x.rank === k ? "on" : ""}" data-rank="${k}" title="${esc(l)}" aria-label="${kxRk(k)} ${esc(l)}">${kxRk(k)}</button>`).join("")}</div></div>` : ""}
      <div class="kx-sec"><div class="lb">フェーズ${x.locked ? "（手で決めています）" : "（自動）"}</div>
        <select class="kx-in" data-label><option value="">自動に任せる（いま：${esc(x.autoLabel)}）</option>${(lsData && lsData.labels || ["計上予定", "フォローMTG設定済", "オンボーディング中", "利用中", "更新検討時期", "解約予定", "解約済み", "キャンセル", "エラー"]).map((l) => `<option ${x.locked && x.label === l ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
        <div class="kx-note" style="margin-top:6px">手で決めると、自動では戻しません（自動に任せるに戻すと、また自動で付きます）</div></div>
      <div class="kx-sec" style="display:grid;grid-template-columns:96px 1fr;gap:8px 10px;align-items:center">
        <span class="kx-note">検収書</span><div>${tog("kenshu_done", x.kenshuNa ? "na" : x.kenshuDone === true ? true : x.kenshuDone === false ? false : "", [["true", "回収済み"], ["false", "未回収"], ["na", "対象外"]])}${x.kenshuDone == null && !x.kenshuNa ? `<div class="kx-note" style="margin-top:3px">いま：${esc(x.kenshu)}${x.kenshu.includes("自動") ? "（もう使っている会社なので、完了あつかい）" : ""}</div>` : ""}</div>
        <span class="kx-note">納品メール</span><div>${tog("mail_done", x.mailDone === true ? true : x.mailDone === false ? false : "", [["true", "送付済み"], ["false", "未送付"]])}${x.mailDone == null ? `<div class="kx-note" style="margin-top:3px">いま：${esc(x.mail)}${x.mail.includes("自動") ? "（もう使っている会社なので、完了あつかい）" : ""}</div>` : ""}</div>
        <span class="kx-note">掲載</span>${tog("published", x.published, [["true", "確認した（利用中）"], ["false", "まだ"]])}
      </div>
      <div class="kx-sec"><div class="lb" style="display:flex;align-items:center;gap:8px">次回アクション${x.naSource && x.naSource.startsWith("auto") ? `<span class="kx-auto">${esc(x.naSource.replace("auto:", ""))}から自動で入れました</span>` : ""}<button type="button" class="kx-btn" data-read-na style="margin-left:auto;height:28px;font-size:11.5px">Gmail・議事録から読む</button></div>
        ${x.naSuggest ? `<div class="kx-sug"><div><b>提案</b>（${esc(x.naSuggest.source)}より）${esc(x.naSuggest.type)}・${esc(x.naSuggest.at ? new Date(x.naSuggest.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "日時なし")}<div style="margin-top:2px">${esc(x.naSuggest.content)}</div>${x.naSuggest.basis ? `<div class="kx-note">根拠：${esc(x.naSuggest.basis)}</div>` : ""}</div><div style="display:flex;gap:6px;flex:none"><button type="button" class="kx-btn" data-adopt>採用する</button><button type="button" class="kx-btn" data-dismiss-sug>使わない</button></div></div>` : ""}
        <div style="display:flex;gap:8px;align-items:center"><select class="kx-in" data-natype style="max-width:120px">${["", "電話", "メール", "MTG", "資料送付", "その他"].map((t) => `<option value="${t}" ${x.naType === t ? "selected" : ""}>${t || "種別"}</option>`).join("")}</select>
          <input class="kx-in" data-na value="${esc(x.na)}" placeholder="例：更新の打診（料金の比較資料を送る）" /></div>
        <div style="display:flex;gap:8px;margin-top:8px;align-items:center"><span class="kx-note">日時</span><input type="datetime-local" class="kx-in" data-due value="${esc(x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(0, 16) : (x.naDue ? `${x.naDue}T09:00` : ""))}" style="max-width:220px" /><span class="kx-note" data-na-st></span><button type="button" class="kx-btn" data-save-na style="margin-left:auto">保存</button></div></div>
      <div class="kx-sec"><div class="lb">メモ</div><textarea class="kx-in" data-memo rows="3">${esc(x.memo)}</textarea><div style="display:flex;margin-top:8px"><button type="button" class="kx-btn" data-save-memo style="margin-left:auto">メモを保存</button></div></div>
      <div class="kx-sec kx-kv"><span>CS担当</span><span>${esc(x.cs || "未定")}</span><span>FS担当</span><span>${esc(x.fs || "—")}</span><span>最終接触</span><span>${x.lastTouch ? `${esc(fmtD(x.lastTouch))}（${x.sinceTouch}日前）` : "—"}</span><span>議事録</span><span>${x.meetings}件</span></div>
      ${x.kickBot ? `<a class="kx-btn" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none" href="/kinxs?p=cs&bot=${encodeURIComponent(x.kickBot)}">CS連携の企業カードを開く</a>` : ""}
      ${x.manual ? `<button type="button" class="kx-btn" data-del-user style="color:#8C1F1F;border-color:#F0C2BE">このユーザーを消す（手で追加したもの）</button>` : `<a class="kx-btn" style="display:inline-flex;align-items:center;justify-content:center;text-decoration:none" href="https://neo-media.my.salesforce.com/lightning/r/Account/${encodeURIComponent(x.id)}/view" target="_blank" rel="noopener">SFの取引先を開く ↗</a>`}
    </div>
    <div data-pane="tl" hidden style="display:flex;flex-direction:column;gap:12px">
      <section class="kx-sec" data-voice-box="${esc(x.id)}" hidden style="display:none"><div class="lb">要望・問い合わせ</div><div class="kx-note">読み込み中…</div></section>   <!-- 会社の詳しい画面の要望・問い合わせは一旦隠す（2026-11-30 田中さん）。左メニューの「要望・問い合わせ」はそのまま -->
      ${""/* これまでのサマリ（全体のスケジュール）は出さない（2026-11-26 田中さん「消していいよ」。道のりと重なるため） */}
      <div class="kx-sec"><div class="lb">電話・メールなど（議事録のない接触）を記録する</div>
        <div style="display:flex;gap:8px"><select class="kx-in" data-ctype style="max-width:110px"><option>電話</option><option>メール</option><option>Chat</option><option>商談</option><option>その他</option></select><input class="kx-in" data-ctext placeholder="話した内容を短く" /><button type="button" class="kx-btn" data-add-contact style="white-space:nowrap">記録する</button></div></div>
      ${(() => {
        const fmt = (t) => { const d0 = new Date(t); return isNaN(d0) ? "" : `${d0.getFullYear()}/${d0.getMonth() + 1}/${d0.getDate()} ${String(d0.getHours()).padStart(2, "0")}:${String(d0.getMinutes()).padStart(2, "0")}`; };
        const main = d.timeline.filter((t) => t.kind !== "label");
        const chg = d.timeline.filter((t) => t.kind === "label");
        const item = (t) => `<div class="it ${t.kind}" ${t.botId ? `data-mt="${esc(t.botId)}" role="button" tabindex="0" title="押すと議事録を開きます"` : ""}>
            <div class="t">${esc(t.title)}${t.botId ? ' <span class="kx-open">議事録を開く ›</span>' : ""}${t.url ? ` <a class="kx-mtlink" href="${esc(t.url)}" target="_blank" rel="noopener" data-noopen title="kinbotの議事録のページを別のタブで開く">kinbotで開く ↗</a>` : ""}</div>
            <div class="m">${esc(fmt(t.at))}${t.owner ? `・${esc(t.owner)}` : ""}${(() => { const pm = t.botId && x.mtgSummary && x.mtgSummary.perMeeting && x.mtgSummary.perMeeting[t.botId]; return pm ? `<span class="v2-hwc">この回で決まった宿題：先方${pm.theirs}件／当社${pm.ours}件</span>` : ""; })()}</div>${t.summary ? `<div class="b">${esc(t.summary)}</div>` : ""}</div>`;
        const follow = main.filter((t) => t.kind !== "mtg" || t.phase === "フォロー");
        const pre = main.filter((t) => t.kind === "mtg" && t.phase !== "フォロー");
        const mainHtml = main.length ? `<div class="kx-mgrp"><div class="h">フォロー（キックオフ含めそれ以降）<span>${follow.filter((t) => t.kind === "mtg").length}件</span></div>${follow.length ? follow.map(item).join("") : '<div class="kx-note">まだありません</div>'}</div>
          <div class="kx-mgrp"><div class="h">商談（キックオフより前）<span>${pre.length}件</span></div>${pre.length ? pre.map(item).join("") : '<div class="kx-note">ありません</div>'}</div>`
          : `<div class="kx-note">まだありません。会社名が予定名に入った商談の議事録が、ここに自動で並びます</div>`;
        const chgHtml = chg.length ? `<details class="kx-chg"><summary>変更の履歴（${chg.length}件）</summary><div class="kx-chg-list">${chg.map((t) => `<div class="c"><span class="w">${esc(fmt(t.at))}</span><b>${esc(t.title)}</b><span>${esc(t.summary)}</span><span class="who">${esc(t.owner || "")}</span></div>`).join("")}</div></details>` : "";
        return `<div class="kx-tl">${mainHtml}</div>${chgHtml}`;
      })()}
    </div>
  </aside>`;
  // ステータスのタブの並び：CS担当・利用目的・活用 → フェーズ → 次回アクション → メモ → そのほか（更新確度・納品）
  (() => {
    const pane = bg.querySelector('[data-pane="info"]'); if (!pane) return;
    pane.setAttribute("data-sec", "");
    const top = pane.querySelector(".kx-editbox") || pane.firstElementChild;
    const lbl = (pane.querySelector("[data-label]") || {}).closest?.(".kx-sec");
    const rk = (pane.querySelector(".kx-ranks") || {}).closest?.(".kx-sec");
    const dl = (pane.querySelector('[data-tog="kenshu_done"]') || {}).closest?.(".kx-sec");
    if (lbl && top) { top.after(lbl); lbl.classList.add("kx-editbox"); }
    const naSec = (pane.querySelector("[data-na]") || {}).closest?.(".kx-sec");
    if (naSec) { naSec.classList.add("kx-editbox"); (lbl || top).after(naSec); }
    // 更新確度は、上の確度の文字を押すと出る小窓へ。検収書・納品メール・掲載の切りかえは見せない（ステータスの道のりで1つずつ済みにする）（2026-11-10 田中さん）
    const pop = bg.querySelector("[data-rank-pop]"); if (rk && pop) { pop.appendChild(rk); }
    if (dl) dl.style.display = "none";
  })();
  // 議事録のタブは活動記録にまとめる（2026-11-25 田中さん「議事録は活動記録にまとめてほしい」）。
  //   「いまどこ？」のすぐ下に、要望・問い合わせ・議事録のまとめ・接触の記録・議事録の一覧・変更の履歴を並べる
  { const tl = bg.querySelector('[data-pane="tl"]'), info = bg.querySelector('[data-pane="info"]');
    if (tl && info) { const w = document.createElement("div"); w.className = "kx-tl-in"; w.style.cssText = "display:flex;flex-direction:column;gap:12px";
      while (tl.firstChild) w.appendChild(tl.firstChild); const now = info.querySelector(".kx-now") || info.firstElementChild; if (now) now.after(w); else info.prepend(w); tl.remove(); } }
  if (reuse && reuse.tab === "tl") reuse.tab = "info";
  if (!bg.isConnected) document.body.appendChild(bg);
  kxCircusMount(bg, x); kxKenshuMount(bg, x); kxNowMount(bg); kxSalesMount(bg, x); kxCTaskMount(bg, x); kxGuideMount(bg, x, d);
  { const cs = bg.querySelector("[data-hx-cs]"); if (cs) cs.addEventListener("change", () => put({ cs_name: cs.value }));
    const cp = bg.querySelector("[data-hx-copy]"); if (cp) cp.addEventListener("click", async () => {
      const v = cp.dataset.hxCopy; try { await navigator.clipboard.writeText(v); } catch { const t = document.createElement("textarea"); t.value = v; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); }
      const b = cp.querySelector("b"); const old0 = b.textContent; b.textContent = "コピーしました"; cp.classList.add("ok"); setTimeout(() => { b.textContent = old0; cp.classList.remove("ok"); }, 1200);
    }); }
  { const t0 = reuse ? "" : first; if (t0 && t0 !== "co") { bg.querySelectorAll("[data-tab]").forEach((x2) => x2.classList.toggle("on", x2.dataset.tab === t0)); bg.querySelectorAll("[data-pane]").forEach((p2) => { p2.hidden = p2.dataset.pane !== t0; }); } }
  if (reuse) {
    if (reuse.tab) { bg.querySelectorAll("[data-tab]").forEach((x2) => x2.classList.toggle("on", x2.dataset.tab === reuse.tab)); bg.querySelectorAll("[data-pane]").forEach((p2) => { p2.hidden = p2.dataset.pane !== reuse.tab; }); }
    const dr = bg.querySelector(".kx-drawer"); if (dr && reuse.scroll) dr.scrollTop = reuse.scroll;
    if (reuse.msg) { const t = document.createElement("div"); t.className = "kx-saved"; t.textContent = reuse.msg; bg.querySelector(".kx-drawer").appendChild(t); setTimeout(() => t.remove(), 1600); }
  }
  const close = () => bg.remove();
  { const op = bg.querySelector("[data-open-parent]"); if (op) op.addEventListener("click", () => openDetail(op.dataset.openParent)); }
  const again = async (msg = "保存しました") => {
    const tab = (bg.querySelector("[data-tab].on") || {}).dataset?.tab || "co";
    const scroll = (bg.querySelector(".kx-drawer") || {}).scrollTop || 0;
    await openDetail(id, { bg, tab, scroll, msg });
  };
  const refresh = async () => { if (VIEW === "list") await loadList(); else if (VIEW === "board") await loadBoard(); else if (VIEW === "pub") return renderPub(); else if (VIEW === "voice") return renderVoices(); else if (VIEW === "home") return kxRefreshAll(); else if (VIEW === "missing") return; else await load(); };   // ホームも数え直す（2026-11-26 田中さん「ステージを変えたらすぐに変えてほしい。今はページを更新しないと変わらない」）
  const put = async (body, redraw = true) => { try { const r0 = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }); refresh().catch(() => {}); if (VIEW !== "home" && document.querySelector("[data-mine-big]")) kxRefreshAll();
      // 情報不足（ホームの枠・情報不足のページ）も読み直す（2026-11-10 久野さん）
      if (typeof kh2 !== "undefined" && kh2 && VIEW === "home") api("/api/kinxs/missing").then((d) => { kh2.miss = d; renderHomeV2(); }).catch(() => {});
      if (VIEW === "missing" && typeof loadMissing === "function") loadMissing(false); // 担当者を SF の取引先責任者に入れた結果も知らせる（2026-11-17）
      // 電話フォローの画面に出している担当者名・電話も読み直す（2026-11-17 田中さん「担当者名はいっているのに」）
      try { if (body && body.info && typeof kc !== "undefined" && kc.inf) { delete kc.inf[id]; if (VIEW === "call") renderCallV2(); } } catch {}
      const sc = r0 && r0.sfContacts; const scMsg = sc ? (sc.error ? `保存しました（SFの取引先責任者には入れられませんでした：${sc.error}）` : (sc.created.length || sc.updated.length) ? `保存して、SFの取引先責任者に${sc.created.length ? `${sc.created.length}人追加` : ""}${sc.created.length && sc.updated.length ? "・" : ""}${sc.updated.length ? `${sc.updated.length}人更新` : ""}しました` : "") : "";
      if (redraw) await again(scMsg || (r0 && r0.logoRefetched ? "保存して、新しいHPからロゴを取り直しました" : undefined)); } catch (e) { alert(e.message); } };
  if (!bg.dataset.wired) { bg.dataset.wired = "1"; bg.addEventListener("click", (e) => { if (e.target === bg) bg.remove(); }); }
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => {
    bg.querySelectorAll("[data-tab]").forEach((x2) => x2.classList.toggle("on", x2 === b));
    bg.querySelectorAll("[data-pane]").forEach((p2) => { p2.hidden = p2.dataset.pane !== b.dataset.tab; });
    if (b.dataset.tab === "hire") kxHireLoad(bg, id, false);
    if (b.dataset.tab === "docai") kxDocAiLoad(bg, d);
  }));
  if (reuse && reuse.tab === "hire") kxHireLoad(bg, id, false);
  if (reuse && reuse.tab === "docai") kxDocAiLoad(bg, d);
  bg.querySelectorAll("[data-rank]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/rank`, { method: "PUT", body: JSON.stringify({ rank: b.dataset.rank }) }); refresh().catch(() => {}); await again(`更新確度を ${b.dataset.rank} にしました`); } catch (e) { alert(e.message); }
  }));
  bg.querySelector("[data-label]").addEventListener("change", (e) => put({ main_label: e.target.value || "" }));
  bg.querySelectorAll("[data-tog]").forEach((g) => g.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => put(g.dataset.tog === "kenshu_done" && b.dataset.v === "na" ? { kenshu_na: true } : { [g.dataset.tog]: b.dataset.v === "true" }))));
  bg.querySelector("[data-save-na]").addEventListener("click", () => put({ na_text: bg.querySelector("[data-na]").value, na_type: bg.querySelector("[data-natype]").value, na_at: bg.querySelector("[data-due]").value }));
  const rd = bg.querySelector("[data-read-na]");
  if (rd) rd.addEventListener("click", async () => {
    const st = bg.querySelector("[data-na-st]"); rd.disabled = true; st.textContent = "Gmail・議事録を読んでいます…（30秒ほど）";
    try {
      const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/read-na`, { method: "POST" });
      if (!r.ok) { st.textContent = r.reason || "読み取れませんでした"; rd.disabled = false; return; }
      refresh().catch(() => {}); await again(r.applied ? "次回アクションを入れました" : "提案を出しました（手で入れた次回アクションはそのまま）");
    } catch (e) { st.textContent = "読めませんでした：" + e.message; rd.disabled = false; }
  });
  const ra = bg.querySelector("[data-read-all]");
  if (ra) ra.addEventListener("click", async () => {
    const st2 = bg.querySelector("[data-read-st]"); ra.disabled = true; st2.textContent = "議事録・メールを読んでいます…（30秒ほど）";
    try {
      const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/read-na`, { method: "POST" });
      if (!r.ok) { st2.textContent = r.reason || "読み取れませんでした"; ra.disabled = false; return; }
      refresh().catch(() => {}); await again((r.filled || []).length ? `${r.filled.join("・")}を入れました` : r.suggest ? "次回アクションの提案を出しました" : "読み取りました");
    } catch (e) { st2.textContent = "読めませんでした：" + e.message; ra.disabled = false; }
  });
  const ad = bg.querySelector("[data-adopt]"); if (ad) ad.addEventListener("click", () => put({ adopt_suggest: true }));
  const ds = bg.querySelector("[data-dismiss-sug]"); if (ds) ds.addEventListener("click", () => put({ dismiss_suggest: true }));
  bg.querySelector("[data-save-memo]").addEventListener("click", () => put({ memo: bg.querySelector("[data-memo]").value }));
  bg.querySelectorAll("[data-mt]").forEach((el) => {
    el.addEventListener("click", (e) => { if (e.target.closest("a")) return; openMeeting(el.dataset.mt); });   // 「kinbotで開く ↗」はリンクのまま
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") openMeeting(el.dataset.mt); });
  });
  bg.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { const sec = b.closest("[data-sec]"); sec.classList.add("editing"); const first = sec.querySelector(".kx-editbox input"); if (first) first.focus(); }));
  bg.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () => b.closest("[data-sec]").classList.remove("editing")));
  // 企業情報：担当者の行・保存・パスワード
  const ctBox = bg.querySelector("[data-ct-rows]");
  const ctRow = () => `<div class="kx-ct"><label class="kx-ctmain" title="主担当（いちばん上に出ます）"><input type="radio" name="kxCtMain" data-ct="main" />主</label><input class="kx-in" data-ct="last" placeholder="苗字" /><input class="kx-in" data-ct="first" placeholder="名前" /><input class="kx-in" data-ct="title" placeholder="部署・役職" /><input class="kx-in" data-ct="phone" placeholder="電話番号" /><input class="kx-in" data-ct="email" placeholder="メールアドレス" /><button type="button" class="hp-b" data-ct-del>消す</button></div>`;
  const wireCt = () => bg.querySelectorAll("[data-ct-del]").forEach((b) => { b.onclick = () => { b.closest(".kx-ct").remove(); if (!ctBox.querySelector(".kx-ct")) { ctBox.insertAdjacentHTML("beforeend", ctRow()); wireCt(); } ctMainFix(); }; });
  //   主担当は必ず1人。選ばれていなければ、いちばん上の人を主担当にする
  const ctMainFix = () => { if (ctBox && !ctBox.querySelector('[data-ct="main"]:checked')) { const r0 = ctBox.querySelector('[data-ct="main"]'); if (r0) r0.checked = true; } };
  if (ctBox) { wireCt(); bg.querySelector("[data-ct-add]").addEventListener("click", () => { ctBox.insertAdjacentHTML("beforeend", ctRow()); wireCt(); }); }
  kxVoiceMount(bg);
  // 掲載先の行（2026-11-17 久野さん）
  const plBox = bg.querySelector("[data-plc-rows]");
  const wirePl = () => bg.querySelectorAll("[data-plc-del]").forEach((b) => { b.onclick = () => { b.closest(".pl-row").remove(); if (!plBox.querySelector(".pl-row")) { plBox.insertAdjacentHTML("beforeend", kxPlaceRow({})); wirePl(); } }; });
  if (plBox) { wirePl(); bg.querySelector("[data-plc-add]").addEventListener("click", () => { plBox.insertAdjacentHTML("beforeend", kxPlaceRow({})); wirePl(); }); }
  bg.querySelectorAll("[data-save-info]").forEach((b) => b.addEventListener("click", () => {
    // 直した欄だけを保存する（SFから来た値をそのまま手入力として残さないため）
    // 直した欄に加えて、SF にも手入力にも無い値（メールのドメイン・CS連携などから出していた値）も、そのまま保存して SF に書く（2026-11-12 田中さん）
    const info = {}; bg.querySelectorAll("[data-info]").forEach((el) => { const sk = String(el.dataset.src || ""); if (el.value !== el.defaultValue || (el.value.trim() && sk && !/^(SF|手入力)/.test(sk))) info[el.dataset.info] = el.value; });
    const ctSec = bg.querySelector("[data-ct-rows]") && bg.querySelector("[data-ct-rows]").closest("[data-sec]");
    if (ctSec && ctSec.classList.contains("editing")) { const rows0 = [...bg.querySelectorAll(".kx-ct")]; let mi = rows0.findIndex((r) => r.querySelector('[data-ct="main"]')?.checked); if (mi < 0) mi = 0; if (mi > 0) rows0.unshift(rows0.splice(mi, 1)[0]); info.contacts = rows0.map((r, ri) => ({ main: ri === 0, name: [r.querySelector('[data-ct="last"]').value.trim(), r.querySelector('[data-ct="first"]').value.trim()].filter(Boolean).join(" "), title: r.querySelector('[data-ct="title"]').value, phone: r.querySelector('[data-ct="phone"]').value, email: r.querySelector('[data-ct="email"]').value, sf_id: r.dataset.sfid || "" })); }
    const plSec = plBox && plBox.closest("[data-sec]");
    if (plSec && plSec.classList.contains("editing")) {
      const rows = [...plBox.querySelectorAll(".pl-row")].map((r) => ({ where: r.querySelector('[data-plc="where"]').value.trim(), url: r.querySelector('[data-plc="url"]').value.trim(), memo: r.querySelector('[data-plc="memo"]').value.trim() })).filter((p) => p.where || p.url);
      const bad = rows.find((p) => p.url && !/^https?:\/\//i.test(p.url)); if (bad) { alert(`URL は https:// から入れてください（${bad.url}）`); return; }
      info.places = rows;
    }
    if (!Object.keys(info).length) { b.closest("[data-sec]")?.classList.remove("editing"); return; }
    put({ info });
  }));
  bg.querySelectorAll("[data-pw-show]").forEach((b) => b.addEventListener("click", () => { const v = b.previousElementSibling; const sh = v.textContent !== "●●●●●●"; v.textContent = sh ? "●●●●●●" : v.dataset.pw; b.textContent = sh ? "見る" : "隠す"; }));
  bg.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(b.dataset.copy); const o = b.textContent; b.textContent = "コピーしました"; setTimeout(() => { b.textContent = o; }, 1400); } catch { prompt("コピーしてください", b.dataset.copy); } }));
  const kb = (d.info || {}).kickBot;
  bg.querySelectorAll("[data-ai-show],[data-ai-copy]").forEach((b) => b.addEventListener("click", async () => {
    const row = b.closest("[data-ai-i]");
    try {
      const r = await api(`/api/cs/kickoffs/${encodeURIComponent(kb)}/ai-account?i=${encodeURIComponent(row.dataset.aiI)}`);
      if (b.hasAttribute("data-ai-show")) { row.querySelector("[data-ai-pw]").textContent = r.password || "（空）"; } else { await navigator.clipboard.writeText(r.password || ""); const o = b.textContent; b.textContent = "コピーしました"; setTimeout(() => { b.textContent = o; }, 1400); }
    } catch (e) { alert(e.message); }
  }));
  // ステータス：CS担当・利用目的・活用
  let usagePick = (d.status || {}).usage || "";
  bg.querySelectorAll("[data-usage]").forEach((b) => b.addEventListener("click", () => { usagePick = usagePick === b.dataset.usage ? "" : b.dataset.usage; bg.querySelectorAll("[data-usage]").forEach((x2) => x2.classList.toggle("on", x2.dataset.usage === usagePick)); }));
  const ss = bg.querySelector("[data-save-status]");
  if (ss) ss.addEventListener("click", () => put({ cs_name: bg.querySelector('[data-st="cs_name"]').value, purpose: bg.querySelector('[data-st="purpose"]').value, usage_status: usagePick }));
  { const li = bg.querySelector("[data-logo-img]"); if (li) li.addEventListener("error", () => { const sp = document.createElement("span"); sp.className = "mono"; sp.textContent = (x.name || "？").replace(/^(株式会社|有限会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|公益財団法人|学校法人)\s*/, "").slice(0, 1); li.replaceWith(sp); }); }
  // 更新月を変える（手で決めた更新月は、SFからの取り込みでも上書きしない）
  { const rbx = bg.querySelector("[data-renew-box]"), rop = bg.querySelector("[data-renew-open]");
    if (rop) rop.addEventListener("click", () => { rbx.hidden = false; rop.hidden = true; rbx.querySelector("[data-renew-in]").focus(); });
    const rcn = bg.querySelector("[data-renew-cancel]"); if (rcn) rcn.addEventListener("click", () => { rbx.hidden = true; rop.hidden = false; });
    // 保存したら、待たずにその場で表示を変える（モーダルの上・後ろの画面）。サーバーで読み直した内容はあとから入れ直す
    const applyRenewLocal = (v) => {
      const left = v ? Math.round((Date.parse(`${v}-01T00:00:00+09:00`) - Date.now()) / 86400000) : null;
      const note = rop && rop.previousElementSibling;
      if (note) note.textContent = `更新月 ${v ? v.replace("-", "/") : "—"}${left != null ? `（${left < 0 ? `${-left}日過ぎ` : `あと${left}日`}）` : ""}・手で決めた`;
      rbx.hidden = true; rop.hidden = false;
      const fix = (arr) => { for (const it of (arr || [])) if (it.id === id) { it.renew = v; it.left = left; it.renewLocked = true; } };
      try { if (typeof data !== "undefined" && data && data.items) { fix(data.items); if (VIEW === "renew") render(); } } catch {}
      try { if (typeof lsData !== "undefined" && lsData && lsData.items) { fix(lsData.items); if (VIEW === "list") renderList(); } } catch {}
      try { if (typeof bdData !== "undefined" && bdData && bdData.items) { fix(bdData.items); if (VIEW === "board") renderBoard(); } } catch {}
    };
    const rsv = bg.querySelector("[data-renew-save]"); if (rsv) rsv.addEventListener("click", async () => {
      const v = rbx.querySelector("[data-renew-in]").value; if (!/^\d{4}-\d{2}$/.test(v)) { alert("更新月を選んでください"); return; }
      rsv.disabled = true;
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ renew_month: v }) }); }
      catch (e) { rsv.disabled = false; alert(e.message); return; }
      applyRenewLocal(v);
      let toast = bg.querySelector(".kx-saved"); if (!toast) { toast = document.createElement("div"); toast.className = "kx-saved"; bg.querySelector(".kx-drawer").prepend(toast); }
      toast.textContent = `更新月を ${v.replace("-", "/")} にしました`; setTimeout(() => toast.remove(), 1800);
      refresh().catch(() => {}); again(`更新月を ${v.replace("-", "/")} にしました`).catch(() => {});
    });
    const rau = bg.querySelector("[data-renew-auto]"); if (rau) rau.addEventListener("click", async () => { try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ renew_auto: true }) }); refresh().catch(() => {}); await again("更新月を自動（契約終了日の前月）に戻しました"); } catch (e) { alert(e.message); } }); }
  // SFの商談と紐づける（手で入れた会社）
  const lkList = bg.querySelector("[data-lk-list]");
  if (lkList) {
    const doLink = async (oppIds, label) => {
      if (!oppIds.length) return;
      if (!confirm(`「${x.name}」を、SFの${label}に紐づけます。よろしいですか？`)) return;
      lkList.innerHTML = '<span class="kx-note">紐づけています…（SFの商談・商品を読むので、少しかかります）</span>';
      try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/link-opps`, { method: "POST", body: JSON.stringify({ oppIds }) }); close(); refresh().catch(() => {}); setTimeout(() => openDetail(r.id).catch(() => {}), 400); }
      catch (e) { lkList.innerHTML = `<span class="kx-note">紐づけられませんでした：${esc(e.message)}</span>`; }
    };
    const search = async (q) => {
      lkList.innerHTML = '<span class="kx-note">探しています…</span>';
      try {
        const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/sf-opps${q ? `?q=${encodeURIComponent(q)}` : ""}`);
        const its = r.items || [];
        if (!its.length) { lkList.innerHTML = '<span class="kx-note">クロスの受注・追加商談が見つかりませんでした。名前を短くして探すか、商談のURLを貼ってください</span>'; return; }
        lkList.innerHTML = its.map((c) => `<label class="kx-lk${c.kind === "追加商談" ? " xadd" : ""}"><input type="checkbox" data-lk-cb="${esc(c.id)}" ${c.same && c.kind !== "追加商談" ? "checked" : ""} /><div class="nm">${esc(c.name)}<span class="kx-src" style="${c.kind === "追加商談" ? "background:#F0EAFB;color:#523490" : ""}">${esc(c.kind || "クロス")}</span>${c.same ? '<span class="kx-src">取引先名が同じ</span>' : ""}<small>${esc(c.account)}・${esc(c.stage)}${c.booked ? `・受注 ${esc(c.booked.replace(/-/g, "/"))}` : ""}${c.owner ? `・FS ${esc(c.owner)}` : ""}</small></div></label>`).join("")
          + `<div style="display:flex;justify-content:flex-end"><button type="button" class="kx-btn kx-pri" data-lk-sel>選んだ商談と紐づける</button></div>`;
        lkList.querySelector("[data-lk-sel]").addEventListener("click", () => { const ids = [...lkList.querySelectorAll("[data-lk-cb]:checked")].map((cb) => cb.dataset.lkCb); if (!ids.length) { alert("商談を選んでください"); return; } doLink(ids, `商談${ids.length}件`); });
      } catch (e) { lkList.innerHTML = `<span class="kx-note">探せませんでした：${esc(e.message)}</span>`; }
    };
    search("");
    bg.querySelector("[data-lk-search]").addEventListener("click", () => search(bg.querySelector("[data-lk-q]").value.trim()));
    bg.querySelector("[data-lk-id-go]").addEventListener("click", () => { const ids = (bg.querySelector("[data-lk-id]").value.match(/006[0-9a-zA-Z]{12}(?:[0-9a-zA-Z]{3})?/g) || []); if (!ids.length) { alert("商談のURLかID（006…）を貼ってください"); return; } doLink(ids, `商談${ids.length}件`); });
  }
  // アーカイブ
  const arcB = bg.querySelector("[data-archive]");
  if (arcB) arcB.addEventListener("click", async () => {
    const to = !x.archived;
    if (to && !confirm(`${x.name} をアーカイブします。ユーザー一覧・フェーズ別に出なくなります（ユーザー一覧の「アーカイブ」から戻せます）。よろしいですか？`)) return;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ archived: to }) }); for (const dd of [lsData, bdData]) if (dd && dd.items) for (const it of dd.items) if (it.id === id) it.archived = to; if (VIEW === "list") renderList(); if (VIEW === "board") renderBoard(); refresh().catch(() => {}); await again(to ? "アーカイブしました" : "アーカイブから戻しました"); } catch (e) { alert(e.message); }
  });
  // 商品ラベル・SNSのフェーズ・スケジュール
  bg.querySelectorAll("[data-pl]").forEach((b) => b.addEventListener("click", () => b.classList.toggle("on")));
  const pls = bg.querySelector("[data-pl-save]"); if (pls) pls.addEventListener("click", () => put({ prod_labels: [...bg.querySelectorAll("[data-pl].on")].map((b) => b.dataset.pl) }));
  const pla = bg.querySelector("[data-pl-auto]"); if (pla) pla.addEventListener("click", () => put({ prod_labels: null }));
  const snsS = bg.querySelector("[data-sns-phase]"); if (snsS) snsS.addEventListener("change", () => put({ sns_phase: snsS.value }));
  const schM = bg.querySelector("[data-sch-make]");
  if (schM) schM.addEventListener("click", async () => {
    const st2 = bg.querySelector("[data-sch-st]"); schM.disabled = true; st2.textContent = "議事録を読んでスケジュールを作っています…（30秒ほど）";
    try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/schedule`, { method: "POST" }); if (!r.ok) { st2.textContent = r.reason || "作れませんでした"; schM.disabled = false; return; } refresh().catch(() => {}); await again("スケジュールを作りました"); }
    catch (e) { st2.textContent = e.message; schM.disabled = false; }
  });
  const schD = bg.querySelector("[data-sch-doc]");
  if (schD) schD.addEventListener("click", () => {
    const sc = x.schedule; if (!sc) return; const w = window.open("", "_blank"); if (!w) return;
    const rowsH = sc.steps.map((st0) => `<tr><td>${esc(st0.due.replace(/-/g, "/"))}${st0.estimated ? "（目安）" : ""}</td><td>${esc(st0.name)}</td><td>${esc(st0.note || "")}</td></tr>`).join("");
    w.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${esc(x.name)} 掲載までのスケジュール</title><style>body{font-family:"Hiragino Sans","Noto Sans JP",sans-serif;padding:32px;color:#1F2A26}h1{font-size:20px;margin:0 0 4px}p{color:#5A6B63;font-size:12px;margin:0 0 18px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #D5E2DB;padding:9px 12px;font-size:13px;text-align:left}th{background:#EEF6F1}td:first-child{white-space:nowrap;font-weight:700;width:130px}</style></head><body><h1>${esc(x.name)} 様　掲載までのスケジュール</h1><p>DOC（どこでもオープンカンパニー）／作成日 ${esc(new Date().toLocaleDateString("ja-JP"))}</p><table><thead><tr><th>日付</th><th>内容</th><th>備考</th></tr></thead><tbody>${rowsH}</tbody></table></body></html>`);
    w.document.close();
  });
  // 社名を変える
  const rbox = bg.querySelector("[data-ren-box]");
  const ro = bg.querySelector("[data-ren-open]"); if (ro) ro.addEventListener("click", (e) => { e.stopPropagation(); rbox.hidden = !rbox.hidden; if (!rbox.hidden) rbox.querySelector("[data-ren-name]").focus(); });
  const rc = bg.querySelector("[data-ren-close]"); if (rc) rc.addEventListener("click", () => { rbox.hidden = true; });
  const rst = bg.querySelector("[data-ren-st]");
  const rs = bg.querySelector("[data-ren-save]");
  if (rs) rs.addEventListener("click", async () => {
    const nn = bg.querySelector("[data-ren-name]").value.trim(); if (!nn) { rst.textContent = "新しい社名を入れてください"; return; }
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/rename`, { method: "POST", body: JSON.stringify({ name: nn }) }); refresh().catch(() => {}); await again(`社名を「${nn}」にしました（旧：${x.name}）`); } catch (e) { rst.textContent = e.message; }
  });
  const rfs = bg.querySelector("[data-ren-former-save]");
  if (rfs) rfs.addEventListener("click", async () => {
    const list = bg.querySelector("[data-ren-former]").value.split(/[、,，\n]/).map((v) => v.trim()).filter(Boolean);
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/rename`, { method: "POST", body: JSON.stringify({ former: list }) }); refresh().catch(() => {}); await again("旧社名を直しました"); } catch (e) { rst.textContent = e.message; }
  });
  // ロゴ：取り直す・URL・ファイル・なし
  const lmenu = bg.querySelector("[data-logo-menu]");
  const lbtn = bg.querySelector("[data-logo-btn]");
  // ふだんはしまっておく。ロゴを押すと開き、「しまう」・外を押す・Esc で閉じる
  if (lmenu) lmenu.hidden = true;
  if (lbtn) lbtn.addEventListener("click", (e) => { e.stopPropagation(); lmenu.hidden = !lmenu.hidden; });
  const lclose = bg.querySelector("[data-logo-close]"); if (lclose) lclose.addEventListener("click", () => { lmenu.hidden = true; });
  bg.addEventListener("click", (e) => { if (lmenu && !lmenu.hidden && !lmenu.contains(e.target) && !(lbtn && lbtn.contains(e.target))) lmenu.hidden = true; });
  bg.addEventListener("keydown", (e) => { if (e.key === "Escape" && lmenu && !lmenu.hidden) { e.stopPropagation(); lmenu.hidden = true; } });
  const lst = bg.querySelector("[data-logo-st]");
  const logoDo = async (body, msg) => {
    lst.textContent = "反映しています…";
    try {
      const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/logo`, { method: "POST", body: JSON.stringify(body) });
      refresh().catch(() => {});
      await again(body.mode === "refetch" ? (r.found ? "ロゴを取り直しました" : "HPからロゴが見つかりませんでした（URLかファイルで入れられます）") : msg);
    } catch (e) { lst.textContent = "できませんでした：" + e.message; }
  };
  bg.querySelectorAll("[data-logo]").forEach((b) => b.addEventListener("click", () => {
    const m = b.dataset.logo;
    if (m === "url") { const u = bg.querySelector("[data-logo-url]").value.trim(); if (!u) { lst.textContent = "画像のURLを入れてください"; return; } return logoDo({ mode: "url", url: u }, "ロゴを入れました"); }
    if (m === "clear") return logoDo({ mode: "clear" }, "ロゴなしにしました");
    return logoDo({ mode: "refetch" });
  }));
  const lf = bg.querySelector("[data-logo-file]");
  if (lf) lf.addEventListener("change", () => {
    const f = lf.files && lf.files[0]; if (!f) return;
    if (f.size > 1024 * 1024) { lst.textContent = "画像は1MBまでにしてください"; return; }
    const rd = new FileReader(); rd.onload = () => logoDo({ mode: "upload", data: rd.result }, "ロゴを入れました"); rd.readAsDataURL(f);
  });
  const delU = bg.querySelector("[data-del-user]");
  if (delU) delU.addEventListener("click", async () => {
    if (!confirm(`「${x.name}」をユーザーから消します。よろしいですか？`)) return;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "DELETE" }); close(); await refresh(); } catch (e) { alert(e.message); }
  });
  bg.querySelector("[data-add-contact]").addEventListener("click", () => { const t = bg.querySelector("[data-ctext]").value.trim(); if (!t) return; put({ contact: { type: bg.querySelector("[data-ctype]").value, text: t } }); });
}
// 議事録のモーダル（企業詳細の上に重ねて出す）
async function openMeeting(botId) {
  const bg = document.createElement("div"); bg.className = "kx-mt-bg";
  bg.innerHTML = `<div class="kx-mt" role="dialog" aria-label="議事録"><div class="kx-note">読み込み中…</div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);
  let m;
  try { m = await api(`/api/kinxs/meetings/${encodeURIComponent(botId)}`); }
  catch (e) { bg.querySelector(".kx-mt").innerHTML = `<div class="kx-note">開けませんでした：${esc(e.message)}</div><button type="button" class="kx-btn" data-x>閉じる</button>`; bg.querySelector("[data-x]").addEventListener("click", close); return; }
  const sm = m.summary || {};
  const list = (v) => (Array.isArray(v) ? v : []).map((x) => typeof x === "string" ? x : [x.task || x.item || x.text || x.content || x.title || "", x.owner || x.who ? `（${x.owner || x.who}）` : "", x.due ? `〜${x.due}` : ""].join("")).filter(Boolean);
  const sec = (title, v) => { const l = list(v); return l.length ? `<h4>${esc(title)}</h4><ul>${l.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""; };
  const known = ["overview", "key_points", "agreements", "customer_concerns", "action_items"];
  const extra = Object.entries(sm).filter(([k, v]) => !known.includes(k) && Array.isArray(v) && v.length && v.every((x) => typeof x === "string")).slice(0, 4);
  bg.querySelector(".kx-mt").innerHTML = `
    <div style="display:flex;align-items:flex-start;gap:10px"><div><h3>${esc(m.title || "（題名なし）")}</h3><div class="kx-note">${esc(new Date(m.at).toLocaleString("ja-JP"))}${m.owner ? `・${esc(m.owner)}` : ""}</div></div>
      <button type="button" class="kx-btn" data-x style="margin-left:auto">閉じる</button></div>
    <div data-video class="kx-video"><div class="kx-note">録画を探しています…</div></div>
    ${sm.overview ? `<h4>概要</h4><p>${esc(sm.overview)}</p>` : ""}
    ${sec("話したこと", sm.key_points)}${sec("決まったこと", sm.agreements)}${sec("先方の気にしていること", sm.customer_concerns)}${sec("やること", sm.action_items)}
    ${extra.map(([k, v]) => sec(k, v)).join("")}
    ${!sm.overview && !list(sm.key_points).length ? `<div class="kx-note">要約はまだありません</div>` : ""}
    <details ${m.transcript.length && !sm.overview ? "open" : ""}><summary class="kx-note" style="cursor:pointer;font-weight:700">文字起こし（${m.transcript.length + (m.more || 0)}発言）</summary>
      <div class="kx-tr" style="margin-top:8px">${m.transcript.length ? m.transcript.map((u) => `<div><b>${esc(u.who || "話者")}</b>${esc(u.text)}</div>`).join("") : "文字起こしはありません"}${m.more ? `<div class="kx-note">ほか ${m.more}発言（議事録のページで見られます）</div>` : ""}</div></details>
    <a class="kx-btn" style="align-self:flex-start;display:inline-flex;align-items:center;text-decoration:none" href="/history.html?bot=${encodeURIComponent(m.botId)}" target="_blank" rel="noopener">議事録のページで開く（録画・分析など）↗</a>`;
  bg.querySelector("[data-x]").addEventListener("click", close);
  // 録画（あれば）
  try {
    const r = await api(`/api/kinxs/meetings/${encodeURIComponent(botId)}/recording`);
    const box = bg.querySelector("[data-video]");
    if (!box) return;
    box.innerHTML = r.url ? `<video controls preload="metadata" playsinline src="${esc(r.url)}"></video>${r.source === "recall" ? `<div class="kx-note" style="margin-top:4px">録画はRecallから流しています（保存期限があります）</div>` : ""}` : `<div class="kx-note">この商談の録画はありません</div>`;
  } catch { const box = bg.querySelector("[data-video]"); if (box) box.innerHTML = `<div class="kx-note">録画を読み込めませんでした</div>`; }
}

// ユーザーを手で追加する
function openAddUser() {
  const bg = document.createElement("div"); bg.className = "kx-drawer-bg";
  bg.innerHTML = `<aside class="kx-drawer" role="dialog" aria-label="ユーザーを追加">
    <div style="display:flex;align-items:center;gap:10px"><h2>ユーザーを追加</h2><button type="button" class="kx-btn" data-x style="margin-left:auto">閉じる</button></div>
    <div class="kx-note">SFに無い会社や、取り込みに出てこない会社を手で足します。あとから企業詳細で、ラベル・確度・次回アクションなどを入れられます。</div>
    <div class="kx-sec" style="display:grid;grid-template-columns:110px 1fr;gap:10px;align-items:center">
      <label class="kx-note" for="auName">企業名 *</label><input class="kx-in" id="auName" placeholder="株式会社〇〇" />
      <label class="kx-note" for="auProd">契約商品</label><input class="kx-in" id="auProd" value="アチコチバース（年間プラン）" />
      <label class="kx-note" for="auBooked">計上日</label><input class="kx-in" id="auBooked" type="date" />
      <label class="kx-note" for="auEnd">契約終了日</label><div><input class="kx-in" id="auEnd" type="date" /><div class="kx-note" style="margin-top:4px">空のときは、計上日から1年で推定します</div></div>
      <label class="kx-note" for="auCs">CS担当</label><input class="kx-in" id="auCs" placeholder="例：鶴川 夏海" />
      <label class="kx-note" for="auFs">FS担当</label><input class="kx-in" id="auFs" placeholder="例：植野ひかり" />
      <label class="kx-note" for="auMemo">メモ</label><textarea class="kx-in" id="auMemo" rows="3"></textarea>
    </div>
    <div style="display:flex;gap:8px;align-items:center"><span class="kx-note" data-st></span><button type="button" class="kx-btn" data-save style="margin-left:auto;background:#0E6B4E;color:#fff;border-color:#0E6B4E">追加する</button></div>
  </aside>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelector("#auName").focus();
  bg.querySelector("[data-save]").addEventListener("click", async () => {
    const st = bg.querySelector("[data-st]");
    const body = { name: bg.querySelector("#auName").value, product: bg.querySelector("#auProd").value, booked_on: bg.querySelector("#auBooked").value, end_on: bg.querySelector("#auEnd").value,
      cs_name: bg.querySelector("#auCs").value, fs_name: bg.querySelector("#auFs").value, memo: bg.querySelector("#auMemo").value };
    if (!body.name.trim()) { st.textContent = "企業名を入れてください"; return; }
    try {
      const r = await api("/api/kinxs/accounts", { method: "POST", body: JSON.stringify(body) });
      close();
      if (VIEW === "list") await loadList(); else if (VIEW === "board") await loadBoard(); else await load();
      if (r.item && r.item.account_id) openDetail(r.item.account_id);
    } catch (e) { st.textContent = "追加できませんでした：" + e.message; }
  });
}
document.querySelectorAll(".kx-add-user").forEach((b) => b.addEventListener("click", openAddUser));
// ===== CS管理ボードから取り込む =====
const IM_FIELDS = [["name", "企業名（必須）"], ["renew", "更新月"], ["renew2", "更新月②（2回目の更新月）"], ["rank", "確度（S/A/B/C/Z/F）"], ["cs", "CS担当"], ["prod", "本番サイト（aticotiならVR、ほかはAI）"], ["product", "契約商品"], ["start", "契約開始日"], ["end", "契約終了日"], ["memo", "メモ"]];
// 納品済みの取り込み（2026-11-19 久野さん）：企業名と納品の列だけを使う
const IM_FIELDS_DEL = [["name", "企業名（必須）"], ["delivered", "納品日（納品した日・月、または済）"]];
let imMode = new URLSearchParams(location.search).get("mode") === "delivered" ? "delivered" : "board";
function imSetMode(m) {
  imMode = m;
  document.querySelectorAll("[data-im-mode]").forEach((b) => b.classList.toggle("on", b.dataset.imMode === m));
  if ($("imDelBox")) $("imDelBox").hidden = m !== "delivered";
  if ($("imCreateL")) $("imCreateL").hidden = m === "delivered";
  if ($("imBoardNote")) $("imBoardNote").hidden = m === "delivered";
  if (imData) imDrawMap();
  if ($("imPrevBox")) $("imPrevBox").style.display = "none"; if ($("imApply")) $("imApply").disabled = true; if ($("imSt2")) $("imSt2").textContent = "";
}
function imDrawMap() {
  const fields = imMode === "delivered" ? IM_FIELDS_DEL : IM_FIELDS;
  $("imMap").innerHTML = fields.map(([k, l]) => `<label class="kx-note" style="display:flex;flex-direction:column;gap:4px">${esc(l)}<select class="kx-in" data-map="${k}"><option value="">（使わない）</option>${imData.headers.map((h, i) => `<option value="${i}" ${imData.guess[k] === i ? "selected" : ""}>${esc(h)}</option>`).join("")}</select></label>`).join("");
}
let imData = null;
async function imLoad(sheet) {
  const st = $("imSt"); st.textContent = "読み込んでいます…";
  try {
    const body = $("imCsv").value.trim() ? { csv: $("imCsv").value } : { url: $("imUrl").value.trim(), sheet: sheet || "" };
    imData = await api("/api/kinxs/import/preview", { method: "POST", body: JSON.stringify(body) });
    st.textContent = `${imData.book ? `「${imData.book}」の` : ""}${imData.sheet ? `「${imData.sheet}」` : ""} ${imData.rows.length}行を読みました（見出しは${imData.headerRow}行目）`;
    const tab = $("imTab");
    if (imData.tabs && imData.tabs.length > 1) { tab.hidden = false; tab.innerHTML = imData.tabs.map((t) => `<option ${t === imData.sheet ? "selected" : ""}>${esc(t)}</option>`).join(""); } else tab.hidden = true;
    imDrawMap();
    $("imMapBox").style.display = "flex"; $("imApply").disabled = true; $("imPrevBox").style.display = "none";
  } catch (e) { st.textContent = "読み込めませんでした：" + e.message; }
}
function imMapping() { const m = {}; document.querySelectorAll("[data-map]").forEach((s2) => { m[s2.dataset.map] = s2.value === "" ? "" : Number(s2.value); }); return m; }
async function imRun(dryRun) {
  const st = $("imSt2"); const mapping = imMapping();
  if (mapping.name === "") { st.textContent = "企業名の列を選んでください"; return; }
  if (imMode === "delivered") return imRunDelivered(dryRun, mapping);
  if (!dryRun && !confirm("この内容で反映します。よろしいですか？")) return;
  st.textContent = dryRun ? "照らし合わせています…" : "反映しています…";
  try {
    const r = await api("/api/kinxs/import/apply", { method: "POST", body: JSON.stringify({ rows: imData.rows, mapping, createMissing: $("imCreate").checked, dryRun }) });
    st.textContent = `${dryRun ? "プレビュー：" : "反映しました："}一致 ${r.matched}社・${$("imCreate").checked ? `新しく追加 ${r.created}社・` : ""}スキップ ${r.skipped}件`;
    $("imPrevBox").style.display = "block";
    $("imPrev").innerHTML = `<div class="ls-grid" style="grid-template-columns:minmax(200px,1.6fr) minmax(200px,1.6fr) minmax(140px,1fr) 100px 70px minmax(110px,1fr) 130px;min-width:1000px">${["CS管理ボードの企業名", "kinXsの会社", "結果", "更新月", "確度", "CS担当", "本番サイト"].map((h) => `<div class="ls-h">${h}</div>`).join("")}` +
      r.items.map((x) => `<div class="ls-r" style="cursor:default">${esc(x.name)}</div><div class="ls-r" style="cursor:default">${esc(x.match || "—")}</div><div class="ls-r ${x.status === "一致" ? "ok-t" : x.status.startsWith("新しく") ? "mid-t" : "ng-t"}" style="cursor:default">${esc(x.status)}</div><div class="ls-r" style="cursor:default">${esc(x.renew ? x.renew.replace("-", "/") : "—")}</div><div class="ls-r" style="cursor:default">${x.rank ? `<span class="kx-rank r-${x.rank}">${kxRk(x.rank)}</span>` : "—"}</div><div class="ls-r" style="cursor:default">${esc(x.cs || "—")}</div><div class="ls-r" style="cursor:default;font-size:11.5px">${x.prod ? `${esc(x.prod)}へ` : "—"}</div>`).join("") + `</div>`;
    $("imApply").disabled = !dryRun;
    if (!dryRun) $("imApply").disabled = true;
  } catch (e) { st.textContent = "できませんでした：" + e.message; }
}
async function imRunDelivered(dryRun, mapping) {
  const st = $("imSt2");
  if (mapping.delivered === "" || mapping.delivered == null) { st.textContent = "納品の列を選んでください"; return; }
  const by = ($("imDelBy") && $("imDelBy").value) || "2026-09";
  if (!dryRun && !confirm(`${by.replace("-", "年")}月までに納品した会社を、キックオフ済み・納品メール送付済みにします。よろしいですか？`)) return;
  st.textContent = dryRun ? "照らし合わせています…" : "反映しています…";
  try {
    const r = await api("/api/kinxs/import/apply", { method: "POST", body: JSON.stringify({ rows: imData.rows, mapping, mode: "delivered", deliveredBy: by, dryRun }) });
    st.textContent = `${dryRun ? "プレビュー：" : "反映しました："}対象 ${r.matched}社・スキップ ${r.skipped}件`;
    $("imPrevBox").style.display = "block";
    // 対象を上に、スキップを下に並べる（何が変わるかを先に見られるように）
    const items = [...r.items].sort((a, b) => (a.status.startsWith("一致") ? 0 : 1) - (b.status.startsWith("一致") ? 0 : 1));
    $("imPrev").innerHTML = `<div class="ls-grid" style="grid-template-columns:minmax(200px,1.5fr) minmax(200px,1.5fr) 120px minmax(160px,1fr) minmax(240px,2fr);min-width:960px">${["シートの企業名", "kinXsの会社", "納品", "結果", "変えること"].map((h) => `<div class="ls-h">${h}</div>`).join("")}` +
      items.map((x) => `<div class="ls-r" style="cursor:default">${esc(x.name)}</div><div class="ls-r" style="cursor:default">${esc(x.match || "—")}</div><div class="ls-r" style="cursor:default">${esc(String(x.delivered || "—").replace(/-/g, "/"))}</div><div class="ls-r ${x.status.startsWith("一致") ? "ok-t" : "ng-t"}" style="cursor:default">${esc(x.status)}</div><div class="ls-r" style="cursor:default">${esc(x.change || "")}</div>`).join("") + "</div>";
    $("imApply").disabled = !dryRun;
  } catch (e) { st.textContent = "できませんでした：" + e.message; }
}
document.querySelectorAll("[data-im-mode]").forEach((b) => b.addEventListener("click", () => imSetMode(b.dataset.imMode)));
if ($("imMode")) imSetMode(imMode);
if ($("imLoad")) {
  $("imLoad").addEventListener("click", () => imLoad());
  $("imTab").addEventListener("change", (e) => imLoad(e.target.value));
  $("imPreview").addEventListener("click", () => imRun(true));
  $("imApply").addEventListener("click", () => imRun(false));
}
// ===== ラベル別ボード =====
const BD_COLS = [
  ["計上予定", "リストに入った直後。キックオフMTGがまだ", "#7C8AA5"],
  ["フォローMTG設定済", "CS連携に入った（キックオフMTG済み）、フォローMTGの前", "#3F72C9"],
  ["オンボーディング中", "フォローMTG済み、まだ掲載できていない", "#7A55C7"],
  ["利用中", "掲載状況を確認したあと", "#1D9E75"],
  ["更新検討時期", "更新月の2か月前から", "#E07A1F"],
  ["解約予定", "解約の意向あり（確度C）", "#C43D3D"],
  ["解約済み", "契約が終わった（確度F）", "#3A3F3D"],
  ["キャンセル", "SFで計上を取り消した", "#9AA5A0"],
  ["エラー", "SFの取り込みで必要な項目が無い", "#A51F16"],
];
let bdData = null;
async function loadBoard() {
  try { bdData = await api(kxUsersUrl()); renderBoard(); }
  catch (e) { $("bdCols").innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; }
}
// フェーズ別のカードの、会社名の隣のロゴ（無い・読めないときは頭文字）
function bdMono(n) { return String(n || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人|学校法人)\s*/, "").replace(/(株式会社|有限会社)$/, "").trim().slice(0, 1) || "？"; }
function bdLogo(x) {
  return x.logo ? `<span class="bd-logo"><img src="${esc(x.logo)}" alt="" loading="lazy" data-bd-mono="${esc(bdMono(x.name))}" /></span>` : `<span class="bd-logo mono">${esc(bdMono(x.name))}</span>`;
}
function renderBoard() {
  const d = bdData; if (!d) return;
  const sel = $("bdCs"), cur = sel.value;
  kxSur = kxSurnameMap(d.items.map((x) => x.cs).filter(Boolean));
  const css = [...new Set(d.items.map((x) => kxSurname(x.cs)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  sel.innerHTML = `<option value="">CS担当：全員</option>` + css.map((c) => `<option ${c === cur ? "selected" : ""}>${esc(c)}</option>`).join("") + `<option value="__none" ${cur === "__none" ? "selected" : ""}>CS担当：未定</option>`;
  const q = $("bdQ").value || "";
  const bdTrack = window.__bdTrack || "DOC";
  document.querySelectorAll("[data-bdtrack]").forEach((b) => b.classList.toggle("on", b.dataset.bdtrack === bdTrack));
  //   解約済みは、アーカイブしていても解約済みの列に出す（ホームの解約社数と数をそろえる）（2026-11-26 久野さん）
  const items = d.items.filter((x) => (!x.archived || x.label === "解約済み") && (bdTrack === "SNS" ? kxHasSns(x) : kxHasDoc(x)) && kxMatch(q, x.name, x.formerNames || [], x.cs, x.fs, x.products, x.label) && (!sel.value || (sel.value === "__none" ? !x.cs : kxSurname(x.cs) === sel.value)));
  // SNSは、SNSのフェーズの列（DOCとSNSの両方をやっている会社は、カードにもう一方のフェーズを出す）
  const SNS_C = ["#7C8AA5", "#9B6BD6", "#3F72C9", "#2E8FB0", "#1D9E75", "#C9A227", "#E07A1F", "#D25F5F", "#B54F8E", "#5A63C7", "#3A3F3D"];
  if (bdTrack === "SNS") for (const x of items) x._ph = x.snsPhase || "計上"; else for (const x of items) x._ph = x.label;
  if (kxBoardV2(items, bdTrack, d)) return;   // UI刷新（第1弾）：横スクロールをやめて縦の表に
  // 解約済み・キャンセルの列もいつも出す
  const cols = bdTrack === "SNS" ? (d.snsPhases || ["計上"]).map((l, i) => [l, "", SNS_C[i % SNS_C.length]]) : BD_COLS.filter(([l]) => l !== "エラー" || items.some((x) => x.label === "エラー"));
  const good = "background:#E1F5EE;color:#0A5440", bad = "background:#FBE4E4;color:#8C1F1F", mid = "background:#FFF1DC;color:#7A3F00";
  const card = (x) => `<div class="kx-card ${x.alerts.length ? "warn" : ""}" draggable="true" data-card="${esc(x.id)}" role="button" tabindex="0" title="押すと詳細／別の列にドラッグでラベルを変える">
      <div class="t">${bdLogo(x)}<span>${esc(x.name)}${(x.formerNames || []).length ? `<span class="kx-former" title="旧社名：${esc(x.formerNames.join("・"))}">旧：${esc(x.formerNames[x.formerNames.length - 1])}</span>` : ""}</span>${x.alerts.length ? '<span class="kx-rule" style="flex:none;font-size:10.5px">要注意</span>' : ""}</div>${kxPlTags(x)}${bdTrack === "DOC" && kxHasSns(x) ? `<div class="kx-other-ph sns">SNS：${esc(x.snsPhase || "計上")}</div>` : ""}${bdTrack === "SNS" && (x.prodLabels || []).some((t) => KX_DOC_L.includes(t)) ? `<div class="kx-other-ph doc">DOC：${esc(x.label)}</div>` : ""}
      ${(x._ph === "更新検討時期" && bdTrack !== "SNS") || x.locked ? `<div class="bd">${x._ph === "更新検討時期" && bdTrack !== "SNS" ? `<span class="kx-rank r-${x.rank}" style="width:22px;height:22px;font-size:11.5px" title="更新の確度">${kxRk(x.rank)}</span>` : ""}
        ${x.locked ? '<span class="lock" title="手で決めたラベル">🔒</span>' : ""}</div>` : ""}
      <div class="f"><span class="av">${esc((kxSurname(x.cs) || "？").slice(0, 1))}</span>${esc(kxSurname(x.cs) || "CS未定")}<span style="margin-left:auto;${x.naDue && x.naDue < new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) ? "color:#8C1F1F;font-weight:700" : ""}">${x.naDue ? `NA ${esc(x.naDue.slice(5).replace("-", "/"))}` : x.renew ? `更新 ${esc(x.renew.replace("-", "/"))}` : ""}</span></div>
    </div>`;
  $("bdCols").innerHTML = cols.map(([l, rule, color]) => {
    const list = items.filter((x) => x._ph === l).sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name, "ja"));
    return `<section class="kx-col" data-col="${esc(l)}"><div class="kx-col-h"><span style="width:10px;height:10px;border-radius:3px;background:${color}"></span><b>${esc(l)}</b><span class="n">${list.length}</span></div><div class="kx-col-r">${esc(rule)}</div><div class="kx-col-b">${list.map(card).join("") || '<div class="kx-note" style="padding:4px 2px">ありません</div>'}</div></section>`;
  }).join("");
  $("bdSt").textContent = `全${items.length}社`;
  kxFitBoard();
  document.querySelectorAll("#bdCols img[data-bd-mono]").forEach((im) => im.addEventListener("error", () => { const p0 = im.parentNode; p0.classList.add("mono"); p0.textContent = im.dataset.bdMono; }));
  // まとめて選ぶ：Shift＋クリック、または右クリックで選ぶ／外す。選んだカードのどれかをつかむと、まとめて動く（ユーザー一覧の担当別と同じ）
  const bsel = window.__bdSel || (window.__bdSel = new Set());
  for (const id0 of [...bsel]) if (!d.items.some((i) => i.id === id0)) bsel.delete(id0);
  const wrap = document.querySelector("#vBoard .kx-board-wrap");
  const paintB = () => {
    document.querySelectorAll("#bdCols [data-card]").forEach((c) => c.classList.toggle("kx-picked", bsel.has(c.dataset.card)));
    let bar = document.querySelector("#vBoard .kx-selbar");
    if (!bsel.size) { if (bar) { bar.remove(); kxFitBoard(); } return; }
    if (!bar) { bar = document.createElement("div"); bar.className = "kx-selbar"; wrap.parentNode.insertBefore(bar, wrap); }
    bar.innerHTML = `<b>${bsel.size}社を選んでいます</b><span class="kx-note">選んだカードのどれかをつかんで、別のフェーズの列に動かすと、まとめてフェーズが変わります</span><button type="button" class="hp-b" data-bsel-clear>選ぶのをやめる</button>`;
    bar.querySelector("[data-bsel-clear]").onclick = () => { bsel.clear(); paintB(); };
    kxFitBoard();
  };
  const toggleB = (id0) => { if (bsel.has(id0)) bsel.delete(id0); else bsel.add(id0); paintB(); };
  document.querySelectorAll("#bdCols [data-card]").forEach((c) => {
    c.addEventListener("click", (e) => { if (e.shiftKey) { e.preventDefault(); toggleB(c.dataset.card); return; } openDetail(c.dataset.card); });
    c.addEventListener("contextmenu", (e) => { e.preventDefault(); toggleB(c.dataset.card); });
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") openDetail(c.dataset.card); });
    c.addEventListener("dragstart", (e) => {
      const ids = bsel.has(c.dataset.card) ? [...bsel] : [c.dataset.card];
      e.dataTransfer.setData("text/plain", ids.join(","));
      document.querySelectorAll("#bdCols [data-card]").forEach((x) => { if (ids.includes(x.dataset.card)) x.classList.add("dragging"); });
      if (ids.length > 1) { const g = document.createElement("div"); g.className = "kx-dragghost"; g.textContent = `${ids.length}社`; document.body.appendChild(g); e.dataTransfer.setDragImage(g, 20, 20); setTimeout(() => g.remove(), 0); }
    });
    c.addEventListener("dragend", () => { document.querySelectorAll("#bdCols .dragging").forEach((x) => x.classList.remove("dragging")); document.querySelectorAll(".kx-col.over").forEach((x) => x.classList.remove("over")); });
  });
  document.querySelectorAll("#bdCols [data-col]").forEach((col) => {
    col.addEventListener("dragover", (e) => { e.preventDefault(); col.classList.add("over"); });
    col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
    col.addEventListener("drop", async (e) => {
      e.preventDefault(); col.classList.remove("over");
      const ids = String(e.dataTransfer.getData("text/plain") || "").split(",").filter(Boolean);
      const to = col.dataset.col;
      const moving = ids.map((id0) => d.items.find((i) => i.id === id0)).filter((x) => x && (bdTrack === "SNS" ? (x.snsPhase || "計上") !== to : x.label !== to));
      if (!moving.length) return;
      if (moving.length > 1 && !confirm(`${moving.length}社の${bdTrack === "SNS" ? "SNSの" : ""}フェーズを「${to}」にします。よろしいですか？${bdTrack === "SNS" ? "" : "（手で決めたフェーズになります）"}`)) return;
      let ng = 0;
      for (const x of moving) {
        try { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify(bdTrack === "SNS" ? { sns_phase: to } : { main_label: to }) }); if (bdTrack === "SNS") x.snsPhase = to; else { x.label = to; x.locked = true; } }
        catch { ng++; }
      }
      bsel.clear(); renderBoard();
      if (ng) alert(`${ng}社は変えられませんでした。もう一度ためしてください`);
    });
  });
  paintB();
}
if ($("bdQ")) { kxSearchWire($("bdQ"), renderBoard); $("bdCs").addEventListener("change", renderBoard); }
document.querySelectorAll("[data-bdtrack]").forEach((b) => b.addEventListener("click", () => { window.__bdTrack = b.dataset.bdtrack; window.__bdSel && window.__bdSel.clear(); renderBoard(); }));
api("/api/me").then((me) => { window.__kxMe = (me && me.name) || ""; if (VIEW === "renew" && data) render(); if (VIEW === "home" && typeof lsData !== "undefined" && lsData) try { renderHomeV2(); } catch {} }).catch(() => {});

// ===== ホーム：自分の担当ユーザーと、やること（kinXs・メール・チャット）=====
let _khBase = null, _khInbox = null, _khBusy = false, _khOwn = [];
async function loadHome(fresh) {
  const box = $("khTasks"); if (!box) return;
  if (fresh) { _khInbox = null; }
  try { [_khBase, _khOwn] = await Promise.all([api("/api/kinxs/home"), api("/api/kinxs/tasks").then((r) => r.items || []).catch(() => [])]); } catch (e) { box.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; return; }
  renderHome();
  // メール・チャットは、あとから足す（時間がかかるので、先に kinXs のやることを出しておく）
  _khBusy = true; renderHome();
  try { _khInbox = await api(`/api/kinxs/home/inbox${fresh ? "?fresh=1" : ""}`); } catch (e) { _khInbox = { tasks: [], notes: [`メール・チャットを読めませんでした：${e.message}`] }; }
  _khBusy = false; renderHome();
  // 前に読んだ結果を出したときは、裏で読み直しているので、少ししてもう一度
  if (_khInbox && _khInbox.stale) setTimeout(async () => { try { _khInbox = await api("/api/kinxs/home/inbox"); renderHome(); } catch {} }, 20000);
}
// ホーム：画面全体は止めて、「やること」と「自分の担当ユーザー」をそれぞれスクロールする
function kxFitHome() {
  if (VIEW !== "home" || kxPhone()) return;
  document.documentElement.style.overflow = "hidden";
  for (const id of ["khTasks", "khMine"]) {
    const el = $(id); if (!el) continue;
    const top = el.getBoundingClientRect().top;
    el.style.maxHeight = `${Math.max(200, window.innerHeight - top - 30)}px`;
    el.style.overflowY = "auto"; el.style.overscrollBehavior = "contain"; el.style.paddingRight = "4px";
  }
}
window.addEventListener("resize", () => kxFitHome());
function renderHome() {
  const d = _khBase; if (!d) return;
  const ib = _khInbox || { tasks: [], notes: [] };
  const today0 = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const ownBy = new Map((_khOwn || []).map((o) => [o.key, o]));
  const keyOf = (t) => t.key || `auto:c${Array.from(`${t.src}|${t.accountId || ""}|${t.kind}|${t.link || t.title}`).reduce((h, ch) => ((h * 31 + ch.charCodeAt(0)) >>> 0), 7).toString(36)}`;
  const auto = [...d.tasks, ...(ib.tasks || [])].map((t) => ({ ...t, key: keyOf(t) })).map((t) => { const o = ownBy.get(t.key); return o && o.deleted ? null : { ...t, id: o ? o.id : null, status: (o && o.status) || "未着手", due: (o && o.due) || t.due || "" }; }).filter(Boolean);
  const manual = (_khOwn || []).filter((o) => !o.deleted && String(o.key).startsWith("m:")).map((o) => ({ key: o.key, id: o.id, src: o.src || "手入力", kind: "タスク", title: o.title || "", account: o.account_name || "", accountId: o.account_id || "", due: o.due || "", status: o.status || "未着手", note: o.note || "" }));
  const bucketOf = (t) => (t.due && t.due < today0 ? "期限切れ" : t.due === today0 ? "今日" : t.due && t.due <= new Date(Date.now() + 9 * 3600000 + 6 * 86400000).toISOString().slice(0, 10) ? "今週" : (t.src !== "kinXs" ? "返事・依頼" : t.due ? "これから" : "期日なし"));
  const all = [...manual, ...auto].map((t) => ({ ...t, bucket: bucketOf(t) }));
  const tab = window.__khTab || "open";
  const cnt = { open: all.filter((t) => t.status !== "完了").length, doing: all.filter((t) => t.status === "進行中").length, done: all.filter((t) => t.status === "完了").length };
  const tasks = all.filter((t) => (tab === "done" ? t.status === "完了" : tab === "doing" ? t.status === "進行中" : t.status !== "完了"));
  const box = $("khTasks");
  $("khHi").textContent = `お疲れ様です${d.meSur || d.me ? `、${d.meSur || d.me}さん` : ""}`;
  $("khAt").textContent = `${_khBusy ? "メール・チャットを読んでいます…　" : ""}${ib.at ? `メール・チャットは ${new Date(ib.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} に読みました（10分ごとに新しくします）` : ""}`;
  $("khNote").innerHTML = (ib.chatNeed ? `<div class="kh-warn">チャットを読むには、Google連携をやり直してください（チャットを読む許可を足しました）。<a href="/settings.html" target="_blank" rel="noopener">設定を開く ↗</a></div>` : "") + (ib.notes || []).map((n) => `<div class="kh-warn">${esc(n)}</div>`).join("");
  const order = ["期限切れ", "今日", "返事・依頼", "今週", "これから", "期日なし"];
  const cls = { "期限切れ": "late", "今日": "today" };
  const srcCls = { "kinXs": "kx", "メール": "ml", "チャット": "ch" };
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const row = (t) => `<div class="kh-t ${t.status === "完了" ? "done" : t.status === "進行中" ? "doing" : ""}" data-kh-key="${esc(t.key)}"><input type="checkbox" class="kh-cb" data-kh-done ${t.status === "完了" ? "checked" : ""} title="完了にする" /><span class="kh-src ${srcCls[t.src] || (t.src === "Claude" ? "cl" : "kx")}">${esc(t.src)}</span><div class="kh-main"><div class="tt">${esc(t.title)}</div>
      <div class="mt"><span>${esc(t.kind)}</span>${t.account ? `<span class="co" data-kh-open="${esc(t.accountId)}">${esc(t.account)}</span>` : ""}${t.from ? `<span>${esc(String(t.from).replace(/<.*>/, "").trim())}</span>` : ""}${t.space ? `<span>${esc(t.space)}</span>` : ""}${t.link ? `<a class="op" href="${esc(t.link)}" target="_blank" rel="noopener">${t.src === "メール" ? "Gmailで開く" : "チャットで開く"} ↗</a>` : ""}</div></div>
      <div class="kh-ctl"><span class="kh-duev ${t.due && t.due < today && t.status !== "完了" ? "late" : ""}">${t.due ? `期日 ${esc(t.due.slice(5).replace("-", "/"))}` : "期日なし"}</span><button type="button" class="kh-pen" data-kh-pen title="期日を直す" aria-label="期日を直す">✏️</button><input type="date" class="kh-due" data-kh-due value="${esc(t.due || "")}" hidden /><select class="kh-st" data-kh-st>${["未着手", "進行中", "完了"].map((v) => `<option ${v === t.status ? "selected" : ""}>${v}</option>`).join("")}</select><button type="button" class="kh-x" data-kh-del title="消す">×</button></div></div>`;
  const groups = tab === "done" ? (tasks.length ? [{ g: "完了", list: tasks }] : []) : order.map((g) => ({ g, list: tasks.filter((t) => t.bucket === g) })).filter((x) => x.list.length);
  const tb = $("khTabs");
  if (tb) {
    tb.innerHTML = [["open", "未完了", cnt.open], ["doing", "進行中", cnt.doing], ["done", "完了", cnt.done]].map(([k, l, n]) => `<button type="button" class="${tab === k ? "on" : ""}" data-kh-tab="${k}">${l} ${n}</button>`).join("");
    tb.querySelectorAll("[data-kh-tab]").forEach((b) => b.addEventListener("click", () => { window.__khTab = b.dataset.khTab; renderHome(); }));
  }
  const addSel = $("khAddCo");
  if (addSel && !addSel.dataset.filled) { addSel.innerHTML = '<option value="">会社（任意）</option>' + d.mine.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join(""); addSel.dataset.filled = "1"; }
  $("khCount").textContent = `${tasks.length}件`;
  box.innerHTML = (groups.length ? groups.map((x) => `<div class="kh-g"><div class="kh-gh ${cls[x.g] || ""}">${esc(x.g)}<span class="kx-rc">${x.list.length}</span></div>${x.list.map(row).join("")}</div>`).join("") : (_khBusy ? "" : '<div class="kx-empty">いまのところ、やることはありません</div>'))
    + (_khBusy ? '<div class="kh-loading"><span class="sp"></span>メールとチャットを読んでいます…（kinXsのやることは先に出しています）</div>' : "");
  const findT = (el) => all.find((t) => t.key === el.closest("[data-kh-key]").dataset.khKey);
  const setState = async (t, patch) => {
    //   先に画面を変えてから送る（返事を待たない）。うまくいかなければ読み直して戻す（2026-11-30 田中さん「ぬるぬる動くように」）
    const keep = { status: t.status, due: t.due };
    if (patch.status) t.status = patch.status; if (patch.due !== undefined) t.due = patch.due;
    if (patch.deleted) { const o0 = _khOwn.find((y) => y.key === t.key || (t.id && y.id === t.id)); if (o0) o0.deleted = true; }
    try { renderHome(); } catch {}
    try {
      if (t.id && !String(t.key).startsWith("auto:")) await api(`/api/kinxs/tasks/${t.id}`, { method: "PUT", body: JSON.stringify({ ...patch, dups: t.dups }) });
      else await api("/api/kinxs/tasks/state", { method: "POST", body: JSON.stringify({ dups: t.dups, key: t.key, title: t.title, accountId: t.accountId, account: t.account, src: t.src, status: patch.status || t.status, ...(patch.due !== undefined ? { due: patch.due } : {}), ...(patch.deleted ? { deleted: true } : {}) }) });
      api("/api/kinxs/tasks").then((r) => { _khOwn = r.items || _khOwn; renderHome(); }).catch(() => {});   // 正しい一覧は後ろで読み直す
    } catch (e) { t.status = keep.status; t.due = keep.due; try { renderHome(); } catch {} alert(e.message); }
  };
  const toast = (m) => { let el = document.querySelector(".kh-toast"); if (!el) { el = document.createElement("div"); el.className = "kh-toast"; document.body.appendChild(el); } el.textContent = m; el.classList.add("on"); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("on"), 1800); };
  box.querySelectorAll("[data-kh-done]").forEach((cb) => cb.addEventListener("change", async () => { const t = findT(cb); if (!t) return; await setState(t, { status: cb.checked ? "完了" : "未着手" }); if (cb.checked) toast("完了にしました（「完了」のタブに移しました）"); }));
  box.querySelectorAll("[data-kh-st]").forEach((sl) => sl.addEventListener("change", async () => { const t = findT(sl); if (!t) return; await setState(t, { status: sl.value }); if (sl.value === "完了") toast("完了にしました（「完了」のタブに移しました）"); }));
  box.querySelectorAll("[data-kh-pen]").forEach((b) => b.addEventListener("click", () => {
    const di = b.parentNode.querySelector("[data-kh-due]"); const lab = b.parentNode.querySelector(".kh-duev");
    di.hidden = false; b.hidden = true; lab.hidden = true; di.focus(); try { di.showPicker && di.showPicker(); } catch {}
  }));
  box.querySelectorAll("[data-kh-due]").forEach((di) => {
    di.addEventListener("change", () => { const t = findT(di); if (t) setState(t, { due: di.value || null }); });
    di.addEventListener("blur", () => setTimeout(() => { if (!di.isConnected) return; di.hidden = true; const p0 = di.parentNode; p0.querySelector("[data-kh-pen]").hidden = false; p0.querySelector(".kh-duev").hidden = false; }, 200));
  });
  box.querySelectorAll("[data-kh-del]").forEach((b) => b.addEventListener("click", () => { const t = findT(b); if (t && confirm(`「${t.title}」を消しますか？`)) setState(t, { deleted: true }); }));
  const mono = (n) => String(n || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人|学校法人)\s*/, "").slice(0, 1);
  $("khMineN").textContent = `${d.mine.length}社`;
  $("khMine").innerHTML = d.mine.length ? d.mine.map((x) => `<div class="kh-m" data-kh-open="${esc(x.id)}"><span class="lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" />` : esc(mono(x.name))}</span><span class="nm">${esc(x.name)}<small>${esc(x.label)}・更新 ${x.renew ? esc(x.renew.replace("-", "/")) : "—"}</small></span>${x.alerts ? `<span class="al">要注意</span>` : ""}<span class="kx-rank r-${x.rank}">${kxRk(x.rank)}</span></div>`).join("") : `<div class="kx-note">担当している会社がまだありません（ユーザー一覧の「担当別」で割り振れます）</div>`;
  document.querySelectorAll("#vHome [data-kh-open]").forEach((el) => el.addEventListener("click", () => el.dataset.khOpen && openDetail(el.dataset.khOpen)));
  document.querySelectorAll("#khMine img").forEach((im) => im.addEventListener("error", () => { im.parentNode.textContent = "・"; }));
  kxFitHome();
}
if ($("khReload")) $("khReload").addEventListener("click", () => loadHome(true));
if ($("khAddGo")) $("khAddGo").addEventListener("click", async () => {
  const title = $("khAddT").value.trim(); if (!title) { $("khAddT").focus(); return; }
  const sel = $("khAddCo"); const accId = sel.value; const accName = accId ? sel.options[sel.selectedIndex].text : "";
  try { await api("/api/kinxs/tasks", { method: "POST", body: JSON.stringify({ title, accountId: accId, accountName: accName, due: $("khAddD").value || null }) }); $("khAddT").value = ""; $("khAddD").value = ""; _khOwn = await api("/api/kinxs/tasks").then((r) => r.items || []); window.__khTab = "open"; renderHome(); }
  catch (e) { alert(e.message); }
});
if ($("khAddT")) $("khAddT").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) $("khAddGo").click(); });

// ===== 情報不足：FSにSFへ入れてもらう必須情報が足りない会社 =====
let msData = null;
async function loadMissing(fresh) {
  if ($("kxPageName")) $("kxPageName").textContent = "情報不足";
  $("msSt").textContent = "SFを読んでいます…";
  try { msData = await api(`/api/kinxs/missing${fresh ? "?fresh=1" : ""}`); } catch (e) { $("msList").innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; return; }
  $("msSt").textContent = `${new Date(msData.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} に読みました${msData.sfNote ? `（${msData.sfNote}）` : ""}`;
  const req = new Set(msData.required.map((r) => r.key));
  $("msReq").innerHTML = msData.allRequired.map((r) => `<label><input type="checkbox" data-req="${esc(r.key)}" ${req.has(r.key) ? "checked" : ""} />${esc(r.name)}</label>`).join("");
  $("msReq").querySelectorAll("[data-req]").forEach((cb) => cb.addEventListener("change", async () => {
    const list = [...$("msReq").querySelectorAll("[data-req]:checked")].map((x) => x.dataset.req);
    try { await api("/api/kinxs/missing/required", { method: "PUT", body: JSON.stringify({ required: list }) }); loadMissing(true); } catch (e) { alert(e.message); }
  }));
  renderMissing();
}
// 情報不足：画面全体は止めて、会社の表のところだけスクロールする（2026-10-28）
function kxFitMissing() {
  if (VIEW !== "missing" || kxPhone()) return;
  const el = $("msList"); if (!el) return;
  document.documentElement.style.overflow = "hidden";
  el.style.maxHeight = `${Math.max(220, window.innerHeight - el.getBoundingClientRect().top - 16)}px`;
  el.style.overflowY = "auto"; el.style.overscrollBehavior = "contain"; el.style.paddingRight = "4px";
}
window.addEventListener("resize", () => kxFitMissing());
function renderMissing() {
  if (!msData) return;
  const q = ($("msQ").value || "").trim(); const fsSel = $("msFs"); const cur = fsSel.value;
  //   FSに頼む分とCSが入力する分を1つの一覧に（2026-12-24 田中さん「一緒にしちゃっていいよ」）。だれが入れるかの決まりは前のまま：
  //   9月以降に受注した会社は FS、それより前は CS。人ごとのまとまりに「FS」「CS」の札を付けて見分ける
  const whoOf = (x) => ((x.who || "FS") === "CS" ? (x.cs ? kxSurname(x.cs) : "（CS未定）") : (x.fs || "（FS不明）"));
  const keyOf = (x) => `${(x.who || "FS") === "CS" ? "CS" : "FS"}|${whoOf(x)}`;
  const fss = [...new Set(msData.items.map(keyOf))].sort((a, b) => a.slice(3).localeCompare(b.slice(3), "ja"));
  fsSel.innerHTML = `<option value="">入れる人：全員</option>` + fss.map((f) => `<option value="${esc(f)}" ${f === cur ? "selected" : ""}>${esc(f.slice(3))}・${f.slice(0, 2)}</option>`).join("");
  const fk = window.__msField || "";
  const pool = msData.items;
  const fromL = String(msData.from || "2026-09-01").slice(0, 7).replace("-", "年") + "月";
  const nFS = msData.items.filter((x) => (x.who || "FS") === "FS").length, nCS = msData.items.length - nFS;
  const list = pool.filter((x) => (!q || kxMatch(q, x.name, [], x.fs, x.cs)) && (!fsSel.value || keyOf(x) === fsSel.value) && (!fk || (x.missKeys || []).includes(fk)));
  const req = msData.required;
  // まとめ：足りない会社の数、項目ごとの数（押すとその項目が足りない会社だけ）
  const perField = Object.fromEntries(req.map((r) => [r.key, pool.filter((x) => (x.missKeys || []).includes(r.key)).length]));
  const sum = $("msSum");
  if (sum) sum.innerHTML = `<div class="kx-ms-big"><span>情報が足りない会社</span><b>${pool.length}<small>社</small></b><em title="${esc(fromL)}以降に受注した会社は FS、それより前は CS が入れます">FSに頼む ${nFS}社・CSが入力 ${nCS}社</em></div>
    <div class="kx-ms-fields">${req.map((r) => `<button type="button" class="kx-ms-f ${fk === r.key ? "on" : ""} ${perField[r.key] ? "" : "zero"}" data-msf="${esc(r.key)}" title="${esc(r.name)}"><span>${esc(r.short || r.name)}</span><b>${perField[r.key]}</b></button>`).join("")}${fk ? '<button type="button" class="kx-chip" data-msf="">項目の絞り込みを外す</button>' : ""}</div>`;
  if (sum) sum.querySelectorAll("[data-msf]").forEach((b) => b.addEventListener("click", () => { window.__msField = window.__msField === b.dataset.msf ? "" : b.dataset.msf; renderMissing(); }));
  // 表：入れる人ごとのまとまり（同じ人が FS と CS の両方にいても、頼み方が違うので分ける）。行＝会社、列＝必須の項目（×＝足りない）
  const by = new Map(); for (const x of list) { const k2 = keyOf(x); (by.get(k2) || by.set(k2, []).get(k2)).push(x); }
  const cols = `minmax(220px,1.8fr) 84px ${req.map(() => "minmax(54px,.6fr)").join(" ")}`;
  const head = `<div class="kx-msx-h" style="grid-template-columns:${cols}"><span>会社</span><span>受注</span>${req.map((r) => `<span title="${esc(r.name)}">${esc(r.short || r.name)}</span>`).join("")}</div>`;
  const mono = (n) => String(n || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|公益社団法人|公益財団法人|学校法人)\s*/, "").slice(0, 1);
  $("msList").innerHTML = list.length ? [...by.entries()].sort((a, b) => b[1].length - a[1].length).map(([k3, xs]) => { const role = k3.slice(0, 2), fs = k3.slice(3); return `<section class="kx-msx">
      <div class="kx-msx-g"><span class="av">${esc(fs.slice(0, 1))}</span><b>${esc(fs)}</b><span class="kx-ms-role ${role === "CS" ? "cs" : ""}">${role}</span><span class="kx-rc">${xs.length}社</span><button type="button" class="hp-b" data-ms-copy="${esc(k3)}" style="margin-left:auto">${role}に送る文をコピー</button></div>
      <div class="kx-msx-tbl">${head}${xs.map((x) => `<div class="kx-msx-r" style="grid-template-columns:${cols}" data-ms-open="${esc(x.id)}" role="button" tabindex="0"><span class="co"><span class="lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" />` : esc(mono(x.name))}</span>${esc(x.name)}</span><span class="kx-note">${x.booked ? esc(x.booked.slice(2).replace(/-/g, "/")) : "—"}</span>${req.map((r) => (x.missKeys || []).includes(r.key) ? '<span class="c ng" title="足りない">×</span>' : '<span class="c ok">✓</span>').join("")}</div>`).join("")}</div>
    </section>`; }).join("") : '<div class="kx-empty">足りない会社はありません</div>';
  kxFitMissing();
  $("msList").querySelectorAll("[data-ms-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.msOpen)));
  $("msList").querySelectorAll(".kx-msx-r img").forEach((im) => im.addEventListener("error", () => { im.parentNode.textContent = "・"; }));
  $("msList").querySelectorAll("[data-ms-copy]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const xs = by.get(b.dataset.msCopy) || [];
    const text = `${b.dataset.msCopy.slice(3)}さん\nお疲れ様です。kinXsで、Salesforceに入っていない情報がある会社をまとめました。お手数ですが、入力をお願いします。\n\n${xs.map((x) => `■${x.name}\n　${x.missing.join("・")}`).join("\n")}`;
    const lab0 = b.textContent;
    try { await navigator.clipboard.writeText(text); b.textContent = "コピーしました"; setTimeout(() => (b.textContent = lab0), 1500); } catch { prompt("コピーしてください", text); }
  }));
}
if ($("msQ")) { const st0 = document.querySelector(".kx-ms-set"); if (st0) st0.addEventListener("toggle", () => kxFitMissing()); kxSearchWire($("msQ"), renderMissing); $("msFs").addEventListener("change", renderMissing); $("msReload").addEventListener("click", () => loadMissing(true)); }
if (VIEW === "missing") loadMissing(true);   // 情報不足のページは、開くたびにSFを読み直す（2026-11-06）
if (VIEW === "home") { if ($("kxPageName")) $("kxPageName").textContent = "ホーム"; }   // ホームは UI刷新（第1弾）の loadHomeV2 で描く
if (VIEW === "list") loadList(); else if (VIEW === "renew") load(); else if (VIEW === "board") loadBoard();

// ===== 他のメンバーとして見る（田中欽也さんだけ。kinbotの「他メンバーとして操作」と同じ仕組み）=====
(async function kxImpersonation() {
  let me; try { me = await (await fetch("/api/me")).json(); } catch { return; }
  if (!me || !me.username) return;
  const H = (x) => String(x || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  if (me.impersonating) {
    const bar = document.createElement("div"); bar.className = "kx-imp-bar";
    bar.innerHTML = `<span aria-hidden="true">👤</span><span><b>${H(me.impersonator_name || me.impersonator_email || "元のアカウント")}</b> として、<b>${H(me.name || me.username)}</b> の kinXs を見ています（直した内容は、あなたの操作として残ります）</span><button type="button" class="kx-imp-back">← 元のアカウントに戻る</button>`;
    document.body.prepend(bar); document.body.classList.add("kx-imp-on");
    bar.querySelector(".kx-imp-back").addEventListener("click", async () => { try { const r = await fetch("/api/impersonate/stop", { method: "POST" }); if (!r.ok) throw new Error("戻れませんでした"); location.href = KX_BASE + "?p=home"; } catch (e) { alert(e.message); } });
  }
  if (!me.can_impersonate) return;
  const side = document.querySelector(".kx-side"); if (!side) return;
  const btn = document.createElement("button"); btn.type = "button"; btn.className = "kx-imp-btn";
  btn.innerHTML = `<span aria-hidden="true">🔀</span><span>${me.impersonating ? "ほかのメンバーに切りかえる" : "他メンバーとして見る"}</span>`;
  const back = side.querySelector(".kx-back") || side.lastElementChild;
  side.insertBefore(btn, back && back.nextSibling ? back.nextSibling : null);
  btn.addEventListener("click", async () => {
    const old = document.getElementById("kxImpPicker"); if (old) { old.remove(); return; }
    let users = []; try { users = (await (await fetch("/api/impersonate/users")).json()).users || []; } catch { alert("メンバーの一覧を読めませんでした"); return; }
    const mine = String(me.impersonator_email || me.username).toLowerCase();
    users = users.filter((u) => String(u.email || "").toLowerCase() !== mine);
    const m = document.createElement("div"); m.id = "kxImpPicker"; m.className = "imp-modal";
    m.innerHTML = `<div class="imp-modal-panel"><div class="imp-modal-h"><span>他のメンバーとして kinXs を見る</span><button type="button" class="imp-modal-x" aria-label="閉じる">×</button></div>
      <div class="imp-modal-note">選んだメンバーのホーム（担当ユーザー・やること）や画面を、その人として見られます。<b>直した内容は、あなたの操作として記録に残ります。</b></div>
      <input type="search" class="imp-modal-filter" placeholder="名前・メールで絞り込み" autocomplete="off" /><div class="imp-modal-list"></div></div>`;
    document.body.appendChild(m);
    const list = m.querySelector(".imp-modal-list");
    const render = (q) => { const qq = String(q || "").trim().toLowerCase(); const sh = users.filter((u) => !qq || String(u.name || "").toLowerCase().includes(qq) || String(u.email || "").toLowerCase().includes(qq));
      list.innerHTML = sh.length ? sh.map((u) => `<button type="button" class="imp-user" data-email="${H(u.email)}"><span class="imp-user-name">${H(u.name || u.email)}</span><span class="imp-user-email">${H(u.email)}</span></button>`).join("") : '<div class="imp-empty">該当するメンバーがいません</div>';
      list.querySelectorAll(".imp-user").forEach((el) => el.addEventListener("click", async () => {
        const nm = el.querySelector(".imp-user-name").textContent;
        if (!confirm(`${nm} として kinXs を見ます。よろしいですか？（記録に残ります）`)) return;
        try { const r = await fetch("/api/impersonate/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: el.dataset.email }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error || "切りかえられませんでした"); location.href = KX_BASE + "?p=home"; } catch (e) { alert(e.message); }
      })); };
    m.querySelector(".imp-modal-filter").addEventListener("input", (e) => render(e.target.value));
    m.querySelector(".imp-modal-x").addEventListener("click", () => m.remove());
    m.addEventListener("click", (e) => { if (e.target === m) m.remove(); });
    render(""); setTimeout(() => m.querySelector(".imp-modal-filter").focus(), 30);
  });
})();

// ===================== kinXs UI刷新（第1弾）2026-11-04 久野さんの要望書 =====================
// ホーム（DOC受注社数・要アクション・更新表・情報不足）／更新管理（3か月分のカード・解約企業・更新表の窓）／フェーズ別（縦の表＋開閉）／年間施策・傾向分析（準備中）
const KX_RC2 = { S: "#0E6B4E", A: "#1D9E75", B: "#C99700", C: "#C43D3D", Z: "#8A949C", F: "#2F3532" };
const kxNowYm = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
const kxYmAdd = (ym, n) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const kxYmEnd = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const kxYmLabel = (ym) => `${ym.slice(0, 4)}年${Number(ym.slice(5))}月`;
// 期（更新表）：CS管理DB（GAS）の更新表に合わせる（2026-11-06 久野さん）。27期＝2026年3月〜2027年1月、28期から＝2月〜翌1月
function kxPeriodOf(ym) { const [y, m] = ym.split("-").map(Number); if (ym >= "2027-02") return (m >= 2 ? y : y - 1) - 1999; return (m >= 3 ? y : y - 1) - 1999; }
function kxPeriodMonths(p) { if (p >= 28) return Array.from({ length: 12 }, (_, i) => kxYmAdd(`${p + 1999}-02`, i)); if (p === 27) return Array.from({ length: 11 }, (_, i) => kxYmAdd("2026-03", i)); return Array.from({ length: 12 }, (_, i) => kxYmAdd(`${p + 1999}-03`, i)); }
const kxPeriodLabel = (p) => { const ms = kxPeriodMonths(p); return `${p}期（${ms[0].slice(0, 4)}年${Number(ms[0].slice(5))}月〜${ms[ms.length - 1].slice(0, 4)}年${Number(ms[ms.length - 1].slice(5))}月）`; };
// 更新月か更新月②がその月の会社（更新表は両方で数える：CS管理DBと同じ）
const kxRenewIn = (x, ym) => x.renew === ym || (x.renew2 && x.renew2 === ym);
function kxRankBadge(r) { return `<span class="v2-rk" style="background:${KX_RC2[r] || "#8A949C"}">${esc(kxRk(r))}</span>`; }
function kxLogoMini(x) { return `<span class="v2-lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" onerror="this.parentNode.textContent='・'" />` : esc(bdMono(x.name))}</span>`; }
// 会社の一覧を窓で出す（数字やカードを押したとき）。会社を押すと企業詳細
function kxCoListPopup(title, list) {
  document.querySelectorAll(".v2-pop-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "v2-pop-bg";
  bg.innerHTML = `<div class="v2-pop" role="dialog" aria-label="${esc(title)}"><div class="v2-pop-h"><b>${esc(title)}</b><span class="kx-note">${list.length}社</span><button type="button" class="kx-btn" data-x style="margin-left:auto">閉じる</button></div>
    <div class="v2-pop-b">${list.length ? list.map((x) => `<div class="v2-row" data-open="${esc(x.id)}" role="button" tabindex="0">${kxLogoMini(x)}<span class="nm">${esc(x.name)}${kxArTag(x)}${kxOvTag(x)}</span>${kxRankBadge(x.rank)}<span class="kx-note">${esc(x.label || "")}</span><span class="kx-note">${esc(kxSurname(x.cs) || "CS未定")}</span><span class="kx-note">${(x.nonDoc && x.ovice && x.ovice.active) ? `更新 ${esc(x.ovice.renew.replace("-", "/"))}` : x.renew ? `更新 ${esc(x.renew.replace("-", "/"))}` : ""}</span></div>`).join("") : '<div class="kx-empty">ありません</div>'}</div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => { close(); openDetail(el.dataset.open); }));
}
// 更新表：行＝更新月（3月〜翌2月）、列＝S・A・B・C・Z・他・計。B・Cは社数があるセルに色、表示中の月の行をハイライト
function kxRenewTableHtml(items, period, hlYm) {
  const months = kxPeriodMonths(period); const R = ["S", "A", "B", "C", "Z"];
  const hasOther = items.some((x) => months.includes(x.renew) && !R.includes(x.rank));
  const COLS = [...R, ...(hasOther ? ["他"] : []), "計"];
  const cell = (ym, r) => items.filter((x) => kxRenewIn(x, ym) && (r === "他" ? !R.includes(x.rank) : r === "計" ? true : x.rank === r));
  const tot = { S: 0, A: 0, B: 0, C: 0, Z: 0, 他: 0, 計: 0 };
  const rows = months.map((ym) => `<tr class="${ym === hlYm ? "hl" : ""}"><th>${Number(ym.slice(5))}月<small>${ym.slice(0, 4)}</small></th>${COLS.map((r) => { const n = cell(ym, r).length; tot[r] += n; return `<td class="${n && r === "B" ? "cb" : ""}${n && r === "C" ? " cc" : ""}${r === "計" ? " ct" : ""}">${n ? `<button type="button" data-rt="${ym}|${r}">${n}</button>` : '<span class="z">0</span>'}</td>`; }).join("")}</tr>`).join("");
  return `<div class="v2-rt-wrap"><table class="v2-rt"><thead><tr><th>更新月</th>${COLS.map((r) => `<th class="${r === "計" ? "ct" : ""}">${KX_RC2[r] ? kxRankBadge(r) : r}</th>`).join("")}</tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><th>合計</th>${COLS.map((r) => `<td class="${r === "計" ? "ct" : ""}">${tot[r]}</td>`).join("")}</tr></tfoot></table></div>
    <div class="kx-note" style="margin-top:4px">C：解約／B：継続か解約か未決定。数字を押すと会社の一覧</div>`;
}
function kxWireRenewTable(root, items) {
  root.querySelectorAll("[data-rt]").forEach((b) => b.addEventListener("click", () => {
    const [ym, r] = b.dataset.rt.split("|"); const R = ["S", "A", "B", "C", "Z"];
    kxCoListPopup(`${kxYmLabel(ym)} 更新・${r === "Z" ? "確度が未設定" : r}`, items.filter((x) => kxRenewIn(x, ym) && (r === "他" ? !R.includes(x.rank) : r === "計" ? true : x.rank === r)));
  }));
}
function kxPeriodsOf(items) { const ps = [...new Set(items.map((x) => x.renew).filter(Boolean).map(kxPeriodOf))].sort((a, b) => b - a); const cur = kxPeriodOf(kxNowYm()); if (!ps.includes(cur)) ps.unshift(cur); return ps.sort((a, b) => b - a); }

// ---------- ホーム ----------
let kh2 = { ym: kxNowYm(), open: {}, period: null, miss: null };
async function loadHomeV2() {
  const box = $("kh2"); if (!box) return;
  if (!lsData) box.innerHTML = kxSkel("home");
  try { if (!lsData) lsData = await kxUsersOnce(); kxSur = kxSurnameMap((lsData.items || []).map((x) => x.cs).filter(Boolean)); } catch (e) { box.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; return; }
  renderHomeV2();
  api("/api/kinxs/missing").then((d) => { kh2.miss = d; renderHomeV2(); }).catch(() => {});
}
// その月の月末の時点で数える（2026-11-04 直し：前は今の状態で数えていたので、前月比がいつも±0だった）
//   受注＝DOCを最初に受注した日（無ければ最初の受注日）が月末まで／稼働＝納品した日が月末まで／解約＝解約済みで、契約終了日（無ければ更新月）が月末まで
// 2026-11-06 久野さん：解約はアーカイブした会社も数える／申し込みは「今月お申込者数」（その月に受注した会社）／稼働は積み上げ（その月末までに納品した会社。あとで解約した会社も入れる）
function kxDocCounts(items, ym) {
  const E = kxYmEnd(ym), S = `${ym}-01`;
  const bk = (x) => x.docBooked || x.booked;
  //   受注日が入っていない会社（CS 管理ボードから手で入れた会社など）も、受注済みとして数える（2026-11-26 田中さん：NB の管理表と合わせる）
  const docs = items.filter((x) => kxHasDoc(x) && (!bk(x) || bk(x) <= E));   // アーカイブも入れる
  const churnOn = (x) => x.endOn || (x.renew ? `${x.renew}-01` : "");
  // 解約は、受注商品に「アチコチバース」が入っている会社だけ数える（2026-11-06 久野さん）
  //   2026-11-26 久野さん「ホームとフェーズ別で解約者数が合わない」：フェーズ別と同じく「解約済み」のDOCの会社を数える（アーカイブしただけの会社は入れない）。
  //   解約済み＝契約終了日を過ぎた・更新確度F・手でフェーズを「解約済み」にした会社（アチコチバースに限らない）
  const kai = docs.filter((x) => x.label === "解約済み" && (!churnOn(x) || churnOn(x) <= E));
  const ka = docs.filter((x) => x.delivered && (!x.deliveredOn || x.deliveredOn <= E));
  // 申し込みは「先月お申込者数」：表示している月の前の月に受注した会社（2026-11-06 久野さん）
  const pm = kxYmAdd(ym, -1), PS = `${pm}-01`, PE = kxYmEnd(pm);
  const mo = docs.filter((x) => bk(x) >= PS && bk(x) <= PE);
  return { all: docs, ka, mo, kai };
}
// ホームは1画面に収める（ページ全体はスクロールせず、要アクションの一覧だけが中で動く）（2026-11-04）
function kxFitHome2() {
  const box = $("kh2"); if (!box || VIEW !== "home" || kxPhone()) return;
  document.documentElement.style.overflow = "hidden";
  box.style.height = `${Math.max(480, window.innerHeight - box.getBoundingClientRect().top - 14)}px`;
  kh4Fit();
}
//   入りきらなければ段階的に詰める（ふつう→tight→tight2）。毎回ふつうに戻してから測るので、広げたときも元に戻る（2026-12-07 田中さん「ホームはスクロールしなくても画面内で納めて」）
function kh4Fit() {
  const box = $("kh2"); if (!box || !box.classList.contains("h4on") || kxPhone()) return;
  box.classList.remove("tight", "tight2");
  const over = () => box.scrollHeight > box.clientHeight + 2;
  if (over()) box.classList.add("tight");
  if (over()) box.classList.add("tight2");
}
let _kh4FitT = 0;
const kh4FitSoon = () => { clearTimeout(_kh4FitT); _kh4FitT = setTimeout(kh4Fit, 60); };
window.addEventListener("resize", () => kxFitHome2());
// ヘッダーの月の切りかえ（ホーム・年間施策で使う）
function kxHeadMonth(ym, onMove) {
  const hm = $("kxHeadMonth"); if (!hm) return;
  hm.hidden = false;
  hm.innerHTML = `<button type="button" data-hm="-1" aria-label="前の月">‹</button><b>${kxYmLabel(ym)}</b><button type="button" data-hm="1" aria-label="次の月">›</button>${ym !== kxNowYm() ? '<button type="button" class="now" data-hm="0">今月</button>' : ""}`;
  hm.querySelectorAll("[data-hm]").forEach((b) => b.addEventListener("click", () => onMove(Number(b.dataset.hm))));
}
// ホームの要アクションを、その場で済み・日付変更（2026-11-10 田中さん：要アクションを更新する手立てがない）
async function kxHomeAct(el) {
  const k = el.dataset.ha, id = el.dataset.id, today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const isDate = el.dataset.do === "date"; const v = isDate ? el.value : "";
  if (isDate && !v) return;
  try {
    if (k === "ko") await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ kickoff_on: today }) });
    else if (k === "ks") await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ kenshu_on: today }) });
    else if (k === "na") {
      if (isDate) { const tm = el.dataset.at ? new Date(new Date(el.dataset.at).getTime() + 9 * 3600000).toISOString().slice(11, 16) : "10:00"; await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ na_at: /T\d{2}:\d{2}/.test(v) ? v.slice(0, 16) : `${v}T${tm}` }) }); }
      else { if (!confirm("この次回アクションを済みにしますか？（次回アクションが空になります）")) return; await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ na_text: "", na_at: "" }) }); }
    } else if (k === "me") await api("/api/kinxs/actions", { method: "PUT", body: JSON.stringify({ mkey: el.dataset.mkey, ym: el.dataset.ym, account_id: id, ...(isDate ? { na_date: v } : { status: "完了" }) }) });
    // 済みにしたら、その行をすぐ消す（読み直しを待たない）（2026-11-10 田中さん）。日付を変えたときは読み直しで並びが変わる
    if (!isDate) { const row = el.closest(".h2-li"); if (row) { row.style.transition = "opacity .25s, height .25s"; row.style.opacity = "0"; setTimeout(() => row.remove(), 260); } }
    // 数字（何社・何件）は、読み直して合わせる。そのあいだ、消した行が戻ってこないように覚えておく
    if (!isDate) { const hd = (window.__kxHomeDone = window.__kxHomeDone || {}); (hd[id] = hd[id] || new Set()).add(`${k}|${el.dataset.mkey || ""}`); }
    kxUsersOnce().then((d) => { lsData = d; renderHomeV2(); }).catch(() => {});
  } catch (e) { alert(e.message); }
}
// ホームの並びを作りかえる（2026-11-25 田中さん「2枚目（案C）でホームを作りかえて。タスクは『タスク』という表記、一覧で出して」）。
//   今までの要アクションの枠から、自分／全員の切りかえと要アクションの行を取り出し、タスクの枠に入れ直す（行の動き・ボタンはそのまま使う）
function kh3Layout(box, o) {
  const row = box.querySelector(".h2-row"), act = box.querySelector(".h2-act"), left = box.querySelector(".h2-left"), side = box.querySelector(".h2-side"), mine = box.querySelector("#kh2Mine");
  if (!row || !act || !left || !side) return;
  const scope = act.querySelector(".h2-scope"), list = act.querySelector(".h2-list");
  const v = (n) => (n == null ? "…" : n);
  const sec = document.createElement("section"); sec.className = "h2-box h3-task";
  sec.innerHTML = `<div class="h2-h"><h2>タスク</h2></div>
    <div class="h3-tiles"><div class="t all"><small>ぜんぶ</small><b data-tk-n>${v(kh2.tkN)}</b><span>件</span></div><div class="t over"><small>期限切れ</small><b data-tk-over2>${v(kh2.tkOver)}</b><span>件</span></div><div class="t today"><small>今日</small><b data-tk-today>${v(kh2.tkToday)}</b><span>件</span></div></div>
    <div class="h3-alert${o.actCos ? "" : " calm"}" role="alert"><div class="h3-alert-h"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17h.01"/></svg><b>${o.actCos ? `要アクション ${o.actCos}社` : "要アクションはありません"}</b>${o.ksTxt ? `<span class="s">${esc(o.ksTxt)}</span>` : ""}</div></div>
    <div class="h2-tk" id="kh2Tasks"><div class="kx-note" style="padding:10px 4px">読み込み中…</div></div>`;
  if (scope) sec.querySelector(".h2-h").appendChild(scope);
  if (list && o.actCos) { list.hidden = false; sec.querySelector(".h3-alert").appendChild(list); }   // 0社のときは見出しの1行だけ（場所をとらない）
  if (mine) side.prepend(mine);
  left.innerHTML = ""; left.appendChild(sec);
  row.classList.add("h3");
}
// ホームの並び（2026-12-03 田中さん、ホワイトボードの絵「上に4つのボタン・左に要アクションとタスク・その下に未掲載と PS・右に担当企業と、これからの更新・情報不足」
//   「エジプトっぽく石版感のあるボタンに」）。要アクションとタスクは数だけの石版のボタンにして、押すと一覧を大きく出す
//   石版に刻む紋章（線だけの SVG。色は currentColor＝暗い溝の色）
const KH4_EMB = {
  sun: '<svg viewBox="-50 -14 100 28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M-46 0C-34-8-20-9-10-4M46 0C34-8 20-9 10-4M-42 6C-30 0-18-1-10 2M42 6C30 0 18-1 10 2M-36 11C-26 7-17 6-10 7M36 11C26 7 17 6 10 7"/><circle r="8"/><path d="M-6 9C-3 13 3 13 6 9"/></svg>',
  ankh: '<svg viewBox="-10 -18 20 36" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><ellipse cx="0" cy="-9" rx="5" ry="7"/><path d="M0-2V16M-8 1H8"/></svg>',
  eye: '<svg viewBox="-14 -9 28 22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M-12 0C-6-7 6-7 12 0C6 5-6 5-12 0Z"/><circle cy="-.5" r="2.6"/><path d="M-3 4L-5 11M2 4C6 9 9 9 11 6"/></svg>',
  lotus: '<svg viewBox="-11 -13 22 26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M0 8C-2 0-2-6 0-11C2-6 2 0 0 8ZM0 8C-6 4-9-1-9-6C-5-3-2 2 0 8ZM0 8C6 4 9-1 9-6C5-3 2 2 0 8Z"/><path d="M-6 11H6"/></svg>',
  scarab: '<svg viewBox="-13 -13 26 26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><ellipse cy="2" rx="6" ry="8"/><path d="M0-6V10M-6-2L-11-6M6-2L11-6M-6 6L-11 9M6 6L11 9"/><circle cy="-9" r="3"/></svg>',
  band: '<svg viewBox="0 0 280 8" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><g id="b"><path d="M0 1h10v6H0zM16 7l6-6 6 6M34 1v6M40 4h10M56 1c4 0 4 6 0 6M64 1l6 6M64 7l6-6M76 4a3 3 0 1 0 6 0a3 3 0 1 0-6 0"/></g><use href="#b" x="96"/><use href="#b" x="192"/></svg>',
};
const kh4Emb = () => "";   // 紋章は出さない（2026-12-03 田中さん「石板にする前に戻して」）
function kh4Layout(box, o) {
  const row = box.querySelector(".h2-row"), act = box.querySelector(".h2-act");
  if (!row || !act) return;
  const mine = box.querySelector("#kh2Mine"), ren = box.querySelector(".h2-ren"), miss = box.querySelector(".h2-miss");
  const scope = act.querySelector(".h2-scope"), list = act.querySelector(".h2-list");
  const v = (n) => (n == null ? "…" : n);
  const X = '<button type="button" class="h4-x" data-h4x>閉じる</button>';
  const g = document.createElement("div"); g.className = "h4";
  g.innerHTML = `<div class="h4-main">
      <div class="h4-cards">
        <button type="button" class="h4-stone h4-act${o.actCos ? " hot" : ""}" data-h4="act">${kh4Emb("sun", "top")}${kh4Emb("ankh", "side l")}${kh4Emb("eye", "side r")}${kh4Emb("band", "band")}<span class="l">要アクション</span><span class="v"><b>${o.actCos}</b><small>社</small></span><span class="s">${esc(o.ksTxt || "キックオフ未設定・検収書の未回収")}</span></button>
        <button type="button" class="h4-stone h4-task" data-h4="task"><span class="l">今日のタスク</span><span class="v"><b data-tk-today>${v(kh2.tkToday)}</b><small>件</small></span><span class="s">すべて <b data-tk-n>${v(kh2.tkN)}</b>件・期限切れ <b data-tk-over2>${v(kh2.tkOver)}</b>件</span></button>
      </div>
      <div class="h4-panels"><section class="h2-box h4-pub" id="kh4Pub"></section><section class="h2-box h4-ps" id="kh4Ps"></section></div>
      <div class="h4-panels h4-sub"></div>
    </div>
    <div class="h4-side"></div>
    <div class="h4-modal" data-h4m="act" hidden><div class="h4-mbox"><div class="h4-mh"><b>要アクション</b><span class="kx-note">${esc(o.ksTxt || "")}</span>${X}</div><div class="h4-mlist" data-h4act></div></div></div>
    <div class="h4-modal" data-h4m="list" hidden><div class="h4-mbox"><div class="h4-mh"><b data-h4lt></b><span class="kx-note" data-h4ln></span><a class="h2-link h4-lgo" data-h4lgo></a>${X}</div><div class="h4-mlist" data-h4l></div></div></div>
    <div class="h4-modal" data-h4m="task" hidden><div class="h4-mbox"><div class="h4-mh"><b>タスク</b><a class="h2-link h4-lgo" href="/kinxs?p=task&t=mine">タスクのページで開く ›</a>${X}</div><div class="h4-tdbox"><div class="h4-tdh">今日のタスク</div><div class="h4-today" id="kh4Today"></div></div><div class="h2-tk h4-mlist" id="kh2Tasks"><div class="kx-note" style="padding:10px 4px">読み込み中…</div></div></div></div>`;
  //   自分／全員は、画面の上のヘッダーの右端へ（2026-12-27 田中さん「ホームのヘッダーの右上につけて、空いたスペースは詰めて」）
  { const slot = $("kxHomeScope"); if (slot && scope) { slot.replaceChildren(scope); slot.hidden = false; } }
  if (list) { list.hidden = false; g.querySelector("[data-h4act]").appendChild(list); }
  //   右は担当企業だけを広く、これからの更新と情報不足は左の下へ（2026-12-06 田中さん）
  const side = g.querySelector(".h4-side"); if (mine) side.appendChild(mine);
  const sub = g.querySelector(".h4-sub"); [ren, miss].forEach((el) => { if (el) sub.appendChild(el); });
  row.replaceWith(g); box.classList.add("h4on");
  //   上の4つの石版にも、それぞれ紋章を1つずつ刻む（太陽・アンク・蓮・目）

  const open = (k) => { g.querySelectorAll("[data-h4m]").forEach((m) => { m.hidden = m.dataset.h4m !== k; }); };
  g.querySelectorAll("[data-h4]").forEach((b) => b.addEventListener("click", () => open(b.dataset.h4)));
  g.querySelectorAll("[data-h4x]").forEach((b) => b.addEventListener("click", () => open("")));
  g.querySelectorAll(".h4-modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) open(""); }));
  if (!window.__h4Esc) { window.__h4Esc = true; document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll(".h4-modal").forEach((m) => { m.hidden = true; }); }); }
  kh4Pub(); kh4Ps();
  //   中身があとから入って高さが変わったら、収まるか測り直す
  try { const ro = new ResizeObserver(kh4FitSoon); ro.observe(g.querySelector(".h4-panels")); g.querySelectorAll(".h4-panels .h2-box, .h4-sub").forEach((el) => ro.observe(el)); } catch {}
  kh4FitSoon();
}
//   今日のタスクだけを、タスクの一覧（今日のタスクのボタンで開く）のいちばん上に並べる（2026-12-03 田中さん「タスクは今日のタスクの件数のボタンで」）。押すとその会社を開く
function kh4PaintToday(items) {
  const el = $("kh4Today"); if (!el) return;
  const td = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const list = (items || []).filter((t0) => t0.due === td);
  el.innerHTML = list.length ? list.map((t0) => `<div class="h4-tdr" ${t0.accountId ? `data-open="${esc(t0.accountId)}"` : ""} role="button" tabindex="0"><b>${esc(t0.account || "（会社なし）")}</b><span>${esc(t0.title)}</span><small>${esc(t0.ownerName || "")}</small></div>`).join("") : '<div class="kx-note" style="padding:6px 2px">今日のタスクはありません</div>';
  el.querySelectorAll("[data-open]").forEach((r) => r.addEventListener("click", () => openDetail(r.dataset.open, null, "task")));
}
//   未掲載（掲載先一覧の「未掲載」と同じ会社：納品が済んでいて掲載先が無い会社）を緊急度 A・B・C ごとに。押すと掲載先一覧の未掲載へ
function kh4Pub() {
  const el = $("kh4Pub"); if (!el || !lsData) return;
  const scopeMe = (() => { try { return (localStorage.getItem("kxHomeScope") || "me") !== "all"; } catch { return true; } })();
  const me = kxSurname(window.__kxMe || "") || "";
  const all = (lsData.items || []).filter((x) => !x.archived && kxHasDoc(x) && kxIsNopl(x) && (!scopeMe || !me || kxSurname(x.cs) === me));
  //   オンボーディング中は掲載先一覧のタブと同じ数え方（納品前と、納品から60日たっていない会社。2026-12-07 田中さん「掲載先一覧が正しい」）
  const onbL = (lsData.items || []).filter((x) => !x.archived && kxHasDoc(x) && kxIsOnb(x) && (!scopeMe || !me || kxSurname(x.cs) === me)), onb = onbL.length;
  const by = [["A", "緊急度 高"], ["B", "緊急度 中"], ["C", "緊急度 低"], ["", "まだ決めていない"]].map(([k, l]) => [k, l, all.filter((x) => (x.pubRank || "") === k).length]);
  el.innerHTML = `<div class="h2-h"><h2>未掲載</h2><span class="h2-big">${all.length}<small>社</small></span><button type="button" class="h2-link" data-h4go="nopl">掲載先一覧へ ›</button></div>
    <div class="h4-rows">${by.map(([k, l, n]) => `<button type="button" class="h4-tab" data-h4go="nopl" data-h4rk="${k}"><span class="h4-rk r${k || "0"}">${k || "－"}</span><span class="t">${l}</span>${kh4Emb("band", "mini")}<b>${n}</b><small>社</small></button>`).join("")}
    <button type="button" class="h4-tab sub" data-h4go="onb"><span class="h4-rk rO">＋</span><span class="t">オンボーディング中</span><b>${onb}</b><small>社</small></button></div>`;
  //   ホームでは、押すと会社の一覧をモーダルで出す（2026-12-03 田中さん）。見出しの「掲載先一覧へ」だけは掲載先一覧に移る
  const now = Date.now(), daysOf = (d) => { const t = d ? Date.parse(String(d).slice(0, 10) + "T00:00:00+09:00") : NaN; return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86400000)) : null; };
  const bookedOf = (x) => (x.productItems || []).map((p) => p.booked).filter(Boolean).sort()[0] || "";
  const rowsOf = (list) => list.map((x) => ({ di: kxDelivInfo(x), x })).sort((a, b) => b.di.days - a.di.days)
    .map(({ di, x }) => ({ name: x.name, sub: x.cs ? `CS ${x.cs}` : "", right: di.label, open: () => openDetail(x.id) }));
  el.querySelectorAll(".h4-rows [data-h4go]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.h4go === "onb") return kh4OpenList("オンボーディング中", `${onb}社・長い順`, "/kinxs?p=pub&tab=onb", "掲載先一覧で開く ›", rowsOf(onbL));
    const k = b.dataset.h4rk || "", l = (by.find((r) => r[0] === k) || [])[1] || "";
    const list = all.filter((x) => (x.pubRank || "") === k);
    kh4OpenList(`未掲載・${l}`, `${list.length}社・納品から長い順`, "/kinxs?p=pub&tab=nopl", "掲載先一覧で開く ›", rowsOf(list));
  }));
  el.querySelectorAll(".h2-h [data-h4go]").forEach((b) => b.addEventListener("click", () => { location.href = `/kinxs?p=pub&tab=${b.dataset.h4go}`; }));
}
//   ホームの未掲載・PS の行を押したときの一覧（モーダル）。rows は { name, sub, right, open }。行を押すとモーダルを閉じて open を呼ぶ
function kh4OpenList(title, note, href, goText, rows) {
  const m = document.querySelector('.h4-modal[data-h4m="list"]'); if (!m) return;
  document.querySelectorAll(".h4-modal").forEach((x) => { x.hidden = x !== m; });
  m.querySelector("[data-h4lt]").textContent = title; m.querySelector("[data-h4ln]").textContent = note || "";
  const go = m.querySelector("[data-h4lgo]"); go.href = href; go.textContent = goText;
  const box = m.querySelector("[data-h4l]");
  box.innerHTML = rows.length ? rows.map((r, i) => `<div class="h4-lr${r.open ? "" : " off"}" data-i="${i}" ${r.open ? 'role="button" tabindex="0"' : ""}><b>${esc(r.name || "（名前なし）")}</b><span>${esc(r.sub || "")}</span><small>${esc(r.right || "")}</small></div>`).join("") : '<div class="kx-note" style="padding:10px 4px">ありません</div>';
  box.querySelectorAll(".h4-lr[role=button]").forEach((el) => { const go1 = () => { m.hidden = true; rows[Number(el.dataset.i)].open(); }; el.addEventListener("click", go1); el.addEventListener("keydown", (e) => { if (e.key === "Enter") go1(); }); });
}
//   PS管理：今月の見積送付・受注・受注金額（PS管理と同じ数え方）。押すと一覧をモーダルで
async function kh4Ps() {
  const el = $("kh4Ps"); if (!el) return;
  const paint = (items) => {
    const ym = kxNowYm(), inM = (d) => !!d && String(d).slice(0, 7) === ym;
    const q = items.filter((x) => inM(x.quote)).length, won = items.filter((x) => x.state === "won" && inM(x.won)), amt = won.reduce((a, x) => a + (Number(x.amount) || 0), 0);
    //   進行中の商談は、今月できた商談だけ数える（2026-12-07 田中さん「進行中は51社もない。今月からカウントしてほしい」）。
    //   SF の商談は作った日、シートだけの行は見積送付日で月を見る
    const openL = items.filter((x) => x.state === "open" && inM(x.created || x.quote)), open = openL.length;
    //   見積送付の下に、内訳のようにサーカス送付の数（今月 Sarcus の「お見積り提示のお知らせ」が届いた PS の会社。1社1回）（2026-12-07 田中さん）
    const sarL = [...new Map(items.filter((x) => inM(x.circusSent)).map((x) => [x.account || x.name, x])).values()];
    el.innerHTML = `<div class="h2-h"><h2>PS</h2><span class="kx-note">${Number(ym.slice(5))}月</span><a class="h2-link" href="/kinxs?p=ps">PS管理へ ›</a></div>
      <div class="h4-rows">${[["見積送付", q, "社"], ["サーカス送付", sarL.length, "社", true], ["受注", won.length, "社"], ["受注金額", amt ? `${Math.round(amt / 10000).toLocaleString()}` : "0", "万円"], ["進行中の商談", open, "件"]].map(([l, n, u, sub], i) => `<button type="button" class="h4-tab${sub ? " h4-psub" : ""}" data-h4ps="${i}"><span class="t">${l}</span>${sub ? "" : kh4Emb("band", "mini")}<b>${n}</b><small>${u}</small></button>`).join("")}</div>`;
    //   ホームでは、押すと会社の一覧をモーダルで出す（2026-12-03 田中さん）。行を押すと SF の商談を開く
    const md0 = (d) => d ? `${Number(String(d).slice(5, 7))}/${Number(String(d).slice(8, 10)) || ""}`.replace(/\/$/, "月") : "";
    const yen0 = (a) => a ? `${Math.round(a / 10000).toLocaleString()}万円` : "";
    const rowsOf = (list, right) => list.map((x) => ({ name: x.account || x.name, sub: [x.owner, (x.plans || []).join("・"), x.stage].filter(Boolean).join("・"), right: right(x), open: x.id ? () => window.open(`https://neo-media.lightning.force.com/lightning/r/Opportunity/${encodeURIComponent(x.id)}/view`, "_blank", "noopener") : null }));
    const sets = [
      ["見積送付", items.filter((x) => inM(x.quote)).sort((a, b) => String(b.quote).localeCompare(String(a.quote))), (x) => `送付 ${md0(x.quote)}`],
      ["サーカス送付", sarL.slice().sort((a, b) => String(b.circusSent).localeCompare(String(a.circusSent))), (x) => `サーカス送付 ${md0(x.circusSent)}`],
      ["受注", won.slice().sort((a, b) => String(b.won).localeCompare(String(a.won))), (x) => [`受注 ${md0(x.won)}`, yen0(Number(x.amount) || 0)].filter(Boolean).join("・")],
      ["受注（金額）", won.slice().sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)), (x) => yen0(Number(x.amount) || 0) || "金額なし"],
      ["進行中の商談", openL.slice().sort((a, b) => String(b.quote || "").localeCompare(String(a.quote || ""))), (x) => x.quote ? `送付 ${md0(x.quote)}` : (x.stage || "")]];
    el.querySelectorAll("[data-h4ps]").forEach((b) => b.addEventListener("click", () => { const [t, list, r] = sets[Number(b.dataset.h4ps)]; kh4OpenList(`PS・${t}`, `${Number(ym.slice(5))}月・${list.length}件`, "/kinxs?p=ps", "PS管理で開く ›", rowsOf(list, r)); }));
  };
  const c = window.__kh4Ps; if (c && Date.now() - c.at < 5 * 60000) return paint(c.items);
  el.innerHTML = '<div class="h2-h"><h2>PS</h2></div><div class="kx-note">読み込み中…</div>';
  try { const d = await api("/api/kinxs/ps"); window.__kh4Ps = { at: Date.now(), items: d.items || [] }; if ($("kh4Ps")) paint(window.__kh4Ps.items); }
  catch (e) { el.innerHTML = `<div class="h2-h"><h2>PS</h2><a class="h2-link" href="/kinxs?p=ps">PS管理へ ›</a></div><div class="kx-note">読めませんでした：${esc(e.message)}</div>`; }
}
//   タスク・次回アクションを移す先は DOC の CS 担当だけ（2026-12-03 田中さん）。いまの担当が CS でなくても、選ばれた形で残すため一緒に出す
function kxCsPeople(pp, cur) { const cs = (pp || []).filter((p0) => p0.cs || (cur && p0.email === cur)); return cs.length ? cs : (pp || []); }
function kh3PaintTiles() {
  const a = document.querySelector("[data-tk-over2]"); if (a && kh2.tkOver != null) a.textContent = kh2.tkOver;
  const b = document.querySelector("[data-tk-today]"); if (b && kh2.tkToday != null) b.textContent = kh2.tkToday;
}
// 託した次回アクションの担当の名前に使う（ホーム）
if (!window.__kxPeople) { window.__kxPeople = []; api("/api/kinxs/people").then((d) => { window.__kxPeople = d.items || []; if (VIEW === "task" && $("kh2Tasks")) tbMineLoad(); if (VIEW === "home" && typeof lsData !== "undefined" && lsData) try { renderHomeV2(); } catch {} }).catch(() => {}); }
// ホームの要アクションの「タスク」（2026-11-12）：カードの数を入れ、タスクのカードを選んだら、会社の詳細のタスクと同じまとまりで出す
// タスクを読む。前に読んだ一覧をこのパソコンに控えておき、まずそれをすぐ出してから、新しい一覧に差し替える（2026-11-30 田中さん「タスクの動作が重たい。ぬるぬる動くように」）
//   一覧を作るのにサーバーで2〜3秒かかることがあるので、待たずに出す
const kh2CacheKey = (who) => `kh2tasks:${who || ""}`;
function kh2CacheDrop(key0) { try { for (const k of Object.keys(localStorage)) { if (!k.startsWith("kh2tasks:")) continue; const c = JSON.parse(localStorage.getItem(k) || "null"); if (c && Array.isArray(c.items)) { c.items = c.items.filter((t) => t.key !== key0); if (c.total) c.total = Math.max(0, c.total - 1); localStorage.setItem(k, JSON.stringify(c)); } } } catch {} }
// ===== Google ToDo とつなぐ（2026-12-22 田中さん「kinXsのタスクはGoogleのtodoで連携させたい」）=====
//   自分のタスクの見出しの右に小さなボタン。つないだ人は、Google ToDo の「kinXs」リストと両方向でそろう
let _gt = null;
const GT_IC = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M8 12.4l2.8 2.8L16.4 9.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function gtBtnHtml() { const on = _gt && _gt.active, ng = on && _gt.error; return `<button type="button" class="kx-gt${ng ? " ng" : on ? " on" : ""}" data-gt>${GT_IC}<span>${ng ? "Google ToDo を確かめてください" : on ? "Google ToDo とつながっています" : "Google ToDo とつなぐ"}</span></button>`; }
function gtPaint() { document.querySelectorAll("[data-gt-slot]").forEach((el) => { el.innerHTML = _gt ? gtBtnHtml() : ""; }); }
async function gtLoad() { try { _gt = await api("/api/kinxs/gtasks"); } catch { _gt = null; } gtPaint(); return _gt; }
// 開いたときに Google で変えたものを取りに行き、変わっていたら一覧を読み直す
async function gtAuto(who, reload) {
  if (gtAuto.on) return; gtAuto.on = true;
  await gtLoad(); if (!_gt || !_gt.active) return;
  try { const d = await api("/api/kinxs/gtasks/sync", { method: "POST", body: JSON.stringify({ auto: true }) }); if (d.fromGoogle || d.added) (reload ? reload() : kh2LoadTasks(who || "")).catch(() => {}); } catch {}
  gtLoad();
}
function gtOpen(msg) {
  document.querySelector(".kx-gt-bg")?.remove();
  const bg = document.createElement("div"); bg.className = "h4-modal kx-gt-bg"; document.body.appendChild(bg);
  const close = () => bg.remove(); bg.addEventListener("click", (e) => { if (e.target === bg || e.target.closest("[data-gt-x]")) close(); });
  const draw = (m, ng) => {
    const on = _gt && _gt.active, at = _gt && _gt.lastAt ? new Date(_gt.lastAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const need = on && _gt.error && /scope/.test(_gt.errKind || "");
    bg.innerHTML = `<div class="h4-mbox" style="width:min(560px,100%)"><div class="h4-mh"><b>Google ToDo とつなぐ</b><button type="button" class="kx-gt-x" data-gt-x aria-label="閉じる">×</button></div><div class="kx-gt-body">
      ${m || (on && _gt.error) ? `<div class="kx-gt-msg${ng || (on && _gt.error && !m) ? " ng" : ""}">${esc(m || _gt.error)}</div>` : ""}
      <p>あなたの Google ToDo に「<b>kinXs</b>」というリストができ、kinXs のタスクと両方向でそろいます。ToDo アプリや Google カレンダーからも見られます。</p>
      <ul><li><b>入るもの</b>：次回アクションと、自分のタスク（手で足したもの・議事録やメールから作ったもの）、自分が対応者の制作タスク</li><li><b>Google で変えると kinXs も変わる</b>：済み・期日・題。「kinXs」リストに足すと、kinXs のタスクになります。「【会社名】内容」と書くと、その会社のタスクになります</li><li>Google で<b>消すと、kinXs のタスクも消えます</b>（「kinXs」のリストごと消したときは、kinXs のタスクは残ります）</li><li>Google で変えた分が kinXs に入るまで、最大5分ほどかかります</li></ul>
      <div class="kx-gt-acts">${on && !need ? `<button type="button" class="kx-btn pri" data-gt-now>いまそろえる</button>${at ? `<span class="kx-note">最後にそろえた：${esc(at)}</span>` : ""}<button type="button" class="kx-btn" data-gt-off style="margin-left:auto">つなぐのをやめる</button>` : `<a class="kx-btn pri" href="/auth/google?tasks=1">Google ToDo とつなぐ</a>`}</div></div></div>`;
    const now = bg.querySelector("[data-gt-now]"); if (now) now.addEventListener("click", async () => {
      now.disabled = true; now.textContent = "そろえています…";
      try { const d = await api("/api/kinxs/gtasks/sync", { method: "POST", body: "{}" }); await gtLoad(); const n = (d.pushed || 0) + (d.updated || 0) + (d.closed || 0), g = (d.fromGoogle || 0) + (d.added || 0); draw(n || g ? `そろえました（Google へ ${n}件・Google から ${g}件）` : "そろっています。変わったところはありませんでした"); if (g) (VIEW === "task" ? tbLoad() : kh2LoadTasks("")).catch(() => {}); }
      catch (e) { await gtLoad(); draw(e.message, true); }
    });
    const off = bg.querySelector("[data-gt-off]"); if (off) off.addEventListener("click", async () => {
      if (!confirm("Google ToDo とつなぐのをやめますか？\n\nGoogle ToDo の「kinXs」リストは残りますが、もうそろわなくなります。kinXs のタスクはそのままです。")) return;
      try { await api("/api/kinxs/gtasks/off", { method: "POST", body: "{}" }); await gtLoad(); draw("つなぐのをやめました"); } catch (e) { draw(e.message, true); }
    });
  };
  draw(msg && msg.t, msg && msg.ng);
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-gt]")) { e.stopPropagation(); gtOpen(); } });
// Google の許可の画面から戻ってきたとき・Google ToDo のタスクのリンク（?co=会社）から来たとき（1回だけ）
setTimeout(async () => {
  const u = new URL(location.href), g = u.searchParams.get("gtasks"), co = u.searchParams.get("co"); if (!g && !co) return;
  u.searchParams.delete("gtasks"); u.searchParams.delete("co"); history.replaceState(null, "", u);
  if (co) { try { openDetail(co, null, "task"); } catch {} }
  if (!g) return; await gtLoad();
  if (g !== "ok") return gtOpen({ t: g === "noscope" ? "ToDo の許可にチェックが入っていなかったため、つながりませんでした。もう一度押して「ToDo リストのタスクの管理」にチェックを入れてください" : "許可がキャンセルされたため、つながっていません", ng: true });
  gtOpen({ t: "つながりました。タスクを Google ToDo へ送っています…" });
  try { const d = await api("/api/kinxs/gtasks/sync", { method: "POST", body: "{}" }); await gtLoad(); gtOpen({ t: `つながりました。タスク ${d.pushed || 0}件を Google ToDo の「kinXs」リストに入れました` }); } catch (e) { await gtLoad(); gtOpen({ t: e.message, ng: true }); }
}, 1500);
async function kh2LoadTasks(who0) {
  const my = ++kh2LoadTasks.seq; const who = who0 || "";
  let cached = null; try { cached = JSON.parse(localStorage.getItem(kh2CacheKey(who)) || "null"); } catch {}
  if (cached && Array.isArray(cached.items)) kh2RenderTasks(cached, who);
  let d; try { d = await api(`/api/kinxs/home/tasks${who ? `?who=${encodeURIComponent(who)}` : ""}`); }
  catch (e) { if (cached) return; const b0 = $("kh2Tasks"); if (b0) b0.innerHTML = `<div class="kx-note" style="padding:10px 4px">読めませんでした：${esc(e.message)}</div>`; return; }
  if (my !== kh2LoadTasks.seq) return;
  try { localStorage.setItem(kh2CacheKey(who), JSON.stringify(d)); } catch {}
  //   いま期日を変えている途中（カレンダーを開いている）なら、出し直さない（開いたものが閉じてしまうため）
  if (document.activeElement && document.activeElement.matches && document.activeElement.matches("#kh2Tasks input")) return;
  kh2RenderTasks(d, who);
}
function kh2RenderTasks(d, who) {
  // kinXs のお知らせ（期日が過ぎています・接触途絶など）は要アクション・会社のカードと重なるので、タスクには出さない（次回アクションそのものは出す）
  const items = (d.items || []).filter((t0) => t0.kind === "次回アクション" || !/^kinXs$/.test(String(t0.src || "")));
  // 数は本当の数（全員のときは 200 件までしか並べないので、並べた数だと毎日 200 のままに見えていた・2026-11-19）
  const hidden0 = Math.max(0, (Number(d.total) || items.length) - (d.items || []).length);
  kh2.tkN = items.length + hidden0; const nb = document.querySelector("[data-tk-n]"); if (nb) nb.textContent = kh2.tkN;
  kh4PaintToday(items);
  // 期限を過ぎているタスクの数（2026-11-13 田中さん）
  { const td0 = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); kh2.tkOver = items.filter((t0) => t0.due && t0.due < td0).length; kh2.tkOverSet = new Set(items.filter((t0) => t0.due && t0.due < td0)); kh2.tkToday = items.filter((t0) => t0.due === td0).length; kxTkOverPaint(); }
  const box = $("kh2Tasks"); if (!box) return;
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const wk = new Date(Date.now() + 9 * 3600000 + 7 * 86400000).toISOString().slice(0, 10);
  const lbl = (s0) => { const v = String(s0 || ""); const au = /自動/.test(v) ? "（自動）" : ""; if (/メールワイズ/.test(v)) return "メールワイズ" + au; if (/Gmail|メール/.test(v)) return "Gmail" + au; if (/議事録/.test(v)) return "議事録" + au; if (/チャット/.test(v)) return "チャット"; if (/Claude/.test(v)) return "Claude"; if (/ToDo/.test(v)) return "Google ToDo"; return "手入力"; };
  const groups = [["期限切れ", (t0) => t0.due && t0.due < today, "over"], ["今日", (t0) => t0.due === today, "today"], ["1週間", (t0) => t0.due && t0.due > today && t0.due <= wk, ""], ["あとで", (t0) => t0.due && t0.due > wk, ""], ["日付なし", (t0) => !t0.due, "none"]];
  // 行の形は、キックオフ未実施などの要アクションの行と同じ（左に期日の札、会社、内容、担当、右に「✓ 済み」）（2026-11-12 田中さん）
  const coOf = new Map(((typeof lsData !== "undefined" && lsData && lsData.items) || []).map((x) => [x.id, x]));
  const row = (t0, i0) => { const n = t0.due ? Math.round((new Date(t0.due) - new Date(today)) / 86400000) : null;
    const em = n == null ? "" : n < 0 ? `<em class="over">${-n}日過ぎ</em>` : n === 0 ? '<em class="soon">今日</em>' : `<em class="${n <= 3 ? "soon" : ""}">あと${n}日</em>`;
    const dcls = `h2-due ${n != null && n < 0 ? "over" : n != null && n <= 3 ? "soon" : ""}`;
    const dl = t0.due ? `${Number(t0.due.slice(5, 7))}/${Number(t0.due.slice(8, 10))}` : "期日なし";
    const x = coOf.get(t0.accountId);
    const who = (() => { const pp = window.__kxPeople || []; const cur = String(t0.owner || "").toLowerCase(); const nm = t0.ownerName || (d.all ? "" : "自分");
      const canMove = (t0.kind === "次回アクション" && t0.accountId) || (t0.id && !String(t0.key || "").startsWith("auto:")) || (t0.id && /（自動）|Claude/.test(String(t0.src || "")));
      if (!canMove || !pp.length) return `<span class="who">${esc(nm)}</span>`;
      return `<label class="who h2-who" data-noopen title="押すとほかの人に移せます">${esc(nm || "担当")}<select data-tk-who="${i0}"><option value="">移す人を選ぶ</option>${kxCsPeople(pp, cur).map((p0) => `<option value="${esc(p0.email)}" ${p0.email === cur ? "selected" : ""}>${esc(p0.name)}</option>`).join("")}</select></label>`; })();
    return `<div class="h2-li h2-tkrow" data-tk="${i0}" ${t0.accountId ? `data-tk-open="${esc(t0.accountId)}"` : ""} role="button" tabindex="0"><label class="${dcls} edit" data-noopen title="押すと期日を変えられます">${dl}${em}<input type="date" data-tk-due="${i0}" value="${esc(t0.due || "")}" aria-label="期日を変える"></label><span class="co">${x ? kxLogoMini(x) : ""}<b>${esc(t0.account || "（会社なし）")}</b></span><span class="what">${esc(t0.title)}<small class="h2-src">${esc(t0.kind === "次回アクション" ? "次回アクション" : lbl(t0.src))}</small></span>${who}<span class="h2-ops" data-noopen>${d.mine || t0.owner || (t0.kind === "次回アクション" && t0.accountId) || t0.id ? `<button type="button" class="h2-op done" data-tk-done title="${d.mine ? "済みにする" : `${esc(t0.ownerName || "担当")}さんのタスクを済みにする`}">✓ 済み</button>` : ""}${(t0.kind === "次回アクション" && t0.accountId) || (t0.id && !String(t0.key || "").startsWith("auto:")) || ((d.mine || t0.owner) && t0.key) ? '<button type="button" class="h2-del" data-tk-del title="このタスクを消す" aria-label="消す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9.5 7V5.2c0-.7.5-1.2 1.2-1.2h2.6c.7 0 1.2.5 1.2 1.2V7"/><path d="M6.5 7l.9 11.6c.1 1 .9 1.9 2 1.9h5.2c1 0 1.9-.8 2-1.9L17.5 7"/><path d="M10.3 11v5.5M13.7 11v5.5"/></svg></button>' : ""}</span></div>`; };
  box.innerHTML = `<div class="kx-note kx-gt-row" style="padding:2px 4px 6px"><span>${d.all ? "全員" : d.mine ? "自分" : esc(who)}のタスク（期限の近い順）</span>${d.mine ? `<span data-gt-slot>${_gt ? gtBtnHtml() : ""}</span>` : ""}</div><div class="h2-list">` + (items.length ? items.map((t0, i0) => row(t0, i0)).join("") : '<div class="kx-empty">タスクはありません 🎉</div>') + "</div>";
  box.querySelectorAll("[data-tk-open]").forEach((el) => el.addEventListener("click", (e) => { if (e.target.closest("[data-noopen], button, select, label")) return; openDetail(el.dataset.tkOpen, null, "task"); }));
  box.querySelectorAll("[data-tk-co]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.tkCo) openDetail(b.dataset.tkCo, null, "task"); }));
  box.querySelectorAll("[data-tk-who]").forEach((sel) => sel.addEventListener("change", async () => {
    const t0 = items[Number(sel.dataset.tkWho)]; const em = sel.value; if (!em) return;
    const p0 = (window.__kxPeople || []).find((q) => q.email === em);
    if (!confirm(`「${t0.title}」を${p0 ? p0.name : em}さんに移しますか？`)) { sel.value = ""; return; }
    // 託したら、その場ですぐ自分の一覧から消す（全員のときは担当の名前だけ変える）。うまくいかなければ戻す（2026-11-13 田中さん）
    const li = sel.closest("[data-tk]"); const lab = sel.closest("label"); const prevName = lab ? lab.firstChild && lab.firstChild.nodeValue : "";
    if (d.all) { if (lab && lab.firstChild) lab.firstChild.nodeValue = p0 ? kxSurname(p0.name) || p0.name : em; }
    else if (li) { li.classList.add("gone"); kh2.tkN = Math.max(0, (kh2.tkN || 1) - 1); const nb = document.querySelector("[data-tk-n]"); if (nb) nb.textContent = kh2.tkN; if (kh2.tkOverSet && kh2.tkOverSet.has(t0)) { kh2.tkOverSet.delete(t0); kh2.tkOver = Math.max(0, (kh2.tkOver || 1) - 1); kxTkOverPaint(); } setTimeout(() => { li.style.display = "none"; }, 260); }
    if (typeof kxDoneToast === "function") kxDoneToast(`${p0 ? p0.name : em}さんに移しました`);
    try {
      if (t0.kind === "次回アクション" && t0.accountId) await api(`/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}`, { method: "PUT", body: JSON.stringify({ na_owner: em }) });
      else await api(`/api/kinxs/tasks/${t0.id}`, { method: "PUT", body: JSON.stringify({ assignee: em }) });
    } catch (e) {
      alert("移せませんでした：" + e.message); sel.value = "";
      if (d.all) { if (lab && lab.firstChild) lab.firstChild.nodeValue = prevName; } else if (li) { li.classList.remove("gone"); li.style.display = ""; kh2.tkN += 1; const nb = document.querySelector("[data-tk-n]"); if (nb) nb.textContent = kh2.tkN; }
    }
  }));
  // 済み：押したらすぐ行を消して数を減らす（返事を待たない＝押した手ごたえ）。失敗したら戻す（2026-11-12 田中さん「押す判定が弱い」）
  box.querySelectorAll("[data-tk-done]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation(); const li = b.closest("[data-tk]"); if (!li || li.classList.contains("gone")) return;
    const t0 = items[Number(li.dataset.tk)]; b.classList.add("on"); li.classList.add("gone");
    kh2.tkN = Math.max(0, (kh2.tkN || 1) - 1); const nb = document.querySelector("[data-tk-n]"); if (nb) nb.textContent = kh2.tkN;
    if (kh2.tkOverSet && kh2.tkOverSet.has(t0)) { kh2.tkOverSet.delete(t0); kh2.tkOver = Math.max(0, (kh2.tkOver || 1) - 1); kxTkOverPaint(); }
    setTimeout(() => { li.style.display = "none"; }, 260);
    try {
      if (t0.kind === "次回アクション" && t0.accountId) await api(`/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}`, { method: "PUT", body: JSON.stringify({ na_text: "" }) });
      //   ほかの人のタスク（全員の一覧）も済みにできる：会社のタスクは会社の窓口から、自動のタスクはその人の分として残す（2026-12-02 田中さん）
      else if (t0.id && !String(t0.key).startsWith("auto:")) await api(t0.accountId ? `/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}/tasks/${t0.id}` : `/api/kinxs/tasks/${t0.id}`, { method: "PUT", body: JSON.stringify({ status: "完了", dups: t0.dups }) });
      else await api("/api/kinxs/tasks/state", { method: "POST", body: JSON.stringify({ dups: t0.dups, key: t0.key, title: t0.title, accountId: t0.accountId, account: t0.account, src: t0.src, status: "完了", ...(d.mine ? {} : { owner: t0.owner }) }) });
      if (typeof kxDoneToast === "function") kxDoneToast("済みにしました");
      kh2CacheDrop(t0.key);
    } catch (err) { li.classList.remove("gone"); li.style.display = ""; b.classList.remove("on"); kh2.tkN += 1; if (nb) nb.textContent = kh2.tkN; alert(err.message); }
  }));
  // 期日を変える（2026-11-25 田中さん「ここで日付ずらせるように」）：期日の札を押すとカレンダーが開き、選んだ日に変えて読み直す。
  //   次回アクションは会社の次回アクションの日（時間があれば時間はそのまま）、ふつうのタスクはタスクの期日、自動のタスクは状態として残す
  box.querySelectorAll("input[data-tk-due]").forEach((inp) => {
    inp.addEventListener("click", (e) => { e.stopPropagation(); try { inp.showPicker(); } catch {} });
    inp.addEventListener("change", async () => {
      const t0 = items[Number(inp.dataset.tkDue)]; const dv = inp.value; if (!t0 || !dv) return;
      //   押したらすぐ札の日付を変える（返事を待たない）。うまくいかなければ戻す
      const lab = inp.closest("label"); const prevDue = t0.due; const prevHtml = lab ? lab.innerHTML : "";
      if (lab && lab.firstChild && lab.firstChild.nodeType === 3) { lab.firstChild.nodeValue = `${Number(dv.slice(5, 7))}/${Number(dv.slice(8, 10))}`; const em0 = lab.querySelector("em"); if (em0) em0.remove(); }
      t0.due = dv;
      try {
        if (t0.kind === "次回アクション" && t0.accountId) {
          const x0 = ((typeof lsData !== "undefined" && lsData && lsData.items) || []).find((y) => y.id === t0.accountId) || {};
          const tm = x0.naAt ? new Date(new Date(x0.naAt).getTime() + 9 * 3600000).toISOString().slice(11, 16) : "";
          await api(`/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}`, { method: "PUT", body: JSON.stringify(tm ? { na_at: `${dv}T${tm}` } : { na_due: dv }) });
        } else if (t0.id && !String(t0.key || "").startsWith("auto:")) await api(t0.accountId ? `/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}/tasks/${t0.id}` : `/api/kinxs/tasks/${t0.id}`, { method: "PUT", body: JSON.stringify({ due: dv, dups: t0.dups }) });
        else await api("/api/kinxs/tasks/state", { method: "POST", body: JSON.stringify({ dups: t0.dups, key: t0.key, title: t0.title, accountId: t0.accountId, account: t0.account, src: t0.src, status: t0.status || "未着手", due: dv, ...(d.mine || !t0.owner ? {} : { owner: t0.owner }) }) });
        if (typeof kxDoneToast === "function") kxDoneToast(`期日を ${Number(dv.slice(5, 7))}/${Number(dv.slice(8, 10))} にしました`);
        setTimeout(() => kh2LoadTasks(who).catch(() => {}), 400);   // 並び順を直すのは後ろで
      } catch (err) { t0.due = prevDue; if (lab) lab.innerHTML = prevHtml; alert("期日を変えられませんでした：" + err.message); }
    });
  });
  kh2WireDel(box, items);
  gtAuto(who);
}
// 消す（2026-11-19 田中さん「タスクを削除できるようにして」）：済みと同じく、押したらすぐ行を消す。失敗したら戻す
function kh2WireDel(box, items) {
  box.querySelectorAll("[data-tk-del]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation(); const li = b.closest("[data-tk]"); if (!li || li.classList.contains("gone")) return;
    const t0 = items[Number(li.dataset.tk)]; if (!t0) return;
    if (!confirm(`「${t0.title}」を消しますか？`)) return;
    li.classList.add("gone"); kh2.tkN = Math.max(0, (kh2.tkN || 1) - 1); const nb = document.querySelector("[data-tk-n]"); if (nb) nb.textContent = kh2.tkN;
    if (kh2.tkOverSet && kh2.tkOverSet.has(t0)) { kh2.tkOverSet.delete(t0); kh2.tkOver = Math.max(0, (kh2.tkOver || 1) - 1); kxTkOverPaint(); }
    setTimeout(() => { li.style.display = "none"; }, 260);
    try {
      if (t0.kind === "次回アクション" && t0.accountId) await api(`/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}`, { method: "PUT", body: JSON.stringify({ na_text: "", na_at: "" }) });
      // ほかの人のタスク（全員の一覧）も消せるように、会社のタスクは会社の窓口から消す（担当に関係なく消せる）
      else if (t0.id && !String(t0.key || "").startsWith("auto:")) await api(t0.accountId ? `/api/kinxs/accounts/${encodeURIComponent(t0.accountId)}/tasks/${t0.id}` : `/api/kinxs/tasks/${t0.id}`, { method: "PUT", body: JSON.stringify({ deleted: true, dups: t0.dups }) });
      else await api("/api/kinxs/tasks/state", { method: "POST", body: JSON.stringify({ dups: t0.dups, key: t0.key, title: t0.title, accountId: t0.accountId, account: t0.account, src: t0.src, status: t0.status || "未着手", deleted: true, ...(t0.owner ? { owner: t0.owner } : {}) }) });
      if (typeof kxDoneToast === "function") kxDoneToast("消しました");
      kh2CacheDrop(t0.key);
    } catch (err) { li.classList.remove("gone"); li.style.display = ""; kh2.tkN += 1; if (nb) nb.textContent = kh2.tkN; alert("消せませんでした：" + err.message); }
  }));
}
kh2LoadTasks.seq = 0;
// タスクの一覧の高さを、画面の下までに合わせる（画面の幅が狭いときや、枠の高さが決まっていないときもスクロールできるように）（2026-11-12）
function kh2FitTasks() {
  const el = document.getElementById("kh2Tasks"); if (!el || el.closest(".h2-act.big")) { if (el) el.style.maxHeight = ""; return; }
  const top = el.getBoundingClientRect().top;
  el.style.maxHeight = `${Math.max(240, window.innerHeight - top - 28)}px`; el.style.overflowY = "auto"; el.style.overscrollBehavior = "contain";
}
window.addEventListener("resize", () => kh2FitTasks());
function renderHomeV2() {
  const box = $("kh2"); if (!box || !lsData) return;
  // 新しいホーム（2026-11-25 田中さん「案C でホームを作りかえて」）：要アクションの切りかえ（キックオフ／検収書／タスク）と大きく表示はやめ、
  //   左＝タスク（数字3つ・要アクションをアラートとして上に固定・タスクの一覧）、右＝担当企業・これからの更新・情報不足
  kh2.kf = ""; window.__kxActBig = false;
  const items = (lsData.items || []).filter((x) => !x.archived);
  const allIt = lsData.items || [];   // 数字はアーカイブした会社も入れて数える
  // ホームはいつも今月（月の切りかえは出さない）（2026-11-13 田中さん「ホームには月選択いらない」）
  kh2.ym = kxNowYm(); const ym = kh2.ym; const c = kxDocCounts(allIt, ym), p = kxDocCounts(allIt, kxYmAdd(ym, -1));
  { const hm0 = $("kxHeadMonth"); if (hm0) { hm0.hidden = true; hm0.innerHTML = ""; } }
  const dl = (a, b) => { const d = a - b; return `<span class="h2-d ${d > 0 ? "up" : d < 0 ? "dn" : ""}">${d > 0 ? "▲" : d < 0 ? "▼" : "±"}${Math.abs(d)}<small>前月比</small></span>`; };
  const tot = Math.max(1, c.all.length);
  // 要アクション
  const kxDoneKey = (a) => `${a.kind === "キックオフ未実施" ? "ko" : a.kind === "検収書 未回収" ? "ks" : a.measure ? "me" : a.na ? "na" : ""}|${a.measure || ""}`;
  // 担当（CS）で絞る（2026-11-11 田中さん）。このブラウザに覚える
  // 2026-11-12 田中さん：ホームは基本そのアカウント個人のデータ。右上の「全員」で全員分
  const kxScope = (() => { try { return localStorage.getItem("kxHomeScope") || "me"; } catch { return "me"; } })();
  const kxCsF = kxScope === "all" ? "" : (kxSurname(window.__kxMe || "") || "");
  // 行ごとの担当：次回アクションをほかの人に託していれば、その人（2026-11-12 田中さん：久野で絞っても託した分が出なかった）
  const kxActWho = (x, a) => { { const ao = (window.__kxActOwner || {})[`${x.id}:${a.kind}`]; if (ao) { const p1 = (window.__kxPeople || []).find((q) => q.email === ao); const n1 = p1 ? (kxSurname(p1.name) || p1.name) : String(ao).split("@")[0]; if (n1) return n1; } } if (a.na && x.naOwner) { const p0 = (window.__kxPeople || []).find((q) => q.email === x.naOwner); const nm = p0 ? (kxSurname(p0.name) || p0.name) : String(x.naOwner).split("@")[0]; if (nm) return nm; } return kxSurname(x.cs) || "（未定）"; };
  const kxMineCo2 = (x) => !kxCsF || (kxSurname(x.cs) || "") === kxCsF;
  // 要アクションは緊急度の高いものだけ：キックオフ未実施と、検収書が今月回収で未回収の企業（2026-11-12 久野さんの要望）
  const kxThisYm = kxNowYm();
  //   キックオフは「未設定」（予定がまだ無い）だけにした（2026-11-24 田中さん。予定あり・予定日過ぎは担当企業の「キックオフ未実施」へ）
  const kxUrgent = (a) => (a.kind === "キックオフ未実施" && a.ko === "未設定") || (a.kind === "検収書 未回収" && String(a.due || "").slice(0, 7) === kxThisYm);
  const actAll = items.filter((x) => kxHasDoc(x)).flatMap((x) => (x.actions || []).filter(kxUrgent).filter((a) => { const hd = window.__kxHomeDone || {}; return !(hd[x.id] && hd[x.id].has(kxDoneKey(a))); }).map((a) => ({ x, a, who: kxActWho(x, a) })));
  const csNames = [...new Set(actAll.map((r) => r.who))].sort((a, b) => a.localeCompare(b, "ja"));
  const actRows = actAll.filter((r) => !kxCsF || r.who === kxCsF).sort((u, v) => (u.a.left ?? 0) - (v.a.left ?? 0));
  const actCos = new Set(actRows.map((r) => r.x.id)).size;
  // 検収書は「今月が回収月の会社」を出す（2026-11-16 田中さん「その月の検収書回収企業を出してもらったほうがいい」）：
  //   未回収は要アクションの行、回収済み（今月回収した・回収済みにした）は下に「済み」として並べる。数は「未回収／今月の回収社数」
  const ksDoneRows = items.filter((x) => kxHasDoc(x) && x.ksMonth === kxThisYm && !x.archived && (String(x.kenshuSt || "").startsWith("回収済み") || x.kenshuSt === "対象外" || String(x.kenshuOn || "").slice(0, 7) === kxThisYm) && kxMineCo2(x));
  // ホームの要アクションは「キックオフ未設定」（キックオフの予定がまだ入っていない会社）だけ。予定は入ったがまだの会社（確認MTG 未実施）は担当企業の「キックオフ未実施」で見る（2026-11-24 田中さん）
  const kinds = [["ko", "キックオフ未設定", (a) => a.kind === "キックオフ未実施" && a.ko === "未設定", "#E0A100"], ["ks", `${Number(kxThisYm.slice(5))}月の検収書回収・未回収`, (a) => a.kind === "検収書 未回収", "#C43D3D"], ["tk", "タスク", () => false, "#3F72C9"]];
  const kf = kh2.kf || ""; const shown = kf === "tk" ? [] : actRows.filter((r) => !kf || kinds.find((k) => k[0] === kf)[2](r.a));
  // 「自分」のときは、自分がCS担当の会社だけ（これからの更新・情報不足も）（2026-11-12 田中さん）
  const kxMineCo = (x) => !kxCsF || !x || (kxSurname(x.cs) || "") === kxCsF;
  // 3か月の更新
  //   oVice だけの会社も入れる。更新月は oVice の受注月の1年後（1年を過ぎたら解約なので出さない）（2026-12-04 田中さん「ホームにも」）
  const ovOnly = (x) => !!(x.nonDoc && x.ovice);
  const docs = items.filter((x) => (kxHasDoc(x) || (ovOnly(x) && x.ovice.active)) && kxMineCo(x));
  const rnIn = (x, m) => (ovOnly(x) ? x.ovice.active && x.ovice.renew === m : kxRenewIn(x, m));
  const R = ["S", "A", "B", "C", "Z"];
  const renewMonths = [0, 1, 2].map((n) => { const m = kxYmAdd(kxNowYm(), n); const l = docs.filter((x) => rnIn(x, m) && x.label !== "解約済み" && x.rank !== "F"); return { m, l, ov: l.filter((x) => x.ovice && x.ovice.active).length, by: R.map((r) => [r, l.filter((x) => x.rank === r).length]) }; });
  // 情報不足
  const ms = kh2.miss; const coById = new Map(allIt.map((x) => [x.id, x])); const msItems = ms ? (ms.items || []).filter((m0) => kxMineCo(coById.get(m0.id) || m0)) : []; const req = ms ? ms.required || [] : [];
  const reqN = req.map((r) => [r, msItems.filter((x) => (x.missKeys || []).includes(r.key)).length]).sort((a, b) => b[1] - a[1]);
  const maxReq = Math.max(1, ...reqN.map((x) => x[1]));
  box.innerHTML = `
  <div class="h2-kpi">
    <button type="button" class="h2-hero" data-kpi="all"><span class="l">DOC受注社数</span><span class="v" data-cu="${c.all.length}">${c.all.length}<small>社</small></span>${dl(c.all.length, p.all.length)}
      <span class="h2-mix" data-grow><i style="width:${(c.ka.length / tot) * 100}%" class="ka"></i><i style="width:${(c.mo.length / tot) * 100}%" class="mo"></i><i style="width:${(c.kai.length / tot) * 100}%" class="kai"></i></span>
      <span class="h2-leg"><span><i class="ka"></i>稼働 ${Math.round((c.ka.length / tot) * 100)}%</span><span><i class="mo"></i>先月お申込み ${Math.round((c.mo.length / tot) * 100)}%</span><span><i class="kai"></i>解約 ${Math.round((c.kai.length / tot) * 100)}%</span></span></button>
    ${[["ka", "稼働社数（積み上げ）", "その月末までに納品した会社", c.ka, p.ka, "ka"], ["mo", "先月お申込者数", `${Number(kxYmAdd(ym, -1).slice(5))}月に受注した会社`, c.mo, p.mo, "mo"], ["kai", "DOC解約社数（積み上げ）", "その月末までに解約済みになったDOCの会社（アーカイブも含む）", c.kai, p.kai, "kai"]].map(([k, l, s, cur, prev, cls]) => `<button type="button" class="h2-card ${cls}" data-kpi="${k}"><span class="dot"></span><span class="l">${l}</span><span class="v" data-cu="${cur.length}">${cur.length}<small>社</small></span><span class="s">${s}</span>${dl(cur.length, prev.length)}</button>`).join("")}
  </div>
  <div class="h2-row">
    <div class="h2-left">${window.__kxActBig ? '<div class="h2-act-bd" data-act-close></div>' : ""}<section class="h2-box h2-act${window.__kxActBig ? " big" : ""}"><div class="h2-h"><h2 class="h2-act-open" data-act-big title="押すと大きく表示">要アクション</h2><span class="h2-big h2-act-open" data-act-big data-cu="${actCos}">${actCos}<small>社</small></span><span class="h2-sub">事前アラート</span><span class="h2-scope" role="tablist"><button type="button" class="${kxScope !== "all" ? "on" : ""}" data-home-scope="me">自分</button><button type="button" class="${kxScope === "all" ? "on" : ""}" data-home-scope="all">全員</button></span>${window.__kxActBig ? '<button type="button" class="h2-act-x" data-act-close title="閉じる">✕ 閉じる</button>' : ""}</div>
      <div class="h2-tiles">${kinds.map(([k, l, f, col]) => `<button type="button" class="${kf === k ? "on" : ""}" data-kf="${k}" style="--c:${col}"><b ${k === "tk" ? 'data-tk-n' : ""}>${k === "tk" ? (kh2.tkN != null ? kh2.tkN : "…") : actRows.filter((r) => f(r.a)).length}${k === "ks" ? `<small class="h2-ks-of">／${actRows.filter((r) => f(r.a)).length + ksDoneRows.length}社</small>` : ""}</b><span>${l}${k === "tk" ? `<em class="tk-over" data-tk-over ${kh2.tkOver ? "" : "hidden"}>期限切れ ${kh2.tkOver || 0}</em>` : ""}</span></button>`).join("")}</div>
      ${kf === "tk" ? '<div class="h2-tk" id="kh2Tasks"><div class="kx-note" style="padding:10px 4px">読み込み中…</div></div>' : ""}<div class="h2-list"${kf === "tk" ? " hidden" : ""}>${shown.map(({ x, a }) => `<div class="h2-li" data-open="${esc(x.id)}" role="button" tabindex="0">${(() => {
        // 期日の札（タスクのタブと同じ形）：日付・時刻＋「n日過ぎ／あとn日」。次回アクション・施策は押すと日付を変えられる（2026-11-11 田中さん）
        const k0 = a.kind === "キックオフ未実施" ? "ko" : a.kind === "検収書 未回収" ? "ks" : a.measure ? "me" : a.na ? "na" : "";
        const due = a.due || ""; const tm = a.na && x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(11, 16) : "";
        const lbl = due ? `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))}${tm ? ` ${tm}` : ""}` : "期日なし";
        // キックオフ未設定は、受注日と「受注から何日」を出す（期日ではないので「過ぎ」と言わない）（2026-11-20）
        const em = a.ko === "未設定" ? `<em class="${a.left <= -7 ? "over" : "soon"}">受注から${-a.left}日</em>` : a.left == null ? "" : a.left < 0 ? `<em class="over">${-a.left}日過ぎ</em>` : a.left === 0 ? '<em class="soon">今日</em>' : `<em class="${a.left <= 3 ? "soon" : ""}">あと${a.left}日</em>`;
        const cls = `h2-due ${a.left != null && a.left < 0 ? "over" : a.left != null && a.left <= 3 ? "soon" : ""}`;
        if (k0 === "na" || k0 === "me") return `<label class="${cls} edit" data-noopen title="押すと日付${k0 === "na" ? "と時間" : ""}を変えられます">${lbl}${em}<input type="${k0 === "na" ? "datetime-local" : "date"}" data-ha="${k0}" data-id="${esc(x.id)}" data-mkey="${esc(a.measure || "")}" data-ym="${esc(a.ym || "")}" data-at="${esc(x.naAt || "")}" data-do="date" value="${esc(k0 === "na" && due ? `${due}T${x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(11, 16) : "10:00"}` : due)}"></label>`;
        return `<span class="${cls}" title="${k0 === "ko" ? (a.ko === "未設定" ? "受注日（キックオフの予定がまだありません）" : "キックオフの予定日（FS のカレンダー）") : "期日"}">${lbl}${em}</span>`; })()}<span class="co">${kxLogoMini(x)}<b>${esc(x.name)}</b></span><span class="what">${esc(a.detail.replace(/（[^）]*日[^）]*）$/, ""))}${a.kind === "キックオフ未実施" && x.fs ? `<small class="h2-fs" title="受注した人（${esc(x.channel || "直販")}）">${esc(x.channel === "PS" ? "PS" : "直販")}：${esc(kxSurname(x.fs) || x.fs)}</small>` : ""}</span>${(() => { const ppl = window.__kxPeople || []; const csEm = (ppl.find((p0) => kxSurname(p0.name) === kxSurname(x.cs || "")) || {}).email || "";
        const nm = a.na && x.naOwner ? (kxSurname((ppl.find((p0) => p0.email === x.naOwner) || {}).name || "") || x.naOwner.split("@")[0]) : (kxSurname(x.cs) || "CS未定");
        // キックオフ未実施・検収書も、担当を押すとほかの人に割り振れる（2026-11-13 田中さん）
        if ((a.kind === "キックオフ未実施" || a.kind === "検収書 未回収") && ppl.length && !window.KX_COPY) {
          const ao = (window.__kxActOwner || {})[`${x.id}:${a.kind}`] || ""; const nm2 = kxActWho(x, a); const cur2 = ao || csEm;
          return `<label class="who h2-who" data-noopen title="押すと担当を割り振れます">${esc(nm2)}<select data-home-actown="${esc(x.id)}" data-kind="${esc(a.kind)}" data-cs="${esc(csEm)}">${kxCsPeople(ppl, cur2).map((p0) => `<option value="${esc(p0.email)}" ${p0.email === cur2 ? "selected" : ""}>${esc(p0.name)}${p0.email === csEm ? "（CS担当）" : ""}</option>`).join("")}</select></label>`;
        }
        if (!a.na || !ppl.length || window.KX_COPY) return `<span class="who">${esc(nm)}</span>`;
        // 次回アクションの行は、担当を押すと別の人に移せる（2026-11-11 田中さん）
        const cur = x.naOwner || csEm;
        return `<label class="who h2-who" data-noopen title="押すと担当を移せます">${esc(nm)}<select data-home-naown="${esc(x.id)}" data-cs="${esc(csEm)}">${kxCsPeople(ppl, cur).map((p0) => `<option value="${esc(p0.email)}" ${p0.email === cur ? "selected" : ""}>${esc(p0.name)}${p0.email === csEm ? "（CS担当）" : ""}</option>`).join("")}</select></label>`; })()}<span class="h2-ops" data-noopen>${(() => { const k = a.kind === "キックオフ未実施" ? "ko" : a.kind === "検収書 未回収" ? "ks" : a.measure ? "me" : a.na ? "na" : ""; if (!k) return "";
        const dat = `data-ha="${k}" data-id="${esc(x.id)}" data-mkey="${esc(a.measure || "")}" data-ym="${esc(a.ym || "")}" data-at="${esc(x.naAt || "")}"`;
        // ボタンの言葉は「✓ 済み」にそろえる（2026-11-11 田中さん：実施済み／済みが分かりにくい）。何が起きるかは、指を置くと出る説明に
        return `<button type="button" class="h2-op done" ${dat} data-do="done" title="${k === "ko" ? "キックオフMTGをやったことにします（実施日＝今日）" : k === "ks" ? "検収書を回収したことにします（回収日＝今日）" : "この次回アクションを終えたことにします"}">✓ 済み</button>`; })()}</span></div>`).join("") || (kf === "ks" && ksDoneRows.length ? "" : '<div class="kx-empty">ありません 🎉</div>')}${kf === "ks" && ksDoneRows.length ? `<div class="h2-ks-done-h">${Number(kxThisYm.slice(5))}月の検収書 回収済み ${ksDoneRows.length}社</div>${ksDoneRows.map((x) => `<div class="h2-li h2-ks-done" data-open="${esc(x.id)}" role="button" tabindex="0"><span class="h2-due">${x.kenshuOn ? `${Number(String(x.kenshuOn).slice(5, 7))}/${Number(String(x.kenshuOn).slice(8, 10))}` : "済み"}</span><span class="co">${kxLogoMini(x)}<b>${esc(x.name)}</b></span><span class="what">検収書 ${esc(x.kenshuSt === "対象外" ? "対象外" : "回収済み")}</span><span class="who">${esc(kxSurname(x.cs) || "CS未定")}</span></div>`).join("")}` : ""}</div>
      </section>
      ${/* 担当企業を要アクションの下に（2026-11-24 田中さん「要アクションが上、担当企業が下」）。中身は担当企業の画面と同じ */ ""}<section class="h2-box h2-mine" id="kh2Mine"></section></div>
    <div class="h2-side"><section class="h2-box h2-ren"><div class="h2-h"><h2>これからの更新</h2><button type="button" class="h2-link" data-rt-modal>更新表を見る ›</button></div>
      ${renewMonths.map((r, i) => `<button type="button" class="h2-rm" data-rm="${r.m}"><span class="m"><b>${Number(r.m.slice(5))}月</b><small>${["今月", "来月", "再来月"][i]}</small></span><span class="st" data-grow>${r.by.map(([rk, n]) => `<i style="flex:${n};background:${KX_RC2[rk]}" title="${kxRk(rk)} ${n}社"></i>`).join("")}${r.l.length ? "" : '<em>なし</em>'}</span><span class="rk">${r.by.filter(([, n]) => n).map(([rk, n]) => `<span>${kxRankBadge(rk)}${n}</span>`).join("")}${r.ov ? `<span><span class="kx-pl ovice" title="oVice の会社">oVice</span>${r.ov}</span>` : ""}</span><span class="n">${r.l.length}<small>社</small></span></button>`).join("")}
      </section>
  <section class="h2-box h2-miss"><div class="h2-h"><h2>情報不足の企業</h2>${ms ? `<span class="h2-big" data-cu="${msItems.length}">${msItems.length}<small>社</small></span>` : ""}<a class="h2-link" href="/kinxs?p=missing">情報不足へ ›</a></div>
    ${ms ? `<div class="h2-bars">${reqN.filter(([, n]) => n).map(([r, n]) => `<button type="button" class="h2-bar" data-miss="${esc(r.key)}"><span class="k">${esc(r.short || r.name)}</span><span class="b" data-grow><i style="width:${(n / maxReq) * 100}%"></i></span><span class="n">${n}</span></button>`).join("") || '<div class="h2-note">足りない情報はありません</div>'}</div>` : '<div class="h2-note">SFを読んでいます…</div>'}</section></div>
  </div>`;
  kh4Layout(box, { actCos, ksTxt: (() => { const n0 = actRows.filter((r) => r.a.kind === "検収書 未回収").length; const all0 = n0 + ksDoneRows.length; return all0 ? `${Number(kxThisYm.slice(5))}月の検収書 未回収 ${n0}／${all0}社` : ""; })() });
  kxFitHome2();
  if ($("kh2Mine")) renderMine($("kh2Mine"), { home: true, items: lsData.items || [], who: kxCsF });
  // 担当企業の枠の余白を押したら、担当企業の画面を大きくモーダルで出す（2026-11-25 田中さん「担当企業も余白クリックしたら大きくモーダルで」）。
  //   会社のカード・行・ボタン・切りかえを押したときは、これまでどおりそれぞれの動き
  { const mb = $("kh2Mine"); if (mb && !mb.dataset.bigWired) { mb.dataset.bigWired = "1";   // カーソルはふつうのまま（虫めがねはやめた 2026-11-25 田中さん）
    mb.addEventListener("click", (e) => { if (e.target.closest("button, a, select, input, label, [data-open], [data-mk], [data-mwho], .kx-uc, .h2-li, [role=button]")) return; kxMineBig(); }); } }
  // 動きは1回だけ：月を開いた（変えた）ときに全体を1回。情報不足は、あとから読めたときにその枠だけ1回（2026-11-04 「2回読み込まれるのやめてほしい」）
  if (kh2.animKey !== ym) { kh2.animKey = ym; kh2.missAnim = !!ms; kxCountUp(box); }
  else if (ms && !kh2.missAnim) { kh2.missAnim = true; kxCountUp(box.querySelector(".h2-miss")); }
  box.querySelectorAll("[data-kpi]").forEach((b) => b.addEventListener("click", () => { const k = b.dataset.kpi; kxCoListPopup({ all: "DOC受注社数", ka: "稼働社数（積み上げ）", mo: "先月お申込者数", kai: "解約社数（アーカイブも含む）" }[k] + `（${kxYmLabel(ym)}）`, c[k]); }));
  box.querySelectorAll("[data-kf]").forEach((b) => b.addEventListener("click", () => { kh2.kf = kh2.kf === b.dataset.kf ? "" : b.dataset.kf; renderHomeV2(); }));
  box.querySelectorAll("[data-open-sec]").forEach((b) => b.addEventListener("click", () => { kh2.open[b.dataset.openSec] = !kh2.open[b.dataset.openSec]; renderHomeV2(); }));
  box.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", (e) => { if (e.target.closest("[data-noopen]")) return; openDetail(el.dataset.open); }));
  document.querySelectorAll("#kh2 [data-home-scope], #kxHomeScope [data-home-scope]").forEach((b) => b.addEventListener("click", () => { try { localStorage.setItem("kxHomeScope", b.dataset.homeScope); } catch {} renderHomeV2(); }));
  // 要アクションを大きく表示（モーダル）（2026-11-11 田中さん）
  box.querySelectorAll("[data-act-big]").forEach((el) => el.addEventListener("click", () => { window.__kxActBig = true; renderHomeV2(); }));
  // 要アクションの枠の余白を押しても大きく（行・ボタン・選択・枠の切りかえは除く）（2026-11-11 田中さん）
  { const act = box.querySelector(".h2-act"); if (act && !window.__kxActBig) act.addEventListener("click", (e) => { if (e.target.closest(".h2-li, .h2-tk, .h2-scope, button, select, label, input, a, .h2-tiles")) return; window.__kxActBig = true; renderHomeV2(); }); }
  box.querySelectorAll("[data-act-close]").forEach((el) => el.addEventListener("click", () => { window.__kxActBig = false; renderHomeV2(); }));
  if (window.__kxActBig && !window.__kxActEsc) { window.__kxActEsc = true; document.addEventListener("keydown", (e) => { if (e.key === "Escape" && window.__kxActBig) { window.__kxActBig = false; renderHomeV2(); } }); }
  box.querySelectorAll("[data-home-naown]").forEach((sel) => { sel.addEventListener("click", (e) => e.stopPropagation()); sel.addEventListener("change", async () => {
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(sel.dataset.homeNaown)}`, { method: "PUT", body: JSON.stringify({ na_owner: sel.value === sel.dataset.cs ? "" : sel.value }) });
      const it = (lsData.items || []).find((y) => y.id === sel.dataset.homeNaown); if (it) it.naOwner = sel.value === sel.dataset.cs ? "" : sel.value; renderHomeV2(); } catch (e) { alert(e.message); } }); });
  box.querySelectorAll("button[data-ha]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); b.disabled = true; kxHomeAct(b).finally(() => { b.disabled = false; }); }));
  box.querySelectorAll("input[data-ha]").forEach((i) => { i.addEventListener("click", (e) => { e.stopPropagation(); try { i.showPicker(); } catch {} }); i.addEventListener("change", () => kxHomeAct(i)); });
  box.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { const m = b.dataset.rm; kxCoListPopup(`${kxYmLabel(m)} 更新`, docs.filter((x) => rnIn(x, m) && x.label !== "解約済み" && x.rank !== "F")); }));
  const rtm = box.querySelector("[data-rt-modal]"); if (rtm) rtm.addEventListener("click", () => kxRenewTableModal(docs));
  box.querySelectorAll("[data-miss]").forEach((b) => b.addEventListener("click", () => { const r = req.find((x) => x.key === b.dataset.miss); kxCoListPopup(`情報不足：${r.short || r.name}がない`, msItems.filter((x) => (x.missKeys || []).includes(r.key)).map((x) => ({ ...x, ...(items.find((y) => y.id === x.id) || {}) }))); }));
  box.querySelectorAll("[data-home-actown]").forEach((sel) => sel.addEventListener("change", async () => {
    const id = sel.dataset.homeActown, kind = sel.dataset.kind, em = sel.value, cs = sel.dataset.cs || ""; const p0 = (window.__kxPeople || []).find((q) => q.email === em);
    if (!confirm(`「${kind}」を${p0 ? p0.name : em}さんに割り振りますか？`)) { renderHomeV2(); return; }
    const map = { ...(window.__kxActOwner || {}) }; const k = `${id}:${kind}`; const prev = map[k]; if (em && em !== cs) map[k] = em; else delete map[k]; window.__kxActOwner = map;
    // 移したら、自分の一覧からはすぐ消す（2026-11-13 田中さん）。そのあと描き直して数もそろえる
    { const li = sel.closest(".h2-li"); const me0 = kxSurname(window.__kxMe || ""); const to0 = p0 ? kxSurname(p0.name) : ""; if (li && me0 && to0 !== me0) { li.style.transition = "opacity .25s, transform .25s"; li.style.opacity = ".2"; li.style.transform = "translateX(12px)"; } }
    setTimeout(() => renderHomeV2(), 280);
    if (typeof kxDoneToast === "function") kxDoneToast(`${p0 ? p0.name : em}さんに割り振りました`);
    try { await api("/api/kinxs/act-owner", { method: "PUT", body: JSON.stringify({ id, kind, email: em && em !== cs ? em : "" }) }); }
    catch (e) { alert("割り振れませんでした：" + e.message); const m2 = { ...(window.__kxActOwner || {}) }; if (prev) m2[k] = prev; else delete m2[k]; window.__kxActOwner = m2; renderHomeV2(); }
  }));
  // 割り振りの一覧を1回読む（読めたら描き直す）
  if (window.__kxActOwner === undefined) { window.__kxActOwner = {}; api("/api/kinxs/act-owner").then((r) => { window.__kxActOwner = r.map || {}; if (Object.keys(window.__kxActOwner).length) renderHomeV2(); }).catch(() => {}); }
  setTimeout(() => kh2LoadTasks(kxScope === "all" ? "all" : "").catch((e) => { const b0 = $("kh2Tasks"); if (b0) b0.innerHTML = `<div class="h2-tk-h"><b>タスク</b><span class="kx-note">読めませんでした：${esc(e.message)}</span></div>`; }), 0);
}

// ---------- 更新管理：今月・来月・再来月の会社カード、期の区切り、解約企業、更新表の窓 ----------
function kxRenewV2(itemsR) {
  const host = $("kxTable"); if (!host) return false;
  const ranks = window.__rnRanks || new Set();
  //   oVice だけの会社は、更新月を oVice の受注月の1年後にする（更新管理のAPIが決めた値）。しまってあっても契約中なら出す（2026-12-04）
  const rById = new Map(itemsR.map((x) => [x.id, x]));
  const all = (lsData && lsData.items) ? lsData.items.filter((x) => !x.archived || (rById.get(x.id) || {}).oviceOnly) : null;
  if (!all) { api(kxUsersUrl()).then((d) => { lsData = d; render(); }).catch(() => {}); host.innerHTML = '<div class="kx-empty">読み込み中…</div>'; return true; }
  const okIds = new Set(itemsR.map((x) => x.id));
  const items = all.filter((x) => okIds.has(x.id) && (!ranks.size || ranks.has(x.rank))).map((x) => { const r = rById.get(x.id); return r && r.oviceOnly ? { ...x, renew: r.renew } : x; });
  const ym0 = kxNowYm(); const months = [0, 1, 2].map((n) => kxYmAdd(ym0, n));
  const card = (x) => `<button type="button" class="v2-card" data-open="${esc(x.id)}">${kxLogoMini(x)}<span class="nm">${esc(x.name)}</span><span class="kx-note">担当：${esc(kxSurname(x.cs) || "未定")}${kxArTag(x)}${kxOvTag(x)}</span>${kxRankBadge(x.rank)}</button>`;   // oVice の会社は oVice のタグ（2026-12-04 田中さん）
  const past = items.filter((x) => x.renew && x.renew < ym0 && x.label !== "解約済み" && x.rank !== "F");
  let html = `<div class="v2-rn-bar"><span class="kx-note">ランク：</span>${["S", "A", "B", "C", "Z"].map((r) => `<button type="button" class="v2-rkb ${ranks.has(r) ? "on" : ""}" data-rk="${r}" style="--c:${KX_RC2[r]}" title="${r === "Z" ? "確度が未設定" : ""}">${kxRk(r)}</button>`).join("")}<button type="button" class="kx-btn kx-pri" data-rt-open style="margin-left:auto">更新表を見る</button></div>`;
  if (past.length) html += `<details class="v2-past"><summary>更新月を過ぎた会社（${past.length}社）</summary><div class="v2-cards">${past.sort((a, b) => a.renew.localeCompare(b.renew)).map(card).join("")}</div></details>`;
  months.forEach((ym, i) => {
    if (i > 0 && ym.slice(5) === "03") { const p = kxPeriodOf(ym); html += `<div class="v2-cut"><span>${p - 1}期 ここまで ／ ここから${p}期</span></div>`; }
    const list = items.filter((x) => kxRenewIn(x, ym) && x.label !== "解約済み" && x.rank !== "F");
    html += `<section class="v2-sec"><h2>${["今月更新", "来月更新", "再来月更新"][i]} <span class="kx-note">${kxYmLabel(ym)}・${list.length}社</span></h2><div class="v2-cards">${list.map(card).join("") || '<div class="kx-empty">ありません</div>'}</div></section>`;
  });
  const kai = items.filter((x) => x.label === "解約済み" || x.rank === "F").sort((a, b) => String(b.endOn || b.renew || "").localeCompare(String(a.endOn || a.renew || "")));
  const showAll = window.__rnKaiAll;
  html += `<section class="v2-sec"><h2>解約企業 <span class="kx-note">これまでの解約企業すべて・${kai.length}社</span></h2><div class="v2-cards">${(showAll ? kai : kai.slice(0, 12)).map((x) => `<button type="button" class="v2-card" data-open="${esc(x.id)}">${kxLogoMini(x)}<span class="nm">${esc(x.name)}</span><span class="kx-note">解約月：${esc(((x.endOn || x.renew || "").slice(0, 7)).replace("-", "年") + ((x.endOn || x.renew) ? "月" : "—"))}</span>${kxRankBadge("C")}</button>`).join("") || '<div class="kx-empty">ありません</div>'}</div>${kai.length > 12 ? `<button type="button" class="kx-btn" data-kai-all>${showAll ? "たたむ" : `すべて見る（${kai.length}社）`}</button>` : ""}</section>`;
  host.innerHTML = html;
  host.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.open)));
  host.querySelectorAll("[data-rk]").forEach((b) => b.addEventListener("click", () => { const s = window.__rnRanks = window.__rnRanks || new Set(); s.has(b.dataset.rk) ? s.delete(b.dataset.rk) : s.add(b.dataset.rk); render(); }));
  const ka = host.querySelector("[data-kai-all]"); if (ka) ka.addEventListener("click", () => { window.__rnKaiAll = !window.__rnKaiAll; render(); });
  host.querySelector("[data-rt-open]").addEventListener("click", () => kxRenewTableModal(all.filter((x) => kxIsAchiX(x))));
  return true;
}
function kxRenewTableModal(items) {
  document.querySelectorAll(".v2-pop-bg").forEach((x) => x.remove());
  let period = kxPeriodOf(kxNowYm()); const periods = kxPeriodsOf(items);
  const bg = document.createElement("div"); bg.className = "v2-pop-bg v2-main-only";
  const paint = () => {
    bg.innerHTML = `<div class="v2-pop wide" role="dialog" aria-label="DOC更新表"><div class="v2-pop-h"><b>DOC更新表</b><select class="kx-in" data-period style="max-width:140px">${periods.map((p) => `<option value="${p}" ${p === period ? "selected" : ""}>${p}期</option>`).join("")}</select><span class="kx-note">${kxPeriodLabel(period)}</span><button type="button" class="kx-btn" data-x style="margin-left:auto">×</button></div><div class="v2-pop-b">${kxRenewTableHtml(items, period, kxNowYm())}</div></div>`;
    bg.querySelector("[data-x]").addEventListener("click", () => bg.remove());
    bg.querySelector("[data-period]").addEventListener("change", (e) => { period = Number(e.target.value); paint(); });
    kxWireRenewTable(bg, items);
  };
  paint(); document.body.appendChild(bg);
  bg.addEventListener("click", (e) => { if (e.target === bg) bg.remove(); });
}

// ---------- フェーズ別：縦の表（行を押すと会社の一覧が開く）＋ 納品前・納品後の要アクション ----------
const KX_PH2 = [
  ["納品前（計上〜検収書回収）", [["計上予定", "FS", "リストに入った直後。キックオフMTGがまだ"], ["フォローMTG設定済", "FS", "キックオフMTG済み、フォローMTGの前"], ["検収書回収待ち", "CS", "検収書の回収待ち"]]],
  ["納品後（検収書回収後）", [["オンボーディング中", "CS", "掲載・活用ができていない"], ["掲載・活用開始", "CS", "掲載日から1か月以内"], ["利用中", "CS", "掲載日から1か月〜更新月の3か月前まで"], ["更新検討時期", "CS", "更新月の2か月前から"], ["解約予定", "CS", "解約の意向あり（確度C）"]]],
  ["解約済み", [["解約済み", "—", "契約が終了した企業（アラート対象外）"]]],
];
function kxBoardV2(items, track, d) {
  const host = $("bdCols"); if (!host) return false;
  const open = window.__bdOpen = window.__bdOpen || new Set();
  const groups = track === "SNS" ? [["SNS", (d.snsPhases || ["計上"]).map((l) => [l, "CS", ""])]] : KX_PH2;
  const actRows = track === "SNS" ? [] : items.flatMap((x) => (x.actions || []).map((a) => ({ x, a })));
  const panel = (g) => { const rs = actRows.filter((r) => r.a.group === g).sort((u, v) => (u.a.left ?? 0) - (v.a.left ?? 0)); const rules = g === "納品前" ? ["受注から2週間以内にキックオフ未実施", "検収書の回収予定月（空なら受注の翌月）の2週間前で未回収"] : ["次回アクション（施策）の期日まで1週間以内"];
    return `<div class="v2-alp"><div class="h"><b>${g}：要アクション</b><span class="v2-chip red">アラート ${new Set(rs.map((r) => r.x.id)).size}社</span></div><div class="kx-note">${rules.map((r) => `・${r}`).join("　")}</div><div class="v2-alp-list">${rs.map(({ x, a }) => `<div class="v2-tr al" data-open="${esc(x.id)}" role="button" tabindex="0"><span class="co">${esc(x.name)}</span><span class="al ${a.left < 0 ? "over" : ""}">${esc(a.detail)}</span><span>${esc(x.label)}</span><span>担当 ${esc(kxSurname(x.cs) || "未定")}</span><span>期限 ${esc((a.due || "").slice(5).replace("-", "/"))}</span></div>`).join("") || '<div class="kx-empty" style="padding:8px">ありません</div>'}</div></div>`; };
  let html = track === "SNS" ? "" : `<div class="v2-alps">${panel("納品前")}${panel("納品後")}</div>`;
  html += `<div class="v2-ph">`;
  for (const [gname, phs] of groups) {
    html += `<div class="v2-ph-g">${esc(gname)}</div>`;
    for (const [ph, ball, desc] of phs) {
      const list = items.filter((x) => (track === "SNS" ? x._ph : x.label) === ph);
      const al = list.filter((x) => (x.actions || []).length).length;
      const isOpen = open.has(ph);
      html += `<div class="v2-ph-r ${isOpen ? "open" : ""}" data-ph="${esc(ph)}" role="button" tabindex="0"><span class="nm">${esc(ph)}</span><span class="ball ${ball === "FS" ? "fs" : ball === "CS" ? "cs" : ""}">${esc(ball)}</span><span class="desc">${esc(desc)}</span><span class="al">${al ? `アラート ${al}` : ""}</span><span class="n">${list.length}<small>社</small></span><span class="chev">${isOpen ? "▲" : "▼"}</span></div>`;
      if (isOpen) html += `<div class="v2-ph-list"><div class="v2-tr h ph"><span>企業名</span><span>ランク</span><span>タグ</span><span>担当</span><span>NA日</span><span>更新月</span></div>${list.map((x) => `<div class="v2-tr ph" data-open="${esc(x.id)}" role="button" tabindex="0"><span class="co">${kxLogoMini(x)}${esc(x.name)}</span><span>${kxRankBadge(x.rank)}</span><span>${(x.prodLabels || []).map((l) => `<span class="v2-tag">${esc(l)}</span>`).join("")}</span><span>${esc(kxSurname(x.cs) || "未定")}</span><span>${x.naDue ? esc(x.naDue.slice(5).replace("-", "/")) : "—"}</span><span>${x.renew ? esc(x.renew.replace("-", "/")) : "—"}</span></div>`).join("") || '<div class="kx-empty" style="padding:8px">ありません</div>'}</div>`;
    }
  }
  html += `</div>`;
  host.innerHTML = html; host.classList.add("v2-board");
  host.querySelectorAll("[data-ph]").forEach((el) => el.addEventListener("click", () => { const p = el.dataset.ph; open.has(p) ? open.delete(p) : open.add(p); renderBoard(); }));
  host.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", (e) => { e.stopPropagation(); openDetail(el.dataset.open); }));
  host.querySelectorAll("[data-act-all]").forEach((b) => b.addEventListener("click", () => { const g = b.dataset.actAll; kxCoListPopup(`${g}：要アクション`, [...new Map(actRows.filter((r) => r.a.group === g).map((r) => [r.x.id, r.x])).values()]); }));
  const st = $("bdSt"); if (st) st.textContent = `全${items.length}社`;
  kxFitBoard();   // 画面の高さに合わせる（前は描いたあとに呼ばれず、ページ全体がスクロールしていた）
  return true;
}

// ---------- 年間施策・傾向分析（第3弾・第4弾で作る。年間カレンダーだけ先に出す）----------
const KX_PLAN_CAL = [["1月", "ウェビナー", "ロー"], ["2月", "お役立ち情報メール（＋1月ウェビナーのアーカイブ）", "テック"], ["3月", "レイヤー別メール①（AIを活用した採用計画）", "テック"], ["4月", "お手紙（ポニー）入社おめでとう／年度初めのご挨拶 ＋ 電話フォロー", "テック＋ロー"], ["5月", "お役立ち情報メール", "テック"], ["6月", "ウェビナー", "ロー"], ["7月", "レイヤー別メール②（他社事例）＋2か月連続0件企業へ電話", "テック＋ロー"], ["8月", "暑中見舞い", "ロー"], ["9月", "お役立ち情報メール", "テック"], ["10月", "レイヤー別メール③（選考中・フォロー中の活用）", "テック"], ["11月", "お手紙（ポニー）＋1月ウェビナー告知 ＋ 電話フォロー", "テック＋ロー"], ["12月", "年賀状送付", "ロー"]];
let kt = { period: null, axis: "industry", data: null, busy: false };
async function renderTrendV2() {
  const box = $("vTrendBody"); if (!box) return;
  if (!kt.data) {
    box.innerHTML = kxSkel();
    try { kt.data = await api(`/api/kinxs/trend${kt.period ? `?period=${kt.period}` : ""}`); kt.period = kt.data.period; } catch (e) { box.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; return; }
  }
  const d = kt.data; const curP = kxPeriodOf(kxNowYm());
  const arr = d.axes[kt.axis] || [];
  const maxWon = Math.max(1, ...arr.map((o) => o.won));
  const bars = (title, val, max, color, unit, fmt) => `<div class="v2-tc"><h3>${title}</h3>${arr.map((o) => { const v = val(o); return `<div class="v2-hb"><span class="k" title="${esc(o.k)}">${esc(o.k)}</span><span class="b"><i style="width:${v == null ? 0 : Math.max(2, Math.round((v / max) * 100))}%;background:${color}"></i></span><span class="v">${v == null ? "—" : `${v}${unit}`}<small>${fmt ? fmt(o) : ""}</small></span></div>`; }).join("") || '<div class="kx-empty">ありません</div>'}</div>`;
  box.innerHTML = `
    <div class="v2-month"><div class="kx-seg">${[[String(curP), `${curP}期`], [String(curP - 1), `${curP - 1}期`], ["all", "全期間"]].map(([v, l]) => `<button type="button" class="${String(kt.period) === v ? "on" : ""}" data-tp="${v}">${l}</button>`).join("")}</div>
      <div class="kx-seg">${[["industry", "業界"], ["region", "地域"], ["size", "企業規模（社員数）"]].map(([v, l]) => `<button type="button" class="${kt.axis === v ? "on" : ""}" data-ta="${v}">${l}</button>`).join("")}</div>
      <span class="kx-note">${d.period === "all" ? "全期間" : `${d.period}期（${Number(d.period) + 1999}年3月〜${Number(d.period) + 2000}年2月）`}・DOC ${d.n}社</span></div>
    <div class="v2-kpis">${[["受注社数", `${d.total.won}社`, "この期間に受注"], ["更新月が来た会社", `${d.total.due}社`, "今日までに更新月が来た"], ["更新率", d.total.renewRate == null ? "—" : `${d.total.renewRate}%`, "続けた／更新月が来た"], ["解約率", d.total.churnRate == null ? "—" : `${d.total.churnRate}%`, "解約した／更新月が来た"]].map(([l, v, s0], i) => `<div class="v2-kpi ${i === 0 ? "strong" : ""}"><span class="l">${l}</span><span class="v" style="font-size:26px">${v}</span><span class="d">${s0}</span></div>`).join("")}</div>
    <section class="v2-sec" style="margin-top:14px"><h2>傾向サマリ <span class="kx-src">自動（数字から作成）</span>${d.summary ? `<span class="kx-note">${esc(new Date(d.summary.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}</span>` : ""}<button type="button" class="hp-b" data-tsum style="margin-left:auto">${d.summary ? "作り直す" : "作る"}</button></h2>
      <div class="v2-story">${d.summary ? esc(d.summary.text) : "まだ作っていません。「作る」を押すと、下の数字から3〜4文のまとめを作ります。"}</div></section>
    <section class="v2-sec"><h2>${{ industry: "業界", region: "地域", size: "企業規模（社員数）" }[kt.axis]}ごと</h2><div class="v2-tcs">
      ${bars("受注社数", (o) => o.won, maxWon, "#1D9E75", "社")}
      ${bars("更新率", (o) => o.renewRate, 100, "#3F72C9", "%", (o) => (o.due ? `（${o.renewed}/${o.due}）` : ""))}
      ${bars("解約率", (o) => o.churnRate, 100, "#C43D3D", "%", (o) => (o.due ? `（${o.churned}/${o.due}）` : ""))}
    </div>${kt.axis === "industry" && d.sfMissing ? `<div class="kx-note">SFの取引先に業種が入っていない会社が ${d.sfMissing}社あります（「（SFに業種なし）」にまとめています）。</div>` : ""}<div class="kx-note">更新率・解約率は、その期間に更新月が来た（今日まで）会社で数えます。解約＝フェーズが解約済みか確度F。</div></section>`;
  box.querySelectorAll("[data-tp]").forEach((b) => b.addEventListener("click", () => { kt.period = b.dataset.tp; kt.data = null; renderTrendV2(); }));
  box.querySelectorAll("[data-ta]").forEach((b) => b.addEventListener("click", () => { kt.axis = b.dataset.ta; renderTrendV2(); }));
  box.querySelector("[data-tsum]").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "作っています…";
    try { const r = await api("/api/kinxs/trend/summary", { method: "POST", body: JSON.stringify({ period: kt.period }) }); kt.data.summary = r.summary; renderTrendV2(); } catch (er) { alert(er.message); b.disabled = false; b.textContent = "作る"; }
  });
}

// 起動（UI刷新の画面）
if (VIEW === "home") loadHomeV2();

// ---------- 企業詳細：請求・納品（掲載日・キックオフ実施日・検収書・請求書）。フェーズと要アクションの判定に使う（UI刷新 第1弾）----------
function kxOpsSection(x) {
  const v = (s) => esc(s || "");
  const sel = (k, opts, cur) => `<select class="kx-in" data-ops="${k}">${opts.map(([val, lab]) => `<option value="${val}" ${String(cur) === String(val) ? "selected" : ""}>${lab}</option>`).join("")}</select>`;
  return `<section class="kx-sec v2-ops" data-ops-box="${esc(x.id)}"><div class="lb" style="display:flex;align-items:center;gap:8px">請求・納品<span class="kx-note">フェーズ（納品前・納品後）と要アクションの判定に使います</span><button type="button" class="kx-btn kx-pri" data-ops-save style="margin-left:auto">保存</button></div>
    <div class="v2-ops-g">
      <label>キックオフ実施日<input type="date" class="kx-in" data-ops="kickoff_on" value="${v(x.kickoffManual ? x.kickoffOn : "")}" /><small>${x.kickoffOn && !x.kickoffManual ? `CS連携から：${v(x.kickoffOn)}` : "空ならCS連携の回収MTGの日"}</small></label>
      <label>検収書の回収予定月<input type="month" class="kx-in" data-ops="kenshu_month" value="${v(x.kenshuMonth)}" /><small>この月の2週間前で未回収ならアラート（空なら受注の翌月とみなす）</small></label>
      <label>検収書の回収日<input type="date" class="kx-in" data-ops="kenshu_on" value="${v(x.kenshuOn)}" /><small>${v(x.kenshu || "")}${x.kenshuOn ? "" : "（入れると納品後になります）"}</small></label>
      <label>掲載日<input type="date" class="kx-in" data-ops="published_on" value="${v(x.publishedOn)}" /><small>掲載日から1か月は「掲載・活用開始」</small></label>
      <label>請求書の発行${sel("invoice_need", [["", "未定"], ["true", "必要"], ["false", "不要"]], x.invoiceNeed == null ? "" : String(x.invoiceNeed))}</label>
      <label>請求書の状態${sel("invoice_state", [["", "—"], ["未発行", "未発行"], ["発行済み", "発行済み"]], x.invoiceState || "")}</label>
      <label>請求予定日<input type="date" class="kx-in" data-ops="invoice_date" value="${v(x.invoiceDate)}" /></label>
      <label>請求書の着日指定${`<select class="kx-in" data-ops-info="invoice_arrival">${[["", "未確認"], ["必要", "必要"], ["不要", "不要"]].map(([val, lab]) => `<option value="${val}" ${(x.invoiceArrival || "") === val ? "selected" : ""}>${lab}</option>`).join("")}</select>`}<small>先方が「この日までに届けて」と決めているか（2026-11-27）</small></label>
      <label>着日指定のメモ<input type="text" class="kx-in" data-ops-info="invoice_arrival_memo" maxlength="200" placeholder="例：毎月25日必着・郵送のみ" value="${v(x.invoiceArrivalMemo)}" /></label>
      <label>納品メール<span class="kx-note" style="display:block;padding:6px 0">${v(x.mail || "—")}</span></label>
    </div><span class="kx-note" data-ops-st></span></section>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest && e.target.closest("[data-ops-save]"); if (!b) return;
  const box = b.closest("[data-ops-box]"); if (!box) return;
  const body = {};
  box.querySelectorAll("[data-ops]").forEach((el) => { const k = el.dataset.ops; let val = el.value; if (k === "invoice_need") val = val === "" ? null : val === "true"; body[k] = val; });
  //   請求書の着日指定（info に入れる）
  const inf = {}; box.querySelectorAll("[data-ops-info]").forEach((el) => { inf[el.dataset.opsInfo] = el.value; }); if (Object.keys(inf).length) body.info = inf;
  const st = box.querySelector("[data-ops-st]"); if (st) st.textContent = "保存しています…"; b.disabled = true;
  try { await api(`/api/kinxs/accounts/${encodeURIComponent(box.dataset.opsBox)}`, { method: "PUT", body: JSON.stringify(body) }); if (st) st.textContent = "保存しました（フェーズは読み直すと変わります）"; lsData = null; bdData && (bdData = null); }
  catch (er) { if (st) st.textContent = er.message; }
  finally { b.disabled = false; }
});

// ---------- 議事録タブ：これまでのサマリ（UI刷新 第2弾）----------
function kxSummarySection(x) {
  const sm = x.mtgSummary;
  const head = `<div class="lb" style="display:flex;align-items:center;gap:8px">これまでのサマリ<span class="kx-src">自動（議事録から作成）</span>${sm ? `<span class="kx-note">最終更新 ${esc(new Date(sm.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}</span>` : ""}<button type="button" class="hp-b" data-sum-make="${esc(x.id)}" style="margin-left:auto">${sm ? "議事録から作り直す" : "議事録から作る"}</button></div>`;
  if (!sm) return `<section class="kx-sec v2-sum">${head}<div class="kx-note">まだ作っていません。議事録が入った会社は、1時間ごとに自動で作ります（すぐ見たいときは「議事録から作る」）。</div><span class="kx-note" data-sum-st></span></section>`;
  const st = (s) => (s === "済" ? "done" : s === "次" ? "next" : "plan");
  const d = (v) => (v ? v.slice(5).replace("-", "/") : "");
  const n = sm.next || {};
  return `<section class="kx-sec v2-sum">${head}
    <div class="v2-sum-h">全体のスケジュール</div>
    <div class="v2-tl">${(sm.schedule || []).map((s0) => `<div class="v2-tl-i ${st(s0.state)}"><span class="dot"></span><b>${esc(s0.name)}</b><small>${esc(d(s0.date) || "—")}</small><em>${esc(s0.state)}</em></div>`).join("")}</div>
    <div class="v2-sum-g">
      <div><div class="v2-sum-h">前回の宿題</div>${(sm.homework || []).length ? `<div class="v2-hw">${sm.homework.map((h) => `<div class="r"><span class="who ${h.who === "当社" ? "ours" : ""}">${esc(h.who)}</span><span class="t">${esc(h.task)}</span><span class="kx-note">${esc(d(h.due))}</span><span class="s s-${esc(h.state)}">${esc(h.state)}</span></div>`).join("")}</div>` : '<div class="kx-note">ありません</div>'}</div>
      <div><div class="v2-sum-h">次のMTG・次のアクション</div>${n.title || n.date ? `<div class="v2-next"><b>${esc(n.title || "次のMTG")}</b><div class="kx-note">日時：${esc(n.date ? `${n.date.replace(/-/g, "/")}${n.time ? ` ${n.time}` : ""}` : "未定")}${n.place ? `／${esc(n.place)}` : ""}${n.purpose ? `／目的：${esc(n.purpose)}` : ""}</div>${(n.talk || []).length ? `<ul>${n.talk.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}<div class="kx-note">ステータスタブの次回アクションと同じ内容です</div></div>` : '<div class="kx-note">議事録にありません</div>'}</div>
    </div>
    <div class="v2-sum-h">これまでの経緯</div><div class="v2-story">${esc(sm.story || "—")}</div>
    <span class="kx-note" data-sum-st></span></section>`;
}
// ---------- ステータスタブ：次回アクション（詳しく）----------
function kxNextActSection(x) {
  const nd = x.naDetail || {}; const sm = x.mtgSummary || {}; const n = sm.next || {};
  const agenda = Array.isArray(nd.agenda) ? nd.agenda : [];
  const hw = Array.isArray(nd.homework) ? nd.homework : (sm.homework || []).filter((h) => h.state !== "完了");
  const when = x.naAt ? new Date(x.naAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" }) : (x.naDue ? x.naDue.replace(/-/g, "/") : "未定");
  const alertTxt = x.naDue ? (() => { const l = Math.round((Date.parse(String(x.naDue).slice(0, 10) + "T00:00:00Z") - Date.parse(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) + "T00:00:00Z")) / 86400000); return l < 0 ? `<span class="v2-miss">${-l}日過ぎ</span>` : l <= 7 ? `<span class="v2-miss">あと${l}日（アラート）</span>` : `<span class="kx-note">あと${l}日（期限の1週間前にアラート）</span>`; })() : "";
  return `<section class="kx-sec v2-na" data-na-box="${esc(x.id)}"><div class="lb" style="display:flex;align-items:center;gap:8px">次回アクション<span class="kx-src">${nd.manual ? "手で直した" : nd.auto ? "自動（議事録から）" : "—"}</span>${alertTxt}<button type="button" class="hp-b" data-na-done style="margin-left:auto" title="この次回アクションを終えて、空にします">✓ 済みにする</button><button type="button" class="kx-btn kx-pri" data-na-save>保存</button></div>
    <div class="v2-na-g">
      <label>種別・タイトル<input class="kx-in" data-nad="title" value="${esc(nd.title || x.na || n.title || "")}" placeholder="例：運用開始前の最終確認ミーティング" /></label>
      <label>日時<input class="kx-in" type="datetime-local" data-na-at value="${esc(x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(0, 16) : (x.naDue ? `${x.naDue}T10:00` : ""))}" /></label>
      <label>場所<input class="kx-in" data-nad="place" value="${esc(nd.place || n.place || "")}" placeholder="オンライン など" /></label>
      <label>参加者<input class="kx-in" data-nad="participants" value="${esc(nd.participants || "")}" placeholder="先方：○○様／当社：○○" /></label>
      <label style="grid-column:1/-1">目的<input class="kx-in" data-nad="purpose" value="${esc(nd.purpose || n.purpose || "")}" /></label>
    </div>
    <div class="v2-sum-h">当日に確認すること</div>
    <div data-na-agenda>${(agenda.length ? agenda : (n.talk || []).map((t) => ({ t, done: false }))).map((a) => `<label class="v2-ag"><input type="checkbox" ${a.done ? "checked" : ""} /><input class="kx-in" value="${esc(a.t)}" /></label>`).join("")}<label class="v2-ag"><input type="checkbox" /><input class="kx-in" placeholder="＋ 確認することを足す" /></label></div>
    <div class="v2-sum-h">前回の宿題（この日までに）</div>
    <div data-na-hw>${hw.map((h) => `<div class="v2-hw-ed"><select class="kx-in" data-k="who"><option ${h.who !== "当社" ? "selected" : ""}>先方</option><option ${h.who === "当社" ? "selected" : ""}>当社</option></select><input class="kx-in" data-k="task" value="${esc(h.task)}" /><input type="date" class="kx-in" data-k="due" value="${esc(h.due || "")}" /><select class="kx-in" data-k="state">${["未完了", "確認中", "完了"].map((s0) => `<option ${h.state === s0 ? "selected" : ""}>${s0}</option>`).join("")}</select></div>`).join("")}<div class="v2-hw-ed"><select class="kx-in" data-k="who"><option>先方</option><option>当社</option></select><input class="kx-in" data-k="task" placeholder="＋ 宿題を足す" /><input type="date" class="kx-in" data-k="due" /><select class="kx-in" data-k="state"><option>未完了</option><option>確認中</option><option>完了</option></select></div></div>
    ${nd.source ? `<div class="kx-note">元になった議事録を開く → 議事録タブ</div>` : ""}
    <div class="kx-note">日時・期限（NA日）は、下の「次回アクション」の欄で直せます。<span data-na-st></span></div></section>`;
}
document.addEventListener("click", async (e) => {
  const mk = e.target.closest && e.target.closest("[data-sum-make]");
  if (mk) {
    const box = mk.closest(".v2-sum"); const st = box && box.querySelector("[data-sum-st]"); if (st) st.textContent = "議事録を読んでいます…（30秒ほど）"; mk.disabled = true;
    try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(mk.dataset.sumMake)}/summary`, { method: "POST" }); if (!r.ok) throw new Error(r.reason || "作れませんでした"); lsData = null; const bg0 = mk.closest(".kx-drawer-bg"); openDetail(mk.dataset.sumMake, { bg: bg0, tab: "tl", msg: "まとめを作りました" }); }
    catch (er) { if (st) st.textContent = er.message; mk.disabled = false; }
    return;
  }
  const nd0 = e.target.closest && e.target.closest("[data-na-done]");
  if (nd0) {
    const box = nd0.closest("[data-na-box]"); if (!confirm("この次回アクションを済みにしますか？（次回アクションが空になり、要アクションから外れます）")) return;
    nd0.disabled = true;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(box.dataset.naBox)}`, { method: "PUT", body: JSON.stringify({ na_text: "", na_at: "" }) }); lsData = null;
      const bgEl = box.closest(".kx-drawer-bg"); if (bgEl) openDetail(box.dataset.naBox, { bg: bgEl }); }
    catch (er) { alert(er.message); nd0.disabled = false; }
    return;
  }
  const sv = e.target.closest && e.target.closest("[data-na-save]");
  if (sv) {
    const box = sv.closest("[data-na-box]"); const st = box.querySelector("[data-na-st]");
    const body = { title: box.querySelector('[data-nad="title"]').value, place: box.querySelector('[data-nad="place"]').value, participants: box.querySelector('[data-nad="participants"]').value, purpose: box.querySelector('[data-nad="purpose"]').value,
      agenda: [...box.querySelectorAll("[data-na-agenda] .v2-ag")].map((l) => ({ done: l.querySelector("input[type=checkbox]").checked, t: l.querySelector("input.kx-in").value.trim() })).filter((a) => a.t),
      homework: [...box.querySelectorAll("[data-na-hw] .v2-hw-ed")].map((r) => ({ who: r.querySelector('[data-k="who"]').value, task: r.querySelector('[data-k="task"]').value.trim(), due: r.querySelector('[data-k="due"]').value, state: r.querySelector('[data-k="state"]').value })).filter((h) => h.task) };
    if (st) st.textContent = "　保存しています…"; sv.disabled = true;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(box.dataset.naBox)}/na-detail`, { method: "PUT", body: JSON.stringify(body) });
      // 日時・タイトルは次回アクションそのもの（要アクション・アラートの期限）にも入れる（2026-11-10 田中さん：手で直せるように）
      const atEl = box.querySelector("[data-na-at]"); const at = atEl ? atEl.value : "";
      await api(`/api/kinxs/accounts/${encodeURIComponent(box.dataset.naBox)}`, { method: "PUT", body: JSON.stringify({ na_text: body.title, na_at: at }) });
      if (st) st.textContent = "　保存しました"; lsData = null;
      const bgEl = box.closest(".kx-drawer-bg"); if (bgEl) openDetail(box.dataset.naBox, { bg: bgEl }); }
    catch (er) { if (st) st.textContent = "　" + er.message; }
    finally { sv.disabled = false; }
  }
});


// ===================== UI刷新 第3弾：年間施策・電話フォロー（2026-11-04）=====================
let kp = { ym: kxNowYm(), data: null, sel: "", chk: new Set(), timer: null };
async function kpLoad(quiet) {
  try { kp.data = await api(`/api/kinxs/plan?ym=${kp.ym}`); } catch (e) { if (!quiet) { const b = $("vPlanBody"); if (b) b.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; } return; }
  renderPlanV2();
}
function kpCsv(name, header, rows) {
  const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const blob = new Blob(["\ufeff" + [header, ...rows].map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" });
  // 画面に置いてから押す（置かずに押すと、ファイル名が付かずに「download」になるブラウザがあるため）
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.style.display = "none"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
// 施策ごとのステータス（お手紙だけ「未対応・送付待ち・送付済み・架電済み（不在）・対応完了」）（2026-11-12 久野さんの要望）
function kxMeSt(me) { return (me.statuses || ["未対応", "架電済み（不在）", "対応中", "完了", "対象外"]).filter((s) => s !== "対象外"); }
function kxMeStCls(me, s) { if (s === "未対応") return 0; if (s === "完了" || s === "対応完了") return 3; if (s === "架電済み（不在）") return 1; return 2; }
async function kpSave(mkey, ym, body) {
  const r = await api("/api/kinxs/actions", { method: "PUT", body: JSON.stringify({ mkey, ym, ...body }) });
  if (body.status === "完了" || body.status === "対応完了") kxDoneToast(`${body.status}にしました`); else if (body.status === "送付済み") kxDoneToast("送付済みにしました");
  return r;
}
// 施策の対象会社を窓で出して、その場で状態・結果・メモ・NA日を直す
function kpActPopup(me, ym, onlyStatus, after) {
  document.querySelectorAll(".v2-pop-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "v2-pop-bg";
  const ST = me.statuses || (kp.data && kp.data.statuses) || ["未対応", "架電済み（不在）", "対応中", "完了", "対象外"];
  const rows = me.rows.filter((r) => !onlyStatus || r.status === onlyStatus);
  bg.innerHTML = `<div class="v2-pop wide"><div class="v2-pop-h"><b>${esc(me.name)}</b><span class="kx-note">${esc(me.when)}・${rows.length}社${onlyStatus ? `（${esc(onlyStatus)}）` : ""}</span><button type="button" class="kx-btn" data-x style="margin-left:auto">閉じる</button></div>
    <div class="v2-pop-b"><div class="v2-act h ${me.call ? "call" : ""}"><span>企業名</span><span>担当</span><span>ステータス</span>${me.call ? "<span>架電</span><span>結果</span>" : ""}<span>メモ・次のアクション</span><span>NA日</span></div>
    ${rows.map((r) => `<div class="v2-act ${me.call ? "call" : ""}" data-id="${esc(r.id)}"><span class="co" data-open="${esc(r.id)}" role="button" tabindex="0">${kxLogoMini(r)}${esc(r.name)}</span><span>${esc(kxSurname(r.cs) || "未定")}</span>
      <select class="kx-in" data-f="status">${ST.map((s) => `<option ${s === r.status ? "selected" : ""}>${s}</option>`).join("")}</select>
      ${me.call ? `<span class="calls"><b>${r.calls}</b>回 <button type="button" class="hp-b" data-call>＋架電</button><small>${esc(r.lastCall ? r.lastCall.slice(5).replace("-", "/") : "")}</small></span><select class="kx-in" data-f="result">${["", "良好", "普通", "懸念あり", "未接続"].map((s) => `<option value="${s}" ${s === r.result ? "selected" : ""}>${s || "—"}</option>`).join("")}</select>` : ""}
      <input class="kx-in" data-f="memo" value="${esc(r.memo)}" placeholder="メモ・次のアクション" /><input type="date" class="kx-in" data-f="na_date" value="${esc(r.naDate)}" /></div>`).join("") || '<div class="kx-empty">ありません</div>'}
    <div class="kx-note" style="margin-top:6px">変えるとすぐ保存します。${me.call ? "電話の結果・メモは、企業詳細の議事録タブ（電話・メールなどの記録）にも残ります。" : ""}</div></div></div>`;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); if (after) after(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.open)));
  bg.querySelectorAll(".v2-act[data-id]").forEach((row) => {
    const id = row.dataset.id; const r = me.rows.find((x) => x.id === id);
    row.querySelectorAll("[data-f]").forEach((el) => el.addEventListener("change", async () => {
      try { await kpSave(me.key, ym, { account_id: id, [el.dataset.f]: el.value }); r[el.dataset.f === "na_date" ? "naDate" : el.dataset.f] = el.value; el.style.borderColor = "#1D9E75"; } catch (e) { el.style.borderColor = "#C43D3D"; alert(e.message); }
    }));
    const cb = row.querySelector("[data-call]"); if (cb) cb.addEventListener("click", async () => {
      const stEl = row.querySelector('[data-f="status"]'); const st0 = stEl.value === "未対応" ? "架電済み（不在）" : stEl.value;
      try { await kpSave(me.key, ym, { account_id: id, call: true, status: st0 }); r.calls++; r.status = st0; stEl.value = st0; row.querySelector(".calls b").textContent = r.calls; } catch (e) { alert(e.message); }
    });
  });
}
function kpCard(me) {
  const pct = me.total ? Math.round((me.done / me.total) * 100) : 0;
  return `<div class="v2-mc" data-mk="${esc(me.key)}"><div class="t"><b>${esc(me.name)}</b><span class="v2-tag">${esc(me.when)}</span><span class="kx-note">${esc(me.ch)}</span></div>
    <button type="button" class="lnk" data-mk-all="${esc(me.key)}">対象 ${me.rows.length}社 ›</button>
    <div class="big">完了 <b>${me.done}</b> / ${me.total}社 <span class="pct">${pct}%</span></div><div class="bar"><i style="width:${pct}%"></i></div>
    <div class="sts">${kxMeSt(me).filter((s) => me.call || me.key === "letter" || s !== "架電済み（不在）").map((s) => `<button type="button" data-mk-st="${esc(me.key)}|${esc(s)}" class="st-${kxMeStCls(me, s)}">${esc(s)} <b>${me.counts[s] || 0}</b></button>`).join("")}</div></div>`;
}
function renderPlanV2() {
  const box = $("vPlanBody"); if (!box) return;
  if (!kp.data) { box.innerHTML = kxSkel(); kpLoad(); return; }
  const d = kp.data; const cm = Number(kp.ym.slice(5));
  kp.tab = kp.tab || "send";
  const tech = d.measures.filter((x) => x.kind === "tech"), low = d.measures.filter((x) => x.kind === "low");
  const calls = d.measures.filter((x) => x.call); const cTot = calls.reduce((a, x) => a + x.total, 0), cDone = calls.reduce((a, x) => a + x.done, 0);
  const all = d.measures.reduce((a, x) => ({ t: a.t + x.total, d: a.d + x.done }), { t: 0, d: 0 });
  const pct = (dn, t) => (t ? Math.round((dn / t) * 100) : 0);
  const sum = (list) => list.reduce((a, x) => ({ t: a.t + x.total, d: a.d + x.done }), { t: 0, d: 0 });
  const ts = sum(tech), ls = sum(low);
  const CH = { メール: "✉", 郵送: "📮", 電話: "☎", 打ち合わせ: "👥", ウェビナー: "🖥" };
  // 施策の行（対象がある施策を上に。対象0件はたたんでまとめる）
  const row = (me) => { const p0 = pct(me.done, me.total); return `<div class="p3-m${me.rows.length ? "" : " empty"}"><button type="button" class="p3-mh" data-mk-all="${esc(me.key)}"><span class="ch">${CH[me.ch] || "•"}</span><span class="nm">${esc(me.name)}</span><span class="tg">${esc(me.when)}</span></button>
      <div class="p3-mb"><span class="bar" data-grow><i style="width:${p0}%"></i></span><b>${me.done}</b><small>/ ${me.total}社</small><em>${p0}%</em></div>
      <div class="p3-ms">${kxMeSt(me).filter((s) => (me.counts[s] || 0) > 0).map((s) => `<button type="button" class="s s${kxMeStCls(me, s)}" data-mk-st="${esc(me.key)}|${esc(s)}">${esc(s)} ${me.counts[s]}</button>`).join("") || '<span class="none">対象なし</span>'}</div></div>`; };
  const col = (list, label, cls, s0, extra) => { const act = list.filter((x) => x.rows.length), emp = list.filter((x) => !x.rows.length);
    return `<section class="p3-col ${cls}"><div class="p3-ch"><span class="dot"></span><b>${label}</b><span class="sm">完了 <b>${s0.d}</b> / ${s0.t}社</span><span class="ring" style="--p:${pct(s0.d, s0.t)}"><i>${pct(s0.d, s0.t)}%</i></span></div>${extra || ""}
      <div class="p3-list">${act.map(row).join("") || '<div class="kx-empty">今月、対象のある施策はありません</div>'}${emp.length ? `<details class="p3-emp"><summary>対象のない施策（${emp.length}）</summary>${emp.map(row).join("")}</details>` : ""}</div></section>`; };
  const band = `<a class="p3-live" href="/kinxs?p=call"><span class="lv">実施中</span><span class="nm">電話フォロー（今月）</span><b>${cDone}</b><small>/ ${cTot}社</small><span class="go">進捗表 ›</span></a>`;
  const selMe = d.measures.find((x) => x.key === kp.sel) || null;
  const tabBody = kp.tab === "prep"
    ? `<div data-prep>${(d.prep || []).map((p0) => `<label class="v2-ag"><input type="checkbox" ${p0.done ? "checked" : ""} /><input class="kx-in" value="${esc(p0.t)}" /></label>`).join("")}<label class="v2-ag"><input type="checkbox" /><input class="kx-in" placeholder="＋ 準備することを足す（例：1月ウェビナーのテーマを決める）" /></label></div><button type="button" class="kx-btn kx-pri" data-prep-save style="margin-top:8px">準備を保存</button>`
    : kp.tab === "acc"
      ? `<div class="kx-note">レイヤー（A：5件以上／B：0〜4件）と0件の判定に使います</div>
        <div class="kx-bv" data-bv><div class="kx-note">アクセス分析ダッシュボードから読み込んでいます…</div></div>
        <div class="kx-note" style="margin-top:10px">手で入れるとき（CSV）</div><textarea class="kx-in" data-acc rows="8" placeholder="会社名,月（2026-10）,アクセス数　を1行ずつ（CSVを貼り付け）" style="width:100%;margin-top:6px"></textarea><button type="button" class="kx-btn kx-pri" data-acc-save style="margin-top:8px">取り込む</button><span class="kx-note" data-acc-st></span>`
      : `<div class="kx-note">① 施策を選ぶ</div><div class="v2-pick">${d.measures.filter((x) => x.rows.length).map((x) => `<button type="button" class="${kp.sel === x.key ? "on" : ""}" data-pick="${esc(x.key)}"><b>${esc(x.name)}</b><small>${esc(x.kind === "tech" ? "テック" : "ロー")}・${esc(x.ch)}・対象${x.rows.length}社</small></button>`).join("") || '<span class="kx-note">今月、対象のある施策はありません</span>'}</div>${selMe ? kpTargetsHtml(selMe) : ""}`;
  box.innerHTML = `<div class="p3">
    <div class="p3-top">
      <div class="p3-hero"><span class="l">${kxYmLabel(kp.ym)}の施策</span><span class="v" data-cu="${all.d}">${all.d}<small>/ ${all.t}社 完了</small></span><span class="bar" data-grow><i style="width:${pct(all.d, all.t)}%"></i></span><span class="sub">テック ${ts.d}/${ts.t}・ロー ${ls.d}/${ls.t}・30秒ごとに新しくします</span></div>
      <div class="p3-cal">${KX_PLAN_CAL.map(([m, n, t]) => { const mn = Number(m.replace("月", "")); const P0 = cm >= 3 ? Number(kp.ym.slice(0, 4)) : Number(kp.ym.slice(0, 4)) - 1; const ymX = `${mn >= 3 ? P0 : P0 + 1}-${String(mn).padStart(2, "0")}`; return `<button type="button" class="p3-mo ${mn === cm ? "on" : ""}" data-goym="${ymX}" title="${esc(n)}"><b>${m}</b><span class="dots">${/テック/.test(t) ? '<i class="t"></i>' : ""}${/ロー/.test(t) ? '<i class="l"></i>' : ""}</span><small>${esc(n.replace(/（.*?）/g, "").slice(0, 12))}</small></button>`; }).join("")}</div>
    </div>
    <div class="p3-main">
      ${col(tech, "テックタッチ", "tech", ts, "")}
      ${col(low, "ロータッチ", "low", ls, band)}
      <section class="p3-side"><div class="p3-tabs">${[["send", "一斉配信"], ["prep", "来月の準備"], ["acc", "アクセス数"]].map(([k2, l]) => `<button type="button" class="${kp.tab === k2 ? "on" : ""}" data-ptab="${k2}">${l}</button>`).join("")}</div><div class="p3-tb">${tabBody}</div></section>
    </div></div>`;
  // ヘッダーの月の切りかえは出さない（月は上の3月〜2月の帯で選ぶ）（2026-11-13 田中さん「年間施策の月の切りかえもいらない」）
  { const hm0 = $("kxHeadMonth"); if (hm0) { hm0.hidden = true; hm0.innerHTML = ""; } }
  box.querySelectorAll("[data-goym]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.goym === kp.ym) return; kp.ym = b.dataset.goym; kp.data = null; kp.sel = ""; kp.chk.clear(); renderPlanV2(); }));
  box.querySelectorAll("[data-ptab]").forEach((b) => b.addEventListener("click", () => { kp.tab = b.dataset.ptab; renderPlanV2(); }));
  box.querySelectorAll("[data-mk-all]").forEach((b) => b.addEventListener("click", () => { const me = d.measures.find((x) => x.key === b.dataset.mkAll); kpActPopup(me, kp.ym, "", () => kpLoad(true)); }));
  box.querySelectorAll("[data-mk-st]").forEach((b) => b.addEventListener("click", () => { const [k2, s] = b.dataset.mkSt.split("|"); const me = d.measures.find((x) => x.key === k2); kpActPopup(me, kp.ym, s, () => kpLoad(true)); }));
  const ps = box.querySelector("[data-prep-save]"); if (ps) ps.addEventListener("click", async () => {
    const items = [...box.querySelectorAll("[data-prep] .v2-ag")].map((l) => ({ done: l.querySelector("input[type=checkbox]").checked, t: l.querySelector("input.kx-in").value.trim() })).filter((x) => x.t);
    try { await api("/api/kinxs/plan/prep", { method: "PUT", body: JSON.stringify({ ym: kp.ym, items }) }); kxDoneToast("準備を保存しました"); kpLoad(true); } catch (e) { alert(e.message); }
  });
  box.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => { kp.sel = kp.sel === b.dataset.pick ? "" : b.dataset.pick; kp.chk.clear(); renderPlanV2(); }));
  if (selMe && kp.tab === "send") kpWireTargets(box, selMe);
  // アクセス分析ダッシュボード（GA4）から自動で入れる（2026-11-22 田中さん「全部 kinXs のアクセス数に」）。毎朝6時に kinbot が入れ直す。ここではいつでも入れ直せる
  const bv = box.querySelector("[data-bv]"); if (bv) bvDraw(bv);
  const as = box.querySelector("[data-acc-save]"); if (as) as.addEventListener("click", async () => {
    const rows = box.querySelector("[data-acc]").value.split(/\r?\n/).map((l) => l.split(/[,\t]/).map((c) => c.trim().replace(/^"|"$/g, ""))).filter((c) => c.length >= 3 && /\d/.test(c[2])).map((c) => ({ name: c[0], ym: c[1], count: c[2] }));
    const st = box.querySelector("[data-acc-st]");
    try { const r = await api("/api/kinxs/access", { method: "POST", body: JSON.stringify({ rows }) }); st.textContent = `　${r.saved}件を取り込みました${r.unmatchedCount ? `（会社が見つからない ${r.unmatchedCount}件：${r.unmatched.slice(0, 5).join("・")}…）` : ""}`; kpLoad(true); } catch (e) { st.textContent = "　" + e.message; }
  });
  // 1画面に収める（それぞれの列の中だけスクロール）
  const p3 = box.querySelector(".p3"); if (p3 && !kxPhone()) { document.documentElement.style.overflow = "hidden"; p3.style.height = `${Math.max(480, window.innerHeight - p3.getBoundingClientRect().top - 14)}px`; }
  if (kp.animYm !== kp.ym) { kp.animYm = kp.ym; kxCountUp(box); }
  if (!kp.timer) kp.timer = setInterval(() => { const ae = document.activeElement; if (!document.querySelector(".v2-pop-bg") && !(ae && ae.closest && ae.closest("#vPlanBody") && /INPUT|SELECT|TEXTAREA/.test(ae.tagName))) kpLoad(true); }, 30000);
}
window.addEventListener("resize", () => { if (VIEW === "plan" && kp.data) renderPlanV2(); });

// ---------- 電話フォロー ----------
let kc = { tab: "month", period: null, data: null, ym: kxNowYm(), plan: null, f: { reason: "", cs: "", st: "", q: "" } };
async function kcLoad() {
  try { kc.data = await api(`/api/kinxs/calls${kc.period ? `?period=${kc.period}` : ""}`); kc.period = kc.data.period; kc.plan = await api(`/api/kinxs/plan?ym=${kc.ym}`); } catch (e) { const b = $("vCallBody"); if (b) b.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}</div>`; return; }
  renderCallV2();
}
// 電話フォローの企業一覧を、画面の下までの高さにする（一覧の中だけスクロール）
function kc3Fit() {
  const lst = document.querySelector(".kc3-list"); if (!lst) return;
  if (window.innerWidth < 860) { lst.style.maxHeight = ""; lst.classList.remove("kc3-scroll"); return; }
  const leg = document.querySelector(".kc3-legend"); const legH = leg ? leg.getBoundingClientRect().height + 12 : 0;
  const top = lst.getBoundingClientRect().top + window.scrollY;   // ページの一番上からの位置（ページが少しスクロールしていても同じ高さにする）
  const h = Math.max(240, window.innerHeight - top - legH - 18);
  lst.style.maxHeight = `${h}px`; lst.classList.add("kc3-scroll");
}
if (!window.__kc3FitOn) { window.__kc3FitOn = true; window.addEventListener("resize", () => kc3Fit()); }
function renderCallV2() {
  const box = $("vCallBody"); if (!box) return;
  if (!kc.data) { box.innerHTML = kxSkel(); kcLoad(); return; }
  const d = kc.data; const curP = kxPeriodOf(kxNowYm());
  const tabs = "";   // 切りかえ・月の送り・期の選択・CSV はヘッダーに出す（2026-11-13 田中さん「スペースを取りすぎ」）
  let body = "";
  if (kc.tab === "month") {
    const past = d.months.filter((m) => !m.future); const tot = past.reduce((a, m) => a + m.total, 0), dn = past.reduce((a, m) => a + m.done, 0);
    const cur = d.months.find((m) => m.ym === d.nowYm) || { counts: {}, done: 0, total: 0 };
    const worry = d.months.reduce((a, m) => a + (m.results["懸念あり"] || 0), 0);
    body = `
      <div class="v2-kpis">${[["累計の完了", `${dn} / ${tot}社`, tot ? `${Math.round((dn / tot) * 100)}%` : "—", true], ["今月の未対応", `${cur.counts["未対応"] || 0}社`, ""], ["今月の完了", `${cur.done}社`, ""], ["懸念ありの企業（累計）", `${worry}社`, ""]].map(([l, v, s, strong]) => `<div class="v2-kpi ${strong ? "strong" : ""}"><span class="l">${l}</span><span class="v" style="font-size:24px">${v}</span><span class="d">${s}</span></div>`).join("")}</div>
      <div class="v2-rt-wrap"><table class="v2-rt v2-kct"><thead><tr><th>月</th><th>電話の理由</th><th>対象</th><th>未対応</th><th>架電済み（不在）</th><th>対応中</th><th>完了</th><th>完了率</th><th>良好</th><th>普通</th><th>懸念あり</th></tr></thead><tbody>
      ${d.months.map((m) => { const pct = m.total ? Math.round((m.done / m.total) * 100) : 0; const now = m.ym === d.nowYm; return `<tr class="${now ? "hl now" : ""} ${m.future ? "fut" : ""}"><th><button type="button" data-kc-ym="${m.ym}">${Number(m.ym.slice(5))}月</button></th><td class="rs">${esc(m.reasons.join("・") || "—")}</td>${m.future ? `<td colspan="9" class="kx-note">予定</td>` : `<td>${m.total}</td><td class="${now && m.counts["未対応"] ? "cc" : ""}">${m.counts["未対応"] || 0}</td><td>${m.counts["架電済み（不在）"] || 0}</td><td>${m.counts["対応中"] || 0}</td><td>${m.done}</td><td><div class="bar"><i style="width:${pct}%"></i></div><small>${pct}%</small></td><td>${m.results["良好"] || 0}</td><td>${m.results["普通"] || 0}</td><td class="${m.results["懸念あり"] ? "cc" : ""}">${m.results["懸念あり"] || 0}</td>`}</tr>`; }).join("")}
      </tbody><tfoot><tr><th>合計</th><td></td><td>${tot}</td><td>${past.reduce((a, m) => a + (m.counts["未対応"] || 0), 0)}</td><td>${past.reduce((a, m) => a + (m.counts["架電済み（不在）"] || 0), 0)}</td><td>${past.reduce((a, m) => a + (m.counts["対応中"] || 0), 0)}</td><td>${dn}</td><td>${tot ? Math.round((dn / tot) * 100) : 0}%</td><td>${past.reduce((a, m) => a + (m.results["良好"] || 0), 0)}</td><td>${past.reduce((a, m) => a + (m.results["普通"] || 0), 0)}</td><td>${worry}</td></tr></tfoot></table></div>
      <div class="kx-note">月を押すと、その月の企業ごとの進捗へ。対象：お手紙フォロー（4月・11月、お手紙を送付済みにした会社）・2か月連続0件（7月）・掲載1か月0件（毎月、月間アクセス数の取り込みが要ります）</div>`;
  } else {
    const ms = ((kc.plan && kc.plan.measures) || []).filter((x) => x.call);
    const rows0 = ms.flatMap((x) => x.rows.map((r) => ({ ...r, reason: x.reason, me: x })));
    // この画面だけの会社の検索（2026-11-17 田中さん「全体の検索とは別で企業検索できるように」）：会社名・電話番号・担当で。全角・半角・ハイフンの違いは見ない
    const kq = String(kc.f.q || "").normalize("NFKC").toLowerCase().replace(/[\s\-ー－]/g, "");
    const hitQ = (r) => !kq || [r.name, kxSurname(r.cs) || "", (kc.inf && kc.inf[r.id] && kc.inf[r.id].phone) || "", (kc.inf && kc.inf[r.id] && kc.inf[r.id].contact) || ""].join(" ").normalize("NFKC").toLowerCase().replace(/[\s\-ー－]/g, "").includes(kq);
    const rows = rows0.filter((r) => (!kc.f.reason || r.reason === kc.f.reason) && (!kc.f.cs || (kxSurname(r.cs) || "未定") === kc.f.cs) && (!kc.f.st || r.status === kc.f.st));
    const eff = rows0.filter((r) => r.status !== "対象外"); const dn = eff.filter((r) => r.status === "完了").length; const pct = eff.length ? Math.round((dn / eff.length) * 100) : 0;
    const ST = ["未対応", "架電済み（不在）", "対応中", "完了", "対象外"];
    const needIds = rows0.map((r) => r.id).filter((id) => !(kc.inf && kc.inf[id]));
    if (needIds.length && !kc.infBusy) { kc.infBusy = true; api("/api/kinxs/sfinfo", { method: "POST", body: JSON.stringify({ ids: needIds }) }).then((d2) => { kc.inf = { ...(kc.inf || {}), ...(d2.info || {}) }; kc.infBusy = false; renderCallV2(); }).catch(() => { kc.infBusy = false; }); }
    // 案A（2026-11-16 田中さん「みにくいよね」→「案Aでつくってほしい」）：上に進み具合の帯と絞り込みの札、下に1社1行の「かける順」。
    //   ステータスは並んだボタンを押すだけ、結果は色の点、メモ・NA日は行を押したときだけ開く。12か月のタブはやめて、月はヘッダーの ‹ › で
    const ORD = { "未対応": 0, "架電済み（不在）": 1, "対応中": 2, "完了": 3, "対象外": 4 };
    // 並びは、札（かける・担当など）や月を変えたときだけ決め直す（2026-11-17 田中さん「完了したら消えて、他の企業も押しちゃう」）。
    //   ボタンを押しても行は同じ場所に残り、いまの札から外れた行は薄くするだけ。札を押し直すか開き直すと消える
    const rk = (r) => `${r.id}|${r.me.key}`;
    const sortF = (a, b) => (ORD[a.status] ?? 9) - (ORD[b.status] ?? 9) || String(a.name).localeCompare(String(b.name), "ja");
    const fkey = `${kc.ym}|${kc.f.st}|${kc.f.cs}|${kc.f.reason}`;
    let list;
    if (kc.frozen && kc.frozen.key === fkey) {
      const byK = new Map(rows0.map((r) => [rk(r), r])); const seen = new Set(kc.frozen.ids);
      list = kc.frozen.ids.map((k) => byK.get(k)).filter(Boolean).concat(rows.filter((r) => !seen.has(rk(r))).sort(sortF));
    } else { list = rows.slice().sort(sortF); kc.frozen = { key: fkey, ids: list.map(rk) }; kc.listTop = 0; }   // 札や月を変えたら一覧の頭から
    const inF = new Set(rows.map(rk)); const stays = list.filter((r) => !inF.has(rk(r))).length;
    const qOf = (r) => [r.name, kxSurname(r.cs) || "", (kc.inf && kc.inf[r.id] && kc.inf[r.id].phone) || "", (kc.inf && kc.inf[r.id] && kc.inf[r.id].contact) || ""].join(" ").normalize("NFKC").toLowerCase().replace(/[\s\-ー－]/g, "");
    const cnt = (st) => rows0.filter((r) => r.status === st).length;
    const w = (n) => (eff.length ? (n / eff.length) * 100 : 0);
    const reasons = [...new Set(rows0.map((r) => r.reason))];
    const csN = [...new Set(rows0.map((r) => kxSurname(r.cs) || "未定"))].map((n) => [n, rows0.filter((r) => (kxSurname(r.cs) || "未定") === n).length]).sort((a, b) => b[1] - a[1]);
    const RES = [["良好", "#1D9E75"], ["普通", "#EF9F27"], ["懸念あり", "#E24B4A"]];
    // 「対応中」のボタンはなくした（2026-11-16 田中さん「対応中はけしていい」）。前から対応中の会社は、上の札で絞れば見つかる
    const STB = [["未対応", "未対応"], ["架電済み（不在）", "不在"], ["完了", "完了"]];
    const last = (r) => [r.lastCall ? `前回 ${Number(r.lastCall.slice(5, 7))}/${Number(r.lastCall.slice(8, 10))}` : "", r.memo ? `「${String(r.memo).slice(0, 34)}${String(r.memo).length > 34 ? "…" : ""}」` : ""].filter(Boolean).join("・") || "前回 なし";
    kc.open = kc.open || "";
    body = `
      <section class="kc3-top"><span class="kc3-lb">${Number(kc.ym.slice(5))}月・${esc(reasons.join("・") || "電話フォロー")}</span><span class="kc3-big">完了 ${dn}<small> / ${eff.length}社</small></span>
        <span class="kc3-bar" title="完了 ${dn}・対応中 ${cnt("対応中")}・不在 ${cnt("架電済み（不在）")}"><i style="width:${w(dn)}%;background:#1D9E75"></i><i style="width:${w(cnt("対応中"))}%;background:#5DCAA5"></i><i style="width:${w(cnt("架電済み（不在）"))}%;background:#EF9F27"></i></span><b class="kc3-pct">${pct}%</b></section>
      <div class="kc3-chips">${[["未対応", "かける"], ["架電済み（不在）", "不在（再架電）"], ...(cnt("対応中") ? [["対応中", "対応中"]] : []), ["完了", "完了"], ["対象外", "対象外"]].map(([st, lb]) => `<button type="button" class="kc3-chip ${kc.f.st === st ? "on" : ""}" data-kc-st="${esc(st)}">${lb} <b>${cnt(st)}</b></button>`).join("")}
        <label class="kc3-q"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/></svg><input data-kc-q value="${esc(kc.f.q || "")}" placeholder="この中の会社を探す（会社名・電話・担当者）" /><button type="button" data-kc-qx title="消す" aria-label="検索を消す" ${kc.f.q ? "" : "hidden"}>×</button></label>
        <span class="kc3-sp"></span>${csN.map(([n, c]) => `<button type="button" class="kc3-chip ${kc.f.cs === n ? "on" : ""}" data-kc-cs="${esc(n)}">${esc(n)} <b>${c}</b></button>`).join("")}
        ${reasons.length > 1 ? `<select class="kx-in kc3-sel" data-kc-f="reason"><option value="">電話の理由：すべて</option>${reasons.map((x) => `<option ${kc.f.reason === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>` : ""}</div>
      <div class="kc3-list">${list.map((r) => { const op = kc.open === r.id; const ph = kc.inf && kc.inf[r.id] ? (kc.inf[r.id].phone ? kxTelLink(kc.inf[r.id].phone) : '<span class="kx-note">電話番号なし</span>') : '<span class="kx-note">…</span>';
          // 採用担当者の名前（SF の取引先責任者。kinXs で送付先の宛名を直していればそれ）（2026-11-17 田中さん）：電話で「〇〇様いらっしゃいますか」と言えるように
          const ctI = kc.inf && kc.inf[r.id]; const ct = ctI && ctI.contact ? `<div class="kc3-ct" title="${esc([ctI.contact, ctI.title].filter(Boolean).join("・"))}">${esc(String(ctI.contact).replace(/\s*様$/, ""))} 様${ctI.title ? `<small>${esc(ctI.title)}</small>` : ""}</div>` : (ctI ? '<div class="kc3-ct none">担当者名なし</div>' : "");
          return `<div class="kc3-row ${op ? "op" : ""} st-${ORD[r.status] ?? 9} ${inF.has(rk(r)) ? "" : "kc3-stay"}" data-id="${esc(r.id)}" data-mkey="${esc(r.me.key)}" data-q="${esc(qOf(r))}" ${hitQ(r) ? "" : "hidden"}>
          <div class="kc3-co" data-kc-toggle role="button" tabindex="0"><b>${kxLogoMini(r)}<span data-open="${esc(r.id)}" class="kc3-name" title="会社の詳しい情報を開く">${esc(r.name)}</span></b><small>${esc(kxSurname(r.cs) || "担当未定")}${reasons.length > 1 ? `・${esc(r.reason)}` : ""}・${esc(last(r))}</small></div>
          <div class="kc3-tel">${ct}${ph}</div>
          <div class="kc3-seg">${STB.map(([st, lb]) => `<button type="button" class="${r.status === st ? "on s" + ORD[st] : ""}" data-kc-set="${esc(st)}">${lb}${st === "架電済み（不在）" && r.calls ? ` ×${r.calls}` : ""}</button>`).join("")}</div>
          <div class="kc3-res" title="話してみた結果（もう一度押すと消えます）"><small>結果</small>${RES.map(([v, c]) => `<button type="button" class="${r.result === v ? "on" : ""}" style="--c:${c}" data-kc-res="${esc(v)}" title="話した結果：${v}"><i></i>${v === "懸念あり" ? "懸念" : v}</button>`).join("")}</div>
          <button type="button" class="kc3-more" data-kc-toggle aria-label="メモ・NA日を開く"><svg width="14" height="14" viewBox="0 0 20 20" fill="none"><path d="M6 8l4 4 4-4" stroke="#0d5b47" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          ${op ? `<div class="kc3-ed"><input class="kx-in" data-f="memo" value="${esc(r.memo)}" placeholder="話したこと・次のアクション" /><label>NA日<input type="date" class="kx-in" data-f="na_date" value="${esc(r.naDate || "")}" /></label><span class="kx-note">架電 ${r.calls || 0}回${r.lastCall ? `（最後 ${esc(r.lastCall.slice(5).replace("-", "/"))}）` : ""}</span><button type="button" class="kc3-x" data-kc-set="対象外">対象外にする</button></div>` : ""}
        </div>`; }).join("")}<div class="kx-empty" data-kc-empty ${list.some(hitQ) ? "hidden" : ""}>${list.length ? "当てはまる会社はありません" : "この月の電話の対象はありません"}</div></div>
      ${stays ? `<div class="kx-note" style="margin-top:4px">薄くなっている${stays}社は、いまの札から外れた会社です（押し間違えないよう、その場に残しています）。札を押し直すと消えます。</div>` : ""}
      <div class="kx-note kc3-legend">「結果」は話してみた手ごたえ（良好・普通・懸念あり）です。「不在」を押すと架電の回数が1つ増えます。行（または右の ⌄）を押すとメモ・NA日が開き、会社名を押すと会社の詳しい情報が開きます。変えるとすぐ保存し、企業詳細の記録にも入ります。</div>`;
  }
  // ヘッダー：月別進捗表／企業ごとの進捗、期の選択 or 月の送り、CSV
  let hc = $("kxHeadCall"); const hmEl = $("kxHeadMonth");
  if (!hc && hmEl) { hc = document.createElement("div"); hc.id = "kxHeadCall"; hc.className = "kx-headcall"; hmEl.insertAdjacentElement("afterend", hc); }
  if (hmEl) hmEl.hidden = true;
  if (hc) { hc.hidden = false;
    hc.innerHTML = `<span class="kx-seg hc-seg"><button type="button" class="${kc.tab === "month" ? "on" : ""}" data-kc-tab="month">月別進捗表</button><button type="button" class="${kc.tab === "co" ? "on" : ""}" data-kc-tab="co">企業ごとの進捗</button></span>`
      + (kc.tab === "month" ? `<select class="kx-in hc-sel" data-kc-period title="${d.period}期（${d.period + 1999}年3月〜${d.period + 2000}年2月）">${[curP, curP - 1].map((p) => `<option value="${p}" ${p === d.period ? "selected" : ""}>${p}期（${p + 1999}/3〜${p + 2000}/2）</option>`).join("")}</select><button type="button" class="kx-btn hc-csv" data-kc-csv title="スプレッドシート用に書き出す（CSV）">CSV ⬇</button>`
        : `<span class="v2-headm hc-m"><button type="button" data-kc-m="-1" aria-label="前の月">‹</button><b>${kxYmLabel(kc.ym)}</b><button type="button" data-kc-m="1" aria-label="次の月">›</button></span><button type="button" class="kx-btn hc-csv" data-kc-sheet title="「手紙送付リスト」のスプレッドシートを今すぐ読む（30分ごとにも自動）">シートから読む</button>`); }
  box.innerHTML = tabs + body;
  { const sb = hc && hc.querySelector("[data-kc-sheet]"); if (sb) sb.addEventListener("click", async () => {
      sb.disabled = true; sb.textContent = "読んでいます…";
      try { const r = await api("/api/kinxs/letter-sheet/sync", { method: "POST", body: JSON.stringify({}) });
        const cols = Object.entries(r.cols || {}).filter(([, v]) => v).map(([k, v]) => `${({ company: "会社", letter: "手紙", cs: "担当", status: "ステータス", result: "結果", memo: "メモ", na: "NA日", sent: "送付", calls: "架電回数", lastCall: "最終架電" })[k] || k}＝${v}`).join("、");
        alert(`「${r.tab || "手紙送付リスト"}」を読みました（${r.ym.replace("-", "年")}月の分）\n\n読んだ列：${cols || "I列（会社）・B列（手紙）"}\n${Object.keys(r.cols || {}).some((k) => ["status", "result", "memo", "na", "lastCall"].includes(k)) ? `電話の結果を入れた：${r.callUpdated || 0}社` : `電話の結果の列は見つかりませんでした（見出し：${(r.head || []).filter(Boolean).slice(0, 12).join("・") || "なし"}）`}\n\n企業名の行：${r.rows}／kinXs の会社に当たった：${r.matched}\n手紙を送付済み：${r.written}／「送付済み」にした（電話フォローの対象に入る）：${r.updated}${r.unmatched && r.unmatched.length ? `\n\n当たらなかった会社（${r.unmatched.length}）：${r.unmatched.slice(0, 15).join("、")}` : ""}`);
        location.reload();
      } catch (e) { alert("読めませんでした：" + e.message); } finally { sb.disabled = false; sb.textContent = "シートから読む"; } }); }
  const scope = { querySelectorAll: (q) => [...box.querySelectorAll(q), ...(hc ? hc.querySelectorAll(q) : [])], querySelector: (q) => box.querySelector(q) || (hc && hc.querySelector(q)) };
  scope.querySelectorAll("[data-kc-tab]").forEach((b) => b.addEventListener("click", () => { kc.tab = b.dataset.kcTab; renderCallV2(); }));
  const pe = scope.querySelector("[data-kc-period]"); if (pe) pe.addEventListener("change", () => { kc.period = Number(pe.value); kc.data = null; renderCallV2(); });
  box.querySelectorAll("[data-kc-ym]").forEach((b) => b.addEventListener("click", async () => { kc.ym = b.dataset.kcYm; kc.tab = "co"; kc.plan = await api(`/api/kinxs/plan?ym=${kc.ym}`).catch(() => null); renderCallV2(); }));
  scope.querySelectorAll("[data-kc-m]").forEach((b) => b.addEventListener("click", async () => { kc.ym = kxYmAdd(kc.ym, Number(b.dataset.kcM)); kc.plan = await api(`/api/kinxs/plan?ym=${kc.ym}`).catch(() => null); renderCallV2(); }));
  box.querySelectorAll("[data-kc-st]").forEach((b) => b.addEventListener("click", () => { kc.f.st = kc.f.st === b.dataset.kcSt ? "" : b.dataset.kcSt; renderCallV2(); }));
  // この画面だけの会社の検索：描き直すと日本語の変換が切れるので、行を隠すだけにする（2026-11-17 田中さん「文字入力へんになる」）
  { const qi = box.querySelector("[data-kc-q]"), qx = box.querySelector("[data-kc-qx]");
    const apply = () => {
      kc.f.q = qi.value; const k = String(qi.value || "").normalize("NFKC").toLowerCase().replace(/[\s\-ー－]/g, ""); let n = 0;
      box.querySelectorAll(".kc3-row[data-q]").forEach((row) => { const hit = !k || row.dataset.q.includes(k); row.hidden = !hit; if (hit) n++; });
      const em = box.querySelector("[data-kc-empty]"); if (em) em.hidden = n > 0; if (qx) qx.hidden = !qi.value;
    };
    if (qi) { qi.addEventListener("input", (e) => { if (e.isComposing) return; apply(); }); qi.addEventListener("compositionend", apply);
      qi.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.isComposing) { qi.value = ""; apply(); } }); }
    if (qx) qx.addEventListener("click", () => { qi.value = ""; apply(); qi.focus(); }); }
  box.querySelectorAll("[data-kc-f]").forEach((s) => s.addEventListener("change", () => { kc.f[s.dataset.kcF] = s.value; renderCallV2(); }));
  box.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.open)));
  box.querySelectorAll("[data-kc-cs]").forEach((b) => b.addEventListener("click", () => { kc.f.cs = kc.f.cs === b.dataset.kcCs ? "" : b.dataset.kcCs; renderCallV2(); }));
  // 案A の1行：押したらすぐ画面を変え（待たせない）、裏で保存して読み直す
  const kcRow = (id, mkey) => (((kc.plan && kc.plan.measures) || []).find((x) => x.key === mkey) || { rows: [] }).rows.find((r) => r.id === id);
  const kcSave = async (row, body, local) => { const id = row.dataset.id, mkey = row.dataset.mkey; const r = kcRow(id, mkey); if (r && local) Object.assign(r, local); renderCallV2();
    try { await kpSave(mkey, kc.ym, { account_id: id, ...body }); kc.plan = await api(`/api/kinxs/plan?ym=${kc.ym}`).catch(() => kc.plan); renderCallV2(); } catch (e) { alert("保存できませんでした：" + e.message); kc.plan = await api(`/api/kinxs/plan?ym=${kc.ym}`).catch(() => kc.plan); renderCallV2(); } };
  // 画面は固定して、企業の一覧だけをスクロール（2026-11-16 田中さん）：一覧の高さを「画面の下まで」に合わせる。
  //   描き直す（ボタンを押す）たびに一覧が作り直されるので、スクロールの位置を覚えておいて戻す。スマホは今までどおり画面ごと
  { const lst = box.querySelector(".kc3-list");
    // 先に高さを決めてから位置を戻す（2026-11-17 田中さん「ボタンを押したら画面が切り替わって、企業が下にいく」）。
    //   逆の順だと、まだスクロールできない一覧に位置を入れることになり、いつも一番上に戻ってしまっていた
    if (lst) { kc3Fit(); lst.scrollTop = kc.listTop || 0; lst.addEventListener("scroll", () => { kc.listTop = lst.scrollTop; }, { passive: true }); } }
  box.querySelectorAll(".kc3-row[data-id]").forEach((row) => {
    const id = row.dataset.id, mkey = row.dataset.mkey; const r = kcRow(id, mkey) || {};
    row.querySelectorAll("[data-kc-toggle]").forEach((el) => el.addEventListener("click", (e) => { if (e.target.closest("[data-open]")) return; kc.open = kc.open === id ? "" : id; renderCallV2(); }));
    row.querySelectorAll("[data-kc-set]").forEach((b) => b.addEventListener("click", () => { const st = b.dataset.kcSet;
      // 不在を押す＝1回かけた。未対応から対応中・完了にしたときも、かけたことにする
      const call = st === "架電済み（不在）" || ((st === "対応中" || st === "完了") && !(r.calls > 0));
      kcSave(row, { status: st, ...(call ? { call: true } : {}) }, { status: st, ...(call ? { calls: (r.calls || 0) + 1 } : {}) }); }));
    row.querySelectorAll("[data-kc-res]").forEach((b) => b.addEventListener("click", () => { const v = r.result === b.dataset.kcRes ? "" : b.dataset.kcRes; kcSave(row, { result: v }, { result: v }); }));
    row.querySelectorAll("[data-f]").forEach((el) => el.addEventListener("change", () => kcSave(row, { [el.dataset.f]: el.value }, { [el.dataset.f === "na_date" ? "naDate" : el.dataset.f]: el.value })));
  });
  const c1 = scope.querySelector("[data-kc-csv]"); if (c1) c1.addEventListener("click", () => kpCsv(`電話フォロー_${d.period}期_月別.csv`, ["月", "電話の理由", "対象", "未対応", "架電済み（不在）", "対応中", "完了", "完了率", "良好", "普通", "懸念あり"], d.months.map((m) => [m.ym, m.reasons.join("・"), m.total, m.counts["未対応"] || 0, m.counts["架電済み（不在）"] || 0, m.counts["対応中"] || 0, m.done, m.total ? Math.round((m.done / m.total) * 100) + "%" : "", m.results["良好"] || 0, m.results["普通"] || 0, m.results["懸念あり"] || 0])));
  const c2 = scope.querySelector("[data-kc-csv2]"); if (c2) c2.addEventListener("click", () => { const ms = ((kc.plan && kc.plan.measures) || []).filter((x) => x.call); kpCsv(`電話フォロー_${kc.ym}.csv`, ["企業名", "電話の理由", "担当", "電話番号", "ステータス", "架電回数", "最終架電日", "結果", "メモ・次のアクション", "NA日"], ms.flatMap((x) => x.rows.map((r) => [r.name, x.reason, r.cs, ((kc.inf || {})[r.id] || {}).phone || "", r.status, r.calls, r.lastCall, r.result, r.memo, r.naDate]))); });
}

// 起動（年間施策・電話フォロー）。let の変数を使うので、いちばん最後で呼ぶ
if (VIEW === "plan") { if ($("kxPageName")) $("kxPageName").textContent = "年間施策"; renderPlanV2(); }
if (VIEW === "call") { if ($("kxPageName")) $("kxPageName").textContent = "電話フォロー"; renderCallV2(); }

// ---------- 一斉配信：② 対象企業を確認する（SFの担当者・メール・電話・住所・商談所有者と判定）＋ 書き出し・発送済み ----------
kp.tg = null; kp.tgKey = ""; kp.jf = "";
function kpTargetsHtml(me) {
  if (kp.tgKey !== `${kp.ym}|${me.key}`) { kp.tgKey = `${kp.ym}|${me.key}`; kp.tg = null; api(`/api/kinxs/plan/targets?ym=${kp.ym}&mkey=${me.key}`).then((d) => { kp.tg = d; renderPlanV2(); }).catch((e) => { kp.tg = { error: e.message }; renderPlanV2(); }); }
  if (!kp.tg) return '<div class="kx-note" style="margin-top:10px">SFから担当者・住所などを読んでいます…</div>';
  if (kp.tg.error) return `<div class="kx-empty">読めませんでした：${esc(kp.tg.error)}</div>`;
  const rows = kp.tg.rows.filter((r) => !kp.jf || r.j === kp.jf);
  const J = { 対象: "ok", 要確認: "warn", 送れない: "ng", 対象外: "out" };
  const nJ = (s) => kp.tg.rows.filter((r) => r.j === s).length;
  return `<div class="kx-note" style="margin-top:10px">送る前に直したい情報</div>
    <div class="v2-big">${Object.entries(kp.tg.fix).map(([k, n]) => `<span class="v2-chip ${n ? "red" : ""}">${esc(k)} <b>${n}</b></span>`).join("")}</div>
    <div class="kx-note" style="margin-top:8px">② 対象企業を確認する　対象 ${nJ("対象")}社 ／ 要確認 ${nJ("要確認")}社 ／ 送れない ${nJ("送れない")}社 ／ 対象外 ${nJ("対象外")}社 ／ 選択中 ${kp.chk.size}社</div>
    <div class="v2-big" style="margin-top:4px">${["", "対象", "要確認", "送れない", "対象外"].map((s) => `<button type="button" class="v2-chip ${kp.jf === s ? "red" : ""}" data-jf="${s}">${s || "すべて"}</button>`).join("")}</div>
    <div class="v2-tbl" style="max-height:520px"><div class="v2-tr h dl2"><span><input type="checkbox" data-chk-all /></span><span>取引先名</span><span>プラン</span><span>担当者</span><span>メール</span><span>電話</span><span>郵便番号</span><span>住所</span><span>商談所有者</span><span>確認</span><span>判定</span></div>
    ${rows.map((r) => `<div class="v2-tr dl2" data-sid="${esc(r.id)}"><span><input type="checkbox" data-chk="${esc(r.id)}" ${kp.chk.has(r.id) ? "checked" : ""}/></span><span class="co" data-open="${esc(r.id)}" role="button" tabindex="0">${esc(r.name)}</span><span class="kx-note">${esc((r.products || []).slice(0, 1).join(""))}</span><span>${esc(r.contact || "—")}</span><span class="sm">${esc(r.email || "—")}</span><span class="sm">${esc(r.phone || "—")}</span>
      <span><input class="kx-in sm" data-sd="postal" value="${esc(r.postal || "")}" placeholder="〒" /></span><span><input class="kx-in sm" data-sd="address" value="${esc(r.address || "")}" placeholder="住所" title="${r.sendEdited ? "kinXsで直した送付先（SFの取り込みで消えません）" : "SFの請求先"}" /></span><span>${esc(r.owner || "—")}</span>
      <span><select class="kx-in sm" data-sd="check">${["", "確認OK", "修正必要", "対象外"].map((s) => `<option value="${s}" ${s === (r.check || "") ? "selected" : ""}>${s || "未確認"}</option>`).join("")}</select></span><span><span class="v2-j ${J[r.j]}">${esc(r.j)}</span>${r.why ? `<small>${esc(r.why)}</small>` : ""}</span></div>`).join("") || '<div class="kx-empty">ありません</div>'}</div>
    <div class="v2-dl-acts"><input class="kx-in" data-sheet placeholder="DOCユーザーリストのURL（一度入れれば覚えます）" style="min-width:280px" /><button type="button" class="kx-btn kx-pri" data-dl-sheet>スプレッドシートに書き出す（新しいタブ）</button><button type="button" class="kx-btn" data-dl-csv>CSVで書き出す</button>${me.key === "letter" ? '<button type="button" class="kx-btn" data-dl-wait>選んだ企業を「送付待ち」にする</button><button type="button" class="kx-btn" data-dl-done>選んだ企業を「送付済み」にする</button>' : me.ch === "郵送" ? '<button type="button" class="kx-btn" data-dl-done>選んだ企業を「発送済み」にする</button>' : '<button type="button" class="kx-btn" data-dl-done>選んだ企業を「完了」にする</button>'}<button type="button" class="kx-btn" data-dl-out>選んだ企業を「対象外」にする</button><span class="kx-note" data-dl-st></span></div>
    <div class="kx-note">郵便番号・住所はSFの請求先です。ここで直すと kinXs の送付先として残り、SFの取り込みで消えません（SFには書き戻しません）。③ メールの一斉配信（テンプレート・差し込み・予約・開封の数）は、このあと足します。</div>`;
}
function kpWireTargets(box, me) {
  if (!kp.tg || kp.tg.error) return;
  box.querySelectorAll(".v2-tr.dl2 [data-open]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.open)));
  box.querySelectorAll("[data-jf]").forEach((b) => b.addEventListener("click", () => { kp.jf = b.dataset.jf; renderPlanV2(); }));
  box.querySelectorAll("[data-chk]").forEach((c) => c.addEventListener("change", () => { c.checked ? kp.chk.add(c.dataset.chk) : kp.chk.delete(c.dataset.chk); }));
  const ca = box.querySelector("[data-chk-all]"); if (ca) ca.addEventListener("change", () => { for (const r of kp.tg.rows.filter((x) => !kp.jf || x.j === kp.jf)) ca.checked ? kp.chk.add(r.id) : kp.chk.delete(r.id); renderPlanV2(); });
  box.querySelectorAll("[data-sd]").forEach((el) => el.addEventListener("change", async () => {
    const id = el.closest("[data-sid]").dataset.sid;
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/send`, { method: "PUT", body: JSON.stringify({ [el.dataset.sd]: el.value }) }); el.style.borderColor = "#1D9E75"; kp.tgKey = ""; renderPlanV2(); }
    catch (e) { el.style.borderColor = "#C43D3D"; alert(e.message); }
  }));
  const sel = () => kp.tg.rows.filter((r) => kp.chk.size ? kp.chk.has(r.id) : (!kp.jf || r.j === kp.jf));
  const table = () => [["プラン", "取引先名", "担当者の苗字", "担当者の名前", "メール", "電話", "郵便番号", "住所", "商談所有者", "判定", "理由"], ...sel().map((r) => [(r.products || []).join("・"), r.name, ...kxNameParts(r.contact), r.email || "", r.phone || "", r.postal || "", r.address || "", r.owner || "", r.j, r.why || ""])];
  const csvB = box.querySelector("[data-dl-csv]"); if (csvB) csvB.addEventListener("click", () => { const t = table(); kpCsv(`${kp.ym}_${me.name}対象.csv`, t[0], t.slice(1)); });
  const shB = box.querySelector("[data-dl-sheet]"); if (shB) shB.addEventListener("click", async () => {
    const st = box.querySelector("[data-dl-st]"); st.textContent = "　書き出しています…";
    try { const r = await api("/api/kinxs/plan/sheet", { method: "POST", body: JSON.stringify({ sheetId: box.querySelector("[data-sheet]").value.trim() || undefined, title: `${kp.ym}_${me.name.replace(/[（(].*$/, "")}対象`, rows: table() }) }); st.innerHTML = `　タブ「${esc(r.tab)}」に書き出しました　<a href="${esc(r.url)}" target="_blank" rel="noopener">開く ↗</a>`; }
    catch (e) { st.textContent = "　" + e.message; }
  });
  const bulk = async (status) => { if (!kp.chk.size) { alert("企業を選んでください"); return; } try { const n = kp.chk.size; await api("/api/kinxs/actions", { method: "PUT", body: JSON.stringify({ mkey: me.key, ym: kp.ym, ids: [...kp.chk], status }) }); if (status === "完了" || status === "送付済み" || status === "送付待ち") kxDoneToast(`${n}社を${status === "完了" && me.ch === "郵送" ? "発送済み" : status}にしました`); kp.chk.clear(); kp.tgKey = ""; kpLoad(true); } catch (e) { alert(e.message); } };
  const dn = box.querySelector("[data-dl-done]"); if (dn) dn.addEventListener("click", () => bulk(me.key === "letter" ? "送付済み" : "完了"));
  const dw = box.querySelector("[data-dl-wait]"); if (dw) dw.addEventListener("click", () => bulk("送付待ち"));
  const ot = box.querySelector("[data-dl-out]"); if (ot) ot.addEventListener("click", () => bulk("対象外"));
}
// ───────── PS 管理（2026-11-30 田中さん「kinXs に PS 管理のタブを作ってほしい」）─────────
//   SF の DOC の商談のうち「社内代理店_」の商談を、段・DOC の担当・PS の担当（社内代理店営業担当）・月ごとに数え、一覧で追う
let _psStages = null;   // SF の商談のステージの選択肢（2026-12-14）
let _psItems = null, _psState = "", _psFrom = "", _psTo = "", _psQ = "", _psMonth = "", _psFy = 0, _psHidden = [], _psHidOpen = false;
// PS 管理を1画面に収める：一覧の高さを画面の残りに合わせ、一覧の中だけスクロールする（見出しは上に残る）（2026-12-16 田中さん）
//   スマホ・狭い画面は、今までどおりページごとスクロール
function psFitList() {
  const l = document.querySelector("#vPsBody .ps-list"); if (!l) return;
  if (window.innerWidth < 900) { l.style.maxHeight = ""; return; }
  const top = l.getBoundingClientRect().top + window.scrollY;
  l.style.maxHeight = `${Math.max(240, window.innerHeight - top - 14)}px`;
}
window.addEventListener("resize", () => { if (document.querySelector("#vPsBody .ps-list")) psFitList(); });
// 営業担当（PS 側の担当）の列（2026-12-24 田中さん）。kinbot で選んだ人が先。無ければ Salesforce の「社内代理店営業担当」の名前を出す
function psRepCell(x) {
  const r = x.rep, co = esc(x.account || x.name), nm = r ? r.name : x.ps || "";
  if (!nm) return `<button type="button" class="ps-rp-add" data-rep="${co}">＋ 担当を選ぶ</button>`;
  const dep = r ? [r.dept, r.title === "一般" ? "" : r.title].filter(Boolean).join("・") : "";
  return `<button type="button" class="ps-rp" data-rep="${co}"${r ? ' data-has="1"' : ""} title="${r ? esc(r.email) : "Salesforce に入っている担当です"}（押すと変えられます）"><b>${esc(nm)}</b>${dep ? `<span>${esc(dep)}</span>` : ""}</button>`;
}
function psRepPick(btn) {
  document.querySelector(".ps-rp-pop")?.remove();
  const co = btn.dataset.rep, pop = document.createElement("div"); pop.className = "ps-rp-pop";
  pop.innerHTML = `<input type="search" placeholder="名前で探す（例：田中）" aria-label="営業担当を名前で探す"><div class="ps-rp-list"><div class="ps-rp-n">2文字以上入れると、会社の Google のアドレス帳から探します</div></div>${btn.dataset.has ? '<button type="button" class="ps-rp-off">担当を外す</button>' : ""}`;
  document.body.appendChild(pop);
  const place = () => { const rc = btn.getBoundingClientRect(), h = pop.offsetHeight; pop.style.left = `${Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, rc.left))}px`; pop.style.top = `${rc.bottom + 4 + h <= innerHeight - 8 ? rc.bottom + 4 : Math.max(8, rc.top - 4 - h)}px`; };
  const inp = pop.querySelector("input"), list = pop.querySelector(".ps-rp-list"); let tm = 0, seq = 0, comp = false;
  const close = () => { pop.remove(); document.removeEventListener("mousedown", out, true); document.removeEventListener("scroll", scr, true); };
  const out = (e) => { if (!pop.contains(e.target)) close(); }, scr = (e) => { if (!pop.contains(e.target)) close(); };
  const save = async (p) => {
    pop.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      const r = await fetch("/api/kinxs/ps-rep", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ co, ...(p || {}) }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "変えられませんでした");
      const d2 = await (await fetch("/api/kinxs/ps")).json(); if (d2.ok) { _psItems = d2.items || []; _psHidden = d2.hidden || []; try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {} }
      close(); const l0 = document.querySelector("#vPsBody .ps-list"), y = l0 ? l0.scrollTop : 0; await renderPs(); const l1 = document.querySelector("#vPsBody .ps-list"); if (l1) l1.scrollTop = y;
      if (window.kbToast) window.kbToast(p ? `${co} の営業担当を ${(d.rep || p).name} にしました` : `${co} の営業担当を外しました`);
    } catch (e) { alert(e.message); pop.querySelectorAll("button").forEach((b) => { b.disabled = false; }); }
  };
  const find = () => {
    clearTimeout(tm); const q = inp.value.trim(); const my = ++seq; if (q.length < 2) return;
    tm = setTimeout(async () => {
      list.innerHTML = `<div class="ps-rp-n">「${esc(q)}」を探しています…</div>`; place();
      try {
        const d = await (await fetch(`/api/case-share/people?q=${encodeURIComponent(q)}`)).json(); if (my !== seq || !pop.isConnected) return; const items = d.items || [];
        const hint = d.dirNote === "needScope" ? `<div class="ps-rp-n">所属まで探すには、<a href="/auth/google" target="_blank" rel="noopener">Googleの連携をし直してください</a>（1回だけ）</div>` : "";
        list.innerHTML = hint + (items.map((p, i) => `<button type="button" class="ps-rp-it" data-i="${i}"><b>${esc(p.name || p.email)}</b>${p.dept || p.title ? `<em>${esc([p.dept, p.title].filter(Boolean).join("・"))}</em>` : ""}<span>${esc(p.email)}</span></button>`).join("") || '<div class="ps-rp-n">見つかりませんでした。苗字だけ・漢字を変えて探してみてください</div>');
        list.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => save(items[Number(b.dataset.i)])));
      } catch { if (my === seq) list.innerHTML = '<div class="ps-rp-n">探せませんでした。もう一度入れてください</div>'; }
      place();
    }, 300);
  };
  inp.addEventListener("compositionstart", () => { comp = true; }); inp.addEventListener("compositionend", () => { comp = false; find(); });
  inp.addEventListener("input", (e) => { if (!comp && !e.isComposing) find(); });
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  const off = pop.querySelector(".ps-rp-off"); if (off) off.addEventListener("click", () => save(null));
  document.addEventListener("mousedown", out, true); document.addEventListener("scroll", scr, true); place(); inp.focus({ preventScroll: true });
}
async function renderPs(force) {
  const box = $("vPsBody"); if (!box) return;
  if (!_psFrom) { const t = new Date(Date.now() + 9 * 3600000); const y = t.getUTCMonth() >= 3 ? t.getUTCFullYear() : t.getUTCFullYear() - 1; _psFrom = `${y}-04-01`; _psTo = t.toISOString().slice(0, 10); }
  if (!_psItems || force) {
    //   前に読んだ一覧をこのパソコンに控えておき、まずそれを出す。新しい一覧が来たら差し替える（2026-11-30「時間かかりすぎ」）
    if (!_psItems && !force) { try { const c = JSON.parse(localStorage.getItem("kxPs") || "null"); if (c && Array.isArray(c.items)) { _psItems = c.items; setTimeout(() => renderPs(), 0); fetch("/api/kinxs/ps").then((r) => r.json()).then((d) => { if (d.ok) { _psItems = d.items || []; _psHidden = d.hidden || []; try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {} renderPs(); } }).catch(() => {}); return; } } catch {} }
    box.innerHTML = '<div class="kx-empty">Salesforce から読み込んでいます…</div>';
    try { const d = await (await fetch("/api/kinxs/ps" + (force ? "?force=1" : ""))).json(); if (!d.ok) throw new Error(d.error || "読み込めませんでした"); _psItems = d.items || []; _psHidden = d.hidden || []; try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {} }
    catch (e) { box.innerHTML = `<div class="kx-empty">読み込めませんでした：${esc(e.message)}。時間をおいて開き直してください。</div>`; return; }
  }
  const yen = (n) => (n ? "¥" + Math.round(n).toLocaleString() : "-");
  const pct = (a, b) => (b ? Math.round(a / b * 1000) / 10 + "%" : "—");
  const md = (d0) => (d0 ? `${Number(d0.slice(5, 7))}/${Number(d0.slice(8, 10))}` : "");
  //   期間でしぼるのは一旦やめて、全部を出す（2026-12-01 田中さん「一旦期間非表示」）
  const inRange = _psItems.slice();
  const q = _psQ.trim();
  const pick = { quote: (x) => !!x.quote, won: (x) => x.state === "won", lost: (x) => x.state === "lost", open: (x) => x.state === "open" };
  //   期（27期・28期…）を選び、3月〜翌2月の月のタブで見る（2026-12-01 田中さん「27期・28期のプルダウン。3月〜2月のタブに見積数・受注数。タブを押すと見積送付した企業の一覧」）
  //   27期＝2026年3月〜2027年2月（期の数字＝始まりの年−1999）。大きい数字＝選んだ月、小さい数字＝その期の3月から選んだ月までの累計
  //   数える日：見積送付＝見積送付日・受注と受注金額＝受注日・受注率＝その月に見積を送った会社のうち受注した割合・進行中＝その月に作った商談で今も進行中のもの
  const nowYm = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  const fyOf = (ym) => { const [y, m] = ym.split("-").map(Number); return (m >= 3 ? y : y - 1) - 1999; };
  if (!_psFy) _psFy = fyOf(nowYm);
  const y0 = 1999 + _psFy, fyMonths = Array.from({ length: 12 }, (_, k) => { const mm = 3 + k; return mm <= 12 ? `${y0}-${String(mm).padStart(2, "0")}` : `${y0 + 1}-${String(mm - 12).padStart(2, "0")}`; });
  if (!_psMonth || !fyMonths.includes(_psMonth)) _psMonth = fyMonths.includes(nowYm) ? nowYm : fyMonths[0];
  const fy0 = fyMonths[0];
  const inYm = (ym) => (d0) => !!d0 && d0.slice(0, 7) === ym;
  const inM = inYm(_psMonth), inFy = (d0) => !!d0 && d0.slice(0, 7) >= fy0 && d0.slice(0, 7) <= _psMonth;
  const calc = (inP) => { const quoted = inRange.filter((x) => inP(x.quote)); const won = inRange.filter((x) => x.state === "won" && inP(x.won));
    return { quoted: quoted.length, rate: pct(quoted.filter((x) => x.state === "won").length, quoted.length), won: won.length, amt: won.reduce((a, x) => a + x.amount, 0), open: inRange.filter((x) => x.state === "open" && inP(x.created)).length }; };
  const cm = calc(inM), cf = calc(inFy);
  //   一覧：選んだ月に見積を送った企業（受注・進行中の数字を押したときは、その月の受注・その月に作った進行中）
  const base = _psState === "won" ? inRange.filter((x) => x.state === "won" && inM(x.won)) : _psState === "open" ? inRange.filter((x) => x.state === "open" && inM(x.created)) : inRange.filter((x) => inM(x.quote));
  const rows = base.filter((x) => !q || `${x.display || ""} ${x.account} ${x.owner} ${x.rep ? `${x.rep.name} ${x.rep.dept || ""}` : x.ps} ${x.name} ${x.circus} ${(x.plans || []).join(" ")}`.includes(q)).sort((a, b) => String(b.quote || "").localeCompare(String(a.quote || "")));
  const ymLabel = (ym) => `${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月`;
  const sub = (v) => `<div class="ps-sub" style="margin-top:2px">${_psFy}期累計 ${v}</div>`;
  const kpi = `<div class="ps-k${!_psState ? " on" : ""}" data-pst=""><div class="l">見積送付</div><div class="v">${cm.quoted}</div>${sub(cf.quoted)}</div>`
    + `<div class="ps-k${_psState === "won" ? " on" : ""}" data-pst="won"><div class="l">受注</div><div class="v">${cm.won}</div>${sub(cf.won)}</div>`
    + `<div class="ps-k"><div class="l">受注率（見積送付から）</div><div class="v">${cm.rate}</div>${sub(cf.rate)}</div>`
    + `<div class="ps-k${_psState === "won" ? " on" : ""}" data-pst="won"><div class="l">受注金額</div><div class="v">${yen(cm.amt)}</div>${sub(yen(cf.amt))}</div>`
    + `<div class="ps-k${_psState === "open" ? " on" : ""}" data-pst="open"><div class="l">進行中</div><div class="v">${cm.open}</div>${sub(cf.open)}</div>`;
  const fys = [...new Set([fyOf(nowYm) - 1, fyOf(nowYm), fyOf(nowYm) + 1, _psFy])].filter((n) => n >= 27).sort((a, b) => a - b);
  const tabs = fyMonths.map((ym) => { const c = calc(inYm(ym)); const fut = ym > nowYm;
    return `<button type="button" class="ps-mt${ym === _psMonth ? " on" : ""}${fut ? " fut" : ""}" data-psm="${ym}"><b>${Number(ym.slice(5, 7))}月</b><span>見積${c.quoted}・受注${c.won}</span></button>`; }).join("");
  //   1画面に収める（2026-12-16 田中さん「1画面にまとめてほしい。スクロールしないように」）：期の選択を月の並びの左に入れる
  const monthSel = `<div class="ps-mtabs ps-mtabs2"><select id="psFy" class="kx-input" title="${_psFy}期＝${ymLabel(fy0)}〜${ymLabel(fyMonths[11])}">${fys.map((n) => `<option value="${n}"${n === _psFy ? " selected" : ""}>${n}期</option>`).join("")}</select>${tabs}</div>`;
  const group = (keyOf, label) => {
    const m = new Map();
    for (const x of inRange) { const k = keyOf(x) || "（なし）"; const o = m.get(k) || { k, n: 0, qn: 0, w: 0, a: 0 }; o.n++; if (x.quote) o.qn++; if (x.state === "won") { o.w++; o.a += x.amount; } m.set(k, o); }
    const arr = [...m.values()].sort((a, b) => b.n - a.n); const mx = Math.max(1, ...arr.map((o) => o.n));
    return `<div class="ps-card"><h3>${label}</h3><table class="ps-t"><thead><tr><th></th><th>商談</th><th class="n">見積送付</th><th class="n">受注</th><th class="n">受注率</th><th class="n">受注金額</th></tr></thead><tbody>${arr.map((o) => `<tr><td>${esc(o.k)}</td><td><div class="ps-hb"><i style="width:${Math.max(2, Math.round(o.n / mx * 70))}px"></i>${o.n}</div></td><td class="n">${o.qn}</td><td class="n">${o.w}</td><td class="n">${pct(o.w, o.qn)}</td><td class="n">${yen(o.a)}</td></tr>`).join("") || '<tr><td colspan="6" class="kx-empty">ありません</td></tr>'}</tbody></table></div>`;
  };
  const neoUrl = (x) => `https://neo-crm.net/corp_search#kbsf=${encodeURIComponent(x.accountId || "")}&kbq=${encodeURIComponent(x.account || "")}&kbname=${encodeURIComponent(x.account || "")}`;
  //   案件一覧：企業名・提案プラン・見積送付・ネオステ・サーカス・SFステージ・ネクストアクション（2026-11-30 田中さん）
  const list = `<div class="ps-list"><table class="ps-t"><thead><tr><th>企業名</th><th>営業担当</th><th>提案プラン</th><th>見積送付</th><th>ネオステ</th><th>サーカス</th><th>SFステージ</th><th>ネクストアクション</th></tr></thead><tbody>${rows.map((x) => `<tr>`
      + `<td>${x.id ? `<a href="https://neo-media.lightning.force.com/lightning/r/Opportunity/${esc(x.id)}/view" target="_blank" rel="noopener" title="Salesforce でこの商談を開く" class="ps-co">${esc(x.display || x.account || x.name)}</a>` : `<span class="ps-co" title="シートから取り込んだ会社（SF の PS 商談はまだありません）">${esc(x.display || x.account || x.name)}</span>`}<button type="button" class="ps-qdel ps-ren" data-ren="${esc(x.account || x.name)}" data-cur="${esc(x.display || x.account || x.name)}" title="企業名を変える（この一覧での見せ方だけ。Salesforce などの元の名前は変えません）" aria-label="企業名を変える"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/></svg></button><div class="ps-sub">${esc(x.owner)}${x.kind ? `・${esc(x.kind)}` : ""}${x.amount ? `・${yen(x.amount)}` : ""}</div></td>`
      + `<td>${psRepCell(x)}</td>`
      + `<td>${(x.plans || []).length ? x.plans.map((p0) => `<span class="ps-plan">${esc(p0)}</span>`).join("") : '<span class="ps-sub">-</span>'}</td>`
      + `<td>${x.quote ? `<span class="ps-st won">送付 ${x.quoteMonthOnly ? `${Number(x.quote.slice(5, 7))}月` : md(x.quote)}</span><button type="button" class="ps-qdel" data-qdel="${esc(x.account || x.name)}" data-qd="${esc(x.quote)}" title="この見積送付を一覧から消します（シート・カレンダー・Salesforce の元は消しません。下の「消した見積送付」から戻せます）" aria-label="見積送付を消す"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : '<span class="ps-sub">まだ</span>'}</td>`
      //   ネオステ：済・未を選ぶ（2026-12-16 田中さん）。横の小さなマークで NeoSTAGE を開ける
      + `<td><div style="display:flex;align-items:center;gap:6px"><select class="ps-stsel ps-st ${x.neoDone ? "won" : ""}" data-neo="${esc(x.account || x.name)}" title="ネオステ（NeoSTAGE）が済んだかを選びます"><option value=""${x.neoDone ? "" : " selected"}>未</option><option value="1"${x.neoDone ? " selected" : ""}>済</option></select><a class="kx-go" href="${esc(neoUrl(x))}" target="_blank" rel="noopener" title="NeoSTAGE でこの会社を開く"><img src="/logo-neostage.png" alt="NeoSTAGE" class="neo" style="height:12px"></a></div></td>`
      //   サーカス：SF のサーカスNo と、Sarcus のメールで拾った送付（2026-12-06 田中さん「サーカス送付済みはメールからピックアップして」）
      + `<td>${x.circusSent ? `<span class="ps-st won" title="${x.circusSentByNo ? "サーカスの案件番号があるので送付済み（日付は番号の頭の8けた）" : "Sarcus の「お見積り提示のお知らせ」メールから"}">送付済み ${md(x.circusSent)}</span>` : ""}${x.circus ? `<div class="ps-sub">${esc(x.circus)}</div>` : ""}${!x.circusSent && x.circusLast ? `<div class="ps-sub">${esc(x.circusLast)}</div>` : ""}${!x.circus && !x.circusSent && !x.circusLast ? '<span class="ps-sub">-</span>' : ""}</td>`
      //   SF の商談があればステージを選んで変える。無ければ「SFで立ち上げ」（2026-12-14 田中さん）
      + `<td>${x.id ? `<select class="ps-stsel ps-st ${x.state}" data-stid="${esc(x.id)}" data-stco="${esc(x.display || x.account || x.name)}" title="選ぶと Salesforce の商談のステージを変えます">${[...new Set([x.stage, ...(_psStages || [])])].filter(Boolean).map((v) => `<option value="${esc(v)}"${v === x.stage ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>` : `<span class="ps-st ${x.state}">${esc(x.stage)}</span><button type="button" class="kx-btn ps-launch" data-launch="${esc(x.account || x.name)}" title="Salesforce に商談が無い会社です。リードをコンバートして商談を作ります（取り消せません）">SFで立ち上げ</button>`}</td>`
      + `<td>${x.next ? `${esc(x.next)}${x.nextDue ? `<div class="ps-sub">${md(x.nextDue)}まで</div>` : ""}` : x.nextDue ? `<span class="ps-sub">${md(x.nextDue)}</span>` : '<span class="ps-sub">-</span>'}</td>`
      + `</tr>`).join("") || '<tr><td colspan="8" class="kx-empty">この条件の商談はありません</td></tr>'}</tbody></table></div>`;
  //   上に数字、その下に検索（案件一覧のすぐ上）にする（2026-12-01 田中さん「会社名検索のやつと見積送付の列の位置を入れ替えて」）
  box.innerHTML = monthSel + `<div class="ps-kpi">${kpi}</div>`
    + `<div class="ps-bar"><b class="ps-cnt">${ymLabel(_psMonth)}に${_psState === "won" ? "受注した" : _psState === "open" ? "作った進行中の" : "見積を送った"}企業 ${rows.length}件</b><input type="search" id="psQ" placeholder="会社名・担当・サーカスで探す" value="${esc(_psQ)}" style="min-width:220px"><button type="button" class="kx-btn" id="psReload">読み込み直す</button><button type="button" class="kx-btn" id="psAddQ" title="シート・カレンダー・サーカスのメールで拾えなかった見積送付を手で足します">見積送付を足す</button>${_psHidden.length ? `<button type="button" class="kx-btn" id="psHid">消した見積送付 ${_psHidden.length}件</button>` : ""}</div>`
    //   消した見積送付の一覧（戻せる）（2026-12-06 田中さん「PS管理で見積もり送付一覧を消せるように」）
    + (_psHidOpen && _psHidden.length ? `<div class="ps-hid">${_psHidden.map((h) => `<span class="ps-hidi">${esc(h.name || h.k)}・${md(h.d)}<button type="button" class="kx-btn" data-qundo="${esc(h.name || h.k)}" data-qd="${esc(h.d)}">戻す</button></span>`).join("")}</div>` : "")
    // 「DOC の担当ごと」「作成した月ごと」の表は外す（2026-12-01 田中さん「DOCの担当ごともいらない」「作成した月毎のやつはいらない」）
 + list;
  psFitList();
  box.querySelectorAll("[data-pst]").forEach((b) => b.addEventListener("click", () => { const k = b.dataset.pst; _psState = _psState === k ? "" : k; renderPs(); }));   // 見積送付（既定）・受注・進行中で一覧を切りかえる
  if ($("psFy")) $("psFy").addEventListener("change", () => { _psFy = Number($("psFy").value); _psMonth = ""; renderPs(); });
  box.querySelectorAll("[data-psm]").forEach((b) => b.addEventListener("click", () => { _psMonth = b.dataset.psm; renderPs(); }));
  const f = $("psFrom"), t = $("psTo"), qq = $("psQ");
  if (f) f.addEventListener("change", () => { _psFrom = f.value; renderPs(); });
  if (t) t.addEventListener("change", () => { _psTo = t.value; renderPs(); });
  if (qq) qq.addEventListener("change", () => { _psQ = qq.value; renderPs(); });
  if ($("psReload")) $("psReload").addEventListener("click", () => renderPs(true));
  if ($("psHid")) $("psHid").addEventListener("click", () => { _psHidOpen = !_psHidOpen; renderPs(); });
  //   見積送付を手で足す（2026-12-06 田中さん「株式会社Ｑ Ｌｉｖｉｎｇを見積もり送付済みに入れといて」）
  if ($("psAddQ")) $("psAddQ").addEventListener("click", async () => {
    const name = (prompt("見積を送った会社名", "") || "").trim(); if (!name) return;
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const date = (prompt("見積送付日（例 2026-12-03）", today) || "").trim(); if (!date) return;
    try {
      const r = await fetch("/api/kinxs/ps-quote-add", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, date }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "足せませんでした");
      const d2 = await (await fetch("/api/kinxs/ps")).json(); if (d2.ok) { _psItems = d2.items || []; _psHidden = d2.hidden || []; }
      if (window.kbToast) window.kbToast(`${name} を見積送付（${date}）に足しました`); renderPs();
    } catch (e) { alert(e.message); }
  });
  //   消す・戻すのあとは、数（見積送付・受注率）も合わせて読み直す
  const hideReq = async (name, date, undo) => {
    const r = await fetch("/api/kinxs/ps-quote-hide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, date, undo }) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "できませんでした");
    //   Salesforce は読み直さず（時間がかかるため）、kinbot が持っている一覧に消した印を重ね直したものをもらう
    const d2 = await (await fetch("/api/kinxs/ps")).json(); if (d2.ok) { _psItems = d2.items || []; _psHidden = d2.hidden || []; try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {} }
    renderPs();
  };
  //   ステージの選択肢は1回だけ読む（読めたら描き直す）
  if (_psStages === null) { _psStages = []; fetch("/api/kinxs/ps-stages").then((r) => r.json()).then((d) => { if (d.ok) { _psStages = d.stages || []; renderPs(); } }).catch(() => {}); }
  box.querySelectorAll("[data-stid]").forEach((sel) => {
    const prev = sel.value;
    sel.addEventListener("change", async () => {
      if (!confirm(`${sel.dataset.stco} の Salesforce の商談を「${sel.value}」にしますか？`)) { sel.value = prev; return; }
      sel.disabled = true;
      try {
        const r = await fetch("/api/kinxs/ps-stage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: sel.dataset.stid, stage: sel.value }) });
        const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "変えられませんでした");
        if (window.kbToast) window.kbToast(`${sel.dataset.stco} を「${sel.value}」にしました`);
        renderPs(true);
      } catch (e) { alert(e.message); sel.value = prev; sel.disabled = false; }
    });
  });
  box.querySelectorAll("[data-launch]").forEach((b) => b.addEventListener("click", async () => {
    const co = b.dataset.launch;
    if (!confirm(`${co} の商談を Salesforce に立ち上げますか？\nリードをコンバートして商談を作ります（取り消せません）。主キャンペーンソースは「他部署案件共有」、種別は「社内代理店」です。`)) return;
    b.disabled = true; b.textContent = "立ち上げ中…";
    try {
      const r = await fetch("/api/ps/sf-launch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: co }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.reasonText || d.error || "立ち上げられませんでした");
      if (window.kbToast) window.kbToast(`${co} を立ち上げました${d.oppName ? "（" + d.oppName + "）" : ""}`);
      renderPs(true);
    } catch (e) { alert(e.message); b.disabled = false; b.textContent = "SFで立ち上げ"; }
  }));
  //   企業名を変える（2026-12-14 田中さん）。空にすると元の名前に戻る
  box.querySelectorAll("[data-neo]").forEach((sel) => sel.addEventListener("change", async () => {
    const done = !!sel.value; sel.disabled = true;
    try {
      const r = await fetch("/api/kinxs/ps-neo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ co: sel.dataset.neo, done }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "変えられませんでした");
      _psItems.forEach((x) => { if ((x.account || x.name) === sel.dataset.neo) x.neoDone = done; });
      try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {}
      sel.classList.toggle("won", done);
      if (window.kbToast) window.kbToast(`${sel.dataset.neo} のネオステを「${done ? "済" : "未"}」にしました`);
    } catch (e) { alert(e.message); sel.value = done ? "" : "1"; }
    sel.disabled = false;
  }));
  box.querySelectorAll("[data-rep]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); psRepPick(b); }));
  box.querySelectorAll("[data-ren]").forEach((b) => b.addEventListener("click", async () => {
    const to = prompt(`「${b.dataset.ren}」の、この一覧での企業名（空にすると元に戻ります）`, b.dataset.cur);
    if (to === null) return;
    try {
      const r = await fetch("/api/kinxs/ps-name", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: b.dataset.ren, to: to.trim() }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "変えられませんでした");
      const d2 = await (await fetch("/api/kinxs/ps")).json(); if (d2.ok) { _psItems = d2.items || []; _psHidden = d2.hidden || []; try { localStorage.setItem("kxPs", JSON.stringify({ items: _psItems })); } catch {} }
      if (window.kbToast) window.kbToast(to.trim() ? `企業名を「${to.trim()}」にしました` : "元の企業名に戻しました"); renderPs();
    } catch (e) { alert(e.message); }
  }));
  box.querySelectorAll("[data-qdel]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`${b.dataset.qdel} の見積送付（${md(b.dataset.qd)}）を一覧から消しますか？\n見積送付の数・受注率からも外れます。「消した見積送付」から戻せます。`)) return;
    b.disabled = true;
    try { await hideReq(b.dataset.qdel, b.dataset.qd, false); if (window.kbToast) window.kbToast(`${b.dataset.qdel} の見積送付を消しました`); } catch (e) { alert(e.message); b.disabled = false; }
  }));
  box.querySelectorAll("[data-qundo]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await hideReq(b.dataset.qundo, b.dataset.qd, true); if (window.kbToast) window.kbToast(`${b.dataset.qundo} の見積送付を戻しました`); } catch (e) { alert(e.message); b.disabled = false; }
  }));
}
if (VIEW === "ps") { if ($("kxPageName")) $("kxPageName").textContent = "PS管理"; renderPs(); }
if (VIEW === "trend") { if ($("kxPageName")) $("kxPageName").textContent = "傾向分析"; renderTrendV2(); }
// ===== 掲載先（2026-11-17 久野さん「どこに掲載しているかを記載する枠と、直販が見やすい場所にそれを一覧に」）=====
const KX_PLACES = ["自社の採用サイト", "コーポレートサイト", "マイナビ", "リクナビ", "キャリタス", "ワンキャリア", "Indeed", "求人ボックス", "ハローワーク", "Instagram", "X（旧Twitter）", "TikTok", "YouTube", "LINE", "会社説明会の資料", "メール・スカウト", "その他"];
function kxPlaceRow(p) {
  return `<div class="pl-row"><input class="kx-in" data-plc="where" list="kxPlaceList" value="${esc((p && p.where) || "")}" placeholder="どこ（例：採用サイト）" /><input class="kx-in" data-plc="url" value="${esc((p && p.url) || "")}" placeholder="https://（掲載しているページ）" /><input class="kx-in" data-plc="memo" value="${esc((p && p.memo) || "")}" placeholder="メモ（どのページのどこに など）" /><button type="button" class="hp-b" data-plc-del title="この行を消す" aria-label="この行を消す">×</button></div>`;
}
function kxPlaceChip(p, withMemo) {
  const lab = esc(p.where || "掲載先"); const memo = withMemo && p.memo ? ` <small>${esc(p.memo)}</small>` : "";
  return p.url ? `<a class="pl-chip" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.url)}">${lab}${memo} ↗</a>` : `<span class="pl-chip">${lab}${memo}</span>`;
}
// 掲載先一覧はカードで並べる（2026-11-17 田中さん「掲載一覧を仕上げたい」→「見た目をカード型に」）。
//   1社1枚。上に会社（ロゴ・名前・掲載日）、まん中に掲載先（どこ・ページのドメイン・メモ）、下に販売区分・受注者・CS担当
function kxPubCard(x, tab, urg) {
  if (tab === "nopl" && urg) return kxPubCardB(x);
  const ini = String(x.name || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|学校法人|公益社団法人|公益財団法人)\s*/, "").slice(0, 1) || "？";
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const pls = x.places || [];
  const plHtml = pls.length ? `<ul class="pl-cl">${pls.map((p) => {
      const h = p.url ? host(p.url) : "";
      const inner = `<span class="pl-w">${esc(p.where || "掲載先")}</span>${h ? `<span class="pl-h">${esc(h)}</span>` : ""}${p.memo ? `<span class="pl-m">${esc(p.memo)}</span>` : ""}`;
      return `<li>${p.url ? `<a class="pl-li" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.url)}">${inner}<svg class="pl-go" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></a>` : `<div class="pl-li nolink">${inner}</div>`}</li>`;
    }).join("")}</ul>`
    : urg ? `<button type="button" class="pl-addp" data-ped="${esc(x.id)}" title="掲載先を入れる"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>掲載先を入れる</button>`   // 未掲載のカードでは小さく（2026-12-03 田中さん）
    : `<button type="button" class="pl-empty" data-ped="${esc(x.id)}">まだ入っていません<span>押して入れる</span></button>`;
  const pm = String(x.publishedOn || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const pub = pm ? `${Number(pm[1]) === new Date().getFullYear() ? "" : `${pm[1]}/`}${Number(pm[2])}/${Number(pm[3])}` : "";
  //   未掲載のやばさ（urg：0〜1）で、カードの色を緑→黄→赤に寄せる（2026-12-02 皆葉さん「各案件にやばさのグラデーション」）
  //   未掲載のタブでは、カードをつかんで A・B・C の段に動かせる（urg は「納品から○日」などの目安の文字だけ。色は付けない）
  //   オンボーディング中は、受注からの日数で色を付ける：60日超え＝赤／45日超え＝黄／それ以下＝青。納品予定が来期（3月始まり）なら「来期」のスタンプ（2026-12-04 田中さん）
  let age = "", nextFy = "";
  if (tab === "onb") {
    const b0 = kxBookedOf(x), t0 = b0 ? Date.parse(String(b0).slice(0, 10) + "T00:00:00+09:00") : NaN, dd0 = Number.isFinite(t0) ? Math.floor((Date.now() - t0) / 86400000) : null;
    age = dd0 == null ? "" : dd0 > 60 ? " pl-age-r" : dd0 > 45 ? " pl-age-y" : " pl-age-b";
    const nowJ = new Date(Date.now() + 9 * 3600000), fyStart = (nowJ.getUTCMonth() + 1 >= 3 ? nowJ.getUTCFullYear() : nowJ.getUTCFullYear() - 1) + 1;   // 来期の始まり＝次の3月1日
    const dv = kxDelivDate(x); if (dv && dv >= `${fyStart}-03-01`) nextFy = `<span class="pl-nextfy" title="納品予定 ${esc(dv.replace(/-/g, "/"))}（来期）">来期</span>`;
  }
  return `<article class="pl-card ${pls.length ? "" : "none"}${urg ? " pl-mini" : ""}${age}" data-pcard="${esc(x.id)}">${nextFy}
    <div class="pl-ch"><span class="pl-lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}<b>${esc(ini)}</b></span>
      <button type="button" class="pl-co" data-pco="${esc(x.id)}" title="会社の詳しい画面を開く">${esc(x.name)}</button>
      ${pub ? `<span class="pl-pub" title="掲載日 ${esc(x.publishedOn)}">掲載 ${esc(pub)}</span>` : ""}
      ${tab === "has" ? `<button type="button" class="pl-wb${x.pubWatch ? " on" : ""}" data-pwatch="${esc(x.id)}" title="${x.pubWatch ? "要注意から外す" : "要注意に入れる"}" aria-label="${x.pubWatch ? "要注意から外す" : "要注意に入れる"}"><svg width="15" height="15" viewBox="0 0 24 24" fill="${x.pubWatch ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4.5c3-2 6 1.5 9 0s4.5-.5 5 0V14c-.5-.5-2-1.5-5 0s-6-2-9 0"/></svg></button>` : ""}
      <button type="button" class="pl-edb" data-ped="${esc(x.id)}" title="掲載先を直す・足す" aria-label="掲載先を直す・足す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg></button></div>
    ${urg ? `<div class="pl-ugl">${urg.rank ? `<select class="pl-rsel r${esc(x.pubRank || "0")}" data-prank="${esc(x.id)}" title="緊急度を選ぶ" aria-label="緊急度">${PL_RANKS.map(([k, l]) => `<option value="${k}" ${(x.pubRank || "") === k ? "selected" : ""}>${k ? `${k}：${l}` : "緊急度：未設定"}</option>`).join("")}</select>` : ""}${kxDelivBtn(x)}</div>` : `<div class="pl-ugl">${kxDelivBtn(x)}</div>`}
${urg ? kxPubStall(x) : ""}${tab === "has" ? kxPubTouch(x) : ""}
    <div class="pl-body" data-pbody="${esc(x.id)}">${plHtml}</div>
    <div class="pl-cf">${x.channel ? `<span class="pl-tag">${esc(x.channel)}</span>` : ""}<span>受注 ${esc(x.fs || "—")}</span><span>CS ${esc(x.cs || "—")}</span>${pls.length ? `<span class="pl-n">${pls.length}か所</span>` : ""}${tab === "none" ? `<button type="button" class="pl-nob" data-pnone="${esc(x.id)}" title="まだどこにも載せていない会社として、この一覧から外します">未掲載にする</button>` : tab === "nopl" && x.noPlace ? `<button type="button" class="pl-nob back" data-pnone-off="${esc(x.id)}" title="未掲載の印を外して「掲載済みで未記入」に戻します">未掲載を外す</button>` : ""}</div>
  </article>`;
}
// 未掲載のカード（B案・2026-12-06 田中さん「掲載先一覧をもっと見やすく」→ デザイン案の B）。
//   ふだんは薄く：上に会社・最終接点・納品からの日数、まん中にネクスト（種別・期日・中身1行）と理由を1行ずつ。
//   押すと、ネクストと理由を書く欄が開く（中の欄は前と同じ kxPubStall なので、保存のしかたは変わらない）
const PL_NAT = { MTG: "商談" };
function plSumHtml(x) {
  const td = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  const late = x.naDue && x.naDue < td, today = x.naDue && x.naDue === td;
  //   長いネクストは AI の1文の要約を出す（全文は押して開いた欄に）（2026-12-06 田中さん「長いネクストを1文に要約」）
  const naShow = x.na && x.naSum && x.naSumOf === x.na ? x.naSum : x.na;
  const next = x.na || x.naDue || x.naType
    ? `${x.naType ? `<span class="plb-nt">${esc(PL_NAT[x.naType] || x.naType)}</span>` : ""}${x.naDue ? `<b class="plb-nd">${esc(md(x.naDue))}</b>` : ""}${late ? '<em class="plb-late">過ぎています</em>' : today ? '<em class="plb-today">今日</em>' : ""}<span class="plb-nx"${naShow !== x.na ? ` title="${esc(x.na)}"` : ""}>${esc(naShow || "（中身が未記入）")}</span>`
    : '<span class="plb-add">＋ ネクストを書く</span>';
  return `<button type="button" class="plb-next${late ? " late" : ""}" data-popen="${esc(x.id)}" title="押すとネクストと理由を書けます">${next}</button>
    <button type="button" class="plb-why${x.pubReason ? "" : " empty"}" data-popen="${esc(x.id)}" title="押すとネクストと理由を書けます">${x.pubReason ? `理由：${esc(x.pubReason)}` : "＋ 長引いている理由を書く"}</button>`;
}
function kxPubCardB(x) {
  const ini = String(x.name || "？").replace(/^(株式会社|有限会社|合同会社|社会福祉法人|医療法人社団|医療法人|一般社団法人|一般財団法人|学校法人|公益社団法人|公益財団法人)\s*/, "").slice(0, 1) || "？";
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  const touch = x.lastReach ? `${md(new Date(Date.parse(x.lastReach) + 9 * 3600000).toISOString())}（${x.sinceReach}日前）` : "";
  const di = kxDelivInfo(x), days = di.kind === "done" && di.days != null ? di.days : null;
  const dcls = days == null ? "" : days >= 180 ? " r" : days >= 120 ? " o" : " g";
  const open = !!((window.__pub || {}).open || new Set()).has(x.id);
  const src = x.delivManual ? "手で直した日" : x.delivSheet ? "納品一覧の M列" : di.kind === "done" ? "kinXs の納品日" : "まだ納品日がありません";
  return `<article class="pl-card pl-b${open ? " pl-open" : ""}" data-pcard="${esc(x.id)}">
    <div class="plb-h"><span class="pl-lg">${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}<b>${esc(ini)}</b></span>
      <div class="plb-t"><button type="button" class="pl-co" data-pco="${esc(x.id)}" title="会社の詳しい画面を開く">${esc(x.name)}</button>
        <div class="plb-touch${!touch || x.sinceReach > 60 ? " bad" : ""}">最終接点 ${touch ? esc(touch) : "不明"}${x.lastTouchKind ? `・${esc(x.lastTouchKind)}` : ""}</div></div>
      <button type="button" class="plb-days${dcls}" data-pdeliv="${esc(x.id)}" data-pdv="${esc(di.date || kxDelivDate(x))}" title="納品日：${esc(di.date || "なし")}（${src}）
押すと納品日（予定）を直せます">${days != null ? `<b>${days}</b><small>納品から日</small>` : `<small>${esc(di.label || "納品日を入れる")}</small>`}</button></div>
    <div class="plb-dates">${(() => {
      //   受注日・納品日をはっきり出す（2026-12-06 田中さん「受注日と納品日をちゃんと入れて欲しい」）
      const ymd = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}/${Number(m[2])}/${Number(m[3])}` : ""; };
      const bk = ymd(kxBookedOf(x)), dv = kxDelivDate(x), fut = kxPubFut(x);
      return `<span><small>受注日</small>${bk ? esc(bk) : "不明"}</span><span><small>${fut ? "納品予定日" : "納品日"}</small>${dv ? esc(ymd(dv)) : "不明"}</span>`;
    })()}</div>
    <div class="plb-sum" data-psum="${esc(x.id)}">${plSumHtml(x)}</div>
    <div class="plb-edit">${kxPubStall(x)}<button type="button" class="plb-close" data-popen="${esc(x.id)}">閉じる</button></div>
    <div class="pl-body" data-pbody="${esc(x.id)}"></div>
    <div class="plb-who">${x.channel ? `${esc(x.channel)}・` : ""}受注 ${esc(x.fs || "—")}・CS ${esc(x.cs || "—")}</div>
    <div class="plb-f"><select class="pl-rsel r${esc(x.pubRank || "0")}" data-prank="${esc(x.id)}" title="緊急度を選ぶ" aria-label="緊急度">${PL_RANKS.map(([k, l]) => `<option value="${k}" ${(x.pubRank || "") === k ? "selected" : ""}>${k ? `${k}：${l.replace("緊急度 ", "")}` : "緊急度：未設定"}</option>`).join("")}</select>
      <button type="button" class="plb-ic add" style="margin-left:auto" data-ped="${esc(x.id)}" title="掲載先を入れる" aria-label="掲載先を入れる"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
      <button type="button" class="plb-ic" data-popen="${esc(x.id)}" title="ネクストと理由を書く" aria-label="ネクストと理由を書く"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
      ${x.noPlace ? `<button type="button" class="plb-ic off" data-pnone-off="${esc(x.id)}" title="未掲載の印を外して「掲載済みで未記入」に戻します" aria-label="未掲載を外す"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ""}</div>
  </article>`;
}
//   カードの「納品から○日」「納品予定 ○/○」「受注から○日」。押すと納品日（予定）を直せる（2026-12-04 田中さん「納品予定も変更できるように」）
function kxDelivBtn(x) {
  const di = kxDelivInfo(x); if (!di.label && !x.id) return "";
  const src = x.delivManual ? "手で直した日" : x.delivSheet ? "納品一覧の M列" : di.kind === "done" ? "kinXs の納品日" : "まだ納品日がありません";
  return `<button type="button" class="pl-dlv ${di.kind}" data-pdeliv="${esc(x.id)}" data-pdv="${esc(di.date || kxDelivDate(x))}" title="納品日：${esc(di.date || "なし")}（${src}）
押すと納品日（予定）を直せます">${esc(di.label || "納品日を入れる")}<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>`;
}
//   未掲載・オンボーディング中のカードに、最終接点日・接点の種類・ネクストアクション・長引いている理由（2026-12-03 田中さん）。理由はその場で書ける
function kxPubStall(x) {
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  const td = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const touch = x.lastReach ? `${md(new Date(Date.parse(x.lastReach) + 9 * 3600000).toISOString())}（${x.sinceReach}日前）` : "";
  const naLate = x.na && x.naDue && x.naDue < td;
  //   ネクストと理由は広くとって、その場で書ける（2026-12-03 田中さん「ネクストと理由をひろくとって、入力できるように」）。書いて離れたら保存
  return `<div class="pl-st">
    <div class="pl-st-t"><span class="k">最終接点</span><span class="${!touch || x.sinceReach > 60 ? "bad" : ""}">${touch ? esc(touch) : "不明"}</span>${x.lastTouchKind ? `<span class="pl-kd">${esc(x.lastTouchKind)}</span>` : ""}</div>
    <label class="pl-st-f"><span class="k">ネクスト<select class="pl-nat" data-pnat="${esc(x.id)}" aria-label="ネクストの種別">${[["", "種別"], ["MTG", "商談"], ["メール", "メール"], ["電話", "電話"], ...(x.naType && !["MTG", "メール", "電話"].includes(x.naType) ? [[x.naType, x.naType]] : [])].map(([v0, l0]) => `<option value="${esc(v0)}" ${(x.naType || "") === v0 ? "selected" : ""}>${esc(l0)}</option>`).join("")}</select><input type="date" class="pl-nad${naLate ? " bad" : ""}" data-pnad="${esc(x.id)}" value="${esc(x.naDue || "")}" title="期日" aria-label="ネクストの期日" /></span>
      <textarea class="pl-why${!x.na ? " empty" : ""}" data-pna="${esc(x.id)}" rows="2" maxlength="300" placeholder="ネクストアクションを書く（未設定）">${esc(x.na || "")}</textarea></label>
    <label class="pl-st-f"><span class="k">長引いている理由</span>
      <textarea class="pl-why" data-pwhy="${esc(x.id)}" rows="2" maxlength="200" placeholder="長引いている理由を書く">${esc(x.pubReason || "")}</textarea></label>
  </div>`;
}
// 未掲載のタブ：左に「発生済み／未掲載」、右に「未発生／未掲載」（2026-12-02 皆葉さん）。
//   やばさは人が決める（「やばさはこっちが判断。ユーザーのドラッグアンドドロップみたいに。発生済み未掲載の中でも緊急度高いものから A・B・C」）。
//   発生済み＝納品が済んで売上が立っている会社（kinXs の「納品済み」）で、未掲載の印を付けた会社。未発生＝まだ納品が済んでいなくて掲載先も無い会社。
//   発生済みのカードをつかんで A・B・C・未ランクの段に落とすと、その会社の緊急度（info.pub_rank）が変わる。カードの「納品から○日」は目安の文字だけ
//   掲載先ありのカードの「最終接点」の行。60日を超えたら赤（2026-12-09 田中さん「接点が2か月くらいとれてないユーザーをわかりやすく」）
function kxPubTouch(x) {
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  const cold = !x.lastReach || x.sinceReach > 60;
  const t = x.lastReach ? `${md(new Date(Date.parse(x.lastReach) + 9 * 3600000).toISOString())}（${x.sinceReach}日前）` : "不明";
  return `<div class="pl-touch${cold ? " bad" : ""}"><span class="k">最終接点</span><b>${esc(t)}</b>${x.lastTouchKind ? `<span class="pl-kd">${esc(x.lastTouchKind)}</span>` : ""}${cold ? '<span class="pl-cold">2か月以上なし</span>' : ""}</div>`;
}
// 掲載先ありも未掲載と同じ形に（2026-12-09 田中さん「掲載有も未掲載みたいな感じで、接点が2か月くらいとれてないユーザーをわかりやすくしてほしい」）：
//   上に「接点が2か月以上ない」（長い順・赤）、下に「2か月以内に接点あり」
function plHasHtml(list) {
  const td = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  const isCold = (x) => !x.lastReach || x.sinceReach > 60;
  const cold = list.filter(isCold).sort((a, b) => (b.lastReach ? b.sinceReach : 99999) - (a.lastReach ? a.sinceReach : 99999) || String(a.name).localeCompare(String(b.name), "ja"));
  const warm = list.filter((x) => !isCold(x));
  const todo = list.filter((x) => x.naDue && x.naDue <= td).sort((a, b) => String(a.naDue).localeCompare(String(b.naDue)));
  const lateN = todo.filter((x) => x.naDue < td).length;
  const todayHtml = todo.length ? `<section class="plb-today-box"><div class="plb-today-h"><b>今日やること</b><span>ネクストが今日・過ぎている ${todo.length}社${lateN ? `（過ぎている ${lateN}社）` : ""}</span></div>
    <div class="plb-today-g">${todo.map((x) => `<button type="button" class="plb-tc${x.naDue < td ? " late" : ""}" data-ptodo="${esc(x.id)}" title="押すとこの会社のカードへ"><span class="plb-tc-h"><b>${esc(x.name)}</b></span><span class="plb-tc-s">${x.naType ? `<span class="plb-nt">${esc(PL_NAT[x.naType] || x.naType)}</span>` : ""}<b class="plb-nd">${esc(md(x.naDue))}</b><span>${esc(x.naSum && x.naSumOf === x.na ? x.naSum : x.na || "")}</span></span></button>`).join("")}</div></section>` : "";
  const sec = (title, n, sub, arr, cls) => `<section class="pl-col pl-hsec${cls}"><div class="pl-sec">${title}<span class="pl-sec-n">${n}社</span><span class="pl-sec-s">${sub}</span></div>
    <div class="pl-hgrid">${arr.map((x) => kxPubCard(x, "has")).join("") || '<div class="pl-lane-e">当てはまる会社はありません</div>'}</div></section>`;
  //   今日やることは出さない（2026-12-09 田中さん「今日やることはいらないかも」）。未掲載・オンボーディング中には残す
  void todayHtml;
  //   要注意の枠（未掲載の「今日やること」と同じ形）。中身は手で入れる（カードの旗のボタン）（2026-12-09 田中さん「要注意の枠をつくって。手作業でいれれるように」）
  const watch = (window.__plHasAll || list).filter((x) => x.pubWatch).sort((a, b) => String(b.pubWatchAt).localeCompare(String(a.pubWatchAt)));
  const watchHtml = `<section class="plb-today-box pl-watch-box"><div class="plb-today-h"><b>要注意</b><span>${watch.length ? `${watch.length}社・手で入れた会社` : "カードの旗のボタンで、気になる会社をここに入れられます"}</span></div>
    ${watch.length ? `<div class="plb-today-g">${watch.map((x) => `<div class="plb-tc pl-wc" data-ptodo="${esc(x.id)}" role="button" tabindex="0" title="押すとこの会社のカードへ"><span class="plb-tc-h"><b>${esc(x.name)}</b><button type="button" class="pl-wc-x" data-pwatch="${esc(x.id)}" title="要注意から外す" aria-label="要注意から外す"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>
      <span class="plb-tc-s"><span class="pl-wc-t${isCold(x) ? " bad" : ""}">最終接点 ${x.lastReach ? `${esc(md(new Date(Date.parse(x.lastReach) + 9 * 3600000).toISOString()))}（${x.sinceReach}日前）` : "不明"}</span></span>
      <button type="button" class="pl-wc-m${x.pubWatchMemo ? "" : " empty"}" data-pwmemo="${esc(x.id)}" title="押すと理由を書けます">${x.pubWatchMemo ? esc(x.pubWatchMemo) : "＋ 理由を書く"}</button></div>`).join("")}</div>` : ""}</section>`;
  return `<div class="pl-cards pl-one">${watchHtml}
    ${sec('<b class="pl-cold-h">接点が2か月以上ない</b>', cold.length, "最後の接点（電話・メール・商談）から60日を超えた会社と、接点が分からない会社。長い順", cold, " cold")}
    ${sec("<b>2か月以内に接点あり</b>", warm.length, "", warm, "")}</div>`;
}
const PL_RANKS = [["A", "緊急度 高"], ["B", "緊急度 中"], ["C", "緊急度 低"], ["", "まだ決めていない"]];
function plNoplHtml(list, mode) {
  const now = Date.now(), daysOf = (d) => { const t = d ? Date.parse(String(d).slice(0, 10) + "T00:00:00+09:00") : NaN; return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86400000)) : null; };
  const bookedOf = (x) => (x.productItems || []).map((p) => p.booked).filter(Boolean).sort()[0] || "";
  //   納品一覧の M列がまだ先の日付なら「納品予定 ○/○」と出す（日数は数えない・段のいちばん下へ）
  const lab = (x) => kxDelivInfo(x).label;
  const dd = (x) => kxDelivInfo(x).days;
  const byDays = (done) => (a, b) => dd(b, done) - dd(a, done) || String(a.name).localeCompare(String(b.name), "ja");
  const done = list.filter(kxIsNopl), pre = list.filter((x) => !kxIsNopl(x)).sort(byDays(false));
  //   オンボーディング中も未掲載と同じ形（今日やること・抜けを見つける・A・B・C の段・薄いカード）にする（2026-12-07 田中さん「オンボーディング中も未掲載みたいな感じにしてほしい」）
  const onb = mode === "onb", main = onb ? pre : done;
  const lanes = PL_RANKS.map(([k, l]) => { const arr = main.filter((x) => (x.pubRank || "") === k).sort(byDays(!onb));
    return `<div class="pl-lane" data-plrank="${k}"><div class="pl-lane-h">${k ? `<span class="pl-rk r${k}">${k}</span>` : '<span class="pl-rk r0">－</span>'}<b>${l}</b><span class="pl-sec-n">${arr.length}社</span></div>
      <div class="pl-lane-b">${arr.map((x) => kxPubCard(x, "nopl", { label: lab(x), rank: true })).join("") || `<div class="pl-lane-e">${k ? `カードのプルダウンで「${k}」を選ぶと、ここに入ります` : "まだ決めていない会社はありません"}</div>`}</div></div>`; }).join("");
  //   未掲載のタブは発生済みだけ、オンボーディング中は別のタブ（2026-12-02 皆葉さん「オンボーディング中は別タブにして、未掲載だけにして」）
  //   今日やること（ネクストの期日が今日か過ぎている会社）を上に（B案・2026-12-06）。押すとその会社のカードへ
  const td = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const md = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };
  //   2026-12-27 に「タスク」へまとめて1行の案内にしたが、田中さん「以前のやつの方が良かった」で元の会社の並びに戻した。ここは1行にしない
  const todo = (window.__plAll || main).filter((x) => x.naDue && x.naDue <= td).sort((a, b) => String(a.naDue).localeCompare(String(b.naDue)) || String(a.pubRank || "Z").localeCompare(String(b.pubRank || "Z")));
  const lateN = todo.filter((x) => x.naDue < td).length;
  const todayHtml = todo.length ? `<section class="plb-today-box"><div class="plb-today-h"><b>今日やること</b><span>ネクストが今日・過ぎている ${todo.length}社${lateN ? `（過ぎている ${lateN}社）` : ""}</span></div>
    <div class="plb-today-g">${todo.map((x) => `<button type="button" class="plb-tc${x.naDue < td ? " late" : ""}" data-ptodo="${esc(x.id)}" title="押すとこの会社のカードへ"><span class="plb-tc-h">${x.pubRank ? `<span class="pl-rk r${esc(x.pubRank)}">${esc(x.pubRank)}</span>` : ""}<b>${esc(x.name)}</b></span><span class="plb-tc-s">${x.naType ? `<span class="plb-nt">${esc(PL_NAT[x.naType] || x.naType)}</span>` : ""}<b class="plb-nd">${esc(md(x.naDue))}</b><span>${esc(x.na || "")}</span></span></button>`).join("")}</div></section>` : "";
  //   抜けを見つける（押すとその会社だけ。もう一度押すと戻る）
  const gaps = window.__plGaps || {};
  const gapHtml = `<div class="plb-gaps"><span>抜けを見つける</span>${[["touch", "最終接点が不明"], ["why", "理由が空"], ["next", "ネクストが空"]].map(([k, l]) => `<button type="button" class="plb-gap${(window.__pub || {}).gap === k ? " on" : ""}" data-pgap="${k}">${l}<b>${gaps[k] || 0}</b></button>`).join("")}</div>`;
  const head = onb ? `<b>オンボーディング中</b><span class="pl-sec-n">${main.length}社</span><span class="pl-sec-s">まだ納品が済んでいない会社と、納品から60日たっていない会社。カードのプルダウンで A・B・C を選ぶ</span>`
    : `<b>発生済み／未掲載</b><span class="pl-sec-n">${done.length}社</span><span class="pl-sec-s">納品から60日以上たって、まだ掲載していない会社。カードのプルダウンで A・B・C を選ぶ</span>`;
  return `<div class="pl-cards pl-one">${todayHtml}${gapHtml}<section class="pl-col"><div class="pl-sec">${head}</div>${lanes}</section></div>`;
}
// 掲載先一覧のカードの所の高さ：画面の下まで（スマホはページごとスクロールのまま）
function plFit() {
  const el = document.querySelector("#vPubBody .pl-cards"); if (!el) return;
  if (window.innerWidth < 860) { el.style.maxHeight = ""; el.classList.remove("pl-scroll"); return; }
  const top = el.getBoundingClientRect().top + window.scrollY;
  let h = Math.max(260, window.innerHeight - top - 16);
  el.style.maxHeight = `${h}px`; el.classList.add("pl-scroll");
  // 下の余白のぶんページがまだはみ出すなら、そのぶん縮めて、ページ自体は動かないようにする
  const over = document.documentElement.scrollHeight - window.innerHeight;
  if (over > 0 && h - over >= 260) { h -= over; el.style.maxHeight = `${h}px`; }
}
if (!window.__plFitOn) { window.__plFitOn = true; window.addEventListener("resize", () => plFit()); }
async function renderPub() {
  const box = $("vPubBody"); if (!box) return;
  if ($("kxPageName")) $("kxPageName").textContent = "掲載先一覧";
  box.innerHTML = '<div class="kx-empty">読み込み中…</div>';
  let d; try { d = await api(kxUsersUrl()); } catch (e) { box.innerHTML = `<div class="kx-empty">読めませんでした：${esc(e.message)}</div>`; return; }
  const all = (d.items || []).filter((x) => !x.archived && kxHasDoc(x));
  const st = window.__pub || (window.__pub = { tab: ["has", "nopl", "onb"].includes(new URLSearchParams(location.search).get("tab")) ? new URLSearchParams(location.search).get("tab") : "has", q: "", ch: "", pl: "" });   // ホームの「未掲載」から開いたときは、そのタブで
  // 掲載先の名前をそろえる（前後の空白・全角半角の違いで別の掲載先として数えないように）
  const plKey = (w) => String(w || "").normalize("NFKC").trim() || "（名前なし）";
  const draw = () => {
    const q = st.q.trim().toLowerCase();
    const base = all.filter((x) => (!st.ch || x.channel === st.ch) && (!q || [x.name, x.cs, x.fs, ...(x.places || []).map((p) => `${p.where} ${p.url} ${p.memo}`)].join(" ").toLowerCase().includes(q)));
    // 未掲載と決めた会社は「掲載済みで未記入」から外して、別のタブに置く（2026-11-19 久野さん「未掲載を選べるようにする」）
    //   「掲載済みで未記入」は「未掲載」にまとめた（2026-12-02 皆葉さん「これは未掲載にまとめて」）。未掲載の中で、発生済み（納品済み）は左、未発生は右に分かれる
    const has = base.filter((x) => (x.places || []).length), none = base.filter((x) => !(x.places || []).length && !x.noPlace && (x.publishedOn || x.label === "利用中"));
    //   未掲載には、まだ納品が済んでいない会社（掲載先が無い）も入れる（2026-12-02 皆葉さん「納品中（未発生）／未掲載」）
    const nopl = base.filter((x) => kxIsNopl(x) || kxIsOnb(x));
    if (st.tab === "none") st.tab = "nopl";
    if (st.tab === "all") st.tab = "has";   // 「すべて」のタブはなくした（2026-12-02 皆葉さん「すべてもいらない」）
    // 掲載先ごとの社数（2026-11-17 田中さん「掲載先ごとの社数もだしたい」）。1社が同じ掲載先を2行入れても1社と数える。
    //   押すとその掲載先の会社だけにしぼる（もう一度押すと戻る）
    const cnt = new Map(); for (const x of base) for (const k of new Set((x.places || []).map((p) => plKey(p.where)))) cnt.set(k, (cnt.get(k) || 0) + 1);
    //   「その他」はいちばん後ろ（2026-12-02 皆葉さん「その他は一番うしろでいいな」）。ほかは社数の多い順
    const cntList = [...cnt.entries()].sort((a, b) => (a[0] === "その他") - (b[0] === "その他") || b[1] - a[1] || a[0].localeCompare(b[0], "ja"));
    if (st.pl && !cnt.has(st.pl)) st.pl = "";
    let list = st.tab === "has" ? has : st.tab === "none" ? none : st.tab === "nopl" ? nopl.filter(kxIsNopl) : st.tab === "onb" ? nopl.filter(kxIsOnb) : base;
    //   未掲載：抜けの数と、押したときのしぼりこみ（B案・2026-12-06）
    if (st.tab === "nopl" || st.tab === "onb") {   // オンボーディング中も同じ（2026-12-07）
      const gapOf = { touch: (x) => !x.lastReach, why: (x) => !x.pubReason, next: (x) => !x.na && !x.naDue };
      window.__plGaps = Object.fromEntries(Object.entries(gapOf).map(([k, f]) => [k, list.filter(f).length]));
      window.__plAll = list;
      if (st.gap && gapOf[st.gap]) list = list.filter(gapOf[st.gap]);
    }
    if (st.tab === "has") window.__plHasAll = has;   // 要注意の枠は、掲載先のしぼりこみに関係なく全部出す（2026-12-09）
    if (!st.open) st.open = new Set();
    // 掲載先ありは、まず掲載先ごとの社数をカードで出す（2026-11-19 久野さん「掲載先ごとの社数をメインの画面にする」）。
    //   カードを押すと、その掲載先に載せている会社のカードになる。会社名で探しているときは、すぐ会社のカードを出す
    //   掲載先ごとの社数はカードでなくタブにして、選んだ掲載先の会社を下に並べる（2026-12-02 皆葉さん「これはタブにしてもらって。企業一覧が下に出てくるイメージ」）
    const tilesMode = false;
    const PIN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>';
    const tilesHtml = () => { const max = cntList[0] ? cntList[0][1] : 1;
      return `<div class="pl-cards pl-tiles">${cntList.map(([k, n]) => { const cos = has.filter((x) => (x.places || []).some((p) => plKey(p.where) === k)).map((x) => x.name);
        return `<button type="button" class="pl-tile" data-psel="${esc(k)}" title="${esc(k)} に載せている会社を見る"><span class="pl-tile-h"><span class="pl-tile-ic">${PIN}</span><span>${esc(k)}</span></span><span class="pl-tile-n">${n}<small>社</small></span><span class="pl-tile-bar"><i style="width:${Math.max(4, Math.round(n / max * 100))}%"></i></span><span class="pl-tile-co">${esc(cos.slice(0, 3).join("・"))}${cos.length > 3 ? ` ほか${cos.length - 3}社` : ""}</span></button>`; }).join("")}</div>`; };
    if (st.pl) list = list.filter((x) => (x.places || []).some((p) => plKey(p.where) === st.pl));
    list.sort((a, b) => String(b.publishedOn || "").localeCompare(String(a.publishedOn || "")) || String(a.name).localeCompare(String(b.name), "ja"));
    const chs = [...new Set(all.map((x) => x.channel).filter(Boolean))];
    box.innerHTML = `<div class="pl-tools"><div class="kx-seg">${[["has", `掲載先あり（${has.length}）`], ["nopl", `未掲載（${nopl.filter(kxIsNopl).length}）`], ["onb", `オンボーディング中（${nopl.filter(kxIsOnb).length}）`]].map(([k, l]) => `<button type="button" class="${st.tab === k ? "on" : ""}" data-pt="${k}">${l}</button>`).join("")}</div>
      ${chs.length ? `<select class="kx-in" data-pch style="width:auto"><option value="">販売区分：すべて</option>${chs.map((c) => `<option ${st.ch === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>` : ""}
      <label class="pl-q" title="会社名・掲載先・担当で探す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input data-pq placeholder="会社名・掲載先・担当" value="${esc(st.q)}" aria-label="会社名・掲載先・担当で探す" /></label><button type="button" class="pl-xl" data-pxl title="いま出している会社を、Excel で開ける表（CSV）で書き出します"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/></svg>Excel で書き出す</button><button type="button" class="pl-xl" data-psync title="納品一覧（DOC_アチコチバース（年間））の M列（納品日）をいま読み直します。ふだんは1時間ごとに自動で読み直しています"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>納品一覧を読み直す</button></div>
      ${tilesMode ? tilesHtml() : st.tab === "has" && cntList.length ? `<div class="pl-ptabs" role="tablist"><button type="button" class="pl-ptab ${!st.pl ? "on" : ""}" data-psel="">すべて<b>${has.length}</b></button>${cntList.map(([k, n]) => `<button type="button" class="pl-ptab ${st.pl === k ? "on" : ""}" data-psel="${esc(k)}" title="${esc(k)} に載せている会社だけを出す">${PIN}<span>${esc(k)}</span><b>${n}</b></button>`).join("")}</div>` : cntList.length && st.tab === "all" ? `<div class="pl-stat"><span class="pl-stat-h">掲載先ごとの社数</span>${cntList.map(([k, n]) => `<button type="button" class="pl-sc ${st.pl === k ? "on" : ""}" data-psel="${esc(k)}" title="${esc(k)} に載せている会社だけを出す"><span>${esc(k)}</span><b>${n}</b>社</button>`).join("")}${st.pl ? `<button type="button" class="pl-sc-clr" data-psel="">しぼりこみを外す</button>` : ""}</div>` : ""}
      ${tilesMode ? "" : (st.tab === "nopl" || st.tab === "onb") && list.length ? plNoplHtml(list, st.tab) : st.tab === "has" && list.length ? plHasHtml(list) : `<div class="pl-cards">${list.length ? list.map((x) => kxPubCard(x, st.tab)).join("") : `<div class="kx-empty" style="grid-column:1/-1">${st.tab === "has" ? "まだ掲載先が入っている会社はありません。会社の詳しい画面の「掲載先」で入れてください" : st.tab === "nopl" ? "未掲載にした会社はありません。「掲載済みで未記入」のカードの［未掲載にする］で入ります" : "当てはまる会社はありません"}</div>`}</div>`}`;
    box.querySelectorAll("[data-pt]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.pt; st.pl = ""; st.top = 0; draw(); }));
    const ch = box.querySelector("[data-pch]"); if (ch) ch.addEventListener("change", () => { st.ch = ch.value; st.top = 0; draw(); });
    //   納品一覧の M列をいま読み直す（2026-12-04 田中さん。ふだんは1時間ごと）
    box.querySelector("[data-psync]")?.addEventListener("click", async (e) => { const b = e.currentTarget; b.disabled = true; const t0 = b.lastChild.textContent; b.lastChild.textContent = "読み直しています…";
      try { await api("/api/kinxs/autorenew-sync", { method: "POST", body: "{}" }); if (window.kbToast) window.kbToast("納品一覧を読み直しました"); renderPub(); }
      catch (err) { alert(`読み直せませんでした：${err.message}`); b.disabled = false; b.lastChild.textContent = t0; } });
    // Excel で書き出す（2026-11-20 皆葉さん「掲載先一覧の掲載企業を一覧でエクセルで書き出したい」）。
    //   いま出しているタブ・しぼりこみのままの会社を、掲載先1か所ずつ1行で（掲載先が無い会社も1行）。Excel でそのまま開ける CSV（BOM 付き）
    box.querySelector("[data-pxl]").addEventListener("click", () => {
      const rows = [];
      for (const x of list) {
        const pls = (x.places || []).filter((p) => !st.pl || plKey(p.where) === st.pl);
        const head = [x.name, x.channel || "", x.fs || "", x.cs || "", x.label || "", x.publishedOn || "", x.noPlace ? "未掲載" : (x.places || []).length ? "掲載先あり" : "未記入"];
        if (!pls.length) rows.push([...head, "", "", ""]);
        for (const p of pls) rows.push([...head, p.where || "", p.url || "", p.memo || ""]);
      }
      const tabName = { has: "掲載先あり", none: "掲載済みで未記入", nopl: "未掲載", all: "すべて" }[st.tab] || "";
      const d0 = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
      kpCsv(`掲載先一覧_${tabName}${st.pl ? `_${st.pl}` : ""}_${d0}.csv`, ["会社名", "販売区分", "受注者", "CS担当", "フェーズ", "掲載日", "掲載の状態", "掲載先", "URL", "メモ"], rows);
      if (window.kbToast) window.kbToast(`${list.length}社を書き出しました`);
    });
    const qi = box.querySelector("[data-pq]"); let t = null; qi.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { st.q = qi.value; st.top = 0; draw(); const n = box.querySelector("[data-pq]"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    box.querySelectorAll("[data-pco]").forEach((b) => b.addEventListener("click", () => openDetail(b.dataset.pco)));
    //   B案のカード：押すとネクストと理由を書く欄を開く・閉じる。開いたままは描き直しても覚えておく
    const openCard = (id, on) => { const c = box.querySelector(`[data-pcard="${CSS.escape(id)}"]`); if (!c) return; const v = on == null ? !c.classList.contains("pl-open") : on;
      c.classList.toggle("pl-open", v); if (v) { st.open.add(id); const ta = c.querySelector("[data-pna]"); if (ta && !ta.value) ta.focus(); } else st.open.delete(id); };
    box.querySelectorAll("[data-popen]").forEach((b) => b.addEventListener("click", () => openCard(b.dataset.popen)));
    const refreshSum = (id) => { const x = all.find((y) => y.id === id); const sum = box.querySelector(`[data-psum="${CSS.escape(id)}"]`); if (!x || !sum) return; sum.innerHTML = plSumHtml(x); sum.querySelectorAll("[data-popen]").forEach((b) => b.addEventListener("click", () => openCard(b.dataset.popen))); };
    //   長いネクスト（46文字以上）を1文に要約してもらう（同じ文はサーバーが覚えている）
    const reqSums = (arr) => { const need = arr.filter((x) => String(x.na || "").length > 45 && x.naSumOf !== x.na && x.naSumTry !== x.na); if (!need.length) return;
      need.forEach((x) => { x.naSumTry = x.na; });
      api("/api/kinxs/na-sum", { method: "POST", body: JSON.stringify({ items: need.map((x) => ({ id: x.id, text: x.na })) }) })
        .then((r) => { for (const x of need) { const sm = r && r.sums && r.sums[x.id]; if (sm) { x.naSum = sm; x.naSumOf = x.naSumTry; refreshSum(x.id); } } }).catch(() => {}); };
    if (st.tab === "nopl") reqSums(list);
    box.querySelectorAll("[data-pgap]").forEach((b) => b.addEventListener("click", () => { st.gap = st.gap === b.dataset.pgap ? "" : b.dataset.pgap; st.top = 0; draw(); }));
    box.querySelectorAll("[data-ptodo]").forEach((b) => b.addEventListener("click", () => { const id = b.dataset.ptodo; if (st.gap) { st.gap = ""; draw(); }
      const c = box.querySelector(`[data-pcard="${CSS.escape(id)}"]`); if (!c) return; c.scrollIntoView({ block: "center", behavior: "smooth" }); openCard(id, true); c.classList.add("plb-flash"); setTimeout(() => c.classList.remove("plb-flash"), 1600); }));
    box.querySelectorAll("[data-psel]").forEach((b) => b.addEventListener("click", () => { st.pl = st.pl === b.dataset.psel ? "" : b.dataset.psel; st.top = 0; draw(); }));
    box.querySelectorAll("[data-ped]").forEach((b) => b.addEventListener("click", () => editCard(b.dataset.ped)));
    //   発生済み・未掲載のカードのプルダウンで緊急度 A・B・C を選ぶ（2026-12-02 皆葉さん「プルダウンで選んでく感じがいいかも」。前はドラッグ）
    box.querySelectorAll("[data-prank]").forEach((sel) => sel.addEventListener("change", async () => {
      const id = sel.dataset.prank, rk = sel.value, x = all.find((y) => y.id === id); if (!x) return;
      const old = x.pubRank || ""; x.pubRank = rk; draw();   // 先に段を動かして、失敗したら戻す
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: { pub_rank: rk } }) }); if (window.kbToast) window.kbToast(`${x.name} を${rk ? `「${rk}」` : "未設定"}にしました`); }
      catch (err) { x.pubRank = old; draw(); alert(`変えられませんでした：${err.message}`); }
    }));
    //   要注意に入れる・外す（2026-12-09 田中さん）。入れるときに理由を聞く（空でもよい）
    box.querySelectorAll("[data-pwatch]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation(); const id = b.dataset.pwatch, x = all.find((y) => y.id === id); if (!x) return;
      const on = !x.pubWatch; let memo = x.pubWatchMemo || "";
      if (on) { const m = window.prompt(`${x.name} を要注意に入れます。理由（空でもかまいません）`, memo); if (m === null) return; memo = m.trim().slice(0, 200); }
      const old = { w: x.pubWatch, m: x.pubWatchMemo, a: x.pubWatchAt }; x.pubWatch = on; x.pubWatchMemo = on ? memo : ""; x.pubWatchAt = on ? new Date().toISOString() : ""; draw();
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: on ? { pub_watch: true, pub_watch_memo: memo } : { pub_watch: false } }) }); if (window.kbToast) window.kbToast(on ? `${x.name} を要注意に入れました` : `${x.name} を要注意から外しました`); }
      catch (err) { x.pubWatch = old.w; x.pubWatchMemo = old.m; x.pubWatchAt = old.a; draw(); alert(`変えられませんでした：${err.message}`); }
    }));
    box.querySelectorAll("[data-pwmemo]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation(); const id = b.dataset.pwmemo, x = all.find((y) => y.id === id); if (!x) return;
      const m = window.prompt(`${x.name} を要注意にしている理由`, x.pubWatchMemo || ""); if (m === null) return;
      const old = x.pubWatchMemo; x.pubWatchMemo = m.trim().slice(0, 200); draw();
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: { pub_watch_memo: x.pubWatchMemo } }) }); }
      catch (err) { x.pubWatchMemo = old; draw(); alert(`書けませんでした：${err.message}`); }
    }));
    //   納品日（予定）を直す：押すと日付の欄に変わる。空にすると手で直した日を消して、納品一覧・kinXs の日に戻す（2026-12-04 田中さん）
    box.querySelectorAll("[data-pdeliv]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation(); const id = b.dataset.pdeliv, x = all.find((y) => y.id === id); if (!x) return;
      const inp = document.createElement("input"); inp.type = "date"; inp.className = "pl-dlv-in"; inp.value = b.dataset.pdv || ""; inp.setAttribute("aria-label", "納品日（予定）");
      b.replaceWith(inp); inp.focus(); try { inp.showPicker && inp.showPicker(); } catch {}
      let done = false;
      const finish = async (save) => { if (done) return; done = true; const v = inp.value;
        if (save && v !== (b.dataset.pdv || "")) {
          try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: { deliv_on: v } }) }); x.delivManual = v; if (window.kbToast) window.kbToast(`${x.name} の納品日を${v ? ` ${v.replace(/-/g, "/")} に` : "元に"}しました`); }
          catch (err) { alert(`保存できませんでした：${err.message}`); }
        }
        draw(); };   // 並び・タブ（オンボーディング中か未掲載か）も日付で変わるので描き直す
      inp.addEventListener("change", () => finish(true)); inp.addEventListener("blur", () => finish(true)); inp.addEventListener("keydown", (ev) => { if (ev.key === "Escape") finish(false); if (ev.key === "Enter") finish(true); });
    }));
    //   長引いている理由・ネクスト（中身と期日）：書いて離れたら保存（2026-12-03 田中さん）
    const saveSt = async (id, body, ok, apply) => { const x = all.find((y) => y.id === id); if (!x) return;
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }); apply(x); if (window.kbToast) window.kbToast(`${x.name} の${ok}を保存しました`);
        //   B案のカードの1行の要約も書きかえる（開いた欄はそのまま）。ネクストが長くなったら要約も作り直す
        refreshSum(id); reqSums([x]); }
      catch (err) { alert(`保存できませんでした：${err.message}`); } };
    box.querySelectorAll("[data-pwhy]").forEach((inp) => inp.addEventListener("change", () => { const v = inp.value.trim(); saveSt(inp.dataset.pwhy, { info: { pub_reason: v } }, "理由", (x) => { x.pubReason = v; }); }));
    box.querySelectorAll("[data-pna]").forEach((inp) => inp.addEventListener("change", () => { const v = inp.value.trim(); inp.classList.toggle("empty", !v); saveSt(inp.dataset.pna, { na_text: v }, "ネクスト", (x) => { x.na = v; }); }));
    //   種別はプルダウン（商談・メール・電話）（2026-12-03 田中さん）。商談は kinXs の種別「MTG」として残す
    box.querySelectorAll("[data-pnat]").forEach((sel) => sel.addEventListener("change", () => { const v = sel.value; saveSt(sel.dataset.pnat, { na_type: v }, "ネクストの種別", (x) => { x.naType = v; }); }));
    box.querySelectorAll("[data-pnad]").forEach((inp) => inp.addEventListener("change", () => { const v = inp.value; saveSt(inp.dataset.pnad, { na_at: v ? `${v}T09:00` : "" }, "ネクストの期日", (x) => { x.naDue = v; }); }));
    // 未掲載にする／外す：その会社の info.no_place だけを書きかえる
    const setNo = async (id, on, btn) => { const x = all.find((y) => y.id === id); if (!x) return; btn.disabled = true;
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: { no_place: on } }) }); x.noPlace = on; if (window.kbToast) window.kbToast(`${x.name} を${on ? "未掲載にしました" : "未掲載から外しました"}`); draw(); }
      catch (e) { btn.disabled = false; alert(`保存できませんでした：${e.message}`); } };
    box.querySelectorAll("[data-pnone]").forEach((b) => b.addEventListener("click", () => setNo(b.dataset.pnone, true, b)));
    box.querySelectorAll("[data-pnone-off]").forEach((b) => b.addEventListener("click", () => setNo(b.dataset.pnoneOff, false, b)));
    // 画面は固定して、カードの所だけスクロール（2026-11-17 田中さん「画面固定でスクロールできるようにしたい」）。
    //   描き直しても見ていた位置に戻す（先に高さを決めてから位置を戻す。逆だと一番上に戻ってしまう）
    const cards = box.querySelector(".pl-cards");
    if (cards) { plFit(); cards.scrollTop = st.top || 0; cards.addEventListener("scroll", () => { st.top = cards.scrollTop; }, { passive: true }); }
  };
  // 一覧のカードの中で、そのまま掲載先を直す・足す（2026-11-17 田中さん「一覧からそのまま掲載先をいれられるように」）。
  //   会社の詳しい画面と同じ入れ方（どこ・URL・メモ、×で行を消す）。保存はその会社の掲載先だけを書きかえる
  const editCard = (id) => {
    const x = all.find((y) => y.id === id); const card = box.querySelector(`[data-pcard="${CSS.escape(id)}"]`); if (!x || !card) return;
    const body = card.querySelector("[data-pbody]"); if (!body || card.classList.contains("editing")) return;
    card.classList.add("editing");
    // 「どこ」の候補（マイナビ・Indeed など）。詳しい画面を開いていないときは、ここで1つだけ用意する
    if (!document.getElementById("kxPlaceList")) document.body.insertAdjacentHTML("beforeend", `<datalist id="kxPlaceList">${KX_PLACES.map((t) => `<option value="${esc(t)}"></option>`).join("")}</datalist>`);
    body.innerHTML = `<div data-plc-rows>${((x.places || []).length ? x.places : [{}]).map((p) => kxPlaceRow(p)).join("")}</div>
      <div class="pl-eact"><button type="button" class="hp-b" data-plc-add style="margin-right:auto">＋ 追加</button><button type="button" class="hp-b" data-pcancel>やめる</button><button type="button" class="kx-btn kx-pri" data-psave>保存</button></div>`;
    const rowsBox = body.querySelector("[data-plc-rows]");
    const wire = () => rowsBox.querySelectorAll("[data-plc-del]").forEach((b) => { b.onclick = () => { b.closest(".pl-row").remove(); if (!rowsBox.querySelector(".pl-row")) { rowsBox.insertAdjacentHTML("beforeend", kxPlaceRow({})); wire(); } }; });
    wire();
    body.querySelector("[data-plc-add]").addEventListener("click", () => { rowsBox.insertAdjacentHTML("beforeend", kxPlaceRow({})); wire(); const ins = rowsBox.querySelectorAll('[data-plc="where"]'); if (ins.length) ins[ins.length - 1].focus(); });
    body.querySelector("[data-pcancel]").addEventListener("click", () => draw());
    const first = rowsBox.querySelector('[data-plc="where"]'); if (first && !first.value) first.focus();
    body.querySelector("[data-psave]").addEventListener("click", async (ev) => {
      const rows = [...rowsBox.querySelectorAll(".pl-row")].map((r) => ({ where: r.querySelector('[data-plc="where"]').value.trim(), url: r.querySelector('[data-plc="url"]').value.trim(), memo: r.querySelector('[data-plc="memo"]').value.trim() })).filter((p) => p.where || p.url);
      const bad = rows.find((p) => p.url && !/^https?:\/\//i.test(p.url)); if (bad) { alert(`URL は https:// から入れてください（${bad.url}）`); return; }
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = "保存中…";
      try {
        const rs = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ info: { places: rows, ...(rows.length && x.noPlace ? { no_place: false } : {}) } }) });
        // 掲載先を初めて入れたら、サーバーが手前の段（キックオフ・検収書・納品メール）も済みにする。そのことを知らせる（2026-11-20）
        const adv = (rs && rs.advanced) || [];
        lsData = null;   // ホーム・担当企業の段階も、次に開いたとき読み直す（掲載・利用中に進んだのが出るように）
        x.places = rows; if (rows.length) x.noPlace = false; if (adv.length) { x.published = true; if (!x.publishedOn) x.publishedOn = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
        if (window.kbToast) window.kbToast(adv.length ? (adv.some((k) => k !== "掲載") ? `${x.name} を掲載済みにして、${adv.filter((k) => k !== "掲載").join("・")}も済みにしました` : `${x.name} を掲載済みにしました`) : `${x.name} の掲載先を保存しました`);
        draw();
      } catch (e) { btn.disabled = false; btn.textContent = "保存"; alert(`保存できませんでした：${e.message}`); }
    });
  };
  draw();
}
if (VIEW === "pub") renderPub();
if (VIEW === "mine") renderMine();
// ===== 担当企業（2026-11-20 久野さん「自分のもってる企業って何社か、どのような状況か、ぱっとみれるようにしたい」）=====
//   CS 担当で絞った会社を、キックオフ・検収書・納品メール・掲載の状況で数えて、押すとその会社を並べる。タスクはホームのタスクと同じもの
//   ホームでは要アクションの下にも同じものを出す（opts.home。会社の一覧はホームがもう読んでいるものを使う）（2026-11-24 田中さん）
// ===== 会社のステージ（2026-11-25 田中さん「ステージをそろえたい」）=====
//   受注 → キックオフ設定 → キックオフ実施 → 検収書回収 → 納品メール回収 → オンボーディング中 → 要確認 → 掲載・利用中
//   担当企業の流れ（ホーム・担当企業の画面）と、企業モーダルの「いまどこ？」の道のりは、どちらもこれを使う。
//   前の5つは「済んだら次へ」。納品メールのあとは、掲載・利用が確認できたら「掲載・利用中」、できていなければ
//   納品から2か月（60日）は「オンボーディング中」、2か月を過ぎたら「要確認」（2026-12-07 から掲載先一覧と同じ決め方）
const KX_STAGES = [
  // 箱は「まだ終わっていないこと」で呼ぶ（2026-11-27 久野さん「箱の数字がそのまま、今やるべき対応の量になるように」）。
  //   1社は必ず1つの箱だけ。上から順に、まだ済んでいない最初のことで決める。tag＝小さな見出し、cond＝入る条件、next＝次のアクション
  { k: "s0", l: "受注", c: "#0d5b47" },
  { k: "s1", done: "受注済み", l: "キックオフ未設定", c: "#E0A100", tag: "受注後", cond: "受注済み／キックオフ日程が未登録", next: "日程調整の連絡" },
  { k: "s2", done: "キックオフ設定済み", l: "キックオフ未実施", c: "#D9730D", tag: "キックオフ", cond: "キックオフ設定済み／実施日が未登録", next: "キックオフ実施・実施登録" },
  { k: "s3", done: "キックオフ実施済み", l: "利用スケジュール未確定", c: "#C43D3D", tag: "スケジュール", cond: "キックオフ実施済み／利用スケジュール（掲載予定日）が未確定", next: "利用時期のヒアリング" },
  { k: "s4", done: "利用スケジュール確定済み", l: "検収書未回収", c: "#2F6FD6", tag: "納品手続き", cond: "利用スケジュール確定済み／検収書が未回収", next: "検収書の回収" },
  { k: "s5", done: "検収書回収済み", l: "納品メール未回収", c: "#6B4FB8", tag: "納品手続き", cond: "検収書回収済み／納品メールが未回収", next: "納品メールの送付・回収" },
  //   s6（前の「納品メール回収済」）は要確認にまとめた。手で s6 にしていた会社も要確認として扱う
  { k: "s6", l: "要確認", c: "#B4441F", hide: true },
  { k: "s7", done: "納品メール回収済み", l: "要確認", c: "#B4441F", tag: "要フォロー", cond: "納品メール回収済み／掲載先一覧に掲載先がなく、納品から60日以上（掲載先一覧の未掲載）", next: "掲載時期の確認連絡" },
  { k: "s8", done: "掲載予定日決定済み", l: "オンボーディング中", c: "#1E7A8C", tag: "掲載準備", cond: "納品メール回収済み／掲載先一覧に掲載先がなく、納品から60日たっていない（納品日がまだ先も）", next: "掲載準備の支援" },
  { k: "s9", done: "掲載先登録済み", l: "掲載・利用中", c: "#1d9e75", tag: "ゴール", cond: "掲載先一覧に掲載先が1つ以上登録済み", next: "運用フォロー", goal: true },
];
const KX_STAGES_SHOW = KX_STAGES.filter((g) => !g.hide);   // 箱・選択肢に出す段（s6 は出さない）
//   来期の予定か：納品（予定）日が次の期の始まり（3月1日）以降。掲載先一覧の「来期」のスタンプと同じ決め方
function kxNextFy(x) {
  const nowJ = new Date(Date.now() + 9 * 3600000), fy = (nowJ.getUTCMonth() + 1 >= 3 ? nowJ.getUTCFullYear() : nowJ.getUTCFullYear() - 1) + 1;
  const dv = kxDelivDate(x); return !!dv && dv >= `${fy}-03-01`;
}
function kxStageInfo(x) {
  const pub = !!(x.published || x.publishedOn || (x.places || []).length) || /^活用：(公開掲載|限定公開)/.test(String(x.usage || ""));
  // キックオフの実施日が入っていて、その日が今日以前なら、実施済み（設定も済み）。道のりの「キックオフ」で実施日を入れたら、すぐ次の段へ進む（2026-11-25 田中さん「キックオフ実施済みにしたらすぐに反映させてほしい」）
  const today0 = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  //   今日の日付が入っているだけでは、まだ実施済みにしない（朝の時点で「利用スケジュール未確定」に進んでいた・2026-12-01 田中さん「まだキックオフ未実施なのに」）。
  //   今日のときは、その日に kinbot の記録（CS連携のキックオフ・ユーザーフォローの議事録）が入ったら実施済み（2026-12-01 田中さん。
  //   予定の時刻で決めると、キックオフの日を手で入れた会社は時刻が分からず翌日まで未実施のままだったため）。記録が無ければ明日から
  const koDay = String(x.kickoffOn || "").slice(0, 10);
  const koDoneDate = !!koDay && (koDay < today0 || (koDay === today0 && !!x.kickoffDone));
  const koNotDone = !koDoneDate && ((x.actions || []).some((a) => a.kind === "キックオフ未実施") || (x.label === "フォローMTG設定済" && !x.followDone));
  const koAct = (x.actions || []).find((a) => a.kind === "キックオフ未実施");
  const koSet = !koNotDone || !!x.kickoffClear || !!koDay || !!x.kickoffPlan || (koAct && koAct.ko && koAct.ko !== "未設定");   // キックオフの日が入っていれば「設定済み」（まだ実施前なら キックオフ未実施）
  // 初期費用なし（アチコチパースだけなど）は検収書が要らないので、検収書回収は飛ばして済みにする（2026-11-25 田中さん）
  const kenSkip = x.initFee === false;
  const kenReal = !!x.delivered || String(x.kenshuSt || x.kenshu || "").startsWith("回収済み") || x.kenshuSt === "対象外" || !!x.kenshuNa;
  const ken = kenSkip || !!x.delivered || String(x.kenshuSt || x.kenshu || "").startsWith("回収済み") || x.kenshuSt === "対象外" || !!x.kenshuNa;
  // 納品メール：送付済みのほか、2026年10月より前に受注して納品済みとみなす会社（delivered で ksMonth が空）は対象外＝済み（担当企業の前の数え方と同じ）
  const mail = String(x.mail || "").startsWith("送付済み") || (!!x.delivered && !x.ksMonth);
  //   利用スケジュール：納品の予定月が決まっているか。先の段（検収書・納品メール・掲載）が済んでいれば済み
  const planSet = !!(x.kenshuMonth || x.deliveryMonth) || kenReal || mail || pub;
  const done = [!!(x.booked || x.docBooked), koSet, !koNotDone, planSet, ken, mail];
  // 受注日が入っていなくても、先の段が済んでいれば受注は済み
  if (!done[0] && done.slice(1).some(Boolean)) done[0] = true;
  let i = done.findIndex((v) => !v);
  const mOn = x.mailOn || (mail ? x.deliveredOn : "");   // 送った日が分からないときは納品日をめやすに
  const mailDays = mOn ? Math.floor((Date.now() - Date.parse(String(mOn).slice(0, 10) + "T00:00:00+09:00")) / 86400000) : null;
  //   掲載の予定日が過ぎてもまだ掲載していない → 要確認。予定日がまだ先で、2か月（60日）以内に接点がある → オンボーディング中
  const planPast = !!x.usePlanOn && String(x.usePlanOn).slice(0, 10) < today0;
  const touch60 = !!x.lastTouch && x.sinceTouch != null && x.sinceTouch <= 60;
  //   （前は、掲載・利用中は掲載先一覧に URL がある会社だけだった〔2026-11-26〕。2026-12-06 から掲載先が1つでもあれば掲載・利用中）
  //   掲載した印・掲載先（URL なし）・活用の公開掲載だけの会社は、2か月以内に接点があればオンボーディング中、なければ要確認
  const pubUrl = (x.places || []).some((p) => /^https?:\/\//i.test(String((p && p.url) || "")));
  //   掲載先が1つでもあれば（URL が無くても・前の段が残っていても）掲載・利用中（2026-12-06 田中さん「掲載先が一つでもあればそのステージに移す」）。
  //   掲載先一覧の「掲載先あり」と同じ数え方にそろえる（前は URL がある会社だけで、掲載先一覧と数が合わなかった）
  const hasPlace = (x.places || []).some((p) => p && (p.where || p.url));
  if (hasPlace) { i = 9; done.fill(true); }
  //   納品メールまで済んで掲載先が無い会社は、掲載先一覧と同じ決め方で分ける（2026-12-07 田中さん「オンボーディング中の数も違う。掲載先一覧が正しい」）：
  //   納品から60日たっていない（納品日がまだ先も）→ オンボーディング中、60日以上 → 要確認（＝掲載先一覧の未掲載）
  const oldI = i < 0 ? (planPast ? 7 : pub ? (touch60 ? 8 : 7) : (x.usePlanOn && touch60) ? 8 : mailDays != null && mailDays >= 60 ? 7 : 6) : i;
  if (i < 0) i = kxPubDone(x) ? 7 : 8;
  //   要確認のうち、前の「要確認」の決まり（納品メールから2か月・予定日を過ぎた・URL なしで2か月接点なし）に当たる会社は alert（箱に「うち〇社」と赤で出す）
  const alert = i === 7 && oldI === 7;
  //   来期（次の3月1日から）に納品・利用の予定の会社は、まだ掲載していなければ「利用スケジュール未確定」に入れる（2026-12-07 田中さん「利用スケジュール未確定に来期予定を入れて欲しい」）。
  //   箱には「うち来期予定 〇社」と出す
  const nextFy = kxNextFy(x) && !hasPlace && i >= 4 && i <= 8;
  if (nextFy) { i = 3; for (let j = 3; j < done.length; j++) done[j] = false; }
  if (i === 6) i = 7;   // 前の「納品メール回収済」は要確認にまとめる（2026-11-27 久野さん）
  // 手で決めた段階があれば、それを使う（下げることもできる）
  let mi = /^s[1-9]$/.test(String(x.stageManual || "")) ? Number(String(x.stageManual).slice(1)) : 0;
  if (mi === 6) mi = 7;
  if (mi) return { i: mi, auto: i, manual: true, done: done.map((v, j) => j < mi), pub, mailDays, kenSkip, planPast, touch60, alert: mi === 7 && alert };
  return { i, done, pub, pubUrl, hasPlace, mailDays, kenSkip, planPast, touch60, alert, nextFy };
}
const kxStageOf = (x) => kxStageInfo(x).i;
// 一覧の会社の下に出す一言（その段で何を待っているか）
function kxStageNote(x, gi) {
  const si = kxStageInfo(x);
  if (gi === 0) return "受注日がまだ入っていません";
  if (gi === 1) return "キックオフ未設定（カレンダーのキックオフの予定も CS 連携もありません）";
  if (gi === 2) { const a = (x.actions || []).find((a0) => a0.kind === "キックオフ未実施"); return (a && a.detail) || "キックオフ（確認MTG）の予定はあるが、まだ実施していません"; }
  if (gi === 3 && kxStageInfo(x).nextFy) return `来期の利用予定（納品予定 ${kxDelivDate(x).replace(/-/g, "/")}）`;
  if (gi === 3) return "利用（納品）の予定月がまだ決まっていません";
  if (gi === 4 && x.initFee === false) return `初期費用なし（検収書は不要）${x.kenshuMonth || x.deliveryMonth ? `・利用予定 ${Number(String(x.kenshuMonth || x.deliveryMonth).slice(5))}月` : ""}`;
  if (gi === 4) return `検収書：${x.kenshuSt || x.kenshu || "未回収"}${x.ksMonth ? `・回収予定 ${Number(x.ksMonth.slice(5))}月` : ""}`;
  if (gi === 5) return `納品メール：${x.mail || "未送付"}`;
  if ((gi === 6 || gi === 7) && !si.alert) return `納品メールから${si.mailDays != null ? `${si.mailDays}日` : "—"}・掲載・利用はまだ確認できていません`;
  if (gi === 7 && si.pub && !si.hasPlace && !si.planPast) return `掲載先一覧に掲載先がなく、2か月以上接点がありません（最後の接点 ${x.lastTouch ? `${x.sinceTouch}日前` : "なし"}）`;
  if (gi === 7 && si.planPast) return `掲載の予定日（${String(x.usePlanOn).slice(5, 10).replace("-", "/")}）を過ぎても、掲載・利用が確認できていません`;
  if (gi === 7) return `納品メールから${si.mailDays}日たっても、掲載・利用が確認できていません`;
  if (gi === 8) { const dv = kxDelivInfo(x); return `オンボーディング中（掲載先一覧に掲載先がまだありません）${dv.label ? `・${dv.label}` : ""}${x.usePlanOn ? `・掲載開始の予定 ${x.usePlanOn.slice(5).replace("-", "/")}` : ""}`; }
  return `掲載 ${x.publishedOn || "日付なし"}${(x.places || []).length ? `・${x.places.map((p) => p.where).filter(Boolean).slice(0, 2).join("・")}` : ""}`;
}
// 企業モーダルで保存したら、うしろに出ている画面（ホーム・担当企業の大きな画面・一覧）をすぐ読み直す
//   （2026-11-26 田中さん「ステージを戻してモーダルを閉じたら、すぐうつるようにして」）
let _kxRefT = 0;
function kxRefreshAll() {
  clearTimeout(_kxRefT);
  _kxRefT = setTimeout(async () => {
    try { lsData = await api(kxUsersUrl()); } catch { lsData = null; return; }
    document.querySelectorAll("[data-mine-big]").forEach((b) => renderMine(b, { big: true, items: lsData.items || [], who: (window.__mineB && window.__mineB.who) || "", k: window.__mineB && window.__mineB.k }));
    if (VIEW === "home") { try { renderHomeV2(); } catch {} }
    else if (VIEW === "mine") renderMine();
    else if (VIEW === "list") loadList();
    else if (VIEW === "board") loadBoard();
  }, 150);
}
// 会社カードの右の札で段階を変える（2026-11-26 田中さん「企業カードからステージ変更できるように。利用中みたいなタグで変えられるように」）
//   選ぶと「段階を手で決める」（stage_manual）に入る。「自動」で自動の判定に戻る
// 会社カードの札は「入る条件の〇〇済み」で出す（2026-11-27 久野さん「ラベル部分は入る条件の〇〇済みのほうに」）。箱の名前（未〇〇）は上の箱で見る
const kxDoneLb = (g) => (g && (g.done || g.l)) || "";
function kxStageSel(x) {
  const si = kxStageInfo(x); const g = KX_STAGES[si.i] || {};
  return `<select class="mi-stsel" data-stsel="${esc(x.id)}" style="--c:${g.c || "#0d5b47"}" title="押すと段階を変えられます${si.manual ? "（手で決めた段階）" : ""}">
    <option value="" ${si.manual ? "" : "selected"}>${si.manual ? "自動に戻す" : esc(kxDoneLb(g))}</option>${KX_STAGES_SHOW.slice(1).map((s0) => `<option value="${s0.k}" ${si.manual && x.stageManual === s0.k ? "selected" : ""}>${esc(kxDoneLb(s0))}${si.manual && x.stageManual === s0.k ? "（手で）" : ""}</option>`).join("")}</select>`;
}
function kxStageSelWire(box) {
  box.querySelectorAll("[data-stsel]").forEach((sel) => {
    ["click", "keydown", "mousedown"].forEach((ev) => sel.addEventListener(ev, (e) => e.stopPropagation()));
    sel.addEventListener("change", async () => {
      const id = sel.dataset.stsel, v = sel.value; sel.disabled = true;
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ stage_manual: v }) });
        if (window.kbToast) window.kbToast(v ? `段階を「${(KX_STAGES.find((g) => g.k === v) || {}).l}」にしました` : "段階を自動の判定に戻しました");
        _kxDetail.delete(id); kxRefreshAll();
      } catch (e) { sel.disabled = false; alert(`変えられませんでした：${e.message}`); }
    });
  });
}
// 会社の札（販売区分・掲載先・初期あり／なし・納品前）。一覧のカードと企業モーダルの上で同じものを出す（2026-11-26 田中さん「企業ページにもタグをつけてほしい」）
function kxCoTags(x) { return `${x.channel ? `<span class="kx-chtag ${x.channel === "直販" ? "dr" : "ps"}" title="販売区分">${esc(x.channel)}</span>` : ""}${kxPlTags(x)}${x.initFee === true ? '<span class="kx-chtag init" title="初期費用（エントリープランなど）あり">初期あり</span>' : x.initFee === false ? '<span class="kx-chtag noinit" title="初期費用なし（アチコチバースのみ）">初期なし</span>' : ""}${kxPreDeliv(x) ? '<span class="kx-chtag predeliv" title="まだ納品していない会社（検収書を回収していない）">納品前</span>' : ""}`; }
function kxMineBig() {
  const bg = document.createElement("div"); bg.className = "kx-drawer-bg";
  bg.innerHTML = `<aside class="kx-drawer kx-mine-big" role="dialog" aria-label="担当企業"><div class="kx-mine-big-h"><h2>担当企業</h2><button type="button" class="kx-btn" data-x style="margin-left:auto">閉じる</button></div><div data-mine-big></div></aside>`;
  const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape" && !document.querySelector(".kx-drawer-bg ~ .kx-drawer-bg")) close(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(bg);
  renderMine(bg.querySelector("[data-mine-big]"), { big: true, items: (lsData && lsData.items) || [], who: (window.__mineH && window.__mineH.who) || "" });
}
async function renderMine(boxArg, opts = {}) {
  const box = boxArg || $("vMineBody"); if (!box) return;
  const home = !!opts.home;
  if (!home && !opts.big && $("kxPageName")) $("kxPageName").textContent = "担当企業";
  let d;
  if (opts.items) d = { items: opts.items };
  else { box.innerHTML = '<div class="kx-empty">読み込み中…</div>'; try { d = await api(kxUsersUrl()); } catch (e) { box.innerHTML = `<div class="kx-empty">読めませんでした：${esc(e.message)}</div>`; return; } }
  const all = (d.items || []).filter((x) => !x.archived && kxHasDoc(x) && x.label !== "解約済み");
  // ホームでは、要アクションの「自分／全員」にそろえる（担当のプルダウンとタスクは出さない）（2026-11-24 田中さん「ホームの場合、担当企業のタスクはいらない」「自分と全員で選択するから担当企業のプルダウンはいらない」）
  //   ホームと担当企業の画面で、選んだ数（k）が混ざらないように覚え場所を分ける
  // 大きなモーダル（kxMineBig）は、開いたときのホームの「自分／全員」から始める（2026-11-25）
  const st = home ? (window.__mineH || (window.__mineH = { who: "", k: "all" })) : opts.big ? (window.__mineB = { who: opts.who || "", k: opts.k || (window.__mineH && window.__mineH.k) || "all" }) : (window.__mine || (window.__mine = { who: "", k: "all" }));
  if (home) { st.who = opts.who || ""; if (st.k === "tk") st.k = "all"; }
  else if (!opts.big && !st.who) { const me0 = kxSurname(window.__kxMe || ""); st.who = me0 || ""; }
  const names = [...new Set(all.map((x) => kxSurname(x.cs) || "").filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  if (st.who && !names.includes(st.who)) names.unshift(st.who);
  const pubd = (x) => !!(x.published || x.publishedOn || (x.places || []).length);
  // 数え方：キックオフは要アクションと同じ（受注して、キックオフがまだ）。検収書・納品メールは納品前でまだのもの。掲載は納品したあと。
  //   2026年10月より前に受注した会社（納品後とみなす決まり・ksMonth が空）は、納品メールの対応が必要には数えない（前のものまで出てしまうため）
  // 今月納品待ち・来月納品待ち（2026-11-24 田中さん。11/20 の打ち合わせ「大事なのは今月納品待ちが何かわかること。来月も出てくるといい」）
  //   納品＝検収書の回収なので、まだ納品していない会社を「納品する予定の月」で分ける。予定の月は、手で決めた検収書の回収月 → 回収MTGで聞いた納品月 → 受注の翌月 の順に使う。
  //   先月までに納品予定だったのにまだの会社も「今月納品待ち」に入れる（遅れているものほど見落とさないように）
  const thisYm = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  const nextYm = (() => { const d = new Date(Date.parse(thisYm + "-01T00:00:00Z")); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); })();
  const dlvYm = (x) => x.kenshuMonth || x.deliveryMonth || x.ksMonth || "";
  const waitIng = (x) => !x.delivered && !!dlvYm(x);
  const dlvNote = (x) => { const m = dlvYm(x); return `${Number(m.slice(5))}月予定${m < thisYm ? "（遅れ）" : ""}・検収書：${x.kenshuSt || "未回収"}・納品メール：${x.mail || "未送付"}`; };
  const KS = [
    ["all", "担当ユーザー数", "#0d5b47", () => true, (x) => x.label],
    ["dw", "今月納品待ち", "#1d9e75", (x) => waitIng(x) && dlvYm(x) <= thisYm, dlvNote, (a, b) => dlvYm(a).localeCompare(dlvYm(b)) || String(a.name).localeCompare(String(b.name), "ja")],
    ["dn", "来月納品待ち", "#5DCAA5", (x) => waitIng(x) && dlvYm(x) === nextYm, dlvNote, (a, b) => String(a.name).localeCompare(String(b.name), "ja")],
    // 下の段：会社のステージ（kxStageOf）。いまその段にいる会社を数える（2026-11-25 田中さん「ステージをそろえたい」）
    //   流れの先頭は「受注」ではなく「キックオフ未設定」（2026-11-25 田中さん「受注ではなくキックオフ未設定」）。受注の段にいる会社（受注日も先の記録も無い）もここに数える
    ...KX_STAGES_SHOW.slice(1).map((g) => { const gi = Number(g.k.slice(1)); return [g.k, g.l, g.c, (x) => (gi === 1 ? kxStageOf(x) <= 1 : kxStageOf(x) === gi), (x) => kxStageNote(x, kxStageOf(x) === 0 ? 0 : gi)]; }),
  ];
  // 担当企業の画面は1画面に固定して、会社の一覧だけを中で巻き取る（2026-11-24 田中さん「上に詰めて、会社一覧はスクロールできるように」）。スマホ（幅860px以下）は今まで通り
  const miFit = () => { if (home || !box.isConnected) return; const wide = window.innerWidth > 860; box.classList.toggle("mi-fixed", wide);
    box.style.height = wide ? `${Math.max(420, window.innerHeight - box.getBoundingClientRect().top - 12)}px` : ""; };
  if (!home && !renderMine._fitOn) { renderMine._fitOn = true; window.addEventListener("resize", () => { if (VIEW === "mine" && renderMine.fit) renderMine.fit(); }); }
  if (!home) renderMine.fit = miFit;
  const draw = () => {
    requestAnimationFrame(miFit);
    const mine = all.filter((x) => !st.who || (kxSurname(x.cs) || "") === st.who);
    if (st.k !== "tk" && !KS.find((k) => k[0] === st.k)) st.k = "all";   // 前の数字（ko・ks など）を覚えていたら、全部に戻す
    const cur = KS.find((k) => k[0] === st.k);
    const list = cur ? mine.filter(cur[3]).sort(cur[5] || ((a, b) => String(b.booked || "").localeCompare(String(a.booked || "")))) : [];
    const whoSel = `<label class="kx-note" style="display:flex;align-items:center;gap:6px">CS 担当<select class="kx-in" data-mwho style="width:auto"><option value="">全員</option>${names.map((n) => `<option ${n === st.who ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>`;
    box.innerHTML = `${home ? `<div class="h2-h"><h2>担当企業</h2><span class="h2-big">${mine.length}<small>社</small></span>${/* 今月・来月の納品待ちは見出しのとなりに小さく（押すとその会社を下に出す。もう一度押すと戻る）（2026-11-25 田中さん「ここいらない。今月納品待ちとかは担当企業のとなりに」） */ ""}${KS.filter((x) => x[0] === "dw" || x[0] === "dn").map(([k, l, c, f]) => `<button type="button" class="mi-chip ${st.k === k ? "on" : ""}" style="--c:${c}" data-mk="${k}">${esc(l)} <b>${mine.filter(f).length}</b><small>社</small></button>`).join("")}${/* 「担当企業へ ›」は、余白を押すと大きなモーダルで出るようになったのでやめた（2026-11-25 田中さん「担当企業へ いらないかもな」） */ ""}</div>` : `<div class="mi-tools">${whoSel}</div>`}
      ${(() => {
        // 並び（2026-11-24 田中さん）：上の段＝担当ユーザー数・今月納品待ち・来月納品待ち（・タスク）、
        //   下の段＝キックオフ未実施 → 検収書 → 納品メール → 納品済み・未掲載 → 納品済み・掲載中（進む順なので矢印でつなぐ）
        const tl = ([k, l, c, f]) => `<button type="button" class="mi-kpi ${st.k === k ? "on" : ""}" style="--c:${c}" data-mk="${k}"><span class="l"><i></i>${esc(l)}</span><span class="v">${mine.filter(f).length}<small>社</small></span></button>`;
        const TOP = ["all", "dw", "dn"];
        // ホームでは上の3つの数字の段は出さない（納品待ちは見出しのとなりへ）（2026-11-25 田中さん）
        return `<div class="mi-kpis"${home ? " hidden" : ""}>${KS.filter((x) => TOP.includes(x[0])).map(tl).join("")}`;
      })()}
        ${home ? "" : `<button type="button" class="mi-kpi ${st.k === "tk" ? "on" : ""}" style="--c:#6B4FB8" data-mk="tk"><span class="l"><i></i>タスク</span><span class="v" data-mtk-n>…<small>件</small></span></button>`}</div>
      ${home ? "" : '<div class="mi-flow-h"><b>対応ステータス</b><span>箱の数字＝「まだ終わっていないこと」がある会社数（＝今やるべき対応の量）</span></div>'}
      <div class="mi-flow">${KX_STAGES_SHOW.map((g) => KS.find((x) => x[0] === g.k)).filter(Boolean).map(([k, l, c, f]) => {
        // 箱（2026-11-27 久野さん）：小さな見出し・名前・数・入る条件・次のアクション。要確認は「うち〇社」を赤で、掲載・利用中はゴールなので緑の背景
        //   キックオフの小さな内訳（未設定／設定済み・未実施）は出さない
        const g = KX_STAGES.find((x0) => x0.k === k) || {};
        const n0 = mine.filter(f).length; const hot = (k === "s1" || k === "s7") && n0 > 0;
        const alertN = k === "s7" ? mine.filter((x) => f(x) && kxStageInfo(x).alert).length : 0;
        const fyN = k === "s3" ? mine.filter((x) => f(x) && kxStageInfo(x).nextFy).length : 0;   // 利用スケジュール未確定のうち来期予定（2026-12-07 田中さん）
        const warn = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;margin-right:3px"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></svg>';
        return `<button type="button" class="mi-kpi mi-box ${st.k === k ? "on" : ""}${hot ? " hot" : ""}${g.goal ? " goal" : ""}" style="--c:${c}" data-mk="${k}" title="入る条件：${esc(g.cond || "")}"><span class="mi-tag">${esc(g.tag || "")}</span><span class="l"><span class="mi-nm">${esc(l)}</span></span><span class="v">${n0}<small>社</small></span><span class="mi-cond"><b>入る条件：</b>${esc(g.cond || "")}</span>${k === "s7" && alertN ? `<span class="mi-alert">${warn}うち納品メールから2か月超過・接点なし ${alertN}社</span>` : ""}${k === "s3" && fyN ? `<span class="mi-alert fy">うち来期予定 ${fyN}社</span>` : ""}<span class="mi-next">▶ ${esc(g.next || "")}</span></button>`; }).join('<span class="mi-arr" aria-hidden="true"><i><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg></i></span>')}</div>
      ${st.k === "tk" ? `<div class="mi-h">タスク（ホームと同じもの・期日の近い順）</div><div data-mtk><div class="kx-note">読み込み中…</div></div>`
        : `<div class="mi-h">${esc(cur ? cur[1] : "")}<span class="kx-note">${list.length}社</span></div><div class="mi-list">${list.length ? list.map((x) => `<div class="mi-co" role="button" tabindex="0" data-mopen="${esc(x.id)}">${kxLogoMini(x)}<span class="t"><b>${esc(x.name)}</b><small>${esc(cur[4](x) || "")}</small></span>${kxStageSel(x)}</div>`).join("") : '<div class="kx-empty" style="grid-column:1/-1">ありません</div>'}</div>`}`;
    const wsel = box.querySelector("[data-mwho]"); if (wsel) wsel.addEventListener("change", (e) => { st.who = e.target.value; draw(); });
    // ホームでは、段や納品待ちを押すと、その会社の一覧をモーダルで出す（2026-11-25 田中さん「それぞれクリックしたらモーダルで企業一覧が出てくるように」）
    box.querySelectorAll("[data-mk]").forEach((b) => b.addEventListener("click", (e) => {
      if (home) { e.stopPropagation(); const k0 = KS.find((x) => x[0] === b.dataset.mk); if (k0) kxCoListPopup(`${k0[1]}${st.who ? `（${st.who}）` : ""}`, mine.filter(k0[3]).sort(k0[5] || ((a, c) => String(c.booked || "").localeCompare(String(a.booked || ""))))); return; }
      st.k = b.dataset.mk; draw(); }));
    kxStageSelWire(box);
    box.querySelectorAll("[data-mopen]").forEach((el) => { const go = (e) => { if (e && e.target && e.target.closest && e.target.closest("[data-stsel]")) return; openDetail(el.dataset.mopen); }; el.addEventListener("click", go); el.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); });
    if (!home) loadTasks();
  };
  // タスク：ホームのタスクと同じ（その人のもの）。数は先に出し、タスクを選んだら並べる
  const loadTasks = async () => {
    const my = (loadTasks.seq = (loadTasks.seq || 0) + 1);
    // 同じ人のタスクは覚えておく（数を押すたびに読み直すと遅いので）
    const ck = st.who || "all"; st.tk = st.tk || {};
    let t; try { t = st.tk[ck] || (st.tk[ck] = await api(`/api/kinxs/home/tasks?who=${encodeURIComponent(ck)}`)); } catch (e) { const el = box.querySelector("[data-mtk]"); if (el) el.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; }
    if (my !== loadTasks.seq) return;
    const items = (t.items || []).filter((t0) => t0.kind === "次回アクション" || !/^kinXs$/.test(String(t0.src || "")));
    // 数はホームの要アクションの「タスク」と同じ数え方（2026-11-24 田中さん「数が違う」）：kinXs の自動のお知らせ（期日が過ぎています・接触途絶など）は数えない。
    //   前は全部の数（total）を出していて、お知らせの分だけ多くなっていた。並べきれなかった分（60件より多いとき）だけ足す
    const n = box.querySelector("[data-mtk-n]"); if (n) n.innerHTML = `${items.length + Math.max(0, (Number(t.total) || 0) - (t.items || []).length)}<small>件</small>`;
    const el = box.querySelector("[data-mtk]"); if (!el) return;
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    el.innerHTML = items.length ? items.map((t0) => `<div class="mi-tk" ${t0.accountId ? `data-mopen="${esc(t0.accountId)}"` : ""} role="button" tabindex="0"><span class="d ${t0.due && t0.due < today ? "over" : ""}">${t0.due ? `${Number(t0.due.slice(5, 7))}/${Number(t0.due.slice(8, 10))}` : "期日なし"}</span><span class="t">${esc(t0.title || t0.kind || "")}<small>${esc(t0.account || "")}${t0.ownerName ? `・${esc(t0.ownerName)}` : ""}</small></span></div>`).join("") + '<div class="kx-note" style="margin-top:6px">済みにする・消すは、ホームのタスクか、会社の詳しい画面のタスクで</div>'
      : '<div class="kx-empty">タスクはありません</div>';
    el.querySelectorAll("[data-mopen]").forEach((r) => r.addEventListener("click", () => openDetail(r.dataset.mopen, null, "task")));
  };
  draw();
}
// ===== 要望・問い合わせ（2026-11-17 久野さん「その企業からもらっている開発要望や問い合わせ事項について議事録からまとまって入る欄・解決したら消せるチェック・まとめた表」）=====
// 1件の行（2026-11-17 田中さん「要望をもっと見やすく」）：左に種類の印（要望＝電球・問い合わせ＝はてな）、まん中に題と中身（2行まで）、
//   右に優先度と「解決」。先方の言葉と出どころは「根拠」を開いたときだけ出す
const KX_VC_ICO = {
  要望: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2V16h5v-.2c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z"/></svg>',
  問い合わせ: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>',
};
function kxVoiceRow(v, withCo) {
  const d0 = (t) => { if (!t) return ""; const d = new Date(new Date(t).getTime() + 9 * 3600000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
  const src = v.sourceBot ? `議事録 ${d0(v.sourceAt)}「${v.sourceTitle || ""}」` : `手で追加（${v.createdBy || ""} ${d0(v.createdAt)}）`;
  const q = v.kind === "問い合わせ"; const done = v.status === "解決";
  return `<div class="vc-row ${done ? "done" : ""}" data-vc="${v.id}">
    <span class="vc-ico ${q ? "q" : ""}" title="${esc(v.kind)}">${KX_VC_ICO[v.kind] || KX_VC_ICO["要望"]}</span>
    <div class="vc-main">
      ${withCo ? `<button type="button" class="vc-co" data-vc-co="${esc(v.accountId || "")}" title="会社の詳しい画面を開く">${esc(v.company || "（会社）")}</button>` : ""}
      <div class="vc-t">${esc(v.title)}</div>
      ${v.detail ? `<div class="vc-d">${esc(v.detail)}</div>` : ""}
      <details class="vc-src"><summary>${v.sourceBot ? `${esc(d0(v.sourceAt))}の議事録から` : "手で追加"}</summary>${v.quote ? `<div class="vc-q">「${esc(v.quote)}」</div>` : ""}<div class="vc-m">${esc(src)}${done && v.resolvedBy ? `　解決：${esc(v.resolvedBy)} ${esc(d0(v.resolvedAt))}` : ""}</div></details>
    </div>
    <div class="vc-side">
      ${/* 優先度は出さない（2026-11-17 田中さん「優先度とかは別にいらないかな」）。つけた値はデータには残す */ ""}
      <button type="button" class="vc-ok ${done ? "on" : ""}" data-vc-ck title="${done ? "未解決に戻す" : "解決したら押す"}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>${done ? "解決済み" : "解決"}</button>
    </div></div>`;
}
async function kxVoicePatch(id, body) { return api(`/api/kinxs/voices/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }); }
function kxVoiceWire(root, items, redraw) {
  root.querySelectorAll("[data-vc]").forEach((row) => {
    const v = items.find((y) => String(y.id) === row.dataset.vc); if (!v) return;
    const ck = row.querySelector("[data-vc-ck]"); if (ck) ck.addEventListener("click", async () => { ck.disabled = true; try { const r = await kxVoicePatch(v.id, { status: v.status === "解決" ? "未解決" : "解決" }); Object.assign(v, r.item || {}); redraw(); } catch (e) { alert(e.message); ck.disabled = false; } });
    const pr = row.querySelector("[data-vc-pri]"); if (pr) pr.addEventListener("click", async () => { const nx = { "": "高", 高: "中", 中: "低", 低: "" }[v.priority || ""]; try { const r = await kxVoicePatch(v.id, { priority: nx }); Object.assign(v, r.item || {}); redraw(); } catch (e) { alert(e.message); } });
    const co = row.querySelector("[data-vc-co]"); if (co) co.addEventListener("click", () => openDetail(co.dataset.vcCo));
  });
}
// 会社の詳しい画面（議事録タブ）の欄
async function kxVoiceMount(bg) {
  const box = bg.querySelector("[data-voice-box]"); if (!box) return;
  const id = box.dataset.voiceBox; let items = []; let showDone = false;
  const draw = () => {
    const open = items.filter((v) => v.status !== "解決"), done = items.filter((v) => v.status === "解決"); const list = showDone ? items : open;
    box.innerHTML = `<div class="lb" style="display:flex;align-items:center;gap:8px">要望・問い合わせ<span class="kx-src">サービスへの要望・できる？の問い合わせ（議事録から自動＋手入力）</span><span class="kx-note">未解決 ${open.length}件</span>
        <span style="margin-left:auto;display:flex;gap:6px">${done.length ? `<button type="button" class="hp-b" data-vc-showdone>${showDone ? "解決済みを隠す" : `解決済みも見る（${done.length}）`}</button>` : ""}<button type="button" class="hp-b" data-vc-scan>議事録から読む</button></span></div>
      ${list.length ? list.map((v) => kxVoiceRow(v, false)).join("") : `<div class="kx-note">${items.length ? "未解決の要望・問い合わせはありません" : "まだありません。議事録が入ると、1時間ごとに自動で拾います（すぐ見たいときは「議事録から読む」）。"}</div>`}
      <div class="vc-add"><select class="kx-in" data-vc-kind style="width:auto"><option>要望</option><option>問い合わせ</option></select><input class="kx-in" data-vc-title placeholder="手で足す（例：応募者の一覧を CSV で出したい）" /><button type="button" class="kx-btn" data-vc-add>追加</button></div>
      <span class="kx-note" data-vc-st></span>`;
    kxVoiceWire(box, items, draw);
    const sd = box.querySelector("[data-vc-showdone]"); if (sd) sd.onclick = () => { showDone = !showDone; draw(); };
    box.querySelector("[data-vc-scan]").onclick = async (e) => { const b = e.currentTarget; b.disabled = true; box.querySelector("[data-vc-st]").textContent = "議事録を読んでいます…（1件30秒ほど）";
      try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/voices/scan`, { method: "POST" }); if (!r.ok) throw new Error(r.reason || "読めませんでした"); await load(); box.querySelector("[data-vc-st]").textContent = r.read ? `議事録を${r.read}件読み、${r.added}件を拾いました${r.rest ? `（まだ読んでいない議事録が${r.rest}件あります。もう一度押すと続きを読みます）` : ""}` : "新しい議事録はありませんでした"; }
      catch (er) { box.querySelector("[data-vc-st]").textContent = er.message; b.disabled = false; } };
    box.querySelector("[data-vc-add]").onclick = async () => { const t = box.querySelector("[data-vc-title]").value.trim(); if (!t) return;
      try { await api("/api/kinxs/voices", { method: "POST", body: JSON.stringify({ accountId: id, kind: box.querySelector("[data-vc-kind]").value, title: t }) }); await load(); } catch (e) { alert(e.message); } };
  };
  const load = async () => { try { items = (await api(`/api/kinxs/voices?account=${encodeURIComponent(id)}`)).items || []; } catch { items = []; } draw(); };
  await load();
}
// 会社をまたいだ表
async function renderVoices() {
  const box = $("vVoiceBody"); if (!box) return;
  if ($("kxPageName")) $("kxPageName").textContent = "要望・問い合わせ";
  box.innerHTML = '<div class="kx-empty">読み込み中…</div>';
  let items = [];
  let cats = [];
  try { const d = await api("/api/kinxs/voices"); items = d.items || []; cats = d.cats || []; } catch (e) { box.innerHTML = `<div class="kx-empty">読めませんでした：${esc(e.message)}</div>`; return; }
  const st = window.__vc || (window.__vc = { tab: "open", kind: "", pri: "", q: "", top: 0 });
  // 並び：新しい順。会社ごとにはまとめず、1件1枚で並べる（2026-11-17 田中さん「要望ごとに並べて欲しい」）
  const PR = { 高: 0, 中: 1, 低: 2 };
  const ord = (a, b) => String(b.sourceAt || b.createdAt || "").localeCompare(String(a.sourceAt || a.createdAt || ""));   // 新しい順だけ（優先度は使わない）
  const draw = () => {
    const q = st.q.trim().toLowerCase();
    const base = items.filter((v) => (!q || [v.title, v.detail, v.quote, v.company].join(" ").toLowerCase().includes(q)));
    const byTab = base.filter((v) => st.tab === "all" || (st.tab === "open" ? v.status !== "解決" : v.status === "解決"));
    const list = byTab.filter((v) => !st.kind || v.kind === st.kind).sort(ord);
    const cnt = (f) => base.filter(f).length;
    const kc = (k) => byTab.filter((v) => !k || v.kind === k).length;
    box.innerHTML = `<div class="pl-tools"><div class="kx-seg">${[["open", `未解決（${cnt((v) => v.status !== "解決")}）`], ["done", `解決済み（${cnt((v) => v.status === "解決")}）`], ["all", `すべて（${base.length}）`]].map(([k, l]) => `<button type="button" class="${st.tab === k ? "on" : ""}" data-vt="${k}">${l}</button>`).join("")}</div>
        <div class="vc-kinds">${[["", "すべて"], ["要望", "要望"], ["問い合わせ", "問い合わせ"]].map(([k, l]) => `<button type="button" class="vc-kb ${k === "問い合わせ" ? "q" : k ? "r" : ""} ${st.kind === k ? "on" : ""}" data-vk="${k}">${k ? KX_VC_ICO[k] : ""}${l}<b>${kc(k)}</b></button>`).join("")}</div>
        <label class="pl-q" title="内容・会社名で探す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg><input data-vq placeholder="内容・会社名" value="${esc(st.q)}" aria-label="内容・会社名で探す" /></label></div>
      <div class="vc-grid">${list.length ? (() => {
        // 中身の似たもの同士でまとめる（2026-11-17 田中さん「中身の似ているものでまとめる」）。分類は AI が付ける。件数の多い分類から、その他・分類中は最後
        const g = new Map(); for (const v of list) { const k = v.category || "分類中"; if (!g.has(k)) g.set(k, []); g.get(k).push(v); }
        const last = (k) => (k === "分類中" ? 2 : k === "その他" ? 1 : 0);
        return [...g.entries()].sort((a, b) => last(a[0]) - last(b[0]) || b[1].length - a[1].length).map(([k, rows]) => `<section class="vc-cat">
          <h3 class="vc-cat-h">${esc(k)}<span>${rows.length}件</span>${rows.filter((v) => v.kind === "要望").length ? `<span class="vc-k">要望 ${rows.filter((v) => v.kind === "要望").length}</span>` : ""}${rows.filter((v) => v.kind === "問い合わせ").length ? `<span class="vc-k q">問い合わせ ${rows.filter((v) => v.kind === "問い合わせ").length}</span>` : ""}</h3>
          <div class="vc-cat-g">${rows.map((v) => `<div class="vc-card one">${kxVoiceRow(v, true)}</div>`).join("")}</div></section>`).join("");
      })() : `<div class="kx-empty">${items.length ? "当てはまるものはありません" : "まだありません。議事録が入った会社から、1時間ごとに自動で拾います（会社の詳しい画面の議事録タブの「議事録から読む」ですぐ読めます）。"}</div>`}</div>`;
    box.querySelectorAll("[data-vt]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.vt; st.top = 0; draw(); }));
    box.querySelectorAll("[data-vk]").forEach((b) => b.addEventListener("click", () => { st.kind = b.dataset.vk; st.top = 0; draw(); }));
    const qi = box.querySelector("[data-vq]"); let t = null; qi.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { st.q = qi.value; st.top = 0; draw(); const n = box.querySelector("[data-vq]"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    kxVoiceWire(box, items, draw);
    // 画面は固定して、カードの所だけスクロール（掲載先一覧と同じ）。描き直しても見ていた位置に戻す
    const grid = box.querySelector(".vc-grid");
    if (grid) { kxFitScroll(grid, "vc-scroll"); grid.scrollTop = st.top || 0; grid.addEventListener("scroll", () => { st.top = grid.scrollTop; }, { passive: true }); }
  };
  if (!window.__vcFitOn) { window.__vcFitOn = true; window.addEventListener("resize", () => { const g = document.querySelector("#vVoiceBody .vc-grid"); if (g) kxFitScroll(g, "vc-scroll"); }); }
  draw();
}
// 一覧の所の高さを画面の下までにして、そこだけスクロールさせる（スマホはページごと）
function kxFitScroll(el, cls) {
  if (!el) return;
  if (window.innerWidth < 860) { el.style.maxHeight = ""; el.classList.remove(cls); return; }
  const top = el.getBoundingClientRect().top + window.scrollY;
  let h = Math.max(260, window.innerHeight - top - 16); el.style.maxHeight = `${h}px`; el.classList.add(cls);
  const over = document.documentElement.scrollHeight - window.innerHeight; if (over > 0 && h - over >= 260) { h -= over; el.style.maxHeight = `${h}px`; }
}
const KX_VC_KINDS = ["要望", "問い合わせ"];
if (VIEW === "voice") renderVoices();
if (VIEW === "access") setTimeout(renderAccess, 0);   // 下で決める ba（画面の状態）を使うので、ファイルを読み終えてから動かす
if (VIEW === "docai") renderDocAiAll();
// ===== DOC連携「アクセス分析」：会社×月のアクセス数（2026-11-18 田中さん）=====
//   0件は赤、5件以上（レイヤーA）は緑。会社の行を押すと、その会社の詳細を開く
async function renderAccessTable() {
  const box = $("vAccessBody"); if (!box) return;
  box.innerHTML = '<div class="kx-note">読み込んでいます…</div>';
  let d; try { d = await api("/api/kinxs/access/summary"); } catch (e) { box.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; }
  if (!d.rows.length) { box.innerHTML = '<div class="kx-note">まだアクセス数が入っていません。「年間施策」の右の「アクセス数」に CSV（会社名,月,アクセス数）を貼って取り込んでください。</div>'; return; }
  const ms = d.months; const last = ms[ms.length - 1];
  const q = (kxAccQ || "").trim();
  const rows = d.rows.filter((r) => !q || r.name.includes(q));
  const zero = d.rows.filter((r) => (r.counts[last] || 0) === 0).length; const a5 = d.rows.filter((r) => (r.counts[last] || 0) >= 5).length;
  box.innerHTML = `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px"><button type="button" class="ba-link" data-ba-back>‹ 企業カードに戻る</button><span class="kx-note">${esc(last)}：${d.rows.length}社　｜　5件以上 <b style="color:#0d5b47">${a5}</b>社　｜　0件 <b style="color:#c0583a">${zero}</b>社</span><input class="kx-in" data-acc-q placeholder="会社名で探す" value="${esc(q)}" style="margin-left:auto;width:220px" /></div>
    <div class="kx-acc-wrap"><table class="kx-acc"><thead><tr><th>会社</th>${ms.map((m) => `<th>${esc(m.slice(2).replace("-", "/"))}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr data-acc-id="${esc(r.id)}"><td>${esc(r.name)}</td>${ms.map((m) => { const v = r.counts[m]; return v === undefined ? "<td>—</td>" : `<td class="${v === 0 ? "z" : v >= 5 ? "a" : ""}">${v}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>`;
  box.querySelector("[data-ba-back]").addEventListener("click", () => { ba.table = false; renderAccess(); });
  const qi = box.querySelector("[data-acc-q]"); qi.addEventListener("input", () => { kxAccQ = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { renderAccessTable().then(() => { const n = box.querySelector("[data-acc-q]"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); }, 300); });
  box.querySelectorAll("tr[data-acc-id]").forEach((tr) => tr.addEventListener("click", () => openDetail(tr.dataset.accId)));
}
let kxAccQ = "";

// ===== アクセス分析（2026-11-23 田中さん）：左に企業カード、右に選んだ会社の「基本データ・空間内解析・AI面談解析」を日次・週次・月次・年次で =====
//   中身はアクセス分析ダッシュボード（brainverse）を kinbot が毎朝取り込んだもの。ダッシュボードの画面と同じ数字の出し方にそろえる
const ba = { period: "m", tab: "site", co: "", site: "", q: "", sort: "sessions",   // 並びはセッションの多い順だけ（並べ替えのボタンは要らない：2026-11-23 田中さん）
  table: false, list: null, det: null };
const BA_P = [["d", "日次"], ["w", "週次"], ["m", "月次"], ["y", "年次"]];
const baN = (v) => (v == null || !isFinite(v) ? "—" : Number(v).toLocaleString("ja-JP", { maximumFractionDigits: 1 }));
const baPct = (v) => (v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`);
const baDur = (sec) => { if (!isFinite(sec) || sec == null) return "—"; sec = Math.round(sec); const m = Math.floor(sec / 60), x = sec % 60; return m ? `${m}分${x}秒` : `${x}秒`; };
const baSum = (arr) => { const o = {}; for (const r of arr || []) for (const [k, v] of Object.entries(r)) if (typeof v === "number") o[k] = (o[k] || 0) + v; return o; };
// 前の期間との比べ：率は「pt」、数は「%」
const baDiff = (c, p, rate) => { if (c == null || p == null || !isFinite(c) || !isFinite(p)) return ""; if (rate) { const d = (c - p) * 100; return `<span class="${d >= 0 ? "ba-up" : "ba-dn"}">${d >= 0 ? "▲" : "▼"}${Math.abs(d).toFixed(1)}pt</span>`; }
  if (!p) return c ? '<span class="ba-up">▲新規</span>' : ""; const d = (c - p) / p * 100; return `<span class="${d >= 0 ? "ba-up" : "ba-dn"}">${d >= 0 ? "▲" : "▼"}${Math.abs(d).toFixed(1)}%</span>`; };
const baKpi = (l, v, unit, diff, sub) => `<div class="ba-kpi"><div class="l">${esc(l)}</div><div class="v">${v}${unit ? `<small>${esc(unit)}</small>` : ""}</div><div class="d">${diff ? `前期間比 ${diff}` : ""}${sub ? `${diff ? "　" : ""}${sub}` : ""}</div></div>`;
// GA の数（基本データ・AI面談のアクセス）の8つのカード
function baGaKpis(c, p) {
  const er = (x) => (x.sessions ? (x.engagedSessions || 0) / x.sessions : null), pps = (x) => (x.sessions ? (x.screenPageViews || 0) / x.sessions : null), dur = (x) => (x.totalUsers ? (x.userEngagementDuration || 0) / x.totalUsers : null);
  return `<div class="ba-kpis">${[
    baKpi("ユーザー", baN(c.totalUsers), "人", baDiff(c.totalUsers, p.totalUsers), `うち新規 ${baN(c.newUsers)}人`),
    baKpi("セッション", baN(c.sessions), "回", baDiff(c.sessions, p.sessions)),
    baKpi("リード", baN(c.keyEvents), "件", baDiff(c.keyEvents, p.keyEvents), c.keyEvents ? "" : "未計測または0件"),
    baKpi("エンゲージ率", baPct(er(c)), "", baDiff(er(c), er(p), true)),
    baKpi("新規ユーザー", baN(c.newUsers), "人", baDiff(c.newUsers, p.newUsers)),
    baKpi("ページビュー", baN(c.screenPageViews), "回", baDiff(c.screenPageViews, p.screenPageViews)),
    baKpi("ページ/セッション", pps(c) == null ? "—" : pps(c).toFixed(2), "", baDiff(pps(c), pps(p))),
    baKpi("平均エンゲージ時間", baDur(dur(c)), "", baDiff(dur(c), dur(p))),
  ].join("")}</div>`;
}
// 日ごとの数を、期間に合わせて日・週・月にまとめる
function baBucket(daily, keys) {
  const per = ba.period; const m = new Map();
  for (const r of daily || []) { const s0 = String(r.date || r.bucket || ""); const ds = s0.length === 8 ? `${s0.slice(0, 4)}-${s0.slice(4, 6)}-${s0.slice(6, 8)}` : s0.slice(0, 10); if (!ds) continue;
    let k = ds; if (per === "w") { const t = new Date(ds + "T00:00:00Z"); const wd = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - wd); k = t.toISOString().slice(0, 10); } else if (per === "m" || per === "y") k = ds.slice(0, 7);
    const v = m.get(k) || {}; for (const kk of keys) v[kk] = (v[kk] || 0) + (+r[kk] || 0); m.set(k, v); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
// 棒（1つめの数）と線（2つめの数）のグラフ
function baChart(rows, k1, l1, k2, l2) {
  if (!rows.length) return '<div class="ba-empty">この期間の数はありません</div>';
  const W = 760, H = 190, pl = 34, pb = 22, pt = 10; const n = rows.length; const mx = Math.max(1, ...rows.map(([, v]) => Math.max(v[k1] || 0, k2 ? v[k2] || 0 : 0)));
  const bw = (W - pl - 8) / n; const y = (v) => pt + (H - pt - pb) * (1 - v / mx);
  const lab = (k) => (ba.period === "m" || ba.period === "y" ? k.slice(2).replace("-", "/") : k.slice(5).replace("-", "/"));
  const step = Math.max(1, Math.ceil(n / 12));
  const rw = Math.min(bw * 0.7, 46);   // 本数が少ないときに太くなりすぎないように
  const bars = rows.map(([k, v], i) => `<rect x="${(pl + i * bw + (bw - rw) / 2).toFixed(1)}" y="${y(v[k1] || 0).toFixed(1)}" width="${rw.toFixed(1)}" height="${(H - pb - y(v[k1] || 0)).toFixed(1)}" rx="3" fill="#5DCAA5"><title>${esc(k)}　${l1} ${baN(v[k1])}${k2 ? `　${l2} ${baN(v[k2])}` : ""}</title></rect>${i % step === 0 ? `<text x="${(pl + i * bw + bw / 2).toFixed(1)}" y="${H - 6}" font-size="10" text-anchor="middle" fill="#4F6158">${esc(lab(k))}</text>` : ""}`).join("");
  const line = k2 ? `<polyline fill="none" stroke="#0d5b47" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${rows.map(([, v], i) => `${(pl + i * bw + bw / 2).toFixed(1)},${y(v[k2] || 0).toFixed(1)}`).join(" ")}"/>` : "";
  const grid = [0, 0.5, 1].map((f) => `<line x1="${pl}" x2="${W - 4}" y1="${y(mx * f).toFixed(1)}" y2="${y(mx * f).toFixed(1)}" stroke="#E3EFE8"/><text x="${pl - 4}" y="${(y(mx * f) + 3).toFixed(1)}" font-size="10" text-anchor="end" fill="#4F6158">${baN(Math.round(mx * f))}</text>`).join("");
  return `<div class="ba-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(l1)}の推移">${grid}${bars}${line}</svg><div class="kx-note"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:#5DCAA5;vertical-align:-1px"></span> ${esc(l1)}${k2 ? `　<span style="display:inline-block;width:12px;height:2px;background:#0d5b47;vertical-align:3px"></span> ${esc(l2)}` : ""}</div></div>`;
}
// 一覧の表（ダッシュボードの表の形のまま：文字の列＋数の列）。ID の列は出さない
const BA_COL = { sessionDefaultChannelGroup: "チャネル", sessionSourceMedium: "参照元/メディア", pagePath: "ページ", pageTitle: "ページ名", landingPage: "ランディングページ", landingPagePlusQueryString: "ランディングページ", deviceCategory: "端末", country: "国", region: "地域", city: "市区町村", newVsReturning: "新規/リピート", sessionCampaignName: "キャンペーン", sessionSource: "参照元", sessionMedium: "メディア", sessions: "セッション", totalUsers: "ユーザー", newUsers: "新規", keyEvents: "リード", screenPageViews: "PV", engagedSessions: "エンゲージ", activeUsers: "ユーザー", eventCount: "イベント", name: "名前", fromName: "どこから", toName: "どこへ", sceneName: "シーン", url: "リンク先", count: "回数", views: "表示", initialViews: "最初に表示", moveViews: "移動で表示", avgDwellMs: "平均滞在", avgMoveCount: "移動回数", openModalName: "開いていたもの", option: "答え", job_type: "職種" };
function baTable(rows, max = 12) {
  if (!Array.isArray(rows) || !rows.length) return '<div class="ba-empty">まだ数がありません</div>';
  const ks = Object.keys(rows[0]).filter((k) => !/(^|_)id$|ID$/.test(k) && k !== "sceneID" && k !== "fromID" && k !== "toID");
  const txt = ks.filter((k) => typeof rows[0][k] !== "number"), num = ks.filter((k) => typeof rows[0][k] === "number");
  const fmt = (k, v) => (/Ms$/.test(k) ? baDur((+v || 0) / 1000) : typeof v === "number" ? baN(v) : esc(String(v ?? "")));
  return `<table class="ba-tb"><thead><tr>${txt.map((k) => `<th>${esc(BA_COL[k] || k)}</th>`).join("")}${num.map((k) => `<th class="n">${esc(BA_COL[k] || k)}</th>`).join("")}</tr></thead><tbody>${rows.slice(0, max).map((r) => `<tr>${txt.map((k) => `<td class="t" title="${esc(String(r[k] ?? ""))}">${esc(String(r[k] ?? "")) || "（なし）"}</td>`).join("")}${num.map((k) => `<td class="n">${fmt(k, r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table>${rows.length > max ? `<div class="kx-note">ほか ${rows.length - max}件</div>` : ""}`;
}
const baBars = (items, lk, vk) => { const mx = Math.max(1, ...items.map((x) => +x[vk] || 0)); return `<div class="ba-bars">${items.map((x) => `<div class="r"><span title="${esc(x[lk])}">${esc(x[lk])}</span><span class="b"><i style="width:${((+x[vk] || 0) / mx * 100).toFixed(0)}%"></i></span><em>${baN(x[vk])}</em></div>`).join("")}</div>`; };
const BA_WIN = [["channels", "流入元（チャネル）"], ["sources", "参照元/メディア"], ["pages", "よく見られたページ"], ["landing", "最初に開いたページ"], ["devices", "端末"], ["countries", "国・地域"], ["new_returning", "新規・リピート"], ["utm_traffic", "UTM の流入"]];
function baGaBody(g, tot) {
  if (!g) return '<div class="ba-empty">この期間の取り込みがまだです。毎朝6時に取り込みます（上の「いま取り込む」でもすぐ入ります）。</div>';
  if (g.state && g.state !== "ready" && !g.available) return `<div class="ba-empty">ダッシュボードでもこの会社の数が出ていません（${esc(g.state)}）。</div>`;
  // まとめの合計が 0 でも日ごとの数があるときは、日ごとの合計を使う（ダッシュボードのまとめが 0 で返る会社がある：2026-11-23）
  const dc = baSum(g.currentDaily || g.daily), dp = baSum(g.previousDaily);
  const useT = tot && tot.cur && (tot.cur.sessions > 0 || !(dc.sessions > 0));
  const c = useT ? tot.cur : dc, p = useT && tot.prev && (tot.prev.sessions > 0 || !(dp.sessions > 0)) ? tot.prev : dp;
  const approx = !useT || (tot && tot.approx);
  const rt = (tot && tot.realtime) || g.realtime;
  const w = (g.windows && (g.windows[ba.period] || Object.values(g.windows)[0])) || {};
  return `${baGaKpis(c, p)}
    ${approx ? '<div class="kx-note" style="margin-top:6px">この会社はダッシュボードのまとめが 0 のため、日ごとの数を足して出しています（ユーザー数は日をまたいだ重なりを含みます）。</div>' : ""}
    ${rt ? `<div class="kx-note" style="margin-top:6px">いまサイトを見ている人：<b>${baN(rt.activeUsers || 0)}</b>人（直近30分）</div>` : ""}
    <div class="ba-sec"><h3>アクセスの推移<small>${ba.period === "d" ? "日ごと" : ba.period === "w" ? "週ごと" : "月ごと"}・セッション／ユーザー</small></h3>${baChart(baBucket(g.currentDaily || g.daily, ["sessions", "totalUsers"]), "sessions", "セッション", "totalUsers", "ユーザー")}</div>
    <div class="ba-grid2 ba-sec">${BA_WIN.filter(([k]) => Array.isArray(w[k])).map(([k, l]) => `<div class="ba-card"><h3 style="font-size:13px;margin:0 0 6px;color:#0d5b47">${l}</h3>${baTable(w[k])}</div>`).join("") || ""}</div>`;
}
const BA_SPK = [["starts", "空間を開いた", "回"], ["moves", "移動", "回"], ["sceneChanges", "シーンの切り替え", "回"], ["modalOpens", "詳しく見る（開いた）", "回"], ["linkClicks", "リンクを押した", "回"], ["exits", "離脱", "回"], ["avgDwellMs", "平均滞在", ""], ["avgMovesAtExit", "離脱までの移動", "回"], ["linkRate", "リンクを押した率", ""]];
function baSpatialBody(sp) {
  if (!sp) return '<div class="ba-empty">この期間の取り込みがまだです。</div>';
  if (sp.state && sp.state !== "ready") return `<div class="ba-empty">空間内解析の数がまだありません（${esc(sp.state)}）。</div>`;
  const k = sp.kpis || {};
  return `<div class="ba-kpis">${BA_SPK.map(([key, l, u]) => baKpi(l, key === "avgDwellMs" ? baDur((+k[key] || 0) / 1000) : key === "linkRate" ? baPct(k[key]) : baN(k[key]), u)).join("")}</div>
    <div class="ba-sec"><h3>空間の使われ方の推移<small>開いた回数／移動</small></h3>${baChart(baBucket(sp.daily, ["starts", "moves", "modalOpens", "linkClicks", "exits"]), "starts", "開いた", "moves", "移動")}</div>
    <div class="ba-grid2 ba-sec">${[["scenes", "シーンごと"], ["transitions", "シーンの移り方"], ["modals", "よく開かれた中身"], ["links", "押されたリンク"], ["exits", "離脱したシーン"]].filter(([kk]) => Array.isArray(sp[kk])).map(([kk, l]) => `<div class="ba-card"><h3 style="font-size:13px;margin:0 0 6px;color:#0d5b47">${l}</h3>${baTable(sp[kk])}</div>`).join("")}</div>`;
}
const BA_OUT = { apply_interested: "応募したい", casual_interview_interested: "カジュアル面談したい", not_interested: "興味なし", in_progress: "途中" };
function baAiBody(ai, rp) {
  const r = rp && rp.available !== false ? rp.report : null;
  let h = "";
  if (r) { const sm = r.summary || {};
    h += `<div class="ba-sec" style="margin-top:0"><h3>AI面談のまとめ<small>${esc(rp.range_label || (r.range ? `${r.range.from}〜${r.range.to}` : ""))}</small></h3><div class="ba-kpis">${[
      baKpi("面談の開始", baN(sm.sessions_started), "件"), baKpi("最後まで", baN(sm.sessions_completed), "件", "", `完了率 ${baPct(sm.completion_rate)}`),
      baKpi("平均時間", baN(sm.avg_duration_minutes), "分"), baKpi("興味あり", baN(sm.interested_candidates), "人", "", `興味率 ${baPct(sm.interest_rate)}`),
      baKpi("質問", baN(sm.questions_asked), "件", "", `1面談 ${baN(sm.questions_per_session)}件`),
      r.qa ? baKpi("FAQ で答えた率", baPct(r.qa.faq_answer_rate), "", "", `良い ${baN(r.qa.rated_good)}・悪い ${baN(r.qa.rated_bad)}`) : "",
    ].join("")}</div></div>`;
    if (r.funnel && Array.isArray(r.funnel.stages)) h += `<div class="ba-sec"><h3>どこまで進んだか</h3>${baBars(r.funnel.stages.map((x) => ({ l: `${x.stage}（${baPct(x.rate_from_start)}）`, v: x.reached })), "l", "v")}</div>`;
    if (r.outcomes) h += `<div class="ba-sec"><h3>面談のあと</h3>${baBars(Object.entries(r.outcomes).map(([k, v]) => ({ l: `${BA_OUT[k] || k}（${baPct(v.rate)}）`, v: v.count })), "l", "v")}</div>`;
    if (r.timeseries && Array.isArray(r.timeseries.rows) && r.timeseries.rows.length) h += `<div class="ba-sec"><h3>面談の推移<small>開始／最後まで</small></h3>${baChart(r.timeseries.rows.map((x) => [String(x.bucket), x]), "sessions_started", "開始", "sessions_completed", "最後まで")}</div>`;
    const cp = r.candidate_profile || {};
    if (Array.isArray(cp.job_types) && cp.job_types.length) h += `<div class="ba-sec"><h3>職種</h3>${baBars(cp.job_types, "job_type", "count")}</div>`;
    if (Array.isArray(cp.hearing_answers) && cp.hearing_answers.length) h += `<div class="ba-sec"><h3>ヒアリングの答え<small>${cp.hearing_answers.length}項目</small></h3><div class="ba-grid2">${cp.hearing_answers.map((q) => `<div class="ba-card"><div style="font-weight:800;font-size:12.5px;margin-bottom:4px">${esc(q.label || q.field)}<span class="kx-note">　${baN(q.respondents)}人</span></div>${baBars(q.answers || [], "option", "count")}</div>`).join("")}</div></div>`;
    if (r.survey && Array.isArray(r.survey.questions) && r.survey.questions.length) h += `<div class="ba-sec"><h3>アンケート<small>${baN(r.survey.respondents)}人</small></h3><div class="ba-grid2">${r.survey.questions.map((q) => `<div class="ba-card"><div style="font-weight:800;font-size:12.5px;margin-bottom:4px">${esc(q.label || q.field)}</div>${baBars(q.answers || [], "option", "count")}</div>`).join("")}</div></div>`;
    const hm = r.usage_heatmap; if (hm && Array.isArray(hm.values)) { const mx = Math.max(1, ...hm.values.flat()); h += `<div class="ba-sec"><h3>使われた時間帯<small>曜日×時</small></h3><div class="ba-heat"><span></span>${hm.columns.map((c) => `<span style="text-align:center">${c % 3 === 0 ? c : ""}</span>`).join("")}${hm.values.map((row, i) => `<span>${esc(hm.rows[i])}</span>${row.map((v) => `<i title="${esc(hm.rows[i])} ${v}" style="background:${v ? `rgba(29,158,117,${(0.15 + 0.85 * v / mx).toFixed(2)})` : "#F1F6F3"}"></i>`).join("")}`).join("")}</div></div>`; }
  } else h += `<div class="ba-empty" style="padding-top:0">AI面談の分析はまだありません。</div>`;
  if (ai) h += `<div class="ba-sec"><h3>AI面談ページのアクセス（GA）</h3>${baGaBody(ai, null)}</div>`;
  return h;
}
async function renderAccess() {
  const box = $("vAccessBody"); if (!box) return;
  if (ba.table) return renderAccessTable();
  if (!ba.list || ba.list.period !== ba.period) { box.innerHTML = '<div class="kx-note">読み込んでいます…</div>';
    try { ba.list = await api(`/api/kinxs/bvdash/companies?period=${ba.period}`); } catch (e) { box.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; } }
  const L = ba.list; let st = null; try { st = await api("/api/kinxs/bvdash/status"); } catch {}
  const cos = (L.companies || []).filter((c) => !ba.q || c.company.includes(ba.q) || (c.account && c.account.name.includes(ba.q)))
    .sort((a, b) => ba.sort === "name" ? a.company.localeCompare(b.company, "ja") : ((b.cur[ba.sort] || 0) - (a.cur[ba.sort] || 0)) || a.company.localeCompare(b.company, "ja"));
  if (!ba.co && cos.length) ba.co = cos[0].company;
  const at = (x) => { try { return new Date(x).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
  box.innerHTML = `<div class="ba-bar"><div class="ba-seg">${BA_P.map(([k, l]) => `<button type="button" class="${ba.period === k ? "on" : ""}" data-ba-p="${k}">${l}</button>`).join("")}</div>
      <span class="kx-note">${esc(L.scope || "")}${L.scope ? "　" : ""}前期間比＝直前の同じ長さとの比べ</span><span class="sp"></span>
      <span class="kx-note">${st && st.running ? `取り込み中 <b>${st.running.done}</b> / ${st.running.total}` : L.at ? `取り込み ${esc(at(L.at))}` : "まだ取り込んでいません"}</span>
      <button type="button" class="ba-link" data-ba-sync ${st && st.running ? "disabled" : ""}>いま取り込む</button><button type="button" class="ba-link" data-ba-table>月ごとの表</button></div>
    ${L.empty ? '<div class="ba-empty">まだダッシュボードを取り込んでいません。「いま取り込む」を押してください（全社分で十数分かかります）。</div>' : `<div class="ba">
      <aside class="ba-side"><input class="kx-in" data-ba-q placeholder="会社名で探す" value="${esc(ba.q)}">
        <div class="kx-note">${cos.length}社</div>
        <div class="ba-cos">${cos.map((c) => `<article class="ba-co ${c.company === ba.co ? "on" : ""}" data-ba-co="${esc(c.company)}"><div class="nm">${esc(c.company)}</div>
          <div class="st"><span>セッション <b>${baN(c.cur.sessions || 0)}</b> ${baDiff(c.cur.sessions || 0, c.prev.sessions || 0)}</span><span>ユーザー ${baN(c.cur.totalUsers || 0)}</span></div>
          <div class="tg">${c.hasProperty ? '<span class="ba-tag">基本GA</span>' : '<span class="ba-tag off">基本GAなし</span>'}${c.hasAi ? '<span class="ba-tag ai">AI面談</span>' : ""}${c.sites.length > 1 ? `<span class="ba-tag">${c.sites.length}サイト</span>` : ""}${c.account ? "" : '<span class="ba-tag warn">kinXs 未連携</span>'}</div></article>`).join("") || '<div class="ba-empty">合う会社がありません</div>'}</div></aside>
      <section class="ba-main" data-ba-main><div class="ba-empty">読み込んでいます…</div></section></div>`}`;
  box.querySelectorAll("[data-ba-p]").forEach((b) => b.addEventListener("click", () => { ba.period = b.dataset.baP; ba.det = null; renderAccess(); }));
  box.querySelector("[data-ba-table]").addEventListener("click", () => { ba.table = true; renderAccessTable(); });
  const sy = box.querySelector("[data-ba-sync]"); sy.addEventListener("click", async () => { sy.disabled = true; try { await api("/api/kinxs/bvdash/sync", { method: "POST", body: "{}" }); } catch {} baPoll(); });
  if (st && st.running) baPoll();
  const qi = box.querySelector("[data-ba-q]"); if (qi) qi.addEventListener("input", () => { ba.q = qi.value.trim(); clearTimeout(qi._t); qi._t = setTimeout(() => renderAccess().then(() => { const n = box.querySelector("[data-ba-q]"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }), 250); });
  box.querySelectorAll("[data-ba-co]").forEach((el) => el.addEventListener("click", () => { ba.co = el.dataset.baCo; ba.site = ""; ba.det = null; box.querySelectorAll("[data-ba-co]").forEach((x) => x.classList.toggle("on", x === el)); baDetail(); }));
  if (!L.empty) baDetail();
}
// 取り込み中は、進み具合だけ見て、終わったら一覧を読み直す
function baPoll() { clearTimeout(baPoll._t); baPoll._t = setTimeout(async () => { if (VIEW !== "access" || ba.table) return; let st; try { st = await api("/api/kinxs/bvdash/status"); } catch { return; }
  if (st.running) { const n = document.querySelector("[data-ba-sync]"); if (n && n.previousElementSibling) n.previousElementSibling.innerHTML = `取り込み中 <b>${st.running.done}</b> / ${st.running.total}`; baPoll(); } else { ba.list = null; ba.det = null; renderAccess(); } }, 4000); }
async function baDetail() {
  const main = document.querySelector("[data-ba-main]"); if (!main || !ba.co) return;
  const c = (ba.list.companies || []).find((x) => x.company === ba.co); if (!c) { main.innerHTML = '<div class="ba-empty">左の企業カードを選んでください</div>'; return; }
  if (!ba.det || ba.det.company !== ba.co || ba.det.period !== ba.period) { main.innerHTML = '<div class="ba-empty">読み込んでいます…</div>';
    try { ba.det = await api(`/api/kinxs/bvdash/detail?company=${encodeURIComponent(ba.co)}&period=${ba.period}`); } catch (e) { main.innerHTML = `<div class="ba-empty">読めませんでした：${esc(e.message)}</div>`; return; }
    if (ba.det.company !== ba.co) return; }
  const D = ba.det; const s = D.sites.find((x) => x.key === ba.site) || D.sites.find((x) => x.hasProperty) || D.sites[0]; if (!s) { main.innerHTML = '<div class="ba-empty">サイトがありません</div>'; return; }
  const tabs = [["site", "基本データ", s.hasProperty], ["spatial", "空間内解析", s.hasProperty], ["ai", "AI面談解析", s.hasAi]];
  if (!tabs.find(([k, , ok]) => k === ba.tab && ok)) { const f = tabs.find(([, , ok]) => ok); if (f) ba.tab = f[0]; }
  main.innerHTML = `<div class="ba-h"><div><h2>${esc(c.company)}</h2><div class="lk">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name || "サイト")}を開く ↗</a>` : ""}${s.aiUrl ? `<a href="${esc(s.aiUrl)}" target="_blank" rel="noopener">AI面談を開く ↗</a>` : ""}${c.account ? `<button type="button" class="ba-link" data-ba-acc="${esc(c.account.id)}">kinXs の会社カード</button>` : ""}</div></div>
      <div class="kx-note">${s.site && s.site.propertyId ? `GA4 ${esc(s.site.propertyId)}` : ""}${s.at ? `　取り込み ${esc(new Date(s.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}` : ""}</div></div>
    ${D.sites.length > 1 ? `<div class="ba-sites" style="margin-top:10px">${D.sites.map((x) => `<button type="button" class="${x.key === s.key ? "on" : ""}" data-ba-site="${esc(x.key)}">${esc(x.name || x.key)}</button>`).join("")}</div>` : ""}
    <div class="ba-tabs">${tabs.map(([k, l, ok]) => `<button type="button" class="${ba.tab === k ? "on" : ""}" data-ba-t="${k}" ${ok ? "" : "disabled"}>${l}</button>`).join("")}</div>
    <div>${!s.hasProperty && !s.hasAi ? '<div class="ba-empty">この会社は、ダッシュボードに GA がまだつながっていません。</div>' : ba.tab === "spatial" ? baSpatialBody(s.spatial) : ba.tab === "ai" ? baAiBody(s.ai, s.report) : baGaBody(s.site, s.total)}</div>`;
  main.querySelectorAll("[data-ba-t]").forEach((b) => b.addEventListener("click", () => { ba.tab = b.dataset.baT; baDetail(); }));
  main.querySelectorAll("[data-ba-site]").forEach((b) => b.addEventListener("click", () => { ba.site = b.dataset.baSite; baDetail(); }));
  const ac = main.querySelector("[data-ba-acc]"); if (ac) ac.addEventListener("click", () => openDetail(ac.dataset.baAcc));
}
// ===== DOC連携「候補者の質問」：全部の会社のまとめ（2026-11-18 田中さん）=====
async function renderDocAiAll() {
  // 見やすく作り直し（2026-11-18 田中さん「デザインきもい・もっと見やすく」）：
  //   上に数字の札、左に会社のカード（多い順にならべ、よく聞かれる質問3つ）、右に全社のよく聞かれることの順位。上の欄で絞りこめる
  const box = $("vDocAiBody"); if (!box) return;
  box.innerHTML = '<div class="kx-note">読み込んでいます…</div>';
  let d; try { d = await api("/api/kinxs/docai/summary"); } catch (e) { box.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; }
  const day = (t) => { if (!t) return ""; const x = new Date(new Date(t).getTime() + 9 * 3600000); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };
  if (!d.companies.length) { box.innerHTML = `<div class="dq-empty">まだ候補者のチャットが入っていません。kinbot の拡張機能を入れたパソコンで <a href="https://casual-interview-api.brainverse-ai.com/" target="_blank" rel="noopener">管理画面</a> を開き、右下の「kinXs に全部取り込む」を押すと入ります。</div>`; return; }
  const qTotal = d.companies.reduce((n, c) => n + c.questions, 0);
  const ICO = { co: '<path d="M4 21V6.5A1.5 1.5 0 0 1 5.5 5h7A1.5 1.5 0 0 1 14 6.5V21M14 10h4.5a1.5 1.5 0 0 1 1.5 1.5V21M2.5 21h19"/>', chat: '<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/>', q: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4M12 16.6v.1"/>' };
  const svg = (k) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[k]}</svg>`;
  const kpi = (k, l, v) => `<div class="dq-kpi"><span class="ic">${svg(k)}</span><div><b>${v}</b><small>${l}</small></div></div>`;
  const draw = () => {
    const q = (kxDqQ || "").trim().toLowerCase();
    const hit = (t) => !q || String(t || "").toLowerCase().includes(q);
    const cos = d.companies.filter((c) => hit(c.account ? c.account.name : c.company) || c.top.some((t) => hit(t.q))).sort((a, b) => b.questions - a.questions);
    const top = d.top.filter((t) => hit(t.q));
    const max = Math.max(1, ...top.map((t) => t.n));
    $("dqBody").innerHTML = `<div class="dq-cols">
      <section><div class="dq-h">会社ごと<span>${cos.length}社</span></div>
        <div class="dq-cos">${cos.map((c) => `<article class="dq-co ${c.account ? "" : "nolink"}" ${c.account ? `data-dq-id="${esc(c.account.id)}"` : ""} title="${c.account ? "押すと、この会社の「候補者の質問」を開きます" : "kinXs の会社と結びついていません（会社の「AI 候補者画面」の URL を入れると結びつきます）"}">
          <div class="nm">${esc(c.account ? c.account.name : c.company)}</div>
          <div class="st"><span>チャット <b>${c.chats}</b></span><span>質問 <b>${c.questions}</b></span><span class="dt">最後 ${esc(day(c.last))}</span>${c.account ? "" : '<span class="warn">kinXs と未連携</span>'}</div>
          <ol>${c.top.map((t) => `<li><span>${esc(t.q)}</span>${t.n > 1 ? `<em>${t.n}</em>` : ""}</li>`).join("") || '<li class="none">質問はまだありません</li>'}</ol>
        </article>`).join("") || '<div class="dq-empty">合う会社がありません</div>'}</div></section>
      <aside><div class="dq-h">よく聞かれること<span>全社</span></div>
        <div class="dq-rank">${top.slice(0, 50).map((t, i) => `<div class="r"><span class="no">${i + 1}</span><div class="tx"><span>${esc(t.q)}</span><i style="width:${Math.round((t.n / max) * 100)}%"></i></div><span class="ct">${t.n}回${t.companies > 1 ? `・${t.companies}社` : ""}</span></div>`).join("") || '<div class="dq-empty">合う質問がありません</div>'}</div></aside>
    </div>`;
    $("dqBody").querySelectorAll("[data-dq-id]").forEach((el) => el.addEventListener("click", () => openDetail(el.dataset.dqId, { tab: "docai" })));
    dqFit();
  };
  // 画面は止めたまま、会社のカードとよく聞かれることの中だけを動かす（2026-11-19 田中さん「ここも画面固定でスクロールできるように」）
  const dqFit = () => { kxFitScroll(document.querySelector("#dqBody .dq-cos"), "dq-scroll"); kxFitScroll(document.querySelector("#dqBody .dq-rank"), "dq-scroll"); };
  if (!window.__dqFitOn) { window.__dqFitOn = true; window.addEventListener("resize", () => { if (VIEW === "docai") dqFit(); }); }
  //   最後に取り込んだ日と、毎日の自動（読み取りが止まっていたら気づけるように。2026-12-06 田中さん）
  const lc = d.lastCapture ? new Date(d.lastCapture) : null;
  const lcDays = lc ? Math.floor((Date.now() - lc.getTime()) / 86400000) : 99;
  const lcTxt = lc ? `${lc.getMonth() + 1}/${lc.getDate()} ${lc.getHours()}:${String(lc.getMinutes()).padStart(2, "0")}` : "まだありません";
  const autoHtml = `<div class="dq-auto${lcDays >= 3 ? " stale" : ""}"><div><small>最後に取り込んだ日</small><b>${esc(lcTxt)}</b>${lcDays >= 3 ? `<em>${lcDays}日止まっています。管理画面を開いてログインしてください</em>` : ""}</div>
      <label title="オンにすると、この kinbot のアカウントでログインしている Chrome（kinbot-ext 2.2.45 以降）が、平日の朝9時を過ぎたら DOC の AI の管理画面を開いて、増えた質問を読みます。Chrome を開き直したあとはパスワードを1回聞きます"><input type="checkbox" data-dq-auto ${d.auto ? "checked" : ""}> 毎日自動で読む</label>
      <a class="dq-open" href="https://casual-interview-api.brainverse-ai.com/" target="_blank" rel="noopener">管理画面を開く</a></div>`;
  box.innerHTML = `<div class="dq-top">${kpi("co", "会社", d.companies.length)}${kpi("chat", "チャット", d.chats)}${kpi("q", "質問", qTotal)}${autoHtml}
      <label class="dq-q"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/></svg><input data-dq-q placeholder="会社名・質問で絞りこむ" value="${esc(kxDqQ)}" /></label></div>
    <div id="dqBody"></div>`;
  const qi = box.querySelector("[data-dq-q]"); qi.addEventListener("input", () => { kxDqQ = qi.value; draw(); });
  const ai = box.querySelector("[data-dq-auto]");
  if (ai) ai.addEventListener("change", async () => {
    try { const r = await (await fetch("/api/kinxs/docai/auto", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: ai.checked }) })).json(); if (r.error) throw new Error(r.error); }
    catch (e) { ai.checked = !ai.checked; alert(`切り替えられませんでした：${e.message}`); }
  });
  draw();
}
let kxDqQ = "";


// ===================== 動きの仕上げ（2026-11-04 田中さん：1 カウントアップ・2 浮くカード・3 脈打つアラート・5 読み込みの光・6 完了のチェック）=====================
// 5 読み込み中は、カードの形のまま光が流れる仮の形
function kxSkel(kind) {
  const line = (w) => `<div class="fx-sk" style="width:${w}"></div>`;
  if (kind === "home") return `<div class="fx-skg"><div class="fx-skc big">${line("40%")}${line("60%")}${line("90%")}</div>${[1, 2, 3].map(() => `<div class="fx-skc">${line("50%")}${line("35%")}</div>`).join("")}</div><div class="fx-skg two"><div class="fx-skc tall">${[90, 80, 85, 70, 88, 75].map((w) => line(w + "%")).join("")}</div><div class="fx-skc tall">${[70, 90, 60, 80].map((w) => line(w + "%")).join("")}</div></div>`;
  return `<div class="fx-skc tall">${[60, 90, 80, 85, 70, 88].map((w) => line(w + "%")).join("")}</div>`;
}
// 1 数字のカウントアップと、帯が左から伸びる（data-cu="数" の要素・data-grow の帯）
function kxCountUp(root) {
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const els = [...root.querySelectorAll("[data-cu]")];
  const t0 = performance.now();
  els.forEach((el) => { el.dataset.cuTo = el.dataset.cu; el.firstChild && (el.firstChild.nodeValue = "0"); });
  const tick = (t) => {
    const p = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - p, 3);
    for (const el of els) if (el.firstChild) el.firstChild.nodeValue = String(Math.round(Number(el.dataset.cuTo) * e));
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  root.querySelectorAll("[data-grow] > i, i[data-grow]").forEach((i) => { const w = i.style.width; i.style.transition = "none"; i.style.width = "0"; requestAnimationFrame(() => requestAnimationFrame(() => { i.style.transition = "width 1s cubic-bezier(.2,.8,.2,1)"; i.style.width = w; })); });
}
// 6 完了にしたとき、チェックが弾んで下から知らせが出る
function kxDoneToast(msg) {
  document.querySelectorAll(".fx-toast").forEach((x) => x.remove());
  const t = document.createElement("div"); t.className = "fx-toast"; t.setAttribute("role", "status");
  t.innerHTML = `<span class="fx-ck">✓</span><span>${esc(msg || "完了にしました")}</span>`;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add("on"));
  setTimeout(() => { t.classList.remove("on"); setTimeout(() => t.remove(), 400); }, 2400);
}

// ===================== ユーザー一覧：CSVで書き出す・CSVでまとめて直す（2026-11-06 久野さんの要望）=====================
const KX_CSV_COLS = [
  ["ID", (x) => x.id, null], ["会社名", (x) => x.name, null], ["商品", (x) => (x.products || []).join("・"), null], ["FS", (x) => x.fs || "", null], ["受注日", (x) => x.booked || "", null],
  ["CS担当", (x) => x.cs || "", "cs"], ["フェーズ", (x) => x.label || "", "phase"], ["確度", (x) => x.rank || "", "rank"], ["更新月", (x) => x.renew || "", "renew"],
  ["次回アクション", (x) => x.na || "", "na"], ["NA日", (x) => x.naDue || "", "naDue"], ["利用目的", (x) => x.purpose || "", "purpose"], ["活用", (x) => x.usage || "", "usage"], ["メモ", (x) => x.memo || "", "memo"],
];
function kxCsvLine(arr) { return arr.map((v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(","); }
function kxCsvParse(text) {
  const rows = []; let row = [], cur = "", q = false;
  const t = String(text || "").replace(/^\ufeff/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
    if (c === '"') q = true; else if (c === ",") { row.push(cur); cur = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; } else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => String(v).trim() !== ""));
}
if ($("lsCsvOut")) $("lsCsvOut").addEventListener("click", () => {
  const items = window.__lsShown || [];
  if (!items.length) { alert("書き出す会社がありません"); return; }
  const body = [kxCsvLine(KX_CSV_COLS.map((c) => c[0])), ...items.map((x) => kxCsvLine(KX_CSV_COLS.map((c) => c[1](x))))].join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + body], { type: "text/csv" }));
  a.download = `kinXs_ユーザー一覧_${new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
// スプレッドシートに書き出す：企業情報（SFID・電話・担当者・メール・受注日・更新月など）を、押した人の Google ドライブの同じシートに上書きする（2026-12-10 田中さん）
if ($("lsSheetOut")) $("lsSheetOut").addEventListener("click", async () => {
  const items = window.__lsShown || [];
  if (!items.length) { alert("書き出す会社がありません"); return; }
  const btn = $("lsSheetOut"); const label = btn.innerHTML;
  //   書き終わってから開くとポップアップとして止められるので、押したときに先に新しいタブを開いておく
  const win = window.open("", "_blank");
  btn.disabled = true; btn.lastChild.nodeValue = "書き出しています…";
  try {
    //   中身（企業情報：電話・担当者・メールなど・アーカイブ以外の全社）はサーバーで作る。そのあとも kinXs が変わるたびにサーバーが書き直す
    const r = await fetch("/api/kinxs/sheet-export", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.link) throw new Error(d.error || "書き出せませんでした");
    if (win) win.location.href = d.link; else window.open(d.link, "_blank");
    kxDoneToast(`${d.count || ""}社をスプレッドシートに書き出しました。これからは kinXs が変わると自動で書き直します`);
  } catch (e) { if (win) win.close(); alert(e.message); }
  finally { btn.disabled = false; btn.innerHTML = label; }
});
if ($("lsCsvIn")) $("lsCsvIn").addEventListener("click", () => $("lsCsvFile").click());
if ($("lsCsvFile")) $("lsCsvFile").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
  const rows = kxCsvParse(await f.text()); if (rows.length < 2) { alert("CSVの中身がありません"); return; }
  const head = rows[0].map((h) => String(h).trim()); const idx = (n) => head.indexOf(n);
  if (idx("ID") < 0) { alert("「ID」の列がありません。「CSVで書き出す」で出したCSVを直して取り込んでください"); return; }
  const byId = new Map(((lsData && lsData.items) || []).map((x) => [String(x.id), x]));
  const labels = (lsData && lsData.labels) || [];
  const changes = []; const bad = [];
  for (const r of rows.slice(1)) {
    const id = String(r[idx("ID")] || "").trim(); const x = byId.get(id); if (!x) { if (id) bad.push(`${r[idx("会社名")] || id}（IDが見つからない）`); continue; }
    const ch = {};
    for (const [col, get, key] of KX_CSV_COLS) {
      if (!key || idx(col) < 0) continue;
      const nv = String(r[idx(col)] == null ? "" : r[idx(col)]).trim(); const ov = String(get(x) || "").trim();
      if (nv === ov) continue;
      if (key === "rank" && !["S", "A", "B", "C", "Z", "F"].includes(nv.toUpperCase())) { bad.push(`${x.name}：確度「${nv}」は S・A・B・C・Z・F のどれか`); continue; }
      if (key === "renew" && nv && !/^\d{4}-\d{2}$/.test(nv.replace(/\//g, "-"))) { bad.push(`${x.name}：更新月「${nv}」は 2027-03 の形`); continue; }
      if (key === "phase" && nv && !labels.includes(nv)) { bad.push(`${x.name}：フェーズ「${nv}」は ${labels.join("・")} のどれか`); continue; }
      if (key === "naDue" && nv && !/^\d{4}-\d{1,2}-\d{1,2}$/.test(nv.replace(/\//g, "-"))) { bad.push(`${x.name}：NA日「${nv}」は 2026-11-20 の形`); continue; }
      ch[key] = { from: ov, to: nv };
    }
    if (Object.keys(ch).length) changes.push({ x, ch });
  }
  const NAME = { cs: "CS担当", phase: "フェーズ", rank: "確度", renew: "更新月", na: "次回アクション", naDue: "NA日", purpose: "利用目的", usage: "活用", memo: "メモ" };
  document.querySelectorAll(".v2-pop-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "v2-pop-bg";
  bg.innerHTML = `<div class="v2-pop wide"><div class="v2-pop-h"><b>CSVでまとめて直す</b><span class="kx-note">${changes.length}社・${changes.reduce((a, c) => a + Object.keys(c.ch).length, 0)}か所が変わります${bad.length ? `／直せないもの ${bad.length}件` : ""}</span><button type="button" class="kx-btn" data-x style="margin-left:auto">やめる</button></div>
    <div class="v2-pop-b">${bad.length ? `<div class="kx-note" style="color:#A51F16;margin-bottom:8px">${bad.slice(0, 20).map(esc).join("<br>")}${bad.length > 20 ? "<br>…" : ""}</div>` : ""}
    ${changes.length ? changes.map(({ x, ch }) => `<div class="v2-csvr"><b>${esc(x.name)}</b>${Object.entries(ch).map(([k, v]) => `<span><em>${NAME[k]}</em>${esc(v.from || "（空）")} → <b>${esc(v.to || "（空）")}</b></span>`).join("")}</div>`).join("") : '<div class="kx-empty">変わるところはありません</div>'}</div>
    ${changes.length ? `<div class="v2-pop-h" style="border-top:1px solid #E6EDE9;border-bottom:0"><span class="kx-note" data-csv-st>確かめて「直す」を押してください。フェーズを空にすると自動に戻ります。</span><button type="button" class="kx-btn kx-pri" data-csv-go style="margin-left:auto">${changes.length}社を直す</button></div>` : ""}</div>`;
  document.body.appendChild(bg);
  bg.querySelector("[data-x]").addEventListener("click", () => bg.remove());
  const go = bg.querySelector("[data-csv-go]"); if (go) go.addEventListener("click", async () => {
    go.disabled = true; const st = bg.querySelector("[data-csv-st]"); let ok = 0, ng = 0;
    for (const { x, ch } of changes) {
      try {
        const body = {};
        if (ch.cs) body.cs_name = ch.cs.to; if (ch.na) body.na_text = ch.na.to; if (ch.naDue) body.na_due = ch.naDue.to.replace(/\//g, "-"); if (ch.purpose) body.purpose = ch.purpose.to; if (ch.usage) body.usage_status = ch.usage.to; if (ch.memo) body.memo = ch.memo.to;
        if (ch.phase) body.main_label = ch.phase.to || null; if (ch.renew && ch.renew.to) body.renew_month = ch.renew.to.replace(/\//g, "-");
        if (Object.keys(body).length) await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify(body) });
        if (ch.rank) await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/rank`, { method: "PUT", body: JSON.stringify({ rank: ch.rank.to.toUpperCase() }) });
        ok++;
      } catch { ng++; }
      if (st) st.textContent = `直しています… ${ok + ng}/${changes.length}`;
    }
    bg.remove(); kxDoneToast(`${ok}社を直しました${ng ? `（${ng}社は直せませんでした）` : ""}`);
    lsData = null; loadList();
  });
});

// 受注商品に「アチコチバース」が入っている会社か（DOC更新管理の対象）（2026-11-06）
function kxIsAchiX(x) { return (x && Array.isArray(x.products) ? x.products : []).some((p) => /アチコチバース/.test(String((p && p.name) || p || "").normalize("NFKC"))); }

// 企業詳細：会社名の下の商品は2行まで。長いときは「▼ すべて見る」で開く（2026-11-06 久野さん）
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-prods-tog]"); if (!b) return;
  const box = b.closest("[data-prods]"); const open = box.classList.toggle("open");
  b.textContent = open ? "▲ たたむ" : "▼ すべて見る";
});
new MutationObserver(() => {
  document.querySelectorAll("[data-prods]:not([data-prods-ck])").forEach((box) => {
    box.setAttribute("data-prods-ck", "1");
    requestAnimationFrame(() => { const t = box.querySelector(".t"); const b = box.querySelector("[data-prods-tog]"); if (t && b && t.scrollHeight > t.clientHeight + 2) b.hidden = false; });
  });
}).observe(document.body, { childList: true, subtree: true });

// kincs：管理者には「メンバーを招待」（kincs だけを使うアカウントを作るリンク）（2026-11-08）
if (window.KX_COPY) {
  fetch("/api/me").then((r) => r.json()).then((me) => {
    if (!me || !me.admin) return;
    const host = document.querySelector(".kx-head-r, .kx-top .r, header .kx-head, .topbar") || document.body;
    const b = document.createElement("button"); b.type = "button"; b.className = "kx-btn"; b.textContent = "＋ メンバーを招待";
    b.style.cssText = "margin-left:8px";
    b.title = "kincs だけを使うアカウントを作るリンクをコピーします（その人は kincs しか見られず、直した内容は kincs にだけ残ります）";
    b.addEventListener("click", async () => {
      try { const d = await api("/api/kincs/invite"); await navigator.clipboard.writeText(d.url).catch(() => {}); prompt("招待リンク（コピーしました）。この人は kincs しか見られず、直した内容は kincs にだけ残ります。", d.url); } catch (e) { alert(e.message); }
    });
    const pn = document.getElementById("kxPageName"); if (pn && pn.parentElement) pn.parentElement.appendChild(b); else host.appendChild(b);
  }).catch(() => {});
}

// kincs：サイドバーの下に「設定」（アカウント・Google連携・Salesforce連携だけの設定）（2026-11-08）
if (window.KX_COPY) {
  // 設定は DOC自動更新 の下に（2026-11-09 田中さん「設定の上に自動更新のメニュー」）
  const nav = document.querySelector(".kx-nav[data-view='ar']") || document.querySelector(".kx-nav[data-view='renew']");
  if (nav && nav.parentElement && !document.getElementById("kcsSet")) {
    const a = document.createElement("a"); a.id = "kcsSet"; a.className = "kx-nav"; a.href = "/kincs/settings";
    a.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>設定`;
    const at = nav.closest(".kx-grp") || nav; at.parentElement.insertBefore(a, at.nextSibling);
  }
}

// ===================== DOC（アチコチバース）1ヶ月ごとの自動更新（2026-11-09 幸地美穂さんの要件・田中さん）=====================
//   販売管理部は kincs でこの画面を見て、締めの日に自分で Excel を落とす。事業部（kinXs）は企業の登録・ステータス・解約・SF計上・入金を直す
const ar = { ym: "", data: null, tab: "bill" };
function arYmNow() { const d = new Date(Date.now() + 9 * 3600000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; }
function arAddYm(ym, n) { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; }
const arJp = (ym) => ym ? `${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月` : "";
async function arLoad() {
  const box = $("vArBody"); if (!box) return;
  if (!ar.ym) ar.ym = arYmNow();
  box.innerHTML = '<div class="ar-empty">読み込んでいます…</div>';
  try { ar.data = await Promise.race([api(`/api/kinxs/autorenew?ym=${ar.ym}${KX_TEST ? "&test=1" : ""}`), new Promise((_, no) => setTimeout(() => no(new Error("時間がかかりすぎています。少し待ってから開き直してください")), 45000))]); arRender(); } catch (e) { box.innerHTML = `<div class="ar-empty">読み込めませんでした：${esc(e.message)}</div>`; }
}
// ステータスの札（2026-11-11 仕様変更指示書：開始待ち・更新確定・解約確定・解約済・未入金・停止）
function arStTag(s) { const c = { 更新確定: " ok", 開始待ち: " wait", 解約確定: " cx", 解約済: " done", 未入金: " bad", 停止: " bad" }[s] ?? ""; return `<span class="ar-st${c}">${esc(s)}</span>`; }
// 解約予定の列：翌月なら「翌月解約」（強調）、それ以外は解約予定月、申請なしは「—」
function arPlanCell(x, ym) { const E = (x.status === "解約予定" || x.status === "解約済") ? x.cancelMonth : ""; if (!E) return "—"; return E === arAddYm(ym, 1) ? '<b class="ar-next">翌月解約</b>' : esc(arJp(E)); }
const arPrevYm = (ym) => { const [y, m] = String(ym).split("-").map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
function arRender() {
  const box = $("vArBody"); const d = ar.data; if (!box || !d) return;
  if (ar.tab === "diff" || ar.tab === "recon") ar.tab = "bill";
  const ed = !!d.canEdit;
  const nNew = d.diff.filter((x) => x.kind === "新規").length, nCx = d.cancels.length, nStop = d.all.filter((x) => ["未入金", "停止"].includes(x.status)).length;
  const tabs = [["bill", `請求対象一覧（${d.bill.length}）`], ["cancel", `解約一覧（${nCx}）`], ["wait", `開始待ち（${(d.waiting || []).length}）`], ["all", `全企業（${d.all.length}）`],   /* 差分・突合はなくした（2026-11-10 幸地さん） */ ["form", `解約フォーム${arFormAl(d).unconfirmed ? ` <span class="ar-badge" title="未確認の解約申請">${arFormAl(d).unconfirmed}</span>` : ""}`]];
  let body = "";
  const tbl = (head, rows, empty) => `<div class="ar-tbl"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${head.length}" class="ar-empty">${empty}</td></tr>`}</tbody></table></div>`;
  if (ar.tab === "bill") body = tbl(["申込番号", "企業名", "プラン", "契約開始月", "請求金額", "ステータス", "解約予定", "解約申請日", "SF計上"], /* 入金の列はなくした（2026-11-10 田中さん。未入金は「直す」のステータスで） */ d.bill.map((x) => `<tr><td>${esc(x.no || "—")}</td><td><b>${esc(x.name)}</b></td><td>${esc(x.plan)}</td><td>${esc(arJp(x.start))}</td><td>${Number(x.amount).toLocaleString()}円</td><td>${arStTag(x.statusOn)}</td><td>${arPlanCell(x, d.ym)}</td><td>${esc(x.cancelApplied || "—")}${x.cancelApplied ? ` <button type="button" class="hp-b" data-ar-app="${esc(x.id)}" title="お客様が解約フォームに書いた内容を見る">申請内容</button>` : ""}</td>
      <td>${ed ? `<label><input type="checkbox" data-ar-sf="${esc(x.id)}" ${x.sf ? "checked" : ""}> 済</label>` : (x.sf ? "済" : "<span style='color:#B4441F'>未</span>")}</td></tr>`), `${arJp(d.ym)}に請求する企業はありません`);
  else if (ar.tab === "wait") body = tbl(["申込番号", "企業名", "プラン", "契約開始月", "ステータス", "担当CS", ""], (d.waiting || []).map((x) => `<tr><td>${esc(x.no || "—")}</td><td><b>${esc(x.name)}</b></td><td>${esc(x.plan)}</td><td>${x.start ? esc(arJp(x.start)) : '<b style="color:#B4441F">未定</b>'}</td><td>${arStTag(x.statusOn)}</td><td>${esc(kxSurname ? kxSurname(x.cs) : x.cs)}</td><td>${ed ? `<button type="button" class="hp-b" data-ar-edit="${esc(x.id)}">${x.start ? "直す" : "開始月を入れる"}</button>` : ""}</td></tr>`), `${arJp(d.ym)}に開始待ちの企業はありません`);
  else if (ar.tab === "cancel") body = tbl(["申込番号", "企業名", "解約申請日", "解約希望月", "解約予定月", "申請者", "連絡先"], d.cancels.map((x) => `<tr><td>${esc(x.no || "—")}</td><td><b>${esc(x.name)}</b></td><td>${esc(x.cancelApplied || "—")}${x.cancelApplied ? ` <button type="button" class="hp-b" data-ar-app="${esc(x.id)}" title="お客様が解約フォームに書いた内容を見る">申請内容</button>` : ""}</td><td>${esc(arJp(x.cancelWish))}</td><td>${esc(arJp(x.cancelMonth))}</td><td>${esc(x.applicant || "—")}</td><td>${esc(x.contact || "—")}</td></tr>`), `${arJp(d.ym)}から解約済みになる企業はありません`);
  else if (ar.tab === "diff") body = tbl(["申込番号", "企業名", "区分", "変更月"], d.diff.map((x) => `<tr><td>${esc(x.no || "—")}</td><td><b>${esc(x.name)}</b></td><td>${arStTag(x.kind === "新規" ? "継続中" : x.kind).replace("継続中", "新規")}</td><td>${esc(arJp(x.changed))}</td></tr>`), `${arJp(d.prev)}からの増減はありません`);
  else if (ar.tab === "recon") {
    const r = d.recon; const base = r.kinxs;
    const row = (label, n, key) => { const ng = n != null && n !== "" && Number(n) !== base; return `<tr class="${ng ? "ng" : ""}"><td>${label}</td><td class="n">${key ? `<input type="number" min="0" data-ar-rc="${key}" value="${n == null ? "" : n}" placeholder="記入">` : (n == null ? "—" : n)}</td><td>${n == null || n === "" ? "<span style='color:#8FA39A'>未記入</span>" : ng ? `<b style="color:#B4441F">差異 ${Number(n) - base > 0 ? "+" : ""}${Number(n) - base}</b>` : "一致"}</td></tr>`; };
    body = `<div class="ar-tbl ar-recon"><table><thead><tr><th>項目</th><th>件数</th><th>kinXsの請求対象との差異</th></tr></thead><tbody>
      <tr><td>kinXsの請求対象社数</td><td class="n">${base}</td><td>基準</td></tr>${row("SF計上件数（SF計上「済」の数）", r.sf)}${row("請求書発行件数（販売管理部）", r.invoices, "invoices")}${row("ブレインバース社からの請求件数", r.bv, "bv")}</tbody></table></div>
      <div style="margin-top:8px;display:flex;gap:8px;align-items:center"><button type="button" class="kx-btn kx-pri" id="arRcSave">件数を保存</button><span class="kx-note" id="arRcSt"></span></div>`;
  } else if (ar.tab === "form") {
    // 申請一覧（2026-11-16 改修指示書 6-1）：新しい順。未確認・未紐付け・期限超過は色で目立たせ、行を押すと申請詳細
    const f = d.form || {}; const ff = ar.ff || "";
    const inb = (d.inbox || []).filter((x) => !x.ignored || ff === "ig");
    const view = inb.filter((x) => ff === "un" ? !x.confirmed : ff === "nl" ? !x.linked : ff === "od" ? x.overdue : ff === "ig" ? x.ignored : true);
    const cnt = { "": inb.filter((x) => !x.ignored).length, un: inb.filter((x) => !x.confirmed && !x.ignored).length, nl: inb.filter((x) => !x.linked && !x.ignored).length, od: inb.filter((x) => x.overdue && !x.ignored).length, ig: (d.inbox || []).filter((x) => x.ignored).length };
    const setBox = ed ? `<details class="ar-card ar-fold2" style="margin-top:12px"><summary><b>フォームの設定</b><span class="kx-note">回答シート・すぐ取り込む設定・自動返信の送り主と署名${f.error ? ` ／ <b style="color:#B4441F">読めませんでした：${esc(f.error)}</b>` : ""}${f.notReplied ? ` ／ <b style="color:#B4441F">自動返信を送れていない申請 ${f.notReplied}件</b>` : ""}</span></summary>
        <div style="margin-top:10px"><small>解約フォームの回答のスプレッドシート（フォームの「回答」→「スプレッドシートにリンク」で作ったもの）</small>
        <div style="display:flex;gap:6px;margin-top:6px"><input id="arSheet" class="kx-in" style="flex:1" value="${esc(f.sheet || "")}" placeholder="https://docs.google.com/spreadsheets/d/…"><button type="button" class="kx-btn" id="arSheetSave">今すぐ読む</button></div><div class="kx-note" id="arAutoSt" style="margin-top:4px">変えた内容はすぐ保存されます${f.at ? `（最後に読んだ日時：${esc(String(f.at).slice(0, 16).replace("T", " "))}）` : ""}</div>
        <div class="kx-note" style="margin-top:6px">フォームが送られたらすぐ（下の「すぐ取り込む設定」をしたとき）、この画面を開いたとき、念のため2分ごとに読みます。<b>空間URL</b>で契約に紐付け、URLで当たらなければ<b>企業名</b>で探します。停止月は「選んだ月」と「最短停止月（申請が1〜15日なら翌月、16日以降は翌々月）」の遅い方です。
          <button type="button" class="hp-b" id="arHookScript" style="margin-left:4px">すぐ取り込む設定（フォームに貼るスクリプト）</button></div><div id="arHookBox" hidden style="margin-top:6px"></div>
        <div class="kx-note" style="margin-top:6px">申請者には受付の自動返信を送ります（<label><input type="checkbox" id="arReplyOn" ${f.replyOn ? "checked" : ""}> 自動返信する</label>）。フォームの「回答のコピーを回答者に送信」はオフにしてください（二重に届くのを防ぐため）。</div>
        <div style="display:grid;grid-template-columns:200px 1fr;gap:6px 10px;align-items:center;margin-top:10px;font-size:12.5px">
          <span>自動返信を送る人</span><div style="display:flex;gap:6px;align-items:center"><input id="arReplyOwner" class="kx-in" style="flex:1" value="${esc(f.replyOwner || "")}" placeholder="DOC事務局 か 幸地さんの kinbot のメール"><span class="${f.replyReady ? "ar-st" : "ar-st bad"}">${f.replyOwner ? (f.replyReady ? "Gmailで送れます" : "Google連携がまだ") : "未設定"}</span><button type="button" class="hp-b" id="arConnLink">Google連携のリンク</button></div>
          <span>差出人・返信先（事務局）</span><input id="arReplyFrom" class="kx-in" value="${esc(f.replyFrom || "")}" placeholder="例：doc-jimukyoku@neo-career.co.jp（空なら送る人のアドレス）">
          <span>宛先（申請者といっしょに）</span><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><input id="arReplyAlso" class="kx-in" style="flex:1;min-width:220px" value="${esc(f.replyAlso != null ? f.replyAlso : "support_x@mochica.jp")}" placeholder="例：support_x@mochica.jp（いくつでも・カンマ区切り）"><label style="white-space:nowrap"><input type="checkbox" id="arReplyCs" ${f.replyCs !== false ? "checked" : ""}> その企業のCS担当も入れる</label></div>
          <span>署名：部署名</span><input id="arReplyDept" class="kx-in" value="${esc(f.replyDept || "")}" placeholder="例：〇〇事業部（空なら「株式会社ネオキャリア」だけ）">
          <span>署名：問い合わせ先メール</span><input id="arReplyMail" class="kx-in" value="${esc(f.replyMail || "")}" placeholder="空なら「差出人・返信先」のアドレス">
          <span>署名：電話番号</span><input id="arReplyTel" class="kx-in" value="${esc(f.replyTel || "")}" placeholder="例：03-xxxx-xxxx（空なら電話の行は出しません）">
          <span>共有日（販管・ブレインバース社）</span><div style="display:flex;gap:6px;align-items:center">毎月 第<input id="arShareDay" class="kx-in" type="number" min="1" max="23" style="width:64px" value="${esc(f.shareDay || 20)}">営業日<span class="kx-note">${f.shareDate ? `この月は ${esc(f.shareDate.slice(5).replace("-", "/"))}` : ""}</span></div>
        </div>
        <div class="kx-note" style="margin-top:6px">送る人は、kinbot にログインして Google 連携をしている人です。差出人を事務局のアドレスにするときは、送る人の Gmail の「他のアドレスからメールを送信」に事務局のアドレスを入れておいてください。</div></div></details>` : "";
    const rows = view.map((x) => { const cls = [!x.confirmed ? "ib-new" : "", !x.linked && !x.ignored ? "ib-unl" : "", x.overdue ? "ib-od" : ""].filter(Boolean).join(" ");
      return `<tr class="ib-row ${cls}" data-ib-open="${x.id}"><td><small>${esc(arAtText(x.at, x.applied))}</small></td><td><b>${esc(x.company)}</b></td><td>${esc(x.applicant || "—")}</td><td class="ib-url">${x.url ? `<small title="${esc(x.url)}">${esc(arUrlShort(x.url))}</small>` : "—"}</td><td>${esc(arJp(x.wish) || "—")}</td><td><b>${esc(arJp(x.stop) || "—")}</b></td>
        <td>${x.overdue ? '<span class="ar-st warnc">期限超過</span>' : "—"}</td><td>${x.account ? `<small>${esc(x.account.no || "—")}</small><br>${esc(x.account.name)}` : "—"}</td><td>${arLinkTag(x)}</td><td>${x.confirmed ? '<span class="ar-st done">確認済</span>' : '<span class="ar-st bad">未確認</span>'}</td></tr>`; });
    body = `<div class="kx-seg" style="margin-bottom:8px">${[["", "すべて"], ["un", "未確認のみ"], ["nl", "未紐付けのみ"], ["od", "期限超過のみ"], ["ig", "無視したもの"]].filter(([k]) => k !== "ig" || cnt.ig).map(([k, l]) => `<button type="button" class="${ff === k ? "on" : ""}" data-ib-ff="${k}">${l}（${cnt[k]}）</button>`).join("")}</div>`
      + tbl(["申請日時", "貴社名", "ご担当者名", "解約するURL", "選択月", "停止月", "期限超過", "紐付け先（申込番号・企業名）", "紐付け状態", "確認状態"], rows, ff ? "当てはまる申請はありません" : "解約フォームの申請はまだありません") + setBox;
  } else {
    // 全企業：プランで絞る・納品一覧シートとの同期（2026-11-10 幸地さん）
    const pf = ar.plan || ""; const list = d.all.filter((x) => !pf || x.plan === pf);
    const sy = d.sync; const accts = d.all;
    const syncBox = ed ? `<div class="ar-card ar-panel" style="margin-bottom:10px"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><b style="font-size:14px">納品一覧シートと同期</b><span class="kx-note">${sy ? `最後 ${esc(String(sy.at).slice(5, 16).replace("T", " ").replace("-", "/"))}・突合 ${sy.matched || 0}/${sy.rows || 0}社${(sy.unmatched || []).length ? `・<b style="color:#B4441F">未突合 ${(sy.unmatched || []).length}社</b>` : ""}${sy.error ? `・<b style="color:#B4441F">エラー</b>` : ""}` : "まだ同期していません"}</span><button type="button" class="kx-btn kx-pri" id="arSyncGo" style="margin-left:auto">今すぐ同期</button></div>
        <details class="ar-fold"><summary>くわしく（未突合の企業・商品名のルール・契約終了月のズレ）</summary>
        <div class="kx-note" style="margin-top:6px">【販管↔MO/事開】納品一覧／DOC_アチコチバース（年間）の D列（商品名）・E列（企業名）・X列（契約開始月）・Y列（契約終了月）を1時間ごとに読みます</div>
        <div class="kx-note" style="margin-top:6px">${sy ? `最後の同期：${esc(String(sy.at).slice(0, 16).replace("T", " "))}（${esc(sy.by || "")}）・シートの企業 ${sy.rows || 0}社・突合 ${sy.matched || 0}・更新 ${sy.changed || 0}${(sy.unmatched || []).length ? `・<b style="color:#B4441F">未突合 ${(sy.unmatched || []).length}社</b>` : ""}${sy.error ? ` <b style="color:#B4441F">エラー：${esc(sy.error)}</b>` : ""}` : "まだ同期していません"}</div>
        ${(sy && (sy.unmatched || []).length) ? `<details style="margin-top:8px"><summary class="kx-note" style="cursor:pointer">未突合の企業（kinXsの会社に紐づける）</summary>${(sy.unmatched || []).slice(0, 60).map((u) => `<div style="display:flex;gap:6px;align-items:center;margin-top:4px;font-size:12.5px"><span style="min-width:220px"><b>${esc(u.name)}</b> <small>${esc(arJp(u.start))}〜${esc(arJp(u.end))}</small></span><input list="arAcAll" data-un-in="${esc(u.key)}" class="kx-in" placeholder="kinXsの会社名" style="flex:1"><button type="button" class="hp-b" data-un-go="${esc(u.key)}">紐づける</button></div>`).join("")}</details>` : ""}
        <details style="margin-top:8px"><summary class="kx-note" style="cursor:pointer">商品名でプラン区分を決めるルール（下のルールのほか、商品名に「自動更新」があれば自動更新、ほかは年間。商品マスタ名が決まったら、ここで変えられます）</summary>
          <textarea id="arRules" class="kx-in" rows="3" style="width:100%;margin-top:6px" placeholder="1行に1つ：商品名に含む文字 → 自動更新 または 年間（例：アチコチバース月額 → 自動更新）">${esc((d.rules || []).map((r) => `${r.match} → ${r.plan}`).join("\n"))}</textarea><button type="button" class="hp-b" id="arRulesSave">ルールを保存して同期</button></details>
        <div id="arDiffs" style="margin-top:10px"></div></details></div>` : "";
    body = syncBox + `<div class="kx-seg" style="margin-bottom:8px">${[["", "すべて"], ["自動更新", "自動更新"], ["年間", "年間"]].map(([k, l]) => `<button type="button" class="${pf === k ? "on" : ""}" data-ar-pf="${k}">${l}（${k ? d.all.filter((x) => x.plan === k).length : d.all.length}）</button>`).join("")}</div>` +
      tbl(["申込番号", "企業名", "空間URL", "プラン", "商品名", "契約開始月", "契約終了月", "ステータス", "解約予定", "解約申請日", "担当CS", ""], list.map((x) => `<tr><td>${esc(x.no || "—")}</td><td><b>${esc(x.name)}</b></td><td class="ib-url">${x.url ? `<small title="${esc(x.url)}">${esc(arUrlShort(x.url))}</small>` : '<span class="ar-st bad" title="空間URLが無いので、解約フォームは企業名で紐付けます">未登録</span>'}</td><td>${esc(x.plan)}</td><td><small>${esc(x.product || "—")}</small></td><td>${esc(arJp(x.start))}</td><td>${esc(arJp(x.end) || "—")}</td><td>${x.plan === "自動更新" ? arStTag(x.statusOn) : "—"}</td><td>${x.plan === "自動更新" ? arPlanCell(x, d.ym) : "—"}</td><td>${esc(x.cancelApplied || "—")}${x.cancelApplied ? ` <button type="button" class="hp-b" data-ar-app="${esc(x.id)}" title="お客様が解約フォームに書いた内容を見る">申請内容</button>` : ""}</td><td>${esc(kxSurname ? kxSurname(x.cs) : x.cs)}</td><td>${ed ? `<button type="button" class="hp-b" data-ar-edit="${esc(x.id)}">直す</button>${String(x.id).startsWith("test-") ? ` <button type="button" class="hp-b" data-ar-deltest="${esc(x.id)}" style="color:#B4441F">消す</button>` : KX_TEST ? ` <button type="button" class="hp-b" data-ar-clone="${esc(x.id)}" title="この会社のテスト用コピーを作る（本物は変わりません）">🧪 この会社でテスト</button>` : ""}` : ""}</td></tr>`), "まだ企業がありません（納品一覧シートと同期すると出てきます）")
      + `<datalist id="arAcAll"></datalist>`;
  }
  const ex = (d.exports || [])[0];
  { const tb = $("kxTopAr"); if (tb) { tb.hidden = false; tb.innerHTML = `<div class="ar-mon"><button type="button" data-ar-mv="-1">‹</button><b>${arJp(d.ym)}分</b><button type="button" data-ar-mv="1">›</button></div>
      <button type="button" class="kx-btn kx-pri" id="arXlsx">月次Excelをダウンロード</button>${ed ? '<button type="button" class="kx-btn" id="arAdd">＋ 自動更新の企業を登録</button><button type="button" class="kx-btn" id="arCsv">CSVでまとめて登録</button><input type="file" id="arCsvF" accept=".csv,text/csv" hidden>' : ""}
      <span class="kx-note">${ex ? `最後の出力：${esc(String(ex.at).slice(0, 16).replace("T", " "))}・第${ex.version}版` : "この月分はまだ出力していません"}</span>
      ${ed ? `<button type="button" class="kx-btn ${KX_TEST ? "kx-test-on" : ""}" id="arTestTg" title="テスト用の会社を出す・隠す（このブラウザだけ）">🧪 テスト${KX_TEST ? "中" : ""}</button>${KX_TEST ? '<button type="button" class="kx-btn" id="arTestAdd">＋ テスト用の会社</button>' : ""}` : ""}`; } }
  box.innerHTML = `    ${arFormAlertHtml(d)}${(() => { const al = d.alerts || {}; const items = [];
      if ((al.sfNotDone || []).length) items.push(`今月のSF計上がまだの企業が <b>${al.sfNotDone.length}社</b>（${esc(al.sfNotDone.slice(0, 3).join("・"))}${al.sfNotDone.length > 3 ? " ほか" : ""}）`);
      if ((al.unpaid || []).length) items.push(`未入金の企業が <b>${al.unpaid.length}社</b>（${esc(al.unpaid.slice(0, 3).join("・"))}）`);
      //   受注したばかりで契約開始月がまだの企業。入れるまで請求に入らないので、ここで気づけるようにする（2026-12-24 田中さん）
      if ((al.noStart || []).length) items.push(`契約開始月がまだの企業が <b>${al.noStart.length}社</b>（${esc(al.noStart.slice(0, 3).join("・"))}${al.noStart.length > 3 ? " ほか" : ""}）。入れるまで請求には入りません <button type="button" class="hp-b" data-ar-tab="wait">開始待ちを見る</button>`);
      return items.length ? `<div style="background:#FFF6F3;border:1px solid #F0C9B8;border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:13px;color:#7A2E12">${items.map((t) => `⚠ ${t}`).join("<br>")}</div>` : ""; })()}
    <div class="ar-cards"><div class="ar-card"><small>請求対象（更新確定）</small><b>${d.bill.length}</b><span>社・${(d.bill.length * d.price).toLocaleString()}円（税別）</span></div><div class="ar-card"><small>開始待ち</small><b>${(d.waiting || []).length}</b><span>社</span></div><div class="ar-card"><small>この月から解約（解約確定）</small><b>${nCx}</b><span>社</span></div><div class="ar-card${nStop ? " warn" : ""}"><small>未入金・停止</small><b>${nStop}</b><span>社</span></div></div>
    <div class="kx-seg" style="margin-bottom:10px">${tabs.map(([k, l]) => `<button type="button" class="${ar.tab === k ? "on" : ""}" data-ar-tab="${k}">${l}</button>`).join("")}</div>${body}`;
  document.querySelectorAll("#kxTopAr [data-ar-mv]").forEach((b) => b.addEventListener("click", () => { ar.ym = arAddYm(ar.ym, Number(b.dataset.arMv)); arLoad(); }));
  box.querySelectorAll("[data-ar-tab]").forEach((b) => b.addEventListener("click", () => { ar.tab = b.dataset.arTab; arRender(); }));
  box.querySelectorAll("[data-ib-ff]").forEach((b) => b.addEventListener("click", () => { ar.ff = b.dataset.ibFf; arRender(); }));
  box.querySelectorAll("[data-ib-open]").forEach((tr) => tr.addEventListener("click", () => arAppOpen(tr.dataset.ibOpen)));
  box.querySelectorAll("[data-al-go]").forEach((b) => b.addEventListener("click", () => { ar.tab = "form"; ar.ff = b.dataset.alGo; arRender(); const t = box.querySelector(".kx-seg [data-ib-ff]"); if (t) t.scrollIntoView({ block: "center", behavior: "smooth" }); }));
  arBadgeSet(arFormAl(d).unconfirmed);
  box.querySelectorAll("[data-ar-sf]").forEach((c) => c.addEventListener("change", () => arSaveMonth(c.dataset.arSf, { sf: c.checked })));
  box.querySelectorAll("[data-ar-paid]").forEach((c) => c.addEventListener("change", () => arSaveMonth(c.dataset.arPaid, { paid: c.value === "" ? null : c.value === "1" })));
  box.querySelectorAll("[data-ar-edit]").forEach((b) => b.addEventListener("click", () => arEdit(d.all.find((x) => String(x.id) === b.dataset.arEdit))));
  if ($("arAdd")) $("arAdd").addEventListener("click", () => arEdit(null));
  if ($("arXlsx")) $("arXlsx").addEventListener("click", arExcel);
  if ($("arTestTg")) $("arTestTg").onclick = () => { try { localStorage.setItem("kxTest", KX_TEST ? "0" : "1"); } catch {} location.reload(); };
  if ($("arTestAdd")) $("arTestAdd").onclick = async () => {
    const nm = prompt("テスト用の会社の名前（空ならおまかせ）。頭に【テスト】が付きます。\n自動更新・今月から・継続中で作り、申込番号は TEST-… になります", ""); if (nm == null) return;
    try { const r = await api("/api/kinxs/test-accounts", { method: "POST", body: JSON.stringify({ name: nm }) }); alert(`作りました：${r.name}\n申込番号：${r.no}\n\n解約フォームを試すときは、この申込番号と自分のメールアドレスで送ってください（自動返信は自分にだけ届きます）`); arLoad(); }
    catch (e) { alert(e.message); } };
  document.querySelectorAll("[data-ar-app]").forEach((b) => b.onclick = async () => {
    let r; try { r = await api(`/api/kinxs/autorenew/${encodeURIComponent(b.dataset.arApp)}/applications`); } catch (e) { alert(e.message); return; }
    const it = r.items || [];
    if (it.length) { arAppOpen(it[0].id); return; }
    alert("フォームからの申請は見つかりませんでした（手で解約予定にした契約か、フォームの申請と紐付いていません）");
  });
  document.querySelectorAll("[data-ar-clone]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { const r = await api("/api/kinxs/test-accounts", { method: "POST", body: JSON.stringify({ fromId: b.dataset.arClone }) });
      alert(`テスト用のコピーを作りました：${r.name}\n申込番号：${r.no}\n\n本物の会社は変わりません。解約を試すときは、このコピーを「直す」で解約予定にするか、解約フォームにこの申込番号と自分のメールアドレスで送ってください（自動返信は自分にだけ届きます）`); arLoad(); }
    catch (e) { alert(e.message); b.disabled = false; } });
  document.querySelectorAll("[data-ar-deltest]").forEach((b) => b.onclick = async () => { if (!confirm("このテスト用の会社を消しますか？（記録もいっしょに消えます）")) return; try { await api(`/api/kinxs/test-accounts/${encodeURIComponent(b.dataset.arDeltest)}`, { method: "DELETE" }); arLoad(); } catch (e) { alert(e.message); } });
  // 全企業：プランで絞る・同期・未突合の紐づけ・ルール
  box.querySelectorAll("[data-ar-pf]").forEach((b) => b.addEventListener("click", () => { ar.plan = b.dataset.arPf; arRender(); }));
  if ($("arSyncGo")) $("arSyncGo").addEventListener("click", async () => { $("arSyncGo").disabled = true; $("arSyncGo").textContent = "同期しています…"; try { const r = await api("/api/kinxs/autorenew-sync", { method: "POST", body: "{}" }); alert(`同期しました：シートの企業 ${r.rows || 0}社・突合 ${r.matched || 0}・更新 ${r.changed || 0}・未突合 ${(r.unmatched || []).length}`); } catch (e) { alert("同期できませんでした：" + e.message); } arLoad(); });
  if (box.querySelector("[data-un-go]")) { api(kxUsersUrl()).then((u) => { const dl = $("arAcAll"); if (dl) dl.innerHTML = (u.items || []).filter((i) => !i.archived).map((i) => `<option value="${esc(i.name)}"></option>`).join(""); ar._acc = u.items || []; }).catch(() => {}); }
  box.querySelectorAll("[data-un-go]").forEach((b) => b.addEventListener("click", async () => { const nm = (box.querySelector(`[data-un-in="${CSS.escape(b.dataset.unGo)}"]`) || {}).value || ""; const hit = (ar._acc || []).find((i) => i.name === nm.trim()); if (!hit) { alert("kinXsの会社を候補から選んでください"); return; } try { await api("/api/kinxs/autorenew-sync/link", { method: "POST", body: JSON.stringify({ key: b.dataset.unGo, accountId: hit.id }) }); arLoad(); } catch (e) { alert(e.message); } }));
  if ($("arRulesSave")) $("arRulesSave").addEventListener("click", async () => { const rules = $("arRules").value.split(/\n/).map((l) => l.split(/→|->|＝|=/)).filter((x) => x.length >= 2 && x[0].trim()).map((x) => ({ match: x[0].trim(), plan: /自動/.test(x[1]) ? "自動更新" : "年間" })); try { await api("/api/kinxs/autorenew-rules", { method: "PUT", body: JSON.stringify({ rules }) }); arLoad(); } catch (e) { alert(e.message); } });
  // 解約フォーム：シートの保存・要確認の当てはめ
  if ($("arDiffs")) (async () => { const box = $("arDiffs");
    try { const r = await api("/api/kinxs/autorenew-sync/diffs"); const it = r.items || [];
      box.innerHTML = `<details ${it.length ? "open" : ""}><summary class="kx-note" style="cursor:pointer"><b>納品一覧の契約終了月とkinXsの更新月のズレ：${it.length}社</b></summary>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0"><label style="font-size:12.5px"><input type="checkbox" id="arTruth" ${r.endTruth ? "checked" : ""}> 納品一覧の契約終了月を正にする（同期のたびにkinXsの更新月を合わせ、SFからは上書きしない）</label>${it.length ? '<button type="button" class="hp-b" id="arAlignAll">ズレを全部、納品一覧に合わせる</button>' : ""}</div>
        ${it.length ? `<div class="ar-tbl" style="max-height:320px;overflow:auto"><table><thead><tr><th>企業</th><th>納品一覧の契約終了月</th><th>kinXsの更新月</th><th>ズレ</th><th>CS</th><th></th></tr></thead><tbody>${it.map((x) => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(arJp(x.sheetEnd))}</td><td>${esc(arJp(x.renew) || "（なし）")}</td><td>${x.gap == null ? "—" : `${x.gap > 0 ? "+" : ""}${x.gap}ヶ月`}</td><td>${esc(x.cs || "")}</td><td><button type="button" class="hp-b" data-align="${esc(x.id)}">合わせる</button></td></tr>`).join("")}</tbody></table></div>` : '<div class="kx-note">ズレはありません</div>'}</details>`;
      const go = async (body) => { try { const a = await api("/api/kinxs/autorenew-sync/align", { method: "POST", body: JSON.stringify(body) }); if (a.aligned) alert(`${a.aligned}社の更新月を、納品一覧に合わせました`); arLoad(); } catch (e) { alert(e.message); } };
      $("arTruth").onchange = () => go({ truth: $("arTruth").checked, onlySetting: true });
      if ($("arAlignAll")) $("arAlignAll").onclick = () => { if (confirm(`${it.length}社のkinXsの更新月を、納品一覧の契約終了月に合わせます。よいですか？`)) go({}); };
      box.querySelectorAll("[data-align]").forEach((b) => b.onclick = () => go({ ids: [b.dataset.align] }));
    } catch (e) { box.innerHTML = `<div class="kx-note">ズレを読めませんでした：${esc(e.message)}</div>`; } })();
  if ($("arHookScript")) $("arHookScript").onclick = async () => {
    const box = $("arHookBox"); box.hidden = false; box.innerHTML = '<span class="kx-note">作っています…</span>';
    try { const r = await api("/api/kinxs/autorenew/form-hook-script");
      box.innerHTML = `<div class="kx-note">解約フォームの編集画面 → 右上の「︙」→「スクリプト エディタ」に下を貼って保存 → 左の「⏰ トリガー」→「トリガーを追加」→ 関数「kinxsNotify」・イベントのソース「フォームから」・種類「フォーム送信時」→ 保存（Googleの許可を求められたら「許可」）。これで、送られた瞬間に更新確定・解約月が変わります。</div>
        <textarea class="kx-in" rows="7" readonly style="width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;margin-top:6px">${esc(r.script)}</textarea>
        <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="hp-b" id="arHookCopy">コピー</button><button type="button" class="hp-b" id="arHookRenew" title="合言葉を作り直す（前に貼ったスクリプトは動かなくなります）">合言葉を作り直す</button></div>`;
      $("arHookCopy").onclick = async () => { try { await navigator.clipboard.writeText(r.script); $("arHookCopy").textContent = "コピーしました"; } catch { box.querySelector("textarea").select(); } };
      $("arHookRenew").onclick = async () => { if (!confirm("合言葉を作り直しますか？前に貼ったスクリプトは動かなくなるので、貼り直しが要ります")) return; await api("/api/kinxs/autorenew/form-hook-script?renew=1"); $("arHookScript").click(); };
    } catch (e) { box.innerHTML = `<span class="kx-note">作れませんでした：${esc(e.message)}</span>`; } };
  if ($("arConnLink")) $("arConnLink").onclick = async () => {
    const em = $("arReplyOwner").value.trim(); if (!em) { alert("先に「自動返信を送る人」にアドレスを入れてください（例：doc_support@neo-career.co.jp）"); return; }
    try { const r = await api(`/api/kinxs/autorenew/connect-link?email=${encodeURIComponent(em)}`);
      try { await navigator.clipboard.writeText(r.link); } catch {}
      prompt(`${r.email} の Google 連携リンクです（コピーしました）。${r.connected ? "\n※ もう連携ずみです。つなぎ直すときだけ使ってください。" : ""}\n\n${r.email} で Google にログインしたブラウザ（シークレットウィンドウがおすすめ）でこのリンクを開き、「許可」を押すと連携できます。kinbot へのログインは要りません。終わったら、ここで「保存して読む」を押してください。`, r.link);
    } catch (e) { alert(e.message); } };
  // 設定は、変えたらすぐ保存（ボタンを押さなくてよい）（2026-11-10 田中さん）。シートのURLを変えたときだけ読み直して描き直す
  const arFormBody = () => ({ sheet: $("arSheet").value, replyOn: $("arReplyOn").checked, replyOwner: $("arReplyOwner").value, replyFrom: $("arReplyFrom").value, replyAlso: $("arReplyAlso") ? $("arReplyAlso").value : undefined, replyCs: $("arReplyCs") ? $("arReplyCs").checked : undefined, shareDay: $("arShareDay") ? $("arShareDay").value : undefined, replyDept: $("arReplyDept") ? $("arReplyDept").value : undefined, replyMail: $("arReplyMail") ? $("arReplyMail").value : undefined, replyTel: $("arReplyTel") ? $("arReplyTel").value : undefined });
  const arFormSave = async (reload) => { const st = $("arAutoSt"); if (st) st.textContent = "保存しています…";
    try { const r = await api("/api/kinxs/autorenew-settings", { method: "PUT", body: JSON.stringify({ ...arFormBody(), intake: !!reload }) }); if (r.intake && r.intake.error) alert("シートを読めませんでした：" + r.intake.error);
      if (st) st.textContent = "✓ 保存しました"; if (reload) arLoad(); } catch (e) { if (st) st.textContent = "保存できませんでした：" + e.message; } };
  let arFormT = null;
  ["arReplyOwner", "arReplyFrom", "arReplyAlso", "arShareDay", "arReplyDept", "arReplyMail", "arReplyTel"].forEach((k) => { const el = $(k); if (!el) return; el.addEventListener("input", () => { clearTimeout(arFormT); arFormT = setTimeout(() => arFormSave(false), 900); }); el.addEventListener("change", () => { clearTimeout(arFormT); arFormSave(false); }); });
  ["arReplyOn", "arReplyCs"].forEach((k) => { const el = $(k); if (el) el.addEventListener("change", () => arFormSave(false)); });
  if ($("arSheet")) $("arSheet").addEventListener("change", () => arFormSave(true));
  if ($("arSheetSave")) $("arSheetSave").addEventListener("click", () => arFormSave(true));
  // CSV でまとめて登録（見出し：企業名・申込番号・契約開始月・プラン・ステータス）
  if ($("arCsv")) $("arCsv").addEventListener("click", () => $("arCsvF").click());
  if ($("arCsvF")) $("arCsvF").addEventListener("change", async (e) => {
    const f = e.target.files[0]; if (!f) return; const txt = await f.text(); const rows = (typeof kxCsvParse === "function" ? kxCsvParse(txt) : txt.split(/\r?\n/).map((l) => l.split(","))).filter((r) => r.some((c) => String(c).trim()));
    if (rows.length < 2) { alert("見出しの行と、1行以上のデータが要ります"); return; }
    const h = rows[0].map((x) => String(x).replace(/[\s　]/g, "")); const ix = (re) => h.findIndex((x) => re.test(x));
    const iN = ix(/企業名|会社名|取引先/), iNo = ix(/申込番号|契約番号|サーカス/), iS = ix(/契約開始|開始月/), iP = ix(/プラン/), iSt = ix(/ステータス|状態/), iU = ix(/空間URL|URL/i);
    if (iN < 0) { alert("「企業名」の列が見つかりません"); return; }
    const list = rows.slice(1).map((r) => ({ name: String(r[iN] || "").trim(), no: iNo >= 0 ? String(r[iNo] || "").trim() : "", start: iS >= 0 ? String(r[iS] || "").trim() : "", plan: iP >= 0 && String(r[iP] || "").trim() ? String(r[iP]).trim() : "自動更新", status: iSt >= 0 && String(r[iSt] || "").trim() ? String(r[iSt]).trim() : "継続中", url: iU >= 0 ? String(r[iU] || "").trim() : "" })).filter((r) => r.name);
    if (!confirm(`${list.length}社を、自動更新の企業として登録します（kinXsの会社名と照らします）。よろしいですか？`)) { e.target.value = ""; return; }
    try { const r = await api("/api/kinxs/autorenew-import", { method: "POST", body: JSON.stringify({ rows: list }) }); const ng = (r.results || []).filter((x) => !x.ok); const dup = (r.results || []).filter((x) => x.urlDup && x.urlDup.length); alert(`${(r.results || []).length - ng.length}社を登録しました${ng.length ? `\n\nkinXsに見つからなかった会社（${ng.length}社）：\n${ng.slice(0, 15).map((x) => x.name).join("\n")}` : ""}${dup.length ? `\n\n注意：同じ空間URLがほかの契約にも登録されています（${dup.length}社）：\n${dup.slice(0, 10).map((x) => `${x.name} ＝ ${x.urlDup.join("・")}`).join("\n")}` : ""}`); arLoad(); } catch (er) { alert(er.message); }
    e.target.value = "";
  });
  box.querySelectorAll("[data-ar-rc]").forEach((i) => i.addEventListener("change", () => { if ($("arRcSave")) $("arRcSave").click(); }));   // 突合の件数も、変えたらすぐ保存
  if ($("arRcSave")) $("arRcSave").addEventListener("click", async () => {
    const v = (k) => { const i = box.querySelector(`[data-ar-rc="${k}"]`); return i && i.value !== "" ? Number(i.value) : null; };
    try { await api(`/api/kinxs/autorenew-recon/${d.ym}`, { method: "PUT", body: JSON.stringify({ invoices: v("invoices"), bv: v("bv") }) }); $("arRcSt").textContent = "保存しました"; arLoad(); } catch (e) { $("arRcSt").textContent = e.message; }
  });
}
async function arSaveMonth(id, patch) {
  const cur = (ar.data.all.find((x) => String(x.id) === String(id)) || {});
  const mo = { sf: patch.sf !== undefined ? patch.sf : cur.sf, paid: patch.paid !== undefined ? patch.paid : cur.paid };
  try { await api(`/api/kinxs/autorenew/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ months: { [ar.ym]: mo }, ...(patch.paid === false ? { status: "未入金" } : {}) }) }); arLoad(); } catch (e) { alert(e.message); }
}
// 企業の登録・直す（プラン区分・申込番号・契約開始月・ステータス・解約）
async function arEdit(x) {
  const isNew = !x; let accts = [];
  if (isNew) { try { const u = await api(kxUsersUrl()); accts = (u.items || []).filter((i) => !i.archived); } catch {} }
  document.querySelectorAll(".ar-bg").forEach((n) => n.remove());
  const bg = document.createElement("div"); bg.className = "ar-bg"; bg.style.cssText = "position:fixed;inset:0;background:rgba(10,30,22,.45);z-index:9000;display:flex;align-items:flex-start;justify-content:center;padding:40px 14px;overflow:auto";
  const st = ["継続中", "解約予定", "解約済", "未入金", "停止"];
  bg.innerHTML = `<div style="background:#fff;border-radius:16px;width:min(560px,100%);padding:18px 20px">
    <b style="font-size:16px">${isNew ? "自動更新の企業を登録" : esc(x.name)}</b><div style="height:12px"></div>
    ${isNew ? `<div class="ar-f"><span>会社（kinXs）</span><input list="arAcList" id="arAc" placeholder="会社名で探す"><datalist id="arAcList">${accts.map((a) => `<option value="${esc(a.name)}"></option>`).join("")}</datalist></div>` : ""}
    <div class="ar-f"><span>プラン区分</span><select id="arPlan"><option ${!x || x.plan === "自動更新" ? "selected" : ""}>自動更新</option><option ${x && x.plan === "年間" ? "selected" : ""}>年間</option></select></div>
    <div class="ar-f"><span>申込番号（サーカス）</span><div style="display:flex;gap:6px"><input id="arNo" value="${esc((x && x.no) || "")}" placeholder="解約フォームとの突合キー" style="flex:1"><button type="button" class="hp-b" id="arNoSf">SFから読む</button></div></div>
    <div class="kx-note" id="arNoSt" style="margin:-4px 0 8px 138px"></div>
    <div class="ar-f"><span>空間URL<small style="display:block;font-weight:400;color:#6A7A72">解約フォームの紐付けに使う</small></span><input id="arUrl" value="${esc((x && x.url) || "")}" placeholder="https://…（アチコチバースのURL）"></div>
    <div class="ar-f"><span>契約開始月</span><input type="month" id="arStart" value="${esc(x ? x.start || "" : arYmNow())}"></div>
    <div class="ar-f"><span>ステータス</span><select id="arSt">${st.map((s) => `<option value="${s}" ${(x ? x.status : "継続中") === s ? "selected" : ""}>${{ 継続中: "通常（解約の申請なし）", 解約予定: "解約の申請あり", 解約済: "解約済" }[s] || s}</option>`).join("")}</select></div>
    <div class="ar-f"><span>解約申請日</span><input type="date" id="arCxA" value="${esc((x && x.cancelApplied) || "")}"></div>
    <div class="ar-f"><span>停止希望月<small style="display:block;font-weight:400;color:#6A7A72">この月から使わない</small></span><input type="month" id="arCxW" value="${esc((x && x.cancelWish) || "")}"></div>
    <div class="ar-f"><span>申請者・連絡先</span><div style="display:flex;gap:6px"><input id="arAp" value="${esc((x && x.applicant) || "")}" placeholder="申請者名" style="flex:1"><input id="arCt" value="${esc((x && x.contact) || "")}" placeholder="メール・電話" style="flex:1"></div></div>
    <div class="ar-f"><span>メモ</span><input id="arNote" value="${esc((x && x.note) || "")}"></div>
    <div class="kx-note" id="arCxNote" style="margin:4px 0 10px"></div>
    ${!isNew ? '<details id="arHist"><summary class="kx-note" style="cursor:pointer">変更の履歴</summary><div class="kx-note">読み込み中…</div></details>' : ""}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px"><button type="button" class="hp-b" data-x>やめる</button><button type="button" class="kx-btn kx-pri" data-save>${isNew ? "登録する" : "保存する"}</button></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove(); bg.addEventListener("click", (e) => { if (e.target === bg) close(); }); bg.querySelector("[data-x]").addEventListener("click", close);
  // 停止月の見込み（サーバーと同じルール：選んだ月と最短停止月の遅い方）（2026-11-16）
  const note = () => { const a = $("arCxA").value, w = $("arCxW").value; if (!w) { $("arCxNote").textContent = ""; return; } const i = arStopCalc(a, w); $("arCxNote").textContent = `停止月：${arJp(i.stop)}（最終利用月 ${arJp(i.last)}末まで）${i.overdue ? `／締切（${arJp(arAddYm(w, -1))}15日）を過ぎた申請なので後ろにずれます` : ""}`; };
  ["arCxA", "arCxW"].forEach((k) => $(k).addEventListener("input", note)); note();
  // サーカスの申込番号を SF の商談から読む（会社を選んだときは自動で）
  const readNo = async () => {
    let id = x && x.id; if (!id) { const nm = ($("arAc") || {}).value || ""; const hit = accts.find((a) => a.name === nm.trim()); id = hit && hit.id; }
    if (!id) { $("arNoSt").textContent = "先に会社を選んでください"; return; }
    $("arNoSt").textContent = "SFの商談から読んでいます…";
    try { const r = await api(`/api/kinxs/autorenew/${encodeURIComponent(id)}/circus`); const it = r.items || [];
      if (!it.length) { $("arNoSt").textContent = r.note || "SFの商談に申込番号が見つかりませんでした"; return; }
      if (!$("arNo").value) $("arNo").value = it[0].no;
      $("arNoSt").innerHTML = it.length > 1 ? `SFの「${esc(r.field || "サーカス")}」：${it.slice(0, 4).map((o) => `<a href="#" data-no="${esc(o.no)}">${esc(o.no)}</a>（${esc(o.close || "")}）`).join("・")}` : `SFの「${esc(r.field || "サーカス")}」から入れました（${esc(it[0].opp || "")}）`;
      $("arNoSt").querySelectorAll("[data-no]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); $("arNo").value = a.dataset.no; }));
    } catch (e) { $("arNoSt").textContent = e.message; }
  };
  $("arNoSf").addEventListener("click", readNo);
  if ($("arAc")) $("arAc").addEventListener("change", () => { if (!$("arNo").value) readNo(); });
  if (!isNew) api(`/api/kinxs/autorenew/${encodeURIComponent(x.id)}/history`).then((h) => { const el = bg.querySelector("#arHist div"); if (el) el.innerHTML = (h.items || []).map((i) => `${esc(String(i.at).slice(0, 16).replace("T", " "))}　${esc(i.by_user)}　${esc(Object.entries(i.change || {}).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join("・"))}`).join("<br>") || "まだありません"; }).catch(() => {});
  bg.querySelector("[data-save]").addEventListener("click", async () => {
    let id = x && x.id;
    if (isNew) { const nm = $("arAc").value.trim(); const hit = accts.find((a) => a.name === nm); if (!hit) { alert("kinXsの会社を一覧から選んでください（まだ無い会社は、SFで計上されると出てきます）"); return; } id = hit.id; }
    const body = { plan: $("arPlan").value, no: $("arNo").value, url: $("arUrl").value, start: $("arStart").value, status: $("arSt").value, cancelApplied: $("arCxA").value, cancelWish: $("arCxW").value, applicant: $("arAp").value, contact: $("arCt").value, note: $("arNote").value };
    if (!body.cancelWish && body.status === "解約予定") { alert("解約の申請ありにするときは、停止希望月（使わなくなる最初の月）を入れてください"); return; }
    try { const r = await api(`/api/kinxs/autorenew/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }); close(); arLoad();
      if (r.urlDup && r.urlDup.length) alert(`保存しました。\n\n注意：同じ空間URLが、ほかの契約にも登録されています：\n${r.urlDup.join("\n")}\n\n解約フォームは、止まっていない契約に先に紐付けます。どちらかが間違っていれば直してください。`); } catch (e) { alert(e.message); }
  });
}
// ===== 解約フォーム連携（2026-11-16 改修指示書）：判定・アラート・申請詳細 =====
// 停止月の計算（サーバーの arStopInfo と同じ）：最短停止月＝申請日が1〜15日なら翌月、16日以降は翌々月。停止月＝選んだ月と最短の遅い方
function arStopCalc(applied, wish) {
  const a = String(applied || "").slice(0, 10); const w = /^\d{4}-\d{2}$/.test(String(wish || "")) ? wish : "";
  const earliest = /^\d{4}-\d{2}-\d{2}$/.test(a) ? arAddYm(a.slice(0, 7), Number(a.slice(8, 10)) <= 15 ? 1 : 2) : "";
  const stop = !earliest ? w : (w && w > earliest ? w : earliest);
  return { wish: w, earliest, stop, last: stop ? arAddYm(stop, -1) : "", overdue: !!(w && stop && stop > w) };
}
// URLの比べ方（サーバーの arUrlKey と同じ）
function arUrlKey(u) { let t = String(u || "").normalize("NFKC").replace(/\s/g, ""); if (!t) return ""; return t.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase(); }
function arUrlShort(u) { const k = arUrlKey(u); return k.length > 34 ? `${k.slice(0, 33)}…` : k; }
function arAtText(at, applied) { if (!at) return applied || "—"; const d = new Date(new Date(at).getTime() + 9 * 3600000); const p = (n) => String(n).padStart(2, "0"); const t = `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`; return d.getUTCHours() || d.getUTCMinutes() ? `${t} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : t; }
function arFormAl(d) { return ((d && d.alerts) || {}).form || { unconfirmed: 0, unconfirmedNames: [], unlinked: 0, overdue: 0, replyFailed: 0 }; }
function arLinkTag(x) {
  if (x.ignored) return '<span class="ar-st done">無視</span>';
  const s = x.linkState || ""; const c = !x.linked ? "bad" : /要確認/.test(s) ? "cx" : "";
  return `<span class="ar-st ${c}">${esc(s || (x.linked ? "紐付け済" : "未紐付け"))}</span>`;
}
// 丸みのある小さなアイコン（絵文字は使わない決まり）
const AR_IC = {
  bell: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>',
  warn: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
};
// 画面の一番上の解約フォームのアラート。未確認は濃い赤・白の太字。押すと「解約フォーム」タブの該当の絞り込みへ。確認済になるまで消えない
function arFormAlertHtml(d) {
  const a = arFormAl(d); const out = [];
  if (a.unconfirmed) out.push(`<button type="button" class="ar-al ar-al-new" data-al-go="un">${AR_IC.bell}<span>新しい解約申請が${a.unconfirmed}件あります（未確認）：${esc((a.unconfirmedNames || []).slice(0, 1).join(""))}${a.unconfirmed > 1 ? " ほか" : ""}</span></button>`);
  if (a.unlinked) out.push(`<button type="button" class="ar-al ar-al-red" data-al-go="nl">${AR_IC.warn}<span>契約に紐付いていない解約申請が${a.unlinked}件あります。紐付けを確認してください</span></button>`);
  if (a.overdue) out.push(`<button type="button" class="ar-al ar-al-or" data-al-go="od">${AR_IC.warn}<span>申請期限を過ぎた解約申請が${a.overdue}件あります（停止月を1ヶ月後ろ倒しで判定済）</span></button>`);
  if (a.replyFailed) out.push(`<button type="button" class="ar-al ar-al-or" data-al-go="un">${AR_IC.warn}<span>自動返信メールの送信に失敗した申請が${a.replyFailed}件あります</span></button>`);
  return out.length ? `<div class="ar-als">${out.join("")}</div>` : "";
}
// サイドメニューの「DOC自動更新」に未確認の数
function arBadgeSet(n) {
  const nav = document.querySelector(".kx-nav[data-view='ar']"); if (!nav) return;
  let b = nav.querySelector(".ar-badge"); if (!n) { if (b) b.remove(); document.querySelectorAll('.kx-grp[data-grp="renew"] .kx-grp-h .ar-badge').forEach((x) => x.remove()); return; }
  if (!b) { b = document.createElement("span"); b.className = "ar-badge ar-badge-nav"; b.title = "未確認の解約申請"; nav.appendChild(b); }
  b.textContent = String(n);
  // 子は畳んでいて見えないので、親の「更新管理」にも同じ数を出す（2026-11-23）
  const p = document.querySelector('.kx-grp[data-grp="renew"] .kx-grp-h > .kx-nav'); if (p) { let pb = p.querySelector(".ar-badge"); if (!pb) { pb = document.createElement("span"); pb.className = "ar-badge ar-badge-nav"; pb.title = "未確認の解約申請"; p.appendChild(pb); } pb.textContent = String(n); }
}
if (VIEW !== "ar") api("/api/kinxs/autorenew-badge").then((r) => arBadgeSet((r && r.n) || 0)).catch(() => {});
// 申請詳細（2026-11-16 改修指示書 6-2）：全回答・判定結果・紐付け先・自動返信・操作（紐付けの変更・確認済・メモ・無視）・紐付けの履歴・同じ契約の過去の申請
async function arAppOpen(id) {
  let r; try { r = await api(`/api/kinxs/autorenew-inbox/${encodeURIComponent(id)}`); } catch (e) { alert(e.message); return; }
  const x = r.item; const ed = !!r.canEdit; const acc = x.account;
  document.querySelectorAll(".ar-app-bg").forEach((n) => n.remove());
  const bg = document.createElement("div"); bg.className = "kx-drawer-bg ar-app-bg"; bg.style.cssText = "display:flex;align-items:flex-start;justify-content:center;padding:32px 12px;overflow:auto;";
  const contracts = ((ar.data && ar.data.all) || []).filter((c) => c.plan === "自動更新" || (acc && String(c.id) === String(acc.id)));
  const reply = x.replied ? `<span class="ar-st">送信済</span> <small>${esc(x.replyAt ? arAtText(x.replyAt) : "")}</small>` : x.legacy ? '<span class="ar-st done">記録なし</span>' : `<span class="ar-st bad">失敗</span> <small>${esc(x.replyError || "")}</small>`;
  const dl = (pairs) => `<dl class="ar-app-dl">${pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const candHtml = (x.candidates || []).length && !x.linked ? `<div class="kx-note" style="margin:8px 0 4px">候補（似ている順）</div>${x.candidates.map((c) => `<div class="ib-cand"><span><b>${esc(c.name)}</b> <small>${esc(c.no || "申込番号なし")}${c.url ? `・${esc(arUrlShort(c.url))}` : "・URL未登録"}</small></span>${ed ? `<button type="button" class="hp-b" data-ib-link="${esc(c.id)}">この契約に紐付ける</button>` : ""}</div>`).join("")}` : "";
  bg.innerHTML = `<div class="ar-card ar-panel ar-app" style="width:min(720px,96vw);background:#fff;padding:18px 20px;border-radius:14px">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px"><b style="font-size:16px">解約申請：${esc(x.company)}</b>${x.confirmed ? '<span class="ar-st done">確認済</span>' : '<span class="ar-st bad">未確認</span>'}${arLinkTag(x)}${x.overdue ? '<span class="ar-st warnc">期限超過</span>' : ""}<button type="button" class="hp-b" data-x style="margin-left:auto">閉じる</button></div>
    <div class="ib-sec"><h4>判定結果</h4>${dl([["申請日時", esc(arAtText(x.at, x.applied))], ["選択月", esc(arJp(x.wish) || "—")], ["最短停止月", esc(arJp(x.earliest) || "—")], ["停止月", `<b>${esc(arJp(x.stop) || "—")}</b>（${esc(arJp(x.stop) || "")}1日から使えない）`], ["最終利用月", `${esc(arJp(x.last) || "—")}（末日まで利用・この月分まで請求）`], ["期限超過", x.overdue ? `<b style="color:#B4441F">あり</b>（締切 ${esc(arJp(arAddYm(x.wish, -1)))}15日を過ぎたため後ろにずらしました）` : "なし"]])}</div>
    <div class="ib-sec"><h4>紐付け先の契約</h4>${acc ? dl([["申込番号", esc(acc.no || "—")], ["企業名", `<b>${esc(acc.name)}</b>`], ["空間URL", acc.url ? esc(acc.url) : '<span class="ar-st bad">未登録</span>'], ["契約開始月", esc(arJp(acc.start) || "—")], ["紐付け状態", arLinkTag(x)]]) : '<div class="kx-note">まだ契約に紐付いていません</div>'}
      ${candHtml}
      ${ed && !x.ignored ? `<div class="ib-pick"><input list="ibAcList" id="ibAcIn" class="kx-in" placeholder="契約を企業名・申込番号で探す"><datalist id="ibAcList">${contracts.map((c) => `<option value="${esc(c.name)}${c.no ? `（${esc(c.no)}）` : ""}"></option>`).join("")}</datalist><button type="button" class="kx-btn" id="ibLinkGo">${acc ? "紐付けを変える" : "紐付ける"}</button>${acc ? '<button type="button" class="hp-b" id="ibUnlink">紐付けを外す</button>' : ""}</div>` : ""}</div>
    <div class="ib-sec"><h4>自動返信メール</h4>${dl([["送信状態", reply], ["宛先", esc(x.email || "—")]])}</div>
    <div class="ib-sec"><h4>フォームの回答</h4>${dl(Object.entries(x.raw || {}).filter(([k, v]) => k && String(v ?? "").trim() !== "").map(([k, v]) => [k, esc(String(v ?? ""))]))}${r.sheet ? `<a class="hp-b" href="${esc(r.sheet)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:6px;text-decoration:none">回答シートを開く ↗</a>` : ""}</div>
    <div class="ib-sec"><h4>CSのメモ</h4><textarea id="ibMemo" class="kx-in" rows="3" style="width:100%;box-sizing:border-box" placeholder="対応の記録（だれに連絡した・何を確かめた など）" ${ed ? "" : "readonly"}>${esc(x.memo || "")}</textarea><div class="kx-note" id="ibMemoSt"></div></div>
    ${(x.log || []).length ? `<details class="ib-sec"><summary class="kx-note" style="cursor:pointer">紐付けの変更履歴（${x.log.length}）</summary>${x.log.slice().reverse().map((l) => `<div class="kx-note">${esc(arAtText(l.at))}　${esc(l.by || "")}　${esc(l.note || "")}${l.toName ? `：${esc(l.toName)}` : ""}</div>`).join("")}</details>` : ""}
    ${(r.others || []).length ? `<details class="ib-sec"><summary class="kx-note" style="cursor:pointer">この契約の過去の申請（${r.others.length}）</summary>${r.others.map((o) => `<div class="ib-cand"><span>${esc(arAtText(o.at, o.applied))}　停止月 ${esc(arJp(o.stop) || "—")}　${o.confirmed ? "確認済" : "未確認"}</span><button type="button" class="hp-b" data-ib-other="${o.id}">開く</button></div>`).join("")}</details>` : ""}
    ${x.confirmedBy ? `<div class="kx-note">確認：${esc(x.confirmedBy)}　${esc(x.confirmedAt ? arAtText(x.confirmedAt) : "")}</div>` : ""}
    ${ed ? `<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">${x.ignored ? "" : '<button type="button" class="hp-b" id="ibIgnore" style="color:#B4441F">無視する（解約として扱わない）</button>'}${x.confirmed ? '<button type="button" class="hp-b" id="ibUnconf">未確認に戻す</button>' : '<button type="button" class="kx-btn kx-pri" id="ibConf">確認済にする</button>'}</div>` : ""}</div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg || e.target.closest("[data-x]")) close(); });
  const post = async (body, msg) => { try { const res = await api(`/api/kinxs/autorenew-inbox/${encodeURIComponent(x.id)}`, { method: "POST", body: JSON.stringify(body) }); if (msg) msg(res); arLoad(); arAppOpen(x.id); return res; } catch (e) { alert(e.message); return null; } };
  // 紐付け：申請のURLが契約の空間URLと違う（か未登録）なら、契約の空間URLを書き換えるか聞く
  const linkTo = async (cid) => {
    const c = ((ar.data && ar.data.all) || []).find((y) => String(y.id) === String(cid)) || {};
    let updateUrl = false;
    if (x.url && arUrlKey(x.url) !== arUrlKey(c.url || "")) updateUrl = confirm(`この契約の空間URLを申請のURLで更新しますか？\n\n契約：${c.name || ""}\nいまの空間URL：${c.url || "（未登録）"}\n申請のURL：${x.url}`);
    await post({ accountId: cid, updateUrl }, (res) => { if (res && res.cancelMonth) alert(`紐付けました（停止月 ${arJp(res.cancelMonth)}）${res.urlUpdated ? "\n空間URLも更新しました" : ""}`); });
  };
  bg.querySelectorAll("[data-ib-link]").forEach((b) => b.onclick = () => linkTo(b.dataset.ibLink));
  if (bg.querySelector("#ibLinkGo")) bg.querySelector("#ibLinkGo").onclick = () => {
    const v = bg.querySelector("#ibAcIn").value.trim(); const hit = contracts.find((c) => `${c.name}${c.no ? `（${c.no}）` : ""}` === v) || contracts.filter((c) => c.name === v)[0];
    if (!hit) { alert("契約を候補から選んでください"); return; } linkTo(hit.id);
  };
  if (bg.querySelector("#ibUnlink")) bg.querySelector("#ibUnlink").onclick = () => { if (confirm("この申請の紐付けを外しますか？\n（紐付け先の契約が、この申請で解約予定になっていれば、解約の申請なしに戻します）")) post({ unlink: true }); };
  if (bg.querySelector("#ibConf")) bg.querySelector("#ibConf").onclick = () => { if (!x.linked && !confirm("まだ契約に紐付いていません。このまま確認済にしますか？")) return; post({ confirm: true }); };
  if (bg.querySelector("#ibUnconf")) bg.querySelector("#ibUnconf").onclick = () => post({ confirm: false });
  if (bg.querySelector("#ibIgnore")) bg.querySelector("#ibIgnore").onclick = () => { if (confirm("この申請を無視しますか？（解約として扱いません。いたずら・重複の申請のときに使います）")) post({ ignore: true, confirm: true }); };
  bg.querySelectorAll("[data-ib-other]").forEach((b) => b.onclick = () => arAppOpen(b.dataset.ibOther));
  const memo = bg.querySelector("#ibMemo");
  if (memo && ed) { let t = null; const save = async () => { try { await api(`/api/kinxs/autorenew-inbox/${encodeURIComponent(x.id)}`, { method: "POST", body: JSON.stringify({ memo: memo.value }) }); bg.querySelector("#ibMemoSt").textContent = "保存しました"; } catch (e) { bg.querySelector("#ibMemoSt").textContent = "保存できませんでした：" + e.message; } };
    memo.addEventListener("input", () => { clearTimeout(t); bg.querySelector("#ibMemoSt").textContent = ""; t = setTimeout(save, 900); }); memo.addEventListener("change", () => { clearTimeout(t); save(); }); }
}
// 月次Excel（5つのシート）。ファイル名に対象月・出力日・版数
async function arExcel() {
  const d = ar.data; if (!d) return;
  if (!window.XLSX) { await new Promise((ok, ng) => { const s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"; s.onload = ok; s.onerror = () => ng(new Error("Excelの部品を読み込めませんでした")); document.head.appendChild(s); }).catch((e) => alert(e.message)); if (!window.XLSX) return; }
  const counts = { bill: d.bill.length, new: (d.diff || []).filter((x) => x.kind === "新規").length, cancel: d.cancels.length, stop: (d.diff || []).filter((x) => x.kind === "停止").length };
  let ver = 1, by = window.__kxMe || ""; if (!KX_TEST) try { const r = await api("/api/kinxs/autorenew-export", { method: "POST", body: JSON.stringify({ ym: d.ym, counts }) }); ver = r.version || 1; by = r.by || by; } catch {}   // テスト中は出力の記録に残さない
  const now = new Date(Date.now() + 9 * 3600000); const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}`;
  const nowStr = `${now.getUTCFullYear()}/${now.getUTCMonth() + 1}/${now.getUTCDate()} ${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}`;
  const X = window.XLSX, wb = X.utils.book_new();
  // 2026-11-11 仕様変更指示書：タブは「更新確定一覧」「解約確定」の2つ。A1＝○月分、2行目＝合計（SUM関数）、3行目＝見出し、4行目から
  const title = `${d.ym.slice(0, 4)}年${Number(d.ym.slice(5, 7))}月分`;
  const fmt = "#,##0";
  { const rows = d.bill; const last = 3 + rows.length;
    const aoa = [[title], ["", "", "合計", null, null], ["申込番号", "企業名", "ステータス", "売上", "原価"], ...rows.map((x) => [x.no, x.name, x.statusOn, d.price, d.cost || 3000])];
    const ws = X.utils.aoa_to_sheet(aoa);
    ws["D2"] = { t: "n", f: rows.length ? `SUM(D4:D${last})` : "0", z: fmt }; ws["E2"] = { t: "n", f: rows.length ? `SUM(E4:E${last})` : "0", z: fmt };
    for (let r = 4; r <= last; r++) { if (ws[`D${r}`]) ws[`D${r}`].z = fmt; if (ws[`E${r}`]) ws[`E${r}`].z = fmt; }
    ws["!cols"] = [{ wch: 18 }, { wch: 36 }, { wch: 12 }, { wch: 12 }, { wch: 12 }];
    X.utils.book_append_sheet(wb, ws, "更新確定一覧"); }
  { const ws = X.utils.aoa_to_sheet([[title], [], ["申込番号", "企業名", "ステータス"], ...d.cancels.map((x) => [x.no, x.name, x.statusOn])]);
    ws["!cols"] = [{ wch: 18 }, { wch: 36 }, { wch: 12 }];
    X.utils.book_append_sheet(wb, ws, "解約確定"); }
  X.writeFile(wb, `${KX_TEST ? "テスト_" : ""}DOC自動更新_${d.ym.slice(0, 4)}年${Number(d.ym.slice(5, 7))}月分_${stamp}出力${ver > 1 ? `_第${ver}版` : ""}.xlsx`);
  arLoad();
}
if (VIEW === "ar") { if ($("kxPageName")) $("kxPageName").textContent = "自動更新"; arLoad(); }

// ===================== メール配信（一斉配信・返信）（2026-11-10 田中さん）=====================
const ml = { users: null, sel: new Set(), targets: [], drafts: {}, prompt: "", results: {} };
async function mlLoad() {
  const box = $("vMailBody"); if (!box) return;
  box.innerHTML = '<div class="ar-empty">読み込んでいます…</div>';
  try { const ms = await api("/api/kinxs/mail/settings").catch(() => ({})); ml.mwAddr = ms.mwAddr || "support_x@mochica.jp"; ml.mwName = ms.mwName || ""; ml.mwUrl = ms.mwUrl || "https://mochica-mailwise.cybozu.com/m/mw.cgi?wid=37"; if (ml.mw === undefined) ml.mw = true; } catch {}
  try { const d = await api(kxUsersUrl()); ml.users = (d.items || []).filter((x) => !x.archived); kxSur = kxSurnameMap(ml.users.map((x) => x.cs).filter(Boolean)); mlRender(); } catch (e) { box.innerHTML = `<div class="ar-empty">読み込めませんでした：${esc(e.message)}</div>`; }
}
function mlRender() {
  const box = $("vMailBody"); const us = ml.users || [];
  const css = [...new Set(us.map((x) => kxSurname(x.cs)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  const phs = [...new Set(us.map((x) => x.label).filter(Boolean))];
  const f = ml.f || (ml.f = { cs: "", ph: "", q: "" });
  const view = us.filter((x) => (!f.cs || kxSurname(x.cs) === f.cs) && (!f.ph || x.label === f.ph) && (!f.q || String(x.name).includes(f.q)));
  const tg = ml.targets;
  box.innerHTML = `
  <div class="ml-step"><h3><span>1</span>送る会社を選ぶ</h3>
    <div class="ml-bar"><select id="mlCs"><option value="">CS担当：全員</option>${css.map((c) => `<option ${c === f.cs ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
      <select id="mlPh"><option value="">フェーズ：すべて</option>${phs.map((c) => `<option ${c === f.ph ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
      <input id="mlQ" class="kx-in" placeholder="会社名で探す" value="${esc(f.q)}" style="max-width:200px">
      <button type="button" class="hp-b" id="mlAll">表示中をすべて選ぶ</button><button type="button" class="hp-b" id="mlNone">選ぶのをやめる</button>
      <span class="kx-note" style="margin-left:auto">選んだ会社：<b>${ml.sel.size}</b>社（60社まで）</span></div>
    <div class="ml-list">${view.map((x) => `<label class="ml-row"><input type="checkbox" data-ml-c="${esc(x.id)}" ${ml.sel.has(x.id) ? "checked" : ""}><b>${esc(x.name)}</b><small>${esc(x.label || "")}${x.cs ? `・CS ${esc(kxSurname(x.cs))}` : ""}</small></label>`).join("") || '<div class="ar-empty">会社がありません</div>'}</div>
    <div class="ml-bar" style="margin-top:8px"><button type="button" class="kx-btn kx-pri" id="mlRead" ${ml.sel.size ? "" : "disabled"}>選んだ会社の宛先とやり取りを読む</button></div>
  </div>
  ${tg.length ? `<div class="ml-step"><h3><span>2</span>書きたいことを入れて、下書きを作る</h3>
    <textarea id="mlPrompt" class="kx-in" rows="4" style="width:100%;box-sizing:border-box" placeholder="例：12月の活用事例セミナーのご案内。日時は12/10(水)15時、オンライン。参加の可否を返信でもらいたい。返信のときは、相手の質問に答えたうえで同じ案内を添える">${esc(ml.prompt)}</textarea>
    <div class="ml-bar" style="margin-top:8px;background:#F4F8F6;border-radius:10px;padding:8px 10px"><label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" id="mlMw" ${ml.mw ? "checked" : ""}><b>メールワイズで送る</b></label>
      <span class="kx-note">下書きをメールワイズ（${esc(ml.mwAddr || "")}）に渡して開きます。作成・返信の画面で「入れる」を押すと宛先・件名・本文が入り、送信はメールワイズで押します（Chromeの拡張機能「kinbot 補助」が要ります）${document.documentElement.dataset.kxMwExt ? "" : ' <b style="color:#B4441F">このChromeには新しい拡張機能が入っていません</b> <a href="/kinbot-ext.zip" download>ダウンロード</a>'}</span><button type="button" class="hp-b" id="mlMwEd">設定</button></div>
    <div class="ml-bar" style="margin-top:8px"><button type="button" class="kx-btn kx-pri" id="mlDraft">下書きを作る（${tg.filter((t) => t.on).length}社）</button><span class="kx-note">会社ごとに、宛先の名前・状況・返信ならそのやり取りをふまえて書きます</span></div>
    ${tg.map((t, i) => { const dr = ml.drafts[t.id] || {}; const rs = ml.results[t.id];
      return `<div class="ml-co ${t.on ? "" : "off"}"><div class="hd"><input type="checkbox" data-ml-on="${i}" ${t.on ? "checked" : ""}><b>${esc(t.name)}</b>${t.threads.some((h) => h.waiting) ? '<span class="ml-wait">返事待ちのメールあり</span>' : ""}${rs ? (rs.ok ? (rs.handoff ? '<span class="ml-res-ok">✓ メールワイズに渡しました</span>' : '<span class="ml-res-ok">✓ 送りました</span>') : `<span class="ml-res-ng">送れませんでした：${esc(rs.error || "")}</span>`) : ""}${t.error ? `<span class="ml-res-ng">${esc(t.error)}</span>` : ""}</div>
      <div class="ml-grid">
        <span>宛先</span><input class="kx-in" data-ml-to="${i}" value="${esc(t.to)}" placeholder="${t.contacts.length ? "" : "宛先のメールアドレスが見つかりません。入れてください"}" list="mlTo${i}"><datalist id="mlTo${i}">${t.contacts.map((c) => `<option value="${esc(c.email)}">${esc(c.name || "")}（${esc(c.src)}）</option>`).join("")}</datalist>
        <span>宛名</span><input class="kx-in" data-ml-nm="${i}" value="${esc(t.toName)}" placeholder="例：山田（空ならご担当者様）">
        <span>CC</span><input class="kx-in" data-ml-cc="${i}" value="${esc(t.cc)}" placeholder="任意">
        <span>送り方</span><select data-ml-th="${i}"><option value="">新しいメール</option>${t.threads.map((h) => `<option value="${esc(h.threadId)}" ${t.threadId === h.threadId ? "selected" : ""}>返信：${esc(String(h.subject).slice(0, 40))}（${esc(String(h.date).slice(5, 16))}${h.waiting ? "・返事待ち" : ""}）</option>`).join("")}</select>
        ${dr.body != null ? `<span>件名</span><input class="kx-in" data-ml-sb="${i}" value="${esc(dr.subject || "")}"><span>本文</span><textarea class="kx-in" data-ml-bd="${i}" rows="10">${esc(dr.body || "")}</textarea>` : (dr.error ? `<span></span><span class="ml-res-ng">${esc(dr.error)}</span>` : "")}
      </div></div>`; }).join("")}
    ${Object.keys(ml.drafts).length ? `<div class="ml-bar"><button type="button" class="kx-btn kx-pri" id="mlSend">${ml.mw ? "見直したのでメールワイズに渡す（" : "見直したので送る（"}${tg.filter((t) => t.on && ml.drafts[t.id] && ml.drafts[t.id].body && !(ml.results[t.id] || {}).ok).length}件）</button><span class="kx-note">${ml.mw ? "メールワイズが開きます。会社ごとに「入れる」→ メールワイズで「送信」" : "自分のGmailから1通ずつ送ります。送ったものは送信済みに残ります"}</span></div>` : ""}
  </div>` : ""}`;
  const keepF = () => { f.cs = $("mlCs").value; f.ph = $("mlPh").value; f.q = $("mlQ").value; };
  $("mlCs").onchange = () => { keepF(); mlRender(); }; $("mlPh").onchange = () => { keepF(); mlRender(); };
  $("mlQ").oninput = () => { keepF(); clearTimeout(ml._qt); ml._qt = setTimeout(() => { mlRender(); const q = $("mlQ"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 300); };
  box.querySelectorAll("[data-ml-c]").forEach((c) => c.onchange = () => { if (c.checked) { if (ml.sel.size >= 60) { c.checked = false; alert("一度に選べるのは60社までです"); return; } ml.sel.add(c.dataset.mlC); } else ml.sel.delete(c.dataset.mlC); mlRender(); });
  $("mlAll").onclick = () => { for (const x of view) { if (ml.sel.size >= 60) break; ml.sel.add(x.id); } mlRender(); };
  $("mlNone").onclick = () => { ml.sel.clear(); mlRender(); };
  const keepT = () => { tg.forEach((t, i) => { const g = (k) => box.querySelector(`[data-ml-${k}="${i}"]`); if (g("to")) t.to = g("to").value; if (g("nm")) t.toName = g("nm").value; if (g("cc")) t.cc = g("cc").value; if (g("th")) t.threadId = g("th").value;
    const d = ml.drafts[t.id]; if (d && g("sb")) { d.subject = g("sb").value; d.body = g("bd").value; } }); if ($("mlPrompt")) ml.prompt = $("mlPrompt").value; };
  ml._keep = keepT;
  if ($("mlMw")) $("mlMw").onchange = () => { keepT(); ml.mw = $("mlMw").checked; mlRender(); };
  if ($("mlMwEd")) $("mlMwEd").onclick = async () => { const u = prompt("メールワイズを開くURL", ml.mwUrl || ""); if (u == null) return; const a = prompt("メールワイズの共通アドレス", ml.mwAddr || ""); if (a == null) return;
    try { await api("/api/kinxs/mail/settings", { method: "PUT", body: JSON.stringify({ mwUrl: u.trim(), mwAddr: a.trim() }) }); ml.mwUrl = u.trim() || ml.mwUrl; ml.mwAddr = a.trim() || ml.mwAddr; keepT(); mlRender(); } catch (e) { alert(e.message); } };
  $("mlRead").onclick = async () => { keepT(); const b = $("mlRead"); b.disabled = true; b.textContent = "読んでいます…（1社数秒）";
    try { const r = await api("/api/kinxs/mail/targets", { method: "POST", body: JSON.stringify({ ids: [...ml.sel] }) });
      if (!r.gmail) alert("Googleの連携（Gmail）ができていないため、やり取りは読めませんでした。宛先だけ出します");
      const old = new Map(ml.targets.map((t) => [t.id, t]));
      ml.targets = (r.items || []).map((x) => { const o = old.get(x.id); if (o) return { ...o, contacts: x.contacts || [], threads: x.threads || [] };
        const w = (x.threads || []).find((h) => h.waiting); const c0 = (x.contacts || [])[0] || {};
        const wFrom = w ? (String(w.lastFrom).match(/[^<>\s,]+@[^<>\s,]+/) || [""])[0] : "";
        return { ...x, on: true, to: wFrom || c0.email || "", toName: (w ? String(w.lastFrom).replace(/<.*$/, "").replace(/["']/g, "").trim() : (c0.name || "")).split(/[\s　]+/)[0].replace(/@.*$/, ""), cc: "", threadId: w ? w.threadId : "" }; });
    } catch (e) { alert(e.message); }
    mlRender(); };
  box.querySelectorAll("[data-ml-on]").forEach((c) => c.onchange = () => { keepT(); tg[Number(c.dataset.mlOn)].on = c.checked; mlRender(); });
  box.querySelectorAll("[data-ml-th]").forEach((c) => c.onchange = () => { keepT(); delete ml.drafts[tg[Number(c.dataset.mlTh)].id]; mlRender(); });
  if ($("mlDraft")) $("mlDraft").onclick = async () => { keepT(); if (!ml.prompt.trim()) { alert("書きたいことを入れてください"); return; }
    const on = tg.filter((t) => t.on); if (!on.length) { alert("会社を1つ以上選んでください"); return; }
    const b = $("mlDraft"); b.disabled = true; b.textContent = `下書きを作っています…（${on.length}社）`;
    try { const r = await api("/api/kinxs/mail/draft", { method: "POST", body: JSON.stringify({ prompt: ml.prompt, items: on.map((t) => ({ id: t.id, threadId: t.threadId || "", toName: t.toName })) }) });
      for (const d of (r.items || [])) ml.drafts[d.id] = d.error ? { error: d.error } : { subject: d.subject, body: d.body };
    } catch (e) { alert(e.message); }
    mlRender(); };
  if ($("mlSend")) $("mlSend").onclick = async () => { keepT();
    const go = tg.filter((t) => t.on && ml.drafts[t.id] && ml.drafts[t.id].body && !(ml.results[t.id] || {}).ok);
    const bad = go.filter((t) => !String(t.to).trim() || !String(ml.drafts[t.id].subject || "").trim()); if (bad.length) { alert(`宛先か件名が空の会社があります：\n${bad.map((t) => t.name).join("\n")}`); return; }
    if (!go.length) return;
    if (ml.mw) {   // メールワイズに渡す（拡張機能が下書きを持ち、メールワイズの作成画面に入れる）
      if (!document.documentElement.dataset.kxMwExt) { alert("このChromeに拡張機能「kinbot 補助」（新しい版）が入っていません。\n「ダウンロード」から入れ直して、このページを開き直してください。\n（入れ方：chrome://extensions →「デベロッパー モード」→ 古いものを削除 →「パッケージ化されていない拡張機能を読み込む」で、ダウンロードしたフォルダを選ぶ）"); return; }
      const list = go.map((t) => ({ id: t.id, company: t.name, to: t.to, cc: t.cc, subject: ml.drafts[t.id].subject, body: ml.drafts[t.id].body, reply: !!t.threadId, orig: t.threadId ? ((t.threads.find((h) => h.threadId === t.threadId) || {}).subject || "") : "" }));
      const res = await new Promise((resolve) => { const h = (e) => { if (e.source === window && e.data && e.data.source === "kc-zoom-ext" && e.data.type === "mw-drafts-result") { window.removeEventListener("message", h); resolve(e.data); } }; window.addEventListener("message", h); window.postMessage({ source: "kinxs", type: "mw-drafts", list, url: ml.mwUrl }, location.origin); setTimeout(() => { window.removeEventListener("message", h); resolve({ ok: false, error: "拡張機能から返事がありません" }); }, 5000); });
      if (!res.ok) { alert("メールワイズに渡せませんでした：" + (res.error || "")); return; }
      api("/api/kinxs/mail/handoff", { method: "POST", body: JSON.stringify({ items: list }) }).catch(() => {});
      for (const t of go) ml.results[t.id] = { ok: true, handoff: true };
      mlRender(); return;
    }
    if (!confirm(`${go.length}件のメールを、${ml.mw ? `メールワイズ（${ml.mwAddr}）の名前で、` : ""}自分のGmailから送ります。\n\n${go.slice(0, 12).map((t) => `・${t.name}（${t.threadId ? "返信" : "新規"}）→ ${t.to}`).join("\n")}${go.length > 12 ? `\n…ほか${go.length - 12}件` : ""}\n\n送ってよいですか？`)) return;
    const b = $("mlSend"); b.disabled = true; b.textContent = `送っています…（${go.length}件）`;
    try { const r = await api("/api/kinxs/mail/send", { method: "POST", body: JSON.stringify({ viaMailwise: !!ml.mw, items: go.map((t) => ({ id: t.id, company: t.name, to: t.to, cc: t.cc, subject: ml.drafts[t.id].subject, body: ml.drafts[t.id].body, threadId: t.threadId || "" })) }) });
      for (const x of (r.results || [])) ml.results[x.id] = x;
      alert(`${r.sent || 0}件送りました${(r.results || []).some((x) => !x.ok) ? `（送れなかったもの ${(r.results || []).filter((x) => !x.ok).length}件）` : ""}`);
    } catch (e) { alert("送れませんでした：" + e.message); }
    mlRender(); };
}
// サイドバーの「ツール」：押すと中のメニュー（メール配信・kinbotのツール）を開く。メール配信を見ているときは開いておく
(function () { const tg = $("kxToolsTog"), sub = $("kxToolsSub"); if (!tg || !sub) return;
  const set = (open) => { sub.hidden = !open; tg.setAttribute("aria-expanded", String(open)); if ($("kxToolsAr")) $("kxToolsAr").textContent = open ? "⌄" : "›"; };
  sub.querySelectorAll("[data-view]").forEach((a) => a.classList.toggle("on", a.dataset.view === VIEW));
  set(VIEW === "mail"); tg.addEventListener("click", () => set(sub.hidden)); })();
if (VIEW === "mail") { if ($("kxPageName")) $("kxPageName").textContent = "メール配信"; mlLoad(); }

// ===== 企業の詳細：SFの商談の商品にサーカスNo・検収書（2026-11-10 田中さん）=====
const _kxCircus = new Map();
// SF商談IDのコピー（2026-11-12 久野さんの要望）
document.addEventListener("click", (e) => { const b = e.target.closest && e.target.closest(".kx-oppcp"); if (!b) return; e.preventDefault(); e.stopPropagation();
  const v = b.dataset.copy || ""; (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(() => { b.textContent = "✓"; setTimeout(() => { b.textContent = "⧉"; }, 1200); }).catch(() => { window.prompt("商談ID", v); }); });
//   SF の最新の受注を読み、表に無い商品（追加商談の oVice の更新など）を足す（2026-12-04 田中さん「セールスフォースの記録はつねに最新のも」）
async function kxSfItemsMerge(bg, x) {
  const tbl = bg.querySelector(".kx-ptbl"); if (!tbl || !x || !x.id) return;
  let r; try { r = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/sf-items`); } catch { return; }
  const k15 = (v) => String(v || "").slice(0, 15), have = new Set((x.productItems || []).map((p) => `${k15(p.opp)}|${p.name}`));
  const add = (r.items || []).filter((p) => !have.has(`${k15(p.opp)}|${p.name}`)); if (!add.length) return;
  const tag = (p) => (p.cls ? `<span class="kx-pl ${KX_SNS_L.includes(p.cls) ? "sns" : "doc"}">${esc(p.cls)}</span>` : /o-?vice/i.test(p.name) ? '<span class="kx-pl ovice">oVice</span>' : '<span class="kx-pl nosf" title="商品ラベルには入れない商品">対象外</span>');
  const row = (p) => `<div class="r kx-sfnew" data-bk="${esc(p.booked || "")}" title="SF から直接読んだ受注（kinXs の取り込みには入っていない商談）"><span class="nm">${esc(p.name)}</span><span>${tag(p)}</span><span>${esc(String(p.booked || "").replace(/-/g, "/") || "—")}</span><span data-circus-opp="${esc(p.opp || "")}" data-circus-name="${esc(p.oppName || "")}" style="font-variant-numeric:tabular-nums">…</span><span class="kx-oppid"><a href="https://neo-media.my.salesforce.com/lightning/r/Opportunity/${encodeURIComponent(p.opp)}/view" target="_blank" rel="noopener" title="SFの商談を開く">${esc(p.opp)}</a><button type="button" class="kx-oppcp" data-copy="${esc(p.opp)}" title="商談IDをコピー" aria-label="商談IDをコピー">⧉</button></span><span class="kx-note">${esc(p.oppName || p.stage || "")}</span></div>`;
  //   新しい受注が上に来るよう、計上日の新しい順に並べ直す
  tbl.querySelectorAll(".r").forEach((el, i) => { if (!el.dataset.bk) el.dataset.bk = String(((x.productItems || [])[i] || {}).booked || ""); });
  tbl.insertAdjacentHTML("beforeend", add.map(row).join(""));
  [...tbl.querySelectorAll(".r")].sort((a, b) => String(b.dataset.bk).localeCompare(String(a.dataset.bk))).forEach((el) => tbl.appendChild(el));
}
async function kxCircusMount(bg, x) {
  await kxSfItemsMerge(bg, x).catch(() => {});
  const cells = [...bg.querySelectorAll("[data-circus-opp]")]; if (!cells.length) return;
  let r = _kxCircus.get(x.id);
  if (!r) { try { r = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/circus`); _kxCircus.set(x.id, r); } catch (e) { r = { items: [], note: e.message }; } }
  const its = r.items || []; const k15 = (v) => String(v || "").slice(0, 15);
  for (const c of cells) {
    const hit = its.find((i) => c.dataset.circusOpp && k15(i.oppId) === k15(c.dataset.circusOpp)) || its.find((i) => c.dataset.circusName && i.opp === c.dataset.circusName);
    c.textContent = hit ? hit.no : "—"; if (!hit && r.note) c.title = r.note;
  }
  x._circus = its;
}
async function kxKenshuMount(bg, x) {
  const boxes = [...bg.querySelectorAll("[data-ken-list]")]; if (!boxes.length) return;
  let d; try { d = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/files`); } catch (e) { boxes.forEach((b) => { b.textContent = "読めませんでした：" + e.message; }); return; }
  for (const box of boxes) kxKenshuOne(bg, x, box, d, box.dataset.kenMode || "full");
}
function kxKenshuOne(bg, x, box, d, mode) {
  const ro = !!window.KX_COPY;
  const fmt = (t) => String(t || "").slice(0, 16).replace("T", " ");
  const list = (d.items || []);
  const defNo = () => ((x._circus || [])[0] || {}).no || "";
  const tpl = (no) => `お疲れ様です。\n下記案件の検収書を回収いたしましたので\nご確認のほどよろしくお願いいたします。\n\n企業名：${x.name}\nサーカスNo：${no || ""}`;
  box.classList.remove("kx-note");
  box.innerHTML = `${list.length ? `<div class="kx-ken-box">${list.map((f) => `<div class="kx-ken-row">📄 <a href="/api/kinxs/files/${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a><small>${esc(fmt(f.at))}・${esc(f.by_user || "")}${f.circus_no ? `・サーカスNo ${esc(f.circus_no)}` : ""}</small>${f.drive_link ? `<a href="${esc(f.drive_link)}" target="_blank" rel="noopener" style="font-size:12px">ドライブ ↗</a>` : ""}${f.chat_at ? '<small style="color:#0d5b47">✓ チャット済み</small>' : f.chat_error ? `<small style="color:#B4441F">チャット失敗：${esc(f.chat_error)}</small>` : ""}${ro ? "" : `<button type="button" class="hp-b" data-ken-del="${f.id}" style="margin-left:auto">消す</button>`}</div>`).join("")}</div>` : '<div class="kx-note" style="margin-bottom:8px">まだ検収書はありません</div>'}
  ${ro ? "" : mode === "list" ? '<button type="button" class="hp-b" data-ken-add>＋ 検収書を追加</button>' : ""}
  ${ro ? "" : `<div class="kx-ken-up" ${mode === "list" ? "hidden" : ""}>
    <span>PDF</span><input type="file" data-ken-file accept="application/pdf,image/*">
    <span>サーカスNo</span><input class="kx-in" data-ken-no value="${esc(defNo())}" placeholder="例：20260728BD005">
    <span>チャットで知らせる</span><label><input type="checkbox" data-ken-notify checked> 回収をチャットに送る（PDFは自分のGoogleドライブに置き、そのリンクを送ります）</label>
    <span>スペース</span><input class="kx-in" data-ken-space value="${esc(d.space || "")}" placeholder="Google ChatのスペースのURL（kinbot を追加したスペース）">
    <span>メンション</span><input class="kx-in" data-ken-men value="${esc((d.mention || []).join("、"))}" placeholder="例：相澤莉菜子、幸地美穂">
    <span>本文</span><textarea class="kx-in" data-ken-text rows="7">${esc(tpl(defNo()))}</textarea>
    <span></span><div><button type="button" class="kx-btn kx-pri" data-ken-go>検収書を保存${""}</button> <span class="kx-note" data-ken-st></span></div>
  </div>`}`;
  const addB = box.querySelector("[data-ken-add]"); if (addB) addB.onclick = () => { const up = box.querySelector(".kx-ken-up"); if (up) { up.hidden = false; addB.hidden = true; } };
  box.querySelectorAll("[data-ken-del]").forEach((b) => b.onclick = async () => { if (!confirm("この検収書を消しますか？")) return; try { await api(`/api/kinxs/files/${b.dataset.kenDel}`, { method: "DELETE" }); kxKenshuMount(bg, x); } catch (e) { alert(e.message); } });
  const no = box.querySelector("[data-ken-no]"), tx = box.querySelector("[data-ken-text]");
  if (no) no.oninput = () => { tx.value = tx.value.replace(/サーカスNo：.*$/m, `サーカスNo：${no.value.trim()}`); };
  const go = box.querySelector("[data-ken-go]"); if (!go) return;
  go.onclick = async () => {
    const fi = box.querySelector("[data-ken-file]").files[0]; if (!fi) { alert("PDFを選んでください"); return; }
    if (fi.size > 15 * 1024 * 1024) { alert("15MBまでのファイルにしてください"); return; }
    const notify = box.querySelector("[data-ken-notify]").checked; const space = box.querySelector("[data-ken-space]").value.trim();
    if (notify && !space) { alert("知らせるスペース（Google ChatのスペースのURL）を入れてください"); return; }
    const st = box.querySelector("[data-ken-st]"); go.disabled = true; st.textContent = "保存しています…";
    try {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = () => rej(new Error("ファイルを読めませんでした")); r.readAsDataURL(fi); });
      const r = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/files`, { method: "POST", body: JSON.stringify({ name: fi.name, mime: fi.type || "application/pdf", data, circusNo: no.value.trim(), notify, space, mention: box.querySelector("[data-ken-men]").value.split(/[、,\s]+/).filter(Boolean), text: tx.value }) });
      if (r.chat && !r.chat.ok) alert("検収書は保存しました。チャットは送れませんでした：" + (r.chat.error || ""));
      kxKenshuMount(bg, x);
    } catch (e) { alert(e.message); go.disabled = false; st.textContent = ""; }
  };
  // サーカスNo がまだ読めていなければ、読めたら入れ直す
  if (no && !no.value) setTimeout(() => { const v = defNo(); if (v && !no.value) { no.value = v; no.oninput(); } }, 2500);
}

// ===== 企業の詳細：ステータス＝道のり型（案A）（2026-11-10 田中さん：いまどこにいて、次は何か・対応事項）=====
function kxNowCard(d) {
  const x = d.item || {}; const st = d.status || {}; const info = d.info || {};
  const daysTo = (ymd) => Math.round((Date.parse(String(ymd).slice(0, 10) + "T00:00:00Z") - Date.parse(new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) + "T00:00:00Z")) / 86400000);
  const md = (iso) => { const t = String(iso || "").slice(0, 10); return t ? `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))}` : ""; };
  const usage = st.usage || x.usage || "";
  const kenOk = x.initFee === false || x.kenshuNa || x.kenshuDone === true || String(x.kenshu || "").startsWith("回収済み");   // 初期なしは検収書が要らない
  const mailOk = x.mailDone === true || String(x.mail || "").startsWith("送付済み");
  const pubOk = x.published === true || x.published === "true";
  const useOk = /^活用：(公開掲載|限定公開)/.test(usage);
  const koOk = !!(d.kickoffAt && Date.parse(d.kickoffAt) <= Date.now());
  // 道のりは、担当企業の流れと同じ8段（kxStageInfo）（2026-11-25 田中さん「ステージをそろえたい」）。
  //   段を押したときに開く直す欄は、今までの欄（キックオフ・検収書・納品メール・活用・掲載）を使う
  const si = kxStageInfo({ ...x, usage, booked: x.booked || info.booked });
  const koAt = d.kickoffAt ? md(d.kickoffAt) : "";
  const steps = [
    { k: "受注", ok: si.done[0], sub: info.booked ? `${md(info.booked)} ✓` : "—" },
    { k: "キックオフ設定", ed: "キックオフ設定", ok: si.done[1], sub: si.done[1] ? (koAt ? `${koAt}${koOk ? "" : "予定"}` : "✓") : "まだ" },
    { k: "キックオフ実施", ed: "キックオフ", ok: si.done[2], sub: si.done[2] ? (koOk && koAt ? `${koAt} ✓` : "✓") : "まだ" },
    { k: "利用スケジュール確定", ed: "利用スケジュール", ok: si.done[3], sub: (x.kenshuMonth || x.deliveryMonth) ? `${Number(String(x.kenshuMonth || x.deliveryMonth).slice(5))}月${si.done[3] ? " ✓" : ""}` : si.done[3] ? "✓" : "まだ" },
    { k: "検収書回収", ed: "検収書", ok: si.done[4], skipNote: si.kenSkip ? "不要（初期なし）" : "", sub: si.kenSkip ? "不要（初期なし）" : x.kenshuNa ? "対象外" : si.done[4] ? "✓" : String(x.kenshu || "").startsWith("依頼済み") ? "依頼済み" : "まだ" },
    { k: "納品メール回収", ed: "納品メール", ok: si.done[5], sub: si.done[5] ? (x.mailOn ? `${md(x.mailOn)} ✓` : "✓") : "まだ" },
    { k: "要確認", ed: "活用", ok: si.i >= 8, sub: si.i === 7 ? `${si.mailDays}日たった` : si.i >= 8 ? "—" : si.i === 6 && si.mailDays != null ? `あと${Math.max(0, 60 - si.mailDays)}日` : "2か月で" },
    { k: "オンボーディング中", ed: "掲載スケジュール", ok: si.i === 9, sub: x.usePlanOn ? `掲載予定 ${md(x.usePlanOn)}${si.planPast && si.i !== 9 ? "（過ぎた）" : ""}` : si.i === 9 ? "—" : "掲載予定まだ" },
    { k: "掲載・利用中", ed: "掲載", ok: si.i === 9, sub: si.i === 9 ? (x.publishedOn ? md(x.publishedOn) : "✓") : (x.renew ? `更新 ${x.renew.replace("-", "/")}` : "まだ") },
  ];
  // 道のりの「いまここ」：納品メールのあとは、2か月までは掲載・利用中を待つ、過ぎたら要確認（オンボーディング中の段はなくした）
  //   利用スケジュールが決まったら、次は掲載・利用中を待つ（2026-11-26）
  const cur = si.i <= 5 ? si.i : si.i === 6 ? 7 : si.i === 7 ? 6 : si.i === 8 ? 8 : 9;
  const head = { 0: "受注の手続き中", 1: "キックオフの設定待ち", 2: "キックオフの実施待ち", 3: "利用（納品）スケジュールの確認待ち", 4: "納品の手前（検収書の回収待ち）", 5: "納品メールを送る段階", 6: "納品メール回収済（掲載・利用の確認待ち）", 7: si.planPast ? `要確認（掲載の予定日 ${md(x.usePlanOn)} を過ぎても、掲載・利用が未確認）` : "要確認（納品メールから2か月、掲載・利用が未確認）", 8: `オンボーディング中（${x.usePlanOn ? md(x.usePlanOn) : ""}から掲載予定・最後の接点 ${x.sinceTouch}日前）`, 9: "掲載・利用中" }[si.i];
  const since = info.booked ? Math.max(0, Math.floor((Date.now() - Date.parse(info.booked + "T00:00:00+09:00")) / 86400000)) : null;
  // 対応事項（急ぐ順）。act＝その場で片づけるボタンの種類
  const todo = [];
  for (const a of (x.alerts || [])) todo.push({ lv: 1, t: a.rule, s: a.detail, tag: "要注意", act: a.rule === "更新月接近" ? "renew" : a.rule === "NA期限切れ" ? "na" : "" });
  if (!kenOk) todo.push({ lv: cur === 3 ? 1 : 2, t: String(x.kenshu || "").startsWith("依頼済み") ? "検収書の回収を待つ（依頼済み）" : "検収書を回収する", s: since != null ? `受注から${since}日` : "", tag: "納品", act: "ken", sub: "回収できたらPDFを入れると、相澤さん・幸地さんにチャットで知らせます" });
  if (x.na) { const l = x.naDue ? daysTo(x.naDue) : null; const when = x.naAt ? new Date(x.naAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" }) : x.naDue ? md(x.naDue) : "日時未定";
    const n = ((x.naDetail || {}).agenda || []).length;
    todo.push({ lv: l != null && l < 0 ? 1 : l != null && l <= 7 ? 2 : 3, t: `${x.na}（${when}）の準備`, s: `${x.naType || "次回アクション"}${n ? `　確認すること${n}つ` : ""}`, right: l == null ? "" : l < 0 ? `${-l}日過ぎ` : `あと${l}日`, tag: "次回アクション", act: "nax" }); }
  else todo.push({ lv: 2, t: "次回アクションを決める", s: "議事録・メールから読み取れます", tag: "次回アクション", act: "read" });
  const nd = x.naDetail || {}; const sm = x.mtgSummary || {};
  // 宿題：済み・消すをその場で（2026-11-20 田中さん「この辺が手で直しにくい」）。元の並び（hwAll の番号）を持っておき、押したらそこだけ変える
  const hwAll = Array.isArray(nd.homework) ? nd.homework : (sm.homework || []);
  window.__kxNow = { id: x.id, nd, hwAll, kickoffManual: !!x.kickoffManual, stageManual: x.stageManual || "", planYm: x.kenshuMonth || x.deliveryMonth || "" };
  hwAll.forEach((h, hi) => { if (!h || h.state === "完了" || !(h.task || h.t) || todo.filter((t0) => t0.tag === "宿題").length >= 6) return;
    const l = h.due ? daysTo(h.due) : null;
    todo.push({ lv: l != null && l < 0 ? 1 : 3, t: h.task || h.t, s: `${h.who || ""}の宿題${h.due ? `　${md(h.due)}まで` : ""}`, right: l != null && l < 0 ? `${-l}日過ぎ` : "", tag: "宿題", act: "hw", hw: hi }); });
  if (!mailOk) todo.push({ lv: 3, t: "納品メールを送る", s: kenOk ? "" : "検収書のあと", tag: "納品", act: "mail" });
  if (!pubOk && kenOk) todo.push({ lv: 3, t: "掲載を確認する", s: "", tag: "納品", act: "pub" });
  if (kxRenewNear(x) && !(x.alerts || []).some((a) => a.rule === "更新月接近") && ["Z", ""].includes(x.rank || "")) todo.push({ lv: 4, t: "更新確度を決める", s: "まだ決めていません", right: x.renew ? `${x.renew.replace("-", "/")}まで` : "", tag: "更新", act: "renew" });
  todo.sort((a, b) => a.lv - b.lv);
  const top = todo[0];
  const btn = (act, pri, hwIdx = null) => ({
    ken: [["ken-pdf", "PDFを入れる"], ["ken-done", "回収済みにする"], ["ken-na", "対象外"]], mail: [["mail-done", "送付済みにする"]], pub: [["pub-done", "掲載を確認した"]],
    na: [["na-open", "中身を開く"]], nax: [["na-open", "中身を開く"], ["na-done", "済み"]], hw: [["na-open", "中身を開く"], ["hw-done", "済み"], ["hw-del", "消す"]],
    read: [["read", "議事録・メールから読み取る"]], renew: [["renew", "確度を決める"]],
  }[act] || []).map(([a, l], i) => `<button type="button" class="${pri && i === 0 ? "kx-a-pri" : "kx-a-sec"}${/done$/.test(a) ? " kx-a-ok" : /del$/.test(a) ? " kx-a-del" : ""}" data-now="${a}"${hwIdx != null ? ` data-hw="${hwIdx}"` : ""}>${esc(l)}</button>`).join("");
  const chk = (t) => ({ ken: "ken-done", mail: "mail-done", pub: "pub-done" })[t.act];
  const touchTxt = x.lastTouch ? `${x.sinceTouch}日前` : "—";
  return `<section class="kx-a-where">
      <div class="kx-a-row"><span class="kx-a-q">いまどこ？</span><b class="kx-a-head">${esc(head)}</b>${since != null ? `<span class="kx-a-since">受注から ${since}日</span>` : ""}</div>
      <div class="kx-a-steps">${steps.map((s0, i) => { const key = { 検収書: "kenshu_done", 納品メール: "mail_done", 掲載: "published" }[s0.k]; const cls = `kx-a-st ${s0.skipNote ? "na" : s0.ok ? "ok" : i === cur ? "now" : ""}`; const inner = `<i></i><b>${esc(s0.k)}</b><small>${i === cur ? "いまここ" : esc(s0.sub)}</small>`;
        const skip = !s0.ok && i < cur && i < 6;   // 先の段は済んでいるのに、記録がない段
        const cls2 = skip ? `${cls} skip` : cls; const inner2 = skip ? `<i></i><b>${esc(s0.k)}</b><small>未記録</small>` : inner;
        // どの段も押すと、下に直す欄が開く（日付・済み／戻す）。受注は SF から入るので直さない（2026-11-20 田中さん「手で直しにくい」）
        //   段の色は、ホームの「担当企業」の箱と同じ色にそろえる（2026-11-30 田中さん「トンマナを1枚目に合わせて」）
        const sc = ["#0d5b47", "#E0A100", "#D9730D", "#C43D3D", "#2F6FD6", "#6B4FB8", "#B4441F", "#1E7A8C", "#1d9e75"][i] || "#1d9e75";
        if (s0.k === "受注") return `<div class="${cls2}" style="--sc:${sc}" title="受注日は SF から入ります">${inner2}</div>`;
        return `<button type="button" class="${cls2}${i === 6 && si.i === 7 ? " warn" : ""} kx-a-stb" style="--sc:${sc}" data-step-ed="${esc(s0.ed || s0.k)}" aria-expanded="false" title="押すと、${esc(s0.ed || s0.k)}を直す欄が開きます">${inner2}</button>`; }).join("")}</div>
      <div class="kx-a-ed" data-step-box hidden></div>
      <div class="kx-note" style="margin-top:-6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">道のりの段を押すと、日付や済み／戻すを直せます
        <label style="margin-left:auto;display:inline-flex;align-items:center;gap:6px">段階を手で決める<select class="kx-in" data-stage-man style="width:auto;padding:3px 8px;font-size:12px"><option value="">自動${si.manual ? `（${esc(KX_STAGES[si.auto] ? kxDoneLb(KX_STAGES[si.auto]) : "")}）` : ""}</option>${KX_STAGES_SHOW.slice(1).map((g) => `<option value="${g.k}" ${x.stageManual === g.k ? "selected" : ""}>${esc(kxDoneLb(g))}</option>`).join("")}</select></label>${si.manual ? '<span class="kx-src" title="自動の判定ではなく、手で決めた段階です。「自動」に戻すと自動の判定に戻ります">手で決めた</span>' : ""}</div>
    </section>
    ${top ? `<section class="kx-a-next"><div class="kx-a-nt"><small>次にやること</small><b>${esc(top.t)}</b>${top.sub || top.s ? `<span>${esc(top.sub || top.s)}</span>` : ""}</div><div class="kx-a-nb">${btn(top.act, true, top.hw)}</div></section>` : ""}
    ${cur === 3 && !x.kenshuNa ? `<section class="kx-sec" data-ken-sec-st><div class="lb">検収書を入れる<span class="kx-note" style="margin-left:8px">PDFを残して、回収をチャットで知らせます</span></div><div data-ken-list data-ken-mode="full" class="kx-note">読み込んでいます…</div></section>` : ""}
    <section class="kx-a-todo"><div class="kx-a-th"><b>対応事項</b><small>${todo.length}件</small></div>
      ${todo.map((t) => `<div class="kx-a-it ${t.lv === 1 ? "hi" : ""}">${chk(t) ? `<input type="checkbox" aria-label="${esc(t.t)}を済みにする" data-now="${chk(t)}">` : `<span class="kx-a-dot" aria-hidden="true"></span>`}
        <div class="kx-a-tx"><b>${esc(t.t)}</b><small>${t.tag ? `<em>${esc(t.tag)}</em>` : ""}${esc(t.s || "")}</small></div>
        ${t.right ? `<span class="kx-a-r ${t.lv === 1 ? "hi" : ""}">${esc(t.right)}</span>` : t.lv === 1 ? '<span class="kx-a-r hi">急ぎ</span>' : ""}
        ${!chk(t) && t.act ? `<span class="kx-a-ib">${btn(t.act, false, t.hw).replace(/<button[^>]*data-now="(ken-pdf)"[^>]*>[^<]*<\/button>/, "")}</span>` : ""}</div>`).join("") || '<div class="kx-note">いまの対応事項はありません</div>'}
    </section>
    <section class="kx-a-cards">
      <div><small>活用</small><b>${esc(usage ? usage.replace(/^活用：/, "") : "未入力")}</b></div>
      <div><small>最終接触</small><b class="${x.sinceTouch > 30 ? "warn" : ""}">${esc(touchTxt)}</b></div>
      <div><small>更新月</small><b>${esc(x.renew ? `${x.renew.replace("-", "/")}${x.left != null ? `（${x.left < 0 ? `${-x.left}日過ぎ` : `あと${x.left}日`}）` : ""}` : "—")}</b></div>
      ${kxRenewNear(x) ? `<div><small>更新確度</small><b>${!x.rank || x.rank === "Z" ? "未設定" : esc(x.rank)}</b></div>` : ""}
    </section>
    ${cur !== 3 && !x.kenshuNa ? `<section class="kx-sec" data-ken-sec><div class="lb">検収書<span class="kx-note" style="margin-left:8px">入れたPDFと、あとから足すとき</span></div><div data-ken-list data-ken-mode="list" class="kx-note">読み込んでいます…</div></section>` : ""}`;
}
// 「次にやること」「対応事項」のボタン：今ある欄のボタンを押す・開く（保存のしかたは今までと同じ）
function kxNowMount(bg) {
  const pane = bg.querySelector('[data-pane="info"]'); if (!pane) return;
  const tog = (key, v) => { const b = bg.querySelector(`[data-tog="${key}"] button[data-v="${v}"]`); if (b) b.click(); };
  const ob = bg.querySelector("[data-rank-open]"), pop = bg.querySelector("[data-rank-pop]");
  if (ob && pop && !ob.dataset.wired) { ob.dataset.wired = "1"; ob.addEventListener("click", () => { pop.hidden = !pop.hidden; ob.setAttribute("aria-expanded", String(!pop.hidden)); }); }
  // 道のりの段を押すと、その段を直す欄を開く（2026-11-20 田中さん「この辺が手で直しにくい」）
  const now0 = window.__kxNow || {}; const id0 = now0.id || (bg.querySelector("[data-na-box]") || {}).dataset?.naBox || bg.dataset.kxId;
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  //   保存したら、モーダルの段階と、うしろのホーム（担当企業の段階の数）もすぐ描き直す（2026-11-26 田中さん「ボタンを押したらステージが更新されていくように」）
  const put = async (body, msg) => { try { await api(`/api/kinxs/accounts/${encodeURIComponent(id0)}`, { method: "PUT", body: JSON.stringify(body) }); lsData = null; if (window.kbToast && msg) window.kbToast(msg); await openDetail(id0, { bg, tab: "info" }); kxRefreshAll(); } catch (e) { alert(`保存できませんでした：${e.message}`); } };
  const edBox = pane.querySelector("[data-step-box]");
  const sm0 = pane.querySelector("[data-stage-man]");
  if (sm0) sm0.addEventListener("change", () => { const v = sm0.value; put({ stage_manual: v }, v ? `段階を「${(KX_STAGES.find((g) => g.k === v) || {}).l}」にしました` : "段階を自動の判定に戻しました"); });
  const USAGES = ["活用：公開掲載", "活用：限定公開", "活用予定", "活用検討中", "不明", "発生済み未納品", "解約企業"];
  const edOf = (k, sub) => {
    const row = (inner) => `<div class="kx-a-edh"><b>${esc(k)}を直す</b><button type="button" class="kx-a-sec" data-ed-x>閉じる</button></div><div class="kx-a-edr">${inner}</div>`;
    // キックオフ設定の段は「設定」で入れる（2026-11-26 田中さん「実施済みではなく設定にしてほしい」）：日付が今日より先なら設定済、今日までなら実施済になる
    if (k === "キックオフ設定") return row(`<label>キックオフの日 <input type="date" class="kx-in" data-ed-d data-keep-empty value=""></label><button type="button" class="kx-a-pri" data-ed-a="ko-set">この日で設定する</button>${now0.kickoffManual ? '<button type="button" class="kx-a-sec kx-a-del" data-ed-a="ko-clear">手で入れた日を消す</button>' : ""}<div class="kx-note" style="flex-basis:100%">日付が今日より先なら「キックオフ設定済」、今日までなら「キックオフ実施済」に進みます</div>`);
    if (k === "キックオフ") return row(`<label>実施日 <input type="date" class="kx-in" data-ed-d value="${esc((sub.match(/^\d/) ? "" : ""))}"></label><button type="button" class="kx-a-pri" data-ed-a="ko">この日で実施済みにする</button>${now0.kickoffManual ? '<button type="button" class="kx-a-sec kx-a-del" data-ed-a="ko-clear">手で入れた日を消す</button>' : ""}<small>議事録・CS連携から読んだ日より、手で入れた日を使います</small>`);
    if (k === "検収書") return row(`<label>回収日 <input type="date" class="kx-in" data-ed-d value="${today}"></label><button type="button" class="kx-a-pri" data-ed-a="ken-on">この日で回収済みにする</button><button type="button" class="kx-a-sec" data-ed-a="ken-na">対象外にする</button><button type="button" class="kx-a-sec kx-a-del" data-ed-a="ken-undo">未回収に戻す</button>`);
    if (k === "納品メール") return row(`<button type="button" class="kx-a-pri" data-ed-a="mail-done">送付済みにする</button><button type="button" class="kx-a-sec kx-a-del" data-ed-a="mail-undo">未送付に戻す</button>`);
    if (k === "利用スケジュール") return row(`<label>利用（納品）の予定月 <input type="month" class="kx-in" data-ed-m value="${esc(now0.planYm || "")}"></label><button type="button" class="kx-a-pri" data-ed-a="dplan-on">この月で確定にする</button><div class="kx-note" style="flex-basis:100%">来期の納品など、キックオフの月と納品の時期が違うときに入れます（今月・来月の納品待ちの数にも使います）</div>`);
    if (k === "掲載スケジュール") return row(`<label>掲載開始の予定日 <input type="date" class="kx-in" data-ed-d value=""></label><button type="button" class="kx-a-pri" data-ed-a="plan-on">この日で確定にする</button><button type="button" class="kx-a-sec kx-a-del" data-ed-a="plan-undo">確定を取り消す</button>`);
    if (k === "掲載") return row(`<label>掲載日 <input type="date" class="kx-in" data-ed-d value="${today}"></label><button type="button" class="kx-a-pri" data-ed-a="pub-on">この日で掲載済みにする</button><button type="button" class="kx-a-sec kx-a-del" data-ed-a="pub-undo">未掲載に戻す</button>`);
    if (k === "活用") return row(`<select class="kx-in" data-ed-u>${USAGES.map((u) => `<option ${sub && u.replace(/^活用：/, "") === sub ? "selected" : ""}>${esc(u)}</option>`).join("")}</select><button type="button" class="kx-a-pri" data-ed-a="usage">保存</button>`);
    if (k === "更新") return row(`<label>更新月 <input type="month" class="kx-in" data-ed-m value="${esc(/^\d{4}\/\d{2}$/.test(sub) ? sub.replace("/", "-") : "")}"></label><button type="button" class="kx-a-pri" data-ed-a="renew-m">更新月を保存</button><button type="button" class="kx-a-sec" data-ed-a="renew-rank">確度を決める</button>`);
    return "";
  };
  pane.querySelectorAll("[data-step-ed]").forEach((b) => b.addEventListener("click", () => {
    if (!edBox) return; const k = b.dataset.stepEd; const open = !edBox.hidden && edBox.dataset.k === k;
    pane.querySelectorAll("[data-step-ed]").forEach((o) => o.setAttribute("aria-expanded", "false"));
    if (open) { edBox.hidden = true; return; }
    edBox.dataset.k = k; edBox.innerHTML = edOf(k, (b.querySelector("small") || {}).textContent || ""); edBox.hidden = false; b.setAttribute("aria-expanded", "true");
    // どの段からも「この段階にする」で段階を手で動かせる（戻すこともできる）（2026-11-26 田中さん「ステージ戻せないよ」）
    const toSt = { キックオフ設定: [["s1", "キックオフ未設定"], ["s2", "キックオフ未実施"]], キックオフ: [["s3", "利用スケジュール未確定"]], 利用スケジュール: [["s4", "検収書未回収"]], 検収書: [["s5", "納品メール未回収"]], 納品メール: [["s7", "要確認"]], 活用: [["s7", "要確認"]], 掲載スケジュール: [["s8", "オンボーディング中"]], 掲載: [["s9", "掲載・利用中"]] }[k] || [];   // 箱の名前を「まだ終わっていないこと」に変えたのに合わせた（2026-11-27 久野さん）
    if (toSt.length) edBox.insertAdjacentHTML("beforeend", `<div class="kx-a-edr" style="border-top:1px dashed #D5E2DB;padding-top:8px;margin-top:8px"><span class="kx-note">段階を手で動かす：</span>${toSt.map(([v, l]) => `<button type="button" class="kx-a-sec" data-to-stage="${v}">「${esc(l)}」にする</button>`).join("")}${now0.stageManual ? '<button type="button" class="kx-a-sec" data-to-stage="">自動の判定に戻す</button>' : ""}</div>`);
    edBox.querySelectorAll("[data-to-stage]").forEach((t) => t.addEventListener("click", () => { const v = t.dataset.toStage; put({ stage_manual: v }, v ? `段階を「${(KX_STAGES.find((g) => g.k === v) || {}).l}」にしました` : "段階を自動の判定に戻しました"); }));
    const dIn = edBox.querySelector("[data-ed-d]"); if (dIn && !dIn.value && !dIn.hasAttribute("data-keep-empty")) dIn.value = today;
    edBox.querySelector("[data-ed-x]").addEventListener("click", () => { edBox.hidden = true; b.setAttribute("aria-expanded", "false"); });
    edBox.querySelectorAll("[data-ed-a]").forEach((e1) => e1.addEventListener("click", async () => {
      const a = e1.dataset.edA; const dv = (edBox.querySelector("[data-ed-d]") || {}).value || "";
      if (a === "ko-set") { if (!dv) return alert("キックオフの日を入れてください"); return put({ kickoff_on: dv }, dv > today ? `キックオフを ${dv.slice(5).replace("-", "/")} に設定しました` : "キックオフを実施済みにしました"); }
      if (a === "ko") { if (!dv) return alert("実施日を入れてください"); return put({ kickoff_on: dv }, "キックオフの実施日を入れました"); }
      if (a === "ko-clear") { if (confirm("手で入れたキックオフの日を消しますか？（議事録・CS連携から読んだ日があれば、それに戻ります）")) return put({ kickoff_on: "" }, "キックオフの日を消しました"); return; }
      if (a === "ken-on") return dv ? put({ kenshu_on: dv, kenshu_na: false }, "検収書を回収済みにしました") : tog("kenshu_done", "true");
      if (a === "ken-na") { if (confirm("この会社は検収書を回収しない（対象外）にしますか？")) tog("kenshu_done", "na"); return; }
      if (a === "ken-undo") { if (confirm("検収書を未回収に戻しますか？")) return put({ kenshu_done: null, kenshu_on: "", kenshu_na: false }, "検収書を未回収に戻しました"); return; }
      if (a === "mail-done") return put({ mail_done: true }, "納品メールを送付済みにしました");
      if (a === "mail-undo") { if (confirm("納品メールを未送付に戻しますか？")) return put({ mail_done: false }, "納品メールを未送付に戻しました"); return; }
      if (a === "dplan-on") { const m = (edBox.querySelector("[data-ed-m]") || {}).value || ""; if (!/^\d{4}-\d{2}$/.test(m)) return alert("利用（納品）の予定月を選んでください"); return put({ kenshu_month: m }, `利用スケジュールを ${Number(m.slice(5))}月で確定にしました`); }
      if (a === "plan-on") { if (!dv) return alert("掲載開始の予定日を入れてください"); return put({ use_plan_on: dv }, "掲載スケジュールを確定にしました"); }
      if (a === "plan-undo") { if (confirm("掲載スケジュールの確定を取り消しますか？")) return put({ use_plan_on: "" }, "掲載スケジュールの確定を取り消しました"); return; }
      if (a === "pub-on") { if (!dv) return alert("掲載日を入れてください"); return put({ published_on: dv }, "掲載済みにしました"); }
      if (a === "pub-undo") { if (confirm("掲載を未掲載に戻しますか？（掲載日も消します）")) return put({ published: false, published_on: "" }, "未掲載に戻しました"); return; }
      if (a === "usage") return put({ usage_status: (edBox.querySelector("[data-ed-u]") || {}).value || "" }, "活用を保存しました");
      if (a === "renew-m") { const m = (edBox.querySelector("[data-ed-m]") || {}).value || ""; if (!/^\d{4}-\d{2}$/.test(m)) return alert("更新月を選んでください"); return put({ renew_month: m }, "更新月を保存しました"); }
      if (a === "renew-rank") { const ob2 = bg.querySelector("[data-rank-open]"); if (ob2) { ob2.scrollIntoView({ behavior: "smooth", block: "center" }); const pop2 = bg.querySelector("[data-rank-pop]"); if (pop2 && pop2.hidden) ob2.click(); } }
    }));
  }));
  // 宿題を済み・消す：その宿題だけ変えて、次回アクションの中身に保存する（ほかの中身はそのまま）
  const saveHw = async (idx, del) => {
    const nd = now0.nd || {}; const list = (now0.hwAll || []).map((h) => ({ who: h.who === "当社" ? "当社" : "先方", task: h.task || h.t || "", due: h.due || "", state: h.state || "未着手" }));
    if (!list[idx]) return; if (del) list.splice(idx, 1); else list[idx].state = "完了";
    try { await api(`/api/kinxs/accounts/${encodeURIComponent(id0)}/na-detail`, { method: "PUT", body: JSON.stringify({ title: nd.title || "", place: nd.place || "", participants: nd.participants || "", purpose: nd.purpose || "", agenda: nd.agenda || [], homework: list, source: nd.source || "" }) });
      lsData = null; if (window.kbToast) window.kbToast(del ? "宿題を消しました" : "宿題を済みにしました"); openDetail(id0, { bg, tab: "info" }); }
    catch (e) { alert(`保存できませんでした：${e.message}`); }
  };
  const openNa = () => { const tb = bg.querySelector('[data-tab="task"]'); if (tb) tb.click(); const dt = bg.querySelector("details[data-na-more]"); if (dt) { dt.open = true; setTimeout(() => dt.scrollIntoView({ behavior: "smooth", block: "start" }), 60); } };
  pane.querySelectorAll("[data-now]").forEach((el) => el.addEventListener(el.tagName === "INPUT" ? "change" : "click", () => {
    const a = el.dataset.now;
    if (a === "ken-done") return tog("kenshu_done", "true");
    if (a === "ken-na") { if (confirm("この会社は検収書を回収しない（対象外）にしますか？")) tog("kenshu_done", "na"); return; }
    if (a === "mail-done") return tog("mail_done", "true");
    if (a === "pub-done") return tog("published", "true");
    if (a === "na-open") return openNa();
    if (a === "hw-done") return saveHw(Number(el.dataset.hw), false);
    if (a === "hw-del") { if (confirm("この宿題を消しますか？")) saveHw(Number(el.dataset.hw), true); return; }
    if (a === "na-done") { if (confirm("次回アクションを済みにしますか？（議事録・メールから次の次回アクションを読み直します）")) put({ na_text: "", na_at: "" }, "次回アクションを済みにしました"); return; }
    if (a === "read") { const r = bg.querySelector("[data-read-all]"); if (r) { const dt = r.closest("details"); if (dt) dt.open = true; r.scrollIntoView({ behavior: "smooth", block: "center" }); r.click(); } return; }
    if (a === "renew") { const ob = bg.querySelector("[data-rank-open]"); if (ob) { ob.scrollIntoView({ behavior: "smooth", block: "center" }); const pop = bg.querySelector("[data-rank-pop]"); if (pop && pop.hidden) ob.click(); } return; }
    if (a === "ken-pdf") { const here = bg.querySelector("[data-ken-sec-st]"); if (here) { here.scrollIntoView({ behavior: "smooth", block: "start" }); const f = here.querySelector("[data-ken-file]"); if (f) setTimeout(() => f.click(), 350); return; }
      const k = bg.querySelector("[data-ken-sec]"); if (k) { k.scrollIntoView({ behavior: "smooth", block: "start" }); const b = k.querySelector("[data-ken-add]"); if (b) b.click(); } }
  }));
}

// 企業情報：販売区分・サーカスNo・初期費用（SFの受注商談から）（2026-11-11 CSの要望）
const _kxSalesC = new Map();
async function kxSalesMount(bg, x) {
  const cells = { channel: bg.querySelector('[data-sales="channel"]'), circus: bg.querySelector('[data-sales="circus"]'), initial: bg.querySelector('[data-sales="initial"]') };
  if (!cells.channel) return;
  let d = _kxSalesC.get(x.id);
  if (!d) { try { d = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/sales`); if (d && d.ok) _kxSalesC.set(x.id, d); } catch (e) { d = { error: e.message }; } }
  const none = '<span class="kx-none">SFに無し</span>';
  if (!d || d.none || d.error) { const m = d && d.error ? `<span class="kx-note">${esc(d.error)}</span>` : '<span class="kx-none">SFの会社ではありません</span>'; Object.values(cells).forEach((c) => { if (c) c.innerHTML = m; }); return; }
  const ch = d.channel === "社内代理店" ? "社内代理店（PS）" : d.channel;
  cells.channel.innerHTML = ch ? `<b class="kx-sales-chip ${d.channel === "直販" ? "dr" : "ps"}">${esc(ch)}</b>` : none;
  cells.circus.innerHTML = d.circus ? `<b>${esc(d.circus)}</b>${(d.circusAll || []).length > 1 ? ` <small class="kx-note">（ほか ${esc(d.circusAll.filter((c) => c !== d.circus).join("・"))}）</small>` : ""}` : none;
  cells.initial.innerHTML = d.initial && d.initial.has
    ? `<b class="kx-sales-chip yes">あり</b> <small>${d.initial.items.map((it) => `${esc(String(it.name).replace(/【ＤＯＣ】|【DOC】/, ""))}${it.price != null ? ` ${Number(it.price).toLocaleString()}円` : ""}`).join("・")}</small>`
    : '<b class="kx-sales-chip no">なし</b> <small class="kx-note">（アチコチバースのみ）</small>';
}

// ===== 企業の詳細「タスク」：この会社のタスク（2026-11-11 田中さん）=====
async function kxCTaskMount(bg, x) {
  const box = bg.querySelector("[data-ctask]"); if (!box) return;
  const ro = !!window.KX_COPY;
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const addD = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const wk = addD(7);
  const md = (v) => v ? `${Number(v.slice(5, 7))}/${Number(v.slice(8, 10))}` : "";
  const srcCls = (s0) => /議事録/.test(s0) ? "mt" : /メール|Gmail|メールワイズ/.test(s0) ? "ml" : /チャット|Chat/.test(s0) ? "ch" : /Claude/.test(s0) ? "cl" : /手入力/.test(s0) ? "mn" : "kx";
  // 出どころの札の言葉（2026-11-12 田中さん：どこから取ってきたタスクか見えるように）
  const srcLabel = (s0) => { const v = String(s0 || ""); const auto = /自動/.test(v) ? "（自動）" : "";
    if (/メールワイズ/.test(v)) return "メールワイズ" + auto; if (/Gmail|メール/.test(v)) return "Gmail" + auto; if (/議事録/.test(v)) return "議事録" + auto;
    if (/チャット|Chat/.test(v)) return "チャット"; if (/Claude/.test(v)) return "Claude"; if (/手入力/.test(v)) return "手入力"; if (/kinXs/.test(v)) return "kinXsのお知らせ"; return v || "手入力"; };
  const naSrc = String(x.naSource || ""); const naSrcLabel = /議事録/.test(naSrc) ? "議事録" : /Gmail|メール/.test(naSrc) ? "Gmail" : "手入力";
  const openNa = () => { const dt = bg.querySelector("details[data-na-more]"); if (dt) { dt.open = true; dt.scrollIntoView({ behavior: "smooth", block: "start" }); } };
  let open = { done: false };
  let people = [], me = "";
  try { const pp = await api("/api/kinxs/people"); people = pp.items || []; me = pp.me || ""; } catch {}
  const whoName = (v) => { const s0 = String(v || ""); if (/@/.test(s0)) { const p0 = people.find((q) => q.email === s0.toLowerCase()); return p0 ? (kxSurname(p0.name) || p0.name) : s0.split("@")[0]; } return kxSurname(s0) || s0; };
  { const sel = bg.querySelector("[data-ctask-who]"), wl = bg.querySelector("[data-ctask-wl]");
    if (sel) { sel.innerHTML = people.map((p0) => `<option value="${esc(p0.email)}" ${p0.email === me ? "selected" : ""}>${esc(p0.name)}${p0.email === me ? "（自分）" : ""}</option>`).join("");
      sel.addEventListener("change", () => { const p0 = people.find((q) => q.email === sel.value); if (wl) wl.textContent = sel.value === me ? "自分" : (kxSurname(p0 ? p0.name : "") || (p0 ? p0.name : "")); }); } }
  const load = async () => {
    let d; try { d = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/tasks`); } catch (e) { box.textContent = "読めませんでした：" + e.message; return; }
    // 次回アクションも、この会社のタスクの1つとして並べる
    const naDue = x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(0, 10) : (x.naDue || "");
    const naTime = x.naAt ? new Date(new Date(x.naAt).getTime() + 9 * 3600000).toISOString().slice(11, 16) : "";
    const list = [...(x.na ? [{ key: "na", na: true, title: x.na, due: naDue, time: naTime, status: "未着手", src: "次回アクション", kind: x.naType || "" }] : []), ...(d.items || [])];
    const bucket = (t) => t.status === "完了" ? "done" : !t.due ? "none" : t.due < today ? "late" : t.due === today ? "today" : t.due <= wk ? "week" : "later";
    const G = [["late", "期限切れ"], ["today", "今日"], ["week", "1週間以内"], ["later", "あとで"], ["none", "日付なし"], ["done", "完了"]];
    box.classList.remove("kx-note");
    const row = (t, i) => {
      const b = bucket(t); const late = b === "late" ? Math.round((Date.parse(today) - Date.parse(t.due)) / 86400000) : 0;
      return `<div class="kx-tm-row ${t.status === "完了" ? "done" : ""} ${t.na ? "na" : ""}">
        ${ro ? "" : `<button type="button" class="kx-tm-chk" data-tm-done="${i}" title="${t.status === "完了" ? "未完了に戻す" : "済みにする"}" aria-label="済みにする">${t.status === "完了" ? "✓" : ""}</button>`}
        <div class="kx-tm-body" ${t.na ? 'data-tm-na role="button" tabindex="0" title="押すと次回アクションの中身を開きます"' : ""}>
          <div class="kx-tm-title">${esc(t.title)}</div>
          <div class="kx-tm-meta">${t.na ? `<span class="kx-tm-tag na">次回アクション</span><span class="kx-tm-tag ${srcCls(naSrcLabel)}" title="どこから読み取ったか">${esc(naSrcLabel)}</span>` : `<span class="kx-tm-tag ${srcCls(t.src)}" title="どこから取ってきたタスクか">${esc(srcLabel(t.src))}</span>`}${t.kind && t.na ? `<span class="kx-tm-tag kx">${esc(t.kind)}</span>` : ""}${t.detail ? `<span>${esc(t.detail)}</span>` : ""}${t.link ? `<a href="${esc(t.link)}" target="_blank" rel="noopener">開く ↗</a>` : ""}</div>
        </div>
        ${t.na ? (() => { const csEm = (people.find((p0) => kxSurname(p0.name) === kxSurname(x.cs || "")) || {}).email || ""; const curEm = x.naOwner || csEm; const curP = people.find((p0) => p0.email === curEm);
            const nm = curP ? (kxSurname(curP.name) || curP.name) : (kxSurname(x.cs || "") || "CS未定");
            return ro ? `<span class="kx-tm-who" title="担当">${esc(nm)}</span>` : `<label class="kx-tm-who" title="次回アクションの担当を変える（ふだんはCS担当）">${esc(nm)}<select data-tm-naown="1">${people.map((p0) => `<option value="${esc(p0.email)}" ${p0.email === curEm ? "selected" : ""}>${esc(p0.name)}${p0.email === csEm ? "（CS担当）" : ""}</option>`).join("")}</select></label>`; })() : (ro || !t.id ? `<span class="kx-tm-who" title="担当">${esc(whoName(t.ownerName || t.owner))}</span>` : `<label class="kx-tm-who" title="担当を変える（託す）${t.byName ? `／${esc(whoName(t.byName))}さんが託した` : ""}">${esc(whoName(t.ownerName || t.owner))}<select data-tm-who="${i}">${people.map((p0) => `<option value="${esc(p0.email)}" ${p0.email === String(t.owner || "").toLowerCase() ? "selected" : ""}>${esc(p0.name)}</option>`).join("")}</select></label>`)}
        ${ro ? `<span class="kx-tm-due ${b}">${t.due ? md(t.due) : ""}</span>` : `<label class="kx-tm-due ${b}" title="期日を変える">${t.due ? `${md(t.due)}${t.time ? ` ${t.time}` : ""}${late ? `<em>${late}日過ぎ</em>` : ""}` : "期日"}${t.na ? `<input type="datetime-local" data-tm-due="${i}" value="${esc(t.due ? `${t.due}T${t.time || "10:00"}` : "")}">` : `<input type="date" data-tm-due="${i}" value="${esc(t.due || "")}">`}</label>`}
        ${ro ? "" : `<button type="button" class="kx-tm-x" data-tm-del="${i}" title="${t.na ? "次回アクションを消す" : "このタスクを消す"}" aria-label="消す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9.5 7V5.2c0-.7.5-1.2 1.2-1.2h2.6c.7 0 1.2.5 1.2 1.2V7"/><path d="M6.5 7l.9 11.6c.1 1 .9 1.9 2 1.9h5.2c1 0 1.9-.8 2-1.9L17.5 7"/><path d="M10.3 11v5.5M13.7 11v5.5"/></svg></button>`}
      </div>`;
    };
    const idx = new Map(list.map((t, i) => [t, i]));
    box.innerHTML = list.length ? G.map(([k, l]) => { const g = list.filter((t) => bucket(t) === k); if (!g.length) return "";
        const fold = k === "done"; return `<div class="kx-tm-grp ${k}"><button type="button" class="kx-tm-gh" ${fold ? "data-tm-fold" : "disabled"}>${fold ? (open.done ? "▾ " : "▸ ") : ""}${l}<span>${g.length}</span></button>${fold && !open.done ? "" : g.map((t) => row(t, idx.get(t))).join("")}</div>`; }).join("")
      : '<div class="kx-tm-empty">この会社のタスクはまだありません。上の欄から追加できます。Claudeに「○○社のタスクを作って」と頼んでも入ります。</div>';
    const upd = async (t, body) => {
      if (t.na) {
        if (body.status === "完了") { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ na_text: "", na_at: "" }) });
          box.insertAdjacentHTML("beforebegin", '<div class="kx-note" data-na-reading style="padding:6px 12px">✓ 済みにしました。メール・議事録から次の次回アクションを読んでいます（30秒ほど）…</div>');
          setTimeout(() => { if (bg.isConnected) openDetail(x.id, { bg, tab: "task" }); }, 35000); }
        else if (body.due !== undefined) await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ na_at: body.due ? `${body.due}T${t.time || "10:00"}` : "" }) });
        x.na = body.status === "完了" ? "" : x.na; if (body.due !== undefined) { x.naDue = body.due; x.naAt = body.due ? new Date(`${body.due}T${t.time || "10:00"}:00+09:00`).toISOString() : ""; }
        return;
      }
      if (t.id) await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/tasks/${t.id}`, { method: "PUT", body: JSON.stringify({ ...body, dups: t.dups }) });
      else await api("/api/kinxs/tasks/state", { method: "POST", body: JSON.stringify({ dups: t.dups, key: t.key, title: t.title, accountId: x.id, account: x.name, src: t.src, status: body.status || t.status, ...(body.deleted ? { deleted: true } : {}), ...(body.due !== undefined ? { due: body.due } : {}) }) });
    };
    box.querySelectorAll("[data-tm-done]").forEach((b) => b.addEventListener("click", async () => { const t = list[Number(b.dataset.tmDone)];
      if (t.na && !confirm("次回アクションを済みにしますか？（次回アクションが空になります）")) return;
      b.disabled = true; try { await upd(t, { status: t.status === "完了" ? "未着手" : "完了" }); load(); } catch (e) { alert(e.message); b.disabled = false; } }));
    box.querySelectorAll("[data-tm-due]").forEach((inp) => { inp.addEventListener("click", () => { try { inp.showPicker(); } catch {} });
      inp.addEventListener("change", async () => { const t = list[Number(inp.dataset.tmDue)]; try {
        // 次回アクションは日にちと時間をそのまま（2026-11-13 田中さん「時間も変更できるように」）
        if (t.na && /T\d{2}:\d{2}/.test(inp.value)) { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ na_at: inp.value.slice(0, 16) }) }); }
        else await upd(t, { due: (inp.value || "").slice(0, 10) });
        load(); } catch (e) { alert(e.message); } }); });
    box.querySelectorAll("[data-tm-naown]").forEach((sel) => sel.addEventListener("change", async () => {
      const csEm = (people.find((p0) => kxSurname(p0.name) === kxSurname(x.cs || "")) || {}).email || "";
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ na_owner: sel.value === csEm ? "" : sel.value }) }); x.naOwner = sel.value === csEm ? "" : sel.value; load(); } catch (e) { alert(e.message); } }));
    box.querySelectorAll("[data-tm-who]").forEach((sel) => sel.addEventListener("change", async () => { const t = list[Number(sel.dataset.tmWho)];
      try { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/tasks/${t.id}`, { method: "PUT", body: JSON.stringify({ assignee: sel.value }) }); load(); } catch (e) { alert(e.message); } }));
    // 消す（2026-11-19 田中さん「タスクを削除できるようにして」）：ゴミ箱をいつも見えるように。次回アクションも消せる（空にする。消したものは次から自動で入れ直さない）
    box.querySelectorAll("[data-tm-del]").forEach((b) => b.addEventListener("click", async () => { const t = list[Number(b.dataset.tmDel)];
      if (!confirm(t.na ? `次回アクション「${t.title}」を消しますか？` : `「${t.title}」を消しますか？`)) return;
      b.disabled = true;
      try {
        if (t.na) { await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}`, { method: "PUT", body: JSON.stringify({ na_text: "", na_at: "" }) }); x.na = ""; x.naAt = ""; x.naDue = ""; }
        else await upd(t, { deleted: true });
        if (typeof kxDoneToast === "function") kxDoneToast("消しました");
        load();
      } catch (e) { b.disabled = false; alert(e.message); } }));
    box.querySelectorAll("[data-tm-na]").forEach((el) => { el.addEventListener("click", openNa); el.addEventListener("keydown", (e) => { if (e.key === "Enter") openNa(); }); });
    const fb = box.querySelector("[data-tm-fold]"); if (fb) fb.addEventListener("click", () => { open.done = !open.done; load(); });
  };
  const add = bg.querySelector("[data-ctask-add]"), tIn = bg.querySelector("[data-ctask-t]"), dIn = bg.querySelector("[data-ctask-d]");
  if (add) {
    const dl = dIn && dIn.closest("label"); if (dIn) { dIn.addEventListener("click", () => { try { dIn.showPicker(); } catch {} }); dIn.addEventListener("change", () => { if (dl) dl.firstChild.textContent = dIn.value ? md(dIn.value) : "期日"; }); }
    const go = async () => { const title = tIn.value.trim(); if (!title) { tIn.focus(); return; } add.disabled = true;
      const wSel = bg.querySelector("[data-ctask-who]"); const assignee = wSel && wSel.value && wSel.value !== me ? wSel.value : "";
      try { await api("/api/kinxs/tasks", { method: "POST", body: JSON.stringify({ title, accountId: x.id, accountName: x.name, due: dIn.value || "", ...(assignee ? { assignee } : {}) }) }); tIn.value = ""; dIn.value = ""; if (dl) dl.firstChild.textContent = "期日"; load(); } catch (e) { alert(e.message); } add.disabled = false; tIn.focus(); };
    add.addEventListener("click", go); tIn.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) go(); });
  }
  load();
}
// ===== 活動記録「案内済み・未案内」（2026-11-11）=====
const KX_GUIDE_C = [["invoice", "請求書", "送り方・支払い期日（翌月払い）"], ["kenshu", "検収書", "いつ・どう回収するか"], ["schedule", "納品までのスケジュール", "取材から約1か月で納品・全体で2か月ほど"], ["kickoff", "キックオフMTG・取材の日程と準備", ""], ["account", "アカウントの作成・AIの学習", ""], ["renew", "更新・解約のきまり", "自動更新なら解約の締切も"]];
function kxGuideSec(d) {
  return `<section class="kx-sec" data-guide-sec><div class="lb" style="display:flex;align-items:center;gap:8px">お客様への案内<span class="kx-note">営業・CSが説明したかどうか</span>${window.KX_COPY ? "" : '<button type="button" class="hp-b" data-guide-read style="margin-left:auto">議事録から読み取る</button>'}</div><div data-guide></div></section>`;
}
function kxGuideMount(bg, x, d) {
  const box = bg.querySelector("[data-guide]"); if (!box) return;
  let g = { ...(d.guide || {}) }; const ro = !!window.KX_COPY;
  const draw = () => {
    const todo = KX_GUIDE_C.filter(([k]) => !g[k] || g[k].state !== "done"), done = KX_GUIDE_C.filter(([k]) => g[k] && g[k].state === "done");
    const card = ([k, n, h], isDone) => `<div class="kx-gd-it ${isDone ? "done" : ""}"><div class="kx-gd-tx"><b>${esc(n)}</b>${h ? `<small>${esc(h)}</small>` : ""}${g[k] && g[k].by ? `<small class="kx-gd-by">${esc(g[k].by)}${g[k].why ? `：${esc(g[k].why)}` : ""}</small>` : ""}</div>${ro ? "" : `<button type="button" class="hp-b" data-gd="${k}" data-to="${isDone ? "todo" : "done"}">${isDone ? "← 未案内に戻す" : "案内済み →"}</button>`}</div>`;
    box.innerHTML = `<div class="kx-gd-cols"><div class="kx-gd-col"><div class="kx-gd-h todo">未案内 <span>${todo.length}</span></div>${todo.map((it) => card(it, false)).join("") || '<div class="kx-note">ぜんぶ案内済みです</div>'}</div>
      <div class="kx-gd-col"><div class="kx-gd-h done">案内済み <span>${done.length}</span></div>${done.map((it) => card(it, true)).join("") || '<div class="kx-note">まだありません</div>'}</div></div>`;
    box.querySelectorAll("[data-gd]").forEach((b) => b.addEventListener("click", async () => { b.disabled = true; try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/guide`, { method: "PUT", body: JSON.stringify({ key: b.dataset.gd, state: b.dataset.to }) }); g = r.guide || g; draw(); } catch (e) { alert(e.message); b.disabled = false; } }));
  };
  draw();
  const rb = bg.querySelector("[data-guide-read]");
  if (rb) rb.addEventListener("click", async () => { rb.disabled = true; rb.textContent = "読んでいます…";
    try { const r = await api(`/api/kinxs/accounts/${encodeURIComponent(x.id)}/guide/read`, { method: "POST", body: "{}" }); if (r.none) alert("この会社の議事録が見つかりませんでした"); else { g = r.guide || g; draw(); } }
    catch (e) { alert(e.message); } rb.disabled = false; rb.textContent = "議事録から読み取る"; });
}

// ===== 会社を探す（会社名・担当者・電話・メール）（2026-11-12）=====
(function () {
  const inp = document.getElementById("kxFindQ"), list = document.getElementById("kxFindList"); if (!inp || !list) return;
  let tm = null, seq = 0, sel = -1, rows = [];
  const hide = () => { list.hidden = true; sel = -1; };
  const draw = () => {
    list.innerHTML = rows.length ? rows.map((r, i) => `<div class="kx-find-it${i === sel ? " on" : ""}" data-id="${esc(r.id)}"><b>${esc(r.name)}</b><small>${esc([r.cs && "CS " + (kxSurname(r.cs) || r.cs), r.phase, r.archived ? "アーカイブ" : ""].filter(Boolean).join("・"))}</small><span class="hit">${esc(r.hit)}</span></div>`).join("") : '<div class="kx-find-none">見つかりませんでした</div>';
    list.hidden = false;
    list.querySelectorAll("[data-id]").forEach((el) => el.addEventListener("mousedown", (e) => { e.preventDefault(); hide(); inp.blur(); openDetail(el.dataset.id); }));
  };
  //   日本語の変換中は、探さない・矢印や Enter を横取りしない（変換の候補を選べず「木よい」のように途中で決まってしまうため）（2026-12-09 田中さん「検索の入力がおかしい」）
  const ime = (e) => e.isComposing || e.keyCode === 229;
  inp.addEventListener("compositionend", () => inp.dispatchEvent(new Event("input")));
  inp.addEventListener("input", (e) => {
    if (e && e.isComposing) return;
    clearTimeout(tm); const q = inp.value.trim(); if (q.length < 2) { hide(); return; }
    tm = setTimeout(async () => { const my = ++seq; try { const d = await api(`/api/kinxs/search?q=${encodeURIComponent(q)}`); if (my !== seq) return; rows = d.items || []; sel = rows.length ? 0 : -1; draw(); } catch { } }, 250);
  });
  inp.addEventListener("keydown", (e) => {
    if (list.hidden || ime(e)) return;
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(rows.length - 1, sel + 1); draw(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === "Enter" && rows[sel]) { e.preventDefault(); const id = rows[sel].id; hide(); inp.blur(); openDetail(id); }
    else if (e.key === "Escape") hide();
  });
  inp.addEventListener("blur", () => setTimeout(hide, 150));
  document.addEventListener("keydown", (e) => { if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return; const tg = e.target; if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return; e.preventDefault(); inp.focus(); inp.select(); });
  inp.addEventListener("focus", () => { if (rows.length && inp.value.trim().length >= 2) draw(); });
})();

// 電話フォローのヘッダーの部品は、ほかの画面では隠す（2026-11-13）
setInterval(() => { const hc = document.getElementById("kxHeadCall"); if (hc && typeof VIEW !== "undefined" && VIEW !== "call" && !hc.hidden) hc.hidden = true; }, 800);

// ===== 企業の詳細「採用状況」：議事録・接触の記録から読み取った今の採用の状況（2026-11-13 田中さん）=====
async function kxHireLoad(bg, id, refresh) {
  const box = bg.querySelector("[data-hire-box]"); if (!box) return;
  if (box.dataset.loaded === "1" && !refresh) return;
  box.innerHTML = `<div class="kx-note">${refresh ? "議事録から読み直しています…（30秒ほど）" : "読み込んでいます…（初めてのときは議事録から読み取るので30秒ほど）"}</div>`;
  let d; try { d = await api(`/api/kinxs/accounts/${encodeURIComponent(id)}/hiring${refresh ? "?refresh=1" : ""}`); } catch (e) { box.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; }
  box.dataset.loaded = "1";
  const h = d.data || {}; const F = [["kinds", "採用の種類"], ["jobs", "募集職種"], ["count", "採用人数・目標"], ["timing", "時期"], ["media", "使っている媒体・手法"], ["progress", "選考の進み具合"], ["issues", "悩み・課題"], ["budget", "予算・費用"], ["people", "採用の担当・決める人"]];
  const filled = F.filter(([k]) => String(h[k] || "").trim());
  const upd = d.updated_at ? new Date(new Date(d.updated_at).getTime() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
  box.innerHTML = d.empty || !d.data ? `<div class="kx-note">この会社の議事録・接触の記録がまだ無いので、採用状況を読み取れませんでした。</div><button type="button" class="kx-btn" data-hire-re style="align-self:flex-start;margin-top:8px">議事録から読み直す</button>`
    : `<div class="kx-hire-top"><b>今の採用の状況</b>${h.asof ? `<span class="kx-note">（${esc(h.asof)} 時点の議事録より）</span>` : ""}<button type="button" class="kx-btn" data-hire-re style="margin-left:auto">議事録から読み直す</button></div>
      ${h.summary ? `<div class="kx-hire-sum">${esc(h.summary)}</div>` : ""}
      <div class="kx-hire-grid">${filled.map(([k, l]) => `<div><span>${l}</span><b>${esc(h[k])}</b></div>`).join("") || '<div class="kx-note">項目ごとの情報は議事録に見つかりませんでした。</div>'}</div>
      ${F.length - filled.length ? `<div class="kx-note" style="margin-top:6px">議事録に無かった項目：${F.filter(([k]) => !String(h[k] || "").trim()).map(([, l]) => l).join("・")}</div>` : ""}
      <div class="kx-note" style="margin-top:8px">読み取った議事録：${(d.sources || []).map((s0) => `${esc(s0.at)} ${esc(s0.title)}`).join("／") || "接触の記録のみ"}${upd ? `　｜　更新 ${esc(upd)}` : ""}</div>`;
  const re = box.querySelector("[data-hire-re]"); if (re) re.addEventListener("click", () => kxHireLoad(bg, id, true));
}

// ===== 企業の詳細「候補者の質問」：DOC の AI（次面談話）で候補者が聞いたこと（2026-11-18 田中さん）=====
//   拡張機能が、管理画面の「回答レビュー」を開いたときに読んで貯めたもの。企業ID は「AI 候補者画面」の URL の最後
async function kxDocAiLoad(bg, d) {
  const box = bg.querySelector("[data-docai-box]"); if (!box || box.dataset.loaded === "1") return;
  const ai = (d.info && d.info.aiUrl) || "";
  const co = (/brainverse-ai\.com\/([A-Za-z0-9_-]+)/.exec(ai) || [])[1] || "";
  if (!co) { box.innerHTML = `<div class="kx-note">「企業情報」に AI（候補者画面）の URL が入っていないので、どの企業のチャットか分かりません。URL を入れると、ここに出せます。</div>`; return; }
  let r; try { r = await api(`/api/kinxs/docai/chats?company=${encodeURIComponent(co)}`); } catch (e) { box.innerHTML = `<div class="kx-note">読めませんでした：${esc(e.message)}</div>`; return; }
  box.dataset.loaded = "1";
  const chats = r.chats || [];
  const admin = `https://casual-interview-api.brainverse-ai.com/chat_curator?company=${encodeURIComponent(co)}`;
  const how = `<div class="kx-note" style="margin-top:6px">貯め方：kinbot の拡張機能を入れたパソコンで <a href="${esc(admin)}" target="_blank" rel="noopener">管理画面のチャット管理（${esc(co)}）</a> を開き、チャットを選んで「回答レビュー」を開くと、自動でここに入ります。</div>`;
  if (!chats.length) { box.innerHTML = `<div class="kx-note">まだ候補者のチャットが入っていません。</div>${how}`; return; }
  // よく聞かれる質問：同じ文の質問をまとめて、多い順
  const cnt = new Map(); for (const c of chats) for (const x of (c.qa || [])) { const k = String(x.q || "").trim(); if (k) cnt.set(k, (cnt.get(k) || 0) + 1); }
  const top = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const day = (t) => { if (!t) return ""; const x = new Date(new Date(t).getTime() + 9 * 3600000); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };
  box.innerHTML = `<div class="kx-hire-top"><b>候補者の質問</b><span class="kx-note">（チャット ${chats.length} 件・質問 ${[...cnt.values()].reduce((a, b) => a + b, 0)} 件）</span><a class="kx-btn" href="${esc(admin)}" target="_blank" rel="noopener" style="margin-left:auto">管理画面を開く</a></div>
    ${top.length ? `<div class="lb" style="margin-top:10px">よく聞かれること</div><div class="kx-docai-top">${top.map(([q, n]) => `<div><span>${esc(q)}</span>${n > 1 ? `<b>${n}</b>` : ""}</div>`).join("")}</div>` : ""}
    <div class="lb" style="margin-top:12px">チャットごと</div>
    ${chats.map((c) => { const p = c.profile || {}; const qa = c.qa || [];
      return `<details class="kx-more kx-docai-c"><summary><b>${esc(day(c.first_at))}</b>　質問 ${qa.length} 件　<span class="kx-note">${esc((p.lines || []).slice(0, 2).join("／").slice(0, 80))}</span></summary>
        ${(p.lines || []).length ? `<div class="kx-docai-prof">${p.lines.map((l) => `<div>${esc(l)}</div>`).join("")}</div>` : ""}
        ${qa.map((x, i) => `<div class="kx-docai-qa"><div class="q">質問${i + 1}　${esc(x.q)}</div>${x.a ? `<div class="a">${esc(x.a)}</div>` : ""}</div>`).join("")}
        <div class="kx-note">セッション ${esc(c.session_key)}…　｜　保存 ${esc(day(c.updated_at))}（${esc(String(c.sent_by || "").split("@")[0])}）</div></details>`; }).join("")}
    ${how}`;
}

// タスクのカードの「期限切れ ○」の札を描く（2026-11-13）
function kxTkOverPaint() { if (typeof kh3PaintTiles === "function") kh3PaintTiles(); const el = document.querySelector("[data-tk-over]"); if (!el) return; const n = (typeof kh2 !== "undefined" && kh2.tkOver) || 0; el.textContent = `期限切れ ${n}`; el.hidden = !n; }

// アクセス分析ダッシュボードからの取り込みの窓：最後に入れた結果・入れ直すボタン・当たらなかった会社
async function bvDraw(el) {
  let d; try { d = await api("/api/kinxs/bvdash/status"); } catch (e) { el.innerHTML = `<div class="kx-note">読み込めませんでした：${esc(e.message)}</div>`; return; }
  const L = d.last; const t = (x) => { try { return new Date(x).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
  el.innerHTML = `<div class="kx-bv-h"><b>アクセス分析ダッシュボードから</b><span class="kx-note">毎朝6時に自動で入れ直します（月のセッション数＝基本サイト＋AI面談）</span></div>
    ${!d.configured ? '<div class="kx-note">ダッシュボードの ID・パスワード（BV_DASH_USER・BV_DASH_PASS）が Railway にまだ入っていません。</div>' : ""}
    ${d.running ? `<div class="kx-note">取り込み中… ${d.running.done} / ${d.running.total}</div>` : L ? `<div class="kx-bv-r">最後：${esc(t(L.at))}　${L.matched}/${L.companies}社・${L.months}社月　入れた <b>${L.saved}</b>${L.kept ? `・手で入れた月を残した ${L.kept}` : ""}${L.errors && L.errors.length ? `・<span style="color:#b42318">読めなかった ${L.errors.length}</span>` : ""}</div>` : '<div class="kx-note">まだ取り込んでいません。</div>'}
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:6px"><button type="button" class="kx-btn kx-pri" data-bv-go ${d.running || !d.configured ? "disabled" : ""}>いま取り込む</button><label class="kx-note"><input type="checkbox" data-bv-ow> 手で入れた月も上書きする</label></div>
    ${L && L.unmatched && L.unmatched.length ? `<details style="margin-top:6px"><summary class="kx-note">kinXs に会社が見つからない ${L.unmatched.length}社（会社名か前の名前をそろえると入ります）</summary><div class="kx-note" style="line-height:1.8">${L.unmatched.map(esc).join("・")}</div></details>` : ""}
    ${L && L.errors && L.errors.length ? `<details style="margin-top:4px"><summary class="kx-note">読めなかったもの</summary><div class="kx-note" style="line-height:1.8">${L.errors.map(esc).join("<br>")}</div></details>` : ""}`;
  const go = el.querySelector("[data-bv-go]"); if (go) go.addEventListener("click", async () => {
    go.disabled = true; try { await api("/api/kinxs/bvdash/sync", { method: "POST", body: JSON.stringify({ overwrite: el.querySelector("[data-bv-ow]").checked }) }); } catch (e) { alertBox(el, e.message); }
    bvWait(el); });
  if (d.running) bvWait(el);
}
function bvWait(el) { clearTimeout(el._bvT); el._bvT = setTimeout(async () => { if (!el.isConnected) return; await bvDraw(el); }, 3000); }
function alertBox(el, m) { const n = document.createElement("div"); n.className = "kx-note"; n.style.color = "#b42318"; n.textContent = m; el.appendChild(n); }


// ── 制作タスク（2026-12-17 田中さん「タスクのメニューバーを monday みたいに」＋「タスク管理で頼まれた内容」）
//   AI・空間の制作の依頼を、企業ごとにまとめず1行ずつ並べる（期日の近い順）。企業には番号（No.）を振る。
//   どの欄もその場で直せる。ステータスは6つで、色で「自分たちボール／お客さんボール」が分かる。
//   ボールが移った日・完了日はサーバーが自動で残す。営業の資料作成・請求書の件は入れない（営業側で持つ）
const TB_KINDS = ["AI", "空間", "SNS", "動画"];   // 種別（サーバーの KX_PROD_KIND と同じ並び）。印を押すと、この順に変わり、最後は空に戻る
const TB = { items: [], ball: "", kind: "", who: [], whoF: new Set(), q: "", done: false, people: [], group: true, fold: new Set(), panel: null };
const TB_ST = [["対応前", "s0", "自分たち"], ["対応中", "s1", "自分たち"], ["提出中", "s2", "自分たち"], ["完了", "s3", "自分たち"], ["素材待ち", "s4", "お客さん"], ["確認待ち", "s5", "お客さん"], ["ブレインバース待ち", "s6", "ブレインバース"]];
// 待ちのステータスごとの期日（2026-12-23 鶴川さん）。お客さまに伝えている期日（due）とは別に持つ：ステータス → [項目, 表の呼び名, 色の印, 詳しい画面の呼び名]
const TB_WAIT = { "素材待ち": ["due_material", "素材", "s4", "素材をもらう期日"], "確認待ち": ["due_confirm", "確認", "s5", "お客さま確認の期日"], "ブレインバース待ち": ["due_bv", "ブレインバース", "s6", "ブレインバースの期日"] };
const tbWaitDue = (t) => { const w = TB_WAIT[t.status]; return w ? t[w[0]] || "" : ""; };
const TB_WORK = ["設置", "入れ替え", "削除", "移動", "遷移先の変更"];
const TB_BV = "ブレインバース";   // 対応者に選べる外の会社（空間を作っている会社）
const tbBall = (st) => ((TB_ST.find((x) => x[0] === st) || TB_ST[0])[2]);
function tbToday() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
async function tbInit() {
  if (tbInit.done) return; tbInit.done = true;
  try { TB.whoF = new Set(JSON.parse(localStorage.getItem("tbWhoF") || "[]")); } catch { TB.whoF = new Set(); }
  try { TB.group = localStorage.getItem("tbGroup") !== "0"; TB.fold = new Set(JSON.parse(localStorage.getItem("tbFold") || "[]")); } catch { TB.group = true; TB.fold = new Set(); }
  const gb = $("tbGroupSeg"); if (gb) { gb.querySelectorAll("button").forEach((b) => { b.classList.toggle("on", (b.dataset.g === "1") === TB.group); b.addEventListener("click", () => { TB.group = b.dataset.g === "1"; try { localStorage.setItem("tbGroup", TB.group ? "1" : "0"); } catch {} gb.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); tbRender(); }); }); }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && TB.panel && !document.querySelector(".tb-pop")) tbPanelClose(); });
  addEventListener("resize", tbFit); setTimeout(tbFit, 0);
  const seg = (id, key, attr) => { const box = $(id); box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { TB[key] = b.dataset[attr]; box.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); tbRender(); })); };
  seg("tbBall", "ball", "ball"); seg("tbKind", "kind", "kind");
  $("tbWho").addEventListener("click", (e) => { e.stopPropagation(); tbWhoFilter($("tbWho")); });
  $("tbDone").addEventListener("change", () => { TB.done = $("tbDone").checked; tbRender(); });
  $("tbQ").addEventListener("input", () => { TB.q = $("tbQ").value.trim(); tbRender(); });
  $("tbAddBtn").addEventListener("click", async () => {
    try { const r = await api("/api/kinxs/prod-tasks", { method: "POST", body: JSON.stringify({ status: "対応前", requested_on: tbToday(), assignee: (() => { const me = window.__kxMe || ""; const sur = String(typeof me === "string" ? me : me.name || "").trim().split(/[\s　]+/)[0]; return sur && (TB.who || []).includes(sur) ? sur : ""; })() }) }); await tbLoad(); const inp = document.querySelector(`[data-id="${r.id}"] [data-f="co_name"]`); if (inp) inp.focus(); }
    catch (e) { alert("足せませんでした：" + e.message); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".stc, .tb-pop")) document.querySelectorAll(".tb-pop").forEach((x) => x.remove()); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".tb-whof, #tbWho")) document.querySelectorAll(".tb-whof").forEach((x) => x.remove()); });
  window.addEventListener("scroll", (e) => { if (e.target.closest && e.target.closest(".tb-pop")) return; document.querySelectorAll(".tb-pop").forEach((x) => x.remove()); }, true);   // 小窓の中を送ったときは閉じない
  try { window.__kxMe = window.__kxMe || await api("/api/me"); } catch {}
  try { TB.people = (window.__kxPeople && window.__kxPeople.length ? window.__kxPeople : (await api("/api/kinxs/people").catch(() => ({ items: [] }))).items || []); } catch { TB.people = []; }
  tbLoad(); gtAuto("", async () => { tbMineLoad(); await tbLoad(); });
}
// 「タスク」のページを、ホームと同じ「やること」と「制作タスク」の2つに分ける（2026-12-27 田中さん「ホームのタスクとタスクが一致していない」）。
//   前は、ホームは自分のやること（次回アクション・手で足したもの・議事録やメールから作ったもの）、このページは制作の依頼だけで、同じ「タスク」という名前なのに中身が別だった。
//   やることは、ホームと同じ読み方・同じ行（kh2LoadTasks）で出すので、数も中身もずれない。自分／全員もホームと同じものを覚える
const tbScope = () => { try { return localStorage.getItem("kxHomeScope") === "all" ? "all" : "me"; } catch { return "me"; } };
function tbModeInit() {
  const v = $("vTask"), box = $("tbMine"); if (!v || !box) return;
  const q = new URLSearchParams(location.search); const sc = q.get("scope"); if (sc === "all" || sc === "me") try { localStorage.setItem("kxHomeScope", sc); } catch {}
  let mode = q.get("t"); if (!["mine", "prod"].includes(mode)) { try { mode = localStorage.getItem("tbMode"); } catch {} } if (mode !== "prod") mode = "mine";
  box.innerHTML = `<div class="tbm-bar"><div class="tb-seg" data-tbm-sc><button type="button" data-s="me">自分</button><button type="button" data-s="all">全員</button></div><span class="tbm-sum">今日 <b data-tk-today>…</b>件・期限切れ <b data-tk-over2 class="bad">…</b>件</span></div><div class="h2-tk" id="kh2Tasks"><div class="kx-note" style="padding:10px 4px">読み込み中…</div></div>`;
  const paint = () => { v.classList.toggle("mine", mode === "mine"); box.hidden = mode !== "mine"; $("tbMode").querySelectorAll("[data-tbm]").forEach((b) => { const on = b.dataset.tbm === mode; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
    box.querySelectorAll("[data-tbm-sc] button").forEach((b) => b.classList.toggle("on", b.dataset.s === tbScope())); try { tbFit(); } catch {} };
  $("tbMode").querySelectorAll("[data-tbm]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.tbm; try { localStorage.setItem("tbMode", mode); } catch {} if (mode === "mine") { try { tbPanelClose(); } catch {} } paint(); }));
  box.querySelectorAll("[data-tbm-sc] button").forEach((b) => b.addEventListener("click", () => { try { localStorage.setItem("kxHomeScope", b.dataset.s); } catch {} paint(); tbMineLoad(); }));
  paint(); tbMineLoad();
  //   会社のロゴと、次回アクションの時間（期日を変えたときに時間を残す）に使う会社の一覧。後ろで読んで、読めたら描き直す
  if (!lsData) kxUsersOnce().then((d) => { if (!lsData) lsData = d; tbMineLoad(); }).catch(() => {});
}
function tbMineLoad() { return kh2LoadTasks(tbScope() === "all" ? "all" : "").catch(() => {}); }
async function tbLoad() {
  try { const d = await api("/api/kinxs/prod-tasks"); TB.items = d.items || []; TB.who = d.who || TB.who || []; }
  catch (e) { $("tbBody").innerHTML = `<div class="kx-empty">読めませんでした：${esc(e.message)}</div>`; return; }
  // 企業の候補（kinXs の会社）と対応者の候補
  const cos = ((typeof lsData !== "undefined" && lsData && lsData.items) || []).map((x) => x.name || x.company || "").filter(Boolean);
  $("tbCos").innerHTML = [...new Set([...TB.items.map((t) => t.co_name).filter(Boolean), ...cos])].slice(0, 800).map((n) => `<option value="${esc(n)}"></option>`).join("");
  tbWhoLabel();
  tbRender();
}
// 対応者は名前（名字）で持つ。前に入れたメールアドレスのものは、名字に直して出す
function tbName(email) { if (!email) return ""; if (email === TB_BV || !/@/.test(email)) return email;
  const p = (TB.people || []).find((x) => String(x.email || "").toLowerCase() === String(email || "").toLowerCase()); return p ? (typeof kxSurname === "function" ? kxSurname(p.name) || p.name : p.name) : String(email || "").split("@")[0]; }
// 依頼内容の下に、詰めて出す小さな印（シーン名・作業・置く場所）。開かなくても中身が少し分かるように
function tbDetailHint(t) { const a = [t.scene, t.work_type, t.place_spec === "あり" ? `場所：${t.place_note || "指定あり"}` : ""].filter(Boolean); return a.length ? `<span class="tb-hint">${a.map((x) => esc(x)).join(" ・ ")}</span>` : ""; }
// 対応者の絞り込み（いくつでも選べる）。選んだものは覚えておく
function tbWhoLabel() { const b = $("tbWho"); if (!b) return; const n = TB.whoF.size; b.textContent = !n ? "対応者すべて" : n <= 2 ? [...TB.whoF].join("・") : `対応者 ${n}人`; b.classList.toggle("on", !!n); }
function tbWhoFilter(btn) {
  if (document.querySelector(".tb-whof")) { document.querySelector(".tb-whof").remove(); return; }
  document.querySelectorAll(".tb-pop").forEach((x) => x.remove());
  const ws = [...new Set([...(TB.who || []), ...TB.items.map((t) => tbName(t.assignee)).filter(Boolean)])]; if (TB.items.some((t) => !t.assignee)) ws.push("（未設定）");
  const pop = document.createElement("div"); pop.className = "tb-whof"; const r = btn.getBoundingClientRect(); pop.style.left = `${r.left}px`; pop.style.top = `${r.bottom + 6}px`;
  const draw = () => { pop.innerHTML = ws.map((w) => `<label><input type="checkbox" value="${esc(w)}" ${TB.whoF.has(w) ? "checked" : ""} />${esc(w)}<span class="tb-sub" style="margin-left:auto">${TB.items.filter((t) => (tbName(t.assignee) || "（未設定）") === w && (TB.done || t.status !== "完了")).length}</span></label>`).join("") + `<div class="ft"><button type="button" data-all>すべて外す</button><button type="button" data-close>閉じる</button></div>`;
    pop.querySelectorAll("input").forEach((c) => c.addEventListener("change", () => { c.checked ? TB.whoF.add(c.value) : TB.whoF.delete(c.value); try { localStorage.setItem("tbWhoF", JSON.stringify([...TB.whoF])); } catch {} tbWhoLabel(); tbRender(); }));
    pop.querySelector("[data-all]").addEventListener("click", () => { TB.whoF.clear(); try { localStorage.setItem("tbWhoF", "[]"); } catch {} tbWhoLabel(); tbRender(); draw(); });
    pop.querySelector("[data-close]").addEventListener("click", () => pop.remove()); };
  pop.addEventListener("click", (e) => e.stopPropagation()); draw(); document.body.appendChild(pop);
}
function tbWhoEditor(btn) {
  document.querySelectorAll(".tb-pop").forEach((x) => x.remove());
  const pop = document.createElement("div"); pop.className = "tb-pop tb-whopop"; const r = btn.getBoundingClientRect();
  pop.style.cssText = `position:fixed;top:${r.bottom + 6}px;left:${Math.max(8, r.left - 120)}px;`;
  let list = [...(TB.who || [])];
  const draw = () => { pop.innerHTML = `<b>対応者の名前</b>${list.map((w, i) => `<div class="tb-whorow"><span>${esc(w)}</span><button type="button" data-del="${i}" title="外す">×</button></div>`).join("")}
    <div class="tb-whoadd"><input placeholder="名前を足す（例：山田）" maxlength="30" /><button type="button" data-add>足す</button></div><div class="tb-whomsg"></div>`;
    const inp = pop.querySelector("input"); const add = () => { const v = inp.value.trim(); if (!v || list.includes(v)) return; list.push(v); save(); };
    pop.querySelector("[data-add]").addEventListener("click", (e) => { e.stopPropagation(); add(); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) add(); });
    pop.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (list.length <= 1) return; list.splice(Number(b.dataset.del), 1); save(); }));
    setTimeout(() => inp.focus(), 0); };
  const save = async () => { try { const d = await api("/api/kinxs/prod-who", { method: "PUT", body: JSON.stringify({ list }) }); TB.who = d.list; list = [...d.list]; draw(); tbRender(); document.body.appendChild(pop); } catch (e) { pop.querySelector(".tb-whomsg").textContent = "保存できませんでした：" + e.message; } };
  pop.addEventListener("click", (e) => e.stopPropagation());
  draw(); document.body.appendChild(pop);
}
// 制作タスクの画面を窓の高さにぴったり合わせる（上は止まり、タスクだけが中で送られる）
function tbFit() { const v = $("vTask"); if (!v || v.hidden) return; const top = v.getBoundingClientRect().top + scrollY; let h = Math.max(320, innerHeight - top - 10); v.style.height = h + "px";
  // 下の余白などで、まだ画面全体が送られるなら、その分だけ縮める（画面は止まったまま）
  const over = document.scrollingElement.scrollHeight - innerHeight; if (over > 0) v.style.height = Math.max(320, h - over) + "px"; }
function tbRender() {
  const today = tbToday(); const q = TB.q;
  const list = TB.items.filter((t) => (TB.done || t.status !== "完了") && (!TB.ball || tbBall(t.status) === TB.ball) && (!TB.kind || t.kind === TB.kind) && (!TB.whoF.size || TB.whoF.has(tbName(t.assignee) || "（未設定）")) && (!q || [t.co_name, t.request, t.next_note, t.scene, t.work_type, t.place_note, String(t.co_no || "")].some((v) => String(v || "").includes(q))));
  if (TB.ball && TB.ball !== "自分たち") list.sort((a, b) => (tbWaitDue(a) || "9999").localeCompare(tbWaitDue(b) || "9999"));   // お客さん・ブレインバースのボールで絞ったときは、待ちの期日の近い順
  $("tbN").textContent = `${list.length}件`;
  { const n0 = document.querySelector("[data-tbprod-n]"); if (n0) n0.textContent = TB.items.filter((t) => t.status !== "完了").length; }
  const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "");
  // 対応者の選択肢は、制作に関わる人の並び（鉛筆で足す・外す）だけ。並びに無い人が入っているものは、その人も出す
  const peopleOpts = (cur) => { const nm = tbName(cur); const l = [...(TB.who || [])]; if (nm && !l.includes(nm)) l.push(nm);
    return `<option value="">—</option>` + l.map((w) => `<option value="${esc(w)}" ${w === nm ? "selected" : ""}>${esc(w)}</option>`).join(""); };
  const G = TB.group;   // 企業ごと（monday のように会社のまとまりで並べる）か、1行ずつの一覧か
  const bubble = (t) => `<button type="button" class="tb-bub ${t.n_updates ? "has" : ""}" data-panel title="更新・ファイル・アクティビティログ"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.5a8 8 0 0 1-11.6 7.1L4 20l1.4-4.2A8 8 0 1 1 20 11.5z"/>${t.n_updates ? "" : '<path d="M12 8.5v6M9 11.5h6"/>'}</svg>${t.n_updates ? `<i>${t.n_updates}</i>` : ""}</button>`;
  const row = (t) => {
    const st = t.status || "対応前"; const sc = (TB_ST.find((x) => x[0] === st) || TB_ST[0])[1]; const ball = tbBall(st);
    const n = t.due ? Math.round((new Date(t.due) - new Date(today)) / 86400000) : null;
    // 期日：完了したものは「完了日」と並べて、間に合ったかを出す（完了は期日と連動）
    const dueNote = st === "完了" ? (t.done_on ? (t.due && t.done_on > t.due ? `<span class="tb-sub" style="color:#E2445C">${md(t.done_on)} 完了（遅れ）</span>` : `<span class="tb-sub" style="color:#00A862">${md(t.done_on)} 完了</span>`) : "") : n == null ? "" : n < 0 ? `<span class="tb-sub" style="color:#E2445C;font-weight:800">${-n}日過ぎ</span>` : n === 0 ? `<span class="tb-sub" style="color:#D97706;font-weight:800">今日</span>` : n <= 3 ? `<span class="tb-sub" style="color:#D97706">あと${n}日</span>` : "";
    // 待ちの期日：いまのステータスのものだけ表に出す（ほかの待ちの期日は、タスクを開いた「詳細」にある）
    const w = TB_WAIT[st]; const wd = w ? t[w[0]] || "" : ""; const wn = wd ? Math.round((new Date(wd) - new Date(today)) / 86400000) : null;
    const waitHtml = w ? `<div class="tb-wd"><b class="tb-st ${w[2]}">${w[1]}</b><input class="ed" type="date" data-f="${w[0]}" value="${esc(wd)}" title="${w[3]}" style="${wn != null && wn < 0 ? "color:#E2445C;font-weight:800" : ""}" />${wn == null ? "" : wn < 0 ? `<span class="tb-sub" style="color:#E2445C;font-weight:800">${-wn}日過ぎ</span>` : wn <= 3 ? `<span class="tb-sub" style="color:#D97706;font-weight:700">${wn ? `あと${wn}日` : "今日"}</span>` : ""}</div>` : "";
    const ballAt = t.ball_at ? md(new Date(new Date(t.ball_at).getTime() + 9 * 3600000).toISOString().slice(0, 10)) : "";
    return `<div class="tb-r ${TB.panel && String(TB.panel.id) === String(t.id) ? "sel" : ""}" data-id="${t.id}">
      ${G ? "" : `<div style="justify-content:center">${t.co_no ? `<span class="tb-no" title="企業番号">${String(t.co_no).padStart(3, "0")}</span>` : '<span class="tb-sub">—</span>'}</div>
      <div class="tb-cocell">${t.co_name ? `<span class="tb-coname" data-coedit title="押すと企業名を直せます">${esc(t.co_name)}</span>` : `<input class="ed" data-f="co_name" list="tbCos" value="" placeholder="企業名" />`}</div>`}
      <div class="tb-ttl" data-panel>${t.src ? `<span class="tb-src" title="${esc(t.src)}${t.src_note ? "：" + esc(t.src_note) : ""}">${esc(String(t.src).replace(/（自動）/, ""))}</span>` : ""}<span class="tb-ttx">${t.request ? esc(t.request) : '<span class="tb-ph">依頼内容を入れる</span>'}</span><button type="button" class="tb-tedit" data-tedit title="依頼内容を直す"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg></button>${tbDetailHint(t)}</div>
      <div class="tb-bubc">${bubble(t)}</div>
      <div style="justify-content:center"><button type="button" class="tb-kind k-${esc(t.kind || "")}" data-kind>${esc(t.kind || "種別")}</button></div>
      <div style="flex-direction:column;align-items:stretch;justify-content:center;padding:2px 6px">${w ? `<span class="tb-wdl">お客さまへ</span>` : ""}<input class="ed" type="date" data-f="due" value="${esc(t.due || "")}" style="${n != null && n < 0 && st !== "完了" ? "color:#E2445C;font-weight:800" : ""}" />${dueNote ? `<div style="padding:0 4px 3px">${dueNote}</div>` : ""}${waitHtml}</div>
      <div class="tb-cs">${t.cs ? `<span class="tb-av">${esc(t.cs.slice(0, 1))}</span><span class="tb-ow">${esc(t.cs)}</span>` : '<span class="tb-sub">—</span>'}</div>
      <div><select class="ed" data-f="assignee">${peopleOpts(t.assignee)}</select></div>
      <div class="stc"><button type="button" class="tb-st ${sc}" data-st>${esc(st)}</button></div>
      <div style="justify-content:center;flex-direction:column;gap:2px"><span class="tb-ball ${ball === "お客さん" ? "them" : ball === "ブレインバース" ? "bv" : "us"}">${ball}</span>${ballAt ? `<span class="tb-sub" title="ボールが移った日">${ballAt}〜</span>` : ""}</div>
      <div><input class="ed" type="date" data-f="requested_on" value="${esc(t.requested_on || "")}" title="依頼日" /></div>
      <div><input class="ed" data-f="next_note" value="${esc(t.next_note || "")}" placeholder="次にやること（ひとこと）" title="${esc(t.next_note || "")}" /></div>
      <div><button type="button" class="tb-del" data-del title="消す"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M10 7V4h4v3"/></svg></button></div>
    </div>`;
  };
  const pen = `<button type="button" class="tb-pen" data-whoedit title="対応者の名前を足す・外す"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg></button>`;
  const hd = `<div class="tb-r hd">${G ? "" : "<div>No.</div><div>企業名</div>"}<div>${G ? "タスク" : "依頼内容"}</div><div></div><div>種別</div><div>期日</div><div>CS担当</div><div>対応者${pen}</div><div>ステータス</div><div>ボール</div><div>依頼日</div><div>次にやること</div><div></div></div>`;
  const plus = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
  const chev = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;
  let html = "";
  if (!list.length) html = `<div class="tb-g" style="--gc:#1d9e75"><div class="tb-t ${G ? "grp" : ""}">${hd}<div class="kx-empty" style="padding:18px">依頼はまだありません。右上の「依頼を足す」から入れてください</div></div></div>`;
  else if (!G) html = `<div class="tb-g" style="--gc:#1d9e75"><div class="tb-t">${hd}${list.map(row).join("")}</div></div>`;
  else {
    // 企業ごと：期日のいちばん近いタスクがある会社から並べる。会社の色は番号で決める（毎回同じ色）
    const gm = new Map(); for (const t of list) { const k = t.co_name || "（企業名なし）"; if (!gm.has(k)) gm.set(k, []); gm.get(k).push(t); }
    const COL = ["#1d9e75", "#579BFC", "#A25DDC", "#FDAB3D", "#E2445C", "#00A7A7", "#7E8FE0", "#D97706", "#4E9A06", "#C2185B"];
    const gs = TB.ball && TB.ball !== "自分たち" ? [...gm.entries()] : [...gm.entries()].sort((a, b) => String(a[1][0].due || "9999") < String(b[1][0].due || "9999") ? -1 : String(a[1][0].due || "9999") > String(b[1][0].due || "9999") ? 1 : a[0].localeCompare(b[0], "ja"));
    html = gs.map(([co, ts]) => {
      const no = ts.find((t) => t.co_no) ? ts.find((t) => t.co_no).co_no : null; const gc = COL[(no || co.length) % COL.length]; const fold = TB.fold.has(co);
      // たたんだときは、ステータスの色の割合を細い帯で見せる（monday のたたんだ見た目）
      const bar = TB_ST.map(([s0, c0]) => { const k = ts.filter((t) => (t.status || "対応前") === s0).length; return k ? `<i class="tb-st ${c0}" style="flex:${k}" title="${esc(s0)} ${k}件"></i>` : ""; }).join("");
      return `<div class="tb-g ${fold ? "fold" : ""}" style="--gc:${gc}" data-co="${esc(co)}">
        <div class="tb-gh" data-fold>${chev}<b>${esc(co)}</b>${no ? `<span class="tb-no">${String(no).padStart(3, "0")}</span>` : ""}<small>${ts.length}個のタスク</small>${fold ? `<span class="tb-gbar">${bar}</span>` : ""}</div>
        <div class="tb-t grp">${hd}${ts.map(row).join("")}${co !== "（企業名なし）" ? `<div class="tb-addin" data-addin>${plus}タスクを足す</div>` : ""}</div></div>`;
    }).join("");
  }
  $("tbBody").innerHTML = html; tbFit();
  const tOf = (el) => TB.items.find((x) => String(x.id) === el.closest("[data-id]").dataset.id);
  // 文字の欄：変えて離れたら（Enter でも）保存
  $("tbBody").querySelectorAll("input.ed:not([type=date])").forEach((inp) => { inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) inp.blur(); }); inp.addEventListener("change", () => tbPatch(tOf(inp), { [inp.dataset.f]: inp.value })); });
  $("tbBody").querySelectorAll("input.ed[type=date], select.ed").forEach((inp) => inp.addEventListener("change", () => tbPatch(tOf(inp), { [inp.dataset.f]: inp.value })));
  $("tbBody").querySelectorAll("[data-whoedit]").forEach((pen0) => pen0.addEventListener("click", (e) => { e.stopPropagation(); tbWhoEditor(pen0); }));
  // 依頼内容をその場で直す（2026-12-17 田中さん「ここの依頼内容も変更できるようにしたい」）：鉛筆を押すか、題名をダブルクリック。Enter で保存・Esc でやめる
  const tEdit = (cell) => { const t = tOf(cell); const tx = cell.querySelector(".tb-ttx"); if (!tx || cell.querySelector("textarea")) return;
    const ta = document.createElement("textarea"); ta.className = "tb-tinp"; ta.value = t.request || ""; ta.rows = 1; tx.replaceWith(ta); cell.querySelector(".tb-tedit")?.remove();
    const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }; fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    let done = false; const fin = (save) => { if (done) return; done = true; if (save && ta.value.trim() !== (t.request || "")) tbPatch(t, { request: ta.value.trim() }); else tbRender(); };
    ta.addEventListener("input", fit); ta.addEventListener("click", (e) => e.stopPropagation());
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && !e.shiftKey) { e.preventDefault(); fin(true); } if (e.key === "Escape") fin(false); });
    ta.addEventListener("blur", () => fin(true)); };
  $("tbBody").querySelectorAll("[data-tedit]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); tEdit(b.closest(".tb-ttl")); }));
  $("tbBody").querySelectorAll(".tb-ttl").forEach((c) => c.addEventListener("dblclick", (e) => { e.stopPropagation(); clearTimeout(c._pt); tEdit(c); }));
  $("tbBody").querySelectorAll("[data-panel]").forEach((el) => el.addEventListener("click", (e) => { if (e.target.closest("input,select,textarea")) return; e.stopPropagation(); const id0 = tOf(el).id; const bub = el.classList.contains("tb-bub"); if (bub) { tbPanelOpen(id0, "upd"); return; } clearTimeout(el._pt); el._pt = setTimeout(() => { if (!el.querySelector("textarea")) tbPanelOpen(id0, null); }, 230); }));
  $("tbBody").querySelectorAll("[data-fold]").forEach((el) => el.addEventListener("click", () => { const co = el.closest("[data-co]").dataset.co; TB.fold.has(co) ? TB.fold.delete(co) : TB.fold.add(co); try { localStorage.setItem("tbFold", JSON.stringify([...TB.fold])); } catch {} tbRender(); }));
  $("tbBody").querySelectorAll("[data-addin]").forEach((el) => el.addEventListener("click", async () => {
    const co = el.closest("[data-co]").dataset.co; const any = TB.items.find((t) => t.co_name === co);
    try { const r = await api("/api/kinxs/prod-tasks", { method: "POST", body: JSON.stringify({ co_name: co, account_id: any && any.account_id, status: "対応前", requested_on: tbToday() }) }); await tbLoad(); tbPanelOpen(r.id, "det"); }
    catch (e) { alert("足せませんでした：" + e.message); }
  }));
  $("tbBody").querySelectorAll("[data-coedit]").forEach((el) => el.addEventListener("click", () => { const t = tOf(el); const box = el.parentElement;
    box.innerHTML = `<input class="ed" data-f="co_name" list="tbCos" value="${esc(t.co_name || "")}" placeholder="企業名" />`; const inp = box.querySelector("input"); inp.focus(); inp.select();
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) inp.blur(); if (e.key === "Escape") tbRender(); });
    inp.addEventListener("blur", () => { if (inp.value.trim() !== (t.co_name || "")) tbPatch(t, { co_name: inp.value }); else tbRender(); }); }));
  $("tbBody").querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => { const t = tOf(b); const nx = ["", ...TB_KINDS, ""][TB_KINDS.indexOf(t.kind) + 2] ?? ""; tbPatch(t, { kind: nx }); }));
  $("tbBody").querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { const t = tOf(b); if (confirm(`「${t.co_name || ""} ${t.request || ""}」を消しますか？`)) tbPatch(t, { deleted: true }); }));
  $("tbBody").querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation(); document.querySelectorAll(".tb-pop").forEach((x) => x.remove());
    const t = tOf(b); tbStatusPop(b, (v) => tbPatch(t, { status: v, ...(v === "ブレインバース待ち" && !t.assignee ? { assignee: TB_BV } : {}) }));
  }));
  if (TB.panel) tbPanelHead();
}
// ステータスを選ぶ小さな窓（表と右の窓で同じもの）
function tbStatusPop(b, onPick) {
  document.querySelectorAll(".tb-pop").forEach((x) => x.remove());
  const pop = document.createElement("div"); pop.className = "tb-pop";
  pop.innerHTML = `<small>自分たちボール</small>` + TB_ST.filter((x) => x[2] === "自分たち").map(([n, c]) => `<button type="button" class="tb-st ${c}" data-set="${n}">${n}${n === "提出中" ? "（社内チェック中）" : ""}</button>`).join("") + `<small>お客さんボール</small>` + TB_ST.filter((x) => x[2] === "お客さん").map(([n, c]) => `<button type="button" class="tb-st ${c}" data-set="${n}">${n}</button>`).join("") + `<small>ブレインバースボール</small>` + TB_ST.filter((x) => x[2] === "ブレインバース").map(([n, c]) => `<button type="button" class="tb-st ${c}" data-set="${n}">${n}</button>`).join("");
  const rc = b.getBoundingClientRect(); pop.style.left = `${Math.max(93, Math.min(innerWidth - 93, rc.left + rc.width / 2))}px`; document.body.appendChild(pop);
  //   いつも下に開いていたので、画面の下のほうの行では選択肢が画面の外に出て押せなかった（2026-12-23 鶴川さん）。下に入らなければ上に、上にも入らなければ画面の中に収める
  const ph = pop.offsetHeight, below = rc.bottom + 4, above = rc.top - 4 - ph;
  pop.style.top = `${below + ph <= innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, innerHeight - 8 - ph)}px`;
  pop.querySelectorAll("[data-set]").forEach((x) => x.addEventListener("click", (ev) => { ev.stopPropagation(); pop.remove(); onPick(x.dataset.set); }));
}

// ===== 右の窓：タスクを開くと「更新／詳細／ファイル／アクティビティログ」（2026-12-17 田中さん：monday のように） =====
function tbPanelOpen(id, tab) {
  TB.panel = { id: String(id), tab: tab || (TB.panel && TB.panel.tab) || "upd", th: null, draft: TB.panel && String(TB.panel.id) === String(id) ? TB.panel.draft : "", files: [] };
  let el = $("tbPanel"); if (!el) { el = document.createElement("aside"); el.id = "tbPanel"; el.className = "tb-panel"; document.body.appendChild(el); }
  el.innerHTML = `<div class="tbp-head"></div><div class="tbp-tabs"></div><div class="tbp-body"><div class="kx-empty">読んでいます…</div></div>`;
  el.classList.add("on"); document.querySelectorAll("#tbBody .tb-r.sel").forEach((r) => r.classList.remove("sel")); document.querySelector(`#tbBody .tb-r[data-id="${id}"]`)?.classList.add("sel");
  tbPanelHead(); tbPanelTabs(); tbPanelLoad();
}
function tbPanelClose() { TB.panel = null; $("tbPanel")?.classList.remove("on"); document.querySelectorAll("#tbBody .tb-r.sel").forEach((r) => r.classList.remove("sel")); }
const tbPT = () => TB.items.find((x) => String(x.id) === String(TB.panel && TB.panel.id));
function tbPanelHead() {
  const el = $("tbPanel"); const t = tbPT(); if (!el || !TB.panel) return; if (!t) { tbPanelClose(); return; }
  const st = t.status || "対応前"; const sc = (TB_ST.find((x) => x[0] === st) || TB_ST[0])[1];
  const h = el.querySelector(".tbp-head"); if (h.contains(document.activeElement)) return;   // 題名を打っている途中は描き直さない
  h.innerHTML = `<button type="button" class="tbp-x" data-close title="閉じる"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    <div class="tbp-ttl"><small>${t.co_no ? `<span class="tb-no">${String(t.co_no).padStart(3, "0")}</span>` : ""}${esc(t.co_name || "企業名なし")}</small><textarea class="tbp-title" rows="1" placeholder="依頼内容（タイトル）">${esc(t.request || "")}</textarea></div>
    <button type="button" class="tb-st ${sc} tbp-st" data-pst>${esc(st)}</button>`;
  const ta = h.querySelector(".tbp-title"); const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }; setTimeout(fit, 0);
  ta.addEventListener("input", fit); ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && !e.shiftKey) { e.preventDefault(); ta.blur(); } });
  ta.addEventListener("blur", () => { if (ta.value.trim() !== (t.request || "")) tbPatch(t, { request: ta.value.trim() }).then(() => TB.panel && TB.panel.tab === "log" && tbPanelLoad()); });
  h.querySelector("[data-close]").addEventListener("click", tbPanelClose);
  h.querySelector("[data-pst]").addEventListener("click", (e) => { e.stopPropagation(); tbStatusPop(e.currentTarget, (v) => tbPatch(t, { status: v }).then(() => TB.panel && TB.panel.tab === "log" && tbPanelLoad())); });
}
function tbPanelTabs() {
  const el = $("tbPanel"); const th = TB.panel.th; const nU = th ? th.updates.length : tbPT()?.n_updates || 0; const nF = th ? th.files.length : tbPT()?.n_files || 0;
  const tabs = [["upd", "更新", nU], ["det", "詳細", 0], ["file", "ファイル", nF], ["log", "アクティビティログ", 0]];
  el.querySelector(".tbp-tabs").innerHTML = tabs.map(([k, n, c]) => `<button type="button" class="${TB.panel.tab === k ? "on" : ""}" data-tab="${k}">${n}${c ? `<i>${c}</i>` : ""}</button>`).join("");
  el.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { TB.panel.tab = b.dataset.tab; tbPanelTabs(); tbPanelBody(); }));
}
async function tbPanelLoad() {
  const id = TB.panel.id;
  try { const th = await api(`/api/kinxs/prod-tasks/${id}/thread`); if (!TB.panel || TB.panel.id !== id) return; TB.panel.th = th; tbPanelTabs(); tbPanelBody(); }
  catch (e) { const b = $("tbPanel")?.querySelector(".tbp-body"); if (b) b.innerHTML = `<div class="kx-empty">読めませんでした：${esc(e.message)}</div>`; }
}
const tbWhen = (d) => { const x = new Date(d); const j = new Date(x.getTime() + 9 * 3600000); const now = Date.now(); const m = Math.round((now - x.getTime()) / 60000);
  return m < 1 ? "いま" : m < 60 ? `${m}分前` : m < 60 * 24 ? `${Math.round(m / 60)}時間前` : `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`; };
const tbAv = (n) => `<span class="tbp-av">${esc(String(n || "?").slice(0, 1))}</span>`;
const tbFileIcon = (f) => /^image\//.test(f.mime || "") ? `<img src="/api/kinxs/prod-files/${f.id}" alt="" loading="lazy" />` : `<span class="tbp-fic">${esc(((String(f.name || "").split(".").pop() || "file").slice(0, 4)).toUpperCase())}</span>`;
const tbSize = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
function tbBodyText(s0, people) {
  // 書き込みの文：@名前 を色付きに、URL はリンクに
  let h = esc(s0 || "").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  for (const p of [...(people || [])].sort((a, b) => b.length - a.length)) h = h.split("@" + esc(p)).join(`<b class="tbp-men">@${esc(p)}</b>`);
  return h.replace(/\n/g, "<br>");
}
function tbPanelBody() {
  const el = $("tbPanel"); if (!el || !TB.panel) return; const b = el.querySelector(".tbp-body"); const t = tbPT(); const th = TB.panel.th;
  if (!t) return; if (!th && TB.panel.tab !== "det") { b.innerHTML = `<div class="kx-empty">読んでいます…</div>`; return; }
  const tab = TB.panel.tab;
  if (tab === "upd") {
    b.innerHTML = `<div class="tbp-comp"><textarea placeholder="更新を書き込み、@ で他のユーザーをメンション" rows="3">${esc(TB.panel.draft || "")}</textarea>
      <div class="tbp-chips"></div>
      <div class="tbp-tool"><button type="button" data-at title="メンション">@</button><label title="ファイルを付ける"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"/></svg><input type="file" multiple hidden /></label><span style="flex:1"></span><button type="button" class="tbp-send" data-send>書き込む</button></div>
      <div class="tbp-mlist" hidden></div></div>
      <div class="tbp-list">${th.updates.length ? th.updates.map((u) => `<div class="tbp-u">${tbAv(u.name)}<div class="tbp-ub"><div class="tbp-uh"><b>${esc(u.name)}</b><span>${tbWhen(u.created_at)}</span>${u.mine ? `<button type="button" data-udel="${u.id}" title="消す">×</button>` : ""}</div>
        ${u.body ? `<div class="tbp-ut">${tbBodyText(u.body, th.people)}</div>` : ""}${u.files.length ? `<div class="tbp-ufs">${u.files.map((f) => `<a class="tbp-f" href="/api/kinxs/prod-files/${f.id}" target="_blank" rel="noopener" title="${esc(f.name)}">${tbFileIcon(f)}<span>${esc(f.name)}</span></a>`).join("")}</div>` : ""}</div></div>`).join("")
        : `<div class="tbp-none"><svg width="64" height="54" viewBox="0 0 64 54" fill="none"><rect x="14" y="2" width="44" height="28" rx="6" fill="#CFEDE2"/><path d="M22 12h14M22 19h22" stroke="#1d9e75" stroke-width="2.4" stroke-linecap="round"/><rect x="4" y="20" width="36" height="28" rx="6" fill="#5DCAA5"/><path d="M11 30h20M11 37h14" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg><b>更新はありません</b><span>進み具合を書き込み、@ でメンバーを呼び、ファイルを付けて進めましょう</span></div>`}</div>`;
    const ta = b.querySelector("textarea"); const ml = b.querySelector(".tbp-mlist"); const chips = b.querySelector(".tbp-chips");
    const drawChips = () => { chips.innerHTML = TB.panel.files.map((f, i) => `<span class="tbp-chip">${esc(f.name)} <small>${tbSize(f.size)}</small><button type="button" data-fx="${i}">×</button></span>`).join("");
      chips.querySelectorAll("[data-fx]").forEach((x) => x.addEventListener("click", () => { TB.panel.files.splice(Number(x.dataset.fx), 1); drawChips(); })); };
    drawChips();
    // @ のあとの文字でメンバーを絞って出す
    const showM = () => { const pos = ta.selectionStart; const m = ta.value.slice(0, pos).match(/@([^\s@]{0,12})$/); if (!m) { ml.hidden = true; return; }
      const c = (th.people || []).filter((p) => p.includes(m[1])).slice(0, 8); if (!c.length) { ml.hidden = true; return; }
      ml.innerHTML = c.map((p) => `<button type="button" data-m="${esc(p)}">${tbAv(p)}${esc(p)}</button>`).join(""); ml.hidden = false;
      ml.querySelectorAll("[data-m]").forEach((x) => x.addEventListener("mousedown", (e) => { e.preventDefault(); const a = ta.value.slice(0, pos).replace(/@([^\s@]{0,12})$/, "@" + x.dataset.m + " "); ta.value = a + ta.value.slice(pos); ta.selectionStart = ta.selectionEnd = a.length; TB.panel.draft = ta.value; ml.hidden = true; ta.focus(); })); };
    ta.addEventListener("input", () => { TB.panel.draft = ta.value; showM(); }); ta.addEventListener("click", showM); ta.addEventListener("blur", () => setTimeout(() => (ml.hidden = true), 150));
    b.querySelector("[data-at]").addEventListener("click", () => { const p = ta.selectionStart; ta.value = ta.value.slice(0, p) + "@" + ta.value.slice(p); ta.selectionStart = ta.selectionEnd = p + 1; ta.focus(); TB.panel.draft = ta.value; showM(); });
    b.querySelector("input[type=file]").addEventListener("change", async (e) => { for (const f of e.target.files) { if (f.size > 15 * 1024 * 1024) { alert(`「${f.name}」は15MBを超えています`); continue; } TB.panel.files.push(f); } e.target.value = ""; drawChips(); });
    const send = async () => {
      const body = ta.value.trim(); if (!body && !TB.panel.files.length) return; const btn = b.querySelector("[data-send]"); btn.disabled = true; btn.textContent = "送っています…";
      try { const files = await Promise.all(TB.panel.files.map((f) => new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok({ name: f.name, mime: f.type || "application/octet-stream", data: String(r.result).split(",")[1] || "" }); r.onerror = ng; r.readAsDataURL(f); })));
        await api(`/api/kinxs/prod-tasks/${TB.panel.id}/updates`, { method: "POST", body: JSON.stringify({ body, files }) });
        TB.panel.draft = ""; TB.panel.files = []; const t0 = tbPT(); if (t0) { t0.n_updates = (t0.n_updates || 0) + 1; t0.n_files = (t0.n_files || 0) + files.length; } tbRender(); await tbPanelLoad(); }
      catch (e) { alert("書き込めませんでした：" + e.message); btn.disabled = false; btn.textContent = "書き込む"; } };
    b.querySelector("[data-send]").addEventListener("click", send);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); });
    b.querySelectorAll("[data-udel]").forEach((x) => x.addEventListener("click", async () => { if (!confirm("この書き込みを消しますか？（付けたファイルも消えます）")) return; try { await api(`/api/kinxs/prod-updates/${x.dataset.udel}`, { method: "DELETE" }); const t0 = tbPT(); if (t0) t0.n_updates = Math.max(0, (t0.n_updates || 1) - 1); tbRender(); tbPanelLoad(); } catch (e) { alert(e.message); } }));
    return;
  }
  if (tab === "det") {
    const peopleOpts = (cur) => { const nm = tbName(cur); const l = [...(TB.who || [])]; if (nm && !l.includes(nm)) l.push(nm); return `<option value="">—</option>` + l.map((w) => `<option value="${esc(w)}" ${w === nm ? "selected" : ""}>${esc(w)}</option>`).join(""); };
    b.innerHTML = `<div class="tbp-det">
      <label class="w"><span>依頼内容</span><textarea class="ed" data-f="request" rows="3">${esc(t.request || "")}</textarea></label>
      <label class="w"><span>企業名</span><input class="ed" data-f="co_name" list="tbCos" value="${esc(t.co_name || "")}" /></label>
      <label><span>種別</span><select class="ed" data-f="kind"><option value="">—</option>${TB_KINDS.map((k) => `<option ${t.kind === k ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label><span>作業</span><select class="ed" data-f="work_type"><option value="">—</option>${TB_WORK.map((w) => `<option ${t.work_type === w ? "selected" : ""}>${w}</option>`).join("")}</select></label>
      <label><span>シーン名</span><input class="ed" data-f="scene" value="${esc(t.scene || "")}" placeholder="例：受付" /></label>
      <label><span>置く場所</span><select class="ed" data-f="place_spec"><option value="">—</option><option value="あり" ${t.place_spec === "あり" ? "selected" : ""}>指定あり</option><option value="なし" ${t.place_spec === "なし" ? "selected" : ""}>指定なし</option></select></label>
      ${t.place_spec === "あり" ? `<label class="w"><span>どの辺</span><input class="ed" data-f="place_note" value="${esc(t.place_note || "")}" placeholder="例：受付の右・壁の上" /></label>` : ""}
      <label class="w"><span>期日（お客さまへ伝えている日）</span><input class="ed" type="date" data-f="due" value="${esc(t.due || "")}" /></label>
      ${Object.values(TB_WAIT).map((x) => `<label><span>${x[3]}</span><input class="ed" type="date" data-f="${x[0]}" value="${esc(t[x[0]] || "")}" /></label>`).join("")}
      <div class="tbp-src"><span>CS担当</span>${esc(t.cs || "—")}</div>
      <label><span>対応者</span><select class="ed" data-f="assignee">${peopleOpts(t.assignee)}</select></label>
      <label><span>依頼日</span><input class="ed" type="date" data-f="requested_on" value="${esc(t.requested_on || "")}" /></label>
      <label class="w"><span>次にやること</span><input class="ed" data-f="next_note" value="${esc(t.next_note || "")}" /></label>
      ${t.src ? `<div class="w tbp-src"><span>出どころ</span>${esc(t.src)}${t.src_note ? `　${esc(t.src_note)}` : ""}</div>` : ""}</div>`;
    b.querySelectorAll(".ed").forEach((inp) => {
      if (inp.tagName === "TEXTAREA") { const fit = () => { inp.style.height = "auto"; inp.style.height = inp.scrollHeight + 2 + "px"; }; setTimeout(fit, 0); inp.addEventListener("input", fit); }
      else if (inp.tagName === "INPUT" && inp.type !== "date") inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) inp.blur(); });
      inp.addEventListener("change", async () => { await tbPatch(t, { [inp.dataset.f]: inp.value }); if (inp.dataset.f === "place_spec" || inp.dataset.f === "co_name") tbPanelBody(); });
    });
    return;
  }
  if (tab === "file") {
    b.innerHTML = `<div class="tbp-fbar"><label class="tb-add"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>ファイルを足す<input type="file" multiple hidden /></label><span class="tb-sub">1つ15MBまで</span></div>
      ${th.files.length ? `<div class="tbp-fgrid">${th.files.map((f) => `<div class="tbp-fc"><a href="/api/kinxs/prod-files/${f.id}" target="_blank" rel="noopener" class="tbp-fth">${tbFileIcon(f)}</a><div class="tbp-fn" title="${esc(f.name)}">${esc(f.name)}</div><div class="tb-sub">${esc(f.name_by)}・${tbWhen(f.created_at)}・${tbSize(f.size || 0)}</div>
        <div class="tbp-fa"><a href="/api/kinxs/prod-files/${f.id}?dl=1">落とす</a>${String(f.by_user || "").toLowerCase() === String((window.__kxMeEmail || "")).toLowerCase() ? "" : ""}<button type="button" data-fdel="${f.id}">消す</button></div></div>`).join("")}</div>`
        : `<div class="tbp-none"><b>ファイルはまだありません</b><span>画像・動画・資料を付けておくと、あとで探さずにすみます</span></div>`}`;
    b.querySelector("input[type=file]").addEventListener("change", async (e) => {
      const fs = [...e.target.files].filter((f) => f.size <= 15 * 1024 * 1024); if (fs.length < e.target.files.length) alert("15MBを超えるファイルは外しました"); if (!fs.length) return;
      try { const files = await Promise.all(fs.map((f) => new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok({ name: f.name, mime: f.type || "application/octet-stream", data: String(r.result).split(",")[1] || "" }); r.onerror = ng; r.readAsDataURL(f); })));
        await api(`/api/kinxs/prod-tasks/${TB.panel.id}/updates`, { method: "POST", body: JSON.stringify({ body: "", files }) }); const t0 = tbPT(); if (t0) { t0.n_files = (t0.n_files || 0) + files.length; t0.n_updates = (t0.n_updates || 0) + 1; } tbRender(); tbPanelLoad(); }
      catch (er) { alert("付けられませんでした：" + er.message); } });
    b.querySelectorAll("[data-fdel]").forEach((x) => x.addEventListener("click", async () => { if (!confirm("このファイルを消しますか？")) return; try { await api(`/api/kinxs/prod-files/${x.dataset.fdel}`, { method: "DELETE" }); const t0 = tbPT(); if (t0) t0.n_files = Math.max(0, (t0.n_files || 1) - 1); tbPanelLoad(); } catch (e) { alert(e.message); } }));
    return;
  }
  // アクティビティログ
  b.innerHTML = th.log.length ? `<div class="tbp-log">${th.log.map((l) => `<div class="tbp-l"><span class="tbp-lw">${tbWhen(l.created_at)}</span>${tbAv(l.name)}<b>${esc(l.name)}</b><span class="tbp-lf">${esc(l.field)}</span>${l.field === "作成" ? `<span class="tbp-lv">${esc(l.new_val || "")}</span>` : `<span class="tbp-lv old">${esc(l.old_val || "—")}</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#9AABA3" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg><span class="tbp-lv">${esc(l.new_val || "—")}</span>`}</div>`).join("")}</div>`
    : `<div class="tbp-none"><b>まだ動きはありません</b><span>ステータス・期日・対応者などを変えると、ここに残ります</span></div>`;
}
async function tbPatch(t, patch) {
  if (!t) return;
  if (patch.co_name !== undefined) { const co = ((typeof lsData !== "undefined" && lsData && lsData.items) || []).find((x) => (x.name || x.company) === patch.co_name); if (co) patch.account_id = co.id; }
  try {
    await api(`/api/kinxs/prod-tasks/${t.id}`, { method: "PUT", body: JSON.stringify(patch) });
    if (typeof kxDoneToast === "function") kxDoneToast(patch.deleted ? "消しました" : patch.status ? `「${patch.status}」にしました` : "保存しました");
    await tbLoad();
  } catch (e) { alert("保存できませんでした：" + e.message); tbLoad(); }
}
