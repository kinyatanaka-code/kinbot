// MOCHICALL：日程打診を通話の中身（Zoom Phone の文字起こし）から判定する（2026-12-06 福井さん「インサイドの日程打診の数字が明らかにおかしい。通話内容から精緻に」）
//
// なぜ：これまでの日程打診は架電メモの言葉（「打診」「候補日」「ご都合」など）で数えていた。
//   インターンのメモは「女性の担当者／新しいのは考えてない」のように断りの中身しか書かず、打診したかはほぼ書かれない。
//   そのため日程打診はアポを取れた電話とほぼ同じ数になり、実際に打診した数とかけ離れていた。
//
// どうする：担当者と話せた MOCHICALL の記録（reach='person'）で、録音が結びついたもの（rec.recId）の文字起こしを読み、
//   社内の文字起こしを Ollama（ローカル）だけで判定し、mc_call_logs.rec.sched に残す。
//   インサイドの数（mccallana.js の classifyLog）は rec.sched があればそれを使い、無い記録だけメモの言葉で数える。
//   アポ獲得の記録は打診したに決まっているので AI を呼ばない。
//
// 費用：担当者と話せた電話だけ（1日 40件ほど）・文字起こしの文字だけを送る（音声は送らない）。
//
// 断り・切り返し（2026-12-15 福井さん「ダッシュボードのインサイドに断りから切り返した回数を」）：
//   同じ1回の判定で「相手が断ったか（refused）」「そのあと架電者が切り返して会話を続けたか（rebut）」も返させる。
//   AI を呼ぶ回数は増やさない（返事が少し長くなるだけ）。SCHED_V は上げない＝これまでに判定した通話は読み直さず、
//   2026-12-15 以降に判定した通話から数える（過去分の読み直しは AI の費用が増えるので、許可をもらってから）。
//   アポの記録は AI を呼ばないので断り・切り返しは分からない（数えない）。
import { dbPool } from "./db.js";
import { transcriptLinesOf } from "./mcrec.js";
import { callMochicaAI, mochicaAiStatus } from "./mcai_router.js";

const P = () => dbPool();
export const SCHED_V = 1;   // 判定の決まりを変えたら上げる（古い判定は読み直す）
const BACK_DAYS = 60;       // さかのぼって判定する日数
const MAX_TRIES = 4;        // 文字起こしがまだ無い・AI が失敗したときに読み直す回数

const SYS = `あなたはテレアポの通話を確認する係です。架電者は採用管理システム「MOCHICA」（ネオキャリア）の営業で、相手は企業の採用担当者です。
文字起こしを読み、架電者が「日程打診」をしたかを判定します。

日程打診＝架電者が、商談・オンラインでの説明・打ち合わせの場を設けるために、日程を相手に持ちかけたこと。たとえば
- 具体的な候補日時を出した（「来週の火曜14時はいかがですか」「12日か13日で」）
- 相手の都合のよい日時を聞いた（「ご都合のよい日はございますか」「30分ほどお時間いただけませんか」）
- 相手が日程を出し、架電者がそれに応じて日時を詰めた
相手が断っても、架電者が持ちかけていれば true。

日程打診ではないもの（false）：
- かけ直しのための時間を聞いた（「何時頃お戻りですか」「いつ頃お電話すればよいですか」「また来月お電話します」）
- 資料を送る・メールを送るだけの話
- サービスの説明やヒアリングだけで、会う・説明の場を設ける話に入っていない
- 受付・自動音声だけで担当者と話していない

文字起こしは音声認識なので誤字が多い。言い回しより中身で判断する。
あわせて「断り」と「切り返し」も判定します。
refused＝相手（採用担当者）が、提案・話の続き・打ち合わせを断る言葉を言った（「今は必要ない」「他社を使っている」「予算がない」「結構です」「営業はお断り」など）。
rebut＝refused が true のとき、そのあと架電者が引き下がらずに言葉を返し（質問・言い換え・事例や利点の説明など）、相手との会話が続いた。
  架電者が「承知しました、失礼します」とすぐ切った・相手が一方的に切った・同じ断りを繰り返されてすぐ終わった、は false。
  refused が false なら rebut も false。

JSON だけを返す：{"asked": true または false, "quote": "根拠にした架電者の発言（40字以内。false なら空）", "refused": true または false, "rebut": true または false, "rebutQuote": "切り返した架電者の発言（40字以内。rebut が false なら空）"}`;

