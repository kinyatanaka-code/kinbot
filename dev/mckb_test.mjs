// MOCHICA ナレッジ（server/mckb.js）の確かめ。ネットワークは使わない：手元に小さな vault を作り、tar.gz にして取り込み→索引→探す・読む・つながり
//   node dev/mckb_test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { untarMd, buildIndex, kbCall, KB_TOOLS, kbWhere, kbCleanToken, kbTokenInfo, kbMissingTokenMessage } from "../server/mckb.js";

const root = mkdtempSync(join(tmpdir(), "mckb-"));
const top = join(root, "owner-repo-abc1234");
const put = (p, t) => { const f = join(top, p); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, t); };
const longName = "あ".repeat(60);   // UTF-8 で 100 バイトを超える名前（pax の長い名前の読み取りを確かめる）
put("README.md", "# README\n入口：[[LINE配信]]／[[介護]]\n");
put("70_プロダクト知識/機能/LINE配信.md", "---\nname: LINE配信\nkind: 事実\nas_of: 2026-12\n業種: [介護, 小売]\naliases:\n  - ライン配信\n---\n# LINE配信\n内定者へ一斉にメッセージを送る。[[介護]]の事例あり。[[存在しない]]\n");
put("30_業種/介護.md", "---\nkind: 推計\n---\n# 介護\n人手不足が強い。[[LINE配信|配信]]で母集団を守る\n");
put(`70_プロダクト知識/事例/${longName}.md`, "# 長い名前の事例\n内定辞退を防いだ。\n");
put("99_templates/セル.md", "# テンプレ\n内定辞退\n");
put("data/raw/x.md", "# 生データ\n内定辞退\n");

execFileSync("tar", ["-czf", "v.tgz", "-C", root, "owner-repo-abc1234"], { cwd: root });
const { files, top: topName } = untarMd(gunzipSync(readFileSync(join(root, "v.tgz"))));
assert.equal(topName, "owner-repo-abc1234");
assert.equal(files.size, 4, `テンプレ・data は入れない：${[...files.keys()].join(",")}`);
assert.ok(files.has(`70_プロダクト知識/事例/${longName}.md`), "長い日本語の名前を読めた");

process.env.SHOBO_KB_DIR = join(root, "owner-repo-abc1234");   // kbCall は手元フォルダ経由で動かす（取り込み部分は上で確かめ済み）
const s1 = await kbCall("kb_search", { query: "内定者 メッセージ" });
assert.equal(s1.results[0].path, "70_プロダクト知識/機能/LINE配信.md");
assert.equal(s1.results[0].kind, "事実");
assert.equal(s1.match, "all");
assert.ok(s1.results[0].snippet.includes("内定者"));
assert.equal((await kbCall("kb_search", { query: "ライン配信" })).results[0].title, "LINE配信", "別名で当たる");
assert.equal((await kbCall("kb_search", { query: "人手不足", kind: "推計" })).results[0].path, "30_業種/介護.md");
assert.equal((await kbCall("kb_search", { query: "LINE", industry: "小売" })).total, 1, "業種で絞る");
assert.equal((await kbCall("kb_search", { query: "内定辞退" })).total, 1, "テンプレ・data は出ない");
assert.equal((await kbCall("kb_search", { query: "内定者 存在しない語" })).match, "any", "全部は当たらないとき一部で探す");
assert.equal((await kbCall("kb_search", { query: "zzzzqqq" })).total, 0);
const ov = await kbCall("kb_search", {});
assert.equal(ov.index.notes, 4); assert.equal(ov.entry_points[0].path, "README.md");

const g = await kbCall("kb_get", { path: "LINE配信" });
assert.equal(g.path, "70_プロダクト知識/機能/LINE配信.md");
assert.deepEqual(g.links.map((x) => x.path), ["30_業種/介護.md"], "リンク先（存在しないものは出さない）");
assert.deepEqual(g.backlinks.map((x) => x.path).sort(), ["30_業種/介護.md", "README.md"]);
assert.ok(!g.body.includes("kind:"), "frontmatter は本文に混ぜない");
await assert.rejects(kbCall("kb_get", { path: "ないノート" }), /見つかりません/);

const nb = await kbCall("kb_neighbors", { path: "30_業種/介護.md", depth: 2 });
assert.deepEqual(nb.layers[0].notes.map((x) => x.path).sort(), ["70_プロダクト知識/機能/LINE配信.md", "README.md"]);
assert.equal(nb.layers.length, 2);
assert.deepEqual(KB_TOOLS.map((t) => t.name), ["kb_search", "kb_get", "kb_neighbors"]);
assert.ok(buildIndex(new Map([["a.md", "[[b]]"], ["b.md", "x"]])).byPath.get("b.md").back.includes("a.md"));

