// かけるリストを、メンバーごとの役割で配り直す（2026-12-15 福井さん）。
//
// 決まり（福井さん 12/15 10:51）：
//   ・足立さん＝過去失注の会社を中心に。小賀坂さん＝採用担当者名が分からない会社を中心に。
//     重永さん＝アポ確率の高い会社を、リードソース・過去失注が片寄らないように。ほかの人＝残りを、ソース×過去失注がそろうように均等に。
//   ・1人あたり約500件（役割の会社が足りなければ、ほかの会社で埋める）。
//   ・担当のいないコネクト情報獲得の会社（アポでなく、主のリストにある会社）も配る。
//   ・動かさない会社：担当のあるコネクト情報獲得・約束の日がある・ナーチャリング・アポ（12/8・12/10 の決まり）。
//   ・動かすのは必要な分だけ。行き来（A→B と B→A）は作らない。
// 架電中に動かすので、本人が今日かけた会社・掛け直しの約束がある会社・いまの今日の分の上から20件（画面に出ている・すぐ出る会社）は動かさない。
// 付け替えは mc_role_deal に1件ずつ前の担当を控えるので、undo で元に戻せる。読むだけの下見（plan）と、書く run を分けている。
import { dbPool, BALES_NONE, BALES_PL, mcRoleSql, mcBalesMainKey, mcBalesMainCol, mcBalesHandoff, mcBalesToday, getSettings, saveSettings, mcTodayOutCheck } from "./db.js";
import { fairOrd, balKey, rosterAllNow, personOf } from "./mcfair.js";
import { jstDay } from "./mcnormalize.js";
import { resolveOwner, balesOwnSql } from "./mcmodel_owner.js";
import { mustCheck, mustOn } from "./mcmust.js";

const P = () => dbPool();
export const ROLE_TARGET = 500;
// 役割（名前は名簿の name。名簿の書き方違いは personOf で当てる）
export const ROLES = { pl: "足立 瞬弥", noName: "小賀坂和也", top: "重永浩汰" };
// 採用担当者名が分からない：MOCHICALL のリードで「担当者名が分かる」の印（mcseg.js condsOf）も、架電で聞いた名前も無い。
//   印があっても、名前が仮の書き方（担当者・ご担当者・[未指定]・未指定・不明・-）なら分からないとみなす
export const NONAME_RE = /^(\[?未指定\]?|不明|ご?担当者?(様|さま)?|採用担当者?|人事担当者?|-+|ー+|なし|無し)$/;
export const isNoName = ({ named, person }) => {
  const p = String(person || "").normalize("NFKC").replace(/[\s　]+/g, "").replace(/(様|さま|さん|殿)$/, "");
  return !named || !p || NONAME_RE.test(p);
};

// 均等に散らして n 件を選ぶ（並びの上だけを取らない＝ほかの人の質を落とさない）
const spread = (arr, n) => { if (n >= arr.length) return arr.slice(); const out = []; for (let i = 0; i < n; i++) out.push(arr[Math.floor(((i + 0.5) * arr.length) / n)]); return out; };

/**
 * 役割で配り直す計画（DB なし・試験用）。
 * people＝[{ name, owner }]、rows＝[{ id, who（持っている人の name・無ければ null）, s, pl, p, cn, fix, noName, must }]
 *   fix＝動かさない（持っている人の会社のまま）。must＝担当のいないコネクト情報の会社（必ず配る・配ったあとは動かさない）
 * 戻り値：plan＝[{ id, from, to }]（to が null＝未割り振りへ戻す）、before/after（人ごとの件数・役割の数）
 */
