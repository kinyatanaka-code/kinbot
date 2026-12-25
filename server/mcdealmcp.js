// MOCHICALL の配る・グループ・記録をコネクタ（/shobo/mcp）から動かす道具（2026-12-21 福井さん
//   「MCP から MOCHICALL のリスト分配の変更、グループの追加、分配したグループからの実績を編集追加できるように」）。
//
// なぜこの形か：
//   - 中身は画面と同じ API を呼ぶだけ（mccall.js の __mcCallApi）。数え方・配り方・関所・知らせを二重に持たないため。
//     管理者かどうかも、そこで呼んだ人の権限で見る（管理者でなければ止まる）
//   - 書く・動かす操作は、どれも既定は下見で何も変えない。confirm=true のときだけ動かす（取り消しにくい操作を、人の「はい」なしに動かさない）
//   - 担当の付け替えは、ナーチャリング・追いかけ・資料送付の会社を外す（福井さんの選択。持っている人からはがさない＝2026-12-10 の決まりと同じ）
//   - AI も有料の外のサービスも呼ばない（データベースと、すでにある API だけ）
import { dbPool, listUsers, MC_CHASE_SQL, mcNurtureSql } from "./db.js";
import { foldPersonName } from "./mcname.js";
import { pushCounted } from "./mcpushcount.js";

const P = () => dbPool();
async function mcApi(method, path, req, opt) {
  const f = globalThis.__mcCallApi;
  if (typeof f !== "function") throw new Error("MOCHICALL がまだ準備できていません。少し待ってからもう一度お試しください");
  return f(method, path, req, opt);
}
async function names() {
  const m = new Map();
  for (const u of await listUsers().catch(() => [])) if (u && u.email) m.set(String(u.email).toLowerCase(), u.name || u.email);
  return m;
}
// 人の指定（メールか名前）→ メール。名前は空白・異体字をそろえて比べる。2人以上に当たったら止める（別の人に配らないため）
export function personOf(x, nm) {
  const s = String(x || "").trim(); if (!s) return { email: "" };
  if (s.includes("@")) return nm.has(s.toLowerCase()) ? { email: s.toLowerCase() } : { err: `「${s}」は kinbot のアカウントに見つかりません` };
  const f = foldPersonName(s); if (!f) return { err: `「${s}」がだれか分かりません` };
  const all = [...nm].map(([e, n]) => [e, foldPersonName(n)]);
  let hit = all.filter(([, n]) => n === f);
  if (!hit.length) hit = all.filter(([, n]) => n.startsWith(f));
  if (hit.length === 1) return { email: hit[0][0] };
  if (!hit.length) return { err: `「${s}」に当たる人がいません。メールで指定してください` };
  return { err: `「${s}」に当たる人が ${hit.length}人います（${hit.map(([e]) => nm.get(e)).join("・")}）。メールで指定してください` };
}
function peopleOf(list, nm) {
  const out = [];
  for (const x of Array.isArray(list) ? list : list ? [list] : []) { const r = personOf(x, nm); if (r.err) throw new Error(r.err); if (r.email) out.push(r.email); }
  return out;
}
const int = (v) => { const n = parseInt(v, 10); return n > 0 ? n : 0; };
const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? String(s) : "");

