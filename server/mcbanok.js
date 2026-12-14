// アプローチ禁止の「確認してOK」（MOCHICALL だけの例外）（2026-12-08 福井さん「アプローチ禁止の疑いがあっても確認してOKだったらリードを作成できるように」「作れてかけれるように」）
//
// なぜ作ったか：
//   禁止の名簿（SF の Ban_Type__c・手で入れた禁止）は、会社名を株式会社などを外した形・電話の末尾で当てるので、
//   名前が似ているだけの別の会社にも当たることがある。人が確かめて「この会社は禁止ではない」と分かっても、
//   リスト管理の「リードを作る」で作れず、作れても「かける」画面で止まって電話できなかった。
//
// 決め：
//   ・効くのは MOCHICALL の中だけ（server/mccall.js・mcsfsync.js・mclinkfix.js の判定）。kincall（DOC）などは今までどおり止める
//   ・効くのは「確認したときに当たっていた禁止」だけ。あとで SF に別の禁止が付いた・理由が変わったときは、また止まる
//   ・会社名（normCompanyKey の形）が同じで、電話（末尾10けた）も同じリードだけに効く（名前だけ似た別の会社には効かない）
//   ・手で入れる表（mc_ban_ok）なので、SF の入れ替えでは消えない。外すときは行を消す
//
// 名簿の読み方は禁止の名簿と同じ：手元に持ち、1分たったら読み直す（ほかのサーバーで足した分もそれで届く）。
//   読めないときは「例外なし」＝禁止のまま止める側に倒す（かけてはいけない会社にかけるほうが重いため）
import { dbPool, normCompanyKey, approachBanHitSync } from "./db.js";
import { phoneTail10 } from "./mcmodel_phone.js";

const tel10 = (v) => phoneTail10(v);   // 電話の入口は server/mcmodel_*.jsphone.js（+81 形式も 0 始まりにそろえる）
const ckeyOf = (v) => normCompanyKey(String(v || "")).toLowerCase();

