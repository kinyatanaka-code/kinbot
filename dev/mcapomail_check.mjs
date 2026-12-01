// アポの当日の案内メール（server/mcapomail.js と server/mccall.js の apoUrlSend）の試験（2026-12-01 福井さん
//   「アポ獲得者の Gmail から自動送信」「本文に MOCHICA を入れない」「事業開発本部 MOCHICA 事業部」「署名は渡した型で名前・メール・電話を本人のものに」「FS を CC」）
//
// 何を確かめるか（DB・Google なし）：
//   1. 本文（署名より上）に MOCHICA が無い：取った人が送る／FS が送る／メールの日程調整から／FS が自分で取った、の全部
//   2. 書き出しと「当日は〜が担当」の出し分け
//   3. 署名：渡された型のまま、名前（漢字・ローマ字）・メール・携帯だけ本人のもの。部署は「事業開発本部　MOCHICA事業部」。携帯が無ければ2行目なし
//   4. フリガナ → ローマ字（パスポートの書き方。Koji・Yuki・Ota・Kenichi）。読めない字が混ざれば作らない
//   5. 自動で送る道（apoUrlSend）：取った人の Gmail から・FS を CC・送れない理由（Google 連携なし／会議室 URL なし／宛先なし／許可なし）なら送らない
//   6. afterApo の分かれ道：「自動で送る」の設定のときだけ送る・やり直し（fix）では送らない・送れなければ FS の下書きに回す。切り替えは管理者だけ・テストは自分あてだけ
//   7. 重さ：1通ぶんの文づくりは 50ms 未満
//
// 使い方：node dev/mcapomail_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { perf, rowsOf } from "./mcperf.mjs";
import { apoMailText, apoMailSig, kanaToRomaji, romajiName, kanjiName, bodyAboveSig, MC_DEPT_TEL } from "../server/mcapomail.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "server/mccall.js"), "utf8");
let ok = 0;
async function t(name, fn) { await fn(); ok++; console.log("ok", name); }

const ADACHI = { nanori: "株式会社ネオキャリアの足立", sei: "足立", company: "株式会社ネオキャリア", name: "足立 瞬弥", romaji: "Shunya　Adachi", email: "adachi@example.com", mobile: "080-1111-2222" };
const SAITO = { nanori: "株式会社ネオキャリアの齊藤", sei: "齊藤", company: "株式会社ネオキャリア", name: "齊藤 玲耶", romaji: "", email: "saito@example.com", mobile: "" };
const base = { company: "株式会社エーシーエ設計", person: "黒柳", when: "12月9日(水) 09:00〜09:45", room: "https://zoom.us/j/123" };
const V = {
  setter: apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤" }),
  setterMail: apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤", byMail: true }),
  fsSelf: apoMailText({ ...base, sender: SAITO, who: "setter", sameAsFs: true }),
  fsDraft: apoMailText({ ...base, sender: SAITO, who: "fs", setterSei: "足立" }),
};

await t("1 本文（署名より上）に MOCHICA が無い（4通りとも）", () => {
  for (const [k, v] of Object.entries(V)) {
    assert.equal(/MOCHICA/i.test(bodyAboveSig(v.bodyText)), false, `${k} の本文に MOCHICA がある`);
    assert.equal(/MOCHICA/i.test(v.subject), false, `${k} の件名に MOCHICA がある`);
    assert.ok(v.bodyText.includes("■ Information"), `${k} に署名が無い`);
  }
  assert.equal(V.setter.subject, "【ご案内】お打ち合わせ日程について（株式会社ネオキャリア）");
  assert.ok(V.setter.bodyText.includes("弊社のサービスがどのようにお役立ちできるか"));
  assert.ok(V.setter.bodyText.includes("【日時】12月9日(水) 09:00〜09:45\n【形式】Web会議（Zoom）\nhttps://zoom.us/j/123"));
});