export const DEAL_TOOLS = [
  { name: "mochicall_groups", description: "【管理者だけ】MOCHICALL のグループ（保存した絞り込み）を見る・足す、グループから配った会社と実績を読む。"
    + "action=list：グループの一覧（件数・アポ率・担当あり／なし・だれに何件・今日の分に入れているか）。"
    + "action=add：グループを足す。name と filters（{inc:{切り口:[値]}, exc:{切り口:[値]}, q:キーワード, flow:4＝かけるリストの条件に合うものだけ, mode:\"any\"＝どれかを満たす}）。既定は下見（条件に合う件数・切り口ごとの値と件数）で保存しない。confirm=true で保存。切り口の名前（k）と値は下見の cuts に出る。取り込んだ元リードのリスト（mochicall_leads_import）なら {imp:{l:listKey, w:[[取り込んだ行の項目名,[値]]]}, flow:4} で、そのリストの行（すでに MOCHICALL にある会社も含む）を項目の値で絞れる。"
    + "action=members：グループの会社がだれに何件あるか。"
    + "action=companies：グループから配った会社（割り振り・今日の分に入れた分。取り消し・止めた分は除く）を1社ずつ：リード id・会社名・担当・配った日・最後の結果と日時・配った後の記録（記録 id・日時・かけた人・結果）。実績を直す・足すときはここの id を mochicall_log_write に渡す。"
    + "action=results：施策分析のグループの実績（from〜to の期間のコール・接続・アポ・お断りと率、そのほか全部・前の期間との差、今日の分・残り）。数え直しは裏で行うので、state=counting のときは少し待ってもう一度呼ぶ。",
    inputSchema: { type: "object", properties: {
      action: { type: "string", enum: ["list", "add", "members", "companies", "results"], description: "既定 list" },
      group: { type: "number", description: "members・companies・results：グループの id" },
      name: { type: "string", description: "add：グループの名前（60字まで）" },
      filters: { type: "object", description: "add：条件" },
      from: { type: "string", description: "results：はじめの日 YYYY-MM-DD（省くと直近）" },
      to: { type: "string", description: "results：おわりの日 YYYY-MM-DD" },
      fresh: { type: "boolean", description: "list・results：覚えている数を使わずに数え直す" },
      limit: { type: "number", description: "companies：件数（既定100・最大500）" },
      offset: { type: "number", description: "companies：読み始め" },
      confirm: { type: "boolean", description: "add：true のときだけ保存する" } } } },
  { name: "mochicall_deal", description: "【管理者だけ】MOCHICALL のリストの配り方を変える。どれも既定は下見で何も変えない。下見の結果を人に見せて「はい」をもらってから、返った token（assign・push）と confirm=true で実行する。"
    + "mode=assign：グループの担当なしの会社を、選んだ人（people）に配る（画面の「配る」と同じ。how=fill＝空きを埋める／even＝同じ件数ずつ。かけるリストの条件に合わない・ナーチャリングの会社は配らない）。"
    + "mode=assign_undo：いちばん新しい割り振り（id）を取り消す。"
    + "mode=push：グループの会社を選んだ人（people）の今日の分に先に入れる（画面の「今日に入れる」と同じ。持ち主がほかの人の会社は付け替える。ナーチャリングは持っている人のまま）。"
    + "mode=stop：今日の分に入れているグループ（push の id）を止める。id を省くと、いま入れているものの一覧。"
    + "mode=move：会社の担当を to の人へ付け替える（leads＝リード id の配列、または group と from＝いまの担当で選ぶ。1回300社まで）。ナーチャリング・追いかけ・資料送付の会社は付け替えない（下見の skip に理由つきで出る）。"
    + "人はメールか名前で指定できる（2人以上に当たる名前は止まる）。",
    inputSchema: { type: "object", properties: {
      mode: { type: "string", enum: ["assign", "assign_undo", "push", "stop", "move"] },
      group: { type: "number", description: "assign・push・move：グループの id" },
      people: { type: "array", items: { type: "string" }, description: "assign・push：配る人（メールか名前）" },
      how: { type: "string", enum: ["fill", "even"], description: "assign：既定 fill" },
      token: { type: "string", description: "assign・push：下見で返った token（confirm=true と一緒に）" },
      id: { type: "number", description: "assign_undo：割り振りの id／stop：push の id" },
      leads: { type: "array", items: { type: "number" }, description: "move：リード id" },
      from: { type: "string", description: "move：group と一緒に。いまの担当（メールか名前）" },
      to: { type: "string", description: "move：新しい担当（メールか名前）" },
      limit: { type: "number", description: "move：group で選ぶときの社数（既定100・最大300）" },
      confirm: { type: "boolean", description: "true のときだけ実行する" } }, required: ["mode"] } },
  { name: "mochicall_log_write", description: "【管理者だけ】MOCHICALL の架電の記録（実績）を読む・直す・足す。既定は下見で何も変えない。confirm=true で書く（画面の記録・直す窓と同じ処理：SF の活動もそろえる）。"
    + "action=get：記録1件（log）のいまの中身と、直した履歴。"
    + "action=edit：記録（log）を直す。直す項目だけ渡す（reach・outcome・reason・memo・apoAt・hearing）。"
    + "action=add：リード（lead）に記録を足す。reach（none＝つながらない／gate＝受付まで／person＝担当者と話せた）と outcome（none：no_answer・busy・voicemail・invalid・closed／gate：absent・blocked・callback_req・inquiry・ban・single／person：doc_send・follow・reject・inquiry・ban・single）。お断り（reject）は reason が要る。"
    + "caller（かけた人。省くと自分）を指定すると、その人の記録として残し、メモに代理で記録したことを書く。"
    + "アポ（outcome=apo）は caller（取った人）・fsEmail（担当 FS）・apoAt（日時。7日前〜120日後）で、管理者の代理アポと同じ流れ（予定・FS への知らせ・30分後の SF 立ち上げ）になる。",
    inputSchema: { type: "object", properties: {
      action: { type: "string", enum: ["get", "edit", "add"] },
      log: { type: "number", description: "get・edit：記録の id" },
      lead: { type: "number", description: "add：リードの id" },
      caller: { type: "string", description: "add：かけた人（メールか名前）" },
      reach: { type: "string", enum: ["none", "gate", "person"] },
      outcome: { type: "string" },
      reason: { type: "string", description: "お断りの理由・受付の断り文句" },
      memo: { type: "string" },
      nextAt: { type: "string", description: "add：次にかける日時（ISO）" },
      apoAt: { type: "string", description: "アポの日時（ISO）" },
      fsEmail: { type: "string", description: "add のアポ：担当 FS のメール" },
      person: { type: "string", description: "add のアポ：先方の担当者名" },
      hearing: { type: "object", description: "edit・add：聞いたこと" },
      confirm: { type: "boolean", description: "true のときだけ書く" } }, required: ["action"] } },
];

