// MOCHICALL のリードと SF のリード・取引先の結びつきの修復（2026-12-01 福井さん・第3段「SF の紐づけの修復」）
//
// なぜ作ったか：
//   MOCHICALL のリードは sf_lead_id（SF のリード）・sf_acct_id（取引先だけに当たったとき）で SF とつながっていて、架電の結果は
//   そのリードの活動として SF に書く。ところが、SF でリードが消された・まとめられた（夜の読み直しで「SF に無い」）、
//   別の会社のリードに結びついている（会社名も電話も合わない）、DOC など Mochica 以外のリードに結びついている、
//   2つの MOCHICALL のリードが同じ SF のリードに結びついている、結びついていないのに SF に同じ会社のリードがある、
//   といった「切れている・ずれている・重複している」ものが混ざっていた。書けない・別の会社に履歴が付く原因になる。
//
// 決まり（作り方をそろえる）：
//   SF の会社の探し方・結びつける相手の決め方は、SF にリードを作る区画（11/29・server/mcsfsync.js launchPlan）と同じ
//   索引（sfIndex：SF の「Mochica（リード）」と取引先）と照合（mcmql.js matchLead：電話の末尾10けた・会社名の正規化）を使う。
//   架電画面の「SF にリードを作る」（11/24）と同じく、コンバート済み・アプローチ禁止の SF のリードには結びつけない。
//   新しく SF にリードを作るのはここではしない（作る・作らないは立ち上げの区画で、同じ決まりで決める）。
//
// 自動で直すもの（迷わないもの）：
//   ・ID の形がおかしい（取引先の ID が入っている → 取引先の欄へ移す／ID でない値 → 外す）
//   ・SF に無い・会社が合わないリードに結びついていて、電話と会社名の両方が同じ SF の Mochica リードが1つに決まる → そちらへ付け替える
//   ・結びついていない（または取引先だけ）で、電話と会社名の両方が同じ SF の Mochica リードがある → 結びつける
// 管理者が1件ずつ選ぶもの（迷うもの）：会社名だけ同じ・候補なし・Mochica 以外のリード・同じ SF のリードに2社以上。
//   選べるのは「候補に付け替える」「外す（立ち上げの対象に戻す）」「このままでよい」「重複として止める（あとから入った方）」。
//   「このままでよい」は覚えて（mc_sf_link_ok）、結びつきが変わるまで出さない。
// 直したものは1件ずつ控え（mc_sf_link_fix）に前の値を残し、回ごとに元に戻せる（そのあと人が変えたものは戻さない）。
// 既存のデータは消さない（mc_call_leads の結びつきの列を書き換えるだけ。架電の記録・SF の活動はそのまま）。
// SF は読むだけ（索引は立ち上げの区画と共有して6時間持つ。押したときだけ作る）。自動で回る処理は足していない。AI は使わない。
import { nightDeny } from "./mcnight.js";
import { dbPool, approachKeys, loadApproachBans, approachBanHitLeadSync } from "./db.js";
import { loadBanOk, banLeft } from "./mcbanok.js";   // 人が確かめて「禁止ではない」とした会社は止めない（2026-12-08・MOCHICALL と同じ）
import { sfQuery } from "./salesforce.js";
import { sfIndex, refreshSfx, computeMql } from "./mcsfsync.js";
import { matchLead, phoneCands } from "./mcmql.js";
import { rowOfLead, lazySql } from "./mcrowlink.js";   // リードと行の結び方の入口（前は SQL に直書き）
import { refreshXd } from "./mcxdata.js";
import { resolveConverted } from "./mcsfconv.js";   // コンバート済みのリードの付け替え先を決める（無ければ作る）。架電の記録と同じ決まり（2026-12-21）

const P = () => dbPool();
const SF_ID = /^00Q[0-9A-Za-z]{12,15}$/;
const ACCT_ID = /^001[0-9A-Za-z]{12,15}$/;
const k15 = (v) => String(v || "").slice(0, 15);
const STRONG = "電話と会社名が同じ SF のリード";
const RECREATE_MAX = 200;

