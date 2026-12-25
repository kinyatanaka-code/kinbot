// ===== 会社を探す（架電画面の「探してかける」と、リスト管理の検索の両方が使う）（2026-12-22 福井さん） =====
// 「リスト管理には存在するのに MOCHICALL 検索で出てこない企業がある。リスト管理からアクセスできる企業と MOCHICALL 検索からアクセスできる企業を完全一致するように」
//
// なぜ出てこなかったか：
//   ・検索は MOCHICALL のリード（mc_call_leads）だけを見ていた。リスト管理の行（mochica_bales_rows）は、だれかの今日の分に入る・
//     引き継ぐなどでリードになるまで、どの検索にも出なかった（取り込んだだけの会社は丸ごと抜けていた）
//   ・打った文字は全角→半角にそろえるのに、しまってある会社名はそのままだったので、全角の英字・空白入りの会社名に当たらなかった
//
// 決め：
//   ・探す先は「かけられるリストにあるリード」と「リスト管理で開ける行」を合わせたもの。同じ会社（会社名と電話が同じ。電話の無い行は会社名だけ）は1つにまとめ、
//     リードがあればリードを出す。同じ名前でも電話が違えば別の会社かもしれないので、両方出す
//   ・まだリードになっていない会社は、開いたときにその場でリードにする（POST /api/mccall/find/open）。探しただけでは何も書かない
//   ・持ち主の決まり・重複の鍵・アプローチ禁止は、今までのリードとまったく同じものを使う（ここで緩めない）。禁止の会社も「ある」ことは見せ、理由を出して止める
//   ・AI・有料のサービスは使わない（DB だけ）
import { dbPool, mcBalesFindRows, mcBalesFindDetail, mcBalesNgOk, loadApproachBans } from "./db.js";
import { loadBanOk, addBanOk, leadBansAll, leadBanPhones, banShow, banSig } from "./mcbanok.js";
import { companyKeyOf } from "./mcmodel_company.js";
import { digitsOnly } from "./mcmodel_text.js";
import { normPhone } from "./mcnorm.js";

const P = () => dbPool();
const low = (s) => String(s || "").trim().toLowerCase();
const fold = (s) => String(s || "").replace(/[\s　]+/g, "");
const like = (s) => `%${s.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
export const FIND_CAP = 2000, FIND_PER = 30;

// 打った文字を、探す形にする。全角・半角のどちらでしまってあっても当たるように、3つの形（打ったまま・半角・全角）で探す
export function findWords(q0) {
  const raw = String(q0 || "").trim().slice(0, 60), q = raw.normalize("NFKC").trim();
  const wide = q.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xFEE0));
  const co = [...new Set([raw, q, wide].map(fold).filter(Boolean))].map(like);
  // 電話らしい打ち方のときだけ電話でも探す。先頭の 0 は落として比べる（CSV では「03-…」の 0 が落ちて入っている行があるため）
  let tel = "";
  if (/^[\d\-‐ー+() .]{4,}$/.test(q)) { tel = digitsOnly(q).replace(/^81(?=\d{9,10}$)/, "").replace(/^0+/, ""); if (tel.length < 3) tel = ""; }
  return { raw, q, co, tel, mail: /[^\s]@|@[^\s]/.test(q) ? q.replace(/[%_\\]/g, (m) => "\\" + m) : "" };
}
// 電話を「先頭の 0 つき」にそろえる（直せない形はそのまま）
export function telOf(v) { const s = String(v == null ? "" : v).trim(); if (!s) return ""; const n = normPhone(s); return n.fixed0 ? n.digits : s; }
const tail9 = (v) => { const d = digitsOnly(telOf(v)); return d.length >= 9 ? d.slice(-9) : ""; };

// リードの当たり（leads）と行の当たり（rows）を合わせて、まだリードの出ていない会社だけを1社1つにまとめる。DB なし（試験しやすいように分けてある）
//   返すのは [{ company, refs:[{l,k}] }]
export function groupRows(leads, rows) {
  const has = new Map();   // 会社名の形 → 電話の下9けたの集まり
  const put = (c, t) => { const s = has.get(c) || new Set(); if (t) s.add(t); has.set(c, s); };
  for (const x of leads) { const c = companyKeyOf(x.company); if (c) put(c, tail9(x.phone)); }
  const led = new Set(has.keys()), by = new Map(), order = [];
  const items = rows.map((r, i) => ({ r, i, c: companyKeyOf(r.company), t: tail9(r.phone) }));
  // 電話のある行を先に見る（電話の無い行は、同じ名前の会社があればそこにまとめる）
  for (const x of [...items.filter((x) => x.t), ...items.filter((x) => !x.t)]) {
    if (x.c && x.t && led.has(x.c) && has.get(x.c).has(x.t)) continue;
    if (x.c && !x.t && led.has(x.c)) continue;
    let key = x.c ? `${x.c}|${x.t}` : `#${x.r.l}|${x.r.k}`;
    if (x.c && !x.t) key = by.get(`first|${x.c}`) || key;
    let g = by.get(key);
    if (!g) { g = { company: x.r.company, i: x.i, refs: [] }; by.set(key, g); order.push(g); if (x.c && !by.has(`first|${x.c}`)) by.set(`first|${x.c}`, key); }
    g.refs.push({ l: x.r.l, k: x.r.k });
  }
  return order.sort((a, b) => a.i - b.i).map(({ company, refs }) => ({ company, refs }));
}