// ---- グループ ----
//   グループから配った会社（施策分析と同じ決まり：割り振り mc_flow_batches の items と、今日の分に入れた mc_grp_push_rows。取り消し・止めた分は除く）
async function groupCompanies(gid, { limit, offset }) {
  const has = (await P().query(`SELECT to_regclass('mc_flow_batches') IS NOT NULL AS b, to_regclass('mc_grp_push_rows') IS NOT NULL AS p`)).rows[0];
  const parts = [];
  if (has.b) parts.push(`SELECT x->>'l' AS l, x->>'k' AS k, b.at FROM mc_flow_batches b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.items) = 'array' THEN b.items ELSE '[]'::jsonb END) x
    WHERE b.undone_at IS NULL AND b.src->>'group' = ($1::int)::text`);
  if (has.p) parts.push(`SELECT r.list_key, r.row_key, p.at FROM mc_grp_push p JOIN mc_grp_push_rows r ON r.push_id = p.id WHERE ${await pushCounted("p")} AND p.group_id = $1::int`);
  if (!parts.length) return { total: 0, items: [] };
  const MEM = `WITH u AS (${parts.join(" UNION ALL ")}),
    mem AS (SELECT COALESCE(c.dup_of, c.id) AS lead, min(u.at) AS since FROM u JOIN mc_call_leads c ON c.src = 'bales' AND c.src_key = u.l || '|' || u.k GROUP BY 1)`;
  const total = +(await P().query(`${MEM} SELECT count(*)::int AS n FROM mem`, [gid])).rows[0].n;
  const rows = (await P().query(`${MEM} SELECT c.id, c.company, c.assigned_to, m.since, c.last_outcome, c.last_at, c.done,
      COALESCE((SELECT json_agg(json_build_object('log', g.id, 'at', g.created_at, 'caller', g.caller, 'reach', g.reach, 'outcome', g.outcome, 'reason', g.reason) ORDER BY g.created_at DESC)
        FROM (SELECT * FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.created_at >= m.since ORDER BY g.created_at DESC LIMIT 10) g), '[]') AS logs
    FROM mem m JOIN mc_call_leads c ON c.id = m.lead ORDER BY m.since DESC, c.id LIMIT $2 OFFSET $3`, [gid, limit, offset])).rows;
  return { total, items: rows };
}

