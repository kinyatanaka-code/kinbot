// 今日かけるリストに入れない会社の決まり（2026-12-06 福井さん）
//
// なぜ要るか：
//   今日かけるリスト（手持ちから毎朝作る今日の分）に、今日かけても仕方のない会社が枠を取っていた。
//   ・ついこの前に断られた会社（MOCHICALL で断られると終わりになり「かける」には出ないのに、今日の分の枠には残っていた）
//   ・次にかける日が先に決まっている会社、検討時期を待っている会社（「かける」は時刻・時期が来るまで出さないので、今日の分に入れても出ない）
//   そのぶん、実際にかけられる数が今日の件数より少なくなる。入れない会社を先に外し、空いた枠は今までの決まりでほかの会社が埋める。
//
// 入れない会社（上から先に当てはまったものを理由にする）：
//   reject＝直近90日以内に、担当者に断られた（MOCHICALL の「担当者接触：お断り」）
//   gate  ＝直近30日以内に、受付で断られた（MOCHICALL の「受付ブロック」。BALES の最終架電結果が受付ブロックで、最終架電が30日以内のものも）
//           2026-12-09 に90日→30日（福井さん「受付ブロックを定期的にアプローチ」。受付ブロックの掛け直しの間 mccadence.js BLOCK.days と同じにした）
//   recent＝直近30日以内（2026-12-22 に90日→30日。断られた会社は90日のまま reject・gate で外す）（管理者の例外の会社だけ14日以内）に動き（BALES の最終活動・最終架電・MOCHICALL の最終架電）があった会社（2026-12-09 福井さん「直近かけていないは14日」。日数・判定は mccallable.js。
//           約束の掛け直し・次回アクションが今日以前・追いかけは日数の中でも入れる。今日の動きは数えない＝今日かけた会社は今日の分に残る）
//   fin   ＝MOCHICALL で終わりにした会社（アポ・お断り・番号違いなど）（2026-12-09 福井さん）。
//           「かける」は終わった会社を出さないのに、今日の分の枠には入って、かけられない1枠になっていた
//   later ＝次にかける日が明日以降に決まっている（MOCHICALL の掛け直しの時刻。まだ MOCHICALL でかけていない会社は BALES の次回アクション日）
//   when  ＝検討時期待ち（「かける」と同じ決まり＝検討時期の2か月前まで待つ。情報が1年以上前・未定と聞けた会社は待たない。mccall.js whenHoldSql）
//   wait  ＝自動の掛け直し（不在など。人が決めた時刻ではないもの）の時刻が、今日の分を作るいまはまだ来ていない（2026-12-07 福井さん）。
//           前日までの不在で今日の10時・17時に掛け直す会社が、作る時点ではかけられないのに100件の枠を取り、コネクト情報獲得なら pin で押し込まれていた。
//           時刻が来たら「かける」に本人の掛け直しとして出る（mccall.js queueBaseSql の2つめの条件＝担当が本人で next_at が来た）ので、枠は使わない。
//           外すのは、それが確かな会社（MOCHICALL の担当が今日の分を作る本人で、今日かけるリストにある＝mine）だけ。確かでなければ今までどおり入れる（かけ忘れにしない）。
//           人が決めた掛け直し（WHY_HUMAN）と BALES の追いかけ（次回アクション）は今までどおり入れる。
//           この数は today_out ではなく today_wait に出す（今日かけても仕方のない会社ではなく、あとで出る会社なので）
//
//   hide  ＝「かける」の並びがそもそも出さない会社（お客さまの引用が付いて掛け直しが済んでいない・リサイクル待ち・MQL 外・精査で要確認）（2026-12-07 福井さん）
//   ban   ＝アプローチ禁止（アポ禁）に当たる会社（同上）
//   done  ＝今日もうかけて、次にかける時刻が無い会社（「かける」は今日はもう出さない。作り直しのたびに、かけ済みの会社が新しい枠を取らないように）（同上）
//           なぜ：今日の分は「かける」で出る会社と同じ決まりで選ばないと、岩浪さんのように今日の分の残りが96件でも今かけられるのは8件、になり、
//           作り直してもすぐに空になる。この3つは「かける」の並び（mccall.js queueBaseSql）と同じ式・同じ名簿で見る。
//
// 決めたこと：
//   ・断られたあとに、担当者と前向きに話せた記録（アポ・資料送付・営業フォロー・掛け直しの指定）がある会社は「断られた会社」にしない。
//   ・90日を過ぎたら外さない。次にかける日・検討時期は、その日・その時期が来たら外さない（毎朝の作り直しで判定し直す）。
//   ・今日のうちの時刻が決まっている掛け直しは外さない（その時刻に「かける」に出る）。ただし自動の掛け直しで時刻がまだのものは上の wait（2026-12-07）。
//   ・外した会社は消さない。担当・手持ち300件の数え方・補充は変えない（今日の分を選ぶときに外すだけ）。
//   ・BALES の最終架電結果が「お断り」の会社は、今までどおり期間を問わず入れない（2026-11-23 田中さん。db.js bCanCall）。ここでは変えない。
//   ・DB を読むだけ。AI・有料の API・SF は使わない。新しい定期処理も足さない（今日の分を作るときに一緒に判定する）。
import { dbPool, setTodayOutRule, mcHoldPeek, listUsers, approachKeys } from "./db.js";
import { sfQueryAll } from "./salesforce.js";   // 「前回の結果がアポ獲得」の SF リードの一覧を読むだけ（1時間に1回まで）
import { loadPeople } from "./mcpeople.js";
import { queueOut } from "./mcicp.js";   // 「かける」が出さない会社（従業員99名以下・SF アーカイブ）の判定。「かける」と同じ関数を使う
import { WHY_HUMAN, BLOCK, BLOCK_RE } from "./mccadence.js";
import { OwnerName } from "./mcmodel_owner.js";
import { companyKeyOf } from "./mcmodel_company.js";   // 会社名の鍵（何も読み込まないファイル）
import { MUST_REJ_DAYS } from "./mcmust.js";   // 流れの「直近30日に断られた」と同じ日数
import { callableWhy, calledTodaySql, emptyOutCount, OUT_DAYS, RECENT_DAYS, TODAY_OUT_REASONS, flowPassReady } from "./mccallable.js";   // 「かけられる」の決まりは mccallable.js の1か所（2026-12-09）   // 人が決めた掛け直しの印（自動の掛け直しと見分けるため）・受付ブロックの掛け直しの間

