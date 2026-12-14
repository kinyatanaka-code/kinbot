// アポの当日の案内メール（server/mcapomail.js と server/mccall.js の apoUrlSend）の試験（2026-12-01 福井さん
//   「アポ獲得者の Gmail から自動送信」「本文に MOCHICA を入れない」「事業開発本部 MOCHICA 事業部」「署名は渡した型で名前・メール・電話を本人のものに」「FS を CC」）
//
// 何を確かめるか（DB・Google なし）：
//   1. 本文（署名より上）に MOCHICA が無い：取った人が送る／FS が送る／メールの日程調整から／FS が自分で取った、の全部
//   2. 書き出しと「当日は〜が担当」の出し分け
//   3. 署名：渡された型のまま、名前（漢字・ローマ字）・メール・携帯だけ本人のもの。部署は「事業開発本部　MOCHICA事業部」。携帯が無ければ2行目なし
//   4. フリガナ → ローマ字（パスポートの書き方。Koji・Yuki・Ota・Kenichi）。読めない字が混ざれば作らない
//   5. 自動で送る道（apoUrlSend）：取った人の Gmail から・FS を CC・送れない理由（Google 連携なし／会議室 URL なし／宛先なし／許可なし）なら送らない
//   6. afterApo の分かれ道：設定に関係なくいつも取った人の Gmail から送る・やり直し（fix）では送らない・送れなければ取った人の Gmail に下書き
//      （FS の Gmail には作らない。2026-12-03 福井さん）・テストは自分あてだけ
//   7. 重さ：1通ぶんの文づくりは 50ms 未満
//
// 使い方：node dev/mcapomail_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";
import { apoMailText, apoMailSig, apoWhenText, kanaToRomaji, romajiName, kanjiName, bodyAboveSig, MC_DEPT_TEL, apoMailMissing, apoMailGaps, rosterSei, romajiText, zoomMeetingId, mcInternSig } from "../server/mcapomail.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
let ok = 0;
async function t(name, fn) { await fn(); ok++; console.log("ok", name); }

const ADACHI = { nanori: "株式会社ネオキャリアの足立", sei: "足立", company: "株式会社ネオキャリア", name: "足立 瞬弥", romaji: "Shunya　Adachi", email: "adachi@example.com", mobile: "080-1111-2222" };
const SAITO = { nanori: "株式会社ネオキャリアの齊藤", sei: "齊藤", company: "株式会社ネオキャリア", name: "齊藤 玲耶", romaji: "", email: "saito@example.com", mobile: "" };
const base = { company: "株式会社エーシーエ設計", person: "黒柳", when: "12月9日(水) 9:00〜9:45", room: "https://zoom.us/j/123", fsMobile: "090-3333-4444" };
const V = {
  setter: apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤" }),
  setterMail: apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤", byMail: true }),
  fsSelf: apoMailText({ ...base, sender: SAITO, who: "setter", sameAsFs: true }),
  fsDraft: apoMailText({ ...base, sender: SAITO, who: "fs", setterSei: "足立" }),
};
// 福井さんが渡したテンプレート（2026-12-01「このテンプレートを崩さずに適応して」）に、見本の値を入れたもの。1字・1行も違わないこと
const GAP4 = [""];
const EXPECT = [
  "株式会社エーシーエ設計", "黒柳様", "",
  "いつも大変お世話になっております。", "株式会社ネオキャリアの足立でございます。", "",
  "先ほどはお電話にご対応いただき、", "誠にありがとうございました。", "",
  "当日は、弊社の齊藤が担当させていただきます。", "",
  "それでは、お打ち合わせの日程につきまして、", "下記のとおりご案内いたします。", "",
  "【日時】12月9日(水) 9:00〜9:45", "【形式】Web会議（Zoom）", "https://zoom.us/j/123", "090-3333-4444", "",
  "当日は、黒柳様の現在の新卒採用の状況をお伺いさせていただき、", "市況のトレンドも含めてご案内いたします。", "",
  "少しでも有意義なお時間となるよう準備してまいりますので、", "お話出来ることを楽しみにしております。", "当日はどうぞよろしくお願いいたします。", "",
  "■ Information ━━━━━━━━━━━━━━━━━━━━━━━━━■",
  "□LINEでコミュニケーションがとれる新しい採用管理ツール",
  "MOCHICA　https://official.mochica.jp/", ...GAP4,
  "□最新の新卒採用情報を　新卒採用担当者のための総合情報サイト　",
  "新卒WATCH　https://shinsotsu-watch.com", ...GAP4,
  "□私たちのサービス",
  "サービスの詳細　https://www.neo-career.co.jp/service_category/newgrad/", ...GAP4,
  "■Neo Career ━━━━━━━━━━━━━━━━━━━━━━━━━━■",
  "株式会社ネオキャリア",
  "事業開発本部　MOCHICA事業部",
  "足立　瞬弥/Shunya　Adachi", ...GAP4,
  "E-mail：adachi@example.com",
  "URL：http://www.neo-career.co.jp",
  "Phone：03-6756-0421",
  "               080-1111-2222",
  "■ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■",
].join("\n");

