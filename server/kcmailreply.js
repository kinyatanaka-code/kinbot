// メルマガに返信があったところを、kincall のメルマガのリストから外す
//   （2026-12-22 田中さん「メルマガでメールの返信があったところを除外する機能をつけてほしい。コンタクトDOCというメールアドレスから送っているからそこで判断してほしい。
//     会社名やメールアドレスから判断してほしい」）
//
// 流れ：
//   ① contact_doc@ あて（CC も）に届いた返信を、そのグループのメールが届く人の Gmail から読んで貯める（kc_mail_replies）
//   ② メルマガのリストのリードと突き合わせ、当たったものに「外した」印を付ける（kc_mail_reply_out）。リードは消さない・ステージも変えない
//   ③ 印の付いたリードは「対象外」の箱に入れ、かける画面・割り振り・シャッフルに出さない。間違いは「戻す」で外せる（戻したものは二度と自動で外さない）
//
// 返信と数えないもの：社内の人・Pardot などの通知・届かなかった知らせ・自動返信（不在など）・返信ではない新しいメール（売り込みなど）
// 外さないリード：ジャッジ・営業フォロー・アポ（すでに担当者が追いかけているため。電話の担当の画面から急に消さない）
import { dbPool, foldCompanyVariants, normCompanyKey } from "./db.js";

export const MAIL_REPLY_BOX = "contact_doc@neo-career.co.jp";
const INNER = /@(?:[a-z0-9-]+\.)*(?:neo-career|neocareer)\.co\.jp$/i;
const ROBOT = /^(?:mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[^@]*|info)@(?:[^@]*\.)?(?:pardot|salesforce|google|googlemail|exacttarget)\.com$|^(?:mailer-daemon|postmaster|no-?reply|do-?not-?reply|donotreply)@/i;
const AUTO_SUBJ = /自動(?:返信|応答|配信)|不在(?:の|通知|連絡|に)|休暇中|automatic reply|auto(?:matic)?[ -]?(?:reply|response)|out of (?:the )?office|undeliver|delivery status|配信(?:不能|できません)|failure notice/i;
// 会社のものと言えないドメイン（同じドメインでも別の会社）
const FREE = /^(?:gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|docomo|ezweb|au|softbank|i\.softbank|vodafone|nifty|biglobe|ocn|so-net|plala|dion|jcom|infoweb|asahi-net|dti|sakura|excite|infoseek|goo|zoho|proton|protonmail)\.|(?:^|\.)(?:ocn|plala|dion|so-net|biglobe|eonet|bbiq|hi-ho|wakwak|odn|tiki|jcom|home)\.(?:ne|or|zaq\.ne)\.jp$/i;

