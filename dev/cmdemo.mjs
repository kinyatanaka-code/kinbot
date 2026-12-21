// MOCHICALL コールモードのデモ（手元だけで動く。2026-12-07 福井さん「オートコールオンの挙動確認のためデモ作成して」）
//
// 何ができるか：
//   本物の画面（public/mochica.html）と本物のサーバーを、手元のデータベース（PGlite・メモリの中だけ）で動かす。
//   コールモードがオンのインターンで「結果を記録 → 次の会社 → 3秒 → 自動で発信」を、本番と同じ動きで試せる。
//
// 本番に何も届かないように：
//   ・外への通信は Node の入口で全部断る（SF・Gmail・Zoom・AI など）。鍵の入った環境変数は消し、.env も読ませない
//   ・発信（zoomphonecall:// のリンク）は、デモの部品が止めて画面の左下に「発信した記録」として出す（Zoom アプリは開かない）
//
// 使い方：
//   node dev/cmdemo.mjs   （起動に1分ほど。止めるときは Ctrl+C。データは止めると消える）
//   インターン：http://localhost:8302/mochica.html#call    mori@demo.local / demo-pass-1
//   管理者　　：http://127.0.0.1:8302/mochica.html#list    kanri@demo.local / demo-pass-1
//   （管理者を別の URL にしてあるのは、同じブラウザで2人同時にログインしておくため。localhost と 127.0.0.1 はログインが別々になる）
import net from "node:net";
import http from "node:http";
import { register, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PORT = Number(process.env.DEMO_PORT || 8302);   // 人が開く入口（デモの部品を差し込む中継）
const APP_PORT = PORT + 1, PG_PORT = PORT + 10000;    // 本物のサーバー・手元のデータベース

// ---------- 外への通信を断る ----------
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0)$/i;
const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let o = args[0]; if (Array.isArray(o)) o = o[0];
  let host = "localhost", pipe = false;
  if (o && typeof o === "object") { if (o.path) pipe = true; else host = String(o.host || "localhost"); }
  else if (typeof o === "string" && !/^\d+$/.test(o)) pipe = true;
  else if (typeof args[1] === "string") host = args[1];
  if (pipe || LOCAL.test(host.replace(/^\[|\]$/g, ""))) return origConnect.apply(this, args);
  process.nextTick(() => this.destroy(new Error(`デモのため外部（${host}）にはつなぎません`)));
  return this;
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  throw new TypeError(`デモのため外部（${url.hostname}）にはつなぎません`);
};
// サーバーが裏でブラウザを立ち上げないように（スクリーンショット等の部品を空にする）
const stub = "export const chromium={launch:async()=>{throw new Error('デモではブラウザを使いません')}};export default {chromium, executablePath: async()=>'', args: []};";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "playwright-core" || s === "@sparticuz/chromium") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return n(s, c); }`));

// ---------- 環境変数（鍵は全部消す） ----------
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || path.join(HERE, "demo");
for (const k of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|_URL$|^SF_|^ZOOM|^BALES|^MIITEL|^GOOGLE|^GEMINI|^GROQ|^OPENAI|^ANTHROPIC|^RECALL|^DEEPGRAM|^MUX|^CSP_|^MC_FORM|^DRIVE|^GITHUB|^GH_|^KINBOT|^MCCALL_/i.test(k)) delete process.env[k];
const PASS = "demo-pass-1";
const ADMIN = { email: "kanri@demo.local", name: "デモ 管理者" };
// インターンは名簿の名前にする（MOCHICA のインターンと判定されるため）。
//   大沢さんのメールには「s」が入っている：管理者がコールモードを切り替えられるかを確かめるため（server/mcprefs.js のメールの形の確かめ）
const MORI = { email: "mori@demo.local", name: "森 康晴" };
const OSAWA = { email: "osawa@demo.local", name: "大沢 瑛太" };
Object.assign(process.env, {
  PORT: String(APP_PORT), DATABASE_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
  SESSION_SECRET: "demo-session-secret", RECALL_API_KEY: "dummy", GEMINI_API_KEY: "dummy",
  MCCALL_ADMIN_EMAILS: ADMIN.email, PUBLIC_URL: `http://localhost:${PORT}`,
  MCCALL_RESEARCH_DAILY: "0", MCCALL_RESEARCH_CONC: "1",
  // 12/11 からの「必須の証拠（新卒媒体・従業員100名以上）」と 12/14 の「流れの条件」は、デモの架空の会社には証拠が無く
  //   今日かけるリストが0社になる。デモでは本番の止めるスイッチで前の式に戻す（画面の動きを見るのが目的のため）
  MC_MUST_OFF: "1",
});

