// 口コミ（server/mcreview.js）の試験（2026-12-14 福井さん「テレアポ画面に口コミ表示・DB に企業と職種で・Claude in Chrome で収集」）。
//   1) 決まりの関数：職種の分類・投稿時期のそろえ方・受け付ける口コミの確かめ（要点120字まで・リンクの行き先）
//   2) API を PGlite の上で通す：集める会社の一覧 → 入れる → 架電画面で読む（募集職種と同じ職種が先）→ 見た会社は一覧から外れる
//   3) 重さ：リード3,000行から集める会社を選ぶ・200件の口コミを並べる（1回で止める時間 50ms まで）
//   使い方：MCCALL_TEST_PGLITE=<PGlite を入れたフォルダ> node dev/mcreview_test.mjs（PGlite が無ければ 2 は飛ばす）
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const M = await import(pathToFileURL(path.join(ROOT, "server", "mcreview.js")).href);
const { roleCat, roleCats, normPosted, urlOk, cleanReviewItem, sortForLead, pickQueue, GIST_MAX, registerMcReviews, linkOf, pageOf, searchName, REVIEW_SOURCES, rankToday, themesOf, digestReviews } = M;
const { heatOf } = await import(pathToFileURL(path.join(ROOT, "server", "mcheat.js")).href);
let fail = 0;
const t = async (name, fn) => { try { await fn(); console.log("ok  ", name); } catch (e) { fail++; console.log("FAIL", name, "\n   ", e.message); } };

