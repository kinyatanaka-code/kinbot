// MOCHICALL：前日リマインド（2026-12-15 福井さん「前日リマインドメールを送れるようにして」）
//   商談の前の日の朝8時（日本時間・平日。金曜は土日月の分）に、案内メールと同じくアポを取った人の Gmail から先方へ送り、担当 FS を CC に入れる。
//   福井さんが「自動でオン（田中さんの許可を取ってある）」「アポを取った人から」「前日の8:00」を選んだ。
//   Gmail の API は無料で、1日1回・その日の商談の数だけ送るので、費用はほぼ増えない。AI は使わない。
//   止めるときは設定 mcApoRemindOff を true にするか、環境変数 MC_APO_REMIND_OFF=1。
//   文面は server/mcapomail.js の apoRemindText（案内メールと同じ型・署名）。
//   試験：dev/mcaporemind_check.mjs（文面と送る日）・dev/mcaporemind_api_test.mjs（送る/送らない・送り直し・重さ）
import { dbPool } from "./db.js";
import { gmailSearchThreads, gmailGetThread, isConnected as googleConnected } from "./google.js";
import { notifyPerson } from "./mcchat.js";
import { jstDay } from "./mcnormalize.js";
import { apoRemindText, apoRemindRange, apoWhenText } from "./mcapomail.js";

