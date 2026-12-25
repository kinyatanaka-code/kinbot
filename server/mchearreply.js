// MOCHICALL：ヒアリングのメールへの先方の返信を読んで、ヒアリング欄とアポの予定に書く（2026-12-15 福井さん）
//   「ヒヤリングメール返信来た時にアポカレンダーにヒヤリング内容を自動で埋めるような処理をしてください」（木村化工機 中川様の返信から）
//
// 流れ：
//   1. ヒアリングのメール（mc_hear_mails）を送った人の Gmail で、先方からの返信を探す（探し方はアポの案内メールの返信＝mcaporeply.js と同じ）
//   2. 返信の「→」の後ろの答えを項目ごとに読む（mchearing.js の parseHearReply。AI は使わない）
//   3. リードのヒアリング欄の「空いている項目」にだけ足す（電話で聞いた値を、メールの読み違いで上書きしないため）
//   4. そのリードのアポの予定（IS・FS のカレンダー）の本文の、空いている行にだけ書く（FS の書き足しを消さないため。fillCalHearing）
//   読んだ返信は mc_hear_replies に残し、同じメールを2回書かない。
//
// いつ動くか：10分ごとの自動は、スイッチ（設定 mcHearReplyAuto か 環境変数 MC_HEAR_REPLY_AUTO=1）を入れたときだけ。
//   Gmail・カレンダーの API は無料だが「自動で回る処理を増やす」に当たるので、田中さんの許可が出るまで既定はオフ（CLAUDE.md の決まり）。
//   管理者は POST /api/mccall/hear-replies/run で1回だけ手で回せる（スイッチと関係なく動く）。
import { dbPool, getSettings, saveSettings } from "./db.js";
import { gmailSearchThreads, gmailGetThread, getCalendarEventState, patchCalendarEvent } from "./google.js";
import { matchThreads, replyBody } from "./mcaporeply.js";
import { htmlText } from "./mccalfill.js";
import { parseHearReply, fillEmptyHearing, fillCalHearing } from "./mchearing.js";

const P = () => dbPool();
const SUBJECT_WORD = "ご面談に向けた事前のご質問";   // mchearing.js の HEAR_MAIL_SUBJECT の一部（先方が別のアドレスから返しても拾うため）
const LOOK_DAYS = 14;        // 送ってから何日までの返信を探すか
const EVERY_MS = 10 * 60e3;  // 自動で探す間隔

