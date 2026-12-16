// マイナビの会社の印（社名＋問合せ先のメール）で同じ名前の別の会社を見分ける（server/mcmnid.js）の試験。DB は使わない。
//   node dev/mcmnid_test.mjs
import assert from "node:assert/strict";
import { mailsIn, orgDomain, sameOrg, mnJudge, siteFitsMn, mnSite } from "../server/mcmnid.js";
import { extractMediaRecruit, parseMediaUrl } from "../server/mcintent_media.js";
import { pickOfficial } from "../server/mcresearch.js";
import { perf } from "./mcperf.mjs";

// ---- メールを拾う ----
assert.deepEqual(mailsIn("問合せ先 人事部 saiyo＠abc.co.jp / E-mail:info(at)abc.co.jp <a href=\"mailto:Saiyo@ABC.co.jp\">"), ["saiyo@abc.co.jp", "info@abc.co.jp"]);
assert.deepEqual(mailsIn("メールはありません"), []);
assert.equal(mailsIn(Array.from({ length: 20 }, (_, i) => `a${i}@x${i}.co.jp`).join(" ")).length, 5);   // 上限5つ

// ---- 会社を見分けるドメイン ----
assert.equal(orgDomain("x@gmail.com"), "");              // フリーメール
assert.equal(orgDomain("x@abc.ocn.ne.jp"), "");          // プロバイダ
assert.equal(orgDomain("x@heisei-hp.or.jp"), "heisei-hp.or.jp");   // 病院・法人の .or.jp は使う
assert.equal(orgDomain("x@a.plala.or.jp"), "");
assert.equal(orgDomain("saiyo@mynavi.jp"), "");          // 媒体・代行のメール
assert.equal(orgDomain("x@neo-career.co.jp"), "");       // うちのメール
assert.equal(orgDomain("https://www.abc.co.jp/company/"), "abc.co.jp");
assert.equal(orgDomain("abc.co.jp"), "abc.co.jp");
assert.equal(orgDomain("<script>"), "");
assert.ok(sameOrg("saiyo.abc.co.jp", "abc.co.jp"));
assert.ok(!sameOrg("abc.co.jp", "xabc.co.jp"));

// ---- 同じ会社か ----
const mn = { name: "株式会社平成", mails: ["saiyo@heisei.co.jp"] };
assert.equal(mnJudge(mn, { name: "平成", domains: ["https://www.heisei.co.jp/"] }).v, "same");
assert.equal(mnJudge(mn, { name: "(株)平成", domains: ["info@recruit.heisei.co.jp"] }).v, "same");
const o = mnJudge(mn, { name: "株式会社平成", domains: ["info@heisei-kensetsu.jp"] });
assert.equal(o.v, "other"); assert.match(o.why, /別の会社/); assert.deepEqual(o.domains, ["heisei.co.jp"]);
assert.equal(mnJudge(mn, { name: "株式会社平成", domains: ["x@gmail.com"] }).v, "unknown");     // リードにフリーメールしかない → 決めない
assert.equal(mnJudge({ name: "株式会社平成", mails: ["x@mynavi.jp"] }, { name: "平成", domains: ["a@heisei-kensetsu.jp"] }).v, "unknown");   // マイナビ側が媒体のメール
assert.equal(mnJudge({ name: "株式会社昭和", mails: [] }, { name: "株式会社平成", domains: [] }).v, "unknown");   // 社名が違うだけでは言い切らない（見出しが社名でないこともある）
assert.equal(mnJudge({ name: "株式会社平成ホールディングス", mails: ["a@heisei.co.jp"] }, { name: "株式会社平成", domains: ["heisei.co.jp"] }).v, "same");   // 片方に含まれる
assert.equal(mnJudge({ name: "株式会社昭和", mails: ["a@heisei.co.jp"] }, { name: "株式会社平成", domains: ["heisei.co.jp"] }).v, "unknown");   // ドメインは同じでも社名が違う＝グループの別の会社かも
assert.equal(mnJudge({ name: "", mails: [] }, { name: "株式会社平成", domains: [] }).v, "unknown");

