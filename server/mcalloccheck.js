// かけるリストの配り方の確かめ（読み取りだけ）（2026-12-14 福井さん）。
//
// なぜ要るか：
//   決まり（12/8・12/9 福井さん）は「アポ率と接続率が最大になるように並べ、リードソースと過去失注はメンバー間で均等に配る」
//   「コネクト情報を獲得したリードは入れ替えで外さない」。本番で守られているかを、ブラウザなしで（SHOBO の MCP から）数えられるようにする。
//   画面の「かけるの状態」（/api/mccall/readiness）は1人ずつ重い数え方をするので、ここでは今日の分の表と行だけを1回ずつ読む。
//   何も書かない。今日の分が無い人の分を作ったりもしない（mcBalesToday は呼ばない）。
import { dbPool, BALES_PL, BALES_NONE, mcNurtureSql, mcBalesMainKey, mcBalesMainCol, mcFairPeople, getSettings, saveSettings, mcGateRows, mcGateToday, mcBalesSeize, mcBalesSeizeUndo } from "./db.js";
import { OwnerName } from "./mcmodel_owner.js";
import { fairOrd, strideTakeBal, balKey, canonName, rosterAllNow, personOf } from "./mcfair.js";
import { jstDay } from "./mcnormalize.js";

const P = () => dbPool();

// 数えた結果から、メンバー間のばらつき（割合の最小・最大・差）を出す（DB なし・試験用）
//   per＝[{ who, n, by: { 値: 件数 } }]。割合で比べる（件数そのものは人の手持ちで変わるため）
export function spreadOf(per, minN = 1) {
  const ps = per.filter((x) => x.n >= minN), keys = new Set();
  for (const x of ps) for (const k of Object.keys(x.by)) keys.add(k);
  return [...keys].map((k) => {
    const r = ps.map((x) => (x.by[k] || 0) / x.n);
    const lo = r.length ? Math.min(...r) : 0, hi = r.length ? Math.max(...r) : 0;
    return { k, min: +(lo * 100).toFixed(1), max: +(hi * 100).toFixed(1), gap: +((hi - lo) * 100).toFixed(1) };
  }).sort((a, b) => b.gap - a.gap);
}

// 並びの確かめ（DB なし・試験用）：上から順に、アポ確率（0.1% きざみ）が下がっていくか。同じきざみの中は接続率が下がっていくか。
//   約束の日が来ている会社・追いかけは先頭に置く決まりなので、seen の p が無い行（確率が読めない）と合わせて数えない
export function orderCheck(list) {
  let pairs = 0, pBad = 0, cBad = 0;
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    if (a.p == null || b.p == null || a.pin || b.pin) continue;
    pairs++;
    const pa = Math.round(a.p * 1000), pb = Math.round(b.p * 1000);
    if (pb > pa) pBad++;
    else if (pb === pa && a.cn != null && b.cn != null && b.cn > a.cn + 1e-9) cBad++;
  }
  return { pairs, apoUp: pBad, connUp: cBad, ok: pBad === 0 };
}


// 書き方違いで2つに分かれた持ち主の名前（DB なし・試験用）。空白・全角半角を除くと同じになる名前を1組にする
//   2026-12-14：「岩浪大己」と「岩浪 大己」のように、同じ人の今日の分が2つ作られていた
export function aliasGroups(names) {
  //   空白・全角半角違いに加えて、名字だけ／名字＋名前（片方がもう片方の頭と同じ・短いほうが2文字以上）も同じ人の候補として組にする（mcfair.js canonName と同じ当て方）
  const f = (n) => OwnerName.of(n).key, xs = [...new Set(names)].filter((n) => f(n));
  const hit = (a, b) => { const fa = f(a), fb = f(b); return Math.min(fa.length, fb.length) >= 1 && (fa === fb || fa.startsWith(fb) || fb.startsWith(fa)); };
  const out = [], used = new Set();
  for (const a of xs) { if (used.has(a)) continue; const g = xs.filter((b) => !used.has(b) && (b === a || hit(a, b))); if (g.length > 1) { g.forEach((x) => used.add(x)); out.push(g); } }
  return out;
}