// ---- 1) 決まりの関数 ----
await t("職種の分類（書き方の揺れを大きな分類にそろえる）", () => {
  assert.equal(roleCat("法人営業"), "営業");
  assert.equal(roleCat("技術営業"), "営業");
  assert.equal(roleCat("看護助手"), "医療・福祉");
  assert.equal(roleCat("システムエンジニア（SE）"), "エンジニア・IT");
  assert.equal(roleCat("施工管理"), "技術・研究");
  assert.equal(roleCat("一般事務"), "事務・管理");
  assert.equal(roleCat("店長候補"), "販売・サービス");
  assert.equal(roleCat("ＳＥ"), "エンジニア・IT");   // 全角も NFKC でそろえる
  assert.equal(roleCat("SEO担当"), "その他");          // SE の後ろに英字が続くものは SE にしない
  assert.equal(roleCat(""), "");
  assert.deepEqual([...roleCats("営業職・事務職／施工管理")].sort(), ["事務・管理", "営業", "技術・研究"].sort());
});
await t("投稿時期は 2024-03 の形にそろえる", () => {
  assert.equal(normPosted("2024年3月"), "2024-03");
  assert.equal(normPosted("２０２３/１２/０５"), "2023-12");
  assert.equal(normPosted("2022.7"), "2022-07");
  assert.equal(normPosted("2021年"), "2021");
  assert.equal(normPosted("3年前"), "");
});
await t("リンクはその出どころのページだけ通す", () => {
  assert.ok(urlOk("openwork", "https://www.openwork.jp/company_answer.php?m_id=a0910000000Fr8D"));
  assert.ok(urlOk("indeed", "https://jp.indeed.com/cmp/Abc/reviews"));
  assert.ok(!urlOk("openwork", "https://jobtalk.jp/company/1.html"));
  assert.ok(!urlOk("openwork", "javascript:alert(1)"));
  assert.ok(!urlOk("openwork", "https://openwork.jp.evil.example/"));
  assert.ok(!urlOk("nosuch", "https://www.openwork.jp/"));
});
await t("番号（ref）からリンクを組み立てる（2026-12-14 にサイトで確かめた形）", () => {
  assert.equal(linkOf("openwork", { ref: { vid: "a0ARC00000o0qJZ", qco: "4" } }), "https://www.openwork.jp/one_answer.php?vid=a0ARC00000o0qJZ&qco=4");
  assert.equal(pageOf("openwork", { ref: { mid: "a0910000003mlS5" } }), "https://www.openwork.jp/company_answer.php?m_id=a0910000003mlS5");
  assert.equal(linkOf("jobtalk", { ref: { cid: "4097", aid: "7533658" } }), "https://jobtalk.jp/companies/4097/answers/7533658");
  assert.equal(linkOf("syukatsu", { ref: { cid: "96767", eid: "1453735", sect: "screening_experiences/interview" } }), "https://syukatsu-kaigi.jp/companies/96767/screening_experiences/interview/1453735");
  assert.equal(pageOf("indeed", { ref: { cmp: "株式会社ネオキャリア-8450762b" } }), "https://jp.indeed.com/cmp/%E6%A0%AA%E5%BC%8F%E4%BC%9A%E7%A4%BE%E3%83%8D%E3%82%AA%E3%82%AD%E3%83%A3%E3%83%AA%E3%82%A2-8450762b/reviews");
  // 形の違う番号はリンクにしない（別のページへ飛ばさない）
  assert.equal(linkOf("jobtalk", { ref: { cid: "4097", aid: "../../x" } }), "");
  assert.equal(linkOf("syukatsu", { ref: { cid: "1", eid: "2", sect: "../admin" } }), "");
  assert.equal(linkOf("indeed", { ref: { cmp: "a/b" } }), "");
  assert.match(cleanReviewItem({ source: "jobtalk", ref: { cid: "x" }, gist: "a" }).why, /形が 転職会議/);
  // 検索ページの形（集める手順が使う）は、そのサイトのもの
  for (const [k, v] of Object.entries(REVIEW_SOURCES)) assert.ok(urlOk(k, v.search("ネオキャリア")), k);
});
await t("口コミサイトで探す名前は法人格とかっこ書きを外す", () => {
  assert.equal(searchName("株式会社ネオキャリア"), "ネオキャリア");
  assert.equal(searchName("（株）アルファ建設（東京支店）"), "アルファ建設");
  assert.equal(searchName("医療法人社団 さくら会"), "さくら会");
});
await t("要点は120字まで・本文をそのまま写した長い文は断る", () => {
  const base = { source: "jobtalk", url: "https://jobtalk.jp/company/123/review_1.html", role: "営業", rating: 3.4, posted: "2024年5月", gist: "残業は月20時間ほど。若手にも任せる社風" };
  const ok = cleanReviewItem(base);
  assert.ok(ok.it, ok.why);
  assert.equal(ok.it.role_cat, "営業"); assert.equal(ok.it.posted, "2024-05"); assert.equal(ok.it.kind, "employee");
  assert.match(cleanReviewItem({ ...base, gist: "あ".repeat(GIST_MAX + 1) }).why, /120字まで/);
  assert.equal(cleanReviewItem({ ...base, gist: "あ".repeat(GIST_MAX) }).it.gist.length, GIST_MAX);
  assert.match(cleanReviewItem({ ...base, gist: "  " }).why, /空/);
  assert.match(cleanReviewItem({ ...base, url: "https://example.com/" }).why, /転職会議 のページではありません/);
  assert.match(cleanReviewItem({ ...base, source: "google" }).why, /受け付けていません/);
  assert.equal(cleanReviewItem({ ...base, rating: 9 }).it.rating, null);   // 5段階の外は捨てる（口コミは残す）
  assert.equal(cleanReviewItem({ ...base, source: "syukatsu", url: "https://syukatsu-kaigi.jp/companies/1/reports/2" }).it.kind, "student");
  // 同じ口コミは同じ印（サイトの番号があればそれを使う）
  assert.equal(cleanReviewItem({ ...base, extId: "r_99" }).it.uid, "jobtalk:r_99");
  assert.equal(cleanReviewItem(base).it.uid, cleanReviewItem({ ...base }).it.uid);
});
await t("募集職種と同じ職種を先に、その中は新しい順", () => {
  const rows = [{ id: 1, role_cat: "事務・管理", posted: "2025-01" }, { id: 2, role_cat: "営業", posted: "2023-01" }, { id: 3, role_cat: "営業", posted: "2024-06" }, { id: 4, role_cat: null, posted: "" }];
  const s = sortForLead(rows, new Set(["営業"]));
  assert.deepEqual(s.map((x) => x.id), [3, 2, 1, 4]);
  assert.deepEqual(s.map((x) => x.match), [true, true, false, false]);
});
await t("集める会社：同じ会社は1社に・最近見た会社は飛ばす", () => {
  const rows = [{ id: 1, company: "株式会社ABC" }, { id: 2, company: "ABC" }, { id: 3, company: "（株）ＸＹＺ" }, { id: 4, company: "Q" }, { id: 5, company: "株式会社ネオ" }];
  const q = pickQueue(rows, new Set(["xyz"]), 10);
  assert.deepEqual(q.map((x) => x.id), [1, 5]);
  assert.equal(pickQueue(rows, new Set(), 1).length, 1);
});

