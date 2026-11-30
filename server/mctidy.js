// MOCHICALL：リストの整理（2026-12-01 福井さん 第4段 Item 22）
//
// なぜ要るか：
//   取り込み・試し・コピーでできたリストが増え、空のもの・全部終わったもの・だれもかけていないもの・同じ名前のものが混ざっている。
//   リストが多いと、割り振りやレポートで選び間違える。使っていないリストを見つけて、管理者が1件ずつ「閉じる」「まとめる」を選べるようにする。
//
// 決まり（こわさないために）：
//   ・自動では何もしない。候補を出すだけで、閉じる・まとめるのは管理者が1件ずつ押したとき
//   ・消さない。閉じる＝リストを閉じる印を付けるだけ（中のリード・架電の記録はそのまま。元に戻せる）
//   ・まとめる＝リードを移し先のリストへ移して、元のリストを閉じる。リードの担当（だれの持ちか）は変えない＝メンバー別の表示は変わらない
//     （「選んだリードを移す」は担当を外すが、整理では外さない）
//   ・「今日かけるリスト」の入れ先・ナーチャリングの引き継ぎの入れ先は、仕組みが使っているので整理の候補にしない・閉じさせない
//   ・担当が付いた未完了の会社が残るリストは閉じさせない（メンバーの「かける」から消えるため）。先にまとめる
//   ・まとめられるのは、商材・保管かどうか・履歴を伏せるか・リード元が同じリストどうしだけ
//     （違うと、「かける」に出る条件や見え方が変わってしまうため）
//   ・前後で件数が合うことを、同じ処理（トランザクション）の中で確かめる。合わなければ何も変えずに止める
//   ・だれがいつ何をしたかを mc_tidy_log に残し、1回ずつ元に戻せる
// AI・外のサービスは使わない（DB だけ）。自動で回る処理も足さない。
import { dbPool } from "./db.js";
import { WHO } from "./mccuts.js";