// ---- 公式サイトの候補 ----
assert.ok(siteFitsMn("https://www.heisei.co.jp/", ["heisei.co.jp"]));
assert.ok(!siteFitsMn("https://heisei-kensetsu.jp/", ["heisei.co.jp"]));
assert.ok(siteFitsMn("https://heisei-kensetsu.jp/", []));   // マイナビのメールが分からなければ判定しない
assert.equal(mnSite(["heisei.co.jp"]), "https://heisei.co.jp/");
assert.equal(mnSite([]), "");
const res = [{ url: "https://heisei-kensetsu.jp/about", title: "株式会社平成 会社概要" }, { url: "https://www.heisei.co.jp/company", title: "会社概要｜株式会社平成" }];
assert.equal(pickOfficial(res, "株式会社平成").url, "https://heisei-kensetsu.jp/about");                 // 今までどおり
assert.equal(pickOfficial(res, "株式会社平成", ["heisei.co.jp"]).url, "https://www.heisei.co.jp/company"); // マイナビのドメインのほう
assert.equal(pickOfficial(res.slice(0, 1), "株式会社平成", ["heisei.co.jp"]), null);                    // 別のドメインしか無ければ選ばない

// ---- マイナビの採用データの面から問合せ先のメールを読む ----
const ref = parseMediaUrl("https://job.mynavi.jp/27/pc/search/corp90439/outline.html");
const html = `<html><body><h1>株式会社平成</h1><table><tr><th>募集人数</th><td>5名</td></tr>
  <tr><th>問合せ先</th><td>〒100-0001 東京都千代田区 人事部 採用担当<br>TEL 03-0000-0000<br>E-mail <a href="mailto:saiyo@heisei.co.jp">saiyo@heisei.co.jp</a></td></tr></table></body></html>`;
const e = extractMediaRecruit(html, ref, "https://job.mynavi.jp/27/pc/search/corp90439/recruiting_course27043137/recruiting_course.html");
assert.deepEqual(e.contactMails, ["saiyo@heisei.co.jp"]);
assert.deepEqual(extractMediaRecruit("<p>メールなし</p>", ref, "").contactMails, []);

// ---- 重さ（マイナビの1ページ＝最大 800KB を読む・3万社ぶんの判定） ----
const big = `<p>${"会社の説明 ".repeat(80000)}</p><dl><dt>問合せ先</dt><dd>saiyo@heisei.co.jp</dd></dl>`;
const bigHtml = big.slice(0, 800000);
assert.ok(bigHtml.length > 400000);
await perf("800KB の採用データの面から問合せ先のメールを拾う", () => { const r = extractMediaRecruit(bigHtml, ref, "").contactMails; assert.deepEqual(r, ["saiyo@heisei.co.jp"]); return r; }, { ms: 500, block: 50 });
await perf("問合せ先の欄（600字）からメールを拾う", () => { const r = mailsIn(`問合せ先 ${"東京都千代田区 ".repeat(60)} saiyo@heisei.co.jp`); assert.equal(r.length, 1); return r; }, { ms: 50, block: 50 });
//   判定は1社ずつ（マイナビのページを読んだあと）。同じ社名のリードが50件ある会社を、1晩の上限ぶん（200社）まとめて判定しても止まらないか
const doms50 = Array.from({ length: 50 }, (_, i) => `info@c${i}.co.jp`);
await perf("同じ社名のリード50件の会社を200社判定する", () => { let n = 0; for (let i = 0; i < 200; i++) if (mnJudge(mn, { name: "平成", domains: [...doms50, "https://www.heisei.co.jp/"] }).v === "same") n++; assert.equal(n, 200); return n; }, { ms: 300, block: 50 });
console.log("mcmnid_test: OK");