export { OUT_DAYS, RECENT_DAYS };
//   受付ブロックで外す日数（受付ブロックの掛け直しの間と同じ。ここだけ長いと、30日後に掛け直しが来ても今日の分に入らない）
export const GATE_DAYS = BLOCK.days;
export const TODAY_OUT_WHY = { ...TODAY_OUT_REASONS, gate: `受付での断り（${GATE_DAYS}日以内）` };   // 理由の名前と説明は mccallable.js の1か所。受付ブロックの日数だけここで決める
const GOOD = ["apo", "doc_send", "follow", "callback_req"];   // 断られたあとにこれがあれば、断られた会社にしない

// ---- SF の Mochica リードで「前回の結果」がアポ獲得（コンバート前）の会社（2026-12-09 福井さん） ----
//   なぜ要るか：アポが取れても、商談を立てる（コンバート）前はアポ禁の名簿（SF の商談から作る）に入らない。
//   MOCHICALL のリードは夜に読み直す SF の控え（sfx）で分かるが、まだ MOCHICALL に入っていない BALES の行には SF の値が無いので、SF から一覧を読む。
//   コンバート済みのリードは見ない：アポのあと失注した会社（過去失注・失注リサイクルでまたかける会社）まで外してしまうため。
//   商談が進行中・受注の会社は、名簿の「SF商談あり」で外れる。
//   SF を読むのは今日の分を作るときだけ、1時間に1回まで（件数は数百件）。読めないときは前の一覧のまま（初めから読めなければ外さない＝今までどおり）
const SF_PREV_SOQL = "SELECT Id, Company, Phone, MobilePhone FROM Lead WHERE RecordType.Name = 'Mochica（リード）' AND IsConverted = false AND last_action_status__c LIKE '%アポ獲得%'";
const SF_PREV_TTL = 60 * 60e3;
let _sfPrev = { at: 0, ids: new Set(), keys: new Set(), n: 0 };
const id15 = (v) => { const s = String(v || "").trim(); return /^00Q[0-9A-Za-z]{12,15}$/.test(s) ? s.slice(0, 15) : ""; };
function sfPrevBuild(recs = []) {
  const ids = new Set(), keys = new Set();
  for (const r of recs) {
    const id = id15(r.Id); if (id) ids.add(id);
    for (const k of approachKeys(r.Phone, r.Company)) keys.add(k);
    if (r.MobilePhone) for (const k of approachKeys(r.MobilePhone, "")) keys.add(k);
  }
  return { at: Date.now(), ids, keys, n: recs.length };
}
// 試験から一覧を差し込む（SF につながない試験のため）
export function setSfPrevApoForTest(recs) { _sfPrev = { ...sfPrevBuild(recs), at: Date.now() + 365 * 86400e3 }; }
async function sfPrevApo(sfOwner) {
  if (_sfPrev.at && Date.now() - _sfPrev.at < SF_PREV_TTL) return _sfPrev;
  const owner = sfOwner ? await sfOwner().catch(() => "") : "";
  if (!owner) return _sfPrev;
  try { _sfPrev = sfPrevBuild(await sfQueryAll(owner, SF_PREV_SOQL, 5000)); }
  catch (e) { console.warn("[mcTodayOut] SF の「前回の結果がアポ獲得」のリードを読めませんでした（前の一覧のまま）", e.message); _sfPrev = { ..._sfPrev, at: Date.now() - SF_PREV_TTL + 10 * 60e3 }; }   // 失敗したら10分あけて読み直す
  return _sfPrev;
}
//   1社（リードの ID・会社名・電話のどれか）が一覧に当たるか
function sfPrevHit(P0, { leadId, company, phones = [] } = {}) {
  if (!P0 || !P0.n) return false;
  const id = id15(leadId); if (id && P0.ids.has(id)) return true;
  for (const ph of phones.length ? phones : [""]) for (const k of approachKeys(ph, company)) if (P0.keys.has(k)) return true;
  return false;
}
const ms = (v) => { if (v == null || v === "") return 0; const t = typeof v === "number" ? v : v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? t : 0; };
// 同じ会社かを見る会社名の鍵（「かける」の「今日同じ会社名をかけた」と同じ companyKeyOf）。
//   3文字に満たない短い名前は、同じ名前の別の会社をまちがえて外しやすいので使わない
export const coKeyOk = (name) => { const k = companyKeyOf(name || ""); return k && k.length >= 3 ? k : ""; };

