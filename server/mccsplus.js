// CS管理の第2段階：年間施策・営業からの引き継ぎ・営業に入力を頼む（2027-01-01 福井さん「CS管理を全て実装し切って」→ 選んだのはこの3つ）
//   年間施策：kinXs の年間施策は DOC の施策（掲載日・アクセス数が元）をコードに決め打ちしているので、そのままは持ってこない。
//     MOCHICA は、施策を管理者が画面から決める形にした（はじめの3つは仮）。どの月にどの会社が対象かは、顧客リストの有料開始月・更新月から出す。
//     会社ごとの実施状況（未対応→対応中→完了／対象外）だけを SHOBO に持つ。施策は消さずに「止める」（前の記録を読めなくしないため）。
//   営業からの引き継ぎ：kinXs に同じ画面は無い（DOC の CS連携は AI で議事録を読むもので、MOCHICA は対象外）。
//     SF のオンボーディングにある引き継ぎの項目を、新規受注の会社ごとに並べ、CS が「受け取った」の印を付ける。
//     SF は納品管理の読み込み（3分の控え）をそのまま使う＝SF を読む回数は増やさない。SF には書かない。
//   営業に入力を頼む：押した人が宛先と文を確かめてから、Google Chat で1通だけ送る。自動では送らない。
//     同じ会社に7日以内は重ねて送らない（「もう一度頼む」を選んだときだけ）。送り先が1人に決まらないときは送らず、文をコピーできる形で返す。
//   AI・お金のかかる API・決まった間隔で回る処理は使わない。
import { foldPersonName } from "./mcname.js";

export const PLAN_STATUSES = ["未対応", "対応中", "完了", "対象外"];
export const PLAN_CH = ["電話", "メール", "打ち合わせ", "手紙", "そのほか"];
// はじめの施策（仮）。MOCHICA の CS が実際にやっている施策は、管理者が画面から足す・直す・止める
export const MEASURES_DEFAULT = [
  { key: "start1", name: "活用状況の確認", ch: "電話", when: { type: "start", months: 1 }, active: true },
  { key: "start3", name: "活用の振り返り", ch: "打ち合わせ", when: { type: "start", months: 3 }, active: true },
  { key: "renew2", name: "更新前の振り返り", ch: "打ち合わせ", when: { type: "renew", months: 2 }, active: true },
];
// 引き継ぎの項目（SF のオンボーディング）。上の3つが「営業が入れるもの」。期待することは見せるだけ（空でも頼まない）
export const HAND_ITEMS = [["memo", "CS への引き継ぎ"], ["msg", "申し送り事項"], ["hearing", "顧客へのヒアリング内容"]];
// 会社の SF の項目（CS管理のホーム「情報不足の会社」と同じ決まり）
export const SF_ITEMS = [["renew", "次の更新（リピート用の商談）"], ["industry", "業種"], ["emp", "従業員数"], ["phone", "電話"]];
const ASK_DAYS = 7, ASK_PER_DAY = 40;

