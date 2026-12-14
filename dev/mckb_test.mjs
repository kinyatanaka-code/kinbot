// MOCHICA ナレッジ（server/mckb.js）の確かめ。ネットワークは使わない：手元に小さな vault を作り、tar.gz にして取り込み→索引→探す・読む・つながり
//   node dev/mckb_test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { untarMd, buildIndex, kbCall, KB_TOOLS } from "../server/mckb.js";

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

rmSync(root, { recursive: true, force: true });
console.log("mckb: すべて動きました");