const P = () => dbPool();
const BIZ = "MOCHICA";
export const IDLE_DAYS = 60;
// 名前を比べる形：全角半角・空白・「コピー」「(2)」「_2」などの枝番を落とす（同じリストを作り直した・写したものを見つけるため）
export function nameKey(name) {
  return String(name || "").normalize("NFKC").toLowerCase()
    .replace(/[（(\[【][^）)\]】]*(コピー|copy|写し|複製|\d+)[^）)\]】]*[）)\]】]/g, "")
    .replace(/(のコピー|コピー|copy)\s*\d*$/g, "").replace(/[\s_\-－ー・]+\d{1,2}$/g, "").replace(/\s+/g, "").trim();
}
// 候補を決める（DB は読まない・試験用の純関数）。lists＝閉じていないリストと数字。返すのは候補だけ
//   kinds：empty＝空／finished＝全部終わった／idle＝60日以上だれもかけていない／dup＝同じ名前・同じ BALES のリスト
export function judgeLists(lists, now = Date.now()) {
  const byKey = new Map();
  for (const l of lists) {
    if (l.today_src || l.handover_src) continue;
    const keys = [`n:${nameKey(l.name)}|${l.product || "mochica"}|${l.stock ? 1 : 0}`]; if (l.bales_key) keys.push(`b:${l.bales_key}`);
    for (const k of keys) { if (k === `n:|${l.product || "mochica"}|${l.stock ? 1 : 0}`) continue; (byKey.get(k) || byKey.set(k, []).get(k)).push(l); }
  }
  const dupOf = new Map();
  for (const g of byKey.values()) {
    if (g.length < 2) continue;
    // 残す側＝会社がいちばん多いリスト。同じなら名前の短いほう（「コピー」などの付いていない元のリスト）、それも同じなら古いほう。ほかをそこへまとめる候補にする
    const len = (l) => String(l.name || "").normalize("NFKC").replace(/\s+/g, "").length;
    const keep = [...g].sort((a, b) => b.total - a.total || len(a) - len(b) || new Date(a.created_at) - new Date(b.created_at))[0];
    for (const l of g) if (l.id !== keep.id && !dupOf.has(l.id)) dupOf.set(l.id, keep);
  }
  const out = [];
  for (const l of lists) {
    if (l.today_src || l.handover_src) continue;
    const kinds = [], why = [];
    const age = (now - new Date(l.created_at).getTime()) / 86400e3;
    const lastUse = Math.max(l.last_call ? new Date(l.last_call).getTime() : 0, l.last_added ? new Date(l.last_added).getTime() : 0);
    if (l.total === 0) { if (age >= 1) { kinds.push("empty"); why.push("会社が1件も入っていません"); } }
    else if (l.open === 0) { kinds.push("finished"); why.push(`${l.total}社すべて終わっています`); }
    else if (!l.stock && age >= IDLE_DAYS && (!lastUse || (now - lastUse) / 86400e3 >= IDLE_DAYS) && !l.next_n) { kinds.push("idle"); why.push(`${IDLE_DAYS}日以上、架電も取り込みもありません（未完了 ${l.open}社）`); }
    const keep = dupOf.get(l.id);
    if (keep) { kinds.push("dup"); why.push(`「${keep.name}」と同じ${l.bales_key && keep.bales_key === l.bales_key ? " BALES のリスト" : "名前"}です`); }
    if (!kinds.length) continue;
    // 勧める操作：担当の付いた未完了の会社があれば「まとめる」、無ければ「閉じる」（重複は中身があればまとめる）
    const suggest = l.assigned_open > 0 || (keep && l.total > 0) ? "merge" : "close";
    out.push({ id: l.id, kinds, why: why.join("。"), suggest, mergeTo: keep ? keep.id : null });
  }
  return out;
}
// まとめてよい組み合わせか（DB は読まない）。だめなら理由、よければ注意（warn）とメンバーの足し方
export function mergeCheck(from, to) {
  if (!from || !to) return { error: "リストが見つかりません" };
  if (from.id === to.id) return { error: "同じリストにはまとめられません。別のリストを選んでください" };
  if (from.closed) return { error: "まとめる元のリストはもう閉じています" };
  if (to.closed) return { error: "まとめ先のリストは閉じています。開いているリストを選んでください" };
  if (from.today_src || from.handover_src) return { error: "「今日かけるリスト」の入れ先・ナーチャリングの引き継ぎの入れ先は、仕組みが使っているのでまとめられません" };
  if (to.today_src || to.handover_src) return { error: "「今日かけるリスト」の入れ先・ナーチャリングの引き継ぎの入れ先には、まとめられません（仕組みが中身を入れ替えるリストのため）。ほかのリストを選んでください" };
  if ((from.product || "mochica") !== (to.product || "mochica")) return { error: "商材が違うリストはまとめられません（MOCHICA とキャリミキは分けてかける決まりです）" };
  if (!!from.stock !== !!to.stock) return { error: from.stock ? "保管のリストは、保管のリストにだけまとめられます（かけるリストにまとめると、いっせいに「かける」に出てしまうため）" : "かけるリストは、保管のリストにはまとめられません（「かける」から消えてしまうため）" };
  if (!!from.hide_history !== !!to.hide_history) return { error: "過去の履歴を伏せるリストと見せるリストは、まとめられません（履歴の見え方が変わるため）" };
  if (String(from.lead_source || "") !== String(to.lead_source || "")) return { error: "リード元が違うリストはまとめられません（「かける」に出す条件が変わるため）。先にリストのリード元をそろえてください" };
  const fm = (from.members || []).map((x) => String(x).toLowerCase()), tm = (to.members || []).map((x) => String(x).toLowerCase());
  const warn = []; let members = null;
  if (tm.length) {
    if (!fm.length) return { error: "まとめ先のリストはメンバーが限られています。元のリストは全員がかけられるので、まとめると今かけられる人がかけられなくなります。メンバーを限っていないリストを選んでください" };
    const add = fm.filter((x) => !tm.includes(x));
    if (add.length) { members = [...tm, ...add]; warn.push(`まとめ先のメンバーに、元のリストのメンバー ${add.length}人を足します（担当の会社が「かける」に出なくならないように）`); }
  } else if (fm.length) warn.push("まとめ先はメンバーを限っていないので、まだ担当の付いていない会社は MOCHICA の全員がかけられるようになります");
  return { ok: true, warn, members };
}