await t("今日の分を集める順：激アツ → アツい → 推定アポ率 → ホット度（2026-12-15）", () => {
  const rows = [
    { id: 1, heat: "", apo_p: 0.08, hot: 1 }, { id: 2, heat: "hot", apo_p: 0.01, hot: 0 }, { id: 3, heat: "max", apo_p: null, hot: 0 },
    { id: 4, heat: "", apo_p: 0.12, hot: 0 }, { id: 5, heat: "", apo_p: null, hot: 3 }, { id: 6, heat: "", apo_p: 0.08, hot: 2 },
  ];
  assert.deepEqual(rankToday(rows).map((r) => r.id), [3, 2, 4, 6, 1, 5]);
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5, 6], "元の並びは変えない");
});

await t("口コミの要点：テーマに分け、採用の困りごとを先に・代表は並びのいちばん上（2026-12-15）", () => {
  assert.deepEqual(themesOf({ gist: "若手がすぐ辞めて定着しない。教育の仕組みも無い" }), ["teichaku", "ikusei"]);
  assert.deepEqual(themesOf({ gist: "面接は2回で最終は社長", topic: "" }), ["senko"]);
  assert.deepEqual(themesOf({ gist: "人事と役員の最終面接", kind: "student" }), ["senko"]);
  assert.deepEqual(themesOf({ gist: "残業が多く有給が取りにくい", rating: 4 }), ["hataraki", "good"]);
  assert.deepEqual(themesOf({ gist: "インフラ向けの製品が強み" }), []);
  const items = [
    { id: 1, gist: "人手不足で残業が多い" }, { id: 2, gist: "若手の離職が多い" }, { id: 3, gist: "人手が足りない" },
    { id: 4, gist: "面接はオンライン", topic: "面接・選考" }, { id: 5, gist: "製品が強み" },
  ];
  const d = digestReviews(items);
  assert.deepEqual(d.themes.map((x) => [x.k, x.n, x.ids[0]]), [["teichaku", 1, 2], ["hitode", 2, 1], ["senko", 1, 4], ["hataraki", 1, 1]]);
  assert.equal(d.used, 4, "テーマに入らない口コミ（製品が強み）は要点に数えない");
  assert.match(d.hook, /「人手不足」「定着・離職」/, "困りごとは多い順に2つまで");
  // 困りごとの代表は評価の低いもの、良い点の代表は評価の高いもの
  const d2 = digestReviews([{ id: 1, gist: "キャリアのために前向きに退職した", rating: 3.5 }, { id: 2, gist: "若手がすぐ辞める", rating: 1 }, { id: 3, gist: "x", rating: 4 }, { id: 4, gist: "y", rating: 5 }]);
  assert.deepEqual(d2.themes.find((x) => x.k === "teichaku").ids, [2, 1]);
  assert.deepEqual(d2.themes.find((x) => x.k === "good").ids, [4, 3]);
  // 同じ口コミを2つのテーマの代表にしない（代わりが無いときだけ同じもの）
  const d3 = digestReviews([{ id: 1, gist: "若手が辞めて育たない", rating: 1 }, { id: 2, gist: "研修が少ない", rating: 2 }]);
  assert.deepEqual(d3.themes.map((x) => [x.k, x.pick]), [["teichaku", 1], ["ikusei", 2]]);
  const d4 = digestReviews([{ id: 1, gist: "若手が辞めて育たない", rating: 1 }]);
  assert.deepEqual(d4.themes.map((x) => [x.k, x.pick]), [["teichaku", 1], ["ikusei", 1]]);
  assert.equal(digestReviews([{ id: 1, gist: "面接は1回" }]).hook, "", "困りごとが無ければきっかけの文は出さない");
});