assert.ok(ov.served_by, "全体像には、どのサーバーが答えたかが付く");

// ---- 取り込めないときの原因表示（2026-12-14）。ネットワークは使わない：環境変数の入れ物と fetch を差し替えて確かめる ----
assert.equal(kbCleanToken('  "github_pat_abc"\n'), "github_pat_abc", "前後の空白・引用符を外す");
assert.equal(kbCleanToken("Bearer ghp_xyz"), "ghp_xyz", "「Bearer 」付きで貼られても読める");
assert.equal(kbCleanToken(undefined), "");
assert.match(kbTokenInfo({}).state, /未設定/);
assert.match(kbTokenInfo({ SHOBO_KB_TOKEN: "" }).state, /値が空/);
assert.match(kbTokenInfo({ SHOBO_KB_TOKEN: " \n" }).state, /空白/);
assert.match(kbTokenInfo({ SHOBO_KB_TOKEN: "github_pat_abc123" }).state, /^入っている/);
assert.doesNotMatch(kbTokenInfo({ SHOBO_KB_TOKEN: "github_pat_abc123" }).state, /形式ではない/);
assert.match(kbTokenInfo({ SHOBO_KB_TOKEN: "hello" }).state, /形式ではない/);
const mis = kbTokenInfo({ "SHOBO_KB_TOKEN ": "x", shobo_kb_token: "y", SHOBO_KB_REPO: "a/b", PATH: "/bin" });
assert.deepEqual(mis.near.sort(), ["SHOBO_KB_TOKEN ", "shobo_kb_token"], "綴り違い（末尾の空白・小文字）の変数を見つける。無関係な変数は出さない");
assert.deepEqual(mis.set, ["SHOBO_KB_REPO"]);
assert.match(kbWhere({}), /Railway の情報なし/);
const msg = kbMissingTokenMessage({ RAILWAY_PROJECT_NAME: "p1", RAILWAY_SERVICE_NAME: "kinbot", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_GIT_COMMIT_SHA: "abcdef1234", "SHOBO_KB_TOKEN ": "SECRETVALUE" });
assert.match(msg, /が Railway に入っていません/, "これまでの言い回しは残す");
assert.match(msg, /Railway p1 \/ kinbot \/ production・版 abcdef1/);
assert.match(msg, /"SHOBO_KB_TOKEN "/, "末尾に空白がある名前は、見える形で出す");
assert.ok(!msg.includes("SECRETVALUE"), "トークンの値は出さない");

{
  const saved = { dir: process.env.SHOBO_KB_DIR, tok: process.env.SHOBO_KB_TOKEN, fetch: globalThis.fetch };
  delete process.env.SHOBO_KB_DIR;
  const fresh = await import(new URL("../server/mckb.js?fresh=1", import.meta.url));   // 取り込み済みの索引を持たない、まっさらな読み込み
  const ask = () => fresh.kbCall("kb_search", {});
  const res = (status, body, headers) => async () => new Response(body, { status, headers });
  try {
    delete process.env.SHOBO_KB_TOKEN;
    await assert.rejects(ask(), /Railway に入っていません.*診断.*未設定/s);
    process.env.SHOBO_KB_TOKEN = "github_pat_test";
    globalThis.fetch = res(401, JSON.stringify({ message: "Bad credentials" }));
    await assert.rejects(ask(), /受け付けません.*401.*Bad credentials/s);
    globalThis.fetch = res(403, JSON.stringify({ message: "rate limit" }), { "x-ratelimit-remaining": "0" });
    await assert.rejects(ask(), /上限/);
    globalThis.fetch = res(403, JSON.stringify({ message: "Resource not accessible by personal access token" }));
    await assert.rejects(ask(), /権限を認めません.*Resource not accessible/s);
    globalThis.fetch = res(404, "{}");
    await assert.rejects(ask(), /見えません.*404/s);
    globalThis.fetch = res(502, "bad gateway");
    await assert.rejects(ask(), /取り込みに失敗.*502/s);
    globalThis.fetch = async () => { const e = new Error("fetch failed"); e.cause = { code: "ENOTFOUND" }; throw e; };
    await assert.rejects(ask(), /つながりませんでした.*ENOTFOUND/s);
    globalThis.fetch = async () => { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; };
    await assert.rejects(ask(), /45秒/);
    globalThis.fetch = res(200, "これは gzip ではない");
    await assert.rejects(ask(), /読めませんでした/);
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.dir === undefined) delete process.env.SHOBO_KB_DIR; else process.env.SHOBO_KB_DIR = saved.dir;
    if (saved.tok === undefined) delete process.env.SHOBO_KB_TOKEN; else process.env.SHOBO_KB_TOKEN = saved.tok;
  }
}

rmSync(root, { recursive: true, force: true });
console.log("mckb: すべて動きました");
