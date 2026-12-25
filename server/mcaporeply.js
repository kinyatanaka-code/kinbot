// MOCHICALL：アポのあとの案内メールへの先方の返信を、アポイントのタブで見る（2026-12-03 福井さん）
//   「アポ獲得後のメールに返信があった場合は MOCHICALL のアポイントメントタブで確認できるように」
//   「日程変更の場合はアポイントの日程を変更して、変更したことを FS に通知」「リスケになった場合は失注にして、リスケ失注にする」
//
// 進め方は福井さんが「ボタンで確定」を選んだ（2026-12-03）。kinbot は返信を見つけて、本文から
//   「日程変更（新しい日時が書いてある）」「リスケ（日程が決まっていない）」を見分けて札で出すだけ。日時を変える・失注にするのは人がボタンで決める。
//   ・読み違いで SF の商談を勝手に失注にしないため（SF の失注は現場の数字に効く）
//   ・AI も定期処理も使わない（返信を探すのはアポイントのタブを開いたときだけ。Gmail の API は無料）。費用は増えない
//
// 返信の探し方：案内メールはアポを取った人の Gmail から送っている（apo_flow.mail.sent。担当 FS は CC）。
//   その人の Gmail で「先方のアドレスから来たメール」か「案内メールの件名への返信」を、送った時刻より後で探す。
//   見つけた返信は mc_apo_replies に残す（同じメールを2回読まない・対応したかを残す）。同じ人の Gmail は3分に1回までしか見に行かない。
import { jstDay } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { dbPool } from "./db.js";
import { gmailSearchThreads, gmailGetThread, deleteCalendarEvent } from "./google.js";
import { describeOpportunity, updateOpportunity, postChatter } from "./salesforce.js";
import { notifyPerson } from "./mcchat.js";

const P = () => dbPool();
const SCAN_MS = 3 * 60e3;   // 同じ人の Gmail を見に行く間隔（何人が何度タブを開いても、これより多くは見に行かない）
// 案内メールの件名（server/mcapomail.js の APO_MAIL_SUBJECT「【ご案内】お打ち合わせ日程について（…）」）。先方が別のアドレスから返信したときも拾えるように
const SUBJECT_WORD = "お打ち合わせ日程について";
export const BOT_RE = /mailer-daemon|postmaster|no-?reply|donotreply/i;

