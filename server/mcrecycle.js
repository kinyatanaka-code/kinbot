// MOCHICALL：リサイクルの2週間ルールと復活／担当者不在の回し（2026-12-01 福井さん「第2段」Item 20）
//
// なぜ作ったか：
//   ① リサイクル（SF のリードの状況 89）は「いったん外して、時期を空けてまたかける」段階。kincall には 11/29 に田中さんの
//      「リサイクルになってから2週間は寝かせる」決まりが入ったが、MOCHICALL には無く、89 にしたその日にまた「かける」に出ていた。
//      そこで MOCHICALL でも、89 に入った日から 14日は「かける」に出さず（寝かせる）、日がたつか、先に熱くなる合図
//      （インテントの新しい動き・検討時期が今月か来月）が出たら「かける」に戻す（復活）。
//      ・入るきっかけ：MOCHICALL の架電画面でリードの状況を 89 にした／SF のリードの状況（夜に読み直す sfx.Status）が 89／
//        取り込んだときのステージ（seg.stage）が 89（MOCHICALL でまだステージを動かしていないものだけ）
//      ・寝かせている間もデータは消さない。担当・次回の予定・履歴はそのまま。「かける」に出さないだけ
//      ・復活したら、届かなかった回数（miss_streak）と休ませた印（parked_at）を0に戻し、新しい周回として数える。
//        SF のリードの状況は書き換えない（次に架電したとき mcstage.js の autoStage が 89 を「最初から」と見て 02 に進める）。
//        数千件を一度に SF へ書くと、SF の API と入力規則で止まる心配があるため
//      ・復活した会社は、7日の間「なぜこの順か」と架電画面に「リサイクルから復活」と出す（前回と時期・状況が変わっている前提で話すため）
//   ② 担当者不在の回し：掛け直しの型（mccadence.js：8回で休ませる・前回と違う時間帯）は11/19 から、
//      「いる時間」（施策①）と相手指定の再架電は 11/30 から入っている。足りなかったのは次の2つ。
//      ・受付で聞いた「いる時間」に2回かけても不在なら、その時間に固執せず、ほかの時間帯に回す（聞いた時間が合っていないため）
//      ・相手が指定した時刻（相手指定の再架電）にかけて不在だったら、次の平日の同じ時刻にかける（相手が言った時間帯を守る）
//      「ほかの人に回す」は自動ではしない。BALES の所有者をそのまま MOCHICALL の持ち主にする決まり（2026-11-26 福井さん）と
//      ぶつかるため。代わりに4回続いたら、受付で直通・いる時間を聞く／資料送付で先に接点を作る、を画面で勧める（今の作りのまま）。
//
// ここは DB を直接持たない。SQL の式と純粋な関数、それに mccall.js から部品を渡してもらう登録の関数だけ（node で直接試せるように）。

export const RECYCLE = {
  holdDays: 14,       // 寝かせる日数（kincall の 2週間ルールと同じ）
  whenSoonM: 1,       // 検討時期が今月・来月なら、14日を待たずに復活
  showDays: 7,        // 復活した印を「なぜこの順か」・架電画面に出す日数
};
export const ABSENT = {
  slotMissMax: 2,     // 受付で聞いた「いる時間」にかけて不在が続いたら、その時間を外す回数
};

// リサイクルの段階か（「89」「LS:89　リサイクル」「89：リサイクル」「リサイクル」のどれでも）
export function isRecycleStage(v) {
  const s = String(v || "").normalize("NFKC").trim();
  if (!s) return false;
  if (/^(LS\s*:\s*)?89(?!\d)/i.test(s)) return true;
  return /^(\d{2}\s*[:：]?\s*)?リサイクル$/.test(s.replace(/\s+/g, ""));
}
// SQL 版（Postgres の正規表現。isRecycleStage と同じ決まり）
export const RECYCLE_STAGE_RE = `^\\s*((LS\\s*:\\s*)?89([^0-9]|$)|([0-9]{2}\\s*[:：]?\\s*)?リサイクル\\s*$)`;
const stageExpr = (t) => `NULLIF(btrim(COALESCE(${t}.sfx->>'Status', ${t}.seg->>'stage', '')), '')`;

