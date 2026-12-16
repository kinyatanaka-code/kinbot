// 空間エディタ（2026-12-16 田中さん「ホットスポットでいちいち HTML コードを入れなきゃいけないし、全然感覚的に修正できない。
//   空間のプレビューからコンテンツを追加したり移動させたり編集できるようにしたい」）。
// 1回目：空間を、お客様が見るのと同じ表示（A-Frame 1.5.0・空は y を -90 度・カメラは真ん中）で開き、
//   ホットスポットをつかんで動かす・大きさを変える。保存は管理者だけ・WordPress の鍵が入ってから（server/spaceedit.js）。
// 動かすときは「カメラ（真ん中）を中心に回す」ので、ホットスポットはこちらを向いたまま、同じ距離のところを動く。
const AFRAME_SRC = "https://aframe.io/releases/1.5.0/aframe.min.js";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const TYPE_JA = { panel: "パネル", modal: "モーダル", video: "動画", glb: "3D", move: "移動" };

const st = { sites: [], canSave: false, site: "", data: null, scene: null, sel: null, wraps: new Map(), dirty: new Map() };
// dirty: hotspotId → { q: THREE.Quaternion（回した分）, s: 大きさの倍率 }

async function api(url, opts) {
  const r = await fetch(url, opts); const d = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = `/login.html?next=${encodeURIComponent(encodeURIComponent("/spaceedit.html"))}`; throw new Error("ログインしてください"); }
  if (!r.ok) throw new Error(d.error || `エラー（${r.status}）`);
  return d;
}
const say = (m) => { $("seSt").textContent = m || ""; };
const proxied = (v) => String(v || "").replace(/https:\/\/[a-z0-9-]+\.aticoti\.com\/[^\s"')]+/gi, (u) => `/api/space/img?u=${encodeURIComponent(u)}`);

let _af = null;
function loadAframe() {
  if (window.AFRAME) return Promise.resolve();
  if (!_af) _af = new Promise((ok, ng) => { const s = document.createElement("script"); s.src = AFRAME_SRC; s.onload = ok; s.onerror = () => { _af = null; ng(new Error("3D 表示の部品（A-Frame）を読めませんでした")); }; document.head.appendChild(s); });
  return _af;
}

// ── 会社と場面を選ぶ
async function init() {
  try {
    const d = await api("/api/space/sites");
    st.sites = d.items || []; st.canSave = !!d.canSave;
    $("seSite").innerHTML = `<option value="">会社（空間）を選ぶ…（${st.sites.length}社）</option>` + st.sites.map((x) => `<option value="${esc(x.site)}">${esc(x.name)}</option>`).join("");
    const q = new URLSearchParams(location.search).get("site"); if (q && st.sites.some((x) => x.site === q)) { $("seSite").value = q; openSite(q); }
    if (!st.canSave) $("seSave").title = "保存は管理者だけ・WordPress の鍵（アプリケーションパスワード）が入ってからできます";
  } catch (e) { $("seMsg").textContent = `会社の一覧を読めませんでした：${e.message}`; }
}
async function openSite(site, fresh) {
  if (st.dirty.size && !confirm("保存していない変更があります。捨てて、ほかの空間を開きますか？")) { $("seSite").value = st.site; return; }
  st.site = site; st.dirty.clear(); st.sel = null; updSave();
  if (!site) return;
  $("seMsg").hidden = false; $("seMsg").textContent = "空間を読み込んでいます…"; say("");
  try {
    st.data = await loadSpace(site);
    const sc = [...st.data.scenes].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, "ja"));
    $("seScene").disabled = false; $("seReload").disabled = false;
    $("seScene").innerHTML = sc.map((s) => `<option value="${esc(s.sceneId)}">${esc(s.title)}（${hotsOf(s.sceneId).length}）</option>`).join("");
    if (!sc.length) { $("seMsg").textContent = "この空間には場面が見つかりませんでした"; return; }
    await openScene(sc[0].sceneId);
  } catch (e) { $("seMsg").textContent = e.message; }
}
// 空間の中身は、このブラウザから WordPress の公開の窓口を直接読む（2026-12-16）。
//   kinbot のサーバーから読むと、空間のサーバーに 403 で断られたため。公開の中身なので、ログインは要らない
async function wpAll(site, path) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await fetch(`${site}/wp-json${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, { credentials: "omit" });
    if (!r.ok) throw new Error(`空間を読めませんでした（WordPress が ${r.status} を返しました）`);
    const j = await r.json(); out.push(...(Array.isArray(j) ? j : []));
    if (page >= Number(r.headers.get("x-wp-totalpages") || 1)) break;
  }
  return out;
}
async function loadSpace(site) {
  const [pages, hots] = await Promise.all([wpAll(site, "/wp/v2/pages?_fields=id,slug,title,acf,menu_order"), wpAll(site, "/wp/v2/hotspot?_fields=id,title,content,acf,modified")]);
  const txt = (v) => String(v || "").replace(/<[^>]+>/g, "").replace(/&#8211;/g, "–").replace(/&amp;/g, "&");
  const scenes = pages.filter((p) => p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360).map((p) => ({
    id: p.id, slug: p.slug, title: txt(p.title?.rendered || p.slug), sceneId: p.acf["scene-id"] || p.slug,
    image: typeof p.acf.image360 === "string" ? p.acf.image360 : (p.acf.image360?.url || ""), rotate: Number(p.acf["default-rotate"] || 0), order: p.menu_order || 0 }));
  const hotspots = hots.map((h) => ({ id: h.id, title: txt(h.title?.rendered), html: String(h.content?.rendered || ""), acf: h.acf || {}, modified: h.modified }));
  return { site, scenes, hotspots };
}
const hotsOf = (sceneId) => (st.data?.hotspots || []).filter((h) => String(h.acf?.["put-scene-id"] || "") === String(sceneId));

// ── 場面を描く
async function openScene(sceneId) {
  st.scene = st.data.scenes.find((s) => s.sceneId === sceneId); st.sel = null; st.wraps.clear();
  $("seScene").value = sceneId;
  try { await loadAframe(); } catch (e) { $("seMsg").textContent = e.message; return; }
  const view = $("seView");
  view.querySelector("a-scene")?.remove();
  const scn = document.createElement("a-scene");
  scn.setAttribute("embedded", ""); scn.setAttribute("vr-mode-ui", "enabled: false"); scn.setAttribute("loading-screen", "enabled: false"); scn.setAttribute("renderer", "colorManagement: true");
  scn.innerHTML = `<a-entity id="seRig"><a-camera id="seCam" position="0 0 0" look-controls="reverseMouseDrag: true" wasd-controls="enabled: false"></a-camera></a-entity>
    <a-sky src="${esc(proxied(st.scene.image))}" rotation="0 -90 0"></a-sky><a-entity id="seGroup"></a-entity>`;
  view.appendChild(scn);
  renderList(); renderDet();   // 右の一覧は、3D の表示を待たずに出す
  // 3D の表示（WebGL）が使えないパソコンでは、いつまでも読み込みが終わらないので、8秒で知らせる
  const loaded = await Promise.race([new Promise((ok) => (scn.hasLoaded ? ok(true) : scn.addEventListener("loaded", () => ok(true), { once: true }))), new Promise((ok) => setTimeout(() => ok(false), 8000))]);
  if (!loaded) { $("seMsg").hidden = false; $("seMsg").textContent = "このパソコンのブラウザでは 3D の表示（WebGL）が使えないようです。Chrome の設定で「ハードウェア アクセラレーション」をオンにして、開き直してください"; return; }
  // 最初に向く方向（場面の default-rotate）
  const cam = $("seCam"); if (st.scene.rotate) { const lc = cam.components["look-controls"]; if (lc) lc.yawObject.rotation.y = THREE.MathUtils.degToRad(st.scene.rotate); }
  const group = $("seGroup");
  for (const h of hotsOf(sceneId)) {
    const tpl = document.createElement("template"); tpl.innerHTML = h.html;
    const tops = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && !(el.parentElement && /^A-/.test(el.parentElement.tagName)));
    if (!tops.length) continue;
    const w = document.createElement("a-entity"); w.dataset.hid = h.id;
    for (const el of tops) {
      const n = document.importNode(el, true);
      for (const e of [n, ...n.querySelectorAll("*")]) {
        for (const at of [...e.attributes]) { if (/^on/i.test(at.name)) e.removeAttribute(at.name); else if (/aticoti\.com/i.test(at.value)) e.setAttribute(at.name, proxied(at.value)); }
        e.classList.add("se-hit");
        if ($("seHidden").checked) e.setAttribute("visible", "true");
      }
      w.appendChild(n);
    }
    group.appendChild(w); st.wraps.set(h.id, w);
    const dq = st.dirty.get(h.id); if (dq) w.addEventListener("loaded", () => applyDirty(h.id), { once: true });
  }
  $("seMsg").hidden = true; $("seHint").hidden = false;
  renderList(); renderDet();
}

// ── つかんで動かす（カメラの真ん中を中心に回す）
const ray = () => new THREE.Raycaster();
function dirFromEvent(ev) {
  const scn = document.querySelector("#seView a-scene"); const cv = scn.canvas; const r = cv.getBoundingClientRect();
  const p = ev.touches ? ev.touches[0] : ev;
  const v = new THREE.Vector2(((p.clientX - r.left) / r.width) * 2 - 1, -((p.clientY - r.top) / r.height) * 2 + 1);
  const rc = ray(); rc.setFromCamera(v, scn.camera); return rc;
}
function hitWrap(ev) {
  const rc = dirFromEvent(ev);
  const objs = []; for (const w of st.wraps.values()) if (w.object3D.visible) objs.push(w.object3D);
  const hit = rc.intersectObjects(objs, true).find((h) => h.object.visible !== false);
  if (!hit) return null;
  let o = hit.object; while (o && !(o.el && o.el.dataset && o.el.dataset.hid)) o = o.parent;
  return o ? { id: Number(o.el.dataset.hid), dir: rc.ray.direction.clone() } : null;
}
function yawPitch(d) { return { yaw: Math.atan2(d.x, d.z), pitch: Math.asin(Math.max(-1, Math.min(1, d.y))) }; }
function rotBetween(d0, d1) {
  // 横（ヨー）に回してから、その場所で縦（ピッチ）に回す。最短の回し方だとホットスポットが傾くため
  const a = yawPitch(d0), b = yawPitch(d1);
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), b.yaw - a.yaw);
  const h = d0.clone().applyQuaternion(qy); const axis = new THREE.Vector3().crossVectors(h, new THREE.Vector3(0, 1, 0)).normalize();
  const qp = axis.lengthSq() > 1e-6 ? new THREE.Quaternion().setFromAxisAngle(axis, -(b.pitch - a.pitch)) : new THREE.Quaternion();
  return qp.multiply(qy);
}
let drag = null;
function onDown(ev) {
  if (!st.scene || (ev.button && ev.button !== 0)) return;
  const h = hitWrap(ev); if (!h) return;
  ev.stopPropagation(); ev.preventDefault();
  select(h.id);
  const w = st.wraps.get(h.id); const cur = st.dirty.get(h.id) || { q: new THREE.Quaternion(), s: 1 };
  drag = { id: h.id, d0: h.dir, q0: cur.q.clone(), s: cur.s, w };
  const lc = $("seCam").components["look-controls"]; if (lc) lc.pause();
}
function onMove(ev) {
  if (!drag) return;
  ev.preventDefault();
  const d1 = dirFromEvent(ev).ray.direction.clone();
  const q = rotBetween(drag.d0, d1).multiply(drag.q0);
  st.dirty.set(drag.id, { q, s: drag.s }); applyDirty(drag.id);
}
function onUp() {
  if (!drag) return;
  const lc = $("seCam").components["look-controls"]; if (lc) lc.play();
  drag = null; renderList(); renderDet(); updSave();
}
function applyDirty(id) {
  const w = st.wraps.get(id); const d = st.dirty.get(id); if (!w) return;
  w.object3D.quaternion.copy(d ? d.q : new THREE.Quaternion());
  // 大きさは、真ん中からの距離を変えずに、それぞれの部品の大きさだけ変える（元の大きさを覚えておいて、それに倍率をかける）
  for (const c of w.children) { const o = c.object3D; if (!o.userData.s0) o.userData.s0 = o.scale.clone(); o.scale.copy(o.userData.s0).multiplyScalar(d ? d.s : 1); }
}

// 保存する数字：部品ごとに、回した分と大きさをかけた「位置・向き・大きさ」
function editsFor(id) {
  const w = st.wraps.get(id); const d = st.dirty.get(id); if (!w || !d) return [];
  const h = st.data.hotspots.find((x) => x.id === id);
  const tpl = document.createElement("template"); tpl.innerHTML = h.html;
  const all = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName));
  const edits = [];
  const f = (v, n) => Number(v.toFixed(n)).toString();
  const tops = all.filter((x) => !(x.parentElement && /^A-/.test(x.parentElement.tagName)));
  [...w.children].forEach((el, k) => {
    const idx = all.indexOf(tops[k]); if (idx < 0) return;
    const o = el.object3D;
    const p = new THREE.Vector3().copy(o.position).applyQuaternion(d.q);
    const qq = d.q.clone().multiply(o.quaternion);
    const e = new THREE.Euler().setFromQuaternion(qq, "YXZ");
    const sc = (o.userData.s0 || o.scale).clone().multiplyScalar(d.s);
    edits.push({ idx, position: `${f(p.x, 5)} ${f(p.y, 5)} ${f(p.z, 5)}`, rotation: `${f(THREE.MathUtils.radToDeg(e.x), 2)} ${f(THREE.MathUtils.radToDeg(e.y), 2)} ${f(THREE.MathUtils.radToDeg(e.z), 2)}`, ...(d.s !== 1 ? { scale: `${f(sc.x, 4)} ${f(sc.y, 4)} ${f(sc.z, 4)}` } : {}) });
  });
  return edits;
}

// ── 右の一覧と中身
function select(id) { st.sel = id; renderList(); renderDet(); }
function renderList() {
  const hs = st.scene ? hotsOf(st.scene.sceneId) : [];
  $("seListH").textContent = `ホットスポット（${hs.length}）`;
  $("seList").innerHTML = hs.length ? hs.map((h) => `<button type="button" class="se-item${st.sel === h.id ? " on" : ""}" data-hid="${h.id}"><span class="se-type">${esc(TYPE_JA[h.acf?.type] || h.acf?.type || "-")}</span><span class="t">${esc(h.title || h.acf?.["hotspot-id"] || h.id)}</span>${st.dirty.has(h.id) ? '<span class="se-dirty" title="動かした（まだ保存していない）"></span>' : ""}</button>`).join("") : '<div class="se-empty">この場面にはホットスポットがありません</div>';
}
function renderDet() {
  const h = st.sel && st.data?.hotspots.find((x) => x.id === st.sel);
  if (!h) { $("seDet").innerHTML = '<div class="se-empty">ホットスポットを押すか、空間の中でつかむと、中身と位置が出ます</div>'; return; }
  const a = h.acf || {}; const d = st.dirty.get(h.id);
  const ed = d ? editsFor(h.id) : [];
  const move = a["move-secne-id"] ? (st.data.scenes.find((s) => s.sceneId === a["move-secne-id"])?.title || a["move-secne-id"]) : "";
  $("seDet").innerHTML = `<div><div class="k">名前</div><b>${esc(h.title)}</b></div>
    <div class="row"><span class="se-type">${esc(TYPE_JA[a.type] || a.type || "-")}</span>${a["hotspot-id"] ? `<span class="k">ID ${esc(a["hotspot-id"])}</span>` : ""}</div>
    ${a["panel-img"] ? `<div><div class="k">画像</div><img src="${esc(proxied(a["panel-img"]))}" alt="" /></div>` : ""}
    ${a["btn-text"] ? `<div><div class="k">ボタンの文字</div>${esc(a["btn-text"])}</div>` : ""}
    ${move ? `<div><div class="k">移動先の場面</div>${esc(move)}</div>` : ""}
    ${a.click_link ? `<div><div class="k">押したときのリンク</div><span class="se-num">${esc(a.click_link)}</span></div>` : ""}
    <div><div class="k">大きさ</div><div class="row"><button class="se-btn ghost" data-sc="0.9" type="button">小さく</button><button class="se-btn ghost" data-sc="1.1" type="button">大きく</button>${d ? '<button class="se-btn ghost" data-undo type="button">動かす前に戻す</button>' : ""}</div></div>
    ${d ? `<div><div class="k">保存される位置（部品ごと）</div>${ed.map((e) => `<div class="se-num">位置 ${esc(e.position)}<br>向き ${esc(e.rotation)}${e.scale ? `<br>大きさ ${esc(e.scale)}` : ""}</div>`).join("")}</div>` : '<div class="k">空間の中でつかんで動かせます</div>'}
    <div><div class="k">前の形（保存の前に控えたもの）</div><div id="seBk" class="se-empty">読み込み中…</div></div>`;
  loadBackups(h.id);
}
async function loadBackups(id) {
  try {
    const d = await api(`/api/space/hotspot/${id}/backups?site=${encodeURIComponent(st.site)}`);
    const box = $("seBk"); if (!box || st.sel !== id) return;
    box.className = ""; box.innerHTML = (d.items || []).length ? d.items.map((b) => `<div class="row" style="justify-content:space-between"><span class="k">${esc(new Date(b.created_at).toLocaleString("ja-JP"))}・${esc(b.by_user || "")}</span>${st.canSave ? `<button class="se-btn ghost" data-restore="${b.id}" type="button">この形に戻す</button>` : ""}</div>`).join("") : '<div class="se-empty">まだありません（保存すると、その前の形が残ります）</div>';
  } catch { const box = $("seBk"); if (box) box.textContent = "読めませんでした"; }
}

function updSave() {
  const n = st.dirty.size; const b = $("seSave");
  b.textContent = n ? `保存（${n}件）` : "保存"; b.disabled = !n || !st.canSave;
  if (n && !st.canSave) say("保存は管理者だけ・WordPress の鍵が入ってからできます（いまは動かして確かめるだけ）");
}
async function saveAll() {
  if (!st.dirty.size) return;
  if (!confirm(`${st.dirty.size}件のホットスポットの位置を、お客様の空間に保存しますか？\n保存の前の形は kinbot に残るので、あとで戻せます。`)) return;
  $("seSave").disabled = true; let ok = 0;
  for (const id of [...st.dirty.keys()]) {
    try { say(`保存しています…（${ok + 1}/${st.dirty.size}）`); await api(`/api/space/hotspot/${id}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, edits: editsFor(id) }) }); ok++; }
    catch (e) { say(`保存できませんでした：${e.message}`); updSave(); return; }
  }
  say(`${ok}件を保存しました。お客様の空間にも出ています`);
  st.dirty.clear(); await openSite(st.site, true);
}