const tick = () => new Promise((ok) => setImmediate(ok));   // 段の間でサーバーを手放す（1万件で約90ms かかるため。重さの決まり 50ms）
export async function rolePlan(people, rows, { target = ROLE_TARGET, roles = ROLES, excess = "free" } = {}) {
  rows = rows.slice().sort(fairOrd);   // はじめに1回だけ並べる（以下の filter は並びを保つので、並べ直さない）
  const rank = new Map(rows.map((x, i) => [x.id, i])), byRank = (a, b) => rank.get(a.id) - rank.get(b.id);
  const names = people.map((p) => p.name), N = names.length || 1;
  const held = new Map(names.map((n) => [n, rows.filter((x) => x.who === n)]));
  const free = rows.filter((x) => !x.who || !held.has(x.who));
  const fixedOf = new Map(names.map((n) => [n, held.get(n).filter((x) => x.fix)])), F = (n) => fixedOf.get(n);   // 何度も呼ぶので先に作る
  const total = rows.filter((x) => x.who && held.has(x.who)).length + free.length;
  const T = Math.min(target, Math.floor(total / N));
  const slots = new Map(names.map((n) => [n, Math.max(0, T - F(n).length)]));
  const over = new Set(names.filter((n) => held.get(n).length > T));
  const final = new Map(names.map((n) => [n, F(n).slice()]));
  const taken = new Set(rows.filter((x) => x.fix && x.who && held.has(x.who)).map((x) => x.id));
  const room = (n) => slots.get(n) - (final.get(n).length - F(n).length);
  const gcnt = new Map(names.map((n) => [n, new Map()]));   // 人ごと・組ごとの件数（足りない組を探すたびに数え直さないため）
  const put = (n, x) => { final.get(n).push(x); taken.add(x.id); const m = gcnt.get(n), k = balKey(x); m.set(k, (m.get(k) || 0) + 1); };
  for (const n of names) for (const x of final.get(n)) { const m = gcnt.get(n), k = balKey(x); m.set(k, (m.get(k) || 0) + 1); }
  //   役割の人が、ほかから取ってよい会社：目標より多い人の会社と、未割り振り（目標より少ない人からは取らない＝行き来を作らない）
  const supply = (me) => [...free, ...[...over].filter((n) => n !== me).flatMap((n) => held.get(n))].filter((x) => !x.fix || x.must);
  const pick = (me, want, { top = false } = {}) => {
    const own = held.get(me).filter((x) => !x.fix && !taken.has(x.id) && want(x));
    if (top) {
      //   重永さん：自分の持ちと、取ってよい会社をまとめてアポ確率の上から、ソース×過去失注の組を全体の割合どおりに取る（片寄らないように）。
      //   自分の持ちを先に残すと、持ちのアポ確率が低いときに見込みがいちばん低くなる（12/15 の下見で7人中7位だった）。選ばなかった自分の持ちは手放す
      const cand = [...own, ...supply(me).filter((x) => !taken.has(x.id))].sort(byRank);
      //   組の割合は「アポ確率の上位（空きの2倍）」の中の割合で決める。全体の割合（ASUMO全リストが約8割・アポ確率が低い）にそろえると、
      //   見込みがほかの人より低くなった（12/15 の下見で2位）。上位の中で、ソース×過去失注が片寄らないように取る
      const n = room(me), topK = cand.slice(0, Math.max(n * 2, n)), gk = new Map(); for (const x of topK) gk.set(balKey(x), (gk.get(balKey(x)) || 0) + 1);
      const quota = new Map([...gk].map(([k, c]) => [k, Math.round((c / (topK.length || 1)) * n)]));
      for (const x of cand) { if (room(me) <= 0) break; const k = balKey(x); if ((quota.get(k) || 0) <= 0) continue; quota.set(k, quota.get(k) - 1); put(me, x); }
      for (const x of cand) { if (room(me) <= 0) break; if (!taken.has(x.id)) put(me, x); }
      return;
    }
    for (const x of spread(own, Math.min(own.length, room(me)))) put(me, x);
    if (room(me) <= 0) return;
    const out = supply(me).filter((x) => !taken.has(x.id) && want(x)).sort(byRank);
    if (!top) { for (const x of spread(out, Math.min(out.length, room(me)))) put(me, x); return; }
    //   重永さん：アポ確率の上から、ソース×過去失注の組を全体の割合どおりに取る（片寄らないように）
    const all = rows.length || 1, gk = new Map(); for (const x of rows) gk.set(balKey(x), (gk.get(balKey(x)) || 0) + 1);
    const n = room(me), quota = new Map([...gk].map(([k, c]) => [k, Math.round((c / all) * n)]));
    for (const x of out) { if (room(me) <= 0) break; const k = balKey(x); if ((quota.get(k) || 0) <= 0) continue; quota.set(k, quota.get(k) - 1); put(me, x); }
    for (const x of out) { if (room(me) <= 0) break; if (!taken.has(x.id)) put(me, x); }   // 組の割り当てで余った枠は上から
  };
  await tick();
  //   0) 担当のいないコネクト情報の会社は先に、役割に合う人→いちばん空きの多い人へ（必ず配る）
  for (const x of free.filter((y) => y.must)) {
    const r = x.pl && names.includes(roles.pl) ? roles.pl : x.noName && names.includes(roles.noName) ? roles.noName : null;
    const to = r && room(r) > 0 ? r : [...names].sort((a, b) => room(b) - room(a))[0];
    put(to, x);
  }
  await tick();
  //   1) 役割の人：重永さん（アポ確率の上から・片寄らない）→ 足立さん（過去失注）→ 小賀坂さん（担当者名なし）
  //   重永さんを先に（12/15 の下見で、足立さん・小賀坂さんが先に取ると重永さんの見込みが3位だった）。役割の会社は人によって重ならないので、先に取っても役割は崩れない
  if (held.has(roles.top)) pick(roles.top, () => true, { top: true });
  await tick(); if (held.has(roles.pl)) pick(roles.pl, (x) => !!x.pl);
  await tick(); if (held.has(roles.noName)) pick(roles.noName, (x) => !!x.noName);
  await tick();
  //   2) みんな：自分の持ちを空きまで残す（動かさない）。多い人は、全体の割合より多く持っている組から手放す
  const gAll = new Map(); for (const x of rows) gAll.set(balKey(x), (gAll.get(balKey(x)) || 0) + 1);
  for (const n of names) {
    const mine = held.get(n).filter((x) => !x.fix && !taken.has(x.id));
    const r = room(n); if (r <= 0) continue;
    if (mine.length <= r) { for (const x of mine) put(n, x); continue; }
    const by = new Map(); for (const x of mine) { const k = balKey(x); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
        const keepN = new Map([...by.keys()].map((k) => [k, 0]));
    for (let i = 0; i < r; i++) {   // 全体の割合に足りない組から1件ずつ残す
      let bk = null, bd = -Infinity;
      for (const [k, a] of by) { if (keepN.get(k) >= a.length) continue; const d = (gAll.get(k) / rows.length) * r - keepN.get(k); if (d > bd) { bd = d; bk = k; } }
      if (bk == null) break; keepN.set(bk, keepN.get(bk) + 1);
    }
    for (const [k, c] of keepN) for (const x of spread(by.get(k), c)) put(n, x);
  }
  await tick();
  //   3) 足りない人へ：残った会社（多い人が手放した分・役割の人が手放した分・未割り振り）を、組が足りない人へアポ確率→接続率の順に
  const short = () => names.filter((n) => room(n) > 0);
  const left = rows.filter((x) => !taken.has(x.id) && (!x.fix || x.must));
  const gives = new Set();   // 手放した人（受け取らない）
  for (const n of names) if (held.get(n).some((x) => !taken.has(x.id))) gives.add(n);
  for (const x of left) {
    const cand = short().filter((n) => !gives.has(n) && n !== x.who); if (!cand.length) break;
    const k = balKey(x); let best = null, bd = -Infinity, br = Infinity;
    for (const n of cand) { const have = gcnt.get(n).get(k) || 0, d = (gAll.get(k) / rows.length) * T - have, r = room(n) / Math.max(1, slots.get(n));
      if (d > bd + 1e-9 || (Math.abs(d - bd) <= 1e-9 && r > br)) { bd = d; br = r; best = n; } }
    put(best, x);
  }
  await tick();
  //   4) 計画：持ち主が変わる会社。残った持ちの会社は excess＝free なら未割り振りへ、keep ならその人のまま
  const plan = [];
  for (const n of names) for (const x of final.get(n)) if (x.who !== n) plan.push({ id: x.id, from: x.who || null, to: n });
  for (const n of names) for (const x of held.get(n)) if (!taken.has(x.id)) { if (excess === "free") plan.push({ id: x.id, from: n, to: null }); else final.get(n).push(x); }
  const sum = (arr) => ({ n: arr.length, pl: arr.filter((x) => x.pl).length, noName: arr.filter((x) => x.noName).length, fixed: arr.filter((x) => x.fix).length,
    p: arr.length ? +(arr.reduce((t, x) => t + (x.p || 0), 0) / arr.length * 100).toFixed(3) : 0, by: arr.reduce((o, x) => ((o[x.s || "-"] = (o[x.s || "-"] || 0) + 1), o), {}) });
  const moves = new Map(); for (const m of plan) { const k = `${m.from || "（未割り振り）"}→${m.to || "（未割り振り）"}`; moves.set(k, (moves.get(k) || 0) + 1); }
  return { target: T, plan, before: names.map((n) => ({ who: n, ...sum(held.get(n)) })), after: names.map((n) => ({ who: n, ...sum(final.get(n)) })),
    freeBefore: free.length, moved: plan.length, moves: [...moves].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n) };
}

