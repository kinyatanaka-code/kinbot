// コンバート済みの SF のリードに結びついた MOCHICALL のリードを、コンバートしていない Mochica のリードへ付け替える
//   （2026-12-21 福井さん「生活協同組合くまもとが SF のリードではなく商談に紐づいていた。SF に紐づくリードは SF のリードにだけ紐づくように」）
//
// なぜ作ったか：
//   MOCHICALL のリードが SF のコンバート済みのリードに結びついていると、SF は活動（Task）を付けさせない（CANNOT_UPDATE_CONVERTED_LEAD）。
//   前は断られたらコンバート先の商談・取引先に付け替えて書いていたので、5月に失注で終わった商談に 12月の架電が付いていた。
//   同じ会社には、そのあと入ったコンバートしていないリードが SF にある（くまもとは2件）ので、そちらに結びつけ直して書く。
//
// 決まり（福井さん 2026-12-21）：
//   ・コンバート先の商談が終わっている（受注・失注）か、商談が無いときだけ付け替える。
//     商談が進んでいるとき（アポ直後の日程調整メールなど）は今までどおり商談に付ける（重複リードを増やさないため）。
//   ・付け替え先は、会社名が同じ・コンバートしていない・アプローチ禁止でない Mochica（リード）。電話も同じもの → 新しく触られたもの の順。
//   ・付け替え先が無ければ、コンバート済みのリードの会社名・担当者・電話・メール・Web・業種で Mochica（リード）を SF に作る。
//   ・同じ会社のリードが全部アプローチ禁止・コンバート済みのリード自体が禁止なら、作らずに止めて理由を返す（かけてはいけない会社のため）。
// 失敗したときは、何が起きたか・どうすればいいかを書いた Error を投げる（呼ぶ側が記録の sf_err と画面に出す）。
import { dbPool } from "./db.js";
import { sfQuery, sfCreateRecord, sfUserIdByEmail } from "./salesforce.js";
import { leadFields } from "./mcmql.js";
import { MC_RT, mochicaRtId } from "./mcsfsync.js";
import { ensureLinkFix } from "./mclinkfix.js";

const P = () => dbPool();
const SF_ID = /^00Q[0-9A-Za-z]{12,15}$/;
const k15 = (v) => String(v || "").slice(0, 15);
const soqlStr = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const tail10 = (p) => String(p || "").replace(/[^0-9]/g, "").slice(-10);
export const isBanned = (v) => !!String(v || "").trim() && !/^(なし|無し|解除)$/.test(String(v).trim());
// 会社名のゆれ（全角半角・株式会社の前後・かっこ書き・空白）を落とした芯。架電画面の「SF にリードを作る」と同じ落とし方
export const coCore = (c) => String(c || "").normalize("NFKC").replace(/[（(][^）)]*[）)]/g, "")
  .replace(/株式会社|有限会社|合同会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|社会福祉法人|学校法人|\s/g, "").trim();

// 付け替え先を選ぶ（純粋な関数・試験で確かめる）。conv：コンバート済みの SF のリード。cands：同じ会社かもしれない SF のリード
//   会社名の芯が同じものだけを見る（電話だけ同じは、別の会社が代表番号を分け合っていることがあるため）
export function pickActive(conv, cands) {
  const core = coCore(conv.Company);
  if (!core) return {};
  const tels = new Set([conv.Phone, conv.MobilePhone].map(tail10).filter((x) => x.length >= 9));
  const rows = (cands || []).filter((x) => x && SF_ID.test(String(x.Id || "")) && !x.IsConverted && k15(x.Id) !== k15(conv.Id) && coCore(x.Company) === core)
    .map((x) => ({ x, tel: [x.Phone, x.MobilePhone].some((p) => tels.has(tail10(p))) }));
  const ok = rows.filter((r) => !isBanned(r.x.Ban_Type__c))
    .sort((a, b) => (b.tel - a.tel) || String(b.x.LastModifiedDate || "").localeCompare(String(a.x.LastModifiedDate || "")));
  if (ok.length) return { pick: ok[0].x, why: ok[0].tel ? "電話と会社名が同じ" : "会社名が同じ" };
  if (rows.length) return { ban: rows[0].x };
  return {};
}