// ---- 3) 重さ ----
await t(`重さ：口コミ30件をテーマに分けて要点にする（${SCALE.users}人が同時に開く）`, async () => {
  const items = rowsOf(30, (i) => ({ id: i, gist: ["若手が辞める・教育が手薄で人手不足", "面接は2回", "残業が多く給与が低い", "製品が強み"][i % 4], rating: i % 5, topic: i % 3 ? "" : "面接・選考" }));
  await perf("口コミ：30件を要点にする ×30人", async () => { for (let u = 0; u < SCALE.users; u++) digestReviews(items.map((x) => ({ ...x, themes: themesOf(x) }))); }, { ms: 50 });
});
await t("重さ：今日の分 3,000社に熱さを付けて並べる（全員の今日の分の最大くらい）", async () => {
  const now = Date.now(), ym = new Date(now + 9 * 3600e3).toISOString().slice(0, 7);
  const rows = rowsOf(3000, (i) => ({ id: i, company: `会社${i}`, hot: i % 4, apo_p: (i % 97) / 1000, seg: i % 7 ? {} : { whenYm: ym }, hearing: {}, xd: {} }));
  await perf("口コミ：今日の分 3,000社に熱さを付けて並べる", async () => rankToday(rows.map((r) => ({ ...r, heat: heatOf({ lead: r, now }).lv || "" }))), { ms: 50 });
});
await t("重さ：リード3,000行（会社名の鍵を作る）から10社を選ぶ・すべて見た後の最悪の場合も", async () => {
  const rows = rowsOf(3000, (i) => ({ id: i, company: `株式会社テスト商事${i % 2500}` }));
  const all = new Set(rows.map((r) => `テスト商事${r.id % 2500}`.toLowerCase()));
  await perf("口コミ：3,000行から集める会社を選ぶ（全部見たあと＝最後まで読む）", async () => pickQueue(rows, all, 10), { ms: 200 });
  await perf("口コミ：3,000行から集める会社を選ぶ（ふだん）", async () => pickQueue(rows, new Set(), 10), { ms: 200 });
});
await t(`重さ：1社200件の口コミを並べる（${SCALE.users}人が同時に開く）`, async () => {
  const items = rowsOf(200, (i) => ({ id: i, role_cat: ["営業", "事務・管理", "エンジニア・IT", null][i % 4], posted: `202${i % 5}-0${(i % 9) + 1}` }));
  await perf("口コミ：200件を募集職種で並べ替え ×30人", async () => { for (let u = 0; u < SCALE.users; u++) sortForLead(items, new Set(["営業", "技術・研究"])); }, { ms: 300 });
});

