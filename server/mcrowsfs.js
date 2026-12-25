// リスト管理の表の「列ごとの絞り込み・並べ替え」を、データベースへの問い合わせの形にする（2026-12-22 福井さん「リスト管理のリスト表示で絞り込みおよび、ソート機能を実装」）
//   なぜ別のファイルか：前は、絞り込みが最終架電結果・所有者・SF・ステータス・ホット度だけ、並べ替えがホット順・アポ確率順だけで、列が増えるたびに
//   db.js の mcBalesRows に1つずつ書き足していた。どの列でも同じ決まりで絞れるよう、列の読み方と条件の作り方をここにまとめる。
//   決まり：画面に見えている文字で絞る・並べる。空欄は、昇順でも降順でも後ろに置く。
//   ここはデータベースに触らない（文字を組み立てるだけ）。判定の式は db.js のものを ctx で受け取る（2か所に書かないため）。
//   値も列の名前も、必ず $番号 で渡す（問い合わせの文字に直接混ぜない）。

const MAX_CF = 20;        // 一度に使える列の数
const MAX_IN = 60;        // 1つの列で選べる値の数
const OPS = new Set(["has", "in", "none", "any", "date", "num"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const s = (v, n) => String(v ?? "").trim().slice(0, n);
const bad = () => new Error("絞り込みの条件を読めませんでした。絞り込みを外して、もう一度選び直してください");

// 画面から届いた条件（JSON の文字）を確かめて、決まった形にする。
//   おかしな条件は黙って捨てずに止める。捨てると「全件」になり、表から全部を割り振るときに、絞ったつもりの外の会社まで配ってしまうため
export function parseCf(raw) {
  if (raw == null || raw === "") return [];
  let a = raw; if (typeof raw === "string") { try { a = JSON.parse(raw); } catch { throw bad(); } }
  if (!Array.isArray(a) || a.length > MAX_CF) throw bad();
  return a.map((x) => {
    const k = s(x && x.k, 200), op = s(x && x.op, 10); if (!k || !OPS.has(op)) throw bad();
    if (op === "none" || op === "any") return { k, op };
    if (op === "has") { const v = s(x.v, 200).split(/[、,，]/).map((t) => t.trim()).filter(Boolean).slice(0, 20); if (!v.length) throw bad(); return { k, op, v }; }
    if (op === "in") { const v = (Array.isArray(x.v) ? x.v : []).map((t) => String(t ?? "").trim()).slice(0, MAX_IN); if (!v.length) throw bad(); return { k, op, v }; }
    const from = s(x.from, 20), to = s(x.to, 20); if (!from && !to) throw bad();
    if (op === "date") { if ((from && !DAY.test(from)) || (to && !DAY.test(to))) throw bad(); return { k, op, from, to }; }
    if ((from && !Number.isFinite(Number(from))) || (to && !Number.isFinite(Number(to)))) throw bad();
    return { k, op, from, to };
  });
}
// 並べ替え：「col:asc:列」「col:desc:列」。ほかの形（hot・apo・空）は今までの並べ替えなので null
export function parseSort(raw) {
  const m = /^col:(asc|desc):(.+)$/s.exec(String(raw || "")); return m ? { dir: m[1], k: m[2].slice(0, 200) } : null;
}

const isCm = (k) => k === "lastActivityComment" || k === "last_activity_comment";
// その列を、集計用の細い写しだけで読めるか（読めなければ元の表を使う）
export function onFacts(k, factHas) {
  if (k.startsWith("__own:")) return factHas(k.slice(6));
  if (k.startsWith("__")) return true;
  return !isCm(k) && !k.includes("[]") && factHas(k);
}

// 数の順に並べる・数で絞るための、文字の頭の数字。「50～100人未満」は50、「～50人未満」は50より少しだけ小さい数（50～100 より前に並べるため）。
//   日付は年月日をつないだ数（2026/1/5 と 2026/12/1 を文字のまま比べると順が逆になるため）
const flat = (v) => `translate(${v}, '０１２３４５６７８９,，〜~ ', '0123456789  ～～')`;
const lead = (v) => `CASE WHEN ${v} ~ '^\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}' THEN split_part(translate(${v}, '/', '-'), '-', 1)::numeric * 10000 + split_part(translate(${v}, '/', '-'), '-', 2)::numeric * 100 + substring(split_part(translate(${v}, '/', '-'), '-', 3) from '^\\d{1,2}')::numeric
  WHEN replace(${flat(v)}, ' ', '') ~ '^～?\\d' THEN substring(replace(${flat(v)}, ' ', '') from '^～?(\\d{1,18}(?:\\.\\d{1,6})?)')::numeric - CASE WHEN replace(${flat(v)}, ' ', '') LIKE '～%' THEN 0.5 ELSE 0 END END`;
// 日付で絞るための、日本の日付（YYYY-MM-DD）。時差の印が無い日時は日本の時刻として読む（画面の出し方と同じ）
const T_RE = `^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d`;
const day = (v) => `CASE WHEN ${v} ~ '${T_RE}' THEN to_char((CASE WHEN ${v} ~ '(Z|[+-]\\d{2}:?\\d{2})$' THEN ${v} ELSE ${v} || '+09:00' END)::timestamptz AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD')
  WHEN ${v} ~ '^\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}' THEN split_part(translate(${v}, '/', '-'), '-', 1) || '-' || lpad(split_part(translate(${v}, '/', '-'), '-', 2), 2, '0') || '-' || lpad(substring(split_part(translate(${v}, '/', '-'), '-', 3) from '^\\d{1,2}'), 2, '0') END`;

// 列の中身を読む式。{ sql, kind }：kind は text（文字）・num（数）・time（日時）
//   ctx：{ p（$番号に渡す値の入れ物）, T（表の名前）, fx（写しを使うか）, cr（架電結果の決まり）, hid（アーカイブ扱いの式）, nxa（次回アクションの日時の並びの式）,
//          own(ref)（kinbot の割り振り→BALES の所有者の式）, users（[{email,name}]） }
export function colExpr(k, ctx) {
  const { p, T } = ctx, arg = (v) => { p.push(v); return `$${p.length}`; };
  if (k === "__apo") return { sql: "round((apo_p * 100)::numeric, 4)", kind: "num" };   // 0.03 が 2.9999… になり「3%以上」から漏れるのを防ぐため丸める
  if (k === "__hot") return { sql: "hot", kind: "num" };
  if (k === "__nx") return { sql: `(${ctx.nxa})[1]`, kind: "time" };
  if (k === "__cr") return { sql: `(CASE ${ctx.cr.map(([, re], i) => `WHEN COALESCE(data->>'callResult','') ~ ${arg(re)}::text THEN ${i + 1}`).join(" ")} END)`, kind: "num" };   // 絞り込みの選択肢と同じ順
  if (k === "__sf") return { sql: `(CASE WHEN COALESCE((sf->'sum'->>'n')::int,0) > 0 THEN '商談 ' || COALESCE(sf->'sum'->>'last','') WHEN COALESCE(sf->'sum'->>'status','') <> '' THEN 'リード ' || (sf->'sum'->>'status') END)`, kind: "text" };
  if (k.startsWith("__own:")) {
    // 表の所有者の列は「MOCHICALL の担当 → kinbot の割り振り → BALES の所有者」の順で出しているので、同じ順で読む
    //   所有者を1つにしたあと（ctx.one）は、表も正本 mc_owner だけを出すので、同じものを読む（db.js mcOwnersOf と同じ引き方）
    if (ctx.one) return { sql: `(SELECT o.name FROM mc_owner o WHERE o.k = COALESCE((SELECT 'c' || m.company_id FROM mochica_bales_rows br JOIN mc_company_row m ON m.row_id = br.id
      WHERE br.list_key = ${T}.list_key AND br.row_key = ${T}.row_key LIMIT 1), 'r' || ${T}.list_key || '|' || ${T}.row_key))`, kind: "text" };
    const us = (ctx.users || []).filter((u) => u && u.email);
    const e = arg(us.map((u) => String(u.email).toLowerCase())), n = arg(us.map((u) => String(u.name || u.email)));
    return { sql: `COALESCE((SELECT COALESCE(nm.n, lower(ml.assigned_to)) FROM mc_call_leads ml LEFT JOIN unnest(${e}::text[], ${n}::text[]) AS nm(e, n) ON nm.e = lower(ml.assigned_to)
      WHERE ml.src = 'bales' AND ml.src_key = ${T}.list_key || '|' || ${T}.row_key AND ml.dup_of IS NULL AND COALESCE(ml.assigned_to,'') <> '' LIMIT 1), ${ctx.own(`${arg(k.slice(6))}::text`)})`, kind: "text" };
  }
  if (k.startsWith("__")) throw bad();
  if (k.includes("[]")) {   // 「a.[].b」は配列の全部をつなげて出しているので、同じようにつなげて読む
    const re = "^" + k.split("[]").map((x) => x.replace(/[.*+?^${}()|\\[\]]/g, "\\$&")).join("\\d+") + "$";
    return { sql: `(SELECT string_agg(e.value, '、' ORDER BY length(e.key), e.key) FROM jsonb_each_text(data) e WHERE e.key ~ ${arg(re)}::text AND COALESCE(e.value,'') <> '')`, kind: "text" };
  }
  const v = `(data->>${arg(k)}::text)`;
  // アーカイブの中のカードに入った行は、画面ではステージを「アーカイブ」と出している
  if (k === "lastLeadStageName") return { sql: `(CASE WHEN ${ctx.hid} THEN 'アーカイブ' ELSE ${v} END)`, kind: "text" };
  // 最終活動コメントは、まとめた重複の記録があればそれを出し、決まった8つに無い架電結果は頭に【 】で付けて出している
  if (isCm(k)) return { sql: `(CASE WHEN COALESCE(data->>'callResult','') ~ '\\S' AND NOT (${ctx.cr.map(([, re]) => `data->>'callResult' ~ ${arg(re)}::text`).join(" OR ")}) THEN '【' || btrim(data->>'callResult') || '】 ' ELSE '' END || COALESCE(NULLIF(dup_note,''), ${v}, ''))`, kind: "text" };
  return { sql: v, kind: "text" };
}

// 絞り込みの条件1つを、WHERE に足す式にする
export function cfWhere(f, ctx) {
  const { sql, kind } = colExpr(f.k, ctx), arg = (v) => { ctx.p.push(v); return `$${ctx.p.length}`; };
  const blank = kind === "text" ? `COALESCE(btrim(${sql}),'') = ''` : `${sql} IS NULL`;
  if (f.op === "none") return `(${blank})`;
  if (f.op === "any") return `(NOT (${blank}))`;
  const text = kind === "text" ? sql : `(${sql})::text`;
  if (f.op === "has") return `(${text} ILIKE ANY(${arg(f.v.map((t) => `%${t.replace(/[\\%_]/g, "\\$&")}%`))}::text[]))`;
  if (f.op === "in") return `(COALESCE(btrim(${text}),'') = ANY(${arg(f.v)}::text[]))`;
  const x = f.op === "date" ? (kind === "time" ? `to_char(${sql} AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD')` : `(${day(text)})`) : kind === "num" ? sql : `(${lead(text)})`;
  const cast = f.op === "date" ? "text" : "numeric", w = [];
  if (f.from) w.push(`${x} >= ${arg(f.from)}::${cast}`);
  if (f.to) w.push(`${x} <= ${arg(f.to)}::${cast}`);
  return `(${w.join(" AND ")})`;
}

// その列の値の一覧と件数（絞り込みの選択肢）。いま開いている表と同じ条件の中で数えるので、選んだときの件数と合う
export function valuesSql(k, ctx, where) {
  const { sql } = colExpr(k, ctx);
  return `SELECT z.v, count(*)::int AS n FROM (SELECT btrim((${sql})::text) AS v FROM ${ctx.T} WHERE ${where} OFFSET 0) z WHERE COALESCE(z.v,'') <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT ${MAX_IN}`;
}

// 並べ替えつきで、行の印だけを選ぶ問い合わせの前半（LIMIT は呼ぶ側で付ける）
//   列の値は1行に1回だけ読む（OFFSET 0 は、それをばらして何度も読ませないため）。同じ値の行は元の並び＋行の印で決め、ページをまたいで重なり・抜けが出ないようにする
export function sortedKeysSql(st, ctx, where) {
  const { sql, kind } = colExpr(st.k, ctx), D = st.dir === "desc" ? "DESC" : "ASC";
  const ord = kind === "text" ? `(COALESCE(btrim(z.v),'') = ''), ${lead("z.v")} ${D} NULLS LAST, z.v ${D}` : `z.v ${D} NULLS LAST`;
  return `SELECT z.list_key, z.row_key FROM (SELECT list_key, row_key, seq, ${sql} AS v FROM ${ctx.T} WHERE ${where} OFFSET 0) z ORDER BY ${ord}, z.seq, z.list_key, z.row_key`;
}