const CONV_F = "Id, IsConverted, Company, LastName, FirstName, Phone, MobilePhone, Email, Website, Industry, Title, Ban_Type__c, ConvertedAccountId, ConvertedOpportunityId, ConvertedOpportunity.IsClosed, ConvertedOpportunity.StageName";
let _q = sfQuery, _mk = sfCreateRecord, _rt = mochicaRtId, _uid = sfUserIdByEmail;

// SF の側だけ：付け替え先の SF のリードの Id を決める（無ければ作る）。DB は触らない。
//   返すのは { id, how }。how：same＝コンバートしていない（そのまま使う）／open＝商談が進行中（付け替えない）／relink＝既存へ／created＝作った
export async function resolveConverted(owner, oldId, { by = "", create = true } = {}) {
  const id = String(oldId || "").replace(/[^0-9A-Za-z]/g, "");
  if (!SF_ID.test(id)) throw new Error("SF のリードの ID ではありません。架電画面の「SF にリードを作る」から結びつけ直してください");
  const conv = ((await _q(owner, `SELECT ${CONV_F} FROM Lead WHERE Id='${id}'`)).records || [])[0];
  if (!conv) throw new Error("結びついている SF のリードが見つかりません（消されたか、まとめられた可能性があります）。管理者の「SF の紐づけを直す」か、架電画面の「SF にリードを作る」から結びつけ直してください");
  if (!conv.IsConverted) return { id: conv.Id, how: "same" };
  const opp = conv.ConvertedOpportunity || null;
  if (conv.ConvertedOpportunityId && !(opp && opp.IsClosed)) return { id: conv.Id, how: "open", stage: (opp && opp.StageName) || "" };
  const name = conv.Company || "（会社名なし）";
  if (isBanned(conv.Ban_Type__c)) throw new Error(`SF のリード「${name}」はコンバート済みで、アプローチ禁止（${conv.Ban_Type__c}）です。かけてよいか SF で確かめてください（新しいリードは作っていません）`);
  // 同じ会社のコンバートしていない Mochica のリードを探す（会社名がぴったり・芯を含む・同じ電話）
  const core = coCore(conv.Company); const ors = [];
  if (conv.Company) ors.push(`Company = '${soqlStr(conv.Company)}'`);
  if (core.length >= 2) ors.push(`Company LIKE '%${soqlStr(core).replace(/[%_]/g, "")}%'`);
  for (const p of new Set([conv.Phone, conv.MobilePhone].map((x) => String(x || "").trim()).filter((x) => x.length >= 8))) ors.push(`Phone = '${soqlStr(p)}'`, `MobilePhone = '${soqlStr(p)}'`);
  let cands = [];
  if (ors.length) {
    try { cands = (await _q(owner, `SELECT Id, Company, Phone, MobilePhone, IsConverted, Ban_Type__c, LastModifiedDate FROM Lead WHERE RecordType.Name = '${soqlStr(MC_RT)}' AND IsConverted = false AND (${ors.join(" OR ")}) ORDER BY LastModifiedDate DESC LIMIT 50`)).records || []; }
    catch (e) { throw new Error(`SF で同じ会社のリードを探せませんでした（${String(e.message).slice(0, 120)}）。しばらくしてから「書き直す」を押してください`); }
  }
  const p = pickActive(conv, cands);
  if (p.pick) return { id: p.pick.Id, how: "relink", why: `コンバート済みのリードから、${p.why}コンバートしていないリードへ付け替え` };
  if (p.ban) throw new Error(`SF のリード「${name}」はコンバート済みで、同じ会社のリード（${k15(p.ban.Id)}）はアプローチ禁止（${p.ban.Ban_Type__c}）です。かけてよいか SF で確かめてください（新しいリードは作っていません）`);
  if (!create) throw new Error(`SF のリード「${name}」はコンバート済みで、同じ会社のコンバートしていないリードがありません`);
  // 作る。業種は SF で必須なので、リード → コンバート先の取引先の順に探す
  let industry = String(conv.Industry || "").trim();
  if (!industry && conv.ConvertedAccountId) {
    try { industry = String((((await _q(owner, `SELECT Industry FROM Account WHERE Id='${soqlStr(conv.ConvertedAccountId)}'`)).records || [])[0] || {}).Industry || "").trim(); }
    catch { industry = ""; }
  }
  if (!industry) throw new Error(`SF のリード「${name}」はコンバート済みで、同じ会社のコンバートしていないリードがありません。業種が空なので新しいリードを自動で作れませんでした。架電画面の「SF にリードを作る」から業種を選んで作ってください`);
  const rt = await _rt(owner);
  if (!rt) throw new Error(`SF に「${MC_RT}」のレコードタイプが見つからないので、新しいリードを作れませんでした。管理者に確かめてください`);
  const fields = leadFields({ company: conv.Company, person: [conv.LastName, conv.FirstName].filter(Boolean).join(" "), phone: conv.Phone || conv.MobilePhone,
    email: conv.Email, web: conv.Website, industry, title: conv.Title }, rt);
  //   持ち主は記録した本人にする（架電画面の「SF にリードを作る」と同じ）。見つからなければ SF の決まりに任せる
  if (by) { const uid = await _uid(owner, by).catch(() => ""); if (uid) fields.OwnerId = uid; }
  let made = "";
  try { made = String(((await _mk(owner, "Lead", fields)) || {}).id || ""); }
  catch (e) { throw new Error(`SF のリード「${name}」はコンバート済みで、新しいリードを作ろうとしましたが SF に断られました（${String(e.message).slice(0, 160)}）。架電画面の「SF にリードを作る」から作ってください`); }
  if (!SF_ID.test(made)) throw new Error(`SF のリード「${name}」はコンバート済みで、新しいリードを作ろうとしましたが SF から番号が返ってきませんでした。架電画面の「SF にリードを作る」から作ってください`);
  return { id: made, how: "created", why: "コンバート済みのリードで、同じ会社のコンバートしていないリードが無いので新しく作った" };
}

