// メール一斉配信で送ったメールへの「先方の返信」を、決まった規則だけで判定して、会社の履歴と配信の結果に出す（2026-12-26 福井さん）
//
// なぜ作ったか：
//   一斉配信は送りっぱなしでは、返信・配信停止の希望・届かなかった宛先が人の目に入らない（法令上の「二度と送らない」も守れない）。
//   ASUMO の受信取込の考え方（送った記録に返信を結びつける・配信停止の言葉を読む・不達の知らせを宛先に結びつける）だけを持ってきた。
//   返信の探し方・引用の外し方は、すでにあるアポの案内メールの返信読み取り（server/mcaporeply.js の matchThreads・replyBody）をそのまま使い、
//   配信停止の言葉の判定は server/mcbulkcore.js の detectOptOut を使う。二重には作らない。
//
// 決まり：
//   ・判定は「返信あり／配信停止の希望／届かなかった（不達）／自動応答」だけ。AI も有料の API も使わない。決まった言葉と形だけで決める。
//   ・規則で決めきれない返信は「返信あり」として人が見る。配信停止かどうか迷うものは「確認待ち」にして、人が確かめるまで次の送信から外す（取りこぼしは法令違反、取りすぎは戻せる）。
//   ・自動応答（不在・自動返信）は返信に数えない。
//   ・読むのは「一斉配信で送ったメールのスレッド」と「その不達の知らせ」だけ。ほかの受信メールの本文は読まない・保存しない。
//       - 返信：送った記録に控えた Gmail のスレッド番号と一致するスレッドだけ、全文を読む（検索は宛先で絞るが、スレッド番号が合わないものは捨てる）
//       - 不達：「mailer-daemon・postmaster から来て、本文にこの配信の宛先が書いてあるもの」だけを読む。宛先が合わなければ何も残さない
//   ・Gmail の API は無料。自動で回すのは、スイッチ（設定 mcBulkReplyAuto か 環境変数 MC_BULK_REPLY_AUTO=1）を入れたときだけ（既定オフ）。手で1回回す道は常にある。
import { detectOptOut, ownWords, NEGATION, normAddr } from "./mcbulkcore.js";
import { replyBody, matchThreads, RE_AUTO } from "./mcaporeply.js";

export const KIND_LABEL = { reply: "返信あり", optout: "配信停止の希望", bounce: "届かなかった（不達）", auto: "自動応答（返信には数えません）" };
const LOOK_DAYS = 30;        // 送ってから何日までを探すか
const BATCH = 20;            // 1回の検索に入れる宛先の数
const BOUNCE_SENDER = /mailer-daemon|postmaster|mail delivery (sub)?system|mailer daemon/i;
const BOUNCE_SUBJECT = /undeliver|delivery status notification|mail delivery failed|returned mail|failure notice|delivery has failed|delivery failure|not delivered|配信(できません|エラー|に失敗|不能)|送信エラー|不達|宛先(不明|が見つかりません)|メール(が)?届(き|いて)ません|配達できません/i;
const BOUNCE_DELAY = /delivery status notification \(delay\)|delayed|has been delayed|遅延|配信が遅れ/i;
const SOFT = /mailbox (is )?full|over ?quota|quota exceeded|temporar|try again|deferred|retry|\b4\.\d\.\d\b|容量(が|を)?(超|いっぱい)|一時的/i;
const HARD = /user unknown|unknown user|no such user|does not exist|doesn'?t exist|address rejected|invalid (recipient|address)|recipient (address )?rejected|mailbox unavailable|account (has been )?disabled|\b5\.\d\.\d\b|\b55\d\b|宛先(不明|が存在)|存在しません|アドレスが(見つかりません|無効)/i;
// 自動応答（mcaporeply.js の RE_AUTO に、問い合わせフォームの受付返信などの言い方を足す）
const AUTO_MORE = /送信専用|このメールは(自動|システム)(的に)?(送信|配信|生成)|自動(的に)?(送信|配信)されています|do not reply to this|this is an automated|automatic(ally)? generated|お問い合わせ(を)?(いただき|頂き)?ありがとうございます[^。\n]{0,30}(受け付け|受付)(ました|いたしました)[\s\S]{0,60}(自動|担当者より)/i;
// 配信停止かどうか迷う言葉（はっきりした依頼には当たらないが、人が見たほうがよいもの）
const WEAK_OPT = /不要|結構(です|でございます)|お断り|ご?遠慮|控え(て|ます)|送らな|送らないで|やめて|止めて|迷惑|削除|解除|取り下げ|\bstop\b|\bremove\b|\bunsub|\bspam\b/i;

