// SF のレポートから MOCHICALL のリストを作る（2026-12-01 福井さん・第3段 Item 21）
//
// なぜ作ったか：
//   SF でレポート（失注の掘り起こし・キャンペーンの参加者など）を作っても、MOCHICALL に入れるには CSV に書き出して取り込むしかなかった。
//   レポートの ID か URL を入れるだけで、その行のリード／取引先を「生リードの1回の取り込み」として入れ、MOCHICALL の保管のリストにも入れる。
//
// 決まり：
//   ・レポートは salesforce.js の runReport で読む（kincall の「SF レポートから」と同じ。2,000行を超えても分けて全部読む）。SF は読むだけ
//   ・生リード＝リスト管理の取り込み（mochica_bales_lists）を1つ作る。種類は SF（src='sf'。SF のリードの取り込みと同じ扱い）。
//     リード元の名前（lead_source）を付けられ、リスト管理の5段の「生リード」に1枚で出る（あとから画面で直せる）
//   ・MOCHICALL のリスト＝「保管：SFレポート〈名前〉」を作り、行を入れる（かけられるリストの取り込み 11/30 と同じ入れ方）。
//     保管はだれの「かける」にも出ない（割り振り・今日の100件・「SHOBO から足す」で今のリストへ持ってくる）
//   ・重複は今の鍵で防ぐ：addLeadUnique（電話・会社名・メール・Web・法人番号のどれかが同じなら同じリード）。
//     SF のリード ID がもう MOCHICALL のどれかのリードに結びついているときも入れない。SF のリードの取り込みと同じく、
//     生リードの側でも、もう入っている SF のリード ID の行は入れない（mcBalesImportList の決まり）
//   ・アプローチ禁止は入れない（addLeadUnique の中でも必ずはじく）
//   ・レポートにリード ID の列が無い行は、入れたあとに「SF の紐づけを直す」（mclinkfix.js）と同じ照合で、電話と会社名が同じ
//     SF の Mochica リードがあれば結びつける（無ければ SF にリードを作る区画の対象になる）
// AI は使わない。お金のかかる外のサービスも呼ばない（SF の API：レポート1本につき 2,000行ごとに1回ほど）。
import { Lead } from "./mcmodel_lead.js";
import { LeadRepository } from "./mcmodel_leadrepo.js";
import crypto from "node:crypto";
import { mcBalesImportList, mcBalesSetLeadSource, approachBanHitSync, loadApproachBans, getSettings, saveSettings } from "./db.js";
import { runReport } from "./salesforce.js";
import { afterImport } from "./mcsfsync.js";
import { scanLinks, applyFixes } from "./mclinkfix.js";

