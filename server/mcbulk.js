// SHOBO の「メール一斉配信」「フォーム営業」（2026-12-24 福井さん「ASUMOで実装していた内容を参考にして、メール一斉配信とフォーム営業を実装」）
//
// 流れ（どちらも同じ形）：送り先を選ぶ → 文面（差し込み）→ 確認（試し送信）→ 予約・送信 → 結果
//   送り先は、SHOBO のリスト管理の会社・リード（mc_call_leads）から選ぶ。新しい保存先は作らず、次の3つの入口を使う。
//     ・保存した絞り込み（グループ。mc_cut_saved → mccuts.js の cutGroupOf / cutsLeads）
//     ・リスト（mc_call_lists。今日かけるリストなど）
//     ・会社名で探して選ぶ（mc_call_leads）
//   送った記録は mc_bulk_items に残し、架電画面の時系列（server/mccall.js の tl）にも出す。フォーム営業の本物の送信は、
//   すでにある1社ずつのフォーム送信（server/mcform.js の formRun・mc_form_sends）をそのまま使う。
//
// 安全の決まり（外へ出す前に必ず守る）：
//   ・実際に送るのは環境変数が OFF の間は止めてある（MC_BULK_MAIL_SEND・MC_FORMSALES_SEND が "1" のときだけ）。OFF のあいだは
//     「送ったことにする」記録（dry）だけを残し、メールもフォームも外へは1通も出ない。試し送信は社内のアドレス宛だけ。
//   ・メールは特定電子メール法の表示（送信者の正式名称・住所・窓口・配信停止の手段）を本文に必ず付ける。配信停止した宛先には二度と送らない
//     （予約のときと、送る直前にもう一度確かめる）。
//   ・アポ禁・直近3か月以内に断られた会社・同じ会社への重ね送りは、送り先から外す（理由つきで見える）。
//   ・フォームは「営業お断り」の記載がある窓口・ロボット確認のある窓口には送らない（破らない）。送信の間隔を空け、1日の上限を設ける。
//   ・AI は呼ばない。有料の API も使わない。フォームを探すのは、相手のホームページを数ページ取るだけ（robots.txt を守る）。
//   ・フォームの本物の送信（ブラウザを動かす重い処理）は、夜の窓（日本時間21:00〜翌7:00）だけ動かす（mcnight.js）。
import { dbPool, normCompanyKey } from "./db.js";
import { inNight, nightState } from "./mcnight.js";
import { leadMails } from "./mcmail.js";
import * as C from "./mcbulkcore.js";
import { pickMail, SF_LEAD_ID } from "./mcbulksf.js";
import { ensureMcBulkReply, scanBulkReplies, KIND_LABEL } from "./mcbulkreply.js";

const P = () => dbPool();
const JSTDAY_SQL = `(date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (v, n = 300) => String(v ?? "").replace(/<[^>]*>/g, "").trim().slice(0, n);
export const STATUS_LABEL = { queued: "送る予定", sent: "送りました", dry: "送ったことにしました（実際には送っていません）", failed: "送れませんでした", skipped: "外しました", unsub: "配信停止" };

export async function ensureMcBulk(q) {
  await q(`CREATE TABLE IF NOT EXISTS mc_bulk_campaigns (
    id SERIAL PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
    subject TEXT, body TEXT, source JSONB, created_by TEXT, scheduled_at TIMESTAMPTZ, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now())`);
  await q(`CREATE TABLE IF NOT EXISTS mc_bulk_items (
    id SERIAL PRIMARY KEY, campaign_id INT NOT NULL, lead_id INT, company TEXT, person TEXT, to_addr TEXT, form_url TEXT,
    status TEXT NOT NULL DEFAULT 'queued', code TEXT, why TEXT, dry BOOLEAN NOT NULL DEFAULT false, sent_at TIMESTAMPTZ,
    probe JSONB, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE (campaign_id, lead_id))`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_items_lead ON mc_bulk_items(lead_id, sent_at DESC)`);
  await q(`CREATE INDEX IF NOT EXISTS ix_mc_bulk_items_camp ON mc_bulk_items(campaign_id, status)`);
  // 配信停止の台帳。消す道は作らない（「二度と送らない」を人の操作で外せないようにする）
  await q(`CREATE TABLE IF NOT EXISTS mc_mail_optout (addr TEXT PRIMARY KEY, reason TEXT, source TEXT, campaign_id INT, at TIMESTAMPTZ DEFAULT now())`);
  // 送り先のアドレスを kinbot と SF のどちらから取ったか（2026-12-26）：違うときは、もう一方も控えておき、画面で選び直せるようにする
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS alt_addr TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS alt_src TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS pick_src TEXT`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS sf_at TIMESTAMPTZ`);
  await q(`ALTER TABLE mc_bulk_items ADD COLUMN IF NOT EXISTS sf_checked BOOLEAN`);
  await q(`ALTER TABLE mc_bulk_campaigns ADD COLUMN IF NOT EXISTS note TEXT`);   // 止まっている理由（準備が足りない・上限・SF が読めない）
  await ensureMcBulkReply(q);   // 返信・配信停止の希望・不達の控え（server/mcbulkreply.js）
}

// 配信停止の台帳に入れる（リンク・返信の自動判定・人の登録のどれも同じ入口。消す道は作らない）
export async function optOutAddr(addr, campaignId, source) {
  await P().query(`INSERT INTO mc_mail_optout (addr, reason, source, campaign_id) VALUES ($1,$2,$3,$4) ON CONFLICT (addr) DO NOTHING`, [addr, "本人の申し出", source, campaignId || null]);
  await P().query(`UPDATE mc_bulk_items SET status='unsub', code='optout', why='配信停止の申し出があるため送りません' WHERE to_addr=$1 AND status='queued'`, [addr]);
}