// d は server/mccall.js の中の道具（アポの読み込み・宛先・会議室 URL・名乗り・送る Gmail など。案内メールと同じものを使うため渡してもらう）
export function registerMcApoRemind(app, d) {
  const { guard, isAdmin, me, nameMap, dayText, apoMailLoad, apoContact, apoMailTo, roomOf, senderOf, zoomPassOf, mailErrText, fsApoMin, gmailSend, notifyMailFail, getSettings, saveSettings, closersOf } = d;
  //   送るのは「案内メールが先方へ送れたアポ」だけ（宛先・会議室 URL が確かなものだけ。下書きのまま・手で対応したアポは宛先が確かでないので送らない）。
  //   リスケ失注・取り消したアポ・アポを取ってから12時間たっていないアポ（案内メールを送ったばかり）には送らない。
  //   送ったら apo_flow.remind に「どの日時の商談の分か（for）」を残す。日時を変えたアポは、新しい日時の前の日にもう一度送る。
  //   列は足さない（apo_flow の JSON に入れる。大きな表に列を足すと止まることがあるため）
  const REMIND_AT = "08:00", REMIND_GAP = 12 * 3600e3;
  const remindFor = (g) => new Date(g.apo_at).toISOString();
  // 送るか・送らないならなぜか。now は Date
  //   manual＝人がカードから送り直すとき（12時間の待ちは見ない。人が決めて押すので）
  function apoRemindState(g, now, manual = false) {
    const f = g.apo_flow || {}, m = f.mail || {}, r = f.remind || {};
    if (r.ok && r.for === remindFor(g)) return { send: false, state: "sent", why: "送信済み" };
    if (!g.apo_flow) return { send: false, state: "skip", why: "アポのあとの処理（予定・案内メール）が終わっていません" };
    if (f.lost) return { send: false, state: "skip", why: "リスケ失注にしたアポです" };
    if (!f.fs || !f.fs.email) return { send: false, state: "skip", why: "担当 FS が決まっていません" };
    if (!(m.sent || m.sentAt)) return { send: false, state: "skip", why: "案内メールが先方へ送られていないので送りません（宛先・Zoom の URL が確かでないため）" };
    if (new Date(g.apo_at).getTime() <= now.getTime()) return { send: false, state: "skip", why: "商談の時刻を過ぎています" };
    if (!manual && now.getTime() - new Date(g.created_at).getTime() < REMIND_GAP) return { send: false, state: "skip", why: "アポを取ってから12時間たっていません（案内メールを送ったばかりなので送りません）" };
    return { send: true, state: r.for === remindFor(g) && r.ok === false ? "ng" : "due", why: "" };
  }
  // 案内メールのスレッド（返信として送るため）。送ったときに残した threadId → 取った人の Gmail の送信済みを探す、の順。見つからなければ null
  async function apoRemindThread(owner, to, threadId) {
    let id = String(threadId || "");
    if (!id) { const ths = await gmailSearchThreads(owner, `in:sent to:${to} subject:"お打ち合わせ日程について" newer_than:60d`, 1); id = (ths[0] && ths[0].threadId) || ""; }
    if (!id) return null;
    const t = await gmailGetThread(owner, id);
    const first = (t.messages || []).find((x) => /お打ち合わせ日程について/.test(x.subject || "") && x.messageIdHeader);
    return first ? { threadId: id, msgId: first.messageIdHeader, subject: first.subject } : null;
  }
  // 1件送る。today＝送る日（日本時間の YYYY-MM-DD。本文の「明日」に使う）
  async function apoRemindSend(g, today) {
    const f = g.apo_flow || {}, setter = String(g.caller || "").toLowerCase();
    const closers = await closersOf(g).catch(() => []);
    const fs = closers.find((c) => c.email === f.fs.email) || { email: f.fs.email, name: f.fs.name || f.fs.email };
    if (!(await googleConnected(setter).catch(() => false))) return { ok: false, err: "アポを取った人の Google 連携がありません（設定 → 外部連携 → Google をつなぐ）" };
    // 会議室 URL は今の担当 FS のもの（FS を付け替えたアポは、新しい FS の URL で送る）
    const room = await roomOf(fs.email);
    if (!room) return { ok: false, err: `${fs.name}さんの会議室 URL（設定 → 登録リンク）が登録されていません` };
    const { person, email } = apoContact(g);
    const to = String((f.mail && f.mail.to) || "").trim() || (await apoMailTo(g, email, setter)).to;
    if (!to) return { ok: false, err: "お客様のメールアドレスが見つかりません" };
    const start = new Date(g.apo_at), end = new Date(start.getTime() + (Number(g.apo_min) || fsApoMin(fs)) * 60e3);
    let th = null; try { th = await apoRemindThread(setter, to, f.mail && f.mail.threadId); } catch {}
    const same = setter === fs.email;
    const [s, other, zoomPass] = await Promise.all([senderOf({ user: setter, headers: {} }), same ? null : senderOf({ user: fs.email, headers: {} }).catch(() => null), zoomPassOf(room).catch(() => "")]);
    const t = apoRemindText({ company: g.company || "", person, sender: { ...s, email: setter }, fsSei: other ? other.sei : "", sameAsFs: same,
      when: apoWhenText(start, end), start, today, room, fsMobile: same ? s.mobile : other ? other.mobile : "", zoomPass, replyTo: th ? th.subject : "" });
    const cc = same ? "" : fs.email;
    try {
      await gmailSend(setter, { to, cc, subject: t.subject, bodyText: t.bodyText, ...(th ? { threadId: th.threadId, inReplyTo: th.msgId, references: th.msgId } : {}) });
      console.log(`[mccall] 前日リマインドを送信：${g.company || ""} → ${to}（${setter} の Gmail${cc ? `・CC ${cc}` : ""}${th ? "・案内メールへの返信" : ""}）`);
      return { ok: true, to, cc, subject: t.subject, thread: !!th };
    } catch (e) {
      return { ok: false, to, notified: !!e.mcFailNotified, err: e.needScope ? "アポを取った人の Gmail で送る許可がありません（設定 → 外部連携 → Google をつなぎ直して Gmail を許可）" : mailErrText(String(e.message || e).slice(0, 160)) };
    }
  }
  const remindRows = (range, ids = null) => dbPool().query(`SELECT g.*, c.company, c.person, c.phone AS lead_phone, c.sf_lead_id, c.data, c.gate AS lead_gate, c.hearing AS lead_hearing, c.src AS lead_src
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id
      WHERE g.outcome='apo' AND NOT g.undone AND g.apo_at >= $1 AND g.apo_at < $2 ${ids ? "AND g.id = ANY($3::int[])" : ""} ORDER BY g.apo_at, g.id`,
    ids ? [range.from, range.to, ids] : [range.from, range.to]).then((r) => r.rows);
  let remindBusy = false;
  // まとめて送る。dry なら送らずに、送る・送らない（なぜ）の一覧だけ返す
  async function apoRemindRun({ by, range, dry = false, ids = null, manual = false }) {
    if (!dry && remindBusy) return { busy: true };
    if (!dry) remindBusy = true;
    try {
      const now = new Date(), names = await nameMap().catch(() => new Map());
      const rows = await remindRows(range, ids);
      const items = []; let sent = 0, ng = 0;
      for (const g of rows) {
        const f = g.apo_flow || {}, caller = String(g.caller || "").toLowerCase();
        const st = apoRemindState(g, now, manual);
        const item = { id: g.id, company: g.company || "", at: g.apo_at, setter: names.get(caller) || caller, fs: (f.fs && f.fs.name) || "", state: st.state, why: st.why };
        if (dry || !st.send) { items.push(item); continue; }
        const r = await apoRemindSend(g, range.today).catch((e) => ({ ok: false, err: mailErrText(String(e.message || e).slice(0, 160)) }));
        const rec = { ok: !!r.ok, for: remindFor(g), at: new Date().toISOString(), by, to: r.to || "", ...(r.cc ? { cc: r.cc } : {}), ...(r.thread ? { thread: true } : {}), ...(r.ok ? {} : { err: r.err || "" }) };
        await dbPool().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(apo_flow, '{remind}', $2::jsonb) WHERE id=$1 AND apo_flow IS NOT NULL`, [g.id, JSON.stringify(rec)]).catch(() => {});
        if (r.ok) sent++;
        else {
          ng++;
          console.warn(`[mccall] 前日リマインドを送れませんでした：${g.company || ""}（${caller}）：${r.err}`);
          // 送れなかったことは取った人に知らせる（黙って送られないままにしない）。先方には何も出ていない
          // チームの FS（社員）にもメールで知らせる（2026-12-15 福井さん）。Gmail で落ちたときは gmailSend の包みがもう知らせているので二重にしない
          if (!r.notified && notifyMailFail) await notifyMailFail(caller, { kind: "前日リマインド（自動）", to: r.to || (f.mail && f.mail.to) || "（お客様のメールが分からない）", subject: `${g.company || ""} 様 ${dayText(g.apo_at)} のお打ち合わせ前日のご連絡`, err: r.err }).catch(() => {});
          await notifyPerson(caller, `⚠️ *前日リマインドを送れませんでした（MOCHICALL）*\n　${g.company || ""}　${dayText(g.apo_at)}\n理由：${r.err}\nアポイントのタブのカードから送り直すか、あなたの Gmail から手で送ってください。`).catch(() => {});
        }
        items.push({ ...item, state: r.ok ? "sent" : "ng", why: r.ok ? "" : r.err });
        await new Promise((res) => setTimeout(res, 800));   // Gmail を続けて叩きすぎない
      }
      if (!dry && rows.length) console.log(`[mccall] 前日リマインド（${by}）：商談 ${rows.length}件 / 送信 ${sent}件 / 送れず ${ng}件`);
      return { total: rows.length, sent, ng, items };
    } finally { if (!dry) remindBusy = false; }
  }
  // アポイントのカードに出す状態（/api/mccall/apos の remind）
  function apoRemindView(g) {
    const r = (g.apo_flow || {}).remind;
    if (r && r.for === remindFor(g)) return r.ok ? { state: "sent", at: r.at, to: r.to || "" } : { state: "ng", at: r.at, why: r.err || "" };
    const st = apoRemindState(g, new Date());
    if (!st.send && st.state === "skip" && !/12時間/.test(st.why)) return { state: "skip", why: st.why };
    // 送る予定の日：商談の前の平日（月曜の商談は前の金曜）の8時
    const j = new Date(new Date(g.apo_at).getTime() + 9 * 3600e3); const d = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - 1));
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
    const plan = new Date(d.getTime() + 8 * 3600e3 - 9 * 3600e3);
    // 送る時刻を過ぎてから取ったアポ（前の日の8時より後に取った・12時間たっていない）は、自動では送らない
    return plan.getTime() < new Date(g.created_at).getTime() + REMIND_GAP ? { state: "skip", why: "前日の朝8時にはアポを取ってから12時間たっていないので、自動では送りません" } : { state: "plan", at: plan.toISOString() };
  }
  // 送れなかったアポを、カードから送り直す（押せるのは、アポを取った本人・担当の FS・管理者。案内メールの「送る」と同じ決まり）
  app.post("/api/mccall/logs/:id/apo-remind/send", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = await apoMailLoad(req, id); if (r.error) return res.status(r.status).json({ error: r.error });
    const range = { from: new Date(r.g.apo_at), to: new Date(new Date(r.g.apo_at).getTime() + 1), today: jstDay(new Date()) };
    const st = apoRemindState(r.g, new Date(), true);
    if (!st.send) return res.status(409).json({ error: st.why });
    const out = await apoRemindRun({ by: me(req), range, ids: [id], manual: true });
    if (out.busy) return res.status(409).json({ error: "いま前日リマインドをまとめて送っています。少し待ってからもう一度押してください" });
    const it = out.items[0] || {};
    if (it.state !== "sent") return res.status(400).json({ error: `送れませんでした：${it.why || "理由が分かりません"}` });
    res.json({ ok: true });
  }));
  // 管理者向け：送る日の一覧（送る・送らない・なぜ）と、今すぐ流す（自動が止まっていた日のため）。date＝送る日（日本時間）。省略は今日
  const remindRangeOf = (q) => { const d = /^\d{4}-\d{2}-\d{2}$/.test(String(q || "")) ? new Date(`${q}T09:00:00+09:00`) : new Date(); return apoRemindRange(d); };
  app.get("/api/mccall/apo-remind", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが見られます" });
    const range = remindRangeOf(req.query.date);
    if (!range) return res.json({ ok: true, none: "土日は前日リマインドを送りません（金曜に月曜の分まで送ります）", items: [] });
    const st = await getSettings().catch(() => ({}));
    res.json({ ok: true, on: process.env.MC_APO_REMIND_OFF !== "1" && !st.mcApoRemindOff, doneDay: st.mcApoRemindDay || "", at: REMIND_AT, today: range.today,
      from: range.from, to: range.to, ...(await apoRemindRun({ by: "下見", range, dry: true })) });
  }));
  app.post("/api/mccall/apo-remind/run", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが流せます" });
    if (!(req.body && req.body.confirm === true)) return res.status(400).json({ error: "先方にメールが届きます。確かめてから confirm:true を付けて送ってください" });
    const range = apoRemindRange(new Date());
    if (!range) return res.status(400).json({ error: "土日は送りません（金曜に月曜の分まで送ります）" });
    const out = await apoRemindRun({ by: `手で（${me(req)}）`, range });
    if (out.busy) return res.status(409).json({ error: "いま送っています。少し待ってから一覧を開き直してください" });
    res.json({ ok: true, ...out });
  }));
  // 毎朝8:00（平日）に1回。再起動しても同じ日に2回流さないよう、流した日を設定に残す（アポごとにも remind.for で2通にならない）
  setInterval(async () => {
    try {
      if (process.env.MC_APO_REMIND_OFF === "1" || remindBusy) return;
      //   8:00〜12:00 の間だけ設定を読む（ほかの時間は DB も読まない）
      const hm = new Date().toLocaleTimeString("sv-SE", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
      if (hm < REMIND_AT || hm >= "12:00") return;
      const range = apoRemindRange(new Date()); if (!range) return;
      const st = await getSettings().catch(() => null); if (!st || st.mcApoRemindOff || st.mcApoRemindDay === range.today) return;
      await saveSettings({ mcApoRemindDay: range.today });
      await apoRemindRun({ by: "自動（毎朝8:00）", range });
    } catch (e) { console.warn("[mccall] 前日リマインドの自動で送れませんでした", e.message); }
  }, 60e3).unref?.();
  return { apoRemindView, apoRemindRun };
}