export function registerMcFind(app, d) {
  const { guard, isAdmin, me, BIZ, PRODUCTS, listIdsFor, blindAttempts, todayList, rowToCall, fromBales, leadKeys, ctx, judgeOwner, ensure } = d;
  const seeable = (l) => !l.closed && !l.stock;
  // 同じ言葉の続き（さらに表示）と、何人かが同じ会社を探すときのために30秒だけ覚えておく。リードを作ったら捨てる
  const memo = new Map();

  // 当たりを全部集めて、出す順に並べる：会社名がぴったり同じもの → リード（かけ終わっていない・ホット度の高い順）→ まだリードでない会社（名前の短い順）
  async function collect(W, prod) {
    const mk = `${prod}|${W.raw}`, c0 = memo.get(mk);
    if (c0 && Date.now() - c0.at < 30000) return c0.v;
    const v = (async () => {
      const p = [BIZ, W.co, like(W.q)], w = ["l.biz = $1", "NOT l.closed", "NOT COALESCE(l.stock, false)", "c.dup_of IS NULL"];
      if (prod) { p.push(prod); w.push(`COALESCE(l.product, 'mochica') = $${p.length}`); }
      const flat = (x) => `translate(COALESCE(${x},''), ' \u3000', '')`;
      const ors = [`${flat("c.company")} ILIKE ANY($2::text[])`, `${flat("c.person")} ILIKE ANY($2::text[])`, `${flat("c.gate->>'name'")} ILIKE ANY($2::text[])`, `c.info::text ILIKE $3`];
      const dq = W.tel || digitsOnly(W.q); if (dq.length >= 3) { p.push(`%${dq}%`); ors.push(`regexp_replace(COALESCE(c.phone,''),'[^0-9]','','g') LIKE $${p.length}`); }
      const [lr, br] = await Promise.all([
        P().query(`SELECT c.id, c.company, c.phone FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
          WHERE ${w.join(" AND ")} AND (${ors.join(" OR ")}) ORDER BY c.done, COALESCE(c.hot,0) DESC, c.id LIMIT ${FIND_CAP + 1}`, p).then((r) => r.rows),
        // キャリミキでかけているときは、MOCHICA のリスト管理の行は混ぜない（商材を分ける今までの決まり）
        prod === "careermixer" ? { rows: [], capped: false } : mcBalesFindRows({ co: W.co, tel: W.tel, mail: W.mail, cap: FIND_CAP }) ]);
      const leads = lr.slice(0, FIND_CAP), groups = groupRows(leads, br.rows);
      // 行から、もう MOCHICALL にあるリード（まとめたものは、まとめ先）を引く
      const sks = groups.flatMap((g) => g.refs.map((r) => `${r.l}|${r.k}`));
      const ln = new Map();
      if (sks.length) for (const r of (await P().query(`SELECT c.src_key, k.id, k.company, l.closed, COALESCE(l.stock,false) AS stock, COALESCE(l.product,'mochica') AS product
        FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) JOIN mc_call_lists l ON l.id = k.list_id
        WHERE c.src='bales' AND c.src_key = ANY($1::text[]) AND l.biz = $2`, [sks, BIZ])).rows) { const a = ln.get(r.src_key) || []; a.push(r); ln.set(r.src_key, a); }
      const all = leads.map((x) => ({ id: x.id, company: x.company })), at = new Map(all.map((x) => [x.id, x]));
      for (const g of groups) {
        const hit = g.refs.flatMap((r) => ln.get(`${r.l}|${r.k}`) || []).find((x) => seeable(x) && (!prod || x.product === prod));
        if (hit) { const a = at.get(hit.id);
          if (!a) { const y = { id: hit.id, company: hit.company, alias: g.company }; at.set(hit.id, y); all.push(y); }
          else if (!a.alias && companyKeyOf(hit.company) !== companyKeyOf(g.company)) a.alias = g.company;   // 別の会社の行にまとめられた会社：元の名前も見せる
          continue; }
        all.push({ company: g.company, refs: g.refs });
      }
      const want = companyKeyOf(W.q), ex = (x) => (want && (companyKeyOf(x.company) === want || (x.alias && companyKeyOf(x.alias) === want)) ? 0 : 1);
      const sorted = all.map((x, i) => [ex(x), x.id ? 0 : 1, i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map((x) => x[3]);
      return { all: sorted, capped: lr.length > FIND_CAP || br.capped };
    })();
    memo.set(mk, { at: Date.now(), v }); if (memo.size > 60) memo.delete(memo.keys().next().value);
    v.catch(() => memo.delete(mk));
    return v;
  }

  const LEAD_SQL = (n) => `SELECT c.id, c.list_id, l.name AS list, c.company, c.person, c.phone, c.hot, c.attempts, c.last_at, c.last_outcome, c.done, c.src, c.src_key, c.sf_lead_id, c.assigned_to, c.info,
      (c.locked_by IS NOT NULL AND c.locked_by <> $${n} AND c.locked_at > now() - interval '10 minutes') AS busy
    FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id = ANY($1::int[])`;
  // 見る人（権限・持ち主の見分け）の用意。1回の検索で1度だけ
  async function viewer(req) {
    const u = me(req), admin = isAdmin(req);
    const [c, mine] = await Promise.all([ctx(u), listIdsFor(u, { admin })]);
    let banOn = false;
    try { await loadApproachBans(); await loadBanOk(); banOn = true; } catch (e) { console.warn("[mcfind] アプローチ禁止の名簿が読めないので、検索では禁止を出しません（開くときに確かめて止めます）", e.message); }
    return { u, admin, c, my: new Set(mine), banOn };
  }
  async function leadItems(ids, V) {
    if (!ids.length) return new Map();
    const rows = (await P().query(LEAD_SQL(2), [ids, V.u])).rows;
    await blindAttempts(rows, V.u);
    const wait = new Map((await P().query(`SELECT lead_id, id FROM mc_lead_moves WHERE status='wait' AND kind='ask' AND by_email=$1 AND lead_id = ANY($2)`, [V.u, ids])).rows.map((r) => [r.lead_id, r.id]));
    return new Map(rows.map((r) => {
      const o = judgeOwner(r, V.c);
      // 開ける：管理者はすべて。ほかの人は、ほかの人のリードでなく、自分がかけてよいリストにあるか自分の担当になっているもの
      const open = V.admin || (o.st !== "other" && (V.my.has(r.list_id) || low(r.assigned_to) === V.u));
      const base = { id: r.id, company: r.company, list: r.list, done: r.done, attempts: r.attempts, lastAt: r.last_at, outcome: r.last_outcome || "", busy: r.busy,
        owner: o.st, ownerName: o.name, open, waitId: wait.get(r.id) || null,
        //   管理者には、当たっているアプローチ禁止も見せる（2026-12-08 福井さん「アプ禁なのは別の会社」）
        ...(V.admin && V.banOn ? { bans: leadBansAll(r).map(banShow) } : {}) };
      // 開けない会社は電話・担当者を出さない（移行の前にかけてしまわないため）
      return [r.id, open ? { ...base, person: r.person, phone: r.phone } : base];
    }));
  }
  // リスト管理の行（x＝mcBalesFindDetail の1件）を、リードと同じ形で見る
  function rowLead(x, V) {
    const f = fromBales(x.data || {}), phone = telOf(f.phone), an = fold(x.assign_name);
    //   元のデータの電話らしい項目は全部、禁止の確かめに使う（addLeadUnique と同じ。0 の落ちた番号は補ってから）
    const phones = [...new Set(Object.entries(x.data || {}).filter(([k, v]) => /電話|tel|phone|携帯|mobile/i.test(k) && (typeof v === "string" || typeof v === "number") && String(v).trim()).map(([, v]) => telOf(v)))];
    const owned = !!an && an !== "__none__";
    const email = low(x.assign_email) || (owned ? V.c.fmap.get(an) || "" : an === "__none__" ? "" : low(x.ho_email));
    return { src: "bales", src_key: `${x.list_key}|${x.row_key}`, company: f.company, person: f.person, phone, sf_lead_id: x.lid || null, assigned_to: email || null,
      info: { phones: phones.map((number) => ({ number })) }, ownName: owned && !email ? x.assign_name : "" };
  }
  //   会社の所有者を1つにしたあと（idx.all：server/mcowner.js）は、いつも正本で見る
  const ownerOf = (r, V) => (r.ownName && !(V.c.idx && V.c.idx.all) ? { st: "other", email: "", name: r.ownName } : judgeOwner(r, V.c));
  const SHEET = { company: "", reason: "企業リストのシートでアプローチ禁止になっています", source: "企業リストのシート", by: "会社名" };
  const bansOfRow = (x, r) => [...leadBansAll(r).map(banShow), ...(x.ng === true ? [{ ...SHEET, company: r.company }] : [])];
  // まとめた行のうち、どれを開くか：担当の付いた行 → 電話のある行 → はじめの行
  const pick = (g, det) => { const xs = g.refs.map((r) => det.get(`${r.l}|${r.k}`)).filter(Boolean);
    return xs.find((x) => x.assign_email || (x.assign_name && x.assign_name !== "__none__")) || xs.find((x) => fromBales(x.data || {}).phone) || xs[0] || null; };

  app.get("/api/mccall/find", guard(async (req, res) => {
    await ensure();
    const W = findWords(req.query.q);
    if (W.q.length < 2) return res.json({ ok: true, items: [], total: 0 });
    const prod = PRODUCTS.includes(String(req.query.prod || "")) ? String(req.query.prod) : "";
    const off = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const [{ all, capped }, V] = await Promise.all([collect(W, prod), viewer(req)]);
    const page = all.slice(off, off + FIND_PER);
    const det = await mcBalesFindDetail(page.filter((x) => !x.id).flatMap((x) => x.refs.slice(0, 5)));
    // メール・Web・法人番号が同じで、もう MOCHICALL にある会社は、そのリードを出す（開くと重複で入らず、そのリードになるため）
    const xs = page.map((x) => (x.id ? null : pick({ refs: x.refs.slice(0, 5) }, det)));
    const rl = xs.map((x) => (x ? rowLead(x, V) : null));
    const ks = rl.map((r, i) => (r ? leadKeys({ company: r.company, phone: r.phone, data: xs[i].data }) : []));
    const flatK = ks.flat(), kid = new Map();
    if (flatK.length) for (const r of (await P().query(`SELECT x.kind, x.k, k.id FROM mc_lead_keys x JOIN unnest($1::text[], $2::text[]) AS u(kind, k) ON u.kind = x.kind AND u.k = x.k
      JOIN mc_call_leads c ON c.id = x.lead_id JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) JOIN mc_call_lists l ON l.id = k.list_id
      WHERE l.biz = $3 AND NOT l.closed AND NOT COALESCE(l.stock,false)${prod ? " AND COALESCE(l.product,'mochica') = $4" : ""}`, [flatK.map((x) => x.kind), flatK.map((x) => x.k), BIZ, ...(prod ? [prod] : [])])).rows) kid.set(`${r.kind}\u0000${r.k}`, r.id);
    const same = ks.map((a) => a.map((x) => kid.get(`${x.kind}\u0000${x.k}`)).find(Boolean) || null);
    const known = new Set(all.filter((x) => x.id).map((x) => x.id));
    const li = await leadItems([...new Set([...page.filter((x) => x.id).map((x) => x.id), ...same.filter(Boolean)])], V);
    const tid = page.some((x) => !x.id) ? await todayList().catch(() => null) : null;
    const items = [], used = new Set();
    page.forEach((x, i) => {
      const id = x.id || same[i];
      if (id) { const it = li.get(id); if (!it || used.has(id) || (!x.id && known.has(id))) return; used.add(id); items.push(x.alias && x.alias !== it.company ? { ...it, alias: x.alias } : it); return; }
      const v = xs[i], r = rl[i]; if (!v) return;   // 探したあとに取り込みが入れ替わった行
      const o = ownerOf(r, V), bans = V.banOn ? bansOfRow(v, r) : v.ng === true ? [{ ...SHEET, company: r.company }] : [];
      const open = !bans.length && (V.admin || (o.st !== "other" && ((tid && V.my.has(tid)) || r.assigned_to === V.u)));
      const base = { id: null, ref: { l: v.list_key, k: v.row_key }, company: r.company, list: v.list, done: false, attempts: 0, lastAt: v.data.lastCalledAt || null, outcome: String(v.data.callResult || ""), busy: false,
        owner: o.st, ownerName: o.name, open, waitId: null, bans, ...(v.mcu ? { user: true } : {}) };
      items.push(V.admin || open ? { ...base, person: r.person, phone: r.phone } : base);
    });
    res.json({ ok: true, total: all.length, capped, offset: off, next: off + page.length < all.length ? off + page.length : null, items, admin: V.admin });
  }));

  // ---- まだリードになっていない会社を開く：その場で MOCHICALL のリードにして、リードの番号を返す ----
  //   すでに別の形で入っていれば（重複）そのリードを返す。保管・閉じたリストに置いてあるだけのリードは、かけるリストへ移す（今日の分・引き継ぎと同じ扱い）。
  //   banOk：管理者が「アプ禁ではない」と確かめたとき。今当たっている禁止だけを MOCHICALL の中で外す（mcbanok.js。kincall は今までどおり止まる）
  app.post("/api/mccall/find/open", guard(async (req, res) => {
    await ensure();
    const b = req.body || {}, l = String(b.l || ""), k = String(b.k || "");
    if (!l || !k) return res.status(400).json({ error: "開く会社が分かりません。もう一度探してください" });
    const x = (await mcBalesFindDetail([{ l, k }])).get(`${l}|${k}`);
    if (!x) return res.status(404).json({ error: "この会社の行が見つかりません（リストが取り込み直された可能性があります）。もう一度探してください" });
    const V = await viewer(req);
    if (!V.banOn) return res.status(503).json({ error: "アプローチ禁止の名簿を確認できなかったので、念のため開いていません。少し待ってからもう一度押してください" });
    const r = rowLead(x, V), tid = await todayList().catch(() => null);
    if (!tid) return res.status(400).json({ error: "かけるリストが閉じているので、新しい会社を開けません。管理者に伝えてください" });
    const bans = bansOfRow(x, r);
    if (bans.length) {
      if (!b.banOk) return res.status(409).json({ error: `アプローチ禁止の会社です（${bans.map((h) => `${h.reason || "理由なし"}・${h.source}`).join("／")}）。かけてよいと確かめられたら、管理者がリスト管理の検索から外せます`, bans });
      if (!V.admin) return res.status(403).json({ error: "アプローチ禁止から外せるのは管理者だけです" });
      const raw = leadBansAll(r);
      if (raw.length && !(await addBanOk({ company: r.company, phones: leadBanPhones(r), bans: raw, by: V.u, note: "リスト管理の検索で管理者が確認（リードになる前の会社）" })))
        return res.status(500).json({ error: "例外を残せませんでした（会社名が短すぎる可能性があります）。何も変えていません" });
      if (x.ng === true) await mcBalesNgOk(l, k, V.u);
      console.log(`[mcfind] アプローチ禁止から外した：${r.company}（${l}|${k}）by ${V.u}`, raw.map(banSig), x.ng === true ? "シートも" : "");
    }
    const cur = async () => ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE src='bales' AND src_key=$1 ORDER BY (dup_of IS NULL) DESC, id LIMIT 1`, [r.src_key])).rows[0] || {}).id || null;
    let id = await cur(), made = false;
    if (!id) {
      const a = await rowToCall({ tid, lead: r, hot: x.hot, data: x.data });
      if (a.added) { id = a.id; made = true; }
      else if (a.banned) return res.status(409).json({ error: a.junk ? "練習・動作確認用の会社名なので、かけるリストには入れられません" : "アプローチ禁止に当たっているので、かけるリストに入れられません" });
      else if (a.dup && a.dup.lead_id) id = ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE id=$1`, [a.dup.lead_id])).rows[0] || {}).id || null;
      else id = await cur();   // 同じときにほかの人が開いた
      if (!id) return res.status(409).json({ error: "この会社をかけるリストに入れられませんでした。もう一度探してください" });
    }
    const L = (await P().query(`SELECT c.list_id, l.closed, COALESCE(l.stock,false) AS stock, COALESCE(l.product,'mochica') AS product FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id=$1`, [id])).rows[0];
    if (L && !seeable(L)) {
      if (L.product === "careermixer") return res.status(409).json({ error: "この会社はキャリミキの閉じたリストにあります。管理者がリストを開くとかけられます" });
      await P().query(`UPDATE mc_call_leads SET list_id=$2, talk_label=NULL, assigned_to=COALESCE(assigned_to, $3) WHERE id=$1`, [id, tid, r.assigned_to]);
    }
    memo.clear();
    const it = (await leadItems([id], V)).get(id);
    if (!it) return res.status(404).json({ error: "このリードは見つかりません（リストから外された可能性があります）" });
    if (made) console.log(`[mcfind] 探した会社をリードにした：${r.company}（${r.src_key} → ${id}）by ${V.u}`);
    res.json({ ok: true, id, made, item: it });
  }));
}