// ---------- 手元のデータベース（PGlite・メモリの中だけ） ----------
let PGlite, PGLiteSocketServer;
try {
  const req = createRequire(path.join(PGLITE_DIR, "package.json"));
  ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href));
  // pglite-socket 0.0.2 は package.json の main が実物と合っていないので、見つからなければ dist/index.js を直に読む
  let sock; try { sock = req.resolve("@electric-sql/pglite-socket"); } catch { sock = path.join(PGLITE_DIR, "node_modules", "@electric-sql", "pglite-socket", "dist", "index.js"); }
  ({ PGLiteSocketServer } = await import(pathToFileURL(sock).href));
} catch {
  console.error(`PGlite が見つかりません（${PGLITE_DIR}）。dev/demo で npm install @electric-sql/pglite @electric-sql/pglite-socket を実行してください。`);
  process.exit(2);
}
const db = await PGlite.create();
const pgs = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 40 });
await pgs.start();

// ---------- 本物のサーバーを起動 ----------
process.chdir(ROOT);
process.env.DOTENV_CONFIG_PATH = path.join(HERE, ".env-デモでは読まない");
console.log("[デモ] サーバーを起動しています（1分ほどかかります）…");
const quiet = console.log; console.log = () => {};
await import(pathToFileURL(path.join(ROOT, "server", "index" + ".js")).href);
const app = `http://127.0.0.1:${APP_PORT}`;
for (let i = 0; i < 120; i++) { try { if ((await realFetch(`${app}/healthz`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
await new Promise((r) => setTimeout(r, 3000));
console.log = quiet;
const pg = (await import("pg")).default;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const q = (s, p) => pool.query(s, p);

// ---------- 呼び出しの道具（人ごとにログインを覚える） ----------
const jar = {};
async function call(who, method, url, body) {
  const r = await realFetch(app + url, { method, headers: { "content-type": "application/json", cookie: jar[who] || "" }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) jar[who] = sc.split(";")[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  return { status: r.status, ok: r.ok, j };
}
async function must(who, method, url, body) {
  const r = await call(who, method, url, body);
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.j).slice(0, 300)}`);
  return r.j;
}

// ---------- 準備：人・リスト・会社 ----------
for (const u of [ADMIN, MORI, OSAWA]) await must(u.email, "POST", "/api/register", { email: u.email, password: PASS, displayName: u.name });
await must(ADMIN.email, "GET", "/api/mochica/bales/lists");   // リスト管理（Bales）の表を作らせる（無いと「かける」が表の読み込みで止まる）
const COMPANIES = ["青葉フーズ", "みなと物流", "さくら介護サービス", "東都精工", "ひかり建設", "北斗運輸", "あおぞら保育園", "中央メディカル", "富士見ホテル",
  "大和クリーン", "若葉学園", "三河テクノ", "しらゆり訪問看護", "港南ロジスティクス", "春日部製作所", "やまびこ食品", "新町ケアセンター", "千代田警備",
  "朝日ビルメンテナンス", "城北モータース", "南国リゾート", "みどり薬局", "東海プラント", "ことぶき不動産", "銀河システム", "はなまる歯科", "大樹工業",
  "海風水産", "つばさ航空サービス", "陽だまりデイサービス"];
const persons = ["佐藤", "鈴木", "高橋", "田中", "伊藤", "渡辺", "山本", "中村", "小林", "加藤"];
// 番号は「03-0000-…」（実在しない局番）。デモでは発信自体を止めるが、念のため本物に当たらない番号にしておく
const rows = (base) => COMPANIES.map((c, i) => ({ company: `株式会社${c}${base ? "（" + base + "）" : ""}`, phone: `03-0000-${String(1000 + i + (base ? 100 : 0)).padStart(4, "0")}`, person: persons[i % persons.length] }));
// トークは「いま使っているリスト」から今日かけるリストに写るので、トークだけのリストを1つ作る
const LIST = (await must(ADMIN.email, "POST", "/api/mccall/lists", { name: "コールモードのデモ（トーク）", members: [] })).id;
await must(ADMIN.email, "PUT", `/api/mccall/lists/${LIST}/talks`, { talks: [{ label: "A", body: "お世話になっております。株式会社ネオキャリアの〇〇と申します。採用のご担当者様はいらっしゃいますか。" }] });
// 本番と同じく、リスト管理（Bales）のリードから今日かけるリストを作る。所有者の列（owner.name）があるとメンバー別のカードが出る。
//   止まる場面も見られるように、2社だけ番号を変える（電話番号なし・形のおかしい番号）
const LK = "bales:demo";
await q(`INSERT INTO mochica_bales_lists (list_key, name, status, cols, run_at, done_at) VALUES ($1,'デモ：BALES のリード','done',$2,now(),now())`,
  [LK, JSON.stringify([{ key: "companyName" }, { key: "companyTel1" }, { key: "owner.name" }])]);
const run = (await q(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [LK])).rows[0].run_at;
const SPECIAL = { 4: "", 8: "12-3456" };
// 口コミのデモ（2026-12-15）：本番から取り出した口コミ（dev/demo/reviews/）の会社を、同じ会社名で森さんの分に足す。
//   口コミは会社名の鍵（normCompanyKey）でつながるので、名前は本番のとおりにする。番号は実在しない局番（03-0000-2…）
const RV_DIR = path.join(HERE, "demo", "reviews");
let RV = { items: [], sources: {} };
try {
  const fs = await import("node:fs");
  const lines = fs.readFileSync(path.join(RV_DIR, "items.psv"), "utf8").split(/\r?\n/).filter(Boolean);
  RV.items = lines.map((l) => { const [lid, source, role, , topic, rating, posted, ref, gist] = l.split("|"); return { lid, source, role, topic, rating, posted, ref, gist }; });
  RV.sources = JSON.parse(fs.readFileSync(path.join(RV_DIR, "sources.json"), "utf8"));
} catch (e) { console.warn(`[デモ] 口コミのデータが読めません（${RV_DIR}）：${e.message}`); }
// 募集職種を入れる会社（口コミの職種と同じ分類が緑の線で先に並ぶのを見せる）
const RV_ROLES = { "株式会社レスターホールディングス": "営業", "新関西製鐵株式会社": "製造", "森岡産業株式会社": "製造スタッフ", "瀧野川信用金庫": "営業・事務" };
// 「かける」の先頭に出るよう、口コミの会社を先に作る（並びはほぼ作った順）。募集職種を入れた会社をいちばん前に
const RV_LIDS = [...new Set(RV.items.map((x) => x.lid))].filter((k) => RV.sources[k])
  .sort((a, b) => (RV_ROLES[RV.sources[b].company] ? 1 : 0) - (RV_ROLES[RV.sources[a].company] ? 1 : 0));
const rvRows = RV_LIDS.map((k, i) => ({ company: RV.sources[k].company, phone: `03-0000-${2000 + i}`, person: persons[i % persons.length], owner: MORI.name }));
const seedRows = [...rvRows, ...rows("").map((r, i) => ({ ...r, owner: MORI.name, phone: i in SPECIAL ? SPECIAL[i] : r.phone })), ...rows("大沢").slice(0, 10).map((r) => ({ ...r, owner: OSAWA.name }))];
for (const [i, r] of seedRows.entries())
  await q(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, hot, assign_name) VALUES ($1,$2,$3,$4,2,$5)`,
    [LK, `d${i}`, JSON.stringify({ companyName: r.company, companyTel1: r.phone, "owner.name": r.owner, operatorName: r.owner }), run, r.owner]);
const NOPHONE = { company: seedRows[4].company }, BADPHONE = { company: seedRows[8].company };
const ids = seedRows;
// リスト管理の「メンバー別」に2人のカードを出す（管理者がそこでコールモードを切り替えるため）
const mem = await call(ADMIN.email, "PUT", "/api/mochica/bales/members", { members: [MORI.name, OSAWA.name] });
// 森さんはオンにしておく（管理者の操作と同じ API）。大沢さんは「s」入りのメールで切り替えられるかを試す
const onMori = await call(ADMIN.email, "POST", "/api/mccall/callmode/member", { email: MORI.email, on: true });
const onOsawa = await call(ADMIN.email, "POST", "/api/mccall/callmode/member", { email: OSAWA.email, on: true });
await call(OSAWA.email, "GET", "/api/mccall/queue");   // 大沢さんの今日かけるリストも作っておく
await call(MORI.email, "GET", "/api/mccall/queue");
// 企業調査は外につなげないので、済んだことにする（調査中の会社は後ろに回るため）
await q(`UPDATE mc_call_leads SET research='{"status":"ok","biz":"デモ"}', research_at=now() WHERE research_at IS NULL OR research IS NULL`);
// 番号の無い会社は今日かけるリストに入らない（本番どおり）。止まる場面を見るため、入ったあとの2社の番号だけ変える
//   （現場では、開いたあとに番号を消された・直されたときに当たる）
// 番号を変えるのは架空の会社だけ（口コミの会社は番号を残す）
const todayIds = (await q(`SELECT id, company FROM mc_call_leads WHERE assigned_to=$1 AND NOT (company = ANY($2::text[])) ORDER BY id`, [MORI.email, rvRows.map((r) => r.company)])).rows;
const STOPS = [[todayIds[4], ""], [todayIds[8], "12-3456"]].filter(([x]) => x);
for (const [x, ph] of STOPS) {
  await q(`UPDATE mc_call_leads SET phone=$2 WHERE id=$1`, [x.id, ph]);
  await q(`UPDATE mc_call_leads SET data = COALESCE(data,'{}'::jsonb) || jsonb_build_object('companyTel1',$2::text) WHERE id=$1`, [x.id, ph]).catch(() => {});
  // 画面の番号はリスト管理の元の行（mochica_bales_rows）からも読むので、そちらも同じに変える
  const sk = (await q(`SELECT src_key FROM mc_call_leads WHERE id=$1`, [x.id])).rows[0]?.src_key || "";
  const rk = sk.split("|")[1];
  if (rk) await q(`UPDATE mochica_bales_rows SET data = data || jsonb_build_object('companyTel1',$3::text) WHERE list_key=$1 AND row_key=$2`, [LK, rk, ph]);
}
NOPHONE.company = STOPS[0] ? STOPS[0][0].company : "-"; BADPHONE.company = STOPS[1] ? STOPS[1][0].company : "-";
// ---------- 口コミ：募集職種を入れ、管理者として本番と同じ API（POST /api/mccall/reviews/import）で入れる ----------
for (const [co, roles] of Object.entries(RV_ROLES))
  await q(`UPDATE mc_call_leads SET research = COALESCE(research,'{}'::jsonb) || jsonb_build_object('roles',$2::text) WHERE company=$1`, [co, roles]);
// ref（口コミの番号）を、server/mcreview.js の REVIEW_SOURCES が読む番号のオブジェクトにする
const itemRef = (src, ref) => {
  let m;
  if (src === "openwork" && (m = ref.match(/^([A-Za-z0-9]{15,18})_(\d+)$/))) return { vid: m[1], qco: m[2] };
  if (src === "jobtalk" && (m = ref.match(/^jt(\d+)_(\d+)$/))) return { cid: m[1], aid: m[2] };
  if (src === "syukatsu" && (m = ref.match(/^sk(\d+)_(\d+)$/))) return { cid: m[1], eid: m[2], sect: "screening_experiences/interview" };
  return null;
};
const pageRef = (src, url) => {
  let m;
  if (src === "openwork" && (m = String(url).match(/m_id=([A-Za-z0-9]{15,18})/))) return { mid: m[1] };
  if ((src === "jobtalk" || src === "syukatsu") && (m = String(url).match(/\/companies\/(\d+)\//))) return { cid: m[1] };
  return null;
};
const rvLeadIds = {};
for (const k of RV_LIDS) rvLeadIds[k] = (await q(`SELECT id FROM mc_call_leads WHERE company=$1 AND assigned_to=$2 ORDER BY id LIMIT 1`, [RV.sources[k].company, MORI.email])).rows[0]?.id || null;
const rvBody = RV_LIDS.map((k) => ({
  leadId: rvLeadIds[k], company: RV.sources[k].company,
  sources: Object.fromEntries(Object.entries(RV.sources[k].s || {}).map(([src, [score, count, url]]) => [src, { score, count, ref: pageRef(src, url), url }])),
  items: RV.items.filter((x) => x.lid === k).map((x) => ({ source: x.source, ref: itemRef(x.source, x.ref), extId: x.ref, role: x.role, rating: x.rating === "" ? null : x.rating, topic: x.topic, posted: x.posted, gist: x.gist })),
}));
const rvImp = rvBody.length ? await call(ADMIN.email, "POST", "/api/mccall/reviews/import", { companies: rvBody }) : { ok: true, j: { results: [] } };
const rvSummary = (rvImp.j.results || []).map((r) => `${r.company} ${r.saved ?? 0}件${(r.rejected || []).length ? `（入らない ${r.rejected.length}件：${r.rejected[0].why}）` : ""}${r.error ? `（${r.error}）` : ""}`);
if (!rvImp.ok) rvSummary.push(`入れられませんでした ${rvImp.status} ${JSON.stringify(rvImp.j).slice(0, 200)}`);
const qMori = await call(MORI.email, "GET", "/api/mccall/queue");
// 口コミのある会社が、森さんの「かける」の何番目に出るか
const rvPos = (qMori.j.items || []).map((x, i) => [i + 1, x.company || (x.lead && x.lead.company) || "", x.id || (x.lead && x.lead.id)]).filter(([, c]) => RV_LIDS.some((k) => RV.sources[k].company === c));

// ---------- 入口（中継）：画面にデモの部品を差し込む・発信の記録・管理者の切り替えの代わり ----------
const dials = [];
const DEMO_JS = String.raw`
(function () {
  // デモだけの部品（本番の画面には入らない）。zoomphonecall:// の発信を止めて、左下に記録として出す
  if (window.__cmDemo) return; window.__cmDemo = true;
  let lastMark = null;
  const wrap = () => { const m = window.mcCallMode; if (!m || m.__w) return; const orig = m.mark; m.mark = function (auto) { const v = orig.apply(this, arguments); lastMark = v; return v; }; m.__w = true; };
  wrap(); setInterval(wrap, 1000);
  const KIND = { 2: "自動", 1: "手で（オン中）", 0: "手で（オフ）" };
  const css = document.createElement("style");
  css.textContent = ".cmd-box{position:fixed;left:12px;bottom:12px;z-index:99999;width:300px;max-height:46vh;overflow:auto;background:#fff;border:2px solid #1d9e75;border-radius:14px;box-shadow:0 6px 24px rgba(13,91,71,.18);font:12px/1.6 system-ui,sans-serif;color:#0d3b30}" +
    ".cmd-box h4{margin:0;padding:8px 12px;background:#0d5b47;color:#fff;font-size:12px;border-radius:11px 11px 0 0;display:flex;justify-content:space-between;align-items:center;cursor:pointer}" +
    ".cmd-box .bd{padding:8px 12px}.cmd-box .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:4px 0}" +
    ".cmd-box button{border:1px solid #1d9e75;background:#e8f6f0;color:#0d5b47;border-radius:999px;padding:2px 10px;font-size:11px;cursor:pointer}" +
    ".cmd-box button.on{background:#1d9e75;color:#fff}.cmd-box ol{margin:4px 0 0;padding-left:18px}.cmd-box li b{color:#0d5b47}" +
    ".cmd-box .auto{color:#fff;background:#1d9e75;border-radius:6px;padding:0 5px;font-size:10px}.cmd-box .man{color:#0d5b47;background:#d9f1e7;border-radius:6px;padding:0 5px;font-size:10px}" +
    ".cmd-flash{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;background:#0d5b47;color:#fff;border-radius:999px;padding:10px 22px;font:bold 15px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)}";
  document.head.appendChild(css);
  const box = document.createElement("div"); box.className = "cmd-box";
  box.innerHTML = '<h4 id="cmdHd"><span>デモ：発信の記録（Zoom は開きません）</span><span id="cmdTg">－</span></h4><div class="bd" id="cmdBd">' +
    '<div class="row">管理者の操作のかわり：<button data-on="1">オンにする</button><button data-on="0">オフにする</button></div>' +
    '<div class="row" style="color:#5a7a70">本番は、画面を開き直すか戻ってきたとき（1分に1回まで）に効きます。デモでは押した直後に読み直します。</div>' +
    '<div class="row"><b id="cmdN">発信 0 回</b><button id="cmdClr">記録を消す</button></div><ol id="cmdList" reversed></ol></div>';
  document.body.appendChild(box);
  // 架電画面（#call）のときだけ出す（リスト管理などで「オンにする」を押すと、管理者自身の設定になってしまうため）
  const vis = () => { box.style.display = /^#call/.test(location.hash) ? "" : "none"; }; vis(); window.addEventListener("hashchange", vis);
  const hd =box.querySelector("#cmdHd"), bd = box.querySelector("#cmdBd");
  hd.addEventListener("click", () => { bd.hidden = !bd.hidden; box.querySelector("#cmdTg").textContent = bd.hidden ? "＋" : "－"; });
  let items = []; try { items = JSON.parse(sessionStorage.getItem("cmdDials") || "[]"); } catch {}
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function draw() {
    box.querySelector("#cmdN").textContent = "発信 " + items.length + " 回（自動 " + items.filter((x) => x.kind === "自動").length + "）";
    box.querySelector("#cmdList").innerHTML = items.slice().reverse().map((x) => '<li><b>' + esc(x.t) + '</b> <span class="' + (x.kind === "自動" ? "auto" : "man") + '">' + esc(x.kind) + '</span> ' + esc(x.company) + '<br><small>' + esc(x.num) + '</small></li>').join("");
    try { sessionStorage.setItem("cmdDials", JSON.stringify(items)); } catch {}
  }
  draw();
  box.querySelector("#cmdClr").addEventListener("click", () => { items = []; draw(); });
  box.querySelectorAll("[data-on]").forEach((b) => b.addEventListener("click", async () => {
    const r = await fetch("/__demo/callmode", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: b.dataset.on === "1" }) }).then((x) => x.json()).catch((e) => ({ error: e.message }));
    if (r.error) { alert("切り替えられませんでした：" + r.error); return; }
    if (window.mcCallMode && window.mcCallMode._t) window.mcCallMode._t.load();
  }));
  function flash(txt) { const f = document.createElement("div"); f.className = "cmd-flash"; f.textContent = txt; document.body.appendChild(f); setTimeout(() => f.remove(), 2200); }
  // 発信のリンクを止める（Zoom アプリを開かない）。画面の「かける」の処理はそのまま動く（発信した印・タイマー）
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href^="zoomphonecall:"]'); if (!a) return;
    e.preventDefault();
    const num = decodeURIComponent(a.getAttribute("href").replace(/^zoomphonecall:\/*/, ""));
    lastMark = null;
    setTimeout(() => {
      if (a.id === "mccRedial") return;   // 「発信しました」をもう一度押した（かけ直し）は数えない
      const kind = lastMark == null ? "手で" : KIND[lastMark] || "手で";
      const el = document.querySelector("p.mcc-co");   // 左の列の会社名（横の「直す」ボタンの文字は除く）
      const co = el ? [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("") : "";
      const t = new Date().toLocaleTimeString("ja-JP");
      items.push({ t, kind, num, company: co.trim().slice(0, 40) }); draw();
      flash((kind === "自動" ? "自動で発信（デモ）：" : "発信（デモ）：") + num);
      fetch("/__demo/dial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t, kind, num }) }).catch(() => {});
    }, 0);
  }, true);
})();
`;
const proxy = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/__demo/demo.js") { res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }); return res.end(DEMO_JS); }
    if (u.pathname === "/__demo/dial" && req.method === "POST") {
      let b = ""; for await (const c of req) b += c; try { const x = JSON.parse(b); dials.push(x); console.log(`[デモ] 発信 ${dials.length}回目：${x.kind}・${x.num}`); } catch {}
      res.writeHead(200, { "content-type": "application/json" }); return res.end("{}");
    }
    if (u.pathname === "/__demo/callmode" && req.method === "POST") {
      let b = ""; for await (const c of req) b += c; let on = false; try { on = !!JSON.parse(b).on; } catch {}
      // ログインしている人を、本物の API で確かめてから、管理者として切り替える
      const me = await realFetch(`${app}/api/me`, { headers: { cookie: req.headers.cookie || "" } }).then((r) => r.json()).catch(() => ({}));
      const email = String(me.username || "").toLowerCase();
      if (!email) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "ログインしている人が分かりません" })); }
      const r = await call(ADMIN.email, "POST", "/api/mccall/callmode/member", { email, on });
      console.log(`[デモ] ${email} のコールモードを${on ? "オン" : "オフ"}に → ${r.status}`);
      res.writeHead(r.ok ? 200 : 400, { "content-type": "application/json" }); return res.end(JSON.stringify(r.ok ? r.j : { error: r.j.error || `HTTP ${r.status}` }));
    }
    const headers = { ...req.headers, host: `127.0.0.1:${APP_PORT}` }; delete headers["accept-encoding"];
    const up = http.request({ host: "127.0.0.1", port: APP_PORT, method: req.method, path: req.url, headers }, (ur) => {
      const ct = String(ur.headers["content-type"] || "");
      if (/text\/html/.test(ct) && /^\/mochica\.html/.test(u.pathname)) {
        let body = ""; ur.setEncoding("utf8"); ur.on("data", (c) => { body += c; });
        ur.on("end", () => {
          body = body.replace(/<\/body>/i, `<script src="/__demo/demo.js"></script></body>`);
          const h = { ...ur.headers }; delete h["content-length"]; delete h["content-encoding"]; delete h.etag;
          res.writeHead(ur.statusCode, h); res.end(body);
        });
        return;
      }
      res.writeHead(ur.statusCode, ur.headers); ur.pipe(res);
    });
    up.on("error", (e) => { res.writeHead(502); res.end("デモのサーバーにつながりません：" + e.message); });
    req.pipe(up);
  } catch (e) { res.writeHead(500); res.end(String(e && e.message)); }
});
proxy.listen(PORT, () => {
  console.log(`
========================================================================
 MOCHICALL コールモードのデモが動いています（手元だけ・本番には何も届きません）
------------------------------------------------------------------------
 インターン（コールモード：オン）
   http://localhost:${PORT}/mochica.html#call
   ${MORI.email} / ${PASS}
 管理者（リスト管理 → メンバー別 →「コールモード：オン／オフ」）
   http://127.0.0.1:${PORT}/mochica.html#list
   ${ADMIN.email} / ${PASS}
 もう1人のインターン（メールに s が入っている人）
   ${OSAWA.email} / ${PASS}
------------------------------------------------------------------------
 準備の結果
   リスト管理のリード ${ids.length}件（森さん${30 + rvRows.length}（うち口コミの会社 ${rvRows.length}）・大沢さん10。森さんの分の電話番号なし：${NOPHONE ? NOPHONE.company : "-"}・形のおかしい番号：${BADPHONE ? BADPHONE.company : "-"}）
   森さんの「かける」に出る会社：${(qMori.j.items || []).length}社${qMori.j.why ? "（空の理由 " + JSON.stringify(qMori.j.why) + "）" : ""}
   メンバー別のカード：${mem.ok ? "2人" : "作れませんでした " + mem.status}
   森さんをオンに：${onMori.ok ? "できた" : "できない " + onMori.status + " " + (onMori.j.error || "")}
   大沢さんをオンに：${onOsawa.ok ? "できた" : "できない " + onOsawa.status + " " + (onOsawa.j.error || "")}
 口コミ（入れた件数）
   ${rvSummary.join("\n   ") || "なし"}
 口コミのある会社（森さんの「かける」の順番・リードの番号）
   ${rvPos.map(([n, c, id]) => `${n}番目 ${c}（id ${id}）${RV_ROLES[c] ? "・募集職種 " + RV_ROLES[c] : ""}`).join("\n   ") || "出ていません"}
 止めるときは Ctrl+C（データは消えます）
========================================================================`);
});