// 1社の判定（DB を使わない関数。試験で決まりだけを確かめられるように）。
//   it＝BALES の行から分かること { cr: 最終架電結果, lc: 最終架電日時（ミリ秒）, nd: 次回アクション日（YYYY-MM-DD・無ければ空）, fu: BALES の追いかけ（予定日が今日以前） }
//   mc＝MOCHICALL のリード（無ければ null）{ rej, blk, pos: それぞれいちばん新しい記録の日時, next_at, next_why, last_at, whold, mine: 担当が今日の分を作る本人か }
//   day＝今日（日本時間 YYYY-MM-DD）、now＝いま（ミリ秒）。入れない理由（reject・gate・later・when）か、入れてよければ ""
//   決まりの本体は mccallable.js callableWhy（直近30日以内・断りは90日以内・管理者の例外は14日以内に動きがあった会社＝recent もそこで外す）。ここは「かける」の人が決めた掛け直しの印・受付ブロックの日数と書き方を渡すだけ
export function todayOutWhy(it = {}, mc = null, day = "", now = Date.now()) { return callableWhy(it, mc, day, now, { humanWhy: WHY_HUMAN, gateDays: GATE_DAYS, blockRe: BLOCK_RE }); }
// 理由ごとの数（今日の分の info.out に入れる。報告で「担当者のお断り」と「受付での断り」を分けて出すため）
export function todayOutCount(map) {
  const c = emptyOutCount();
  for (const w of map.values()) { c.n++; if (c[w] != null) c[w]++; }
  return c;
}

