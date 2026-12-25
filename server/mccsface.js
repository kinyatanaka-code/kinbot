// CS管理：採用担当者の顔（2026-12-21 福井さん「MiiTel 録画の履歴から、相手の Zoom の顔だけ切り抜いて、CS管理の担当者の欄に顔を表示」）
//   サーバーには動画から絵を取り出す道具（ffmpeg など）が無く、足すと依存が増えるので、絵を取り出すのと切り抜くのは画面（ブラウザ）でやる。
//   流れ：①画面が録画（ドライブに置いた MiiTel の録画）から絵を3枚取る → ②ここで Gemini に「先方の人の顔の位置と Zoom の名前の札」を聞く
//         → ③画面がその位置で切り抜いて小さくし、ここへ保存する。顔の絵は1枚あたり数KBの JPEG（DB に文字で持つ）。
//   AI を呼ぶ回数が増える直しなので、既定では止めてある（MCCS_FACE_AI=1 で動く・1日 MCCS_FACE_AI_DAILY＝30本まで）。動かす前に田中さんの許可をもらう決まり。
//   同じ録画は1回だけ聞く（mc_cs_face_scans に印）。失敗したときは印を付けず、次に開いたときに聞き直せるようにする。

const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_faces (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, nkey TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', img TEXT NOT NULL,
     meeting_id TEXT NOT NULL DEFAULT '', meeting_at TIMESTAMPTZ, by_user TEXT NOT NULL DEFAULT '', ai BOOLEAN NOT NULL DEFAULT true, hidden BOOLEAN NOT NULL DEFAULT false,
     at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (aid, nkey))`,
  `CREATE TABLE IF NOT EXISTS mc_cs_face_scans (meeting_id TEXT PRIMARY KEY, aid TEXT NOT NULL, n INT NOT NULL DEFAULT 0, by_user TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now())`,
];
const faceAiOn = () => process.env.MCCS_FACE_AI === "1";
const faceAiDaily = () => Math.max(0, Math.min(200, parseInt(process.env.MCCS_FACE_AI_DAILY || "30", 10) || 0));   // 1日に AI が見る録画の上限
const FRAMES_MAX = 3;            // 1本の録画から見る絵の枚数（AI の料金をおさえる）
const FRAME_MAX_CHARS = 600000;  // 絵1枚の上限（data URL の文字数。画面で幅1280・画質0.72にして約150KB）
const IMG_MAX_CHARS = 40000;     // 保存する顔の絵の上限（画面で160×160にして数KB）

// 名前の札のそろえ方：全角半角・空白・敬称を落とす（同じ人を1枚にまとめる鍵）
export const faceKey = (s) => String(s || "").normalize("NFKC").replace(/[\s　・.,，、()（）]/g, "").replace(/(さん|様|さま|殿)$/, "").toLowerCase().slice(0, 60);
const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isJpeg = (s) => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(String(s || ""));

// AI の答えをそろえる：先方の人で、顔の箱（0〜1000 の [上, 左, 下, 右]）が正しいものだけ
export function faceParse(ans, nFrames) {
  let j = ans;
  if (typeof j === "string") { try { j = JSON.parse(j.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return []; } }
  const list = Array.isArray(j) ? j : j && Array.isArray(j.faces) ? j.faces : [];
  const out = [];
  for (const f of list.slice(0, 12)) {
    if (!f || f.side !== "customer") continue;
    const fr = Number(f.frame); const b = Array.isArray(f.box) ? f.box.map(Number) : [];
    if (!Number.isInteger(fr) || fr < 0 || fr >= nFrames) continue;
    if (b.length !== 4 || b.some((x) => !Number.isFinite(x) || x < 0 || x > 1000)) continue;
    const [y0, x0, y1, x1] = b;
    // 小さすぎる箱（名前の札・小さな窓の点）や、画面の大半を占める箱（画面共有など）は顔として使わない
    if (y1 - y0 < 30 || x1 - x0 < 20 || (y1 - y0) * (x1 - x0) > 700 * 700) continue;
    out.push({ frame: fr, box: [y0, x0, y1, x1], name: line(f.name, 40) });
  }
  // 同じ名前は、いちばん大きく写っている1つだけ（名前の無い人は1人ずつ）
  const best = new Map();
  for (const f of out) {
    const k = faceKey(f.name) || `#${best.size}`; const area = (f.box[2] - f.box[0]) * (f.box[3] - f.box[1]);
    const cur = best.get(k); if (!cur || cur.area < area) best.set(k, { ...f, area });
  }
  return [...best.values()].slice(0, 6).map(({ area, ...f }) => f);
}