// 配り直しの相手（2026-12-14）：今日の分の持ち主の名前を名簿の正式な名前にそろえて1人1つにまとめ、名簿の全員（今日の分が0件の人も）を入れる。
//   名簿にいない名前の今日の分は配り直しに入れない（名簿が読めなければ、そろえるだけで今日の分の人で数える）
export function redealPeople(own, roster) {
  //   roster＝名簿の全員 [{ name, owner }]。名前は名簿の名前（フルネーム）で出し、担当の名前は owner（リスト管理の持ち主の名前）
  const R = Array.isArray(roster) && roster.length ? roster : null, m = new Map();
  for (const o of own) { const pe = R ? personOf(o.who, R) : null; if (R && !pe) continue; const who = pe ? pe.name : o.who;
    if (!m.has(who)) m.set(who, { who, owner: pe ? pe.owner : o.who, rows: [] }); const seen = new Set(m.get(who).rows.map((x) => x.id)); for (const x of o.rows) if (!seen.has(x.id)) m.get(who).rows.push(x); }
  if (R) for (const p of R) if (!m.has(p.name)) m.set(p.name, { who: p.name, owner: p.owner, rows: [] });
  return [...m.values()];
}
// すでに持っている分を配り直したらどう動くか（DB なし・試験用。何も書かない）。
//   own＝[{ who, rows: [{ id, s, pl, p, cn, fix }] }]。fix＝動かさない会社（コネクト情報・約束の日・ナーチャリング・アポ）。
//   動かせる会社を全員分まとめてアポ確率→接続率で並べ、件数（動かさない分＋配った分）がそろう目標を決め、
//   リードソース×過去失注の組ごとに、各人の取り分の割合で分ける（ソース・過去失注の割合もそろう）
export function redealPlan(own) {
  //   2026-12-14 福井さん（コーディネーター経由）「動かす必要のない行き来を除き、多い人から少ない人へだけ動かす」：
  //   ①1人あたりの目標件数を決める（動かさない分が目標を超える人は除いて計り直す）。整数にするときは端数の大きい人から1件ずつ足す。
  //   ②目標より多い人（出す人）だけが、超えた分を出す。どの会社を出すかは、全体の割合（リードソース×過去失注の組）よりその人が多く持っている組から。
  //     組の中は並びの上下に散らして出す（出す人の質も受け取る人の質も片寄らない）。
  //   ③目標より少ない人（受け取る人）だけが受け取る。出た会社をアポ確率→接続率の順に、その組が全体の割合より足りない人へ（同じなら足りない件数の割合が大きい人へ）。
  //   目標どおりの人・少ない人は何も出さないので、多い人どうしの入れ替えは起きない
  const all = own.flatMap((o) => o.rows), N = all.length, P = own.length;
  const gk = new Map(); for (const x of all) gk.set(balKey(x), (gk.get(balKey(x)) || 0) + 1);
  const share = (k) => (gk.get(k) || 0) / Math.max(1, N);
  const people = own.map((o) => ({ who: o.who, rows: o.rows, fixed: o.rows.filter((x) => x.fix), mov: o.rows.filter((x) => !x.fix).sort(fairOrd), out: [], got: [] }));
  //   ① 目標（水を注ぐように）
  let act = people.slice(), T = 0;
  for (;;) { const fx = act.reduce((t, p) => t + p.fixed.length, 0), mv = people.reduce((t, p) => t + p.mov.length, 0) + people.filter((p) => !act.includes(p)).reduce((t, p) => t + 0, 0);
    T = (fx + mv) / Math.max(1, act.length); const over = act.filter((p) => p.fixed.length > T); if (!over.length) break; act = act.filter((p) => p.fixed.length <= T); if (!act.length) break; }
  for (const p of people) p.target = act.includes(p) ? Math.floor(T) : p.fixed.length;
  let rest = N - people.reduce((t, p) => t + p.target, 0);
  for (const p of [...act].sort((a, b) => (b.rows.length - b.target) - (a.rows.length - a.target))) { if (rest <= 0) break; p.target++; rest--; }
  //   ② 出す人が出す会社
  const pool = [];
  for (const p of people) {
    let give = p.rows.length - p.target; if (give <= 0) continue;
    const by = new Map(); for (const x of p.mov) { const k = balKey(x); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    const have = new Map(); for (const x of p.rows) have.set(balKey(x), (have.get(balKey(x)) || 0) + 1);
    const n = new Map();   // 組ごとに出す数
    for (; give > 0; give--) {
      let bk = null, bs = -Infinity;
      for (const [k, arr] of by) { const left = arr.length - (n.get(k) || 0); if (left <= 0) continue; const sur = (have.get(k) - (n.get(k) || 0)) - p.target * share(k); if (sur > bs) { bs = sur; bk = k; } }
      if (bk == null) break; n.set(bk, (n.get(bk) || 0) + 1);
    }
    for (const [k, c] of n) { const arr = by.get(k); for (let i = 0; i < c; i++) { const x = arr[Math.floor(((i + 0.5) * arr.length) / c)]; p.out.push(x); pool.push({ ...x, from: p.who }); } }
  }
  //   ③ 受け取る人へ
  const recv = people.filter((p) => p.target > p.rows.length);
  const hv = new Map(recv.map((p) => { const m = new Map(); for (const x of p.rows) m.set(balKey(x), (m.get(balKey(x)) || 0) + 1); return [p, m]; }));
  for (const x of pool.sort(fairOrd)) {
    const k = balKey(x); let best = null, bd = -Infinity, br = Infinity;
    for (const p of recv) { const need = p.target - p.rows.length; if (p.got.length >= need) continue;
      const d = p.target * share(k) - (hv.get(p).get(k) || 0), r = p.got.length / need;
      if (d > bd + 1e-9 || (Math.abs(d - bd) <= 1e-9 && r < br)) { bd = d; br = r; best = p; } }
    if (!best) { const src = people.find((p) => p.who === x.from); src.out = src.out.filter((y) => y.id !== x.id); continue; }   // 受け取る人がいなければ出さない
    best.got.push(x); hv.get(best).set(k, (hv.get(best).get(k) || 0) + 1);
  }
  const moves = new Map();
  for (const p of people) for (const x of p.got) { const key = `${x.from}→${p.who}`; moves.set(key, (moves.get(key) || 0) + 1); }
  const sum = (rows) => { const by = {}; let pl = 0; for (const x of rows) { by[x.s] = (by[x.s] || 0) + 1; if (x.pl) pl++; } return { n: rows.length, by, pl }; };
  const before = people.map((p) => ({ who: p.who, ...sum(p.rows), fixed: p.fixed.length }));
  const after = people.map((p) => { const outIds = new Set(p.out.map((x) => x.id)); return { who: p.who, ...sum([...p.rows.filter((x) => !outIds.has(x.id)), ...p.got]), fixed: p.fixed.length }; });
  return { before, after, moved: [...moves.values()].reduce((t, n) => t + n, 0), moves: [...moves].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n) };
}