// ---- 2) API を PGlite で ----
const PGLITE_DIR = process.env.MCCALL_TEST_PGLITE || "";
let PGlite = null;
try { const req = createRequire(path.join(PGLITE_DIR || path.join(HERE, "demo"), "package.json")); ({ PGlite } = await import(pathToFileURL(req.resolve("@electric-sql/pglite")).href)); }
catch { console.log("skip API の試験（PGlite が無い。MCCALL_TEST_PGLITE で場所を教えてください）"); }
if (PGlite) {
  const db = new PGlite();
  const pool = { query: async (s, a) => { const r = await db.query(s, a); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  await db.exec(`CREATE TABLE mc_call_lists (id SERIAL PRIMARY KEY, biz TEXT, closed BOOLEAN DEFAULT false);
    CREATE TABLE mc_call_leads (id SERIAL PRIMARY KEY, list_id INT, company TEXT, assigned_to TEXT, next_at TIMESTAMPTZ, done BOOLEAN DEFAULT false, dup_of INT, research JSONB);
    INSERT INTO mc_call_lists (biz, closed) VALUES ('MOCHICA', false), ('MOCHICA', true);
    INSERT INTO mc_call_leads (list_id, company, assigned_to, next_at, research) VALUES
      (1, '株式会社アルファ建設', 'a@x', now(), '{"roles":"施工管理・営業"}'),
      (1, 'ベータ商事株式会社', NULL, now(), NULL),
      (1, 'アルファ建設', NULL, NULL, NULL),
      (2, '閉じたリストの会社', 'a@x', now(), NULL);`);
  const routes = {};
  const app = { get: (p, h) => (routes[`GET ${p}`] = h), post: (p, h) => (routes[`POST ${p}`] = h), delete: (p, h) => (routes[`DELETE ${p}`] = h) };
  let admin = true;
  const guard = (fn) => async (req, res) => fn(req, res);
  const adminOnly = (fn) => async (req, res) => (admin ? fn(req, res) : res.status(403).json({ error: "管理者だけ" }));
  registerMcReviews(app, { guard, adminOnly, leadOk: async (_req, listId) => listId === 1, pool });
  const call = async (key, { params = {}, query = {}, body = null } = {}) => {
    let code = 200, out = null;
    const res = { status(c) { code = c; return this; }, json(j) { out = j; return this; } };
    await routes[key]({ params, query, body, user: "fukui@x" }, res);
    return { code, j: out };
  };
  await t("API：集める会社は配られた会社から・同じ会社は1社・閉じたリストは出さない", async () => {
    const { code, j } = await call("GET /api/mccall/reviews/queue", { query: { limit: "10" } });
    assert.equal(code, 200, JSON.stringify(j));
    assert.deepEqual(j.items.map((x) => x.company), ["株式会社アルファ建設", "ベータ商事株式会社"]);
    assert.equal(j.items[0].q, "アルファ建設");
    assert.ok(!JSON.stringify(j).includes("?"), "引数つきの URL を返さない（集める側の道具で伏せられる）");
    assert.equal(j.items[0].roles, "施工管理・営業");
    assert.equal(j.gistMax, GIST_MAX);
  });
  await t("API：入れる → 長い要点と違うリンクは理由つきで断る・見た印が付く", async () => {
    const body = { companies: [{ leadId: 1, company: "アルファ建設（書き方の揺れ）", sources: { openwork: { score: 3.1, count: 42, ref: { mid: "a0910000003mlS5" } }, jobtalk: { none: true }, nosuch: { score: 5 } },
      items: [
        { source: "openwork", extId: "ow1", role: "施工管理", rating: 3, posted: "2024年4月", topic: "働きがい", gist: "現場ごとに裁量が大きく若手でも任される", ref: { vid: "a0ARC00000o0qJZ", qco: "4" } },
        { source: "openwork", extId: "ow2", role: "一般事務", rating: 2.5, posted: "2025年1月", gist: "残業は少なめ", url: "https://www.openwork.jp/answer.php?id=2" },
        { source: "openwork", extId: "ow3", role: "営業", posted: "2023年2月", gist: "あ".repeat(130), url: "https://www.openwork.jp/answer.php?id=3" },
        { source: "openwork", extId: "ow4", role: "営業", gist: "飛び込み中心", url: "https://jobtalk.jp/x" },
      ] }] };
    const { code, j } = await call("POST /api/mccall/reviews/import", { body });
    assert.equal(code, 200, JSON.stringify(j));
    const r = j.results[0];
    assert.equal(r.saved, 2); assert.equal(r.rejected.length, 2);
    assert.equal(r.ckey, "アルファ建設");   // リードの会社名で鍵を作る（送られた書き方の揺れは使わない）
    const ck = (await db.query(`SELECT sources FROM mc_review_checks WHERE ckey='アルファ建設'`)).rows[0].sources;
    assert.equal(ck.openwork.n, 2); assert.equal(ck.openwork.score, 3.1); assert.equal(ck.jobtalk.none, true); assert.equal(ck.nosuch, undefined);
    // 同じ口コミを送り直しても増えない（要点は新しいものに変わる）
    body.companies[0].items = [{ ...body.companies[0].items[0], gist: "裁量が大きい（言い直し）" }];
    await call("POST /api/mccall/reviews/import", { body });
    assert.equal(+(await db.query(`SELECT count(*) AS n FROM mc_reviews`)).rows[0].n, 2);
  });
  await t("API：架電画面で読む（募集職種と同じ職種が先・総合評価つき）", async () => {
    const { code, j } = await call("GET /api/mccall/leads/:id/reviews", { params: { id: "1" } });
    assert.equal(code, 200, JSON.stringify(j));
    assert.deepEqual(j.items.map((x) => x.role), ["施工管理", "一般事務"]);
    assert.equal(j.items[0].match, true); assert.equal(j.items[0].gist, "裁量が大きい（言い直し）"); assert.equal(j.items[0].srcName, "OpenWork");
    assert.equal(j.sources.openwork.score, 3.1); assert.equal(j.sources.openwork.count, 42); assert.equal(j.sources.jobtalk, undefined);   // ページが無かったサイトは出さない
    assert.equal(j.sources.openwork.url, "https://www.openwork.jp/company_answer.php?m_id=a0910000003mlS5");
    assert.equal(j.items[0].url, "https://www.openwork.jp/one_answer.php?vid=a0ARC00000o0qJZ&qco=4");
    // 同じ会社の別のリード（会社名の書き方が違う）でも同じ口コミが出る
    const j3 = (await call("GET /api/mccall/leads/:id/reviews", { params: { id: "3" } })).j;
    assert.equal(j3.items.length, 2);
    // 担当でないリストのリードは読めない
    assert.equal((await call("GET /api/mccall/leads/:id/reviews", { params: { id: "4" } })).code, 404);
  });
  await t("API：見た会社は次の一覧から外れる・管理者でないと集められない・消せる", async () => {
    const { j } = await call("GET /api/mccall/reviews/queue");
    assert.deepEqual(j.items.map((x) => x.company), ["ベータ商事株式会社"]);
    assert.equal(j.stats.reviews, 2); assert.equal(j.stats.companies, 1);
    // Indeed をまだ見ていない会社（人の確認で飛ばした会社）は、source=indeed なら出る
    const ji = (await call("GET /api/mccall/reviews/queue", { query: { source: "indeed" } })).j;
    assert.deepEqual(ji.items.map((x) => x.company), ["株式会社アルファ建設", "ベータ商事株式会社"]);
    assert.equal(ji.only, "indeed");
    const jj = (await call("GET /api/mccall/reviews/queue", { query: { source: "jobtalk" } })).j;   // 転職会議は「ページが無かった」と見た印がある
    assert.deepEqual(jj.items.map((x) => x.company), ["ベータ商事株式会社"]);
    // prio=today：今日かけるリストの会社だけを、激アツ → アツい → 推定アポ率の順に（2026-12-15）
    const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), ym = day.slice(0, 7);
    await db.exec(`ALTER TABLE mc_call_leads ADD COLUMN src TEXT, ADD COLUMN src_key TEXT, ADD COLUMN hot SMALLINT, ADD COLUMN apo_p REAL, ADD COLUMN seg JSONB, ADD COLUMN xd JSONB, ADD COLUMN hearing JSONB;
      CREATE TABLE mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, ext JSONB);
      CREATE TABLE mc_call_logs (id SERIAL, lead_id INT, outcome TEXT, created_at TIMESTAMPTZ DEFAULT now(), undone BOOLEAN DEFAULT false);
      CREATE TABLE mc_book_links (lead_id INT, opened_at TIMESTAMPTZ, booked_at TIMESTAMPTZ, open_n INT);
      INSERT INTO mc_call_leads (list_id, company, src, src_key, hot, apo_p, seg) VALUES
        (1, '低い商事', 'bales', 'L1|r1', 0, 0.01, '{}'),
        (1, '高い工業', 'bales', 'L1|r2', 0, 0.09, '{}'),
        (1, '激アツ製作所', 'bales', 'L1|r3', 3, 0.02, '{"whenYm":"${ym}"}'),
        (1, '断られた激アツ', 'bales', 'L1|r4', 3, 0.5, '{"whenYm":"${ym}"}'),
        (1, '今日の分に無い会社', 'bales', 'L1|r9', 3, 0.9, '{"whenYm":"${ym}"}'),
        (1, '未割り振りの会社', 'bales', 'L1|r8', 0, 0.8, '{}');
      INSERT INTO mochica_bales_today VALUES
        ('L1', 'owner|岩浪', '${day}', '["r1","r2"]', '[["L1","r3"]]'),
        ('L1', 'owner|内藤', '${day}', '["r4"]', NULL),
        ('L1', 'owner|', '${day}', '["r8"]', NULL),
        ('L1', 'owner|岩浪', '2000-01-01', '["r9"]', NULL);
      INSERT INTO mc_call_logs (lead_id, outcome) SELECT id, 'reject' FROM mc_call_leads WHERE company = '断られた激アツ';`);
    const jt = (await call("GET /api/mccall/reviews/queue", { query: { prio: "today" } })).j;
    assert.equal(jt.prio, "today");
    assert.deepEqual(jt.items.map((x) => x.company), ["激アツ製作所", "断られた激アツ", "高い工業", "低い商事"], JSON.stringify(jt.items));
    assert.equal(jt.items[0].heat, "max"); assert.equal(jt.items[1].heat, "", "30日以内に断られた会社は熱さを出さない（架電画面と同じ）");
    assert.equal(jt.items[0].who, "岩浪"); assert.equal(jt.items[2].apoP, 0.09);
    assert.equal((await call("GET /api/mccall/reviews/queue")).j.items[0].heat, undefined, "ふだんの一覧には熱さを付けない");
    assert.equal(jt.day, day);
    // 朝いちばん（今日の分をまだだれも作っていない）は、いちばん新しい日の分を使う
    await db.exec(`UPDATE mochica_bales_today SET day = '1999-01-01' WHERE day = '${day}'`);
    const jy = (await call("GET /api/mccall/reviews/queue", { query: { prio: "today" } })).j;
    assert.equal(jy.day, "2000-01-01"); assert.deepEqual(jy.items.map((x) => x.company), ["今日の分に無い会社"]);
    await db.exec(`UPDATE mochica_bales_today SET day = '${day}' WHERE day = '1999-01-01'`);
    admin = false;
    assert.equal((await call("POST /api/mccall/reviews/import", { body: { companies: [] } })).code, 403);
    admin = true;
    assert.equal((await call("POST /api/mccall/reviews/import", { body: { companies: [] } })).code, 400);
    const id = (await db.query(`SELECT id FROM mc_reviews ORDER BY id LIMIT 1`)).rows[0].id;
    assert.equal((await call("DELETE /api/mccall/reviews/:id", { params: { id: String(id) } })).code, 200);
    assert.equal((await call("DELETE /api/mccall/reviews/:id", { params: { id: String(id) } })).code, 404);
  });
}
console.log(fail ? `\n${fail}件 失敗` : "\nすべて通りました");
process.exit(fail ? 1 : 0);
