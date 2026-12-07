// MOCHICALL：担当者の印象をワンタップで残す（2026-12-01 福井さん・第6段「担当者の印象」）
//
// なぜ：担当者と話したときの手ごたえ（好意的だった・話しやすかった・決裁に近い人だった）は、メモに書かれないと次の人に伝わらない。
//   次にかける人は話し方を選べず、アポを渡された FS は「どんな相手か」を知らずに商談に入っていた。
//   入力を増やさないよう、担当者と話せたときだけ・任意・押すだけにする（押さなくても記録できる。数字キーも使わない）。
//
// 持ち方：架電の記録（mc_call_logs.imp）に付ける。会社ごとの「今の印象」は、いちばん新しい印象の付いた記録を読む（置き場所を2つにしない）。
//   kincall の先方担当者の印象（contact_impressions）とは別に持つ（kincall にはふれない）。
// 見せる先：次にかける人（架電画面の「前回」の下）・FS（アポの予定の説明・Chat の知らせ・アポイントの一覧）。
//   過去の履歴を伏せるリストでは、伏せる相手には自分が付けた印象だけを出す（mcblind.js）。
import { dbPool } from "./db.js";

const P = () => dbPool();
// 選べる値（画面のボタンもこの順）。印象だけを先に出し、話しやすさ・決裁への近さは「くわしく」を開いたときに出す
export const IMP = {
  mood: { label: "印象", opts: ["好意的", "普通", "否定的"] },
  ease: { label: "話しやすさ", opts: ["話しやすい", "普通", "話しにくい"] },
  power: { label: "決裁への近さ", opts: ["決裁者", "決裁に近い", "担当者", "分からない"] },
};
export const IMP_KEYS = Object.keys(IMP);
export const NOTE_MAX = 200;   // 印象の文章の上限（画面の maxlength と同じ）

export async function ensureImp(q) {
  await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS imp JSONB`);
}
// 画面から来た値を、選べる値だけにそろえる。1つも無ければ null（付けない）
export function cleanImp(v, { person = "" } = {}) {
  if (!v || typeof v !== "object") return null;
  const o = {};
  for (const k of IMP_KEYS) { const s = String(v[k] ?? "").trim(); if (IMP[k].opts.includes(s)) o[k] = s; }
  // 文章の印象（2026-12-07 現場の声「担当者の印象をテキストで定性で書き込めるように」）。押す選択肢と両方使える。
  //   改行・連続した空白は1つの空白にし、200字で切る（長文で画面や通知があふれないように）。空なら何も残さない
  const note = String(v.note ?? "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);
  if (note) o.note = note;
  if (!Object.keys(o).length) return null;
  const p =String(person || v.person || "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 40);
  if (p) o.person = p;
  return o;
}
// 1行の文（「好意的・話しやすい・決裁に近い」）。話しやすさ・決裁の「普通」「分からない」は情報にならないので出さない
export function impText(imp) {
  if (!imp) return "";
  return [imp.mood && `印象 ${imp.mood}`, imp.ease && imp.ease !== "普通" ? imp.ease : "", imp.power && imp.power !== "分からない" ? (imp.power === "担当者" ? "決裁者ではない（担当者）" : imp.power) : ""].filter(Boolean).join("・");
}
// この会社のいちばん新しい印象。onlyBy：伏せる相手には自分が付けたものだけ
export async function latestImp(leadId, { onlyBy = "" } = {}) {
  const p = [leadId]; let w = "lead_id=$1 AND NOT undone AND imp IS NOT NULL";
  if (onlyBy) { p.push(String(onlyBy).toLowerCase()); w += ` AND lower(caller)=$${p.length}`; }
  const r = (await P().query(`SELECT id, caller, created_at, imp FROM mc_call_logs WHERE ${w} ORDER BY created_at DESC LIMIT 1`, p).catch(() => ({ rows: [] }))).rows[0];
  return r ? { ...r.imp, text: impText(r.imp), logId: r.id, by: String(r.caller || "").toLowerCase(), at: r.created_at } : null;
}

export function registerMcImp(app, { guard, isAdmin, me }) {
  // 記録のあとから印象を付ける・直す・外す（かけた本人か管理者）。記録のときに押し忘れても、「これまで」から付けられる
  app.post("/api/mccall/logs/:id/imp", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const g = (await P().query(`SELECT g.id, g.caller, g.reach, g.imp, g.gate, g.hearing, c.person FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1 AND NOT g.undone`, [id])).rows[0];
    if (!g) return res.status(404).json({ error: "この記録は見つからないか、取り消されています" });
    if (String(g.caller || "").toLowerCase() !== me(req) && !isAdmin(req)) return res.status(403).json({ error: "印象を付けられるのは、かけた本人か管理者だけです" });
    if (g.reach !== "person") return res.status(400).json({ error: "担当者と話せた記録にだけ付けられます" });
    const person = (g.hearing && g.hearing.name) || (g.gate && g.gate.name) || g.person || "";
    const imp = cleanImp((req.body || {}).imp, { person });
    await P().query(`UPDATE mc_call_logs SET imp=$2 WHERE id=$1`, [id, imp]);
    res.json({ ok: true, imp, text: impText(imp) });
  }));
}