await t("1 渡されたテンプレートと1字も違わない（件名・本文・署名）", () => {
  assert.equal(V.setter.subject, "【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）");
  if (V.setter.bodyText !== EXPECT) {
    const a = V.setter.bodyText.split("\n"), b = EXPECT.split("\n"); const i = a.findIndex((x, k) => x !== b[k]);
    assert.fail(`${i + 1} 行目が違う：\n作った：${JSON.stringify(a[i])}\n渡された：${JSON.stringify(b[i])}`);
  }
  assert.equal(apoWhenText(new Date("2026-12-09T00:00:00Z"), new Date("2026-12-09T00:45:00Z")), "12月9日(水) 9:00〜9:45", "時は 0 を付けない");
  assert.equal(apoWhenText(new Date("2026-12-09T04:30:00Z"), new Date("2026-12-09T05:30:00Z")), "12月9日(水) 13:30〜14:30");
});

await t("2 ほかの3通りも型が崩れない・本文に MOCHICA が無い", () => {
  for (const [k, v] of Object.entries(V)) {
    assert.equal(/MOCHICA/i.test(bodyAboveSig(v.bodyText)), false, `${k} の本文に MOCHICA がある`);
    assert.equal(/MOCHICA/i.test(v.subject), false, `${k} の件名に MOCHICA がある`);
    const above = bodyAboveSig(v.bodyText);
    assert.equal(/\n\n\n/.test(above), false, `${k}：本文の段落の間が空行1つより多い`);
    assert.ok(above.endsWith("当日はどうぞよろしくお願いいたします。\n\n"), `${k}：署名の前は空行1つ`);
  }
  const b = (k) => V[k].bodyText;
  assert.ok(b("setterMail").includes("お忙しいところ弊社からのメールをご確認いただき、\n誠にありがとうございました。"));
  assert.equal(/当日は、弊社の|代わりまして/.test(b("fsSelf")), false, "FS が自分で取ったら担当の紹介は無い");
  assert.ok(b("fsSelf").includes("誠にありがとうございました。\n\nそれでは、"), "紹介の段落ごと消して、空行1つのまま");
  assert.ok(b("fsDraft").includes("先ほどは弊社足立からのお電話にご対応いただき、\n誠にありがとうございました。") && b("fsDraft").includes("当日は、足立に代わりまして私が担当させていただきます。"));
  const noMb = apoMailText({ ...base, fsMobile: "", sender: ADACHI, who: "setter", fsSei: "齊藤" }).bodyText;
  assert.ok(noMb.includes("https://zoom.us/j/123\n\n当日は、黒柳様"), "FS の携帯が無ければ行ごと出さない");
  const noName = apoMailText({ ...base, person: "", sender: ADACHI, who: "setter", fsSei: "齊藤" });
  assert.ok(noName.bodyText.includes("\nご担当者様\n"), "担当者名が無ければ「ご担当者様」");
});

