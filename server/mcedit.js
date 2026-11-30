// MOCHICALL：架電の記録を後から直す（2026-12-01 福井さん 第4段 Item 22）
//
// なぜ要るか：
//   記録の取り消し（元に戻す）は本人が15分以内だけ。あとで間違いに気づいても、取り消して記録し直すと
//   架電の日時が変わり、レポートの数も日もずれる。そこで「いつかけたか」は変えずに、中身だけを後から直せるようにする。
//
// 直せるもの：結果（到達と中身）・理由・メモ・次にかける日時・アポの日時・ヒアリング。
// 直せる人：本人は自分の記録、管理者は全員分（15分を過ぎても）。取り消した記録は直せない。
//
// 直したときにそろえるもの（ずれを残さない）：
//   ・履歴……だれが・いつ・何を（前→後）を mc_log_edits に1回ずつ残す。記録には直した回数（edit_n）を付ける
//   ・レポート……数は mc_call_logs をそのまま数えているので、記録を書き換えれば合う（かけた日時は変えない）
//   ・リードの状態……その会社のいちばん新しい記録を直したときだけ、次にかける日時・終わり・届かなかった回数を、記録のときと同じ決まりで付け直す。
//     あとに別の記録があるときは、リードの状態はそちらで決まっているので変えない
//   ・SF の活動……同じ活動の件名と本文を書き換える（消して作り直さない＝活動の日付を変えない）
//   ・SF のリードの項目・リードの状況……前に書いた値がそのままなら戻してから、直した中身で書き直す（ほかの人が直したあとなら触らない）
//   ・アポの予定……日時を直したら予定を動かして FS に知らせる。アポでなくしたら予定を消して FS に知らせる。アポにしたら記録のときと同じ流れ
//
// AI・有料のサービスは使わない（SF と Google のカレンダー・Chat だけ）。表は列と表の追加だけ（mccall.js の ensure）。
import { getCalendarEventState, patchCalendarEvent } from "./google.js";
import { notifyPerson } from "./chat.js";
import { sfUpdateRecord } from "./salesforce.js";
import { HEAR_KEYS, HEAR_ITEMS, cleanHearing, apoCheck, realName } from "./mchearing.js";
import { WHY_HUMAN, PAUSE_REASONS } from "./mccadence.js";

const clip = (v, n = 400) => String(v ?? "").replace(/<[^>]*>/g, "").trim().slice(0, n);
const iso = (d) => (d ? new Date(d).toISOString() : null);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const HEAR_LABEL = new Map(HEAR_ITEMS.map((x) => [x.type === "need" ? "need" : x.k, x.type === "need" ? "採用対象・課題感" : `${x.no || ""}${x.label}`]));