// 重永さんの分だけ、ソース×過去失注を母集団（今日かけられる会社ぜんぶ）の割合に近づけ、その中でアポ確率の高い会社にする（2026-12-15 福井さん）。
//   12/15 の配り直しで重永さんは ASUMO全リスト 91%・過去失注 2% になった（上位の中の割合で選んだため）。「バランス良く混ぜて」に合わせる。
//   ほかの人の持ちは触らない（足立さんの過去失注・小賀坂さんの担当者名なしを崩さない）。取るのは未割り振りからだけ、手放すのは未割り振りへだけ（行き来を作らない）。
//   件数は今のまま。多すぎる組はアポ確率の低い順に手放し、足りない組は未割り振りのアポ確率の高い順に取る。動かさない会社は手放さない
export async function topBalancePlan(people, rows, { roles = ROLES } = {}) {
  const me = roles.top, names = people.map((p) => p.name);
  if (!names.includes(me)) throw new Error(`${me} さんが名簿にいません`);
  rows = rows.slice().sort(fairOrd);
  const all = rows.length || 1, share = new Map();
  for (const x of rows) share.set(balKey(x), (share.get(balKey(x)) || 0) + 1);
  const mine = rows.filter((x) => x.who === me), free = rows.filter((x) => !x.who || !names.includes(x.who));
  const n = mine.length, cnt = new Map(); for (const x of mine) cnt.set(balKey(x), (cnt.get(balKey(x)) || 0) + 1);
  //   組ごとの目標＝母集団の割合×件数（端数は大きい順に1件ずつ）
  const raw = [...share].map(([k, c]) => ({ k, w: (c / all) * n })), q = new Map(raw.map((x) => [x.k, Math.floor(x.w)]));
  let rest = n - [...q.values()].reduce((t, v) => t + v, 0);
  for (const x of raw.sort((a, b) => (b.w - Math.floor(b.w)) - (a.w - Math.floor(a.w)))) { if (rest <= 0) break; q.set(x.k, q.get(x.k) + 1); rest--; }
  await tick();
  const give = [], take = [], freeBy = new Map();
  for (const x of free) { if (x.must) continue; const k = balKey(x); if (!freeBy.has(k)) freeBy.set(k, []); freeBy.get(k).push(x); }
  //   足りない組を先に取る（取れた分だけ、多すぎる組から手放す＝件数を保つ）
  let need = 0;
  for (const [k, want] of q) { const have = cnt.get(k) || 0; if (have >= want) continue; const got = (freeBy.get(k) || []).slice(0, want - have); take.push(...got); need += got.length; }
  const over = [...cnt].map(([k, c]) => ({ k, extra: c - (q.get(k) || 0) })).filter((x) => x.extra > 0).sort((a, b) => b.extra - a.extra);
  for (const o of over) {
    if (need <= 0) break;
    const cand = mine.filter((x) => balKey(x) === o.k && !x.fix).reverse();   // アポ確率の低い順
    const g = cand.slice(0, Math.min(o.extra, need)); give.push(...g); need -= g.length;
  }
  //   手放せた数より多く取っていたら、取る分をアポ確率の低い方から減らす（件数を保つ）
  if (take.length > give.length) { take.sort(fairOrd); take.length = give.length; }
  const plan = [...take.map((x) => ({ id: x.id, from: null, to: me })), ...give.map((x) => ({ id: x.id, from: me, to: null }))];
  const gIds = new Set(give.map((x) => x.id)), after = [...mine.filter((x) => !gIds.has(x.id)), ...take];
  const sum = (arr) => ({ n: arr.length, pl: arr.filter((x) => x.pl).length, noName: arr.filter((x) => x.noName).length, fixed: arr.filter((x) => x.fix).length,
    p: arr.length ? +(arr.reduce((t, x) => t + (x.p || 0), 0) / arr.length * 100).toFixed(3) : 0, by: arr.reduce((o, x) => ((o[x.s || "-"] = (o[x.s || "-"] || 0) + 1), o), {}) });
  const byWho = (n2) => rows.filter((x) => x.who === n2);
  const before = names.map((n2) => ({ who: n2, ...sum(byWho(n2)) })), afterAll = names.map((n2) => ({ who: n2, ...sum(n2 === me ? after : byWho(n2)) }));
  //   比べる表：母集団と重永さんの前後の、ソース別・過去失注の割合（%）
  const pct = (arr, f) => (arr.length ? +((arr.filter(f).length / arr.length) * 100).toFixed(1) : 0);
  const srcs = [...new Set(rows.map((x) => x.s || "-"))].map((src) => ({ s: src, pop: pct(rows, (x) => (x.s || "-") === src), before: pct(mine, (x) => (x.s || "-") === src), after: pct(after, (x) => (x.s || "-") === src) }))
    .sort((a, b) => b.pop - a.pop).slice(0, 12);
  const compare = { sources: srcs, pastLost: { pop: pct(rows, (x) => x.pl), before: pct(mine, (x) => x.pl), after: pct(after, (x) => x.pl) } };
  return { target: n, plan, before, after: afterAll, freeBefore: free.length, moved: plan.length,
    moves: [{ k: `（未割り振り）→${me}`, n: take.length }, { k: `${me}→（未割り振り）`, n: give.length }], compare };
}

