// 新卒媒体の掲載（server/mcmedia.js・server/mcmedia*.js）の試験。
//   DB なし：node dev/mcmedia_check.mjs
//   DB あり（使い捨ての Postgres で、偽の媒体を読んで全リードと突き合わせるところまで）：DATABASE_URL=postgres://...?sslmode=disable node dev/mcmedia_check.mjs
import assert from "node:assert/strict";
import { parseRobots, robotsAllows, makeFetcher, RobotsDenied, prefOf } from "../server/mcmediafetch.js";
import { collect } from "../server/mcmediacollect.js";
import { MEDIA } from "../server/mcmediacatalog.js";
process.env.MCCALL_NIGHT_OFF = "1";   // この試験は時刻に関係なく回す（夜の窓だけ読む決まりは dev/mcnight_test.mjs で確かめる）

let pass = 0; const ok = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log("  ok", name); }, (e) => { console.error("  NG", name, "\n", e); process.exitCode = 1; });

// ---- robots.txt ----
await ok("robots：* のまとまりの Disallow/Allow を、長く当たるほうで決める", () => {
  const r = parseRobots(`User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /search\nAllow: /search/company/\nDisallow: /*?sort=\nCrawl-delay: 5\n`);
  assert.equal(r.delay, 5);
  assert.equal(robotsAllows(r, "/company/1/"), true);
  assert.equal(robotsAllows(r, "/search?q=a"), false);
  assert.equal(robotsAllows(r, "/search/company/2"), true);
  assert.equal(robotsAllows(r, "/list?sort=new"), false);
});
await ok("robots：空の Disallow は全部許可、$ は末尾一致", () => {
  const r = parseRobots(`User-agent: *\nDisallow:\nDisallow: /*.pdf$\n`);
  assert.equal(robotsAllows(r, "/a.pdf"), false); assert.equal(robotsAllows(r, "/a.pdf?x=1"), true); assert.equal(robotsAllows(r, "/"), true);
});
await ok("都道府県を住所から取る", () => { assert.equal(prefOf("本社所在地 大阪府大阪市北区"), "大阪府"); assert.equal(prefOf("所在地なし"), ""); });

// ---- 取得：robots の禁止は取りに行かない・読めない robots は止める ----
function fakeFetch(pages) {
  const calls = [];
  const f = async (url) => { calls.push(url); const p = pages[url];
    if (p instanceof Error) throw p;
    const body = p == null ? "" : typeof p === "string" ? p : p.body; const status = p == null ? 404 : (p.status || 200);
    return { status, url, headers: new Map(), body: null, arrayBuffer: async () => new TextEncoder().encode(body).buffer, text: async () => body }; };
  f.calls = calls; return f;
}
await ok("取得：robots で禁止のページは取りに行かず RobotsDenied", async () => {
  const ff = fakeFetch({ "https://m.example/robots.txt": "User-agent: *\nDisallow: /secret\n", "https://m.example/ok": "hello" });
  const f = makeFetcher({ delayMs: 0, fetchImpl: ff });
  assert.equal(await f.getText("https://m.example/ok"), "hello");
  await assert.rejects(() => f.get("https://m.example/secret/1"), RobotsDenied);
  assert.ok(!ff.calls.includes("https://m.example/secret/1"));
});
await ok("取得：robots.txt が 5xx なら止める（全部許可とみなさない）", async () => {
  const f = makeFetcher({ delayMs: 0, fetchImpl: fakeFetch({ "https://x.example/robots.txt": { status: 503, body: "" } }) });
  await assert.rejects(() => f.get("https://x.example/a"), /robots\.txt を確かめられない/);
});
await ok("取得：サイトマップの索引をたどる", async () => {
  const f = makeFetcher({ delayMs: 0, fetchImpl: fakeFetch({ "https://s.example/robots.txt": "", "https://s.example/sm.xml": "<sitemapindex><sitemap><loc>https://s.example/a.xml</loc></sitemap></sitemapindex>",
    "https://s.example/a.xml": "<urlset><url><loc>https://s.example/c/1</loc></url><url><loc><![CDATA[https://s.example/c/2?a=1&amp;b=2]]></loc></url></urlset>" }) });
  const out = []; for await (const l of f.sitemap("https://s.example/sm.xml")) out.push(l);
  assert.deepEqual(out, ["https://s.example/c/1", "https://s.example/c/2?a=1&b=2"]);
});
await ok("読み切り：社名らしくないものは落とし、同じ key は1件にする", async () => {
  const ad = { kind: "list", async *list() { yield { name: "株式会社A", key: "1" }; yield { name: "株式会社A", key: "1" }; yield { name: "x" }; yield { name: "<b>bad</b>" }; yield { name: "B株式会社", url: "https://m/b" }; } };
  const got = []; const r = await collect(ad, { onItem: async (it) => got.push(it) });
  assert.equal(r.ok, true); assert.equal(got.length, 2); assert.equal(got[1].key, "https://m/b");
});
await ok("読み切り：none の媒体は理由を返す", async () => { const r = await collect({ kind: "none", reason: "ログインが要る" }); assert.equal(r.ok, false); assert.equal(r.error, "ログインが要る"); });
await ok("媒体の一覧：106媒体で id が重ならず、全部に読み取りがある（list は how・expect、none は reason）", async () => {
  assert.equal(MEDIA.length, 106); assert.equal(new Set(MEDIA.map((m) => m.id)).size, 106);
  const { ADAPTERS } = await import("../server/mcmediaads.js");
  for (const m of MEDIA) { const a = ADAPTERS[m.id]; assert.ok(a, m.id); assert.equal(a.id, m.id);
    if (a.kind === "list") { assert.ok(a.how && a.expect > 0 && typeof a.list === "function", m.id); } else { assert.equal(a.kind, "none", m.id); assert.ok(a.reason, m.id); } }
});
await ok("読み取りは fetch・http を直接使わない（robots と間隔を守るため ctx を通す）", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../server/mcmediaads.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /fetch\(|globalThis\.fetch|from "node:https?"|from "https?"|child_process|node:net/);
});

