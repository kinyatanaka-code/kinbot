// calls.js — kincall（架電ツール）
//
// リストを表で見て、そこから電話をかけ、結果を記録します。
// 「履歴」を押すと過去のやり取り、「記録」を押すと結果を入れる窓が開きます。
// 記録した内容は、Salesforceの活動履歴としても残ります。
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let listId = 0;
// 選んでいたリストを覚えておき、画面を切り替えてもリロードしても同じリストに戻す
function savedListId() {
  try { return localStorage.getItem("kincall_list") || ""; } catch { return ""; }
}
function rememberListId(v) {
  try { if (v || v === 0) localStorage.setItem("kincall_list", String(v)); } catch {}
}
let rows = [];
let _todayPlan = null;   // 今日かけるリードの内訳
// 今日かけるリードに、あとからリストを足す（その日だけ）。member を省くと自分
async function openTodayAdd(member, memberName, onDone) {
  let lists = [], cur = [];
  try {
    const da = await fetch(`/api/calls/today-add${member ? "?member=" + encodeURIComponent(member) : ""}`).then((r) => r.json());
    const me = String(member || (da && da.member) || "").toLowerCase();
    // その人のリスト（残りの件数つき、非表示のものも）
    const dl = await fetch(`/api/calls/lists?member=${encodeURIComponent(me)}`).then((r) => r.json());
    lists = ((dl && dl.items) || []).filter((l) => !l.closed && /^\d+$/.test(String(l.id)) && !/【\s*ナーチャリング\s*】/.test(String(l.name || "")))
      .sort((a, b) => Number(b.残り || 0) - Number(a.残り || 0));
    cur = ((da && da.lists) || []).map(String);
  } catch {}
  const m = openModal(`今日かけるリードにリストを足す${memberName ? `（${memberName}）` : ""}`, `
    <div class="note" style="margin-bottom:6px">選んだリストのかけられるリードを、今日の組み立て（150件前後）とは別に全部足します。今日だけの設定で、明日には元に戻ります。</div>
    <div class="kc-flt-list">${lists.length ? lists.map((l) => `<label class="kc-flt-row"><input type="checkbox" value="${l.id}"${cur.includes(String(l.id)) ? " checked" : ""} /><span>${esc(l.name)}${l.hidden ? ' <span style="color:#8a938c">（非表示）</span>' : ""}</span><span class="kc-flt-n">残り ${Number(l.残り || 0).toLocaleString()}</span></label>`).join("") : '<div class="note">足せるリストがありません。</div>'}</div>
    <div class="kc-modal-foot"><button type="button" class="btn" id="taOk">今日かけるリードに足す</button><button type="button" class="btn ghost" id="taClear">足したリストを外す</button></div>`);
  const save = async (ids) => {
    try {
      const r = await fetch("/api/calls/today-add", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ member: member || "", lists: ids }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "保存できませんでした");
      m.close(); if (onDone) onDone();
    } catch (e) { alert(e.message); }
  };
  m.el.querySelector("#taOk").addEventListener("click", () => save([...m.el.querySelectorAll(".kc-flt-list input:checked")].map((c) => c.value)));
  m.el.querySelector("#taClear").addEventListener("click", () => save([]));
}
// 想定アポ率（リスト管理と同じ /api/calls/apo-rates）を一度だけ取って使い回す
let _kcRatesP = null;
function kcGetRates() { if (!_kcRatesP) _kcRatesP = fetch("/api/calls/apo-rates?months=3").then((r) => r.json()).catch(() => null); return _kcRatesP; }
// リードの集まりの想定アポ率と想定アポ数：ナーチャリングはその人のナーチャリングの想定、それ以外はリストの想定
function leadsExpected(items, rates, member) {
  if (!rates || !rates.expected) return null;
  const allR = rates.all && rates.all.calls ? rates.all.apos / rates.all.calls : 0;
  const en = rates.expectedNurture || {};
  const nurR = (en.byCaller && en.byCaller[String(member || "").toLowerCase()]) ? en.byCaller[String(member || "").toLowerCase()].rate : (en.rate ?? allR);
  let sum = 0, n = 0;
  for (const x of items || []) {
    const isN = /ジャッジ|営業フォロー/.test(`${x["ステージ"] || ""} ${x["最終ステータス"] || ""}`);
    const e = rates.expected[String(x.listId || x._listId || "")];
    sum += isN ? nurR : (e ? e.rate : allR); n++;
  }
  return n ? { rate: sum / n, apos: sum, n } : null;
}
let kinds = [];

function say(id, t, ms) {
  const e = $(id);
  if (!e) return;
  e.textContent = t || "";
  if (ms) setTimeout(() => { if (e.textContent === t) e.textContent = ""; }, ms);
}

// 電話番号から、かけるときの数字だけを取り出す（全角も直す）
function telOf(v) {
  return String(v || "").normalize("NFKC").replace(/[^0-9+]/g, "");
}
// 電話リンクのhref。Zoom Phone連携がONならZoomで発信、そうでなければ端末の電話アプリ。
let _zoomCall = false;   // /api/zoom-phone/status で更新
let _zoomOn = false;     // Zoom Phoneにつながっている（録音の要約を説明欄に入れる）
let _zoomEmbed = false;  // kincallの中にZoom電話（Smart Embed）を埋め込む（切る・ミュートもkincallで）
function callHref(v) {
  const num = telOf(v);
  return _zoomCall ? `zoomphonecall://${num}` : `tel:${num}`;
}
(async () => {
  try {
    const z = await (await fetch("/api/zoom-phone/status")).json();
    _zoomOn = !!(z && z.設定済み && z.接続); _zoomCall = _zoomOn && z.clickToCall !== false;
    // kincallの中のZoom電話（埋め込み）は使わない（2026-11-07 田中さん「さっきのzoom電話消して」）。電話番号を押すとZoomアプリでかける
    _zoomEmbed = false;
    if (_zoomEmbed && typeof zpPanel === "function") zpPanel(false);   // 先に読み込んでおく（サインイン・着信のため）
  } catch {}
})();

// 日本時間で「8/12 14:30」の形にする
function when(v) {
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  const j = new Date(d.getTime() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${p(j.getUTCHours())}:${p(j.getUTCMinutes())}`;
}

// リスト選択のピル（隠しselectの鏡写し。クリックでselectを切り替える）
let _clCounts = {};   // value(リストid / "all") -> 残り件数
// リストのピルの並び順（この端末に保存。ドラッグで入れ替え）
function clPillOrder() { try { const a = JSON.parse(localStorage.getItem("kcPillOrder") || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } }
// ★を付けたリスト（その人のこのブラウザで覚える）
function clPins() { try { return new Set(JSON.parse(localStorage.getItem("kcPins") || "[]").map(String)); } catch { return new Set(); } }
function clSavePins(set) { try { localStorage.setItem("kcPins", JSON.stringify([...set])); } catch {} }
function clSortOptions(opts) {
  const order = clPillOrder();
  if (!order.length) return opts;
  const pos = new Map(order.map((v, i) => [v, i]));
  // 保存した順を優先。新しいリストは元の並びのまま後ろへ
  return opts.map((o, i) => ({ o, i })).sort((a, b) => {
    const pa = pos.has(a.o.value) ? pos.get(a.o.value) : 1e6 + a.i, pb = pos.has(b.o.value) ? pos.get(b.o.value) : 1e6 + b.i;
    return pa - pb;
  }).map((x) => x.o);
}
// かける画面のリストの選び方：上に大きな分け方（今日かける・ナーチャリング・新規リスト・過去リスト・その他）、
// 新規・過去・その他を選んだときだけ、その下に小さなタブでリストを並べる（上を広く使わないよう、1行ずつにぎゅっと）
let _clFrames = {};   // リストID → new / past / other
let _clKinds = {};    // リストID → リストの種類（新卒リスト・過去失注リストなど。管理画面のリスト別と同じ分け方）
let _clOwnNew = new Set();   // 自分で作った自分だけのリスト（グループなし・配った分ではない。例：江田のリスト）。新規リストのタブに1つのリストとして出す（2026-12-01 田中さん「江田のリストだけ江田が見れるように 新規リストとして」）
//   タブは「全てのリード・今日かける・新規リスト・過去失注リスト」の4つ（2026-11-29 田中さん「これで表示させて欲しい」）
//   新規リスト／過去失注リストは、管理画面のリスト別と同じ種類で分ける（過去失注リスト＝過去失注、それ以外＝新規）
const CL_CATS = [
  { key: "all", label: "全てのリード" },
  { key: "today", label: "今日かける" },
  { key: "new", label: "新規リスト" },
  { key: "past", label: "過去失注リスト" },
];
function clCatOf(v) {
  if (v === "all") return "all";
  if (v === "today") return "today";
  if (["box", "nurture"].includes(v)) return "hide";
  if (["crosslost-now", "archive", "recycle"].includes(v)) return "past";
  //   新規・過去失注のタブの中は、リスト管理のリスト別と同じ種類（mk:種類）でまとめて出す。ひとつひとつのリストはタブに出さない（2026-11-29 田中さん）
  if (/^mk:/.test(String(v))) return String(v).slice(3).split("|")[0] === "過去失注リスト" ? "past" : "new";
  if (_clOwnNew.has(String(v))) return "new";
  return "hide";
}
function clCatLast(cat, v) {
  try {
    const m = JSON.parse(localStorage.getItem("kcCatLast") || "{}");
    if (v === undefined) return m[cat] || "";
    m[cat] = v; localStorage.setItem("kcCatLast", JSON.stringify(m));
  } catch {}
  return "";
}
const _kcGate = { calls: 0, need: 80, bypass: false, ready: false };
const kcGateLocked = (cat) => _kcGate.ready && !_kcGate.bypass && _kcGate.need > 0 && _kcGate.calls < _kcGate.need && !["today", "box"].includes(cat);
function renderClPills() {
  const sel = $("clList"), box = $("clPills"); if (!sel || !box) return;
  // まだ80コールに届いていないのに、ほかのリストを開いていたら「今日かける」に戻す
  if (kcGateLocked(clCatOf(String(sel.value || ""))) && [...sel.options].some((o) => o.value === "today")) { sel.value = "today"; sel.dispatchEvent(new Event("change")); }
  const cur = String(sel.value || "");
  const curCat = clCatOf(cur);
  const opts = clSortOptions([...sel.options]);
  //   「mk:種類|取り込んだリスト」は、種類を選んだときだけ、その下の段に出す
  const isBase = (v) => /^mk:[^|]*\|/.test(String(v));
  const inCat = (cat) => opts.filter((o) => clCatOf(o.value) === cat && !isBase(o.value));
  const curTop = isBase(cur) ? cur.split("|")[0] : cur;
  const short = (v, t) => v === "all" ? "全てのリード" : String(t);
  const cnt = (v) => { const n = _clCounts[v]; return n != null ? `<span class="cl-ccnt">${Number(n).toLocaleString()}</span>` : ""; };
  const cats = CL_CATS.filter((c) => c.key === "today" || c.key === "all" || inCat(c.key).length);
  const catHtml = cats.map((c) => {
    const lists = inCat(c.key);
    const single = c.key === "today" || c.key === "all";
    const badge = single ? cnt(c.key) : `<span class="cl-ccnt">${lists.length}</span>`;
    if (kcGateLocked(c.key)) return `<button type="button" class="cl-cat locked" data-cat-locked="${c.key}" title="今日 ${_kcGate.need}コールかけると開きます">🔒 ${esc(c.label)}<span class="cl-ccnt">あと${_kcGate.need - _kcGate.calls}</span></button>`;
    return `<button type="button" class="cl-cat${c.key === curCat ? " active" : ""}" data-cat="${c.key}">${esc(c.label)}${badge}</button>`;
  }).join("");
  const showSubs = !["today", "all", "hide"].includes(curCat);
  const all = showSubs ? inCat(curCat) : [];
  // ★を付けたリストを先頭に。残りが0件のリスト（かけ終わったリスト）は「終わったリスト」にしまう（開いているリストは出したまま）
  const pins = clPins();
  const isDoneList = (o) => o.value !== cur && o.value !== "all" && /^\d+$/.test(o.value) && _clCounts[o.value] === 0;
  const live = all.filter((o) => !isDoneList(o));
  const done = all.filter(isDoneList);
  const subs = [...live.filter((o) => pins.has(o.value)), ...live.filter((o) => !pins.has(o.value))];
  const pill = (o, extra = "") => {
    const pinned = pins.has(o.value), active = o.value === curTop;
    return `<button type="button" class="cl-pill cl-sub${active ? " active" : ""}${pinned ? " pinned" : ""}${extra}" draggable="true" data-v="${esc(o.value)}" title="${esc(o.textContent)}（ドラッグで並び順を変えられます）">${pinned ? '<span class="cl-star on">★</span>' : ""}${esc(short(o.value, o.textContent))}${_clCounts[o.value] != null ? `<span class="cl-pcnt">${Number(_clCounts[o.value]).toLocaleString()}</span>` : ""}${active && o.value !== "all" ? `<span class="cl-pin" data-pin="${esc(o.value)}" title="${pinned ? "★を外す" : "★を付けて、いつも先頭に出す"}">${pinned ? "★" : "☆"}</span>` : ""}</button>`;
  };
  const openDone = !!box._showDone;
  const subHtml = subs.map((o) => pill(o)).join("")
    + (done.length ? `<button type="button" class="cl-done-toggle" data-done-toggle>${openDone ? "終わったリストをしまう" : `終わったリスト（${done.length}）`}</button>` : "")
    + (openDone ? done.map((o) => pill(o, " done")).join("") : "");
  const bases = showSubs && /^mk:/.test(curTop) ? [...sel.options].filter((o) => o.value.startsWith(curTop + "|")) : [];
  const basePill = (v, t, n) => `<button type="button" class="cl-basepill${v === cur ? " active" : ""}" data-base="${esc(v)}" title="${esc(t)}">${esc(t)}${n != null ? `<span class="cl-pcnt">${Number(n).toLocaleString()}</span>` : ""}</button>`;
  const baseHtml = bases.length ? `<div class="cl-bases">${basePill(curTop, "すべて", _clCounts[curTop])}${bases.map((o) => basePill(o.value, o.textContent, _clCounts[o.value])).join("")}</div>` : "";
  box.innerHTML = `<div class="cl-cats">${catHtml}</div>${showSubs && all.length ? `<div class="cl-subs">${subHtml}</div>` : ""}${baseHtml}`;
  const subBox = box.querySelector(".cl-subs");
  if (subBox) {
    clWirePillDrag(subBox);
    const a = subBox.querySelector(".cl-sub.active"); if (a) a.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
function clWirePillDrag(box) {
  if (box._dragWired) return; box._dragWired = true;
  let dragEl = null, moved = false;
  box.addEventListener("dragstart", (e) => { dragEl = e.target.closest(".cl-pill"); moved = false; if (dragEl) { dragEl.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", dragEl.dataset.v); } catch {} } });
  box.addEventListener("dragover", (e) => {
    if (!dragEl) return; e.preventDefault();
    const over = e.target.closest(".cl-pill"); if (!over || over === dragEl) return;
    const r = over.getBoundingClientRect();
    box.insertBefore(dragEl, (e.clientX - r.left) > r.width / 2 ? over.nextSibling : over); moved = true;
  });
  box.addEventListener("dragend", () => {
    if (dragEl) dragEl.classList.remove("dragging");
    if (moved) { try { localStorage.setItem("kcPillOrder", JSON.stringify([...box.querySelectorAll(".cl-pill")].map((b) => b.dataset.v))); } catch {} }
    dragEl = null;
  });
}
// ───────── リストを選ぶ ─────────
async function loadLists() {
  try {
    const d = await (await fetch("/api/calls/lists")).json();
    const items = d.items || [];
    const sel = $("clList");
    const keep = sel.value || savedListId();   // リロード時は、前回選んでいたリストに戻す
    const allOpt = `<option value="all">☆ 全てのリード（自分の全リストをまとめて）</option>` +
      `<option value="today">今日かけるリード（表示中のリストの残り＋ナーチャリングをまとめて）</option>`;
    // 過去リスト・アーカイブ・リサイクルのまとめは田中欽也だけに出す（ほかの人はナーチャリングのまとめだけ）
    const tanaka = await kcIsTanaka();
    const nurOpt = `<option value="nurture">ナーチャリング（まとめ）</option>`;   // 全てのリードの隣
    const specialOpt = tanaka ? `<option value="crosslost-now">過去リスト（今月かける）</option><option value="archive">アーカイブ（まとめ）</option><option value="recycle">リサイクル（まとめ）</option>` : "";
    let myKinds = {}, myBases = {}; try { const mk = (await (await fetch("/api/calls/my-kinds")).json()) || {}; myKinds = mk.kinds || {}; myBases = mk.bases || {}; } catch {}
    const kindOrder = NM_LIST_KINDS.map((x) => x[0]);
    const kindKeys = Object.keys(myKinds).sort((a, b) => (kindOrder.indexOf(a) + 1 || 99) - (kindOrder.indexOf(b) + 1 || 99));
    const kindOpt = kindKeys.map((k) => `<option value="mk:${esc(k)}">${esc(k)}</option>` + (myBases[k] || []).map((b) => `<option value="mk:${esc(k)}|${esc(b.name)}">${esc(b.name)}</option>`).join("")).join("");
    let boxN = 0; try { boxN = ((await (await fetch("/api/calls/box/mine")).json()) || {}).n || 0; } catch {}
    const boxOpt = boxN ? `<option value="box">今日の箱（リーダーが配った今日のリスト）</option>` : "";
    sel.innerHTML = boxOpt + allOpt + nurOpt + kindOpt + (items.length
      ? items.filter((x) => { const n = String(x.name || "").trim(); return n !== "アーカイブ" && n !== "リサイクル" && !n.startsWith("【ナーチャリング】") && !x.hidden; })
          .map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")
      : "") + specialOpt;
    if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
    //   自分だけのリストかどうかを先に決める（ほかの人のリストは /api/calls/lists に来ないので、見えるのは作った本人だけ）
    { const me = String(d.member || "").toLowerCase(); _clOwnNew = new Set(items.filter((x) => { const n = String(x.name || "").trim(); return !x.group_id && !x.hidden && !x.closed && me && String(x.作った人 || "").toLowerCase() === me && !/ - /.test(n) && !["アーカイブ", "リサイクル"].includes(n) && !n.startsWith("【ナーチャリング】"); }).map((x) => String(x.id))); }
    if (/^\d+$/.test(String(sel.value || "")) && !_clOwnNew.has(String(sel.value)) && [...sel.options].some((o) => o.value === "today")) sel.value = "today";   // ひとつひとつのリストはタブに出さないので、前に開いていたら「今日かける」へ
    _clCounts = { all: items.reduce((s, x) => s + Number(x.残り || 0), 0) };
    _clCounts.box = boxN;
    //   今日の箱はタブに出さないので、最初に開くのもやめた（2026-11-29）
    _clCounts.today = items.filter((x) => !x.hidden).reduce((s, x) => s + Number(x.残り || 0), 0);
    // 今日かけるリードの数字は「かける先」の数にしたいので、裏で取って数え直す
    (async () => {
      try {
        const d0 = await (await fetch("/api/calls/targets?list=today")).json();
        if (d0 && Array.isArray(d0.items)) { _clCounts.today = d0.items.filter((x) => !isDone(x)).length; renderClPills(); }
      } catch {}
    })();
    (async () => {
      try {
        const d1 = await (await fetch("/api/calls/targets?list=nurture")).json();
        if (d1 && Array.isArray(d1.items)) { _clCounts.nurture = d1.items.filter((x) => !isDone(x)).length; renderClPills(); }
      } catch {}
    })();
    for (const k of kindKeys) { _clCounts["mk:" + k] = myKinds[k]; for (const b of myBases[k] || []) _clCounts[`mk:${k}|${b.name}`] = b.n; }
    for (const x of items) { _clCounts[String(x.id)] = Number(x.残り || 0); _clFrames[String(x.id)] = x.frame || "other"; _clKinds[String(x.id)] = x.list_kind || nmListKind(x.name); }
    renderClPills();
    {
      const v = sel.value;
      listId = ["all", "today", "archive", "recycle", "nurture", "crosslost-now"].includes(v) || /^mk:/.test(v) ? v : (Number(v) || 0);
      rememberListId(v);
      showProgress(items.find((x) => x.id === listId));
      loadTable();
      loadToday();
    }
  } catch (e) { say("clStatus", "読み込めませんでした：" + e.message, 8000); }
}

function showProgress(x) {
  const el = $("clProg");
  if (!el) return;
  // 残りの件数は出さない（リストを選ぶ欄にも出ていて、二重になるため）
  el.innerHTML = "";
}

// ───────── 一覧（SFのリードレポートのような表） ─────────
// 探す欄の言葉をそろえる（サーバーの normCallQuery と同じ：空白・ハイフン類を除き、小文字に）
function kcNormQ(v) {
  return String(v || "").replace(/[\s\u3000\-\uFF0D\u2010\u2011\u2012\u2013\u2014\u2212]/g, "").toLowerCase();
}
let _loadSeq = 0;   // 一覧の読み込みの番号。後から始めた読み込みの結果だけを使う（古い結果で上書きしない）
async function loadTable() {
  const seq = ++_loadSeq;
  const box = $("clTable");
  // ドロップダウンの現在値を優先（「全てのリード」= all を確実に扱う）
  const selV = ($("clList") && $("clList").value) || "";
  if (selV) listId = ["all", "today", "archive", "recycle", "nurture", "crosslost-now"].includes(selV) || /^mk:/.test(selV) ? selV : (Number(selV) || 0);
  if (typeof renderClPills === "function") renderClPills();
  if (!listId) {
    // リストを選んでいなくても、管理者は探す欄から全メンバーのリストを横断して探せる
    const q0 = ($("clFind") && $("clFind").value || "").trim();
    box.innerHTML = '<div class="empty-state">リストを選んでください。</div>' +
      (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2 ? '<div class="kc-allhit" id="kcAllHit"></div>' : "");
    if (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2) findAcrossMembers();
    return;
  }
  if (listId === "all" || listId === "today" || listId === "archive" || listId === "recycle" || listId === "nurture" || listId === "crosslost-now") selectedIds.clear();
  {
    const q0 = ($("clFind") && $("clFind").value || "").trim();
    box.innerHTML = '<div class="empty-state">読み込んでいます…</div>' +
      (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2 ? '<div class="kc-allhit" id="kcAllHit"></div>' : "");
    if (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2) findAcrossMembers();   // 自分のリストの読み込みを待たずに、横断で先に探す
  }
  try {
    const q = $("clFind") && $("clFind").value.trim();
    const who = (callAsMember && listId !== "all" && listId !== "today") ? ((listId === "nurture" || listId === "crosslost-now") ? "&member=" + encodeURIComponent(callAsMember) : "&assignedTo=" + encodeURIComponent(callAsMember)) : "";
    const url = `/api/calls/targets?list=${encodeURIComponent(listId)}${q ? "&q=" + encodeURIComponent(q) : ""}${who}`;
    const d = await (await fetch(url)).json();
    if (seq !== _loadSeq) return;   // 途中で別の読み込み（検索語の変更・リスト切替）が始まった
    if (d.error) throw new Error(d.error);
    kinds = d["結果の種類"] || [];
    rows = d.items || [];
    _todayPlan = d.todayPlan || null;
    _pastLost = !!d.pastLost;   // 過去失注のリスト（DOC過去失注グループ）は見せ方を変える
    _sfDisconnected = !!d["SF未接続"];
    render();
    loadToday();
    if (_sfDisconnected) kcSfRetry(url, seq);
  } catch (e) {
    if (seq !== _loadSeq) return;
    box.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// 絞り込みと並べ替えの状態
let canFindAll = false;              // 全メンバーのリストを横断して探せる人（管理者）
let _isTanaka = false;               // 田中欽也（全てのリードで全メンバー横断・kcAllHitは重複するので出さない）
let _meP = null;   // /api/me を1回だけ取りに行く
function kcIsTanaka() {
  if (!_meP) _meP = fetch("/api/me").then((r) => r.json()).catch(() => null);
  return _meP.then((me) => !!(me && String(me.username || "").toLowerCase() === "kinya.tanaka@neo-career.co.jp"));
}
const filt = { stage: new Set(), status: new Set(), phase: new Set(), hist: "", post: "", hireMin: "", hireMax: "", extra: {}, range: {}, tags: new Set() };   // range: 日付の列の範囲 {列名: {from, to, empty}}
try { const _f = JSON.parse(localStorage.getItem("kcFilt") || "{}");
  if (Array.isArray(_f.stage)) filt.stage = new Set(_f.stage);
  if (Array.isArray(_f.status)) filt.status = new Set(_f.status);
  if (typeof _f.hist === "string") filt.hist = _f.hist;
  if (_f.extra && typeof _f.extra === "object") { filt.extra = {}; for (const k in _f.extra) if (Array.isArray(_f.extra[k]) && _f.extra[k].length) filt.extra[k] = new Set(_f.extra[k]); }
  if (_f.range && typeof _f.range === "object") filt.range = _f.range;
  if (Array.isArray(_f.tags)) filt.tags = new Set(_f.tags);
} catch {}
let hideApo = false;   // アポ獲得済みを隠しているか
let _sfDisconnected = false;   // SFに接続できず履歴件数が数えられなかった
// SF の連携が切れて履歴（SF の架電の件数）が数えられなかったときは、裏で数え直し、数えられたら履歴だけ差し替える
//   （2026-11-24 田中さん「ここからリストの SF 履歴は自動で復旧させてほしい」）。サーバーは切れた連携を飛ばして次の人で数えるので、
//   少し待てば戻ることが多い。30秒・1分・1分半…と間をあけて5回まで。記録の窓を開いている間は表を描き直さず、閉じてから差し替える
let _kcSfRetryT = null;
function kcSfRetry(url, seq, n = 0) {
  clearTimeout(_kcSfRetryT);
  if (n >= 5) return;
  _kcSfRetryT = setTimeout(async () => {
    if (seq !== _loadSeq) return;   // 別のリストに移った
    try {
      const d = await (await fetch(url)).json();
      if (seq !== _loadSeq) return;
      if (d.error || d["SF未接続"]) return kcSfRetry(url, seq, n + 1);
      const m = new Map((d.items || []).map((x) => [String(x.id), x["履歴数"]]));
      for (const r of rows) if (m.has(String(r.id))) r["履歴数"] = m.get(String(r.id));
      _sfDisconnected = false;
      const go = () => {
        if (seq !== _loadSeq) return;
        if (document.querySelector(".kc-modal")) return setTimeout(go, 3000);
        // 描き直しても、見ていた場所（縦・横のスクロール）がずれないように
        const box = $("clTable"); const doc = document.scrollingElement;
        const keep = (els) => els.map((el, i) => [i, el.scrollTop, el.scrollLeft]).filter((x) => x[1] || x[2]);
        const d0 = [doc.scrollTop, doc.scrollLeft], b0 = box ? [box.scrollTop, box.scrollLeft] : null, in0 = box ? keep([...box.querySelectorAll("*")]) : [];
        render();
        doc.scrollTop = d0[0]; doc.scrollLeft = d0[1];
        if (box && b0) { box.scrollTop = b0[0]; box.scrollLeft = b0[1]; const all = [...box.querySelectorAll("*")]; for (const [i, t, l] of in0) if (all[i]) { all[i].scrollTop = t; all[i].scrollLeft = l; } }
      };
      go();
    } catch { kcSfRetry(url, seq, n + 1); }
  }, 30000 * (n + 1));
}
let _reasonChips = null;       // 記録モーダルの理由チップ（サーバから取得）
let sortBy = "", sortDesc = false;   // sortBy：stage/company/person/mail/lastcall/status/hist、追加列は "x:列名"
try { const _s = JSON.parse(localStorage.getItem("kcSort") || "{}"); if (_s && typeof _s.by === "string") { sortBy = _s.by; sortDesc = !!_s.desc; } } catch {}
function saveSort() { try { localStorage.setItem("kcSort", JSON.stringify({ by: sortBy, desc: sortDesc })); } catch {} }
function setSort(by, desc) { sortBy = by || ""; sortDesc = !!desc; saveSort(); }
// 並べ替えに使う値（空欄は null）。数字・日付は数値にそろえて比べる
function sortVal(x, by) {
  let v;
  if (by === "stage") v = x["ステージ"];
  else if (by === "company") v = x["会社名"];
  else if (by === "person") v = x["ふりがな"] || x["担当者"];
  else if (by === "mail") v = x["メール"];
  else if (by === "status") v = x["最終ステータス"];
  else if (by === "phase") v = (KC_PHASES.indexOf(x["最終フェーズ"]) + 1) || 99;
  else if (by === "hist") return Number(x["履歴数"] || 0);
  else if (by === "lastcall") { const t = x["最終日時"] ? new Date(x["最終日時"]).getTime() : NaN; return isNaN(t) ? null : t; }
  else if (by.startsWith("x:")) {
    const k = by.slice(2);
    v = cleanRecruitVal((rowExtra(x) || {})[k]);
    if (!v && (RECRUIT_DATE_KEYS.has(k) || /掲載終了|終了日/.test(k))) v = recruitVal(x, /掲載終了/);
  }
  v = String(v == null ? "" : v).trim();
  if (!v || v === "-" || v === "—") return null;
  const num = v.replace(/[,，\s]/g, "").replace(/(名|人|件|円|万円|%|％)$/, "");
  if (/^-?\d+(\.\d+)?$/.test(num)) return Number(num);
  const d = normDateLoose(v);
  if (d && /\d{1,4}[\/\-年.]\d{1,2}/.test(v)) { const t = new Date(d).getTime(); if (!isNaN(t)) return t; }
  return v;
}
function compareSort(a, b) {
  const A = sortVal(a, sortBy), B = sortVal(b, sortBy);
  if (A === null && B === null) return 0;
  if (A === null) return 1;    // 空欄は昇順・降順どちらでも下に
  if (B === null) return -1;
  const n = (typeof A === "number" && typeof B === "number") ? A - B
    : String(A).localeCompare(String(B), "ja", { numeric: true });
  return sortDesc ? -n : n;
}
// 絞り込みの窓の上に「並べ替え」を出す
function addSortBar(m, by) {
  const body = m && m.el && m.el.querySelector(".kc-modal-body");
  if (!body) return;
  const cur = sortBy === by ? (sortDesc ? "desc" : "asc") : "";
  const bar = document.createElement("div");
  bar.className = "kc-sortbar";
  bar.innerHTML = `<span class="kc-sortbar-l">並べ替え</span>
    <button type="button" class="kc-sortbar-b${cur === "asc" ? " on" : ""}" data-s="asc">昇順</button>
    <button type="button" class="kc-sortbar-b${cur === "desc" ? " on" : ""}" data-s="desc">降順</button>
    ${cur ? '<button type="button" class="kc-sortbar-b kc-sortbar-off" data-s="off">解除</button>' : ""}`;
  body.insertBefore(bar, body.firstChild);
  bar.querySelectorAll("[data-s]").forEach((b) => b.addEventListener("click", () => {
    const s = b.dataset.s;
    if (s === "off") setSort("", false); else setSort(by, s === "desc");
    m.close(); render();
  }));
}

// いま出すぶんを決める
function visibleRows() {
  let list = rows.slice();
  const q = kcNormQ($("clFind") && $("clFind").value);
  if (q) {
    // 探しているときは、見出しの絞り込みに関係なく当てはまるものを全部出す（絞り込みで隠れて「見つからない」にならないように）
    list = list.filter((x) => [x["会社名"], x["担当者"], x["電話番号"], x["メール"]].some((f) => kcNormQ(f).includes(q)));
    return sortRows(list);
  }
  if (filt.tags && filt.tags.size) {
    // 会社名のタグでしぼる：種類ごと（ソース・リスト・状態など）に、選んだどれかに当てはまるもの。種類どうしは「かつ」
    const groups = {};
    for (const t of filt.tags) { const g = t.split("|")[0]; (groups[g] || (groups[g] = new Set())).add(t); }
    list = list.filter((x) => { const ts = new Set(rowTags(x)); return Object.values(groups).every((set) => [...set].some((t) => ts.has(t))); });
  }
  if (filt.stage.size) list = list.filter((x) => filt.stage.has((x["ステージ"] || "").trim()));
  if (filt.status.size) list = list.filter((x) => filt.status.has((x["最終ステータス"] || "").trim()));
  if (filt.phase && filt.phase.size) list = list.filter((x) => filt.phase.has(x["最終フェーズ"] || "（なし）"));
  for (const k in (filt.extra || {})) {
    const set = filt.extra[k];
    if (set && set.size) list = list.filter((x) => set.has(cleanRecruitVal((rowExtra(x) || {})[k])));
  }
  for (const k in (filt.range || {})) {
    const r = filt.range[k]; if (!r) continue;
    list = list.filter((x) => {
      const d = normDateLoose(cleanRecruitVal((rowExtra(x) || {})[k]));
      if (!d) return !!r.empty;
      return (!r.from || d >= r.from) && (!r.to || d <= r.to);
    });
  }
  if (filt.hist === "none") list = list.filter((x) => !x["履歴数"]);
  if (filt.hist === "some") list = list.filter((x) => x["履歴数"] > 0);
  // 掲載状態（掲載中／掲載終了）：求人データの「掲載終了日」を今日と比べる
  if (filt.post) {
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    list = list.filter((x) => {
      const d = normDateLoose(recruitVal(x, /掲載終了/));
      if (!d) return filt.post === "none";   // 日付なし
      return filt.post === "active" ? d >= today : filt.post === "ended" ? d < today : true;
    });
  }
  // 採用人数の範囲
  if (filt.hireMin !== "" || filt.hireMax !== "") {
    const lo = filt.hireMin === "" ? -Infinity : Number(filt.hireMin);
    const hi = filt.hireMax === "" ? Infinity : Number(filt.hireMax);
    list = list.filter((x) => {
      const m = String(recruitVal(x, /採用人数|採用予定人数/)).match(/\d+/);
      if (!m) return false;
      const n = Number(m[0]);
      return n >= lo && n <= hi;
    });
  }
  return sortRows(list);
}
// 直近に商談した・これから商談がある会社のリード（「商談済み」「商談予定」の印）は、かける対象の下にまとめる
const hasMtgTag = (x) => !!(x && x["直近商談"] && x["直近商談"].day);
// 送った資料を最近（30日以内）見ているリード：かける対象のいちばん上に、見た日が新しい順で出す
const VIEW_DAYS = 30;
const viewedAt = (x) => { const v = x && x["資料閲覧"]; if (!v || !v.回数 || !v.最後) return 0; const t = new Date(v.最後).getTime(); return isFinite(t) && Date.now() - t < VIEW_DAYS * 86400000 ? t : 0; };
const isViewed = (x) => !!viewedAt(x) && !isDone(x) && !hasMtgTag(x);
// 架電予定の時刻が来た（過ぎた）リード。いつも、かける対象のいちばん上（資料を見ている会社よりも上）
const dueNow = (x) => { const v = x && x["次回予定"]; if (!v) return 0; const t = new Date(v).getTime(); return !isNaN(t) && t <= Date.now() ? t : 0; };
// 「送った資料を見ている会社」のまとまりに入るリード（時刻の来た予定のリードは、予定のまとまりの方に出す）
const inViewSec = (x) => isViewed(x) && !dueNow(x);
function sortRows(list) {
  if (sortBy) {
    // 見出しで並べ替えを選んだときは、その順を優先する（商談済み・商談予定の印 → かける対象外 の順で下にまとめる）
    list.sort(compareSort);
    const 未済 = list.filter((x) => !isDone(x));
    return [...未済.filter((x) => !hasMtgTag(x)), ...未済.filter(hasMtgTag), ...list.filter(isDone)];
  }
  // 並びの優先度：
  //  1) 架電予定の時刻が来たもの（次回予定 <= 今）を、いちばん上に（予定が早い順）
  //  2) まだかけていない未対応
  //  3) kincallでかけた（記録済み＝最終架電日時がある）ものは、下にまとめる（どこまでかけたか分かるように）
  //  4) アポ獲得済みは、いつも一番下
  const now = Date.now();
  const due = (x) => {
    const v = x["次回予定"]; if (!v) return 0;
    const t = new Date(v).getTime();
    return (!isNaN(t) && t <= now) ? t : 0;
  };
  const かけた = (x) => !!x["最終日時"];
  // 営業時間外は下に沈める（営業中・不明→営業時間外の順）。
  const closedRank = (x) => (bizState(x) === "closed" ? 1 : 0);
  // 済み（対象外）＝アポ獲得・ユーザー・失注。最下部にまとめる（アポ→ユーザー→失注の順）。
  const rank = (x) => isApoDone(x) ? 0 : isUser(x) ? 1 : 2;
  const 済 = list.filter(isDone).sort((a, b) => rank(a) - rank(b));
  const 未済 = list.filter((x) => !isDone(x));
  // ①架電予定の時刻が来た（過ぎた）リード（予定の早い順）→ ②資料を見ているリード（見た日が新しい順）→ ③今までの並び
  //   （2026-10-23：資料を見ているリードを①より上にしていたため、時刻の過ぎた予定が上に来なくなっていた）
  // 今日かけるリードは、どのリスト（MO失注・フロッグ・新規…）かに関係なく、架電予定のあるリードを予定の時刻の早い順にいちばん上へ（2026-11-02）
  const atOf = (x) => { const t = new Date(x["次回予定"] || 0).getTime(); return isNaN(t) ? 0 : t; };
  const 予定来た = listId === "today"
    ? 未済.filter((x) => x["次回予定"] && atOf(x) && !hasMtgTag(x)).sort((a, b) => atOf(a) - atOf(b))
    : 未済.filter((x) => dueNow(x) && !hasMtgTag(x)).sort((a, b) => dueNow(a) - dueNow(b));
  const 見ている = 未済.filter((x) => inViewSec(x) && !予定来た.includes(x)).sort((a, b) => viewedAt(b) - viewedAt(a));
  const ids = new Set([...予定来た, ...見ている].map((x) => x.id));
  const others = list.filter((x) => !ids.has(x.id));
  return [...予定来た, ...見ている, ...sortRowsBase(others)];
}
function sortRowsBase(list) {
  //   同じ段の中では、NEOEN で接点のあるリードを上に（数の多い順は使わず、元の並びは崩さない）（2026-12-06 田中さん）
  const neoFirst = (arr) => [...arr.filter(hasNeoen), ...arr.filter((x) => !hasNeoen(x))];
  return sortRowsBase0(list, neoFirst);
}
function sortRowsBase0(list, nf = (a) => a) {
  const now = Date.now();
  const due = (x) => {
    const v = x["次回予定"]; if (!v) return 0;
    const t = new Date(v).getTime();
    return (!isNaN(t) && t <= now) ? t : 0;
  };
  const かけた = (x) => !!x["最終日時"];
  const closedRank = (x) => (bizState(x) === "closed" ? 1 : 0);
  const rank = (x) => isApoDone(x) ? 0 : isUser(x) ? 1 : 2;
  const 済 = list.filter(isDone).sort((a, b) => rank(a) - rank(b));
  const 未済 = list.filter((x) => !isDone(x));
  if (listId === "today") {
    // 今日かけるリード：架電予定のリード（予定の時刻順）→ アポ率の見込みが高いリード → まだかけていない新規のリード
    const at = (x) => { const t = new Date(x["次回予定"] || 0).getTime(); return isNaN(t) ? 0 : t; };
    const exp = (x) => Number(x["見込み"] || 0);
    const 予定 = 未済.filter((x) => x["次回予定"]).sort((a, b) => at(a) - at(b));
    const ほか = 未済.filter((x) => !x["次回予定"]);
    const 見込み順 = ほか.filter((x) => かけた(x)).sort((a, b) => exp(b) - exp(a) || closedRank(a) - closedRank(b));
    const 新規 = ほか.filter((x) => !かけた(x)).sort((a, b) => exp(b) - exp(a) || closedRank(a) - closedRank(b));
    const 印なし = (arr) => arr.filter((x) => !hasMtgTag(x)), 印あり = [...予定, ...見込み順, ...新規].filter(hasMtgTag);
    return [...印なし(予定), ...nf(印なし(見込み順)), ...nf(印なし(新規)), ...印あり, ...済];
  }
  const 予定来た = 未済.filter((x) => due(x)).sort((a, b) => due(a) - due(b));
  const 残り = 未済.filter((x) => !due(x));
  const まだ = 残り.filter((x) => !かけた(x)).sort((a, b) => closedRank(a) - closedRank(b));
  const かけ済み = 残り.filter((x) => かけた(x))
    .sort((a, b) => closedRank(a) - closedRank(b) || new Date(a["最終日時"]).getTime() - new Date(b["最終日時"]).getTime());
  // 商談済み・商談予定の印があるリードは、かける対象の下（対象外の上）にまとめる
  const 印なし = (arr) => arr.filter((x) => !hasMtgTag(x));
  const 印あり = [...予定来た, ...まだ, ...かけ済み].filter(hasMtgTag);
  return [...印なし(予定来た), ...nf(印なし(まだ)), ...nf(印なし(かけ済み)), ...印あり, ...済];
}

// 最終ステータスの文字列
// 最終フェーズ：これまでの架電のうち、いちばん進んだ結果（担当者接触が先。上ほど進んでいる）（2026-11-02）
const KC_PHASES = ["アポ獲得", "お断り", "営業フォロー", "担当者不在", "コールのみ", "受付ブロック", "問い合わせ", "現アナ"];
function 状況(x) { return String((x && x["最終ステータス"]) || ""); }
// ユーザー（クロス受注＝既存顧客）。かける対象から外す。
function isUser(x) { return /ユーザー/.test(状況(x)); }
// 直近失注（クロス失注）。かける対象から外す。
// 過去失注のリストでは、失注は「かける対象」（対象外にしない）
let _pastLost = false;
// ナーチャリング（まとめ）は、ジャッジ・営業フォローを追うための一覧なので、失注の記録があっても対象外にしない
// 失注で「かける対象外」にするのは、商談の日付（失注日・商談日）があるものだけ（2026-10-31）。
//   ステータスが「失注」でも日付が無いものは、本当に商談して失注したか分からないので、かける対象に残す
function lostHasDate(x) {
  const raw = (x && (x["失注日"] || x["受失注日"] || x["初回商談日"])) || recruitVal(x, /受?失注日/) || recruitVal(x, /初回商談日|商談日/) || "";
  return !!normDateLoose(raw);
}
function isLost(x) { return !_pastLost && !/^nurture/.test(String(listId || "")) && /失注/.test(状況(x)) && lostHasDate(x); }
// 初回商談日（なければ初回アポ設定日）が今日以降か＝これから商談がある
function hasUpcomingMeeting(x) {
  const raw = recruitVal(x, /初回商談日|初回商談予定日/) || recruitVal(x, /初回アポ設定日|初回アポ日/) || (x && (x["初回商談日"] || x["初回アポ設定日"])) || "";
  const d = normDateLoose(raw);
  if (!d) return false;
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  return d >= today;
}
// アポ獲得済みかどうか（最終ステータスに「アポ獲得」が入っているか。ユーザーは除く）
// 過去失注のリストは、初回商談日が今日以降の会社だけを「アポ獲得」とみなす（過去のアポは、かける対象）
function isApoDone(x) { return !isUser(x) && (_pastLost ? hasUpcomingMeeting(x) : /アポ獲得/.test(状況(x))); }
// かける対象から外すもの（アポ獲得済み・ユーザー・失注）。まとめて下に沈める／隠せる。
// 使われていない番号（不通・現アナ・欠番）。かける対象から外して自動でフラグ化する。
function isDeadNumber(x) { return /使われて|使わない|現在使わ|現アナ|欠番|不通|【使われていない番号】/.test(状況(x)); }
function isDone(x) { return isApoDone(x) || isUser(x) || isLost(x) || isDeadNumber(x); }
// 行のバッジ（会社名の右）
// ナーチャリングへ移したリードに「元：どのリストから来たか」を出す
function fromBadge(x) {
  // どこから来たリードか：ソース（色は枠）＋ 入っているリスト（まとめ表示のとき）／元のリスト
  const src = String((x && x["ソース"]) || "").trim();
  const origin = String((x && x["元のリスト"]) || "").trim();
  const ln = String((x && x["リスト名"]) || "").trim();
  const multi = !/^\d+$/.test(String(listId || ""));   // 全てのリード・ナーチャリング（まとめ）など、複数のリストをまとめて見ているとき
  const NEW = ["インターン最新版", "フロッグ", "6月直販コールド", "ベールズ", "エキスポ", "メルマガ", "MO失注", "ディーラー", "LINE", "ホテル", "販売・接客", "不動産"];
  const PAST = ["DOC過去失注", "MO過去失注", "過去失注（〜2026/2）", "クロス失注（2026/3〜）"];
  const fr = NEW.includes(src) ? "new" : PAST.includes(src) ? "past" : "other";
  const parts = [];
  // 送った資料を見ている会社：目のマーク（何回・合計の時間・最後に見た日時）
  const dvw = x && x["資料閲覧"];
  if (dvw && dvw.回数) {
    const lt = dvw.最後 ? new Date(dvw.最後) : null;
    const lastS = lt ? `${lt.getMonth() + 1}/${lt.getDate()} ${lt.getHours()}:${String(lt.getMinutes()).padStart(2, "0")}` : "";
    const min = Math.max(1, Math.round(Number(dvw.秒 || 0) / 60));
    const recent = lt && Date.now() - lt.getTime() < 3 * 86400000;
    parts.push(`<span class="kc-view-badge${recent ? " hot" : ""}" title="送った資料を見ています：${dvw.回数}回・合計${min}分${lastS ? `・最後 ${lastS}` : ""}${(dvw.資料 || []).length ? `\n資料：${dvw.資料.join("、")}` : ""}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>資料を見ています<b>${dvw.回数}回</b>${lastS ? `<em>最後 ${esc(lastS)}</em>` : ""}</span>`);
  }
  // 直近に商談した・これから商談がある会社（同じ会社に重ねて電話しないよう、目立たせる）
  const mtg = x && x["直近商談"];
  if (mtg && mtg.day) parts.push(`<span class="kc-src-tag mtg" title="この会社は${mtg.kind === "これから商談" ? "これから商談があります" : "直近に商談しています"}（${esc(mtg.day)}）。今日かけるリードには入れていません">${mtg.kind === "これから商談" ? "商談予定" : "商談済み"} ${Number(String(mtg.day).slice(5, 7))}/${Number(String(mtg.day).slice(8, 10))}</span>`);
  if (/ジャッジ|営業フォロー/.test(`${(x && x["ステージ"]) || ""} ${(x && x["最終ステータス"]) || ""}`)) parts.push(`<span class="kc-src-tag nur" title="ジャッジ・営業フォローのリード">ナーチャリング</span>`);
  // ほかの人へ回るまでの日数（次にかける日を2日過ぎると、出勤しているほかのインサイドが今日の箱でかける。回る1週間前から出す）（2026-12-10 田中さん）
  const hoLeft = Number(x && x["ほかの人へ"]) || 0;
  if (hoLeft >= 1) parts.push(`<span class="kc-src-tag" style="${hoLeft <= 2 ? "background:#fdf3e2;color:#9a5b00" : "background:#f1efe8;color:#5f5e5a"}" title="次にかける日を2日過ぎてもかけていないと、出勤しているほかのインサイドがその日だけかけます（担当はあなたのまま）"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;margin-right:3px"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>あと${hoLeft}日でほかの人へ</span>`);
  if (x && x["今日の箱"]) parts.push(`<span class="kc-src-tag nur" style="background:#fdf3e2;color:#9a5b00" title="今日だけかけるリード（お休みの人のナーチャリングなど）。担当は元の人のままです">今日だけ</span>`);
  if (src && src !== "要確認") parts.push(`<span class="kc-src-tag ${fr}" title="どこから来たリードか（ソース）">${esc(src)}</span>`);
  const listShown = origin || (multi ? ln : "");
  // リストの移り変わり（どこからどこへ・いつ）。札に乗せると全部出る（2026-11-04）
  const trail = (x && Array.isArray(x["リストの移り変わり"])) ? x["リストの移り変わり"] : [];
  const trailTxt = trail.length ? "\n\nリストの移り変わり：\n" + trail.map((t) => { const d = t.at ? new Date(t.at) : null; const dd = d && !isNaN(d) ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}` : ""; return `${dd}　${t.from || "？"} → ${t.to || "？"}`; }).join("\n") : "";
  // いたリストを順に積み上げて出すだけ（「元：」や「n回移動」は付けない）（2026-11-09 田中さん「MOユーザーとかだと元MOユーザーと勘違いされる」）
  const chain = [];
  const push = (n) => { n = String(n || "").trim(); if (n && chain[chain.length - 1] !== n) chain.push(n); };
  if (trail.length) { push(trail[0].from); trail.forEach((t) => push(t.to)); } else push(listShown);
  if (multi && ln) push(ln);
  if (chain.length) parts.push(`<span class="kc-src-list" title="いたリスト：${esc(chain.join(" → "))}${esc(trailTxt)}">${chain.map((n) => `<i>${esc(n.replace(/^【\s*復活\s*】/, "復活・"))}</i>`).join('<b class="kc-src-sep">›</b>')}</span>`);
  return parts.length ? `<div class="kc-src-line">${parts.join("")}</div>` : "";
}
function tempBadge(x) {
  const t = String((x && x["温度"]) || "").trim().toUpperCase();
  if (!t || !["A", "B", "C"].includes(t)) return "";
  return ` <span class="kc-temp-badge kc-temp-${t}" title="リサイクル復活の温度 ${t}">${t}</span>`;
}
// 担当者不在ランク（A/B/C）のタグ。ステータス/最終結果が担当者不在のときに出す。
// 会社名の下に出している印を、絞り込み用の「種類|値」にする
const TAG_GROUP_LABEL = { 印: "状態", ソース: "ソース", リスト: "リスト", 不在: "担当者不在", 営業: "営業時間", 予定: "架電予定" };
function rowTags(x) {
  const out = [];
  const st = `${(x && x["ステージ"]) || ""} ${(x && x["最終ステータス"]) || ""}`;
  if (/ジャッジ|営業フォロー/.test(st)) out.push("印|ナーチャリング");
  if (isDeadNumber(x)) out.push("印|使われていない番号");
  else if (isUser(x)) out.push("印|ユーザー");
  else if (isLost(x)) out.push("印|失注");
  else if (isApoDone(x)) out.push("印|アポ獲得済み");
  const src = String((x && x["ソース"]) || "").trim(); if (src) out.push("ソース|" + src);
  const ln = String((x && (x["元のリスト"] || x["リスト名"])) || "").trim(); if (ln) out.push("リスト|" + ln);
  if (/【\s*復活\s*】/.test(ln)) out.push("印|復活");
  if (x && x["直近商談"]) out.push("印|直近に商談あり");
  const r = String((x && x["担当者不在ランク"]) || "").trim().toUpperCase();
  if (["A", "B", "C"].includes(r) && /不在/.test(String((x && (x["最終結果"] || x["最終ステータス"])) || ""))) out.push("不在|不在" + r);
  const b = bizState(x); if (b === "open") out.push("営業|営業中"); else if (b === "closed") out.push("営業|営業時間外");
  if (x && x["次回予定"]) out.push(new Date(x["次回予定"]).getTime() <= Date.now() ? "予定|架電予定（時刻が来た）" : "予定|架電予定あり");
  else out.push("予定|架電予定なし");
  return out;
}
function openTagFilter() {
  const count = new Map();
  for (const x of rows) for (const t of rowTags(x)) count.set(t, (count.get(t) || 0) + 1);
  const order = ["印", "ソース", "リスト", "不在", "営業", "予定"];
  const byG = {};
  for (const [t, n] of count) { const [g, v] = t.split("|"); (byG[g] || (byG[g] = [])).push({ t, v, n }); }
  const cur = filt.tags || new Set();
  const inner = `<div class="note" style="margin-bottom:6px">会社名の下に出ている印でしぼります。同じ種類の中は「どれか」、種類どうしは「かつ」です。何も選ばなければすべて出ます。</div>
    <div class="kc-flt-list">` + order.filter((g) => byG[g]).map((g) => `<div class="kc-tagf-g">${esc(TAG_GROUP_LABEL[g] || g)}</div>` +
      byG[g].sort((a, b) => b.n - a.n).map((o) => `<label class="kc-flt-row"><input type="checkbox" value="${esc(o.t)}"${cur.has(o.t) ? " checked" : ""} /><span>${esc(o.v)}</span><span class="kc-flt-n">${o.n}</span></label>`).join("")).join("") +
    `</div><div class="kc-modal-foot"><button type="button" class="btn" id="tgOk">この条件で見る</button><button type="button" class="btn ghost" id="tgClear">しぼり込みを外す</button></div>`;
  const m = openModal("会社名の印でしぼる", inner);
  addSortBar(m, "company");
  m.el.querySelector("#tgOk").addEventListener("click", () => {
    filt.tags = new Set([...m.el.querySelectorAll(".kc-flt-list input:checked")].map((c) => c.value));
    saveFilt(); m.close(); render();
  });
  m.el.querySelector("#tgClear").addEventListener("click", () => { filt.tags = new Set(); saveFilt(); m.close(); render(); });
}
function absentRankBadge(x) {
  const r = String((x && x["担当者不在ランク"]) || "").trim().toUpperCase();
  if (!["A", "B", "C"].includes(r)) return "";
  const st = String((x && (x["最終結果"] || x["最終ステータス"])) || "");
  if (!/不在/.test(st)) return "";
  return ` <span class="kc-absent-badge kc-absent-${r}" title="担当者不在ランク ${r}">不在${r}</span>`;
}
function doneBadge(x) {
  if (isDeadNumber(x)) return ' <span class="kc-dead-badge">使われていない番号</span>';
  if (isUser(x)) return ' <span class="kc-user-badge">ユーザー</span>';
  if (isLost(x)) return ' <span class="kc-lost-badge">失注</span>';
  if (isApoDone(x)) return ' <span class="kc-apo-badge">アポ獲得済み</span>';
  return "";
}
// 営業中/営業時間外（Googleの営業時間から）。会社名の下に小さく出す。
function bizState(x) { return (x && x["営業"] && x["営業"]["状態"]) || ""; }
//   NEOEN で接点のある会社の印（ネオキャリアのだれかが会ったことがある。2026-12-06 田中さん）
const hasNeoen = (x) => !!(x && x.NEOEN && x.NEOEN.total > 0);
function neoenBadge(x) {
  if (!hasNeoen(x)) return "";
  const v = x.NEOEN;
  return ` <span class="kc-neo-badge" title="NEOEN：ネオキャリアで接点 ${esc(v.total)}回${v.last ? `・最後 ${esc(String(v.last).slice(0, 10))}` : ""}${v.rank && v.rank !== "—" ? `・優先度 ${esc(v.rank)}` : ""}">接点${v.rank && v.rank !== "—" ? esc(v.rank) : ""}</span>`;
}
function bizBadge(x) {
  const st = bizState(x);
  const ai = (x && x["営業"] && x["営業"]["出典"]) === "ai";
  const tag = ai ? "<span class=\"kc-biz-ai\">AI</span>" : "";
  const desc = (x && x["営業"] && x["営業"]["説明"]) ? ` title="${esc(x["営業"]["説明"])}${ai ? "（AIがWeb検索で取得）" : ""}"` : (ai ? ' title="AIがWeb検索で取得"' : "");
  if (st === "open") return `<span class="kc-biz kc-biz-open"${desc}>営業中${tag}</span>`;
  if (st === "closed") return `<span class="kc-biz kc-biz-closed"${desc}>営業時間外${tag}</span>`;
  if (st === "unknown") return `<span class="kc-biz kc-biz-unknown">不明</span>`;   // 取得したが営業時間の掲載なし
  return "";   // 未取得は出さない
}

// 次回架電の予定時刻が来ているか（来ていれば表示用の文言）
// 架電予定の日時を変える小窓（タグの下に出す）
function openNextEdit(anchor, id) {
  document.querySelectorAll(".kc-next-pop").forEach((e) => e.remove());
  const row = rows.find((x) => String(x.id) === String(id));
  const cur = row && row["次回予定"] ? new Date(row["次回予定"]) : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const dv = `${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}`;
  const tv = `${pad(cur.getHours())}:${pad(cur.getMinutes())}`;
  const pop = document.createElement("div");
  pop.className = "kc-next-pop";
  pop.innerHTML = `<div class="kc-np-h">架電予定を変更</div>
    <div class="kc-np-row"><input type="date" class="kc-np-d" value="${dv}" /><input type="time" class="kc-np-t" value="${tv}" step="300" /></div>
    <div class="kc-np-quick"><button type="button" data-q="1">明日</button><button type="button" data-q="3">3日後</button><button type="button" data-q="7">1週間後</button></div>
    <div class="kc-np-msg"></div>
    <div class="kc-np-act"><button type="button" class="kc-np-cancel">やめる</button><button type="button" class="kc-np-save">保存</button></div>`;
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  const w = 260;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + "px";
  const top = r.bottom + 6;
  pop.style.top = (top + 190 > window.innerHeight ? Math.max(8, r.top - 196) : top) + "px";
  const d = pop.querySelector(".kc-np-d"), t = pop.querySelector(".kc-np-t"), msg = pop.querySelector(".kc-np-msg");
  const close = () => { pop.remove(); document.removeEventListener("mousedown", outside, true); };
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
  pop.querySelectorAll(".kc-np-quick button").forEach((q) => q.addEventListener("click", () => {
    const n = new Date(); n.setDate(n.getDate() + Number(q.dataset.q));
    d.value = `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
  }));
  pop.querySelector(".kc-np-cancel").addEventListener("click", close);
  pop.querySelector(".kc-np-save").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!d.value) { msg.textContent = "日付を選んでください"; return; }
    btn.disabled = true; msg.textContent = "保存しています…";
    try {
      const res = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/set-next`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: d.value, time: t.value || "09:00" }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "保存できませんでした");
      if (row) row["次回予定"] = j.nextCallAt;
      close();
      render();
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  });
}

function nextDueLabel(x) {
  const v = x && x["次回予定"]; if (!v) return "";
  const t = new Date(v).getTime(); if (isNaN(t)) return "";
  const d = new Date(v);
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return { due: t <= Date.now(), md, hhmm, iso: v };
}

// 絞り込みの窓を出す（チェックで選ぶ）
function openFilter(which, btn) {
  // which が "stage"/"status" 以外なら「追加列（求人データ等）」の絞り込み
  const extraKey = (which !== "stage" && which !== "status") ? which : null;
  const key = extraKey || (which === "stage" ? "ステージ" : "最終ステータス");
  const valOf = extraKey
    ? (x) => cleanRecruitVal((rowExtra(x) || {})[extraKey])
    : (x) => String(x[key] || "").trim();
  if (extraKey && !filt.extra) filt.extra = {};
  const values = [...new Set(rows.map(valOf).filter((v) => v !== ""))].sort();
  const emptyN = rows.filter((x) => !valOf(x)).length;
  // 空欄（-）も選べるように、末尾に「（空欄）」を足す。値は "" を使う。
  const options = emptyN ? [...values, ""] : values;
  const cur = extraKey ? (filt.extra[extraKey] || new Set()) : filt[which];
  // 日付の列（値のほとんどが日付）なら「日付〜日付」の範囲でしぼる
  if (extraKey) {
    const dated = values.filter((v) => normDateLoose(v)).length;
    if (values.length && dated >= Math.max(1, values.length * 0.8)) return openDateRangeFilter(extraKey, valOf, emptyN);
  }
  const inner =
    `<div class="kc-flt-list">` +
    options.map((v) => `<label class="kc-flt-row">
       <input type="checkbox" value="${esc(v)}"${cur.size === 0 || cur.has(v) ? " checked" : ""} />
       <span>${v === "" ? "（空欄・未入力）" : esc(v)}</span>
       <span class="kc-flt-n">${v === "" ? emptyN : rows.filter((x) => valOf(x) === v).length}</span>
     </label>`).join("") + `</div>
     <div class="kc-modal-foot">
       <button type="button" class="btn" id="fltOk">この条件で見る</button>
       <button type="button" class="btn ghost" id="fltNone">すべて外す</button>
       <button type="button" class="btn ghost" id="fltAll">すべて</button>
     </div>`;
  const m = openModal(`${key}でしぼる`, inner);
  addSortBar(m, extraKey ? "x:" + extraKey : which);
  m.el.querySelector("#fltOk").addEventListener("click", () => {
    const picked = [...m.el.querySelectorAll("input:checked")].map((c) => c.value);
    const next = picked.length === options.length ? new Set() : new Set(picked);
    if (extraKey) { if (next.size) filt.extra[extraKey] = next; else delete filt.extra[extraKey]; }
    else filt[which] = next;
    saveFilt(); m.close(); render();
  });
  // すべて外す：チェックを全部はずす（押しただけでは絞り込みは変えず、選び直せる）
  m.el.querySelector("#fltNone").addEventListener("click", () => {
    m.el.querySelectorAll(".kc-flt-list input").forEach((c) => { c.checked = false; });
  });
  m.el.querySelector("#fltAll").addEventListener("click", () => {
    if (extraKey) delete filt.extra[extraKey]; else filt[which] = new Set();
    saveFilt(); m.close(); render();
  });
}

// 日付の列を「日付〜日付」でしぼる窓
function openDateRangeFilter(key, valOf, emptyN) {
  const cur = (filt.range && filt.range[key]) || {};
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = new Date();
  const inner = `
    <div class="kc-dr">
      <div class="kc-dr-row"><input type="date" id="drFrom" value="${esc(cur.from || "")}" /><span>〜</span><input type="date" id="drTo" value="${esc(cur.to || "")}" /></div>
      <div class="kc-dr-quick">
        <button type="button" class="btn ghost" data-q="late">今日まで（期限切れ含む）</button>
        <button type="button" class="btn ghost" data-q="month">今月</button>
        <button type="button" class="btn ghost" data-q="next">翌月末まで</button>
        <button type="button" class="btn ghost" data-q="clear">日付をクリア</button>
      </div>
      <label class="kc-dr-empty"><input type="checkbox" id="drEmpty"${cur.empty ? " checked" : ""} /> 日付が入っていないものも表示（${emptyN}件）</label>
      <div class="kc-dr-n" id="drN"></div>
    </div>
    <div class="kc-modal-foot">
      <button type="button" class="btn" id="drOk">この条件で見る</button>
      <button type="button" class="btn ghost" id="drAll">すべて（しぼらない）</button>
    </div>`;
  const m = openModal(`${key}でしぼる`, inner);
  addSortBar(m, "x:" + key);
  const f = m.el.querySelector("#drFrom"), t = m.el.querySelector("#drTo"), e = m.el.querySelector("#drEmpty");
  const count = () => {
    const a = f.value, b = t.value, em = e.checked;
    const n = rows.filter((x) => { const d = normDateLoose(valOf(x)); if (!d) return em; return (!a || d >= a) && (!b || d <= b); }).length;
    m.el.querySelector("#drN").textContent = `この条件で ${n.toLocaleString()} 件`;
  };
  [f, t, e].forEach((el) => el.addEventListener("input", count));
  m.el.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => {
    const q = b.dataset.q;
    if (q === "late") { f.value = ""; t.value = ymd(now); }
    else if (q === "month") { f.value = ymd(new Date(now.getFullYear(), now.getMonth(), 1)); t.value = ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)); }
    else if (q === "next") { f.value = ""; t.value = ymd(new Date(now.getFullYear(), now.getMonth() + 2, 0)); }
    else { f.value = ""; t.value = ""; }
    count();
  }));
  m.el.querySelector("#drOk").addEventListener("click", () => {
    if (!filt.range) filt.range = {};
    if (!f.value && !t.value && !e.checked) delete filt.range[key];
    else if (!f.value && !t.value && e.checked) filt.range[key] = { from: "", to: "", empty: true };
    else filt.range[key] = { from: f.value, to: t.value, empty: e.checked };
    if (filt.extra) delete filt.extra[key];
    saveFilt(); m.close(); render();
  });
  m.el.querySelector("#drAll").addEventListener("click", () => {
    if (filt.range) delete filt.range[key];
    if (filt.extra) delete filt.extra[key];
    saveFilt(); m.close(); render();
  });
  count();
}

// しぼり込みを、この端末に覚えておく（ページを移動しても戻らないように）
function saveFilt() {
  try {
    localStorage.setItem("kcFilt", JSON.stringify({
      stage: [...filt.stage], status: [...filt.status], hist: filt.hist || "",
      extra: Object.fromEntries(Object.entries(filt.extra || {}).map(([k, v]) => [k, [...v]])),
      range: filt.range || {},
      tags: [...(filt.tags || [])],
    }));
  } catch {}
}

// ===== 追加カラム（読み込んだCSVの列を、そのまま一覧に出す）=====
// x.追加（CSV由来）や x.求人（会社名で紐づけた分）のキーを、そのまま列にする。
// 列の表示・並び順は「列を選ぶ」から自由に変えられる（この端末に保存）。
const RECRUIT_DATE_KEYS = new Set(["掲載終了日", "doda掲載終了日"]);   // 期限が近いと色を変える列
// 「2026/8/2」「2026-08-02」「2026年8月2日」などを YYYY-MM-DD に揃える（読めなければ空）
function normDateLoose(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  // 全角数字・全角記号を半角へ
  s = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
       .replace(/[／－．]/g, (c) => ({ "／": "/", "－": "-", "．": "." }[c]));
  const m = s.match(/(\d{4})\s*[\/\-年.]\s*(\d{1,2})\s*[\/\-月.]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
  // Excelのシリアル値（1900年基準の連番。40000〜60000あたり）
  if (/^\d{5}$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + n * 86400000);
      return d.toISOString().slice(0, 10);
    }
  }
  // 8桁（20260802）
  const m8 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m8) return `${m8[1]}-${m8[2]}-${m8[3]}`;
  return "";
}
// 求人データ（追加/求人）から、列名があいまい一致する最初の値を取る（列名の表記ゆれ・空白に強く）
function recruitVal(x, re) {
  const e = rowExtra(x);
  if (!e) return "";
  for (const k in e) {
    if (re.test(String(k))) {
      const v = cleanRecruitVal(e[k]);
      if (v) return v;
    }
  }
  return "";
}
// 掲載終了日がなぜ読めないかを確かめる（ブラウザのコンソールで kcDiagPost() と打つ）
window.kcDiagPost = function () {
  const x = rows.find((r) => rowExtra(r));
  if (!x) { console.log("[診断] 求人データを持つ行がありません"); return; }
  const e = rowExtra(x);
  const keys = Object.keys(e);
  const hit = keys.filter((k) => /掲載終了/.test(k));
  console.log("[診断] 列名一覧:", keys);
  console.log("[診断] 掲載終了に一致した列名:", hit);
  console.log("[診断] その値:", hit.map((k) => [k, e[k], "→", normDateLoose(cleanRecruitVal(e[k]))]));
  console.log("[診断] recruitVal結果:", recruitVal(x, /掲載終了/), "→", normDateLoose(recruitVal(x, /掲載終了/)));
};
function rowExtra(x) {
  const a = (x && x.追加 && typeof x.追加 === "object") ? x.追加 : null;
  const b = (x && x.求人 && typeof x.求人 === "object") ? x.求人 : null;
  if (a && b) return { ...b, ...a };
  return a || b || null;
}
// リスト内に出てくる追加列の見出しを、出てきた順にすべて集める
function extraKeysOf(list) {
  const keys = [];
  const seen = new Set();
  for (const x of list) {
    const e = rowExtra(x);
    if (!e) continue;
    for (const k of Object.keys(e)) {
      const v = cleanRecruitVal(e[k]);
      if (!v) continue;
      if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
  }
  return keys;
}
// いま出す列（保存された表示・並びを反映。新しく増えた列は末尾に足す）
function extraCols(allKeys) {
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem("kcExtraCols") || "null"); } catch {}
  const order = (cfg && Array.isArray(cfg.order)) ? cfg.order : [];
  const hidden = new Set((cfg && Array.isArray(cfg.hidden)) ? cfg.hidden : []);
  const ordered = [];
  for (const k of order) if (allKeys.includes(k)) ordered.push(k);
  for (const k of allKeys) if (!ordered.includes(k)) ordered.push(k);   // 新しい列は末尾へ
  return ordered.filter((k) => !hidden.has(k));
}
function saveExtraCols(order, hidden) {
  try { localStorage.setItem("kcExtraCols", JSON.stringify({ order, hidden })); } catch {}
}
// 掲載終了日などの「あと何日で切れるか」で色を返す。切れている/近い=赤、まもなく=橙。
function deadlineClass(v) {
  const d = parseDateLoose(v);
  if (!d) return "";
  const days = Math.floor((d.getTime() - Date.now()) / 86400000);
  if (days <= 3) return "kc-rc-red";
  if (days <= 14) return "kc-rc-amber";
  return "";
}
function parseDateLoose(v) {
  const s = String(v || "").trim();
  if (!s) return null;
  const m = s.match(/(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const t = Date.parse(s);
  return isNaN(t) ? null : new Date(t);
}
// 取り込み時に混ざる無効値（列が狭くて「####」表示になったもの、#N/A 等）は空扱いにする。
function cleanRecruitVal(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return "";
  if (/^#+$/.test(s)) return "";                       // ########（列が狭い表示）
  if (/^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NULL!)$/i.test(s)) return "";
  return s;
}

// 掲載（掲載中／掲載終了／日付なし）でしぼる窓（列見出しの▾から）
function openPostFilter(colKey) {
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const stateOf = (x) => {
    const d = normDateLoose(recruitVal(x, /掲載終了/));
    if (!d) return "none";
    return d >= today ? "active" : "ended";
  };
  const n = { active: 0, ended: 0, none: 0 };
  for (const x of rows) n[stateOf(x)]++;
  const opts = [["", "すべて", rows.length], ["active", "掲載中", n.active], ["ended", "掲載終了", n.ended], ["none", "日付なし", n.none]];
  const inner =
    `<div class="kc-flt-list">` +
    opts.map(([v, lb, c]) => `<label class="kc-flt-row">
       <input type="radio" name="pf" value="${v}"${filt.post === v ? " checked" : ""} />
       <span>${lb}</span><span class="kc-flt-n">${c}</span></label>`).join("") +
    `</div><div class="kc-modal-foot"><button type="button" class="btn" id="pfOk">この条件で見る</button></div>`;
  const m = openModal("掲載でしぼる", inner);
  if (colKey) addSortBar(m, "x:" + colKey);
  m.el.querySelector("#pfOk").addEventListener("click", () => {
    const sel = m.el.querySelector('input[name="pf"]:checked');
    filt.post = sel ? sel.value : "";
    m.close(); render();
  });
}
// 採用人数（最小〜最大）でしぼる窓（列見出しの▾から）
function openHireFilter(colKey) {
  const inner =
    `<div style="display:flex;align-items:center;gap:8px;font-size:13px">
      <input type="number" class="kc-input" id="hfMin" min="0" placeholder="最小" value="${esc(filt.hireMin)}" style="width:90px" />
      <span>〜</span>
      <input type="number" class="kc-input" id="hfMax" min="0" placeholder="最大" value="${esc(filt.hireMax)}" style="width:90px" />
      <span>人</span>
    </div>
    <div class="kc-modal-foot">
      <button type="button" class="btn" id="hfOk">この条件で見る</button>
      <button type="button" class="btn ghost" id="hfClr">絞り込みを消す</button>
    </div>`;
  const m = openModal("採用人数でしぼる", inner);
  if (colKey) addSortBar(m, "x:" + colKey);
  m.el.querySelector("#hfOk").addEventListener("click", () => {
    filt.hireMin = m.el.querySelector("#hfMin").value.trim();
    filt.hireMax = m.el.querySelector("#hfMax").value.trim();
    m.close(); render();
  });
  m.el.querySelector("#hfClr").addEventListener("click", () => {
    filt.hireMin = ""; filt.hireMax = ""; m.close(); render();
  });
}

// 探す欄の言葉で、全メンバーのリストを横断して探す（管理者だけ）。
// いまのリストの結果の下に「他のメンバーのリストにも◯件」と出し、押すと一覧が開く。
let _allHitFor = "";
async function findAcrossMembers() {
  const box = $("kcAllHit");
  const q = ($("clFind") && $("clFind").value || "").trim();
  if (!box || q.length < 2) return;
  if (_allHitFor === q && box.dataset.done === "1") return;   // 同じ言葉で二度引かない
  box.innerHTML = '<div class="note">他のメンバーのリストも見ています…</div>';
  _allHitFor = q;
  try {
    const d = await (await fetch("/api/calls/search-all?q=" + encodeURIComponent(q))).json();
    // 探している言葉が変わった／表が描き直されたら、古い結果は捨てる
    if (!box.isConnected || (($("clFind") && $("clFind").value) || "").trim() !== q) return;
    if (d.error) throw new Error(d.error);
    // いまの表に出ているものだけ除く。同じリストでも、ステージ（失注・アーカイブ等）で表に出ないものはここに出す
    const shown = new Set((rows || []).map((r) => String(r.id)));
    const items = (d.items || []).filter((x) => !shown.has(String(x.id)));
    box.dataset.done = "1";
    if (!items.length) { box.innerHTML = ""; return; }
    const tag = (x) => {
      const t = [];
      if (x.list_closed) t.push('<span class="kc-ah-tag gray">閉じたリスト</span>');
      else if (x.list_hidden) t.push('<span class="kc-ah-tag gray">非表示</span>');
      if (x.list_kind === "recycle_revival") t.push('<span class="kc-ah-tag vio">復活</span>');
      if (/リサイクル/.test(x.stage || "")) t.push('<span class="kc-ah-tag vio">リサイクル</span>');
      else if (/アーカイブ/.test(x.stage || "")) t.push('<span class="kc-ah-tag gray">アーカイブ</span>');
      else if (/ジャッジ|営業フォロー/.test((x.stage || "") + (x.status || ""))) t.push('<span class="kc-ah-tag grn">ナーチャリング</span>');
      return t.join("");
    };
    const who = (e, nm) => esc(nm || (e ? String(e).split("@")[0] : "（未割り当て）"));
    const curListId = /^\d+$/.test(String(listId || "")) ? String(listId) : "";
    const 状態の選択肢 = (((await loadPicks().catch(() => null)) || {})["リードの状態"]) || [];
    // 移し先のリスト：持ち主ごとにまとめた一覧（1行ずつ選べる）
    let 移し先 = "";
    try {
      const [dl, mm] = await Promise.all([
        fetch("/api/calls/lists/all").then((r) => r.json()),
        fetch("/api/calls/members").then((r) => r.json()).catch(() => ({ items: [] })),
      ]);
      const names = {}; for (const u of (mm.items || [])) names[String(u.email || "").toLowerCase()] = u.name || u.email;
      const byOwner = new Map();
      for (const l of ((dl && dl.items) || [])) {
        if (l.closed || l.hidden) continue;
        const o = String(l["持ち主"] || l.owner || "").toLowerCase();
        if (!byOwner.has(o)) byOwner.set(o, []);
        byOwner.get(o).push(l);
      }
      //   「誰の」→「どのリスト」の2段で選ぶ（2026-12-14 田中さん。1本の長い一覧では探しにくかった）
      _ahByOwner = byOwner;
      移し先 = [...byOwner.entries()]
        .sort((a, b) => (a[0] === "") - (b[0] === "") || String(names[a[0]] || a[0]).localeCompare(String(names[b[0]] || b[0]), "ja"))
        .map(([o, ls]) => `<option value="${esc(o)}">${esc(o ? (names[o] || o.split("@")[0]) : "未割り当て（持ち主なし）")}（${ls.length}リスト）</option>`).join("");
    } catch {}
    box.innerHTML =
      `<details class="kc-allhit-d" open><summary>全メンバー・全リストから <b>${items.length}</b> 件みつかりました（上の表に出ていないもの）</summary>` +
      kcMergeBar(items) +
      `<div class="lst-wrap"><table class="lst-tbl"><thead><tr>
         <th>会社名</th><th>担当者</th><th>電話</th><th>ステージ・最終ステータス</th><th>リスト</th><th>リストの持ち主</th><th>担当（かける人）</th><th>最終架電</th><th>ステージ・リストを変える</th>
       </tr></thead><tbody>` +
      items.map((x) => `<tr>
         <td class="lst-name">${esc(x.company || "")}</td>
         <td>${esc(x.person || "")}</td>
         <td>${esc(x.phone || "")}</td>
         <td>${esc(x.stage || "—")}<div class="dim" style="font-size:11px">${esc(x.最終結果 || x.status || "")}</div></td>
         <td><b>${esc(x.list_name || "")}</b>${x.group_name ? `<div class="dim" style="font-size:11px">グループ：${esc(x.group_name)}</div>` : ""}<div>${tag(x)}</div></td>
         <td>${who(x.list_owner, x.list_owner_name)}</td>
         <td>${x.assigned_to ? who(x.assigned_to, x.owner_name) : '<span class="dim">持ち主と同じ</span>'}</td>
         <td>${x["最終日時"] ? esc(lastCallLabel(x["最終日時"])) : '<span class="dim">—</span>'}</td>
         <td class="kc-ah-act" data-id="${x.id}">
           <select class="kc-ah-stage"><option value="">ステージ（変えない）</option>${(状態の選択肢 || []).map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join("")}</select>
           <div class="kc-ah-btns"><button type="button" class="kc-btn" data-ah="stage">ステージだけ変える</button></div>
           ${移し先 ? `<select class="kc-ah-who" title="移す相手"><option value="">① 誰のリストへ</option>${移し先}</select>
           <select class="kc-ah-list" title="移し先のリスト" disabled><option value="">② どのリストへ（先に①）</option></select>
           <div class="kc-ah-btns"><button type="button" class="kc-btn kc-ah-rev" data-ah="revive">選んだリストへ移す</button></div>` : ""}
           <div class="kc-ah-st"></div>
         </td>
       </tr>`).join("") + `</tbody></table></div></details>`;
    // 同じ会社の重複を1つにまとめる（2回押しで実行。最終架電が新しいリードに履歴を寄せる）
    box.querySelectorAll("[data-merge]").forEach((b) => b.addEventListener("click", async () => {
      const st = b.parentElement.querySelector(".kc-mg-st");
      if (!b.classList.contains("armed")) { b.classList.add("armed"); b.textContent = "もう一度押すとまとめます（元に戻せません）"; return; }
      b.disabled = true; st.textContent = "まとめています…";
      try {
        const r = await fetch("/api/calls/targets/merge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: b.dataset.merge.split(",") }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "まとめられませんでした");
        st.textContent = `「${d.keep.list || ""}」のリードに1つにまとめました（履歴${d.logs}件を移しました）`;
        b.remove();
        try { await loadLists(); } catch {}
        await loadTable();
      } catch (err) { st.textContent = "失敗：" + (err.message || ""); b.disabled = false; }
    }));
    // ① を選んだら、その人のリストをリスト管理の種類ごとにまとめて ② に出す
    box.querySelectorAll(".kc-ah-who").forEach((w) => w.addEventListener("change", () => {
      const sel = w.parentElement.querySelector(".kc-ah-list"); if (!sel) return;
      const ls = (_ahByOwner && _ahByOwner.get(w.value)) || [];
      sel.disabled = !ls.length && w.value === "";
      sel.innerHTML = `<option value="">② どのリストへ</option>` + kcListOptsByKind(ls, curListId);
    }));
    box.querySelectorAll(".kc-ah-act").forEach((cell) => cell.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-ah]"); if (!b) return;
      const id = cell.dataset.id, stage = cell.querySelector(".kc-ah-stage").value, st = cell.querySelector(".kc-ah-st");
      if (b.dataset.ah === "stage" && !stage) { st.textContent = "変えるステージを選んでください"; return; }
      const toList = (cell.querySelector(".kc-ah-list") || {}).value || "";
      if (b.dataset.ah === "revive" && !toList) { st.textContent = "移し先のリストを選んでください"; return; }
      b.disabled = true; st.textContent = "変えています…";
      try {
        const url = b.dataset.ah === "revive" ? `/api/calls/targets/${encodeURIComponent(id)}/revive` : `/api/calls/targets/${encodeURIComponent(id)}/stage`;
        const body = b.dataset.ah === "revive" ? { listId: toList, stage } : { stage };
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "変えられませんでした");
        if (b.dataset.ah === "revive") {
          st.textContent = `「${d.list}」に移しました`;
          const tdl = cell.parentElement.children[4]; if (tdl) tdl.innerHTML = `<b>${esc(d.list)}</b><div class="kc-ah-tag grn" style="display:inline-block">移した</div>`;
          // 非表示のリストから表示のリストへ移したものも、すぐ見えるように読み直す
          //（今開いているリスト・全てのリード・今日かけるリード・ナーチャリング（まとめ）など、どこを開いていても）
          try { await loadLists(); } catch {}
          await loadTable();
        } else {
          st.textContent = `ステージを「${stage}」にしました${d.sf && d.sf.ok ? "（SFにも反映）" : ""}`;
          const td = cell.parentElement.children[3]; if (td && td.firstChild) td.firstChild.textContent = stage;
        }
      } catch (err) { st.textContent = "失敗：" + (err.message || ""); }
      finally { b.disabled = false; }
    }));
  } catch (e) {
    box.innerHTML = `<div class="note">横断して探せませんでした：${esc(e.message)}</div>`;
  }
}

function render() {
  const box = $("clTable");
  const fullList = visibleRows();
  const _searching = !!kcNormQ($("clFind") && $("clFind").value);
  const list = (hideApo && !_searching) ? fullList.filter((x) => !isDone(x)) : fullList;   // 探しているときは隠さない
  const arrow = (k) => sortBy === k ? `<span class="kc-sort-ind" title="${sortDesc ? "降順" : "昇順"}">${sortDesc ? "↓" : "↑"}</span>` : "";
  const on = (k) => filt[k] && filt[k].size ? " on" : "";
  if (!rows.length) {
    const q0 = ($("clFind") && $("clFind").value || "").trim();
    box.innerHTML = `<div class="empty-state">${q0 ? "自分のリストには見つかりませんでした。" : "リストを選んでください。"}</div>` +
      (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2 ? '<div class="kc-allhit" id="kcAllHit"></div>' : "");
    if (canFindAll && !(_isTanaka && listId === "all") && q0.length >= 2) findAcrossMembers();
    return;
  }
  const apoN = fullList.filter(isApoDone).length;
  const userN = fullList.filter(isUser).length;
  const lostN = fullList.filter(isLost).length;
  const doneN = apoN + userN + lostN;
  const 内訳 = [
    apoN ? `<span class="kc-sum-apo">アポ獲得済み <b>${apoN}</b></span>` : "",
    userN ? `<span class="kc-sum-user">ユーザー <b>${userN}</b></span>` : "",
    lostN ? `<span class="kc-sum-lost">失注 <b>${lostN}</b></span>` : "",
  ].filter(Boolean).join("／");
  // 読み込んだCSVの列（追加カラム）。データがある行があるリストだけ出す。
  const rcMatched = fullList.filter((x) => rowExtra(x)).length;
  const allKeys = extraKeysOf(rows);   // 絞り込みに関係なく、リスト全行から列を作る（0件でも▾が残るように）
  const rcols = allKeys.length ? extraCols(allKeys) : [];
  const hasRecruit = rcols.length > 0;
  box.innerHTML =
    (_sfDisconnected ? `<div class="kc-sfwarn">Salesforceに接続できていないため、履歴（SFの活動件数）が表示できません。履歴が消えたわけではありません。設定 → Salesforce連携で再連携してください。</div>` : "") +
    (_todayPlan && listId === "today" ? `<div class="kc-today-plan">今日の組み立て：<b>${_todayPlan.合計}</b>件（目安${_todayPlan.目安}件）　<span class="kc-src-tag nur">ナーチャリング ${_todayPlan.ナーチャリング}</span> <span class="kc-src-tag past">過去リスト ${_todayPlan.過去リスト}</span> <span class="kc-src-tag new">新規リスト ${_todayPlan.新規リスト}</span><span class="kc-today-note">ナーチャリングは架電予定が今日までのもの全部、過去リストと新規リストは見込みのよいリードを選んで埋めています。${_todayPlan.足した件数 ? `足したリストから ${_todayPlan.足した件数}件。` : ""}</span><button type="button" class="kc-today-add" id="kcTodayAdd">＋リストを足す</button></div>` : "") +
    (() => {   // 今日かけるリードのリストの数字は「かける先」の数（絞り込み前）にそろえる
      if (listId === "today") {
        const n = rows.filter((x) => !isDone(x)).length;
        if (_clCounts.today !== n) { _clCounts.today = n; try { renderClPills(); } catch {} }
      }
      return "";
    })() +
    `<div class="kc-summary">かける先 <b>${fullList.length - doneN}</b> 件` +
    (doneN
      ? `／${内訳}` +
        `<button type="button" class="kc-sum-btn" id="kcHideApo">${hideApo ? "対象外も表示" : "対象外を隠す"}</button>`
      : "") +
    (allKeys.length ? `／<span class="kc-sum-user">列データ <b>${rcMatched}</b>件</span><button type="button" class="kc-sum-btn" id="kcRcCols">列を選ぶ</button>` : "") +
    // 見出しの▾で絞り込んでいるときは、全体の件数と解除ボタンを出す（絞り込みはこの端末に残るので気づけるように）
    (fullList.length < rows.length ? `<span class="kc-sum-filt">絞り込み中：全 <b>${rows.length.toLocaleString()}</b> 件のうち ${fullList.length.toLocaleString()} 件を表示</span><button type="button" class="kc-sum-btn" id="kcFiltReset2">絞り込みを外す</button>` : "") +
    `</div>` +
    // 選択したリードの移動は、「全てのリード」「ナーチャリング（まとめ）」でも使える（架電先のIDはリストをまたいで一意）
    (true
      ? `<div class="kc-selbar" id="kcSelBar" hidden style="display:flex;align-items:center;gap:10px;padding:8px 4px;">
       <span id="kcSelCount" style="font-size:13px;color:#0d5b47;font-weight:600;"></span>
       <button type="button" class="btn" id="kcSelMove">選択したリードを他のリストへ移す</button>
       <button type="button" class="btn kc-outline" id="kcSelClear">選択を外す</button>
     </div>` : "") +
    `<div class="kc-tablewrap"><table class="kc-table kc-has-check">
      <tr>
        <th class="kc-th-c kc-fx-check" style="width:28px"><input type="checkbox" id="kcSelAll" title="全部を選ぶ" /></th>
        <th class="kc-th-s kc-fx-stage"><button type="button" class="kc-th-b${on("stage")}" data-flt="stage">ステージ${arrow("stage")} ▾</button></th>
        <th class="kc-co kc-fx-co"><button type="button" class="kc-th-b${filt.tags && filt.tags.size ? " on" : ""}" id="kcCoFlt" title="押すと、会社名の下の印（ソース・リスト・ナーチャリングなど）でしぼれます">会社名${arrow("company")} ▾</button></th>
        <th class="kc-th-p"><button type="button" class="kc-th-b" data-sort="person" title="押すたびに 昇順→降順→解除">担当者${arrow("person")}</button></th>
        <th class="kc-th-m"><button type="button" class="kc-th-b" data-sort="mail" title="押すたびに 昇順→降順→解除">メールアドレス${arrow("mail")}</button></th>
        <th class="kc-th-l"><button type="button" class="kc-th-b" data-sort="lastcall" title="押すたびに 昇順→降順→解除">最終架電日${arrow("lastcall")}</button></th>
        <th class="kc-th-s"><button type="button" class="kc-th-b${on("status")}" data-flt="status">最終ステータス${arrow("status")} ▾</button></th>
        <th class="kc-th-s"><button type="button" class="kc-th-b${filt.phase && filt.phase.size ? " on" : ""}" id="kcPhaseFlt" title="これまでの架電のうち、いちばん進んだ結果（担当者接触が先）。押すと並べ替え・しぼり込み">最終フェーズ${arrow("phase")} ▾</button></th>
        <th class="kc-th-h kc-th-histc"><button type="button" class="kc-th-b${filt.hist ? " on" : ""}" data-hist="1">履歴${arrow("hist")}</button></th>
        <th class="kc-th-r">記録</th>
        <th class="kc-th-d">資料送付</th>
        ${rcols.map((k) => {
          const isEnd = /掲載終了/.test(k), isHire = /採用人数|採用予定人数/.test(k);
          const exOn = (filt.extra && filt.extra[k] && filt.extra[k].size) || (filt.range && filt.range[k]) ? " on" : "";
          const onCls = (isEnd && filt.post) || (isHire && (filt.hireMin !== "" || filt.hireMax !== "")) ? " on" : exOn;
          const btn = (isEnd || isHire)
            ? `<button type="button" class="kc-th-b kc-th-rcb${onCls}" data-rcflt="${isEnd ? "post" : "hire"}" data-rck2="${esc(k)}">${esc(k)}${arrow("x:" + k)} ▾</button>`
            : `<button type="button" class="kc-th-b kc-th-rcb${onCls}" data-exflt="${esc(k)}">${esc(k)}${arrow("x:" + k)} ▾</button>`;
          return `<th class="kc-th-rc" draggable="true" data-rck="${esc(k)}" title="ドラッグで並べ替え">${btn}<button type="button" class="kc-rc-x" data-rcx="${esc(k)}" title="この列を消す" aria-label="この列を消す">✕</button></th>`;
        }).join("")}
      </tr>` +
    list.map((x, i) => {
      const 済 = isDone(x);
      const 予定 = nextDueLabel(x);
      const かけた = (r) => !!(r && r["最終日時"]) && !isDone(r) && !(r["次回予定"] && new Date(r["次回予定"]).getTime() <= Date.now());
      const cols = (listId !== "all" ? 12 : 11) + rcols.length;   // 最終フェーズの列を足した（2026-11-02）
      const 直前未済 = i > 0 && !isDone(list[i - 1]);
      const 区切り = (済 && (i === 0 || 直前未済))
        ? `<tr class="kc-apo-sep"><td colspan="${cols}">ここから下は、かける対象外（アポ獲得・ユーザー・失注日のある失注）（${list.filter(isDone).length}件）</td></tr>`
        : "";
      // かけた（記録済み）グループの先頭に、区切りを出す（どこまでかけたか分かるように）
      const かけ区切り = (!sortBy && !hasMtgTag(x) && !inViewSec(x) && !dueNow(x) && かけた(x) && (i === 0 || !かけた(list[i - 1]) || inViewSec(list[i - 1]) || dueNow(list[i - 1])))
        ? `<tr class="kc-apo-sep"><td colspan="${cols}">ここから下は、かけ済み（${list.filter((y) => かけた(y) && !hasMtgTag(y) && !isDone(y) && !inViewSec(y) && !dueNow(y)).length}件）</td></tr>`
        : "";
      // 商談済み・商談予定の印があるリードの先頭に、区切りを出す
      const 商談区切り = (!済 && hasMtgTag(x) && (i === 0 || !hasMtgTag(list[i - 1])))
        ? `<tr class="kc-apo-sep kc-mtg-sep"><td colspan="${cols}">ここから下は、直近に商談した・これから商談がある会社（${list.filter((y) => hasMtgTag(y) && !isDone(y)).length}件）。かける前に担当と確認してください</td></tr>`
        : "";
      return 区切り + 商談区切り + かけ区切り + `
      ${!sortBy && inViewSec(x) && (i === 0 || !inViewSec(list[i - 1])) ? `<tr class="kc-apo-sep kc-view-sep"><td colspan="${cols}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg> 送った資料を見ている会社（${list.filter(inViewSec).length}件）。資料の話から入るとつながりやすいです</td></tr>` : ""}
      ${!sortBy && i > 0 && inViewSec(list[i - 1]) && !inViewSec(x) && !isDone(x) && !hasMtgTag(x) && !かけた(x) ? `<tr class="kc-apo-sep"><td colspan="${cols}">ここから下は、いつもの並び</td></tr>` : ""}
      <tr data-id="${x.id}" class="${済 ? "kc-apo-done" : ""}${isViewed(x) ? " kc-row-viewed" : ""}">
        <td class="kc-fx-check"><input type="checkbox" class="kc-sel" data-id="${x.id}"${selectedIds.has(String(x.id)) ? " checked" : ""} /></td>
        <td class="kc-stage kc-fx-stage">${esc(x["ステージ"] || "-")}</td>
        <td class="kc-co kc-fx-co">${esc(x["会社名"] || "")}${neoenBadge(x)}${tempBadge(x)}${absentRankBadge(x)}${doneBadge(x)}${bizBadge(x)}${fromBadge(x)}${
          予定 ? ` <span class="kc-next-badge${予定.due ? " due" : ""}"><button type="button" class="kc-next-edit" data-id="${x.id}" title="クリックで日時を変更">${予定.due ? "架電予定 " : "予定 "}${esc(予定.md)} ${esc(予定.hhmm)}</button><button type="button" class="kc-next-x" data-id="${x.id}" title="この架電予定を消す">×</button></span>` : ""}</td>
        <td class="kc-person">${x["ふりがな"] ? `<span class="kc-kana">${esc(x["ふりがな"])}</span>` : ""}<span class="kc-pname">${esc(x["担当者"] || "")}</span></td>
        <td class="kc-mail">${esc(x["メール"] || "")}</td>
        <td class="kc-lastcall">${esc(lastCallLabel(x["最終日時"]))}</td>
        <td class="kc-status">${x["最終ステータス"] ? esc(x["最終ステータス"]) : "-"}</td>
        <td class="kc-phase">${x["最終フェーズ"] ? `<span class="kc-ph kc-ph-${KC_PHASES.indexOf(x["最終フェーズ"])}">${esc(x["最終フェーズ"])}</span>` : "-"}</td>
        <td class="kc-histc">${x["最終コメント"] || x["最終架電の日時"] ? kcLastMemoHtml(x) : ""}<button type="button" class="kc-btn kc-hist" data-id="${x.id}">${x["履歴数"] ? `${x["履歴数"]}件` : "なし"}</button></td>
        <td><button type="button" class="kc-btn kc-rec" data-id="${x.id}">記録</button></td>
        <td><button type="button" class="kc-btn kc-doc" data-id="${x.id}">資料送付</button></td>
        ${rcols.map((k) => {
          const e = rowExtra(x);
          const isDate = RECRUIT_DATE_KEYS.has(k) || /掲載終了|終了日/.test(k);
          let v = cleanRecruitVal(e && e[k]);
          // 掲載終了日：見出しキーが空でも、掲載終了系の別キー（表記ゆれ）から値を拾う
          if (isDate && !v) v = recruitVal(x, /掲載終了/);
          const cls = isDate ? deadlineClass(v) : "";
          // 長い文は3行で折り返して、それ以上は「もっと見る」で開く（横に広がりすぎないように）
          if (v && String(v).length > 36) return `<td class="kc-rc kc-rc-long${cls ? " " + cls : ""}"><div class="kc-clamp">${esc(v)}</div><button type="button" class="kc-more">もっと見る</button></td>`;
          return `<td class="kc-rc${cls ? " " + cls : ""}">${v ? esc(v) : '<span class="kc-none">—</span>'}</td>`;
        }).join("")}
      </tr>`;
    }).join("") + (list.length ? "" : `<tr><td colspan="99" style="text-align:center;padding:26px 10px;color:#7d8c86">この条件に当てはまるものがありません。見出しの「▾」から絞り込みを変えられます。<br><button type="button" class="btn ghost" id="kcFiltReset" style="margin-top:10px">絞り込みをすべて解除</button></td></tr>`) + `</table></div>` +
    (canFindAll && !(_isTanaka && listId === "all") && ($("clFind") && $("clFind").value.trim().length >= 2)
      ? `<div class="kc-allhit" id="kcAllHit"></div>` : "");

  // 見出しの絞り込み・並べ替え
  box.querySelectorAll("[data-flt]").forEach((b) =>
    b.addEventListener("click", () => openFilter(b.dataset.flt, b)));
  box.querySelectorAll("[data-rcflt]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      (b.dataset.rcflt === "post" ? openPostFilter : openHireFilter)(b.dataset.rck2);
    }));
  box.querySelectorAll("[data-exflt]").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); openFilter(b.dataset.exflt, b); }));
  box.querySelectorAll("[data-rcx]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const k = b.dataset.rcx;
      let cfg = {}; try { cfg = JSON.parse(localStorage.getItem("kcExtraCols") || "{}") || {}; } catch {}
      const order = Array.isArray(cfg.order) ? cfg.order : [];
      const hidden = new Set(Array.isArray(cfg.hidden) ? cfg.hidden : []);
      hidden.add(k);
      saveExtraCols(order, [...hidden]);   // この端末に保存（「列を選ぶ」で再表示できる）
      render();
    }));
  box.querySelectorAll("[data-sort]").forEach((b) =>
    b.addEventListener("click", () => {
      // 昇順 → 降順 → 解除
      const k = b.dataset.sort;
      if (sortBy !== k) setSort(k, false);
      else if (!sortDesc) setSort(k, true);
      else setSort("", false);
      render();
    }));
  const hb = box.querySelector("[data-hist]");
  if (hb) hb.addEventListener("click", () => {
    // 履歴は「なし → あり → 全部」で切り替える
    filt.hist = filt.hist === "" ? "none" : filt.hist === "none" ? "some" : "";
    saveFilt();
    if (!filt.hist) setSort("hist", sortBy === "hist" ? !sortDesc : false);
    render();
  });

  box.querySelectorAll(".kc-hist").forEach((b) =>
    b.addEventListener("click", () => openTarget(b.dataset.id, null, { histOnly: true })));
  box.querySelectorAll(".kc-rec").forEach((b) =>
    b.addEventListener("click", () => openTarget(b.dataset.id)));
  box.querySelectorAll(".kc-edit").forEach((b) =>
    b.addEventListener("click", () => openEdit(b.dataset.id)));
  box.querySelectorAll(".kc-doc").forEach((b) =>
    b.addEventListener("click", () => openDocSend(b.dataset.id)));
  // 架電予定タグの × ：その予定を消す
  box.querySelectorAll(".kc-next-x").forEach((b) =>
    b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = b.dataset.id;
      b.disabled = true;
      try {
        const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/clear-next`, { method: "POST" });
        if (!r.ok) throw new Error();
        const row = rows.find((x) => String(x.id) === String(id));
        if (row) row["次回予定"] = null;   // 手元のデータからも消して、並びも直す
        render();
      } catch { b.disabled = false; }
    }));

  // 架電予定タグの日時部分：日時を変える小窓を出す
  box.querySelectorAll(".kc-next-edit").forEach((b) =>
    b.addEventListener("click", (ev) => { ev.stopPropagation(); openNextEdit(b, b.dataset.id); }));

  const coF = $("kcCoFlt"); if (coF) coF.addEventListener("click", (e) => { e.stopPropagation(); openTagFilter(); });
  // 最終フェーズ：並べ替え（進んだ順）と、フェーズでしぼる
  const phF = $("kcPhaseFlt");
  if (phF) phF.addEventListener("click", (e) => {
    e.stopPropagation();
    document.querySelectorAll(".kc-ph-pop").forEach((x) => x.remove());
    filt.phase = filt.phase || new Set();
    const pop = document.createElement("div"); pop.className = "kc-ph-pop";
    const r = phF.getBoundingClientRect(); pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 230, r.left))}px`; pop.style.top = `${r.bottom + 4}px`;
    const n = (lb) => rows.filter((x) => (x["最終フェーズ"] || "（なし）") === lb).length;
    pop.innerHTML = `<div class="kc-ph-sort"><button type="button" data-ps="asc">進んだ順</button><button type="button" data-ps="desc">進んでいない順</button><button type="button" data-ps="">並べ替えなし</button></div>
      ${[...KC_PHASES, "（なし）"].map((lb) => `<label><input type="checkbox" value="${esc(lb)}" ${filt.phase.has(lb) ? "checked" : ""}/> ${esc(lb)} <small>${n(lb)}</small></label>`).join("")}
      <button type="button" class="kc-ph-clr">しぼり込みを外す</button>`;
    document.body.appendChild(pop);
    pop.querySelectorAll("[data-ps]").forEach((b) => b.addEventListener("click", () => { const v = b.dataset.ps; setSort(v ? "phase" : "", v === "desc"); pop.remove(); }));
    pop.querySelectorAll("input[type=checkbox]").forEach((cb) => cb.addEventListener("change", () => { if (cb.checked) filt.phase.add(cb.value); else filt.phase.delete(cb.value); render(); }));
    pop.querySelector(".kc-ph-clr").addEventListener("click", () => { filt.phase.clear(); pop.remove(); render(); });
    const close = (ev) => { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener("mousedown", close); } };
    setTimeout(() => document.addEventListener("mousedown", close), 0);
  });
  const tAdd = $("kcTodayAdd"); if (tAdd) tAdd.addEventListener("click", () => openTodayAdd(callAsMember || "", "", () => loadTable()));
  // 選択（チェック）の配線
  const updateSelBar = () => {
    const bar = $("kcSelBar"), cnt = $("kcSelCount");
    if (!bar) return;
    if (selectedIds.size) { bar.hidden = false; if (cnt) cnt.textContent = `${selectedIds.size}件を選択中`; }
    else bar.hidden = true;
    const all = $("kcSelAll");
    if (all) { const boxes = box.querySelectorAll(".kc-sel"); all.checked = boxes.length > 0 && [...boxes].every((c) => c.checked); }
  };
  box.querySelectorAll(".kc-sel").forEach((c) =>
    c.addEventListener("change", () => {
      if (c.checked) selectedIds.add(String(c.dataset.id)); else selectedIds.delete(String(c.dataset.id));
      updateSelBar();
    }));
  const selAll = $("kcSelAll");
  if (selAll) selAll.addEventListener("change", () => {
    box.querySelectorAll(".kc-sel").forEach((c) => {
      c.checked = selAll.checked;
      if (c.checked) selectedIds.add(String(c.dataset.id)); else selectedIds.delete(String(c.dataset.id));
    });
    updateSelBar();
  });
  const selMove = $("kcSelMove");
  if (selMove) selMove.addEventListener("click", () => openMoveTargets([...selectedIds]));
  const selClear = $("kcSelClear");
  if (selClear) selClear.addEventListener("click", () => { selectedIds.clear(); box.querySelectorAll(".kc-sel").forEach((c) => (c.checked = false)); updateSelBar(); });
  updateSelBar();
  const hideBtn = $("kcHideApo");
  if (hideBtn) hideBtn.addEventListener("click", () => { hideApo = !hideApo; render(); });
  // 管理者だけ：いまのリストに無くても、他のメンバーのリストから探せる
  if (canFindAll && !(_isTanaka && listId === "all") && $("kcAllHit")) { _allHitFor = ""; findAcrossMembers(); }
  const fReset2 = $("kcFiltReset2");
  if (fReset2) fReset2.addEventListener("click", () => { const f = $("kcFiltReset"); if (f) f.click(); else { filt.stage = new Set(); filt.status = new Set(); filt.hist = ""; filt.post = ""; filt.hireMin = ""; filt.hireMax = ""; filt.extra = {}; filt.range = {}; filt.tags = new Set(); saveFilt(); render(); } });
  const fReset = $("kcFiltReset");
  if (fReset) fReset.addEventListener("click", () => {
    filt.stage = new Set(); filt.status = new Set(); filt.hist = ""; filt.tags = new Set();
    filt.post = ""; filt.hireMin = ""; filt.hireMax = "";
    if (filt.extra) filt.extra = {};
    filt.range = {};
    if (typeof saveFilt === "function") saveFilt();
    render();
  });

  // 追加列の見出しを、ドラッグでエクセルのように並べ替える
  let dragKey = null;
  box.querySelectorAll("th.kc-th-rc[draggable]").forEach((th) => {
    th.addEventListener("dragstart", (e) => {
      dragKey = th.dataset.rck;
      th.classList.add("kc-th-drag");
      try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragKey); } catch {}
    });
    th.addEventListener("dragend", () => { th.classList.remove("kc-th-drag"); box.querySelectorAll(".kc-th-over").forEach((el) => el.classList.remove("kc-th-over")); });
    th.addEventListener("dragover", (e) => { e.preventDefault(); try { e.dataTransfer.dropEffect = "move"; } catch {} th.classList.add("kc-th-over"); });
    th.addEventListener("dragleave", () => th.classList.remove("kc-th-over"));
    th.addEventListener("drop", (e) => {
      e.preventDefault();
      const from = dragKey || (e.dataTransfer && e.dataTransfer.getData("text/plain"));
      const to = th.dataset.rck;
      th.classList.remove("kc-th-over");
      if (from && to && from !== to) moveExtraCol(from, to);
    });
  });

  const rcBtn = $("kcRcCols");
  if (rcBtn) rcBtn.addEventListener("click", () => {
    const allKeys = extraKeysOf(visibleRows());
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem("kcExtraCols") || "null"); } catch {}
    const hidden = new Set((cfg && Array.isArray(cfg.hidden)) ? cfg.hidden : []);
    let order = (cfg && Array.isArray(cfg.order)) ? cfg.order.filter((k) => allKeys.includes(k)) : [];
    for (const k of allKeys) if (!order.includes(k)) order.push(k);
    const inner =
      `<p class="note" style="margin:0 0 8px">かける一覧に出す列を選べます（この端末に保存）。左の <b>⋮⋮</b> をつかんで上下にドラッグすると、並び順を変えられます（上ほど左に出ます）。</p>` +
      `<div class="kc-colsort" id="kcColSort" style="max-height:50vh;overflow:auto">` +
      order.map((k) =>
        `<div class="kc-colrow" draggable="true" data-k="${esc(k)}">
           <span class="kc-colgrip" title="ドラッグで並び替え">⋮⋮</span>
           <label class="ks-check" style="display:flex;align-items:center;gap:8px;flex:1;margin:0">
             <input type="checkbox" class="kc-colshow" value="${esc(k)}"${hidden.has(k) ? "" : " checked"}/>
             <span style="flex:1;font-size:13px">${esc(k)}</span>
           </label>
           <span class="kc-colmv"><button type="button" data-mv="-1" title="上へ">▲</button><button type="button" data-mv="1" title="下へ">▼</button></span>
         </div>`).join("") +
      `</div>` +
      `<div class="modal-actions" style="margin-top:12px"><button type="button" class="btn" id="kcColSave">保存</button>` +
      `<button type="button" class="btn ghost" id="kcColReset">既定に戻す</button></div>`;
    const m = openModal("列を選ぶ", inner);
    // ドラッグで並び替え（▲▼でも1つずつ動かせる）
    const wrap = m.el.querySelector("#kcColSort");
    let dragEl = null;
    wrap.addEventListener("dragstart", (e) => { dragEl = e.target.closest(".kc-colrow"); if (dragEl) { dragEl.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", dragEl.dataset.k); } catch {} } });
    wrap.addEventListener("dragend", () => { if (dragEl) dragEl.classList.remove("dragging"); dragEl = null; });
    wrap.addEventListener("dragover", (e) => {
      if (!dragEl) return;
      e.preventDefault();
      const over = e.target.closest(".kc-colrow");
      if (!over || over === dragEl) return;
      const r = over.getBoundingClientRect();
      wrap.insertBefore(dragEl, (e.clientY - r.top) > r.height / 2 ? over.nextSibling : over);
    });
    wrap.addEventListener("click", (e) => {
      const b = e.target.closest("[data-mv]"); if (!b) return;
      e.preventDefault();
      const row = b.closest(".kc-colrow");
      if (b.dataset.mv === "-1" && row.previousElementSibling) wrap.insertBefore(row, row.previousElementSibling);
      if (b.dataset.mv === "1" && row.nextElementSibling) wrap.insertBefore(row.nextElementSibling, row);
    });
    m.el.querySelector("#kcColSave").addEventListener("click", () => {
      const rowsEl = [...wrap.querySelectorAll(".kc-colrow")];
      const newOrder = rowsEl.map((r) => r.dataset.k);
      const hid = rowsEl.filter((r) => !r.querySelector(".kc-colshow").checked).map((r) => r.dataset.k);
      // このリストに無い列の並び・非表示設定は残す
      const prevOrder = (cfg && Array.isArray(cfg.order)) ? cfg.order : [];
      const prevHid = (cfg && Array.isArray(cfg.hidden)) ? cfg.hidden : [];
      const keep = prevOrder.filter((k) => !newOrder.includes(k));
      const keepHid = prevHid.filter((k) => !newOrder.includes(k));
      saveExtraCols([...newOrder, ...keep], [...hid, ...keepHid]); m.close(); render();
    });
    m.el.querySelector("#kcColReset").addEventListener("click", () => {
      try { localStorage.removeItem("kcExtraCols"); } catch {}
      m.close(); render();
    });
  });
}

// 追加列 from を、to の位置へ移動して保存・再描画する（保存された並び順を編集）
function moveExtraCol(from, to) {
  const allKeys = extraKeysOf(visibleRows());
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem("kcExtraCols") || "null"); } catch {}
  const hidden = (cfg && Array.isArray(cfg.hidden)) ? cfg.hidden : [];
  let order = (cfg && Array.isArray(cfg.order)) ? cfg.order.filter((k) => allKeys.includes(k)) : [];
  for (const k of allKeys) if (!order.includes(k)) order.push(k);
  const fi = order.indexOf(from), ti = order.indexOf(to);
  if (fi < 0 || ti < 0) return;
  order.splice(fi, 1);
  order.splice(order.indexOf(to) + (fi < ti ? 1 : 0), 0, from);
  saveExtraCols(order, hidden);
  render();
}

// ───────── 窓（モーダル） ─────────
function openModal(title, inner, opts = {}) {
  const back = document.createElement("div");
  back.className = "kc-modal-back";
  const wide = opts.wide ? " kc-modal-wide" : "";
  const minBtn = opts.onMinimize
    ? '<button type="button" class="kc-modal-min" aria-label="小さくする" title="小さくする">—</button>'
    : "";
  back.innerHTML =
    `<div class="kc-modal${wide}">
       <div class="kc-modal-head"><b>${esc(title)}</b>
         <span class="kc-modal-btns">${minBtn}<button type="button" class="kc-modal-x" aria-label="閉じる">✕</button></span></div>
       <div class="kc-modal-body">${inner}</div>
     </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.querySelector(".kc-modal-x").addEventListener("click", close);
  // opts.closeOnlyX = true のときは、✕ボタンでしか閉じない（記録の途中で消えないように）
  if (!opts.closeOnlyX) {
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
  }
  const min = back.querySelector(".kc-modal-min");
  if (min && opts.onMinimize) min.addEventListener("click", () => opts.onMinimize());
  if (!opts.closeOnlyX) {
    document.addEventListener("keydown", function escKey(e) {
      if (e.key === "Escape") { close(); document.removeEventListener("keydown", escKey); }
    });
  }
  return { el: back, close };
}

// これまでのやり取りを、指定した箱の中に描く（記録の窓の左側で使う）
async function renderHistoryInto(box, id) {
  if (!box) return;
  box._targetId = id;
  try {
    const d = await (await fetch(`/api/calls/targets/${encodeURIComponent(id)}/history`)).json();
    if (d.error) throw new Error(d.error);
    const items = d.items || [];
    box.innerHTML =
      (d.note ? `<div class="note">${esc(d.note)}</div>` : "") +
      (items.length
        ? items.map((h, i) => `
            <div class="kc-hist-row" data-hi="${i}"
                 data-task="${esc(h.taskId || "")}" data-log="${esc(h.logId || "")}"
                 data-result="${esc(h["結果"] || "")}" data-memo="${esc(h["メモ"] || "")}" data-at="${esc(h.at || "")}" data-rec="${esc(h.zoomRecId || "")}">
              <div class="kc-hist-top">
                <span class="kc-hist-at">${esc(h["日付のみ"] ? String(when(h.at)).replace(/\s*\d{1,2}:\d{2}$/, "") : when(h.at))}</span>
                <span class="kc-hist-who${h["誰"] ? "" : " none"}">📞 ${esc(h["誰"] || "架電者不明")}</span>
                ${h["元"] === "salesforce" ? '<span class="kc-hist-sf">SF</span>' : ""}
                ${h["直せる"] ? '<button type="button" class="kc-hist-edit" data-hedit="1">直す</button>' : ""}
              </div>
              ${(h["件名"] || h["結果"]) ? `<div class="kc-hist-tags">${h["件名"] ? `<span class="kc-hist-r">${esc(h["件名"])}</span>` : ""}${h["結果"] && h["結果"] !== h["件名"] ? `<span class="kc-hist-res">${esc(h["結果"])}</span>` : ""}</div>` : ""}
              ${h["メモ"] ? `<div class="kc-hist-m">${esc(h["メモ"])}</div>` : ""}
              ${h.zoomRecId ? `<div class="kc-hist-rec"><span class="kc-hist-rec-lb">🎧 録音${h["録音秒"] ? " " + Math.floor(h["録音秒"] / 60) + ":" + String(Math.round(h["録音秒"]) % 60).padStart(2, "0") : ""}</span><audio class="kc-hist-audio" controls preload="metadata" src="/api/calls/zoom-rec/${encodeURIComponent(h.zoomRecId)}/audio" onerror="this.outerHTML='<span class=&quot;kc-hist-rec-err&quot;>録音を読み込めませんでした</span>'"></audio></div>` : ""}
            </div>`).join("")
        : `<div class="note">まだ記録がありません。</div>`);
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// ───────── ページ下部に溜まる記録カード（連続架電向き・リロードまで残る） ─────────
let dockItems = [];
function dockEl() {
  let el = document.getElementById("kcDock");
  if (!el) {
    el = document.createElement("div");
    el.id = "kcDock";
    el.className = "kc-dock";
    document.body.appendChild(el);
  }
  return el;
}
// 同じ相手の「記録中（下書き）」は1つにまとめる。「記録済み」は積み増していく。
function dockUpsert(item) {
  const i = dockItems.findIndex((d) => d.id === item.id && d.state === item.state);
  if (i >= 0) dockItems[i] = { ...dockItems[i], ...item };
  else dockItems.push({ ...item, key: Math.random().toString(36).slice(2) });
  // 記録済みになったら、その相手の下書きは消す
  if (item.state === "done") {
    dockItems = dockItems.filter((d) => !(d.id === item.id && d.state === "draft"));
  }
  renderDock();
}
function dockRemove(key) { dockItems = dockItems.filter((d) => d.key !== key); renderDock(); }
function renderDock() {
  const el = dockEl();
  if (!dockItems.length) { el.innerHTML = ""; el.classList.remove("on"); return; }
  el.classList.add("on");
  el.innerHTML =
    `<div class="kc-dock-h"><span>記録 ${dockItems.length}</span>` +
    `<button type="button" class="kc-dock-clear">全部消す</button></div>` +
    `<div class="kc-dock-list">` +
    dockItems.map((d) => `
      <div class="kc-chip ${d.state}" data-key="${d.key}"${d.state === "draft" ? ` data-open="${esc(String(d.id))}"` : ""}>
        <span class="kc-chip-co">${esc(d.company || "（名前なし）")}</span>
        <span class="kc-chip-r">${esc(d.result || (d.state === "draft" ? "記録中" : ""))}</span>
        <button type="button" class="kc-chip-x" data-x="${d.key}" aria-label="消す">✕</button>
      </div>`).join("") +
    `</div>`;
  el.querySelectorAll(".kc-chip-x").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); dockRemove(b.dataset.x); }));
  el.querySelectorAll(".kc-chip[data-open]").forEach((c) =>
    c.addEventListener("click", () => {
      const d = dockItems.find((z) => z.key === c.dataset.key);
      dockRemove(c.dataset.key);
      openTarget(c.dataset.open, d);
    }));
  const clr = el.querySelector(".kc-dock-clear");
  if (clr) clr.addEventListener("click", () => { dockItems = []; renderDock(); });
}

// 統合モーダルとドックの見た目（1回だけ差し込む）
(function injectKcComboStyle() {
  if (document.getElementById("kc-combo-style")) return;
  const s = document.createElement("style");
  s.id = "kc-combo-style";
  s.textContent = `
    .kc-modal-wide{max-width:920px;width:100%;}
    .kc-modal-head{display:flex;align-items:center;gap:10px;}
    .kc-modal-btns{margin-left:auto;display:inline-flex;gap:8px;align-items:center;}
    .kc-modal-min,.kc-modal-x{border:1px solid #d7e5dd;background:#f4faf7;color:#0d5b47;width:32px;height:32px;border-radius:8px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:16px;font-weight:700;padding:0;}
    .kc-modal-min:hover{background:#e3f3ea;border-color:#1d9e75;}
    .kc-modal-x{color:#b05a5a;background:#fbf1f1;border-color:#f0d7d7;}
    .kc-modal-x:hover{background:#f7e2e2;border-color:#e0a3a3;color:#c0392b;}
    .kc-modal-btns{display:inline-flex;gap:4px;align-items:center;}
    .kc-modal-min{border:none;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:#6b7c74;width:26px;height:26px;border-radius:6px;}
    .kc-modal-min:hover{background:#eef3f0;color:#0d5b47;}
    .kc-two{display:flex;gap:16px;align-items:flex-start;}
    .kc-two-l{flex:1 1 45%;min-width:0;border-right:1px solid #e6ece9;padding-right:14px;max-height:60vh;overflow:auto;}
    .kc-two-histonly .kc-two-r{display:none;}
    .kc-two-histonly .kc-two-l{flex:1 1 100%;border-right:none;padding-right:0;max-height:70vh;}
    .kc-two-r{flex:1 1 55%;min-width:0;}
    .kc-two-h{font-weight:700;color:#0d5b47;margin-bottom:8px;font-size:13px;}
    /* 左下の「📞 Zoom電話 ▲」（小さくしたZoom電話）は出さない（2026-11-07 田中さん）。電話番号を押してかけるとき・Zoomアカウントの手順3で開く */
    .kc-zp.min{display:none !important;}
    .zs-steps button.st{border:0;font:inherit;text-align:left;cursor:pointer;} .zs-steps button.st:hover{background:rgba(255,255,255,.22);}
    /* Zoomアカウントの貸し出し（2026-11-07・見た目を作り直し） */
    .kc-zs-btn{white-space:nowrap;flex:none;border:1px solid #CFE3D9;background:#fff;border-radius:99px;padding:5px 12px;font:inherit;font-size:12.5px;font-weight:700;color:#0E6B4E;cursor:pointer;margin-left:8px;} .kc-zs-btn:hover{background:#E1F5EE;}
    .kc-zs-bg{position:fixed;inset:0;background:rgba(8,24,18,.55);backdrop-filter:blur(3px);z-index:9000;display:flex;align-items:flex-start;justify-content:center;padding:48px 16px;overflow:auto;}
    .zs{width:100%;max-width:620px;background:#F6F9F7;border-radius:22px;overflow:hidden;box-shadow:0 30px 80px -24px rgba(0,0,0,.6);display:flex;flex-direction:column;}
    .zs-top{display:flex;align-items:center;gap:10px;padding:18px 22px;color:#fff;background:radial-gradient(120% 160% at 100% 0%,#2D8CFF 0%,#1B5FD0 40%,#0B2E6E 100%);}
    .zs-top > div{display:flex;flex-direction:column;gap:2px;} .zs-k{font-size:10.5px;font-weight:800;letter-spacing:.14em;color:#A9CBFF;} .zs-top b{font-size:19px;} .zs-top small{font-size:12px;color:#CFE0FF;}
    .zs-x{margin-left:auto;width:34px;height:34px;border-radius:50%;border:0;background:rgba(255,255,255,.14);color:#fff;font-size:15px;cursor:pointer;} .zs-x:hover{background:rgba(255,255,255,.25);}
    .zs-mine{margin:16px 18px 6px;border-radius:18px;padding:14px 16px;color:#fff;background:linear-gradient(135deg,#1AA884,#0F6E62);box-shadow:0 16px 34px -18px rgba(15,110,98,.9);display:flex;flex-direction:column;gap:12px;}
    .zs-mh{display:flex;align-items:center;gap:10px;} .zs-mh b{display:block;font-size:18px;} .zs-tag{font-size:10.5px;font-weight:800;background:rgba(255,255,255,.18);border-radius:99px;padding:2px 8px;}
    .av{width:34px;height:34px;border-radius:12px;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:800;color:#1B5FD0;background:#E3EEFF;} .av.big{width:44px;height:44px;border-radius:14px;font-size:15px;color:#0F6E62;background:#fff;}
    .zs-cred{display:flex;flex-direction:column;gap:6px;background:rgba(0,0,0,.16);border-radius:12px;padding:10px 12px;}
    .zs-cred .f{display:flex;align-items:center;gap:8px;} .zs-cred span{width:78px;font-size:11.5px;color:#CFEDE2;line-height:1.2;} .zs-cred span small{font-size:9.5px;opacity:.8;} .zs-cred code{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;color:#fff;font-family:ui-monospace,Menlo,monospace;}
    .zs-cp{border:0;border-radius:8px;padding:5px 10px;font:inherit;font-size:11.5px;font-weight:800;cursor:pointer;background:rgba(255,255,255,.18);color:#fff;} .zs-cp:hover{background:rgba(255,255,255,.3);} .zs-cp.ok{background:#B6E25C;color:#14231D;}
    .zs-steps{display:flex;align-items:stretch;gap:6px;} .zs-steps .ar{align-self:center;opacity:.6;font-weight:800;}
    .zs-steps .st{flex:1;display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:12px;background:rgba(255,255,255,.12);color:#fff;text-decoration:none;} .zs-steps a.st:hover{background:rgba(255,255,255,.22);}
    .zs-steps .st.hot{background:#fff;color:#0F6E62;} .zs-steps .st i{font-style:normal;width:20px;height:20px;border-radius:50%;background:rgba(255,255,255,.25);display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;} .zs-steps .st.hot i{background:#0F6E62;color:#fff;}
    .zs-steps .st b{font-size:12.5px;} .zs-steps .st small{font-size:10.5px;opacity:.85;}
    .zs-hint{margin:14px 18px 0;padding:10px 12px;border-radius:12px;background:#fff;border:1px dashed #C9D8D1;font-size:12px;color:#4F6158;}
    .zs-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:12px 18px;} @media (max-width:560px){ .zs-grid{grid-template-columns:1fr;} .zs-steps{flex-direction:column;} .zs-steps .ar{display:none;} }
    .zs-card{display:flex;align-items:center;gap:9px;background:#fff;border:1px solid #E1E9E5;border-radius:14px;padding:10px 12px;transition:transform .15s, box-shadow .15s;} .zs-card:hover{transform:translateY(-2px);box-shadow:0 12px 24px -18px rgba(0,0,0,.45);}
    .zs-card.busy{opacity:.6;} .zs-card .nm{flex:1;min-width:0;display:flex;flex-direction:column;} .zs-card .nm b{font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;} .zs-card .nm small{font-size:11px;color:#6A7A72;display:flex;align-items:center;gap:4px;}
    .dot{display:inline-block;width:7px;height:7px;border-radius:50%;} .dot.wait{background:#8FA39A;animation:fxBlinkZ 1.4s ease-in-out infinite;} @keyframes fxBlinkZ{50%{opacity:.3;}}
    .zs-ok{margin-left:8px;border:0;border-radius:99px;padding:2px 10px;font:inherit;font-size:11px;font-weight:800;background:#B6E25C;color:#14231D;cursor:pointer;} .zs-ok:hover{filter:brightness(1.05);}
    .zs-tag.ok{background:#B6E25C;color:#14231D;} .zs-tag.wait{background:rgba(255,255,255,.18);color:#FFE7A8;}
    .zs-signin{display:flex;flex-direction:column;gap:2px;text-decoration:none;border-radius:14px;padding:11px 14px;background:#fff;color:#1B5FD0;box-shadow:0 10px 24px -14px rgba(0,0,0,.5);} .zs-signin b{font-size:15px;} .zs-signin small{font-size:11px;color:#4F6158;}
    .zs-signin.auto{border:0;font:inherit;text-align:left;cursor:pointer;background:linear-gradient(135deg,#B6E25C,#8FD14F);color:#14231D;} .zs-signin.auto small{color:#2F4A1A;}
    .zs-extnote{font-size:11.5px;color:#E3F4EC;background:rgba(0,0,0,.16);border-radius:10px;padding:7px 10px;} .zs-extnote a,.zs-linkbtn{color:#fff;font-weight:800;text-decoration:underline;background:none;border:0;font:inherit;font-size:11.5px;cursor:pointer;padding:0;}
    .zs-okta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;background:rgba(0,0,0,.18);border-radius:12px;padding:9px 12px;font-size:12px;color:#fff;} .zs-okta b{flex-basis:100%;font-size:12.5px;} .zs-okta[hidden]{display:none;}
    .zs-signin.pulse{animation:zsPulse 1.6s ease-in-out 4;} @keyframes zsPulse{50%{box-shadow:0 0 0 6px rgba(182,226,92,.7);}}
    .zs-toast{position:fixed;left:50%;bottom:28px;transform:translate(-50%,16px);opacity:0;z-index:9600;max-width:560px;background:#14231D;color:#fff;border-radius:14px;padding:11px 16px;font-size:13px;font-weight:700;box-shadow:0 18px 40px -18px rgba(0,0,0,.6);transition:opacity .3s, transform .35s;} .zs-toast.on{opacity:1;transform:translate(-50%,0);}
    .zsu{padding:14px 18px 18px;display:flex;flex-direction:column;gap:10px;} .zsu-step{display:flex;gap:10px;background:#fff;border:1px solid #E1E9E5;border-radius:14px;padding:10px 12px;}
    .zsu-step > i{font-style:normal;flex:none;width:26px;height:26px;border-radius:50%;background:linear-gradient(135deg,#2D8CFF,#1B5FD0);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:800;}
    .zsu-step > div{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;} .zsu-step b{font-size:13px;} .zsu-step small{font-size:11.5px;color:#6A7A72;line-height:1.6;}
    .zsu .zs-cmd code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;background:#0B2E6E;color:#D7E6FF;border-radius:8px;padding:6px 9px;font-size:11px;} .zsu .zs-cp{background:#1B5FD0;}
    .kc-zs-btn.wait{border-style:dashed;color:#7A3F00;background:#FFF8EA;} .dot.free{background:#1D9E75;box-shadow:0 0 0 3px rgba(29,158,117,.18);} .dot.busy{background:#E0A100;}
    .zs-go{border:0;border-radius:10px;padding:7px 14px;font:inherit;font-size:12.5px;font-weight:800;color:#fff;background:linear-gradient(135deg,#2D8CFF,#1B5FD0);cursor:pointer;box-shadow:0 6px 14px -8px rgba(27,95,208,.9);} .zs-go:hover{filter:brightness(1.08);}
    .zs-ghost{white-space:nowrap;border:1px solid #D5E0DA;background:#fff;border-radius:10px;padding:6px 10px;font:inherit;font-size:11.5px;font-weight:700;color:#4F6158;cursor:pointer;} .zs-ghost.light{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.3);color:#fff;}
    .zs-icon{border:0;background:#F1F5F3;width:30px;height:30px;border-radius:9px;cursor:pointer;color:#6A7A72;} .zs-icon.light{background:rgba(255,255,255,.14);color:#fff;}
    .zs-add{display:flex;gap:6px;padding:0 18px 10px;} .zs-add input{flex:1;border:1px solid #D5E0DA;border-radius:10px;padding:7px 10px;font:inherit;font-size:12.5px;}
    .zs-chrome{margin:0 18px 10px;background:#fff;border:1px solid #E1E9E5;border-radius:14px;padding:9px 12px;font-size:12px;} .zs-chrome summary{cursor:pointer;font-weight:800;color:#1B5FD0;}
    .zs-chrome .c{margin-top:8px;display:flex;flex-direction:column;gap:3px;} .zs-chrome .c small{color:#6A7A72;line-height:1.6;}
    .zs-cmd{display:flex;gap:6px;align-items:center;} .zs-ho{background:#F2F7FF;border-radius:10px;padding:8px 10px;} .zs-ho [data-ho-url]{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;background:#0B2E6E;color:#D7E6FF;border-radius:8px;padding:6px 9px;font-size:11px;} .zs-cmd code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;background:#0B2E6E;color:#D7E6FF;border-radius:8px;padding:6px 9px;font-size:11px;} .zs-cmd .zs-cp{background:#1B5FD0;}
    .zs-foot{padding:10px 18px 16px;font-size:11px;color:#8FA39A;}
    .kc-reason-chip.picked{background:#E1F5EE;border-color:#1D9E75;color:#0A5440;font-weight:800;}
    /* 記録の窓の 前・次（スライド）（2026-11-07） */
    .kc-recnav{display:inline-flex;align-items:center;gap:6px;margin-right:8px;}
    .kc-nav-b{border:1px solid #CFE3D9;background:#fff;border-radius:99px;padding:5px 12px;font:inherit;font-size:12.5px;font-weight:800;color:#0E6B4E;cursor:pointer;transition:transform .12s, background .12s;} .kc-nav-b:hover:not([disabled]){background:#E1F5EE;transform:translateY(-1px);}
    .kc-nav-b.next{background:linear-gradient(135deg,#1AA884,#0F6E62);color:#fff;border-color:transparent;box-shadow:0 6px 14px -8px rgba(15,110,98,.8);} .kc-nav-b.next:hover:not([disabled]){background:linear-gradient(135deg,#21B891,#12806F);}
    .kc-nav-b[disabled]{opacity:.35;cursor:default;} .kc-nav-n{font-size:11px;color:#8FA39A;min-width:44px;text-align:center;}
    .kc-modal.kc-slide-out-l{transition:transform .2s ease-in, opacity .2s;transform:translateX(-60px);opacity:0;} .kc-modal.kc-slide-out-r{transition:transform .2s ease-in, opacity .2s;transform:translateX(60px);opacity:0;}
    .kc-modal.kc-slide-in-r{animation:kcSlideInR .32s cubic-bezier(.2,.9,.3,1);} .kc-modal.kc-slide-in-l{animation:kcSlideInL .32s cubic-bezier(.2,.9,.3,1);}
    @keyframes kcSlideInR{from{transform:translateX(70px);opacity:0;}to{transform:none;opacity:1;}} @keyframes kcSlideInL{from{transform:translateX(-70px);opacity:0;}to{transform:none;opacity:1;}}
    .kc-table tr.kc-row-flash td{animation:kcRowFlash 1.6s ease;} @keyframes kcRowFlash{0%,40%{background:#FFF6D6;}100%{background:transparent;}}
    .kc-modal{position:relative;}
    .kc-done-ov{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:rgba(240,250,245,.88);backdrop-filter:blur(2px);border-radius:inherit;animation:kcDoneIn .25s ease;}
    .kc-done-ov .ck{width:64px;height:64px;border-radius:50%;background:linear-gradient(135deg,#1AA884,#0F6E62);color:#fff;font-size:34px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 14px 30px -12px rgba(15,110,98,.8);animation:kcPop .4s cubic-bezier(.3,1.7,.5,1);}
    .kc-done-ov b{font-size:18px;color:#0A5440;} .kc-done-ov small{font-size:13px;color:#0E6B4E;font-weight:800;}
    @keyframes kcDoneIn{from{opacity:0;}to{opacity:1;}} @keyframes kcPop{from{transform:scale(0);}to{transform:scale(1);}}
    .kc-prevdone{display:flex;align-items:center;gap:8px;margin:0 16px 4px;padding:8px 12px;border-radius:10px;background:#E1F5EE;color:#0A5440;font-size:12.5px;font-weight:700;transition:opacity .5s, transform .5s;animation:kcSlideInR .35s ease;} .kc-prevdone .ck{width:20px;height:20px;border-radius:50%;background:#1D9E75;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:12px;} .kc-prevdone.hide{opacity:0;transform:translateY(-6px);}
    /* 案件共有（2026-11-08） */
    .kc-cs-btn{background:#fff;}
    .kcs-bg{position:fixed;inset:0;background:rgba(10,30,22,.45);z-index:9500;display:flex;align-items:flex-start;justify-content:center;padding:40px 14px;overflow:auto;}
    .kcs{background:#fff;border-radius:18px;width:min(760px,100%);box-shadow:0 24px 60px -20px rgba(0,0,0,.5);display:flex;flex-direction:column;}
    .kcs-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 18px;border-bottom:1px solid #E1E9E5;} .kcs-h b{font-size:16px;} .kcs-h small{color:#6A7A72;font-size:12px;}
    .kcs-b{padding:12px 18px;display:flex;flex-direction:column;gap:10px;max-height:70vh;overflow:auto;}
    .kcs-f{display:grid;grid-template-columns:200px 1fr;gap:10px;align-items:center;font-size:13px;} .kcs-f > div{display:flex;gap:6px;} .kcs-f input{flex:1;}
    @media (max-width:640px){ .kcs-f,.kcs-g{grid-template-columns:1fr !important;} }
    .kcs-g{display:grid;grid-template-columns:200px 1fr;gap:10px;font-size:13px;} .kcs-g > div{display:flex;flex-wrap:wrap;gap:6px;}
    .kcs-opt{display:inline-flex;align-items:center;gap:5px;border:1px solid #DCE6E1;border-radius:99px;padding:3px 10px;font-size:12px;cursor:pointer;} .kcs-opt:has(input:checked){background:#E1F5EE;border-color:#1D9E75;color:#0A5440;font-weight:700;}
    .kcs-foot{display:flex;align-items:center;gap:10px;padding:12px 18px;border-top:1px solid #E1E9E5;} .kcs-foot .note{flex:1;font-size:12px;}
    .nm-allcard{background:linear-gradient(135deg,#E9F7F1,#fff);border-color:#9FD5BF;}
    .nm-namecard.multi{border-color:#9FD5BF;box-shadow:0 0 0 3px rgba(29,158,117,.08);} .nm-card-who{font-size:11px;color:#6A7A72;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    /* リストのカードを重ねて割り振る（2026-11-08） */
    #nmBody .nm-lcard[draggable="true"]{cursor:grab;} .nm-lcard.nm-ins-l{box-shadow:-6px 0 0 -1px #1D9E75;} .nm-lcard.nm-ins-r{box-shadow:6px 0 0 -1px #1D9E75;} .nm-lcard.nm-drag{opacity:.45;transform:scale(.98);} .nm-lcard.nm-drop{outline:3px dashed #1D9E75;outline-offset:3px;background:#F0FBF6;}
    .nm-mg-bg{position:fixed;inset:0;background:rgba(10,30,22,.45);z-index:9500;display:flex;align-items:center;justify-content:center;padding:16px;}
    .nm-mg{background:#fff;border-radius:16px;width:min(560px,100%);padding:16px 18px;display:flex;flex-direction:column;gap:12px;box-shadow:0 24px 60px -20px rgba(0,0,0,.5);} .nm-mg > b{font-size:16px;}
    .nm-mg-flow{display:grid;grid-template-columns:1fr auto 1fr;gap:10px;align-items:center;} .nm-mg-flow .f{border:1px solid #E1E9E5;border-radius:12px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;} .nm-mg-flow .f.to{border-color:#1D9E75;background:#F0FBF6;} .nm-mg-flow small{font-size:10.5px;color:#8FA39A;} .nm-mg-flow span{font-weight:800;font-size:13px;} .nm-mg-flow em{font-style:normal;font-size:11.5px;color:#6A7A72;} .nm-mg-flow .ar{font-size:20px;color:#1D9E75;font-weight:800;}
    .nm-mg-opt{display:flex;flex-direction:column;gap:6px;font-size:13px;background:#F7FAF8;border-radius:12px;padding:10px 12px;} .nm-mg-opt span{font-weight:800;} .nm-mg-opt label{display:flex;gap:6px;align-items:center;cursor:pointer;}
    .nm-mg-foot{display:flex;justify-content:flex-end;gap:8px;}
    /* 「…」のメニューを開いたカードを、ほかのカード（空の枠など）より前に出す（2026-11-09 田中さん「重なっている」） */
    .nm-lcard{position:relative;} .nm-lcard:has(.nm-kmenu:not([hidden])){z-index:30;} .nm-kmenu{z-index:40;} .nm-slotcard{z-index:0;}
    .kc-src-list i{font-style:normal;} .kc-src-list .kc-src-sep{margin:0 3px;color:#9DB3A9;font-weight:700;}
    .nm-delgo{color:#B4441F !important;border-color:#F0C9B8 !important;} .nm-delgo:hover{background:#FDEBE3 !important;}
    .nm-slotcard{border-style:dashed !important;opacity:.8;background:#FAFCFB;} .nm-slotcard .nm-zan-n{color:#9DB3A9;}
    .nm-folder{background:linear-gradient(135deg,#F4F8FF,#fff);border-color:#B5D4F4;min-width:0;max-width:100%;overflow:hidden;} .nm-folder .nm-card-who{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:0;min-width:100%;} .nm-card.nm-empty{opacity:.7;border-style:dashed;}
    /* グループ：配る前のリードとメンバー（2026-11-08） */
    .gd-pool{border:2px solid #9FC5F0;border-radius:14px;padding:14px 16px;background:#fff;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;margin-top:10px;} .gd-pool.hot{background:#F0F6FF;border-style:dashed;}
    @media (max-width:900px){ .gd-pool{grid-template-columns:1fr;} }
    .gd-lb{font-size:12px;color:#6A7A72;} .gd-big{display:flex;align-items:baseline;gap:8px;} .gd-big b{font-size:30px;font-weight:800;color:#14231D;} .gd-big span{font-size:12px;color:#6A7A72;}
    .gd-src{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;} .gd-src span{font-size:11.5px;padding:2px 8px;border-radius:7px;background:#E6F1FB;color:#0C447C;} .gd-src .none{background:#F1F5F3;color:#8FA39A;}
    .gd-open{font:inherit;font-size:11.5px;padding:2px 8px;border-radius:7px;background:#E6F1FB;color:#0C447C;border:1px solid transparent;cursor:pointer;} .gd-open:hover{border-color:#378ADD;background:#fff;} .gd-open.all{background:#0C447C;color:#fff;font-weight:700;} .gd-open.mini{margin-left:auto;background:#F1F5F3;color:#0E6B4E;}
    .gd-grab{margin-top:10px;display:inline-flex;font-size:12px;padding:5px 10px;border-radius:9px;border:1.5px dashed #378ADD;color:#185FA5;cursor:grab;}
    .gd-f{display:flex;flex-direction:column;gap:8px;} .gd-f .r{display:flex;gap:6px;flex-wrap:wrap;align-items:center;} .gd-f .r small{width:84px;color:#6A7A72;font-size:12px;}
    .gd-pill{font:inherit;font-size:12px;padding:3px 10px;border-radius:99px;border:1px solid #D5E0DA;background:#fff;cursor:pointer;} .gd-pill.on{background:#E1F5EE;color:#0A5440;border-color:#1D9E75;font-weight:700;}
    .gd-f .act{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:4px;} .gd-f .act input{width:80px;border:1px solid #D5E0DA;border-radius:8px;padding:5px 8px;font:inherit;}
    .gd-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px;margin-top:8px;}
    .gd-m{border:1px solid #E1E9E5;border-radius:14px;padding:10px 12px;background:#fff;display:flex;flex-direction:column;gap:6px;} .gd-m[draggable="true"]{cursor:grab;} .gd-m.zero{opacity:.75;} .gd-m.hot{border:2px dashed #1D9E75;background:#F0FBF6;}
    .gd-m .t{display:flex;align-items:center;gap:6px;} .gd-m .t b{font-weight:800;} .gd-m .t small{margin-left:auto;font-size:11px;color:#8FA39A;}
    .gd-m .z{display:flex;align-items:baseline;gap:6px;} .gd-m .z b{font-size:22px;font-weight:800;color:#0E6B4E;} .gd-m .z span{font-size:11.5px;color:#6A7A72;}
    .gd-m .bar{height:6px;border-radius:99px;background:#EEF3F0;overflow:hidden;} .gd-m .bar i{display:block;height:100%;background:#1D9E75;}
    .gd-m .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;} .gd-m .tag{font-size:11px;padding:1px 7px;border-radius:6px;background:#F1F5F3;color:#4F6158;}
    .gd-foot{margin-top:12px;font-size:12px;color:#6A7A72;border-top:1px solid #E1E9E5;padding-top:10px;}
    /* 最後のメモ：だれが・いつ（2026-11-07） */
    .kc-lastmemo .kc-lm-prev{font-size:10.5px;color:#8FA39A;} .kc-lastmemo .kc-lm-who.old{background:#F1F5F3;color:#6A7A72;}
    .kc-lastmemo .kc-lm-who{display:inline-block;font-size:10.5px;font-weight:800;color:#0E6B4E;background:#E1F5EE;border-radius:5px;padding:0 5px;margin-right:4px;}
    /* 80コールまでは鍵のかかったタブ（2026-11-07） */
    .cl-cat.locked{opacity:.55;border-style:dashed;cursor:not-allowed;} .cl-cat.locked .cl-ccnt{background:#FFF1DC;color:#7A3F00;}
    /* LINEリストの利用中ATS（トークの上）（2026-11-05） */
    .kc-ats{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:10px 0 4px;padding:10px 12px;border-radius:12px;background:linear-gradient(135deg,#E9F9EE,#F4FCF6);border:1px solid #9FDDB4;}
    .kc-ats .tag{font-size:10.5px;font-weight:800;color:#fff;background:#06C755;border-radius:6px;padding:1px 7px;}
    .kc-ats .l{font-size:12px;font-weight:700;color:#2F6B45;} .kc-ats b{font-size:15px;color:#14231D;} .kc-ats .none{font-size:12px;font-weight:600;color:#8FA39A;}
    /* 会社情報：左の別パネル（おすすめ日程パネルの左版） */
    .kc-copanel{position:fixed;top:80px;left:24px;width:290px;height:calc(100vh - 110px);max-height:none;overflow:auto;background:#ffffff;border:1px solid #d5e3dd;border-radius:14px;box-shadow:0 18px 48px rgba(20,40,30,.28);z-index:9300;padding:16px;}
    .kc-copanel .kc-slot-h{font-weight:700;color:#0d5b47;font-size:15px;margin-bottom:10px;}
    @media (max-width:1200px){ .kc-copanel{display:none;} }
    .kc-dock{position:fixed;right:16px;bottom:16px;z-index:60;width:280px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #d7e5dd;border-radius:14px;box-shadow:0 14px 40px -16px rgba(13,91,71,.5);display:none;overflow:hidden;}
    .kc-dock.on{display:block;}
    .kc-dock-h{display:flex;align-items:center;justify-content:space-between;padding:9px 12px;background:#eaf5ef;color:#0d5b47;font-size:12px;font-weight:700;}
    .kc-dock-clear{border:none;background:transparent;color:#5b7a6d;font-size:11px;cursor:pointer;}
    .kc-dock-clear:hover{color:#0d5b47;text-decoration:underline;}
    .kc-dock-list{max-height:40vh;overflow:auto;padding:8px;display:flex;flex-direction:column;gap:6px;}
    .kc-chip{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:9px;border:1px solid #e6ece9;background:#fff;font-size:12px;}
    .kc-chip.draft{border-style:dashed;cursor:pointer;}
    .kc-chip.draft:hover{border-color:#1d9e75;background:#f6fbf8;}
    .kc-chip.done{border-color:#cbe7d8;background:#f4faf7;}
    .kc-chip-co{font-weight:600;color:#1f2a26;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1 1 auto;min-width:0;}
    .kc-chip-r{color:#217a54;white-space:nowrap;flex:0 0 auto;}
    .kc-chip.draft .kc-chip-r{color:#8a9a92;}
    .kc-chip-x{border:none;background:transparent;color:#b6c3bc;cursor:pointer;font-size:12px;flex:0 0 auto;}
    .kc-chip-x:hover{color:#e05a5a;}
    @media(max-width:720px){.kc-two{flex-direction:column;}.kc-two-co,.kc-two-l{border-right:none;border-bottom:1px solid #e6ece9;padding-right:0;padding-bottom:12px;max-height:38vh;}}
    /* 表は内容にあわせて広げ、途中で切らずに全部見えるようにする（必要なら横スクロール） */
    /* 表は1画面に収める。縦は表の中だけスクロールし、見出しは残す。 */
    .kc-table{table-layout:auto;width:100%;}
    .kc-table th{white-space:nowrap;position:sticky;top:0;background:#fff;z-index:2;box-shadow:0 1px 0 #e6ece9;}
    /* 会社名は省略せず全部出す。長ければ折り返す。 */
    .kc-table td{overflow:visible;text-overflow:clip;white-space:nowrap;}
    .kc-table td.kc-co,.kc-table th.kc-co{white-space:normal;word-break:break-word;min-width:220px;}
    .kc-tablewrap{overflow:auto;max-height:calc(100vh - 210px);}
    .kc-tablewrap table{margin:0;}
    /* 「かける」の画面自体もはみ出さないようにする */
    /* 「かける」は1画面に収める。表の中だけが縦に動く。 */
    #call.kc-pane{display:flex;flex-direction:column;height:calc(100vh - 96px);min-height:0;overflow:hidden;}
    #call.kc-pane #clTable{flex:1;min-height:0;display:flex;flex-direction:column;}
    #call.kc-pane #clTable > .kc-tablewrap{flex:1;min-height:0;max-height:none;}
    /* リスト管理：カード一覧 */
    .kc-lists-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;margin-top:6px;}
    #asCards .kc-lists-grid-in{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;width:100%;}
    .kc-list-card{position:relative;background:#fff;border:1.5px solid #e6ece9;border-radius:14px;padding:16px 16px 14px;cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .12s;}
    .kc-list-card:hover{border-color:#bfe0cf;box-shadow:0 8px 22px -12px rgba(33,122,84,.35);transform:translateY(-2px);}
    .kc-list-del{position:absolute;top:10px;right:10px;width:26px;height:26px;border-radius:999px;border:none;background:transparent;color:#b6c3bc;font-size:13px;line-height:1;cursor:pointer;display:grid;place-items:center;transition:background .15s,color .15s;}
    .kc-list-del:hover{background:#fbe9e9;color:#e05a5a;}
    .kc-list-name{font-size:14px;font-weight:700;color:#1f2a26;line-height:1.45;padding-right:24px;margin-bottom:12px;}
    .kc-list-meta{display:flex;flex-wrap:wrap;gap:6px;}
    .kc-list-chip{font-size:11px;color:#5b7a6d;background:#f4f7f5;border-radius:6px;padding:3px 8px;}
    .kc-list-chip.done{color:#217a54;background:#eaf5ef;}
    .kc-list-chip.rest{color:#8a5a2b;background:#fbf3e8;}
    /* メンバーカード（第1階層）：名前だけ。全員が1画面に収まるようにする */
    #asCards .kc-mem-grid{display:flex !important;flex-wrap:wrap;gap:12px;width:100%;}
    #asCards .kc-mem-grid > .kc-mem-card{flex:0 0 calc(20% - 10px);max-width:calc(20% - 10px);}
    @media (max-width:1100px){ #asCards .kc-mem-grid > .kc-mem-card{flex-basis:calc(25% - 9px);max-width:calc(25% - 9px);} }
    @media (max-width:820px){ #asCards .kc-mem-grid > .kc-mem-card{flex-basis:calc(33.333% - 8px);max-width:calc(33.333% - 8px);} }
    #asCards .kc-mem-card{position:relative;display:flex;align-items:center;justify-content:center;text-align:center;
      min-height:64px;padding:12px;background:#fff;border:1.5px solid #e6ece9;border-radius:12px;
      cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .12s;}
    .kc-mem-hide{position:absolute;top:5px;right:5px;width:22px;height:22px;border:none;background:transparent;
      color:#c3cec8;font-size:12px;line-height:1;border-radius:999px;cursor:pointer;display:grid;place-items:center;opacity:0;transition:opacity .12s;}
    #asCards .kc-mem-card:hover .kc-mem-hide{opacity:1;}
    .kc-mem-hide:hover{background:#fbe9e9;color:#e05a5a;}
    .kc-mem-foot{margin-top:12px;font-size:12px;color:#6b7c74;display:flex;align-items:center;gap:10px;}
    .kc-mem-restore{border:1px solid #e6ece9;background:#fff;color:#0d5b47;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:600;cursor:pointer;}
    .kc-mem-restore:hover{background:#f4faf7;border-color:#1d9e75;}
    #asCards .kc-mem-card:hover{border-color:#bfe0cf;box-shadow:0 8px 20px -12px rgba(33,122,84,.35);transform:translateY(-2px);}
    .kc-mem-name{font-size:14px;font-weight:700;color:#1f2a26;line-height:1.35;}
    #asCards .kc-mem-add{border-style:dashed;}
    #asCards .kc-mem-add .kc-mem-name{font-weight:600;color:#5b7a6d;}
    #asCards .kc-mem-special{background:#f4faf7;border-color:#cfe6db;}
    #asCards .kc-mem-special .kc-mem-name{font-weight:600;color:#0d5b47;}
    .kc-mem-pick{margin-top:12px;padding:12px;border:1px solid #e6ece9;border-radius:12px;background:#fcfefe;display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
    .kc-mem-pick-h{width:100%;font-size:12px;font-weight:600;color:#5b7a6d;}
    .kc-mem-pick-b{border:1px solid #e6ece9;background:#fff;color:#1f2a26;border-radius:9px;padding:7px 12px;font-size:13px;cursor:pointer;}
    .kc-mem-pick-b:hover{border-color:#1d9e75;background:#f4faf7;}
    #asCards .kc-mem-head{display:flex;align-items:center;gap:12px;margin-bottom:14px;}
    .kc-rev-add{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:-6px 0 14px;font-size:13px;}
    .kc-rev-add select{font-size:13px;padding:6px 10px;border:1px solid #d7e0db;border-radius:8px;background:#fff;}
    #asCards .kc-mem-back{flex:0 0 auto;width:auto;min-height:0;height:auto;
      border:1px solid #e6ece9;background:#fff;color:#0d5b47;border-radius:9px;
      padding:6px 12px;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;margin:0;}
    #asCards .kc-mem-back:hover{background:#f4faf7;border-color:#1d9e75;}
    #asCards .kc-mem-title{font-size:14px;font-weight:700;color:#1f2a26;margin:0;}
    .kc-split{display:flex;flex-direction:column;gap:14px;}
    /* リスト作成の画面を見やすくする */
    [data-mk-pane="sf"] .sr-wrap{display:flex;gap:14px;align-items:flex-start;}
    [data-mk-pane="sf"] .sr-list{flex:0 0 240px;max-height:52vh;overflow:auto;}
    [data-mk-pane="sf"] .sr-right{flex:1;min-width:0;}
    [data-mk-pane="sf"] .sr-filters{max-height:44vh;overflow:auto;}
    [data-mk-pane="sf"] .sr-view{max-height:52vh;overflow:auto;}
    [data-mk-pane="sf"] .sr-actions{display:flex;gap:8px;align-items:center;}
    .kc-csv{border:1px solid #e6ece9;border-radius:12px;padding:14px 16px;margin-bottom:18px;background:#fcfefe;}
    .kc-csv-h{font-size:14px;font-weight:700;color:#0d5b47;margin-bottom:6px;}
    .kc-share-box{border:1px solid #e6ece9;border-radius:10px;padding:10px 12px;margin:10px 0;background:#fff;}
    .kc-share-head{display:flex;align-items:center;gap:10px;margin-bottom:8px;}
    .kc-share-lb{font-size:13px;font-weight:700;color:#0d5b47;}
    .kc-share-hint{font-size:12px;color:#6b7c74;}
    .kc-share-clear{margin-left:auto;border:1px solid #e6ece9;background:#fff;color:#5b7a6d;border-radius:8px;padding:4px 10px;font-size:12px;cursor:pointer;}
    .kc-share-clear:hover{border-color:#1d9e75;color:#0d5b47;}
    .kc-share{display:flex;flex-wrap:wrap;gap:8px;}
    .kc-filter-row{display:flex;gap:10px;align-items:flex-start;margin-bottom:8px;}
    .kc-filter-lb{font-size:12px;font-weight:600;color:#5b7a6d;min-width:74px;padding-top:6px;}
    .kc-n{opacity:.75;font-size:11px;}
    .kc-share-b{border:1px solid #e6ece9;background:#fff;color:#1f2a26;border-radius:999px;padding:6px 14px;font-size:13px;cursor:pointer;transition:all .12s;}
    .kc-share-b:hover{border-color:#1d9e75;background:#f4faf7;}
    .kc-share-b.on{background:#1d9e75;border-color:#1d9e75;color:#fff;font-weight:600;}
    .kc-cmt{max-width:320px;white-space:normal;word-break:break-word;color:#5b7a6d;font-size:12px;}
    .kc-split-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
    .kc-split-lb{font-size:12px;font-weight:600;color:#5b7a6d;min-width:110px;}
    .kc-split-opts{display:flex;flex-wrap:wrap;gap:10px;flex:1;min-width:0;}
    /* 実績の 日/週/月 タブ */
    .an-range{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px;}
    .an-range input[type=date]{border:1px solid #e6ece9;border-radius:8px;padding:5px 8px;font-size:13px;font-family:inherit;}
    .an-sep{font-size:12px;color:#8a9a93;margin:0 2px;}
    .an-clear{margin-top:12px;padding-top:10px;border-top:1px solid #eef3f0;display:flex;gap:10px;align-items:center;}
    .an-team{font-size:13px;font-weight:600;color:#0d5b47;background:#eaf5ef;border-radius:10px;padding:10px 14px;margin-bottom:14px;}
    .an-card{border:1px solid #e6ece9;border-radius:14px;padding:16px 18px;margin-bottom:16px;background:#fcfefe;}
    .an-h{font-size:15px;font-weight:700;color:#1f2a26;margin-bottom:12px;}
    .an-kpi{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px;}
    .an-k{flex:1;min-width:96px;border:1px solid #e6ece9;border-radius:10px;padding:8px 10px;background:#fff;text-align:center;}
    .an-kn{font-size:18px;font-weight:700;color:#0d5b47;font-variant-numeric:tabular-nums;}
    .an-kl{font-size:11px;color:#6b7c74;margin-top:2px;}
    .an-up{color:#217a54;font-weight:600;}
    .an-down{color:#c2603f;font-weight:600;}
    .an-eq{color:#8a9a93;}
    .an-cols{display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;}
    .an-col{flex:1;min-width:260px;}
    .an-t{font-size:12px;font-weight:700;color:#5b7a6d;margin:6px 0;}
    .an-funnel{font-size:12px;color:#1f2a26;background:#f4f7f5;border-radius:8px;padding:6px 10px;margin-bottom:6px;}
    .an-tb td,.an-tb th{padding:4px 8px;font-size:12px;}
    .an-n{text-align:right;font-variant-numeric:tabular-nums;}
    .an-bar{display:inline-block;width:70px;height:7px;background:#eef3f0;border-radius:4px;overflow:hidden;vertical-align:middle;}
    .an-bar i{display:block;height:100%;background:#1d9e75;}
    .an-ex{font-size:11px;color:#6b7c74;max-width:420px;white-space:normal;}
    .an-ul{margin:4px 0 0;padding-left:20px;font-size:12px;color:#1f2a26;}
    .an-ul li{margin-bottom:4px;}
    .kc-g-block{margin-bottom:10px;border:1px solid #e6ece9;border-radius:12px;padding:8px 12px;background:#fcfefe;}
    .kc-g-block table{width:100%;}
    .kc-g-title{font-size:13px;font-weight:700;color:#0d5b47;margin:0 0 4px;}
    .kc-g-team{background:#eaf5ef;border-color:#cfe6da;}
    .kc-grid th,.kc-grid td{padding:3px 8px;}
    .kc-g-now{background:#eaf5ef;}
    .kc-grid th.kc-g-now{background:#1d9e75;color:#fff;border-radius:6px 6px 0 0;}
    .kc-grid th.kc-g-now .kc-g-w{color:#dff2e8;}
    .kc-grid td.kc-g-now{font-weight:700;color:#0d5b47;}
    .kc-g-apo td{font-weight:700;}
    .kc-g-tot{background:#f4f7f5;font-weight:700;}
    .kc-g-title{font-size:13px;font-weight:700;color:#0d5b47;margin-bottom:6px;}
    .kc-grid th,.kc-grid td{text-align:center;padding:6px 8px;white-space:nowrap;}
    .kc-grid .kc-g-name{text-align:left;font-weight:600;position:sticky;left:0;background:#fff;z-index:1;}
    .kc-g-h{font-size:12px;line-height:1.2;}
    .kc-g-w{font-size:10px;color:#8a9a93;font-weight:400;}
    .kc-g-n{font-variant-numeric:tabular-nums;}
    .kc-g-sum td{font-weight:700;background:#f4f7f5;}
    .kc-period-tabs{display:inline-flex;gap:4px;background:#f4f7f5;border-radius:10px;padding:3px;margin-bottom:12px;}
    .kc-ptab{border:none;background:transparent;color:#5b7a6d;font-size:13px;font-weight:600;padding:6px 16px;border-radius:8px;cursor:pointer;}
    .kc-ptab.active{background:#1d9e75;color:#fff;}
    .kc-ptab:not(.active):hover{background:#eaf5ef;color:#0d5b47;}
    .lst-sum{font-size:13px;color:#0d5b47;font-weight:700;margin:2px 0 10px;}
    .kc-nur-line{margin-top:8px;padding-top:8px;border-top:1px solid #eef3f0;font-size:12px;color:#5a6b64;text-align:center;}
    .kc-nur-line b{font-size:15px;color:#0d5b47;font-weight:800;}
    .kc-nur-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px;}
    .kc-nur-card{background:#fff;border:1px solid #eef3f0;border-radius:12px;padding:10px 12px;text-align:center;}
    .kc-nur-name{font-size:12px;color:#5a6b64;font-weight:700;margin-bottom:2px;}
    .kc-nur-n{font-size:24px;font-weight:800;color:#0d5b47;line-height:1.1;}
    .kc-nur-lb{font-size:11px;color:#8a9a93;}
    .lst-wrap{overflow-x:auto;}
    .lst-tbl{border-collapse:collapse;width:100%;font-size:13px;}
    .lst-tbl th,.lst-tbl td{border-bottom:1px solid #eef3f0;padding:9px 12px;text-align:left;white-space:nowrap;}
    .lst-tbl th{background:#f4f7f5;color:#0d5b47;font-weight:700;font-size:12px;}
    .lst-tbl .lst-num{text-align:right;font-variant-numeric:tabular-nums;}
    .lst-name{font-weight:700;color:#1f2a26;}
    .lst-strong{font-weight:800;color:#0d5b47;}
    .lst-badge{margin-left:6px;font-size:10px;font-weight:600;padding:1px 7px;border-radius:6px;background:#e3f3ec;color:#0d5b47;}
    .lst-badge.k{background:#eef3f1;color:#5a6b64;}
    .lst-h{font-size:13px;font-weight:800;color:#0d5b47;margin:18px 0 8px;}
    .lst-owner{margin-left:8px;font-size:11px;font-weight:500;color:#8a9a93;}
    .lst-zero{color:#c3cec8;}
    .lst-total td{border-top:2px solid #dbe6e0;font-weight:800;background:#f7faf8;}
    .lst-mrow{cursor:pointer;}
    .lst-mrow:hover td{background:#f4f7f5;}
    .lst-caret{display:inline-block;width:14px;color:#1d9e75;font-size:11px;}
    .lst-detail>td{background:#fbfdfc;padding:6px 10px 12px;}
    .lst-sub{margin-left:14px;border-left:2px solid #e3f3ec;padding-left:10px;}
    .lst-sub .lst-tbl{font-size:12px;}
    .lst-sub .lst-tbl th{background:#eef5f1;}
    .kc-week-sec{margin-bottom:16px;}
    .kc-week-h{margin-top:0;}
    .kc-g-sec{font-size:13px;font-weight:800;color:#0d5b47;margin:14px 2px 6px;border-left:3px solid #1d9e75;padding-left:8px;}
    .kc-g-sub td{color:#7d8c86;font-size:11.5px;}
    /* 個別：メンバーごとのカード（幅が広いと2枚並ぶ） */
    .kc-cardgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(560px,1fr));gap:14px;margin-bottom:8px;}
    .kc-g-card{background:#fff;border:1px solid #e6ece9;border-radius:14px;box-shadow:0 2px 10px rgba(13,91,71,.06);padding:12px 14px;}
    .kc-g-card .kc-g-title{font-size:14px;font-weight:800;}
    .kc-g-card .kc-g-tsum{color:#7d8c86;font-weight:600;}
    .kc-g-card .kc-g-body{overflow-x:auto;}
    @media (max-width:640px){ .kc-cardgrid{grid-template-columns:1fr;} }
    /* 案A：セールス/インサイドの大カード。中に合計＋各メンバーの表を並べる */
    .kc-bigwrap{display:grid;grid-template-columns:repeat(auto-fit,minmax(600px,1fr));gap:16px;}
    .kc-bigcard{background:#fff;border:1px solid #dfeae5;border-radius:16px;box-shadow:0 3px 14px rgba(13,91,71,.07);padding:14px 16px;}
    .kc-bigcard-h{font-size:15px;font-weight:800;color:#0d5b47;border-left:4px solid #1d9e75;padding-left:10px;margin-bottom:10px;display:flex;align-items:center;gap:8px;}
    .kc-bigcard-c{font-size:12px;font-weight:600;color:#7d8c86;}
    .kc-bigcard-body{overflow-x:auto;}
    .kc-bigcard .kc-g-block{background:#fbfefd;}
    .kc-bigcard .kc-g-block.kc-mem{background:#fff;border-color:#eef3f0;}
    .kc-bigcard .kc-g-block.kc-g-team{background:#eaf5ef;border-color:#cfe6da;}
    @media (max-width:900px){ .kc-bigwrap{grid-template-columns:1fr;} }
    /* リスト別 */
    .kc-listgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:12px;}
    .kc-listcard{background:#fff;border:1px solid #e6ece9;border-radius:14px;box-shadow:0 2px 10px rgba(13,91,71,.06);padding:12px 14px;overflow-x:auto;}
    .kc-listcard-h{font-size:14px;font-weight:800;color:#0d5b47;margin-bottom:8px;display:flex;flex-direction:column;gap:2px;}
    .kc-listcard-sum{font-size:11.5px;font-weight:600;color:#7d8c86;}
    .fn-row{display:flex;gap:6px;align-items:stretch;overflow-x:auto;padding:2px 0;}
    .fn-step{flex:1 0 78px;background:#f6faf8;border-radius:10px;padding:8px 6px;text-align:center;position:relative;}
    .fn-step b{display:block;font-size:18px;font-weight:800;color:#20302b;}
    .fn-step span{display:block;font-size:10.5px;color:#7d8c86;}
    .fn-step i{display:block;font-size:10.5px;color:#1d9e75;font-style:normal;font-weight:700;min-height:14px;}
    .kc-fn-range{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;font-size:12px;color:#5b7a6d;}
    .kc-fn-range input[type=date]{border:1px solid #d7ded9;border-radius:8px;padding:5px 8px;font-size:12px;}
    .apo-row td{background:#fbfefd;}
    .st-chip{display:inline-block;font-size:10.5px;font-weight:700;border-radius:6px;padding:2px 7px;}
    .st-chip.none{background:#f4f5f4;color:#9aa39d;}
    .st-chip.apo{background:#eef2ff;color:#5b6be0;}
    .st-chip.ok{background:#e6f7ef;color:#1d9e75;}
    .st-chip.kpi{background:#e3f2fd;color:#1976d2;}
    .st-chip.mid{background:#fff3e0;color:#e65100;}
    .st-chip.won{background:#0d5b47;color:#fff;}
    .kc-grp-box{margin-top:18px;padding-top:14px;border-top:1px solid #eef3f0;}
    .kc-grp-h{font-size:13px;font-weight:800;color:#0d5b47;margin-bottom:8px;}
    .kc-grp-list{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px;}
    .kc-grp-chip{display:inline-flex;align-items:center;gap:6px;background:#f2f8f5;border:1px solid #dfeae5;border-radius:999px;padding:5px 10px;font-size:12.5px;color:#0d5b47;}
    .kc-grp-chip i{font-style:normal;font-size:11px;color:#7d8c86;background:#fff;border-radius:999px;padding:1px 7px;}
    .kc-grp-chip button{border:0;background:transparent;cursor:pointer;color:#7d8c86;font-size:12px;padding:0 2px;}
    .kc-grp-chip button:hover{color:#0d5b47;}
    .kc-grp-detail{margin-top:6px;display:flex;flex-direction:column;gap:3px;}
    .kc-grp-line{font-size:11.5px;color:#5b7a6d;}
    .kc-grp-line b{color:#0d5b47;}
    .kc-grp-add{border:1px dashed #cfe0d8;background:#fff;color:#0d5b47;border-radius:999px;padding:5px 12px;font-size:12.5px;cursor:pointer;}
    .kc-list-grp{margin-top:6px;}
    .kc-list-chip.grp{background:#e6f7ef;color:#0d5b47;border-color:#cfe6da;font-weight:700;}
    .kc-list-chip.nogrp{background:#f4f5f4;color:#9aa39d;}
    .kc-list-grp select{width:100%;border:1px solid #e2eae6;border-radius:8px;padding:4px 6px;font-size:11.5px;color:#20302b;background:#fff;}
    @media (max-width:640px){ .kc-listgrid{grid-template-columns:1fr;} }
    /* 設定・管理タブ */
    .kc-admin{display:grid;grid-template-columns:1fr 1fr;gap:14px;}
    .kc-adcard{background:#fff;border:1px solid #e6ece9;border-radius:14px;padding:14px 16px;box-shadow:0 2px 10px rgba(13,91,71,.05);}
    .kc-adcard h3{margin:0 0 6px;font-size:15px;color:#0d5b47;font-weight:800;}
    .kc-adrow{display:flex;gap:10px;align-items:center;font-size:13px;padding:5px 0;border-top:1px solid #f0f4f2;}
    .kc-adrow:first-of-type{border-top:0;}
    .kc-adk{flex:0 0 130px;color:#7d8c86;font-size:12px;}
    @media (max-width:900px){ .kc-admin{grid-template-columns:1fr;} }
    /* プロセス */
    .kc-proc{background:#fff;border:1px solid #e6ece9;border-radius:14px;padding:14px 16px;box-shadow:0 2px 10px rgba(13,91,71,.05);overflow-x:auto;}
    .kc-proc-head{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:10px;}
    .kc-proc-head input[type=month]{border:1px solid #d7ded9;border-radius:8px;padding:6px 8px;}
    .proc-week:hover{background:#f2f8f5;}
    .proc-caret{display:inline-block;width:12px;color:#1d9e75;}
    .proc-day td{background:#fbfefd;font-size:12px;}
    /* 実績タブの段組み：上段＝全体/個別＋アポ、下段＝日週月 */
    .kc-st-row{display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:6px;}
    .kc-st-row .kc-period-tabs{margin-bottom:0;}
    #stPeriod{margin-top:2px;}
    @media (max-width:640px){ .kc-st-row{gap:8px;} }
    /* ===== スマホ対応（kincall） ===== */
    @media (max-width:760px){
      /* 左サイドバーを下部バーに畳むとき、各項目が .side-wrap で包まれていて崩れるのを直す */
      .kc-side .side-wrap{ display:contents; }
      .kc-side .side-app-tag{ display:none; }
      .kc-side .side-app-ico{ width:19px; height:19px; }
      .kc-side-brand{ display:none; }
      .main{ min-width:0; }
      .topbar{ position:sticky; top:0; z-index:30; }
      .kc-brand .kc-sub{ display:none; }
      /* 広い表・グリッドは横スクロールにして見えるように */
      #clStats, .kc-tablewrap, .kc-two, .an-wrap{ overflow-x:auto; -webkit-overflow-scrolling:touch; }
      .kc-cardgrid, .kc-bigwrap, .kc-listgrid{ grid-template-columns:1fr; }
      .kc-bigcard, .kc-listcard, .kc-g-card{ overflow-x:auto; }
      /* タブ類は横スクロールで全部触れるように */
      .kc-period-tabs, .kc-st-row{ overflow-x:auto; -webkit-overflow-scrolling:touch; flex-wrap:nowrap; }
      .kc-ptab{ flex:0 0 auto; }
      /* 実績の日付列が詰まりすぎないように最小幅 */
      .kc-grid th, .kc-grid td{ white-space:nowrap; }
      /* デイリー目標・出勤管理・トーク：はみ出す表は横スクロール、入力欄は折り返す */
      #dgTableWrap, #clDailyWrap, #scCal, #scTotals{ overflow-x:auto; -webkit-overflow-scrolling:touch; max-width:100%; }
      .kc-pane[data-p="daily"] .kc-input, .kc-pane[data-p="shifts"] .kc-input{ max-width:100% !important; }
      .kc-pane[data-p="daily"] label, .kc-pane[data-p="shifts"] label{ flex-wrap:wrap; }
      #dgText{ width:100%; box-sizing:border-box; }
      .tk-cols{ flex-direction:column; grid-template-columns:1fr !important; }
      .tk-side, .tk-main, .tk-prev{ width:auto !important; max-width:100% !important; }
    }
    .kc-g-title{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:none;border:0;cursor:pointer;padding:2px 0;margin:0 0 4px;font-family:inherit;font-size:13px;font-weight:700;color:#0d5b47;}
    .kc-g-title:hover .kc-g-tname{color:#0b7a5e;}
    .kc-g-chev{display:inline-flex;color:#1d9e75;transition:transform .15s ease;}
    .kc-g-block.kc-g-collapsed .kc-g-chev{transform:rotate(-90deg);}
    .kc-g-block.kc-g-collapsed .kc-g-body{display:none;}
    .kc-g-tname{flex:none;color:#0d5b47;}
    .kc-g-tsum{margin-left:auto;font-size:11px;font-weight:600;color:#5b7a6d;font-variant-numeric:tabular-nums;}
    .kc-g-rate td{color:#0F6E56;background:#f6fbf9;font-variant-numeric:tabular-nums;}
    .kc-g-rate .kc-g-name{color:#0F6E56;}
    .kc-g-rate.kc-g-rate-top td{border-top:2px solid #d6efe2;}
    .kc-hist-edit{margin-left:auto;background:none;border:0;color:#1d9e75;font-size:11px;cursor:pointer;padding:0 2px;text-decoration:underline;}
    .kc-hist-edit:hover{color:#0b7a5e;}
    .kc-stage-only{margin-left:8px;font-size:12px;padding:4px 10px;}
    .an-card-all{border:2px solid #1d9e75;background:#f6fbf9;}
    .an-card-all .an-h{color:#0d5b47;}
    .kc-apo-done{background:#f2f8f5;color:#5b7a6d;}
    .kc-apo-done .kc-co{color:#0d5b47;}
    .kc-apo-sep td{background:#e8f5ef;color:#0d5b47;font-weight:700;font-size:12px;padding:6px 10px;border-top:2px solid #1d9e75;}
    .kc-apo-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:10px;background:#1d9e75;color:#fff;font-size:11px;font-weight:700;vertical-align:middle;}
    .kc-user-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:10px;background:#0d5b47;color:#fff;font-size:11px;font-weight:700;vertical-align:middle;}
    .kc-lost-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:10px;background:#e9edeb;color:#6b7a74;font-size:11px;font-weight:700;vertical-align:middle;}
    .kc-dead-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:10px;background:#fbe7e6;color:#a32d2d;font-size:11px;font-weight:700;vertical-align:middle;}
    .kc-from-badge{display:inline-block;margin-top:5px;padding:2px 8px;border-radius:8px;background:#e3f3ec;color:#0d5b47;font-size:11px;font-weight:600;}
    .kc-allhit{margin-top:12px;}
    .kc-allhit-d summary{cursor:pointer;font-size:13px;color:#0d5b47;padding:8px 10px;background:#f4f9f6;border:1px solid #e3f0ea;border-radius:10px;}
    .kc-allhit-d[open] summary{margin-bottom:8px;}
    .kc-mail-big{margin-top:4px;font-size:13px;}
    .kc-mail-big a{color:#1d9e75;text-decoration:none;}
    .kc-mail-big a:hover{text-decoration:underline;}
    .kc-list-hidden{opacity:.62;}
    .kc-list-chip.hid{margin-left:8px;background:#fdf0d6;color:#a5751a;}
    .kc-list-hide{margin-left:8px;font-size:11.5px;padding:4px 8px;border:1px solid #d7e0db;border-radius:8px;background:#fff;color:#5a6b64;cursor:pointer;}
    .kc-list-hide:hover{background:#f4f7f5;}
    .kc-jobflt{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 4px 2px;font-size:12.5px;color:#5a6b64;}
    .kc-jobflt-lb{font-weight:700;color:#0d5b47;}
    .kc-jobflt select,.kc-jobflt input{font-size:12.5px;padding:4px 8px;border:1px solid #d7e0db;border-radius:8px;background:#fff;}
    .kc-jobflt input{width:70px;text-align:center;}
    .kc-temp-badge{display:inline-block;margin-left:6px;width:18px;height:18px;line-height:18px;text-align:center;border-radius:50%;font-size:11px;font-weight:800;vertical-align:middle;}
    .kc-temp-A{background:#dff3ea;color:#0d5b47;}
    .kc-temp-B{background:#fdf0d6;color:#a5751a;}
    .kc-temp-C{background:#fbe7e6;color:#a32d2d;}
    .kc-reason{margin:6px 0 2px;}
    .kc-reason-chips{display:flex;flex-wrap:wrap;gap:6px;}
    .kc-reason-chip{border:1px solid #cfe0d9;background:#fff;color:#1f2a26;border-radius:999px;padding:5px 12px;font-size:12px;cursor:pointer;transition:all .12s;}
    .kc-reason-chip:hover{background:#eef7f2;border-color:#5DCAA5;}
    .kc-reason-wrap{position:relative;display:inline-flex;align-items:center;}
    .kc-reason-wrap .kc-reason-x{display:none;position:absolute;top:-6px;right:-6px;width:16px;height:16px;line-height:14px;
      border-radius:50%;border:1px solid #e0c9c7;background:#fff;color:#a32d2d;font-size:11px;cursor:pointer;padding:0;text-align:center;}
    .kc-reason-wrap:hover .kc-reason-x{display:block;}
    .kc-reason-add{border:1px dashed #cfe0d9;background:#fff;color:#0d5b47;border-radius:999px;padding:5px 12px;font-size:12px;cursor:pointer;font-weight:600;}
    .kc-reason-add:hover{background:#eef7f2;border-color:#5DCAA5;}
    .kc-imp-log{margin:-8px 0 16px;border:1px solid #e6ece9;border-radius:10px;overflow:hidden;}
    .kc-imp-head{background:#eef7f2;color:#0d5b47;font-weight:700;font-size:12px;padding:8px 12px;}
    .kc-imp-list{max-height:220px;overflow:auto;background:#fff;}
    .kc-imp-row{display:flex;gap:8px;align-items:baseline;padding:6px 12px;border-top:1px solid #f0f4f2;font-size:12px;}
    .kc-imp-mark{width:14px;font-weight:800;}
    .kc-imp-row.ok .kc-imp-mark{color:#1d9e75;}
    .kc-imp-row.ng .kc-imp-mark{color:#a32d2d;}
    .kc-imp-row.skip .kc-imp-mark{color:#a6afaa;}
    .kc-imp-name{font-weight:600;color:#1f2a26;flex:0 0 auto;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .kc-imp-st{color:#5b7a6d;}
    .kc-slotpanel{position:fixed;top:80px;right:24px;width:280px;height:calc(100vh - 110px);max-height:none;overflow:auto;background:#ffffff;opacity:1;border:1px solid #d5e3dd;border-radius:14px;box-shadow:0 18px 48px rgba(20,40,30,.28);z-index:9300;padding:16px;}
    .kc-slot-h{font-weight:700;color:#0d5b47;font-size:15px;margin-bottom:10px;}
    .kc-slot-sub{font-weight:500;color:#5b7a6d;font-size:11px;}
    .kc-slot-tgt{font-size:11px;color:#5b7a6d;margin-bottom:10px;}
    .kc-slot-item{display:block;width:100%;text-align:left;border:1.5px solid #cfe0d9;background:#ffffff;border-radius:10px;padding:11px 13px;margin-bottom:9px;cursor:pointer;transition:all .12s;}
    .kc-slot-item:hover{border-color:#1d9e75;background:#f4faf7;}
    .kc-slot-item.best{border-color:#1d9e75;background:#eaf7f1;}
    .kc-slot-item.picked{border-color:#0d5b47;box-shadow:0 0 0 2px #5DCAA5 inset;}
    .kc-slot-when{font-weight:700;color:#12241d;font-size:15px;}
    .kc-slot-badge{background:#1d9e75;color:#fff;font-size:10px;font-weight:700;padding:1px 6px;border-radius:8px;margin-left:4px;}
    .kc-slot-free{font-size:12px;color:#2c3a35;margin-top:5px;}
    .kc-slot-wk{font-size:11px;font-weight:700;color:#0d5b47;background:#eef7f2;border-radius:6px;padding:3px 8px;margin:4px 0 8px;display:inline-block;}
    .kc-slot-ampm{font-size:11px;font-weight:700;color:#1d9e75;}
    .kc-apo{margin:10px 0 6px;padding:12px 14px;border:1.5px solid #1d9e75;border-radius:12px;background:#f6fbf9;}
    .kc-apo-h{font-weight:700;color:#0d5b47;font-size:14px;margin-bottom:8px;}
    .kc-apo-sub{display:block;font-weight:500;color:#5b7a6d;font-size:11px;margin-top:2px;}
    .kc-apo-grid{display:grid;grid-template-columns:76px minmax(0,1fr);gap:7px 10px;align-items:center;}
    .kc-apo-lb{font-size:12px;color:#5b7a6d;}
    .kc-apo-when{display:flex;gap:6px;flex-wrap:wrap;}
    .kc-apo-when input[type=date]{flex:1 1 140px;min-width:0;}
    .kc-apo-when select{flex:0 0 auto;width:auto;}
    .kc-apo-free{font-size:12px;color:#5b7a6d;line-height:1.5;}
    .kc-apo-free.ok{color:#0d5b47;}
    .kc-apo-free.warn{color:#a35a0b;}
    .kc-slot-other{font-size:11px;color:#5b7a6d;margin:6px 0 10px;}
    .kc-slot-tabs{display:flex;gap:4px;background:#eef7f2;border-radius:10px;padding:3px;margin-bottom:12px;}
    .kc-slot-tab{flex:1;border:0;background:transparent;border-radius:8px;padding:6px 0;font-size:13px;font-weight:600;color:#5b7a6d;cursor:pointer;}
    .kc-slot-tab.on{background:#ffffff;color:#0d5b47;box-shadow:0 1px 2px rgba(20,40,30,.12);}
    .kc-cal{border:1px solid #d5e3dd;border-radius:12px;padding:8px;margin-bottom:12px;}
    .kc-cal-nav{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;}
    .kc-cal-title{font-weight:700;color:#0d5b47;font-size:14px;}
    .kc-cal-mv{border:1px solid #cfe0d9;background:#fff;border-radius:8px;width:28px;height:26px;cursor:pointer;color:#0d5b47;font-size:16px;line-height:1;}
    .kc-cal-mv:disabled{opacity:.35;cursor:default;}
    .kc-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center;}
    .kc-cal-wd{font-size:11px;color:#5b7a6d;padding:2px 0;}
    .kc-cal-wd.sun,.kc-cal-d.sun{color:#c2483f;}
    .kc-cal-wd.sat,.kc-cal-d.sat{color:#2f6fae;}
    .kc-cal-d{border:0;background:transparent;border-radius:8px;height:30px;font-size:13px;color:#12241d;cursor:pointer;}
    .kc-cal-d:hover:not(:disabled){background:#eaf7f1;}
    .kc-cal-d.today{box-shadow:0 0 0 1.5px #5DCAA5 inset;}
    .kc-cal-d.on{background:#1d9e75;color:#fff;font-weight:700;}
    .kc-cal-d:disabled{color:#c4cdc9;cursor:default;}
    /* 獲得見込みインセンティブ（表彰状ふうの金色） */
    .kc-inc{margin:6px 0 8px;padding:8px 10px;border-radius:10px;text-align:center;cursor:pointer;
      background:linear-gradient(135deg,#fdf6e3 0%,#f7e7b6 45%,#fdf6e3 100%);
      border:1.5px solid #e0c469;box-shadow:inset 0 0 0 1px #fffdf6;}
    .kc-inc:hover{filter:brightness(1.03);box-shadow:inset 0 0 0 1px #fffdf6,0 4px 12px -6px rgba(122,92,16,.5);}
    .kc-inc-more{font-size:9px;color:#8a6d1f;opacity:.8;margin-top:2px;}
    .kc-inc-list{display:flex;flex-direction:column;gap:6px;margin-top:8px;max-height:60vh;overflow:auto;}
    .kc-inc-row{display:grid;grid-template-columns:88px 1fr;gap:8px;align-items:baseline;
      padding:8px 10px;border:1px solid #eef3f0;border-radius:10px;background:#fff;}
    .kc-inc-row .kc-inc-d{font-size:12px;color:#6b7a73;white-space:nowrap;}
    .kc-inc-row .kc-inc-co{font-size:13px;font-weight:700;color:#1f2a26;}
    .kc-inc-row .kc-inc-t{grid-column:2;font-size:11.5px;color:#8a9a93;}
    .asg-row{display:grid;grid-template-columns:1fr 180px 84px;gap:10px;align-items:center;
      padding:8px 10px;border:1px solid #eef3f0;border-radius:10px;background:#fff;}
    .asg-row .asg-info b{font-size:13px;color:#1f2a26;}
    .asg-row .asg-sel{font-size:12.5px;padding:6px 8px;border:1px solid #d7e0db;border-radius:8px;background:#fff;}
    .asg-row .asg-st{font-size:11px;color:#6b7a73;}
    @media (max-width:700px){ .asg-row{grid-template-columns:1fr;} }
    .late-list{display:flex;flex-direction:column;gap:6px;}
    .late-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
      padding:8px 10px;border:1px solid #eef3f0;border-radius:10px;background:#fff;}
    .late-name{font-size:13px;font-weight:700;color:#1f2a26;}
    .late-ctrl{display:flex;align-items:center;gap:8px;font-size:12.5px;color:#5a6b64;}
    .late-in{width:56px;padding:4px 6px;text-align:center;border:1px solid #d7e0db;border-radius:8px;}
    .late-minus{color:#a3402d;font-weight:700;font-size:12px;min-width:56px;}
    .late-st{font-size:11px;color:#6b7a73;}
    .rr-wrap{overflow-x:auto;}
    .rr-tbl{border-collapse:collapse;width:100%;font-size:12px;}
    .rr-tbl th,.rr-tbl td{border:1px solid #eef3f0;padding:6px 8px;text-align:left;vertical-align:middle;white-space:nowrap;}
    .rr-tbl th{background:#f4f7f5;color:#0d5b47;font-weight:700;font-size:11.5px;position:sticky;top:0;}
    .rr-tag{font-weight:700;color:#1f2a26;white-space:normal;min-width:150px;}
    .rr-weeks{white-space:nowrap;color:#6b7a73;}
    .rr-in{font-size:12px;padding:4px 6px;border:1px solid #d7e0db;border-radius:6px;background:#fff;}
    .rr-details>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;
      font-size:14px;font-weight:800;color:#0d5b47;padding:2px 0;}
    .rr-details>summary::-webkit-details-marker{display:none;}
    .rr-details>summary::before{content:"▸";color:#1d9e75;font-size:12px;transition:transform .15s;}
    .rr-details[open]>summary::before{transform:rotate(90deg);}
    .rr-summary-hint{font-size:11px;font-weight:500;color:#8a9a93;}
    .rr-details[open] .rr-summary-hint{display:none;}
    .rr-details .rr-wrap{max-height:52vh;overflow:auto;margin-top:6px;border:1px solid #eef3f0;border-radius:10px;}
    .kc-inc-lb{font-size:9.5px;font-weight:700;color:#8a6d1f;letter-spacing:.02em;line-height:1.3;}
    .kc-inc-rank{margin-left:5px;font-size:10px;color:#7a5c10;}
    .kc-inc-yen{font-size:20px;font-weight:800;color:#7a5c10;line-height:1.25;text-shadow:0 1px 0 #fffdf6;display:flex;align-items:center;justify-content:center;gap:2px;}
    .kc-inc-num{display:inline-block;}
    .kc-laurel{color:#c9a34e;flex:0 0 auto;}
    .kc-laurel.flip{transform:scaleX(-1);}
    .kc-inc.rank1 .kc-laurel{color:#d4af37;}
    .kc-inc.rank2 .kc-laurel{color:#9aa2a8;}
    .kc-inc.rank3 .kc-laurel{color:#c68642;}
    .kc-inc-sub{font-size:10px;color:#8a7a4a;}
    .kc-inc-late{font-size:10.5px;color:#8a6d1f;margin-top:3px;display:flex;align-items:center;justify-content:center;gap:4px;}
    .kc-inc-late .kc-latein{width:44px;padding:2px 4px;font-size:11px;text-align:center;border:1px solid #e0c469;border-radius:6px;background:#fffdf6;}
    .kc-inc-minus{color:#a3402d;font-weight:700;}
    .kc-inc.rank1{background:linear-gradient(135deg,#fff8dc 0%,#f0cf6b 45%,#fff8dc 100%);border-color:#d4af37;}
    .kc-inc.rank2{background:linear-gradient(135deg,#fafafa 0%,#dfe3e6 45%,#fafafa 100%);border-color:#b9c0c6;}
    .kc-inc.rank2 .kc-inc-yen,.kc-inc.rank2 .kc-inc-lb{color:#5d666d;}
    .kc-inc.rank3{background:linear-gradient(135deg,#fdf0e6 0%,#e8c19a 45%,#fdf0e6 100%);border-color:#c68642;}
    .kc-inc.rank3 .kc-inc-yen,.kc-inc.rank3 .kc-inc-lb{color:#7d4f22;}
    .kc-dcard.rank1{border-color:#d4af37;box-shadow:0 6px 18px -8px rgba(212,175,55,.7);}
    .kc-dcard.rank2{border-color:#b9c0c6;}
    .kc-dcard.rank3{border-color:#c68642;}
    @media (max-width:900px){ .kc-slotpanel{position:static;width:auto;height:auto;max-height:none;margin:10px 0;box-shadow:none;} }
    .kc-sum-user{color:#0d5b47;}
    .kc-sum-lost{color:#8a9691;}
    .kc-summary{display:flex;align-items:center;gap:10px;padding:8px 4px;font-size:13px;color:#0d5b47;}
    .kc-summary b{font-size:15px;}
    .kc-sum-apo{color:#0b7a5e;}
    .kc-sum-btn{margin-left:4px;font-size:12px;padding:3px 10px;border:1px solid #1d9e75;border-radius:8px;background:#fff;color:#1d9e75;cursor:pointer;}
    .kc-sum-btn:hover{background:#eaf5ef;}
    .kc-append-bar{display:flex;align-items:center;gap:12px;background:#eaf6f0;border:1px solid #1d9e75;border-radius:10px;padding:10px 14px;margin-bottom:12px;color:#0d5b47;font-size:14px;}
    .kc-append-bar b{font-size:15px;}
    .kc-append-bar button{margin-left:auto;font-size:12px;padding:4px 12px;border:1px solid #cfe6db;border-radius:8px;background:#fff;color:#0d5b47;cursor:pointer;}
    .kc-append-bar button:hover{background:#f2f8f5;}
    .kc-plan-row{display:flex;align-items:center;gap:8px;margin:4px 0;}
    .kc-plan-row .kc-plan-name{min-width:120px;text-align:left;}
    .kc-plan-n{width:80px;border:1px solid #e6ece9;border-radius:8px;padding:5px 8px;font-size:13px;font-family:inherit;}
    .kc-plan-list{border:1px solid #e6ece9;border-radius:8px;padding:5px 8px;font-size:13px;font-family:inherit;max-width:240px;}
    .kc-plan-row:not(.on) .kc-plan-n,.kc-plan-row:not(.on) .kc-plan-list{opacity:.4;}
    .kc-plan-rest{font-size:12px;color:#0d5b47;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}
    .kc-plan-row:not(.on) .kc-plan-rest{opacity:.4;}
    .kc-next-badge{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:10px;background:#eef3f1;color:#5b7a6d;font-size:11px;font-weight:700;vertical-align:middle;}
    .kc-next-badge.due{background:#f0a020;color:#fff;}
    .fn-step-link{cursor:pointer;box-shadow:inset 0 0 0 1.5px #1d9e75;}
    .fn-step-link:hover{background:#e3f4ed;}
    .fn-step-link b{text-decoration:underline;text-underline-offset:3px;}
    .kc-apo-whos{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:#5b7a6d;margin:4px 0 10px;}
    .kc-apo-who{background:#eef7f3;color:#0d5b47;border-radius:999px;padding:2px 10px;}
    .kc-cum{margin:2px 0 8px;padding:6px 8px;border-radius:10px;background:#f4f9f7;box-sizing:border-box;max-width:100%;}
    .kc-cum-h{font-size:10.5px;font-weight:700;color:#5b7a6d;margin-bottom:2px;}
    .kc-cum-row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;}
    .kc-cum-c{display:flex;flex-direction:column;min-width:0;}
    .kc-cum-c span{font-size:10px;color:#8aa39a;}
    .kc-cum-c b{font-size:14px;color:#1f3a30;font-weight:700;line-height:1.2;}
    .kc-cum-c b.kc-d-minus{color:#b0452f;} .kc-cum-c b.kc-d-plus{color:#1d9e75;} .kc-cum-c b.kc-d-zero{color:#8aa39a;}
    .kc-zp-alt{font-size:11px;color:#fff;background:rgba(255,255,255,.18);border-radius:999px;padding:2px 8px;margin-left:auto;margin-right:6px;text-decoration:none;white-space:nowrap;}
    .kc-zp-alt:hover{background:rgba(255,255,255,.3);}
    .kc-jrow{grid-template-columns:repeat(5,minmax(0,1fr)) !important;}
    @media (max-width:900px){ .kc-jrow{grid-template-columns:repeat(2,minmax(0,1fr)) !important;} }
    .kc-jcard{cursor:default;}
    .kc-j-done{color:#0f6e56;}
    .kc-j-rate{color:#1f2d28;}
    .kc-j-bar{height:6px;border-radius:3px;background:#eef3f0;overflow:hidden;margin:8px 0 4px;}
    .kc-j-bar i{display:block;height:100%;background:#1d9e75;border-radius:3px;}
    .kc-j-sub{font-size:11px;color:#6b8a7d;}
    .kc-j-adj{color:#b07a1f;margin-left:4px;}
    .kc-jcard .kc-dlb{white-space:nowrap;}
    .kc-j-edit{width:100%;max-width:64px;box-sizing:border-box;height:32px;font-size:18px;font-weight:600;text-align:center;border:1px solid #cfe0d8;border-radius:8px;padding:0 2px;color:#1f2d28;}
    .kc-j-pen{width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;border:1px solid #cfe0d8;background:#fff;color:#0d5b47;cursor:pointer;flex:0 0 auto;}
    .kc-j-pen:hover{background:#eef5f2;}
    .kc-j-pen.on{background:#0d5b47;border-color:#0d5b47;color:#fff;}
    .kc-mg{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0;padding:8px 12px;border-radius:10px;background:#eef8f3;border:1px solid #cfe0d8;font-size:12.5px;color:#0d5b47}
    .kc-mg .kc-btn.armed{background:#fff4e5;border-color:#e0a24a;color:#9a5a00}
    .kc-mg-st{font-size:12px;color:#1d9e75}
    .kc-ah-who,.kc-ah-list{display:block;width:100%;max-width:260px;margin-top:6px;font-size:12px;padding:4px 6px;border:1px solid #cfe0d8;border-radius:8px;background:#fff;}
    .sc-wrap{display:grid;grid-template-columns:240px minmax(0,1fr);gap:14px;align-items:start;margin-top:4px;}
    @media (max-width:760px){ .sc-wrap{grid-template-columns:1fr;} }
    .sc-left{background:#fff;border:1px solid #e3ece8;border-radius:14px;padding:6px;display:flex;flex-direction:column;gap:2px;position:sticky;top:8px;}
    .sc-gh,.sc-li{display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;border:0;background:none;font:inherit;text-align:left;cursor:pointer;border-radius:9px;padding:7px 10px;color:#1f3a30;}
    .sc-gh{font-size:13px;font-weight:800;color:var(--fc);margin-top:6px;} .sc-gh:first-child{margin-top:0;}
    .sc-li{font-size:12.5px;padding-left:20px;}
    .sc-gh:hover,.sc-li:hover{background:#f2f8f5;} .sc-gh.on,.sc-li.on{background:#e1f5ee;}
    .sc-gh2{font-size:11px;font-weight:700;color:#8aa39a;margin:8px 10px 2px;}
    .sc-r{font-size:12px;font-weight:700;padding:1px 7px;border-radius:7px;white-space:nowrap;}
    .sc-r.g{background:#e1f5ee;color:#085041;} .sc-r.y{background:#faeeda;color:#633806;} .sc-r.r{background:#fcebeb;color:#791f1f;}
    .sc-right{background:#fff;border:1px solid #e3ece8;border-radius:14px;padding:14px 16px;min-height:300px;}
    .sc-dh{display:flex;justify-content:space-between;align-items:center;gap:10px;} .sc-dt{font-size:17px;font-weight:800;color:#1f3a30;}
    .sc-k4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px;}
    @media (max-width:760px){ .sc-k4{grid-template-columns:repeat(2,minmax(0,1fr));} }
    .sc-k{background:#f4f9f7;border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;}
    .sc-k span{font-size:11px;color:#6b8a7d;} .sc-k b{font-size:20px;color:#1f2d28;} .sc-k b.sc-r{font-size:18px;align-self:flex-start;} .sc-k small{font-size:10px;color:#8aa39a;}
    .sc-st{font-size:12px;font-weight:800;color:#0d5b47;margin:14px 0 6px;}
    .sc-hb{display:grid;grid-template-columns:90px minmax(0,1fr) 70px 58px;gap:8px;align-items:center;font-size:12px;margin:4px 0;}
    .sc-hn{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;} .sc-hc{text-align:right;color:#5b7a6d;}
    .sc-bar{height:9px;border-radius:5px;background:#eef3f0;overflow:hidden;} .sc-bar i{display:block;height:100%;background:#85b7eb;border-radius:5px;}
    .sc-mo{display:flex;align-items:flex-end;gap:14px;height:96px;padding-top:6px;}
    .sc-mc{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:#1f3a30;}
    .sc-mc small{font-size:10px;color:#8aa39a;} .sc-mb{width:100%;max-width:90px;background:#5dcaa5;border-radius:6px 6px 0 0;}
    .sc-lc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;}
    .sc-lc{border:1px solid #e3ece8;border-radius:12px;padding:10px 12px;background:#fbfdfc;display:flex;flex-direction:column;gap:6px;}
    .sc-lc-h{display:flex;justify-content:space-between;align-items:center;gap:8px;}
    .sc-lc-n{font-size:13px;font-weight:700;color:#1f3a30;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .sc-lc-k{display:flex;flex-wrap:wrap;gap:4px 10px;font-size:11px;color:#5b7a6d;} .sc-lc-k b{font-size:15px;color:#1f2d28;}
    .sc-lc-bar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:#eef3f0;}
    .sc-lc-w{font-size:11px;color:#6b8a7d;}
    .sc-lc-a{display:flex;gap:6px;flex-wrap:wrap;} .sc-lc-a .btn{padding:4px 10px;font-size:12px;}
    .sc-st2{display:flex;align-items:center;gap:10px;}
    .sc-seg{display:inline-flex;border:1px solid #cfe0d8;border-radius:999px;overflow:hidden;margin-left:auto;}
    .sc-seg button{border:0;background:#fff;font:inherit;font-size:11px;padding:3px 12px;color:#5b7a6d;cursor:pointer;}
    .sc-seg button.on{background:#0d5b47;color:#fff;font-weight:700;}
    .sc-tagr{display:inline-block;font-size:10px;font-weight:700;padding:0 5px;margin-right:4px;border-radius:5px;background:#faeeda;color:#633806;vertical-align:1px;}
    .sc-mv{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;}
    .sc-mv-card{border:1px solid #e3ece8;border-radius:12px;padding:10px 12px;background:#fff;}
    .sc-mv-card.none{background:#f7f7f5;}
    .sc-mv-h{display:flex;align-items:center;gap:8px;padding-bottom:6px;margin-bottom:4px;border-bottom:1px solid #eef3f0;}
    .sc-mv-name{font-size:14px;font-weight:800;color:#1f3a30;} .sc-mv-t{font-size:11px;color:#6b8a7d;margin-left:auto;} .sc-mv-t b{font-size:14px;color:#1f2d28;}
    .sc-mv-r{display:grid;grid-template-columns:minmax(0,1fr) 54px 50px auto;gap:6px;align-items:center;font-size:12px;padding:4px 0;}
    .sc-mv-ln{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;} .sc-mv-c{text-align:right;color:#5b7a6d;}
    .sc-mv-a{display:flex;gap:4px;}
    .sc-mini{border:1px solid #cfe0d8;background:#fff;color:#0d5b47;border-radius:999px;padding:1px 8px;font:inherit;font-size:11px;cursor:pointer;}
    .sc-mini:hover{background:#e3f4ed;}
    .sc-unk{margin-top:14px;background:#fff;border:1px solid #e3ece8;border-radius:12px;padding:8px 12px;} .sc-unk summary{cursor:pointer;font-size:13px;font-weight:700;color:#993c1d;}
    .hub-src-list{display:flex;flex-direction:column;gap:6px;margin:8px 0 14px;}
    .hub-src-row{display:grid;grid-template-columns:150px minmax(0,1fr) 110px;grid-template-rows:auto auto;gap:2px 12px;align-items:center;padding:8px 12px;border:1px solid #e3ece8;border-radius:10px;background:#fff;}
    .hub-src-row.warn{border-color:#f0c9bd;background:#fdf6f3;}
    .hub-src-name{font-size:13px;font-weight:700;color:#1f3a30;}
    .hub-src-bar{height:8px;border-radius:4px;background:#eef3f0;overflow:hidden;}
    .hub-src-bar i{display:block;height:100%;background:#1d9e75;border-radius:4px;}
    .hub-src-row.warn .hub-src-bar i{background:#d85a30;}
    .hub-src-n{font-size:12px;text-align:right;color:#5b7a6d;}
    .hub-src-n b{font-size:15px;color:#1f3a30;margin-right:2px;}
    .hub-src-n span{margin-left:6px;}
    .hub-src-sub{grid-column:1 / -1;font-size:11px;color:#6b8a7d;}
    .hub-src-h{margin:10px 0 4px;font-size:13px;color:#0d5b47;}
    .hub-src-nur{color:#2f6c9e;}
    .hub-frame{border:1px solid #d7e6df;border-radius:14px;padding:10px;background:#f8fbf9;display:flex;flex-direction:column;gap:6px;}
    .hub-frame-past{background:#fcf7f4;border-color:#efd9cf;}
    .hub-frame-nurture{background:#f4f8fc;border-color:#d3e2f0;}
    .hub-frame-other{background:#fafafa;}
    .hub-frame-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:2px 4px;}
    .hub-frame-t{font-size:14px;font-weight:800;color:#0d5b47;}
    .hub-frame-past .hub-frame-t{color:#993c1d;} .hub-frame-nurture .hub-frame-t{color:#185fa5;}
    .hub-frame-n{font-size:12px;color:#5b7a6d;} .hub-frame-n b{font-size:15px;color:#1f3a30;}
    .hub-src-dist{margin-left:8px;border:1px solid #1d9e75;background:#fff;color:#0d5b47;border-radius:999px;padding:1px 10px;font:inherit;font-size:11px;font-weight:700;cursor:pointer;}
    .hub-src-dist:hover{background:#e3f4ed;}
    .sd-row{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:6px 0;font-size:13px;}
    .sd-g{font-size:11px;color:#6b8a7d;margin:6px 0 2px;}
    .sd-ms{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:4px 10px;font-size:13px;}
    .fr-bar{display:flex;gap:6px;align-items:center;margin-bottom:10px;font-size:12px;color:#5b7a6d;}
    .fr-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:6px;}
    @media (max-width:760px){ .fr-kpis{grid-template-columns:repeat(2,minmax(0,1fr));} }
    .fr-kpi{background:#fff;border:1px solid #e3ece8;border-radius:12px;padding:10px 12px;}
    .fr-kl{font-size:12px;color:#6b8a7d;font-weight:700;} .fr-kv{font-size:24px;font-weight:700;line-height:1.3;} .fr-ks{font-size:11px;color:#8aa39a;}
    .fr-h{margin:16px 0 6px;font-size:13px;color:#0d5b47;} .fr-h span{font-weight:400;font-size:11px;color:#6b8a7d;margin-left:8px;}
    .fr-t{width:100%;border-collapse:collapse;font-size:12px;background:#fff;border:1px solid #e3ece8;border-radius:10px;}
    .fr-t th,.fr-t td{padding:6px 8px;border-bottom:1px solid #eef3f0;text-align:right;white-space:nowrap;}
    .fr-t th{background:#f4f9f7;color:#5b7a6d;font-weight:700;}
    .fr-t .fr-name{text-align:left;white-space:normal;min-width:180px;}
    .fr-r{cursor:pointer;} .fr-r:hover{background:#f6fbf8;}
    .fr-d0{background:#fbfdfc;} .fr-rate{font-weight:700;color:#1f2d28;}
    .fr-tg{display:inline-block;width:14px;color:#1d9e75;} .fr-tg0{color:transparent;}
    .fr-sub{display:block;font-size:10px;color:#8aa39a;}
    .ni-chart{display:flex;align-items:flex-end;gap:3px;height:130px;padding:8px 6px 0;background:#fff;border:1px solid #e3ece8;border-radius:10px;margin-top:6px;overflow-x:auto;}
    .ni-c{flex:1;min-width:14px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:2px;}
    .ni-b{width:100%;max-width:22px;background:#85b7eb;border-radius:4px 4px 0 0;}
    .ni-c.we .ni-b{background:#d3d1c7;}
    .ni-v{font-size:10px;color:#185fa5;font-weight:700;min-height:12px;} .ni-d{font-size:9px;color:#8aa39a;}
    .nm-nurcard{border-color:#b5d4f4 !important;background:#f4f8fc !important;}
    .nm-seg-chips{display:flex;flex-wrap:wrap;gap:3px;margin-top:4px;} .nm-seg{font-size:10px;border-radius:5px;padding:0 5px;}
    .nm-seg.new{background:#e1f5ee;color:#085041;} .nm-seg.past{background:#faece7;color:#712b13;}
    .nm-exp.ok{border-color:#1d9e75;color:#085041;background:#e1f5ee;}
    .seg-t td{vertical-align:top;}
    .mv-row{margin:6px 0;font-size:13px;} .mv-opts{display:flex;flex-direction:column;gap:4px;margin-top:10px;padding:8px 10px;background:#f4f9f7;border-radius:10px;font-size:13px;}
    .nm-shift{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;border-radius:999px;padding:1px 9px;margin-bottom:5px;white-space:nowrap;}
    .nm-shift.on{background:#e1f5ee;color:#085041;} .nm-shift.on.now{background:#1d9e75;color:#fff;} .nm-shift.on.done{background:#f1efe8;color:#5f5e5a;}
    .nm-shift.off{background:#f1efe8;color:#888780;font-weight:400;}
    .nm-shift-dot{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.8;}
    .nm-card.nm-off{opacity:.55;background:#fafaf8 !important;}
    .nm-card.nm-off:hover{opacity:.9;}
    .nm-sec-shift{font-size:11px;font-weight:400;color:#5b7a6d;margin-left:10px;} .nm-sec-shift b{color:#0d5b47;font-size:13px;}
    .nm-todaycard{border-color:#9fe1cb !important;background:#f0faf5 !important;}
    .nm-todaycard .nm-lname-t{color:#0f6e56;font-weight:800;}
    .nm-rate{display:inline-block;font-size:11px;font-weight:700;padding:1px 8px;border-radius:999px;margin-top:4px;white-space:nowrap;}
    .nm-lcard-zan .nm-rate{margin:0 0 0 8px;vertical-align:4px;}
    .nm-rate.g{background:#e1f5ee;color:#085041;} .nm-rate.y{background:#faeeda;color:#633806;} .nm-rate.r{background:#fcebeb;color:#791f1f;}
    .nm-rate.none{background:#f1efe8;color:#888780;font-weight:400;}
    .tk-rate{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 8px;} .tk-rate .nm-rate{margin-top:0;font-size:12px;}
    .tk-rate-sub{font-size:11px;color:#6b8a7d;}
    .nm-rates{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;} .nm-rates .nm-rate{margin-top:0;}
    .nm-exp{display:inline-block;font-size:11px;font-weight:700;padding:0 8px;border-radius:999px;border:1px dashed #85b7eb;color:#185fa5;background:#fff;white-space:nowrap;}
    .nm-lcard-zan .nm-exp{margin-left:4px;vertical-align:4px;}
    .nm-nurcard .nm-lname-t{color:#185fa5;font-weight:800;}
    .nm-nur-parts{font-size:11px;color:#3d4f47;display:flex;flex-direction:column;gap:2px;margin:4px 0 6px;}
    .nm-nur-parts div{display:flex;justify-content:space-between;gap:8px;} .nm-nur-parts span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .kc-today-plan{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;color:#1f3a30;background:#f0faf5;border:1px solid #cfe6da;border-radius:10px;padding:6px 10px;margin-bottom:8px;}
    .kc-today-plan b{font-size:14px;}
    .kc-today-add{margin-left:auto;border:1px solid #1d9e75;background:#fff;color:#0d5b47;border-radius:999px;padding:2px 12px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;}
    .kc-today-add:hover{background:#e3f4ed;}
    .kc-today-goal{font-size:12px;font-weight:700;color:#993c1d;background:#faece7;border-radius:999px;padding:1px 10px;}
    .kc-today-goal.ok{color:#085041;background:#e1f5ee;} .kc-today-note{font-size:11px;color:#6b8a7d;margin-left:4px;}
    .kc-src-line{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-top:3px;max-width:240px;}
    .kc-src-tag{font-size:10px;font-weight:700;padding:0 6px;border-radius:5px;white-space:nowrap;}
    .kc-view-badge{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;color:#1a56b0;background:#e8f0fe;border:1px solid #c9dafc;border-radius:7px;padding:2px 8px;white-space:nowrap;}
    .kc-view-badge b{font-weight:800;} .kc-view-badge em{font-style:normal;font-weight:600;color:#4a6aa8;}
    .kc-view-badge.hot{background:#1a56b0;border-color:#1a56b0;color:#fff;} .kc-view-badge.hot em{color:#dbe7ff;}
    tr.kc-row-viewed td{background:#f4f8ff !important;} tr.kc-row-viewed td:first-child{box-shadow:inset 3px 0 0 #1a56b0;}
    .kc-view-sep td{background:#e8f0fe !important;color:#1a56b0 !important;font-weight:700;} .kc-view-sep svg{vertical-align:-2px;margin-right:4px;}
    .kc-j-goal{display:flex;align-items:center;gap:5px;margin:5px 0 1px;font-size:12px;}
    .kc-j-goal .kc-dlb{margin:0;}
    .kc-j-goal b{font-size:15px;color:#1f2a26;}
    .kc-j-goalin{width:50px !important;padding:2px 5px !important;font-size:14px !important;font-weight:700;}
    .kc-j-gdiff{font-size:14px;font-weight:800;margin-left:auto;white-space:nowrap;}
    .kc-j-gl{font-size:10px;font-weight:700;padding:1px 6px;border-radius:99px;white-space:nowrap;min-width:44px;text-align:center;}
    .kc-j-gl.mind{background:#eef2fc;color:#3c5fae;} .kc-j-gl.commit{background:#e1f5ee;color:#085041;}
    .kc-j-goals{display:grid;grid-template-columns:1fr 1fr;column-gap:14px;margin-top:4px;}
    .kc-jcard.has-goals{flex:0 0 360px !important;width:360px !important;}
    .kc-j-goals .kc-j-ghead{font-size:11px;font-weight:700;color:#5f6b64;margin-top:4px;}
    .kc-aw-many{display:inline-block;line-height:1.25;font-size:.82em;}
    .kc-aw-many.n4{font-size:.74em;} .kc-aw-many.n5,.kc-aw-many.n6{font-size:.66em;}
    .mm-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:14px;align-items:start;}
    @media (max-width:1100px){.mm-grid{grid-template-columns:1fr;}}
    .mm-card{background:#fff;border:0.5px solid #e6ece9;border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;}
    .mm-h{font-size:15px;font-weight:700;color:#1f2a26;display:flex;align-items:center;gap:8px;justify-content:space-between;}
    .mm-step{margin-top:8px;font-size:13px;font-weight:700;color:#0d5b47;display:flex;align-items:center;gap:6px;}
    .mm-step b{display:inline-flex;width:20px;height:20px;border-radius:50%;background:#1d9e75;color:#fff;font-size:11px;align-items:center;justify-content:center;}
    .mm-lists{max-height:240px;overflow:auto;border:1px solid #e6ece9;border-radius:10px;padding:4px;}
    .mm-li{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:8px;font-size:12.5px;cursor:pointer;}
    .mm-li:hover{background:#f4faf7;} .mm-li.hid{opacity:.6;}
    .mm-li .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;} .mm-li .nm em{font-style:normal;color:#5f6b64;font-size:11px;margin-left:6px;}
    .mm-li .ct{font-size:11px;color:#5f6b64;white-space:nowrap;}
    .mm-filters{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12.5px;}
    .mm-vars{display:flex;flex-wrap:wrap;gap:4px;font-size:11.5px;color:#5f6b64;align-items:center;}
    .mm-var{border:1px solid #cfe0d9;background:#f6fbf9;border-radius:99px;padding:1px 8px;font-size:11.5px;cursor:pointer;color:#0d5b47;}
    .mm-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px;}
    .mm-mini{padding:3px 10px !important;font-size:12px !important;}
    .mm-warn{background:#fdecea;border:1px solid #f3b8b2;color:#8c1d18;border-radius:10px;padding:7px 10px;font-size:12.5px;}
    .mm-warn-i{color:#b3261e;}
    .mm-prev{background:#f6fbf9;border:1px solid #cfe0d9;border-radius:10px;padding:8px 12px;}
    .mm-big{font-size:26px;font-weight:800;color:#0d5b47;} .mm-big small{font-size:12px;margin-left:3px;color:#5f6b64;}
    .mm-t{font-size:12px;} .mm-t tr.op td{background:#f6fbf9;}
    .mm-camp{border:1px solid #e6ece9;border-radius:10px;padding:10px 12px;margin-bottom:8px;}
    .mm-camp-h{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13.5px;}
    .mm-st{font-size:11px;font-weight:700;padding:1px 8px;border-radius:99px;background:#eef3f0;color:#5f6b64;white-space:nowrap;}
    .mm-st.running{background:#e1f5ee;color:#085041;} .mm-st.paused{background:#fff4dc;color:#7a5200;} .mm-st.stopped{background:#f1efe8;color:#5f5e5a;}
    .mm-nums{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;margin:4px 0;} .mm-nums b{font-size:14px;} .mm-nums .ng{color:#b3261e;}
    .mm-acts{display:flex;gap:6px;flex-wrap:wrap;}
    .kc-src-tag.mtg{background:#fdecea;color:#b3261e;border:1px solid #f3b8b2;}
    .kc-mtg-sep td{background:#fdf3f2 !important;color:#8c1d18 !important;}
    .kc-qhold{border-style:dashed !important;} .kc-qhold.on{background:#5f6b64 !important;border-color:#5f6b64 !important;color:#fff !important;border-style:solid !important;}
    .kc-imp{margin:10px 0;padding:10px 12px;border:1px solid #d7e6df;border-radius:12px;background:#f8fbf9;display:flex;flex-direction:column;gap:7px;}
    .kc-imp[hidden]{display:none;}
    .kc-call-edit{cursor:pointer;border-bottom:1.5px dashed currentColor;} .kc-call-edit:hover{opacity:.75;}
    .kc-call-adj{font-size:10px;font-weight:700;color:#b06a00;background:#fff4dc;border-radius:6px;padding:0 5px;margin-left:4px;vertical-align:2px;}
    .ar-t td{vertical-align:middle;} .ar-list{font-size:11.5px;color:#5f6b64;max-width:180px;}
    .ar-rec{display:flex;align-items:center;gap:8px;flex-wrap:wrap;} .ar-rec audio{height:34px;max-width:260px;} .ar-dl{padding:5px 10px !important;font-size:12px !important;white-space:nowrap;}
    .kc-imp-h{font-size:13px;font-weight:700;color:#0d5b47;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
    .kc-imp-st{margin-left:auto;font-size:11px;font-weight:700;padding:1px 9px;border-radius:99px;}
    .kc-imp-st.none{background:#f1f4f2;color:#7a8a82;} .kc-imp-st.part{background:#fff4dc;color:#7a5200;} .kc-imp-st.done{background:#e1f5ee;color:#085041;}
    .kc-imp-prev{flex-basis:100%;font-size:11px;font-weight:500;color:#5f6b64;}
    .kc-imp-prev:empty{display:none;}
    .kc-imp-row{display:flex;align-items:flex-start;gap:8px;}
    .kc-imp-lb{width:52px;flex:none;font-size:12px;color:#5b7a6d;padding-top:5px;display:flex;flex-direction:column;}
    .kc-imp-lb small{font-size:9.5px;color:#9aa8a1;}
    .kc-imp-name{padding:5px 9px !important;font-size:13px !important;}
    .kc-imp-chips{display:flex;flex-wrap:wrap;gap:5px;}
    .kc-chip{border:1px solid #cfe0d9;background:#fff;color:#1f2a26;border-radius:99px;padding:4px 11px;font-size:12px;cursor:pointer;}
    .kc-chip.on{background:#1d9e75;border-color:#1d9e75;color:#fff;font-weight:700;}
    .kc-chip:disabled{opacity:.4;cursor:default;}
    .ld-nsplit{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:#5f6b64;margin-top:5px;}
    .ld-nsplit span{display:inline-flex;align-items:center;gap:4px;} .ld-nsplit b{color:#1f2a26;font-size:13px;}
    .ld-nmini{font-size:10.5px;font-weight:600;color:#5f6b64;}
    .kc-awm-li{flex-wrap:wrap;row-gap:0;} .kc-awm-g{font-weight:800;color:#0d5b47;} .kc-awm-ln{font-weight:500;color:#5f6b64;font-size:10.5px;}
    .kc-awm-nur{font-style:normal;font-size:10px;font-weight:700;background:#eef2fc;color:#3c5fae;border-radius:99px;padding:0 6px;}
    .zp-me{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:10px;}
    .zp-me > div{background:#f6fbf9;border:1px solid #cfe0d9;border-radius:10px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;font-size:13px;}
    .zp-tips{margin:6px 0 0 18px;padding:0;font-size:13px;line-height:1.7;color:#1f2a26;}
    .zp-t{font-size:12px;} .zp-t tr.ng td{background:#fdf3f2;} .zp-t b{color:#b3261e;}
    .kc-mtg-warn{margin:0 0 10px;padding:8px 10px;border-radius:10px;background:#fdecea;border:1px solid #f3b8b2;color:#8c1d18;font-size:12.5px;font-weight:600;line-height:1.5;}
    .kc-src-tag.nur{background:#e6f1fb;color:#0c447c;}
    .kc-src-tag.new{background:#e1f5ee;color:#085041;} .kc-src-tag.past{background:#faece7;color:#712b13;} .kc-src-tag.other{background:#f1efe8;color:#5f5e5a;}
    .kc-src-list{font-size:10px;color:#6b8a7d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px;}
    .kc-tagf-g{font-size:11px;font-weight:700;color:#0d5b47;margin:8px 0 2px;}
    .sc-readonly .sc-add{display:none !important;}
    .sc-readonly .sc-cell{cursor:default !important;}
    .sc-ro{font-size:11px;color:#8a938c;background:#f1efe8;border-radius:999px;padding:2px 10px;margin-left:8px;}
    .kc-need{outline:2px solid #e24b4a !important;outline-offset:1px;border-radius:8px;}
    .dn-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:#f4f8fc;border:1px solid #d3e2f0;border-radius:14px;padding:8px 12px;margin-bottom:10px;}
    .dn-main{display:flex;align-items:baseline;gap:6px;border:0;background:none;font:inherit;cursor:pointer;color:#0c447c;padding:0;}
    .dn-l{font-size:13px;font-weight:700;} .dn-n{font-size:24px;font-weight:800;color:#185fa5;} .dn-u{font-size:12px;}
    .dn-avg{font-size:11px;color:#5f7f9c;margin-left:6px;} .dn-tg{font-size:12px;margin-left:4px;}
    .dn-chips{display:flex;flex-wrap:wrap;gap:6px;} .dn-chip{font-size:12px;background:#fff;border:1px solid #d3e2f0;border-radius:999px;padding:1px 10px;color:#0c447c;} .dn-chip b{margin-left:2px;}
    .dn-none{font-size:12px;color:#8a9bab;}
    .dn-det{margin:-4px 0 12px;overflow-x:auto;}
    .kc-today-it.nur b{color:#185fa5;}
    .dg-na{color:#b4b2a9;}
    .kc-sortbar{display:flex;align-items:center;gap:6px;padding:0 0 10px;margin:0 0 10px;border-bottom:1px solid #e6ece9;}
    .kc-sortbar-l{font-size:12px;font-weight:700;color:#0d5b47;margin-right:4px;}
    .kc-sortbar-b{border:1px solid #cfe0d8;background:#fff;color:#1f3a30;border-radius:999px;padding:4px 14px;font:inherit;font-size:12px;cursor:pointer;}
    .kc-sortbar-b.on{background:#0d5b47;border-color:#0d5b47;color:#fff;font-weight:700;}
    .kc-sortbar-off{margin-left:auto;color:#5b7a6d;}
    .kc-sort-ind{display:inline-block;margin-left:3px;color:#1d9e75;font-weight:800;}
    .kc-next-edit{background:none;border:0;padding:0;margin:0;font:inherit;color:inherit;cursor:pointer;}
    .kc-next-edit:hover{text-decoration:underline;}
    .kc-next-pop{position:fixed;z-index:3000;width:260px;box-sizing:border-box;background:#fff;border:1px solid #d7e6df;border-radius:12px;box-shadow:0 8px 24px rgba(13,91,71,.15);padding:12px;font-size:12px;color:#1f3a30;}
    .kc-next-pop .kc-np-h{font-weight:700;color:#0d5b47;margin-bottom:8px;}
    .kc-next-pop .kc-np-row{display:flex;gap:6px;}
    .kc-next-pop input{flex:1;min-width:0;border:1px solid #cfe0d8;border-radius:8px;padding:5px 6px;font:inherit;}
    .kc-next-pop .kc-np-quick{display:flex;gap:6px;margin-top:8px;}
    .kc-next-pop .kc-np-quick button{flex:1;border:1px solid #cfe0d8;background:#f4f9f7;color:#0d5b47;border-radius:8px;padding:4px 0;font:inherit;cursor:pointer;}
    .kc-next-pop .kc-np-msg{min-height:14px;margin-top:6px;color:#b0452f;}
    .kc-next-pop .kc-np-act{display:flex;justify-content:flex-end;gap:6px;margin-top:4px;}
    .kc-next-pop .kc-np-act button{border-radius:8px;padding:5px 12px;font:inherit;cursor:pointer;border:1px solid #cfe0d8;background:#fff;color:#1f3a30;}
    .kc-next-pop .kc-np-save{background:#0d5b47 !important;color:#fff !important;border-color:#0d5b47 !important;}
    .kc-next-x{margin-left:5px;border:0;background:transparent;color:inherit;font-size:12px;font-weight:700;cursor:pointer;padding:0 1px;line-height:1;opacity:.75;}
    .kc-next-x:hover{opacity:1;}
    .kc-quick{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:2px 0 6px;}
    .kc-qchip{border:1px solid #cfe0d9;background:#fff;color:#1f2a26;border-radius:999px;padding:7px 15px;font-size:13px;cursor:pointer;transition:all .12s;}
    .kc-qchip:hover{border-color:#1d9e75;background:#f4faf7;}
    .kc-qchip.on{background:#1d9e75;border-color:#1d9e75;color:#fff;font-weight:600;}
    .kc-qclear{color:#a04040;border-color:#e6cccc;}
    .kc-next-fine{display:flex;flex-wrap:wrap;gap:14px;align-items:center;margin:8px 0 4px;}
    .kc-fine-lb{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:#5b7a6d;}
    .kc-fine-in{width:auto;flex:0 0 auto;}
  `;
  document.head.appendChild(s);
})();

// 記録の窓
// 架電の結果の選択肢（Salesforceから取ってくる）
let kcPicks = null;
async function loadPicks() {
  // 前に取ったものが空っぽ（ステージが無い）なら、取り直す
  if (kcPicks && ((kcPicks["リードの状態"] || []).length)) return kcPicks;
  try {
    const d = await (await fetch("/api/calls/picklists?refresh=1")).json();
    if (!d.error) kcPicks = d;
  } catch {}
  return kcPicks;
}

// 履歴と記録を1つの窓で見せる。左：これまでのやり取り／右：記録フォーム。
// draft を渡すと、下書き（結果・メモ・状態）を復元して開く。
async function openTarget(id, draft, opt) {
  const histOnly = !!(opt && opt.histOnly);   // 履歴ボタンから開いたときは履歴だけ出す
  const x = rows.find((r) => String(r.id) === String(id));
  if (!x) return;
  // Salesforceの選択肢を使う（担当者不在・コールのみ・担当者接触：アポ獲得 など）
  const pk = await loadPicks();
  const 結果の選択肢 = (pk && pk["活動の結果"] && pk["活動の結果"].length)
    ? pk["活動の結果"].map((v) => v.label)
    : kinds;
  const 状態の選択肢 = (pk && pk["リードの状態"]) || [];
  const 相手名 = `${x["会社名"] || ""}${x["担当者"] ? `　${x["担当者"]}` : ""}`;
  const m = openModal(相手名 || (histOnly ? "これまでのやり取り" : "記録する"), `
    <div class="kc-two${histOnly ? " kc-two-histonly" : ""}">
      <div class="kc-two-l">
        <div class="kc-two-h">これまでのやり取り</div>
        <div id="kcHist"><div class="note">読み込んでいます…</div></div>
      </div>
      <div class="kc-two-r">
        <div class="kc-rec-top">
          <div>
            <!-- 表示（普段） -->
            <div class="kc-contact-view" id="kcContactView">
              ${x["電話番号"] ? `<a class="kc-tel kc-tel-big" href="${callHref(x["電話番号"])}">${esc(x["電話番号"])}</a>` : `<span class="kc-none">電話番号なし</span>`}
              <button type="button" class="kc-edit-pen" id="kcEditPen" title="連絡先を編集" aria-label="連絡先を編集">✎</button>
              ${x["メール"] ? `<div class="kc-mail-big"><a href="mailto:${esc(x["メール"])}">${esc(x["メール"])}</a></div>` : ""}
            </div>
            ${kcLossBox(x)}
            <!-- 編集（鉛筆を押すと出る） -->
            <div class="kc-rec-edit" id="kcContactEdit" hidden>
              <input type="text" class="kc-input kc-ed-f" id="kcEdCompany" value="${esc(x["会社名"] || "")}" placeholder="会社名" />
              <input type="text" class="kc-input kc-ed-f" id="kcEdPerson" value="${esc(x["担当者"] || "")}" placeholder="担当者名" />
              <input type="text" class="kc-input kc-ed-f" id="kcEdKana" value="${esc(x["ふりがな"] || "")}" placeholder="ふりがな" />
              <input type="tel" class="kc-input kc-ed-f" id="kcEdPhone" value="${esc(x["電話番号"] || "")}" placeholder="電話番号" />
              <input type="email" class="kc-input kc-ed-f" id="kcEdEmail" value="${esc(x["メール"] || "")}" placeholder="メールアドレス" />
              <div class="kc-rec-edit-save"><button type="button" class="btn" id="kcEdSave">保存</button> <button type="button" class="btn ghost" id="kcEdCancel">やめる</button> <span class="rev-status" id="kcEdSt"></span></div>
            </div>
          </div>
          ${x["直近商談"] && x["直近商談"].day ? `<div class="kc-mtg-warn">⚠️ この会社は${x["直近商談"].kind === "これから商談" ? `${esc(x["直近商談"].day)}に商談の予定があります` : `${esc(x["直近商談"].day)}に商談しています`}。重ねて電話しないよう、担当と確認してからかけてください。</div>` : ""}
          <!-- いまのステージと、変えるところ -->
          <div class="kc-rec-stage">
            <div class="kc-lb">いまのステージ</div>
            <div class="kc-stage-now">${esc(x["ステージ"] || "（なし）")}</div>
            ${true
              ? `<select class="kc-input kc-stage-sel" id="kcStatus">
                   <option value="">（変えない）</option>
                   ${状態の選択肢.map((v) => `<option value="${esc(v.value)}">${esc(v.label)}</option>`).join("")}
                 </select>`
              : `<input type="text" class="kc-input kc-stage-sel" id="kcStatus" placeholder="変えるときだけ" />`}
            <button type="button" class="btn ghost kc-stage-only" id="kcStageOnly">ステージだけ変える</button>
            <span class="rev-status" id="kcStageSt"></span>
          </div>
        </div>
        ${x.leadId ? "" : `<div class="note cc-warn">この相手はSalesforceのリードと結びついていないため、活動履歴は残りません。</div>`}

        <div class="kc-lb">結果</div>
        <select class="kc-input" id="kcResult">
          <option value="">選んでください</option>
          ${結果の選択肢.map((k) => `<option value="${esc(k)}">${esc(k)}</option>`).join("")}
        </select>
        <div class="kc-reason" id="kcReason" hidden></div>
        <div class="kc-rank" id="kcRankBox" hidden>
          <div class="kc-lb">担当者不在ランク（必須）</div>
          <select class="kc-input" id="kcAbsentRank">
            <option value="">選んでください</option>
            <option value="A">A：戻り時間や次にかけていい時間が明確</option>
            <option value="B">B：探してくれる・確認してくれる</option>
            <option value="C">C：即不在</option>
          </select>
        </div>

        <!-- 担当者と話したとき（担当者接触：〜）だけ出す。担当者の性別・年代・印象（2つまで）。次にかける人のため。入力は任意 -->
        <div class="kc-imp" id="kcImpBox" hidden>
          <div class="kc-imp-h">担当者の印象 <span class="kc-imp-st" id="kcImpSt">未入力</span><span class="kc-imp-prev" id="kcImpPrev"></span></div>
          <div class="kc-imp-row"><span class="kc-imp-lb">担当者</span><input class="kc-input kc-imp-name" id="kcImpName" value="${esc(String(x["担当者"] || "").replace(/様$/, ""))}" placeholder="担当者の名前（例：木村）" /></div>
          <div class="kc-imp-row"><span class="kc-imp-lb">性別</span><div class="kc-imp-chips" data-imp="gender">${[["male", "男性"], ["female", "女性"]].map(([v, l]) => `<button type="button" class="kc-chip" data-v="${v}">${l}</button>`).join("")}</div></div>
          <div class="kc-imp-row"><span class="kc-imp-lb">年代</span><div class="kc-imp-chips" data-imp="age">${[["20s", "20代"], ["30s", "30代"], ["40s", "40代"], ["50s+", "50代以上"]].map(([v, l]) => `<button type="button" class="kc-chip" data-v="${v}">${l}</button>`).join("")}</div></div>
          <div class="kc-imp-row"><span class="kc-imp-lb">印象<small>2つまで</small></span><div class="kc-imp-chips" data-imp="tags"></div></div>
        </div>

        <!-- アポ獲得を選んだときだけ出す。ここで入れた内容で、獲得者のカレンダーとkinbotのアポを作る -->
        <div class="kc-apo" id="kcApoBox" data-company="${esc(x["会社名"] || "")}" hidden>
          <div class="kc-apo-h">アポの内容 <span class="kc-apo-sub">記録すると、カレンダーに予定を作り、担当の割り振り・確定メールまで進みます</span></div>
          <div class="kc-apo-grid">
            <label class="kc-apo-lb" for="kcApoDate">商談日時</label>
            <div class="kc-apo-when">
              <input type="date" class="kc-input" id="kcApoDate" />
              <select class="kc-input" id="kcApoTime">${kcApoTimeOptions()}</select>
              <select class="kc-input" id="kcApoMins" title="商談の長さ">
                <option value="30">30分</option><option value="45">45分</option><option value="60" selected>60分</option><option value="90">90分</option><option value="120">120分</option>
              </select>
            </div>
            <span></span><div class="kc-apo-free" id="kcApoFree">右の「おすすめの日程」を押すか、日付と時間を選んでください</div>
            <label class="kc-apo-lb" for="kcApoPerson">先方担当</label>
            <input type="text" class="kc-input" id="kcApoPerson" value="${esc(kcSurnameOnly(x["担当者"]))}" placeholder="山田（苗字だけ）" title="苗字だけを入れます。変えると、SFのリードの担当者名とメールも直します" />
            <label class="kc-apo-lb" for="kcApoEmail">メール</label>
            <input type="email" class="kc-input" id="kcApoEmail" value="${esc(x["メール"] || "")}" placeholder="yamada@example.co.jp" />
            <label class="kc-apo-lb" for="kcApoPhone">電話</label>
            <input type="tel" class="kc-input" id="kcApoPhone" value="${esc(x["電話番号"] || "")}" placeholder="つながる番号（直通・携帯など）" />
            <label class="kc-apo-lb" for="kcApoCc">CC（任意）</label>
            <input type="text" class="kc-input" id="kcApoCc" placeholder="複数あるときは , で区切る" />
            <label class="kc-apo-lb" for="kcApoTag">種別</label>
            <div>
              <select class="kc-input" id="kcApoTag">
                ${[["初回", "新規"], ["初回/過去失注", "過去失注"], ["初回/MO失注", "MO失注"], ["初回/フロッグ", "フロッグ"], ["初回/メルマガ", "メルマガリスト"], ["初回/LINE", "LINEリスト"], ["初回/メール", "メール（メールで日程調整）"]]
                  .map(([v, lb]) => `<option value="${v}"${kcApoTagOf(x) === v ? " selected" : ""}>${lb}（【${v}】）</option>`).join("")}
              </select>
              <div class="kc-apo-free" id="kcApoTitle"></div>
            </div>
            <label class="kc-apo-lb" for="kcApoBiz">事業</label>
            <select class="kc-input" id="kcApoBiz">
              <option value="">いつもの事業（自動）</option><option value="DOC">DOC</option><option value="MOCHICA">MOCHICA</option>
            </select>
          </div>
          <div class="note">説明（下の欄）に書いた内容は、そのまま担当に引き継がれます。</div>
        </div>

        <div class="kc-lb">説明（任意）</div>
        <textarea class="kc-input" id="kcMemo" rows="3" placeholder="担当者は佐藤様・14時以降が良いとのこと"></textarea>
        <div class="kc-zsum" id="kcZsum" hidden></div>

        <div id="kcNextWrap">
        <div class="kc-lb">次回いつかける？（任意）</div>
        <div class="kc-quick" id="kcQuickDate">
          <button type="button" class="kc-qchip" data-qd="today">今日</button>
          <button type="button" class="kc-qchip" data-qd="tomorrow">明日</button>
          <button type="button" class="kc-qchip" data-qd="nextmon">週明け</button>
          <button type="button" class="kc-qchip" data-qd="nextmonth">来月</button>
          <button type="button" class="kc-qchip" data-qd="nextyear" title="来年の正月休み明け（1月5日以降）の最初の平日">来年</button>
          <button type="button" class="kc-qchip kc-qhold" data-qd="hold" title="日付を入れずに記録します。約半年は今日かけるリードに出しません">当分架電しない</button>
          <button type="button" class="kc-qchip kc-qclear" data-qd="clear" style="display:none">消す</button>
        </div>
        <div class="kc-lb" id="kcQuickTimeLb" style="display:none">何時ごろ？</div>
        <div class="kc-quick" id="kcQuickTime" style="display:none">
          <button type="button" class="kc-qchip" data-qt="10:00">午前 10:00</button>
          <button type="button" class="kc-qchip" data-qt="13:00">昼 13:00</button>
          <button type="button" class="kc-qchip" data-qt="15:00">午後 15:00</button>
          <button type="button" class="kc-qchip" data-qt="17:00">夕方 17:00</button>
        </div>
        <div class="kc-next-fine">
          <label class="kc-fine-lb">日付 <input type="date" class="kc-input kc-fine-in" id="kcNext" /></label>
          <label class="kc-fine-lb">時間 <input type="time" class="kc-input kc-fine-in" id="kcNextTime" step="900" /></label>
        </div>
        <div class="note" id="kcNextSummary" style="margin-top:4px"></div>
        </div>

        <div class="kc-modal-foot">
          <button type="button" class="btn" id="kcSave">記録する</button>
          <span class="rev-status" id="kcSaveSt"></span>
        </div>
      </div>
    </div>`, {
    wide: true,
    closeOnlyX: true,   // 記録の途中で消えないよう、✕ボタンでだけ閉じる
    // 「小さくする」＝下書きをページ下部のドックへ入れて、窓を閉じる
    onMinimize: () => {
      dockUpsert({
        id, company: x["会社名"] || "", person: x["担当者"] || "",
        result: (m.el.querySelector("#kcResult") || {}).value || "",
        memo: (m.el.querySelector("#kcMemo") || {}).value || "",
        status: (m.el.querySelector("#kcStatus") || {}).value || "",
        state: "draft",
      });
      m.close();
    },
  });
  kcRecNav(m, id, opt);

  // 連絡先の「表示⇄編集」トグル（鉛筆マークで編集モードへ）
  const viewBox = m.el.querySelector("#kcContactView");
  const editBox = m.el.querySelector("#kcContactEdit");
  const showEdit = () => { if (editBox) editBox.hidden = false; if (viewBox) viewBox.hidden = true; const f = m.el.querySelector("#kcEdCompany"); if (f) f.focus(); };
  const hideEdit = () => { if (editBox) editBox.hidden = true; if (viewBox) viewBox.hidden = false; };
  const pen = m.el.querySelector("#kcEditPen");
  if (pen) pen.addEventListener("click", showEdit);
  const edCancel = m.el.querySelector("#kcEdCancel");
  if (edCancel) edCancel.addEventListener("click", hideEdit);
  // ヘッダー（会社名／担当者。担当者の上にふりがな）を組み直し、鉛筆マークも付ける
  const headB = m.el.querySelector(".kc-modal-head b");
  const renderHead = () => {
    if (!headB) return;
    const co = x["会社名"] || "", pn = x["担当者"] || "", kn = x["ふりがな"] || "";
    headB.innerHTML =
      `<span class="kc-head-co">${esc(co)}</span>` +
      (pn ? `　<span class="kc-head-person">${kn ? `<span class="kc-head-kana">${esc(kn)}</span>` : ""}<span class="kc-head-name">${esc(pn)}</span></span>` : "");
    const hp = document.createElement("button");
    hp.type = "button"; hp.className = "kc-edit-pen kc-head-pen"; hp.title = "会社名・担当者を編集"; hp.textContent = "✎";
    hp.addEventListener("click", showEdit);
    headB.appendChild(hp);
  };
  renderHead();
  // 保存（会社名・担当者・ふりがな・電話・メール → kincall＋Salesforce）
  const edSave = m.el.querySelector("#kcEdSave");
  if (edSave) edSave.addEventListener("click", async () => {
    const st = m.el.querySelector("#kcEdSt"); if (st) st.textContent = "保存中…";
    const body = {
      company: (m.el.querySelector("#kcEdCompany") || {}).value || "",
      person: (m.el.querySelector("#kcEdPerson") || {}).value || "",
      kana: (m.el.querySelector("#kcEdKana") || {}).value || "",
      phone: (m.el.querySelector("#kcEdPhone") || {}).value || "",
      email: (m.el.querySelector("#kcEdEmail") || {}).value || "",
    };
    try {
      const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "");
      x["会社名"] = body.company; x["担当者"] = body.person; x["ふりがな"] = body.kana; x["電話番号"] = body.phone; x["メール"] = body.email;
      // 表示を更新
      if (viewBox) viewBox.innerHTML =
        (body.phone ? `<a class="kc-tel kc-tel-big" href="${callHref(body.phone)}">${esc(body.phone)}</a>` : `<span class="kc-none">電話番号なし</span>`) +
        `<button type="button" class="kc-edit-pen" id="kcEditPen2" title="連絡先を編集">✎</button>` +
        (body.email ? `<div class="kc-mail-big"><a href="mailto:${esc(body.email)}">${esc(body.email)}</a></div>` : "");
      const pen2 = m.el.querySelector("#kcEditPen2"); if (pen2) pen2.addEventListener("click", showEdit);
      // ヘッダーの会社名／担当者／ふりがなを更新（鉛筆も付け直す）
      renderHead();
      render();
      if (st) { st.textContent = d.sf && d.sf.ok ? "保存＋Salesforce反映" : `保存（SF：${esc((d.sf && d.sf.reason) || "未反映")}）`; }
      setTimeout(() => { hideEdit(); if (st) st.textContent = ""; }, 1200);
    } catch { if (st) st.textContent = "保存できませんでした"; }
  });
  // 左側にこれまでのやり取りを読み込む
  const histBox = m.el.querySelector("#kcHist");
  renderHistoryInto(histBox, id);

  // 履歴の「直す」→ その行を編集フォームに差し替えて、結果・メモを直す。
  // モーダル内の箱に付ける（documentに付けると、モーダルが伝播を止めていて届かないため）。
  if (histBox) histBox.addEventListener("click", async (ev) => {
    const tt = ev.target;
    if (!tt || !tt.closest) return;

    const editBtn = tt.closest(".kc-hist-edit");
    if (editBtn) {
      const row = editBtn.closest(".kc-hist-row");
      const cur = row.getAttribute("data-result") || "";
      const memo = row.getAttribute("data-memo") || "";
      row._ctx = { taskId: row.getAttribute("data-task") || "", logId: row.getAttribute("data-log") || "", at: row.getAttribute("data-at") || "", recId: row.getAttribute("data-rec") || "" };
      row.innerHTML = `
        <div class="kc-lb">結果</div>
        <select class="kc-input kc-he-result">
          <option value="">（変えない）</option>
          ${結果の選択肢.map((k) => `<option value="${esc(k)}"${k === cur ? " selected" : ""}>${esc(k)}</option>`).join("")}
        </select>
        <div class="kc-lb">メモ</div>
        <textarea class="kc-input kc-he-memo" rows="3">${esc(memo)}</textarea>
        <div><button type="button" class="kc-zsum-x kc-he-rec">🎧 この時の録音を取り込み直す</button> <span class="note kc-he-recst"></span></div>
        <div class="kc-modal-foot">
          <button type="button" class="btn kc-he-save">直す</button>
          <button type="button" class="btn ghost kc-he-cancel">やめる</button>
          <span class="rev-status kc-he-st"></span>
        </div>`;
      return;
    }

    if (tt.closest(".kc-he-cancel")) { renderHistoryInto(histBox, id); return; }

    // この時の録音を取り込み直す：その記録の録音（無ければ同じ日時の通話の録音）を要約し直して、メモの要約の部分を入れかえる（2026-11-07）
    const recBtn = tt.closest(".kc-he-rec");
    if (recBtn) {
      const row = recBtn.closest(".kc-hist-row"); const ctx = (row && row._ctx) || {};
      const st = row.querySelector(".kc-he-recst"), ta = row.querySelector(".kc-he-memo");
      recBtn.disabled = true; if (st) st.textContent = "録音を探して、要約し直しています…（30秒ほど）";
      try {
        const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/history/resummary`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ logId: ctx.logId || "", recId: ctx.recId || "", at: ctx.at || "" }) });
        const d = await r.json(); if (!r.ok || d.error) throw new Error(d.error || "取り込めませんでした");
        // 前の要約（見出しつき・見出しなしの「・相手／要点／反応／次回／会話なし」の行）を外して、新しい要約を足す
        let body = String(ta.value || "");
        const hi = body.indexOf("【通話録音の要約】"); if (hi >= 0) body = body.slice(0, hi);
        body = body.split("\n").filter((l) => !/^\s*・?\s*(相手|要点|反応|次回)\s*[:：]|^\s*・?\s*会話なし/.test(l)).join("\n").trim();
        const sum = String(d.summary || "").trim();
        const sec = d.duration ? `・${d.duration}秒` : "";
        if (d.kind === "failed") { if (st) st.textContent = `${d.when || ""}の通話（録音${sec}）は見つかりましたが、要約を作れませんでした。少し待ってからもう一度押してください（メモは変えていません）。`; recBtn.disabled = false; return; }
        const none = d.kind === "none";
        let sum2 = sum; const first = sum.split("\n")[0];
        if (first && !/^・/.test(first) && body.split(/[、,\n]/).map((x) => x.trim()).includes(first.trim())) sum2 = sum.split("\n").slice(1).join("\n").trim();
        ta.value = none ? body : (body ? (sum2 ? `${body}\n${sum2}` : body) : sum);
        if (st) st.textContent = none ? `${d.when || ""}の通話（録音${sec}）は、会話がありませんでした（留守電・不在など）。要約は入れていません。「直す」で保存してください。` : `${d.when || ""}の通話（録音${sec}）から入れました。確かめて「直す」で保存してください。`;
      } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
      recBtn.disabled = false;
      return;
    }

    const saveBtn = tt.closest(".kc-he-save");
    if (saveBtn) {
      const row = saveBtn.closest(".kc-hist-row");
      const ctx = (row && row._ctx) || {};
      const result = (row.querySelector(".kc-he-result") || {}).value || "";
      const memo = (row.querySelector(".kc-he-memo") || {}).value || "";
      const st = row.querySelector(".kc-he-st");
      if (!result && !memo) { if (st) st.textContent = "結果かメモを入れてください"; return; }
      if (st) st.textContent = "直しています…";
      try {
        const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/history/edit`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskId: ctx.taskId || undefined, logId: ctx.logId || undefined, result, memo }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "直せませんでした");
        renderHistoryInto(histBox, id);
      } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
      return;
    }
  });

  // 「ステージだけ変える」：記録はせず、ステージ（リード状況）だけを変えてSFにも反映
  const stageOnly = m.el.querySelector("#kcStageOnly");
  if (stageOnly) stageOnly.addEventListener("click", async () => {
    const sel = m.el.querySelector("#kcStatus");
    const val = sel ? sel.value : "";
    if (!val) { say("kcStageSt", "変えるステージを選んでください", 4000); return; }
    stageOnly.disabled = true;
    say("kcStageSt", "変えています…");
    try {
      const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/stage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ stage: val }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "変えられませんでした");
      const lb = sel.tagName === "SELECT" ? (sel.options[sel.selectedIndex] || {}).textContent : val;
      const now = m.el.querySelector(".kc-stage-now"); if (now) now.textContent = lb || val;
      x["ステージ"] = val;
      const rowCell = document.querySelector(`tr[data-id="${id}"] td:nth-child(2)`);
      if (rowCell) rowCell.textContent = lb || val;
      say("kcStageSt", d.sf && d.sf.ok ? "変えました（SFにも反映）" : `変えました${d.sf && d.sf.reason ? `（SFは未反映：${d.sf.reason}）` : ""}`, 6000);
    } catch (e) { say("kcStageSt", "失敗：" + e.message, 6000); }
    finally { stageOnly.disabled = false; }
  });

  // 下書きがあれば復元する
  if (draft) {
    const rs = m.el.querySelector("#kcResult"); if (rs && draft.result) rs.value = draft.result;
    const mm = m.el.querySelector("#kcMemo"); if (mm && draft.memo) mm.value = draft.memo;
    const ss = m.el.querySelector("#kcStatus"); if (ss && draft.status) ss.value = draft.status;
  }

  const picked = () => (m.el.querySelector("#kcResult") || {}).value || "";

  // 結果に応じて理由チップを出す。チップを押すとメモに追記される。
  const memoEl = () => m.el.querySelector("#kcMemo");
  const appendMemo = (text) => {
    const el = memoEl(); if (!el) return;
    const cur = String(el.value || "").trim();
    if (cur.split(/[、,\n]/).map((s) => s.trim()).includes(text)) return;   // 同じものは足さない
    el.value = cur ? `${cur}、${text}` : text;
  };
  const reasonBox = m.el.querySelector("#kcReason");
  const drawReason = async () => {
    if (!reasonBox) return;
    const v = picked();
    const rankBox = m.el.querySelector("#kcRankBox");
    if (rankBox) rankBox.hidden = !/不在/.test(v);   // 担当者不在のときだけABCランクを出す
    let title = "", kind = "";
    if (/お断り|断り/.test(v)) { title = "断り理由（押すとメモに追加）"; kind = "断り"; }
    else if (/不在/.test(v)) { title = "不在の状況（押すとメモに追加）"; kind = "不在"; }
    else if (/使わ|現アナ|アナ|欠番|不通/.test(v)) { title = "番号の状態（押すとメモに追加）"; kind = "番号"; }
    if (!kind) { reasonBox.hidden = true; reasonBox.innerHTML = ""; return; }
    if (!_reasonChips) {
      try { const d = await (await fetch("/api/calls/reason-chips")).json(); _reasonChips = (d && d.chips) || {}; } catch { _reasonChips = {}; }
    }
    const chips = (_reasonChips && _reasonChips[kind]) || [];
    reasonBox.hidden = false;
    reasonBox.innerHTML = `<div class="kc-lb">${esc(title)}</div><div class="kc-reason-chips">` +
      chips.map((c) => `<span class="kc-reason-wrap"><button type="button" class="kc-reason-chip">${esc(c)}</button><button type="button" class="kc-reason-x" data-del="${esc(c)}" title="この文言を消す">×</button></span>`).join("") +
      `<button type="button" class="kc-reason-add" title="よく使う文言を足す">＋ 追加</button></div>`;
    reasonBox.querySelectorAll(".kc-reason-chip").forEach((b) =>
      b.addEventListener("click", () => appendMemo(b.textContent)));
    // ＋：その場で文言を足す（みんなで共有・次回からも出る）
    const addBtn = reasonBox.querySelector(".kc-reason-add");
    if (addBtn) addBtn.addEventListener("click", async () => {
      const v2 = prompt("よく使う文言を足します（例：担当者が退職）");
      if (!v2 || !v2.trim()) return;
      try {
        const d = await (await fetch("/api/calls/reason-chips", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind, add: v2.trim() }),
        })).json();
        if (!d.ok) throw new Error(d.error || "足せませんでした");
        _reasonChips[kind] = d.chips;
        drawReason();
      } catch (e) { alert(e.message); }
    });
    // ×：いらない文言を消す
    reasonBox.querySelectorAll(".kc-reason-x").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`「${b.dataset.del}」を消します。よろしいですか？`)) return;
      try {
        const d = await (await fetch("/api/calls/reason-chips", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind, remove: b.dataset.del }),
        })).json();
        if (!d.ok) throw new Error(d.error || "消せませんでした");
        _reasonChips[kind] = d.chips;
        drawReason();
      } catch (e) { alert(e.message); }
    }));
    // 使われていない番号は、メモに自動でフラグを付ける
    if (kind === "番号") appendMemo("【使われていない番号】");
  };
  const resultSel = m.el.querySelector("#kcResult");
  if (resultSel) resultSel.addEventListener("change", drawReason);
  drawReason();
  wireApoBox(m);
  wireImpBox(m, x);

  wireQuickNext(m);
  if (!histOnly) wireZoomSummary(m, id);
  openSlotPanel(m, x);
  openCompanyPanel(m, x["会社名"] || "", x);
  dockRecordPanels(m);

  m.el.querySelector("#kcSave").addEventListener("click", async () => {
    const 結果 = picked();
    if (!結果) { say("kcSaveSt", "結果を選んでください", 4000); return; }
    const absentRank = (m.el.querySelector("#kcAbsentRank") || {}).value || "";
    if (/不在/.test(結果) && !absentRank) { say("kcSaveSt", "担当者不在ランク（A・B・C）を選んでください", 4000); return; }
    // 断られたときは、次にかける日を必ず入れる
    if (/断り/.test(結果) && !m._hold && !((m.el.querySelector("#kcNext") || {}).value || "")) {
      say("kcSaveSt", "お断りのときは「次回いつかける？」の日付を入れるか、「当分架電しない」を押してください", 5000);
      const nx = m.el.querySelector("#kcNext"); if (nx) { nx.focus(); nx.classList.add("kc-need"); setTimeout(() => nx.classList.remove("kc-need"), 2500); }
      return;
    }
    // アポ獲得：商談日時は必須。ここで入れた内容で、カレンダーの予定とkinbotのアポを作る
    let apoBody = null;
    const apoBox = m.el.querySelector("#kcApoBox");
    if (/アポ獲得/.test(結果) && apoBox && !apoBox.hidden) {
      const gv = (sel) => String((m.el.querySelector(sel) || {}).value || "").trim();
      const need = (sel, msg) => {
        say("kcSaveSt", msg, 5000);
        const el = m.el.querySelector(sel); if (el) { el.focus(); el.classList.add("kc-need"); setTimeout(() => el.classList.remove("kc-need"), 2500); }
      };
      const ad = gv("#kcApoDate"), at = gv("#kcApoTime");
      if (!ad) { need("#kcApoDate", "アポの商談日（日付）を入れてください"); return; }
      if (!at) { need("#kcApoTime", "アポの商談時間を選んでください"); return; }
      const startIso = `${ad}T${at}:00+09:00`;
      if (Date.parse(startIso) < Date.now()) { need("#kcApoDate", "商談日時が過去になっています。日時を確かめてください"); return; }
      const em = gv("#kcApoEmail");
      if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { need("#kcApoEmail", "メールアドレスの形が正しくありません"); return; }
      if (!em && !confirm("先方のメールアドレスが空です。確定メールは送られません。このまま登録しますか？")) return;
      apoBody = {
        start: startIso, minutes: gv("#kcApoMins") || "60",
        company: x["会社名"] || "", person: kcSurnameOnly(gv("#kcApoPerson")), email: em, cc: gv("#kcApoCc"), phone: gv("#kcApoPhone"),
        business: gv("#kcApoBiz"), memo: gv("#kcMemo"), tag: gv("#kcApoTag") || "初回",
      };
    }
    const btn = m.el.querySelector("#kcSave");
    btn.disabled = true;
    say("kcSaveSt", "記録しています…");
    try {
      const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/record`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          result: 結果,
          absentRank,
          memo: m.el.querySelector("#kcMemo").value,
          // 説明に入れたZoom録音の要約（使用済みにして、後から二重に入らないようにする）
          zoomRecId: (m._zoomRecId && ((m._zsumText && m.el.querySelector("#kcMemo").value.includes(m._zsumText)) || /【通話録音の要約】/.test(m.el.querySelector("#kcMemo").value) || !m._zsumText)) ? m._zoomRecId : "",
          status: m.el.querySelector("#kcStatus").value,
          // Salesforceのリードの状態も、この値で書き換える
          leadStatus: m.el.querySelector("#kcStatus").value,
          // 次回架電日（ネクストアクション日）。SFのリード項目に書く。
          // アポ獲得のときは次回架電日はいらない（おすすめの日程を押した日がここに残っていても送らない）
          nextAction: apoBody ? "" : ((m.el.querySelector("#kcNext") || {}).value || ""),
          // 次回の架電時間（HH:MM）。kincallで予定日時として持ち、時刻が来たら上に出す。
          nextTime: apoBody ? "" : ((m.el.querySelector("#kcNextTime") || {}).value || ""),
          // 当分架電しない（日付なし。サーバーで約半年先にしておく）
          hold: !apoBody && !!m._hold,
          // アポ獲得のときだけ：アポの内容（サーバーでカレンダーの予定とkinbotのアポを作る）
          apo: apoBody || undefined,
          // 断り理由タグ（リサイクル復活の温度に使う）
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "記録できませんでした");
      // 担当者の印象（欄が出ていて、何か入っているときだけ）
      if (m._imp && m._imp.visible() && m._imp.filled()) {
        fetch("/api/calls/impression", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetId: id, ...m._imp.value() }) }).catch(() => {});
      }

      // 読み込み直さず、その行だけを書き換える。
      // （毎回読み込むと、しぼり込みや見ている場所が消えてしまうため）
      const sel = m.el.querySelector("#kcStatus");
      if (sel && sel.value) {
        const lb = sel.tagName === "SELECT"
          ? (sel.options[sel.selectedIndex] || {}).textContent
          : sel.value;
        if (lb) x["ステージ"] = String(lb).trim();
      }
      x["履歴数"] = Number(x["履歴数"] || 0) + 1;
      x["最終ステータス"] = 結果;
      { const mv = String((m.el.querySelector("#kcMemo") || {}).value || "").trim(); if (mv) { x["最終コメント"] = mv.slice(0, 300); x["最終メモの人"] = (window.KC_ME_NAME || ""); x["最終メモの日時"] = new Date().toISOString(); }
        x["最終架電の人"] = (window.KC_ME_NAME || ""); x["最終架電の日時"] = new Date().toISOString(); x["最終架電の結果"] = 結果; x["最終架電のメモ"] = mv.slice(0, 300); }
      x["最終日時"] = new Date().toISOString();
      if (d.sf && d.sf.nextCallAt) x["次回予定"] = d.sf.nextCallAt;
      updateRow(x);
      // アポ獲得、または次回予定を入れたときは、一覧を描き直して並びを整える
      if (isApoDone(x) || (d.sf && d.sf.nextCallAt)) render();
      // 記録しただけでは下に残さない（「—」で最小化したときだけ残す）。
      // もし最小化してあった同じ相手が残っていれば、それは消す。
      dockItems = dockItems.filter((d) => d.id !== id);
      renderDock();
      m._saved = true;
      // 記録したら、✓を出しながら窓を左へすべらせ、表のひとつ下のリードの記録を右からすべり込ませる（2026-11-07 田中さん：次に行った感）
      const nx = m._nextId && document.querySelector(`.kc-table tbody tr[data-id="${CSS.escape(m._nextId)}"]`) ? m._nextId : "";
      if (nx) {
        const md = m.el.querySelector(".kc-modal");
        if (md) { md.insertAdjacentHTML("beforeend", `<div class="kc-done-ov"><span class="ck">✓</span><b>記録しました</b><small>次のリードへ ›</small></div>`); }
        setTimeout(() => { if (md) md.classList.add("kc-slide-out-l"); }, 380);
        setTimeout(() => {
          m.close();
          const tr = document.querySelector(`.kc-table tbody tr[data-id="${CSS.escape(nx)}"]`);
          if (tr) { tr.scrollIntoView({ block: "center" }); tr.classList.add("kc-row-flash"); setTimeout(() => tr.classList.remove("kc-row-flash"), 1600); }
          openTarget(nx, undefined, { slide: "next", prevDone: { company: x["会社名"] || "", result: 結果 || "" } });
        }, 600);
      } else m.close();
      const 代理 = d.sf && d.sf["代理"] ? `（${d.sf["代理"]}さんとして残しました）` : "";
      const 次回 = d.sf && d.sf.hold ? `　当分架電しない（${Number(d.sf.hold.slice(5, 7))}/${Number(d.sf.hold.slice(8, 10))}まで今日かけるリードに出しません）`
        : d.sf && d.sf.nextAction ? `　次回架電日=${d.sf.nextAction} をSFに書きました` : "";
      const 次回注意 = d.sf && d.sf.nextActionNote ? `　※${d.sf.nextActionNote}` : "";
      // アポを登録したときの結果（誰に割り振ったか・カレンダーに作れたか）
      let アポ文 = "";
      if (d.apo) {
        if (d.apo.ok === false) {
          アポ文 = `　※アポの登録に失敗しました：${d.apo.error || ""}`;
          alert(`記録は残りましたが、アポの登録に失敗しました。\n${d.apo.error || ""}\n\nアポ一覧の「＋アポを手で追加」から登録してください。`);
        } else if (d.apo.already) {
          アポ文 = "　このアポはすでに登録されています";
        } else {
          const a = d.apo.assign;
          アポ文 = a && a.ok && a.assigned
            ? `　アポを登録し、${a.assigned.name || a.assigned.email}さんに割り振りました`
            : `　アポを登録しました（担当はまだ決まっていません${a && a.reason ? `：${a.reason}` : ""}）`;
          if (d.apo.calendar && d.apo.calendar !== "ok") アポ文 += `　※${d.apo.calendar}`;
        }
      }
      say("clStatus", (d.sf && d.sf.ok
        ? `記録しました${代理 || "（Salesforceにも残しました）"}`
        : `記録しました${d.sf && d.sf.reason ? `（SFへは残せません：${d.sf.reason}）` : ""}`) + 次回 + 次回注意 + アポ文, アポ文 ? 15000 : 8000);
      // 実績の数だけ、そっと更新する（一覧は読み直さない）
      loadStats();
      loadToday();   // ヘッダーの「今日の架電結果」も更新
    } catch (e) {
      say("kcSaveSt", "失敗：" + e.message, 8000);
      btn.disabled = false;
    }
  });
}

// カレンダーの予定名の種別（【初回】／【初回/過去失注】／【初回/フロッグ】）の初期値を、リードのソースから決める
function kcApoTagOf(x) {
  const src = String((x && x["ソース"]) || "").trim();
  const ln = String((x && (x["元のリスト"] || x["リスト名"])) || "");
  // ディーラーのリストは新規リストの扱い（もとがフロッグ・MO失注などでも【初回】）（2026-11-04）
  if (src === "LINE" || /(^|[^A-Za-z])LINE/i.test(String((x && x["リスト名"]) || "").normalize("NFKC"))) return "初回/LINE";   // LINEリスト（2026-11-05）
  if (["ディーラー", "ホテル", "販売・接客", "不動産"].includes(src) || /ディーラー|ホテル|接客|不動産/.test(String((x && x["リスト名"]) || "").normalize("NFKC"))) return "初回";
  if (/フロッグ/.test(src) || /フロッグ/.test(ln)) return "初回/フロッグ";
  if (/メルマガ/.test(src) || /メルマガ/.test(ln)) return "初回/メルマガ";
  if (/MO\s*失注/i.test(src) || /MO\s*失注/i.test(ln)) return "初回/MO失注";
  if (/過去失注|クロス失注/.test(src) || /過去失注|過去リスト|クロス失注/.test(ln)) return "初回/過去失注";
  return "初回";
}
// アポの商談時間の選択肢（8:00〜20:45、15分きざみ）。おすすめの日程にない時間も選べるように。
function kcApoTimeOptions() {
  let h = `<option value="">時間</option>`;
  for (let hh = 8; hh <= 20; hh++) for (const mm of ["00", "15", "30", "45"]) {
    const v = `${String(hh).padStart(2, "0")}:${mm}`;
    h += `<option value="${v}">${v}</option>`;
  }
  return h;
}
// 日本時間の今日（YYYY-MM-DD）。過去の日を選べないようにするため。
function kcTodayJst() {
  const d = new Date(Date.now() + 9 * 3600000);
  return d.toISOString().slice(0, 10);
}
// 結果で「アポ獲得」を選んだら、アポの内容欄を出す（次回架電の欄はいらないので隠す）。
// 選んだ日時にクローザーが空いているかも、その場で見せる（割り振れない時間に入れてしまわないように）。
// 担当者の印象の欄：結果が「担当者接触：〜」のときだけ開いて出す。前回の印象があれば入れた状態で開く。入力は任意
function wireImpBox(m, x) {
  const box = m.el.querySelector("#kcImpBox"), sel = m.el.querySelector("#kcResult");
  if (!box || !sel) return;
  const st = { gender: "", age: "", tags: [] };
  const nameIn = box.querySelector("#kcImpName");
  const draw = () => {
    box.querySelectorAll('[data-imp="gender"] .kc-chip').forEach((b) => b.classList.toggle("on", b.dataset.v === st.gender));
    box.querySelectorAll('[data-imp="age"] .kc-chip').forEach((b) => b.classList.toggle("on", b.dataset.v === st.age));
    box.querySelectorAll('[data-imp="tags"] .kc-chip').forEach((b) => { const on = st.tags.includes(b.dataset.v); b.classList.toggle("on", on); b.disabled = !on && st.tags.length >= 2; });
    const n = (st.gender ? 1 : 0) + (st.age ? 1 : 0) + (st.tags.length ? 1 : 0);
    const lb = box.querySelector("#kcImpSt");
    lb.textContent = n === 0 ? "未入力" : n === 3 ? "入力済み" : "一部入力";
    lb.className = "kc-imp-st " + (n === 0 ? "none" : n === 3 ? "done" : "part");
  };
  const tagsBox = box.querySelector('[data-imp="tags"]');
  const setTags = (tags) => {
    tagsBox.innerHTML = tags.map((t) => `<button type="button" class="kc-chip" data-v="${esc(t)}">${esc(t)}</button>`).join("");
    tagsBox.querySelectorAll(".kc-chip").forEach((b) => b.addEventListener("click", () => {
      const v = b.dataset.v;
      st.tags = st.tags.includes(v) ? st.tags.filter((t) => t !== v) : (st.tags.length < 2 ? [...st.tags, v] : st.tags);
      draw();
    }));
  };
  box.querySelectorAll('[data-imp="gender"] .kc-chip').forEach((b) => b.addEventListener("click", () => { st.gender = st.gender === b.dataset.v ? "" : b.dataset.v; draw(); }));
  box.querySelectorAll('[data-imp="age"] .kc-chip').forEach((b) => b.addEventListener("click", () => { st.age = st.age === b.dataset.v ? "" : b.dataset.v; draw(); }));
  setTags(["優しい", "冷たい", "話聞いてくれた", "質問してくる", "そっけない"]);
  draw();
  // 前回の印象（同じ担当者）を入れた状態にする
  const loadPrev = async () => {
    try {
      const d = await (await fetch(`/api/calls/impression?targetId=${encodeURIComponent(x.id)}&name=${encodeURIComponent(nameIn.value.trim())}`)).json();
      if (Array.isArray(d.tags) && d.tags.length) setTags(d.tags);
      const p = d.impression;
      const pv = box.querySelector("#kcImpPrev");
      if (p) {
        st.gender = p.gender || ""; st.age = p.ageBand || ""; st.tags = (p.impressions || []).slice(0, 2);
        const dt = p.updatedAt ? new Date(p.updatedAt) : null;
        pv.textContent = `前回の印象を入れています${dt ? `（${dt.getMonth() + 1}/${dt.getDate()}${p.sameLead ? "" : "・別のリスト"}）` : ""}`;
      } else pv.textContent = "";
      draw();
    } catch {}
  };
  loadPrev();
  let nt = 0; nameIn.addEventListener("input", () => { clearTimeout(nt); nt = setTimeout(loadPrev, 500); });
  const show = () => { box.hidden = !/^担当者接触/.test(sel.value || ""); };
  sel.addEventListener("change", show); show();
  m._imp = {
    visible: () => !box.hidden,
    filled: () => !!(st.gender || st.age || st.tags.length),
    value: () => ({ name: nameIn.value.trim(), gender: st.gender, ageBand: st.age, impressions: st.tags }),
  };
}
function wireApoBox(m) {
  const box = m.el.querySelector("#kcApoBox");
  const sel = m.el.querySelector("#kcResult");
  if (!box || !sel) return;
  const nextWrap = m.el.querySelector("#kcNextWrap");
  const saveBtn = m.el.querySelector("#kcSave");
  const dt = box.querySelector("#kcApoDate"), tm = box.querySelector("#kcApoTime");
  const mins = box.querySelector("#kcApoMins"), free = box.querySelector("#kcApoFree");
  dt.min = kcTodayJst();
  const setTime = (v) => {
    const t = String(v || "").slice(0, 5);
    if (!t) return;
    if (![...tm.options].some((o) => o.value === t)) tm.add(new Option(t, t));
    tm.value = t;
  };
  let timer = null, seq = 0;
  const checkFree = () => {
    clearTimeout(timer);
    free.className = "kc-apo-free";
    if (!dt.value || !tm.value) { free.textContent = "右の「おすすめの日程」を押すか、日付と時間を選んでください"; return; }
    free.textContent = "この時間の空きを調べています…";
    const my = ++seq;
    timer = setTimeout(async () => {
      try {
        const start = `${dt.value}T${tm.value}:00+09:00`;
        const d = await (await fetch(`/api/calls/apo-free?start=${encodeURIComponent(start)}&minutes=${encodeURIComponent(mins.value)}`)).json();
        if (my !== seq) return;   // あとから選び直していたら、古い結果は出さない
        if (!d.ok) throw new Error(d.error || "");
        const n = (d.空き || []).length;
        if (!d.対象人数) { free.textContent = d.reason || "空きを確かめられませんでした（登録はできます）"; return; }
        if (n) {
          free.className = "kc-apo-free ok";
          free.textContent = `この時間に空いている担当：${n}/${d.対象人数}人（${d.空き.join("・")}）`;
        } else {
          free.className = "kc-apo-free warn";
          free.textContent = "この時間はクローザー全員に予定があります。登録はできますが、自動では割り振れず、Chatに知らせが出ます。";
        }
      } catch (e) {
        if (my !== seq) return;
        free.textContent = "空きを確かめられませんでした（登録はできます）";
      }
    }, 350);
  };
  [dt, tm, mins].forEach((el) => el.addEventListener("change", checkFree));
  // カレンダーに入る予定名の見本（種別・先方担当を変えるとすぐ変わる）
  const tagSel = box.querySelector("#kcApoTag"), personIn = box.querySelector("#kcApoPerson"), titleEl = box.querySelector("#kcApoTitle");
  const company = String((m.el.querySelector(".kc-co-name, .kc-modal-title") || {}).textContent || "").trim();
  const drawTitle = () => {
    if (!titleEl || !tagSel) return;
    const p = String((personIn && personIn.value) || "").trim().replace(/\s*様$/, "");
    titleEl.textContent = `カレンダーの予定名：【${tagSel.value}】${box.dataset.company || company || "会社名"}${p ? `/${p}様` : ""}`;
  };
  if (tagSel) tagSel.addEventListener("change", drawTitle);
  if (personIn) personIn.addEventListener("input", drawTitle);
  drawTitle();
  const sync = () => {
    const on = /アポ獲得/.test(sel.value || "");
    box.hidden = !on;
    if (nextWrap) nextWrap.hidden = on;
    if (saveBtn) saveBtn.textContent = on ? "記録してアポを登録" : "記録する";
    if (on && !dt.value) {
      // 先に「おすすめの日程」を押していたら、その日時を使う
      const nx = m.el.querySelector("#kcNext"), nt = m.el.querySelector("#kcNextTime");
      if (nx && nx.value) dt.value = nx.value;
      if (nt && nt.value) setTime(nt.value);
    }
    if (on) checkFree();
  };
  sel.addEventListener("change", sync);
  // おすすめの日程を押したときに、アポの日時へ入れるための入口
  m._apoFill = (date, time) => {
    if (box.hidden) return false;
    dt.value = date; setTime(time); checkFree();
    return true;
  };
  sync();
}

// 過去リスト（クロス失注）・MO失注のリードなら、記録の窓に失注の内容を出す（かける前に理由が分かるように）
function kcLossBox(x) {
  const g = (k) => String((x && (x[k] || (x.追加 && x.追加[k]))) || "").trim();
  const big = g("失注理由（大項目）"), mid = g("失注理由（中項目）"), det = g("失注理由詳細");
  const lost = g("失注日"), next = g("失注後次回アクション日"), owner = g("商談所有者"), kind = g("商談の種類");
  if (!big && !mid && !det && !lost && !next) return "";
  // 失注日・次回アクション日は西暦まで出す（2026-11-02）。2026-10-14 / 2026/10/14 / 2026年10月14日 のどれでも
  const d = (v) => { const m = String(v).normalize("NFKC").match(/(\d{4})\s*[-\/年.]\s*(\d{1,2})\s*[-\/月.]\s*(\d{1,2})/); return m ? `${m[1]}/${+m[2]}/${+m[3]}` : v; };
  return `<div class="kc-loss">
    <div class="kc-loss-h">${hubIco("archive")}前回の失注${lost ? `（${esc(d(lost))}）` : ""}${kind ? `<span class="kc-loss-o">${esc(kind)}</span>` : ""}${owner ? `<span class="kc-loss-o">商談：${esc(owner)}</span>` : ""}</div>
    ${big || mid ? `<div class="kc-loss-r"><b>${esc(big)}</b>${mid ? ` ／ ${esc(mid)}` : ""}</div>` : ""}
    ${det ? `<div class="kc-loss-d">${esc(det)}</div>` : ""}
    ${next ? `<div class="kc-loss-n">次回アクション日：${esc(d(next))}</div>` : ""}
  </div>`;
}
// ===== 発信の確認 ＋ kincallの中のZoom電話（Zoom Phone Smart Embed） =====
// 電話番号を押したら、すぐかけずに「発信しますか？」を出す。
// 埋め込みがONなら、kincallの中のZoom電話からかける（切る・ミュート・録音はその中で操作）。
const ZP_ORIGIN = "https://applications.zoom.us";
let _zpReady = false, _zpQueue = [], _zpCallerId = null;
function zpE164(v) {
  let d = String(v || "").normalize("NFKC").replace(/[^0-9+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("0")) return "+81" + d.slice(1);
  return d;
}
function zpPost(msg) {
  const f = document.getElementById("kcZpFrame");
  if (f && f.contentWindow) f.contentWindow.postMessage(msg, ZP_ORIGIN);
}
function zpPanel(open) {
  let el = document.getElementById("kcZp");
  if (!el) {
    el = document.createElement("div");
    el.id = "kcZp"; el.className = "kc-zp min";
    el.innerHTML = `<div class="kc-zp-head" id="kcZpHead"><span>📞 Zoom電話</span><span class="kc-zp-st" id="kcZpSt"></span><button type="button" class="kc-zp-btn" id="kcZpMin" title="小さくする／ひらく">▲</button></div>
      <div class="kc-zp-body"><iframe id="kcZpFrame" src="${ZP_ORIGIN}/integration/phone/embeddablephone/home" allow="microphone; autoplay; clipboard-read; clipboard-write ${ZP_ORIGIN}"></iframe></div>`;
    document.body.appendChild(el);
    const f = el.querySelector("#kcZpFrame");
    f.addEventListener("load", () => setTimeout(() => {
      zpPost({ type: "zp-init-config", data: { enableSavingLog: false, enableAutoLog: false, enableContactSearching: false, enableContactMatching: false, enableAISummary: true, disableInactiveTabCallEvent: true } });
      _zpReady = true;
      const q = _zpQueue; _zpQueue = []; q.forEach(zpPost);
    }, 1500));
    el.querySelector("#kcZpMin").addEventListener("click", (e) => { e.stopPropagation(); zpToggle(el.classList.contains("min")); });
    // 見出しをドラッグで動かせる
    const head = el.querySelector("#kcZpHead");
    let dx = 0, dy = 0, drag = false;
    head.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; drag = true; const r = el.getBoundingClientRect(); dx = e.clientX - r.left; dy = e.clientY - r.top; head.setPointerCapture(e.pointerId); });
    head.addEventListener("pointermove", (e) => { if (!drag) return; el.style.left = Math.max(0, Math.min(window.innerWidth - 120, e.clientX - dx)) + "px"; el.style.top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - dy)) + "px"; el.style.bottom = "auto"; });
    head.addEventListener("pointerup", () => { drag = false; });
  }
  if (open) zpToggle(true);
  return el;
}
function zpToggle(open) {
  const el = document.getElementById("kcZp"); if (!el) return;
  el.classList.toggle("min", !open);
  const b = el.querySelector("#kcZpMin"); if (b) b.textContent = open ? "▼" : "▲";
}
let _zpDialSeq = 0, _zpGotEvent = 0;
async function zpDial(number) {
  const el = zpPanel(true);
  if (_zpCallerId === null) {
    try { _zpCallerId = ((await (await fetch("/api/zoom-phone/caller-id")).json()) || {}).callerId || ""; } catch { _zpCallerId = ""; }
  }
  const e164 = zpE164(number);
  const send = (withCaller) => {
    const msg = { type: "zp-make-call", data: { number: e164, autoDial: true, ...(withCaller && _zpCallerId ? { callerId: _zpCallerId } : {}) } };
    if (_zpReady) zpPost(msg); else _zpQueue.push(msg);
  };
  // つながらないとき用：Zoomアプリ（デスクトップ）でかけるリンク
  const st = el && el.querySelector("#kcZpSt");
  let alt = el && el.querySelector("#kcZpAlt");
  if (el && !alt) {
    alt = document.createElement("a");
    alt.id = "kcZpAlt"; alt.className = "kc-zp-alt";
    el.querySelector(".kc-zp-head").insertBefore(alt, el.querySelector("#kcZpMin"));
    alt.addEventListener("click", (e) => e.stopPropagation());
  }
  if (alt) { alt.href = `zoomphonecall://${telOf(number)}`; alt.textContent = "Zoomアプリでかける"; alt.title = "埋め込みの電話でかからないときは、Zoomアプリから発信します"; }
  // かからないときの確認
  if (el && !el.querySelector("#kcZpChk")) {
    const chk = document.createElement("button");
    chk.type = "button"; chk.id = "kcZpChk"; chk.className = "kc-zp-btn"; chk.textContent = "かからないとき"; chk.title = "Zoom電話でかけられないときの確認";
    el.querySelector(".kc-zp-head").insertBefore(chk, el.querySelector("#kcZpMin"));
    chk.addEventListener("click", (e) => { e.stopPropagation(); zpCheckModal(); });
  }
  if (st) st.textContent = "発信しています…";
  const seq = ++_zpDialSeq, t0 = Date.now();
  send(true);
  // 8秒たっても呼び出し・通話の合図が来なければ、発信者番号を付けずにもう一度かける（番号の指定で弾かれる場合があるため）
  if (_zpCallerId) setTimeout(() => {
    if (seq !== _zpDialSeq || _zpGotEvent > t0) return;
    console.warn("[Zoom電話] 呼び出しにならないため、発信者番号なしでかけ直します");
    if (st) st.textContent = "かけ直しています…";
    send(false);
  }, 8000);
}
// 埋め込みZoom電話からの合図（通話中・終了・録音完了）
window.addEventListener("message", (e) => {
  if (e.origin !== ZP_ORIGIN || !e.data || typeof e.data.type !== "string") return;
  const ty = e.data.type;
  const st = document.getElementById("kcZpSt");
  if (st) {
    if (ty === "zp-call-ringing-event") st.textContent = "呼び出し中…";
    else if (ty === "zp-call-connected-event") st.textContent = "通話中";
    else if (ty === "zp-call-ended-event") st.textContent = "終了";
  }
  if (/^zp-call-(ringing|connected|ended)/.test(ty)) _zpGotEvent = Date.now();
  if (/^zp-call-/.test(ty)) document.dispatchEvent(new CustomEvent("kc-zoom-event", { detail: { type: ty, data: e.data.data || {} } }));
});
// Zoom電話でかけられないときの確認（自分の状態と、直し方。管理者・クローザーにはメンバー全員の状態も）
async function zpCheckModal() {
  const m = openModal("Zoom電話でかけられないとき", `<div id="zpChk"><div class="note">確認しています…</div></div>`);
  const box = m.el.querySelector("#zpChk");
  try {
    const d = await (await fetch("/api/zoom-phone/check?fresh=1")).json();
    if (d.error) throw new Error(d.error);
    if (!d.設定済み) { box.innerHTML = `<div class="mm-warn">kinbotにZoom Phoneの連携が設定されていません（管理者の設定）。</div>`; return; }
    const me = d.自分 || {};
    const how = _zoomEmbed ? "kincallの中のZoom電話" : _zoomCall ? "Zoomアプリ（デスクトップ）" : "この端末の電話アプリ";
    const tips = [];
    if (!me.Zoom利用者) tips.push(`あなたのkincallのメール（${esc(me.email)}）が、Zoom Phoneの利用者にいません。Zoomの管理者に「このメールのZoomアカウントにZoom Phoneのライセンスを付ける」か、kincallとZoomでメールアドレスをそろえるよう頼んでください。`);
    else if (!me.電話番号) tips.push("Zoom Phoneの利用者にはいますが、電話番号（外線の番号）が付いていません。番号がないと会社の外へ発信できないことがあります。Zoomの管理者に電話番号の割り当てを頼んでください。");
    if (_zoomEmbed) tips.push("右下の「Zoom電話」の窓で、あなたのZoomアカウントにサインインしているか確かめてください（別の人のアカウントだとかかりません）。サインインの画面が出ないときは、ブラウザをChromeにし、サードパーティのCookieを許可してください。");
    else if (_zoomCall) tips.push("Zoomアプリ（デスクトップ）が入っていて、同じアカウントでサインインしているか確かめてください。アプリが無いと「Zoomでかける」を押しても何も起きません。");
    if (window.innerWidth <= 760 && _zoomOn) tips.push("画面の幅が狭いため、kincallの中のZoom電話ではなくZoomアプリでかける形になっています。ブラウザの窓を広げると、kincallの中でかけられます。");
    const rows = (d.メンバー || []).map((x) => `<tr class="${x.Zoom利用者 && x.電話番号 ? "" : "ng"}"><td>${esc(x.kincallの名前 || "")}<div class="note">${esc(x.役割 || "")}</div></td><td>${esc(x.email)}</td>
      <td>${x.Zoom利用者 ? "○" : "<b>×</b>"}</td><td>${esc(x.内線 || "-")}</td><td>${x.電話番号 ? esc(x.電話番号) : (x.Zoom利用者 ? "<b>なし</b>" : "-")}</td></tr>`).join("");
    box.innerHTML = `
      <div class="zp-me"><div><span class="note">いまのかけ方</span><b>${esc(how)}</b></div>
        <div><span class="note">Zoom Phoneの利用者</span><b>${me.Zoom利用者 ? `○（${esc(me.名前 || "")}${me.内線 ? `・内線 ${esc(me.内線)}` : ""}）` : "×（見つかりません）"}</b></div>
        <div><span class="note">発信者番号</span><b>${me.電話番号 ? esc(me.電話番号) : "なし"}</b></div></div>
      ${tips.length ? `<ol class="zp-tips">${tips.map((t) => `<li>${t}</li>`).join("")}</ol>` : `<div class="note">あなたの設定に問題は見つかりませんでした。つながらないときは、Zoom電話の窓の「Zoomアプリでかける」も試してください。</div>`}
      ${rows ? `<div class="mm-step" style="margin-top:12px">メンバーの状態（×・なし の人はZoomの管理者の設定が必要です）</div>
        <div style="overflow-x:auto"><table class="kc-table zp-t"><thead><tr><th>メンバー</th><th>kincallのメール</th><th>Zoom Phone</th><th>内線</th><th>電話番号</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}`;
  } catch (e) { box.innerHTML = `<div class="mm-warn">確認できませんでした：${esc(e.message)}</div>`; }
}
function kcConfirmDial(number, who) {
  const num = String(number || "").trim();
  if (!num) return;
  const how = _zoomEmbed ? "kincallのZoom電話" : (_zoomCall ? "Zoom Phone" : "この端末の電話");
  const m = openModal("発信しますか？", `
    <div class="kc-dial">
      ${who ? `<div class="kc-dial-who">${esc(who)}</div>` : ""}
      <div class="kc-dial-num">${esc(num)}</div>
      <div class="note" style="text-align:center;margin:4px 0 14px">${esc(how)}でかけます${_zoomOn ? `　<a href="#" id="kcDialChk">かからないとき</a>` : ""}</div>
      <div class="kc-dial-acts">
        <button type="button" class="btn ghost" id="kcDialNo">やめる</button>
        <button type="button" class="btn kc-dial-go" id="kcDialGo">📞 発信する</button>
      </div>
    </div>`);
  const go = m.el.querySelector("#kcDialGo");
  if (go) go.focus();
  m.el.querySelector("#kcDialNo").addEventListener("click", () => m.close());
  const chk = m.el.querySelector("#kcDialChk");
  if (chk) chk.addEventListener("click", (e) => { e.preventDefault(); m.close(); zpCheckModal(); });
  go.addEventListener("click", () => {
    m.close();
    document.dispatchEvent(new CustomEvent("kc-dial", { detail: { number: num } }));
    if (_zoomEmbed) zpDial(num);
    else location.href = callHref(num);
  });
}
// 電話番号のリンクは、押してもすぐかけずに確認を出す
document.addEventListener("click", (e) => {
  const a = e.target && e.target.closest ? e.target.closest("a.kc-tel") : null;
  if (!a) return;
  e.preventDefault(); e.stopPropagation();
  const box = a.closest(".kc-modal");
  const who = box ? ((box.querySelector(".kc-head-co") || {}).textContent || "") : "";
  kcConfirmDial(a.textContent, who);
}, true);

// Zoom Phoneの録音の要約を、記録の窓の「説明」に入れる。
//  ・窓の電話番号を押して架電 → 通話が終わって録音が出たら、自動で説明欄に入れる（15秒ごとに最大8分見る）
//  ・先にZoomでかけてから窓を開いた場合も、直近30分の録音があれば入れる
//  結果（担当者不在など）は架電者が選ぶ。
function wireZoomSummary(m, id) {
  if (!_zoomOn) return;
  const box = m.el.querySelector("#kcZsum");
  const memo = m.el.querySelector("#kcMemo");
  if (!box || !memo) return;
  const MARK = "【通話録音の要約】";
  let watching = 0, since = "";
  const LATEST = ' <button type="button" class="kc-zsum-x" data-zlatest="1">🎧 最新の録音を取り込む</button>';
  const show = (html, withLatest = true) => { box.hidden = false; box.innerHTML = html + (withLatest ? LATEST : ""); };
  const hm = (v) => { const d = new Date(v); return isNaN(d) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  // 見出し（【通話録音の要約】）は付けない。入れた要約は m._zsumText で覚えて、差しかえ・消すときに使う（2026-11-07）
  const removeBlock = () => { const tx = m._zsumText || ""; if (tx && memo.value.includes(tx)) memo.value = memo.value.replace(tx, "").replace(/\n{2,}$/, "").trim(); const i = memo.value.indexOf(MARK); if (i >= 0) memo.value = memo.value.slice(0, i).trim(); m._zsumText = ""; };
  const put = (d, force) => {
    if (m._zsumText && memo.value.includes(m._zsumText)) { if (!force) return; removeBlock(); }
    const sum = String(d.summary || "").trim();
    // 会話が無かった（留守電・不在など）ときは、説明には入れない
    if (/^・?\s*会話なし/.test(sum) && sum.split("\n").filter((l) => l.trim()).length <= 1) {
      m._zoomRecId = d.recId || "";
      show(`<span class="kc-zsum-ok">Zoom録音（${esc(hm(d.at))}の通話）は、会話がありませんでした（留守電・不在など）。結果を選んで記録してください。</span>`, true);
      return;
    }
    // いちばん上の行（不在の状況・断り理由の文言）が、もうメモにあれば重ねない
    let sum2 = sum; const first = sum.split("\n")[0];
    if (first && !/^・/.test(first) && memo.value.split(/[、,\n]/).map((x) => x.trim()).includes(first.trim())) sum2 = sum.split("\n").slice(1).join("\n").trim();
    if (!sum2) { m._zoomRecId = d.recId || ""; return; }
    memo.value = memo.value.trim() ? `${memo.value.trim()}\n${sum2}` : sum2;
    m._zsumText = sum2;
    // 不在の状況・断り理由のボタンを、選んだ文言だけ光らせる
    if (first && !/^・/.test(first)) m.el.querySelectorAll(".kc-reason-chip").forEach((b) => b.classList.toggle("picked", b.textContent.trim() === first.trim()));
    m._zoomRecId = d.recId || "";
    // 結果のプルダウンも、まだ選んでいなければ要約から自動で選ぶ（あとから変えられる）
    let picked = "";
    const sel = m.el.querySelector("#kcResult");
    if (sel && (!sel.value || force) && d.result && [...sel.options].some((o) => o.value === d.result)) {
      sel.value = d.result; picked = d.result;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
    show(`<span class="kc-zsum-ok">✓ Zoom録音（${esc(hm(d.at))}の通話${d.duration ? "・" + Math.round(d.duration) + "秒" : ""}）の要約を入れました${picked ? `。結果は「${esc(picked)}」を自動で選びました` : ""}。確認して記録してください。</span>` +
      (d.used ? ' <span class="kc-zsum-warn">※この録音は別の記録でも使っています</span>' : "") +
      ' <button type="button" class="kc-zsum-x" data-zdel="1">この要約を消す</button>');
  };
  const query = (extra = {}) => {
    const sel = m.el.querySelector("#kcResult");
    const opts = sel ? [...sel.options].map((o) => o.value).filter(Boolean).join("|") : "";
    const qs = new URLSearchParams(); if (since) qs.set("since", since); if (opts) qs.set("opts", opts);
    for (const [k, v] of Object.entries(extra)) qs.set(k, v);
    return fetch(`/api/calls/targets/${encodeURIComponent(id)}/zoom-summary?${qs.toString()}`, { cache: "no-store" }).then((r) => r.json());
  };
  const fetchOnce = async () => {
    try {
      const d = await query();
      if (d && d.summary) { put(d); return true; }
      return d || {};
    } catch { return {}; }
  };
  // いちばん新しい録音を取り込み直す（今の要約は差し替え）
  const latest = async () => {
    watching++;   // 見張りは止める
    show('<span class="kc-zsum-wait">最新の録音を探しています…（要約に少し時間がかかります）</span>', false);
    try {
      const d = await query({ latest: "1" });
      if (d && d.summary) { put(d, true); return; }
      show(`<span class="kc-zsum-wait">${esc((d && d.reason) || "録音が見つかりませんでした")}</span>`);
    } catch { show('<span class="kc-zsum-wait">取り込めませんでした</span>'); }
  };
  const watch = async () => {
    const my = ++watching;
    show('<span class="kc-zsum-wait">📞 通話が終わると、Zoomの録音から要約をここに入れます…</span>');
    for (let i = 0; i < 32; i++) {   // 15秒ごと × 32回 ≒ 8分
      await new Promise((r) => setTimeout(r, 15000));
      if (my !== watching || !document.body.contains(m.el) || memo.value.includes(MARK)) return;
      const r = await fetchOnce();
      if (r === true) return;
      if (r && r.ok === false && r.reason) { show(`<span class="kc-zsum-wait">${esc(r.reason)}</span>`); return; }
    }
    if (my === watching && !memo.value.includes(MARK)) show('<span class="kc-zsum-wait">録音が見つかりませんでした（録音が無い通話か、Zoomへの反映待ち）。</span>');
  };
  // ボタン（消す／最新を取り込む）
  box.addEventListener("click", (e) => {
    const b = e.target && e.target.closest ? e.target.closest("button") : null;
    if (!b) return;
    if (b.dataset.zdel) { removeBlock(); m._zoomRecId = ""; show('<span class="kc-zsum-wait">要約を消しました。</span>'); }
    else if (b.dataset.zlatest) latest();
  });
  // 発信したら（確認で「発信する」を押したら）、そこから先の通話を見張る
  const onDial = () => { if (!document.body.contains(m.el)) { document.removeEventListener("kc-dial", onDial); return; } since = new Date().toISOString(); watch(); };
  document.addEventListener("kc-dial", onDial);
  // 埋め込みZoom電話から「通話が終わった」「録音ができた」が来たら、すぐ探す
  const onZoomEv = (e) => {
    if (!document.body.contains(m.el)) { document.removeEventListener("kc-zoom-event", onZoomEv); return; }
    const ty = e.detail && e.detail.type;
    if (memo.value.includes(MARK)) return;
    if (ty === "zp-call-recording-completed-event") fetchOnce();
    else if (ty === "zp-call-ended-event") setTimeout(() => { if (!memo.value.includes(MARK)) fetchOnce(); }, 20000);
  };
  document.addEventListener("kc-zoom-event", onZoomEv);
  // 先にかけてから窓を開いた場合：直近30分の録音があれば入れる。無ければボタンだけ出しておく。
  show("", true);
  if (!memo.value.includes(MARK)) fetchOnce();
}

// 長い列の「もっと見る／閉じる」
document.addEventListener("click", (e) => {
  const b = e.target && e.target.closest ? e.target.closest(".kc-more") : null;
  if (!b) return;
  e.stopPropagation();
  const td = b.closest(".kc-rc-long"); if (!td) return;
  const open = td.classList.toggle("open");
  b.textContent = open ? "閉じる" : "もっと見る";
});
// 表の1行だけを書き換える。
// 一覧ぜんたいを読み直さないので、しぼり込みや見ている場所がそのまま残る。
// 最終架電日を「M/D」で短く表示する（無ければ空）
function lastCallLabel(v) {
  if (!v) return "";
  const t = new Date(v);
  if (isNaN(t.getTime())) return "";
  return `${t.getMonth() + 1}/${t.getDate()}`;
}

function updateRow(x) {
  const tr = document.querySelector(`.kc-table tr[data-id="${x.id}"]`);
  if (!tr) return;
  const stage = tr.querySelector(".kc-stage"); if (stage) stage.textContent = x["ステージ"] || "-";
  const status = tr.querySelector(".kc-status"); if (status) status.textContent = x["最終ステータス"] || "-";
  const hist = tr.querySelector(".kc-hist"); if (hist) hist.textContent = x["履歴数"] ? `${x["履歴数"]}件` : "なし";
  // 履歴セルの最終コメント（だれが・いつ・何を話したか）
  const hc = tr.querySelector(".kc-histc");
  if (hc) {
    const old = hc.querySelector(".kc-lastmemo"); if (old) old.remove();
    if (x["最終コメント"] || x["最終架電の日時"]) hc.insertAdjacentHTML("afterbegin", kcLastMemoHtml(x));
  }

  const last = tr.querySelector(".kc-lastcall"); if (last) last.textContent = lastCallLabel(x["最終日時"]);
  // 記録したことが分かるよう、少し光らせる
  tr.classList.add("kc-just");
  setTimeout(() => tr.classList.remove("kc-just"), 1600);
}

// 会社名・担当者・電話・メールの表示セルを書き換える（編集の反映用）
function updateRowContact(x) {
  const tr = document.querySelector(`.kc-table tr[data-id="${x.id}"]`);
  if (!tr) return;
  const co = tr.querySelector(".kc-co");
  if (co) {
    // 会社名セルはバッジ（アポ獲得済み・予定）も含むので、先頭のテキストだけ書き換える
    if (co.firstChild && co.firstChild.nodeType === 3) co.firstChild.textContent = x["会社名"] || "";
    else co.insertBefore(document.createTextNode(x["会社名"] || ""), co.firstChild);
    const person = co.nextElementSibling;              // 担当者
    if (person) person.innerHTML = (x["ふりがな"] ? `<span class="kc-kana">${esc(x["ふりがな"])}</span>` : "") + `<span class="kc-pname">${esc(x["担当者"] || "")}</span>`;
    // 電話番号の列は一覧から外した（記録モーダルの中で見られる）
  }
  const mail = tr.querySelector(".kc-mail"); if (mail) mail.textContent = x["メール"] || "";
  tr.classList.add("kc-just");
  setTimeout(() => tr.classList.remove("kc-just"), 1600);
}

// ===== トークスクリプト =====
// 台本の書き方：「■」「【】」「#」で始まる行は見出し。{会社名} {担当者} {自分} は自動で差し込む。
const TALK_TEMPLATE = "■ 受付\nお世話になっております。株式会社ネオキャリアの{自分}と申します。{担当者}様はいらっしゃいますでしょうか。\n\n■ 担当者\n{担当者}様、お忙しいところ恐れ入ります。{会社名}様の採用について…\n\n■ アポの打診\n一度15分ほど、オンラインでお時間いただけないでしょうか。\n\n■ 切り返し：予算がない\n費用のご検討は後で大丈夫です。まずは事例だけでも…";
function talkRender(text, vals) {
  const v = vals || {};
  const person = v.person || "";
  const fill = (t) => String(t || "").replace(/\{会社名\}/g, v.company || "御社").replace(/\{担当者\}/g, person || "ご担当者").replace(/\{自分\}/g, v.me || "（自分）");
  // 1行を読みやすく：「〜様」「～様」は相手の名前に、「〇〇」「〜」は入れる所として色を付ける。質問の行は目立たせる
  const line = (raw) => {
    let h = esc(raw);
    h = h.replace(/[〜～]\s*様/g, () => person ? `<b class="kc-tk-v">${esc(person)}様</b>` : `<b class="kc-tk-slot">〇〇様</b>`);
    h = h.replace(/[〇○]{2,}|[〜～](?![\d０-９])/g, (m) => `<b class="kc-tk-slot">${m.replace(/[〜～]/, "〇〇")}</b>`);
    const q = /[？?]\s*$|ですか[。]?$|ませんか[。]?$|でしょうか[。]?$/.test(String(raw).trim());
    return `<div class="kc-tk-line${q ? " q" : ""}">${q ? '<span class="kc-tk-q">質問</span>' : ""}${h}</div>`;
  };
  // 段落（空行か見出しで区切る）ごとにまとめる
  const blocks = [];
  let cur = null;
  for (const ln of fill(text).split(/\r?\n/)) {
    const t = ln.trim();
    if (!t) { cur = null; continue; }
    if (/^(■|【|#)/.test(t)) { cur = { title: t.replace(/^#+\s*/, "").replace(/^■\s*/, ""), lines: [] }; blocks.push(cur); continue; }
    if (!cur) { cur = { title: "", lines: [] }; blocks.push(cur); }
    cur.lines.push(t);
  }
  const numbered = blocks.length >= 2 && blocks.length <= 20;
  return blocks.map((b, k) => `<div class="kc-tk-block" data-k="${k}" title="押すと「今ここ」の印が付きます">
      <div class="kc-tk-head">${numbered ? `<span class="kc-tk-no">${k + 1}</span>` : ""}${b.title ? `<span class="kc-tk-title">${esc(b.title)}</span>` : ""}</div>
      ${b.lines.map(line).join("")}
    </div>`).join("");
}async function kcMyShortName() {
  if (!_meP) _meP = fetch("/api/me").then((r) => r.json()).catch(() => null);
  const me = await _meP;
  const full = String((me && (me.name || me.displayName)) || "").trim() || String((me && me.username) || "").split("@")[0];
  return full.split(/[\s　]/)[0] || full;
}
// 記録の窓の左（会社情報の下）に出す。編集は「トーク」メニューで行う。
async function kcLoadTalk(box, x) {
  if (!box) return;
  const lid = (x && (x.listId || x._listId)) || (/^\d+$/.test(String(listId || "")) ? listId : "");
  let d = null, me = "";
  try { [d, me] = await Promise.all([fetch(`/api/calls/talk-script?listId=${encodeURIComponent(lid || "")}`, { cache: "no-store" }).then((r) => r.json()), kcMyShortName()]); } catch {}
  if (!d || !d.ok) { box.innerHTML = '<div class="note">トークスクリプトを読み込めませんでした</div>'; return; }
  const person = (x && x["担当者"] && x["担当者"] !== "担当者") ? x["担当者"] : "";
  const view = () => {
    const src = { "mine-group": `自分の台本（${esc(d.groupName || "")}用）`, mine: "自分の基本の台本", group: `共有の台本（${esc(d.groupName || "")}）`, default: "共有の台本" }[d.source] || "";
    box.innerHTML = `<div class="kc-talk-top"><div class="kc-slot-h" style="margin:0">トーク</div><button type="button" class="kc-talk-edit" id="kcTalkEdit">編集</button></div>` +
      (src ? `<div class="kc-talk-src">${src}</div>` : "") +
      (d.script ? `<div class="kc-talk-body">${talkRender(d.script, { company: x && x["会社名"], person, me })}</div>`
        : `<div class="note">まだ台本がありません。「編集」から自分の台本を登録できます。</div>`);
    box.querySelector("#kcTalkEdit").addEventListener("click", edit);
    // 段落を押すと「今ここ」の印（もう一度押すと外れる）。次の段落へは押した段落の下を押していく
    box.querySelectorAll(".kc-tk-block").forEach((b) => b.addEventListener("click", () => {
      const on = b.classList.contains("now");
      box.querySelectorAll(".kc-tk-block.now").forEach((x2) => x2.classList.remove("now"));
      if (!on) b.classList.add("now");
    }));
  };
  // その場で編集 → 自分の台本（トークページと同じもの）に保存
  const edit = () => {
    const slotGroup = d.source === "mine-group";   // いま出ているのが自分のグループ用なら、そこを直す
    box.innerHTML = `<div class="kc-talk-top"><div class="kc-slot-h" style="margin:0">トークを編集</div></div>
      <div class="note" style="margin:0 0 6px">保存すると、トークページの自分の台本も同じ内容になります。{会社名} {担当者} {自分} は自動で差し込み。</div>
      <textarea class="kc-talk-ta" id="kcTalkTa">${esc(d.script || TALK_TEMPLATE)}</textarea>
      <div class="kc-talk-acts">
        ${d.groupId ? `<button type="button" class="btn${slotGroup ? "" : " ghost"}" data-save="group">「${esc(d.groupName || "")}」用として保存</button>` : ""}
        <button type="button" class="btn${slotGroup ? " ghost" : ""}" data-save="base">基本の台本として保存</button>
        <button type="button" class="btn ghost" data-save="cancel">やめる</button>
      </div><span class="rev-status" id="kcTalkSt"></span>`;
    box.querySelectorAll("[data-save]").forEach((b) => b.addEventListener("click", async () => {
      if (b.dataset.save === "cancel") { view(); return; }
      const text = box.querySelector("#kcTalkTa").value;
      const st = box.querySelector("#kcTalkSt"); st.textContent = "保存しています…";
      try {
        const toGroup = b.dataset.save === "group";
        const r = await fetch("/api/calls/talk/mine", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: toGroup ? d.groupId : null, text }) });
        const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(j.error || "保存できませんでした");
        d.script = text; d.source = toGroup ? "mine-group" : "mine";
        view();
      } catch (e) { st.textContent = "失敗：" + (e.message || ""); }
    }));
  };
  view();
}
// 「トーク」メニュー：自分の台本（基本＋グループ別）を編集
let _tk = { scripts: [], mine: [], groups: [], owners: [], who: "", myEmail: "", sel: null, me: "" };
async function loadTalkPane() {
  const list = $("tkList"); if (!list) return;
  try {
    const [d, me, mem, rt] = await Promise.all([
      fetch("/api/calls/talk/mine?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()), kcMyShortName(),
      fetch("/api/calls/members").then((r) => r.json()).catch(() => ({ items: [] })),
      kcGetRates(),
    ]);
    if (!d.ok) throw new Error(d.error || "");
    _tk.mine = d.scripts || []; _tk.groups = d.groups || []; _tk.me = me; _tk.myEmail = d.me || "";
    _tk.rates = (rt && rt.byCaller) || {};
    // 台本のある人だけでなく、メンバー全員を選べるようにする（アポ率の高い順）
    const byEmail = new Map((d.owners || []).map((o) => [String(o.email).toLowerCase(), o]));
    for (const m of (mem && mem.items) || []) { const e = String(m.email || "").toLowerCase(); if (e && !byEmail.has(e)) byEmail.set(e, { email: e, name: m.name || e, n: 0 }); }
    const rateOf = (e) => { const o = _tk.rates[String(e).toLowerCase()]; return o && o.calls ? o.apos / o.calls : -1; };
    _tk.owners = [...byEmail.values()].sort((a, b) => rateOf(b.email) - rateOf(a.email) || (b.n - a.n));
    if (!_tk.who) _tk.scripts = _tk.mine;
    const pctTxt = (e) => { const o = _tk.rates[String(e).toLowerCase()]; return o && o.calls ? `アポ率${(Math.round(o.apos / o.calls * 1000) / 10).toFixed(1)}%` : "アポ率—"; };
    const ws = $("tkWho");
    ws.innerHTML = `<option value="">自分（編集できる）・${pctTxt(_tk.myEmail)}</option>` + _tk.owners.filter((o) => o.email !== _tk.myEmail)
      .map((o) => `<option value="${esc(o.email)}"${_tk.who === o.email ? " selected" : ""}>${esc(o.name || o.email.split("@")[0])}（${pctTxt(o.email)}・${o.n ? "自分の台本" + o.n + "件" : "共通の台本"}）</option>`).join("");
    tkShowRate();
  } catch (e) { list.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message || "")}</div>`; return; }
  if (!$("tkText")._wired) {
    $("tkText")._wired = true;
    $("tkText").addEventListener("input", tkPreview);
    $("tkSave").addEventListener("click", () => tkSave(false));
    $("tkDelete").addEventListener("click", () => { if (confirm("この台本を消しますか？")) tkSave(true); });
    $("tkTemplate").addEventListener("click", () => { const ta = $("tkText"); if (ta.value.trim() && !confirm("いまの内容をひな形に置き換えますか？")) return; ta.value = TALK_TEMPLATE; tkPreview(); });
    $("tkWho").addEventListener("change", tkSwitchWho);
    $("tkCopy").addEventListener("click", tkCopyToMine);
  }
  tkRenderList();
  tkSelect(_tk.sel === null ? "" : _tk.sel);
}
// 見ている人のアポ率（直近3か月・その人がかけた分）
function tkShowRate() {
  const el = $("tkRate"); if (!el) return;
  const e = String(_tk.who || _tk.myEmail || "").toLowerCase();
  const o = (_tk.rates || {})[e];
  if (!o || !o.calls) { el.innerHTML = `<span class="nm-rate none">アポ率 —（直近3か月の架電なし）</span>`; return; }
  const v = o.apos / o.calls * 100;
  el.innerHTML = `<span class="nm-rate ${v >= 2 ? "g" : v >= 0.5 ? "y" : "r"}">アポ率 ${(Math.round(v * 10) / 10).toFixed(1)}%</span><span class="tk-rate-sub">直近3か月 アポ${o.apos.toLocaleString()} / ${o.calls.toLocaleString()}コール</span>`;
}
// 見る台本を切り替える（自分＝編集できる／他の人＝見るだけ）
async function tkSwitchWho() {
  _tk.who = $("tkWho").value;
  if (!_tk.who) _tk.scripts = _tk.mine;
  else {
    try { const d = await (await fetch("/api/calls/talk/of?email=" + encodeURIComponent(_tk.who), { cache: "no-store" })).json(); _tk.scripts = (d && d.scripts) || []; }
    catch { _tk.scripts = []; }
  }
  const other = !!_tk.who;
  const o = _tk.owners.find((x) => x.email === _tk.who);
  $("tkSideH").textContent = other ? `${(o && o.name) || _tk.who.split("@")[0]}さんのトークスクリプト` : "自分のトークスクリプト";
  $("tkText").readOnly = other;
  $("tkText").classList.toggle("ro", other);
  $("tkActsMine").hidden = other; $("tkActsOther").hidden = !other;
  tkShowRate();
  tkSelect(_tk.sel || "");
}
async function tkCopyToMine() {
  const text = $("tkText").value;
  if (!text.trim()) { $("tkSt").textContent = "この枠には台本がありません"; return; }
  const exists = _tk.mine.some((x) => String(x.group_id || "") === String(_tk.sel || "") && String(x.text || "").trim());
  if (exists && !confirm("自分の同じ枠の台本を、この台本で上書きします。よろしいですか？")) return;
  try {
    const r = await fetch("/api/calls/talk/mine", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: _tk.sel || null, text }) });
    const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "コピーできませんでした");
    _tk.mine = _tk.mine.filter((x) => String(x.group_id || "") !== String(_tk.sel || "")); _tk.mine.push({ group_id: _tk.sel ? Number(_tk.sel) : null, text });
    $("tkSt").textContent = "自分の台本にコピーしました（「見る台本：自分」で編集できます）";
  } catch (e) { $("tkSt").textContent = "失敗：" + (e.message || ""); }
}
function tkTextOf(gid) { const f = _tk.scripts.find((x) => String(x.group_id || "") === String(gid || "")); return f ? f.text : ""; }
function tkRenderList() {
  const items = [{ id: "", name: "基本の台本", note: "グループ用が無いときに出す" }, ..._tk.groups.map((g) => ({ id: String(g.id), name: g.name, note: "このグループのリストのとき" }))];
  $("tkList").innerHTML = items.map((it) => {
    const has = !!tkTextOf(it.id);
    return `<button type="button" class="tk-item${String(_tk.sel) === it.id ? " on" : ""}" data-g="${esc(it.id)}"><span class="nm">${esc(it.name)}</span><span class="st ${has ? "ok" : ""}">${has ? "登録済み" : "未登録"}</span><span class="nt">${esc(it.note)}</span></button>`;
  }).join("");
  $("tkList").querySelectorAll(".tk-item").forEach((b) => b.addEventListener("click", () => tkSelect(b.dataset.g)));
}
function tkSelect(gid) {
  _tk.sel = gid || "";
  const g = _tk.groups.find((x) => String(x.id) === String(gid));
  const ent = (_tk.scripts || []).find((x) => String(x.group_id ?? "") === String(gid || ""));
  $("tkTitle").textContent = (g ? `グループ「${g.name}」用の台本` : "基本の台本") + (_tk.who && ent && ent.shared ? "（共通の台本：この人は自分の台本を登録していません）" : "");
  $("tkText").value = tkTextOf(gid);
  $("tkSt").textContent = "";
  tkRenderList(); tkPreview();
}
function tkPreview() { $("tkPrev").innerHTML = talkRender($("tkText").value || "", { company: "株式会社サンプル", person: "山田", me: _tk.me }) || '<div class="note">ここにプレビューが出ます</div>'; }
async function tkSave(del) {
  const st = $("tkSt"); st.textContent = "保存しています…";
  try {
    const text = del ? "" : $("tkText").value;
    const r = await fetch("/api/calls/talk/mine", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: _tk.sel || null, text }) });
    const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "保存できませんでした");
    const k = String(_tk.sel || "");
    _tk.mine = _tk.mine.filter((x) => String(x.group_id || "") !== k);
    if (text.trim()) _tk.mine.push({ group_id: _tk.sel ? Number(_tk.sel) : null, text });
    _tk.scripts = _tk.mine;
    if (del) $("tkText").value = "";
    tkRenderList(); tkPreview();
    st.textContent = del ? "消しました" : "保存しました（次の架電から左のトークに出ます）";
  } catch (e) { st.textContent = "失敗：" + (e.message || ""); }
}

// 記録モーダルの右に、クローザーの空き枠の候補を出すパネル
// 記録モーダルの左に、会社情報を別パネルで出す（おすすめ日程パネルの左版）
function openCompanyPanel(m, company, x) {
  document.querySelectorAll(".kc-copanel").forEach((el) => el.remove());
  if (!company) return;
  const panel = document.createElement("div");
  panel.className = "kc-copanel";
  // LINEリストのリードは、トークの上に「利用中ATS」を出す（2026-11-05 田中さん）
  const isLine = x && (String(x["ソース"] || "") === "LINE" || /(^|[^A-Za-z])LINE/i.test(String(x["リスト名"] || x["元のリスト"] || "").normalize("NFKC")));
  let atsHtml = "";
  if (isLine) {
    const pool = { ...((x && x.追加) || {}), ...(x || {}) };
    const k = Object.keys(pool).find((kk) => /利用中\s*ATS/i.test(kk)) || Object.keys(pool).find((kk) => /ATS/i.test(kk));
    const v = k ? String(pool[k] || "").trim() : "";
    atsHtml = `<div class="kc-ats"><span class="tag">LINE</span><span class="l">利用中ATS</span><b>${v ? esc(v) : '<span class="none">リストに記載なし</span>'}</b></div>`;
  }
  panel.innerHTML = `<div class="kc-slot-h">会社情報</div><div class="kc-co-info" id="kcCoInfo"><div class="note">読み込んでいます…</div></div><div class="kc-neoen" id="kcNeoen"></div>` +
    atsHtml + `<div class="kc-talk" id="kcTalk"><div class="note">トークスクリプトを読み込んでいます…</div></div>`;
  kcLoadTalk(panel.querySelector("#kcTalk"), x || { 会社名: company });
  document.body.appendChild(panel);
  const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { panel.remove(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true, subtree: true });
  const box = panel.querySelector("#kcCoInfo");
  //   Web検索のボタンはやめ、業種は NEOEN のものを出す（2026-12-06 田中さん「web検索のボタンはいらない・業種は NEOEN で拾えてそう」）
  const neoInd = fetch("/api/neoen/company?name=" + encodeURIComponent(company)).then((r) => r.json()).then((d) => {
    const da = (d && d.item && d.item.data) || {}; return String((da.pick && da.pick.industry) || (da.parts && da.parts.head && da.parts.head.industry) || "").trim();
  }).catch(() => "");
  const indLine = (ind) => ind ? `<div class="kc-co-ind"><span>業種</span><b>${esc(ind)}</b><em>NEOEN</em></div>` : `<div class="kc-co-ind none"><span>業種</span><b>NEOEN に記載なし</b></div>`;
  const load = async () => {
    box.innerHTML = `<div class="note">読み込んでいます…</div>`;
    let c = null;
    try { const d = await (await fetch("/api/company-card?company=" + encodeURIComponent(company))).json(); c = d && d.found ? d.card : null; } catch {}
    const ind = await neoInd;
    if (!document.body.contains(box)) return;
    if (!c) { box.innerHTML = `<div class="kc-co-name">${esc(company)}</div>` + indLine(ind); return; }
    const domain = String(c.website || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
    const thumb = domain ? `<img class="kc-co-thumb" src="https://logo.clearbit.com/${encodeURIComponent(domain)}" onerror="this.style.display='none'" alt="" />` : "";
    const meta = [c.employees && `従業員：${esc(c.employees)}`, c.founded && `設立：${esc(c.founded)}`, c.location && `所在地：${esc(c.location)}`].filter(Boolean).join("<br>");
    box.innerHTML =
      `<div class="kc-co-head">${thumb}<div class="kc-co-name">${esc(c.name || company)}</div></div>` +
      indLine(ind || c.industry || "") +
      (c.overview ? `<div class="kc-co-ov">${esc(c.overview)}</div>` : "") +
      (meta ? `<div class="kc-co-meta">${meta}</div>` : "") +
      (c.website ? `<a class="kc-co-web" href="${esc(c.website)}" target="_blank" rel="noopener">Webサイトを開く ↗</a>` : "");
  };
  load(false);
  kcLoadNeoen(panel.querySelector("#kcNeoen"), company);
}
// ネオキャリアとの接点（NEOEN 全社の接点ナビ）。kinbot-ext が NEOEN の画面から読んで送ってきたものを出す（2026-12-05 田中さん）。
//   まだ読めていない会社は、NEOEN を開いている仕事用の Chrome が先に読みにいく（開いてから数十秒で出る）
async function kcLoadNeoen(el, company, again = 0) {
  if (!el || !company) return;
  const ico = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="9" r="3"/><circle cx="16" cy="9" r="3"/><path d="M3 19c.8-3 2.8-4.5 5-4.5s4.2 1.5 5 4.5M11 19c.8-3 2.8-4.5 5-4.5s4.2 1.5 5 4.5"/></svg>`;
  const head = (sub) => `<div class="kc-neo-h">${ico}<b>ネオキャリアとの接点</b><span>${sub || "NEOEN"}</span></div>`;
  let d; try { d = await (await fetch("/api/neoen/company?name=" + encodeURIComponent(company))).json(); } catch { el.innerHTML = ""; return; }
  if (!document.body.contains(el)) return;
  const it = d && d.item;
  if (!it) {
    el.innerHTML = head() + `<div class="note">NEOEN から読み込み待ちです（NEOEN を開いている Chrome が読みにいきます）</div>`;
    if (again < 6) setTimeout(() => kcLoadNeoen(el, company, again + 1), 15000);
    return;
  }
  const da = it.data || {}, at = da.attach || {};
  //   取引履歴（売上の記録から。NEOEN の「リストに接点を追加」の結果）
  const dealHtml = at.deal && at.deal !== "なし" ? `<div class="kc-neo-l">取引履歴</div><div class="kc-neo-tags"><span class="deal">${esc(at.deal)}</span>${String(at.dealUnits || "").split("・").filter(Boolean).slice(0, 5).map((x) => `<span class="deal">${esc(x.replace(":", "（〜") + "）")}</span>`).join("")}</div>` : "";
  if (it.status === "none") { el.innerHTML = head() + `<div class="note">NEOEN に接点はありません</div>` + dealHtml; return; }
  if (it.status === "many") { el.innerHTML = head() + `<div class="note">NEOEN に似た名前の会社が ${(da.cands || []).length}社 あり、決めきれませんでした</div>` + (da.cands || []).slice(0, 4).map((c) => `<div class="kc-neo-c">${esc(c.name || "")}<span>${esc([c.total != null ? `${c.total}回` : "", c.last ? `最終 ${c.last}` : ""].filter(Boolean).join("・"))}</span></div>`).join(""); return; }
  //   届いた中身の形（2026-12-05 実データで確かめた）：pick＝{total 接点の回数, units 事業部の数, people 人数, last, industry}・head.first 初回
  //   people＝会ったネオキャリアの社員 {name, abbr, unit, n, last}・pairs＝社員と先方の担当者の組 {person, unit, n, last}・history＝会った日 {date, time, name, unit}
  const p = da.pick || {}, parts = da.parts || {}, hd = parts.head || {};
  const arr = (x) => (Array.isArray(x) ? x : []);
  const num = (x) => Number(x) || 0;
  const people = arr(parts.people).slice().sort((a, b) => num(b.n) - num(a.n) || String(b.last || "").localeCompare(String(a.last || "")));
  //   事業部ごとに、会った回数を足す（多い順）
  const um = new Map();
  for (const x of people) { const k = x.abbr || x.unit || ""; if (!k) continue; const u = um.get(k) || { k, full: x.unit || "", n: 0, last: "" }; u.n += num(x.n); if (String(x.last || "") > u.last) u.last = String(x.last || ""); um.set(k, u); }
  let units = [...um.values()].sort((a, b) => b.n - a.n);
  //   人の中身をまだ読んでいない（まとめ読みだけ）ときは、会っている事業部の名前だけ出す
  if (!units.length && at.unitNames) units = String(at.unitNames).split("・").filter(Boolean).map((k) => ({ k: k.replace(/事業部$|事業本部$|本部$/, ""), full: k, n: 0 }));
  //   先方の担当者（だれと会っていたか）：名前ごとにまとめ、新しい順
  const cm = new Map();
  for (const x of arr(parts.pairs)) { const k = String(x.person || "").trim(); if (!k) continue; const c = cm.get(k) || { k, n: 0, last: "", unit: "" }; c.n += num(x.n); if (String(x.last || "") > c.last) { c.last = String(x.last || ""); c.unit = x.unit || ""; } cm.set(k, c); }
  const contacts = [...cm.values()].sort((a, b) => b.last.localeCompare(a.last));
  if (!contacts.length && at.contact) String(at.contact).split(/[・、,]/).filter(Boolean).slice(0, 3).forEach((k) => contacts.push({ k, n: 0, last: "" }));
  //   最近の接点：同じ日に同じ人が何度も出るので1つに、事業部は短い名前で
  const abbrOf = new Map(people.filter((x) => x.unit && x.abbr).map((x) => [x.unit, x.abbr]));
  const hseen = new Set();
  const hist = arr(parts.history).slice().sort((a, b) => `${b.date || ""}${b.time || ""}`.localeCompare(`${a.date || ""}${a.time || ""}`))
    .filter((h) => { const k = `${h.date}|${h.name}`; if (hseen.has(k)) return false; hseen.add(k); return true; })
    .map((h) => ({ ...h, unit: abbrOf.get(h.unit) || h.unit }));
  const deals = arr(parts.deals);
  const md = (x) => (x ? String(x).slice(0, 10).replace(/-/g, "/") : "");
  const stat = (l, v) => `<div class="kc-neo-s"><span>${l}</span><b>${esc(v == null || v === "" ? "—" : String(v))}</b></div>`;
  el.innerHTML = head(it.fetchedAt ? `NEOEN・${String(it.fetchedAt).slice(5, 10).replace("-", "/")} 時点` : "NEOEN") +
    `<div class="kc-neo-stats">${stat("接点", p.total != null ? `${p.total}回` : "")}${stat("事業部", p.units != null ? p.units : units.length)}${stat("最後に会った日", md(p.last || hd.last))}</div>` +
    (at.rank && at.rank !== "—" ? `<div class="kc-neo-sub">優先度 <b>${esc(at.rank)}</b>（${esc({ A: "2つ以上の事業部が1年以内に接点", B: "1年以内に接点", C: "1年より前に接点" }[at.rank] || "")}）</div>` : "") +
    ((hd.first || p.industry) ? `<div class="kc-neo-sub">${esc([hd.first ? `初めて会った日 ${md(hd.first)}` : "", p.industry || hd.industry || ""].filter(Boolean).join("・"))}</div>` : "") +
    (contacts.length ? `<div class="kc-neo-l">先方で会っていた人</div>${contacts.slice(0, 3).map((c) => `<div class="kc-neo-p"><b>${esc(c.k)}</b><span>${esc([c.n ? `${c.n}回` : "件名からの推定", c.last ? `最終 ${md(c.last)}` : ""].filter(Boolean).join("・"))}</span></div>`).join("")}` : "") +
    (units.length ? `<div class="kc-neo-l">会っている事業部</div><div class="kc-neo-tags">${units.slice(0, 6).map((u) => `<span title="${esc(u.full)}">${esc(u.k)}${u.n ? ` ${u.n}回` : ""}</span>`).join("")}${units.length > 6 ? `<span class="more">+${units.length - 6}</span>` : ""}</div>` : "") +
    (!people.length && at.top ? `<div class="kc-neo-l">社内で聞ける人</div><div class="kc-neo-p"><b>${esc(at.top)}</b><span>一番よく会っている人</span></div>` : "") +
    (people.length ? `<div class="kc-neo-l">社内で聞ける人</div>${people.slice(0, 3).map((x) => `<div class="kc-neo-p"><b>${esc(x.name || "")}</b><span>${esc([x.abbr || x.unit || "", `${num(x.n)}回`, x.last ? `最終 ${md(x.last)}` : ""].filter(Boolean).join("・"))}</span></div>`).join("")}` : "") +
    (hist.length ? `<div class="kc-neo-l">最近の接点</div>${hist.slice(0, 4).map((h) => `<div class="kc-neo-c">${esc(md(h.date))}<span>${esc([h.unit || "", h.name || ""].filter(Boolean).join("・"))}</span></div>`).join("")}` : "") +
    (!deals.length ? dealHtml : "") +
    (deals.length ? `<div class="kc-neo-l">取引履歴</div><div class="kc-neo-tags">${deals.slice(0, 6).map((x) => `<span class="deal">${esc(typeof x === "object" ? [x.name || x.unit || x.svc || "", x.status || "", x.last || x.until || ""].filter(Boolean).join(" ") : String(x))}</span>`).join("")}</div>` : "");
}
// 記録の窓：左（会社情報・トーク）・真ん中（記録）・右（おすすめの日程）を1つの大きな窓にまとめる。
// それぞれの列は中だけスクロールする。狭い画面では縦に並べる。
function dockRecordPanels(m) {
  const box = m && m.el && m.el.querySelector(".kc-modal");
  if (!box) return;
  const left = document.querySelector(".kc-copanel"), right = document.querySelector(".kc-slotpanel");
  const wrap = document.createElement("div");
  wrap.className = "kc-rec3" + (left ? "" : " no-left") + (right ? "" : " no-right");
  box.parentNode.insertBefore(wrap, box);
  if (left) wrap.appendChild(left);
  wrap.appendChild(box);
  if (right) wrap.appendChild(right);
  m.el.classList.add("kc-rec3-back");
}
function openSlotPanel(m, x) {
  // リードのリスト名（ディーラーのリストなら、日程の候補は浦林さんの空き）（2026-11-02）
  const slotList = String((x && (x["リスト名"] || x["元のリスト"])) || "");
  // リストのIDとグループ名も渡す（LINEリストのグループなら中澤さんの空きだけ、など）（2026-11-10）
  const slotQ = [slotList ? `list=${encodeURIComponent(slotList)}` : "", x && x.listId ? `listId=${encodeURIComponent(x.listId)}` : "", x && x.listGroupName ? `group=${encodeURIComponent(x.listGroupName)}` : ""].filter(Boolean).join("&");
  document.querySelectorAll(".kc-slotpanel").forEach((el) => el.remove());
  const panel = document.createElement("div");
  panel.className = "kc-slotpanel";
  // 「おすすめ」が最初。「他の日程」に切り替えると、カレンダーから日を選んで、その日の空き時間を全部見られる。
  panel.innerHTML = `<div class="kc-slot-h">日程の候補<br><span class="kc-slot-sub">クローザーの空き（1時間枠）</span></div>
    <div class="kc-slot-tabs" role="tablist">
      <button type="button" class="kc-slot-tab on" data-tab="best" role="tab">おすすめ</button>
      <button type="button" class="kc-slot-tab" data-tab="other" role="tab">他の日程</button>
    </div>
    <div class="kc-slot-body" data-pane="best"><div class="note">空きを調べています…</div></div>
    <div class="kc-slot-body" data-pane="other" hidden></div>`;
  document.body.appendChild(panel);
  const body = panel.querySelector('[data-pane="best"]');
  const other = panel.querySelector('[data-pane="other"]');
  // モーダルが閉じたらパネルも消す
  const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { panel.remove(); obs.disconnect(); } });
  obs.observe(document.body, { childList: true, subtree: true });

  // 枠を押したとき：アポ獲得を選んでいればアポの商談日時へ、そうでなければ次回架電日へ入れる
  const pickSlot = (b) => {
    const dt = m.el.querySelector("#kcNext"); const tm = m.el.querySelector("#kcNextTime");
    const toApo = typeof m._apoFill === "function" && m._apoFill(b.dataset.date, b.dataset.time);
    if (!toApo && dt) { dt.value = b.dataset.date; dt.dispatchEvent(new Event("change", { bubbles: true })); }
    if (!toApo && tm) { tm.value = b.dataset.time; tm.dispatchEvent(new Event("change", { bubbles: true })); }
    panel.querySelectorAll(".kc-slot-item").forEach((x) => x.classList.remove("picked"));
    b.classList.add("picked");
  };
  const freeLine = (c) => `<div class="kc-slot-free">${c.空き人数}/${c.対象人数}人 空き${c.空いている人 && c.空いている人.length ? "：" + esc(c.空いている人.join("・")) : ""}</div>`;

  // タブの切り替え
  let otherReady = false;
  panel.querySelectorAll(".kc-slot-tab").forEach((t) => t.addEventListener("click", () => {
    panel.querySelectorAll(".kc-slot-tab").forEach((x) => x.classList.toggle("on", x === t));
    const tab = t.dataset.tab;
    body.hidden = tab !== "best";
    other.hidden = tab !== "other";
    if (tab === "other" && !otherReady) { otherReady = true; drawOther(); }
  }));

  // ---- おすすめ（今までどおり） ----
  (async () => {
    try {
      const d = await (await fetch(`/api/calls/slot-suggest${slotQ ? `?${slotQ}` : ""}`)).json();
      if (!d.ok) throw new Error(d.error || "取得できませんでした");
      const cs = d.候補 || [];
      if (!cs.length) { body.innerHTML = `<div class="note">${esc(d.reason || "空いている枠が見つかりませんでした")}</div><div class="kc-slot-other">「他の日程」から、日を選んで探せます</div>`; return; }
      let html = `<div class="kc-slot-tgt">対象：${esc((d.対象 || []).join("・"))}</div>`;
      let 前週 = 0, best = true;
      for (const c of cs) {
        if (c.週 !== 前週) { html += `<div class="kc-slot-wk">${c.週 === 1 ? "1週目" : "2週目"}</div>`; 前週 = c.週; }
        html += `
          <button type="button" class="kc-slot-item${best ? " best" : ""}" data-date="${esc(c.date)}" data-time="${esc(c.time)}">
            <div class="kc-slot-when">${esc(c.md)}（${esc(c.曜日)}） <span class="kc-slot-ampm">${esc(c.帯 || "")}</span> ${esc(c.time)}${best ? ' <span class="kc-slot-badge">おすすめ</span>' : ""}</div>
            ${freeLine(c)}
          </button>`;
        best = false;
      }
      html += `<div class="kc-slot-other">ここにない日は「他の日程」から選べます</div>`;
      body.innerHTML = html;
      body.querySelectorAll(".kc-slot-item").forEach((b) => b.addEventListener("click", () => pickSlot(b)));
    } catch (e) { body.innerHTML = `<div class="note">空きを取得できませんでした：${esc(e.message)}</div>`; }
  })();

  // ---- 他の日程：カレンダーで日を選ぶ → その日の空き時間を全部出す ----
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  const p2 = (n) => String(n).padStart(2, "0");
  const todayStr = kcTodayJst();
  const [ty, tmo] = todayStr.split("-").map(Number);
  let viewY = ty, viewM = tmo;          // 表示している月（1〜12）
  const MAX_AHEAD = 3;                   // 今月から3か月先まで
  let picked = "";
  const cache = new Map();               // 同じ日を何度も読みに行かない
  function drawOther() {
    const first = new Date(Date.UTC(viewY, viewM - 1, 1));
    const days = new Date(Date.UTC(viewY, viewM, 0)).getUTCDate();
    const lead = first.getUTCDay();
    const monthsAhead = (viewY - ty) * 12 + (viewM - tmo);
    let cells = WD.map((w, k) => `<div class="kc-cal-wd${k === 0 ? " sun" : k === 6 ? " sat" : ""}">${w}</div>`).join("");
    for (let k = 0; k < lead; k++) cells += `<div></div>`;
    for (let d = 1; d <= days; d++) {
      const ds = `${viewY}-${p2(viewM)}-${p2(d)}`;
      const wd = (lead + d - 1) % 7;
      const past = ds < todayStr;
      const cls = ["kc-cal-d", wd === 0 ? "sun" : wd === 6 ? "sat" : "", ds === todayStr ? "today" : "", ds === picked ? "on" : ""].filter(Boolean).join(" ");
      cells += `<button type="button" class="${cls}" data-day="${ds}"${past ? " disabled" : ""}>${d}</button>`;
    }
    other.innerHTML = `
      <div class="kc-cal">
        <div class="kc-cal-nav">
          <button type="button" class="kc-cal-mv" data-mv="-1"${monthsAhead <= 0 ? " disabled" : ""} aria-label="前の月">‹</button>
          <span class="kc-cal-title">${viewY}年${viewM}月</span>
          <button type="button" class="kc-cal-mv" data-mv="1"${monthsAhead >= MAX_AHEAD ? " disabled" : ""} aria-label="次の月">›</button>
        </div>
        <div class="kc-cal-grid">${cells}</div>
      </div>
      <div class="kc-day-slots">${picked ? "" : `<div class="note">日を選ぶと、その日の空いている時間がすべて出ます</div>`}</div>`;
    other.querySelectorAll(".kc-cal-mv").forEach((b) => b.addEventListener("click", () => {
      viewM += Number(b.dataset.mv);
      if (viewM < 1) { viewM = 12; viewY--; } else if (viewM > 12) { viewM = 1; viewY++; }
      drawOther();
    }));
    other.querySelectorAll(".kc-cal-d").forEach((b) => b.addEventListener("click", () => {
      picked = b.dataset.day;
      other.querySelectorAll(".kc-cal-d").forEach((x) => x.classList.toggle("on", x === b));
      loadDay(picked);
    }));
    if (picked && picked.startsWith(`${viewY}-${p2(viewM)}-`)) loadDay(picked);
  }
  let daySeq = 0;
  async function loadDay(ds) {
    const box = other.querySelector(".kc-day-slots");
    if (!box) return;
    const minsSel = m.el.querySelector("#kcApoMins");
    const apoOn = minsSel && !m.el.querySelector("#kcApoBox").hidden;
    const mins = apoOn ? (minsSel.value || "60") : "60";
    const key = `${ds}|${mins}`;
    const [, mo, da] = ds.split("-").map(Number);
    const wd = WD[new Date(Date.parse(`${ds}T12:00:00+09:00`)).getUTCDay()];   // 日本時間の昼で曜日を出す（日付がずれないように）
    box.innerHTML = `<div class="kc-slot-wk">${mo}/${da}（${wd}）の空き</div><div class="note">空きを調べています…</div>`;
    const my = ++daySeq;
    try {
      let d = cache.get(key);
      if (!d) {
        d = await (await fetch(`/api/calls/slot-day?date=${encodeURIComponent(ds)}&minutes=${encodeURIComponent(mins)}${slotQ ? `&${slotQ}` : ""}`)).json();
        if (!d.ok) throw new Error(d.error || "取得できませんでした");
        cache.set(key, d);
      }
      if (my !== daySeq) return;   // 別の日を選び直していたら、古い結果は出さない
      const 枠 = d.枠 || [];
      let html = `<div class="kc-slot-wk">${mo}/${da}（${wd}）の空き${mins !== "60" ? `（${esc(mins)}分）` : ""}</div>`;
      if (d.reason) html += `<div class="note">${esc(d.reason)}</div>`;
      else if (!枠.length) html += `<div class="note">この日は、空いているクローザーがいません</div>`;
      for (const c of 枠) {
        html += `
          <button type="button" class="kc-slot-item" data-date="${esc(ds)}" data-time="${esc(c.time)}">
            <div class="kc-slot-when"><span class="kc-slot-ampm">${esc(c.帯 || "")}</span> ${esc(c.time)}</div>
            ${freeLine(c)}
          </button>`;
      }
      if (d.読めなかった人 && d.読めなかった人.length) html += `<div class="kc-slot-other">※${esc(d.読めなかった人.join("・"))}さんのカレンダーは読めなかったため、空きに数えていません</div>`;
      box.innerHTML = html;
      box.querySelectorAll(".kc-slot-item").forEach((b) => b.addEventListener("click", () => pickSlot(b)));
    } catch (e) {
      if (my !== daySeq) return;
      box.innerHTML = `<div class="note">空きを取得できませんでした：${esc(e.message)}</div>`;
    }
  }
}
// ヘッダーの「今日の架電結果」を読み込む（記録のあとにも呼ぶ）
async function loadToday() {
  const box = $("kcToday");
  if (!box) return;
  try {
    const who = callAsMember ? `?member=${encodeURIComponent(callAsMember)}` : "";
    const d = await (await fetch(`/api/calls/my-today${who}`)).json();
    if (!d.ok) return;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set("kcTodayCall", d.コール || 0);
    // 80コールまでは「今日かける」（と今日の箱）だけ。超えたらほかのリストも開く（2026-11-07 田中さん）
    { const prev = _kcGate.calls; _kcGate.calls = Number(d.実数 ?? d.コール ?? 0) || 0; _kcGate.bypass = !!d.canEdit || !!d.gateFree; if (d.gateNeed != null) _kcGate.need = Number(d.gateNeed) || 0; _kcGate.ready = true;
      if (prev < _kcGate.need && _kcGate.calls >= _kcGate.need && !_kcGate.bypass && typeof toast === "function") toast(`🎉 ${_kcGate.need}コール達成！ほかのリストも開けるようになりました`);
      renderClPills(); }
    // 田中さんだけ：コール数を押して直せる（直しているときは小さく印）
    const cEl = $("kcTodayCall");
    if (cEl) {
      cEl.classList.toggle("kc-call-edit", !!d.canEdit);
      cEl.title = d.canEdit ? `押してコール数を直す（記録の実数 ${d.実数 ?? d.コール}${d.手直し ? `・手直し ${d.手直し > 0 ? "+" : ""}${d.手直し}` : ""}）` : "";
      cEl.dataset.member = d.member || "";
      cEl.dataset.real = String(d.実数 ?? d.コール ?? 0);
      let mk = cEl.parentElement && cEl.parentElement.querySelector(".kc-call-adj");
      if (d.canEdit && d.手直し) { if (!mk) { mk = document.createElement("span"); mk.className = "kc-call-adj"; cEl.after(mk); } mk.textContent = `直し${d.手直し > 0 ? "+" : ""}${d.手直し}`; }
      else if (mk) mk.remove();
      if (d.canEdit && !cEl.dataset.wired) {
        cEl.dataset.wired = "1";
        cEl.addEventListener("click", async () => {
          if (!cEl.classList.contains("kc-call-edit")) return;
          const v = prompt(`今日のコール数を何件にしますか？（記録の実数：${cEl.dataset.real}件。実数と同じにすると手直しを消します）`, cEl.textContent.trim());
          if (v === null) return;
          if (!/^\d+$/.test(v.trim())) { alert("数字で入れてください"); return; }
          try {
            const r = await fetch("/api/calls/my-today/calls", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ member: cEl.dataset.member, value: Number(v.trim()) }) });
            const j = await r.json(); if (!r.ok) throw new Error(j.error || "");
            loadToday();
          } catch (e) { alert("直せませんでした：" + e.message); }
        });
      }
    }
    set("kcTodayCt", d.接触 || 0);
    // 田中さんだけ：接触数も押して直せる（コール数と同じ）
    const tEl = $("kcTodayCt");
    if (tEl) {
      tEl.classList.toggle("kc-call-edit", !!d.canEdit);
      tEl.title = d.canEdit ? `押して接触数を直す（記録の実数 ${d.接触実数 ?? d.接触}${d.接触手直し ? `・手直し ${d.接触手直し > 0 ? "+" : ""}${d.接触手直し}` : ""}）` : "";
      tEl.dataset.member = d.member || "";
      tEl.dataset.real = String(d.接触実数 ?? d.接触 ?? 0);
      let mk2 = tEl.parentElement && tEl.parentElement.querySelector(".kc-call-adj");
      if (d.canEdit && d.接触手直し) { if (!mk2) { mk2 = document.createElement("span"); mk2.className = "kc-call-adj"; tEl.after(mk2); } mk2.textContent = `直し${d.接触手直し > 0 ? "+" : ""}${d.接触手直し}`; }
      else if (mk2) mk2.remove();
      if (d.canEdit && !tEl.dataset.wired) {
        tEl.dataset.wired = "1";
        tEl.addEventListener("click", async () => {
          if (!tEl.classList.contains("kc-call-edit")) return;
          const v = prompt(`今日の接触数を何件にしますか？（記録の実数：${tEl.dataset.real}件。実数と同じにすると手直しを消します）`, tEl.textContent.trim());
          if (v === null) return;
          if (!/^\d+$/.test(v.trim())) { alert("数字で入れてください"); return; }
          try {
            const r = await fetch("/api/calls/my-today/contacts", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ member: tEl.dataset.member, value: Number(v.trim()) }) });
            const jj = await r.json(); if (!r.ok) throw new Error(jj.error || "");
            loadToday();
          } catch (e) { alert("直せませんでした：" + e.message); }
        });
      }
    }
    set("kcTodayApo", d.アポ || 0);
    set("kcTodayNur", d.ナーチャ || 0);
    box.hidden = false;
  } catch {}
}

// 「次回いつかける？」のクイック入力（今日・明日・週明け・来月・来年＋時間ボタン）を動かす
function quickNextDate(kind) {
  const d = new Date(Date.now() + 9 * 3600 * 1000);   // 日本時間の「今」
  const y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate(), dow = d.getUTCDay();
  let t;
  if (kind === "today") t = new Date(Date.UTC(y, mo, day));
  else if (kind === "tomorrow") t = new Date(Date.UTC(y, mo, day + 1));
  else if (kind === "nextmon") { const add = ((8 - dow) % 7) || 7; t = new Date(Date.UTC(y, mo, day + add)); }
  else if (kind === "nextmonth") t = new Date(Date.UTC(y, mo + 1, 1));
  else if (kind === "nextyear") {   // 来年：正月休み明け（1月5日以降）の最初の平日
    t = new Date(Date.UTC(y + 1, 0, 5));
    while (t.getUTCDay() === 0 || t.getUTCDay() === 6) t = new Date(t.getTime() + 86400000);
  }
  else return "";
  return t.toISOString().slice(0, 10);
}
function fmtNextSummary(dateStr, timeStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr + "T00:00:00Z");
  if (isNaN(d.getTime())) return "";
  const 曜 = ["日", "月", "火", "水", "木", "金", "土"][d.getUTCDay()];
  const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${曜}）`;
  const hm = /^\d{1,2}:\d{2}$/.test(timeStr || "") ? (timeStr.length === 4 ? "0" + timeStr : timeStr) : "";
  return hm ? `${md} ${hm} になったら、かける画面で上に出ます` : `${md}（時間を入れると、その時刻に上に出ます）`;
}
function wireQuickNext(m) {
  const dateInput = m.el.querySelector("#kcNext");
  const timeInput = m.el.querySelector("#kcNextTime");
  const timeLb = m.el.querySelector("#kcQuickTimeLb");
  const timeBox = m.el.querySelector("#kcQuickTime");
  const summary = m.el.querySelector("#kcNextSummary");
  const clearBtn = m.el.querySelector('#kcQuickDate [data-qd="clear"]');
  if (!dateInput) return;
  const dateBox = m.el.querySelector("#kcQuickDate");

  const refresh = () => {
    if (summary) summary.textContent = fmtNextSummary(dateInput.value, timeInput ? timeInput.value : "");
    const on = !!dateInput.value;
    if (timeLb) timeLb.style.display = on ? "" : "none";
    if (timeBox) timeBox.style.display = on ? "" : "none";
    if (clearBtn) clearBtn.style.display = on ? "" : "none";
  };
  const light = (box, el) => box && box.querySelectorAll(".kc-qchip").forEach((b) => b.classList.toggle("on", b === el));

  dateBox.querySelectorAll("[data-qd]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.qd;
    if (k === "clear") { m._hold = false; dateInput.value = ""; if (timeInput) timeInput.value = ""; light(dateBox, null); light(timeBox, null); refresh(); return; }
    if (k === "hold") {
      // 当分架電しない：日付・時間は入れない（もう一度押すと取り消し）
      m._hold = !m._hold;
      dateInput.value = ""; if (timeInput) timeInput.value = "";
      light(dateBox, m._hold ? b : null); light(timeBox, null); refresh();
      if (m._hold && summary) summary.textContent = "当分かけません（日付は入れずに記録し、約半年は今日かけるリードに出しません）";
      if (m._hold && clearBtn) clearBtn.style.display = "";
      return;
    }
    m._hold = false;
    dateInput.value = quickNextDate(k);
    light(dateBox, b);
    refresh();
  }));
  // 日付を手で入れたら「当分架電しない」は取り消す
  dateInput.addEventListener("input", () => { if (dateInput.value && m._hold) { m._hold = false; light(dateBox, null); refresh(); } });
  dateInput.addEventListener("change", () => { light(dateBox, null); refresh(); });

  m.el.querySelectorAll('#kcQuickTime [data-qt]').forEach((b) => b.addEventListener("click", () => {
    if (timeInput) timeInput.value = b.dataset.qt;
    light(timeBox, b);
    refresh();
  }));
  if (timeInput) timeInput.addEventListener("change", () => { light(timeBox, null); refresh(); });
  refresh();
}


async function openDocSettings() {
  const m = openModal("資料送付設定", `
    <div class="kc-doc-set">
      <div class="note" id="kcDsLoad">読み込んでいます…</div>
      <div id="kcDsForm" style="display:none">
        <div class="kc-lb">既定の資料（トラッキングで送るもの）</div>
        <select class="kc-input" id="kcDsDoc"></select>
        <div class="kc-lb">メールの件名（テンプレ）</div>
        <input type="text" class="kc-input" id="kcDsSub" />
        <div class="kc-lb">メールの本文（テンプレ）</div>
        <textarea class="kc-input" id="kcDsBody" rows="10"></textarea>
        <div class="note">差し込みできる目印：{担当者}／{会社名}／{差出人}／{資料名}／{URL}（資料のトラッキングURL）／{署名}（送る人の署名）<br>
          {署名} を書かなければ、本文の最後に自動で署名が付きます。</div>
        <div class="kc-modal-foot" id="kcDsTplFoot">
          <button type="button" class="btn" id="kcDsSave">テンプレを保存する</button>
          <span class="rev-status" id="kcDsSt"></span>
        </div>
        <!-- 署名は人ごと。テンプレを直せない人も、自分の署名はここで直せる（2026-11-20 田中さん） -->
        <div class="kc-lb" style="margin-top:18px">あなたの署名（資料送付メールの最後に付くもの）</div>
        <textarea class="kc-input" id="kcDsSig" rows="9" style="font-size:12.5px"></textarea>
        <div class="note" id="kcDsSigNote">ここで書きかえた署名は、あなたが送る資料送付メールだけに使います（ほかの人には効きません）。</div>
        <div class="kc-modal-foot">
          <button type="button" class="btn" id="kcDsSigSave">署名を保存する</button>
          <button type="button" class="btn ghost" id="kcDsSigReset" title="メンバー管理の部署・ユニット・ローマ字・電話から作る署名に戻します">自動の署名に戻す</button>
          <span class="rev-status" id="kcDsSigSt"></span>
        </div>
      </div>
    </div>`, { wide: true });

  try {
    const d = await (await fetch("/api/calls/doc-settings")).json();
    if (!d.ok) throw new Error(d.error || "読み込めませんでした");
    m.el.querySelector("#kcDsLoad").style.display = "none";
    m.el.querySelector("#kcDsForm").style.display = "";
    m.el.querySelector("#kcDsDoc").innerHTML =
      `<option value="">いちばん新しい資料を使う</option>` +
      (d.docs || []).map((x) => `<option value="${x.id}"${String(d.defaultDocId) === String(x.id) ? " selected" : ""}>${esc(x.name)}</option>`).join("");
    m.el.querySelector("#kcDsSub").value = d.subject || "";
    m.el.querySelector("#kcDsBody").value = d.body || "";
    // テンプレはクローザー・管理者だけが直せるので、ほかの人には読むだけにする（保存して断られるより先に分かるように）
    if (d.canEditTemplate === false) {
      ["#kcDsDoc", "#kcDsSub", "#kcDsBody"].forEach((q) => { m.el.querySelector(q).disabled = true; });
      m.el.querySelector("#kcDsTplFoot").innerHTML = '<span class="note">テンプレ（資料・件名・本文）はクローザー・管理者だけが直せます。署名は下で直せます。</span>';
    }
    m.el.querySelector("#kcDsSig").value = d.signature || "";
    m.el.querySelector("#kcDsSig").dataset.auto = d.signatureAuto || "";
    if (d.signatureCanSave === false) {
      m.el.querySelector("#kcDsSig").disabled = true;
      m.el.querySelector("#kcDsSigSave").disabled = true; m.el.querySelector("#kcDsSigReset").disabled = true;
      m.el.querySelector("#kcDsSigNote").textContent = "メンバー管理にあなたが登録されていないため、署名を保存できません。管理者に、設定 → メンバー管理 への登録を頼んでください。";
    }
  } catch (e) { m.el.querySelector("#kcDsLoad").textContent = "読み込めませんでした：" + e.message; return; }

  const saveSig = async (text) => {
    const st = m.el.querySelector("#kcDsSigSt");
    st.textContent = "保存しています…";
    try {
      const r = await fetch("/api/calls/doc-signature", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ signature: text }) });
      const dd = await r.json();
      if (!r.ok) throw new Error(dd.error || "保存できませんでした");
      m.el.querySelector("#kcDsSig").value = dd.signature || "";
      st.textContent = dd.custom ? "署名を保存しました" : "自動の署名を使います";
    } catch (e) { st.textContent = "失敗：" + e.message; }
  };
  m.el.querySelector("#kcDsSigSave").addEventListener("click", () => saveSig(m.el.querySelector("#kcDsSig").value));
  m.el.querySelector("#kcDsSigReset").addEventListener("click", () => saveSig(""));

  m.el.querySelector("#kcDsSave").addEventListener("click", async () => {
    const st = m.el.querySelector("#kcDsSt");
    st.textContent = "保存しています…";
    try {
      const r = await fetch("/api/calls/doc-settings", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subject: m.el.querySelector("#kcDsSub").value,
          body: m.el.querySelector("#kcDsBody").value,
          defaultDocId: m.el.querySelector("#kcDsDoc").value,
        }),
      });
      const dd = await r.json();
      if (!r.ok) throw new Error(dd.error || "保存できませんでした");
      st.textContent = "保存しました";
      setTimeout(() => m.close(), 900);
    } catch (e) { st.textContent = "失敗：" + e.message; }
  });
}

async function openDocSend(id) {
  const x = rows.find((r) => String(r.id) === String(id));
  const 相手名 = x ? [x["会社名"], x["担当者"]].filter(Boolean).join("　") : "";
  const m = openModal(`資料送付${相手名 ? "：" + 相手名 : ""}`, `
    <div class="kc-doc-send">
      <div id="kcDocLoad" class="note">資料URLを用意しています…</div>
      <div id="kcDocForm" style="display:none">
        <div class="kc-lb">宛先（メール）</div>
        <input type="email" class="kc-input" id="kcDocTo" />
        <div class="kc-lb">CC</div>
        <div class="note" id="kcDocCcFixed" style="margin:0 0 4px"></div>
        <input type="text" class="kc-input" id="kcDocCc" placeholder="ほかにCCに入れる人（任意・カンマ区切り）" />
        <div class="kc-lb">件名</div>
        <input type="text" class="kc-input" id="kcDocSub" />
        <div class="kc-lb">本文（この内容で送られます。URLは本文内に入っています）</div>
        <textarea class="kc-input" id="kcDocBody" rows="10"></textarea>
        <div class="note" id="kcDocMeta"></div>
        <div class="kc-modal-foot">
          <button type="button" class="btn" id="kcDocSend">この内容で送る</button>
          <span class="rev-status" id="kcDocSt"></span>
        </div>
      </div>
    </div>`, { wide: true });

  try {
    const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/doc/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "用意できませんでした");
    m.el.querySelector("#kcDocLoad").style.display = "none";
    m.el.querySelector("#kcDocForm").style.display = "";
    m.el.querySelector("#kcDocTo").value = d.to || "";
    m.el.querySelector("#kcDocCcFixed").textContent = d.cc ? `いつもCCに入る人：${d.cc}` : "いつもCCに入る人：なし（送る本人のため）";
    m.el.querySelector("#kcDocSub").value = d.subject || "";
    m.el.querySelector("#kcDocBody").value = d.body || "";
    m.el.querySelector("#kcDocMeta").textContent =
      `資料：${d.docName || "（既定の資料）"}　／　URL：${d.url || ""}` + (d.warn ? `　⚠${d.warn}` : "");
  } catch (e) {
    m.el.querySelector("#kcDocLoad").textContent = "用意できませんでした：" + e.message;
    return;
  }

  m.el.querySelector("#kcDocSend").addEventListener("click", async () => {
    const to = m.el.querySelector("#kcDocTo").value.trim();
    const subject = m.el.querySelector("#kcDocSub").value.trim();
    const body = m.el.querySelector("#kcDocBody").value;
    const st = m.el.querySelector("#kcDocSt");
    const btn = m.el.querySelector("#kcDocSend");
    if (!to) { st.textContent = "宛先を入れてください"; return; }
    btn.disabled = true; st.textContent = "送っています…";
    try {
      const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/doc/send`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ to, subject, body, cc: m.el.querySelector("#kcDocCc").value.trim() }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "送れませんでした");
      st.textContent = `${d.to} に送りました`;
      setTimeout(() => m.close(), 1200);
    } catch (e) { st.textContent = "失敗：" + e.message; btn.disabled = false; }
  });
}

// 会社名・担当者名・電話番号・メールアドレスを直す窓。SFのリードにも反映する。
function openEdit(id) {
  const x = rows.find((r) => String(r.id) === String(id));
  if (!x) return;
  const m = openModal("お客さまの情報を直す", `
    <div class="kc-edit">
      <div class="kc-lb">会社名</div>
      <input type="text" class="kc-input" id="edCompany" value="${esc(x["会社名"] || "")}" />
      <div class="kc-lb">担当者名</div>
      <input type="text" class="kc-input" id="edPerson" value="${esc(x["担当者"] || "")}" />
      <div class="kc-lb">ふりがな</div>
      <input type="text" class="kc-input" id="edKana" value="${esc(x["ふりがな"] || "")}" placeholder="たとえば：たなか きんや" />
      <div class="kc-lb">電話番号</div>
      <input type="text" class="kc-input" id="edPhone" value="${esc(x["電話番号"] || "")}" />
      <div class="kc-lb">メールアドレス</div>
      <input type="text" class="kc-input" id="edEmail" value="${esc(x["メール"] || "")}" />
      ${x.leadId
        ? `<div class="note">保存すると、Salesforceのリードにも同じ内容が反映されます。</div>`
        : `<div class="note cc-warn">この相手はSalesforceのリードと結びついていないため、Salesforceには反映されません。</div>`}
      <div class="kc-modal-foot">
        <button type="button" class="btn" id="edSave">保存する</button>
        <span class="rev-status" id="edSaveSt"></span>
      </div>
    </div>`);

  m.el.querySelector("#edSave").addEventListener("click", async () => {
    const body = {
      company: m.el.querySelector("#edCompany").value,
      person:  m.el.querySelector("#edPerson").value,
      kana:    m.el.querySelector("#edKana").value,
      phone:   m.el.querySelector("#edPhone").value,
      email:   m.el.querySelector("#edEmail").value,
    };
    const btn = m.el.querySelector("#edSave");
    btn.disabled = true;
    say("edSaveSt", "保存しています…");
    try {
      const r = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/edit`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      // 手元の行を書き換える（一覧は読み直さない）
      x["会社名"] = (d.項目 && d.項目["会社名"]) ?? body.company;
      x["担当者"] = (d.項目 && d.項目["担当者"]) ?? body.person;
      x["ふりがな"] = (d.項目 && d.項目["ふりがな"]) ?? body.kana;
      x["電話番号"] = (d.項目 && d.項目["電話番号"]) ?? body.phone;
      x["メール"] = (d.項目 && d.項目["メール"]) ?? body.email;
      updateRowContact(x);
      m.close();
      const sfMsg = !d.sf ? ""
        : d.sf.ok ? "（Salesforceにも反映しました）"
        : `（Salesforceへは反映できません：${d.sf.reason || ""}）`;
      say("clStatus", `保存しました${sfMsg}`, 8000);
    } catch (e) {
      say("edSaveSt", "失敗：" + e.message, 8000);
      btn.disabled = false;
    }
  });
}

// ───────── ダッシュボード（アポの目標・実績・差分／月次・週次） ─────────
let _dashData = null;
let dashPeriod = "month";          // month（月次）/ week（週次）
let dashWeekMonth = "";            // 見る月（YYYY-MM、空＝今月）。月次・週次で共通
let dashMetric = "apo";            // apo（アポ）/ jisshi（実施）。開いたときはいつもアポから（前回の選択は覚えない）
// 週次の月セレクタの選択肢（直近6か月）を用意する
function fillDashMonths() {
  const sel = $("dashWeekMonth");
  if (!sel || sel.options.length) return;
  // 2026年9月から、6か月先まで選べる（月が進んでも9月以降はずっと残る）。新しい月が上。
  const now = new Date();
  const curKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const FIRST = "2026-09";
  for (let k = 6; k >= -36; k--) {
    const d = new Date(now.getFullYear(), now.getMonth() + k, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (key < FIRST) break;
    sel.add(new Option(`${d.getFullYear()}年${d.getMonth() + 1}月`, key));
  }
  if (!dashWeekMonth) dashWeekMonth = curKey;  // 既定は今月
  sel.value = dashWeekMonth;
}
// ダッシュボードの上：新規リストから今日ナーチャリングになった件数（メンバー別・押すと明細）
let _dnOpen = false;
async function loadDashNurToday() {
  const box = $("dashNurToday"); if (!box) return;
  try {
    const d = await (await fetch("/api/calls/nurture-inflow?days=7")).json();
    if (!d || !d.ok) { box.innerHTML = ""; return; }
    const today = d.today || [];
    const days = d.days || [];
    const avg = (() => { const w = days.slice(0, -1).filter((x) => x.コール > 0); return w.length ? w.reduce((a, x) => a + x.ナーチャリング化, 0) / w.length : 0; })();
    const chips = Object.entries(d.todayByMember || {}).sort((a, b) => b[1] - a[1]).map(([n, c]) => `<span class="dn-chip">${esc(n)} <b>${c}</b></span>`).join("");
    const rows = today.map((x) => `<tr><td>${esc(x.時刻)}</td><td class="fr-name">${esc(x.会社)}${x.担当者 ? `<span class="fr-sub">${esc(x.担当者)}</span>` : ""}</td><td><span class="kc-src-tag new">${esc(x.ソース)}</span></td><td class="fr-name">${esc(x.リスト)}</td><td>${esc(x.かけた人)}</td></tr>`).join("");
    box.innerHTML = `<div class="dn-bar">
        <button type="button" class="dn-main" id="dnToggle" title="押すと今日の明細を出します">
          <span class="dn-l">今日 新規リスト → ナーチャリング</span><b class="dn-n">${today.length}</b><span class="dn-u">件</span>
          <span class="dn-avg">直近の平均 ${avg.toFixed(1)}件/日</span><span class="dn-tg">${_dnOpen ? "▾" : "▸"}</span>
        </button>
        <div class="dn-chips">${chips || '<span class="dn-none">まだありません</span>'}</div>
      </div>
      ${_dnOpen ? `<div class="dn-det">${rows ? `<table class="fr-t"><tr><th>時刻</th><th class="fr-name">会社</th><th>ソース</th><th class="fr-name">リスト</th><th>かけた人</th></tr>${rows}</table>` : '<div class="note">今日はまだありません。</div>'}</div>` : ""}`;
    const t = $("dnToggle"); if (t) t.addEventListener("click", () => { _dnOpen = !_dnOpen; loadDashNurToday(); });
  } catch { box.innerHTML = ""; }
}
async function loadDash() {
  loadDashNurToday();
  const box = $("clDash");
  if (!box) return;
  fillDashMonths();
  // トグル・月セレクタの見た目を今の期間に合わせる
  document.querySelectorAll("#dashPeriodTabs .kc-ptab").forEach((b) => b.classList.toggle("active", b.dataset.p === dashPeriod));
  document.querySelectorAll("#dashMetricTabs .kc-ptab").forEach((b) => b.classList.toggle("active", b.dataset.m === dashMetric));
  const msel = $("dashWeekMonth"); if (msel) { msel.style.display = ""; msel.value = dashWeekMonth; }
  box.innerHTML = `<div class="note">読み込んでいます…</div>`;
  try {
    const q = `period=${dashPeriod === "week" ? "week" : "month"}&month=${encodeURIComponent(dashWeekMonth)}&metric=${dashMetric}`;
    if (dashMetric === "list") {
      // リスト別：顔ぶれ（セールス・インサイド）はいつものダッシュボードと同じにする
      const [dm, dl] = await Promise.all([
        fetch(`/api/calls/apo-dashboard?period=month&month=${encodeURIComponent(dashWeekMonth)}&metric=apo`).then((r) => r.json()).catch(() => ({})),
        fetch(`/api/calls/list-dashboard?month=${encodeURIComponent(dashWeekMonth)}${dashPeriod === "week" ? "&period=week" : ""}`).then((r) => r.json()),
      ]);
      if (dl.error) throw new Error(dl.error);
      const [yy, mo] = String(dl.month || "").split("-");
      const rgl = $("dashRange"); if (rgl) rgl.textContent = `対象：${Number(mo)}月（${Number(dl.to.slice(8))}日まで・${dashPeriod === "week" ? "週次" : "月次"}・リスト別）`;
      renderListDash(dm, dl);
      return;
    }
    if (dashMetric === "jisshi") {
      // 実施：全体／植野／江田／中澤／他 の 設定数・実施数
      const dj = await (await fetch(`/api/calls/jisshi-dashboard?${q}`)).json();
      if (dj.error) throw new Error(dj.error);
      const rgj = $("dashRange"); if (rgj) rgj.textContent = `対象：${dj.periodLabel}（${dashPeriod === "week" ? "週次" : "月次"}・実施）`;
      renderJisshiDash(dj);
      return;
    }
    const d = await (await fetch(`/api/calls/apo-dashboard?${q}`)).json();
    if (d.error) throw new Error(d.error);
    _dashData = d;
    const 期 = (d.period === "week") ? "週次" : "月次";
    const rg = $("dashRange"); if (rg) rg.textContent = d.periodLabel ? `対象：${d.periodLabel}（${期}・${dashMetric === "jisshi" ? "実施" : "アポ"}）` : "";
    renderDash(d);
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}
// アポ／実施の切替
document.querySelectorAll("#dashMetricTabs .kc-ptab").forEach((b) => b.addEventListener("click", () => {
  const m = b.dataset.m === "jisshi" ? "jisshi" : b.dataset.m === "list" ? "list" : "apo";
  if (m === dashMetric) return;
  dashMetric = m;
  loadDash();
}));
// 月次/週次の切替
document.querySelectorAll("#dashPeriodTabs .kc-ptab").forEach((b) => b.addEventListener("click", () => {
  const p = b.dataset.p === "week" ? "week" : "month";
  if (p === dashPeriod) return;
  dashPeriod = p;
  loadDash();
}));
// 週次の月選択
if ($("dashWeekMonth")) $("dashWeekMonth").addEventListener("change", (e) => { dashWeekMonth = e.target.value; loadDash(); });
let _nurtureByName = null;   // 名前 → ナーチャリング件数
let _nurtureWeekByName = null;   // 名前 → 今週かける予定のナーチャリング件数
function dashCard(c, big) {
  const diff = c.diff;
  const dcls = diff > 0 ? "kc-d-plus" : diff < 0 ? "kc-d-minus" : "kc-d-zero";
  const dtxt = diff > 0 ? `+${diff}` : `${diff}`;
  // ダッシュボードでは、チームも個人も目標を直接（月次）変更できる。
  const editable = iAmRedistributor;
  const goalCell = editable
    ? `<input type="number" class="kc-goal kc-dgoal" data-subj="${esc(c.key)}" value="${c.goal}" min="0" />`
    : `<div class="kc-d-act">${c.goal}</div>`;
  // インサイド（インターン生）：獲得見込みインセンティブを表彰状ふうに上に出す
  const rankCls = (dashPeriod === "week") ? "" : (c.順位 === 1 ? " rank1" : c.順位 === 2 ? " rank2" : c.順位 === 3 ? " rank3" : "");
  // 月桂冠（表彰状ふう）。左枝を描き、右は反転して使う。
  const laurel = (flip) => `<svg class="kc-laurel${flip ? " flip" : ""}" viewBox="0 0 40 64" width="20" height="32" aria-hidden="true">
      <g fill="currentColor">
        <path d="M31 62c-9-3-16-10-19-19C9 33 10 22 16 13c1 6 0 12-2 18-3 9-2 18 5 25l12 6z" opacity=".95"/>
        <path d="M16 12c-5 2-8 7-8 12 5 0 9-3 11-7 1-2 0-4-3-5z"/>
        <path d="M12 24c-5 1-9 5-10 10 5 1 10-1 12-5 1-2 1-4-2-5z"/>
        <path d="M11 37c-5 0-9 3-11 8 5 2 10 1 13-3 1-2 1-4-2-5z"/>
        <path d="M14 49c-4 1-7 5-8 9 5 1 9-1 11-5 1-2 0-4-3-4z"/>
        <path d="M20 9c-2-4-6-7-11-8 0 5 2 9 6 11 2 1 4 0 5-3z"/>
        <path d="M17 20c-1-4-5-8-10-9 0 5 2 9 6 11 2 1 4 0 4-2z"/>
        <path d="M16 33c-2-4-6-7-11-8 0 5 2 9 6 11 3 1 5 0 5-3z"/>
        <path d="M18 45c-2-4-6-6-11-7 1 5 3 8 7 10 2 1 4 0 4-3z"/>
      </g>
    </svg>`;
  const 冠 = c.順位 ? laurel(false) : "";
  const 冠右 = c.順位 ? laurel(true) : "";
  const 順位表記 = c.順位 ? `${c.順位}位${c.タイ ? "タイ" : ""}` : "";
  const late = Number(c.遅刻 || 0);
  const lateLine = (c.インセンティブ !== undefined && late)
    ? `<div class="kc-inc-late">遅刻 ${late}回　<span class="kc-inc-minus">−¥${(late * 1000).toLocaleString()}</span></div>`
    : "";
  const inc = (c.インセンティブ !== undefined)
    ? `<div class="kc-inc${rankCls}">
         <div class="kc-inc-lb">獲得見込みインセンティブ${c.順位 ? `<span class="kc-inc-rank">${esc(順位表記)}</span>` : ""}</div>
         <div class="kc-inc-yen">${冠}<span class="kc-inc-num">¥${Number(c.インセンティブ || 0).toLocaleString()}</span>${冠右}</div>
         <div class="kc-inc-sub">${c.インセン開始 ? Number(String(c.インセン開始).slice(5, 7)) : 9}月以降に実施 ${c.実施 || 0}件 × ¥1,000</div>
         ${lateLine}
         <div class="kc-inc-more">押すと実施済みの商談を見る</div>
       </div>` : "";
  // ナーチャリング（育っている見込み）の件数。個人カードにだけ出す。
  const _nurKey = String(c.key || "").trim().toLowerCase();
  const nurN = (!big && _nurtureByName) ? Number(_nurtureByName[_nurKey] || 0) : null;
  const nurWeek = (!big && _nurtureWeekByName) ? Number(_nurtureWeekByName[_nurKey] || 0) : 0;
  const nurLine = (nurN !== null && dashPeriod !== "week")
    ? `<div class="kc-nur-line" title="ジャッジ・営業フォローのリード数">ナーチャリング <b>${nurN.toLocaleString()}</b> 件</div>` +
      `<div class="kc-nur-week" title="今週（月〜日）に架電予定が入っているナーチャリング">今週かける予定 <b>${nurWeek.toLocaleString()}</b> 件</div>` : "";
  // インサイド：9月からの累計（月次だけ）
  const cu = c.累計;
  const cumLine = (cu && dashPeriod !== "week") ? (() => {
      const df = cu.差分;
      const other = Number(cu.目標 || 0) - Number(c.goal || 0);   // この月以外の目標の合計（目標を直したらその場で足し直す）
      return `<div class="kc-cum" data-goal-other="${other}" data-act="${Number(cu.実績 || 0)}" title="${esc(cu.from)}〜${esc(cu.to)}（${cu.月数}か月）の合計">
        <div class="kc-cum-h">${Number(cu.from.slice(5, 7))}月からの累計</div>
        <div class="kc-cum-row">
          <div class="kc-cum-c"><span>目標</span><b class="kc-cum-goal">${cu.目標}</b></div>
          <div class="kc-cum-c"><span>${dashMetric === "jisshi" ? "実施" : "実績"}</span><b>${cu.実績}</b></div>
          <div class="kc-cum-c"><span>差分</span><b class="kc-cum-diff ${df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero"}">${df > 0 ? "+" : ""}${df}</b></div>
        </div>
      </div>`;
    })() : "";
  return `<div class="kc-dcard${big ? " kc-dcard-big" : ""}${rankCls}" data-subj="${esc(c.key)}" data-label="${esc(c.label)}" data-periodkey="${esc(c.periodKey || "")}">
    <div class="kc-dname">${esc(c.label)}</div>
    ${dashPeriod === "week" ? "" : inc}
    <div class="kc-drow">
      <div class="kc-dcol"><div class="kc-dlb">${dashMetric === "jisshi" ? "実施目標" : "目標"}</div>${goalCell}</div>
      <div class="kc-dcol"><div class="kc-dlb">${dashMetric === "jisshi" ? "実施" : "実績"}</div><div class="kc-d-act">${c.actual}</div></div>
      <div class="kc-dcol"><div class="kc-dlb">差分</div><div class="kc-d-diff ${dcls}">${dtxt}</div></div>
    </div>
    ${cumLine}
    ${nurLine}
  </div>`;
}
// ナーチャリング（ジャッジ・営業フォロー）の件数を読み、メンバーカードに出す
async function loadNurture(redraw) {
  try {
    const d = await (await fetch("/api/calls/nurture")).json();
    if (d.error) throw new Error(d.error);
    // 【ナーチャリング】◯◯ のリストの件数を、そのまま名前ごとに持つ
    _nurtureByName = d.名前ごと || {};
    _nurtureWeekByName = d.週予定名前ごと || {};
    if (typeof redraw === "function") redraw();
  } catch { _nurtureByName = _nurtureByName || {}; }
}

// 実施のカード：設定数・実施数・実施率（終わった商談に対して）・これからの商談
let _jisshiEdit = false;   // 実施の編集モード（田中欽也さんだけ）
function jisshiCard(c, big, ctx = {}) {
  const rate = c.実施率 == null ? "—" : `${c.実施率}%`;
  const editable = _jisshiEdit && ctx.canEdit;
  const inp = (field, v) => `<input type="number" min="0" class="kc-j-edit" value="${v}" data-field="${field}" data-name="${esc(c.name)}" data-date="${esc(c.編集日 || ctx.date || "")}" data-from="${esc(ctx.from || "")}" data-shown="${v}" />`;
  const setCell = editable ? inp("設定", c.設定) : `<div class="kc-d-act">${c.設定}</div>`;
  const doneCell = editable ? inp("実施", c.実施) : `<div class="kc-d-act kc-j-done">${c.実施}</div>`;
  const sgn = (n) => `${n > 0 ? "+" : ""}${n}`;
  const adjParts = [c.設定手直し ? `設定${sgn(c.設定手直し)}` : "", c.手直し ? `実施${sgn(c.手直し)}` : ""].filter(Boolean);
  const adjNote = adjParts.length ? `<span class="kc-j-adj" title="手で直した分">（手直し ${adjParts.join("・")}）</span>` : "";
  return `<div class="kc-dcard kc-jcard${big ? " kc-dcard-big" : ""}${c.goals ? " has-goals" : ""}">
    <div class="kc-dname">${esc(c.name)}</div>
    <div class="kc-drow">
      <div class="kc-dcol"><div class="kc-dlb">設定数</div>${setCell}</div>
      <div class="kc-dcol"><div class="kc-dlb">実施数</div>${doneCell}</div>
      <div class="kc-dcol"><div class="kc-dlb">実施率</div><div class="kc-d-diff kc-j-rate">${rate}</div></div>
    </div>
    ${c.goals ? `<div class="kc-j-goals">${[["設定", "設定数", c.設定], ["実施", "実施数", c.実施]].map(([k, title, act]) => `<div class="kc-j-gcol">
      <div class="kc-j-ghead">${title}</div>
      ${["マインド", "コミット"].map((lb) => {
        const v = Number(c.goals[k + lb] || 0), df = Number(act || 0) - v;
        const cls = df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero";
        return `<div class="kc-j-goal">
          <span class="kc-j-gl ${lb === "マインド" ? "mind" : "commit"}">${lb}</span>${ctx.canGoal
            ? `<input type="number" min="0" class="kc-goal kc-j-goalin" value="${v}" data-subj="jisshi:全体" data-key="${esc(c.goalKey || "")}" data-metric="${k}${lb}" data-act="${Number(act || 0)}" />`
            : `<b>${v}</b>`}
          <span class="kc-j-gdiff ${cls}" title="差分（${title} − ${lb}）">${df > 0 ? "+" : ""}${df}</span>
        </div>`;
      }).join("")}</div>`).join("")}</div>` : ""}
    <div class="kc-j-bar"><i style="width:${c.済み設定 ? Math.min(100, Math.round(c.実施 / c.済み設定 * 100)) : 0}%"></i></div>
    <div class="kc-j-sub">終わった商談 ${c.済み設定}件中 ${c.実施}件 実施${c.これから ? `　／　これから ${c.これから}件` : ""}${adjNote}</div>
  </div>`;
}
function renderJisshiDash(d) {
  const box = $("clDash");
  const note = `<p class="note" style="margin-top:10px">設定数・実施数とも kinbot で数えています。設定数＝kinbotのアポ一覧にあって集計の対象（外していない）のアポのうち、商談日（いまの日程）がその期間のものを、担当ごとに数えたもの（担当が決まっていないアポは入りません）。実施数＝そのうち、kinbotに商談の記録があるもの（会社名が同じで、商談日の3日前以降の記録）。実施率＝実施数÷商談日が今日までの設定数。他＝田中欽也・浦林。${d.period === "week" ? "週ラップは、月初からその週の終わりまでの積み上げです。" : ""}</p>`;
  const row = (cards, ctx) => `<div class="kc-dgrid kc-jrow">${(cards || []).map((c, i) => jisshiCard(c, i === 0, ctx)).join("")}</div>`;
  const editBar = d.canEdit
    ? `<div style="margin:0 0 8px;display:flex;align-items:center;gap:8px"><button type="button" class="kc-j-pen${_jisshiEdit ? " on" : ""}" id="kcJEdit" title="${_jisshiEdit ? "編集を終える" : "実施数を直す"}" aria-label="${_jisshiEdit ? "編集を終える" : "実施数を直す"}"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>${_jisshiEdit ? `<span class="note">設定数・実施数を直せます（実施率は自動で計算し直します）。各人で直した分は全体にも入ります。${d.period === "week" ? "週で直した分は、その週から後の積み上げにも入ります。" : ""}もう一度鉛筆を押すと終わります。</span>` : ""}</div>`
    : "";
  if (d.period === "week") {
    box.innerHTML = editBar + (d.weeks || []).map((w) => `<div class="kc-week-sec"><div class="kc-dsub kc-week-h">${esc(w.label)}</div>${row(w.cards, { canEdit: d.canEdit, canGoal: d.canGoal, date: w.to, from: d.from })}</div>`).join("") + note;
  } else {
    box.innerHTML = editBar + row(d.cards, { canEdit: d.canEdit, canGoal: d.canGoal, date: d.to, from: d.from }) + note;
  }
  // 実施のマインド・コミットを入れる（その場で差分を出し直して保存）。週次はその週の数（月初からの積み上げの実施と比べる）
  box.querySelectorAll(".kc-j-goalin").forEach((inp) => inp.addEventListener("change", async () => {
    const goal = Math.max(0, Number(inp.value) || 0);
    const df = Number(inp.dataset.act || 0) - goal;
    const de = inp.parentElement.querySelector(".kc-j-gdiff");
    if (de) { de.textContent = df > 0 ? `+${df}` : `${df}`; de.className = "kc-j-gdiff " + (df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero"); }
    try {
      const r = await fetch("/api/calls/apo-goals", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: inp.dataset.subj, period: d.goalPeriod || (d.period === "week" ? "week" : "month"), periodKey: inp.dataset.key, metric: inp.dataset.metric || "実施コミット", value: goal }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "保存できませんでした");
      inp.style.borderColor = "";
    } catch (e) { inp.style.borderColor = "#e24b4a"; alert(e.message); }
  }));
  const eb = $("kcJEdit"); if (eb) eb.addEventListener("click", () => { _jisshiEdit = !_jisshiEdit; renderJisshiDash(d); });
  box.querySelectorAll(".kc-j-edit").forEach((inp) => inp.addEventListener("change", async () => {
    inp.disabled = true;
    try {
      const r = await fetch("/api/calls/jisshi-adjust", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: inp.dataset.name, field: inp.dataset.field, date: inp.dataset.date, from: inp.dataset.from, value: inp.value, shown: inp.dataset.shown }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "直せませんでした");
      loadDash();
    } catch (e) { alert(e.message); inp.disabled = false; inp.value = inp.dataset.shown; }
  }));
}
// ===== アワード（インサイド）：出勤時間・受注数・新規アポ獲得数（新規リストから取ったアポ） =====
// 1位を金の月桂樹の中に大きく、その下に2位以降のインサイド全員の今の数を小さく並べる。
const _awardsCache = {};   // 月 → /api/calls/awards の結果（月を行き来しても読み直さない。記録のあとは読み直す）
const KC_AWARDS = [
  { key: "出勤時間", jp: "出勤時間", unit: "時間", dec: 1 },
  { key: "受注数", jp: "受注数", unit: "件", dec: 0 },
  { key: "新規アポ", jp: "新規アポ獲得数", unit: "件", dec: 0 },
];
const kcAwFmt = (v, dec) => (dec ? (Math.round(v * 10) / 10).toString() : String(Math.round(v)));
const _awardsShown = {};   // 月 → 一度アニメーションで出したか（描き直しのたびに動かさない）
// 1位の数を0から数え上げる（はじめて出したときだけ）
function kcAwCountUp(root) {
  if (!root || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
  root.querySelectorAll(".kc-aw-v[data-v]").forEach((el) => {
    const to = Number(el.dataset.v) || 0, dec = Number(el.dataset.dec) || 0, unit = el.dataset.unit || "";
    const t0 = performance.now(), dur = 900;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = kcAwFmt(to * e, dec) + unit;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
const _awardsAt = {};       // 月 → 最後に読んだ時刻（描き直しが続いたときに何度も読まないように）
async function loadAwards(insideList) {
  const ym = dashWeekMonth;
  if (_awardsCache[ym] && Date.now() - (_awardsAt[ym] || 0) < 60000) return;
  _awardsAt[ym] = Date.now();
  try {
    const d = await (await fetch(`/api/calls/awards?month=${encodeURIComponent(ym)}`)).json();
    if (!d || !d.ok) return;
    _awardsCache[ym] = d;
    const box = $("dashAwards");
    if (box && ym === dashWeekMonth) {
      const first = !_awardsShown[ym];
      box.innerHTML = kcAwardsHtml(insideList, d, first);
      if (first) { _awardsShown[ym] = true; kcAwCountUp(box); }
    }
  } catch { /* 読めなくてもダッシュボードは止めない */ }
}
// 月桂樹（左右の枝に葉を並べる）。金属っぽく見えるよう、葉に濃淡を付ける。
function kcLaurelSvg(uid) {
  const cx = 95, cy = 70, R = 54;
  const P = (a, dir) => { const r = a * Math.PI / 180; return [cx + (dir < 0 ? R * Math.cos(r) : -R * Math.cos(r)), cy + R * Math.sin(r)]; };
  let leaves = "", stems = "";
  for (const dir of [-1, 1]) {
    let d = "";
    for (let a = 100; a <= 262; a += 6) { const [x, y] = P(a, dir); d += (a === 100 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1) + " "; }
    stems += `<path d="${d}" fill="none" stroke="url(#kcAwS${uid})" stroke-width="1.7" stroke-linecap="round"/>`;
    for (let a = 110; a <= 262; a += 11) {
      const [x, y] = P(a, dir); const r = a * Math.PI / 180;
      const tang = (dir < 0 ? Math.atan2(Math.cos(r), -Math.sin(r)) : Math.atan2(Math.cos(r), Math.sin(r))) * 180 / Math.PI;
      const sz = a > 235 ? 0.72 : a > 210 ? 0.86 : 1;
      for (const off of [-38, 38]) {
        const ang = tang + (dir < 0 ? off : -off) + (dir < 0 ? 180 : 0);
        const rr = ang * Math.PI / 180, lx = x + Math.cos(rr) * 7 * sz, ly = y + Math.sin(rr) * 7 * sz;
        leaves += `<ellipse cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" rx="${(7.6 * sz).toFixed(1)}" ry="${(2.9 * sz).toFixed(1)}" transform="rotate(${ang.toFixed(1)} ${lx.toFixed(1)} ${ly.toFixed(1)})" fill="url(#kcAwL${off < 0 ? "a" : "b"}${uid})"/>`;
      }
    }
  }
  stems += `<path d="M${cx - 11} ${cy + R + 7} Q${cx} ${cy + R - 4} ${cx + 11} ${cy + R + 7}" fill="none" stroke="url(#kcAwS${uid})" stroke-width="1.7" stroke-linecap="round"/>`;
  return `<svg viewBox="0 0 190 140" aria-hidden="true"><defs>
      <linearGradient id="kcAwLa${uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7d675"/><stop offset=".5" stop-color="#d49a2a"/><stop offset="1" stop-color="#9a6514"/></linearGradient>
      <linearGradient id="kcAwLb${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eec25a"/><stop offset=".6" stop-color="#b9801c"/><stop offset="1" stop-color="#7d500f"/></linearGradient>
      <linearGradient id="kcAwS${uid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9a53a"/><stop offset="1" stop-color="#8a5a12"/></linearGradient>
    </defs>${stems}${leaves}</svg>`;
}
// 1つのアワードの順位（同じ数は同じ順位。1位が2人なら次は3位）
function kcAwRank(insideList, data, aw) {
  const normN = (x) => String(x || "").replace(/[\s　]/g, "");
  const people = (insideList || []).map((c) => ({ key: String(c.key || "").toLowerCase(), name: c.label || c.key || "" }));
  const map = (data && data[aw.key]) || {};
  const valOf = (p) => Number(map[p.key] ?? map["name:" + normN(p.name)] ?? 0) || 0;
  const ranked = people.map((p) => ({ ...p, v: valOf(p) })).sort((a, b) => b.v - a.v || a.name.localeCompare(b.name, "ja"));
  let prev = null, rank = 0;
  ranked.forEach((p, i) => { if (p.v !== prev) { rank = i + 1; prev = p.v; } p.rank = rank; });
  const tops = ranked.filter((p) => p.rank === 1 && p.v > 0);
  const rest = ranked.filter((p) => !tops.includes(p));
  // 1位が何人いても、全員の名前を出す（2人ずつ改行。人数が多いほど字を小さく）
  const names = tops.map((p) => esc(p.name));
  const lines = [];
  for (let i = 0; i < names.length; i += 2) lines.push(names.slice(i, i + 2).join("・"));
  const topName = names.length > 2 ? `<span class="kc-aw-many n${Math.min(names.length, 6)}">${lines.join("<br>")}</span>` : names.join("・");
  return { ranked, tops, rest, topName };
}
// 大きい窓の一番下の注記（何をどう数えたか。受注は獲得者が分からなかった分も出す）
function kcAwNote(aw, data) {
  let t = "";
  if (aw.key === "出勤時間") t = "出勤管理の実働時間（架電記録から推定）と同じ数え方です。";
  else if (aw.key === "新規アポ") t = "新規リストで取ったアポ＋ナーチャリングから取ったアポのうちリードの元が新規リストのもの（リスト別の「新規」と「ナーチャ・新」の合計。同じリードは1回）。";
  else if (aw.key === "受注数") {
    const src = data.受注の元 || {};
    t = src.元 === "Salesforce"
      ? `この期間の受注は全部で${Number(data.受注合計 || 0)}件。Salesforceのクロスの商談が「06 : 申込書回収完了」「08 : 受注処理完了」になった日で数え（MOCHICAは入れません）、その会社のアポを最初に取った人に付けています。`
      : `この期間の受注は全部で${Number(data.受注合計 || 0)}件。<b>Salesforceを読めなかったため、kinbotの案件の「受注」で数えています</b>（${esc(src.理由 || "")}）。`;
    const un = data.獲得者不明 || [];
    if (un.length) t += `<br>アポの獲得者が見つからなかった受注（${un.length}件）：${un.map((x) => esc(x.会社)).join("、")}`;
  }
  return t ? `<div class="kc-awm-note">${t}</div>` : "";
}
// アワードを押したら、大きく見せる（左右の矢印でほかのアワードへ。✕・外側・Escで閉じる）
let _awInside = [];   // いまダッシュボードに出ているインサイドの顔ぶれ
function openAwardBig(idx) {
  const data = _awardsCache[dashWeekMonth];
  if (!data) return;
  document.querySelectorAll(".kc-awm-back").forEach((el) => el.remove());
  const back = document.createElement("div");
  back.className = "kc-awm-back";
  document.body.appendChild(back);
  let cur = idx;
  const [yy, mm] = String(data.month || "").split("-");
  const period = yy ? `${Number(yy)}年${Number(mm)}月${data.to && data.to.slice(0, 7) === data.month ? `（${Number(data.to.slice(8))}日まで）` : ""}` : "";
  const draw = () => {
    const aw = KC_AWARDS[cur];
    const { ranked, tops, topName } = kcAwRank(_awInside, data, aw);
    const max = Math.max(1, ...ranked.map((p) => p.v));
    const topV = tops.length ? tops[0].v : 0;
    const unitS = aw.unit === "時間" ? "h" : aw.unit;
    // 受注数は、どこの会社が受注したかも出す（受注になった日の順）
    const normN = (x) => String(x || "").replace(/[\s　]/g, "");
    const coOf = (p) => {
      if (aw.key !== "受注数" || !data.受注明細) return [];
      return data.受注明細[p.key] || data.受注明細["name:" + normN(p.name)] || [];
    };
    // 新規アポ獲得数は、どのリストで取ったアポかを出す
    const listOf = (p) => (aw.key === "新規アポ" && data.新規明細 ? (data.新規明細[p.key] || []) : []);
    const rows = ranked.map((p, i) => {
      const cls = p.v > 0 && p.rank <= 3 ? ` m${p.rank}` : "";
      const cos = coOf(p);
      const coHtml = cos.length
        ? `<div class="kc-awm-cos">${cos.map((c) => `<span class="kc-awm-co"><i class="kc-awm-co-ic" aria-hidden="true"></i>${esc(c.会社 || "（会社名なし）")}${c.日 ? `<em>${Number(c.日.slice(5, 7))}/${Number(c.日.slice(8, 10))}</em>` : ""}</span>`).join("")}</div>`
        : "";
      const ls = listOf(p);
      const lsHtml = ls.length
        ? `<div class="kc-awm-cos">${(() => {
            // グループごとにまとめる（リスト名は出さない）。ナーチャリングの分は、移す前にいたリストのグループ
            const by = new Map();
            for (const x of ls) {
              const g = (x.ナーチャ ? (x.元のグループ || x.グループ) : x.グループ) || "グループなし";
              const k = `${x.ナーチャ ? 1 : 0}|${g}`;
              const cur = by.get(k) || { g, nur: !!x.ナーチャ, n: 0 };
              cur.n += Number(x.件数) || 0; by.set(k, cur);
            }
            return [...by.values()].sort((a, b) => b.n - a.n).map((y) => `<span class="kc-awm-co kc-awm-li">${y.nur ? '<i class="kc-awm-nur">ナーチャ</i>' : ""}<b class="kc-awm-g">${esc(y.g)}</b><em>${y.n}件</em></span>`).join("");
          })()}</div>`
        : "";
      return `<div class="kc-awm-row${cls}" style="--d:${(0.25 + i * 0.05).toFixed(2)}s">
        <i class="kc-aw-r${p.v > 0 && p.rank === 2 ? " r2" : p.v > 0 && p.rank === 3 ? " r3" : p.v > 0 && p.rank === 1 ? " r1" : ""}">${p.rank}</i>
        <span class="nm">${esc(p.name)}</span>
        <span class="bar"><i style="width:${Math.round((p.v / max) * 100)}%"></i></span>
        <b>${esc(kcAwFmt(p.v, aw.dec))}${unitS}</b>${coHtml}${lsHtml}</div>`;
    }).join("");
    const sp = [[6, 18, 0], [92, 14, 0.6], [10, 70, 1.2], [90, 66, 1.8], [50, 4, 0.9], [26, 40, 2.2], [74, 40, 1.5]]
      .map(([l, t, dl]) => `<i class="kc-aw-sp" style="left:${l}%;top:${t}%;animation-delay:${dl}s"></i>`).join("");
    back.innerHTML = `<div class="kc-awm" role="dialog" aria-modal="true" aria-label="${esc(aw.jp)}アワード">
      <button type="button" class="kc-awm-x" aria-label="閉じる">✕</button>
      <button type="button" class="kc-awm-nav prev" aria-label="前のアワード">‹</button>
      <button type="button" class="kc-awm-nav next" aria-label="次のアワード">›</button>
      <div class="kc-awm-top"><i class="kc-aw-rays"></i><i class="kc-aw-shine"></i>${sp}
        <div class="kc-aw-ttl"><b>${esc(aw.jp)}</b><span>AWARD</span></div>
        <div class="kc-awm-per">${esc(period)}</div>
        <div class="kc-aw-wr kc-awm-wr">${kcLaurelSvg("m" + cur)}<div class="kc-aw-c">${tops.length
          ? `<div class="kc-aw-st">★★★</div><div class="kc-aw-rk">1位</div><div class="kc-aw-n">${topName}</div><div class="kc-aw-v" data-v="${topV}" data-dec="${aw.dec}" data-unit="${esc(aw.unit)}">${esc(kcAwFmt(0, aw.dec))}${aw.unit}</div>`
          : `<div class="kc-aw-st">★★★</div><div class="kc-aw-none">まだいません</div>`}</div></div>
      </div>
      <div class="kc-awm-list">${rows}</div>${kcAwNote(aw, data)}
      <div class="kc-awm-dots">${KC_AWARDS.map((x, k) => `<button type="button" class="${k === cur ? "on" : ""}" data-k="${k}" aria-label="${esc(x.jp)}アワード"></button>`).join("")}</div>
    </div>`;
    const card = back.querySelector(".kc-awm");
    card.classList.add("kc-aw-in");
    kcAwCountUp(card);
    back.querySelector(".kc-awm-x").addEventListener("click", close);
    back.querySelector(".prev").addEventListener("click", () => { cur = (cur + KC_AWARDS.length - 1) % KC_AWARDS.length; draw(); });
    back.querySelector(".next").addEventListener("click", () => { cur = (cur + 1) % KC_AWARDS.length; draw(); });
    back.querySelectorAll(".kc-awm-dots button").forEach((b) => b.addEventListener("click", () => { cur = Number(b.dataset.k); draw(); }));
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") { cur = (cur + KC_AWARDS.length - 1) % KC_AWARDS.length; draw(); }
    else if (e.key === "ArrowRight") { cur = (cur + 1) % KC_AWARDS.length; draw(); }
  };
  function close() { back.remove(); document.removeEventListener("keydown", onKey); }
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  document.addEventListener("keydown", onKey);
  draw();
}
function kcAwardsHtml(insideList, data, animate = false) {
  return KC_AWARDS.map((aw, idx) => {
    const { ranked, tops, rest, topName } = kcAwRank(insideList, data, aw);
    const loaded = !!data;
    const topV = tops.length ? tops[0].v : 0;
    const center = !loaded
      ? `<div class="kc-aw-none">読み込んでいます…</div>`
      : tops.length
        ? `<div class="kc-aw-st">★★★</div><div class="kc-aw-rk">1位</div><div class="kc-aw-n">${topName}</div>` +
          `<div class="kc-aw-v" data-v="${topV}" data-dec="${aw.dec}" data-unit="${esc(aw.unit)}">${esc(kcAwFmt(animate ? 0 : topV, aw.dec))}${aw.unit}</div>`
        : `<div class="kc-aw-st">★★★</div><div class="kc-aw-none">まだいません</div>`;
    const list = loaded ? rest.map((p) => `<span><i class="kc-aw-r${p.rank === 2 ? " r2" : p.rank === 3 ? " r3" : ""}">${p.rank}</i><span class="nm">${esc(p.name)}</span><b>${esc(kcAwFmt(p.v, aw.dec))}${aw.unit === "時間" ? "h" : aw.unit}</b></span>`).join("") : "";
    // きらめき（4つの角の星。カードごとに少しずらして光らせる）
    const sp = [[8, 30, 0], [88, 26, 0.7], [14, 82, 1.4], [84, 80, 2.0], [50, 6, 1.0]]
      .map(([l, t, dl]) => `<i class="kc-aw-sp" style="left:${l}%;top:${t}%;animation-delay:${(dl + idx * 0.5).toFixed(1)}s"></i>`).join("");
    return `<div class="kc-aw${animate && loaded ? " kc-aw-in" : ""}" data-aw="${idx}" role="button" tabindex="0" title="押すと大きく見られます">
      <div class="kc-aw-top"><i class="kc-aw-rays"></i><i class="kc-aw-shine" style="animation-delay:${idx * 0.9}s"></i>${sp}
        <div class="kc-aw-ttl"><b>${esc(aw.jp)}</b><span>AWARD</span></div>
        <div class="kc-aw-wr">${kcLaurelSvg(idx)}<div class="kc-aw-c">${center}</div></div>
      </div>
      <div class="kc-aw-ls">${list}</div></div>`;
  }).join("");
}
// ===== ダッシュボード「リスト別」 =====
// 新規リスト・過去リスト・ナーチャリング の コール／アポ／アポ率 と、新規リスト→ナーチャリングの件数を、セールス・インサイドごとに並べる。
// 週次のときは、週ラップと同じ区切りで週ごとに出す（いちばん新しい週だけ開き、ほかは見出しを押すと開く）。
let _ldSort = { key: "新規:アポ", dir: -1 };
let _ldOpen = new Set();
let _ldWeekOpen = null;   // 開いている週（from）。null＝いちばん新しい週
const LD_FR = [
  { k: "新規", cls: "new", label: "新規リスト" },
  { k: "過去", cls: "past", label: "過去リスト" },
  { k: "ナーチャリング", cls: "nur", label: "ナーチャリング" },
];
function ldRate(a, c) { return c ? `${(Math.round((a / c) * 1000) / 10).toFixed(1)}%` : "-"; }
// 顔ぶれ（ダッシュボードのセールス・インサイド）に、集計を当てる
function ldRows(dm, stats) {
  const normN = (x) => String(x || "").replace(/[\s　]/g, "");
  const ppl = (stats && stats.people) || [];
  const byEmail = new Map(ppl.map((p) => [p.email, p]));
  const byName = new Map(ppl.map((p) => [normN(p.name), p]));
  const used = new Set();
  const zero = { コール: 0, 接触: 0, アポ: 0 };
  const rowOf = (label, p) => ({
    label, email: p ? p.email : "", 新規: p ? p.新規 : zero, 過去: p ? p.過去 : zero, ナーチャリング: p ? (p.ナーチャリング || zero) : zero,
    ナーチャリング化: p ? p.ナーチャリング化 : 0, リスト別: p ? p.リスト別 : [],
    ナーチャ新規: p ? (p.ナーチャ新規 || zero) : zero, ナーチャ過去: p ? (p.ナーチャ過去 || zero) : zero,
  });
  const pick = (c) => { const p = byEmail.get(String(c.key || "").toLowerCase()) || byName.get(normN(c.label)); if (p) used.add(p.email); return p || null; };
  const sales = (dm.sales || []).map((c) => rowOf(c.label, pick(c)));
  const inside = (dm.inside || []).map((c) => rowOf(c.label, pick(c)));
  const others = ppl.filter((p) => !used.has(p.email) && LD_FR.some((f) => (p[f.k] || zero).コール > 0) ).map((p) => rowOf(p.name, p));
  return { sales, inside, others };
}
// ナーチャリングで取ったアポは、リードの元（新規・過去）の方にも足して数える（2026-10-29）
function ldWithNur(T) {
  const z = { コール: 0, 接触: 0, アポ: 0 };
  const n0 = (T && T.ナーチャ新規) || z, p0 = (T && T.ナーチャ過去) || z;
  const a = (T && T.新規) || z, b = (T && T.過去) || z;
  return { 新規: { ...a, アポ: a.アポ + (n0.アポ || 0), 自分: a.アポ, ナーチャから: n0.アポ || 0 }, 過去: { ...b, アポ: b.アポ + (p0.アポ || 0), 自分: b.アポ, ナーチャから: p0.アポ || 0 } };
}
// 目標の入力と差分。g＝{ period: "month"|"week", key, goals: {新規, 過去, ナーチャ化} }
function ldGoalRow(g, subj, act) {
  if (!g) return "";
  const v = g.goals && g.goals[subj]; const has = v != null && v !== "";
  const df = has ? act - Number(v) : null;
  return `<div class="ld-goal"><span>目標${g.period === "week" ? "（月初から）" : ""}</span><input type="number" min="0" class="kc-goal ld-gin" data-subj="${subj}" data-period="${g.period}" data-key="${esc(g.key)}" data-act="${act}" value="${has ? Number(v) : ""}" placeholder="—" /><span>差分</span><b class="ld-gdiff ${df == null ? "" : df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero"}">${df == null ? "—" : df > 0 ? `+${df}` : df}</b></div>`;
}
function ldSumCards(T, cum, g) {
  const zero = { コール: 0, 接触: 0, アポ: 0 };
  const W = ldWithNur(T), WC = cum ? ldWithNur(cum) : null;
  const card = (f) => {
    const b = f.k === "新規" || f.k === "過去" ? W[f.k] : (T[f.k] || zero);
    const c = cum ? (f.k === "新規" || f.k === "過去" ? WC[f.k] : (cum[f.k] || zero)) : null;
    const goalAct = c ? c.アポ : b.アポ;
    return `<div class="ld-card"><h4><i class="ld-dot ${f.cls}"></i>${f.label}</h4>
      <div class="ld-big">${b.アポ}<small>アポ</small>${c ? `<span class="ld-cum">月初から ${c.アポ}</span>` : ""}</div>
      <div class="ld-sub">コール ${b.コール.toLocaleString()} ・ アポ率 ${ldRate(b.アポ, b.コール)} ・ 接触 ${b.接触.toLocaleString()}</div>
      ${(f.k === "新規" || f.k === "過去") && b.ナーチャから ? `<div class="ld-nsplit"><span>リストで ${b.自分} ＋ ナーチャリングから ${b.ナーチャから}</span></div>` : ""}
      ${f.k === "ナーチャリング" && T.ナーチャ新規 ? `<div class="ld-nsplit"><span><i class="ld-dot new"></i>新規から <b>${T.ナーチャ新規.アポ}</b>アポ（${ldRate(T.ナーチャ新規.アポ, T.ナーチャ新規.コール)}）</span><span><i class="ld-dot past"></i>過去から <b>${T.ナーチャ過去.アポ}</b>アポ（${ldRate(T.ナーチャ過去.アポ, T.ナーチャ過去.コール)}）</span></div>` : ""}
      ${f.k === "新規" || f.k === "過去" ? ldGoalRow(g, f.k, goalAct) : ""}</div>`;
  };
  const nAct = cum ? (cum.ナーチャリング化 || 0) : (T.ナーチャリング化 || 0);
  return `<div class="ld-sum">${LD_FR.map(card).join("")}
    <div class="ld-card"><h4><i class="ld-dot nur2"></i>新規リスト → ナーチャリング</h4>
      <div class="ld-big">${T.ナーチャリング化 || 0}<small>件</small>${cum ? `<span class="ld-cum">月初から ${cum.ナーチャリング化 || 0}</span>` : ""}</div>
      <div class="ld-sub">新規リストのリードが、はじめてジャッジ・営業フォローになった数</div>
      ${ldGoalRow(g, "ナーチャ化", nAct)}</div></div>`;
}
function ldTable(title, rows0, opts = {}) {
  if (!rows0.length) return "";
  const rows = rows0.map((r) => { const w = ldWithNur(r); return { ...r, 新規: w.新規, 過去: w.過去 }; });
  const keyVal = (r, k) => {
    if (k === "名前") return r.label;
    if (k === "新規→ナーチャ") return r.ナーチャリング化;
    const [fk, f] = k.split(":");
    const b = r[fk] || { コール: 0, アポ: 0 };
    return f === "率" ? (b.コール ? b.アポ / b.コール : -1) : b[f];
  };
  const sorted = [...rows].sort((a, b) => {
    const x = keyVal(a, _ldSort.key), y = keyVal(b, _ldSort.key);
    if (typeof x === "string") return _ldSort.dir * String(x).localeCompare(String(y), "ja");
    return _ldSort.dir * ((x ?? 0) - (y ?? 0)) || String(a.label).localeCompare(String(b.label), "ja");
  });
  const th = (k, label, cls = "") => `<th class="${cls}" data-k="${k}">${label}${_ldSort.key === k ? ` <span class="ar">${_ldSort.dir < 0 ? "▼" : "▲"}</span>` : ""}</th>`;
  const tot = { n: 0 }; for (const f of LD_FR) tot[f.k] = { コール: 0, アポ: 0 };
  for (const r of rows) { for (const f of LD_FR) { tot[f.k].コール += r[f.k].コール; tot[f.k].アポ += r[f.k].アポ; } tot.n += r.ナーチャリング化; }
  const cols = (b, cls, r) => `<td class="c-${cls}"><b>${b.アポ}</b>${cls === "nur" && r && r.ナーチャ新規 && (r.ナーチャ新規.アポ || r.ナーチャ過去.アポ) ? `<div class="ld-nmini">新${r.ナーチャ新規.アポ}・過${r.ナーチャ過去.アポ}</div>` : ""}${(cls === "new" || cls === "past") && b.ナーチャから ? `<div class="ld-nmini">うちナーチャ ${b.ナーチャから}</div>` : ""}</td><td class="c-${cls}">${b.コール}</td><td class="c-${cls} ld-rate">${ldRate(b.アポ, b.コール)}</td>`;
  const body = sorted.map((r) => {
    const id = (opts.prefix || "") + (r.email || r.label);
    const open = _ldOpen.has(id);
    const chips = (r.リスト別 || []).map((x) => {
      const c = x.枠 === "新規" ? "new" : x.枠 === "過去" ? "past" : "nur";
      return `<span class="ld-chip ${c}" title="${esc(x.グループ ? `グループ：${x.グループ}` : "")}"><i class="ld-dot ${c}"></i>${x.枠 === "ナーチャリング" ? "ナーチャ：" : ""}${esc(x.リスト || "（リスト名なし）")}<em>アポ ${x.アポ} ／ コール ${x.コール}</em></span>`;
    }).join("");
    return `<tr class="ld-row" data-id="${esc(id)}"><td>${open ? "▾" : "▸"} ${esc(r.label)}</td>${LD_FR.map((f) => cols(r[f.k], f.cls, r)).join("")}<td class="c-nur2"><b>${r.ナーチャリング化}</b></td></tr>` +
      (open ? `<tr class="ld-det"><td colspan="11">${chips || '<span class="ld-rate">この期間は、新規・過去・ナーチャリングでの架電がありません</span>'}</td></tr>` : "");
  }).join("");
  return `<div class="ld-sec">${title}</div><div class="ld-wrap"><table class="ld-t">
    <thead><tr>${th("名前", "メンバー")}${LD_FR.map((f) => th(`${f.k}:アポ`, `${f.k === "ナーチャリング" ? "ナーチャ" : f.k} アポ`, `g-${f.cls}`) + th(`${f.k}:コール`, "コール", `g-${f.cls}`) + th(`${f.k}:率`, "アポ率", `g-${f.cls}`)).join("")}${th("新規→ナーチャ", "新規→ナーチャ", "g-nur2")}</tr></thead>
    <tbody>${body}<tr class="ld-tot"><td>合計</td>${LD_FR.map((f) => `<td>${tot[f.k].アポ}${f.k === "ナーチャリング" ? `<div class="ld-nmini">新${rows.reduce((a, r) => a + ((r.ナーチャ新規 || {}).アポ || 0), 0)}・過${rows.reduce((a, r) => a + ((r.ナーチャ過去 || {}).アポ || 0), 0)}</div>` : ""}</td><td>${tot[f.k].コール}</td><td class="ld-rate">${ldRate(tot[f.k].アポ, tot[f.k].コール)}</td>`).join("")}<td>${tot.n}</td></tr></tbody></table></div>`;
}
function renderListDash(dm, dl) {
  const box = $("clDash"); if (!box) return;
  const note = `<p class="note" style="margin-top:10px">ナーチャリング＝その架電の前にジャッジ・営業フォローになっていたリード（どのリストにいても）。「新・過」は、そのリードの元（ソース）が新規リストか過去リストか。それ以外を、リスト管理のグループ名 → リスト名 で決まるソースの枠で新規・過去に分けています。アポはアポ獲得になったリードの数（同じリードは1回）、アポ率＝アポ÷コール。名前を押すと、どのリストで取ったかが出ます。見出しを押すと並べ替えます。${dl.weeks ? "　週は週ラップと同じ区切り（平日の月〜金）で、土日の架電はその前の週に入れています。" : ""}</p>`;
  let html = "";
  if (Array.isArray(dl.weeks)) {
    // 週次：上に月の合計、下に週ごと（開いた週だけ表）
    const live = dl.weeks.filter((w) => !w.future);
    const openFrom = _ldWeekOpen || (live.length ? live[live.length - 1].from : "");
    html += `<div class="ld-sec">月の合計（${Number(dl.month.slice(5))}月・${Number(dl.to.slice(8))}日まで）</div>${ldSumCards(dl.合計, null, { period: "month", key: dl.month, goals: (dl.goals || {}).month || {} })}`;
    html += dl.weeks.map((w) => {
      if (w.future) return `<div class="ld-week future"><div class="ld-wh"><b>${esc(w.label)}</b><span class="ld-rate">これから</span></div></div>`;
      const open = w.from === openFrom;
      const T = w.合計, C = w.月初から;
      const chip = (cls, label, v, c) => `<span class="ld-wchip"><i class="ld-dot ${cls}"></i>${label} <b>${v}</b><em>（月初から ${c}）</em></span>`;
      const head = `<div class="ld-wh" data-from="${esc(w.from)}"><b>${open ? "▾" : "▸"} ${esc(w.label)}</b>
        ${chip("new", "新規", ldWithNur(T).新規.アポ, ldWithNur(C).新規.アポ)}${chip("past", "過去", ldWithNur(T).過去.アポ, ldWithNur(C).過去.アポ)}${chip("nur", `ナーチャ（新${(T.ナーチャ新規 || {}).アポ || 0}・過${(T.ナーチャ過去 || {}).アポ || 0}）`, T.ナーチャリング.アポ, C.ナーチャリング.アポ)}${chip("nur2", "新規→ナーチャ", T.ナーチャリング化, C.ナーチャリング化)}</div>`;
      if (!open) return `<div class="ld-week">${head}</div>`;
      const g = ldRows(dm, w);
      return `<div class="ld-week open">${head}${ldSumCards(T, C, { period: "week", key: w.from, goals: ((dl.goals || {}).weeks || {})[w.from] || {} })}${ldTable("セールス", g.sales, { prefix: w.from + "|" })}${ldTable("インサイド", g.inside, { prefix: w.from + "|" })}${ldTable("その他", g.others, { prefix: w.from + "|" })}</div>`;
    }).join("");
  } else {
    const g = ldRows(dm, dl);
    html += ldSumCards(dl.合計, null, { period: "month", key: dl.month, goals: (dl.goals || {}).month || {} }) + ldTable("セールス", g.sales) + ldTable("インサイド", g.inside) + ldTable("その他", g.others);
  }
  box.innerHTML = html + note;
  box.querySelectorAll(".ld-gin").forEach((inp) => {
    inp.addEventListener("click", (e) => e.stopPropagation());
    inp.addEventListener("change", async () => {
      const goal = Math.max(0, Number(inp.value) || 0); const act = Number(inp.dataset.act || 0); const df = act - goal;
      const de = inp.parentElement.querySelector(".ld-gdiff"); if (de) { de.textContent = df > 0 ? `+${df}` : `${df}`; de.className = "ld-gdiff " + (df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero"); }
      try {
        const r = await fetch("/api/calls/apo-goals", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ subject: `list:${inp.dataset.subj}`, period: inp.dataset.period, periodKey: inp.dataset.key, metric: inp.dataset.subj === "ナーチャ化" ? "ナーチャ化" : "アポ", value: goal }) });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "保存できませんでした");
        const gs = dl.goals = dl.goals || { month: {}, weeks: {} };
        if (inp.dataset.period === "month") (gs.month = gs.month || {})[inp.dataset.subj] = goal; else ((gs.weeks = gs.weeks || {})[inp.dataset.key] = gs.weeks[inp.dataset.key] || {})[inp.dataset.subj] = goal;
        inp.style.borderColor = "";
      } catch (e) { inp.style.borderColor = "#e24b4a"; alert(e.message); }
    });
  });
  box.querySelectorAll(".ld-t th[data-k]").forEach((h) => h.addEventListener("click", () => {
    const k = h.dataset.k;
    _ldSort = _ldSort.key === k ? { key: k, dir: -_ldSort.dir } : { key: k, dir: k === "名前" ? 1 : -1 };
    renderListDash(dm, dl);
  }));
  box.querySelectorAll(".ld-row").forEach((tr) => tr.addEventListener("click", () => {
    const id = tr.dataset.id;
    if (_ldOpen.has(id)) _ldOpen.delete(id); else _ldOpen.add(id);
    renderListDash(dm, dl);
  }));
  box.querySelectorAll(".ld-wh[data-from]").forEach((h) => h.addEventListener("click", () => {
    const live = (dl.weeks || []).filter((w) => !w.future);
    const cur = _ldWeekOpen || (live.length ? live[live.length - 1].from : "");
    _ldWeekOpen = cur === h.dataset.from ? "__none__" : h.dataset.from;
    renderListDash(dm, dl);
  }));
}
function renderDash(d) {
  const box = $("clDash");
  const note = `<p class="note" style="margin-top:10px">${(d.period === "week")
      ? "週は平日（月〜金）で区切ります（土日は含みません）。実績は月初からの積み上げ、差分は 積み上げ実績−その週の目標。目標は各週に直接入力でき、その週の目標として保存されます。"
      : "目標はここで直接（月次）変更できます（その月の目標として保存されます）。グループ・セールス・インサイドも手動で設定でき、実績はメンバーの合計です。差分は 実績−目標。カードをクリックすると内訳（日次）が出ます。"}${dashMetric === "jisshi" ? "　実施：アポ獲得者ごとに、商談が行われた数を商談日で数えます（アポの目標とは別に、実施の目標を入れられます）。インサイドは実施では出しません（グループ（全体）はインサイドが取ったアポの実施も含みます）。" : ""}</p>`;
  const assign = "";   // 「未照合の商談に獲得者を割り当てる」は廃止（手入力は商談履歴・照合は自動）

  if (d.period === "week" && Array.isArray(d.weeks)) {
    // 週ごとに グループ/セールス/インサイド のカードを並べる
    box.innerHTML = d.weeks.map((w) =>
      `<div class="kc-week-sec"><div class="kc-dsub kc-week-h">${esc(w.label)}</div>` +
      `<div class="kc-dgrid kc-dteams">${(w.teams || []).filter((c) => !(dashMetric === "jisshi" && c.key === "inside")).map((c) => dashCard(c, true)).join("")}</div></div>`
    ).join("") + note + assign;
  } else {
    // 実施で見るときは、インサイド（チームのカード・メンバーのカード）は出さない
    const noInside = dashMetric === "jisshi";
    const teams = (d.teams || []).filter((c) => !(noInside && c.key === "inside")).map((c) => dashCard(c, true)).join("");
    const sales = (d.sales || []).map((c) => dashCard(c, false)).join("");
    const inside = noInside ? "" : (d.inside || []).map((c) => dashCard(c, false)).join("");
    // アワードは、月次・アポで見ているときだけ（グループ・セールスの2段の右に置く）
    const showAwards = !noInside && d.period !== "week" && (d.inside || []).length > 0;
    box.innerHTML =
      `<div class="kc-dtop"><div class="kc-dtop-l">` +
      `<div class="kc-dgrid kc-dteams">${teams}</div>` +
      (sales ? `<div class="kc-dsub">セールス</div><div class="kc-dgrid">${sales}</div>` : "") +
      `</div>${showAwards ? `<div class="kc-awards" id="dashAwards">${kcAwardsHtml(d.inside, _awardsCache[dashWeekMonth])}</div>` : ""}</div>` +
      (inside ? `<div class="kc-dsub">インサイド</div><div class="kc-dgrid">${inside}</div>` : "") +
      note + assign;
    if (showAwards) {
      _awInside = d.inside || [];
      const awBox = $("dashAwards");
      if (awBox) {
        awBox.addEventListener("click", (e) => { const c = e.target.closest(".kc-aw[data-aw]"); if (c) openAwardBig(Number(c.dataset.aw)); });
        awBox.addEventListener("keydown", (e) => { const c = e.target.closest(".kc-aw[data-aw]"); if (c && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openAwardBig(Number(c.dataset.aw)); } });
      }
      loadAwards(d.inside);
    }
    // ナーチャリング件数は、読めたらカードに出す（まだ読んでいなければ読んでから描き直す）
    if (!_nurtureByName) loadNurture(() => renderDash(d));
  }
  // 目標の直接編集。入力欄クリックはカードの内訳を開かないように。
  box.querySelectorAll(".kc-dgoal").forEach((inp) => {
    inp.addEventListener("click", (e) => e.stopPropagation());
    inp.addEventListener("change", async (e) => {
      e.stopPropagation();
      const subject = inp.dataset.subj;
      const card = inp.closest(".kc-dcard");
      const pkey = (card && card.dataset.periodkey) || d.periodKey;
      const goal = Number(inp.value) || 0;
      // そのカードの差分をその場で更新（差分＝実績−目標）。積み上げの実績はカードの表示値を使う。
      const actual = Number((card.querySelector(".kc-dcol:nth-child(2) .kc-d-act") || {}).textContent || 0);
      const de = card.querySelector(".kc-d-diff");
      if (de) { const df = actual - goal; de.textContent = df > 0 ? `+${df}` : `${df}`; de.className = "kc-d-diff " + (df > 0 ? "kc-d-plus" : df < 0 ? "kc-d-minus" : "kc-d-zero"); }
      // クオーターの始まりからの累計も、その場で足し直す
      const cum = card.querySelector(".kc-cum");
      if (cum) {
        const cg = Number(cum.dataset.goalOther || 0) + goal, ca = Number(cum.dataset.act || 0), cd = ca - cg;
        const g1 = cum.querySelector(".kc-cum-goal"), d1 = cum.querySelector(".kc-cum-diff");
        if (g1) g1.textContent = cg;
        if (d1) { d1.textContent = cd > 0 ? `+${cd}` : `${cd}`; d1.className = "kc-cum-diff " + (cd > 0 ? "kc-d-plus" : cd < 0 ? "kc-d-minus" : "kc-d-zero"); }
      }
      try {
        await fetch("/api/calls/apo-goals", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ subject, period: d.period || dashPeriod, periodKey: pkey, metric: dashMetric === "jisshi" ? "実施" : "アポ", value: goal }),
        });
        if (typeof _statsGoals === "object") for (const k in _statsGoals) delete _statsGoals[k];
      } catch (err) { inp.style.borderColor = "#e24b4a"; }
    });
  });
  box.querySelectorAll(".kc-dcard").forEach((card) => card.addEventListener("click", () =>
    openDashDetail(card.dataset.subj, card.dataset.label)));
  // インセンティブ部分を押したら、その人の実施済み商談を一覧で出す（カードの内訳は開かない）
  box.querySelectorAll(".kc-inc").forEach((el) => el.addEventListener("click", (e) => {
    e.stopPropagation();
    const card = el.closest(".kc-dcard");
    openIncentiveMeetings(card.dataset.label);
  }));
  const asgBtn = $("dashAssign");
  if (asgBtn) asgBtn.addEventListener("click", openAssignSetter);
}

// 未照合の商談に、獲得者を手で割り当てる（管理者のみ）
async function openAssignSetter() {
  const d = _dashData || {};
  const names = [...new Set([...(d.inside || []), ...(d.sales || [])].map((p) => p.label).filter(Boolean))];
  const m = openModal("未照合の商談に獲得者を割り当てる", '<div id="asgBody"><div class="note">読み込んでいます…</div></div>', { wide: true });
  try {
    const r = await (await fetch("/api/calls/unmatched-meetings")).json();
    const body = m.el.querySelector("#asgBody");
    if (!body) return;
    if (r.error) throw new Error(r.error);
    const list = r.meetings || [];
    body.innerHTML =
      `<div class="note">対象期間：${esc(r.from)}〜${esc(r.to)}　未照合 <b>${r.count}</b>件。獲得者を選ぶとその場で保存され、インセンティブに数えられます。</div>` +
      (list.length
        ? `<div class="kc-inc-list">${list.map((x) => `
             <div class="asg-row" data-bot="${esc(x.botId)}">
               <div class="asg-info"><span class="kc-inc-d">${esc(x.date)}</span> <b>${esc(x.company || x.title)}</b>
                 <div class="kc-inc-t">${esc(x.title)}${x.owner ? `　担当 ${esc(x.owner)}` : ""}</div></div>
               <select class="asg-sel"><option value="">— 獲得者を選ぶ —</option>${names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</select>
               <span class="asg-st rev-status"></span>
             </div>`).join("")}</div>
           <div class="modal-actions" style="margin-top:10px"><button type="button" class="btn" id="asgClose">閉じて反映</button></div>`
        : '<div class="note" style="margin-top:8px">未照合の商談はありません。</div>');
    body.querySelectorAll(".asg-sel").forEach((sel) => sel.addEventListener("change", async () => {
      const row = sel.closest(".asg-row");
      const st = row.querySelector(".asg-st");
      const name = sel.value;
      st.textContent = "保存中…";
      try {
        const rr = await fetch("/api/calls/set-apo-setter", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ botId: row.dataset.bot, name }),
        });
        const dd = await rr.json();
        if (!rr.ok) throw new Error(dd.error || "保存できませんでした");
        st.textContent = name ? "保存しました" : "未設定に戻しました";
      } catch (e) { st.textContent = "失敗：" + e.message; }
    }));
    const cl = m.el.querySelector("#asgClose");
    if (cl) cl.addEventListener("click", () => { m.close(); loadDash(); });
  } catch (e) {
    const body = m.el.querySelector("#asgBody");
    if (body) body.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// インセンティブの実施済み商談を一覧で表示する
async function openIncentiveMeetings(label) {
  const m = openModal(`${label} ・ 実施済みの商談`, '<div id="incBody"><div class="note">読み込んでいます…</div></div>', { wide: true });
  try {
    const d = await (await fetch(`/api/calls/incentive-meetings?name=${encodeURIComponent(label)}`)).json();
    const body = m.el.querySelector("#incBody");
    if (!body) return;
    if (d.error) throw new Error(d.error);
    const list = d.meetings || [];
    body.innerHTML =
      `<div class="note">対象期間：${esc(d.from)} 〜 ${esc(d.to)}　実施 <b>${d.count}</b>件（× ¥1,000 ＝ ¥${(d.count * 1000).toLocaleString()}）</div>` +
      (list.length
        ? `<div class="kc-inc-list">${list.map((x) => `
             <div class="kc-inc-row">
               <span class="kc-inc-d">${esc(x.date)}</span>
               <span class="kc-inc-co">${esc(x.company || x.title)}</span>
               <span class="kc-inc-t">${esc(x.title)}${x.owner ? `　担当 ${esc(x.owner)}` : ""}</span>
             </div>`).join("")}</div>`
        : '<div class="note" style="margin-top:8px">まだ実施済みの商談がありません。</div>');
  } catch (e) {
    const body = m.el.querySelector("#incBody");
    if (body) body.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}
async function openDashDetail(subject, label) {
  const isTeam = subject === "group" || subject === "sales" || subject === "inside";
  const inner =
    `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap">
       <div class="kc-period-tabs" id="ddPeriod">
         <button type="button" class="kc-ptab active" data-dp="day">日次</button>
         <button type="button" class="kc-ptab" data-dp="week">週次</button>
         <button type="button" class="kc-ptab" data-dp="month">月次</button>
       </div>
       <div style="display:flex;align-items:center;gap:6px;margin-left:auto">
         <button type="button" class="btn ghost" id="ddPrev" title="前の期間を見る">←</button>
         <span class="note" id="ddRange"></span>
         <button type="button" class="btn ghost" id="ddNext" title="次の期間を見る">→</button>
       </div>
     </div><div id="ddBody"><div class="note">読み込んでいます…</div></div>`;
  const m = openModal(`${label} ・ 内訳`, inner, { wide: true });
  let p = "day";   // 最初は日次
  let anchor = ""; // 基準日（空＝今日）。矢印で過去へ動かす
  // ダッシュボードで過去の月を見ているときは、その月の最終週から開く
  {
    const nj = new Date(Date.now() + 9 * 3600000);
    const cur = `${nj.getUTCFullYear()}-${String(nj.getUTCMonth() + 1).padStart(2, "0")}`;
    if (dashWeekMonth && dashWeekMonth < cur) {
      const [yy, mm] = dashWeekMonth.split("-").map(Number);
      const ld = new Date(Date.UTC(yy, mm, 0));
      anchor = `${ld.getUTCFullYear()}-${String(ld.getUTCMonth() + 1).padStart(2, "0")}-${String(ld.getUTCDate()).padStart(2, "0")}`;
    }
  }
  const ymdOf = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  const shiftAnchor = (dir) => {
    // 期間の見えている本数ぶん、まとめて前後に動かす
    const base = anchor ? new Date(anchor + "T00:00:00Z") : new Date(Date.now() + 9 * 3600000);
    const days = p === "day" ? 7 : p === "week" ? 8 * 7 : 0;
    let d;
    if (p === "month") d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + dir * 6, base.getUTCDate()));
    else d = new Date(base.getTime() + dir * days * 86400000);
    const today = new Date(Date.now() + 9 * 3600000);
    if (d.getTime() >= today.getTime()) { anchor = ""; }   // 今日以降には進めない（＝今に戻る）
    else anchor = ymdOf(d);
  };
  const SALES_NAMES = ["田中欽也"], EXCLUDE_NAMES = ["中澤", "浦林", "森田", "笹原", "迫間"];
  const nameHas = (n, ts) => ts.some((t) => String(n || "").includes(t));
  const load = async () => {
    const body = m.el.querySelector("#ddBody");
    body.innerHTML = `<div class="note">読み込んでいます…</div>`;
    try {
      const d = await (await fetch(`/api/calls/stats-grid?period=${encodeURIComponent(p)}${anchor ? "&anchor=" + encodeURIComponent(anchor) : ""}`)).json();
      if (d.error) throw new Error(d.error);
      const cols = d.区切り || [];
      const members = d.members || [];
      // 対象の実績（バケットごとのコール/接触/アポ）
      let vals = null;
      if (isTeam) { vals = (d.totals || {})[subject]; }
      else { const mm = members.find((x) => String(x.email || x.誰).toLowerCase() === subject); vals = mm && mm.値; }
      const memberEmails = [subject];   // 目標は本人／チーム自身の目標（subject）で見る
      // 目標は「その期間・そのキー」で取る（配分・合計はしない）
      let subjGoals = {};
      if (cols.length) {
        try {
          const keys = cols.map((c) => c.key).join(",");
          const g = await (await fetch(`/api/calls/apo-goals-cells?period=${encodeURIComponent(p)}&keys=${encodeURIComponent(keys)}`)).json();
          subjGoals = (g.goals && g.goals[subject]) || {};
        } catch {}
      }
      const rangeEl = m.el.querySelector("#ddRange");
      if (rangeEl && cols.length) rangeEl.textContent = `${cols[0].from} 〜 ${cols[cols.length - 1].to}${anchor ? "" : "（いま）"}`;
      const nextBtn = m.el.querySelector("#ddNext");
      if (nextBtn) nextBtn.disabled = !anchor;   // いまを表示中は先に進めない
      body.innerHTML = vals
        ? ddTable(cols, vals, d.今, subject, isTeam, subjGoals, p)
        : `<div class="note">この対象のデータがありません。</div>`;
      bindGoalInputs(body, subject, load);
    } catch (e) { body.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
  };
  m.el.querySelectorAll("#ddPeriod .kc-ptab").forEach((b) => b.addEventListener("click", () => {
    p = b.dataset.dp; anchor = "";   // 期間を変えたら「いま」に戻す
    m.el.querySelectorAll("#ddPeriod .kc-ptab").forEach((x) => x.classList.toggle("active", x === b)); load();
  }));
  const prevB = m.el.querySelector("#ddPrev"), nextB = m.el.querySelector("#ddNext");
  if (prevB) prevB.addEventListener("click", () => { shiftAnchor(-1); load(); });
  if (nextB) nextB.addEventListener("click", () => { shiftAnchor(+1); load(); });
  load();
}
function ddTable(cols, vals, now, subject, isTeam, subjGoals, period) {
  const V = vals.map((v) => ({ コール: v.コール || 0, 接触: v.接触 || 0, アポ: (v.アポ内 || 0) + (v.アポ外 || 0), ナーチャ: v.ナーチャ || 0 }));
  const nowCls = (c) => (c.key === now ? " kc-g-now" : "");
  const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + "%" : "—");
  const editable = !isTeam && iAmRedistributor;   // 個人は各期間で編集可。チームはダッシュボードで。
  const g1 = (c, metric) => Number((subjGoals[c.key] || {})[metric] || 0);
  const G = cols.map((c) => ({ コール: g1(c, "コール"), 接触: g1(c, "接触"), アポ: g1(c, "アポ") }));
  const h1 = `<tr><th class="kc-g-name" rowspan="2">　</th>${cols.map((c) => `<th class="kc-g-h${nowCls(c)}" colspan="2">${esc(c["名前"])}${c["曜日"] ? `<span class="kc-g-w">${esc(c["曜日"])}</span>` : ""}</th>`).join("")}</tr>`;
  const h2 = `<tr>${cols.map((c) => `<th class="kc-g-h kc-g-sub${nowCls(c)}">目標</th><th class="kc-g-h kc-g-sub${nowCls(c)}">実績</th>`).join("")}</tr>`;
  const cntRow = (lb, k) => `<tr><td class="kc-g-name">${lb}</td>${cols.map((c, i) => {
    const g = G[i][k];
    const goalCell = editable
      ? `<td class="kc-g-n${nowCls(c)}"><input type="number" class="kc-goal kc-goal-cell" data-subj="${esc(subject)}" data-period="${esc(period)}" data-date="${esc(c.key)}" data-metric="${lb}" value="${g}" min="0"/></td>`
      : `<td class="kc-g-n${nowCls(c)}">${g}</td>`;
    return goalCell + `<td class="kc-g-n${nowCls(c)}">${V[i][k]}</td>`;
  }).join("")}</tr>`;
  // ナーチャリングの行（目標は付けない）
  const nurRow = () => `<tr><td class="kc-g-name">ナーチャリング</td>${cols.map((c, i) =>
    `<td class="kc-g-n${nowCls(c)}">—</td><td class="kc-g-n${nowCls(c)}">${V[i].ナーチャ}</td>`).join("")}</tr>`;
  const rateRow = (lb, an, bn) => `<tr class="kc-g-rate"><td class="kc-g-name">${lb}</td>${cols.map((c, i) => {
    const gr = pct(G[i][an], G[i][bn]);
    const ar = pct(V[i][an], V[i][bn]);
    return `<td class="kc-g-n${nowCls(c)}">${gr}</td><td class="kc-g-n${nowCls(c)}">${ar}</td>`;
  }).join("")}</tr>`;
  const table = `<table class="sh-table kc-grid kc-grid-gr">${h1}${h2}
    ${cntRow("コール", "コール")}${cntRow("接触", "接触")}${cntRow("アポ", "アポ")}${nurRow()}
    ${rateRow("コール→接触率", "接触", "コール")}${rateRow("接触→アポ率", "アポ", "接触")}${rateRow("コール→アポ率", "アポ", "コール")}</table>`;
  return `<div class="kc-tablewrap">${table}</div>` +
    (isTeam ? `<p class="note" style="margin-top:6px">実績はメンバーの合計です。目標はダッシュボードで設定します。</p>` : "");
}
// 目標入力欄（日次）の保存を配線（項目つき・入力ごとに再読み込みしない）
function bindGoalInputs(scope, subject, reload) {
  scope.querySelectorAll(".kc-goal-cell").forEach((inp) => {
    inp.addEventListener("change", async () => {
      try {
        await fetch("/api/calls/apo-goals", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ subject: inp.dataset.subj, period: inp.dataset.period, periodKey: inp.dataset.date, metric: inp.dataset.metric || "アポ", value: Number(inp.value) || 0 }),
        });
        if (typeof _statsGoals === "object") for (const k in _statsGoals) delete _statsGoals[k];
        if (typeof loadDash === "function") loadDash();
      } catch (e) { inp.style.borderColor = "#e24b4a"; }
    });
  });
}

// ───────── 実績（日・週・月） ─────────
let statsPeriod = "day";
let statsScope = "all";   // all=全体（グループ/セールス/インサイド）, each=個別（案A：セールス/インサイドの大カード）
const _statsCache = {};   // period -> data（切替を速くするためキャッシュ）
const _statsGoals = {};   // period -> { subject: { date: goal } }（日次目標）

// データ取得（ネットワーク）。キャッシュがあれば使い、無ければ取りに行く。
async function fetchStats(force) {
  if (!force && _statsCache[statsPeriod]) return _statsCache[statsPeriod];
  const d = await (await fetch(`/api/calls/stats-grid?period=${encodeURIComponent(statsPeriod)}`)).json();
  if (d.error) throw new Error(d.error);
  _statsCache[statsPeriod] = d;
  return d;
}

// ───────── 実績の上のグラフ（2026-11-29 田中さん「タブを切り替えなくても、グラフで今の架電状況・実績が見えるように」）─────────
//   各メンバーは コール・接触・アポ の棒3本と、その隣に コール→接触率・接触→アポ率・コール→アポ率。今日／今週／今月を切り替えられる
//   数字は下の実績の表と同じ集計（stats-grid）から出すので、表とグラフは合う
let _sgSpan = "range", _sgCache = {};
let _sgFrom = "", _sgTo = "";   // 日付で選ぶ期間。何も選んでいなければ今日〜今日
const _sgToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
async function loadStGraph(force) {
  const box = $("stGraph"); if (!box) return;
  if (!box.innerHTML) box.innerHTML = `<div class="note">グラフを読み込んでいます…</div>`;
  try {
    if (!_sgFrom) _sgFrom = _sgToday(); if (!_sgTo) _sgTo = _sgFrom;
    const ck = _sgSpan === "range" ? `r:${_sgFrom}:${_sgTo}` : _sgSpan;
    if (force || !_sgCache[ck]) { const d = await (await fetch(_sgSpan === "range" ? `/api/calls/stats-grid?from=${_sgFrom}&to=${_sgTo}` : `/api/calls/stats-grid?period=${_sgSpan}`)).json(); if (d.error) throw new Error(d.error); _sgCache[ck] = d; }
    if (!_nmShift || _nmShiftDay !== nmTodayStr()) nmLoadShift().then(() => renderStGraph()).catch(() => {});
    renderStGraph();
  } catch (e) { box.innerHTML = `<div class="note">グラフを読み込めませんでした：${esc(e.message)}。「読み込み直す」を押してください。</div>`; }
}
function renderStGraph() {
  const box = $("stGraph"); const d = _sgCache[_sgSpan === "range" ? `r:${_sgFrom}:${_sgTo}` : _sgSpan]; if (!box || !d) return;
  const cols = d["区切り"] || []; const now = d["今"] || ""; let ix = cols.findIndex((c) => c.key === now); if (ix < 0) ix = cols.length - 1;
  const V = (v) => { const x = (v || [])[ix] || {}; return { c: Number(x.コール || 0), t: Number(x.接触 || 0), a: Number(x.アポ内 || 0) + Number(x.アポ外 || 0) }; };
  const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + "%" : "—");
  const tot = V(((d.totals || {}).group) || []);
  const isToday = _sgSpan === "range" && _sgFrom === _sgToday() && _sgTo === _sgFrom;
  const lb = _sgSpan === "range" ? (isToday ? "今日" : "期間") : { day: "今日", week: "今週", month: "今月" }[_sgSpan];
  const kpi = [["コール", tot.c], ["接触", tot.t], ["アポ", tot.a], ["コール→接触率", pct(tot.t, tot.c)], ["接触→アポ率", pct(tot.a, tot.t)], ["コール→アポ率", pct(tot.a, tot.c)]]
    .map(([l, v]) => `<div class="sg-k"><div class="l">${l}</div><div class="v">${typeof v === "number" ? v.toLocaleString() : v}</div></div>`).join("");
  const mems = (d.members || []);
  const find = (sn) => mems.find((m) => String(m.誰 || "").replace(/[\s　]/g, "").startsWith(sn));
  const rows = (names) => names.map((sn) => { const m = find(sn); return m ? { sn, m, v: V(m.値) } : null; }).filter(Boolean);
  const S = rows(NM_SALES), I = rows(NM_INSIDE);
  const all = [...S, ...I]; const mx = { c: Math.max(1, ...all.map((r) => r.v.c)), t: Math.max(1, ...all.map((r) => r.v.t)), a: Math.max(1, ...all.map((r) => r.v.a)) };
  //   メンバーは1つの表に並べ、コール・接触・アポは横の棒で出す（2026-11-29 田中さん「縦ではなく横で、同じ表の中のグラフで」）
  const hb = (n, max, col) => `<div class="sg-hb"><i style="width:${Math.max(n ? 2 : 0, Math.round(n / max * 100))}%;background:${col}"></i><span>${n.toLocaleString()}</span></div>`;
  const row = (r, isIn) => { const v = r.v; const em = String(r.m.email || "").toLowerCase();
    const sh = isIn && em ? nmShiftOf(em) : undefined; const off = isIn && isToday && sh === null;
    return `<tr class="${off ? "off" : ""}"><td class="sg-tn">${esc(r.m.誰 || r.sn)}${isIn && em ? nmShiftBadge(em) : ""}</td><td>${hb(v.c, mx.c, "#5DCAA5")}</td><td>${hb(v.t, mx.t, "#1d9e75")}</td><td>${hb(v.a, mx.a, "#0d5b47")}</td><td class="sg-tr">${pct(v.t, v.c)}</td><td class="sg-tr">${pct(v.a, v.t)}</td><td class="sg-tr">${pct(v.a, v.c)}</td></tr>`; };
  const ord = I.slice().sort((a, b) => { const rk = (r) => { const sh = nmShiftOf(String(r.m.email || "").toLowerCase()); if (!sh) return 9; const n = new Date(Date.now() + 9 * 3600000); const m0 = n.getUTCHours() * 60 + n.getUTCMinutes(); return sh.start == null ? 1 : m0 < sh.start ? 1 : m0 <= sh.end ? 0 : 2; }; return rk(a) - rk(b) || b.v.c - a.v.c; });
  const colName = (cols[ix] || {})["名前"] || "";
  const grpRow = (t) => `<tr class="sg-tg"><td colspan="7">${t}</td></tr>`;
  box.innerHTML = `<div class="sg-head"><span class="sg-title">${lb}の架電状況</span><span class="note" style="margin:0">${esc(colName)}</span><span class="sg-dates"><input type="date" id="sgFrom" value="${_sgFrom}"> 〜 <input type="date" id="sgTo" value="${_sgTo}"></span><span class="sg-seg">${[["today", "今日"], ["week", "今週"], ["month", "今月"]].map(([k, t]) => `<button type="button" data-sg="${k}" class="${(k === "today" && isToday) || k === _sgSpan ? "on" : ""}">${t}</button>`).join("")}</span></div>`
    + `<div class="sg-kpi">${kpi}</div>`
    + `<div class="sg-tw"><table class="sg-t"><thead><tr><th></th><th>コール</th><th>接触</th><th>アポ</th><th class="sg-tr">コール→接触率</th><th class="sg-tr">接触→アポ率</th><th class="sg-tr">コール→アポ率</th></tr></thead><tbody>`
    + (S.length ? grpRow("セールス") + S.map((r) => row(r, false)).join("") : "")
    + (I.length ? grpRow("インサイド") + (isToday ? ord : I).map((r) => row(r, true)).join("") : "")
    + `</tbody></table></div>`;
  //   日付を選ぶとその期間（その日〜その日が基本）。今日・今週・今月は日付を入れ直すための近道
  box.querySelectorAll("[data-sg]").forEach((b) => b.addEventListener("click", () => {
    const t = _sgToday(), k = b.dataset.sg; _sgSpan = "range";
    if (k === "today") { _sgFrom = _sgTo = t; }
    else if (k === "week") { const d = new Date(t + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); _sgFrom = d.toISOString().slice(0, 10); _sgTo = t; }
    else { _sgFrom = t.slice(0, 8) + "01"; _sgTo = t; }
    loadStGraph();
  }));
  const fi = $("sgFrom"), ti = $("sgTo");
  if (fi) fi.addEventListener("change", () => { if (!fi.value) return; _sgSpan = "range"; _sgFrom = fi.value; if (!_sgTo || _sgTo < _sgFrom || ti.value === "") _sgTo = _sgFrom; loadStGraph(); });
  if (ti) ti.addEventListener("change", () => { if (!ti.value) return; _sgSpan = "range"; _sgTo = ti.value; if (_sgTo < _sgFrom) _sgFrom = _sgTo; loadStGraph(); });
}
async function loadStats(force) {
  const box = $("clStats");
  if (!box) return;
  if (statsTop === "jisseki") loadStGraph(force);
  if (statsPeriod === "analysis") return loadAnalysis();
  if (statsPeriod === "list") return loadListStats();
  if (statsPeriod === "source") return loadSourceStats();
  if (statsPeriod === "frames") return loadFrameStats();
  try {
    if (force || !_statsCache[statsPeriod]) box.innerHTML = `<div class="note">読み込んでいます…</div>`;
    const d = await fetchStats(force);
    // 目標を「その期間・そのキー」で取得（配分・合計はしない）
    try {
      const cols = d["区切り"] || [];
      if (cols.length && (force || !_statsGoals[statsPeriod])) {
        const keys = cols.map((c) => c.key).join(",");
        const g = await (await fetch(`/api/calls/apo-goals-cells?period=${encodeURIComponent(statsPeriod)}&keys=${encodeURIComponent(keys)}`)).json();
        _statsGoals[statsPeriod] = g.goals || {};
      }
    } catch {}
    renderStats(d);
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// 描画（ネットワークなし＝全体/個別の切替はここだけで即反映）
function renderStats(d) {
  const box = $("clStats");
  if (!box) return;
  const 区切り = d["区切り"] || [];
  const members = d.members || [];
  const totals = d.totals || { group: [], sales: [], inside: [] };
  const 今 = d["今"] || "";
  const goals = _statsGoals[statsPeriod] || {};   // 日次目標 { subject: { date: goal } }

  const rg = $("stRange");
  if (rg) rg.textContent = 区切り.length ? `${区切り[0]["名前"]} 〜 ${区切り[区切り.length - 1]["名前"]}` : "";

  const chev = '<svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M6 8l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // モーダルと同じ内容（日付ごとに 目標|実績、行はコール/接触/アポ/3率）を、各対象で描く。
  const SALES_NAMES = ["田中欽也"], EXCLUDE_NAMES = ["中澤", "浦林", "森田", "笹原", "迫間"];
  const nameHas = (n, ts) => ts.some((t) => String(n || "").includes(t));
  const withRole = members.filter((m) => !nameHas(m.誰, EXCLUDE_NAMES))
    .map((m) => ({ email: String(m.email || m.誰).toLowerCase(), role: nameHas(m.誰, SALES_NAMES) ? "sales" : m.role, 誰: m.誰, 値: m.値 }));
  const teamEmails = (team) => team === "group" ? withRole.map((x) => x.email) : withRole.filter((x) => x.role === team).map((x) => x.email);
  const block = (title, vals, subject, isTeam, collapsed) =>
    `<div class="kc-g-block${isTeam ? " kc-g-team" : " kc-mem"}${collapsed ? " kc-g-collapsed" : ""}">
      <button type="button" class="kc-g-title" aria-expanded="${collapsed ? "false" : "true"}">
        <span class="kc-g-chev">${chev}</span><span class="kc-g-tname">${esc(title)}</span>
      </button>
      <div class="kc-g-body">${ddTable(区切り, vals || [], 今, subject, isTeam, goals[subject] || {}, statsPeriod)}</div>
    </div>`;

  if (statsScope === "all") {
    box.innerHTML =
      block("グループ全体", totals.group, "group", true) +
      block("セールス全体", totals.sales, "sales", true) +
      block("インサイド全体", totals.inside, "inside", true) +
      (d.sfError ? `<div class="note">${esc(d.sfError)}</div>` : "");
  } else {
    const has = (x) => (x["値"] || []).some((v) => v.コール || v.接触 || v.アポ内 || v.アポ外);
    const sales = withRole.filter((x) => x.role === "sales");
    const inside = withRole.filter((x) => x.role === "inside");
    const 大カード = (title, arr, 合計値, teamKey) => {
      if (!arr.length) return "";
      const ある = arr.filter(has), ない = arr.filter((x) => !has(x));
      const inner = block("＜チーム合計＞", 合計値, teamKey, true) +
        ある.map((x) => block(x["誰"], x["値"], x.email, false, true)).join("");
      return `<div class="kc-bigcard">
        <div class="kc-bigcard-h">${esc(title)}<span class="kc-bigcard-c">${arr.length}名</span></div>
        <div class="kc-bigcard-body">${inner}</div>
        ${ない.length ? `<div class="note">この期間に記録がない人：${ない.map((x) => esc(x["誰"])).join("、")}</div>` : ""}
      </div>`;
    };
    box.innerHTML =
      `<div class="kc-bigwrap">` +
        大カード("セールス", sales, totals.sales, "sales") +
        大カード("インサイド", inside, totals.inside, "inside") +
      `</div>` +
      (d.sfError ? `<div class="note">${esc(d.sfError)}</div>` : "");
  }
  // 目標入力（個人・日次）の保存
  box.querySelectorAll(".kc-g-body").forEach((bd) => {
    const inp0 = bd.querySelector(".kc-goal-cell");
    if (inp0) bindGoalInputs(bd, inp0.dataset.subj, () => loadStats(true));
  });
}

// ───────── プロセス（クローザー×月／全体×週） ─────────
let processMonth = "";
let processGrain = "month";   // month=クローザー別・月ごと / week=全体・週ごと
async function loadProcess() {
  const box = $("clStats");
  if (!box) return;
  box.innerHTML = `<div class="note">読み込んでいます…</div>`;
  try {
    const params = new URLSearchParams({ grain: processGrain });
    if (processMonth) params.set("month", processMonth);
    const d = await (await fetch("/api/calls/process?" + params.toString())).json();
    if (d.error) throw new Error(d.error);
    if (d.month) processMonth = d.month;
    const rg = $("stRange");
    const toggle = `<div class="kc-period-tabs" style="margin:0 0 10px;">
        <button type="button" class="kc-ptab ${processGrain === "month" ? "active" : ""}" data-pg="month">月ごと（クローザー別）</button>
        <button type="button" class="kc-ptab ${processGrain === "week" ? "active" : ""}" data-pg="week">週ごと（全体）</button>
      </div>`;
    const monthPicker = `<label>月：<input type="month" id="procMonth" value="${esc(d.month || "")}" /></label>`;

    if (d.grain === "week") {
      if (rg) rg.textContent = d.from && d.to ? `${d.from} 〜 ${d.to}（商談日）` : "";
      const rows = (d.items || []).map((w) =>
        `<tr class="proc-week" data-from="${esc(w.from)}" data-to="${esc(w.to)}" style="cursor:pointer">` +
        `<td class="kc-g-name"><span class="proc-caret">▸</span> ${esc(w["名前"])}<div class="ww">${esc(w.from)}〜${esc(w.to)}</div></td>` +
        `<td class="kc-g-n">${w["設定数"]}</td><td class="kc-g-n">${w["実施数"]}</td><td class="kc-g-n">${esc(w["実施率"])}</td></tr>`).join("");
      box.innerHTML = `<div class="kc-proc">${toggle}
        <div class="kc-proc-head">${monthPicker}<span class="note">その月の各週の全体合計（インサイド獲得も含む・商談日ベース）。週の行を押すと日ごとに開きます。範囲：${esc(d.from)}〜${esc(d.to)}</span></div>
        <table class="sh-table kc-grid" id="procWeekTable">
          <tr><th class="kc-g-name">週</th><th class="kc-g-h">設定数</th><th class="kc-g-h">実施数</th><th class="kc-g-h">実施率</th></tr>
          ${rows || `<tr><td class="kc-g-name" colspan="4">データがありません。</td></tr>`}
          <tr class="kc-g-team"><td class="kc-g-name">合計</td><td class="kc-g-n">${d["合計"]["設定数"]}</td><td class="kc-g-n">${d["合計"]["実施数"]}</td><td class="kc-g-n">${esc(d["合計"]["実施率"])}</td></tr>
        </table></div>`;
      // 週の行クリックで日ごとを開閉
      box.querySelectorAll(".proc-week").forEach((tr) => tr.addEventListener("click", async () => {
        const open = tr.getAttribute("data-open") === "1";
        // すでに開いていたら閉じる（差し込んだ日行を消す）
        let nx = tr.nextElementSibling;
        while (nx && nx.classList.contains("proc-day")) { const rm = nx; nx = nx.nextElementSibling; rm.remove(); }
        const caret = tr.querySelector(".proc-caret");
        if (open) { tr.setAttribute("data-open", "0"); if (caret) caret.textContent = "▸"; return; }
        tr.setAttribute("data-open", "1"); if (caret) caret.textContent = "▾";
        try {
          const dd = await (await fetch(`/api/calls/process?grain=day&from=${encodeURIComponent(tr.dataset.from)}&to=${encodeURIComponent(tr.dataset.to)}`)).json();
          const frag = (dd.items || []).map((x) =>
            `<tr class="proc-day"><td class="kc-g-name" style="padding-left:22px;color:#5b7a6d">${esc(x["名前"])}（${esc(x["曜日"])}）</td><td class="kc-g-n">${x["設定数"]}</td><td class="kc-g-n">${x["実施数"]}</td><td class="kc-g-n">${esc(x["実施率"])}</td></tr>`).join("");
          tr.insertAdjacentHTML("afterend", frag);
        } catch (e) { tr.insertAdjacentHTML("afterend", `<tr class="proc-day"><td colspan="4" class="kc-g-name">読み込めませんでした</td></tr>`); }
      }));
    } else {
      if (rg) rg.textContent = d.from && d.to ? `${d.from} 〜 ${d.to}（商談日）` : "";
      const rows = (d.items || []).map((x) =>
        `<tr><td class="kc-g-name">${esc(x["誰"])}</td><td class="kc-g-n">${x["設定数"]}</td><td class="kc-g-n">${x["実施数"]}</td><td class="kc-g-n">${esc(x["実施率"])}</td></tr>`).join("");
      box.innerHTML = `<div class="kc-proc">${toggle}
        <div class="kc-proc-head">${monthPicker}
          <span class="note">商談予定（【初回】【新/ヒ】・メルマガ含む）の「設定数」と、記録のある商談の「実施数」。クローザー別＋その他（インサイド・未定）。範囲：${esc(d.from)}〜${esc(d.to)}</span>
        </div>
        <table class="sh-table kc-grid">
          <tr><th class="kc-g-name">クローザー</th><th class="kc-g-h">設定数</th><th class="kc-g-h">実施数</th><th class="kc-g-h">実施率</th></tr>
          ${rows || `<tr><td class="kc-g-name" colspan="4">この月のデータはありません。</td></tr>`}
          <tr class="kc-g-team"><td class="kc-g-name">合計</td><td class="kc-g-n">${d["合計"]["設定数"]}</td><td class="kc-g-n">${d["合計"]["実施数"]}</td><td class="kc-g-n">${esc(d["合計"]["実施率"])}</td></tr>
        </table></div>`;
    }
    const mEl = $("procMonth");
    if (mEl) mEl.addEventListener("change", () => { processMonth = mEl.value; loadProcess(); });
    box.querySelectorAll("[data-pg]").forEach((b) => b.addEventListener("click", () => { processGrain = b.dataset.pg; loadProcess(); }));
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// ───────── 設定・管理（アポ基準＋プロセスシート管理） ─────────
async function loadAdmin() {
  const box = $("clStats");
  if (!box) return;
  box.innerHTML = `<div class="note">読み込んでいます…</div>`;
  try {
    const [aw, ps] = await Promise.all([
      (await fetch("/api/calls/apo-window")).json().catch(() => ({})),
      (await fetch("/api/process-sheet")).json().catch(() => ({})),
    ]);
    const months = (aw && aw.months) || {};
    const mrow = (k, f, t) =>
      `<div class="apo-month-row" style="display:flex;gap:8px;align-items:center;margin:4px 0;flex-wrap:wrap;">
        <input type="month" class="am-key" value="${k || ""}" style="width:130px" /> ：
        <input type="date" class="am-from" value="${f || ""}" /> <span>〜</span>
        <input type="date" class="am-to" value="${t || ""}" />
        <button type="button" class="btn ghost am-del" style="padding:4px 10px">削除</button>
      </div>`;
    const mkeys = Object.keys(months).sort();
    const last = (ps && ps.last) || null;
    const lastTxt = last && last.at
      ? `${new Date(last.at).toLocaleString("ja-JP")}・${last.ok ? `${last.count ?? 0}箇所を更新` : "失敗"}${last.error ? "（" + esc(last.error) + "）" : ""}`
      : "まだ一度も実行されていません";

    box.innerHTML = `
      <div class="kc-admin">
        ${iAmCloser ? `<div class="kc-adcard">
          <details class="rr-details">
            <summary class="rr-summary"><span>リサイクル復活ルール</span><span class="rr-summary-hint">開いて編集</span></summary>
            <p class="note">断り理由タグごとに、リサイクルから<b>いつ・誰が・何時に・どのトークで</b>当て直すかの設定です。今は設定を貯めるだけで、実際の再浮上はまだ動きません。<b>復活(週)</b>や各項目は運用しながら調整してください。温度＝A(押せば取れそう)/B(時期待ち)/C(要注意)。</p>
            <div id="recycleRules"><div class="note">開くと読み込みます…</div></div>
            <div style="margin-top:12px;padding-top:10px;border-top:1px solid #eef3f0">
              <div class="note">今リサイクルにあるリードに、履歴の断り理由から温度A/B/Cを一括で付けます（履歴なし＝A・お断り系＝B・明確拒否＝C・前向きメモ＝A）。まず試算で件数を確認してから実行してください。</div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">
                <button type="button" class="btn ghost" id="rtDry">試算する</button>
                <button type="button" class="btn" id="rtRun">温度を付ける（実行）</button>
                <label style="font-size:12px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="rtAll" /> 既に温度があるものも付け直す</label>
                <span class="rev-status" id="rtSt"></span>
              </div>
            </div>
            <div style="margin-top:12px;padding-top:10px;border-top:1px solid #eef3f0">
              <div class="note">リサイクルのリードを<b>インサイド全員</b>に配ります。取れそうな順（温度A→B→C）で、各リードは<b>元のグループのその人の復活リスト</b>へ入ります（現在使われていない・アポ獲得は配りません）。まず試算で確認してください。</div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap">
                <label style="font-size:12px">1人あたり <input type="number" id="rdPer" value="50" min="1" max="500" style="width:64px;padding:4px 6px;border:1px solid #d7e0db;border-radius:8px;text-align:center" /> 件</label>
                <button type="button" class="btn ghost" id="rdDry">試算する</button>
                <button type="button" class="btn" id="rdRun">割り振る（実行）</button>
                <span class="rev-status" id="rdSt"></span>
              </div>
              <div id="rdPrev" class="note" style="margin-top:6px"></div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
                <span class="note">ナーチャリングへまとめる（ジャッジ・営業フォロー）：</span>
                <button type="button" class="btn ghost" id="nmDry">件数を見る</button>
                <button type="button" class="btn ghost" id="nmRun">まとめる（実行）</button>
                <button type="button" class="btn ghost" id="nmBack">元のリストへ戻す</button>
                <button type="button" class="btn ghost" id="nmFix">まちがって入ったものを戻す</button>
                <span class="rev-status" id="nmSt"></span>
              </div>
              <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
                <span class="note">配ってしまったアーカイブを戻す：</span>
                <button type="button" class="btn ghost" id="raDry">件数を見る</button>
                <button type="button" class="btn ghost" id="raRun">アーカイブに戻す</button>
                <span class="rev-status" id="raSt"></span>
              </div>
            </div>
          </details>
        </div>` : ""}
        ${iAmCloser ? `<div class="kc-adcard">
          <h3>遅刻カウント（インセンティブ）</h3>
          <p class="note">インサイドの遅刻回数を入れます。<b>1回につき ¥1,000</b> がインセンティブから引かれます（インセンティブ＝(実施−遅刻)×¥1,000、0未満は0）。</p>
          <div id="lateBox"><div class="note">読み込んでいます…</div></div>
        </div>` : ""}
        <div class="kc-adcard">
          <h3>アポの「期間内 / 期間外」の基準</h3>
          <p class="note">実績のアポ獲得を、商談日（アポ一覧＝カレンダーの商談予定日）で「期間内 / 期間外」に分けます。その境目をここで決めます。</p>
          <label class="field"><span>基準</span>
            <select id="awMode">
              <option value="span">表示期間内（表示している期間に商談があれば「内」）</option>
              <option value="days">今日から◯日以内（商談日が今日〜◯日先までなら「内」）</option>
            </select>
          </label>
          <label class="field" id="awDaysRow"><span>◯日以内</span>
            <input id="awDays" type="number" min="0" max="365" step="1" style="width:90px" /> <span class="note" style="margin:0 0 0 6px;">日</span>
          </label>
          <div class="modal-actions"><button class="btn" id="awSave">保存</button><span class="saved" id="awMsg" hidden>保存しました</span></div>

          <h4 class="ap-rot-h" style="margin-top:14px">月ごとの「期間内」の範囲（月ごと表示のとき）</h4>
          <p class="note">「月ごと」で見るとき、各月の“期間内”を日付で指定できます（例：8月＝8/10〜9/4）。設定しない月は「その月の1日〜末日」。</p>
          <div id="awMonths">${mkeys.length ? mkeys.map((k) => mrow(k, months[k].from, months[k].to)).join("") : mrow("", "", "")}</div>
          <div class="modal-actions">
            <button class="btn ghost" id="awMonthAdd" type="button">＋ 月を追加</button>
            <button class="btn" id="awMonthSave" type="button">月ごとの範囲を保存</button>
            <span class="saved" id="awMonthMsg" hidden>保存しました</span>
          </div>
        </div>

        <div class="kc-adcard">
          <h3>アポ獲得者の照合</h3>
          <p class="note">商談に「アポ獲得者」を紐づけます。これが付くと、インセンティブの「実施」に数えられます。<b>毎日自動で照合されます</b>（手で入力した獲得者は、照合で上書き・削除されません）。</p>

          <h3>プロセスシートの管理</h3>
          <p class="note">SFレポートを読み取って、架電結果を「反映先のプロセスシート」に書き込みます。反映先やレポートはここで設定できます。</p>
          <label class="field"><span>反映先スプレッドシート</span>
            <input id="psSheet" type="text" placeholder="Googleスプレッドシートの共有URL または ID" value="${esc(ps.sheetId || "")}" />
          </label>
          <label class="field"><span>シート名（タブ）</span>
            <input id="psSheetName" type="text" placeholder="例：8月アポ管理" value="${esc(ps.sheetName || "")}" />
          </label>
          <label class="field"><span>SFレポートID</span>
            <input id="psReport" type="text" placeholder="例：00OIR000..." value="${esc(ps.reportId || "")}" />
          </label>
          <label class="field"><span>実行するSFユーザー</span>
            <input id="psOwner" type="text" placeholder="例：kinya.tanaka@neo-career.co.jp" value="${esc(ps.owner || "")}" />
          </label>
          <div class="modal-actions"><button class="btn" id="psSave" type="button">反映先・設定を保存</button><span class="saved" id="psSaveMsg" hidden>保存しました</span></div>

          <details class="kc-advanced" style="margin-top:8px">
            <summary style="cursor:pointer;color:#0d5b47;font-weight:600">詳細設定（期間・書き込み・稼働時間・Apps Script）</summary>
            <div style="margin-top:8px">
              <label class="field"><span>期間の決め方</span>
                <select id="psTermMode">
                  <option value="auto">自動（アポを取った月と商談の月が同じなら期内）</option>
                  <option value="fixed">決めた期間で（下の固定期間、または「月ごとの範囲」）</option>
                </select>
              </label>
              <div id="psFixedRow" hidden>
                <label class="field"><span>固定期間（開始）</span><input id="psFrom" type="date" value="${esc(ps.termFrom || "")}" /></label>
                <label class="field"><span>固定期間（終了）</span><input id="psTo" type="date" value="${esc(ps.termTo || "")}" /></label>
              </div>
              <label class="field"><span>この日から書き込む</span><input id="psWriteFrom" type="date" value="${esc(ps.writeFrom || "")}" /></label>
              <label class="field"><span>休み（この日は0で書く）</span><input id="psZeroDates" type="text" placeholder="例：8/21, 8/22" value="${esc(ps.zeroDates || "")}" /></label>
              <label class="ks-check" style="margin:4px 0"><input type="checkbox" id="psHours" ${ps.withHours ? "checked" : ""} /> 稼働時間目標もカレンダーから入れる</label>
              <label class="field"><span>Apps Script URL（保護シート用・任意）</span><input id="psGasUrl" type="text" placeholder="https://script.google.com/…/exec" value="${esc(ps.gasUrl || "")}" /></label>
              <label class="field"><span>合言葉</span><input id="psGasSecret" type="password" placeholder="${ps.gasSecretSet ? "保存済み（変えるときだけ入力）" : "未設定"}" /></label>
              <p class="note" style="margin:2px 0 0">SFレポートの絞り込み条件は「SF連携」画面で設定します。ここで保存した設定は両方の画面で共通です。</p>
            </div>
          </details>

          <div class="kc-adrow" style="margin-top:8px"><span class="kc-adk">最後の実行</span><span id="psLast">${lastTxt}</span></div>
          <div class="kc-adrow"><span class="kc-adk">自動実行</span>
            <label class="ks-check"><input type="checkbox" id="psAuto" ${ps.autoRun ? "checked" : ""} /> ${ps.autoRun ? "ON（間隔ごとに自動で書き込み）" : "OFF"}</label>
          </div>
          <div class="modal-actions">
            <button class="btn" id="psRun" type="button">今すぐ実行</button>
            <button class="btn ghost" id="psDry" type="button">お試し（書き込まず件数だけ）</button>
            <button class="btn ghost" id="psForce" type="button">実績で強制上書き</button>
            <button class="btn ghost" id="psClear" type="button" style="color:#a32d2d;border-color:#e8c4bd">実績をクリア</button>
            <span class="saved" id="psMsg" hidden></span>
          </div>
          <p class="note" style="margin:2px 0 0">通常の実行は、人が手で直したセルは上書きしません（kinbotが前回書いた値のままのセルだけ最新の実績に更新）。「強制上書き」は手入力も含めて実績で置き換えます。「実績をクリア」は、選んだメンバーの実績の欄を空にします（目標は残ります）。</p>
          <div class="note" id="psResult" style="margin-top:6px"></div>
          <div id="psDetail" style="margin-top:6px;font-size:12px;line-height:1.6"></div>
        </div>
      </div>`;

    // --- アポ基準の配線 ---
    const modeEl = $("awMode"), daysEl = $("awDays"), daysRow = $("awDaysRow");
    modeEl.value = aw.mode === "days" ? "days" : "span";
    daysEl.value = aw.days != null ? aw.days : 14;
    const syncRow = () => { daysRow.style.display = modeEl.value === "days" ? "" : "none"; };
    syncRow(); modeEl.addEventListener("change", syncRow);
    $("awSave").addEventListener("click", async () => {
      try {
        const r = await fetch("/api/calls/apo-window", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: modeEl.value, days: parseInt(daysEl.value, 10) || 14 }) });
        if (!r.ok) throw new Error((await r.json()).error || "保存できません");
        const m = $("awMsg"); m.hidden = false; setTimeout(() => (m.hidden = true), 3000);
      } catch (e) { alert("保存できませんでした：" + e.message); }
    });
    $("awMonthAdd").addEventListener("click", () => { const d = document.createElement("div"); d.innerHTML = mrow("", "", ""); $("awMonths").appendChild(d.firstElementChild); });
    box.addEventListener("click", (ev) => { const b = ev.target.closest && ev.target.closest(".am-del"); if (b) b.closest(".apo-month-row").remove(); });
    $("awMonthSave").addEventListener("click", async () => {
      const ms = {};
      $("awMonths").querySelectorAll(".apo-month-row").forEach((row) => {
        const key = row.querySelector(".am-key").value, f = row.querySelector(".am-from").value, t = row.querySelector(".am-to").value;
        if (/^\d{4}-\d{2}$/.test(key) && f && t) ms[key] = { from: f, to: t };
      });
      try {
        const r = await fetch("/api/calls/apo-window", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ months: ms }) });
        if (!r.ok) throw new Error((await r.json()).error || "保存できません");
        const m = $("awMonthMsg"); m.hidden = false; setTimeout(() => (m.hidden = true), 3000);
      } catch (e) { alert("保存できませんでした：" + e.message); }
    });

    // --- アポ獲得者の照合 ---
    const mb = $("kcMatchNow");
    if (mb) mb.addEventListener("click", async () => {
      mb.disabled = true; say("kcMatchSt", "照合しています…", 60000);
      try {
        const now = new Date(Date.now() + 9 * 3600000);
        const to = now.toISOString().slice(0, 10);
        const from = new Date(now.getTime() - 120 * 86400000).toISOString().slice(0, 10);
        const d = await (await fetch("/api/interns/match", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from, to }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("kcMatchSt", `照合しました：${d.matched ?? 0}件にアポ獲得者を付けました（未照合 ${d.unmatched ?? 0}件）`, 12000);
        loadDash();
      } catch (e) { say("kcMatchSt", "できませんでした：" + e.message, 10000); }
      finally { mb.disabled = false; }
    });

    // --- プロセスシートの配線 ---
    // 詳細設定：期間の決め方の初期値と、固定期間の表示切替。
    const psTermModeEl = $("psTermMode");
    if (psTermModeEl) {
      psTermModeEl.value = ps.termMode === "fixed" ? "fixed" : "auto";
      const syncFixed = () => { const r = $("psFixedRow"); if (r) r.hidden = psTermModeEl.value !== "fixed"; };
      syncFixed();
      psTermModeEl.addEventListener("change", syncFixed);
    }
    const psVal = (id) => { const el = $(id); return el ? el.value.trim() : undefined; };
    $("psSave").addEventListener("click", async () => {
      const body = {
        sheetId: $("psSheet").value.trim(),
        sheetName: $("psSheetName").value.trim(),
        reportId: $("psReport").value.trim(),
        owner: $("psOwner").value.trim(),
      };
      // 詳細設定（ある項目だけ送る）
      if (psTermModeEl) body.termMode = psTermModeEl.value === "fixed" ? "fixed" : "auto";
      if ($("psFrom")) body.termFrom = psVal("psFrom");
      if ($("psTo")) body.termTo = psVal("psTo");
      if ($("psWriteFrom")) body.writeFrom = psVal("psWriteFrom");
      if ($("psZeroDates")) body.zeroDates = psVal("psZeroDates");
      if ($("psHours")) body.withHours = $("psHours").checked;
      if ($("psGasUrl")) body.gasUrl = psVal("psGasUrl");
      if ($("psGasSecret") && $("psGasSecret").value.trim()) body.gasSecret = $("psGasSecret").value.trim();
      try {
        const r = await fetch("/api/process-sheet", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error((await r.json()).error || "保存できません");
        const m = $("psSaveMsg"); m.hidden = false; setTimeout(() => (m.hidden = true), 3000);
        const gsEl = $("psGasSecret"); if (gsEl) { gsEl.value = ""; if (body.gasSecret) gsEl.placeholder = "保存済み（変えるときだけ入力）"; }
      } catch (e) { alert("保存できませんでした：" + e.message); }
    });
    $("psAuto").addEventListener("change", async (e) => {
      try {
        const r = await fetch("/api/process-sheet", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ autoRun: e.target.checked }) });
        if (!r.ok) throw new Error((await r.json()).error || "変更できません");
      } catch (err) { alert("変更できませんでした：" + err.message); e.target.checked = !e.target.checked; }
    });
    // 実績をクリア：対象のメンバーを選んで、そのメンバーの実績セルを空にする
    if ($("psClear")) $("psClear").addEventListener("click", async () => {
      const rs = $("psResult");
      rs.textContent = "シートを読んでいます…";
      try {
        const r0 = await fetch("/api/process-sheet/clear", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun: true }) });
        const d0 = await r0.json();
        if (!r0.ok) throw new Error(d0.error || "シートを読めませんでした");
        rs.textContent = "";
        const ppl = d0.people || [];
        const m = openModal("実績をクリア", `
          <div class="note" style="margin-bottom:8px">反映先シートの、選んだメンバーの<b>実績</b>の欄（コール・接触・アポ（期内）・アポ（期外））を、すべての日付で空にします。目標・稼働時間目標は消しません。</div>
          <label style="display:flex;gap:6px;align-items:center;margin-bottom:6px;font-weight:700"><input type="checkbox" id="psClAll" checked /> 全員</label>
          <div id="psClList" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:4px 10px;max-height:40vh;overflow:auto;padding:6px;border:1px solid #e3ece8;border-radius:10px">
            ${ppl.map((n) => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" class="psClP" value="${esc(n)}" checked /> ${esc(n)}</label>`).join("")}
          </div>
          <div class="modal-actions" style="margin-top:12px">
            <button class="btn ghost" type="button" id="psClNo">やめる</button>
            <button class="btn" type="button" id="psClGo" style="background:#a32d2d;border-color:#a32d2d">クリアする</button>
          </div>`);
        const all = m.el.querySelector("#psClAll");
        const boxes = () => [...m.el.querySelectorAll(".psClP")];
        all.addEventListener("change", () => boxes().forEach((x) => { x.checked = all.checked; }));
        boxes().forEach((x) => x.addEventListener("change", () => { all.checked = boxes().every((y) => y.checked); }));
        m.el.querySelector("#psClNo").addEventListener("click", () => m.close());
        m.el.querySelector("#psClGo").addEventListener("click", async (e) => {
          const picked = boxes().filter((x) => x.checked).map((x) => x.value);
          if (!picked.length) { alert("メンバーを選んでください"); return; }
          if (!confirm(`${picked.length}人分の実績を、シートから消します。よろしいですか？`)) return;
          e.currentTarget.disabled = true;
          try {
            const r = await fetch("/api/process-sheet/clear", { method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ people: all.checked ? null : picked }) });
            const d = await r.json();
            if (!r.ok) throw new Error(d.error || "クリアできませんでした");
            m.close();
            rs.textContent = `クリアしました：${(d.target || []).length}人・${d.count}セルを空にしました（次の「今すぐ実行」で実績が入ります）`;
          } catch (err) { alert(err.message); e.currentTarget.disabled = false; }
        });
      } catch (err) { rs.textContent = "できませんでした：" + err.message; }
    });
    const runPs = async (dry, force) => {
      const rs = $("psResult"); rs.textContent = dry ? "お試し中…" : (force ? "強制上書き中…" : "実行中…");
      try {
        const r = await fetch("/api/process-sheet/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun: dry, force: !!force }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "実行に失敗しました");
        const tu = d.termUsed || {};
        const termTxt = tu.from && tu.to ? `　期間 ${tu.from}〜${tu.to}（${tu.source || ""}）` : "";
        const prot = Number(d.protectedCount || 0);
        const protTxt = prot ? `　手入力を尊重して据え置き ${prot}箇所` : "";
        rs.textContent = dry
          ? `お試し：${d.count ?? 0}箇所を更新予定（まだ書き込んでいません）${protTxt}${termTxt}`
          : `完了：${d.count ?? 0}箇所を更新しました${d.forced ? "（強制上書き）" : protTxt}${termTxt}`;
        // 内訳（誰の・どの日に・何を書くか）。原因を画面だけで追えるようにする。
        const det = $("psDetail");
        if (det) {
          const parts = [];
          const warns = Array.isArray(d.warnings) ? d.warnings : [];
          if (warns.length) parts.push(`<div style="color:#b45309">注意：${warns.map(esc).join("／")}</div>`);
          if (d.internNote) parts.push(`<div style="color:#b45309">${esc(d.internNote)}</div>`);
          const sk = Array.isArray(d.skipped) ? d.skipped : [];
          if (sk.length) parts.push(`<div>スキップ：${esc(sk.slice(0, 8).join("／"))}${sk.length > 8 ? `…他${sk.length - 8}件` : ""}</div>`);
          const pc = Array.isArray(d.protectedCells) ? d.protectedCells : [];
          if (pc.length) {
            const rows = pc.slice(0, 30).map((c) =>
              `<tr><td>${esc(c.who)}</td><td>${esc(c.date)}</td><td>${esc(c.metric)}</td><td>${esc(c.current)}</td><td>${esc(c.want)}</td></tr>`).join("");
            parts.push(`<div style="margin-top:4px">手入力とみなして据え置いたセル（${pc.length}）：</div>` +
              `<table class="tbl"><thead><tr><th>担当者</th><th>日</th><th>項目</th><th>今の値(手入力)</th><th>実績</th></tr></thead><tbody>${rows}</tbody></table>`);
          }
          if (dry) {
            const ppl = Array.isArray(d.people) ? d.people : [];
            const mt = Array.isArray(d.matched) ? d.matched : [];
            const sameN = (x, y) => { const a2 = String(x).replace(/[\s　]/g, ""), b2 = String(y).replace(/[\s　]/g, ""); return a2 === b2 || a2.startsWith(b2) || b2.startsWith(a2); };
            const miss = ppl.filter((p) => !mt.some((m) => sameN(p, m)));
            parts.push(`<div>シートの担当者（${ppl.length}）：${esc(ppl.join("、"))}</div>`);
            parts.push(`<div>集計に出てきた名前（${mt.length}）：${esc(mt.join("、"))}</div>`);
            if (miss.length) parts.push(`<div style="color:#b45309">実績が見つからない担当者：${esc(miss.join("、"))}</div>`);
            const tbp = Array.isArray(d.talliedByPerson) ? d.talliedByPerson : [];
            const tbpLines = tbp.map((x) => {
              const days = Object.entries(x.days || {});
              if (!days.length) return `<div>${esc(x.name)}：集計に実績なし</div>`;
              const ds = days.map(([dk, v]) => `${esc(dk)}[コール${v.コール}/接触${v.接触}/内${v.内}/外${v.外}]`).join("　");
              return `<div>${esc(x.name)}：${ds}</div>`;
            });
            if (tbpLines.length) parts.push(`<div style="margin-top:4px">集計の生値（担当者ごと・実績のある日だけ）：</div>${tbpLines.join("")}`);
            const ups = Array.isArray(d.updates) ? d.updates : [];
            if (ups.length) {
              const by = new Map();
              for (const u of ups) { const k = `${u.who}｜${u.date}`; if (!by.has(k)) by.set(k, {}); by.get(k)[u.metric] = u.value; }
              const lines = [...by.entries()].map(([k, v]) => {
                const [who, date] = k.split("｜");
                const cell = (m) => (v[m] === undefined ? "-" : v[m]);
                return `<tr><td>${esc(who)}</td><td>${esc(date)}</td><td>${cell("コール")}</td><td>${cell("接触")}</td><td>${cell("アポ（期内）")}</td><td>${cell("アポ（期外）")}</td><td>${cell("稼働時間")}</td></tr>`;
              });
              parts.push(`<table class="tbl" style="margin-top:4px"><thead><tr><th>担当者</th><th>日</th><th>コール</th><th>接触</th><th>アポ内</th><th>アポ外</th><th>稼働</th></tr></thead><tbody>${lines.join("")}</tbody></table>`);
            } else {
              parts.push(`<div>書き込む内容がありません。</div>`);
            }
          }
          det.innerHTML = parts.join("");
        }
        if (!dry) { const pl = $("psLast"); if (pl) pl.textContent = `${new Date().toLocaleString("ja-JP")}・${d.count ?? 0}箇所を更新`; }
      } catch (e) { rs.textContent = "失敗：" + e.message; }
    };
    $("psRun").addEventListener("click", () => runPs(false, false));
    $("psDry").addEventListener("click", () => runPs(true, false));
    if ($("psForce")) $("psForce").addEventListener("click", () => {
      if (confirm("手入力したセルも含めて、実績で上書きします。よろしいですか？")) runPs(false, true);
    });
    if ($("lateBox")) loadLateCounts();
    const rrDet = box.querySelector(".rr-details");
    if (rrDet) rrDet.addEventListener("toggle", () => {
      if (rrDet.open && !rrDet.dataset.loaded) { rrDet.dataset.loaded = "1"; loadRecycleRules(); }
    });
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// リサイクル復活ルール（設定マスタ）の編集テーブル
async function loadRecycleRules() {
  const box = $("recycleRules");
  if (!box) return;
  // 温度の一括タグ付け（試算・実行）
  const rtDry = $("rtDry"), rtRun = $("rtRun");
  if (rtDry && !rtDry.dataset.wired) {
    rtDry.dataset.wired = "1";
    const all = () => ($("rtAll") && $("rtAll").checked ? "?all=1" : "");
    rtDry.addEventListener("click", async () => {
      say("rtSt", "試算しています…");
      try {
        const d = await (await fetch("/api/calls/recycle-temperatures" + all())).json();
        if (d.error) throw new Error(d.error);
        say("rtSt", `試算：対象 ${d.対象}件（A:${d.内訳.A || 0} B:${d.内訳.B || 0} C:${d.内訳.C || 0}／対象外 ${d.内訳.対象外 || 0}）`, 12000);
      } catch (e) { say("rtSt", "失敗：" + e.message, 8000); }
    });
    rtRun.addEventListener("click", async () => {
      if (!confirm("今リサイクルにあるリードに温度を付けます（リードのステージや所属は変えません）。よろしいですか？")) return;
      rtRun.disabled = true; say("rtSt", "付けています…");
      try {
        const d = await (await fetch("/api/calls/recycle-temperatures", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ all: !!($("rtAll") && $("rtAll").checked) }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("rtSt", `付けました：${d.更新}件（A:${d.内訳.A || 0} B:${d.内訳.B || 0} C:${d.内訳.C || 0}／対象外 ${d.内訳.対象外 || 0}）`, 12000);
      } catch (e) { say("rtSt", "失敗：" + e.message, 8000); }
      finally { rtRun.disabled = false; }
    });
  }
  // リサイクルの割り振り（試算・実行）
  const rdDry = $("rdDry"), rdRun = $("rdRun");
  if (rdDry && !rdDry.dataset.wired) {
    rdDry.dataset.wired = "1";
    const per = () => Math.max(1, parseInt(($("rdPer") || {}).value, 10) || 50);
    const 表示 = (d) => {
      const rows = (d.byMember || []).filter((x) => x.件数)
        .map((x) => `${esc(x.name || String(x.email).split("@")[0])}：${x.件数}件`);
      const pv = $("rdPrev");
      if (pv) {
        if (rows.length) pv.innerHTML = rows.join("<br>");
        else if (d.除外内訳) {
          const x = d.除外内訳;
          pv.innerHTML = `配れる候補がありません。<br>リサイクル ${x.リサイクル合計 || 0}件のうち：` +
            `グループ未設定 ${x.グループ未設定 || 0}件／温度なし ${x.温度なし || 0}件／すでに復活リスト内 ${x.復活リスト内 || 0}件`;
        } else pv.innerHTML = "配れる候補がありません。";
      }
    };
    rdDry.addEventListener("click", async () => {
      say("rdSt", "試算しています…");
      try {
        const d = await (await fetch(`/api/calls/recycle-distribute?per=${per()}`)).json();
        if (d.error) throw new Error(d.error);
        say("rdSt", `試算：候補 ${d.対象候補 || 0}件 → 配る合計 ${d.配布予定 || 0}件（インサイド${d.インサイド || 0}人）`, 15000);
        表示(d);
      } catch (e) { say("rdSt", "失敗：" + e.message, 8000); }
    });
    rdRun.addEventListener("click", async () => {
      if (!confirm(`リサイクルのリードを、インサイド全員に1人 ${per()}件ずつ配ります。\n各リードは元のグループのその人の復活リストへ移り、担当もその人になります。\nよろしいですか？`)) return;
      rdRun.disabled = true; say("rdSt", "配っています…");
      try {
        const d = await (await fetch("/api/calls/recycle-distribute", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ per: per() }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("rdSt", `配りました：${d.配布予定 || 0}件（候補 ${d.対象候補 || 0}件）`, 15000);
        表示(d);
      } catch (e) { say("rdSt", "失敗：" + e.message, 8000); }
      finally { rdRun.disabled = false; }
    });
  }
  // ナーチャリングへまとめる
  const nmDry = $("nmDry"), nmRun = $("nmRun");
  if (nmDry && !nmDry.dataset.wired) {
    nmDry.dataset.wired = "1";
    nmDry.addEventListener("click", async () => {
      say("nmSt", "数えています…");
      try {
        const d = await (await fetch("/api/calls/nurture-move")).json();
        if (d.error) throw new Error(d.error);
        const who = (d.byMember || []).map((x) => `${String(x.email).split("@")[0]}:${x.件数}`).join("、");
        say("nmSt", `移せるのは ${d.対象 || 0}件${who ? "（" + who + "）" : ""}`, 15000);
      } catch (e) { say("nmSt", "失敗：" + e.message, 8000); }
    });
    nmRun.addEventListener("click", async () => {
      if (!confirm("ジャッジ・営業フォローのリードを、担当ごとの『【ナーチャリング】◯◯』リストへ移します。よろしいですか？")) return;
      nmRun.disabled = true; say("nmSt", "まとめています…");
      try {
        const d = await (await fetch("/api/calls/nurture-move", { method: "POST" })).json();
        if (d.error) throw new Error(d.error);
        say("nmSt", `まとめました：${d.移動 || 0}件`, 15000);
      } catch (e) { say("nmSt", "失敗：" + e.message, 8000); }
      finally { nmRun.disabled = false; }
    });
  }
  const nmFix = $("nmFix");
  if (nmFix && !nmFix.dataset.wired) {
    nmFix.dataset.wired = "1";
    nmFix.addEventListener("click", async () => {
      say("nmSt", "調べています…");
      try {
        const d = await (await fetch("/api/calls/nurture-fix")).json();
        if (d.error) throw new Error(d.error);
        const rows = d.例 || [];
        const inner =
          `<p class="note" style="margin:0 0 8px">ナーチャリングに入っていますが、ジャッジでも営業フォローでもないものです。
             <b>${d.対象}</b>件。元のリストへ戻します（元が分からないものはそのままです）。</p>` +
          (rows.length
            ? `<div class="lst-wrap" style="max-height:50vh;overflow:auto"><table class="lst-tbl"><thead><tr>
                 <th>会社名</th><th>ステージ</th><th>最終ステータス</th><th>戻し先</th>
               </tr></thead><tbody>` +
              rows.map((x) => `<tr>
                 <td class="lst-name">${esc(x.会社 || "")}</td>
                 <td>${esc(x.ステージ || "")}</td>
                 <td>${esc(x.ステータス || "")}</td>
                 <td>${esc(x.戻し先 || "")}</td>
               </tr>`).join("") + `</tbody></table></div>`
            : '<div class="empty-state">戻すものはありません。</div>') +
          `<div class="kc-modal-foot" style="margin-top:10px">
             ${rows.length ? '<button type="button" class="btn" id="nfGo">元のリストへ戻す</button>' : ""}
             <button type="button" class="btn ghost" id="nfNo">閉じる</button>
             <span class="rev-status" id="nfSt"></span>
           </div>`;
        const m = openModal("ナーチャリングの入れ違いを直す", inner);
        m.el.querySelector("#nfNo").addEventListener("click", () => m.close());
        const go = m.el.querySelector("#nfGo");
        if (go) go.addEventListener("click", async () => {
          go.disabled = true;
          const st = m.el.querySelector("#nfSt"); if (st) st.textContent = "戻しています…";
          try {
            const r = await (await fetch("/api/calls/nurture-fix", { method: "POST" })).json();
            if (r.error) throw new Error(r.error);
            if (st) st.textContent = `${r.戻した}件を戻しました`;
            setTimeout(() => m.close(), 1200);
          } catch (e) { if (st) st.textContent = "失敗：" + e.message; go.disabled = false; }
        });
        say("nmSt", "", 1);
      } catch (e) { say("nmSt", "失敗：" + e.message, 8000); }
    });
  }
  const nmBack = $("nmBack");
  if (nmBack && !nmBack.dataset.wired) {
    nmBack.dataset.wired = "1";
    nmBack.addEventListener("click", async () => {
      const who = prompt("元のリストへ戻す担当のメールを入れてください（空欄なら全員ぶん）", "");
      if (who === null) return;
      if (!confirm("ナーチャリングへ移したリードを、元のリストへ戻します。よろしいですか？")) return;
      nmBack.disabled = true; say("nmSt", "戻しています…");
      try {
        const d = await (await fetch("/api/calls/nurture-revert", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(who.trim() ? { owner: who.trim() } : { owner: "", all: true, ids: null }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("nmSt", `戻しました：${d.戻した || 0}件`, 12000);
      } catch (e) { say("nmSt", "失敗：" + e.message, 8000); }
      finally { nmBack.disabled = false; }
    });
  }
  // 復活リストに入ってしまったアーカイブを戻す
  const raDry = $("raDry"), raRun = $("raRun");
  if (raDry && !raDry.dataset.wired) {
    raDry.dataset.wired = "1";
    raDry.addEventListener("click", async () => {
      say("raSt", "数えています…");
      try {
        const d = await (await fetch("/api/calls/revert-archived")).json();
        if (d.error) throw new Error(d.error);
        say("raSt", `復活リストの中にアーカイブ相当が ${d.対象 || 0}件あります`, 12000);
      } catch (e) { say("raSt", "失敗：" + e.message, 8000); }
    });
    raRun.addEventListener("click", async () => {
      if (!confirm("復活リストに入っているアーカイブ相当のリードを、アーカイブに戻します（担当と温度も外します）。よろしいですか？")) return;
      raRun.disabled = true; say("raSt", "戻しています…");
      try {
        const d = await (await fetch("/api/calls/revert-archived", { method: "POST" })).json();
        if (d.error) throw new Error(d.error);
        say("raSt", `アーカイブに戻しました：${d.戻した || 0}件`, 12000);
      } catch (e) { say("raSt", "失敗：" + e.message, 8000); }
      finally { raRun.disabled = false; }
    });
  }
  try {
    const d = await (await fetch("/api/calls/recycle-rules")).json();
    if (d.error) throw new Error(d.error);
    const rules = d.rules || [];
    if (!rules.length) { box.innerHTML = '<div class="note">ルールがありません。</div>'; return; }
    const inp = (id, k, v, w) => `<input class="rr-in" data-id="${id}" data-k="${k}" value="${esc(v == null ? "" : v)}" style="width:${w || 120}px" />`;
    const num = (id, k, v) => `<input type="number" min="0" class="rr-in" data-id="${id}" data-k="${k}" value="${v == null ? "" : v}" style="width:46px;text-align:center" />`;
    box.innerHTML =
      `<div class="rr-wrap"><table class="rr-tbl"><thead><tr>
         <th>断り理由タグ</th><th>温度</th><th>復活(週)</th><th>復活の補足</th><th>復活トリガー</th>
         <th>次回の担当</th><th>次回の時間帯</th><th>次回のトーク軸</th><th>卒業/アーカイブ条件</th>
       </tr></thead><tbody>` +
      rules.map((r) => `<tr>
         <td class="rr-tag">${esc(r.tag)}</td>
         <td>${inp(r.id, "temperature", r.temperature, 46)}</td>
         <td class="rr-weeks">${num(r.id, "reviveWeeksMin", r.revive_weeks_min)}〜${num(r.id, "reviveWeeksMax", r.revive_weeks_max)}</td>
         <td>${inp(r.id, "reviveNote", r.revive_note, 150)}</td>
         <td>${inp(r.id, "triggerNote", r.trigger_note, 120)}</td>
         <td>${inp(r.id, "nextOwner", r.next_owner, 110)}</td>
         <td>${inp(r.id, "timeSlot", r.time_slot, 120)}</td>
         <td>${inp(r.id, "talkAxis", r.talk_axis, 220)}</td>
         <td>${inp(r.id, "graduation", r.graduation, 200)}</td>
       </tr>`).join("") + `</tbody></table></div>`;
    box.querySelectorAll(".rr-in").forEach((el) => el.addEventListener("change", async () => {
      const id = el.dataset.id, k = el.dataset.k;
      el.style.borderColor = "#d7e0db";
      try {
        const r = await fetch(`/api/calls/recycle-rules/${id}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ [k]: el.value }),
        });
        if (!r.ok) throw new Error(((await r.json()) || {}).error || "保存できませんでした");
        el.style.borderColor = "#1d9e75";
        setTimeout(() => { el.style.borderColor = "#d7e0db"; }, 1000);
      } catch (e) { el.style.borderColor = "#e24b4a"; }
    }));
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// 遅刻カウント（設定・管理）：インサイド各人の遅刻回数を入れる。1回=−¥1,000。
async function loadLateCounts() {
  const box = $("lateBox");
  if (!box) return;
  try {
    const d = await (await fetch("/api/calls/incentive-late")).json();
    if (d.error) throw new Error(d.error);
    const members = d.members || [];
    if (!members.length) { box.innerHTML = '<div class="note">インサイド（インターン生）が登録されていません。設定→インターン登録で追加してください。</div>'; return; }
    box.innerHTML = `<div class="late-list">${members.map((m) => `
      <div class="late-row">
        <span class="late-name">${esc(m.name)}</span>
        <span class="late-ctrl">遅刻 <input type="number" class="late-in" data-name="${esc(m.name)}" value="${Number(m.late || 0)}" min="0" max="999" />回
          <span class="late-minus">${m.late ? `−¥${(m.late * 1000).toLocaleString()}` : ""}</span>
          <span class="late-st"></span></span>
      </div>`).join("")}</div>`;
    box.querySelectorAll(".late-in").forEach((inp) => inp.addEventListener("change", async () => {
      let count = parseInt(inp.value, 10); if (!(count >= 0)) count = 0;
      const row = inp.closest(".late-row");
      const st = row.querySelector(".late-st");
      const minus = row.querySelector(".late-minus");
      st.textContent = "保存中…";
      try {
        const r = await fetch("/api/calls/incentive-late", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: inp.dataset.name, count }),
        });
        if (!r.ok) throw new Error(((await r.json()) || {}).error || "変えられませんでした");
        st.textContent = "保存しました";
        minus.textContent = count ? `−¥${(count * 1000).toLocaleString()}` : "";
        setTimeout(() => { st.textContent = ""; }, 1500);
      } catch (e) { st.textContent = "失敗：" + e.message; }
    }));
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// ───────── リスト別の実績（kincall架電ログ基準） ─────────
let LIST_FROM = "", LIST_TO = "";
try { LIST_FROM = localStorage.getItem("kcListFrom") || ""; LIST_TO = localStorage.getItem("kcListTo") || ""; } catch {}
async function loadListStats() {
  const box = $("clStats");
  if (!box) return;
  box.innerHTML = `<div class="note">読み込んでいます…</div>`;
  try {
    // 期間：入力があればその範囲、無ければ日/週/月の既定
    const per = ["day", "week", "month"].includes(statsPeriod) ? statsPeriod : "day";
    const q = (LIST_FROM && LIST_TO)
      ? `from=${encodeURIComponent(LIST_FROM)}&to=${encodeURIComponent(LIST_TO)}`
      : `period=${encodeURIComponent(per)}`;
    const d = await (await fetch(`/api/calls/group-funnel?${q}`)).json();
    if (d.error) throw new Error(d.error);
    const rg = $("stRange"); if (rg) rg.textContent = d.from && d.to ? `${d.from} 〜 ${d.to}` : "";
    const sfwarn = d["SF未接続"] ? `<div class="kc-sfwarn">Salesforceに接続できていないため、案件化・KPI・MID・受注が出せません（SFのクロス商談ステージから数えます）。データが消えたわけではありません。設定 → Salesforce連携で再連携してください。</div>` : "";
    const items = d.items || [];
    if (!items.length) { box.innerHTML = sfwarn + `<div class="note">グループがまだありません。リスト管理でグループを作り、各リストに割り当ててください。</div>`; return; }
    const pct = (a, b) => (b ? (a / b * 100).toFixed(1) + "%" : "—");
    const card = (L) => {
      const step = (名, 数, 率) => (名 === "アポ" && Number(数) > 0)
        ? `<div class="fn-step fn-step-link" data-apo-gid="${L.group_id}" title="押すと、アポが取れた会社の一覧を出します"><b>${数}</b><span>${esc(名)}</span><i>${esc(率 || "")}</i></div>`
        : `<div class="fn-step"><b>${数}</b><span>${esc(名)}</span><i>${esc(率 || "")}</i></div>`;
      return `<div class="kc-listcard grp-card" data-gid="${L.group_id}" style="cursor:pointer">
        <div class="kc-listcard-h">${esc(L.group_name)}<span class="kc-listcard-sum">リスト ${L["リスト数"] || 0}件</span>
          <span class="kc-listcard-sum">コール ${L["コール"]}｜接触率 ${esc(L["接触率"])}｜アポ率 ${esc(L["アポ率"])}｜案件化率 ${esc(L["案件化率"])}</span>
        </div>
        <div class="fn-row">
          ${step("コール", L["コール"], "")}
          ${step("接触", L["接触"], L["接触率"])}
          ${step("アポ", L["アポ"], L["アポ率"])}
          ${step("実施", L["実施"], L["実施率"])}
          ${step("案件化", L["案件化"], L["案件化率"])}
          ${step("KPI", L["KPI"], L["KPI率"])}
          ${step("MID", L["MID"], L["MID率"])}
          ${step("受注", L["受注"], L["受注率"])}
        </div>
      </div>`;
    };
    const 期間欄 = `<div class="kc-fn-range">
        <label>期間 <input type="date" id="lfFrom" value="${esc(LIST_FROM || d.from || "")}" /></label>
        <span>〜</span>
        <label><input type="date" id="lfTo" value="${esc(LIST_TO || d.to || "")}" /></label>
        <button class="pr-b" id="lfApply" type="button">この期間で見る</button>
        <button class="pr-b" id="lfClear" type="button">既定に戻す</button>
      </div>`;
    box.innerHTML = sfwarn + 期間欄 + `<div class="kc-listgrid">${items.map(card).join("")}</div><div id="grpDetail"></div>`;
    const ap = $("lfApply"); if (ap) ap.addEventListener("click", () => {
      const f = ($("lfFrom") || {}).value, t = ($("lfTo") || {}).value;
      if (!f || !t) { alert("開始日と終了日を入れてください"); return; }
      LIST_FROM = f; LIST_TO = t;
      try { localStorage.setItem("kcListFrom", f); localStorage.setItem("kcListTo", t); } catch {}
      loadListStats();
    });
    const cl = $("lfClear"); if (cl) cl.addEventListener("click", () => {
      LIST_FROM = ""; LIST_TO = "";
      try { localStorage.removeItem("kcListFrom"); localStorage.removeItem("kcListTo"); } catch {}
      loadListStats();
    });
    box.querySelectorAll(".grp-card").forEach((c) => c.addEventListener("click", () => openGroupDetail(c.dataset.gid, c)));
    box.querySelectorAll("[data-apo-gid]").forEach((el) => el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openGroupApos(el.dataset.apoGid, el.closest(".grp-card"));
    }));
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// ───────── 枠別アポ率（全体／新規・過去・ナーチャリング → ソース → 時期 → リスト、メンバー×枠） ─────────
let FR_MONTHS = 3;
async function loadFrameStats() {
  const box = $("clStats"); if (!box) return;
  box.innerHTML = `<div class="note">読み込んでいます…</div>`;
  try {
    const d = await (await fetch(`/api/calls/apo-structure?months=${FR_MONTHS}`)).json();
    if (d.error) throw new Error(d.error);
    if (statsPeriod !== "frames") return;
    const rg = $("stRange"); if (rg) rg.textContent = `${d.from} 〜 ${d.to}`;
    const rate = (a, c) => c ? (Math.round(a / c * 1000) / 10).toFixed(1) + "%" : "—";
    const mlab = (ym) => `${Number(ym.slice(5))}月`;
    const fcol = { new: "#0f6e56", past: "#993c1d", nurture: "#185fa5", other: "#5f5e5a" };
    const kpi = (label, n, color) => `<div class="fr-kpi"><div class="fr-kl">${esc(label)}</div><div class="fr-kv" style="color:${color || "#1f2d28"}">${rate(n.apos, n.calls)}</div><div class="fr-ks">${n.apos.toLocaleString()} / ${n.calls.toLocaleString()}コール</div></div>`;
    let rid = 0;
    const rowsOf = (n, depth, parent, fk) => {
      const id = "fr" + (++rid);
      const has = n.kids && n.kids.length;
      const cells = d.months.map((ym) => { const x = n.m[ym]; return `<td>${x ? rate(x.apos, x.calls) : "—"}</td>`; }).join("");
      const tr = `<tr class="fr-r fr-d${depth}" data-id="${id}" data-p="${parent || ""}"${depth > 0 ? " hidden" : ""}>
        <td class="fr-name" style="padding-left:${8 + depth * 18}px">${has ? `<span class="fr-tg">▸</span>` : `<span class="fr-tg fr-tg0"></span>`}${depth === 0 ? `<b style="color:${fcol[fk] || "#1f2d28"}">${esc(n.label)}</b>` : esc(n.label)}</td>
        <td>${n.calls.toLocaleString()}</td><td>${n.apos.toLocaleString()}</td><td class="fr-rate">${rate(n.apos, n.calls)}</td>${cells}</tr>`;
      return tr + (has ? n.kids.map((k) => rowsOf(k, depth + 1, id, fk)).join("") : "");
    };
    const tree = (d.frames || []).map((f) => rowsOf(f, 0, "", f.key)).join("");
    const fk = (d.frames || []).map((f) => f.key);
    const memRows = (d.members || []).filter((m) => m.all.calls >= 1).map((m) =>
      `<tr><td class="fr-name">${esc(m.name)}</td>${fk.map((k) => { const x = m.f[k]; return `<td>${x ? rate(x.apos, x.calls) : "—"}<span class="fr-sub">${x ? `${x.apos}/${x.calls}` : ""}</span></td>`; }).join("")}<td class="fr-rate">${rate(m.all.apos, m.all.calls)}</td></tr>`).join("");
    box.innerHTML = `
      <div class="fr-bar"><span>期間</span>${[1, 3, 6].map((n) => `<button type="button" class="kc-ptab${n === FR_MONTHS ? " active" : ""}" data-frm="${n}">直近${n}か月</button>`).join("")}</div>
      <div class="fr-kpis">${kpi("全体", d.total)}${(d.frames || []).filter((f) => f.key !== "other").map((f) => kpi(f.label, f, fcol[f.key])).join("")}</div>
      <h4 class="fr-h">掛け合わせのアポ率<span>新規リスト・過去リスト × かけた時点のステージ（直近3か月）。今日かけるリードは、この見込みで全体が3%に近くなるように選んでいます。</span></h4>
      <div id="frSeg"><div class="note">読み込んでいます…</div></div>
      <h4 class="fr-h">枠 → ソース → 時期 → リスト<span>行を押すと開きます。時期は、過去リストは失注した月、それ以外はリストを作った月です。右は、かけた月ごとのアポ率。</span></h4>
      <div style="overflow-x:auto"><table class="fr-t"><tr><th class="fr-name">まとまり</th><th>コール</th><th>アポ</th><th>アポ率</th>${d.months.map((ym) => `<th>${mlab(ym)}</th>`).join("")}</tr>${tree}</table></div>
      <h4 class="fr-h">メンバー × 枠<span>その枠でかけた数のうち、アポになった割合（右の小さい数字はアポ／コール）。</span></h4>
      <div style="overflow-x:auto"><table class="fr-t"><tr><th class="fr-name">メンバー</th>${(d.frames || []).map((f) => `<th>${esc(f.label)}</th>`).join("")}<th>全体</th></tr>${memRows}</table></div>
      <p class="note" style="margin-top:8px">ナーチャリングのアポ率＝ジャッジ・営業フォローにしたリードの数のうち、そのあとアポになった数の割合（コール数ではなくリード数で割ります）。新規・過去の枠は、ナーチャリングだった時の架電を外して数えます。</p>
      <h4 class="fr-h">新規リストから毎日増えるナーチャリング<span>その日に「はじめて」ジャッジ・営業フォローになったリードの数（新規リストのソースだけ）。</span></h4>
      <div id="frInflow"><div class="note">読み込んでいます…</div></div>`;
    box.querySelectorAll("[data-frm]").forEach((b) => b.addEventListener("click", () => { FR_MONTHS = Number(b.dataset.frm); loadFrameStats(); }));
    loadNurtureInflow();
    loadSegRates();
    box.querySelectorAll(".fr-r").forEach((tr) => tr.addEventListener("click", () => {
      const id = tr.dataset.id;
      const kids = box.querySelectorAll(`.fr-r[data-p="${id}"]`);
      if (!kids.length) return;
      const open = kids[0].hidden;
      const tg = tr.querySelector(".fr-tg"); if (tg) tg.textContent = open ? "▾" : "▸";
      const closeAll = (pid) => box.querySelectorAll(`.fr-r[data-p="${pid}"]`).forEach((k) => { k.hidden = true; const t = k.querySelector(".fr-tg"); if (t && t.textContent) t.textContent = "▸"; closeAll(k.dataset.id); });
      if (open) kids.forEach((k) => { k.hidden = false; }); else closeAll(id);
    }));
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// 掛け合わせのアポ率（新規・過去 × ステージ）
async function loadSegRates() {
  const box = $("frSeg"); if (!box) return;
  try {
    const d = await (await fetch("/api/calls/segment-rates")).json();
    if (!d || !d.ok) throw new Error((d && d.error) || "");
    const bs = (d.buckets || []).filter((b) => ["new", "past"].some((f) => (d.cell[`${f}|${b}`] || {}).calls || (d.remain || {})[`${f}|${b}`]));
    const pct = (o) => (o && o.calls) ? (Math.round(o.apos / o.calls * 1000) / 10).toFixed(1) + "%" : "—";
    const cls = (o) => { if (!o || !o.calls) return ""; const v = o.apos / o.calls * 100; return v >= 3 ? "g" : v >= 1 ? "y" : "r"; };
    const row = (f, label) => `<tr><td class="fr-name"><b style="color:${f === "past" ? "#993c1d" : "#0f6e56"}">${label}</b><span class="fr-sub">全体 ${pct(d.frame[f])}</span></td>` +
      bs.map((b) => { const o = d.cell[`${f}|${b}`]; const rem = (d.remain || {})[`${f}|${b}`] || 0; const ex = d.expected[`${f}|${b}`];
        return `<td><span class="sc-r ${cls(o)}">${pct(o)}</span><span class="fr-sub">${o ? `${o.apos}/${o.calls}コール` : "記録なし"}</span><span class="fr-sub">見込み ${ex != null ? (Math.round(ex * 1000) / 10).toFixed(1) + "%" : "—"}・残り ${rem.toLocaleString()}</span></td>`; }).join("") + `</tr>`;
    box.innerHTML = `<div style="overflow-x:auto"><table class="fr-t seg-t"><tr><th class="fr-name">枠 ＼ ステージ</th>${bs.map((b) => `<th>${esc(b)}</th>`).join("")}</tr>${row("new", "新規リスト")}${row("past", "過去リスト")}</table></div>
      <p class="note" style="margin-top:6px">色：緑 3%以上・黄 1〜3%・赤 1%未満。見込み＝実績を枠全体の値に寄せてならしたもの（コールが少ない所ほど枠の値に近い）。残り＝今かけられるリードの数。かけた時点のステージは、10/5より前の記録は前の結果から推し量っています。</p>`;
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message || "")}</div>`; }
}
// 新規リストから毎日増えるナーチャリング（直近30日）
async function loadNurtureInflow() {
  const box = $("frInflow"); if (!box) return;
  try {
    const d = await (await fetch("/api/calls/nurture-inflow?days=30")).json();
    if (d.error) throw new Error(d.error);
    const t = d.total || {};
    const per = (a, b) => b ? (Math.round(a / b * 1000) / 10).toFixed(1) + "%" : "—";
    const avg = t.かけた日数 ? (t.ナーチャリング化 / t.かけた日数) : 0;
    const max = Math.max(1, ...d.days.map((x) => x.ナーチャリング化));
    const bars = d.days.map((x) => {
      const h = Math.round(x.ナーチャリング化 / max * 90);
      const weekend = x.dow === "土" || x.dow === "日";
      return `<div class="ni-c${weekend ? " we" : ""}" title="${x.date}（${x.dow}）：ナーチャリング化 ${x.ナーチャリング化}件・コール ${x.コール}・接触 ${x.接触}・アポ ${x.アポ}"><span class="ni-v">${x.ナーチャリング化 || ""}</span><div class="ni-b" style="height:${Math.max(x.ナーチャリング化 ? 3 : 1, h)}px"></div><span class="ni-d">${Number(x.date.slice(8))}</span></div>`;
    }).join("");
    const rows = [...d.days].reverse().filter((x) => x.コール || x.ナーチャリング化).slice(0, 14).map((x) =>
      `<tr><td class="fr-name">${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8))}（${x.dow}）</td><td>${x.コール}</td><td>${x.接触}</td><td>${x.アポ}</td><td class="fr-rate">${x.ナーチャリング化}</td><td>${per(x.ナーチャリング化, x.接触)}</td><td>${per(x.アポ, x.コール)}</td></tr>`).join("");
    box.innerHTML = `
      <div class="fr-kpis">
        <div class="fr-kpi"><div class="fr-kl">1日あたりのナーチャリング化</div><div class="fr-kv" style="color:#185fa5">${(Math.round(avg * 10) / 10).toFixed(1)}<small style="font-size:13px">件</small></div><div class="fr-ks">かけた${t.かけた日数 || 0}日の平均（30日で${(t.ナーチャリング化 || 0).toLocaleString()}件）</div></div>
        <div class="fr-kpi"><div class="fr-kl">接触あたりのナーチャリング化</div><div class="fr-kv">${per(t.ナーチャリング化, t.接触)}</div><div class="fr-ks">${(t.ナーチャリング化 || 0).toLocaleString()} / 接触${(t.接触 || 0).toLocaleString()}</div></div>
        <div class="fr-kpi"><div class="fr-kl">新規リストの接触率</div><div class="fr-kv">${per(t.接触, t.コール)}</div><div class="fr-ks">接触${(t.接触 || 0).toLocaleString()} / ${(t.コール || 0).toLocaleString()}コール</div></div>
        <div class="fr-kpi"><div class="fr-kl">新規リストのアポ率</div><div class="fr-kv" style="color:#0f6e56">${per(t.アポ, t.コール)}</div><div class="fr-ks">アポ${(t.アポ || 0).toLocaleString()} / ${(t.コール || 0).toLocaleString()}コール</div></div>
      </div>
      <div class="ni-chart">${bars}</div>
      <div style="overflow-x:auto;margin-top:8px"><table class="fr-t"><tr><th class="fr-name">日付</th><th>コール</th><th>接触</th><th>アポ</th><th>ナーチャリング化</th><th>接触あたり</th><th>アポ率</th></tr>${rows || '<tr><td colspan="7" class="fr-name">まだ記録がありません。</td></tr>'}</table></div>`;
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// ───────── リードソース別の実績（リスト別と同じ見方。リードソース＝SFのLeadSourceだけ） ─────────
let SRC_GROUP = "";
try { SRC_GROUP = localStorage.getItem("kcSrcGroup") || ""; } catch {}
let _srcItems = [];
function srcRangeQuery() {
  if (LIST_FROM && LIST_TO) return `from=${encodeURIComponent(LIST_FROM)}&to=${encodeURIComponent(LIST_TO)}`;
  return `period=day`;   // リスト別と同じ既定（直近2週間）
}
async function loadSourceStats() {
  const box = $("clStats");
  if (!box) return;
  box.innerHTML = `<div class="note">読み込んでいます…（SFのリードソースを確認しています）</div>`;
  try {
    const d = await (await fetch(`/api/calls/source-funnel?${srcRangeQuery()}${SRC_GROUP ? "&group=" + encodeURIComponent(SRC_GROUP) : ""}`)).json();
    if (d.error) throw new Error(d.error);
    if (statsPeriod !== "source") return;
    const rg = $("stRange"); if (rg) rg.textContent = d.from && d.to ? `${d.from} 〜 ${d.to}` : "";
    const sfwarn = d["SF未接続"] ? `<div class="kc-sfwarn">Salesforceに接続できていないため、リードソース・案件化・KPI・MID・受注が正しく出せません。設定 → Salesforce連携で再連携してください。</div>` : "";
    _srcItems = d.items || [];
    const card = (L, i) => {
      const step = (名, 数, 率) => (名 === "アポ" && Number(数) > 0)
        ? `<div class="fn-step fn-step-link" data-src-apo="${i}" title="押すと、アポが取れた会社の一覧を出します"><b>${数}</b><span>${esc(名)}</span><i>${esc(率 || "")}</i></div>`
        : `<div class="fn-step"><b>${数}</b><span>${esc(名)}</span><i>${esc(率 || "")}</i></div>`;
      return `<div class="kc-listcard src-card" data-src-i="${i}" style="cursor:pointer" title="押すと、グループごとの内訳を出します">
        <div class="kc-listcard-h">${esc(L.source)}<span class="kc-listcard-sum">リード ${L["リード数"] || 0}件｜グループ ${L["グループ数"] || 0}</span>
          <span class="kc-listcard-sum">コール ${L["コール"]}｜接触率 ${esc(L["接触率"])}｜アポ率 ${esc(L["アポ率"])}｜案件化率 ${esc(L["案件化率"])}</span>
        </div>
        <div class="fn-row">
          ${step("コール", L["コール"], "")}
          ${step("接触", L["接触"], L["接触率"])}
          ${step("アポ", L["アポ"], L["アポ率"])}
          ${step("実施", L["実施"], L["実施率"])}
          ${step("案件化", L["案件化"], L["案件化率"])}
          ${step("KPI", L["KPI"], L["KPI率"])}
          ${step("MID", L["MID"], L["MID率"])}
          ${step("受注", L["受注"], L["受注率"])}
        </div>
      </div>`;
    };
    const gopts = [`<option value="">すべてのグループ</option>`]
      .concat((d.groups || []).map((g) => `<option value="${g.id}"${String(g.id) === SRC_GROUP ? " selected" : ""}>${esc(g.name)}</option>`))
      .concat([`<option value="none"${SRC_GROUP === "none" ? " selected" : ""}>（グループ未設定のリスト）</option>`]).join("");
    const 期間欄 = `<div class="kc-fn-range">
        <label>期間 <input type="date" id="sfFrom" value="${esc(LIST_FROM || d.from || "")}" /></label>
        <span>〜</span>
        <label><input type="date" id="sfTo" value="${esc(LIST_TO || d.to || "")}" /></label>
        <button class="pr-b" id="sfApply" type="button">この期間で見る</button>
        <button class="pr-b" id="sfClear" type="button">既定に戻す</button>
        <label style="margin-left:10px">グループ <select id="sfGroup" class="kc-input" style="max-width:220px">${gopts}</select></label>
      </div>`;
    box.innerHTML = sfwarn + 期間欄 + (_srcItems.length
      ? `<div class="kc-listgrid">${_srcItems.map(card).join("")}</div>`
      : `<div class="note">この期間の架電はありません。</div>`) + `<div id="grpDetail"></div>`;
    const ap = $("sfApply"); if (ap) ap.addEventListener("click", () => {
      const f = ($("sfFrom") || {}).value, t = ($("sfTo") || {}).value;
      if (!f || !t) { alert("開始日と終了日を入れてください"); return; }
      LIST_FROM = f; LIST_TO = t;
      try { localStorage.setItem("kcListFrom", f); localStorage.setItem("kcListTo", t); } catch {}
      loadSourceStats();
    });
    const cl = $("sfClear"); if (cl) cl.addEventListener("click", () => {
      LIST_FROM = ""; LIST_TO = "";
      try { localStorage.removeItem("kcListFrom"); localStorage.removeItem("kcListTo"); } catch {}
      loadSourceStats();
    });
    const gs = $("sfGroup"); if (gs) gs.addEventListener("change", () => {
      SRC_GROUP = gs.value;
      try { localStorage.setItem("kcSrcGroup", SRC_GROUP); } catch {}
      loadSourceStats();
    });
    box.querySelectorAll(".src-card").forEach((c) => c.addEventListener("click", () => openSourceGroups(Number(c.dataset.srcI))));
    box.querySelectorAll("[data-src-apo]").forEach((el) => el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openSourceApos(Number(el.dataset.srcApo), d.from, d.to);
    }));
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}
// リードソースの中を、リストのグループごとに見る
function openSourceGroups(i) {
  const box = document.getElementById("grpDetail"); if (!box) return;
  const L = _srcItems[i]; if (!L) return;
  const key = "srcg:" + i;
  if (box.dataset.open === key) { box.innerHTML = ""; box.dataset.open = ""; return; }
  box.dataset.open = key;
  const rows = (L.groups || []).map((g) =>
    `<tr><td class="kc-g-name">${esc(g.group_name)}</td><td class="kc-g-n">${g["コール"]}</td><td class="kc-g-n">${g["接触"]}（${esc(g["接触率"])}）</td><td class="kc-g-n">${g["アポ"]}（${esc(g["アポ率"])}）</td></tr>`).join("");
  box.innerHTML = `<div class="kc-listcard" style="margin-top:12px">
      <div class="kc-listcard-h">${esc(L.source)} のグループ別<button type="button" class="pr-b" id="grpApoClose" style="margin-left:auto">閉じる</button></div>
      <table class="sh-table kc-grid"><tr><th class="kc-g-name">リストのグループ</th><th class="kc-g-h">コール</th><th class="kc-g-h">接触</th><th class="kc-g-h">アポ</th></tr>${rows || `<tr><td colspan="4" class="kc-g-name">ありません。</td></tr>`}</table>
    </div>`;
  const c = $("grpApoClose"); if (c) c.addEventListener("click", () => { box.innerHTML = ""; box.dataset.open = ""; });
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}
// リードソースのアポ：取れた会社の一覧
async function openSourceApos(i, from, to) {
  const box = document.getElementById("grpDetail"); if (!box) return;
  const L = _srcItems[i]; if (!L) return;
  const key = "srca:" + i;
  if (box.dataset.open === key) { box.innerHTML = ""; box.dataset.open = ""; return; }
  box.dataset.open = key;
  box.innerHTML = `<div class="note">アポの内訳を読み込んでいます…</div>`;
  try {
    const qs = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&source=${encodeURIComponent(L.source)}${SRC_GROUP ? "&group=" + encodeURIComponent(SRC_GROUP) : ""}`;
    const d = await (await fetch(`/api/calls/source-apos?${qs}`)).json();
    if (d.error) throw new Error(d.error);
    if (box.dataset.open !== key) return;
    renderApoList(box, `${L.source} のアポ ${d["件数"]}件`, d, true);
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}
// アポ一覧の表（リスト別・リードソース別で共通）
function renderApoList(box, title, d, withGroup) {
  const who = Object.entries(d["獲得者別"] || {}).sort((a, b) => b[1] - a[1])
    .map(([n, c]) => `<span class="kc-apo-who">${esc(n)} <b>${c}</b></span>`).join("");
  const stageChip = (s2) => {
    if (!s2) return `<span class="st-chip none">SFに商談なし</span>`;
    const cls = (/^\s*0?[68]\s*[:：]/.test(s2) || /申込書回収|受注処理完了/.test(s2)) ? "won" : /04/.test(s2) ? "mid" : /03/.test(s2) ? "kpi" : /02/.test(s2) ? "ok" : /01/.test(s2) ? "apo" : "none";
    return `<span class="st-chip ${cls}">${esc(s2)}</span>`;
  };
  const rowsHtml = (d.items || []).map((x) => `<tr>
      <td class="kc-g-n" style="white-space:nowrap">${esc(x["日時"])}</td>
      <td class="kc-g-name">${esc(x["会社"])}${x["担当者"] ? `<div class="ww">${esc(x["担当者"])}</div>` : ""}</td>
      <td class="kc-g-name"><div class="ww" style="margin:0">${withGroup && x["グループ"] ? esc(x["グループ"]) + "／" : ""}${esc(x["リスト"])}</div></td>
      <td class="kc-g-n" style="white-space:nowrap">${esc(x["獲得者"] || "—")}</td>
      <td class="kc-g-n">${x["実施"] ? "実施済み" : "—"}</td>
      <td class="kc-g-n">${stageChip(x["SFステージ"])}</td>
      <td class="kc-g-name"><div class="ww" style="margin:0" title="${esc(x["メモ"] || "")}">${esc(String(x["メモ"] || "").slice(0, 120))}${String(x["メモ"] || "").length > 120 ? "…" : ""}</div></td>
    </tr>`).join("");
  box.innerHTML = `
    <div class="kc-listcard" style="margin-top:12px">
      <div class="kc-listcard-h">${esc(title)}<span class="kc-listcard-sum">${esc(d.from)}〜${esc(d.to)}</span>
        <button type="button" class="pr-b" id="grpApoCsv" style="margin-left:auto"${(d.items || []).length ? "" : " disabled"}>CSVで書き出す</button>
        <button type="button" class="pr-b" id="grpApoClose">閉じる</button></div>
      ${who ? `<div class="kc-apo-whos">獲得者別：${who}</div>` : ""}
      <div style="max-height:480px;overflow:auto">
      <table class="sh-table kc-grid"><tr><th class="kc-g-h">取った日時</th><th class="kc-g-name">会社</th><th class="kc-g-name">${withGroup ? "グループ／リスト" : "リスト"}</th><th class="kc-g-h">獲得者</th><th class="kc-g-h">商談</th><th class="kc-g-h">SFステージ</th><th class="kc-g-name">メモ</th></tr>
      ${rowsHtml || `<tr><td colspan="7" class="kc-g-name">この期間のアポはありません。</td></tr>`}</table>
      </div>
    </div>`;
  const c = $("grpApoClose"); if (c) c.addEventListener("click", () => { box.innerHTML = ""; box.dataset.open = ""; });
  const cv = $("grpApoCsv"); if (cv) cv.addEventListener("click", () => downloadApoCsv(title, d));
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}
// アポ一覧をCSVで書き出す（Excelで開けるようBOM付きUTF-8）
function downloadApoCsv(title, d) {
  const head = ["取った日", "取った時刻", "会社", "担当者", "電話", "グループ", "リスト", "獲得者", "商談", "SFステージ", "メモ"];
  const cell = (v) => {
    const t = String(v == null ? "" : v).replace(/\r?\n/g, " ");
    return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [head.join(",")].concat((d.items || []).map((x) => [
    x["取得日"] || "", String(x["日時"] || "").split(" ")[1] || "",
    x["会社"], x["担当者"], x["電話"], x["グループ"] || "", x["リスト"], x["獲得者"],
    x["実施"] ? "実施済み" : "", x["SFステージ"] || "SFに商談なし", x["メモ"],
  ].map(cell).join(",")));
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const name = `${String(title).replace(/\s*\d+件$/, "").replace(/[\\/:*?"<>|\s]+/g, "_")}_${d.from || ""}_${d.to || ""}.csv`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// アポの内訳：そのグループで期間内にアポが取れた会社の一覧
async function openGroupApos(gid, card) {
  const box = document.getElementById("grpDetail"); if (!box) return;
  const key = "apo:" + gid;
  if (box.dataset.open === key) { box.innerHTML = ""; box.dataset.open = ""; return; }
  box.dataset.open = key;
  box.innerHTML = `<div class="note">アポの内訳を読み込んでいます…</div>`;
  const pickedFrom = LIST_FROM, pickedTo = LIST_TO;
  try {
    let qq = "";
    if (pickedFrom && pickedTo) qq = `?from=${encodeURIComponent(pickedFrom)}&to=${encodeURIComponent(pickedTo)}`;
    else { const rg = ($("stRange") || {}).textContent || ""; const m = rg.match(/(\d{4}-\d{2}-\d{2})\s*〜\s*(\d{4}-\d{2}-\d{2})/); if (m) qq = `?from=${m[1]}&to=${m[2]}`; }
    const d = await (await fetch(`/api/calls/group-apos/${encodeURIComponent(gid)}${qq}`)).json();
    if (d.error) throw new Error(d.error);
    if (box.dataset.open !== key) return;
    const h = card ? ((card.querySelector(".kc-listcard-h") || {}).firstChild || {}).textContent || "" : "";
    renderApoList(box, `${h.trim()} のアポ ${d["件数"]}件`, d, false);
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// グループの内訳（リストごと＋会社ごとのSFステージ）
async function openGroupDetail(gid, card) {
  const box = document.getElementById("grpDetail"); if (!box) return;
  if (box.dataset.open === String(gid)) { box.innerHTML = ""; box.dataset.open = ""; return; }
  box.dataset.open = String(gid);
  box.innerHTML = `<div class="note">内訳を読み込んでいます…</div>`;
  try {
    const qq = (LIST_FROM && LIST_TO) ? `?from=${encodeURIComponent(LIST_FROM)}&to=${encodeURIComponent(LIST_TO)}` : "";
    const d = await (await fetch(`/api/calls/group-detail/${encodeURIComponent(gid)}${qq}`)).json();
    if (d.error) throw new Error(d.error);
    const name = card ? (card.querySelector(".kc-listcard-h") || {}).textContent || "" : "";
    const lists = (d.lists || []).map((L) =>
      `<tr><td class="kc-g-name">${esc(L.list_name)}</td><td class="kc-g-n">${L["コール"]}</td><td class="kc-g-n">${L["接触"]}（${esc(L["接触率"])}）</td><td class="kc-g-n">${L["アポ"]}（${esc(L["アポ率"])}）</td></tr>`).join("");
    const stageChip = (s2) => {
      const cls = (/^\s*0?[68]\s*[:：]/.test(s2) || /申込書回収|受注処理完了/.test(s2)) ? "won" : /04/.test(s2) ? "mid" : /03/.test(s2) ? "kpi" : /02/.test(s2) ? "ok" : /01/.test(s2) ? "apo" : "none";
      return `<span class="st-chip ${cls}">${esc(s2)}</span>`;
    };
    const comps = (d.companies || []).map((c) =>
      `<tr${c["この期間のアポ"] ? ' class="apo-row"' : ""}><td class="kc-g-name">${esc(c["会社"])}${c["この期間のアポ"] ? ' <span class="st-chip apo">アポ</span>' : ""}<div class="ww">${esc(c["リスト"])}</div></td>` +
      `<td class="kc-g-n">${c["コール数"]}</td>` +
      `<td class="kc-g-n">${esc(c["最終結果"] || "—")}<div class="ww">${esc(c["最終日時"] || "")}</div></td>` +
      `<td class="kc-g-n">${c["実施"] ? "実施済み" : "—"}</td>` +
      `<td class="kc-g-n">${stageChip(c["SFステージ"])}</td></tr>`).join("");
    box.innerHTML = `
      <div class="kc-listcard" style="margin-top:12px">
        <div class="kc-listcard-h">${esc(name)} の内訳<span class="kc-listcard-sum">${esc(d.from)}〜${esc(d.to)}</span></div>
        <div class="ai-subh">リストごと</div>
        <table class="sh-table kc-grid"><tr><th class="kc-g-name">リスト</th><th class="kc-g-h">コール</th><th class="kc-g-h">接触</th><th class="kc-g-h">アポ</th></tr>${lists || `<tr><td colspan="4" class="kc-g-name">この期間の架電はありません。</td></tr>`}</table>
        <div class="ai-subh" style="margin-top:10px">会社ごと（SFのステージ）</div>
        <div style="max-height:420px;overflow:auto">
        <table class="sh-table kc-grid"><tr><th class="kc-g-name">会社</th><th class="kc-g-h">コール</th><th class="kc-g-h">最終結果</th><th class="kc-g-h">商談</th><th class="kc-g-h">SFステージ</th></tr>${comps || `<tr><td colspan="5" class="kc-g-name">対象がありません。</td></tr>`}</table>
        </div>
      </div>`;
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// ───────── リストを作る ─────────
async function createList(body) {
  say("clNewStatus", "作っています…");
  try {
    const r = await fetch("/api/calls/lists", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "作れませんでした");
    say("clNewStatus", `「${d.name}」を作りました（${d["件数"]}件${d["重複除外"] ? `／重複を${d["重複除外"]}件外した` : ""}${d["所有者変更"] ? `／所有者を${d["所有者変更"]}件を中澤さんに変更` : ""}）`, 8000);
    if ($("clPaste")) $("clPaste").value = "";
    loadLists();
  } catch (e) { say("clNewStatus", "失敗：" + e.message, 10000); }
}

// 画面ぜんたいでクリックを受け止める（途中で止まっても押せるように）
document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  // 実績カードの見出しを押したら、たたむ・ひらく
  if (t.classList.contains("kc-g-title")) {
    const block = t.closest(".kc-g-block");
    if (block) {
      const collapsed = block.classList.toggle("kc-g-collapsed");
      t.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }
    return;
  }
  if (t.id === "clFromPaste") {
    ev.preventDefault();
    const lines = String($("clPaste").value || "").split(/\r?\n/).filter((l) => l.trim());
    const items = lines.map((l) => {
      const c = l.includes("\t") ? l.split("\t") : l.split(",");
      return { company: (c[0] || "").trim(), person: (c[1] || "").trim(), phone: (c[2] || "").trim() };
    }).filter((y) => y.company || y.phone);
    if (!items.length) { say("clNewStatus", "貼り付けた中身が読めませんでした", 6000); return; }
    createList({ name: $("clNewName").value, items });
  }
  if (t.id === "clStatsReload") { ev.preventDefault(); loadStats(true); }
});

if ($("clList")) {
  $("clList").addEventListener("change", () => {
    const v = $("clList").value;
    listId = v === "all" ? "all" : (Number(v) || 0);
    rememberListId(v);   // 選んだリストを覚える
    callAsMember = "";   // 選び直したら、担当の絞り込みは外す
    loadTable();
  });
}
if ($("clPills")) $("clPills").addEventListener("click", (e) => {
  const sel = $("clList"); if (!sel) return;
  const pinEl = e.target.closest("[data-pin]");
  if (pinEl) { e.stopPropagation(); const v = pinEl.dataset.pin; const p = clPins(); if (p.has(v)) p.delete(v); else p.add(v); clSavePins(p); renderClPills(); return; }
  if (e.target.closest("[data-done-toggle]")) { const box = $("clPills"); box._showDone = !box._showDone; renderClPills(); return; }
  const pick = (v) => { if (!v) return; clCatLast(clCatOf(v), v); if (sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event("change")); } renderClPills(); };
  const lk = e.target.closest("[data-cat-locked]");
  if (lk) { alert(`ほかのリストは、今日 ${_kcGate.need}コールかけると開きます（いま ${_kcGate.calls}コール・あと ${_kcGate.need - _kcGate.calls}）。まずは「今日かける」からかけましょう！`); return; }
  const c = e.target.closest(".cl-cat");
  if (c) {
    const cat = c.dataset.cat;
    if (cat === "today" || cat === "all") return pick(cat);
    // その分け方で前に選んだリスト → 無ければいちばん上のリスト
    const lists = clSortOptions([...sel.options]).filter((o) => clCatOf(o.value) === cat);
    const last = clCatLast(cat);
    return pick((lists.find((o) => o.value === last) || lists[0] || {}).value);
  }
  const bs = e.target.closest("[data-base]"); if (bs) return pick(bs.dataset.base);
  const b = e.target.closest(".cl-pill"); if (!b) return;
  pick(b.dataset.v);
});
if ($("clMine")) $("clMine").addEventListener("change", loadStats);
// 日・週・月の切り替え
if ($("stPeriod")) {
  $("stPeriod").querySelectorAll(".kc-ptab").forEach((b) =>
    b.addEventListener("click", () => {
      statsPeriod = b.dataset.period || "day";
      $("stPeriod").querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b));
      // リスト別・メンバー別の分析・設定管理のときは、全体/個別は効かない
      const off = statsPeriod === "analysis" || statsPeriod === "list" || statsPeriod === "source" || statsPeriod === "frames" || statsPeriod === "admin";
      const sc = $("stScope"); if (sc) sc.style.opacity = off ? "0.4" : "1";
      loadStats();
    }));
}
let statsTop = "dash";   // dash / jisseki / admin / process
if ($("stTop")) {
  $("stTop").querySelectorAll(".kc-ptab").forEach((b) =>
    b.addEventListener("click", () => {
      statsTop = b.dataset.top || "jisseki";
      $("stTop").querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b));
      const showJisseki = statsTop === "jisseki";
      const isDash = statsTop === "dash";
      const sw = $("stScopeWrap"), sp = $("stPeriod"), jw = $("clJissekiWrap"), dw = $("clDashWrap");
      if (sw) sw.style.display = showJisseki ? "" : "none";
      if (sp) sp.style.display = showJisseki ? "" : "none";
      if ($("stGraph")) $("stGraph").style.display = showJisseki ? "" : "none";   // グラフは実績のときだけ
      const acts = document.querySelector("#clJissekiWrap .ap-cfg-actions");
      if (acts) acts.style.display = showJisseki ? "" : "none";   // 読み込み直す・CSVは実績のときだけ
      // 実績・設定・管理・プロセスは、どれも #clStats に描くので枠は出しておく
      if (jw) jw.hidden = isDash;
      if (dw) dw.hidden = !isDash;
      if (isDash) loadDash();
      else if (statsTop === "admin") loadAdmin();
      else if (statsTop === "process") loadProcess();
      else loadStats();
    }));
}
if ($("stScope")) {
  $("stScope").querySelectorAll(".kc-ptab").forEach((b) =>
    b.addEventListener("click", () => {
      statsScope = b.dataset.scope || "all";
      $("stScope").querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b));
      // 取得済みなら再取得せず即描画（切替を速く）。無ければ取りに行く。
      if (_statsCache[statsPeriod]) renderStats(_statsCache[statsPeriod]); else loadStats();
    }));
}

// ===== デイリー目標タブ =====
let _dgMembers = [];
let _dgShiftInit = false;
function dgToday() { const j = new Date(Date.now() + 9 * 3600000); const p = (n) => String(n).padStart(2, "0"); return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())}`; }
function dgFmtH(h) { const r = Math.round(h * 100) / 100; return (Number.isInteger(r) ? String(r) : r.toFixed(1).replace(/\.0$/, "")) + "h"; }
function dgGenText() {
  // インサイド：稼働時間・想定コール・必要アポ率・目標／セールス：架電時間と目標だけ
  const lines = [];
  const ins = _dgMembers.filter((m) => m.role !== "sales"), sal = _dgMembers.filter((m) => m.role === "sales");
  let iH = 0, iC = 0, iT = 0, sH = 0, sT = 0;
  if (ins.length) {
    lines.push("【インサイド】");
    for (const m of ins) { const t = Math.max(0, parseInt(m.target, 10) || 0); const c = Math.round(m.hours * 20); const r = c > 0 ? (t / c * 100) : 0; lines.push(`${m.name}：${dgFmtH(m.hours)} / ${c}コール / ${r.toFixed(2)}%（目標${t}件）`); iH += m.hours; iC += c; iT += t; }
    lines.push(`小計：${dgFmtH(iH)} / ${iC}コール / ${(iC > 0 ? iT / iC * 100 : 0).toFixed(2)}%（目標${iT}件）`);
  }
  if (sal.length) {
    if (lines.length) lines.push("");
    lines.push("【セールス】");
    for (const m of sal) { const t = Math.max(0, parseInt(m.target, 10) || 0); lines.push(`${m.name}：架電${dgFmtH(m.hours)}（目標${t}件）`); sH += m.hours; sT += t; }
    lines.push(`小計：架電${dgFmtH(sH)}（目標${sT}件）`);
  }
  lines.push("------------------------------------");
  lines.push(`合計：目標${iT + sT}件（インサイド${iT}件・セールス${sT}件）`);
  return lines.join("\n");
}
function dgRenderText() { const el = $("dgText"); if (el) el.textContent = dgGenText(); }
// デイリー目標をChatに送り直す
document.addEventListener("click", async (e) => {
  const b = e.target && e.target.closest && e.target.closest("#dgNotify"); if (!b) return;
  const date = ($("dgDate") && $("dgDate").value) || dgToday();
  if (!confirm(`${date} のデイリー目標を、今の時間・目標でChatに送り直します。よろしいですか？\n\n${dgGenText()}`)) return;
  b.disabled = true; const t0 = b.textContent; b.textContent = "送っています…";
  try {
    const r = await fetch("/api/daily/notify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || "送れませんでした");
    b.textContent = "送りました";
    setTimeout(() => { b.textContent = t0; b.disabled = false; }, 2500);
  } catch (err) { alert(err.message); b.textContent = t0; b.disabled = false; }
});
// セールスの架電時間をカレンダーから読み直す
document.addEventListener("click", async (e) => {
  const b = e.target && e.target.closest && e.target.closest("#dgReread"); if (!b) return;
  const date = ($("dgDate") && $("dgDate").value) || dgToday();
  if (!confirm(`${date} のセールスの架電時間を、カレンダーから読み直します（手で直した時間は消えます）。よろしいですか？`)) return;
  b.disabled = true; const t0 = b.textContent; b.textContent = "読み直しています…";
  try {
    const r = await fetch("/api/daily/reread", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ date }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || "読み直せませんでした");
    await loadDailyGoal();
    if (!(d.sales || []).length) alert("カレンダーからセールスの予定が読めませんでした。");
  } catch (err) { alert(err.message); }
  finally { b.disabled = false; b.textContent = t0; }
});
async function loadDailyGoal() {
  const dEl = $("dgDate"); if (dEl && !dEl.value) dEl.value = dgToday();
  const date = (dEl && dEl.value) || dgToday();
  const wrap = $("dgTableWrap"); if (wrap) wrap.innerHTML = '<div class="note">読み込んでいます…</div>';
  let d; try { d = await (await fetch("/api/daily/working?date=" + encodeURIComponent(date))).json(); } catch { if (wrap) wrap.innerHTML = '<div class="note">読み込めませんでした</div>'; return; }
  _dgMembers = (d.members || []).map((m) => ({ name: m.name, role: m.role, hours: m.hours, target: m.target || 0 }));
  const rEl = $("dgRate"); if (rEl && d.rate != null && document.activeElement !== rEl) rEl.value = d.rate;
  if (!_dgMembers.length) { if (wrap) wrap.innerHTML = '<div class="note">この日の稼働メンバーがいません（インサイド＝出勤シフト、セールス＝カレンダーから算出）。</div>'; dgRenderText(); return; }
  const roleLbl = (r) => r === "sales" ? "セールス" : "インサイド";
  let html = '<table class="kc-table"><thead><tr><th>メンバー</th><th>区分</th><th>稼働・架電時間</th><th>アポ目標</th><th>想定コール</th><th>必要アポ率</th></tr></thead><tbody>';
  _dgMembers.forEach((m, i) => {
    const c = Math.round(m.hours * 20); const r = c > 0 ? ((m.target || 0) / c * 100) : 0;
    const sales = m.role === "sales";   // セールスは架電時間とアポ目標だけ（コール数・アポ率は出さない）
    html += `<tr><td>${esc(m.name)}</td><td>${roleLbl(m.role)}</td>` +
      `<td><input type="number" step="0.5" min="0" class="kc-input dg-h" data-i="${i}" value="${m.hours}" style="width:64px" />h</td>` +
      `<td><input type="number" min="0" class="kc-input dg-t" data-i="${i}" value="${m.target || 0}" style="width:72px" /></td>` +
      (sales ? `<td class="dg-na">—</td><td class="dg-na">—</td></tr>` : `<td class="dg-calls">${c}</td><td class="dg-rate">${r.toFixed(2)}%</td></tr>`);
  });
  html += "</tbody></table>";
  if (wrap) wrap.innerHTML = html;
  const dgUpdateRow = (tr, i) => {
    const m = _dgMembers[i]; const c = Math.round(m.hours * 20); const r = c > 0 ? ((m.target || 0) / c * 100) : 0;
    const cc = tr.querySelector(".dg-calls"); if (cc) cc.textContent = c;
    const rc = tr.querySelector(".dg-rate"); if (rc) rc.textContent = r.toFixed(2) + "%";
    dgRenderText();
  };
  wrap.querySelectorAll(".dg-h").forEach((inp) => {
    inp.addEventListener("input", () => {
      const i = +inp.dataset.i; const v = Math.max(0, parseFloat(inp.value) || 0); _dgMembers[i].hours = v;
      dgUpdateRow(inp.closest("tr"), i);
    });
    inp.addEventListener("change", () => {
      const i = +inp.dataset.i;
      fetch("/api/daily/hours", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ who: _dgMembers[i].name, date, hours: _dgMembers[i].hours }) }).catch(() => {});
    });
  });
  wrap.querySelectorAll(".dg-t").forEach((inp) => {
    inp.addEventListener("input", () => {
      const i = +inp.dataset.i; const v = Math.max(0, parseInt(inp.value, 10) || 0); _dgMembers[i].target = v;
      dgUpdateRow(inp.closest("tr"), i);
    });
    inp.addEventListener("change", () => {
      const i = +inp.dataset.i;
      fetch("/api/daily/target", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ who: _dgMembers[i].name, date, target: _dgMembers[i].target }) }).catch(() => {});
    });
  });
  dgRenderText();
}
async function dgLoadShiftMembers() { /* 出勤管理は独立ページ(出勤カレンダー)へ移設 */ }
if ($("dgReload")) $("dgReload").addEventListener("click", loadDailyGoal);
if ($("dgDate")) $("dgDate").addEventListener("change", loadDailyGoal);
if ($("dgRate")) $("dgRate").addEventListener("change", async () => {
  const r = parseFloat($("dgRate").value); if (!isFinite(r) || r < 0) return;
  try { await fetch("/api/daily/avg-rate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rate: r }) }); } catch {}
  loadDailyGoal(); // 手入力していない人の目標を新しい率で自動再計算
});
if ($("dgCopy")) $("dgCopy").addEventListener("click", () => { navigator.clipboard.writeText(dgGenText()).then(() => { const s = $("dgCopySt"); if (s) { s.textContent = "コピーしました"; setTimeout(() => (s.textContent = ""), 1500); } }).catch(() => {}); });

// ===== 出勤管理（インサイド稼働カレンダー・独立ページ p=shifts） =====
let _scY = null, _scM = null;
let _scInterns = [];
let _scShifts = {};   // day -> [{email,name,start_min,end_min}]（予定）
let _scCalls = {};    // email|day -> {first_min,last_min,cnt}（架電記録）
let _scHol = {};      // day -> 名称（祝日・土日・休業日）
function scInit() { const j = new Date(Date.now() + 9 * 3600000); _scY = j.getUTCFullYear(); _scM = j.getUTCMonth(); }
function scHM(v) { return v == null ? "" : `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`; }
function scHm2m(v) { if (!/^\d{1,2}:\d{2}$/.test(String(v || ""))) return null; const [h, mm] = String(v).split(":").map(Number); return h * 60 + mm; }
function scTodayStr() { const j = new Date(Date.now() + 9 * 3600000); const p = (n) => String(n).padStart(2, "0"); return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())}`; }
function scWorkH(s, e) { if (s == null || e == null || e <= s) return 0; const lunch = Math.max(0, Math.min(e, 780) - Math.max(s, 720)); const h = (e - s - lunch) / 60; return h < 1 ? 0 : Math.round(h * 100) / 100; }
function scRound30(m) { return Math.round(m / 30) * 30; }   // 10:10→10:00 / 10:15→10:30 / 17:45→18:00
function scActual(email, ds) { const c = _scCalls[`${String(email).toLowerCase()}|${ds}`]; if (!c || !c.cnt || c.first_min == null || c.last_min == null) return null; return { start: Math.max(0, scRound30(c.first_min)), end: Math.min(1440, scRound30(c.last_min)), cnt: c.cnt }; }
let _scCanEdit = null;   // 出勤管理を追加・編集できるか（セールス・管理者だけ）
async function loadShiftCal() {
  if (_scY == null) scInit();
  if (_scCanEdit == null) { try { _scCanEdit = !!((await (await fetch("/api/inside-shifts/can-edit")).json()) || {}).canEdit; } catch { _scCanEdit = false; } }
  ["scBulk", "scPdf", "scShiftLink"].forEach((id) => { const el = $(id); if (el) el.hidden = !_scCanEdit; });
  { const lb = $("scLabel"); if (lb && !_scCanEdit && !lb.dataset.ro) { lb.dataset.ro = "1"; lb.insertAdjacentHTML("afterend", '<span class="sc-ro">見るだけ（追加・編集はセールスだけ）</span>'); } }
  const cal = $("scCal"); if (cal) cal.innerHTML = '<div class="note">読み込んでいます…</div>';
  if (!_scInterns.length) { try { const arr = await (await fetch("/api/interns")).json(); _scInterns = (Array.isArray(arr) ? arr : []).filter((x) => String(x.name || "").replace(/[\s　]/g, "") !== "田中欽也"); } catch {} }
  const p = (n) => String(n).padStart(2, "0");
  const last = new Date(Date.UTC(_scY, _scM + 1, 0)).getUTCDate();
  const from = `${_scY}-${p(_scM + 1)}-01`, to = `${_scY}-${p(_scM + 1)}-${p(last)}`;
  _scShifts = {}; _scCalls = {}; _scHol = {};
  try {
    const d = await (await fetch(`/api/inside-shifts?from=${from}&to=${to}`)).json();
    for (const s of (d.shifts || [])) { if (s.start_min == null && !s.absent) continue; (_scShifts[s.day] = _scShifts[s.day] || []).push(s); }
    for (const c of (d.calls || [])) { _scCalls[`${String(c.caller).toLowerCase()}|${c.day}`] = { first_min: scHm2m(c.first_hm), last_min: scHm2m(c.last_hm), cnt: c.cnt }; }
    _scHol = d.holidays || {};
  } catch {}
  renderShiftCal();
}
function renderShiftCal() {
  const cal = $("scCal"); if (!cal) return;
  const lbl = $("scLabel"); if (lbl) lbl.textContent = `${_scY}年${_scM + 1}月`;
  const p = (n) => String(n).padStart(2, "0");
  const startDow = new Date(Date.UTC(_scY, _scM, 1)).getUTCDay();
  const last = new Date(Date.UTC(_scY, _scM + 1, 0)).getUTCDate();
  const today = scTodayStr();
  const wd = ["日", "月", "火", "水", "木", "金", "土"];
  const totals = {};
  const nameOf = (em) => { const it = _scInterns.find((x) => String(x.email).toLowerCase() === em); return (it && it.name) || em; };
  let html = '<div class="sc-grid"><div class="sc-row sc-head">' + wd.map((w, i) => `<div class="sc-hcell${i === 0 ? " sc-sun" : i === 6 ? " sc-sat" : ""}">${w}</div>`).join("") + "</div>";
  let day = 1 - startDow;
  while (day <= last) {
    html += '<div class="sc-row">';
    for (let c = 0; c < 7; c++, day++) {
      if (day < 1 || day > last) { html += '<div class="sc-cell sc-empty"></div>'; continue; }
      const ds = `${_scY}-${p(_scM + 1)}-${p(day)}`;
      const hol = _scHol[ds]; const isWeekend = c === 0 || c === 6;
      const plans = {}; for (const s of (_scShifts[ds] || [])) plans[String(s.email).toLowerCase()] = s;
      const emails = new Set(Object.keys(plans));
      for (const it of _scInterns) { const em = String(it.email).toLowerCase(); if (scActual(em, ds)) emails.add(em); }
      let tags = "";
      for (const em of emails) {
        const act = scActual(em, ds); const plan = plans[em]; const nm = (plan && plan.name) || nameOf(em);
        if (String(nm).replace(/[\s　]/g, "") === "田中欽也") continue;   // セールスは出勤管理から除外
        totals[em] = totals[em] || { name: nm, actualH: 0, planH: 0, days: 0, futureH: 0 };
        if (plan && plan.start_min != null && !plan.absent) totals[em].planH += scWorkH(plan.start_min, plan.end_min);
        if (plan && plan.absent && !act) {
          tags += `<span class="sc-tag sc-tag-abs" title="手で欠勤にしました">${esc(nm)} 欠勤</span>`;
        } else if (act) {
          tags += `<span class="sc-tag sc-tag-act">${esc(nm)} ${scHM(act.start)}-${scHM(act.end)}</span>`;
          totals[em].actualH += scWorkH(act.start, act.end); totals[em].days += 1;
        } else if (plan && ds < today) {
          tags += `<span class="sc-tag sc-tag-abs">${esc(nm)} 欠勤</span>`;
        } else if (plan && plan.start_min != null) {
          tags += `<span class="sc-tag sc-tag-plan">${esc(nm)} ${scHM(plan.start_min)}-${scHM(plan.end_min)}</span>`;
          totals[em].futureH += scWorkH(plan.start_min, plan.end_min);   // これから稼働する（灰色）の時間
        }
      }
      const cellCls = ["sc-cell", c === 0 ? "sc-sun" : "", c === 6 ? "sc-sat" : "", (hol || isWeekend) ? "sc-holiday" : ""].filter(Boolean).join(" ");
      html += `<div class="${cellCls}" data-day="${ds}"><div class="sc-dnum">${day}<span class="sc-wd">（${wd[c]}）</span>${hol ? `<span class="sc-holname">${esc(hol)}</span>` : ""}</div><div class="sc-tags">${tags}</div><div class="sc-add">＋追加</div></div>`;
    }
    html += "</div>";
  }
  html += "</div>";
  cal.innerHTML = html;
  if (_scCanEdit) cal.querySelectorAll(".sc-cell[data-day]").forEach((c) => c.addEventListener("click", () => openShiftDay(c.dataset.day)));
  else cal.classList.add("sc-readonly");
  const tw = $("scTotals");
  if (tw) {
    const rows = Object.values(totals).sort((a, b) => (b.planH - a.planH) || (b.actualH - a.actualH));
    // これから稼働する時間（灰色）と、実働＋これから（今月の見込み）。いちばん下に全員の合計
    const h1 = (v) => `${Math.round(v * 10) / 10}h`;
    const sum = rows.reduce((t, r) => ({ planH: t.planH + r.planH, actualH: t.actualH + r.actualH, futureH: t.futureH + (r.futureH || 0), days: t.days + r.days }), { planH: 0, actualH: 0, futureH: 0, days: 0 });
    tw.innerHTML = rows.length
      ? '<div class="sc-tot-h">今月の集計</div><table class="kc-table sc-tot"><thead><tr><th>メンバー</th><th>稼働予定時間</th><th>実働時間（架電記録から推定）</th><th>これからの予定（灰色）</th><th>実働＋これから（今月の見込み）</th><th>出勤日数</th></tr></thead><tbody>'
        + rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${h1(r.planH)}</td><td>${h1(r.actualH)}</td><td class="fut">${h1(r.futureH || 0)}</td><td class="tot">${h1(r.actualH + (r.futureH || 0))}</td><td>${r.days}日</td></tr>`).join("")
        + `<tr class="sum"><td>インターン生の合計（${rows.length}人）</td><td>${h1(sum.planH)}</td><td>${h1(sum.actualH)}</td><td class="fut">${h1(sum.futureH)}</td><td class="tot">${h1(sum.actualH + sum.futureH)}</td><td>${sum.days}日</td></tr>`
        + "</tbody></table>"
      : '<div class="note">この月の出勤（予定・実働）はまだありません。</div>';
  }
}
function openBulkShift() {
  if (document.querySelector(".sc-back")) return;
  const p = (n) => String(n).padStart(2, "0");
  const last = new Date(Date.UTC(_scY, _scM + 1, 0)).getUTCDate();
  const startDow = new Date(Date.UTC(_scY, _scM, 1)).getUTCDay();
  const wd = ["日", "月", "火", "水", "木", "金", "土"];
  const memChips = _scInterns.map((it) => `<button type="button" class="sc-chip" data-em="${esc(it.email)}" data-name="${esc(it.name || "")}">${esc(it.name || it.email)}</button>`).join("");
  const back = document.createElement("div"); back.className = "sc-back";
  back.innerHTML = `<div class="sc-modal sc-modal-lg"><div class="sc-mh"><span>${_scM + 1}月にまとめて出勤を入れる</span><button type="button" class="sc-x">×</button></div>
    <div class="sc-mbody">
      <div class="sc-bl">メンバー（複数選べます）<button type="button" class="btn ghost sc-allmem" style="margin-left:8px">全員</button></div>
      <div class="sc-chips" id="scMemChips">${memChips || '<span class="note">インサイド未登録</span>'}</div>
      <div class="sc-bl" style="margin-top:12px">時間</div>
      <div><input type="time" class="sc-bs" value="10:00" /> 〜 <input type="time" class="sc-be" value="18:00" /></div>
      <div class="sc-bl" style="margin-top:12px">日を選ぶ<span class="note" style="margin-left:8px">ドラッグ／タップで選択（土日祝は薄め）</span>
        <button type="button" class="btn ghost sc-selwk" style="margin-left:8px">平日を全選択</button>
        <button type="button" class="btn ghost sc-selclr">クリア</button>
      </div>
      <div class="sc-bcal" id="scBCal"></div>
      <div class="sc-preview" id="scPrev2"></div>
    </div>
    <div class="sc-mact"><button type="button" class="btn ghost sc-cancel">閉じる</button><button type="button" class="btn sc-save">この内容で入れる</button></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  back.querySelector(".sc-x").addEventListener("click", close);
  back.querySelector(".sc-cancel").addEventListener("click", close);

  const selected = new Set();
  const bcal = back.querySelector("#scBCal");
  const selMem = () => [...back.querySelectorAll(".sc-chip.on")].map((c) => ({ email: c.dataset.em, name: c.dataset.name }));
  const updatePrev = () => {
    const m = selMem().length, d = selected.size;
    const el = back.querySelector("#scPrev2");
    el.textContent = (m && d) ? `対象：${d}日 × ${m}名 → ${d * m}件 入れます` : "メンバーと日を選んでください";
    el.className = "sc-preview" + ((m && d) ? " sc-preview-on" : "");
  };
  const buildCal = () => {
    let html = '<div class="sc-bgrid"><div class="sc-brow sc-bhead">' + wd.map((w, i) => `<div class="sc-bhcell${i === 0 ? " sc-sun" : i === 6 ? " sc-sat" : ""}">${w}</div>`).join("") + "</div>";
    let day = 1 - startDow;
    while (day <= last) {
      html += '<div class="sc-brow">';
      for (let c = 0; c < 7; c++, day++) {
        if (day < 1 || day > last) { html += '<div class="sc-bcell sc-bempty"></div>'; continue; }
        const ds = `${_scY}-${p(_scM + 1)}-${p(day)}`; const hol = _scHol[ds]; const wk = c === 0 || c === 6 || hol;
        html += `<div class="sc-bcell${wk ? " sc-bwk" : ""}${selected.has(ds) ? " sc-bsel" : ""}" data-day="${ds}">${day}${hol ? `<span class="sc-bhol">${esc(hol)}</span>` : ""}</div>`;
      }
      html += "</div>";
    }
    html += "</div>";
    bcal.innerHTML = html;
  };
  buildCal();
  // ドラッグ／タップで選択（Pointer Events で mouse・touch 両対応）
  let dragging = false, dragMode = true;
  const cellAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest ? el.closest(".sc-bcell[data-day]") : null; };
  const applyCell = (c) => { if (!c) return; const ds = c.dataset.day; if (dragMode) selected.add(ds); else selected.delete(ds); c.classList.toggle("sc-bsel", selected.has(ds)); };
  bcal.addEventListener("pointerdown", (e) => { const c = cellAt(e.clientX, e.clientY); if (!c) return; dragging = true; dragMode = !selected.has(c.dataset.day); applyCell(c); updatePrev(); e.preventDefault(); });
  bcal.addEventListener("pointermove", (e) => { if (!dragging) return; const c = cellAt(e.clientX, e.clientY); if (c) { applyCell(c); updatePrev(); } });
  window.addEventListener("pointerup", () => { dragging = false; }, { once: false });
  // メンバー・時間・クイック
  back.querySelectorAll(".sc-chip").forEach((c) => c.addEventListener("click", () => { c.classList.toggle("on"); updatePrev(); }));
  back.querySelector(".sc-allmem").addEventListener("click", () => { const chips = back.querySelectorAll(".sc-chip"); const allOn = [...chips].every((c) => c.classList.contains("on")); chips.forEach((c) => c.classList.toggle("on", !allOn)); updatePrev(); });
  back.querySelector(".sc-selwk").addEventListener("click", () => {
    for (let dd = 1; dd <= last; dd++) { const ds = `${_scY}-${p(_scM + 1)}-${p(dd)}`; const dow = new Date(Date.UTC(_scY, _scM, dd)).getUTCDay(); if (dow !== 0 && dow !== 6 && !_scHol[ds]) selected.add(ds); }
    buildCal(); updatePrev();
  });
  back.querySelector(".sc-selclr").addEventListener("click", () => { selected.clear(); buildCal(); updatePrev(); });
  updatePrev();
  back.querySelector(".sc-save").addEventListener("click", async () => {
    const members = selMem(); const days = [...selected];
    const s = scHm2m(back.querySelector(".sc-bs").value), e = scHm2m(back.querySelector(".sc-be").value);
    if (!members.length) { alert("メンバーを選んでください"); return; }
    if (!days.length) { alert("日を選んでください"); return; }
    if (s == null || e == null || e <= s) { alert("時間を正しく入れてください"); return; }
    const shifts = [];
    for (const m of members) for (const day of days) shifts.push({ email: m.email, name: m.name, day, start_min: s, end_min: e });
    if (!(await scPostShifts(shifts))) return;
    close(); loadShiftCal();
  });
}
// 出勤（予定）を保存する。失敗しても黙って閉じていたので「入れたのに登録されていない」になっていた（2026-11-30 田中さん）。
//   断られた・通らなかったときは理由を出して、画面は閉じない。保存のあとは読み直して、入れた分が本当に入ったかも確かめる
async function scPostShifts(shifts) {
  let r, d = {};
  try { r = await fetch("/api/inside-shifts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ shifts }) }); d = await r.json().catch(() => ({})); }
  catch (e) { alert(`保存できませんでした（つながりませんでした）。\n時間をおいてもう一度「保存」を押してください。`); return false; }
  if (!r.ok || !d.ok) { alert(`保存できませんでした：${d.error || `エラー ${r.status}`}\n入れた内容はそのままなので、もう一度「保存」を押してください。`); return false; }
  //   入れた分が入ったか、読み直して確かめる
  try {
    const want = shifts.filter((x) => x.start_min != null && x.end_min != null);
    if (want.length) {
      const days = want.map((x) => x.day).sort();
      const g = await (await fetch(`/api/inside-shifts?from=${days[0]}&to=${days[days.length - 1]}&_=${Date.now()}`, { cache: "no-store" })).json();
      const have = new Set((g.shifts || []).filter((x) => x.start_min != null).map((x) => `${String(x.email).toLowerCase()}|${x.day}|${x.start_min}|${x.end_min}`));
      const miss = want.filter((x) => !have.has(`${String(x.email).toLowerCase()}|${x.day}|${x.start_min}|${x.end_min}`));
      if (miss.length) { alert(`${miss.length}件が登録されていませんでした（${miss.slice(0, 5).map((x) => `${x.name || x.email} ${x.day}`).join("、")}${miss.length > 5 ? " ほか" : ""}）。\nもう一度「保存」を押してください。続くときは田中に知らせてください。`); return false; }
    }
  } catch {}
  return true;
}
function openShiftDay(ds) {
  if (document.querySelector(".sc-back")) return;
  const cur = {}, absMap = {}; for (const s of (_scShifts[ds] || [])) { const k0 = String(s.email).toLowerCase(); if (s.start_min != null) cur[k0] = { s: s.start_min, e: s.end_min }; if (s.absent) absMap[k0] = true; }
  const back = document.createElement("div"); back.className = "sc-back";
  const rows = _scInterns.map((it) => {
    const em = String(it.email).toLowerCase(); const on = cur[em] != null;
    const st = on ? scHM(cur[em].s) : "10:00", en = on ? scHM(cur[em].e) : "18:00";
    const act = scActual(em, ds);
    const actLbl = act ? `<span class="sc-act">実績 ${scHM(act.start)}-${scHM(act.end)}（${act.cnt}件）</span>` : "";
    const ab = !!(absMap[em]);
    return `<label class="sc-mrow"><input type="checkbox" class="sc-on" data-em="${esc(em)}" data-name="${esc(it.name || "")}" ${on ? "checked" : ""}/> <span class="sc-mname">${esc(it.name || em)}</span><span class="sc-times"><input type="time" class="sc-s" value="${st}"/> 〜 <input type="time" class="sc-e" value="${en}"/></span><span class="sc-absw" title="休むと分かったら、その日が来る前でも欠勤にできます"><input type="checkbox" class="sc-abs" ${ab ? "checked" : ""}/>欠勤</span>${actLbl}</label>`;
  }).join("");
  back.innerHTML = `<div class="sc-modal"><div class="sc-mh"><span>${ds} の出勤（予定）</span><button type="button" class="sc-x" aria-label="閉じる">×</button></div><div class="sc-mbody">${rows || '<div class="note">インサイドが登録されていません（設定→メンバー管理で役割インサイドに）。</div>'}</div><div class="sc-mact"><button type="button" class="btn ghost sc-cancel">閉じる</button><button type="button" class="btn sc-save">保存</button></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  back.querySelector(".sc-x").addEventListener("click", close);
  back.querySelector(".sc-cancel").addEventListener("click", close);
  //   時間を入れたのに出勤のチェックを付け忘れると、保存で消えていた。時間を変えたら、その人のチェックを自動で付ける（2026-11-30）
  back.querySelectorAll(".sc-mrow").forEach((r) => r.querySelectorAll(".sc-s,.sc-e").forEach((t) => t.addEventListener("change", () => { const c = r.querySelector(".sc-on"); if (c && !c.checked) c.checked = true; const a = r.querySelector(".sc-abs"); if (a && a.checked) a.checked = false; })));
  //   前に「欠席」にした日に時間を入れ直しても、欠席のチェックが残って「お休み」のままだった（2026-11-30 田中さん「菅原だけが反映されていない」）。出勤のチェックを付けたら欠席は外す
  back.querySelectorAll(".sc-mrow .sc-on").forEach((c) => c.addEventListener("change", () => { if (!c.checked) return; const a = c.closest(".sc-mrow").querySelector(".sc-abs"); if (a && a.checked) a.checked = false; }));
  back.querySelector(".sc-save").addEventListener("click", async () => {
    const shifts = [...back.querySelectorAll(".sc-mrow")].map((r) => {
      const on = r.querySelector(".sc-on").checked; const em = r.querySelector(".sc-on").dataset.em; const nm = r.querySelector(".sc-on").dataset.name;
      const s = scHm2m(r.querySelector(".sc-s").value), e = scHm2m(r.querySelector(".sc-e").value);
      return { email: em, name: nm, day: ds, start_min: on ? s : null, end_min: on ? e : null, absent: r.querySelector(".sc-abs").checked };
    });
    //   出勤にしたのに時間が入っていない人がいたら、保存しない（2026-11-30 田中さん「時間が入力されていなかったら保存できないように」）
    const noTime = [...back.querySelectorAll(".sc-mrow")].filter((r) => r.querySelector(".sc-on").checked && (() => { const a = scHm2m(r.querySelector(".sc-s").value), b = scHm2m(r.querySelector(".sc-e").value); return a == null || b == null || b <= a; })());
    if (noTime.length) { alert(`時間が入っていない人がいます：${noTime.map((r) => r.querySelector(".sc-on").dataset.name).join("・")}\n始まりと終わりの時間を入れてから保存してください。`); return; }
    if (!(await scPostShifts(shifts))) return;
    close(); loadShiftCal();
  });
}
if ($("scPrev")) $("scPrev").addEventListener("click", () => { if (_scY == null) scInit(); _scM--; if (_scM < 0) { _scM = 11; _scY--; } loadShiftCal(); });
if ($("scNext")) $("scNext").addEventListener("click", () => { if (_scY == null) scInit(); _scM++; if (_scM > 11) { _scM = 0; _scY++; } loadShiftCal(); });
if ($("scToday")) $("scToday").addEventListener("click", () => { scInit(); loadShiftCal(); });
if ($("scBulk")) $("scBulk").addEventListener("click", openBulkShift);
// 出勤カレンダーのPDFから取り込む：読み取り → 一覧で確認・直す → 取り込む
if ($("scPdf")) $("scPdf").addEventListener("click", () => { const f = $("scPdfFile"); if (f) { f.value = ""; f.click(); } });
// 勤怠をPDFに書き出す：表示している月の、人ごとの勤怠表（日付・予定・実績（架電記録から推定）・実働時間・欠勤）と、全員のまとめ。
// 印刷用の画面を開いて、そのまま「PDFに保存」できるようにする（日本語の字もそのまま出る）。
//   1枚目＝出勤カレンダー、2枚目＝まとめ（人ごとの時間の合計）を、はじめから出す（2026-12-01 田中さん「時間の合計のやつも2枚目ででるように」）
function scExportPdf() {
  const p = (n) => String(n).padStart(2, "0");
  const last = new Date(Date.UTC(_scY, _scM + 1, 0)).getUTCDate();
  const today = scTodayStr();
  const wd = ["日", "月", "火", "水", "木", "金", "土"];
  const people = new Map();   // email → name
  for (const it of _scInterns) people.set(String(it.email).toLowerCase(), it.name || it.email);
  for (const list of Object.values(_scShifts)) for (const sft of list) { const em = String(sft.email).toLowerCase(); if (!people.has(em)) people.set(em, sft.name || em); }
  const rowsOf = (em) => {
    const rows = []; let days = 0, hours = 0, planH = 0, absent = 0;
    for (let d = 1; d <= last; d++) {
      const ds = `${_scY}-${p(_scM + 1)}-${p(d)}`;
      const dow = new Date(Date.UTC(_scY, _scM, d)).getUTCDay();
      const plan = (_scShifts[ds] || []).find((x) => String(x.email).toLowerCase() === em) || null;
      const act = scActual(em, ds);
      const h = act ? scWorkH(act.start, act.end) : 0;
      const ph = plan ? scWorkH(plan.start_min, plan.end_min) : 0;
      // 欠勤＝前もって欠勤にした日か、もう終わった日（昨日まで）に予定があって架電が無い日。今日はまだ出勤してくるかもしれないので予定のまま（2026-11-06 田中さん）
      const isAbsent = !!(plan && !act && (plan.absent || ds < today));
      if (!plan && !act) continue;
      if (act && h > 0) { days++; hours += h; }
      planH += ph; if (isAbsent) absent++;
      rows.push(`<tr class="${dow === 0 ? "sun" : dow === 6 ? "sat" : ""}${isAbsent ? " ab" : ""}"><td>${_scM + 1}/${d}（${wd[dow]}）${_scHol[ds] && !/土|日/.test(_scHol[ds]) ? `<small>${esc(_scHol[ds])}</small>` : ""}</td>
        <td>${plan ? `${scHM(plan.start_min)}〜${scHM(plan.end_min)}` : "-"}</td>
        <td>${act ? `${scHM(act.start)}〜${scHM(act.end)}` : (isAbsent ? "欠勤" : "-")}</td>
        <td class="n">${act ? `${act.cnt}件` : "-"}</td>
        <td class="n">${h ? `${h}h` : "-"}</td></tr>`);
    }
    return { rows, days, hours: Math.round(hours * 100) / 100, planH: Math.round(planH * 100) / 100, absent };
  };
  const list = [...people.entries()].map(([em, name]) => ({ em, name, ...rowsOf(em) })).filter((x) => x.rows.length)
    .sort((a, b) => b.hours - a.hours || String(a.name).localeCompare(String(b.name), "ja"));
  if (!list.length) { alert("この月の出勤の予定・記録がありません"); return; }
  const month = `${_scY}年${_scM + 1}月`;
  const made = new Date(Date.now() + 9 * 3600000);
  const madeStr = `${made.getUTCFullYear()}/${made.getUTCMonth() + 1}/${made.getUTCDate()} ${p(made.getUTCHours())}:${p(made.getUTCMinutes())}`;
  const sum = `<section class="pg"><h1>勤怠表（まとめ）　${month}</h1><div class="sub">作成：${madeStr}　実績は架電記録から推定（最初〜最後の架電を30分単位に丸め、昼休み12:00〜13:00を除く。1時間未満は0）</div>
    <table><thead><tr><th>メンバー</th><th class="n">出勤日数</th><th class="n">実働時間</th><th class="n">予定の時間</th><th class="n">欠勤</th></tr></thead><tbody>
    ${list.map((x) => `<tr><td>${esc(x.name)}</td><td class="n">${x.days}日</td><td class="n"><b>${x.hours}h</b></td><td class="n">${x.planH}h</td><td class="n">${x.absent ? `${x.absent}日` : "-"}</td></tr>`).join("")}
    <tr class="tot"><td>合計</td><td class="n">${list.reduce((a, x) => a + x.days, 0)}日</td><td class="n">${Math.round(list.reduce((a, x) => a + x.hours, 0) * 100) / 100}h</td><td class="n">${Math.round(list.reduce((a, x) => a + x.planH, 0) * 100) / 100}h</td><td class="n">${list.reduce((a, x) => a + x.absent, 0)}日</td></tr>
    </tbody></table></section>`;
  const pages = list.map((x) => `<section class="pg"><h1>勤怠表　${esc(x.name)}　${month}</h1>
    <div class="sub">出勤 ${x.days}日 ・ 実働 ${x.hours}h ・ 予定 ${x.planH}h${x.absent ? ` ・ 欠勤 ${x.absent}日` : ""}</div>
    <table><thead><tr><th>日付</th><th>予定</th><th>実績（架電記録から）</th><th class="n">架電</th><th class="n">実働時間</th></tr></thead><tbody>${x.rows.join("")}
    <tr class="tot"><td>合計</td><td>${x.planH}h</td><td>${x.days}日</td><td></td><td class="n">${x.hours}h</td></tr></tbody></table></section>`).join("");
  // 月のカレンダー（出勤管理の画面と同じ並び）：日ごとに、出勤する人と時間（緑＝実績・灰＝予定・赤＝欠勤）
  const startDow = new Date(Date.UTC(_scY, _scM, 1)).getUTCDay();
  let calRows = "", dayN = 1 - startDow;
  while (dayN <= last) {
    calRows += "<tr>";
    for (let c = 0; c < 7; c++, dayN++) {
      if (dayN < 1 || dayN > last) { calRows += '<td class="ce"></td>'; continue; }
      const ds = `${_scY}-${p(_scM + 1)}-${p(dayN)}`;
      const hol = _scHol[ds];
      const plans = {}; for (const sft of (_scShifts[ds] || [])) plans[String(sft.email).toLowerCase()] = sft;
      const ems = new Set(Object.keys(plans));
      for (const em of people.keys()) if (scActual(em, ds)) ems.add(em);
      const items = [...ems].map((em) => {
        const plan = plans[em], act = scActual(em, ds);
        const nm = esc(people.get(em) || em);
        // 書き出す当日は、もう出勤した人もまだの人も、全部 灰色で出勤予定の時間を出す（その日はまだ終わっていないので）（2026-11-06 田中さん）
        if (ds === today && plan && !plan.absent) return { k: 1, h: `<div class="ci pl">${nm}<span>${scHM(plan.start_min)}〜${scHM(plan.end_min)}</span></div>` };
        if (act) return { k: 0, h: `<div class="ci act">${nm}<span>${scHM(act.start)}〜${scHM(act.end)}</span></div>` };
        if (plan && (plan.absent || ds < today)) return { k: 2, h: `<div class="ci ab">${nm}<span>欠勤</span></div>` };
        if (plan) return { k: 1, h: `<div class="ci pl">${nm}<span>${scHM(plan.start_min)}〜${scHM(plan.end_min)}</span></div>` };
        return null;
      }).filter(Boolean).sort((a, b) => a.k - b.k);
      calRows += `<td class="${c === 0 ? "csun" : c === 6 ? "csat" : ""}${hol && c !== 0 && c !== 6 ? " chol" : ""}"><div class="cd">${dayN}${hol && !/^(土|日)/.test(hol) ? `<small>${esc(hol)}</small>` : ""}<em>${items.length ? `${items.length}人` : ""}</em></div>${items.map((x) => x.h).join("")}</td>`;
    }
    calRows += "</tr>";
  }
  const calPage = `<section class="pg land"><h1>出勤カレンダー　${month}</h1><div class="sub">緑＝実績（架電記録から推定）／灰＝予定（書き出した当日は全員予定）／赤＝欠勤（前日までに予定があって架電なし）　作成：${madeStr}</div>
    <table class="cal"><thead><tr>${wd.map((x, i) => `<th class="${i === 0 ? "csun" : i === 6 ? "csat" : ""}">${x}</th>`).join("")}</tr></thead><tbody>${calRows}</tbody></table></section>`;
  const w = window.open("", "_blank");
  if (!w) { alert("新しい画面を開けませんでした（ポップアップを許可してください）"); return; }
  w.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>勤怠表_${_scY}-${p(_scM + 1)}</title>
    <style>@page{size:A4;margin:14mm} body{font-family:"Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans JP",sans-serif;color:#1f2a26;margin:0}
    .pg{page-break-after:always;padding:4mm 0} .pg:last-child{page-break-after:auto}
    .pg.land{padding:0} .pg.land:has(~ .pg:not(.hide)){page-break-after:always} .pg.land:not(:has(~ .pg:not(.hide))){page-break-after:auto}
    h1{font-size:17px;margin:0 0 4px;border-bottom:2px solid #0E6B4E;padding-bottom:6px} .sub{font-size:11px;color:#5f6b64;margin:4px 0 10px}
    table{width:100%;border-collapse:collapse;font-size:12px} th{background:#EAF4EF;color:#0d5b47;text-align:left;padding:6px 8px;border:1px solid #cfe0d9}
    td{padding:5px 8px;border:1px solid #dfe8e3} .n{text-align:right} tr.sun td:first-child{color:#c62828} tr.sat td:first-child{color:#1565c0}
    tr.ab td{background:#fdecea} tr.tot td{font-weight:700;background:#f7faf8} small{color:#b3261e;margin-left:6px;font-size:10px}
    @page land{size:A4 landscape;margin:7mm} .land{page:land;width:1080px;margin:0 auto;padding:0}
    table.cal{table-layout:fixed} table.cal th{text-align:center;padding:2px;font-size:11px} table.cal td{vertical-align:top;padding:2px 3px}
    .cd{font-weight:700;font-size:12px;display:flex;align-items:baseline;gap:4px;margin-bottom:2px} .cd small{color:#b3261e;font-size:9px;font-weight:600} .cd em{margin-left:auto;font-style:normal;color:#5f6b64;font-size:9.5px}
    .ci{font-size:9px;line-height:1.25;border-radius:3px;padding:0 3px;margin-top:1px;display:flex;justify-content:space-between;gap:3px;white-space:nowrap;overflow:hidden}
    .ci span{font-variant-numeric:tabular-nums} .ci.act{background:#e1f5ee;color:#085041} .ci.pl{background:#f1f4f2;color:#5f6b64} .ci.ab{background:#fdecea;color:#b3261e}
    th.csun,td.csun .cd{color:#c62828} th.csat,td.csat .cd{color:#1565c0} td.csun,td.csat,td.chol{background:#fafbfa} td.ce{background:#f7f9f8}
    .hide{display:none}
    .bar{position:sticky;top:0;background:#fff;padding:10px;border-bottom:1px solid #dfe8e3;display:flex;gap:10px;align-items:center}
    .bar button{background:#1d9e75;color:#fff;border:0;border-radius:8px;padding:8px 16px;font-weight:700;font-size:14px;cursor:pointer}
    @media print{.bar{display:none}}</style></head><body>
    <div class="bar"><button onclick="print()">PDFに保存する</button>
      <label style="font-size:13px"><input type="checkbox" checked onchange="document.querySelectorAll('.sumpg').forEach((e)=>e.classList.toggle('hide',!this.checked))"> まとめ</label>
      <label style="font-size:13px"><input type="checkbox" onchange="document.querySelectorAll('.perpg').forEach((e)=>e.classList.toggle('hide',!this.checked))"> 人ごとの勤怠表</label>
      <span style="font-size:12px;color:#5f6b64">印刷の画面で「送信先：PDFに保存」を選んでください</span></div>
    ${calPage}${sum.replace('<section class="pg">', '<section class="pg sumpg">')}${pages.split('<section class="pg">').join('<section class="pg perpg hide">')}
    <script>
      // カレンダーをA4横の1ページ（高さ約190mm）に収まるよう縮める
      function fit() { const el = document.querySelector(".land"); if (!el) return; el.style.zoom = 1; const h = el.scrollHeight; el.style.zoom = Math.min(1.25, 700 / h); }
      fit(); window.addEventListener("beforeprint", fit);
      setTimeout(() => print(), 500);
    <\/script></body></html>`);
  w.document.close();
}
if ($("scExport")) $("scExport").addEventListener("click", scExportPdf);
if ($("scPdfFile")) $("scPdfFile").addEventListener("change", async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const btn = $("scPdf"); const label = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "読み取っています…"; }
  try {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("year", String(_scY)); fd.append("month", String(_scM + 1));
    const r = await fetch("/api/inside-shifts/read-file", { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || "読み取れませんでした");
    openShiftImport(d);
  } catch (e) { alert("PDFを読み取れませんでした：" + e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
});
function openShiftImport(d) {
  if (document.querySelector(".sc-back")) return;
  const ym = `${d.year}-${String(d.month).padStart(2, "0")}`;
  const members = d.members || [];
  const items = (d.items || []).map((x, i) => ({ ...x, i, on: !!x.email }));
  const wd = ["日", "月", "火", "水", "木", "金", "土"];
  const memOpts = (sel) => `<option value="">（選んでください）</option>` + members.map((m) => `<option value="${esc(m.email)}"${m.email === sel ? " selected" : ""}>${esc(m.name || m.email)}</option>`).join("");
  const back = document.createElement("div"); back.className = "sc-back";
  const unknown = items.filter((x) => !x.email).length;
  back.innerHTML = `<div class="sc-modal sc-modal-lg"><div class="sc-mh"><span>${d.year}年${d.month}月の出勤をPDFから取り込む</span><button type="button" class="sc-x">×</button></div>
    <div class="sc-mbody">
      <div class="note" style="margin-bottom:8px">読み取った ${items.length}件 です。${unknown ? `<b style="color:#b0452f">名前が決まらなかった ${unknown}件</b>は、メンバーを選ぶと取り込めます。` : "内容を確かめてから取り込んでください。"}</div>
      <label style="display:flex;gap:6px;align-items:center;margin-bottom:10px;font-size:13px"><input type="checkbox" id="scImpReplace" checked />
        この月（${d.month}月）の出勤予定はPDFの内容で置き換える（PDFに無い予定は消えます）</label>
      <div style="max-height:52vh;overflow:auto;border:1px solid #e3ece8;border-radius:10px">
      <table class="sh-table" style="width:100%"><tr><th style="width:36px"></th><th>日付</th><th>PDFの表記</th><th>メンバー</th><th>時間</th></tr>
      ${items.map((x) => {
        const dt = new Date(x.day + "T00:00:00+09:00");
        return `<tr data-i="${x.i}"${x.email ? "" : ' style="background:#fdf1ee"'}>
          <td><input type="checkbox" class="sc-imp-on"${x.on ? " checked" : ""} /></td>
          <td style="white-space:nowrap">${dt.getMonth() + 1}/${dt.getDate()}（${wd[dt.getDay()]}）</td>
          <td>${esc(x.raw)}</td>
          <td><select class="kc-input sc-imp-mem" style="max-width:160px">${memOpts(x.email)}</select></td>
          <td style="white-space:nowrap"><input type="time" class="sc-imp-s" value="${esc(x.start)}" /> 〜 <input type="time" class="sc-imp-e" value="${esc(x.end)}" /></td>
        </tr>`;
      }).join("")}
      </table></div>
      <div class="sc-preview sc-preview-on" id="scImpPrev" style="margin-top:10px"></div>
    </div>
    <div class="sc-mact"><button type="button" class="btn ghost sc-cancel">閉じる</button><button type="button" class="btn sc-save">取り込む</button></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener("click", (e) => { if (e.target === back) close(); });
  back.querySelector(".sc-x").addEventListener("click", close);
  back.querySelector(".sc-cancel").addEventListener("click", close);
  const collect = () => [...back.querySelectorAll("tr[data-i]")].map((tr) => {
    const em = tr.querySelector(".sc-imp-mem").value;
    const m = members.find((x) => x.email === em);
    return {
      on: tr.querySelector(".sc-imp-on").checked, email: em, name: m ? m.name : "",
      day: items[Number(tr.dataset.i)].day,
      start_min: scHm2m(tr.querySelector(".sc-imp-s").value), end_min: scHm2m(tr.querySelector(".sc-imp-e").value),
    };
  });
  const upd = () => {
    const all = collect();
    const ok = all.filter((x) => x.on && x.email && x.start_min != null && x.end_min != null && x.end_min > x.start_min);
    const ng = all.filter((x) => x.on && !x.email).length;
    back.querySelector("#scImpPrev").textContent = `${ok.length}件を取り込みます` + (ng ? `（メンバー未選択の ${ng}件は取り込みません）` : "");
  };
  back.querySelectorAll(".sc-imp-mem").forEach((sel) => sel.addEventListener("change", () => {
    const tr = sel.closest("tr"); if (sel.value) { tr.querySelector(".sc-imp-on").checked = true; tr.style.background = ""; } upd();
  }));
  back.querySelectorAll("input").forEach((el) => el.addEventListener("change", upd));
  upd();
  back.querySelector(".sc-save").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const shifts = collect().filter((x) => x.on && x.email && x.start_min != null && x.end_min != null && x.end_min > x.start_min);
    const replace = back.querySelector("#scImpReplace").checked;
    if (!shifts.length) { alert("取り込むものがありません"); return; }
    if (replace && !confirm(`${d.month}月の出勤予定を、PDFの内容（${shifts.length}件）で置き換えます。よろしいですか？`)) return;
    btn.disabled = true; btn.textContent = "取り込んでいます…";
    try {
      const r = await fetch("/api/inside-shifts/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ month: ym, replace, shifts }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error || "取り込めませんでした");
      close();
      _scY = d.year; _scM = d.month - 1;   // 取り込んだ月を表示する
      loadShiftCal();
      alert(`${j.added}件を取り込みました`);
    } catch (err) { alert(err.message); btn.disabled = false; btn.textContent = "取り込む"; }
  });
}
if ($("scShiftLink")) $("scShiftLink").addEventListener("click", async () => {
  try {
    const d = await (await fetch("/api/shift/admin-link", { cache: "no-store" })).json();
    if (!d.ok) throw new Error(d.error || "");
    const url = location.origin + d.url;
    try { await navigator.clipboard.writeText(url); } catch {}
    prompt("インターンに共有するシフト提出リンク（コピー済み）。開くとkincallのログインを求められ、ログインした本人のシフトを入力→提出します。", url);
  } catch (e) { alert("リンクを取得できませんでした（" + (e.message || "権限がないか通信エラー") + "）"); }
});



if ($("clFind")) {
  let timer = null, composing = false;
  const kick = () => { clearTimeout(timer); timer = setTimeout(loadTable, 250); };
  // 日本語入力の変換中（ひらがなの途中）は探さない。確定したときに探す。
  $("clFind").addEventListener("compositionstart", () => { composing = true; clearTimeout(timer); });
  $("clFind").addEventListener("compositionend", () => { composing = false; kick(); });
  $("clFind").addEventListener("input", (e) => {
    if (composing || e.isComposing) return;
    kick();
  });
  // Enterでもすぐ探し直せるように
  $("clFind").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing && !composing) { clearTimeout(timer); loadTable(); }
  });
}

// ───────── 画面の切り替え ─────────
// メニューを押すと、その画面だけを出す（かける／今日の実績／リストを作る）
// 上のバーの「探す」「操作」は、かける画面を開いているときだけ出す
(function () {
  const call = document.getElementById("call");
  const sync = () => { const on = call && !call.hidden; ["kcTopFind", "kcTopOps"].forEach((id) => { const el = document.getElementById(id); if (el) el.hidden = !on; }); };
  if (call) new MutationObserver(sync).observe(call, { attributes: true, attributeFilter: ["hidden"] });
  sync();
})();
function showPane() {
  const p = new URLSearchParams(location.search).get("p") || "call";
  document.querySelectorAll(".kc-pane").forEach((el) => { el.hidden = el.dataset.p !== p; });
  document.querySelectorAll(".kc-side .side-item").forEach((a) => {
    const href = a.getAttribute("href") || "";
    const mine = href.includes("p=" + p) || (p === "call" && href === "/kincall");
    a.classList.toggle("active", mine);
  });
  // ヘッダーの表示を、いま開いているページに合わせる
  const 名前 = { recs: ["アポの録音", "アポが取れた通話の録音を聞く・ダウンロードする"], neoen: ["NEOEN 連携", "全社の接点ナビの中身を貯める"], mail: ["メルマガ", "トラッキング資料をまとめて送る"], talk: ["トーク", "自分のトークスクリプト"], call: ["架電リスト", ""], stats: ["実績", ""], lists: ["リスト管理", ""], shifts: ["出勤管理", "インサイドの稼働カレンダー"], daily: ["デイリー目標", "その日の稼働・目標"] }[p] || ["kincall", ""];
  const nm = document.querySelector(".kc-name"); if (nm) nm.textContent = 名前[0];
  const sub = document.querySelector(".kc-sub"); if (sub) { sub.textContent = 名前[1]; sub.style.display = 名前[1] ? "" : "none"; }
  if (p === "stats") { if (statsTop === "dash") loadDash(); else loadStats(); }
  if (p === "lists") loadListStatus();
  if (p === "shifts") loadShiftCal();
  if (p === "daily") loadDailyGoal();
  if (p === "talk") loadTalkPane();
  if (p === "mail") loadMailPane();
  if (p === "recs") loadApoRecs();
  if (p === "neoen") loadNeoenPane();
}
// ===== NEOEN 接点（2026-12-05 田中さん「kincallにNEOENの情報を蓄積させるページ」）=====
//   読むのは kinbot-ext（NEOEN のタブの中）。ここは「どこまで貯まったか」を見て、読む順を決める場所
let _nxTimer = null;
async function loadNeoenPane(quiet) {
  const box = $("nxRecent"); if (!box) return;
  clearTimeout(_nxTimer);
  try {
    const q = new URLSearchParams({ q: $("nxQ").value || "", status: $("nxSt").value || "", limit: 80 });
    const d = await (await fetch(`/api/neoen/overview?${q}`)).json();
    if (d.error) throw new Error(d.error);
    const st = d.stats || {}, n = (k) => (st[k] && st[k].n) || 0;
    const lastAt = Object.values(st).map((x) => x && x.last).filter(Boolean).sort().pop();
    const ago = (iso) => { if (!iso) return "まだ届いていません"; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? "たった今" : m < 60 ? `${m}分前` : m < 1440 ? `${Math.round(m / 60)}時間前` : `${Math.round(m / 1440)}日前`; };
    const live = lastAt && Date.now() - new Date(lastAt) < 10 * 60000;
    $("nxStats").innerHTML = [
      ["接点あり", n("ok"), "ok"], ["見つからない", n("none"), ""], ["候補が複数", n("many"), ""], ["読めなかった", n("err"), n("err") ? "ng" : ""], ["読む順を待っている", n("queued"), ""],
    ].map(([l, v, c]) => `<div class="nx-st ${c}"><b>${v.toLocaleString()}</b><span>${l}</span></div>`).join("")
      + `<div class="nx-st live ${live ? "on" : ""}"><b>${live ? "読んでいます" : "止まっています"}</b><span>最後に届いた：${ago(lastAt)}</span></div>`;
    //   kincall と NEOEN の照らし合わせ（NEOEN だけの数は、NEOEN の全社数から kincall で見つかった NEOEN の会社を引く。確かめ終わるまでは「最大」）
    const cm = d.compare, nt = d.neoenTotal && d.neoenTotal.total;
    if (cm) {
      const neoOnly = nt ? Math.max(0, nt - cm.nkeys) : null;
      const box = (cls, label, val, note) => `<div class="nx-cb ${cls}"><span>${label}</span><b>${val}</b><em>${note}</em></div>`;
      $("nxCmp").innerHTML =
        box("kc", "kincall の会社", `${cm.kc.toLocaleString()}社`, "閉じていないリストの会社") +
        box("both", "両方にある", `${cm.both.toLocaleString()}社`, cm.many ? `ほかに名前が決めきれない ${cm.many.toLocaleString()}社` : "NEOEN で接点が見つかった") +
        box("kco", "kincall だけ（NEOEN にない）", `${cm.kc_only.toLocaleString()}社`, cm.unread ? `確かめ中。のこり ${cm.unread.toLocaleString()}社 で増える` : "ネオキャリアとして接点なし") +
        box("neo", "NEOEN だけ（kincall にない）", neoOnly == null ? "—" : `${cm.unread ? "最大 " : ""}${neoOnly.toLocaleString()}社`, nt ? `NEOEN 全${nt.toLocaleString()}社のうち、kincall のリストに無い会社` : "NEOEN の全社数をまだ数えていません（拡張機能 2.2.43 で数えます）");
    }
    const lists = d.lists || [];
    $("nxLists").innerHTML = lists.length ? lists.map((l) => {
      const done = l.ok + l.miss, pct = l.n ? Math.round(done / l.n * 100) : 0;
      return `<div class="nx-li"><div class="nx-li-t"><span class="nx-li-n" title="${esc(l.name)}">${esc(l.name)}</span><span class="nx-li-c">${done}/${l.n}社${l.queued ? `・待ち${l.queued}` : ""}${l.err ? `・失敗${l.err}` : ""}</span>
        <button type="button" class="nx-q" data-list="${l.id}" ${done >= l.n ? "disabled" : ""}>先に読む</button></div>
        <div class="nx-bar"><i style="width:${pct}%"></i></div></div>`;
    }).join("") : `<div class="empty-state">開いているリストがありません</div>`;
    const lab = { ok: "接点あり", none: "見つからない", many: "候補が複数", err: "読めなかった", queued: "待ち" };
    const rows = d.recent || [];
    box.innerHTML = rows.length ? rows.map((r) => {
      const units = Array.isArray(r.units) ? r.units.slice(0, 4).map((u) => esc(typeof u === "string" ? u : (u && (u.name || u.unit)) || "")).filter(Boolean).join("・") : "";
      const sub = r.status === "ok" ? [r.total ? `接点 ${esc(r.total)}件` : "", r.last ? `最後 ${esc(String(r.last).slice(0, 10))}` : "", units].filter(Boolean).join("／")
        : r.status === "many" ? `候補 ${r.ncand}社（名前がぴったり合いませんでした）` : r.status === "err" ? esc(r.error || r.parts_err || "") : r.status === "none" ? "NEOEN に会社がありません" : "読む順を待っています";
      return `<div class="nx-r"><span class="nx-tag ${r.status}">${lab[r.status] || esc(r.status)}</span><div class="nx-r-b"><div class="nx-r-n">${esc(r.name)}</div><div class="nx-r-s">${sub}</div></div>
        <span class="nx-r-t">${ago(r.fetched_at || r.requested_at)}</span>${r.status !== "queued" ? `<button type="button" class="nx-re" data-name="${esc(r.name)}" title="読み直す"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg></button>` : ""}</div>`;
    }).join("") : `<div class="empty-state">まだ届いていません。NEOEN を開くと読み始めます</div>`;
  } catch (e) { if (!quiet) box.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}（ページを読み込み直してください）</div>`; }
  //   開いているあいだは30秒ごとに新しくする
  _nxTimer = setTimeout(() => { if (!document.querySelector('.kc-pane[data-p="neoen"]').hidden) loadNeoenPane(true); }, 30000);
}
async function nxQueue(body, btn) {
  if (btn) btn.disabled = true;
  try { const d = await (await fetch("/api/neoen/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json(); if (d.error) throw new Error(d.error); }
  catch (e) { alert(`読む順に入れられませんでした：${e.message}`); }
  loadNeoenPane();
}
if ($("nxRecent")) {
  //   毎日の自動読み取り（人ごと。拡張機能がこの設定を見て、毎朝 NEOEN を裏で開く）
  fetch("/api/neoen/auto").then((r) => r.json()).then((d) => { if (d && d.ok) $("nxAuto").checked = !!d.on; }).catch(() => {});
  $("nxBulk").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const d = await (await fetch("/api/neoen/attach-all", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json(); if (d.error) throw new Error(d.error);
      alert(d.skipped ? d.skipped : `${d.names.toLocaleString()}社を ${d.jobs}回に分けて NEOEN に渡します。NEOEN のタブが開いていれば、すぐ始まります`); }
    catch (err) { alert(`頼めませんでした：${err.message}`); }
    b.disabled = false; loadNeoenPane();
  });
  $("nxAuto").addEventListener("change", async (e) => {
    const on = e.currentTarget.checked;
    try { const d = await (await fetch("/api/neoen/auto", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }) })).json(); if (d.error) throw new Error(d.error); }
    catch (err) { e.currentTarget.checked = !on; alert(`切り替えられませんでした：${err.message}`); }
  });
  let t = null;
  $("nxQ").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => loadNeoenPane(), 300); });
  $("nxSt").addEventListener("change", () => loadNeoenPane());
  $("nxAdd").addEventListener("click", (e) => { const names = String($("nxName").value || "").split(/[\n,、]/).map((x) => x.trim()).filter(Boolean); if (!names.length) return; $("nxName").value = ""; nxQueue({ names }, e.currentTarget); });
  $("nxName").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) $("nxAdd").click(); });
  document.querySelector('.kc-pane[data-p="neoen"]').addEventListener("click", (e) => {
    const q = e.target.closest(".nx-q"); if (q) return nxQueue({ listId: Number(q.dataset.list) }, q);
    const re = e.target.closest(".nx-re"); if (re) return nxQueue({ names: [re.dataset.name] }, re);
  });
}
// ===== アポの録音（アポが取れた通話の録音の一覧・再生・ダウンロード） =====
let _arData = null;
async function loadApoRecs() {
  const body = $("arBody"); if (!body) return;
  const f = $("arFrom"), t = $("arTo");
  if (!f.value) { const d = new Date(Date.now() + 9 * 3600000); f.value = `${d.toISOString().slice(0, 7)}-01`; t.value = d.toISOString().slice(0, 10); }
  body.innerHTML = `<div class="empty-state">録音を探しています…（Zoomの録音を読むので少しかかります）</div>`;
  try {
    const q = new URLSearchParams({ from: f.value, to: t.value });
    if ($("arWho").value) q.set("caller", $("arWho").value);
    const d = await (await fetch(`/api/calls/apo-recordings?${q}`)).json();
    if (d.error) throw new Error(d.error);
    _arData = d;
    // 人の選択肢（全員を見られる人だけ）
    const sel = $("arWho");
    if (d.mineOnly) sel.style.display = "none";
    else if (sel.options.length <= 1) {
      const ppl = [...new Map(d.items.map((x) => [x.caller, x.caller])).keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, "ja"));
      ppl.forEach((n) => { const o = document.createElement("option"); o.value = ""; o.textContent = n; o.dataset.name = n; sel.appendChild(o); });
    }
    renderApoRecs();
  } catch (e) { body.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}</div>`; }
}
function renderApoRecs() {
  const d = _arData, body = $("arBody"); if (!d || !body) return;
  const q = String($("arQ").value || "").normalize("NFKC").replace(/[\s　]|株式会社/g, "");
  const who = ($("arWho").selectedOptions[0] || {}).dataset ? $("arWho").selectedOptions[0].dataset.name || "" : "";
  const rows = d.items.filter((x) => (!q || String(x.company).normalize("NFKC").replace(/[\s　]|株式会社/g, "").includes(q)) && (!who || x.caller === who));
  $("arSt").textContent = `アポ ${rows.length}件・録音あり ${rows.filter((x) => x.recId).length}件`;
  if (d.note) { body.innerHTML = `<div class="empty-state">${esc(d.note)}</div>`; return; }
  if (!rows.length) { body.innerHTML = `<div class="empty-state">この期間のアポはありません</div>`; return; }
  const fmt = (iso) => { const x = new Date(iso); return `${x.getMonth() + 1}/${x.getDate()}(${"日月火水木金土"[x.getDay()]}) ${x.getHours()}:${String(x.getMinutes()).padStart(2, "0")}`; };
  const dur = (s) => s ? `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}` : "";
  const fileName = (x) => { const dt = new Date(x.at); return `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, "0")}${String(dt.getDate()).padStart(2, "0")}_${x.company}_${x.caller}`; };
  body.innerHTML = `<div class="kc-tablewrap"><table class="kc-table ar-t"><thead><tr><th>日時</th><th>会社</th><th>担当者</th><th>かけた人</th><th>リスト</th><th>録音</th></tr></thead><tbody>
    ${rows.map((x) => `<tr><td style="white-space:nowrap">${esc(fmt(x.at))}</td><td><b>${esc(x.company)}</b></td><td>${esc(x.person || "")}</td><td style="white-space:nowrap">${esc(x.caller)}</td><td class="ar-list">${esc(x.list || "")}</td>
      <td>${x.recId ? `<div class="ar-rec"><audio controls preload="none" src="/api/calls/zoom-rec/${encodeURIComponent(x.recId)}/audio"></audio>
        <a class="btn ghost ar-dl" href="/api/calls/zoom-rec/${encodeURIComponent(x.recId)}/audio?download=1&name=${encodeURIComponent(fileName(x))}" download>⬇ ダウンロード${x.duration ? `（${dur(x.duration)}）` : ""}</a></div>`
        : `<span class="note">録音が見つかりません</span>`}</td></tr>`).join("")}
  </tbody></table></div>
  <p class="note" style="margin-top:8px">録音は、記録に結び付けた通話録音か、同じ電話番号でアポの記録の前後（前60分〜後10分）にあるZoom Phoneの録音です。Zoomの録音は、だいたい30日より前のものは出てこないことがあります。</p>`;
}
if ($("arLoad")) $("arLoad").addEventListener("click", loadApoRecs);
if ($("arQ")) $("arQ").addEventListener("input", renderApoRecs);
if ($("arWho")) $("arWho").addEventListener("change", renderApoRecs);

// サイドメニューの「資料送付設定」→ モーダルを開く（ページ遷移はしない）
(function wireSideDoc() {
  const a = document.getElementById("kcSideDoc");
  if (!a) return;
  a.addEventListener("click", (ev) => { ev.preventDefault(); openDocSettings(); });
})();

// リスト管理の中のタブ（リスト管理／リスト作成）
(function wireListTabs() {
  const tabs = document.getElementById("lsTabs");
  if (!tabs) return;
  tabs.addEventListener("click", (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest(".kc-ptab") : null;
    if (!b) return;
    if (b.id === "kcDocSettings") { openDocSettings(); return; }
    const name = b.dataset.ls || "manage";
    if (_nmHostMode && name !== "newmanage") nmExitHost();   // 借りていた編集/作成UIを元へ返す
    tabs.querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b && !!x.dataset.ls));
    document.querySelectorAll("[data-ls-pane]").forEach((el) => {
      el.hidden = el.dataset.lsPane !== name;
    });
    if (name === "manage") asLoad();
    if (name === "newmanage") nmLoad();
    if (name === "status") loadListStatus();
    if (name === "organize") orgLoadLists();
    if (name === "find") { const q = $("lsFindQ"); if (q) q.focus(); }
    // リスト作成は、Salesforceのリード一覧をそのまま使う
    if (name === "make") {
      // 最初はSalesforceのレポートを出す
      if (typeof window.initSfReport === "function") window.initSfReport("lead");
      if (typeof srFillShare === "function") srFillShare();
    }
  });
  // 既定タブは「管理（新）」。編集まわりのボタン配線も先に用意しておく。
  setTimeout(() => { try { orgLoadLists(); } catch (e) {} try { nmLoad(); } catch (e) {} }, 0);
})();

// 全メンバーのリストからリードを探す（管理者だけ）
(function wireFindAll() {
  const tab = document.getElementById("lsFindTab");
  const go = document.getElementById("lsFindGo");
  const inp = document.getElementById("lsFindQ");
  if (!go || !inp) return;
  // 管理者のときだけタブを出す
  (async () => {
    try { const me = await (await fetch("/api/me")).json(); if (me && me.admin && tab) tab.hidden = false; } catch {}
  })();
  const run = async () => {
    const box = document.getElementById("lsFindBox");
    const q = inp.value.trim();
    if (q.length < 2) { say("lsFindSt", "2文字以上で探してください", 4000); return; }
    say("lsFindSt", "探しています…");
    try {
      const d = await (await fetch("/api/calls/search-all?q=" + encodeURIComponent(q))).json();
      if (d.error) throw new Error(d.error);
      const items = d.items || [];
      say("lsFindSt", `${items.length}件`, 6000);
      if (!items.length) { box.innerHTML = '<div class="empty-state">見つかりませんでした。</div>'; return; }
      box.innerHTML =
        `<div class="lst-wrap"><table class="lst-tbl"><thead><tr>
           <th>会社名</th><th>担当者</th><th>電話</th><th>ステージ</th><th>リスト</th><th>持ち主・担当</th><th class="lst-num">履歴</th><th>最終結果</th>
         </tr></thead><tbody>` +
        items.map((x) => `<tr>
           <td class="lst-name">${esc(x.company || "")}</td>
           <td>${esc(x.person || "")}</td>
           <td>${esc(x.phone || "")}</td>
           <td>${esc(x.stage || "")}</td>
           <td>${esc(x.list_name || "")}${x.list_kind === "recycle_revival" ? '<span class="lst-badge">復活</span>' : ""}</td>
           <td>${esc(x.owner_name || x.assigned_to || x.list_owner || "")}</td>
           <td class="lst-num">${Number(x["履歴数"] || 0)}</td>
           <td>${esc(x["最終結果"] || "-")}</td>
         </tr>`).join("") + `</tbody></table></div>`;
    } catch (e) { say("lsFindSt", "失敗：" + e.message, 8000); }
  };
  go.addEventListener("click", run);
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
})();

// リスト状況：各メンバーのリード数（リストの合計）を表で出す。名前タップでその人のリスト内訳を開く。
let _stageData = null;   // { stages, lists } のキャッシュ
async function loadListStatus() {
  const box = $("lsStatus");
  if (!box) return;
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const [md, sd] = await Promise.all([
      (await fetch("/api/calls/members")).json(),
      (await fetch("/api/calls/list-stage-counts")).json(),
    ]);
    _stageData = sd || { stages: [], lists: [] };
    const items = (md.items || []).slice().sort((a, b) => (b.全部 || 0) - (a.全部 || 0));
    if (!items.length) { box.innerHTML = '<div class="empty-state">メンバーがいません。</div>'; return; }
    const totalAll = items.reduce((s, m) => s + Number(m.全部 || 0), 0);
    const totalRest = items.reduce((s, m) => s + Number(m.残り || 0), 0);
    const totalLists = items.reduce((s, m) => s + Number(m.リスト数 || 0), 0);
    box.innerHTML =
      `<div class="lst-sum">合計：リード <b>${totalAll.toLocaleString()}</b> 件（残り ${totalRest.toLocaleString()}）／リスト ${totalLists} 個／メンバー ${items.length} 名</div>` +
      `<p class="note">メンバー名を押すと、その人のリストごと（ステージ内訳つき）が開きます。</p>` +
      `<div class="lst-wrap"><table class="lst-tbl"><thead><tr>
         <th>メンバー</th><th class="lst-num">リスト数</th><th class="lst-num">全部（リード数）</th><th class="lst-num">残り</th>
       </tr></thead><tbody>` +
      items.map((m) => `<tr class="lst-mrow" data-email="${esc((m.email || "").toLowerCase())}">
         <td class="lst-name"><span class="lst-caret">▸</span>${esc(m.name)}${m.インサイド ? '<span class="lst-badge">インサイド</span>' : ""}${m.kincallだけ ? '<span class="lst-badge k">kincall</span>' : ""}</td>
         <td class="lst-num">${Number(m.リスト数 || 0)}</td>
         <td class="lst-num lst-strong">${Number(m.全部 || 0).toLocaleString()}</td>
         <td class="lst-num">${Number(m.残り || 0).toLocaleString()}</td>
       </tr>
       <tr class="lst-detail" data-for="${esc((m.email || "").toLowerCase())}" hidden><td colspan="4"></td></tr>`).join("") +
      `</tbody></table></div>`;
    // 名前タップで開閉
    box.querySelectorAll(".lst-mrow").forEach((row) => row.addEventListener("click", () => {
      const email = row.dataset.email;
      const det = box.querySelector(`.lst-detail[data-for="${email}"]`);
      if (!det) return;
      const open = det.hidden;
      det.hidden = !open;
      const caret = row.querySelector(".lst-caret");
      if (caret) caret.textContent = open ? "▾" : "▸";
      if (open && !det.dataset.filled) { det.dataset.filled = "1"; det.querySelector("td").innerHTML = memberListsHtml(email); }
    }));
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// あるメンバーの「リストごと×ステージ」内訳HTML（そのメンバーが持つステージ列だけ出す）
function memberListsHtml(email) {
  const d = _stageData || { stages: [], lists: [] };
  const lists = (d.lists || []).filter((l) => (l.owner || "") === email).sort((a, b) => b.total - a.total);
  if (!lists.length) return '<div class="note" style="padding:4px 2px">このメンバーのリストはありません（アーカイブ/リサイクルは除く）。</div>';
  // このメンバーで実際に件数のあるステージだけを列に（多い順）
  const stageTotal = {};
  for (const l of lists) for (const s in l.byStage) stageTotal[s] = (stageTotal[s] || 0) + Number(l.byStage[s] || 0);
  const cols = Object.keys(stageTotal).sort((a, b) => stageTotal[b] - stageTotal[a]);
  const grand = lists.reduce((s, l) => s + l.total, 0);
  return `<div class="lst-wrap lst-sub"><table class="lst-tbl"><thead><tr>
      <th>リスト</th><th class="lst-num">合計</th>${cols.map((s) => `<th class="lst-num">${esc(s)}</th>`).join("")}
    </tr></thead><tbody>` +
    lists.map((l) => `<tr>
      <td class="lst-name">${esc(l.name)}</td>
      <td class="lst-num lst-strong">${l.total.toLocaleString()}</td>
      ${cols.map((s) => { const c = Number(l.byStage[s] || 0); return `<td class="lst-num${c ? "" : " lst-zero"}">${c ? c.toLocaleString() : "-"}</td>`; }).join("")}
    </tr>`).join("") +
    `<tr class="lst-total"><td class="lst-name">合計</td><td class="lst-num lst-strong">${grand.toLocaleString()}</td>${cols.map((s) => `<td class="lst-num">${(stageTotal[s] || 0).toLocaleString()}</td>`).join("")}</tr>` +
    `</tbody></table></div>`;
}

// 「kincallだけ」の人には、kinbotへ戻る道を見せない
let iAmCloser = false;               // クローザー（管理者含む）＝リストを追加できる
let iAmRedistributor = false;        // 他メンバーへ割り振れる（クローザー・管理者＋インサイド）
let iAmAdmin = false;                // 管理者（遅刻回数の入力など、管理者だけの操作に使う）
let canHideList = false;             // リストの表示・非表示を変えられる人（管理者＋決められたメンバー）
let appendTarget = null;             // {id, name}：既存リストに追加する先
let csvAddMode = false;              // CSV：作成する(false)／追加する(true)
let callAsMember = "";               // かける画面を、この担当の割り振りぶんだけで見る（空＝全部）
let selectedIds = new Set();          // 一覧で選択した架電先のid
(async () => {
  try {
    const me = await (await fetch("/api/me")).json();
    iAmCloser = !!(me && (me.closer || me.admin));
    iAmRedistributor = !!(me && (me.canRedistribute || me.closer || me.admin));
    iAmAdmin = !!(me && me.admin);
    canHideList = !!(me && (me.admin || me.canHideLists));
    canFindAll = true;   // 全メンバー・全リストから探す（誰でも）
    _isTanaka = !!(me && String(me.username || "").toLowerCase() === "kinya.tanaka@neo-career.co.jp");
    if (me && me.kincallOnly) {
      //   kinbot へ戻る入口は外すが、NEOEN 連携は kincall の中の道具なので残す（2026-12-07）
      document.querySelectorAll(".kc-side .side-app:not(.kc-neon-app), .kc-side .side-sep")
        .forEach((el) => { const w = el.closest(".side-wrap"); (w && !w.querySelector(".kc-neon-app") ? w : el).remove(); });
      // リスト管理は見せる（メンバーカードを選んでリストを使えるように）。
      // ただし「リスト作成」はSalesforceの中身が見えるので、kincallだけの人には出さない。
      const mk = document.querySelector('.kc-ptab[data-ls="make"]');
      if (mk) mk.remove();
      const mkp = document.querySelector('[data-ls-pane="make"]');
      if (mkp) mkp.remove();
      const nmb = document.getElementById("nmMakeBtn");
      if (nmb) nmb.hidden = true;   // 作れない人には「＋新しいリストを作る」を出さない
    }
  } catch {}
})();

showPane();
loadLists();


// ───────── Salesforceのリードから入れる ─────────
let sfFound = [];

async function sfFind() {
  const st = $("clSfStatus"), box = $("clSfBox");
  if (st) st.textContent = "探しています…";
  box.innerHTML = "";
  try {
    const d = await (await fetch("/api/calls/from-leads", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        company: $("clSfCompany").value, person: $("clSfPerson").value,
        limit: parseInt($("clSfLimit").value, 10) || 30,
      }),
    })).json();
    if (d.error) throw new Error(d.error);
    sfFound = d.items || [];
    if (st) st.textContent = "";
    if (!sfFound.length) { box.innerHTML = '<div class="note">見つかりませんでした。</div>'; return; }
    box.innerHTML =
      `<div class="note"><b>${sfFound.length}件</b>見つかりました。入れるものを選んでください。</div>` +
      `<div class="kc-tablewrap"><table class="kc-table">
         <tr><th><input type="checkbox" class="sf-all" checked /></th>
             <th>ステージ</th><th>会社名</th><th>担当者</th><th>電話番号</th><th>リードの状態</th></tr>` +
      sfFound.map((x, i) => `<tr>
        <td><input type="checkbox" class="sf-pick" data-i="${i}" checked /></td>
        <td>${esc(x.stage || "-")}</td>
        <td class="kc-co">${esc(x.company)}</td>
        <td>${esc(x.person)}</td>
        <td>${esc(x.phone || "")}</td>
        <td>${esc(x.status || "")}</td>
      </tr>`).join("") + `</table></div>` +
      `<div class="ap-cfg-actions">
         <label>リストの名前 <input type="text" class="sf-name" value="${esc($("clNewName").value || "リード（" + new Date().toISOString().slice(5,10).replace("-","/") + "）")}" style="width:220px" /></label>
         <button type="button" class="btn sf-go">選んだものを入れる</button>
       </div>`;
    const all = box.querySelector(".sf-all");
    if (all) all.addEventListener("change", () =>
      box.querySelectorAll(".sf-pick").forEach((c) => { c.checked = all.checked; }));
    box.querySelector(".sf-go").addEventListener("click", () => sfPut(box));
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
}

async function sfPut(box) {
  const picked = [...box.querySelectorAll(".sf-pick")]
    .filter((c) => c.checked).map((c) => sfFound[Number(c.dataset.i)]);
  if (!picked.length) { say("clSfStatus", "入れるものを選んでください", 5000); return; }
  const name = (box.querySelector(".sf-name") || {}).value || "リード";
  say("clSfStatus", "入れています…");
  try {
    // リストを作って、そこへ入れる
    const r = await fetch("/api/calls/lists", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, items: picked, planned: true }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "入れられませんでした");
    say("clSfStatus", `「${d.name}」に${d["件数"] ?? d["入れた数"]}件入れました${d["重複除外"] ? `（重複を${d["重複除外"]}件外した）` : ""}`, 8000);
    box.innerHTML = "";
    loadLists();
  } catch (e) { say("clSfStatus", "失敗：" + e.message, 8000); }
}

// 「操作 ▾」メニューの開閉。項目のハンドラは下の委譲リスナーがidで実行する。
document.addEventListener("click", (ev) => {
  const menu = document.getElementById("clMenuList");
  if (!menu) return;
  const btn = ev.target.closest && ev.target.closest("#clMenuBtn");
  if (btn) { menu.hidden = !menu.hidden; btn.setAttribute("aria-expanded", String(!menu.hidden)); return; }
  const item = ev.target.closest && ev.target.closest(".cl-menu-item");
  if (item) { menu.hidden = true; return; }                 // 項目を選んだら閉じる
  if (!(ev.target.closest && ev.target.closest("#clMenuList"))) menu.hidden = true;   // 外側で閉じる
});

document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  if (t.id === "clSfFind") { ev.preventDefault(); sfFind(); }
  if (t.id === "clDedup") {
    ev.preventDefault();
    (async () => {
      if (!listId) { say("clStatus", "リストを選んでください", 4000); return; }
      say("clStatus", "重複を調べています…");
      try {
        // まず件数を出す（消さない）
        const pre = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/dedupe-activities`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun: true }),
        })).json();
        if (pre.error) throw new Error(pre.error);
        if (!pre["重複"]) { say("clStatus", `重複した活動履歴はありませんでした（リード${pre["リード数"] || 0}件を確認）`, 8000); return; }
        if (!confirm(`重複した活動履歴が ${pre["重複"]}件 見つかりました。\n各まとまりで一番古い1件は残し、Salesforceから ${pre["重複"]}件を削除します。よろしいですか？`)) {
          say("clStatus", "やめました", 4000); return;
        }
        say("clStatus", "重複を整理しています…");
        const d = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/dedupe-activities`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun: false }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("clStatus", `整理しました：${d["消した"] || 0}件を削除（リード${d["リード数"] || 0}件）`
          + (d.errors && d.errors.length ? `／一部失敗 ${d.errors.length}件` : ""), 10000);
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clToCross") {
    ev.preventDefault();
    (async () => {
      if (!listId || listId === "all" || listId === "today") { say("clStatus", "リストを選んでください（全てのリードでは実行できません）", 5000); return; }
      say("clStatus", "対象を調べています…");
      let 対象 = 0;
      try {
        const dry = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/to-cross`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun: true }),
        })).json();
        if (dry.error) throw new Error(dry.error);
        対象 = dry["クロス以外"] || 0;
      } catch (e) { say("clStatus", "調べられませんでした：" + e.message, 8000); return; }
      if (!対象) { say("clStatus", "変更が必要なリードはありません（すべてクロス、またはSF未連携）", 6000); return; }
      if (!confirm(`このリストのSF連携済みリードのうち、クロス以外の ${対象}件 を Salesforce で Cross_lead（クロスリード）に変更します。\n既にクロスのものは変更しません。\nこの操作はSFのデータを書き換えます（自動では元に戻せません）。\nよろしいですか？`)) { say("clStatus", ""); return; }
      let 変更 = 0, 回 = 0;
      const fails = [];   // 失敗したリード（同じ実行では飛ばす）
      try {
        while (true) {
          回++;
          const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/to-cross`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 20, skip: fails.map((x) => x.id) }),
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "変更できませんでした");
          変更 += d["変更"] || 0; fails.push(...(d.failed || []));
          say("clStatus", `クロスリードに変更中… ${変更 + fails.length}/${対象}件${fails.length ? `（失敗${fails.length}）` : ""}`);
          if (d.done || 回 > 200 || (!d["変更"] && !(d.failed || []).length)) break;
        }
        say("clStatus", `クロスリードに変更しました：${変更}件${fails.length ? `（失敗${fails.length}件。理由は下の窓）` : ""}`, 12000);
        if (fails.length) showCrossFails(fails);
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clBizHours") {
    ev.preventDefault();
    (async () => {
      const lst = ($("clList") && $("clList").value) || String(listId || "");
      if (!lst) { say("clStatus", "リストを選んでください", 5000); return; }
      if (!confirm("このリストの会社の営業時間をGoogleから取得します。\n（まだ取れていない会社＋前回『不明』だった会社を、Places→AI検索で調べます）\nよろしいですか？")) return;
      say("clStatus", "営業時間を取得しています…", 60000);
      try {
        const d = await (await fetch("/api/calls/place-hours/refresh", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ list: lst, member: callAsMember || undefined }),
        })).json();
        if (!d.ok) throw new Error(d.error || "取得できませんでした");
        if (!d.取得対象) { say("clStatus", "営業時間は取得済みです（新しく取るものはありませんでした）", 6000); return; }
        // 進み具合をポーリングして表示。完了したら一覧を更新して反映。
        let stopped = 0;
        const poll = async () => {
          try {
            const s = await (await fetch("/api/calls/place-hours/status")).json();
            const done = s.done || 0, total = s.total || d.取得対象;
            say("clStatus", `営業時間を取得中… ${Math.min(done, total)}/${total}社`, 60000);
            if (!s.running && done >= total) { say("clStatus", `営業時間の取得が完了しました（${s.ok || done}社）。表示を更新します。`, 8000); loadTable(); return; }
            if (++stopped > 300) { say("clStatus", "取得に時間がかかっています。少し待ってからリストを開き直してください。", 10000); return; }
            setTimeout(poll, 2000);
          } catch { setTimeout(poll, 3000); }
        };
        poll();
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clFillSf") {
    ev.preventDefault();
    (async () => {
      if (!listId || listId === "all" || listId === "today") { say("clStatus", "リストを選んでください", 4000); return; }
      const call = (body) => fetch(`/api/calls/lists/${encodeURIComponent(listId)}/fill-from-sf`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => r.json());
      const STEP = 100;   // 100件ずつ見て、進み具合を出す
      try {
        // まず試算（何件入るか）。100件ずつ回して合計する。
        let off = 0, 入る = 0, 複数 = 0, なし = 0, 全部 = 0, ex = [];
        for (;;) {
          say("clStatus", `調べています… ${off}件`);
          const d = await call({ dryRun: true, offset: off, limit: STEP });
          if (d.error) throw new Error(d.error);
          全部 = d.全部 || 0; 入る += d.入った || 0; 複数 += d.候補が複数 || 0; なし += d.見つからない || 0;
          if (ex.length < 300) ex = ex.concat(d.例 || []);
          off = d.次 || (off + STEP);
          if (d.終わり) break;
        }
        if (!入る) { say("clStatus", `入れられるものはありませんでした（${全部}件を確認）`, 8000); return; }
        if (!confirm(`Salesforceから読み取ります。\n\n入れられる：${入る}件\n候補が複数（自動では入れません）：${複数}件\n見つからない：${なし}件\n\n空いているところにだけ入ります。よろしいですか？`)) { say("clStatus", "", 1); return; }
        // 実行
        let off2 = 0, 入った = 0;
        for (;;) {
          const d = await call({ dryRun: false, offset: off2, limit: STEP });
          if (d.error) throw new Error(d.error);
          入った += d.入った || 0;
          off2 = d.次 || (off2 + STEP);
          say("clStatus", `入れています… ${Math.min(off2, 全部)}/${全部}件（${入った}件に入れました）`);
          if (d.終わり) break;
        }
        say("clStatus", `${入った}件に名前・メールを入れました`, 10000);
        loadTable();
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clFixLinks") {
    ev.preventDefault();
    (async () => {
      if (!listId) { say("clStatus", "リストを選んでください", 4000); return; }
      say("clStatus", "紐づけの誤りを調べています…");
      try {
        const pre = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/relink-reset`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apply: false }),
        })).json();
        if (!pre.ok) throw new Error(pre.error || "調べられませんでした");
        if (!pre["対象件数"]) { say("clStatus", "誤った紐づけは見つかりませんでした", 8000); return; }
        const 例 = (pre["内訳"] || []).slice(0, 3)
          .map((d) => `${(d["会社例"] || []).slice(0, 3).join("・")} ほか（${d["件数"]}件が同じリード）`).join("\n");
        if (!confirm(`1つのリードが複数の会社に付いている誤りが見つかりました。\n重複リード ${pre["重複リード"]}件／付け直す架電先 ${pre["対象件数"]}件。\n\n${例}\n\nこれらの紐づけを一旦外し、会社名で付け直します（過去の記録は消えません）。よろしいですか？`)) {
          say("clStatus", "やめました", 4000); return;
        }
        say("clStatus", "誤った紐づけを外しています…");
        const r = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/relink-reset`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apply: true }),
        })).json();
        if (!r.ok) throw new Error(r.error || "外せませんでした");
        // 続けて会社名で正しく付け直す
        say("clStatus", `外しました（${r["リセット"]}件）。会社名で付け直しています…`);
        const { 見, 作, fails } = await runToSfLoop(listId, (p) => say("clStatus", `付け直し中… 残り${p.残り}件（結びつけ${p.見}／新規作成${p.作}${p.失 ? `／失敗${p.失}` : ""}）`));
        const 失 = fails.length;
        say("clStatus", `修復しました（外した${r["リセット"]}件→結びつけ${見}／新規作成${作}${失 ? `／失敗${失}` : ""}）`, 12000);
        showSfFails(fails);
        loadTable();
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clLinkSf") {
    ev.preventDefault();
    (async () => {
      if (!listId) { say("clStatus", "リストを選んでください", 4000); return; }
      if (!confirm("このリストで、まだSalesforceに結びついていない（作成時にSFを読み込まなかった）架電先を、会社名でSFのリードに結びつけます。\n続けてSFの最新状態も反映します。よろしいですか？")) return;
      try {
        const { 見, 作, fails } = await runToSfLoop(listId, (p) => say("clStatus", `SFと連携中… 残り${p.残り}件（結びつけ${p.見}／新規作成${p.作}${p.失 ? `／失敗${p.失}` : ""}）`));
        const 失 = fails.length;
        // 続けてSFの最新状態も反映
        say("clStatus", "SFの状態を反映しています…");
        const rf = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/refresh-sf`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}),
        })).json();
        say("clStatus", `SFと連携しました（結びつけ${見}／新規作成${作}${失 ? `／失敗${失}` : ""}）`
          + (rf && rf["反映"] ? `／状態を反映 ${rf["反映"]}件` : ""), 12000);
        showSfFails(fails);
        loadTable();
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clRefreshSf") {
    ev.preventDefault();
    (async () => {
      if (!listId) { say("clStatus", "リストを選んでください", 4000); return; }
      if (!confirm("このリストの各リードについて、Salesforceの最新の状態（最終ステータス・ステージ・所有者）とクロス商談の有無を読みに行って、kincallに反映します。\nよろしいですか？")) return;
      // SFの所有者を優先して、kincallの担当をSFのリード所有者に合わせるか
      const preferSfOwner = confirm("あわせて、SFのリード所有者を優先しますか？\n\nOKを押すと、SF上のリード所有者に一致するメンバーへ、kincallの担当を合わせます（担当のバッティング解消）。\nキャンセルを押すと、担当は変えずに状態だけ反映します。");
      say("clStatus", "Salesforceの状態を読み込んでいます…");
      try {
        const d = await (await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/refresh-sf`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ preferSfOwner }),
        })).json();
        if (d.error) throw new Error(d.error);
        say("clStatus", `SFの最新に反映しました：${d["反映"] || 0}件`
          + (d["担当そろえ"] ? `／SF所有者に担当をそろえ ${d["担当そろえ"]}件` : "")
          + (d["ユーザー"] ? `／ユーザー ${d["ユーザー"]}件（クロス受注→対象外）` : "")
          + (d["クロス商談あり"] ? `／クロス商談 ${d["クロス商談あり"]}件（アポ獲得済み）` : "")
          + (d["直近失注"] ? `／直近失注 ${d["直近失注"]}件（対象外）` : "")
          + (d["表記ゆれ等で除外"] ? `／うち表記ゆれ・一部一致の疑い ${d["表記ゆれ等で除外"]}件（対象外）` : "")
          + (d["SF未連携"] ? `／SF未連携 ${d["SF未連携"]}件（対象外）` : ""), 12000);
        loadTable();
      } catch (e) { say("clStatus", "できませんでした：" + e.message, 8000); }
    })();
  }
  if (t.id === "clCheck") {
    ev.preventDefault();
    (async () => {
      const m = openModal("履歴の件数を調べる", '<div class="note">調べています…</div>');
      try {
        const d = await (await fetch(`/api/calls/count-check?list=${listId}`)).json();
        const 生 = d["生の答え"];
        m.el.querySelector(".kc-modal-body").innerHTML =
          `<div class="kc-chk">
             <div><b>${esc(d.hint || "")}</b></div>
             <table class="sh-table">
               <tr><th>調べたこと</th><th>結果</th></tr>
               <tr><td>Salesforceを見る人</td><td>${esc(d["数える人"] || "-")}${d["代理を使った"] ? "（代わりに更新する人）" : ""}</td></tr>
               <tr><td>Salesforceにつながっているか</td><td>${d["つながっている"] ? "つながっています" : "つながっていません"}</td></tr>
               <tr><td>リードと結びついている数</td><td>${(d["リードのID"] || []).length}件（先頭5件を見ました）</td></tr>
               <tr><td>Salesforceからの答え</td><td>${生 ? `${生.length}件ぶん返ってきました` : "返ってきませんでした"}</td></tr>
               ${d["エラー"] ? `<tr><td>つまずいた内容</td><td class="cc-warn">${esc(d["エラー"])}</td></tr>` : ""}
             </table>
             <p class="note">リードと結びついていない場合は、<b>kinbotのリードレポートから送り直す</b>と結びつきます。</p>
           </div>`;
      } catch (e) {
        m.el.querySelector(".kc-modal-body").innerHTML = `<div class="note">調べられませんでした：${esc(e.message)}</div>`;
      }
    })();
  }
  if (t.id === "clReset") {
    ev.preventDefault();
    filt.stage = new Set(); filt.status = new Set(); filt.hist = ""; filt.tags = new Set();
    saveFilt();
    setSort("", false);
    if ($("clFind")) $("clFind").value = "";
    render();
  }
});


// ───────────────────────────────────────────────────────────
// リストの割り振り
// ───────────────────────────────────────────────────────────
// 第1階層：メンバーのカード一覧
// 消したメンバー／足したメンバーは、みんな同じ並びになるようサーバーに覚えておく
let memberView = { hidden: new Set(), extra: new Set() };
let asView = "member";   // リスト管理の表示：メンバー別 / グループ別
function hiddenMembers() { return memberView.hidden; }
function extraMembers() { return memberView.extra; }
async function saveMemberView() {
  try {
    await fetch("/api/calls/member-view", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ "消した": [...memberView.hidden], "足した": [...memberView.extra] }),
    });
  } catch {}
}

/* ===== 新「管理」タブ（メンバー別／グループ別） ===== */
const NM_EX = ["goldfly32@gmail.com"];   // ここでも goldfly は出さない
let _nmInit = false;
let _nmMode = "owner";              // owner=メンバー別／group=グループ別
let _nmLists = [];                  // lists-all（goldfly除外・表示中のみ）
let _nmHiddenLists = [];            // 非表示にしたリスト
let _nmMembers = [];               // 全メンバー（役割つき）
let _nmMemByEmail = new Map();      // email -> member
let _nmSel = null;                  // ドリルダウン中：{type:"owner"|"group", key, name}
let _nmChosen = new Set();          // 編集のために選んだリスト id
let _nmStage = { archive: 0, recycle: 0, crosslost: 0 };   // アーカイブ／リサイクル／クロス失注の実データ件数（横断集計）
let _nmCrosslost = {};   // クロス失注のメンバー別件数（email -> 件数）
let _nmClSummary = { total: 0, nowCount: 0, byMonth: {} };   // 過去リストの集計
let _nmNur = { total: 0, week: 0, byMember: {} };
let _nmAtt = [];   // 当日の勤怠（出勤管理の予定＋今日の架電）
//   メンバーの今日の勤怠：メールか名前で探す
function nmAttOf(emails, name) {
  const nz = (x) => String(x || "").normalize("NFKC").replace(/[\s　]/g, "");
  return _nmAtt.find((p) => (p.email && emails.some((e) => String(e).toLowerCase() === p.email))) || _nmAtt.find((p) => p.name && name && nz(p.name) === nz(name)) || null;
}
function nmAttBadge(a) {
  if (!a) return `<span class="nm-att nm-att-off">予定なし</span>`;
  const cls = /稼働中|出勤/.test(a.status) && !/予定/.test(a.status) ? "nm-att-on" : a.status === "休み" ? "nm-att-rest" : "nm-att-off";
  const t = [a.plan ? `予定 ${a.plan}` : "", a.first ? `架電 ${a.first}〜${a.last}（${a.calls}件）` : ""].filter(Boolean).join("・");
  return `<span class="nm-att ${cls}" title="${esc(t)}">${esc(a.status)}${a.plan && !a.calls && a.status !== "休み" ? ` ${esc(a.plan)}` : ""}</span>`;
}   // ナーチャリングの集計（担当メンバー別）
let _edNurture = "";   // 編集テーブルがナーチャリング（"all"/"week"）のとき
let _edVirtMember = "";  // 仮想リスト（クロス失注など）をメンバーで絞るとき
let _edClMode = "";      // "" / "now"（今月かける）/ 月(YYYY-MM) … クロス失注の絞り込みモード
// 過去リストカードの件数（今月かける・月別）を後追いで取得して差し込む
async function nmFetchClSummary() {
  try {
    const s = await (await fetch("/api/calls/crosslost-summary?_=" + Date.now(), { cache: "no-store" })).json();
    if (s && !s.error) {
      _nmClSummary = { total: Number(s.total || 0), nowCount: Number(s.nowCount || 0), byMonth: s.byMonth || {} };
      const set = (k, v) => { const el = document.querySelector(`[data-clbig="${k}"]`); if (el) { const u = el.querySelector("small"); el.textContent = v; if (u) el.appendChild(u); } };
      set("now", (_nmClSummary.nowCount || 0).toLocaleString());
      set("all", (_nmClSummary.total || 0).toLocaleString());
      set("month", String(Object.keys(_nmClSummary.byMonth || {}).length));
    }
  } catch {}
}
function nmMemberName(email) { if (email === "__other__") return "未割り当て"; const m = _nmMemByEmail.get(String(email || "").toLowerCase()); return (m && (m.name || m.email)) || email || "?"; }
const NM_SALES_FORCE = ["kinya.tanaka@neo-career.co.jp"];   // 役割に関わらずセールス扱いにする人
// DOC での役割だけを見る（MOCHICA のセールスを kincall の集計に入れない）（2026-11-19 田中さん）
function nmDocRoles(m) {
  if (!m) return [];
  if (m.biz_roles && Array.isArray(m.biz_roles.DOC)) return m.biz_roles.DOC;
  if (Array.isArray(m.businesses) && m.businesses.length && !m.businesses.includes("DOC")) return [];
  return Array.isArray(m.roles) ? m.roles : [];
}
function nmTeamOf(email) { const e = String(email || "").toLowerCase(); if (NM_SALES_FORCE.includes(e)) return "sales"; const m = _nmMemByEmail.get(e); const roles = nmDocRoles(m); if (roles.includes("closer")) return "sales"; if (roles.includes("inside")) return "inside"; return "other"; }
function nmBar(zan, all) { const pct = all ? Math.round(zan / all * 100) : 0; const col = (all && zan / all >= 0.6) ? "#1d9e75" : (all && zan / all >= 0.25) ? "#f0b429" : "#e06b5e"; return `<div class="org-bar"><div style="width:${Math.max(4, pct)}%;background:${col}"></div></div>`; }
async function nmFetch() {
  const [d, _grpLoaded, mm, sg, clm] = await Promise.all([
    fetch("/api/calls/lists-all?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).catch(() => ({ items: [] })),
    loadGroups(),
    (_nmMembers.length ? Promise.resolve(null) : fetch("/api/members", { cache: "no-store" }).then((r) => r.json()).catch(() => null)),
    fetch("/api/calls/stage-summary?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).catch(() => null),
    fetch("/api/calls/crosslost-members?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).catch(() => null),
    fetch("/api/calls/nurture-summary?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).then((d) => { if (d && d.ok) _nmNur = { total: d.total || 0, week: d.week || 0, byMember: d.byMember || {} }; }).catch(() => null),
    fetch("/api/calls/planned?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).then((d) => { if (d && d.ok) _nmPlan = d; }).catch(() => null),   // 追加予定（2026-12-22）
    fetch("/api/calls/today-attendance?_=" + Date.now(), { cache: "no-store" }).then((r) => r.json()).then((d) => { if (d && d.ok) _nmAtt = d.people || []; }).catch(() => null),   // 当日の勤怠（2026-11-29）
  ]);
  if (sg && !sg.error) _nmStage = { archive: Number(sg.archive || 0), recycle: Number(sg.recycle || 0), crosslost: Number(sg.crosslost || 0), all: sg.all || {} };
  if (clm && clm.byMember) _nmCrosslost = clm.byMember || {};
  const _all = (d.items || []).filter((x) => !NM_EX.includes(String(x.owner || "").toLowerCase()));
  _nmLists = _all.filter((x) => !x.hidden);          // 件数・カードは表示中のリストだけで数える
  _nmHiddenLists = _all.filter((x) => x.hidden);     // 非表示のリスト（詳細画面では薄く出して、表示に戻せる）
  if (mm && Array.isArray(mm.members)) { _nmMembers = mm.members.filter((m) => m.active !== false); _nmMemByEmail = new Map(_nmMembers.map((m) => [String(m.email || "").toLowerCase(), m])); }
}
// カードに出すアポ率（直近3か月）。先にカードを出して、届いたら描き直す
let _nmRates = null;
// リストの中で4回以上架電したリードの割合（2026-12-08 田中さん／中澤さん「つながりづらいリストにずっとかけている状態をなくしたい」）。
//   アーカイブは除いて数える。50%以上は赤、30%以上は黄
function nmManyPill(x) {
  const n = Number(x.回4以上 || 0), d = Number(x.回4母数 || 0);
  return d ? nmManyLine(n, d, "このリストのリード（アーカイブを除く）のうち、kincall で4回以上かけたもの") : "";
}
//   一目でわかるように、割合を大きく・色付きで（50%以上 赤・30%以上 オレンジ・それ未満 緑）。アポ率の行と同じ形（2026-12-08 田中さん「わかりやすく」）
function nmManyLine(n, d, title) {
  const p = Math.round((n / d) * 100), col = p >= 50 ? "#c0392b" : p >= 30 ? "#c77700" : "#0d5b47", bg = p >= 50 ? "#fdecec" : p >= 30 ? "#fdf3e2" : "#e8f6f0";
  return `<div class="nm-many" title="${esc(title)}" style="margin-top:4px;padding:3px 8px;border-radius:8px;background:${bg};font-size:12px;color:#3d544b;display:flex;align-items:baseline;gap:6px;white-space:nowrap">4回以上 <b style="color:${col};font-size:16px">${p}%</b><span style="font-size:11px;color:#6b857b">${n.toLocaleString()}/${d.toLocaleString()}件</span></div>`;
}
function nmRatePill(o, title) {
  if (!o || !o.calls) return `<span class="nm-rate none" title="${esc(title || "アポ率（直近3か月）")}">アポ率 —</span>`;
  const v = o.apos / o.calls * 100;
  const cls = v >= 2 ? "g" : v >= 0.5 ? "y" : "r";
  return `<span class="nm-rate ${cls}" title="${esc(title || "アポ率（直近3か月）")}：${o.apos}/${o.calls}コール">アポ率 ${(Math.round(v * 10) / 10).toFixed(1)}%</span>`;
}
// 想定アポ率（予測）の表示
function nmExpPill(rate, title) {
  if (rate == null || !isFinite(rate)) return "";
  return `<span class="nm-exp" title="${esc(title || "想定アポ率（予測）")}">想定 ${(Math.round(rate * 1000) / 10).toFixed(1)}%</span>`;
}
// メンバーの想定：その人のリストの想定アポ率を、残件数で重み付けした平均（＝残りを全部かけたときの見込み）
function nmNurExpected(email) {
  const en = _nmRates && _nmRates.expectedNurture; if (!en) return null;
  const k = String(email || "").toLowerCase();
  return (en.byCaller && en.byCaller[k]) ? en.byCaller[k].rate : en.rate;
}
function nmMemberExpected(ls, email) {
  if (!_nmRates || !_nmRates.expected) return null;
  const nr = nmNurExpected(email);
  let w = 0, sum = 0;
  for (const x of ls || []) {
    const e = _nmRates.expected[String(x.id)];
    const zan = Number(x.残ステータス || 0), nur = Number(x.ナーチャリング || 0);
    if (e && zan > 0) { w += zan; sum += zan * e.rate; }          // ふつうの残りは、そのリストの想定で
    if (nr != null && nur > 0) { w += nur; sum += nur * nr; }       // ナーチャリングの分は、ナーチャリングの想定で
  }
  return w ? sum / w : null;
}
// メンバーカードの想定：持っている（表示中の）リストの想定アポ率を、そのまま平均したもの。非表示のリストは入れない
function nmMemberListAvg(ls) {
  if (!_nmRates || !_nmRates.expected) return { rate: null, n: 0 };
  const vals = (ls || []).filter((x) => !x.hidden).map((x) => _nmRates.expected[String(x.id)]).filter((e) => e && isFinite(e.rate)).map((e) => e.rate);
  return { rate: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null, n: vals.length };
}
function nmSumRates(ls) {
  const o = { calls: 0, apos: 0 };
  for (const x of ls || []) { const r = _nmRates && _nmRates.byList && _nmRates.byList[String(x.id)]; if (r) { o.calls += r.calls; o.apos += r.apos; } }
  return o;
}
async function nmLoadRates() {
  try {
    const d = await (await fetch("/api/calls/apo-rates?months=3")).json();
    if (d && d.ok) { _nmRates = d; if (_nmHostMode == null && !(_nmSel && _nmSel.type === "planned")) { if (_nmSel) nmRenderDetail(); else nmRenderRoot(); } }
  } catch {}
}
async function nmLoad() {
  const body = $("nmBody"); if (!body) return;
  nmLoadRates();
  if (!_nmInit) { _nmInit = true;
    if ($("nmModeSeg")) $("nmModeSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      if (_nmMode === b.dataset.nmmode) return;
      _nmMode = b.dataset.nmmode; _nmSel = null; _nmChosen = new Set();
      $("nmModeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
      nmRenderRoot();
    }));
    if ($("nmReload")) $("nmReload").addEventListener("click", () => { _nmMembers = []; _nmSel = null; _nmChosen = new Set(); nmLoad(); });
    if ($("nmMakeBtn")) $("nmMakeBtn").addEventListener("click", nmGoMake);
    if ($("nmRevertNurture")) $("nmRevertNurture").addEventListener("click", nmRevertNurture);
    document.addEventListener("click", (e) => { if (!e.target.closest || !e.target.closest(".nm-kebab")) document.querySelectorAll(".nm-kmenu").forEach((m) => (m.hidden = true)); });
    if ($("nmHostBack")) $("nmHostBack").addEventListener("click", nmExitHost);
    if ($("nmMakeBtn") && !document.querySelector('[data-ls-pane="make"]')) $("nmMakeBtn").hidden = true;
  }
  body.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    await nmFetch();
    //   取り込みの画面から「振り分ける」で来たとき：そのリストの振り分けを開く（1回だけ）
    const u = new URL(location.href), pl = u.searchParams.get("plan");
    if (pl) { u.searchParams.delete("plan"); history.replaceState(null, "", u); if (nmPlanOf(pl)) _nmSel = { type: "planned", key: pl }; }
    nmRenderRoot();
  }
  catch (e) { body.innerHTML = '<div class="empty-state">読み込めませんでした</div>'; }
  hubAfterLoad();
}

// ===== リスト管理ハブ（概要／リスト／リサイクル／ナーチャリング／過去リスト） =====
const HUB_ICO = {"status": "M3 13h4v8H3zm7-5h4v13h-4zm7-5h4v18h-4z", "list": "M4 5h16v2.6H4zm0 5.7h16v2.6H4zm0 5.7h10v2.6H4z", "recycle": "M12 4a8 8 0 0 1 7.3 4.8H22l-3.6 4.4-3.6-4.4h2.3A6 6 0 0 0 6.4 10L4.6 9.1A8 8 0 0 1 12 4zM5.6 10.8l3.6 4.4H6.9a6 6 0 0 0 10.7 1.2l1.8.9A8 8 0 0 1 4.7 15.2H2z", "leaf": "M20 4C12.5 4 7 7.8 7 14.2c0 1.3.3 2.5.8 3.5L5 20.5 6.4 22l2.8-2.8c1 .5 2.1.8 3.3.8C18.6 20 20 13 20 4zm-8.3 13.9c-.5 0-1.1-.1-1.6-.3 2-3 4.5-5.6 7.4-7.6-2.9 1.2-5.6 3.6-7.8 6.4-.3-.7-.4-1.4-.4-2.2 0-4.8 3.6-7.6 8.6-8.1-.3 7-2.4 11.8-6.2 11.8z", "archive": "M3 4h18v4H3zm1 5h16v11H4zm5 3v2h6v-2z", "phone": "M6.6 4.5c-1 0-1.8.8-1.8 1.8 0 6.9 5.6 12.5 12.5 12.5 1 0 1.8-.8 1.8-1.8v-2.3c0-.9-.6-1.6-1.5-1.8l-2.3-.5c-.8-.2-1.6.2-2 .9l-.6 1a11 11 0 0 1-4.4-4.4l1-.6c.7-.4 1.1-1.2.9-2l-.5-2.3c-.2-.9-.9-1.5-1.8-1.5z", "cal": "M7 2v2H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2zm12 7v10H5V9zM7 11v2h2v-2zm4 0v2h2v-2zm4 0v2h2v-2z", "check": "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"};
const hubIco = (k) => `<svg class="hub-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${HUB_ICO[k]}"/></svg>`;
let _hubTab = "ls", _hubInit = false, _hubSum = null;   // 状況・振り分けのタブは出さないので、最初はリスト（2026-11-09 田中さん）
const hubMembers = () => (_nmMembers || []).filter((m) => !NM_EX.includes(String(m.email || "").toLowerCase()));
const hubNm = (e) => nmMemberName(String(e || "").toLowerCase()) || e || "（未割り当て）";
const hubMd = (v) => { const d = new Date(v); return isNaN(d) ? "" : `${d.getMonth() + 1}/${d.getDate()}`; };
function hubAfterLoad() {
  if (!_hubInit) {
    _hubInit = true;
    const bar = $("hubTabs");
    if (bar) bar.addEventListener("click", (e) => { const b = e.target.closest(".hub-tab"); if (b) hubShow(b.dataset.hub); });
  }
  hubShow(_hubTab);
  hubLoadSummary();
}
function hubShow(tab) {
  _hubTab = tab;
  document.querySelectorAll("#hubTabs .hub-tab").forEach((b) => b.classList.toggle("on", b.dataset.hub === tab));
  const pane = $("hubPane"), cards = $("nmCards"), host = $("nmEditHost");
  if (tab === "ls") {
    if (pane) pane.hidden = true;
    if (host && !host.hidden) return;   // 編集中はそのまま
    if (cards) cards.hidden = false;
    return;
  }
  if (host && !host.hidden) nmExitHost();
  if (cards) cards.hidden = true;
  if (pane) { pane.hidden = false; pane.innerHTML = '<div class="note">読み込んでいます…</div>'; }
  if (tab === "ov") hubRenderOverview();
  else if (tab === "rc") hubRenderRecycle(0);
  else if (tab === "nu") hubRenderNurture();
  else if (tab === "pl") hubRenderPast();
  else if (tab === "src") hubRenderSources();
  else if (tab === "sh") hubRenderSheet();
  else if (tab === "bx") hubRenderBox();
  else if (tab === "reg") hubRenderRegister();
}
// ===== 追加予定のリスト（2026-12-22 田中さん「リスト管理のところに追加予定のリスト枠をつくって、そこでリストの振り分けなどができるようにしたい」）=====
//   取り込んだリストは、まずここに入る。だれに何件かを決めて「追加する」を押すと、その人のリストになってかけられるようになる
let _nmPlan = { items: [], inside: [], can: false };
let _plnSt = { id: null, n: {}, on: new Set(), auto: true, more: false, msg: "", busy: false };   // 描き直しても、入れた件数が消えないように覚えておく
const nmPlanOf = (id) => (_nmPlan.items || []).find((x) => String(x.id) === String(id));
function nmPlanSection() {
  const its = _nmPlan.items || []; if (!its.length && !_nmPlan.can) return "";
  const num = (v) => Number(v || 0).toLocaleString();
  return `<div class="nm-sec"><div class="nm-sec-h">追加予定<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">取り込んだだけで、まだだれにも配っていないリスト。押すと振り分けられます</span></div><div class="nm-grid">`
    + its.map((x) => `<button type="button" class="nm-card kc-pln-card" data-plan="${x.id}"><div class="nm-card-name">${esc(x.name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">かける</span><span class="nm-zan-n">${num(x.kakeru)}</span></div><div class="nm-card-sub">全部で ${num(x.total)}件・${esc(new Date(x.at).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" }))} ${esc(nmMemberName(x.by) || "")}</div></button>`).join("")
    + (_nmPlan.can && $("mkShared") ? `<button type="button" class="nm-card kc-pln-add" data-planadd="1"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="#1d9e75" stroke-width="2.4" stroke-linecap="round"/></svg><div class="nm-card-name">リストを追加</div></button>` : "")
    + `</div></div>`;
}
const plnMax = (x) => Number(x.kakeru || 0) + (_plnSt.rec ? Number(x.recycle || 0) : 0);   // 振り分けられる件数（リサイクルも一緒に、を選んだときは足す）
function nmPlanEven() {
  const x = nmPlanOf(_plnSt.id); if (!x) return; const em = [..._plnSt.on], k = em.length; _plnSt.n = {};
  em.forEach((e, i) => { _plnSt.n[e] = Math.floor(plnMax(x) / k) + (i < plnMax(x) % k ? 1 : 0); });
}
function nmRenderPlanned(body) {
  const x = nmPlanOf(_nmSel.key);
  if (!x) { _nmSel = null; nmRenderCards(); return; }
  if (String(_plnSt.id) !== String(x.id)) { _plnSt = { id: x.id, n: {}, on: new Set((_nmPlan.inside || []).filter((m) => m.working).map((m) => m.email)), auto: true, more: false, msg: "", busy: false }; }
  if (_plnSt.auto) nmPlanEven();
  const num = (v) => Number(v || 0).toLocaleString();
  const ins = _nmPlan.inside || [], insSet = new Set(ins.map((m) => m.email));
  const others = _nmMembers.filter((m) => String(m.email || "").includes("@") && !insSet.has(String(m.email).toLowerCase()) && !NM_EX.includes(String(m.email).toLowerCase())).map((m) => ({ email: String(m.email).toLowerCase(), name: m.name || m.email }));
  const row = (m, isIn) => { const on = _plnSt.on.has(m.email); return `<label class="kc-pln-row${on ? " on" : ""}"><input type="checkbox" data-plnon="${esc(m.email)}"${on ? " checked" : ""}><span class="kc-pln-nm">${esc(m.name)}</span>${isIn ? `<span class="nm-att ${m.working ? "nm-att-on" : "nm-att-off"}">${m.working ? "今日出勤" : "今日はお休み"}</span>` : ""}<input type="number" class="kc-pln-n" min="0" data-plnn="${esc(m.email)}" value="${on ? Number(_plnSt.n[m.email] || 0) : ""}"${on ? "" : " disabled"}><span class="kc-pln-u">件</span></label>`; };
  const shownOthers = others.filter((m) => _plnSt.more || _plnSt.on.has(m.email));
  const why = Object.entries(x.why || {}).sort((a, b) => b[1] - a[1]);
  const tile = (l, n, sub) => `<div class="kc-pln-tile"><div class="kc-pln-tl">${esc(l)}</div><div class="kc-pln-tn">${num(n)}</div>${sub ? `<div class="kc-pln-ts">${esc(sub)}</div>` : ""}</div>`;
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="plnBack">← 戻る</button><div class="nm-detail-title">${esc(x.name)}<span class="nm-detail-n">追加予定・全部で ${num(x.total)}件・${esc(x.kind)}</span></div></div>
    <div class="kc-pln-tools"><button type="button" class="btn ghost" id="plnOpen">中身を見る</button>${_nmPlan.can ? `<button type="button" class="btn" id="plnPull">ほかのリストから引っ張る${x.skipped ? `（${num(x.skipped)}件あり）` : ""}</button>${x.noEmp ? `<button type="button" class="btn ghost" id="plnEmp">空の従業員数を調べる（${num(x.noEmp)}件）</button>` : ""}<button type="button" class="btn ghost" id="plnName">名前を変える</button><button type="button" class="btn ghost" id="plnCancel">取り消す</button>` : ""}<span class="rev-status" id="plnToolSt"></span></div>
    <div class="kc-pln-tiles">${tile("かける", x.kakeru, "振り分けられる件数")}${tile("リサイクル", x.recycle)}${tile("対象外", x.taishogai, why.map(([k, n]) => `${k} ${num(n)}`).join("・"))}${tile("アーカイブ", x.archive)}${x.qualified ? tile("Qualified", x.qualified) : ""}</div>
    ${!x.kakeru ? `<div class="note" style="margin:10px 0">いま振り分けられる「かける」リードがありません。${x.noEmp ? "従業員数が空のリードは対象外に入るため、「空の従業員数を調べる」を押すと、かけられるようになることがあります。" : ""}</div>` : ""}
    ${_nmPlan.can ? `<div class="kc-pln-box"><div class="kc-pln-h">だれに何件振り分けるか</div>
      ${x.recycle ? `<label class="kc-pln-rec"><input type="checkbox" id="plnRec"${_plnSt.rec ? " checked" : ""}> リサイクルの ${num(x.recycle)}件も一緒に振り分ける</label>` : ""}
      <div class="kc-pln-rows">${ins.map((m) => row(m, true)).join("")}${shownOthers.map((m) => row(m, false)).join("")}</div>
      ${others.length ? `<button type="button" class="reg-open" id="plnMore">${_plnSt.more ? "選んでいない人を隠す" : `ほかのメンバーも出す（${others.length}人）`}</button>` : ""}
      <div class="kc-pln-foot"><button type="button" class="btn ghost" id="plnEven">均等にする</button><span id="plnSum"></span><button type="button" class="btn" id="plnGo">この振り分けで追加する</button></div>
      <div class="rev-status" id="plnSt">${esc(_plnSt.msg)}</div>
      <div class="note" style="margin-top:8px">どの会社がだれに行くかは、混ぜて決めます。件数を減らすと、残りは追加予定に残ります。かける分を配り終えると、リサイクル・対象外などは未割り当てのリストに入ります。${x.nightly ? "<br>この種類のリストは毎日18:30の自動の戻しの対象です。インサイドに配った分も、夜に戻って、次に来る人へ配り直されます（ジャッジは残ります）。" : ""}</div>
      <div class="kc-pln-alt"><span class="note">だれに配るか決めずに、毎日の自動の割り振りに任せることもできます。</span><button type="button" class="btn ghost" id="plnRel">未割り当てに入れる</button></div></div>` : ""}`;
  const say = (id, t, err) => { const e = $(id); if (e) { e.textContent = t; e.style.color = err ? "#b0452f" : ""; } };
  const sum = () => [..._plnSt.on].reduce((a, e) => a + Number(_plnSt.n[e] || 0), 0);
  const total = () => { const s = sum(), left = plnMax(x) - s, e = $("plnSum"); if (!e) return; e.innerHTML = left < 0 ? `<b style="color:#b0452f">${num(-left)}件多いです</b>（振り分けられるのは ${num(plnMax(x))}件）` : `合計 <b>${num(s)}</b>件${left ? ` ／ 追加予定に残る ${num(left)}件` : ""}`; $("plnGo").disabled = _plnSt.busy || !s || left < 0; };
  const post = async (path, method, b) => { const r = await fetch(`/api/calls/planned/${x.id}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(b || {}) }); const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした。もう一度お試しください"); return d; };
  const reload = async () => { await nmFetch(); nmRenderRoot(); };
  $("plnBack").addEventListener("click", () => { _nmSel = null; nmRenderCards(); });
  $("plnOpen").addEventListener("click", () => openListFromSource(x.id, x.name, ""));
  if (!_nmPlan.can) return;
  total();
  body.querySelectorAll("[data-plnon]").forEach((c) => c.addEventListener("change", () => { const e = c.dataset.plnon; if (c.checked) { _plnSt.on.add(e); if (!_plnSt.auto && _plnSt.n[e] == null) _plnSt.n[e] = 0; } else { _plnSt.on.delete(e); delete _plnSt.n[e]; } nmRenderPlanned(body); }));
  body.querySelectorAll("[data-plnn]").forEach((c) => c.addEventListener("input", () => { _plnSt.auto = false; _plnSt.n[c.dataset.plnn] = Math.max(0, Math.floor(Number(c.value) || 0)); total(); }));
  if ($("plnMore")) $("plnMore").addEventListener("click", () => { _plnSt.more = !_plnSt.more; nmRenderPlanned(body); });
  $("plnEven").addEventListener("click", () => { _plnSt.auto = true; nmRenderPlanned(body); });
  if ($("plnRec")) $("plnRec").addEventListener("change", () => { _plnSt.rec = $("plnRec").checked; nmRenderPlanned(body); });
  $("plnPull").addEventListener("click", () => openPlanPull(x, reload));
  $("plnGo").addEventListener("click", async () => {
    const mem = [..._plnSt.on].map((e) => ({ email: e, n: Number(_plnSt.n[e] || 0) })).filter((m) => m.n > 0); if (!mem.length) return;
    const nm = (e) => ((ins.find((m) => m.email === e) || others.find((m) => m.email === e) || {}).name || e);
    if (!confirm(`「${x.name}」を振り分けます。\n\n${mem.map((m) => `・${nm(m.email)}　${m.n}件`).join("\n")}\n\n押すと、それぞれの「かける」に入ります。よろしいですか？`)) return;
    _plnSt.busy = true; total(); say("plnSt", "振り分けています…");
    try {
      const d = await post("/assign", "POST", { members: mem, withRecycle: !!_plnSt.rec });
      _plnSt.busy = false; _plnSt.auto = true; _plnSt.msg = `${num(d.moved)}件を振り分けました（${d.per.map((p) => `${p.name} ${p.n}`).join("・")}）`;
      const done = !d.rest, m = _plnSt.msg + (d.others ? `。残りの ${num(d.others)}件（リサイクル・対象外など）は未割り当てのリストに入れました` : "");
      if (done) { _nmSel = { type: "kind", key: x.kind, name: x.kind }; _plnSt.id = null; } await reload();   // 配り終えたら、入った先の種類（メルマガリストなど）のページへ（2026-12-23 田中さん）
      if (done) nmPlanToast(m);
    } catch (e) { _plnSt.busy = false; await nmFetch().catch(() => {}); _plnSt.msg = e.message; nmRenderRoot(); }
  });
  $("plnRel").addEventListener("click", async () => {
    if (!confirm(`「${x.name}」を未割り当てのリストに入れます。「かける」の ${num(x.kakeru)}件は、次の自動の割り振り（9:00・20:00）で配られます。よろしいですか？`)) return;
    try { await post("/release", "POST"); _nmSel = null; await reload(); nmPlanToast(`「${x.name}」を未割り当てのリストに入れました`); } catch (e) { say("plnSt", e.message, true); }
  });
  $("plnCancel").addEventListener("click", async () => {
    if (!confirm(`「${x.name}」の取り込みを取り消します。\n\n今回新しく入れたリードは kincall から消えます（元に戻せません）。ほかのリストから移してきたリードは、元のリストへ戻します。Salesforce のリードは消えません。\n\nよろしいですか？`)) return;
    try { const d = await post("/cancel", "POST"); _nmSel = null; await reload(); nmPlanToast(`取り消しました（消した ${num(d.deleted)}件${d.back ? `・元のリストへ戻した ${num(d.back)}件` : ""}）`); } catch (e) { say("plnToolSt", e.message, true); }
  });
  $("plnName").addEventListener("click", async () => {
    const v = prompt("リストの名前", x.name); if (v == null || !v.trim() || v.trim() === x.name) return;
    try { await post("", "PUT", { name: v.trim() }); await reload(); } catch (e) { say("plnToolSt", e.message, true); }
  });
  if ($("plnEmp")) $("plnEmp").addEventListener("click", async () => {
    const b = $("plnEmp"); b.disabled = true; let done = 0, hit = 0; const got = new Set();
    try {
      const d = await (await fetch(`/api/calls/planned/${x.id}/no-emp`)).json(); const all = d.items || [];
      for (let i = 0; i < all.length; i += 30) {   // Salesforce・gBizINFO・公式サイトだけで調べる（お金のかかる検索は使わない）
        const r = await fetch("/api/calls/enrich-employees", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: all.slice(i, i + 30), max: 30, mode: "cheap" }) });
        const e = await r.json().catch(() => ({})); if (!r.ok) throw new Error(e.error || "途中で止まりました。もう一度押すと続きから調べます");
        done += all.slice(i, i + 30).length; for (const y of e.results || []) if (y.employees != null) { hit++; got.add(y.id); }
        say("plnToolSt", `調べています… ${done}/${all.length}（見つかった ${hit}件）`);
      }
      //   無料の情報（Salesforce・gBizINFO）には、従業員数が入っていない会社が多い。残りは、聞いてからネット検索（Brave）で調べる（2026-12-23）
      const rest = all.filter((y) => !got.has(y.id));
      if (rest.length && confirm(`無料の情報では ${all.length}件のうち ${hit}件が分かりました。\n\n残りの ${rest.length}件を、ネット検索（Brave）で調べますか？\n検索の料金が ${rest.length}回分かかります。${Math.max(1, Math.ceil(rest.length * 1.5 / 60))}分ほどかかるので、終わるまでこの画面を開いたままにしてください。`)) {
        let k = 0;
        for (let i = 0; i < rest.length; i += 8) {
          const r = await fetch("/api/calls/enrich-employees", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: rest.slice(i, i + 8), max: 8, mode: "brave" }) });
          const e = await r.json().catch(() => ({})); if (!r.ok) throw new Error(e.error || "途中で止まりました。もう一度押すと続きから調べます");
          k += rest.slice(i, i + 8).length; hit += (e.results || []).filter((y) => y.employees != null).length;
          say("plnToolSt", `ネットで調べています… ${k}/${rest.length}（全部で ${hit}件が分かりました）`);
          if (e.braveStatus === 402) throw new Error(`Brave の契約の枠が切れているため、ここで止めました（${hit}件が分かりました）`);
        }
      }
      if (_nmSel && _nmSel.type === "planned" && String(_nmSel.key) === String(x.id)) { await reload(); say("plnToolSt", `${all.length}件のうち ${hit}件の従業員数が分かりました`); }
    } catch (e) { b.disabled = false; say("plnToolSt", e.message, true); }
  });
}
// 追加予定のリストへ、ほかのリストにあるリードを引っ張る（2026-12-23 田中さん「後から他のリストにあったものをメルマガリストに引っ張って来れるように」）
function plnPullRows(text) {
  const src = String(text || "").trim(); if (!src) return [];
  const fix = (r) => { const o = { company: r.company || "", phone: r.phone || "", email: r.email || "", leadId: r.leadId || "" }; const c = o.company.trim(); if (/@/.test(c)) { o.email = o.email || c; o.company = ""; } else if (/^[\d\s()+-]{9,}$/.test(c)) { o.phone = o.phone || c; o.company = ""; } return o; };
  //   表（カンマ・タブ区切り）は取り込みと同じ読み方、1行に1つだけの並びはそのまま（「株式会社〇〇」を見出しと間違えないように）
  if (/[,\t]/.test(src.split("\n")[0])) return csvParse(src).map(fix);
  return src.split(/\r?\n/).map((v) => v.replace(/^"|"$/g, "").trim()).filter((v) => v && !/^(会社名|企業名|会社|取引先名?|メール(アドレス)?|電話(番号)?)$/.test(v)).map((v) => fix({ company: v }));
}
function openPlanPull(x, reload) {
  document.querySelector(".kc-modal-back")?.remove();
  const back = document.createElement("div"); back.className = "kc-modal-back"; const num = (v) => Number(v || 0).toLocaleString();
  back.innerHTML = `<div class="kc-modal" style="width:min(920px,100%)"><div class="kc-modal-head"><b>ほかのリストから引っ張る</b><button type="button" class="kc-modal-x" aria-label="閉じる">×</button></div><div class="kc-modal-body">
    <div class="note" style="margin-bottom:10px">「${esc(x.name)}」に、ほかのリストにあるリードを移します。架電の履歴はそのまま残ります。</div>
    ${x.skipped ? `<button type="button" class="btn" id="ppSkip" style="margin-bottom:12px">取り込みで入らなかった ${num(x.skipped)}件を見る</button>` : ""}
    <textarea id="ppText" rows="6" style="width:100%;box-sizing:border-box;border:1px solid #cfe0d8;border-radius:10px;padding:10px;font:inherit;font-size:16px" placeholder="会社名・メールアドレス・電話番号を1行に1つ。開封リストのCSVをそのまま貼り付けてもかまいません"></textarea>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0 12px"><button type="button" class="btn" id="ppFind">探す</button><label class="btn ghost" style="cursor:pointer">CSVを選ぶ<input type="file" id="ppFile" accept=".csv,.txt,text/csv" hidden></label><span class="rev-status" id="ppSt"></span></div>
    <div id="ppOut"></div></div></div>`;
  document.body.appendChild(back);
  const el = (id) => back.querySelector("#" + id); const say = (t, ng) => { el("ppSt").textContent = t; el("ppSt").style.color = ng ? "#b0452f" : ""; };
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest(".kc-modal-x")) back.remove(); });
  const post = async (path, b) => { const r = await fetch(`/api/calls/planned/${x.id}/pull${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした。もう一度お試しください"); return d; };
  const find = async (b) => {
    say("探しています…"); el("ppOut").innerHTML = "";
    let d; try { d = await post("/find", b); } catch (e) { say(e.message, true); return; }
    say(`ほかのリストに ${num(d.items.length)}件ありました` + (d.inList ? `・もう入っている ${num(d.inList)}社` : "") + (d.notFoundN ? `・見つからない ${num(d.notFoundN)}社` : ""));
    const md = (v) => v ? new Date(v).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" }) : "";
    el("ppOut").innerHTML = (d.items.length ? `<div class="kc-pp-bar"><label><input type="checkbox" id="ppAll"> すべて選ぶ</label><button type="button" class="btn" id="ppGo"></button></div>
      <div class="note" style="margin:6px 0">ジャッジ・営業フォロー・アポのもの、対象外などは、はじめは選んでいません。移すと、いまの担当のリストからは消えます。</div>
      <div class="kc-pp-list">${d.items.map((i) => `<label class="kc-pp-row${i.banned ? " off" : ""}"><input type="checkbox" data-pp="${i.id}"${i.pick ? " checked" : ""}${i.banned ? " disabled" : ""}><span class="kc-pp-m"><b>${esc(i.company || "（会社名なし）")}</b>${i.person ? ` <span class="note">${esc(i.person)}</span>` : ""}<span class="note" style="display:block">${esc(i.owner)}・${esc(i.list || "")}</span></span><span class="kc-pp-s"><span class="kc-pp-tag${i.chase ? " wn" : ""}">${esc(i.chase ? (i.stage || i.status) : i.bucket)}</span><span class="note">${esc(i.how)}${i.last ? `・最終 ${md(i.last)}` : ""}</span></span></label>`).join("")}</div>` : "")
      + (d.notFoundN ? `<details class="note" style="margin-top:10px"><summary>見つからなかった ${num(d.notFoundN)}社（kincall のどのリストにもありません）</summary>${d.notFound.map(esc).join("、")}</details>` : "");
    if (!d.items.length) return;
    const bs = [...back.querySelectorAll("[data-pp]")].filter((c) => !c.disabled); const cnt = () => { const n = bs.filter((c) => c.checked).length; el("ppGo").textContent = `選んだ ${num(n)}件を引っ張る`; el("ppGo").disabled = !n; el("ppAll").checked = n === bs.length && n > 0; };
    bs.forEach((c) => c.addEventListener("change", cnt)); el("ppAll").addEventListener("change", () => { bs.forEach((c) => { c.checked = el("ppAll").checked; }); cnt(); }); cnt();
    el("ppGo").addEventListener("click", async () => {
      const ids = bs.filter((c) => c.checked).map((c) => Number(c.dataset.pp)); if (!ids.length || !confirm(`${num(ids.length)}件を「${x.name}」へ移します。いまの担当のリストからは消えます。よろしいですか？`)) return;
      el("ppGo").disabled = true; say("移しています…");
      try { const r = await post("", { ids }); back.remove(); _plnSt.auto = true; await reload(); nmPlanToast(`ほかのリストから ${num(r.moved)}件を引っ張りました`); } catch (e) { say(e.message, true); cnt(); }
    });
  };
  const go = () => { const rows = plnPullRows(el("ppText").value); if (!rows.length) return say("会社名・メールアドレス・電話番号のどれかを入れてください", true); find({ rows }); };
  el("ppFind").addEventListener("click", go);
  el("ppFile").addEventListener("change", async () => { const f = el("ppFile").files[0]; if (!f) return; el("ppText").value = await readCsvSmart(f); go(); });
  if (el("ppSkip")) el("ppSkip").addEventListener("click", () => find({ skipped: true }));
}
function nmPlanToast(t) { const b = $("nmBody"); if (!b) return; const d = document.createElement("div"); d.className = "kc-pln-done"; d.textContent = t; b.prepend(d); }
// 新しいリストを作る画面では、だれに配るかは聞かない（追加予定に入る）。すでにあるリストに追加するときだけ、今までどおり聞く
const kcToPlanned = () => !csvAddMode && !(appendTarget && appendTarget.id);
function kcPlannedUi() {
  const on = kcToPlanned(), sr = !(window.__kcAppend && window.__kcAppend.id);
  for (const [id, h] of [["csvShare", on], ["srShare", sr]]) {
    const box = $(id) && $(id).closest(".kc-share-box"); if (!box) continue; box.hidden = h;
    let n = box.previousElementSibling; if (!n || !n.classList.contains("kc-pln-note")) { n = document.createElement("div"); n.className = "kc-pln-note"; n.innerHTML = "作ったリストは、<b>リスト管理の「追加予定」</b>に入ります。だれに何件振り分けるかは、そこで決めます。"; box.before(n); }
    n.hidden = !h;
  }
}
// ===== リスト登録（2026-11-28 田中さん）：リストを作る・リストを種類に分ける・新規リストか過去失注リストかを分ける場所 =====
let _regKind = "", _regQ = "";
async function hubRenderRegister() {
  const pane = $("hubPane"); if (!pane || _hubTab !== "reg") return;
  if (!_nmLists.length && typeof nmLoad === "function") { await nmLoad(); if (_hubTab !== "reg") return; }
  const ev = [..._nmLists, ..._nmHiddenLists];
  const kinds = NM_LIST_KINDS.map((k) => k[0]);
  const q = _regQ.trim().toLowerCase();
  const rows = ev.filter((x) => (!_regKind || nmKindOf(x) === _regKind) && (!q || String(x.name || "").toLowerCase().includes(q) || nmMemberName(x.owner || "").toLowerCase().includes(q)))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || String(a.name).localeCompare(String(b.name), "ja"));
  const cnt = (f) => ev.filter(f).reduce((s0, x) => s0 + Number(x.全部 || 0), 0);
  const nNew = cnt((x) => nmCatOf(x) === "new"), nPast = cnt((x) => nmCatOf(x) === "past");
  const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
  pane.innerHTML = `<div class="reg-wrap">
    <div class="nm-head" style="margin-bottom:10px"><button type="button" class="btn" id="regMake">＋ 新しいリストを作る</button>
      <span class="reg-sum">新規リスト <b>${nNew.toLocaleString()}</b>件 ／ 過去失注リスト <b>${nPast.toLocaleString()}</b>件</span><span class="rev-status" id="regSt"></span></div>
    <div class="reg-filter"><select id="regKind"><option value="">すべての種類</option>${kinds.map((k) => opt(k, `${k}（${ev.filter((x) => nmKindOf(x) === k).length}）`, _regKind)).join("")}</select>
      <input type="search" id="regQ" placeholder="リスト名・持ち主で探す" value="${esc(_regQ)}"><span class="reg-n">${rows.length} リスト</span></div>
    <div class="reg-tbl-wrap"><table class="reg-tbl"><thead><tr><th>リスト名</th><th>持ち主</th><th style="text-align:right">件数</th><th>種類</th><th>新規／過去失注</th><th></th></tr></thead><tbody>
    ${rows.map((x) => { const auto = !x.list_kind; const autoC = !x.list_cat; return `<tr${x.hidden ? ' class="reg-hid"' : ""}>
      <td>${esc(x.name || "")}${x.hidden ? '<span class="reg-tag">非表示</span>' : ""}</td><td>${esc(nmMemberName(x.owner || "") || "（なし）")}</td><td style="text-align:right">${Number(x.全部 || 0).toLocaleString()}</td>
      <td><select data-regkind="${x.id}">${opt("", `自動（${nmListKind(x.name)}）`, auto ? "" : "x")}${kinds.map((k) => opt(k, k, auto ? "" : x.list_kind)).join("")}</select></td>
      <td><select data-regcat="${x.id}">${opt("", `自動（${nmCatOf({ ...x, list_cat: null }) === "past" ? "過去失注" : "新規"}）`, autoC ? "" : "x")}${opt("new", "新規リスト", autoC ? "" : x.list_cat)}${opt("past", "過去失注リスト", autoC ? "" : x.list_cat)}</select></td>
      <td><button type="button" class="reg-open" data-regopen="${x.id}" data-name="${esc(x.name || "")}" data-owner="${esc(x.owner || "")}">中身を見る</button></td></tr>`; }).join("")}
    </tbody></table></div></div>`;
  if (!document.querySelector('[data-ls-pane="make"]') && !$("mkShared")) $("regMake").hidden = true;   // 作れない人には出さない
  $("regMake").addEventListener("click", () => { pane.hidden = true; nmGoMake(); });
  $("regKind").addEventListener("change", (e) => { _regKind = e.target.value; hubRenderRegister(); });
  $("regQ").addEventListener("change", (e) => { _regQ = e.target.value; hubRenderRegister(); });
  const save = async (id, body) => {
    const st = $("regSt"); if (st) st.textContent = "保存しています…";
    const r = await fetch(`/api/calls/lists/${id}/kind`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) { if (st) st.textContent = d.error || "保存できませんでした"; return; }
    const x = ev.find((y) => String(y.id) === String(id)); if (x) Object.assign(x, "kind" in body ? { list_kind: body.kind || null } : {}, "cat" in body ? { list_cat: body.cat || null } : {});
    if (st) st.textContent = "保存しました";
    hubRenderRegister();
  };
  pane.querySelectorAll("[data-regkind]").forEach((sel) => sel.addEventListener("change", () => save(sel.dataset.regkind, { kind: sel.value })));
  pane.querySelectorAll("[data-regcat]").forEach((sel) => sel.addEventListener("change", () => save(sel.dataset.regcat, { cat: sel.value })));
  pane.querySelectorAll("[data-regopen]").forEach((b) => b.addEventListener("click", () => openListFromSource(b.dataset.regopen, b.dataset.name, b.dataset.owner)));
}

// ソースタブのリストのカードから、そのリストの中身（編集表）を開く。戻るとソースタブに戻る
function openListFromSource(id, name, owner) {
  if (!_edInit) orgLoadLists();
  _edVirtMember = ""; _edClMode = "";
  _edChosen.clear(); _edChosen.set(String(id), { name, owner });
  const shared = $("edShared"), slot = $("nmHostSlot");
  if (shared && slot) slot.appendChild(shared);
  _nmHostMode = "edit";
  const pane = $("hubPane"); if (pane) pane.hidden = true;
  nmHostShow(`${name}`);
  orgLoadEdit([String(id)]);
  if ($("edTableHead")) $("edTableHead").hidden = true;
}

// ソースからメンバーに配る（担当を書き換えるだけ）。均等／アポ率に応じて。先に配分を見てから実行する
async function openSourceDistribute(source, summary, label) {
  let mem = [];
  try { mem = ((await (await fetch("/api/calls/members")).json()).items || []).filter((m) => m.email); } catch {}
  const isFrame = String(source).startsWith("frame:");
  const isList = String(source).startsWith("list:");
  const lobj = isList ? Object.values(summary.lists || {}).flat().find((l) => "list:" + l.id === source) : null;
  const s0 = isList ? { 配れる未割り当て: lobj ? lobj.配れる : 0, 担当別: lobj ? Object.fromEntries(Object.entries(lobj.担当別 || {}).filter(([e]) => e)) : {} }
    : isFrame ? ((summary.frames || []).find((f) => "frame:" + f.key === source) || {}) : ((summary.sources || []).find((x) => x.source === source) || {});
  const owners = isList ? Object.keys(s0.担当別 || {}) : isFrame
    ? [...new Set((summary.sources || []).filter((x) => source === "frame:nurture" || x.枠 === source.slice(6)).flatMap((x) => Object.keys(x.担当別 || {})))]
    : Object.keys(s0.担当別 || {});
  const title = label || source;
  const inside = mem.filter((m) => m.インサイド);
  const others = mem.filter((m) => !inside.includes(m));
  const box = (m, on) => `<label class="sd-m"><input type="checkbox" value="${esc(m.email)}"${on ? " checked" : ""} /> ${esc(m.name || m.email)}</label>`;
  const m = openModal(`「${title}」をメンバーに配る`, `
    <div class="note" style="margin-bottom:8px">配ったリードは担当が変わるだけで、リストは増えません。ナーチャリング（ジャッジ・営業フォロー）とアポ・失注・アーカイブなどは配りません。</div>
    <div class="sd-row"><label>どこから
      <select id="sdFrom" class="kc-input" style="max-width:220px"><option value="">未割り当て（配れる ${Number(s0.配れる未割り当て || 0).toLocaleString()}件）</option>
      ${owners.map((e) => `<option value="${esc(e)}">${esc(hubNm(e))} の担当分</option>`).join("")}</select></label>
      <label>何件 <input id="sdN" type="number" min="1" class="kc-input" style="width:90px" value="100" /></label></div>
    <div class="sd-row"><label><input type="radio" name="sdMode" value="equal" checked /> 均等に配る</label>
      <label><input type="radio" name="sdMode" value="rate" /> ${isFrame ? "この枠" : isList ? "このリスト" : "このソース"}でのアポ率に応じて配る（直近60日）</label></div>
    <div style="font-size:12px;font-weight:700;margin:8px 0 4px">配る人</div>
    ${inside.length ? `<div class="sd-g">インサイド</div><div class="sd-ms">${inside.map((x) => box(x, true)).join("")}</div>` : ""}
    ${others.length ? `<div class="sd-g">セールス・ほか</div><div class="sd-ms">${others.map((x) => box(x, false)).join("")}</div>` : ""}
    <div id="sdPrev" style="margin-top:10px"></div>
    <div class="modal-actions" style="margin-top:10px"><button type="button" class="btn ghost" id="sdCalc">配分を見る</button><button type="button" class="btn" id="sdGo" disabled>この配分で配る</button></div>`, { wide: true });
  const body = () => ({
    source, from: m.el.querySelector("#sdFrom").value, n: m.el.querySelector("#sdN").value,
    mode: (m.el.querySelector('input[name="sdMode"]:checked') || {}).value || "equal",
    members: [...m.el.querySelectorAll(".sd-m input:checked")].map((x) => x.value),
  });
  const go = m.el.querySelector("#sdGo"), prev = m.el.querySelector("#sdPrev");
  m.el.querySelectorAll("input,select").forEach((el) => el.addEventListener("change", () => { go.disabled = true; prev.innerHTML = ""; }));
  m.el.querySelector("#sdCalc").addEventListener("click", async () => {
    const b = body();
    if (!b.members.length) { prev.innerHTML = '<div class="note" style="color:#b0452f">配る人を選んでください</div>'; return; }
    prev.innerHTML = '<div class="note">計算しています…</div>';
    try {
      const r = await fetch("/api/calls/sources/distribute", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...b, dryRun: true }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "計算できませんでした");
      prev.innerHTML = `<div class="note">配れるのは ${d.available.toLocaleString()}件 のうち ${d.total.toLocaleString()}件 です。</div>
        <table class="sh-table" style="width:100%"><tr><th>メンバー</th><th style="text-align:right">${isFrame ? "この枠" : isList ? "このリスト" : "このソース"}のアポ率</th><th style="text-align:right">配る件数</th></tr>
        ${d.plan.map((p) => `<tr><td>${esc(hubNm(p.email))}</td><td style="text-align:right">${p.アポ率 == null ? "—" : p.アポ率 + "%"}<span style="color:#8aa39a;font-size:11px">${p.架電数 ? `（${p.アポ}/${p.架電数}）` : "（記録なし）"}</span></td><td style="text-align:right"><b>${p.件数}</b></td></tr>`).join("")}</table>`;
      go.disabled = !d.total;
    } catch (e) { prev.innerHTML = `<div class="note" style="color:#b0452f">${esc(e.message)}</div>`; }
  });
  go.addEventListener("click", async () => {
    go.disabled = true; go.textContent = "配っています…";
    try {
      const r = await fetch("/api/calls/sources/distribute", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body()) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "配れませんでした");
      m.close(); alert(`${d.done.toLocaleString()}件を配りました`); hubRenderSources();
    } catch (e) { alert(e.message); go.disabled = false; go.textContent = "この配分で配る"; }
  });
}

// --- ソース（どこから来たリードか）：ソースごとの件数（担当別・未割り当て）と、「要確認」のリストを選び直す
let _srcSel = "frame:new";   // ソースタブで選んでいるもの（frame:キー か ソース名）
let _srcListView = "member";  // ソースのリストの見せ方：member（メンバー別）／list（リスト別）
try { if (localStorage.getItem("kcSrcLv") === "list") _srcListView = "list"; } catch {}
// リスト名を短く見せる（ソース名と重なる前置き・「【復活】」は印にする）
function srcListLabel(name) {
  let n = String(name || "");
  const revived = /【\s*復活\s*】/.test(n);
  n = n.replace(/【\s*復活\s*】/g, "")
    .replace(/^(インターン生最新用だよ|インターン最新だよ|インターン最新版リスト|DOC_フロッグリスト|フロッグリスト|DOC過去失注|過去リスト)\s*[-－]?\s*/, "")
    .trim() || String(name || "");
  return `${revived ? '<span class="sc-tagr">復活</span>' : ""}${esc(n)}`;
}
// メンバー別：人ごとに、このソースで持っているリード数・アポ率と、その人のリストを並べる
function srcMemberView(ls, rt, R, rate, rcls) {
  const by = new Map();
  for (const l of ls) for (const [e, n] of Object.entries(l.担当別 || {})) {
    const k = e || "";
    if (!by.has(k)) by.set(k, { email: k, total: 0, lists: [] });
    const o = by.get(k); o.total += n; o.lists.push({ ...l, mine: n });
  }
  const arr = [...by.values()].sort((a, b) => (a.email ? 0 : 1) - (b.email ? 0 : 1) || b.total - a.total);
  return `<div class="sc-mv">` + arr.map((m) => {
    const mr = m.email && rt && rt.mem ? rt.mem[m.email] : null;
    const name = m.email ? hubNm(m.email) : "未割り当て";
    const rowsH = m.lists.sort((a, b) => b.mine - a.mine).map((l) => {
      const lr = (R.byList || {})[`${_srcSel}|${l.id}`];
      return `<div class="sc-mv-r"><span class="sc-mv-ln" title="${esc(l.name)}">${srcListLabel(l.name)}</span><span class="sc-mv-c">${l.mine.toLocaleString()}件</span><span class="sc-r ${rcls(lr)}">${rate(lr)}</span>
        <span class="sc-mv-a"><button type="button" class="sc-mini sc-lc-open" data-id="${l.id}" data-name="${esc(l.name)}" data-owner="${esc(l.owner || "")}">中身</button><button type="button" class="sc-mini sc-lc-give" data-id="${l.id}" data-name="${esc(l.name)}">配る</button></span></div>`;
    }).join("");
    return `<div class="sc-mv-card${m.email ? "" : " none"}">
      <div class="sc-mv-h"><span class="sc-mv-name">${esc(name)}</span><span class="sc-mv-t"><b>${m.total.toLocaleString()}</b>件・${m.lists.length}リスト</span><span class="sc-r ${rcls(mr)}" title="このソースでのアポ率（直近3か月）">${rate(mr)}</span></div>
      ${rowsH}</div>`;
  }).join("") + `</div>`;
}
async function hubRenderSources() {
  const pane = $("hubPane"); if (!pane || _hubTab !== "src") return;
  try {
    const d = await (await fetch("/api/calls/sources?_=" + Date.now(), { cache: "no-store" })).json();
    if (!d.ok) throw new Error(d.error || "読み込めませんでした");
    if (_hubTab !== "src") return;
    const unk = (d.sources || []).find((x) => x.source === "要確認");
    const bdg = $("hubBSrc"); if (bdg) bdg.textContent = unk && unk.件数 ? `要確認 ${unk.件数}` : "";
    const R = d.rates || { months: [], bySrc: {}, byFrame: {}, all: {} };
    const rate = (o) => (o && o.calls) ? (Math.round(o.apos / o.calls * 1000) / 10).toFixed(1) + "%" : "—";
    const rcls = (o) => { if (!o || !o.calls) return ""; const v = o.apos / o.calls * 100; return v >= 2 ? "g" : v >= 0.5 ? "y" : "r"; };
    const FC = { new: "#0f6e56", past: "#993c1d", nurture: "#185fa5", other: "#5f5e5a" };
    const frames = d.frames || [];
    const srcOf = (k) => (d.sources || []).filter((x) => x.枠 === k);
    // 左：枠とソースの一覧
    const left = frames.map((f) => {
      const fr = R.byFrame[f.key];
      const items = f.key === "nurture" ? "" : srcOf(f.key).map((x) => {
        const sr = R.bySrc[x.source];
        return `<button type="button" class="sc-li${_srcSel === x.source ? " on" : ""}" data-sel="${esc(x.source)}"><span>${esc(x.source)}</span><span class="sc-r ${rcls(sr)}">${rate(sr)}</span></button>`;
      }).join("");
      return `<button type="button" class="sc-gh${_srcSel === "frame:" + f.key ? " on" : ""}" data-sel="frame:${f.key}" style="--fc:${FC[f.key]}"><span>${esc(f.label)}</span><span class="sc-r ${rcls(fr)}">${rate(fr)}</span></button>${items}`;
    }).join("") + (() => {
      const o = srcOf("other");
      return o.length ? `<div class="sc-gh2">その他・要確認</div>` + o.map((x) => `<button type="button" class="sc-li${_srcSel === x.source ? " on" : ""}" data-sel="${esc(x.source)}"><span>${esc(x.source)}</span><span class="sc-r">${Number(x.件数).toLocaleString()}件</span></button>`).join("") : "";
    })();
    // 右：選んだものの詳しい中身
    const isFrame = _srcSel.startsWith("frame:");
    const fk = isFrame ? _srcSel.slice(6) : "";
    const fobj = isFrame ? frames.find((f) => f.key === fk) : null;
    const sobj = isFrame ? null : (d.sources || []).find((x) => x.source === _srcSel);
    const rt = isFrame ? R.byFrame[fk] : R.bySrc[_srcSel];
    let right = "";
    if (!fobj && !sobj) right = `<div class="note">左から選んでください。</div>`;
    else {
      const title = isFrame ? fobj.label : sobj.source;
      const 件数 = isFrame ? fobj.件数 : sobj.件数;
      const 配れる = isFrame ? fobj.配れる未割り当て : sobj.配れる未割り当て;
      const 未架電 = isFrame ? srcOf(fk).reduce((a, x) => a + (x.未架電 || 0), 0) : sobj.未架電;
      const nur = isFrame ? null : sobj.ナーチャリング;
      // 担当別（件数＝そのソースで担当しているリード数、アポ率＝直近3か月にその人がかけた分）
      const holders = {};
      (isFrame ? (fk === "nurture" ? [] : srcOf(fk)) : [sobj]).forEach((x) => Object.entries(x.担当別 || {}).forEach(([e, n]) => { holders[e] = (holders[e] || 0) + n; }));
      Object.keys((rt && rt.mem) || {}).forEach((e) => { if (!(e in holders)) holders[e] = 0; });
      const hs = Object.entries(holders).sort((a, b) => b[1] - a[1]).slice(0, 12);
      const hmax = Math.max(1, ...hs.map((h) => h[1]));
      const hRows = hs.map(([e, n]) => { const mr = rt && rt.mem && rt.mem[e]; return `<div class="sc-hb"><span class="sc-hn">${esc(hubNm(e))}</span><div class="sc-bar"><i style="width:${Math.round(n / hmax * 100)}%"></i></div><span class="sc-hc">${n.toLocaleString()}件</span><span class="sc-r ${rcls(mr)}">${rate(mr)}</span></div>`; }).join("");
      const months = R.months || [];
      const mvals = months.map((ym) => (rt && rt.m && rt.m[ym]) || null);
      const mmax = Math.max(0.001, ...mvals.map((o) => o && o.calls ? o.apos / o.calls : 0));
      const mBars = months.map((ym, i) => { const o = mvals[i]; const v = o && o.calls ? o.apos / o.calls : 0; return `<div class="sc-mc"><div class="sc-mb" style="height:${Math.max(3, Math.round(v / mmax * 54))}px"></div><span>${Number(ym.slice(5))}月 ${rate(o)}</span><small>${o ? `${o.apos}/${o.calls}` : "—"}</small></div>`; }).join("");
      right = `<div class="sc-dh"><span class="sc-dt">${esc(title)}</span>${fk === "nurture" ? "" : ""}<button type="button" class="btn" id="scGive">メンバーに配る</button></div>
        <div class="sc-k4">
          <div class="sc-k"><span>件数</span><b>${Number(件数 || 0).toLocaleString()}</b></div>
          <div class="sc-k"><span>アポ率（直近3か月）</span><b class="sc-r ${rcls(rt)}">${rate(rt)}</b><small>${rt ? (rt.byLeads ? `ジャッジにした ${rt.calls.toLocaleString()}件のうちアポ ${rt.apos.toLocaleString()}件` : `${rt.apos.toLocaleString()} / ${rt.calls.toLocaleString()}コール`) : ""}</small></div>
          <div class="sc-k"><span>未架電</span><b>${fk === "nurture" ? "—" : Number(未架電 || 0).toLocaleString()}</b></div>
          <div class="sc-k"><span>配れる未割り当て</span><b>${Number(配れる || 0).toLocaleString()}</b></div>
        </div>
        ${nur != null ? `<div class="note" style="margin:6px 0 0">このうちナーチャリング（ジャッジ・営業フォロー）${Number(nur).toLocaleString()}件は、ナーチャリングの枠で数えます。</div>` : ""}
        <div class="sc-st">担当別（担当しているリード数と、その人のアポ率）</div>
        ${hRows || '<div class="note">まだ担当がいません。</div>'}
        <div class="sc-st">月ごとのアポ率</div>
        <div class="sc-mo">${mBars}</div>
        ${isFrame ? "" : (() => {
          const ls = (d.lists || {})[_srcSel] || [];
          if (!ls.length) return "";
          const seg = `<div class="sc-seg"><button type="button" data-lv="member" class="${_srcListView === "member" ? "on" : ""}">メンバー別</button><button type="button" data-lv="list" class="${_srcListView === "list" ? "on" : ""}">リスト別</button></div>`;
          if (_srcListView === "member") return `<div class="sc-st sc-st2">このソースのリスト（${ls.length}本）${seg}</div>` + srcMemberView(ls, rt, R, rate, rcls);
          return `<div class="sc-st sc-st2">このソースのリスト（${ls.length}本）${seg}</div><div class="sc-lc-grid">` + ls.map((l) => {
            const lr = (R.byList || {})[`${_srcSel}|${l.id}`];
            const ws = Object.entries(l.担当別 || {}).sort((a, b) => b[1] - a[1]);
            const tot = Math.max(1, l.件数);
            const pal = ["#85b7eb", "#5dcaa5", "#afa9ec", "#f0997b", "#fac775", "#97c459"];
            const bar = ws.map(([e, n], i) => `<span title="${esc(e ? hubNm(e) : "未割り当て")} ${n}件" style="width:${n / tot * 100}%;background:${e ? pal[i % pal.length] : "#d3d1c7"}"></span>`).join("");
            const who = ws.slice(0, 3).map(([e, n]) => `${esc(e ? hubNm(e) : "未割り当て")} ${n}`).join("・");
            return `<div class="sc-lc">
              <div class="sc-lc-h"><span class="sc-lc-n" title="${esc(l.name)}">${srcListLabel(l.name)}</span><span class="sc-r ${rcls(lr)}">${rate(lr)}</span></div>
              <div class="sc-lc-k"><span><b>${l.件数.toLocaleString()}</b>件</span><span>未架電 ${l.未架電.toLocaleString()}</span><span>配れる ${l.配れる.toLocaleString()}</span>${l.ナーチャリング ? `<span class="hub-src-nur">ナーチャ ${l.ナーチャリング}</span>` : ""}</div>
              <div class="sc-lc-bar">${bar}</div>
              <div class="sc-lc-w">${who}${ws.length > 3 ? ` ほか${ws.length - 3}人` : ""}</div>
              <div class="sc-lc-a"><button type="button" class="btn ghost sc-lc-open" data-id="${l.id}" data-name="${esc(l.name)}" data-owner="${esc(l.owner || "")}">中身を見る</button><button type="button" class="btn ghost sc-lc-give" data-id="${l.id}" data-name="${esc(l.name)}">このリストから配る</button></div>
            </div>`;
          }).join("") + `</div>`;
        })()}`;
    }
    // 要確認のリスト
    const opts = (d.choices || []).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    const unkRows = (d.unknownLists || []).map((l) => `<tr data-id="${l.id}">
        <td>${esc(l.name)}</td><td style="text-align:right">${l.n.toLocaleString()}</td>
        <td><select class="kc-input hub-src-sel" style="max-width:200px"><option value="">（選ぶ）</option>${opts}<option value="その他">その他</option></select></td>
        <td><button type="button" class="btn ghost hub-src-go" style="padding:4px 12px">決める</button> <span class="hub-src-st"></span></td></tr>`).join("");
    pane.innerHTML = `
      <div class="sc-wrap"><div class="sc-left">${left}</div><div class="sc-right">${right}</div></div>
      ${unkRows ? `<details class="sc-unk"${_srcSel === "要確認" ? " open" : ""}><summary>要確認のリスト（${(d.unknownLists || []).length}本）をソースに振り分ける</summary>
        <p class="note">いろいろなソースが混ざっていて、自動で決められなかったリストです。リストごとにソースを選ぶと、そのリストのリードにまとめて付けます。</p>
        <div style="overflow-x:auto"><table class="sh-table" style="width:100%"><tr><th>リスト</th><th style="text-align:right">件数</th><th>ソース</th><th></th></tr>${unkRows}</table></div></details>` : ""}`;
    pane.querySelectorAll("[data-sel]").forEach((b) => b.addEventListener("click", () => { _srcSel = b.dataset.sel; hubRenderSources(); }));
    const give = $("scGive");
    if (give) give.addEventListener("click", () => openSourceDistribute(_srcSel, d, isFrame && fobj ? fobj.label : _srcSel));
    pane.querySelectorAll("[data-lv]").forEach((b) => b.addEventListener("click", () => { _srcListView = b.dataset.lv; try { localStorage.setItem("kcSrcLv", _srcListView); } catch {} hubRenderSources(); }));
    pane.querySelectorAll(".sc-lc-give").forEach((b) => b.addEventListener("click", () => openSourceDistribute("list:" + b.dataset.id, d, b.dataset.name)));
    pane.querySelectorAll(".sc-lc-open").forEach((b) => b.addEventListener("click", () => openListFromSource(b.dataset.id, b.dataset.name, b.dataset.owner)));
    pane.querySelectorAll(".hub-src-go").forEach((btn) => btn.addEventListener("click", async () => {
      const tr = btn.closest("tr"), sel = tr.querySelector(".hub-src-sel"), st = tr.querySelector(".hub-src-st");
      if (!sel.value) { st.textContent = "ソースを選んでください"; return; }
      btn.disabled = true; st.textContent = "付けています…";
      try {
        const r = await fetch(`/api/calls/lists/${tr.dataset.id}/source`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: sel.value }) });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || "できませんでした");
        st.textContent = `${j.updated}件に付けました`;
        setTimeout(() => hubRenderSources(), 800);
      } catch (e) { st.textContent = e.message; btn.disabled = false; }
    }));
  } catch (e) { pane.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}
async function hubLoadSummary() {
  try {
    const d = await (await fetch("/api/calls/hub/summary?_=" + Date.now(), { cache: "no-store" })).json();
    if (!d.ok) return;
    _hubSum = d;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set("hubBRc", d.recycle ? d.recycle.thisWeek : "");
    set("hubBNu", d.nurture && d.nurture.late ? `期限切れ ${d.nurture.late}` : "");
    set("hubBPl", d.past && d.past.total ? Math.round(d.past.called / d.past.total * 100) + "%" : "");
    if (_hubTab === "ov") hubRenderOverview();
  } catch {}
}

// --- 概要
function hubRenderOverview() {
  const pane = $("hubPane"); if (!pane || _hubTab !== "ov") return;
  const d = _hubSum;
  const zanOf = (e) => (_nmLists || []).filter((x) => String(x.owner || "").toLowerCase() === e).reduce((a, x) => a + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
  const totalZan = (_nmLists || []).filter((x) => String(x.owner || "").trim()).reduce((a, x) => a + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
  const weekCalls = d ? Object.values(d.weekCalls || {}).reduce((a, n) => a + n, 0) : 0;
  const nu = (d && d.nurture) || { week: 0, late: 0, byMember: {} };
  const past = d && d.past;
  const pct = past && past.total ? Math.round(past.called / past.total * 100) : 0;
  const pastBy = {};
  if (past && past.byOwner) for (const [k, v] of Object.entries(past.byOwner)) pastBy[String(k).replace(/[\s　]/g, "")] = v;
  const kpi = (cc, go, t, v, unit, dsc, al) => `<div class="hub-kpi" style="--cc:${cc}" data-go="${go}"><div class="t">${t}</div><div class="v">${v}<small>${unit}</small></div><div class="d">${dsc}</div>${al || ""}</div>`;
  const rows = hubMembers().map((m) => {
    const e = String(m.email || "").toLowerCase();
    const nb = nu.byMember[e] || { week: 0, late: 0 };
    const pb = pastBy[String(m.name || "").replace(/[\s　]/g, "")];
    return `<tr${nb.late ? ' class="late"' : ""} data-e="${esc(e)}"><td><b>${esc(m.name || e)}</b></td><td class="r">${zanOf(e).toLocaleString()}</td><td class="r">${Number((d && d.weekCalls && d.weekCalls[e]) || 0).toLocaleString()}</td><td class="r">${nb.week}</td><td class="r">${nb.late ? `<span class="hub-pill red">${nb.late}</span>` : '<span class="dim">0</span>'}</td><td class="r">${pb && pb.total ? Math.round(pb.called / pb.total * 100) + "%" : '<span class="dim">—</span>'}</td></tr>`;
  }).join("");
  pane.innerHTML = `<div class="hub-grid4">
      ${kpi("#1d9e75", "ls", hubIco("list") + "かける残り（全メンバー）", totalZan.toLocaleString(), "件", `今週の架電 ${weekCalls.toLocaleString()}件`)}
      ${kpi("#7b57d6", "rc", hubIco("recycle") + "今週復活させる", d && d.recycle ? d.recycle.thisWeek.toLocaleString() : "…", "件", "復活目安が今週に来たもの（前回と別のメンバーへ）")}
      ${kpi("#e0912b", "nu", hubIco("leaf") + "ナーチャリング 今日から7日", nu.week.toLocaleString(), "件", "次回架電日が7日以内", nu.late ? `<span class="hub-alert red">期限切れ ${nu.late}件</span>` : '<span class="hub-alert green">期限切れなし</span>')}
      ${kpi("#2f86c9", "pl", hubIco("archive") + "過去リスト アプローチ率", past ? pct : "…", "%", past ? `${past.total.toLocaleString()}件中 ${past.called.toLocaleString()}件にアプローチ済み` : "SFと突き合わせています…", past ? `<span class="hub-alert green">アポ再獲得 ${past.apo}件</span>` : "")}
    </div>
    <div class="hub-card" style="margin-top:14px"><div class="hub-h">${hubIco("status")}メンバー別の状況 <span class="note">赤＝ナーチャリングの期限切れがある人。行を押すとその人のリストへ</span></div>
      <div style="overflow-x:auto"><table class="hub-tbl"><tr><th>メンバー</th><th class="r">かける残り</th><th class="r">今週の架電</th><th class="r">ナーチャ7日</th><th class="r">期限切れ</th><th class="r">過去リスト アプローチ</th></tr>${rows}</table></div></div>`;
  pane.querySelectorAll(".hub-kpi").forEach((k) => k.addEventListener("click", () => hubShow(k.dataset.go)));
  pane.querySelectorAll("tr[data-e]").forEach((tr) => tr.addEventListener("click", () => {
    _nmSel = { type: "owner", key: tr.dataset.e, name: hubNm(tr.dataset.e) }; _nmChosen = new Set();
    hubShow("ls"); nmRenderDetail();
  }));
}

// --- リサイクル
let _hubRc = { week: 0, items: [], buckets: [], groups: [], group: "", pick: new Set(), temp: "" };
async function hubRenderRecycle(week) {
  const pane = $("hubPane"); if (!pane) return;
  _hubRc.week = week; _hubRc.pick = new Set();
  try {
    const d = await (await fetch(`/api/calls/hub/recycle?week=${week}&group=${encodeURIComponent(_hubRc.group)}&_=${Date.now()}`, { cache: "no-store" })).json();
    if (!d.ok) throw new Error(d.error || "");
    _hubRc.items = d.items || []; _hubRc.buckets = d.buckets || []; _hubRc.groups = d.groups || [];
  } catch (e) { pane.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message || "")}</div>`; return; }
  hubRcDraw();
}
function hubRcDraw() {
  const pane = $("hubPane"); if (!pane || _hubTab !== "rc") return;
  const WK = ["今週", "来週", "再来週", "3週後", "それ以降"];
  const xs = _hubRc.items.filter((x) => !_hubRc.temp || x.temp === _hubRc.temp);
  const tcls = { A: "red", B: "amb", C: "blu" };
  const allN = _hubRc.groups.reduce((a, g) => a + g.n, 0), allW = _hubRc.groups.reduce((a, g) => a + g.thisWeek, 0);
  pane.innerHTML = `<div class="hub-card">
    <div class="hub-h">${hubIco("list")}グループ <span class="note">リサイクルはグループごとに管理。選んだグループの分だけ出します</span></div>
    <div class="hub-grps"><button type="button" class="hub-grp${_hubRc.group === "" ? " on" : ""}" data-g="">すべて<span>${allN.toLocaleString()}件・今週 ${allW}</span></button>
      ${_hubRc.groups.map((g) => `<button type="button" class="hub-grp${_hubRc.group === g.id ? " on" : ""}" data-g="${esc(g.id)}">${esc(g.name)}<span>${g.n.toLocaleString()}件・今週 ${g.thisWeek}</span></button>`).join("")}</div>
    <div class="hub-h" style="margin-top:14px">${hubIco("recycle")}復活のタイミング <span class="note">断り理由ごとの「復活までの目安（週）」から算出（期限を過ぎたものは今週に入ります）</span></div>
    <div class="hub-tl">${WK.map((l, i) => { const b = _hubRc.buckets[i] || { n: 0, A: 0, B: 0, C: 0 }; return `<button type="button" class="hub-tlc${i === _hubRc.week ? " on" : ""}" data-w="${i}"><div class="l">${l}</div><div class="n">${b.n.toLocaleString()}</div><div class="r"><span class="ra">A ${b.A}</span><span class="rb">B ${b.B}</span><span class="rc">C ${b.C}</span></div></button>`; }).join("")}</div>
    <div class="hub-bar"><label><input type="checkbox" id="hubRcAll"> すべて選ぶ</label><span>選択 <b id="hubRcN">0</b> 件</span>
      <select id="hubRcTemp"><option value="">温度：すべて</option>${["A", "B", "C"].map((t) => `<option${_hubRc.temp === t ? " selected" : ""}>${t}</option>`).join("")}</select>
      <span style="flex:1"></span><button type="button" class="btn ghost" id="hubRcRevert">配った復活を全部リサイクルに戻す</button><button type="button" class="btn" id="hubRcMake" disabled>選んだ分で「復活リスト」を作る</button></div>
    <div class="hub-scroll"><table class="hub-tbl"><tr><th></th><th>温度</th><th>会社名</th><th>断り理由</th><th>リサイクルに入った</th><th>復活目安</th><th>前回の担当</th><th>グループ</th><th>元のリスト</th><th>次回の担当（ルール）</th><th>時間帯</th></tr>
      ${xs.slice(0, 1500).map((x) => `<tr><td><input type="checkbox" class="hub-rcck" data-id="${x.id}"></td><td><span class="hub-pill ${tcls[x.temp] || ""}">${esc(x.temp)}</span></td><td><b>${esc(x.company)}</b></td><td>${esc(x.tag || "—")}</td><td>${hubMd(x.since)}</td><td>${hubMd(x.due)}</td><td>${esc(hubNm(x.prev))}</td><td class="dim2">${esc(x.group || "—")}</td><td class="dim2">${esc(x.list || "—")}</td><td>${esc(x.next || "—")}</td><td>${esc(x.slot || "")}</td></tr>`).join("") || '<tr><td colspan="11" class="dim" style="padding:18px">この週の候補はありません</td></tr>'}</table></div>
    <div id="hubRcAssign"></div></div>`;
  pane.querySelectorAll(".hub-tlc").forEach((b) => b.addEventListener("click", () => hubRenderRecycle(+b.dataset.w)));
  pane.querySelectorAll(".hub-grp").forEach((b) => b.addEventListener("click", () => { _hubRc.group = b.dataset.g; hubRenderRecycle(_hubRc.week); }));
  $("hubRcTemp").addEventListener("change", (e) => { _hubRc.temp = e.target.value; _hubRc.pick = new Set(); hubRcDraw(); });
  const sync = () => { $("hubRcN").textContent = _hubRc.pick.size; $("hubRcMake").disabled = !_hubRc.pick.size; };
  pane.querySelectorAll(".hub-rcck").forEach((c) => c.addEventListener("change", () => { c.checked ? _hubRc.pick.add(+c.dataset.id) : _hubRc.pick.delete(+c.dataset.id); sync(); }));
  $("hubRcAll").addEventListener("change", (e) => { pane.querySelectorAll(".hub-rcck").forEach((c) => { c.checked = e.target.checked; c.checked ? _hubRc.pick.add(+c.dataset.id) : _hubRc.pick.delete(+c.dataset.id); }); sync(); });
  $("hubRcMake").addEventListener("click", hubRcAssignPanel);
  $("hubRcRevert").addEventListener("click", hubRcRevert);
}
// 配ったリサイクル復活を、全部リサイクルに戻す（件数を確認してから）
async function hubRcRevert() {
  const call = async (dryRun) => {
    const r = await fetch("/api/calls/hub/recycle/revert", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun }) });
    const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした"); return d;
  };
  try {
    const p = await call(true);
    if (!p.total) { alert("配っているリサイクル復活はありません。"); return; }
    const lines = Object.entries(p.byOwner || {}).sort((a, b) => b[1] - a[1]).map(([e, n]) => `・${(p.names && p.names[e]) || e}：${n}件`).join("\n");
    const glines = Object.entries(p.byGroup || {}).sort((a, b) => b[1] - a[1]).map(([g, n]) => `・${g}：${n}件`).join("\n");
    if (!confirm(`配っているリサイクル復活 ${p.total}件（${p.lists}リスト）を、グループごとの「リサイクル - グループ名」リストへ戻します。\n\n【担当者別】\n${lines}\n\n【戻すグループ】\n${glines}\n\n担当は外します（ステージは変えません）。空になった復活リストは非表示にします。\n\n戻しますか？`)) return;
    const d = await call(false);
    await nmFetch().catch(() => {});
    hubLoadSummary();
    await hubRenderRecycle(_hubRc.week);
    const pane = $("hubPane"); if (pane) pane.insertAdjacentHTML("afterbegin", `<div class="hub-done">${hubIco("check")}${d.moved}件をグループごとのリサイクルに戻しました（復活リスト ${d.hiddenLists}件を非表示）</div>`);
  } catch (e) { alert("失敗：" + (e.message || "")); }
}
function hubRcAssignPanel() {
  const box = $("hubRcAssign"); if (!box) return;
  const sel = _hubRc.items.filter((x) => _hubRc.pick.has(x.id));
  const ms = hubMembers();
  box.innerHTML = `<div class="hub-h" style="margin-top:14px">割り振り <span class="note">人ごとの件数を入れる（空欄は0）。復活は前回と別のメンバーへ＝前回の担当者には入りません</span></div>
    <div class="hub-assign">${ms.map((m) => { const e = String(m.email || "").toLowerCase(); const own = sel.filter((x) => x.prev === e).length; return `<div class="hub-am"><div class="nm">${esc(m.name || e)}</div>${own ? `<div class="ld warn">前回担当の ${own}件は入りません</div>` : '<div class="ld">&nbsp;</div>'}<input type="number" min="0" class="hub-amn" data-e="${esc(e)}" placeholder="0"> 件</div>`; }).join("")}</div>
    <div class="hub-bar" style="margin-top:10px"><button type="button" class="btn ghost" id="hubRcEven">均等に入れる</button><span id="hubRcSum" class="dim"></span><span style="flex:1"></span><button type="button" class="btn" id="hubRcGo">この割り振りで復活リストを作る</button><span class="rev-status" id="hubRcSt"></span></div>`;
  const ins = [...box.querySelectorAll(".hub-amn")];
  const sum = () => { const t = ins.reduce((a, i) => a + (+i.value || 0), 0); $("hubRcSum").innerHTML = `割り振り ${t} / 選択 ${sel.length} 件${t !== sel.length ? ' <b style="color:#c03e56">（数が合っていません）</b>' : ""}`; };
  ins.forEach((i) => i.addEventListener("input", sum)); sum();
  $("hubRcEven").addEventListener("click", () => { const n = sel.length; ins.forEach((i, k) => { i.value = Math.floor(n / ins.length) + (k < n % ins.length ? 1 : 0); }); sum(); });
  $("hubRcGo").addEventListener("click", async () => {
    // 件数どおりに、前回の担当者以外から順に取っていく
    const pool = sel.slice(); const assign = []; let short = 0;
    for (const i of ins) {
      let n = +i.value || 0; if (!n) continue;
      const e = i.dataset.e, ids = [];
      for (let k = 0; k < pool.length && n > 0;) { if (pool[k].prev !== e) { ids.push(pool[k].id); pool.splice(k, 1); n--; } else k++; }
      short += n;
      if (ids.length) assign.push({ email: e, ids });
    }
    if (!assign.length) { $("hubRcSt").textContent = "件数を入れてください"; return; }
    if (short && !confirm(`前回の担当者と重なるため、${short}件は割り振れませんでした。残りで作りますか？`)) return;
    $("hubRcSt").textContent = "作っています…";
    try {
      const r = await fetch("/api/calls/hub/recycle/make", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assign }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || "作れませんでした");
      await nmFetch().catch(() => {});
      hubLoadSummary();
      await hubRenderRecycle(_hubRc.week);
      const st = $("hubPane"); if (st) st.insertAdjacentHTML("afterbegin", `<div class="hub-done">${hubIco("check")}${d.moved}件を「${esc(d.name)}」として割り振りました（それぞれのかける画面に出ます）</div>`);
    } catch (e) { $("hubRcSt").textContent = "失敗：" + (e.message || ""); }
  });
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// 複数選べるプルダウン（チェック式）。sel は Set（直接更新）
function hubMsel(id, title, opts, sel) {
  const on = opts.filter((o) => sel.has(o.v));
  const label = on.length === 0 ? `${title}：すべて` : on.length === 1 ? `${title}：${on[0].label.replace(/（.*）$/, "")}` : `${title}：${on.length}人`;
  return `<div class="hub-msel" id="${id}"><button type="button" class="hub-msel-btn${on.length ? " on" : ""}">${esc(label)} ▾</button><div class="hub-msel-pop" hidden>
    <div class="hub-msel-acts"><button type="button" data-all="1">全員</button><button type="button" data-none="1">すべて外す</button><button type="button" class="ok" data-ok="1">決定</button></div>
    ${opts.map((o) => `<label class="hub-msel-it"><input type="checkbox" value="${esc(o.v)}"${sel.has(o.v) ? " checked" : ""}> ${esc(o.label)}</label>`).join("") || '<div class="dim" style="padding:6px">いません</div>'}</div></div>`;
}
function hubWireMsel(id, sel, onDone) {
  const box = $(id); if (!box) return;
  const btn = box.querySelector(".hub-msel-btn"), pop = box.querySelector(".hub-msel-pop");
  const apply = () => { sel.clear(); pop.querySelectorAll("input:checked").forEach((c) => sel.add(c.value)); pop.hidden = true; document.removeEventListener("mousedown", out); onDone(); };
  const out = (e) => { if (!box.contains(e.target)) apply(); };
  btn.addEventListener("click", () => {
    if (!pop.hidden) { apply(); return; }
    const r = btn.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - 300, r.left)) + "px"; pop.style.top = (r.bottom + 4) + "px";
    pop.hidden = false; document.addEventListener("mousedown", out);
  });
  pop.querySelector("[data-all]").addEventListener("click", () => pop.querySelectorAll("input").forEach((c) => { c.checked = true; }));
  pop.querySelector("[data-none]").addEventListener("click", () => pop.querySelectorAll("input").forEach((c) => { c.checked = false; }));
  pop.querySelector("[data-ok]").addEventListener("click", apply);
}
// --- ナーチャリング
let _hubNu = { items: [], shifts: {}, todayStart: "", day: "all", who: new Set(), to: new Set(), pick: new Set() };
async function hubRenderNurture() {
  const pane = $("hubPane"); if (!pane) return;
  try {
    const d = await (await fetch("/api/calls/hub/nurture?_=" + Date.now(), { cache: "no-store" })).json();
    if (!d.ok) throw new Error(d.error || "");
    _hubNu.items = d.items || []; _hubNu.shifts = d.shifts || {}; _hubNu.todayStart = d.todayStart; _hubNu.pick = new Set();
  } catch (e) { pane.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message || "")}</div>`; return; }
  hubNuDraw();
}
function hubNuDraw() {
  const pane = $("hubPane"); if (!pane || _hubTab !== "nu") return;
  const t0 = new Date(_hubNu.todayStart).getTime(), DAY = 86400000, WD = "日月火水木金土";
  const dayIdx = (x) => { const t = new Date(x.next).getTime(); return t < t0 ? -1 : Math.floor((t - t0) / DAY); };
  const cnt = (i) => _hubNu.items.filter((x) => dayIdx(x) === i).length;
  let xs = _hubNu.items.filter((x) => _hubNu.day === "all" ? true : dayIdx(x) === _hubNu.day);
  if (_hubNu.who.size) xs = xs.filter((x) => _hubNu.who.has(x.who));
  xs.sort((a, b) => new Date(a.next) - new Date(b.next));
  const ms = hubMembers();
  const whoList = [...new Set(_hubNu.items.map((x) => x.who))].map((e) => ({ v: e, label: hubNm(e), n: _hubNu.items.filter((x) => x.who === e).length })).sort((a, b) => b.n - a.n);
  // 振り分ける日（日付を選んでいればその日、それ以外は今日）の出勤予定
  const tIdx = typeof _hubNu.day === "number" && _hubNu.day >= 0 ? _hubNu.day : 0;
  const tDate = new Date(t0 + tIdx * DAY + 9 * 3600000);
  const tKey = tDate.toISOString().slice(0, 10);
  const hm = (m) => m == null ? "" : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  const work = new Map((_hubNu.shifts[tKey] || []).map((x) => [x.email, x]));
  const workLabel = (e) => { const w = work.get(e); return w ? `出勤 ${hm(w.start)}${w.end != null ? "〜" + hm(w.end) : ""}` : "出勤予定なし"; };
  const msSorted = ms.slice().sort((a, b) => (work.has(String(b.email || "").toLowerCase()) ? 1 : 0) - (work.has(String(a.email || "").toLowerCase()) ? 1 : 0));
  const dayLabel = `${tDate.getUTCMonth() + 1}/${tDate.getUTCDate()}（${WD[tDate.getUTCDay()]}）`;
  const workers = [...work.values()];
  pane.innerHTML = `<div class="hub-card">
    <div class="hub-h">${hubIco("leaf")}これからかける予定 <span class="note">日付を押すとその日の分。赤＝期限切れ（過ぎたのにまだかけていない）。もう一度押すと全部に戻ります</span></div>
    <div class="hub-week"><button type="button" class="hub-wd late${_hubNu.day === -1 ? " on" : ""}" data-d="-1"><div class="l">期限切れ</div><div class="n">${cnt(-1)}</div></button>
      ${[0, 1, 2, 3, 4, 5, 6].map((i) => { const dd = new Date(t0 + i * DAY + 9 * 3600000); return `<button type="button" class="hub-wd${i === 0 ? " today" : ""}${_hubNu.day === i ? " on" : ""}" data-d="${i}"><div class="l">${dd.getUTCMonth() + 1}/${dd.getUTCDate()}（${WD[dd.getUTCDay()]}）</div><div class="n">${cnt(i)}</div></button>`; }).join("")}</div>
    <div class="hub-bar"><label><input type="checkbox" id="hubNuAll"> すべて選ぶ</label><span>選択 <b id="hubNuN">0</b> 件</span>
      ${hubMsel("hubNuWho", "担当", whoList.map((w) => ({ v: w.v, label: `${w.label}（${w.n}）` })), _hubNu.who)}<span style="flex:1"></span>
      ${hubMsel("hubNuTo", "移す先", msSorted.map((m) => { const e = String(m.email || "").toLowerCase(); return { v: e, label: `${m.name || m.email}（${workLabel(e)}）` }; }), _hubNu.to)}
      <button type="button" class="btn" id="hubNuMove" disabled>選んだ人へ移す</button>
      <button type="button" class="btn ghost" id="hubNuEven" disabled>${workers.length ? `${dayLabel}の出勤者へ均等に` : "予定が少ない人へ均等に"}</button><span class="rev-status" id="hubNuSt"></span></div>
    <div class="hub-shift">${hubIco("cal")}<b>${dayLabel}の出勤</b>：${workers.length ? workers.map((w) => `<span class="hub-shift-m">${esc(hubNm(w.email) || w.name)} <span class="dim">${hm(w.start)}${w.end != null ? "〜" + hm(w.end) : ""}</span></span>`).join("") : '<span class="dim">出勤管理に予定が入っていません</span>'}</div>
    <div class="hub-scroll"><table class="hub-tbl"><tr><th></th><th>次回架電</th><th>会社名</th><th>ステージ</th><th>最終結果</th><th>担当</th><th>元のリスト</th></tr>
      ${xs.slice(0, 2000).map((x) => { const late = new Date(x.next).getTime() < t0; const dd = new Date(x.next); const days = Math.ceil((t0 - dd.getTime()) / DAY); return `<tr><td><input type="checkbox" class="hub-nuck" data-id="${x.id}"></td><td>${hubMd(x.next)} ${String(dd.getHours()).padStart(2, "0")}:${String(dd.getMinutes()).padStart(2, "0")}${late ? ` <span class="hub-pill red">${days}日過ぎ</span>` : ""}</td><td><b>${esc(x.company)}</b></td><td>${esc(x.stage)}</td><td>${esc(x.status)}</td><td>${esc(hubNm(x.who))}${work.has(x.who) ? "" : ' <span class="hub-pill amb" title="振り分ける日の出勤予定がありません">休み</span>'}</td><td class="dim2">${esc(x.list || "—")}</td></tr>`; }).join("") || '<tr><td colspan="7" class="dim" style="padding:18px">該当するリードはありません</td></tr>'}</table></div></div>`;
  pane.querySelectorAll(".hub-wd").forEach((b) => b.addEventListener("click", () => { const d = +b.dataset.d; _hubNu.day = _hubNu.day === d ? "all" : d; _hubNu.pick = new Set(); hubNuDraw(); }));
  const sync = () => { $("hubNuN").textContent = _hubNu.pick.size; $("hubNuMove").disabled = !_hubNu.pick.size || !_hubNu.to.size; $("hubNuEven").disabled = !_hubNu.pick.size; };
  hubWireMsel("hubNuWho", _hubNu.who, () => { _hubNu.pick = new Set(); hubNuDraw(); });
  hubWireMsel("hubNuTo", _hubNu.to, sync);
  pane.querySelectorAll(".hub-nuck").forEach((c) => c.addEventListener("change", () => { c.checked ? _hubNu.pick.add(+c.dataset.id) : _hubNu.pick.delete(+c.dataset.id); sync(); }));
  $("hubNuAll").addEventListener("change", (e) => { pane.querySelectorAll(".hub-nuck").forEach((c) => { c.checked = e.target.checked; c.checked ? _hubNu.pick.add(+c.dataset.id) : _hubNu.pick.delete(+c.dataset.id); }); sync(); });

  const send = async (groups) => {
    $("hubNuSt").textContent = "移しています…";
    try {
      let n = 0;
      for (const [to, ids] of groups) {
        const r = await fetch("/api/calls/targets/assign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, to, bumpLate: true }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "移せませんでした"); n += d.moved || ids.length;
      }
      await hubRenderNurture(); hubLoadSummary();
      const st = $("hubNuSt"); if (st) st.textContent = `${n}件を移しました（期限切れだったものは、今日の予定に付け替えました）`;
    } catch (e) { const st = $("hubNuSt"); if (st) st.textContent = "失敗：" + (e.message || ""); }
  };
  // 移す先を複数選んだら、その人たちへ順番に配る（今の担当者には戻さない）
  $("hubNuMove").addEventListener("click", () => {
    const tos = [..._hubNu.to]; if (!tos.length) return;
    const groups = new Map(); let k = 0, skipped = 0;
    for (const id of _hubNu.pick) {
      const it = _hubNu.items.find((x) => x.id === id);
      let e = null;
      for (let t = 0; t < tos.length; t++) { const c = tos[(k + t) % tos.length]; if (!it || c !== it.who) { e = c; k = (k + t + 1) % tos.length; break; } }
      if (!e) { skipped++; continue; }
      if (!groups.has(e)) groups.set(e, []); groups.get(e).push(id);
    }
    const lateN = [..._hubNu.pick].filter((id) => { const it = _hubNu.items.find((x) => x.id === id); return it && new Date(it.next).getTime() < t0; }).length;
    if (tos.length > 1 || skipped || lateN) {
      const lines = [...groups.entries()].map(([e, ids]) => `・${hubNm(e)}：${ids.length}件`).join("\n");
      if (!confirm(`次のように移します。\n\n${lines}${skipped ? `\n\n（今の担当と同じ人しかいない ${skipped}件は動かしません）` : ""}${lateN ? `\n\n期限切れの ${lateN}件は、次回架電を「今日」に付け替えます（期限切れの数から今日の数へ移ります）。` : ""}\n\nよろしいですか？`)) return;
    }
    send([...groups.entries()]);
  });
  $("hubNuEven").addEventListener("click", () => {
    // 今日から7日の予定が少ない人から順に、1件ずつ配る（元の担当には戻さない）
    // その日の出勤者がいれば出勤者だけに、いなければ全員に
    const pool = workers.length ? workers.map((w) => w.email) : ms.map((m) => String(m.email || "").toLowerCase());
    const load = new Map(pool.map((e) => [e, 0]));
    for (const x of _hubNu.items) if (load.has(x.who) && new Date(x.next).getTime() >= t0) load.set(x.who, load.get(x.who) + 1);
    const groups = new Map();
    for (const id of _hubNu.pick) {
      const it = _hubNu.items.find((x) => x.id === id);
      const cand = [...load.entries()].filter(([e]) => !it || e !== it.who).sort((a, b) => a[1] - b[1]);
      if (!cand.length) continue;
      const e = cand[0][0]; load.set(e, cand[0][1] + 1);
      if (!groups.has(e)) groups.set(e, []); groups.get(e).push(id);
    }
    const lines = [...groups.entries()].map(([e, ids]) => `・${hubNm(e)}：${ids.length}件`).join("\n");
    if (confirm(`次のように配ります。\n\n${lines}\n\nよろしいですか？`)) send([...groups.entries()]);
  });
}

// --- 過去リスト
async function hubRenderPast() {
  const pane = $("hubPane"); if (!pane) return;
  pane.innerHTML = '<div class="note">SFの失注商談と架電記録を突き合わせています…（少し時間がかかります）</div>';
  let d;
  try { d = await (await fetch("/api/calls/hub/past?_=" + Date.now(), { cache: "no-store" })).json(); if (!d.ok) throw new Error(d.error || ""); }
  catch (e) { pane.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message || "")}</div>`; return; }
  if (_hubTab !== "pl") return;
  const pc = (a, b) => b ? Math.round(a / b * 100) : 0;
  const row = (label, v) => { const a = v.contact, b = v.called - v.contact; return `<tr><td>${esc(label)}</td><td style="width:100%"><div class="hub-stack"><i class="s1" style="width:${pc(a, v.total)}%"></i><i class="s2" style="width:${pc(b, v.total)}%"></i></div></td><td class="r"><b>${pc(v.called, v.total)}%</b></td><td class="r dim">${v.called}/${v.total}</td><td class="r">${v.apo ? `<span class="hub-pill grn">アポ ${v.apo}</span>` : ""}</td></tr>`; };
  const own = Object.entries(d.byOwner || {}).sort((a, b) => b[1].total - a[1].total);
  const mon = Object.entries(d.byMonth || {}).sort((a, b) => a[0].localeCompare(b[0]));
  pane.innerHTML = `<div class="hub-card"><div class="hub-h">${hubIco("archive")}アプローチの進み具合 <span class="note">アプローチ＝失注日のあとに1回以上架電したもの（失注日が分からないものは全期間）</span></div>
      <div class="hub-funnel">
        <div class="fs a"><div class="l">失注リード</div><div class="n">${d.total.toLocaleString()}</div><div class="p">過去リストの全件</div></div>
        <div class="fs b"><div class="l">アプローチ済み</div><div class="n">${d.called.toLocaleString()}</div><div class="p">${pc(d.called, d.total)}%・残り ${(d.total - d.called).toLocaleString()}件</div></div>
        <div class="fs c"><div class="l">担当者と接触</div><div class="n">${d.contact.toLocaleString()}</div><div class="p">アプローチの ${pc(d.contact, d.called)}%</div></div>
        <div class="fs d"><div class="l">アポ再獲得</div><div class="n">${d.apo.toLocaleString()}</div><div class="p">接触の ${pc(d.apo, d.contact)}%</div></div>
      </div></div>
    <div class="hub-grid2" style="margin-top:14px">
      <div class="hub-card"><div class="hub-h">担当別（商談所有者）</div><div class="hub-legend"><span style="--c:#0f7a58">接触</span><span style="--c:#5DCAA5">かけた（接触なし）</span><span style="--c:#d7e7df">まだ</span></div><table class="hub-tbl">${own.map(([k, v]) => row(k, v)).join("")}</table></div>
      <div class="hub-card"><div class="hub-h">失注後次回アクション月別</div><div class="hub-legend"><span style="--c:#0f7a58">接触</span><span style="--c:#5DCAA5">かけた</span><span style="--c:#d7e7df">まだ</span></div><table class="hub-tbl">${mon.map(([k, v]) => row(k === "未設定" ? k : k.replace("-", "/"), v)).join("")}</table></div>
    </div>`;
}
function nmRenderRoot() { if (_nmSel) nmRenderDetail(); else nmRenderCards(); }
// 今日の出勤（出勤管理のカレンダー）。メールか名前でカードとつなぐ
let _nmShift = null, _nmShiftDay = "";
function nmTodayStr() { const d = new Date(Date.now() + 9 * 3600000); return d.toISOString().slice(0, 10); }
async function nmLoadShift() {
  const day = nmTodayStr();
  if (_nmShift && _nmShiftDay === day) return;
  try {
    const d = await (await fetch(`/api/inside-shifts?from=${day}&to=${day}`)).json();
    const byEmail = new Map(), byName = new Map();
    for (const x of (d && d.shifts) || []) {
      if (x.absent) continue;   // 欠席にした日は「今日はお休み」（自動の割り振りの判定と同じ）（2026-11-29）
      const o = { start: x.start_min, end: x.end_min };
      if (x.email) byEmail.set(String(x.email).toLowerCase(), o);
      if (x.name) byName.set(String(x.name).replace(/[\s　]/g, ""), o);
    }
    _nmShift = { byEmail, byName, holiday: (d && d.holidays && d.holidays[day]) || "" }; _nmShiftDay = day;
    if (_nmHostMode == null && !_nmSel) nmRenderCards();
  } catch { _nmShift = { byEmail: new Map(), byName: new Map(), holiday: "" }; _nmShiftDay = day; }
}
function nmShiftOf(email) {
  if (!_nmShift) return undefined;   // まだ読み込んでいない
  return _nmShift.byEmail.get(String(email || "").toLowerCase()) || _nmShift.byName.get(String(nmMemberName(email) || "").replace(/[\s　]/g, "")) || null;
}
function nmHm(m) { m = Number(m); if (!isFinite(m)) return ""; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; }
function nmShiftBadge(email) {
  const sh = nmShiftOf(email);
  if (sh === undefined) return "";
  if (!sh) return `<div class="nm-shift off">今日はお休み</div>`;
  const nowJ = new Date(Date.now() + 9 * 3600000), nowMin = nowJ.getUTCHours() * 60 + nowJ.getUTCMinutes();
  const st = sh.start != null && sh.end != null ? (nowMin < sh.start ? "これから" : nowMin <= sh.end ? "出勤中" : "終わり") : "出勤";
  return `<div class="nm-shift on ${st === "出勤中" ? "now" : st === "終わり" ? "done" : ""}"><span class="nm-shift-dot"></span>${st}${sh.start != null ? ` ${nmHm(sh.start)}〜${nmHm(sh.end)}` : ""}</div>`;
}
function nmRenderCards() {
  const body = $("nmBody"); if (!body) return;
  if (_nmMode === "group") return nmRenderGroupCards(body);
  // メンバー別：所有者で束ねてチーム（セールス／インサイド／他）に振り分け
  const byOwner = new Map();
  const orphan = [];   // 所有者なし（誰にも振り分けられていない・アーカイブ・リサイクル）
  for (const x of _nmLists) { const k = String(x.owner || "").toLowerCase(); if (!k) { if (!["アーカイブ", "リサイクル"].includes(String(x.name || "").trim())) orphan.push(x); continue; } if (!byOwner.has(k)) byOwner.set(k, []); byOwner.get(k).push(x); }
  const buckets = { sales: [], inside: [], other: [] };
  for (const [email, ls] of byOwner) buckets[nmTeamOf(email)].push({ email, ls });
  const secs = [["sales", "セールス"], ["inside", "インサイド"], ["other", "他"]];
  let html = "", any = false;
  // 全リスト（2026-11-08 田中さん）：アーカイブ・リサイクル以外の全部のリストを1枚に。押すと全部のリストが並ぶ
  {
    const allLs = _nmLists.filter((x) => !["アーカイブ", "リサイクル"].includes(String(x.name || "").trim()));
    const zanA = allLs.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
    const nurA = allLs.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0);
    html += nmPlanSection();
    html += `<div class="nm-sec"><div class="nm-sec-h">全体</div><div class="nm-grid">${(() => {
      // すべてのリスト（2026-11-25 田中さん「kincall に入っている全てのリストをまとめたリストカードを作って」）
      //   「全リスト」はかける画面に出ているリストだけ。こちらは非表示にしたリスト・アーカイブ・リサイクルも入れた、kincall にあるリストの全部
      const ev = [..._nmLists, ..._nmHiddenLists];
      //   件数は、リストに入っているリードの全部（残りだけでなく、かけ終わったもの・リサイクル・アーカイブも）（2026-11-26 田中さん「すべてのリストはそこにある全ての件数で」）
      //   共有の「アーカイブ」「リサイクル」リストなど、一覧に出していないリストのリードも足す（2026-11-28 田中さん「すべてのリストとステージ別の合計は一緒？」）
      const evIds = new Set(ev.map((x) => String(x.id)));
      const bl = ((_nmStage && _nmStage.all) || {}).byList || {};
      const extra = Object.entries(bl).filter(([k]) => !evIds.has(k));
      const extraN = extra.reduce((s0, [, v]) => s0 + Number(v || 0), 0);
      const allE = ev.reduce((s0, x) => s0 + Number(x.全部 || 0), 0) + extraN;
      return `<button type="button" class="nm-card nm-allcard nm-everycard" data-owner="__every__" title="非表示にしたリスト・共有のアーカイブ／リサイクルのリストも含めた、kincall にあるリストの全部"><div class="nm-card-name">すべてのリスト</div><div class="nm-card-zan"><span class="nm-zan-lb">全</span><span class="nm-zan-n">${allE.toLocaleString()}</span></div><div class="nm-card-sub">${ev.length + extra.length} リスト（表示 ${_nmLists.length}・非表示 ${_nmHiddenLists.length}${extra.length ? `・共有 ${extra.length}` : ""}）</div></button>`;
    })()}${NM_SHOW_TYPE_CARDS ? `<button type="button" class="nm-card nm-allcard" data-owner="__all__"><div class="nm-card-name">全リスト</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zanA.toLocaleString()}</span></div><div class="nm-card-sub">ナーチャリング ${nurA.toLocaleString()}・${allLs.length} リスト</div>${_nmRates && _nmRates.byCaller ? `<div class="nm-rates">${nmRatePill(Object.values(_nmRates.byCaller).reduce((s, o) => ({ calls: s.calls + Number((o && o.calls) || 0), apos: s.apos + Number((o && o.apos) || 0) }), { calls: 0, apos: 0 }), "全体のアポ率（直近3か月・全員）")}</div>` : ""}</button>${_nmTree ? _nmTree.map((f) => f.name === "リサイクル" ? nmSpecialCard("recycle", "リサイクル", _nmStage.recycle, "ステージ＝リサイクル（全体）") : f.name === "アーカイブ" ? nmSpecialCard("archive", "アーカイブ", _nmStage.archive, "ステージ＝アーカイブ・使われていない番号（全体）") : nmTypeCardHtml(f)).join("") : ""}` : ""}`;   // すべてのリストの隣に、内訳（かける・リサイクル…）を並べる（2026-11-29 田中さん）。閉じるのは内訳のあと
    // ステージ別（すべてのリストから）（2026-11-26 田中さん「ステージ別のリストを作りたい。かける（ステージが空白・-・NEW・担当者未接触・コネクト情報獲得・ジャッジ）、リサイクル、アーカイブ。すべてのリストから」）
    //   押すと、そのステージのリードを1つの表で開く（リストそのものは動かさない）
    { const sa = _nmStage.all || {};
      html += ``
        + nmSpecialCard("kakeru", "かける", sa.kakeru, "ステージが空白・-・NEW・新規・担当者未接触・コネクト情報獲得・ジャッジ・コールド・潜在顧客（従業員数100〜500）")
        + nmStageGrpCard("recycle", "リサイクル", sa.recycle, "ステージ＝リサイクル（従業員数100〜500）。押すと新規／過去失注")
        + nmSpecialCard("archive", "アーカイブ", sa.archive, "ステージ＝アーカイブ・使われていない番号")
        + nmSpecialCard("qualified", "Qualified", sa.qualified, "ステージ＝Qualified・コンバート")
        + nmSpecialCard("taishogai", "対象外", sa.taishogai, "アプローチ禁止の会社、従業員数が空白・-・99以下・501以上、協同組合・病院・市役所、未割り当ての失注4回以上")
        + nmSpecialCard("mailreply", "メルマガの返信あり", sa.mailReplied, "メルマガに返信があり、リストから外したところ。押すと理由と「戻す」（対象外にも入っています）")
        // 未割り当てのリストの、かけるステージ・従業員数100〜500を、失注の回数で分けたもの（2026-11-27 田中さん「さっきの未割当をステージ別に移動させて」）
        //   リサイクル・未割り当ては1枚にまとめ、押すと「新規」「過去失注」の2枚が下に出る（2026-11-27 田中さん）
        //   未割り当てはステージではないので、箱は出さない。未割り当てのリードは、それぞれのステージの箱（かける・リサイクル・対象外など）に入っている（2026-11-28 田中さん）

        + `</div>`
        + (_nmStageGrp === "recycle" ? `<div class="nm-sec-h" style="margin-top:10px;font-size:12px">リサイクルの内訳</div><div class="nm-grid">`
            + nmSpecialCard("recyclenew", "リサイクル・新規", sa.recycleNew, "クロスの失注0回")
            // 新規のリサイクルを A/B/C で（2026-11-27 田中さん）
            + nmSpecialCard("recyclerevive", "新規・今週復活", sa.recycleNewRevive, "A・B・Cの中から、今週かけ直す価値があると AI が判定したもの（毎週月曜に判定）")
            + nmSpecialCard("recyclenewa", "新規・A", sa.recycleNewA, "見込みあり（B・C以外）")
            + nmSpecialCard("recyclenewb", "新規・B", sa.recycleNewB, "冒頭NG・受付ブロック・コールのみ。かける人が変われば見込みあり")
            + nmSpecialCard("recyclenewc", "新規・C", sa.recycleNewC, "かけてこないで・採用やってない・担当じゃない・見込みなし")
            + nmSpecialCard("recyclepast", "リサイクル・過去失注", sa.recyclePast, "クロスの失注1回以上")
            + nmSpecialCard("recyclein", "リサイクル（すべて）", sa.recycle, "新規と過去失注の両方") + `</div>`
          : _nmStageGrp === "unassigned" ? `<div class="nm-sec-h" style="margin-top:10px;font-size:12px">未割り当ての内訳</div><div class="nm-grid">`
            + nmSpecialCard("unassignednew", "未割り当て・新規", sa.unassignedNew, "従業員数100〜500・かけるステージ・クロスの失注0回")
            + nmSpecialCard("unassignedpast", "未割り当て・過去失注", sa.unassignedPast, "従業員数100〜500・かけるステージ・クロスの失注1〜3回") + `</div>`
          : "")
        + `</div>`;
      //   リスト別（2026-11-28 田中さん）：リストの名前で種類に分ける。押すとその種類のリストが並ぶ。どれにも当てはまらないものは「未分類リスト」
      { const ev2 = [..._nmLists, ..._nmHiddenLists]; const evIds2 = new Set(ev2.map((x) => String(x.id)));
        const extraN2 = Object.entries(sa.byList || {}).filter(([k]) => !evIds2.has(k)).reduce((s0, [, v]) => s0 + Number(v || 0), 0);
        const agg = new Map(NM_LIST_KINDS.map((k) => [k[0], { n: 0, lists: 0, ids: [] }]));
        for (const x of ev2) { const k = nmKindOf(x); const a = agg.get(k); a.n += Number(x.全部 || 0); a.lists++; a.ids.push(String(x.id)); }
        agg.get("未分類リスト").n += extraN2;
        //   件数はリードごとに決めた種類で（未分類のうちクロス失注が1回でもあるものは過去失注へ）（2026-11-29）
        //   分母は「かける＋リサイクル」だけ（アーカイブ・対象外・Qualified は入れない）（2026-11-29 田中さん）
        if (sa.byKind) for (const [k0, a0] of agg) { const b0 = sa.byKind[k0] || {}; a0.n = Number(b0.kakeru || 0) + Number(b0.recycle || 0); }
        for (const [k] of Object.entries(sa.byList || {}).filter(([k0]) => !evIds2.has(k0))) agg.get("未分類リスト").ids.push(String(k));   // 共有リスト（アーカイブ・リサイクル）も未分類に
        html += `<div class="nm-sec"><div class="nm-sec-h">リスト別<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">リストの名前で分けたもの。残＝かける、分母＝かける＋リサイクル。アポ率は直近3か月にそのリストの中でかけた分</span></div>`
          //   新規リストと過去失注リストの2つに分ける（2026-11-29 田中さん）。過去失注＝過去失注リスト・MO失注リスト、ほかは新規
          + (() => { const card = (k) => { const a = agg.get(k); return `<button type="button" class="nm-card" data-kindopen="${esc(k)}"><div class="nm-card-name">${esc(k)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${Number(((sa.byKind || {})[k] || {}).kakeru || 0).toLocaleString()}</span><span class="nm-zan-lb" style="margin-left:3px">/ ${a.n.toLocaleString()}件</span></div>${(() => { // アポ率（直近3か月・そのリストの中でかけた分）。アポ率だけを少し大きく、コール・アポの数はマウスを乗せると出る（2026-11-29 田中さん）
              let c0 = 0, ap = 0; for (const id of a.ids) { const r = _nmRates && _nmRates.byList && _nmRates.byList[id]; if (r) { c0 += Number(r.calls || 0); ap += Number(r.apos || 0); } }
              return `<div class="nm-card-sub" style="margin-top:4px;font-size:13px;color:#3d544b" title="直近3か月：コール ${c0.toLocaleString()}・アポ ${ap.toLocaleString()}">アポ率 <b style="color:#0d5b47;font-size:16px">${c0 ? (ap / c0 * 100).toFixed(1) : "0.0"}%</b></div>`; })()}</button>`; };
              const PAST = ["過去失注リスト"];   // MO失注リストは新規リスト扱い（クロスの失注があるものは過去失注へ移している）（2026-11-29 田中さん）
              const sub = (t, ks) => { const tot = ks.reduce((s0, k) => s0 + Number(agg.get(k).n || 0), 0); const rem = ks.reduce((s0, k) => s0 + Number(((sa.byKind || {})[k] || {}).kakeru || 0), 0);
                return `<div class="nm-sec-h" style="margin-top:6px;font-size:12px">${t}<span style="font-weight:500;color:#6b857b;margin-left:8px">残 ${rem.toLocaleString()} / ${tot.toLocaleString()}件</span></div><div class="nm-grid">${ks.map(card).join("")}</div>`; };
              return sub("新規リスト", NM_LIST_KINDS.map((x) => x[0]).filter((k) => !PAST.includes(k))) + sub("過去失注リスト", PAST); })()
          + `</div>`; }
      //   メンバー別（2026-11-29 田中さん）：セールスとインサイドに分けて、その人が持っているリストの「残（かける）/ 全件」とアポ率。押すとその人のリストが並ぶ
      //   森田さん・迫間さん・加藤さん・蘒原さんは出さない
      { const ev3 = [..._nmLists, ..._nmHiddenLists]; const blB = sa.byListB || {};
        const owners = [...new Set(ev3.map((x) => String(x.owner || "")).filter(Boolean))];
        //   同じ人がメールと名前の両方で持ち主になっていることがあるので、名字が合う持ち主を全部まとめる
        const findOwners = (nm) => owners.filter((o) => String(nmMemberName(o) || "").startsWith(nm));
        const card = (nm, isIn) => { const ows = findOwners(nm); if (!ows.length) return "";
          const ls = ev3.filter((x) => ows.includes(String(x.owner || "")));
          const ow = ows.slice().sort((a, b) => ev3.filter((x) => x.owner === b).length - ev3.filter((x) => x.owner === a).length)[0];
          const tot = ls.reduce((s0, x) => s0 + Number((blB[String(x.id)] || {}).kakeru || 0) + Number((blB[String(x.id)] || {}).recycle || 0), 0);   // 分母＝かける＋リサイクル
          const rem = ls.reduce((s0, x) => s0 + Number((blB[String(x.id)] || {}).kakeru || 0), 0);
          //   アポ率は、その人がかけた実績（直近3か月・どのリストでかけたかは問わない）（2026-11-29 田中さん「アポ率は実績から」）
          let c0 = 0, ap = 0; const bc = (_nmRates && _nmRates.byCaller) || {};
          for (const [e, r] of Object.entries(bc)) if (ows.some((w) => String(w).toLowerCase() === String(e).toLowerCase())) { c0 += Number(r.calls || 0); ap += Number(r.apos || 0); }
          return `<button type="button" class="nm-card" data-mowners="${esc(ows.join(","))}" data-mname="${esc(nmMemberName(ow) || ow)}"><div class="nm-card-name">${esc(nmMemberName(ow) || ow)}</div>${isIn ? nmShiftBadge(ows.find((w) => String(w).includes("@")) || ow) : ""}<div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${rem.toLocaleString()}</span><span class="nm-zan-lb" style="margin-left:3px">/ ${tot.toLocaleString()}件</span></div><div class="nm-card-sub" style="margin-top:4px;font-size:13px;color:#3d544b" title="直近3か月：コール ${c0.toLocaleString()}・アポ ${ap.toLocaleString()}">アポ率 <b style="color:#0d5b47;font-size:16px">${c0 ? (ap / c0 * 100).toFixed(1) : "0.0"}%</b></div>${(() => { // ナーチャリングの数（その人が担当のもの・今週かける予定）（2026-11-29 田中さん）
            let na = 0, nw = 0; for (const [e, v] of Object.entries((_nmNur && _nmNur.byMember) || {})) if (ows.some((w) => String(w).toLowerCase() === String(e).toLowerCase())) { na += Number(v.all || 0); nw += Number(v.week || 0); }
            return `<div class="nm-card-sub" style="margin-top:2px;font-size:12px;color:#3d544b">ナーチャリング <b style="color:#0d5b47;font-size:14px">${na.toLocaleString()}</b>${nw ? `<span style="color:#b4441f;margin-left:4px">今週 ${nw.toLocaleString()}</span>` : ""}</div>`; })()}${(() => { // かけるリードのうち、その人が4回以上かけたもの（2026-12-08 田中さん）
            let k = 0, m = 0; for (const w of ows) { const o = ((sa.manyByOwner || {})[String(w).toLowerCase()]); if (o) { k += Number(o.kakeru || 0); m += Number(o.many || 0); } }
            if (!k) return ""; return nmManyLine(m, k, "持っている「かける」のリードのうち、この人が4回以上かけたもの"); })()}</button>`; };
        //   出勤の表示は、前と同じ（出勤管理のシフトから：出勤中・これから・終わり・今日はお休み）。インサイドは出勤する人を前に並べ、今日の出勤の人数を出す（2026-11-29 田中さん「前に表示させてたみたいに」）
        const emOf = (nm) => (findOwners(nm).find((w) => String(w).includes("@")) || "");
        const shRank = (nm) => { const sh = nmShiftOf(emOf(nm)); if (!sh) return 9; const nowJ = new Date(Date.now() + 9 * 3600000), n = nowJ.getUTCHours() * 60 + nowJ.getUTCMinutes(); return sh.start == null ? 1 : n < sh.start ? 1 : n <= sh.end ? 0 : 2; };
        const grp = (t, names, isIn) => { const ns = isIn ? names.slice().sort((a, b) => shRank(a) - shRank(b)) : names; const workN = isIn && _nmShift ? names.filter((n) => nmShiftOf(emOf(n))).length : null;
          return `<div class="nm-sec-h" style="margin-top:6px;font-size:12px">${t}${workN != null ? `<span class="nm-sec-shift">今日の出勤 <b>${workN}</b>人${_nmShift.holiday ? `（${esc(_nmShift.holiday)}）` : ""}</span>` : ""}</div><div class="nm-grid">${ns.map((n) => card(n, isIn)).join("")}</div>`; };
        if (!_nmShift || _nmShiftDay !== nmTodayStr()) nmLoadShift();
        //   未割り当て（持ち主のいないリスト。共有のアーカイブ・リサイクルは除く）（2026-11-29 田中さん）
        const unCard = (() => { const ls = ev3.filter((x) => !String(x.owner || "").trim() && !["アーカイブ", "リサイクル"].includes(String(x.name || "").trim()));
          const tot = ls.reduce((s0, x) => s0 + Number((blB[String(x.id)] || {}).kakeru || 0) + Number((blB[String(x.id)] || {}).recycle || 0), 0);
          const rem = ls.reduce((s0, x) => s0 + Number((blB[String(x.id)] || {}).kakeru || 0), 0);
          let c0 = 0, ap = 0; for (const x of ls) { const r = _nmRates && _nmRates.byList && _nmRates.byList[String(x.id)]; if (r) { c0 += Number(r.calls || 0); ap += Number(r.apos || 0); } }
          return `<button type="button" class="nm-card" data-mowners="__none__" data-mname="未割り当て"><div class="nm-card-name">未割り当て</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${rem.toLocaleString()}</span><span class="nm-zan-lb" style="margin-left:3px">/ ${tot.toLocaleString()}件</span></div><div class="nm-card-sub" style="margin-top:4px;font-size:13px;color:#3d544b" title="直近3か月：コール ${c0.toLocaleString()}・アポ ${ap.toLocaleString()}">アポ率 <b style="color:#0d5b47;font-size:16px">${c0 ? (ap / c0 * 100).toFixed(1) : "0.0"}%</b></div></button>`; })();
        html += `<div class="nm-sec"><div class="nm-sec-h">メンバー別<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">その人が持っているリスト。残＝かける、分母＝かける＋リサイクル。アポ率はその人がかけた実績（直近3か月）</span></div>`
          + `<div class="nm-sec-h" style="margin-top:6px;font-size:12px">未割り当て<button type="button" class="btn nm-dist-btn" id="nmDistBtn" title="毎日9:00に自動でも分けます。18:30に自動で戻し、途中で休み・退勤になった人の分は戻して、出勤している人に分け直します">出勤しているインサイドに均等に分ける</button><button type="button" class="btn nm-dist-btn" id="nmRetAllBtn" style="margin-left:6px">未割り当てに戻す</button><button type="button" class="btn ghost nm-dist-btn" id="nmRetSetBtn" style="margin-left:4px;display:inline-flex;align-items:center;gap:4px" title="戻すリストを選んでおく"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="#1d9e75" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/></svg>戻すリストの設定</button><span class="rev-status" id="nmDistSt" style="margin-left:8px"></span></div><div class="nm-grid">${unCard}</div>`
          + grp("セールス", NM_SALES) + grp("インサイド", NM_INSIDE, true) + `</div>`; }
    }
    if (!_nmTree) nmLoadTree().then(() => { if (!_nmSel && _nmMode !== "group") nmRenderCards(); });   // 全リストの隣のリストの種類（2026-11-08）
  }
  //   ステージ別より下（チームごとのメンバー・その他・ナーチャリングなど）は、いったん出さない（2026-11-28 田中さん「ここ以外は一回非表示で」）。NM_ONLY_STAGE を false で戻る
  if (NM_ONLY_STAGE) _nmStageCutAt = html.length;
  if (!_nmShift || _nmShiftDay !== nmTodayStr()) nmLoadShift();
  for (const [key, label] of secs) {
    const arr = buckets[key]; if (!arr.length) continue; any = true;
    const isIn = key === "inside";
    // インサイドは、今日出勤する人を前に（出勤中 → これから → 終わり → お休み）
    const rank = (e) => { const sh = nmShiftOf(e); if (!sh) return 9; const nowJ = new Date(Date.now() + 9 * 3600000), n = nowJ.getUTCHours() * 60 + nowJ.getUTCMinutes(); return sh.start == null ? 1 : n < sh.start ? 1 : n <= sh.end ? 0 : 2; };
    arr.sort((a, b) => (isIn ? rank(a.email) - rank(b.email) : 0) || nmMemberName(a.email).localeCompare(nmMemberName(b.email), "ja"));
    const workN = isIn && _nmShift ? arr.filter((a) => nmShiftOf(a.email)).length : null;
    html += `<div class="nm-sec"><div class="nm-sec-h">${esc(label)}${workN != null ? `<span class="nm-sec-shift">今日の出勤 <b>${workN}</b>人${_nmShift.holiday ? `（${esc(_nmShift.holiday)}）` : ""}</span>` : ""}</div><div class="nm-grid">` +
      arr.map(({ email, ls }) => { const zan = ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0); const nur = ls.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0); const off = isIn && _nmShift && !nmShiftOf(email); return `<button type="button" class="nm-card${off ? " nm-off" : ""}" data-owner="${esc(email)}">${isIn ? nmShiftBadge(email) : ""}<div class="nm-card-name">${esc(nmMemberName(email))}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span></div><div class="nm-card-sub">ナーチャリング ${nur}・${ls.length} リスト</div><div class="nm-rates">${nmRatePill(_nmRates && _nmRates.byCaller && _nmRates.byCaller[String(email).toLowerCase()], "この人がかけた分のアポ率（直近3か月）")}${(() => { const v = nmMemberListAvg(ls); return nmExpPill(v.rate, `想定アポ率：この人が持っている表示中のリスト（${v.n}本）の想定アポ率の平均`); })()}</div></button>`; }).join("") +
      `</div></div>`;
  }
  // その他：未割り当て／ナーチャリング／リサイクル／アーカイブ をそれぞれカードで出す
  const totalNur = _nmLists.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0);
  const unZan = orphan.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
  const spCard = (key, name, n, sub) => `<button type="button" class="nm-card" data-special="${key}"><div class="nm-card-name">${esc(name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${Number(n || 0).toLocaleString()}</span></div><div class="nm-card-sub">${esc(sub)}</div></button>`;
  html += `<div class="nm-sec"><div class="nm-sec-h">その他</div><div class="nm-grid">` +
    `<button type="button" class="nm-card" data-owner="__other__"><div class="nm-card-name">未割り当て</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${unZan.toLocaleString()}</span></div><div class="nm-card-sub">${orphan.length} リスト</div>${nmRatePill(nmSumRates(orphan), "このリストでかけた分のアポ率（直近3か月）")}</button>` +
    // 未割り当てのうち、かけるステージで従業員数100〜500のリード（2026-11-27 田中さん）
    // 未割り当て（100〜500名）の新規・過去失注・対象外は、ステージ別の段へ移した（2026-11-27 田中さん）
    // リサイクル・アーカイブは「全体」の段（全リストの並び）へ移した（2026-11-09 田中さん）
    `</div></div>`;
  // ここから下（ナーチャリング・過去リスト（クロス失注）・過去の失注）は、いったん出さない（2026-11-28 田中さん「この辺は一旦非表示」）。
  //   NM_SHOW_PAST_SECTIONS を true にすれば元に戻る
  _nmCutAt = html.length;
  // ナーチャリング：全体／今週かける予定（担当メンバー間で移せる）
  {
    const nc = (key, ic, nm, n, ds, cc) =>
      `<button type="button" class="nm-card nm-clcard" data-nur="${key}" style="--cc:${cc}"><div class="nm-cl-ic">${ic}</div><div class="nm-card-name">${nm}</div><div class="nm-cl-big">${Number(n || 0).toLocaleString()}<small>件</small></div><div class="nm-card-sub">${ds}</div></button>`;
    html += `<div class="nm-sec"><div class="nm-sec-h">ナーチャリング</div><div class="nm-grid nm-cl3">` +
      nc("all", hubIco("leaf"), "ナーチャリング（全体）", _nmNur.total || totalNur, "ジャッジ・営業フォローの全リード。担当メンバーを移せます。", "#1d9e75").replace("</button>", `<div class="nm-rates">${nmRatePill(_nmRates && _nmRates.byFrame && _nmRates.byFrame.nurture, "ナーチャリングのアポ率：ジャッジ・営業フォローにしたリードのうち、アポになった割合（直近3か月）")}${nmExpPill(_nmRates && _nmRates.expectedNurture ? _nmRates.expectedNurture.rate : null, "想定アポ率：ナーチャリングの枠全体の実績（直近3か月）から見込んだ値")}</div></button>`) +
      nc("week", hubIco("cal"), "今週かける予定", _nmNur.week, "次回架電日が今週末まで（期限切れ含む）のリード。担当メンバーを移せます。", "#e0912b") +
      `</div></div>`;
  }
  // 過去リスト（クロス失注）：3枚のリストカード（今月かける／失注リスト／月別）
  {
    const s = _nmClSummary || { total: 0, nowCount: 0, byMonth: {} };
    const months = Object.keys(s.byMonth || {}).length;
    const clcard = (key, ic, nm, big, unit, ds, cc) =>
      `<button type="button" class="nm-card nm-clcard" data-cl="${key}" style="--cc:${cc}"><div class="nm-cl-ic">${ic}</div><div class="nm-card-name">${nm}</div><div class="nm-cl-big" data-clbig="${key}">${big}<small>${unit}</small></div><div class="nm-card-sub">${ds}</div></button>`;
    html += `<div class="nm-sec"><div class="nm-sec-h">過去リスト（クロス失注・2026/3〜 SF連携）</div><div class="nm-grid nm-cl3">` +
      clcard("now", hubIco("phone"), "今月かける", (s.nowCount || 0).toLocaleString(), "件", "失注後次回アクション日が翌月末までのリード。上から順に対応。", "#1d9e75") +
      clcard("all", hubIco("archive"), "失注リスト", (s.total || 0).toLocaleString(), "件", "クロス失注の全リード。失注日・理由などで一覧。", "#d9536a") +
      clcard("month", hubIco("cal"), "月別", String(months), "ヶ月", "失注後次回アクション日を月別に集計。月ごとに内訳。", "#2f86c9") +
      `</div><div class="nm-cl-move"><button type="button" class="btn ghost" id="nmClImport">kincallに無い失注の会社を取り込む</button><button type="button" class="btn ghost" id="nmClConsolidate">他のリストにある失注リードを、担当ごとの「クロス失注」リストへ移す</button><span class="rev-status" id="nmClConSt"></span></div><div class="note" style="margin-top:4px">SFで新しくクロス失注になった会社は、毎朝7時にも自動で「クロス失注（未割り当て）」へ取り込みます（担当者名＝主.取引先責任者）。</div></div>`;
  // 〜2026/2/28 の失注（CSV取り込み）：同じ3枚のカード
  {
    const oc = (key, ic, nm, unit, ds, cc) =>
      `<button type="button" class="nm-card nm-clcard" data-clold="${key}" style="--cc:${cc}"><div class="nm-cl-ic">${ic}</div><div class="nm-card-name">${nm}</div><div class="nm-cl-big" data-oldbig="${key}">…<small>${unit}</small></div><div class="nm-card-sub">${ds}</div></button>`;
    html += `<div class="nm-sec"><div class="nm-sec-h">過去の失注（〜2026/2/28・CSV取り込み）</div><div class="nm-grid nm-cl3">` +
      oc("now", hubIco("phone"), "今月かける", "件", "失注後次回アクション日が翌月末までのもの。", "#1d9e75") +
      oc("all", hubIco("archive"), "失注リスト", "件", "CSVで取り込んだ〜2026/2/28の失注の全件。", "#c95b6e") +
      oc("month", hubIco("cal"), "月別", "ヶ月", "失注後次回アクション日を月別に集計。", "#2f86c9") +
      `</div><div class="nm-cl-move"><label class="btn ghost" style="cursor:pointer">CSVを取り込む<input type="file" id="nmOldCsv" accept=".csv,text/csv" hidden></label><span class="rev-status" id="nmOldSt"></span></div>` +
      `<div class="note" style="margin-top:4px">SFの失注レポートをCSVで保存して取り込みます。使う列：取引先名（会社名）・主.取引先責任者・電話・メール・受失注日・失注理由（大項目／中項目／詳細）・失注後次回アクション日・商談所有者。ほかの列もそのまま残ります。</div></div>`;
  }
  }
  if (!NM_SHOW_PAST_SECTIONS && _nmCutAt >= 0) html = html.slice(0, _nmCutAt);
  if (NM_ONLY_STAGE && _nmStageCutAt >= 0) html = html.slice(0, _nmStageCutAt);
  _nmStageCutAt = -1;
  _nmCutAt = -1;
  body.innerHTML = html;
  if ($("nmDistBtn")) $("nmDistBtn").addEventListener("click", nmDistribute);
  if ($("nmRetAllBtn")) $("nmRetAllBtn").addEventListener("click", nmReturnAll);
  if ($("nmRetSetBtn")) $("nmRetSetBtn").addEventListener("click", nmReturnSettings);   // 分けたものを、全員分まとめて未割り当てへ戻す（2026-11-29 田中さん「割り当てるの隣に未割り当てに戻すボタン」）   // 未割り当てを、出勤しているメンバーに均等に分ける（2026-11-29）
  if ($("nmClConsolidate")) $("nmClConsolidate").addEventListener("click", nmClConsolidate);
  if ($("nmClImport")) $("nmClImport").addEventListener("click", nmClImportMissing);
  if ($("nmOldCsv")) $("nmOldCsv").addEventListener("change", nmOldImport);
  nmFetchOldSummary();
  nmFetchClSummary();   // カードの件数（今月かける・月別）を後追いで更新
  body.querySelectorAll(".nm-card").forEach((c) => c.addEventListener("click", () => {
    _nmChosen = new Set();
    if (c.dataset.planadd) { nmGoMake(); return; }   // 追加予定：新しいリストを作る
    if (c.dataset.plan) { _nmSel = { type: "planned", key: c.dataset.plan }; nmRenderDetail(); return; }   // 追加予定のリストを開く
    if (c.dataset.special === "mailreply") { openMailReplies(); return; }   // メルマガの返信あり：外したところの一覧
    if (c.dataset.mowners) { _nmSel = { type: "mkind", owners: c.dataset.mowners.split(","), name: c.dataset.mname || "" }; nmRenderDetail(); return; }   // メンバー別：その人のリスト別のページ
    if (c.dataset.kindopen) { _nmSel = { type: "kind", key: c.dataset.kindopen, name: c.dataset.kindopen }; nmRenderDetail(); return; }   // リスト別：その種類のページを開く（内訳が並ぶ）
    if (c.dataset.bk) { nmGoEditVirtual(`bk:${c.dataset.bk}:${c.dataset.lids}`, c.dataset.bktitle || "リスト別", ""); return; }   // リスト別の内訳の箱を開く
    if (c.dataset.stagegrp) { _nmStageGrp = _nmStageGrp === c.dataset.stagegrp ? "" : c.dataset.stagegrp; nmRenderCards(); return; }   // まとめカード：内訳を開く／閉じる
    if (c.dataset.cl) { nmOpenCrosslost(c.dataset.cl); return; }   // 過去リストカード（今月かける／失注リスト／月別）
    if (c.dataset.clold) { nmOpenCrosslost(c.dataset.clold, "pastlost-old"); return; }   // 〜2026/2 の失注
    if (c.dataset.nur) { nmOpenNurture(c.dataset.nur); return; }   // ナーチャリング（全体／今週）
    if (c.dataset.folder) { _nmSel = { type: "folder", key: c.dataset.folder, name: c.dataset.folder }; nmRenderDetail(); return; }   // リストの種類（フォルダ）
    if (c.dataset.group) { _nmSel = { type: "group", key: c.dataset.group, name: c.dataset.gname }; nmRenderDetail(); return; }       // リストの種類（グループ）
    if (c.dataset.special) _nmSel = { type: "special", key: c.dataset.special, member: c.dataset.member || "", name: c.dataset.mname || "" };
    else _nmSel = { type: "owner", key: c.dataset.owner, name: c.dataset.owner === "__all__" ? "全リスト" : c.dataset.owner === "__every__" ? "すべてのリスト（非表示も含む）" : String(c.dataset.owner).startsWith("__kind__:") ? String(c.dataset.owner).slice(9) : nmMemberName(c.dataset.owner) };
    nmRenderDetail();
  }));
}
// 過去リストカードを開く。now/all=編集テーブル（絞り込みモード付き）、month=月別ビュー。
// kincallに無いクロス失注の会社を、SFの商談から取り込む（先に件数を見せて確認）
async function nmClImportMissing() {
  const st = $("nmClConSt"), btn = $("nmClImport");
  const call = async (dryRun) => {
    const r = await fetch("/api/calls/crosslost/import-missing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした");
    return d;
  };
  try {
    if (btn) btn.disabled = true;
    if (st) st.textContent = "SFのクロス失注の商談を調べています…";
    const p = await call(true);
    if (!p.total) { if (st) st.textContent = `取り込むものはありません（SFのクロス失注 ${p.deals || 0} 件はすべてkincallに入っています）`; return; }
    const lines = (p.plan || []).slice(0, 12).map((x) => `・${x.name}：${x.count}社`).join("\n");
    if (!confirm(`kincallのどのリストにも無いクロス失注の会社が ${p.total} 社あります。\n1つのリスト「クロス失注（未割り当て）」にまとめて取り込み、失注リストに入れます（担当は付けません）。\n\n商談所有者の内訳：\n${lines}\n\n担当者名は主.取引先責任者、電話・メールは取引先責任者（無ければ取引先）から入れます。\n取り込みますか？`)) { if (st) st.textContent = ""; return; }
    if (st) st.textContent = "取り込んでいます…";
    const d = await call(false);
    await nmLoad();
    const st2 = $("nmClConSt"); if (st2) st2.textContent = `${d.imported || 0}社を「クロス失注（未割り当て）」に取り込みました`;
  } catch (e) { if (st) st.textContent = "失敗：" + (e.message || ""); }
  finally { const b = $("nmClImport"); if (b) b.disabled = false; }
}
// 失注リードを担当ごとの「クロス失注」リストへ移す（先に件数を見せて確認）
async function nmClConsolidate() {
  const st = $("nmClConSt"), btn = $("nmClConsolidate");
  const call = async (dryRun) => {
    const r = await fetch("/api/calls/crosslost/consolidate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dryRun }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした");
    return d;
  };
  try {
    if (btn) btn.disabled = true;
    if (st) st.textContent = "対象を数えています…（SFと突き合わせるので少しかかります）";
    const p = await call(true);
    if (!p.total) { if (st) st.textContent = `移すものはありません（すでに「クロス失注」リストにある ${p.already || 0} 件）`; return; }
    const lines = (p.plan || []).map((x) => `・${x.name}：${x.count}件`).join("\n");
    if (!confirm(`次の ${p.total} 件を、担当ごとの「クロス失注」リストへ移します（無い人にはリストを作ります）。\n\n${lines}\n\n元のリストからは外れます。担当（かける人）は変わりません。\n（すでに「クロス失注」リストにある ${p.already || 0} 件、アーカイブ/リサイクルの ${p.skipped || 0} 件はそのまま）\n\n移しますか？`)) { if (st) st.textContent = ""; return; }
    if (st) st.textContent = "移しています…";
    const d = await call(false);
    await nmLoad();
    const st2 = $("nmClConSt"); if (st2) st2.textContent = `${d.moved || 0}件を移しました${d.created ? `（新しく「クロス失注」リストを ${d.created} 件作成）` : ""}`;
  } catch (e) { if (st) st.textContent = "失敗：" + (e.message || ""); }
  finally { const b = $("nmClConsolidate"); if (b) b.disabled = false; }
}
function nmOpenNurture(mode) {
  _nmSel = { type: "special", key: "nurture", member: "", name: "" };
  nmGoEditVirtual(mode === "week" ? "nurture-week" : "nurture-all", mode === "week" ? "今週かける予定（ナーチャリング）" : "ナーチャリング（全体）", "");
}
function nmOpenCrosslost(mode, kind = "crosslost") {
  if (mode === "month") { nmRenderMonthly(kind); return; }
  _edClMode = (mode === "now") ? "now" : "";
  const old = kind === "pastlost-old";
  const title = (mode === "now") ? (old ? "今月かける（〜2026/2の失注）" : "今月かける（クロス失注）") : (old ? "失注リスト（〜2026/2・CSV）" : "失注リスト（全体）");
  _nmSel = { type: "special", key: kind, member: "", name: "" };
  nmGoEditVirtual(kind, title, "");
}
let _nmOldSummary = { total: 0, nowCount: 0, byMonth: {} };
async function nmFetchOldSummary() {
  try {
    const s = await (await fetch("/api/calls/pastlost-old/summary?_=" + Date.now(), { cache: "no-store" })).json();
    if (s && s.ok) {
      _nmOldSummary = { total: Number(s.total || 0), nowCount: Number(s.nowCount || 0), byMonth: s.byMonth || {} };
      const set = (k, v) => { const el = document.querySelector(`[data-oldbig="${k}"]`); if (el) { const u = el.querySelector("small"); el.textContent = v; if (u) el.appendChild(u); } };
      set("now", _nmOldSummary.nowCount.toLocaleString()); set("all", _nmOldSummary.total.toLocaleString()); set("month", String(Object.keys(_nmOldSummary.byMonth).length));
    }
  } catch {}
}
// CSVの文字コード（UTF-8／Shift_JIS）を自動で見分けて読む
async function readCsvSmart(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, ""); }
  catch { try { return new TextDecoder("shift_jis").decode(buf); } catch { return new TextDecoder().decode(buf); } }
}
// 〜2026/2/28 の失注をCSVで取り込む（先に件数を確認）
async function nmOldImport(ev, fromTable = false) {
  const file = ev.target.files && ev.target.files[0]; ev.target.value = "";
  if (!file) return;
  // 表から呼んだときは、失敗だけ画面に出す（成功は取り込み後にまとめて知らせる）
  const st = (!fromTable && $("nmOldSt")) || { set textContent(v) { if (v && /^失敗/.test(v)) alert(v); } };
  st.textContent = "読み込んでいます…";
  try {
    const grid = _parseCsv(await readCsvSmart(file)).filter((r) => Array.isArray(r) && r.some((c) => String(c || "").trim()));
    if (grid.length < 2) throw new Error("CSVに行がありません");
    const head = grid[0].map((h) => String(h || "").trim());
    const nz = (h) => h.normalize("NFKC").replace(/[\s　()（）.．:：_]/g, "").toLowerCase();
    const H = head.map(nz);
    const find = (...res) => { for (const re of res) { const i = H.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
    const bad = /メール|mail|電話|tel|phone/;
    const col = {
      company: find(/^(会社名|企業名|取引先名)$/, /取引先名|会社名|企業名/),
      person: (() => { for (const re of [/主取引先責任者/, /取引先責任者(名)?$/, /^担当者名?$/]) { const i = H.findIndex((h) => re.test(h) && !bad.test(h)); if (i >= 0) return i; } return -1; })(),
      phone: find(/^(電話|電話番号|tel|phone)$/, /電話/),
      email: find(/^(メール|メールアドレス|email)$/, /メール|email/),
    };
    const ex = {
      "失注日": find(/^受?失注日$/, /受失注日|失注日/),
      "失注理由（大項目）": find(/失注理由大項目/),
      "失注理由（中項目）": find(/失注理由中項目/),
      "失注理由詳細": find(/失注理由詳細/),
      "失注後次回アクション日": find(/次回アクション/),
      "商談所有者": find(/商談所有者/, /^所有者$/),
    };
    if (col.company < 0 && col.phone < 0) throw new Error("「取引先名（会社名）」か「電話」の列が見つかりません");
    const used = new Set([...Object.values(col), ...Object.values(ex)].filter((i) => i >= 0));
    const date = (v) => { const t = String(v || "").trim().replace(/\//g, "-"); const m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : t; };
    const rows = grid.slice(1).map((r) => {
      const extra = {};
      for (const [k, i] of Object.entries(ex)) if (i >= 0 && String(r[i] || "").trim()) extra[k] = k.endsWith("日") ? date(r[i]) : String(r[i]).trim();
      head.forEach((h, i) => { if (!used.has(i) && h && String(r[i] || "").trim()) extra[h] = String(r[i]).trim(); });
      return { company: col.company >= 0 ? r[col.company] : "", person: col.person >= 0 ? r[col.person] : "", phone: col.phone >= 0 ? r[col.phone] : "", email: col.email >= 0 ? r[col.email] : "", extra };
    });
    const call = async (dryRun) => {
      const r = await fetch("/api/calls/pastlost-old/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows, dryRun }) });
      const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "取り込めませんでした"); return d;
    };
    const p = await call(true);
    const found = Object.entries(ex).filter(([, i]) => i >= 0).map(([k]) => k).join("・") || "（なし）";
    if (!confirm(`${rows.length}行を読み込みました。\n・取り込む：${p.willAdd}件\n・2026/3/1以降の失注リストと重複（省く）：${p.dupNew || 0}件\n・すでに取り込み済み／CSV内の重複：${p.dup}件\n・会社名も電話も空：${p.empty}件\n\n読み取れた失注の列：${found}\n\n「過去の失注（〜2026/2）」リストに取り込みますか？`)) { st.textContent = ""; return; }
    st.textContent = "取り込んでいます…";
    const d = await call(false);
    const msg = `${d.added}件を取り込みました（2026/3以降と重複して省いた ${d.dupNew || 0}件）`;
    if (fromTable) { await orgLoadEdit(["pastlost-old"]); alert(msg); }
    else { await nmLoad(); const st2 = $("nmOldSt"); if (st2) st2.textContent = msg; }
  } catch (e) { st.textContent = "失敗：" + (e.message || ""); }
}
// 月別ビュー：失注後次回アクション日の月別件数を棒で表示。月をクリックでその月の一覧へ。
function nmRenderMonthly(kind = "crosslost") {
  const body = $("nmBody"); if (!body) return;
  const s = (kind === "pastlost-old" ? _nmOldSummary : _nmClSummary) || { byMonth: {} };
  const entries = Object.entries(s.byMonth || {}).sort((a, b) => a[0].localeCompare(b[0]));
  const max = Math.max(1, ...entries.map((e) => Number(e[1])));
  const curYm = new Date().toISOString().slice(0, 7);
  const cls = (m) => m < curYm ? "past" : (m === curYm ? "cur" : "");
  body.innerHTML =
    `<button type="button" class="btn ghost nm-mback">← 戻る</button>` +
    `<div class="nm-sec-h" style="margin:10px 0">失注後次回アクション日 × 月別</div>` +
    (entries.length
      ? `<div class="nm-bars">` + entries.map(([m, n]) =>
          `<div class="nm-bar-row ${cls(m)}" data-m="${esc(m)}"><div class="nm-bar-ml">${esc(m)}${m < curYm ? "（遅延）" : m === curYm ? "（今月）" : ""}</div><div class="nm-bar-track"><div class="nm-bar-fill" style="width:${Math.round(n / max * 100)}%"></div></div><div class="nm-bar-n">${Number(n).toLocaleString()}</div></div>`).join("") + `</div>`
      : `<div class="note">失注後次回アクション日のデータがまだありません（SF未接続・または対象なし）。</div>`);
  body.querySelector(".nm-mback").addEventListener("click", nmLoad);
  body.querySelectorAll(".nm-bar-row").forEach((r) => r.addEventListener("click", () => {
    _edClMode = r.dataset.m;   // その月で絞る
    _nmSel = { type: "special", key: kind, member: "", name: "" };
    nmGoEditVirtual(kind, `${r.dataset.m} の${kind === "pastlost-old" ? "失注（〜2026/2）" : "クロス失注"}`, "");
  }));
}
// グループ別：フォルダ（新規リスト・過去リスト…）でまとめて出す（2026-11-08 田中さん）
let _nmTree = null;
async function nmLoadTree() { try { const d = await (await fetch("/api/calls/group-tree")).json(); if (d.ok) { _nmTree = d.tree; if (d.made) await loadGroups(); } } catch {} }
function nmGroupStats(gid) { const ls = _nmLists.filter((x) => String(x.group_id) === String(gid)); return { ls, zan: ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0), nur: ls.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0) }; }
function nmGroupCardHtml(id, name, extra = "") {
  const st = id ? nmGroupStats(id) : { ls: [], zan: 0, nur: 0 };
  return `<button type="button" class="nm-card${st.ls.length ? "" : " nm-empty"}" data-group="${esc(String(id || ""))}" data-gname="${esc(name)}"${extra}><div class="nm-card-name">${esc(name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${st.zan.toLocaleString()}</span></div><div class="nm-card-sub">${st.ls.length ? `ナーチャリング ${st.nur}・${st.ls.length} リスト` : "まだリストがありません"}</div>${st.ls.length ? nmRatePill(nmSumRates(st.ls), "このグループのリストでかけた分のアポ率（直近3か月）") : ""}</button>`;
}
function nmRenderGroupCards(body) {
  if (!_nmTree) { body.innerHTML = '<div class="empty-state">読み込んでいます…</div>'; nmLoadTree().then(() => { if (!_nmSel && _nmMode === "group") nmRenderGroupCards(body); }); return; }
  const inTree = new Set(); for (const f of _nmTree) { if (f.children) f.children.forEach((c) => c.id && inTree.add(String(c.id))); else if (f.id) inTree.add(String(f.id)); }
  const folderCard = (f) => { if (!f.children) return nmGroupCardHtml(f.id, f.name);
    const ids = f.children.map((c) => c.id).filter(Boolean); const ls = _nmLists.filter((x) => ids.map(String).includes(String(x.group_id)));
    const zan = ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
    return `<button type="button" class="nm-card nm-folder" data-folder="${esc(f.name)}"><div class="nm-card-name">📁 ${esc(f.name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span></div><div class="nm-card-sub">${f.children.length} グループ・${ls.length} リスト</div><div class="nm-card-who">${f.children.map((c) => esc(c.name)).join("・")}</div></button>`; };
  const others = new Map(); for (const x of _nmLists) { const k = (x.group_id != null && x.group_id !== "") ? String(x.group_id) : "__none__"; if (k !== "__none__" && inTree.has(k)) continue; if (!others.has(k)) others.set(k, x.group_name || ""); }
  body.innerHTML = `<div class="nm-sec"><div class="nm-sec-h">リストの種類</div><div class="nm-grid">${_nmTree.map(folderCard).join("")}</div></div>
    ${others.size ? `<div class="nm-sec"><div class="nm-sec-h">ほかのグループ</div><div class="nm-grid">${[...others.entries()].map(([k, nm]) => k === "__none__" ? nmNoneCard() : nmGroupCardHtml(k, nm || ("グループ " + k))).join("")}</div></div>` : ""}`;
  body.querySelectorAll("[data-folder]").forEach((c) => c.addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "folder", key: c.dataset.folder, name: c.dataset.folder }; nmRenderDetail(); }));
  body.querySelectorAll(".nm-card[data-group]").forEach((c) => c.addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "group", key: c.dataset.group, name: c.dataset.gname }; nmRenderDetail(); }));
}
// リサイクル・アーカイブ（ステージで数える全体のカード）。押すと今までどおりの中身の画面
// 全体の段の「全リスト・新規リスト・過去リスト・その他・リサイクル・アーカイブ・コールド・対象外」のカードは、いったん出さない（2026-11-27 田中さん「この辺一旦非表示にして」）
//   戻すときは true にする
const NM_SHOW_TYPE_CARDS = false;
// ステージ別の「まとめカード」：押すと内訳のカード（新規／過去失注）を下に開く。もう一度押すと閉じる（2026-11-27）
let _nmStageGrp = "";
function nmStageGrpCard(key, name, n, sub) { const on = _nmStageGrp === key; return `<button type="button" class="nm-card" data-stagegrp="${key}"${on ? ' style="border-color:#1d9e75;box-shadow:0 0 0 2px #5DCAA5 inset"' : ""}><div class="nm-card-name">${esc(name)}<svg viewBox="0 0 24 24" width="12" height="12" style="margin-left:4px;vertical-align:-1px;transform:rotate(${on ? 180 : 0}deg)" fill="none" stroke="#1d9e75" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></div><div class="nm-card-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${Number(n || 0).toLocaleString()}</span></div><div class="nm-card-sub">${esc(sub)}</div></button>`; }
const NM_SHOW_PAST_SECTIONS = false;   // ナーチャリング・過去リスト・過去の失注の段（2026-11-28 いったん非表示）
var _nmCutAt = -1;
// リスト別の種類（2026-11-28 田中さん）。上から順に、リストの名前で決める（MO失注は過去失注より先・過去失注はクロスより先）
const NM_LIST_KINDS = [
  //   インターン向け・ベールズ・激熱・コールドは新卒、ディーラー・販売・接客・ホテル・観光・不動産は検証（2026-11-29 田中さん）
  ["新卒リスト", /新卒|インターン|ベールズ|激熱|コールド/], ["フロッグリスト", /フロッグ/], ["LINEリスト", /LINE/i], ["クロスリスト", null], ["メルマガリスト", /メルマガ/],
  ["検証リスト", /検証|ディーラー|販売・接客|ホテル・観光|不動産/], ["MO失注リスト", /MO.{0,3}失注|MO過去失注/], ["MOユーザーリスト", /MOユーザー/], ["MO解約リスト", /MO解約/],
  ["過去失注リスト", /過去失注|過去の失注|過去リスト|失注/], ["未分類リスト", null],
];
// リストの種類：リスト登録で手で決めたもの（list_kind）があればそれ、無ければ名前から（2026-11-28）
function nmKindOf(x) { return (x && x.list_kind) || nmListKind(x && x.name); }
//   新規リストか過去失注リストか：手で決めたもの（list_cat）があればそれ、無ければ種類から（過去失注・MO失注は過去失注）
function nmCatOf(x) { if (x && x.list_cat) return x.list_cat; const k = nmKindOf(x); return k === "過去失注リスト" ? "past" : "new"; }   // MO失注リストは新規扱い（2026-11-29）
function nmListKind(name) {
  const n = String(name || "").normalize("NFKC");   // 半角カナ・全角英字でも同じに見る
  //   MO の3種類と過去失注は、ほかより先に見る（「クロス失注」は過去失注、「MO失注」は MO失注）
  for (const k of ["MO失注リスト", "MOユーザーリスト", "MO解約リスト"]) { const r = NM_LIST_KINDS.find((x) => x[0] === k)[1]; if (r.test(n)) return k; }
  if (/過去失注|過去の失注|過去リスト|失注/.test(n)) return "過去失注リスト";
  for (const [k, r] of NM_LIST_KINDS) { if (r && r.test(n)) return k; }
  if (/クロス/.test(n)) return "クロスリスト";
  return "未分類リスト";
}
const NM_ONLY_STAGE = true;
// メンバー別に出す人（名字で探す）。森田・迫間・加藤・蘒原は出さない（2026-11-29 田中さん）
const NM_SALES = ["中澤", "植野", "江田", "田中"];
const NM_INSIDE = ["飯島", "中村", "栗林", "高橋", "松本", "阿部", "﨑山"];   // 2026-12-21 菅原さんは退職のため外した
let _nmKindOpen = "";   // リスト別で、内訳を開いている種類   // リスト管理は「全体（すべてのリスト）」と「ステージ別」だけ出す（2026-11-28 いったん）
var _nmStageCutAt = -1;
function nmSpecialCard(key, name, n, sub) { return `<button type="button" class="nm-card" data-special="${key}"><div class="nm-card-name">${esc(name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${Number(n || 0).toLocaleString()}</span></div><div class="nm-card-sub">${esc(sub)}</div></button>`; }
function nmTypeCardHtml(f) {
  if (!f.children) return nmGroupCardHtml(f.id, f.name);
  const ids = f.children.map((c) => c.id).filter(Boolean).map(String); const ls = _nmLists.filter((x) => ids.includes(String(x.group_id)));
  const zan = ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0);
  return `<button type="button" class="nm-card nm-folder" data-folder="${esc(f.name)}"><div class="nm-card-name">📁 ${esc(f.name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span></div><div class="nm-card-sub">${f.children.length} グループ・${ls.length} リスト</div><div class="nm-card-who" title="${esc(f.children.map((c) => c.name).join("・"))}">${f.children.map((c) => esc(String(c.name).replace(/リスト$/, ""))).join("・")}</div></button>`;
}
function nmNoneCard() { const ls = _nmLists.filter((x) => x.group_id == null || x.group_id === ""); const zan = ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0); return `<button type="button" class="nm-card" data-group="__none__" data-gname="（グループなし）"><div class="nm-card-name">（グループなし）</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span></div><div class="nm-card-sub">${ls.length} リスト</div></button>`; }
function nmRenderFolder(body) {
  const f = (_nmTree || []).find((x) => x.name === _nmSel.key); if (!f) { _nmSel = null; return nmRenderCards(); }
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="nmFoldBack">← 戻る</button><div class="nm-detail-title">📁 ${esc(f.name)}<span class="nm-detail-n">${f.children.length} グループ</span></div></div>
    <div class="nm-sec"><div class="nm-grid">${f.children.map((c) => nmGroupCardHtml(c.id, c.name)).join("")}</div></div>`;
  $("nmFoldBack").addEventListener("click", () => { _nmChosen = new Set(); _nmSel = null; nmRenderCards(); });
  body.querySelectorAll(".nm-card[data-group]").forEach((c) => c.addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "group", key: c.dataset.group, name: c.dataset.gname, folder: f.name }; nmRenderDetail(); }));
}
function nmRenderGroupCardsOld(body) {
  const byGroup = new Map();
  for (const x of _nmLists) { const k = (x.group_id != null && x.group_id !== "") ? String(x.group_id) : "__none__"; if (!byGroup.has(k)) byGroup.set(k, { name: x.group_name || "", ls: [] }); const g = byGroup.get(k); if (x.group_name && !g.name) g.name = x.group_name; g.ls.push(x); }
  const entries = [...byGroup.entries()].sort((a, b) => (a[0] === "__none__") - (b[0] === "__none__") || String(a[1].name).localeCompare(String(b[1].name), "ja"));
  if (!entries.length) { body.innerHTML = '<div class="empty-state">グループがありません</div>'; return; }
  body.innerHTML = `<div class="nm-sec"><div class="nm-sec-h">グループ</div><div class="nm-grid">` +
    entries.map(([key, g]) => { const nm = key === "__none__" ? "（グループなし）" : (g.name || ("グループ " + key)); const zan = g.ls.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0); const nur = g.ls.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0); return `<button type="button" class="nm-card" data-group="${esc(key)}" data-gname="${esc(nm)}"><div class="nm-card-name">${esc(nm)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span></div><div class="nm-card-sub">ナーチャリング ${nur}・${g.ls.length} リスト</div>${nmRatePill(nmSumRates(g.ls), "このグループのリストでかけた分のアポ率（直近3か月）")}</button>`; }).join("") +
    `</div></div>`;
  body.querySelectorAll(".nm-card").forEach((c) => c.addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "group", key: c.dataset.group, name: c.dataset.gname }; nmRenderDetail(); }));
}
// 「その他」の先頭に出す、アーカイブ／リサイクルの実データ集計カード（横断・情報表示）
function nmStageCards() {
  const card = (title, n, note) => `<div class="nm-lcard nm-lcard-virt">
      <div class="nm-lcard-name"><span class="nm-lname-t">${esc(title)}</span></div>
      <div class="nm-lcard-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${Number(n || 0).toLocaleString()}</span></div>
      <div class="nm-lcard-sub">${esc(note)}</div>
    </div>`;
  return card("アーカイブ（全体）", _nmStage.archive, "ステージがアーカイブ・使われていない番号の全リード。かける画面の「アーカイブ（まとめ）」で対応します。") +
    card("リサイクル（全体）", _nmStage.recycle, "ステージがリサイクルの全リード。かける画面の「リサイクル（まとめ）」で対応します。");
}
// ナーチャリング／リサイクル／アーカイブ：横断のリード一覧を編集テーブルで開く
// メルマガリストのページの、取り込んだリストごとのカード（だれに何件入っているかも出す）（2026-12-23）
function nmKindBases(k, sa, ows) {
  if (k !== "メルマガリスト" || ows) return "";
  const ls = Object.entries(sa.byBase || {}).filter(([, x]) => x.kakeru || x.recycle).sort((a, b) => b[1].last - a[1].last); if (!ls.length) return "";
  const who = (x) => Object.entries(x.owners || {}).sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e.includes("@") ? String(nmMemberName(e)).split(/[\s　]/)[0] : "未割り当て"} ${n}`).join("・");
  return `<div class="nm-sec"><div class="nm-sec-h">取り込んだリストごと<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">新しい順。残＝かける</span></div><div class="nm-grid">`
    + ls.map(([n, x]) => `<button type="button" class="nm-card" data-kb="${esc(n)}"><div class="nm-card-name">${esc(n)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${Number(x.kakeru).toLocaleString()}</span><span class="nm-zan-lb" style="margin-left:3px">/ ${(x.kakeru + x.recycle).toLocaleString()}件</span></div><div class="nm-card-sub">${esc(who(x))}</div></button>`).join("") + `</div></div>`;
}
// リスト別のページ（2026-11-28 田中さん「リスト別のカードを押したら、そのページになって内訳別のリストが出てくる」）
//   その種類のリスト（名前で決める）に入っているリードを、かける・リサイクル・アーカイブ・Qualified・対象外に分けて並べる。箱を押すとリードの一覧
function nmRenderKind(body) {
  const k = _nmSel.key; const sa = (_nmStage && _nmStage.all) || {};
  const ev = [..._nmLists, ..._nmHiddenLists]; const evIds = new Set(ev.map((x) => String(x.id)));
  const mine = ev.filter((x) => nmKindOf(x) === k);
  const ids = mine.map((x) => String(x.id));
  if (k === "未分類リスト") for (const id of Object.keys(sa.byList || {})) if (!evIds.has(id)) ids.push(id);   // 共有リスト（アーカイブ・リサイクル）
  const bl = sa.byListB || {};
  //   メンバー別から来たときは、その人のリストだけで数える
  const ows = _nmSel.owners || null;
  const sumOwn = () => { const o = { total: 0, kakeru: 0, recycle: 0, archive: 0, qualified: 0, taishogai: 0 }; for (const w of ows) { const x = ((sa.byOwnerKind || {})[String(w).toLowerCase()] || {})[k]; if (x) for (const f in o) o[f] += Number(x[f] || 0); } return o; };
  const bk = ows ? sumOwn() : (sa.byKind || {})[k];
  const sm = (b) => bk ? Number(bk[b] || 0) : ids.reduce((s0, id) => s0 + Number((bl[id] || {})[b] || 0), 0);
  const total = sm("kakeru") + sm("recycle");   // かける＋リサイクルだけ（2026-11-29）
  const B = [["kakeru", "かける", "ステージが空白・NEW・担当者未接触など（従業員数100〜500）"], ["recycle", "リサイクル", "ステージ＝リサイクル（従業員数100〜500）"]];   // アーカイブ・Qualified・対象外は出さない（2026-11-29 田中さん）
  const lids = ids.join(",");
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="kdBack">← 戻る</button><div class="nm-detail-title">${ows ? esc(_nmSel.mname || "") + "・" : ""}${esc(k)}<span class="nm-detail-n">全 ${total.toLocaleString()}件${ows ? "" : `・${ids.length} リスト`}${k === "過去失注リスト" && bk && bk.moved ? `（未分類・MO失注・MO解約・MOユーザーのリストのうちクロスの失注がある ${Number(bk.moved).toLocaleString()}件を含む）` : ""}${["未分類リスト", "MO失注リスト", "MO解約リスト", "MOユーザーリスト"].includes(k) ? "（クロスの失注があるものは過去失注リストへ）" : ""}</span></div></div>
    <div class="nm-sec"><div class="nm-sec-h">内訳<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">${esc(k)}をステージで分けたもの</span></div><div class="nm-grid">`
    + B.map(([b, l, sub]) => `<button type="button" class="nm-card" data-bk="${b}" data-lids="${esc(lids)}" data-bktitle="${esc(k)}・${esc(l)}"><div class="nm-card-name">${esc(l)}</div><div class="nm-card-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${sm(b).toLocaleString()}</span></div><div class="nm-card-sub">${esc(sub)}</div></button>`).join("")
    + `</div></div>` + nmKindBases(k, sa, ows);
  body.querySelectorAll("[data-kb]").forEach((c) => c.addEventListener("click", () => nmGoEditVirtual(`bkk:kakeru:${k}|${c.dataset.kb}`, `${c.dataset.kb}・かける`, "")));
  $("kdBack").addEventListener("click", () => { if (ows) { _nmSel = { type: "mkind", owners: ows, name: _nmSel.mname || "" }; nmRenderDetail(); } else { _nmSel = null; nmRenderCards(); } });
  body.querySelectorAll("[data-bk]").forEach((c) => c.addEventListener("click", () => nmGoEditVirtual(ows ? `bko:${c.dataset.bk}:${k}:${ows.join(",")}` : bk ? `bkk:${c.dataset.bk}:${k}` : `bk:${c.dataset.bk}:${c.dataset.lids}`, (ows ? (_nmSel.mname || "") + "・" : "") + (c.dataset.bktitle || k), "")));
}
// メンバー別のページ（2026-11-29 田中さん「メンバー別のリストの中は、このページの新規リスト・過去失注リストが出てくるように」）
//   その人のリストだけで、リスト別（新規リスト・過去失注リスト）のカードを並べる。カードを押すと、その人のその種類の内訳
// 未割り当てのかけるリード（ジャッジを含む）を、今日出勤しているメンバー（セールス・インサイド）に均等に分ける（2026-11-29 田中さん）
// 「出勤しているメンバーに均等に分ける」で分けたリスト（「元の名前 - メンバー名」）の「かける」リードを、全員分まとめて元の未割り当てのリストへ戻す。ジャッジは各メンバーに残す（2026-11-29 田中さん）
//   未割り当てに戻す（2026-11-29 田中さん「毎回選ぶのは面倒。戻すリストを固定する設定がほしい」）
//   戻すリストは「元の名前」で設定しておく（全員共通）。ボタンを押すと、全員の持っているリストのうち、元の名前が設定にあるものの「かける」リードを戻す。ジャッジは残す
//   戻すのは「種類」（各メンバーのページのリスト別に並ぶ新卒リスト・未分類リストなど）で選ぶ（2026-11-29 田中さん）
function nmReturnCands() {
  const sa = (_nmStage && _nmStage.all) || {};
  const mems = []; const byKind = new Map(NM_LIST_KINDS.map((x) => [x[0], { kind: x[0], n: 0, who: {} }]));
  for (const nm of [...NM_SALES, ...NM_INSIDE]) {
    const m = [..._nmMemByEmail.values()].find((x) => String(x.name || "").startsWith(nm) && String(x.email || "").includes("@"));
    if (!m) continue;
    const em = String(m.email).toLowerCase(); mems.push({ email: em, name: m.name });
    for (const [k, v] of Object.entries((sa.byOwnerKind || {})[em] || {})) {
      const o = byKind.get(k) || { kind: k, n: 0, who: {} }; const n = Number(v.kakeru || 0);
      o.n += n; if (n) o.who[m.name] = (o.who[m.name] || 0) + n; byKind.set(k, o);
    }
  }
  return { mems, cands: [...byKind.values()] };
}
async function nmReturnSettings() {
  const { cands } = nmReturnCands();
  let cur = []; try { cur = ((await fetch("/api/calls/return-lists").then((r) => r.json())) || {}).names || []; } catch {}
  const PAST = ["過去失注リスト"];
  const row = (c) => `<label class="kc-flt-row"><input type="checkbox" value="${esc(c.kind)}"${cur.includes(c.kind) ? " checked" : ""} /><span title="${esc(Object.entries(c.who).map(([k, v]) => `${k} ${v}`).join("・"))}">${esc(c.kind)}</span><span style="margin-left:auto;color:#3d544b">${c.n.toLocaleString()}件</span></label>`;
  const sec = (t, ls) => ls.length ? `<div style="margin:8px 0 2px;font-weight:700;color:#0d5b47">${t}</div>${ls.map(row).join("")}` : "";
  const md = openModal("未割り当てに戻すリストの設定", `
    <div class="note" style="margin-bottom:6px">「未割り当てに戻す」を押したときに戻すリストの種類を選んでおきます（全員共通）。各メンバーのページの「リスト別」に並ぶ種類と同じです。件数は、いまメンバー全員が持っている「かける」の合計です。</div>
    <div class="kc-flt-list" style="max-height:55vh;overflow:auto">${sec("新規リスト", cands.filter((c) => !PAST.includes(c.kind)))}${sec("過去失注リスト", cands.filter((c) => PAST.includes(c.kind)))}</div>
    <div class="kc-modal-foot"><button type="button" class="btn" id="rsOk">保存する</button></div>`);
  md.el.querySelector("#rsOk").addEventListener("click", async () => {
    const names = [...md.el.querySelectorAll("input[type=checkbox]")].filter((b) => b.checked).map((b) => b.value);
    try {
      const r = await fetch("/api/calls/return-lists", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ names }) });
      const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "保存できませんでした");
      md.close(); const st = $("nmDistSt"); if (st) st.textContent = `戻すリストを「${names.join("・") || "なし"}」に設定しました`;
    } catch (e) { alert(`${e.message}\n時間をおいてもう一度押してください。`); }
  });
}
async function nmReturnAll() {
  const st = $("nmDistSt"); const btn = $("nmRetAllBtn");
  let names = []; try { names = ((await fetch("/api/calls/return-lists").then((r) => r.json())) || {}).names || []; } catch {}
  if (!names.length) { alert("戻すリストがまだ決まっていません。隣の「戻すリストの設定」で選んでください。"); return nmReturnSettings(); }
  const { mems, cands } = nmReturnCands();
  const hit = cands.filter((c) => names.includes(c.kind) && c.n > 0);
  const total = hit.reduce((a, c) => a + c.n, 0);
  if (!total) { if (st) st.textContent = "設定したリストに、戻す「かける」リードがありません"; return; }
  if (!confirm(`各メンバーの次のリストの「かける」リード（約${total.toLocaleString()}件・ジャッジ含む数）を、未割り当てに戻します。ジャッジは各メンバーに残します。\n\n${hit.map((c) => `・${c.kind}　${c.n.toLocaleString()}件`).join("\n")}\n\nよろしいですか？`)) return;
  btn.disabled = true; let moved = 0, kept = 0; const per = [];
  try {
    for (const m of mems) {
      if (!hit.some((c) => c.who[m.name])) continue;
      if (st) st.textContent = `戻しています…（${m.name}）`;
      const r = await fetch("/api/calls/return-unassigned", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: m.email, name: m.name, kinds: names }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(`${m.name}さんの分で止まりました：${d.error || "戻せませんでした"}。もう一度押すと続きから戻せます`);
      moved += Number(d.moved || 0); kept += Number(d.keptJudge || 0); if (d.moved) per.push(`${m.name} ${d.moved}`);
    }
    if (st) st.textContent = `${moved.toLocaleString()}件を未割り当てに戻しました${per.length ? `（${per.join("・")}）` : ""}。ジャッジ ${kept.toLocaleString()}件は残しました`;
    await nmLoad();
  } catch (e) { if (st) st.textContent = e.message; }
  finally { btn.disabled = false; }
}
async function nmDistribute() {
  const st = $("nmDistSt"); const btn = $("nmDistBtn");
  const mems = [];
  for (const nm of NM_INSIDE) {   // 割り振るのは出勤しているインサイドだけ（2026-11-29 田中さん）
    const m = [..._nmMemByEmail.values()].find((x) => String(x.name || "").startsWith(nm) && String(x.email || "").includes("@"));
    if (!m) continue;
    const a = nmAttOf([m.email], m.name);
    if (a && a.working) mems.push({ email: String(m.email).toLowerCase(), name: m.name, a });
  }
  if (!mems.length) { if (st) st.textContent = "今日出勤しているメンバーが見つかりません（出勤管理の予定か、今日の架電が必要です）"; return; }
  if (!confirm(`未割り当てのリストの「かける」リード（ジャッジを含む）を、次の ${mems.length}人に均等に分けます。\n\n${mems.map((m) => `・${m.name}（${m.a.status}${m.a.plan ? " " + m.a.plan : ""}）`).join("\n")}\n\n元のリストごとに「元の名前 - メンバー名」のリストを作って入れます。よろしいですか？`)) return;
  btn.disabled = true; if (st) st.textContent = "分けています…";
  try {
    const r = await fetch("/api/calls/distribute-unassigned", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ members: mems.map((m) => ({ email: m.email, name: m.name })) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "分けられませんでした");
    if (st) st.textContent = d.note || `${Number(d.moved || 0).toLocaleString()}件を分けました（${mems.map((m) => `${m.name} ${Number((d.per || {})[m.email] || 0)}`).join("・")}）`;
    await nmLoad();
  } catch (e) { if (st) st.textContent = e.message; }
  finally { btn.disabled = false; }
}
function nmRenderMemberKinds(body) {
  const sa = (_nmStage && _nmStage.all) || {}; const ows = (_nmSel.owners || []).map((x) => String(x).toLowerCase()); const nm = _nmSel.name || "";
  const ev = [..._nmLists, ..._nmHiddenLists].filter((x) => ows.includes(String(x.owner || "").trim().toLowerCase() || "__none__") && !(ows.includes("__none__") && ["アーカイブ", "リサイクル"].includes(String(x.name || "").trim())));
  const sumK = (k) => { const o = { total: 0, kakeru: 0 }; for (const w of ows) { const x = ((sa.byOwnerKind || {})[w] || {})[k]; if (x) { o.total += Number(x.kakeru || 0) + Number(x.recycle || 0); o.kakeru += Number(x.kakeru || 0); } } return o; };   // 分母＝かける＋リサイクル
  const rate = (k) => { let c0 = 0, ap = 0; for (const x of ev) { if (nmKindOf(x) !== k) continue; const r = _nmRates && _nmRates.byList && _nmRates.byList[String(x.id)]; if (r) { c0 += Number(r.calls || 0); ap += Number(r.apos || 0); } } return { c0, ap }; };
  //   この種類のリスト全部で、4回以上架電したリードの数（2026-12-08）
  const many = (k) => { let n = 0, d = 0; for (const x of ev) { if (x.hidden || nmKindOf(x) !== k) continue; n += Number(x.回4以上 || 0); d += Number(x.回4母数 || 0); } return { 回4以上: n, 回4母数: d }; };
  const card = (k) => { const a = sumK(k); const r = rate(k);
    return `<button type="button" class="nm-card" data-mkind="${esc(k)}"><div class="nm-card-name">${esc(k)}</div><div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${a.kakeru.toLocaleString()}</span><span class="nm-zan-lb" style="margin-left:3px">/ ${a.total.toLocaleString()}件</span></div><div class="nm-card-sub" style="margin-top:4px;font-size:13px;color:#3d544b" title="直近3か月：コール ${r.c0.toLocaleString()}・アポ ${r.ap.toLocaleString()}">アポ率 <b style="color:#0d5b47;font-size:16px">${r.c0 ? (r.ap / r.c0 * 100).toFixed(1) : "0.0"}%</b></div>${nmManyPill(many(k))}</button>`; };
  const PAST = ["過去失注リスト"]; const NEW = NM_LIST_KINDS.map((x) => x[0]).filter((k) => !PAST.includes(k));
  const sub = (t, ks) => { const tot = ks.reduce((s0, k) => s0 + sumK(k).total, 0), rem = ks.reduce((s0, k) => s0 + sumK(k).kakeru, 0);
    return `<div class="nm-sec-h" style="margin-top:6px;font-size:12px">${t}<span style="font-weight:500;color:#6b857b;margin-left:8px">残 ${rem.toLocaleString()} / ${tot.toLocaleString()}件</span></div><div class="nm-grid">${ks.map(card).join("")}</div>`; };
  //   今日かける・ナーチャリング・リサイクルのカード（2026-11-29 田中さん「各メンバー 今日かける、ナーチャリング、リサイクルのカードを作って」）
  const email = ows.find((w) => w.includes("@")) || "";
  let nurA = 0, nurW = 0; for (const [e, v] of Object.entries((_nmNur && _nmNur.byMember) || {})) if (ows.includes(String(e).toLowerCase())) { nurA += Number(v.all || 0); nurW += Number(v.week || 0); }
  let rcy = 0; for (const w of ows) for (const x of Object.values((sa.byOwnerKind || {})[w] || {})) rcy += Number(x.recycle || 0);
  const tcard = (key, name, n, sub, extra) => `<button type="button" class="nm-card" data-mtoday="${key}"><div class="nm-card-name">${esc(name)}</div><div class="nm-card-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n" ${key === "today" ? 'id="mkTodayN"' : ""}>${n}</span>${extra || ""}</div><div class="nm-card-sub">${esc(sub)}</div></button>`;
  const todayRow = `<div class="nm-sec"><div class="nm-sec-h">今日の状況</div><div class="nm-grid">`
    + (email ? tcard("today", "今日かける", "…", "kincall の「今日かける」に出ているリード") : "")
    + (email ? tcard("nurture", "ナーチャリング", nurA.toLocaleString(), "担当のジャッジ・営業フォロー", nurW ? `<span class="nm-zan-lb" style="margin-left:4px;color:#b4441f">今週 ${nurW.toLocaleString()}</span>` : "") : "")
    + tcard("recycle", "リサイクル", rcy.toLocaleString(), "持っているリストのリサイクル（従業員数100〜500）")
    + `</div></div>`;
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="mkBack">← 戻る</button><div class="nm-detail-title">${esc(nm)}${email && NM_INSIDE.some((n) => String(nm).startsWith(n)) ? nmShiftBadge(email) : ""}<span class="nm-detail-n">${ev.length} リスト</span></div>${email ? '<button type="button" class="btn" id="mkReturn" style="margin-left:auto">未割り当てに戻す（ジャッジは残す）</button><span class="rev-status" id="mkReturnSt" style="margin-left:8px"></span>' : ""}</div>
    ${todayRow}
    <div class="nm-sec"><div class="nm-sec-h">リスト別<span class="nm-sec-sub" style="font-weight:500;color:#6b857b;font-size:11px;margin-left:8px">${esc(nm)}さんが持っているリスト。残＝かける、分母＝かける＋リサイクル。アポ率は直近3か月</span></div>${sub("新規リスト", NEW)}${sub("過去失注リスト", PAST)}</div>`;
  $("mkBack").addEventListener("click", () => { _nmSel = null; nmRenderCards(); });
  //   未割り当てから分けたリスト（「元の名前 - この人の名前」）のかけるリードを、元の未割り当てのリストへ戻す。ジャッジはこの人に残す
  if ($("mkReturn")) $("mkReturn").addEventListener("click", async () => {
    if (!confirm(`${nm}さんのリストのうち、未割り当てから分けたもの（「元の名前 - ${nm}」）の「かける」リードを、元の未割り当てのリストへ戻します。\nジャッジのリードは ${nm}さんに残します。よろしいですか？`)) return;
    const b = $("mkReturn"), st = $("mkReturnSt"); b.disabled = true; if (st) st.textContent = "戻しています…";
    try {
      const r = await fetch("/api/calls/return-unassigned", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, name: nm }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || "戻せませんでした");
      if (st) st.textContent = `${Number(d.moved || 0).toLocaleString()}件を戻しました（ジャッジ ${Number(d.keptJudge || 0).toLocaleString()}件は残しました）`;
      await nmLoad();
    } catch (e) { if (st) st.textContent = e.message; }
    finally { b.disabled = false; }
  });
  if (email) fetch(`/api/calls/targets?list=today&member=${encodeURIComponent(email)}&limit=5000`).then((r) => r.json()).then((d) => { const x = Array.isArray(d) ? d : (d.rows || d.targets || d.items || []); const el = $("mkTodayN"); if (el) el.textContent = x.length.toLocaleString(); }).catch(() => { const el = $("mkTodayN"); if (el) el.textContent = "—"; });
  body.querySelectorAll("[data-mtoday]").forEach((c) => c.addEventListener("click", () => {
    const k = c.dataset.mtoday;
    if (k === "today") nmGoEditVirtual("today", `${nm}・今日かける`, email);
    else if (k === "nurture") nmGoEditVirtual("nurture", `${nm}・ナーチャリング`, email);
    else nmGoEditVirtual(`bko:recycle:__all__:${ows.join(",")}`, `${nm}・リサイクル`, "");
  }));
  body.querySelectorAll("[data-mkind]").forEach((c) => c.addEventListener("click", () => { _nmSel = { type: "kind", key: c.dataset.mkind, name: c.dataset.mkind, owners: ows, mname: nm }; nmRenderDetail(); }));
}
// その人のリストの「かける」リードを未割り当てへ戻す。all=true なら、分けたリスト以外（もともと持っているリスト）も同じ名前の未割り当てのリストへ戻す。ジャッジは残す（2026-11-29 田中さん）
async function nmReturnUnassigned(email, nm, all, el) {
  const msg = all
    ? `${nm}さんが持っているリストの「かける」リードを、すべて未割り当てに戻します（同じ名前の未割り当てのリストへ移します）。\nジャッジのリードは ${nm}さんに残します。よろしいですか？`
    : `${nm}さんのリストのうち、未割り当てから分けたもの（「元の名前 - ${nm}」）の「かける」リードを、元の未割り当てのリストへ戻します。\nジャッジのリードは ${nm}さんに残します。よろしいですか？`;
  if (!confirm(msg)) return null;
  const old = el ? el.innerHTML : ""; if (el) { el.style.pointerEvents = "none"; el.textContent = "戻しています…"; }
  try {
    const r = await fetch("/api/calls/return-unassigned", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, name: nm, all: !!all }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "戻せませんでした");
    alert(`${nm}さん：${Number(d.moved || 0).toLocaleString()}件を未割り当てに戻しました（ジャッジ ${Number(d.keptJudge || 0).toLocaleString()}件は残しました）`);
    await nmLoad();
    return d;
  } catch (e) { alert(`戻せませんでした：${e.message}\n時間をおいてもう一度押してください。`); if (el) { el.innerHTML = old; el.style.pointerEvents = ""; } return null; }
}
function nmRenderSpecial(body) {
  const info = {
    nurture: { name: "ナーチャリング", vid: "nurture-all" },
    recycle: { name: "リサイクル", vid: "recycle" },
    archive: { name: "アーカイブ", vid: "archive" },
    crosslost: { name: "クロス失注", vid: "crosslost" },
    kakeru: { name: "かける（ステージ別）", vid: "kakeru" },
    qualified: { name: "Qualified（ステージ別）", vid: "qualified" },
    recyclein: { name: "リサイクル（ステージ別）", vid: "recycle-in" },
    recyclenew: { name: "リサイクル・新規（100〜500名）", vid: "recycle-new" },
    recyclepast: { name: "リサイクル・過去失注（100〜500名）", vid: "recycle-past" },
    recyclerevive: { name: "リサイクル・新規・今週復活", vid: "recycle-revive" },
    recyclenewa: { name: "リサイクル・新規・A", vid: "recycle-new-a" },
    recyclenewb: { name: "リサイクル・新規・B", vid: "recycle-new-b" },
    recyclenewc: { name: "リサイクル・新規・C", vid: "recycle-new-c" },
    taishogai: { name: "対象外（従業員数）", vid: "taishogai" },
    unassignedin: { name: "未割り当て（従業員数100〜500）", vid: "unassigned-in" },
    unassignednew: { name: "未割り当て・新規（100〜500名）", vid: "unassigned-new" },
    unassignedpast: { name: "未割り当て・過去失注（100〜500名）", vid: "unassigned-past" },
    unassignedout: { name: "未割り当て・対象外（失注4回以上）", vid: "unassigned-out" },
  }[_nmSel.key];
  if (!info) { body.innerHTML = '<div class="empty-state">表示できませんでした</div>'; return; }
  const member = _nmSel.member || "";
  const title = member ? `${info.name} - ${_nmSel.name || member}` : `${info.name}（全体）`;
  nmGoEditVirtual(info.vid, title, member);
}
// 仮想リスト（nurture-all / recycle / archive / crosslost）を編集テーブルで開く。member でメンバー絞り込み可。
function nmGoEditVirtual(virtId, title, member) {
  if (!_edInit) orgLoadLists();
  _edChosen.clear();
  _edVirtMember = String(member || "");
  const shared = $("edShared"), slot = $("nmHostSlot");
  if (shared && slot) slot.appendChild(shared);
  _nmHostMode = "edit";
  nmHostShow(title);
  orgLoadEdit([virtId]);
  if ($("edTableHead")) $("edTableHead").hidden = true;
}
function nmRenderDetail() {
  const body = $("nmBody"); if (!body || !_nmSel) return;
  if (_nmSel.type === "planned") return nmRenderPlanned(body);
  if (_nmSel.type === "special") return nmRenderSpecial(body);
  if (_nmSel.type === "kind") return nmRenderKind(body);
  if (_nmSel.type === "mkind") return nmRenderMemberKinds(body);
  if (_nmSel.type === "owner" && _nmSel.key === "__all__" && !_nmSel.sub) return nmRenderAllGroups(body);
  if (_nmSel.type === "folder") return nmRenderFolder(body);
  if (_nmSel.type === "group" && _nmSel.key !== "__none__" && !_nmSel.flat) return nmRenderGroupDist(body);
  const pick = (arr) => {
    if (_nmSel.type === "owner") {
      if (_nmSel.key === "__other__") return arr.filter((x) => !String(x.owner || "").trim() && !["アーカイブ", "リサイクル"].includes(String(x.name || "").trim()));
      if (_nmSel.key === "__every__") return arr;   // すべてのリスト：表示・非表示・アーカイブ・リサイクルを全部
      if (String(_nmSel.key).startsWith("__kind__:")) { const k = String(_nmSel.key).slice(9); return arr.filter((x) => nmKindOf(x) === k); }   // リスト別
      if (_nmSel.key === "__all__") return arr.filter((x) => !["アーカイブ", "リサイクル"].includes(String(x.name || "").trim()) && (!_nmSel.sub || _nmSel.sub === "__flat__" || nmNameKey(x.name) === _nmSel.sub));
      return arr.filter((x) => String(x.owner || "").toLowerCase() === String(_nmSel.key).toLowerCase());
    }
    return arr.filter((x) => ((x.group_id != null && x.group_id !== "") ? String(x.group_id) : "__none__") === String(_nmSel.key));
  };
  // 並び：ドラッグで並べかえた順（順）→ 名前（2026-11-08）
  const byName = (a, b) => ((a.順 ?? 1e9) - (b.順 ?? 1e9)) || String(a.name).localeCompare(String(b.name), "ja");
  const visN = pick(_nmLists).length;
  // 表示中のリストのあとに、非表示のリストを薄く並べる（「表示に戻す」ができる）
  let ls = [...pick(_nmLists).sort(byName), ...pick(_nmHiddenLists || []).sort(byName)];
  // 選択は、いま表示中のリストにあるものだけに絞る（非表示/割り振りで消えた分を落とす）
  const idset = new Set(ls.map((x) => String(x.id)));
  _nmChosen = new Set([..._nmChosen].filter((id) => idset.has(String(id))));
  const movable = _nmMembers.filter((m) => !NM_EX.includes(String(m.email || "").toLowerCase()));
  // ナーチャリングは、その人の各リストでナーチャリング（ジャッジ・営業フォロー）になっているリードの集まりとして、1枚のカードにまとめる。
  // 【ナーチャリング】〇〇 のような入れ物のリストは、このまとめのカードに含めて、個別のカードには出さない。
  const isNurList = (x) => /【\s*ナーチャリング\s*】/.test(String(x.name || "")) || /ナーチャリング/.test(String(x.group_name || ""));
  let nurCard = "", todayCard = "";
  if (_nmSel.type === "owner" && _nmSel.key !== "__other__" && _nmSel.key !== "__all__" && _nmSel.key !== "__every__" && !String(_nmSel.key).startsWith("__kind__:")) {
    const parts = [];
    let nurTotal = 0;
    for (const x of ls) {
      if (x.hidden) continue;
      const n = isNurList(x) ? Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0) : Number(x.ナーチャリング || 0);
      if (n > 0) parts.push({ name: x.name, n });
      nurTotal += n;
    }
    ls = ls.filter((x) => !isNurList(x));
    parts.sort((a, b) => b.n - a.n);
    todayCard = `<div class="nm-lcard nm-todaycard">
      <div class="nm-lcard-name"><span class="nm-lname-t">今日かけるリード（${esc(_nmSel.name)}）</span></div>
      <div class="nm-lcard-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n" id="nmTodayN">…</span><span class="nm-exp" id="nmTodayExp" hidden title="想定アポ率：ナーチャリングはその人のナーチャリングの想定、それ以外は入っているリストの想定アポ率で見込んだ平均"></span></div>
      <div class="nm-lcard-sub">表示中のリストの残り（ナーチャリング含む）のうち、架電予定が今日までのもの</div>
      <div class="nm-nur-parts" id="nmTodayParts"></div>
      <div class="nm-lcard-ops"><button type="button" class="btn ghost nm-today-open" style="padding:4px 12px">中身を見る</button><button type="button" class="btn ghost nm-today-add" style="padding:4px 12px">＋リストを足す</button></div>
    </div>`;
    nurCard = `<div class="nm-lcard nm-nurcard">
      <div class="nm-lcard-name"><span class="nm-lname-t">ナーチャリング（${esc(_nmSel.name)}のまとめ）</span></div>
      <div class="nm-lcard-zan"><span class="nm-zan-lb">件</span><span class="nm-zan-n">${nurTotal.toLocaleString()}</span>${nmExpPill(nmNurExpected(_nmSel.key), `想定アポ率：${_nmSel.name}さんのナーチャリングでの実績を、ナーチャリング全体の実績に寄せてならした見込み`)}</div>
      <div class="nm-lcard-sub">ジャッジ・営業フォローのリードを、各リストから集めたもの</div>
      <div class="nm-nur-parts">${parts.slice(0, 5).map((p) => `<div><span title="${esc(p.name)}">${esc(p.name)}</span><b>${p.n}</b></div>`).join("") || '<div style="color:#8aa39a">まだありません</div>'}${parts.length > 5 ? `<div style="color:#8aa39a">ほか${parts.length - 5}リスト</div>` : ""}</div>
      <div class="nm-lcard-ops"><button type="button" class="btn ghost nm-nur-open" style="padding:4px 12px">中身を見る</button></div>
    </div>`;
  }
  const rows = ls.map((x) => {
    const nur = Number(x.ナーチャリング || 0), zan = Number(x.残ステータス || 0) + nur, all = Number(x.全部 || 0);
    const sub = _nmSel.type === "owner" ? (x.group_name ? ("グループ：" + x.group_name) : "") : ("担当：" + nmMemberName(x.owner));
    const opts = movable.filter((m) => String(m.email || "").toLowerCase() !== String(x.owner || "").toLowerCase()).map((m) => `<option value="${esc(m.email)}">${esc(m.name || m.email)} へ移す</option>`).join("");
    const on = _nmChosen.has(String(x.id));
    const hid = !!x.hidden;
    return `<div class="nm-lcard${on ? " sel" : ""}${hid ? " hid" : ""}" data-id="${x.id}">${hid ? '<span class="nm-hid-badge">非表示中</span>' : ""}
      <label class="nm-check"><input type="checkbox" class="nm-selchk" data-id="${x.id}"${on ? " checked" : ""}></label>
      <div class="nm-lcard-name"><span class="nm-lname-t" title="${esc(x.name)}">${esc(x.name)}</span><button type="button" class="nm-rename" data-id="${x.id}" data-name="${esc(x.name)}" title="名前を変える">✎</button></div>
      <div class="nm-lcard-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${zan.toLocaleString()}</span>${nmRatePill(_nmRates && _nmRates.byList && _nmRates.byList[String(x.id)], "このリストでかけた分のアポ率（直近3か月）")}${(() => { const e = _nmRates && _nmRates.expected && _nmRates.expected[String(x.id)]; return e ? nmExpPill(e.rate, `想定アポ率：このリストの実績（${e.calls}コール）を${e.basis}の実績に寄せてならした見込み`) : ""; })()}</div>
      <div class="nm-lcard-sub">ナーチャリング ${nur}・全 ${all}${_nmSel.type !== "owner" && sub ? "・" + esc(sub) : ""}</div>${nmBar(zan, all)}${nmManyPill(x)}
      <div class="nm-lcard-grp"><select class="nm-group" data-id="${x.id}" title="このリストのグループ">${nmGroupOpts(x.group_id)}</select></div>
      <div class="nm-lcard-ops"><select class="nm-move" data-id="${x.id}"><option value="">別の人へ割り振り…</option><option value="__unassign__">その他（未割り当て）へ</option>${opts}</select><div class="nm-kebab-wrap"><button type="button" class="nm-kebab" title="その他の操作">⋯</button><div class="nm-kmenu" hidden><button type="button" class="nm-mi nm-redist" data-id="${x.id}" data-name="${esc(x.name)}">複数人に分ける</button>${hid ? `<button type="button" class="nm-mi nm-unhide" data-id="${x.id}" data-name="${esc(x.name)}">表示に戻す</button>` : `<button type="button" class="nm-mi nm-hide" data-id="${x.id}" data-name="${esc(x.name)}">非表示にする</button>`}<button type="button" class="nm-mi nm-hh" data-id="${x.id}" data-name="${esc(x.name)}" data-on="${_nmHideHist.has(Number(x.id)) ? 1 : 0}">${_nmHideHist.has(Number(x.id)) ? "架電履歴を見せる" : "架電履歴を見せない（履歴なしにする）"}</button><button type="button" class="nm-mi nm-del" data-id="${x.id}" data-name="${esc(x.name)}">削除する</button></div></div></div>
    </div>`;
  }).join("");
  const allOn = ls.length && ls.every((x) => _nmChosen.has(String(x.id)));
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="nmBack">← 戻る</button><div class="nm-detail-title">${esc(_nmSel.name)}<span class="nm-detail-n">${visN} リスト${ls.length > visN ? `（非表示 ${ls.length - visN}）` : ""}</span></div>${ls.length ? `<button type="button" class="nm-selall" id="nmSelAll">${allOn ? "全部はずす" : "全部選ぶ"}</button>` : ""}</div>` +
    `<div class="nm-lgrid">${todayCard}${nurCard}${rows || (nurCard ? "" : '<div class="empty-state">リストがありません</div>')}${nmSlotCards()}</div><span class="rev-status" id="nmOpSt"></span>` +
    `<div class="nm-editbar" id="nmEditBar" hidden><button type="button" class="btn nm-editgo" id="nmEditGo">この <span id="nmEditN">0</span> 件を編集する</button><button type="button" class="btn ghost" id="nmMoveGo">中身をまとめて移す</button><button type="button" class="btn ghost nm-delgo" id="nmDelGo">選んだリストを削除</button>` +
    `<select class="nm-grpbulk" id="nmGrpBulk"><option value="">選んだリストをグループに入れる…</option>${(GROUPS || []).map((g) => `<option value="${g.id}">「${esc(g.name)}」に入れる</option>`).join("")}<option value="__new__">＋新しいグループを作って入れる…</option><option value="__none__">グループから外す</option></select></div>`;
  // 全リストの中の「同じ名前のまとまり」から開いたときは、戻るでまとまりの一覧へ
  if ($("nmBack")) $("nmBack").addEventListener("click", () => { _nmChosen = new Set(); if (_nmSel && _nmSel.type === "group" && _nmSel.flat) { _nmSel = { ..._nmSel, flat: false }; nmRenderDetail(); return; } if (_nmSel && _nmSel.key === "__all__" && _nmSel.sub) { _nmSel = { ..._nmSel, sub: "", name: "全リスト" }; nmRenderDetail(); return; } _nmSel = null; nmRenderCards(); });
  if ($("nmMoveGo")) $("nmMoveGo").addEventListener("click", () => nmOpenMoveContents());
  // 選んだリストをまとめて削除（中にリードがあるリストは残す）（2026-11-09）
  if ($("nmDelGo")) $("nmDelGo").addEventListener("click", async () => {
    const ids = [..._nmChosen]; if (!ids.length) return;
    const all = [...(_nmLists || []), ...(_nmHiddenLists || [])];
    const sel = ids.map((id) => all.find((x) => String(x.id) === String(id))).filter(Boolean);
    const full = sel.filter((x) => Number(x.全部 || 0) > 0);
    if (!confirm(`選んだ ${ids.length} 本のリストを削除します。${full.length ? `\n\n中にリードが入っている ${full.length} 本（${full.slice(0, 3).map((x) => x.name).join("・")}${full.length > 3 ? " ほか" : ""}）は消さずに残します。先に中身を移すか、非表示にしてください。` : ""}\n\n元に戻せません。よろしいですか？`)) return;
    try {
      const r = await fetch("/api/calls/lists/bulk-delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: ids.map(Number) }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "削除できませんでした");
      _nmChosen = new Set();
      if (typeof toast === "function") toast(`${(d.deleted || []).length} 本のリストを削除しました${(d.kept || []).length ? `（中身がある ${(d.kept || []).length} 本は残しました）` : ""}`);
      await nmLoad(); nmRenderDetail();
    } catch (e) { alert(e.message); }
  });
  body.querySelectorAll(".nm-nur-open").forEach((b) => b.addEventListener("click", () => nmGoEditVirtual("nurture-all", `ナーチャリング - ${_nmSel.name}`, _nmSel.key)));
  body.querySelectorAll(".nm-today-open").forEach((b) => b.addEventListener("click", () => nmGoEditVirtual("today", `今日かけるリード - ${_nmSel.name}`, _nmSel.key)));
  body.querySelectorAll(".nm-today-add").forEach((b) => b.addEventListener("click", () => openTodayAdd(_nmSel.key, _nmSel.name, () => nmRenderDetail())));
  // 今日かけるリードの件数（かける先の数）と、リストごとの内訳を裏で取る
  if (todayCard) {
    const who = _nmSel.key, seq = (window._nmTodaySeq = (window._nmTodaySeq || 0) + 1);
    fetch(`/api/calls/targets?list=today&member=${encodeURIComponent(who)}`).then((r) => r.json()).then((d) => {
      if (seq !== window._nmTodaySeq) return;
      const items = (d && d.items || []).filter((x) => !isDone(x));
      const nEl = $("nmTodayN"); if (nEl) nEl.textContent = items.length.toLocaleString();
      const tp = d && d.todayPlan;
      const xEl = $("nmTodayExp");
      if (xEl && tp && tp.想定アポ率 != null) { xEl.hidden = false; xEl.textContent = `想定 ${(tp.想定アポ率 * 100).toFixed(1)}%・アポ ${tp.想定アポ数}件`; xEl.classList.toggle("ok", tp.想定アポ率 >= (tp.目標アポ率 || 0.03)); }
      const by = {}; for (const x of items) { const k = x["リスト名"] || "（リスト不明）"; by[k] = (by[k] || 0) + 1; }
      const parts = Object.entries(by).sort((a, b) => b[1] - a[1]);
      const nur = items.filter((x) => /ジャッジ|営業フォロー/.test(`${x["ステージ"] || ""} ${x["最終ステータス"] || ""}`)).length;
      const pEl = $("nmTodayParts");
      if (pEl) pEl.innerHTML = parts.slice(0, 5).map(([k, n]) => `<div><span title="${esc(k)}">${esc(k)}</span><b>${n}</b></div>`).join("") +
        (parts.length > 5 ? `<div style="color:#8aa39a">ほか${parts.length - 5}リスト</div>` : "") +
        (nur ? `<div style="color:#185fa5">うちナーチャリング<b>${nur}</b></div>` : "") +
        (tp && tp.掛け合わせ ? `<div class="nm-seg-chips">${Object.entries(tp.掛け合わせ).sort((a, b) => b[1] - a[1]).map(([k, n]) => { const [f, b] = k.split("|"); return `<span class="nm-seg ${f}">${f === "past" ? "過去" : "新規"}×${esc(b)} ${n}</span>`; }).join("")}</div>` : "");
    }).catch(() => { const nEl = $("nmTodayN"); if (nEl) nEl.textContent = "—"; });
  }
  body.querySelectorAll(".nm-move").forEach((sel) => sel.addEventListener("change", () => nmMove(sel.dataset.id, sel.value)));
  body.querySelectorAll(".nm-hide").forEach((b) => b.addEventListener("click", () => nmHide(b.dataset.id, b.dataset.name)));
  body.querySelectorAll(".nm-hh").forEach((b) => b.addEventListener("click", () => nmHideHistory(b.dataset.id, b.dataset.name, b.dataset.on !== "1")));
  body.querySelectorAll(".nm-unhide").forEach((b) => b.addEventListener("click", () => nmUnhide(b.dataset.id, b.dataset.name)));
  body.querySelectorAll(".nm-redist").forEach((b) => b.addEventListener("click", () => openRedistribute(b.dataset.id, b.dataset.name, null, null, nmLoad)));
  body.querySelectorAll(".nm-del").forEach((b) => b.addEventListener("click", () => nmDelete(b.dataset.id, b.dataset.name)));
  body.querySelectorAll(".nm-rename").forEach((b) => b.addEventListener("click", () => nmRename(b.dataset.id, b.dataset.name)));
  body.querySelectorAll(".nm-kebab").forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = b.parentElement.querySelector(".nm-kmenu"); const open = menu && !menu.hidden;
    body.querySelectorAll(".nm-kmenu").forEach((m) => (m.hidden = true));
    if (menu) menu.hidden = open;
  }));
  body.querySelectorAll(".nm-selchk").forEach((c) => c.addEventListener("change", () => {
    const id = String(c.dataset.id);
    if (c.checked) _nmChosen.add(id); else _nmChosen.delete(id);
    const row = c.closest(".nm-lcard"); if (row) row.classList.toggle("sel", c.checked);
    nmUpdateEditBar();
  }));
  if ($("nmSelAll")) $("nmSelAll").addEventListener("click", () => {
    if (allOn) ls.forEach((x) => _nmChosen.delete(String(x.id)));
    else ls.forEach((x) => _nmChosen.add(String(x.id)));
    nmRenderDetail();
  });
  if ($("nmEditGo")) $("nmEditGo").addEventListener("click", nmGoEdit);
  body.querySelectorAll(".nm-group").forEach((sel) => sel.addEventListener("change", () => nmSetGroup([sel.dataset.id], sel.value)));
  if ($("nmGrpBulk")) $("nmGrpBulk").addEventListener("change", (e) => { const v = e.target.value; if (v) nmSetGroup([..._nmChosen], v); });
  nmUpdateEditBar();
}
// グループの選択肢（カードのプルダウン用）
function nmGroupOpts(cur) {
  const c = (cur != null && cur !== "") ? String(cur) : "";
  return `<option value="__none__"${c ? "" : " selected"}>グループ：なし</option>` +
    (GROUPS || []).map((g) => `<option value="${g.id}"${String(g.id) === c ? " selected" : ""}>グループ：${esc(g.name)}</option>`).join("") +
    `<option value="__new__">＋新しいグループを作る…</option>`;
}
// リストをグループに入れる（value＝グループID／__none__＝外す／__new__＝作ってから入れる）
async function nmSetGroup(ids, value) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length || !value) return;
  const st = $("nmOpSt");
  try {
    let gid = value === "__none__" ? null : value, gname = "";
    if (value === "__new__") {
      const name = String(prompt("新しいグループの名前を入れてください（例：インターン用、DOC過去）") || "").trim();
      if (!name) { nmRenderDetail(); return; }
      const r = await fetch("/api/calls/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.group) throw new Error(d.error || "グループを作れませんでした");
      gid = d.group.id; gname = d.group.name;
    } else if (gid) gname = ((GROUPS || []).find((g) => String(g.id) === String(gid)) || {}).name || "";
    if (st) st.textContent = "グループを変えています…";
    for (const id of ids) {
      const r = await fetch(`/api/calls/lists/${encodeURIComponent(id)}/group`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: gid }) });
      if (!r.ok) throw new Error("保存できませんでした");
    }
    _nmChosen = new Set();
    await nmLoad();
    const st2 = $("nmOpSt"); if (st2) st2.textContent = gid ? `${ids.length}件を「${gname}」に入れました` : `${ids.length}件をグループから外しました`;
  } catch (e) { if (st) st.textContent = "失敗：" + (e.message || ""); nmRenderDetail(); }
}
// チェックしたリストの中身をまとめて移す（担当の付け替え／別のリストへ）。ジャッジを残すかを選べる
function nmOpenMoveContents() {
  const ids = [..._nmChosen];
  if (!ids.length) return;
  const names = ids.map((id) => ((_nmLists.find((x) => String(x.id) === String(id)) || {}).name || id));
  const mem = (_nmMembers || []).filter((m) => m.email);
  const lists = (_nmLists || []).filter((x) => !ids.includes(String(x.id)) && !x.hidden);
  const m = openModal(`選んだ ${ids.length} リストの中身を移す`, `
    <div class="note" style="margin-bottom:6px">${names.map((n) => esc(n)).join("、")}</div>
    <div class="mv-row"><label><input type="radio" name="mvMode" value="member" checked /> だれかの担当に付け替える（リストは増えません）</label></div>
    <div class="mv-row" style="padding-left:22px"><select id="mvMember" class="kc-input" style="max-width:260px"><option value="">（移す相手を選ぶ）</option>${mem.map((x) => `<option value="${esc(x.email)}">${esc(x.name || x.email)}</option>`).join("")}</select></div>
    <div class="mv-row"><label><input type="radio" name="mvMode" value="list" /> 別のリストへ移す</label></div>
    <div class="mv-row" style="padding-left:22px"><select id="mvList" class="kc-input" style="max-width:320px" disabled><option value="">（移し先のリストを選ぶ）</option>${lists.map((x) => `<option value="${x.id}">${esc(x.name)}（${esc(nmMemberName(x.owner || ""))}）</option>`).join("")}</select></div>
    <div class="mv-opts">
      <label><input type="checkbox" id="mvKeepNur" checked /> ジャッジ（営業フォロー）は元のまま残す</label>
      <label><input type="checkbox" id="mvKeepDone" checked /> アポ獲得・失注・アーカイブなど終わったリードは残す</label>
    </div>
    <div class="note" id="mvCount" style="margin-top:6px">移す件数を数えています…</div>
    <div class="modal-actions" style="margin-top:10px"><button type="button" class="btn" id="mvGo" disabled>移す</button></div>`);
  const q = (sel) => m.el.querySelector(sel);
  const body = () => ({
    listIds: ids, mode: (q('input[name="mvMode"]:checked') || {}).value || "member",
    toMember: q("#mvMember").value, toListId: q("#mvList").value,
    keepNurture: q("#mvKeepNur").checked, keepDone: q("#mvKeepDone").checked,
  });
  const recount = async () => {
    const b = body();
    q("#mvMember").disabled = b.mode !== "member"; q("#mvList").disabled = b.mode !== "list";
    try {
      const r = await fetch("/api/calls/lists/move-contents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...b, dryRun: true, toMember: b.toMember || "x", toListId: b.toListId || 1 }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "");
      q("#mvCount").innerHTML = `移すのは <b>${d.count.toLocaleString()}</b> 件です。${b.keepNurture ? "ジャッジ（営業フォロー）は元のリスト・担当のまま残ります。" : "ジャッジ（営業フォロー）も一緒に移します。"}`;
      q("#mvGo").disabled = !d.count || !(b.mode === "member" ? b.toMember : b.toListId);
    } catch (e) { q("#mvCount").textContent = "数えられませんでした：" + e.message; q("#mvGo").disabled = true; }
  };
  m.el.querySelectorAll("input,select").forEach((el) => el.addEventListener("change", recount));
  recount();
  q("#mvGo").addEventListener("click", async () => {
    const b = body();
    const who = b.mode === "member" ? (mem.find((x) => x.email === b.toMember) || {}).name || b.toMember : (lists.find((x) => String(x.id) === String(b.toListId)) || {}).name || "";
    if (!confirm(`選んだ ${ids.length} リストの中身を、${b.mode === "member" ? `${who} さんの担当` : `リスト「${who}」`}へ移します。よろしいですか？`)) return;
    q("#mvGo").disabled = true; q("#mvGo").textContent = "移しています…";
    try {
      const r = await fetch("/api/calls/lists/move-contents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "移せませんでした");
      m.close(); _nmChosen = new Set(); await nmLoad();
      const st = $("nmOpSt"); if (st) st.textContent = `${d.moved.toLocaleString()}件を移しました`;
    } catch (e) { alert(e.message); q("#mvGo").disabled = false; q("#mvGo").textContent = "移す"; }
  });
}
function nmUpdateEditBar() {
  const bar = $("nmEditBar"); if (!bar) return;
  const n = _nmChosen.size;
  bar.hidden = n === 0;
  if ($("nmEditN")) $("nmEditN").textContent = n;
}
// ナーチャリングのリードを全員ぶん元のリストへ戻す（最初の移行。以降は元リストに残す方針）
async function nmRevertNurture() {
  if (!confirm("今ナーチャリングリストに入っているリードを、全員ぶん元のリストへ戻します。\n（以降ナーチャリングは、元リストに残したまま「まとめ」で見る方式になります）\n実行しますか？")) return;
  const st = $("nmSt"); if (st) st.textContent = "元のリストへ戻しています…";
  try {
    const r = await fetch("/api/calls/nurture-revert", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    if (st) st.textContent = `${d.戻した || 0} 件を元のリストへ戻しました`;
    _nmMembers = []; nmLoad();
  } catch (e) { const s = $("nmSt"); if (s) s.textContent = "戻せませんでした（" + (e.message || "権限がないか通信に失敗") + "）"; }
}
// 管理（新）の中で、共有UI（編集テーブル／作成）を出し入れする
let _nmHostMode = null;   // "edit" | "make" | null
function nmHostShow(title) {
  if ($("nmCards")) $("nmCards").hidden = true;
  if ($("nmEditHost")) $("nmEditHost").hidden = false;
  if ($("nmHostTitle")) $("nmHostTitle").textContent = title || "";
}
// 借りていた共有UIを元の場所（編集ペイン／作成ペイン）へ返して、カードに戻る
function nmExitHost() {
  const slot = $("nmHostSlot");
  const shared = $("edShared"), mk = $("mkShared");
  if (shared && slot && slot.contains(shared)) {
    const org = document.querySelector('[data-ls-pane="organize"]');
    if (org) org.appendChild(shared);
    edSetTableMode(false);
    if ($("edTable")) $("edTable").innerHTML = "";
    if ($("edFilterBar")) $("edFilterBar").hidden = true;
  }
  if (mk && slot && slot.contains(mk)) {
    const mkp = document.querySelector('[data-ls-pane="make"]');
    if (mkp) mkp.appendChild(mk);
  }
  if ($("nmEditHost")) $("nmEditHost").hidden = true;
  if ($("nmCards")) $("nmCards").hidden = false;
  _nmHostMode = null;
  _edVirtMember = ""; _edClMode = "";
  if (_nmSel && _nmSel.type === "special") _nmSel = null;   // 特別（ナーチャ/リサイクル/アーカイブ/クロス失注）は詳細が再ホストになるのでカードへ戻す
  nmLoad();   // 編集/作成での変更を反映するため取り直す
  // ソースタブなど、リスト以外のタブから開いていたときは、そのタブに戻る
  if (typeof _hubTab !== "undefined" && _hubTab && _hubTab !== "ls") hubShow(_hubTab);
}
// 選んだリストを、管理（新）の中で編集テーブルとして開く（編集タブへは飛ばない）
function nmGoEdit() {
  const ids = [..._nmChosen];
  if (!ids.length) return;
  _edVirtMember = ""; _edClMode = "";
  if (!_edInit) orgLoadLists();   // 編集まわりのボタン配線をまだしていなければ用意する
  _edChosen.clear();
  for (const id of ids) { const x = _nmLists.find((y) => String(y.id) === String(id)); if (x) _edChosen.set(String(id), { name: x.name, owner: x.owner }); }
  const shared = $("edShared"), slot = $("nmHostSlot");
  if (shared && slot) slot.appendChild(shared);   // 編集UIを管理（新）へ持ってくる
  _nmHostMode = "edit";
  nmHostShow(`リスト編集（${ids.length} 件のリスト）`);
  orgLoadEdit(ids);
  if ($("edTableHead")) $("edTableHead").hidden = true;   // 戻るはホストのバーにあるので重複を隠す
}
// 管理（新）の中で「作成」UIを開く（作成タブへは飛ばない）
function nmGoMake() {
  const mk = $("mkShared"), slot = $("nmHostSlot");
  if (!mk || !slot) { alert("このアカウントではリストの作成はできません。"); return; }
  slot.appendChild(mk);
  _nmHostMode = "make";
  nmHostShow("新しいリストを作る");
  try { if (typeof window.initSfReport === "function") window.initSfReport("lead"); } catch {}
  try { if (typeof srFillShare === "function") srFillShare(); } catch {}
}
async function nmMove(listId, owner) {
  if (!owner) return;
  const unassign = owner === "__unassign__";
  const st = $("nmOpSt"); if (st) st.textContent = unassign ? "その他（未割り当て）にしています…" : "移しています…";
  try {
    const body = unassign ? { unassign: true } : { owner, reassign: true };
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/owner`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error();
    await nmFetch(); nmRenderRoot(); const s = $("nmOpSt"); if (s) s.textContent = unassign ? "その他へ移しました" : "移しました";
  } catch { const s = $("nmOpSt"); if (s) s.textContent = "移せませんでした（権限がないか、通信に失敗しました）"; }
}
async function nmRename(listId, name) {
  const nn = prompt("新しいリスト名を入れてください。", name || "");
  if (nn == null) return;
  const nm = String(nn).trim(); if (!nm || nm === name) return;
  const st = $("nmOpSt"); if (st) st.textContent = "名前を変えています…";
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/name`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: nm }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    await nmFetch(); nmRenderRoot();
    const s = $("nmOpSt"); if (s) s.textContent = "名前を変えました";
  } catch (e) { const s = $("nmOpSt"); if (s) s.textContent = "変えられませんでした（" + (e.message || "権限がないか通信に失敗") + "）"; }
}
async function nmDelete(listId, name) {
  if (!confirm(`「${name}」を削除します。\nこのリストとkincall上の記録が消えます（もとのSalesforceのリードは残ります）。\n※他の人にも配っているリストは、その人のぶんは残ります。\n\n取り消せません。よろしいですか？`)) return;
  const st = $("nmOpSt"); if (st) st.textContent = "削除しています…";
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    await nmFetch(); nmRenderRoot();
    const s = $("nmOpSt"); if (s) s.textContent = d.他人のぶんは残した ? `自分のぶん ${d.外した || 0} 件を外しました（他の人のぶんは残しました）` : "削除しました";
  } catch (e) { const s = $("nmOpSt"); if (s) s.textContent = "削除できませんでした（" + (e.message || "権限がないか通信に失敗") + "）"; }
}
async function nmUnhide(listId, name) {
  const st = $("nmOpSt"); if (st) st.textContent = "表示に戻しています…";
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/hidden`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: false }) });
    if (!r.ok) throw new Error();
    await nmFetch(); nmRenderRoot(); const s2 = $("nmOpSt"); if (s2) s2.textContent = `「${name}」を表示に戻しました（かける画面にも出ます）`;
  } catch { const s2 = $("nmOpSt"); if (s2) s2.textContent = "できませんでした（権限がないか、通信に失敗しました）"; }
}
// 架電履歴を見せない（履歴なしにする）リスト
let _nmHideHist = new Set();
async function nmFetchHideHist() { try { const d = await (await fetch("/api/calls/hide-history-lists")).json(); _nmHideHist = new Set((d.ids || []).map(Number)); } catch {} }
nmFetchHideHist();
async function nmHideHistory(listId, name, hide) {
  if (hide && !confirm(`「${name}」の架電履歴を見せないようにします。\nかける画面では、ほかの人の架電履歴を出さず、自分がかけた履歴だけを出します（最終架電日・最終ステータスは出します。記録は今までどおり残ります）。よろしいですか？`)) return;
  const st = $("nmOpSt"); if (st) st.textContent = "変えています…";
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/hide-history`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hide }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "");
    await nmFetchHideHist(); nmRenderRoot();
    const s2 = $("nmOpSt"); if (s2) s2.textContent = hide ? `「${name}」は架電履歴を見せない（履歴なし）にしました` : `「${name}」の架電履歴を見せるようにしました`;
  } catch (e) { const s2 = $("nmOpSt"); if (s2) s2.textContent = "できませんでした（" + (e.message || "権限がないか通信に失敗") + "）"; }
}
async function nmHide(listId, name) {
  if (!confirm(`「${name}」を非表示にします。よろしいですか？\n（もとのSalesforceのリードは残ります）`)) return;
  const st = $("nmOpSt"); if (st) st.textContent = "非表示にしています…";
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/hidden`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) });
    if (!r.ok) throw new Error();
    await nmFetch(); nmRenderRoot(); const s = $("nmOpSt"); if (s) s.textContent = "非表示にしました";
  } catch { const s = $("nmOpSt"); if (s) s.textContent = "できませんでした（権限がないか、通信に失敗しました）"; }
}

async function asLoad() {
  const box = $("asCards");
  if (!box) return;
  box.classList.remove("kc-lists-grid");
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const d = await (await fetch("/api/calls/members")).json();
    const items = (d.items || []).filter((x) => !EX_OWNERS.includes(String(x.email || "").toLowerCase()));
    if (!items.length) {
      box.innerHTML = '<div class="empty-state">メンバーがいません。設定→メンバー管理で追加してください。</div>';
      return;
    }
    // 並び（消した・足した）はサーバーが決めて返してくれる。全員が同じ並びになる。
    const v = d["表示"] || {};
    memberView = {
      hidden: new Set((v["消した"] || []).map((x) => String(x).toLowerCase())),
      extra: new Set((v["足した"] || []).map((x) => String(x).toLowerCase())),
    };
    const 変えられる = d["変えられる"] !== false;
    const 候補 = d["候補"] || [];
    const shown = items;
    const shownKeys = new Set(shown.map((m) => String(m.email || "").toLowerCase()));
    const addable = 候補.filter((c) => !shownKeys.has(String(c.email || "").toLowerCase()));

    box.classList.remove("kc-lists-grid");   // 親が格子だと1列になるので外す
    const _toggle = `<div class="kc-view-toggle"><button type="button" class="kc-vt${asView === "member" ? " active" : ""}" data-view="member">メンバー別</button><button type="button" class="kc-vt${asView === "group" ? " active" : ""}" data-view="group">グループ別</button></div>`;
    // グループ別ビュー：グループのカードを出し、押すとそのグループのリスト一覧へ
    if (asView === "group") {
      const gs = Array.isArray(GROUPS) ? GROUPS : [];
      box.innerHTML = _toggle +
        (gs.length
          ? '<div class="kc-mem-grid">' + gs.map((g) => `<div class="kc-mem-card kc-grp-card" data-gid="${g.id}" data-gname="${esc(g.name)}"><span class="kc-mem-name">${esc(g.name)}</span></div>`).join("") + "</div>"
          : '<div class="empty-state">グループがありません。下の「グループを作る」で作れます。</div>') +
        '<div class="kc-grp-box" id="kcGrpBox"></div>';
      renderGroups();
      box.querySelectorAll(".kc-grp-card").forEach((c) => c.addEventListener("click", () => asLoadGroup(c.dataset.gid, c.dataset.gname)));
      box.querySelectorAll(".kc-vt").forEach((b) => b.addEventListener("click", () => { asView = b.dataset.view; asLoad(); }));
      return;
    }
    box.innerHTML = _toggle +
      '<div class="kc-mem-grid">' + shown.map((m) => `
        <div class="kc-mem-card" data-email="${esc(m.email)}" data-name="${esc(m.name)}">
          ${変えられる ? `<button type="button" class="kc-mem-hide" data-hide="${esc(m.email)}" title="このカードを消す" aria-label="消す">✕</button>` : ""}
          <span class="kc-mem-name">${esc(m.name)}</span>
        </div>`).join("") +
        (addable.length && 変えられる ? '<div class="kc-mem-card kc-mem-add" id="kcAddCard"><span class="kc-mem-name">＋ メンバーを足す</span></div>' : "") +
        '<div class="kc-mem-card kc-mem-special" data-special="archive"><span class="kc-mem-name">🗄 アーカイブ</span></div>' +
        '<div class="kc-mem-card kc-mem-special" data-special="recycle"><span class="kc-mem-name">リサイクル</span></div>' +
      '</div>' +
      '<div class="kc-mem-pick" id="kcPick" hidden></div>' +
      '<div class="kc-grp-box" id="kcGrpBox"></div>';
    renderGroups();
    box.querySelectorAll(".kc-vt").forEach((b) => b.addEventListener("click", () => { asView = b.dataset.view; asLoad(); }));

    // 「＋ メンバーを足す」でカードを増やせる
    const addCard = $("kcAddCard");
    if (addCard) addCard.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const pick = $("kcPick");
      if (!pick) return;
      pick.hidden = false;
      pick.innerHTML = '<div class="kc-mem-pick-h">足したい人を押してください</div>' +
        addable.map((c) => `<button type="button" class="kc-mem-pick-b" data-add="${esc(c.email)}">${esc(c.name)}</button>`).join("");
      pick.querySelectorAll("[data-add]").forEach((b) =>
        b.addEventListener("click", async () => {
          const k = String(b.dataset.add || "").toLowerCase();
          memberView.extra.add(k);
          memberView.hidden.delete(k);
          await saveMemberView();
          asLoad();
        }));
    });

    box.querySelectorAll(".kc-mem-card").forEach((c) => {
      if (c.id === "kcAddCard") return;   // 「＋」は追加用なので開かない
      if (c.dataset.special) return;      // アーカイブ/リサイクルは下で個別に配線
      c.addEventListener("click", () => asLoadMember(c.dataset.email, c.dataset.name));
    });
    box.querySelectorAll(".kc-mem-special").forEach((c) =>
      c.addEventListener("click", () => openStageCard(c.dataset.special, c.dataset.special === "archive" ? "アーカイブ" : "リサイクル")));
    box.querySelectorAll(".kc-mem-hide").forEach((b) =>
      b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const k = String(b.dataset.hide || "").toLowerCase();
        memberView.hidden.add(k);
        memberView.extra.delete(k);
        await saveMemberView();
        asLoad();
      }));

  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// クロスリードに変えられなかったリードの窓：入力規則で止まった項目は、その場で値を入れて直せる
function showCrossFails(fails) {
  const by = new Map(); for (const f of fails) { if (!by.has(f.why)) by.set(f.why, []); by.get(f.why).push(f); }
  const groups = [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  const m = openModal(`クロスリードに変えられなかったリード（${fails.length}件）`, `<div style="font-size:13px;line-height:1.6">
    ${groups.map(([why, list], gi) => `<div style="margin:10px 0;padding-bottom:8px;border-bottom:1px dashed #e6ece9"><b>${esc(why)}</b>（${list.length}件）
      <div class="note" style="margin-top:2px">${list.slice(0, 15).map((f) => esc(f.company || f.id)).join("、")}${list.length > 15 ? ` ほか${list.length - 15}件` : ""}</div>
      ${(list[0].fields || []).length ? `<div data-fix="${gi}" style="margin-top:6px"><span class="note">項目の値を読み込んでいます…</span></div>` : ""}</div>`).join("")}
    <p class="note" style="margin-top:10px">入力規則で止まったものは、止まった項目に値を入れて「入れてクロスに変える」を押すと、その値をSalesforceに入れてからクロスリードに変えます。</p></div>`);
  groups.forEach(async ([why, list], gi) => {
    const box = m.el.querySelector(`[data-fix="${gi}"]`); if (!box) return;
    const fs = list[0].fields || [];
    const defs = [];
    for (const name of fs) { try { const d = await (await fetch(`/api/calls/sf-lead-field?field=${encodeURIComponent(name)}`)).json(); if (d.ok) defs.push(d); } catch {} }
    if (!defs.length) { box.innerHTML = `<span class="note">この項目はkinbotからは入れられません。Salesforceで直してください。</span>`; return; }
    box.innerHTML = defs.map((d) => `<label style="display:flex;gap:8px;align-items:center;margin:4px 0"><span style="min-width:110px">${esc(d.label)}</span>${d.options.length
      ? `<select data-ff="${esc(d.name)}" class="kc-input" style="width:auto"><option value="">選んでください</option>${d.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select>`
      : `<input data-ff="${esc(d.name)}" class="kc-input" style="width:220px">`}</label>`).join("")
      + `<button type="button" class="btn" data-go style="margin-top:6px">入れてクロスに変える（${list.length}件）</button><span class="note" data-st style="margin-left:8px"></span>`;
    box.querySelector("[data-go]").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget; const st = box.querySelector("[data-st]");
      const fields = {}; box.querySelectorAll("[data-ff]").forEach((el) => { if (el.value) fields[el.dataset.ff] = el.value; });
      if (!Object.keys(fields).length) { st.textContent = "値を入れてください"; return; }
      btn.disabled = true; let ok = 0; const ng = [];
      for (const f of list) {
        st.textContent = `直しています… ${ok + ng.length + 1}/${list.length}`;
        try { const r = await fetch("/api/calls/sf-lead-to-cross", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ leadId: f.id, fields }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error); ok++; }
        catch (e) { ng.push(`${f.company || f.id}：${e.message}`); }
      }
      st.textContent = `クロスに変えました：${ok}件${ng.length ? `／できなかった：${ng.join("　")}` : ""}`;
      btn.disabled = false;
    });
  });
}
// 絞り込んだ分の「最終架電日・最終ステータス・最終フェーズ・履歴」を白紙にする（2026-11-27 田中さん）
//   画面に出さないだけで、架電の記録と SF の活動は消さない（分析にはそのまま使える）
async function edBlankHistory() {
  const st = $("edSt"); const rows = edFiltered(); if (!rows.length) return;
  if (!confirm(`絞り込んだ ${rows.length}件の「最終架電日・最終ステータス・最終フェーズ・履歴」を白紙にします。\n架電の記録と Salesforce の活動は消さずに残すので、分析はそのままできます。\nよろしいですか？`)) return;
  const btn = $("edBlank"); btn.disabled = true;
  try {
    const r = await fetch("/api/calls/targets/blank", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: rows.map((x) => x.id) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "白紙にできませんでした");
    if (st) st.textContent = `${d.n}件を白紙にしました（記録は残っています）`;
    orgLoadEdit(_edCurIds);
  } catch (e) { if (st) st.textContent = e.message; }
  finally { btn.disabled = false; }
}
// リスト編集の「SFと紐づける」（2026-11-27 田中さん）：開いているリストの、まだSFに結びついていない架電先を
//   会社名でSFのリードに結びつけ（無ければ作る）、続けてSFの最新の状態（ステータス・ステージなど）を反映する。リスト管理の「SFと連携」と同じ処理
async function edLinkSf() {
  const btn = $("edLinkSf"); const st = $("edSt");
  const ids = _edCurIds.filter((x) => /^\d+$/.test(x));
  if (!ids.length) { if (st) st.textContent = "まとめの一覧（ステージ別など）では使えません。リストを開いてから押してください"; return; }
  if (!confirm(`開いている ${ids.length} 本のリストで、まだSalesforceに結びついていない架電先を、会社名でSFのリードに結びつけます。\n見つからないものは、SFにリードを新しく作ります。\n終わったら、SFの最新の状態（ステータス・ステージなど）も反映します。\nよろしいですか？`)) return;
  const orig = btn.textContent; btn.disabled = true;
  let 見 = 0, 作 = 0, 反映 = 0; const fails = [];
  try {
    for (let i = 0; i < ids.length; i++) {
      const pre = ids.length > 1 ? `${i + 1}/${ids.length}本目 ` : "";
      const r = await runToSfLoop(ids[i], (p) => { btn.textContent = `${pre}紐づけ中… 残り${p.残り}件`; if (st) st.textContent = `${pre}結びつけ ${見 + p.見}件／新規作成 ${作 + p.作}件${p.失 ? `／失敗 ${fails.length + p.失}件` : ""}`; });
      見 += r.見; 作 += r.作; fails.push(...r.fails);
      btn.textContent = `${pre}SFの状態を反映中…`;
      const rf = await (await fetch(`/api/calls/lists/${encodeURIComponent(ids[i])}/refresh-sf`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json().catch(() => ({}));
      反映 += Number((rf && rf["反映"]) || 0);
    }
    if (st) st.textContent = `SFと紐づけました：結びつけ ${見}件／新規作成 ${作}件${fails.length ? `／失敗 ${fails.length}件` : ""}／状態を反映 ${反映}件`;
    showSfFails(fails);
    orgLoadEdit(_edCurIds);   // ステージ・架電状態・最終架電日などを読み直す
  } catch (e) { if (st) st.textContent = "SFと紐づけられませんでした：" + e.message; }
  finally { btn.disabled = false; btn.textContent = orig; }
}
// SFと連携（未連携の架電先をSFのリードに結びつける）を少しずつくり返す。一度失敗した架電先は飛ばし、最後に理由を窓で出す
async function runToSfLoop(listId, onProgress) {
  let 見 = 0, 作 = 0, 回 = 0;
  const fails = [];
  while (true) {
    回++;
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/to-sf`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limit: 20, skip: fails.map((x) => x.id) }),
    });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(d.error || "連携できませんでした");
    見 += d["見つかった"] || 0; 作 += d["新しく作った"] || 0; fails.push(...(d.failed || []));
    if (onProgress) onProgress({ 見, 作, 失: fails.length, 残り: d["残り"] });
    if (d.done || 回 > 2000 || (!(d["見つかった"] || 0) && !(d["新しく作った"] || 0) && !(d.failed || []).length)) break;
  }
  return { 見, 作, fails };
}
function showSfFails(fails, title = "SFに結びつけられなかった架電先") {
  if (!fails || !fails.length) return;
  const by = new Map(); for (const f of fails) { if (!by.has(f.why)) by.set(f.why, []); by.get(f.why).push(f.company || `#${f.id}`); }
  const html = [...by.entries()].sort((a, b) => b[1].length - a[1].length)
    .map(([why, cos]) => `<div style="margin:8px 0"><b>${esc(why)}</b>（${cos.length}件）<div class="note" style="margin-top:2px">${cos.slice(0, 15).map(esc).join("、")}${cos.length > 15 ? ` ほか${cos.length - 15}件` : ""}</div></div>`).join("");
  openModal(`${title}（${fails.length}件）`, `<div style="font-size:13px;line-height:1.6">${html}<p class="note" style="margin-top:10px">ここに出た架電先は、まだSFに結びついていません。理由を見て、SFで直すか、会社名を直してからもう一度「SFと連携」を押してください。</p></div>`);
}
// 第2階層：あるメンバーのリスト一覧（今までのカード表示）
// 今あるリストを、少しずつSalesforceに反映する（大量でも止まらないよう繰り返し呼ぶ）
async function runToSf(listId, listName, btn) {
  if (!confirm(`「${listName}」の中で、まだSalesforceに載っていない架電先を、SFに反映します。\n（会社名でクロスリードを探し、無ければ作って結びつけます）\nよろしいですか？`)) return;
  const orig = btn.textContent;
  btn.disabled = true;
  try {
    const { 見, 作, fails } = await runToSfLoop(listId, (p) => { btn.textContent = `反映中… 残り${p.残り}件（見つかった${p.見}／作成${p.作}${p.失 ? `／失敗${p.失}` : ""}）`; });
    const 失 = fails.length;
    btn.textContent = `SFに反映しました（見つかった${見}／作成${作}${失 ? `／失敗${失}` : ""}）`;
    showSfFails(fails);
  } catch (e) {
    btn.textContent = "失敗：" + e.message;
  } finally {
    setTimeout(() => { btn.disabled = false; btn.textContent = orig; }, 4000);
  }
}

// 記録モーダルの「断り理由タグ」を recycle_rules で埋める（温度付き）。取れなくても記録は可能。
let _recycleTags = null;
async function fillRejectTags(sel, current) {
  if (!sel) return;
  try {
    if (!_recycleTags) {
      const d = await (await fetch("/api/calls/recycle-rules")).json();
      _recycleTags = (d.rules || []).map((r) => ({ tag: r.tag, temperature: r.temperature }));
    }
    for (const r of _recycleTags) sel.appendChild(new Option(`${r.tag}（温度${r.temperature || "-"}）`, r.tag));
    if (current && !_recycleTags.some((r) => r.tag === current)) sel.appendChild(new Option(current, current));
    sel.value = current || "";
  } catch { /* タグが取れなくても記録はできる */ }
}

// 選んだ架電先を、他の（既存の）リストへそのまま移す窓
// 全メンバーから探した表で、同じ会社（会社名か電話が同じ）が2件以上あれば、1つにまとめるボタンを出す（2026-12-14 田中さん）
//   残すのは最終架電がいちばん新しいリード
function kcMergeBar(items) {
  const key = (x) => String(x.company || "").normalize("NFKC").replace(/[\s　]/g, "").replace(/株式会社|（株）|\(株\)|㈱|有限会社|合同会社/g, "");
  const groups = new Map();
  for (const x of (items || [])) { const k = key(x); if (!k) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const dup = [...groups.values()].filter((a) => a.length > 1);
  if (!dup.length) return "";
  const t = (x) => (x["最終日時"] ? new Date(x["最終日時"]).getTime() : 0);
  return dup.map((a) => {
    const keep = [...a].sort((p, q) => t(q) - t(p))[0];
    return `<div class="kc-mg"><span>${esc(keep.company || "")} が ${a.length}件あります。最終架電が新しい「${esc(keep.list_name || "")}」${keep["最終日時"] ? "（" + esc(lastCallLabel(keep["最終日時"])) + "）" : ""}のリードに履歴をまとめます。</span>
      <button type="button" class="kc-btn" data-merge="${a.map((x) => x.id).join(",")}">1つにまとめる</button><span class="kc-mg-st"></span></div>`;
  }).join("");
}
// 移し先のリストを、リスト管理の種類（新卒リスト・クロスリスト・過去失注リスト…）ごとにまとめた選択肢（2026-12-14 田中さん）
var _ahByOwner = null;
function kcListOptsByKind(ls, curId) {
  //   一つひとつのリストは出さず、種類（新卒リスト・フロッグリスト…）を1つずつ出す（2026-12-14 田中さん「新卒リストは新卒リストで一つに」）
  //   入れ先はその種類の代表のリスト：名前が種類の名前で始まるもの（例：新卒リスト - 阿部将輝）→ 無ければいちばん件数の多いもの
  const by = new Map(NM_LIST_KINDS.map((k) => [k[0], []]));
  for (const l of (ls || [])) { if (l.closed || l.hidden) continue; (by.get(nmKindOf(l)) || by.get("未分類リスト")).push(l); }
  const n = (l) => Number(l["件数"] || 0);
  const nm = (l) => String(l.name || "").normalize("NFKC").replace(/[\s　]/g, "");
  return [...by.entries()].filter(([, a]) => a.length).map(([k, a]) => {
    const pool = a.filter((l) => String(l.id) !== String(curId || "")); if (!pool.length) return "";
    const rep = pool.find((l) => nm(l).startsWith(k)) || [...pool].sort((x, y) => n(y) - n(x))[0];
    const total = a.reduce((t, l) => t + n(l), 0);
    return `<option value="${rep.id}">${esc(k)}（${a.length}リスト・${total.toLocaleString()}件）</option>`;
  }).join("");
}
async function openMoveTargets(ids) {
  const idList = (ids || []).map(String).filter(Boolean);
  if (!idList.length) return;
  const m = openModal(`選んだ ${idList.length}件 を他のリストへ移す`, `
    <div class="kc-move">
      <p class="note">選んだ架電先を、下で選んだ<b>既存のリスト</b>へそのまま移します（コピーではなく移動。元のリストからは外れます）。担当は、移行先リストの持ち主に付け替わります。</p>
      <label style="display:block;font-size:13px;margin:6px 0">① 誰の
        <select id="kcMoveWho" style="display:block;width:100%;margin-top:4px;border:1px solid #e6ece9;border-radius:8px;padding:6px 8px;font-size:13px">
          <option value="">読み込んでいます…</option>
        </select>
      </label>
      <label style="display:block;font-size:13px;margin:6px 0">② どのリストへ
        <select id="kcMoveList" style="display:block;width:100%;margin-top:4px;border:1px solid #e6ece9;border-radius:8px;padding:6px 8px;font-size:13px">
          <option value="">先に「誰の」を選んでください</option>
        </select>
      </label>
      <div class="kc-modal-foot">
        <button type="button" class="btn" id="kcMoveRun">このリストへ移す</button>
        <span class="rev-status" id="kcMoveSt"></span>
      </div>
    </div>`, { wide: true });
  try {
    const [d, mm] = await Promise.all([
      fetch("/api/calls/lists/all").then((r) => r.json()),
      fetch("/api/calls/members").then((r) => r.json()).catch(() => ({ items: [] })),
    ]);
    const lists = ((d && d.items) || []).filter((l) => String(l.id) !== String(listId));
    const names = {}; for (const u of (mm.items || [])) names[String(u.email || "").toLowerCase()] = u.name || u.email;
    const ownerOf = (l) => String(l["持ち主"] || l.owner || "").toLowerCase();
    // ① 誰の：リストを持っている人（多い順）＋未割り当て
    const byOwner = new Map();
    for (const l of lists) { const o = ownerOf(l); byOwner.set(o, (byOwner.get(o) || 0) + 1); }
    const who = m.el.querySelector("#kcMoveWho"), sel = m.el.querySelector("#kcMoveList");
    who.innerHTML = `<option value="">選んでください</option>` +
      [...byOwner.entries()].sort((a, b) => (a[0] === "") - (b[0] === "") || String(names[a[0]] || a[0]).localeCompare(String(names[b[0]] || b[0]), "ja"))
        .map(([o, n]) => `<option value="${esc(o)}">${esc(o ? (names[o] || o.split("@")[0]) : "未割り当て（持ち主なし）")}（${n}リスト）</option>`).join("");
    who.addEventListener("change", () => {
      const o = who.value;
      const mine = lists.filter((l) => ownerOf(l) === o).sort((a, b) => String(a.name).localeCompare(String(b.name), "ja"));
      sel.innerHTML = who.value === "" && !mine.length ? `<option value="">先に「誰の」を選んでください</option>` :
        `<option value="">選んでください</option>` + kcListOptsByKind(mine);
    });
  } catch { m.el.querySelector("#kcMoveWho").innerHTML = `<option value="">読み込めませんでした</option>`; }

  m.el.querySelector("#kcMoveRun").addEventListener("click", async () => {
    const st = m.el.querySelector("#kcMoveSt");
    const toListId = parseInt(m.el.querySelector("#kcMoveList").value, 10) || 0;
    if (!toListId) { st.textContent = "移行先のリストを選んでください"; return; }
    st.textContent = "移しています…";
    try {
      const r = await fetch("/api/calls/targets/move", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: idList, toListId }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "移せませんでした");
      st.textContent = `${d.moved || 0}件を移しました`;
      selectedIds.clear();
      setTimeout(() => { m.close(); loadTable(); loadLists(); }, 1000);
    } catch (e) { st.textContent = "失敗：" + e.message; }
  });
}

// リストの架電先を、他のメンバーへランダムに割り振り直す窓
async function openRedistribute(listId, listName, backEmail, backName, onDone) {
  const m = openModal(`他のメンバーに割り振る：${listName || ""}`, `
    <div class="kc-redist">
      <p class="note">このリストの未架電の架電先を、選んだメンバーの<b>すでにあるリスト</b>へ割り振ります（そのメンバーがリストを持っていなければ、新しいリストを作ります）。<b>入れた件数のぶんだけ</b>移り、余りは元のリスト（このリストの持ち主）に残します。件数を入れなかった人がいれば、その人が余りを受け取ります。</p>
      <div class="kc-quick" id="kcRdMembers"><span class="note">メンバーを読み込んでいます…</span></div>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:8px">
        <input type="checkbox" id="kcRdAll" /> 架電済みも含めて割り振り直す
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px">
        <input type="checkbox" id="kcRdJudge" /> ジャッジのリードも割り振る（既定は除く：元の担当のまま残す）
      </label>
      <div class="kc-modal-foot">
        <button type="button" class="btn kc-outline" id="kcRdDry">まず試算する</button>
        <button type="button" class="btn" id="kcRdRun">この人たちに割り振る</button>
        <span class="rev-status" id="kcRdSt"></span>
      </div>
      <div id="kcRdPrev" class="note" style="margin-top:6px"></div>
    </div>`, { wide: true });

  try {
    const d = await (await fetch("/api/calls/members")).json();
    const items = (d && d.items) || [];
    m.el.querySelector("#kcRdMembers").innerHTML = items.map((x) =>
      `<div class="kc-plan-row" data-email="${esc(x.email)}" data-name="${esc(x.name)}">
         <button type="button" class="kc-share-b kc-plan-name">${esc(x.name)}</button>
         <input type="number" class="kc-plan-n" min="0" placeholder="件数" />
         <select class="kc-plan-list" title="この人のどのリストへ入れるか"><option value="">追加先を選ぶ…</option></select>
       </div>`).join("");
    m.el.querySelectorAll("#kcRdMembers .kc-plan-row").forEach((row) => {
      row.querySelector(".kc-plan-name").addEventListener("click", async () => {
        row.classList.toggle("on");
        row.querySelector(".kc-plan-name").classList.toggle("on", row.classList.contains("on"));
        const sel = row.querySelector(".kc-plan-list");
        if (row.classList.contains("on") && sel && !sel.dataset.loaded) {
          sel.dataset.loaded = "1";
          try {
            const dd = await (await fetch("/api/calls/lists?member=" + encodeURIComponent(row.dataset.email))).json();
            const lists = (dd && dd.items) || [];
            sel.innerHTML = `<option value="">新しいリストにする</option>` +
              lists.map((l) => `<option value="${l.id}">${esc(l.name)}（${l["全部"]}件）</option>`).join("");
          } catch { sel.innerHTML = `<option value="">新しいリストにする</option>`; }
        }
      });
    });
  } catch { m.el.querySelector("#kcRdMembers").innerHTML = '<span class="note">読み込めませんでした</span>'; }

  const 実行 = async (dryRun) => {
    const st = m.el.querySelector("#kcRdSt");
    const base = String(listName || "リスト").split(" - ")[0];
    const rows2 = [...m.el.querySelectorAll("#kcRdMembers .kc-plan-row.on")].map((r) => ({
      email: r.dataset.email, count: parseInt((r.querySelector(".kc-plan-n") || {}).value, 10) || 0,
      toListId: parseInt((r.querySelector(".kc-plan-list") || {}).value, 10) || 0,
      listName: `${base} - ${r.dataset.name || r.dataset.email.split("@")[0]}`,
    }));
    if (!rows2.length) { st.textContent = "割り振るメンバーを選んでください"; return; }
    st.textContent = dryRun ? "試算しています…" : "割り振っています…";
    try {
      const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/redistribute`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ members: rows2, onlyPending: !m.el.querySelector("#kcRdAll").checked, includeJudge: !!m.el.querySelector("#kcRdJudge").checked, dryRun }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "できませんでした");
      const nameOf = (e) => e.split("@")[0];
      const 内訳 = Object.entries(d.byMember || {}).map(([e, n]) => `${nameOf(e)} ${n}件`).join("／");
      const jTxt = d["ジャッジ除外"] ? `／ジャッジ ${d["ジャッジ除外"]}件は移しません` : "";
      if (dryRun) {
        st.textContent = "";
        m.el.querySelector("#kcRdPrev").innerHTML =
          `試算：${esc(内訳)}${d.残した ? `／元のリストに残す ${d.残した}件` : ""}${esc(jTxt)}<br>（対象 ${d.total}件中 ${d.割り振った}件を移します）よければ「この人たちに割り振る」を押してください。`;
      } else {
        st.textContent = `${内訳}${d.残した ? `／元に残し ${d.残した}件` : ""}${jTxt} を分けました`;
        setTimeout(() => { m.close(); if (backEmail) asLoadMember(backEmail, backName); else if (typeof onDone === "function") onDone(); }, 1800);
      }
    } catch (e) { st.textContent = "失敗：" + e.message; }
  };
  m.el.querySelector("#kcRdDry").addEventListener("click", () => 実行(true));
  m.el.querySelector("#kcRdRun").addEventListener("click", () => 実行(false));
}

// このリストに追加する：リスト作成タブへ切り替えて、追加先を覚えておく。
// SFレポート／CSVのどちらから読み込んでも、この既存リストに足す（全リスト重複除外・
// クロス商談あり除外・ジャッジ以外は中澤所有への付け替え、はサーバ側でそのまま効く）。
function goAppendToList(id, name) {
  appendTarget = { id, name };
  window.__kcAppend = { id, name };
  // 「管理」タブへ移り、その中で作成UIを開いて追記する
  const nmTab = document.querySelector('.kc-ptab[data-ls="newmanage"]');
  if (nmTab) nmTab.click();
  if (typeof nmGoMake === "function") nmGoMake();
  renderAppendBanner();
  const host = document.getElementById("nmEditHost");
  if (host && host.scrollIntoView) host.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderAppendBanner() {
  kcPlannedUi();
  const pane = document.getElementById("mkShared") || document.querySelector('[data-ls-pane="make"]');
  if (!pane) return;
  let bar = document.getElementById("kcAppendBar");
  if (appendTarget) {
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "kcAppendBar";
      bar.className = "kc-append-bar";
      pane.insertBefore(bar, pane.firstChild);
    }
    bar.innerHTML =
      `このリストに追加します：<b>${esc(appendTarget.name)}</b>` +
      `<button type="button" id="kcAppendClear">やめる（新しいリストを作る）</button>`;
    const c = document.getElementById("kcAppendClear");
    if (c) c.onclick = () => { appendTarget = null; window.__kcAppend = null; renderAppendBanner(); };
  } else if (bar) {
    bar.remove();
  }
}

// リストのグループ（中途リスト・新卒リストなど）を作る・直す・消す
async function renderGroups() {
  const box = document.getElementById("kcGrpBox"); if (!box) return;
  await loadGroups();
  box.innerHTML =
    '<div class="kc-grp-h">リストのグループ</div>' +
    '<div class="kc-grp-list">' +
    GROUPS.map((g) => `<span class="kc-grp-chip" data-id="${g.id}" title="${esc(g["リスト名"] || "まだリストが入っていません")}">${esc(g.name)}<i>${g["リスト数"] || 0}</i>` +
      `<button type="button" class="kc-grp-ren" data-id="${g.id}" title="名前を変える">✎</button>` +
      `<button type="button" class="kc-grp-del" data-id="${g.id}" title="消す">✕</button></span>`).join("") +
    '<button type="button" class="kc-grp-add" id="kcGrpAdd">＋ グループを作る</button>' +
    '</div>' +
    '<div class="note">グループを作って、各リストのカードで選ぶと、実績がグループごとにまとまります。数字は入っているリストの数（カーソルを合わせるとリスト名が出ます）。</div>' +
    (GROUPS.some((g) => (g["リスト数"] || 0) > 0)
      ? '<div class="kc-grp-detail">' + GROUPS.filter((g) => (g["リスト数"] || 0) > 0).map((g) =>
          `<div class="kc-grp-line"><b>${esc(g.name)}</b>：${esc(g["リスト名"] || "")}</div>`).join("") + '</div>'
      : "");
  const add = document.getElementById("kcGrpAdd");
  if (add) add.addEventListener("click", async () => {
    const name = prompt("グループの名前（例：中途リスト／新卒リスト）");
    if (!name) return;
    await fetch("/api/calls/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    renderGroups();
  });
  box.querySelectorAll(".kc-grp-ren").forEach((b) => b.addEventListener("click", async () => {
    const cur = GROUPS.find((g) => String(g.id) === b.dataset.id);
    const name = prompt("新しい名前", cur ? cur.name : ""); if (!name) return;
    await fetch(`/api/calls/groups/${b.dataset.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    renderGroups();
  }));
  box.querySelectorAll(".kc-grp-del").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("このグループを消します（リストは残ります）。よろしいですか？")) return;
    await fetch(`/api/calls/groups/${b.dataset.id}`, { method: "DELETE" });
    renderGroups();
  }));
}

let GROUPS = [];
async function loadGroups() {
  try { const d = await (await fetch("/api/calls/groups")).json(); GROUPS = d.items || []; } catch { GROUPS = []; }
}
// ===== 編集タブ：リストを複数選んで1つの一覧にまとめて編集 =====
let _edInit = false;
let _edLists = {};    // id -> {name, owner, group_name, group_id}
const EX_OWNERS = ["goldfly32@gmail.com"];   // メンバー一覧に出さない
let _edMembers = [];  // 所有者プルダウン用
let _edByOwner = new Map();  // owner -> lists（3ペイン）
let _edByGroup = new Map();  // group_id(または"__none__") -> lists（グループ別表示用）
let _edMode = "owner";       // ①の表示モード：owner=メンバー別／group=グループ別
let _edActive = "";          // 選択中メンバー
let _edActiveGroup = "";     // 選択中グループ（group_id または "__none__"）
let _edChosen = new Map();   // 選んだリスト id -> {name, owner}
let _edRows = [];     // まとめたリード
let _edEnrichRunning = false;   // 従業員数の繰り返し取得が動作中か
let _edEnrichStop = false;      // 途中で止めるフラグ
function _edNameOf(email) { const m = _edMembers.find((x) => String(x.email || "").toLowerCase() === String(email || "").toLowerCase()); return (m && m.name) || email || "?"; }
function _edGroupName(key) { if (key === "__none__") return "（グループなし）"; const ls = _edByGroup.get(key) || []; return (ls[0] && ls[0].group_name) || ("グループ " + key); }
function edActiveLists() { return _edMode === "group" ? (_edByGroup.get(_edActiveGroup) || []) : (_edByOwner.get(_edActive) || []); }
// 表モード：on=編集テーブルだけの全画面一覧（①②③ピッカーを隠す）／off=ピッカーに戻す
function edSetTableMode(on) {
  const set = (id, hide) => { const el = $(id); if (el) el.hidden = hide; };
  set("edIntro", on);
  set("edPane", on);
  set("edReloadRow", on);
  set("edTableHead", !on);
}
function _edBar(x) { const pct = x.全部 ? Math.round(x.残り / x.全部 * 100) : 0; const col = (x.全部 && x.残り / x.全部 >= 0.6) ? "#1d9e75" : (x.全部 && x.残り / x.全部 >= 0.25) ? "#f0b429" : "#e06b5e"; return `<div class="org-bar"><div style="width:${Math.max(4, pct)}%;background:${col}"></div></div>`; }
async function orgLoadLists() {
  const memBox = $("edMembers"); if (!memBox) return;
  edSetTableMode(false);   // 編集タブを開いた/更新したら、まず選択ピッカーを見せる
  if (!_edInit) { _edInit = true;
    if ($("edReload")) $("edReload").addEventListener("click", orgLoadLists);
    if ($("edBack")) $("edBack").addEventListener("click", () => { if (_nmHostMode === "edit") { nmExitHost(); return; } edSetTableMode(false); if ($("edTable")) $("edTable").innerHTML = ""; if ($("edFilterBar")) $("edFilterBar").hidden = true; if ($("edSt")) $("edSt").textContent = ""; });
    if ($("edGo")) $("edGo").addEventListener("click", () => {
      const ids = [..._edChosen.keys()];
      if (!ids.length) { const st = $("edSt"); if (st) st.textContent = "リストを選んでください"; return; }
      orgLoadEdit(ids);
    });
    if ($("edAll")) $("edAll").addEventListener("click", () => {
      const ls = edActiveLists();
      const allIn = ls.length && ls.every((x) => _edChosen.has(String(x.id)));
      ls.forEach((x) => { if (allIn) _edChosen.delete(String(x.id)); else _edChosen.set(String(x.id), { name: x.name, owner: x.owner }); });
      edRenderLists(); edRenderChosen();
    });
    if ($("edModeSeg")) $("edModeSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      if (_edMode === b.dataset.edmode) return;
      _edMode = b.dataset.edmode;
      $("edModeSeg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
      edRenderMembers(); edRenderLists();
    }));

    (async () => {
      try {
        const s = await (await fetch("/api/calls/enrich-status")).json();
        const el = $("edEnrichApi");
        if (el) el.innerHTML = "使える取得元： " + [
          `gBiz ${s.gbiz ? "✓" : "✗（無料・要 GBIZINFO_TOKEN）"}`,
          `Brave ${s.brave ? "✓" : "✗（要 BRAVE_API_KEY）"}`,
          `Web/Gemini ${s.gemini ? "✓" : "✗（要 GEMINI_API_KEY）"}`,
        ].join("　／　");
      } catch {}
    })();
    if ($("edEnrichEmp")) $("edEnrichEmp").addEventListener("click", () => { if (_edEnrichRunning) { _edEnrichStop = true; const b = $("edEnrichEmp"); if (b) b.textContent = "止めています…"; } else { edEnrichEmployees(); } });
    if ($("edEnrichMedia")) $("edEnrichMedia").addEventListener("click", edEnrichMedia);
    if ($("edEnrichHire")) $("edEnrichHire").addEventListener("click", edEnrichHires);
    if ($("edCsvOut")) $("edCsvOut").addEventListener("click", edExportCsv);
    if ($("edCsvIn")) $("edCsvIn").addEventListener("click", () => $("edCsvFile") && $("edCsvFile").click());
    if ($("edCsvFile")) $("edCsvFile").addEventListener("change", edImportCsv);
    if ($("edExtract")) $("edExtract").addEventListener("click", edExtract);
    if ($("edMoveBtn")) $("edMoveBtn").addEventListener("click", edMoveFiltered);
    if ($("edStageTo")) $("edStageTo").addEventListener("focus", edFillStageTo);
    if ($("edStageBtn")) $("edStageBtn").addEventListener("click", edStageFiltered);
    if ($("edIndSplit")) $("edIndSplit").addEventListener("click", edIndustrySplit);
    if ($("edLinkSf")) $("edLinkSf").addEventListener("click", edLinkSf);
    if ($("edBlank")) $("edBlank").addEventListener("click", edBlankHistory);
    if ($("edEnrichInd")) $("edEnrichInd").addEventListener("click", edEnrichIndustryBtn);
    if ($("edMoveTo")) { $("edMoveTo").addEventListener("focus", edFillMoveTo, { once: true }); kcSearchSelect($("edMoveTo"), { placeholder: "移す先のリストを探す…", onOpen: () => edFillMoveTo() }); }
    if ($("edExtractOwner")) kcSearchSelect($("edExtractOwner"), { placeholder: "抜き出し先：自分の所有" });
    if ($("edDedupe")) $("edDedupe").addEventListener("click", edDedupe);
    if ($("edDedupeAcross")) $("edDedupeAcross").addEventListener("click", edDedupeAcross);
  }
  memBox.querySelector(".ed3-body").innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    if (!Array.isArray(GROUPS) || !GROUPS.length) await loadGroups().catch(() => {});
    if (!_edMembers.length) { try { const m = await (await fetch("/api/calls/members")).json(); _edMembers = (m.items || []).filter((x) => !EX_OWNERS.includes(String(x.email || "").toLowerCase())); } catch {} }
    const d = await (await fetch("/api/calls/lists-all")).json();
    const items = d.items || [];
    _edLists = {}; for (const x of items) _edLists[x.id] = { name: x.name, owner: x.owner, group_name: x.group_name, group_id: x.group_id || null };
    _edByOwner = new Map();
    for (const x of items) { if (x.hidden) continue; const k = x.owner || "?"; if (EX_OWNERS.includes(String(k).toLowerCase())) continue; if (!_edByOwner.has(k)) _edByOwner.set(k, []); _edByOwner.get(k).push(x); }
    // グループ別（メンバーは所有者、グループはリストのグループで束ねる。goldflyは両方で除外）
    _edByGroup = new Map();
    for (const x of items) { if (x.hidden || EX_OWNERS.includes(String(x.owner || "").toLowerCase())) continue; const k = (x.group_id != null && x.group_id !== "") ? String(x.group_id) : "__none__"; if (!_edByGroup.has(k)) _edByGroup.set(k, []); _edByGroup.get(k).push(x); }
    if (!_edActive && _edByOwner.size) _edActive = [..._edByOwner.keys()][0];
    if (!_edActiveGroup && _edByGroup.size) _edActiveGroup = [..._edByGroup.keys()][0];
    edRenderMembers(); edRenderLists(); edRenderChosen();
  } catch (e) { memBox.querySelector(".ed3-body").innerHTML = '<div class="empty-state">読み込めませんでした</div>'; }
}
// ①の列を、モードに応じてメンバー／グループで描く
function edRenderMembers() {
  const memBox = $("edMembers"); if (!memBox) return;
  const body = memBox.querySelector(".ed3-body"); if (!body) return;
  if (_edMode === "group") {
    const entries = [..._edByGroup.entries()].sort((a, b) => (a[0] === "__none__") - (b[0] === "__none__") || _edGroupName(a[0]).localeCompare(_edGroupName(b[0]), "ja"));
    if (!entries.length) { body.innerHTML = '<div class="note ed3-empty">グループがありません</div>'; return; }
    if (!_edByGroup.has(_edActiveGroup)) _edActiveGroup = entries[0][0];
    body.innerHTML = entries.map(([key, ls]) => {
      const nm = _edGroupName(key);
      return `<button type="button" class="ed3-mem-item${key === _edActiveGroup ? " active" : ""}" data-group="${esc(key)}"><span class="ed3-ava">${esc(String(nm).slice(0, 1))}</span><span class="ed3-mem-name">${esc(nm)}</span><span class="ed3-mem-n">${ls.length}</span></button>`;
    }).join("");
    body.querySelectorAll(".ed3-mem-item").forEach((b) => b.addEventListener("click", () => { _edActiveGroup = b.dataset.group; body.querySelectorAll(".ed3-mem-item").forEach((x) => x.classList.toggle("active", x === b)); edRenderLists(); }));
  } else {
    const entries = [..._edByOwner.entries()];
    if (!entries.length) { body.innerHTML = '<div class="note ed3-empty">メンバーがいません</div>'; return; }
    if (!_edByOwner.has(_edActive)) _edActive = entries[0][0];
    body.innerHTML = entries.map(([owner, ls]) =>
      `<button type="button" class="ed3-mem-item${owner === _edActive ? " active" : ""}" data-owner="${esc(owner)}"><span class="ed3-ava">${esc(String(_edNameOf(owner)).slice(0, 1))}</span><span class="ed3-mem-name">${esc(_edNameOf(owner))}</span><span class="ed3-mem-n">${ls.length}</span></button>`
    ).join("");
    body.querySelectorAll(".ed3-mem-item").forEach((b) => b.addEventListener("click", () => { _edActive = b.dataset.owner; body.querySelectorAll(".ed3-mem-item").forEach((x) => x.classList.toggle("active", x === b)); edRenderLists(); }));
  }
}
function edRenderLists() {
  const box = $("edLists"); if (!box) return;
  const body = box.querySelector(".ed3-body");
  const ls = edActiveLists();
  if ($("edAll")) $("edAll").hidden = !ls.length;
  if (!ls.length) { body.innerHTML = `<div class="note ed3-empty">左で${_edMode === "group" ? "グループ" : "メンバー"}を選んでください</div>`; return; }
  body.innerHTML = ls.map((x) => {
    const on = _edChosen.has(String(x.id));
    return `<div class="ed3-lrow${on ? " on" : ""}" data-id="${x.id}">
      <span class="ed3-check">${on ? "✓" : ""}</span>
      <div class="ed3-lrow-main"><div class="ed3-lrow-name">${esc(x.name)}</div><div class="ed3-lrow-sub">残 ${x.残り} ／ 全 ${x.全部}</div></div>
      ${_edBar(x)}
    </div>`;
  }).join("");
  body.querySelectorAll(".ed3-lrow").forEach((r) => r.addEventListener("click", () => {
    const id = r.dataset.id; const x = ls.find((y) => String(y.id) === String(id));
    if (_edChosen.has(id)) _edChosen.delete(id); else _edChosen.set(id, { name: x.name, owner: x.owner });
    edRenderLists(); edRenderChosen();
  }));
}
function edRenderChosen() {
  const body = $("edChosenBody"); if (!body) return;
  const n = _edChosen.size;
  if ($("edChosenN")) $("edChosenN").textContent = n;
  if ($("edGo")) { $("edGo").disabled = n === 0; $("edGo").textContent = n ? `この ${n} 件を編集` : "選択したリストを編集"; }
  if (!n) { body.innerHTML = '<div class="note ed3-empty">リストを選ぶとここに入ります</div>'; return; }
  body.innerHTML = [..._edChosen.entries()].map(([id, v]) =>
    `<div class="ed3-chosen" data-id="${id}"><div class="ed3-chosen-main"><div class="ed3-chosen-name">${esc(v.name)}</div><div class="ed3-chosen-sub">${esc(_edNameOf(v.owner))}</div></div><button type="button" class="ed3-chosen-x" data-id="${id}" title="外す">✕</button></div>`
  ).join("");
  body.querySelectorAll(".ed3-chosen-x").forEach((b) => b.addEventListener("click", () => { _edChosen.delete(b.dataset.id); edRenderLists(); edRenderChosen(); }));
}
let _edCrosslost = false;   // クロス失注ビューか（失注日/失注理由/失注後次回アクション日の列を出す）
let _edPastLost = false;
let _edIsOldLost = false;   // 〜2026/2 の失注（CSV）の表を開いているか（表の「CSV取り込み」を新規取り込みにする）    // 過去失注グループ（DOC過去失注など）のリストの編集か（失注理由（大項目）の列を出す）
// 失注の回数（SFの失注の商談：新規・クロスとも）。null＝読んでいる途中
let _edLost = undefined;
async function edLoadLost() {
  _edLost = null;
  try {
    const items = _edRows.map((r) => ({ id: r.id, company: _edg(r, "会社名", "company"), phone: _edg(r, "電話", "電話番号", "phone") }));
    const d = await (await fetch("/api/calls/lost-counts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) })).json();
    if (d.error) throw new Error(d.error);
    _edLost = d.counts || {};
  } catch (e) { _edLost = {}; console.warn("失注の回数を読めませんでした", e.message); }
  if (typeof edRenderBody === "function") edRenderBody();
}
let _edCurIds = [];   // いま編集で開いているリスト（SFと紐づけるのに使う）
async function orgLoadEdit(listIds) {
  const tbl = $("edTable"); if (!tbl) return;
  _edCurIds = (listIds || []).map(String);
  _edCrosslost = (listIds || []).map(String).some((v) => v === "crosslost" || v === "pastlost-old");
  _edPastLost = !_edCrosslost && (listIds || []).length > 0 && (listIds || []).every((id) => /過去失注/.test(String(((_edLists && _edLists[id]) || {}).group_name || "")));
  { const ids = (listIds || []).map(String); _edNurture = ids.includes("nurture-week") ? "week" : (ids.includes("nurture-all") ? "all" : ""); }
  _edIsOldLost = (listIds || []).map(String).includes("pastlost-old");
  edSetTableMode(true);   // 表だけの全画面一覧に切り替え
  if ($("edTableTitle")) $("edTableTitle").textContent = `リスト編集（${(listIds || []).length} 件のリスト）`;
  tbl.innerHTML = '<div class="note">読み込んでいます…</div>';
  _edShowN = 500;
  const st = $("edSt"); if (st) st.textContent = "";
  try {
    // リストを1本ずつ順番に取りに行くと、たくさん選んだとき（すべてのリスト 251本など）に何分も待つので、6本ずつ同時に取りに行く（2026-11-25 田中さん「なんでこんな読み込みに時間かかる？」）
    //   並び順は選んだ順のまま。何本目まで読めたかを出す
    const got = new Array(listIds.length); let done0 = 0, next0 = 0;
    const one = async () => { while (next0 < listIds.length) { const i = next0++; const id = listIds[i];
      got[i] = await (await fetch(`/api/calls/targets?list=${encodeURIComponent(id)}&limit=20000&edit=1${_edVirtMember ? "&member=" + encodeURIComponent(_edVirtMember) : ""}`)).json();
      done0++; if (listIds.length > 3) { const nt = tbl.querySelector(".note"); if (nt) nt.textContent = `読み込んでいます… ${done0} / ${listIds.length} リスト`; } } };
    await Promise.all(Array.from({ length: Math.min(6, listIds.length) }, one));
    const all = [];
    for (let i0 = 0; i0 < listIds.length; i0++) {
      const id = listIds[i0], d = got[i0] || {};
      const meta = _edLists[id] || {};
      for (const r of (d.items || [])) { r._listId = r.listId || id; r._listName = meta.name || ""; r._owner = meta.owner || r.listOwner || ""; r._group = meta.group_name || r.listGroupName || ""; r._groupId = (meta.group_id != null && meta.group_id !== "") ? meta.group_id : (r.listGroupId || ""); all.push(r); }
    }
    _edRows = all;
    edLoadLost();
    if ($("edFilterBar")) $("edFilterBar").hidden = false;
    edFillExtractOwner();
    edRender();
  } catch (e) { tbl.innerHTML = '<div class="empty-state">読み込めませんでした</div>'; }
}
function _edg(r, ...keys) { for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== "") return String(r[k]); return ""; }
// 含むかどうか（NFKC で全角・半角をそろえ、空白・中黒を外して比べる。空白で区切った言葉は全部含むとき）
function edHas(text, q) {
  const nz = (x) => String(x || "").normalize("NFKC").toLowerCase().replace(/[\s　・]/g, "");
  const t = nz(text);
  return String(q || "").normalize("NFKC").toLowerCase().split(/[\s　]+/).filter(Boolean).every((w) => t.includes(nz(w)));
}
function edFiltered() {
  const g = _edg;
  const v = (id) => { const el = $(id); return el ? String(el.value || "").trim().toLowerCase() : ""; };
  const stg = edMselVals("edStage");   // いくつでも選べる（2026-11-04）
  const sts = $("edStatus") ? edMselVals("edStatus") : new Set();   // 架電状態は複数選べる（何も選ばなければすべて）
  const med = ($("edMedia") && $("edMedia").value) || "";
  const qCo = v("edQCompany"), qPe = v("edQPerson"), qPh = v("edQPhone"), qEm = v("edQEmail"), qCm = v("edQComment");
  const empMin = parseInt(($("edEmpMin") && $("edEmpMin").value) || "", 10);
  const empMax = parseInt(($("edEmpMax") && $("edEmpMax").value) || "", 10);
  const hasMin = Number.isFinite(empMin), hasMax = Number.isFinite(empMax);
  const dashOnly = !!($("edEmpDash") && $("edEmpDash").checked);
  return _edRows.filter((r) => {
    if (stg.size && !stg.has(g(r, "ステージ", "stage") || "（なし）")) return false;
    if (sts.size && !sts.has(g(r, "最終ステータス", "最終結果", "status") || "（なし）")) return false;
    if (qCm && !String(r["最終コメント"] || "").toLowerCase().includes(qCm)) return false;   // 最終活動コメントの絞り込み
    { const rv = $("edRank") ? edMselVals("edRank") : new Set(); if (rv.size && !rv.has(r["リサイクルランク"] || "（なし）")) return false; }   // リサイクルのランク
    { const iv = $("edInd") ? edMselVals("edInd") : new Set(); if (iv.size && !iv.has(String(g(r, "業種", "industry") || "").trim() || "（空）")) return false; }
    // 失注回数：下限〜上限（どちらかだけでもよい）。SFに失注が無い（空白の）会社は0回として数える
    { const lo = parseInt(($("edLostMin") && $("edLostMin").value) || "", 10), hi = parseInt(($("edLostMax") && $("edLostMax").value) || "", 10);
      if ((Number.isFinite(lo) || Number.isFinite(hi)) && _edLost) { const n0 = ((_edLost[r.id] || {}).total) || 0; if (Number.isFinite(lo) && n0 < lo) return false; if (Number.isFinite(hi) && n0 > hi) return false; } }
    // 失注回数を 新規・クロス でも、それぞれ下限〜上限で絞る（2026-11-11 田中さん）
    for (const [k, a, b] of [["新規", "edLostNMin", "edLostNMax"], ["クロス", "edLostCMin", "edLostCMax"]]) {
      const lo = parseInt(($(a) && $(a).value) || "", 10), hi = parseInt(($(b) && $(b).value) || "", 10);
      if ((Number.isFinite(lo) || Number.isFinite(hi)) && _edLost) { const n0 = ((_edLost[r.id] || {})[k]) || 0; if (Number.isFinite(lo) && n0 < lo) return false; if (Number.isFinite(hi) && n0 > hi) return false; }
    }
    if (_edPastLost) { const pr = edMselVals("edPlReason"); if (pr.size && !pr.has(edLossBig(r) || "（なし）")) return false; }
    if (med && !g(r, "媒体掲載", "media_tags").includes(med)) return false;
    // 文字列を含むもので絞る（全角・半角・大文字小文字・空白のちがいは気にしない。空白で区切ると、全部を含むもの）（2026-10-30）
    if (qCo && !edHas(g(r, "会社名", "company"), qCo)) return false;
    { const qi = v("edQInd"); if (qi && !edHas(g(r, "業種", "industry"), qi)) return false; }
    if (qPe && !edHas(g(r, "担当者", "person"), qPe)) return false;
    if (qPh && !String(g(r, "電話", "電話番号", "phone")).replace(/\D/g, "").includes(qPh.replace(/\D/g, "")) && !edHas(g(r, "電話", "電話番号", "phone"), qPh)) return false;
    if (qEm && !g(r, "メール", "メールアドレス", "email").toLowerCase().includes(qEm)) return false;
    if (_edNurture) {
      { const nd = r["次回予定"] ? new Date(r["次回予定"]) : null; const ymd = nd && !isNaN(nd) ? `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, "0")}-${String(nd.getDate()).padStart(2, "0")}` : ""; if (!edInRange(ymd, "edDNext")) return false; }
      const who = ($("edNurWho") && $("edNurWho").value) || ""; if (who && nmMemberName(r["担当メール"] || "") !== who) return false;
      const qF = v("edQFrom"); if (qF && !edListName(r).toLowerCase().includes(qF)) return false;
    }
    if (_edCrosslost) {
      // 失注理由（大項目・中項目）は、いくつでも選んで絞れる（2026-11-02）
      const lr = edMselVals("edLostReason"); if (lr.size && !lr.has(g(r, "失注理由（大項目）") || "（なし）")) return false;
      const lrm = edMselVals("edLostReasonMid"); if (lrm.size && !lrm.has(g(r, "失注理由（中項目）") || "（なし）")) return false;
      const qDt = v("edQLostDetail"); if (qDt && !String(g(r, "失注理由詳細")).toLowerCase().includes(qDt)) return false;
      if (!edInRange(normDateLoose(g(r, "失注後次回アクション日")), "edDNextAct")) return false;
      if (!edInRange(normDateLoose(g(r, "失注日")), "edDLost")) return false;
      const oo = edMselVals("edOppOwner"); if (oo.size && !oo.has(g(r, "商談所有者"))) return false;
      const cw = edMselVals("edClWho"); if (cw.size && !cw.has((r["担当メール"] ? nmMemberName(r["担当メール"]) : "（未割り当て）"))) return false;
      const cl = edMselVals("edClList"); if (cl.size && !cl.has(edListName(r) || "（不明）")) return false;
      if (_edClMode) {
        const na = String(g(r, "失注後次回アクション日")).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(na)) return false;   // 次回アクション日が無いものは今月/月別からは除外
        if (_edClMode === "now") {
          const t = new Date(); const nme = new Date(t.getFullYear(), t.getMonth() + 2, 0);
          if (new Date(na) > nme) return false;   // 翌月末まで
        } else if (/^\d{4}-\d{2}$/.test(_edClMode)) {
          if (na.slice(0, 7) !== _edClMode) return false;   // 指定した月
        }
      }
    }
    const empRaw = String(g(r, "従業員数", "employees")).trim();
    if (dashOnly) {
      if (empRaw !== "-") return false;   // 「-」（未取得）だけに絞る
    } else if (hasMin || hasMax) {
      const n = parseInt(empRaw.replace(/[^\d]/g, ""), 10);
      if (!Number.isFinite(n)) return false;   // 空欄・「-」など数値でないものは範囲指定時に外す
      if (hasMin && n < empMin) return false;
      if (hasMax && n > empMax) return false;
    }
    return true;
  });
}
async function edEnrichEmployees(mode) {
  const g = _edg;
  const st = $("edEnrichSt");
  const blanks = () => edFiltered().filter((r) => !g(r, "従業員数", "employees"));
  // 「-」（前回取れなかった印）も読み直す対象に含める
  const isTarget = (r) => { const v = String(g(r, "従業員数", "employees") || "").trim(); return v === "" || v === "-"; };
  const targetsAll = edFiltered().filter(isTarget);
  const dashN = targetsAll.filter((r) => String(g(r, "従業員数", "employees") || "").trim() === "-").length;
  if (!targetsAll.length) { if (st) st.textContent = "空欄・「-」の会社はありません"; return; }
  if (!confirm(`空欄と「-」の ${targetsAll.length} 社（うち「-」の再取得 ${dashN} 社）を、埋まるまで自動で取得します。まず無料（gBiz・公式サイト）→残りだけWeb検索。数周試しても取れない会社は再び「-」にします。途中で「止める」も押せます。続けますか？`)) return;
  // 「-」を一度空欄に戻してから取り直す（取れたら数字、ダメなら最後にまた「-」）
  edFiltered().forEach((r) => { if (String(g(r, "従業員数", "employees") || "").trim() === "-") r["従業員数"] = ""; });
  edRender();
  const btn = $("edEnrichEmp");
  _edEnrichRunning = true; _edEnrichStop = false;
  if (btn) btn.textContent = "止める";
  const srcStr = (o) => Object.keys(o).length ? Object.entries(o).map(([k, v]) => `${k} ${v}`).join("・") : "—";
  const bySrc = {};
  let totalGot = 0;
  try {
    const MAX_ROUND = 6;   // 取れなくても最大6周まで（時間切れ・レート制限の取りこぼしを拾い直す）
    // Web（Gemini の検索）は最終手段（2026-11-26 田中さん「web からとりすぎ。web は最終手段」）：
    //   まず SF・gBiz・公式サイト・Brave だけで周を回し、増えなくなってから最後の1周だけ Web も使う
    let useWeb = false, braveSt = 0;
    for (let round = 1; round <= MAX_ROUND + 1 && !_edEnrichStop; round++) {
      const targets = blanks();
      if (!targets.length) break;               // 全部埋まった
      let done = 0, roundGot = 0;
      for (let i = 0; i < targets.length && !_edEnrichStop; i += 20) {
        const batch = targets.slice(i, i + 20);
        if (st) st.textContent = `${round}周目${useWeb ? "（最後の手段：Web）" : ""} 取得中… ${done}/${targets.length}　入った ${totalGot}（${srcStr(bySrc)}）`;
        try {
          const r = await fetch("/api/calls/enrich-employees", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: batch.map((x) => ({ id: x.id, company: g(x, "会社名", "company"), lead_id: x.leadId || x.lead_id || "" })), max: 20, mode: useWeb ? "" : "brave" }) });
          const d = await r.json();
          if (d.braveStatus) braveSt = d.braveStatus;
          for (const res of (d.results || [])) {
            done++;
            if (res.employees != null) { totalGot++; roundGot++; const s = res.source || "?"; bySrc[s] = (bySrc[s] || 0) + 1; const row = _edRows.find((x) => String(x.id) === String(res.id)); if (row) row["従業員数"] = res.employees; }
          }
          edRender();
        } catch { /* この塊は失敗＝次の周で拾い直す */ }
      }
      if (useWeb) break;                         // Web も使った最後の周が終わった
      if (roundGot === 0 || round >= MAX_ROUND) {
        // 安い調べ方で増えなくなった → 最後に1周だけ Web（Gemini）で残りを調べる。AI の料金がかかるので、先に聞く（2026-11-27）
        const left = blanks().length; if (!left) break;
        const bmsg = braveSt === 402 ? "\n\n※ Brave が使えません（402：契約の枠が切れています）。Brave にチャージすると、無料に近い形で調べられます。" : braveSt === 429 ? "\n\n※ Brave の回数の上限に当たっています。少し時間をおくと Brave で調べられます。" : "";
        if (!confirm(`残り ${left} 件を、Gemini の Web 検索で調べますか？（AI の料金がかかります）${bmsg}`)) { _edEnrichStop = true; break; }
        useWeb = true;
      }
    }
    // 数周試してもダメだった空欄は「-」で確定（＝もう調べ済みの印。止めていないときだけ）
    if (!_edEnrichStop) {
      const rest = blanks();
      for (let j = 0; j < rest.length; j++) {
        if (st) st.textContent = `取れなかった分に「-」を記入中… ${j}/${rest.length}`;
        try { await fetch(`/api/calls/targets/${encodeURIComponent(rest[j].id)}/fields`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ employees: "-" }) }); rest[j]["従業員数"] = "-"; } catch {}
      }
      if (rest.length) edRender();
    }
    const remain = blanks().length;
    if (st) st.textContent = (_edEnrichStop ? "止めました" : "終わりました") + `：入った ${totalGot}・取れず「-」 ${_edEnrichStop ? "" : (edFiltered().filter((r)=>String(_edg(r,"従業員数","employees"))==="-").length)}・残り ${remain}（${srcStr(bySrc)}）`;
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
  finally { _edEnrichRunning = false; _edEnrichStop = false; if (btn) btn.textContent = "従業員数"; }
}
async function edEnrichHires() {
  const g = _edg;
  const targets = edFiltered().filter((r) => !g(r, "採用人数", "hires"));
  const st = $("edEnrichSt");
  if (!targets.length) { if (st) st.textContent = "空欄の会社はありません"; return; }
  if (!confirm(`表示中で採用人数が空の ${targets.length} 社を、Web検索で調べます。1社ずつ検索するため時間がかかります。続けますか？`)) return;
  const btn = $("edEnrichHire"); if (btn) btn.disabled = true;
  let done = 0, got = 0;
  try {
    for (let i = 0; i < targets.length; i += 12) {
      const batch = targets.slice(i, i + 12);
      if (st) st.textContent = `取得中… ${done}/${targets.length}`;
      const r = await fetch("/api/calls/enrich-hires", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: batch.map((x) => ({ id: x.id, company: g(x, "会社名", "company") })), max: 12 }) });
      const d = await r.json();
      for (const res of (d.results || [])) {
        done++;
        if (res.hires != null) { got++; const row = _edRows.find((x) => String(x.id) === String(res.id)); if (row) row["採用人数"] = res.hires; }
      }
      edRender();
    }
    if (st) st.textContent = `完了：${got}/${targets.length} 社に採用人数を入れました`;
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
  finally { if (btn) btn.disabled = false; }
}
async function edEnrichMedia() {
  const g = _edg;
  const targets = edFiltered().filter((r) => !g(r, "媒体掲載", "media_tags")); // 表示中で空欄のものだけ
  const st = $("edEnrichSt");
  if (!targets.length) { if (st) st.textContent = "空欄の会社はありません"; return; }
  if (!confirm(`表示中で媒体掲載が空の ${targets.length} 社を、Web検索で調べます。1社ずつ検索するため時間がかかります（数十社で数分〜）。続けますか？`)) return;
  const btn = $("edEnrichMedia"); if (btn) btn.disabled = true;
  let done = 0, got = 0;
  try {
    for (let i = 0; i < targets.length; i += 12) {
      const batch = targets.slice(i, i + 12);
      if (st) st.textContent = `取得中… ${done}/${targets.length}`;
      const r = await fetch("/api/calls/enrich-media", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: batch.map((x) => ({ id: x.id, company: g(x, "会社名", "company") })), max: 12 }) });
      const d = await r.json();
      for (const res of (d.results || [])) {
        done++;
        const row = _edRows.find((x) => String(x.id) === String(res.id));
        if (row) row["媒体掲載"] = res.media_tags || "";
        if (res.media_tags) got++;
      }
      edRender();
    }
    if (st) st.textContent = `完了：${got}/${targets.length} 社で掲載媒体が見つかりました`;
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
  finally { if (btn) btn.disabled = false; }
}
function _csvCell(v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function _parseCsv(text) {
  text = text.replace(/^\uFEFF/, "");
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else { if (c === '"') q = true; else if (c === ",") { row.push(cur); cur = ""; } else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; } else if (c === "\r") { } else cur += c; }
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
// 会社名の表記ゆれを吸収して突合するための正規化（サーバの突合キーと同じ考え方）
function _normCo(s) { return String(s || "").replace(/[\s　]/g, "").replace(/(株式会社|（株）|\(株\)|㈱|有限会社|（有）|\(有\)|㈲|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|学校法人|医療法人社団|医療法人財団|社会医療法人|医療法人|宗教法人|特定非営利活動法人|npo法人|独立行政法人|国立大学法人|地方独立行政法人|協同組合|生活協同組合|農業協同組合)/gi, "").toLowerCase(); }
function edExportCsv() {
  const g = _edg; const rows = edFiltered();
  const st = $("edEnrichSt");
  if (!rows.length) { if (st) st.textContent = "書き出す行がありません"; return; }
  const nameOf = (email) => { const m = _edMembers.find((x) => String(x.email || "").toLowerCase() === String(email || "").toLowerCase()); return (m && m.name) || ""; };
  const head = ["リードID", "会社名", "担当者", "電話", "メール", "ステージ", "状態", "従業員数", "採用人数", "媒体掲載", "グループ", "担当", "担当メール"];
  const lines = [head.join(",")];
  for (const r of rows) {
    const asg = g(r, "担当", "assigned_to");
    lines.push([r.id, g(r, "会社名", "company"), g(r, "担当者", "person"), g(r, "電話", "電話番号", "phone"), g(r, "メール", "メールアドレス", "email"),
      g(r, "ステージ", "stage"), g(r, "最終ステータス", "最終結果", "status"), g(r, "従業員数", "employees"), g(r, "採用人数", "hires"),
      g(r, "媒体掲載", "media_tags"), r._group || "", nameOf(asg) || asg, asg].map(_csvCell).join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = `リスト編集_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  if (st) st.textContent = `${rows.length}件を書き出しました`;
}
async function edImportCsv(ev) {
  // 〜2026/2 の失注の表では、上書きではなく「新しく取り込む」
  if (_edIsOldLost) {
    await nmOldImport(ev, true);
    return;
  }
  const file = ev.target.files && ev.target.files[0]; ev.target.value = "";
  if (!file) return;
  const st = $("edEnrichSt");
  const text = await file.text();
  const grid = _parseCsv(text).filter((r) => r.length && r.some((c) => String(c).trim() !== ""));
  if (grid.length < 2) { alert("CSVにデータがありません"); return; }
  const head = grid[0].map((h) => String(h).trim());
  // 見出しの表記ゆれ（空白・かっこ・大文字小文字）を吸収して列を探す
  const norm = (s) => String(s || "").replace(/[\s　()（）]/g, "").toLowerCase();
  const H = head.map(norm);
  const findCol = (cands) => { for (const c of cands) { const i = H.indexOf(norm(c)); if (i >= 0) return i; } for (let i = 0; i < H.length; i++) { if (cands.some((c) => H[i].includes(norm(c)))) return i; } return -1; };
  const cId = H.indexOf(norm("リードID"));
  const cCo = findCol(["会社名", "企業名", "取引先名", "会社", "企業", "社名"]);
  const cEmp = findCol(["従業員数", "従業員", "社員数", "社員"]);
  const cHire = findCol(["採用人数", "採用予定人数", "採用数"]);
  const cMed = findCol(["媒体掲載", "媒体"]);
  // 担当者名（相手先の人）：「担当者名」「担当者」「主.取引先責任者」など。メール・電話の列は除く。
  const cPer = (() => {
    const bad = (h) => /メール|mail|電話|phone|tel|役職|部署/i.test(h);
    for (const w of ["担当者名", "主取引先責任者", "取引先責任者名", "取引先責任者", "担当者"]) {
      const nw = norm(w).replace(/[.．:：]/g, "");
      const i = H.findIndex((h) => h.replace(/[.．:：]/g, "") === nw && !bad(h));
      if (i >= 0) return i;
    }
    for (const w of ["主取引先責任者", "取引先責任者"]) {
      const nw = norm(w);
      const i = H.findIndex((h) => h.replace(/[.．:：]/g, "").includes(nw) && !bad(h));
      if (i >= 0) return i;
    }
    return -1;
  })();
  const cGrp = H.indexOf(norm("グループ")), cAsg = H.indexOf(norm("担当")), cAsgE = H.indexOf(norm("担当メール"));
  let rows, byCompany = false, coMatched = 0, coNoMatch = 0, noMatchSamples = [];
  if (cId >= 0) {
    // 書き出したCSV（リードID列あり）：従来どおりリードIDで突合
    rows = grid.slice(1).map((r) => ({
      id: r[cId], company: cCo >= 0 ? r[cCo] : undefined, employees: cEmp >= 0 ? r[cEmp] : undefined, hires: cHire >= 0 ? r[cHire] : undefined,
      media_tags: cMed >= 0 ? r[cMed] : undefined, person: cPer >= 0 ? r[cPer] : undefined, group: cGrp >= 0 ? r[cGrp] : "", assigned_name: cAsg >= 0 ? r[cAsg] : "", assigned_email: cAsgE >= 0 ? r[cAsgE] : "",
    })).filter((r) => String(r.id || "").trim());
  } else if (cCo >= 0) {
    // リードIDが無いCSV（会社名＋従業員数など）：いま表示中の編集テーブルの行に会社名で突合する
    byCompany = true;
    if (cEmp < 0 && cHire < 0 && cMed < 0 && cPer < 0) { alert(`CSVに「従業員数」などの列（従業員数・採用人数・媒体掲載・担当者名／主.取引先責任者）が見つかりませんでした。\n見出しを「従業員数」にしてください。\n\n今のCSVの見出し：\n${head.join(" / ")}`); return; }
    const byCo = new Map();
    for (const er of _edRows) { const k = _normCo(_edg(er, "会社名", "company")); if (!k) continue; if (!byCo.has(k)) byCo.set(k, []); byCo.get(k).push(er); }
    const map = new Map();   // call_target id -> 反映内容（同じ会社が複数行あれば後勝ち）
    for (const gr of grid.slice(1)) {
      const k = _normCo(gr[cCo]); if (!k) continue;
      const ers = byCo.get(k) || [];
      if (!ers.length) { coNoMatch++; if (noMatchSamples.length < 5) noMatchSamples.push(String(gr[cCo] || "").trim()); continue; }
      coMatched++;
      const emp = cEmp >= 0 ? gr[cEmp] : undefined, hire = cHire >= 0 ? gr[cHire] : undefined, med = cMed >= 0 ? gr[cMed] : undefined, per = cPer >= 0 ? gr[cPer] : undefined;
      for (const er of ers) map.set(String(er.id), { id: er.id, employees: emp, hires: hire, media_tags: med, person: per });   // その会社の全リードに反映
    }
    rows = [...map.values()];
    if (!rows.length) { alert(`会社名が一致する行がありませんでした（CSV ${grid.length - 1}行）。株式会社の有無などの表記ゆれは吸収しますが、それでも一致しない場合は「リードID」列つきの書き出しCSVを使ってください。`); return; }
  } else {
    alert("「リードID」列か「会社名（企業名）」列が必要です。書き出したCSVを編集するか、会社名＋従業員数のCSVを使ってください。");
    return;
  }
  if (!rows.length) { alert("有効な行がありません"); return; }
  if (st) st.textContent = "確認中…";
  try {
    const dr = await (await fetch("/api/calls/import-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows, dryRun: true }) })).json();
    const s = dr.summary || {};
    const empRows = rows.filter((r) => r.employees !== undefined && String(r.employees).trim() !== "").length;
    const msg = (byCompany
      ? `会社名で突合しました：一致 ${coMatched} 社・該当なし ${coNoMatch} 社\n従業員数を入れる行 ${empRows}／採用・媒体も含め ${s.fieldChanged || 0} 行を更新します。` +
        (empRows === 0 ? `\n\n⚠ 従業員数を入れる行が0です。CSVの従業員数の値が空か、会社名が編集テーブルと一致していない可能性があります。${cEmp < 0 ? "（従業員数の列も見つかっていません）" : ""}` : "") +
        (noMatchSamples.length ? `\n該当なしの会社例：${noMatchSamples.join("、")}` : "")
      : `${rows.length}件を反映します。\n担当変更 ${s.assignedChanged || 0}／会社名 ${s.companyChanged || 0}／担当者名 ${s.personChanged || 0}／従業員数など ${s.fieldChanged || 0}／グループ ${s.groupChanged || 0}`) +
      ((s.skipped && s.skipped.length) ? `\n担当が特定できずスキップ ${s.skipped.length}件` : "") + `\n\n実行しますか？`;
    if (!confirm(msg)) { if (st) st.textContent = ""; return; }
    if (st) st.textContent = "反映中…";
    const ap = await (await fetch("/api/calls/import-edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows, dryRun: false }) })).json();
    const s2 = ap.summary || {};
    if (st) st.textContent = `反映しました（更新 ${s2.updated || 0}／担当 ${s2.assignedChanged || 0}／スキップ ${(s2.skipped || []).length}）`;
    if (_edChosen.size) orgLoadEdit([..._edChosen.keys()]);
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
}
// いま編集中のリスト内で、重複しているリードを削除する（履歴の多い1件を残す）
async function edDedupe() {
  const ids = [..._edChosen.keys()];
  if (!ids.length) { alert("リストが選ばれていません。"); return; }
  if (!confirm("同じリード（リードIDが同じ、電話番号が同じ、または 会社・担当 が同じ）が重複している場合、履歴の多い1件だけ残して他を削除します。\n（もとのSalesforceのリードは残ります）\n取り消せません。よろしいですか？")) return;
  const btn = $("edDedupe"); if (btn) btn.disabled = true;
  const st = $("edEnrichSt"); if (st) st.textContent = "重複を削除しています…";
  try {
    const r = await fetch("/api/calls/targets/dedupe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ listIds: ids }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    if (st) st.textContent = d.removed ? `重複 ${d.removed} 件を削除しました` : "重複はありませんでした";
    if (_edChosen.size) orgLoadEdit([..._edChosen.keys()]);   // 表を取り直す
  } catch (e) {
    if (st) st.textContent = "できませんでした（" + (e.message || "権限がないか通信に失敗") + "）";
  } finally { const b = $("edDedupe"); if (b) b.disabled = false; }
}
// ほかのリストとの重複を省く（過去リスト同士／すべてのリスト）。先に件数と例を見せる
async function edDedupeAcross() {
  const ids = [..._edChosen.keys()].filter((x) => /^\d+$/.test(String(x)));
  if (!ids.length) { alert("リストを選んでください。"); return; }
  const m = openModal("ほかのリストとの重複を省く", `
    <div class="note" style="margin-bottom:6px">開いているリストから、ほかのリストにも同じ会社（会社名か電話番号が同じ）があるリードを省きます。もとのSalesforceのデータは残ります。</div>
    <div class="mv-row"><label><input type="radio" name="ddScope" value="past" checked /> 過去リスト（失注）同士で比べる</label></div>
    <div class="mv-row"><label><input type="radio" name="ddScope" value="all" /> すべてのリスト（新規リストも）と比べる</label></div>
    <div class="note" style="margin-top:6px">このリストの方にだけ架電の記録があるものは、記録を消さないために残します。このリストの中の重複も1件にまとめます。</div>
    <div id="ddPrev" style="margin-top:8px"><div class="note">数えています…</div></div>
    <div class="modal-actions" style="margin-top:10px"><button type="button" class="btn" id="ddGo" disabled>省く</button></div>`);
  const q = (x) => m.el.querySelector(x);
  const scope = () => (q('input[name="ddScope"]:checked') || {}).value || "past";
  const preview = async () => {
    q("#ddGo").disabled = true; q("#ddPrev").innerHTML = '<div class="note">数えています…</div>';
    try {
      const r = await fetch("/api/calls/targets/dedupe-across", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ listIds: ids, scope: scope(), dryRun: true }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "");
      q("#ddPrev").innerHTML = d.count ? `<div class="note">省くのは <b>${d.count}</b> 件です。</div>
        <div style="max-height:220px;overflow:auto"><table class="sh-table" style="width:100%"><tr><th>会社</th><th>重複しているリスト</th></tr>${(d.examples || []).map((x) => `<tr><td>${esc(x.会社)}</td><td>${esc(x.重複先)}</td></tr>`).join("")}</table></div>${d.count > (d.examples || []).length ? `<div class="note">ほか${d.count - d.examples.length}件</div>` : ""}`
        : '<div class="note">重複はありませんでした。</div>';
      q("#ddGo").disabled = !d.count;
    } catch (e) { q("#ddPrev").innerHTML = `<div class="note">数えられませんでした：${esc(e.message)}</div>`; }
  };
  m.el.querySelectorAll('input[name="ddScope"]').forEach((el) => el.addEventListener("change", preview));
  preview();
  q("#ddGo").addEventListener("click", async () => {
    if (!confirm("このリストから重複を省きます。取り消せません。よろしいですか？")) return;
    q("#ddGo").disabled = true; q("#ddGo").textContent = "省いています…";
    try {
      const r = await fetch("/api/calls/targets/dedupe-across", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ listIds: ids, scope: scope() }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "");
      m.close();
      const st = $("edEnrichSt"); if (st) st.textContent = `ほかのリストと重複する ${d.removed} 件を省きました`;
      orgLoadEdit([..._edChosen.keys()]);
    } catch (e) { alert("できませんでした：" + e.message); q("#ddGo").disabled = false; q("#ddGo").textContent = "省く"; }
  });
}
// 抜き出し先の所有者ドロップダウンをメンバーで埋める
function edFillExtractOwner() {
  const sel = $("edExtractOwner"); if (!sel) return;
  const cur = sel.value;
  const opts = (_edMembers || []).filter((m) => !["goldfly32@gmail.com"].includes(String(m.email || "").toLowerCase()))
    .map((m) => `<option value="${esc(m.email)}">${esc(m.name || m.email)} の所有にする（担当も${esc(m.name || m.email)}に）</option>`).join("");
  sel.innerHTML = `<option value="">抜き出し先：自分の所有</option>` + opts;   // 短く（担当はそのまま、はボタンの説明に書いてある）
  if (cur) sel.value = cur;
}
// 絞り込んで表示中の行を、新しい1つのリストへ移して抜き出す（担当は保持 or 選んだメンバーへ）
// 業界ごとにリストへ分ける（2026-10-31）：業種（無ければ会社名）から ディーラー・不動産・飲食・ホテル に分け、同じ名前のリストへ移す（無ければ作る）
const ED_INDUSTRIES = [
  { name: "ディーラー", ind: /ディーラー|自動車.{0,4}(販売|小売|ディーラ)|新車|中古車|カーディーラー|自動車整備|車両販売|輸入車/, co: /ディーラー|トヨペット|トヨタ.{0,6}(販売|モビリティ|カローラ)|カローラ|ネッツ|日産.{0,6}(販売|プリンス)|日産プリンス|ホンダカーズ|ホンダ.{0,4}販売|マツダ.{0,6}販売|スバル.{0,6}(販売|自動車)|ダイハツ.{0,6}販売|スズキ.{0,6}販売|三菱自動車.{0,6}販売|自動車販売|モータース|オートモービル|カーセンター/ },
  { name: "不動産", ind: /不動産|宅地建物|住宅販売|分譲|賃貸|マンション.{0,4}(販売|管理)|建物売買|不動産仲介/, co: /不動産|エステート|リアルティ|プロパティ|住宅販売|地所|リアルエステート/ },
  { name: "飲食", ind: /飲食|外食|レストラン|フードサービス|居酒屋|カフェ|喫茶|ラーメン|焼肉|寿司|ファストフード|給食|ケータリング/, co: /レストラン|ダイニング|フードサービス|外食|居酒屋|カフェ|珈琲|コーヒー|ラーメン|焼肉|寿司|食堂|キッチン|ビストロ|酒場/ },
  { name: "ホテル", ind: /ホテル|旅館|宿泊|リゾート|民宿|簡易宿所|温泉/, co: /ホテル|旅館|リゾート|ホステル|ゲストハウス|温泉|INN\b/i },
];
function edIndustryOf(r) {
  const ind = String(_edg(r, "業種", "industry") || "").normalize("NFKC");
  const co = String(_edg(r, "会社名", "company") || "").normalize("NFKC");
  for (const x of ED_INDUSTRIES) if (ind && x.ind.test(ind)) return x.name;
  for (const x of ED_INDUSTRIES) if (x.co.test(co)) return x.name;
  return "";
}
// 業種が空のリードを、gBiz・公式サイト・Web検索・求人媒体から調べて入れる（8社ずつ）
async function edEnrichIndustry(targets, onStep) {
  let done = 0, got = 0;
  for (let i = 0; i < targets.length; i += 8) {
    if (_edIndStop) break;
    const batch = targets.slice(i, i + 8);
    const r = await fetch("/api/calls/enrich-industry", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: batch.map((x) => ({ id: x.id, company: _edg(x, "会社名", "company") })), max: 8 }) });
    const d = await r.json().catch(() => ({}));
    for (const res of (d.results || [])) { done++; if (res.industry) { got++; const row = _edRows.find((x) => String(x.id) === String(res.id)); if (row) { row["業種"] = res.industry; row.industry = res.industry; } } }
    if (onStep) onStep(done, got);
  }
  return { done, got };
}
let _edIndStop = false, _edIndRunning = false;
// 「業種を自動取得」：表示中で業種が空の会社を調べる（押している間にもう一度押すと止める）
async function edEnrichIndustryBtn() {
  if (_edIndRunning) { _edIndStop = true; return; }
  const targets = edFiltered().filter((r) => !String(_edg(r, "業種", "industry") || "").trim());
  const st = $("edEnrichSt"); const btn = $("edEnrichInd");
  if (!targets.length) { if (st) st.textContent = "業種が空の会社はありません"; return; }
  if (!confirm(`表示中で業種が空の ${targets.length.toLocaleString()} 社を、Webサイト・求人媒体から調べます（${Math.ceil(targets.length / 8 * 0.4)}分ほど）。続けますか？\n途中でもう一度ボタンを押すと止まります。`)) return;
  _edIndStop = false; _edIndRunning = true; if (btn) btn.textContent = "業種の取得を止める";
  try {
    const r = await edEnrichIndustry(targets, (d, g) => { if (st) st.textContent = `業種を調べています… ${d}/${targets.length}（${g}社わかりました）`; if (d % 24 === 0) edRender(); });
    if (st) st.textContent = `業種を調べました：${r.got}/${targets.length}社${_edIndStop ? "（途中で止めました）" : ""}`;
  } catch (e) { if (st) st.textContent = "業種を調べられませんでした：" + e.message; }
  finally { _edIndRunning = false; if (btn) btn.textContent = "業種"; edBuildTable(); edRender(); }
}
async function edIndustrySplit() {
  if (_edIndRunning) { _edIndStop = true; return; }   // 調べている途中にもう一度押したら止める
  const rows = edFiltered();
  if (!rows.length) { alert("分ける行がありません（絞り込み結果が0件です）"); return; }
  // 業種が空の会社は、先にWebサイト・求人媒体から業種を調べる（会社名だけで分けるより正確）
  const blank = rows.filter((r) => !String(_edg(r, "業種", "industry") || "").trim());
  if (blank.length && confirm(`業種が空の会社が ${blank.length.toLocaleString()} 社あります。先にWebサイト・求人媒体から業種を調べてから分けますか？\n（1社ずつ調べるので、${Math.ceil(blank.length / 8 * 0.4)}分ほどかかります。「キャンセル」なら、会社名だけで分けます）`)) {
    const st = $("edEnrichSt"); _edIndStop = false; _edIndRunning = true;
    const b = $("edIndSplit"); if (b) b.textContent = "調べるのを止める";
    try { const r = await edEnrichIndustry(blank, (d, g) => { if (st) st.textContent = `業種を調べています… ${d}/${blank.length}（${g}社わかりました）`; }); if (st) st.textContent = `業種を調べました：${r.got}/${blank.length}社${_edIndStop ? "（途中で止めました）" : ""}`; }
    finally { _edIndRunning = false; if (b) b.textContent = "業界ごとに分ける"; edRender(); }
  }
  const groups = new Map(ED_INDUSTRIES.map((x) => [x.name, []]));
  for (const r of rows) { const k = edIndustryOf(r); if (k) groups.get(k).push(r); }
  const total = [...groups.values()].reduce((a, b) => a + b.length, 0);
  let lists = [];
  try { const d = await (await fetch("/api/calls/sheet/facets")).json(); lists = d.lists || []; } catch {}
  const listOf = (nm) => lists.find((l) => String(l.name).trim() === nm);
  document.querySelectorAll(".ed-ind-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "ed-ind-bg";
  bg.innerHTML = `<div class="ed-ind" role="dialog" aria-label="業界ごとにリストへ分ける">
    <div class="ed-ind-h"><b>業界ごとにリストへ分ける</b><span class="note">絞り込んだ ${rows.length.toLocaleString()} 件のうち、${total.toLocaleString()} 件が当てはまりました（業種、無ければ会社名で判断）</span></div>
    ${ED_INDUSTRIES.map((x) => { const g0 = groups.get(x.name); const l = listOf(x.name); return `<label class="ed-ind-r"><input type="checkbox" data-ind="${esc(x.name)}" ${g0.length ? "checked" : "disabled"} />
      <span class="nm">${esc(x.name)}</span><b>${g0.length.toLocaleString()}件</b><span class="to">→ ${l ? `リスト「${esc(l.name)}」（今 ${l.open}件）へ移す` : `新しいリスト「${esc(x.name)}」を作って移す`}</span>
      <span class="ex">${g0.slice(0, 4).map((r) => esc(_edg(r, "会社名", "company"))).join("・")}${g0.length > 4 ? " ほか" : ""}</span></label>`; }).join("")}
    <div class="note">当てはまらなかった ${(rows.length - total).toLocaleString()} 件は、そのままです。担当はそのままです。</div>
    <div class="ed-ind-a"><button type="button" class="btn ghost" data-x>やめる</button><button type="button" class="btn" data-go ${total ? "" : "disabled"}>チェックした業界を移す</button></div><div class="note" data-st></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelector("[data-go]").addEventListener("click", async () => {
    const go = bg.querySelector("[data-go]"); const stEl = bg.querySelector("[data-st]"); go.disabled = true;
    const done = [];
    try {
      for (const cb of bg.querySelectorAll("[data-ind]:checked")) {
        const nm = cb.dataset.ind; const ids = groups.get(nm).map((r) => r.id).filter(Boolean); if (!ids.length) continue;
        stEl.textContent = `「${nm}」を移しています…`;
        const l = listOf(nm);
        const r = l
          ? await fetch("/api/calls/targets/move", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, toListId: l.id }) })
          : await fetch("/api/calls/lists/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: nm, ids, owner: "" }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(`${nm}：${d.error || "移せませんでした"}`);
        const moved = new Set(ids.map(String)); _edRows = _edRows.filter((x) => !moved.has(String(x.id)));
        done.push(`${nm} ${(d.moved || ids.length).toLocaleString()}件`);
      }
      close();
      const st = $("edEnrichSt"); if (st) st.textContent = `業界ごとに移しました：${done.join("・")}`;
      edFillMoveTo(true);
    } catch (e) { stEl.textContent = `${done.length ? `${done.join("・")} は移しました。` : ""}${e.message}`; go.disabled = false; }
    finally { edRender(); }
  });
}
// 絞り込んだ分のステージを、まとめて1つのステージに変える（2026-11-04）。SFのリードの状況にも入れる（300件まで）
async function edFillStageTo() {
  const sel = $("edStageTo"); if (!sel || sel.dataset.filled) return;
  const cur = sel.value;
  let st = [];
  try { const d = await (await fetch("/api/calls/sheet/facets")).json(); st = (d.stages || []).map((x) => x.stage); } catch {}
  for (const r of _edRows) { const v = String(_edg(r, "ステージ", "stage") || "").trim(); if (v && !st.includes(v)) st.push(v); }
  sel.innerHTML = '<option value="">ステージを選ぶ…</option>' + st.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  if (cur) sel.value = cur;
  sel.dataset.filled = "1";
}
async function edStageFiltered() {
  const sel = $("edStageTo"); if (!sel) return;
  if (!sel.dataset.filled) { await edFillStageTo(); sel.focus(); }
  const to = sel.value; if (!to) { alert("変えるステージを選んでください"); sel.focus(); return; }
  const rows = edFiltered(); const ids = rows.map((r) => r.id).filter(Boolean);
  if (!ids.length) { alert("変える行がありません（絞り込み結果が0件です）"); return; }
  if (!confirm(`絞り込んだ ${ids.length.toLocaleString()} 件のステージを「${to}」にします。${ids.length > 300 ? "（Salesforceのリードの状況には、300件を超えるので入れません）" : "Salesforceのリードの状況にも入れます。"}よろしいですか？`)) return;
  const stEl = $("edEnrichSt"); const btn = $("edStageBtn"); if (btn) btn.disabled = true;
  try {
    let done = 0, sfNg = 0;
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      if (stEl) stEl.textContent = `ステージを変えています… ${done}/${ids.length}`;
      const r = await fetch("/api/calls/sheet/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: part, stage: to }) });
      const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "変えられませんでした");
      sfNg += (d.stage && d.stage.sfNg) || 0; done += part.length;
      const set = new Set(part.map(String)); for (const row of _edRows) if (set.has(String(row.id))) { row["ステージ"] = to; row.stage = to; }
    }
    if (stEl) stEl.textContent = `${done.toLocaleString()} 件のステージを「${to}」にしました${sfNg ? `（Salesforceへの反映で ${sfNg}件うまくいきませんでした）` : ""}`;
  } catch (e) { if (stEl) stEl.textContent = "ステージを変えられませんでした：" + e.message; }
  finally { if (btn) btn.disabled = false; edBuildTable(); edRender(); }
}
// 絞り込んだ分を、ほかの（今あるの）リストへ移す（2026-10-30）
async function edFillMoveTo(force) {
  const sel = $("edMoveTo"); if (!sel || (sel.dataset.filled && !force)) return;
  const cur = sel.value;   // 選んでいた移す先は、読み直しても残す（続けて移せるように）
  try {
    const d = await (await fetch("/api/calls/sheet/facets")).json();
    if (d.error) throw new Error(d.error);
    const here = new Set([..._edChosen.keys()].map(String));
    sel.innerHTML = '<option value="">移す先のリストを選ぶ…</option>' + (d.lists || []).filter((l) => !here.has(String(l.id))).map((l) => `<option value="${l.id}">${esc(l.name)}（${l.open}件）</option>`).join("");
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
    sel.dataset.filled = "1";
  } catch (e) { sel.innerHTML = '<option value="">リストを読めませんでした</option>'; }
}
async function edMoveFiltered() {
  const sel = $("edMoveTo"); if (!sel) return;
  if (!sel.dataset.filled) { await edFillMoveTo(); sel.focus(); }
  const to = sel.value; if (!to) { alert("移す先のリストを選んでください"); sel.focus(); return; }
  const rows = edFiltered(); const ids = rows.map((r) => r.id).filter(Boolean);
  if (!ids.length) { alert("移す行がありません（絞り込み結果が0件です）"); return; }
  const toName = sel.options[sel.selectedIndex].textContent.replace(/（\d+件）$/, "");
  if (!confirm(`絞り込んだ ${ids.length.toLocaleString()} 件を、リスト「${toName}」へ移します（担当はそのまま）。よろしいですか？`)) return;
  const st = $("edEnrichSt");
  try {
    const r = await fetch("/api/calls/targets/move", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, toListId: to }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    const moved = new Set(ids.map(String));
    _edRows = _edRows.filter((x) => !moved.has(String(x.id)));   // 移したので、この一覧からは外す
    if (st) st.textContent = `${d.moved} 件をリスト「${toName}」へ移しました`;
    edFillMoveTo(true);   // 件数を新しくする（選んでいる移す先はそのまま）
  } catch (e) { if (st) st.textContent = "移せませんでした（" + (e.message || "権限がないか、通信に失敗しました") + "）"; }
  finally { edRender(); }
}
async function edExtract() {
  const rows = edFiltered();
  const ids = rows.map((r) => r.id).filter(Boolean);
  if (!ids.length) { alert("抜き出す行がありません（絞り込み結果が0件です）"); return; }
  const min = ($("edEmpMin") && $("edEmpMin").value) || "", max = ($("edEmpMax") && $("edEmpMax").value) || "";
  const dash = !!($("edEmpDash") && $("edEmpDash").checked);
  const rangeLabel = dash ? "従業員数未取得 " : (min || max) ? `従業員${min || "?"}〜${max || "?"}名 ` : "";
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const def = `抜き出し ${rangeLabel}${today}`;
  const ownerSel = $("edExtractOwner");
  const ownerVal = (ownerSel && ownerSel.value) || "";
  const ownerName = ownerVal && ownerSel ? (ownerSel.options[ownerSel.selectedIndex].textContent.replace(/\s*の所有にする.*/, "")) : "";
  const ownerLine = ownerVal ? `\n所有者：${ownerName}（担当も${ownerName}にそろえます）` : "\n所有者：自分（担当はそのまま）";
  const name = prompt(`新しいリストの名前を入れてください。\nいま表示中の ${ids.length} 件を、元のリストから移して、この新しいリストにまとめます。${ownerLine}`, def);
  if (name == null) return;
  const nm = String(name).trim(); if (!nm) return;
  const btn = $("edExtract"); if (btn) btn.disabled = true;
  const st = $("edEnrichSt"); if (st) st.textContent = "抜き出しています…";
  try {
    const r = await fetch("/api/calls/lists/extract", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: nm, ids, owner: ownerVal }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "");
    const moved = new Set(ids.map(String));
    _edRows = _edRows.filter((x) => !moved.has(String(x.id)));   // 移動したので一覧から外す
    if (st) st.textContent = `${d.moved} 件を新リスト「${d.name}」に抜き出しました`;
  } catch (e) {
    if (st) st.textContent = "抜き出せませんでした（" + (e.message || "権限がないか、通信に失敗しました") + "）";
  } finally { edRender(); }
}
// リサイクルのランク（A/B/C）の列は、リサイクルのリードがある一覧のときだけ出す（2026-11-27 田中さん）
let _edHasRank = false, _edHasRevive = false;   // 復活の理由（今週復活の一覧のときだけ）
const ED_RANK_TIP = { A: "A：見込みあり（B・C以外）", B: "B：冒頭NG・受付ブロック・コールのみ。かける人が変われば見込みあり", C: "C：かけてこないで・採用やってない・担当じゃない・見込みなし" };
function edBuildTable() {
  const tbl = $("edTable"); if (!tbl) return;
  const g = _edg;
  _edHasRank = _edRows.some((r) => r["リサイクルランク"]);
  _edHasRevive = _edRows.some((r) => r["復活の理由"]);
  const uniq = (fn) => [...new Set(_edRows.map(fn).filter(Boolean))].sort();
  const sel = (id, vals, head) => `<select id="${id}" class="ed-cf"><option value="">${head}</option>${vals.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("")}</select>`;
  const txt = (id) => `<input id="${id}" class="ed-cf" placeholder="絞り込み" />`;
  // 日付の列：開始〜終了で絞り込む
  const drange = (id) => `<div class="ed-dr"><input type="date" id="${id}From" class="ed-cf" title="この日から" /><span>〜</span><input type="date" id="${id}To" class="ed-cf" title="この日まで" /></div>`;
  // 複数選べる絞り込み（チェック式）。何も選ばなければ「すべて」
  const msel = (id, vals) => `<div class="ed-msel" id="${id}"><button type="button" class="ed-cf ed-msel-btn">すべて ▾</button><div class="ed-msel-pop" hidden>
    <div class="ed-msel-acts"><button type="button" data-mall="1">すべて外す</button></div>
    ${vals.map((v) => `<label class="ed-msel-it"><input type="checkbox" value="${esc(v)}"> ${esc(v)}</label>`).join("")}</div></div>`;
  const th = (name, filter) => `<th><div class="ed-th-name">${name}</div>${filter ? `<div class="ed-th-f">${filter}</div>` : ""}</th>`;
  const empF = `<div class="ed-empf"><input type="number" id="edEmpMin" class="ed-emp-in" placeholder="下限" min="0" /><span>〜</span><input type="number" id="edEmpMax" class="ed-emp-in" placeholder="上限" min="0" /><label class="ed-dash"><input type="checkbox" id="edEmpDash" />「-」のみ</label></div>`;
  const head = "<tr>" +
    th("ステージ", msel("edStage", uniq((r) => g(r, "ステージ", "stage") || "（なし）"))) +
    (_edHasRank ? th('<span title="A＝見込みあり／B＝冒頭NG・受付ブロック・コールのみ（人が変われば見込みあり）／C＝かけてこないで・採用やってない・担当じゃない・見込みなし">ランク</span>', msel("edRank", uniq((r) => r["リサイクルランク"] || "（なし）"))) : "") +
    th("企業名", txt("edQCompany")) +
    th("担当者", txt("edQPerson")) +
    th("電話", txt("edQPhone")) +
    th("メール", txt("edQEmail")) +
    th("架電状態", msel("edStatus", uniq((r) => g(r, "最終ステータス", "最終結果", "status") || "（なし）"))) +
    th("最終架電日", "") +   // 2026-11-27 田中さん「最終架電日も出してほしい」
    th("最終活動コメント", txt("edQComment")) +
    (_edHasRevive ? th("復活の理由（AI）", "") : "") +   // 2026-11-27 田中さん「最終活動コメントも入れてほしい」
    th("失注回数", `<div class="ed-lostf"><div class="ed-empf"><small>計</small><input type="number" id="edLostMin" class="ed-emp-in" placeholder="下限" min="0" /><span>〜</span><input type="number" id="edLostMax" class="ed-emp-in" placeholder="上限" min="0" /></div><div class="ed-empf"><small>新規</small><input type="number" id="edLostNMin" class="ed-emp-in" placeholder="下限" min="0" /><span>〜</span><input type="number" id="edLostNMax" class="ed-emp-in" placeholder="上限" min="0" /></div><div class="ed-empf"><small>クロス</small><input type="number" id="edLostCMin" class="ed-emp-in" placeholder="下限" min="0" /><span>〜</span><input type="number" id="edLostCMax" class="ed-emp-in" placeholder="上限" min="0" /></div></div>`) +
    th("業種", msel("edInd", uniq((r) => String(g(r, "業種", "industry") || "").trim() || "（空）"))) +
    (_edPastLost ? th("失注理由（大項目）", msel("edPlReason", uniq((r) => edLossBig(r) || "（なし）"))) : "") +
    th("従業員数", empF) +
    (_edNurture
      ? th("次回架電日", drange("edDNext")) + th("担当メンバー", sel("edNurWho", uniq((r) => nmMemberName(r["担当メール"] || "")), "すべて")) + th("元のリスト", txt("edQFrom"))
    : !_edCrosslost
      ? th("採用人数", "") + th("媒体掲載", sel("edMedia", uniq((r) => g(r, "媒体掲載", "media_tags")), "すべて")) + th("グループ", "") + th("所有者", "")
      : th("失注理由（大項目）", msel("edLostReason", uniq((r) => g(r, "失注理由（大項目）") || "（なし）"))) + th("失注理由（中項目）", msel("edLostReasonMid", uniq((r) => g(r, "失注理由（中項目）") || "（なし）"))) + th("失注理由詳細", txt("edQLostDetail")) + th("受失注日", drange("edDLost")) + th("失注後次回アクション日", drange("edDNextAct")) + th("商談所有者", msel("edOppOwner", uniq((r) => g(r, "商談所有者")))) + th("担当（かける人）", msel("edClWho", uniq((r) => (r["担当メール"] ? nmMemberName(r["担当メール"]) : "（未割り当て）")))) + th("リスト", msel("edClList", uniq((r) => edListName(r) || "（不明）")))
    ) + "</tr>";
  tbl.innerHTML = `<div class="kc-prev-wrap" style="max-height:64vh"><table class="kc-table kc-prev ed-table"><thead>${head}</thead><tbody id="edTbody"></tbody></table></div>`;
  ["edQInd", "edLostMin", "edLostMax", "edLostNMin", "edLostNMax", "edLostCMin", "edLostCMax", "edStage", "edRank", "edStatus", "edMedia", "edQCompany", "edQPerson", "edQPhone", "edQEmail", "edQComment", "edEmpMin", "edEmpMax", "edEmpDash", "edLostReason", "edLostReasonMid", "edQLostDetail", "edNurWho", "edQFrom", "edDLostFrom", "edDLostTo", "edDNextActFrom", "edDNextActTo", "edDNextFrom", "edDNextTo"].forEach((id) => { const el = $(id); if (el) { el.addEventListener("input", edRenderBody); el.addEventListener("change", edRenderBody); } });
  edNurBar();
  document.querySelectorAll("#edTable .ed-msel").forEach(edWireMsel);
}
// 日付（YYYY-MM-DD）が、見出しの「から〜まで」に入っているか。どちらも空なら全部通す。日付が空の行は、範囲を入れたら外す
function edInRange(ymd, id) {
  const a = ($(id + "From") || {}).value || "", b = ($(id + "To") || {}).value || "";
  if (!a && !b) return true;
  if (!ymd) return false;
  return (!a || ymd >= a) && (!b || ymd <= b);
}
// 失注理由（大項目）：SFの失注商談の値→無ければレポート取り込み時の「受失注理由(大項目)」列
function edLossBig(r) {
  const v = _edg(r, "失注理由（大項目）", "失注理由");
  if (v) return v;
  return (typeof recruitVal === "function" ? recruitVal(r, /受?失注理由.{0,2}大項目/) : "") || "";
}
function edMselVals(id) {
  return new Set([...document.querySelectorAll(`#${id} .ed-msel-it input:checked`)].map((x) => x.value));
}
function edWireMsel(box) {
  const btn = box.querySelector(".ed-msel-btn"), pop = box.querySelector(".ed-msel-pop");
  const label = () => {
    const v = [...edMselVals(box.id)];
    const unit = ["edStatus", "edPlReason", "edClList", "edLostReason", "edLostReasonMid", "edInd", "edStage", "edRank"].includes(box.id) ? "件" : "人";
    btn.textContent = (v.length === 0 ? "すべて" : v.length === 1 ? v[0] : `${v.length}${unit}を選択中`) + " ▾";
    btn.classList.toggle("on", v.length > 0);
  };
  const close = (e) => { if (!box.contains(e.target)) { pop.hidden = true; document.removeEventListener("mousedown", close); } };
  btn.addEventListener("click", () => {
    if (!pop.hidden) { pop.hidden = true; return; }
    const r = btn.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - 240, r.left)) + "px";
    pop.style.top = (r.bottom + 4) + "px";
    pop.hidden = false;
    document.addEventListener("mousedown", close);
  });
  pop.addEventListener("change", () => { label(); edRenderBody(); });
  pop.querySelector("[data-mall]").addEventListener("click", () => { pop.querySelectorAll("input:checked").forEach((x) => { x.checked = false; }); label(); edRenderBody(); });
  label();
}
// 仮想ビュー（ナーチャリング等）でも元のリスト名を出す
function edListName(r) {
  if (r._listName) return r._listName;
  if (r["リスト名"]) return r["リスト名"];
  const id = String(r.listId || r._listId || "");
  const hit = (_nmLists || []).find((x) => String(x.id) === id) || (_edLists && _edLists[id]) || null;
  return (hit && hit.name) || r["元のリスト"] || "";
}
// ナーチャリングの担当メンバーの選択肢
function nmNurMemberOpts(cur) {
  const c = String(cur || "").toLowerCase();
  const ms = (_edMembers && _edMembers.length ? _edMembers : _nmMembers) || [];
  const has = ms.some((m) => String(m.email || "").toLowerCase() === c);
  return (has || !c ? "" : `<option value="${esc(c)}" selected>${esc(nmMemberName(c))}</option>`) +
    ms.map((m) => `<option value="${esc(m.email)}"${String(m.email || "").toLowerCase() === c ? " selected" : ""}>${esc(m.name || m.email)}</option>`).join("");
}
// ナーチャリング：絞り込んだ分をまとめて別のメンバーへ移すバー
function edNurBar() {
  let bar = $("edNurBar");
  if (!_edNurture) { if (bar) bar.remove(); return; }
  const tbl = $("edTable"); if (!tbl) return;
  if (!bar) { bar = document.createElement("div"); bar.id = "edNurBar"; bar.className = "ed-nurbar"; tbl.parentNode.insertBefore(bar, tbl); }
  const ms = (_edMembers && _edMembers.length ? _edMembers : _nmMembers) || [];
  bar.innerHTML = `<span class="ed-nurbar-lb">担当を移す：</span><span id="edNurN">0</span> 件（いま絞り込んでいる分）を
    <select id="edNurTo"><option value="">移す先のメンバー…</option>${ms.map((m) => `<option value="${esc(m.email)}">${esc(m.name || m.email)}</option>`).join("")}</select>
    <button type="button" class="btn" id="edNurGo">へ移す</button><span class="rev-status" id="edNurSt"></span>
    <div class="note" style="margin:4px 0 0">リストはそのままで、担当（かける人）だけが変わります。移した人の「かける」のナーチャリングに出て、元の人からは消えます。</div>`;
  $("edNurGo").addEventListener("click", () => {
    const to = $("edNurTo").value; if (!to) { $("edNurSt").textContent = "移す先を選んでください"; return; }
    const ids = edFiltered().map((r) => r.id).filter(Boolean);
    if (!ids.length) return;
    if (!confirm(`${ids.length}件の担当を「${nmMemberName(to)}」へ移します。よろしいですか？`)) return;
    edNurMove(ids, to);
  });
  const n = $("edNurN"); if (n) n.textContent = edFiltered().length.toLocaleString();
}
async function edNurMove(ids, to) {
  const st = $("edNurSt");
  if (!ids.length || !to) return;
  if (st) st.textContent = "移しています…";
  try {
    const r = await fetch("/api/calls/targets/assign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, to }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || "移せませんでした");
    const set = new Set(ids.map(String));
    for (const row of _edRows) if (set.has(String(row.id))) row["担当メール"] = to;
    edBuildTable(); edRenderBody();
    const st2 = $("edNurSt"); if (st2) st2.textContent = `${d.moved || ids.length}件を「${nmMemberName(to)}」へ移しました`;
  } catch (e) { const st2 = $("edNurSt"); if (st2) st2.textContent = "失敗：" + (e.message || ""); }
}
// 表に一度に描く行の数（2026-11-25 田中さん「なんでこんな読み込みに時間かかる？」）
//   すべてのリスト（数万件）を1行ずつプルダウン付きで全部描くと、ブラウザが固まる。最初は500件だけ描き、「さらに表示」で足す
//   件数・絞り込み・一括の操作（移す・抜き出す・ステージ）は、描いていない行も含めた全件が対象のまま
let _edShowN = 500;
function edRenderBody() {
  const g = _edg;
  const rowsAll = edFiltered();
  const rows = rowsAll.slice(0, _edShowN);
  if ($("edCount")) $("edCount").textContent = `${rowsAll.length.toLocaleString()} / ${_edRows.length.toLocaleString()}件`;
  if ($("edNurN")) $("edNurN").textContent = rowsAll.length.toLocaleString();
  // 件数は「絞り込んだ ○ 件を」の1か所にだけ出し、ボタンは短く（2026-11-16 田中さん「この辺醜い」）
  if ($("edBulkN")) $("edBulkN").textContent = rowsAll.length.toLocaleString();
  if ($("edExtract")) { $("edExtract").textContent = "新リストに抜き出す"; $("edExtract").disabled = rowsAll.length === 0; }
  if ($("edMoveBtn")) { $("edMoveBtn").textContent = "移す"; $("edMoveBtn").disabled = rowsAll.length === 0; }
  if ($("edStageBtn")) { $("edStageBtn").textContent = "ステージを変える"; $("edStageBtn").disabled = rowsAll.length === 0; }
  if ($("edIndSplit")) $("edIndSplit").disabled = rowsAll.length === 0;
  const tb = $("edTbody"); if (!tb) return;
  tb.innerHTML = rows.length
    ? rows.map((r) => {
        const nd = r["次回予定"] ? new Date(r["次回予定"]) : null;
        const nurCells = _edNurture ? `<td>${nd && !isNaN(nd) ? esc(`${nd.getMonth() + 1}/${nd.getDate()} ${String(nd.getHours()).padStart(2, "0")}:${String(nd.getMinutes()).padStart(2, "0")}`) + (nd < new Date() ? ' <span class="ed-late">期限切れ</span>' : "") : '<span class="kc-none">—</span>'}</td>
        <td><select class="ed-nurwho" data-id="${r.id}" style="max-width:140px">${nmNurMemberOpts(r["担当メール"] || "")}</select></td>
        <td>${esc(edListName(r))}</td>` : "";
        const editCells = (_edCrosslost || _edNurture) ? "" : `
        <td><input type="number" min="0" class="ed-f" data-f="hires" value="${esc(g(r, "採用人数", "hires"))}" style="width:64px" /></td>
        <td><input type="text" class="ed-f" data-f="media_tags" value="${esc(g(r, "媒体掲載", "media_tags"))}" placeholder="媒体" style="width:180px" /></td>
        <td><select class="ed-group" data-list="${r._listId}" style="max-width:130px"><option value="">（なし）</option>${(Array.isArray(GROUPS) ? GROUPS : []).map((gr) => `<option value="${gr.id}"${String(gr.id) === String(r._groupId) ? " selected" : ""}>${esc(gr.name)}</option>`).join("")}</select></td>
        <td><select class="ed-owner" data-list="${r._listId}" style="max-width:130px">${(!r._owner || !_edMembers.some((m) => String(m.email).toLowerCase() === String(r._owner).toLowerCase())) ? `<option value="" selected>${r._owner ? esc(String(r._owner).split("@")[0]) : "（不明）"}</option>` : ""}${_edMembers.map((m) => `<option value="${esc(m.email)}"${String(m.email).toLowerCase() === String(r._owner).toLowerCase() ? " selected" : ""}>${esc(m.name || m.email)}</option>`).join("")}</select></td>`;
        const lossCells = _edCrosslost ? `<td>${esc(g(r, "失注理由（大項目）"))}</td><td>${esc(g(r, "失注理由（中項目）"))}</td>${(() => { const v = String(g(r, "失注理由詳細") || ""); return v.length > 36 ? `<td class="kc-rc-long"><div class="kc-clamp">${esc(v)}</div><button type="button" class="kc-more">もっと見る</button></td>` : `<td>${esc(v)}</td>`; })()}<td class="ed-nowrap">${esc(String(g(r, "失注日") || "").slice(0, 10))}</td><td class="ed-nowrap">${esc(String(g(r, "失注後次回アクション日") || "").slice(0, 10))}</td><td>${esc(g(r, "商談所有者"))}</td><td class="ed-nowrap">${esc((r["担当メール"] ? nmMemberName(r["担当メール"]) : "（未割り当て）"))}</td><td class="ed-nowrap">${esc(edListName(r) || "（不明）")}</td>` : "";
        return `<tr data-id="${r.id}">
        <td>${esc(g(r, "ステージ", "stage"))}</td>
        ${_edHasRank ? (() => { const k = r["リサイクルランク"] || ""; const col = { A: ["#e3f5ee", "#0d5b47"], B: ["#fff4dc", "#8a5a00"], C: ["#fde8e8", "#a12a2a"] }[k]; return `<td>${col ? `<span title="${esc(ED_RANK_TIP[k])}" style="display:inline-block;min-width:22px;text-align:center;border-radius:10px;padding:1px 8px;font-weight:700;font-size:11px;background:${col[0]};color:${col[1]}">${k}</span>` : ""}</td>`; })() : ""}
        <td>${esc(g(r, "会社名", "company"))}</td>
        <td>${esc(g(r, "担当者", "person"))}</td>
        <td>${esc(g(r, "電話", "電話番号", "phone"))}</td>
        <td>${esc(g(r, "メール", "メールアドレス", "email"))}</td>
        <td>${esc(g(r, "最終ステータス", "最終結果", "status"))}</td>
        <td style="white-space:nowrap">${(() => { const v = r["最終架電の日時"] || r["最終日時"] || ""; const d0 = v ? new Date(v) : null; return d0 && !isNaN(d0) ? esc(`${String(d0.getFullYear()).slice(2)}/${String(d0.getMonth() + 1).padStart(2, "0")}/${String(d0.getDate()).padStart(2, "0")}`) : '<span class="kc-none">—</span>'; })()}</td>
        <td style="max-width:260px">${(() => { const v = String(r["最終コメント"] || "").replace(/\s+/g, " ").trim(); return v ? `<div title="${esc(v)}" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px">${esc(v)}</div>` : '<span class="kc-none">—</span>'; })()}</td>
        ${_edHasRevive ? `<td style="font-size:11px;color:#0d5b47;max-width:220px">${esc(r["復活の理由"] || "")}</td>` : ""}
        <td class="ed-lostn">${(() => { const c = _edLost && _edLost[r.id]; if (_edLost === null) return '<span class="kc-none">…</span>'; if (!c) return '<span class="kc-none">0</span>'; return `<b class="${c.total >= 2 ? "ed-lost2" : ""}">${c.total}回</b><small>${[c.新規 ? `新規${c.新規}` : "", c.クロス ? `クロス${c.クロス}` : "", c.total - c.新規 - c.クロス ? `他${c.total - c.新規 - c.クロス}` : ""].filter(Boolean).join("・")}${c.last ? `　最後 ${esc(c.last.slice(2).replace(/-/g, "/"))}` : ""}</small>`; })()}</td>
        <td><input type="text" class="ed-f" data-f="industry" value="${esc(g(r, "業種", "industry"))}" placeholder="業種" style="width:130px" /></td>
        ${_edPastLost ? `<td>${esc(edLossBig(r) || "—")}</td>` : ""}
        <td><input type="text" class="ed-f" data-f="employees" value="${esc(g(r, "従業員数", "employees"))}" style="width:70px" /></td>
        ${editCells}
        ${lossCells}
        ${nurCells}
      </tr>`;
      }).join("")
    : `<tr><td colspan="11" class="empty-state" style="padding:18px">条件に合うリードがありません。</td></tr>`;
  if (rowsAll.length > rows.length) {
    tb.insertAdjacentHTML("beforeend", `<tr><td colspan="20" style="padding:12px;text-align:center"><span class="kc-none">${rows.length.toLocaleString()} / ${rowsAll.length.toLocaleString()} 件を表示中</span> <button type="button" class="btn-ghost" data-ed-more style="margin-left:8px">さらに 500 件表示</button></td></tr>`);
    tb.querySelector("[data-ed-more]").addEventListener("click", () => { _edShowN += 500; edRenderBody(); });
  }
  tb.querySelectorAll(".ed-nurwho").forEach((sel) => sel.addEventListener("change", () => edNurMove([sel.dataset.id], sel.value)));
  tb.querySelectorAll(".ed-group").forEach((sel) => sel.addEventListener("change", async () => {
    const list = sel.dataset.list; const gid = sel.value; const gname = gid ? ((GROUPS.find((x) => String(x.id) === String(gid)) || {}).name || "") : "";
    sel.style.outline = "2px solid #f0b429";
    try {
      const r = await fetch(`/api/calls/lists/${encodeURIComponent(list)}/group`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: gid || null }) });
      if (!r.ok) throw new Error();
      _edRows.forEach((x) => { if (String(x._listId) === String(list)) { x._groupId = gid; x._group = gname; } });
      if (_edLists[list]) { _edLists[list].group_id = gid; _edLists[list].group_name = gname; }
      sel.style.outline = "2px solid #1d9e75"; setTimeout(() => (sel.style.outline = ""), 800);
    } catch { sel.style.outline = "2px solid #e06b5e"; }
  }));
  tb.querySelectorAll(".ed-owner").forEach((sel) => sel.addEventListener("change", async () => {
    const list = sel.dataset.list; const owner = sel.value;
    if (!owner || !/^\d+$/.test(String(list || ""))) { edRenderBody(); return; }   // 所有者が分からない行・リストが決まらない行では変えない
    if (!confirm(`このリストの所有者を変更します（担当もそろえます）。よろしいですか？`)) { edRenderBody(); return; }
    sel.style.outline = "2px solid #f0b429";
    try {
      const r = await fetch(`/api/calls/lists/${encodeURIComponent(list)}/owner`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, reassign: true }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "");
      _edRows.forEach((x) => { if (String(x._listId) === String(list)) x._owner = owner; });
      if (_edLists[list]) _edLists[list].owner = owner;
      sel.style.outline = "2px solid #1d9e75"; setTimeout(() => (sel.style.outline = ""), 800);
    } catch (e) { sel.style.outline = "2px solid #e06b5e"; }
  }));
  tb.querySelectorAll(".ed-f").forEach((inp) => inp.addEventListener("change", async () => {
    const tr = inp.closest("tr"); const id = tr && tr.dataset.id; if (!id) return;
    const body = {}; body[inp.dataset.f] = inp.value;
    const row = _edRows.find((x) => String(x.id) === String(id));
    if (row) { const map = { employees: "従業員数", hires: "採用人数", media_tags: "媒体掲載", industry: "業種" }; row[map[inp.dataset.f]] = inp.value; if (inp.dataset.f === "industry") row.industry = inp.value; }
    inp.style.outline = "2px solid #f0b429";
    try { const rr = await fetch(`/api/calls/targets/${encodeURIComponent(id)}/fields`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (!rr.ok) throw new Error(); inp.style.outline = "2px solid #1d9e75"; setTimeout(() => (inp.style.outline = ""), 800); }
    catch { inp.style.outline = "2px solid #e06b5e"; }
  }));
}
function edRender() {
  const tbl = $("edTable"); if (!tbl) return;
  if (!$("edTbody")) edBuildTable();
  edRenderBody();
}

// グループ別ビュー：あるグループのリストを、メンバー横断で一覧表示（押すとプレビュー）
async function asLoadGroup(gid, gname) {
  const box = $("asCards");
  if (!box) return;
  box.classList.remove("kc-lists-grid");
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const d = await (await fetch("/api/calls/lists-by-group?group=" + encodeURIComponent(gid))).json();
    const items = d.items || [];
    box.innerHTML =
      `<div class="kc-mem-head"><button type="button" class="kc-mem-back" id="asgBack">← 戻る</button><span class="kc-mem-title">${esc(gname || "グループ")}（${items.length}リスト）</span></div>` +
      (items.length
        ? '<div class="kc-lists kc-lists-grid">' + items.map((x) =>
            `<div class="kc-list-card" data-id="${x.id}" data-name="${esc(x.name)}" data-owner="${esc(x.owner)}">
               <div class="kc-list-name">${esc(x.name)}</div>
               <div class="kc-list-meta"><span class="kc-list-chip">全 ${x.全部}件</span> <span class="kc-list-chip">残 ${x.残り}件</span> <span class="kc-list-chip grp">${esc(x.owner || "")}</span></div>
             </div>`).join("") + "</div>"
        : '<div class="empty-state">このグループのリストはありません。</div>');
    const bk = $("asgBack");
    if (bk) bk.addEventListener("click", asLoad);
    box.querySelectorAll(".kc-list-card").forEach((c) =>
      c.addEventListener("click", () => openSplit(c.dataset.id, c.dataset.name, c.dataset.owner, c.dataset.owner)));
  } catch (e) { box.innerHTML = '<div class="empty-state">読み込めませんでした</div>'; }
}
async function asLoadMember(email, name) {
  await loadGroups();
  const box = $("asCards");
  if (!box) return;
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const d = await (await fetch("/api/calls/lists?member=" + encodeURIComponent(email))).json();
    // 個別ビューでは「アーカイブ」「リサイクル」のカードは出さない（まとめのカードだけにする）
    const items = (d.items || []).filter((x) => {
      const nm = String(x.name || "").trim();
      return nm !== "アーカイブ" && nm !== "リサイクル";
    });
    box.classList.remove("kc-lists-grid");
    const head =
      `<div class="kc-mem-head">` +
      `<button type="button" class="kc-mem-back" id="asBack">← 戻る</button>` +
      `<span class="kc-mem-title">${esc(name || email)} のリスト</span>` +
      `</div>` +
      `<div class="kc-rev-add">
         <span class="note">リサイクル復活リストを追加：</span>
         <select id="asRevGrp"><option value="">グループを選ぶ…</option>${
           GROUPS.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>
         <button type="button" class="btn ghost" id="asRevAdd">＋ 復活リストを作る</button>
         <span class="rev-status" id="asRevSt"></span>
       </div>
       <div class="oz-bar" id="ozBar" hidden>
         <span id="ozBarN" class="oz-bar-n">0件選択中</span>
         <select id="ozMoveTo" class="kc-input" style="max-width:180px"><option value="">別の担当へ移す…</option></select>
         ${canHideList ? '<button type="button" class="btn ghost" id="ozHide">非表示にする</button>' : ""}
         <button type="button" class="btn ghost" id="ozClear">選択解除</button>
         <span class="rev-status" id="ozBarSt"></span>
       </div>`;
    if (!items.length) {
      box.innerHTML = head + '<div class="empty-state">このメンバーのリストはまだありません。</div>';
    } else {
      box.innerHTML = head + '<div class="oz-list">' + items.map((x) => {
        const total = Number(x["全部"] || 0), left = Number(x["残り"] || 0);
        const pct = total ? Math.round(left / total * 100) : 0;
        const col = pct >= 60 ? "#1d9e75" : pct >= 25 ? "#f0b429" : "#e06b5e";
        return `
        <div class="oz-card${x.hidden ? " oz-hidden" : ""}" data-id="${x.id}">
          <span class="oz-card-top" style="background:${col}"></span>
          <input type="checkbox" class="oz-sel" data-id="${x.id}" data-name="${esc(x.name)}" title="選択" onclick="event.stopPropagation()" />
          <div class="oz-card-body">
            <div class="oz-card-name">${esc(x.name)}${x.hidden ? '<span class="kc-list-chip hid">非表示中</span>' : ""}</div>
            <div class="oz-card-sub">残 ${left} / 全 ${total}${x["自分のぶん"] && x["自分のぶん"] !== total ? ` ・ この人 ${x["自分のぶん"]}` : ""}</div>
            <div class="oz-card-bar"><div style="width:${Math.max(4, pct)}%;background:${col}"></div></div>
            ${x.group_name ? `<span class="kc-list-chip grp">${esc(x.group_name)}</span>` : `<span class="kc-list-chip nogrp">未設定</span>`}
            <span class="oz-card-go" aria-hidden="true">›</span>
          </div>
        </div>`; }).join("") + '</div>';
      // カードをクリック → そのリストの詳細（プレビュー＋操作）を開く。チェックボックスは選択用。
      box.querySelectorAll(".oz-card").forEach((card) => card.addEventListener("click", (e) => {
        if (e.target.closest(".oz-sel")) return;
        const id = card.dataset.id; const x = items.find((y) => String(y.id) === String(id)); if (!x) return;
        openSplit(x.id, x.name, email, name);
      }));
      // 選択して「別の担当へ移す／非表示」まとめ操作
      (async () => {
        const bar = $("ozBar"), nEl = $("ozBarN"), sel = () => [...box.querySelectorAll(".oz-sel:checked")];
        const refresh = () => { const n = sel().length; if (bar) bar.hidden = n === 0; if (nEl) nEl.textContent = `${n}件選択中`; };
        box.querySelectorAll(".oz-sel").forEach((c) => c.addEventListener("change", refresh));
        // 移動先メンバー
        let memOpts = "";
        try { const m = await (await fetch("/api/calls/members")).json(); const list = (m.items || []).filter((x) => String(x.email).toLowerCase() !== String(email).toLowerCase() && !EX_OWNERS.includes(String(x.email || "").toLowerCase())); memOpts = list.map((x) => `<option value="${esc(x.email)}">${esc(x.name || x.email)} へ移す</option>`).join(""); } catch {}
        const mt = $("ozMoveTo");
        if (mt) mt.innerHTML = '<option value="">別の担当へ移す…</option>' + memOpts;
        // 各行の「⋯ → 担当」から1リストだけ移す
        const moveList = async (listId, owner, nm, ownerNm) => {
          if (!owner) return;
          if (!confirm(`「${nm}」を ${ownerNm} に移しますか？（担当もそろえます）`)) return;
          try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/owner`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, reassign: true }) }); if (!r.ok) throw new Error(); asLoadMember(email, name); } catch { alert("移せませんでした"); }
        };
        box.querySelectorAll(".oz-move-one").forEach((se) => {
          se.innerHTML = '<option value="">別の担当へ移す…</option>' + memOpts;
          se.addEventListener("change", () => moveList(se.dataset.list, se.value, se.dataset.name, (se.options[se.selectedIndex] || {}).textContent || se.value));
          se.addEventListener("click", (e) => e.stopPropagation());
        });
        if (mt) mt.addEventListener("change", async () => {
          const owner = mt.value; const ids = sel(); mt.value = "";
          if (!owner || !ids.length) return;
          const nm = (mt.options[mt.selectedIndex] || {}).textContent || owner;
          if (!confirm(`選択した ${ids.length} リストを ${nm}（担当もそろえます）。よろしいですか？`)) return;
          const st = $("ozBarSt"); if (st) st.textContent = "移動中…";
          let ok = 0;
          for (const c of ids) { try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(c.dataset.id)}/owner`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, reassign: true }) }); if (r.ok) ok++; } catch {} }
          if (st) st.textContent = `${ok}件 移しました`;
          asLoadMember(email, name);
        });
        const hide = $("ozHide");
        if (hide) hide.addEventListener("click", async () => {
          const ids = sel(); if (!ids.length) return;
          if (!confirm(`選択した ${ids.length} リストを非表示にしますか？`)) return;
          const st = $("ozBarSt"); if (st) st.textContent = "処理中…";
          let ok = 0;
          for (const c of ids) { try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(c.dataset.id)}/hidden`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) }); if (r.ok) ok++; } catch {} }
          if (st) st.textContent = `${ok}件 非表示にしました`;
          asLoadMember(email, name);
        });
        const clr = $("ozClear");
        if (clr) clr.addEventListener("click", () => { box.querySelectorAll(".oz-sel:checked").forEach((c) => (c.checked = false)); refresh(); });
        refresh();
      })();
      box.querySelectorAll("[data-sffill]").forEach((b) => b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const id = b.dataset.sffill;
        const call = async (dryRun) => (await (await fetch(`/api/calls/lists/${id}/fill-from-sf`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ dryRun }),
        })).json());
        b.disabled = true; const bo = b.textContent; b.textContent = "調べています…";
        try {
          const d = await call(true);
          if (d.error) throw new Error(d.error);
          const rows = d.例 || [];
          const inner =
            `<p class="note" style="margin:0 0 8px">Salesforceから読み取りました（紐づいているリードはそのリードから、紐づいていないものは電話番号で探します）。
               入れられる <b>${d.入った}</b>件／候補が複数（自動では入れません） <b>${d.候補が複数}</b>件／見つからない <b>${d.見つからない}</b>件。
               空欄のところにだけ入ります。</p>` +
            (rows.length
              ? `<div class="lst-wrap" style="max-height:52vh;overflow:auto"><table class="lst-tbl"><thead><tr>
                   <th>会社名</th><th>電話</th><th>入る名前</th><th>入るメール</th><th>紐づけ</th>
                 </tr></thead><tbody>` +
                rows.map((x) => `<tr>
                   <td class="lst-name">${esc(x.会社 || "")}</td>
                   <td>${esc(x.電話 || "")}</td>
                   <td>${esc(x.名前 || "") || '<span class="kc-none">—</span>'}</td>
                   <td>${esc(x.メール || "") || '<span class="kc-none">—</span>'}</td>
                   <td>${x.紐づけ ? "つける" : '<span class="kc-none">—</span>'}</td>
                 </tr>`).join("") + `</tbody></table></div>`
              : '<div class="empty-state">入れられるものはありませんでした。</div>') +
            `<div class="kc-modal-foot" style="margin-top:10px">
               ${rows.length ? '<button type="button" class="btn" id="sfFillGo">この内容で入れる</button>' : ""}
               <button type="button" class="btn ghost" id="sfFillNo">閉じる</button>
               <span class="rev-status" id="sfFillSt"></span>
             </div>`;
          const m = openModal("SFから補う（プレビュー）", inner);
          m.el.querySelector("#sfFillNo").addEventListener("click", () => m.close());
          const go = m.el.querySelector("#sfFillGo");
          if (go) go.addEventListener("click", async () => {
            go.disabled = true;
            const st = m.el.querySelector("#sfFillSt");
            if (st) st.textContent = "入れています…";
            try {
              const r = await call(false);
              if (r.error) throw new Error(r.error);
              if (st) st.textContent = `${r.入った}件に入れました`;
              setTimeout(() => { m.close(); asLoadMember(email, name); }, 900);
            } catch (e) { if (st) st.textContent = "失敗：" + e.message; go.disabled = false; }
          });
        } catch (e) { alert("できませんでした：" + e.message); }
        finally { b.disabled = false; b.textContent = bo; }
      }));
      box.querySelectorAll("[data-hide]").forEach((b) => b.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const to = b.dataset.now === "1" ? false : true;
        if (to && !confirm("このリストを非表示にします。かける画面やリスト管理から見えなくなります（中身は消えません）。よろしいですか？")) return;
        b.disabled = true;
        try {
          const r = await fetch(`/api/calls/lists/${b.dataset.hide}/hidden`, {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ hidden: to }),
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "変えられませんでした");
          asLoadMember(email, name);
        } catch (e) { alert("できませんでした：" + e.message); b.disabled = false; }
      }));
      box.querySelectorAll(".kc-grp-sel").forEach((sel) => sel.addEventListener("change", async () => {
        try {
          const r = await fetch(`/api/calls/lists/${sel.dataset.list}/group`, {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ groupId: sel.value ? Number(sel.value) : null }),
          });
          if (!r.ok) throw new Error((await r.json()).error || "変えられませんでした");
          say("clStatus", "グループを変えました", 4000);
          const card = sel.closest(".kc-list-card");
          const chip = card ? card.querySelector(".kc-list-chip.grp, .kc-list-chip.nogrp") : null;
          if (chip) {
            const g = GROUPS.find((x2) => String(x2.id) === sel.value);
            chip.textContent = g ? g.name : "グループ未設定";
            chip.className = "kc-list-chip " + (g ? "grp" : "nogrp");
          }
        } catch (e) { alert("できませんでした：" + e.message); }
      }));
      box.querySelectorAll(".kc-list-card").forEach((c) =>
        c.addEventListener("click", () => openSplit(c.dataset.id, (c.querySelector(".kc-list-name") || {}).textContent || "", email, name)));
      box.querySelectorAll(".kc-list-del").forEach((b) =>
        b.addEventListener("click", (e) => { e.stopPropagation(); deleteListCard(b.dataset.del, () => asLoadMember(email, name)); }));
    }
    const bk = $("asBack");
    if (bk) bk.addEventListener("click", asLoad);
    const revAdd = $("asRevAdd");
    if (revAdd) revAdd.addEventListener("click", async () => {
      const gsel = $("asRevGrp");
      const gid = gsel ? Number(gsel.value) : 0;
      const gname = gsel && gsel.selectedIndex > 0 ? gsel.options[gsel.selectedIndex].text : "";
      if (!gid) { say("asRevSt", "グループを選んでください", 4000); return; }
      const listName = `【復活】${gname} - ${name || email}`;
      revAdd.disabled = true; say("asRevSt", "作っています…");
      try {
        const r = await fetch("/api/calls/recycle-revival-lists", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ groupId: gid, member: email, name: listName }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "作れませんでした");
        say("asRevSt", `「${d.name}」を用意しました`, 5000);
        asLoadMember(email, name);   // 一覧を出し直す
      } catch (e) { say("asRevSt", "失敗：" + e.message, 6000); }
      finally { revAdd.disabled = false; }
    });
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// アーカイブ／リサイクルのカードを押したら、「かける」に移って、そのまとめビューを開く
function openStageCard(kind, label) {
  callAsMember = "";
  const sel = $("clList");
  if (sel) {
    if (!sel.querySelector(`option[value="${kind}"]`)) {
      const o = document.createElement("option"); o.value = kind; o.textContent = label; sel.appendChild(o);
    }
    sel.value = kind;
    listId = kind;
    rememberListId(kind);
    loadTable();
  }
  document.querySelectorAll(".kc-pane").forEach((el) => { el.hidden = el.dataset.p !== "call"; });
  document.querySelectorAll(".kc-side .side-item").forEach((a) => {
    a.classList.toggle("active", (a.getAttribute("href") || "") === "/kincall");
  });
  history.replaceState(null, "", "/kincall");
}

// カードを押したら「かける」に移り、そのリストを選ぶ
function selectListAndCall(id, member) {
  callAsMember = String(member || "").trim().toLowerCase();
  const sel = $("clList");
  if (sel) {
    sel.value = String(id);
    listId = Number(id) || 0;
    rememberListId(id);   // 選んだリストを覚える
    loadTable();
  }
  // 「かける」画面に切り替える（再読み込みしない）
  document.querySelectorAll(".kc-pane").forEach((el) => { el.hidden = el.dataset.p !== "call"; });
  document.querySelectorAll(".kc-side .side-item").forEach((a) => {
    a.classList.toggle("active", (a.getAttribute("href") || "") === "/kincall");
  });
  history.replaceState(null, "", "/kincall");
}

// カードの × で、そのリストを削除する
async function deleteListCard(id, after) {
  const card = document.querySelector(`.kc-list-card[data-id="${id}"]`);
  const name = card ? ((card.querySelector(".kc-list-name") || {}).textContent || "") : "";
  if (!confirm(`リスト「${name}」を、中身ごと消します。戻せません。よろしいですか？`)) return;
  say("asStatus", "消しています…");
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!r.ok) throw new Error("消せませんでした");
    say("asStatus", `「${name}」を消しました`, 8000);
    (typeof after === "function" ? after : asLoad)();  // 元の画面を描き直す
    loadLists();  // 「かける」のリスト選び欄も更新する
  } catch (e) { say("asStatus", "失敗：" + e.message, 8000); }
}

// いまの配り具合
async function asNow() {
  const box = $("asNow");
  const id = $("asList").value;
  if (!box || !id) return;
  box.innerHTML = "読み込んでいます…";
  try {
    const d = await (await fetch(`/api/calls/assign?list=${encodeURIComponent(id)}`)).json();
    const items = d.items || [];
    box.innerHTML = items.length
      ? `<table class="sh-table"><tr><th>かける人</th><th>全部</th><th>済み</th><th>残り</th></tr>` +
        items.map((x) => `<tr${x.email ? "" : ' class="ml-ng"'}>
          <td>${esc(x.name)}</td><td>${x["全部"]}</td><td>${x["済み"]}</td><td>${x["残り"]}</td>
        </tr>`).join("") + `</table>`
      : `<div class="note">まだ中身がありません。</div>`;
  } catch (e) { box.innerHTML = "読み込めませんでした：" + esc(e.message); }
}

// かける人の一覧
async function asWho() {
  const box = $("asWho");
  if (!box) return;
  try {
    const d = await (await fetch("/api/calls/members")).json();
    const items = d.items || [];
    box.innerHTML = items.length
      ? `<div class="as-who">` + items.map((m) => `
          <label class="as-who-row">
            <input type="checkbox" class="as-pick" value="${esc(m.email)}" />
            <span class="as-who-n">${esc(m.name)}</span>
            ${m["kincallだけ"] ? '<span class="as-tag">kincallだけ</span>' : ""}
            ${m["インサイド"] ? '<span class="as-tag as-tag-i">インサイド</span>' : ""}
          </label>`).join("") + `</div>`
      : `<div class="note">メンバーがいません。設定→メンバー管理で追加してください。</div>`;
  } catch (e) { box.innerHTML = "読み込めませんでした：" + esc(e.message); }
}

async function asAssign(clear) {
  const id = $("asList").value;
  if (!id) { say("asStatus", "リストを選んでください", 5000); return; }
  if (clear) {
    if (!confirm("配ったものを全部戻します。よろしいですか？（済みのものはそのままです）")) return;
    say("asStatus", "戻しています…");
    try {
      const d = await (await fetch("/api/calls/assign/clear", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ listId: Number(id) }),
      })).json();
      say("asStatus", `${d["戻した数"]}件を戻しました`, 8000);
      asNow();
    } catch (e) { say("asStatus", "失敗：" + e.message, 8000); }
    return;
  }
  const emails = [...document.querySelectorAll(".as-pick:checked")].map((c) => c.value);
  if (!emails.length) { say("asStatus", "かける人を選んでください", 5000); return; }
  say("asStatus", "配っています…");
  try {
    const d = await (await fetch("/api/calls/assign", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ listId: Number(id), emails, redo: $("asRedo").checked }),
    })).json();
    if (d.error) throw new Error(d.error);
    say("asStatus", `${d["配った数"]}件を${d["人数"]}人に配りました${d["ジャッジ除外"] ? `（ジャッジ ${d["ジャッジ除外"]}件は配っていません）` : ""}`, 8000);
    asNow();
  } catch (e) { say("asStatus", "失敗：" + e.message, 8000); }
}

document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  if (t.id === "asReload") { ev.preventDefault(); asNow(); }
  if (t.id === "asGo") { ev.preventDefault(); asAssign(false); }
  if (t.id === "asClear") { ev.preventDefault(); asAssign(true); }
});
document.addEventListener("change", (ev) => {
  if (ev.target && ev.target.id === "asList") { asNow(); }
});


// ───────────────────────────────────────────────────────────
// リスト管理：中身をしぼって消す
// ───────────────────────────────────────────────────────────
async function dlFacets() {
  const box = $("dlFacets");
  const id = $("asList") && $("asList").value;
  if (!box || !id) return;
  box.innerHTML = "読み込んでいます…";
  try {
    const d = await (await fetch(`/api/calls/facets?list=${encodeURIComponent(id)}`)).json();
    if (d.error) throw new Error(d.error);
    const 並べる = (title, key, items) =>
      `<div class="dl-group">
         <div class="dl-lb">${title}</div>
         <div class="dl-list">
           ${(items || []).map((x) => `
             <label class="dl-row">
               <input type="checkbox" class="dl-${key}" value="${esc(x["生"] || "")}" />
               <span>${esc(x["値"])}</span>
               <span class="dl-n">${x["件数"]}</span>
             </label>`).join("")}
         </div>
       </div>`;
    box.innerHTML =
      `<div class="dl-facets">` +
      並べる("ステージ", "stage", d["ステージ"]) +
      並べる("最終ステータス", "status", d["最終ステータス"]) +
      `</div>`;
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

function dlCond() {
  return {
    listId: Number($("asList").value),
    stages: [...document.querySelectorAll(".dl-stage:checked")].map((c) => c.value),
    statuses: [...document.querySelectorAll(".dl-status:checked")].map((c) => c.value),
    hist: $("dlHist").value,
  };
}

async function dlCount() {
  say("dlStatus", "数えています…");
  try {
    const d = await (await fetch("/api/calls/targets/count", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(dlCond()),
    })).json();
    if (d.error) throw new Error(d.error);
    say("dlStatus", `この条件だと ${d["件数"]}件 消えます`, 10000);
  } catch (e) { say("dlStatus", "失敗：" + e.message, 8000); }
}

async function dlDelete() {
  const c = dlCond();
  if (!c.stages.length && !c.statuses.length && !c.hist) {
    say("dlStatus", "消すものの条件を選んでください", 6000);
    return;
  }
  // 何件消えるかを先に出してから確かめる
  let n = 0;
  try {
    const d = await (await fetch("/api/calls/targets/count", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c),
    })).json();
    n = d["件数"] || 0;
  } catch {}
  if (!n) { say("dlStatus", "この条件に当てはまるものがありません", 6000); return; }
  if (!confirm(`${n}件を消します。戻せません。よろしいですか？`)) return;
  say("dlStatus", "消しています…");
  try {
    const d = await (await fetch("/api/calls/targets/delete", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c),
    })).json();
    if (d.error) throw new Error(d.error);
    say("dlStatus", `${d["消した数"]}件を消しました`, 10000);
    dlFacets(); asNow(); loadLists();
  } catch (e) { say("dlStatus", "失敗：" + e.message, 8000); }
}

async function dlDeleteList() {
  const sel = $("asList");
  const name = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : "";
  if (!sel.value) return;
  if (!confirm(`リスト「${name}」を、中身ごと消します。戻せません。よろしいですか？`)) return;
  say("dlStatus", "消しています…");
  try {
    const r = await fetch(`/api/calls/lists/${encodeURIComponent(sel.value)}`, { method: "DELETE" });
    if (!r.ok) throw new Error("消せませんでした");
    say("dlStatus", `「${name}」を消しました`, 10000);
    asLoad(); loadLists();
  } catch (e) { say("dlStatus", "失敗：" + e.message, 8000); }
}

document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  if (t.id === "dlCount") { ev.preventDefault(); dlCount(); }
  if (t.id === "dlGo") { ev.preventDefault(); dlDelete(); }
  if (t.id === "dlList") { ev.preventDefault(); dlDeleteList(); }
});
document.addEventListener("change", (ev) => {
  if (ev.target && ev.target.id === "asList") dlFacets();
});

// リストを押したときの絞り込み画面。条件に合うものを、自分のリストとして切り出す。
async function openSplit(listId, listName, memberEmail, memberName) {
  const box = $("asCards");
  if (!box) return;
  box.classList.remove("kc-lists-grid");
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const d = await (await fetch("/api/calls/targets?list=" + encodeURIComponent(listId))).json();
    const rows = d.items || [];
    const uniq = (key) => [...new Set(rows.map((r) => String(r[key] || "").trim()).filter(Boolean))].sort();
    const stages = uniq("ステージ").length ? uniq("ステージ") : uniq("stage");
    const statuses = uniq("最終ステータス").length ? uniq("最終ステータス") : uniq("status");

    box.innerHTML =
      `<div class="kc-mem-head">
         <button type="button" class="kc-mem-back" id="spBack">← 戻る</button>
         <span class="kc-mem-title">${esc(listName)}（${rows.length}件）から絞り込む</span>
         ${iAmCloser ? `<button type="button" class="btn kc-outline" id="spToSf" style="margin-left:auto">SFに反映</button>` : ""}
         ${iAmRedistributor ? `<button type="button" class="btn kc-outline" id="spRedist" style="margin-left:8px">他のメンバーに割り振る</button>` : ""}
         ${iAmCloser ? `<button type="button" class="btn" id="spAddMore"${iAmCloser ? ' style="margin-left:8px"' : ''}>＋ このリストに追加</button>` : ""}
       </div>
       <div class="kc-split">
         <div class="kc-split-row" style="border-bottom:1px solid #e6ece9;padding-bottom:10px;margin-bottom:6px">
           <label>今のリストの名前 <input type="text" id="spRename" style="min-width:280px" value="${esc(listName)}" /></label>
           <button class="btn ghost" id="spRenameBtn">名前を変える</button>
           <span class="rev-status" id="spRenameSt"></span>
         </div>
         <div class="kc-split-row"><label>探す <input type="text" id="spQ" placeholder="会社名・担当者・電話" /></label></div>
         <div class="kc-split-row"><label class="ks-check"><input type="checkbox" id="spUndone" checked /> まだかけていないものだけ</label></div>
         ${stages.length ? `<div class="kc-split-row"><div class="kc-split-lb">ステージ</div><div class="kc-split-opts">` +
           stages.map((v) => `<label class="ks-check"><input type="checkbox" class="sp-stage" value="${esc(v)}" /> ${esc(v)}</label>`).join("") +
           `</div></div>` : ""}
         ${statuses.length ? `<div class="kc-split-row"><div class="kc-split-lb">最終ステータス</div><div class="kc-split-opts">` +
           statuses.map((v) => `<label class="ks-check"><input type="checkbox" class="sp-status" value="${esc(v)}" /> ${esc(v)}</label>`).join("") +
           `</div></div>` : ""}
         <div class="kc-split-row"><label>新しいリストの名前 <input type="text" id="spName" style="min-width:280px" value="${esc(listName)}（絞り込み）" /></label></div>
         <div class="kc-split-row">
           <button class="btn" id="spMake">この条件で自分のリストを作る</button>
           <button class="btn ghost" id="spOpen">このリストでかける</button>
           <span class="rev-status" id="spStatus"></span>
         </div>
         <div class="kc-split-row" style="margin-top:6px;border-top:1px solid #e6ece9;padding-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
           <span class="kc-split-lb" style="margin:0">このリストを</span>
           <select id="spMoveTo" class="kc-input" style="max-width:200px"><option value="">別の担当へ移す…</option></select>
           <select id="spGroup" class="kc-input" style="max-width:180px"><option value="">グループを変える…</option>${(Array.isArray(GROUPS) ? GROUPS : []).map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>
           ${canHideList ? '<button class="btn ghost" id="spHide">非表示にする</button>' : ""}
           <button class="btn ghost" id="spDel" style="color:#c0392b;border-color:#f0d4cf">削除</button>
           <span class="rev-status" id="spOpSt"></span>
         </div>
         <div class="kc-split-row" style="margin-top:6px;border-top:1px solid #e6ece9;padding-top:10px"><div class="kc-split-lb">プレビュー（先頭 ${Math.min(50, rows.length)} 件）</div></div>
         <div class="kc-prev-wrap" id="spPreview"></div>
       </div>`;

    // リストの中身をプレビュー表示（先頭50件）
    {
      const prev = $("spPreview");
      if (prev) {
        const g = (r, ...keys) => { for (const k of keys) if (r[k]) return String(r[k]); return ""; };
        if (!rows.length) prev.innerHTML = '<div class="note">このリストにリードがありません。</div>';
        else prev.innerHTML =
          '<table class="kc-table kc-prev"><thead><tr><th>会社名</th><th>担当者</th><th>電話</th><th>ステージ</th><th>最終ステータス</th></tr></thead><tbody>' +
          rows.slice(0, 50).map((r) => `<tr><td>${esc(g(r, "会社名", "company"))}</td><td>${esc(g(r, "担当者", "person"))}</td><td>${esc(g(r, "電話", "電話番号", "phone"))}</td><td>${esc(g(r, "ステージ", "stage"))}</td><td>${esc(g(r, "最終ステータス", "最終結果", "status"))}</td></tr>`).join("") +
          "</tbody></table>" + (rows.length > 50 ? `<div class="note">ほか ${rows.length - 50} 件</div>` : "");
      }
    }

    const back = $("spBack");
    if (back) back.addEventListener("click", () => asLoadMember(memberEmail, memberName));
    const open = $("spOpen");
    if (open) open.addEventListener("click", () => selectListAndCall(listId, memberEmail));
    // 別の担当へ移す
    const spMove = $("spMoveTo"), spOpSt = $("spOpSt");
    if (spMove) {
      try { const m = await (await fetch("/api/calls/members")).json(); spMove.innerHTML = '<option value="">別の担当へ移す…</option>' + (m.items || []).filter((x) => String(x.email).toLowerCase() !== String(memberEmail).toLowerCase() && !EX_OWNERS.includes(String(x.email || "").toLowerCase())).map((x) => `<option value="${esc(x.email)}">${esc(x.name || x.email)} へ移す</option>`).join(""); } catch {}
      spMove.addEventListener("change", async () => {
        const owner = spMove.value; if (!owner) return;
        const nm = (spMove.options[spMove.selectedIndex] || {}).textContent || owner;
        if (!confirm(`「${listName}」を ${nm}（担当もそろえます）。よろしいですか？`)) { spMove.value = ""; return; }
        if (spOpSt) spOpSt.textContent = "移動中…";
        try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/owner`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner, reassign: true }) }); if (!r.ok) throw new Error(); asLoadMember(memberEmail, memberName); } catch { if (spOpSt) spOpSt.textContent = "失敗"; }
      });
    }
    const spGroup = $("spGroup");
    if (spGroup) spGroup.addEventListener("change", async () => {
      if (spOpSt) spOpSt.textContent = "変更中…";
      try { await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/group`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId: spGroup.value || null }) }); if (spOpSt) spOpSt.textContent = "グループを変えました"; } catch { if (spOpSt) spOpSt.textContent = "失敗"; }
    });
    const spHide = $("spHide");
    if (spHide) spHide.addEventListener("click", async () => {
      if (!confirm(`「${listName}」を非表示にしますか？`)) return;
      try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/hidden`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) }); if (!r.ok) throw new Error(); asLoadMember(memberEmail, memberName); } catch { if (spOpSt) spOpSt.textContent = "失敗"; }
    });
    const spDel = $("spDel");
    if (spDel) spDel.addEventListener("click", async () => {
      if (!confirm(`「${listName}」を削除しますか？（Salesforce側のリードは残ります）`)) return;
      try { const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}`, { method: "DELETE" }); if (!r.ok) throw new Error(); asLoadMember(memberEmail, memberName); } catch { if (spOpSt) spOpSt.textContent = "失敗"; }
    });

    // クローザー：このリストに、SFレポート／CSVから追加する（リスト作成タブを使う）
    const addMore = $("spAddMore");
    if (addMore) addMore.addEventListener("click", () => goAppendToList(listId, listName));
    const redist = $("spRedist");
    if (redist) redist.addEventListener("click", () => openRedistribute(listId, listName, memberEmail, memberName));
    const toSf = $("spToSf");
    if (toSf) toSf.addEventListener("click", () => runToSf(listId, listName, toSf));

    // 今のリストの名前を変える
    const renameBtn = $("spRenameBtn");
    if (renameBtn) renameBtn.addEventListener("click", async () => {
      const st = $("spRenameSt");
      const 新名 = ($("spRename") && $("spRename").value.trim()) || "";
      if (!新名) { if (st) st.textContent = "名前を入れてください"; return; }
      if (st) st.textContent = "変えています…";
      try {
        const r = await fetch(`/api/calls/lists/${encodeURIComponent(listId)}/name`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: 新名 }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "変えられませんでした");
        listName = d.name || 新名;
        const title = document.querySelector(".kc-mem-title");
        if (title) title.textContent = `${listName}（${rows.length}件）から絞り込む`;
        const spN = $("spName"); if (spN) spN.value = `${listName}（絞り込み）`;
        if (st) st.textContent = "変えました";
        setTimeout(() => { if (st) st.textContent = ""; }, 5000);
        loadLists();
      } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
    });

    const make = $("spMake");
    if (make) make.addEventListener("click", async () => {
      const say = (m) => { const e = $("spStatus"); if (e) e.textContent = m || ""; };
      const name = ($("spName") && $("spName").value.trim()) || "";
      if (!name) { say("名前を入れてください"); return; }
      say("作っています…");
      try {
        const body = {
          list: listId, name,
          q: ($("spQ") && $("spQ").value.trim()) || "",
          onlyUndone: !!($("spUndone") && $("spUndone").checked),
          stages: [...document.querySelectorAll(".sp-stage:checked")].map((x) => x.value),
          statuses: [...document.querySelectorAll(".sp-status:checked")].map((x) => x.value),
        };
        const r = await fetch("/api/calls/lists/split", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "作れませんでした");
        say(`「${j.name}」を作りました（${j["件数"]}件${j["重複除外"] ? `／重複を${j["重複除外"]}件外した` : ""}${j["所有者変更"] ? `／所有者を${j["所有者変更"]}件を中澤さんに変更` : ""}）${j["所有者メモ"] ? `　※${j["所有者メモ"]}` : ""}`);
        loadLists();
      } catch (e) { say("失敗：" + e.message); }
    });
  } catch (e) {
    box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// ───────── CSVから作る（クロスリードと突き合わせ） ─────────
// 1行1社で「会社名・担当者名・電話番号・メール」。見出し行があっても飛ばす。
// 求人CSV：1行目を見出しとして、会社名で紐づける行の配列に変換する
function recruitCsvRows(text) {
  const src = String(text || "");
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) { if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === "," || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  row.push(cell); rows.push(row);
  const cells = rows.map((r) => r.map((v) => String(v || "").trim())).filter((r) => r.some((v) => v));
  if (cells.length < 2) return { rows: [], head: [] };
  const head = cells[0];
  let ci = head.findIndex((h) => /企業名|会社名|会社|company/i.test(h));
  if (ci < 0) ci = 0;
  const out = [];
  for (let r = 1; r < cells.length; r++) {
    const line = cells[r];
    const company = String(line[ci] || "").trim();
    if (!company) continue;
    const data = {};
    for (let c = 0; c < head.length; c++) {
      const key = head[c]; const val = (line[c] || "").trim();
      if (!key || c === ci || !val) continue;
      data[key] = val;
    }
    out.push({ company, data });
  }
  return { rows: out, head };
}

function openRecruitImport() {
  const inner =
    `<p class="note" style="margin:0 0 10px">求人情報のCSV（1行目が見出し）を貼り付けるか、ファイルを選んでください。会社名（企業名）で各架電先に紐づけ、かける一覧に列で表示します。もとの見出しをそのまま列名として使います。</p>` +
    `<input type="file" id="rcFile" accept=".csv,text/csv" style="margin-bottom:8px" />` +
    `<textarea id="rcText" placeholder="企業名,担当者名,電話番号,Email,資本金,…,採用人数,掲載終了日" style="width:100%;height:160px;font-size:12px;font-family:monospace"></textarea>` +
    `<div class="modal-actions" style="margin-top:10px"><button type="button" class="btn" id="rcImport">取り込む</button>` +
    `<span class="note" id="rcMsg" style="margin-left:8px"></span></div>`;
  const m = openModal("求人情報を取り込む", inner);
  const fileEl = m.el.querySelector("#rcFile");
  const textEl = m.el.querySelector("#rcText");
  fileEl.addEventListener("change", () => {
    const f = fileEl.files && fileEl.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { textEl.value = String(rd.result || ""); };
    rd.readAsText(f);
  });
  m.el.querySelector("#rcImport").addEventListener("click", async () => {
    const msg = m.el.querySelector("#rcMsg");
    const parsed = recruitCsvRows(textEl.value);
    if (!parsed.rows.length) { msg.textContent = "会社名の入った行が見つかりませんでした。"; return; }
    msg.textContent = `${parsed.rows.length}件を取り込み中…`;
    try {
      const d = await (await fetch("/api/calls/recruit/import", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rows: parsed.rows }),
      })).json();
      if (!d.ok) throw new Error(d.error || "取り込めませんでした");
      msg.textContent = `取り込みました：保存 ${d["保存"]}件${d["スキップ"] ? `／スキップ ${d["スキップ"]}件` : ""}（合計 ${d["合計"]}件）`;
      setTimeout(() => { m.close(); loadTable(); }, 1200);
    } catch (e) { msg.textContent = "できませんでした：" + e.message; }
  });
}

function csvParse(text) {
  const out = [];
  const src = String(text || "");
  if (!src.trim()) return out;

  // 引用符の中のカンマ・改行も正しく扱う
  function splitAll(t) {
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (q) {
        if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === "," || ch === "\t") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (ch !== "\r") cell += ch;
    }
    row.push(cell); rows.push(row);
    return rows.filter((r) => r.some((v) => String(v).trim()));
  }

  const rows = splitAll(src).map((r) => r.map((v) => String(v || "").trim()));
  if (!rows.length) return out;

  const head = rows[0];
  const 見出しっぽい = /会社|company|担当|電話|phone|メール|mail|架電|日付|ステータス|状況|コメント|リード/i.test(head.join(","))
    && !/\d{3,}/.test(head.join(""));
  const 場所 = { company: 0, person: 1, phone: 2, email: 3, callDate: -1, status: -1, comment: -1, leadId: -1, stage: -1 };
  if (見出しっぽい) {
    const norm = (v) => String(v || "").replace(/[\s　_・\/]/g, "").toLowerCase();
    // 言葉の順に探す（前は列の並び順で最初に当たった列を使っていたので、「担当者」の列（リード所有者）が「担当者名」より先にあると、
    //   相手の担当者名にリード所有者が入っていた。2026-11-16 田中さん）。まず同じ名前、次に含む。所有者・作成者の列は使わない
    const NOTP = /所有者|owner|作成者|更新者/i;
    const find = (...words) => { for (const w of words) { const i = head.findIndex((h) => norm(h) === norm(w)); if (i >= 0) return i; } for (const w of words) { const i = head.findIndex((h) => norm(h).includes(norm(w)) && !NOTP.test(h)); if (i >= 0) return i; } return -1; };
    const set = (key, ...words) => { const i = find(...words); if (i >= 0) 場所[key] = i; };
    場所.company = -1; 場所.person = -1; 場所.phone = -1; 場所.email = -1;
    set("company", "会社名/取引先", "会社名", "会社", "取引先", "company");
    set("person", "担当者名", "担当者", "姓", "氏名", "name");
    set("phone", "電話", "phone", "tel");
    set("email", "メール", "mail");
    set("leadId", "リードid", "leadid", "レコードid");
    set("callDate", "最終活動日", "架電日", "コール日", "活動日", "日付");
    set("stage", "リード状況", "リードステータス", "ステージ");
    set("status", "最終活動ステータス", "活動ステータス", "結果");
    if (場所.status < 0) set("status", "ステータス");
    set("comment", "最終活動コメント", "活動コメント", "コメント", "メモ");
    if (場所.company < 0) 場所.company = 0;
  }
  // 「コール結果1：結果 / コール結果1：コメント」…の列を拾う。番号が大きいほど新しい履歴。
  const callCols = [];
  if (見出しっぽい) {
    head.forEach((h, idx) => {
      const m = String(h).match(/コール結果\s*(\d+)\s*[：:]\s*(結果|コメント)/);
      if (!m) return;
      const n = parseInt(m[1], 10);
      let e = callCols.find((x) => x.n === n);
      if (!e) { e = { n, r: -1, c: -1 }; callCols.push(e); }
      if (m[2] === "結果") e.r = idx; else e.c = idx;
    });
    callCols.sort((a, b) => b.n - a.n);   // 大きい番号（新しい）を上にする
  }
  // 「最終活動コメント」列より後ろで、見出しが空の列は「続きのコメント欄」とみなし、
  // すべて最終活動コメントにまとめる（コール結果のように見出しのある列は対象外）。
  const commentTail = [];
  if (見出しっぽい && 場所.comment >= 0) {
    for (let idx = 場所.comment + 1; idx < head.length; idx++) {
      if (String(head[idx] || "").trim() === "") commentTail.push(idx);
    }
  }
  const 取る = (c, i) => (i >= 0 && i < c.length ? c[i] : "");
  // 「架電履歴」列があれば、そこから右の列を、見出しラベル付きで全部まとめてコメントにする。
  const histStart = 見出しっぽい ? head.findIndex((h) => /架電履歴|架電メモ|コール履歴/.test(String(h || ""))) : -1;
  // 最終活動コメント＋その後ろの続き欄を、1つのコメントにまとめる
  const コメントまとめ = (c) => {
    if (histStart >= 0) {
      // 架電履歴以降を、ラベル付き（例「事業部：RI西」）でまとめる
      const parts = [];
      for (let idx = histStart; idx < head.length; idx++) {
        const v = 取る(c, idx).trim();
        if (!v) continue;
        const lbl = String(head[idx] || "").trim();
        parts.push(lbl ? `${lbl}：${v}` : v);
      }
      return parts.join("\n");
    }
    const parts = [];
    const 主 = 取る(c, 場所.comment).trim();
    if (主) parts.push(主);
    for (const idx of commentTail) { const v = 取る(c, idx).trim(); if (v) parts.push(v); }
    return parts.join("\n");
  };
  // その行のコール結果1〜Nを、新しい順にまとめた1つの文字列にする
  const まとめる = (c) => {
    const parts = [];
    for (const cc of callCols) {
      const 結 = 取る(c, cc.r).trim();
      const コ = 取る(c, cc.c).trim();
      if (!結 && !コ) continue;
      parts.push(結 ? (コ ? `${結}\n　${コ}` : 結) : `　${コ}`);
    }
    return parts.join("\n");
  };

  // 標準の項目に割り当てなかった列を「_extra」として、見出し名をキーに丸ごと持つ。
  // （かける一覧で自由に列として出せるようにするため）
  const usedCols = new Set([場所.company, 場所.person, 場所.phone, 場所.email, 場所.leadId,
    場所.callDate, 場所.status, 場所.stage, 場所.comment].filter((i) => i >= 0));
  for (const idx of commentTail) usedCols.add(idx);
  for (const cc of callCols) { if (cc.r >= 0) usedCols.add(cc.r); if (cc.c >= 0) usedCols.add(cc.c); }
  if (histStart >= 0) for (let idx = histStart; idx < head.length; idx++) usedCols.add(idx);
  const extraOf = (c) => {
    if (!見出しっぽい) return {};
    const o = {};
    for (let idx = 0; idx < head.length; idx++) {
      if (usedCols.has(idx)) continue;
      const key = String(head[idx] || "").trim();
      const val = 取る(c, idx).trim();
      if (key && val) o[key] = val;
    }
    return o;
  };

  for (let i = 見出しっぽい ? 1 : 0; i < rows.length; i++) {
    const c = rows[i];
    const company = 取る(c, 場所.company);
    if (!company) continue;
    out.push({
      company,
      person: 取る(c, 場所.person),
      phone: 取る(c, 場所.phone),
      email: 取る(c, 場所.email),
      leadId: 取る(c, 場所.leadId),
      callDate: 取る(c, 場所.callDate),
      status: 取る(c, 場所.status),
      stage: 取る(c, 場所.stage),
      comment: コメントまとめ(c),   // 最終活動コメント＋その後ろの続き欄をまとめたもの
      history: まとめる(c),         // 「コール結果1〜N」形式のときの、新しい順のまとめ
      _extra: extraOf(c),           // 標準以外の列（見出し名→値）
    });
  }
  return out;
}

async function csvSend(dryRun) {
  const say = (m) => { const e = $("csvSt"); if (e) e.textContent = m || ""; };
  const out = $("csvOut");
  const box = $("csvFilterBox");
  const rows = (box && !box.hidden) ? csvFiltered() : csvParse(($("csvText") && $("csvText").value) || "");
  if (!rows.length) { say("この条件に合うものがありません"); return; }

  // メンバーごとの件数（ランダム）や、追加先リストが指定されていれば、行に割り付ける
  const plan = csvPlan();
  const usePlan = plan.length && plan.some((p) => p.count > 0 || p.listId);
  if (csvAddMode) {
    if (!plan.length) { say("追加する人を選んでください"); return; }
    if (plan.some((p) => !p.listId && !p.newList)) { say("選んだ人それぞれの追加先を選んでください（既存リスト、または新しいリストにする）"); return; }
  }
  if (usePlan) applyPlanToRows(rows, plan);

  // 件数が多いと途中で切れるので、少しずつ送る。進み具合も出す。
  const CHUNK = 20;
  const 合計 = { 件数: 0, 見つかった: 0, 新しく作った: 0, とばした: 0, 履歴: 0, 重複除外: 0, 移した: 0, 所有者変更: 0, 履歴済み: 0, 作れなかった: 0, 探せなかった: 0, 履歴失敗: 0 };
  const 失敗理由 = new Set(); const 始めた時刻 = Date.now();
  let listId = (csvAddMode ? ((plan.find((p) => p.listId) || {}).listId || 0) : 0) || (appendTarget && appendTarget.id) || 0, listName = (appendTarget && appendTarget.name) || "";
  const meisai = [];
  const btns = [$("csvDry"), $("csvRun")].filter(Boolean);
  btns.forEach((b) => (b.disabled = true));
  if (out) out.innerHTML = "";

  try {
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const 済み = Math.min(i + CHUNK, rows.length);
      say(`${dryRun ? "試算" : "作成"}しています… ${済み} / ${rows.length}件` +
          (合計.新しく作った ? `（新しく作った ${合計.新しく作った}）` : ""));

      const r = await fetch("/api/calls/from-csv", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: ($("csvName") && $("csvName").value.trim()) || "",
          rows: part, dryRun: !!dryRun,
          share: csvShareSelected(),
          ...(kcToPlanned() ? { planned: true } : {}),
          ...(csvAddMode ? { addMode: true } : {}),
          ...(($("csvCrossFrom") && $("csvCrossFrom").value) ? { crossFrom: $("csvCrossFrom").value } : {}),
          ...(($("csvListOnly") && $("csvListOnly").checked) ? { listOnly: true } : {}),
          ...(($("csvTakeOver") && $("csvTakeOver").checked) ? { takeOver: true } : {}),
          ...(listId ? { listId } : {}),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `途中で止まりました（${済み}件目まで）`);

      if (!dryRun && !listId && d.id) { listId = d.id; listName = d.name || ""; }
      合計.件数 += Number(d["件数"] || 0);
      合計.見つかった += Number(d["見つかった"] || 0);
      合計.新しく作った += Number(d["新しく作った"] || d["新しく作る"] || 0);
      合計.とばした += Number(d["とばした"] || d["とばす"] || 0);
      合計.履歴 += Number(d["履歴を残した"] || 0);
      合計.履歴済み = (合計.履歴済み || 0) + Number(d["履歴済み"] || 0);
      合計.重複除外 += Number(d["重複除外"] || 0);
      合計.禁止 = (合計.禁止 || 0) + Number(d["禁止で外した"] || 0);   // アプローチ禁止の会社としてはじいた数
      合計.移した += Number(d["移した"] || 0);
      合計.所有者変更 += Number(d["所有者変更"] || 0);
      合計.クロス商談あり = (合計.クロス商談あり || 0) + Number(d["クロス商談あり"] || 0);
      合計.作れなかった += Number(d["作れなかった"] || 0);
      合計.探せなかった += Number(d["探せなかった"] || 0);
      合計.履歴失敗 += Number(d["履歴失敗"] || 0);
      for (const rr of (d["失敗理由"] || [])) if (rr) 失敗理由.add(rr);
      for (const x of (d["明細"] || [])) meisai.push(x);

      // 途中経過も出しておく
      if (out) {
        out.innerHTML = '<table class="sh-table"><tr><th>会社名</th><th>担当者</th><th>現所有者</th><th>リード</th><th>架電日</th><th>最終ステータス</th><th>コメント（G列）</th><th>まとめ（H列以降・新しい順）</th><th>状態</th></tr>' +
          meisai.slice(0, 300).map((x) => `<tr${x["クロス商談"] || String(x["状態"] || "").includes("クロス商談あり") ? ' style="background:#f2f8f5"' : ""}><td>${esc(x.company || "")}</td><td>${esc(x.person || "")}</td>` +
            `<td>${esc(x["所有者"] || "")}</td>` +
            `<td>${esc(x["リード種別"] || "-")}</td>` +
            `<td>${esc(x["架電日"] || "")}</td>` +
            `<td>${esc(x["ステータス"] || "-")}</td>` +
            `<td class="kc-cmt">${esc(x["コメント"] || "")}</td>` +
            `<td class="kc-cmt">${x["まとめ"] ? esc(x["まとめ"]).replace(/\n/g, "<br>") : '<span class="note">（なし）</span>'}</td>` +
            `<td>${esc(x["状態"] || "")}${x["履歴"] ? `／${esc(x["履歴"])}` : ""}${x["まとめ履歴"] ? `／${esc(x["まとめ履歴"])}` : ""}${x["担当者記録"] ? `／${esc(x["担当者記録"])}` : ""}${x["理由"] ? `（${esc(x["理由"])}）` : ""}</td></tr>`).join("") + "</table>";
      }
    }

    if (dryRun) {
      const listOnly = $("csvListOnly") && $("csvListOnly").checked;
      say(listOnly
        ? `試算おわり：${rows.length}件（そのままリストに追加。とばす ${合計.とばした}）`
        : `試算おわり：${rows.length}件（見つかった ${合計.見つかった}／新しく作る ${合計.新しく作った}／とばす ${合計.とばした}${合計.クロス商談あり ? `／クロス商談あり ${合計.クロス商談あり}（クロスリード作らない）` : ""}）`);
    } else {
      const listOnly = $("csvListOnly") && $("csvListOnly").checked;
      say(listOnly
        ? `「${listName}」を作りました：${合計.件数}件（SFは更新していません` +
          (合計.重複除外 ? `／重複を${合計.重複除外}件外した` : "") + (合計.移した ? `／ほかのリストから${合計.移した}件を移した` : "") + (合計.移した ? `／ほかのリストから${合計.移した}件を移した` : "") + "）" +
          (csvShareSelected().length ? `　${csvShareSelected().length}人に分けました` : "")
        : `「${listName}」を作りました：${合計.件数}件` +
          `（見つかった ${合計.見つかった}／新しく作った ${合計.新しく作った}／とばした ${合計.とばした}` +
          (合計.履歴 ? `／履歴 ${合計.履歴}件` : "") +
          (合計.履歴済み ? `／既にあり ${合計.履歴済み}件は残さず` : "") +
          (合計.重複除外 ? `／重複を${合計.重複除外}件外した` : "") +
          (合計.所有者変更 ? `／所有者を${合計.所有者変更}件を中澤さんに変更` : "") + "）" +
          ((合計.作れなかった || 合計.探せなかった || 合計.履歴失敗)
            ? `　失敗：${合計.作れなかった + 合計.探せなかった + 合計.履歴失敗}件（作れず ${合計.作れなかった}／探せず ${合計.探せなかった}／履歴失敗 ${合計.履歴失敗}）`
              + ([...失敗理由].length ? `　例：${[...失敗理由].slice(0, 3).join(" ／ ")}` : "")
            : "") +
          (csvShareSelected().length ? `　${csvShareSelected().length}人に分けました` : "")
        + (appendTarget ? `（「${appendTarget.name}」に追加しました）` : "")
        + (合計.禁止 ? `　アプローチ禁止の会社 ${合計.禁止}件は入れていません` : ""));
      //   メルマガのリストなら、返信があったところをその場で外して、件数を伝える（2026-12-22 田中さん）
      if (/メルマガ/.test(listName || "")) {
        const 前 = ($("csvSt") && $("csvSt").textContent) || "";
        try {
          const r = await fetch("/api/calls/mail-replies/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ withinMs: Date.now() - 始めた時刻 + 1000 }) }); const d = await r.json();
          if (!r.ok) throw new Error(d.error || "");
          const co = [...new Set((d.recent || []).map((x) => x.company).filter(Boolean))];
          say(前 + `　メルマガに返信があった ${(d.recent || []).length}件を外しました` + (co.length ? `（${co.slice(0, 5).join("、")}${co.length > 5 ? " ほか" : ""}）` : "") + ((d.maybe || []).length ? `　確認が必要 ${d.maybe.length}件（「メルマガの返信あり」のカードから）` : "") + (d.warn ? "　※いまは新しいメールを読めず、前に読んだ返信だけで見ています" : ""));
        } catch (e) { say(前 + "　※メルマガの返信は確かめられませんでした。「メルマガの返信あり」のカードから確かめてください"); }
      }
      //   追加予定に入れたら、振り分けの画面へ進むボタンを出す（2026-12-22）
      if (kcToPlanned() && listId) {
        let g = $("csvToPlan"); if (!g) { g = document.createElement("button"); g.type = "button"; g.id = "csvToPlan"; g.className = "btn"; $("csvSt").before(g); }
        g.textContent = "追加予定で振り分ける"; const to = listId; g.onclick = () => { location.href = "/kincall?p=lists&plan=" + to; };
      }
      loadLists();
      if (appendTarget) { appendTarget = null; window.__kcAppend = null; renderAppendBanner(); }
    }
  } catch (e) {
    say("失敗：" + e.message);
  } finally {
    btns.forEach((b) => (b.disabled = false));
  }
}

// 分ける人の候補（チェックで選ぶ）。押すと件数入力（と、追加時は追加先リスト）が出る。
function csvShareSelected() {
  if (kcToPlanned()) return [];
  return [...document.querySelectorAll("#csvShare .kc-plan-row.on")].map((r) => r.dataset.email);
}
// メンバーごとの振り分けプラン：[{email, count, listId, newList, remainder}]
function csvPlan() {
  if (kcToPlanned()) return [];
  return [...document.querySelectorAll("#csvShare .kc-plan-row.on")].map((r) => {
    const v = ((r.querySelector(".kc-plan-list") || {}).value) || "";
    return {
      email: r.dataset.email,
      count: Math.max(0, parseInt((r.querySelector(".kc-plan-n") || {}).value, 10) || 0),
      listId: parseInt(v, 10) || 0,
      newList: v === "new",
      remainder: !!(r.querySelector(".kc-plan-rest-cb") && r.querySelector(".kc-plan-rest-cb").checked),
      kincallOnly: !!(r.querySelector(".kc-plan-kc-cb") && r.querySelector(".kc-plan-kc-cb").checked),
    };
  });
}
function csvShareRefresh() {
  const sel = csvShareSelected();
  const n = sel.length;
  const hint = $("csvShareHint");
  if (hint) {
    const plan = csvPlan();
    const 合計 = plan.reduce((a, p) => a + p.count, 0);
    hint.textContent = !n ? "選ばないと、作った人のリストになります"
      : 合計 ? `${n}人に振り分けます（件数の合計 ${合計}件。余りは順番に）`
      : `${n}人に順番に均等で分けます（件数を入れると人ごとの数を指定できます）`;
  }
  const clr = $("csvShareClear");
  if (clr) clr.hidden = !n;
}
async function csvFillShare() {
  kcPlannedUi();
  const box = $("csvShare");
  if (!box || box.dataset.filled) return;
  try {
    const d = await (await fetch("/api/calls/members")).json();
    const items = (d && d.items) || [];
    if (!items.length) { box.innerHTML = '<span class="note">メンバーがいません</span>'; return; }
    const 追加モード = csvAddMode || !!(appendTarget && appendTarget.id);
    box.innerHTML = items.map((m) =>
      `<div class="kc-plan-row" data-email="${esc(m.email)}">
         <button type="button" class="kc-share-b kc-plan-name">${esc(m.name)}</button>
         <input type="number" class="kc-plan-n" min="0" placeholder="件数" title="この人に配る件数（空なら均等）" />
         ${追加モード ? `<select class="kc-plan-list" title="この人のどのリストに追加するか"><option value="">追加先を選ぶ…</option></select>` : ""}
         ${追加モード ? `<label class="kc-plan-rest" title="件数を超えた余りを、この人に全部渡す"><input type="checkbox" class="kc-plan-rest-cb" /> 余り</label>` : ""}
         ${追加モード ? `<label class="kc-plan-rest" title="SFを更新せず、kincallのリストだけに保存する（大量でも速い）"><input type="checkbox" class="kc-plan-kc-cb" /> kincallのみ</label>` : ""}
       </div>`
    ).join("");
    box.dataset.filled = "1";
    box.querySelectorAll(".kc-plan-row").forEach((row) => {
      const nameBtn = row.querySelector(".kc-plan-name");
      nameBtn.addEventListener("click", async () => {
        row.classList.toggle("on");
        nameBtn.classList.toggle("on", row.classList.contains("on"));
        // 追加モードで初めて選んだら、その人のリストを読み込む
        const sel = row.querySelector(".kc-plan-list");
        if (row.classList.contains("on") && sel && !sel.dataset.loaded) {
          sel.dataset.loaded = "1";
          try {
            const dd = await (await fetch("/api/calls/lists?member=" + encodeURIComponent(row.dataset.email))).json();
            const lists = (dd && dd.items) || [];
            // 追加でも「新しいリストにする」は出す（余りを受ける人に既存リストが無い場合のため）。
            // ※かたまりごとの重複作成は修正済みで、同名・同持ち主なら1つに使い回す。
            sel.innerHTML = `<option value="">追加先を選ぶ…</option><option value="new">新しいリストにする</option>` +
              lists.map((l) => `<option value="${l.id}">${esc(l.name)}（${l["全部"]}件）</option>`).join("");
          } catch { sel.innerHTML = `<option value="">読み込めませんでした</option>`; }
        }
        csvShareRefresh();
      });
      row.querySelector(".kc-plan-n").addEventListener("input", csvShareRefresh);
    });
    const clr = $("csvShareClear");
    if (clr) clr.addEventListener("click", () => {
      box.querySelectorAll(".kc-plan-row.on").forEach((r) => { r.classList.remove("on"); const b = r.querySelector(".kc-plan-name"); if (b) b.classList.remove("on"); });
      csvShareRefresh();
    });
    csvShareRefresh();
  } catch { box.innerHTML = '<span class="note">読み込めませんでした</span>'; }
}

// 件数プランに従って、行に「担当」と「追加先リスト」をランダムに割り付ける
function applyPlanToRows(rows, plan) {
  const idx = rows.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  let pos = 0;
  const tag = (row, p) => {
    row.assignedTo = p.email;
    if (p.newList) { row.newListFor = p.email; row.targetList = 0; }
    else if (p.listId) { row.targetList = p.listId; }
    if (p.kincallOnly) row.kincallOnly = true;
  };
  // まず、指定件数ぶんを各メンバーへ
  for (const p of plan) for (let k = 0; k < p.count && pos < idx.length; k++, pos++) tag(rows[idx[pos]], p);
  // 余りは、「余り」に指定した人へ。指定が無ければ、選んだ人へ順番に。
  const rest = plan.filter((p) => p.remainder);
  const 配り先 = rest.length ? rest : plan;
  let r = 0;
  while (pos < idx.length && 配り先.length) { tag(rows[idx[pos]], 配り先[r % 配り先.length]); pos++; r++; }
}

// CSVの中身から、ステージ・ステータスの選択肢を作る
let csvRowsCache = [];
let csvStageList = null;
async function csvLoadStages() {
  if (csvStageList) return csvStageList;
  try {
    const d = await (await fetch("/api/calls/picklists")).json();
    csvStageList = ((d && d["リードの状態"]) || []).map((x) => x.label || x.value);
  } catch { csvStageList = []; }
  // CSVの書き方（01：新規／01:新規／新規）の違いを、SFの言い方にそろえる
  const そろえる2 = (v) => String(v || "").replace(/[\s　:：]/g, "").toLowerCase();
  window.csvNormStage = (v) => {
    const t = String(v || "").trim();
    if (!t) return "（空）";
    const hit = (csvStageList || []).find((w) =>
      そろえる2(w) === そろえる2(t) ||
      そろえる2(w).startsWith(そろえる2(t)) ||
      そろえる2(t).startsWith(そろえる2(w)));
    return hit || t;
  };
  return csvStageList;
}

async function csvBuildFilters() {
  const box = $("csvFilterBox");
  if (!box) return;
  await csvLoadStages();
  csvRowsCache = csvParse(($("csvText") && $("csvText").value) || "");
  if (!csvRowsCache.length) { box.hidden = true; return; }
  // ステータスは決まった選択肢だけを見る。それ以外は「-（コメント扱い）」にまとめる。
  const 決まった結果 = [
    "受付ブロック", "担当者不在", "担当者接触：お断り", "担当者接触：アポ獲得",
    "担当者接触：営業フォロー", "現在使われていない", "コールのみ", "問い合わせ",
    "担当者接触ニーズなし",
  ];
  const そろえる = (v) => String(v || "").replace(/[\s　:：]/g, "");
  window.csvNormStatus = (v) => {
    const t = String(v || "").trim();
    if (!t) return "（空）";
    const hit = 決まった結果.find((w) => そろえる(w) === そろえる(t));
    return hit || "-（コメント扱い）";
  };
  const 数える = (key) => {
    const m = new Map();
    for (const r of csvRowsCache) {
      const v = key === "status" ? window.csvNormStatus(r[key])
        : (String(r[key] || "").trim() || "（空）");
      m.set(v, (m.get(v) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const 出す = (id, key) => {
    const el = $(id);
    if (!el) return;
    let list = 数える(key);
    if (key === "stage") {
      // SFの並び順にそろえる（01：新規 → 02：担当未接触 …）
      const 順 = (v) => { const i = (csvStageList || []).indexOf(v); return i < 0 ? 999 : i; };
      list = list.sort((a, b) => 順(a[0]) - 順(b[0]));
    }
    el.innerHTML = list.map(([v, n]) =>
      `<button type="button" class="kc-share-b on" data-v="${esc(v)}">${esc(v)} <span class="kc-n">${n}</span></button>`).join("");
    el.querySelectorAll(".kc-share-b").forEach((b) =>
      b.addEventListener("click", () => { b.classList.toggle("on"); csvFilterRefresh(); }));
  };
  出す("csvStages", "stage");   // SFのリード状況にそろえる
  出す("csvStatuses", "status");
  box.hidden = false;
  csvFilterRefresh();
}
function csvPicked(id) {
  return new Set([...document.querySelectorAll(`#${id} .kc-share-b.on`)].map((b) => b.dataset.v));
}
function csvFiltered() {
  const st = csvPicked("csvStages"), su = csvPicked("csvStatuses");
  const 段 = (v) => (window.csvNormStage ? window.csvNormStage(v) : (String(v || "").trim() || "（空）"));
  const 状 = (v) => (window.csvNormStatus ? window.csvNormStatus(v) : (String(v || "").trim() || "（空）"));
  return csvRowsCache.filter((r) => st.has(段(r.stage)) && su.has(状(r.status)));
}
function csvFilterRefresh() {
  const hint = $("csvFilterHint");
  if (hint) hint.textContent = `${csvFiltered().length} / ${csvRowsCache.length}件をリストにします`;
}

(function wireCsv() {
  csvFillShare();
  const ta = document.getElementById("csvText");
  if (ta) {
    let t = 0;
    ta.addEventListener("input", () => { clearTimeout(t); t = setTimeout(csvBuildFilters, 400); });
  }
  const fc = document.getElementById("csvFilterClear");
  if (fc) fc.addEventListener("click", () => {
    document.querySelectorAll("#csvStages .kc-share-b, #csvStatuses .kc-share-b")
      .forEach((b) => b.classList.add("on"));
    csvFilterRefresh();
  });
  const f = document.getElementById("csvFile");
  if (f) f.addEventListener("change", () => {
    const file = f.files && f.files[0];
    if (!file) return;
    const rd = new FileReader();
    rd.onload = () => {
      if ($("csvText")) $("csvText").value = String(rd.result || "");
      if ($("csvName") && !$("csvName").value.trim()) $("csvName").value = file.name.replace(/\.csv$/i, "");
      const e = $("csvSt"); if (e) e.textContent = "読み込みました。中身を確かめてから進めてください。";
      csvBuildFilters();
    };
    rd.readAsText(file, "UTF-8");
  });
  const dry = document.getElementById("csvDry");
  if (dry) dry.addEventListener("click", () => csvSend(true));
  const run = document.getElementById("csvRun");
  if (run) run.addEventListener("click", () => csvSend(false));
})();

// CSV：作成する／追加する の切り替え
(function wireCsvModeTabs() {
  const tabs = document.getElementById("csvModeTabs");
  if (!tabs) return;
  tabs.addEventListener("click", (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest(".kc-ptab") : null;
    if (!b) return;
    csvAddMode = (b.dataset.csvmode === "add"); kcPlannedUi();
    tabs.querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b));
    // 分ける人の枠を作り直して、追加先リストの選択を出す／消す
    const box = document.getElementById("csvShare");
    if (box) { delete box.dataset.filled; box.innerHTML = '<span class="note">読み込んでいます…</span>'; }
    csvFillShare();
    const nameInput = document.getElementById("csvName");
    if (nameInput && nameInput.closest("label")) nameInput.closest("label").style.opacity = csvAddMode ? ".4" : "";
    const hint = document.getElementById("csvShareHint");
    if (hint && csvAddMode) hint.textContent = "追加する人を選び、それぞれの追加先リストと件数を指定してください";
    else if (hint) csvShareRefresh();
    const runBtn = document.getElementById("csvRun");
    if (runBtn) runBtn.textContent = csvAddMode ? "この内容で追加する" : "この内容でリストを作る";
  });
})();

// リスト作成の中の切り替え（CSVから作る／Salesforceのレポートから作る）
(function wireMakeTabs() {
  const tabs = document.getElementById("mkTabs");
  if (!tabs) return;
  tabs.addEventListener("click", (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest(".kc-ptab") : null;
    if (!b) return;
    const name = b.dataset.mk || "csv";
    tabs.querySelectorAll(".kc-ptab").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll("[data-mk-pane]").forEach((el) => { el.hidden = el.dataset.mkPane !== name; });
    if (name === "sf") {
      if (typeof window.initSfReport === "function") window.initSfReport("lead");
      srFillShare();
    }
  });
})();

// Salesforceレポートから作るときの「分ける人」
function srShareSelected() {
  if (!(window.__kcAppend && window.__kcAppend.id)) return [];
  return [...document.querySelectorAll("#srShare .kc-share-b.on")].map((b) => b.dataset.email);
}
function srShareRefresh() {
  const n = srShareSelected().length;
  const hint = $("srShareHint");
  if (hint) hint.textContent = n ? `${n}人に順番に分けます` : "選ばないと、作った人のリストになります";
  const clr = $("srShareClear");
  if (clr) clr.hidden = !n;
  // sf-data.js から読めるようにしておく
  window.kcShareMembers = srShareSelected();
}
async function srFillShare() {
  kcPlannedUi();
  const box = $("srShare");
  if (!box || box.dataset.filled) return;
  try {
    const d = await (await fetch("/api/calls/members")).json();
    const items = (d && d.items) || [];
    if (!items.length) { box.innerHTML = '<span class="note">メンバーがいません</span>'; return; }
    box.innerHTML = items.map((m) =>
      `<button type="button" class="kc-share-b" data-email="${esc(m.email)}">${esc(m.name)}</button>`).join("");
    box.dataset.filled = "1";
    box.querySelectorAll(".kc-share-b").forEach((b) =>
      b.addEventListener("click", () => { b.classList.toggle("on"); srShareRefresh(); }));
    const clr = $("srShareClear");
    if (clr) clr.addEventListener("click", () => {
      box.querySelectorAll(".kc-share-b.on").forEach((b) => b.classList.remove("on"));
      srShareRefresh();
    });
    srShareRefresh();
  } catch { box.innerHTML = '<span class="note">読み込めませんでした</span>'; }
}

// ───────── メンバー別の分析 ─────────
// 分析する期間。はじめは「今日」を見る。
function 今日JST() {
  const j = new Date(Date.now() + 9 * 3600 * 1000);
  return j.toISOString().slice(0, 10);
}
let anDays = 0;
let anFrom = 今日JST(), anTo = 今日JST();
async function loadAnalysis() {
  const box = $("clStats");
  if (!box) return;
  box.innerHTML = '<div class="note">読み込んでいます…</div>';
  try {
    const q = (anFrom && anTo)
      ? `from=${encodeURIComponent(anFrom)}&to=${encodeURIComponent(anTo)}`
      : `days=${encodeURIComponent(anDays)}`;
    const d = await (await fetch("/api/calls/analysis?" + q)).json();
    if (d.error) throw new Error(d.error);
    const rg = $("stRange");
    if (rg) rg.textContent = `${d.from} 〜 ${d.to}（直近${d["日数"]}日）`;
    const items = d.items || [];
    const t = d["チーム"] || {};

    // 期間の選択とチーム全体は、記録が無くても必ず出す。
    // （ここが出ないと期間を変えられず、直近1日から動かせなくなる）
    const rangeHtml =
      `<div class="an-range">
         <span class="kc-share-lb">期間</span>
         ${[[7, "直近7日"], [14, "直近14日"], [30, "直近30日"], [60, "直近60日"], [90, "直近90日"], [180, "直近半年"]]
           .map(([n, lb]) => `<button type="button" class="kc-share-b an-days${(!anFrom && anDays === n) ? " on" : ""}" data-days="${n}">${lb}</button>`).join("")}
         <span class="an-sep">または</span>
         <input type="date" id="anFrom" value="${esc(anFrom || d.from || "")}" />
         <span>〜</span>
         <input type="date" id="anTo" value="${esc(anTo || d.to || "")}" />
         <button type="button" class="kc-share-b${anFrom ? " on" : ""}" id="anApply">この期間で見る</button>
       </div>`;
    const teamHtml = `<div class="an-team">チーム全体：コール ${t["コール"] || 0}／接触 ${t["接触"] || 0}（${t["接触率"] || 0}%）／アポ ${t["アポ"] || 0}（${t["アポ率"] || 0}%）</div>`;

    if (!items.length) {
      box.innerHTML = rangeHtml + teamHtml + '<div class="note">この期間の記録はまだありません。期間を変えてみてください。</div>';
      return;
    }

    const 差 = (a, b) => {
      const v = +(a - b).toFixed(1);
      if (!v) return '<span class="an-eq">±0</span>';
      return `<span class="${v > 0 ? "an-up" : "an-down"}">${v > 0 ? "+" : ""}${v}</span>`;
    };
    const 棒 = (n, max) => `<span class="an-bar"><i style="width:${max ? Math.round(n / max * 100) : 0}%"></i></span>`;

    // 1人（またはインサイド全体）の分析カードを作る。showDiff=false のときは差の表示を出さない。
    // 週の見出しを「MM/DD〜MM/DD（月〜金）」にする。渡ってくるのは月曜の日付。
    const 週ラベル = (monday) => {
      const m = new Date(String(monday) + "T00:00:00Z");
      if (isNaN(m.getTime())) return String(monday || "").slice(5).replace("-", "/");
      const fri = new Date(m.getTime() + 4 * 86400000);
      const f = (dt) => `${String(dt.getUTCMonth() + 1).padStart(2, "0")}/${String(dt.getUTCDate()).padStart(2, "0")}`;
      return `${f(m)}〜${f(fri)}`;
    };

    const anCard = (x, showDiff = true, all = false) => {
      const 時最大 = Math.max(1, ...x["時間帯"].map((h) => h["コール"]));
      return `
        <div class="an-card${all ? " an-card-all" : ""}">
          <div class="an-h">${esc(x["誰"])}</div>

          <div class="an-kpi">
            <div class="an-k"><div class="an-kn">${x["コール"]}</div><div class="an-kl">コール</div></div>
            <div class="an-k"><div class="an-kn">${x["接触率"]}%</div><div class="an-kl">接触率${showDiff ? " " + 差(x["接触率"], t["接触率"] || 0) : ""}</div></div>
            <div class="an-k"><div class="an-kn">${x["アポ率"]}%</div><div class="an-kl">アポ率${showDiff ? " " + 差(x["アポ率"], t["アポ率"] || 0) : ""}</div></div>
            <div class="an-k"><div class="an-kn">${x["稼働日数"]}日</div><div class="an-kl">かけた日</div></div>
            <div class="an-k"><div class="an-kn">${x["1日あたり"]}</div><div class="an-kl">1日あたり</div></div>
          </div>

          <div class="an-cols">
            <div class="an-col">
              <div class="an-t">どこで落ちているか</div>
              <div class="an-funnel">コール ${x["コール"]} → 接触 ${x["接触"]}（${x["接触率"]}%） → アポ ${x["アポ"]}（${x["アポ率"]}%）</div>
              <table class="sh-table an-tb">${x["内訳"].slice(0, 8).map((r) =>
                `<tr><td>${esc(r["名前"])}</td><td class="an-n">${r["件数"]}</td><td class="an-n">${r["割合"]}%</td></tr>`).join("")}</table>
            </div>

            <div class="an-col">
              <div class="an-t">時間帯（何時が繋がるか）</div>
              <table class="sh-table an-tb">${x["時間帯"].map((h) =>
                `<tr><td>${h["時"]}時</td><td class="an-n">${h["コール"]}</td>` +
                `<td>${棒(h["コール"], 時最大)}</td><td class="an-n">${h["接触率"]}%</td></tr>`).join("")}</table>
            </div>
          </div>

          <div class="an-cols">
            <div class="an-col">
              <div class="an-t">相手のステージ別</div>
              <table class="sh-table an-tb">${(x["ステージ"] || []).map((r) =>
                `<tr><td>${esc(r["名前"])}</td><td class="an-n">${r["コール"]}</td><td class="an-n">${r["接触率"]}%</td><td class="an-n">アポ${r["アポ"]}</td></tr>`).join("") || "<tr><td>—</td></tr>"}</table>
            </div>
            <div class="an-col">
              <div class="an-t">業種別</div>
              <table class="sh-table an-tb">${(x["業種"] || []).map((r) =>
                `<tr><td>${esc(r["名前"])}</td><td class="an-n">${r["コール"]}</td><td class="an-n">${r["接触率"]}%</td><td class="an-n">アポ${r["アポ"]}</td></tr>`).join("") || "<tr><td>—</td></tr>"}</table>
            </div>
          </div>

          <div class="an-t">週ごとの動き</div>
          <table class="sh-table an-tb">
            <tr><th>週</th>${x["週"].map((w) => `<th class="an-n">${週ラベル(w["週"])}</th>`).join("")}</tr>
            <tr><td>コール</td>${x["週"].map((w) => `<td class="an-n">${w["コール"]}</td>`).join("")}</tr>
            <tr><td>接触率</td>${x["週"].map((w) => `<td class="an-n">${w["接触率"]}%</td>`).join("")}</tr>
            <tr><td>アポ</td>${x["週"].map((w) => `<td class="an-n">${w["アポ"]}</td>`).join("")}</tr>
          </table>
        </div>`;
    };

    box.innerHTML =
      rangeHtml + teamHtml +
      `<div class="an-card">
         <div class="an-h">コメントから、断られ方を調べる</div>
         <p class="note">記録に書かれたコメントをAIが読んで、断られ方・進まない理由をまとめます。</p>
         <div class="ap-cfg-row">
           <label>だれの <select id="anWho"><option value="">全員</option>${
             items.map((x) => `<option value="${esc(x["メール"] || "")}">${esc(x["誰"])}</option>`).join("")}</select></label>
           <button class="btn" id="anRun">コメントを読ませる</button>
           <span class="rev-status" id="anSt"></span>
         </div>
         <div id="anOut"></div>
         <div class="an-clear">
           <button type="button" class="kc-share-clear" id="anSfList">Salesforceに書いた記録を見る</button>
           <button type="button" class="kc-share-clear" id="anClear">kinbotの記録を全部消す</button>
           <span class="rev-status" id="anClearSt"></span>
         </div>
         <div id="anSfOut"></div>
       </div>` +
      (d["全体"] ? anCard(d["全体"], false, true) : "") +
      items.map((x) => anCard(x, true)).join("");
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}

// コメントをAIに読ませて、断られ方をまとめる
async function runMemoAnalysis() {
  const say = (m) => { const e = $("anSt"); if (e) e.textContent = m || ""; };
  const out = $("anOut");
  const btn = $("anRun");
  if (btn) btn.disabled = true;
  say("コメントを読んでいます…（少し時間がかかります）");
  if (out) out.innerHTML = "";
  try {
    const r = await fetch("/api/calls/memo-analysis", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(anFrom && anTo ? { from: anFrom, to: anTo } : { days: anDays }),
        caller: ($("anWho") && $("anWho").value) || "",
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "読めませんでした");
    if (!d["件数"]) { say("この期間にコメントの記録がありません"); return; }
    say(`${d["件数"]}件のうち ${d["読んだ数"]}件を読みました`);
    const 最大 = Math.max(1, ...(d["分類"] || []).map((x) => x["件数"]));
    if (out) out.innerHTML =
      `<table class="sh-table an-tb">` +
      (d["分類"] || []).map((x) =>
        `<tr><td>${esc(x["名前"])}</td><td class="an-n">${x["件数"]}</td>` +
        `<td><span class="an-bar"><i style="width:${Math.round(x["件数"] / 最大 * 100)}%"></i></span></td>` +
        `<td class="an-ex">${(x["例"] || []).map((v) => esc(v)).join("／")}</td></tr>`).join("") +
      `</table>` +
      ((d["打ち手"] || []).length
        ? `<div class="an-t">打ち手の案</div><ul class="an-ul">${
            d["打ち手"].map((v) => `<li>${esc(v)}</li>`).join("")}</ul>`
        : "");
  } catch (e) { say("失敗：" + e.message); }
  finally { if (btn) btn.disabled = false; }
}
document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("#anRun") : null;
  if (t) { ev.preventDefault(); runMemoAnalysis(); }
  const dbtn = ev.target && ev.target.closest ? ev.target.closest(".an-days") : null;
  if (dbtn) { ev.preventDefault(); anDays = Number(dbtn.dataset.days) || 30; anFrom = ""; anTo = ""; loadAnalysis(); }
  const sfb = ev.target && ev.target.closest ? ev.target.closest("#anSfList") : null;
  if (sfb) {
    ev.preventDefault();
    const say = (m) => { const e = $("anClearSt"); if (e) e.textContent = m || ""; };
    const out = $("anSfOut");
    say("調べています…");
    const q = (anFrom && anTo) ? `from=${encodeURIComponent(anFrom)}&to=${encodeURIComponent(anTo)}` : "";
    fetch("/api/calls/sf-written?" + q).then((r) => r.json().then((d) => {
      if (!r.ok) throw new Error(d.error || "調べられませんでした");
      say(`${d.from} 〜 ${d.to}：${d["件数"]}件がSalesforceに書かれています`);
      if (!out) return;
      out.innerHTML = d["件数"]
        ? `<div class="an-t">人ごと</div><table class="sh-table an-tb">${
             d["人ごと"].map((x) => `<tr><td>${esc(x["誰"])}</td><td class="an-n">${x["件数"]}件</td></tr>`).join("")}</table>` +
          `<div class="an-t">中身（最新500件まで）</div><div class="kc-tablewrap" style="max-height:40vh">` +
          `<table class="sh-table an-tb"><tr><th>日時</th><th>誰</th><th>会社</th><th>結果</th><th>メモ</th></tr>` +
          d.items.map((x) => `<tr><td>${esc(x["日時"])}</td><td>${esc(x["誰"])}</td><td>${esc(x["会社"])}</td>` +
            `<td>${esc(x["結果"])}</td><td class="an-ex">${esc(x["メモ"])}</td></tr>`).join("") +
          `</table></div><p class="note">ここは見るだけです。Salesforceの記録は消していません。</p>`
        : `<p class="note">この期間に、kinbotからSalesforceへ書いた記録はありません。</p>`;
    })).catch((e) => say("失敗：" + e.message));
    return;
  }
  const cl = ev.target && ev.target.closest ? ev.target.closest("#anClear") : null;
  if (cl) {
    ev.preventDefault();
    const say = (m) => { const e = $("anClearSt"); if (e) e.textContent = m || ""; };
    if (!confirm("架電記録を全部消します。実績も分析も0になり、元には戻せません。よろしいですか？")) return;
    const w = prompt("本当に消す場合は「消します」と入れてください");
    if (w !== "消します") { say("やめました"); return; }
    say("消しています…");
    fetch("/api/calls/clear-logs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: w }),
    }).then((r) => r.json().then((d) => {
      if (!r.ok) throw new Error(d.error || "消せませんでした");
      say(`${d["消した件数"]}件を消しました`);
      loadAnalysis();
    })).catch((e) => say("失敗：" + e.message));
    return;
  }
  const ap = ev.target && ev.target.closest ? ev.target.closest("#anApply") : null;
  if (ap) {
    ev.preventDefault();
    const f = ($("anFrom") && $("anFrom").value) || "", t = ($("anTo") && $("anTo").value) || "";
    if (!f || !t) { const e = $("anSt"); if (e) e.textContent = "日付を両方えらんでください"; return; }
    anFrom = f; anTo = t; loadAnalysis();
  }
});


// ───────────────────────────────────────────────────────────
// kincall の使い方ツアー
// kinbotロボが、選ぶ場所まで案内して、その場で説明する。
// 初めて開いた人には自動で出し、あとは右上の「使い方」からいつでも見られる。
// ───────────────────────────────────────────────────────────
(function kcTutorial() {
  const SEEN_KEY = "kctut_seen_v2";

  // まだリストが割り振られていない人には、案内を変える。
  function hasAnyList() {
    const sel = document.getElementById("clList");
    return !!sel && Array.from(sel.options).some((o) => o.value);
  }
  function canMakeList() {
    // 作成UI（makeペイン）がある人＝自分で作れる（kincallだけの人には無い）
    return !!document.querySelector('[data-ls-pane="make"]');
  }

  // 案内する順番を、そのときの状況に合わせて組み立てる。
  // sel＝光らせる場所、p＝どの画面か、ls＝リスト管理の中のどのタブか。
  function buildSteps() {
    const hasList = hasAnyList();
    const canMake = canMakeList();
    const s = [];
    s.push({ p: "call", sel: null,
      title: "kincallへようこそ",
      body: "リストの用意から、電話の記録、実績まで。使う場所を順番に案内します。" });
    s.push({ p: "call", sel: '.kc-side .side-item[href="/kincall"]',
      title: "かける",
      body: "ふだんはここ。リストを選んで電話をかけ、結果をその場で記録します。" });

    if (hasList) {
      s.push({ p: "call", sel: "#clList",
        title: "リストを選ぶ",
        body: "まず、かけるリストをここで選びます。人ごと・目的ごとに切り替えられます。" });
      s.push({ p: "call", sel: "#clFind",
        title: "すばやく探す",
        body: "会社名・担当者・電話番号で絞り込めます。かけ先が多いときに便利です。" });
      s.push({ p: "call", sel: "#clTable",
        title: "記録する",
        body: "選んだリストがここに並びます。行を押すと、その相手の履歴を見て、結果を残せます。" });
    } else {
      // 初めての人はまだリストが無い。どうやって用意するかを案内する。
      s.push({ p: "call", sel: "#clList",
        title: "まだリストがありません",
        body: canMake
          ? "はじめは、かけるリストが空です。次に出てくる「リスト管理」→「リスト作成」で用意します。作るとここに出て、選べるようになります。"
          : "はじめは、かけるリストが空です。担当者があなたにリストを分けると、ここに出て、選べるようになります。それまでは待っていて大丈夫です。" });
    }

    s.push({ p: "stats", sel: "#stPeriod",
      title: "実績を見る",
      body: "日ごと・週ごと・月ごとに、メンバーの実績を並べて比べられます。「メンバー別の分析」では、断られ方や時間帯まで見られます。" });
    s.push({ p: "lists", sel: "#lsTabs", ls: "manage",
      title: "リスト管理",
      body: hasList
        ? "メンバーを選ぶと、その人のリストを扱えます。カードを押すと「かける」に移ります。"
        : "ここでリストを用意します。メンバーを選ぶと、その人のリストを扱えます。" });

    if (canMake) {
      s.push({ p: "lists", sel: "#nmMakeBtn", ls: "newmanage",
        title: "リストを作る",
        body: "「＋新しいリストを作る」から、SalesforceのレポートかCSVで架電リストを作れます。作ると「かける」で選べるようになります。" });
      s.push({ p: "lists", sel: null, ls: "newmanage",
        title: "みんなで分ける",
        body: "作成のときに「分ける人」を選ぶと、選んだメンバーに均等に配れます。選ばなければ、作った人のリストになります。" });
    }

    s.push({ p: "call", sel: null,
      title: "これで準備OK",
      body: hasList
        ? "迷ったら、右上の「使い方」からいつでもこの案内を開けます。"
        : (canMake
            ? "まずは「リスト管理」→「管理」→「＋新しいリストを作る」でリストを用意しましょう。迷ったら、右上の「使い方」からもう一度見られます。"
            : "リストが分けられると「かける」に出ます。迷ったら、右上の「使い方」からもう一度見られます。") });
    return s;
  }

  // 見た目（この画面だけに効くように、ここで入れる）
  if (!document.getElementById("kctut-style")) {
    const st = document.createElement("style");
    st.id = "kctut-style";
    st.textContent = `
      #kctut{position:fixed;inset:0;z-index:9998;display:none;}
      #kctut.on{display:block;}
      #kctut-hole{position:absolute;border-radius:12px;pointer-events:none;
        box-shadow:0 0 0 9999px rgba(15,40,32,.55);outline:2px solid #5DCAA5;
        transition:top .18s ease,left .18s ease,width .18s ease,height .18s ease;}
      #kctut-pop{position:absolute;max-width:340px;width:calc(100vw - 32px);
        background:#fff;border:1px solid #cdeee0;border-radius:16px;
        box-shadow:0 14px 40px rgba(13,91,71,.28);padding:14px 16px 12px;
        pointer-events:auto;box-sizing:border-box;}
      #kctut-pop .kctut-top{display:flex;gap:11px;align-items:flex-start;}
      #kctut-pop .kctut-ava{flex:none;width:52px;height:52px;border-radius:50%;
        background:#eaf7f2;border:1px solid #cdeee0;padding:4px;box-sizing:border-box;}
      #kctut-pop .kctut-ava img{width:100%;height:100%;display:block;}
      #kctut-pop .kctut-ttl{font-size:14px;font-weight:700;color:#0d5b47;margin:2px 0 4px;}
      #kctut-pop .kctut-body{font-size:12.5px;line-height:1.6;color:#2a4f43;}
      #kctut-pop .kctut-foot{display:flex;align-items:center;gap:8px;margin-top:12px;}
      #kctut-pop .kctut-step{font-size:11px;color:#7aa093;margin-right:auto;}
      #kctut-pop .kctut-btn{font:inherit;font-size:12.5px;border-radius:9px;padding:6px 13px;
        cursor:pointer;border:1px solid #1d9e75;background:#1d9e75;color:#fff;font-weight:700;}
      #kctut-pop .kctut-btn.ghost{background:#fff;color:#0d5b47;border-color:#bfe6d7;font-weight:600;}
      #kctut-pop .kctut-btn:disabled{opacity:.45;cursor:default;}
      #kctut-pop .kctut-tail{position:absolute;width:14px;height:14px;background:#fff;
        border:1px solid #cdeee0;transform:rotate(45deg);display:none;}
      #kctut-pop.tail-up .kctut-tail{display:block;top:-8px;border-right:0;border-bottom:0;}
      #kctut-pop.tail-down .kctut-tail{display:block;bottom:-8px;border-left:0;border-top:0;}
      #kctut-pop .kctut-x{position:absolute;top:8px;right:9px;width:24px;height:24px;border:0;
        background:none;cursor:pointer;color:#7aa093;font-size:18px;line-height:1;border-radius:6px;}
      #kctut-pop .kctut-x:hover{background:#eef7f3;color:#0d5b47;}
      #kctut-menu{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);
        width:calc(100vw - 32px);max-width:360px;background:#fff;border:1px solid #cdeee0;
        border-radius:16px;box-shadow:0 14px 40px rgba(13,91,71,.28);padding:16px;
        box-sizing:border-box;pointer-events:auto;max-height:82vh;overflow:auto;}
      #kctut-menu .kctut-mh{display:flex;align-items:flex-start;gap:11px;margin-bottom:12px;}
      #kctut-menu .kctut-ava{flex:none;width:46px;height:46px;border-radius:50%;background:#eaf7f2;
        border:1px solid #cdeee0;padding:4px;box-sizing:border-box;}
      #kctut-menu .kctut-ava img{width:100%;height:100%;display:block;}
      #kctut-menu .kctut-mt{font-size:14px;font-weight:700;color:#0d5b47;margin:2px 0 3px;}
      #kctut-menu .kctut-ms{font-size:12px;color:#5c7f72;line-height:1.5;}
      #kctut-menu .kctut-mlist{display:flex;flex-direction:column;gap:7px;}
      #kctut-menu .kctut-mi{display:block;width:100%;text-align:left;font:inherit;font-size:13px;
        color:#20463a;background:#f4fbf8;border:1px solid #d6efe2;
        border-radius:10px;padding:10px 13px;cursor:pointer;font-weight:600;}
      #kctut-menu .kctut-mi:hover{background:#e6f5ee;border-color:#9fe1cb;}
      #kctut-menu .kctut-mi-all{background:#1d9e75;color:#fff;border-color:#1d9e75;}
      #kctut-menu .kctut-mi-all:hover{background:#178a66;}
      #kctut-menu .kctut-mfoot{margin-top:12px;text-align:right;}
      #kctut-menu .kctut-mclose{font:inherit;font-size:12.5px;color:#0d5b47;background:#fff;
        border:1px solid #bfe6d7;border-radius:9px;padding:6px 14px;cursor:pointer;font-weight:600;}
      .kctut-help{display:inline-flex;align-items:center;gap:6px;margin-left:auto;
        font:inherit;font-size:12.5px;color:#0d5b47;background:#eaf7f2;border:1px solid #bfe6d7;
        border-radius:999px;padding:5px 12px;cursor:pointer;font-weight:600;}
      .kctut-help:hover{background:#dcf1e8;}
      .kctut-help svg{width:15px;height:15px;fill:none;stroke:#1d9e75;stroke-width:2;}
    `;
    document.head.appendChild(st);
  }

  // 右上に「使い方」ボタンを置く
  (function addHelp() {
    const bar = document.querySelector(".topbar");
    if (!bar || bar.querySelector(".kctut-help")) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kctut-help";
    b.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/>' +
      '<path d="M9.5 9a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8" stroke-linecap="round"/>' +
      '<circle cx="12" cy="16.5" r="1" fill="#1d9e75" stroke="none"/></svg>使い方';
    b.addEventListener("click", () => openMenu());
    bar.appendChild(b);
  })();

  // 土台
  const root = document.createElement("div");
  root.id = "kctut";
  root.innerHTML =
    '<div id="kctut-hole"></div>' +
    '<div id="kctut-pop">' +
      '<span class="kctut-tail"></span>' +
      '<button type="button" class="kctut-x" data-act="skip" aria-label="とじる">×</button>' +
      '<div class="kctut-top">' +
        '<div class="kctut-ava"><img src="/kinbot-avatar-talk.svg" alt="kinbot" /></div>' +
        '<div><div class="kctut-ttl"></div><div class="kctut-body"></div></div>' +
      '</div>' +
      '<div class="kctut-foot">' +
        '<span class="kctut-step"></span>' +
        '<button type="button" class="kctut-btn ghost" data-act="menu">一覧</button>' +
        '<button type="button" class="kctut-btn ghost" data-act="back">戻る</button>' +
        '<button type="button" class="kctut-btn" data-act="next">次へ</button>' +
      '</div>' +
    '</div>' +
    '<div id="kctut-menu" hidden>' +
      '<div class="kctut-mh">' +
        '<div class="kctut-ava"><img src="/kinbot-avatar-talk.svg" alt="kinbot" /></div>' +
        '<div><div class="kctut-mt">kincallの使い方</div>' +
        '<div class="kctut-ms">見たい項目を選んでください。</div></div>' +
      '</div>' +
      '<div class="kctut-mlist"></div>' +
      '<div class="kctut-mfoot"><button type="button" class="kctut-mclose">とじる</button></div>' +
    '</div>';
  document.body.appendChild(root);

  const hole = root.querySelector("#kctut-hole");
  const pop = root.querySelector("#kctut-pop");
  const menuCard = root.querySelector("#kctut-menu");
  const menuList = menuCard.querySelector(".kctut-mlist");
  const elTtl = pop.querySelector(".kctut-ttl");
  const elBody = pop.querySelector(".kctut-body");
  const elStep = pop.querySelector(".kctut-step");
  const btnBack = pop.querySelector('[data-act="back"]');
  const btnNext = pop.querySelector('[data-act="next"]');
  const tail = pop.querySelector(".kctut-tail");

  let idx = 0;
  let visible = [];   // 実際に見せる手順（無い場所は除く）

  function switchTo(step) {
    // 画面（かける／実績／リスト管理）を切り替える
    try {
      const url = step.p === "call" ? "/kincall" : `/kincall?p=${step.p}`;
      history.replaceState(null, "", url);
    } catch {}
    if (typeof showPane === "function") showPane();
    // リスト管理の中のタブ
    if (step.ls) {
      const tab = document.querySelector(`.kc-ptab[data-ls="${step.ls}"]`);
      if (tab && !tab.classList.contains("active")) tab.click();
    }
  }

  function place(step) {
    const target = step.sel ? document.querySelector(step.sel) : null;
    if (target) {
      try { target.scrollIntoView({ block: "center", inline: "nearest" }); } catch {}
    }
    requestAnimationFrame(() => {
      const vw = window.innerWidth, vh = window.innerHeight;
      let rect = null;
      if (target) {
        const r = target.getBoundingClientRect();
        if (r.width || r.height) rect = r;
      }
      if (rect) {
        const pad = 6;
        hole.style.display = "block";
        hole.style.left = Math.max(2, rect.left - pad) + "px";
        hole.style.top = Math.max(2, rect.top - pad) + "px";
        hole.style.width = Math.min(vw - 4, rect.width + pad * 2) + "px";
        hole.style.height = rect.height + pad * 2 + "px";
      } else {
        hole.style.display = "none";
      }
      // ふきだしの位置
      const pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 16;
      pop.classList.remove("tail-up", "tail-down");
      if (rect) {
        let top;
        if (rect.bottom + gap + ph <= vh) { top = rect.bottom + gap; pop.classList.add("tail-up"); }
        else if (rect.top - gap - ph >= 0) { top = rect.top - gap - ph; pop.classList.add("tail-down"); }
        else { top = Math.max(10, Math.min(vh - ph - 10, rect.top)); }
        let left = rect.left + rect.width / 2 - pw / 2;
        left = Math.max(12, Math.min(left, vw - pw - 12));
        pop.style.top = top + "px";
        pop.style.left = left + "px";
        const center = Math.max(left + 16, Math.min(rect.left + rect.width / 2, left + pw - 16));
        tail.style.left = center - left - 7 + "px";
      } else {
        pop.style.top = vh / 2 - ph / 2 + "px";
        pop.style.left = Math.max(12, vw / 2 - pw / 2) + "px";
      }
    });
  }

  function render() {
    const step = visible[idx];
    if (!step) return finish();
    switchTo(step);
    elTtl.textContent = step.title;
    elBody.textContent = step.body;
    elStep.textContent = `${idx + 1} / ${visible.length}`;
    btnBack.disabled = idx === 0;
    btnNext.textContent = idx === visible.length - 1 ? "おわり" : "次へ";
    // 画面の切り替え・読み込みが終わってから位置を測る
    setTimeout(() => place(step), 60);
  }

  function buildVisible() {
    // そのときの状況（リストの有無・作れるか）に合わせて組み立てる
    visible = buildSteps();
  }

  function start(from) {
    buildVisible();
    if (!visible.length) return;
    idx = Math.max(0, Math.min(from || 0, visible.length - 1));
    menuCard.hidden = true;
    pop.style.display = "";
    root.classList.add("on");
    render();
  }

  // 2回目以降は、見たい項目を選べるように一覧を出す
  function openMenu() {
    buildVisible();
    if (!visible.length) return;
    menuList.innerHTML = "";
    const add = (label, cls, on) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "kctut-mi" + (cls ? " " + cls : "");
      b.textContent = label;
      b.addEventListener("click", on);
      menuList.appendChild(b);
    };
    add("最初から通して見る", "kctut-mi-all", () => start(0));
    // 導入・まとめ以外を、項目として並べる
    visible.forEach((s, i) => {
      if (i === 0 || i === visible.length - 1) return;
      add(s.title, "", () => start(i));
    });
    pop.style.display = "none";
    hole.style.display = "none";
    menuCard.hidden = false;
    root.classList.add("on");
  }

  function finish() {
    root.classList.remove("on");
    menuCard.hidden = true;
    pop.style.display = "";
    try { localStorage.setItem(SEEN_KEY, "1"); } catch {}
    // かける画面に戻しておく
    try { history.replaceState(null, "", "/kincall"); } catch {}
    if (typeof showPane === "function") showPane();
  }

  pop.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "skip") return finish();
    if (act === "menu") return openMenu();
    if (act === "back") { if (idx > 0) { idx--; render(); } return; }
    if (act === "next") { if (idx < visible.length - 1) { idx++; render(); } else finish(); }
  });
  menuCard.querySelector(".kctut-mclose").addEventListener("click", finish);

  // 画面の大きさが変わったら、位置を測り直す
  let rz;
  window.addEventListener("resize", () => {
    if (!root.classList.contains("on") || !menuCard.hidden) return;
    clearTimeout(rz);
    rz = setTimeout(() => place(visible[idx]), 120);
  });
  document.addEventListener("keydown", (ev) => {
    if (!root.classList.contains("on")) return;
    if (ev.key === "Escape") return finish();
    if (!menuCard.hidden) return;   // 一覧を出しているときは矢印で動かさない
    if (ev.key === "ArrowRight") { if (idx < visible.length - 1) { idx++; render(); } }
    else if (ev.key === "ArrowLeft") { if (idx > 0) { idx--; render(); } }
  });

  // 初めての人には自動で出す
  let seen = "1";
  try { seen = localStorage.getItem(SEEN_KEY); } catch {}
  if (!seen) setTimeout(() => start(0), 900);
})();

// SFの所有者を優先（担当のバッティング解消）。ONにするとSF監査でSFのリード所有者に担当をそろえる。
(function wireSfOwnerPref() {
  const cb = document.getElementById("clSfOwnerPref");
  if (!cb) return;
  fetch("/api/calls/sf-owner-priority").then((r) => r.json())
    .then((d) => { cb.checked = !!(d && d.enabled); }).catch(() => {});
  cb.addEventListener("change", async () => {
    try {
      const d = await (await fetch("/api/calls/sf-owner-priority", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: cb.checked }),
      })).json();
      if (d && d.error) throw new Error(d.error);
      if (typeof say === "function") say("clStatus", cb.checked
        ? "SFの所有者を優先します（SF監査でkincallの担当をSFのリード所有者に自動でそろえます）"
        : "SFの所有者の優先をやめました（担当は変えず、状態だけ反映します）", 7000);
    } catch (e) {
      cb.checked = !cb.checked;
      if (typeof say === "function") say("clStatus", "設定を保存できませんでした：" + e.message, 7000);
    }
  });
})();

// ===== メルマガの返信があったところ（2026-12-22 田中さん）===== 外したリードと、その理由（どのメールか）を見て、間違いは戻せる
async function openMailReplies() {
  document.querySelector(".kc-modal-back")?.remove();
  const back = document.createElement("div"); back.className = "kc-modal-back";
  back.innerHTML = `<div class="kc-modal" style="width:min(860px,100%)"><div class="kc-modal-head"><b>メルマガの返信あり（リストから外したところ）</b><button type="button" class="kc-modal-x" aria-label="閉じる">×</button></div><div class="kc-modal-body" id="mrBody"><div class="note">読み込んでいます…</div></div></div>`;
  document.body.appendChild(back);
  let changed = false;
  const close = () => { back.remove(); if (changed) loadListStatus(); };
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest(".kc-modal-x")) close(); });
  const post = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); if (!r.ok || !d.ok) throw new Error(d.error || "うまくいきませんでした。もう一度お試しください"); return d; };
  const md = (v) => v ? new Date(v).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" }) : "";
  let msg = "";
  const draw = async () => {
    const box = back.querySelector("#mrBody"); if (!box) return;
    let d; try { d = await (await fetch("/api/calls/mail-replies?_=" + Date.now(), { cache: "no-store" })).json(); if (d.error) throw new Error(d.error); } catch (e) { box.innerHTML = `<div class="note">${esc(e.message)}</div>`; return; }
    const on = d.items.filter((x) => !x.restored_at).length;
    box.innerHTML = `<div class="note" style="margin-bottom:10px">${esc(d.box)} あての返信を読み、メルマガのリストから <b>メールアドレス・会社のアドレス・会社名</b> が同じところを外します。リストを入れたときと、1時間ごとに自動で見ます。自動返信は数えません。ジャッジ・営業フォロー・アポのリードは外しません。</div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">${d.can ? `<button type="button" class="btn" id="mrRun">いま返信を確かめる</button>` : ""}<span class="note">返信 ${Number(d.replies || 0).toLocaleString()}通${d.last_at ? `（いちばん新しい ${md(d.last_at)}）` : ""} ／ 外しているリード ${on.toLocaleString()}件</span></div>
      <div class="note" id="mrMsg" style="margin-bottom:8px;color:#0d5b47">${esc(msg)}</div>
      ${(d.maybe || []).length ? `<div style="font-weight:700;margin:4px 0">確認が必要（${d.maybe.length}件）</div><div class="note" style="margin-bottom:6px">グループの会社で同じメールアドレスを使っているため、返信したのが別の会社かもしれません。まだ外していません。</div><div style="overflow-x:auto;margin-bottom:14px"><table class="sh-table"><tr><th>会社名</th><th>リスト</th><th>返信</th><th></th></tr>${d.maybe.map((x) => `<tr><td>${esc(x.company || "")}</td><td>${esc(x.list || "")}</td><td title="${esc(x.body || "")}">${esc(md(x.at))} ${esc(x.from)}<div class="note">${esc(x.how)}</div><div class="note">${esc(String(x.body || "").replace(/\s+/g, " ").slice(0, 80))}</div></td><td style="white-space:nowrap">${d.can ? `<button type="button" class="btn" data-mrdec="${x.id}" data-out="1">外す</button> <button type="button" class="btn ghost" data-mrdec="${x.id}">外さない</button>` : ""}</td></tr>`).join("")}</table></div><div style="font-weight:700;margin:4px 0">外したところ</div>` : ""}
      ${d.items.length ? `<div style="overflow-x:auto"><table class="sh-table"><tr><th>会社名</th><th>リスト</th><th>外した理由</th><th>返信</th><th></th></tr>${d.items.map((x) => `<tr${x.restored_at ? ' style="opacity:.55"' : ""}><td>${esc(x.company || "")}</td><td>${esc(x.list_name || "")}</td><td>${esc(x.how || "")}</td><td title="${esc(x.body || "")}">${esc(md(x.reply_at))} ${esc(x.from_name || x.from_email || "")}<div class="note">${esc(String(x.body || "").replace(/\s+/g, " ").slice(0, 60))}</div></td><td>${d.can ? `<button type="button" class="btn ghost" data-mrback="${x.id}" data-on="${x.restored_at ? "0" : "1"}" style="white-space:nowrap">${x.restored_at ? "また外す" : "リストに戻す"}</button>` : ""}</td></tr>`).join("")}</table></div>` : `<div class="note">まだ外したところはありません。メルマガのリスト（名前に「メルマガ」が入るリスト）を入れると、ここに出ます。</div>`}`;
    const run = box.querySelector("#mrRun");
    if (run) run.addEventListener("click", async () => {
      run.disabled = true; run.textContent = "メールを読んでいます…";
      try { const r = await post("/api/calls/mail-replies/run", {}); if (r.added) changed = true;
        msg = `メルマガのリード ${Number(r.leads || 0).toLocaleString()}件のうち、${r.added}件を新しく外しました` + (r.kept ? `（ジャッジなど ${r.kept}件はそのまま）` : "") + ((r.maybe || []).length ? `。確認が必要なところが ${r.maybe.length}件あります` : "") + (r.warn ? `。メールは読めませんでした：${r.warn}` : ""); }
      catch (e) { msg = e.message; }
      draw();
    });
    box.querySelectorAll("[data-mrdec]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await post("/api/calls/mail-replies/decide", { id: Number(b.dataset.mrdec), out: b.dataset.out === "1" }); changed = true; msg = b.dataset.out === "1" ? "外しました" : "そのまま残しました。もう確認には出しません"; } catch (e) { msg = e.message; }
      draw();
    }));
    box.querySelectorAll("[data-mrback]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await post("/api/calls/mail-replies/restore", { ids: [Number(b.dataset.mrback)], on: b.dataset.on === "1" }); changed = true; msg = b.dataset.on === "1" ? "リストに戻しました。このリードは、もう自動では外しません" : "また外しました"; } catch (e) { msg = e.message; }
      draw();
    }));
  };
  draw();
}
// ===== メルマガ（トラッキング資料をまとめて送る） =====
// 宛先（リスト）→ 除くもの → 資料・件名・本文 → 自分にテスト → 配信を始める。下に、これまでの配信と開いた人。
let _mm = { lists: [], docs: [], picked: new Set(), preview: null, open: null };
const MM_DEF_SUBJECT = "【{会社名}様】採用のご担当者様へのご案内";
const MM_DEF_BODY = "{会社名}\n{担当者}様\n\n突然のご連絡失礼いたします。\nネオキャリアの{差出人}です。\n\n採用活動に役立つ資料をご用意しましたので、ご案内いたします。\n下記のURLよりご覧ください。\n\n{URL}\n\nご不明な点がございましたら、お気軽にご返信ください。\n何卒よろしくお願いいたします。";
async function loadMailPane() {
  const box = document.getElementById("mmPane"); if (!box) return;
  try {
    const d = await (await fetch("/api/calls/mailmaga/lists")).json();
    if (d.error) { box.innerHTML = `<div class="note">${esc(d.error)}</div>`; return; }
    _mm.lists = d.lists || []; _mm.docs = d.docs || [];
    const draft = (() => { try { return JSON.parse(localStorage.getItem("kcMailDraft") || "{}"); } catch { return {}; } })();
    box.innerHTML = `
      <div class="mm-grid">
        <div class="mm-card">
          <div class="mm-h">新しい配信</div>
          ${d.gmail ? "" : `<div class="mm-warn">Google連携が必要です（設定 → 連携 → Google）。Gmailから1通ずつ送ります。</div>`}
          <div class="mm-step"><b>1</b> 宛先のリスト</div>
          <input class="kc-input" id="mmListQ" placeholder="リスト名で探す" />
          <div class="mm-lists" id="mmLists"></div>
          <div class="mm-filters">
            <label><input type="checkbox" id="mmFApo" checked> アポ獲得済みを除く</label>
            <label><input type="checkbox" id="mmFUser" checked> ユーザー（契約中）を除く</label>
            <label><input type="checkbox" id="mmFMtg" checked> 直近に商談した会社を除く</label>
            <label><input type="checkbox" id="mmFLost"> 失注を除く</label>
          </div>
          <div class="note">配信停止した人と、同じメールアドレスの2通目は、いつも除きます。</div>
          <button type="button" class="btn ghost" id="mmPrev">宛先を確認する</button>
          <div id="mmPrevBox"></div>

          <div class="mm-step"><b>2</b> 送る資料（トラッキング）</div>
          <select class="kc-input" id="mmDoc"><option value="">資料を付けない</option>${_mm.docs.map((x, i) => `<option value="${x.id}"${(draft.docId === undefined ? i === 0 : String(draft.docId || "") === String(x.id)) ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
          <div class="note">宛先ごとに専用の資料URLを作るので、誰が・何秒見たかが分かります（資料トラッキングにも出ます）。</div>

          <div class="mm-step"><b>3</b> 件名・本文</div>
          <input class="kc-input" id="mmName" placeholder="配信の名前（あとで見分ける用。空なら件名）" value="${esc(draft.name || "")}" />
          <input class="kc-input" id="mmSubject" placeholder="件名" value="${esc(draft.subject || MM_DEF_SUBJECT)}" />
          <div class="mm-vars">差し込み：${["会社名", "担当者", "差出人", "資料名", "URL"].map((k) => `<button type="button" class="mm-var" data-v="{${k}}">{${k}}</button>`).join("")}</div>
          <textarea class="kc-input" id="mmBody" rows="12">${esc(draft.body || MM_DEF_BODY)}</textarea>

          <div class="mm-step"><b>4</b> 送り主の情報（本文の最後に入ります）</div>
          <textarea class="kc-input" id="mmFooter" rows="4" placeholder="例）株式会社ネオキャリア　DOC事業部&#10;〒160-0023 東京都新宿区西新宿…&#10;TEL 03-xxxx-xxxx ／ doc@neo-career.co.jp">${esc(d.footer || "")}</textarea>
          <div class="note">法律（特定電子メール法）で、送り主の名前・住所・連絡先と、配信停止の方法を入れることが決まっています。配信停止のURLは自動で入ります。<button type="button" class="btn ghost mm-mini" id="mmFooterSave">送り主の情報を保存</button> <span class="rev-status" id="mmFooterSt"></span></div>

          <div class="mm-actions">
            <button type="button" class="btn ghost" id="mmTest">自分にテスト送信</button>
            <button type="button" class="btn" id="mmStart">配信を始める</button>
            <span class="rev-status" id="mmSt"></span>
          </div>
          <div class="note">${Number(d.sentToday || 0)}／${Number(d.cap || 0)}通（今日あなたが送った数／1日の上限）。数秒に1通ずつ送り、上限を超えた分は翌日に続きを送ります。</div>
        </div>
        <div class="mm-card">
          <div class="mm-h">これまでの配信 <button type="button" class="btn ghost mm-mini" id="mmReload">読み直す</button></div>
          <div id="mmCamps"><div class="note">読み込んでいます…</div></div>
        </div>
      </div>`;
    const drawLists = () => {
      const q = String(document.getElementById("mmListQ").value || "").trim();
      const rows = _mm.lists.filter((l) => !q || String(l.name || "").includes(q) || String(l.group_name || "").includes(q));
      document.getElementById("mmLists").innerHTML = rows.slice(0, 300).map((l) => `
        <label class="mm-li${l.hidden ? " hid" : ""}"><input type="checkbox" value="${l.id}"${_mm.picked.has(String(l.id)) ? " checked" : ""}>
          <span class="nm">${esc(l.name || "")}${l.group_name ? `<em>${esc(l.group_name)}</em>` : ""}</span>
          <span class="ct">メールあり ${l.with_email}／${l.total}</span></label>`).join("") || `<div class="note">リストが見つかりません</div>`;
      document.querySelectorAll("#mmLists input").forEach((c) => c.addEventListener("change", () => { if (c.checked) _mm.picked.add(c.value); else _mm.picked.delete(c.value); _mm.preview = null; document.getElementById("mmPrevBox").innerHTML = ""; }));
    };
    drawLists();
    document.getElementById("mmListQ").addEventListener("input", drawLists);
    const filters = () => ({ skipApo: document.getElementById("mmFApo").checked, skipUser: document.getElementById("mmFUser").checked, skipRecentMeeting: document.getElementById("mmFMtg").checked, skipLost: document.getElementById("mmFLost").checked });
    const form = () => ({ listIds: [..._mm.picked].map(Number), filters: filters(), docId: document.getElementById("mmDoc").value || null,
      name: document.getElementById("mmName").value, subject: document.getElementById("mmSubject").value, body: document.getElementById("mmBody").value });
    const saveDraft = () => { try { const f = form(); localStorage.setItem("kcMailDraft", JSON.stringify({ name: f.name, subject: f.subject, body: f.body, docId: f.docId })); } catch {} };
    ["mmName", "mmSubject", "mmBody", "mmDoc"].forEach((id) => document.getElementById(id).addEventListener("change", saveDraft));
    // 差し込みを、カーソルの場所に入れる
    let lastField = document.getElementById("mmBody");
    ["mmSubject", "mmBody"].forEach((id) => document.getElementById(id).addEventListener("focus", (e) => { lastField = e.target; }));
    document.querySelectorAll(".mm-var").forEach((b) => b.addEventListener("click", () => {
      const el = lastField, v = b.dataset.v, st0 = el.selectionStart ?? el.value.length, en0 = el.selectionEnd ?? el.value.length;
      el.value = el.value.slice(0, st0) + v + el.value.slice(en0); el.focus(); el.selectionStart = el.selectionEnd = st0 + v.length; saveDraft();
    }));
    const say2 = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
    document.getElementById("mmPrev").addEventListener("click", async () => {
      const pb = document.getElementById("mmPrevBox");
      if (!_mm.picked.size) { pb.innerHTML = `<div class="mm-warn">リストを選んでください</div>`; return; }
      pb.innerHTML = `<div class="note">数えています…</div>`;
      const r = await (await fetch("/api/calls/mailmaga/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form()) })).json();
      if (r.error) { pb.innerHTML = `<div class="mm-warn">${esc(r.error)}</div>`; return; }
      _mm.preview = r;
      pb.innerHTML = `<div class="mm-prev"><div class="mm-big">${r.count}<small>通</small></div>
        <div class="note">リードのうちメールあり ${r.all}件から、${Object.entries(r.skipped || {}).map(([k, v]) => `${esc(k)} ${v}件`).join("・") || "除いたものはありません"}</div>
        <details><summary class="note">宛先の一部を見る（${Math.min(30, r.count)}件）</summary><table class="kc-table mm-t"><tbody>${(r.sample || []).map((x) => `<tr><td>${esc(x.company)}</td><td>${esc(x.person)}</td><td>${esc(x.email)}</td><td class="note">${esc(x.list_name)}</td></tr>`).join("")}</tbody></table></details></div>`;
    });
    document.getElementById("mmFooterSave").addEventListener("click", async () => {
      say2("mmFooterSt", "保存しています…");
      const r = await (await fetch("/api/calls/mailmaga/footer", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ footer: document.getElementById("mmFooter").value }) })).json();
      say2("mmFooterSt", r.error ? `失敗：${r.error}` : "保存しました");
    });
    document.getElementById("mmTest").addEventListener("click", async () => {
      saveDraft(); say2("mmSt", "テストを送っています…");
      const r = await (await fetch("/api/calls/mailmaga/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(form()) })).json();
      say2("mmSt", r.error ? `失敗：${r.error}` : `${r.to} にテストを送りました。届いた内容を確かめてください`);
    });
    document.getElementById("mmStart").addEventListener("click", async () => {
      saveDraft();
      if (!_mm.picked.size) return say2("mmSt", "リストを選んでください");
      const f = form();
      const r0 = await (await fetch("/api/calls/mailmaga/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(f) })).json();
      if (r0.error) return say2("mmSt", `失敗：${r0.error}`);
      if (!r0.count) return say2("mmSt", "送れる宛先がありません");
      if (!confirm(`${r0.count}通のメルマガを送ります。\n件名：${f.subject}\n\nテスト送信で内容を確かめましたか？よろしければ「OK」を押してください。`)) return;
      say2("mmSt", "配信を始めています…");
      const r = await (await fetch("/api/calls/mailmaga/campaigns", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(f) })).json();
      if (r.error) return say2("mmSt", `失敗：${r.error}`);
      say2("mmSt", `配信を始めました（${r.count}通）。下の「これまでの配信」で進み具合が見られます`);
      loadMailCamps();
    });
    document.getElementById("mmReload").addEventListener("click", loadMailCamps);
    loadMailCamps();
  } catch (e) { box.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; }
}
async function loadMailCamps() {
  const box = document.getElementById("mmCamps"); if (!box) return;
  const d = await (await fetch("/api/calls/mailmaga/campaigns")).json().catch(() => ({}));
  if (d.error) { box.innerHTML = `<div class="note">${esc(d.error)}</div>`; return; }
  const cs = d.campaigns || [];
  if (!cs.length) { box.innerHTML = `<div class="note">まだ配信はありません</div>`; return; }
  const ST = { running: "送っています", paused: "一時停止", done: "送り終わり", stopped: "止めました" };
  const fmt = (v) => { const t = Date.parse(v || ""); if (!isFinite(t)) return ""; const j = new Date(t + 9 * 3600000); return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`; };
  box.innerHTML = cs.map((c) => {
    const rate = c.sent ? `${Math.round((c.opened / c.sent) * 1000) / 10}%` : "-";
    return `<div class="mm-camp" data-id="${c.id}">
      <div class="mm-camp-h"><b>${esc(c.name || c.subject || "")}</b><span class="mm-st ${esc(c.status)}">${ST[c.status] || esc(c.status)}</span></div>
      <div class="note">${esc(fmt(c.created_at))}　送る人：${esc(c.sender || "")}${c.note ? `　<span class="mm-warn-i">${esc(c.note)}</span>` : ""}</div>
      <div class="mm-nums"><span>送った <b>${c.sent}</b>／${c.total}</span><span>開いた <b>${c.opened}</b>（${rate}）</span><span>配信停止 <b>${c.optouts}</b></span>${c.failed ? `<span class="ng">送れなかった ${c.failed}</span>` : ""}${c.queued ? `<span>残り ${c.queued}</span>` : ""}</div>
      <div class="mm-acts">
        ${c.status === "running" ? `<button type="button" class="btn ghost mm-mini" data-act="pause">一時停止</button>` : ""}
        ${c.status === "paused" ? `<button type="button" class="btn ghost mm-mini" data-act="resume">再開</button>` : ""}
        ${["running", "paused"].includes(c.status) ? `<button type="button" class="btn ghost mm-mini" data-act="stop">やめる</button>` : ""}
        <button type="button" class="btn ghost mm-mini" data-act="detail">${_mm.open === c.id ? "閉じる" : "宛先と開いた人を見る"}</button>
      </div>
      <div class="mm-detail" id="mmDet${c.id}"></div></div>`;
  }).join("");
  box.querySelectorAll(".mm-camp").forEach((el) => el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
    const id = Number(el.dataset.id), act = b.dataset.act;
    if (act === "detail") { _mm.open = _mm.open === id ? null : id; await loadMailCamps(); return; }
    if (act === "stop" && !confirm("この配信をやめます。まだ送っていない分は送りません。よろしいですか？")) return;
    await fetch(`/api/calls/mailmaga/campaigns/${id}/${act}`, { method: "POST" });
    loadMailCamps();
  })));
  if (_mm.open) {
    const det = document.getElementById(`mmDet${_mm.open}`);
    if (det) {
      det.innerHTML = `<div class="note">読み込んでいます…</div>`;
      const r = await (await fetch(`/api/calls/mailmaga/campaigns/${_mm.open}`)).json().catch(() => ({}));
      const rows = (r.sends || []).sort((a, b) => (b.views || 0) - (a.views || 0) || (b.seconds || 0) - (a.seconds || 0));
      const SS = { sent: "送った", queued: "これから", failed: "送れなかった", skipped: "送らなかった" };
      det.innerHTML = `<label class="note"><input type="checkbox" id="mmOnlyOpen"> 開いた人だけ</label>
        <div style="overflow-x:auto"><table class="kc-table mm-t"><thead><tr><th>会社</th><th>担当</th><th>メール</th><th>状態</th><th>開いた</th><th>見た時間</th><th>最後に見た</th></tr></thead><tbody>
        ${rows.map((x) => `<tr class="${x.views ? "op" : "no"}"><td>${esc(x.company || "")}</td><td>${esc(x.person || "")}</td><td>${esc(x.email || "")}</td>
          <td>${esc(SS[x.status] || x.status)}${x.optout ? "・配信停止" : ""}${x.error && x.status !== "sent" ? `<div class="note">${esc(x.error)}</div>` : ""}</td>
          <td>${x.views ? `<b>${x.views}回</b>` : "-"}</td><td>${x.seconds ? `${Math.floor(x.seconds / 60)}分${x.seconds % 60}秒` : "-"}</td><td>${esc(fmt(x.last_view))}</td></tr>`).join("")}
        </tbody></table></div>`;
      const only = document.getElementById("mmOnlyOpen");
      if (only) only.addEventListener("change", () => det.querySelectorAll("tr.no").forEach((tr) => { tr.style.display = only.checked ? "none" : ""; }));
    }
  }
}


// ===== リスト管理「シート」：全部のリードをスプレッドシートのように見て、1件ずつ（まとめても）行き先を決める（2026-10-30）=====
const SH = { q: "", state: "open", list: "", assigned: "", stage: "", absent: "", idle: false, sort: "last", dir: "desc", offset: 0, limit: 200, sel: new Set(), lastIdx: -1, rows: [], total: 0, facets: null, members: [] };
async function hubRenderSheet() {
  const pane = $("hubPane"); if (!pane) return;
  if (!SH.facets) {
    try {
      const [f, m] = await Promise.all([fetch("/api/calls/sheet/facets").then((r) => r.json()), fetch("/api/calls/members").then((r) => r.json())]);
      if (f.error) throw new Error(f.error);
      SH.facets = f; SH.members = (m.items || []).filter((x) => x.email);
    } catch (e) { pane.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; return; }
  }
  const F = SH.facets;
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? "selected" : ""}>${esc(l)}</option>`;
  const memOpts = (cur, withAll) => (withAll ? opt("", "担当：全員", cur) : "") + opt("none", "未割り当て", cur) + SH.members.map((m) => opt(m.email.toLowerCase(), m.name || m.email, cur)).join("");
  const listOpts = (cur, withAll) => (withAll ? opt("", "リスト：すべて", cur) : opt("", "（リストを選ぶ）", cur)) + F.lists.map((l) => opt(l.id, `${l.name}${withAll ? `（${l.open}）` : ""}`, cur)).join("");
  const stageOpts = (cur, withAll) => (withAll ? opt("", "ステージ：すべて", cur) + opt("__none", "ステージなし", cur) : opt("", "（ステージを選ぶ）", cur)) + F.stages.map((x) => opt(x.stage, withAll ? `${x.stage}（${x.n}）` : x.stage, cur)).join("");
  pane.innerHTML = `<div class="sh-wrap">
    <div class="sh-tools">
      <input type="search" class="sh-in" id="shQ" placeholder="会社名・担当者・電話・地域・業種で探す" value="${esc(SH.q)}" />
      <span class="ed3-seg" id="shState">${[["open", "架電中"], ["done", "終わった"], ["all", "すべて"]].map(([k, l]) => `<button type="button" data-st="${k}" class="${SH.state === k ? "active" : ""}">${l}</button>`).join("")}</span>
      <select class="sh-in" id="shList">${listOpts(SH.list, true)}</select>
      <select class="sh-in" id="shAsg">${memOpts(SH.assigned, true)}</select>
      <select class="sh-in" id="shStage">${stageOpts(SH.stage, true)}</select>
      <select class="sh-in" id="shAbs">${opt("", "不在：すべて", SH.absent)}${[2, 3, 5].map((n) => opt(n, `不在 ${n}回以上`, SH.absent)).join("")}</select>
      <label class="sh-chk"><input type="checkbox" id="shIdle" ${SH.idle ? "checked" : ""}/> 30日かけていない</label>
      <span class="sh-total" id="shTotal"></span>
    </div>
    <div class="sh-bulk" id="shBulk" hidden>
      <b id="shSelN"></b>
      <select class="sh-in" id="shBAsg"><option value="">担当を変える…</option>${memOpts("__", false)}</select>
      <select class="sh-in" id="shBList">${listOpts("", false).replace("（リストを選ぶ）", "リストへ移す…")}</select>
      <select class="sh-in" id="shBStage">${stageOpts("", false).replace("（ステージを選ぶ）", "ステージを変える…")}</select>
      <button type="button" class="btn ghost" id="shBDone">終わったにする</button>
      <button type="button" class="btn ghost" id="shBOpen">架電中に戻す</button>
      <button type="button" class="btn ghost" id="shBClear">選ぶのをやめる</button>
    </div>
    <div class="sh-grid" id="shGrid"><div class="note">読み込んでいます…</div></div>
    <div class="sh-pager" id="shPager"></div>
  </div>
  <div class="sh-drawer" id="shDrawer" hidden></div>`;
  const reload = () => { SH.offset = 0; SH.sel.clear(); shLoad(); };
  let tq = 0; $("shQ").addEventListener("input", (e) => { SH.q = e.target.value; clearTimeout(tq); tq = setTimeout(reload, 350); });
  $("shState").querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => { SH.state = b.dataset.st; $("shState").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b)); reload(); }));
  $("shList").addEventListener("change", (e) => { SH.list = e.target.value; reload(); });
  $("shAsg").addEventListener("change", (e) => { SH.assigned = e.target.value; reload(); });
  $("shStage").addEventListener("change", (e) => { SH.stage = e.target.value; reload(); });
  $("shAbs").addEventListener("change", (e) => { SH.absent = e.target.value; reload(); });
  $("shIdle").addEventListener("change", (e) => { SH.idle = e.target.checked; reload(); });
  const bulk = async (patch, label) => {
    const ids = [...SH.sel]; if (!ids.length) return;
    if (!confirm(`選んだ ${ids.length}件を「${label}」にします。よろしいですか？`)) return;
    await shUpdate(ids, patch);
  };
  $("shBAsg").addEventListener("change", (e) => { const v = e.target.value; e.target.value = ""; if (!v) return; const m = SH.members.find((x) => x.email.toLowerCase() === v); bulk({ assigned_to: v === "none" ? "" : v }, v === "none" ? "未割り当て" : `担当：${m ? m.name : v}`); });
  $("shBList").addEventListener("change", (e) => { const v = e.target.value; e.target.value = ""; if (!v) return; const l = SH.facets.lists.find((x) => String(x.id) === v); bulk({ list_id: v }, `リスト：${l ? l.name : v}`); });
  $("shBStage").addEventListener("change", (e) => { const v = e.target.value; e.target.value = ""; if (!v) return; bulk({ stage: v }, `ステージ：${v}`); });
  $("shBDone").addEventListener("click", () => bulk({ done: true }, "終わった"));
  $("shBOpen").addEventListener("click", () => bulk({ done: false }, "架電中"));
  $("shBClear").addEventListener("click", () => { SH.sel.clear(); shPaint(); });
  shLoad();
}
async function shLoad() {
  const g = $("shGrid"); if (!g) return;
  const qs = new URLSearchParams({ q: SH.q, state: SH.state, list: SH.list, assigned: SH.assigned, stage: SH.stage, absent: SH.absent, sort: SH.sort, dir: SH.dir, offset: SH.offset, limit: SH.limit, ...(SH.idle ? { idle: "30" } : {}) });
  try { const d = await (await fetch(`/api/calls/sheet?${qs}`)).json(); if (d.error) throw new Error(d.error); SH.rows = d.rows || []; SH.total = d.total || 0; }
  catch (e) { g.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; return; }
  shPaint();
}
const SH_COLS = [["company", "会社名"], ["person", "担当者", 0], ["phone", "電話", 0], ["area", "地域"], ["industry", "業種"], ["list", "リスト"], ["assigned", "担当"], ["stage", "ステージ"], ["calls", "架電"], ["last_result", "最後の結果", 0], ["last", "最終架電"], ["absent", "不在連続"], ["next", "次回予定"]];
function shPaint() {
  const g = $("shGrid"); if (!g) return;
  const F = SH.facets; const mem = SH.members;
  const nameOf = (em) => { const m = mem.find((x) => x.email.toLowerCase() === String(em || "").toLowerCase()); return m ? m.name : (em || ""); };
  const dt = (v, withTime) => { if (!v) return ""; const d = new Date(v); if (isNaN(d)) return ""; const j = new Date(d.getTime() + 9 * 3600000); return `${j.getUTCMonth() + 1}/${j.getUTCDate()}${withTime ? ` ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}` : ""}`; };
  $("shTotal").textContent = `${SH.total.toLocaleString()}件${SH.total > SH.limit ? `（${SH.offset + 1}〜${Math.min(SH.offset + SH.limit, SH.total)}）` : ""}`;
  const head = `<tr><th class="ck"><input type="checkbox" id="shAll" ${SH.rows.length && SH.rows.every((r) => SH.sel.has(r.id)) ? "checked" : ""} title="このページを全部選ぶ"/></th>${SH_COLS.map(([k, l, sortable]) => `<th ${sortable === 0 ? "" : `data-sort="${k}"`} class="${SH.sort === k ? "on" : ""}">${l}${SH.sort === k ? (SH.dir === "asc" ? " ▲" : " ▼") : ""}</th>`).join("")}<th></th></tr>`;
  const sel = (cls, opts, cur, id) => `<select class="sh-cell ${cls}" data-id="${id}">${opts}</select>`;
  const listOpts = (cur) => F.lists.map((l) => `<option value="${l.id}" ${String(l.id) === String(cur) ? "selected" : ""}>${esc(l.name)}</option>`).join("");
  const memOpts = (cur) => `<option value="" ${!cur ? "selected" : ""}>未割り当て</option>` + mem.map((m) => `<option value="${esc(m.email.toLowerCase())}" ${m.email.toLowerCase() === String(cur || "").toLowerCase() ? "selected" : ""}>${esc(m.name || m.email)}</option>`).join("") + (cur && !mem.some((m) => m.email.toLowerCase() === String(cur).toLowerCase()) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : "");
  const stOpts = (cur) => `<option value="" ${!cur ? "selected" : ""}></option>` + F.stages.map((x) => `<option ${x.stage === cur ? "selected" : ""}>${esc(x.stage)}</option>`).join("") + (cur && !F.stages.some((x) => x.stage === cur) ? `<option selected>${esc(cur)}</option>` : "");
  const body = SH.rows.map((r, i) => `<tr class="${SH.sel.has(r.id) ? "sel" : ""} ${r.done || r.excluded ? "dn" : ""}" data-i="${i}">
    <td class="ck"><input type="checkbox" data-ck="${i}" ${SH.sel.has(r.id) ? "checked" : ""}/></td>
    <td class="co" title="${esc(r.company || "")}">${esc(r.company || "")}</td><td>${esc(r.person || "")}</td><td class="mono">${esc(r.phone || "")}</td><td>${esc(r.area || "")}</td><td>${esc(r.industry || "")}</td>
    <td>${sel("sh-list", listOpts(r.list_id), r.list_id, r.id)}</td><td>${sel("sh-asg", memOpts(r.assigned_to), r.assigned_to, r.id)}</td><td>${sel("sh-stage", stOpts(r.stage), r.stage, r.id)}</td>
    <td class="num">${r.calls || 0}</td><td>${esc(r.last_result || "")}</td><td>${dt(r.last_at)}</td><td class="num ${r.absent >= 3 ? "warn" : ""}">${r.absent || 0}</td><td>${dt(r.next_call_at, true)}</td>
    <td><button type="button" class="sh-hist" data-h="${i}" title="架電の履歴を見る">履歴</button></td></tr>`).join("");
  g.innerHTML = `<table class="sh-t"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${SH_COLS.length + 2}" class="note" style="padding:14px">当てはまるリードがありません</td></tr>`}</tbody></table>`;
  // 選ぶ（Shift で範囲）
  g.querySelectorAll("[data-ck]").forEach((cb) => cb.addEventListener("click", (e) => {
    const i = +cb.dataset.ck; const r = SH.rows[i];
    if (e.shiftKey && SH.lastIdx >= 0) { const [a, b] = [Math.min(SH.lastIdx, i), Math.max(SH.lastIdx, i)]; for (let k = a; k <= b; k++) { if (cb.checked) SH.sel.add(SH.rows[k].id); else SH.sel.delete(SH.rows[k].id); } }
    else if (cb.checked) SH.sel.add(r.id); else SH.sel.delete(r.id);
    SH.lastIdx = i; shPaint();
  }));
  const all = $("shAll"); if (all) all.addEventListener("click", () => { const on = all.checked; for (const r of SH.rows) on ? SH.sel.add(r.id) : SH.sel.delete(r.id); shPaint(); });
  // 並べ替え
  g.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => { const k = th.dataset.sort; if (SH.sort === k) SH.dir = SH.dir === "asc" ? "desc" : "asc"; else { SH.sort = k; SH.dir = ["company", "list", "assigned", "stage", "area", "industry"].includes(k) ? "asc" : "desc"; } SH.offset = 0; shLoad(); }));
  // 1件ずつ直す（選んでいる行で変えたら、選んでいる全部に）
  const one = (cls, key, label) => g.querySelectorAll(`.${cls}`).forEach((s0) => s0.addEventListener("change", async () => {
    const id = +s0.dataset.id; const v = s0.value;
    const ids = SH.sel.has(id) && SH.sel.size > 1 && confirm(`選んでいる ${SH.sel.size}件ぜんぶを同じにしますか？（キャンセルでこの1件だけ）`) ? [...SH.sel] : [id];
    await shUpdate(ids, { [key]: v }, true);
  }));
  one("sh-list", "list_id"); one("sh-asg", "assigned_to"); one("sh-stage", "stage");
  // 履歴
  g.querySelectorAll("[data-h]").forEach((b) => b.addEventListener("click", () => shHistory(SH.rows[+b.dataset.h])));
  // まとめての帯
  const bk = $("shBulk"); if (bk) { bk.hidden = !SH.sel.size; $("shSelN").textContent = `${SH.sel.size}件を選んでいます`; }
  // ページ
  const pg = $("shPager");
  if (pg) {
    pg.innerHTML = SH.total > SH.limit ? `<button type="button" class="btn ghost" id="shPrev" ${SH.offset <= 0 ? "disabled" : ""}>‹ 前の${SH.limit}件</button><span>${Math.floor(SH.offset / SH.limit) + 1} / ${Math.ceil(SH.total / SH.limit)}ページ</span><button type="button" class="btn ghost" id="shNext" ${SH.offset + SH.limit >= SH.total ? "disabled" : ""}>次の${SH.limit}件 ›</button>` : "";
    const pv = $("shPrev"), nx = $("shNext");
    if (pv) pv.addEventListener("click", () => { SH.offset = Math.max(0, SH.offset - SH.limit); shLoad(); });
    if (nx) nx.addEventListener("click", () => { SH.offset += SH.limit; shLoad(); });
  }
}
async function shUpdate(ids, patch, quiet) {
  try {
    const r = await fetch("/api/calls/sheet/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, ...patch }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || "直せませんでした");
    if (patch.stage && d.stage && !d.stage.sfSkipped && d.stage.sfNg) alert(`ステージを変えました。Salesforceへの反映で ${d.stage.sfNg}件うまくいきませんでした`);
    if (!quiet) SH.sel.clear();
    if (patch.stage && SH.facets && !SH.facets.stages.some((x) => x.stage === patch.stage)) SH.facets = null;
    await shLoad();
  } catch (e) { alert(e.message); shLoad(); }
}
async function shHistory(r) {
  const dw = $("shDrawer"); if (!dw || !r) return;
  dw.hidden = false;
  dw.innerHTML = `<div class="sh-dw-h"><b>${esc(r.company || "")}</b><button type="button" class="btn ghost" id="shDwX">閉じる</button></div><div class="sh-dw-s">${esc([r.person, r.phone, r.list_name].filter(Boolean).join("・"))}</div><div id="shDwB" class="note">履歴を読んでいます…</div>`;
  $("shDwX").addEventListener("click", () => { dw.hidden = true; });
  try {
    const d = await (await fetch(`/api/calls/targets/${r.id}/history`)).json();
    const items = d.items || [];
    $("shDwB").outerHTML = items.length ? `<div class="sh-dw-list">${items.slice(0, 60).map((h) => `<div class="sh-dw-it"><div class="t">${esc(h.日時 || h.at || "")}　<b>${esc(h.結果 || h.result || "")}</b>　<span>${esc(h.誰名 || h.誰 || h.caller || "")}</span></div>${h.メモ || h.memo ? `<div class="m">${esc(h.メモ || h.memo)}</div>` : ""}</div>`).join("")}</div>` : `<div class="note">${esc(d.note || "履歴はまだありません")}</div>`;
  } catch (e) { const b = $("shDwB"); if (b) b.textContent = "履歴を読めませんでした"; }
}

// ===================== 振り分け（今日の箱）2026-11-05 田中さん =====================
// 全部のリードを「かける」画面のように見て、選んだリードを、メンバーごとの今日の箱に入れる（その日だけ。リードは元のリストのまま）
const BX = { rows: [], total: 0, sel: new Set(), boxes: [], members: null, f: { q: "", list: "", stage: "", idle: "", notBoxed: "1" }, offset: 0, busy: false, lists: [] };
async function bxLoad(more) {
  const q = new URLSearchParams({ state: "open", limit: "200", offset: String(more ? BX.offset : 0), sort: "last", dir: "asc" });
  for (const [k, v] of Object.entries(BX.f)) if (v) q.set(k, v);
  const d = await (await fetch(`/api/calls/sheet?${q}`)).json(); if (d.error) throw new Error(d.error);
  BX.rows = more ? [...BX.rows, ...(d.rows || [])] : (d.rows || []); BX.total = d.total || 0; BX.offset = BX.rows.length;
  if (d.lists) BX.lists = d.lists;
}
async function bxLoadBoxes() { const d = await (await fetch("/api/calls/boxes")).json(); BX.boxes = d.boxes || []; }
async function hubRenderBox() {
  const pane = $("hubPane"); if (!pane) return;
  try {
    if (!BX.members) { const m = await (await fetch("/api/calls/members")).json(); BX.members = (m.items || []).filter((x) => x.email && x.active !== false); }
    if (!BX.lists.length) { const f = await (await fetch("/api/calls/sheet/facets")).json(); BX.lists = f.lists || []; BX.stages = f.stages || []; }
    await Promise.all([bxLoad(false), bxLoadBoxes()]);
  } catch (e) { pane.innerHTML = `<div class="note">読み込めませんでした：${esc(e.message)}</div>`; return; }
  bxRender();
}
function bxRender() {
  const pane = $("hubPane"); if (!pane) return;
  const d = (v) => { if (!v) return "—"; const t = new Date(v); return isNaN(t) ? "—" : `${t.getMonth() + 1}/${t.getDate()}`; };
  const byM = new Map(BX.boxes.map((b) => [String(b.member).toLowerCase(), b]));
  const nm = (em) => { const m = (BX.members || []).find((x) => String(x.email).toLowerCase() === String(em || "").toLowerCase()); return m ? (m.name || m.email) : String(em || "").split("@")[0]; };
  pane.innerHTML = `<div class="bx">
    <div class="bx-main">
      <div class="bx-bar"><input class="kc-input" id="bxQ" placeholder="会社名・担当者・電話で探す" value="${esc(BX.f.q)}" style="max-width:240px" />
        <select class="kc-input" id="bxList" style="max-width:220px"><option value="">リスト：すべて</option>${BX.lists.map((l) => `<option value="${l.id}" ${String(BX.f.list) === String(l.id) ? "selected" : ""}>${esc(l.name)}（${l.open}）</option>`).join("")}</select>
        <select class="kc-input" id="bxStage" style="max-width:170px"><option value="">ステージ：すべて</option>${(BX.stages || []).map((s) => `<option ${BX.f.stage === s.stage ? "selected" : ""}>${esc(s.stage)}</option>`).join("")}</select>
        <select class="kc-input" id="bxIdle" style="max-width:190px"><option value="">最後にかけてから：すべて</option>${[[3, "3日以上"], [7, "7日以上"], [14, "14日以上"], [30, "30日以上"]].map(([v, l]) => `<option value="${v}" ${String(BX.f.idle) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>
        <label class="bx-chk"><input type="checkbox" id="bxNot" ${BX.f.notBoxed ? "checked" : ""}/> 今日もう箱に入れたリードは出さない</label></div>
      <div class="bx-bar"><span class="bx-info">${BX.sel.size ? `<b>${BX.sel.size}件</b>を選んでいます → 右の箱を押すと入ります` : `リードを押して選ぶ（何件でも・Shift で範囲）→ 右の箱を押すと入る`}</span><span class="note" style="margin-left:auto">${BX.total.toLocaleString()}件のうち ${BX.rows.length.toLocaleString()}件を表示</span>${BX.sel.size ? '<button type="button" class="btn ghost" id="bxClr">選ぶのをやめる</button>' : ""}</div>
      <div class="bx-tbl"><div class="bx-tr h"><span><input type="checkbox" id="bxAll" /></span><span>ステージ</span><span>会社名・担当者</span><span>リスト</span><span>最終架電日</span><span>最終結果</span><span>最後の履歴のメモ</span><span>箱</span></div>
      ${BX.rows.map((r, i) => `<div class="bx-tr${BX.sel.has(r.id) ? " sel" : ""}${r.box_member ? " boxed" : ""}" data-i="${i}" data-id="${r.id}"><span><input type="checkbox" ${BX.sel.has(r.id) ? "checked" : ""} ${r.box_member ? "disabled" : ""}/></span><span class="st">${esc(r.stage || "—")}</span><span class="co"><b>${esc(r.company || "")}</b><small>${esc(r.person || "")}${r.calls ? `・${r.calls}件の記録` : ""}</small></span><span class="st">${esc(r.list_name || "")}</span><span>${d(r.last_at)}</span><span class="st">${esc(r.last_result || "—")}</span><span class="memo" title="${esc(r.last_memo || "")}">${esc(r.last_memo || "")}</span><span>${r.box_member ? `<span class="own">${esc(nm(r.box_member))}</span>` : ""}</span></div>`).join("") || '<div class="note" style="padding:14px">リードがありません</div>'}
      </div>
      ${BX.rows.length < BX.total ? '<button type="button" class="btn ghost" id="bxMore" style="margin-top:8px;width:100%">もっと見る（200件）</button>' : ""}
    </div>
    <div class="bx-side"><div class="bx-sh">今日の箱 <small>${new Date(Date.now() + 9 * 3600000).toISOString().slice(5, 10).replace("-", "/")}だけ</small></div>
      ${(BX.members || []).map((m) => { const b = byM.get(String(m.email).toLowerCase()) || { n: 0, byList: {} }; return `<div class="bx-box${b.n ? " has" : ""}" data-em="${esc(m.email)}" role="button" tabindex="0"><div class="hd"><span class="av">${esc((m.name || m.email).slice(0, 1))}</span><b>${esc(m.name || m.email)}</b><span class="n">${b.n}</span></div><div class="g"><i style="width:${Math.min(100, (b.n / 60) * 100)}%"></i></div><div class="ls">${b.n ? Object.entries(b.byList).map(([a, c]) => `${esc(a)} ${c}`).join("・") : "空の箱"}</div>${b.n ? `<button type="button" class="bx-out" data-out="${esc(m.email)}">中身を外す</button>` : ""}</div>`; }).join("")}
      <div class="note" style="margin-top:6px">目安 60件／人。明日になると空に戻ります（リードは元のリストに入ったまま）。メンバーの「かける」画面のいちばん上に「今日の箱」が出ます。</div>
    </div></div>`;
  const reload = async () => { BX.sel.clear(); try { await bxLoad(false); } catch (e) { alert(e.message); } bxRender(); };
  let t0 = 0; $("bxQ").addEventListener("input", (e) => { clearTimeout(t0); t0 = setTimeout(() => { BX.f.q = e.target.value.trim(); reload(); }, 300); });
  $("bxList").addEventListener("change", (e) => { BX.f.list = e.target.value; reload(); });
  $("bxStage").addEventListener("change", (e) => { BX.f.stage = e.target.value; reload(); });
  $("bxIdle").addEventListener("change", (e) => { BX.f.idle = e.target.value; reload(); });
  $("bxNot").addEventListener("change", (e) => { BX.f.notBoxed = e.target.checked ? "1" : ""; reload(); });
  const clr = $("bxClr"); if (clr) clr.addEventListener("click", () => { BX.sel.clear(); bxRender(); });
  $("bxAll").addEventListener("change", (e) => { for (const r of BX.rows) if (!r.box_member) e.target.checked ? BX.sel.add(r.id) : BX.sel.delete(r.id); bxRender(); });
  let lastI = -1;
  pane.querySelectorAll(".bx-tr[data-id]").forEach((row) => row.addEventListener("click", (e) => {
    const i = Number(row.dataset.i), r = BX.rows[i]; if (!r || r.box_member) return;
    if (e.shiftKey && lastI >= 0) { const [a, b] = [Math.min(lastI, i), Math.max(lastI, i)]; for (let k = a; k <= b; k++) if (!BX.rows[k].box_member) BX.sel.add(BX.rows[k].id); }
    else BX.sel.has(r.id) ? BX.sel.delete(r.id) : BX.sel.add(r.id);
    lastI = i; bxRender();
  }));
  const more = $("bxMore"); if (more) more.addEventListener("click", async () => { more.disabled = true; try { await bxLoad(true); } catch (er) { alert(er.message); } bxRender(); });
  pane.querySelectorAll(".bx-box").forEach((b) => b.addEventListener("click", async (e) => {
    if (e.target.closest("[data-out]")) return;
    if (!BX.sel.size) { alert("先に左のリードを選んでください"); return; }
    const n = BX.sel.size;
    try { const r = await (await fetch("/api/calls/boxes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ member: b.dataset.em, ids: [...BX.sel] }) })).json(); if (r.error) throw new Error(r.error); BX.boxes = r.boxes || BX.boxes; }
    catch (er) { alert(er.message); return; }
    const who = nm(b.dataset.em); BX.sel.clear();
    try { await bxLoad(false); } catch {}
    bxRender();
    if (typeof say === "function") say("ldSt", `${n}件を ${who} の箱に入れました`, 3000);
  }));
  pane.querySelectorAll("[data-out]").forEach((b) => b.addEventListener("click", async () => {
    const em = b.dataset.out; if (!confirm(`${nm(em)} の今日の箱を空にします。よろしいですか？`)) return;
    try {
      const d0 = await (await fetch(`/api/calls/targets?list=box&member=${encodeURIComponent(em)}`)).json();
      const ids = (d0.items || []).map((x) => x.id).filter(Boolean);
      if (ids.length) { const r = await (await fetch("/api/calls/boxes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ remove: true, ids }) })).json(); BX.boxes = r.boxes || BX.boxes; }
      await bxLoad(false);
    } catch (er) { alert(er.message); }
    bxRender();
  }));
}

// かける画面の行の「最後のメモ」：だれが・いつ（例：中澤 10/27）＋メモを短く。通話録音の要約は「要点 → 反応（次回）」に縮める（2026-11-07 田中さん）
function kcMemoCompact(memo) {
  const t = String(memo || "").replace(/\r/g, "").replace(/\n?・?\s*会話なし（[^\n]*/g, "");
  // 見出しのある古い記録と、見出しの無い新しい記録（「・相手：」「・要点：」から始まる行）の両方
  let i = t.indexOf("【通話録音の要約】");
  if (i < 0) { const m = t.match(/(^|\n)・?\s*(相手|要点|反応|次回)\s*[:：]/); if (m) i = m.index + (m[1] ? 1 : 0); }
  const human = (i >= 0 ? t.slice(0, i) : t).replace(/^結果[:：].*$/m, "").replace(/^メモ[:：]\s*/m, "").replace(/\s+/g, " ").trim();
  if (i < 0) return human;
  const sum = t.slice(i);
  const pick = (k) => { const m = sum.match(new RegExp(`${k}\\s*[:：]\\s*([^\\n・･]+)`)); return m ? m[1].trim() : ""; };
  const yo = pick("要点"), han = pick("反応"), next = pick("次回");
  const ai = [yo, han ? `→ ${han}` : "", next ? `（次回：${next}）` : ""].filter(Boolean).join(" ");
  return [human, ai].filter(Boolean).join("｜");
}
function kcLastMemoHtml(x) {
  const sur = (who) => { who = String(who || "").trim(); if (!who) return ""; const p = who.split(/[\s　]+/); return p.length > 1 ? p[0] : (who.length >= 4 ? who.slice(0, 2) : who); };
  const md = (at) => { const d = at ? new Date(at) : null; return d && !isNaN(d) ? `${d.getMonth() + 1}/${d.getDate()}` : ""; };
  const tag = (who, at, cls = "") => (who || at ? `<span class="kc-lm-who${cls}">${esc(sur(who))}${who && at ? " " : ""}${esc(md(at))}</span>` : "");
  // いちばん新しい架電（メモが無くても）：だれが・いつ・結果。メモがあればメモ（2026-11-07：前の人のメモが、新しくかけた人の名前で出ないように）
  const lcAt = x["最終架電の日時"], lcWho = x["最終架電の人"];
  const lmAt = x["最終メモの日時"], lmWho = x["最終メモの人"];
  if (lcAt && x["最終架電のメモ"]) return `<div class="kc-lastmemo" title="${esc(x["最終架電のメモ"])}">${tag(lcWho, lcAt)}${esc(kcMemoCompact(x["最終架電のメモ"]))}</div>`;
  const prev = x["最終コメント"] ? `<span class="kc-lm-prev">${tag(lmWho, lmAt, " old")}${esc(kcMemoCompact(x["最終コメント"]))}</span>` : "";
  if (lcAt) return `<div class="kc-lastmemo" title="${esc(x["最終コメント"] || "")}">${tag(lcWho, lcAt)}${esc(String(x["最終架電の結果"] || "").replace(/^担当者接触[:：]/, "")) || "メモなし"}${prev ? `<br>${prev}` : ""}</div>`;
  return x["最終コメント"] ? `<div class="kc-lastmemo" title="${esc(x["最終コメント"])}">${tag(lmWho || x["最終メモの人"], lmAt || x["最終日時"])}${esc(kcMemoCompact(x["最終コメント"]))}</div>` : "";
}

// ===================== Zoomアカウントの貸し出し（2026-11-07 田中さん）=====================
// 共有のZoomアカウントを、その日だけ借りて使う。借りたアカウントのID・パスワードをここで見てコピーし、Zoomにログインする
async function kcZoomShareOpen() {
  let d; try { d = await (await fetch("/api/zoom-share")).json(); if (d.error) throw new Error(d.error); } catch (e) { alert(e.message); return; }
  document.querySelectorAll(".kc-zs-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "kc-zs-bg";
  const short = (a) => String(a).split("@")[0];
  const ini = (a) => short(a).split(/[._-]/).map((s) => s.slice(0, 1).toUpperCase()).join("").slice(0, 2);
  const used = d.items.filter((x) => x.holder && x.confirmed).length;
  const mine = d.items.find((x) => x.account === d.mine);
  const card = (x) => {
    const busy = x.holder && x.account !== d.mine;
    return `<div class="zs-card${busy ? " busy" : ""}"><span class="av">${esc(ini(x.account))}</span><div class="nm"><b>${esc(short(x.account))}</b><small>${busy ? (x.confirmed ? `<i class="dot busy"></i>${esc(x.holderName)}さんが使用中` : `<i class="dot wait"></i>${esc(x.holderName)}さんがログイン中…`) : `<i class="dot free"></i>空いています`}${x.hasPass ? "" : "・PW未登録"}${x.hasEmp ? "" : "・社員番号未登録"}</small></div>
      ${busy ? (d.admin ? `<button type="button" class="zs-ghost" data-zs-force="${esc(x.account)}">返してもらう</button>` : "") : `<button type="button" class="zs-go" data-zs-take="${esc(x.account)}">使う</button>`}
      ${d.admin ? `<button type="button" class="zs-icon" title="${x.hasPass ? "パスワードを変える" : "パスワードを登録"}" data-zs-set="${esc(x.account)}">⚙</button>` : ""}</div>`;
  };
  bg.innerHTML = `<div class="zs">
    <div class="zs-top"><div><span class="zs-k">📞 ZOOM SHARE</span><b>Zoomアカウント</b><small>今日の使用 ${used} / ${d.items.length}</small></div><button type="button" class="zs-x" data-zs-x aria-label="閉じる">✕</button></div>
    ${mine ? `<div class="zs-mine"><div class="zs-mh"><span class="av big">${esc(ini(mine.account))}</span><div>${mine.confirmed ? `<span class="zs-tag ok">✓ 使用中（Zoomにつながっています）</span>` : `<span class="zs-tag wait">ログイン待ち：Zoomにサインインすると「使用中」になります</span><button type="button" class="zs-ok" data-zs-okd>✓ ログインできた</button>`}<b>${esc(short(mine.account))}</b></div><button type="button" class="zs-ghost light" data-zs-rel style="margin-left:auto">返す</button>${d.admin ? `<button type="button" class="zs-icon light" title="パスワードを変える" data-zs-set="${esc(mine.account)}">⚙</button>` : ""}</div>
      <div class="zs-cred"><div class="f"><span>ID</span><code>${esc(mine.account)}</code><button type="button" class="zs-cp" data-cp="${esc(mine.account)}">コピー</button></div>
        <div class="f"><span>社員番号<br><small>Okta</small></span><code data-emp>${mine.hasEmp ? "••••••" : "未登録"}</code><button type="button" class="zs-cp" data-cp-emp hidden>コピー</button></div>
        <div class="f"><span>パスワード<br><small>Zoom・Okta</small></span><code data-pw>••••••••</code><button type="button" class="zs-cp" data-zs-pw="${esc(mine.account)}">見る</button><button type="button" class="zs-cp" data-cp-pw hidden>コピー</button></div></div>
      ${mine.confirmed ? "" : (document.documentElement.dataset.kcZoomExt === "1" ? `<button type="button" class="zs-signin auto" data-zs-auto><b>⚡ 自動でサインイン ↗</b><small>Google → Okta（社員番号・パスワード）→ Zoom を、拡張機能が自動で進めます</small></button>` : `<div class="zs-extnote">💡 このChromeに拡張機能「kincall Zoomサインイン補助」を入れると、ここに「⚡ 自動でサインイン」が出ます（ふだんのChromeでOK） <a href="/kinbot-ext.zip" download>拡張機能をダウンロード</a>・<button type="button" class="zs-linkbtn" data-zs-exthow>入れ方</button></div>`)}
      <!-- 手動のサインインのボタンは出さない（自分のGoogleで開いてしまうため。拡張機能で自動にする）（2026-11-07） -->

    </div>` : `<div class="zs-hint">空いているアカウントの「使う」を押すと、今日はあなたのアカウントになります（夜に自動で返却）。</div>`}
    <div class="zs-grid">${d.items.filter((x) => x.account !== d.mine).map(card).join("") || '<div class="zs-hint">ほかのアカウントはありません</div>'}</div>
    ${d.admin ? `<div class="zs-add"><input data-zs-new placeholder="＋ アカウントを足す（メールアドレス）" /><button type="button" class="zs-go" data-zs-add>足す</button></div>` : ""}
    <details class="zs-chrome"><summary>🧭 自分のZoomで開いてしまうときは「Zoom専用のChrome」</summary>
      <div class="c zs-ho"><b>🔑 ログインしたまま専用のChromeへ（Google・Oktaのログインなし）</b><small>下のボタンで「引き継ぎのリンク」を作り、専用のChromeで開くと、あなたとしてそのままログインできます（5分だけ・1回だけ使えます）。</small>
        <div class="zs-cmd"><button type="button" class="zs-go" data-ho>引き継ぎのリンクを作る</button><code data-ho-url hidden></code><button type="button" class="zs-cp" data-ho-cp hidden>コピー</button></div></div>
      <div class="c"><b>Chromeのプロフィールを足す（おすすめ）</b><small>右上の自分のアイコン →「追加（＋）」→「アカウントなしで続行」→ 名前「Zoom共有」。そのウィンドウで kincall を開いてブックマーク。次からはアイコンで切りかえるだけ。</small></div>
      <div class="c"><b>Windowsなら、デスクトップにショートカットを作る</b><small>デスクトップで右クリック →「新規作成」→「ショートカット」→「項目の場所」に下の1行を貼る →「次へ」→ 名前を「kincall（Zoom共有）」にして完了。次からはそのアイコンをダブルクリックするだけで、Zoom専用のChromeでkincallが開きます。（すぐ試すなら、Windowsキー＋R に貼って Enter でも開きます）</small><div class="zs-cmd"><code data-cmd-win>${esc(`"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="%LOCALAPPDATA%\\kincall-zoom" "${location.origin}/kincall"`)}</code><button type="button" class="zs-cp" data-cp-win>コピー</button></div></div>
    </details>
    <div class="zs-foot">録音・通話履歴は、使っていた時間の分だけあなたの記録になります。パスワードは使っている本人と管理者だけが見られます。</div>
  </div>`;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); if (window._kcZsRefresh) window._kcZsRefresh(); }; const again = () => { bg.remove(); kcZoomShareOpen(); if (window._kcZsRefresh) window._kcZsRefresh(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-zs-x]").addEventListener("click", close);
  const copy = async (btn, text) => {
    let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch { try { const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); ok = document.execCommand("copy"); t.remove(); } catch {} }
    if (!ok) return; const t0 = btn.textContent; btn.textContent = "✓"; btn.classList.add("ok"); setTimeout(() => { btn.textContent = t0; btn.classList.remove("ok"); }, 1400);
  };
  bg.querySelectorAll("[data-cp]").forEach((b) => b.addEventListener("click", () => copy(b, b.dataset.cp)));
  const cpw = bg.querySelector("[data-cp-win]"); if (cpw) cpw.addEventListener("click", () => copy(cpw, bg.querySelector("[data-cmd-win]").textContent));
  const ho = bg.querySelector("[data-ho]"); if (ho) ho.addEventListener("click", async () => {
    try {
      const r = await post("/api/auth/handoff");
      const code = bg.querySelector("[data-ho-url]"), cp = bg.querySelector("[data-ho-cp]");
      code.textContent = r.url; code.hidden = false; cp.hidden = false; cp.onclick = () => copy(cp, r.url); ho.textContent = "作り直す";
      // Windows の1行も、このリンクで開くものに入れかえる（そのまま貼れば、ログイン済みで開く）
      const win = bg.querySelector("[data-cmd-win]");
      if (win) win.textContent = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="%LOCALAPPDATA%\\kincall-zoom" "${r.url}"`;
      copy(cp, r.url);
    } catch (e) { alert(e.message); }
  });
  const post = async (url, body) => { const r = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) })).json(); if (r.error) throw new Error(r.error); return r; };
  // 使う：アカウントの窓（この画面）のまま、引き継ぎのリンクを作ってコピーしておく（2026-11-07 田中さん）
  bg.querySelectorAll("[data-zs-take]").forEach((b) => b.addEventListener("click", async () => {
    try {
      await post("/api/zoom-share/checkout", { account: b.dataset.zsTake });
      let url = ""; try { const h = await post("/api/auth/handoff"); url = h.url; } catch {}
      let ok = false;
      if (url) { try { await navigator.clipboard.writeText(url); ok = true; } catch { try { const t = document.createElement("textarea"); t.value = url; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); ok = document.execCommand("copy"); t.remove(); } catch {} } }
      again();
      kcZsToast(ok ? "引き継ぎのリンクをコピーしました。専用のChrome（Zoom共有）のアドレス欄に貼ってください（5分・1回だけ）" : (url ? `引き継ぎのリンク：${url}` : "使うにしました"));
    } catch (e) { alert(e.message); }
  }));
  bg.querySelectorAll("[data-zs-rel]").forEach((b) => b.addEventListener("click", async () => { try { await post("/api/zoom-share/release"); again(); } catch (e) { alert(e.message); } }));
  bg.querySelectorAll("[data-zs-force]").forEach((b) => b.addEventListener("click", async () => { if (!confirm(`${b.dataset.zsForce} を返してもらいます。よろしいですか？`)) return; try { await post("/api/zoom-share/release", { account: b.dataset.zsForce }); again(); } catch (e) { alert(e.message); } }));
  bg.querySelectorAll("[data-zs-set]").forEach((b) => b.addEventListener("click", async () => {
    const acc = b.dataset.zsSet;
    const emp = prompt(`${acc} のOktaの社員番号（変えないときは空のままOK）`); if (emp === null) return;
    const pw = prompt(`${acc} のパスワード（Zoom・Okta 共通。変えないときは空のままOK）`); if (pw === null) return;
    if (!emp.trim() && !pw) return;
    try { await post("/api/zoom-share/account", { account: acc, ...(emp.trim() ? { empNo: emp.trim() } : {}), ...(pw ? { password: pw } : {}) }); again(); } catch (e) { alert(e.message); }
  }));
  const add = bg.querySelector("[data-zs-add]"); if (add) add.addEventListener("click", async () => { const v = bg.querySelector("[data-zs-new]").value.trim(); if (!v) return; try { await post("/api/zoom-share/account", { account: v }); again(); } catch (e) { alert(e.message); } });
  // 「Googleで Zoom にサインイン」：押したその場でメールアドレスをコピー（別のタブが開くとコピーできなくなるため、先に読んでおく）。
  //   Google・Okta の入力欄には kincall から直接入れられないので、①メール ②社員番号 ③パスワード の順にコピーできるボタンを出す
  const si = bg.querySelector("[data-zs-signin]");
  let cred = null;
  if (si && mine) {
    fetch(`/api/zoom-share/password?account=${encodeURIComponent(mine.account)}`).then((r) => r.json()).then((r) => { if (!r.error) cred = r; }).catch(() => {});
    const syncCopy = (text) => { try { const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); return true; } catch { return false; } };
    const bindBtn = (sel, get) => { const b = bg.querySelector(sel); if (!b) return; b.addEventListener("click", () => { const v = get(); if (!v) { b.textContent = "未登録"; return; } if (syncCopy(v)) { const t0 = b.textContent; b.textContent = "✓ コピーしました"; b.classList.add("ok"); setTimeout(() => { b.textContent = t0; b.classList.remove("ok"); }, 1600); } }); };
    si.addEventListener("click", () => { syncCopy(mine.account); const box = bg.querySelector("[data-zs-okta]"); if (box) box.hidden = false; });
    bindBtn("[data-okta-mail]", () => mine.account);
    bindBtn("[data-okta-emp]", () => cred && cred.empNo);
    bindBtn("[data-okta-pw]", () => cred && cred.password);
  }
  const auto = bg.querySelector("[data-zs-auto]"); if (auto && mine) auto.addEventListener("click", () => kcZoomAutoLogin(mine.account, auto));
  const how = bg.querySelector("[data-zs-exthow]"); if (how) how.addEventListener("click", () => alert("拡張機能の入れ方（ふだん使うChromeに1回だけ）\n\n1. 「拡張機能をダウンロード」でZIPを保存して、右クリック →「すべて展開」\n2. Chromeで chrome://extensions を開く\n3. 右上の「デベロッパー モード」をオン\n4. 「パッケージ化されていない拡張機能を読み込む」→ 展開したフォルダを選ぶ\n5. kincallを読み込み直すと「⚡ 自動でサインイン」が出ます"));
  const okd = bg.querySelector("[data-zs-okd]"); if (okd) okd.addEventListener("click", async () => { try { await post("/api/zoom-share/confirm", { manual: true }); again(); } catch (e) { alert(e.message); } });
  const pwb = bg.querySelector("[data-zs-pw]"); if (pwb) pwb.addEventListener("click", async () => {
    const code = bg.querySelector("[data-pw]"), cp = bg.querySelector("[data-cp-pw]");
    if (pwb.dataset.shown) { code.textContent = "••••••••"; pwb.textContent = "見る"; delete pwb.dataset.shown; const ec = bg.querySelector("[data-emp]"); if (ec && ec.textContent !== "未登録") ec.textContent = "••••••"; return; }
    try {
      const r = await (await fetch(`/api/zoom-share/password?account=${encodeURIComponent(pwb.dataset.zsPw)}`)).json(); if (r.error) throw new Error(r.error);
      code.textContent = r.password; pwb.textContent = "隠す"; pwb.dataset.shown = "1"; cp.hidden = false; cp.onclick = () => copy(cp, r.password);
      const ec = bg.querySelector("[data-emp]"), ecp = bg.querySelector("[data-cp-emp]");
      if (ec && r.empNo) { ec.textContent = r.empNo; ecp.hidden = false; ecp.onclick = () => copy(ecp, r.empNo); }
    }
    catch (e) { alert(e.message); }
  });
}
(function kcZoomShareButton() {
  const host = document.getElementById("kcToday"); if (!host || document.getElementById("kcZsBtn")) return;
  const b = document.createElement("button"); b.type = "button"; b.id = "kcZsBtn"; b.className = "kc-zs-btn"; b.textContent = "📞 Zoomアカウント";
  b.addEventListener("click", kcZoomShareOpen);
  // 「探す」の右に置く（2026-11-07 田中さん：探すとZoomの表示を入れかえ）
  const find = document.getElementById("kcTopFind");
  if (find && find.parentElement) find.parentElement.insertBefore(b, find.nextSibling); else host.parentElement.insertBefore(b, host.nextSibling);
  const refresh = () => fetch("/api/zoom-share").then((r) => r.json()).then((d) => {
    const m = d && d.mine ? (d.items || []).find((x) => x.account === d.mine) : null;
    _kcZsMine = m || null;
    b.textContent = m ? `📞 Zoom：${m.account.split("@")[0]}${m.confirmed ? " ✓" : "（ログイン待ち）"}` : "📞 Zoomアカウント";
    b.classList.toggle("wait", !!(m && !m.confirmed));
  }).catch(() => {});
  refresh(); setInterval(() => { if (_kcZsMine && !_kcZsMine.confirmed) refresh(); }, 60000);
  window._kcZsRefresh = refresh;
})();
// Zoom電話で発信したら、その番号・内線が借りたアカウントのものか確かめて「使用中」にする
let _kcZsMine = null;
document.addEventListener("kc-zoom-event", (e) => {
  const t = e.detail && e.detail.type, dd = (e.detail && e.detail.data) || {};
  if (!_kcZsMine || _kcZsMine.confirmed || !/zp-call-(ringing|connected)-event/.test(t)) return;
  const me = dd.direction === "inbound" ? (dd.callee || {}) : (dd.caller || {});
  fetch("/api/zoom-share/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: me.phoneNumber || "", ext: me.extensionNumber || "" }) })
    .then((r) => r.json()).then((r) => { if (r && r.confirmed && window._kcZsRefresh) window._kcZsRefresh(); }).catch(() => {});
});

// 「使う」を押したあと：専用のChromeへ移る画面（引き継ぎのリンクを作ってコピー → 専用のChromeで開く → そこでZoomのサインイン）（2026-11-07 田中さん）
async function kcZoomSetupOpen(account) {
  document.querySelectorAll(".kc-zs-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "kc-zs-bg";
  const short = String(account).split("@")[0];
  bg.innerHTML = `<div class="zs"><div class="zs-top"><div><span class="zs-k">📞 ZOOM SHARE</span><b>${esc(short)} を使う準備</b><small>専用のChromeで、Zoomにサインインします</small></div><button type="button" class="zs-x" data-x aria-label="閉じる">✕</button></div>
    <div class="zsu">
      <div class="zsu-step"><i>1</i><div><b>引き継ぎのリンクをコピーしました</b><small>このリンクを開くと、専用のChromeでも、あなたとしてkincallに入れます（5分・1回だけ）。</small>
        <div class="zs-cmd"><code data-url>作っています…</code><button type="button" class="zs-cp" data-cp-url>コピー</button></div></div></div>
      <div class="zsu-step"><i>2</i><div><b>専用のChrome（Zoom共有）を開いて、アドレス欄に貼る</b><small>Chromeの右上のアイコンで「Zoom共有」に切りかえるか、デスクトップの「kincall（Zoom共有）」のショートカットから開いてください。</small>
        <div class="zs-cmd"><code data-win>…</code><button type="button" class="zs-cp" data-cp-win>コピー</button></div><small>↑ ショートカットが無いときは、Windowsキー＋R にこの1行を貼って Enter（専用のChromeがリンク付きで開きます）</small></div></div>
      <div class="zsu-step"><i>3</i><div><b>開いた画面で、Googleで Zoom にサインイン</b><small>専用のChromeでは、社員番号・パスワードの窓と、Zoomのサインイン（Google → Okta）が自動で開きます。Oktaの画面で、借りたアカウントの社員番号とパスワードを入れてください。サインインできると「使用中 ✓」になります。</small></div></div>
    </div></div>`;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); if (window._kcZsRefresh) window._kcZsRefresh(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  const copy = async (btn, text) => { try { await navigator.clipboard.writeText(text); const t = btn.textContent; btn.textContent = "✓"; btn.classList.add("ok"); setTimeout(() => { btn.textContent = t; btn.classList.remove("ok"); }, 1400); } catch {} };
  try {
    const r = await (await fetch("/api/auth/handoff", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json(); if (r.error) throw new Error(r.error);
    const url = r.url; const win = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="%LOCALAPPDATA%\\kincall-zoom" "${url}"`;
    bg.querySelector("[data-url]").textContent = url; bg.querySelector("[data-win]").textContent = win;
    bg.querySelector("[data-cp-url]").addEventListener("click", (e) => copy(e.currentTarget, url));
    bg.querySelector("[data-cp-win]").addEventListener("click", (e) => copy(e.currentTarget, win));
    copy(bg.querySelector("[data-cp-url]"), url);
  } catch (e) { bg.querySelector("[data-url]").textContent = `作れませんでした：${e.message}`; }
}
// 専用のChromeで引き継ぎのリンクから開いたとき（?zsetup=1）：Zoomアカウントの窓（ID・社員番号・パスワードを開いた状態）と、kincallの中のZoom電話（サインインの画面）を出す
(function kcZoomSetupLanding() {
  const u = new URL(location.href); if (!u.searchParams.has("zsetup")) return;
  u.searchParams.delete("zsetup"); history.replaceState(null, "", u.pathname + (u.search || "") + u.hash);
  setTimeout(async () => {
    await kcZoomShareOpen();
    const pw = document.querySelector("[data-zs-pw]"); if (pw) pw.click();   // ID・社員番号・パスワードを見える状態に
    const au = document.querySelector("[data-zs-auto]");
    if (au) { au.classList.add("pulse"); au.click(); }
    else {
      const si = document.querySelector("[data-zs-signin]");
      if (si) { si.classList.add("pulse"); try { const w = window.open(si.href, "_blank", "noopener"); if (w) si.querySelector("small").textContent = "Zoomのサインイン（Google → Okta）を新しいタブで開きました。Oktaで上の社員番号とパスワードを入れてください。開かなければ、ここを押してください"; } catch {} }
    }
  }, 1200);
})();

// 拡張機能に、借りたアカウントのログイン情報を渡して、Google → Okta → Zoom のサインインを自動で進めてもらう（2026-11-07）
async function kcZoomAutoLogin(account, btn) {
  try {
    const r = await (await fetch(`/api/zoom-share/password?account=${encodeURIComponent(account)}`)).json(); if (r.error) throw new Error(r.error);
    if (!r.empNo) { alert("社員番号が登録されていません。田中さん（管理者）に「⚙」から登録してもらってください"); return; }
    const done = new Promise((res) => { const h = (e) => { if (e.source === window && e.data && e.data.source === "kc-zoom-ext" && e.data.type === "zoom-autologin-result") { window.removeEventListener("message", h); res(e.data); } }; window.addEventListener("message", h); setTimeout(() => res({ ok: false, error: "拡張機能から返事がありません" }), 4000); });
    window.postMessage({ source: "kincall", type: "zoom-autologin", cred: { account: r.account, empNo: r.empNo, password: r.password } }, location.origin);
    const res = await done;
    if (!res.ok) throw new Error(res.error || "拡張機能が動きませんでした");
    if (btn) { btn.querySelector("small").textContent = "新しいタブでサインインを進めています。続けてパソコンのZoomアプリで「サインイン」→「Google」を押すと、10分間は同じく自動で入ります（最後に「Zoom Workplaceを開く」を押す）"; }
  } catch (e) { alert(e.message); }
}

function kcZsToast(msg) {
  document.querySelectorAll(".zs-toast").forEach((x) => x.remove());
  const t = document.createElement("div"); t.className = "zs-toast"; t.textContent = "✓ " + msg;
  document.body.appendChild(t); requestAnimationFrame(() => t.classList.add("on"));
  setTimeout(() => { t.classList.remove("on"); setTimeout(() => t.remove(), 400); }, 5000);
}

// 自分の名前（記録した直後に、行の「最後の架電」を自分の名前で出すため）
fetch("/api/me").then((r) => r.json()).then((m) => { window.KC_ME_NAME = (m && (m.displayName || m.name || m.username)) || ""; }).catch(() => {});

// 記録の窓の右上に「‹ 前」「次 ›」：表の上下のリードの記録へ、窓をスライドさせて移る（✕で閉じなくてよい）（2026-11-07 田中さん）
function kcRecNav(m, id, opt) {
  if (!m || !m.el || (opt && opt.histOnly)) return;
  const modal = m.el.querySelector(".kc-modal"); const btns = m.el.querySelector(".kc-modal-btns");
  if (!modal || !btns) return;
  if (opt && opt.slide) { modal.classList.add(opt.slide === "prev" ? "kc-slide-in-l" : "kc-slide-in-r"); setTimeout(() => modal.classList.remove("kc-slide-in-l", "kc-slide-in-r"), 400); }
  if (opt && opt.prevDone) {
    const head = modal.querySelector(".kc-modal-head");
    if (head) { head.insertAdjacentHTML("afterend", `<div class="kc-prevdone"><span class="ck">✓</span>${esc(opt.prevDone.company || "前のリード")} を記録しました${opt.prevDone.result ? `（${esc(opt.prevDone.result)}）` : ""}　→　次のリードです</div>`); setTimeout(() => { const b = modal.querySelector(".kc-prevdone"); if (b) b.classList.add("hide"); }, 3200); setTimeout(() => { const b = modal.querySelector(".kc-prevdone"); if (b) b.remove(); }, 3800); }
  }
  const order = () => [...document.querySelectorAll(".kc-table tbody tr[data-id]")].map((tr) => tr.dataset.id).filter((v, i, a) => v && a.indexOf(v) === i);
  const ids = order(); const at = ids.indexOf(String(id));
  const prevId = at > 0 ? ids[at - 1] : "", nextId = at >= 0 && at < ids.length - 1 ? ids[at + 1] : "";
  m._nextId = nextId;
  const nav = document.createElement("span"); nav.className = "kc-recnav";
  nav.innerHTML = `<button type="button" class="kc-nav-b" data-nav="prev" ${prevId ? "" : "disabled"} title="ひとつ上のリード">‹ 前</button><span class="kc-nav-n">${at >= 0 ? `${at + 1} / ${ids.length}` : ""}</span><button type="button" class="kc-nav-b next" data-nav="next" ${nextId ? "" : "disabled"} title="ひとつ下のリード（記録していない入力があれば確かめます）">次 ›</button>`;
  btns.insertBefore(nav, btns.firstChild);
  const cs = document.createElement("button"); cs.type = "button"; cs.className = "kc-nav-b kc-cs-btn"; cs.textContent = "🤝 案件共有"; cs.title = "社内の案件共有フォームに、この会社の情報を入れて開きます";
  cs.addEventListener("click", () => kcCaseShareOpen(id));
  btns.insertBefore(cs, nav);
  // 記録の窓からも資料送付（2026-11-10 植野さんの要望）
  if (typeof openDocSend === "function") { const ds = document.createElement("button"); ds.type = "button"; ds.className = "kc-nav-b kc-cs-btn"; ds.textContent = "📄 資料送付"; ds.title = "この会社に資料を送ります（記録の窓は開いたまま）";
    ds.addEventListener("click", () => openDocSend(id)); btns.insertBefore(ds, cs); }
  const go = (dir) => {
    const to = dir === "prev" ? prevId : nextId; if (!to) return;
    const memo = (m.el.querySelector("#kcMemo") || {}).value || "", res = (m.el.querySelector("#kcResult") || {}).value || "";
    if ((memo.trim() || res) && !m._saved && !confirm("記録していない入力があります。記録せずに次のリードへ進みますか？")) return;
    modal.classList.add(dir === "prev" ? "kc-slide-out-r" : "kc-slide-out-l");
    setTimeout(() => {
      m.close();
      const tr = document.querySelector(`.kc-table tbody tr[data-id="${CSS.escape(to)}"]`);
      if (tr) { tr.scrollIntoView({ block: "center" }); tr.classList.add("kc-row-flash"); setTimeout(() => tr.classList.remove("kc-row-flash"), 1600); }
      openTarget(to, undefined, { slide: dir });
    }, 200);
  };
  nav.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", () => go(b.dataset.nav)));
  // キーボード：Alt＋→ で次、Alt＋← で前
  const key = (e) => { if (!document.body.contains(m.el)) { document.removeEventListener("keydown", key); return; } if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); go("next"); } if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); go("prev"); } };
  document.addEventListener("keydown", key);
}

// ===================== 案件共有（社内の案件共有_申請フォーム）（2026-11-08 田中さん「案件共有しやすいようにしたい」）=====================
const CS_FIELDS = ["新卒採用(媒体)", "新卒採用(紹介)", "中途採用(媒体)", "二次店希望(PS)", "中途採用(紹介)/未経験OK", "中途採用(紹介)/未経験OK （Bee）", "中途採用(紹介)/経験必須", "アルバイト採用", "派遣利用（オフィスワーク）", "派遣利用（介護）", "派遣利用（その他）", "業務委託", "ツール制作（Web、パンフレット、スライド、動画など）", "どこでもオープンカンパニー", "Bスポンサーズ（高卒採用）"];
const CS_ATTR = ["ユーザー", "今期ユーザー", "新規"];
const CS_DESK = ["事務局対応不要（自身で共有先へ連携済み）", "事務局対応必要（共有先と事前に接続希望）", "事務局対応必要（事務局側で担当者調整次第、先方へ直接連絡でOK）"];
const CS_WHEN = ["すぐに", "1ヶ月以内", "3ヶ月以内", "半年以内", "常時", "27卒", "28卒", "不明"];
const CS_HOW = ["1名", "2-5名", "6-10名", "11名以上", "不明"];
const CS_PREFS = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"];
async function kcCaseShareOpen(id) {
  const x = (Array.isArray(rows) ? rows : []).find((v) => String(v.id) === String(id)) || {};
  // 共通の窓（caseshare.js）があれば、そちらを使う（アポ一覧・SF から自動で埋める）（2026-11-08）
  if (window.kbCaseShare) {
    const ex0 = x["追加"] || {}; const g = (...k) => { for (const kk of k) { const v = x[kk] || ex0[kk]; if (v) return String(v); } return ""; };
    window.kbCaseShare({ company: g("会社名"), url: g("URL", "HP", "ホームページ", "企業URL", "Webサイト"), person: [g("担当者"), g("ふりがな") ? `（${g("ふりがな")}）` : ""].join(""), phone: g("電話番号"), email: g("メール"), address: g("住所", "所在地", "本社所在地"), date: (x["直近商談"] && x["直近商談"].day) || "" });
    return;
  }
  const ex = (x && x["追加"]) || {};
  const pick = (...keys) => { for (const k of keys) { const v = (x && x[k]) || ex[k]; if (v) return String(v); } return ""; };
  const addr = pick("住所", "所在地", "本社所在地");
  const pref = CS_PREFS.find((p) => addr.includes(p)) || "";
  let url = pick("URL", "HP", "ホームページ", "企業URL", "Webサイト"); if (url && !/^https?:\/\//.test(url)) url = "https://" + url;
  const person = [pick("担当者"), pick("ふりがな") ? `（${pick("ふりがな")}）` : ""].join("");
  let cfg = { formUrl: "", entries: {} }; try { cfg = await (await fetch("/api/case-share/config")).json(); } catch {}
  document.querySelectorAll(".kcs-bg").forEach((n) => n.remove());
  const bg = document.createElement("div"); bg.className = "kcs-bg";
  const radio = (name, list, val) => list.map((v) => `<label class="kcs-opt"><input type="radio" name="${name}" value="${esc(v)}" ${v === val ? "checked" : ""}>${esc(v)}</label>`).join("");
  bg.innerHTML = `<div class="kcs"><div class="kcs-h"><b>🤝 案件共有</b><small>社内の案件共有_申請フォームに入れる内容です。確かめて「フォームを開く」</small><button type="button" class="kc-btn" data-x style="margin-left:auto">閉じる</button></div>
    <div class="kcs-b">
      ${[["company", "クライアント企業名（事業所名）", pick("会社名")], ["url", "企業URL（HP）", url || "https://example.com/"], ["person", "先方担当者名", person], ["phone", "先方の電話番号", pick("電話番号")], ["email", "先方のメールアドレス", pick("メール")], ["job", "募集職種", ""], ["place", "募集勤務地", pref], ["to", "共有先となる営業担当の指定有無", ""], ["date", "商談予定日時", ""], ["price", "希望採用/稼働単価", ""]]
        .map(([k, l, v]) => `<label class="kcs-f"><span>${esc(l)}</span><div><input class="kc-input" data-k="${k}" value="${esc(v)}"><button type="button" class="kc-btn kcs-cp" data-cp="${k}">コピー</button></div></label>`).join("")}
      <div class="kcs-g"><span>想定分野（複数可）</span><div>${CS_FIELDS.map((v) => `<label class="kcs-opt"><input type="checkbox" name="field" value="${esc(v)}">${esc(v)}</label>`).join("")}</div></div>
      <div class="kcs-g"><span>共有元企業の属性</span><div>${radio("attr", CS_ATTR, "新規")}</div></div>
      <div class="kcs-g"><span>事務局対応</span><div>${radio("desk", CS_DESK, CS_DESK[2])}</div></div>
      <div class="kcs-g"><span>希望採用/稼働時期</span><div>${radio("when", CS_WHEN, "不明")}</div></div>
      <div class="kcs-g"><span>希望採用/稼働人数</span><div>${radio("how", CS_HOW, "不明")}</div></div>
    </div>
    <div class="kcs-foot"><span class="note" data-st>${Object.keys(cfg.entries || {}).length ? "「フォームを開く」で、上の内容が入った状態で開きます。最後にフォームで確かめて送信してください。" : "フォームに自動で入れる設定がまだなので、各欄の「コピー」でフォームに貼ってください。"}</span><button type="button" class="kc-btn primary" data-open>フォームを開く ↗</button></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  const val = (k) => (bg.querySelector(`[data-k="${k}"]`) || {}).value || "";
  bg.querySelectorAll("[data-cp]").forEach((b) => b.addEventListener("click", async () => { const v = val(b.dataset.cp); try { await navigator.clipboard.writeText(v); } catch { const t = document.createElement("textarea"); t.value = v; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); } b.textContent = "✓"; setTimeout(() => (b.textContent = "コピー"), 1200); }));
  bg.querySelector("[data-open]").addEventListener("click", () => {
    const en = cfg.entries || {}; const base = cfg.formUrl || "https://docs.google.com/forms/d/e/1FAIpQLScangZkXBazmLi1Amc7RM-xPtsyhKLdhn3rWO8P225_9QeLYw/viewform";
    if (!Object.keys(en).length) { window.open(base, "_blank", "noopener"); return; }
    const q = new URLSearchParams(); q.set("usp", "pp_url");
    for (const k of ["company", "url", "person", "phone", "email", "job", "place", "to", "date", "price"]) if (en[k] && val(k)) q.append(en[k], val(k));
    if (en.field) bg.querySelectorAll('input[name="field"]:checked').forEach((c) => q.append(en.field, c.value));
    for (const k of ["attr", "desk", "when", "how"]) { const c = bg.querySelector(`input[name="${k}"]:checked`); if (en[k] && c) q.append(en[k], c.value); }
    window.open(`${base}?${q.toString()}`, "_blank", "noopener");
  });
}

// ===== 全リスト：同じ名前のリスト（例：「新規_11月」をメンバーごとに分けたもの）を1枚のカードにまとめる（2026-11-08 田中さん）=====
// リスト名のまとまり：「DOC＿フロッグリスト-栗林環菜」のように、最後に「-人の名前」が付いたものは、付いていない名前と同じまとまりにする（2026-11-08 田中さん）
function nmNameKey(n) {
  let s = String(n || "").normalize("NFKC").replace(/[\s　]+/g, " ").trim();
  const m = s.match(/^(.*\S)\s*[-‐－–—]\s*([^-‐－–—]+)$/);
  if (m) {
    const tail = m[2].replace(/[\s　]/g, "");
    const names = new Set((_nmMembers || []).map((x) => String(x.name || "").replace(/[\s　]/g, "")).filter(Boolean));
    // 人の名前（メンバーの名前、または漢字の名字で始まる2〜8文字の名前）なら外す
    if (names.has(tail) || /^[\p{Script=Han}々]{1,3}[\p{Script=Han}\p{Script=Hiragana}々]{1,5}$/u.test(tail)) s = m[1].trim();   // 名字（漢字）＋名前
  }
  return s;
}
function nmRenderAllGroups(body) {
  const ls = _nmLists.filter((x) => !["アーカイブ", "リサイクル"].includes(String(x.name || "").trim()));
  const groups = new Map();
  for (const x of ls) { const k = nmNameKey(x.name); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const arr = [...groups.entries()].map(([name, xs]) => ({ name, xs, zan: xs.reduce((s, x) => s + Number(x.残ステータス || 0) + Number(x.ナーチャリング || 0), 0), nur: xs.reduce((s, x) => s + Number(x.ナーチャリング || 0), 0), owners: [...new Set(xs.map((x) => String(x.owner || "").toLowerCase()).filter(Boolean))] }))
    .sort((a, b) => b.xs.length - a.xs.length || b.zan - a.zan || a.name.localeCompare(b.name, "ja"));
  const multi = arr.filter((g) => g.xs.length > 1), single = arr.filter((g) => g.xs.length === 1);
  const card = (g) => `<button type="button" class="nm-card nm-namecard${g.xs.length > 1 ? " multi" : ""}" data-sub="${esc(g.name)}">
      <div class="nm-card-name">${esc(g.name)}</div>
      <div class="nm-card-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">${g.zan.toLocaleString()}</span></div>
      <div class="nm-card-sub">${g.xs.length > 1 ? `${g.xs.length} リスト・` : ""}ナーチャリング ${g.nur.toLocaleString()}</div>
      <div class="nm-card-who">${g.owners.length ? g.owners.slice(0, 4).map((e) => esc(nmMemberName(e))).join("・") + (g.owners.length > 4 ? ` ほか${g.owners.length - 4}人` : "") : "未割り当て"}</div></button>`;
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="nmBackAll">← 戻る</button><div class="nm-detail-title">全リスト<span class="nm-detail-n">${ls.length} リスト・名前ごとに ${arr.length} まとまり</span></div>
      <button type="button" class="kc-btn" id="nmAllFlat" style="margin-left:auto">ばらして全部見る</button></div>
    ${multi.length ? `<div class="nm-sec"><div class="nm-sec-h">同じ名前のリスト（メンバーに分けたもの）</div><div class="nm-grid">${multi.map(card).join("")}</div></div>` : ""}
    ${single.length ? `<div class="nm-sec"><div class="nm-sec-h">ほかのリスト</div><div class="nm-grid">${single.map(card).join("")}</div></div>` : ""}`;
  $("nmBackAll").addEventListener("click", () => { _nmChosen = new Set(); _nmSel = null; nmRenderCards(); });
  $("nmAllFlat").addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "owner", key: "__all__", sub: "__flat__", name: "全リスト（ばらして全部）" }; nmRenderDetail(); });
  body.querySelectorAll("[data-sub]").forEach((b) => b.addEventListener("click", () => { _nmChosen = new Set(); _nmSel = { type: "owner", key: "__all__", sub: b.dataset.sub, name: b.dataset.sub }; nmRenderDetail(); }));
}

// ===== リストのカードを別のカードに重ねると、そのリストへ割り振る（2026-11-08 田中さん）=====
//   リスト管理の詳しい画面（メンバー・全リスト・グループ）で、カードをつかんで別のカードに落とす → ジャッジを残すか移すか選んで移す
(function nmDragMerge() {
  let dragId = "";
  document.addEventListener("dragstart", (e) => {
    const c = e.target.closest && e.target.closest("#nmBody .nm-lcard[data-id]"); if (!c || c.classList.contains("nm-todaycard")) return;
    dragId = c.dataset.id; c.classList.add("nm-drag"); try { e.dataTransfer.setData("text/plain", dragId); e.dataTransfer.effectAllowed = "move"; } catch {}
  });
  document.addEventListener("dragend", () => { dragId = ""; document.querySelectorAll(".nm-drag,.nm-drop,.nm-ins-l,.nm-ins-r").forEach((x) => x.classList.remove("nm-drag", "nm-drop", "nm-ins-l", "nm-ins-r")); });
  // カードの左右の端（それぞれ28%）に落とすと「並べかえ」、まん中に落とすと「割り振り」（2026-11-08 田中さん「順序を持って動かせるように」）
  const zoneOf = (c, e) => { const r = c.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width; return x < 0.28 ? "before" : x > 0.72 ? "after" : "merge"; };
  document.addEventListener("dragover", (e) => {
    const c = e.target.closest && e.target.closest("#nmBody .nm-lcard[data-id]"); if (!c || !dragId || c.dataset.id === dragId) return;
    e.preventDefault(); const z = zoneOf(c, e);
    document.querySelectorAll(".nm-drop,.nm-ins-l,.nm-ins-r").forEach((x) => x.classList.remove("nm-drop", "nm-ins-l", "nm-ins-r"));
    c.classList.add(z === "merge" ? "nm-drop" : z === "before" ? "nm-ins-l" : "nm-ins-r");
  });
  document.addEventListener("dragleave", (e) => { const c = e.target.closest && e.target.closest(".nm-lcard"); if (c && !c.contains(e.relatedTarget)) c.classList.remove("nm-drop"); });
  document.addEventListener("drop", (e) => {
    const c = e.target.closest && e.target.closest("#nmBody .nm-lcard[data-id]"); if (!c || !dragId || c.dataset.id === dragId) return;
    e.preventDefault(); const z = zoneOf(c, e); const from = dragId, to = c.dataset.id; dragId = "";
    document.querySelectorAll(".nm-drop,.nm-ins-l,.nm-ins-r,.nm-drag").forEach((x) => x.classList.remove("nm-drop", "nm-ins-l", "nm-ins-r", "nm-drag"));
    if (z === "merge") nmMergeAsk(from, to); else nmReorder(from, to, z);
  });
  // カードを動かせるように（描き直しのたびに付け直す）
  new MutationObserver(() => document.querySelectorAll("#nmBody .nm-lcard[data-id]:not([draggable])").forEach((c) => { if (!c.classList.contains("nm-todaycard")) { c.setAttribute("draggable", "true"); /* 説明の吹き出しは出さない（「…」のメニューと重なるため）（2026-11-09） */ } }))
    .observe(document.body, { childList: true, subtree: true });
})();
function nmMergeAsk(fromId, toId) {
  const all = [...(_nmLists || []), ...(_nmHiddenLists || [])];
  const a = all.find((x) => String(x.id) === String(fromId)), b = all.find((x) => String(x.id) === String(toId));
  if (!a || !b) return;
  const nur = Number(a.ナーチャリング || 0), zan = Number(a.残ステータス || 0), total = Number(a.全件 || a.total || 0);
  document.querySelectorAll(".nm-mg-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "nm-mg-bg";
  bg.innerHTML = `<div class="nm-mg"><b>リストを割り振る</b>
    <div class="nm-mg-flow"><div class="f"><small>元のリスト</small><span>${esc(a.name)}</span><em>${esc(nmMemberName(a.owner) || "未割り当て")}</em></div><span class="ar">→</span><div class="f to"><small>割り振り先</small><span>${esc(b.name)}</span><em>${esc(nmMemberName(b.owner) || "未割り当て")}</em></div></div>
    <div class="nm-mg-opt"><span>ジャッジ（ナーチャリング）${nur ? ` ${nur}件` : ""}は</span>
      <label><input type="radio" name="kj" value="keep" checked> 元のリストに残す（今の担当がフォローを続ける）</label>
      <label><input type="radio" name="kj" value="move"> 一緒に移す</label></div>
    <div class="note">移したリードは、割り振り先のリストの持ち主のものになります${total ? `（元のリストは全 ${total.toLocaleString()}件・残 ${zan.toLocaleString()}件）` : ""}。元のリストが空になったら、非表示にします。</div>
    <div class="nm-mg-foot"><button type="button" class="kc-btn" data-x>やめる</button><button type="button" class="kc-btn primary" data-go>割り振る</button></div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("[data-x]").addEventListener("click", close);
  bg.querySelector("[data-go]").addEventListener("click", async () => {
    const keep = bg.querySelector('input[name="kj"]:checked').value === "keep"; const go = bg.querySelector("[data-go]"); go.disabled = true; go.textContent = "割り振っています…";
    try {
      const r = await fetch(`/api/calls/lists/${encodeURIComponent(fromId)}/merge-into`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: Number(toId), keepJudge: keep }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "割り振れませんでした");
      close(); if (typeof toast === "function") toast(`「${a.name}」から ${Number(d.moved || 0).toLocaleString()}件を「${b.name}」へ割り振りました${d.hidden ? "（元のリストは空になったので非表示に）" : ""}`); else alert(`${d.moved}件を割り振りました`);
      await nmLoad(); if (_nmSel) nmRenderDetail();
    } catch (e) { alert(e.message); go.disabled = false; go.textContent = "割り振る"; }
  });
}

// 並べかえ：今の画面のカードの並びの中で、動かしたカードを落とした位置へ。全部の順を保存する
async function nmReorder(fromId, toId, where) {
  const ids = [...document.querySelectorAll("#nmBody .nm-lcard[data-id]")].filter((c) => !c.classList.contains("nm-todaycard")).map((c) => c.dataset.id);
  const rest = ids.filter((x) => x !== fromId); const at = rest.indexOf(toId); if (at < 0) return;
  rest.splice(where === "before" ? at : at + 1, 0, fromId);
  // 画面のほうはすぐ並べかえる（保存はうしろで）
  rest.forEach((id, i) => { for (const arr of [_nmLists || [], _nmHiddenLists || []]) { const x = arr.find((v) => String(v.id) === String(id)); if (x) x.順 = i + 1; } });
  if (_nmSel) nmRenderDetail();
  try { const r = await fetch("/api/calls/lists/order", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: rest.map(Number) }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error || ""); }
  catch (e) { alert("並びを保存できませんでした：" + e.message); }
}

// ===================== グループ：配る前のリード（束）と、メンバーのリストのカード（2026-11-08 田中さん）=====================
let _gdFilters = { size: "all", lastDays: 30, stages: ["new", "absent"] }, _gdPer = 200, _gdPick = new Set();
function nmIsMemberList(x) { const n = String(x.name || "").normalize("NFKC").replace(/[\s　]+/g, " ").trim(); return !!String(x.owner || "").trim() && nmNameKey(x.name) !== n; }
function nmRenderGroupDist(body) {
  const gid = _nmSel.key, gname = _nmSel.name;
  const ls = _nmLists.filter((x) => String(x.group_id) === String(gid));
  const poolLs = ls.filter((x) => !nmIsMemberList(x)), memLs = ls.filter(nmIsMemberList);
  const byM = new Map();
  for (const x of memLs) { const e = String(x.owner).toLowerCase(); if (!byM.has(e)) byM.set(e, []); byM.get(e).push(x); }
  const team = (e) => (typeof nmTeamOf === "function" ? nmTeamOf(e) : "");
  for (const m of (_nmMembers || [])) { const e = String(m.email || "").toLowerCase(); if (e && ["inside", "sales"].includes(team(e)) && !byM.has(e)) byM.set(e, []); }
  const sum = (arr, k) => arr.reduce((s, x) => s + Number(x[k] || 0), 0);
  const members = [...byM.entries()].map(([e, arr]) => ({ e, arr, zan: sum(arr, "残ステータス"), all: sum(arr, "全部"), jud: sum(arr, "ナーチャリング"), team: team(e) }))
    .sort((a, b) => (b.all > 0) - (a.all > 0) || (a.team === "inside" ? 0 : 1) - (b.team === "inside" ? 0 : 1) || b.all - a.all || nmMemberName(a.e).localeCompare(nmMemberName(b.e), "ja"));
  const pill = (k, v, label) => { const on = k === "stages" ? _gdFilters.stages.includes(v) : String(_gdFilters[k]) === String(v); return `<button type="button" class="gd-pill${on ? " on" : ""}" data-f="${k}" data-v="${esc(String(v))}">${esc(label)}</button>`; };
  body.innerHTML = `<div class="nm-detail-head"><button type="button" class="nm-back" id="gdBack">← 戻る</button><div class="nm-detail-title">${esc(gname)}<span class="nm-detail-n">全 ${sum(ls, "全部").toLocaleString()} 件・メンバー ${members.filter((m) => m.all > 0).length} 人に配り中</span></div><button type="button" class="kc-btn" id="gdFlat" style="margin-left:auto">リストの一覧で見る</button></div>
    <div class="gd-pool" id="gdPool">
      <div><div class="gd-lb">配る前のリード（人の名前が付いていないリスト）</div>
        <div class="gd-big"><b>${sum(poolLs, "全部").toLocaleString()}</b><span>件 ／ 残 ${sum(poolLs, "残ステータス").toLocaleString()}</span></div>
        <div class="gd-src">${poolLs.length ? `<button type="button" class="gd-open all" data-open-all>全部の中身を見る（${sum(poolLs, "全部").toLocaleString()}件）</button>` : ""}${poolLs.map((x) => `<button type="button" class="gd-open" data-open-id="${esc(String(x.id))}" data-open-name="${esc(x.name)}" data-open-owner="${esc(x.owner || "")}" title="押すと中身を見て編集できます">${esc(x.name)} ${Number(x.全部 || 0).toLocaleString()}</button>`).join("") || '<span class="none">配る前のリストがありません</span>'}</div>
        <div class="gd-grab" draggable="true" id="gdGrab">✋ この束をつかんでメンバーに落とす</div></div>
      <div class="gd-f">
        <div class="r"><small>規模</small>${pill("size", "all", "すべて")}${pill("size", "lt50", "〜49")}${pill("size", "100_500", "100〜500")}${pill("size", "gt500", "501〜")}</div>
        <div class="r"><small>最後にかけて</small>${pill("lastDays", 0, "なし")}${pill("lastDays", 30, "30日以上")}${pill("lastDays", 7, "7日以上")}</div>
        <div class="r"><small>ステージ</small>${pill("stages", "new", "はじめて")}${pill("stages", "absent", "担当者不在")}${pill("stages", "reception", "受付NG")}</div>
        <div class="act"><span class="gd-lb">条件に合う <b id="gdCnt">…</b> 件を</span><input type="number" min="1" step="10" id="gdPer" value="${_gdPer}"><span class="gd-lb">件ずつ</span><button type="button" class="kc-btn primary" id="gdGo">選んだメンバーに配る</button></div>
      </div>
    </div>
    <div class="nm-sec-h" style="margin-top:14px">メンバー（配った先：${esc(gname)} - 名前）</div>
    <div class="gd-grid">${members.map((m) => { const pct = m.all ? Math.round(m.zan / m.all * 100) : 0; return `<div class="gd-m${m.all ? "" : " zero"}" data-em="${esc(m.e)}" draggable="${m.all ? "true" : "false"}">
        <div class="t"><input type="checkbox" data-pick="${esc(m.e)}" ${_gdPick.has(m.e) ? "checked" : ""}><b>${esc(nmMemberName(m.e))}</b><small>${m.team === "sales" ? "セールス" : m.team === "inside" ? "インサイド" : ""}</small></div>
        <div class="z"><b>${m.zan.toLocaleString()}</b><span>${m.all ? `残 ／ 全 ${m.all.toLocaleString()}` : "まだ配っていません"}</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="row"><span class="tag">ジャッジ ${m.jud}</span>${m.arr.length ? nmRatePill(nmSumRates(m.arr), "このメンバーのこのグループのリストでかけた分のアポ率") : ""}${m.arr.length > 1 ? `<span class="tag">${m.arr.length} リスト</span>` : ""}${m.arr.length ? `<button type="button" class="gd-open mini" data-open-mem="${esc(m.e)}">中身</button>` : ""}</div></div>`; }).join("")}</div>
    <div class="gd-foot">メンバーのカードを上の束に落とすと、そのメンバーのリードを元のリストに戻せます（ジャッジは残すか選べます）。</div>`;
  const poolIds = poolLs.map((x) => Number(x.id));
  const recount = async () => { const el = $("gdCnt"); if (!el) return; el.textContent = "…"; try { const r = await fetch(`/api/calls/groups/${encodeURIComponent(gid)}/pool-count`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ poolIds, filters: _gdFilters }) }); const d = await r.json(); el.textContent = Number(d.n || 0).toLocaleString(); } catch { el.textContent = "?"; } };
  recount();
  $("gdBack").addEventListener("click", () => { _nmChosen = new Set(); if (_nmSel && _nmSel.backOwner) { _nmSel = { type: "owner", key: _nmSel.backOwner, name: nmMemberName(_nmSel.backOwner) }; nmRenderDetail(); return; } if (_nmSel && _nmSel.folder) { _nmSel = { type: "folder", key: _nmSel.folder, name: _nmSel.folder }; nmRenderDetail(); return; } _nmSel = null; nmRenderCards(); });
  $("gdFlat").addEventListener("click", () => { _nmSel = { ..._nmSel, flat: true }; nmRenderDetail(); });
  // 中身を見て編集する（リストの編集の画面。いくつかのリストはまとめて1つの表に）（2026-11-09 田中さん）
  const openLists = (arr, title) => { if (!arr.length) return; if (arr.length === 1) return openListFromSource(arr[0].id, arr[0].name, arr[0].owner || ""); openListsCombined(arr, title); };
  body.querySelectorAll("[data-open-id]").forEach((b) => b.addEventListener("click", () => openListFromSource(b.dataset.openId, b.dataset.openName, b.dataset.openOwner)));
  const oa = body.querySelector("[data-open-all]"); if (oa) oa.addEventListener("click", () => openLists(poolLs, `${gname}（配る前のリード）`));
  body.querySelectorAll("[data-open-mem]").forEach((b) => b.addEventListener("click", (ev) => { ev.stopPropagation(); const m = members.find((x) => x.e === b.dataset.openMem); if (m) openLists(m.arr, `${gname} - ${nmMemberName(m.e)}`); }));
  body.querySelectorAll(".gd-pill").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.f, v = b.dataset.v;
    if (k === "stages") { const s = new Set(_gdFilters.stages); s.has(v) ? s.delete(v) : s.add(v); _gdFilters.stages = [...s]; } else _gdFilters[k] = k === "lastDays" ? Number(v) : v;
    nmRenderGroupDist(body);
  }));
  $("gdPer").addEventListener("input", (e) => { _gdPer = Math.max(1, parseInt(e.target.value, 10) || 0); });
  body.querySelectorAll("[data-pick]").forEach((c) => c.addEventListener("change", () => { c.checked ? _gdPick.add(c.dataset.pick) : _gdPick.delete(c.dataset.pick); }));
  const give = async (emails, per) => {
    if (!emails.length) { alert("配るメンバーを選んでください（カードの左上のチェック）"); return; }
    if (!poolIds.length) { alert("配る前のリストがありません"); return; }
    if (!confirm(`${emails.map((e) => nmMemberName(e)).join("・")} に、${per}件ずつ配ります。よろしいですか？`)) return;
    try {
      const r = await fetch(`/api/calls/groups/${encodeURIComponent(gid)}/distribute`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupName: gname, poolIds, members: emails, per, filters: _gdFilters }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || "配れませんでした");
      if (typeof toast === "function") toast(`配りました：${(d.results || []).map((x) => `${nmMemberName(x.email)} ${x.moved}件`).join("・")}`);
      _gdPick = new Set(); await nmLoad(); nmRenderDetail();
    } catch (e) { alert(e.message); }
  };
  $("gdGo").addEventListener("click", () => give([..._gdPick], _gdPer));
  // ドラッグ：束 → メンバー（そのメンバーに配る）／メンバー → 束（元に戻す）
  let drag = null;
  $("gdGrab").addEventListener("dragstart", (e) => { drag = { kind: "pool" }; try { e.dataTransfer.setData("text/plain", "pool"); } catch {} });
  body.querySelectorAll('.gd-m[draggable="true"]').forEach((c) => c.addEventListener("dragstart", (e) => { drag = { kind: "member", em: c.dataset.em }; try { e.dataTransfer.setData("text/plain", c.dataset.em); } catch {} }));
  body.addEventListener("dragend", () => { drag = null; body.querySelectorAll(".hot").forEach((x) => x.classList.remove("hot")); });
  body.querySelectorAll(".gd-m").forEach((c) => {
    c.addEventListener("dragover", (e) => { if (drag && drag.kind === "pool") { e.preventDefault(); c.classList.add("hot"); } });
    c.addEventListener("dragleave", () => c.classList.remove("hot"));
    c.addEventListener("drop", (e) => { if (!drag || drag.kind !== "pool") return; e.preventDefault(); c.classList.remove("hot"); const n = parseInt(prompt(`${nmMemberName(c.dataset.em)} に何件配りますか？`, String(_gdPer)) || "", 10); if (n > 0) give([c.dataset.em], n); });
  });
  const pz = $("gdPool");
  pz.addEventListener("dragover", (e) => { if (drag && drag.kind === "member") { e.preventDefault(); pz.classList.add("hot"); } });
  pz.addEventListener("dragleave", () => pz.classList.remove("hot"));
  pz.addEventListener("drop", async (e) => {
    if (!drag || drag.kind !== "member") return; e.preventDefault(); pz.classList.remove("hot");
    const m = members.find((x) => x.e === drag.em); if (!m || !m.arr.length) return;
    const dst = poolLs.slice().sort((a, b) => Number(b.全部 || 0) - Number(a.全部 || 0))[0];
    if (!dst) { alert("戻す先の元のリストがありません"); return; }
    const keep = confirm(`${nmMemberName(m.e)} のリード（${m.all}件）を「${dst.name}」に戻します。\nジャッジは今の担当に残しますか？\n\nOK＝ジャッジは残す／キャンセル＝ジャッジも一緒に戻す`);
    try {
      let moved = 0; for (const x of m.arr) { const r = await fetch(`/api/calls/lists/${encodeURIComponent(x.id)}/merge-into`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: Number(dst.id), keepJudge: keep }) }); const d = await r.json(); if (!r.ok) throw new Error(d.error || ""); moved += Number(d.moved || 0); }
      if (typeof toast === "function") toast(`${nmMemberName(m.e)} から ${moved}件を「${dst.name}」に戻しました`);
      await nmLoad(); nmRenderDetail();
    } catch (er) { alert("戻せませんでした：" + er.message); }
  });
}

// いくつかのリストを、1つの編集の表にまとめて開く（openListFromSource の複数版）（2026-11-09）
function openListsCombined(arr, title) {
  if (!_edInit) orgLoadLists();
  _edVirtMember = ""; _edClMode = "";
  _edChosen.clear(); for (const x of arr) _edChosen.set(String(x.id), { name: x.name, owner: x.owner || "" });
  const shared = $("edShared"), slot = $("nmHostSlot");
  if (shared && slot) slot.appendChild(shared);
  _nmHostMode = "edit";
  const pane = $("hubPane"); if (pane) pane.hidden = true;
  nmHostShow(title || `${arr.length} リスト`);
  orgLoadEdit(arr.map((x) => String(x.id)));
  if ($("edTableHead")) $("edTableHead").hidden = true;
}

// メンバーのリストの画面：決まったリストの枠（新卒・フロッグ・MO失注・MOユーザー・MO解約・LINE・過去失注）。まだ持っていないものは点線の空のカード（2026-11-09 田中さん）
const NM_SLOTS = ["新卒リスト", "フロッグリスト", "MO失注リスト", "MOユーザーリスト", "MO解約リスト", "LINEリスト", "過去失注リスト"];   // 「その他リスト」は作らない（2026-11-28）
function nmSlotGroups(slot) {
  const t = _nmTree || []; const norm = (x) => String(x || "").normalize("NFKC").replace(/[\s　]/g, "");
  if (slot === "過去失注リスト") { const f = t.find((x) => x.name === "過去リスト"); return f && f.children ? f.children.filter((c) => c.id) : []; }
  for (const f of t) { const hit = (f.children || []).find((c) => norm(c.name) === norm(slot)); if (hit && hit.id) return [hit]; if (!f.children && norm(f.name) === norm(slot) && f.id) return [{ id: f.id, name: f.name }]; }
  return [];
}
let _nmSlotsEnsured = false;
async function nmEnsureSlots() {
  if (_nmSlotsEnsured) return; _nmSlotsEnsured = true;
  const team = (e) => (typeof nmTeamOf === "function" ? nmTeamOf(e) : "");
  const members = (_nmMembers || []).map((m) => String(m.email || "").toLowerCase()).filter((e) => e && ["inside", "sales"].includes(team(e)));
  if (!members.length) return;
  try { const r = await fetch("/api/calls/member-slots/ensure", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ members }) }); const d = await r.json(); if (d.made) { await nmLoad(); if (_nmSel) nmRenderDetail(); else nmRenderCards(); } } catch {}
}
function nmSlotCards() {
  nmEnsureSlots();
  return "";   // 枠は本物のリストとして作るので、空の枠のカードは出さない（2026-11-09）
  if (!_nmSel || _nmSel.type !== "owner" || ["__other__", "__all__", "__every__"].includes(_nmSel.key) || String(_nmSel.key).startsWith("__kind__:")) return "";
  if (!_nmTree) { nmLoadTree().then(() => { if (_nmSel && _nmSel.type === "owner") nmRenderDetail(); }); return ""; }
  const me = String(_nmSel.key || "").toLowerCase();
  const mine = _nmLists.filter((x) => String(x.owner || "").toLowerCase() === me);
  return NM_SLOTS.map((slot) => {
    const gs = nmSlotGroups(slot); const ids = gs.map((g) => String(g.id));
    if (mine.some((x) => ids.includes(String(x.group_id)))) return "";   // もう持っている（いつものリストのカードで出ている）
    return `<div class="nm-lcard nm-slotcard"><div class="nm-lcard-name"><span class="nm-lname-t">${esc(slot)}</span></div>
      <div class="nm-lcard-zan"><span class="nm-zan-lb">残</span><span class="nm-zan-n">0</span></div>
      <div class="nm-lcard-sub">まだリストがありません</div>
      ${gs.length ? `<div class="nm-lcard-ops"><button type="button" class="btn ghost nm-slot-go" data-gid="${esc(String(gs[0].id))}" data-gname="${esc(gs[0].name)}" style="padding:4px 12px">${esc(_nmSel.name)}さんに配る</button></div>` : ""}</div>`;
  }).join("");
}
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest(".nm-slot-go"); if (!b) return;
  const em = String((_nmSel && _nmSel.key) || "").toLowerCase();
  if (em) _gdPick = new Set([em]);
  _nmChosen = new Set(); _nmSel = { type: "group", key: b.dataset.gid, name: b.dataset.gname, backOwner: em };
  nmRenderDetail();
});

// ===== Zoom Phone のライセンスが無い人も、kincall からかけられるように（2026-11-09 田中さん）=====
//   自分のアカウントに Zoom Phone（番号）が無いときは、電話番号を押すと、空いている共有の Zoom アカウントを借りて、そのアカウントでかける。
//   借りたあとの通話・録音は、借りていた時間の分だけ自分の記録になる（Zoom アカウントの貸し出しと同じ仕組み）
let _zpLicensed = null;
(async () => { try { const d = await (await fetch("/api/zoom-phone/check")).json(); if (d && d.設定済み) { const me = d.自分 || {}; _zpLicensed = !!(me.Zoom利用者 && me.電話番号); } } catch {} })();
document.addEventListener("click", async (e) => {
  const a = e.target.closest && e.target.closest('a[href^="zoomphonecall:"]'); if (!a) return;
  if (_zpLicensed !== false) return;   // ライセンスがある（または分からない）ときは、いつもどおり
  e.preventDefault(); e.stopPropagation();
  const href = a.getAttribute("href");
  try {
    const z = await (await fetch("/api/zoom-share")).json();
    if (z.mine) {   // もう借りている：そのままかける（Zoom アプリが借りたアカウントでサインインしていれば発信できる）
      const it = (z.items || []).find((x) => x.account === z.mine);
      if (it && !it.confirmed && !confirm(`借りている ${z.mine} に、まだ Zoom アプリでサインインしていないかもしれません。\nこのままかけますか？（キャンセルで Zoomアカウントの窓を開きます）`)) { kcZoomShareOpen(); return; }
      location.href = href; return;
    }
    const free = (z.items || []).find((x) => !x.holder && x.hasPass);
    if (!free) { alert("あなたの Zoom アカウントには Zoom Phone のライセンスが無く、借りられる共有の Zoom アカウントも、いまは全部使われています。\n空いたら、もう一度押してください（Zoomアカウントの窓で、空きを確かめられます）。"); return; }
    if (!confirm(`あなたの Zoom アカウントには Zoom Phone のライセンスが無いため、共有の Zoom アカウント（${free.account}）を借りてかけます。\n\n借りたら、Zoom アプリでそのアカウントにサインインしてから、もう一度電話番号を押してください（窓の「⚡ 自動でサインイン」が使えます）。\nこの通話の記録は、あなたの記録になります。`)) return;
    const r = await fetch("/api/zoom-share/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: free.account }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error || "借りられませんでした");
    kcZoomShareOpen();
  } catch (er) { alert(er.message); }
}, true);

// 先方担当は苗字だけ（「山田 太郎様」→「山田」）（2026-11-10 田中さん）
function kcSurnameOnly(v) { return String(v || "").replace(/\s*様$/, "").trim().split(/[\s　]+/)[0] || ""; }

// 選ぶ欄を「打って探せる」形にする（2026-11-16 田中さん「この辺検索できるようにしたい」：移す先のリストが多くて探しにくい）
//   元の <select> は隠して値の置き場にそのまま使う（ほかの処理は sel.value を読むので変えなくてよい）。
//   打った言葉を含む選択肢だけを出し、選ぶと select の値を変えて change を送る
function kcSearchSelect(sel, { placeholder = "探す…", onOpen = null } = {}) {
  if (!sel || sel.dataset.kcSearch) return; sel.dataset.kcSearch = "1";
  const box = document.createElement("div"); box.className = "kc-ss";
  const inp = document.createElement("input"); inp.type = "text"; inp.className = "kc-ss-in"; inp.placeholder = placeholder; inp.title = sel.title || ""; inp.autocomplete = "off";
  const pop = document.createElement("div"); pop.className = "kc-ss-pop"; pop.hidden = true;
  sel.parentNode.insertBefore(box, sel); box.appendChild(inp); box.appendChild(pop); box.appendChild(sel); sel.hidden = true;
  const textOf = () => (sel.value && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent : "");
  const syncText = () => { if (document.activeElement !== inp) inp.value = textOf(); };
  let hi = -1;
  const draw = () => {
    const q = inp.value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const opts = [...sel.options].filter((o) => o.value && (!q || o.textContent.normalize("NFKC").toLowerCase().replace(/\s+/g, "").includes(q)));
    hi = opts.length ? Math.max(0, Math.min(hi, opts.length - 1)) : -1;
    pop.innerHTML = opts.length ? opts.slice(0, 200).map((o, i) => `<div class="kc-ss-it${i === hi ? " on" : ""}${o.value === sel.value ? " cur" : ""}" data-v="${esc(o.value)}">${esc(o.textContent)}</div>`).join("") : `<div class="kc-ss-none">${sel.options.length <= 1 ? "読み込んでいます…" : "当てはまるものがありません"}</div>`;
  };
  const choose = (v) => { sel.value = v; sel.dispatchEvent(new Event("change", { bubbles: true })); inp.value = textOf(); pop.hidden = true; inp.blur(); };
  const open = async () => { pop.hidden = false; inp.select(); hi = 0; draw(); if (onOpen) { try { await onOpen(); } catch {} draw(); } };
  inp.addEventListener("focus", open);
  inp.addEventListener("input", (e) => { if (e.isComposing) return; hi = 0; pop.hidden = false; draw(); });
  inp.addEventListener("compositionend", () => { hi = 0; pop.hidden = false; draw(); });
  inp.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 日本語の変換中は矢印・Enter を横取りしない（2026-12-09）
    const its = [...pop.querySelectorAll(".kc-ss-it")];
    if (e.key === "ArrowDown") { hi = Math.min(hi + 1, its.length - 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { hi = Math.max(hi - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === "Enter") { if (its[hi]) choose(its[hi].dataset.v); e.preventDefault(); }
    else if (e.key === "Escape") { pop.hidden = true; inp.value = textOf(); inp.blur(); }
  });
  pop.addEventListener("mousedown", (e) => { const it = e.target.closest(".kc-ss-it"); if (it) { e.preventDefault(); choose(it.dataset.v); } });
  inp.addEventListener("blur", () => setTimeout(() => { pop.hidden = true; inp.value = textOf(); }, 120));
  sel.addEventListener("change", syncText);
  new MutationObserver(syncText).observe(sel, { childList: true });
  syncText();
}