await t("3 署名：本人の名前とメールと携帯だけ置き換わる", () => {
  const sig = apoMailSig({ name: "山田 光治", sei: "山田", romaji: "Koji　Yamada", email: "yamada@example.com", mobile: "080-4660-2095" });
  assert.ok(sig.includes("\n山田　光治/Koji　Yamada\n\nE-mail：yamada@example.com\n") && sig.endsWith("Phone：03-6756-0421\n               080-4660-2095\n■ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■"));
  const noMb = apoMailSig({ name: "齊藤 玲耶", email: "saito@example.com" });
  assert.ok(noMb.includes(`Phone：${MC_DEPT_TEL}\n■ ━`), "携帯が無ければ2行目なし");
  assert.ok(noMb.includes("\n齊藤　玲耶\n"), "ローマ字が無ければ漢字の名前だけ（/ を付けない）");
  assert.equal(/事業開発本部\s*事業開発部/.test(noMb), false);
  assert.ok(apoMailSig({ name: "a", email: "a@x", mobile: "０８０－１１１１－２２２２" }).includes("               080-1111-2222"), "全角の番号も直す");
  assert.equal(apoMailSig({ name: "a", email: "a@x", mobile: "03-6756-0421" }).match(/03-6756-0421/g).length, 1, "部署の電話と同じなら2回書かない");
  assert.equal(kanjiName("福井聖", "福井"), "福井　聖"); assert.equal(kanjiName("山田　光治"), "山田　光治"); assert.equal(kanjiName("田中"), "田中");
});

await t("4 フリガナ → ローマ字", () => {
  const cases = { "ヤマダ コウジ": "Koji　Yamada", "アダチ シュンヤ": "Shunya　Adachi", "フクイ ショウ": "Sho　Fukui", "オオタ ユウキ": "Yuki　Ota",
    "さいとう れいや": "Reiya　Saito", "ハットリ ケンイチ": "Kenichi　Hattori", "ｷﾀｶﾞﾜ ｼﾝｼﾞ": "Shinji　Kitagawa", "マッチャ タロウ": "Taro　Matcha" };
  for (const [k, v] of Object.entries(cases)) assert.equal(romajiName(k), v, k);
  assert.equal(romajiName("フクイショウ"), "", "姓と名が分けられなければ作らない");
  assert.equal(romajiName("山田 コウジ"), "", "漢字が混ざれば作らない");
  assert.equal(kanaToRomaji("チョウ"), "Cho"); assert.equal(kanaToRomaji("イッチ"), "Itchi");
});

