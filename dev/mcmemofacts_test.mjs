// 架電メモから会社の情報を読む（server/mcmemofacts.js）の試験。node dev/mcmemofacts_test.mjs
import assert from "node:assert/strict";
import { readMemoHearing, applyMemoHearing, handKeys } from "../server/mcmemofacts.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

// server/mccall.js の PAINS・NEED_CHOICES と同じもの（mccall.js は DB などを読み込むので、ここでは写しを使う）
const PAINS = [
  ["母集団形成", "母集団|応募が(少|来)|応募者?が(少|集ま)|集まらな|人が来な|知名度|認知"],
  ["選考の歩留まり", "歩留|選考.{0,6}(離脱|落ち|来な)|面接に来な|説明会.{0,6}(来な|少な)"],
  ["内定辞退", "内定.{0,4}辞退|辞退"],
  ["工数・人手不足", "工数|手が回ら|マンパワー|人手|負担|時間が(ない|無い|足り)|兼任|ひとりで|1人で"],
  ["採用単価が高い", "単価|費用が|コストが|高い|高額"],
  ["応募者の質・ミスマッチ", "ミスマッチ|質が|定着|早期離職|すぐ辞め|合わない"],
  ["採用担当の不在・交代", "担当者?(が)?(不在|いない|居ない|交代|変わ)|採用担当.{0,4}(退職|異動)|採用担当の(不在|交代)"],
];
const CHOICES = { pains: [...PAINS.map(([l]) => l), "その他", "特に困っていない"], who: ["新卒", "高卒", "中途", "パート・アルバイト"] };
const AT = new Date("2026-12-22T10:00:00+09:00");
const R = (memo, at = AT) => readMemoHearing(memo, { at, pains: PAINS, choices: CHOICES }).vals;
let n = 0; const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("検討時期：ふつうの文・ラベル・来月・未定", () => {
  assert.equal(R("6月から検討するとのこと").when, "6月");
  assert.equal(R("検討時期：4月").when, "4月");
  assert.equal(R("検討時期は ２月頃").when, "2月");
  assert.equal(R("来月から検討したい").when, "1月");   // 12月に書いたメモの「来月」は1月
  assert.equal(R("検討時期は未定").when, "未定");
  assert.equal(R("年明け2月中旬に再検討").when, "2月");
});
t("検討時期：選考・入社・去年の話は読まない", () => {
  assert.equal(R("3月から選考開始").when, undefined);
  assert.equal(R("4月入社の採用").when, undefined);
  assert.equal(R("去年は5月に検討していた").when, undefined);
});
t("28卒の選考開始", () => {
  assert.equal(R("28卒の選考は3月から").start28, "3月");
  assert.equal(R("27卒の選考は6月から").start28, undefined);
});
t("採用目標人数：言い方の違いと除外", () => {
  assert.equal(R("27卒は5名採用予定").target, 5);
  assert.equal(R("採用目標：10名").target, 10);
  assert.equal(R("10人くらい採りたい").target, 10);
  assert.equal(R("中途は2名採用予定").target, undefined);
  assert.equal(R("昨年は8名採用").target, undefined);
  assert.equal(R("応募目標100名").target, undefined);
  assert.equal(R("内定承諾3名、接触人数30名").target, undefined);
});
t("内定承諾・接触人数", () => {
  const v = R("内定承諾3名、接触人数30名");
  assert.equal(v.hired, 3); assert.equal(v.contact, 30);
  assert.equal(R("内定辞退が2名").hired, undefined);
});
t("採用ニーズ：困りごとは文脈があるときだけ", () => {
  assert.deepEqual(R("母集団形成に困っている").need_pains, ["母集団形成"]);
  assert.deepEqual(R("内定辞退が課題。工数も足りない").need_pains, ["内定辞退", "工数・人手不足"]);
  assert.equal(R("担当者不在のため再架電").need_pains, undefined);   // 架電の様子は困りごとにしない
  assert.equal(R("担当者が不在で困った").need_pains, undefined);     // 「採用担当」でなければ担当の不在・交代にしない
  assert.equal(R("価格が高いと言われた。予算不足").need_pains, undefined);
  assert.deepEqual(R("特に困っていない").need_pains, ["特に困っていない"]);
  assert.deepEqual(R("新卒採用を強化したい").need_who, ["新卒"]);
  assert.equal(R("新卒は採用していない").need_who, undefined);
});
t("LINE・採用管理ツール", () => {
  assert.equal(R("LINEは使っていない").line, "利用していない");
  assert.equal(R("公式LINEで学生に配信している").line, "利用している");
  assert.equal(R("LINEを導入したい").line, undefined);
  assert.equal(R("ATSは使っていない").ats, "利用していない");
  assert.equal(R("HRMOSを使っている").ats, "利用している：HRMOS");
  assert.equal(R("HRMOSと比較検討中").ats, undefined);
  assert.equal(R("ジョブカン勤怠を使っている").ats, undefined);
});
t("本番の一括更新で見つけた読み違い・読み漏れ（2026-12-22）", () => {
  // 「公式LINE」という言葉だけでは「使っている」にしない
  assert.equal(R("今回は大丈夫 公式ライン効果見込めない 2月のインターンで公式ライン効果あるのか見定める").line, undefined);
  assert.equal(R("29卒始まる5月頃にまた 公式LINEなどで内定辞退改善").line, undefined);
  // 使っていると書いてあれば読む
  assert.equal(R("現在公式ではない無料のLINE使っている 内定者フォローに使っている").line, "利用している");
  assert.equal(R("公式LINEを運用している").line, "利用している");
  assert.equal(R("LINEで配信している").line, "利用している");
  assert.equal(R("LINEは学生には使っていない").line, undefined);
  // 時期と月のあいだに言葉が入る書き方
  assert.equal(R("検討時期夏ごろ6月 課題母集団").when, "6月");
  assert.equal(R("検討時期は来年の4月").when, "4月");
  assert.equal(R("検討時期未定、3月に再架電").when, "未定");
  // 読めていたもの（そのまま）
  assert.equal(R("27卒も内定者1人で終息した").hired, 1);
  assert.deepEqual(R("北野不在戻り不明 母集団に関して困っていたっぽい").need_pains, ["母集団形成"]);
});
t("HTML の改行（SF の本文）も読む", () => {
  assert.equal(R("話した内容<br>6月から検討<br>以上").when, "6月");
});