// ---- 社名の突き合わせ（mccall.js を読み込むので、DB が無くても読み込めることも確かめる） ----
const { mediaKey, judgeLead } = await import("../server/mcmedia.js");
await ok("社名の形：飾り・法人格・全角半角をならす", () => {
  assert.equal(mediaKey("【28卒】株式会社ＡＢＣ"), mediaKey("ABC株式会社"));
  assert.equal(mediaKey("アンダーツリー株式会社＜ＫＩＣＯＮＡ（キコーナ）＞"), mediaKey("アンダーツリー（株）"));
  assert.equal(mediaKey("（株）"), mediaKey("(株)"));
  assert.notEqual(mediaKey("社会福祉法人平成会"), mediaKey("医療法人社団平成会"));
});
const H = (o) => ({ media: "m1", mkey: "しけんようのながいしゃめい", company: "A", pref: "", phone: "", web: "", url: "", grad: "28卒", ...o });
await ok("判定：電話が一致すれば有（根拠は電話・Web）", () => {
  const v = judgeLead({ phones: ["0312345678"], webs: [], pref: "" }, [H({ phone: "03-1234-5678", pref: "東京都" }), H({ media: "m2", pref: "大阪府" })], { m1: "媒体1" });
  assert.equal(v.st, "有"); assert.equal(v.basis, "社名と電話・Web が一致"); assert.deepEqual(v.media.map((m) => m.id), ["m1"]);
});
await ok("判定：都道府県が違う会社しか無ければ空欄（別の会社とみなす）", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "福島県" }, [H({ pref: "広島県" })]);
  assert.equal(v.st, null); assert.match(v.note, /所在地が違う/);
});
await ok("判定：都道府県が一致すれば有、媒体側に都道府県が無い行も足す", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "東京都" }, [H({ pref: "東京都" }), H({ media: "m2", pref: "" }), H({ media: "m3", pref: "大阪府" })]);
  assert.equal(v.st, "有"); assert.deepEqual(v.media.map((m) => m.id).sort(), ["m1", "m2"]);
});
await ok("判定：同名が複数の都道府県にあり、リードの都道府県が分からなければ空欄", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "" }, [H({ pref: "東京都" }), H({ media: "m2", pref: "大阪府" })]);
  assert.equal(v.st, null); assert.match(v.note, /複数の都道府県/);
});
await ok("判定：何も分からなければ社名だけで有（根拠に書く）・卒年はまとめる", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "" }, [H({ grad: "28卒" }), H({ grad: "27卒" })]);
  assert.equal(v.st, "有"); assert.equal(v.basis, "社名が一致"); assert.equal(v.media[0].grad, "28卒・27卒");
});
await ok("判定：社名だけで比べるとき、短い社名は空欄（同名の別会社かもしれない）", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "" }, [H({ mkey: "ソルト" })]); assert.equal(v.st, null); assert.match(v.note, /社名が短く/);
  assert.equal(judgeLead({ phones: ["0312345678"], webs: [], pref: "" }, [H({ mkey: "ソルト", phone: "0312345678" })]).st, "有");   // 電話が合えば短くても有
  assert.equal(judgeLead({ phones: [], webs: [], pref: "" }, [H({ mkey: "ナイカイ塩業" })]).st, "有");
});
await ok("判定：長期インターンだけなら空欄（新卒採用の根拠にしない）", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "" }, [H({ grad: "長期インターン" })]); assert.equal(v.st, null); assert.match(v.note, /長期インターン/);
  assert.equal(judgeLead({ phones: [], webs: [], pref: "" }, [H({ grad: "長期インターン" }), H({ media: "m2", grad: "28卒" })]).st, "有");
});
// ---- 2026-12-25 オーナーの決定（同名の見分け） ----
await ok("判定：本社が「東京都、愛知県」のように並ぶ会社は、どれかの県と一致すれば同じ県とみなす", () => {
  for (const pref of ["東京都", "愛知県"]) { const v = judgeLead({ phones: [], webs: [], pref }, [H({ pref: "東京都、愛知県" })]); assert.equal(v.st, "有", pref); assert.equal(v.basis, "社名と都道府県が一致"); }
  const ng = judgeLead({ phones: [], webs: [], pref: "福岡県" }, [H({ pref: "東京都、愛知県" })]); assert.equal(ng.st, null); assert.match(ng.note, /所在地が違う/);
  //   県の分からないリード：1社だけ（県は2つ書いてある）なら、前と同じく社名の一致で有。県が食い違う2社なら決めない
  assert.equal(judgeLead({ phones: [], webs: [], pref: "" }, [H({ pref: "東京都、愛知県" })]).st, "有");
  assert.equal(judgeLead({ phones: [], webs: [], pref: "" }, [H({ pref: "東京都、愛知県" }), H({ media: "m2", pref: "大阪府" })]).st, null);
});
await ok("判定：2文字以下の社名は、電話か Web が一致したときだけ「有」（県だけの一致では結ばない・一致した行だけを使う）", () => {
  const S = (o) => H({ mkey: "共和", ...o });
  const pref = judgeLead({ phones: [], webs: [], pref: "静岡県" }, [S({ pref: "静岡県" })]); assert.equal(pref.st, null); assert.match(pref.note, /社名が短く（2文字以下）/);
  const tel = judgeLead({ phones: ["0544265151"], webs: [], pref: "" }, [S({ pref: "静岡県", phone: "0544-26-5151" }), S({ media: "m2", pref: "静岡県" }), S({ media: "m3" })]);
  assert.equal(tel.st, "有"); assert.deepEqual(tel.media.map((m) => m.id), ["m1"]);
  assert.equal(judgeLead({ phones: [], webs: ["kyowa.example.jp"], pref: "" }, [S({ web: "https://kyowa.example.jp/" })]).st, "有");
});
await ok("判定：決められないときは、どの媒体の同名か（amb）を残す", () => {
  const v = judgeLead({ phones: [], webs: [], pref: "福島県" }, [H({ media: "onecareer", pref: "広島県" }), H({ media: "job-mynavi", pref: "東京都" }), H({ media: "onecareer", pref: "広島県" })]);
  assert.deepEqual(v.amb, ["job-mynavi", "onecareer"]);
});
await ok("マイナビ：会社概要から本社の県（並んでいれば全部）・電話・問合せ先のメールのドメインを取る", async () => {
  const { ADAPTERS } = await import("../server/mcmediaads.js"); const F = ADAPTERS["job-mynavi"].factsOf;
  assert.deepEqual(F("<table><tr><th>本社</th><td>東京都、愛知県</td></tr><tr><th>問合せ先</th><td>〒460-0001 愛知県名古屋市 電話番号 052-123-4567 saiyo@abc.example.jp</td></tr></table>"), { pref: "東京都、愛知県", phone: "0521234567", web: "abc.example.jp" });
  assert.equal(F("<p>本社所在地 大阪府大阪市北区1-1 工場 兵庫県</p>").pref, "大阪府");
  assert.deepEqual(F("<p>会社の紹介</p>"), { pref: "", phone: "", web: "" });
});
await ok("マイナビ：社名読みの前に、選ばれた会社だけを開いて保存する。読めない・無いページがあっても一覧の読み取りは失敗にしない", async () => {
  const { ADAPTERS } = await import("../server/mcmediaads.js"); const got = [], saved = {}; const u = (id) => `https://job.mynavi.jp/28/pc/search/corp${id}/outline.html`;
  const ctx = { log() {}, known: async (id) => (id === "9000005" ? null : { name: `既知${id}株式会社` }), async *sitemap(url) { if (/2028/.test(url)) for (const id of ["9000001", "9000002", "9000003", "9000004", "9000005"]) yield u(id); },
    get: async (url) => { got.push(url); if (url === u("9000002")) throw new Error("つながらない"); if (url === u("9000003")) return { status: 404, text: "" }; return { status: 200, text: "<h1>新しい会社株式会社</h1><p>本社 東京都 電話番号 03-1234-5678</p>" }; },
    fillTargets: async () => ["9000001", "9000002", "9000003", "9999999"], fillSave: async (id, f) => { saved[id] = f; } };
  const out = []; for await (const x of ADAPTERS["job-mynavi"].list(ctx)) out.push(x);
  assert.equal(out.length, 5); assert.equal(ctx.unknown, 0);
  assert.deepEqual(got, [u("9000001"), u("9000002"), u("9000003"), u("9000005")], "選ばれた会社が先・社名の分からない会社は後・一覧に無い会社・選ばれていない会社は開かない");
  assert.equal(saved["9000001"].pref, "東京都"); assert.equal(saved["9000001"].phone, "0312345678"); assert.deepEqual(saved["9000003"], { pref: "", phone: "", web: "" }); assert.ok(!("9000002" in saved), "読めなかった会社は次の夜にもう一度");
  assert.deepEqual([ctx.names.fill, ctx.names.filled], [3, 1]);
});
await ok("判定：掲載が無ければ null（「無」にしない）", () => { assert.equal(judgeLead({ phones: [], webs: [], pref: "" }, []), null); });