async function groupsTool(a, req) {
  const act = a.action || "list", nm = await names(), nameOf = (e) => nm.get(String(e || "").toLowerCase()) || e || "";
  if (act === "list") {
    const g = await mcApi("GET", "/api/mccall/cuts/groups", req, { query: a.fresh ? { fresh: "1" } : {} });
    const pu = await mcApi("GET", "/api/mccall/flow/push", req, {}).catch(() => ({ items: [] }));
    return { items: g.items || [], pushing: (pu.items || []).filter((x) => !x.stop_at) };
  }
  if (act === "add") {
    const name = String(a.name || "").trim();
    if (!name) throw new Error("グループの名前（name）を入れてください");
    if (!a.filters || typeof a.filters !== "object") throw new Error("条件（filters）を入れてください。例 {\"inc\":{\"lost\":[\"検討時期相違\"]},\"flow\":4}");
    if (!a.confirm) {
      const c = await mcApi("POST", "/api/mccall/cuts", req, { body: { filters: a.filters } });
      return { preview: true, name, filters: c.filters, total: c.total, called: c.called, apo: c.apo, conn: c.conn,
        cuts: (c.cuts || []).map((x) => ({ k: x.k, label: x.label, values: (x.items || []).slice(0, 30).map((y) => ({ v: y.v, n: y.n })) })),
        note: "保存していません。この件数でよければ confirm=true でもう一度呼んでください" };
    }
    const r = await mcApi("POST", "/api/mccall/cuts/saved", req, { body: { name, filters: a.filters } });
    console.log(`[mcdealmcp] グループを足しました ${r.item && r.item.id}「${name}」by ${req.user}`);
    return { ok: true, item: r.item };
  }
  const gid = int(a.group); if (!gid) throw new Error("グループの id（group）を入れてください。action=list で分かります");
  if (act === "members") return mcApi("GET", "/api/mccall/cuts/groups/:id/members", req, { params: { id: String(gid) } });
  if (act === "companies") {
    await mcApi("GET", "/api/mccall/cuts/saved", req, {});   // 管理者かどうかの確かめ（読むのは DB だけなので、ここで止める）
    const limit = Math.min(500, int(a.limit) || 100), offset = Math.max(0, parseInt(a.offset, 10) || 0);
    const r = await groupCompanies(gid, { limit, offset });
    return { group: gid, total: r.total, offset, limit, items: r.items.map((x) => ({ ...x, assigned_to: nameOf(x.assigned_to), logs: (x.logs || []).map((g) => ({ ...g, caller: nameOf(g.caller) })) })) };
  }
  if (act === "results") {
    const q = {}; if (day(a.from)) q.from = day(a.from); if (day(a.to)) q.to = day(a.to); if (a.fresh) q.fresh = "1";
    const m = await mcApi("GET", "/api/mccall/measana", req, { query: q });
    if (!m.groups) return { state: m.state, error: m.error || "", from: m.from, to: m.to, note: "数えています。少し待ってからもう一度呼んでください" };
    const pick = (xs) => (Array.isArray(xs) ? xs.filter((x) => x.id === gid) : xs);
    const G = m.groups; const mine = gid ? { on: pick(G.on), off: pick(G.off), idle: pick(G.idle) } : G;
    return { state: m.state, at: m.at, from: m.from, to: m.to, prev: m.prev, minCalls: m.minCalls, group: gid, groups: mine };
  }
  throw new Error(`action「${act}」は使えません（list・add・members・companies・results）`);
}

