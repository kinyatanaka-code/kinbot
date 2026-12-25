// MOCHICALL から1人あてに Google Chat で知らせる（2026-12-22 困ったボタン：森さん・岩浪さん
//   「餌取鴻志さんに Chat で知らせられませんでした（1対1のスペースを探せません 403 … email aliases …）」）
//
// なぜ作ったか：
//   いままでは相手のメールアドレスで1対1のスペースを探していた（server/chatapp.js の findDirectMessage）。
//   Google の決まりで、アプリ（サービスアカウント）はメールアドレスでは探せず、数字の番号（users/123…）が要る。
//   メールで聞くと必ず 403 になり、アポの知らせ・アポ禁の申請など、1人あての知らせがだれにも届いていなかった。
//   chatapp.js は kincall・kinXs と共通なので触らず、MOCHICA の側だけで相手の1対1のスペースを探してから送る。
//
// 相手の探し方（上から順に試す）：
//   ① 会社の Google のアドレス帳をメールで引いて番号を出す（いちばん確か。directory.readonly を許可した人の連携が要る）
//   ② kinbot が入っている1対1のスペースを全部並べ、相手の表示名と名簿の名前が同じものを選ぶ（許可は要らない）
//      同じ名前が2人いるとき・名簿の名前が苗字だけのときは選ばない（お客様の情報を別の人に送らないため）
// 見つからないときは、Google の英語のエラーではなく、本人に何をしてもらえばよいかを返す。
import { createSign } from "node:crypto";
import { notifyPerson as chatNotify } from "./chat.js";
import { chatAppConfigured, serviceAccount, findDirectMessage, postToSpace } from "./chatapp.js";
import { foldPersonName } from "./mcname.js";

// google.js・db.js は使うときに読む（この部品を使うだけの試験が、DB と Google の偽物を全部そろえなくても動くように）
const db = () => import("./db.js");
const driveAccessToken = async (o) => (await import("./google.js")).driveAccessToken(o);
const low = (v) => String(v || "").trim().toLowerCase();
const HOUR = 3600e3, SHORT = 5 * 60e3;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GREET = "本人が Google Chat で kinbot に一度話しかけると届くようになります（「ヘルプ」と送るだけで大丈夫です）";

// 試験で Google・DB を偽物に替えるための入れ物
const real = { fetch: (...a) => fetch(...a), appToken, userToken: driveAccessToken, findDm: findDirectMessage, post: postToSpace, readers, namesOf, configured: chatAppConfigured, fallback: chatNotify, now: () => Date.now() };
let D = { ...real };

// アプリの鍵で短い通行証をもらう（chatapp.js の同じ関数は外に出していないので、ここでも作る）
let _tok = { v: "", exp: 0 };
async function appToken() {
  if (_tok.v && Date.now() < _tok.exp - 60e3) return _tok.v;
  const sa = serviceAccount(); if (!sa) throw new Error("Chat アプリの鍵が設定されていません");
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"); const now = Math.floor(Date.now() / 1000);
  const body = `${b({ alg: "RS256", typ: "JWT" })}.${b({ iss: sa.email, scope: "https://www.googleapis.com/auth/chat.bot", aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  const s = createSign("RSA-SHA256"); s.update(body);
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${body}.${s.sign(sa.key).toString("base64url")}` }) });
  if (!r.ok) throw new Error(`Chat アプリの認証 ${r.status}`);
  const d = await r.json(); _tok = { v: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 }; return _tok.v;
}
async function getJson(url, token) {
  const r = await D.fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) { const e = new Error(`Google ${r.status}: ${(await r.text()).slice(0, 160)}`); e.status = r.status; throw e; }
  return r.json();
}