const LEAD_ID = /^00Q[0-9A-Za-z]{12,15}$/, ACCT_ID = /^001[0-9A-Za-z]{12,15}$/;
// レポートの ID（00O…）を、ID・URL のどちらからでも取り出す
export function reportIdOf(input) {
  const m = /(?:^|[^0-9A-Za-z])(00O[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)(?![0-9A-Za-z])/.exec(" " + String(input || "").trim());
  return m ? m[1] : "";
}
const norm = (v) => String(v || "").replace(/[\s　_・.．:：]/g, "").toLowerCase();
// 列の見つけ方（言い方の違いを吸収する。kincall の「SF レポートから」と同じ考え方）。ID の列は中身で決める
export function mapColumns(cols, rows) {
  const labels = cols.map((c) => String((c && c.label) || c || ""));
  const find = (words, bad = null) => { for (const w of words) { const i = labels.findIndex((c) => norm(c).includes(norm(w)) && !(bad && bad.test(c))); if (i >= 0) return i; } return -1; };
  const idCol = (re) => {
    let best = -1, bestN = 0;
    for (let i = 0; i < labels.length; i++) { let n = 0, seen = 0; for (const r of rows.slice(0, 300)) { const v = String(r[i] ?? "").trim(); if (!v) continue; seen++; if (re.test(v)) n++; } if (seen && n / seen >= 0.8 && n > bestN) { best = i; bestN = n; } }
    return best;
  };
  const NOT_PERSON = /メール|mail|電話|phone|tel|役職|部署|所有者|owner|作成者|更新者|id$/i;
  return {
    company: find(["会社名", "取引先名", "取引先", "会社", "company", "account name"], /責任者|所有者|id$/i),
    person: find(["主取引先責任者", "取引先責任者名", "取引先責任者", "担当者名", "担当者", "氏名", "名前", "姓", "name"], NOT_PERSON),
    phone: find(["電話", "phone", "tel"], /携帯|mobile/i),
    mobile: find(["携帯", "mobile"]),
    email: find(["メール", "email", "mail"], /オプトアウト|opt/i),
    title: find(["役職", "title"]),
    status: find(["リード状況", "リードの状況", "状況", "status"]),
    source: find(["リードソース", "リード元", "lead source"]),
    owner: find(["所有者", "owner"]),
    leadId: idCol(LEAD_ID),
    acctId: idCol(ACCT_ID),
  };
}
// 1行 → 生リードの行（Bales と同じ項目名にする：SF のリードの取り込み mcSfListRecords と同じ。元の列も見出しのまま残す）
export function rowOf(row, ix, labels) {
  const at = (i) => (i >= 0 ? String(row[i] ?? "").trim() : "");
  const id = at(ix.leadId), acct = at(ix.acctId);
  const lead = LEAD_ID.test(id) ? id : "", account = ACCT_ID.test(acct) ? acct : "";
  const d = { companyName: at(ix.company), companyTel1: at(ix.phone), personalTel: at(ix.mobile), targetName: at(ix.person), email: at(ix.email), position: at(ix.title),
    operatorName: at(ix.owner), status: at(ix.status), leadSource: at(ix.source), "leadSources.0.name": at(ix.source), sfLeadId: lead, sfAccountId: account };
  for (let i = 0; i < labels.length; i++) { const k = `SFレポート：${labels[i]}`.slice(0, 80); const v = at(i); if (v && !(k in d)) d[k] = v.slice(0, 500); }
  for (const k of Object.keys(d)) if (d[k] === "") delete d[k];
  const k = lead || account || "h:" + crypto.createHash("sha1").update(`${d.companyName || ""}|${(d.companyTel1 || "").replace(/[^0-9]/g, "")}|${d.targetName || ""}`).digest("hex").slice(0, 24);
  return { k, d, lead, account };
}

let C = null;   // mccall.js の道具（P・addLeadUnique・dupHit・sfActor・me・adminOnly）
let _run = runReport;
import { ttlMap } from "./mcttl.js";   // 期限つきの控えの部品（server/mcttl.js）。前の { at, v } の手書きと同じ動き
const _memo = ttlMap(10 * 60e3);   // レポートの ID → rep（下見のあと10分は読み直さない）
async function readReport(owner, id, fresh) {
  if (!fresh && _memo.has(id)) return _memo.get(id);
  const rep = await _run(owner, id); return _memo.set(id, rep);
}
// 下見：列の当て方・件数・もうある・禁止・見本（DB にも SF にも書かない）
export async function previewReport(owner, input, { fresh = false } = {}) {
  const id = reportIdOf(input); if (!id) { const e = new Error("SF のレポートの ID（00O で始まる15・18けた）か、レポートの URL を入れてください"); e.code = 400; throw e; }
  const rep = await readReport(owner, id, fresh);
  const labels = (rep.columns || []).map((c) => String((c && c.label) || c || ""));
  const ix = mapColumns(rep.columns || [], rep.rows || []);
  if (ix.company < 0 && ix.phone < 0 && ix.leadId < 0) { const e = new Error(`会社名・電話・リード ID の列が見つかりません（列：${labels.slice(0, 12).join("・")}）。レポートに会社名か電話の列を足してください`); e.code = 400; throw e; }
  await loadApproachBans().catch(() => {});
  const seen = new Set(); const st = { rows: (rep.rows || []).length, usable: 0, lead: 0, acct: 0, noId: 0, sameInReport: 0, banned: 0, dup: 0, linked: 0, bad: 0 };
  const samples = [];
  const ids = []; for (const row of rep.rows || []) { const r = rowOf(row, ix, labels); if (r.lead) ids.push(r.lead.slice(0, 15)); }
  const linked = new Set(ids.length ? (await C.P().query(`SELECT DISTINCT left(sf_lead_id,15) AS id FROM mc_call_leads WHERE left(sf_lead_id,15) = ANY($1::text[])`, [[...new Set(ids)]])).rows.map((x) => x.id) : []);
  for (const row of rep.rows || []) {
    const r = rowOf(row, ix, labels);
    if (!r.d.companyName && String(r.d.companyTel1 || "").replace(/[^0-9]/g, "").length < 9) { st.bad++; continue; }
    if (seen.has(r.k)) { st.sameInReport++; continue; } seen.add(r.k);
    st.usable++; if (r.lead) st.lead++; else if (r.account) st.acct++; else st.noId++;
    let mark = "入れる";
    if (approachBanHitSync({ company: r.d.companyName, phone: r.d.companyTel1, leadId: r.lead })) { st.banned++; mark = "アプローチ禁止"; }
    else if (r.lead && linked.has(r.lead.slice(0, 15))) { st.linked++; mark = "SF のリードがもう MOCHICALL にある"; }
    else if (await C.dupHit({ company: r.d.companyName, phone: r.d.companyTel1 }, r.d)) { st.dup++; mark = "同じ会社がもう MOCHICALL にある"; }
    if (samples.length < 15) samples.push({ company: r.d.companyName || "", phone: r.d.companyTel1 || "", person: r.d.targetName || "", id: r.lead || r.account || "", mark });
  }
  const prior = (await C.P().query(`SELECT list_key, name, count, run_at FROM mochica_bales_lists WHERE list_key LIKE $1 ORDER BY run_at DESC LIMIT 5`, [`sf:rep:${id.slice(0, 15)}:%`]).catch(() => ({ rows: [] }))).rows;
  return { id, name: rep.name || "", format: rep.format || "", truncated: !!rep.truncated, sfTotal: rep.sfTotal ?? null,
    columns: Object.fromEntries(Object.entries(ix).map(([k, i]) => [k, i >= 0 ? labels[i] : ""])), count: { ...st, add: st.usable - st.banned - st.dup - st.linked }, samples, prior };
}

// 取り込む（裏で動かす。進み具合は state で見る）
const job = { running: false, cur: null, last: null };
export async function importReport(owner, input, { name = "", leadSource = "", by = "" } = {}) {
  const id = reportIdOf(input); if (!id) throw new Error("SF のレポートの ID か URL を入れてください");
  const rep = await readReport(owner, id, false);
  const labels = (rep.columns || []).map((c) => String((c && c.label) || c || ""));
  const ix = mapColumns(rep.columns || [], rep.rows || []);
  if (ix.company < 0 && ix.phone < 0 && ix.leadId < 0) throw new Error("会社名・電話・リード ID の列が見つかりません");
  const title = (String(name || "").replace(/[\r\n\t]/g, " ").trim() || `SFレポート：${rep.name || id}`).slice(0, 100);
  const st = { by, at: new Date().toISOString(), report: id, reportName: rep.name || "", name: title, phase: "生リードに入れています", rows: (rep.rows || []).length, usable: 0, raw: 0, known: 0, added: 0, dup: 0, linked: 0, banned: 0, bad: 0, acct: 0, autoLinked: 0 };
  job.cur = st;
  // 1. 生リード（リスト管理の取り込み1回）
  const listKey = `sf:rep:${id.slice(0, 15)}:${Date.now().toString(36)}`;
  const seen = new Set();
  function* records() {
    yield { header: ["companyTel1", "personalTel", "targetName", "email", "position", "operatorName", "status", "leadSource", "sfLeadId", "sfAccountId", ...labels.map((l) => `SFレポート：${l}`.slice(0, 80))] };
    for (const row of rep.rows || []) {
      const r = rowOf(row, ix, labels);
      if (!r.d.companyName && String(r.d.companyTel1 || "").replace(/[^0-9]/g, "").length < 9) { st.bad++; continue; }
      if (seen.has(r.k)) continue; seen.add(r.k);
      st.usable++;
      yield { k: r.k, d: r.d, sf: r.lead ? { how: "SFレポート", lead: { id: r.lead, company: r.d.companyName || "", name: r.d.targetName || "", owner: r.d.operatorName || "", status: r.d.status || "", "リードソース": r.d.leadSource || "" } } : null };
    }
  }
  st.raw = await mcBalesImportList(listKey, title, "sf", records());
  st.known = Math.max(0, st.usable - st.raw);   // SF のリード ID がもう入っている（MOCHICALL か、ほかの取り込み）行は生リードに入れない
  if (!st.raw) { st.phase = "入れる行がありませんでした（どの行もリード ID がもう入っているか、会社名・電話がありません）"; job.last = st; job.cur = null; return st; }
  const ls = String(leadSource || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 80);
  if (ls) await mcBalesSetLeadSource(listKey, ls);
  if (globalThis.__mcNgApply) globalThis.__mcNgApply(listKey).catch(() => {});   // 生リードの「アプローチ禁止を省いた」の印（CSV・SF の取り込みと同じ）
  // 2. MOCHICALL の保管のリスト
  st.phase = "MOCHICALL のリストに入れています";
  const P = C.P;
  const list = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, stock, bales_key, lead_source) VALUES ($1,$2,'{}',$3,true,$4,$5) RETURNING id`,
    [`保管：${title}`.slice(0, 80), `SF のレポート（${id}）から入れたリード（保管）。割り振り・「SHOBO から足す」で今のリストへ持ってくる`, by, listKey, ls || null])).rows[0];
  st.list = list.id; st.listKey = listKey;
  await loadApproachBans();
  const rows = (await P().query(`SELECT row_key, data FROM mochica_bales_rows WHERE list_key=$1 ORDER BY seq`, [listKey])).rows;
  const linked = new Set((await P().query(`SELECT DISTINCT left(sf_lead_id,15) AS id FROM mc_call_leads WHERE sf_lead_id ~ '^00Q'`)).rows.map((x) => x.id));
  const newIds = [], noId = [];
  const leadRepo = new LeadRepository((cols, ctx) => C.addLeadUnique(cols, ctx));
  for (const r of rows) {
    const d = r.data || {}; const lead = LEAD_ID.test(String(d.sfLeadId || "")) ? d.sfLeadId : "", acct = ACCT_ID.test(String(d.sfAccountId || "")) ? d.sfAccountId : "";
    if (approachBanHitSync({ company: d.companyName, phone: d.companyTel1, leadId: lead })) { st.banned++; continue; }
    if (lead && linked.has(lead.slice(0, 15))) { st.linked++; continue; }
    const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: d.companyName || "", phone: d.companyTel1 || d.personalTel || "", person: d.targetName || "", srcKey: `${listKey}|${r.row_key}`, lid: lead, ctxData: d }), list.id);   // 取り込みの形は server/mcmodel_lead.js
    if (x.added) {
      st.added++; newIds.push(x.id); if (lead) linked.add(lead.slice(0, 15));
      if (acct && !lead) { await P().query(`UPDATE mc_call_leads SET sf_acct_id=$2 WHERE id=$1 AND sf_acct_id IS NULL`, [x.id, acct]); st.acct++; }
      if (!lead) noId.push(x.id);
    } else if (x.banned) st.banned++; else if (x.bad) st.bad++; else st.dup++;
  }
  // 3. 入れた分の MQL の印・SF の項目（2,000件ずつ）。リード ID の無い行は、電話と会社名が同じ SF のリードがあれば結びつける
  st.phase = "MQL の印と SF の項目を付けています";
  for (let i = 0; i < newIds.length; i += 2000) await afterImport(owner, newIds.slice(i, i + 2000), "SF レポートから").catch(() => {});
  if (noId.length) {
    st.phase = "リード ID の無い行を SF のリードに結びつけています";
    try { const v = await scanLinks(owner, { leadIds: noId }); const auto = v.items.filter((x) => x.auto && (x.kind === "unlinked" || x.kind === "acct_only"));
      if (auto.length) st.autoLinked = (await applyFixes(auto, { by: by || "SF レポートの取り込み", how: "auto", owner })).done; }
    catch (e) { st.linkErr = `結びつけられませんでした（${String(e.message).slice(0, 100)}）。あとで「SF の紐づけを直す」で直せます`; }
  }
  st.phase = "終わりました"; st.end = new Date().toISOString();
  console.log(`[mc-sfreport] SF レポート ${id}「${rep.name || ""}」→ 生リード ${st.raw}行・MOCHICALL「保管：${title}」に ${st.added}件（すでにある ${st.dup}・SF のリードが入っている ${st.linked + st.known}・禁止 ${st.banned}・結びつけた ${st.autoLinked}）by ${by}`);
  return st;
}

export function registerMcSfReport(app, ctx) {
  C = ctx;
  const { adminOnly, sfActor, me } = ctx;
  app.post("/api/mccall/sf-report/preview", adminOnly(async (req, res) => {
    try { res.json({ ok: true, ...(await previewReport(await sfActor(req), (req.body || {}).report, { fresh: !!(req.body || {}).fresh })) }); }
    catch (e) { res.status(e.code === 400 ? 400 : 500).json({ error: e.code === 400 ? e.message : `SF のレポートを読めませんでした：${String(e.message).slice(0, 200)}（レポートを開ける権限・SF の連携を確かめてください）` }); }
  }));
  app.post("/api/mccall/sf-report/import", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (job.running) return res.status(409).json({ error: "いま SF のレポートから入れています。終わるまで待ってください" });
    if (!reportIdOf(b.report)) return res.status(400).json({ error: "SF のレポートの ID か URL を入れてください" });
    const owner = await sfActor(req); const by = me(req);
    job.running = true;
    importReport(owner, b.report, { name: b.name, leadSource: b.leadSource, by })
      .then((st) => { job.last = st; return saveSettings({ mcSfReportLast: st }); })
      .catch((e) => { console.error("[mc-sfreport] 取り込めませんでした", e.message); job.last = { ...(job.cur || {}), error: String(e.message).slice(0, 300), phase: "止まりました（エラー）" }; })
      .finally(() => { job.running = false; job.cur = null; });
    res.json({ ok: true, started: true });
  }));
  app.get("/api/mccall/sf-report/status", adminOnly(async (req, res) => {
    const last = job.last || (await getSettings().catch(() => ({}))).mcSfReportLast || null;
    res.json({ ok: true, running: job.running, cur: job.cur, last });
  }));
}

export const _test = { setRun(fn) { _run = fn || runReport; _memo.clear(); } };