document.addEventListener("click", async (e) => {
  const it = e.target.closest("[data-hid].se-item"); if (it) { select(Number(it.dataset.hid)); return; }
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.sc && st.sel) { const cur = st.dirty.get(st.sel) || { q: new THREE.Quaternion(), s: 1 }; st.dirty.set(st.sel, { q: cur.q, s: Math.max(0.2, Math.min(5, cur.s * Number(b.dataset.sc))) }); applyDirty(st.sel); renderList(); renderDet(); updSave(); }
  if (b.hasAttribute("data-undo") && st.sel) { st.dirty.delete(st.sel); applyDirty(st.sel); renderList(); renderDet(); updSave(); }
  if (b.dataset.restore) {
    if (!confirm("この形に戻しますか？（いまの形も控えてから戻します）")) return;
    try { await api(`/api/space/backups/${b.dataset.restore}/restore`, { method: "POST" }); say("戻しました"); await openSite(st.site, true); } catch (err) { say(`戻せませんでした：${err.message}`); }
  }
});
$("seSite").addEventListener("change", () => openSite($("seSite").value));
$("seScene").addEventListener("change", () => openScene($("seScene").value));
$("seHidden").addEventListener("change", () => st.scene && openScene(st.scene.sceneId));
$("seReload").addEventListener("click", () => openSite(st.site, true));
$("seSave").addEventListener("click", saveAll);
const view = $("seView");
view.addEventListener("mousedown", onDown, true); view.addEventListener("touchstart", onDown, { capture: true, passive: false });
window.addEventListener("mousemove", onMove); window.addEventListener("touchmove", onMove, { passive: false });
window.addEventListener("mouseup", onUp); window.addEventListener("touchend", onUp);
window.addEventListener("beforeunload", (e) => { if (st.dirty.size) { e.preventDefault(); e.returnValue = ""; } });
init();
