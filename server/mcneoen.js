// MOCHICALL の架電画面に出す「ネオキャリアとの接点」（NEOEN・全社の接点ナビ。2026-12-21 福井さん「架電画面に NEOEN の弊社接触情報を表示」）。
//   NEOEN の中身は、kincall のために拡張機能（kinbot-ext）が読んで貯めている表 neoen_contacts をそのまま使う（新しく読みにいく仕組みは作らない）。
//   MOCHICA のインターン生は /api/neoen/ を開けない（isMcInternPath）ので、/api/mccall/ の下に「このリードの会社の分だけ」読む口を置く。
//   画面を軽くするため、ここで要るところだけに絞って返す（kincall の会社情報の出し方 calls.js の kcLoadNeoen と同じ読み方）。
//   AI も外のサービスも呼ばない。まだ読めていない会社は、kincall と同じく「読み込み待ち」に回す（読むのは NEOEN を開いている Chrome）
import { dbPool, neoenGet, neoenRequest } from "./db.js";

const arr = (x) => (Array.isArray(x) ? x : []);
const num = (x) => Number(x) || 0;
const str = (x, n = 80) => String(x == null ? "" : x).trim().slice(0, n);
const md = (x) => (x ? String(x).slice(0, 10).replace(/-/g, "/") : "");