// 寝かせている（「かける」に出さない）リード
export const recycleHoldSql = (t = "c") => `(${t}.recycle_at IS NOT NULL AND ${t}.recycle_at > now() - interval '${RECYCLE.holdDays} days')`;

// 復活したときの理由の文（画面に出す）
export function reviveText(why, at) {
  const d = at ? new Date(new Date(at).getTime() + 9 * 3600e3) : null;
  const md = d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : "";
  return `リサイクルから復活${md ? `（${md}）` : ""}${why ? `：${why}` : ""}`;
}
// 復活した印を出す期間の中か
export function revivedRecently(revivedAt, now = Date.now()) {
  const t = revivedAt ? new Date(revivedAt).getTime() : NaN;
  return Number.isFinite(t) && t <= now && now - t < RECYCLE.showDays * 864e5;
}

// ---- ② 担当者不在の回し ----
// 受付で「いる時間」を聞いた回の後に、何回続けて担当者に届かなかったか（今回を含む）
//   logs：このリードの記録（新しい順。{ outcome, reach, gate, undone }）。heardNow：今回の記録で新しく「いる時間」を聞けた
//   AUTO：自動で掛け直す結果の集まり
export function slotMissCount(logs = [], { heardNow = false, auto = new Set() } = {}) {
  if (heardNow) return 0;
  let n = 1;   // 今回の不在
  for (const g of logs) {
    if (g.undone) continue;
    if (g.gate && String(g.gate.hours || "").trim()) return n;   // ここで聞いた。それより前は数えない
    if (g.reach === "person") return 0;                          // 担当者と話せたら、聞いた時間の当たり外れは数え直し
    if (auto.has(g.outcome)) n++;
  }
  return 0;   // 「いる時間」を聞いた記録が見つからない（手で直した・古いデータ）。聞いた時間はそのまま使う
}
// 相手が指定した時刻（相手指定の再架電）にかけて不在だったときの次の時刻：次の平日の同じ時刻
export function pinnedRetryAt(pinAt, now = new Date()) {
  const JST = 9 * 3600e3;
  const p = new Date(pinAt); if (isNaN(p)) return null;
  const pj = new Date(p.getTime() + JST); const h = pj.getUTCHours(), m = pj.getUTCMinutes();
  let x = new Date(now.getTime() + 864e5);
  while ([0, 6].includes(new Date(x.getTime() + JST).getUTCDay())) x = new Date(x.getTime() + 864e5);
  const xj = new Date(x.getTime() + JST); xj.setUTCHours(h, m, 0, 0);
  return { at: new Date(xj.getTime() - JST), hour: h, why: `相手が指定した時刻（${h}:${String(m).padStart(2, "0")}）にかけて不在だったので、次の平日の同じ時刻に掛け直し` };
}