const FACE_PROMPT = (company, staff, hint, n, who) => `これは Zoom のオンライン会議の録画から取った画面の絵です（${n}枚。0番から順に並んでいます）。
会議は、当社（株式会社ネオキャリア・MOCHICA の担当）と、お客様の会社「${company}」の打ち合わせです。
当社の人の名前の例：${staff.length ? staff.join("、") : "（分からない）"}
お客様の会社の人の名前の候補：${hint.length ? hint.join("、") : "（分からない）"}
この会議の参加者（MiiTel の記録。名前の札と同じ書き方のことが多い）：${who || "（分からない）"}

それぞれの絵で、カメラに顔がはっきり写っている人の窓を探し、次の JSON だけを返してください。
{"faces":[{"frame":絵の番号,"name":"窓の左下などに出ている名前の札の文字（読めなければ空）","side":"customer か staff か unknown","box":[顔の上,顔の左,顔の下,顔の右]}]}
- box は絵全体を 0〜1000 とした位置で、顔（髪とあごまで）だけを囲む。窓全体ではない。
- side：名前の札が当社の人なら staff、お客様の会社の人なら customer、決められなければ unknown。
- 画面共有のときは、横や上に小さく並ぶカメラの窓も探す。
- 顔が写っていない窓（名前だけ・頭文字・アイコン・画面共有の中の写真）は入れない。
- 同じ人が何枚にも写っていたら、顔がいちばん大きく正面を向いている1枚だけを入れる。`;

