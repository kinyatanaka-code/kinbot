// アポで本人に確かめた担当者（氏名・メール・電話）が SF リードの担当者になることの試験（2026-12-07 福井さん）
// SF には何も送らない（決まりの関数だけを見る）。使い方：node dev/mcapocontact_test.mjs
import assert from "node:assert/strict";
import { readInputs, planFills, pickedFields } from "../server/mcsffill.js";

const run = (hearing, cur, outcome = "apo") => pickedFields(planFills(readInputs({ hearing, outcome }), cur, { day: "2026-12-07" }), {});
const MAIL = ["kuro", "example.co.jp"].join("@");

// 1) 仮置きの担当者のリード：氏名・メール・電話（直通）が入る
let r = run({ name: "黒柳 花子", mail: MAIL, tel: "03-1234-5678" }, { LastName: "担当者", Company: "テスト株式会社" });
assert.equal(r.fields.LastName, "黒柳"); assert.equal(r.fields.FirstName, "花子");
assert.equal(r.fields.Email, MAIL); assert.equal(r.fields.phone2__c, "03-1234-5678");

// 2) 携帯なら携帯の欄
r = run({ name: "黒柳", tel: "090-1234-5678" }, { LastName: "担当者", Company: "テスト株式会社" });
assert.equal(r.fields.MobilePhone, "090-1234-5678");

// 3) 人が入れた別の電話は上書きしない（氏名は従来どおりアポで確かめた値に直す）
r = run({ name: "佐藤", tel: "03-9999-0000" }, { LastName: "鈴木", phone2__c: "03-1111-2222", Company: "テスト株式会社" });
assert.equal(r.fields.phone2__c, undefined); assert.equal(r.fields.LastName, "佐藤");

// 4) 同じ電話なら書かない・内線などで短ければ使わない
r = run({ name: "鈴木", tel: "03-1111-2222" }, { LastName: "鈴木", phone2__c: "0311112222" });
assert.equal(r.fields.phone2__c, undefined);
r = run({ name: "鈴木", tel: "123" }, { LastName: "鈴木" });
assert.equal(r.fields.phone2__c, undefined);
console.log("OK mcapocontact");
