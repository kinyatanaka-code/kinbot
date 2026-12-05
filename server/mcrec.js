// MOCHICALL：過去の架電の録音と文字起こしを見る（2026-11-29 福井さん「過去架電の録音と文字起こしを見れるように」）
//
//   録音は mcplay.js の recPump が記録と結びつけたもの（mc_call_logs.rec.recId）。
//   文字起こしは Zoom Phone が作ったものをそのまま読むだけで、AI は呼ばない（費用は増えない）。
//   一度読んだ文字起こしは mc_call_logs.transcript に残し、2回目からは Zoom を呼ばない。
//   Zoom のダウンロード先は rec.files に残す（録音一覧は期間で探すので、古い記録ほど探し直しが重くなるため）。
//   見られる人：管理者・かけた本人・「過去の履歴を見せない」にしていないリストの会社をかける人（これまでの表示と同じ）。
import { dbPool } from "./db.js";
import { zoomPhoneConfigured, zoomPhoneRecordings, zoomDownload } from "./zoomphone.js";
import { blindOn, recAllowed } from "./mcblind.js";

const P = () => dbPool();
const TR_V = 2;   // 文字起こしの控えの版。読み方を変えたら上げる（古い控えは Zoom から読み直す）
// 録音一覧に文字起こしの URL が無い通話も、Zoom Phone の文字起こしの API で読める（スキル zoom-phone-call-history と同じ）
const trApi = (recId) => `https://api.zoom.us/v2/phone/recording_transcript/download/${encodeURIComponent(recId)}`;
const day = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);   // 日本時間の日付

