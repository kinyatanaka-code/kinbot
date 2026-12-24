// 空間エディタ（2026-12-16 田中さん「空間のプレビューからコンテンツを追加したり移動させたり編集できるようにしたい」
//   「kinbot の上にエディタというボタンを設置してほしい」）。
//
// アチコチバースの空間（〇〇.aticoti.com）は、どの会社も同じ WordPress のテーマ（VR-Theme・A-Frame）で動いている。
//   ・場面（部屋）＝固定ページ。ACF の scene-id・is-scene・default-rotate・image360（360°の写真）
//   ・ホットスポット＝投稿タイプ「hotspot」。ACF の type・put-scene-id（置く場面）など。本文に A-Frame の HTML（位置・向き・大きさ）
// 読むのは WordPress の公開の窓口（REST API）から。書くのは、WordPress で発行した「アプリケーションパスワード」で入る
//   （鍵は Railway の環境変数 ATICOTI_WP_USER・ATICOTI_WP_APP_PASSWORD。コードやログには書かない）。
// 書きかえる前の中身は、必ず kinbot の DB（space_backups）に控えてから書く（元に戻せるように）。
//
// 360°の写真は、ブラウザの 3D 表示（WebGL）で別のサイトの画像を使うと読めないことがあるため、kinbot を通して渡す（/api/space/img）。

import { Readable } from "node:stream";
import multer from "multer";
import * as XLSX from "xlsx";
const mediaUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
// 書きかえてよい ACF の項目（種類・置く場面・ボタンの文字・移動先・向き・リンク・埋め込み・画像）
const ACF_EDIT = ["btn-text", "move-secne-id", "move-rotate", "click_link", "iframe_url", "panel-img", "put-scene-id", "hotspot-edit", "video_file", "file-glb"];   // video_file・file-glb：動画・3Dの差し替え（メディアの番号）2026-12-20   // hotspot-edit：モーダルの窓の中身（HTML）2026-12-18
// 窓の中身（HTML）から、動くもの（script・on〜・javascript:）を外す。中身は WordPress にそのまま入り、空間を見る人の画面で開くため
const cleanModalHtml = (h) => String(h || "").replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/<\/?(script|object|embed|form)\b[^>]*>/gi, "").replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "").replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, "$1=$2#$2");
const SITE_RE = /^https:\/\/[a-z0-9-]+\.aticoti\.com$/i;
// 空間のサーバーは、ふつうのブラウザでない呼び出しを断ることがあるので、ブラウザと同じ名乗りで呼ぶ
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 kinbot-space-editor";
const TAG_RE = /<(a-[a-z-]+)\b([^>]*)>/gi;   // 本文の中の A-Frame の部品（開きタグ）

export function siteOrigin(u) {
  try { const x = new URL(String(u || "").trim()); const o = `${x.protocol}//${x.host}`.toLowerCase(); return SITE_RE.test(o) ? o : ""; } catch { return ""; }
}
// ── 書くときの入り方（2026-12-17 田中さん）：
//   空間のサーバーは海外からのログイン・管理の窓口を断るので、日本に置いた中継（relay-jp）を通す（SPACE_RELAY_URL・SPACE_RELAY_KEY）。
//   ログインの ID・パスワードは、空間の一覧シート（I列＝ID・J列＝パスワード）から、その空間の行を探して使う
//   （田中さん「I列J列に顧客ごとにIDとパスワードがあるからそれでログインする感じだ」）。
//   パスワードは kinbot の DB に残さず、ログにも出さない。シートは10分だけ覚え、ログインした状態は20分だけ覚える
const relayCfg = () => ({ url: String(process.env.SPACE_RELAY_URL || "").trim(), key: String(process.env.SPACE_RELAY_KEY || "").trim() });
export const relayReady = () => { const c = relayCfg(); return !!(c.url && c.key); };
async function relayFetch(url, { method = "GET", headers = {}, body } = {}) {
  const c = relayCfg(); if (!c.url || !c.key) throw new Error("国内の中継がまだ設定されていません（SPACE_RELAY_URL・SPACE_RELAY_KEY）");
  const r = await fetch(c.url, { method: "POST", headers: { "content-type": "application/json", "x-relay-key": c.key }, body: JSON.stringify({ url, method, headers: { "user-agent": UA, ...headers }, bodyB64: body ? Buffer.from(body).toString("base64") : undefined }), signal: AbortSignal.timeout(90000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`国内の中継に断られました：${j.error || r.status}`);
  const buf = Buffer.from(j.bodyB64 || "", "base64");
  return { status: j.status, headers: j.headers || {}, setCookies: j.setCookies || [], text: buf.toString("utf8") };
}
let _cred = { at: 0, rows: null };
async function credRows(dep) {
  if (_cred.rows && Date.now() - _cred.at < 10 * 60000) return _cred.rows;
  const id = String(process.env.SPACE_CRED_SHEET_ID || "1cexYQQi3DzgzwSGLbzwnjMhNsCd7PSoY");
  const token = await dep.driveAccessToken(dep.ownerEmail()); if (!token) throw new Error("シートを読む Google が連携されていません");
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`空間の一覧シートを読めませんでした（${r.status}）`);
  const wb = XLSX.read(Buffer.from(await r.arrayBuffer()), { type: "buffer" });
  const rows = []; for (const n of wb.SheetNames) for (const row of XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: "" })) rows.push(row.map((c) => String(c ?? "")));
  _cred = { at: Date.now(), rows }; return rows;
}
function credFor(rows, site) {
  const host = new URL(site).host.toLowerCase();
  const row = rows.find((r) => r.some((c) => c.toLowerCase().includes(host)));
  return row ? { user: String(row[8] || "").trim(), pass: String(row[9] || "").trim() } : null;   // I列・J列
}
const sessions = new Map();   // 空間 → { cookie, nonce, at }
async function wpSession(dep, site) {
  const s0 = sessions.get(site); if (s0 && Date.now() - s0.at < 20 * 60000) return s0;
  const c = credFor(await credRows(dep), site);
  if (!c || !c.user || !c.pass) throw new Error("空間の一覧シートに、この空間の ID・パスワード（I列・J列）が見つかりません");
  const form = new URLSearchParams({ log: c.user, pwd: c.pass, "wp-submit": "Log In", redirect_to: `${site}/wp-admin/`, testcookie: "1" }).toString();
  const r = await relayFetch(`${site}/wp-login.php`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: "wordpress_test_cookie=WP%20Cookie%20check" }, body: form });
  const cookies = r.setCookies.map((x) => x.split(";")[0]).filter((x) => /^wordpress_/i.test(x));
  if (!cookies.some((x) => /^wordpress_logged_in_/i.test(x))) throw new Error(`その空間の WordPress にログインできませんでした（${r.status}）。シートの ID・パスワードを確かめてください`);
  const cookie = ["wordpress_test_cookie=WP%20Cookie%20check", ...cookies].join("; ");
  const n = await relayFetch(`${site}/wp-admin/admin-ajax.php?action=rest-nonce`, { headers: { cookie } });
  const nonce = n.text.trim(); if (!/^[a-f0-9]{6,20}$/i.test(nonce)) throw new Error("WordPress の書き込み用の合言葉を取れませんでした");
  const ss = { cookie, nonce, at: Date.now() }; sessions.set(site, ss); return ss;
}
async function wpCall(dep, site, path, method = "GET", body, extra = {}) {
  const s = await wpSession(dep, site);
  const isBuf = Buffer.isBuffer(body);
  const r = await relayFetch(`${site}/wp-json${path}`, { method, headers: { cookie: s.cookie, "x-wp-nonce": s.nonce, accept: "application/json", ...(body && !isBuf ? { "content-type": "application/json" } : {}), ...extra }, body: body ? (isBuf ? body : JSON.stringify(body)) : undefined });
  let j = null; try { j = JSON.parse(r.text); } catch {}
  if (r.status >= 400) {
    if (r.status === 401 || r.status === 403) sessions.delete(site);
    // 「無効なパラメータ」のときは、どの欄がなぜ断られたかも添える（WordPress が data.params / data.details に書いてくる）
    let why = ""; try { const p = j && j.data && (j.data.details || j.data.params); if (p) why = "（" + JSON.stringify(p).replace(/https?:\/\/\S+/g, "").slice(0, 400) + "）"; } catch {}
    const e = new Error(`WordPress に断られました：${(j && j.message) || r.status}${why}`); e.status = 502; throw e;
  }
  return j;
}
// ホットスポットの本文は「カスタム HTML」のブロックで包んで送る（2026-12-17 田中さん「エディタにはあらわれた、本番にあらわれない」）。
//   そのまま送ると WordPress が <p> で包み、3D の部品が <p> の中に入って空間に出なくなった（ほかのホットスポットは <p> 無し）
function htmlBlock(c) {
  let t = String(c || "").trim(); if (/<!--\s*wp:html/.test(t)) return t;
  t = t.replace(/^<p>\s*/i, "").replace(/\s*<\/p>\s*$/i, "").replace(/<br\s*\/?>\s*/gi, "\n").trim();
  return `<!-- wp:html -->\n${t}\n<!-- /wp:html -->`;
}
async function wpGet(site, path, auth) {
  const r = await fetch(`${site}/wp-json${path}`, { headers: { accept: "application/json", "user-agent": UA, ...(auth ? { authorization: auth } : {}) }, signal: AbortSignal.timeout(20000) });
  const raw = await r.text(); let j = null; try { j = JSON.parse(raw); } catch {}
  //   断られたときは、どこに断られたかが分かるように、返事の名乗り（server）と頭の部分を添える（2026-12-17：kinbot のサーバーからは 403 になるため調べる）
  if (!r.ok) { const e = new Error((j && j.message) || `WordPress が ${r.status} を返しました（${r.headers.get("server") || "?"}：${raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)}）`); e.status = r.status; throw e; }
  return { j, total: Number(r.headers.get("x-wp-totalpages") || 1) };
}
// 一覧をまとめて読む（100件ずつ）。get は1ページを読む関数（{ j, total? }）。
//   前は登録の中でしか作られない wpGetE を、外から呼んでいて「wpGetE is not defined」で /api/space/data が必ず失敗していた
//   （エディタの画面はブラウザから直接読むので気づかなかった。2026-12-20 コネクタから読むときに分かった）。
//   中継ごしではページ数が分からないので、100件そろわなかったら終わりにする
async function wpAll(site, path, get) {
  const out = [];
  for (let page = 1; page <= 20; page++) {   // 100件ずつ。多くても 2000件まで
    let r; try { r = await get(site, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`); } catch (e) { if (page > 1) break; throw e; }
    const arr = Array.isArray(r.j) ? r.j : []; out.push(...arr);
    if ((r.total && page >= r.total) || arr.length < 100) break;
  }
  return out;
}

// 本文の A-Frame の部品の、位置・向き・大きさを書きかえる（順番で合わせる。中身の文字や画像はさわらない）
export function patchContent(raw, edits) {
  let i = -1;
  return String(raw || "").replace(TAG_RE, (all, tag, attrs) => {
    i++;
    const e = edits.find((x) => x.idx === i); if (!e) return all;
    let a = attrs;
    for (const k of ["position", "rotation", "scale"]) {
      if (e[k] == null) continue;
      const v = String(e[k]).replace(/[^0-9.\- ]/g, "").replace(/\s+/g, " ").trim(); if (!v) continue;
      const re = new RegExp(`\\s${k}="[^"]*"`, "i");
      a = re.test(a) ? a.replace(re, ` ${k}="${v}"`) : `${a.replace(/\s*\/?$/, "")} ${k}="${v}"`;
    }
    return `<${tag}${a}>`;
  });
}