let _ready = null;
function ensure() {
  const pool = dbPool(); if (!pool) return Promise.resolve();
  if (!_ready) _ready = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_ban_ok (id SERIAL PRIMARY KEY, company TEXT, ckey TEXT, phones JSONB, bans JSONB,
      note TEXT, by_user TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ix_mc_ban_ok_ckey ON mc_ban_ok (ckey)`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// 当たった禁止の「印」。SF の名簿は入れ替えのたびに id が変わるので、id ではなく 出どころ・会社名・理由 で見分ける
export function banSig(h = {}) {
  return [String(h.source || ""), ckeyOf(h.company), String(h.reason || "").trim().slice(0, 200)].join("|");
}

let _cache = { at: 0, by: new Map() };   // ckey → [{ phones:Set, bans:Set }]
export async function loadBanOk(force = false) {
  const pool = dbPool(); if (!pool) return _cache;
  if (!force && _cache.at && Date.now() - _cache.at < 60000) return _cache;
  await ensure();
  const { rows } = await pool.query(`SELECT ckey, phones, bans FROM mc_ban_ok`);
  const by = new Map();
  for (const r of rows) {
    if (!r.ckey) continue;
    const e = { phones: new Set((Array.isArray(r.phones) ? r.phones : []).map(tel10).filter((p) => p.length >= 9)), bans: new Set(Array.isArray(r.bans) ? r.bans : []) };
    if (!by.has(r.ckey)) by.set(r.ckey, []); by.get(r.ckey).push(e);
  }
  _cache = { at: Date.now(), by };
  return _cache;
}

// 確認済みで止めなくてよいか。x：{ company, phone, phones? }、h：当たった禁止（approachBanHit* の返り値）
//   電話が分からない問い合わせ（会社名だけ）は、会社名と禁止の印が合えば通す。電話があるときは、確認したときの電話のどれかと同じこと
export function banOkSync(x = {}, h = null) {
  if (!h) return false;
  if (!_cache.at) loadBanOk().catch(() => {});   // まだ読んでいない（起きたばかり）：今回は止め、次から効く
  const list = _cache.by.get(ckeyOf(x.company)); if (!list) return false;
  const sig = banSig(h);
  const phones = [x.phone, ...(Array.isArray(x.phones) ? x.phones : [])].map(tel10).filter((p) => p.length >= 9);
  return list.some((e) => e.bans.has(sig) && (!phones.length || phones.some((p) => e.phones.has(p))));
}

// 例外を当てたあとに、まだ残る禁止を返す（無ければ null）。h：最初に当たった禁止（db.js の approachBanHit* の返り値）
//   db.js の判定は最初に当たった1件しか返さないので、それが確認済みでも、ほかの鍵（電話・会社名・SF のリード）で
//   別の禁止に当たっていないかを1つずつ見直す（確認したあとに付いた別の禁止を、確認済みの禁止の陰で通さないため）
//   skip：数えない禁止（顧客リストの「SF商談あり」など、呼ぶ側の決まり）
export function banLeft(x = {}, h = null, phones = [], skip = null) {
  if (!h) return null;
  const who = { company: x.company, phone: x.phone, phones };
  if (!banOkSync(who, h)) return h;
  const parts = [{ leadId: x.leadId || x.lead_id || x.sf_lead_id }, { company: x.company }, ...[x.phone, ...phones].filter(Boolean).map((p) => ({ phone: p }))];
  for (const p of parts) { const h2 = approachBanHitSync(p); if (h2 && !banOkSync(who, h2) && !(skip && skip(h2))) return h2; }
  return null;
}

// 確認した人が「止めなくてよい」とした会社を足す。bans：当たっていた禁止（approachBanHit* の返り値）の配列
export async function addBanOk({ company, phones = [], bans = [], note = "", by = "" } = {}) {
  const pool = dbPool(); if (!pool) return null;
  await ensure();
  const ckey = ckeyOf(company), ph = [...new Set(phones.map(tel10).filter((p) => p.length >= 9))], sigs = [...new Set(bans.filter(Boolean).map(banSig))];
  if (ckey.length < 2 || !sigs.length) return null;
  const r = await pool.query(`INSERT INTO mc_ban_ok (company, ckey, phones, bans, note, by_user) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [String(company).slice(0, 200), ckey, JSON.stringify(ph), JSON.stringify(sigs), String(note || "").slice(0, 500), String(by || "").toLowerCase()]);
  await loadBanOk(true);
  return r.rows[0].id;
}

// そのリードに当たっているアプローチ禁止（「確認してOK」の例外にしたものは除く）を全部（2026-12-09 mctransfer.js から移した）。
//   判定（db.js approachBanHitSync）は最初の1件しか返さないので、SF のリード・会社名・電話ごとに当てて集める（mcleadnew.js と同じ考え方）。
//   名簿は先に読んでおくこと（db.js loadApproachBans・loadBanOk）。skip は数えない禁止（顧客リストの「SF商談あり」など、呼ぶ側の決まり）
export const leadBanPhones = (r) => { const I = (r && r.info) || {}; return [r && r.phone, ...(I.phones || []).map((p) => p && p.number), ...(I.contacts || []).map((p) => p && p.phone)].filter(Boolean); };
export function leadBansAll(r, skip = null) {
  const phones = leadBanPhones(r), out = [];
  for (const x of [{ leadId: r.sf_lead_id }, { company: r.company }, ...phones.map((phone) => ({ phone }))]) {
    if (!x.leadId && !x.company && !x.phone) continue;
    const h = approachBanHitSync(x);
    if (h && !(skip && skip(h)) && !banOkSync({ company: r.company, phones }, h) && !out.some((y) => banSig(y) === banSig(h))) out.push(h);
  }
  return out;
}
// 画面に出す形（どの名簿の・何で当たったか）。確かめる人が「名前が似ているだけか」を見分けられるように、当たった側の会社名も出す
const BAN_SRC = { sf: "SF の禁止", manual: "kinbot で入れた禁止", sheet: "企業リストのシート" };
const BAN_BY = { tel: "電話番号", co: "会社名", cl: "会社名", lead: "SF のリード" };
export const banShow = (h) => ({ company: String(h.company || ""), reason: String(h.reason || ""), source: BAN_SRC[h.source] || String(h.source || ""), by: BAN_BY[h.by] || String(h.by || "") });