// ---- 担当の付け替え：外す会社の見分け ----
//   ナーチャリング（ステージ・結果：ジャッジ・コネクト情報・営業フォロー・資料送付／追いかけリスト）は BALES の行の決まり（db.js mcNurtureSql）、
//   追いかけ（人が決めた掛け直しの約束）と、MOCHICALL で資料送付・営業フォローにした会社は MOCHICALL の記録で見る
export async function moveCheck(ids) {
  const rows = (await P().query(`SELECT c.id, c.company, c.assigned_to, l.closed, k.done, k.last_outcome,
      ${MC_CHASE_SQL("k")} AS chase,
      (NOT k.done AND k.last_outcome IN ('doc_send','follow')) AS mcnur,
      EXISTS (SELECT 1 FROM mochica_bales_rows r WHERE c.src = 'bales' AND position('|' IN c.src_key) > 0
        AND r.list_key = split_part(c.src_key, '|', 1) AND r.row_key = substr(c.src_key, position('|' IN c.src_key) + 1) AND ${mcNurtureSql("r.")}) AS bnur
    FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) JOIN mc_call_lists l ON l.id = c.list_id
    WHERE c.id = ANY($1::int[])`, [ids])).rows;
  return rows.map((r) => ({ ...r, why: r.closed ? "閉じたリスト" : r.chase ? "追いかけ（掛け直しの約束あり）" : r.mcnur ? (r.last_outcome === "doc_send" ? "資料送付" : "ナーチャリング（営業フォロー）") : r.bnur ? "ナーチャリング（リスト管理のステージ・結果・追いかけ）" : "" }));
}