const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_plan (aid TEXT NOT NULL, mkey TEXT NOT NULL, ym TEXT NOT NULL, status TEXT NOT NULL DEFAULT '未対応', memo TEXT NOT NULL DEFAULT '',
    updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (aid, mkey, ym))`,
  `CREATE INDEX IF NOT EXISTS mc_cs_plan_ym ON mc_cs_plan (ym)`,
  `CREATE TABLE IF NOT EXISTS mc_cs_hand (opp_id TEXT PRIMARY KEY, aid TEXT, got BOOLEAN NOT NULL DEFAULT false, note TEXT NOT NULL DEFAULT '', got_by TEXT, got_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS mc_cs_asks (id BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL, aid TEXT, items JSONB, to_name TEXT, to_email TEXT, by_user TEXT, by_email TEXT,
    ok BOOLEAN NOT NULL DEFAULT false, reason TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS mc_cs_asks_ref ON mc_cs_asks (kind, ref, at DESC)`,
];

const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const para = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, n);
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
export const ymAdd = (ym, n) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
// 期は3月はじまり（更新管理・納品管理と同じ）
export const fyOf = (ym) => (+ym.slice(5, 7) >= 3 ? +ym.slice(0, 4) : +ym.slice(0, 4) - 1);
export const fyMonths = (fy) => Array.from({ length: 12 }, (_, i) => ymAdd(`${fy}-03`, i));
const ymText = (ym) => `${+ym.slice(0, 4)}年${+ym.slice(5, 7)}月`;
const nowYm = (now = Date.now()) => new Date(now + 9 * 3600e3).toISOString().slice(0, 7);

export function whenText(m) {
  const w = m.when || {};
  if (w.type === "month") return `毎年 ${w.list.join("・")}月（契約中の全社）`;
  if (w.type === "start") return w.months ? `有料開始の${w.months}か月後` : "有料開始の月";
  return w.months ? `更新月の${w.months}か月前` : "更新月";
}
// 画面から届いた施策の一覧を整える。直せない形のものは落とす（呼ぶ側が、落ちた数を見て断る）。
//   鍵（key）は記録（会社×施策×月）とつながっているので、いちど付けたら変えない。無いもの・重なったものにだけ新しく付ける
export function cleanMeasures(list, mkKey = () => "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(list) ? list.slice(0, 30) : []) {
    const name = line(x && x.name, 40); if (!name) continue;
    const w = (x && x.when) || {};
    let when = null;
    if (w.type === "month") {
      const l = [...new Set((Array.isArray(w.list) ? w.list : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 12))].sort((a, b) => a - b);
      if (l.length) when = { type: "month", list: l };
    } else if (w.type === "start" || w.type === "renew") {
      const n = Number(w.months);
      if (Number.isInteger(n) && n >= 0 && n <= (w.type === "start" ? 36 : 12)) when = { type: w.type, months: n };
    }
    if (!when) continue;
    let key = String((x && x.key) || "");
    if (!/^[a-z0-9_]{1,24}$/.test(key) || seen.has(key)) { do key = mkKey(); while (seen.has(key)); }
    seen.add(key);
    out.push({ key, name, ch: PLAN_CH.includes(x.ch) ? x.ch : "そのほか", when, active: x.active !== false });
  }
  return out;
}
// その月に、その施策の対象になる会社。rows は契約中の会社（CS管理の行）
export function planTargets(m, rows, ym) {
  const w = m.when;
  if (w.type === "month") return w.list.includes(+ym.slice(5, 7)) ? rows : [];
  if (w.type === "start") { const base = ymAdd(ym, -w.months); return rows.filter((r) => String(r.start || "").slice(0, 7) === base); }
  const base = ymAdd(ym, w.months); return rows.filter((r) => String(r.end || "").slice(0, 7) === base);
}
// 年間施策の画面の中身を組み立てる：上の12か月の帯（その月の対象と完了の数）と、見ている月の施策ごとの会社の表。
//   数え方は帯も表も同じ（対象外は数えない）。有料開始月・更新月は先に月ごとに束ねておく（施策×12か月のたびに全社をなめない）
export function planBuild(rows, active, acts, ym, months) {
  const byStart = new Map(), byEnd = new Map();
  const put = (mp, k, r) => { if (!k) return; const l = mp.get(k); if (l) l.push(r); else mp.set(k, [r]); };
  for (const r of rows) { put(byStart, String(r.start || "").slice(0, 7), r); put(byEnd, String(r.end || "").slice(0, 7), r); }
  const targets = (m, mk) => (m.when.type === "month" ? (m.when.list.includes(+mk.slice(5, 7)) ? rows : []) : m.when.type === "start" ? byStart.get(ymAdd(mk, -m.when.months)) || [] : byEnd.get(ymAdd(mk, m.when.months)) || []);
  const actOf = new Map(); for (const a of acts) actOf.set(`${a.ym}|${a.mkey}|${a.aid}`, a);
  const strip = months.map((mk) => {
    let total = 0, done = 0;
    for (const m of active) { const pre = `${mk}|${m.key}|`; for (const r of targets(m, mk)) { const a = actOf.get(pre + r.aid); const st = a ? a.status : "未対応"; if (st === "対象外") continue; total++; if (st === "完了") done++; } }
    return { ym: mk, total, done };
  });
  const out = active.map((m) => {
    const pre = `${ym}|${m.key}|`;
    const list = targets(m, ym).map((r) => { const a = actOf.get(pre + r.aid);
      return { aid: r.aid, name: r.name, owner: r.owner, start: r.start, end: r.end, status: a ? a.status : "未対応", memo: a ? a.memo : "", by: a ? a.updated_by || "" : "", at: a ? a.updated_at : null }; });
    let total = 0, done = 0; for (const x of list) { if (x.status === "対象外") continue; total++; if (x.status === "完了") done++; }
    return { key: m.key, name: m.name, ch: m.ch, when: m.when, whenText: whenText(m), rows: list, total, done };
  });
  return { months: strip, measures: out };
}
// 名前から名簿の1人を決める。同じ名前が2人いる・見つからないときは決めない（頼む相手を取り違えないため）
export function pickMember(name, members) {
  const k = foldPersonName(name); if (!k) return { why: "noname" };
  const hit = (members || []).filter((m) => m && m.email && m.active !== false && foldPersonName(m.name) === k);
  if (hit.length === 1) return { email: String(hit[0].email).toLowerCase(), name: hit[0].name || name };
  return { why: hit.length ? "same" : "none" };
}
export function askText({ to, by, company, items, url }) {
  return [`【SHOBO CS管理】SF の入力のお願い`, `${to}さん、${by}です。`, `${company} の次の項目が SF で空になっています。分かる範囲で入力をお願いします。`,
    ...items.map((l) => `・${l}`), url ? `SF：${url}` : "", `（CS管理の画面から送っています）`].filter(Boolean).join("\n");
}

export function registerMcCsPlus(app, deps) {
  const { P, guard, who, acctOf, hist, isAdmin, csRows, members, deliverLoad } = deps;
  // Google Chat は使うときに読む（この部品だけの試験が、Chat の設定をそろえなくても動くように）
  const notify = deps.notifyPerson || (async (...a) => (await import("./mcchat.js")).notifyPerson(...a));
  const now = deps.now || (() => Date.now());
  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  const g = (fn) => guard(async (req, res) => { await ready(); await fn(req, res); });
  const bad = (res, code, error, more) => res.status(code).json({ error, ...(more || {}) });

  // ---------- 年間施策 ----------
  async function measures() {
    const r = (await P().query(`SELECT val FROM mc_cs_conf WHERE key='measures'`)).rows[0];
    const list = r && Array.isArray(r.val) ? cleanMeasures(r.val) : [];
    return list.length ? { list, tentative: false } : { list: MEASURES_DEFAULT, tentative: true };
  }
  app.get("/api/mochica/cs/plan", g(async (req, res) => {
    const ym = YM.test(String(req.query.ym || "")) ? String(req.query.ym) : nowYm(now());
    const months = fyMonths(fyOf(ym));
    const [cr, ms, acts] = await Promise.all([csRows(req), measures(),
      P().query(`SELECT aid, mkey, ym, status, memo, updated_by, updated_at FROM mc_cs_plan WHERE ym >= $1 AND ym <= $2`, [months[0], months[11]]).then((r) => r.rows)]);
    const rows = cr.rows.filter((r) => r.live);
    const { months: strip, measures: out } = planBuild(rows, ms.list.filter((m) => m.active), acts, ym, months);
    res.json({ ok: true, ym, fy: fyOf(ym), months: strip, measures: out, all: ms.list.map((m) => ({ ...m, whenText: whenText(m) })), tentative: ms.tentative,
      statuses: PLAN_STATUSES, chs: PLAN_CH, n: rows.length, noStart: rows.filter((r) => !r.start).length, noEnd: rows.filter((r) => !r.end).length });
  }));

  // 実施状況を書く。1社（状況・メモ）か、まとめて（状況だけ・500社まで）。変わったものだけ書き、状況が変わったら活動記録に残す
  app.put("/api/mochica/cs/plan/act", g(async (req, res) => {
    const b = req.body || {}, ym = String(b.ym || "");
    if (!YM.test(ym)) return bad(res, 400, "どの月かが分かりません。画面を読み直してください。");
    const m = (await measures()).list.find((x) => x.key === String(b.mkey || ""));
    if (!m) return bad(res, 404, "その施策が見つかりません。画面を読み直してください。");
    const hasS = b.status !== undefined, hasM = b.memo !== undefined, many = Array.isArray(b.aids);
    if (!hasS && !hasM) return bad(res, 400, "変える中身がありません。");
    if (hasS && !PLAN_STATUSES.includes(b.status)) return bad(res, 400, "状況は一覧から選んでください。");
    if (many && hasM) return bad(res, 400, "メモは1社ずつ入れてください。");
    const aids = many ? [...new Set(b.aids.map(String))].slice(0, 500) : [String(b.aid || "")];
    const known = new Set((await csRows(req)).rows.map((r) => r.aid));
    const okAids = aids.filter((a) => known.has(a));
    if (!okAids.length) return bad(res, 404, "その会社は顧客リストに見つかりませんでした。画面を読み直してください。");
    const me = await who(req);
    const before = new Map((await P().query(`SELECT aid, status, memo FROM mc_cs_plan WHERE mkey=$1 AND ym=$2 AND aid = ANY($3::text[])`, [m.key, ym, okAids])).rows.map((r) => [r.aid, r]));
    const memo = hasM ? para(b.memo, 500) : null;
    const todo = okAids.map((aid) => { const p = before.get(aid) || { status: "未対応", memo: "" }; return { aid, from: p.status, st: hasS ? b.status : p.status, memo: hasM ? memo : p.memo, same: (hasS ? b.status : p.status) === p.status && (hasM ? memo : p.memo) === p.memo }; }).filter((x) => !x.same);
    if (todo.length) {
      // まとめてのときも往復は2回（書く・活動記録）。1社ずつ回すと、500社で DB のつなぎを長くふさぐため
      // 書くのは、送られてきた列だけ（状況かメモ）。もう片方は DB のいまの値を残す：
      //   メモを打ってすぐ状況を選ぶと2つの保存が重なり、先に読んだ値で両方の列を書くと、後から届いたほうが相手の直しを消してしまうため
      await P().query(`INSERT INTO mc_cs_plan (aid, mkey, ym, status, memo, updated_by, updated_at)
        SELECT t.aid, $1, $2, t.st, t.memo, $3, now() FROM unnest($4::text[], $5::text[], $6::text[]) AS t(aid, st, memo)
        ON CONFLICT (aid, mkey, ym) DO UPDATE SET status = CASE WHEN $7::boolean THEN EXCLUDED.status ELSE mc_cs_plan.status END,
          memo = CASE WHEN $8::boolean THEN EXCLUDED.memo ELSE mc_cs_plan.memo END, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [m.key, ym, me, todo.map((x) => x.aid), todo.map((x) => (hasS ? x.st : "未対応")), todo.map((x) => (hasM ? x.memo : "")), hasS, hasM]);
      const moved = todo.filter((x) => x.st !== x.from);
      if (moved.length) await P().query(`INSERT INTO mc_cs_history (aid, by_user, kind, body) SELECT t.aid, $1, 'plan', t.body FROM unnest($2::text[], $3::text[]) AS t(aid, body)`,
        [me, moved.map((x) => x.aid), moved.map((x) => `年間施策「${m.name}」（${ymText(ym)}）：${x.from} → ${x.st}`)]).catch((e) => console.warn("[mccs-plus] 活動記録に残せませんでした:", String(e.message || e).slice(0, 120)));
    }
    res.json({ ok: true, changed: todo.length, skipped: aids.length - okAids.length });
  }));

  // 施策を決める（管理者だけ）。消すことはできない：一覧から外れた前の施策は「止めた」形で残す（その施策の記録を読めなくしないため）
  app.put("/api/mochica/cs/plan/measures", g(async (req, res) => {
    if (!isAdmin(req)) return bad(res, 403, "施策を決められるのは管理者だけです。");
    const sent = Array.isArray((req.body || {}).measures) ? req.body.measures : null;
    if (!sent || !sent.length) return bad(res, 400, "施策が1つもありません。1つ以上入れてください。");
    if (sent.length > 30) return bad(res, 400, "施策は30個までです。使わないものは「止める」にしてください。");
    const list = cleanMeasures(sent);
    if (list.length !== sent.length) return bad(res, 400, "名前が空の施策か、時期の入っていない施策があります。確かめてから保存してください。");
    const prev = (await measures()).list;
    for (const p of prev) if (!list.some((x) => x.key === p.key)) list.push({ ...p, active: false });
    await P().query(`INSERT INTO mc_cs_conf (key, val, updated_by, updated_at) VALUES ('measures', $1::jsonb, $2, now())
      ON CONFLICT (key) DO UPDATE SET val=EXCLUDED.val, updated_by=EXCLUDED.updated_by, updated_at=now()`, [JSON.stringify(list), await who(req)]);
    res.json({ ok: true, all: list.map((m) => ({ ...m, whenText: whenText(m) })) });
  }));

  // ---------- 営業からの引き継ぎ ----------
  const handOf = (c, r) => (r.onb && c.hand && c.hand.get(r.onb.id)) || null;
  // 空の項目。SF で読めなかった項目（see が偽）は「空」に数えない：入っているのに「入力をお願いします」と頼んでしまうため
  const missHand = (h, see) => HAND_ITEMS.filter(([k]) => see && see[k] && !String((h || {})[k] || "").trim()).map(([, l]) => l);
  const sfErr = (e) => { const m = String(e.message || e).replace(/\s+/g, " "); return m.length > 220 ? "…" + m.slice(-220) : m; };
  app.get("/api/mochica/cs/hand", g(async (req, res) => {
    let c;
    try { c = await deliverLoad(req, req.query.refresh === "1"); }
    catch (e) { return bad(res, 502, "SF の受注を読めませんでした（" + sfErr(e) + "）。少し待ってから「読み直す」を押してください。"); }
    const [marks, asks, cr] = await Promise.all([
      P().query(`SELECT opp_id, got, note, got_by, got_at FROM mc_cs_hand`).then((r) => new Map(r.rows.map((x) => [x.opp_id, x]))),
      P().query(`SELECT DISTINCT ON (ref) ref, to_name, by_user, at FROM mc_cs_asks WHERE kind='hand' AND ok ORDER BY ref, at DESC`).then((r) => new Map(r.rows.map((x) => [x.ref, x]))),
      csRows(req).catch(() => ({ rows: [] }))]);
    const inList = new Set(cr.rows.map((r) => r.aid));
    const rows = c.rows.map((r) => {
      const h = handOf(c, r), mk = marks.get(r.oppId), ak = asks.get(r.oppId);
      return { oppId: r.oppId, aid: r.aid, name: r.name, close: r.close, owner: r.owner, cs: (r.onb && r.onb.cs) || "", seller: (r.onb && r.onb.seller) || "", onbId: (r.onb && r.onb.id) || "", inList: inList.has(r.aid),
        hand: c.handOk && h ? { memo: para(h.memo, 1500), msg: para(h.msg, 1500), hearing: para(h.hearing, 1500), expect: para(h.expect, 600) } : null,
        miss: r.onb && c.handOk ? missHand(h, c.handSee) : [], got: mk && mk.got ? { by: mk.got_by || "", at: mk.got_at } : null, note: (mk && mk.note) || "",
        ask: ak ? { to: ak.to_name || "", by: ak.by_user || "", at: ak.at } : null };
    });
    res.json({ ok: true, rows, handOk: !!c.handOk, see: c.handSee || {}, sfBase: cr.sfBase || "", at: new Date(c.at).toISOString() });
  }));
  // 「受け取った」の印とメモ。SF には書かない（SHOBO の中の印）
  app.put("/api/mochica/cs/hand/:opp", g(async (req, res) => {
    const id = String(req.params.opp || "");
    if (!/^[A-Za-z0-9]{15,18}$/.test(id)) return bad(res, 400, "どの受注かが分かりません。画面を読み直してください。");
    const c = await deliverLoad(req).catch(() => null);
    const row = c && c.rows && c.rows.find((r) => r.oppId === id);
    if (!row) return bad(res, 404, "その受注は一覧に見つかりませんでした。「読み直す」を押してから、もう一度試してください。");
    const b = req.body || {};
    if (b.got === undefined && b.note === undefined) return bad(res, 400, "変える中身がありません。");
    const prev = (await P().query(`SELECT got, note FROM mc_cs_hand WHERE opp_id=$1`, [id])).rows[0] || { got: false, note: "" };
    const hasGot = b.got !== undefined, hasNote = b.note !== undefined;
    const got = hasGot ? b.got === true || b.got === "true" : !!prev.got, note = hasNote ? para(b.note, 500) : prev.note;
    const me = await who(req);
    // 書くのは、送られてきた列だけ（印かメモ）。メモを打ってすぐ「受け取った」を押すと2つの保存が重なるので、先に読んだ値でもう片方を上書きしない。
    //   受け取った人・日時は、印が「付いていない → 付いた」に変わったときだけ入れる（メモだけ直したときに、受け取った人が変わらないように）
    const r = (await P().query(`INSERT INTO mc_cs_hand (opp_id, aid, got, note, got_by, got_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6, now())
      ON CONFLICT (opp_id) DO UPDATE SET updated_at=now(),
        got = CASE WHEN $7::boolean THEN EXCLUDED.got ELSE mc_cs_hand.got END,
        note = CASE WHEN $8::boolean THEN EXCLUDED.note ELSE mc_cs_hand.note END,
        got_by = CASE WHEN NOT $7::boolean THEN mc_cs_hand.got_by WHEN EXCLUDED.got AND NOT mc_cs_hand.got THEN EXCLUDED.got_by WHEN EXCLUDED.got THEN mc_cs_hand.got_by ELSE NULL END,
        got_at = CASE WHEN NOT $7::boolean THEN mc_cs_hand.got_at WHEN EXCLUDED.got AND NOT mc_cs_hand.got THEN EXCLUDED.got_at WHEN EXCLUDED.got THEN mc_cs_hand.got_at ELSE NULL END
      RETURNING got, note, got_by, got_at`, [id, row.aid || null, hasGot ? got : false, hasNote ? note : "", hasGot && got ? me : null, hasGot && got ? new Date(now()) : null, hasGot, hasNote])).rows[0];
    if (row.aid && hasGot && got !== !!prev.got) await hist(row.aid, me, "hand", got ? `営業からの引き継ぎを受け取った（受注 ${String(row.close || "").replace(/-/g, "/")}）` : `営業からの引き継ぎの「受け取った」を取り消した`).catch(() => {});
    res.json({ ok: true, got: r.got ? { by: r.got_by || "", at: r.got_at } : null, note: r.note });
  }));

  // ---------- 営業に入力を頼む ----------
  const sending = new Set();   // いま送っている途中の「種類|会社」。同じ会社へ同時に2通送らないための印
  //   dry=true は宛先と文を返すだけ（画面で確かめてもらうため）。送るのは dry が無いときだけ
  app.post("/api/mochica/cs/ask", g(async (req, res) => {
    const b = req.body || {}, kind = String(b.kind || "");
    let ref = "", aid = "", company = "", toName = "", items = [], sfId = "", base = "";
    if (kind === "sf") {
      const acct = await acctOf(req, String(b.aid || ""));
      if (!acct) return bad(res, 404, "その会社は顧客リストに見つかりませんでした。画面を読み直してください。");
      const r = acct.row;
      if (!r.id) return bad(res, 400, "この会社は SF に取引先がありません。だれに頼むかを決められないので、SF に取引先を作ってから頼んでください。");
      ref = aid = acct.aid; company = acct.name; toName = r.owner || ""; sfId = r.id;
      items = SF_ITEMS.filter(([k]) => r[k] == null || r[k] === "").map(([, l]) => l);
      base = ((await csRows(req).catch(() => ({}))).sfBase) || "";
    } else if (kind === "hand") {
      const id = String(b.oppId || "");
      let c; try { c = await deliverLoad(req); } catch (e) { return bad(res, 502, "SF の受注を読めませんでした（" + sfErr(e) + "）。少し待ってから、もう一度試してください。"); }
      const row = /^[A-Za-z0-9]{15,18}$/.test(id) && c.rows.find((r) => r.oppId === id);
      if (!row) return bad(res, 404, "その受注は一覧に見つかりませんでした。「読み直す」を押してから、もう一度試してください。");
      if (!row.onb) return bad(res, 400, "この受注には SF にオンボーディングがありません。引き継ぎを入れる場所が無いので、先に SF でオンボーディングを作ってもらってください。");
      if (!c.handOk) return bad(res, 400, "SF の引き継ぎの項目を読めていないので、空かどうかを確かめられません。「読み直す」を押してから、もう一度試してください。");
      ref = id; aid = row.aid || ""; company = row.name; toName = row.owner || row.onb.seller || ""; sfId = row.onb.id;
      items = missHand(handOf(c, row), c.handSee);
      base = ((await csRows(req).catch(() => ({}))).sfBase) || "";
    } else return bad(res, 400, "何を頼むのかが分かりません。画面を読み直してください。");
    if (!items.length) return bad(res, 400, "空の項目はもうありません（入力済みです）。画面を読み直してください。");
    const me = await who(req), myMail = String(req.user || "").toLowerCase();
    const text = askText({ to: toName || "ご担当", by: me, company, items, url: base && sfId ? `${base}/${sfId}` : "" });
    const lastOf = async () => (await P().query(`SELECT to_name, by_user, at FROM mc_cs_asks WHERE kind=$1 AND ref=$2 AND ok ORDER BY at DESC LIMIT 1`, [kind, ref])).rows[0] || null;
    let last = await lastOf();
    const to = toName ? pickMember(toName, await members().catch(() => [])) : { why: "noname" };
    const why = to.email ? "" : to.why === "same" ? `名簿に「${toName}」さんが2人以上いて、どちらに送るか決められません。` : to.why === "none" ? `「${toName}」さんが名簿（メンバー管理）に見つかりません。` : "SF に営業担当の名前が入っていません。";
    if (b.dry === true) return res.json({ ok: true, dry: true, to: to.email ? { name: to.name } : null, toName, why, text, items, last });
    if (!to.email) return bad(res, 409, why + "下の文をコピーして、本人に直接送ってください。", { text, noto: true });
    // 同じ会社への依頼を、2人がほぼ同時に押しても1通にする：送っている間（Chat の返事を待つ1〜2秒）は、同じ会社の次の依頼を待たせずに断る。
    //   「前に頼んだか」は、この印を取ってから読み直す（印の前に読んだ値だと、相手の送信がまだ控えに入っていない）。サーバーは1つなので、印はこの中に持つ
    const lockKey = `${kind}|${ref}`;
    if (sending.has(lockKey)) return bad(res, 409, "ほかの人が、いまこの会社に頼んでいるところです。少し待ってから画面を読み直してください。", { dup: true });
    sending.add(lockKey);
    let r, ok, reason;
    try {
      last = await lastOf();
      if (last && now() - new Date(last.at).getTime() < ASK_DAYS * 864e5 && b.again !== true)
        return bad(res, 409, `${new Date(new Date(last.at).getTime() + 9 * 3600e3).toISOString().slice(5, 10).replace("-", "/")} に ${last.by_user || "だれか"}さんが ${last.to_name || "営業"}さんへ頼んでいます。もう一度送るときは「もう一度頼む」を選んでください。`, { dup: true, last });
      // 時刻は DB の now() ではなく、ここの時計（now()）でそろえる（7日・1日の数え方が、控えの時刻と食い違わないように）
      const n = +(await P().query(`SELECT count(*) AS n FROM mc_cs_asks WHERE by_email=$1 AND at > $2::timestamptz - interval '1 day'`, [myMail, new Date(now())])).rows[0].n;
      if (n >= ASK_PER_DAY) return bad(res, 429, `1日に頼めるのは${ASK_PER_DAY}件までです。明日また試すか、まとめて本人に伝えてください。`);
      r = await notify(to.email, text).catch((e) => ({ ok: false, reason: String(e.message || e).slice(0, 120) }));
      ok = !!(r && r.ok); reason = ok ? "" : line((r && r.reason) || "Google Chat に送れませんでした", 200);
      await P().query(`INSERT INTO mc_cs_asks (kind, ref, aid, items, to_name, to_email, by_user, by_email, ok, reason, at) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11)`,
        [kind, ref, aid || null, JSON.stringify(items), to.name, to.email, me, myMail, ok, reason, new Date(now())]);
    } finally { sending.delete(lockKey); }
    if (!ok) return bad(res, 502, `${to.name}さんに Chat で送れませんでした（${reason}）。下の文をコピーして、本人に直接送ってください。`, { text, noto: true });
    if (aid) await hist(aid, me, "ask", `営業（${to.name}さん）に SF の入力を頼んだ：${items.join("・")}`).catch(() => {});
    res.json({ ok: true, to: { name: to.name }, items, at: new Date(now()).toISOString() });
  }));
  // ホームの「情報不足の会社」に、頼んだ日を出すための一覧（直近30日・会社ごとにいちばん新しい1件）
  app.get("/api/mochica/cs/ask", g(async (req, res) => {
    const r = await P().query(`SELECT DISTINCT ON (ref) ref, to_name, by_user, at FROM mc_cs_asks WHERE kind='sf' AND ok AND at > $1::timestamptz - interval '30 days' ORDER BY ref, at DESC`, [new Date(now())]);
    res.json({ ok: true, items: r.rows.map((x) => ({ aid: x.ref, to: x.to_name || "", by: x.by_user || "", at: x.at })) });
  }));
}
