// かけるリストの「必須の条件」（証拠がそろった会社だけ配る）（2026-12-11 福井さん）
//
// 福井さん「かけるリストをリストの均等化と接続率・アポ率の最大化を、新卒媒体掲載・従業員数100名以上・直近1か月でコールで断られた企業を除くを
//   エビデンス込みで必須項目として配ってください」。
//
// なぜ作ったか：
//   今までの条件は「分からない会社は外さない」決まりだったので、新卒媒体に載っているか・従業員が100名以上かが分からない会社も配っていた。
//   福井さんが「証拠が無い会社は外す」を選んだので、ここでは「証拠（どこで確かめたか）がある会社だけ通す」。
//   ・新卒媒体の掲載：新卒媒体の一覧と突き合わせて載っていた（mc_call_leads.newgrad の st＝有。媒体名と URL が証拠）か、
//     マイナビの調べで掲載あり（mc_mynavi の status＝listed。マイナビのページの URL が証拠）。
//     MOCHICALL のリードになっていない会社も、行の社名・電話・Web・都道府県で媒体の一覧とその場で突き合わせる（下の enrich。同日の2つ目の直し）
//   ・従業員数100名以上：リスト管理の行の従業員数（BALES・CSV・SF）→ 夜の調べ（mc_size。出どころと URL が証拠）→ 企業調査、の順で
//     はじめに数が読めたもので見る（今日の分の「従業員99名以下を外す」と同じ順）。「100〜299人」のような幅は下の数で見る
//   ・直近30日のお断り：MOCHICALL の架電記録（担当者のお断り・受付での断り）と、BALES の最終架電結果「お断り」＋最終架電日。
//     お断りの今の条件（期間なしのお断り・180日・90日）は福井さんが「今のまま」を選んだのでそのまま。ここは「検討時期の例外などで
//     すり抜けても、30日以内に断られた会社は必ず外す」ための、もう1つの止め
//
// 使うところ：今日の分の補充と手持ち（db.js mcTodayHold）・選んで配る（mcflow.js preview）・かけるリストの段（mcflow.js flowRun）・
//   条件に合わない持ちを抜く（db.js mcBalesSeize の must）・証拠の一覧（GET /api/mccall/must）。
// どれを見るかは「条件を直す」のかけるリストの条件（mc_flow_cfg の call.evGrad・evEmp・rej30）で選ぶ。既定は全部オン。
//   全部止めて前の作りに戻すときは環境変数 MC_MUST_OFF=1。
// このファイルは db.js を読み込まない（db.js からも借りるので、読み込み合いにしないため）。DB のつなぎは呼ぶ側が渡す。
// AI・有料の API は使わない（もう入っている調べの結果を読むだけ）。

import { leadOfKeys } from "./mcrowlink.js";
import { OUT_DAYS } from "./mccallable.js";   // 断りの90日（流れの「最近かけた」が見る。2026-12-22）
import { empParse, empNorm } from "./mcmodel_band.js";   // 従業員数の読み方（切り口・充足率と同じ。2026-12-14）   // リード⇄行の結び方（server/mcrowlink.js。mcrowlink.js は何も読み込まないので輪にならない）

export const MUST_EMP = 100;        // 従業員数の下限
export const MUST_REJ_DAYS = 30;    // 断られてからこの日数のあいだは外す
// 条件の印（かけるリストの条件 CALL_RULES の k と同じ）と、外した理由の名前（画面・報告に出す）
export const MUST_WHY = {
  rej30: `直近${MUST_REJ_DAYS}日にコールで断られた`,
  evGrad: "新卒媒体の掲載の証拠が無い",
  evEmp: `従業員${MUST_EMP}名以上の証拠が無い`,
};
export const MUST_KEYS = Object.keys(MUST_WHY);