// mccall.js から関数の文を切り出して、Google の呼び出しを偽物にして動かす
function grab(name) {
  const i = SRC.indexOf(`async function ${name}(`); assert.ok(i > 0, `${name} が無い`);
  let d = 0, j = SRC.indexOf(") {", i) + 2;   // 引数の { } の後ろの、関数の本体の { から数える
  for (; j < SRC.length; j++) { if (SRC[j] === "{") d++; else if (SRC[j] === "}" && --d === 0) break; }
  return SRC.slice(i, j + 1);
}
function load(name, env) { const keys = Object.keys(env); return new Function(...keys, `return (${grab(name)});`)(...keys.map((k) => env[k])); }
const FS = { email: "saito@x", name: "齊藤" };
const g = { company: "株式会社エーシーエ設計", lead_id: 1 };
const opts = { person: "黒柳", email: "kuroyanagi@aca.example", start: new Date("2026-12-09T00:00:00Z"), end: new Date("2026-12-09T00:45:00Z"), setter: "adachi@x" };
function sendEnv(over = {}) {
  const sent = [];
  const env = {
    googleConnected: async (u) => u !== "nogoogle@x",
    roomOf: async (u) => (u === "saito@x" ? "https://zoom.us/j/123" : ""),
    apoMailTo: async (gg, email) => ({ to: email || "", why: "" }),
    apoMailParts: async (gg, fs, o) => ({ subject: "件名", bodyText: `本文 ${o.from} ${o.who} ${o.room}` }),
    gmailSend: async (u, m) => { sent.push({ u, ...m }); return { id: "m1" }; },
    console: { log() {} },
    ...over,
  };
  return { send: load("apoUrlSend", env), sent };
}
await t("5 自動で送る道：取った人の Gmail から・FS を CC・送れない理由があれば送らない", async () => {
  let { send, sent } = sendEnv();
  const r = await send(g, FS, opts);
  assert.equal(r.ok, true); assert.equal(r.sent, true); assert.equal(r.from, "adachi@x"); assert.equal(r.cc, "saito@x");
  assert.equal(sent.length, 1); assert.equal(sent[0].u, "adachi@x", "アポを取った人の Gmail から"); assert.equal(sent[0].to, "kuroyanagi@aca.example"); assert.equal(sent[0].cc, "saito@x");
  assert.ok(sent[0].bodyText.includes("adachi@x setter https://zoom.us/j/123"), "取った人の名乗りと FS の会議室 URL");
  ({ send, sent } = sendEnv()); const self = await send(g, { email: "adachi@x", name: "足立" }, { ...opts }); assert.equal(self.ok, false, "FS（自分）の会議室 URL が無い");
  ({ send, sent } = sendEnv({ roomOf: async () => "https://z" })); const own = await send(g, { email: "adachi@x", name: "足立" }, opts);
  assert.equal(own.ok, true); assert.equal(sent[0].cc, "", "FS が自分で取ったら CC なし");
  const fails = [
    [{}, { ...opts, setter: "nogoogle@x" }, /Google 連携/],
    [{ roomOf: async () => "" }, opts, /会議室 URL/],
    [{}, { ...opts, email: "" }, /メールアドレスが見つかりません/],
    [{ gmailSend: async () => { throw Object.assign(new Error("403"), { needScope: true }); } }, opts, /送る許可/],
  ];
  for (const [over, o, re] of fails) {
    const x = sendEnv(over); const rr = await x.send(g, FS, o);
    assert.equal(rr.ok, false); assert.match(rr.err, re); if (!over.gmailSend) assert.equal(x.sent.length, 0, "送れない理由があるときは Gmail を呼ばない");
  }
});

await t("5b 送れなかったときの下書き：取った人の Gmail に作り、FS の Gmail には作らない（2026-12-03）", async () => {
  const made = [];
  const env = { googleConnected: async (u) => u !== "nogoogle@x", roomOf: async (u) => (u === "saito@x" ? "https://zoom.us/j/123" : ""),
    apoMailTo: async (gg, email) => ({ to: email || "", why: "" }), apoMailParts: async (gg, fs, o) => ({ subject: "件名", bodyText: `本文 ${o.from} ${o.who} ${o.room}` }),
    gmailCreateDraft: async (u, m) => { made.push({ u, ...m }); return { id: "d1" }; }, NO_ROOM: "【URL】", console: { log() {} } };
  const draft = load("apoGuideDraft", env);
  const r = await draft(g, FS, opts);
  assert.equal(r.ok, true); assert.equal(r.owner, "adachi@x", "下書きの持ち主は取った人");
  assert.equal(made.length, 1); assert.equal(made[0].u, "adachi@x", "取った人の Gmail に作る");
  assert.ok(made[0].bodyText.includes("adachi@x setter https://zoom.us/j/123"), "送るはずだった中身（取った人の名乗り・FS の URL）");
  // FS の Google 連携が無くても、取った人がつながっていれば作れる（前は FS の Gmail の許可が無いと毎回警告になっていた）
  const r2 = await load("apoGuideDraft", { ...env, googleConnected: async (u) => u === "adachi@x" })(g, FS, opts);
  assert.equal(r2.ok, true, "FS の Google 連携は見ない");
  const r3 = await load("apoGuideDraft", { ...env, roomOf: async () => "" })(g, FS, opts);
  assert.equal(r3.noRoom, true); assert.ok(made.at(-1).bodyText.includes("【URL】"), "URL が無ければ目印");
  assert.ok(made.every((m) => m.u !== "saito@x"), "FS の Gmail には一度も作らない");
  const r4 = await draft(g, FS, { ...opts, setter: "nogoogle@x" }); assert.equal(r4.ok, false); assert.match(r4.err, /Google 連携/);
});

