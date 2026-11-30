// カレンダーからリードを埋める読み方（server/mccalfill.js）の確かめ。DB・SF・Google は使わない。
//   node dev/mccalfill_check.mjs
// 商談の見分け方・会社名の読み方は、本番と同じ index.js の関数（mcDealLevel など）を切り出して使う
import fs from "node:fs";
import assert from "node:assert/strict";
import { companyFromTitle } from "../server/db.js";
import { readLabeled, htmlText, extractEvent, buildIndex, matchLeads, candsFor, cleanPerson, personFromTitle, samePerson, defaultOn } from "../server/mccalfill.js";
import { planFills } from "../server/mcsffill.js";

const src = fs.readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
const a = src.indexOf("const MC_CORP ="), b = src.indexOf("// MiiTel の参加者の表示名から会社名の候補");
assert.ok(a > 0 && b > a, "index.js の会社名の読み方が見つかりません");
const lib = new Function("companyFromTitle", `${src.slice(a, b)}\nreturn { mcDomOf, mcCoCore, mcCoFromTitle2, mcDealLevel };`)(companyFromTitle);
const OWN = new Set(["neo-career.co.jp"]);
const deps = { domOf: (e) => lib.mcDomOf(e, OWN), coCore: lib.mcCoCore, coFromTitle: lib.mcCoFromTitle2, dealLevel: (ev) => lib.mcDealLevel(ev, OWN) };

let n = 0; const t = (name, fn) => { fn(); n++; console.log("ok", name); };

t("ヒアリングシート（1行に並んだ形・HTML）", () => {
  const d = "■基本情報<br>担当者名:山田 太郎 メールアドレス:t.yamada@abc-kogyo.co.jp 電話番号:03-1234-5678<br>■商談日程:12/3 14:00";
  const r = readLabeled(htmlText(d));
  assert.equal(r.name, "山田 太郎"); assert.equal(r.email, "t.yamada@abc-kogyo.co.jp"); assert.equal(r.phone, "03-1234-5678");
});
t("日程調整の自動登録（会社名・氏名・メール）", () => {
  const r = readLabeled(htmlText("会社名：株式会社ABC工業<br>氏名：佐藤 花子<br>メールアドレス：h.sato@abc-kogyo.co.jp"));
  assert.equal(r.company, "株式会社ABC工業"); assert.equal(r.name, "佐藤 花子");
});
t("人の名前の掃除", () => {
  assert.equal(cleanPerson("人事部 山田様"), "山田"); assert.equal(cleanPerson("採用ご担当者様"), ""); assert.equal(cleanPerson("株式会社ABC"), "");
  assert.equal(cleanPerson("senaha"), ""); assert.equal(cleanPerson("山田<br>太郎"), ""); assert.equal(personFromTitle("【新/ヒ】福井商談_東邦コンサルタント株式会社_川瀬様"), "川瀬");
});
const ev1 = { title: "【新/ヒ】福井商談_株式会社ABC工業_山田様", start: "2026-11-20T05:00:00Z", description: "■基本情報<br>担当者名:山田 太郎<br>メールアドレス:t.yamada@abc-kogyo.co.jp<br>電話番号:090-1111-2222<br>役職:人事課長",
  attendees: [{ email: "member@neo-career.co.jp", self: true }, { email: "t.yamada@abc-kogyo.co.jp", name: "" }] };