// ヒアリングを直す：送られてきた項目だけを入れ替える。空にして送られた項目は消す（間違えて入れた値を消せるように）。
//   決まった選択肢に無い値・形の崩れた値は、記録のときと同じく入れない（cleanHearing）
export function editHearing(old, raw) {
  if (!raw || typeof raw !== "object") return old || null;
  const c = cleanHearing(raw) || {}; const o = { ...(old || {}) };
  for (const k of HEAR_KEYS) {
    if (!(k in raw)) continue;
    const v = c[k];
    if (v === "" || v == null) delete o[k]; else o[k] = v;
  }
  return HEAR_KEYS.some((k) => o[k] !== "" && o[k] != null) ? o : null;
}
// 何が変わったか（前→後）。画面と履歴に同じものを出す。labelOf＝結果の名前を出す関数、timeText＝日時を読める形にする関数
export function diffLog(g, n, { labelOf = (o) => o, timeText = (d) => (d ? new Date(d).toISOString() : "") } = {}) {
  const out = []; const tx = (v) => (v == null || v === "" ? "（なし）" : String(v));
  if (g.reach !== n.reach || g.outcome !== n.outcome) out.push({ k: "result", label: "結果", old: labelOf(g.outcome), new: labelOf(n.outcome) });
  if ((g.reason || "") !== (n.reason || "")) out.push({ k: "reason", label: "理由", old: tx(g.reason), new: tx(n.reason) });
  if ((g.memo || "") !== (n.memo || "")) out.push({ k: "memo", label: "メモ", old: tx(g.memo), new: tx(n.memo) });
  if (iso(g.next_at) !== iso(n.next_at)) out.push({ k: "next_at", label: "次にかける日時", old: tx(timeText(g.next_at)), new: tx(timeText(n.next_at)) });
  if (iso(g.apo_at) !== iso(n.apo_at)) out.push({ k: "apo_at", label: "アポの日時", old: tx(timeText(g.apo_at)), new: tx(timeText(n.apo_at)) });
  const a = g.hearing || {}, b = n.hearing || {};
  for (const k of HEAR_KEYS) if (!same(a[k] === "" ? null : a[k], b[k] === "" ? null : b[k])) out.push({ k: `hearing.${k}`, label: `ヒアリング：${HEAR_LABEL.get(k) || k}`, old: tx(a[k]), new: tx(b[k]) });
  return out;
}
// 直したあとのリードの状態（その会社のいちばん新しい記録を直したときだけ使う）。記録のとき（/log）と同じ決まり：
//   届かなかった回数＝担当者と話せたら0・自動で掛け直す結果なら前の回数＋1・それ以外は前のまま。休ませたら0に戻す。
//   終わり＝もうかけない結果（時期が合わない等で休ませるときは除く）か、送って終わりの結果で次の日時が無いとき
export function leadAfter({ prev = {}, reach, outcome, reason, nextAt, parked = false, AUTO_RETRY, FINAL, now = new Date() }) {
  let streak = prev.miss_streak || 0, parkedAt = prev.parked_at || null;
  if (reach === "person") streak = 0; else if (AUTO_RETRY.has(outcome)) streak += 1;
  if (parked) { streak = 0; parkedAt = now.toISOString(); }
  const pause = outcome === "reject" && PAUSE_REASONS.includes(reason || "");
  const done = (FINAL.has(outcome) && !(pause && nextAt)) || (["doc_send", "inquiry", "blocked"].includes(outcome) && !nextAt);
  return { streak, parkedAt, done };
}