let _ready = null;
export function ensureTidy() {
  if (_ready) return _ready;
  _ready = P().query(`CREATE TABLE IF NOT EXISTS mc_tidy_log (id SERIAL PRIMARY KEY, kind TEXT NOT NULL, from_id INT, to_id INT, from_name TEXT, to_name TEXT, by_user TEXT,
    lead_ids INT[], info JSONB, at TIMESTAMPTZ DEFAULT now(), undone_at TIMESTAMPTZ, undone_by TEXT)`).catch((e) => { _ready = null; throw e; });
  return _ready;
}

export function registerMcTidy(app, { adminOnly, me, nameMap }) {
  const SEL = `SELECT l.id, l.name, l.note, l.stock, l.closed, COALESCE(l.today_src,false) AS today_src, COALESCE(l.handover_src,false) AS handover_src, COALESCE(l.product,'mochica') AS product,
      l.members, l.lead_source, l.hide_history, l.bales_key, l.created_at`;
  const one = async (q, id) => (await q(`${SEL} FROM mc_call_lists l WHERE l.id=$1 AND l.biz=$2`, [id, BIZ])).rows[0] || null;
  const num = (r) => ({ ...r, total: +r.total, open: +r.open, assigned_open: +r.assigned_open, next_n: +r.next_n });
  // 担当つき＝MOCHICALL の担当か、リスト管理（BALES）の行の担当・渡した印がある会社（メンバー別に数えられている会社）
  async function stats() {
    const run = (who) => P().query(`${SEL},
        count(c.id) AS total, count(c.id) FILTER (WHERE NOT c.done AND c.dup_of IS NULL) AS open,
        count(c.id) FILTER (WHERE NOT c.done AND c.dup_of IS NULL AND (c.assigned_to IS NOT NULL OR (${who}) IS NOT NULL)) AS assigned_open,
        count(c.id) FILTER (WHERE NOT c.done AND c.next_at IS NOT NULL) AS next_n, max(c.created_at) AS last_added,
        (SELECT max(g.created_at) FROM mc_call_logs g WHERE g.list_id = l.id AND NOT g.undone) AS last_call
      FROM mc_call_lists l LEFT JOIN mc_call_leads c ON c.list_id = l.id WHERE l.biz=$1 AND NOT l.closed GROUP BY l.id ORDER BY l.created_at DESC`, [BIZ]);
    let r;
    // リスト管理の表がまだ無い環境（BALES を一度も取り込んでいない）では、MOCHICALL の担当だけで数える
    try { r = await run(WHO); } catch (e) { if (e.code !== "42P01") throw e; r = await run("NULL::text"); }
    return r.rows.map(num);
  }
  // 全部のリード数（閉じたリストの分も入れる）。整理の前後で変わらないことを確かめるのに使う
  const totalLeads = async (q) => +(await q(`SELECT count(*) AS n FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE l.biz=$1`, [BIZ])).rows[0].n;
  const countOf = async (q, id) => +(await q(`SELECT count(*) AS n FROM mc_call_leads WHERE list_id=$1`, [id])).rows[0].n;

  app.get("/api/mccall/tidy", adminOnly(async (req, res) => {
    await ensureTidy();
    const lists = await stats(); const names = await nameMap(); const cands = judgeLists(lists);
    const cm = new Map(cands.map((x) => [x.id, x]));
    const log = (await P().query(`SELECT id, kind, from_id, to_id, from_name, to_name, by_user, info, at, undone_at, COALESCE(array_length(lead_ids,1),0) AS n FROM mc_tidy_log ORDER BY id DESC LIMIT 20`)).rows;
    res.json({ ok: true, idleDays: IDLE_DAYS, total: await totalLeads((s, p) => P().query(s, p)),
      lists: lists.map((l) => ({ id: l.id, name: l.name, stock: !!l.stock, product: l.product, total: l.total, open: l.open, assignedOpen: l.assigned_open, lastCall: l.last_call, createdAt: l.created_at,
        guard: l.today_src ? "今日かけるリストの入れ先" : l.handover_src ? "ナーチャリングの引き継ぎの入れ先" : "", cand: cm.get(l.id) || null })),
      log: log.map((x) => ({ id: x.id, kind: x.kind, from: x.from_name, to: x.to_name, by: names.get(String(x.by_user || "").toLowerCase()) || x.by_user || "", at: x.at, undone: !!x.undone_at, n: +x.n, info: x.info || {} })) });
  }));

  // 閉じる（1件ずつ）。dryRun＝何が起きるかだけ返す
  app.post("/api/mccall/tidy/close", adminOnly(async (req, res) => {
    await ensureTidy(); const id = parseInt((req.body || {}).id, 10); const u = me(req);
    const l = (await stats()).find((x) => x.id === id);
    if (!l) return res.status(404).json({ error: "このリストは見つからないか、もう閉じています" });
    if (l.today_src || l.handover_src) return res.status(400).json({ error: "「今日かけるリスト」の入れ先・ナーチャリングの引き継ぎの入れ先は、仕組みが使っているので閉じられません" });
    if (l.assigned_open > 0) return res.status(400).json({ error: `担当が付いている未完了の会社が ${l.assigned_open} 社あります。閉じるとメンバーの「かける」から消えるので、先に「まとめる」でほかのリストへ移してください` });
    const info = { total: l.total, open: l.open };
    if ((req.body || {}).dryRun) return res.json({ ok: true, dryRun: true, name: l.name, ...info, warn: l.open ? [`未完了の ${l.open} 社（担当なし）が「かける」に出なくなります`] : [] });
    const q = (s, p) => P().query(s, p); const before = await totalLeads(q);
    const x = await P().query(`UPDATE mc_call_lists SET closed=true WHERE id=$1 AND NOT closed`, [id]);
    if (!x.rowCount) return res.status(409).json({ error: "このリストはもう閉じています" });
    const after = await totalLeads(q);
    const lg = (await P().query(`INSERT INTO mc_tidy_log (kind, from_id, from_name, by_user, info) VALUES ('close',$1,$2,$3,$4) RETURNING id`, [id, l.name, u, JSON.stringify({ ...info, before, after })])).rows[0];
    console.log(`[mctidy] リスト ${id}「${l.name}」を閉じました（${l.total}社・未完了${l.open}）by ${u}`);
    res.json({ ok: true, log: lg.id, name: l.name, ...info, before, after, match: before === after });
  }));

  // まとめる（1件ずつ）：from のリードを to へ移して from を閉じる。担当は変えない。dryRun＝件数だけ
  app.post("/api/mccall/tidy/merge", adminOnly(async (req, res) => {
    await ensureTidy(); const b = req.body || {}; const fromId = parseInt(b.from, 10), toId = parseInt(b.to, 10); const u = me(req);
    const c = await P().connect();
    try {
      await c.query("BEGIN");
      const q = (s, p) => c.query(s, p);
      // 2つのリストを番号の小さい順に押さえる（同時に逆向きのまとめを押しても、お互いを待ち合って止まらないように）
      await q(`SELECT id FROM mc_call_lists WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [[fromId, toId]]);
      const from = await one(q, fromId), to = await one(q, toId);
      const ck = mergeCheck(from, to);
      if (ck.error) { await c.query("ROLLBACK"); return res.status(400).json({ error: ck.error }); }
      const nFrom = await countOf(q, fromId), nTo = await countOf(q, toId), all0 = await totalLeads(q);
      // 移し先に同じリード（同じ取り込み元の同じ行）がもうあるものは移さない（二重にしない）。元のリストに残り、リストごと閉じる
      const stay = +(await q(`SELECT count(*) AS n FROM mc_call_leads c WHERE c.list_id=$1 AND EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$2 AND d.src=c.src AND d.src_key=c.src_key)`, [fromId, toId])).rows[0].n;
      const assigned = +(await q(`SELECT count(*) AS n FROM mc_call_leads c WHERE c.list_id=$1 AND NOT c.done AND c.assigned_to IS NOT NULL`, [fromId])).rows[0].n;
      const plan = { from: from.name, to: to.name, move: nFrom - stay, stay, assigned, fromBefore: nFrom, toBefore: nTo, warn: [...ck.warn, ...(stay ? [`移し先に同じリードがある ${stay} 社は移さず、閉じる元のリストに残します（消しません）`] : [])] };
      if (b.dryRun) { await c.query("ROLLBACK"); return res.json({ ok: true, dryRun: true, ...plan, fromAfter: stay, toAfter: nTo + nFrom - stay }); }
      const moved = (await q(`UPDATE mc_call_leads c SET list_id=$2, locked_by=NULL, locked_at=NULL
        WHERE c.list_id=$1 AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$2 AND d.src=c.src AND d.src_key=c.src_key) RETURNING c.id`, [fromId, toId])).rows.map((r) => r.id);
      if (ck.members) await q(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [toId, ck.members]);
      await q(`UPDATE mc_call_lists SET closed=true WHERE id=$1`, [fromId]);
      const aFrom = await countOf(q, fromId), aTo = await countOf(q, toId), all1 = await totalLeads(q);
      // 前後で件数が合うこと：2つのリストの合計も、全体の件数も変わらない。合わなければ何も変えずに止める
      if (aFrom + aTo !== nFrom + nTo || all1 !== all0 || aTo !== nTo + moved.length) {
        await c.query("ROLLBACK");
        return res.status(500).json({ error: `前後で件数が合わなかったので、何も変えずに止めました（前 ${nFrom}+${nTo}・後 ${aFrom}+${aTo}）。もう一度試して、同じなら管理者に知らせてください` });
      }
      const info = { ...plan, fromAfter: aFrom, toAfter: aTo, before: all0, after: all1, toMembers: ck.members ? to.members || [] : null };
      const lg = (await q(`INSERT INTO mc_tidy_log (kind, from_id, to_id, from_name, to_name, by_user, lead_ids, info) VALUES ('merge',$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [fromId, toId, from.name, to.name, u, moved, JSON.stringify(info)])).rows[0];
      await c.query("COMMIT");
      console.log(`[mctidy] リスト ${fromId}「${from.name}」を ${toId}「${to.name}」へまとめました（移した ${moved.length}・残した ${aFrom}。前後 ${nFrom + nTo}→${aFrom + aTo}）by ${u}`);
      res.json({ ok: true, log: lg.id, ...info, moved: moved.length, match: true });
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
  }));

  // 元に戻す（1回ずつ）：閉じたリストを開く／まとめたリードを元のリストへ戻して開く。そのあとでほかへ移されたリードは動かさない
  app.post("/api/mccall/tidy/undo", adminOnly(async (req, res) => {
    await ensureTidy(); const id = parseInt((req.body || {}).id, 10); const u = me(req);
    const c = await P().connect();
    try {
      await c.query("BEGIN"); const q = (s, p) => c.query(s, p);
      const lg = (await q(`SELECT * FROM mc_tidy_log WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!lg) { await c.query("ROLLBACK"); return res.status(404).json({ error: "この整理の記録は見つかりません" }); }
      if (lg.undone_at) { await c.query("ROLLBACK"); return res.status(409).json({ error: "この整理はもう元に戻してあります" }); }
      const all0 = await totalLeads(q); let back = 0, kept = 0;
      if (lg.kind === "merge") {
        const ids = lg.lead_ids || [];
        // 戻すときも、元のリストに同じリードがあるものは動かさない（二重にしない）
        back = (await q(`UPDATE mc_call_leads c SET list_id=$2, locked_by=NULL, locked_at=NULL WHERE c.id = ANY($1::int[]) AND c.list_id=$3
          AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$2 AND d.src=c.src AND d.src_key=c.src_key)`, [ids, lg.from_id, lg.to_id])).rowCount;
        kept = ids.length - back;
        const tm = lg.info && lg.info.toMembers;
        if (Array.isArray(tm)) await q(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [lg.to_id, tm]);
      }
      await q(`UPDATE mc_call_lists SET closed=false WHERE id=$1`, [lg.from_id]);
      const all1 = await totalLeads(q);
      if (all1 !== all0) { await c.query("ROLLBACK"); return res.status(500).json({ error: "前後で件数が合わなかったので、何も変えずに止めました" }); }
      await q(`UPDATE mc_tidy_log SET undone_at=now(), undone_by=$2 WHERE id=$1`, [id, u]);
      await c.query("COMMIT");
      console.log(`[mctidy] 整理 ${id}（${lg.kind}）を元に戻しました（戻した ${back}・動かさなかった ${kept}）by ${u}`);
      res.json({ ok: true, kind: lg.kind, name: lg.from_name, back, kept, before: all0, after: all1, match: true });
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
  }));
}
