// 元リード（リスト管理の生リード）をコネクタ（/shobo/mcp）から取り込む道具（2026-12-21 福井さん
//   「Claude から元リード追加、及びリード条件でグループ追加からのグループの分配ができるように」）。
//
// 流れ（画面でやっている手順と同じ。2026-12-01 に本番でやった手順＝メモ mc-group-from-import）：
//   ① action=add      … 会社の行をリスト管理に新しいリスト（生リード）として取り込む。「リスト追加」の CSV と同じ入れ方（mcBalesImportList）
//   ② action=prepare  … 流れ（かけるリストの判定）を数え直し、かけられる行を MOCHICALL のリードへ入れる（画面の「MOCHICALL へ入れる」）
//   ③ action=status   … そのリストの何社がかけるリストに入るか・入らない理由の上位（flow/why）
//   ④ action=force    … 条件で落ちる会社を、管理者の例外でかけるリストに入れる（禁止・アポ済み・商談中は入れない。flow/force）
//   そのあと mochicall_groups の action=add（filters に imp か inc.list）でグループを作り、mochicall_deal で配る。
//
// 決め：
//   - 「リードを作る」（mcleadnew.js）はその場でだれかの担当にするので、グループにしてから配る流れに合わない。
//     ここでは担当を付けずに取り込む（配るのはグループから）
//   - 1回 2,000社まで。会社名と、電話かメールのどちらかが要る（リードを作ると同じ確かめ leadRowOf）。練習の名前・同じ会社の重なりは外す
//   - アプローチ禁止は取り込んだあと、ほかの取り込みと同じ照合（__mcNgApply）で印を付ける。印のある行は流れでかけるリストから外れる
//   - 既定は下見。confirm=true のときだけ取り込む・動かす
//   - AI も有料の外のサービスも呼ばない（SF にも書かない）
import crypto from "node:crypto";
import { mcBalesImportList, mcBalesAppendRows, dbPool, normCompanyKey, loadApproachBans, approachBanHitSync } from "./db.js";
import { leadRowOf } from "./mcleadnew.js";
import { isJunkCompany } from "./mcjunk.js";
import { digitsOnly as digits } from "./mcmodel_text.js";

async function mcApi(method, path, req, opt) {
  const f = globalThis.__mcCallApi;
  if (typeof f !== "function") throw new Error("MOCHICALL がまだ準備できていません。少し待ってからもう一度お試しください");
  return f(method, path, req, opt);
}
const MAX_ROWS = 2000;
// 行の項目（Claude が渡す短い名前）→ リード作成と同じ名前（leadRowOf が読む名前）
const FIELDS = ["company", "phone", "email", "url", "person", "title", "dept", "personalTel", "address", "industry", "memo"];

// 渡された行を、取り込む行と外す行に分ける（DB は読まない。禁止の名簿だけは読み込み済みのものを当てる）
export function planRows(rows, { leadSource = "", by = "", now = new Date(), banHit = () => null } = {}) {
  const ok = [], bad = [], seen = new Map();
  (Array.isArray(rows) ? rows : []).forEach((x, i) => {
    const b = {}; for (const k of FIELDS) if (x && x[k] != null) b[k] = x[k];
    b.leadSource = (x && x.leadSource) || leadSource;
    const { d, error } = leadRowOf(b, { by, now });
    if (error) return bad.push({ i, company: String((x && x.company) || ""), why: error });
    if (isJunkCompany(d.companyName)) return bad.push({ i, company: d.companyName, why: "練習・試し用の名前に見える" });
    const ck = normCompanyKey(d.companyName), ph = digits(d.companyTel1).slice(-10);
    const k1 = ck && ck.length >= 2 ? "c:" + ck : "", k2 = ph.length >= 9 ? "p:" + ph : "";
    //   1行目は番号 0 なので、「あるか」は has で見る（値の真偽で見ると 1行目との重なりを見落とす）
    const dup = k1 && seen.has(k1) ? seen.get(k1) : k2 && seen.has(k2) ? seen.get(k2) : null;
    if (dup != null) return bad.push({ i, company: d.companyName, why: `同じ会社が上の行（${dup + 1}行目）にある` });
    if (k1) seen.set(k1, i); if (k2) seen.set(k2, i);
    //   ほかの道の取り込みと同じく、外の項目（従業員数など）も行に残す（切り口・条件で使えるように）。名前がぶつかるものは上の決まった値を使う
    const extra = x && typeof x.extra === "object" && !Array.isArray(x.extra) ? x.extra : {};
    for (const [k, v] of Object.entries(extra)) if (!(k in d) && /^[A-Za-z0-9_.぀-ヿ一-鿿]{1,40}$/.test(k) && v != null && v !== "") d[k] = String(v).slice(0, 500);
    const ban = banHit({ company: d.companyName, phone: d.companyTel1 });
    ok.push({ i, d, ban: ban ? String(ban.reason || "アプローチ禁止") : "" });
  });
  return { ok, bad };
}