/* ============ 送り先を集める ============ */
const WEB_FIELD = /url|web|hp$|homepage|site|ホームページ|サイト/i;
const isHttp = (v) => /^https?:\/\/[^\s]+$/i.test(String(v ?? "").trim());
export function webOf(row, data = {}) {
  const w = String((row.info && row.info.web) || "").trim(); if (isHttp(w)) return w;
  for (const [k, v] of Object.entries(data || {})) if (typeof v === "string" && WEB_FIELD.test(k) && isHttp(v)) return v.trim();
  return "";
}
// リスト管理（BALES）の行の中身は mochica_bales_rows にある。まとめて1回で読む
async function dataOf(rows) {
  const out = new Map(); const b = rows.filter((r) => r.src === "bales" && String(r.src_key).includes("|"));
  if (b.length) {
    const pairs = new Set(b.map((r) => r.src_key));
    const got = (await P().query(`SELECT list_key, row_key, data FROM mochica_bales_rows WHERE list_key = ANY($1) AND row_key = ANY($2)`,
      [[...new Set(b.map((r) => r.src_key.split("|")[0]))], [...new Set(b.map((r) => r.src_key.split("|")[1]))]]).catch(() => ({ rows: [] }))).rows;
    for (const g of got) if (pairs.has(`${g.list_key}|${g.row_key}`)) out.set(`${g.list_key}|${g.row_key}`, g.data || {});
  }
  for (const r of rows) if (!out.has(r.src_key)) out.set(r.src_key, r.data || {});
  return out;
}
const LEAD_COLS = `c.id, c.company, c.person, c.phone, c.sf_lead_id, c.src, c.src_key, c.data, c.hearing, c.info, c.list_id, c.last_outcome, c.last_at, c.created_at`;
export async function resolveSource(source, deps) {
  const s = source || {};
  if (s.type === "group") {
    const g = await deps.cutGroupOf(s.id); if (!g) throw Object.assign(new Error("この絞り込み（グループ）が見つかりません。画面を読み直してください"), { status: 404 });
    const ids = (await deps.cutsLeads(g.filters)).map((r) => r.id).slice(0, 5000);
    return { label: `グループ「${g.name}」`, rows: ids.length ? (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.id = ANY($1)`, [ids])).rows : [] };
  }
  if (s.type === "list") {
    const l = (await P().query(`SELECT id, name FROM mc_call_lists WHERE id=$1`, [parseInt(s.id, 10) || 0])).rows[0];
    if (!l) throw Object.assign(new Error("このリストが見つかりません。画面を読み直してください"), { status: 404 });
    return { label: `リスト「${l.name}」`, rows: (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.list_id=$1 AND NOT c.done LIMIT 5000`, [l.id])).rows };
  }
  if (s.type === "leads") {
    const ids = [...new Set((Array.isArray(s.ids) ? s.ids : []).map((x) => parseInt(x, 10)).filter((x) => x > 0))].slice(0, 2000);
    return { label: `選んだ会社（${ids.length}社）`, rows: ids.length ? (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.id = ANY($1)`, [ids])).rows : [] };
  }
  throw Object.assign(new Error("送り先の選び方が分かりません。グループ・リスト・会社のどれかを選んでください"), { status: 400 });
}

/* ============ 外す理由を調べる（メール・フォーム共通） ============ */
// 送らない理由は、送り先を決めるとき（ここ）と、送る直前（sendOne）の2回確かめる
export async function evaluate(kind, rows, deps, { campaignId = 0, now = new Date(), user = "" } = {}) {
  rows = [...rows].sort((a, b) => a.id - b.id);   // 同じ会社が2行あるとき、毎回同じ行（番号の小さいほう）を残す
  const ids = rows.map((r) => r.id);
  const bans = await deps.banHitIds(rows).catch(() => new Map());
  const declined = new Map((await P().query(`SELECT lead_id, max(created_at) AS at FROM mc_call_logs WHERE lead_id = ANY($1) AND outcome='reject' AND NOT undone AND created_at > now() - interval '${C.RECENT_DECLINE_DAYS} days' GROUP BY 1`, [ids]).catch(() => ({ rows: [] }))).rows.map((r) => [r.lead_id, r.at]));
  for (const r of rows) if (r.last_outcome === "reject" && r.last_at && !declined.has(r.id)) declined.set(r.id, r.last_at);
  const recent = new Map((await P().query(`SELECT i.lead_id, max(i.sent_at) AS at FROM mc_bulk_items i JOIN mc_bulk_campaigns k ON k.id = i.campaign_id
      WHERE i.lead_id = ANY($1) AND k.kind=$2 AND i.status='sent' AND NOT i.dry GROUP BY 1`, [ids, kind]).catch(() => ({ rows: [] }))).rows.map((r) => [r.lead_id, r.at]));
  if (kind === "form") for (const r of (await P().query(`SELECT lead_id, max(created_at) AS at FROM mc_form_sends WHERE lead_id = ANY($1) AND status IN ('sent','unsure') GROUP BY 1`, [ids]).catch(() => ({ rows: [] }))).rows)
    if (!recent.has(r.lead_id) || new Date(r.at) > new Date(recent.get(r.lead_id))) recent.set(r.lead_id, r.at);
  const pending = new Set((await P().query(`SELECT DISTINCT i.lead_id FROM mc_bulk_items i JOIN mc_bulk_campaigns k ON k.id = i.campaign_id
      WHERE i.lead_id = ANY($1) AND k.kind=$2 AND i.status='queued' AND k.status IN ('scheduled','running') AND i.campaign_id <> $3`, [ids, kind, campaignId]).catch(() => ({ rows: [] }))).rows.map((r) => r.lead_id));
  const data = await dataOf(rows);
  const picks = rows.map((r) => ({ r, d: data.get(r.src_key) || {} }));
  // メールの宛先：kinbot が持っているアドレス（先が優先）と、SF のリード・取引先責任者の最新のアドレス・断りの印を、1回のまとめ問い合わせで読む
  const sfMap = kind === "mail" && deps.sfMails ? await deps.sfMails(rows, user).catch(() => null) : null;
  const plans = new Map(picks.map(({ r, d }) => {
    if (kind !== "mail") return [r.id, null];
    const kb = leadMails({ lead: r, data: d }).filter((m) => C.isAddr(m.addr) && !C.isOwnAddr(m.addr));
    const I = r.info || {}; const s0 = kb[0] && kb[0].src;
    const kbAt = (s0 === "edit" || s0 === "contact") && I.at ? I.at : s0 === "hear" ? (r.last_at || r.created_at) : r.created_at;
    return [r.id, pickMail({ kb, kbAt, sf: sfMap ? (sfMap.get(r.id) || null) : null })];
  }));
  const allAddrs = [...new Set([...plans.values()].filter(Boolean).flatMap((p) => p.order.map((o) => o.addr)))];
  const optSet = async (sql) => new Set(allAddrs.length ? (await P().query(sql, [allAddrs])).rows.map((r) => r.addr) : []);
  const opt = await optSet(`SELECT addr FROM mc_mail_optout WHERE addr = ANY($1)`);
  const bounced = await optSet(`SELECT addr FROM mc_mail_bounce WHERE addr = ANY($1)`).catch(() => new Set());
  const held = await optSet(`SELECT DISTINCT addr FROM mc_bulk_replies WHERE hold AND review IS NULL AND addr = ANY($1)`).catch(() => new Set());
  const seenCo = new Set(); const out = [];
  for (const { r, d } of picks) {
    const pk = plans.get(r.id); const order = pk ? pk.order : [];
    // 先頭から、配信停止・確認待ち・不達のどれでもないアドレスを1つ選ぶ（全部だめなら、いちばん強い理由で外す：配信停止 ＞ 確認待ち ＞ 不達）
    const chosen = order.find((o) => !opt.has(o.addr) && !held.has(o.addr) && !bounced.has(o.addr));
    const alt = chosen ? order.find((o) => o.addr !== chosen.addr && o.src !== chosen.src && !opt.has(o.addr) && !held.has(o.addr) && !bounced.has(o.addr)) : null;
    const addr = chosen ? chosen.addr : "";
    const f = { banned: bans.has(r.id), bannedWhy: bans.get(r.id) || "", declinedAt: declined.get(r.id) || null, recentSent: recent.get(r.id) || null, pendingElsewhere: pending.has(r.id),
      optedOut: kind === "mail" && !addr && order.some((o) => opt.has(o.addr)), held: kind === "mail" && !addr && order.some((o) => held.has(o.addr)), bounced: kind === "mail" && !addr && order.some((o) => bounced.has(o.addr)),
      sfOptedOut: !!(pk && pk.sfOptedOut), addr: addr || (order[0] && order[0].addr) || "", url: kind === "form" ? webOf(r, d) : "", now };
    let v = C.decideTarget(kind, f);
    // 同じ会社が2行あっても、1社に1通（会社名の揺れをそろえた鍵で見る）
    const ck = normCompanyKey(r.company || "") || `lead:${r.id}`;
    if (v.ok && seenCo.has(ck)) v = { ok: false, code: "dupco", why: "同じ会社がこの配信にすでに入っています" };
    if (v.ok) seenCo.add(ck);
    const hasSf = !!(kind === "mail" && deps.sfMails && SF_LEAD_ID.test(String(r.sf_lead_id || "")));   // SF を問い合わせられなかった場合も「未確認」に数える
    out.push({ lead: r, to: kind === "mail" ? f.addr : "", url: f.url, ...v, alt: alt ? alt.addr : "", altSrc: alt ? alt.src : "", pick: chosen ? chosen.src : "", differs: !!(pk && pk.differs), sfAt: pk && pk.sfAt, sfChecked: !!(pk && pk.sfChecked), sfFailed: hasSf && !(pk && pk.sfChecked) });
  }
  out.sf = { calls: sfMap ? sfMap.calls || 0 : 0, failed: sfMap ? sfMap.failed || 0 : 0 };
  return out;
}

/* ============ フォームを探す（相手のホームページを数ページ取るだけ。ブラウザは動かさない） ============ */
const MAX_FETCH = 5, FETCH_MS = 12000, MAX_BYTES = 600000;
const _robots = new Map();   // host → robots.txt の中身（1回の起動のあいだだけ覚える）
const UA = "SHOBO-form-check/1.0";
async function politeGet(url, fetchFn) {
  let u; try { u = new URL(url); } catch { return { error: "URL の形が正しくありません" }; }
  if (!/^https?:$/.test(u.protocol)) return { error: "http・https 以外は取りません" };
  if (!_robots.has(u.host)) {
    let txt = ""; try { const r = await fetchFn(`${u.origin}/robots.txt`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(FETCH_MS) }); if (r.ok) txt = (await r.text()).slice(0, 100000); } catch { /* 読めなければ制限なしとみなす */ }
    _robots.set(u.host, txt);
  }
  if (!C.robotsAllows(_robots.get(u.host), u.pathname)) return { blocked: true };
  try {
    const r = await fetchFn(u.toString(), { headers: { "user-agent": UA, accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(FETCH_MS) });
    if (!r.ok) return { status: r.status, error: `取得できませんでした（${r.status}）` };
    if (!/html|text/i.test(r.headers.get("content-type") || "text/html")) return { status: r.status, error: "HTML ではありません" };
    return { status: r.status, finalUrl: r.url || u.toString(), html: (await r.text()).slice(0, MAX_BYTES) };
  } catch (e) { return { error: `取得できませんでした（${String(e.message || e).slice(0, 60)}）` }; }
}
// 1社ぶんの問い合わせフォームを探す。順番：トップ（営業お断りを読む）→ 問い合わせリンク → 推測の URL。取るのは最大5ページ
export async function probeForm(homepage, { fetchFn = fetch, gapMs = 1500 } = {}) {
  const visited = []; let ban = { level: "none", rule: "", evidence: "" }; let n = 0;
  const get = async (u) => { if (n > 0) await sleep(gapMs); n++; return politeGet(u, fetchFn); };
  const top = await get(homepage);
  if (top.blocked) return { status: "blocked", note: "相手サイトの robots.txt が取得を禁止しています。手で確かめてください", visited, ban };
  if (!top.html) return { status: "error", note: top.error || "ホームページを取得できませんでした", visited, ban };
  visited.push(top.finalUrl); const tb = C.detectSalesBan(top.html); if (tb.level !== "none") ban = tb;
  if (ban.level === "ban") return { status: "sales_ban", note: `トップページに営業お断りの記載があります（${ban.rule}）`, visited, ban };
  const base = top.finalUrl || homepage; let origin = ""; try { origin = new URL(base).origin; } catch { /* 無視 */ }
  const cands = []; const seen = new Set([base]); const add = (u) => { const k = u.replace(/#.*$/, ""); if (k && !seen.has(k)) { seen.add(k); cands.push(k); } };
  for (const l of C.findContactLinks(base, top.html)) add(l.url);
  for (const p of C.GUESS_PATHS) if (origin) add(origin + p);
  if (C.looksLikeInquiryForm(top.html)) return { status: "found", formUrl: base, captcha: C.hasCaptcha(top.html), note: "トップページに問い合わせフォームがありました", visited, ban };
  for (let i = 0; i < cands.length && n < MAX_FETCH; i++) {
    const pg = await get(cands[i]); if (!pg.html) continue; visited.push(pg.finalUrl || cands[i]);
    const pb = C.detectSalesBan(pg.html);
    if (pb.level === "ban") return { status: "sales_ban", formUrl: pg.finalUrl, note: `問い合わせページに営業お断りの記載があります（${pb.rule}）`, visited, ban: pb };
    if (pb.level === "warn" && ban.level === "none") ban = pb;
    if (C.looksLikeInquiryForm(pg.html)) return { status: "found", formUrl: pg.finalUrl || cands[i], captcha: C.hasCaptcha(pg.html), note: "問い合わせフォームを確認しました", visited, ban };
    for (const l of C.findContactLinks(pg.finalUrl || cands[i], pg.html).slice(0, 2)) if (!seen.has(l.url)) { seen.add(l.url); cands.splice(i + 1, 0, l.url); }
  }
  return { status: "no_form", note: "問い合わせフォームを見つけられませんでした（JavaScript で描かれるフォームは読めません）。送るときにブラウザでもう一度探します", visited, ban };
}

/* ============ 1件送る（メール・フォーム共通の入口。外へ出す前の関門はここ） ============ */
export function buildMail({ campaign, item, identity, senderName, unsubBase, secret, replyTo }) {
  const vars = { 会社名: item.company || "", 担当者: item.person || "ご担当者", 差出人: senderName || "", 差出人の会社名: identity.legalName || "" };
  const subject = C.noBreaks(C.mergeText(campaign.subject, vars));
  const url = unsubBase && secret ? `${unsubBase}/api/mccall/bulk/unsub?t=${C.makeUnsubToken(item.to_addr, campaign.id, secret)}` : "";
  const opt = { url, replyTo };
  const body = C.withFooter(C.mergeText(campaign.body, vars), C.buildFooter(identity, opt));
  return { subject, body, headers: C.unsubHeaders(opt), unsubUrl: url };
}
async function record(itemId, patch) {
  const keys = Object.keys(patch); const set = keys.map((k, i) => `${k}=$${i + 2}`).join(", ");
  await P().query(`UPDATE mc_bulk_items SET ${set} WHERE id=$1`, [itemId, ...keys.map((k) => patch[k])]);
}
async function usedToday(kind) {
  return +((await P().query(`SELECT count(*) AS n FROM mc_bulk_items i JOIN mc_bulk_campaigns k ON k.id = i.campaign_id WHERE k.kind=$1 AND i.status='sent' AND NOT i.dry AND i.sent_at >= ${JSTDAY_SQL}`, [kind])).rows[0].n);
}
// item を1件送る（またはフラグ OFF なら「送ったことにする」）。戻り値：{ stop } 上限に達したら true
const _sfWait = new Map();
export async function sendOne(campaign, item, deps, env = process.env) {
  const kind = campaign.kind; const identity = C.normalizeIdentity((await deps.getSettings().catch(() => ({}))).mcBulkIdentity);
  // 送る直前にもう一度、配信停止・アポ禁・断りを確かめる（予約のあとに増えたものを逃さない）
  const lead = (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.id=$1`, [item.lead_id])).rows[0];
  if (!lead) { await record(item.id, { status: "skipped", code: "gone", why: "この会社はリストから無くなっています" }); return {}; }
  const [ev] = await evaluate(kind, [lead], deps, { campaignId: campaign.id, user: campaign.created_by });
  const recheck = ev && !ev.ok && ev.code !== "pending" ? ev : null;
  if (recheck) { await record(item.id, { status: recheck.code === "optout" ? "unsub" : "skipped", code: recheck.code, why: recheck.why }); return {}; }
  if (kind === "mail" && (await P().query(`SELECT 1 FROM mc_mail_optout WHERE addr=$1`, [C.normAddr(item.to_addr)])).rowCount) { await record(item.id, { status: "unsub", code: "optout", why: "配信停止の申し出があるため、二度と送りません" }); return {}; }
  if (kind === "mail") {
    // 選んだアドレスそのものが、届かなかった・返信で配信停止かもしれないと読まれたものなら送らない（SF の更新で別のアドレスに替えた場合も、ここで見る）
    const a = C.normAddr(item.to_addr);
    if ((await P().query(`SELECT 1 FROM mc_mail_bounce WHERE addr=$1`, [a])).rowCount) { await record(item.id, { status: "skipped", code: "bounced", why: "前に送ったとき届かなかった（不達）アドレスのため、送りません" }); return {}; }
    if ((await P().query(`SELECT 1 FROM mc_bulk_replies WHERE addr=$1 AND hold AND review IS NULL`, [a])).rowCount) { await record(item.id, { status: "skipped", code: "hold", why: "返信に配信停止らしい言葉があり、確認待ちです" }); return {}; }
  }
  const gate = C.sendGate({ kind, flag: kind === "mail" ? C.mailSendOn(env) : C.formSendOn(env), used: await usedToday(kind), cap: kind === "mail" ? C.mailDailyCap(env) : C.formDailyCap(env) });
  if (gate.stop) return { stop: true, why: gate.why };
  // 実際に外へ出すときは、配信停止リンクの住所と署名の鍵がそろっていないと送らない（片方でも欠けると、リンクが作れない・偽造できてしまう）。止めて、理由を残す
  if (gate.send && kind === "mail") {
    const bl = C.sendBlockers({ kind, publicUrl: deps.publicUrl(), secret: deps.secret() });
    if (bl.length) return { stop: true, why: bl.map((b) => b.why).join("／") };
    // SF を読めなかった宛先は、断りの印を確かめられていない。実際に送るときは待つ（次の見回りでもう一度読む）
    if (ev && ev.sfFailed) {
      // 1件が読めないだけで配信全体が止まり続けないように、3回待っても読めなければその1件だけ外す（送らない側に倒す）
      const n = (_sfWait.get(item.id) || 0) + 1; _sfWait.set(item.id, n);
      if (n >= 3) { _sfWait.delete(item.id); await record(item.id, { status: "skipped", code: "sfunread", why: "SF を読めず、メール配信を断っている印を確かめられなかったので外しました（SF にリードが無い・連携切れなど）" }); return {}; }
      return { wait: true, why: "SF を読めなかったので、メール配信を断っている印を確かめられません。少し待って、もう一度読みます" };
    }
  }
  const names = await deps.nameMap().catch(() => new Map());
  const senderName = names.get(campaign.created_by) || campaign.created_by;
  if (kind === "mail") {
    const m = buildMail({ campaign, item, identity, senderName, unsubBase: deps.publicUrl(), secret: deps.secret(), replyTo: identity.contactEmail || campaign.created_by });
    if (!gate.send) { await record(item.id, { status: "dry", dry: true, sent_at: new Date(), why: gate.why }); return {}; }
    try {
      const g = await deps.sendMail(campaign.created_by, { to: item.to_addr, subject: m.subject, bodyText: m.body, extraHeaders: m.headers });
      // 返信・不達を後から結びつけるために、Gmail のスレッド番号を控える（読むのはこのスレッドだけ）
      await record(item.id, { status: "sent", sent_at: new Date(), why: "", thread_id: (g && g.threadId) || null, gmail_id: (g && g.id) || null });
    } catch (e) { await record(item.id, { status: "failed", why: clip(e.message, 300) }); }
    return { paced: true };
  }
  // フォーム：本物の送信は重い（ブラウザ）ので夜の窓の中だけ。窓の外では送らず、次の夜に回す
  if (!gate.send) { await record(item.id, { status: "dry", dry: true, sent_at: new Date(), why: gate.why }); return {}; }
  if (!inNight()) return { wait: true };
  const vars = { 会社名: item.company || "", 担当者: item.person || "ご担当者", 差出人: senderName, 差出人の会社名: identity.legalName || "" };
  const subject = C.mergeText(campaign.subject, vars), body = C.mergeText(campaign.body, vars);
  const prof = await deps.formProfile(campaign.created_by, lead, { subject, body });
  if (!prof || !prof.ready) { await record(item.id, { status: "failed", why: "送る人の会社名・電話番号が分からないので送れません。フォーム送信の設定を確かめてください" }); return {}; }
  const r = await deps.formRun({ web: item.form_url, url: item.form_url, mode: "send", P: prof.P }).catch((e) => ({ ok: false, error: String(e.message || e) }));
  const st = r.status || (r.ok ? "sent" : "failed");
  await P().query(`INSERT INTO mc_form_sends (lead_id, sender, url, status, note, subject, body) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [lead.id, campaign.created_by, clip(r.url || item.form_url, 300), st, clip(r.error || r.note || "", 500), subject, body]).catch(() => {});
  await record(item.id, { status: st === "failed" ? "failed" : "sent", sent_at: new Date(), why: clip(st === "unsure" ? "送信を押しましたが、届いたか分かりません" : r.error || r.note || "", 300) });
  return { paced: true };
}

/* ============ 送る前の準備（画面に出す・足りなければ実際には送らない） ============ */
// 値は返さない（画面にもログにも出さない）。「そろっているか」の真偽と、足りないときの直し方だけを返す。
const _gm = new Map();   // 送る人 → { at, v }（Google への問い合わせを1分に1回に抑える）
async function gmailOf(owner, deps) {
  if (!deps.gmailStatus) return null;
  const c = _gm.get(owner); if (c && Date.now() - c.at < (deps.gmailTtlMs ?? 60e3)) return c.v;
  const v = await deps.gmailStatus(owner).catch(() => null); _gm.set(owner, { at: Date.now(), v }); return v;
}
// 実際に送るとき（フラグ ON）に、1つでも足りなければ断る項目
export async function blockersFor(c, deps) {
  const out = C.sendBlockers({ kind: c.kind, publicUrl: deps.publicUrl(), secret: deps.secret() });
  if (c.kind === "mail") {
    const g = await gmailOf(String(c.created_by || "").toLowerCase(), deps);
    if (g && !g.connected) out.push({ key: "gmail", why: "送る人の Google 連携がありません。連携してから送ってください" });
    else if (g && g.scopesKnown && !g.canSend) out.push({ key: "gmailSend", why: "送る人の Google 連携に、メールを送る許可がありません。連携し直してください" });
  }
  return out;
}
export async function readinessOf(c, deps, identityErrors = []) {
  if (c.kind !== "mail") return { items: [], blocking: false, real: C.formSendOn() };   // フォーム営業には、配信停止リンクも Gmail も要らない
  const items = []; const add = (key, label, ok, fix, o = {}) => items.push({ key, label, ok, level: ok ? "ok" : (o.warn ? "warn" : "ng"), fix: ok ? "" : fix });
  const url = String(deps.publicUrl() || "");
  add("publicUrl", "配信停止リンクの住所（PUBLIC_URL）", !!url, "Railway の環境変数 PUBLIC_URL に、この画面の住所（https:// で始まるもの）を入れてください。管理者に頼んでください");
  if (url && !/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(url)) add("publicUrlHttps", "配信停止リンクの住所が https:// で始まる", false, "メールを受け取った人が開くので、https:// で始まる住所にしてください", { warn: true });
  add("secret", "配信停止リンクの署名の鍵（SESSION_SECRET）", !!String(deps.secret() || "").trim(), "Railway の環境変数 SESSION_SECRET が空です。管理者に頼んで入れてください（空のあいだは実際には送りません）");
  add("identity", "送信者の表示（名称・住所・窓口）", !identityErrors.length, "「送信者の表示」を入れてください（特定電子メール法で必須）");
  if (c.kind === "mail" && deps.gmailStatus) {
    const g = await gmailOf(String(c.created_by || "").toLowerCase(), deps);
    if (!g) add("gmail", "送る人の Google 連携", false, "Google の状態を確かめられませんでした。少し待って、画面を読み直してください", { warn: true });
    else {
      add("gmail", "送る人の Google 連携", !!g.connected, "送る人が、設定 → 連携 → Google 連携 で連携してください");
      if (g.connected && g.scopesKnown) {
        add("gmailSend", "メールを送る許可", !!g.canSend, "設定 → 連携 → Google 連携 で「連携解除」→「再連携」を行い、メールの項目を許可してください");
        add("gmailRead", "返信・不達の知らせを読む許可", !!g.canRead, "返信の自動判定が動きません。Google を連携し直して、メールを読む項目を許可してください", { warn: true });
      }
    }
    if (deps.sfStatus) {
      const s = await deps.sfStatus(c.created_by).catch(() => ({ connected: false }));
      add("sf", "SF の連携（最新のアドレスと断りの印を読む）", !!s.connected, "SF を読めないと、SF 側の新しいアドレスと断りの印が見えません。SF の連携を確かめてください", { warn: true });
      if (s.connected && (s.leadOpt === false || s.contactOpt === false)) add("sfOpt", "SF の「メール配信の除外」の項目が見える", false, "SF のリード／取引先責任者で HasOptedOutOfEmail の項目が見えません。見えるまで、SF の断りの印は使えません（管理者に項目の権限を頼んでください）", { warn: true });
    }
  }
  return { items, blocking: items.some((i) => i.level === "ng"), real: c.kind === "mail" ? C.mailSendOn() : C.formSendOn() };
}

// 予約の時刻が来た配信を進める。1回の呼び出しで、上限か間隔か窓が許すところまで
let _busy = false;
export async function runDue(deps, { env = process.env, now = new Date(), sleepFn = sleep } = {}) {
  if (_busy) return { busy: true }; _busy = true; let did = 0;
  try {
    const camps = (await P().query(`SELECT * FROM mc_bulk_campaigns WHERE status IN ('scheduled','running') AND scheduled_at <= $1 ORDER BY scheduled_at LIMIT 5`, [now])).rows;
    for (const c of camps) {
      // 実際に外へ出す配信は、準備（配信停止リンクの住所・署名の鍵・送る人の Gmail）がそろっていなければ始めない（予約のまま残し、理由を画面に出す）
      const real = c.kind === "mail" ? C.mailSendOn(env) : C.formSendOn(env);
      if (real && c.kind === "mail") {
        const bl = await blockersFor(c, deps).catch(() => []);
        if (bl.length) { await P().query(`UPDATE mc_bulk_campaigns SET note=$2 WHERE id=$1`, [c.id, bl.map((b) => b.why).join("／").slice(0, 400)]); continue; }
      }
      if (c.status === "scheduled") await P().query(`UPDATE mc_bulk_campaigns SET status='running', started_at=now() WHERE id=$1`, [c.id]);
      // 送り始めに、この配信の宛先ぶんの SF を1回のまとめ問い合わせで先読みする（送る直前の確かめが、1件ずつ SF を呼ばないように）
      if (c.kind === "mail" && deps.sfMails) { const lr = (await P().query(`SELECT ${LEAD_COLS} FROM mc_call_leads c WHERE c.id IN (SELECT lead_id FROM mc_bulk_items WHERE campaign_id=$1 AND status='queued')`, [c.id])).rows; await deps.sfMails(lr, c.created_by).catch(() => {}); }
      let guard = 0;
      while (guard++ < 500) {
        const it = (await P().query(`SELECT * FROM mc_bulk_items WHERE campaign_id=$1 AND status='queued' ORDER BY id LIMIT 1`, [c.id])).rows[0];
        if (!it) { await P().query(`UPDATE mc_bulk_campaigns SET status='done', finished_at=now(), note=NULL WHERE id=$1`, [c.id]); break; }
        const cur = (await P().query(`SELECT status FROM mc_bulk_campaigns WHERE id=$1`, [c.id])).rows[0];
        if (!cur || cur.status !== "running") break;   // 止められた
        const r = await sendOne(c, it, deps, env); did++;
        if (r.stop || r.wait) { await P().query(`UPDATE mc_bulk_campaigns SET note=$2 WHERE id=$1`, [c.id, String(r.why || "").slice(0, 400)]); break; }
        if (r.paced) await sleepFn(c.kind === "mail" ? C.mailGapMs(env) : C.formGapMs(env));
      }
    }
    return { did };
  } finally { _busy = false; }
}

/* ============ 架電画面の時系列に出す ============ */
export async function bulkTimeline(leadId, names, blindUser = null) {
  const rows = (await P().query(`SELECT i.*, k.kind, k.name, k.created_by FROM mc_bulk_items i JOIN mc_bulk_campaigns k ON k.id=i.campaign_id
    WHERE i.lead_id=$1 AND i.status IN ('sent','dry','failed','unsub') ${blindUser ? "AND k.created_by=$2" : ""} ORDER BY COALESCE(i.sent_at, i.created_at) DESC LIMIT 20`, blindUser ? [leadId, blindUser] : [leadId]).catch(() => ({ rows: [] }))).rows;
  const rep = (await P().query(`SELECT r.*, k.name FROM mc_bulk_replies r JOIN mc_bulk_campaigns k ON k.id=r.campaign_id WHERE r.lead_id=$1 AND r.kind <> 'auto' ${blindUser ? "AND k.created_by=$2" : ""} ORDER BY r.at DESC LIMIT 20`, blindUser ? [leadId, blindUser] : [leadId]).catch(() => ({ rows: [] }))).rows;
  const repRows = rep.map((r) => ({ at: r.at || r.created_at, src: "kinbot", who: "先方", title: "メール一斉配信への返信", text: [KIND_LABEL[r.kind] || r.kind, r.hold && !r.review ? "（配信停止かどうか確認待ち）" : "", r.addr ? `：${r.addr}` : "", r.excerpt ? `\n${r.excerpt}` : r.evidence ? `\n${r.evidence}` : "", `\n配信：${r.name}`].join("") }));
  return [...repRows, ...rows.map((s) => ({ at: s.sent_at || s.created_at, src: "kinbot", who: names.get(String(s.created_by || "").toLowerCase()) || s.created_by,
    title: s.kind === "mail" ? "メール一斉配信" : "フォーム営業",
    text: [`${STATUS_LABEL[s.status] || s.status}${s.to_addr ? `：${s.to_addr}` : ""}`, s.kind === "form" && s.form_url ? s.form_url : "", s.why, `配信：${s.name}`].filter(Boolean).join("\n") }))].sort((a, b) => new Date(b.at) - new Date(a.at));
}

/* ============ API ============ */
const view = (c) => ({ id: c.id, kind: c.kind, name: c.name, status: c.status, subject: c.subject || "", body: c.body || "", source: c.source || null, createdBy: c.created_by, scheduledAt: c.scheduled_at, startedAt: c.started_at, finishedAt: c.finished_at, createdAt: c.created_at });
const MAIL_TEMPLATE = { subject: "{会社名}様 新卒採用のご支援について", body: "{会社名}\n{担当者}様\n\nはじめてご連絡いたします。{差出人の会社名}の{差出人}と申します。\n\n新卒採用の母集団づくりから選考の歩留まりまでを、一つの画面で管理できるサービス「MOCHICA」をご案内したく、メールをお送りしました。\n\n詳しい資料をお送りすることもできます。ご関心がありましたら、このメールへのご返信でお知らせください。\n\nどうぞよろしくお願いいたします。" };
const FORM_TEMPLATE = { subject: "新卒採用のご支援について", body: "{会社名}\n{担当者}様\n\nはじめてご連絡いたします。{差出人の会社名}の{差出人}と申します。\n\n新卒採用の母集団づくりから選考の歩留まりまでを、一つの画面で管理できるサービス「MOCHICA」を提供しております。採用のご担当の方にご覧いただければと思い、こちらのフォームからご連絡しました。\n\n詳しい資料をお送りすることもできます。ご不要でしたら、このご連絡は破棄してください。\n\nどうぞよろしくお願いいたします。" };

export const replyAutoOn = async (deps) => process.env.MC_BULK_REPLY_AUTO === "1" || ((await deps.getSettings().catch(() => ({}))).mcBulkReplyAuto === true);
export const runReplyScan = (deps, campaignId = null) => scanBulkReplies({ P: P(), searchThreads: deps.gmailSearch, getThread: deps.gmailThread, optOut: optOutAddr }, { campaignId });

export function registerMcBulk(app, deps) {
  const { guard, adminOnly, me } = deps;
  const base = "/api/mccall/bulk";
  const load = async (id) => (await P().query(`SELECT * FROM mc_bulk_campaigns WHERE id=$1`, [parseInt(id, 10) || 0])).rows[0] || null;
  const need = async (req, res) => { const c = await load(req.params.id); if (!c) { res.status(404).json({ error: "この配信が見つかりません。画面を読み直してください" }); return null; } return c; };
  const counts = async (id) => Object.fromEntries((await P().query(`SELECT status, count(*) AS n FROM mc_bulk_items WHERE campaign_id=$1 GROUP BY 1`, [id])).rows.map((r) => [r.status, +r.n]));
  const identityOf = async () => C.normalizeIdentity((await deps.getSettings().catch(() => ({}))).mcBulkIdentity);

  app.get(`${base}/state`, guard(async (req, res) => {
    const kind = req.query.kind === "form" ? "form" : "mail"; const id = await identityOf(); const v = C.validateIdentity(id);
    res.json({ ok: true, kind, admin: !!deps.isAdmin(req), sendOn: kind === "mail" ? C.mailSendOn() : C.formSendOn(), cap: kind === "mail" ? C.mailDailyCap() : C.formDailyCap(), used: await usedToday(kind).catch(() => 0),
      gapSec: Math.round((kind === "mail" ? C.mailGapMs() : C.formGapMs()) / 1000), identity: id, identityErrors: v.errors, identityWarnings: v.warnings, unsubUrlReady: !!deps.publicUrl(), secretReady: !!String(deps.secret() || "").trim(), replyAuto: await replyAutoOn(deps),
      night: kind === "form" ? nightState(undefined, { jobs: false }) : null, template: kind === "mail" ? MAIL_TEMPLATE : FORM_TEMPLATE, optouts: +((await P().query(`SELECT count(*) AS n FROM mc_mail_optout`)).rows[0].n) });
  }));
  app.put(`${base}/identity`, adminOnly(async (req, res) => {
    const id = C.normalizeIdentity(req.body); const v = C.validateIdentity(id);
    if (v.errors.length) return res.status(400).json({ error: v.errors.join("／") });
    await deps.saveSettings({ mcBulkIdentity: id }); res.json({ ok: true, identity: id, warnings: v.warnings });
  }));
  // 送り先の入口：保存した絞り込み・リスト・会社名で探す
  app.get(`${base}/sources`, guard(async (_req, res) => {
    const groups = (await P().query(`SELECT id, name FROM mc_cut_saved ORDER BY created_at DESC LIMIT 100`).catch(() => ({ rows: [] }))).rows;
    const lists = (await P().query(`SELECT l.id, l.name, (SELECT count(*) FROM mc_call_leads c WHERE c.list_id=l.id AND NOT c.done) AS n FROM mc_call_lists l WHERE NOT l.closed ORDER BY l.id DESC LIMIT 100`).catch(() => ({ rows: [] }))).rows.map((r) => ({ id: r.id, name: r.name, n: +r.n }));
    res.json({ ok: true, groups, lists });
  }));
  app.get(`${base}/find`, guard(async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 60); if (q.length < 2) return res.json({ ok: true, items: [] });
    const rows = (await P().query(`SELECT id, company, person FROM mc_call_leads WHERE company ILIKE $1 ORDER BY id DESC LIMIT 30`, [`%${q.replace(/[%_\\]/g, "\\$&")}%`])).rows;
    res.json({ ok: true, items: rows });
  }));
  app.get(`${base}/campaigns`, guard(async (req, res) => {
    const kind = req.query.kind === "form" ? "form" : "mail";
    const rows = (await P().query(`SELECT k.*, (SELECT count(*) FROM mc_bulk_items i WHERE i.campaign_id=k.id) AS total,
      (SELECT count(*) FILTER (WHERE status IN ('sent','dry')) FROM mc_bulk_items i WHERE i.campaign_id=k.id) AS done FROM mc_bulk_campaigns k WHERE k.kind=$1 ORDER BY k.id DESC LIMIT 60`, [kind])).rows;
    res.json({ ok: true, items: rows.map((r) => ({ ...view(r), total: +r.total, done: +r.done })) });
  }));
  app.post(`${base}/campaigns`, adminOnly(async (req, res) => {
    const kind = req.body && req.body.kind === "form" ? "form" : "mail"; const T = kind === "mail" ? MAIL_TEMPLATE : FORM_TEMPLATE;
    const name = clip((req.body || {}).name, 60) || (kind === "mail" ? "新しいメール配信" : "新しいフォーム営業");
    const r = (await P().query(`INSERT INTO mc_bulk_campaigns (kind, name, subject, body, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [kind, name, T.subject, T.body, me(req)])).rows[0];
    res.json({ ok: true, item: view(r) });
  }));
  app.get(`${base}/campaigns/:id`, guard(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const items = (await P().query(`SELECT id, lead_id, company, person, to_addr, form_url, status, code, why, dry, sent_at, probe, alt_addr, alt_src, pick_src, sf_at, sf_checked, reply, reply_at FROM mc_bulk_items WHERE campaign_id=$1 ORDER BY (status='queued') DESC, id LIMIT 800`, [c.id])).rows;
    // 返信の集計（自動応答は返信に数えず、別に出す）と、確認待ちの返信
    const rc = Object.fromEntries((await P().query(`SELECT kind, count(*) AS n FROM mc_bulk_replies WHERE campaign_id=$1 GROUP BY 1`, [c.id])).rows.map((r) => [r.kind, +r.n]));
    const holds = (await P().query(`SELECT r.id, r.lead_id, r.addr, r.at, r.kind, r.evidence, r.excerpt, i.company FROM mc_bulk_replies r LEFT JOIN mc_bulk_items i ON i.id=r.item_id WHERE r.campaign_id=$1 AND r.hold AND r.review IS NULL ORDER BY r.at DESC LIMIT 50`, [c.id])).rows;
    res.json({ ok: true, item: view(c), note: c.note || "", counts: await counts(c.id), replyCounts: { reply: rc.reply || 0, optout: rc.optout || 0, bounce: rc.bounce || 0, auto: rc.auto || 0, hold: holds.length }, holds, items });
  }));
  app.put(`${base}/campaigns/:id`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    if (c.status !== "draft") return res.status(409).json({ error: "予約した配信は直せません。いったん取り消してから直してください" });
    const b = req.body || {};
    const r = (await P().query(`UPDATE mc_bulk_campaigns SET name=COALESCE($2,name), subject=COALESCE($3,subject), body=COALESCE($4,body) WHERE id=$1 RETURNING *`,
      [c.id, b.name != null ? clip(b.name, 60) : null, b.subject != null ? String(b.subject).slice(0, 300) : null, b.body != null ? String(b.body).slice(0, 8000) : null])).rows[0];
    res.json({ ok: true, item: view(r) });
  }));
  // 送り先を入れ直す（下書きのときだけ）。送ってよい会社は「送る予定」、外した会社は理由つきで残す
  app.post(`${base}/campaigns/:id/targets`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    if (c.status !== "draft") return res.status(409).json({ error: "予約した配信の送り先は変えられません。取り消してからやり直してください" });
    const src = await resolveSource((req.body || {}).source, deps);
    const ev = await evaluate(c.kind, src.rows, deps, { campaignId: c.id, user: me(req) });
    await P().query(`DELETE FROM mc_bulk_items WHERE campaign_id=$1`, [c.id]);
    for (const e of ev) await P().query(`INSERT INTO mc_bulk_items (campaign_id, lead_id, company, person, to_addr, form_url, status, code, why, alt_addr, alt_src, pick_src, sf_at, sf_checked) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING`,
      [c.id, e.lead.id, e.lead.company, e.lead.person, e.to, e.url, e.ok ? "queued" : "skipped", e.code, e.why, e.differs ? e.alt || null : null, e.differs ? e.altSrc || null : null, e.pick || null, e.sfAt || null, c.kind === "mail" ? e.sfChecked : null]);
    await P().query(`UPDATE mc_bulk_campaigns SET source=$2 WHERE id=$1`, [c.id, JSON.stringify({ ...((req.body || {}).source || {}), label: src.label })]);
    const why = {}; for (const e of ev) if (!e.ok) why[e.why] = (why[e.why] || 0) + 1;
    res.json({ ok: true, label: src.label, total: ev.length, queued: ev.filter((e) => e.ok).length, skipped: ev.filter((e) => !e.ok).length, why, sf: { calls: (ev.sf && ev.sf.calls) || 0, failed: (ev.sf && ev.sf.failed) || 0, differs: ev.filter((e) => e.ok && e.differs).length, optedOut: ev.filter((e) => e.code === "sfoptout").length } });
  }));
  // フォームを探す（先頭から10社ずつ。相手のサイトを数ページ取るだけで、送りはしない）
  app.post(`${base}/campaigns/:id/probe`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return; if (c.kind !== "form") return res.status(400).json({ error: "フォームを探すのはフォーム営業だけです" });
    if (c.status !== "draft") return res.status(409).json({ error: "予約した配信では探せません" });
    const todo = (await P().query(`SELECT * FROM mc_bulk_items WHERE campaign_id=$1 AND status='queued' AND probe IS NULL ORDER BY id LIMIT 10`, [c.id])).rows;
    let found = 0, cut = 0;
    for (const it of todo) {
      const r = await probeForm(it.form_url, { fetchFn: deps.fetchFn || fetch });
      const probe = { status: r.status, note: r.note, formUrl: r.formUrl || "", captcha: !!r.captcha, ban: r.ban && r.ban.level !== "none" ? r.ban : null, visited: (r.visited || []).slice(0, 6) };
      const stop = C.decideTarget("form", { url: it.form_url, ban: r.ban && r.ban.level, captcha: r.captcha });
      if (!stop.ok) { cut++; await P().query(`UPDATE mc_bulk_items SET probe=$2, status='skipped', code=$3, why=$4 WHERE id=$1`, [it.id, JSON.stringify(probe), stop.code, `${stop.why}${r.ban && r.ban.evidence ? `：${r.ban.evidence}` : ""}`.slice(0, 300)]); continue; }
      if (r.status === "found") { found++; await P().query(`UPDATE mc_bulk_items SET probe=$2, form_url=$3 WHERE id=$1`, [it.id, JSON.stringify(probe), r.formUrl || it.form_url]); }
      else await P().query(`UPDATE mc_bulk_items SET probe=$2 WHERE id=$1`, [it.id, JSON.stringify(probe)]);
    }
    res.json({ ok: true, checked: todo.length, found, cut, rest: +((await P().query(`SELECT count(*) AS n FROM mc_bulk_items WHERE campaign_id=$1 AND status='queued' AND probe IS NULL`, [c.id])).rows[0].n) });
  }));
  // 文面の見本（先頭の1社で差し込む）と検査
  app.post(`${base}/campaigns/:id/preview`, guard(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    const it = (await P().query(`SELECT * FROM mc_bulk_items WHERE campaign_id=$1 AND status='queued' ORDER BY id LIMIT 1`, [c.id])).rows[0] || { company: "サンプル株式会社", person: "", to_addr: "sample@example.com" };
    const id = await identityOf(); const names = await deps.nameMap().catch(() => new Map());
    const m = buildMail({ campaign: c, item: it, identity: id, senderName: names.get(c.created_by) || c.created_by, unsubBase: deps.publicUrl(), secret: deps.secret(), replyTo: id.contactEmail || c.created_by });
    res.json({ ok: true, company: it.company, subject: m.subject, body: c.kind === "mail" ? m.body : C.mergeText(c.body, { 会社名: it.company || "", 担当者: it.person || "ご担当者", 差出人: names.get(c.created_by) || "", 差出人の会社名: id.legalName }),
      check: C.checkText({ subject: m.subject, body: C.mergeText(c.body, { 会社名: it.company || "", 担当者: it.person || "ご担当者", 差出人: names.get(c.created_by) || "x", 差出人の会社名: id.legalName || "x" }), kind: c.kind }) });
  }));
  // 試し送信：社内のアドレス宛だけ（外のアドレスは断る）。配信停止の表示つきの本物の形で、自分に1通
  app.post(`${base}/campaigns/:id/test`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return; if (c.kind !== "mail") return res.status(400).json({ error: "試し送信はメールだけです" });
    const to = C.normAddr((req.body || {}).to || me(req));
    if (!C.isAddr(to) || !C.isOwnAddr(to)) return res.status(400).json({ error: "試し送信は社内のメールアドレスだけに送れます" });
    const id = await identityOf(); const v = C.validateIdentity(id); if (v.errors.length) return res.status(400).json({ error: `先に送信者の表示を入れてください：${v.errors.join("／")}` });
    const bl = C.sendBlockers({ kind: "mail", publicUrl: deps.publicUrl(), secret: deps.secret() }); if (bl.length) return res.status(400).json({ error: `配信停止のリンクが作れないので、試し送信もできません：${bl.map((b) => b.why).join("／")}` });
    const names = await deps.nameMap().catch(() => new Map());
    const m = buildMail({ campaign: c, item: { company: "（試し）サンプル株式会社", person: "", to_addr: to }, identity: id, senderName: names.get(c.created_by) || c.created_by, unsubBase: deps.publicUrl(), secret: deps.secret(), replyTo: id.contactEmail || c.created_by });
    try { await deps.sendMail(me(req), { to, subject: `【試し送信】${m.subject}`, bodyText: m.body, extraHeaders: m.headers }); }
    catch (e) { return res.status(502).json({ error: `試し送信できませんでした：${clip(e.message, 160)}` }); }
    res.json({ ok: true, to });
  }));
  // 予約（now:true なら、いますぐ）。表示・文面・送り先がそろっていないと受けない
  app.post(`${base}/campaigns/:id/schedule`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    if (c.status !== "draft") return res.status(409).json({ error: "この配信はもう予約されています" });
    const id = await identityOf(); const v = C.validateIdentity(id);
    if (c.kind === "mail" && v.errors.length) return res.status(400).json({ error: `送信者の表示が足りません：${v.errors.join("／")}` });
    if (c.kind === "mail" && C.mailSendOn()) { const bl = await blockersFor(c, deps); if (bl.length) return res.status(400).json({ error: `送る前の準備が足りません：${bl.map((b) => b.why).join("／")}` }); }
    const ck = C.checkText({ subject: C.mergeText(c.subject, { 会社名: "x", 担当者: "x", 差出人: "x", 差出人の会社名: id.legalName || "x" }), body: C.mergeText(c.body, { 会社名: "x", 担当者: "x", 差出人: "x", 差出人の会社名: id.legalName || "x" }), kind: c.kind });
    if (!ck.clean) return res.status(400).json({ error: `文面を直してください：${ck.issues.filter((i) => i.severity === "error").map((i) => i.message).join("／")}` });
    const n = (await counts(c.id)).queued || 0; if (!n) return res.status(400).json({ error: "送る会社がありません。先に送り先を選んでください" });
    const at = (req.body || {}).now ? new Date() : new Date((req.body || {}).at);
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) return res.status(400).json({ error: "送る日時が読めません" });
    if (!(req.body || {}).now && at.getTime() < Date.now() - 60e3) return res.status(400).json({ error: "過ぎた日時には予約できません" });
    await P().query(`UPDATE mc_bulk_campaigns SET status='scheduled', scheduled_at=$2 WHERE id=$1`, [c.id, at]);
    if ((req.body || {}).now) runDue(deps).catch(() => {});   // 「いますぐ」は20秒の次の見回りを待たずに始める
    res.json({ ok: true, queued: n, at, real: c.kind === "mail" ? C.mailSendOn() : C.formSendOn() });
  }));
  app.post(`${base}/campaigns/:id/cancel`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    if (!["scheduled", "running"].includes(c.status)) return res.status(409).json({ error: "取り消せるのは、予約中か送信中の配信だけです" });
    await P().query(`UPDATE mc_bulk_campaigns SET status='canceled', finished_at=now() WHERE id=$1`, [c.id]);
    await P().query(`UPDATE mc_bulk_items SET status='skipped', code='canceled', why='配信を取り消しました' WHERE campaign_id=$1 AND status='queued'`, [c.id]);
    res.json({ ok: true });
  }));
  // 送る前の準備（そろっているか・足りないときの直し方。値は出さない）
  app.get(`${base}/campaigns/:id/ready`, guard(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    res.json({ ok: true, ...(await readinessOf(c, deps, C.validateIdentity(await identityOf()).errors)) });
  }));
  // 送り先のアドレスを、kinbot と SF のもう一方に替える（下書きのときだけ。替える先が配信停止・不達・確認待ちなら断る）
  app.post(`${base}/campaigns/:id/items/:itemId/swap`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return;
    if (c.status !== "draft") return res.status(409).json({ error: "予約した配信の宛先は変えられません。取り消してからやり直してください" });
    const it = (await P().query(`SELECT * FROM mc_bulk_items WHERE id=$1 AND campaign_id=$2`, [parseInt(req.params.itemId, 10) || 0, c.id])).rows[0];
    if (!it || it.status !== "queued" || !it.alt_addr) return res.status(404).json({ error: "入れ替えられるアドレスがありません。画面を読み直してください" });
    const a = C.normAddr(it.alt_addr);
    const bad = (await P().query(`SELECT CASE WHEN EXISTS (SELECT 1 FROM mc_mail_optout WHERE addr=$1) THEN '配信停止の申し出があるアドレスです' WHEN EXISTS (SELECT 1 FROM mc_mail_bounce WHERE addr=$1) THEN '届かなかったアドレスです' WHEN EXISTS (SELECT 1 FROM mc_bulk_replies WHERE addr=$1 AND hold AND review IS NULL) THEN '返信の確認待ちのアドレスです' END AS why`, [a])).rows[0].why;
    if (bad) return res.status(409).json({ error: `こちらには替えられません：${bad}` });
    await P().query(`UPDATE mc_bulk_items SET to_addr=$2, alt_addr=$3, pick_src=$4, alt_src=$5 WHERE id=$1`, [it.id, a, it.to_addr, it.alt_src, it.pick_src]);
    res.json({ ok: true, to: a });
  }));
  // 返信・不達の知らせを探す（送ったメールのスレッドと、その不達の知らせだけを読む。管理者が手で押す）
  app.post(`${base}/campaigns/:id/replies/run`, adminOnly(async (req, res) => {
    const c = await need(req, res); if (!c) return; if (c.kind !== "mail") return res.status(400).json({ error: "返信を読むのはメールだけです" });
    res.json({ ok: true, ...(await runReplyScan(deps, c.id)) });
  }));
  // 配信停止かどうか迷った返信を、人が決める。as=optout で台帳へ、as=ok で次の送信から外すのをやめる
  app.post(`${base}/replies/:rid/review`, adminOnly(async (req, res) => {
    const r = (await P().query(`SELECT * FROM mc_bulk_replies WHERE id=$1`, [parseInt(req.params.rid, 10) || 0])).rows[0];
    if (!r || !r.hold || r.review) return res.status(404).json({ error: "確認待ちの返信が見つかりません。画面を読み直してください" });
    const as = (req.body || {}).as === "optout" ? "optout" : (req.body || {}).as === "ok" ? "ok" : "";
    if (!as) return res.status(400).json({ error: "「配信停止にする」か「続けてよい」を選んでください" });
    if (as === "optout") await optOutAddr(r.addr, r.campaign_id, `返信を確かめて登録（${me(req)}）`);
    await P().query(`UPDATE mc_bulk_replies SET review=$2, reviewed_by=$3, reviewed_at=now() WHERE id=$1`, [r.id, as, me(req)]);
    res.json({ ok: true });
  }));
  // 返信の自動判定のスイッチ（既定オフ。Gmail の API は無料だが「自動で回る処理を増やす」に当たるので、田中さんの許可が出てから入れる）
  app.post(`${base}/replies/auto`, adminOnly(async (req, res) => {
    await deps.saveSettings({ mcBulkReplyAuto: !!(req.body || {}).on }); res.json({ ok: true, auto: await replyAutoOn(deps) });
  }));
  // 架電画面：この会社に送った記録
  app.get(`${base}/lead/:id`, guard(async (req, res) => {
    const names = await deps.nameMap().catch(() => new Map());
    res.json({ ok: true, items: await bulkTimeline(parseInt(req.params.id, 10) || 0, names) });
  }));

  // ---- 配信停止（ログイン不要の公開ページ。署名つきの目印が合うものだけ受ける） ----
  const page = (title, msg, form) => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;color:#12292C;line-height:1.8"><h1 style="font-size:18px">${title}</h1><p>${msg}</p>${form || ""}</body></html>`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const optOut = optOutAddr;
  app.get(`${base}/unsub`, async (req, res) => {
    const t = C.readUnsubToken(req.query.t, deps.secret());
    if (!t) return res.status(400).type("html").send(page("リンクが正しくありません", "このリンクでは手続きできません。お手数ですが、メールにご返信ください。"));
    res.type("html").send(page("配信停止のお手続き", `<b>${esc(t.addr)}</b> 宛てのご案内を、今後お送りしないようにします。`,
      `<form method="post" action="${base}/unsub?t=${encodeURIComponent(String(req.query.t))}"><button style="font:inherit;padding:10px 22px;border-radius:8px;border:0;background:#0B6E78;color:#fff;cursor:pointer">配信を停止する</button></form>`));
  });
  app.post(`${base}/unsub`, async (req, res) => {   // 画面のボタンと、メーラーのワンクリック解除（List-Unsubscribe-Post）の両方
    const t = C.readUnsubToken(req.query.t, deps.secret());
    if (!t) return res.status(400).type("html").send(page("リンクが正しくありません", "このリンクでは手続きできません。お手数ですが、メールにご返信ください。"));
    await optOut(t.addr, t.campaignId, "リンク");
    res.type("html").send(page("配信を停止しました", "今後、このアドレス宛てにはご案内をお送りしません。"));
  });
  // 返信で来た配信停止（人が見て登録する）。文を貼ると判定の目安を返す
  app.get(`${base}/optouts`, adminOnly(async (_req, res) => {
    res.json({ ok: true, items: (await P().query(`SELECT addr, reason, source, at FROM mc_mail_optout ORDER BY at DESC LIMIT 300`)).rows });
  }));
  app.post(`${base}/optouts`, adminOnly(async (req, res) => {
    const b = req.body || {}; const addr = C.normAddr(b.addr);
    if (!C.isAddr(addr)) return res.status(400).json({ error: "メールアドレスの形式が正しくありません" });
    if (b.text) { const d = C.detectOptOut({ subject: b.subject || "", body: b.text }); if (!d.matched && !b.force) return res.json({ ok: false, matched: false, error: "配信停止の依頼とは読み取れませんでした。依頼に間違いなければ「それでも登録」を押してください", needForce: true }); }
    await optOut(addr, 0, `手で登録（${me(req)}）`); res.json({ ok: true });
  }));

  // 予約の時刻が来た配信を、20秒ごとに進める（業務時間中のメールも動く。フォームの本物の送信は sendOne の中で夜の窓だけ）
  if (deps.timer !== false) { const t2 = setInterval(async () => { try { if (await replyAutoOn(deps)) { const r = await runReplyScan(deps); if (r.items) console.log(`[mcbulk] 返信の自動判定：見たメール ${r.items}・返信 ${r.found.reply}・配信停止 ${r.found.optout}・不達 ${r.found.bounce}`); } } catch (e) { console.warn("[mcbulk] 返信の自動判定に失敗", e.message); } }, 15 * 60e3); t2.unref?.(); }
  if (deps.timer !== false) { const t = setInterval(() => { runDue(deps).catch((e) => console.warn("[mcbulk] 配信の実行に失敗", e.message)); }, 20e3); t.unref?.(); }
}
