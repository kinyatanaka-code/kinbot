// 人ごとの日程調整 URL（2026-12-24 福井さん「各個人の日程調整URL作成する機能作成」）
//
// なぜ作ったか：
//   今までの日程調整 URL（mc_book_links）は「会社ごと・予約は1回だけ・30日」で、架電画面で会社を開かないと作れなかった。
//   メールの署名などに貼って、どの会社にも同じものを渡せる「自分の URL」が無かった。
//
// 作り：
//   ・1人に1つ、ずっと同じ URL（/mb/〈16文字〉）。何社でも予約できる。受付を止める・また始めるは画面で切り替える
//   ・空きは本人の Google カレンダーだけを見る（FS 全員の空きは見ない）
//   ・予約されたら本人のカレンダーに予定を作り、お客様に招待を送る。本人には Chat で知らせる
//   ・予約が入ったら、会議室の URL を書いた案内メールを本人の Gmail からお客様へ自動で1通送る（2026-12-25 福井さん
//     「日程調整後のメールでのURL送信はシステム側から自動で」）。手で送ると、送り忘れや URL の取り違えが起きるため。
//     会議室の URL が登録されていない人の分は送らず、本人に知らせる
//   ・アポの記録（mc_call_logs）には入れない。だれでも開ける URL なので、社名の書き方が違う会社や
//     売り込みまで自動でアポに数えて、SF の商談まで立ち上がってしまうのを防ぐため。アポにするかは本人が決める
//   ・お客様の画面と道（/mb/・/api/mccall/pub/book/）は会社ごとの URL と同じものを使う。こちらに無い URL は next() で今までの処理へ渡す
// 定期処理・AI・有料の API は使わない
import { randomBytes } from "node:crypto";
import { apoWhenText, zoomIdLine, OUR_COMPANY } from "./mcapomail.js";

export const MINS = [30, 45, 60, 90];
const DAYS = 30, H = 3600e3, D = 24 * H, JST = 9 * H;
const DAY_MAX = 20;     // 1つの URL で1日に受ける数。だれでも開けるので、いたずらで予定と招待メールが増え続けないように
const MAIL_MAX = 3;     // 同じ宛先から1日に受ける数
const oneLine = (v, n) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, n);

// 画面から来た設定を確かめる。おかしい値は、直し方の分かる言葉で返す
export function optOf(b = {}) {
  const minutes = Number(b.minutes ?? 60), from = Number(b.from ?? 10), to = Number(b.to ?? 18);
  if (!MINS.includes(minutes)) return { error: `長さは ${MINS.join("・")}分 から選んでください` };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 8 || to > 21 || (to - from) * 60 < minutes)
    return { error: "受け付ける時間は 8時〜21時の間で、終わりを始まりより後にしてください" };
  return { minutes, from, to, closed: b.closed === true };
}

// お客様に出す枠：明日から1か月（30日）の、休みでない日。30分きざみで始まる（お昼12〜13時にかかる枠は出さない）
//   busy＝[[始まり, 終わり], …]（ミリ秒）／off(日付, 曜日)＝休みの日か
export function slotsOf({ busy, minutes, from, to, off, now = Date.now() }) {
  const today = Math.floor((now + JST) / D) * D - JST, len = minutes * 60e3, days = [];
  const hm = (t) => new Date(t + JST).toISOString().slice(11, 16);
  for (let d = 1; d <= DAYS; d++) {
    const day = today + d * D, j = new Date(day + JST), key = j.toISOString().slice(0, 10);
    if (off(key, j.getUTCDay())) continue;
    const near = busy.filter(([s, e]) => s < day + D && e > day), slots = [];
    for (let t = day + from * H; t + len <= day + to * H; t += 30 * 60e3) {
      if (t < day + 13 * H && t + len > day + 12 * H) continue;
      if (near.some(([s, e]) => s < t + len && e > t)) continue;
      slots.push({ at: new Date(t).toISOString(), time: hm(t) });
    }
    if (slots.length) days.push({ date: key, label: `${j.getUTCMonth() + 1}月${j.getUTCDate()}日（${"日月火水木金土"[j.getUTCDay()]}）`, slots });
  }
  return days;
}