await t("6 afterApo の分かれ道・テストは自分あてだけ", () => {
  const body = SRC.slice(SRC.indexOf("async function afterApo("), SRC.indexOf("async function undoApo("));
  assert.ok(/if \(!ms && !fix\) \{/.test(body), "設定に関係なくいつも送る・やり直しでは送らない");
  assert.equal(/mcApoMailMode/.test(body), false, "送り方の設定（FS の下書きにする切り替え）を見ない");
  assert.ok(/apoUrlSend\(g, fs, \{ person, email, start, end, setter \}\)/.test(body));
  assert.ok(/if \(!flow\.mail\) flow\.mail = ms \?[\s\S]{0,200}apoGuideDraft\(/.test(body), "送れなければ取った人の下書きに回す");
  assert.ok(/flow\.mail\.sendErr = sendErr/.test(body), "送れなかった理由を残す");
  assert.equal(/app\.put\("\/api\/mccall\/apo-mail-settings"/.test(SRC), false, "FS の下書きに戻す切り替えは無い");
  const test = SRC.slice(SRC.indexOf('app.post("/api/mccall/apo-mail-test"'), SRC.indexOf('app.post("/api/mccall/apo-mail-test"') + 900);
  assert.ok(/gmailSend\(u, \{ to: u, subject: `【テスト】/.test(test), "テストは自分あてだけ");
  const undo = SRC.slice(SRC.indexOf("async function undoApo("), SRC.indexOf("async function undoApo(") + 2200);
  assert.ok(/もう送っています。先方に取り消しのご連絡/.test(undo), "取り消したとき、送った案内のおわびを頼む");
  assert.equal(/APO_MAIL_BODY = `/.test(SRC), false, "文面は mcapomail.js の1か所だけ");
});

await t("6b 送るのを止めるのは会議室 URL が無いときだけ・姓とローマ字は足りないものとして見せる（2026-12-03 → 12-10）", async () => {
  const A = { ...ADACHI, seiSure: true }, S = { ...SAITO, seiSure: true, mobile: "090-3333-4444" };
  assert.deepEqual(apoMailMissing({ sender: A, fs: S, room: "https://zoom.us/j/1" }), [], "そろっていれば足りないものなし");
  assert.deepEqual(apoMailGaps({ sender: A, fs: S }), []);
  // kinbot の名前に空白が無く、姓を入れていない人（森康晴）：送るのは止めない（2026-12-10）。名乗りはフルネーム、画面には「姓」が足りないと出す
  const MORI = { name: "森康晴", sei: "森康晴", seiSure: false, romaji: "Yasuharu　Mori", mobile: "080-1", email: "m@x" };
  assert.deepEqual(apoMailMissing({ sender: MORI, fs: S, room: "https://z" }), [], "姓が無いだけでは止めない");
  assert.ok(apoMailGaps({ sender: MORI, fs: S }).some((x) => /森康晴さんの姓/.test(x)));
  assert.ok(apoMailText({ ...base, sender: MORI, who: "setter", fsSei: "齊藤" }).bodyText.includes("株式会社ネオキャリアの森康晴でございます。"), "姓が分からなければフルネームで名乗る");
  // 姓を入れれば「森　康晴」に分かれ、名乗りは「株式会社ネオキャリアの森」
  const M2 = { ...MORI, sei: "森", seiSure: true };
  assert.deepEqual(apoMailGaps({ sender: M2, fs: S }), []);
  const mt = apoMailText({ ...base, sender: M2, who: "setter", fsSei: "齊藤" }).bodyText;
  assert.ok(mt.includes("株式会社ネオキャリアの森でございます。")); assert.ok(mt.includes("\n森　康晴/Yasuharu　Mori\n"), "署名は 姓　名/名　姓");
  assert.ok(apoMailGaps({ sender: { ...M2, sei: "林" }, fs: S }).some((x) => /区切り/.test(x)), "名前の頭と合わない姓は足りないものに出す");
  // ローマ字が無くても止めない。署名はローマ字なしの名前だけ
  assert.deepEqual(apoMailMissing({ sender: { ...A, romaji: "" }, fs: S, room: "https://z" }), []);
  assert.ok(apoMailGaps({ sender: { ...A, romaji: "" }, fs: S }).some((x) => /ローマ字/.test(x)));
  assert.ok(/\n足立　瞬弥\n/.test(apoMailSig({ ...A, romaji: "" })), "ローマ字が無ければ名前だけ");
  assert.deepEqual(apoMailGaps({ sender: { ...A, mobile: "" }, fs: { ...S, mobile: "" } }), [], "携帯は足りないものに数えない");
  assert.deepEqual(apoMailMissing({ sender: A, fs: { ...S, seiSure: false }, room: "https://z" }), [], "FS の姓が無いだけでは止めない");
  assert.ok(apoMailGaps({ sender: A, fs: { ...S, seiSure: false } }).some((x) => /齊藤 玲耶さんの姓/.test(x)));
  assert.deepEqual(apoMailMissing({ sender: A, fs: null, fsName: "齊藤", room: "https://z" }), [], "FS の名乗りが読めなくても止めない");
  assert.ok(apoMailGaps({ sender: A, fs: null, fsName: "齊藤" }).some((x) => /名乗り/.test(x)));
  assert.ok(apoMailMissing({ sender: A, fs: S, room: "【ここに Zoom の URL を入れてください】" }).some((x) => /会議室 URL/.test(x)), "会議室 URL が無ければ送らない");
  assert.deepEqual(apoMailMissing({ sender: A, fs: A, sameAsFs: true, room: "https://z" }), []);
  // 名簿の苗字から姓を取る（岩浪大己 → 岩浪）。名簿のフルネームと違う人・名前が苗字で始まらない人には付けない
  const R = [{ name: "岩浪", sf: "岩浪大己" }, { name: "内藤", sf: "内藤賴郁亜" }, { name: "餌取", key: "餌取鴻志" }];
  assert.equal(rosterSei("岩浪大己", R), "岩浪");
  assert.equal(rosterSei("内藤頼郁亜", R), "内藤", "異体字（賴／頼）でも同じ人");
  assert.equal(rosterSei("餌取鴻志", R), "餌取", "FS（key だけの行）も");
  assert.equal(rosterSei("岩浪太郎", R), "", "同じ苗字の別の人には付けない");
  assert.equal(rosterSei("岩浪 大己", R), "", "空白があれば名前から取れるので見ない");
  assert.equal(rosterSei("", R), "");
  // ローマ字の空白は全角1つに・社名は固定
  assert.equal(romajiText(" Shunya  Adachi "), "Shunya　Adachi");
  assert.ok(apoMailSig({ ...A, romaji: "Shunya Adachi" }).includes("足立　瞬弥/Shunya　Adachi"));
  const other = apoMailText({ ...base, sender: { ...A, company: "株式会社ほか", nanori: "株式会社ほかの足立" }, who: "setter", fsSei: "齊藤" });
  assert.equal(other.subject, "【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）"); assert.ok(other.bodyText.includes("株式会社ネオキャリアの足立でございます。"), "社名は型どおりに固定");
  // 足りないものがあれば apoUrlSend は Gmail を呼ばない
  const x = sendEnv({ apoMailParts: async () => ({ subject: "件名", bodyText: "本文", missing: ["森康晴さんの姓"] }) });
  const r = await x.send(g, FS, opts); assert.equal(r.ok, false); assert.match(r.err, /型どおり.*森康晴さんの姓/); assert.equal(x.sent.length, 0, "送らない");
  await perf("足りないものの確かめ 1000人", () => rowsOf(1000, (i) => apoMailMissing({ sender: { ...A, mobile: i % 2 ? "" : "080" }, fs: S, room: "https://z" }).length), { ms: 50 });
});

await t("6c Zoom のミーティングID・パスコード・インターン生の署名・FS へのメール（2026-12-10 福井さん）", async () => {
  // ID は URL から。パスコードは取れたときだけ。無ければ行ごと出さない
  const room = "https://us06web.zoom.us/j/84958040841?pwd=abcDEF";
  const b1 = apoMailText({ ...base, room, zoomPass: "123456" }).bodyText;
  assert.ok(b1.includes(`${room}\nミーティングID：849 5804 0841\nパスコード：123456\n`), "URL の下に ID とパスコード");
  const b2 = apoMailText({ ...base, room }).bodyText;
  assert.ok(b2.includes("ミーティングID：849 5804 0841") && !b2.includes("パスコード"), "パスコードが無ければ行ごと出さない");
  const b3 = apoMailText({ ...base, room: "【ここに Zoom の URL を入れてください】" }).bodyText;
  assert.ok(!b3.includes("ミーティングID") && !b3.includes("パスコード"), "URL が無ければ ID も出さない");
  assert.equal(zoomMeetingId("https://zoom.us/j/1234567890"), "123 456 7890");
  assert.equal(zoomMeetingId("https://example.com/j/1234567890"), "", "Zoom 以外の URL からは作らない");
  assert.ok(!apoMailText({ ...base, room, zoomPass: "<b>x</b> y" }).bodyText.includes("パスコード"), "変な値のパスコードは出さない");
  // インターン生の署名：部署と電話だけ直す（FAX・住所などほかの行はそのまま）
  const sig = "株式会社ネオキャリア\n事業開発本部　事業開発部\n岩浪大己\n電話：03-5908-8405\nFAX ：03-5908-8158";
  const fixed = mcInternSig(sig);
  assert.ok(fixed.includes("事業開発本部　MOCHICA事業部") && !fixed.includes("事業開発部"));
  assert.ok(fixed.includes("電話：03-6756-0421") && fixed.includes("FAX ：03-5908-8158"));
  assert.equal(mcInternSig("事業開発部\nTEL：03‐5908‐8405"), "MOCHICA事業部\nTEL：03-6756-0421", "部署だけの行・ハイフンの違いも");
  assert.equal(mcInternSig(fixed), fixed, "二度通しても同じ");
  // 中身の配線（senderOf はインターン生だけ直す・パスコードは既定オフ・FS へのメールは先方に送らない）
  assert.ok(/const intern = !!\(name && rosterHit\(name, MCDASH_ROSTER\.is\)\);\s*\n\s*if \(intern\) own\.sig = mcInternSig\(own\.sig\);/.test(SRC), "インターン生だけ署名を直す");
  assert.ok(/if \(process\.env\.MC_ZOOM_PASS !== "1"\) return "";/.test(SRC), "Zoom を呼ぶのは許可が出るまでオフ");
  assert.ok(/gmailSend\(setter, \{ to: fs\.email, subject: `【アポ】/.test(SRC), "FS へのメールは FS あて（先方ではない）");
});

await t("7 重さ：1通ぶんの文づくり", async () => {
  await perf("案内メール1通の件名・本文・署名", () => apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤" }).bodyText.length, { ms: 50 });
  const people = rowsOf(30, (i) => `ヤマダ タロウ${"ー".repeat(i % 3)}`);
  await perf("30人ぶんのローマ字", () => people.map(romajiName).join(""), { ms: 50 });
});

console.log(`\nすべて通りました（${ok}件）`);
