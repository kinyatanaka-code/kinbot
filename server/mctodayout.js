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
//   gate  ＝直近90日以内に、受付で断られた（MOCHICALL の「受付ブロック」。BALES の最終架電結果が受付ブロックで、最終架電が90日以内のものも）
//   later ＝次にかける日が明日以降に決まっている（MOCHICALL の掛け直しの時刻。まだ MOCHICALL でかけていない会社は BALES の次回アクション日）
//   when  ＝検討時期待ち（「かける」と同じ決まり＝検討時期の2か月前まで待つ。情報が1年以上前・未定と聞けた会社は待たない。mccall.js whenHoldSql）
//
// 決めたこと：
//   ・断られたあとに、担当者と前向きに話せた記録（アポ・資料送付・営業フォロー・掛け直しの指定）がある会社は「断られた会社」にしない。
//   ・90日を過ぎたら外さない。次にかける日・検討時期は、その日・その時期が来たら外さない（毎朝の作り直しで判定し直す）。
//   ・今日のうちの時刻が決まっている掛け直しは外さない（その時刻に「かける」に出る）。
//   ・外した会社は消さない。担当・手持ち300件の数え方・補充は変えない（今日の分を選ぶときに外すだけ）。
//   ・BALES の最終架電結果が「お断り」の会社は、今までどおり期間を問わず入れない（2026-11-23 田中さん。db.js bCanCall）。ここでは変えない。
//   ・DB を読むだけ。AI・有料の API・SF は使わない。新しい定期処理も足さない（今日の分を作るときに一緒に判定する）。
import { dbPool, setTodayOutRule, mcHoldPeek, listUsers } from "./db.js";
import { loadPeople } from "./mcpeople.js";

export const OUT_DAYS = 90;
export const TODAY_OUT_WHY = { reject: "担当者のお断り（90日以内）", gate: "受付での断り（90日以内）", later: "次にかける日が明日以降", when: "検討時期待ち" };
const GOOD = ["apo", "doc_send", "follow", "callback_req"];   // 断られたあとにこれがあれば、断られた会社にしない
const ms = (v) => { if (v == null || v === "") return 0; const t = v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? t : 0; };

// 1社の判定（DB を使わない関数。試験で決まりだけを確かめられるように）。
//   it＝BALES の行から分かること { cr: 最終架電結果, lc: 最終架電日時（ミリ秒）, nd: 次回アクション日（YYYY-MM-DD・無ければ空） }
//   mc＝MOCHICALL のリード（無ければ null）{ rej, blk, pos: それぞれいちばん新しい記録の日時, next_at, last_at, whold }
//   day＝今日（日本時間 YYYY-MM-DD）、now＝いま（ミリ秒）。入れない理由（reject・gate・later・when）か、入れてよければ ""
export function todayOutWhy(it = {}, mc = null, day = "", now = Date.now()) {
  const since = now - OUT_DAYS * 86400e3, m = mc || {};
  const rej = ms(m.rej), blk = ms(m.blk), pos = ms(m.pos);
  if (rej >= since && rej > pos && rej >= blk) return "reject";
  if (blk >= since && blk > pos) return "gate";
  //   BALES で受付ブロックのまま、MOCHICALL ではまだ前向きに話せていない会社
  if (/受付ブロック/.test(String(it.cr || "")) && Number(it.lc || 0) >= since && Number(it.lc || 0) > pos) return "gate";
  //   明日の0時（日本時間）以降の掛け直し。今日のうちの時刻は外さない
  const tomorrow = day ? Date.parse(`${day}T00:00:00+09:00`) + 86400e3 : now + 86400e3;
  if (ms(m.next_at) >= tomorrow) return "later";
  //   BALES の次回アクション日は、MOCHICALL でまだかけていない会社だけで見る（MOCHICALL でかけたあとは、MOCHICALL の掛け直しが新しい）
  if (it.nd && day && String(it.nd) > day && !ms(m.last_at)) return "later";
  if (m.whold) return "when";
  return "";
}
// 理由ごとの数（今日の分の info.out に入れる。報告で「担当者のお断り」と「受付での断り」を分けて出すため）
export function todayOutCount(map) {
  const c = { n: 0, reject: 0, gate: 0, later: 0, when: 0 };
  for (const w of map.values()) { c.n++; if (c[w] != null) c[w]++; }
  return c;
}

// db.js mcTodayHold が、今日の分を選ぶ前に呼ぶ。items＝[{ sk: "リストの印|行の印", cr, lc, nd }] → 入れない会社だけの Map（sk → 理由）
//   whenHoldSql は mccall.js の式（「かける」と同じ決まりで判定するため、写さずに借りる）
export function registerMcTodayOut(app, { adminOnly, whenHoldSql, balesMain, todayOwnerOf, internRoster }) {
  const P = () => dbPool();
  setTodayOutRule(async (items = [], day = "") => {
    const out = new Map(); if (!P() || !items.length) return out;
    const sks = [...new Set(items.map((x) => x.sk))], mc = new Map();
    const one = (o) => `(SELECT max(g.created_at) FROM mc_call_logs g WHERE g.lead_id IN (k.id, c.id) AND NOT g.undone AND g.outcome ${o})`;
    for (let i = 0; i < sks.length; i += 2000) {
      const rows = (await P().query(`SELECT c.src_key, k.next_at, k.last_at, (${whenHoldSql("k")}) AS whold,
          ${one("= 'reject'")} AS rej, ${one("= 'blocked'")} AS blk, ${one(`IN (${GOOD.map((x) => `'${x}'`).join(",")})`)} AS pos
        FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id)
        WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) ORDER BY (c.dup_of IS NULL), c.id DESC`, [sks.slice(i, i + 2000)])).rows;
      for (const r of rows) mc.set(r.src_key, r);   // 同じ行のリードが2件あれば、重複でないほう（後から入るほう）を使う
    }
    const now = Date.now();
    for (const it of items) { const w = todayOutWhy(it, mc.get(it.sk) || null, day, now); if (w) out.set(it.sk, w); }
    return out;
  });
  // 管理者：いま今日の分を作ると、インサイドごとに何件が外れるかを数える（下見。今日の分は作らない・担当も付けない）。
  //   報告と、出したあとの確かめに使う。1人ずつ手持ちを数え直すので少し時間がかかる（人が開いたときだけ動く）
  if (app && adminOnly) app.get("/api/mccall/today-out", adminOnly(async (req, res) => {
    const bm = await balesMain(); if (!bm) return res.status(404).json({ error: "リスト管理の主のリストがありません。先に BALES から取り込んでください" });
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email), seen = new Set(), members = [];
    const total = { n: 0, reject: 0, gate: 0, later: 0, when: 0 };
    for (const p of await internRoster(users, await loadPeople())) {
      if (!p.email) continue;
      const owner = await todayOwnerOf(p.email, bm).catch(() => ""); if (!owner || seen.has(owner)) continue; seen.add(owner);
      const i = await mcHoldPeek(bm.listKey, bm.col, owner).catch((e) => ({ err: e.message }));
      const o = (i && i.today_out) || { n: 0, reject: 0, gate: 0, later: 0, when: 0 };
      for (const k of Object.keys(total)) total[k] += Number(o[k] || 0);
      members.push({ name: owner, hold: i ? Number(i.hold || 0) : 0, today: i ? Number(i.n || 0) : 0, out: o, ...(i && i.err ? { error: i.err } : {}) });
    }
    res.json({ ok: true, days: OUT_DAYS, why: TODAY_OUT_WHY, total, members });
  }));
}