// お客様へ送る案内メール。だれでも書き込める画面から送られるので、「ご質問・ご要望」に書かれた文は載せない
//   （知らない人のアドレスと好きな文を入れて、うちの名前でメールを送らせるいたずらを防ぐため）
//   送り主は人ではなく「日程調整システム」と名乗る（2026-12-25 福井さん）。本人が書いたと思わせないため。だれとの打ち合わせかは【担当】で分かる
export const BOOK_FROM = "MOCHICA 日程調整システム";
export function bookMailText({ company, name, staff, start, end, room }) {
  const when = apoWhenText(start, end);
  return { subject: `【ご案内】${when} お打ち合わせについて（${OUR_COMPANY}）`, bodyText: [
    `${company}\n${name}様`,
    `お世話になっております。\n${OUR_COMPANY}の日程調整システムより、自動でお送りしています。`,
    "このたびは、お打ち合わせをご予約いただき、誠にありがとうございます。\n下記のとおりご案内いたします。",
    [`【日時】${when}`, `【形式】Web会議${/zoom\.us\//.test(room) ? "（Zoom）" : ""}`, room, zoomIdLine(room), staff ? `【担当】${staff}` : ""].filter(Boolean).join("\n"),
    "お時間になりましたら、上記URLよりご入室ください。\nご都合が変わられた場合は、お手数ですが本メールにご返信ください。担当者に届きます。",
    "当日はどうぞよろしくお願いいたします。", `――――――――――――――――――\n${OUR_COMPANY}\n${BOOK_FROM}\n――――――――――――――――――`].filter(Boolean).join("\n\n") };
}