// ---- 本番のデータを読む（読むだけ） ----
async function loadRows() {
  const mk = await mcBalesMainKey(), mc = mk ? await mcBalesMainCol(mk) : "";
  if (!mk || !mc) throw new Error("リスト管理の主のリストを読めませんでした");
  const roster = await rosterAllNow(); if (!roster || !roster.length) throw new Error("インターン生の名簿を読めませんでした");
  const S = mcRoleSql(), day = jstDay();
  const STG = `COALESCE(r.data->>'lastLeadStageName','')`;
  const rs = (await P().query(`SELECT r.list_key AS l, r.row_key AS k, r.assign_name AS an, CASE WHEN r.list_key = $1 THEN ${balesOwnSql("r.", "$2")} ELSE '' END AS bo,
      (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key) AS ho,
      COALESCE(NULLIF(r.data->>'leadSources.0.name',''), NULLIF(l.lead_source,''), '-') AS s, (${BALES_PL.replace(/\bsf->/g, "r.sf->")}) AS pl, r.apo_p AS p,
      (${STG} ~ 'コネクト情報' AND ${STG} !~ '(アーカイブ|リサイクル)') AS cx, ${S.nurture} AS nur, ${S.apo} AS apo,
      COALESCE((SELECT bool_or(left(e.value #>> '{}', 10) <= $3) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.reservedAt$'
        AND COALESCE(r.data->>regexp_replace(e.key, 'reservedAt$', 'isDone'), '') <> 'true'), false) AS due,
      (SELECT min(left(e.value #>> '{}', 10)) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.reservedAt$'
        AND COALESCE(r.data->>regexp_replace(e.key, 'reservedAt$', 'isDone'), '') <> 'true') AS nd,
      r.data->>'callResult' AS cr, r.data->>'lastCalledAt' AS lc, r.data->>'lastActivityAt' AS la
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
    WHERE ${S.vis} AND (${S.canCall} OR (${STG} ~ 'コネクト情報' AND ${STG} !~ '(アーカイブ|リサイクル)' AND NOT ${S.apo}))`, [mk, mc, day])).rows;
  //   MOCHICALL のリード：担当者名・今日かけた・掛け直しの約束（別に読む。src_key に索引がある）
  const keys = rs.map((r) => `${r.l}|${r.k}`), lead = new Map();
  for (let i = 0; i < keys.length; i += 5000) {
    for (const c of (await P().query(`SELECT c.src_key, (c.seg->'conds' ? 'name' OR COALESCE(c.hearing->>'name','') <> '') AS named, COALESCE(NULLIF(c.hearing->>'name',''), c.person, '') AS person,
        c.next_at, c.last_at FROM mc_call_leads c WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) AND c.dup_of IS NULL`, [keys.slice(i, i + 5000)])).rows) lead.set(c.src_key, c);
  }
  //   いまの今日の分の上から20件（画面に出ている・すぐ出る会社）
  const onScreen = new Set();
  for (const t of (await P().query(`SELECT list_key, info FROM mochica_bales_today WHERE day = $1 AND right(owner_key, 1) <> '|'`, [day])).rows) {
    const ord = Array.isArray((t.info || {}).order) ? t.info.order : [];
    for (const x of ord.slice(0, 20)) onScreen.add(String(x).includes("|") ? String(x) : `${t.list_key}|${x}`);
  }
  //   今日の分に入れない会社（断られて間もない・最近かけた・SF でアポ済みなど。mctodayout.js の判定）は数えも動かしもしない。
  //   かけるリストの条件（流れ）を通っても今日の分に出ない会社を500件に数えると、今日の分が目標より大きく少なくなる（12/15 の1回目：足立さん 500件の持ちで今日の分 146件）。
  //   人ごとに変わる「掛け直しの時刻待ち（wait）」は数える
  const outWhy = new Map(), ms = (v) => { const t = Date.parse(String(v || "")); return Number.isFinite(t) ? t : 0; };
  for (let i = 0; i < rs.length; i += 3000) {
    const part = rs.slice(i, i + 3000).map((r) => ({ sk: `${r.l}|${r.k}`, cr: r.cr || "", lc: ms(r.lc), la: ms(r.la), nd: r.nd || "", fu: false }));
    const w = await mcTodayOutCheck(part, day, { listKey: mk, col: mc, val: "" }).catch(() => null);
    if (w) for (const [k, v] of w) if (v && v !== "wait") outWhy.set(k, v);
  }
  //   必須の証拠（新卒媒体の掲載・従業員100名以上など。mcmust.js）がそろわない会社も、今日の分には出ない（db.js mcTodayHold が外す）。
  //   これを見ないと、入れ替えで入れた会社が今日の分に出ない（12/15：重永さんへ入れたマイナビ掲載21件のうち今日の分に出たのは1件）
  const mustOff = new Set();
  if (await mustOn(P()).catch(() => null)) {
    const cand = rs.filter((r) => !outWhy.has(`${r.l}|${r.k}`));
    for (let i = 0; i < cand.length; i += 3000) {
      const mu = await mustCheck(P(), cand.slice(i, i + 3000).map((r) => ({ l: r.l, k: r.k }))).catch(() => null);
      if (!mu) continue;
      for (const r of cand.slice(i, i + 3000)) { const v = mu.get(`${r.l}|${r.k}`); if (v && !v.ok) mustOff.add(`${r.l}|${r.k}`); }
    }
  }
  for (const k of mustOff) outWhy.set(k, "must");
  const dayStart = Date.parse(`${day}T00:00:00+09:00`);
  const rows = [], why = { fix: { cx: 0, due: 0, nur: 0, apo: 0, promise: 0, calledToday: 0, onScreen: 0 }, others: 0 };
  for (const r of rs) {
    const sk = `${r.l}|${r.k}`, c = lead.get(sk) || {};
    const o = resolveOwner({ assign: r.an === BALES_NONE ? "" : r.an, handoff: r.ho, bales: r.an === BALES_NONE ? "" : r.bo });
    const pe = o ? personOf(o, roster) : null;
    if (o && !pe) { why.others++; continue; }   // 名簿の外の人（FS・管理者など）の会社は触らない
    const calledToday = c.last_at && new Date(c.last_at).getTime() >= dayStart;
    const f = { cx: !!r.cx && !!pe, due: !!r.due, nur: !!r.nur && !!pe, apo: !!r.apo, promise: !!c.next_at, calledToday: !!calledToday, onScreen: onScreen.has(sk) };
    const fix = Object.values(f).some(Boolean);
    if (pe) for (const [k, v] of Object.entries(f)) if (v) { why.fix[k]++; break; }
    const must = !pe && !!r.cx && !r.apo && r.l === mk;
    if (outWhy.has(sk) && !must) { why.out = (why.out || 0) + 1; continue; }   // 今日の分に出ない会社（担当はそのまま・数えない）
    if (!pe && !must && (r.nur || r.apo || !!c.next_at)) continue;   // 担当なしのナーチャリング・約束・アポは配らない（前と同じ）
    rows.push({ id: sk, l: r.l, k: r.k, who: pe ? pe.name : null, s: r.s, pl: !!r.pl, p: r.p != null ? Number(r.p) : 0, cn: null, fix: pe ? fix : false, must,
      noName: isNoName({ named: !!c.named, person: c.person }), hasLead: !!c.src_key });
  }
  return { mk, mc, roster, rows, why };
}