export const LINK_KIND = {
  bad_id: "ID の形がおかしい",
  missing: "SF に無いリードに結びついている（消された・まとめられた）",
  mismatch: "会社名も電話も合わない SF のリードに結びついている",
  other_rt: "Mochica 以外の SF のリードに結びついている",
  dup: "2社以上が同じ SF のリードに結びついている",
  unlinked: "結びついていないが、SF に同じ会社のリードがある",
  acct_only: "取引先だけに結びついているが、SF に同じ会社のリードがある",
  converted: "コンバート済みの SF のリードに結びついている（商談は終わっている）",
};

let _ready = null;
export function ensureLinkFix() {
  if (!_ready) _ready = (async () => {
    await P().query(`CREATE TABLE IF NOT EXISTS mc_sf_link_runs (id SERIAL PRIMARY KEY, by_user TEXT, how TEXT, n INT DEFAULT 0, at TIMESTAMPTZ DEFAULT now(), undone_at TIMESTAMPTZ)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_sf_link_fix (id SERIAL PRIMARY KEY, run_id INT, lead_id INT, kind TEXT, action TEXT,
      old_lead TEXT, old_acct TEXT, old_dup INT, new_lead TEXT, new_acct TEXT, new_dup INT, why TEXT, undone BOOLEAN DEFAULT false, at TIMESTAMPTZ DEFAULT now())`);
    await P().query(`CREATE INDEX IF NOT EXISTS mc_sf_link_fix_run ON mc_sf_link_fix (run_id)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_sf_link_ok (lead_id INT PRIMARY KEY, sig TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// 会社名・電話の鍵が1つでも同じか（禁止名簿・立ち上げと同じ鍵）
function keysOf(phones, company) { const s = new Set(); for (const ph of phones && phones.length ? phones : [""]) for (const k of approachKeys(ph, company)) s.add(k); return s; }
export function sameCompany(a, b) { const ka = keysOf(a.phones, a.company); for (const k of keysOf(b.phones, b.company)) if (ka.has(k)) return true; return false; }

// 1件の判定（純粋な関数）。t：{ company, phones, banned, sf_lead_id, sf_acct_id, missing }。idx：sfIndex の答え。byId：索引の SF の Id（15けた）→ 行
//   返すのは null（問題なし）か { kind, auto, action, to, why, cur, hit }
export function judgeLink(t, idx, byId) {
  const cur = String(t.sf_lead_id || "").trim();
  const m = matchLead({ company: t.company, phones: t.phones, banned: t.banned }, idx.index, approachKeys);
  const usable = (h) => h && h.type === "lead" && !h.conv && !(h.ban && !/^(なし|無し|解除)$/.test(String(h.ban).trim()));
  const strong = m.action === "link" && m.why === STRONG && usable(m.hit) ? m.hit : null;
  const cand = m.action === "link" && usable(m.hit) ? m.hit : null;
  const hit = (h) => (h ? { id: h.id, company: h.company, phones: h.phones || [], conv: !!h.conv, ban: h.ban || "" } : null);
  if (cur) {
    if (!SF_ID.test(cur)) {
      if (ACCT_ID.test(cur)) return { kind: "bad_id", auto: true, action: "fixid", acct: t.sf_acct_id ? null : cur, why: "リードの欄に取引先の ID が入っている（取引先の欄へ移す）", cur };
      return { kind: "bad_id", auto: true, action: "fixid", why: `SF のリードの ID ではない値「${cur.slice(0, 30)}」（外す）`, cur };
    }
    const rec = byId.get(k15(cur));
    // コンバート済みのリード（2026-12-21 福井さん「SF に紐づくリードは SF のリードにだけ」）。SF はコンバート済みのリードに活動を付けさせないので、
    //   前は架電の活動がコンバート先の商談に付いていた。商談が終わっている（受注・失注）ものだけ直す（進行中の商談は商談に付けたままにする）。
    //   電話と会社名が同じコンバートしていないリードがあれば付け替え、無ければ作る（recreate：直すときに SF で探し直し、無ければ作る）。
    //   架電が終わったリード（done）は、新しくリードを作らない（かけないリードのために SF のリードを増やさない）。付け替え先があるときだけ直す
    if (rec && rec.type === "lead" && rec.conv) {
      if (t.convOpen !== false) return null;   // 商談が進行中か、まだ商談の状態を読めていない
      if (t.banned) return { kind: "converted", auto: false, action: "", why: "コンバート済みのリード。アプローチ禁止の会社なので付け替え先を作らない（SF で確かめてください）", cur };
      if (strong && k15(strong.id) !== k15(cur)) return { kind: "converted", auto: true, action: "relink", to: strong.id, why: `コンバート済みのリード。電話と会社名が同じコンバートしていない「${strong.company}」へ付け替える`, cur, hit: hit(strong) };
      return { kind: "converted", auto: !t.done, action: "recreate", why: t.done ? "コンバート済みのリード（架電は終わっている）。直すなら SF で同じ会社のリードを探し、無ければ作る" : "コンバート済みのリード。SF で同じ会社のコンバートしていないリードを探して付け替え、無ければ新しく作る", cur, hit: cand ? hit(cand) : null };
    }
    if (rec && rec.type === "lead") {
      if (sameCompany({ phones: t.phones, company: t.company }, rec)) return null;
      if (strong && k15(strong.id) !== k15(cur)) return { kind: "mismatch", auto: true, action: "relink", to: strong.id, why: `結びついている SF のリードは「${rec.company}」。電話と会社名が同じ「${strong.company}」へ付け替える`, cur, hit: hit(strong), now: hit(rec) };
      return { kind: "mismatch", auto: false, action: cand && k15(cand.id) !== k15(cur) ? "relink" : "", to: cand && k15(cand.id) !== k15(cur) ? cand.id : "", why: `結びついている SF のリードは「${rec.company}」（会社名も電話も合わない）`, cur, hit: hit(cand && k15(cand.id) !== k15(cur) ? cand : null), now: hit(rec) };
    }
    if (t.missing) {
      if (strong) return { kind: "missing", auto: true, action: "relink", to: strong.id, why: `SF に無いリード（消された・まとめられた）。電話と会社名が同じ「${strong.company}」へ付け替える`, cur, hit: hit(strong) };
      return { kind: "missing", auto: false, action: cand ? "relink" : "unlink", to: cand ? cand.id : "", why: cand ? `SF に無いリード。会社名が同じ「${cand.company}」が候補（電話は違う）` : "SF に無いリード。同じ会社の SF の Mochica リードは見つからない（外すと立ち上げの対象に戻る）", cur, hit: hit(cand) };
    }
    // 索引（Mochica のリード）に無いが、夜の読み直しでは SF にある＝Mochica 以外のレコードタイプ（DOC など）
    if (t.sfxRead) return { kind: "other_rt", auto: false, action: cand ? "relink" : "", to: cand ? cand.id : "", why: cand ? `Mochica 以外の SF のリード。同じ会社の Mochica リード「${cand.company}」が候補` : "Mochica 以外の SF のリード（DOC など）。同じ会社の Mochica リードは見つからない", cur, hit: hit(cand) };
    return null;   // まだ読んでいない（夜の読み直しの後に分かる）
  }
  if (strong) return { kind: t.sf_acct_id ? "acct_only" : "unlinked", auto: true, action: "link", to: strong.id, why: `電話と会社名が同じ SF のリード「${strong.company}」に結びつける`, cur: "", hit: hit(strong) };
  if (cand && !t.sf_acct_id) return { kind: "unlinked", auto: false, action: "link", to: cand.id, why: `会社名が同じ SF のリード「${cand.company}」が候補（電話は違う・SF に無い）`, cur: "", hit: hit(cand) };
  return null;   // SF に同じ会社が無い・取引先だけ → SF にリードを作る区画（立ち上げ）で扱う
}

// ---- 調べる ----
const BJOIN = lazySql(() => `LEFT JOIN mochica_bales_rows b ON ${rowOfLead("c", "b")}`);
async function leadRows(leadIds) {
  //   顧客リスト（CS）の会社は SF の取引先につないであるので、昔のリードに結びつけ直さない（結びつくと商談の立ち上げに回るため。2026-12-01）
  const p = []; const w = ["c.dup_of IS NULL", "NOT l.closed", "c.src <> 'cust'"];
  if (leadIds) { p.push(leadIds); w.push(`c.id = ANY($1::int[])`); }
  const sel = `SELECT c.id, c.company, c.phone, c.info, c.gate, c.data, c.src, c.done, c.sf_lead_id, c.sf_acct_id, (c.sfx ? '_missing') AS missing, (c.sfx IS NOT NULL AND NOT (c.sfx ? '_missing')) AS sfx_read, l.name AS list, ok.sig AS ok_sig`;
  const from = `FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id LEFT JOIN mc_sf_link_ok ok ON ok.lead_id = c.id`;
  try { return (await P().query(`${sel}, b.data AS b_data ${from} ${BJOIN} WHERE ${w.join(" AND ")} ORDER BY c.id`, p)).rows; }
  catch (e) { if (!/mochica_bales_rows/.test(String(e.message))) throw e; return (await P().query(`${sel}, NULL::jsonb AS b_data ${from} WHERE ${w.join(" AND ")} ORDER BY c.id`, p)).rows; }
}
let _idxFn = sfIndex, _q = sfQuery, _resolve = resolveConverted;
// コンバート済みのリードに結びついたものだけ、コンバート先の商談が進行中かを SF で読む（200件ずつ）。
//   返すのは Id（15けた）→ true（進行中）/ false（終わった・商談なし）。読めなかったものは入れない（＝直さない）
async function convOpenMap(owner, rows, byId) {
  const ids = [...new Set(rows.map((r) => String(r.sf_lead_id || "")).filter((v) => SF_ID.test(v) && (byId.get(k15(v)) || {}).conv).map((v) => v.slice(0, 18)))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    try {
      for (const x of (await _q(owner, `SELECT Id, ConvertedOpportunityId, ConvertedOpportunity.IsClosed FROM Lead WHERE Id IN (${part.map((v) => `'${v}'`).join(",")})`)).records || [])
        out.set(k15(x.Id), !!x.ConvertedOpportunityId && !(x.ConvertedOpportunity && x.ConvertedOpportunity.IsClosed));
    } catch (e) { console.warn("[mc-linkfix] コンバート先の商談の状態を読めませんでした（その分は直しません）", e.message); }
  }
  return out;
}
export async function scanLinks(owner, { fresh = false, leadIds = null } = {}) {
  await ensureLinkFix();
  const t0 = Date.now();
  const idx = await _idxFn(owner, { fresh });
  const byId = new Map(idx.recs.map((r) => [k15(r.id), r]));
  await loadApproachBans().catch(() => {});
  await loadBanOk().catch(() => {});
  const rows = await leadRows(leadIds);
  const convOpen = await convOpenMap(owner, rows, byId);
  const items = []; const groups = new Map();
  for (const r of rows) {
    const data = r.src === "bales" ? (r.b_data || r.data || {}) : (r.data || {});
    const phones = phoneCands({ phone: r.phone, data, gate: r.gate, info: r.info });
    const bh = approachBanHitLeadSync({ company: r.company, phone: r.phone, info: r.info }, phones);
    const banned = !!banLeft({ company: r.company, phone: r.phone }, bh, phones);
    const x = judgeLink({ company: r.company, phones, banned, sf_lead_id: r.sf_lead_id, sf_acct_id: r.sf_acct_id, missing: !!r.missing, sfxRead: !!r.sfx_read,
      done: !!r.done, convOpen: convOpen.get(k15(r.sf_lead_id)) }, idx, byId);
    if (SF_ID.test(String(r.sf_lead_id || ""))) { const k = k15(r.sf_lead_id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push({ r, phones, bad: !!x }); }
    if (!x) continue;
    if (!x.auto && r.ok_sig != null && r.ok_sig === String(r.sf_lead_id || "")) continue;   // 「このままでよい」にしたもの（結びつきが変わるまで出さない）
    items.push({ id: r.id, company: r.company || "", phone: r.phone || "", list: r.list, done: !!r.done, acctNow: r.sf_acct_id || "", ...x });
  }
  // 同じ SF のリードに2社以上（会社が合わないものは上の「合わない」で扱う。ここでは会社も合っている＝MOCHICALL 側の重複の疑い）
  for (const [k, arr] of groups) {
    const fine = arr.filter((a) => !a.bad); if (fine.length < 2) continue;
    if (fine.every((a) => a.r.ok_sig != null && a.r.ok_sig === String(a.r.sf_lead_id || ""))) continue;
    const keep = fine[0].r;   // いちばん先に入ったもの（id の小さい方）を残す
    for (const a of fine.slice(1)) if (!(a.r.ok_sig != null && a.r.ok_sig === String(a.r.sf_lead_id || ""))) items.push({ id: a.r.id, company: a.r.company || "", phone: a.r.phone || "", list: a.r.list, done: !!a.r.done, acctNow: a.r.sf_acct_id || "",
      kind: "dup", auto: false, action: "dup", keep: keep.id, keepCompany: keep.company || "", keepList: keep.list, cur: a.r.sf_lead_id, why: `「${keep.company}」（リスト「${keep.list}」・#${keep.id}）と同じ SF のリード ${k} に結びついている（MOCHICALL 側の重複の疑い）` });
  }
  const count = {}; for (const x of items) { const k = `${x.kind}:${x.auto ? "auto" : "review"}`; count[k] = (count[k] || 0) + 1; }
  return { at: new Date().toISOString(), ms: Date.now() - t0, leads: rows.length, sf: { leads: idx.leads, accts: idx.accts, indexAt: new Date(idx.at).toISOString() },
    count, auto: items.filter((x) => x.auto).length, review: items.filter((x) => !x.auto).length, items, labels: LINK_KIND };
}

// ---- 直す ----
//   items：[{ id, action, to?, keep?, kind, why, cur(調べたときの sf_lead_id), acctNow(調べたときの sf_acct_id) }]
//   調べたときの値のままのリードだけ書き換える（その間に人や架電画面が結びつけたものは触らない）
export async function applyFixes(items, { by = "", how = "manual", owner = null, verify = null } = {}) {
  await ensureLinkFix();
  const run = (await P().query(`INSERT INTO mc_sf_link_runs (by_user, how) VALUES ($1,$2) RETURNING id`, [by, how])).rows[0].id;
  const out = { run, done: 0, skipped: 0, errors: [], changed: [] }; let recFail = 0, recN = 0;
  for (const it of items) {
    const id = parseInt(it.id, 10); if (!(id > 0)) { out.skipped++; continue; }
    const cur = (await P().query(`SELECT sf_lead_id, sf_acct_id, dup_of FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!cur) { out.skipped++; continue; }
    const same = String(cur.sf_lead_id || "") === String(it.cur || "") && (it.acctNow == null || String(cur.sf_acct_id || "") === String(it.acctNow || ""));
    if (!same) { out.skipped++; if (out.errors.length < 30) out.errors.push(`#${id}：調べたあとに結びつきが変わったので触りませんでした`); continue; }
    let nl = cur.sf_lead_id, na = cur.sf_acct_id, nd = cur.dup_of;
    if (it.action === "ok") {
      await P().query(`INSERT INTO mc_sf_link_ok (lead_id, sig, by_user) VALUES ($1,$2,$3) ON CONFLICT (lead_id) DO UPDATE SET sig=EXCLUDED.sig, by_user=EXCLUDED.by_user, at=now()`, [id, String(cur.sf_lead_id || ""), by]);
      await P().query(`INSERT INTO mc_sf_link_fix (run_id, lead_id, kind, action, old_lead, old_acct, old_dup, new_lead, new_acct, new_dup, why) VALUES ($1,$2,$3,'ok',$4,$5,$6,$4,$5,$6,$7)`, [run, id, it.kind || "", cur.sf_lead_id, cur.sf_acct_id, cur.dup_of, "このままでよい"]);
      out.done++; continue;
    }
    if (it.action === "relink" || it.action === "link") {
      const to = String(it.to || "").replace(/[^0-9A-Za-z]/g, "");
      if (!SF_ID.test(to)) { out.skipped++; out.errors.push(`#${id}：付け替え先が SF のリードの ID ではありません`); continue; }
      if (verify) { const v = await verify(to); if (v) { out.skipped++; if (out.errors.length < 30) out.errors.push(`#${id}：${v}`); continue; } }
      nl = to.slice(0, 18);
    } else if (it.action === "recreate") {
      // コンバート済みのリード：SF で同じ会社のコンバートしていないリードを探し、無ければ作る（架電の記録と同じ決まり・server/mcsfconv.js）
      if (!owner) { out.skipped++; continue; }
      if (recFail >= 5) { out.skipped++; continue; }   // 同じように続けて断られたら、残りも同じなので SF を呼ばない
      //   1回で SF を呼ぶのは 200件まで（押した画面が返事を待ちきれなくならないように）。残りは次に押したときに直す
      if (recN >= RECREATE_MAX) { out.skipped++; out.left = (out.left || 0) + 1; continue; }
      recN++;
      let r;
      try { r = await _resolve(owner, cur.sf_lead_id, { by }); }
      catch (e) { recFail++; out.skipped++; if (out.errors.length < 30) out.errors.push(`#${id}：${String(e.message).slice(0, 200)}`); continue; }
      recFail = 0;
      if (r.how === "open" || r.how === "same") { out.skipped++; if (out.errors.length < 30) out.errors.push(`#${id}：${r.how === "open" ? "商談が進行中なので直しませんでした" : "SF ではコンバートしていませんでした"}`); continue; }
      nl = String(r.id).slice(0, 18); it.why = `${it.why}（${r.how === "created" ? `新しく作った ${nl}` : `既存の ${nl} へ`}）`; if (r.how === "created") out.created = (out.created || 0) + 1;
    } else if (it.action === "unlink") nl = null;
    else if (it.action === "fixid") { if (ACCT_ID.test(String(cur.sf_lead_id || "")) && !cur.sf_acct_id) na = cur.sf_lead_id; nl = null; }
    else if (it.action === "dup") {
      const keep = parseInt(it.keep, 10);
      if (!(keep > 0) || keep === id) { out.skipped++; continue; }
      const k = (await P().query(`SELECT id, dup_of FROM mc_call_leads WHERE id=$1`, [keep])).rows[0];
      if (!k || k.dup_of) { out.skipped++; out.errors.push(`#${id}：残す方（#${keep}）が見つからないか、もう重複として止まっています`); continue; }
      nd = keep;
    } else { out.skipped++; continue; }
    const u = await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2, sf_acct_id=$3, dup_of=$4 WHERE id=$1 AND sf_lead_id IS NOT DISTINCT FROM $5 AND sf_acct_id IS NOT DISTINCT FROM $6 AND dup_of IS NOT DISTINCT FROM $7 RETURNING id`,
      [id, nl, na, nd, cur.sf_lead_id, cur.sf_acct_id, cur.dup_of]);
    if (!u.rowCount) { out.skipped++; continue; }
    await P().query(`INSERT INTO mc_sf_link_fix (run_id, lead_id, kind, action, old_lead, old_acct, old_dup, new_lead, new_acct, new_dup, why) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [run, id, it.kind || "", it.action, cur.sf_lead_id, cur.sf_acct_id, cur.dup_of, nl, na, nd, String(it.why || "").slice(0, 300)]);
    out.done++; if (nl !== cur.sf_lead_id) out.changed.push(id);
  }
  await P().query(`UPDATE mc_sf_link_runs SET n=$2 WHERE id=$1`, [run, out.done]);
  // 結びつけ直したリードの SF の項目・MQL の印・外から足した印を読み直す（立ち上げのあとと同じ。夜を待たない）
  if (out.changed.length && owner) Promise.resolve().then(async () => {
    await refreshSfx(owner, { leadIds: out.changed }).catch(() => {}); await computeMql({ leadIds: out.changed }).catch(() => {}); await refreshXd({ leadIds: out.changed }).catch(() => {});
  }).catch(() => {});
  console.log(`[mc-linkfix] 結びつきを直した run=${run} ${how}：${out.done}件（触らなかった ${out.skipped}件）by ${by}`);
  return out;
}
// 回ごとに元に戻す（そのあと人が変えたものは戻さない）
export async function undoRun(runId, by = "") {
  await ensureLinkFix();
  const rows = (await P().query(`SELECT * FROM mc_sf_link_fix WHERE run_id=$1 AND NOT undone ORDER BY id DESC`, [runId])).rows;
  let ok = 0, skip = 0; const changed = [];
  for (const r of rows) {
    if (r.action === "ok") { await P().query(`DELETE FROM mc_sf_link_ok WHERE lead_id=$1 AND sig IS NOT DISTINCT FROM $2`, [r.lead_id, r.old_lead || ""]); await P().query(`UPDATE mc_sf_link_fix SET undone=true WHERE id=$1`, [r.id]); ok++; continue; }
    const u = await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2, sf_acct_id=$3, dup_of=$4 WHERE id=$1 AND sf_lead_id IS NOT DISTINCT FROM $5 AND sf_acct_id IS NOT DISTINCT FROM $6 AND dup_of IS NOT DISTINCT FROM $7 RETURNING id`,
      [r.lead_id, r.old_lead, r.old_acct, r.old_dup, r.new_lead, r.new_acct, r.new_dup]);
    if (u.rowCount) { ok++; await P().query(`UPDATE mc_sf_link_fix SET undone=true WHERE id=$1`, [r.id]); if (r.old_lead !== r.new_lead) changed.push(r.lead_id); } else skip++;
  }
  await P().query(`UPDATE mc_sf_link_runs SET undone_at=now() WHERE id=$1`, [runId]);
  console.log(`[mc-linkfix] 元に戻した run=${runId}：${ok}件（そのあと変わっていて戻さなかった ${skip}件）by ${by}`);
  return { ok, skip, changed };
}
export async function linkRuns() {
  await ensureLinkFix();
  return (await P().query(`SELECT r.id, r.by_user, r.how, r.n, r.at, r.undone_at, (SELECT count(*) FROM mc_sf_link_fix f WHERE f.run_id=r.id AND NOT f.undone AND f.action <> 'ok')::int AS live
    FROM mc_sf_link_runs r ORDER BY r.id DESC LIMIT 10`)).rows;
}

// ---- 画面（API）。管理者だけ ----
export function registerMcLinkFix(app, { adminOnly, sfActor, me }) {
  let memo = null, busy = null;
  const scan = async (req, fresh) => {
    if (!fresh && memo && Date.now() - memo.t < 10 * 60e3) return memo.v;
    if (busy) return busy;
    busy = (async () => { const v = await scanLinks(await sfActor(req), { fresh }); memo = { t: Date.now(), v }; return v; })().finally(() => { busy = null; });
    return busy;
  };
  const view = (v) => ({ ...v, items: v.items.slice(0, 1500), more: Math.max(0, v.items.length - 1500) });
  // 調べる（SF は読むだけ）。?cached=1 なら10分以内の答えを返す
  app.get("/api/mccall/sf-link", adminOnly(async (req, res) => {
    if (req.query.cached && !memo) return res.json({ ok: true, none: true, runs: await linkRuns() });
    //   調べ直しは SF の索引（数十万件）を読むので、業務時間中は始めない（10分以内の答えがあればそれを返す。force=1 で今すぐ）
    if (!(memo && Date.now() - memo.t < 10 * 60e3 && req.query.fresh !== "1") && !busy && nightDeny(req, res, "SF の紐づけの調べ")) return;
    const v = await scan(req, !req.query.cached && req.query.fresh === "1");
    res.json({ ok: true, ...view(v), runs: await linkRuns() });
  }));
  // 直す：auto=true で自動で直せるものすべて／items で管理者が選んだもの
  app.post("/api/mccall/sf-link/fix", adminOnly(async (req, res) => {
    const b = req.body || {}; const owner = await sfActor(req);
    let items;
    if (b.auto) { if (!(memo && Date.now() - memo.t < 10 * 60e3) && !busy && nightDeny(req, res, "SF の紐づけの修復（自動で直せるものすべて）")) return; const v = await scan(req, false); items = v.items.filter((x) => x.auto); }
    else {
      const v = memo ? memo.v : null; if (!v) return res.status(400).json({ error: "先に「調べる」を押してください" });
      const pick = new Map((Array.isArray(b.items) ? b.items : []).slice(0, 500).map((x) => [parseInt(x.id, 10), x]));
      items = v.items.filter((x) => pick.has(x.id)).map((x) => { const p = pick.get(x.id); return { ...x, action: ["relink", "link", "unlink", "ok", "dup", "fixid", "recreate"].includes(p.action) ? p.action : x.action, to: p.to || x.to }; });
    }
    if (!items.length) return res.json({ ok: true, done: 0, skipped: 0, errors: [] });
    // 管理者が選んだ付け替え先は SF で確かめる（コンバート済み・禁止・Mochica 以外には付けない。1件 SF 1回）
    const verify = b.auto ? null : async (id) => {
      const x = ((await _q(owner, `SELECT Id, IsConverted, Ban_Type__c, RecordType.Name FROM Lead WHERE Id = '${id}'`)).records || [])[0];
      if (!x) return "SF にそのリードが見つかりませんでした";
      if (x.IsConverted) return "そのリードは SF でコンバート済みなので結びつけません";
      if (x.Ban_Type__c && !/^(なし|無し|解除)$/.test(String(x.Ban_Type__c).trim())) return `そのリードはアプローチ禁止（${x.Ban_Type__c}）です`;
      if (!/Mochica/i.test(String((x.RecordType && x.RecordType.Name) || ""))) return "Mochica のリードではないので結びつけません";
      return "";
    };
    const r = await applyFixes(items, { by: me(req), how: b.auto ? "auto" : "manual", owner, verify });
    memo = null;
    res.json({ ok: true, ...r });
  }));
  app.post("/api/mccall/sf-link/undo", adminOnly(async (req, res) => {
    const id = parseInt((req.body || {}).run, 10); if (!(id > 0)) return res.status(400).json({ error: "戻す回を選んでください" });
    const r = await undoRun(id, me(req)); memo = null;
    if (r.changed.length) { const owner = await sfActor(req).catch(() => null); if (owner) refreshSfx(owner, { leadIds: r.changed }).then(() => computeMql({ leadIds: r.changed })).catch(() => {}); }
    res.json({ ok: true, ...r });
  }));
}

export const _test = { setIndex(fn) { _idxFn = fn || sfIndex; }, setQuery(fn) { _q = fn || sfQuery; }, setResolve(fn) { _resolve = fn || resolveConverted; } };