export async function ensureBookMe(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_book_me (
    id SERIAL PRIMARY KEY, owner TEXT UNIQUE NOT NULL, slug TEXT UNIQUE NOT NULL, minutes INT NOT NULL DEFAULT 60,
    from_hour INT NOT NULL DEFAULT 10, to_hour INT NOT NULL DEFAULT 18, closed BOOLEAN NOT NULL DEFAULT false,
    open_n INT NOT NULL DEFAULT 0, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE TABLE IF NOT EXISTS mc_book_me_guests (
    id SERIAL PRIMARY KEY, page_id INT NOT NULL, at TIMESTAMPTZ NOT NULL, minutes INT NOT NULL, company TEXT, name TEXT, email TEXT, note TEXT,
    event_id TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  // 案内メールを送った時刻と、送れなかった理由（Chat が届かない人もいるので、設定の画面でも分かるように残す）
  await q(`ALTER TABLE mc_book_me_guests ADD COLUMN IF NOT EXISTS mail_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS mail_err TEXT`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_book_me_guests ON mc_book_me_guests(page_id, created_at DESC)`);
}

// ctx：mccall.js の道具。mccall.js を読み込むと輪になるので、受け取って使う
export function registerMcBookMe(app, { P, ensure, guard, isAdmin, me, listMembers, nameMap, senderOf, roomOf, busyOf, offDays, pubBase, isMail, dayText, googleConnected, createCalendarEvent, notifyPerson, gmailSend, mailErrText = (t) => t }) {
  const url = (p) => `${pubBase()}/mb/${p.slug}`;
  const pageOf = async (slug) => (/^[A-Za-z0-9_-]{10,40}$/.test(slug) ? (await P().query(`SELECT * FROM mc_book_me WHERE slug=$1`, [slug])).rows[0] || null : null);
  const people = async () => (await listMembers().catch(() => [])).filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA"))
    .map((m) => ({ email: String(m.email).toLowerCase(), name: m.name || m.email }));
  // だれの URL か。ほかの人の分を見る・作るのは管理者だけ（MOCHICA のメンバーに限る）
  async function ownerOf(req, v) {
    const e = String(v || "").trim().toLowerCase();
    if (!e || e === me(req)) return me(req);
    const bad = (status, m) => Object.assign(new Error(m), { status });
    if (!isAdmin(req)) throw bad(403, "ほかの人の日程調整 URL を作れるのは管理者だけです");
    if (!(await people()).some((p) => p.email === e)) throw bad(400, "MOCHICA のメンバーに見つかりません。メンバー管理を確かめてください");
    return e;
  }
  async function view(req, owner) {
    const p = (await P().query(`SELECT * FROM mc_book_me WHERE owner=$1`, [owner])).rows[0] || null;
    const guests = p ? (await P().query(`SELECT at, minutes, company, name, email, note, mail_at, mail_err FROM mc_book_me_guests WHERE page_id=$1 AND event_id IS NOT NULL ORDER BY created_at DESC LIMIT 10`, [p.id])).rows : [];
    const [names, google, room] = await Promise.all([nameMap(), googleConnected(owner).catch(() => false), roomOf(owner).catch(() => "")]);
    return { ok: true, owner, name: names.get(owner) || owner, google, room: !!room, mins: MINS, guests,
      page: p ? { url: url(p), minutes: p.minutes, from: p.from_hour, to: p.to_hour, closed: p.closed, opens: p.open_n } : null,
      people: isAdmin(req) ? await people() : [] };
  }
  const run = (fn) => guard(async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } });

  app.get("/api/mccall/book-me", run(async (req, res) => res.json(await view(req, me(req)))));
  //   管理者がほかの人の分を見るとき。だれの分かは本文で受け取る（アドレスを URL に載せると、アクセスの記録に残るため）
  app.post("/api/mccall/book-me/view", run(async (req, res) => res.json(await view(req, await ownerOf(req, (req.body || {}).email)))));
  // 作る・設定を直す（同じ人なら URL は変わらない。もう配った URL を無効にしないため）
  app.post("/api/mccall/book-me", run(async (req, res) => {
    const b = req.body || {}, owner = await ownerOf(req, b.email), o = optOf(b);
    if (o.error) return res.status(400).json({ error: o.error });
    if (!pubBase()) return res.status(500).json({ error: "サーバーの公開 URL（PUBLIC_URL）が設定されていないので、URL を作れません。管理者に伝えてください" });
    if (!(await googleConnected(owner).catch(() => false))) return res.status(400).json({ error: `${owner === me(req) ? "あなた" : "この人"}の Google 連携がまだなので作れません。本人が 設定 → 外部連携 → Google でつないでください` });
    await P().query(`INSERT INTO mc_book_me (owner, slug, minutes, from_hour, to_hour, closed, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (owner) DO UPDATE SET minutes=$3, from_hour=$4, to_hour=$5, closed=$6, updated_at=now()`,
      [owner, randomBytes(12).toString("base64url"), o.minutes, o.from, o.to, o.closed, me(req)]);
    res.json(await view(req, owner));
  }));

  // ---- ここから下は、お客様が開く道（ログイン不要）----
  // 本人の空き。読めないときは null（空きと決めつけて予約を受けないため）
  async function daysOf(p) {
    const now = Date.now();
    const m = await busyOf({ user: p.owner }, [{ email: p.owner, name: "" }], new Date(now).toISOString(), new Date(now + (DAYS + 2) * D).toISOString());
    const busy = m && m.get(p.owner);
    return Array.isArray(busy) ? slotsOf({ busy, minutes: p.minutes, from: p.from_hour, to: p.to_hour, off: await offDays(), now }) : null;
  }
  const memo = new Map();   // ページを開くだけなら1分は同じ空きを使う（何度も開かれても Google を読み続けない）
  async function daysMemo(p) {
    const k = `${p.minutes}:${p.from_hour}:${p.to_hour}`, m = memo.get(p.id);
    if (m && m.k === k && Date.now() - m.at < 60e3) return m.v;
    const v = await daysOf(p); if (v) memo.set(p.id, { k, at: Date.now(), v });
    return v;
  }
  const STOP = "この URL では、ただいまご予約を受け付けておりません。お手数ですが、担当者までご連絡ください";
  app.get("/api/mccall/pub/book/:slug", async (req, res, next) => {
    try {
      await ensure();
      const p = await pageOf(String(req.params.slug || "")); if (!p) return next();
      if (p.closed) return res.status(410).json({ error: STOP });
      const [s, days] = await Promise.all([senderOf({ user: p.owner }).catch(() => ({ nanori: "株式会社ネオキャリア" })), daysMemo(p)]);
      if (!days) throw new Error(`カレンダーを読めません（${p.owner}）`);
      await P().query(`UPDATE mc_book_me SET open_n=open_n+1 WHERE id=$1`, [p.id]);
      res.json({ ok: true, personal: true, from: s.nanori, minutes: p.minutes, days });
    } catch (e) {
      console.error("[mcbookme] 日程調整のページ", e.message);
      res.status(500).json({ error: "いま空いている時間を読み込めませんでした。少し時間をおいて、もう一度お開きください" });
    }
  });

  // 案内メールを送り、結果を控える。返すのは送れなかった理由（送れたら空）。予約はもう済んでいるので、失敗しても投げない
  async function sendGuide(p, id, g, at, end, room) {
    let err = "";
    try {
      if (!/^https:\/\/\S+$/.test(room)) throw new Error("会議室の URL が未登録か、https:// で始まっていません（設定 → 登録リンク）");
      const s = await senderOf({ user: p.owner, headers: {} });
      // 表示名だけを変え、アドレスは本人のまま（Gmail は本人のアドレスからしか送れず、お客様の返信も本人に届けたいため）
      await gmailSend(p.owner, { to: g.email, fromOverride: `=?UTF-8?B?${Buffer.from(BOOK_FROM).toString("base64")}?= <${p.owner}>`,
        ...bookMailText({ company: g.company, name: g.name, staff: s.name, start: at, end, room }) });
    } catch (e) { err = String(mailErrText(e.message || e)).slice(0, 300); console.error("[mcbookme] 案内メールを送れませんでした", id, err); }
    await P().query(`UPDATE mc_book_me_guests SET mail_at=CASE WHEN $2='' THEN now() END, mail_err=NULLIF($2,'') WHERE id=$1`, [id, err]).catch((e) => console.error("[mcbookme] 案内メールの控えを残せませんでした", id, e.message));
    return err;
  }
  const lock = new Map();   // 同じ人への予約は1件ずつ順番に。同時に押されて同じ時間に2社入るのを防ぐ
  const inTurn = (id, fn) => {
    const r = (lock.get(id) || Promise.resolve()).then(fn), tail = r.catch(() => {});
    lock.set(id, tail); tail.then(() => { if (lock.get(id) === tail) lock.delete(id); });
    return r;
  };
  app.post("/api/mccall/pub/book/:slug", async (req, res, next) => {
    try {
      await ensure();
      const p = await pageOf(String(req.params.slug || "")); if (!p) return next();
      if (p.closed) return res.status(410).json({ error: STOP });
      const b = req.body || {}, at = new Date(String(b.at || ""));
      const g = { company: oneLine(b.company, 80), name: oneLine(b.name, 40), email: oneLine(b.email, 120).toLowerCase(), note: String(b.note || "").trim().slice(0, 500) };
      if (isNaN(at)) return res.status(400).json({ error: "時間をお選びください" });
      if (!g.company) return res.status(400).json({ error: "会社名を入れてください" });
      if (!g.name) return res.status(400).json({ error: "お名前を入れてください" });
      if (/https?:|:\/\/|www\./i.test(g.company + " " + g.name)) return res.status(400).json({ error: "会社名・お名前に URL は入れられません" });   // 案内メールの件名・本文に載るため
      if (!isMail(g.email)) return res.status(400).json({ error: "メールアドレスの形をご確認ください" });
      await inTurn(p.id, async () => {
        const end = new Date(at.getTime() + p.minutes * 60e3);
        const c = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE email=$2)::int AS same,
            count(*) FILTER (WHERE created_at > now() - interval '10 minutes' AND at < $4::timestamptz AND at + minutes * interval '1 minute' > $3::timestamptz)::int AS hit
          FROM mc_book_me_guests WHERE page_id=$1 AND created_at > now() - interval '1 day'`, [p.id, g.email, at.toISOString(), end.toISOString()])).rows[0];
        if (c.n >= DAY_MAX || c.same >= MAIL_MAX) return res.status(429).json({ error: "ただいまご予約を受け付けられません。お手数ですが、担当者までご連絡ください" });
        // カレンダーを読み直して、画面に出す枠にまだあるか（営業時間外・休みの日・埋まった時間をまとめて断る）。
        //   hit は、いま入ったばかりで Google の空きにまだ出ていない予約のため
        const days = await daysOf(p);
        if (!days) throw new Error(`カレンダーを読めません（${p.owner}）`);
        if (c.hit || !days.some((d) => d.slots.some((s) => s.at === at.toISOString()))) {
          memo.delete(p.id);
          return res.status(409).json({ error: "その時間は、ちょうど埋まってしまいました。お手数ですが、別の時間をお選びください" });
        }
        const room = await roomOf(p.owner).catch(() => "");
        const row = (await P().query(`INSERT INTO mc_book_me_guests (page_id, at, minutes, company, name, email, note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [p.id, at.toISOString(), p.minutes, g.company, g.name, g.email, g.note])).rows[0];
        let ev;
        try {
          //   説明はお客様にも見えるので、社内向けのことは書かない。予定の書きかえもお客様にはさせない
          ev = await createCalendarEvent(p.owner, { summary: `【日程調整】${g.company}／${g.name}様`, start: at.toISOString(), end: end.toISOString(), guests: [g.email], guestsCanModify: false, location: room,
            description: [`${g.company} ${g.name}様`, room ? `オンライン会議：${room}` : "オンライン会議の URL は、担当者よりご連絡いたします。", g.note ? `ご質問・ご要望：${g.note}` : ""].filter(Boolean).join("\n") });
          if (!ev || !ev.id) throw new Error("予定の番号が返ってきませんでした");
        } catch (e) { await P().query(`DELETE FROM mc_book_me_guests WHERE id=$1`, [row.id]).catch(() => {}); throw e; }
        memo.delete(p.id);
        //   予定はもうできているので、ここから先で失敗しても、お客様には「予約できた」と返す
        await P().query(`UPDATE mc_book_me_guests SET event_id=$2 WHERE id=$1`, [row.id, ev.id]).catch((e) => console.error("[mcbookme] 予約の控えを残せませんでした", row.id, e.message));
        console.log(`[mcbookme] 予約：${g.company} ${dayText(at)}（${p.owner}）`);
        res.json({ ok: true, at: at.toISOString(), minutes: p.minutes });
        //   お客様の画面を待たせないよう、返事をしてから送る
        sendGuide(p, row.id, g, at, end, room).then((err) => notifyPerson(p.owner, ["📅 *あなたの日程調整 URL から予約が入りました*", `　${g.company}／${g.name}様（${g.email}）`, `🕐 ${dayText(at)} から ${p.minutes}分`, g.note ? `お客様から：${g.note}` : "",
          err ? `⚠️ カレンダーの招待は送りましたが、会議室 URL の案内メールを送れませんでした：${err}。お客様に URL を連絡してください。` : "カレンダーに予定を入れ、会議室の URL の案内メールを、日程調整システムの名前でお客様へ送りました（あなたの Gmail の送信済みに残ります）。",
          "アポの記録には入っていません。アポにするときは MOCHICALL で会社を開いて記録してください。"].filter(Boolean).join("\n"))).catch(() => {});
      });
    } catch (e) {
      console.error("[mcbookme] 日程調整の予約", e.message);
      if (!res.headersSent) res.status(500).json({ error: "いまご予約できませんでした。少し時間をおいて、もう一度お試しください" });
    }
  });
}