const planOf = (roster, rows, opt) => (opt && opt.mode === "top" ? topBalancePlan(roster, rows, opt) : rolePlan(roster, rows, opt));
const shape = (r, why, roster) => {
  const top = (arr) => arr.slice().sort((a, b) => b.p - a.p);
  const allP = r.after.map((x) => x.p).sort((a, b) => b - a);
  return { target: r.target, freeBefore: r.freeBefore, moved: r.moved, moves: r.moves.slice(0, 40), why, compare: r.compare,
    before: r.before.map(({ by, ...x }) => x), after: r.after.map(({ by, ...x }) => x),
    role: { pl: ROLES.pl, noName: ROLES.noName, top: ROLES.top, topRank: allP.length ? top(r.after).findIndex((x) => x.who === ROLES.top) + 1 : null },
    roster: roster.map((p) => p.name) };
};

export async function roleDealPreview(opt = {}) {   // opt.mode＝"top" で重永さんの分だけ入れ替える
  const { roster, rows, why } = await loadRows();
  return { dry: true, ...shape(await planOf(roster, rows, opt), why, roster), note: "下見だけ。何も動かしていません" };
}

// 実行：付け替える会社の前の担当（assign_name・assign_email・渡した印）を mc_role_deal に控えてから付け替える
export async function roleDealRun({ by = "", opt = {} } = {}) {
  await P().query(`CREATE TABLE IF NOT EXISTS mc_role_deal (run_id TEXT, list_key TEXT, row_key TEXT, to_name TEXT, prev_name TEXT, prev_email TEXT, prev_ho TEXT, prev_ho_email TEXT, at TIMESTAMPTZ DEFAULT now(), by_user TEXT, undone_at TIMESTAMPTZ)`);
  const { roster, rows, why } = await loadRows();
  const r = await planOf(roster, rows, opt), byId = new Map(rows.map((x) => [x.id, x])), own = new Map(roster.map((p) => [p.name, p]));
  const runId = `rd${Date.now()}`;
  const L = r.plan.map((m) => byId.get(m.id).l), K = r.plan.map((m) => byId.get(m.id).k), TO = r.plan.map((m) => (m.to ? own.get(m.to).owner : ""));
  await P().query(`INSERT INTO mc_role_deal (run_id, list_key, row_key, to_name, prev_name, prev_email, prev_ho, prev_ho_email, by_user)
    SELECT $1, u.l, u.k, NULLIF(u.t, ''), r.assign_name, r.assign_email, h.member, h.email, $5 FROM unnest($2::text[], $3::text[], $4::text[]) AS u(l, k, t)
      JOIN mochica_bales_rows r ON r.list_key = u.l AND r.row_key = u.k LEFT JOIN mochica_bales_handoff h ON h.list_key = u.l AND h.row_key = u.k`, [runId, L, K, TO, by]);
  const per = new Map();
  for (let i = 0; i < r.plan.length; i++) { const t = TO[i] || ""; if (!per.has(t)) per.set(t, []); per.get(t).push({ l: L[i], k: K[i] }); }
  let moved = 0;
  for (const [to, items] of per) {
    if (to) { const p = roster.find((x) => x.owner === to); const res = await mcBalesHandoff(items, to, { email: p ? p.email : "", stage: "role-deal", by: `役割の配り直し ${by}`, cap: false }); moved += res.n; }
    else {
      const u = await P().query(`UPDATE mochica_bales_rows r SET assign_name = '${BALES_NONE}', assign_email = NULL FROM unnest($1::text[], $2::text[]) AS x(l, k) WHERE r.list_key = x.l AND r.row_key = x.k`,
        [items.map((x) => x.l), items.map((x) => x.k)]);
      await P().query(`DELETE FROM mochica_bales_handoff h USING unnest($1::text[], $2::text[]) AS x(l, k) WHERE h.list_key = x.l AND h.row_key = x.k`, [items.map((x) => x.l), items.map((x) => x.k)]);
      moved += u.rowCount;
    }
  }
  //   今日はもう補充しない（db.js mcTodayHold が mcRoleDealDay を見る）。そのうえで全員の今日の分を作り直す（並びをアポ確率→接続率に・外した会社を抜く）。
  //   作り直しは裏で1人ずつ（7人で数分かかるため）。動かさなかった会社（今日かけた・上から20件）はそのまま残る
  await saveSettings({ mcRoleDealDay: jstDay(), mcRoleDealLast: { runId, at: new Date().toISOString(), moved } });
  const mk2 = await mcBalesMainKey(), mc2 = await mcBalesMainCol(mk2);
  const touched = new Set(r.plan.flatMap((m) => [m.from, m.to]).filter(Boolean));   // 持ちが変わった人だけ作り直す（ほかの人のかけるリストは触らない）
  (async () => { for (const p of roster) if (p.owner && touched.has(p.name)) await mcBalesToday(mk2, { col: mc2, val: p.owner, rebuild: true }).catch((e) => console.warn(`[mcroledeal] ${p.owner} のかけるリストを作り直せませんでした`, e.message));
    console.log(`[mcroledeal] ${runId} の全員のかけるリストの作り直しが終わりました`); })().catch(() => {});
  console.log(`[mcroledeal] 役割で配り直しました ${runId}：${moved}件（${r.moves.slice(0, 12).map((x) => `${x.k} ${x.n}`).join("・")}）`);
  return { dry: false, runId, written: moved, ...shape(r, why, roster) };
}