export function registerMcEdit(app, d) {
  const { P, guard, isAdmin, me, sfActor, nameMap, REACH, outcomeLabel, AUTO_RETRY, FINAL, NEED_CHOICES, REJECT_REASONS, GATE_REASONS,
    afterApo, undoApo, launchLater, sfWrite, sfLeadFill, taskFields, undoFills, undoStage, nextDefault, dayText, hhmm } = d;
  const isSfLead = (v) => /^00Q[0-9A-Za-z]{12,15}$/.test(String(v || ""));
  const jst = (t) => (t ? dayText(t) : "");

  // 直してよい記録か。取り消した記録は直せない（取り消しで SF の活動も予定も片付けてあるため）
  async function load(req, id) {
    const g = (await P().query(`SELECT * FROM mc_call_logs WHERE id=$1`, [id])).rows[0];
    if (!g) return { status: 404, error: "この記録は見つかりません" };
    if (g.undone) return { status: 400, error: "取り消した記録は直せません" };
    if (String(g.caller || "").toLowerCase() !== me(req) && !isAdmin(req)) return { status: 403, error: "直せるのは自分の記録だけです。ほかの人の記録は管理者に頼んでください" };
    const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [g.lead_id])).rows[0] || null;
    return { g, lead };
  }
  const historyOf = async (id, names) => (await P().query(`SELECT by_user, changes, note, at FROM mc_log_edits WHERE log_id=$1 ORDER BY at DESC, id DESC LIMIT 50`, [id])).rows
    .map((r) => ({ at: r.at, by: names.get(String(r.by_user || "").toLowerCase()) || r.by_user || "", changes: r.changes || [], note: r.note || "" }));

  // 直す窓に出す今の中身と、これまでに直した履歴
  app.get("/api/mccall/logs/:id/edit", guard(async (req, res) => {
    const r = await load(req, parseInt(req.params.id, 10)); if (r.error) return res.status(r.status).json({ error: r.error });
    const { g, lead } = r; const names = await nameMap();
    const h = {}; for (const k of HEAR_KEYS) if (g.hearing && g.hearing[k] != null && g.hearing[k] !== "") h[k] = g.hearing[k];
    res.json({ ok: true, log: { id: g.id, at: g.created_at, caller: names.get(String(g.caller || "").toLowerCase()) || g.caller || "", reach: g.reach, outcome: g.outcome, reason: g.reason || "",
        memo: g.memo || "", nextAt: g.next_at, apoAt: g.apo_at, hearing: h, edited: +g.edit_n || 0, sfErr: g.sf_edit_err || "" },
      company: (lead && lead.company) || "",
      // 相手が日時を指定した再架電の記録は、結果を変えると「指定再架電」の一覧とずれるので、結果は直せない
      lockResult: g.customer_quote ? "相手が日時を指定した再架電の記録なので、結果は直せません（取り消して記録し直してください）。メモ・日時・ヒアリングは直せます" : "",
      launched: !!(g.outcome === "apo" && g.sf_launch && g.sf_launch.ok && !g.sf_launch.already),
      history: await historyOf(g.id, names) });
  }));

  // アポの日時を直したとき：ここで作った予定（アポ獲得者と FS の2つ）の時刻だけを動かす。予定名・本文には触らない（カレンダーで直した中身を消さないため）
  async function moveApo(g, start, by) {
    const f = g.apo_flow || {}; const out = []; let mins = 60;
    const evs = ["isEv", "fsEv"].map((k) => (f[k] && f[k].ok && f[k].id ? { k, ...f[k] } : null)).filter(Boolean);
    for (const e of evs) { try { const s = await getCalendarEventState(e.owner, e.id, e.cal); if (s && s.status !== "cancelled" && s.start && s.end) { mins = Math.max(15, Math.round((new Date(s.end) - new Date(s.start)) / 60e3)); break; } } catch {} }
    const end = new Date(start.getTime() + mins * 60e3);
    const patch = { start: { dateTime: start.toISOString(), timeZone: "Asia/Tokyo" }, end: { dateTime: end.toISOString(), timeZone: "Asia/Tokyo" } };
    for (const e of evs) {
      const who = e.k === "isEv" ? "アポ獲得者" : `${(f.fs && f.fs.name) || "FS"}さん`;
      try { await patchCalendarEvent(e.owner, e.id, patch, e.cal); out.push(`${who}の予定を動かしました`); }
      catch (err) { out.push(`${who}の予定は動かせませんでした（${String(err.message || err).slice(0, 60)}）。カレンダーで直してください`); }
    }
    if (!evs.length) out.push("kinbot が作った予定が無いので、カレンダーは変えていません");
    // 日時を変えたことを残す（リードの「リスケ」の印に使う。アポイントの画面で直したとき＝apo-event と同じ形）
    await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(COALESCE(apo_flow,'{}'::jsonb), '{moved}',
        COALESCE(CASE WHEN jsonb_typeof(apo_flow->'moved') = 'array' THEN apo_flow->'moved' END, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('from', $3::text, 'to', $2::text, 'at', now(), 'by', $4::text)))
      WHERE id=$1 AND apo_flow IS NOT NULL`, [g.id, start.toISOString(), iso(g.apo_at), by]).catch(() => {});
    if (f.fs && f.fs.email && f.fs.email !== by) {
      const lead = (await P().query(`SELECT company FROM mc_call_leads WHERE id=$1`, [g.lead_id])).rows[0] || {};
      const n = await notifyPerson(f.fs.email, `🔁 *アポの日時が変わりました（MOCHICALL）*\n　${lead.company || ""}\n🕐 ${g.apo_at ? `${dayText(g.apo_at)} → ` : ""}${dayText(start)}〜${hhmm(end)}\n記録の直しで日時が変わりました。カレンダーの予定も動かしています。${f.mail && f.mail.ok ? "\n✉️ 先方への案内メール（下書き）は前の日時のままです。送る前に日時を直してください（送ったあとなら、新しい日時をご連絡ください）。" : ""}`).catch(() => null);
      out.push(n && n.ok ? `${f.fs.name}さんに日時の変更を知らせました` : `${f.fs.name}さんに Chat で知らせられませんでした。直接伝えてください`);
    }
    return out.join("。");
  }

  // SF にそろえる。refill＝リードの項目・リードの状況も書き直す（結果・理由・メモ・ヒアリングを直したとき）
  //   失敗しても記録の直しは残し、理由を sf_edit_err に残して画面に出す（黙って失敗しない）。書き直しは /edit/sf-retry
  async function pushSf(req, id, { refill = false, old = null, by = "" } = {}) {
    const out = [];
    const g = (await P().query(`SELECT g.*, c.sf_lead_id FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [id])).rows[0];
    if (!g || !isSfLead(g.sf_lead_id)) return "SF のリードと結びついていない会社なので、SF には書いていません";
    try {
      // 前の中身で書いたリードの項目・リードの状況を、書いたままなら戻す（old＝直す前の記録）
      if (refill && old) {
        for (const t of [await undoFills(req, old), old.sf_stage && old.sf_stage.new && old.sf_stage.old ? await undoStage(req, old) : ""]) if (t) out.push(t);
        await P().query(`UPDATE mc_call_logs SET sf_fill_done=false, sf_stage=NULL, sf_lead_err=NULL WHERE id=$1`, [id]);
        g.sf_fill_done = false; g.sf_stage = null;
      }
      if (!g.sf_task_id) {
        // まだ SF に活動が無い（書けていなかった）記録は、直した中身で今までどおり書く（リードの項目もここで書く）
        await P().query(`UPDATE mc_call_logs SET sf_err=NULL WHERE id=$1 AND sf_err IS NOT NULL`, [id]);
        await sfWrite(req, id);
        const a = (await P().query(`SELECT sf_task_id, sf_err FROM mc_call_logs WHERE id=$1`, [id])).rows[0] || {};
        if (!a.sf_task_id) throw new Error(a.sf_err || "SF の活動を書けませんでした");
        out.push("SF に活動を書きました");
      } else {
        const names = await nameMap(); const owner = await sfActor(req);
        const f = taskFields(g, names, `（${dayText(new Date())} に ${names.get(by) || by} が記録を直しました）`);
        try { await sfUpdateRecord(owner, "Task", g.sf_task_id, f); out.push("SF の活動を書き換えました"); }
        catch (e) {
          // SF で活動が消されていたら、直した中身で作り直す
          if (!/ENTITY_IS_DELETED|NOT_FOUND|INVALID_CROSS_REFERENCE_KEY|404/.test(String(e.message))) throw e;
          await P().query(`UPDATE mc_call_logs SET sf_task_id=NULL, sf_fill_done=$2 WHERE id=$1`, [id, refill ? false : g.sf_fill_done]);
          await sfWrite(req, id); out.push("SF の活動が消されていたので、作り直しました");
        }
        if (refill) {
          const day = new Date(new Date(g.created_at).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
          await sfLeadFill(owner, g, day);
          const a = (await P().query(`SELECT sf_lead_err, sf_stage FROM mc_call_logs WHERE id=$1`, [id])).rows[0] || {};
          if (a.sf_lead_err) out.push(a.sf_lead_err); else out.push("SF のリードの項目も直した中身でそろえました");
          // リードの状況は進めるだけで戻さない決まり。前に進めた分を戻せなかったとき（前の値が空だった）は、人が選び直せるように知らせる
          const os = old && old.sf_stage;
          if (os && os.new && !os.old && !(a.sf_stage && a.sf_stage.new)) out.push(`リードの状況は「${os.new}」のままです（前の値が空だったので戻していません。必要なら架電画面で選び直してください）`);
        }
      }
      await P().query(`UPDATE mc_call_logs SET sf_edit_err=NULL WHERE id=$1`, [id]);
    } catch (e) {
      const why = String(e.message || e).slice(0, 200);
      console.error("[mcedit] SF にそろえられませんでした", id, why);
      await P().query(`UPDATE mc_call_logs SET sf_edit_err=$2 WHERE id=$1`, [id, why]).catch(() => {});
      out.push(`SF の活動は書き換えられませんでした（${why.slice(0, 80)}）。直す窓の「SF に書き直す」でもう一度試せます`);
    }
    return out.join("。");
  }

  app.post("/api/mccall/logs/:id/edit", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {}; const u = me(req);
    const r = await load(req, id); if (r.error) return res.status(r.status).json({ error: r.error });
    const { g, lead } = r;
    if (!lead) return res.status(404).json({ error: "この記録のリードが見つかりません（消されたリードの記録は直せません）" });
    const now = new Date();
    // ---- 新しい中身をそろえる（送られてこなかった項目は今のまま）----
    const reach = b.reach != null ? String(b.reach) : g.reach, outcome = b.outcome != null ? String(b.outcome) : g.outcome;
    if (!REACH[reach] || !REACH[reach].outcomes[outcome]) return res.status(400).json({ error: "結果を選んでください" });
    const resultChanged = reach !== g.reach || outcome !== g.outcome;
    if (resultChanged && g.customer_quote) return res.status(400).json({ error: "相手が日時を指定した再架電の記録なので、結果は直せません。取り消して記録し直してください" });
    let reason = "";
    if (outcome === "reject" || outcome === "blocked") reason = b.reason != null ? clip(b.reason, 60) : resultChanged ? "" : g.reason || "";
    if (outcome === "reject" && !reason) return res.status(400).json({ error: "断られた理由を選んでください" });
    const memo = b.memo != null ? clip(b.memo, 2000) : g.memo || "";
    const hearing = reach === "person" && b.hearing && typeof b.hearing === "object" ? editHearing(g.hearing, b.hearing) : g.hearing || null;
    let apoAt = null;
    if (outcome === "apo") {
      apoAt = b.apoAt != null && b.apoAt !== "" ? new Date(b.apoAt) : g.apo_at ? new Date(g.apo_at) : null;
      if (!apoAt || isNaN(apoAt)) return res.status(400).json({ error: "アポの日時を入れてください" });
      const moved = iso(apoAt) !== iso(g.apo_at);
      if (moved && apoAt.getTime() < now.getTime() - 3600e3) return res.status(400).json({ error: "アポの日時は過去にはできません" });
      // アポに直すときも、記録のときと同じく必須のヒアリングがそろっていること（そろえずにアポにする抜け道にしない）
      if (g.outcome !== "apo") {
        const inf = lead.info || {};
        const ct = { name: realName(lead.gate && lead.gate.name) || realName(lead.person), mail: inf.email || ((inf.contacts || []).find((c) => c.email) || {}).email || "", tel: g.phone || lead.phone || "" };
        const ck = apoCheck(hearing || lead.hearing, ct, NEED_CHOICES);
        if (ck.block.length) return res.status(400).json({ error: `アポに直すには、ヒアリングの必須項目を埋めてください：${ck.block.join("、")}`, missing: ck.block });
      }
    }
    // 次にかける日時：送られてきたらその値（空＝なし）。送られてこず、結果を変えたときは、記録のときと同じ決まりで選び直す
    const nextGiven = Object.prototype.hasOwnProperty.call(b, "nextAt");
    let nextAt = g.next_at ? new Date(g.next_at) : null, why = null, parked = false, autoNext = false;
    if (nextGiven) {
      nextAt = b.nextAt ? new Date(b.nextAt) : null;
      if (nextAt && isNaN(nextAt)) return res.status(400).json({ error: "次にかける日時が正しくありません。選び直してください" });
    }
    const isLatest = ((await P().query(`SELECT id FROM mc_call_logs WHERE lead_id=$1 AND NOT undone ORDER BY created_at DESC, id DESC LIMIT 1`, [g.lead_id])).rows[0] || {}).id === g.id;
    const prev = g.prev || {};
    let streak0 = prev.miss_streak || 0; if (reach === "person") streak0 = 0; else if (AUTO_RETRY.has(outcome)) streak0 += 1;
    if (!nextGiven && resultChanged) {
      const nd = isLatest ? await nextDefault({ lead, logId: g.id, reach, outcome, reason, hearing, streak: streak0, now }) : null;
      nextAt = nd && nd.at ? new Date(nd.at) : null; why = nd ? nd.why || null : null; parked = !!(nd && nd.parked); autoNext = true;
    }
    if (g.customer_quote && (!nextAt || nextAt <= now) && iso(nextAt) !== iso(g.next_at)) return res.status(400).json({ error: "相手が指定した再架電の記録なので、次にかける日時は未来の日時にしてください" });
    if (outcome === "callback_req" && !nextAt) return res.status(400).json({ error: "掛け直す時刻を選んでください" });
    const n = { reach, outcome, reason: reason || null, memo: memo || null, next_at: nextAt, apo_at: apoAt, hearing };
    const changes = diffLog(g, n, { labelOf: (o) => outcomeLabel(o), timeText: jst });
    if (!changes.length) return res.status(400).json({ error: "変わったところがありません" });
    const has = (k) => changes.some((c) => c.k === k || c.k.startsWith(`${k}.`));

    // ---- 記録と履歴を書く（1つにまとめて。途中で止まって記録だけ変わる・履歴だけ残る、を防ぐ）----
    const before = { reach: g.reach, outcome: g.outcome, reason: g.reason, memo: g.memo, next_at: iso(g.next_at), apo_at: iso(g.apo_at), hearing: g.hearing || null, apo_who: g.apo_who || null };
    const c = await P().connect(); let leadNote = "";
    try {
      await c.query("BEGIN");
      const x = await c.query(`UPDATE mc_call_logs SET reach=$2, outcome=$3, reason=$4, memo=$5, next_at=$6, apo_at=$7, hearing=$8, edit_n=edit_n+1, edited_at=now(), edited_by=$9 WHERE id=$1 AND NOT undone`,
        [id, reach, outcome, n.reason, n.memo, nextAt, apoAt, hearing, u]);
      if (!x.rowCount) { await c.query("ROLLBACK"); return res.status(409).json({ error: "直している間に、この記録が取り消されました。画面を読み直してください" }); }
      await c.query(`INSERT INTO mc_log_edits (log_id, lead_id, by_user, changes, before, note) VALUES ($1,$2,$3,$4,$5,$6)`, [id, g.lead_id, u, JSON.stringify(changes), JSON.stringify(before), clip(b.note, 200) || null]);
      // リードの状態：いちばん新しい記録を直し、結果か次の日時が変わったときだけ
      if (isLatest && (resultChanged || has("next_at"))) {
        const la = resultChanged ? leadAfter({ prev, reach, outcome, reason, nextAt, parked, AUTO_RETRY, FINAL, now })
          : { streak: lead.miss_streak || 0, parkedAt: lead.parked_at || null, done: leadAfter({ prev, reach, outcome, reason, nextAt, AUTO_RETRY, FINAL, now }).done };
        const nextWhy = nextAt ? (autoNext ? why : has("next_at") ? WHY_HUMAN : lead.next_why) : null;
        await c.query(`UPDATE mc_call_leads SET last_outcome=$2, next_at=$3, next_why=$4, done=$5, miss_streak=$6, parked_at=$7 WHERE id=$1`, [g.lead_id, outcome, nextAt, nextWhy, la.done, la.streak, la.parkedAt]);
        leadNote = la.done ? "この会社は「終わり」にしました" : nextAt ? `次は ${jst(nextAt)} にかけます` : "この会社は「かける」に戻りました";
      } else if (!isLatest && (resultChanged || has("next_at"))) leadNote = "この会社にはあとの記録があるので、次にかける日時などの今の状態は変えていません";
      // リードの今のヒアリング：この記録で入れた値がそのまま残っている項目だけ直す（あとで聞き直した値は消さない）
      if (has("hearing")) {
        const lh = { ...(lead.hearing || {}) }; const a = g.hearing || {}, nb = hearing || {}; let touched = false;
        for (const k of HEAR_KEYS) {
          if (same(a[k] ?? null, nb[k] ?? null)) continue;
          if (lh[k] != null && lh[k] !== "" && !same(lh[k], a[k])) continue;   // あとの記録やほかの画面で入れ直した値
          if (nb[k] == null || nb[k] === "") delete lh[k]; else lh[k] = nb[k];
          touched = true;
        }
        if (touched) await c.query(`UPDATE mc_call_leads SET hearing=$2 WHERE id=$1`, [g.lead_id, HEAR_KEYS.some((k) => lh[k] != null && lh[k] !== "") ? lh : null]);
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      if (e.code === "23505") return res.status(409).json({ error: "同じ会社に、同じ日時の指定再架電がもうあります。日時をずらしてください" });
      throw e;
    } finally { c.release(); }
    console.log(`[mcedit] 記録 ${id} を直しました（${changes.map((x) => x.label).join("・")}）by ${u}`);

    // ---- アポの予定 ----
    const notes = [];
    let apo = null;
    try {
      if (g.outcome === "apo" && outcome !== "apo") {
        if (g.apo_flow) { const t = await undoApo(g); if (t) notes.push(t); }
        if (g.sf_launch && g.sf_launch.ok && !g.sf_launch.already) notes.push("SF の商談はもう立ち上げてあるので戻せません。SF で商談を失注にするか、消してください");
      } else if (g.outcome !== "apo" && outcome === "apo") {
        // アポを取ったのは記録した人。担当 FS・予定・知らせ・30分後の SF の立ち上げは、記録のときと同じ流れに乗せる
        apo = await afterApo({ user: String(g.caller || "").toLowerCase() }, id);
        launchLater(id);
        const warn = (apo && apo.warn) || [];
        notes.push(apo && apo.fs ? `担当 FS は ${apo.fs.name}さんです${warn.length ? "" : "。予定と知らせを済ませました"}` : "担当 FS はまだ決まっていません");
        notes.push(...warn);
      } else if (outcome === "apo" && has("apo_at")) notes.push(await moveApo(g, apoAt, u));
    } catch (e) { notes.push(`アポの予定の直しが途中で止まりました（${String(e.message).slice(0, 100)}）。アポイントの画面で確かめてください`); }

    // ---- SF ----
    const refill = resultChanged || has("reason") || has("memo") || has("hearing");
    const sf = await pushSf(req, id, { refill, old: g, by: u });
    res.json({ ok: true, changes, leadId: g.lead_id, leadNote, sf, notes, apo });
  }));

  // SF の活動に書けなかったときの書き直し（直した本人か管理者）
  app.post("/api/mccall/logs/:id/edit/sf-retry", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = await load(req, id); if (r.error) return res.status(r.status).json({ error: r.error });
    const sf = await pushSf(req, id, { refill: false, by: me(req) });
    const a = (await P().query(`SELECT sf_edit_err FROM mc_call_logs WHERE id=$1`, [id])).rows[0] || {};
    res.json({ ok: !a.sf_edit_err, sf, sfErr: a.sf_edit_err || "" });
  }));

  // 管理者：直した履歴の一覧（だれがいつ何を。新しい順）
  app.get("/api/mccall/log-edits", guard(async (req, res) => {
    const names = await nameMap(); const p = []; let w = "true";
    if (!isAdmin(req)) { p.push(me(req)); w = `(lower(e.by_user)=$1 OR lower(g.caller)=$1)`; }
    const rows = (await P().query(`SELECT e.id, e.log_id, e.by_user, e.changes, e.at, g.caller, g.created_at, c.company FROM mc_log_edits e
      LEFT JOIN mc_call_logs g ON g.id=e.log_id LEFT JOIN mc_call_leads c ON c.id=e.lead_id WHERE ${w} ORDER BY e.at DESC, e.id DESC LIMIT 200`, p)).rows;
    const nm = (v) => names.get(String(v || "").toLowerCase()) || v || "";
    res.json({ ok: true, items: rows.map((x) => ({ id: x.id, logId: x.log_id, at: x.at, by: nm(x.by_user), caller: nm(x.caller), calledAt: x.created_at, company: x.company || "", changes: x.changes || [] })) });
  }));
  return { REJECT_REASONS, GATE_REASONS };
}
