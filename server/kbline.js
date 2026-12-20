// kinbot の公式LINE：社内メンバー（インターン・営業）が LINE で送った報告を、だれの報告かわかる形で kinbot に残す（2026-12-21 田中さん）
//
// なぜ作ったか：
//   架電・商談の報告は、外にいるときや移動中だとパソコンを開けず、あとで書き忘れることがある。
//   ふだん使っている LINE で「kinbot」に送れば残るようにして、報告の漏れを減らす。
//
// しくみ：
//   1. メンバーは kinbot の「LINEで報告」のページ（/line.html）で6けたの連携コードを出し、kinbot の公式LINEに送る
//      → LINE のだれ（userId）が kinbot のだれ（メール）かをひもづける
//   2. ひもづいた人が送った文字は、kb_line_reports に「だれ・いつ・中身」で残す。写真・ファイルなどは「届いた」ことだけ残す
//   3. 本人は自分の報告を、管理者は全員の報告を /line.html で読む
//
// お金：LINE は受け取るのと、届いたメッセージへの返信（replyToken）は無料。kinbot から自分で送る（プッシュ）ことはしない。
//   AI も外の有料サービスも呼ばない。DB に足すのは小さい表3つだけ。
import crypto from "node:crypto";
import { dbPool } from "./db.js";

const P = () => dbPool();
const SECRET = String(process.env.KINBOT_LINE_CHANNEL_SECRET || "");
const TOKEN = String(process.env.KINBOT_LINE_ACCESS_TOKEN || "");
// 鍵が2つとも入っているときだけ動かす（入っていなければ、受け口は何もせず断る）
export const kbLineEnabled = Boolean(SECRET && TOKEN);
// 友だち追加のリンク（LINE の管理画面に出る https://lin.ee/… を入れておくと、ページに出す）
export const kbLineAddUrl = String(process.env.KINBOT_LINE_ADD_URL || "");

