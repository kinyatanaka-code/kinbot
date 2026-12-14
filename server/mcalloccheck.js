// かけるリストの配り方の確かめ（読み取りだけ）（2026-12-14 福井さん）。
//
// なぜ要るか：
//   決まり（12/8・12/9 福井さん）は「アポ率と接続率が最大になるように並べ、リードソースと過去失注はメンバー間で均等に配る」
//   「コネクト情報を獲得したリードは入れ替えで外さない」。本番で守られているかを、ブラウザなしで（SHOBO の MCP から）数えられるようにする。
//   画面の「かけるの状態」（/api/mccall/readiness）は1人ずつ重い数え方をするので、ここでは今日の分の表と行だけを1回ずつ読む。
//   何も書かない。今日の分が無い人の分を作ったりもしない（mcBalesToday は呼ばない）。
import { dbPool, BALES_PL, BALES_NONE } from "./db.js";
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

export async function allocCheck() {
  const day = jstDay();
  const ts = (await P().query(`SELECT list_key, owner_key, keys, ext, info, made_at FROM mochica_bales_today WHERE day = $1 AND right(owner_key, 1) <> '|' ORDER BY made_at`, [day])).rows;
  const members = [];
  for (const t of ts) {
    const who = String(t.owner_key).slice(String(t.owner_key).indexOf("|") + 1);
    const L = [], K = [];
    for (const k of Array.isArray(t.keys) ? t.keys : []) { L.push(t.list_key); K.push(String(k)); }
    for (const e of Array.isArray(t.ext) ? t.ext : []) { L.push(String(e[0])); K.push(String(e[1])); }
    const rows = L.length ? (await P().query(`SELECT r.list_key AS l, r.row_key AS k, COALESCE(NULLIF(r.data->>'leadSources.0.name',''), NULLIF(ls.lead_source,''), '-') AS s,
        (${BALES_PL}) AS pl, (COALESCE(r.data->>'lastLeadStageName','') ~ 'コネクト情報') AS cx, r.apo_p AS p,
        COALESCE((SELECT bool_or(left(e.value #>> '{}', 10) <= $3) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.reservedAt$'
          AND COALESCE(r.data->>regexp_replace(e.key, 'reservedAt$', 'isDone'), '') <> 'true'), false) AS due
      FROM unnest($1::text[], $2::text[]) AS u(a, b) JOIN mochica_bales_rows r ON r.list_key = u.a AND r.row_key = u.b
      JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at`, [L, K, day])).rows : [];
    const by = {}, m = new Map();
    let pl = 0, cx = 0;
    for (const r of rows) { by[r.s] = (by[r.s] || 0) + 1; if (r.pl) pl++; if (r.cx) cx++; m.set(`${r.l}|${r.k}`, r); }
    //   並びは今日の分を作ったときの順（info.order。「かける」の today_ord はこれを写す）
    const I = t.info || {}, ord = Array.isArray(I.order) ? I.order : [];
    const seq = ord.map((x) => { const sk = String(x).includes("|") ? String(x) : `${t.list_key}|${x}`; const r = m.get(sk); return { p: r && r.p != null ? Number(r.p) : null, pin: !!(r && r.due) }; });
    members.push({ who, made_at: t.made_at, v: I.v || null, n: rows.length, pl, cx, by, fairN: I.fair_n ?? null, refilled: I.refilled ?? null, order: orderCheck(seq) });
  }
  // コネクト情報を獲得した会社が、だれの担当からも外れていないか（外した印 assign_prev が残ったまま担当が空＝はがされた）
  const cxRows = (await P().query(`SELECT
      count(*) FILTER (WHERE COALESCE(NULLIF(r.assign_name, $1), '') <> '')::int AS held,
      count(*) FILTER (WHERE COALESCE(NULLIF(r.assign_name, $1), '') = '' AND r.assign_prev IS NOT NULL)::int AS peeled,
      count(*) FILTER (WHERE COALESCE(NULLIF(r.assign_name, $1), '') = '' AND r.assign_prev IS NULL)::int AS never
    FROM mochica_bales_rows r JOIN mochica_bales_lists ls ON ls.list_key = r.list_key AND ls.run_at = r.run_at
    WHERE COALESCE(r.data->>'lastLeadStageName','') ~ 'コネクト情報' AND COALESCE(r.data->>'lastLeadStageName','') !~ '(アーカイブ|リサイクル)'`, [BALES_NONE])
    .catch((e) => ({ rows: [{ error: e.message }] }))).rows[0];
  const plPer = members.map((x) => ({ who: x.who, n: x.n, by: { 過去失注: x.pl } }));
  return { day, people: members.length, members,
    spread: { source: spreadOf(members.filter((x) => x.n >= 20)).slice(0, 15), pastLost: spreadOf(plPer.filter((x) => x.n >= 20)) },
    connect: cxRows,
    note: "読み取りだけ。今日の分（mochica_bales_today）をまだ作っていない人は出ません。割合は今日の分が20件以上の人だけで比べます" };
}