t("商談の予定から読む", () => {
  const x = extractEvent(ev1, deps);
  assert.ok(x); assert.equal(x.person, "山田 太郎"); assert.equal(x.email, "t.yamada@abc-kogyo.co.jp"); assert.deepEqual(x.domains, ["abc-kogyo.co.jp"]);
  assert.equal(x.phone.api, "MobilePhone"); assert.equal(x.title, "人事課長"); assert.equal(x.dept, "総務・人事・労務"); assert.match(x.company, /ABC工業/);
});
t("社内の予定・議事録投入・大人数は使わない", () => {
  assert.equal(extractEvent({ title: "営業定例", attendees: [{ email: "a@neo-career.co.jp" }] }, deps), null);
  assert.equal(extractEvent({ ...ev1, title: "【議事録投入】ABC工業 山田様" }, deps), null);
  assert.equal(extractEvent({ ...ev1, attendees: Array.from({ length: 20 }, (_, i) => ({ email: `p${i}@x${i}.co.jp` })) }, deps), null);
});
const leads = [
  { Id: "00Q1", Company: "株式会社ABC工業", LastName: "担当者", FirstName: null, Email: null, MobilePhone: null, phone2__c: null, Title: null, Department_Category__c: null, Website: null, Phone: "0312345678" },
  { Id: "00Q2", Company: "ABC工業", LastName: "鈴木", Email: "suzuki@other.co.jp", Website: null },   // 芯は同じだが別ドメインのメール → 外す
  { Id: "00Q3", Company: "株式会社XYZ", LastName: "田中", Email: "tanaka@abc-kogyo.co.jp", Website: null },   // ドメインは同じだが芯が違う
];
t("リードに結びつける（ドメインの芯が割れたら会社名で、別ドメインのリードは外す）", () => {
  const idx = buildIndex(leads.map((l) => ({ ...l })), deps);
  const m = matchLeads(extractEvent(ev1, deps), idx, deps);
  assert.deepEqual(m.leads.map((l) => l.Id), ["00Q1"]);
});
t("空欄だけ最初からチェック・人の項目の書き換えはチェックなし", () => {
  const x = extractEvent(ev1, deps); x.owner = "member"; x.ownerName = "社員";
  const plan = planFills(candsFor([x]), leads[0], { day: "2026-11-30" });
  const by = Object.fromEntries(plan.map((p) => [p.api, p]));
  assert.equal(by.LastName.kind, "new"); assert.equal(by.LastName.value, "山田"); assert.equal(by.FirstName.value, "太郎"); assert.equal(by.Email.kind, "new"); assert.ok(by.Email.on);
  const plan2 = planFills(candsFor([x]), { ...leads[0], LastName: "佐藤", Email: "sato@abc-kogyo.co.jp" }, { day: "2026-11-30" });
  const b2 = Object.fromEntries(plan2.map((p) => [p.api, p]));
  assert.equal(b2.LastName.kind, "update"); assert.equal(b2.LastName.on, false); assert.equal(b2.Email.on, false);
});
t("SF の担当者が別の人なら、人の項目は空欄でも最初はチェックしない", () => {
  const x = extractEvent(ev1, deps);
  const lead = { ...leads[0], LastName: "鈴木" }; const cands = candsFor([x]);
  assert.equal(samePerson(lead, cands), false); assert.equal(samePerson(leads[0], cands), true); assert.equal(samePerson({ ...leads[0], LastName: "山田" }, cands), true);
  const plan = planFills(cands, lead, { day: "2026-11-30" });
  assert.equal(defaultOn(plan.find((p) => p.api === "Email"), false), false); assert.equal(defaultOn(plan.find((p) => p.api === "Email"), true), true);
});
t("（12/01 本番の下見）姓 名様は2語で読む・2人以上は読まない", () => {
  assert.equal(personFromTitle("【初回/フロッグ】医療法人尚仁会/橋本 貴文様"), "橋本 貴文");
  assert.equal(personFromTitle("トーステ株式会社：大嶺 忠哉様"), "大嶺 忠哉");
  assert.equal(personFromTitle("【初回】新英金属株式会社 福原様"), "福原");
  assert.equal(personFromTitle("ABC工業 人事部 山田様"), "山田");
  assert.equal(personFromTitle("【再提案】一般財団法人日本予防医学協会 奥田様 篠原様 三野様"), "");
  assert.equal(cleanPerson("伊藤様・堀内"), ""); assert.equal(cleanPerson("伊藤・堀内"), "");
});
t("（12/01 本番の下見）自社・面接・フリーメールは使わない", () => {
  assert.equal(extractEvent({ ...ev1, title: "株式会社ネオキャリア: 餌取鴻志様" }, deps), null);
  assert.equal(extractEvent({ title: "【面接】ゼロワン：大野沙織様", start: "2026-09-15T00:00:00Z", attendees: [{ email: "x.y@gmail.com" }] }, deps), null);
  const x = extractEvent({ title: "株式会社DEF：佐藤様", start: "2026-09-15T00:00:00Z", attendees: [{ email: "someone@gmail.com" }] }, deps);
  assert.ok(x); assert.equal(x.email, "");
  const idx = buildIndex([{ Id: "00QN", Company: "株式会社ネオキャリア", LastName: "担当者" }, { Id: "00QM", Company: "株式会社MOCHICA" }], deps);
  assert.equal(matchLeads({ company: "株式会社ネオキャリア", domains: [] }, idx, deps).leads.length, 0);
});
t("（12/01 本番の下見）別の人の予定のメール・電話は混ぜない", () => {
  const a = { ...extractEvent(ev1, deps), email: "", phone: null, start: "2026-11-20T00:00:00Z" };   // 山田さん（メールなし）
  const b = { ...extractEvent(ev1, deps), person: "佐藤", email: "sato@abc-kogyo.co.jp", start: "2026-10-01T00:00:00Z" };   // 別の人
  const c = { ...extractEvent(ev1, deps), person: "", email: "saiyo@abc-kogyo.co.jp", phone: null, start: "2026-09-01T00:00:00Z" };   // 名前なしの予定
  const out = candsFor([a, b, c]);
  assert.equal(out.find((x) => x.api === "LastName").value, "山田"); assert.equal(out.find((x) => x.api === "Email").value, "saiyo@abc-kogyo.co.jp");
});
t("（12/01 2回目の下見）会社名を姓と読まない・「/」で並んだ複数人を読まない・英字だけの短い会社名で当てない", () => {
  const mk = (title) => extractEvent({ title, start: "2026-10-01T00:00:00Z", attendees: [{ email: "tsuchiya@access-net.co.jp" }] }, deps);
  assert.equal(mk("【初回】アクセス株式会社 アクセス 土屋様").person, "土屋");
  assert.equal(personFromTitle("株式会社システムソフト：榎本弥生/鳴海恵梨/東真菜様"), "");
  assert.equal(extractEvent({ title: "佐藤工業株式会社：佐藤 太郎様", start: "2026-10-01T00:00:00Z", attendees: [{ email: "t@sato-kogyo.co.jp" }] }, deps).person, "佐藤 太郎");
  assert.equal(personFromTitle("【初回】株式会社ｋｕｂｅｌｌパートナー/町田彩織様"), "町田彩織");
  const idx = buildIndex([{ Id: "00QJ", Company: "JAPAN", LastName: "担当者" }], deps);
  assert.equal(matchLeads({ company: "JAPAN株式会社", domains: [] }, idx, deps).leads.length, 0);
});
t("新しい予定を先に使う", () => {
  const old = { ...extractEvent(ev1, deps), person: "古田 一郎", start: "2026-05-01T00:00:00Z" };
  const nw = { ...extractEvent(ev1, deps), start: "2026-11-20T00:00:00Z" };
  assert.equal(candsFor([old, nw]).find((c) => c.api === "LastName").value, "山田");
});
console.log(`すべて通りました（${n}件）`);
process.exit(0);