// 従業員数の文字から「少なくとも何人か」を読む。lo＝下の数（「100〜299人」なら100）、hi＝「〜99人」「100人未満」のように上だけ分かる数。
//   読めなければ null（分からない）。
//   2026-12-14 福井さん（重永さんの困ったボタン「従業員不足」8件）：前は文の頭の数をそのまま人数にしていたので、
//   「2020年設立・従業員50名」を 2020名、数がつながった「5020244」を 502万名と読み、99名以下の会社を「100名以上の証拠あり」で配っていた。
//   読み方は切り口・充足率と同じ mcmodel_band.js の empParse 1か所にそろえる（片方だけ直して食い違うのを防ぐ）。
//   単位の無い4桁の年に見える数（1900〜2100）は、人数か年か分からないので読めないことにする（夜の調べに回る）
export function empRead(v) {
  const t = empNorm(v);
  if (!t || /不明|^-+$/.test(t)) return null;
  const p = empParse(t);
  if (p.n != null) return /^(19|20)\d{2}$/.test(t) && p.n >= 1900 && p.n <= 2100 ? null : { lo: p.n };
  if (p.up != null) return { hi: p.up };
  return null;
}

const SRC_NAME = { bales: "BALES の従業員数", csv: "取り込んだ CSV の従業員数", sf: "SF の従業員数" };