// 裏で回す準備（流れの数え直し → MOCHICALL へ入れる）。1つだけ
const _prep = { running: false, phase: "", by: "", at: null, end: null, err: "" };
async function prepRun(req) {
  Object.assign(_prep, { running: true, phase: "かけるリストの判定を数え直しています（本番で1〜数分）", by: String(req.user || ""), at: new Date().toISOString(), end: null, err: "" });
  try {
    await mcApi("GET", "/api/mccall/flow", req, { query: { fresh: "1" } });
    _prep.phase = "かけられる行を MOCHICALL のリードへ入れています";
    await mcApi("POST", "/api/mccall/callable-import", req, { body: {} }).catch((e) => { if (!/いま MOCHICALL へ入れています/.test(e.message)) throw e; });
    _prep.phase = "MOCHICALL へ入れる処理を始めました（進み具合は status の callableImport）";
  } catch (e) { _prep.err = String(e.message).slice(0, 300); _prep.phase = "止まりました"; }
  finally { _prep.running = false; _prep.end = new Date().toISOString(); }
}

export const LEAD_IMPORT_TOOL = { name: "mochicall_leads_import", description: "【管理者だけ】MOCHICALL の元リード（リスト管理の生リード）を取り込み、グループにして配れるところまで進める。どれも既定は下見で何も変えない。confirm=true で実行。"
  + "手順：(1) action=add：name（リスト名）・leadSource（リードソース）・rows（会社の行の配列）で、新しいリストとして取り込む（担当は付けない。SF には作らない）。下見で取り込める行・外す行（理由つき）・アプローチ禁止に当たる行を返す。"
  + "(2) action=prepare：かけるリストの判定を数え直し、かけられる行を MOCHICALL のリードへ入れる（裏で動く・数分）。"
  + "(3) action=status（list＝(1) で返った listKey）：準備の進み具合と、そのリストの何社がかけるリストに入るか・入らない理由の上位。"
  + "(4) 条件で落ちる会社も配りたいときは action=force（list・exclude＝例外にしない理由の文字）で管理者の例外に入れる（禁止・アポ済み・商談中は入れない）。"
  + "(5) mochicall_groups の action=add で filters に {imp:{l:listKey, w:[[項目名,[値]]]}, flow:4} か {inc:{list:[リスト名]}, flow:4} を入れてグループを作り、(6) mochicall_deal の mode=assign か push で配る。",
  inputSchema: { type: "object", properties: {
    action: { type: "string", enum: ["add", "prepare", "status", "force"], description: "既定 status" },
    name: { type: "string", description: "add：リスト名（120字まで）" },
    leadSource: { type: "string", description: "add：リードソース（行ごとに leadSource があればそちら）" },
    rows: { type: "array", items: { type: "object" }, description: "add：会社の行（2,000行まで）。{company（必須）, phone, email（電話かメールのどちらか必須）, url, person, title, dept, personalTel, address, industry, memo, leadSource, extra:{ほかの項目名: 値}}" },
    list: { type: "string", description: "status・force：リスト管理のリストの鍵（add で返った listKey）。add で渡すと、新しいリストを作らずそのリストに足す" },
    exclude: { type: "array", items: { type: "string" }, description: "force：例外にしない理由（下見の skip に出る文字。例「お断り」）" },
    confirm: { type: "boolean", description: "true のときだけ取り込む・動かす" } } } };