export async function ensureMcRec(q) {
  await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS transcript JSONB`);
}

// "00:01:02.345"・"01:02"・数（秒）を秒に
const secOf = (v) => {
  if (typeof v === "number") return v > 36000 ? v / 1000 : v;
  const m = String(v || "").trim().match(/^(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/);
  return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + parseFloat(m[3].replace(",", ".")) : null;
};
// 同じ人が続けて話した区切りを1行にまとめる（Zoom は数秒ごとに区切るので、1つの話が何行にも分かれて読みにくかった）。
//   頭出しは最初の区切りの時刻。長くなりすぎないよう400字で次の行へ
function joinSpeaker(lines) {
  const out = [];
  for (const x of lines) {
    const p = out[out.length - 1];
    if (p && p.who === x.who && p.text.length + x.text.length <= 400) p.text += (/[A-Za-z0-9]$/.test(p.text) && /^[A-Za-z0-9]/.test(x.text) ? " " : "") + x.text;   // 日本語はすき間なしでつなぐ
    else out.push({ ...x });
  }
  return out;
}
// Zoom の文字起こし（JSON の timeline、または WebVTT）を [{ who, text, t }] に
export function parseTranscript(buf) {
  const raw = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf || "");
  try {
    const j = JSON.parse(raw);
    const tl = j.timeline || j.recording_transcript || [];
    // JSON として読めたのに timeline が無い・空（中身の無い文字起こし・エラーの返事）のときは、JSON の文字をそのまま出さずに空にする
    //   （前は下の「1行ずつ」に落ちて、{"type":… のような文字が文字起こしとして出ていた）
    if (j && typeof j === "object") {
      if (!Array.isArray(tl)) return [];
      return joinSpeaker(tl.map((x) => ({ who: String((x.users && x.users[0] && x.users[0].username) || x.speaker || x.username || ""), text: String(x.text || x.raw_text || "").trim(), t: secOf(x.ts ?? x.start_time ?? x.start) }))
        .filter((x) => x.text));
    }
  } catch {}
  if (/^﻿?WEBVTT/.test(raw)) {
    const out = [];
    for (const block of raw.split(/\r?\n\r?\n/)) {
      const ls = block.split(/\r?\n/).filter(Boolean);
      const i = ls.findIndex((l) => l.includes("-->")); if (i < 0) continue;
      const t = secOf(ls[i].split("-->")[0]);
      const body = ls.slice(i + 1).join(" ").trim(); if (!body) continue;
      const m = body.match(/^([^:：]{1,40})[:：]\s*(.+)$/);
      out.push(m ? { who: m[1].trim(), text: m[2].trim(), t } : { who: "", text: body, t });
    }
    return joinSpeaker(out);
  }
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const m = l.match(/^([^:：]{1,40})[:：]\s*(.+)$/); return m ? { who: m[1], text: m[2], t: null } : { who: "", text: l, t: null }; });
}

// Zoom のダウンロード先（録音・文字起こし）。覚えていなければ、記録した日の前後1日の録音一覧から探して覚える
async function files(g) {
  const f = g.rec.files;
  if (f && (f.downloadUrl || f.transcriptUrl) && (f.transcriptUrl || Date.now() - new Date(f.at || 0).getTime() > 6 * 3600e3 || Date.now() - new Date(g.created_at).getTime() > 2 * 86400e3)) return f;
  if (!zoomPhoneConfigured()) return null;
  const at = new Date(g.created_at).getTime();
  const recs = await zoomPhoneRecordings({ from: day(at - 86400e3), to: day(Math.min(Date.now(), at + 86400e3)), max: 3000 });
  const r = recs.find((x) => x.id === g.rec.recId);
  if (!r) return null;
  const nf = { downloadUrl: r.downloadUrl, transcriptUrl: r.transcriptUrl, at: new Date().toISOString() };
  await P().query(`UPDATE mc_call_logs SET rec = rec || jsonb_build_object('files', $2::jsonb) WHERE id=$1`, [g.id, JSON.stringify(nf)]).catch(() => {});
  g.rec.files = nf;
  return nf;
}

// 文字起こしの行を返す（控えがあれば控え、無ければ Zoom から読んで控える）。{ lines, missing }。
//   missing＝Zoom に文字起こしが無い・読めなかった。日程打診の判定（mcsched.js）とこの画面の両方が使う
export async function transcriptLinesOf(g) {
  if (g.transcript && g.transcript.v === TR_V && Array.isArray(g.transcript.lines)) return { lines: g.transcript.lines, missing: false };
  if (!zoomPhoneConfigured() || !(g.rec && g.rec.recId)) return { lines: [], missing: true };
  // 録音一覧の URL → 文字起こしの API の順に読む。一覧に URL が無くても API では読めることが多い（前はここで「ありません」と出ていた）
  const f = await files(g).catch(() => null);
  let tr = null;
  for (const url of [f && f.transcriptUrl, trApi(g.rec.recId)].filter(Boolean)) {
    try { tr = await zoomDownload(url); if (tr.buf && tr.buf.length) break; tr = null; }
    catch (e) { if (!/ 404/.test(e.message)) console.error("[mcrec] 文字起こし", g.id, e.message); tr = null; }
  }
  if (!tr) return { lines: [], missing: true };
  const lines = parseTranscript(tr.buf).slice(0, 2000).map((x) => ({ who: x.who.slice(0, 60), text: x.text.slice(0, 2000), t: x.t == null ? null : Math.round(x.t * 10) / 10 }));
  if (lines.length) await P().query(`UPDATE mc_call_logs SET transcript=$2 WHERE id=$1`, [g.id, JSON.stringify({ v: TR_V, lines, at: new Date().toISOString() })]).catch(() => {});
  return { lines, missing: false };
}

export function registerMcRec(app, { guard, isAdmin, me, viewerOf = null }) {
  // その記録を見てよいか。見られないときは理由の文を返す
  //   過去の履歴を伏せるリストでは、伏せる相手にはかけた本人の分と、そのアポの担当 FS の分だけ（決まりは mcblind.js）
  async function load(req) {
    const g = (await P().query(`SELECT g.id, g.caller, g.created_at, g.rec, g.transcript, g.apo_flow->'fs'->>'email' AS fs_email, l.hide_history, l.hide_scope FROM mc_call_logs g
      JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=c.list_id WHERE g.id=$1 AND NOT g.undone`, [parseInt(req.params.id, 10) || 0])).rows[0];
    if (!g) return { why: "この記録は見つからないか、取り消されています" };
    const viewer = viewerOf ? await viewerOf(req) : { admin: isAdmin(req), intern: true };
    if (!recAllowed({ blind: blindOn(g, viewer), caller: g.caller, fsEmail: g.fs_email, u: me(req) })) return { why: "このリストは過去の履歴を見せない設定なので、ほかの人の録音は開けません" };
    if (!(g.rec && g.rec.recId)) return { g, why: g.rec && g.rec.status === "none" ? "この通話の録音は見つかりませんでした（Zoom Phone の録音が無い通話です）" : "録音はまだ結びついていません。記録してから5分ほどで聞けるようになります" };
    return { g };
  }
  const audioCache = new Map();   // 記録の番号 -> { buf, contentType }（最近の10件。再生の途中読み込みで何度も Zoom を呼ばないように）
  app.get("/api/mccall/logs/:id/audio", guard(async (req, res) => {
    const { g, why } = await load(req);
    if (why) return res.status(404).json({ error: why });
    let au = audioCache.get(g.id);
    if (!au) {
      const f = await files(g);
      if (!f || !f.downloadUrl) return res.status(404).json({ error: "Zoom に録音が見つかりませんでした（消えたか、Zoom Phone の連携が切れています）" });
      au = await zoomDownload(f.downloadUrl);
      audioCache.set(g.id, au);
      while (audioCache.size > 10) audioCache.delete(audioCache.keys().next().value);
    }
    const buf = au.buf, total = buf.length;
    const kind = /mp4|m4a/i.test(au.contentType) ? ["audio/mp4", "m4a"] : /wav/i.test(au.contentType) ? ["audio/wav", "wav"] : ["audio/mpeg", "mp3"];
    res.setHeader("Content-Type", kind[0]);
    if (req.query.download === "1") {
      const nm = String(req.query.name || `通話の録音_${g.id}`).replace(/[\\/:*?"<>|\r\n]+/g, "_").slice(0, 120);
      res.setHeader("Content-Disposition", `attachment; filename="recording.${kind[1]}"; filename*=UTF-8''${encodeURIComponent(`${nm}.${kind[1]}`)}`);
    }
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600");
    // ブラウザの再生は「途中から」を Range で取りに来る。応えないと早送り・文字起こしからの頭出しができない
    const m = String(req.headers.range || "").match(/bytes=(\d*)-(\d*)/);
    if (m && total) {
      const start = m[1] === "" ? Math.max(0, total - Number(m[2] || 0)) : Number(m[1]);
      const end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (!(start >= 0 && start < total && end >= start)) { res.setHeader("Content-Range", `bytes */${total}`); return res.status(416).end(); }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
      res.setHeader("Content-Length", String(end - start + 1));
      return res.end(buf.subarray(start, end + 1));
    }
    res.setHeader("Content-Length", String(total));
    res.end(buf);
  }));

  // 文字起こし。{ ok, lines:[{who,text,t}], duration, note }。読めないときも ok:true で note に理由（録音だけは聞けることがあるので）
  app.get("/api/mccall/logs/:id/transcript", guard(async (req, res) => {
    const { g, why } = await load(req);
    if (why) return res.json({ ok: false, error: why });
    const duration = g.rec.duration || null;
    if (g.transcript && g.transcript.v === TR_V && Array.isArray(g.transcript.lines)) return res.json({ ok: true, lines: g.transcript.lines, duration });
    if (!zoomPhoneConfigured()) return res.json({ ok: true, lines: [], duration, note: "Zoom Phone の連携が設定されていないので、文字起こしを読めません（録音も聞けません）" });
    const fresh = Date.now() - new Date(g.created_at).getTime() < 86400e3;
    const notYet = fresh ? "Zoom の文字起こしがまだできていません。少し時間をおいて開き直してください" : "この通話には Zoom の文字起こしがありません（録音だけ聞けます）";
    const { lines, missing } = await transcriptLinesOf(g);
    if (missing) return res.json({ ok: true, lines: [], duration, note: notYet });
    res.json({ ok: true, lines, duration, note: lines.length ? "" : "文字起こしの中身が空でした（ほとんど話していない通話です）" });
  }));
}