// 1行ぶんの判定（DB を使わない。試験で決まりだけを確かめられるように）。
//   r＝下の mustCheck の SQL の1行。on＝{ rej30, evGrad, evEmp } のどれを見るか。now＝いまの時刻（ミリ秒）
//   戻り値：{ ok, flags: 外れた条件の印, why: はじめの理由の名前, ev: 証拠, keep: 抜かない会社か（今日かけた・人が決めた掛け直し） }
export function mustJudge(r = {}, on = { rej30: true, evGrad: true, evEmp: true }, now = Date.now()) {
  const ev = { grad: null, emp: null, rej: null }, flags = [];
  // 直近30日のお断り
  const since = now - MUST_REJ_DAYS * 86400e3;
  const ja = r.rej_at ? new Date(r.rej_at).getTime() : NaN;
  if (Number.isFinite(ja) && ja >= since) ev.rej = { at: new Date(ja).toISOString(), how: r.rej_kind === "blocked" ? "受付での断り（MOCHICALL）" : "担当者のお断り（MOCHICALL）", by: r.rej_by || "" };
  const bl = Date.parse(r.lc || "");
  if (!ev.rej && /お断り/.test(String(r.cr || "")) && Number.isFinite(bl) && bl >= since) ev.rej = { at: new Date(bl).toISOString(), how: `${String(r.cr).slice(0, 30)}（BALES）`, by: "" };
  if (on.rej30 && ev.rej) flags.push("rej30");
  // 新卒媒体の掲載
  const ng = r.ng && typeof r.ng === "object" ? r.ng : null;
  const mediaOf = (a) => { const m = (Array.isArray(a) ? a : []).filter((x) => x && (x.name || x.id)).slice(0, 5)
    .map((x) => ({ name: String(x.name || x.id).slice(0, 40), url: /^https?:\/\//.test(String(x.url || "")) ? String(x.url).slice(0, 400) : "" }));
    return m.length ? m : [{ name: "新卒媒体", url: "" }]; };
  const basis = (b) => (b ? `（${String(b).slice(0, 30)}）` : "");
  if (ng && ng.st === "有") {
    ev.grad = { how: `新卒媒体の掲載企業の一覧${basis(ng.basis)}`, media: mediaOf(ng.media) };
  } else if (r.ngx && r.ngx.st === "有") {
    //   MOCHICALL のリードになっていない会社を、行の社名・電話・Web・都道府県でその場で突き合わせた結果（mcmedia.js mediaMatchRows。2026-12-11）
    ev.grad = { how: `新卒媒体の掲載企業の一覧${basis(r.ngx.basis || "社名が一致")}`, media: mediaOf(r.ngx.media) };
  } else if (r.mn_st === "listed") {
    ev.grad = { how: "マイナビの調べ", media: [{ name: "マイナビ", url: /^https?:\/\//.test(String(r.mn_url || "")) ? String(r.mn_url).slice(0, 400) : "" }] };
  }
  if (on.evGrad && !ev.grad) flags.push("evGrad");
  // 従業員数（はじめに数が読めたもので見る）
  const cand = [
    { v: r.emp_b, src: SRC_NAME[r.lsrc] || SRC_NAME.bales, url: "" },
    { v: r.emp_s != null ? String(r.emp_s) : r.emp_st, src: r.emp_src ? `夜の調べ（${String(r.emp_src).slice(0, 40)}）` : "夜の調べ", url: r.emp_url || "" },
    { v: r.emp_r, src: r.emp_rby ? `企業調査（${String(r.emp_rby).slice(0, 40)}）` : "企業調査", url: r.emp_rurl || "" },
  ];
  //   2026-12-14：前は「はじめに読めた1つ」だけで決めていたので、行の値が古く大きいと、SF や夜の調べが 45名と言っていても通していた。
  //   いまは読めた出どころを全部見て、どれか1つでも 99名以下（「～99人」「100人未満」も）なら外す（証拠はその小さい方を出す）。
  //   100名以上と言えるのは、少なくとも1つが 100以上と読め、ほかに小さいと言うものが無いときだけ
  const emp1 = (c, e) => ({ text: String(c.v).slice(0, 40), n: e.lo != null ? e.lo : null, src: c.src, url: /^https?:\/\//.test(String(c.url)) ? String(c.url).slice(0, 400) : "", ok: e.lo != null && e.lo >= MUST_EMP });
  let big = null, small = null;
  for (const c of cand) {
    const e = empRead(c.v); if (!e) continue;
    if (e.lo != null ? e.lo < MUST_EMP : e.hi <= MUST_EMP) { if (!small) small = emp1(c, e); }
    else if (e.lo != null && !big) big = emp1(c, e);
  }
  ev.emp = small || big;
  if (on.evEmp && !(ev.emp && ev.emp.ok)) flags.push("evEmp");
  //   rejAt・posAt＝最後に断られた・前向きに話せた日時（90日分。流れの「断られてから90日」が使う。30日の判定は上の since で見る）
  const tm = (v) => { const n = v ? new Date(v).getTime() : NaN; return Number.isFinite(n) ? n : 0; };
  return { rejAt: Number.isFinite(ja) ? ja : 0, posAt: tm(r.pos_at), ok: !flags.length, flags, why: flags.length ? MUST_WHY[flags[0]] : "", ev, keep: !!(r.today || r.promise), today: !!r.today, cn: String(r.cn || "").slice(0, 80) };
}

// どの条件を見るか（「条件を直す」の設定から。読めなければ全部オン＝決まりを守る側に倒す）。1分覚える
let _on = null;
export async function mustOn(pool, { force = false } = {}) {
  if (process.env.MC_MUST_OFF === "1") return null;
  if (!force && _on && Date.now() - _on.at < 60e3) return _on.v;
  let v = { rej30: true, evGrad: true, evEmp: true };
  try {
    const r = (await pool.query(`SELECT cfg->'call' AS c FROM mc_flow_cfg WHERE id = 1`)).rows[0];
    const c = r && r.c && typeof r.c === "object" ? r.c : {};
    v = Object.fromEntries(MUST_KEYS.map((k) => [k, k in c ? !!c[k] : true]));
  } catch { /* 表がまだ無い（流れを一度も開いていない）ときは既定のまま */ }
  if (!MUST_KEYS.some((k) => v[k])) v = null;   // 全部オフ＝見ない
  _on = { at: Date.now(), v };
  return v;
}
export const mustOnReset = () => { _on = null; };

// 表があるか（夜の調べ・マイナビ・架電記録の表は、ほかの処理が作る。まだ無い環境でも判定は動くように）
const _has = new Map();
async function hasTable(pool, t) {
  if (_has.has(t)) return _has.get(t);
  const ok = !!(await pool.query(`SELECT to_regclass($1) AS r`, [t]).catch(() => ({ rows: [{}] }))).rows[0].r;
  if (ok) _has.set(t, true);   // 無いときは覚えない（あとで作られることがある）
  return ok;
}

// 証拠を広げる（2026-12-11 福井さん「新卒媒体の照合を、MOCHICALL に入っていない会社にも広げてから配って」）。
//   前は新卒媒体の証拠が MOCHICALL のリード（mc_call_leads.newgrad）にしか無く、まだ MOCHICALL に入っていない会社は全部「証拠なし」だった
//   （12/11 の本番でかけるリストが 44,574 → 918社に減った理由の1位）。読むだけで、表には書かない・媒体も読みに行かない。
//   ① 会社の鍵が無い行（MOCHICALL のリードが無い）は、行の中身から会社の鍵と都道府県を作り（mcseg.js segOf。流れと同じ作り方）、
//      夜の調べ（mc_size の従業員数）とマイナビの調べ（mc_mynavi）を引き直す
//   ② 新卒媒体の証拠がまだ無い行は、媒体の一覧（mc_media_corpus）と社名・電話・Web・都道府県でその場で突き合わせる（mcmedia.js mediaMatchRows。
//      MOCHICALL のリードと同じ決まり judgeLead：同名の別会社かもしれないときは証拠にしない）
//   mcseg.js・mcmedia.js は db.js を読み込む側なので、ここでは使うときに読み込む（db.js がこのファイルを読み込むため、はじめから読むと輪になる）
let _segMod = null, _mediaMod = null;
async function enrich(pool, rows, { hasSize, hasMn, hasCorpus }) {
  if (!rows.length) return;
  const lack = rows.filter((r) => !r.ck2 || !r.cpref);
  if (lack.length) {
    if (!_segMod) _segMod = import("./mcseg.js").catch((e) => { _segMod = null; throw e; });
    const { segOf } = await _segMod;
    let n = 0;
    for (const r of lack) {
      if (++n % 500 === 0) await new Promise((ok) => setImmediate(ok));   // 4000件を続けて作るとサーバーを止めるので、500件ごとにほかの頼みへ手放す
      const d = r.d || {};
      const s = segOf({ src: r.lsrc === "sf" ? "sf" : r.lsrc === "csv" ? "csv" : "bales", data: d, company: r.cn, phone: d.companyTel1 || d["電話"] || d["電話番号"] || "" });
      if (!r.ck2 && s.ckey) r.ckx = s.ckey;
      if (!r.cpref) r.cpref = s.pref || "";
    }
  }
  const ks = [...new Set(rows.map((r) => r.ckx).filter(Boolean))];
  if (ks.length && hasSize) {
    const m = new Map((await pool.query(`SELECT ckey, emp, emp_text, emp_src, emp_url FROM mc_size WHERE ckey = ANY($1::text[])`, [ks])).rows.map((x) => [x.ckey, x]));
    for (const r of rows) { const x = r.ckx && m.get(r.ckx); if (x && r.emp_s == null && !r.emp_st) Object.assign(r, { emp_s: x.emp, emp_st: x.emp_text, emp_src: x.emp_src, emp_url: x.emp_url }); }
  }
  if (ks.length && hasMn) {
    const m = new Map((await pool.query(`SELECT ckey, data->>'status' AS st, data->>'url' AS url FROM mc_mynavi WHERE ckey = ANY($1::text[])`, [ks])).rows.map((x) => [x.ckey, x]));
    for (const r of rows) { const x = r.ckx && m.get(r.ckx); if (x && !r.mn_st) Object.assign(r, { mn_st: x.st, mn_url: x.url }); }
  }
  if (hasCorpus) {
    const need = rows.filter((r) => !(r.ng && r.ng.st === "有") && r.mn_st !== "listed" && r.cn);
    if (need.length) {
      if (!_mediaMod) _mediaMod = import("./mcmedia.js").catch((e) => { _mediaMod = null; throw e; });
      const { mediaMatchRows } = await _mediaMod;
      const res = await mediaMatchRows(need.map((r) => { const d = r.d || {}; return { company: r.cn, phone: r.cphone || d.companyTel1 || d["電話"] || "", data: d, pref: r.cpref || "" }; }), pool);
      need.forEach((r, i) => { const v = res[i]; if (v && v.st === "有") r.ngx = v; });
    }
  }
}

// 同じ会社を短い間に何度も読まない（今日の分は人ごとに作るので、同じ候補を人数ぶん読むことになる）。2分覚える
const MEMO_MS = 120e3, _memo = new Map();
// pairs＝[{ l: list_key, k: row_key, ck: 会社の鍵（分かれば）}]。戻り値：Map(`${l}|${k}` → mustJudge の結果)。
//   読めなかったときは null（呼ぶ側で「配らない・抜かない」に倒す）。on を省くと設定から読む（全部オフなら空の Map＝何も外さない）
export async function mustCheck(pool, pairs, { on = undefined, now = Date.now(), humanWhy = "" } = {}) {
  const out = new Map();
  if (process.env.MC_MUST_OFF === "1") return out;
  const use = on === undefined ? await mustOn(pool) : on;
  if (!use || !pairs || !pairs.length) return out;
  const tag = MUST_KEYS.map((k) => (use[k] ? 1 : 0)).join("");
  const need = [];
  for (const p of pairs) {
    const id = `${p.l}|${p.k}`, m = _memo.get(id);
    if (m && now - m.at < MEMO_MS && m.tag === tag) out.set(id, m.v); else need.push(p);
  }
  if (_memo.size > 200000) _memo.clear();
  if (!need.length) return out;
  try {
    const [hasSize, hasMn, hasLog] = [await hasTable(pool, "mc_size"), await hasTable(pool, "mc_mynavi"), await hasTable(pool, "mc_call_logs")];
    const CK = `COALESCE(NULLIF(c.seg->>'ckey',''), NULLIF(u.ck,''))`;
    const sql = `SELECT u.a AS l, u.b AS k, l.src AS lsrc,
        COALESCE(NULLIF(r.data->>'numberOfEmployees',''), NULLIF(r.data->>'従業員数',''), NULLIF(r.data->>'NumberOfEmployees','')) AS emp_b,
        c.research->>'employees' AS emp_r, c.research->>'empBy' AS emp_rby, c.research->>'empUrl' AS emp_rurl, c.newgrad AS ng,
        ${hasSize ? "s.emp AS emp_s, s.emp_text AS emp_st, s.emp_src, s.emp_url" : "NULL::int AS emp_s, NULL AS emp_st, NULL AS emp_src, NULL AS emp_url"},
        ${hasMn ? "y.data->>'status' AS mn_st, y.data->>'url' AS mn_url" : "NULL AS mn_st, NULL AS mn_url"},
        ${hasLog ? "j.created_at AS rej_at, j.outcome AS rej_kind, j.caller AS rej_by, j.pos_at" : "CASE WHEN $4::int > 0 THEN NULL::timestamptz END AS rej_at, NULL AS rej_kind, NULL AS rej_by, NULL::timestamptz AS pos_at"},
        r.data->>'callResult' AS cr, r.data->>'lastCalledAt' AS lc, COALESCE(NULLIF(r.data->>'companyName',''), r.data->>'会社名') AS cn,
        r.data AS d, ${CK} AS ck2, c.seg->>'pref' AS cpref, c.phone AS cphone,
        (left(COALESCE(r.data->>'lastCalledAt',''), 10) = to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD')
          OR c.last_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo') AS today,
        (c.id IS NOT NULL AND NOT COALESCE(c.done, false) AND c.next_at IS NOT NULL AND $5 <> '' AND c.next_why = $5) AS promise
      FROM unnest($1::text[], $2::text[], $3::text[]) AS u(a, b, ck)
      JOIN mochica_bales_lists l ON l.list_key = u.a
      JOIN mochica_bales_rows r ON r.list_key = u.a AND r.row_key = u.b AND r.run_at = l.run_at
      LEFT JOIN LATERAL (SELECT c0.id, c0.dup_of FROM mc_call_leads c0 WHERE ${leadOfKeys("c0", "u.a", "u.b")}
        ORDER BY (c0.dup_of IS NULL) DESC, c0.id DESC LIMIT 1) c0 ON true
      LEFT JOIN mc_call_leads c ON c.id = COALESCE(c0.dup_of, c0.id)
      ${hasSize ? `LEFT JOIN mc_size s ON s.ckey = ${CK}` : ""}
      ${hasMn ? `LEFT JOIN mc_mynavi y ON y.ckey = ${CK}` : ""}
      ${hasLog ? `LEFT JOIN LATERAL (SELECT max(g.created_at) FILTER (WHERE g.outcome IN ('reject', 'blocked')) AS created_at,
          (array_agg(g.outcome ORDER BY g.created_at DESC) FILTER (WHERE g.outcome IN ('reject', 'blocked')))[1] AS outcome,
          (array_agg(g.caller ORDER BY g.created_at DESC) FILTER (WHERE g.outcome IN ('reject', 'blocked')))[1] AS caller,
          max(g.created_at) FILTER (WHERE g.outcome IN ('apo', 'doc_send', 'follow', 'callback_req')) AS pos_at
        FROM mc_call_logs g WHERE g.lead_id IN (c0.id, c.id) AND NOT g.undone AND g.created_at >= now() - ($4::int * interval '1 day')) j ON true` : ""}`;
    const hasCorpus = await hasTable(pool, "mc_media_corpus");
    for (let i = 0; i < need.length; i += 4000) {
      const ch = need.slice(i, i + 4000);
      const rows = (await pool.query(sql, [ch.map((p) => String(p.l)), ch.map((p) => String(p.k)), ch.map((p) => String(p.ck || "")), OUT_DAYS, String(humanWhy || "")])).rows;
      const byId = new Map(ch.map((p) => [`${p.l}|${p.k}`, p]));
      for (const r of rows) { const p = byId.get(`${r.l}|${r.k}`); if (!r.cpref && p && p.pref) r.cpref = p.pref; }
      await enrich(pool, rows, { hasSize, hasMn, hasCorpus });
      for (const r of rows) {
        const id = `${r.l}|${r.k}`, v = mustJudge(r, use, now);
        out.set(id, v); _memo.set(id, { at: now, tag, v });
      }
    }
  } catch (e) {
    console.warn("[mcmust] 必須の条件（新卒媒体・従業員数・30日のお断り）を確かめられませんでした", e.message);
    return null;
  }
  return out;
}
export const mustMemoClear = () => _memo.clear();

// 証拠を1行の文にする（CSV・画面の一覧に出す）
export function evText(ev = {}) {
  const g = ev.grad ? ev.grad.media.map((m) => `${m.name}${m.url ? ` ${m.url}` : ""}`).join(" ／ ") : "証拠なし";
  const e = ev.emp ? `${ev.emp.text}（${ev.emp.src}${ev.emp.url ? ` ${ev.emp.url}` : ""}）` : "証拠なし";
  const r = ev.rej ? `${ev.rej.at.slice(0, 10)} ${ev.rej.how}` : `直近${MUST_REJ_DAYS}日の断りなし`;
  return { grad: g, emp: e, rej: r };
}