export async function ensureMcApoReply(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_apo_replies (
    id SERIAL PRIMARY KEY, log_id INT NOT NULL, msg_id TEXT NOT NULL UNIQUE, thread_id TEXT, owner TEXT,
    from_addr TEXT, subject TEXT, body TEXT, at TIMESTAMPTZ, kind TEXT, cands JSONB,
    done TEXT, done_at TIMESTAMPTZ, done_by TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS mc_apo_replies_log ON mc_apo_replies(log_id)`);
}

// ---- 中身を読む（データベース・Gmail を使わない。dev/mcaporeply_check.mjs で確かめる）----
const z2h = (s) => String(s || "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .replace(/：/g, ":").replace(/／/g, "/").replace(/　/g, " ");
export const addrOf = (s) => { const m = String(s || "").match(/<([^>]+)>/); return (m ? m[1] : String(s || "")).trim().toLowerCase(); };
export const addrsOf = (s) => String(s || "").split(/[,;]/).map(addrOf).filter((x) => x.includes("@"));

// 返信の本文から、引用（前のメール）を外す。Gmail・Outlook の書き方と、HTML だけのメール（改行が無い）の両方
const QUOTE_INLINE = [
  /\s(On\s.{5,200}?wrote:)/i,
  /\s(\d{4}年\d{1,2}月\d{1,2}日[^\n]{0,80}?<?[\w.+-]+@[\w.-]+>?\s*(?:のメッセージ)?:)/,
  /\s(-{2,}\s*(?:Original Message|元のメッセージ|Forwarded message|転送されたメッセージ))/i,
];
const QUOTE_LINE = [/^>/, /^On\s.{5,200}wrote:?$/i, /^-{2,}\s*(Original Message|元のメッセージ|Forwarded message|転送)/i, /^_{8,}$/,
  /^\d{4}[年/]\d{1,2}[月/]\d{1,2}日?.{0,80}(@|wrote|書きました|:)\s*$/];
export function replyBody(body) {
  let s = String(body || "").replace(/\r\n?/g, "\n").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  if (!s.includes("\n")) for (const re of QUOTE_INLINE) { const m = re.exec(s); if (m) s = s.slice(0, m.index); }
  const out = [];
  const lines = s.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (QUOTE_LINE.some((re) => re.test(t))) break;
    // Gmail は「2026年12月3日(水) 10:15 山田太郎 <」と「a@b.com>:」の2行に分けることがある
    if (/^\d{4}年\d{1,2}月\d{1,2}日/.test(t) && /:\s*$/.test(String(lines[i + 1] || "").trim()) && /@/.test(lines[i + 1] || "")) break;
    // Outlook の見出し（差出人：…）は、本文を書いたあとに出てきたら引用の始まり
    if (out.some((x) => x.trim()) && /^(From|差出人|送信者|送信元)\s*[:：]/.test(t)) break;
    out.push(lines[i]);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 3000);
}

// 本文から日時の候補を拾う。base＝返信が来た時刻（年の補い・過去の日を外すため）、apoAt＝今のアポの日時（同じ日時の言い直しは外す）
//   「12月10日（水）14時」「12/10 14:00〜」「10日(水) 午後3時」「12月10日」（時刻なし）など。時刻が無いものは hasTime:false
//   時刻の 1〜7 時は午後とみなす（商談は朝8時より前に入らないため。「3時」は15時）
const DATE_RE = /(?:(\d{4})\s*[年/.-]\s*)?(\d{1,2})\s*[月/]\s*(\d{1,2})\s*日?|(?<![\d/月])(\d{1,2})\s*日\s*(?=[（(][月火水木金土日])/g;
const TIME_RE = /^\s*(?:[（(]\s*[月火水木金土日](?:曜日?)?\s*[)）])?\s*(?:の)?\s*(?:(午前|午後|AM|PM|am|pm)\s*)?(\d{1,2})\s*(?::\s*(\d{2})|時\s*(?:(\d{1,2})\s*分|(半))?)/;
export function findDates(text, { base = Date.now(), apoAt = null } = {}) {
  const s = z2h(text);
  const b = new Date(new Date(base).getTime() + 9 * 3600e3);   // 日本時間で年月日を見る
  const apo = apoAt ? new Date(apoAt).getTime() : NaN;
  const apoDay = Number.isFinite(apo) ? new Date(apo + 9 * 3600e3).toISOString().slice(0, 10) : "";
  const apoHm = Number.isFinite(apo) ? new Date(apo + 9 * 3600e3).toISOString().slice(11, 16) : "10:00";
  const out = [], seen = new Set();
  let m; DATE_RE.lastIndex = 0;
  while ((m = DATE_RE.exec(s)) && out.length < 8) {
    let y = m[1] ? +m[1] : b.getUTCFullYear(), mo, d;
    if (m[4]) { d = +m[4]; mo = b.getUTCMonth() + 1; if (d < b.getUTCDate()) mo += 1; if (mo > 12) { mo = 1; y += 1; } }
    else { mo = +m[2]; d = +m[3]; }
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
    // 年が書いていなければ、返信の日より30日以上前になる日は来年とみなす（12月の返信の「1月8日」）
    if (!m[1] && Date.UTC(y, mo - 1, d) < Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) - 30 * 86400e3) y += 1;
    const after = s.slice(DATE_RE.lastIndex, DATE_RE.lastIndex + 24);
    const t = TIME_RE.exec(after);
    let hm = "", hasTime = false, txt = m[0].trim();
    if (t) {
      let h = +t[2]; const mi = t[3] ? +t[3] : t[4] ? +t[4] : t[5] ? 30 : 0;
      if (/午後|pm/i.test(t[1] || "") && h < 12) h += 12; else if (!t[1] && h >= 1 && h <= 7) h += 12;
      if (h <= 23 && mi <= 59) { hm = `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`; hasTime = true; txt = `${txt}${after.slice(0, t.index + t[0].length)}`.replace(/\s+/g, " ").trim(); }
    }
    const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const at = new Date(`${day}T${hasTime ? hm : apoHm}:00+09:00`);
    if (isNaN(at) || new Date(at.getTime() + 9 * 3600e3).getUTCDate() !== d) continue;   // 2月30日など
    if (at.getTime() < new Date(base).getTime() - 12 * 3600e3) continue;   // 過ぎた日（前のメールの日付など）
    // 今のアポと同じ日時（「12月9日 9時のお打ち合わせですが」）は候補にしない。時刻の無い同じ日も
    if (Number.isFinite(apo) && (at.getTime() === apo || (!hasTime && day === apoDay))) continue;
    const key = at.toISOString(); if (seen.has(key)) continue; seen.add(key);
    out.push({ at: key, text: txt.slice(0, 40), hasTime });
  }
  return out.slice(0, 5);
}

// 返信の種類（札に出す見立て。決めるのは人）
//   change＝日程変更（新しい日時がある、または日程を変えたいと書いてある）／resched＝リスケ（延期・見送り・改めて連絡など、日時が無い）
//   auto＝自動返信（不在のお知らせなど）／other＝それ以外（承知しました・質問など）
export const RE_AUTO = /自動(応答|返信|送信)|不在(にしております|のため|期間|の(ご)?連絡)|out of (the )?office|auto(matic)?[- ]?reply/i;
const RE_RESCHED = /リスケ|延期|日程(を|の)?(再調整|調整し直|改め|白紙)|改めて(ご連絡|調整|日程|ご相談|お願い)|別(の)?日|後日(改めて|ご連絡)|落ち着(い|き)|白紙|一旦|いったん|見送|キャンセル|取りやめ|取り止め|中止|都合(が|により|で|上)?(悪|つかな|合わな|つきません)|伺えな|参加(でき|が難し)|出席(でき|が難し)|難しくな|対応(でき|が難し)/;
const RE_CHANGE = /(日程|日時|時間|お時間|時刻|開始|お打ち合わせ)(の|を)?(変更|調整|ずら)|変更(させて|して|いただ|をお願い|願え|可能|でき)|ずらし|(こちら|以下|下記)の(日程|日時|候補)|候補(日|を|の)|ご都合(は|が|いかが|よろしい)|いかがでしょうか|可能でしょうか/;
export function classifyReply({ subject = "", text = "", at = Date.now(), apoAt = null } = {}) {
  const t = z2h(text);
  if (RE_AUTO.test(`${subject}\n${t.slice(0, 400)}`)) return { kind: "auto", cands: [] };
  const cands = findDates(t, { base: at, apoAt });
  const ch = RE_CHANGE.test(t), rs = RE_RESCHED.test(t);
  if (cands.length && (ch || rs)) return { kind: "change", cands };
  if (rs) return { kind: "resched", cands: [] };
  if (ch) return { kind: "change", cands: [] };
  return { kind: "other", cands };
}

// Gmail のスレッド（gmailSearchThreads の形）から、アポごとの先方の返信を拾う。
//   targets：[{ logId, to: 先方のアドレス, sentAt: 案内を送った時刻(ms) }]、owner：探した Gmail の持ち主（＝送った人）
//   スレッドとアポの結びつけ：送った人が先方に送ったメール（宛先・CC に先方）か、先方から来たメールがあるスレッド。
//   返信＝送った人・同じ会社（同じドメイン）・自動の送り元以外から、案内を送ったあとに来たメール。同じ先方のアポが2つあれば、その前に送った新しいほう
export function matchThreads(threads, targets, owner) {
  const own = String(owner || "").toLowerCase(), dom = own.split("@")[1] || "";
  const byTo = new Map();
  for (const t of targets || []) { const k = String(t.to || "").toLowerCase(); if (!k) continue; if (!byTo.has(k)) byTo.set(k, []); byTo.get(k).push(t); }
  const out = [], seen = new Set();
  for (const th of threads || []) {
    const ms = (th.messages || []).map((m) => ({ ...m, f: addrOf(m.from), ts: Date.parse(m.date) }));
    const cand = new Set();
    for (const m of ms) {
      const keys = m.f === own ? [...addrsOf(m.to), ...addrsOf(m.cc)] : [m.f];
      for (const k of keys) for (const t of byTo.get(k) || []) cand.add(t);
    }
    if (!cand.size) continue;
    const cs = [...cand].sort((a, b) => b.sentAt - a.sentAt);
    for (const m of ms) {
      if (!m.id || seen.has(m.id) || !m.f || m.f === own || (dom && m.f.endsWith(`@${dom}`)) || BOT_RE.test(m.f) || !Number.isFinite(m.ts)) continue;
      const t = cs.find((x) => m.ts >= x.sentAt - 60e3);
      if (!t) continue;
      seen.add(m.id);
      out.push({ logId: t.logId, msgId: m.id, threadId: th.threadId, from: m.f, at: new Date(m.ts).toISOString(), snippet: m.snippet || "" });
    }
  }
  return out;
}

// ---- SF の商談をリスケ失注にする（DOC のホームの「リスケ失注」＝/api/salesforce/opportunity/:id/lose と同じ値）----
//   フェーズ：失注／失注理由（大）ニーズ・優先度不足／（中）初回商談リスケ（無ければ「リスケ」を含む値）／失注日・失注後次回アクション日：今日／理由詳細。
//   DOC と違い、商談の所有者は変えない（MOCHICA の商談の所有者は担当 FS。押したのがインターン生でも FS のまま）
export async function sfLoseResched(owner, oppId, { detail = "リスケ", note = "" } = {}) {
  const desc = await describeOpportunity(owner).catch(() => null);
  const all = (desc && desc.fields) || [];
  const fieldOf = (api) => all.find((f) => f.name === api) || null;
  const act = (f) => ((f && f.picklistValues) || []).filter((v) => v.active);
  const stages = act(fieldOf("StageName"));
  const st = stages.find((v) => /失注/.test(v.label || v.value)) || stages.find((v) => /closed\s*lost/i.test(v.label || v.value));
  if (!st) throw new Error("SF の商談のフェーズに「失注」が見つかりませんでした");
  const fields = { StageName: st.value };
  const pick = (api, ...res) => {
    const f = fieldOf(api); if (!f || !f.updateable) return;
    const vs = act(f);
    if (!vs.length) { fields[api] = res[0].source.replace(/^\^|\$$/g, ""); return; }
    for (const re of res) { const v = vs.find((x) => re.test(x.label || x.value)); if (v) { fields[api] = v.value; return; } }
  };
  pick("Loss_Reason__c", /^ニーズ・優先度不足$/);
  pick("Loss_Reason1__c", /^初回商談リスケ$/, /リスケ/);
  const today = jstDay();
  const put = (apis, labelRe, value, types) => {
    let f = null; for (const a of apis) { f = fieldOf(a); if (f) break; }
    if (!f) f = all.find((x) => x.updateable && labelRe.test(String(x.label || "")) && (!types || types.includes(x.type)));
    if (!f || !f.updateable || fields[f.name] !== undefined) return;
    if (f.type === "picklist") { const o = act(f).find((p) => (p.label || p.value) === value); if (o) fields[f.name] = o.value; return; }
    fields[f.name] = value;
  };
  put(["order_date__c"], /失注日/, today, ["date", "datetime"]);
  put(["LostOpp_nextactiondate__c"], /失注.*次回アクション日/, today, ["date", "datetime"]);
  put(["Loss_Reason_Detail__c", "LostOpp_reason_detail__c", "order_reason_detail__c"], /理由詳細/, detail, ["string", "textarea"]);
  await updateOpportunity(owner, oppId, fields);
  if (note) await postChatter(owner, oppId, `[kinbot] ${note}`).catch(() => {});
  return { stage: st.label || st.value, reason: [fields.Loss_Reason__c, fields.Loss_Reason1__c].filter(Boolean).join("／") };
}

// 返信を「対応した」にする（日程を変えた・リスケ失注にした・確認しただけ）。how が空なら未対応に戻す
export async function markReplyDone(id, logId, how, by) {
  const rid = parseInt(id, 10); if (!rid) return false;
  const r = await P().query(`UPDATE mc_apo_replies SET done=$3, done_at=CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, done_by=CASE WHEN $3::text IS NULL THEN NULL ELSE $4 END
    WHERE id=$1 AND log_id=$2`, [rid, logId, how || null, by || null]).catch(() => ({ rowCount: 0 }));
  return r.rowCount > 0;
}

export function registerMcApoReply(app, { guard, isAdmin, me, sfActor, sfLaunch, nameMap, dayText }) {
  // だれの Gmail をいつ見たか（3分）と、見ている途中のもの（同時に何人が開いても1回だけ見に行く）
  const lastScan = new Map(), running = new Map();
  const canSee = (req, g) => { const u = me(req); const f = g.apo_flow || {}; return String(g.caller || "").toLowerCase() === u || !!(f.fs && f.fs.email === u) || isAdmin(req); };

  // 1人の Gmail を見て、新しい返信を mc_apo_replies に入れる
  async function scanOwner(owner, targets) {
    const after = Math.floor((Math.min(...targets.map((t) => t.sentAt)) - 86400e3) / 1000);
    const tos = [...new Set(targets.map((t) => t.to))];
    const threads = [];
    // Gmail の検索の長さを抑えるため、先方のアドレスは20件ずつ
    for (let i = 0; i < tos.length; i += 20) {
      const ors = tos.slice(i, i + 20).map((a) => `from:${a}`).join(" ");
      const q = `after:${after} -in:sent -in:drafts -in:chats {${ors} subject:"${SUBJECT_WORD}"}`;
      threads.push(...await gmailSearchThreads(owner, q, 25));
    }
    const hits = matchThreads(threads, targets, owner);
    if (!hits.length) return 0;
    const known = new Set((await P().query(`SELECT msg_id FROM mc_apo_replies WHERE msg_id = ANY($1)`, [hits.map((h) => h.msgId)])).rows.map((r) => r.msg_id));
    const fresh = hits.filter((h) => !known.has(h.msgId));
    const full = new Map();   // スレッドの本文は、新しい返信があるスレッドだけ1回読む
    let n = 0;
    for (const h of fresh) {
      if (!full.has(h.threadId)) full.set(h.threadId, await gmailGetThread(owner, h.threadId).catch(() => null));
      const th = full.get(h.threadId);
      const msg = th && (th.messages || []).find((m) => m.id === h.msgId);
      const t = targets.find((x) => x.logId === h.logId);
      const subject = String((msg && msg.subject) || "").slice(0, 200);
      const text = replyBody(msg ? msg.body : "") || h.snippet;
      const c = classifyReply({ subject, text, at: Date.parse(h.at), apoAt: t && t.apoAt });
      const r = await P().query(`INSERT INTO mc_apo_replies (log_id, msg_id, thread_id, owner, from_addr, subject, body, at, kind, cands)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (msg_id) DO NOTHING`,
        [h.logId, h.msgId, h.threadId, owner, h.from, subject, text, h.at, c.kind, JSON.stringify(c.cands)]).catch((e) => { console.error("[mcaporeply] 返信を残せませんでした", e.message); return { rowCount: 0 }; });
      if (r.rowCount) { n++; console.log(`[mcaporeply] アポの案内メールに返信：記録 ${h.logId}（${c.kind}）${owner} の Gmail`); }
    }
    return n;
  }

  // 返信を探すアポ：案内メールを送ってあり、商談がまだ（前の日まで）・リスケ失注にしていないもの。送った Gmail ごとにまとめる
  async function scanFor(rows) {
    const now = Date.now(), byOwner = new Map();
    for (const g of rows) {
      const f = g.apo_flow || {}, m = f.mail || {};
      // 手で送って「対応済み」にしたもの（mail.manual。2026-12-03）は、いつ送ったか分からないので、アポを記録した時刻より後を探す
      if (!((m.ok && (m.sent || m.sentAt)) || m.manual) || !m.to || f.lost) continue;
      if (new Date(g.apo_at).getTime() < now - 86400e3) continue;
      const owner = String(m.from || m.owner || g.caller || "").toLowerCase(); if (!owner) continue;
      const sentAt = Date.parse((m.manual && !(m.sent || m.sentAt) ? g.created_at : m.sentAt || m.at) || g.created_at); if (!Number.isFinite(sentAt)) continue;
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push({ logId: g.id, to: String(m.to).toLowerCase(), sentAt, apoAt: g.apo_at });
    }
    const errs = [], jobs = [...byOwner.entries()];
    const whyOf = (e) => e.needScope ? "Gmail を読む許可がありません" : /未連携/.test(String(e.message)) ? "Google 連携がありません" : String(e.message || e).slice(0, 80);
    // 同時に見に行くのは4人まで（管理者が開くと全員分になるため）。見られなかった理由も3分覚えて、その間に開いた人にも出す
    for (let i = 0; i < jobs.length; i += 4) {
      await Promise.all(jobs.slice(i, i + 4).map(async ([owner, targets]) => {
        const st = lastScan.get(owner);
        if (!running.has(owner) && !(st && Date.now() - st.at < SCAN_MS)) {
          running.set(owner, scanOwner(owner, targets).then(() => lastScan.set(owner, { at: Date.now(), err: "" }),
            (e) => lastScan.set(owner, { at: Date.now(), err: whyOf(e) })).finally(() => running.delete(owner)));
        }
        if (running.has(owner)) await running.get(owner);
        const s2 = lastScan.get(owner); if (s2 && s2.err) errs.push({ owner, why: s2.err });
      }));
    }
    return errs;
  }

  // アポイントのタブが、アポの一覧を出したあとに呼ぶ（一覧は先に出し、返信はあとから差し込む。Gmail を待たせないため）
  app.get("/api/mccall/apo-replies", guard(async (req, res) => {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const p = [days]; let w = `NOT g.undone AND g.outcome='apo' AND g.apo_at >= now() - ($1::int * interval '1 day')`;
    if (!isAdmin(req)) { p.push(me(req)); w += ` AND (lower(g.caller)=$${p.length} OR g.apo_flow->'fs'->>'email'=$${p.length})`; }
    const rows = (await P().query(`SELECT g.id, g.caller, g.apo_at, g.apo_flow, g.created_at FROM mc_call_logs g WHERE ${w} ORDER BY g.apo_at LIMIT 500`, p)).rows;
    const errs = rows.length ? await scanFor(rows) : [];
    const ids = rows.map((g) => g.id);
    const [reps, names] = await Promise.all([
      ids.length ? P().query(`SELECT id, log_id, owner, from_addr, subject, body, at, kind, cands, done, done_at, done_by, thread_id FROM mc_apo_replies WHERE log_id = ANY($1) ORDER BY at`, [ids]).then((r) => r.rows) : [],
      nameMap().catch(() => new Map())]);
    const u = me(req);
    res.json({ ok: true, items: reps.map((r) => ({ id: r.id, logId: r.log_id, from: r.from_addr, subject: r.subject || "", text: r.body || "", at: r.at, kind: r.kind || "other",
      cands: Array.isArray(r.cands) ? r.cands : [], done: r.done || "", doneAt: r.done_at, doneBy: r.done_by ? names.get(r.done_by) || r.done_by : "",
      // Gmail で開くリンクは、その Gmail の持ち主にだけ出す（ほかの人の Gmail は開けないため）
      gmail: r.owner === u && r.thread_id ? `https://mail.google.com/mail/u/${encodeURIComponent(u)}/#all/${encodeURIComponent(r.thread_id)}` : "" })),
      errs: errs.map((e) => ({ who: names.get(e.owner) || e.owner, why: e.why })) });
  }));

  // 返信を「確認した」にする（日程にもリスケにも関係のない返信。how=""で未対応に戻す）
  app.post("/api/mccall/apo-replies/:id/done", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = (await P().query(`SELECT r.log_id, g.caller, g.apo_flow FROM mc_apo_replies r JOIN mc_call_logs g ON g.id=r.log_id WHERE r.id=$1`, [id])).rows[0];
    if (!r) return res.status(404).json({ error: "この返信は見つかりません。アポイントを開き直してください" });
    if (!canSee(req, r)) return res.status(403).json({ error: "対応済みにできるのは、アポを取った本人・担当の FS・管理者だけです" });
    const how = String((req.body && req.body.how) ?? "seen");
    await markReplyDone(id, r.log_id, ["seen", "change", "resched"].includes(how) ? how : null, me(req));
    res.json({ ok: true });
  }));

  // ===== リスケ失注（先方からリスケ＝日程が決まっていない、と返ってきたとき）=====
  //   1) SF：商談を失注に（理由はリスケ。sfLoseResched）。まだ立ち上げていなければ先に立ち上げる（30分後の自動の立ち上げと同じ）
  //      SF に断られたら、ほかは何も変えずに理由を返す（SF で手で失注にしてから skipSf で kinbot だけを変えられる）
  //   2) カレンダー：アポを取った人と FS の予定を消す（FS の時間を空ける。afterApo で作った予定だけ）
  //   3) 記録：apo_flow.lost に残す（アポを取った記録は消さない。アポの数はそのまま）
  //   4) FS に Chat（押したのが FS 本人なら送らない）
  //   押せるのは、アポを取った本人・担当の FS・管理者だけ。お客様には何も送らない
  app.post("/api/mccall/logs/:id/apo-lose", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    const g = (await P().query(`SELECT g.*, c.company, c.sf_lead_id, c.src AS lead_src FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [id])).rows[0];
    if (!g || g.undone || g.outcome !== "apo") return res.status(404).json({ error: "このアポの記録は見つからないか、取り消されています" });
    if (!canSee(req, g)) return res.status(403).json({ error: "リスケ失注にできるのは、アポを取った本人・担当の FS・管理者だけです" });
    const f = g.apo_flow || {};
    if (f.lost) return res.json({ ok: true, same: true, note: "このアポはもうリスケ失注にしてあります" });
    const u = me(req), names = await nameMap().catch(() => new Map());
    const byName = names.get(u) || u;
    const rep = b.replyId ? (await P().query(`SELECT id, at FROM mc_apo_replies WHERE id=$1 AND log_id=$2`, [parseInt(b.replyId, 10) || 0, id])).rows[0] : null;
    const why = rep ? "先方からのメールの返信で、リスケ（日程未定）のご連絡" : "リスケ（日程未定）";
    const warn = [];
    // 1) SF
    let sf = null;
    if (!b.skipSf && g.lead_src !== "cust") {
      let L = g.sf_launch || {};
      if (!(L.ok && L.oppId) && g.sf_lead_id && f.fs && f.fs.email) {
        L = await sfLaunch(id, { by: u }).catch((e) => ({ ok: false, reason: String(e.message || e).slice(0, 160) }));
        if (!(L.ok && L.oppId)) warn.push(`SF の商談を立ち上げられなかったので、SF は失注にしていません（${L.reason || "理由不明"}）。SF で手で失注にしてください`);
      } else if (!(L.ok && L.oppId)) warn.push("SF の商談がまだ無い（リードと結びついていない・担当 FS が未定）ので、SF は失注にしていません");
      if (L.ok && L.oppId) {
        try {
          const owner = await sfActor(req);
          const r = await sfLoseResched(owner, L.oppId, { detail: rep ? "リスケ（先方からのメールの返信）" : "リスケ", note: `MOCHICALL：${why}があり、${byName}さんがリスケ失注にしました` });
          sf = { ok: true, oppId: L.oppId, stage: r.stage, reason: r.reason, url: L.url || "" };
        } catch (e) {
          // SF に断られたら、ほかは変えない（予定を消してから SF だけ残ると、どこまで済んだか分からなくなるため）
          const msg = String((e && e.message) || e).slice(0, 300);
          console.warn(`[mcaporeply] リスケ失注：記録 ${id} の SF を失注にできず：${msg}`);
          return res.status(409).json({ error: `SF の商談を失注にできませんでした（${msg}）。SF で手で失注（リスケ）にしてから、もう一度「リスケ失注にする」を押して「SF は手で失注にした」を選んでください`, sfFailed: true, url: L.url || "" });
        }
      }
    }
    // 2) カレンダー
    const evs = {};
    for (const k of ["isEv", "fsEv"]) {
      const e = f[k]; if (!e || !e.ok || !e.id) continue;
      const who = k === "isEv" ? "アポを取った人" : `${(f.fs && f.fs.name) || "FS"}さん`;
      const ok = await deleteCalendarEvent(e.owner, e.id, e.cal).catch(() => false);
      if (ok) evs[k] = { ...e, ok: false, deleted: true };
      else warn.push(`${who}のカレンダーの予定を消せませんでした（カレンダーで消してください）`);
    }
    // 3) 記録（ほかのところと書き合いにならないよう、変える鍵だけを足す）
    const lost = { at: new Date().toISOString(), by: u, why: "リスケ失注", via: rep ? "reply" : "button", replyId: rep ? rep.id : null, sf: sf || (b.skipSf ? { manual: true } : null) };
    await P().query(`UPDATE mc_call_logs SET apo_flow = COALESCE(apo_flow,'{}'::jsonb) || $2::jsonb WHERE id=$1`, [id, JSON.stringify({ lost, ...evs })]);
    if (rep) await markReplyDone(rep.id, id, "resched", u);
    // 4) FS への知らせ
    let told = "";
    if (f.fs && f.fs.email && f.fs.email !== u) {
      const text = [`🔁 *アポがリスケ失注になりました（MOCHICALL）*`, `　${g.company || ""}　${g.apo_at ? `${dayText(g.apo_at)}〜` : ""}`,
        `${why}があり、${byName}さんがリスケ失注にしました。`,
        Object.keys(evs).length ? "カレンダーの商談予定は消しました。" : "",
        sf ? `SF の商談を失注（${sf.reason || "リスケ"}）にしました。${sf.url ? sf.url : ""}` : b.skipSf ? "SF の商談は手で失注にしてあります。" : "SF の商談は変えていません。",
        "日程が決まったら、もう一度アポとして記録してください。"].filter(Boolean).join("\n");
      const n = await notifyPerson(f.fs.email, text).catch(() => null);
      told = n && n.ok ? `${f.fs.name}さんに知らせました` : `${f.fs.name}さんに Chat で知らせられませんでした。直接伝えてください`;
    }
    console.log(`[mcaporeply] リスケ失注：記録 ${id} ${g.company || ""} by ${u} SF:${sf ? "失注" : b.skipSf ? "手で" : "-"} 予定を消した:${Object.keys(evs).length}`);
    res.json({ ok: true, sf, told, warn, note: `リスケ失注にしました${sf ? "（SF の商談も失注）" : ""}` });
  }));
}