export function registerMcCsFace(app, deps) {
  const { P, guard, who, acctOf, isAdmin, titleHasCompany, likeWords, staffNames = async () => [] } = deps;
  const ask = deps.askVision || askVision;
  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  const used = async () => (await P().query(`SELECT count(*)::int AS n FROM mc_cs_face_scans WHERE n >= 0 AND at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`)).rows[0].n;

  // SF の取引先 ID → その会社の録画（会議に結びつけた SF の取引先。2026-12-21 福井さん「SF の取引先 ID でも当てるようにして」）。
  //   題名に会社名が無い会議（「〇〇様」だけ・担当の名前だけ）も拾うため。取引先 ID は文字起こしと同じ大きな列（payload）の中にあるので、
  //   会社を開くたびに表全体を読むと重い。表全体は30分に1回だけ読み、取引先ごとの一覧にして覚えておく（新しい録画は最大30分おくれて出る）
  const accTtl = deps.faceAccTtl ?? 30 * 60e3;
  const acc = { at: 0, map: new Map(), p: null };
  async function accBuild() {
    const rows = (await P().query(`SELECT id, title, participants, COALESCE(started_at, received_at) AS at, left(payload->'mt_cal'->'sf'->>'accountId', 15) AS a
      FROM mochica_miitel_events WHERE COALESCE(started_at, received_at) > now() - interval '730 days' AND payload ? 'mt_video'`)).rows;
    const m = new Map();
    for (const r of rows) { if (!r.a) continue; const l = m.get(r.a); if (l) l.push(r); else m.set(r.a, [r]); }
    acc.map = m; acc.at = Date.now();
  }
  async function byAccount(aid) {
    if (!/^001[0-9A-Za-z]{12}$/.test(aid)) return [];   // CSV にだけある会社（n:…）は SF の取引先が無い
    if (Date.now() - acc.at >= accTtl) {
      // 読み直しは1本だけ。失敗したら5分は前の一覧のまま（開くたびに重い読み直しをくり返さないため）
      acc.p ||= accBuild().catch((e) => { console.error("[mccsface]", String(e && e.message || e).slice(0, 200)); acc.at = Date.now() - accTtl + 5 * 60e3; }).finally(() => { acc.p = null; });
      // 待つのは数秒まで。間に合わなければ前の一覧（初めてなら題名で当てた分だけ）で返す
      await Promise.race([acc.p, new Promise((r) => setTimeout(r, 4000))]);
    }
    return acc.map.get(aid) || [];
  }

  // その会社の録画（録画がドライブにあるもの）。①題名に会社名が入っている会議（文字起こしの入った大きな列は、題名で絞ったあとの数件だけ読む）
  //   ②SF の取引先がその会社の会議。両方を合わせて新しい順
  async function videosOf(acct) {
    const words = likeWords(acct.name);
    const cand = !words.length ? [] : (await P().query(`SELECT id, title, participants, COALESCE(started_at, received_at) AS at FROM mochica_miitel_events
      WHERE COALESCE(started_at, received_at) > now() - interval '730 days' AND (${words.map((_, i) => `title ILIKE $${i + 1}`).join(" OR ")}) ORDER BY COALESCE(started_at, received_at) DESC LIMIT 30`,
      words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`)).catch(() => ({ rows: [] }))).rows.filter((m) => titleHasCompany(m.title, acct.name));
    const hv = !cand.length ? new Set() : new Set((await P().query(`SELECT id FROM mochica_miitel_events WHERE id = ANY($1::text[]) AND payload ? 'mt_video'`, [cand.map((m) => String(m.id))]).catch(() => ({ rows: [] }))).rows.map((r) => String(r.id)));
    const seen = new Set();
    const vids = [...cand.filter((m) => hv.has(String(m.id))), ...(await byAccount(acct.aid))]
      .filter((m) => { const k = String(m.id); if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 30);
    if (!vids.length) return [];
    const done = new Map((await P().query(`SELECT meeting_id, n FROM mc_cs_face_scans WHERE meeting_id = ANY($1::text[])`, [vids.map((m) => String(m.id))])).rows.map((r) => [r.meeting_id, r.n]));
    return vids.map((m) => ({ id: String(m.id), title: m.title || "", who: line(m.participants, 300), at: m.at, scanned: done.has(String(m.id)), n: done.get(String(m.id)) ?? null }));
  }

  // 会社の顔と、まだ AI が見ていない録画
  app.get("/api/mochica/cs/faces/:aid", guard(async (req, res) => {
    await ready();
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const [f, videos] = await Promise.all([
      P().query(`SELECT id, name, img, meeting_id, meeting_at, ai, at FROM mc_cs_faces WHERE aid=$1 AND NOT hidden ORDER BY meeting_at DESC NULLS LAST, id DESC LIMIT 30`, [acct.aid]),
      videosOf(acct),
    ]);
    const on = faceAiOn();
    res.json({ ok: true, faces: f.rows, videos: videos.slice(0, 10), ai: on, left: on ? Math.max(0, faceAiDaily() - (await used())) : 0 });
  }));

  // AI に顔の位置を聞く（画面が取った絵を受け取る）。答えは箱の位置だけ返し、切り抜きは画面でやる
  let busy = 0;
  app.post("/api/mochica/cs/faces/:aid/find", guard(async (req, res) => {
    await ready();
    if (!faceAiOn()) return res.status(403).json({ error: "録画から顔を探す AI はまだ止めてあります。動かすには管理者の設定（MCCS_FACE_AI=1）が要ります。" });
    if (busy >= 2) return res.status(409).json({ error: "いま別の人の分を探しています。少し待ってから開き直してください。" });
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const b = req.body || {}; const mid = line(b.meeting, 80);
    const frames = (Array.isArray(b.frames) ? b.frames : []).slice(0, FRAMES_MAX).filter((s) => isJpeg(s) && s.length <= FRAME_MAX_CHARS);
    if (!frames.length) return res.status(400).json({ error: "録画から絵を取れませんでした。録画を開き直してください。" });
    // その会社の録画かを確かめる（よその会社の顔を付けないため）
    const vids = await videosOf(acct); const v = vids.find((x) => x.id === mid);
    if (!v) return res.status(400).json({ error: "この会社の録画として見つかりませんでした。画面を読み直してください。" });
    if (v.scanned) return res.json({ ok: true, faces: [], already: true });
    if (faceAiDaily() - (await used()) <= 0) return res.status(429).json({ error: `今日 AI が見られる録画の上限（${faceAiDaily()}本）に達しました。明日また開いてください。` });
    const hint = (Array.isArray(b.hint) ? b.hint : []).map((x) => line(x, 30)).filter(Boolean).slice(0, 15);
    const staff = (await staffNames().catch(() => [])).map((x) => line(x, 20)).filter(Boolean).slice(0, 40);
    busy++;
    let r;
    try { r = await ask(FACE_PROMPT(line(acct.name, 60), staff, hint, frames.length, v.who), frames); }
    finally { busy--; }
    if (r.status !== 200) return res.status(502).json({ error: `AI が絵を読めませんでした（${r.status}）。少し待ってから開き直してください。` });
    const faces = faceParse(r.json, frames.length);
    await P().query(`INSERT INTO mc_cs_face_scans (meeting_id, aid, n, by_user) VALUES ($1,$2,$3,$4) ON CONFLICT (meeting_id) DO UPDATE SET n=EXCLUDED.n, at=now()`, [mid, acct.aid, faces.length, await who(req)]);
    res.json({ ok: true, faces, meetingAt: v.at });
  }));

  // 切り抜いた顔を保存する（同じ名前は新しい録画の顔に置きかえる。手で外した顔は、新しい録画で見つかってもよみがえらせない）
  app.post("/api/mochica/cs/faces/:aid", guard(async (req, res) => {
    await ready();
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const b = req.body || {}; const mid = line(b.meeting, 80); const at = Date.parse(b.meetingAt) ? new Date(b.meetingAt) : null;
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 6).filter((x) => x && isJpeg(x.img) && x.img.length <= IMG_MAX_CHARS);
    if (!items.length) return res.status(400).json({ error: "保存する顔がありません。" });
    const by = await who(req); let n = 0;
    for (const [i, x] of items.entries()) {
      const name = line(x.name, 40); const nkey = faceKey(name) || `m:${mid}:${i}`;
      const r = await P().query(`INSERT INTO mc_cs_faces (aid, nkey, name, img, meeting_id, meeting_at, by_user, ai) VALUES ($1,$2,$3,$4,$5,$6,$7,true)
        ON CONFLICT (aid, nkey) DO UPDATE SET img=EXCLUDED.img, name=EXCLUDED.name, meeting_id=EXCLUDED.meeting_id, meeting_at=EXCLUDED.meeting_at, by_user=EXCLUDED.by_user, at=now()
        WHERE NOT mc_cs_faces.hidden AND (mc_cs_faces.meeting_at IS NULL OR EXCLUDED.meeting_at IS NULL OR EXCLUDED.meeting_at >= mc_cs_faces.meeting_at)`,
        [acct.aid, nkey, name, x.img, mid, at, by]);
      n += r.rowCount || 0;
    }
    res.json({ ok: true, saved: n });
  }));

  // 違う人の顔・顔でないものを外す（消さずに隠す。同じ名前の顔は、このあと見つかっても出さない）
  app.post("/api/mochica/cs/faces/:aid/:id/hide", guard(async (req, res) => {
    await ready();
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "どの顔か分かりません。画面を読み直してください。" });
    const r = await P().query(`UPDATE mc_cs_faces SET hidden=true, by_user=$3, at=now() WHERE id=$1 AND aid=$2 AND NOT hidden`, [id, String(req.params.aid || ""), await who(req)]);
    res.json({ ok: true, hidden: r.rowCount || 0, admin: !!isAdmin(req) });
  }));
}

// Gemini に絵を見せて JSON で聞く（SHOBO の呼び出しとして、専用の鍵・モデル・月の上限の数えに乗る）。思考は使わない
export async function askVision(prompt, frames) {
  const { runAsShobo } = await import("./gemini_failover.js");
  const parts = [{ text: prompt }, ...frames.map((d) => ({ inline_data: { mime_type: "image/jpeg", data: String(d).replace(/^data:image\/jpeg;base64,/, "") } }))];
  const send = (gc) => runAsShobo(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY || "")}`, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", maxOutputTokens: 1200, temperature: 0, ...gc } }) }));
  let res = await send({ thinkingConfig: { thinkingBudget: 0 } });
  //   モデルによっては思考を0にできず 400 になるので、思考の指定なしで1回だけ聞き直す（思考の分は出力の枠を食うので広げる）
  if (res.status === 400) res = await send({ maxOutputTokens: 4096 });
  if (!res.ok) return { status: res.status, err: (await res.text().catch(() => "")).slice(0, 200) };
  const j = await res.json();
  const text = (((j.candidates || [])[0] || {}).content || {}).parts?.map((x) => x.text || "").join("") || "";
  let json = null; try { json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch {}
  return { status: 200, json };
}