const nf = (s) => String(s || "").normalize("NFKC");
export const addrsOf = (s) => [...new Set((String(s || "").match(/[A-Za-z0-9._%+'\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g) || []).map((x) => x.toLowerCase().replace(/^'+|'+$/g, "")))];
export const domainOf = (e) => String(e || "").toLowerCase().split("@")[1] || "";
export const isFree = (d) => !d || FREE.test(d);

// 相手が書いた部分だけにする（引用されたこちらのメルマガには、導入企業の名前などが入っていて、会社名の突き合わせを間違えるため）
export function ownPart(body) {
  const t = String(body || ""); let cut = t.length;
  for (const re of [/\r?\n\s*>/, /On\s.{3,120}?wrote\s*:/is, /-{2,}\s*(?:Original Message|Forwarded message|元のメッセージ|転送メッセージ)/i, /_{10,}\s*(?:From|差出人)/i,
    /(?:^|\n|\s)(?:From|差出人|送信元)\s*[:：][^\n]{0,200}@/i, /\d{4}\s*[年\/-]\s*\d{1,2}\s*[月\/-]\s*\d{1,2}[^\n]{0,120}?(?:wrote|のメール|<[^>\s]+@[^>\s]+>)\s*[:：]?/i, /contact_doc@/i]) {
    const m = re.exec(t); if (m && m.index < cut) cut = m.index;
  }
  return t.slice(0, cut).trim();
}
// 1通のメールを、返信として使えるかどうか見る。使えないときは why を返す
export function classify(m) {
  const from = addrsOf(m.from)[0] || "";
  if (!from) return { ok: false, why: "差出人が分からない" };
  if (INNER.test(from)) return { ok: false, why: "社内" };
  if (ROBOT.test(from)) return { ok: false, why: "通知" };
  const auto = String(m.autoSubmitted || "").toLowerCase();
  if ((auto && auto !== "no") || m.autoReply || AUTO_SUBJ.test(nf(m.subject))) return { ok: false, why: "自動返信" };
  if (!m.inReplyTo && !m.references && !/^\s*(?:re|ＲＥ|返信|sv|aw)\s*[:：]/i.test(nf(m.subject))) return { ok: false, why: "返信ではない" };
  return { ok: true, from };
}
// 会社名の突き合わせ。前後が別の漢字・カタカナ・英数字につながっているときは別の会社（「東海興業」と「大阪東海興業」「東海興業ホールディングス」）なので当てない。
//   短い名前（5文字まで）は、前か後ろに「株式会社」などが付いているときだけ当てる（「アイ」のような名前が文の中の別の言葉に当たらないように）
const LEGAL = "(?:株式会社|有限会社|合同会社|(?:一般|公益)?(?:社団|財団)法人|社会福祉法人|学校法人|医療法人(?:社団|財団)?|\\(株\\)|\\(有\\))";
const W = "[ァ-ヶー一-龠々A-Za-z0-9]";
// 旧字だけそろえる（foldCompanyVariants は「の」を「ノ」などにそろえることがあり、「山田製作所の佐藤です」が「製作所ノ…」とつながって見えてしまうため、漢字だけに使う）
const fold = (s) => nf(s).replace(/[㐀-鿿豈-﫿]/g, (c) => foldCompanyVariants(c));
const flatOf = (s) => fold(s).replace(/[\s|]+/g, "|");   // 空白・改行は区切りとして残す
const _re = new Map();
function nameRes(company) {
  if (_re.has(company)) return _re.get(company);
  const q0 = fold(company).replace(new RegExp(LEGAL, "g"), "").replace(/[\s|]+/g, "");
  let v = null;
  if (q0.length >= 2 && !/^ネオキャリア/.test(q0)) {
    const q = [...q0].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\|?");
    v = { len: q0.length, kana: /^[ァ-ヶーA-Za-z0-9]+$/.test(q0),
      legal: new RegExp(`${LEGAL}\\|?${q}(?:\\|?${LEGAL}|(?!${W}))|(?<!${W})${q}\\|?${LEGAL}`, "i"),
      alone: new RegExp(`(?<!${W})${q}(?!${W})`, "i") };
  }
  if (_re.size > 50000) _re.clear();
  _re.set(company, v); return v;
}
export function companyHit(company, r) {
  const v = nameRes(String(company || "")); if (!v) return false;
  if (v.legal.test(r.flat)) return true;
  if ((v.len >= 4 || (v.len >= 3 && v.kana)) && v.alone.test(r.flatName)) return true;   // 差出人の名前（「ニットク 原口」など）
  return v.len >= 6 && v.alone.test(r.flat);
}
// いくつもの会社で使っているドメイン（日立・NEC・ホンダの販売店など、グループで同じアドレスのもの）。
//   同じドメインでも別の会社のことがあるので、会社名も同じときだけ外し、違うときは「確認が必要」に出す
export function sharedDomains(leads) {
  const by = new Map();
  for (const t of leads) {
    const k = normCompanyKey(t.company); if (!k) continue;
    for (const e of addrsOf(t.email)) { const d = domainOf(e); if (isFree(d)) continue; const ks = by.get(d) || by.set(d, []).get(d); if (!ks.some((x) => x.includes(k) || k.includes(x))) ks.push(k); }
  }
  return new Set([...by].filter(([, ks]) => ks.length > 1).map(([d]) => d));
}
// リードと返信の突き合わせ。強い順に メールアドレス → 会社のドメイン → 会社名。maybe は「人が確かめたほうがよい」
export function matcher(replies, shared = new Set()) {
  const rs = replies.map((r) => ({ ...r, flat: flatOf(r.text), flatName: flatOf(r.name) })).sort((a, b) => new Date(b.at) - new Date(a.at));
  const byMail = new Map(), byDom = new Map();
  for (const r of rs) for (const e of r.emails || []) { if (!byMail.has(e)) byMail.set(e, r); const d = domainOf(e); if (!isFree(d) && !byDom.has(d)) byDom.set(d, r); }
  const memo = new Map();
  return (lead) => {
    const es = addrsOf(lead.email);
    for (const e of es) if (byMail.has(e)) return { r: byMail.get(e), how: "メールアドレスが同じ" };
    let grp = null;
    for (const e of es) { const d = domainOf(e); if (!byDom.has(d)) continue; if (!shared.has(d)) return { r: byDom.get(d), how: `会社のアドレスが同じ（@${d}）` }; grp = grp || d; }
    const c = String(lead.company || "").trim();
    if (c && !memo.has(c)) memo.set(c, rs.find((r) => companyHit(c, r)) || null);
    if (c && memo.get(c)) return { r: memo.get(c), how: "会社名が同じ" };
    return grp ? { r: byDom.get(grp), how: `グループの会社と同じアドレス（@${grp}）`, maybe: true } : null;
  };
}

let _ready = null;
function ensure() {
  const pool = dbPool(); if (!pool) return Promise.reject(new Error("データベースにつながっていません"));
  if (!_ready) _ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS kc_mail_replies (id TEXT PRIMARY KEY, at TIMESTAMPTZ, from_email TEXT, from_name TEXT, emails JSONB, subject TEXT, body TEXT, ok BOOLEAN NOT NULL DEFAULT true, why TEXT, got_at TIMESTAMPTZ DEFAULT now())`);
    await pool.query(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS list_kind TEXT`);
    await pool.query(`CREATE TABLE IF NOT EXISTS kc_mail_reply_out (target_id INT PRIMARY KEY REFERENCES call_targets(id) ON DELETE CASCADE, msg_id TEXT, how TEXT, at TIMESTAMPTZ DEFAULT now(), restored_at TIMESTAMPTZ, restored_by TEXT)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}
// 外しているリードの番号。読めないときは前に読めたものを使う
let _out = { at: 0, ids: new Set() };
export async function mailReplyOutIds(force = false) {
  if (!force && Date.now() - _out.at < 60000) return _out.ids;
  try { await ensure(); const { rows } = await dbPool().query(`SELECT target_id FROM kc_mail_reply_out WHERE restored_at IS NULL`); _out = { at: Date.now(), ids: new Set(rows.map((r) => r.target_id)) }; }
  catch (e) { console.warn("[kincall] メルマガの返信（外したリード）を読めません:", e.message); }
  return _out.ids;
}
export async function dropMailReplied(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const ids = await mailReplyOutIds(); return ids.size ? rows.filter((r) => !r || !ids.has(Number(r.id))) : rows;
}
export async function mailReplyCount() { await ensure(); return Number((await dbPool().query(`SELECT count(*)::int AS n FROM kc_mail_replies`)).rows[0].n) || 0; }
export async function knownReplyIds(ids) {
  await ensure(); const { rows } = await dbPool().query(`SELECT id FROM kc_mail_replies WHERE id = ANY($1::text[])`, [ids]); return new Set(rows.map((r) => r.id));
}
export async function saveReplies(msgs) {
  await ensure(); let ok = 0;
  for (const m of msgs) {
    const c = classify(m); const name = String(m.from || "").replace(/<[^>]*>/g, "").replace(/["']/g, "").trim();
    // 一緒に入っている社外の人（上司・同僚）のアドレスも、同じ会社として使う
    const emails = c.ok ? [...new Set([c.from, ...addrsOf(m.replyTo), ...addrsOf(m.to), ...addrsOf(m.cc)])].filter((e) => !INNER.test(e) && !ROBOT.test(e)) : [];
    // 中身は、突き合わせに要る「相手が書いた部分」の頭だけを持つ。返信ではないメールの中身は持たない
    await dbPool().query(`INSERT INTO kc_mail_replies (id, at, from_email, from_name, emails, subject, body, ok, why) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [m.id, m.date || null, addrsOf(m.from)[0] || "", c.ok ? name.slice(0, 120) : "", JSON.stringify(emails), c.ok ? String(m.subject || "").slice(0, 200) : "", c.ok ? ownPart(m.body).slice(0, 1500) : "", c.ok, c.ok ? null : c.why]);
    if (c.ok) ok++;
  }
  return ok;
}
// メルマガのリードと突き合わせる。isMail(リスト名, 手で決めた種類) … メルマガのリストかどうか。dry なら印を付けずに中身だけ返す
export async function applyMailReplies(isMail, { dry = false } = {}) {
  await ensure(); const pool = dbPool();
  const { rows: rs } = await pool.query(`SELECT id, at, from_email, from_name, emails, subject, body FROM kc_mail_replies WHERE ok`);
  if (!rs.length) return { leads: 0, added: 0, items: [], maybe: [] };
  const { rows: leads } = await pool.query(
    `SELECT t.id, o.target_id AS done, t.company, t.email, COALESCE(t.stage,'') AS stage, COALESCE(t.status,'') AS status, t.judged_at, l.name AS list_name, l.list_kind, l.owner
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id LEFT JOIN kc_mail_reply_out o ON o.target_id = t.id
      WHERE NOT COALESCE(l.closed,false)`);
  const hit = matcher(rs.map((r) => ({ id: r.id, at: r.at, name: r.from_name, emails: r.emails || [], text: `${r.from_name}\n${r.body}`, subject: r.subject })), sharedDomains(leads));
  const items = [], maybe = []; let n = 0, kept = 0;
  for (const t of leads) {
    if (t.done || !isMail(t.list_name, t.list_kind)) continue; n++;
    const h = hit(t); if (!h) continue;
    if (t.judged_at || /ジャッジ|営業フォロー|アポ/.test(`${t.stage} ${t.status}`)) { kept++; continue; }
    (h.maybe ? maybe : items).push({ id: t.id, company: t.company, list: t.list_name, how: h.how, msg: h.r.id, at: h.r.at, from: h.r.name || (h.r.emails || [])[0] || "", body: String(h.r.text || "").slice(0, 240) });
  }
  if (!dry && items.length) {
    await pool.query(`INSERT INTO kc_mail_reply_out (target_id, msg_id, how) SELECT * FROM unnest($1::int[], $2::text[], $3::text[]) ON CONFLICT (target_id) DO NOTHING`, [items.map((x) => x.id), items.map((x) => x.msg), items.map((x) => x.how)]);
    await mailReplyOutIds(true);
  }
  return { leads: n, added: items.length, kept, items, maybe };
}
export async function listMailReplyOut() {
  await ensure();
  const { rows } = await dbPool().query(
    `SELECT o.target_id AS id, o.how, o.at, o.restored_at, o.restored_by, t.company, t.email, l.name AS list_name, r.at AS reply_at, r.from_email, r.from_name, r.subject, left(r.body, 240) AS body
       FROM kc_mail_reply_out o JOIN call_targets t ON t.id = o.target_id LEFT JOIN call_lists l ON l.id = t.list_id LEFT JOIN kc_mail_replies r ON r.id = o.msg_id ORDER BY (o.restored_at IS NOT NULL), r.at DESC NULLS LAST LIMIT 2000`);
  const { rows: c } = await dbPool().query(`SELECT count(*) FILTER (WHERE ok)::int AS replies, count(*) FILTER (WHERE NOT ok AND why = '自動返信')::int AS auto, max(at) FILTER (WHERE ok) AS last_at, min(at) FILTER (WHERE ok) AS first_at FROM kc_mail_replies`);
  return { items: rows, ...c[0] };
}
// 「確認が必要」に出たものを、人が決める（外す／外さない）。外さないと決めたものは、もう出さない
export async function decideMailReplied(items, by, out) {
  await ensure();
  for (const x of items) await dbPool().query(`INSERT INTO kc_mail_reply_out (target_id, msg_id, how, restored_at, restored_by) VALUES ($1,$2,$3,${out ? "NULL" : "now()"},$4) ON CONFLICT (target_id) DO NOTHING`, [x.id, x.msg, x.how, by || null]);
  await mailReplyOutIds(true); return items.length;
}
export async function recentMailReplyOut(ms) {
  await ensure(); const { rows } = await dbPool().query(`SELECT t.id, t.company, o.how FROM kc_mail_reply_out o JOIN call_targets t ON t.id = o.target_id WHERE o.restored_at IS NULL AND o.at >= now() - ($1::float8 * interval '1 millisecond')`, [ms]); return rows;
}
export async function restoreMailReplied(ids, by, on = true) {
  await ensure();
  const r = await dbPool().query(on ? `UPDATE kc_mail_reply_out SET restored_at = now(), restored_by = $2 WHERE target_id = ANY($1::int[])` : `UPDATE kc_mail_reply_out SET restored_at = NULL, restored_by = $2 WHERE target_id = ANY($1::int[])`, [ids, by || null]);
  await mailReplyOutIds(true); return r.rowCount || 0;
}
