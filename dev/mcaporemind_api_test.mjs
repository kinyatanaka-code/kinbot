// 前日リマインド（2026-12-15 福井さん）の送る処理を通しで確かめる。DB は PGlite、Gmail・Chat は偽物（本物には何も送らない）。
//   ・送る：案内メールを送れたアポだけ／取った人の Gmail から・FS を CC／案内メールのスレッドへの返信（threadId があればそれ、無ければ送信済みを探す）
//   ・送らない：案内メールが下書きのまま・リスケ失注・取り消し・取ってから12時間たっていない・範囲の外・送信済み
//   ・送れない（会議室 URL なし・Google 連携なし・Gmail のエラー）：記録して取った人に Chat で知らせる。次に流したときは送り直す
//   ・日時を変えたアポは、新しい日時の分としてもう一度送る
//   ・カードの送り直し（押せる人・12時間の待ちを見ない・2通にしない）・管理者の一覧（下見で送らない）
//   ・重さ：その日の商談300件＋ほかの記録5万件の下見、アポイント500件のカードの状態
// MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node --experimental-test-module-mocks dev/mcaporemind_api_test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { perf } from "./mcperf.mjs";

const dir = process.env.MCCALL_TEST_PGLITE;
if (!dir) { console.log("skip：MCCALL_TEST_PGLITE（PGlite を入れたフォルダ）がありません"); process.exit(0); }
const { PGlite } = await import(pathToFileURL(path.join(dir, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = new PGlite();
const pool = { query: async (sql, params) => { const r = await db.query(sql, params); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };

const IN = "intern@neo-career.co.jp", IN2 = "intern2@neo-career.co.jp", NOG = "nogoogle@neo-career.co.jp", FS = "fs@neo-career.co.jp", FS2 = "fs2@neo-career.co.jp", ADM = "boss@neo-career.co.jp";
const sent = [], notes = [], searches = [], fails = [];
let gmailFail = "";
const S = (p) => pathToFileURL(path.resolve(import.meta.dirname, "../server", p)).href;
mock.module(S("db.js"), { namedExports: { dbPool: () => pool } });
mock.module(S("google.js"), { namedExports: {
  isConnected: async (u) => u !== NOG,
  gmailSearchThreads: async (owner, q) => { searches.push({ owner, q }); return /yamada2/.test(q) ? [{ threadId: "found-t" }] : []; },
  gmailGetThread: async (owner, id) => ({ threadId: id, messages: [{ subject: "【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）", messageIdHeader: `<${id}@mail.gmail.com>` }] }),
} });
mock.module(S("chat.js"), { namedExports: { notifyPerson: async (to, text) => { notes.push({ to, text }); return { ok: true }; } } });
const { registerMcApoRemind } = await import(S("mcaporemind.js"));
const { jstDay } = await import(S("mcnormalize.js"));

await db.exec(`CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, person TEXT, phone TEXT, sf_lead_id TEXT, data JSONB, gate JSONB, hearing JSONB, src TEXT);
  CREATE TABLE mc_call_logs (id SERIAL PRIMARY KEY, lead_id INT, caller TEXT, outcome TEXT, undone BOOLEAN DEFAULT false, apo_at TIMESTAMPTZ, apo_flow JSONB, hearing JSONB, phone TEXT, created_at TIMESTAMPTZ DEFAULT now());`);

const H = 3600e3, now = Date.now(), iso = (ms) => new Date(ms).toISOString();
const flow = (to, extra = {}) => ({ fs: { email: FS, name: "FS太郎" }, mail: { ok: true, sent: true, from: IN, to, at: iso(now - 30 * H) }, ...extra });
const leads = ["山田商事", "山田工業", "下書き商事", "失注商事", "取消商事", "新しい商事", "部屋なし商事", "連携なし商事", "範囲外商事", "自分商事"];
for (const c of leads) await db.query(`INSERT INTO mc_call_leads (company, person) VALUES ($1, $2)`, [c, `${c.slice(0, 2)} 様子`]);
const T = now + 20 * H;   // 明日の商談のつもり
const add = (lead, caller, at, f, { undone = false, created = now - 30 * H } = {}) =>
  db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, undone, apo_at, apo_flow, created_at) VALUES ($1,$2,'apo',$3,$4,$5,$6) RETURNING id`, [lead, caller, undone, iso(at), f, iso(created)]).then((r) => r.rows[0].id);
const id1 = await add(1, IN, T, flow("yamada@kaisha.jp", { mail: { ok: true, sent: true, from: IN, to: "yamada@kaisha.jp", threadId: "t-1", at: iso(now - 30 * H) } }));
const id2 = await add(2, IN, T + H, flow("yamada2@kogyo.jp"));                         // threadId なし → 送信済みを探して返信
const id3 = await add(3, IN, T, { fs: { email: FS, name: "FS太郎" }, mail: { ok: true, draft: true, to: "x@y.jp" } });   // 下書きのまま
const id4 = await add(4, IN, T, flow("lost@x.jp", { lost: { at: iso(now), by: IN } }));
const id5 = await add(5, IN, T, flow("undone@x.jp"), { undone: true });
const id6 = await add(6, IN2, T, flow("new@x.jp"), { created: now - 2 * H });            // 取ってから2時間
const id7 = await add(7, IN2, T, flow("noroom@x.jp", { fs: { email: FS2, name: "FS次郎" } }));
const id8 = await add(8, NOG, T, flow("nog@x.jp"));
const id9 = await add(9, IN, now + 80 * H, flow("far@x.jp"));                            // 範囲の外
const id10 = await add(10, FS, T + 2 * H, flow("self@x.jp", { mail: { ok: true, sent: true, from: FS, to: "self@x.jp", at: iso(now - 30 * H) } }));   // FS が自分で取った

// ---- mccall.js から渡す道具の偽物 ----
const routes = {};
const app = { get: (p, h) => { routes[`GET ${p}`] = h; }, post: (p, h) => { routes[`POST ${p}`] = h; } };
const guard = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(500).json({ error: e.message }); } };
const names = new Map([[IN, "インターン"], [IN2, "インターン2"], [FS, "FS 太郎"], [FS2, "FS 次郎"], [ADM, "管理者"]]);
const settings = {};
const isAdmin = (req) => req.user === ADM;
const loadG = (id) => pool.query(`SELECT g.*, c.company, c.person, c.phone AS lead_phone, c.sf_lead_id, c.data, c.gate AS lead_gate, c.hearing AS lead_hearing, c.src AS lead_src
  FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [id]).then((r) => r.rows[0]);
const { apoRemindView, apoRemindRun } = registerMcApoRemind(app, {
  guard, isAdmin, me: (req) => req.user, nameMap: async () => names, dayText: (d) => new Date(d).toISOString().slice(5, 16),
  apoMailLoad: async (req, id) => {
    const g = await loadG(id);
    if (!g || g.undone) return { status: 404, error: "アポが見つかりません" };
    const f = g.apo_flow || {};
    if (!(g.caller === req.user || (f.fs && f.fs.email === req.user) || isAdmin(req))) return { status: 403, error: "アポを取った人・担当の FS・管理者だけ" };
    return { g, f, m: f.mail || {}, caller: g.caller };
  },
  apoContact: (g) => ({ person: g.person || "", email: "" }), apoMailTo: async () => ({ to: "" }),
  roomOf: async (e) => (e === FS ? "https://us02web.zoom.us/j/81234567890" : ""),
  senderOf: async (req) => ({ name: names.get(req.user) || "", sei: String(names.get(req.user) || "").split(" ")[0], romaji: "", email: req.user, mobile: "" }),
  zoomPassOf: async () => "", mailErrText: (s) => s, fsApoMin: () => 45,
  gmailSend: async (owner, o) => { if (gmailFail) throw new Error(gmailFail); sent.push({ owner, ...o }); return { id: "m", threadId: o.threadId || "new" }; },
  // 送れなかったらチームの FS にメールで知らせる（2026-12-15）。本物は mcmailfail.js。Gmail で落ちたときは mccall.js の包みが知らせるので、ここには来ない（e.mcFailNotified）
  notifyMailFail: async (owner, o) => { fails.push({ owner, ...o }); return { ok: true }; },
  getSettings: async () => settings, saveSettings: async (o) => Object.assign(settings, o),
  closersOf: async () => [{ email: FS, name: "FS 太郎" }, { email: FS2, name: "FS 次郎" }],
});
async function call(method, p, user, { query = {}, body = {} } = {}) {
  const key = Object.keys(routes).find((k) => { const [m, rp] = k.split(" "); return m === method && new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).test(p); });
  assert.ok(key, `${method} ${p} がない`);
  const rp = key.split(" ")[1]; const params = {}; const ks = [...rp.matchAll(/:(\w+)/g)].map((m) => m[1]);
  new RegExp(`^${rp.replace(/:\w+/g, "([^/]+)")}$`).exec(p).slice(1).forEach((v, i) => { params[ks[i]] = v; });
  let status = 200, out = null;
  const res = { status: (s) => { status = s; return res; }, json: (j) => { out = j; return res; } };
  await routes[key]({ user, params, query, body }, res);
  return { status, ...out };
}
const range = { today: jstDay(new Date(now)), from: new Date(now + H), to: new Date(now + 48 * H) };
const remindOf = async (id) => (await loadG(id)).apo_flow.remind;

// 1) 下見（dry）は何も送らない・送る/送らないとなぜかを返す
let r = await apoRemindRun({ by: "下見", range, dry: true });
assert.equal(sent.length, 0);
const st = Object.fromEntries(r.items.map((x) => [x.id, x.state]));
assert.deepEqual(st, { [id1]: "due", [id2]: "due", [id3]: "skip", [id4]: "skip", [id6]: "skip", [id7]: "due", [id8]: "due", [id10]: "due" }, JSON.stringify(st));
assert.ok(!(id5 in st) && !(id9 in st), "取り消し・範囲の外は出さない");
assert.match(r.items.find((x) => x.id === id3).why, /案内メールが先方へ送られていない/);
assert.match(r.items.find((x) => x.id === id6).why, /12時間/);
console.log("ok 下見：送らずに、送る/送らない・なぜかを返す");

// 2) 流す
r = await apoRemindRun({ by: "試験", range });
assert.equal(r.sent, 3); assert.equal(r.ng, 2);
const s1 = sent.find((x) => x.to === "yamada@kaisha.jp");
assert.equal(s1.owner, IN, "取った人の Gmail から"); assert.equal(s1.cc, FS, "FS を CC");
assert.equal(s1.threadId, "t-1", "残した threadId のスレッドへ"); assert.equal(s1.inReplyTo, "<t-1@mail.gmail.com>");
assert.equal(s1.subject, "Re: 【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）");
assert.match(s1.bodyText, /のお打ち合わせにつきまして/); assert.match(s1.bodyText, /zoom\.us\/j\/81234567890/); assert.match(s1.bodyText, /当日は、弊社のFSが担当させていただきます。/);
const s2 = sent.find((x) => x.to === "yamada2@kogyo.jp");
assert.equal(s2.threadId, "found-t", "threadId が無ければ送信済みを探す");
assert.ok(searches.some((q) => q.owner === IN && /in:sent to:yamada2@kogyo\.jp/.test(q.q)));
const s10 = sent.find((x) => x.to === "self@x.jp");
assert.equal(s10.owner, FS); assert.equal(s10.cc, "", "FS が自分で取ったアポは CC なし"); assert.ok(!/担当させていただきます/.test(s10.bodyText));
assert.equal((await remindOf(id1)).ok, true); assert.equal((await remindOf(id1)).for, iso(T));
const r7 = await remindOf(id7); assert.equal(r7.ok, false); assert.match(r7.err, /FS 次郎さんの会議室 URL/);
assert.match((await remindOf(id8)).err, /Google 連携がありません/);
assert.deepEqual(fails.map((f) => [f.owner, f.to]).sort(), [[IN2, "noroom@x.jp"], [NOG, "nog@x.jp"]], "送れなかった2件はチームの FS に知らせる");
assert.ok(fails.every((f) => /前日リマインド/.test(f.kind) && f.err), "種類と理由を渡す");
console.log("ok 送れなかったら、チームの FS に知らせる（会議室 URL なし・Google 連携なし）");
assert.deepEqual(notes.map((n) => n.to).sort(), [IN2, NOG].sort(), "送れなかったら取った人に知らせる");
assert.match(notes.find((n) => n.to === IN2).text, /前日リマインドを送れませんでした/);
assert.equal(await remindOf(id3), undefined, "送らないものは記録しない");
console.log("ok 送る：取った人の Gmail・FS を CC・案内メールのスレッドへ返信／送れないものは記録して知らせる");

// 3) もう一度流す：送ったものは送らない・送れなかったものは送り直す
sent.length = 0; notes.length = 0;
r = await apoRemindRun({ by: "試験2", range });
assert.equal(sent.length, 0); assert.equal(r.ng, 2, "送れなかった2件は送り直す（まだ送れない）");
// 日時を変えたアポは、新しい日時の分として送る
await db.query(`UPDATE mc_call_logs SET apo_at=$2 WHERE id=$1`, [id1, iso(T + 3 * H)]);
r = await apoRemindRun({ by: "試験3", range });
assert.deepEqual(sent.map((x) => x.to), ["yamada@kaisha.jp"]); assert.equal((await remindOf(id1)).for, iso(T + 3 * H));
console.log("ok 2通にしない・送れなかったものは送り直す・日時を変えたら新しい日時の分を送る");

// 4) カードの状態
const view = async (id) => apoRemindView(await loadG(id));
assert.equal((await view(id1)).state, "sent");
assert.equal((await view(id7)).state, "ng"); assert.match((await view(id7)).why, /会議室 URL/);
assert.equal((await view(id3)).state, "skip");
assert.equal((await view(id9)).state, "plan", "これからの商談は送る予定の時刻");
const plan = new Date((await view(id9)).at), pj = new Date(plan.getTime() + 9 * H);
assert.equal(pj.getUTCHours(), 8); assert.ok(![0, 6].includes(pj.getUTCDay()), "送る予定は平日の8時");
assert.ok(plan.getTime() < now + 80 * H && plan.getTime() > now + 80 * H - 4 * 24 * H);
assert.match((await view(id6)).why || "", /12時間/, "前日の朝8時に12時間たっていないアポは自動で送らないと出す");
console.log("ok カード：送信済み・送れず（理由）・送らない・送る予定の時刻");

// 5) カードから送り直す：押せる人だけ・12時間の待ちは見ない・送ったものは 409
sent.length = 0;
assert.equal((await call("POST", `/api/mccall/logs/${id6}/apo-remind/send`, IN)).status, 403, "ほかの人のアポは押せない");
r = await call("POST", `/api/mccall/logs/${id6}/apo-remind/send`, IN2);
assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(sent.map((x) => x.to), ["new@x.jp"]);
assert.equal((await call("POST", `/api/mccall/logs/${id6}/apo-remind/send`, IN2)).status, 409, "2通にしない");
r = await call("POST", `/api/mccall/logs/${id7}/apo-remind/send`, FS2);
assert.equal(r.status, 400); assert.match(r.error, /会議室 URL/);
assert.equal((await call("POST", `/api/mccall/logs/${id3}/apo-remind/send`, ADM)).status, 409, "案内メールが下書きのままは送らない");
gmailFail = "Gmail送信 500: backendError";
await db.query(`UPDATE mc_call_logs SET apo_flow = apo_flow #- '{remind}' WHERE id=$1`, [id2]);
r = await call("POST", `/api/mccall/logs/${id2}/apo-remind/send`, ADM);
assert.equal(r.status, 400); assert.match(r.error, /backendError/); gmailFail = "";
console.log("ok 送り直し：押せる人だけ・12時間は見ない・2通にしない・送れなければ理由");

// 6) 管理者の一覧（下見）と今すぐ流す
assert.equal((await call("GET", "/api/mccall/apo-remind", IN)).status, 403);
r = await call("GET", "/api/mccall/apo-remind", ADM, { query: { date: "2026-12-19" } });
assert.match(r.none, /土日/);
r = await call("GET", "/api/mccall/apo-remind", ADM, { query: { date: "2026-12-14" } });
assert.equal(r.status, 200); assert.equal(r.on, true); assert.equal(r.today, "2026-12-14");
assert.equal((await call("POST", "/api/mccall/apo-remind/run", ADM, { body: {} })).status, 400, "confirm が無ければ流さない");
assert.equal((await call("POST", "/api/mccall/apo-remind/run", IN, { body: { confirm: true } })).status, 403);
console.log("ok 管理者の一覧・流すのは確認つき");

// 7) 重さ：その日の商談300件＋ほかの記録5万件の下見、アポイント500件のカード
await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, apo_at, created_at) SELECT 1, $1, 'tel', now() - (i || ' minutes')::interval, now() - interval '3 day' FROM generate_series(1, 50000) i`, [IN]);
await db.query(`INSERT INTO mc_call_logs (lead_id, caller, outcome, apo_at, apo_flow, created_at) SELECT 1, $1, 'apo', $2::timestamptz + (i || ' seconds')::interval, $3, now() - interval '2 day' FROM generate_series(1, 300) i`, [IN, iso(T), flow("bulk@x.jp")]);
await perf("前日リマインドの下見（商談300件・記録5万件）", () => apoRemindRun({ by: "下見", range, dry: true }), { ms: 1500, block: 1500 });
const rows = (await pool.query(`SELECT * FROM mc_call_logs WHERE outcome='apo' LIMIT 500`)).rows;
await perf("アポイント500件のカードの前日リマインドの状態", () => { for (const g of rows) apoRemindView(g); }, { ms: 50 });
console.log("ALL OK");
process.exit(0);