// 戻す：その run で付け替えた会社のうち、いまも付け替えた先のままのものを、前の担当・渡した印に戻す
export async function roleDealUndo(runId) {
  const rs = (await P().query(`SELECT * FROM mc_role_deal WHERE run_id = $1 AND undone_at IS NULL`, [runId])).rows;
  let n = 0;
  for (const x of rs) {
    const u = await P().query(`UPDATE mochica_bales_rows SET assign_name = $3, assign_email = $4 WHERE list_key = $1 AND row_key = $2 AND COALESCE(assign_name, '') = COALESCE($5, '${BALES_NONE}')`,
      [x.list_key, x.row_key, x.prev_name, x.prev_email, x.to_name]);
    if (!u.rowCount) continue; n++;
    if (x.prev_ho) await P().query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email) VALUES ($1,$2,$3,$4) ON CONFLICT (list_key, row_key) DO UPDATE SET member = EXCLUDED.member, email = EXCLUDED.email`, [x.list_key, x.row_key, x.prev_ho, x.prev_ho_email]);
    else await P().query(`DELETE FROM mochica_bales_handoff WHERE list_key = $1 AND row_key = $2`, [x.list_key, x.row_key]);
  }
  await P().query(`UPDATE mc_role_deal SET undone_at = now() WHERE run_id = $1 AND undone_at IS NULL`, [runId]);
  await saveSettings({ mcRoleDealDay: null }).catch(() => {});   // 補充を止めた日も戻す
  return { runId, undone: n, of: rs.length };
}
