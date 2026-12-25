// メール一斉配信の送り先を作るとき、SF のリード・取引先責任者の「最新のメールアドレス」と「メール配信を断っている印」を読む（2026-12-26 福井さん）
//
// なぜ作ったか：
//   送り先のアドレスは、kinbot が持っている値（ヒアリング・手で直した値・取り込み元のデータ）から作っていた。SF 側で先に直された
//   新しいアドレスや、SF で配信を断られている人（HasOptedOutOfEmail）が見えないまま送ってしまうのを防ぐ。
//
// 決まり：
//   ・SF は読むだけ。書き込まない。salesforce.js は変えず、すでにある sfQueryAll・describeObject をそのまま使う。
//   ・まとめて問い合わせる（リード 150 件で 1 回、コンバート済みのリードの取引先責任者を 150 件で 1 回）。1つの配信 1,000 社なら約 14 回。
//     同じ人は 10 分とっておくので、送る直前の確かめで 1 件ずつ問い合わせ直さない（送り始めに配信ぶんをまとめて先読みする）。
//   ・kinbot と SF のアドレスが違うときは、画面に両方を出す。既定は「SF の更新日が新しいほう」。kinbot 側の日付は、手で直した値ならその日時（info.at）、
//     取り込んだだけの値なら取り込んだ日時（リードを作った日時）。日付が分からなければ SF を使う。
//   ・SF が断りの印を付けている人（リード・コンバート先の取引先責任者のどちらか）は、送り先から外す（こちらの配信停止の台帳には書かない）。
import { isAddr, isOwnAddr, normAddr } from "./mcbulkcore.js";

export const SF_LEAD_ID = /^00Q[0-9A-Za-z]{12,15}$/;
const CHUNK = 150, TTL_MS = 10 * 60e3, DESC_TTL_MS = 6 * 3600e3;
const inList = (ids) => ids.map((i) => `'${String(i).replace(/[^0-9A-Za-z]/g, "")}'`).join(",");
const okAddr = (a) => isAddr(a) && !isOwnAddr(a);

// 送り先の候補の並びを決める（DB にも SF にも触れない。試験しやすいように分けてある）
//   kb：kinbot が持っているアドレス（先が優先）[{ addr, src }]、kbAt：kinbot 側の日付、sf：{ ok, email, optedOut, modAt } か null
//   戻り：{ order（試す順）, pick（'sf'|'kinbot'|''）, differs, sfOptedOut, sfChecked, sfAt, sfAddr, kbAddr }
export function pickMail({ kb = [], kbAt = null, sf = null } = {}) {
  const kbs = kb.filter((m) => okAddr(m.addr)); const kbAddr = kbs[0] ? normAddr(kbs[0].addr) : "";
  const sfChecked = !!(sf && sf.ok); const sfAddr = sfChecked && okAddr(sf.email) ? normAddr(sf.email) : "";
  const sfAt = sfChecked && sf.modAt ? new Date(sf.modAt) : null;
  const kbT = kbAt ? new Date(kbAt).getTime() : NaN;
  const differs = !!(kbAddr && sfAddr && kbAddr !== sfAddr);
  // 違うときは SF の更新日が新しいほう（kinbot の日付が分からなければ SF）。同じ・片方だけのときは、ある側
  const sfWins = !kbAddr ? !!sfAddr : !sfAddr ? false : (differs ? (!Number.isFinite(kbT) || !sfAt || sfAt.getTime() > kbT) : false);
  const first = sfWins ? { addr: sfAddr, src: "sf" } : kbAddr ? { addr: kbAddr, src: "kinbot" } : null;
  const order = []; const seen = new Set();
  const add = (addr, src) => { const k = normAddr(addr); if (!k || seen.has(k)) return; seen.add(k); order.push({ addr: k, src }); };
  if (first) add(first.addr, first.src);
  if (sfAddr) add(sfAddr, "sf");
  for (const m of kbs) add(m.addr, "kinbot");
  return { order, pick: first ? first.src : "", differs, sfOptedOut: sfChecked && sf.optedOut === true, sfChecked, sfAt: sfAt && !Number.isNaN(sfAt.getTime()) ? sfAt : null, sfAddr, kbAddr };
}