let _ready = null;
async function ensure() {
  if (!P()) throw new Error("データベースにつながっていません");
  if (!_ready) {
    _ready = (async () => {
      await P().query(`CREATE TABLE IF NOT EXISTS kb_line_links (
        line_user_id TEXT PRIMARY KEY, email TEXT NOT NULL, line_name TEXT NOT NULL DEFAULT '', linked_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await P().query(`CREATE INDEX IF NOT EXISTS kb_line_links_email ON kb_line_links(email)`);
      await P().query(`CREATE TABLE IF NOT EXISTS kb_line_codes (
        code TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`);
      await P().query(`CREATE TABLE IF NOT EXISTS kb_line_reports (
        id SERIAL PRIMARY KEY, email TEXT NOT NULL, line_user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'text',
        text TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', received_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      // 同じメッセージを LINE が送り直してきても、二重に残さない
      await P().query(`CREATE UNIQUE INDEX IF NOT EXISTS kb_line_reports_msg ON kb_line_reports(message_id) WHERE message_id <> ''`);
      await P().query(`CREATE INDEX IF NOT EXISTS kb_line_reports_email ON kb_line_reports(email, received_at DESC)`);
      return true;
    })().catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

/** LINE から来たものか（署名）を確かめる。鍵が無ければ通さない */
export function kbLineVerify(rawBody, signature) {
  if (!kbLineEnabled || !rawBody || !signature) return false;
  const mac = crypto.createHmac("sha256", SECRET).update(rawBody).digest("base64");
  const a = Buffer.from(mac), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 届いたメッセージへの返信（無料）。失敗しても報告を残すことは止めない
async function reply(replyToken, text) {
  if (!replyToken || !TOKEN) return;
  try {
    await fetch("https://api.line.me/v2/bot/message/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ replyToken, messages: [{ type: "text", text: String(text).slice(0, 4900) }] }),
    });
  } catch (e) { console.error("[kbline] 返信できませんでした", e.message); }
}

// LINE の表示名（だれから来たかを画面でわかりやすくするため。取れなくても進める）
async function profileName(userId) {
  try {
    const r = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    if (!r.ok) return "";
    return String((await r.json()).displayName || "").slice(0, 60);
  } catch { return ""; }
}

/** 連携コードを出す（6けた・30分で切れる）。前に出したコードは消す */
export async function kbLineIssueCode(email) {
  await ensure();
  const e = String(email || "").toLowerCase();
  await P().query(`DELETE FROM kb_line_codes WHERE email = $1 OR expires_at < now()`, [e]);
  for (let i = 0; i < 5; i++) {
    const code = String(crypto.randomInt(100000, 1000000));
    const r = await P().query(`INSERT INTO kb_line_codes(code, email, expires_at) VALUES($1, $2, now() + interval '30 minutes') ON CONFLICT DO NOTHING`, [code, e]);
    if (r.rowCount) return code;
  }
  throw new Error("連携コードを作れませんでした。もう一度押してください。");
}

/** いまひもづいている LINE（本人の分） */
export async function kbLineStatus(email) {
  await ensure();
  const { rows } = await P().query(
    `SELECT line_name, to_char(linked_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') AS linked_at FROM kb_line_links WHERE email = $1 ORDER BY linked_at DESC`,
    [String(email || "").toLowerCase()]);
  return { enabled: kbLineEnabled, addUrl: kbLineAddUrl, links: rows };
}

export async function kbLineUnlink(email) {
  await ensure();
  const r = await P().query(`DELETE FROM kb_line_links WHERE email = $1`, [String(email || "").toLowerCase()]);
  return r.rowCount;
}

/** 報告の一覧。本人の分だけか、管理者なら全員の分（email を指定すればその人だけ） */
export async function kbLineReports({ email = "", all = false, days = 14, limit = 300 } = {}) {
  await ensure();
  const d = Math.min(Math.max(Number(days) || 14, 1), 120);
  const lim = Math.min(Math.max(Number(limit) || 300, 1), 1000);
  const params = [d, lim];
  let cond = `received_at > now() - ($1::int * interval '1 day')`;
  if (!all || email) { params.push(String(email || "").toLowerCase()); cond += ` AND email = $${params.length}`; }
  const { rows } = await P().query(
    `SELECT id, email, kind, text, to_char(received_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') AS at
       FROM kb_line_reports WHERE ${cond} ORDER BY received_at DESC LIMIT $2`, params);
  return rows;
}

const KIND_LABEL = { image: "写真", video: "動画", audio: "音声", file: "ファイル", sticker: "スタンプ", location: "位置情報" };

/** LINE から届いたイベントを処理する（受け口はすぐ 200 を返し、これはあとで動かす） */
export async function kbLineHandle(events = []) {
  await ensure();
  for (const ev of events) {
    try {
      // 1対1のトークだけ受ける（グループに入れられたときは何もしない。社内メンバーの報告用のため）
      if (ev.source?.type !== "user") continue;
      const uid = String(ev.source.userId || "");
      if (!uid) continue;
      if (ev.type === "follow") {
        await reply(ev.replyToken, "kinbot です。報告を残すには、kinbot の「LINEで報告」のページで連携コードを出して、6けたの数字をここに送ってください。");
        continue;
      }
      if (ev.type !== "message") continue;
      const m = ev.message || {};
      const text = m.type === "text" ? String(m.text || "").trim() : "";
      const link = (await P().query(`SELECT email FROM kb_line_links WHERE line_user_id = $1`, [uid])).rows[0];

      // 6けたの数字だけなら連携コードとして扱う（ひもづけ直しもできる）
      if (/^\d{6}$/.test(text)) {
        const c = (await P().query(`DELETE FROM kb_line_codes WHERE code = $1 AND expires_at > now() RETURNING email`, [text])).rows[0];
        if (c) {
          const name = await profileName(uid);
          await P().query(
            `INSERT INTO kb_line_links(line_user_id, email, line_name) VALUES($1, $2, $3)
             ON CONFLICT (line_user_id) DO UPDATE SET email = EXCLUDED.email, line_name = EXCLUDED.line_name, linked_at = now()`,
            [uid, c.email, name]);
          await reply(ev.replyToken, `連携しました（${c.email}）。これからここに送った報告は、kinbot に残ります。`);
          continue;
        }
        if (!link) { await reply(ev.replyToken, "連携コードが違うか、30分たって切れています。kinbot の「LINEで報告」のページで出し直して送ってください。"); continue; }
      }
      if (!link) {
        await reply(ev.replyToken, "まだ kinbot と連携していないので、報告は残っていません。kinbot の「LINEで報告」のページで連携コードを出して、6けたの数字をここに送ってください。");
        continue;
      }
      const kind = m.type === "text" ? "text" : String(m.type || "other");
      const body = kind === "text" ? text.slice(0, 8000) : `（${KIND_LABEL[kind] || kind}が届きました。中身はまだ kinbot では読めません）`;
      const r = await P().query(
        `INSERT INTO kb_line_reports(email, line_user_id, kind, text, message_id) VALUES($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [link.email, uid, kind, body, String(m.id || "")]);
      if (r.rowCount) await reply(ev.replyToken, kind === "text" ? "受け取りました。kinbot に残しました。" : "受け取りました。写真やファイルは届いたことだけ残しています。中身は文字でも送ってください。");
    } catch (e) {
      console.error("[kbline] イベントを処理できませんでした", e.message);
    }
  }
}