// ---- mccall.js から呼ぶ部品（DB を使う） ----
//   deps：{ app, P, guard, adminOnly, getSettings, saveSettings, whenMonthsSql, isAdmin, me }
export function registerMcRecycle(deps) {
  const { app, P, adminOnly, getSettings, saveSettings, whenMonthsSql, me } = deps;
  let _cols = null;
  async function ensureRecycle() {
    if (_cols) return _cols;
    _cols = (async () => {
      for (const s of [`ADD COLUMN IF NOT EXISTS recycle_at TIMESTAMPTZ`, `ADD COLUMN IF NOT EXISTS recycle_why TEXT`,
        `ADD COLUMN IF NOT EXISTS revived_at TIMESTAMPTZ`, `ADD COLUMN IF NOT EXISTS revive_why TEXT`]) await P().query(`ALTER TABLE mc_call_leads ${s}`);
      await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_call_leads_recycle ON mc_call_leads(recycle_at) WHERE recycle_at IS NOT NULL`);
    })().catch((e) => { _cols = null; throw e; });
    return _cols;
  }
  //   止めたとき（settings.mcRecycleHoldOff）は、新しく入れない・復活もしない・「かける」で寝かせない（＝今までどおりに戻る）
  const offNow = async () => { _off = !!((await getSettings().catch(() => ({}))) || {}).mcRecycleHoldOff; return _off; };
  offNow().catch(() => {});

  // 架電画面でリードの状況を変えたとき（mccall.js の sf-status から呼ぶ）。89 にしたら今日から寝かせる。89 から外したら寝かせるのをやめる
  async function onStageSet(leadId, value, by) {
    await ensureRecycle();
    if (isRecycleStage(value)) {
      await P().query(`UPDATE mc_call_leads SET recycle_at = now(), recycle_why = $2 WHERE id = $1`, [leadId, `MOCHICALL で ${String(by || "").split("@")[0]} がリサイクル（89）にした`]);
    } else {
      await P().query(`UPDATE mc_call_leads SET recycle_at = NULL WHERE id = $1 AND recycle_at IS NOT NULL`, [leadId]);
    }
  }

  // 見回り（1時間ごと）：入る（SF・取り込みのステージが 89）→ 外れる（SF で 89 から動いた）→ 復活（14日・インテント・検討時期）
  let _busy = false, _last = null;
  async function tick({ dry = false } = {}) {
    if (_busy) return _last; _busy = true;
    try {
      await ensureRecycle();
      const st = stageExpr("c");
      //   取り込んだときのステージは古いことがあるので、MOCHICALL でステージを動かした会社（記録に sf_stage が残っている）は見ない。SF の今の値（sfx）はいつでも見る
      const enterW = `NOT c.done AND c.dup_of IS NULL AND c.recycle_at IS NULL AND c.revived_at IS NULL AND ${st} ~ '${RECYCLE_STAGE_RE}'
        AND (c.sfx->>'Status' IS NOT NULL OR NOT EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.sf_stage->>'new' IS NOT NULL))`;
      //   いつリサイクルになったかは残っていないので、最後にかけた日（MOCHICALL・BALES の新しい方）。かけた記録が無ければ今日
      const since = `COALESCE(GREATEST(c.last_at, CASE WHEN COALESCE(c.seg->>'extLast','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (c.seg->>'extLast')::timestamptz END), now())`;
      const leaveW = `c.recycle_at IS NOT NULL AND c.sfx->>'Status' IS NOT NULL AND c.sfx_at > c.recycle_at AND NOT (c.sfx->>'Status' ~ '${RECYCLE_STAGE_RE}')`;
      //   復活：14日たった／寝かせ始めてからインテントの新しい動きがあった／検討時期が今月か来月
      const intentW = `EXISTS (SELECT 1 FROM mc_intent_hits h WHERE h.ckey = c.seg->>'ckey' AND h.observed_at > c.recycle_at)`;
      const hasIntent = (await P().query(`SELECT to_regclass('mc_intent_hits') IS NOT NULL AS ok`)).rows[0].ok;
      const wm = whenMonthsSql ? whenMonthsSql("c") : null;
      const why = `CASE WHEN c.recycle_at <= now() - interval '${RECYCLE.holdDays} days' THEN '${RECYCLE.holdDays}日たった'
        ${hasIntent ? `WHEN ${intentW} THEN 'インテントの新しい動きがあった'` : ""}
        ${wm ? `WHEN (${wm}) BETWEEN 0 AND ${RECYCLE.whenSoonM} THEN '検討時期が近い（今月か来月）'` : ""} END`;
      const reviveW = `c.recycle_at IS NOT NULL AND NOT c.done AND (${why}) IS NOT NULL`;
      const cnt = async (w) => +(await P().query(`SELECT count(*) AS n FROM mc_call_leads c WHERE ${w}`)).rows[0].n;
      const out = { at: new Date().toISOString(), off: await offNow(), enter: await cnt(enterW), leave: await cnt(leaveW), revive: await cnt(reviveW),
        holding: await cnt(`${recycleHoldSql("c")} AND NOT c.done`) };
      if (dry || out.off) return (_last = { ...out, dry: true });
      //   入る：寝かせる日が過去14日より前のものは、もう寝かせ終わったものとして、復活の印も過去の日付で付ける（一度に何千件も「復活」の札が出ないように）
      out.entered = (await P().query(`UPDATE mc_call_leads c SET recycle_at = x.since, recycle_why = x.w,
          revived_at = CASE WHEN x.since <= now() - interval '${RECYCLE.holdDays} days' THEN x.since + interval '${RECYCLE.holdDays} days' END,
          revive_why = CASE WHEN x.since <= now() - interval '${RECYCLE.holdDays} days' THEN '入ったときにはもう${RECYCLE.holdDays}日たっていた' END
        FROM (SELECT c.id, ${since} AS since, CASE WHEN c.sfx->>'Status' ~ '${RECYCLE_STAGE_RE}' THEN 'SF のリードの状況がリサイクル（89）' ELSE '取り込んだときのステージがリサイクル（89）' END AS w
              FROM mc_call_leads c WHERE ${enterW}) x
        WHERE c.id = x.id`)).rowCount;
      //   すでに寝かせ終わったものは recycle_at を空にする（寝かせ中だけ recycle_at が入っている形にそろえる）
      await P().query(`UPDATE mc_call_leads SET recycle_at = NULL WHERE recycle_at IS NOT NULL AND revived_at IS NOT NULL AND revived_at >= recycle_at`);
      out.left = (await P().query(`UPDATE mc_call_leads c SET recycle_at = NULL WHERE ${leaveW}`)).rowCount;
      out.revived = (await P().query(`UPDATE mc_call_leads c SET revived_at = now(), revive_why = ${why}, recycle_at = NULL, miss_streak = 0, parked_at = NULL WHERE ${reviveW}`)).rowCount;
      if (out.entered || out.left || out.revived) console.log(`[mcrecycle] リサイクル：入った ${out.entered}・SF で外れた ${out.left}・復活 ${out.revived}（寝かせ中 ${out.holding}）`);
      return (_last = out);
    } finally { _busy = false; }
  }

  // 管理者：数を見る（GET）／止める・再開（POST { off: true|false }）／いますぐ回す（POST { run: true }）
  app.get("/api/mccall/recycle", adminOnly(async (req, res) => {
    const r = await tick({ dry: true });
    const by = (await P().query(`SELECT COALESCE(recycle_why,'') AS w, count(*) AS n FROM mc_call_leads c WHERE ${recycleHoldSql("c")} AND NOT c.done GROUP BY 1 ORDER BY 2 DESC`)).rows;
    const rv = (await P().query(`SELECT COALESCE(revive_why,'') AS w, count(*) AS n FROM mc_call_leads WHERE revived_at > now() - interval '${RECYCLE.showDays} days' GROUP BY 1 ORDER BY 2 DESC`)).rows;
    res.json({ ok: true, rule: RECYCLE, ...r, holdingBy: by.map((x) => ({ why: x.w, n: +x.n })), revivedBy: rv.map((x) => ({ why: x.w, n: +x.n })) });
  }));
  app.post("/api/mccall/recycle", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (typeof b.off === "boolean") { await saveSettings({ mcRecycleHoldOff: b.off }); _off = b.off; console.log(`[mcrecycle] リサイクルの見回りを${b.off ? "止めました" : "再開しました"} by ${me(req)}`); }
    res.json({ ok: true, ...(b.run ? await tick() : await tick({ dry: true })) });
  }));
  // 起動5分後に1回、そのあと1時間ごと（DB だけ。SF・AI・外のサービスは呼ばない）
  setTimeout(() => tick().catch((e) => console.error("[mcrecycle] 見回り", e.message)), 5 * 60e3).unref?.();
  setInterval(() => tick().catch((e) => console.error("[mcrecycle] 見回り", e.message)), 60 * 60e3).unref?.();
  //   「かける」の式に足す条件（止めているときは何も足さない）
  const holdWhere = (t) => (_off ? "" : ` AND NOT ${recycleHoldSql(t)}`);
  return { ensureRecycle, onStageSet, tick, holdWhere };
}
let _off = false;
