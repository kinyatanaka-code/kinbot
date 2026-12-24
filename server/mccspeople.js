// CS管理：先方の採用担当の交代（2026-12-24 福井さん「CS更新管理の画面で、担当変更、採用担当外れたなどに対応できるようにして」）
//   採用担当が変わったまま気づかないと、前の人にかけ続けてしまい、受失注項目の「担当者変更」で失注する元になる。
//   だから「だれが外れたか・なぜ・後任はだれか（まだ分からないか）」を残し、更新管理の表に印を出す。
//   SF の取引先責任者は書きかえない（電話番号の追加と同じ。ほかの部署も使う SF の人を、ここから勝手に作り替えないため）。
//   SF の人は、印を付けたとき（外れた・今の担当にした）だけ sfid 付きの行を持つ。新しい人は sfid が空の行。
//   行は消さない。まちがいは「戻す」「外す」で印を変える（status：active＝いる・left＝担当を外れた・void＝まちがいで足した）。
export const LEFT_REASONS = ["異動", "退職", "担当替え", "休職・産休など", "理由は不明"];
export const CHANGED_DAYS = 180;   // 「担当変更」の印を出しておく日数（更新の話が一巡するまで。ずっと出すと印の意味が薄れる）

const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_people (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, sfid TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, dept TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
     phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', main BOOLEAN NOT NULL DEFAULT false, main_at TIMESTAMPTZ, reason TEXT NOT NULL DEFAULT '', left_at TIMESTAMPTZ,
     by_email TEXT NOT NULL DEFAULT '', by_user TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS mc_cs_people_aid ON mc_cs_people (aid)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mc_cs_people_sf ON mc_cs_people (aid, sfid) WHERE sfid <> ''`,
];
const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
export const nameKey = (s) => String(s || "").normalize("NFKC").replace(/[\s・.,，、()（）]/g, "").replace(/(さん|様|さま|殿)$/, "").toLowerCase();

// 会社ごとの今の状態。vacant＝担当が外れて後任が分かっていない／changed＝新しい担当に変わって間もない
export function picStates(rows, now = Date.now()) {
  const by = new Map();
  for (const r of rows || []) {
    if (r.status === "void") continue;
    const s = by.get(r.aid) || { left: null, main: null }; by.set(r.aid, s);
    if (r.status === "left") { if (!s.left || new Date(r.left_at) > new Date(s.left.left_at)) s.left = r; }
    else if (r.main) s.main = r;
  }
  const out = new Map();
  for (const [aid, s] of by) {
    if (s.main) {
      const recent = s.main.main_at && now - new Date(s.main.main_at).getTime() < CHANGED_DAYS * 864e5;
      if (recent) out.set(aid, { k: "changed", name: s.main.name, from: (s.left && s.left.name) || "", reason: (s.left && s.left.reason) || "", at: s.main.main_at });
    } else if (s.left) out.set(aid, { k: "vacant", name: "", from: s.left.name, reason: s.left.reason || "", at: s.left.left_at });
  }
  return out;
}

const SFID = /^003[0-9A-Za-z]{12}([0-9A-Za-z]{3})?$/;
// 画面から届いた人。ref は「SF の人の ID」か「s:ここの番号」
function cleanRef(x) {
  x = x || {}; const ref = String(x.ref || "");
  if (SFID.test(ref)) { const name = line(x.name, 60); return name ? { sfid: ref.slice(0, 15), name } : null; }
  const m = ref.match(/^s:(\d{1,15})$/); return m ? { id: Number(m[1]) } : null;
}
// next：new＝新しい人を入れる／pick＝もう出ている人／unknown＝まだ分からない
export function cleanChange(b, telText = (v) => line(v, 30)) {
  b = b || {};
  const v = { from: null, reason: "", next: String(b.next || ""), to: null, person: null, memo: line(b.memo, 500) };
  if (!["new", "pick", "unknown"].includes(v.next)) return { error: "後任を選んでください（分からないときは「まだ分からない」）。" };
  const f = b.from || {};
  if (f.ref === "name") { const name = line(f.name, 60); if (!name) return { error: "外れた人の名前を入れてください。" }; v.from = { name }; }
  else if (f.ref) { v.from = cleanRef(f); if (!v.from) return { error: "外れた人を選び直してください。" }; }
  if (!v.from && v.next === "unknown") return { error: "外れた人を選んでください。" };
  if (v.from) { v.reason = LEFT_REASONS.includes(b.reason) ? b.reason : LEFT_REASONS[LEFT_REASONS.length - 1]; }
  if (v.next === "pick") {
    v.to = cleanRef(b.to); if (!v.to) return { error: "後任の人を選んでください。" };
    if (v.from && ((v.to.sfid && v.to.sfid === v.from.sfid) || (v.to.id && v.to.id === v.from.id))) return { error: "外れた人と後任が同じ人になっています。" };
  }
  if (v.next === "new") {
    const p = b.person || {}; const name = line(p.name, 60);
    if (!name) return { error: "新しい担当の名前を入れてください。" };
    const phone = p.phone ? telText(p.phone) : "";
    if (phone && (!/^\+?[0-9-]+$/.test(phone) || phone.replace(/\D/g, "").length < 9 || phone.replace(/\D/g, "").length > 13)) return { error: "電話番号の桁数が合いません。市外局番から入れてください（例：03-1234-5678）。" };
    const email = line(p.email, 120).normalize("NFKC");
    if (email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return { error: "メールアドレスの形が正しくありません。" };
    if (v.from && v.from.name && nameKey(v.from.name) === nameKey(name)) return { error: "外れた人と新しい担当が同じ名前になっています。" };
    v.person = { name, dept: line(p.dept, 60), title: line(p.title, 60), phone, email };
  }
  return { v };
}

const SEL = `SELECT id, aid, sfid, name, dept, title, phone, email, status, main, main_at, reason, left_at, by_user, by_email, at FROM mc_cs_people`;

export function registerMcCsPeople(app, deps) {
  const { P, guard, who, acctOf, hist, touch, isAdmin, telText } = deps;
  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  const listOf = async (aid) => { await ready(); return (await P().query(SEL + ` WHERE aid=$1 AND status <> 'void' ORDER BY main DESC, id LIMIT 60`, [aid])).rows; };
  const states = async () => { await ready(); return picStates((await P().query(`SELECT aid, name, status, main, main_at, reason, left_at FROM mc_cs_people WHERE status <> 'void'`)).rows); };
  const answer = async (res, aid) => { touch(); const people = await listOf(aid); res.json({ ok: true, people, pic: picStates(people).get(aid) || null }); };
  const gone = (res) => res.status(404).json({ error: "その人は見つかりませんでした（ほかの人が直したかもしれません）。画面を読み直してください。" });

  // 担当が変わった・外れた
  app.post("/api/mochica/cs/people/:aid/change", guard(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const { v, error } = cleanChange(req.body, telText);
    if (error) return res.status(400).json({ error });
    const aid = acct.aid, cur = await listOf(aid);
    if (cur.length >= 50) return res.status(400).json({ error: "1社に入れられる人は50人までです。" });
    const find = (x) => (x.id ? cur.find((p) => Number(p.id) === x.id) : x.sfid ? cur.find((p) => p.sfid === x.sfid) : null);
    // 書く前に、相手がいるか・もう外れていないかをすべて確かめる（半分だけ書かれた状態を作らないため）
    const from = v.from ? find(v.from) || (v.from.name && !v.from.sfid ? cur.find((p) => p.status === "active" && nameKey(p.name) === nameKey(v.from.name)) : null) : null;
    if (v.from && v.from.id && !from) return gone(res);
    if (from && from.status === "left") return res.status(409).json({ error: `${from.name} さんは、もう「担当を外れた」になっています。画面を読み直してください。` });
    const to = v.to ? find(v.to) : null;
    if (v.to && v.to.id && !to) return gone(res);
    if (v.person && cur.some((p) => p.status === "active" && p !== from && nameKey(p.name) === nameKey(v.person.name))) return res.status(409).json({ error: `${v.person.name} さんはもう入っています。後任の「もう出ている人」から選んでください。` });
    const by = await who(req), em = String(req.user).toLowerCase(), run = (q, a) => P().query(q, a);
    const fromName = v.from ? (from && from.name) || v.from.name : "";
    const toName = v.person ? v.person.name : v.to ? (to && to.name) || v.to.name : "";

    if (v.from) {
      if (from) await run(`UPDATE mc_cs_people SET status='left', main=false, reason=$2, left_at=now(), by_user=$3, by_email=$4, updated_at=now() WHERE id=$1`, [from.id, v.reason, by, em]);
      else await run(`INSERT INTO mc_cs_people (aid, sfid, name, status, reason, left_at, by_user, by_email) VALUES ($1,$2,$3,'left',$4,now(),$5,$6)
        ON CONFLICT (aid, sfid) WHERE sfid <> '' DO UPDATE SET status='left', main=false, reason=EXCLUDED.reason, left_at=now(), by_user=EXCLUDED.by_user, by_email=EXCLUDED.by_email, updated_at=now()`, [aid, v.from.sfid || "", v.from.name, v.reason, by, em]);
    }
    if (v.next !== "unknown") {
      await run(`UPDATE mc_cs_people SET main=false, updated_at=now() WHERE aid=$1 AND main`, [aid]);
      if (to) await run(`UPDATE mc_cs_people SET status='active', main=true, main_at=now(), reason='', left_at=NULL, by_user=$2, by_email=$3, updated_at=now() WHERE id=$1`, [to.id, by, em]);
      else {
        const p = v.person || { name: v.to.name, dept: "", title: "", phone: "", email: "" };
        await run(`INSERT INTO mc_cs_people (aid, sfid, name, dept, title, phone, email, main, main_at, by_user, by_email) VALUES ($1,$2,$3,$4,$5,$6,$7,true,now(),$8,$9)
          ON CONFLICT (aid, sfid) WHERE sfid <> '' DO UPDATE SET status='active', main=true, main_at=now(), reason='', left_at=NULL, by_user=EXCLUDED.by_user, by_email=EXCLUDED.by_email, updated_at=now()`,
          [aid, v.to ? v.to.sfid : "", p.name, p.dept, p.title, p.phone, p.email, by, em]);
      }
    }
    await hist(aid, by, "edit", `採用担当：${v.from ? `${fromName} さんが外れた（${v.reason}）` : ""}${v.from ? "／" : ""}${toName ? `今の担当は ${toName} さん` : "後任はまだ分からない"}${v.memo ? `\n${v.memo}` : ""}`).catch(() => {});
    await answer(res, aid);
  }));

  // まちがいを直す：外れた人を戻す（back）／ここで足した人を外す（remove。足した本人か管理者だけ）
  app.post("/api/mochica/cs/people/:id/:act", guard(async (req, res) => {
    const id = Number(req.params.id), act = String(req.params.act || "");
    if (!["back", "remove"].includes(act)) return res.status(404).json({ error: "その操作はありません。" });
    await ready();
    const row = Number.isSafeInteger(id) && id > 0 ? (await P().query(SEL + ` WHERE id=$1 AND status <> 'void'`, [id])).rows[0] : null;
    if (!row || !(await acctOf(req, row.aid))) return gone(res);
    const by = await who(req);
    if (act === "back") {
      if (row.status !== "left") return res.status(409).json({ error: "その人は、もう担当に戻っています。画面を読み直してください。" });
      await P().query(`UPDATE mc_cs_people SET status='active', reason='', left_at=NULL, updated_at=now() WHERE id=$1`, [id]);
    } else {
      if (row.sfid) return res.status(400).json({ error: "SF にいる人は、ここからは外せません。「担当が変わった・外れた」を使ってください。" });
      if (row.by_email !== String(req.user).toLowerCase() && !isAdmin(req)) return res.status(403).json({ error: "足した人を外せるのは、足した本人か管理者だけです。" });
      await P().query(`UPDATE mc_cs_people SET status='void', main=false, updated_at=now() WHERE id=$1`, [id]);
    }
    await hist(row.aid, by, "edit", act === "back" ? `採用担当：${row.name} さんの「外れた」を取り消した` : `採用担当：足した ${row.name} さんを外した`).catch(() => {});
    await answer(res, row.aid);
  }));
  return { listOf, states };
}