export async function allocCheck({ redeal = true } = {}) {   // 既定で下見も返す（claude.ai の道具の引数の一覧が古いと redeal を渡せないため。2026-12-14）
  const day = jstDay();
  const ts = (await P().query(`SELECT list_key, owner_key, keys, ext, info, made_at FROM mochica_bales_today WHERE day = $1 AND right(owner_key, 1) <> '|' ORDER BY made_at`, [day])).rows;
  const members = [], own = [];
  for (const t of ts) {
    const who = String(t.owner_key).slice(String(t.owner_key).indexOf("|") + 1);
    const L = [], K = [];
    for (const k of Array.isArray(t.keys) ? t.keys : []) { L.push(t.list_key); K.push(String(k)); }
    for (const e of Array.isArray(t.ext) ? t.ext : []) { L.push(String(e[0])); K.push(String(e[1])); }
    const rows = L.length ? (await P().query(`SELECT r.list_key AS l, r.row_key AS k, COALESCE(NULLIF(r.data->>'leadSources.0.name',''), NULLIF(ls.lead_source,''), '-') AS s,
        (${BALES_PL}) AS pl, (COALESCE(r.data->>'lastLeadStageName','') ~ 'コネクト情報') AS cx, r.apo_p AS p,
        COALESCE((SELECT bool_or(left(e.value #>> '{}', 10) <= $3) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.reservedAt$'
          AND COALESCE(r.data->>regexp_replace(e.key, 'reservedAt$', 'isDone'), '') <> 'true'), false) AS due,
        (${mcNurtureSql("r.")} OR COALESCE(r.data->>'callResult','') ~ 'アポ獲得') AS keep, r.hot AS h
      FROM unnest($1::text[], $2::text[]) AS u(a, b) JOIN mochica_bales_rows r ON r.list_key = u.a AND r.row_key = u.b
      JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at`, [L, K, day])).rows : [];
    const by = {}, m = new Map();
    let pl = 0, cx = 0;
    for (const r of rows) { by[r.s] = (by[r.s] || 0) + 1; if (r.pl) pl++; if (r.cx) cx++; m.set(`${r.l}|${r.k}`, r); }
    //   並びは今日の分を作ったときの順（info.order。「かける」の today_ord はこれを写す）
    const I = t.info || {}, ord = Array.isArray(I.order) ? I.order : [];
    const seq = ord.map((x) => { const sk = String(x).includes("|") ? String(x) : `${t.list_key}|${x}`; const r = m.get(sk); return { p: r && r.p != null ? Number(r.p) : null, pin: !!(r && r.due) }; });
    own.push({ who, rows: rows.map((r) => ({ id: `${r.l}|${r.k}`, s: r.s, pl: !!r.pl, p: r.p != null ? Number(r.p) : 0, cn: null, fix: !!(r.cx || r.due || r.keep) })) });
    //   関所（2026-12-15）：いま今日の分に入っている会社のうち、関所の判定でかけてはいけない会社の数と理由（記録は残さない・読むだけ）
    const gt = L.length ? await mcGateRows(L.map((l, i) => ({ l, k: K[i] })), { stage: "check", member: who, log: false }).catch((e) => ({ error: e.message, ng: [], why: {} })) : { ng: [], why: {} };
    members.push({ who, made_at: t.made_at, v: I.v || null, n: rows.length, pl, cx, by, fairN: I.fair_n ?? null, refilled: I.refilled ?? null, order: orderCheck(seq),
      gate: { out: gt.ng.length, why: gt.why, ...(gt.error ? { error: gt.error } : {}), gateOut: I.gate_out || 0 } });
  }
  // コネクト情報を獲得した会社が、だれの担当からも外れていないか（外した印 assign_prev が残ったまま担当が空＝はがされた）。
  //   担当（assign_name）が空でも、主のリストの BALES の所有者がいれば、その人の会社（resolveOwner と同じ順）なので「外れた」には数えない（bo）
  const mk = await mcBalesMainKey().catch(() => ""), mc = mk ? await mcBalesMainCol(mk).catch(() => "") : "";
  const BO = mc ? `CASE WHEN r.list_key = $2 THEN COALESCE(r.data->>$3, '') ELSE '' END` : `''`;
  const CXW = `COALESCE(r.data->>'lastLeadStageName','') ~ 'コネクト情報' AND COALESCE(r.data->>'lastLeadStageName','') !~ '(アーカイブ|リサイクル)'`;
  const EMPTY = `COALESCE(NULLIF(r.assign_name, $1), '') = ''`;
  const cxArgs = mc ? [BALES_NONE, mk, mc] : [BALES_NONE];
  const cxRows = (await P().query(`SELECT
      count(*) FILTER (WHERE NOT ${EMPTY})::int AS held,
      count(*) FILTER (WHERE ${EMPTY} AND ${BO} <> '')::int AS bales_owner,
      count(*) FILTER (WHERE ${EMPTY} AND ${BO} = '' AND r.assign_prev IS NOT NULL)::int AS peeled,
      count(*) FILTER (WHERE ${EMPTY} AND ${BO} = '' AND r.assign_prev IS NULL)::int AS never
    FROM mochica_bales_rows r JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at WHERE ${CXW}`, cxArgs)
    .catch((e) => ({ rows: [{ error: e.message }] }))).rows[0];
  //   はがされた会社の内訳：外した処理（assign_prev の why。空＝11/23 の過去失注の未割り振りへの移動など why の無い控え）・外した日・元の担当・いまの担当の印
  const peeledBy = (await P().query(`SELECT COALESCE(r.assign_prev->>'why', '（why なし）') AS why, left(COALESCE(r.assign_prev->>'at', ''), 10) AS at,
      COALESCE(NULLIF(r.assign_prev->>'n', ''), NULLIF(r.assign_prev->>'m', ''), '（控えに名前なし）') AS prev, COALESCE(r.assign_name, 'NULL') AS now_mark,
      (r.list_key = ${mc ? "$2" : "''"}) AS main, (${BALES_PL}) AS pl, count(*)::int AS n
    FROM mochica_bales_rows r JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at
    WHERE ${CXW} AND ${EMPTY} AND ${BO} = '' AND r.assign_prev IS NOT NULL GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY n DESC LIMIT 60`, cxArgs)
    .catch((e) => ({ rows: [{ error: e.message }] }))).rows;
  //   はじめから担当なし（never）の会社が、補充で配る対象になるか：主のリストの行か・MOCHICALL のだれかが持っているか（mc_call_leads の担当）
  const neverBy = (await P().query(`SELECT (r.list_key = ${mc ? "$2" : "''"}) AS main, COALESCE(ls.src, '') AS src, (${BALES_PL}) AS pl,
      EXISTS (SELECT 1 FROM mc_call_leads c WHERE c.src = 'bales' AND c.src_key = r.list_key || '|' || r.row_key AND c.assigned_to IS NOT NULL) AS mc_held,
      COALESCE(r.data->>'callResult', '') ~ 'アポ獲得' AS apo, count(*)::int AS n
    FROM mochica_bales_rows r JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at
    WHERE ${CXW} AND ${EMPTY} AND ${BO} = '' AND r.assign_prev IS NULL GROUP BY 1, 2, 3, 4, 5 ORDER BY n DESC LIMIT 40`, cxArgs)
    .catch((e) => ({ rows: [{ error: e.message }] }))).rows;
  const roster = await rosterAllNow().catch(() => null);
  const plPer = members.map((x) => ({ who: x.who, n: x.n, by: { 過去失注: x.pl } }));
  return { day, people: members.length, members, gate: await mcGateToday().catch((e) => ({ error: e.message })), queueGate: await queueGateCheck(day).catch((e) => ({ error: e.message })),
    spread: { source: spreadOf(members.filter((x) => x.n >= 20)).slice(0, 15), pastLost: spreadOf(plPer.filter((x) => x.n >= 20)) },
    connect: { ...cxRows, peeledBy, neverBy, restore: await restoreConnect({ confirm: false }).catch((e) => ({ error: e.message })), restoreLog: (await getSettings().catch(() => ({}))).mcCxRestore1214c || null },
    roster: Array.isArray(roster) ? roster.map((p) => ({ name: p.name, owner: p.owner })) : null,   // 下見・戻し・名前そろえに使う名簿（全員）。見分け用
    alias: aliasGroups(ts.map((t) => String(t.owner_key).slice(String(t.owner_key).indexOf("|") + 1))),
    redeal: redeal ? (() => { const r = redealPlan(redealPeople(own, roster));
      const pls = (a) => a.map((x) => ({ who: x.who, n: x.n, by: { 過去失注: x.pl } }));
      return { ...r, spread: { before: { source: spreadOf(r.before).slice(0, 8), pastLost: spreadOf(pls(r.before)) }, after: { source: spreadOf(r.after).slice(0, 8), pastLost: spreadOf(pls(r.after)) } },
        before: r.before.map(({ by, ...x }) => x), after: r.after.map(({ by, ...x }) => x), note: "下見だけ。何も動かしていません。動かさない会社＝コネクト情報・約束の日・ナーチャリング・アポ" }; })() : undefined,
    note: "読み取りだけ。今日の分（mochica_bales_today）をまだ作っていない人は出ません。割合は今日の分が20件以上の人だけで比べます" };
}