// ---- DB あり：偽の媒体を読んで、全リードに書く ----
if (process.env.DATABASE_URL) {
  const db = await import("../server/db.js"); await db.initDb();
  const P = db.dbPool();
  const M = await import("../server/mcmedia.js");
  await P.query(`CREATE TABLE IF NOT EXISTS mc_call_leads (id SERIAL PRIMARY KEY, company TEXT, phone TEXT, info JSONB, data JSONB, seg JSONB)`);
  await M.mediaStatus();   // 表を作る
  await P.query(`TRUNCATE mc_media_corpus, mc_media_runs; DELETE FROM mc_call_leads WHERE company LIKE '試験%'`);
  const ids = (await P.query(`INSERT INTO mc_call_leads (company, phone, info, data, seg) VALUES
    ('試験株式会社アルファ', '0311112222', '{}', '{}', '{"pref":"東京都"}'),
    ('試験ベータ（株）', '', '{}', '{"Website":"https://beta.example.jp/"}', '{}'),
    ('試験ガンマ株式会社', '', '{}', '{}', '{"pref":"福島県"}'),
    ('試験デルタ株式会社', '', '{}', '{}', '{}') RETURNING id`)).rows.map((r) => r.id);
  const id = MEDIA[0].id;
  M._setAdapterForTest(id, { kind: "list", expect: 3, async *list(ctx) {
    if (ctx.resume !== "p2") { yield { name: "【28卒】試験アルファ株式会社", key: "a", pref: "東京都", grad: "28卒" }; yield { name: "試験ベータ株式会社", key: "b", web: "beta.example.jp" }; await ctx.checkpoint("p2"); }
    yield { name: "株式会社試験ガンマ", key: "c", pref: "広島県" }; } });
  await ok("DB：偽の媒体を読み、掲載企業を置く", async () => {
    const r = await M.runMedia(id); assert.equal(r.status, "ok"); assert.equal(r.n, 3);
    assert.equal((await P.query(`SELECT count(*)::int n FROM mc_media_corpus WHERE media=$1`, [id])).rows[0].n, 3);
  });
  await ok("DB：全リードに書く（有・別会社かも・空欄）", async () => {
    const r = await M.refreshLeads(); assert.ok(r.seen >= 4);
    const g = Object.fromEntries((await P.query(`SELECT id, newgrad FROM mc_call_leads WHERE id = ANY($1)`, [ids])).rows.map((x) => [x.id, x.newgrad]));
    assert.equal(g[ids[0]].st, "有"); assert.equal(g[ids[0]].basis, "社名と都道府県が一致"); assert.equal(g[ids[0]].media[0].grad, "28卒");
    assert.equal(g[ids[1]].st, "有"); assert.equal(g[ids[1]].basis, "社名と電話・Web が一致");
    assert.equal(g[ids[2]].st, null); assert.match(g[ids[2]].note, /所在地が違う/);
    assert.equal(g[ids[3]].st, null); assert.equal(g[ids[3]].note, undefined);
    const again = await M.refreshLeads(); assert.equal(again.changed, 0);
  });
  await ok("DB：同名の会社の媒体（amb）と、短い社名を突き合わせた印（sc）を残す。書き直しても変わらなければ書かない", async () => {
    const sid = (await P.query(`INSERT INTO mc_call_leads (company, phone, info, data, seg) VALUES ('株式会社試験', '0311113333', '{}', '{}', '{"pref":"東京都","ckey":"試験"}'), ('株式会社試無', '', '{}', '{}', '{"ckey":"試無"}') RETURNING id`)).rows.map((r) => r.id);
    await P.query(`INSERT INTO mc_media_corpus (media, item, mkey, company, pref, phone) VALUES ($1, 'sh', '試験', '株式会社試験', '東京都', '')`, [id]);
    const of = async () => (await P.query(`SELECT newgrad FROM mc_call_leads WHERE id = ANY($1) ORDER BY id`, [sid])).rows.map((r) => r.newgrad);
    await M.refreshLeads(); let g = await of();
    assert.equal(g[0].st, null); assert.deepEqual(g[0].amb, [id]); assert.equal(g[0].sc, true); assert.match(g[0].note, /2文字以下/);
    assert.equal(g[1].st, null); assert.equal(g[1].note, undefined); assert.equal(g[1].sc, true);
    assert.equal((await M.refreshLeads()).changed, 0);
    //   ページを開いて電話が分かれば、次の書き直しで「有」になる。空の値では前の値を消さない
    await P.query(`UPDATE mc_media_corpus SET media = 'job-mynavi' WHERE item = 'sh'`);
    await M.mynaviFillSave("sh", { pref: "", phone: "03-1111-3333", web: "" });
    const c = (await P.query(`SELECT pref, phone, opened_at FROM mc_media_corpus WHERE item = 'sh'`)).rows[0]; assert.equal(c.pref, "東京都"); assert.equal(c.phone, "03-1111-3333"); assert.ok(c.opened_at);
    await M.refreshLeads(); g = await of(); assert.equal(g[0].st, "有");
    await P.query(`DELETE FROM mc_media_corpus WHERE item = 'sh'`); await P.query(`DELETE FROM mc_call_leads WHERE id = ANY($1)`, [sid]);
  });
  await ok("DB：リードを開いたときの判定も同じ", async () => {
    const v = await M.newgradOf({ company: "試験アルファ", phone: "", pref: "東京都" }); assert.equal(v.st, "有");
  });
  await ok("DB：途中で止まった読み取りは、続きの印から読む", async () => {
    await P.query(`UPDATE mc_media_runs SET status='aborted', resume='p2' WHERE media=$1`, [id]);
    const r = await M.runMedia(id); assert.equal(r.status, "ok"); assert.equal(r.n, 1);
    assert.equal((await P.query(`SELECT count(*)::int n FROM mc_media_runs WHERE media=$1 AND resume IS NOT NULL`, [id])).rows[0].n, 0);
  });
  await ok("DB：見込みの3割に届かなければ「少なすぎる」", async () => {
    M._setAdapterForTest(id, { kind: "list", expect: 100, async *list() { yield { name: "試験イプシロン株式会社" }; } });
    const r = await M.runMedia(id); assert.equal(r.status, "short");
  });
  await ok("DB：前に読んだ会社は開かず、新しい会社は1回 limit 社まで開いて残りは次の回に（少なすぎる判定にしない）", async () => {
    const { knownFirst } = await import("../server/mcmediaknown.js");
    const opened = [];
    M._setAdapterForTest(id, { kind: "list", expect: 3, async *list(ctx) { yield* knownFirst(ctx, ["k1", "k2", "k3"], { limit: 1, open: async (x) => { opened.push(x); return { name: `試験カッパ${x}株式会社` }; } }); } });
    await P.query(`DELETE FROM mc_media_corpus WHERE media=$1`, [id]);
    const r1 = await M.runMedia(id); assert.equal(r1.status, "ok"); assert.equal(r1.n, 1); assert.deepEqual(opened, ["k1"]);
    const r2 = await M.runMedia(id); assert.equal(r2.n, 2); assert.deepEqual(opened, ["k1", "k2"]);
    const r3 = await M.runMedia(id); assert.equal(r3.n, 3); assert.deepEqual(opened, ["k1", "k2", "k3"]);
    const r4 = await M.runMedia(id); assert.equal(r4.n, 3); assert.equal(opened.length, 3);   // 全部わかれば1ページも開かない
  });
  await ok("DB：同じ会社が別の卒年で出し直されても書ける（まとめ書きに同じ key が2度入らない）", async () => {
    M._setAdapterForTest(id, { kind: "list", expect: 1, async *list() { yield { name: "試験ラムダ株式会社", key: "L", grad: "28卒" }; yield { name: "試験ラムダ株式会社", key: "L", grad: "27卒" }; } });
    const r = await M.runMedia(id); assert.equal(r.status, "ok"); assert.equal(r.n, 1);
    assert.equal((await P.query(`SELECT grad FROM mc_media_corpus WHERE media=$1 AND item='L'`, [id])).rows[0].grad, "28卒・27卒");
  });
  await ok("DB：ゆっくりの列の媒体を読んでいる間も、ふつうの列の媒体は読める（同じ列は1つずつ）", async () => {
    const id2 = MEDIA[1].id; let release; const gate = new Promise((r) => { release = r; });
    M._setAdapterForTest(id, { kind: "list", lane: "slow", expect: 1, async *list() { await gate; yield { name: "試験ゆっくり株式会社", key: "S1" }; } });
    M._setAdapterForTest(id2, { kind: "list", expect: 1, async *list() { yield { name: "試験ふつう株式会社", key: "F1" }; } });
    const slow = M.runMedia(id);
    await new Promise((r) => setTimeout(r, 300));
    await assert.rejects(() => M.runMedia(id), /読んでいます/);   // 同じ列はふさがっている
    const r2 = await M.runMedia(id2); assert.equal(r2.status, "ok"); assert.equal(r2.n, 1);
    release(); const r1 = await slow; assert.equal(r1.status, "ok"); assert.equal(r1.n, 1);
  });
  await ok("DB：1社ずつゆっくり開く媒体は、500社たまるのを待たずに書く（途中で再起動されても、開いて分かった社名が消えない）", async () => {
    let release; const gate = new Promise((r) => { release = r; });
    M._setAdapterForTest(id, { kind: "list", lane: "slow", expect: 1, async *list() { yield { name: "試験ひらいた株式会社", key: "O1" }; await gate; yield { name: "試験つぎ株式会社", key: "O2" }; } });
    await P.query(`DELETE FROM mc_media_corpus WHERE media=$1`, [id]);
    const before = process.env.MCMEDIA_FLUSH_MS; process.env.MCMEDIA_FLUSH_MS = "0";
    try {
      const run = M.runMedia(id);
      await new Promise((r) => setTimeout(r, 300));
      //   まだ読み終わっていない（2社目の手前で止まっている）のに、1社目はもう DB にある
      assert.deepEqual((await P.query(`SELECT item FROM mc_media_corpus WHERE media=$1 ORDER BY item`, [id])).rows.map((x) => x.item), ["O1"]);
      assert.equal((await P.query(`SELECT n FROM mc_media_runs WHERE media=$1 AND status='running' ORDER BY id DESC LIMIT 1`, [id])).rows[0].n, 1);
      release(); const r = await run; assert.equal(r.status, "ok"); assert.equal(r.n, 2);
    } finally { if (before == null) delete process.env.MCMEDIA_FLUSH_MS; else process.env.MCMEDIA_FLUSH_MS = before; }
  });
  await ok("DB：1社も読めず 403 などが返ってきたら「断られている」と残す（少なすぎるではなく）", async () => {
    const id2 = MEDIA[1].id;
    M._setAdapterForTest(id2, { kind: "list", expect: 100, async *list(ctx) { const t = await ctx.getText("https://deny.example/list"); if (t) yield { name: "来ないはず株式会社" }; } });
    const fake = async (url) => ({ status: /robots/.test(url) ? 404 : 403, url, headers: new Map(), body: null, arrayBuffer: async () => new ArrayBuffer(0), text: async () => "" });
    const r = await M.runMedia(id2, { fetchImpl: fake }); assert.equal(r.status, "error"); assert.match(r.error, /断っています（HTTP 403 を 1回）/);
  });
  await ok("DB：マイナビの社名読みが動いている間は、従業員数の調べとインテントのマイナビ読みを控え、残りが一覧の0.5％以下になったら戻す（2026-12-15 オーナーの決定3）", async () => {
    const S = await import("../server/mcsize.js"), I = await import("../server/mcintent.js");
    await S.ensureSize(); await I.ensureIntent();
    delete process.env.MCCALL_MYNAVI_NAMES_FIRST; delete process.env.MCCALL_MYNAVI_UNKNOWN_PCT;
    assert.equal((await M.mynaviNamesFirst()).on, false, "社名読みの回が動いていなければ控えない");
    //   前の夜の回（3万社以上を読めた回）の残り。いまの回が数え終わる前はこれを使う
    await P.query(`INSERT INTO mc_media_runs (media, by, status, n, unknown, started_at, finished_at) VALUES ('job-mynavi', 'auto', 'aborted', 32000, 1500, now() - interval '1 day', now() - interval '20 hours')`);
    //   偽のマイナビ：前に読んだ 995社を出す → 残り 10社と数える → 5社を開いて社名が分かる（残り 5社＝一覧 1,005社の0.5％ の 5社）。門で止めて途中の様子を見る
    const gates = [0, 1, 2].map(() => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; });
    M._setAdapterForTest("job-mynavi", { kind: "list", lane: "slow", expect: 1, async *list(ctx) {
      await gates[0].p;
      for (let i = 0; i < 995; i++) yield { name: `試験マイナビ既知${i}株式会社`, key: `K${i}` };
      ctx.unknown = 10; ctx.names = { start: 10, named: 0, gone: 0 };
      await gates[1].p;
      for (let i = 0; i < 5; i++) { yield { name: `試験マイナビ新${i}株式会社`, key: `N${i}` }; ctx.unknown--; ctx.names.named++; }
      await gates[2].p;
    } });
    //   従業員数の調べのマイナビの列が読む会社（マイナビの番号が分かっていて、まだ読んでいない）
    await P.query(`INSERT INTO mc_size (ckey, company, mynavi_id, at) VALUES ('試験マイナビ控え', '試験マイナビ控え株式会社', '999999', now()) ON CONFLICT (ckey) DO UPDATE SET mynavi_id = EXCLUDED.mynavi_id, mynavi_at = NULL`);
    const tick = () => new Promise((r) => setTimeout(r, 200));
    const run = M.runMedia("job-mynavi");
    try {
      await tick();
      let f = await M.mynaviNamesFirst();
      assert.equal(f.on, true, JSON.stringify(f)); assert.equal(f.by, "前の回"); assert.equal(f.unknown, 1500); assert.equal(f.limit, Math.floor(33500 * 0.5 / 100));
      gates[0].open(); await tick();
      f = await M.mynaviNamesFirst();
      assert.equal(f.on, true, JSON.stringify(f)); assert.equal(f.by, "いまの回"); assert.equal(f.unknown, 10); assert.equal(f.total, 1005); assert.equal(f.limit, 5);
      //   控える：従業員数の調べのマイナビの列は会社を選ばない（読まない・「分からない」にもしない）
      await S._testMynavi.lane();
      assert.equal(S._testMynavi.held(), true);
      assert.equal((await P.query(`SELECT mynavi_at FROM mc_size WHERE ckey = '試験マイナビ控え'`)).rows[0].mynavi_at, null);
      //   控える：インテントのマイナビ読みは列から取り出さず、この夜の数も増やさない
      I._testMedia.push({ ckey: "試験マイナビ控え", name: "試験マイナビ控え株式会社", mediaUrl: "" });
      await I._testMedia.step();   // 1回目でこの夜の数を DB から読み込む（前の試験の残りがある DB でも比べられるように、比べるのは2回目の前後）
      const c0 = I._testMedia.state().count;
      await I._testMedia.step();
      assert.deepEqual([I._testMedia.state().held, I._testMedia.state().queue, I._testMedia.state().running], [true, 1, false]);
      assert.equal(I._testMedia.state().count, c0);
      //   充足率の道具（mynaviNames.first）と夜の様子に出る
      assert.equal((await M.mynaviNameStats()).first.on, true);
      const { nightState } = await import("../server/mcnight.js");
      const jobs = Object.fromEntries(nightState().jobs.map((j) => [j.key, j.note]));
      assert.match(jobs.size, /社名読みを先にするため控えています/); assert.match(jobs.intent, /社名読みを先にするため控えています/); assert.match(jobs.media, /控えています/);
      //   環境変数で優先を外せる
      process.env.MCCALL_MYNAVI_NAMES_FIRST = "0";
      assert.equal((await M.mynaviNamesFirst()).on, false);
      delete process.env.MCCALL_MYNAVI_NAMES_FIRST;
      //   5社の社名が分かって残り 5社＝基準以下：元の分け合いに戻る
      gates[1].open(); await tick();
      f = await M.mynaviNamesFirst();
      assert.equal(f.on, false, JSON.stringify(f)); assert.equal(f.unknown, 5); assert.equal(f.limit, 5); assert.match(f.why, /以下になったので/);
      await P.query(`UPDATE mc_size SET mynavi_id = NULL WHERE ckey = '試験マイナビ控え'`);   // 戻ったら読む（外につながないよう、読む会社は外しておく）
      await S._testMynavi.lane();
      assert.equal(S._testMynavi.held(), false);
      await I._testMedia.step();
      process.env.MCCALL_INTENT_SWEEP = "0";   // 読み終わりのあとの見回り（intentPump）が、試験の DB でほかの列を回し始めないように
      assert.equal(I._testMedia.state().held, false); assert.equal(I._testMedia.state().queue, 0, "戻ったら列から読む");
    } finally { gates.forEach((g) => g.open()); }
    const r = await run; assert.equal(r.status, "ok"); assert.equal(r.n, 1000);
    assert.equal((await M.mynaviNamesFirst()).on, false, "回が終われば控えない");
    await P.query(`DELETE FROM mc_size WHERE ckey = '試験マイナビ控え'`);
  });
  await ok("DB：管理画面の一覧が出せる", async () => { const s = await M.mediaStatus(); assert.equal(s.media.length, 106); assert.ok(s.leads.total >= 4); });
  await P.end();
}
console.log(`\n${pass} 件通りました${process.exitCode ? "（NG あり）" : ""}`);
