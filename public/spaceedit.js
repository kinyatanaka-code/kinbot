// 空間エディタ（2026-12-16 田中さん「ホットスポットでいちいち HTML コードを入れなきゃいけないし、全然感覚的に修正できない。
//   空間のプレビューからコンテンツを追加したり移動させたり編集できるようにしたい」）。
// 1回目：空間を、お客様が見るのと同じ表示（A-Frame 1.5.0・空は y を -90 度・カメラは真ん中）で開き、
//   ホットスポットをつかんで動かす・大きさを変える。保存は国内の中継の準備ができてから（server/spaceedit.js）。
// 動かすときは「カメラ（真ん中）を中心に回す」ので、ホットスポットはこちらを向いたまま、同じ距離のところを動く。
// A-Frame は kinbot に置いたものを使う（2026-12-17）。外のサイトから読むと、Safari が失敗の中身を「Script error.」としか見せず原因が分からないため。読み込みも速くなる
const AFRAME_SRC = "/vendor/aframe-1.5.0.min.js";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const TYPE_JA = { panel: "画像", modal: "モーダル", video: "動画", glb: "3D", move: "移動", link: "リンク" };   // 「パネル」は「画像」と呼ぶ（2026-12-20 田中さん「パネルではなく、画像で」）

const st = { sites: [], canSave: false, site: "", data: null, scene: null, sel: null, multi: new Set(), groups: [], imgOver: new Map(), wraps: new Map(), dirty: new Map(), fields: new Map() };
// multi: いっしょに選んでいるホットスポット（グループ・Shift で選んだもの）／groups: この空間のグループ（kinbot 側）／imgOver: メディアから替えた画像（保存前の見た目）
// fields: hotspotId → { title?, acf: {…}, img?: File（替える画像）, imgUrl?: 画面で見せる仮の画像 }（中身の書きかえ・まだ保存していない）
// dirty: hotspotId → { q: THREE.Quaternion（回した分）, s: 大きさの倍率 }

async function api(url, opts) {
  const r = await fetch(url, opts); const d = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = `/login.html?next=${encodeURIComponent(encodeURIComponent("/spaceedit.html"))}`; throw new Error("ログインしてください"); }
  if (!r.ok) throw new Error(d.error || `エラー（${r.status}）`);
  return d;
}
// 重ねて出す窓（確かめる・メディアを選ぶ・窓の中身・お知らせ）を置く場所。全画面のときは全画面の中に置かないと見えない
const ovRoot = () => document.fullscreenElement || document.webkitFullscreenElement || document.body;
const say = (m) => { $("seSt").textContent = m || ""; if (m && /保存|できませんでした|断られ|消し|非表示|表示に戻し|戻しました|やり直し|足し|置き/.test(m) && !/しています…|ています…/.test(m) && typeof seToast === "function") seToast(m, /できませんでした|断られ/.test(m)); };
// 画面の上に少しだけ出すお知らせ（すぐ消える）
function seToast(m, bad) {
  let el = document.getElementById("seToast"); if (!el) { el = document.createElement("div"); el.id = "seToast"; ovRoot().appendChild(el); } else if (el.parentElement !== ovRoot()) ovRoot().appendChild(el);
  el.textContent = m; el.className = bad ? "bad on" : "on"; clearTimeout(el._t); el._t = setTimeout(() => { el.className = bad ? "bad" : ""; }, 2200);
}
const proxied = (v) => String(v || "").replace(/https:\/\/[a-z0-9-]+\.aticoti\.com\/[^\s"')]+/gi, (u) => `/api/space/img?u=${encodeURIComponent(u)}`);

let _af = null;
// 3D の描画（WebGL）がうまく作れないパソコンがある（田中さんの Mac の Safari・2026-12-17）。
//   作れたように見えても中身が壊れていて（すぐ「失われた」状態になり、精度の問い合わせに null が返る）、A-Frame が立ち上がらなかった。
//   そこで、本物の画面に作る前に、使い捨ての画面で「ちゃんと使えるか」を試し、だめなら作り方を変える（ふつうのモード → なめらか無し → 省電力）。
//   WebGL2 がどれもだめなら null を返し、three.js に古い WebGL（1）で作り直してもらう。うまくいった作り方は window.__seGl に残す
(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  const healthy = (type, a) => {
    try {
      const t = document.createElement("canvas"); const g = orig.call(t, type, a);
      const ok = !!(g && !(g.isContextLost && g.isContextLost()) && g.getShaderPrecisionFormat(g.VERTEX_SHADER, g.HIGH_FLOAT));
      if (g) { const x = g.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); }
      return ok;
    } catch { return false; }
  };
  // このパソコンで WebGL がちゃんと使えるか（使えなければ「軽い表示」にする）
  window.__seGlUsable = () => {
    if (window.__seGlUsable.v !== undefined) return window.__seGlUsable.v;
    const base = { alpha: true, antialias: true, powerPreference: "high-performance" };
    const tries = [base, { ...base, powerPreference: "default" }, { ...base, powerPreference: "default", antialias: false }, { ...base, powerPreference: "low-power", antialias: false }];
    window.__seGlUsable.v = ["webgl2", "webgl"].some((t) => tries.some((a) => healthy(t, a)));
    return window.__seGlUsable.v;
  };
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (!/webgl/i.test(String(type)) || !attrs || typeof attrs !== "object" || !attrs.powerPreference) return orig.call(this, type, attrs);
    for (const [name, a] of [["そのまま", attrs], ["ふつう", { ...attrs, powerPreference: "default" }], ["なめらか無し", { ...attrs, powerPreference: "default", antialias: false }], ["省電力", { ...attrs, powerPreference: "low-power", antialias: false }]]) {
      if (!healthy(type, a)) continue;
      const c = orig.call(this, type, a); if (c && !(c.isContextLost && c.isContextLost())) { window.__seGl = `${type}:${name}`; return c; }
    }
    window.__seGl = (window.__seGl ? window.__seGl + "→" : "") + `${type}:使えない`;
    return null;
  };
})();
window.__seErr = []; window.addEventListener("error", (e) => { const st0 = e.error && e.error.stack ? String(e.error.stack).split("\n").slice(0, 2).join(" ← ") : ""; window.__seErr.push(`エラー:${String(e.message || (e.target && e.target.src) || "").slice(0, 160)}${st0 ? "（" + st0.slice(0, 200) + "）" : ""}`); }, true);
window.addEventListener("unhandledrejection", (e) => { window.__seErr.push(`エラー:${String((e.reason && e.reason.message) || e.reason || "").slice(0, 120)}`); });
// 3D の動き（animation-mixer）を、エディタでもお客様の空間と同じに再生する（2026-12-17 田中さん「エディターでは正面なのに本番では横向き」）。
//   動きの入ったロボットは、動きの中で体の向きが変わる。エディタで止まった形のまま向きを合わせると、本番では横を向いてしまうため。
//   空間で使っている aframe-extras の animation-mixer と同じく、入っている動きを全部くり返す（設定の細かいところは使わない）
function seRegisterMixer() {
  if (!window.AFRAME || AFRAME.components["animation-mixer"]) return;
  AFRAME.registerComponent("animation-mixer", {
    schema: { clip: { default: "*" } },
    init() { this.mixer = null; this.onLoaded = () => this.start(); this.el.addEventListener("model-loaded", this.onLoaded); if (this.el.getObject3D("mesh")) this.start(); },
    start() { const m = this.el.getObject3D("mesh"); if (!m || !m.animations || !m.animations.length) return; this.mixer = new THREE.AnimationMixer(m); for (const c of m.animations) if (this.data.clip === "*" || c.name === this.data.clip) this.mixer.clipAction(c).play(); this.mixer.update(0); },
    tick(t, dt) { if (this.mixer && dt) this.mixer.update(Math.min(dt, 100) / 1000); },
    remove() { this.el.removeEventListener("model-loaded", this.onLoaded); if (this.mixer) this.mixer.stopAllAction(); },
  });
}
function loadAframe() {
  if (window.AFRAME) { seRegisterMixer(); return Promise.resolve(); }
  if (!_af) _af = new Promise((ok, ng) => { const s = document.createElement("script"); s.src = AFRAME_SRC; s.onload = () => { seRegisterMixer(); ok(); }; s.onerror = () => { _af = null; ng(new Error("3D 表示の部品（A-Frame）を読めませんでした")); }; document.head.appendChild(s); });
  return _af;
}

// ── 会社と場面を選ぶ
async function init() {
  try {
    const d = await api("/api/space/sites");
    st.sites = d.items || []; st.canSave = !!d.canSave;
    $("seSite").innerHTML = `<option value="">会社（空間）を選ぶ…（${st.sites.length}社）</option>` + st.sites.map((x) => `<option value="${esc(x.site)}">${esc(x.name)}</option>`).join("");
    $("seSiteQ").placeholder = `会社（空間）を探す…（${st.sites.length}社）`;
    // ページを読み直しても、見ていた会社と場面をそのまま出す（2026-12-17 田中さん）。アドレスの ?site= を先に、なければこのブラウザで最後に見たもの
    let q = new URLSearchParams(location.search).get("site");
    if (!q) { try { q = (JSON.parse(localStorage.getItem("seLastPlace") || "null") || {}).site || ""; } catch {} }
    if (q && st.sites.some((x) => x.site === q)) { $("seSite").value = q; syncPick(); openSite(q); }
    if (!st.canSave) $("seSave").title = "保存は国内の中継の準備ができてからできます";
  } catch (e) { $("seMsg").textContent = `会社の一覧を読めませんでした：${e.message}`; }
}
// シーンの並び：本番の空間と同じく「並び順（menu_order）→ 作った順（ページの番号）」（2026-12-20 田中さん「エディタが本番とシーンの順番が違うから本番に合わせたい」）。
//   前は並び順が同じとき名前の順にしていて、敬仁会では「入口・外観・エントランス…」が「4人部屋」から始まっていた
const sceneCmp = (a, b) => (a.order - b.order) || ((a.id || 0) - (b.id || 0));
async function openSite(site, fresh, opt = {}) {
  // keep：同じ空間を読み直すだけで、まだ保存していない直しは残す（保存のあと、保存中に直したものを消さないため）
  const keep = !!opt.keep && site === st.site;
  if (!keep && (st.dirty.size || st.fields.size) && !await seAsk("保存していない変更があります。捨てて、ほかの空間を開きますか？")) { $("seSite").value = st.site; syncPick(); return; }
  st.site = site; if (!keep) { st.dirty.clear(); st.fields.clear(); } st.sel = null; updSave();
  if (!site) return;
  $("seMsg").hidden = false; $("seMsg").textContent = "空間を読み込んでいます…"; say("");
  try {
    prepScene();
    st.data = await loadSpace(site); st.assets = {}; st.multi.clear(); if (!keep) st.imgOver.clear();
    st.drafts = []; api(`/api/space/drafts?site=${encodeURIComponent(site)}`).then((d) => { if (st.site === site) { st.drafts = d.items || []; try { renderMenu(); } catch {} } }).catch(() => {});
    loadAssets(site); loadGroups(site);
    const sc = [...st.data.scenes].sort(sceneCmp);
    $("seScene").disabled = false; $("seCopyScenes").disabled = false; st.last = null; showLast();
    $("seScene").innerHTML = sc.map((s) => `<option value="${esc(s.sceneId)}">${s.hidden ? "［非表示］" : ""}${esc(s.title)}（${hotsOf(s.sceneId).length}）</option>`).join("");
    if (!sc.length) { $("seMsg").textContent = "この空間には場面が見つかりませんでした"; return; }
    const want = placeScene(site);
    await openScene(sc.some((x) => x.sceneId === want) ? want : sc[0].sceneId);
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
  const [pages, hots] = await Promise.all([wpAll(site, "/wp/v2/pages?_fields=id,slug,link,title,acf,menu_order"), wpAll(site, "/wp/v2/hotspot?_fields=id,title,content,acf,modified")]);
  const txt = (v) => String(v || "").replace(/<[^>]+>/g, "").replace(/&#8211;/g, "–").replace(/&amp;/g, "&");
  const scenes = pages.filter((p) => p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360).map((p) => ({
    id: p.id, slug: p.slug, link: p.link || "", title: txt(p.title?.rendered || p.slug), sceneId: p.acf["scene-id"] || p.slug,
    image: typeof p.acf.image360 === "string" ? p.acf.image360 : (p.acf.image360?.url || ""), rotate: Number(p.acf["default-rotate"] || 0), order: p.menu_order || 0 }));
  const hotspots = hots.map((h) => ({ id: h.id, title: txt(h.title?.rendered), html: String(h.content?.rendered || ""), acf: h.acf || {}, modified: h.modified }));
  return { site, scenes, hotspots };
}
const hotsOf = (sceneId) => (st.data?.hotspots || []).filter((h) => String(h.acf?.["put-scene-id"] || "") === String(sceneId));

// ── 空間のページにまとめて置いてある画像（<a-assets>）の名前を、本物のアドレスに引く（2026-12-17 田中さん「ボタンとかが白いままだ」）
//   ホットスポットの中身は src="#button_icon" のように名前だけなので、引けないと白い板のままになる
async function loadAssets(site) {
  try {
    const first = [...(st.data?.scenes || [])].sort(sceneCmp)[0];
    const d = await api(`/api/space/assets?site=${encodeURIComponent(site)}${first && first.link ? `&url=${encodeURIComponent(first.link)}` : ""}`);
    if (st.site !== site) return;
    st.assets = d.items || {};
    if (st.scene && Object.keys(st.assets).length) openScene(st.scene.sceneId, { keepView: true });   // 白かった画像を描き直す（直した位置はそのまま残る）
  } catch {}
}
function assetRef(v, h) {
  const m = String(v || "").trim().match(/^#([\w\-:.]+)$/); if (!m) return v;
  // 「…_src」の画像は、お客様の空間と同じく「そのホットスポット自身の画像」を出す。
  //   中身に書いてある名前は、複製したときの元のまま（5つのボタンが全部「#img-button-1-asuwa-entrance_src」など）のことが多く、
  //   空間のページはホットスポットの ID（hotspot-id）＋「_src」の画像（＝「画像」欄）に差しかえて出しているため（2026-12-17 田中さん「ボタンの中身が違う」）
  let u = "";
  if (/_src$/.test(m[1]) && h && st.imgOver.has(h.id)) return proxied(st.imgOver.get(h.id));   // メディアから替えた画像（まだ保存していない）
  if (/_src$/.test(m[1]) && h) {
    const own = h.acf?.["hotspot-id"] ? st.assets?.[`${h.acf["hotspot-id"]}_src`] : "";
    // 「画像」欄（いまの値）を先に見る。空間のページの素材の一覧は 30分とっておくので、替えた直後は古い画像のままのことがある（2026-12-17 田中さん「入替して保存はできたけど、なんか元に戻った」）
    const pi = h.acf?.["panel-img"]; u = (typeof pi === "string" ? pi : (pi && pi.url) || "") || own;
  }
  if (!u) u = st.assets?.[m[1]] || "";
  // 3D の「ent-model-ファイル名」：足したばかりで空間のページの素材の一覧にまだ無いときは、そのホットスポットの 3D ファイルを直接使う
  //   （2026-12-17 田中さん「やっぱりロボットは表示されない」：＋で足した stop-robot が、エディタの素材の一覧に無くて出なかった）
  if (!u && /^ent-model-/.test(m[1]) && h) { const g = h.acf?.["file-glb"]; u = typeof g === "string" ? g : (g && g.url) || ""; }
  return u ? proxied(u) : v;
}
function fixAttr(name, v, h) {
  const n = String(name).toLowerCase(); let x = String(v ?? "");
  if (n === "src" || n === "gltf-model" || n === "obj-model") x = assetRef(x, h);
  else if (/^(material|sound|geometry)$/.test(n)) x = x.replace(/(src\s*:\s*)(#[\w\-:.]+)/gi, (a, p, r) => p + assetRef(r, h));
  // url(…) で包んだアドレス（ほかの空間から足したロボットなど）は、中のアドレスだけを中継にかける
  //   （2026-12-17 田中さん「ロボット映らない」：包みごと中継のアドレスにしていて、読み込めていなかった）
  const w = x.trim().match(/^url\((['"]?)(.+?)\1\)$/i); if (w) return /aticoti\.com/i.test(w[2]) ? `url(${proxied(w[2])})` : x;
  return /aticoti\.com/i.test(x) ? proxied(x) : x;
}

// ── 見ている会社と場面を覚える（アドレスの ?site=&scene= と、このブラウザ）。読み直しても同じところから始める（2026-12-17 田中さん）
function placeScene(site) {
  const u = new URLSearchParams(location.search);
  if (u.get("site") === site && u.get("scene")) return u.get("scene");
  try { const v = JSON.parse(localStorage.getItem("seLastPlace") || "null"); if (v && v.site === site) return v.scene || ""; } catch {}
  return "";
}
function rememberPlace(site, scene) {
  if (!site) return;
  try { const u = new URL(location.href); u.searchParams.set("site", site); if (scene) u.searchParams.set("scene", scene); else u.searchParams.delete("scene"); history.replaceState(null, "", u.pathname + u.search); } catch {}
  try { localStorage.setItem("seLastPlace", JSON.stringify({ site, scene: scene || "" })); } catch {}
}

// ── 場面を描く
// 3D の部品（A-Frame）と 3D の画面は、ページで1つだけ作り、場面を切りかえるときは写真とホットスポットだけ入れかえる（2026-12-17 田中さん「早く読み取るようにしてほしい」）。
//   前は場面ごとに 3D の画面を作り直していて、毎回の立ち上げ待ちがあり、作り直すたびに 3D の描画の枠（WebGL）がたまって Safari で止まる原因にもなった
function glAvailable() {
  if (glAvailable.v !== undefined) return glAvailable.v;
  try { const c = document.createElement("canvas"); const g = c.getContext("webgl2") || c.getContext("webgl"); glAvailable.v = !!g; } catch { glAvailable.v = false; }
  return glAvailable.v;
}
let _scnReady = null;
function ensureScene() {
  let scn = $("seView").querySelector("a-scene");
  if (scn && _scnReady) return { scn, ready: _scnReady };
  scn = document.createElement("a-scene");
  scn.setAttribute("embedded", ""); scn.setAttribute("vr-mode-ui", "enabled: false"); scn.setAttribute("xr-mode-ui", "enabled: false"); scn.setAttribute("loading-screen", "enabled: false"); scn.setAttribute("renderer", "colorManagement: true");
  // 土台（a-scene）を先にページに入れて立ち上げてから、中の部品（カメラ・空・ホットスポットの入れ物）を入れる。
  //   Safari では、部品を入れた土台をまとめて入れると、部品が先に動き出して土台の準備（カメラ・材質の仕組み）を見つけられず、止まった（2026-12-17 田中さんの Safari）
  $("seView").appendChild(scn);
  const inner = `<a-entity id="seRig"><a-camera id="seCam" position="0 0 0" look-controls="reverseMouseDrag: true" wasd-controls="enabled: false"></a-camera></a-entity>
    <a-sky id="seSky" color="#1c2b26" rotation="0 -90 0"></a-sky><a-entity id="seGroup"></a-entity>`;
  _scnReady = new Promise((ok) => {
    let n = 0;
    const fill = () => {
      if (!(scn.systems && scn.systems.material && scn.systems.camera) && n++ < 300) return requestAnimationFrame(fill);
      scn.insertAdjacentHTML("beforeend", inner);
      if (scn.hasLoaded) ok(); else scn.addEventListener("loaded", ok, { once: true });
    };
    fill();
  });
  // 遅いときは、どこで止まっているかも小さく出す（田中さんの Safari で読み込みが終わらず、こちらでは同じことが起きないため、原因を画面から読めるようにする）
  setTimeout(() => {
    if (scn.hasLoaded) return;
    const wait = [...scn.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && el.hasLoaded === false).map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "")).slice(0, 6);
    const cv = scn.canvas; const info = [`A-Frame:${window.AFRAME ? AFRAME.version : "なし"}`, `土台:${customElements.get("a-scene") ? "登録あり" : "登録なし"}/${scn.isScene ? "動作" : "未動作"}`, `描画:${scn.renderer ? "あり" : "なし"}`, `画面:${cv ? cv.width + "x" + cv.height : "なし"}`, `待ち:${wait.join(",") || "なし"}`, `WebGL:${window.__seGl || "?"}`, ...(window.__seErr || []).slice(0, 2), ...(window.__seErr || []).slice(2).slice(-1)];
    $("seMsg").hidden = false; $("seMsg").innerHTML = `3D の画面の立ち上げが終わりません。お手数ですが、この画面を撮って送ってください<br><small style="opacity:.7">${esc(info.join(" / "))}</small>`;
  }, 8000);
  return { scn, ready: _scnReady };
}
// 会社を選んだら、空間の中身を読むのと同時に 3D の画面の用意を始める（待ち時間を重ねる）
function prepScene() { return loadAframe().then(() => { if (!/[?&]soft=1/.test(location.search) && glAvailable() && window.__seGlUsable && window.__seGlUsable()) ensureScene(); }).catch(() => {}); }
// ほかの場面の写真を、手が空いたときに先に読んでおく（ブラウザに残るので、切りかえがすぐ出る）
const _pre = new Set();
function prefetchScenes() {
  const list = [...(st.data?.scenes || [])].sort(sceneCmp).map((s) => proxied(s.image)).filter((u) => u && !_pre.has(u));
  let i = 0; const next = () => { const u = list[i++]; if (!u || !st.data) return; _pre.add(u); const im = new Image(); im.onload = im.onerror = () => setTimeout(next, 50); im.src = u; };
  next(); next();   // 2枚ずつ
}
async function openScene(sceneId, opt = {}) {
  const turn = (st.turn = (st.turn || 0) + 1);
  const keepSel = opt.keepView ? st.sel : null;
  st.scene = st.data.scenes.find((s) => s.sceneId === sceneId); st.sel = keepSel; st.wraps.clear();
  try { $("seGearBtn").disabled = !st.scene; if (!$("seGearPop").hidden) { GEAR.val = norm180(st.scene?.rotate || 0); GEAR.pval = norm180(st.scene?.pitch || 0); GEAR.prev = null; GEAR.pprev = null; GEAR.prevName = null; gearDraw(); gearHideLoad(); } } catch {}
  try { if (FL.on) { FL.sel = sceneId; flDraw(); } } catch {}
  try { if (HIST && HIST.scene !== sceneId) histReset(); } catch {}   // 場面を変えたら、戻る・進むの控えをここから始める
  rememberPlace(st.site, sceneId);
  $("seScene").value = sceneId;
  renderList(); renderDet();   // 右の一覧は、3D の表示を待たずに出す
  try { await loadAframe(); } catch (e) { $("seMsg").hidden = false; $("seMsg").textContent = e.message; return; }
  st.soft = /[?&]soft=1/.test(location.search) || !glAvailable() || !(window.__seGlUsable && window.__seGlUsable());   // ?soft=1 で軽い表示を試せる
  if (st.soft) { if (turn === st.turn) softOpen(sceneId, opt); return; }
  const { scn, ready } = ensureScene();
  if (!scn.hasLoaded) { $("seMsg").hidden = false; $("seMsg").textContent = "3D の画面を用意しています…"; await ready; }
  if (turn !== st.turn) return;   // 待っている間にほかの場面に切りかえたとき
  $("seMsg").hidden = true;
  // 写真を貼るときは、空の色を白（＝写真の色そのまま）に戻す。待っている間の暗い緑が写真に掛け合わさって、暗く見えていた（2026-12-17 田中さんの会社のパソコン）
  $("seSky").setAttribute("color", "#ffffff"); $("seSky").setAttribute("src", proxied(st.scene.image));
  // 最初に向く方向（場面の default-rotate）。場面ごとに向きを戻す
  // 向きは、この場面でまだ合わせていないときだけ最初の向きにする（画像の表が届いて描き直すときは、いま見ている向きのまま）
  const lc = opt.keepView && st.viewScene === sceneId ? null : $("seCam").components["look-controls"]; if (lc) { lc.yawObject.rotation.y = THREE.MathUtils.degToRad(st.scene.rotate || 0); lc.pitchObject.rotation.x = THREE.MathUtils.degToRad(st.scene.pitch || 0); st.viewScene = sceneId; }
  const grp0 = $("seGroup"); while (grp0.firstChild) grp0.removeChild(grp0.firstChild);
  const group = $("seGroup");
  for (const h of hotsOf(sceneId)) {
    const tpl = document.createElement("template"); tpl.innerHTML = h.html;
    const tops = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && !(el.parentElement && /^A-/.test(el.parentElement.tagName)));
    if (!tops.length) continue;
    const w = document.createElement("a-entity"); w.dataset.hid = h.id;
    for (const el of tops) {
      const n = document.importNode(el, true);
      for (const e of [n, ...n.querySelectorAll("*")]) {
        for (const at of [...e.attributes]) { if (/^on/i.test(at.name)) e.removeAttribute(at.name); else { const nv = fixAttr(at.name, at.value, h); if (nv !== at.value) e.setAttribute(at.name, nv); } }
        e.classList.add("se-hit");
        if ($("seHidden").checked) e.setAttribute("visible", "true");
      }
      w.appendChild(n);
    }
    decorate(h, [...w.children], (el) => w.appendChild(el));
    group.appendChild(w); st.wraps.set(h.id, w);
    const dq = st.dirty.get(h.id); if (dq) w.addEventListener("loaded", () => applyDirty(h.id), { once: true });
  }
  $("seMsg").hidden = true; $("seHint").hidden = false; updHint();
  renderList(); renderDet();
  setTimeout(prefetchScenes, 300);
}

// ── つかんで動かす（カメラの真ん中を中心に回す）
const ray = () => new THREE.Raycaster();
function dirFromEvent(ev) {
  const scn = document.querySelector("#seView a-scene");
  const cv = st.soft ? soft.cv : scn.canvas; const cam = st.soft ? soft.cam : scn.camera; const r = cv.getBoundingClientRect();
  if (st.soft) { cam.updateMatrixWorld(); soft.root.updateMatrixWorld(true); }
  const p = ev.touches ? ev.touches[0] : ev;
  const v = new THREE.Vector2(((p.clientX - r.left) / r.width) * 2 - 1, -((p.clientY - r.top) / r.height) * 2 + 1);
  const rc = ray(); rc.setFromCamera(v, cam); return rc;
}
function hitWrap(ev) { const a = hitAll(ev); return a.length ? a[0] : null; }
// 押したところに重なっているホットスポットを、手前から順に全部（同じものは1回だけ）
function hitAll(ev) {
  const rc = dirFromEvent(ev);
  const objs = []; for (const w of st.wraps.values()) if (w.object3D.visible) objs.push(w.object3D);
  const out = []; const seen = new Set();
  for (const hit of rc.intersectObjects(objs, true)) {
    if (hit.object.visible === false) continue;
    let o = hit.object; while (o && !(o.el && o.el.dataset && o.el.dataset.hid)) o = o.parent;
    if (!o) continue; const id = Number(o.el.dataset.hid); if (seen.has(id)) continue; seen.add(id);
    out.push({ id, dir: rc.ray.direction.clone() });
  }
  return out;
}
function yawPitch(d) { return { yaw: Math.atan2(d.x, d.z), pitch: Math.asin(Math.max(-1, Math.min(1, d.y))) }; }
function rotBetween(d0, d1) {
  // 横（ヨー）に回してから、その場所で縦（ピッチ）に回す。最短の回し方だとホットスポットが傾くため
  const a = yawPitch(d0), b = yawPitch(d1);
  const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), b.yaw - a.yaw);
  const h = d0.clone().applyQuaternion(qy); const axis = new THREE.Vector3().crossVectors(h, new THREE.Vector3(0, 1, 0)).normalize();
  // 軸（h × 上）のまわりに「＋」で回すと上へ行く。前は符号が逆で、カーソルを上げるとホットスポットが下がった（2026-12-17 田中さん「上下が逆」）
  const qp = axis.lengthSq() > 1e-6 ? new THREE.Quaternion().setFromAxisAngle(axis, b.pitch - a.pitch) : new THREE.Quaternion();
  return qp.multiply(qy);
}
let drag = null;
// いまは見るだけ（保存のボタンをしまっているので、ホットスポットはつかめないようにする。作り直すときに false にする）
const VIEW_ONLY = false;   // 左下のメニューに保存を置いたので、つかめるように戻した（2026-12-17）
function onDown(ev) {
  if (VIEW_ONLY) return;
  if (!st.scene || (ev.button && ev.button !== 0)) return;
  if (ev.target && ev.target.closest && ev.target.closest(".se-ov")) return;   // 3D の上に重ねた一覧やボタンを押したときは、つかまない
  if (gizmoDown(ev)) { ev.stopPropagation(); ev.preventDefault(); const lc = lookCtl(); if (lc) lc.pause(); return; }   // 矢印・輪をつかんだ
  const h = hitWrap(ev); if (!h) { if (!ev.shiftKey && st.multi.size) { st.multi.clear(); select(null); } return; }
  ev.stopPropagation(); ev.preventDefault();
  // Shift を押しながら押すと、選ぶものを足す・外す（グループにするときに使う）
  //   重なっているときは、まだ選んでいない一番手前のものを足す。重なりを全部選んでいたら、一番手前を外す（2026-12-17 田中さん「複数選択しづらい」）
  if (ev.shiftKey) {
    if (st.sel && !st.multi.size) st.multi.add(st.sel);
    const all = hitAll(ev); const add = all.find((x) => !st.multi.has(x.id));
    if (add) { st.multi.add(add.id); select(add.id); } else { st.multi.delete(h.id); select([...st.multi][0] || null); }
    return;
  }
  // ふつうに押したとき：いっしょに選んでいる中の1つなら、そのまま全部を動かす。グループの1つなら、グループ全部を選んで動かす
  if (!(st.multi.size > 1 && st.multi.has(h.id))) { const g = groupOf(h.id); st.multi = new Set(g ? g.ids.filter((x) => st.wraps.has(x)) : [h.id]); }
  select(h.id);
  const members = [...st.multi].filter((id) => st.wraps.has(id)).map((id) => { const cur = st.dirty.get(id) || { q: new THREE.Quaternion(), s: 1 }; return { id, q0: cur.q.clone(), s: cur.s }; });
  drag = { id: h.id, d0: h.dir, members };
  const lc = lookCtl(); if (lc) lc.pause();
}
function onMove(ev) {
  // ボタンを離したのに「つかんだまま」になっていたら離す（確かめの窓が出た・画面の外で離したなどで、離したことが届かなかったとき）
  //   （2026-12-17 田中さん「なんかクリックできなくなった」）
  if ((drag || gdrag) && ev.type === "mousemove" && ev.buttons === 0) { onUp(); return; }
  if (gdrag) { gizmoMove(ev); return; }
  if (!drag) return;
  ev.preventDefault();
  const d1 = dirFromEvent(ev).ray.direction.clone();
  const dq = rotBetween(drag.d0, d1);
  // グループは、同じだけ回す（空間の真ん中を中心に、並びをくずさずに一緒に動く）
  for (const m of drag.members) { st.dirty.set(m.id, { ...(st.dirty.get(m.id) || {}), q: dq.clone().multiply(m.q0), s: m.s }); applyDirty(m.id); }
}
function onUp() {
  if (gdrag) { gdrag = null; const lc = lookCtl(); if (lc) lc.play(); afterEdit(); renderMenu(); return; }
  if (!drag) return;
  const lc = lookCtl(); if (lc) lc.play();
  drag = null; renderList(); renderDet(); updSave(); renderMenu();
}
const lookCtl = () => { if (st.soft) return null; const c = $("seCam"); return c && c.components ? c.components["look-controls"] : null; };
function applyDirty(id) {
  const w = st.wraps.get(id); const d = st.dirty.get(id); if (!w) return;
  if (st.soft) soft.redraw();
  w.object3D.quaternion.copy(d ? d.q : new THREE.Quaternion());
  // 大きさは、真ん中からの距離を変えずに、それぞれの部品の大きさだけ変える（元の大きさを覚えておいて、それに倍率をかける）
  // 手前・奥と角度（2026-12-17）：部品ごとの「回す前の位置（cp）と向き（cq）」を持っていれば、それを使う。なければ元のまま
  [...w.children].forEach((c, k) => {   // 3D のときは部品の要素の並び、軽い表示のときはふつうの並び
    const o = c.object3D; baseOf(o);
    o.scale.copy(o.userData.s0).multiplyScalar(d ? d.s : 1);
    if (d && (d.sx || d.sy)) { o.scale.x *= d.sx || 1; o.scale.y *= d.sy || 1; }   // 横幅だけ・高さだけ（2026-12-17 田中さん「横幅のサイズも調整できるように」）
    o.position.copy(d && d.cp ? d.cp[k] : o.userData.p0); o.quaternion.copy(d && d.cq ? d.cq[k] : o.userData.q0);
  });
}
function baseOf(o) { if (!o.userData.s0) o.userData.s0 = o.scale.clone(); if (!o.userData.p0) { o.userData.p0 = o.position.clone(); o.userData.q0 = o.quaternion.clone(); } }
// 直しの入れ物（位置・角度を細かく直すときは、部品ごとの位置と向きを持つ）
// 見るだけ（直しの入れ物を作らない）。選んだものの真ん中を毎コマ出すときに使う
function dirtyPeek(id) {
  const w = st.wraps.get(id); const cur = st.dirty.get(id) || { q: new THREE.Quaternion(), s: 1 };
  if (cur.cp) return cur;
  const ch = [...w.children]; ch.forEach((c) => baseOf(c.object3D)); return { ...cur, cp: ch.map((c) => c.object3D.userData.p0.clone()), cq: ch.map((c) => c.object3D.userData.q0.clone()) };
}
function dirtyOf(id) {
  const w = st.wraps.get(id); const cur = st.dirty.get(id) || { q: new THREE.Quaternion(), s: 1 };
  if (!cur.cp) { const ch = [...w.children]; ch.forEach((c) => baseOf(c.object3D)); cur.cp = ch.map((c) => c.object3D.userData.p0.clone()); cur.cq = ch.map((c) => c.object3D.userData.q0.clone()); }
  st.dirty.set(id, cur); return cur;
}
const selIds = () => [...(st.multi.size ? st.multi : st.sel ? [st.sel] : [])].filter((id) => st.wraps.has(id));
// 選んでいるもの全体の真ん中（見えている位置）
function selCenter(ids) {
  const c = new THREE.Vector3(); let n = 0;
  for (const id of ids) { const d = dirtyPeek(id); for (const p of d.cp) { c.add(p.clone().applyQuaternion(d.q)); n++; } }
  return n ? c.multiplyScalar(1 / n) : c;
}
// 位置・角度・手前奥を少しずつ動かす（左下のメニューのボタン）。グループは、まとまりのまま動く
//   move：空間の真ん中を中心に回す（左右・上下）／tilt：選んだものの真ん中を中心に向きを変える／depth：真ん中からの距離を変える
function nudge(kind, axis, amt) {
  const ids = selIds(); if (!ids.length) return;
  const c = selCenter(ids); const dir = c.lengthSq() ? c.clone().normalize() : new THREE.Vector3(0, 0, -1);
  // 横の線は「見ている向き × 上」（前を向いて右）。これのまわりに＋で回すと上へ行く（前は逆で、上のボタンで下がった）
  const up = new THREE.Vector3(0, 1, 0); let side = new THREE.Vector3().crossVectors(dir, up); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
  if (kind === "depth") { for (const id of ids) { const d = dirtyOf(id); d.cp = d.cp.map((p) => p.clone().multiplyScalar(amt)); applyDirty(id); } }
  else {
    // 軸：左右は上下の線（y）、上下は横の線、回すは見ている向き
    const ax = axis === "yaw" ? up : axis === "pitch" ? side : dir;
    const dq = new THREE.Quaternion().setFromAxisAngle(ax, THREE.MathUtils.degToRad(amt));
    if (kind === "move") { for (const id of ids) { const d = dirtyOf(id); d.q = dq.clone().multiply(d.q); applyDirty(id); } }
    else tiltIds(ids, ax, amt, c);
  }
  afterEdit();
}
function afterEdit() { updSave(); updMenuBadge(); updMenuFoot(); renderList(); }
// 選んだものを、見えている空間の軸（axis）のまわりに deg 度回す。中心 c（見えている位置）を軸が通る
function tiltIds(ids, axis, deg, c) {
  const dq = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg));
  for (const id of ids) {
    const d = dirtyOf(id);
    const qi = d.q.clone().invert(); const dm = qi.clone().multiply(dq).multiply(d.q); const cm = c.clone().applyQuaternion(qi);
    d.cp = d.cp.map((p) => p.clone().sub(cm).applyQuaternion(dm).add(cm)); d.cq = d.cq.map((q) => dm.clone().multiply(q));
    applyDirty(id);
  }
}
// 選んだものの部品を、それぞれ自分の場所のまま、見ている人（カメラ）の方へ向ける（2026-12-17 田中さん「まるいボタンの向きも変えたい」）
//   丸いボタン（a-cylinder）は丸い面（上下の向き＝Y）を、画像・移動の丸・3D などは前（Z）を、こちらに向ける。文字の帯（エディタの目印）は動かさない
function faceIds(ids) {
  if (!ids.length) return;
  const scn = document.querySelector("#seView a-scene"); const cam = st.soft ? soft.cam : scn && scn.camera; if (!cam) return;
  const cpos = new THREE.Vector3(); cam.getWorldPosition(cpos); const up = new THREE.Vector3(0, 1, 0);
  for (const id of ids) {
    const w = st.wraps.get(id); if (!w) continue; const d = dirtyOf(id); const kids = [...w.children];
    kids.forEach((el, k) => {
      if (el.dataset && el.dataset.seHelper) return;
      const pw = d.cp[k].clone().applyQuaternion(d.q); const t = cpos.clone().sub(pw); if (t.lengthSq() < 1e-6) return; t.normalize();
      const tag = String(el.tagName || "").toUpperCase(); const m = new THREE.Matrix4();
      let x = new THREE.Vector3().crossVectors(up, t); if (x.lengthSq() < 1e-6) x.set(1, 0, 0); x.normalize();
      // 丸いボタンは、空間のほかのボタンと同じく「横に -90 度」の向き（Y を奥へ・Z を上へ）にする。
      //   Y をこちらへ向けると、空間がボタンの向きに合わせて出す青い文字の帯が、裏返し・逆さまになった（2026-12-17 田中さん「こうなっちゃった（笑）」）
      if (tag === "A-CYLINDER") { const y = t.clone().negate(), z = new THREE.Vector3().crossVectors(x, y).normalize(); m.makeBasis(x, y, z); }
      else { const z = t, y = new THREE.Vector3().crossVectors(z, x).normalize(); m.makeBasis(x, y, z); }
      const qw = new THREE.Quaternion().setFromRotationMatrix(m);
      d.cq[k] = d.q.clone().invert().multiply(qw);
    });
    applyDirty(id);
  }
  afterEdit(); say("自分の方に向けました（まだ保存していません）");
}
// 選んだものを、見えている空間でまっすぐ dw だけずらす
function moveIds(ids, dw) {
  for (const id of ids) { const d = dirtyOf(id); const dp = dw.clone().applyQuaternion(d.q.clone().invert()); d.cp = d.cp.map((p) => p.clone().add(dp)); applyDirty(id); }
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
    const sc = (o.userData.s0 || o.scale).clone().multiplyScalar(d.s); sc.x *= d.sx || 1; sc.y *= d.sy || 1;
    edits.push({ idx, position: `${f(p.x, 5)} ${f(p.y, 5)} ${f(p.z, 5)}`, rotation: `${f(THREE.MathUtils.radToDeg(e.x), 2)} ${f(THREE.MathUtils.radToDeg(e.y), 2)} ${f(THREE.MathUtils.radToDeg(e.z), 2)}`, ...(d.s !== 1 || (d.sx || 1) !== 1 || (d.sy || 1) !== 1 ? { scale: `${f(sc.x, 4)} ${f(sc.y, 4)} ${f(sc.z, 4)}` } : {}) });
  });
  return edits;
}

// ── 右の一覧と中身
function select(id) { st.sel = id; if (id && !st.multi.size) st.multi.add(id); if (!id) st.multi.clear(); renderList(); renderDet(); if (st.soft) soft.redraw(); markSel(); renderMenu(); updHint(); }
// 上に出す「使い方」（2026-12-20 田中さん「これは上に出して欲しい。選択したものに応じてこのエディタの操作の仕方を教えて欲しい」）。
//   何も選んでいない・1つ選んだ（種類ごと）・いくつも選んだ、で出す内容を変える
function updHint() {
  const el = $("seHint"); if (!el) return;
  const ids = selIds(); const h = ids.length === 1 ? st.data?.hotspots.find((x) => x.id === ids[0]) : null; const t = h?.acf?.type || "";
  const KEYS = "キーボード：矢印＝ずらす／Shift＋←→＝その場で回す／Shift＋↑↓＝前後／Shift＋Z＋矢印＝向きを変える";
  const MOVE = "つまみ：矢印をつかむ＝動かす・輪＝回す・四隅＝大きさ";
  const MENU = { panel: "メニュー（≡）：画像の差し替え・押したら開くリンク・動画に変える", video: "メニュー（≡）：動画の差し替え・画像に変える", modal: "メニュー（≡）：帯の文字・窓の中身（ワードのように直せる）", link: "メニュー（≡）：帯の文字・押したら開くリンク", move: "メニュー（≡）：帯の文字", glb: "メニュー（≡）：3Dの差し替え" };
  let title, lines;
  if (!ids.length) { title = "見回す"; lines = ["ドラッグで見回す・ホイールで寄る", "ホットスポットを押すと選べます（Shift を押しながらで、いくつも）", "＋：ホットスポットを足す／右上の時計の矢印：保存したものを1つ前に戻す"]; }
  else if (ids.length > 1) { title = `${ids.length}件を選んでいます`; lines = [`${MOVE}（まとめて）`, KEYS, "メニュー（≡）：グループにする／Ctrl+C・Ctrl+V：写して貼る／Esc：選ぶのをやめる"]; }
  else { title = `${TYPE_JA[t] || "ホットスポット"}「${String(h?.title || "").replace(/<[^>]+>/g, "").replace(/^\[[^\]]+\]/, "").slice(0, 24)}」`; lines = [MOVE, KEYS, `${MENU[t] || "メニュー（≡）：中身を直す"}／Ctrl+Z：直しを戻す／Esc：選ぶのをやめる`]; }
  el.innerHTML = `<button type="button" class="se-hint-x" id="seHintX" title="使い方の案内をしまう（上の「使い方を出す」でまた出せます）"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>${st.soft ? '<span class="se-hint-soft">軽い表示（このパソコンは 3D が使えないため）</span>' : ""}<b>${esc(title)}</b>${lines.map((x) => `<span>${esc(x)}</span>`).join("")}`;
  HINT.kind = !ids.length ? "none" : ids.length > 1 ? "multi" : `one:${t}`; hintShow();
}
// 同じ説明を5分くらい見たら、その説明はもう出さない（2026-12-20 田中さん「緑のやつは5分くらい同じ説明が出ていたら、出てこないように」）。
//   説明の種類（何も選んでいない・種類ごと・いくつも）ごとに、見えていた時間をこのブラウザに貯める。？ボタンを押すと、また全部出す
const HINT = { kind: "", seen: (() => { try { return JSON.parse(localStorage.getItem("seHintSeen") || "{}") || {}; } catch { return {}; } })() };
const HINT_MAX = 300;   // 秒
// しまう・出すは自分で選べる（2026-12-20 田中さん「この辺も非表示にできるようにしたい。でも表示もさせれるようにもしたい」）。
//   ×でしまうと、このブラウザでは出さないままにし、代わりに小さな「使い方を出す」を置く。押すとまた出す
HINT.off = (() => { try { return localStorage.getItem("seHintOff") === "1"; } catch { return false; } })();
function hintShow() {
  const el = $("seHint"), chip = $("seHintChip"); if (!el) return;
  const gone = HINT.off || (HINT.seen[HINT.kind] || 0) >= HINT_MAX;
  el.classList.toggle("gone", gone);
  if (chip) chip.hidden = !gone || el.hidden;
}
document.addEventListener("click", (e) => {
  if (e.target.closest("#seHintX")) { HINT.off = true; try { localStorage.setItem("seHintOff", "1"); } catch {} hintShow(); return; }
  if (e.target.closest("#seHintChip")) { HINT.off = false; HINT.seen[HINT.kind] = 0; try { localStorage.removeItem("seHintOff"); localStorage.setItem("seHintSeen", JSON.stringify(HINT.seen)); } catch {} hintShow(); }
});
setInterval(() => {
  const el = $("seHint"); if (!el || el.hidden || el.classList.contains("gone") || !HINT.kind || document.visibilityState !== "visible") return;
  HINT.seen[HINT.kind] = (HINT.seen[HINT.kind] || 0) + 5; try { localStorage.setItem("seHintSeen", JSON.stringify(HINT.seen)); } catch {}
  if (HINT.seen[HINT.kind] >= HINT_MAX) hintShow();
}, 5000);
// ？：使い方をロボに聞く。押したら、しまった使い方の案内もまた出す
$("seHelpBtn").addEventListener("click", () => {
  HINT.seen = {}; HINT.off = false; try { localStorage.removeItem("seHintSeen"); localStorage.removeItem("seHintOff"); } catch {} hintShow();
  if (typeof window.kbChatOpen === "function") window.kbChatOpen(); else say("ロボの窓を開けませんでした。画面を読み直してください");
});
// ロボに、いま見ている空間・場面・選んでいるものを伝える（答えをこの画面に合わせるため）
window.kbChatCtx = () => {
  const ids = selIds(); const names = ids.slice(0, 5).map((id) => { const h = st.data?.hotspots.find((x) => x.id === id); return h ? `${TYPE_JA[h.acf?.type] || h.acf?.type || ""}「${String(h.title || "").replace(/<[^>]+>/g, "")}」` : `#${id}`; });
  const n = new Set([...st.dirty.keys(), ...st.fields.keys()]).size;
  return [`空間：${$("seSiteQ")?.value || "（まだ選んでいない）"}`, `場面：${st.scene ? st.scene.title : "-"}`, `選んでいるもの：${names.length ? names.join("・") + (ids.length > 5 ? ` ほか${ids.length - 5}件` : "") : "なし"}`, `保存していない直し：${n}件`, `表示：${st.soft ? "軽い表示（3Dが使えないパソコン）" : "3D"}${document.fullscreenElement ? "・全画面" : ""}`].join("\n");
};
const groupOf = (id) => (st.groups || []).find((g) => g.ids.includes(id) && (!g.scene_id || !st.scene || g.scene_id === st.scene.sceneId));
function renderList() {
  try { markSel(); } catch {}
  const hs = st.scene ? hotsOf(st.scene.sceneId) : [];
  $("seListH").textContent = `ホットスポット（${hs.length}）`;
  $("seList").innerHTML = hs.length ? hs.map((h) => `<button type="button" class="se-item${st.sel === h.id ? " on" : ""}" data-hid="${h.id}"><span class="se-type">${esc(TYPE_JA[h.acf?.type] || h.acf?.type || "-")}</span><span class="t">${esc(h.title || h.acf?.["hotspot-id"] || h.id)}</span>${st.dirty.has(h.id) || st.fields.has(h.id) ? '<span class="se-dirty" title="直した（まだ保存していない）"></span>' : ""}</button>`).join("") : '<div class="se-empty">この場面にはホットスポットがありません</div>';
}
// 右の中身：名前・ボタンの文字・移動先・向き・リンク・埋め込み・画像をフォームで直す（2026-12-17 田中さん「エディタを作って」）
//   直したものは「保存」でまとめてお客様の空間に書く（国内の中継の準備ができてから）
const FIELD_LABEL = { "btn-text": "ボタンの文字", "move-rotate": "移動したときに向く角度（度）", click_link: "押したときに開くリンク", iframe_url: "埋め込むページの URL" };
function curVal(h, k) { const f = st.fields.get(h.id); return f && f.acf && Object.prototype.hasOwnProperty.call(f.acf, k) ? f.acf[k] : (h.acf?.[k] ?? ""); }
function renderDet() {
  const h = st.sel && st.data?.hotspots.find((x) => x.id === st.sel);
  if (!h) { $("seDet").innerHTML = '<div class="se-empty">ホットスポットを押すか、空間の中でつかむと、中身と位置が出ます</div><div><div class="k">この空間の最近の変更</div><div id="seRecent" class="se-empty">読み込み中…</div></div>'; loadRecent(); return; }
  const a = h.acf || {}; const d = st.dirty.get(h.id); const fd = st.fields.get(h.id) || {};
  const ed = d ? editsFor(h.id) : [];
  const t = a.type || "";
  const img = fd.imgUrl || (a["panel-img"] ? proxied(a["panel-img"]) : "");
  const inp = (k, ph) => `<input class="se-in" data-f="${k}" value="${esc(curVal(h, k))}" placeholder="${esc(ph || "")}" />`;
  const sceneOpts = (v) => `<option value="">（なし）</option>` + st.data.scenes.map((s) => `<option value="${esc(s.sceneId)}"${s.sceneId === v ? " selected" : ""}>${esc(s.title)}</option>`).join("");
  $("seDet").innerHTML = `<div><div class="k">名前</div><input class="se-in" data-title value="${esc(fd.title ?? h.title)}" /></div>
    <div class="row"><span class="se-type">${esc(TYPE_JA[t] || t || "-")}</span>${a["hotspot-id"] ? `<span class="k">ID ${esc(a["hotspot-id"])}</span>` : ""}${st.fields.has(h.id) ? '<span class="se-dirty" title="直した（まだ保存していない）"></span>' : ""}</div>
    ${t === "panel" || t === "modal" || a["panel-img"] ? `<div><div class="k">画像</div>${img ? `<img src="${esc(img)}" alt="" />` : '<div class="se-empty">画像なし</div>'}<label class="se-btn ghost" style="margin-top:6px;cursor:pointer">画像を替える<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-img hidden /></label></div>` : ""}
    ${t === "move" || a["move-secne-id"] ? `<div><div class="k">移動先の場面</div><select class="se-in" data-f="move-secne-id">${sceneOpts(curVal(h, "move-secne-id"))}</select></div><div><div class="k">${FIELD_LABEL["move-rotate"]}</div>${inp("move-rotate", "0")}</div>` : ""}
    <div><div class="k">${FIELD_LABEL["btn-text"]}</div>${inp("btn-text", "（なし）")}</div>
    <div><div class="k">${FIELD_LABEL.click_link}</div>${inp("click_link", "https://…（なし）")}</div>
    ${t === "modal" || a.iframe_url ? `<div><div class="k">${FIELD_LABEL.iframe_url}</div>${inp("iframe_url", "https://…（なし）")}</div>` : ""}
    <div><div class="k">置く場面</div><select class="se-in" data-f="put-scene-id">${sceneOpts(curVal(h, "put-scene-id"))}</select></div>
    <div><div class="k">大きさ・位置</div><div class="row"><button class="se-btn ghost" data-sc="0.9" type="button">小さく</button><button class="se-btn ghost" data-sc="1.1" type="button">大きく</button><button class="se-btn ghost" data-undo type="button" title="このホットスポットで直したこと（位置・大きさ・中身）を、ぜんぶ取り消します">直す前に戻す</button></div></div>
    ${d ? `<div><div class="k">保存される位置（部品ごと）</div>${ed.map((e) => `<div class="se-num">位置 ${esc(e.position)}<br>向き ${esc(e.rotation)}${e.scale ? `<br>大きさ ${esc(e.scale)}` : ""}</div>`).join("")}</div>` : '<div class="k">空間の中でつかんで動かせます</div>'}
    <div class="row"><button class="se-btn ghost" data-dup type="button" ${st.canSave ? "" : "disabled title=\"国内の中継の準備ができてから\""}>複製して足す</button><button class="se-btn ghost" data-trash type="button" style="color:#b3473b" ${st.canSave ? "" : "disabled title=\"国内の中継の準備ができてから\""}>ゴミ箱へ</button></div>
    <div><div class="k">前の形（保存の前に控えたもの）</div><div id="seBk" class="se-empty">読み込み中…</div></div>`;
  loadBackups(h.id);
}
// 入力を「直したもの」に覚える（保存するまで、お客様の空間は変わらない）
function setField(id, key, val) {
  const h = st.data.hotspots.find((x) => x.id === id); const f = st.fields.get(id) || { acf: {} };
  if (key === "title") { if (val === h.title) delete f.title; else f.title = val; }
  else { if (String(val) === String(h.acf?.[key] ?? "")) delete f.acf[key]; else f.acf[key] = val; }
  if (f.title === undefined && !Object.keys(f.acf).length && !f.img) st.fields.delete(id); else st.fields.set(id, f);
  renderList(); updSave();
}
async function loadRecent() {
  try {
    const d = await api(`/api/space/backups?site=${encodeURIComponent(st.site)}`); const box = $("seRecent"); if (!box) return;
    box.className = ""; box.innerHTML = (d.items || []).length ? d.items.map((b) => `<div class="row" style="justify-content:space-between"><span class="k">${esc(new Date(b.created_at).toLocaleString("ja-JP"))}・${esc(b.title || `#${b.post_id}`)}（${esc(b.by_user || "")}）</span>${st.canSave ? `<button class="se-btn ghost" data-restore="${b.id}" type="button">${b.title === "（作った）" ? "作ったのを消す" : "この形に戻す"}</button>` : ""}</div>`).join("") : '<div class="se-empty">まだありません</div>';
  } catch { const box = $("seRecent"); if (box) box.textContent = "読めませんでした"; }
}
async function loadBackups(id) {
  try {
    const d = await api(`/api/space/hotspot/${id}/backups?site=${encodeURIComponent(st.site)}`);
    const box = $("seBk"); if (!box || st.sel !== id) return;
    box.className = ""; box.innerHTML = (d.items || []).length ? d.items.map((b) => `<div class="row" style="justify-content:space-between"><span class="k">${esc(new Date(b.created_at).toLocaleString("ja-JP"))}・${esc(b.by_user || "")}</span>${st.canSave ? `<button class="se-btn ghost" data-restore="${b.id}" type="button">この形に戻す</button>` : ""}</div>`).join("") : '<div class="se-empty">まだありません（保存すると、その前の形が残ります）</div>';
  } catch { const box = $("seBk"); if (box) box.textContent = "読めませんでした"; }
}

// 確かめの小窓（ブラウザの confirm の代わり）。
//   ブラウザの確かめの窓は、続けて何度も出すと「このページでこれ以上ダイアログを表示しない」が出て、
//   それに印を付けると、そのあとは窓が出ずに「いいえ」になり、保存などが何も起きなくなる（2026-12-17 田中さん「連続で編集保存がうまくいかない。保存ボタンが押せなくなる」）。
//   ページの中に自分で出す小窓なら、何度出しても止められない
function seAsk(msg, okText = "はい") {
  return new Promise((resolve) => {
    const old = document.getElementById("seAsk"); if (old) old.remove();
    const bg = document.createElement("div"); bg.id = "seAsk"; bg.className = "se-ask";
    bg.innerHTML = `<div class="se-ask-box" role="dialog" aria-modal="true"><div class="se-ask-msg"></div><div class="se-ask-btns"><button type="button" class="se-btn ghost" data-ask="0">やめる</button><button type="button" class="se-btn" data-ask="1"></button></div></div>`;
    bg.querySelector(".se-ask-msg").textContent = String(msg || ""); bg.querySelector('[data-ask="1"]').textContent = okText;
    const done = (v) => { document.removeEventListener("keydown", key, true); bg.remove(); resolve(v); };
    const key = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(true); } };
    bg.addEventListener("click", (e) => { const b = e.target.closest("[data-ask]"); if (b) done(b.dataset.ask === "1"); else if (e.target === bg) done(false); });
    document.addEventListener("keydown", key, true);
    ovRoot().appendChild(bg); bg.querySelector('[data-ask="1"]').focus();
  });
}

function updSave() {
  if (typeof histTouch === "function") histTouch();
  const ids = new Set([...st.dirty.keys(), ...st.fields.keys()]); const n = ids.size; const b = $("seSave");
  if (st.saving) { b.disabled = true; return; }   // 保存している間は二度押しさせない（終わったら押せるように戻す）
  b.textContent = n ? `保存（${n}件）` : "保存"; b.disabled = !n || !st.canSave;
  if (n && !st.canSave) say("保存は国内の中継の準備ができてからできます（いまは直して確かめるだけ）");
}
async function saveAll() {
  try { MI.raw.clear(); } catch {}   // 保存したら、窓の中身はもう一度 WordPress から読み直す
  const ids = [...new Set([...st.fields.keys(), ...st.dirty.keys()])]; if (!ids.length) return;
  if (!await seAsk(`${ids.length}件のホットスポットを、お客様の空間に保存しますか？\n保存の前の形は kinbot に残るので、あとで戻せます。`)) return;
  st.saving = true; $("seSave").disabled = true; $("seSave").textContent = "保存中…";
  try { await saveRun(ids); } finally { st.saving = false; updSave(); }   // 途中で何が起きても、保存のボタンは必ず押せる状態に戻す
}
// 保存を始めたときの直しの中身（あとで、保存中にさらに直したものかどうかを見分ける）
const editSig = (id) => { try { return JSON.stringify([st.dirty.get(id) || null, st.fields.get(id) || null, st.imgOver.get(id) || null]); } catch { return String(Math.random()); } };
async function saveRun(ids) {
  let ok = 0;
  const sig = new Map(ids.map((id) => [id, editSig(id)]));
  const undo = new Map();   // ホットスポットごとに、この保存の前の控え（いちばん最初のもの）
  for (const id of ids) {
    try {
      say(`保存しています…（${ok + 1}/${ids.length}）`);
      const f = st.fields.get(id);
      if (f) {
        const h = st.data.hotspots.find((x) => x.id === id); const body = { site: st.site, ...(f.title !== undefined ? { title: f.title } : {}), acf: { ...f.acf } };
        if (f.imgPick) { body.acf["panel-img"] = f.imgPick; body.imgFrom = h.acf?.["panel-img"] || ""; body.imgTo = f.imgPick; }   // メディアから選んだ画像（もう空間の WordPress にある）
        if (f.img) {   // 画像は先に空間の WordPress に上げて、その URL に替える
          const fd = new FormData(); fd.append("site", st.site); fd.append("file", f.img);
          const up = await api("/api/space/media", { method: "POST", body: fd });
          body.acf["panel-img"] = up.url; body.imgFrom = h.acf?.["panel-img"] || ""; body.imgTo = up.url;
        }
        const r1 = await api(`/api/space/hotspot/${id}/fields`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (r1 && r1.backupId && !undo.has(id)) undo.set(id, r1.backupId);
      }
      if (st.dirty.has(id)) { const r2 = await api(`/api/space/hotspot/${id}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, edits: editsFor(id) }) }); if (r2 && r2.backupId && !undo.has(id)) undo.set(id, r2.backupId); }
      ok++;
    } catch (e) { say(`保存できませんでした：${e.message}`); setLast("undo", undo); updSave(); return; }
  }
  setLast("undo", undo);
  say(`${ok}件を保存しました。お客様の空間にも出ています。まちがえたときは、右上の時計の矢印のボタンで1つ前に戻せます`);
  // 保存したものだけを「直し」から外す。保存している間にさらに直したもの・新しく直したものは残す
  //   （2026-12-20 田中さん「保存がたまに押せない時が来る」：保存中に直したものまで消していて、直したのに保存が押せない形になっていた）
  for (const id of ids) if (sig.get(id) === editSig(id)) { st.dirty.delete(id); st.fields.delete(id); st.imgOver.delete(id); }
  histReset();
  // 読み直しの間も保存を押せるようにする（前は、空間を読み直し終わるまで「保存中」のままで押せなかった）
  st.saving = false; updSave();
  const keep = st.scene && st.scene.sceneId; await openSite(st.site, true, { keep: true }); if (keep) openScene(keep, { keepView: true });
}

// ── 保存したあとでも「元に戻す」「やり直す」（2026-12-17 田中さん「編集して保存しても、元に戻すができるようにしたい」）
//   保存の前に kinbot が控えた形に、まとめて戻す。戻す前の形も控えるので「やり直す」で保存した形に戻せる。
//   ブラウザを閉じても、同じ空間を開けば直前の1回分は残る（それより前は、右の「この空間の最近の変更」から1件ずつ戻せる）
// 右上の回るボタン＝「保存したものを1つ前に戻す」（2026-12-20 田中さん「これは読み直すではなく、保存してしまったものを一個前に戻す」）。
//   保存・画像⇔動画の入れかえ・足す・複製のたびに、kinbot が控えた番号を「回数ごと」に積み、押すたびに新しい方から1回分ずつ戻す。
//   ブラウザを閉じても、同じ空間を開けば積んだ分は残る（このブラウザの中だけ。30回分まで）
const SAVES_KEY = (site) => `seSaves:${site}`;
function savesOf(site) {
  try { const v = JSON.parse(localStorage.getItem(SAVES_KEY(site)) || "null"); if (Array.isArray(v)) return v; } catch {}
  // 前の形（直前の1回分だけ）が残っていれば、それを1回分として引きつぐ
  try { const o = JSON.parse(localStorage.getItem(`seLast:${site}`) || "null"); if (o && o.kind === "undo" && o.items?.length) return [{ at: o.at, items: o.items }]; } catch {}
  return [];
}
function savesPut(site, list) { try { localStorage.setItem(SAVES_KEY(site), JSON.stringify(list.slice(-30))); localStorage.removeItem(`seLast:${site}`); } catch {} }
function setLast(kind, map) {
  if (!map || !map.size || kind !== "undo") return;
  const list = savesOf(st.site); list.push({ at: Date.now(), items: [...map].map(([id, bid]) => ({ id, bid })) }); savesPut(st.site, list);
  showLast();
}
function showLast() {
  const b = $("seReload"); if (!b) return;
  const list = st.site ? savesOf(st.site) : []; const L = list[list.length - 1];
  b.disabled = !(L && st.canSave);
  b.title = L ? `保存したものを1つ前に戻す（${new Date(L.at).toLocaleString("ja-JP")} の保存・${L.items.length}件。戻せるのはあと${list.length}回分）` : "保存したものを1つ前に戻す（まだ戻せる保存はありません）";
  b.dataset.n = L ? String(list.length) : "";
}
async function undoLast() {
  const list = savesOf(st.site); const L = list[list.length - 1]; if (!L || !L.items.length) return;
  if (st.dirty.size || st.fields.size) { if (!await seAsk("まだ保存していない直しがあります。捨ててから進めますか？")) return; st.dirty.clear(); st.fields.clear(); st.imgOver.clear(); }
  const names = L.items.map((it) => txtS((st.data.hotspots.find((x) => x.id === it.id) || (st.drafts || []).find((x) => x.id === it.id) || {}).title || "") || `#${it.id}`);
  if (!await seAsk(`${new Date(L.at).toLocaleString("ja-JP")} に保存した${L.items.length}件（${names.slice(0, 3).join("・")}${names.length > 3 ? " ほか" : ""}）を、保存の前の形に戻しますか？\nお客様の空間にも、すぐ出ます。`, "1つ前に戻す")) return;
  let n = 0; const warns = []; const left = [];
  for (const it of L.items) {
    try { say(`元に戻しています…（${n + 1}/${L.items.length}）`); const r = await api(`/api/space/backups/${it.bid}/restore`, { method: "POST" }); if (r && r.warn) warns.push(r.warn); n++; }
    catch (e) { left.push(it); warns.push(e.message); }
  }
  list.pop(); if (left.length) list.push({ at: L.at, items: left }); savesPut(st.site, list);
  say(left.length ? `${n}件を戻しました。${left.length}件は戻せませんでした（${warns[warns.length - 1]}）` : `${n}件を保存の前の形に戻しました` + (warns.length ? `（${warns[0]}）` : ""));
  const keep = st.scene && st.scene.sceneId; await openSite(st.site, true); if (keep) openScene(keep, { keepView: true });
  showLast();
}

// 一覧から「非表示」「表示に戻す」「削除」（2026-12-17 田中さん「ここで削除、非表示ができるようにしたい」）
//   非表示＝WordPress の下書き（お客様の空間に出ない・消さない）。削除＝WordPress のゴミ箱（管理画面のゴミ箱から戻せる）
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-hide],[data-show],[data-del]"); if (!b || !b.closest("#seMenu")) return;
  e.preventDefault(); e.stopPropagation();
  const id = Number(b.dataset.hide || b.dataset.show || b.dataset.del);
  const h = (st.data.hotspots || []).find((x) => x.id === id) || (st.drafts || []).find((x) => x.id === id); const name = txtS(h ? h.title : "") || `#${id}`;
  if (!st.canSave) { say("国内の中継の準備ができてから使えます"); return; }
  if ((b.dataset.hide || b.dataset.del) && (st.dirty.has(id) || st.fields.has(id))) { if (!await seAsk(`「${name}」には、まだ保存していない直しがあります。捨ててから進めますか？`)) return; st.dirty.delete(id); st.fields.delete(id); st.imgOver.delete(id); }
  try {
    if (b.dataset.hide) { if (!await seAsk(`「${name}」を非表示にしますか？\nお客様の空間から見えなくなります（消さないので、一覧の「非表示」から戻せます）`)) return;
      say("非表示にしています…"); await api(`/api/space/hotspot/${id}/status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, status: "draft" }) }); say(`「${name}」を非表示にしました`); }
    else if (b.dataset.show) { say("表示に戻しています…"); await api(`/api/space/hotspot/${id}/status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, status: "publish" }) }); say(`「${name}」を表示に戻しました`); }
    else { if (!await seAsk(`「${name}」を削除しますか？\nお客様の空間から消えます（WordPress の管理画面のゴミ箱から戻せます）`)) return;
      say("削除しています…"); await api(`/api/space/hotspot/${id}/trash`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site }) }); say(`「${name}」を削除しました（ゴミ箱に入れました）`); }
    st.multi.delete(id); if (st.sel === id) st.sel = null;
    const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true }); renderMenu();
  } catch (err) { say(`できませんでした：${err.message}`); }
}, true);
document.addEventListener("click", (e) => { const b = e.target.closest("[data-face]"); if (!b) return; e.preventDefault(); faceIds(selIds()); });
document.addEventListener("click", async (e) => {
  const it = e.target.closest("[data-hid].se-item"); if (it) { select(Number(it.dataset.hid)); return; }
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.sc && st.sel) { const cur = st.dirty.get(st.sel) || { q: new THREE.Quaternion(), s: 1 }; st.dirty.set(st.sel, { ...cur, q: cur.q, s: Math.max(0.2, Math.min(5, cur.s * Number(b.dataset.sc))) }); applyDirty(st.sel); renderList(); renderDet(); updSave(); }
  if (b.hasAttribute("data-undo") && st.sel) { st.dirty.delete(st.sel); st.fields.delete(st.sel); applyDirty(st.sel); renderList(); renderDet(); updSave(); }
  if (b.hasAttribute("data-dup") && st.sel) {
    if (st.dirty.size || st.fields.size) { say("まだ保存していない変更があります。先に「保存」するか、「直す前に戻す」をしてから使ってください"); return; }
    const h = st.data.hotspots.find((x) => x.id === st.sel);
    if (!await seAsk(`「${h.title}」を複製して、この場面に足しますか？\nお客様の空間にすぐ出ます。足したあと、つかんで置き場所を決めて保存してください。`)) return;
    try { say("複製しています…"); const r = await api(`/api/space/hotspot/${st.sel}/duplicate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, scene: st.scene.sceneId }) });
      const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep); select(r.id); say("複製して足しました。つかんで動かしてから保存してください"); } catch (err) { say(`足せませんでした：${err.message}`); }
  }
  if (b.hasAttribute("data-trash") && st.sel) {
    if (st.dirty.size || st.fields.size) { say("まだ保存していない変更があります。先に「保存」するか、「直す前に戻す」をしてから使ってください"); return; }
    const h = st.data.hotspots.find((x) => x.id === st.sel);
    if (!await seAsk(`「${h.title}」をゴミ箱に入れますか？\nお客様の空間から消えます（WordPress のゴミ箱と、このエディタの「最近の変更」から戻せます）。`)) return;
    try { say("ゴミ箱に入れています…"); await api(`/api/space/hotspot/${st.sel}/trash`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site }) });
      const keep = st.scene.sceneId; st.dirty.delete(st.sel); st.fields.delete(st.sel); await openSite(st.site, true); await openScene(keep); say("ゴミ箱に入れました"); } catch (err) { say(`できませんでした：${err.message}`); }
  }
  if (b.dataset.restore) {
    if (!await seAsk("この形に戻しますか？（いまの形も控えてから戻します）")) return;
    try { const r = await api(`/api/space/backups/${b.dataset.restore}/restore`, { method: "POST" }); say(r && r.warn ? `戻しました（${r.warn}）` : "戻しました"); const keep = st.scene && st.scene.sceneId; await openSite(st.site, true); if (keep) openScene(keep); } catch (err) { say(`戻せませんでした：${err.message}`); }
  }
});
// 右のフォームの入力：直したものとして覚える。画像は選んだ時点では上げず、保存のときに上げる
$("seDet").addEventListener("input", (e) => {
  if (!st.sel) return;
  if (e.target.matches("[data-title]")) setField(st.sel, "title", e.target.value);
  else if (e.target.matches("[data-f]")) setField(st.sel, e.target.dataset.f, e.target.value);
});
$("seDet").addEventListener("change", (e) => {
  if (!st.sel || !e.target.matches("[data-img]")) return;
  const file = e.target.files && e.target.files[0]; if (!file) return;
  if (file.size > 20 * 1024 * 1024) { say("画像が 20MB を超えています。軽くしてから選んでください"); return; }
  const f = st.fields.get(st.sel) || { acf: {} }; f.img = file; f.imgUrl = URL.createObjectURL(file); st.fields.set(st.sel, f);
  renderList(); renderDet(); updSave(); say("画像を替えました（保存すると、お客様の空間の画像も替わります）");
});
$("seSite").addEventListener("change", () => openSite($("seSite").value));
// ── 会社を文字で探す（ひらがな・カタカナ・大文字小文字・空白のちがいは気にせず、名前とアドレスの両方で探す）
const normQ = (t) => String(t || "").toLowerCase().replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/株式会社|\(株\)|（株）/g, "").replace(/[\s　・（）()]/g, "");
let pickIdx = 0;
function syncPick() { const x = st.sites.find((v) => v.site === $("seSite").value); $("seSiteQ").value = x ? x.name : ""; }
function pickList() {
  const q = normQ($("seSiteQ").value);
  const hit = st.sites.filter((x) => !q || normQ(x.name).includes(q) || normQ(x.site.replace(/^https:\/\//, "")).includes(q));
  pickIdx = Math.min(pickIdx, Math.max(0, hit.length - 1));
  const dd = $("seSiteDd");
  dd.innerHTML = hit.length ? hit.map((x, i) => `<button type="button" role="option" data-site="${esc(x.site)}" class="${i === pickIdx ? "on" : ""}">${esc(x.name)}<small>${esc(x.site.replace(/^https:\/\//, "").replace(/\.aticoti\.com$/, ""))}</small></button>`).join("") : `<div class="se-dd-none">見つかりません。ほかの言葉で探してください</div>`;
  dd.hidden = false; $("seSiteQ").setAttribute("aria-expanded", "true");
  const on = dd.querySelector("button.on"); if (on) on.scrollIntoView({ block: "nearest" });
}
function pickClose() { $("seSiteDd").hidden = true; $("seSiteQ").setAttribute("aria-expanded", "false"); }
function pickChoose(site) {
  pickClose(); if (!site) return;
  $("seSite").value = site; syncPick();
  if (site !== st.site) openSite(site);
}
$("seSiteQ").addEventListener("focus", () => { $("seSiteQ").select(); pickIdx = 0; pickList(); });
$("seSiteQ").addEventListener("input", () => { pickIdx = 0; pickList(); });
$("seSiteQ").addEventListener("keydown", (e) => {
  const bs = [...$("seSiteDd").querySelectorAll("button")];
  if (e.key === "ArrowDown") { e.preventDefault(); if ($("seSiteDd").hidden) pickList(); pickIdx = Math.min(pickIdx + 1, bs.length - 1); pickList(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); pickIdx = Math.max(pickIdx - 1, 0); pickList(); }
  else if (e.key === "Enter") { e.preventDefault(); const b = bs[pickIdx]; if (b) pickChoose(b.dataset.site); $("seSiteQ").blur(); }
  else if (e.key === "Escape") { pickClose(); syncPick(); $("seSiteQ").blur(); }
});
// mousedown で選ぶ（click だと先に入力欄の blur が走って一覧が消えるため）
$("seSiteDd").addEventListener("mousedown", (e) => { const b = e.target.closest("button[data-site]"); if (!b) return; e.preventDefault(); pickChoose(b.dataset.site); $("seSiteQ").blur(); });
$("seSiteQ").addEventListener("blur", () => setTimeout(() => { pickClose(); syncPick(); }, 120));
$("seScene").addEventListener("change", () => openScene($("seScene").value));
$("seHidden").addEventListener("change", () => st.scene && openScene(st.scene.sceneId));
$("seReload").addEventListener("click", undoLast);
$("seUndo").addEventListener("click", undoLast);
// ── 上の ← → ：エディタの中での「戻る・進む」（2026-12-17 田中さん「ここの矢印は kinbot 内での戻るボタンにしよう。まちがえて触って動かしちゃうとかあるから」）
//   保存していない直し（位置・向き・大きさ・画像・文字）を、ひとつずつ前に戻す・進める。お客様の空間（WordPress）には触らない。
//   直すたびに、少し落ち着いたところ（0.35秒）で形を控える。保存したら・場面を変えたら、控えはそこから始め直す
var HIST = { stack: [], idx: -1, scene: "", t: 0 };
function histTake() {
  const d = new Map(); for (const [id, v] of st.dirty) d.set(id, { q: v.q ? v.q.clone() : new THREE.Quaternion(), s: v.s ?? 1, sx: v.sx, sy: v.sy, cp: v.cp ? v.cp.map((p) => p.clone()) : undefined, cq: v.cq ? v.cq.map((q) => q.clone()) : undefined });
  const f = new Map(); for (const [id, v] of st.fields) f.set(id, { ...v, acf: { ...(v.acf || {}) } });
  return { scene: st.scene ? st.scene.sceneId : "", dirty: d, fields: f, imgOver: new Map(st.imgOver) };
}
function histKey(sn) {
  const r = (n) => Math.round(n * 1e4);
  return JSON.stringify([[...sn.dirty].map(([id, v]) => [id, [v.q.x, v.q.y, v.q.z, v.q.w, v.s, v.sx || 1, v.sy || 1].map(r), (v.cp || []).map((p) => [p.x, p.y, p.z].map(r)), (v.cq || []).map((q) => [q.x, q.y, q.z, q.w].map(r))]), [...sn.fields].map(([id, v]) => [id, v.acf, v.imgPick || "", v.title || "", v.imgUrl || ""]), [...sn.imgOver]]);
}
function histReset() { const sn = histTake(); HIST.stack = [sn]; HIST.idx = 0; HIST.scene = sn.scene; histBtns(); }
function histCommit() {
  const sn = histTake(); if (sn.scene !== HIST.scene || HIST.idx < 0) { HIST.stack = []; HIST.idx = -1; HIST.scene = sn.scene; }
  if (HIST.idx >= 0 && histKey(HIST.stack[HIST.idx]) === histKey(sn)) { histBtns(); return; }
  HIST.stack = HIST.stack.slice(0, HIST.idx + 1); HIST.stack.push(sn); if (HIST.stack.length > 80) HIST.stack.shift(); HIST.idx = HIST.stack.length - 1; histBtns();
}
function histTouch() { if (!HIST || HIST.busy) return; clearTimeout(HIST.t); HIST.t = setTimeout(histCommit, 350); }
function histBtns() { $("seBack").disabled = !(HIST.idx > 0); $("seFwd").disabled = !(HIST.idx >= 0 && HIST.idx < HIST.stack.length - 1); }
function histGo(step) {
  clearTimeout(HIST.t); histCommit();   // 動かしている途中の形も、先に控えてから戻る
  const to = HIST.idx + step; if (to < 0 || to >= HIST.stack.length) return;
  const sn = HIST.stack[to]; HIST.idx = to; HIST.busy = true;
  const before = new Set([...st.dirty.keys()]); const imgBefore = histKey({ dirty: new Map(), fields: st.fields, imgOver: st.imgOver });
  st.dirty = new Map(); for (const [id, v] of sn.dirty) st.dirty.set(id, { q: v.q.clone(), s: v.s, sx: v.sx, sy: v.sy, cp: v.cp ? v.cp.map((p) => p.clone()) : undefined, cq: v.cq ? v.cq.map((q) => q.clone()) : undefined });
  st.fields = new Map(); for (const [id, v] of sn.fields) st.fields.set(id, { ...v, acf: { ...(v.acf || {}) } });
  st.imgOver = new Map(sn.imgOver);
  for (const id of new Set([...before, ...st.dirty.keys()])) applyDirty(id);
  // 画像・ボタンの文字が変わったときは、描き直す（位置の直しはそのまま残る）
  if (imgBefore !== histKey({ dirty: new Map(), fields: st.fields, imgOver: st.imgOver }) && st.scene) openScene(st.scene.sceneId, { keepView: true });
  updSave(); updMenuBadge(); updMenuFoot(); renderList(); renderMenu(); HIST.busy = false; histBtns();
  say(step < 0 ? "ひとつ前に戻しました（まだ保存していません）" : "やり直しました（まだ保存していません）");
}
$("seBack").addEventListener("click", () => histGo(-1));
$("seFwd").addEventListener("click", () => histGo(1));
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || e.target.closest("input, textarea, [contenteditable]")) return;
  e.preventDefault(); histGo(e.shiftKey ? 1 : -1);
});
// いま表示している場面（シーン）を、本番の空間で別のタブに開く（2026-12-17 田中さん「idのコピーではなくそのシーンのIDを含めたURLを別タブで開かれる感じにしたい」。前はシーンIDを「/ID」でコピーしていた）
$("seCopyScenes").addEventListener("click", () => {
  if (!st.site || !st.scene || !st.scene.sceneId) return;
  const url = `${String(st.site).replace(/\/+$/, "")}/${encodeURIComponent(st.scene.sceneId)}`;
  // 編集中の画面はそのまま残したいので、新しいタブで開く（noopener で、開いた先からこの画面をさわれないようにする）
  const w = window.open(url, "_blank", "noopener");
  if (!w) { const cp = $("seCopied"); { const b = $("seCopyScenes").getBoundingClientRect(), r = cp.parentElement.getBoundingClientRect(); cp.style.setProperty("--cpx", `${b.right - r.left + 6}px`); } cp.textContent = "タブを開けませんでした。ブラウザのポップアップを許可してください"; cp.className = "se-copied bad on"; clearTimeout(cp._t); cp._t = setTimeout(() => { cp.className = "se-copied bad"; }, 3000); }
});
$("seSave").addEventListener("click", saveAll);
const view = $("seView");
view.addEventListener("mousedown", onDown, true); view.addEventListener("touchstart", onDown, { capture: true, passive: false });
window.addEventListener("mousemove", onMove); window.addEventListener("touchmove", onMove, { passive: false });
window.addEventListener("mouseup", onUp); window.addEventListener("touchend", onUp);
window.addEventListener("blur", () => { if (drag || gdrag) onUp(); });   // ほかの窓に移ったら、つかんでいるのを離す
window.addEventListener("beforeunload", (e) => { if (st.dirty.size || st.fields.size) { e.preventDefault(); e.returnValue = ""; } });
init();

// ── 3D の上に重ねた一覧をたたむ・全画面（2026-12-17 田中さん「3Dはできるだけ大きく」）
try { if (localStorage.getItem("seFold") === "1") $("seView").classList.add("fold"); } catch {}
$("sePanelBtn").addEventListener("click", () => { const f = $("seView").classList.toggle("fold"); try { localStorage.setItem("seFold", f ? "1" : "0"); } catch {} setTimeout(() => window.dispatchEvent(new Event("resize")), 30); });
$("seFull").addEventListener("click", () => {
  // 全画面は、上の帯（会社・場面・保存・メニュー・＋）ごと出す（2026-12-20 田中さん「全画面にしても、会社選ぶところとかメニューボタンとかは表示されるようにしたい」。前は 3D だけを全画面にしていた）
  const v = document.querySelector(".se-wrap") || $("seView"); const fs = document.fullscreenElement || document.webkitFullscreenElement;
  if (fs) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else (v.requestFullscreen || v.webkitRequestFullscreen).call(v);
});
for (const ev of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(ev, () => setTimeout(() => window.dispatchEvent(new Event("resize")), 60));

// ── 軽い表示（WebGL を使わない）（2026-12-17 田中さん「なんとかツールを使って表示させられないか」）
//   3D の描画（WebGL）がどのブラウザでも使えないパソコン（田中さんの Mac）でも直せるように、360 度の写真を 2D の絵の機能で1点ずつ計算して描き、
//   ホットスポットもその上に描く。位置の計算・つかむ判定・保存の数字は、3D のときと同じ three.js の計算（WebGL は使わない部分）をそのまま使う
const soft = {
  cv: null, ctx: null, pc: null, pctx: null, cam: null, root: null, yaw: 0, pitch: 0, fov: 80,
  pano: null, panoW: 0, panoH: 0, dirs: null, dirsKey: "", imgs: new Map(), q: 1, busy: false, pending: false, idleT: 0, look: null,
  setup() {
    if (this.cv) return;
    this.cv = document.createElement("canvas"); this.cv.className = "se-soft"; this.cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none";
    $("seView").prepend(this.cv); this.ctx = this.cv.getContext("2d");
    this.pc = document.createElement("canvas"); this.pctx = this.pc.getContext("2d", { willReadFrequently: true });
    this.cam = new THREE.PerspectiveCamera(this.fov, 1, 0.05, 2000); this.cam.rotation.order = "YXZ";
    this.root = new THREE.Object3D();
    // 見回す：空いているところをドラッグ（つかむ処理が先に動いて、ホットスポットの上ならそちらが優先）
    const pt = (e) => (e.touches ? e.touches[0] : e);
    const down = (e) => { if (drag) return; const p = pt(e); this.look = { x: p.clientX, y: p.clientY, yaw: this.yaw, pitch: this.pitch }; this.cv.style.cursor = "grabbing"; };
    const move = (e) => {
      if (!this.look || drag) return; const p = pt(e);
      this.yaw = this.look.yaw + (p.clientX - this.look.x) * 0.0042 * (this.fov / 80);
      this.pitch = Math.max(-1.5, Math.min(1.5, this.look.pitch + (p.clientY - this.look.y) * 0.0042 * (this.fov / 80)));
      this.redraw(true); if (e.cancelable) e.preventDefault();
    };
    const up = () => { if (!this.look) return; this.look = null; this.cv.style.cursor = "grab"; this.redraw(); };
    this.cv.addEventListener("mousedown", down); this.cv.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("mousemove", move); window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("mouseup", up); window.addEventListener("touchend", up);
    // ホイールで寄る・引く
    this.cv.addEventListener("wheel", (e) => { e.preventDefault(); this.fov = Math.max(30, Math.min(110, this.fov + Math.sign(e.deltaY) * 4)); this.redraw(true); }, { passive: false });
    window.addEventListener("resize", () => this.redraw());
  },
  // 360 度の写真を読み、1点ずつ色を取り出せるようにする（大きすぎる写真は横 4096 まで縮める）
  async loadPano(url) {
    this.pano = null; this.redraw();
    const im = new Image(); im.decoding = "async";
    await new Promise((ok, ng) => { im.onload = ok; im.onerror = () => ng(new Error("360 度の写真を読めませんでした")); im.src = url; });
    const w = Math.min(4096, im.naturalWidth), h = Math.round(w * im.naturalHeight / im.naturalWidth);
    const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0, w, h);
    this.pano = x.getImageData(0, 0, w, h).data; this.panoW = w; this.panoH = h;
  },
  // ホットスポットを three.js の形にする（描くのと、つかむ判定に使う）。WebGL は使わない
  build(sceneId) {
    while (this.root.children.length) this.root.remove(this.root.children[0]);
    const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
    const v3 = (v, d) => { if (v && typeof v === "object") return [v.x, v.y, v.z].map(Number); const a = String(v || "").trim().split(/\s+/).map(Number); return a.length >= 3 && a.every(Number.isFinite) ? a : d; };
    const sty = (v) => { const o = {}; String(v || "").split(";").forEach((kv) => { const i = kv.indexOf(":"); if (i > 0) o[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }); return o; };
    const showHidden = $("seHidden").checked;
    const mk = (el) => {
      const tag = el.tagName.toLowerCase(); const o = new THREE.Object3D();
      const p = v3(el.getAttribute("position"), [0, 0, 0]); o.position.set(p[0], p[1], p[2]);
      const r = v3(el.getAttribute("rotation"), [0, 0, 0]); o.rotation.order = "YXZ"; o.rotation.set(THREE.MathUtils.degToRad(r[0]), THREE.MathUtils.degToRad(r[1]), THREE.MathUtils.degToRad(r[2]));
      const sc = v3(el.getAttribute("scale"), [1, 1, 1]); o.scale.set(sc[0], sc[1], sc[2]);
      if (!showHidden && String(el.getAttribute("visible")) === "false") o.visible = false;
      const g = sty(el.getAttribute("geometry")); const m = sty(el.getAttribute("material"));
      const prim = g.primitive || { "a-plane": "plane", "a-image": "plane", "a-video": "plane", "a-circle": "circle", "a-cylinder": "cylinder", "a-gltf-model": "model", "a-box": "plane", "a-text": "" }[tag] || "";
      const src = fixAttr("src", el.getAttribute("src") || m.src || "", soft.curH); const color = el.getAttribute("color") || m.color || "#5DCAA5";
      const opacity = num(el.getAttribute("opacity") ?? m.opacity, 1);
      let geo = null, kind = "", flat = false;
      if (prim === "plane") { geo = new THREE.PlaneGeometry(num(el.getAttribute("width") ?? g.width, 1), num(el.getAttribute("height") ?? g.height, 1)); kind = "rect"; }
      else if (prim === "circle") { const rr = num(el.getAttribute("radius") ?? g.radius, 1); geo = new THREE.PlaneGeometry(rr * 2, rr * 2); kind = "circle"; }
      else if (prim === "cylinder") {
        // 円柱：うすいもの（ボタンの丸など）は、上から見た円として描く。高さのあるものは、横から見た四角
        const rr = num(el.getAttribute("radius") ?? g.radius, 1), hh = num(el.getAttribute("height") ?? g.height, 1);
        if (hh < rr) { geo = new THREE.PlaneGeometry(rr * 2, rr * 2); kind = "circle"; flat = true; } else { geo = new THREE.PlaneGeometry(rr * 2, hh); kind = "rect"; }
      }
      else if (prim === "model") { geo = new THREE.PlaneGeometry(0.6, 0.6); kind = "model"; }
      if (geo) {
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
        if (flat) mesh.rotation.x = -Math.PI / 2;   // 円柱の上の面（円）は、部品の y の向きを向く
        mesh.userData = { kind, vid: el.getAttribute("data-se-vid") || "", src: /^#/.test(src) ? "" : src, color, opacity: Math.max(0.15, Math.min(1, opacity)), video: tag === "a-video" || /\.(mp4|webm|mov)(\?|$)/i.test(src) };
        o.add(mesh);
      }
      for (const c of el.children) if (/^A-/.test(c.tagName)) o.add(mk(c));
      return o;
    };
    st.wraps.clear();
    for (const h of hotsOf(sceneId)) {
      const tpl = document.createElement("template"); tpl.innerHTML = h.html;
      const tops = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && !(el.parentElement && /^A-/.test(el.parentElement.tagName)));
      if (!tops.length) continue;
      const wo = new THREE.Object3D(); wo.el = { dataset: { hid: String(h.id) } }; soft.curH = h;
      // テンプレートの中の部品をそのまま読む（ページに取り込むと A-Frame の部品になり、位置などが文字でなく形で返ってきて読めないため）
      const extra = []; decorate(h, tops, (el) => extra.push(el), tpl.content.ownerDocument);
      const children = [...tops, ...extra].map((el) => { const o = mk(el); wo.add(o); return { object3D: o }; });
      this.root.add(wo);
      st.wraps.set(h.id, { object3D: wo, children, dataset: { hid: String(h.id) } });
      if (st.dirty.has(h.id)) applyDirty(h.id);
    }
  },
  img(src) {
    if (!src) return null; let e = this.imgs.get(src);
    if (!e) { e = { im: new Image(), ok: false }; e.im.onload = () => { e.ok = true; this.redraw(); }; e.im.src = src; this.imgs.set(src, e); }
    return e.ok ? e.im : null;
  },
  // 描き直し（動かしている間は荒く速く、止まったらきれいに描く）
  redraw(fast) {
    if (!this.cv) return;
    if (fast) { this.q = 0.45; clearTimeout(this.idleT); this.idleT = setTimeout(() => { this.q = 1; this.redraw(); }, 180); }
    if (this.busy) { this.pending = true; return; }
    this.busy = true;
    requestAnimationFrame(() => { try { this.draw(); } finally { this.busy = false; if (this.pending) { this.pending = false; this.redraw(); } } });
  },
  draw() {
    const cv = this.cv, ctx = this.ctx; const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    this.cam.fov = this.fov; this.cam.aspect = W / H; this.cam.updateProjectionMatrix();
    this.cam.rotation.set(this.pitch, this.yaw, 0); this.cam.updateMatrixWorld();
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = "#1c2b26"; ctx.fillRect(0, 0, cv.width, cv.height);
    // 360 度の写真：画面の1点ごとに、見ている向きを出し、写真のどこかを計算して色を置く
    if (this.pano) {
      const rw = Math.max(160, Math.round(Math.min(W, 1280) * this.q)), rh = Math.max(90, Math.round(rw * H / W));
      if (this.pc.width !== rw || this.pc.height !== rh) { this.pc.width = rw; this.pc.height = rh; }
      const key = `${rw}x${rh}x${this.fov}`;
      if (this.dirsKey !== key) {
        const t = Math.tan(THREE.MathUtils.degToRad(this.fov) / 2), a = rw / rh; const d = new Float32Array(rw * rh * 3);
        for (let y = 0, i = 0; y < rh; y++) for (let x = 0; x < rw; x++, i += 3) { const px = ((x + 0.5) / rw * 2 - 1) * t * a, py = (1 - (y + 0.5) / rh * 2) * t, n = 1 / Math.hypot(px, py, 1); d[i] = px * n; d[i + 1] = py * n; d[i + 2] = -n; }
        this.dirs = d; this.dirsKey = key;
      }
      const e = this.cam.matrixWorld.elements; const d = this.dirs; const out = this.pctx.createImageData(rw, rh); const o = out.data;
      const P = this.pano, PW = this.panoW, PH = this.panoH, TWO = Math.PI * 2;
      for (let i = 0, j = 0, n = rw * rh; i < n; i++, j += 3) {
        const x = d[j], y = d[j + 1], z = d[j + 2];
        const wx = e[0] * x + e[4] * y + e[8] * z, wy = e[1] * x + e[5] * y + e[9] * z, wz = e[2] * x + e[6] * y + e[10] * z;
        // A-Frame の空（a-sky・rotation "0 -90 0"）と同じ写真の貼り方
        let u = Math.atan2(-wx, wz) / TWO; if (u < 0) u += 1;
        const v = Math.acos(Math.max(-1, Math.min(1, wy))) / Math.PI;
        const px = Math.min(PW - 1, (u * PW) | 0), py = Math.min(PH - 1, (v * PH) | 0); const k = (py * PW + px) * 4, m = i * 4;
        o[m] = P[k]; o[m + 1] = P[k + 1]; o[m + 2] = P[k + 2]; o[m + 3] = 255;
      }
      this.pctx.putImageData(out, 0, 0);
      ctx.imageSmoothingEnabled = true; ctx.drawImage(this.pc, 0, 0, cv.width, cv.height);
    }
    // ホットスポット：四すみを画面に写して、遠いものから描く
    const items = []; const v = new THREE.Vector3();
    this.root.updateMatrixWorld(true);
    this.root.traverse((ob) => {
      if (!ob.isMesh) return; let vis = true; for (let p = ob; p; p = p.parent) if (p.visible === false) { vis = false; break; }
      if (!vis) return;
      const gp = ob.geometry.parameters; const hw = gp.width / 2, hh = gp.height / 2;
      const pts = []; let behind = false; let dist = 0;
      for (const [lx, ly] of [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]]) {
        v.set(lx, ly, 0).applyMatrix4(ob.matrixWorld); dist += v.length();
        const vv = v.clone().applyMatrix4(this.cam.matrixWorldInverse); if (vv.z > -0.05) { behind = true; break; }
        v.project(this.cam); pts.push([(v.x + 1) / 2 * cv.width, (1 - v.y) / 2 * cv.height]);
      }
      if (behind) return;
      let hid = null; for (let p = ob; p; p = p.parent) if (p.el && p.el.dataset) { hid = Number(p.el.dataset.hid); break; }
      items.push({ ob, pts, dist, hid });
    });
    items.sort((a, b) => b.dist - a.dist);
    for (const it of items) {
      const u = it.ob.userData; const [a, b, c, d] = it.pts; const im = u.video ? null : this.img(u.src);
      ctx.save(); ctx.globalAlpha = u.opacity;
      ctx.beginPath();
      if (u.kind === "circle") { const cx = (a[0] + c[0]) / 2, cy = (a[1] + c[1]) / 2; for (let k = 0; k <= 32; k++) { const t = k / 32 * Math.PI * 2, s = (Math.cos(t) + 1) / 2, r = (Math.sin(t) + 1) / 2; const x = a[0] + (b[0] - a[0]) * s + (d[0] - a[0]) * r, y = a[1] + (b[1] - a[1]) * s + (d[1] - a[1]) * r; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } void cx; void cy; }
      else { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); }
      ctx.closePath();
      if (im) { ctx.save(); ctx.clip(); const iw = im.naturalWidth, ih = im.naturalHeight; drawTri(ctx, im, a, b, d, [0, 0], [iw, 0], [0, ih]); drawTri(ctx, im, b, c, d, [iw, 0], [iw, ih], [0, ih]); ctx.restore(); }
      else { ctx.fillStyle = u.video ? "rgba(13,91,71,.75)" : u.kind === "model" ? "rgba(29,158,117,.7)" : u.color; ctx.fill(); }
      ctx.globalAlpha = 1;
      if (it.hid === st.sel || st.multi.has(it.hid)) { ctx.lineWidth = 3 * dpr; ctx.strokeStyle = "#5DCAA5"; ctx.stroke(); }
      else if (!im) { ctx.lineWidth = 1 * dpr; ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.stroke(); }
      if (u.video || u.kind === "model") { ctx.fillStyle = "#fff"; ctx.font = `${12 * dpr}px sans-serif`; ctx.textAlign = "center"; ctx.fillText(u.video ? "動画" : "3Dモデル", (a[0] + c[0]) / 2, (a[1] + c[1]) / 2 + 4 * dpr); }
      ctx.restore();
    }
  },
};
// 写真を三角形に貼る（2D の絵の機能で、ゆがんだ四角に写真を貼るための昔ながらのやり方）
function drawTri(ctx, im, p0, p1, p2, t0, t1, t2) {
  ctx.save(); ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.closePath(); ctx.clip();
  const [u0, v0] = t0, [u1, v1] = t1, [u2, v2] = t2; const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0); if (!det) { ctx.restore(); return; }
  const a = ((p1[0] - p0[0]) * (v2 - v0) - (p2[0] - p0[0]) * (v1 - v0)) / det, b = ((p1[1] - p0[1]) * (v2 - v0) - (p2[1] - p0[1]) * (v1 - v0)) / det;
  const c = ((p2[0] - p0[0]) * (u1 - u0) - (p1[0] - p0[0]) * (u2 - u0)) / det, d = ((p2[1] - p0[1]) * (u1 - u0) - (p1[1] - p0[1]) * (u2 - u0)) / det;
  ctx.transform(a, b, c, d, p0[0] - a * u0 - c * v0, p0[1] - b * u0 - d * v0);
  ctx.drawImage(im, 0, 0); ctx.restore();
}
async function softOpen(sceneId, opt = {}) {
  soft.setup();
  if (opt.keepView && soft.pano) { soft.build(sceneId); soft.redraw(); renderList(); renderDet(); return; }   // 画像の表が届いたときは、ホットスポットだけ作り直す
  const old3d = $("seView").querySelector("a-scene"); if (old3d) old3d.style.display = "none";   // 3D の画面があれば隠すだけ（立ち上げ途中で消すと A-Frame がエラーを出すため）
  soft.yaw = THREE.MathUtils.degToRad(st.scene.rotate || 0); soft.pitch = THREE.MathUtils.degToRad(st.scene.pitch || 0);
  soft.build(sceneId);
  $("seMsg").hidden = false; $("seMsg").textContent = "空間の写真を読んでいます…";
  const turn = st.turn;
  try { await soft.loadPano(proxied(st.scene.image)); } catch (e) { if (turn === st.turn) $("seMsg").textContent = e.message; return; }
  if (turn !== st.turn) return;
  $("seMsg").hidden = true; $("seHint").hidden = false; updHint();
  soft.redraw(); renderList(); renderDet(); setTimeout(prefetchScenes, 300);
}


// ── 左下のメニュー（2026-12-17 田中さん「左下にメニューボタン、サイズ調整できるモーダル、メディアの格納、ホットスポットのグループ化」）
//   窓は右下のかどで大きさを変えられる。中は「選んだもの」（大きさ・グループ・保存）と「メディア」（空間の WordPress の画像・動画）
async function loadGroups(site) {
  try { const d = await api(`/api/space/groups?site=${encodeURIComponent(site)}`); if (st.site === site) { st.groups = d.items || []; renderMenu(); } } catch { st.groups = []; }
}
// 3D の表示で、選んでいるものに枠を出す（軽い表示は描くときに枠を付けている）
const _boxes = [];
function markSel() {
  if (st.soft) return;
  const scn = document.querySelector("#seView a-scene"); if (!scn || !scn.object3D) return;
  while (_boxes.length) { const b = _boxes.pop(); scn.object3D.remove(b); b.geometry && b.geometry.dispose(); }
  for (const id of st.multi.size ? st.multi : st.sel ? [st.sel] : []) { const w = st.wraps.get(id); if (!w) continue; const b = new THREE.BoxHelper(w.object3D, 0x5dcaa5); b.userData.id = id; scn.object3D.add(b); _boxes.push(b); }
}
setInterval(() => { for (const b of _boxes) b.update(); }, 120);   // 動かしている間も枠がついてくる
const mtab = () => (localStorage.getItem("seMenuTab") || "sel");
function renderMenu() {
  const box = $("seMenu"); if (!box || box.hidden) { updMenuBadge(); return; }
  for (const b of box.querySelectorAll("[data-mtab]")) b.classList.toggle("on", b.dataset.mtab === mtab());
  $("seMenuSel").hidden = mtab() !== "sel"; $("seMenuMedia").hidden = mtab() !== "media"; $("seMenuAdd").hidden = mtab() !== "add";
  // 新しく足すの欄は、場面が変わったときだけ描き直す（打ちかけの文字を消さないように）
  if (mtab() === "add") { renderAddList(); if (st.scene && SA.drawnFor !== `${st.site}|${st.scene.sceneId}`) saOpen(); }
  if (mtab() === "sel") renderMenuSel();
  updMenuBadge();
}
function updMenuBadge() {
  const n = new Set([...st.dirty.keys(), ...st.fields.keys()]).size; const b = $("seMenuBadge");
  if (b) { b.hidden = !n; b.textContent = n; }
}
function nameOf(id) { const h = st.data?.hotspots.find((x) => x.id === id); return h ? h.title : `#${id}`; }
const _ic = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  left: _ic('<path d="M15 5l-7 7 7 7"/>'), right: _ic('<path d="M9 5l7 7-7 7"/>'), up: _ic('<path d="M5 15l7-7 7 7"/>'), down: _ic('<path d="M5 9l7 7 7-7"/>'),
  rl: _ic('<path d="M8 7l-4 5 4 5"/><path d="M4 12h9a7 7 0 0 1 7 7"/>'), rr: _ic('<path d="M16 7l4 5-4 5"/><path d="M20 12h-9a7 7 0 0 0-7 7"/>'),
  ru: _ic('<path d="M7 8l5-4 5 4"/><path d="M12 4v9a7 7 0 0 0 7 7"/>'), rd: _ic('<path d="M7 16l5 4 5-4"/><path d="M12 20v-9a7 7 0 0 1 7-7"/>'),
  ccw: _ic('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4.2h4.2"/>'), cw: _ic('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.2h-4.2"/>'),
};
function renderMenuSel() {
  const ids = [...(st.multi.size ? st.multi : st.sel ? [st.sel] : [])];
  const n = new Set([...st.dirty.keys(), ...st.fields.keys()]).size;
  const sceneGroups = (st.groups || []).filter((g) => !g.scene_id || !st.scene || g.scene_id === st.scene.sceneId);
  const g = ids.length ? groupOf(ids[0]) : null;
  const sc = ids.length ? Math.round((st.dirty.get(ids[0])?.s || 1) * 100) : 100;
  $("seMenuSel").innerHTML = `
    <div class="sm-h">選んでいるもの</div>
    ${ids.length ? `<div class="sm-chips">${ids.slice(0, 8).map((id) => `<span>${esc(nameOf(id))}</span>`).join("")}${ids.length > 8 ? `<span>ほか${ids.length - 8}件</span>` : ""}</div>` : `<div class="sm-empty">空間の中でホットスポットを押すと選べます。Shift を押しながら押すと、いくつも選べます</div>`}
    ${ids.length === 1 ? contentBox(st.data.hotspots.find((x) => x.id === ids[0])) : ""}
    <div class="sm-h">この場面のホットスポット（チェックで選ぶ）</div>
    <div class="sm-list">${hotsOf(st.scene ? st.scene.sceneId : "").map((h) => `<label class="${ids.includes(h.id) ? "on" : ""}"><input type="checkbox" data-pick="${h.id}" ${ids.includes(h.id) ? "checked" : ""} /><span class="se-type">${esc(TYPE_JA[h.acf?.type] || h.acf?.type || "-")}</span><span class="t">${esc(h.title || h.acf?.["hotspot-id"] || h.id)}</span>${groupOf(h.id) ? `<small>${esc(groupOf(h.id).name || "グループ")}</small>` : ""}${st.dirty.has(h.id) || st.fields.has(h.id) ? '<i class="se-dirty" title="直した（まだ保存していない）"></i>' : ""}<button type="button" class="sm-ib" data-hide="${h.id}" title="お客様の空間に出さない（非表示。消さないので、いつでも戻せる）"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button><button type="button" class="sm-ib del" data-del="${h.id}" title="削除（WordPress のゴミ箱へ）"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M10 7V4h4v3"/></svg></button></label>`).join("") || '<div class="sm-empty">この場面にはホットスポットがありません</div>'}
    ${(st.drafts || []).filter((h) => String(h.acf?.["put-scene-id"] || "") === String(st.scene ? st.scene.sceneId : "")).map((h) => `<label class="off" title="非表示（お客様の空間に出ていない）"><span class="se-type">${esc(TYPE_JA[h.acf?.type] || h.acf?.type || "-")}</span><span class="t">${esc(txtS(h.title) || h.acf?.["hotspot-id"] || h.id)}</span><small class="sm-off">非表示</small><button type="button" class="sm-ib" data-show="${h.id}" title="お客様の空間に出す（表示に戻す）"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6"/></svg></button><button type="button" class="sm-ib del" data-del="${h.id}" data-draft="1" title="削除（WordPress のゴミ箱へ）"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 7h14M10 11v6M14 11v6M7 7l1 12h8l1-12M10 7V4h4v3"/></svg></button></label>`).join("")}</div>
    ${ids.length ? `<div class="sm-hint">位置・向き・大きさは、空間の中のつまみで直せます。キーボードなら、矢印で動かす／Shift＋←→でその場で回す・↑↓で前後／Shift＋Z＋矢印で向きを変える</div>
      <div class="sm-h">グループ</div>
      ${g ? `<div class="sm-row"><span>「${esc(g.name || "グループ")}」（${g.ids.length}件）。どれかをつかむと、全部が一緒に動きます</span><button type="button" class="se-btn ghost" data-ungroup="${g.id}">グループを外す</button></div>`
        : ids.length >= 2 ? `<div class="sm-row"><input id="seGroupName" placeholder="グループの名前（なくてもよい）" /><button type="button" class="se-btn" id="seMakeGroup">グループにする</button></div>`
        : `<div class="sm-empty">Shift を押しながら、画像・動画・ボタンを選ぶと、グループにできます</div>`}
      <div class="sm-row"><button type="button" class="se-btn ghost" id="seMenuUndoSel">選んだものの直しをやめる</button></div>` : ""}
    ${sceneGroups.length ? `<div class="sm-h">この場面のグループ</div><div class="sm-groups">${sceneGroups.map((x) => `<button type="button" data-pickgroup="${x.id}">${esc(x.name || "グループ")}<small>${x.ids.length}件</small></button>`).join("")}</div>` : ""}
`;
  if (document.getElementById("seMenuMd")) miLoad(Number(document.getElementById("seMenuMd").dataset.id));
}
// 下の保存の帯だけを書き直す（位置や角度のボタンを押している間も、件数がすぐ変わるように）
function updMenuFoot() {
  updSave();   // 保存は左上のボタン（2026-12-17 田中さん「保存は左上に移設してほしい」）
  const f = $("seMenuSel") && $("seMenuSel").querySelector(".sm-foot"); if (!f) return;
  const n = new Set([...st.dirty.keys(), ...st.fields.keys()]).size;
  f.innerHTML = `<span>${n ? `保存していない直し：${n}件` : "保存していない直しはありません"}</span><button type="button" class="se-btn" id="seMenuSave" ${n && st.canSave ? "" : "disabled"}>保存${n ? `（${n}件）` : ""}</button>`;
}
async function renderMenuMedia(force) {
  const box = $("seMenuMediaList"); if (!st.site) { box.innerHTML = `<div class="sm-empty">上で会社（空間）を選んでください</div>`; return; }
  if (!force && box.dataset.site === st.site) return;
  box.dataset.site = st.site; box.innerHTML = `<div class="sm-empty">読んでいます…</div>`;
  try {
    const r = await fetch(`${st.site}/wp-json/wp/v2/media?per_page=60&_fields=id,source_url,media_type,mime_type,title,media_details`);
    const items = r.ok ? await r.json() : [];
    if (!items.length) { box.innerHTML = `<div class="sm-empty">まだメディアがありません。上から足してください</div>`; return; }
    box.innerHTML = items.map((m) => {
      const th = m.media_type === "image" ? (m.media_details?.sizes?.medium?.source_url || m.media_details?.sizes?.thumbnail?.source_url || m.source_url) : "";
      const vid = m.media_type !== "image" && /^video\//.test(m.mime_type || "");
      return `<div class="sm-media" draggable="${m.media_type === "image" || vid ? "true" : "false"}" data-id="${m.id}" data-url="${esc(m.source_url)}" data-kind="${esc(m.media_type === "image" ? "image" : vid ? "video" : "file")}" data-w="${Number(m.media_details?.width) || ""}" data-h="${Number(m.media_details?.height) || ""}" data-name="${esc(((m.title && m.title.rendered) || "").replace(/&amp;/g, "&").slice(0, 40))}" title="${m.media_type === "image" || vid ? "つかんで空間に落とすと置けます（パネルの上に落とすと、そのパネルの画像を替えます）" : ""}">
        <div class="sm-th">${th ? `<img loading="lazy" src="${esc(proxied(th))}" alt="" />` : `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/></svg>`}</div>
        <div class="sm-mt">${esc((m.title && m.title.rendered) || "").replace(/&amp;/g, "&").slice(0, 40)}</div>
        <div class="sm-ma"><button type="button" data-mcopy title="アドレスをコピー">コピー</button>${m.media_type === "image" ? `<button type="button" data-muse title="選んでいるパネルの画像にする">パネルに使う</button>` : ""}</div></div>`;
    }).join("");
  } catch { box.innerHTML = `<div class="sm-empty">メディアを読めませんでした</div>`; }
}
async function uploadMedia(files) {
  if (!st.site) return; const list = [...files]; if (!list.length) return;
  const msg = $("seMediaMsg");
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (f.size > 20 * 1024 * 1024) { msg.textContent = `${f.name} は 20MB を超えているので上げられません`; continue; }
    msg.textContent = `上げています…（${i + 1}/${list.length}）${f.name}`;
    try { const fd = new FormData(); fd.append("site", st.site); fd.append("file", f); await api("/api/space/media", { method: "POST", body: fd }); }
    catch (e) { msg.textContent = `上げられませんでした：${e.message}`; return; }
  }
  msg.textContent = `${list.length}件を空間のメディアに入れました`;
  renderMenuMedia(true);
}
// メニューの窓の位置と大きさ（3D の枠の中での左上・幅・高さ）。動かした・変えたものはこのブラウザに覚える
function menuRect(r) {
  const box = $("seMenu"), V = $("seView").getBoundingClientRect(); const M = 4;
  const w = Math.max(280, Math.min(r.w, V.width - M * 2)), h = Math.max(220, Math.min(r.h, V.height - M * 2));
  const x = Math.max(M, Math.min(r.x, V.width - w - M)), y = Math.max(M, Math.min(r.y, V.height - h - M));
  Object.assign(box.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px", bottom: "auto", right: "auto" });
  return { x, y, w, h };
}
function menuPlace() {
  const V = $("seView").getBoundingClientRect(); let r = null;
  try { r = JSON.parse(localStorage.getItem("seMenuRect") || "null"); } catch {}
  if (!r) r = { w: 380, h: 460, x: 12, y: 56 };   // メニューのボタンが左上になったので、窓も左上に出す
  menuRect(r);
}
(() => {
  // つかむ：上の帯で動かす、4つのかどで大きさを変える（マウスでも指でも）
  let g = null;
  const box = $("seMenu");
  const start = (e, mode) => {
    const p = e.touches ? e.touches[0] : e; const V = $("seView").getBoundingClientRect(); const b = box.getBoundingClientRect();
    g = { mode, sx: p.clientX, sy: p.clientY, r: { x: b.left - V.left, y: b.top - V.top, w: b.width, h: b.height } };
    box.classList.add("moving"); e.preventDefault(); e.stopPropagation();
  };
  $("seMenuTop").addEventListener("mousedown", (e) => { if (!e.target.closest("button")) start(e, "move"); });
  $("seMenuTop").addEventListener("touchstart", (e) => { if (!e.target.closest("button")) start(e, "move"); }, { passive: false });
  for (const h of box.querySelectorAll(".sm-rz")) { h.addEventListener("mousedown", (e) => start(e, h.dataset.c)); h.addEventListener("touchstart", (e) => start(e, h.dataset.c), { passive: false }); }
  const move = (e) => {
    if (!g) return; const p = e.touches ? e.touches[0] : e; const dx = p.clientX - g.sx, dy = p.clientY - g.sy; const r = { ...g.r };
    if (g.mode === "move") { r.x += dx; r.y += dy; }
    else {
      if (g.mode.includes("e")) r.w = g.r.w + dx;
      if (g.mode.includes("s")) r.h = g.r.h + dy;
      if (g.mode.includes("w")) { r.w = Math.max(280, g.r.w - dx); r.x = g.r.x + (g.r.w - r.w); }
      if (g.mode.includes("n")) { r.h = Math.max(220, g.r.h - dy); r.y = g.r.y + (g.r.h - r.h); }
    }
    g.last = menuRect(r); if (e.cancelable) e.preventDefault();
  };
  const end = () => { if (!g) return; box.classList.remove("moving"); if (g.last) try { localStorage.setItem("seMenuRect", JSON.stringify(g.last)); } catch {} g = null; };
  window.addEventListener("mousemove", move); window.addEventListener("touchmove", move, { passive: false });
  window.addEventListener("mouseup", end); window.addEventListener("touchend", end);
  window.addEventListener("resize", () => { if (!box.hidden) { const b = box.getBoundingClientRect(), V = $("seView").getBoundingClientRect(); menuRect({ x: b.left - V.left, y: b.top - V.top, w: b.width, h: b.height }); } });
})();
function toggleMenu(open) {
  const box = $("seMenu"); box.hidden = open === undefined ? !box.hidden : !open;
  if (!box.hidden) menuPlace();
  $("seMenuBtn").classList.toggle("on", !box.hidden);
  if (!box.hidden) { renderMenu(); if (mtab() === "media") renderMenuMedia(); }
}
$("seMenuBtn").addEventListener("click", () => toggleMenu());
$("seMenu").addEventListener("click", async (e) => {
  const t = e.target.closest("button, [data-mtab]"); if (!t) return;
  if (t.dataset.mtab) { try { localStorage.setItem("seMenuTab", t.dataset.mtab); } catch {} renderMenu(); if (t.dataset.mtab === "media") renderMenuMedia(); return; }
  if (t.id === "seMenuClose") return toggleMenu(false);
  if (t.dataset.gmode) { setGMode(t.dataset.gmode); return; }
  const ids = [...(st.multi.size ? st.multi : st.sel ? [st.sel] : [])];
  if (t.dataset.msc) { for (const id of ids) { const cur = st.dirty.get(id) || { q: new THREE.Quaternion(), s: 1 }; st.dirty.set(id, { ...cur, q: cur.q, s: Math.max(0.2, Math.min(5, cur.s * Number(t.dataset.msc))) }); applyDirty(id); } updSave(); renderMenu(); return; }
  if (t.id === "seMakeGroup") {
    try { const d = await api("/api/space/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, scene: st.scene && st.scene.sceneId, name: ($("seGroupName").value || "").trim(), ids }) }); if (d.item) st.groups.push(d.item); renderMenu(); }
    catch (err) { alert(err.message); }
    return;
  }
  if (t.dataset.ungroup) { try { await api(`/api/space/groups/${t.dataset.ungroup}?site=${encodeURIComponent(st.site)}`, { method: "DELETE" }); st.groups = st.groups.filter((g) => String(g.id) !== t.dataset.ungroup); renderMenu(); } catch (err) { alert(err.message); } return; }
  if (t.dataset.pickgroup) { const g = st.groups.find((x) => String(x.id) === t.dataset.pickgroup); if (g) { st.multi = new Set(g.ids.filter((x) => st.wraps.has(x))); select([...st.multi][0] || null); } return; }
  if (t.id === "seMenuUndoSel") { for (const id of ids) { st.dirty.delete(id); st.fields.delete(id); st.imgOver.delete(id); applyDirty(id); } updSave(); renderMenu(); if (st.scene) openScene(st.scene.sceneId, { keepView: true }); return; }
  if (t.id === "seMenuSave") { await saveAll(); renderMenu(); return; }
  if (t.id === "seMediaPick") { $("seMediaFile").click(); return; }
  if (t.hasAttribute("data-mcopy")) { const u = t.closest(".sm-media").dataset.url; try { await navigator.clipboard.writeText(u); t.textContent = "コピーしました"; setTimeout(() => (t.textContent = "コピー"), 1500); } catch {} return; }
  if (t.hasAttribute("data-muse")) {
    const u = t.closest(".sm-media").dataset.url; const id = st.sel; const h = id && st.data.hotspots.find((x) => x.id === id);
    if (!h || h.acf?.type !== "panel") { $("seMediaMsg").textContent = "先に、空間の中で画像を替えたいパネルを1つ押して選んでください"; return; }
    const f = st.fields.get(id) || { acf: {} }; f.imgPick = u; st.fields.set(id, f); st.imgOver.set(id, u);
    $("seMediaMsg").textContent = `「${h.title}」の画像を替えました（まだ保存していません。「選んだもの」の保存で、お客様の空間に出ます）`;
    updSave(); updMenuBadge(); openScene(st.scene.sceneId, { keepView: true });
  }
});
(() => {
  let t1 = 0, t2 = 0;
  const stop = () => { clearTimeout(t1); clearInterval(t2); };
  const go = (b) => nudge(b.dataset.nudge, b.dataset.ax || "", Number(b.dataset.amt));
  $("seMenu").addEventListener("pointerdown", (e) => { const b = e.target.closest("[data-nudge]"); if (!b) return; e.preventDefault(); go(b); stop(); t1 = setTimeout(() => { t2 = setInterval(() => go(b), 70); }, 350); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel", "blur"]) window.addEventListener(ev, stop);
})();
$("seMediaFile").addEventListener("change", (e) => { uploadMedia(e.target.files); e.target.value = ""; });
// 一覧のチェック：選ぶものを足す・外す
$("seMenu").addEventListener("change", (e) => {
  const c = e.target.closest("[data-pick]"); if (!c) return;
  const id = Number(c.dataset.pick); if (st.sel && !st.multi.size) st.multi.add(st.sel);
  if (c.checked) { st.multi.add(id); select(id); } else { st.multi.delete(id); select(st.sel === id ? [...st.multi][0] || null : st.sel); }
});
// ===== 選んだホットスポットの「中身」を直す（2026-12-20 田中さん「ホットスポットをクリックしてメニューを押したら、その内容を変更できるように。
//   移動的なことは全て画面上でできるからいらない。画像は差し替え・リンク、モーダルはテキスト・リンク・中身・中のサイズ、動画も3Dも差し替え」）。
//   位置・向き・大きさのボタンはメニューから外し、種類ごとに直せる中身だけを出す
const fileName = (u) => { try { return decodeURIComponent(String(u || "").split("?")[0].split("/").pop()); } catch { return String(u || "").split("/").pop(); } };
const acfUrl = (v) => (v && typeof v === "object" ? v.url || "" : typeof v === "string" ? v : "");
function contentBox(h) {
  if (!h) return "";
  const t = h.acf?.type || ""; const f = st.fields.get(h.id) || {};
  const head = `<div class="sm-h sm-ch">中身を直す<span class="se-type">${esc(TYPE_JA[t] || t || "-")}</span></div>`;
  const btnT = `<div class="sm-h">ボタンの文字（空間に出る青い帯）</div><textarea id="seBtnText" rows="2" class="sm-text" placeholder="例：イベント開催！！">${esc(btnText(h))}</textarea>`;
  const svg = (d) => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const IC_REP = svg('<path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/>');
  const IC_VID = svg('<rect x="3" y="6" width="13" height="12" rx="3"/><path d="M16 10l5-3v10l-5-3z"/>');
  const IC_IMG = svg('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>');
  const acts = (btns) => `<div class="sm-acts">${btns.join("")}</div>`;
  const repBtn = (kind, label) => `<button type="button" class="se-btn" data-mrep="${kind}">${IC_REP}${label}</button>`;
  const cvBtn = (to, label) => `<button type="button" class="se-btn ghost" data-mconv="${to}" title="${to === "video" ? "この枠を、同じ場所・同じ大きさのまま動画に変えます" : "この枠を、同じ場所・同じ大きさのまま画像に変えます"}">${to === "video" ? IC_VID : IC_IMG}${label}</button>`;
  const name = (u) => `<div class="sm-pvnm">${esc(fileName(u) || "（まだありません）")}</div>`;
  // 選んだものを、そのまま上に大きく見せる（2026-12-20 田中さん「選択したものがプレビュー表示される感じで」）
  if (t === "panel") {
    const u = st.imgOver.get(h.id) || acfUrl(h.acf?.["panel-img"]);
    return head + `<div class="sm-pv">${u ? `<img src="${esc(proxied(u))}" alt="">` : `<div class="sm-pvnone">画像がありません</div>`}</div>` + name(u)
      + acts([repBtn("image", "画像を差し替える"), cvBtn("video", "動画に変える")]) + linkBox(h);
  }
  if (t === "video") {
    const u = f.vidPick || acfUrl(h.acf?.video_file);
    return head + `<div class="sm-pv">${u ? `<video src="${esc(proxied(u))}" poster="${esc(videoThumb(u))}" controls muted playsinline preload="metadata"></video>` : `<div class="sm-pvnone">動画がありません</div>`}</div>` + name(u)
      + acts([repBtn("video", "動画を差し替える"), cvBtn("image", "画像に変える")]);
  }
  if (t === "modal") {
    // 窓の中身を、この場で文も画像も直せるようにする（2026-12-20 田中さん「モーダルはテキストとかも追加できるんだから、画像だけでなく、画像とテキストを修正できる画面に」）
    return head + `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ")) || "（ボタンの文字なし）"}</div></div>` + btnT
      + `<div class="sm-h">押したときに開く窓の中身</div><div id="seMenuMd" class="mi" data-id="${h.id}"><div class="sm-empty">読み込んでいます…</div></div>`;
  }
  if (t === "link") return head + `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ")) || "（ボタンの文字なし）"}</div></div>` + btnT + linkBox(h);
  if (t === "move") {
    // 移動先の場面と、着いたときの向きも直せるようにする（2026-12-20 田中さん「移動先もエディタで変えられるようにして」）
    const toId = String(curVal(h, "move-secne-id") || ""); const to = st.data.scenes?.find?.((x) => x.sceneId === toId);
    const rot = Number(curVal(h, "move-rotate")) || 0;
    const opts = [...st.data.scenes].sort(sceneCmp).map((x) => `<option value="${esc(x.sceneId)}"${x.sceneId === toId ? " selected" : ""}>${esc(x.title)}${st.scene && x.sceneId === st.scene.sceneId ? "（いまの場面）" : ""}</option>`).join("");
    return head + `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ")) || "（ボタンの文字なし）"}</div><div class="sm-pvbody">移動先：${esc(to?.title || toId || "（まだ決まっていません）")}</div></div>` + btnT
      + `<div class="sm-h">移動先の場面</div><div class="sm-mvto"><select id="seMoveTo" class="sm-text">${toId && !to ? `<option value="${esc(toId)}" selected>${esc(toId)}（見つからない場面）</option>` : ""}${!toId ? '<option value="" selected>選んでください</option>' : ""}${opts}</select>
        <button type="button" class="sm-lk" id="seMoveGo" title="移動先の場面をエディタで開く" ${to ? "" : "disabled"}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></div>
      <div class="sm-h">着いたときに向く角度</div><div class="mi-sz"><input type="range" min="-180" max="180" step="5" value="${Math.max(-180, Math.min(180, rot))}" id="seMoveRot"><b class="mi-wv" id="seMoveRotV">${rot}°</b></div>
      <div class="sm-hint">保存すると、本番の空間でこのボタンを押したときに、選んだ場面へ移ります</div>`;
  }
  if (t === "glb") { const u = f.glbPick || acfUrl(h.acf?.["file-glb"]); return head + `<div class="sm-pv">${u ? `<img src="${esc(modelBadge(u))}" alt="">` : `<div class="sm-pvnone">3Dがありません</div>`}</div>` + name(u) + acts([repBtn("glb", "3Dを差し替える")]) + (f.glbPick ? `<div class="sm-hint">保存すると、空間の3Dが替わります</div>` : ""); }
  return head + `<div class="sm-empty">この種類は、ここでは直せません</div>`;
}
// 窓（モーダル）の中の画像・動画の大きさを、まとめて変える（2026-12-20 田中さん「モーダルの中の表示サイズを変更できるようにしたい」）。
//   窓の中の画像・動画・YouTube の横幅を、窓の幅の％でそろえる（100％＝窓いっぱい）。元の HTML の中身や属性はそのままにして、
//   大きさ（style の width）だけを書きかえる。保存で本番に入る。1つずつ変えたいときは「窓の中身を直す」の中で選べる
const MD_SIZES = [25, 33, 50, 75, 100, 120, 150, 200];
function mdMediaEls(doc) { return [...doc.body.firstChild.querySelectorAll("img, video, iframe")].filter((el) => el.tagName !== "IFRAME" || ytId(el.getAttribute("src"))); }
function mdCurWidth(html) {
  const d = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html"); const els = mdMediaEls(d); if (!els.length) return null;
  const ws = els.map((el) => { const m = String(el.getAttribute("style") || "").match(/(?:^|;)\s*width:\s*(\d+)%/); return m ? Number(m[1]) : 100; });
  return ws.every((w) => w === ws[0]) ? ws[0] : 0;   // 0＝ばらばら
}
function mdSetWidth(html, W) {
  const d = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  for (const el of mdMediaEls(d)) {
    let st0 = String(el.getAttribute("style") || "").replace(/(^|;)\s*(width|max-width|height|aspect-ratio)\s*:[^;]*/gi, "").replace(/^;+|;+$/g, "").trim();
    if (W !== 100) st0 = `width:${W}%;` + (W > 100 ? "max-width:none;" : "") + (el.tagName === "IFRAME" ? "aspect-ratio:16/9;height:auto" : "height:auto") + (st0 ? ";" + st0 : "");
    else if (el.tagName === "VIDEO") st0 = "width:100%" + (st0 ? ";" + st0 : "");
    if (st0) el.setAttribute("style", st0); else el.removeAttribute("style");
    // 小さくしたときは真ん中に寄せる（画像・YouTube は段落の中にあるので、段落を真ん中寄せにする）
    const p = el.closest("p"); if (p && p.parentElement === d.body.firstChild) { let ps = String(p.getAttribute("style") || "").replace(/(^|;)\s*text-align\s*:[^;]*/gi, "").replace(/^;+|;+$/g, "").trim(); if (W < 100) ps = "text-align:center" + (ps ? ";" + ps : ""); if (ps) p.setAttribute("style", ps); else p.removeAttribute("style"); }
  }
  return d.body.firstChild.innerHTML;
}
// ===== 窓の中身を、メニューの中でそのまま直す（2026-12-20 田中さん「画像とテキストを修正できる画面になって欲しい」「100%,120%とか200%までいけるように」）
//   窓の見え方に近い形で段を並べ、文はその場で打ちかえ、画像・動画はその場で差し替え・大きさ（25〜200％）・リンクを変える。
//   直すたびに「保存していない直し」に入り、上の「保存」で本番に入る。HTML で直したいときは「大きな画面で直す」
const MI = { raw: new Map(), t: 0 };
async function miLoad(id) {
  const box = document.getElementById("seMenuMd"); if (!box) return;
  const h = st.data.hotspots.find((x) => x.id === id); if (!h) return;
  const f = st.fields.get(id); let src;
  if (f && f.acf && Object.prototype.hasOwnProperty.call(f.acf, "hotspot-edit")) src = String(f.acf["hotspot-edit"] || "");
  else {
    src = MI.raw.get(id);
    // まだ直していなければ、WordPress に入っているそのままの中身から（公開の読み出しは表示用に整えた形のため）
    if (src === undefined) { src = String(curVal(h, "hotspot-edit") || ""); try { const r = await api(`/api/space/hotspot/${id}/modal-raw?site=${encodeURIComponent(st.site)}`); if (r && r.found) src = r.html; } catch {} MI.raw.set(id, src); }
  }
  if (st.sel !== id || !document.getElementById("seMenuMd")) return;
  MD.id = id; MD.htmlMode = false; MD.src = MI.raw.get(id) ?? src;
  wDraw(src);
}
// ===== 窓の中身を、ワードのように直す（2026-12-20 田中さん「モーダルの編集画面はワードみたいな感じ。テキスト・画像・テキストのようにも。
//   画像の大きさは四角を引っ張って大きく小さく。テキストのフォントも変えられるとめちゃいい」）。
//   見たままの形で打てる紙（contenteditable）に窓の中身を出し、文はその場で打つ・飾る、画像は押して四隅をつまんで大きさを変える。
//   直すたびに「保存していない直し」に入り、上の「保存」で本番に入る。HTML で直したいときは「大きな画面で直す」
const W_FONTS = [["", "フォント（標準）"], ['"Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic",sans-serif', "ゴシック"], ['"Hiragino Mincho ProN","Noto Serif JP","Yu Mincho",serif', "明朝"], ['"Hiragino Maru Gothic ProN","M PLUS Rounded 1c","Kosugi Maru",sans-serif', "丸ゴシック"]];
const W_SIZES = [["0.85", "小さく"], ["1", "ふつう"], ["1.25", "大きく"], ["1.5", "もっと大きく"], ["2", "とても大きく"]];
const W = { range: null, img: null, t: 0 };
const wIc = (d, sw = 2.2) => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const W_IC = {
  al: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>', ac: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>', ar: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  ul: '<circle cx="5" cy="7" r="1.2"/><circle cx="5" cy="12" r="1.2"/><circle cx="5" cy="17" r="1.2"/><path d="M9 7h11M9 12h11M9 17h11"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  img: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>', vid: '<rect x="3" y="6" width="13" height="12" rx="3"/><path d="M16 10l5-3v10l-5-3z"/>',
  rep: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/>', del: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  clr: '<path d="M6 18L18 6M8 6h10M10 18H6"/>',
};
// 窓の中身 → 紙に出す形（画像・動画は kinbot を通して見せる。本番の HTML のアドレスはそのまま）
function wToDoc(html) {
  const d = new DOMParser().parseFromString(`<div>${mdClean(html)}</div>`, "text/html"); const root = d.body.firstChild;
  root.querySelectorAll("img, video, source").forEach((el) => { for (const a of ["src", "poster"]) { const v = el.getAttribute(a); if (v && /aticoti\.com\//i.test(v)) el.setAttribute(a, proxied(v)); } });
  root.querySelectorAll("video, iframe").forEach((el) => el.setAttribute("contenteditable", "false"));
  return root.innerHTML;
}
// 紙 → 窓の中身（見せるためのアドレス・印を外して、本番の形に戻す）
function wFromDoc(doc) {
  const c = doc.cloneNode(true);
  c.querySelectorAll("[contenteditable]").forEach((el) => el.removeAttribute("contenteditable"));
  c.querySelectorAll(".w-on").forEach((el) => el.classList.remove("w-on"));
  c.querySelectorAll("[class='']").forEach((el) => el.removeAttribute("class"));
  c.querySelectorAll("img, video, source").forEach((el) => { for (const a of ["src", "poster"]) { const v = el.getAttribute(a); if (v && v.startsWith("/api/space/img?")) el.setAttribute(a, new URLSearchParams(v.split("?")[1]).get("u") || v); } });
  c.querySelectorAll("a").forEach((a) => { if (!a.getAttribute("target")) a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener"); });
  c.querySelectorAll("div").forEach((el) => { if (!el.attributes.length) { const p = document.createElement("p"); p.innerHTML = el.innerHTML; el.replaceWith(p); } });   // 改行で出来た div は p にそろえる
  return mdClean(c.innerHTML).replace(/<p>\s*<\/p>/g, "<p>&nbsp;</p>").trim();
}
function wDraw(src) {
  const box = document.getElementById("seMenuMd"); if (!box) return;
  box.innerHTML = `<div class="w-bar" id="seWBar">
      <select id="seWFont" title="フォント">${W_FONTS.map(([v, l]) => `<option value='${v}'>${l}</option>`).join("")}</select>
      <select id="seWSize" title="文字の大きさ"><option value="">文字の大きさ</option>${W_SIZES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
      <span class="w-sep"></span>
      <button type="button" data-wc="bold" title="太字"><b>B</b></button><button type="button" data-wc="italic" title="斜め"><i>I</i></button><button type="button" data-wc="underline" title="下線"><u>U</u></button>
      <label class="w-color" title="文字の色"><span>A</span><input type="color" id="seWColor" value="#22332d"></label>
      <span class="w-sep"></span>
      <button type="button" data-wc="justifyLeft" title="左寄せ">${wIc(W_IC.al)}</button><button type="button" data-wc="justifyCenter" title="真ん中">${wIc(W_IC.ac)}</button><button type="button" data-wc="justifyRight" title="右寄せ">${wIc(W_IC.ar)}</button>
      <button type="button" data-wc="insertUnorderedList" title="箇条書き">${wIc(W_IC.ul)}</button>
      <button type="button" data-wl="1" title="選んだ文字にリンクを付ける">${wIc(W_IC.link)}</button>
      <button type="button" data-wc="removeFormat" title="飾りを外す">${wIc(W_IC.clr)}</button>
      <span class="w-sep"></span>
      <button type="button" class="w-ins" data-wi="image" title="カーソルの場所に画像を入れる">${wIc(W_IC.img)}画像</button><button type="button" class="w-ins" data-wi="video" title="カーソルの場所に動画を入れる">${wIc(W_IC.vid)}動画</button>
    </div>
    <div class="w-linkrow" id="seWLink" hidden><input class="sm-text" id="seWLinkUrl" type="url" placeholder="https://…（選んだ文字・画像を押したときに開くページ）"><button type="button" class="se-btn" id="seWLinkOk">付ける</button><button type="button" class="se-btn ghost" id="seWLinkDel">外す</button></div>
    <div class="w-wrap" id="seWWrap">
      <div class="w-doc" id="seWDoc" contenteditable="true" spellcheck="false">${wToDoc(src) || "<p><br></p>"}</div>
      <div class="w-sel" id="seWSel" hidden><i data-wh="nw"></i><i data-wh="ne"></i><i data-wh="sw"></i><i data-wh="se"></i><b id="seWPct"></b></div>
      <div class="w-ibar" id="seWIBar" hidden>
        <button type="button" data-wia="left" title="左に寄せる">${wIc(W_IC.al)}</button><button type="button" data-wia="center" title="真ん中">${wIc(W_IC.ac)}</button><button type="button" data-wia="right" title="右に寄せる">${wIc(W_IC.ar)}</button>
        <span class="w-sep"></span><button type="button" data-wis="50">50%</button><button type="button" data-wis="100">100%</button>
        <span class="w-sep"></span><button type="button" data-wia="link" title="この画像を押したときに開くリンク">${wIc(W_IC.link)}</button><button type="button" data-wia="rep" title="差し替える">${wIc(W_IC.rep)}</button><button type="button" data-wia="del" class="del" title="この画像を消す">${wIc(W_IC.del)}</button>
      </div>
    </div>
    <div class="sm-hint">画像は押すと四隅のつまみで大きさを変えられます。文はそのまま打って、上のボタンで飾れます</div>
    <button type="button" class="se-btn ghost" id="seMdOpen" style="width:100%;margin-top:6px">大きな画面で直す（HTMLも）</button>`;
  try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch {}
}
function wDoc() { return document.getElementById("seWDoc"); }
function wCommit(now) {
  clearTimeout(W.t);
  const go = () => { const d = wDoc(); const id = MD.id; if (!d || !id || st.sel !== id) return; setField(id, "hotspot-edit", wFromDoc(d) || "\n"); updMenuBadge(); updMenuFoot(); };
  if (now) go(); else W.t = setTimeout(go, 350);
}
function wSaveRange() { const d = wDoc(); const sel = getSelection(); if (d && sel.rangeCount && d.contains(sel.getRangeAt(0).commonAncestorContainer)) W.range = sel.getRangeAt(0).cloneRange(); }
function wRestore() { const d = wDoc(); if (!d) return; d.focus(); const sel = getSelection(); sel.removeAllRanges(); if (W.range && d.contains(W.range.commonAncestorContainer)) sel.addRange(W.range); else { const r = document.createRange(); r.selectNodeContents(d); r.collapse(false); sel.addRange(r); } }
function wExec(cmd, val) { wRestore(); try { document.execCommand("styleWithCSS", false, true); } catch {} document.execCommand(cmd, false, val); wSaveRange(); wCommit(); wPlace(); }
// 選んだ画像の四角（つまみ）を画像に重ねる
function wPlace() {
  const S = $("seWSel"), B = $("seWIBar"), wrap = $("seWWrap"); if (!S || !wrap) return;
  const img = W.img; if (!img || !wDoc()?.contains(img)) { S.hidden = true; B.hidden = true; W.img = null; return; }
  const r = img.getBoundingClientRect(), w = wrap.getBoundingClientRect();
  Object.assign(S.style, { left: `${r.left - w.left + wrap.scrollLeft}px`, top: `${r.top - w.top + wrap.scrollTop}px`, width: `${r.width}px`, height: `${r.height}px` }); S.hidden = false;
  $("seWPct").textContent = `${wPct(img)}%`;
  // 画像の上に場所が無いときは、画像の下に出す（上の飾りのボタンと重ならないように）
  const top = r.top - w.top + wrap.scrollTop; const above = r.top - w.top >= 40;
  Object.assign(B.style, { left: `${Math.max(0, r.left - w.left + wrap.scrollLeft)}px`, top: `${above ? top - 36 : top + r.height + 6}px` }); B.hidden = false;
}
function wPct(img) { const m = String(img.getAttribute("style") || "").match(/(?:^|;)\s*width:\s*(\d+)%/); if (m) return Number(m[1]); const d = wDoc(); return d ? Math.round(img.getBoundingClientRect().width / (d.clientWidth - 24) * 100) : 100; }
function wSetPct(img, pct) {
  pct = Math.max(10, Math.min(200, Math.round(pct)));
  let st0 = String(img.getAttribute("style") || "").replace(/(^|;)\s*(width|max-width|height)\s*:[^;]*/gi, "").replace(/^;+|;+$/g, "").trim();
  st0 = `width:${pct}%;${pct > 100 ? "max-width:none;" : ""}height:auto` + (st0 ? ";" + st0 : ""); img.setAttribute("style", st0);
  img.removeAttribute("width"); img.removeAttribute("height");
}
function wAlignImg(img, how) {
  const p = img.closest("p, div, figure") && wDoc().contains(img.closest("p, div, figure")) && img.closest("p, div, figure") !== wDoc() ? img.closest("p, div, figure") : null;
  if (p) { p.style.textAlign = how; } else { const np = document.createElement("p"); np.style.textAlign = how; (img.closest("a") || img).replaceWith(np); np.appendChild(img.closest("a") || img); }
}
document.addEventListener("selectionchange", () => { if (document.activeElement === wDoc()) wSaveRange(); });
document.addEventListener("input", (e) => { if (e.target === wDoc()) { wCommit(); wPlace(); } });
document.addEventListener("paste", (e) => {
  if (!wDoc() || !wDoc().contains(e.target)) return;
  // よそからの貼り付けは、文字だけにする（ほかのページの飾りや大きさが混ざらないように）
  const t = e.clipboardData && e.clipboardData.getData("text/plain"); if (t == null) return; e.preventDefault();
  document.execCommand("insertText", false, t);
});
document.addEventListener("click", async (e) => {
  const box = document.getElementById("seMenuMd"); if (!box || !box.contains(e.target)) return;
  const d = wDoc();
  // 紙の中の画像を押した → 選ぶ（四隅のつまみを出す）
  if (d && d.contains(e.target)) { const im = e.target.closest("img"); if (im) { e.preventDefault(); W.img = im; wPlace(); return; } if (W.img) { W.img = null; wPlace(); } return; }
  const c = e.target.closest("[data-wc]"); if (c) { wExec(c.dataset.wc); return; }
  if (e.target.closest("[data-wl]")) { wSaveRange(); const L = $("seWLink"); L.hidden = !L.hidden; const a = W.range && (W.range.startContainer.parentElement || {}).closest?.("a"); $("seWLinkUrl").value = a ? a.getAttribute("href") || "" : ""; if (!L.hidden) $("seWLinkUrl").focus(); return; }
  if (e.target.id === "seWLinkOk" || e.target.id === "seWLinkDel") {
    const url = String($("seWLinkUrl").value || "").trim(); $("seWLink").hidden = true;
    if (W.linkImg && d.contains(W.linkImg)) {   // 画像のリンク
      const im = W.linkImg; W.linkImg = null; const a0 = im.closest("a");
      if (e.target.id === "seWLinkDel" || !url) { if (a0) a0.replaceWith(im); }
      else if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) { say("リンクは https:// から入れてください"); return; }
      else if (a0) a0.setAttribute("href", url); else { const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; im.replaceWith(a); a.appendChild(im); }
      wCommit(true); W.img = im; wPlace(); return;
    }
    if (e.target.id === "seWLinkDel" || !url) wExec("unlink");
    else if (!/^(https?:\/\/|mailto:|tel:)/i.test(url)) say("リンクは https:// から入れてください");
    else wExec("createLink", url);
    return;
  }
  const ins = e.target.closest("[data-wi]");
  if (ins) {
    wSaveRange(); const kind = ins.dataset.wi; const pick = await mpOpen(kind); if (!pick) return;
    const html = kind === "image" ? `<p><img class="alignnone" src="${esc(proxied(pick.url))}" alt="" style="width:100%;height:auto"></p>` : `<video src="${esc(proxied(pick.url))}" controls playsinline style="width:100%" contenteditable="false"></video><p><br></p>`;
    wRestore(); document.execCommand("insertHTML", false, html); wCommit(true); return;
  }
  const ia = e.target.closest("[data-wia],[data-wis]"); const im = W.img;
  if (ia && im && d.contains(im)) {
    if (ia.dataset.wis) { wSetPct(im, Number(ia.dataset.wis)); }
    else if (ia.dataset.wia === "del") { const p = im.closest("p"); (im.closest("a") || im).remove(); if (p && !p.textContent.trim() && !p.querySelector("img,video,iframe")) p.remove(); W.img = null; }
    else if (ia.dataset.wia === "rep") { const pick = await mpOpen("image"); if (!pick || !d.contains(im)) return; im.setAttribute("src", proxied(pick.url)); }
    else if (ia.dataset.wia === "link") { W.linkImg = im; $("seWLink").hidden = false; $("seWLinkUrl").value = im.closest("a")?.getAttribute("href") || ""; $("seWLinkUrl").focus(); return; }
    else wAlignImg(im, ia.dataset.wia);
    wCommit(true); setTimeout(wPlace, 30);
  }
});
document.addEventListener("change", (e) => {
  if (e.target.id === "seWFont") { const v = e.target.value; if (v) wExec("fontName", v); else wExec("removeFormat"); e.target.selectedIndex = 0; }
  else if (e.target.id === "seWSize") {
    const em = e.target.value; e.target.selectedIndex = 0; if (!em) return;
    // 大きさは「7」の印で包んでから、その印を em の大きさに置きかえる（ブラウザの文字の大きさの命令は 1〜7 の段階しかないため）
    wRestore(); try { document.execCommand("styleWithCSS", false, false); } catch {} document.execCommand("fontSize", false, "7");
    const d = wDoc(); const made = [];
    d.querySelectorAll('font[size="7"]').forEach((f) => { const sp = document.createElement("span"); sp.style.fontSize = `${em}em`; sp.innerHTML = f.innerHTML; f.replaceWith(sp); made.push(sp); });
    // 包みなおした文字を選んだままにする（続けてフォントや色を変えられるように）
    if (made.length) { const r = document.createRange(); r.setStartBefore(made[0]); r.setEndAfter(made[made.length - 1]); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    if (em === "1") made.forEach((sp) => sp.style.removeProperty("font-size"));
    wSaveRange(); wCommit();
  }
  else if (e.target.id === "seWColor") wExec("foreColor", e.target.value);
});
// 画像の四隅をつまんで、大きさを変える（横幅を、窓の幅の何％かで持つ。縦は横に合わせる）
document.addEventListener("pointerdown", (e) => {
  const h = e.target.closest("#seWSel [data-wh]"); if (!h || !W.img) return; e.preventDefault();
  const im = W.img, d = wDoc(); const x0 = e.clientX, w0 = im.getBoundingClientRect().width, full = Math.max(50, d.clientWidth - 24); const east = /e$/.test(h.dataset.wh);
  const mv = (ev) => { const w = w0 + (ev.clientX - x0) * (east ? 1 : -1); wSetPct(im, w / full * 100); wPlace(); };
  // 離したことを確実に受け取る（エディタのほかの部分が指を離す知らせを止めることがあるので、つまみに指を捕まえておき、先に受ける形で聞く）
  let done = false;
  const up = () => { if (done) return; done = true; for (const [t, f] of [["pointermove", mv], ["pointerup", up], ["pointercancel", up], ["mouseup", up]]) document.removeEventListener(t, f, true); h.removeEventListener("lostpointercapture", up); wCommit(true); };
  try { h.setPointerCapture(e.pointerId); } catch {}
  h.addEventListener("lostpointercapture", up);
  for (const [t, f] of [["pointermove", mv], ["pointerup", up], ["pointercancel", up], ["mouseup", up]]) document.addEventListener(t, f, true);
});
document.addEventListener("scroll", (e) => { if (W.img && e.target && e.target.contains && e.target.contains(wDoc())) wPlace(); }, true);
// 移動先の場面・着いたときの向き（メニューの「中身を直す」）
document.addEventListener("change", (e) => {
  if (!st.sel) return;
  if (e.target.id === "seMoveTo") { setField(st.sel, "move-secne-id", e.target.value); updMenuBadge(); updMenuFoot(); renderMenuSel(); const to = st.data.scenes.find((x) => x.sceneId === e.target.value); say(`移動先を「${to ? to.title : e.target.value}」にしました。上の「保存」で本番に入ります`); }
  else if (e.target.id === "seMoveRot") { setField(st.sel, "move-rotate", String(e.target.value)); updMenuBadge(); updMenuFoot(); }
});
document.addEventListener("input", (e) => { if (e.target.id === "seMoveRot" && $("seMoveRotV")) $("seMoveRotV").textContent = `${e.target.value}°`; });
document.addEventListener("click", (e) => { if (!e.target.closest("#seMoveGo") || !st.sel) return; const v = $("seMoveTo")?.value; if (v && st.data.scenes.some((x) => x.sceneId === v)) { $("seScene").value = v; openScene(v); } });
// ===== 場面の設定：最初に向く方向（2026-12-21 田中さん「設定ギアのアイコンを出して、そのシーンの最初の画角も編集できるようにしたい」）
//   場面（固定ページ）の default-rotate（度）。本番の空間は、場面を開いたときにこの向きを向く。
//   いま見ている向きをそのまま「最初の向き」にできる。保存はこの窓の「保存」で、すぐ本番に入る（前の値に戻すこともできる）
const camYawDeg = () => { if (st.soft) return THREE.MathUtils.radToDeg(soft.yaw || 0); const lc = lookCtl(); return lc ? THREE.MathUtils.radToDeg(lc.yawObject.rotation.y) : 0; };
const setCamYaw = (deg) => { const r = THREE.MathUtils.degToRad(deg); if (st.soft) { soft.yaw = r; soft.redraw(); return; } const lc = lookCtl(); if (lc) { lc.yawObject.rotation.y = r; lc.pitchObject.rotation.x = THREE.MathUtils.degToRad(GEAR.pval || 0); } };
//   上下の向き（度。＋が見上げる）（2026-12-21 田中さん「上下の向き（見上げる・見下ろす）も決められるようにしたい」）
const camPitchDeg = () => { if (st.soft) return THREE.MathUtils.radToDeg(soft.pitch || 0); const lc = lookCtl(); return lc ? THREE.MathUtils.radToDeg(lc.pitchObject.rotation.x) : 0; };
const setCamPitch = (deg) => { const r = THREE.MathUtils.degToRad(deg); if (st.soft) { soft.pitch = r; soft.redraw(); return; } const lc = lookCtl(); if (lc) lc.pitchObject.rotation.x = r; };
const norm180 = (d) => { let x = ((Math.round(d) % 360) + 360) % 360; if (x > 180) x -= 360; return x; };
const GEAR = { val: 0, prev: null, prevName: null, mapHide: null, hideList: null, hideSite: "", pval: 0, pprev: null };
function gearDraw() {
  const P = $("seGearPop"); if (!P || P.hidden || !st.scene) return;
  const cur = norm180(st.scene.rotate || 0);
  P.innerHTML = `<h4>場面の設定：${esc(st.scene.title)}</h4>
    <div>場面の名前</div>
    <div class="row"><input type="text" class="se-in" id="seGearName" maxlength="100" value="${esc(st.scene.title)}" style="flex:1;min-width:0"><button type="button" class="se-btn" id="seGearNameSave" disabled>名前を保存</button></div>
    ${GEAR.prevName !== null ? `<div class="row"><button type="button" class="se-btn ghost" id="seGearNameUndo">前の名前（${esc(GEAR.prevName)}）に戻す</button></div>` : ""}
    <label class="row" style="gap:6px;cursor:pointer"><input type="checkbox" id="seGearSceneHide" ${st.scene.hidden ? "checked" : ""} ${!st.canSave ? "disabled" : ""} />この場面を非表示にする（お客様は開けなくなります）</label>
    <div>最初に向く方向（いま：<b>${cur}°</b>）</div>
    <div class="row"><input type="range" min="-180" max="180" step="1" id="seGearRng" value="${GEAR.val}"><span class="val" id="seGearVal">${GEAR.val}°</span></div>
    <div>上下の向き（いま：<b>${norm180(st.scene.pitch || 0)}°</b>。＋は見上げる・－は見下ろす）</div>
    <div class="row"><input type="range" min="-60" max="60" step="1" id="seGearPRng" value="${GEAR.pval}"><span class="val" id="seGearPVal">${GEAR.pval}°</span></div>
    <div class="row"><button type="button" class="se-btn ghost" id="seGearHere">いま見ている向きにする</button></div>
    <div class="row"><button type="button" class="se-btn ghost" id="seGearCancel">やめる</button><button type="button" class="se-btn" id="seGearSave" ${(GEAR.val === cur && GEAR.pval === norm180(st.scene.pitch || 0)) || !st.canSave ? "disabled" : ""}>保存</button></div>
    ${GEAR.pprev !== null ? `<div class="row"><button type="button" class="se-btn ghost" id="seGearPUndo">前の上下の向き（${GEAR.pprev}°）に戻す</button></div>` : ""}
    ${GEAR.prev !== null ? `<div class="row"><button type="button" class="se-btn ghost" id="seGearUndo">前の向き（${GEAR.prev}°）に戻す</button></div>` : ""}
    <div class="row" style="border-top:1px solid #e6eeea;padding-top:10px;margin-top:10px"><button type="button" class="se-btn ghost" id="seIntroBtn" ${!st.canSave ? "disabled" : ""}>「ようこそ」の画面を変える</button></div>
    <div class="note">見回してちょうどいい向きにしてから「いま見ている向きにする」を押すと楽です。保存すると、すぐ本番の空間に入ります。</div>`;
}
function gearOpen() { const P = $("seGearPop"); if (!st.scene) return; P.hidden = !P.hidden; if (!P.hidden) { GEAR.val = norm180(st.scene.rotate || 0); GEAR.pval = norm180(st.scene.pitch || 0); GEAR.prev = null; GEAR.pprev = null; GEAR.prevName = null; gearDraw(); gearHideLoad(); } }
// 場面の名前を変える（2026-12-21 田中さん「エディターでシーンの名称変更はできるか？」）。
//   WordPress のページのタイトルだけを変える。場面の ID と URL は変わらないので、つながりはそのまま。上の場面の選択と間取り図の名前もすぐ直す
// サイトマップの一覧に出す・出さない（2026-12-21 田中さん「サイトマップのシーンの非表示もできるようにしたい」）。
//   本番の空間の仕掛け（場面の名前の差し替え）に、出さない場面を書いておく。押すとすぐ本番に入る
// 場面そのものを非表示にする・戻す（2026-12-21 田中さん「シーン自体非表示にできるような設定を増やしたい」）。
//   移動ボタン（この場面へ行くもの）を隠し、サイトマップから外し、ページを非公開にする。お客様の空間にすぐ入るので、確かめてから
async function gearSceneHide(on, force = false) {
  const sc = st.scene; if (!sc || !st.canSave) return;
  if (!force && !confirm(on ? `「${sc.title}」を非表示にします。\nこの場面へ行く移動ボタンも隠れ、サイトマップからも消え、お客様はこの場面を開けなくなります。\n（あとで戻せます）` : `「${sc.title}」を表示に戻します。隠した移動ボタンも元に戻ります。`)) { gearDraw(); return; }
  try {
    say(on ? "場面を非表示にしています…" : "場面を表示に戻しています…");
    const r = await fetch(`/api/space/scene/${sc.id}/hide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, hidden: on, force }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.used) { if (confirm(`${j.error}。\nそれでも非表示にしますか？`)) return gearSceneHide(on, true); gearDraw(); return; }
    if (!r.ok) throw new Error(j.error || `うまくいきませんでした（${r.status}）`);
    sc.hidden = on; GEAR.hideList = null;
    const o = [...($("seScene")?.options || [])].find((x) => x.value === sc.sceneId); if (o) o.textContent = `${on ? "［非表示］" : ""}${sc.title}（${hotsOf(sc.sceneId).length}）`;
    say(on ? `「${sc.title}」を非表示にしました（移動ボタン ${j.moves}個も隠しました）。本番の空間にも入っています` : `「${sc.title}」を表示に戻しました（移動ボタン ${j.moves}個も戻しました）`);
    gearHideLoad();
  } catch (err) { say(`切り替えられませんでした：${err.message}`); gearDraw(); }
}
async function gearHideLoad() {
  if (!st.scene) return;
  if (GEAR.hideSite !== st.site || !GEAR.hideList) {
    GEAR.mapHide = null; gearDraw();
    try { const r = await api(`/api/space/sitemap-hide?site=${encodeURIComponent(st.site)}`); GEAR.hideList = r.hide || []; GEAR.hideSite = st.site; } catch { GEAR.hideList = []; }
  }
  GEAR.mapHide = GEAR.hideList.includes(st.scene.sceneId); gearDraw();
}
async function gearHideSet(on) {
  if (!st.scene || !st.canSave) return;
  try {
    say(on ? "サイトマップの一覧から外しています…" : "サイトマップの一覧に戻しています…");
    const r = await api("/api/space/sitemap-hide", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, sceneId: st.scene.sceneId, hide: on }) });
    GEAR.hideList = r.hide || []; GEAR.mapHide = GEAR.hideList.includes(st.scene.sceneId);
    say(on ? `「${st.scene.title}」をサイトマップの一覧に出さないようにしました。本番の空間にも入っています` : `「${st.scene.title}」をサイトマップの一覧に戻しました`); gearDraw();
  } catch (err) { say(`切り替えられませんでした：${err.message}`); gearDraw(); }
}
async function gearNameSave(name) {
  if (!st.scene || !st.canSave) return; const sc = st.scene; const nm = String(name || "").trim(); const before = sc.title;
  if (!nm || nm === before) return;
  try {
    say("場面の名前を保存しています…");
    await api(`/api/space/scene/${sc.id}/title`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, title: nm }) });
    sc.title = nm; GEAR.prevName = before;
    const o = [...($("seScene")?.options || [])].find((x) => x.value === sc.sceneId); if (o) o.textContent = `${nm}（${hotsOf(sc.sceneId).length}）`;
    try { if (typeof FL !== "undefined" && FL.on) flDraw(); } catch {}
    say(`場面の名前を「${nm}」にしました。本番の空間にも入っています`); gearDraw();
  } catch (err) { say(`名前を保存できませんでした：${err.message}`); }
}
async function gearPitchSave(v) {
  const sc = st.scene; if (!sc || !st.canSave) return;
  const before = norm180(sc.pitch || 0);
  const r = await api(`/api/space/scene/${sc.id}/pitch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, deg: v }) });
  sc.pitch = r.deg; if (before !== r.deg) GEAR.pprev = before;
  return r;
}
async function gearSave(v) {
  if (!st.scene || !st.canSave) return; const sc = st.scene; const before = norm180(sc.rotate || 0);
  try {
    say("最初の向きを保存しています…");
    const msgs = [];
    if (v !== before) { await api(`/api/space/scene/${sc.id}/rotate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, rotate: v }) }); sc.rotate = v; GEAR.prev = before; msgs.push(`左右 ${v}°`); }
    GEAR.val = v;
    if (GEAR.pval !== norm180(sc.pitch || 0)) { await gearPitchSave(GEAR.pval); msgs.push(`上下 ${GEAR.pval}°`); }   // 上下の向きも一緒に（2026-12-21）
    say(`「${sc.title}」の最初の向きを ${msgs.join("・") || "そのまま"} にしました。本番の空間にも入っています`); gearDraw();
  } catch (err) { say(`保存できませんでした：${err.message}`); }
}
// ===== 最初の「ようこそ」の画面の画像を替える（2026-12-24 田中さん「エディターでここの画像を変えられるようにしてほしい」）=====
//   元の画像は、ロゴ・「ようこそ ○○へ」の文字・「入室」のボタンの絵が1枚になっている。ロゴだけの画像に替えると文字もボタンも消えるので、下に一緒に出せるようにする
async function introOpen() {
  const site = st.site; if (!site || !st.canSave) return;
  document.getElementById("seIntro")?.remove(); $("seGearPop").hidden = true;
  const bg = document.createElement("div"); bg.id = "seIntro"; bg.className = "se-md";
  bg.innerHTML = '<div class="se-md-box si-box" role="dialog" aria-modal="true"><div class="se-md-hd"><div class="se-md-ttl">「ようこそ」の画面</div></div><div class="se-md-body">読み込んでいます…</div></div>';
  ovRoot().appendChild(bg); const close = () => bg.remove();
  bg.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") close(); });
  let d; try { d = await api(`/api/space/intro?site=${encodeURIComponent(site)}`); } catch (e) { close(); say(`「ようこそ」の画面を読めませんでした：${e.message}`); return; }
  if (!bg.isConnected) return;
  const co = (st.sites.find((x) => x.site === site) || {}).name || "";
  const V = d.custom ? { src: d.custom.src, w: d.custom.w, lines: d.custom.lines.slice(), btn: !!d.custom.btn } : { src: d.base, w: 100, lines: [], btn: false };
  const first = JSON.stringify(V); const isBase = () => !d.custom && V.src === d.base;
  bg.querySelector(".si-box").innerHTML = `<div class="se-md-hd"><div class="se-md-ttl">「ようこそ」の画面<span>${esc(co)}</span></div><button type="button" class="se-md-x" data-si="close" title="閉じる" aria-label="閉じる"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="se-md-body si-body"><div class="se-md-ed si-ed">
      <div><div class="si-k">画像</div><button type="button" class="se-btn" data-si="pick">画像を選ぶ・上げる</button></div>
      <div><div class="si-k">画像の大きさ <b id="siWv"></b></div><input type="range" id="siW" min="10" max="100" step="1" aria-label="画像の大きさ" style="width:100%;accent-color:#1d9e75"></div>
      <div><div class="si-k">画像の下に出す文字（1行ずつ・4行まで）</div><textarea class="sm-text" id="siT" rows="3" placeholder="ようこそ&#10;${esc(co)}へ"></textarea><label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-top:10px;cursor:pointer"><input type="checkbox" id="siB">「入室」のボタンを出す</label><div class="si-n" id="siN"></div></div>
    </div><div class="se-md-pv"><div class="se-md-pvh">見え方（だいたい）</div><div class="se-md-card si-pv" id="siPv"></div></div></div>
    <div class="se-md-ft"><button type="button" class="se-btn ghost" data-si="reset" ${d.custom ? "" : "disabled"}>元の画像に戻す</button><span class="se-md-note" id="siMsg">保存すると、すぐ本番の空間に入ります。空間を開いて2秒ほどは、元の画像が見えます</span><button type="button" class="se-btn ghost" data-si="close">やめる</button><button type="button" class="se-btn" data-si="save">保存</button></div>
    <div class="se-md-pick" id="siPick" style="display:none"></div>`;
  const q = (s) => bg.querySelector(s); const lines = () => q("#siT").value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 4);
  const abs = (u) => (/^https?:/.test(u) ? u : site + u);
  const draw = () => {
    V.lines = lines(); V.w = Number(q("#siW").value); V.btn = q("#siB").checked; q("#siWv").textContent = `${V.w}％`;
    q("#siPv").innerHTML = `<div class="si-in">${V.src ? `<img src="${esc(abs(V.src))}" alt="" style="width:${V.w}%">` : ""}${V.lines.map((x) => `<div>${esc(x)}</div>`).join("")}</div>${V.btn ? '<div class="si-go">入室</div>' : ""}`;
    q("#siN").textContent = isBase() ? "いまの画像は、文字と「入室」のボタンも描かれた1枚の画像です。ロゴだけの画像を選ぶと、同じ文字とボタンを下に入れます" : "文字やボタンも描かれた画像なら、文字は空に、「入室」のチェックは外してください";
    q('[data-si="save"]').disabled = JSON.stringify(V) === first || !V.src || isBase();
  };
  const setForm = () => { q("#siW").value = V.w; q("#siT").value = V.lines.join("\n"); q("#siB").checked = V.btn; draw(); };
  const pickImg = (url) => {
    const was = isBase(); V.src = url.replace(site, ""); q("#siPick").style.display = "none";
    if (was && V.src !== d.base && !V.lines.length) { V.w = 40; V.btn = true; V.lines = ["ようこそ", ...(co ? [`${co}へ`] : [])]; }   // 元の画像の文字が消えるので、同じ文字を入れておく（いらなければ消せる）
    setForm();
  };
  const pick = async (force) => {
    const P = q("#siPick"); P.style.display = ""; P.innerHTML = '<div class="md-pk"><div class="md-pkh">読み込んでいます…</div></div>';
    if (force || !MD.media || MD.media.site !== site) { try { const r = await fetch(`${site}/wp-json/wp/v2/media?per_page=100&_fields=id,source_url,media_type,mime_type,media_details`); MD.media = { site, items: r.ok ? await r.json() : [] }; } catch { MD.media = { site, items: [] }; } }
    const items = MD.media.items.filter((m) => /^image\/(png|jpe?g|webp|gif)$/.test(m.mime_type || ""));
    P.innerHTML = `<div class="md-pk"><div class="md-pkh"><b>画像を選ぶ</b><span style="flex:1"></span><label class="se-btn ghost" style="cursor:pointer">パソコンから上げる<input type="file" id="siUp" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none"></label><button type="button" class="se-btn ghost" data-si="pkclose">閉じる</button></div><div class="md-pkmsg" id="siPkMsg">背景が透けた png だと、ロゴのまわりに白い四角が出ません</div>
      <div class="md-pkg">${items.map((m) => `<button type="button" class="md-pki" data-siurl="${esc(m.source_url)}" title="${esc(decodeURIComponent(String(m.source_url).split("/").pop()))}"><img src="${esc(m.media_details?.sizes?.medium?.source_url || m.source_url)}" alt="" loading="lazy"></button>`).join("") || '<div class="md-empty">まだありません。「パソコンから上げる」で上げてください</div>'}</div></div>`;
  };
  const save = async (body, done) => {
    const bs = [...bg.querySelectorAll("button")]; bs.forEach((b) => { b.disabled = true; }); q("#siMsg").textContent = "保存しています…（10秒ほどかかることがあります）";
    try { await api("/api/space/intro", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site, ...body }) }); close(); say(done); }
    catch (e) { bs.forEach((b) => { b.disabled = false; }); draw(); q("#siMsg").textContent = `保存できませんでした：${e.message}`; }
  };
  bg.addEventListener("click", (e) => {
    const u = e.target.closest("[data-siurl]"); if (u) return pickImg(u.dataset.siurl);
    const a = e.target.closest("[data-si]")?.dataset.si; if (!a) return;
    if (a === "close") close(); else if (a === "pick") pick(); else if (a === "pkclose") q("#siPick").style.display = "none";
    else if (a === "save") save({ src: V.src, w: V.w, lines: V.lines, btn: V.btn }, "「ようこそ」の画面を変えました。本番の空間にも入っています");
    else if (a === "reset" && confirm("「ようこそ」の画面を、元の画像に戻しますか？")) save({ reset: true }, "「ようこそ」の画面を、元の画像に戻しました");
  });
  bg.addEventListener("input", (e) => { if (["siW", "siT", "siB"].includes(e.target.id)) draw(); });
  bg.addEventListener("change", async (e) => {
    if (e.target.id !== "siUp") return; const f = e.target.files[0]; if (!f) return; const m = q("#siPkMsg"); m.textContent = `${f.name} を上げています…`;
    try { const fd = new FormData(); fd.append("site", site); fd.append("file", f); const r = await fetch("/api/space/media", { method: "POST", body: fd }); const j = await r.json().catch(() => ({})); if (!r.ok || !j.url) throw new Error(j.error || `うまくいきませんでした（${r.status}）`); MD.media = null; pickImg(j.url); }
    catch (err) { m.textContent = `上げられませんでした：${err.message}`; }
  });
  setForm();
}
document.addEventListener("click", (e) => { if (e.target.id === "seIntroBtn") introOpen(); });
$("seGearBtn").addEventListener("click", (e) => { e.stopPropagation(); gearOpen(); });
document.addEventListener("click", (e) => {
  const P = $("seGearPop"); if (!P || P.hidden) return;
  if (!e.target.closest(".se-gear-wrap")) { P.hidden = true; return; }
  if (e.target.id === "seGearHere") { GEAR.val = norm180(camYawDeg()); GEAR.pval = Math.max(-60, Math.min(60, norm180(camPitchDeg()))); gearDraw(); }
  else if (e.target.id === "seGearPUndo") { if (GEAR.pprev !== null) { GEAR.pval = GEAR.pprev; gearPitchSave(GEAR.pprev).then(() => { GEAR.pprev = null; gearDraw(); }); } }
  else if (e.target.id === "seGearCancel") { P.hidden = true; }
  else if (e.target.id === "seGearSave") gearSave(GEAR.val);
  else if (e.target.id === "seGearNameSave") gearNameSave($("seGearName")?.value);
  else if (e.target.id === "seGearNameUndo") { if (GEAR.prevName !== null) { const pv = GEAR.prevName; gearNameSave(pv).then(() => { GEAR.prevName = null; gearDraw(); }); } }
  else if (e.target.id === "seGearUndo") { if (GEAR.prev !== null) gearSave(GEAR.prev).then(() => { GEAR.prev = null; gearDraw(); }); }
});
document.addEventListener("change", (e) => { if (e.target.id === "seGearMapHide") gearHideSet(e.target.checked); else if (e.target.id === "seGearSceneHide") gearSceneHide(e.target.checked); });
document.addEventListener("input", (e) => { if (e.target.id !== "seGearName") return; const b = $("seGearNameSave"); if (b) b.disabled = !st.canSave || !e.target.value.trim() || e.target.value.trim() === st.scene?.title; });
//   名前の欄で Enter を押したら保存する（キーボードの移動など、エディタのほかの操作に渡さない）
document.addEventListener("keydown", (e) => { if (e.target.id !== "seGearName") return; e.stopPropagation(); if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); gearNameSave(e.target.value); } }, true);
document.addEventListener("input", (e) => { if (e.target.id !== "seGearPRng") return; GEAR.pval = Number(e.target.value); $("seGearPVal").textContent = `${GEAR.pval}°`; setCamPitch(GEAR.pval); const b = $("seGearSave"); if (b) b.disabled = !st.canSave || (GEAR.val === norm180(st.scene?.rotate || 0) && GEAR.pval === norm180(st.scene?.pitch || 0)); });
document.addEventListener("input", (e) => { if (e.target.id !== "seGearRng") return; GEAR.val = Number(e.target.value); $("seGearVal").textContent = `${GEAR.val}°`; setCamYaw(GEAR.val); const b = $("seGearSave"); if (b) b.disabled = GEAR.val === norm180(st.scene?.rotate || 0) || !st.canSave; });
// ===== 間取り図（2026-12-21 田中さん「左下に3Dと間取り図で切り替えられるボタン作るか」・デザイン案 B）
//   場面のピンを間取り図（画像があればその上、なければ方眼）に置き、選んだ場面の移動先を点線、向きを扇で見せる。
//   ピンの位置と画像は kinbot だけに持つ（お客様の空間には書かない）ので、動かしたらすぐ保存する
const FL = { on: false, site: "", data: null, floor: "", sel: "", t: 0, ar: {}, dotPos: {}, only: (() => { try { return localStorage.getItem("seFlOnly") || ""; } catch { return ""; } })() };
const flCounts = (sid) => { const c = {}; for (const h of hotsOf(sid)) { const t = h.acf?.type || "?"; c[t] = (c[t] || 0) + 1; } return c; };
const flMoves = (sid) => hotsOf(sid).filter((h) => h.acf?.type === "move").map((h) => String(curVal(h, "move-secne-id") || "")).filter(Boolean);   // まだ保存していない行き先の直しも入れる
const flTitle = (sid) => st.data?.scenes.find((x) => x.sceneId === sid)?.title || sid;
const flChips = (c) => Object.entries(c).filter(([k]) => k !== "?").map(([k, v]) => `${TYPE_JA[k] || k}${v}`).join("・") || "置いてあるものはありません";
async function flLoad() {
  if (!st.site) return;
  FL.site = st.site; FL.data = null; flDraw();
  let d = null; try { const r = await api(`/api/space/map?site=${encodeURIComponent(st.site)}`); d = r.data; } catch (e) { say(`間取り図を読めませんでした：${e.message}`); }
  if (FL.site !== st.site) return;
  FL.data = d || { floors: [{ id: "f1", name: "1階", image: null }], pins: {} };
  if (!FL.data.floors.some((f) => f.id === FL.floor)) FL.floor = (FL.data.pins[FL.sel]?.floor) || FL.data.floors[0].id;
  // まだ1つもピンがなければ、自動で作る（2026-12-21 田中さん「間取り図は自動で生成をしてほしい」）
  if (!Object.keys(FL.data.pins).length && st.data) { flAutoRun(false); return; }
  // 前の版で自動で作った置き方（写真の回り具合 r が無い）は、コンテンツのピンを向きどおりに置けるよう作り直す
  if (FL.data.auto && st.data && !Object.values(FL.data.pins).some((p) => p.r !== undefined)) { flAutoRun(false); return; }
  flDraw();
}
function flSave(msg) {
  clearTimeout(FL.t); const site = FL.site, data = FL.data;
  FL.t = setTimeout(async () => { try { await api("/api/space/map", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site, data }) }); flStatus(msg || "保存しました（kinbot の中だけ。お客様の空間には出ません）"); } catch (e) { flStatus(`保存できませんでした：${e.message}`); } }, 400);
}
function flStatus(m) { const el = $("flMsg"); if (el) el.textContent = m; }
function setView(v) {
  FL.on = v === "map"; $("seFloor").hidden = !FL.on;
  document.querySelectorAll("#seViewSw [data-vw]").forEach((b) => b.classList.toggle("on", b.dataset.vw === v));
  if (FL.on) { if (st.scene && !FL.sel) FL.sel = st.scene.sceneId; if (FL.site !== st.site || !FL.data) flLoad(); else flDraw(); }
  else setTimeout(() => window.dispatchEvent(new Event("resize")), 30);
}
// 紙（間取り図）の大きさ：画像の縦横の割合に合わせて、枠いっぱいに入れる
function flFit(fl) {
  const P = $("flPaper"), B = $("flBox"); let ar = 1.6;
  if (fl.image) { if (FL.ar[fl.image]) ar = FL.ar[fl.image]; else { const im = new Image(); im.onload = () => { FL.ar[fl.image] = im.naturalWidth / im.naturalHeight || 1.6; flDraw(); }; im.src = `/api/space/map-image/${fl.image}`; } }
  const bw = Math.max(200, B.clientWidth), bh = Math.max(160, B.clientHeight);
  const w = Math.min(bw, bh * ar); P.style.width = `${Math.round(w)}px`; P.style.height = `${Math.round(w / ar)}px`;
}
// 選んだつながり（線）の中身：その2つの場面のあいだの移動のボタンと、それぞれの行き先
function flEdgeCard() {
  if (!FL.edge) return ""; const [a, b] = FL.edge; const scenes = [...st.data.scenes].sort(sceneCmp);
  const row = (x, y) => hotsOf(x).filter((h) => h.acf?.type === "move" && String(curVal(h, "move-secne-id") || "") === y).map((h) => `<div class="fl-eb"><div><b>${esc(flTitle(x))}</b> の「${esc(btnText(h).replace(/\\n/g, " ") || "移動")}」ボタン</div>
      <div class="fl-row"><select class="sm-text" data-flto="${h.id}" aria-label="行き先">${scenes.map((s) => `<option value="${esc(s.sceneId)}"${s.sceneId === y ? " selected" : ""}${s.sceneId === x ? " disabled" : ""}>${esc(s.title)}</option>`).join("")}</select><button type="button" class="se-btn ghost${FL.pick === h.id ? " on" : ""}" data-flpick="${h.id}" style="flex:none">${FL.pick === h.id ? "ピンを押して…" : "地図で選ぶ"}</button></div></div>`).join("");
  const rows = row(a, b) + row(b, a);
  return `<div class="fl-card" style="border-color:#e8913f;background:#fffaf4"><b class="t">${esc(flTitle(a))} ↔ ${esc(flTitle(b))}</b>${rows || '<div class="fl-note">この2つをつなぐボタンが見つかりません</div>'}
    <div class="fl-note">線の両はしの丸を、つなぎたい場面のピンへドラッグしてもつなぎ直せます（その丸の場面へ向かうボタンの行き先が変わります）。上の「保存」で本番に入ります</div>
    <button type="button" class="se-btn ghost" data-fledge-x="1">閉じる</button></div>`;
}
// 選んだコンテンツの丸のプレビュー（2026-12-21 田中さん「選択したピンのプレビューを右のメニュー画面から見れるようにしたい」）
function flDotCard() {
  if (!FL.dot) return ""; const h = st.data.hotspots.find((x) => x.id === FL.dot); if (!h) return "";
  const t = h.acf?.type || ""; const nm = String(h.title || "").replace(/<[^>]+>/g, "").replace(/^\[[^\]]+\]/, ""); let pv = "";
  if (t === "panel") { const u = st.imgOver.get(h.id) || acfUrl(h.acf?.["panel-img"]); pv = u ? `<img class="fl-pv" src="${esc(proxied(u))}" alt="">` : ""; }
  else if (t === "video") { const u = st.fields.get(h.id)?.vidPick || acfUrl(h.acf?.video_file); pv = u ? `<video class="fl-pv" src="${esc(proxied(u))}" poster="${esc(videoThumb(u))}" controls muted playsinline preload="metadata"></video>` : ""; }
  else if (t === "modal") { const html = mdClean(String(curVal(h, "hotspot-edit") || "")).replace(/<iframe\b[^>]*>\s*<\/iframe>/gi, '<div class="sm-pvyt">YouTube</div>'); pv = `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ") || "（ボタンの文字なし）")}</div><div class="sm-pvbody">${proxied(html) || "（窓の中身なし）"}</div></div>`; }
  else if (t === "link") { const u = String(curVal(h, "click_link") || ""); pv = `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ") || "（ボタンの文字なし）")}</div><div class="sm-pvbody">${u ? `開くページ：<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>` : "リンクがまだありません"}</div></div>`; }
  else if (t === "move") { const to = String(curVal(h, "move-secne-id") || ""); const from = String(h.acf?.["put-scene-id"] || "");
    pv = `<div class="sm-pv sm-pvmd"><div class="sm-pvband">${esc(btnText(h).replace(/\\n/g, " ") || "（ボタンの文字なし）")}</div><div class="sm-pvbody">行き先：<b>${esc(flTitle(to))}</b>（地図にオレンジの線）</div></div>
      <div class="fl-row"><select class="sm-text" data-flto="${h.id}" aria-label="行き先を変える" style="height:34px">${[...st.data.scenes].sort(sceneCmp).map((x) => `<option value="${esc(x.sceneId)}"${x.sceneId === to ? " selected" : ""}${x.sceneId === from ? " disabled" : ""}>${esc(x.title)}</option>`).join("")}</select><button type="button" class="se-btn ghost${FL.pick === h.id ? " on" : ""}" data-flpick="${h.id}" style="flex:none">${FL.pick === h.id ? "ピンを押して…" : "地図で選ぶ"}</button></div>`; }
  else if (t === "glb") { const u = acfUrl(h.acf?.["file-glb"]); pv = u ? `<img class="fl-pv" src="${esc(modelBadge(u))}" alt="">` : ""; }
  return `<div class="fl-card" style="border-color:${(FL_DOT[t] || FL_DOT.other)[1]}"><div style="display:flex;align-items:center;gap:8px"><i class="fl-dotk" style="background:${(FL_DOT[t] || FL_DOT.other)[1]}">${(FL_DOT[t] || FL_DOT.other)[0]}</i><b class="t" style="flex:1">${esc(nm || TYPE_JA[t] || t)}</b></div>
    <div class="fl-note">${esc(TYPE_JA[t] || t)}・場面「${esc(flTitle(String(h.acf?.["put-scene-id"] || "")))}」</div>${pv}
    <div class="fl-row"><button type="button" class="se-btn" data-fldot3d="${h.id}">3Dで開いて直す</button><button type="button" class="se-btn ghost" data-fldotx="1">閉じる</button></div></div>`;
}
// 移動のボタンの行き先を変える（ほかの直しと同じく、上の「保存」で本番に入る）
function flSetTo(hid, to) {
  const h = st.data.hotspots.find((x) => x.id === hid); if (!h || !to) return; const from = String(h.acf?.["put-scene-id"] || "");
  setField(hid, "move-secne-id", to); updMenuBadge(); updMenuFoot(); if (FL.dot !== hid) FL.edge = [from, to]; FL.pick = null; flDraw();
  say(`「${flTitle(from)}」のボタンの行き先を「${flTitle(to)}」にしました。上の「保存」で本番に入ります（ボタンの文字は変わりません）`);
}
async function flOpenDot(sc, hid) { setView("3d"); if ($("seScene")) $("seScene").value = sc; await openScene(sc); if (st.wraps.has(hid)) { st.multi = new Set([hid]); select(hid); } }
// ── 間取り図を PDF でダウンロード（2026-12-21 田中さん「間取り図をPDFでダウンロードできるようにしてほしい」）。
//   新しい道具は足さず、いま画面に出ている間取り図（部屋・線・ピン・丸・名前）をそのまま絵に描き写し、階ごとに1ページの PDF にする。
//   選んでいる印（向きの扇・線のつまみ）は写さない
function flPdfBytes(pages) {
  const te = new TextEncoder(); const parts = []; const offs = []; let len = 0;
  const put = (x) => { const b = typeof x === "string" ? te.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (n, body) => { offs[n] = len; put(`${n} 0 obj\n`); for (const b of body) put(b); put("\nendobj\n"); };
  put("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const n = pages.length; const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  obj(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  obj(2, [`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`]);
  pages.forEach((p, i) => {
    const pg = 3 + i * 3, ct = pg + 1, im = pg + 2; const W = p.w.toFixed(2), H = p.h.toFixed(2);
    obj(pg, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im${i} ${im} 0 R >> >> /Contents ${ct} 0 R >>`]);
    const cs = `q ${W} 0 0 ${H} 0 0 cm /Im${i} Do Q`;
    obj(ct, [`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`]);
    obj(im, [`<< /Type /XObject /Subtype /Image /Width ${p.pw} /Height ${p.ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpg.length} >>\nstream\n`, p.jpg, "\nendstream"]);
  });
  const xref = len; const total = 3 + n * 3;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let k = 1; k < total; k++) put(`${String(offs[k]).padStart(10, "0")} 00000 n \n`);
  put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const out = new Uint8Array(len); let o = 0; for (const b of parts) { out.set(b, o); o += b.length; } return out;
}
//   画面の間取り図を絵に描き写す（上に会社名と階の名前の帯を付ける）
async function flRaster(P, title) {
  const R = P.getBoundingClientRect(); const S = 2, TOP = 54;
  const cv = document.createElement("canvas"); cv.width = Math.round(R.width * S); cv.height = Math.round((R.height + TOP) * S);
  const g = cv.getContext("2d"); g.scale(S, S);
  g.fillStyle = "#fff"; g.fillRect(0, 0, R.width, R.height + TOP);
  g.fillStyle = "#0d5b47"; g.font = '800 18px "Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif'; g.textBaseline = "middle"; g.fillText(title, 16, 22);
  g.fillStyle = "#7a8c84"; g.font = '600 11px "Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif'; g.fillText(new Date().toLocaleDateString("ja-JP"), 16, 42);
  g.translate(0, TOP);
  g.strokeStyle = "#eef3f1"; g.lineWidth = 1; for (let x = 0; x < R.width; x += 32) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, R.height); g.stroke(); } for (let y = 0; y < R.height; y += 32) { g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(R.width, y + 0.5); g.stroke(); }
  const rel = (el) => { const r = el.getBoundingClientRect(); return { x: r.left - R.left, y: r.top - R.top, w: r.width, h: r.height }; };
  const clear = (c) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
  const rad = (v, w, h) => (String(v).endsWith("%") ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0);
  const box = (el) => {
    const cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden") return;
    const r = rel(el); if (!r.w || !r.h) return; const rr = Math.min(rad(cs.borderTopLeftRadius, r.w, r.h), r.w / 2, r.h / 2);
    const path = () => { g.beginPath(); if (g.roundRect) g.roundRect(r.x, r.y, r.w, r.h, rr); else g.rect(r.x, r.y, r.w, r.h); };
    if (!clear(cs.backgroundColor)) { g.fillStyle = cs.backgroundColor; path(); g.fill(); }
    const bw = parseFloat(cs.borderTopWidth) || 0;
    if (bw && !clear(cs.borderTopColor) && cs.borderTopStyle !== "none") { g.strokeStyle = cs.borderTopColor; g.lineWidth = bw; g.beginPath(); const h2 = bw / 2; if (g.roundRect) g.roundRect(r.x + h2, r.y + h2, r.w - bw, r.h - bw, Math.max(0, rr - h2)); else g.rect(r.x + h2, r.y + h2, r.w - bw, r.h - bw); g.stroke(); }
  };
  const text = (root) => {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = tw.nextNode(); t; t = tw.nextNode()) {
      const s = t.textContent.trim(); const pe = t.parentElement; if (!s || !pe || pe.closest("svg,title")) continue;
      const cs = getComputedStyle(pe); if (cs.display === "none" || cs.visibility === "hidden") continue;
      const rg = document.createRange(); rg.selectNodeContents(t); const rs = rg.getClientRects()[0]; if (!rs) continue;
      g.save(); const pr = rel(pe); g.beginPath(); g.rect(pr.x - 200, pr.y - 4, pr.w + 400, pr.h + 8); if (cs.overflow === "hidden") { g.beginPath(); g.rect(pr.x - 2, pr.y - 2, pr.w + 8, pr.h + 4); } g.clip();   // 画面と絵で字の幅が少し違うので、はみ出しを少しだけ許す
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; g.textBaseline = "middle"; const x = rs.left - R.left, y = rs.top - R.top + rs.height / 2;
      if (/#fff|255, 255, 255/.test(cs.textShadow || "")) { g.strokeStyle = "#fff"; g.lineWidth = 4; g.lineJoin = "round"; g.strokeText(s, x, y); }
      g.fillStyle = cs.color; g.fillText(s, x, y); g.restore();
    }
  };
  for (const ch of P.children) {
    if (ch.matches(".fl-cone,.fl-eh")) continue;
    if (ch.tagName === "IMG") { if (ch.complete && ch.naturalWidth) { const k = Math.min(R.width / ch.naturalWidth, R.height / ch.naturalHeight); const w = ch.naturalWidth * k, h = ch.naturalHeight * k; g.drawImage(ch, (R.width - w) / 2, (R.height - h) / 2, w, h); } continue; }
    if (ch.tagName.toLowerCase() === "svg") {
      for (const ln of ch.querySelectorAll("line")) { const st0 = ln.getAttribute("stroke"); if (!st0 || st0 === "transparent") continue;
        g.strokeStyle = st0; g.lineWidth = parseFloat(ln.getAttribute("stroke-width")) || 1; g.lineCap = "round"; const da = ln.getAttribute("stroke-dasharray"); g.setLineDash(da ? da.split(/[ ,]+/).map(Number) : []);
        g.beginPath(); g.moveTo(+ln.getAttribute("x1"), +ln.getAttribute("y1")); g.lineTo(+ln.getAttribute("x2"), +ln.getAttribute("y2")); g.stroke(); }
      g.setLineDash([]); continue;
    }
    box(ch); for (const d of ch.querySelectorAll("*")) if (!d.closest("svg")) box(d); text(ch);
  }
  const blob = await new Promise((ok) => cv.toBlob(ok, "image/jpeg", 0.92));
  return { jpg: new Uint8Array(await blob.arrayBuffer()), pw: cv.width, ph: cv.height, w: (cv.width / S) * 0.75, h: (cv.height / S) * 0.75 };
}
async function flPdf() {
  if (!FL.data || !st.data) return;
  const P = $("flPaper"); const keep = { floor: FL.floor, sel: FL.sel, dot: FL.dot, edge: FL.edge };
  const co = (st.sites.find((x) => x.site === st.site) || {}).name || new URL(st.site).hostname.split(".")[0];
  say("間取り図を PDF にしています…");
  try {
    const pages = [];
    for (const f of FL.data.floors) {
      FL.floor = f.id; FL.sel = null; FL.dot = null; FL.edge = null; flDraw();
      const im = P.querySelector(":scope > img"); if (im && !im.complete) await new Promise((ok) => { im.onload = im.onerror = ok; setTimeout(ok, 8000); });
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      pages.push(await flRaster(P, `${co}　間取り図${FL.data.floors.length > 1 ? `（${f.name}）` : ""}`));
    }
    const url = URL.createObjectURL(new Blob([flPdfBytes(pages)], { type: "application/pdf" }));
    const a = document.createElement("a"); a.href = url; a.download = `${co}_間取り図.pdf`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    say(`間取り図を PDF にしました（${pages.length}ページ）`);
  } catch (err) { say(`PDF にできませんでした：${err.message}`); }
  finally { Object.assign(FL, keep); flDraw(); }
}
function flDraw() {
  if (!FL.on) return;
  if (FL.site !== st.site) { flLoad(); return; }
  const P = $("flPaper"), side = $("flSide"), tabs = $("flTabs");
  if (!FL.data || !st.data) { P.innerHTML = '<div class="fl-empty">読み込んでいます…</div>'; side.innerHTML = ""; tabs.innerHTML = ""; return; }
  const fl = FL.data.floors.find((f) => f.id === FL.floor) || FL.data.floors[0]; FL.floor = fl.id;
  // ピンのタグ：押すとその種類のピンだけを出す（もう一度押すと全部）（2026-12-21 田中さん「ピンのタグを作って、それを押したらそれだけ表示されるみたいな感じにしたい」）
  const tagN = {}; for (const s0 of st.data.scenes) for (const h of hotsOf(s0.sceneId)) { const t = h.acf?.type; if (t) tagN[t] = (tagN[t] || 0) + 1; }
  tabs.innerHTML = FL.data.floors.map((f) => `<button type="button" data-flf="${esc(f.id)}" class="${f.id === fl.id ? "on" : ""}">${esc(f.name)}</button>`).join("") + '<button type="button" class="pdf" data-flpdf="1" title="間取り図を PDF でダウンロード（階ごとに1ページ）"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 19h14"/></svg>PDF</button><button type="button" class="add" data-fladd="1">＋ 階を足す</button>'
    + `<span class="fl-tagbar"><span class="fl-taglab">ピン：</span><button type="button" class="fl-tag${!FL.only ? " on" : ""}" data-fltag="">すべて</button>${FL_TAGS.filter((t) => tagN[t]).map((t) => `<button type="button" class="fl-tag${FL.only === t ? " on" : ""}" data-fltag="${t}" title="${esc(TYPE_JA[t] || t)}だけを出す（もう一度押すと全部）"><i style="background:${FL_DOT[t][1]}">${FL_DOT[t][0]}</i>${esc(TYPE_JA[t] || t)} ${tagN[t]}</button>`).join("")}</span>`;
  flFit(fl);
  const scenes = [...st.data.scenes].sort(sceneCmp); const pins = FL.data.pins;
  const here = scenes.filter((s) => pins[s.sceneId] && pins[s.sceneId].floor === fl.id);
  const dup = new Set(scenes.filter((s) => { const m = flMoves(s.sceneId); return new Set(m).size !== m.length; }).map((s) => s.sceneId));
  const sp = pins[FL.sel]; const W = parseFloat(P.style.width) || P.clientWidth, H = parseFloat(P.style.height) || P.clientHeight;
  // 部屋のブロック（画像が無い階は、はじめから出す）。ブロックは同じ大きさのマス目にし、場面のピンはマスの真ん中に置く
  //   （2026-12-21 田中さん「ブロックの大きさは同じにしてもらって、それぞれのコンテンツもピンで設置して欲しい」）
  const showBlocks = FL.data.blocks !== undefined ? !!FL.data.blocks : !fl.image;
  const grid = showBlocks && here.length ? flGrid(here.map((s) => ({ id: s.sceneId, x: pins[s.sceneId].x, y: pins[s.sceneId].y }))) : null;
  const dp = (id) => grid && grid.cell[id] ? { x: grid.cell[id].cx, y: grid.cell[id].cy } : { x: pins[id].x, y: pins[id].y };
  let svg = "";
  // 通り道（つながっている場面どうし）を薄い線で
  // 線を押すと、そのつながりを選んで行き先を変えられる（2026-12-21 田中さん「線をクリックすると他のシーンと繋ぎ合わせることができる」）
  let hits = "";
  { const done = new Set(); for (const s of here) for (const to of new Set(flMoves(s.sceneId))) { const q = pins[to]; const key = [s.sceneId, to].sort().join("|"); if (!q || q.floor !== fl.id || done.has(key)) continue; done.add(key); const a = dp(s.sceneId), b = dp(to); const on = FL.edge && [FL.edge[0], FL.edge[1]].sort().join("|") === key;
    const xy = `x1="${(a.x * W).toFixed(1)}" y1="${(a.y * H).toFixed(1)}" x2="${(b.x * W).toFixed(1)}" y2="${(b.y * H).toFixed(1)}"`;
    svg += `<line ${xy} stroke="${on ? "#e8913f" : "#c9dbd3"}" stroke-width="${on ? 8 : 6}" stroke-linecap="round"/>`;
    hits += `<line ${xy} data-fle="${esc(s.sceneId)}|${esc(to)}" stroke="transparent" stroke-width="18" stroke-linecap="round" style="pointer-events:stroke;cursor:pointer"><title>${esc(`${flTitle(s.sceneId)} ↔ ${flTitle(to)}：押すと行き先を変えられます`)}</title></line>`; } }
  if (sp && sp.floor === fl.id) { const a = dp(FL.sel); for (const to of new Set(flMoves(FL.sel))) { const q = pins[to]; if (!q || q.floor !== fl.id) continue; const b = dp(to); svg += `<line x1="${(a.x * W).toFixed(1)}" y1="${(a.y * H).toFixed(1)}" x2="${(b.x * W).toFixed(1)}" y2="${(b.y * H).toFixed(1)}" stroke="#1d9e75" stroke-width="3" stroke-dasharray="7 6" stroke-linecap="round"/>`; } }
  const bhtml = grid ? here.map((s) => { const c = grid.cell[s.sceneId]; if (!c) return ""; const on = s.sceneId === FL.sel; return `<div class="fl-room${on ? " on" : ""}" style="left:${((c.cx - c.w / 2) * 100).toFixed(2)}%;top:${((c.cy - c.h / 2) * 100).toFixed(2)}%;width:${(c.w * 100).toFixed(2)}%;height:${(c.h * 100).toFixed(2)}%;background:${flColor(s.title)}"><span>${esc(s.title)}</span></div>`; }).join("") : "";
  // それぞれのコンテンツ（画像・モーダル・動画・リンク・3D）を、場面の中の向きのとおりにピンの周りへ置く
  const cR = grid ? Math.min(grid.cw * W, grid.ch * H) * 0.3 : 34;   // 真ん中から何 px 離すか
  const dots = here.map((s) => { const c = dp(s.sceneId); const rr = THREE.MathUtils.degToRad(pins[s.sceneId].r || 0);   // 写真の回り具合
    // 同じ向きに重なる丸（モーダルのボタンとその画像など）は、少しずつ横へずらして重ならないようにする
    const placed = [];
    return hotsOf(s.sceneId).filter((h) => h.acf?.type && (!FL.only || h.acf.type === FL.only)).map((h) => { const v = flMoveVec(h); if (!v) return "";
      let a = Math.atan2(v.y, v.x) + rr; const step = Math.max(0.3, 20 / Math.max(10, cR));
      for (let t = 0, dir = 1; t < 16 && placed.some((p) => Math.abs(Math.atan2(Math.sin(p - a), Math.cos(p - a))) < step * 0.95); t++, dir = -dir) a += step * (t + 1) * dir;
      placed.push(a);
      const x = c.x + (Math.cos(a) * cR) / W, y = c.y + (Math.sin(a) * cR) / H; FL.dotPos[h.id] = { x, y }; const t = h.acf.type; const sty = FL_DOT[t] || FL_DOT.other;
      return `<button type="button" class="fl-dot${FL.dot === h.id ? " on" : ""}" data-fldot="${h.id}" data-flsc="${esc(s.sceneId)}" style="left:${(x * 100).toFixed(2)}%;top:${(y * 100).toFixed(2)}%;background:${sty[1]}" title="${esc(`${TYPE_JA[t] || t}「${String(h.title || "").replace(/<[^>]+>/g, "").replace(/^\[[^\]]+\]/, "")}」：押すと右に中身が出ます`)}" aria-label="${esc(`${TYPE_JA[t] || t} ${h.title || ""}`)}">${sty[0]}</button>`; }).join(""); }).join("");
  // 移動のボタンを選んだら、そのボタンから行き先の場面のピンまでを線で結ぶ（2026-12-21 田中さん「移動の場合はクリックしたら、その移動先と線で結んで欲しい」）
  { const h = FL.dot && st.data.hotspots.find((x) => x.id === FL.dot); const from = h && FL.dotPos[h.id]; const to = h && h.acf?.type === "move" ? String(curVal(h, "move-secne-id") || "") : "";
    if (from && to && pins[to] && pins[to].floor === fl.id) { const b = dp(to); svg += `<line x1="${(from.x * W).toFixed(1)}" y1="${(from.y * H).toFixed(1)}" x2="${(b.x * W).toFixed(1)}" y2="${(b.y * H).toFixed(1)}" stroke="#e8913f" stroke-width="4" stroke-linecap="round"/><circle cx="${(b.x * W).toFixed(1)}" cy="${(b.y * H).toFixed(1)}" r="20" fill="none" stroke="#e8913f" stroke-width="3"/>`; } }
  // 選んだ線の両はしに丸いつまみ。つまみを別の場面のピンへドラッグすると、そちらへつなぎ直す（2026-12-21 田中さん「点線をクリックしたら線の両脇に丸いぽちがついて、
  //   そのポチを他のシーンにドラッグさせるとそのシーンに遷移されるようになる」）。はしのつまみ＝そのはしの場面へ向かうボタン
  let ehs = "";
  if (FL.edge && pins[FL.edge[0]] && pins[FL.edge[1]] && pins[FL.edge[0]].floor === fl.id && pins[FL.edge[1]].floor === fl.id) {
    for (const [from, to] of [[FL.edge[0], FL.edge[1]], [FL.edge[1], FL.edge[0]]]) {
      const h = hotsOf(from).find((x) => x.acf?.type === "move" && String(curVal(x, "move-secne-id") || "") === to); if (!h) continue;
      const a = dp(from), b = dp(to); const dx = (a.x - b.x) * W, dy = (a.y - b.y) * H; const L = Math.hypot(dx, dy) || 1; const off = Math.min(30, L / 3);
      const x = b.x + (dx / L) * off / W, y = b.y + (dy / L) * off / H;
      ehs += `<button type="button" class="fl-eh" data-fleh="${h.id}" data-flfrom="${esc(from)}" style="left:${(x * 100).toFixed(2)}%;top:${(y * 100).toFixed(2)}%" title="${esc(`${flTitle(from)}の「${btnText(h).replace(/\\n/g, " ") || "移動"}」ボタンの行き先（${flTitle(to)}）。ほかの場面のピンへドラッグするとつなぎ直します`)}" aria-label="${esc(`${flTitle(from)}から${flTitle(to)}へのボタンの行き先を変える`)}"></button>`;
    }
  }
  P.innerHTML = (fl.image ? `<img src="/api/space/map-image/${fl.image}" alt="">` : "") + bhtml + `<svg>${svg}${hits}</svg>`
    + (sp && sp.floor === fl.id ? (() => { const c = dp(FL.sel); return `<div class="fl-cone" id="flCone" style="left:${c.x * 100}%;top:${c.y * 100}%;transform:rotate(${sp.h || 0}deg)"></div>`; })() : "")
    + dots
    + here.map((s) => { const q = dp(s.sceneId); const on = s.sceneId === FL.sel; const cls = [on ? "on" : "", st.scene && s.sceneId === st.scene.sceneId ? "cur" : "", dup.has(s.sceneId) ? "warn" : ""].join(" ");
      return `<button type="button" class="fl-pin ${cls}" data-flpin="${esc(s.sceneId)}" style="left:${q.x * 100}%;top:${q.y * 100}%" title="${esc(s.title)}：押すと選んで右にプレビュー・ドラッグで動かす" aria-label="${esc(s.title)}"></button>${grid ? "" : `<div class="fl-lab ${on ? "on" : ""}" style="left:${q.x * 100}%;top:${q.y * 100}%">${esc(s.title)}</div>`}`; }).join("")
    + ehs
    + (!here.length ? `<div class="fl-empty">${fl.image ? "" : "間取り図の画像を入れると、その上にピンを置けます（右の「画像を入れる」）<br>"}右の「まだ置いていない場面」を、ここへドラッグして置きます</div>` : "");
  FL.grid = grid; FL.dpos = Object.fromEntries(here.map((s) => [s.sceneId, dp(s.sceneId)]));
  // 右の欄
  const un = scenes.filter((s) => !pins[s.sceneId]);
  const empty = scenes.filter((s) => !Object.keys(flCounts(s.sceneId)).some((k) => k !== "move"));
  const sel = scenes.find((s) => s.sceneId === FL.sel);
  const tos = sel ? [...new Set(flMoves(sel.sceneId))] : [];
  side.innerHTML = `${flEdgeCard()}${flDotCard()}${sel ? `<div class="fl-card"><b class="t">${esc(sel.title)}</b>${sel.image ? `<img class="fl-photo" src="${esc(proxied(sel.image))}" alt="${esc(sel.title)}の360°写真">` : ""}<div>${esc(flChips(flCounts(sel.sceneId)))}</div>
      <div>移動先：${tos.length ? tos.map((t) => `<a href="#" data-flgo="${esc(t)}">${esc(flTitle(t))}</a>`).join("・") : "なし"}</div>
      ${dup.has(sel.sceneId) ? '<div style="color:#9a4a0e">同じ行き先のボタンが2つあります</div>' : ""}
      <div class="fl-row"><button type="button" class="se-btn" id="flOpen3d">3Dで開いて直す</button>${sp ? '<button type="button" class="se-btn ghost" id="flUnpin">ピンを外す</button>' : ""}</div>
      ${sp ? `<label class="fl-note">間取り図の上での向き：<b id="flHeadV">${sp.h || 0}°</b><input type="range" id="flHead" min="-180" max="180" step="5" value="${((sp.h || 0) + 540) % 360 - 180}" style="width:100%;accent-color:#1d9e75"></label>` : '<div class="fl-note">この場面はまだ置いていません。下の一覧から間取り図へドラッグして置けます</div>'}</div>` : '<div class="fl-note">ピンを押すと、その場面の中身と移動先が出ます</div>'}
    <button type="button" class="se-btn ghost" id="flAuto" title="移動のボタンの向きから、ピンの置き方を作り直します">間取りを自動で作り直す</button>
    <label class="fl-note" style="display:flex;gap:8px;align-items:center;color:#22332d"><input type="checkbox" id="flBlk" ${(FL.data.blocks !== undefined ? FL.data.blocks : !fl.image) ? "checked" : ""} style="accent-color:#1d9e75">部屋のブロックを自動で出す（ピンを動かすと作り直します）</label>
    ${FL.data.auto ? '<div class="fl-note" style="margin-top:-6px">いまの置き方は、移動のボタンの向きから自動で作った目安です。ピンはドラッグで直せます</div>' : ""}
    <h4>階（${esc(fl.name)}）</h4>
    <input class="sm-text" id="flFloorName" value="${esc(fl.name)}" aria-label="階の名前">
    <div class="fl-row"><label class="se-btn ghost" style="text-align:center;cursor:pointer">${fl.image ? "画像を差し替える" : "画像を入れる"}<input type="file" id="flImg" accept="image/png,image/jpeg,image/webp" hidden></label>${fl.image ? '<button type="button" class="se-btn ghost" id="flImgDel">画像を外す</button>' : ""}</div>
    ${FL.data.floors.length > 1 ? '<button type="button" class="se-btn ghost" id="flFloorDel" style="color:#b3473b">この階を消す</button>' : ""}
    <h4>まだ置いていない場面（${un.length}）</h4>
    ${un.length ? `<div class="fl-note" style="margin-top:-6px">間取り図の上へドラッグして置きます</div><div style="display:flex;flex-direction:column;gap:6px">${un.map((s) => `<div class="fl-un" data-flun="${esc(s.sceneId)}"><span aria-hidden="true" style="color:#8a9a93">⋮⋮</span><b>${esc(s.title)}</b><small>${esc(flChips(flCounts(s.sceneId)))}</small></div>`).join("")}</div>` : '<div class="fl-note">全部の場面を置きました</div>'}
    <h4>気づいたこと</h4>
    <div class="fl-note" style="line-height:1.7">${dup.size ? [...dup].map((d) => `・${esc(flTitle(d))} に同じ行き先のボタンが2つあります`).join("<br>") + "<br>" : ""}${empty.length ? `・中身のない場面が${empty.length}つあります（${empty.slice(0, 6).map((s) => esc(s.title)).join("・")}${empty.length > 6 ? " ほか" : ""}）` : "・中身のない場面はありません"}</div>
    <div class="fl-note" id="flMsg"></div>`;
}
// ===== 間取りを自動で作る（2026-12-21 田中さん「間取り図は自動で生成をしてほしい」）
//   どの場面にも「ほかの場面へ移るボタン」があり、そのボタンが場面の中のどちらの方向に置いてあるかが分かる。
//   A→B のボタンの方向と、B→A のボタンの方向は、上から見ると正反対のはず。これを使って、場面ごとの写真の回り具合をそろえ、
//   入口から順に「ボタンの方向へ1歩」ずつ置いていく。行き止まり・輪になった道は、重ならないように少しずつ押し広げる。
//   部屋の形までは分からないので、ピンの位置と向き、通り道の線を目安として作る
function flMoveVec(h) {
  const tpl = document.createElement("template"); tpl.innerHTML = h.html || "";
  const el = [...tpl.content.querySelectorAll("[position]")][0]; if (!el) return null;
  const p = String(el.getAttribute("position") || "").trim().split(/\s+/).map(Number); if (p.length < 3 || !p.every(Number.isFinite)) return null;
  const x = p[0], z = p[2]; const L = Math.hypot(x, z); return L > 0.05 ? { x: x / L, y: z / L } : null;   // 上から見た向き（右が＋x、手前が＋y）
}
function flAuto() {
  const scenes = [...st.data.scenes].sort(sceneCmp); const ids = new Set(scenes.map((s) => s.sceneId));
  const E = new Map();   // A → Map(B → 向き)
  for (const s of scenes) { const m = new Map(); for (const h of hotsOf(s.sceneId)) { if (h.acf?.type !== "move") continue; const to = String(h.acf?.["move-secne-id"] || ""); if (!ids.has(to) || to === s.sceneId || m.has(to)) continue; const v = flMoveVec(h); if (v) m.set(to, v); } E.set(s.sceneId, m); }
  const ang = (v) => Math.atan2(v.y, v.x); const rot = (v, a) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });
  const phi = {}, pos = {}; const order = [];
  const root = scenes.find((s) => s.sceneId === "gate" || /入口|エントランス|start/i.test(s.title))?.sceneId || scenes[0]?.sceneId;
  let col = 0;
  for (const start of [root, ...scenes.map((s) => s.sceneId)]) {
    if (!start || pos[start]) continue;
    phi[start] = 0; pos[start] = { x: col * 4, y: 0 }; col++; const q = [start];
    while (q.length) {
      const a = q.shift(); order.push(a);
      for (const [b, v] of E.get(a) || []) {
        if (pos[b]) continue; const back = E.get(b)?.get(a);
        phi[b] = back ? phi[a] + ang(v) - ang(back) + Math.PI : phi[a];
        const d = rot(v, phi[a]); pos[b] = { x: pos[a].x + d.x, y: pos[a].y + d.y }; q.push(b);
      }
    }
  }
  // ずれをならす：つながりは「向きのとおり1歩」に近づけ、近すぎるピンは押し広げる
  const keys = Object.keys(pos);
  for (let it = 0; it < 300; it++) {
    const mv = Object.fromEntries(keys.map((k) => [k, { x: 0, y: 0 }]));
    for (const [a, m] of E) for (const [b, v] of m) { if (!pos[a] || !pos[b]) continue; const d = rot(v, phi[a]); const ex = pos[a].x + d.x - pos[b].x, ey = pos[a].y + d.y - pos[b].y; mv[b].x += ex * 0.1; mv[b].y += ey * 0.1; mv[a].x -= ex * 0.1; mv[a].y -= ey * 0.1; }
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { const A = pos[keys[i]], B = pos[keys[j]]; const dx = B.x - A.x, dy = B.y - A.y; const dd = Math.hypot(dx, dy) || 0.01; if (dd < 0.75) { const f = (0.75 - dd) * 0.25 / dd; mv[keys[j]].x += dx * f; mv[keys[j]].y += dy * f; mv[keys[i]].x -= dx * f; mv[keys[i]].y -= dy * f; } }
    for (const k of keys) { pos[k].x += mv[k].x; pos[k].y += mv[k].y; }
  }
  // 紙（横:縦＝1.6:1）に収める。縦長になったら90度回して横長にする
  let xs = keys.map((k) => pos[k].x), ys = keys.map((k) => pos[k].y); let turn = 0;
  if ((Math.max(...ys) - Math.min(...ys)) > (Math.max(...xs) - Math.min(...xs)) * 1.15) { turn = Math.PI / 2; for (const k of keys) { const p = pos[k]; pos[k] = { x: -p.y, y: p.x }; phi[k] += turn; } xs = keys.map((k) => pos[k].x); ys = keys.map((k) => pos[k].y); }
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  // 紙は横:縦＝1.6:1。縦の 0〜1 は横の 1/1.6 の長さなので、同じ縮尺にするため縦は 1.6 倍する
  const sc = Math.min(0.86 / Math.max(0.01, maxX - minX), 0.86 / (1.6 * Math.max(0.01, maxY - minY)));
  const W = (maxX - minX) * sc, Hh = (maxY - minY) * sc * 1.6;
  const pins = {};
  for (const s of scenes) {
    const k = s.sceneId; if (!pos[k]) continue;
    // 開いたときに見る方向：カメラは -z を向き、最初の向き（度）だけ左へ回る。それを場面の回り具合で間取り図にそろえる
    const r = THREE.MathUtils.degToRad(s.rotate || 0); const f = rot({ x: -Math.sin(r), y: -Math.cos(r) }, phi[k]);
    pins[k] = { floor: FL.floor || FL.data.floors[0].id, x: (1 - W) / 2 + (pos[k].x - minX) * sc, y: (1 - Hh) / 2 + (pos[k].y - minY) * sc * 1.6, h: Math.round(THREE.MathUtils.radToDeg(Math.atan2(f.x, -f.y))), r: Math.round(THREE.MathUtils.radToDeg(phi[k])) % 360 };   // r：写真の回り具合（コンテンツのピンの向きに使う）
  }
  return pins;
}
// ===== 部屋のブロックを自動で作る（2026-12-21 田中さん「自動に四角いブロックに分けて」）
//   ピンのある紙を、ピンどうしのいちばん広いすき間で縦か横に切ることをくり返し、1つのブロックに1つの場面が入るように四角く分ける。
//   名前が同じ場面（通路-1・通路-2、浴場-1・浴場-2 など）のブロックがとなり合ったら、1つの部屋にまとめる。ピンを動かすと作り直す
const flBase = (t) => String(t || "").replace(/[\s\-－_]*[0-9０-９]+$/, "").trim() || String(t || "");   // 「ー」（のばす音）は区切りにしない（リハビリコーナー-1 → リハビリコーナー）
function flBlocks(items) {
  const out = [];
  const cut = (list, r) => {
    if (list.length <= 1) { out.push({ r, ids: list.map((i) => i.id), base: list[0] ? flBase(list[0].t) : "" }); return; }
    const xs = list.map((i) => i.x), ys = list.map((i) => i.y);
    const spX = Math.max(...xs) - Math.min(...xs), spY = (Math.max(...ys) - Math.min(...ys)) / 1.6;   // 縦は紙の 1/1.6 の長さ
    const ax = spX >= spY ? "x" : "y";
    const sorted = [...list].sort((a, b) => a[ax] - b[ax]);
    let k = Math.floor(sorted.length / 2), best = -1;
    for (let i = 1; i < sorted.length; i++) { const g = sorted[i][ax] - sorted[i - 1][ax]; const bal = Math.min(i, sorted.length - i) / sorted.length; const sc = g * (0.6 + bal); if (sc > best) { best = sc; k = i; } }
    const at = (sorted[k - 1][ax] + sorted[k][ax]) / 2;
    if (ax === "x") { cut(sorted.slice(0, k), { ...r, x2: at }); cut(sorted.slice(k), { ...r, x1: at }); }
    else { cut(sorted.slice(0, k), { ...r, y2: at }); cut(sorted.slice(k), { ...r, y1: at }); }
  };
  cut(items, { x1: 0.02, y1: 0.03, x2: 0.98, y2: 0.97 });
  // 同じ名前でとなり合うブロックを1つにまとめる（くっつけても四角になるときだけ）
  const eq = (a, b) => Math.abs(a - b) < 1e-6;
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < out.length && !again; i++) for (let j = i + 1; j < out.length && !again; j++) {
      const A = out[i], B = out[j]; if (!A.base || A.base !== B.base) continue; const a = A.r, b = B.r; let m = null;
      if (eq(a.x1, b.x1) && eq(a.x2, b.x2) && (eq(a.y2, b.y1) || eq(b.y2, a.y1))) m = { x1: a.x1, x2: a.x2, y1: Math.min(a.y1, b.y1), y2: Math.max(a.y2, b.y2) };
      else if (eq(a.y1, b.y1) && eq(a.y2, b.y2) && (eq(a.x2, b.x1) || eq(b.x2, a.x1))) m = { y1: a.y1, y2: a.y2, x1: Math.min(a.x1, b.x1), x2: Math.max(a.x2, b.x2) };
      if (m) { A.r = m; A.ids.push(...B.ids); out.splice(j, 1); again = true; }
    }
  }
  return out;
}
const flColor = (name) => /通路|廊下|ホール/.test(name) ? "#f1f4f3" : /中庭|庭|外|駐車|景色|テラス/.test(name) ? "#eaf5e8" : /浴|脱衣|トイレ|洗/.test(name) ? "#eaf3f8" : /リハビリ|機能訓練/.test(name) ? "#f3eef8" : /部屋|個室|居室|寝/.test(name) ? "#ffffff" : /入口|エントランス|玄関|受付/.test(name) ? "#eef8f4" : "#f8f5ec";
// 同じ大きさのマス目に場面を入れる：紙を「横:縦＝1.6:1」に近いマス目に分け、置いた位置にいちばん近いあいたマスへ入れる
function flGrid(items) {
  const N = items.length; let cols = Math.max(1, Math.ceil(Math.sqrt(N * 1.6 * 1.3))); let rows = Math.max(1, Math.ceil((N * 1.3) / cols)); while (cols * rows < N) rows++;
  const cw = 1 / cols, ch = 1 / rows; const pairs = [];
  for (const it of items) for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const cx = (c + 0.5) * cw, cy = (r + 0.5) * ch; pairs.push({ id: it.id, key: `${c},${r}`, cx, cy, d: Math.hypot((it.x - cx) * 1.6, it.y - cy) }); }
  pairs.sort((a, b) => a.d - b.d);
  const cell = {}, used = new Set();
  for (const p of pairs) { if (cell[p.id] || used.has(p.key)) continue; used.add(p.key); const pad = 0.006; cell[p.id] = { cx: p.cx, cy: p.cy, w: cw - pad * 2, h: ch - pad * 2 * 1.6, key: p.key }; }
  return { cell, cols, rows, cw, ch };
}
// コンテンツの丸の文字と色（2026-12-21 田中さん「タグの名前も変えたい 画像→画・動画→動・移動→移・リンク→リ・モーダル→モ」）
const FL_DOT = { panel: ["画", "#1d9e75"], modal: ["モ", "#1f4e8c"], video: ["動", "#c2681f"], link: ["リ", "#7a4a9c"], move: ["移", "#56706a"], glb: ["3D", "#3b6f86"], other: ["・", "#6b857b"] };
const FL_TAGS = ["panel", "modal", "video", "link", "move", "glb"];
async function flAutoRun(ask) {
  if (!FL.data || !st.data) return;
  const has = Object.keys(FL.data.pins).length;
  if (ask && has && !(await seAsk(`いま置いてある${has}個のピンを、自動で作った置き方に置きかえますか？`, "自動で作る"))) return;
  const pins = flAuto(); if (!Object.keys(pins).length) { say("移動のボタンが見つからず、自動では作れませんでした"); return; }
  FL.data.pins = pins; FL.data.auto = true; FL.floor = Object.values(pins)[0].floor;
  flSave("間取りを自動で作りました（移動のボタンの向きから作った目安です。ピンはドラッグで直せます）"); flDraw();
}
async function flImgData(file) {
  if (/pdf/i.test(file.type)) throw new Error("PDF は、画像（PNG・JPEG）にしてから入れてください");
  const url = URL.createObjectURL(file);
  try {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("画像を読めませんでした")); i.src = url; });
    const sc = Math.min(1, 2400 / Math.max(im.naturalWidth, im.naturalHeight)); const c = document.createElement("canvas");
    c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
    const x = c.getContext("2d"); x.fillStyle = "#ffffff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.86);
  } finally { URL.revokeObjectURL(url); }
}
document.addEventListener("click", async (e) => {
  const vw = e.target.closest("#seViewSw [data-vw]"); if (vw) { setView(vw.dataset.vw); return; }
  if (!FL.on || !e.target.closest("#seFloor")) return;
  const f = e.target.closest("[data-flf]"); if (f) { FL.floor = f.dataset.flf; flDraw(); return; }
  const tg = e.target.closest("[data-fltag]"); if (tg) { const t = tg.dataset.fltag; FL.only = !t || FL.only === t ? "" : t; try { localStorage.setItem("seFlOnly", FL.only); } catch {} flDraw(); return; }
  if (e.target.closest("[data-flpdf]")) { flPdf(); return; }
  if (e.target.closest("[data-fladd]")) { const n = FL.data.floors.length + 1; let id = `f${n}`; while (FL.data.floors.some((x) => x.id === id)) id += "b"; FL.data.floors.push({ id, name: `${n}階`, image: null }); FL.floor = id; flSave(); flDraw(); return; }
  const go = e.target.closest("[data-flgo]"); if (go) { e.preventDefault(); FL.sel = go.dataset.flgo; if (FL.data.pins[FL.sel]) FL.floor = FL.data.pins[FL.sel].floor; flDraw(); return; }
  if (e.target.id === "flOpen3d" && FL.sel) { const id = FL.sel; setView("3d"); if ($("seScene")) $("seScene").value = id; openScene(id); return; }
  if (e.target.id === "flAuto") { flAutoRun(true); return; }
  const dot = e.target.closest("[data-fldot]"); if (dot) { const sc = dot.dataset.flsc, hid = Number(dot.dataset.fldot);
    // 押したら3Dへは行かず、右にプレビューを出す（2026-12-21 田中さん「ピンをクリックしたら3Dに行くのではなく、プレビューが出るように」）。3Dはプレビューのボタンから
    FL.dot = hid; FL.sel = sc; FL.edge = null; flDraw(); return; }
  const d3 = e.target.closest("[data-fldot3d]"); if (d3) { const h = st.data.hotspots.find((x) => x.id === Number(d3.dataset.fldot3d)); if (h) flOpenDot(String(h.acf?.["put-scene-id"] || ""), h.id); return; }
  if (e.target.closest("[data-fldotx]")) { FL.dot = null; flDraw(); return; }
  if (e.target.closest("[data-fledge-x]")) { FL.edge = null; FL.pick = null; flDraw(); return; }
  const pk = e.target.closest("[data-flpick]"); if (pk) { const id = Number(pk.dataset.flpick); FL.pick = FL.pick === id ? null : id; flDraw(); if (FL.pick) say("つなぎたい場面のピンを押してください"); return; }
  const ed = e.target.closest("[data-fle]"); if (ed) { const [a, b] = ed.getAttribute("data-fle").split("|"); FL.edge = [a, b]; FL.dot = null; FL.pick = null; flDraw(); return; }
  if (e.target.id === "flUnpin" && FL.sel) { delete FL.data.pins[FL.sel]; flSave(); flDraw(); return; }
  if (e.target.id === "flImgDel") { const fl = FL.data.floors.find((x) => x.id === FL.floor); if (fl) fl.image = null; flSave(); flDraw(); return; }
  if (e.target.id === "flFloorDel") {
    const fl = FL.data.floors.find((x) => x.id === FL.floor); if (!fl || FL.data.floors.length < 2) return;
    const n = Object.values(FL.data.pins).filter((p) => p.floor === fl.id).length;
    if (!(await seAsk(`「${fl.name}」を消しますか？${n ? `\n置いてある${n}個のピンは「まだ置いていない場面」に戻ります。` : ""}`, "消す"))) return;
    for (const [k, p] of Object.entries(FL.data.pins)) if (p.floor === fl.id) delete FL.data.pins[k];
    FL.data.floors = FL.data.floors.filter((x) => x.id !== fl.id); FL.floor = FL.data.floors[0].id; flSave(); flDraw();
  }
});
document.addEventListener("change", async (e) => {
  if (!FL.on) return;
  if (e.target.id === "flFloorName") { const fl = FL.data.floors.find((x) => x.id === FL.floor); if (fl) { fl.name = e.target.value.trim().slice(0, 30) || fl.name; flSave(); flDraw(); } }
  else if (e.target.id === "flHead") flSave();
  else if (e.target.matches("[data-flto]")) { flSetTo(Number(e.target.dataset.flto), e.target.value); }
  else if (e.target.id === "flBlk") { FL.data.blocks = e.target.checked; flSave(); flDraw(); }
  else if (e.target.id === "flImg") {
    const file = e.target.files && e.target.files[0]; if (!file) return; const fl = FL.data.floors.find((x) => x.id === FL.floor);
    try { flStatus("画像を入れています…"); const dataUrl = await flImgData(file); const r = await api("/api/space/map-image", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: FL.site, dataUrl }) }); if (fl && r.id) { fl.image = r.id; flSave("画像を入れました"); flDraw(); } }
    catch (err) { flStatus(`入れられませんでした：${err.message}`); }
  }
});
document.addEventListener("input", (e) => { if (e.target.id !== "flHead" || !FL.on) return; const p = FL.data.pins[FL.sel]; if (!p) return; p.h = Number(e.target.value); $("flHeadV").textContent = `${p.h}°`; const c = $("flCone"); if (c) c.style.transform = `rotate(${p.h}deg)`; });
// 線のつまみをドラッグして、ほかの場面のピンの上で離すと、そのボタンの行き先をその場面にする
document.addEventListener("pointerdown", (e) => {
  const eh = FL.on && e.target.closest(".fl-eh"); if (!eh) return; e.preventDefault(); e.stopPropagation();
  const hid = Number(eh.dataset.fleh), from = eh.dataset.flfrom; const P = $("flPaper"); const r0 = P.getBoundingClientRect();
  const a = FL.dpos[from]; if (!a) return; const svg = P.querySelector("svg");
  const ln = document.createElementNS("http://www.w3.org/2000/svg", "line"); ln.setAttribute("x1", a.x * r0.width); ln.setAttribute("y1", a.y * r0.height); ln.setAttribute("stroke", "#e8913f"); ln.setAttribute("stroke-width", "4"); ln.setAttribute("stroke-dasharray", "8 6"); ln.setAttribute("stroke-linecap", "round"); svg.appendChild(ln);
  const near = (ev) => { const r = P.getBoundingClientRect(); let best = null, bd = 28; for (const [id, q] of Object.entries(FL.dpos)) { if (id === from) continue; const d = Math.hypot(q.x * r.width - (ev.clientX - r.left), q.y * r.height - (ev.clientY - r.top)); if (d < bd) { bd = d; best = id; } } return best; };
  const mv = (ev) => { const r = P.getBoundingClientRect(); ln.setAttribute("x2", ev.clientX - r.left); ln.setAttribute("y2", ev.clientY - r.top); eh.style.left = `${((ev.clientX - r.left) / r.width) * 100}%`; eh.style.top = `${((ev.clientY - r.top) / r.height) * 100}%`; const t = near(ev); P.querySelectorAll(".fl-pin.drop").forEach((x) => x.classList.remove("drop")); if (t) P.querySelector(`.fl-pin[data-flpin="${CSS.escape(t)}"]`)?.classList.add("drop"); };
  const up = (ev) => { document.removeEventListener("pointermove", mv, true); document.removeEventListener("pointerup", up, true); const t = near(ev); if (t) flSetTo(hid, t); else flDraw(); };
  mv(e); document.addEventListener("pointermove", mv, true); document.addEventListener("pointerup", up, true);
}, true);
// ピンを動かす・押す・ダブルクリック／まだ置いていない場面をドラッグして置く
document.addEventListener("pointerdown", (e) => {
  if (!FL.on) return;
  const pin = e.target.closest(".fl-pin"), un = e.target.closest(".fl-un"); if (!pin && !un) return;
  e.preventDefault(); const id = (pin || un).dataset.flpin || (pin || un).dataset.flun; const P = $("flPaper");
  const x0 = e.clientX, y0 = e.clientY; let moved = false, ghost = null;
  const at = (ev) => { const r = P.getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, inside: ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom }; };
  const mv = (ev) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; moved = true;
    if (pin) { const q = at(ev); const p = FL.data.pins[id]; p.x = Math.max(0, Math.min(1, q.x)); p.y = Math.max(0, Math.min(1, q.y)); pin.style.left = `${p.x * 100}%`; pin.style.top = `${p.y * 100}%`; const lab = pin.nextElementSibling; if (lab && lab.classList.contains("fl-lab")) { lab.style.left = pin.style.left; lab.style.top = pin.style.top; } }
    else { if (!ghost) { ghost = document.createElement("div"); ghost.className = "fl-ghost"; ghost.textContent = flTitle(id); ovRoot().appendChild(ghost); } ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; }
  };
  const up = (ev) => {
    document.removeEventListener("pointermove", mv, true); document.removeEventListener("pointerup", up, true); if (ghost) ghost.remove();
    if (!moved) {
      // 続けて2回押したら 3D で開く（1回目で描き直すので、ブラウザのダブルクリックは届かない）
      const now = Date.now();
      if (pin && FL.pick) { const h = st.data.hotspots.find((x) => x.id === FL.pick); if (h && String(h.acf?.["put-scene-id"] || "") !== id) { flSetTo(FL.pick, id); return; } }
      FL.last = { id, t: now }; FL.sel = id; FL.dot = null; flDraw(); return;
    }
    if (pin) {
      // マス目のときは、離したマスへ入れる（そこに別の場面があれば入れかえる）。いまの並びをそのまま覚えさせてから動かす
      if (FL.grid) { const g = FL.grid; const q = at(ev); const c = Math.max(0, Math.min(g.cols - 1, Math.floor(q.x / g.cw))), r = Math.max(0, Math.min(g.rows - 1, Math.floor(q.y / g.ch))); const key = `${c},${r}`;
        const from = g.cell[id]; for (const [k, cc] of Object.entries(g.cell)) { const p = FL.data.pins[k]; if (p) { p.x = cc.cx; p.y = cc.cy; } }
        const other = Object.keys(g.cell).find((k) => g.cell[k].key === key && k !== id); const me = FL.data.pins[id];
        me.x = (c + 0.5) * g.cw; me.y = (r + 0.5) * g.ch; if (other && from) { FL.data.pins[other].x = from.cx; FL.data.pins[other].y = from.cy; } }
      FL.sel = id; flSave(); flDraw(); return;
    }
    const q = at(ev); if (!q.inside) return;
    FL.data.pins[id] = { floor: FL.floor, x: Math.max(0, Math.min(1, q.x)), y: Math.max(0, Math.min(1, q.y)), h: 0 }; FL.sel = id; flSave(`「${flTitle(id)}」を置きました`); flDraw();
  };
  document.addEventListener("pointermove", mv, true); document.addEventListener("pointerup", up, true);
});
window.addEventListener("resize", () => { if (FL.on) flDraw(); });
// 画像の枠 ⇔ 動画の枠に変える（2026-12-20 田中さん「画像の枠を動画に変えたりもできるようにしたい。その逆も」）。
//   同じ場所・同じ向きのまま、見えている横幅をそろえて、種類と中身を入れかえる。形が変わるので、保存を待たずにすぐ空間に入れる
//   （入れる前の形は控えに残すので、「元に戻す」で戻せる）
const mediaMeta = (url, kind) => new Promise((res) => {
  if (kind === "image") { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(null); im.src = proxied(url); return; }
  const e = _thumb.get(url); if (e && e.w) return res({ w: e.w, h: e.h });
  const v = document.createElement("video"); v.muted = true; v.preload = "metadata"; v.playsInline = true;
  const tm = setTimeout(() => res(null), 15000);
  v.addEventListener("loadedmetadata", () => { clearTimeout(tm); res(v.videoWidth ? { w: v.videoWidth, h: v.videoHeight } : null); v.removeAttribute("src"); v.load(); }, { once: true });
  v.addEventListener("error", () => { clearTimeout(tm); res(null); }, { once: true });
  v.src = proxied(url);
});
// いま見えている横幅（空間の中の大きさ）。画像は板の幅×倍率、動画は「画素数÷1000」×倍率
async function visWidth(h) {
  const tpl = document.createElement("template"); tpl.innerHTML = h.html || ""; const el = [...tpl.content.querySelectorAll("*")].find((x) => /^A-/.test(x.tagName)); if (!el) return 1.6;
  const sx = Number(String(el.getAttribute("scale") || "1").trim().split(/\s+/)[0]) || 1;
  if (h.acf?.type === "video") { const u = acfUrl(h.acf?.video_file); const m = u ? await mediaMeta(u, "video") : null; return (m ? m.w / 1000 : 0.64) * sx; }
  const g = String(el.getAttribute("geometry") || ""); const gw = (g.match(/width:\s*([\d.]+)/) || [])[1];
  return (Number(el.getAttribute("width")) || Number(gw) || 1) * sx;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mconv]"); if (!b || !st.sel) return;
  const id = st.sel; const to = b.dataset.mconv; const h = st.data.hotspots.find((x) => x.id === id); if (!h) return;
  if (!st.canSave) { say("この空間は書きかえられません"); return; }
  if (st.dirty.has(id) || st.fields.has(id)) {
    if (!(await seAsk("このホットスポットに、保存していない直しがあります。先に保存してから変えますか？", "保存して続ける"))) return;
    await saveAll(); if (st.dirty.has(id) || st.fields.has(id)) return;
  }
  const pick = await mpOpen(to); if (!pick) return;
  const nm = to === "video" ? "動画" : "画像";
  if (!(await seAsk(`この枠を${nm}に変えて、すぐ本番の空間に入れます。同じ場所・同じ横幅のまま入れかえます（「元に戻す」で戻せます）`, `${nm}に変える`))) return;
  try {
    say(`${nm}に変えています…`);
    const W = await visWidth(st.data.hotspots.find((x) => x.id === id) || h); const m = await mediaMeta(pick.url, to);
    const body = { site: st.site, to, mediaId: pick.id };
    if (to === "video") body.scale = Number((W / ((m ? m.w : 640) / 1000)).toFixed(3));
    else { body.w = Number(W.toFixed(3)); body.h = Number((W * (m && m.w ? m.h / m.w : 9 / 16)).toFixed(3)); }
    const cr = await api(`/api/space/hotspot/${id}/convert`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (cr && cr.backupId) setLast("undo", new Map([[id, cr.backupId]]));   // 右上の「1つ前に戻す」で戻せるように
    const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true });
    if (st.wraps.has(id)) select(id);
    say(`${nm}に変えました。本番の空間にも入っています`);
  } catch (err) { say(""); alert(`${nm}に変えられませんでした：${err.message}`); }
});
// メディアを選ぶ小窓（画像・動画・3D）。空間のメディアから選ぶか、パソコンから上げる
const MP = { media: null };
function mpOpen(kind) {
  return new Promise(async (resolve) => {
    const old = document.getElementById("seMp"); if (old) old.remove();
    const bg = document.createElement("div"); bg.id = "seMp"; bg.className = "se-md";
    const nm = { image: "画像", video: "動画", glb: "3D" }[kind];
    bg.innerHTML = `<div class="se-md-box" style="height:min(640px,calc(100vh - 24px))"><div class="se-md-hd"><div class="se-md-ttl">${nm}を選ぶ<span>空間のメディアから選ぶか、パソコンから上げます</span></div>
      <label class="se-btn ghost" style="cursor:pointer">パソコンから上げる<input type="file" id="seMpUp" accept="${kind === "image" ? "image/*" : kind === "video" ? "video/*" : ".glb,.gltf"}" style="display:none"></label>
      <button type="button" class="se-md-x" data-mp="x" title="閉じる"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="md-pkmsg" id="seMpMsg" style="padding:0 14px"></div><div class="md-pkg" id="seMpList" style="padding:0 14px 14px">読んでいます…</div></div>`;
    ovRoot().appendChild(bg);
    const done = (v) => { bg.remove(); resolve(v); };
    bg.addEventListener("click", (e) => { if (e.target.closest("[data-mp=x]") || e.target === bg) return done(null); const it = e.target.closest("[data-mpid]"); if (it) done({ id: Number(it.dataset.mpid), url: it.dataset.mpurl }); });
    bg.querySelector("#seMpUp").addEventListener("change", async (e) => {
      const fi = e.target.files && e.target.files[0]; if (!fi) return; const msg = bg.querySelector("#seMpMsg");
      if (fi.size > 20 * 1024 * 1024) { msg.textContent = "20MB を超えるファイルは上げられません"; return; }
      msg.textContent = "上げています…";
      try { const fd = new FormData(); fd.append("site", st.site); fd.append("file", fi); const r = await api("/api/space/media", { method: "POST", body: fd }); MP.media = null; MD.media = null; if (r.id && r.url) done({ id: r.id, url: r.url }); else msg.textContent = "上げましたが、ファイルの番号が分かりませんでした"; }
      catch (err) { msg.textContent = `上げられませんでした：${err.message}`; }
    });
    if (!MP.media || MP.media.site !== st.site) { try { const r = await fetch(`${st.site}/wp-json/wp/v2/media?per_page=100&_fields=id,source_url,media_type,mime_type,media_details`); MP.media = { site: st.site, items: r.ok ? await r.json() : [] }; } catch { MP.media = { site: st.site, items: [] }; } }
    const items = MP.media.items.filter((m) => kind === "image" ? m.media_type === "image" : kind === "video" ? /^video\//.test(m.mime_type || "") : /\.(glb|gltf)$/i.test(m.source_url || ""));
    const L = bg.querySelector("#seMpList"); if (!L) return;
    L.innerHTML = items.map((m) => { const th = m.media_type === "image" ? (m.media_details?.sizes?.medium?.source_url || m.media_details?.sizes?.thumbnail?.source_url || m.source_url) : ""; return `<button type="button" class="md-pki" data-mpid="${m.id}" data-mpurl="${esc(m.source_url)}" title="${esc(fileName(m.source_url))}">${th ? `<img src="${esc(th)}" alt="" loading="lazy">` : `<span>${esc(fileName(m.source_url).slice(0, 40))}</span>`}</button>`; }).join("") || `<div class="md-empty">まだありません。「パソコンから上げる」で上げてください</div>`;
  });
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mrep]"); if (!b || !st.sel) return;
  const id = st.sel; const kind = b.dataset.mrep; const pick = await mpOpen(kind); if (!pick) return;
  const f = st.fields.get(id) || { acf: {} }; f.acf = f.acf || {};
  if (kind === "image") { f.imgPick = pick.url; st.imgOver.set(id, pick.url); }
  else if (kind === "video") { f.acf.video_file = String(pick.id); f.vidPick = pick.url; }
  else if (kind === "glb") { f.acf["file-glb"] = String(pick.id); f.glbPick = pick.url; }
  st.fields.set(id, f); updSave(); updMenuBadge(); renderMenuSel(); renderList();
  if (st.scene && kind !== "glb") openScene(st.scene.sceneId, { keepView: true });
  say(`${{ image: "画像", video: "動画", glb: "3D" }[kind]}を差し替えました。上の「保存」で本番に入ります`);
});

// ===== モーダル（押すと開く窓）の中身を直す（2026-12-18 田中さん「エディタからモーダルの中身を変えれるようにしたい」） =====
//   窓の中身は ACF の「hotspot-edit」に HTML で入っている（足羽では 文・画像・YouTube がほとんど）。
//   HTML を知らなくても直せるよう、中身を「文・画像・YouTube・動画・HTML」の段に分けて、段ごとに直す・足す・並べ替える・消す。
//   決めると、ほかの直しと同じく「保存」を待つ（保存で本番に入る。元に戻すも今までどおり）
const MD = { id: 0, blocks: [], htmlMode: false, media: null };
const ytId = (u) => (String(u || "").match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([\w-]{6,20})/) || [])[1] || "";
// 見せる前に、動くもの（script・on〜・javascript:）を外す（エディタの画面の中で勝手に動かないように）
function mdClean(html) {
  const d = new DOMParser().parseFromString(`<div>${String(html || "")}</div>`, "text/html");
  d.querySelectorAll("script,style,object,embed,form").forEach((e) => e.remove());
  d.querySelectorAll("*").forEach((e) => { for (const a of [...e.attributes]) { if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) e.removeAttribute(a.name); } });
  return d.body.firstChild.innerHTML;
}
function mdParse(html) {
  const d = new DOMParser().parseFromString(`<div>${String(html || "")}</div>`, "text/html"); const out = [];
  for (const n of [...d.body.firstChild.childNodes]) {
    if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) out.push({ t: "text", text: t }); continue; }
    if (n.nodeType !== 1) continue;
    const raw = n.outerHTML; const tag = n.tagName.toLowerCase();
    const only = (sel) => { const c = [...n.querySelectorAll("*")]; return c.length && c.every((e) => e.matches(sel)) && !n.textContent.trim(); };
    const ifr = tag === "iframe" ? n : n.querySelector("iframe");
    if (ifr && ytId(ifr.getAttribute("src")) && (tag === "iframe" || only("iframe,br"))) { const m = String(ifr.getAttribute("style") || "").match(/width:\s*(\d+)%/); out.push({ t: "yt", url: `https://youtu.be/${ytId(ifr.getAttribute("src"))}`, w: m ? Number(m[1]) : 100, raw }); continue; }
    const vid = tag === "video" ? n : null;
    if (vid) { const m = String(vid.getAttribute("style") || "").match(/width:\s*(\d+)%/); out.push({ t: "video", url: vid.getAttribute("src") || vid.querySelector("source")?.getAttribute("src") || "", w: m ? Number(m[1]) : 100, raw }); continue; }
    const img = tag === "img" ? n : n.querySelector("img");
    const pw = (el) => { const m = String(el.getAttribute("style") || "").match(/width:\s*(\d+)%/); return m ? Number(m[1]) : 100; };   // 窓の中での大きさ（横幅の％）
    if (img && (tag === "img" || only("img,a,br"))) { const a = img.closest("a"); out.push({ t: "img", url: img.getAttribute("src") || "", href: a ? a.getAttribute("href") || "" : "", w: pw(img), raw }); continue; }
    const lk = n.querySelectorAll("a"); if (tag === "p" && lk.length === 1 && [...n.querySelectorAll("*")].every((e) => e.tagName === "A" || e.tagName === "BR") && lk[0].textContent.trim() === n.textContent.trim()) { out.push({ t: "link", text: lk[0].textContent.trim(), url: lk[0].getAttribute("href") || "", raw }); continue; }
    if (tag === "p" && [...n.querySelectorAll("*")].every((e) => e.tagName === "BR")) { const t = n.innerHTML.replace(/<br\s*\/?>/gi, "\n").replace(/&nbsp;/g, " "); const tx = new DOMParser().parseFromString(t, "text/html").body.textContent; if (tx.trim()) { const fm = String(n.getAttribute("style") || "").match(/font-size:\s*([\d.]+)em/); out.push({ t: "text", text: tx.replace(/^\n+|\n+$/g, ""), fs: fm ? Number(fm[1]) : 1, raw }); } continue; }
    if (!n.textContent.trim() && !n.querySelector("img,iframe,video")) continue;   // 中身の無い段（<p>&nbsp;</p> など）は落とす
    out.push({ t: "html", html: raw, raw });
  }
  return out;
}
function mdBlockHtml(b) {
  if (b.raw && !b.dirty) return b.raw;   // さわっていない段は、元の HTML のまま返す（属性などを変えない）
  const e = (v) => esc(v);
  const W = Number(b.w) || 100; const big = W > 100 ? "max-width:none;" : "";   // 100％を超えるときは、空間の「画像は窓の幅まで」の決まりを外す
  const ws = W !== 100 ? ` style="width:${W}%;${big}height:auto"` : "";   // 窓の中での大きさ（横幅の％。100％は付けない）
  if (b.t === "text") { const fs = Number(b.fs) || 1; const st0 = fs !== 1 ? ` style="font-size:${fs}em"` : ""; return String(b.text || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p${st0}>${e(p).replace(/\n/g, "<br>")}</p>`).join("\n"); }
  if (b.t === "img") { if (!b.url) return ""; const im = `<img class="alignnone" src="${e(b.url)}" alt=""${ws} />`; return `<p${W < 100 ? ' style="text-align:center"' : ""}>${b.href ? `<a href="${e(b.href)}" target="_blank" rel="noopener">${im}</a>` : im}</p>`; }
  if (b.t === "yt") { const id = ytId(b.url); return id ? `<p${W < 100 ? ' style="text-align:center"' : ""}><iframe width="500" height="281" src="https://www.youtube.com/embed/${id}"${W !== 100 ? ` style="width:${W}%;${big}aspect-ratio:16/9;height:auto"` : ""} frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></p>` : ""; }
  if (b.t === "video") return b.url ? `<video src="${e(b.url)}" controls playsinline style="width:${W}%;${big}"></video>` : "";
  if (b.t === "link") return b.url ? `<p><a href="${e(b.url)}" target="_blank" rel="noopener">${e(b.text || b.url)}</a></p>` : "";
  return String(b.html || "");
}
const mdHtml = () => MD.blocks.map(mdBlockHtml).filter(Boolean).join("\n");
function mdBox(h) {
  const v = String(curVal(h, "hotspot-edit") || ""); const bl = mdParse(v);
  const cnt = (t) => bl.filter((b) => b.t === t).length;
  const txt = bl.filter((b) => b.t === "text").map((b) => b.text).join(" ").replace(/\s+/g, " ").slice(0, 60);
  const sum = [cnt("text") ? `文${cnt("text")}` : "", cnt("img") ? `画像${cnt("img")}` : "", cnt("yt") ? `YouTube${cnt("yt")}` : "", cnt("video") ? `動画${cnt("video")}` : "", cnt("link") ? `リンク${cnt("link")}` : "", cnt("html") ? `HTML${cnt("html")}` : ""].filter(Boolean).join("・") || "まだ空です";
  return `<div class="sm-h">押したときに開く窓の中身</div>
      <div class="sm-mdsum"><div class="sm-mdk">${esc(sum)}</div>${txt ? `<div class="sm-mdt">${esc(txt)}${txt.length >= 60 ? "…" : ""}</div>` : ""}</div>
      <button type="button" class="se-btn" id="seMdOpen" style="width:100%;margin-top:6px">窓の中身を直す</button>`;
}
async function mdOpen() {
  const id = st.sel; const h = id && st.data.hotspots.find((x) => x.id === id); if (!h) return;
  MD.id = id; MD.htmlMode = false; MD.touched = false;
  // まだこの画面で直していなければ、WordPress に入っているそのままの中身を読んでから出す（公開の読み出しは表示用に整えた形のため）
  const f = st.fields.get(id); let src = String(curVal(h, "hotspot-edit") || "");
  if (!(f && f.acf && Object.prototype.hasOwnProperty.call(f.acf, "hotspot-edit"))) { try { const r = await api(`/api/space/hotspot/${id}/modal-raw?site=${encodeURIComponent(st.site)}`); if (r && r.found) src = r.html; } catch {} }
  MD.src = src; MD.blocks = mdParse(src);
  const old = document.getElementById("seMd"); if (old) old.remove();
  const bg = document.createElement("div"); bg.id = "seMd"; bg.className = "se-md";
  bg.innerHTML = `<div class="se-md-box" role="dialog" aria-modal="true">
    <div class="se-md-hd"><div class="se-md-ttl">窓の中身<span>${esc(curVal(h, "btn-text") || h.title || "")}</span></div>
      <button type="button" class="se-md-x" data-md="cancel" title="閉じる（直したものは捨てる）"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
    <div class="se-md-body"><div class="se-md-ed"><div id="seMdList"></div>
      <div class="se-md-add"><span>足す：</span><button type="button" data-mdadd="text">文</button><button type="button" data-mdadd="img">画像</button><button type="button" data-mdadd="yt">YouTube</button><button type="button" data-mdadd="video">動画</button><button type="button" data-mdadd="link">リンク</button><button type="button" data-mdadd="html">HTML</button></div>
      <textarea id="seMdHtml" class="sm-text se-md-raw" spellcheck="false" style="display:none"></textarea></div>
      <div class="se-md-pv"><div class="se-md-pvh">見え方（だいたい）</div><div class="se-md-card" id="seMdPv"></div></div></div>
    <div class="se-md-ft"><button type="button" class="se-btn ghost" data-md="html" id="seMdMode">HTMLで直す</button><span class="se-md-note">決めたら、上の「保存」で本番に入ります</span><button type="button" class="se-btn ghost" data-md="cancel">やめる</button><button type="button" class="se-btn" data-md="ok">決める</button></div></div>
    <div class="se-md-pick" id="seMdPick" style="display:none"></div>`;
  ovRoot().appendChild(bg); mdDraw();
}
function mdDraw() {
  const L = $("seMdList"); if (!L) return;
  const ic = { up: '<path d="M12 18V6M6 12l6-6 6 6"/>', down: '<path d="M12 6v12M6 12l6 6 6-6"/>', del: '<path d="M6 6l12 12M18 6L6 18"/>' };
  const svg = (k) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${ic[k]}</svg>`;
  const nm = { text: "文", img: "画像", yt: "YouTube", video: "動画", link: "リンク", html: "HTML" };
  L.innerHTML = MD.blocks.length ? MD.blocks.map((b, i) => `<div class="md-b" data-i="${i}"><div class="md-bh"><span class="md-bk md-${b.t}">${nm[b.t]}</span><span style="flex:1"></span>
      ${["img", "yt", "video"].includes(b.t) ? `<select class="md-sz" data-mdf="w" title="窓の中での大きさ">${MD_SIZES.map((v) => `<option value="${v}" ${Number(b.w || 100) === v ? "selected" : ""}>大きさ ${v}%</option>`).join("")}</select>` : b.t === "text" ? `<select class="md-sz" data-mdf="fs" title="文字の大きさ">${[[1, "文字 ふつう"], [1.25, "文字 大きく"], [1.5, "文字 もっと大きく"], [0.85, "文字 小さく"]].map(([v, l]) => `<option value="${v}" ${Number(b.fs || 1) === v ? "selected" : ""}>${l}</option>`).join("")}</select>` : ""}
      <button type="button" data-mdmv="-1" title="上へ" ${i ? "" : "disabled"}>${svg("up")}</button><button type="button" data-mdmv="1" title="下へ" ${i < MD.blocks.length - 1 ? "" : "disabled"}>${svg("down")}</button><button type="button" class="md-del" data-mddel title="この段を消す">${svg("del")}</button></div>
      ${b.t === "text" ? `<textarea class="sm-text" data-mdf="text" rows="${Math.min(10, Math.max(3, String(b.text || "").split("\n").length + 1))}" placeholder="文を入れる（空いた行で段落を分けます）">${esc(b.text || "")}</textarea>`
      : b.t === "img" ? `<div class="md-img">${b.url ? `<img src="${esc(b.url)}" alt="">` : `<div class="md-none">画像を選んでください</div>`}<div class="md-imgb"><button type="button" class="se-btn ghost" data-mdpick="image">画像を選ぶ・上げる</button><input class="sm-text" data-mdf="href" type="url" placeholder="押したら開くリンク（なくてよい）" value="${esc(b.href || "")}"></div></div>`
      : b.t === "yt" ? `<input class="sm-text" data-mdf="url" type="url" placeholder="YouTube のアドレス（https://youtu.be/… など）" value="${esc(b.url || "")}">${b.url && !ytId(b.url) ? '<div class="md-warn">YouTube のアドレスとして読めません</div>' : ""}`
      : b.t === "link" ? `<input class="sm-text" data-mdf="text" placeholder="見せる文字（例：採用サイトを見る）" value="${esc(b.text || "")}"><input class="sm-text" data-mdf="url" type="url" placeholder="https://…" value="${esc(b.url || "")}">${b.url && !/^(https?:\/\/|mailto:|tel:)/i.test(b.url) ? '<div class="md-warn">https:// から入れてください</div>' : ""}`
      : b.t === "video" ? `<div class="md-img"><div class="md-none">${b.url ? esc(decodeURIComponent(String(b.url).split("/").pop())) : "動画を選んでください"}</div><div class="md-imgb"><button type="button" class="se-btn ghost" data-mdpick="video">動画を選ぶ・上げる</button></div></div>`
      : `<textarea class="sm-text" data-mdf="html" rows="4" spellcheck="false" style="font-family:ui-monospace,Menlo,monospace;font-size:12px">${esc(b.html || "")}</textarea>`}</div>`).join("")
    : '<div class="md-empty">まだ何もありません。下の「足す」から入れてください</div>';
  mdPreview();
}
function mdPreview() { const pv = $("seMdPv"); if (pv) pv.innerHTML = mdClean(MD.htmlMode ? $("seMdHtml").value : mdHtml()) || '<div class="md-empty">（空）</div>'; }
async function mdPickOpen(i, kind) {
  const P = $("seMdPick"); if (!P) return; P.style.display = ""; P.innerHTML = '<div class="md-pk"><div class="md-pkh">読み込んでいます…</div></div>';
  if (!MD.media || MD.media.site !== st.site) { try { const r = await fetch(`${st.site}/wp-json/wp/v2/media?per_page=100&_fields=id,source_url,media_type,mime_type,media_details`); MD.media = { site: st.site, items: r.ok ? await r.json() : [] }; } catch { MD.media = { site: st.site, items: [] }; } }
  const items = MD.media.items.filter((m) => kind === "image" ? m.media_type === "image" : /^video\//.test(m.mime_type || ""));
  P.innerHTML = `<div class="md-pk"><div class="md-pkh"><b>${kind === "image" ? "画像" : "動画"}を選ぶ</b><span style="flex:1"></span><label class="se-btn ghost" style="cursor:pointer">パソコンから上げる<input type="file" id="seMdUp" accept="${kind === "image" ? "image/*" : "video/*"}" style="display:none"></label><button type="button" class="se-btn ghost" data-mdpk="close">閉じる</button></div>
    <div class="md-pkmsg" id="seMdPkMsg"></div>
    <div class="md-pkg">${items.map((m) => { const th = m.media_type === "image" ? (m.media_details?.sizes?.medium?.source_url || m.media_details?.sizes?.thumbnail?.source_url || m.source_url) : ""; return `<button type="button" class="md-pki" data-mdurl="${esc(m.source_url)}" title="${esc(decodeURIComponent(String(m.source_url).split("/").pop()))}">${th ? `<img src="${esc(th)}" alt="" loading="lazy">` : `<span>${esc(decodeURIComponent(String(m.source_url).split("/").pop()).slice(0, 40))}</span>`}</button>`; }).join("") || '<div class="md-empty">まだありません。「パソコンから上げる」で上げてください</div>'}</div></div>`;
  P.dataset.i = String(i); P.dataset.kind = kind;
}
function mdSet(i, k, v, redraw) { const b = MD.blocks[i]; if (!b) return; b[k] = v; b.dirty = true; MD.touched = true; if (redraw) mdDraw(); else mdPreview(); }
document.addEventListener("click", async (e) => {
  if (e.target.closest("#seMdOpen")) { await mdOpen(); return; }
  const md = document.getElementById("seMd"); if (!md || !md.contains(e.target)) return;
  const bI = () => Number(e.target.closest(".md-b")?.dataset.i);
  const add = e.target.closest("[data-mdadd]"); if (add) { if (MD.htmlMode) return; MD.blocks.push({ t: add.dataset.mdadd, text: "", url: "", href: "", html: "", dirty: true }); MD.touched = true; mdDraw(); const L = $("seMdList"); L.lastElementChild?.scrollIntoView({ block: "nearest" }); if (add.dataset.mdadd === "img" || add.dataset.mdadd === "video") mdPickOpen(MD.blocks.length - 1, add.dataset.mdadd === "img" ? "image" : "video"); return; }
  const mv = e.target.closest("[data-mdmv]"); if (mv) { const i = bI(), j = i + Number(mv.dataset.mdmv); if (j < 0 || j >= MD.blocks.length) return; [MD.blocks[i], MD.blocks[j]] = [MD.blocks[j], MD.blocks[i]]; MD.touched = true; mdDraw(); return; }
  if (e.target.closest("[data-mddel]")) { MD.blocks.splice(bI(), 1); MD.touched = true; mdDraw(); return; }
  const pk = e.target.closest("[data-mdpick]"); if (pk) { mdPickOpen(bI(), pk.dataset.mdpick); return; }
  if (e.target.closest("[data-mdpk=close]")) { $("seMdPick").style.display = "none"; return; }
  const it = e.target.closest("[data-mdurl]"); if (it) { const P = $("seMdPick"); mdSet(Number(P.dataset.i), "url", it.dataset.mdurl, true); P.style.display = "none"; return; }
  const act = e.target.closest("[data-md]"); if (!act) return;
  if (act.dataset.md === "html") {
    if (!MD.htmlMode) { $("seMdHtml").value = mdHtml(); $("seMdHtml").style.display = ""; $("seMdList").style.display = "none"; md.querySelector(".se-md-add").style.display = "none"; MD.htmlMode = true; act.textContent = "段に分けて直す"; }
    else { MD.blocks = mdParse($("seMdHtml").value); MD.htmlMode = false; $("seMdHtml").style.display = "none"; $("seMdList").style.display = ""; md.querySelector(".se-md-add").style.display = ""; act.textContent = "HTMLで直す"; mdDraw(); }
    return;
  }
  if (act.dataset.md === "cancel") { md.remove(); return; }
  if (act.dataset.md === "ok") {
    const html = (MD.htmlMode ? $("seMdHtml").value : mdHtml()).trim();
    const before = String(MD.src || "").trim();
    // 何もさわっていなければ、直しとして数えない
    if (MD.touched && html !== before) { const keep = st.sel; st.sel = MD.id; setField(MD.id, "hotspot-edit", html || "\n"); st.sel = keep; updMenuBadge(); updMenuFoot(); renderMenuSel(); say("窓の中身を直しました。上の「保存」で本番に入ります"); }
    md.remove();
  }
});
document.addEventListener("input", (e) => {
  const md = document.getElementById("seMd"); if (!md || !md.contains(e.target)) return;
  if (e.target.id === "seMdHtml") { MD.touched = true; mdPreview(); return; }
  const f = e.target.dataset.mdf; if (!f || e.target.tagName === "SELECT") return; const i = Number(e.target.closest(".md-b")?.dataset.i);
  mdSet(i, f, e.target.value, false);
});
document.addEventListener("change", (e) => {
  const md = document.getElementById("seMd"); if (!md || !md.contains(e.target) || !e.target.matches("select[data-mdf]")) return;
  const i = Number(e.target.closest(".md-b")?.dataset.i); mdSet(i, e.target.dataset.mdf, Number(e.target.value), false);
});
document.addEventListener("change", async (e) => {
  if (e.target.id !== "seMdUp") return; const f = e.target.files && e.target.files[0]; if (!f) return; const P = $("seMdPick"); const msg = $("seMdPkMsg");
  if (f.size > 20 * 1024 * 1024) { msg.textContent = "20MB を超えるファイルは上げられません"; return; }
  msg.textContent = "上げています…";
  try { const fd = new FormData(); fd.append("site", st.site); fd.append("file", f); const r = await api("/api/space/media", { method: "POST", body: fd }); MD.media = null; if (r.url) { mdSet(Number(P.dataset.i), "url", r.url, true); P.style.display = "none"; } else msg.textContent = "上げましたが、アドレスが分かりませんでした"; }
  catch (err) { msg.textContent = `上げられませんでした：${err.message}`; }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.getElementById("seMd") && !document.getElementById("seAsk")) { const P = $("seMdPick"); if (P && P.style.display !== "none") P.style.display = "none"; else document.getElementById("seMd").remove(); e.stopPropagation(); } }, true);

// 押したときに開くリンク（2026-12-18 田中さん「画像をクリックしたらリンクに飛ばすことができるけど、それもエディタから簡単にできるようにしたい」）。
//   本番の空間は、ホットスポットの「click_link」にアドレスが入っていると、その画像を押せるようにして、押すとそのページを開く。
//   選んだメニューにアドレスの欄を出し、入れて保存するだけでリンクになるようにした（空にして保存するとリンクを外せる）
const LINKABLE = ["panel", "link", "glb"];
const linkOk = (v) => !v || /^(https?:\/\/|mailto:|tel:)/i.test(v);
function linkBox(h) {
  const v = String(curVal(h, "click_link") || "");
  return `<div class="sm-h">押したときに開くリンク</div>
      <div class="sm-link"><input id="seLinkUrl" class="sm-text" type="url" inputmode="url" placeholder="https://…（入れると、押したときにこのページが開きます）" value="${esc(v)}" />
        <button type="button" class="sm-lk" id="seLinkOpen" title="このリンクを別のタブで開いて確かめる" ${v && linkOk(v) ? "" : "disabled"}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 4.5h6v6"/><path d="M19.5 4.5l-8.5 8.5"/><path d="M17.5 13.5v4a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5V9A2.5 2.5 0 0 1 7 6.5h4"/></svg></button>
        <button type="button" class="sm-lk del" id="seLinkClear" title="リンクを外す（保存すると、押しても何も開かなくなります）" ${v ? "" : "disabled"}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg></button></div>
      <div class="sm-hint" id="seLinkHint">${v && !linkOk(v) ? '<span style="color:#b3473b">https:// から入れてください</span>' : v ? "保存すると、本番の空間でこの画像を押すとリンクが開きます" : "アドレスを入れて保存すると、押したときにそのページが開きます"}</div>`;
}
function linkSet(val) {
  const id = st.sel; if (!id) return; const v = String(val || "").trim();
  setField(id, "click_link", v); updMenuBadge(); updMenuFoot();
  const ok = linkOk(v); const hint = $("seLinkHint"); if (hint) hint.innerHTML = v && !ok ? '<span style="color:#b3473b">https:// から入れてください</span>' : v ? "保存すると、本番の空間でこの画像を押すとリンクが開きます" : "アドレスを入れて保存すると、押したときにそのページが開きます";
  if ($("seLinkOpen")) $("seLinkOpen").disabled = !(v && ok); if ($("seLinkClear")) $("seLinkClear").disabled = !v;
}
document.addEventListener("input", (e) => { if (e.target.id === "seLinkUrl") linkSet(e.target.value); });
document.addEventListener("click", (e) => {
  if (e.target.closest("#seLinkOpen")) { const v = String($("seLinkUrl")?.value || "").trim(); if (v && linkOk(v)) window.open(v, "_blank", "noopener"); }
  else if (e.target.closest("#seLinkClear")) { if ($("seLinkUrl")) $("seLinkUrl").value = ""; linkSet(""); }
});
// ボタンの文字を直す（2026-12-17 田中さん「テキストもエディタから編集できるように」）。打つたびに帯を描き直し、保存で空間に出る
let _btT = 0;
document.addEventListener("input", (e) => {
  if (e.target.id !== "seBtnText" || !st.sel) return;
  const id = st.sel; const f = st.fields.get(id) || { acf: {} }; f.acf = { ...(f.acf || {}), "btn-text": e.target.value.replace(/\r/g, "").replace(/\n/g, "\\n") }; st.fields.set(id, f);   // 改行は、ほかのボタンと同じ「\n」の形で入れる
  updSave(); updMenuBadge(); clearTimeout(_btT); _btT = setTimeout(() => { if (st.scene) openScene(st.scene.sceneId, { keepView: true }); }, 350);
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "seMenuRange") return;
  const ids = [...(st.multi.size ? st.multi : st.sel ? [st.sel] : [])]; const v = Number(e.target.value) / 100;
  for (const id of ids) { const cur = st.dirty.get(id) || { q: new THREE.Quaternion(), s: 1 }; st.dirty.set(id, { ...cur, q: cur.q, s: v }); applyDirty(id); }
  $("seMenuPct").textContent = `${e.target.value}%`; updSave(); updMenuBadge(); updMenuFoot();
});
// ＋ホットスポットを足す（2026-12-17 田中さん「＋ボタンをつけて、パネル・モーダル・動画・3D・移動などを選択して、メディアもえらんで追加できるように」）
//   置く場所は「いま見ている画面の真ん中」の 3m 先（移動の丸は足もと）。足したあとは選ばれた状態になるので、矢印と枠で合わせる
const SA = { kind: "image", media: [], pick: null, loaded: "" };
const SA_KINDS = [["image", "画像"], ["modal", "モーダル"], ["video", "動画"], ["glb", "3D"], ["move", "移動"]];
const saIsVideo = (m) => /^video\//.test(m.mime_type || "") || /\.(mp4|webm|mov|m4v)$/i.test(m.source_url || "");
const saIsGlb = (m) => /\.(glb|gltf)$/i.test(m.source_url || "");
async function saOpen() {
  if (!st.site || !st.scene) { alert("先に会社（空間）と場面を選んでください"); return; }
  $("seAddWhere").textContent = `「${st.scene.title}」の、いま見ている正面に`;
  $("seAddKinds").innerHTML = SA_KINDS.map(([k, n]) => `<button type="button" data-sak="${k}" class="${SA.kind === k ? "on" : ""}">${n}</button>`).join("");
  if (SA.loaded !== st.site) { SA.media = []; SA.loaded = st.site; try { const r = await fetch(`${st.site}/wp-json/wp/v2/media?per_page=100&_fields=id,source_url,media_type,mime_type,title,media_details`); SA.media = r.ok ? await r.json() : []; } catch {} }
  saDraw();
}
function saDraw() {
  const k = SA.kind; const b = $("seAddBody"); SA.drawnFor = st.scene ? `${st.site}|${st.scene.sceneId}` : "";
  const list = SA.media.filter((m) => (k === "image" ? m.media_type === "image" : k === "video" ? saIsVideo(m) : k === "glb" ? saIsGlb(m) : k === "modal" ? m.media_type === "image" || saIsVideo(m) : false));
  const grid = (opt) => `<div class="sa-hint">${opt ? "窓の中に出す画像・動画（なくてもよい）" : "置くファイルを選ぶ（ここにファイルを落としても上げられます）"}　<a href="#" data-saup>新しく上げる</a><input type="file" id="seAddFile" hidden accept="${k === "glb" ? ".glb,.gltf" : k === "video" ? "video/*" : k === "image" ? "image/*" : "image/*,video/*"}" /></div>
    <div class="sa-grid">${list.length ? list.map((m) => { const th = m.media_type === "image" ? (m.media_details?.sizes?.thumbnail?.source_url || m.source_url) : ""; return `<div class="sa-m ${SA.pick && SA.pick.id === m.id ? "on" : ""}" data-sam="${m.id}"><div class="th">${th ? `<img loading="lazy" src="${esc(proxied(th))}" alt="" />` : `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${saIsGlb(m) ? '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>' : '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/>'}</svg>`}</div><span title="${esc(txtS(m.title?.rendered))}">${esc(txtS(m.title?.rendered) || String(m.source_url).split("/").pop())}</span></div>`; }).join("") : `<div class="sa-hint">選べるファイルがまだありません。「新しく上げる」から入れてください</div>`}</div>`;
  const sceneOpts = st.data.scenes.filter((x) => x.sceneId !== st.scene.sceneId).sort(sceneCmp).map((x) => `<option value="${esc(x.sceneId)}">${esc(x.title)}</option>`).join("");
  let h = "";
  if (k === "image") h = grid(false);
  else if (k === "video") h = grid(false);
  else if (k === "glb") {
    // ほかの空間で入れた 3D を、そのまま写せる（大きさ・動き・中の置き方も元のまま）（2026-12-17 田中さん「3D は他の空間で入れたものはそのままコピーできるように」）
    const others = (ADD.items || []).filter((x) => x.acf?.type === "glb");
    h = `<div class="sa-note">3D のファイルは、この空間のどの場面を開いても最初に読み込まれます。大きいファイルや動くモデルは、開くのが遅くなることがあります</div>
      <div class="sa-hint"><b>ほかの空間の 3D をそのまま写す</b></div>
      <div class="sa-row"><input id="saOSite" list="seAddSrcList" value="${esc(ADD.site || "https://neo-career.aticoti.com")}" placeholder="https://〇〇.aticoti.com" /><button type="button" class="se-btn" id="saOLoad" style="flex:none">読む</button></div>
      <div class="sa-grid">${ADD.loading ? `<div class="sa-hint">読んでいます…</div>` : others.length ? others.map((x) => `<div class="sa-m ${SA.other === x.id ? "on" : ""}" data-sao="${x.id}"><div class="th"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg></div><span title="${esc(x.title)}">${esc(x.title)}</span><span style="color:#8aa39a">${esc(x.scene || "")}</span></div>`).join("") : `<div class="sa-hint">${ADD.site ? "この空間には 3D がありません" : "「読む」を押すと、その空間の 3D が並びます"}</div>`}</div>
      <div class="sa-hint" style="margin-top:6px"><b>この空間のファイルから新しく置く</b></div>` + grid(false);
  }
  else if (k === "modal") h = `<label>ボタンの文字（2行にするときは改行）<textarea id="saBtn" rows="2" placeholder="例：リクルートムービー&#10;総合職"></textarea></label><label>窓の中の文（なくてもよい）<textarea id="saText" rows="3"></textarea></label><label>YouTube のアドレス（なくてもよい）<input id="saYt" placeholder="https://www.youtube.com/watch?v=…" /></label>` + grid(true);
  else h = `<div class="sa-row"><label>移る先の場面<select id="saTo"><option value="">選んでください</option>${sceneOpts}</select></label><label>着いたときの向き（度）<input id="saRot" type="number" value="0" step="15" /></label></div><label>ボタンの文字<input id="saBtn" placeholder="例：リビングへ" maxlength="40" /></label><div class="sa-hint">移動の丸は、いま見ている向きの足もとに置きます</div>`;
  b.innerHTML = h; saCheck();
  b.querySelectorAll("[data-sam]").forEach((el) => el.addEventListener("click", () => { const m = SA.media.find((x) => x.id === Number(el.dataset.sam)); SA.pick = SA.pick && SA.pick.id === m.id && k === "modal" ? null : m; SA.other = null; saDraw(); }));
  b.querySelectorAll("[data-sao]").forEach((el) => el.addEventListener("click", () => { SA.other = Number(el.dataset.sao); SA.pick = null; saDraw(); }));
  const ol = $("saOLoad"); if (ol) ol.addEventListener("click", async () => { $("seAddSrc").value = $("saOSite").value; SA.other = null; const p = loadAddSource(); saDraw(); await p; saDraw(); });
  b.querySelectorAll("input, select, textarea").forEach((el) => el.addEventListener("input", saCheck));
  const up = b.querySelector("[data-saup]"); if (up) up.addEventListener("click", (e) => { e.preventDefault(); $("seAddFile").click(); });
  const fi = $("seAddFile"); if (fi) fi.addEventListener("change", () => { if (fi.files[0]) saUpload(fi.files[0]); });
}
// 「新しく足す」の欄にファイルを落としたら、空間のメディアに上げて、そのまま選ぶ（2026-12-17 田中さん「ここにもってきたらアップロードされるように」）
async function saUpload(f) {
  { if (!f) return; if (f.size > 20 * 1024 * 1024) { $("seAddMsg2").textContent = "20MB を超えるファイルは上げられません"; return; }
    $("seAddMsg2").textContent = "上げています…";
    try { const fd = new FormData(); fd.append("site", st.site); fd.append("file", f); const r = await api("/api/space/media", { method: "POST", body: fd });
      SA.loaded = ""; await saOpen(); SA.pick = SA.media.find((x) => x.id === r.id) || null; saDraw(); $("seAddMsg2").textContent = "上げました"; renderMenuMedia(true); }
    catch (e) { $("seAddMsg2").textContent = `上げられませんでした：${e.message}`; }
  }
}
for (const ev of ["dragenter", "dragover"]) $("seMenuAdd").addEventListener(ev, (e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; $("seAddBody").classList.add("sa-drop"); } });
$("seMenuAdd").addEventListener("dragleave", (e) => { if (!e.currentTarget.contains(e.relatedTarget)) $("seAddBody").classList.remove("sa-drop"); });
$("seMenuAdd").addEventListener("drop", async (e) => {
  if (!e.dataTransfer.files.length) return; e.preventDefault(); $("seAddBody").classList.remove("sa-drop");
  const fs = [...e.dataTransfer.files]; for (const f of fs) await saUpload(f);
});
function saCheck() {
  const k = SA.kind; let ok = false, why = "";
  if (k === "glb" && SA.other) { ok = true; why = ""; }
  else if (k === "image" || k === "video" || k === "glb") { ok = !!SA.pick && (k !== "image" || SA.pick.media_type === "image") && (k !== "video" || saIsVideo(SA.pick)) && (k !== "glb" || saIsGlb(SA.pick)); why = ok ? "" : "ファイルを1つ選んでください"; }
  else if (k === "modal") { ok = !!($("saBtn")?.value.trim()); why = ok ? "" : "ボタンの文字を入れてください"; }
  else { ok = !!($("saTo")?.value); why = ok ? "" : "移る先の場面を選んでください"; }
  $("seAddGo").disabled = !ok || !st.canSave; if (!st.canSave) why = "国内の中継の準備ができてから足せます";
  if (!$("seAddMsg2").textContent.startsWith("上げ")) $("seAddMsg2").textContent = why;
}
// ＋は、右のメニューの「足す」を開く
$("seAddBtn").addEventListener("click", () => { try { localStorage.setItem("seMenuTab", "add"); } catch {} toggleMenu(true); });
$("seAddKinds").addEventListener("click", (e) => { const b = e.target.closest("[data-sak]"); if (!b) return; SA.kind = b.dataset.sak; SA.pick = null; $("seAddMsg2").textContent = ""; saOpen(); });
$("seAddGo").addEventListener("click", async () => {
  // ほかの空間の 3D を選んでいるときは、そのまま写す（ほかの空間から写すのと同じ道）
  if (SA.kind === "glb" && SA.other) { await addFromSource(SA.other); SA.other = null; saDraw(); return; }
  const k = SA.kind; const yaw = camYawRad();
  // いま見ている真ん中の向き（移動は足もと：少し下・2.5m 先の床）
  let p; if (k === "move") p = new THREE.Vector3(-Math.sin(yaw) * 2.5, -1.2, -Math.cos(yaw) * 2.5);
  else { const R = $("seView").getBoundingClientRect(); p = dirFromEvent({ clientX: R.left + R.width / 2, clientY: R.top + R.height / 2 }).ray.direction.clone().normalize().multiplyScalar(3); }
  const f5 = (n) => Number(n.toFixed(5));
  const rot = `${k === "move" ? 0 : f5(THREE.MathUtils.radToDeg(Math.atan2(p.y, Math.hypot(p.x, p.z))))} ${f5(THREE.MathUtils.radToDeg(Math.atan2(-p.x, -p.z)))} 0`;
  const body = { site: st.site, scene: st.scene.sceneId, sceneTitle: st.scene.title, kind: k, mediaId: SA.pick ? SA.pick.id : 0, mediaUrl: SA.pick ? SA.pick.source_url : "", w: SA.pick ? Number(SA.pick.media_details?.width) || 0 : 0, h: SA.pick ? Number(SA.pick.media_details?.height) || 0 : 0,
    name: SA.pick ? txtS(SA.pick.title?.rendered) : "", btnText: ($("saBtn")?.value || "").trim(), modalText: $("saText")?.value || "", youtube: $("saYt")?.value || "", moveTo: $("saTo")?.value || "", moveRotate: Number($("saRot")?.value) || 0,
    position: `${f5(p.x)} ${f5(p.y)} ${f5(p.z)}`, rotation: rot };
  const kn = (SA_KINDS.find((x) => x[0] === k) || [])[1];
  if (!await seAsk(`「${st.scene.title}」に${kn}を足しますか？\nお客様の空間にもすぐ出ます（右上の ← で消せます）`)) return;
  $("seAddGo").disabled = true; $("seAddMsg2").textContent = "足しています…";
  try {
    const r = await api("/api/space/hotspot/new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.backupId) setLast("undo", new Map([[r.id, r.backupId]]));
    $("seAddMsg2").textContent = ""; SA.pick = null; saDraw();
    const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true }); st.multi = new Set([r.id]); select(r.id);
  } catch (e) { $("seAddMsg2").textContent = `足せませんでした：${e.message}`; $("seAddGo").disabled = false; }
});
// メディアから空間へ：つかんで、3D の画面に落とす（2026-12-17 田中さん「メディアからつかんで、空間にドロップできるようにしたい」）
//   パネルの上に落とした画像 → そのパネルの画像を替える（保存で出る）。何もないところ → 落とした場所に新しく置く（画像はパネル、動画は動画）
const SE_DRAG = "text/x-se-media";
document.addEventListener("dragstart", (e) => {
  const m = e.target.closest && e.target.closest(".sm-media[draggable=true]"); if (!m) return;
  e.dataTransfer.setData(SE_DRAG, JSON.stringify({ id: Number(m.dataset.id), url: m.dataset.url, kind: m.dataset.kind, w: Number(m.dataset.w) || 0, h: Number(m.dataset.h) || 0, name: m.dataset.name || "" }));
  e.dataTransfer.effectAllowed = "copy"; $("seView").classList.add("se-dropok");
});
document.addEventListener("dragend", () => $("seView").classList.remove("se-dropok"));
$("seView").addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes(SE_DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
$("seView").addEventListener("drop", async (e) => {
  if (![...e.dataTransfer.types].includes(SE_DRAG)) return; e.preventDefault(); $("seView").classList.remove("se-dropok");
  let d; try { d = JSON.parse(e.dataTransfer.getData(SE_DRAG)); } catch { return; }
  if (!st.scene || !d || !d.id) return;
  const msg = $("seMediaMsg");
  // パネルの上に画像を落としたら、そのパネルの画像を替える
  const hit = (hitAll(e) || []).map((x) => st.data.hotspots.find((h) => h.id === x.id)).find((h) => h && h.acf?.type === "panel");
  if (hit && d.kind === "image") {
    const f = st.fields.get(hit.id) || { acf: {} }; f.imgPick = d.url; st.fields.set(hit.id, f); st.imgOver.set(hit.id, d.url);
    msg.textContent = `「${hit.title}」の画像を替えました（まだ保存していません。保存で、お客様の空間に出ます）`;
    updSave(); updMenuBadge(); openScene(st.scene.sceneId, { keepView: true }); select(hit.id); return;
  }
  if (!st.canSave) { msg.textContent = "国内の中継の準備ができてから置けます"; return; }
  // 落とした場所の向きに、3m 先へ。こちらを向くように回す
  const dir = dirFromEvent(e).ray.direction.clone().normalize(); const p = dir.multiplyScalar(3);
  const f5 = (n) => Number(n.toFixed(5));
  const rot = `${f5(THREE.MathUtils.radToDeg(Math.atan2(p.y, Math.hypot(p.x, p.z))))} ${f5(THREE.MathUtils.radToDeg(Math.atan2(-p.x, -p.z)))} 0`;
  if (!await seAsk(`「${d.name || (d.kind === "image" ? "画像" : "動画")}」を、この場面の落とした場所に${d.kind === "image" ? "パネル" : "動画"}として新しく置きますか？\nお客様の空間にもすぐ出ます（右上の ← で消せます）`)) return;
  msg.textContent = "置いています…";
  try {
    const r = await api("/api/space/hotspot/new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, scene: st.scene.sceneId, sceneTitle: st.scene.title, kind: d.kind, mediaId: d.id, w: d.w, h: d.h, name: d.name, position: `${f5(p.x)} ${f5(p.y)} ${f5(p.z)}`, rotation: rot }) });
    if (r.backupId) setLast("undo", new Map([[r.id, r.backupId]]));
    msg.textContent = `置きました。矢印と枠で、位置・向き・大きさを合わせてください`;
    const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true }); st.multi = new Set([r.id]); select(r.id);
  } catch (err) { msg.textContent = `置けませんでした：${err.message}`; }
});
// メディアの欄にファイルを落としても上げられる
for (const ev of ["dragover", "drop"]) $("seMenuMedia").addEventListener(ev, (e) => { e.preventDefault(); if (ev === "drop" && e.dataTransfer.files.length) uploadMedia(e.dataTransfer.files); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.target.closest("input, textarea")) { st.multi.clear(); select(null); } });


// ── 3D の画面の中の「矢印」と「輪」（2026-12-17 田中さん：A-Frame の編集画面のように、3D の画面からも動かす・回す）
//   選んでいるものの真ん中に、赤（左右＝X）・緑（上下＝Y）・青（前後＝Z）の矢印、または同じ色の輪を出す。
//   描くのは 3D の上に重ねた透明な絵（3D の表示でも軽い表示でも同じ）。どれをつかんだかも、画面の上の距離で決める
let gdrag = null;
// 3D の部品（A-Frame）はあとから読むので、軸は使うときに作る
let _gax = null;
const GAX_ = () => _gax || (_gax = [
  { k: "x", v: new THREE.Vector3(1, 0, 0), col: "#e5484d" },
  { k: "y", v: new THREE.Vector3(0, 1, 0), col: "#2fbf5b" },
  { k: "z", v: new THREE.Vector3(0, 0, 1), col: "#3e7bfa" },
]);
const gmode = () => localStorage.getItem("seGMode") || "move";
function gCam() {
  if (!window.THREE) return null;
  if (st.soft) { soft.cam.updateMatrixWorld(); return soft.cam; }
  const scn = document.querySelector("#seView a-scene"); return scn && scn.camera ? scn.camera : null;
}
// 見えている位置 → 重ねた絵の上の位置（px）。後ろにあれば null
function gProj(v, cam, R) {
  const vv = v.clone().applyMatrix4(cam.matrixWorldInverse); if (vv.z > -0.05) return null;
  const p = v.clone().project(cam); return [(p.x + 1) / 2 * R.width, (1 - p.y) / 2 * R.height];
}
function gGeom() {
  const ids = selIds(); const cam = gCam(); if (!ids.length || !cam || !st.scene) return null;
  const R = $("seView").getBoundingClientRect(); const c = selCenter(ids);
  const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const L = Math.max(0.15, c.distanceTo(camPos) * 0.16);   // 画面の上でだいたい同じ大きさに見える長さ
  const c2 = gProj(c, cam, R); if (!c2) return null;
  const mode = gmode();
  const parts = GAX_().map((a) => {
    if (mode === "move") { const t = gProj(c.clone().addScaledVector(a.v, L), cam, R); return t ? { ...a, kind: "arrow", pts: [c2, t] } : null; }
    const u = Math.abs(a.v.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0); const w = new THREE.Vector3().crossVectors(a.v, u).normalize(); const u2 = new THREE.Vector3().crossVectors(w, a.v).normalize();
    const pts = []; for (let i = 0; i <= 64; i++) { const t = i / 64 * Math.PI * 2; const p = gProj(c.clone().addScaledVector(u2, Math.cos(t) * L * 0.9).addScaledVector(w, Math.sin(t) * L * 0.9), cam, R); if (p) pts.push(p); }
    return pts.length > 8 ? { ...a, kind: "ring", pts } : null;
  }).filter(Boolean);
  // 選んだもの全体を囲む四角（画面の上）。4つのかどで大きさ、上の丸で回す
  let box = null;
  try {
    // 1つずつの箱を画面に映して、その合わせた範囲を囲む（2026-12-20 田中さん「複数選択した時に範囲が大きくなりすぎて回転させたりできなくなる」）。
    //   前は全部をまとめた立体の箱を映していたので、はなれたものを選ぶと四角が画面の何倍にもなり、つまみが画面の外に出て消えていた。
    //   四角は画面の内側におさめ、回す丸・倒す丸がいつも押せる位置に出るようにする
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ok = 0;
    for (const id of ids) {
      const w = st.wraps.get(id); if (!w) continue; w.object3D.updateMatrixWorld(true);
      const bb = new THREE.Box3().expandByObject(w.object3D); if (bb.isEmpty()) continue;
      for (let i = 0; i < 8; i++) { const v = new THREE.Vector3(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z); const q = gProj(v, cam, R); if (!q) continue; ok++; x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
    }
    if (ok) {
      const pad = 6; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
      const mL = 16, mT = 46, mR = 46, mB = 46;   // 上の回す丸・右の倒す丸・下の向きの丸が、画面からはみ出さない分だけ内側にとる
      x0 = Math.max(mL, Math.min(x0, R.width - mR - 40)); y0 = Math.max(mT, Math.min(y0, R.height - mB - 40));
      x1 = Math.min(R.width - mR, Math.max(x1, x0 + 40)); y1 = Math.min(R.height - mB, Math.max(y1, y0 + 40));
      box = { x0, y0, x1, y1 }; box.rot = [(box.x0 + box.x1) / 2, box.y0 - 28]; box.pitch = [box.x1 + 28, (box.y0 + box.y1) / 2]; box.yaw = [(box.x0 + box.x1) / 2, box.y1 + 28];
    }
  } catch {}
  return { ids, cam, R, c, c2, L, camPos, parts, box };
}
function gDraw() {
  const cv = $("seGizmo"); if (!cv) return;
  const R = $("seView").getBoundingClientRect(); const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(R.width * dpr) || cv.height !== Math.round(R.height * dpr)) { cv.width = Math.round(R.width * dpr); cv.height = Math.round(R.height * dpr); }
  const x = cv.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, R.width, R.height);
  if (VIEW_ONLY) return;
  const g = gGeom(); if (!g) return;
  const hot = gdrag ? gdrag.k : (gHover || "");
  for (const p of g.parts) {
    const on = p.k === hot; x.strokeStyle = p.col; x.fillStyle = p.col; x.lineCap = "round";
    if (p.kind === "arrow") {
      const [a, b] = p.pts; const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1; const ux = dx / len, uy = dy / len;
      x.lineWidth = on ? 5 : 3; x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0] - ux * 10, b[1] - uy * 10); x.stroke();
      const s = on ? 9 : 7; x.beginPath(); x.moveTo(b[0] + ux * 4, b[1] + uy * 4); x.lineTo(b[0] - ux * 12 - uy * s, b[1] - uy * 12 + ux * s); x.lineTo(b[0] - ux * 12 + uy * s, b[1] - uy * 12 - ux * s); x.closePath(); x.fill();
    } else {
      x.lineWidth = on ? 4.5 : 2.5; x.beginPath(); p.pts.forEach((q, i) => (i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]))); x.stroke();
    }
  }
  x.fillStyle = "#fff"; x.strokeStyle = "rgba(0,0,0,.35)"; x.lineWidth = 1.5; x.beginPath(); x.arc(g.c2[0], g.c2[1], 4.5, 0, Math.PI * 2); x.fill(); x.stroke();
  if (g.box) {
    const b = g.box; const hb = gdrag ? gdrag.k : gHover;
    x.setLineDash([6, 4]); x.strokeStyle = "rgba(93,202,165,.95)"; x.lineWidth = 1.5; x.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); x.setLineDash([]);
    // 回す丸（上）
    x.strokeStyle = "rgba(93,202,165,.95)"; x.beginPath(); x.moveTo((b.x0 + b.x1) / 2, b.y0); x.lineTo(b.rot[0], b.rot[1] + 9); x.stroke();
    x.fillStyle = hb === "spin" ? "#1d9e75" : "#fff"; x.strokeStyle = "#1d9e75"; x.lineWidth = 2; x.beginPath(); x.arc(b.rot[0], b.rot[1], 9, 0, Math.PI * 2); x.fill(); x.stroke();
    x.strokeStyle = hb === "spin" ? "#fff" : "#1d9e75"; x.lineWidth = 1.8; x.beginPath(); x.arc(b.rot[0], b.rot[1], 4.5, -Math.PI * 0.9, Math.PI * 0.5); x.stroke();
    if (gdrag && gdrag.kind === "spin") { x.fillStyle = "rgba(13,91,71,.9)"; x.font = "bold 12px sans-serif"; x.textAlign = "center"; const t = `${Math.round(gdrag.total)}°`; const w = x.measureText(t).width + 14; x.beginPath(); x.roundRect ? x.roundRect(b.rot[0] - w / 2, b.rot[1] - 34, w, 20, 10) : x.rect(b.rot[0] - w / 2, b.rot[1] - 34, w, 20); x.fill(); x.fillStyle = "#fff"; x.fillText(t, b.rot[0], b.rot[1] - 20); }
    // 縦に倒す丸（右）と、横に向きを変える丸（下）（2026-12-17 田中さん「360度で横回転はできるけど縦回転ができない」）
    for (const [k, pt, a0, a1, vert] of [["pitch", b.pitch, [b.x1, (b.y0 + b.y1) / 2], null, true], ["yaw", b.yaw, [(b.x0 + b.x1) / 2, b.y1], null, false]]) {
      x.strokeStyle = "rgba(93,202,165,.95)"; x.lineWidth = 1.5; x.beginPath(); x.moveTo(a0[0], a0[1]); x.lineTo(vert ? pt[0] - 9 : pt[0], vert ? pt[1] : pt[1] - 9); x.stroke();
      x.fillStyle = hb === k ? "#1d9e75" : "#fff"; x.strokeStyle = "#1d9e75"; x.lineWidth = 2; x.beginPath(); x.arc(pt[0], pt[1], 9, 0, Math.PI * 2); x.fill(); x.stroke();
      // 中の印：縦の丸は上下の矢印、横の丸は左右の矢印
      x.strokeStyle = hb === k ? "#fff" : "#1d9e75"; x.fillStyle = x.strokeStyle; x.lineWidth = 1.8; x.beginPath();
      if (vert) { x.moveTo(pt[0], pt[1] - 4.5); x.lineTo(pt[0], pt[1] + 4.5); x.stroke(); for (const sg of [-1, 1]) { x.beginPath(); x.moveTo(pt[0], pt[1] + sg * 6); x.lineTo(pt[0] - 3, pt[1] + sg * 2.5); x.lineTo(pt[0] + 3, pt[1] + sg * 2.5); x.closePath(); x.fill(); } }
      else { x.moveTo(pt[0] - 4.5, pt[1]); x.lineTo(pt[0] + 4.5, pt[1]); x.stroke(); for (const sg of [-1, 1]) { x.beginPath(); x.moveTo(pt[0] + sg * 6, pt[1]); x.lineTo(pt[0] + sg * 2.5, pt[1] - 3); x.lineTo(pt[0] + sg * 2.5, pt[1] + 3); x.closePath(); x.fill(); } }
      if (gdrag && gdrag.kind === k) { x.fillStyle = "rgba(13,91,71,.9)"; x.font = "bold 12px sans-serif"; x.textAlign = "center"; const t = `${vert ? "縦" : "横"} ${Math.round(gdrag.total)}°`; const w = x.measureText(t).width + 14; const lx = vert ? pt[0] + 34 : pt[0], ly = vert ? pt[1] - 10 : pt[1] + 16; x.beginPath(); x.roundRect ? x.roundRect(lx - w / 2, ly, w, 20, 10) : x.rect(lx - w / 2, ly, w, 20); x.fill(); x.fillStyle = "#fff"; x.fillText(t, lx, ly + 14); }
    }
    // 大きさのかど（4つ）
    // 横幅・高さだけを変える（左右の辺の真ん中＝横幅、上下の辺の真ん中＝高さ）
    for (const [k, px, py] of gEdges(b)) { x.fillStyle = hb === k ? "#1d9e75" : "#fff"; x.strokeStyle = "#1d9e75"; x.lineWidth = 2; const w0 = k === "w" || k === "e" ? 6 : 14, h0 = k === "w" || k === "e" ? 14 : 6; x.beginPath(); x.roundRect ? x.roundRect(px - w0 / 2, py - h0 / 2, w0, h0, 3) : x.rect(px - w0 / 2, py - h0 / 2, w0, h0); x.fill(); x.stroke(); }
    if (gdrag && gdrag.kind === "edge") { const v = Math.round((gdrag.axis === "x" ? gdrag.cur : gdrag.cur) * 100); const [, px, py] = gEdges(b).find((e0) => e0[0] === gdrag.k) || [0, 0, 0]; x.fillStyle = "rgba(13,91,71,.9)"; x.font = "bold 12px sans-serif"; x.textAlign = "center"; const t = `${gdrag.axis === "x" ? "横幅" : "高さ"} ${v}%`; const tw = x.measureText(t).width + 14; x.beginPath(); x.roundRect ? x.roundRect(px - tw / 2, py + 12, tw, 20, 10) : x.rect(px - tw / 2, py + 12, tw, 20); x.fill(); x.fillStyle = "#fff"; x.fillText(t, px, py + 26); }
    for (const [k, px, py] of [["nw", b.x0, b.y0], ["ne", b.x1, b.y0], ["sw", b.x0, b.y1], ["se", b.x1, b.y1]]) { x.fillStyle = hb === k ? "#1d9e75" : "#fff"; x.strokeStyle = "#1d9e75"; x.lineWidth = 2; x.fillRect(px - 6, py - 6, 12, 12); x.strokeRect(px - 6, py - 6, 12, 12); }
  }
}
let gHover = "";
const gEdges = (b) => [["w", b.x0, (b.y0 + b.y1) / 2], ["e", b.x1, (b.y0 + b.y1) / 2], ["n", (b.x0 + b.x1) / 2 - 22, b.y0], ["s", (b.x0 + b.x1) / 2 - 22, b.y1]];
// 点 q と線分 a-b の、画面の上の近さ
const segDist = (q, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1]; const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy); };
function gPick(ev) {
  const g = gGeom(); if (!g) return null; const p0 = ev.touches ? ev.touches[0] : ev; const q = [p0.clientX - g.R.left, p0.clientY - g.R.top];
  if (g.box) {
    const b = g.box, rr = ev.touches ? 16 : 10;
    if (Math.hypot(q[0] - b.rot[0], q[1] - b.rot[1]) < rr + 2) return { g, p: { k: "spin", kind: "spin" }, q };
    if (b.pitch && Math.hypot(q[0] - b.pitch[0], q[1] - b.pitch[1]) < rr + 2) return { g, p: { k: "pitch", kind: "pitch" }, q };
    if (b.yaw && Math.hypot(q[0] - b.yaw[0], q[1] - b.yaw[1]) < rr + 2) return { g, p: { k: "yaw", kind: "yaw" }, q };
    for (const [k, px, py] of gEdges(b)) if (Math.abs(q[0] - px) < rr && Math.abs(q[1] - py) < rr) return { g, p: { k, kind: "edge" }, q };
    for (const [k, px, py] of [["nw", b.x0, b.y0], ["ne", b.x1, b.y0], ["sw", b.x0, b.y1], ["se", b.x1, b.y1]]) if (Math.abs(q[0] - px) < rr && Math.abs(q[1] - py) < rr) return { g, p: { k, kind: "corner" }, q };
  }
  let best = null, bd = ev.touches ? 18 : 10;
  for (const p of g.parts) {
    let d = Infinity;
    // 矢印の根もと（真ん中の近く）は、ホットスポットそのものをつかめるように空けておく
    if (p.kind === "arrow") d = Math.hypot(q[0] - p.pts[0][0], q[1] - p.pts[0][1]) < 16 ? Infinity : segDist(q, p.pts[0], p.pts[1]);
    else for (let i = 1; i < p.pts.length; i++) d = Math.min(d, segDist(q, p.pts[i - 1], p.pts[i]));
    if (d < bd) { bd = d; best = p; }
  }
  return best ? { g, p: best, q } : null;
}
function gizmoDown(ev) {
  if (VIEW_ONLY || ev.shiftKey) return false;   // Shift のときは選ぶのが先（矢印より、ホットスポットを足すほう）
  const hit = gPick(ev); if (!hit) return false;
  const { g, p, q } = hit;
  // かど：真ん中からの距離の比で、大きさを変える（メニューの窓と同じ感じで、かどを引くと大きく、寄せると小さく）
  // 辺の真ん中：真ん中からの距離の比で、横幅（左右）か高さ（上下）だけを変える
  if (p.kind === "edge") { const cx = (g.box.x0 + g.box.x1) / 2, cy = (g.box.y0 + g.box.y1) / 2; const axis = p.k === "w" || p.k === "e" ? "x" : "y";
    gdrag = { k: p.k, kind: "edge", axis, ids: g.ids, cen: [cx, cy], d0: Math.max(8, Math.abs(axis === "x" ? q[0] - cx : q[1] - cy)), v0: new Map(g.ids.map((id) => [id, (st.dirty.get(id) || {})[axis === "x" ? "sx" : "sy"] || 1])), cur: 1 }; return true; }
  if (p.kind === "corner") { const cx = (g.box.x0 + g.box.x1) / 2, cy = (g.box.y0 + g.box.y1) / 2; gdrag = { k: p.k, kind: "corner", ids: g.ids, cen: [cx, cy], d0: Math.max(8, Math.hypot(q[0] - cx, q[1] - cy)), s0: new Map(g.ids.map((id) => [id, (st.dirty.get(id) || {}).s || 1])) }; return true; }
  // 回す丸：画面の上でぐるっと回す（360度）。軸は「見ている向き」なので、見たまま回る
  if (p.kind === "spin") { const cx = (g.box.x0 + g.box.x1) / 2, cy = (g.box.y0 + g.box.y1) / 2; gdrag = { k: "spin", kind: "spin", ids: g.ids, cen: [cx, cy], c: g.c.clone(), axis: g.c.clone().sub(g.camPos).normalize(), a0: Math.atan2(q[1] - cy, q[0] - cx), total: 0 }; return true; }
  // 縦の丸：上下に引くと、見ている横向きの軸で前後に倒す。横の丸：左右に引くと、真上の軸で向きを変える（どちらも 360度）
  if (p.kind === "pitch" || p.kind === "yaw") { const d = g.c.clone().sub(g.camPos).normalize(); const up = new THREE.Vector3(0, 1, 0);
    const axis = p.kind === "pitch" ? new THREE.Vector3().crossVectors(d, up).normalize() : up; if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
    gdrag = { k: p.kind, kind: p.kind, ids: g.ids, c: g.c.clone(), axis, q0: q.slice(), total: 0, raw: 0 }; return true; }
  if (p.kind === "arrow") { const [a, b] = p.pts; const sx = b[0] - a[0], sy = b[1] - a[1]; gdrag = { k: p.k, kind: "arrow", ids: g.ids, axis: p.v.clone(), q0: q, s2: [sx, sy], L: g.L, done: 0 }; }
  else { const toCam = g.camPos.clone().sub(g.c); gdrag = { k: p.k, kind: "ring", ids: g.ids, axis: p.v.clone(), c: g.c.clone(), c2: g.c2, a0: Math.atan2(q[1] - g.c2[1], q[0] - g.c2[0]), sign: p.v.dot(toCam) > 0 ? -1 : 1 }; }
  return true;
}
function gizmoMove(ev) {
  if (ev.cancelable) ev.preventDefault();
  const p0 = ev.touches ? ev.touches[0] : ev; const R = $("seView").getBoundingClientRect(); const q = [p0.clientX - R.left, p0.clientY - R.top];
  if (gdrag.kind === "edge") {
    const f = Math.max(0.05, Math.abs(gdrag.axis === "x" ? q[0] - gdrag.cen[0] : q[1] - gdrag.cen[1]) / gdrag.d0); const key = gdrag.axis === "x" ? "sx" : "sy";
    for (const id of gdrag.ids) { const d = dirtyOf(id); d[key] = Math.max(0.1, Math.min(10, gdrag.v0.get(id) * f)); applyDirty(id); gdrag.cur = d[key]; }
    updMenuBadge(); updMenuFoot(); return;
  }
  if (gdrag.kind === "corner") {
    const f = Math.max(0.05, Math.hypot(q[0] - gdrag.cen[0], q[1] - gdrag.cen[1]) / gdrag.d0);
    for (const id of gdrag.ids) { const d = dirtyOf(id); d.s = Math.max(0.1, Math.min(8, gdrag.s0.get(id) * f)); applyDirty(id); }
    updMenuBadge(); updMenuFoot(); return;
  }
  if (gdrag.kind === "spin") {
    const a = Math.atan2(q[1] - gdrag.cen[1], q[0] - gdrag.cen[0]); let da = a - gdrag.a0; if (da > Math.PI) da -= Math.PI * 2; if (da < -Math.PI) da += Math.PI * 2;
    gdrag.a0 = a; let deg = THREE.MathUtils.radToDeg(da); gdrag.total += deg;
    if (ev.shiftKey) { const snap = Math.round(gdrag.total / 15) * 15; deg += snap - gdrag.total; gdrag.total = snap; }   // Shift で 15度ずつ
    tiltIds(gdrag.ids, gdrag.axis, deg, gdrag.c); updMenuBadge(); updMenuFoot(); return;
  }
  if (gdrag.kind === "pitch" || gdrag.kind === "yaw") {
    // 引いた長さ 1px ＝ 0.6度。Shift で 15度ずつ
    const raw = (gdrag.kind === "pitch" ? q[1] - gdrag.q0[1] : q[0] - gdrag.q0[0]) * 0.6; let tgt = raw; if (ev.shiftKey) tgt = Math.round(raw / 15) * 15;
    const deg = tgt - gdrag.total; gdrag.total = tgt; if (deg) tiltIds(gdrag.ids, gdrag.axis, deg, gdrag.c); updMenuBadge(); updMenuFoot(); return;
  }
  if (gdrag.kind === "arrow") {
    // 矢印の向きに、マウスが進んだ分だけ動かす（画面の上の矢印の長さ ＝ 空間の中の L）
    const [sx, sy] = gdrag.s2; const len2 = sx * sx + sy * sy || 1;
    const t = ((q[0] - gdrag.q0[0]) * sx + (q[1] - gdrag.q0[1]) * sy) / len2 * gdrag.L;
    moveIds(gdrag.ids, gdrag.axis.clone().multiplyScalar(t - gdrag.done)); gdrag.done = t;
  } else {
    const a = Math.atan2(q[1] - gdrag.c2[1], q[0] - gdrag.c2[0]); let da = a - gdrag.a0; if (da > Math.PI) da -= Math.PI * 2; if (da < -Math.PI) da += Math.PI * 2;
    gdrag.a0 = a; tiltIds(gdrag.ids, gdrag.axis, THREE.MathUtils.radToDeg(da) * gdrag.sign, gdrag.c);
  }
  updMenuBadge(); updMenuFoot();
}
// 矢印・輪に乗ったら太くする（どれをつかめるか分かるように）
$("seView").addEventListener("mousemove", (ev) => { if (gdrag || drag) return; const h = !VIEW_ONLY && st.sel ? gPick(ev) : null; const k = h ? h.p.k : ""; if (k !== gHover) gHover = k; $("seView").style.cursor = k === "w" || k === "e" ? "ew-resize" : k === "n" || k === "s" ? "ns-resize" : k === "nw" || k === "se" ? "nwse-resize" : k === "ne" || k === "sw" ? "nesw-resize" : k === "spin" ? "grab" : k === "pitch" ? "ns-resize" : k === "yaw" ? "ew-resize" : k ? "pointer" : ""; });
(function gLoop() { try { gDraw(); } catch {} requestAnimationFrame(gLoop); })();
// W：矢印（動かす）、E：輪（回す）。A-Frame の編集画面と同じキー
document.addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input, textarea, select")) return;
  if (e.key === "w" || e.key === "W") setGMode("move"); else if (e.key === "e" || e.key === "E") setGMode("rotate");
});
// キーボードで動かす（2026-12-20 田中さん「キーボードで移動をさせれるようにしたい」）
//   矢印だけ：見ている面のまま、上下左右にまっすぐずらす
//   Shift＋←→：平面のまま、その場で360度くるっと回す／Shift＋↑↓：前後（↑で奥へ、↓で手前へ）
//   Shift＋Z＋←→：選んだものを縦の線を軸に横に回す／Shift＋Z＋↑↓：横の線を軸に前後に倒す
//   押し続けるとキーの連打で動き続ける。戻る（Ctrl+Z）は、押し終わった形を1回分として控える
const KEYMV = { z: false };
document.addEventListener("keyup", (e) => { if (e.code === "KeyZ" || (e.key || "").toLowerCase() === "z") KEYMV.z = false; });
window.addEventListener("blur", () => { KEYMV.z = false; });
document.addEventListener("keydown", (e) => {
  if (e.code === "KeyZ" || (e.key || "").toLowerCase() === "z") { if (!e.ctrlKey && !e.metaKey) KEYMV.z = true; return; }
  const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]; if (!k) return;
  if (VIEW_ONLY || e.ctrlKey || e.metaKey || e.altKey) return;
  if (typeof FL !== "undefined" && FL.on) return;   // 間取り図を見ているときは、3D のものを動かさない
  const t = e.target; if (t && t.closest && t.closest("input, textarea, select, [contenteditable]")) return;
  if (document.getElementById("seMd") || document.getElementById("seIntro") || document.getElementById("seMp") || document.getElementById("seAsk")) return;   // 窓を開いているときは動かさない
  const ids = selIds(); if (!ids.length) return;
  e.preventDefault();
  const [dx, dy] = k; const fast = e.repeat ? 1 : 1;   // 連打の速さはキーの繰り返しにまかせる
  if (e.shiftKey && KEYMV.z) {
    // 選んだもの自身の向きを変える（真ん中を通る線のまわり）
    const c = selCenter(ids); const dir = c.lengthSq() ? c.clone().normalize() : new THREE.Vector3(0, 0, -1);
    const up = new THREE.Vector3(0, 1, 0); let side = new THREE.Vector3().crossVectors(dir, up); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
    if (dx) tiltIds(ids, up, -dx * 2 * fast, c); else tiltIds(ids, side, -dy * 2 * fast, c);   // ↑で上側が奥へ倒れる
    afterEdit();
  } else if (e.shiftKey) {
    // 平面のまま、その場でくるっと回す（見ている向きの線を軸に。右で時計回り）（2026-12-20 田中さん「選択したものが平面で360度まわるやつ」）
    if (dx) { const c = selCenter(ids); const dir = c.lengthSq() ? c.clone().normalize() : new THREE.Vector3(0, 0, -1); tiltIds(ids, dir, dx * 3 * fast, c); afterEdit(); }
    else nudge("depth", "", dy > 0 ? 1.02 : 1 / 1.02);
  } else {
    // 見ている面のまま、まっすぐずらす。遠いものほど大きく動かして、見た目の動きをそろえる
    const c = selCenter(ids); const dist = Math.max(c.length(), 1); const dir = c.lengthSq() ? c.clone().normalize() : new THREE.Vector3(0, 0, -1);
    const up0 = new THREE.Vector3(0, 1, 0); let side = new THREE.Vector3().crossVectors(dir, up0); if (side.lengthSq() < 1e-6) side.set(1, 0, 0); side.normalize();
    const upv = new THREE.Vector3().crossVectors(side, dir).normalize();
    const step = dist * 0.01 * fast;
    moveIds(ids, side.multiplyScalar(dx * step).add(upv.multiplyScalar(dy * step)));
    afterEdit();
  }
}, true);
function setGMode(m) { try { localStorage.setItem("seGMode", m); } catch {} renderMenu(); }


// ── 本番と同じに見せる飾り（2026-12-17 田中さん「本番ではテキストも表示されているのに、エディタではされていない／動画も最初のサムネと動画と分かるものを」）
//   空間のページは、ボタンの文字（btn-text）を青い帯で、動画（video_file）を板で出している。中身（本文）には書かれていないので、Editor でも同じものを足して見せる。
//   足したものは保存の数字には入らない（保存は本文に書いてある部品だけ）。帯の色・大きさは本番に近づけた目安
const _lab = new Map(), _thumb = new Map();
// 本番の空間の決まり：ボタンの文字（btn-text）が入っていればそれを、空なら本文のボタンの data-text を帯に出す（2026-12-18 確かめた。
//   田中さん「エディタで編集したのに本番に反映されていない」：btn-text を空にしても、本番は data-text の文字を出し続けていた）
function btnText(h) {
  const f = st.fields.get(h.id); const own = f && f.acf && Object.prototype.hasOwnProperty.call(f.acf, "btn-text");
  let v = own ? f.acf["btn-text"] : h.acf?.["btn-text"];
  if (!String(v || "").trim() && !own) { const m = String(h.html || "").match(/<a-(?:cylinder|circle)\b[^>]*\sdata-text="([^"]*)"/i); if (m) v = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"); }
  return String(v || "").replace(/\\n/g, "\n").trim();
}
// 文字の帯の絵（青い角丸・白い太字）。行が多いときは縦に伸ばす
function labelImg(text) {
  if (_lab.has(text)) return _lab.get(text);
  const lines = text.split("\n").slice(0, 4); const fs = 64, pad = 34, lh = fs * 1.25;
  const c = document.createElement("canvas"); const x = c.getContext("2d"); x.font = `bold ${fs}px "Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif`;
  const w = Math.min(1600, Math.max(260, Math.ceil(Math.max(...lines.map((l) => x.measureText(l).width))) + pad * 2)); const h = Math.round(lines.length * lh + pad * 1.4);
  c.width = w; c.height = h; x.font = `bold ${fs}px "Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif`;
  x.fillStyle = "rgba(74,168,224,0.92)"; const r = 14; x.beginPath(); x.moveTo(r, 0); x.arcTo(w, 0, w, h, r); x.arcTo(w, h, 0, h, r); x.arcTo(0, h, 0, 0, r); x.arcTo(0, 0, w, 0, r); x.fill();
  x.fillStyle = "#fff"; x.textAlign = "center"; x.textBaseline = "middle"; lines.forEach((l, i) => x.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lh));
  const v = { url: c.toDataURL("image/png"), aspect: w / h }; _lab.set(text, v); return v;
}
// 動画の板の絵：はじめは「動画」の印だけ。最初の1コマが取れたら、それに再生の印を重ねたものに替える
function videoPlaceholder(frame) {
  const c = document.createElement("canvas"); c.width = 640; c.height = 360; const x = c.getContext("2d");
  if (frame) x.drawImage(frame, 0, 0, 640, 360); else { x.fillStyle = "#101816"; x.fillRect(0, 0, 640, 360); }
  x.fillStyle = "rgba(0,0,0,.35)"; x.fillRect(0, 0, 640, 360);
  x.fillStyle = "rgba(255,255,255,.92)"; x.beginPath(); x.arc(320, 180, 58, 0, Math.PI * 2); x.fill();
  x.fillStyle = "#0d5b47"; x.beginPath(); x.moveTo(302, 150); x.lineTo(302, 210); x.lineTo(352, 180); x.closePath(); x.fill();
  x.fillStyle = "#fff"; x.font = 'bold 30px "Hiragino Sans","Noto Sans JP",sans-serif'; x.textAlign = "left"; x.fillText("動画", 22, 46);
  return c.toDataURL("image/jpeg", 0.85);
}
let _vph = "";
function videoThumb(url) {
  if (!_vph) _vph = videoPlaceholder(null);
  const e = _thumb.get(url); if (e) return e.url || _vph;
  const ent = { url: "" }; _thumb.set(url, ent);
  // 最初の少しだけ読んで、0.5秒あたりの1コマを取る（kinbot を通すと、頭の部分だけ運ぶ）
  const v = document.createElement("video"); v.muted = true; v.preload = "metadata"; v.playsInline = true; v.crossOrigin = "anonymous";
  const done = () => { try { ent.url = videoPlaceholder(v); refreshVideoThumbs(url, ent.url); } catch {} v.removeAttribute("src"); v.load(); };
  v.addEventListener("loadedmetadata", () => { try { if (v.videoWidth && v.videoHeight) { ent.w = v.videoWidth; ent.h = v.videoHeight; resizeVideoBoards(url, ent); } } catch {} try { v.currentTime = Math.min(0.5, (v.duration || 1) / 3); } catch { done(); } }, { once: true });
  v.addEventListener("seeked", done, { once: true });
  v.addEventListener("error", () => {}, { once: true });
  v.src = proxied(url);
  return _vph;
}
// 動画の板の大きさ：本番の空間は、動画の「横・縦の画素数 ÷ 1000」の大きさで出している（640×320 の動画は 0.64×0.32、1920×1080 は 1.92×1.08）。
//   前はいつも 0.64×0.36 にしていて、1920×1080 の動画だけ本番より3倍ほど小さく見えた（2026-12-17 田中さん「動画の大きさがあわない」グループホーム-リビングの世話人）。
//   動画の頭を読んで大きさが分かったら、エディタの板もその大きさに直す
const videoSize = (url) => { const e = _thumb.get(url); return e && e.w && e.h ? [e.w / 1000, e.h / 1000] : [0.64, 0.36]; };
function resizeVideoBoards(url, ent) {
  const W = ent.w / 1000, H = ent.h / 1000;
  for (const el of document.querySelectorAll("[data-se-vid]")) if (el.getAttribute("data-se-vid") === url) { el.setAttribute("width", String(W)); el.setAttribute("height", String(H)); }
  if (st.soft && soft.root) { soft.root.traverse((o) => { if (o.isMesh && o.userData.vid === url) { o.geometry.dispose(); o.geometry = new THREE.PlaneGeometry(W, H); } }); soft.redraw(); }
}
function refreshVideoThumbs(url, img) {
  for (const el of document.querySelectorAll("[data-se-vid]")) if (el.getAttribute("data-se-vid") === url) el.setAttribute("src", img);
  if (st.soft && soft.root) { soft.root.traverse((o) => { if (o.isMesh && o.userData.vid === url) o.userData.src = img; }); soft.redraw(); }
}
// ホットスポットに、動画の板・文字の帯を足す（add で足す。3D は部品、軽い表示はテンプレートの要素）
function decorate(h, tops, add, doc = document) {
  const type = h.acf?.type;
  const vPick = st.fields.get(h.id)?.vidPick;   // メニューで差し替えた動画（保存の前でも、エディタでは新しい動画を見せる）
  if (type === "video" && (h.acf?.video_file || vPick) && tops[0]) {
    const url = vPick || String(typeof h.acf.video_file === "object" ? h.acf.video_file.url || "" : h.acf.video_file);
    if (url) {
      // 本番は「コンテンツ枠」（3.61×2.025 の枠の画像）の中に動画を出しているので、同じ大きさの板にする
      // 動画の板の大きさ：本番の動画の部品には大きな倍率（例 4.5×5）が付いていて、部品の中の動画は「画素数 ÷ 1000」（下の videoSize）。
      //   前は 3.61×2.03 にしていて、倍率がかかって画面をふさいだ（2026-12-17 田中さんの画面）
      const p = doc.createElement("a-plane"); p.setAttribute("data-se-helper", "video"); p.setAttribute("data-se-vid", url);
      const thumb = videoThumb(url); const [vw, vh] = videoSize(url);   // 大きさは動画の画素数 ÷ 1000（分かるまでは 0.64×0.36）
      p.setAttribute("width", String(vw)); p.setAttribute("height", String(vh)); p.setAttribute("material", "shader: flat; side: double"); p.setAttribute("src", thumb);
      tops[0].appendChild(p);
    }
  }
  // 3D モデル（glb）：本番は「file-glb」のファイルを部品に読み込んで出している。3D の表示では同じく読み込み、軽い表示では「3Dモデル」の札を出す
  if (type === "glb" && h.acf?.["file-glb"] && tops[0] && !tops[0].querySelector("a-gltf-model, [gltf-model]")) {   // 本文にもうモデルの部品があるときは足さない
    const url = String(typeof h.acf["file-glb"] === "object" ? h.acf["file-glb"].url || "" : h.acf["file-glb"]);
    if (url) {
      if (doc === document && !st.soft) { const m = doc.createElement("a-entity"); m.setAttribute("data-se-helper", "glb"); m.setAttribute("gltf-model", `url(${proxied(url)})`); tops[0].appendChild(m); }
      else { const p = doc.createElement("a-plane"); p.setAttribute("data-se-helper", "glb"); p.setAttribute("width", "0.9"); p.setAttribute("height", "0.9"); p.setAttribute("position", "0 0.45 0"); p.setAttribute("src", modelBadge(url)); tops[0].appendChild(p); }
    }
  }
  const t = (type === "modal" || type === "move") ? btnText(h) : "";
  if (t && tops[0]) {
    // 3D のときは A-Frame の部品なので、位置が文字でなく {x,y,z} で返ってくることがある
    //   （立ち上げ前は 0 0 0 が返ることもあるので、本文のテンプレートの文字から読む）
    const t0 = document.createElement("template"); t0.innerHTML = h.html;
    const top0 = [...t0.content.querySelectorAll("*")].find((el) => /^A-/.test(el.tagName));
    const pos = String((top0 && top0.getAttribute("position")) || "0 0 -3").trim().split(/\s+/).map(Number);
    if (pos.length < 3 || pos.some((n) => !Number.isFinite(n))) return;
    const L = labelImg(t); const H = 0.32 * Math.max(1, t.split("\n").length * 0.75), W = H * L.aspect;
    const d = Math.hypot(pos[0], pos[2]) || 1; const k = Math.max(0, (d - 0.15) / d);   // 少しだけ手前（真ん中寄り）に出して、ボタンに埋もれないように
    // 本番の空間は、文字の帯をボタン（丸い板・移動の丸）の「子ども」にして、ボタンから見て 0 0 -0.35・向き 90 0 0 に置く。
    //   だからボタンを傾けると帯もいっしょに動き、向きによっては裏返る。エディタも同じ置き方にして、本番と同じ見え方にする
    //   （2026-12-17 田中さん「本番とエディタがちがう」。前は帯をボタンと別に、いつもボタンの下にまっすぐ立てて出していた）
    const btn = tops[0]; const bt = String(btn.tagName || "").toUpperCase();
    if (bt === "A-CYLINDER" || bt === "A-CIRCLE") {
      const el = doc.createElement("a-plane"); el.setAttribute("data-se-helper", "label");
      el.setAttribute("position", "0 0 -0.35"); el.setAttribute("rotation", "90 0 0");
      el.setAttribute("width", String(W)); el.setAttribute("height", String(H)); el.setAttribute("material", "shader: flat; transparent: true; side: double"); el.setAttribute("src", L.url);
      btn.appendChild(el); return;
    }
    const yaw = THREE.MathUtils.radToDeg(Math.atan2(-pos[0], -pos[2]));               // 空間の真ん中を向く
    const el = doc.createElement("a-plane"); el.setAttribute("data-se-helper", "label");
    el.setAttribute("position", `${pos[0] * k} ${pos[1] - 0.14 - H / 2} ${pos[2] * k}`); el.setAttribute("rotation", `0 ${yaw} 0`);
    el.setAttribute("width", String(W)); el.setAttribute("height", String(H)); el.setAttribute("material", "shader: flat; transparent: true; side: double"); el.setAttribute("src", L.url);
    add(el);
  }
}

// 軽い表示で 3D モデルの場所を見せる札（ファイル名つき）
const _mb = new Map();
function modelBadge(url) {
  if (_mb.has(url)) return _mb.get(url);
  const c = document.createElement("canvas"); c.width = 320; c.height = 320; const x = c.getContext("2d");
  x.fillStyle = "rgba(13,91,71,.88)"; x.beginPath(); x.arc(160, 160, 156, 0, Math.PI * 2); x.fill();
  x.strokeStyle = "#5DCAA5"; x.lineWidth = 10; x.lineJoin = "round"; x.beginPath(); x.moveTo(160, 70); x.lineTo(240, 115); x.lineTo(240, 205); x.lineTo(160, 250); x.lineTo(80, 205); x.lineTo(80, 115); x.closePath(); x.moveTo(80, 115); x.lineTo(160, 160); x.lineTo(240, 115); x.moveTo(160, 160); x.lineTo(160, 250); x.stroke();
  x.fillStyle = "#fff"; x.font = 'bold 30px "Hiragino Sans","Noto Sans JP",sans-serif'; x.textAlign = "center"; x.fillText("3Dモデル", 160, 290);
  const v = c.toDataURL("image/png"); _mb.set(url, v); return v;
}


// ── ほかの空間から写して足す（2026-12-17 田中さん「ネオキャリアのロボットをエディタに設置したい」）
//   元の空間のホットスポットを（ブラウザから）読み、いま見ている向きの正面に来るよう、空間の真ん中を中心に回してから送る。
//   ファイル（3Dモデル・画像・動画）はサーバーが元の空間から取り寄せ、この空間の WordPress に入れ直す。足したものは右上の ← で消せる（ゴミ箱へ）
const ADD = { site: "", items: [], loading: false, links: new Map(), assets: new Map() };
const FILE_FIELDS = ["file-glb", "panel-img", "video_file"];
async function loadAddSource() {
  let src = String($("seAddSrc").value || "").trim().replace(/\/+$/, ""); if (!/^https:\/\/[a-z0-9-]+\.aticoti\.com$/i.test(src)) { $("seAddMsg").textContent = "https://〇〇.aticoti.com の形で入れてください"; return; }
  ADD.site = src; ADD.items = []; ADD.loading = true; $("seAddMsg").textContent = "読んでいます…"; renderAddList();
  try {
    const [hots, pages] = await Promise.all([wpAll(src, "/wp/v2/hotspot?_fields=id,title,content,acf"), wpAll(src, "/wp/v2/pages?_fields=id,title,acf,link")]);
    ADD.links = new Map(pages.filter((p) => p.acf && p.acf["scene-id"] && p.link).map((p) => [String(p.acf["scene-id"]), p.link])); ADD.assets = new Map();
    const sceneName = new Map(pages.filter((p) => p.acf && p.acf["scene-id"]).map((p) => [String(p.acf["scene-id"]), txtS(p.title?.rendered)]));
    ADD.items = hots.map((h) => ({ id: h.id, title: txtS(h.title?.rendered), html: String(h.content?.rendered || ""), acf: h.acf || {}, scene: sceneName.get(String(h.acf?.["put-scene-id"] || "")) || String(h.acf?.["put-scene-id"] || "") }));
    $("seAddMsg").textContent = `${ADD.items.length}件のホットスポットがあります。「この場面に足す」を押すと、いま見ている向きの正面に置きます`;
  } catch (e) { $("seAddMsg").textContent = `読めませんでした：${e.message}`; }
  ADD.loading = false; renderAddList();
}
function renderAddList() {
  const dl = $("seAddSrcList"); if (dl && !dl.childElementCount) dl.innerHTML = st.sites.map((x) => `<option value="${esc(x.site)}">${esc(x.name)}</option>`).join("");
  const q = String($("seAddFilter").value || "").trim();
  const list = ADD.items.filter((h) => !q || (h.title + h.scene + (TYPE_JA[h.acf.type] || "")).includes(q)).slice(0, 120);
  $("seAddList").innerHTML = ADD.loading ? "" : list.map((h) => `<div class="it"><span class="se-type">${esc(TYPE_JA[h.acf.type] || h.acf.type || "-")}</span><span class="t" title="${esc(h.title)}">${esc(h.title)}</span><small>${esc(h.scene)}</small><button type="button" data-addhot="${h.id}">この場面に足す</button></div>`).join("") || (ADD.site ? `<div class="sm-empty">見つかりません</div>` : "");
}
function camYawRad() { if (st.soft) return soft.yaw; const lc = lookCtl(); return lc ? lc.yawObject.rotation.y : 0; }
async function addFromSource(hid) {
  const h = ADD.items.find((x) => x.id === hid); if (!h || !st.scene) return;
  if (!st.canSave) { $("seAddMsg").textContent = "国内の中継の準備ができてから足せます"; return; }
  // 置き場所：元の部品を、空間の真ん中を中心に横に回して、いま見ている向きの正面へ（距離と高さ、部品どうしの並びはそのまま）
  const tpl = document.createElement("template"); tpl.innerHTML = h.html;
  const tops = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && !(el.parentElement && /^A-/.test(el.parentElement.tagName)));
  if (!tops.length) { $("seAddMsg").textContent = "このホットスポットには中身（部品）がありません"; return; }
  const v3 = (s, d) => { const a = String(s || "").trim().split(/\s+/).map(Number); return a.length >= 3 && a.every(Number.isFinite) ? a : d; };
  const p0 = v3(tops[0].getAttribute("position"), [0, 0, -3]);
  const delta = camYawRad() - Math.atan2(-p0[0], -p0[2]);
  const f = (n) => Number(n.toFixed(5)).toString();
  for (const el of tops) {
    const p = v3(el.getAttribute("position"), [0, 0, 0]); const c = Math.cos(delta), sn = Math.sin(delta);
    el.setAttribute("position", `${f(p[0] * c + p[2] * sn)} ${f(p[1])} ${f(-p[0] * sn + p[2] * c)}`);
    const r = v3(el.getAttribute("rotation"), [0, 0, 0]); el.setAttribute("rotation", `${f(r[0])} ${f(r[1] + THREE.MathUtils.radToDeg(delta))} ${f(r[2])}`);
  }
  const acf = {}; const files = [];
  for (const [k, v] of Object.entries(h.acf)) {
    if (k === "put-scene-id") continue;
    if (FILE_FIELDS.includes(k)) { const u = typeof v === "object" && v ? v.url : v; if (u && /^https:\/\//.test(String(u))) files.push({ field: k, url: String(u) }); continue; }
    if (typeof v === "string" || typeof v === "number") acf[k] = v;
  }
  if (!await seAsk(`「${h.title}」を、この空間の「${st.scene.title}」に足しますか？\n${files.length ? "ファイル（" + files.map((x) => x.url.split("/").pop()).join("・") + "）を、この空間の WordPress に入れ直します。\n" : ""}足したあとは右上の ← で消せます。`)) return;
  // 中身が元の空間の「場面の素材（#名前）」を使っていたら、そのファイルのアドレスも一緒に送る（こちらの空間には無いので、写して直接指す）
  //   （2026-12-17 田中さん「ロボットを置きたいけど、エディタの画面から現れない」：#ent-model-walk-robot がこちらに無く、出てこなかった）
  const assets = [];
  const refs = [...new Set([...tops.map((el) => el.outerHTML).join("").matchAll(/"#([\w\-:.]+)"/g)].map((m) => m[1]))].filter((id) => !(st.assets && st.assets[id]) && !/_src$/.test(id));
  if (refs.length) {
    try { const link = (ADD.links && ADD.links.get(String(h.acf["put-scene-id"] || ""))) || ADD.site; if (!ADD.assets.has(link)) ADD.assets.set(link, (await api(`/api/space/assets?site=${encodeURIComponent(ADD.site)}&url=${encodeURIComponent(link)}`)).items || {});
      const am = ADD.assets.get(link) || {}; for (const id of refs) if (am[id]) assets.push({ id, url: am[id] }); } catch {}
  }
  $("seAddMsg").textContent = files.length || assets.length ? "ファイルを写しています…（大きいと少しかかります）" : "足しています…";
  try {
    const r = await api("/api/space/hotspot/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, scene: st.scene.sceneId, title: h.title, content: tops.map((el) => el.outerHTML).join("\n"), acf, files, assets }) });
    if (r.backupId) setLast("undo", new Map([[r.id, r.backupId]]));
    $("seAddMsg").textContent = `「${h.title}」を足しました。お客様の空間にも出ています。矢印と輪で、位置と向きを合わせてください`;
    const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true });
    st.multi = new Set([r.id]); select(r.id);
  } catch (e) { $("seAddMsg").textContent = `足せませんでした：${e.message}`; }
}
// ── コピーと貼り付け（2026-12-17 田中さん「コピーしてほかのシーンで貼り付けできるように。Ctrl+C でコピー、Ctrl+V で貼り付け」）
//   選んでいるもの（いくつでも）を控え、ほかの場面（ほかの空間でもよい）で貼ると、並びはそのまま、いま見ている正面に置く。
//   まだ保存していない直し（位置・向き・大きさ）も、控えるときに入れる。控えはこのブラウザに残る（タブを閉じても次の貼り付けに使える）
const CLIP_KEY = "seClip";
function clipCopy() {
  const ids = selIds(); if (!ids.length) { seToast("コピーするホットスポットを、先に押して選んでください"); return; }
  const items = [];
  for (const id of ids) {
    const h = st.data.hotspots.find((x) => x.id === id); if (!h) continue;
    const tpl = document.createElement("template"); tpl.innerHTML = h.html;
    const all = [...tpl.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName));
    for (const e of editsFor(id)) { const el = all[e.idx]; if (!el) continue; for (const k of ["position", "rotation", "scale"]) if (e[k]) el.setAttribute(k, e[k]); }
    const tops = all.filter((x) => !(x.parentElement && /^A-/.test(x.parentElement.tagName)));
    const html = tops.map((el) => el.outerHTML).join("\n");
    const refs = [...new Set([...html.matchAll(/"#([\w\-:.]+)"/g)].map((m) => m[1]))];
    const assets = {}; for (const r of refs) if (st.assets && st.assets[r]) assets[r] = st.assets[r];
    items.push({ title: h.title, html, acf: h.acf || {}, assets });
  }
  try { localStorage.setItem(CLIP_KEY, JSON.stringify({ site: st.site, at: Date.now(), items })); } catch {}
  seToast(`${items.length}件をコピーしました。貼りたい場面を開いて Ctrl+V で貼り付けられます`);
}
async function clipPaste() {
  let c = null; try { c = JSON.parse(localStorage.getItem(CLIP_KEY) || "null"); } catch {}
  if (!c || !c.items || !c.items.length) { seToast("コピーしたものがありません。ホットスポットを選んで Ctrl+C を押してください"); return; }
  if (!st.scene) return; if (!st.canSave) { seToast("国内の中継の準備ができてから貼り付けられます", true); return; }
  if (!await seAsk(`コピーした${c.items.length}件を、「${st.scene.title}」に貼り付けますか？\n${c.site !== st.site ? "ほかの空間からのコピーなので、ファイルもこの空間の WordPress に入れ直します。\n" : ""}お客様の空間にもすぐ出ます（右上の ← で消せます）`)) return;
  // 並びはそのまま、1つ目の向きを、いま見ている正面に合わせて、全部を同じだけ回す
  const v3 = (s0, d) => { const a = String(s0 || "").trim().split(/\s+/).map(Number); return a.length >= 3 && a.every(Number.isFinite) ? a : d; };
  const parse = (html) => { const t = document.createElement("template"); t.innerHTML = html; return [...t.content.querySelectorAll("*")].filter((el) => /^A-/.test(el.tagName) && !(el.parentElement && /^A-/.test(el.parentElement.tagName))); };
  const first = parse(c.items[0].html)[0]; const p0 = v3(first && first.getAttribute("position"), [0, 0, -3]);
  const delta = camYawRad() - Math.atan2(-p0[0], -p0[2]); const cs = Math.cos(delta), sn = Math.sin(delta); const f = (n) => Number(n.toFixed(5)).toString();
  const made = new Map(); let n = 0;
  for (const it of c.items) {
    const tops = parse(it.html);
    for (const el of tops) { const p = v3(el.getAttribute("position"), [0, 0, 0]); el.setAttribute("position", `${f(p[0] * cs + p[2] * sn)} ${f(p[1])} ${f(-p[0] * sn + p[2] * cs)}`); const r = v3(el.getAttribute("rotation"), [0, 0, 0]); el.setAttribute("rotation", `${f(r[0])} ${f(r[1] + THREE.MathUtils.radToDeg(delta))} ${f(r[2])}`); }
    const acf = {}; const files = [];
    for (const [k, v] of Object.entries(it.acf || {})) { if (k === "put-scene-id") continue; if (FILE_FIELDS.includes(k)) { const u = typeof v === "object" && v ? v.url : v; if (u && /^https:\/\//.test(String(u))) files.push({ field: k, url: String(u) }); continue; } if (typeof v === "string" || typeof v === "number") acf[k] = v; }
    const assets = c.site !== st.site ? Object.entries(it.assets || {}).filter(([id]) => !/_src$/.test(id) && !(st.assets && st.assets[id])).map(([id, url]) => ({ id, url })) : [];
    say(`貼り付けています…（${n + 1}/${c.items.length}）`);
    try { const r = await api("/api/space/hotspot/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ site: st.site, scene: st.scene.sceneId, title: String(it.title || "").replace(/_[^_]*$/, "") + "_" + st.scene.title, content: tops.map((el) => el.outerHTML).join("\n"), acf, files, assets }) });
      if (r.backupId) made.set(r.id, r.backupId); n++; }
    catch (e) { seToast(`貼り付けられませんでした：${e.message}`, true); break; }
  }
  if (made.size) setLast("undo", made);
  if (n) seToast(`${n}件を貼り付けました。矢印や枠で位置を合わせてください`);
  const keep = st.scene.sceneId; await openSite(st.site, true); await openScene(keep, { keepView: true });
  if (made.size) { st.multi = new Set(made.keys()); select([...made.keys()][0]); }
}
// 3D の画面を押したら、上の検索・場面の欄から「入力中」を外す（3D の画面は押しても入力の欄から離れないので、Ctrl+C が欄の文字のコピーになっていた）
//   （2026-12-17 田中さん「Ctrl+C しても何もおきない」）
$("seView").addEventListener("pointerdown", () => { const a = document.activeElement; if (a && a !== document.body && a.closest && !a.closest("#seMenu") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) a.blur(); }, true);
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = (e.key || "").toLowerCase(); const code = e.code || "";
  const isC = k === "c" || code === "KeyC", isV = k === "v" || code === "KeyV"; if (!isC && !isV) return;
  // 文字を打つ欄の中では、ふつうの文字のコピー・貼り付けのまま（場面のプルダウンやチェックは除く）
  const t = e.target; if (t && t.closest && t.closest("textarea, [contenteditable], input:not([type=checkbox]):not([type=range]):not([type=radio])")) return;
  // ページの文字を選んでいるときの Ctrl+C は、その文字のコピーのまま
  if (isC && String(window.getSelection ? getSelection() : "").trim() && !selIds().length) return;
  e.preventDefault(); if (isC) clipCopy(); else clipPaste();
}, true);
$("seAddLoad").addEventListener("click", loadAddSource);
$("seAddSrc").addEventListener("keydown", (e) => { if (e.key === "Enter") loadAddSource(); });
$("seAddFilter").addEventListener("input", renderAddList);
$("seAddList").addEventListener("click", (e) => { const b = e.target.closest("[data-addhot]"); if (b) addFromSource(Number(b.dataset.addhot)); });
const txtS = (v) => String(v || "").replace(/<[^>]+>/g, "").replace(/&#8211;/g, "–").replace(/&amp;/g, "&").replace(/&#038;/g, "&");