await t("2 書き出しと「当日は〜が担当」の出し分け", () => {
  const b = (k) => V[k].bodyText;
  assert.ok(b("setter").startsWith("株式会社エーシーエ設計\n黒柳様\n\nいつも大変お世話になっております。\n株式会社ネオキャリアの足立でございます。"));
  assert.ok(b("setter").includes("先ほどはお電話にご対応いただき、") && b("setter").includes("当日は、弊社の齊藤が担当させていただきます。"));
  assert.ok(b("setterMail").includes("お忙しいところ弊社からのメールをご確認いただきありがとうございます。"));
  assert.equal(b("fsSelf").includes("当日は"), true, "本文の「当日は、黒柳様の…」はある");
  assert.equal(/当日は、弊社の|代わりまして/.test(b("fsSelf")), false, "FS が自分で取ったら担当の紹介は無い");
  assert.ok(/\n\nそれでは、お打ち合わせの日程/.test(b("fsSelf")) && !/\n\n\n/.test(b("fsSelf")), "紹介が無くても空行が重ならない");
  assert.ok(b("fsDraft").includes("先ほどは弊社足立からのお電話にご対応いただき、") && b("fsDraft").includes("当日は、足立に代わりまして私が担当させていただきます。"));
  const noName = apoMailText({ ...base, person: "", sender: ADACHI, who: "setter", fsSei: "齊藤" });
  assert.ok(noName.bodyText.includes("\nご担当者様\n"), "担当者名が無ければ「ご担当者様」");
});

await t("3 署名：渡された型・本人の名前とメールと携帯・部署は事業開発本部 MOCHICA 事業部", () => {
  const sig = apoMailSig({ name: "山田 光治", sei: "山田", romaji: "Koji　Yamada", email: "yamada@example.com", mobile: "080-4660-2095" });
  assert.equal(sig, [
    "■ Information ━━━━━━━━━━━━━━━━━━━━━━━━━■",
    "□LINEでコミュニケーションがとれる新しい採用管理ツール",
    "MOCHICA　https://official.mochica.jp/",
    "",
    "□最新の新卒採用情報を　新卒採用担当者のための総合情報サイト",
    "新卒WATCH　https://shinsotsu-watch.com",
    "",
    "□私たちのサービス",
    "サービスの詳細　https://www.neo-career.co.jp/service_category/newgrad/",
    "",
    "■Neo Career ━━━━━━━━━━━━━━━━━━━━━━━━━━■",
    "株式会社ネオキャリア",
    "事業開発本部　MOCHICA事業部",
    "山田　光治/Koji　Yamada",
    "",
    "E-mail：yamada@example.com",
    "URL：http://www.neo-career.co.jp",
    "Phone：03-6756-0421",
    "               080-4660-2095",
    "■ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■",
  ].join("\n"));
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

await t("6 afterApo の分かれ道・切り替えは管理者だけ・テストは自分あてだけ", () => {
  const body = SRC.slice(SRC.indexOf("async function afterApo("), SRC.indexOf("async function undoApo("));
  assert.ok(/if \(!ms && !fix && st\.mcApoMailMode === "send"\)/.test(body), "「自動で送る」の設定のときだけ・やり直しでは送らない");
  assert.ok(/apoUrlSend\(g, fs, \{ person, email, start, end, setter \}\)/.test(body));
  assert.ok(/if \(!flow\.mail\) flow\.mail = ms \?[\s\S]{0,200}apoGuideDraft\(/.test(body), "送れなければ FS の下書きに回す");
  assert.ok(/flow\.mail\.sendErr = sendErr/.test(body), "送れなかった理由を残す");
  assert.ok(/app\.put\("\/api\/mccall\/apo-mail-settings", adminOnly\(/.test(SRC), "送り方の切り替えは管理者だけ");
  const test = SRC.slice(SRC.indexOf('app.post("/api/mccall/apo-mail-test"'), SRC.indexOf('app.post("/api/mccall/apo-mail-test"') + 900);
  assert.ok(/gmailSend\(u, \{ to: u, subject: `【テスト】/.test(test), "テストは自分あてだけ");
  const undo = SRC.slice(SRC.indexOf("async function undoApo("), SRC.indexOf("async function undoApo(") + 2200);
  assert.ok(/もう送っています。先方に取り消しのご連絡/.test(undo), "取り消したとき、送った案内のおわびを頼む");
  assert.equal(/APO_MAIL_BODY = `/.test(SRC), false, "文面は mcapomail.js の1か所だけ");
});

await t("7 重さ：1通ぶんの文づくり", async () => {
  await perf("案内メール1通の件名・本文・署名", () => apoMailText({ ...base, sender: ADACHI, who: "setter", fsSei: "齊藤" }).bodyText.length, { ms: 50 });
  const people = rowsOf(30, (i) => `ヤマダ タロウ${"ー".repeat(i % 3)}`);
  await perf("30人ぶんのローマ字", () => people.map(romajiName).join(""), { ms: 50 });
});

console.log(`\nすべて通りました（${ok}件）`);
