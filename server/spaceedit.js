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

const SITE_RE = /^https:\/\/[a-z0-9-]+\.aticoti\.com$/i;
// 空間のサーバーは、ふつうのブラウザでない呼び出しを断ることがあるので、ブラウザと同じ名乗りで呼ぶ
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 kinbot-space-editor";
const TAG_RE = /<(a-[a-z-]+)\b([^>]*)>/gi;   // 本文の中の A-Frame の部品（開きタグ）

export function siteOrigin(u) {
  try { const x = new URL(String(u || "").trim()); const o = `${x.protocol}//${x.host}`.toLowerCase(); return SITE_RE.test(o) ? o : ""; } catch { return ""; }
}
function wpAuth() {
  const u = process.env.ATICOTI_WP_USER || "", p = process.env.ATICOTI_WP_APP_PASSWORD || "";
  return u && p ? "Basic " + Buffer.from(`${u}:${p.replace(/\s+/g, "")}`).toString("base64") : "";
}
async function wpGet(site, path, auth) {
  const r = await fetch(`${site}/wp-json${path}`, { headers: { accept: "application/json", "user-agent": UA, ...(auth ? { authorization: auth } : {}) }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((j && j.message) || `WordPress が ${r.status} を返しました`); e.status = r.status; throw e; }
  return { j, total: Number(r.headers.get("x-wp-totalpages") || 1) };
}
async function wpAll(site, path, auth) {
  const out = [];
  for (let page = 1; page <= 20; page++) {   // 100件ずつ。多くても 2000件まで
    const { j, total } = await wpGet(site, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, auth);
    out.push(...(Array.isArray(j) ? j : []));
    if (page >= total) break;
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

export function registerSpaceEditor(app, { kinxsList, canKinxs, spaceBackupAdd, spaceBackupList, spaceBackupGet }) {
  const cache = new Map();   // 空間の中身を 1分だけ覚える（場面を切りかえるたびに読み直さない）

  // 会社の一覧：kinXs の会社のうち、空間の URL（aticoti）が入っているもの
  app.get("/api/space/sites", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "CS・FS・管理者だけが使えます" });
      const rows = (await kinxsList()).filter((r) => !r.merged_into && !r.archived);
      const seen = new Set(); const items = [];
      for (const r of rows) {
        const i = r.info || {};
        const o = siteOrigin(i.vr_url) || siteOrigin(/aticoti/i.test(i.prod_url || "") ? i.prod_url : "");
        if (!o || seen.has(o)) continue; seen.add(o);
        items.push({ id: r.account_id, name: r.name_override || r.name || o, site: o });
      }
      items.sort((a, b) => a.name.localeCompare(b.name, "ja"));
      res.json({ items, canSave: !!wpAuth() && !!req.isAdmin });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 空間の中身：場面と、ホットスポット（公開の窓口から読む）
  app.get("/api/space/data", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "CS・FS・管理者だけが使えます" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間の URL（〇〇.aticoti.com）がありません" });
      const c = cache.get(site);
      if (c && Date.now() - c.at < 60000 && req.query.fresh !== "1") return res.json(c.d);
      const [pages, hots] = await Promise.all([wpAll(site, "/wp/v2/pages?_fields=id,slug,title,acf,menu_order"), wpAll(site, "/wp/v2/hotspot?_fields=id,title,content,acf,modified")]);
      const scenes = pages.filter((p) => p.acf && (p.acf["is-scene"] || p.acf["scene-id"]) && p.acf.image360).map((p) => ({
        id: p.id, slug: p.slug, title: String(p.title?.rendered || p.slug).replace(/<[^>]+>/g, ""), sceneId: p.acf["scene-id"] || p.slug,
        image: typeof p.acf.image360 === "string" ? p.acf.image360 : (p.acf.image360?.url || ""), rotate: Number(p.acf["default-rotate"] || 0), order: p.menu_order || 0,
      }));
      const hotspots = hots.map((h) => ({ id: h.id, title: String(h.title?.rendered || "").replace(/<[^>]+>/g, ""), html: String(h.content?.rendered || ""), acf: h.acf || {}, modified: h.modified }));
      const d = { site, scenes, hotspots, at: new Date().toISOString() };
      cache.set(site, { at: Date.now(), d });
      res.json(d);
    } catch (e) { res.status(e.status === 404 ? 404 : 500).json({ error: `空間を読めませんでした：${e.message}` }); }
  });

  // 360°の写真・画像を kinbot を通して渡す（aticoti.com の画像だけ）
  app.get("/api/space/img", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).end();
      let u; try { u = new URL(String(req.query.u || "")); } catch { return res.status(400).end(); }
      if (u.protocol !== "https:" || !/\.aticoti\.com$/i.test(u.hostname)) return res.status(400).end();
      const r = await fetch(u.href, { signal: AbortSignal.timeout(30000) });
      const ct = r.headers.get("content-type") || "";
      if (!r.ok || !(/^(image|video|model)\//i.test(ct) || (/octet-stream/i.test(ct) && /\.(glb|gltf)$/i.test(u.pathname)))) return res.status(r.ok ? 415 : r.status).end();
      res.setHeader("content-type", ct); res.setHeader("cache-control", "private, max-age=3600");
      res.send(Buffer.from(await r.arrayBuffer()));
    } catch { if (!res.headersSent) res.status(502).end(); }
  });

  // ホットスポットの位置・向き・大きさを保存する（管理者だけ）。書く前の中身を控えてから書く
  app.post("/api/space/hotspot/:id/move", async (req, res) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "空間の書きかえは、いまは管理者だけができます" });
      const auth = wpAuth(); if (!auth) return res.status(400).json({ error: "WordPress の鍵（アプリケーションパスワード）がまだ入っていません。Railway に ATICOTI_WP_USER と ATICOTI_WP_APP_PASSWORD を入れてください" });
      const site = siteOrigin(req.body?.site); const id = parseInt(req.params.id, 10);
      const edits = (Array.isArray(req.body?.edits) ? req.body.edits : []).filter((e) => Number.isInteger(e?.idx)).slice(0, 50);
      if (!site || !id || !edits.length) return res.status(400).json({ error: "どの空間の、どのホットスポットかが分かりません" });
      const { j: cur } = await wpGet(site, `/wp/v2/hotspot/${id}?context=edit&_fields=id,title,content,acf`, auth);
      const raw = cur?.content?.raw; if (typeof raw !== "string") return res.status(500).json({ error: "ホットスポットの中身（本文）を読めませんでした" });
      await spaceBackupAdd(site, id, cur.title?.raw || "", raw, cur.acf || null, req.user);
      const next = patchContent(raw, edits);
      if (next === raw) return res.json({ ok: true, same: true });
      const r = await fetch(`${site}/wp-json/wp/v2/hotspot/${id}`, { method: "POST", headers: { authorization: auth, "content-type": "application/json", "user-agent": UA }, body: JSON.stringify({ content: next }), signal: AbortSignal.timeout(20000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return res.status(502).json({ error: `WordPress に保存できませんでした：${j.message || r.status}` });
      cache.delete(site);
      console.log(`[space] ${site} のホットスポット ${id} の位置を保存しました by ${req.user}`);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 元に戻す：控えの一覧と、控えの中身に戻す（管理者だけ）
  app.get("/api/space/hotspot/:id/backups", async (req, res) => {
    try {
      if (!(await canKinxs(req))) return res.status(403).json({ error: "CS・FS・管理者だけが使えます" });
      const site = siteOrigin(req.query.site); if (!site) return res.status(400).json({ error: "空間がありません" });
      res.json({ items: await spaceBackupList(site, parseInt(req.params.id, 10)) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post("/api/space/backups/:bid/restore", async (req, res) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "元に戻すのは、いまは管理者だけができます" });
      const auth = wpAuth(); if (!auth) return res.status(400).json({ error: "WordPress の鍵がまだ入っていません" });
      const b = await spaceBackupGet(parseInt(req.params.bid, 10)); if (!b) return res.status(404).json({ error: "控えが見つかりません" });
      const { j: cur } = await wpGet(b.site, `/wp/v2/hotspot/${b.post_id}?context=edit&_fields=id,title,content,acf`, auth);
      await spaceBackupAdd(b.site, b.post_id, cur?.title?.raw || "", cur?.content?.raw || "", cur?.acf || null, req.user);   // 戻す前の中身も控える
      const r = await fetch(`${b.site}/wp-json/wp/v2/hotspot/${b.post_id}`, { method: "POST", headers: { authorization: auth, "content-type": "application/json", "user-agent": UA }, body: JSON.stringify({ content: b.content }), signal: AbortSignal.timeout(20000) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); return res.status(502).json({ error: `戻せませんでした：${j.message || r.status}` }); }
      cache.delete(b.site);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}