async function dealTool(a, req) {
  const mode = String(a.mode || ""), nm = await names(), nameOf = (e) => nm.get(String(e || "").toLowerCase()) || e || "";
  if (mode === "assign") {
    if (a.confirm) {
      if (!a.token) throw new Error("下見で返った token を一緒に渡してください");
      const r = await mcApi("POST", "/api/mccall/flow/assign/run", req, { body: { token: String(a.token) } });
      console.log(`[mcdealmcp] グループを配りました #${r.id} ${r.n}件 by ${req.user}`);
      return r;
    }
    const gid = int(a.group); if (!gid) throw new Error("配るグループの id（group）を入れてください");
    const people = peopleOf(a.people, nm); if (!people.length) throw new Error("配る人（people）を入れてください");
    const r = await mcApi("POST", "/api/mccall/flow/assign/preview", req, { body: { src: { group: String(gid) }, people, how: a.how === "even" ? "even" : "fill", choose: true } });
    return { preview: true, ...r, note: "まだ配っていません。よければ token と confirm=true で呼んでください（15分で古くなります）" };
  }
  if (mode === "assign_undo") {
    const last = (await mcApi("GET", "/api/mccall/flow/assign/last", req, {})).last;
    if (!a.confirm || !int(a.id)) return { preview: true, last, note: "取り消せるのは、いちばん新しい割り振りだけです。よければ id と confirm=true で呼んでください" };
    return mcApi("POST", "/api/mccall/flow/assign/undo", req, { body: { id: int(a.id) } });
  }
  if (mode === "push") {
    if (a.confirm) {
      if (!a.token) throw new Error("下見で返った token を一緒に渡してください");
      const r = await mcApi("POST", "/api/mccall/flow/push/run", req, { body: { token: String(a.token) } });
      console.log(`[mcdealmcp] グループを今日の分に入れました #${r.id} ${r.n}件 by ${req.user}`);
      return r;
    }
    const gid = int(a.group); if (!gid) throw new Error("入れるグループの id（group）を入れてください");
    const people = peopleOf(a.people, nm); if (!people.length) throw new Error("入れる人（people）を入れてください（省くと全員に入るので、必ず選んでください）");
    const r = await mcApi("POST", "/api/mccall/flow/push/preview", req, { body: { group: gid, people } });
    return { preview: true, ...r, per: (r.per || []).filter((x) => x.sel), note: "まだ入れていません。よければ token と confirm=true で呼んでください（15分で古くなります）" };
  }
  if (mode === "stop") {
    const list = ((await mcApi("GET", "/api/mccall/flow/push", req, { query: { fresh: "1" } })).items || []).filter((x) => !x.stop_at);
    if (!a.confirm || !int(a.id)) return { preview: true, pushing: list, note: "止めるものの id と confirm=true で呼んでください（配った会社の担当はそのまま）" };
    return mcApi("POST", "/api/mccall/flow/push/stop", req, { body: { id: int(a.id) } });
  }
  if (mode === "move") {
    const to = personOf(a.to, nm); if (to.err) throw new Error(to.err); if (!to.email) throw new Error("新しい担当（to）を入れてください");
    let ids = (Array.isArray(a.leads) ? a.leads : []).map(int).filter(Boolean);
    if (!ids.length) {
      const gid = int(a.group); if (!gid) throw new Error("付け替える会社を leads（リード id）か group で指定してください");
      const fr = personOf(a.from, nm); if (fr.err) throw new Error(fr.err); if (!fr.email) throw new Error("group で選ぶときは、いまの担当（from）も入れてください");
      await mcApi("GET", "/api/mccall/cuts/saved", req, {});   // 管理者かどうかの確かめ
      const g = await groupCompanies(gid, { limit: 5000, offset: 0 });
      ids = g.items.filter((x) => String(x.assigned_to || "").toLowerCase() === fr.email && !x.done).map((x) => x.id).slice(0, Math.min(300, int(a.limit) || 100));
    } else await mcApi("GET", "/api/mccall/cuts/saved", req, {});
    if (ids.length > 300) throw new Error("1回に付け替えられるのは300社までです");
    if (!ids.length) return { preview: true, n: 0, note: "付け替える会社がありません" };
    const rows = await moveCheck(ids);
    const go = rows.filter((r) => !r.why && String(r.assigned_to || "").toLowerCase() !== to.email);
    const skip = rows.filter((r) => r.why).map((r) => ({ id: r.id, company: r.company, owner: nameOf(r.assigned_to), why: r.why }));
    const same = rows.filter((r) => !r.why && String(r.assigned_to || "").toLowerCase() === to.email).length;
    const missing = ids.length - rows.length;
    if (!a.confirm) return { preview: true, to: nameOf(to.email), n: go.length, same, missing, skip,
      items: go.slice(0, 50).map((r) => ({ id: r.id, company: r.company, from: nameOf(r.assigned_to) })), note: "まだ付け替えていません。よければ同じ指定に confirm=true を足して呼んでください" };
    const done = [], fail = [];
    for (const r of go) {
      try { await mcApi("POST", "/api/mccall/moves/direct", req, { body: { leadId: r.id, to: to.email } }); done.push(r.id); }
      catch (e) { fail.push({ id: r.id, company: r.company, why: String(e.message).slice(0, 120) }); }
    }
    console.log(`[mcdealmcp] 担当を付け替えました ${done.length}社 → ${to.email}（外した ${skip.length}・失敗 ${fail.length}）by ${req.user}`);
    return { ok: true, to: nameOf(to.email), moved: done.length, skip, fail };
  }
  throw new Error("mode は assign・assign_undo・push・stop・move のどれかです");
}