// neoen_contacts の1行 → 架電画面で出す形。届いた中身の形は dev/kinbot-memory.md（2026-12-05・12-06）に書いてある
//   pick＝{total 接点の回数, units 事業部の数, people, last, industry}・parts.head.first 初回・parts.people＝会った社員・parts.pairs＝社員と先方の担当者の組・
//   parts.history＝会った日・attach＝まとめ読みの結果（rank・deal・dealUnits・unitNames・contact・top）
export function shapeNeoen(row) {
  if (!row) return null;
  const da = row.data || {}, at = da.attach || {};
  const prev = (row.status === "queued" || row.status === "ok") && da.pick;
  if (!["ok", "none", "many"].includes(row.status) && !prev) return null;
  const status = prev ? "ok" : row.status;
  const fetchedAt = row.fetched_at || null;
  //   取引履歴（売上の記録から）：「なし」は出さない
  const deals = [];
  for (const x of arr(da.parts && da.parts.deals)) deals.push(typeof x === "object" && x ? [x.name || x.unit || x.svc || "", x.status || "", x.last || x.until || ""].filter(Boolean).join(" ") : String(x || ""));
  if (!deals.length && at.deal && at.deal !== "なし") {
    deals.push(String(at.deal));
    for (const x of String(at.dealUnits || "").split("・").filter(Boolean).slice(0, 5)) deals.push(x.replace(":", "（〜") + "）");
  }
  const dealsOut = deals.map((x) => str(x)).filter(Boolean).slice(0, 6);
  if (status === "none") return { status, fetchedAt, deals: dealsOut };
  if (status === "many") return { status, fetchedAt, cands: arr(da.cands).slice(0, 4).map((c) => ({ name: str(c && c.name), total: c && c.total != null ? num(c.total) : null, last: md(c && c.last) })) };
  const p = da.pick || {}, parts = da.parts || {}, hd = parts.head || {};
  const people = arr(parts.people).slice().sort((a, b) => num(b.n) - num(a.n) || String(b.last || "").localeCompare(String(a.last || "")));
  //   事業部ごとに会った回数を足す（多い順）。人の中身をまだ読んでいない（まとめ読みだけ）ときは事業部の名前だけ
  const um = new Map();
  for (const x of people) { const k = x.abbr || x.unit || ""; if (!k) continue; const u = um.get(k) || { k, full: x.unit || "", n: 0 }; u.n += num(x.n); um.set(k, u); }
  let units = [...um.values()].sort((a, b) => b.n - a.n);
  if (!units.length && at.unitNames) units = String(at.unitNames).split("・").filter(Boolean).map((k) => ({ k: k.replace(/事業部$|事業本部$|本部$/, ""), full: k, n: 0 }));
  //   先方で会っていた人：名前ごとにまとめ、新しい順。人の組が無いときは件名からの推定（attach.contact）
  const cm = new Map();
  for (const x of arr(parts.pairs)) { const k = String(x.person || "").trim(); if (!k) continue; const c = cm.get(k) || { name: k, n: 0, last: "" }; c.n += num(x.n); if (String(x.last || "") > c.last) c.last = String(x.last || ""); cm.set(k, c); }
  const contacts = [...cm.values()].sort((a, b) => b.last.localeCompare(a.last));
  if (!contacts.length && at.contact) String(at.contact).split(/[・、,]/).filter(Boolean).slice(0, 3).forEach((k) => contacts.push({ name: k, n: 0, last: "", guess: true }));
  //   最近の接点：同じ日に同じ人が何度も出るので1つに。事業部は短い名前で
  const abbrOf = new Map(people.filter((x) => x.unit && x.abbr).map((x) => [x.unit, x.abbr]));
  const seen = new Set();
  const hist = arr(parts.history).slice().sort((a, b) => `${b.date || ""}${b.time || ""}`.localeCompare(`${a.date || ""}${a.time || ""}`))
    .filter((h) => { const k = `${h.date}|${h.name}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 4).map((h) => ({ date: md(h.date), unit: str(abbrOf.get(h.unit) || h.unit, 40), name: str(h.name, 40) }));
  const inHouse = people.length ? people.slice(0, 3).map((x) => ({ name: str(x.name, 40), unit: str(x.abbr || x.unit, 40), n: num(x.n), last: md(x.last) }))
    : at.top ? [{ name: str(at.top, 40), unit: "", n: 0, last: "", top: true }] : [];
  const rank = at.rank && at.rank !== "—" ? String(at.rank) : "";
  return {
    status, fetchedAt,
    total: p.total != null ? num(p.total) : null,
    units: p.units != null ? num(p.units) : units.length,
    last: md(p.last || hd.last), first: md(hd.first), industry: str(p.industry || hd.industry, 60),
    rank, rankText: { A: "2つ以上の事業部が1年以内に接点", B: "1年以内に接点", C: "1年より前に接点" }[rank] || "",
    contacts: contacts.slice(0, 3).map((c) => ({ name: str(c.name, 40), n: c.n, last: md(c.last), guess: !!c.guess })),
    unitTags: units.slice(0, 6).map((u) => ({ k: str(u.k, 30), full: str(u.full, 60), n: u.n })), unitMore: Math.max(0, units.length - 6),
    people: inHouse, history: hist, deals: dealsOut,
  };
}

export function registerMcNeoen(app, { guard, leadOk, pool = null }) {
  const P = () => pool || dbPool();
  // ---- 架電画面：このリードの会社の NEOEN の接点 ----
  app.get("/api/mccall/leads/:id/neoen", guard(async (req, res) => {
    if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度開いてください。" });
    const id = parseInt(req.params.id, 10);
    const L = (await P().query(`SELECT list_id, company FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!L || !(await leadOk(req, L.list_id, id))) return res.status(404).json({ error: "このリードは見つかりません" });
    const name = String(L.company || "").trim().slice(0, 200);
    if (!name) return res.json({ ok: true, item: null });
    const row = await neoenGet(name);
    //   まとめ読みで数だけある会社は、開いたときに人や履歴の中身を読みにいく（kincall の /api/neoen/company と同じ。前の中身は読み直せるまで出す）
    if (row && row.status === "ok" && row.data && row.data.pick && !(row.data.parts && typeof row.data.parts === "object")) await neoenRequest(name, true).catch(() => {});
    const item = shapeNeoen(row);
    //   まだ読めていない会社は、kincall と同じ「読み込み待ち」に回す（読み終わっている会社は読み直さない＝NEOEN を開いている Chrome の手間を増やさない）
    if (!item) { await neoenRequest(name).catch(() => {}); return res.json({ ok: true, item: null, queued: true }); }
    res.json({ ok: true, item });
  }));
}