// 文字起こしの行 → AI に渡す文（長すぎる通話は頭と終わりを残す。打診はふつう後半に出るので、終わりを多めに）
export function transcriptText(lines) {
  const s = (lines || []).map((x) => `${x.who || "話者"}：${x.text || ""}`).join("\n");
  return s.length <= 9000 ? s : s.slice(0, 2500) + "\n…（途中略）…\n" + s.slice(-6500);
}
// AI の返事 → { asked, quote }。読めなければ null
export function parseSchedAnswer(out) {
  let o = null;
  if (out && typeof out === "object") o = out;
  else { const t = String(out || ""); const a = t.indexOf("{"), b = t.lastIndexOf("}"); if (a >= 0 && b > a) { try { o = JSON.parse(t.slice(a, b + 1)); } catch {} } }
  if (!o) return null;
  const v = o.asked;
  const asked = v === true || v === "true" ? true : v === false || v === "false" ? false : null;
  if (asked === null) return null;
  // 断り・切り返し（2026-12-15 足した）。読めなければ null のまま残し、数えない（打診の判定は生かす）
  const tf = (x) => x === true || x === "true" ? true : x === false || x === "false" ? false : null;
  const refused = tf(o.refused), rebut = refused === false ? false : tf(o.rebut);
  return { asked, quote: asked ? String(o.quote || "").trim().slice(0, 80) : "", refused, rebut, rebutQuote: rebut ? String(o.rebutQuote || "").trim().slice(0, 80) : "" };
}

export async function judgeSchedule(lines) {
  const text = transcriptText(lines);
  // ほとんど話していない通話（数十字）は打診のしようがない
  if (text.replace(/^[^：]*：/gm, "").replace(/\s/g, "").length < 40) return { asked: false, quote: "", refused: false, rebut: false, short: true };
  const out = await callMochicaAI(SYS, `文字起こし：\n"""\n${text}\n"""`, { classification: "internal", maxTokens: 300, json: true });
  const parsed = parseSchedAnswer(out.text);
  return parsed ? { ...parsed, provider: out.provider, model: out.model } : null;
}

const save = (id, sched) => P().query(`UPDATE mc_call_logs SET rec = rec || jsonb_build_object('sched', $2::jsonb) WHERE id=$1`, [id, JSON.stringify({ v: SCHED_V, at: new Date().toISOString(), ...sched })]);
const later = (g, why) => {
  const tries = (Number(g.rec && g.rec.sched && g.rec.sched.tries) || 0) + 1;
  // 読み直しの回数を使い切ったら「判定できない」で終わり（メモの言葉で数える側に戻る）
  return save(g.id, { asked: null, why, tries, next: new Date(Date.now() + tries * 30 * 60e3).toISOString(), done: tries >= MAX_TRIES });
};

import { busyFlag } from "./mclock.js";   // 二重に走らせない印の部品（server/mclock.js）。前の手書きの印と同じ動き
const _lock = busyFlag();
export const schedState = { judged: 0, at: null, lastErr: "" };
export async function schedPump({ limit = 15 } = {}) {
  if (!mochicaAiStatus().localConfigured) {
    schedState.lastErr = "Ollama の接続先（MCCALL_OLLAMA_URL・MCCALL_OLLAMA_MODEL）が未設定です";
    return;
  }
  if (schedState.lastErr.startsWith("Ollama の接続先")) schedState.lastErr = "";
  if (_lock.busy || !P()) return; _lock.enter();
  try {
    const rows = (await P().query(`SELECT id, outcome, created_at, rec, transcript FROM mc_call_logs
      WHERE reach='person' AND NOT undone AND rec ? 'recId'
        AND created_at > now() - interval '${BACK_DAYS} days' AND created_at < now() - interval '5 minutes'
        AND (NOT (rec ? 'sched') OR COALESCE(rec->'sched'->>'v','') <> '${SCHED_V}'
             OR (rec->'sched'->>'asked' IS NULL AND COALESCE(rec->'sched'->>'done','') <> 'true' AND COALESCE((rec->'sched'->>'next')::timestamptz, '-infinity') < now()))
      ORDER BY created_at DESC LIMIT $1`, [limit])).rows;
    for (const g of rows) {
      if (g.outcome === "apo") { await save(g.id, { asked: true, quote: "", by: "apo" }); continue; }
      const { lines, missing } = await transcriptLinesOf(g).catch(() => ({ lines: [], missing: true }));
      if (missing) { await later(g, "文字起こしなし"); continue; }
      let r = null;
      try { r = await judgeSchedule(lines); } catch (e) { schedState.lastErr = e.message; }
      if (!r) { await later(g, "判定に失敗"); continue; }
      await save(g.id, { asked: r.asked, quote: r.quote, refused: r.refused, rebut: r.rebut, rebutQuote: r.rebutQuote,
        by: "transcript", provider: r.provider, model: r.model });
      schedState.judged++; schedState.at = new Date().toISOString();
    }
  } catch (e) { schedState.lastErr = e.message; console.error("[mcsched]", e.message); }
  finally { _lock.leave(); }
}