// ① アドレス帳：引ける人（相手本人 → 運用者 → つないでいる人）の連携で、メールがぴったり同じ人の番号を出す
async function readers(email) {
  const { getSettings, listGoogleConnectedOwners } = await db();
  const st = await getSettings().catch(() => ({}));
  const conn = await listGoogleConnectedOwners().catch(() => []);
  const ownOf = new Map(); for (const c of conn) { ownOf.set(low(c.owner), c.owner); if (c.google_email) ownOf.set(low(c.google_email), c.owner); }
  return [...new Set([email, st.apoScanOwner, st.apoInviteOwner].map(low).map((e) => ownOf.get(e)).filter(Boolean).concat(conn.map((c) => c.owner)))];
}
const noScope = new Map();   // アドレス帳を引けなかった連携。1時間は飛ばす（知らせのたびに何人分も断られに行かないため）
async function idByDirectory(email) {
  let tried = 0;
  for (const o of await D.readers(email)) {
    if (D.now() - (noScope.get(o) || -HOUR) < HOUR) continue;
    if (tried++ >= 4) break;   // 1回の知らせで待たせすぎない。残りは次の知らせで試す
    try {
      const tk = await D.userToken(o); if (!tk) { noScope.set(o, D.now()); continue; }
      const p = new URLSearchParams({ query: email, readMask: "emailAddresses", sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE", pageSize: "10" });
      const d = await getJson(`https://people.googleapis.com/v1/people:searchDirectoryPeople?${p}`, tk);
      const hit = (d.people || []).find((x) => (x.emailAddresses || []).some((m) => low(m.value) === email));
      const id = hit && (String(hit.resourceName || "").match(/^people\/(\d+)$/) || [])[1];
      return id || "";   // アドレス帳は引けた。居なければ、ほかの人の連携で引いても同じ
    } catch { noScope.set(o, D.now()); }
  }
  return "";
}

// ② kinbot が入っている1対1のスペースの一覧（相手の番号と表示名）。1時間覚える
let _dms = { at: -Infinity, list: [] }, _dmsBusy = null;
async function dmList(maxAge = HOUR) {
  if (D.now() - _dms.at < maxAge) return _dms.list;
  _dmsBusy = _dmsBusy || (async () => {
    const tk = await D.appToken(); const spaces = []; let pt = "";
    for (let i = 0; i < 10; i++) {
      const p = new URLSearchParams({ pageSize: "1000", filter: 'spaceType = "DIRECT_MESSAGE"' }); if (pt) p.set("pageToken", pt);
      const d = await getJson(`https://chat.googleapis.com/v1/spaces?${p}`, tk);
      spaces.push(...(d.spaces || []).map((s) => s.name).filter(Boolean)); pt = d.nextPageToken || ""; if (!pt) break;
    }
    const list = []; let i = 0;
    await Promise.all(Array.from({ length: Math.min(6, spaces.length) }, async () => { while (i < spaces.length) {
      const sp = spaces[i++];
      try { for (const m of (await getJson(`https://chat.googleapis.com/v1/${sp}/members?pageSize=10`, tk)).memberships || []) if (m.member && m.member.type === "HUMAN") list.push({ space: sp, id: String(m.member.name || "").replace(/^users\//, ""), name: m.member.displayName || "" }); }
      catch (e) { console.warn("[mcchat] 1対1のスペースの相手を読めませんでした", sp, e.message); }
    } }));
    _dms = { at: D.now(), list }; return list;
  })().finally(() => { _dmsBusy = null; });
  return _dmsBusy;
}
async function namesOf(email) {
  const { listUsers, listMembers } = await db();
  const [us, ms] = await Promise.all([listUsers().catch(() => []), listMembers().catch(() => [])]);
  return [...us, ...ms].filter((x) => low(x.email) === email).map((x) => x.name);
}
// 名前で1対1のスペースを選ぶ（純粋な関数・試験で確かめる）。表示名は「餌取 鴻志」「餌取 鴻志（MOCHICA）」のような飾りつきもある
export function pickDm(names, list) {
  const want = [...new Set((names || []).map(foldPersonName).filter((n) => n.length >= 3))];   // 苗字だけ（「姜」など）では選ばない
  if (!want.length) return { why: "name" };
  const rows = (list || []).map((x) => ({ x, n: foldPersonName(x.name) })).filter((r) => r.n);
  let hit = rows.filter((r) => want.includes(r.n));
  if (!hit.length) hit = rows.filter((r) => want.some((w) => r.n.includes(w)));
  const who = new Set(hit.map((r) => r.x.id || r.x.space));
  if (who.size > 1) return { why: "same" };
  return hit.length ? { space: hit[0].x.space } : { why: "none" };
}

// 相手の1対1のスペースを探す。{ space, how } か { space:"", reason }
const memo = new Map();
export async function dmOf(email0) {
  const email = low(email0); if (!email) return { space: "", reason: "送る相手のメールアドレスがありません" };
  const c = memo.get(email); if (c && D.now() - c.at < (c.v.space ? 6 * HOUR : SHORT)) return c.v;
  const keep = (v) => { memo.set(email, { at: D.now(), v }); return v; };
  const id = await idByDirectory(email).catch(() => "");
  if (id) {
    //   番号がそのまま使えるので、共通の findDirectMessage に番号を渡す（users/<番号> で聞きに行く）
    const space = await D.findDm(id);
    return keep(space ? { space, how: "directory" } : { space: "", greet: true, reason: `kinbot とのやり取りがまだありません。${GREET}` });
  }
  const names = await D.namesOf(email);
  let p = pickDm(names, await dmList());
  //   さっき話しかけたばかりの人のために、見つからなければ5分より古い一覧は読み直す
  if (p.why === "none") p = pickDm(names, await dmList(SHORT));
  if (p.space) return keep({ space: p.space, how: "name" });
  return keep({ space: "", greet: p.why === "none", reason: p.why === "same" ? "Chat に同じ名前の人が2人以上いて、どちらか決められません。管理者に伝えてください"
    : p.why === "name" ? "名簿に姓名がそろって入っていないので、Chat の相手を探せません。管理者にメンバーの名前を直してもらってください" : `kinbot とのやり取りが見つかりません。${GREET}` });
}

// 1人あてに送る。返す形は chat.js の notifyPerson と同じ（呼ぶ側を変えないため）
export async function notifyPerson(email, text) {
  if (!D.configured()) return D.fallback(email, text);
  try {
    const d = await dmOf(email);
    if (!d.space) return { ok: false, reason: d.reason, hint: "", needGreeting: !!d.greet };
    await D.post(d.space, text);
    return { ok: true };
  } catch (e) {
    memo.delete(low(email));   // 消えたスペースを覚え続けないように
    console.warn("[mcchat] 1人あての知らせを送れませんでした", e.message);
    return { ok: false, reason: `Google Chat につながりませんでした（${String(e.message).replace(/\s+/g, " ").slice(0, 60)}）`, hint: "", needGreeting: false };
  }
}

// アポを取った人の画面に出す注意（2026-12-22 福井さん「このエラー表示は出ないように」）。
//   Chat が届かなくても、同じ中身がメールで FS に届いていれば何も出さない（届いているのに「直接伝えてください」と毎回出ていた）。
//   どちらも届かなかったときだけ、FS がアポを知らないままにならないように出す。空なら出さない
export function apoWarn(name, chat, mail) {
  if ((chat && chat.ok) || (mail && mail.ok)) return "";
  return `${name}さんにアポを知らせられませんでした（メール：${(mail && mail.err) || "理由不明"}）。直接伝えてください`;
}

// 管理者の確かめ：だれに Chat の知らせが届くかを、送らずに見る。GET /api/mccall/chat-check
export function registerMcChat(app, { guard, isAdmin, people }) {
  app.get("/api/mccall/chat-check", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが使えます" });
    const items = [];
    for (const p of await people()) { const d = await dmOf(p.email).catch((e) => ({ space: "", reason: e.message })); items.push({ name: p.name, ok: !!d.space, how: d.how || "", reason: d.reason || "" }); }
    res.json({ ok: true, configured: D.configured(), dms: _dms.list.length, named: _dms.list.filter((x) => x.name).length, items });
  }));
}

export const _test = { set(o = {}) { D = { ...real, ...o }; memo.clear(); noScope.clear(); _dms = { at: -Infinity, list: [] }; } };