// ---- 記録（実績） ----
const EDIT_KEYS = ["reach", "outcome", "reason", "memo", "apoAt", "hearing"];
async function logTool(a, req) {
  const act = String(a.action || ""), nm = await names();
  if (act === "get" || act === "edit") {
    const id = int(a.log); if (!id) throw new Error("記録の id（log）を入れてください");
    const cur = await mcApi("GET", "/api/mccall/logs/:id/edit", req, { params: { id: String(id) } });
    if (act === "get") return cur;
    const body = {}; for (const k of EDIT_KEYS) if (a[k] != null) body[k] = a[k];
    if (!Object.keys(body).length) throw new Error(`直す項目を入れてください（${EDIT_KEYS.join("・")}）`);
    if (!a.confirm) return { preview: true, now: cur, change: body, note: "まだ直していません。よければ confirm=true で呼んでください" };
    const r = await mcApi("POST", "/api/mccall/logs/:id/edit", req, { params: { id: String(id) }, body });
    console.log(`[mcdealmcp] 記録 ${id} を直しました by ${req.user}`);
    return r;
  }
  if (act !== "add") throw new Error("action は get・edit・add のどれかです");
  const lead = int(a.lead); if (!lead) throw new Error("記録を足すリードの id（lead）を入れてください。グループの会社は mochicall_groups の action=companies で分かります");
  const L = (await P().query(`SELECT id, company, assigned_to FROM mc_call_leads WHERE id=$1`, [lead])).rows[0];
  if (!L) throw new Error("このリードは見つかりません");
  const me = String(req.user || "").toLowerCase();
  const cr = personOf(a.caller, nm); if (cr.err) throw new Error(cr.err);
  const caller = cr.email || me;
  const by = nm.get(me) || me;
  if (String(a.outcome) === "apo") {
    const body = { setter: caller, fsEmail: String(a.fsEmail || ""), apoAt: String(a.apoAt || ""), memo: a.memo || "", person: a.person || "" };
    if (!a.confirm) return { preview: true, lead: L.company, kind: "代理のアポ", setter: nm.get(caller) || caller, ...body, note: "まだ記録していません。よければ confirm=true で呼んでください（予定・FS への知らせ・30分後の SF 立ち上げまで動きます）" };
    return mcApi("POST", "/api/mccall/leads/:id/apo-proxy", req, { params: { id: String(lead) }, body });
  }
  const proxy = caller !== me;
  const memo = [proxy ? `管理者（${by}）が MCP で代理で記録しました（${nm.get(caller) || caller}さんの記録）` : "", String(a.memo || "")].filter(Boolean).join("\n");
  const body = { reach: String(a.reach || ""), outcome: String(a.outcome || ""), reason: a.reason || "", memo, ...(a.nextAt ? { nextAt: a.nextAt } : {}), ...(a.hearing ? { hearing: a.hearing } : {}) };
  if (!a.confirm) return { preview: true, lead: L.company, caller: nm.get(caller) || caller, ...body, note: "まだ記録していません。よければ confirm=true で呼んでください（画面の記録と同じく、次にかける日時・SF の活動まで動きます）" };
  const r = await mcApi("POST", "/api/mccall/leads/:id/log", req, { params: { id: String(lead) }, body, as: proxy ? caller : "" });
  if (proxy && r && r.logId) await P().query(`UPDATE mc_call_logs SET via='proxy' WHERE id=$1 AND via IS NULL`, [r.logId]).catch(() => {});
  console.log(`[mcdealmcp] 記録を足しました ${L.company}（記録 ${r && r.logId}・かけた人 ${caller}）by ${me}`);
  return r;
}

export async function dealMcpCall(name, a, req) {
  if (name === "mochicall_groups") return groupsTool(a || {}, req);
  if (name === "mochicall_deal") return dealTool(a || {}, req);
  if (name === "mochicall_log_write") return logTool(a || {}, req);
  return null;
}