// はがされたコネクト情報の会社を、元の担当へ戻す（2026-12-14 福井さん 12/8「コネクト情報を獲得したリードは入れ替えで外さない」）。
//   対象：コネクト情報（アーカイブ・リサイクルでない）で、担当も主のリストの BALES の所有者も空で、外した控え（assign_prev）が残っている会社。
//   戻し先：控えの名前（n、無ければ外した人 m）を名簿の正式な名前にそろえたもの。名簿の人でなければ戻さない（理由つきで数える）。
//   管理者がその人の担当を全部外した（why=clear）会社は、決めた操作なので戻さない。
//   dry（既定）は件数と理由だけ。confirm で書く。戻すとき控えは消す（没収の「戻す」mcBalesSeizeUndo と同じ）。担当が空のままの行だけ書く（ほかで配られていたら触らない）
export function restorePick(rows, roster) {
  //   roster＝名簿の全員 [{ name, owner }]。戻す名前は owner（担当や今日の分はこの名前で数える）
  const out = { ok: [], skip: {} }, sk = (w) => { out.skip[w] = (out.skip[w] || 0) + 1; };
  for (const r of rows) {
    const p = r.prev || {};
    if (p.why === "clear") { sk("管理者がその人の担当を全部外した（clear）"); continue; }
    const raw = String(p.n || p.m || "").trim();
    if (!raw || raw === BALES_NONE) { sk("控えに元の担当の名前が無い"); continue; }
    const pe = Array.isArray(roster) ? personOf(raw, roster) : null;
    if (!pe || !pe.owner) { sk("元の担当がいまの名簿にいない"); continue; }
    out.ok.push({ l: r.l, k: r.k, n: pe.owner, e: String(p.e || "") });
  }
  return out;
}
export async function restoreConnect({ confirm = false } = {}) {
  const mk = await mcBalesMainKey().catch(() => ""), mc = mk ? await mcBalesMainCol(mk).catch(() => "") : "";
  if (!mk || !mc) throw new Error("リスト管理の主のリストが読めません");
  const rows = (await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.assign_prev AS prev FROM mochica_bales_rows r
      JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at
    WHERE COALESCE(r.data->>'lastLeadStageName','') ~ 'コネクト情報' AND COALESCE(r.data->>'lastLeadStageName','') !~ '(アーカイブ|リサイクル)'
      AND COALESCE(NULLIF(r.assign_name, $1), '') = '' AND r.assign_prev IS NOT NULL
      AND (CASE WHEN r.list_key = $2 THEN COALESCE(r.data->>$3, '') ELSE '' END) = ''`, [BALES_NONE, mk, mc])).rows;
  const pick = restorePick(rows, await rosterAllNow().catch(() => null));
  const per = {}; for (const x of pick.ok) per[x.n] = (per[x.n] || 0) + 1;
  const base = { target: rows.length, restorable: pick.ok.length, per, skip: pick.skip };
  if (!confirm || !pick.ok.length) return { dry: true, ...base, note: "下見だけ。confirm=true で戻します" };
  const u = await P().query(`UPDATE mochica_bales_rows r SET assign_name = x.n, assign_email = NULLIF(x.e, ''), assign_prev = NULL
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(lk, rk, n, e)
    WHERE r.list_key = x.lk AND r.row_key = x.rk AND COALESCE(NULLIF(r.assign_name, $5), '') = '' AND r.assign_prev IS NOT NULL`,
    [pick.ok.map((x) => x.l), pick.ok.map((x) => x.k), pick.ok.map((x) => x.n), pick.ok.map((x) => x.e), BALES_NONE]);
  console.log(`[mcalloc] はがされていたコネクト情報の会社 ${u.rowCount}件を元の担当へ戻しました（${Object.entries(per).map(([n, c]) => `${n} ${c}件`).join("・")}）`);
  return { dry: false, ...base, restored: u.rowCount };
}

// 1回だけの戻し（2026-12-14 福井さん 12/8 の決まりに沿う作業。コーディネーターが実行を指示）：起動して2分後に、はがされたコネクト情報の会社を元の担当へ戻す。
//   claude.ai の道具の引数の一覧が古く confirm を渡せないため、起動時に1回だけ動かす。戻す決まりは restoreConnect と同じ。結果は設定 mcCxRestore1214 に残し、mochicall_alloc_check の connect.restoreLog で見える
export function restoreConnectOnce() {
  setTimeout(async () => {
    try {
      const st = await getSettings().catch(() => ({}));
      if (st.mcCxRestore1214c) return;   // c＝名簿の全員で当てる版（前の版は新しく配る3人だけの名簿で当て、「趙」が名簿にいないとされた）
      const r = await restoreConnect({ confirm: true });
      await saveSettings({ mcCxRestore1214c: { at: new Date().toISOString(), target: r.target, restored: r.restored || 0, per: r.per, skip: r.skip } });
    } catch (e) { console.warn("[mcalloc] コネクト情報の会社を戻せませんでした（次に起動したときにやり直します）", e.message); }
  }, 120e3).unref?.();
}

// いま持ちに混ざっている条件外の会社（2026-12-15 福井さん「関所と同じ判定で数え、外す下見を出す」）。
//   下見：人ごと・理由ごと・件数。外さずに残す会社（アポ・今日かけた・追いかけ・ナーチャリング＝コネクト情報など）は keep に分けて出す
//   （12/8「コネクト情報を獲得したリードは入れ替えで外さない」とぶつかるので、外すかは福井さんが決める）。
//   確定は架電中（9:00〜19:30）は断る（配り直しが現場の画面を変えるため）。外した会社は元の担当を控え、gateUndo で戻せる（没収の「戻す」と同じ）
export const sweepHourOk = (d = new Date()) => { const j = new Date(d.getTime() + 9 * 3600e3); const m = j.getUTCHours() * 60 + j.getUTCMinutes(); return m >= 19 * 60 + 30 || m < 9 * 60; };
//   hard＝追いかけ・ナーチャリングも抜く（アポ済み・今日かけた会社は残す）。anytime＝架電中でも外す（2026-12-15 福井さん「いますぐ・全件抜いて」。既定はどちらもオフ）
export async function gateSweep({ confirm = false, expect = null, by = "", hard = false, anytime = false } = {}) {
  const dry = await mcBalesSeize({ all: true, gate: true, hard, dry: true });
  const pub = { dry: true, n: dry.n, call: dry.call, gateWhy: dry.gateWhy, gateDrop: dry.gateDrop, keep: dry.keep, keepWhy: dry.keepWhy, keepDrop: dry.keepDrop,
    people: (dry.people || []).map((x) => ({ name: x.name, call: x.call, out: x.n, gateWhy: x.gateWhy, gateDrop: x.gateDrop, keep: x.keep, keepWhy: x.keepWhy, keepDrop: x.keepDrop, sample: x.sample })) };
  if (!confirm) return { ...pub, note: "下見だけ。何も動かしていません。外すのは gate=true・confirm=true・expect=下見の n（19:30〜翌9:00 だけ）。keep の会社は外しません" };
  if (!anytime && !sweepHourOk()) return { ...pub, refused: "架電中（9:00〜19:30）は外しません。19:30 以降にもう一度" };
  const r = await mcBalesSeize({ all: true, gate: true, hard, expect: expect == null ? dry.n : Number(expect), by: by || "alloc_check" });
  if (r.changed) return { ...pub, changed: true, note: "下見のあとに件数が変わりました。もう一度下見してから" };
  return { dry: false, released: r.released, people: (r.people || []).map((x) => ({ name: x.name, released: x.released })), undo: "gateUndo=true・confirm=true で、没収で外した会社をまとめて元の担当へ戻せます" };
}
//   since・until・keep：その時刻の間に外した会社だけ・追いかけとナーチャリングだけを戻す（2026-12-15。指定しなければ前と同じく没収すべて）
export async function gateUndo({ confirm = false, since = null, until = null, keep = false, expect = null } = {}) {
  const o = { all: true, since: since || null, until: until || null, keep: !!keep };
  if (!confirm) return mcBalesSeizeUndo({ ...o, dry: true });
  return mcBalesSeizeUndo({ ...o, expect: expect == null ? null : Number(expect) });
}

// 「かける」の関所で、いま止まる会社の数（2026-12-15）。人ごとに、いま「かける」に出うるリード（今日の分の印・時刻の来た掛け直し）を
//   「かける」と同じ関所（mccall.js queueGate）に通して、出る・止まる（理由ごと）・例外で出す（keep：人の約束・ナーチャリング）を数える。記録は残さない・読むだけ
//   queueGateRows は1件ずつの答えを返す（所有者を1つにする下見 mcowner.js が、「かける」の前後を同じ数え方で出すのに使う。2026-12-25）
export async function queueGateRows(day = jstDay()) {
  const { queueGate } = await import("./mccall.js");
  const rows = (await P().query(`SELECT c.id, c.list_id, c.src, c.src_key, c.next_why, c.company, c.assigned_to AS u FROM mc_call_leads c
      JOIN mc_call_lists l ON l.id = c.list_id AND NOT l.closed AND NOT l.stock AND COALESCE(l.product, 'mochica') <> 'careermixer'
    WHERE NOT c.done AND c.dup_of IS NULL AND c.assigned_to IS NOT NULL AND (c.today_day = $1 OR (c.next_at IS NOT NULL AND c.next_at <= now()))`, [day])).rows;
  const by = new Map(); for (const r of rows) { const a = by.get(r.u) || []; a.push(r); by.set(r.u, a); }
  const out = []; for (const [u, rs] of by) out.push({ u, rows: rs, bad: await queueGate(rs, u, { note: false }) });
  return out;
}
async function queueGateCheck(day) {
  const out = [];
  for (const { u, rows: rs, bad } of await queueGateRows(day)) {
    const why = {}; for (const x of bad.ng || []) why[x.why] = (why[x.why] || 0) + 1;
    const kw = {}; for (const x of bad.keep || []) kw[x.why] = (kw[x.why] || 0) + 1;
    out.push({ u, n: rs.length, stop: bad.size, why, keep: (bad.keep || []).length, keepWhy: kw, sample: (bad.ng || []).slice(0, 5).map((x) => `${x.co}：${x.why}`) });
  }
  out.sort((a, b) => b.n - a.n);
  return { people: out, note: "いま「かける」に出うるリード（今日の分の印・時刻の来た掛け直し）を関所に通した数。stop＝止まる・keep＝例外で出す（12/8 の決め。MC_GATE_KEEP_OFF=1 で止める）" };
}

// 「かける」で関所に止まる古いリード（none）の調べ（2026-12-16 福井さん「まず調べて見せる。まだ外さない」）。読むだけ・何も書かない。
//   none＝MOCHICALL のリード（src='bales'）の src_key「リストの鍵|行の鍵」に当たる行が、リスト管理のいまの取り込み（mochica_bales_lists.run_at の回）に無い。
//   初期の BALES 取り込みは行の鍵を中身の sha1 で作っていて、いまの取り込みは BALES のリード番号（callTargetId）で作るので、同じ会社でも鍵が合わない。
//   ここでは1件ずつ、なぜ行が無いか（鍵の形・リストがあるか・前の回にはあったか）、守る印（コネクト情報・約束の日・アポ・追いかけ/ナーチャリング）、
//   いまの主のリストの行につなぎ直せるか（SF のリード ID → 電話 → 会社名。1行に決まるときだけ）と、つなぎ直したら関所を通るかを返す
const WHY_HUMAN_A = "記録した人が決めた時刻";   // mccadence.js WHY_HUMAN と同じ文字（読み込みの輪を作らないため写す）
const dig = (v) => String(v || "").normalize("NFKC").replace(/[^0-9]/g, "");
export function noneKeyShape(rk) { const k = String(rk || ""); return /^[0-9a-f]{40}$/i.test(k) ? "sha1" : /^[0-9]+$/.test(k) ? "number" : k ? "other" : "empty"; }
export function noneTouch(at, now = Date.now()) { if (!at) return "なし"; const d = (now - new Date(at).getTime()) / 86400e3;
  return d < 1 ? "今日" : d <= 7 ? "7日以内" : d <= 30 ? "30日以内" : d <= 90 ? "90日以内" : d <= 180 ? "180日以内" : "180日より前"; }
//   守る印（(a) 外すの対象に入れない）の名前。どれか1つでもあれば守る
export function noneProtect(x) { const p = []; if (x.apo) p.push("アポ"); if (x.cx) p.push("コネクト情報"); if (x.promise) p.push("約束の日"); if (x.nur) p.push("追いかけ/ナーチャリング"); return p; }
//   つなぎ直しの相手を決める（1行に決まるときだけ）。idx＝{ sid, tel, co }：値→行の鍵の配列
export function noneMatch(c, idx, coKey) {
  const one = (m, v) => { const a = v ? m.get(v) : null; return a && a.length === 1 ? a[0] : a && a.length > 1 ? "many" : null; };
  for (const [how, m, v] of [["SFのリードID", idx.sid, String(c.sf_lead_id || "").slice(0, 15)], ["電話", idx.tel, dig(c.phone).length >= 9 ? dig(c.phone) : ""], ["会社名", idx.co, coKey(c.company)]]) {
    const r = one(m, v); if (r && r !== "many") return { how, k: r }; if (r === "many") return { how: `${how}が複数`, k: "" };
  }
  return { how: "見つからない", k: "" };
}
export async function noneAudit({ rows: wantRows = false, offset = 0, limit = 400, cap = 1000, tsv = false, onlyQ = false } = {}) {
  const { companyKeyOf } = await import("./mcmodel_company.js");
  const day = jstDay(), dayStart = `${day}T00:00:00+09:00`;
  const leads = (await P().query(`SELECT c.id, c.assigned_to AS u, c.company, c.phone, c.sf_lead_id, c.src_key, c.next_at, c.next_why, c.last_at, c.last_outcome, c.attempts, c.created_at, c.today_day,
      l.name AS list_name, split_part(c.src_key, '|', 1) AS lk, substr(c.src_key, length(split_part(c.src_key, '|', 1)) + 2) AS rk,
      bl.list_key IS NOT NULL AS list_has, bl.name AS blist, bl.run_at AS brun,
      EXISTS (SELECT 1 FROM mochica_bales_rows o WHERE o.list_key = split_part(c.src_key, '|', 1) AND o.row_key = substr(c.src_key, length(split_part(c.src_key, '|', 1)) + 2)) AS row_old,
      CASE WHEN c.sfx IS NOT NULL AND NOT (c.sfx ? '_missing') THEN c.sfx->>'Status' END AS sf_st, c.sfx->>'LeadSource' AS sf_src,
      EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND (g.outcome = 'apo' OR g.apo_at IS NOT NULL)) AS log_apo,
      EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.outcome IN ('follow', 'doc_send')) AS log_nur,
      (c.today_day = $1 OR (c.next_at IS NOT NULL AND c.next_at <= now())) AS in_q
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id AND NOT l.closed AND NOT l.stock AND COALESCE(l.product, 'mochica') <> 'careermixer'
      LEFT JOIN mochica_bales_lists bl ON bl.list_key = split_part(c.src_key, '|', 1)
    WHERE NOT c.done AND c.dup_of IS NULL AND c.assigned_to IS NOT NULL AND c.src = 'bales' AND position('|' in c.src_key) > 1
      AND NOT EXISTS (SELECT 1 FROM mochica_bales_rows r WHERE r.list_key = bl.list_key AND r.row_key = substr(c.src_key, length(split_part(c.src_key, '|', 1)) + 2) AND r.run_at = bl.run_at)`, [day])).rows;
  //   いまの主のリストの行（つなぎ直しの相手）
  const mk = await mcBalesMainKey().catch(() => ""), ml = mk ? (await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key = $1`, [mk])).rows[0] : null;
  const main = ml ? (await P().query(`SELECT row_key, left(COALESCE(r.sf->'lead'->>'id', ''), 15) AS sid, COALESCE(r.data->>'companyTel1', '') AS t1, COALESCE(r.data->>'personalTel', '') AS t2, r.data->>'companyName' AS co
      FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.run_at = $2 AND r.dup_of IS NULL`, [mk, ml.run_at])).rows : [];
  const idx = { sid: new Map(), tel: new Map(), co: new Map() }; const push = (m, v, k) => { if (!v) return; const a = m.get(v) || []; if (!a.includes(k)) a.push(k); m.set(v, a); };
  for (const r of main) { push(idx.sid, r.sid, r.row_key); for (const t of [dig(r.t1), dig(r.t2)]) if (t.length >= 9) push(idx.tel, t, r.row_key); push(idx.co, companyKeyOf(r.co || ""), r.row_key); }
  const coOf = new Map(main.map((r) => [r.row_key, r.co || ""]));
  for (const c of leads) c.m = noneMatch(c, idx, (v) => companyKeyOf(v || ""));
  //   つなぎ直したら関所を通るか・つなぐ相手の行の中身（守る印・ソース・いまの担当）
  const mk2 = [...new Set(leads.filter((c) => c.m.k).map((c) => c.m.k))];
  const g = mk2.length ? await mcGateRows(mk2.map((k) => ({ l: mk, k })), { stage: "none-audit", log: false }) : { ok: [], ng: [] };
  const gOk = new Set(g.ok.map((x) => x.k)), gNg = new Map(g.ng.map((x) => [x.k, x]));
  const det = mk2.length ? new Map((await P().query(`SELECT r.row_key, COALESCE(NULLIF(r.data->>'leadSources.0.name', ''), '') AS src, COALESCE(r.data->>'lastLeadStageName', '') AS stg,
      (COALESCE(r.data->>'callResult', '') ~ 'アポ獲得') AS apo, (${mcNurtureSql("r.")}) AS nur, COALESCE(NULLIF(r.assign_name, $3), '') AS asg, left(COALESCE(r.data->>'lastCalledAt', ''), 10) AS lc,
      EXISTS (SELECT 1 FROM mc_call_leads k WHERE k.src = 'bales' AND k.src_key = r.list_key || '|' || r.row_key AND NOT k.done) AS has_lead
    FROM mochica_bales_rows r WHERE r.list_key = $1 AND r.run_at = $2 AND r.row_key = ANY($4::text[])`, [mk, ml.run_at, BALES_NONE, mk2])).rows.map((x) => [x.row_key, x])) : new Map();
  const out = [];
  for (const c of leads) {
    const d = c.m.k ? det.get(c.m.k) || {} : {};
    const cx = /コネクト情報/.test(`${d.stg || ""} ${c.sf_st || ""}`) && !/(アーカイブ|リサイクル)/.test(d.stg || "");
    const x = { id: c.id, u: c.u, co: c.company || "", list: c.list_name || "", key: noneKeyShape(c.rk), listHas: !!c.list_has, rowOld: !!c.row_old,
      created: c.created_at ? new Date(c.created_at).toISOString().slice(0, 10) : "", last: c.last_at ? new Date(c.last_at).toISOString().slice(0, 10) : "", touch: noneTouch(c.last_at), attempts: c.attempts || 0,
      src: d.src || c.sf_src || "不明", sfSt: c.sf_st || "", promise: c.next_why === WHY_HUMAN_A, nextAt: c.next_at ? new Date(c.next_at).toISOString().slice(0, 16) : "",
      apo: !!(c.log_apo || d.apo), cx, nur: !!(c.log_nur || d.nur), inQ: !!c.in_q,
      match: c.m.how, mk: c.m.k || "", mco: coOf.get(c.m.k) || "",
      mGate: !c.m.k ? "" : gOk.has(c.m.k) ? "通る" : (gNg.get(c.m.k) || {}).why || "", mDrop: (gNg.get(c.m.k) || {}).drop || "", mOwner: d.asg || "", mLead: !!d.has_lead };
    x.protect = noneProtect(x);
    x.why = !x.listHas ? "リストごと無い" : x.key === "sha1" ? "初期の取り込み（中身の sha1 の鍵）" : x.rowOld ? "前の取り込みにはあった（いまの回で落ちた）" : "行が無い（鍵はいまの形）";
    x.opt = x.protect.length ? "守る（(a)に入れない）" : x.mGate === "通る" && !x.mLead ? "(c)つなぎ直すとかけられる" : x.mGate === "通る" ? "(c)通るが別のリードが既にある" : x.mk ? "(c)つないでも条件外" : "(a)の対象（つなぎ先なし）";
    out.push(x);
  }
  const cnt = (f, rs = out) => rs.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
  const sum = { n: out.length, inQueue: out.filter((x) => x.inQ).length, mainRows: main.length,
    why: cnt((x) => x.why), key: cnt((x) => x.key), created: cnt((x) => x.created.slice(0, 7)), person: cnt((x) => x.u), src: cnt((x) => x.src), touch: cnt((x) => x.touch),
    protect: { アポ: out.filter((x) => x.apo).length, コネクト情報: out.filter((x) => x.cx).length, 約束の日: out.filter((x) => x.promise).length, "追いかけ/ナーチャリング": out.filter((x) => x.nur).length, どれか: out.filter((x) => x.protect.length).length },
    match: cnt((x) => x.match), mGate: cnt((x) => x.mGate || "（つなぎ先なし）"), mDrop: cnt((x) => x.mDrop), opt: cnt((x) => x.opt), optInQueue: cnt((x) => x.opt, out.filter((x) => x.inQ)),
    byPerson: Object.fromEntries([...new Set(out.map((x) => x.u))].map((u) => { const rs = out.filter((x) => x.u === u); return [u, { n: rs.length, inQ: rs.filter((x) => x.inQ).length, opt: cnt((x) => x.opt, rs) }]; })),
    options: {
      a: { n: out.filter((x) => !x.protect.length).length, inQueue: out.filter((x) => !x.protect.length && x.inQ).length, note: "持ちから外して未割り振りへ（守る印のある会社は入れない）。控え（元の担当）を残して戻せる形" },
      b: { n: out.length, note: "そのまま残す（「かける」では関所で止まり続ける。出るのは約束の日の会社だけ。コネクト情報・ナーチャリングの例外は行が無いので効かない）" },
      c: { matched: out.filter((x) => x.mk).length, pass: out.filter((x) => x.mGate === "通る").length, passNoOther: out.filter((x) => x.mGate === "通る" && !x.mLead).length, note: "いまの主のリストの行（1行に決まる）へ src_key をつなぎ直す。pass＝つなぎ直すと関所を通る" } } };
  //   tsv（2026-12-16）：1件ずつの一覧を短い形で返す（道具の返事が大きくなりすぎないように、くり返す文字は番号にして dict で引く）。
  //   列＝id・人・会社名・選択肢・なぜ行が無いか・リードソース・最後にかけた日・守る印（A=アポ C=コネクト情報 P=約束の日 N=追いかけ/ナーチャリング Q=いま「かける」に出うる）・約束の日時・つなぎ方・つないだら関所・落ちた条件・つなぐ行のいまの担当
  if (tsv) {
    const dict = {}; const code = (f, v) => { const a = dict[f] || (dict[f] = []); let i = a.indexOf(v); if (i < 0) { a.push(v); i = a.length - 1; } return i; };
    const rs = (onlyQ ? out.filter((x) => x.inQ) : out).sort((a, b) => a.u.localeCompare(b.u) || a.opt.localeCompare(b.opt) || a.co.localeCompare(b.co, "ja"));
    const o0 = Number(offset) || 0, part = rs.slice(o0, o0 + Math.min(Number(limit) || 700, 1500));
    const lines = part.map((x) => [x.id, code("u", x.u), String(x.co).replace(/[\t\n]/g, " "), code("opt", x.opt), code("why", x.why), code("src", x.src), x.last,
      `${x.apo ? "A" : ""}${x.cx ? "C" : ""}${x.promise ? "P" : ""}${x.nur ? "N" : ""}${x.inQ ? "Q" : ""}`, x.promise ? x.nextAt : "", code("match", x.match), code("mGate", x.mGate), code("drop", x.mDrop), code("owner", x.mOwner)].join("\t"));
    return { total: rs.length, offset: o0, n: part.length, dict, tsv: lines.join("\n") };
  }
  return { day, sum, ...(wantRows ? { rows: out.slice(Number(offset) || 0, (Number(offset) || 0) + Math.min(Number(limit) || 400, cap)), total: out.length } : {}), note: "読むだけ。何も動かしていません" };
}
