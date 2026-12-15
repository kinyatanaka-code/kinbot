// メールが送れなかったときのチームの FS への知らせ（server/mcmailfail.js）の確かめ。使い方：node dev/mcmailfail_check.mjs
//   本物の Gmail には送らない（send を偽物にする）。届け先は本物の docTeamCc（資料送付のチーム CC と同じ決まり）で選ぶ
import assert from "node:assert/strict";
import { makeMailFail } from "../server/mcmailfail.js";
import { docTeamCc } from "../server/mcteam.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const IN = "intern@example.com", FS1 = "fs1@example.com", FS2 = "fs2@example.com", FS3 = "other@example.com", ADM = "boss@example.com";
const mem = (email, name, team, roles = { MOCHICA: ["closer"] }) => ({ email, name, team, active: true, businesses: ["MOCHICA"], biz_roles: roles });
const members = [mem(IN, "インターン", "餌取チーム", { MOCHICA: ["inside"] }), mem(FS1, "FS一郎", "餌取チーム"), mem(FS2, "FS二郎", "餌取"),
  mem(FS3, "他チーム", "齊藤チーム"), { ...mem("gone@example.com", "退職", "餌取チーム"), active: false }];
const users = [{ email: IN, name: "インターン" }, { email: ADM, name: "管理者" }];
const quiet = { log() {}, warn() {} };

function rig({ failFrom = [], connected = [FS1, FS2], mem = members } = {}) {
  const sent = []; let t = 1e12;
  const notify = makeMailFail({ listMembers: async () => mem, listUsers: async () => users, teamFs: docTeamCc,
    send: async (from, o) => { if (failFrom.includes(from)) throw new Error("Gmail送信 401"); sent.push({ from, ...o }); return { id: "m" }; },
    isConnected: async (u) => connected.includes(u), now: () => t, log: quiet });
  return { notify, sent, tick: (ms) => { t += ms; } };
}

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };

await t("送った人の Gmail から、同じチームの在籍中の FS 全員に1通（他チーム・退職・本人は入れない）", async () => {
  const r = rig();
  const x = await r.notify(IN, { to: "yamada@kaisha.jp", subject: "資料のご送付", err: "Gmail送信 500", kind: "資料送付" });
  assert.equal(x.ok, true);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].from, IN);
  assert.deepEqual(r.sent[0].to.split(", ").sort(), [FS1, FS2]);
  assert.match(r.sent[0].subject, /インターンさんのメールが送れませんでした/);
  for (const w of ["yamada@kaisha.jp", "資料のご送付", "Gmail送信 500", "種類：資料送付", "お客様には、このメールは届いていません"]) assert.ok(r.sent[0].bodyText.includes(w), w);
});
await t("送った人の Gmail が使えなければ、FS 本人の Gmail から本人あて（Google 連携している人だけ）", async () => {
  const r = rig({ failFrom: [IN], connected: [FS2] });
  const x = await r.notify(IN, { to: "a@b.jp", subject: "s", err: "e" });
  assert.equal(x.ok, true);
  assert.deepEqual(r.sent.map((m) => [m.from, m.to]), [[FS2, FS2]]);
});
await t("だれの Gmail でも送れなければ ok:false（例外は投げない＝もとの送信の失敗の返事を邪魔しない）", async () => {
  const r = rig({ failFrom: [IN, FS1, FS2] });
  const x = await r.notify(IN, { to: "a@b.jp", subject: "s", err: "e" });
  assert.equal(x.ok, false); assert.equal(r.sent.length, 0);
});
await t("チームの FS がいない人（管理者など）は送らない", async () => {
  const r = rig();
  const x = await r.notify(ADM, { to: "a@b.jp", subject: "s", err: "e" });
  assert.equal(x.why, "noteam"); assert.equal(r.sent.length, 0);
});
await t("自分あて（試し送り）・宛先なしは知らせない", async () => {
  const r = rig();
  assert.equal((await r.notify(IN, { to: IN.toUpperCase(), subject: "【テスト】", err: "e" })).why, "self");
  assert.equal((await r.notify(IN, { to: "", subject: "s", err: "e" })).why, "self");
  assert.equal(r.sent.length, 0);
});
await t("同じ人・宛先・件名は30分に1回（過ぎればまた送る・宛先が違えば送る）", async () => {
  const r = rig();
  await r.notify(IN, { to: "a@b.jp", subject: "s", err: "e" });
  assert.equal((await r.notify(IN, { to: "A@b.jp", subject: "s", err: "e2" })).why, "dup");
  await r.notify(IN, { to: "c@d.jp", subject: "s", err: "e" });
  assert.equal(r.sent.length, 2);
  r.tick(31 * 60e3);
  assert.equal((await r.notify(IN, { to: "a@b.jp", subject: "s", err: "e" })).ok, true);
  assert.equal(r.sent.length, 3);
});

// 重さ：メンバー30人・チームの FS を選んで1通（DB・Gmail は偽物なので、ここで測るのは選ぶ・本文を作る手間）
const many = [...members, ...rowsOf(SCALE.users, (i) => mem(`m${i}@example.com`, `メンバー${i}`, i % 2 ? "餌取チーム" : "齊藤チーム"))];
const big = rig({ mem: many });
let k = 0;
await perf("知らせ1通（メンバー30人から FS を選ぶ）", () => big.notify(IN, { to: `x${k++}@b.jp`, subject: "s", err: "e" }), { ms: 50 });

console.log(`\n${n} 件 ok`);
