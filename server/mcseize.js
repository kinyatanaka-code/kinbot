// リスト管理の「残りの架け先」（2026-12-07 福井さん「かけるリストの件数と残りの架け先の件数が合わない」）
//   GET /api/mccall/callsplit（ログインした人）：メンバー別のカードの「かけるリスト」「残りの架け先」を人ごとに。
//   人の画面のかけるリストの内訳（server/db.js mcBalesStages の can・cant）と同じ式で数える（db.js mcBalesCallSplitAll）。
//   人が開いたときだけ数える（定期処理は足さない）。AI・有料の API は使わない
import { mcBalesCallSplitAll } from "./db.js";
import { balesMemo } from "./mcbalescache.js";

export function registerMcSeize(app, { guard, isAdmin }) {
  // メンバー別のカードの数（全員分を1回で。リスト管理の控えに入れ、割り振り・取り込みのあとは数え直す）
  app.get("/api/mccall/callsplit", guard(async (req, res) => {
    const d = await balesMemo("callsplit", () => mcBalesCallSplitAll());
    res.json({ ok: true, admin: !!isAdmin(req), items: d.items || [] });
  }));
}