// db.js mcTodayHold が、今日の分を選ぶ前に呼ぶ。items＝[{ sk: "リストの印|行の印", cr, lc, nd }] → 入れない会社だけの Map（sk → 理由）
//   whenHoldSql は mccall.js の式（「かける」と同じ決まりで判定するため、写さずに借りる）
export function registerMcTodayOut(app, { adminOnly, whenHoldSql, balesMain, todayOwnerOf, internRoster, queueShownSql, queueOutCols, banHitIds, sfOwner }) {
  const P = () => dbPool();
  //   who＝{ listKey, col, val }：だれの今日の分を作っているか（db.js mcTodayHold が渡す。無ければ wait は判定しない＝今までどおり）
  setTodayOutRule(async (items = [], day = "", who = null) => {
    const out = new Map(); if (!P() || !items.length) return out;
    const sks = [...new Set(items.map((x) => x.sk))], mc = new Map();
    //   流れが pass を付けた行（売れる形がはっきりしているので、お断り・アーカイブ／リサイクルでもかける会社。2026-12-15 福井さん）。
    //   読めなければ空（前と同じく、お断り・アーカイブで外す）
    const pass = new Set(), force = new Set();   // force＝管理者の例外で入れた会社（2026-12-22。お断りで外さず、「最近かけた」は14日で見る。読めなければ空＝90日のまま）
    for (let i = 0; flowPassReady() && i < sks.length; i += 5000) {
      const ch = sks.slice(i, i + 5000);
      const pr = await P().query(`SELECT fp.list_key || '|' || fp.row_key AS sk,
          EXISTS (SELECT 1 FROM mc_flow_forced fx WHERE fx.list_key = fp.list_key AND fx.row_key = fp.row_key) AS fc FROM mc_flow_pass fp
        JOIN unnest($1::text[]) AS u(sk) ON fp.list_key = split_part(u.sk, '|', 1) AND fp.row_key = substr(u.sk, length(split_part(u.sk, '|', 1)) + 2)`, [ch]).catch((e) => { console.warn("[mcTodayOut] 流れの pass の印を読めませんでした（お断り・アーカイブで外します）", e.message); return { rows: [] }; });
      for (const r of pr.rows) { pass.add(r.sk); if (r.fc) force.add(r.sk); }
    }
    const one = (o) => `(SELECT max(g.created_at) FROM mc_call_logs g WHERE g.lead_id IN (k.id, c.id) AND NOT g.undone AND g.outcome ${o})`;
    for (let i = 0; i < sks.length; i += 2000) {
      //   tl＝今日かけるリストにあるリード（時刻が来たときに「かける」の本人の掛け直しで出る場所）
      //   hide＝「かける」の並びが出さない条件（mccall.js queueShownSql。リードの行だけで決まるもの）に当たる・done＝今日もうかけて次の時刻が無い（queueBaseSql の calledToday と同じ）。
      //   ban の判定には、名簿に当てるための電話・会社名などを一緒に読む
      const hid = queueShownSql ? `EXISTS (SELECT 1 FROM mc_call_leads q WHERE q.id = k.id AND NOT (TRUE${queueShownSql("q")}))` : "FALSE";
      const rows = (await P().query(`SELECT c.src_key, k.id AS kid, k.src, k.company, k.phone, k.sf_lead_id, jsonb_build_object('phones', k.info->'phones', 'contacts', k.info->'contacts') AS info,
          ${queueOutCols ? queueOutCols("k") : "NULL AS emp_t, NULL AS emp_r, NULL AS st_sf, NULL AS st_b"},
          (${hid}) AS hide, k.done AS fin, ${calledTodaySql("k.", "(date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')")} AS done,
          k.next_at, k.next_why, k.last_at, k.assigned_to, (${whenHoldSql("k")}) AS whold,
          (k.sfx IS NOT NULL AND NOT (k.sfx ? '_missing') AND COALESCE(k.sfx->>'last_action_status__c', '') ~ 'アポ獲得' AND COALESCE(k.sfx->>'IsConverted', 'false') <> 'true') AS sfprev,
          EXISTS (SELECT 1 FROM mc_call_lists tl WHERE tl.id = k.list_id AND tl.today_src AND NOT tl.closed) AS tl,
          ${one("= 'reject'")} AS rej, ${one("= 'blocked'")} AS blk, ${one(`IN (${GOOD.map((x) => `'${x}'`).join(",")})`)} AS pos
        FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id)
        WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) ORDER BY (c.dup_of IS NULL), c.id DESC`, [sks.slice(i, i + 2000)])).rows;
      //   アポ禁（名簿が読めないときは判定しない）
      const banned = banHitIds ? await banHitIds(rows.map((r) => ({ id: r.kid, company: r.company, phone: r.phone, sf_lead_id: r.sf_lead_id, src: r.src, src_key: r.src_key, info: r.info }))).catch(() => new Map()) : new Map();
      //   qout は外す理由の名前（"arch"・"emp"。外さなければ ""）。pass の行はアーカイブで外さない
      for (const r of rows) { r.ban = banned.get(r.kid) || false; if (pass.has(r.src_key)) r.fpass = true; r.qout = queueOut(r, { today: true, human: WHY_HUMAN }) || ""; mc.set(r.src_key, r); }   // 同じ行のリードが2件あれば、重複でないほう（後から入るほう）を使う
    }
    //   同じ会社の別のリードの記録も、その会社の記録として見る（2026-12-15 福井さん「熊平製作所が小賀坂で直近断られたのに割り振られていた」）。
    //   電話が違う（直通と代表）などで重複の印（dup_of）が付かない同じ会社のリードがあると、断られたのと別のリードには記録が無く、もう一度配られていた
    const co30 = new Set(), coOnly = new Map();   // coOnly＝MOCHICALL のリードがまだ無い行の、同じ会社の記録だけの入れ物（mc に混ぜるとアポ禁の当て直しから漏れるので分ける）。co30＝30日以内に同じ会社名で断られた行（売れる形の例外 pass でも外す。pass は流れの30日の断りに頼るが、流れも別のリードの記録は見ないため）
    const coMap = await coTouchMap().catch((e) => { console.warn("[mcTodayOut] 同じ会社の別のリードの記録を読めませんでした（リードごとの記録だけで判定します）", e.message); return new Map(); });
    if (coMap.size) {
      const merge = (m, c) => { m.rej = Math.max(ms(m.rej), c.rej); m.blk = Math.max(ms(m.blk), c.blk); m.pos = Math.max(ms(m.pos), c.pos); m.lg = Math.max(ms(m.lg), c.lg); };
      for (const r of mc.values()) { const c = coMap.get(coKeyOk(r.company)); if (c) merge(r, c); }
      //   まだ MOCHICALL のリードになっていない行も、行の会社名で当てる（記録だけを持つ入れ物を作る）
      const rest = sks.filter((sk) => !mc.has(sk));
      for (const [sk, name] of await balesCompanies(rest).catch(() => new Map())) { const c = coMap.get(coKeyOk(name)); if (c) { const m = {}; merge(m, c); coOnly.set(sk, m); } }
      const since30 = Date.now() - MUST_REJ_DAYS * 86400e3;
      for (const [sk, m] of [...mc, ...coOnly]) if (ms(m.rej) >= since30 && ms(m.rej) > ms(m.pos) && ms(m.rej) >= ms(m.blk)) co30.add(sk);
    }
    //   まだ MOCHICALL に入っていない BALES の行も、会社名・電話で名簿に当てる（2026-12-09 福井さん「SF でアポを取った企業が今日のかけさきに入っていた」）。
    //   前は MOCHICALL のリードがある行だけを名簿に当てていたので、BALES から今日の分に初めて入る会社は、SF で商談が立っていても（名簿に入っていても）通っていた
    //   SF の前回の結果がアポ獲得のリード（MOCHICALL のリードは SF の控えに加えて、この一覧でも当てる。控えは夜にしか読み直さないため）
    const P0 = await sfPrevApo(sfOwner).catch(() => null);
    for (const r of mc.values()) if (!r.sfprev && sfPrevHit(P0, { leadId: r.sf_lead_id, company: r.company, phones: [r.phone, ...((r.info && r.info.phones) || []).map((p) => p && p.number), ...((r.info && r.info.contacts) || []).map((p) => p && p.phone)].filter(Boolean) })) r.sfprev = true;
    const bban = await balesBan(sks.filter((sk) => !mc.has(sk)), P0).catch((e) => { console.warn("[mcTodayOut] BALES の行をアポ禁の名簿・SF の一覧に当てられませんでした（当てずに入れます）", e.message); return new Map(); });
    const now = Date.now();
    await markMine(mc, who, now).catch((e) => console.warn("[mcTodayOut] 掛け直しの担当を確かめられませんでした（時刻がまだの会社もかけるリストに入れます）", e.message));
    for (const it0 of items) { const b = bban.get(it0.sk), it = force.has(it0.sk) ? { ...it0, pass: true, force: true } : pass.has(it0.sk) && !co30.has(it0.sk) ? { ...it0, pass: true } : it0; const w = todayOutWhy(b ? { ...it, ...b } : it, mc.get(it.sk) || coOnly.get(it.sk) || null, day, now); if (w) out.set(it.sk, w); }
    return out;
  });
  //   会社名の鍵 → 直近の記録 { rej, blk, pos, lg }（ミリ秒）。MOCHICALL の架電記録は全部で数千件なので、直近の分を会社名ごとにまとめて読む。
  //   配り直しは同じ判定を何度も呼ぶので、30秒だけ覚える
  let _co = null;
  async function coTouchMap() {
    if (_co && Date.now() - _co.at < 30e3) return _co.map;
    const days = Math.max(OUT_DAYS, RECENT_DAYS) + 1;
    const rows = (await P().query(`SELECT l.company, g.outcome, max(g.created_at) AS at FROM mc_call_logs g JOIN mc_call_leads l ON l.id = g.lead_id
      WHERE NOT g.undone AND g.created_at >= now() - interval '${days} days' GROUP BY 1, 2`)).rows;
    const map = new Map();
    for (const r of rows) {
      const k = coKeyOk(r.company); if (!k) continue;
      const c = map.get(k) || { rej: 0, blk: 0, pos: 0, lg: 0 }, t = ms(r.at);
      if (r.outcome === "reject") c.rej = Math.max(c.rej, t); else if (r.outcome === "blocked") c.blk = Math.max(c.blk, t); else if (GOOD.includes(r.outcome)) c.pos = Math.max(c.pos, t);
      c.lg = Math.max(c.lg, t); map.set(k, c);
    }
    _co = { at: Date.now(), map };
    return map;
  }
  //   BALES の行（sk）→ 会社名。行の印は最後の「|」のあと（balesBan と同じ切り分け）
  async function balesCompanies(sks) {
    const out = new Map(), lk = [], rk = [];
    for (const sk of sks) { const i = sk.lastIndexOf("|"); if (i > 0) { lk.push(sk.slice(0, i)); rk.push(sk.slice(i + 1)); } }
    for (let i = 0; i < lk.length; i += 5000) {
      const rows = (await P().query(`SELECT b.list_key || '|' || b.row_key AS sk, b.data->>'companyName' AS company FROM mochica_bales_rows b
        JOIN unnest($1::text[], $2::text[]) AS x(lk, rk) ON b.list_key = x.lk AND b.row_key = x.rk`, [lk.slice(i, i + 5000), rk.slice(i, i + 5000)])).rows;
      for (const r of rows) if (r.company) out.set(r.sk, r.company);
    }
    return out;
  }
  //   BALES の行（sk＝「リストの印|行の印」）→ { ban: アポ禁の名簿の理由, sfprev: SF の前回の結果がアポ獲得のリードに当たった }。
  //   会社名・代表電話・担当者の電話で当てる（MOCHICALL のリードと同じ banHitIds）。sfprev は BALES の行に付いた SF のリードの ID でも当てる。
  //   行の印は最後の「|」のあと（リストの印に「|」が入っても切り分けられるように）
  async function balesBan(sks, P0) {
    const out = new Map(); if ((!banHitIds && !(P0 && P0.n)) || !sks.length) return out;
    const lk = [], rk = [];
    for (const sk of sks) { const i = sk.lastIndexOf("|"); if (i > 0) { lk.push(sk.slice(0, i)); rk.push(sk.slice(i + 1)); } }
    for (let i = 0; i < lk.length; i += 2000) {
      const rows = (await P().query(`SELECT b.list_key || '|' || b.row_key AS sk, b.data->>'companyName' AS company, b.data->>'companyTel1' AS phone, b.data->>'personalTel' AS tel2,
          COALESCE(NULLIF(b.sf->'lead'->>'id', ''), substring(b.data->>'sfRelatedLinkInfo.sfRelatedLinks.0.url' from '/Lead/(00Q[0-9A-Za-z]{12,15})')) AS lid
          FROM mochica_bales_rows b JOIN unnest($1::text[], $2::text[]) AS x(lk, rk) ON b.list_key = x.lk AND b.row_key = x.rk`, [lk.slice(i, i + 2000), rk.slice(i, i + 2000)])).rows;
      const hit = banHitIds ? await banHitIds(rows.map((r) => ({ id: r.sk, company: r.company || "", phone: r.phone || "", info: r.tel2 ? { phones: [{ number: r.tel2 }] } : {} }))) : new Map();
      for (const r of rows) {
        const ban = hit.get(r.sk) || false, sfprev = sfPrevHit(P0, { leadId: r.lid, company: r.company, phones: [r.phone, r.tel2].filter(Boolean) });
        if (ban || sfprev) out.set(r.sk, { ban, sfprev });
      }
    }
    return out;
  }
  //   wait に使う「本人の担当か」（mine）：MOCHICALL の担当（メール）が、今日の分を作る人（who.val＝リスト管理の所有者の名前）と同じ人か。
  //   名前とメールは、「かける」が今日の分を作るときと同じ todayOwnerOf でつなぐ。主のリスト・主の所有者の列で作るときだけ見る
  //   （ほかの列で作った今日の分は「かける」に出ないので、外すと出なくなる）。調べるのは時刻がまだの自動の掛け直しがある会社の担当だけ（ふつうは本人1人）
  async function markMine(mc, who, now) {
    if (!who || !who.val || !balesMain || !todayOwnerOf) return;
    const bm = await balesMain(); if (!bm || bm.listKey !== who.listKey || bm.col !== who.col) return;
    const same = (a, b) => OwnerName.of(a).same(b);   // 担当者名の比べ方は server/mcmodel_owner.js（全角半角・空白・大文字小文字の違いは同じ人）
    const memo = new Map();
    for (const r of mc.values()) {
      if (!r.tl || !r.assigned_to || !(ms(r.next_at) > now) || r.next_why === WHY_HUMAN) continue;
      const e = String(r.assigned_to);
      if (!memo.has(e)) memo.set(e, same(await todayOwnerOf(e, bm).catch(() => ""), who.val));
      r.mine = memo.get(e);
    }
  }
  // 管理者：いま今日の分を作ると、インサイドごとに何件が外れるかを数える（下見。今日の分は作らない・担当も付けない）。
  //   報告と、出したあとの確かめに使う。1人ずつ手持ちを数え直すので少し時間がかかる（人が開いたときだけ動く）
  if (app && adminOnly) app.get("/api/mccall/today-out", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return res.status(404).json({ error: "リスト管理の主のリストがありません。先に BALES から取り込んでください" });
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email), seen = new Set(), members = [];
    const total = emptyOutCount();
    let wait = 0;   // 自動の掛け直しの時刻がまだで入れない数（あとで出るので out とは別。2026-12-07）
    for (const p of await internRoster(users, await loadPeople())) {
      if (!p.email) continue;
      const owner = await todayOwnerOf(p.email, bm).catch(() => ""); if (!owner || seen.has(owner)) continue; seen.add(owner);
      const i = await mcHoldPeek(bm.listKey, bm.col, owner).catch((e) => ({ err: e.message }));
      const o = (i && i.today_out) || emptyOutCount();
      for (const k of Object.keys(total)) total[k] += Number(o[k] || 0);
      const w = i ? Number(i.today_wait || 0) : 0; wait += w;
      members.push({ name: owner, hold: i ? Number(i.hold || 0) : 0, today: i ? Number(i.n || 0) : 0, out: o, wait: w, ...(i && i.err ? { error: i.err } : {}) });
    }
    res.json({ ok: true, days: OUT_DAYS, why: TODAY_OUT_WHY, total, wait, members });
  }));
}