export async function leadImportCall(a = {}, req) {
  const act = String(a.action || "status");
  //   管理者かどうか：画面の API を1つ呼んで確かめる（管理者でなければここで止まる）
  await mcApi("GET", "/api/mccall/cuts/saved", req, {});
  if (act === "add") {
    //   list を渡したら、新しいリストを作らず、そのリスト（この道具・CSV で取り込んだもの）に足す（リストを条件にしたグループにもそのまま入る）
    const into = String(a.list || "").slice(0, 200);
    const dst = into ? (await dbPool().query(`SELECT name, run_at FROM mochica_bales_lists WHERE list_key = $1`, [into])).rows[0] : null;
    if (into && (!dst || !into.startsWith("csv:"))) throw new Error("足す先のリスト（list）が見つかりません。取り込んだリスト（csv: で始まる鍵）だけに足せます");
    const name = String((dst && dst.name) || a.name || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 120);
    if (!name) throw new Error("リスト名（name）を入れてください。あとでグループを作るときの目印になります");
    const rows = Array.isArray(a.rows) ? a.rows : [];
    if (!rows.length) throw new Error("取り込む会社の行（rows）を入れてください");
    if (rows.length > MAX_ROWS) throw new Error(`1回に取り込めるのは ${MAX_ROWS.toLocaleString()}行までです。分けて取り込んでください`);
    let banOk = true;
    try { await loadApproachBans(); } catch { banOk = false; }
    if (!banOk) throw new Error("アプローチ禁止の名簿を確かめられなかったので、取り込んでいません。少し待ってからもう一度お試しください");
    const by = String(req.user || "").toLowerCase();
    const pl = planRows(rows, { leadSource: String(a.leadSource || "").slice(0, 80), by, banHit: approachBanHitSync }), bad = pl.bad;
    let ok = pl.ok;
    if (into) {
      const has = new Set((await dbPool().query(`SELECT data->>'companyName' AS co FROM mochica_bales_rows WHERE list_key = $1 AND run_at = $2`, [into, dst.run_at])).rows.map((r) => normCompanyKey(r.co || "")).filter(Boolean));
      ok = ok.filter((x) => { if (!has.has(normCompanyKey(x.d.companyName))) return true; bad.push({ i: x.i, company: x.d.companyName, why: "もうこのリストに入っている" }); return false; });
    }
    const head = { name, rows: rows.length, add: ok.length, skip: bad.slice(0, 100), skipN: bad.length,
      ban: ok.filter((x) => x.ban).slice(0, 50).map((x) => ({ i: x.i, company: x.d.companyName, why: x.ban })), banN: ok.filter((x) => x.ban).length };
    if (!a.confirm) return { preview: true, ...head, sample: ok.slice(0, 10).map((x) => x.d),
      note: "まだ取り込んでいません。アプローチ禁止に当たった行も取り込みますが、禁止の印が付いてかけるリストには入りません。よければ confirm=true で呼んでください" };
    if (!ok.length) throw new Error("取り込める行がありません（skip の理由を直してください）");
    if (into) {
      const count = await mcBalesAppendRows(into, ok.map((x) => x.d));
      if (globalThis.__mcNgApply) await globalThis.__mcNgApply(into).catch((e) => console.warn("[mcleadimpmcp] 禁止企業の照合に失敗しました", e.message));
      console.log(`[mcleadimpmcp] リスト「${name}」に ${ok.length}行を足しました（合計 ${count}行）by ${by}`);
      return { ok: true, listKey: into, count, ...head, next: "次は action=prepare（かけるリストの判定の数え直しと MOCHICALL へ入れる）" };
    }
    //   同じ名前・同じ中身を2回送っても二重にならないよう、鍵は名前と中身から作る（CSV の取り込みと同じ考え方）
    const body = JSON.stringify(ok.map((x) => x.d));
    const listKey = "csv:" + crypto.createHash("sha256").update(name).update("\0").update(body).digest("hex");
    const header = [...new Set(ok.flatMap((x) => Object.keys(x.d)))];
    async function* recs() { yield { header }; let n = 0; for (const x of ok) yield { k: String(++n), d: x.d }; }
    const count = await mcBalesImportList(listKey, name, "csv", recs());
    if (globalThis.__mcNgApply) await globalThis.__mcNgApply(listKey).catch((e) => console.warn("[mcleadimpmcp] 禁止企業の照合に失敗しました", e.message));
    console.log(`[mcleadimpmcp] 元リードを取り込みました「${name}」${count}行（${listKey}）by ${by}`);
    return { ok: true, listKey, count, ...head, next: "次は action=prepare（かけるリストの判定の数え直しと MOCHICALL へ入れる）" };
  }
  if (act === "prepare") {
    if (_prep.running) return { running: true, ..._prep };
    if (!a.confirm) return { preview: true, last: _prep.at ? { ..._prep } : null, note: "かけるリストの判定を数え直し（本番で1〜数分）、かけられる行を MOCHICALL のリードへ入れます。よければ confirm=true で呼んでください" };
    prepRun(req);   // 裏で回す（待たない）
    return { ok: true, started: true, phase: _prep.phase, note: "数分おいて action=status で進み具合を見てください" };
  }
  const list = String(a.list || "").slice(0, 200);
  if (act === "status") {
    const imp = await mcApi("GET", "/api/mccall/callable-import", req, {}).catch((e) => ({ error: e.message }));
    const out = { prepare: { ..._prep }, callableImport: { running: !!imp.running, last: imp.last || null, waiting: imp.n ?? null, error: imp.error || "" } };
    if (!list) return { ...out, note: "list（listKey）を渡すと、そのリストの何社がかけるリストに入るかも返します" };
    const w = await mcApi("GET", "/api/mccall/flow/why", req, { query: { list } });
    //   companies＝リストの会社の数・callable＝かけるリストに入る社数・drop＝入らない理由（最初に落ちた条件）ごとの社数・lift＝条件を1つ外したら増える数
    return { ...out, list, name: w.list && w.list.name, at: w.at, why: { rows: w.leads, companies: w.companies, callable: w.callable, out: w.out, drop: w.drop, lift: w.lift, notMatched: w.miss } };
  }
  if (act === "force") {
    if (!list) throw new Error("リストの鍵（list）を入れてください");
    const body = { list, exclude: Array.isArray(a.exclude) ? a.exclude : [], ...(a.confirm ? { run: true } : {}) };
    const r = await mcApi("POST", "/api/mccall/flow/force", req, { body });
    if (!a.confirm) return { ...r, companies: (r.companies || []).slice(0, 50), note: "まだ入れていません。よければ confirm=true で呼んでください（入れたあと、判定の数え直しが裏で動きます）" };
    return r;
  }
  throw new Error("action は add・prepare・status・force のどれかです");
}