// 場面の名前を差し替える仕掛けのホットスポットの印（エディタの一覧には出さない）
const KB_LABEL_HID = "kb-scene-names";
const escAttr = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// 空間の写真・動画の控え（古いものから捨てる。合計 150MB まで）
const IMG_CACHE = new Map(); let imgCacheBytes = 0;
export function registerSpaceEditor(app, { kinxsList, canKinxs, spaceBackupAdd, spaceBackupList, spaceBackupGet, spaceBackupRecent, spaceGroupList, spaceGroupAdd, spaceGroupDel, spaceMapGet, spaceMapSet, spaceMapImageAdd, spaceMapImageGet, driveAccessToken, ownerEmail }) {
  const dep = { driveAccessToken, ownerEmail };
  // 書きかえてよい人：管理者か、オーナー（田中さん）。田中さんは「管理者」ではなく「オーナー」として入っているため、両方を見る（2026-12-17）
  // Editor は kinbot のアカウントなら全員が使える（見る・直す・保存・元に戻す）（2026-12-17 田中さん「kinbotのアカウント全員、Editorは使えるようにしていいよ」）。
  //   前は管理者・オーナーだけだった。保存の前の形はいつも控えるので、まちがえても「元に戻す」で戻せる
  const canEdit = (req) => !!req.user;
  canKinxs = async (req) => !!req.user;
  const wpGetE = async (site, path) => ({ j: await wpCall(dep, site, path) });
  const cache = new Map();   // 空間の中身を 1分だけ覚える（場面を切りかえるたびに読み直さない）
  // 管理画面の編集ページを開いて、そのフォームの合言葉（隠し欄）と ACF の欄のキーを使い、「更新」を押したのと同じ形で ACF を入れる
  //   （2026-12-17：REST で新しく作ったホットスポットは、REST の acf を受け付けても保存されず空のままだった。管理画面から作ったものは REST でも直せる）
  async function adminAcfSave(site, id, acfByName) {
    const ss = await wpSession(dep, site);
    const r = await relayFetch(`${site}/wp-admin/post.php?post=${id}&action=edit`, { headers: { cookie: ss.cookie } });
    const html = r.text || ""; if (r.status !== 200 || !/_acf_nonce/.test(html)) throw new Error(`管理画面の編集ページを開けませんでした（${r.status}）`);
    const dec = (v) => String(v || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    const keyOf = new Map([...html.matchAll(/class="acf-field[^"]*"[^>]*data-name="([^"]+)"[^>]*data-type="[^"]+"[^>]*data-key="([^"]+)"/g)].map((m) => [m[1], m[2]]));
    const form = new URLSearchParams();
    for (const m of html.matchAll(/<input\b[^>]*>/g)) {
      const tag = m[0]; if (!/type=["']hidden["']/i.test(tag)) continue;
      const name = (tag.match(/\sname=["']([^"']+)["']/) || [])[1]; if (!name || /^acf\[/.test(name) || form.has(name)) continue;
      form.set(name, dec((tag.match(/\svalue=["']([^"']*)["']/) || [])[1]));
    }
    if (!form.get("_wpnonce") || !form.get("_acf_nonce")) throw new Error("管理画面の合言葉が見つかりませんでした");
    form.set("action", "editpost"); form.set("post_ID", String(id)); form.set("_acf_changed", "1");
    let n = 0; for (const [name, v] of Object.entries(acfByName)) { const k = keyOf.get(name); if (k) { form.set(`acf[${k}]`, String(v ?? "")); n++; } }
    if (!n) throw new Error("ACF の欄が見つかりませんでした");
    const p = await relayFetch(`${site}/wp-admin/post.php`, { method: "POST", headers: { cookie: ss.cookie, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
    if (p.status >= 400) throw new Error(`管理画面に断られました（${p.status}）`);
    return true;
  }
  // ACF を入れて、本当に入ったかを読み直して確かめる。まとめて断られたら、ファイルはアドレスで・種類を先に・あとは1つずつ（2026-12-17）
  async function acfPut(site, id, acf, urls = {}) {
    const tries = []; const errs = [];
    const check = async () => { try { const { j } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,acf`); return j && j.acf && j.acf.type ? j.acf : null; } catch { return null; } };
    try { await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { acf }); tries.push("まとめて"); } catch (e) { errs.push(`まとめて：${e.message}`); }
    let got = await check(); if (got) return { ok: true, tries, errs };
    // ファイルの欄を、番号でなくアドレスで
    if (Object.keys(urls).length) { const a2 = { ...acf }; for (const [k, v] of Object.entries(urls)) a2[k] = v; try { await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { acf: a2 }); tries.push("アドレスで"); } catch (e) { errs.push(`アドレスで：${e.message}`); } got = await check(); if (got) return { ok: true, tries, errs }; }
    // 種類と名前だけ先に入れて、残りは1つずつ（断られた欄は飛ばす）
    const base = { type: acf.type, "hotspot-id": acf["hotspot-id"], "put-scene-id": acf["put-scene-id"] };
    try { await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { acf: base }); tries.push("種類だけ"); } catch (e) { errs.push(`種類だけ：${e.message}`); }
    got = await check();
    // REST では受け付けたのに空のまま（新しく作ったものは、この空間の ACF が名前で入れられない）→ 管理画面の「更新」と同じ形で入れる
    if (!got) { try { await adminAcfSave(site, id, { ...acf, ...Object.fromEntries(Object.entries(urls).filter(([k]) => typeof acf[k] !== "number")) }); tries.push("管理画面から"); } catch (e) { errs.push(`管理画面から：${e.message}`); } got = await check(); if (got) return { ok: true, tries, errs }; }
    if (!got) return { ok: false, tries, errs, why: errs.slice(-1)[0] || "WordPress は受け付けましたが、設定が空のままでした" };
    const skipped = [];
    for (const [k, v] of Object.entries(acf)) { if (k in base) continue; try { await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { acf: { ...base, [k]: v } }); } catch (e) { if (urls[k]) { try { await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { acf: { ...base, [k]: urls[k] } }); continue; } catch {} } skipped.push(k); errs.push(`${k}：${e.message}`); } }
    return { ok: true, tries, errs, skipped };
  }


  // 会社の一覧：kinXs の会社のうち、空間の URL（aticoti）が入っているもの
  app.get("/api/space/sites", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const rows = (await kinxsList()).filter((r) => !r.merged_into && !r.archived);
      const seen = new Set(); const items = [];
      for (const r of rows) {
        const i = r.info || {};
        const o = siteOrigin(i.vr_url) || siteOrigin(/aticoti/i.test(i.prod_url || "") ? i.prod_url : "");
        if (!o || seen.has(o)) continue; seen.add(o);
        items.push({ id: r.account_id, name: r.name_override || r.name || o, site: o });
      }
      items.sort((a, b) => a.name.localeCompare(b.name, "ja"));
      res.json({ items, canSave: relayReady() && !!canEdit(req) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 空間の中身：場面と、ホットスポット（公開の窓口から読む）
  app.get("/api/space/data", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間の URL（〇〇.aticoti.com）がありません" });
      const c = cache.get(site);
      if (c && Date.now() - c.at < 60000 && req.query.fresh !== "1") return res.json(c.d);
      const [pages, hots] = await Promise.all([wpAll(site, "/wp/v2/pages?_fields=id,slug,title,acf,menu_order", wpGetE), wpAll(site, "/wp/v2/hotspot?_fields=id,title,content,acf,modified", wpGetE)]);
      const scenes = pages.filter((p) => p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360).map((p) => ({
        id: p.id, slug: p.slug, title: String(p.title?.rendered || p.slug).replace(/<[^>]+>/g, ""), sceneId: p.acf["scene-id"] || p.slug,
        image: typeof p.acf.image360 === "string" ? p.acf.image360 : (p.acf.image360?.url || ""), rotate: Number(p.acf["default-rotate"] || 0), order: p.menu_order || 0,
      }));
      //   非表示にした場面（固定ページを「非公開」にしたもの）も、エディタには出す（戻せるように）（2026-12-21 田中さん「シーン自体非表示にできるような設定を増やしたい」）
      try {
        const priv = await wpCall(dep, site, "/wp/v2/pages?status=private&context=edit&per_page=100&_fields=id,slug,title,acf,menu_order");
        for (const p of (Array.isArray(priv) ? priv : [])) {
          if (!(p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360) || scenes.some((x) => x.id === p.id)) continue;
          scenes.push({ id: p.id, slug: p.slug, title: String(p.title?.raw || p.title?.rendered || p.slug).replace(/<[^>]+>/g, ""), sceneId: p.acf["scene-id"] || p.slug,
            image: typeof p.acf.image360 === "string" ? p.acf.image360 : (p.acf.image360?.url || ""), rotate: Number(p.acf["default-rotate"] || 0), order: p.menu_order || 0, hidden: true });
        }
      } catch {}
      //   場面を開いたときの上下の向き（仕掛けに書いてある分）をエディタにも渡す
      { const lab = hots.find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID); const pm = lab ? sceneAttrOf({ content: { raw: String(lab.content?.rendered || "") } }, "data-kb-pitch", {}) : {}; for (const sc of scenes) sc.pitch = Number(pm[sc.sceneId] || 0) || 0; }
      const hotspots = hots.filter((h) => (h.acf || {})["hotspot-id"] !== KB_LABEL_HID).map((h) => ({ id: h.id, title: String(h.title?.rendered || "").replace(/<[^>]+>/g, ""), html: String(h.content?.rendered || ""), acf: h.acf || {}, modified: h.modified }));
      const d = { site, scenes, hotspots, at: new Date().toISOString() };
      cache.set(site, { at: Date.now(), d });
      res.json(d);
    } catch (e) { res.status(e.status === 404 ? 404 : 500).json({ error: `空間を読めませんでした：${e.message}` }); }
  });

  // 360°の写真・画像を kinbot を通して渡す（aticoti.com の画像だけ）
  // 空間のページにまとめて置いてある画像・3Dモデルの「名前 → アドレス」の表（2026-12-17 田中さん「ボタンとかが白いままだ」）。
  //   ホットスポットの中身は src="#button_icon" のように名前だけで、本物は空間のページの <a-assets> にあるため、エディタで引けるように読む。
  //   ページは海外のサーバーからだと断られるので、国内の中継を通して読む（だめなら直接）。30分は控えを使う
  const ASSET_CACHE = new Map();
  app.get("/api/space/assets", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間のアドレスが正しくありません" });
      let page; try { page = new URL(String(req.query.url || site)); } catch { page = new URL(site); }
      if (page.origin !== site) page = new URL(site);
      const hit = ASSET_CACHE.get(page.href); if (hit && Date.now() - hit.at < 30 * 60000) return res.json({ items: hit.items, cached: true });
      let html = "";
      if (relayReady()) { try { const r = await relayFetch(page.href); if (r.status === 200) html = r.text; } catch {} }
      if (!html) { const r = await fetch(page.href, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) }).catch(() => null); if (r && r.ok) html = await r.text(); }
      if (!html) return res.status(502).json({ error: "空間のページを読めませんでした" });
      const items = {};
      const blocks = html.match(/<a-assets\b[\s\S]*?<\/a-assets>/gi) || [];
      for (const b of blocks) {
        for (const tag of b.match(/<(img|video|audio|a-asset-item)\b[^>]*>/gi) || []) {
          const id = (tag.match(/\sid=["']([^"']+)["']/i) || [])[1]; const src = (tag.match(/\ssrc=["']([^"']+)["']/i) || [])[1];
          if (id && src && id.length < 120) items[id] = new URL(src.replace(/&amp;/g, "&"), page.href).href;
        }
      }
      ASSET_CACHE.set(page.href, { at: Date.now(), items });
      res.json({ items });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get("/api/space/img", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).end();
      let u; try { u = new URL(String(req.query.u || "")); } catch { return res.status(400).end(); }
      if (u.protocol !== "https:" || !/\.aticoti\.com$/i.test(u.hostname)) return res.status(400).end();
      // 一度取った写真はサーバーの手元に残し、2回目からは空間のサーバーまで取りに行かない（日本→海外→日本の往復をはぶいて速くする・2026-12-17）
      // 動画は「頭の少しだけ」を取りに行けるようにする（ブラウザが Range で頼む）。Editor では最初の1コマ（サムネ）だけ要るので、全部は運ばない（2026-12-17）
      if (req.headers.range && /\.(mp4|webm|mov|m4v)$/i.test(u.pathname)) {
        const r = await fetch(u.href, { headers: { range: String(req.headers.range).slice(0, 60) }, signal: AbortSignal.timeout(30000) });
        const ct = r.headers.get("content-type") || "video/mp4";
        if (!(r.status === 206 || r.ok) || !/^video\//i.test(ct)) return res.status(r.ok ? 415 : r.status).end();
        res.status(r.status); res.setHeader("content-type", ct); res.setHeader("accept-ranges", "bytes"); res.setHeader("cache-control", "private, max-age=86400");
        for (const h of ["content-range", "content-length"]) { const v = r.headers.get(h); if (v) res.setHeader(h, v); }
        // 流しながら渡す（ブラウザが最初の1コマを見たら途中で切るので、そこで空間からの取り寄せも止める）
        const src = Readable.fromWeb(r.body); req.on("close", () => src.destroy()); src.on("error", () => res.end());
        return src.pipe(res);
      }
      const hit = IMG_CACHE.get(u.href);
      if (hit) { IMG_CACHE.delete(u.href); IMG_CACHE.set(u.href, hit); res.setHeader("content-type", hit.ct); res.setHeader("cache-control", "private, max-age=86400"); return res.send(hit.buf); }
      const r = await fetch(u.href, { signal: AbortSignal.timeout(30000) });
      // 3D モデル（.glb・.gltf）は、空間のサーバーがどんな種類名で返しても通す（足羽の空間は model/ でも octet-stream でもない名前で返し、ロボットが出なかった・2026-12-17）
      const isModel = /\.(glb|gltf)$/i.test(u.pathname);
      const ct = isModel ? (/\.gltf$/i.test(u.pathname) ? "model/gltf+json" : "model/gltf-binary") : (r.headers.get("content-type") || "");
      if (!r.ok || !(/^(image|video|model)\//i.test(ct))) return res.status(r.ok ? 415 : r.status).end();
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length <= 15 * 1024 * 1024) {
        IMG_CACHE.set(u.href, { ct, buf }); imgCacheBytes += buf.length;
        while (imgCacheBytes > 150 * 1024 * 1024 && IMG_CACHE.size) { const [k, v] = IMG_CACHE.entries().next().value; IMG_CACHE.delete(k); imgCacheBytes -= v.buf.length; }
      }
      // ブラウザにも1日残す（同じ場面を開き直したとき、すぐ出る）
      res.setHeader("content-type", ct); res.setHeader("cache-control", "private, max-age=86400");
      res.send(buf);
    } catch { if (!res.headersSent) res.status(502).end(); }
  });

  // ホットスポットの位置・向き・大きさを保存する（管理者だけ）。書く前の中身を控えてから書く
  app.post("/api/space/hotspot/:id/move", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "空間の書きかえは、kinbot にログインしてからできます" });
      if (!relayReady()) return res.status(400).json({ error: "国内の中継がまだ設定されていません（SPACE_RELAY_URL・SPACE_RELAY_KEY）" });
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10);
      const edits = (Array.isArray(req.body?.edits) ? req.body.edits : []).filter((e) => Number.isInteger(e?.idx)).slice(0, 50);
      if (!site || !id || !edits.length) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf`);
      const raw = cur?.content?.raw; if (typeof raw !== "string") return res.status(500).json({ error: "ホットスポットの中身（本文）を読めませんでした" });
      const bk = await spaceBackupAdd(site, id, cur.title?.raw || "", raw, cur.acf || null, req.user);
      const next = patchContent(raw, edits);
      if (next === raw) return res.json({ ok: true, same: true, backupId: bk?.id || null });
      await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { content: next });
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} のホットスポット ${id} の位置を保存しました by ${req.user}`);
      res.json({ ok: true, backupId: bk?.id || null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 中身（名前・ボタンの文字・移動先・リンク・画像など）を書きかえる（管理者だけ）（2026-12-17 田中さん「エディタを作って」）
  //   画像を替えたときは、本文の中の同じ画像の URL も新しいものに替える（見えている画像は本文の src のため）
  const need = (req, res) => {
    if (!canEdit(req)) { res.status(403).json({ error: "空間の書きかえは、kinbot にログインしてからできます" }); return null; }
    if (!relayReady()) { res.status(400).json({ error: "国内の中継がまだ設定されていません（SPACE_RELAY_URL・SPACE_RELAY_KEY）" }); return null; }
    return true;
  };
  app.post("/api/space/hotspot/:id/fields", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf`);
      const bk = await spaceBackupAdd(site, id, cur?.title?.raw || "", cur?.content?.raw || "", cur?.acf || null, req.user);
      const body = {};
      if (typeof req.body?.title === "string" && req.body.title.trim()) body.title = req.body.title.trim().slice(0, 200);
      const acf = {}; for (const k of ACF_EDIT) if (req.body?.acf && Object.prototype.hasOwnProperty.call(req.body.acf, k)) acf[k] = k === "hotspot-edit" ? cleanModalHtml(String(req.body.acf[k] ?? "").slice(0, 30000)) : String(req.body.acf[k] ?? "").slice(0, 2000);
      // この空間の ACF は type・hotspot-id などが必須（無いと「無効なパラメータ: acf」「hotspot-id は acf の必須プロパティです」で断られる）。
      //   いまの値をそのまま添えて送る（2026-12-17 田中さん「パネルの入れ替え断られた」）
      if (Object.keys(acf).length) { for (const k of ["type", "hotspot-id", "put-scene-id"]) if (acf[k] === undefined && cur?.acf?.[k]) acf[k] = cur.acf[k]; body.acf = acf; }
      const from = String(req.body?.imgFrom || ""), to = String(req.body?.imgTo || "");
      if (from && to && /^https:\/\/[a-z0-9-]+\.aticoti\.com\//i.test(to)) { const raw = String(cur?.content?.raw || ""); if (raw.includes(from)) body.content = raw.split(from).join(escAttr(to)); }
      // ボタンの文字を直したら、本文のボタンの data-text も同じにする。本番は btn-text が空だと data-text を出すので、
      //   こちらも合わせないと、文字を消しても本番に残る（2026-12-18 田中さん「エディタで編集したのに本番に反映されていない」）
      if (acf["btn-text"] !== undefined) {
        const raw0 = body.content !== undefined ? body.content : String(cur?.content?.raw || "");
        const m = raw0.match(/<a-(?:cylinder|circle)\b[^>]*>/i);
        if (m && /\sdata-text="[^"]*"/.test(m[0])) { const tag2 = m[0].replace(/(\sdata-text=")[^"]*(")/, `$1${escAttr(acf["btn-text"])}$2`); if (tag2 !== m[0]) body.content = raw0.replace(m[0], tag2); }
      }
      // 動画・3Dの差し替えは、メディアの番号で来る（2026-12-20 田中さん「動画も差し替えられたり、3Dも差し替えられたり」）。
      //   3Dは、空間がファイル名から「ent-model-名前」の素材を作り、本文はその名前を指しているので、本文の指す先も新しいファイル名に替える
      for (const k of ["video_file", "file-glb"]) if (acf[k] !== undefined && !/^\d+$/.test(String(acf[k]))) return res.status(400).json({ error: "差し替えるファイルは、空間のメディアから選んでください" });
      if (acf["file-glb"]) {
        const m = await wpCall(dep, site, `/wp/v2/media/${acf["file-glb"]}?_fields=id,source_url`);
        if (!m || !/\.(glb|gltf)$/i.test(String(m.source_url || ""))) return res.status(400).json({ error: "3D（glb）のファイルを選んでください" });
        const base = String(m.source_url).split("/").pop().replace(/\.[^.]+$/, "");
        const raw0 = body.content !== undefined ? body.content : String(cur?.content?.raw || "");
        const raw1 = raw0.replace(/(["'])#ent-model-[^"']+\1/g, `$1#ent-model-${escAttr(base)}$1`);
        if (raw1 !== raw0) body.content = raw1;
      }
      if (!Object.keys(body).length) return res.json({ ok: true, same: true, backupId: bk?.id || null });
      // 画像の欄は、アドレスで来る（メディアから選んだもの）。この空間の画像の欄は「番号」なので、同じファイルのメディア番号に引き直す
      if (acf["panel-img"] && /^https?:\/\//.test(acf["panel-img"])) {
        const fname = acf["panel-img"].split("?")[0].split("/").pop();
        try { const ex = await wpCall(dep, site, `/wp/v2/media?search=${encodeURIComponent(decodeURIComponent(fname).replace(/\.[^.]+$/, ""))}&_fields=id,source_url&per_page=30`); const m = (Array.isArray(ex) ? ex : []).find((x) => String(x.source_url || "").split("/").pop() === fname); if (m) acf.__imgId = m.id; } catch {}
      }
      const imgId = acf.__imgId; delete acf.__imgId;
      if (body.acf && imgId) body.acf["panel-img"] = imgId;
      await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", body);
      // REST で入れた ACF が本当に入ったか読み直す。新しく作ったホットスポットは REST の ACF が保存されないので、管理画面の形で入れ直す
      //   （2026-12-17 田中さん「保存ボタン押したのに保存されない」：ドロップで置いたパネルの画像の替えが、保存しても空間に出なかった）
      if (body.acf) {
        const { j: aft } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,acf`);
        const val = (v) => (v && typeof v === "object" ? String(v.id || v.ID || v.url || "") : String(v ?? ""));
        const sq = (t) => String(t ?? "").replace(/\s+/g, "");   // 窓の中身は、WordPress が改行やすき間を整えて返すことがあるので、すき間を除いて比べる
        const miss = Object.entries(body.acf).filter(([k, v]) => k !== "type" && (k === "hotspot-edit" ? sq(val(aft?.acf?.[k])).replace(/<\/?p>/g, "") !== sq(v).replace(/<\/?p>/g, "") : val(aft?.acf?.[k]) !== String(v)) && !(k === "panel-img" && String(aft?.acf?.[k] || "").split("/").pop() === String(req.body.acf["panel-img"] || "").split("/").pop()));
        if (miss.length) await adminAcfSave(site, id, Object.fromEntries([["type", cur?.acf?.type || body.acf.type], ...miss]));
      }
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} のホットスポット ${id} の中身を書きかえました（${Object.keys(body).join("・")}）by ${req.user}`);
      res.json({ ok: true, backupId: bk?.id || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 最初の画面（「ようこそ ○○へ／入室」）の画像を替える（2026-12-24 田中さん「エディターでここの画像を変えられるようにしてほしい」）。
  //   画像の場所はテーマのファイル（VR-Theme/env.js の CONFIG.intro）に書いてあり、editor のアカウントでは直せない。
  //   そこで、場面の名前と同じ仕掛け（kb-scene-names）の data-kb-intro に画像・大きさ・文字を書き、本番のページが開いたときに差し替える。
  //   仕掛けは空間の読み込みの途中で動くので、開いてから2秒ほどは前の画像が見える。
  //   元の画像には「入室」のボタンの絵まで描かれている（画面のどこを押しても入室できる）。替えるとボタンも消えるので、btn で同じ形のボタンを出す
  const introBase = async (site) => {
    const u = `${site}/wp-content/themes/VR-Theme/env.js`; let t = "";
    try { if (relayReady()) { const r = await relayFetch(u); if (r.status === 200) t = r.text; } } catch {}
    if (!t) { const r = await fetch(u, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15000) }).catch(() => null); if (r && r.ok) t = await r.text(); }
    return (t.match(/\bintro["']?\s*:\s*["'`]([^"'`]+)["'`]/) || [])[1] || "";
  };
  const introNow = async (site) => {
    const list = await wpCall(dep, site, `/wp/v2/hotspot?status=publish,draft&per_page=100&context=edit&search=${encodeURIComponent("場面の名前の差し替え")}&_fields=id,status,acf,content`);
    const v = sceneAttrOf((Array.isArray(list) ? list : []).find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID), "data-kb-intro", {});
    return v && v.src ? { src: String(v.src), w: Number(v.w) || 100, lines: Array.isArray(v.t) ? v.t.map(String) : [], btn: !!v.b } : null;
  };
  app.get("/api/space/intro", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      const [base, custom] = await Promise.all([introBase(site), introNow(site)]);
      res.json({ ok: true, base, custom });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post("/api/space/intro", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      const before = await introNow(site); let intro = {};
      if (!req.body?.reset) {
        const src = String(req.body?.src || "").replace(site, "").trim();
        //   その空間のメディアに上がっている画像だけ。仕掛けの中に書くので、引用符や < > の入った場所は断る
        if (!/^\/wp-content\/uploads\/[^\s'"<>\\]+\.(png|jpe?g|webp|gif)$/i.test(src)) return res.status(400).json({ error: "この空間のメディアにある画像（png・jpg・webp・gif）を選んでください" });
        const t = (Array.isArray(req.body?.lines) ? req.body.lines : []).map((x) => String(x || "").replace(/["\\\r\n\t]+/g, " ").trim().slice(0, 40)).filter(Boolean).slice(0, 4);
        intro = { src, w: Math.max(10, Math.min(100, Math.round(Number(req.body?.w) || 100))), t, ...(req.body?.btn ? { b: 1 } : {}) };
      }
      const r = await sceneLabelsSync(site, { publish: true, intro, by: req.user });
      const now = await introNow(site);
      if (!r.ok || (intro.src || "") !== (now?.src || "")) return res.status(502).json({ error: "WordPress に入りませんでした。もう一度押してみてください" });
      console.log(`[space] ${site} の「ようこそ」の画面の画像を ${intro.src || "元の画像"} にしました by ${req.user}`);
      res.json({ ok: true, custom: now, before });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // ===== 間取り図（2026-12-21 田中さん「左下に3Dと間取り図で切り替えられるボタン」）。kinbot だけに持つ（お客様の空間には書かない）
  //   data = { floors: [{ id, name, image }], pins: { 場面ID: { floor, x, y, h } } }（x・y は間取り図の幅・高さに対する 0〜1、h は向きの度）
  const mapClean = (d) => {
    const floors = (Array.isArray(d?.floors) ? d.floors : []).slice(0, 20).map((f, i) => ({ id: String(f?.id || `f${i + 1}`).replace(/[^\w-]/g, "").slice(0, 20) || `f${i + 1}`, name: String(f?.name || `${i + 1}階`).slice(0, 30), image: Number.isInteger(f?.image) ? f.image : (f?.image ? parseInt(f.image, 10) || null : null) }));
    if (!floors.length) floors.push({ id: "f1", name: "1階", image: null });
    const ids = new Set(floors.map((f) => f.id)); const pins = {};
    for (const [k, v] of Object.entries(d?.pins || {}).slice(0, 400)) {
      const x = Number(v?.x), y = Number(v?.y); if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pins[String(k).slice(0, 80)] = { floor: ids.has(String(v?.floor)) ? String(v.floor) : floors[0].id, x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), h: Math.round(Number(v?.h) || 0) % 360, ...(v?.r !== undefined && Number.isFinite(Number(v.r)) ? { r: Math.round(Number(v.r)) % 360 } : {}) };
    }
    return { floors, pins, auto: !!d?.auto, ...(typeof d?.blocks === "boolean" ? { blocks: d.blocks } : {}) };
  };
  app.get("/api/space/map", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "kinbot にログインしてから使えます" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "どの空間かが分かりません" });
      const r = await spaceMapGet(site);
      res.json({ data: mapClean(r?.data || {}), by: r?.by_user || "", at: r?.updated_at || null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post("/api/space/map", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "kinbot にログインしてから使えます" });
      const site = siteOrigin(req.body?.site); if (!site) return res.status(400).json({ error: "どの空間かが分かりません" });
      const data = mapClean(req.body?.data || {});
      await spaceMapSet(site, data, req.user);
      res.json({ ok: true, data });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 間取り図の画像：画面で長い辺 2400px までの JPEG・PNG にしてから送ってくる（8MB まで）
  app.post("/api/space/map-image", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "kinbot にログインしてから使えます" });
      const site = siteOrigin(req.body?.site); if (!site) return res.status(400).json({ error: "どの空間かが分かりません" });
      const m = String(req.body?.dataUrl || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return res.status(400).json({ error: "画像（JPEG・PNG）を選んでください" });
      const buf = Buffer.from(m[2], "base64"); if (buf.length > 8 * 1024 * 1024) return res.status(400).json({ error: "画像が大きすぎます（8MB まで）" });
      const id = await spaceMapImageAdd(site, m[1], buf, req.user);
      res.json({ ok: true, id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get("/api/space/map-image/:id", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).end();
      const r = await spaceMapImageGet(parseInt(req.params.id, 10)); if (!r) return res.status(404).end();
      res.setHeader("content-type", r.mime); res.setHeader("cache-control", "private, max-age=31536000, immutable"); res.send(r.data);
    } catch (e) { res.status(500).end(); }
  });
  // 場面の最初に向く方向（固定ページの ACF「default-rotate」）を書きかえる（2026-12-21 田中さん「そのシーンの最初の画角も編集できるようにしたい」）
  //   場面の ACF は scene-id・is-scene・image360 なども要るので、いまの値を添えて送る。REST で入らない空間は、管理画面の形で入れ直す
  app.post("/api/space/scene/:id/rotate", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どの場面かが分かりません" });
      const v = Number(req.body?.rotate); if (!Number.isFinite(v) || v < -360 || v > 360) return res.status(400).json({ error: "向きは -180〜180 の数で入れてください" });
      const rot = String(Math.round(v));
      const { j: cur } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,acf`);
      if (!cur || !cur.acf || !(cur.acf["is-scene"] || cur.acf["scene-id"])) return res.status(404).json({ error: "場面のページが見つかりません" });
      const val = (x) => (x && typeof x === "object" ? String(x.id || x.ID || "") : String(x ?? ""));
      const acf = { "default-rotate": rot };
      for (const k of ["scene-id", "is-scene", "image360"]) if (cur.acf[k] !== undefined && cur.acf[k] !== null && cur.acf[k] !== "") acf[k] = typeof cur.acf[k] === "object" ? val(cur.acf[k]) : cur.acf[k];
      try { await wpCall(dep, site, `/wp/v2/pages/${id}`, "POST", { acf }); } catch (e) { console.log(`[space] 場面の向き REST：${e.message}`); }
      const { j: aft } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,acf`);
      if (String(aft?.acf?.["default-rotate"] ?? "") !== rot) await adminAcfSave(site, id, { "default-rotate": rot });
      const { j: aft2 } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,acf`);
      if (String(aft2?.acf?.["default-rotate"] ?? "") !== rot) return res.status(502).json({ error: "WordPress に入りませんでした（場面のページの設定を書きかえられませんでした）" });
      cache.delete(site);
      console.log(`[space] ${site} の場面 ${id} の最初の向きを ${rot}° にしました（前は ${cur.acf["default-rotate"]}）by ${req.user}`);
      res.json({ ok: true, rotate: Number(rot), before: Number(cur.acf["default-rotate"] || 0) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 場面の名前（固定ページのタイトル）を書きかえる（2026-12-21 田中さん「エディターでシーンの名称変更はできるか？」→「いいよ」）
  //   変えるのはタイトルだけ。場面の ID（scene-id）とページの URL（slug）は変えないので、移動ボタンのつながりは切れない
  app.post("/api/space/scene/:id/title", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どの場面かが分かりません" });
      const title = String(req.body?.title || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 100);
      if (!title) return res.status(400).json({ error: "場面の名前を入れてください" });
      const { j: cur } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,title,acf`);
      if (!cur || !cur.acf || !(cur.acf["is-scene"] || cur.acf["scene-id"])) return res.status(404).json({ error: "場面のページが見つかりません" });
      const before = String(cur.title?.raw || "");
      if (before !== title) await wpCall(dep, site, `/wp/v2/pages/${id}`, "POST", { title });
      const { j: aft } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,title`);
      if (String(aft?.title?.raw || "") !== title) return res.status(502).json({ error: "WordPress に入りませんでした（場面のページの名前を書きかえられませんでした）" });
      cache.delete(site);
      //   左上の名前の差し替え（仕掛け）が置いてある空間は、仕掛けの中の名前もそろえる（2026-12-21 田中さん「公開していけた」）
      //   仕掛けがまだ無い空間（あとから増えた会社）は、名前を変えたときに公開で置く（2026-12-21 田中さん「他の会社も同じだから設置してほしい」）
      let labels = null; try { labels = await sceneLabelsSync(site, { createPublish: true, by: req.user }); } catch (e) { labels = { error: e.message }; }
      console.log(`[space] ${site} の場面 ${id} の名前を「${before}」→「${title}」にしました by ${req.user}`);
      res.json({ ok: true, title, before, labels });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 画像の枠 ⇔ 動画の枠に変える（2026-12-20 田中さん「画像の枠を動画に変えたりもできるようにしたい。その逆も可能にしたい」）。
  //   同じ場所・同じ向きのまま、種類（type）と中身のファイル（panel-img / video_file）と本文の部品を入れかえる。
  //   部品の形は「足す」で作るものと同じ（画像＝板に #ID_src を貼る／動画＝空の部品に倍率。空間が video_file から動画を出す）。
  //   大きさは画面側で、いま見えている横幅に合うように計算して送ってくる（画像は幅・高さ、動画は倍率）。入れる前の形は控えに残す
  app.post("/api/space/hotspot/:id/convert", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const to = req.body?.to === "video" ? "video" : req.body?.to === "image" ? "image" : ""; if (!to) return res.status(400).json({ error: "画像か動画のどちらに変えるかが分かりません" });
      const mediaId = parseInt(req.body?.mediaId, 10); if (!mediaId) return res.status(400).json({ error: "入れる画像・動画を選んでください" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf,status`);
      if (!cur || !cur.id) return res.status(404).json({ error: "ホットスポットが見つかりません" });
      const type = cur.acf?.type || "";
      if ((to === "video" && type !== "panel") || (to === "image" && type !== "video")) return res.status(400).json({ error: "画像と動画のあいだでだけ変えられます" });
      const m = await wpCall(dep, site, `/wp/v2/media/${mediaId}?_fields=id,source_url,mime_type,media_type`);
      const su = String(m?.source_url || "");
      if (to === "video" && !(/^video\//i.test(String(m?.mime_type || "")) || /\.(mp4|webm|mov|m4v)$/i.test(su))) return res.status(400).json({ error: "動画のファイルを選んでください" });
      if (to === "image" && m?.media_type !== "image") return res.status(400).json({ error: "画像のファイルを選んでください" });
      const hid = String(cur.acf?.["hotspot-id"] || ""); if (!/^[\w-]+$/.test(hid)) return res.status(400).json({ error: "このホットスポットの ID が読めないため、変えられません" });
      const raw = String(cur.content?.raw || "");
      const tag = (raw.match(/<a-[a-z-]+\b[^>]*>/i) || [""])[0];
      const attr = (k, d) => { const v = (tag.match(new RegExp(`\\s${k}="([^"]*)"`, "i")) || [])[1]; return v && /^[-\d.\s]+$/.test(v) ? v.trim() : d; };
      const pos = attr("position", "0 0 -3"), rot = attr("rotation", "0 0 0");
      const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Number(n.toFixed(3)))) : d; };
      let content;
      if (to === "video") { const sc = num(req.body?.scale, 0.05, 60, 3); content = `<a-entity id="${hid}" position="${pos}" rotation="${rot}" scale="${sc} ${sc} ${sc}" data-mute="on"></a-entity>`; }
      else { const W = num(req.body?.w, 0.05, 40, 1.6), H = num(req.body?.h, 0.05, 40, 0.9); content = `<a-plane id="${hid}" position="${pos}" rotation="${rot}" src="#${hid}_src" material="transparent: true" geometry="width: ${W}; height: ${H}" class="" scale="1 1 1" visible=""></a-plane>`; }
      const bk = await spaceBackupAdd(site, id, cur?.title?.raw || "", raw, cur?.acf || null, req.user);
      const acf = { type: to === "video" ? "video" : "panel", "hotspot-id": hid, "put-scene-id": cur.acf?.["put-scene-id"] || "", "panel-img": to === "image" ? String(mediaId) : "", video_file: to === "video" ? String(mediaId) : "" };
      const t0 = String(cur.title?.raw || ""); const nm = to === "video" ? "動画" : "画像";
      const title = /^\[(画像|動画)\]/.test(t0) ? t0.replace(/^\[(画像|動画)\]/, `[${nm}]`) : t0;
      await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { title, content, acf });
      // 入ったか読み直す（REST の ACF が入らない空間があるので、そのときは管理画面の形で入れ直す。「中身を書きかえる」と同じ）
      const { j: aft } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,acf`);
      const val = (v) => (v && typeof v === "object" ? String(v.id || v.ID || "") : String(v ?? ""));
      const miss = Object.entries(acf).filter(([k, v]) => k !== "hotspot-id" && k !== "put-scene-id" && val(aft?.acf?.[k]) !== String(v));
      if (miss.length) await adminAcfSave(site, id, Object.fromEntries([["type", acf.type], ...miss]));
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} のホットスポット ${id} を${nm}の枠に変えました by ${req.user}`);
      res.json({ ok: true, backupId: bk?.id || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 複製して足す：同じ種類の形をそのまま写し、名前と ID を新しくする。置く場面は選べる（新しいホットスポットを、似たものから作る）
  app.post("/api/space/hotspot/:id/duplicate", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf,status`);
      const acf0 = cur?.acf || {}; const oldHid = String(acf0["hotspot-id"] || "");
      const stamp = Date.now().toString(36).slice(-5); const newHid = `${(oldHid || "hotspot").slice(0, 60)}-${stamp}`;
      let content = String(cur?.content?.raw || "");
      // 本文の中の id="…"（部品の名前）も新しくする（同じ id が2つあると、押したときの動きがおかしくなるため）
      content = content.replace(/\sid="([^"]*)"/g, (m, v) => ` id="${v}-${stamp}"`);
      const acf = {}; for (const [k, v] of Object.entries(acf0)) if (typeof v === "string" || typeof v === "number") acf[k] = v;
      acf["hotspot-id"] = newHid;
      const scene = String(req.body?.scene || "").trim(); if (scene) acf["put-scene-id"] = scene;
      // 作ってから ACF を入れる（作るときに一緒に送ると ACF が空になるため・2026-12-17）
      const j = await wpCall(dep, site, `/wp/v2/hotspot`, "POST", { title: `${cur?.title?.raw || "ホットスポット"}（複製）`, status: cur?.status === "draft" ? "draft" : "publish", content });
      await spaceBackupAdd(site, j.id, "（作った）", "", null, req.user);
      await wpCall(dep, site, `/wp/v2/hotspot/${j.id}`, "POST", { acf });
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} にホットスポット ${j.id} を複製で足しました（元 ${id}）by ${req.user}`);
      res.json({ ok: true, id: j.id });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // ほかの空間のホットスポットを、この空間に写して足す（2026-12-17 田中さん「ネオキャリアのロボットをエディタに設置したい」）
  //   画面（Editor）が元のホットスポットを読み、置く場所を決めた本文と ACF を送ってくる。ファイル（3Dモデル・画像・動画）は
  //   元の空間から取り寄せて、この空間の WordPress のメディアに入れ直し、そのファイルを指すようにしてから、新しいホットスポットを作る
  const MIME = { glb: "model/gltf-binary", gltf: "model/gltf+json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime" };
  app.post("/api/space/hotspot/import", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const scene = String(req.body?.scene || "").trim().slice(0, 120);
      if (!site || !scene) return res.status(400).json({ error: "どの空間の、どの場面に足すかが分かりません" });
      const content0 = String(req.body?.content || "").slice(0, 20000); if (!content0.trim()) return res.status(400).json({ error: "足すホットスポットの中身がありません" });
      const acf = {}; for (const [k, v] of Object.entries(req.body?.acf || {})) if (/^[\w-]{1,40}$/.test(k) && (typeof v === "string" || typeof v === "number")) acf[k] = typeof v === "string" ? v.slice(0, 2000) : v;
      acf["put-scene-id"] = scene;
      const urls = {};
      for (const f of (Array.isArray(req.body?.files) ? req.body.files : []).slice(0, 4)) {
        const field = String(f?.field || ""); let u; try { u = new URL(String(f?.url || "")); } catch { continue; }
        if (!/^[\w-]{1,40}$/.test(field) || u.protocol !== "https:" || !/\.aticoti\.com$/i.test(u.hostname)) continue;
        const ext = (u.pathname.split(".").pop() || "").toLowerCase(); const mime = MIME[ext]; if (!mime) return res.status(400).json({ error: `この種類のファイルは写せません（.${ext}）` });
        const r = await fetch(u.href, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return res.status(502).json({ error: `元のファイルを読めませんでした（${r.status}）` });
        const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 22 * 1024 * 1024) return res.status(400).json({ error: "ファイルが大きすぎて写せません（22MB まで）" });
        const name = decodeURIComponent(u.pathname.split("/").pop() || `file.${ext}`).replace(/[^\w.\-]+/g, "_").slice(-80);
        let m;
        // 同じ名前のファイルがもうこの空間にあれば、それを使う（同じロボットを何度も足してもファイルが増えないように）
        try { const ex = await wpCall(dep, site, `/wp/v2/media?search=${encodeURIComponent(name.replace(/\.[^.]+$/, ""))}&_fields=id,source_url&per_page=20`); m = (Array.isArray(ex) ? ex : []).find((x) => String(x.source_url || "").split("/").pop() === name); } catch {}
        if (!m) try { m = await wpCall(dep, site, "/wp/v2/media", "POST", buf, { "content-type": mime, "content-disposition": `attachment; filename="${name}"` }); }
        catch (e) { return res.status(502).json({ error: `この空間の WordPress がファイルを受け付けませんでした（${name}）：${e.message}` }); }
        acf[field] = m.id; urls[field] = m.source_url || "";
      }
      // 本文が元の空間の「場面の素材（#名前）」を使っているときは、その素材もこの空間に写して、本文はアドレスで指す
      //   （2026-12-17 田中さん「ロボットを置きたいけど、エディタの画面から現れない」：#ent-model-walk-robot はこちらの空間に無いので、出てこなかった）
      let content2 = content0;
      for (const a of (Array.isArray(req.body?.assets) ? req.body.assets : []).slice(0, 4)) {
        const aid = String(a?.id || ""); let u; try { u = new URL(String(a?.url || "")); } catch { continue; }
        if (!/^[\w-]{1,80}$/.test(aid) || u.protocol !== "https:" || !/\.aticoti\.com$/i.test(u.hostname) || !content2.includes(`#${aid}`)) continue;
        const ext = (u.pathname.split(".").pop() || "").toLowerCase(); const mime = MIME[ext]; if (!mime) continue;
        const name = decodeURIComponent(u.pathname.split("/").pop() || `file.${ext}`).replace(/[^\w.\-]+/g, "_").slice(-80);
        let m; try { const ex = await wpCall(dep, site, `/wp/v2/media?search=${encodeURIComponent(name.replace(/\.[^.]+$/, ""))}&_fields=id,source_url&per_page=20`); m = (Array.isArray(ex) ? ex : []).find((x) => String(x.source_url || "").split("/").pop() === name); } catch {}
        if (!m) { const r = await fetch(u.href, { signal: AbortSignal.timeout(60000) }); if (!r.ok) continue; const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 22 * 1024 * 1024) continue;
          m = await wpCall(dep, site, "/wp/v2/media", "POST", buf, { "content-type": mime, "content-disposition": `attachment; filename="${name}"` }); }
        if (m && m.source_url) {
          // 3D（ent-model-名前）は、この空間でも同じ形（#ent-model-新しいファイル名）で指し、3D の欄（file-glb）にそのファイルを入れる。
          //   空間はこの欄のファイルから「ent-model-名前」の素材を作るので、元の空間と同じ動き・見た目のまま出る（2026-12-17 田中さん「3D は他の空間で入れたものはそのままコピーできるように」）
          if (/^ent-model-/.test(aid) && /\.(glb|gltf)$/i.test(m.source_url)) { const base = String(m.source_url).split("/").pop().replace(/\.[^.]+$/, ""); content2 = content2.split(`"#${aid}"`).join(`"#ent-model-${base}"`); acf["file-glb"] = m.id; }
          else content2 = content2.split(`"#${aid}"`).join(`"url(${m.source_url})"`);
        }
      }
      const content = content2;
      const stamp = Date.now().toString(36).slice(-5);
      acf["hotspot-id"] = `${String(acf["hotspot-id"] || "hotspot").replace(/[^\w-]+/g, "-").slice(0, 60)}-${stamp}`;
      if (!acf.type) return res.status(400).json({ error: "ホットスポットの種類（type）が分かりません" });
      // 空の欄も「空」として入れる（入れずに空のままだと、空間が 3D を押せるものとして扱い、とても重くなった・2026-12-17）
      for (const [k, v] of Object.entries({ "btn-text": "", "move-secne-id": "", "move-rotate": "0", click_link: "", "hotspot-edit": "", "panel-img": "", video_file: "", "file-glb": "", iframe_url: "" })) if (acf[k] === undefined) acf[k] = v;
      // 作るときに ACF を一緒に送ると、この空間では ACF が入らず空になった（2026-12-17 試したとき）。なので、先に本体を作ってから ACF を入れる
      const j = await wpCall(dep, site, "/wp/v2/hotspot", "POST", { title: String(req.body?.title || "ホットスポット").slice(0, 200), status: "publish", content: htmlBlock(content.replace(/\sid="([^"]*)"/g, (mm, v) => (v ? ` id="${v}-${stamp}"` : mm))) });
      const bk = await spaceBackupAdd(site, j.id, "（作った）", "", null, req.user);
      const put = await acfPut(site, j.id, acf, urls);
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      if (!put.ok) return res.status(502).json({ error: `ホットスポットは作りましたが、設定（ACF）が入りませんでした：${put.why}（右上の ← で消せます）`, id: j.id, backupId: bk?.id || null, detail: put });
      console.log(`[space] ${site} にほかの空間からホットスポット ${j.id} を写して足しました by ${req.user}`);
      res.json({ ok: true, id: j.id, backupId: bk?.id || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 調べもの：管理画面の編集ページの作り（フォームの種類・ACF の欄の名前とキー）を見る。中身（値）は返さない
  app.get("/api/space/admin-form", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.query.site); const id = parseInt(req.query.id, 10); if (!site || !id) return res.status(400).json({ error: "空間とホットスポットを指定してください" });
      const ss = await wpSession(dep, site); const r = await relayFetch(`${site}/wp-admin/post.php?post=${id}&action=edit`, { headers: { cookie: ss.cookie } });
      const html = r.text || "";
      const fields = [...html.matchAll(/class="acf-field[^"]*"[^>]*data-name="([^"]+)"[^>]*data-type="([^"]+)"[^>]*data-key="([^"]+)"/g)].map((m) => ({ name: m[1], type: m[2], key: m[3] }));
      const fields2 = fields.length ? [] : [...html.matchAll(/data-key="(field_[^"]+)"[^>]*data-name="([^"]+)"/g)].map((m) => ({ key: m[1], name: m[2] }));
      const hidden = [...html.matchAll(/<input[^>]*type=["']hidden["'][^>]*name=["']([^"']+)["']/g)].map((m) => m[1]);
      res.json({ status: r.status, len: html.length, block: /block-editor|wp-block-editor|metabox-base-form/.test(html), classicForm: /<form[^>]+name=["']post["']/.test(html), fields: fields.length ? fields : fields2, hidden: [...new Set(hidden)].slice(0, 60), title: (html.match(/<title>([^<]*)/) || [])[1] || "" });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 設定（ACF）が空のホットスポットに、種類・名前・場面・ファイルを入れ直す（足したのに出てこなかったものを直す）
  app.post("/api/space/hotspot/:id/acf-fix", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const acf = {}; for (const [k, v] of Object.entries(req.body?.acf || {})) if (/^[\w-]{1,40}$/.test(k) && (typeof v === "string" || typeof v === "number")) acf[k] = typeof v === "string" ? v.slice(0, 2000) : v;
      if (!acf.type) return res.status(400).json({ error: "種類（type）を入れてください" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf`);
      const bk = await spaceBackupAdd(site, id, cur?.title?.raw || "", cur?.content?.raw || "", cur?.acf || null, req.user);
      const body = {}; if (typeof req.body?.content === "string" && req.body.content.trim()) body.content = htmlBlock(req.body.content.slice(0, 20000));
      if (Object.keys(body).length) await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", body);
      // admin: true のときは、管理画面の「更新」と同じ形で入れる（REST では空の欄（""）が入らず、空のままの欄があると空間の作りが変わることがあるため）
      let put;
      if (req.body?.admin === true) { try { await adminAcfSave(site, id, acf); put = { ok: true, tries: ["管理画面から"], errs: [] }; } catch (e) { put = { ok: false, tries: ["管理画面から"], errs: [e.message], why: e.message }; } }
      else put = await acfPut(site, id, acf, req.body?.urls || {});
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      res.status(put.ok ? 200 : 502).json({ ...put, backupId: bk?.id || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // メディアの画像・動画を、空間に新しく置く（2026-12-17 田中さん「メディアからつかんで、空間にドロップできるようにしたい」）
  //   画像は「パネル」、動画は「動画」のホットスポットとして作る。本文はほかのホットスポットと同じ形（id＝ホットスポットID、画像は #ID_src）
  //   ACF は空の欄まで全部入れる（空のままの欄があると、空間の作りが部品の扱いを変えることがあったため）。新しく作ったものは REST では ACF が入らないので、管理画面の形で入れる
  app.post("/api/space/hotspot/new", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const scene = String(req.body?.scene || "").trim().slice(0, 120);
      // 種類：image（パネル）・video（動画）・glb（3D）・modal（押すと窓が開くボタン）・move（ほかの場面へ移るボタン）
      //   （2026-12-17 田中さん「＋ボタンで、パネル・モーダル・動画・3D・移動を選んで、メディアも選んで追加できるように」）
      const kind = ["image", "video", "glb", "modal", "move"].includes(req.body?.kind) ? req.body.kind : "";
      const mediaId = parseInt(req.body?.mediaId, 10) || 0;
      if (!site || !scene || !kind) return res.status(400).json({ error: "空間・場面・種類が分かりません" });
      if ((kind === "image" || kind === "video" || kind === "glb") && !mediaId) return res.status(400).json({ error: "置く画像・動画・3Dのファイルを選んでください" });
      const num = (v, d) => { const a = String(v || "").trim().split(/\s+/).map(Number); return a.length === 3 && a.every(Number.isFinite) ? a.map((x) => Number(x.toFixed(5))).join(" ") : d; };
      const pos = num(req.body?.position, "0 0 -3"), rot = num(req.body?.rotation, "0 0 0");
      const yaw = Number(String(rot).split(" ")[1]) || 0;
      const stamp = Date.now().toString(36).slice(-5);
      const slug = scene.replace(/[^\w-]+/g, "-").slice(0, 40);
      const pre = { image: "img", video: "movie", glb: "d3", modal: "modal", move: "move" }[kind];
      const hid = `${pre}-add-${slug}-${stamp}`;
      const escA = (t) => String(t || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const btnText = String(req.body?.btnText || "").replace(/\r/g, "").slice(0, 60);
      const acf = { type: { image: "panel", video: "video", glb: "glb", modal: "modal", move: "move" }[kind], "hotspot-id": hid, "put-scene-id": scene, "btn-text": "", "move-secne-id": "", "move-rotate": "0", click_link: "", "hotspot-edit": "", "panel-img": "", video_file: "", "file-glb": "", iframe_url: "" };
      let content;
      if (kind === "image") {
        const w0 = Number(req.body?.w) || 16, h0 = Number(req.body?.h) || 9; const W = 1.6, H = Math.max(0.3, Math.min(3, Number((W * h0 / w0).toFixed(3))));
        content = `<a-plane id="${hid}" position="${pos}" rotation="${rot}" src="#${hid}_src" material="transparent: true" geometry="width: ${W}; height: ${H}" class="" scale="1 1 1" visible=""></a-plane>`;
        acf["panel-img"] = mediaId;
      } else if (kind === "video") {
        content = `<a-entity id="${hid}" position="${pos}" rotation="${rot}" scale="3 3 3" data-mute="on"></a-entity>`; acf.video_file = mediaId;
      } else if (kind === "glb") {
        // 3D：空間はファイル名から「ent-model-名前」の素材を作るので、それを指す（ネオキャリアの空間のロボットと同じ形）
        const { j: m } = await wpGetE(site, `/wp/v2/media/${mediaId}?_fields=id,source_url`);
        const base = String(m?.source_url || "").split("/").pop().replace(/\.[^.]+$/, "");
        if (!/\.(glb|gltf)$/i.test(String(m?.source_url || ""))) return res.status(400).json({ error: "3D には .glb のファイルを選んでください" });
        content = `<a-entity id="${hid}" position="${pos}" rotation="0 ${yaw} 0" scale="0.3 0.3 0.3" visible=""><a-gltf-model src="#ent-model-${escA(base)}" gltf-model="" animation-mixer=""></a-gltf-model></a-entity>`;   // 動きの入った 3D はそのまま動く（2026-12-17 田中さん「ロボットがうごかない」）
        acf["file-glb"] = mediaId;
      } else if (kind === "modal") {
        // 押すと窓が開く丸いボタン（ほかのモーダルと同じ形）。窓の中身は文・画像・動画・YouTube
        content = `<a-cylinder id="" position="${pos}" rotation="-90 ${yaw} 0" radius="0.08" height="0.01" src="#button_icon" data-text="" class="raycastable js_modal_open_btn clickable" material="" geometry="" animation="property: scale; to: 1.1 1.1 1.1; loop: true; dir: alternate"></a-cylinder>`;
        acf["btn-text"] = btnText;
        const parts = [];
        const body = String(req.body?.modalText || "").replace(/\r/g, "").slice(0, 4000).trim();
        if (body) parts.push(body.split(/\n{2,}/).map((p) => `<p>${escA(p).replace(/\n/g, "<br>")}</p>`).join("\n"));
        const mu = String(req.body?.mediaUrl || "");
        if (mediaId && /^https:\/\/[a-z0-9-]+\.aticoti\.com\//i.test(mu)) parts.push(/\.(mp4|webm|mov|m4v)$/i.test(mu) ? `<video src="${escA(mu)}" controls playsinline style="width:100%"></video>` : `<p><img src="${escA(mu)}" alt="" style="max-width:100%;height:auto" /></p>`);
        const yt = String(req.body?.youtube || "").match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,20})/);
        if (yt) parts.push(`<p><iframe width="500" height="281" src="https://www.youtube.com/embed/${yt[1]}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></p>`);
        acf["hotspot-edit"] = parts.join("\n") || "\n";
      } else {
        // ほかの場面へ移る丸（床に置く）。ボタンの文字・行き先・着いたときの向き
        const to = String(req.body?.moveTo || "").trim().slice(0, 120); if (!to) return res.status(400).json({ error: "移る先の場面を選んでください" });
        content = `<a-circle id="" radius="0.25" position="${pos}" class="clickable raycastable" rotation="-90 ${yaw} 0" src="#moving" material="transparent: true" geometry="" data-text="" data-go="" data-rotate="0" animation="property: scale; to: 1.2 1.2 1.2; loop: true; dir: alternate" visible=""></a-circle>`;
        acf["btn-text"] = btnText; acf["move-secne-id"] = to; acf["move-rotate"] = String(Number(req.body?.moveRotate) || 0);
      }
      const name = String(req.body?.name || "").replace(/[\r\n<>]/g, "").slice(0, 60) || btnText.replace(/\n/g, "") || { image: "画像", video: "動画", glb: "3D", modal: "モーダル", move: "移動" }[kind];
      const sceneTitle = String(req.body?.sceneTitle || scene).replace(/[\r\n<>]/g, "").slice(0, 60);
      const title = `[${{ image: "画像", video: "動画", glb: "3D", modal: "モーダル", move: "移動" }[kind]}]${name}_${sceneTitle}`;
      const j = await wpCall(dep, site, "/wp/v2/hotspot", "POST", { title, status: "publish", content: htmlBlock(content) });
      const bk = await spaceBackupAdd(site, j.id, "（作った）", "", null, req.user);
      let ok = false, why = "";
      try { await adminAcfSave(site, j.id, acf); const { j: c } = await wpGetE(site, `/wp/v2/hotspot/${j.id}?context=edit&_fields=id,acf`); ok = !!(c && c.acf && c.acf.type); if (!ok) why = "設定が空のままでした"; } catch (e) { why = e.message; }
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      if (!ok) return res.status(502).json({ error: `置きましたが、設定（ACF）が入りませんでした：${why}（右上の ← で消せます）`, id: j.id, backupId: bk?.id || null });
      for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} の ${scene} に ${kind} のホットスポットを足しました（${j.id}）by ${req.user}`);
      res.json({ ok: true, id: j.id, backupId: bk?.id || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 空間の左上に出る場面の名前を、ページのタイトル（エディタで付けた名前）に差し替える仕掛け（2026-12-21 田中さん「なんとかできないのか？」→「一旦つくってみて 下書きで」）。
  //   左上の名前はテーマの env.js（CONFIG.scene）から出ていて、editor のアカウントでは直せない。
  //   そこで、見えない画像パネルのホットスポットを1つ置き、ページが開いたときに CONFIG.scene の名前と左上の表示を差し替える。
  //   テーマはホットスポットの本文を「プログラムを動かさない形」で読むので、画像の読み込み失敗（onerror）で動かす。
  //   テーマのホットスポットの読み込みは全部の場面に対して行われるので、1つ置けばどの場面のページでも効く。
  //   publish が true のときだけ公開する（ふだんは下書き＝お客様の空間には出ない）
  //   名前を変えたとき（場面の名前の入口）にも呼んで、仕掛けの中の名前をいまのタイトルにそろえる（onlyIfExists＝仕掛けがある空間だけ）
  //   hide：サイトマップの一覧に出さない場面（scene-id の配列）。渡さなければ、いま仕掛けに入っている分をそのまま残す（2026-12-21 田中さん「サイトマップのシーンの非表示もできるようにしたい」）
  async function sceneLabelsSync(site, { publish, onlyIfExists = false, createPublish = false, by = "", hide, hiddenMap, pitchMap, intro } = {}) {
    const pages = await wpAll(site, "/wp/v2/pages?context=edit&_fields=id,slug,title,acf", wpGetE);
    const scenes = pages.filter((p) => p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360);
    if (!scenes.length) { const e = new Error("場面のページが見つかりません"); e.status = 404; throw e; }
    //   ホットスポットが100を超える空間もあるので、仕掛けの名前で絞って探す（見つからずに2つ作らないため）
    const list = await wpCall(dep, site, `/wp/v2/hotspot?status=publish,draft&per_page=100&context=edit&search=${encodeURIComponent("場面の名前の差し替え")}&_fields=id,status,acf,content`);
    const cur = (Array.isArray(list) ? list : []).find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID);
    if (!cur && onlyIfExists) return { skipped: true };
    const names = {}; for (const p of scenes) { const t = String(p.title?.raw || "").trim(); if (t) names[p.acf["scene-id"] || p.slug] = t.slice(0, 100); }
    const enc = (v) => JSON.stringify(v).replace(/[&<>']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;" })[c]);
    const json = enc(names);
    const hideNow = Array.isArray(hide) ? hide : sceneHideOf(cur);
    const hideJson = enc([...new Set(hideNow.map(String))].slice(0, 300));
    //   場面ごと非表示にしたときに隠した移動ボタン（戻すときに使う控え。本番の動きには使わない）
    const hmNow = hiddenMap && typeof hiddenMap === "object" ? hiddenMap : sceneAttrOf(cur, "data-kb-hidden", {});
    const hmJson = enc(hmNow);
    //   場面を開いたときの上下の向き（度。＋が見上げる）（2026-12-21 田中さん「上下の向き（見上げる・見下ろす）も決められるようにしたい」）。
    //   空間は「入室」を押すまでカメラができないので、a-scene の loaded を待ってから傾ける
    const pmNow = pitchMap && typeof pitchMap === "object" ? pitchMap : sceneAttrOf(cur, "data-kb-pitch", {});
    const pmJson = enc(pmNow);
    //   「ようこそ」の画面の画像（src・幅 %・下に出す文字）。渡さなければ、いま入っているものをそのまま残す（2026-12-24）
    const ivJson = enc(intro && typeof intro === "object" ? intro : sceneAttrOf(cur, "data-kb-intro", {}));
    //   左上の名前（#js_pos-label）と、サイトマップの一覧（#scene-map-list の data-link）の両方を差し替える（2026-12-21 田中さん「ここもかえられるようにしたい」）。
    //   一覧はテーマが先に作ることがあるので、すぐと、少し後にもう一度そろえる
    const js = "this.onerror=null;try{var m=JSON.parse(this.getAttribute('data-kb-names'));var h=[];try{h=JSON.parse(this.getAttribute('data-kb-hide')||'[]')}catch(e){}(CONFIG.scene||[]).forEach(function(d){if(m[d.slug])d.label=m[d.slug]});var f=function(){try{var l=document.getElementById('js_pos-label');if(l&&m[slugText])l.innerText=m[slugText];document.querySelectorAll('#scene-map-list [data-link]').forEach(function(e){var k=e.getAttribute('data-link'),t=m[k];if(t&&e.textContent!==t)e.textContent=t;if(h.indexOf(k)!==-1)e.style.display='none'})}catch(e){}};f();setTimeout(f,800);setTimeout(f,3000);var pm={};try{pm=JSON.parse(this.getAttribute('data-kb-pitch')||'{}')}catch(e){}var sp=function(d){try{var c=document.querySelector('[look-controls]');var lc=c&&c.components['look-controls'];if(lc&&lc.pitchObject)lc.pitchObject.rotation.x=d*Math.PI/180}catch(e){}};var ap=function(id){var d=pm[id];if(d==null)return;var sc=document.querySelector('a-scene');var go=function(){setTimeout(function(){sp(d)},900)};if(!sc||sc.hasLoaded)go();else sc.addEventListener('loaded',go,{once:true})};ap(slugText);var sk=document.querySelector('a-sky');if(sk&&window.MutationObserver)new MutationObserver(function(){ap(String(sk.getAttribute('src')||'').replace('#sky-',''))}).observe(sk,{attributes:true,attributeFilter:['src']});var iv={};try{iv=JSON.parse(this.getAttribute('data-kb-intro')||'{}')}catch(e){}if(iv.src){var ni=new Image();ni.onload=function(){try{var b=document.getElementById('js__intro');if(!b)return;b.textContent='';var g=document.createElement('img');g.src=iv.src;g.alt='';g.style.cssText='display:block;margin:0 auto;height:auto;width:'+iv.w+'%';b.appendChild(g);(iv.t||[]).forEach(function(s){var p=document.createElement('div');p.textContent=s;p.style.cssText='text-align:center;color:#111;font-size:min(32px,5.8vw);line-height:1.5;margin-top:14px';b.appendChild(p)});if(iv.b){var q=document.createElement('div');q.textContent='入室';q.style.cssText='box-sizing:border-box;width:38%;margin:min(44px,8vw) auto 0;padding:min(10px,2vw) 0;border:2px solid #12304a;border-radius:10px;background:#fff;text-align:center;color:#111;font-size:min(32px,5.8vw);line-height:1.4;cursor:pointer';b.appendChild(q)}}catch(e){}};ni.src=iv.src}}catch(e){}";
    //   onerror の中に「<」「>」を書かない（WordPress の表示の整形が、そこでタグが終わったと読み、後ろの引用符を飾り文字に変えて壊すため。2026-12-21 足羽で一度止まった）
    if (/[<>]/.test(js)) throw new Error("仕掛けの中に < > が入っています");
    new Function(js);   // 文がこわれていたら、ここで止める（お客様の空間に、動かない仕掛けを入れないため・2026-12-24）
    const content = htmlBlock(`<img alt="" style="display:none" data-kb-names='${json}' data-kb-hide='${hideJson}' data-kb-hidden='${hmJson}' data-kb-pitch='${pmJson}' data-kb-intro='${ivJson}' onerror="${js}">`);
    const put = scenes[0].acf["scene-id"] || scenes[0].slug;
    const acf = { type: "panel", "put-scene-id": put, "hotspot-id": KB_LABEL_HID };
    //   公開・下書きは、はっきり言われたときだけ変える（名前を変えただけのときは、いまのまま）
    const status = publish === true ? "publish" : publish === false ? "draft" : cur ? (cur.status === "publish" ? "publish" : "draft") : (createPublish ? "publish" : "draft");
    let id = cur?.id, created = false;
    if (id) await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { content, status });
    else { const j = await wpCall(dep, site, "/wp/v2/hotspot", "POST", { title: "[設定]場面の名前の差し替え（kinbot）", status, content }); id = j.id; created = true; await spaceBackupAdd(site, id, "（作った）", "", null, by).catch(() => null); }
    if (created || (cur.acf || {})["put-scene-id"] !== put) await adminAcfSave(site, id, acf);
    const { j: aft } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,status,content,acf`);
    const ok = /onerror=/.test(String(aft?.content?.raw || "")) && (aft?.acf || {})["hotspot-id"] === KB_LABEL_HID;
    cache.delete(site);
    console.log(`[space] ${site} の場面の名前の差し替え（${id}・${aft?.status}）を${created ? "作りました" : "更新しました"} by ${by}`);
    return { ok, id, created, status: aft?.status || status, count: Object.keys(names).length, put, hide: JSON.parse(hideJson.replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")) };
  }
  //   仕掛けの本文から、サイトマップに出さない場面の一覧を読む
  function sceneAttrOf(h, name, dflt) {
    const m = String(h?.content?.raw || "").match(new RegExp(name + "='([^']*)'")); if (!m) return dflt;
    try { const a = JSON.parse(m[1].replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")); return a && typeof a === "object" ? a : dflt; } catch { return dflt; }
  }
  function sceneHideOf(h) {
    const m = String(h?.content?.raw || "").match(/data-kb-hide='([^']*)'/); if (!m) return [];
    try { const a = JSON.parse(m[1].replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
  }
  async function sceneHideGet(site) {
    const list = await wpCall(dep, site, `/wp/v2/hotspot?status=publish,draft&per_page=100&context=edit&search=${encodeURIComponent("場面の名前の差し替え")}&_fields=id,status,acf,content`);
    const cur = (Array.isArray(list) ? list : []).find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID);
    return sceneHideOf(cur);
  }
  // サイトマップの一覧に出す・出さない（場面ごと）（2026-12-21 田中さん「サイトマップのシーンの非表示もできるようにしたい」）。
  //   GET：いま出さない場面の一覧／POST { site, sceneId, hide }：切り替えて、すぐ本番に入れる（仕掛けがまだ無ければ公開で置く）
  // 場面そのものを非表示にする・戻す（2026-12-21 田中さん「サイトマップにも乗らないし、シーン自体非表示にできるような設定を増やしたい」）。
  //   非表示：①ほかの場面からこの場面へ行く移動ボタンを非表示（下書き）に ②サイトマップの一覧から外す ③場面のページを「非公開」に（お客様は開けない。ログインした人だけ見られる）
  //   戻す：ページを公開に戻し、①で隠した移動ボタンだけを公開に戻し、サイトマップにも戻す。
  //   テーマのメニュー（右のボタン）や最初の場面に使われている場面は、押した先が開けなくなるので止める（force で押し切れる）
  app.post("/api/space/scene/:id/hide", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); const on = !!req.body?.hidden;
      if (!site || !id) return res.status(400).json({ error: "どの空間の、どの場面かが分かりません" });
      const { j: pg } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,slug,status,title,acf`);
      if (!pg || !pg.acf || !(pg.acf["is-scene"] || pg.acf["scene-id"])) return res.status(404).json({ error: "場面のページが見つかりません" });
      const sid = String(pg.acf["scene-id"] || pg.slug);
      const list = await wpCall(dep, site, `/wp/v2/hotspot?status=publish,draft&per_page=100&context=edit&search=${encodeURIComponent("場面の名前の差し替え")}&_fields=id,status,acf,content`);
      const cur = (Array.isArray(list) ? list : []).find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID);
      const hm = sceneAttrOf(cur, "data-kb-hidden", {}); const hide = new Set(sceneHideOf(cur));
      if (on) {
        if (!req.body?.force) {
          let html = "";
          if (relayReady()) { try { const r = await relayFetch(site + "/"); if (r.status === 200) html = r.text; } catch {} }
          if (!html) { const r = await fetch(site + "/", { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20000) }).catch(() => null); if (r && r.ok) html = await r.text(); }
          //   最初の場面はテーマの env.js（CONFIG.floormap.startSceneID）に書いてあるので、それも読む
          try { const ej = relayReady() ? await relayFetch(site + "/wp-content/themes/VR-Theme/env.js") : null; if (ej && ej.status === 200) html += "\n" + ej.text; else { const r2 = await fetch(site + "/wp-content/themes/VR-Theme/env.js", { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15000) }).catch(() => null); if (r2 && r2.ok) html += "\n" + (await r2.text()); } } catch {}
          const used = html && (html.includes(`data-boardlink="${sid}"`) || new RegExp(`startSceneID["']?\\s*[:=]\\s*["']${sid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`).test(html));
          if (used) return res.status(409).json({ error: "この場面は、空間の右のメニューか最初の場面に使われています。非表示にすると、メニューを押した先が開けなくなります", used: true });
        }
        const hots = await wpAll(site, "/wp/v2/hotspot?_fields=id,acf", wpGetE);
        const ids = hots.filter((h) => { const a = h.acf || {}; return a.type === "move" && String(a["move-secne-id"] || "") === sid && String(a["put-scene-id"] || "") !== sid; }).map((h) => h.id);
        for (const hid of ids) await wpCall(dep, site, `/wp/v2/hotspot/${hid}`, "POST", { status: "draft" });
        hm[sid] = [...new Set([...(Array.isArray(hm[sid]) ? hm[sid] : []), ...ids])];
        hide.add(sid);
        await sceneLabelsSync(site, { createPublish: true, hide: [...hide], hiddenMap: hm, by: req.user });
        if (pg.status !== "private") await wpCall(dep, site, `/wp/v2/pages/${id}`, "POST", { status: "private" });
        cache.delete(site);
        console.log(`[space] ${site} の場面 ${sid} を非表示にしました（移動ボタン ${ids.length}個も） by ${req.user}`);
        return res.json({ ok: true, hidden: true, moves: ids.length });
      }
      if (pg.status !== "publish") await wpCall(dep, site, `/wp/v2/pages/${id}`, "POST", { status: "publish" });
      const back = Array.isArray(hm[sid]) ? hm[sid] : [];
      for (const hid of back) await wpCall(dep, site, `/wp/v2/hotspot/${hid}`, "POST", { status: "publish" }).catch(() => null);
      delete hm[sid]; hide.delete(sid);
      await sceneLabelsSync(site, { createPublish: true, hide: [...hide], hiddenMap: hm, by: req.user });
      cache.delete(site);
      console.log(`[space] ${site} の場面 ${sid} を表示に戻しました（移動ボタン ${back.length}個も） by ${req.user}`);
      res.json({ ok: true, hidden: false, moves: back.length });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 場面を開いたときの上下の向きを保存（2026-12-21 田中さん「上下の向き（見上げる・見下ろす）も決められるようにしたい」）。
  //   テーマは左右の向き（default-rotate）しか持っていないので、名前の差し替えの仕掛けに場面ごとの角度を書き、本番で開いたときにカメラを傾ける
  app.post("/api/space/scene/:id/pitch", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); const deg = Math.round(Number(req.body?.deg));
      if (!site || !id || !isFinite(deg) || Math.abs(deg) > 80) return res.status(400).json({ error: "角度は -80〜80 度で入れてください" });
      const { j: pg } = await wpGetE(site, `/wp/v2/pages/${id}?context=edit&_fields=id,slug,acf`);
      if (!pg || !pg.acf || !(pg.acf["is-scene"] || pg.acf["scene-id"])) return res.status(404).json({ error: "場面のページが見つかりません" });
      const sid = String(pg.acf["scene-id"] || pg.slug);
      const list = await wpCall(dep, site, `/wp/v2/hotspot?status=publish,draft&per_page=100&context=edit&search=${encodeURIComponent("場面の名前の差し替え")}&_fields=id,status,acf,content`);
      const cur = (Array.isArray(list) ? list : []).find((h) => (h.acf || {})["hotspot-id"] === KB_LABEL_HID);
      const pm = sceneAttrOf(cur, "data-kb-pitch", {}); const before = Number(pm[sid] || 0);
      if (deg) pm[sid] = deg; else delete pm[sid];
      const r = await sceneLabelsSync(site, { createPublish: true, pitchMap: pm, by: req.user });
      cache.delete(site);
      console.log(`[space] ${site} の場面 ${sid} の上下の向きを ${before}°→${deg}° にしました by ${req.user}`);
      res.json({ ok: r.ok, deg, before });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get("/api/space/sitemap-hide", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      res.json({ hide: await sceneHideGet(site) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post("/api/space/sitemap-hide", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const sid = String(req.body?.sceneId || "").trim();
      if (!site || !sid) return res.status(400).json({ error: "どの空間の、どの場面かが分かりません" });
      const cur = new Set(await sceneHideGet(site));
      if (req.body?.hide) cur.add(sid); else cur.delete(sid);
      const r = await sceneLabelsSync(site, { createPublish: true, hide: [...cur], by: req.user });
      console.log(`[space] ${site} の場面 ${sid} をサイトマップに${req.body?.hide ? "出さない" : "出す"}ようにしました by ${req.user}`);
      res.json({ ok: r.ok, hide: r.hide });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post("/api/space/scene-labels", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      const pb = req.body?.publish;
      res.json(await sceneLabelsSync(site, { publish: pb === true ? true : pb === false ? false : undefined, by: req.user }));
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 非公開（下書き）のホットスポットの一覧。お客様の空間には出ないが、エディタの一覧に「非表示」として出して、表示に戻せるようにする
  app.get("/api/space/drafts", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      const j = await wpCall(dep, site, "/wp/v2/hotspot?status=draft&per_page=100&_fields=id,title,acf");
      res.json({ items: (Array.isArray(j) ? j : []).filter((h) => (h.acf || {})["hotspot-id"] !== KB_LABEL_HID).map((h) => ({ id: h.id, title: h.title?.rendered || "", acf: h.acf || {} })) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 公開・非公開を切りかえる（非公開＝お客様の空間には出さない。消さないので、いつでも公開に戻せる）（2026-12-17）
  app.post("/api/space/hotspot/:id/status", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); const status = req.body?.status === "publish" ? "publish" : req.body?.status === "draft" ? "draft" : "";
      if (!site || !id || !status) return res.status(400).json({ error: "どの空間の、どのホットスポットを、公開か非公開か（publish / draft）を指定してください" });
      await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "POST", { status }); cache.delete(site);
      console.log(`[space] ${site} のホットスポット ${id} を ${status === "publish" ? "公開" : "非公開"}にしました by ${req.user}`);
      res.json({ ok: true, status });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // ゴミ箱に入れる（WordPress のゴミ箱なので、管理画面から戻せる。完全には消さない）
  app.post("/api/space/hotspot/:id/trash", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j: cur } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf`);
      await spaceBackupAdd(site, id, cur?.title?.raw || "", cur?.content?.raw || "", cur?.acf || null, req.user);
      await wpCall(dep, site, `/wp/v2/hotspot/${id}`, "DELETE", null);
      cache.delete(site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(site)) ASSET_CACHE.delete(k);
      console.log(`[space] ${site} のホットスポット ${id} をゴミ箱に入れました by ${req.user}`);
      res.json({ ok: true });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  // 画像を空間の WordPress に上げる（替える画像）。上げた画像の URL を返す
  app.post("/api/space/media", mediaUpload.single("file"), async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.body?.site); const f = req.file;
      if (!site || !f) return res.status(400).json({ error: "空間か画像がありません" });
      // 3D（.glb・.gltf）も上げられる（ブラウザは種類名を空や octet-stream で送ってくるので、名前で見る）（2026-12-17）
      const isModel = /\.(glb|gltf)$/i.test(String(f.originalname || ""));
      const mime = isModel ? (/\.gltf$/i.test(f.originalname) ? "model/gltf+json" : "model/gltf-binary") : f.mimetype;
      if (!isModel && !/^(image\/(png|jpe?g|webp|gif)|video\/(mp4|webm|quicktime))$/i.test(f.mimetype)) return res.status(400).json({ error: "画像（png・jpg・webp・gif）・動画（mp4・webm・mov）・3D（glb）を選んでください" });
      const name = String(f.originalname || "image").replace(/[^\w.\-]+/g, "_").slice(-80) || "image.png";
      const j = await wpCall(dep, site, "/wp/v2/media", "POST", f.buffer, { "content-type": mime, "content-disposition": `attachment; filename="${name}"` });
      console.log(`[space] ${site} にメディアを上げました（${name}）by ${req.user}`);
      res.json({ ok: true, url: j.source_url || "", id: j.id || null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ホットスポットのグループ（画像・動画・ボタンを一緒に動かす）。kinbot 側だけに持つ（2026-12-17 田中さん「ホットスポットをグループ化させて、一緒に移動させれるように」）
  app.get("/api/space/groups", async (req, res) => {
    try {
      if (!req.user) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      res.json({ items: await spaceGroupList(site) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post("/api/space/groups", async (req, res) => {
    try {
      if (!req.user) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.body?.site); const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map((x) => parseInt(x, 10)).filter((x) => x > 0))].slice(0, 50);
      if (!site || ids.length < 2) return res.status(400).json({ error: "2つ以上のホットスポットを選んでください" });
      const g = await spaceGroupAdd(site, String(req.body?.scene || "").slice(0, 120), String(req.body?.name || "").slice(0, 80), ids, req.user);
      res.json({ ok: true, item: g });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete("/api/space/groups/:id", async (req, res) => {
    try {
      if (!req.user) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); const id = parseInt(req.params.id, 10);
      if (!site || !id) return res.status(400).json({ error: "どのグループかが分かりません" });
      res.json({ ok: await spaceGroupDel(site, id) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 元に戻す：控えの一覧と、控えの中身に戻す（管理者だけ）
  // 窓の中身（hotspot-edit）を、WordPress に入っているそのままの形で読む（2026-12-18）。
  //   公開の読み出しは表示用に整えた形（loading・srcset などが足された HTML）で返るので、直すときはこちらを元にする
  // 空間のメディアの一覧・1件（2026-12-20 コネクタの道具 space_list_media などから使う）。kinbot のサーバーから直接は断られるので、中継を通して読む
  app.get("/api/space/media-list", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間の URL（〇〇.aticoti.com）がありません" });
      const f = "_fields=id,date,source_url,media_type,mime_type,media_details";
      const id = parseInt(req.query.id, 10);
      if (id) { const { j } = await wpGetE(site, `/wp/v2/media/${id}?${f}`); return res.json({ items: j && j.id ? [j] : [] }); }
      const { j } = await wpGetE(site, `/wp/v2/media?per_page=100&${f}`);
      res.json({ items: Array.isArray(j) ? j : [] });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get("/api/space/hotspot/:id/modal-raw", async (req, res) => {
    try {
      const auth = need(req, res); if (!auth) return;
      const site = siteOrigin(req.query.site); const id = parseInt(req.params.id, 10); if (!site || !id) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j } = await wpGetE(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,acf`);
      const v = j && j.acf ? j.acf["hotspot-edit"] : null;
      res.json({ ok: true, html: typeof v === "string" ? v : "" , found: typeof v === "string" });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get("/api/space/hotspot/:id/backups", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      res.json({ items: await spaceBackupList(site, parseInt(req.params.id, 10)) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 準備ができているかを確かめる（管理者だけ）：中継から空間に入れるか・シートに ID があるか・ログインできるか。パスワードは返さない
  app.get("/api/space/check", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      const out = { relay: relayReady() };
      if (out.relay) { try { const c = relayCfg(); const r = await fetch(`${c.url.replace(/\/$/, "")}/check?site=${encodeURIComponent(site)}`, { headers: { "x-relay-key": c.key }, signal: AbortSignal.timeout(30000) }); out.relayCheck = await r.json().catch(() => ({ status: r.status })); } catch (e) { out.relayCheck = { error: e.message }; } }
      try { const c = credFor(await credRows(dep), site); out.cred = c ? { user: c.user ? `${c.user.slice(0, 4)}…` : "", pass: !!c.pass } : null; } catch (e) { out.cred = { error: e.message }; }
      if (out.relay && req.query.login === "1") { try { await wpSession(dep, site); out.login = true; } catch (e) { out.login = e.message; } }
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // その空間の最近の変更（ゴミ箱に入れたもの・作ったものも、ここから戻せる）
  app.get("/api/space/backups", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "kinbot にログインしてください" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      res.json({ items: await spaceBackupRecent(site) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post("/api/space/backups/:bid/restore", async (req, res) => {
    try {
      if (!canEdit(req)) return res.status(403).json({ error: "元に戻すのは、kinbot にログインしてからできます" });
      if (!relayReady()) return res.status(400).json({ error: "国内の中継がまだ設定されていません" });
      const b = await spaceBackupGet(parseInt(req.params.bid, 10)); if (!b) return res.status(404).json({ error: "控えが見つかりません" });
      const { j: cur } = await wpGetE(b.site, `/wp/v2/hotspot/${b.post_id}?context=edit&_fields=id,title,content,acf,status`);
      const bk = await spaceBackupAdd(b.site, b.post_id, cur?.title?.raw || "", cur?.content?.raw || "", cur?.acf || null, req.user);   // 戻す前の中身も控える（「やり直す」で使う）
      let partial = "";
      // 複製で作ったもの（控えが「（作った）」）を戻す＝ゴミ箱に入れる。それ以外は、名前・本文・書きかえた ACF を控えの形に戻す
      if (b.title === "（作った）" && !b.content) await wpCall(dep, b.site, `/wp/v2/hotspot/${b.post_id}`, "DELETE", null);
      else {
        // ACF は「いまと違う欄」だけ戻す。位置だけ直したときは ACF は同じなので送らない。
        //   前は控えの ACF をまとめて送っていて、空の数字欄などを WordPress に「無効なパラメータ: acf」と断られ、位置も戻せなかった（2026-12-17 田中さん「元に戻せなかった」）
        const acf = {}; const a0 = b.acf || {}; const a1 = cur?.acf || {};
        for (const k of ACF_EDIT) if (Object.prototype.hasOwnProperty.call(a0, k) && (typeof a0[k] === "string" || typeof a0[k] === "number") && String(a0[k]) !== String(a1[k] ?? "")) acf[k] = a0[k];
        // 画像⇔動画に変えたものを戻すときは、種類（type）も戻す。ファイルの欄が「番号つきの形」で控えてあれば番号にする（2026-12-20 画像・動画の入れかえ）
        if (a0.type && String(a0.type) !== String(a1.type ?? "")) {
          acf.type = a0.type;
          for (const k of ["panel-img", "video_file", "file-glb"]) { const v = a0[k]; const n = v && typeof v === "object" ? v.id || v.ID : v; if (n !== undefined && String(n ?? "") !== String((a1[k] && typeof a1[k] === "object" ? a1[k].id || a1[k].ID : a1[k]) ?? "")) acf[k] = String(n ?? ""); }
        }
        const base = { ...(b.title ? { title: b.title } : {}), ...(cur?.status === "trash" ? { status: "publish" } : {}), content: b.content };
        if (Object.keys(acf).length) for (const k of ["type", "hotspot-id", "put-scene-id"]) if (acf[k] === undefined && (a1[k] || a0[k])) acf[k] = a1[k] || a0[k];   // type・hotspot-id などは必須
        try { await wpCall(dep, b.site, `/wp/v2/hotspot/${b.post_id}`, "POST", { ...base, ...(Object.keys(acf).length ? { acf } : {}) }); }
        catch (e) {
          // ACF だけ断られたときは、名前と中身（位置など）だけでも戻す
          if (!Object.keys(acf).length || !/acf/i.test(String(e.message))) throw e;
          await wpCall(dep, b.site, `/wp/v2/hotspot/${b.post_id}`, "POST", base);
          partial = `位置と名前は戻しましたが、${Object.keys(acf).join("・")} は WordPress に断られて戻せませんでした`;
        }
        // 種類を戻したときは、入ったか読み直し、入っていない欄は管理画面の形で入れ直す（REST の ACF が入らない空間があるため）
        if (acf.type && !partial) {
          const { j: aft } = await wpGetE(b.site, `/wp/v2/hotspot/${b.post_id}?context=edit&_fields=id,acf`);
          const val = (v) => (v && typeof v === "object" ? String(v.id || v.ID || "") : String(v ?? ""));
          const miss = Object.entries(acf).filter(([k, v]) => !["hotspot-id", "put-scene-id", "hotspot-edit"].includes(k) && val(aft?.acf?.[k]) !== String(v));
          if (miss.length) await adminAcfSave(b.site, b.post_id, Object.fromEntries([["type", acf.type], ...miss]));
        }
      }
      cache.delete(b.site); for (const k of [...ASSET_CACHE.keys()]) if (k.startsWith(b.site)) ASSET_CACHE.delete(k);
      res.json({ ok: true, backupId: bk?.id || null, postId: b.post_id, ...(partial ? { warn: partial } : {}) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}
