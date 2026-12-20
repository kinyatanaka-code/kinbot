// ===== 空間エディタを Claude のコネクタから動かす道具（2026-12-20 田中さん） =====
// 田中さん「クロードからコネクタで、エディタを操作できるようにしたい。画像を渡して『これに変えといて』とか、
//   修正案のスライドと素材を渡して『これ通りに設置しておいて』とか、そういうのができるようにしたい」。
// 中身は、エディタの画面が使っている /api/space/... をそのまま、つないでいる人として呼ぶ（保存の前の形も、画面と同じく必ず控える）。
// 位置は「最初に向いている方向（正面）から、右へ何度・上へ何度・何メートル先」で決められるようにする（座標を知らなくても置けるように）。

const KINDS = ["image", "video", "glb", "modal", "move"];
const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;
const r3 = (n) => Number(Number(n).toFixed(3));
const norm180 = (d) => { let x = ((d + 180) % 360 + 360) % 360 - 180; return Math.abs(x) < 1e-9 ? 0 : x; };
const vec = (s) => { const a = String(s || "").trim().split(/\s+/).map(Number); return a.length === 3 && a.every(Number.isFinite) ? a : null; };

// 正面からの向き（右が＋）と高さの角度・距離 → 空間の座標。正面＝その場面の「最初の向き」（default-rotate）
function dirToPos(sceneRotate, yawRight, pitchUp, dist) {
  const th = rad((Number(sceneRotate) || 0) - (Number(yawRight) || 0)), ph = rad(Number(pitchUp) || 0), d = Math.max(0.5, Math.min(30, Number(dist) || 3));
  const pos = [-Math.sin(th) * Math.cos(ph) * d, Math.sin(ph) * d, -Math.cos(th) * Math.cos(ph) * d];
  // 見る人（真ん中）のほうを向く回転（板の表は +z。YXZ の順で、縦に φ・横に θ）
  return { position: pos.map(r3).join(" "), rotation: `${r3(deg(ph))} ${r3(deg(th))} 0`, yawWorld: r3(deg(th)) };
}
// 座標 → 正面からの向き・高さ・距離（一覧で、どこにあるかを言葉にするため）
function posToDir(sceneRotate, p) {
  if (!p) return null; const [x, y, z] = p; const flat = Math.hypot(x, z), d = Math.hypot(x, y, z); if (!d) return null;
  const th = deg(Math.atan2(-x, -z));
  return { yaw_right: r3(norm180((Number(sceneRotate) || 0) - th)), pitch_up: r3(deg(Math.atan2(y, flat))), distance: r3(d) };
}
// 本文のいちばん外側の部品（a-plane など）の属性を読む
function firstTag(html) {
  const m = String(html || "").match(/<a-([a-z-]+)\b([^>]*)>/i); if (!m) return null;
  const at = (k) => { const x = m[2].match(new RegExp(`\\s${k}="([^"]*)"`, "i")); return x ? x[1] : ""; };
  return { tag: m[1].toLowerCase(), position: at("position"), rotation: at("rotation"), scale: at("scale"), dataText: at("data-text") };
}
const txt = (h) => String(h || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
const mediaUrlOf = (v) => (v && typeof v === "object" ? v.url || "" : typeof v === "string" ? v : "");

export const SPACE_TOOLS = [
  {
    name: "space_list_sites",
    description: "空間エディタで直せる空間（アチコチバース／aticoti の WordPress）の一覧（読み取り）。会社名と空間の URL（site）を返す。ほかの space_ 道具の site にはこの URL を入れる。",
    inputSchema: { type: "object", properties: { q: { type: "string", description: "会社名の一部（任意）" } } },
  },
  {
    name: "space_get_scene",
    description: "空間の場面（シーン）の一覧と、1つの場面に置いてあるホットスポット（画像・動画・3D・押すと窓が開くボタン・移動の丸）の一覧（読み取り）。scene を省くと場面の一覧だけ。ホットスポットごとに、種類・名前・帯の文字・正面からの向き（yaw_right：正面から右へ何度。左はマイナス）・高さ（pitch_up）・距離（m）・座標・回転・倍率・画像の URL・移動先・リンク・窓の中身（文の頭）を返す。正面＝その場面を開いたときに最初に向いている方向。",
    inputSchema: { type: "object", properties: { site: { type: "string", description: "空間の URL（space_list_sites の site。例 https://asuwafukushikai.aticoti.com）" }, scene: { type: "string", description: "場面のID（sceneId）か名前（任意）" } }, required: ["site"] },
  },
  {
    name: "space_list_media",
    description: "空間の WordPress のメディア（画像・動画・3D）の一覧（読み取り。新しい順）。人がエディタや space_upload_link のページで上げたファイルを探すのに使う。media_id をほかの道具に渡す。",
    inputSchema: { type: "object", properties: { site: { type: "string" }, q: { type: "string", description: "ファイル名の一部（任意）" }, type: { type: "string", enum: ["image", "video", "glb", "all"], description: "種類（既定 all）" }, limit: { type: "number", description: "何件まで（既定20・最大100）" } }, required: ["site"] },
  },
  {
    name: "space_upload_media",
    description: "画像・動画・3D（glb）を空間の WordPress のメディアに上げる（書き込み）。url（https の画像のアドレス。Google ドライブのアドレスも可）、drive_file_id（Google ドライブのファイルID。kinbot に Google をつないだ本人なら共有しなくてよい）か、data_base64（ファイルの中身を base64 で。file_name も入れる）のどちらかを渡す。チャットに貼られた画像そのものは渡せないので、その場合は space_upload_link で人に上げてもらう。上げた media_id と url を返す。",
    inputSchema: { type: "object", properties: { site: { type: "string" }, url: { type: "string", description: "ファイルのアドレス（https）" }, drive_file_id: { type: "string", description: "Google ドライブのファイルID（kinbot に Google をつないだ本人なら、共有しなくても読める）" }, data_base64: { type: "string", description: "ファイルの中身（base64）" }, file_name: { type: "string", description: "ファイル名（例 banner.png。data_base64 のときは必須）" } }, required: ["site"] },
  },
  {
    name: "space_upload_link",
    description: "人が自分の画像・動画を空間に上げるためのページのアドレスを作る（読み取り）。チャットに貼られた画像や、スライドの素材を使いたいときは、このアドレスを人に渡して上げてもらい、上げ終わったら space_list_media で media_id を見つける。ページは kinbot にログインしているブラウザで開く。",
    inputSchema: { type: "object", properties: { site: { type: "string" } }, required: ["site"] },
  },
  {
    name: "space_add_hotspot",
    description: "場面にホットスポットを足す（書き込み）。kind：image（画像のパネル）・video（動画）・glb（3D）・modal（押すと窓が開く丸いボタン）・move（ほかの場面へ移る床の丸）。位置は yaw_right（正面から右へ何度。左はマイナス。後ろは 180）・pitch_up（上へ何度。下はマイナス）・distance（m。既定3）で決める。置いたものは見る人のほうを向く。image・video・glb は media_id が要る。modal は label（ボタンの帯の文字）と modal_text（窓の中の文）・modal_media_id・youtube。move は label と move_to（行き先の場面ID）。width で画像の横幅（m。既定1.6）。",
    inputSchema: { type: "object", properties: {
      site: { type: "string" }, scene: { type: "string", description: "場面のID（sceneId）か名前" }, kind: { type: "string", enum: KINDS },
      media_id: { type: "number", description: "画像・動画・3D のメディアID" }, yaw_right: { type: "number" }, pitch_up: { type: "number" }, distance: { type: "number" },
      width: { type: "number", description: "画像の横幅（m）" }, label: { type: "string", description: "ボタンの帯の文字（改行は \\n）" }, name: { type: "string", description: "管理用の名前（任意）" },
      modal_text: { type: "string" }, modal_media_id: { type: "number" }, youtube: { type: "string" }, move_to: { type: "string" }, move_rotate: { type: "number", description: "移った先で向く角度（任意）" },
      click_link: { type: "string", description: "画像を押したときに開くリンク（任意）" },
    }, required: ["site", "scene", "kind"] },
  },
  {
    name: "space_update_hotspot",
    description: "置いてあるホットスポットを直す（書き込み）。入れた項目だけ変わる。位置：yaw_right・pitch_up・distance（どれかを入れると、残りはいまの値のまま）か position（\"x y z\"）。face_camera：true で見る人のほうへ向け直す。rotation（\"x y z\"）・scale（倍率の数字か \"x y z\"）。中身：image_media_id（画像の差し替え）・label（帯の文字）・click_link（押したら開くリンク。空でリンクを外す）・modal_html（窓の中身の HTML）・move_to（移動先）・name（管理用の名前）。保存の前の形は必ず控えるので、space_restore で戻せる。",
    inputSchema: { type: "object", properties: {
      site: { type: "string" }, hotspot_id: { type: "number", description: "ホットスポットのID（space_get_scene の id）" },
      yaw_right: { type: "number" }, pitch_up: { type: "number" }, distance: { type: "number" }, position: { type: "string" }, face_camera: { type: "boolean" }, rotation: { type: "string" }, scale: { type: ["number", "string"] },
      image_media_id: { type: "number" }, label: { type: "string" }, click_link: { type: "string" }, modal_html: { type: "string" }, move_to: { type: "string" }, name: { type: "string" },
    }, required: ["site", "hotspot_id"] },
  },
  {
    name: "space_set_visible",
    description: "ホットスポットを見せる・隠す（書き込み）。visible:false で非公開（下書き）にして空間から消す。消すのではないので、true でいつでも戻せる。",
    inputSchema: { type: "object", properties: { site: { type: "string" }, hotspot_id: { type: "number" }, visible: { type: "boolean" } }, required: ["site", "hotspot_id", "visible"] },
  },
  {
    name: "space_history",
    description: "空間で直したものの控え（保存の前の形）の一覧（読み取り）。hotspot_id を入れるとそのホットスポットだけ。backup_id を space_restore に渡すと、その前の形に戻せる。",
    inputSchema: { type: "object", properties: { site: { type: "string" }, hotspot_id: { type: "number" } }, required: ["site"] },
  },
  {
    name: "space_restore",
    description: "控え（space_history の backup_id）の形にホットスポットを戻す（書き込み）。戻す前の形もまた控えるので、やり直せる。",
    inputSchema: { type: "object", properties: { site: { type: "string" }, backup_id: { type: "number" } }, required: ["site", "backup_id"] },
  },
];

// self(method, path, req, body)：同じサーバーの API を、つないでいる人として呼ぶ。upload(req, site, buf, name, mime)：メディアを上げる
export function makeSpaceMcpCall({ self, upload, drive, baseUrl }) {
  const siteOf = (s) => { try { const u = new URL(/^https?:\/\//.test(String(s || "")) ? s : `https://${s}`); if (!/\.aticoti\.com$/i.test(u.hostname)) throw 0; return u.origin; } catch { throw new Error("site には空間の URL（〇〇.aticoti.com）を入れてください（space_list_sites で分かります）"); } };
  const media = async (req, site, id) => (await self("GET", `/api/space/media-list?site=${encodeURIComponent(site)}${id ? `&id=${Number(id)}` : ""}`, req)).items || [];   // 中継ごしに読む（kinbot のサーバーから直接は断られる）
  const data = (req, site, fresh) => self("GET", `/api/space/data?site=${encodeURIComponent(site)}${fresh ? "&fresh=1" : ""}`, req);
  const findScene = (d, q) => { const k = String(q || "").trim(); const s = d.scenes.find((x) => x.sceneId === k) || d.scenes.find((x) => x.title === k) || d.scenes.find((x) => x.title.includes(k) || x.sceneId.includes(k)); if (!s) throw new Error(`場面「${k}」が見つかりません。space_get_scene で場面の一覧を見てください`); return s; };
  const findHot = (d, id) => { const h = d.hotspots.find((x) => x.id === Number(id)); if (!h) throw new Error(`ホットスポット ${id} が見つかりません（隠しているものは space_set_visible で見せてから直してください）`); return h; };
  const summary = (h, scene) => {
    const t = firstTag(h.html) || {}; const p = vec(t.position);
    const a = h.acf || {}; const label = String(a["btn-text"] || t.dataText || "").replace(/\\n/g, "\n");
    const o = { id: h.id, name: h.title, kind: a.type || "", label: label || undefined, ...(posToDir(scene && scene.rotate, p) || {}), position: t.position || undefined, rotation: t.rotation || undefined, scale: t.scale || undefined, element: t.tag };
    const img = mediaUrlOf(a["panel-img"]); if (img) o.image_url = img;
    if (a["move-secne-id"]) o.move_to = a["move-secne-id"];
    if (a.click_link) o.click_link = a.click_link;
    if (a["hotspot-edit"]) o.modal_text = txt(a["hotspot-edit"]).slice(0, 160);
    const vf = mediaUrlOf(a.video_file); if (vf) o.video_url = vf;
    return o;
  };
  return async function call(name, args = {}, req) {
    if (!req.user) throw new Error("kinbot にログインしてから使ってください（コネクタをつなぎ直してください）");
    if (name === "space_list_sites") {
      const r = await self("GET", "/api/space/sites", req); const q = String(args.q || "").trim();
      return { items: (r.items || []).filter((x) => !q || x.name.includes(q) || x.site.includes(q)).map((x) => ({ name: x.name, site: x.site })), can_save: !!r.canSave };
    }
    const site = siteOf(args.site);
    if (name === "space_get_scene") {
      const d = await data(req, site, true);
      const scenes = [...d.scenes].sort((a, b) => (a.order - b.order) || (a.id - b.id)).map((s) => ({ scene: s.sceneId, title: s.title, hotspots: d.hotspots.filter((h) => h.acf && h.acf["put-scene-id"] === s.sceneId).length }));
      if (!args.scene) return { site, scenes };
      const s = findScene(d, args.scene);
      return { site, scene: s.sceneId, title: s.title, front_note: "yaw_right＝正面（場面を開いたときの向き）から右へ何度。pitch_up＝上へ何度。distance＝m", hotspots: d.hotspots.filter((h) => h.acf && h.acf["put-scene-id"] === s.sceneId).map((h) => summary(h, s)), other_scenes: scenes.map((x) => `${x.scene}（${x.title}）`) };
    }
    if (name === "space_list_media") {
      const lim = Math.max(1, Math.min(100, Number(args.limit) || 20)); const q = String(args.q || "").trim();
      const r = await media(req, site);
      const ty = args.type || "all";
      const items = (Array.isArray(r) ? r : []).map((m) => ({ media_id: m.id, url: m.source_url, file: decodeURIComponent(String(m.source_url || "").split("/").pop()), date: String(m.date || "").slice(0, 16), kind: /\.(glb|gltf)$/i.test(m.source_url || "") ? "glb" : m.media_type === "image" ? "image" : /^video\//.test(m.mime_type || "") ? "video" : "file", width: m.media_details?.width, height: m.media_details?.height }))
        .filter((m) => (ty === "all" || m.kind === ty) && (!q || m.file.includes(q))).slice(0, lim);
      return { site, items };
    }
    if (name === "space_upload_link") {
      return { site, url: `${baseUrl}/spacedrop.html?site=${encodeURIComponent(site)}`, how: "このアドレスを人に渡して、ファイルを上げてもらう。上げ終わったら space_list_media（新しい順）で media_id を見つける" };
    }
    if (name === "space_upload_media") {
      let buf, fname = String(args.file_name || "").replace(/[^\w.\-]+/g, "_").slice(-80), mime = "";
      // Google ドライブのファイル（ID か、ドライブのアドレス）。つないでいる人が kinbot に Google をつないだ本人なら、共有しなくても読める
      const dId = args.drive_file_id || ((String(args.url || "").match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=download&)?id=)([\w-]{10,})/) || [])[1]);
      if (dId && drive) {
        const f = await drive(req, dId); buf = f.buf; mime = f.mime || "";
        if (!fname) { const ext = (String(f.name || "").match(/\.([a-z0-9]{2,5})$/i) || [])[1] || ""; const base = String(f.name || "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, ""); fname = `${base && base.length >= 3 ? base.slice(0, 60) : `drive-${dId.slice(0, 8)}`}${ext ? `.${ext}` : ""}`; }   // 日本語の名前は上げるときに崩れるので、英数字だけにする
      } else if (args.data_base64) {
        buf = Buffer.from(String(args.data_base64).replace(/^data:[^,]+,/, ""), "base64"); if (!fname) throw new Error("data_base64 のときは file_name（例 banner.png）も入れてください");
      } else if (args.url) {
        let u; try { u = new URL(String(args.url)); } catch { throw new Error("url の形が違います"); }
        if (u.protocol !== "https:") throw new Error("url は https のアドレスにしてください");
        if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1|0\.)/i.test(u.hostname)) throw new Error("そのアドレスからは取れません");
        const dm = u.hostname === "drive.google.com" && (u.pathname.match(/\/file\/d\/([\w-]+)/) || [])[1]; if (dm) u = new URL(`https://drive.google.com/uc?export=download&id=${dm}`);
        const r = await fetch(u, { redirect: "follow" }); if (!r.ok) throw new Error(`ファイルを取れませんでした（${r.status}）`);
        const len = Number(r.headers.get("content-length") || 0); if (len > 20 * 1024 * 1024) throw new Error("20MB を超えるファイルは上げられません");
        buf = Buffer.from(await r.arrayBuffer()); mime = String(r.headers.get("content-type") || "").split(";")[0];
        if (!fname) fname = decodeURIComponent(u.pathname.split("/").pop() || "file").replace(/[^\w.\-]+/g, "_").slice(-80);
      } else throw new Error("url か data_base64 のどちらかを入れてください");
      if (buf.length > 20 * 1024 * 1024) throw new Error("20MB を超えるファイルは上げられません");
      if (!/\.[a-z0-9]{2,5}$/i.test(fname)) { const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" }[mime]; if (ext) fname += `.${ext}`; }
      if (!mime) mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", glb: "model/gltf-binary" }[(fname.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
      const r = await upload(req, site, buf, fname, mime);
      return { site, media_id: r.id, url: r.url, file: fname };
    }
    if (name === "space_add_hotspot") {
      const kind = String(args.kind || ""); if (!KINDS.includes(kind)) throw new Error(`kind は ${KINDS.join("・")} のどれかです`);
      const d = await data(req, site, true); const s = findScene(d, args.scene);
      const dir = dirToPos(s.rotate, args.yaw_right, args.pitch_up, args.distance ?? (kind === "move" ? 3 : 3));
      let position = dir.position, rotation = dir.rotation;
      if (kind === "move") { const p = vec(position); p[1] = -1.2; position = p.map(r3).join(" "); rotation = `0 ${dir.yawWorld} 0`; }   // 移動の丸は床に置く
      if (kind === "modal") rotation = `0 ${dir.yawWorld} 0`;
      const body = { site, scene: s.sceneId, sceneTitle: s.title, kind, position, rotation, name: args.name || "", btnText: String(args.label || "").replace(/\r/g, "") };
      let wh = null;
      if (kind === "image" || kind === "video" || kind === "glb") {
        if (!args.media_id) throw new Error("media_id（space_list_media・space_upload_media で分かる）を入れてください"); body.mediaId = Number(args.media_id);
        if (kind === "image") { const m = (await media(req, site, body.mediaId).catch(() => []))[0] || {}; const w = m?.media_details?.width, h = m?.media_details?.height; if (w && h) { body.w = w; body.h = h; wh = [w, h]; } }
      }
      if (kind === "modal") { body.modalText = String(args.modal_text || ""); body.youtube = String(args.youtube || ""); if (args.modal_media_id) { body.mediaId = Number(args.modal_media_id); const m = (await media(req, site, body.mediaId).catch(() => []))[0] || {}; body.mediaUrl = m?.source_url || ""; } }
      if (kind === "move") { if (!args.move_to) throw new Error("move_to（行き先の場面ID）を入れてください"); body.moveTo = findScene(d, args.move_to).sceneId; body.moveRotate = Number(args.move_rotate) || 0; }
      const r = await self("POST", "/api/space/hotspot/new", req, body);
      // 横幅を決めたとき・リンクを付けたときは、置いたあとに直す
      if (r.id && ((kind === "image" && Number(args.width) > 0) || args.click_link)) {
        const d2 = await data(req, site, true); const h = d2.hotspots.find((x) => x.id === r.id);
        if (h && kind === "image" && Number(args.width) > 0) await self("POST", `/api/space/hotspot/${r.id}/move`, req, { site, edits: [{ idx: 0, scale: [r3(Number(args.width) / 1.6), r3(Number(args.width) / 1.6), 1].join(" ") }] });
        if (args.click_link) await self("POST", `/api/space/hotspot/${r.id}/fields`, req, { site, acf: { click_link: String(args.click_link) } });
      }
      return { ok: true, hotspot_id: r.id, scene: s.sceneId, position, rotation, image_size: wh || undefined, note: "エディタ・本番の空間を読み直すと出ます。直すときは space_update_hotspot、隠すときは space_set_visible" };
    }
    if (name === "space_update_hotspot") {
      const d = await data(req, site, true); const h = findHot(d, args.hotspot_id); const s = d.scenes.find((x) => x.sceneId === h.acf?.["put-scene-id"]) || { rotate: 0 };
      const t = firstTag(h.html) || {}; const done = [];
      const edit = { idx: 0 };
      if (args.position) { const p = vec(args.position); if (!p) throw new Error("position は \"x y z\" の形で入れてください"); edit.position = p.map(r3).join(" "); }
      else if (args.yaw_right != null || args.pitch_up != null || args.distance != null) {
        const cur = posToDir(s.rotate, vec(t.position)) || { yaw_right: 0, pitch_up: 0, distance: 3 };
        const dir = dirToPos(s.rotate, args.yaw_right ?? cur.yaw_right, args.pitch_up ?? cur.pitch_up, args.distance ?? cur.distance);
        edit.position = dir.position; if (args.face_camera !== false && !args.rotation) args.face_camera = true;
      }
      if (args.rotation) { const p = vec(args.rotation); if (!p) throw new Error("rotation は \"x y z\" の形で入れてください"); edit.rotation = p.map(r3).join(" "); }
      else if (args.face_camera) {
        const p = vec(edit.position || t.position); if (p) { const dd = posToDir(s.rotate, p); const dir = dirToPos(s.rotate, dd.yaw_right, dd.pitch_up, dd.distance);
          edit.rotation = /cylinder|circle/.test(t.tag || "") ? `-90 ${dir.yawWorld} 0` : (/entity/.test(t.tag || "") ? `0 ${dir.yawWorld} 0` : dir.rotation); }
      }
      if (args.scale != null && args.scale !== "") { const v = typeof args.scale === "number" ? [args.scale, args.scale, args.scale] : vec(args.scale) || (Number(args.scale) ? [Number(args.scale), Number(args.scale), Number(args.scale)] : null); if (!v) throw new Error("scale は数字か \"x y z\" で入れてください"); edit.scale = v.map(r3).join(" "); }
      if (edit.position || edit.rotation || edit.scale) { await self("POST", `/api/space/hotspot/${h.id}/move`, req, { site, edits: [edit] }); done.push("位置・向き・大きさ"); }
      const acf = {}; const fb = { site };
      if (args.label != null) acf["btn-text"] = String(args.label).replace(/\r/g, "").replace(/\n/g, "\\n");
      if (args.click_link != null) acf.click_link = String(args.click_link);
      if (args.modal_html != null) acf["hotspot-edit"] = String(args.modal_html);
      if (args.move_to) acf["move-secne-id"] = findScene(d, args.move_to).sceneId;
      if (args.image_media_id) {
        const m = (await media(req, site, args.image_media_id).catch(() => []))[0] || {};
        if (!m?.source_url) throw new Error(`メディア ${args.image_media_id} が見つかりません`);
        acf["panel-img"] = m.source_url; fb.imgFrom = mediaUrlOf(h.acf?.["panel-img"]); fb.imgTo = m.source_url;
      }
      if (args.name) { const tp = (String(h.title).match(/^\[[^\]]+\]/) || [""])[0]; const sc = (String(h.title).match(/_[^_]+$/) || [""])[0]; fb.title = `${tp}${String(args.name).replace(/[\r\n<>]/g, "").slice(0, 60)}${sc}`; }
      if (Object.keys(acf).length || fb.title) { if (Object.keys(acf).length) fb.acf = acf; await self("POST", `/api/space/hotspot/${h.id}/fields`, req, fb); done.push(Object.keys(acf).map((k) => ({ "btn-text": "帯の文字", click_link: "リンク", "hotspot-edit": "窓の中身", "move-secne-id": "移動先", "panel-img": "画像" })[k]).concat(fb.title ? ["名前"] : []).join("・")); }
      if (!done.length) throw new Error("直す項目が入っていません");
      const d2 = await data(req, site, true); const h2 = d2.hotspots.find((x) => x.id === h.id);
      return { ok: true, hotspot_id: h.id, changed: done, now: h2 ? summary(h2, s) : undefined };
    }
    if (name === "space_set_visible") {
      const r = await self("POST", `/api/space/hotspot/${Number(args.hotspot_id)}/status`, req, { site, status: args.visible ? "publish" : "draft" });
      return { ok: true, hotspot_id: Number(args.hotspot_id), visible: !!args.visible, ...r };
    }
    if (name === "space_history") {
      const r = args.hotspot_id ? await self("GET", `/api/space/hotspot/${Number(args.hotspot_id)}/backups?site=${encodeURIComponent(site)}`, req) : await self("GET", `/api/space/backups?site=${encodeURIComponent(site)}`, req);
      return { site, items: (r.items || []).slice(0, 40).map((b) => ({ backup_id: b.id, hotspot_id: b.post_id ?? (Number(args.hotspot_id) || undefined), name: b.title, at: b.created_at, by: b.by_user })) };
    }
    if (name === "space_restore") {
      const r = await self("POST", `/api/space/backups/${Number(args.backup_id)}/restore`, req, { site });
      return { ok: true, ...r };
    }
    throw new Error(`知らない道具です：${name}`);
  };
}
