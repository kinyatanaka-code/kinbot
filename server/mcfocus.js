// 「架電中に意識すること」の帯の文言（2026-12-07 福井さん「現場の声：架電中意識することを常に真ん中の画面上部に」）
//   トークスクリプトの代わりに、架電画面の真ん中の列のいちばん上に出し続ける一言。文言は管理者が決める。
//   置き場所は既存の settings（JSON）の mcFocus = { text, by, at }。新しい表は作らない。
//   読むのは架電画面を開いたときの1回だけ（画面が覚える）、書くのは管理者が保存したときだけ。AI も外のサービスも呼ばない。
export const FOCUS_MAX_CHARS = 300;   // 長すぎると帯が画面を占めて邪魔になるため
export const FOCUS_MAX_LINES = 3;

// 入ってきた文言を整える。直せない（長すぎる・行が多すぎる）ときは error を返し、勝手に切り落とさない
export function cleanFocus(v) {
  const text = String(v ?? "").replace(/\r\n?/g, "\n").replace(/[ \t　]+$/gm, "").trim();
  if (text.length > FOCUS_MAX_CHARS) return { error: `長すぎます（${text.length}字）。${FOCUS_MAX_CHARS}字までにしてください。` };
  if (text.split("\n").length > FOCUS_MAX_LINES) return { error: `行が多すぎます。改行は${FOCUS_MAX_LINES}行までにしてください。` };
  return { text };
}

export function registerMcFocus(app, { guard, me, isAdmin, getSettings, saveSettings }) {
  // だれでも読める（かける人全員の画面に出すため）。変えた人・日時は管理者にだけ返す
  app.get("/api/mccall/focus", guard(async (req, res) => {
    const st = await getSettings().catch(() => ({})) || {};
    const f = st.mcFocus || {};
    const admin = !!isAdmin(req);
    res.json({ ok: true, admin, text: String(f.text || ""), ...(admin ? { by: f.by || "", at: f.at || null } : {}) });
  }));
  // 管理者だけが書き換える。空にすると帯ごと消える
  app.put("/api/mccall/focus", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "「架電中に意識すること」を変えられるのは、架電の管理者だけです。" });
    const c = cleanFocus(req.body ? req.body.text : "");
    if (c.error) return res.status(400).json({ error: c.error });
    const val = { text: c.text, by: me(req), at: new Date().toISOString() };
    await saveSettings({ mcFocus: val });
    res.json({ ok: true, text: val.text, by: val.by, at: val.at });
  }));
}