// SF を読む入口。deps：{ sfQueryAll(owner, soql, max), describeObject(owner, name), ownerOf(userEmail) }
export function makeSfMails({ sfQueryAll, describeObject, ownerOf, now = () => Date.now() }) {
  const cache = new Map();   // SF のリード Id → { at, v }
  const desc = new Map();    // "Lead"/"Contact" → { at, ok }
  async function optVisible(owner, obj) {
    const c = desc.get(obj); if (c && now() - c.at < DESC_TTL_MS) return c.ok;
    const d = await describeObject(owner, obj);
    const ok = ((d && d.fields) || []).some((f) => f.name === "HasOptedOutOfEmail"); desc.set(obj, { at: now(), ok }); return ok;
  }
  // rows（mc_call_leads の行）→ Map(リードの番号 → { ok, email, optedOut, modAt, optKnown, from } か { ok:false, err })。map.calls に SF の呼び出し回数
  async function lookup(rows, user) {
    const out = new Map(); out.calls = 0; out.failed = 0;
    const want = rows.filter((r) => SF_LEAD_ID.test(String(r.sf_lead_id || "")));
    const need = []; const byLead = new Map();
    for (const r of want) {
      const c = cache.get(r.sf_lead_id);
      if (c && now() - c.at < TTL_MS) { out.set(r.id, c.v); continue; }
      if (!byLead.has(r.sf_lead_id)) { byLead.set(r.sf_lead_id, []); need.push(r.sf_lead_id); }
      byLead.get(r.sf_lead_id).push(r.id);
    }
    if (!need.length) return out;
    let owner; try { owner = await ownerOf(user); if (!owner) throw new Error("SF の連携がありません"); } catch (e) { for (const id of need) for (const rid of byLead.get(id)) out.set(rid, { ok: false, err: String(e.message || e).slice(0, 100) }); out.failed = need.length; return out; }
    let leadOpt = true, conOpt = true;
    try { leadOpt = await optVisible(owner, "Lead"); conOpt = await optVisible(owner, "Contact"); out.calls += 2; } catch { /* 項目の見え方が読めなくても、メールの比べは続ける（断りの印が見えるかは「準備」の欄で出す） */ }
    for (let i = 0; i < need.length; i += CHUNK) {
      const ids = need.slice(i, i + CHUNK); let leads = [];
      try { out.calls++; leads = (await sfQueryAll(owner, `SELECT Id, Email, ${leadOpt ? "HasOptedOutOfEmail, " : ""}IsConverted, ConvertedContactId, LastModifiedDate FROM Lead WHERE Id IN (${inList(ids)})`, CHUNK + 10)) || []; }
      catch (e) { for (const id of ids) for (const rid of byLead.get(id)) out.set(rid, { ok: false, err: String(e.message || e).slice(0, 100) }); out.failed += ids.length; continue; }
      const cons = [...new Set(leads.map((l) => l.ConvertedContactId).filter((x) => /^003[0-9A-Za-z]{12,15}$/.test(String(x || ""))))]; const conBy = new Map(); let conErr = "";
      if (cons.length) { try { out.calls++; for (const c of (await sfQueryAll(owner, `SELECT Id, Email, ${conOpt ? "HasOptedOutOfEmail, " : ""}LastModifiedDate FROM Contact WHERE Id IN (${inList(cons)})`, CHUNK + 10)) || []) conBy.set(c.Id, c); } catch (e) { conErr = String(e.message || e).slice(0, 100); } }
      const byId = new Map(leads.map((l) => [String(l.Id), l]));
      for (const id of ids) {
        const l = byId.get(id) || [...byId.values()].find((x) => String(x.Id).slice(0, 15) === String(id).slice(0, 15));
        let v;
        if (!l) v = { ok: false, err: "SF にこのリードが見つかりません" };
        else if (l.ConvertedContactId && conErr) v = { ok: false, err: conErr };   // コンバート済みなのに取引先責任者が読めないときは、断りの印を確かめられていない
        else {
          const c = l.ConvertedContactId ? conBy.get(l.ConvertedContactId) : null;
          // コンバート済みなら、いま生きているのは取引先責任者。アドレスはそちらを優先し、断りの印はどちらかにあれば断りとみなす
          const src = c && c.Email ? c : l;
          v = { ok: true, email: src.Email || "", modAt: src.LastModifiedDate || l.LastModifiedDate || null, optedOut: l.HasOptedOutOfEmail === true || (c && c.HasOptedOutOfEmail === true), optKnown: leadOpt && (!c || conOpt), from: c && c.Email ? "取引先責任者" : "リード" };
        }
        if (v.ok) cache.set(id, { at: now(), v });
        for (const rid of byLead.get(id)) out.set(rid, v);
        if (!v.ok) out.failed++;
      }
    }
    return out;
  }
  // 準備の画面に出す：SF につながるか・断りの印の項目が見えるか（値は出さない）
  async function status(user) {
    try { const owner = await ownerOf(user); if (!owner) return { connected: false }; const [l, c] = [await optVisible(owner, "Lead"), await optVisible(owner, "Contact")]; return { connected: true, leadOpt: l, contactOpt: c }; }
    catch (e) { return { connected: false, err: String(e.message || e).slice(0, 80) }; }
  }
  return { lookup, status, forget: () => cache.clear() };
}
