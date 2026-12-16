// 空間エディタの国内中継（2026-12-17 田中さん「国内の中継サーバーを置く、これかな」）。
//
// アチコチバースの空間（〇〇.aticoti.com）は、海外からの管理の窓口（ログイン・REST API）を断る守りがかかっている。
// kinbot のサーバー（Railway）は海外にあるので、kinbot からの書き込みは、この日本の中継を通す。
//   ・行き先は https://〇〇.aticoti.com だけ（ほかへは中継しない）
//   ・合言葉（RELAY_KEY）が合う呼び出しだけ受ける
//   ・中身はそのまま渡すだけで、何も残さない（ログにもパスワードや本文は出さない）
//
// Google Cloud の Cloud Run 関数（東京 asia-northeast1）に置く想定：エントリポイントは relay。
// VPS などでそのまま動かすときは `node index.js`（PORT・RELAY_KEY を環境変数で渡す）。
const ALLOW = /^https:\/\/[a-z0-9-]+\.aticoti\.com\//i;
const MAX = 25 * 1024 * 1024;

async function handle(method, path, headers, raw) {
  const key = process.env.RELAY_KEY || "";
  if (!key || headers["x-relay-key"] !== key) return { status: 403, json: { error: "合言葉が違います" } };
  // 日本から空間に入れるかの確かめ：GET /check?site=https://〇〇.aticoti.com
  if (method === "GET" && path.startsWith("/check")) {
    const site = new URL(path, "http://x").searchParams.get("site") || "";
    if (!ALLOW.test(site + "/")) return { status: 400, json: { error: "aticoti.com の URL だけです" } };
    const r = await fetch(`${site.replace(/\/$/, "")}/wp-json/`, { redirect: "manual" });
    return { status: 200, json: { ok: r.status === 200, status: r.status, server: r.headers.get("server") || "" } };
  }
  if (method !== "POST") return { status: 405, json: { error: "POST だけです" } };
  let q; try { q = JSON.parse(raw.toString("utf8")); } catch { return { status: 400, json: { error: "JSON ではありません" } }; }
  if (!ALLOW.test(String(q.url || ""))) return { status: 400, json: { error: "aticoti.com 以外には中継しません" } };
  const body = q.bodyB64 ? Buffer.from(q.bodyB64, "base64") : undefined;
  if (body && body.length > MAX) return { status: 413, json: { error: "大きすぎます（25MB まで）" } };
  const h = {}; for (const [k, v] of Object.entries(q.headers || {})) if (/^(authorization|cookie|content-type|content-disposition|x-wp-nonce|accept|user-agent)$/i.test(k)) h[k] = String(v);
  const r = await fetch(q.url, { method: q.method || "GET", headers: h, body, redirect: "manual", signal: AbortSignal.timeout(60000) });
  const buf = Buffer.from(await r.arrayBuffer());
  const pick = {}; for (const k of ["content-type", "location", "x-wp-total", "x-wp-totalpages", "server"]) { const v = r.headers.get(k); if (v) pick[k] = v; }
  return { status: 200, json: { status: r.status, headers: pick, setCookies: typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : [], bodyB64: buf.toString("base64") } };
}

// Cloud Run 関数（Functions Framework）の入り口
exports.relay = async (req, res) => {
  try {
    const raw = req.rawBody || Buffer.from(typeof req.body === "string" ? req.body : req.body ? JSON.stringify(req.body) : "");
    const out = await handle(req.method, req.originalUrl || req.url || "/", Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])), raw);
    res.status(out.status).json(out.json);
  } catch (e) { res.status(502).json({ error: `中継できませんでした：${e.message}` }); }
};

// VPS などで単体で動かすとき
if (require.main === module) {
  require("http").createServer((req, res) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size <= MAX * 1.4) chunks.push(c); });
    req.on("end", async () => {
      try {
        const out = await handle(req.method, req.url, Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), String(v)])), Buffer.concat(chunks));
        res.writeHead(out.status, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(out.json));
      } catch (e) { res.writeHead(502, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ error: `中継できませんでした：${e.message}` })); }
    });
  }).listen(Number(process.env.PORT || 8080), () => console.log("relay-jp: 待ち受け中"));
}