const read = (memo) => readMemoHearing(memo, { at: AT, pains: PAINS, choices: CHOICES });
t("重ねる：メモの値で上書き（新しく聞いた値が正）", () => {
  const old = { when: "4月", target: 3, at: "2026-12-01T00:00:00Z", by: "a@x" };
  const r = applyMemoHearing(old, read("6月から検討。27卒は5名採用予定"), { at: AT, by: "b@x", choices: CHOICES });
  assert.equal(r.hearing.when, "6月"); assert.equal(r.hearing.target, 5);
  assert.equal(r.hearing.by, "b@x"); assert.equal(r.hearing.at, AT.toISOString());
  assert.deepEqual(r.changes.map((c) => [c.k, c.from, c.to]), [["when", "4月", "6月"], ["target", "3", "5"]]);
  assert.equal(old.when, "4月");   // 元の入れ物は書き換えない
});
t("重ねる：この通話で手で直した欄はメモより先", () => {
  const old = { when: "4月" };
  const keep = handKeys(old, { when: "7月", target: "" });
  assert.deepEqual([...keep], ["when"]);
  const r = applyMemoHearing({ ...old, when: "7月" }, read("6月から検討"), { at: AT, keep, choices: CHOICES });
  assert.equal(r.changes.length, 0); assert.equal(r.hearing.when, "7月");
});
t("重ねる：同じ値なら変えない・at も動かさない", () => {
  const old = { when: "6月", at: "2026-12-01T00:00:00Z" };
  const r = applyMemoHearing(old, read("6月から検討"), { at: AT, choices: CHOICES });
  assert.equal(r.changes.length, 0); assert.equal(r.hearing, old);
});
t("重ねる：採用ニーズは読めた側だけ置きかえ、もう片方とその他の文は残す", () => {
  const old = { need: "困りごと：内定辞退／ほしい人：中途" };
  const r = applyMemoHearing(old, read("母集団形成に困っている"), { at: AT, choices: CHOICES });
  assert.equal(r.hearing.need, "困りごと：母集団形成／ほしい人：中途");
  const free = { need: "説明会の集客に悩んでいる（自由に書いた文）" };
  assert.equal(applyMemoHearing(free, read("新卒採用を強化したい"), { at: AT, choices: CHOICES }).changes.length, 0);   // 自由な文は、困りごとが読めないなら消さない
});
t("過去のメモ（ifNewer）：手で入れたあとの古いメモでは上書きしない・空欄は埋める", () => {
  const old = { when: "4月", at: "2026-12-20T00:00:00Z" };
  const r = applyMemoHearing(old, read("6月から検討。5名採用予定"), { at: new Date("2026-12-10T00:00:00Z"), ifNewer: true, choices: CHOICES });
  assert.equal(r.hearing.when, "4月"); assert.equal(r.hearing.target, 5);
  assert.equal(r.hearing.at, "2026-12-20T00:00:00Z");   // 古いメモで「聞いた日」を戻さない
  const r2 = applyMemoHearing(old, read("6月から検討"), { at: new Date("2026-12-21T00:00:00Z"), ifNewer: true, choices: CHOICES });
  assert.equal(r2.hearing.when, "6月");
});

// 重さ：一括更新は履歴5万件のメモを読む。1件ずつは軽いが、合計の時間と1回の止まりを見る
const memos = rowsOf(SCALE.history, (i) => ["担当者不在のため再架電", "6月から検討。27卒は5名採用予定", "受付ブロック", "母集団形成に困っている。LINEは使っていない", "内定承諾3名、接触人数30名"][i % 5] + `（${i}）`);
await perf("メモ1件を読む（記録のとき）", () => readMemoHearing(memos[1], { at: AT, pains: PAINS, choices: CHOICES }), { ms: 50 });
await perf(`500社分のメモを読む（一括更新の1回ぶん・約${Math.round(memos.length / 100)}件）`, () => { for (const m of memos.slice(0, Math.round(memos.length / 100))) applyMemoHearing({}, readMemoHearing(m, { at: AT, pains: PAINS, choices: CHOICES }), { at: AT, ifNewer: true, choices: CHOICES }); }, { ms: 50, block: 50 });
console.log(`\n${n} 件の試験に通りました`);