const emailsIn = (t) => [...new Set((String(t || "").match(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((a) => normAddr(a.replace(/[.'-]+$/, ""))))];
export const isBounceSender = (from) => BOUNCE_SENDER.test(String(from || ""));

// 1通を判定する。{ kind, hold, evidence, hard, addrs }（hold＝配信停止かどうか迷うので確認待ち、hard＝届かない（二度と届かない）、addrs＝不達の知らせの本文に書いてあった宛先）
export function classifyReply({ from = "", subject = "", body = "" } = {}) {
  const subj = String(subject || ""); const raw = String(body || "");
  // 1) 不達の知らせ：送り主が mailer-daemon などで、件名か本文が不達の形のもの
  if (isBounceSender(from) && (BOUNCE_SUBJECT.test(subj) || HARD.test(raw) || SOFT.test(raw))) {
    const soft = BOUNCE_DELAY.test(`${subj}\n${raw.slice(0, 600)}`) || (SOFT.test(raw) && !/user unknown|no such user|does not exist|\b5\.1\.\d\b/i.test(raw));
    const code = (raw.match(/\b([245]\.\d{1,3}\.\d{1,3})\b/) || [])[1] || "";
    return { kind: "bounce", hold: false, hard: !soft, evidence: `${soft ? "一時的な不達" : "宛先に届きません"}${code ? `（${code}）` : ""}`, addrs: emailsIn(raw) };
  }
  // 2) 相手の言葉だけにする（引用の前のメールと、自社の表示は外す）
  const own = ownWords(replyBody(raw));
  const opt = detectOptOut({ subject: subj, body: replyBody(raw) });
  // 3) 自動応答：返信に数えない。ただし配信停止の言葉があれば、迷うものとして人に見せる（自動の文でも「営業お断り」は本当の申し出のことがある）
  if (RE_AUTO.test(`${subj}\n${own.slice(0, 400)}`) || AUTO_MORE.test(`${subj}\n${own.slice(0, 600)}`)) {
    return opt.matched ? { kind: "auto", hold: true, evidence: opt.evidence, addrs: [] } : { kind: "auto", hold: false, evidence: "", addrs: [] };
  }
  // 4) 配信停止の依頼
  if (opt.matched) return { kind: "optout", hold: false, evidence: opt.evidence, addrs: [] };
  // 5) 迷うもの：取り消し（配信停止の解除）の言葉があれば迷わない。それ以外で弱い言葉があれば確認待ち
  if (!NEGATION.test(own)) { const m = own.match(WEAK_OPT); if (m) return { kind: "reply", hold: true, evidence: `本文「${m[0]}」`, addrs: [] }; }
  // 6) それ以外は返信あり（中身は人が見る）
  return { kind: "reply", hold: false, evidence: "", addrs: [] };
}

// 返信の抜粋（画面に出す・保存する。自社の表示と引用は外し、短く切る）
export const excerptOf = (body) => ownWords(replyBody(body)).replace(/\s+/g, " ").slice(0, 240);

export async function ensureMcBulkReply(q) {
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS thread_id TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS gmail_id TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS reply TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS reply_at TIMESTAMPTZ`);
  // 先方の返信・不達の知らせ。1通につき1行（msg_id が同じものは2回読まない）
  await q(`CREATE TABLE IF NOT EXISTS mc_bulk_replies (
    id SERIAL PRIMARY KEY, item_id INT, campaign_id INT, lead_id INT, addr TEXT, msg_id TEXT NOT NULL UNIQUE, thread_id TEXT, at TIMESTAMPTZ,
    kind TEXT NOT NULL, hold BOOLEAN NOT NULL DEFAULT false, review TEXT, reviewed_by TEXT, reviewed_at TIMESTAMPTZ,
    evidence TEXT, excerpt TEXT, hard BOOLEAN, created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_replies_camp ON mc_bulk_replies(campaign_id, kind)`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_replies_lead ON mc_bulk_replies(lead_id, at DESC)`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_replies_addr ON mc_bulk_replies(addr) WHERE hold`);
  // 届かなかった宛先の台帳。配信停止の台帳（mc_mail_optout）とは分ける：アドレスが直れば（SF で新しいアドレスに替われば）また送れるため
  await q(`CREATE TABLE IF NOT EXISTS mc_mail_bounce (addr TEXT PRIMARY KEY, reason TEXT, campaign_id INT, at TIMESTAMPTZ DEFAULT now())`);
}

// 結果をデータベースへ入れて、配信の記録・台帳に反映する。同じメール（msg_id）は2回入れない。入れたら true
//   optOut(addr, campaignId, source)：mcbulk.js の配信停止の台帳への入れ方をそのまま渡す（二重に作らない）
export async function applyFound(P, f, optOut) {
  const ins = await P.query(`INSERT INTO mc_bulk_replies (item_id, campaign_id, lead_id, addr, msg_id, thread_id, at, kind, hold, evidence, excerpt, hard)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (msg_id) DO NOTHING RETURNING id`,
    [f.itemId, f.campaignId, f.leadId, f.addr, f.msgId, f.threadId || null, f.at, f.kind, !!f.hold, f.evidence || "", f.excerpt || "", f.kind === "bounce" ? !!f.hard : null]);
  if (!ins.rowCount) return false;
  // 配信の記録の「返信」の欄：配信停止の希望 ＞ 不達 ＞ 返信あり の順に強いものを残す。自動応答は数えない
  const RANK = { optout: 3, bounce: 2, reply: 1 };
  if (f.kind !== "auto") await P.query(`UPDATE mc_bulk_items SET reply=$2, reply_at=$3 WHERE id=$1 AND (reply IS NULL OR $4 > CASE reply WHEN 'optout' THEN 3 WHEN 'bounce' THEN 2 ELSE 1 END)`, [f.itemId, f.kind, f.at, RANK[f.kind]]);
  if (f.kind === "optout") await optOut(f.addr, f.campaignId, "返信（自動で読んだ）");
  if (f.kind === "bounce" && f.hard) {
    await P.query(`INSERT INTO mc_mail_bounce (addr, reason, campaign_id) VALUES ($1,$2,$3) ON CONFLICT (addr) DO NOTHING`, [f.addr, f.evidence || "", f.campaignId || null]);
    // 予約済みでまだ送っていない同じ宛先は、送る予定から外す
    await P.query(`UPDATE mc_bulk_items SET status='skipped', code='bounced', why='前に送ったとき届かなかった（不達）アドレスのため、送りません' WHERE to_addr=$1 AND status='queued'`, [f.addr]);
  }
  return true;
}

let _running = null;
// 送ったメールの返信・不達を探して書く。deps：{ P（pool）, searchThreads, getThread, optOut }
//   opts：{ campaignId（1つの配信だけ）, now }
export function scanBulkReplies(deps, opts = {}) {
  if (_running) return _running;
  _running = (async () => {
    const P = deps.P; const now = opts.now ? new Date(opts.now).getTime() : Date.now();
    const p = [LOOK_DAYS]; let w = `k.kind='mail' AND i.status='sent' AND NOT i.dry AND i.sent_at >= now() - ($1::int * interval '1 day') AND i.to_addr LIKE '%@%' AND i.thread_id IS NOT NULL AND k.created_by IS NOT NULL`;
    if (opts.campaignId) { p.push(opts.campaignId); w += ` AND i.campaign_id=$2`; }
    const items = (await P.query(`SELECT i.id, i.campaign_id, i.lead_id, i.to_addr, i.thread_id, i.sent_at, k.created_by FROM mc_bulk_items i JOIN mc_bulk_campaigns k ON k.id=i.campaign_id WHERE ${w} ORDER BY i.sent_at`, p)).rows;
    const byOwner = new Map();
    for (const it of items) { const o = String(it.created_by).toLowerCase(); if (!byOwner.has(o)) byOwner.set(o, []); byOwner.get(o).push(it); }
    const found = { reply: 0, optout: 0, bounce: 0, auto: 0, hold: 0 }; const errs = [];
    for (const [owner, its] of byOwner) {
      try {
        const targets = its.map((it) => ({ logId: it.id, to: normAddr(it.to_addr), sentAt: new Date(it.sent_at).getTime() }));
        const after = Math.floor((Math.min(...targets.map((t) => t.sentAt)) - 86400e3) / 1000);
        const tos = [...new Set(targets.map((t) => t.to))];
        const byId = new Map(its.map((it) => [it.id, it])); const mine = new Set(its.map((it) => it.thread_id));
        const known = async (ids) => new Set(ids.length ? (await P.query(`SELECT split_part(msg_id, ':', 1) AS msg_id FROM mc_bulk_replies WHERE split_part(msg_id, ':', 1) = ANY($1)`, [ids])).rows.map((r) => r.msg_id) : []);
        const done = async (f) => { if (await applyFound(P, f, deps.optOut)) { found[f.kind] = (found[f.kind] || 0) + 1; if (f.hold) found.hold++; } };
        // 返信：宛先から来たメールを探し、送ったスレッドのものだけを全文で読む
        const threads = [];
        for (let i = 0; i < tos.length; i += BATCH) threads.push(...await deps.searchThreads(owner, `after:${after} -in:sent -in:drafts {${tos.slice(i, i + BATCH).map((a) => `from:${a}`).join(" ")}}`, 25));
        const ours = threads.filter((th) => mine.has(th.threadId));   // 送ったスレッドでないものは、ここで捨てる（本文は読まない）
        const hits = matchThreads(ours, targets, owner);
        const seen = await known(hits.map((h) => h.msgId)); const full = new Map();
        for (const h of hits.filter((x) => !seen.has(x.msgId))) {
          if (!full.has(h.threadId)) full.set(h.threadId, await deps.getThread(owner, h.threadId).catch(() => null));
          const th = full.get(h.threadId); const m = th && (th.messages || []).find((x) => x.id === h.msgId); if (!m) continue;
          const it = byId.get(h.logId); const c = classifyReply({ from: m.from, subject: m.subject, body: m.body });
          await done({ itemId: it.id, campaignId: it.campaign_id, leadId: it.lead_id, addr: normAddr(it.to_addr), msgId: h.msgId, threadId: h.threadId, at: h.at, kind: c.kind, hold: c.hold, evidence: c.evidence, excerpt: excerptOf(m.body) });
          // 送った宛先ではなく同僚など別のアドレスから「停止して」と来ても、送った宛先を止める（上で宛先を台帳に入れた）。返信者のアドレスも念のため止める
          if (c.kind === "optout" && normAddr(h.from) !== normAddr(it.to_addr)) await deps.optOut(normAddr(h.from), it.campaign_id, "返信（自動で読んだ・別のアドレスから）");
        }
        // 不達：mailer-daemon・postmaster から来た知らせのうち、本文にこの配信の宛先が書いてあるものだけ
        const bThreads = [];
        for (let i = 0; i < tos.length; i += BATCH) bThreads.push(...await deps.searchThreads(owner, `after:${after} from:(mailer-daemon OR postmaster) {${tos.slice(i, i + BATCH).join(" ")}}`, 25));
        const bFull = new Map();
        for (const th of bThreads) {
          const msgs = (th.messages || []).filter((m) => m.id && isBounceSender(m.from)); if (!msgs.length) continue;
          const seenB = await known(msgs.map((m) => m.id));
          for (const m0 of msgs.filter((m) => !seenB.has(m.id))) {
            if (!bFull.has(th.threadId)) bFull.set(th.threadId, await deps.getThread(owner, th.threadId).catch(() => null));
            const m = ((bFull.get(th.threadId) || {}).messages || []).find((x) => x.id === m0.id); if (!m) continue;
            const c = classifyReply({ from: m.from, subject: m.subject, body: m.body }); if (c.kind !== "bounce") continue;
            const at = Date.parse(m.date); const present = new Set(emailsIn(m.body));   // 宛先は完全に同じアドレスだけ（a@b.com が aa@b.com の知らせに当たらないように）
            // 本文に書いてある宛先のうち、この配信で送った宛先（送ったあとの知らせ）だけを結びつける。合わなければ何も残さない
            const its2 = its.filter((it) => present.has(normAddr(it.to_addr)) && (!Number.isFinite(at) || at >= new Date(it.sent_at).getTime() - 60e3));
            for (const it of its2) await done({ itemId: it.id, campaignId: it.campaign_id, leadId: it.lead_id, addr: normAddr(it.to_addr), msgId: `${m.id}:${it.id}`, threadId: th.threadId, at: Number.isFinite(at) ? new Date(at).toISOString() : new Date(now).toISOString(), kind: "bounce", hold: false, hard: c.hard, evidence: c.evidence, excerpt: "" });
          }
        }
      } catch (e) {
        errs.push({ owner, why: e.needScope ? "Gmail を読む許可がありません（Google を連携し直してください）" : /未連携/.test(String(e.message)) ? "Google 連携がありません" : String(e.message || e).slice(0, 80) });
      }
    }
    return { items: items.length, owners: byOwner.size, found, errs };
  })().finally(() => { _running = null; });
  return _running;
}