// 記録・メールの活動を書くときに使う：付け替え先を決めて、同じコンバート済みのリードに結びついた MOCHICALL のリードを全部付け替える。
//   付け替えは「SF の紐づけを直す」と同じ控え（mc_sf_link_runs の how='call'）に残すので、管理者の画面から元に戻せる。
//   同じリードを同時に2人が書いても SF にリードを2つ作らないよう、Id ごとに1回にまとめる
const _busy = new Map();
export function swapConverted(owner, oldId, opt = {}) {
  const k = k15(oldId); if (_busy.has(k)) return _busy.get(k);
  const p = (async () => {
    const r = await resolveConverted(owner, oldId, opt);
    if (r.how === "same" || r.how === "open") return { ...r, leadIds: [] };
    await ensureLinkFix();
    const old = String(oldId).slice(0, 18); const to = String(r.id).slice(0, 18);
    const run = (await P().query(`INSERT INTO mc_sf_link_runs (by_user, how) VALUES ($1,'call') RETURNING id`, [opt.by || ""])).rows[0].id;
    const rows = (await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE sf_lead_id = ANY($1::text[]) RETURNING id, sf_acct_id, dup_of`, [[old, k15(old)], to])).rows;
    for (const x of rows) await P().query(`INSERT INTO mc_sf_link_fix (run_id, lead_id, kind, action, old_lead, old_acct, old_dup, new_lead, new_acct, new_dup, why) VALUES ($1,$2,'converted',$3,$4,$5,$6,$7,$5,$6,$8)`,
      [run, x.id, r.how === "created" ? "recreate" : "relink", old, x.sf_acct_id, x.dup_of, to, String(r.why || "").slice(0, 300)]);
    await P().query(`UPDATE mc_sf_link_runs SET n=$2 WHERE id=$1`, [run, rows.length]);
    console.log(`[mcsfconv] コンバート済みの SF リード ${old} → ${to}（${r.how === "created" ? "新しく作った" : "既存へ付け替え"}）MOCHICALL のリード ${rows.map((x) => x.id).join(",") || "なし"} run=${run} by ${opt.by || "-"}`);
    return { ...r, leadIds: rows.map((x) => x.id), run };
  })().finally(() => _busy.delete(k));
  _busy.set(k, p);
  return p;
}

// コンバート済みで商談が進んでいるリードの活動を、コンバート先（取引先責任者＋商談か取引先）に書く（server/mccall.js の leadTask から）
//   商談に付けると、SF のフロー（TODO_作成・編集時）が商談を書き換え、その商談の入力規則
//   （例：SS02 なのに初回商談対応者が空）で活動ごと断られることがある。架電の記録は商談の中身と関係ないので、
//   取引先に付け替えて残す。商談の入力漏れは SF の側で直してもらう（2026-11-26 内藤さんの困ったボタン）
//   リードの側の取引先が空でも、商談には取引先が入っていることがある（2026-12-18 岩浪さん・株式会社Ling：空だったので
//   取引先への付け替えが動かず、SF の英語まじりのエラーのまま書けなかった）。空のときは商談の取引先で補う
export async function taskToConverted(owner, data, mkTask) {
  const id = String(data.WhoId || "").replace(/[^0-9A-Za-z]/g, "");
  const l = ((await _q(owner, `SELECT ConvertedContactId, ConvertedAccountId, ConvertedOpportunityId, ConvertedOpportunity.AccountId FROM Lead WHERE Id='${id}'`)).records || [])[0];
  const acct = l ? l.ConvertedAccountId || (l.ConvertedOpportunity && l.ConvertedOpportunity.AccountId) || "" : "";
  if (!l || (!l.ConvertedContactId && !acct)) throw new Error("コンバート済みのリードで、コンバート先が SF で見つかりません。SF で取引先を確かめてください");
  const next = { ...data, WhoId: l.ConvertedContactId || undefined, WhatId: data.WhatId || l.ConvertedOpportunityId || acct || undefined };
  if (!next.WhoId) delete next.WhoId;
  if (!next.WhatId) delete next.WhatId;
  try { return await mkTask(owner, next); }
  catch (e) {
    const m = String(e.message);
    if (!/CANNOT_EXECUTE_FLOW_TRIGGER|FIELD_CUSTOM_VALIDATION_EXCEPTION/.test(m) || !/^006/.test(String(next.WhatId || ""))) throw e;
    const rule = (m.match(/FIELD_CUSTOM_VALIDATION_EXCEPTION[:\s]*([^。"\\]{1,80})/) || [])[1] || "入力規則";
    try {
      if (!acct) throw new Error("コンバート先の取引先が SF で見つかりません");
      return await mkTask(owner, { ...next, WhatId: acct,
        Description: [next.Description, `（コンバート先の商談に付けると SF の入力規則「${rule}」で断られるため、取引先に付けました）`].filter(Boolean).join("\n") });
    } catch (e2) {
      throw new Error(`コンバート先の商談の入力規則「${rule}」で SF に断られました。SF でその商談の足りない項目を入れてから「書き直す」を押してください（${String(e2.message).slice(0, 120)}）`);
    }
  }
}

export const _test = { set({ q, mk, rt, uid } = {}) { _q = q || sfQuery; _mk = mk || sfCreateRecord; _rt = rt || mochicaRtId; _uid = uid || sfUserIdByEmail; } };