export async function ensureMcHearReply(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_hear_replies (
    id SERIAL PRIMARY KEY, hear_mail_id INT, lead_id INT, log_id INT, msg_id TEXT NOT NULL UNIQUE, owner TEXT,
    from_addr TEXT, at TIMESTAMPTZ, body TEXT, raw JSONB, put JSONB, cal JSONB, err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS mc_hear_replies_lead ON mc_hear_replies(lead_id)`);
}

const jstMd = (d) => { const j = new Date(new Date(d).getTime() + 9 * 3600e3); return `${j.getUTCMonth() + 1}/${j.getUTCDate()}`; };
const isHtml = (s) => /<br\s*\/?>|<\/?(p|div|span|b|i|u|a)\b/i.test(String(s || ""));

// アポの予定の本文に書く。予定が消されている・読めないときは飛ばす（理由を返す）
async function fillEvents(flow, arg, choices) {
  const out = [], seen = new Set();
  for (const [who, ev] of [["IS", flow && flow.isEv], ["FS", flow && flow.fsEv]]) {
    if (!ev || !ev.ok || !ev.id || !ev.owner) continue;
    const key = `${ev.owner}|${ev.cal || "primary"}|${ev.id}`; if (seen.has(key)) continue; seen.add(key);
    try {
      const cur = await getCalendarEventState(ev.owner, ev.id, ev.cal || "primary");
      if (!cur || cur.status === "cancelled") { out.push({ who, ok: false, why: "予定が見つからない（消された）" }); continue; }
      // 予定を Google の画面で直すと本文が HTML になる。先に文にしてから埋める（CLAUDE.md「カレンダー本文はHTML」）
      const base = isHtml(cur.description) ? htmlText(cur.description).replace(/[ \t]+\n/g, "\n") : cur.description;
      const next = fillCalHearing(base, arg, choices);
      if (next === cur.description || next === base) { out.push({ who, ok: true, same: true }); continue; }
      await patchCalendarEvent(ev.owner, ev.id, { description: next.slice(0, 8000) }, ev.cal || "primary");
      out.push({ who, ok: true });
    } catch (e) { out.push({ who, ok: false, why: String(e.message || e).slice(0, 120) }); }
  }
  return out;
}

// 1通の返信を書く。先に mc_hear_replies に入れて（msg_id で1回だけ）、そのあとヒアリング欄と予定へ
async function applyOne(m, hit, msg, choices) {
  const full = String((msg && msg.body) || hit.snippet || "");
  const { raw, h } = parseHearReply(full, Array.isArray(m.keys) ? m.keys : []);
  const body = replyBody(full) || hit.snippet || "";
  const ins = await P().query(`INSERT INTO mc_hear_replies (hear_mail_id, lead_id, msg_id, owner, from_addr, at, body, raw)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (msg_id) DO NOTHING RETURNING id`,
    [m.id, m.lead_id, hit.msgId, m.sender, hit.from, hit.at, body.slice(0, 3000), JSON.stringify(raw)]);
  if (!ins.rowCount) return null;
  const rid = ins.rows[0].id;
  try {
    // リードのヒアリング欄（空いている項目だけ）
    const lead = (await P().query(`SELECT hearing FROM mc_call_leads WHERE id=$1`, [m.lead_id])).rows[0];
    const lf = fillEmptyHearing(lead && lead.hearing, h);
    if (lf.put.length || (lead && lead.hearing && lead.hearing.byMail && !lf.h.byMail)) await P().query(`UPDATE mc_call_leads SET hearing=$2 WHERE id=$1`, [m.lead_id, JSON.stringify(lf.h)]);
    // これからの商談（前の日まで）のアポ。予定はアポの記録の hearing が先に使われるので、そちらも空いている項目だけ足す
    const g = (await P().query(`SELECT id, apo_flow, hearing, created_at FROM mc_call_logs
      WHERE lead_id=$1 AND outcome='apo' AND NOT undone AND apo_at >= now() - interval '1 day' ORDER BY apo_at DESC LIMIT 1`, [m.lead_id])).rows[0];
    let cal = [];
    if (g) {
      if (g.hearing && typeof g.hearing === "object") { const gf = fillEmptyHearing(g.hearing, h); if (gf.put.length || (g.hearing.byMail && !gf.h.byMail)) await P().query(`UPDATE mc_call_logs SET hearing=$2 WHERE id=$1`, [g.id, JSON.stringify(gf.h)]); }
      cal = await fillEvents(g.apo_flow || {}, { raw, h, at: g.created_at, got: jstMd(hit.at), body }, choices);
    }
    await P().query(`UPDATE mc_hear_replies SET log_id=$2, put=$3, cal=$4 WHERE id=$1`, [rid, g ? g.id : null, JSON.stringify(lf.put), JSON.stringify(cal)]);
    console.log(`[mchearreply] ヒアリングの返信を書いた：リード ${m.lead_id}（読めた ${Object.keys(raw).length} 項目・欄に足した ${lf.put.length}・予定 ${g ? cal.map((c) => `${c.who}${c.ok ? "○" : "×"}`).join(" ") || "なし" : "アポなし"}）`);
    return { leadId: m.lead_id, logId: g ? g.id : null, got: Object.keys(raw), put: lf.put, cal };
  } catch (e) {
    await P().query(`UPDATE mc_hear_replies SET err=$2 WHERE id=$1`, [rid, String(e.message || e).slice(0, 300)]).catch(() => {});
    console.error("[mchearreply] 返信を書けませんでした", e.message);
    return { leadId: m.lead_id, err: String(e.message || e).slice(0, 120) };
  }
}

// 送った人ごとに Gmail を見る
async function scanOwner(owner, mails, choices) {
  const targets = mails.map((m) => ({ logId: m.id, to: String(m.to_addr).toLowerCase(), sentAt: new Date(m.created_at).getTime() }));
  const after = Math.floor((Math.min(...targets.map((t) => t.sentAt)) - 86400e3) / 1000);
  const tos = [...new Set(targets.map((t) => t.to))], threads = [];
  for (let i = 0; i < tos.length; i += 20) {
    const ors = tos.slice(i, i + 20).map((a) => `from:${a}`).join(" ");
    threads.push(...await gmailSearchThreads(owner, `after:${after} -in:sent -in:drafts -in:chats {${ors} subject:"${SUBJECT_WORD}"}`, 25));
  }
  const hits = matchThreads(threads, targets, owner);
  if (!hits.length) return [];
  const known = new Set((await P().query(`SELECT msg_id FROM mc_hear_replies WHERE msg_id = ANY($1)`, [hits.map((h) => h.msgId)])).rows.map((r) => r.msg_id));
  const byId = new Map(mails.map((m) => [m.id, m])), full = new Map(), done = [];
  for (const hit of hits.filter((h) => !known.has(h.msgId))) {
    if (!full.has(hit.threadId)) full.set(hit.threadId, await gmailGetThread(owner, hit.threadId).catch(() => null));
    const th = full.get(hit.threadId);
    const r = await applyOne(byId.get(hit.logId), hit, th && (th.messages || []).find((x) => x.id === hit.msgId), choices);
    if (r) done.push(r);
  }
  return done;
}

let _running = null;
export async function scanHearReplies({ leadId = null, choices } = {}) {
  if (_running) return _running;
  _running = (async () => {
    const p = [LOOK_DAYS]; let w = `created_at >= now() - ($1::int * interval '1 day') AND to_addr LIKE '%@%' AND sender IS NOT NULL`;
    if (leadId) { p.push(leadId); w += ` AND lead_id=$2`; }
    const rows = (await P().query(`SELECT id, lead_id, sender, to_addr, keys, created_at FROM mc_hear_mails WHERE ${w} ORDER BY created_at`, p)).rows;
    const byOwner = new Map();
    for (const m of rows) { const o = String(m.sender).toLowerCase(); if (!byOwner.has(o)) byOwner.set(o, []); byOwner.get(o).push(m); }
    const done = [], errs = [];
    for (const [owner, ms] of byOwner) {
      try { done.push(...await scanOwner(owner, ms, choices)); }
      catch (e) { errs.push({ owner, why: e.needScope ? "Gmail を読む許可がありません" : /未連携/.test(String(e.message)) ? "Google 連携がありません" : String(e.message || e).slice(0, 80) }); }
    }
    return { mails: rows.length, owners: byOwner.size, done, errs };
  })().finally(() => { _running = null; });
  return _running;
}

export const hearReplyAutoOn = async () => process.env.MC_HEAR_REPLY_AUTO === "1" || (await getSettings().catch(() => ({}))).mcHearReplyAuto === true;

export function registerMcHearReply(app, { guard, isAdmin, me, choices }) {
  // 10分ごと（スイッチが入っているときだけ。既定はオフ）
  const t = setInterval(async () => {
    try { if (await hearReplyAutoOn()) { const r = await scanHearReplies({ choices }); if (r.done.length || r.errs.length) console.log(`[mchearreply] 自動：書いた ${r.done.length} 通・見られなかった人 ${r.errs.length}`); } }
    catch (e) { console.error("[mchearreply] 自動で探せませんでした", e.message); }
  }, EVERY_MS);
  if (t.unref) t.unref();

  // 管理者が1回だけ手で回す（leadId で1社に絞れる）
  app.post("/api/mccall/hear-replies/run", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが動かせます" });
    const leadId = parseInt((req.body || {}).leadId, 10) || null;
    // redo：1社に絞ったときだけ、読んだ印を消して書き直す（読み方を直したあと、予定の「■メールでの回答」を置きかえるため）
    if (leadId && (req.body || {}).redo) await P().query(`DELETE FROM mc_hear_replies WHERE lead_id=$1`, [leadId]);
    res.json({ ok: true, ...(await scanHearReplies({ leadId, choices })) });
  }));
  // 自動のスイッチ（田中さんの許可が出てから入れる）と、最近読んだ返信
  app.get("/api/mccall/hear-replies", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが見られます" });
    const rows = (await P().query(`SELECT r.id, r.lead_id, c.company, r.log_id, r.from_addr, r.at, r.raw, r.put, r.cal, r.err
      FROM mc_hear_replies r LEFT JOIN mc_call_leads c ON c.id=r.lead_id ORDER BY r.id DESC LIMIT 50`)).rows;
    res.json({ ok: true, auto: await hearReplyAutoOn(), items: rows });
  }));
  app.post("/api/mccall/hear-replies/auto", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが切り替えられます" });
    await saveSettings({ mcHearReplyAuto: !!(req.body || {}).on });
    console.log(`[mchearreply] 自動のスイッチ：${(req.body || {}).on ? "オン" : "オフ"}（${me(req)}）`);
    res.json({ ok: true, auto: await hearReplyAutoOn() });
  }));
}
