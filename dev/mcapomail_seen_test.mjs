// アポイントのカードの「案内メールの送信有無」（2026-11-30 ml・2026-12-02 本番に出すときに足した確かめ）
//   ・やり直し用の apoMailState(fsEmail, to) と、送信有無を見る apoMailSeen(g) が別の名前で1つずつあるか
//     （同じ名前で2つ書くと後ろの定義で上書きされ、アポのやり直しが静かに壊れる。11/30 の作業中の版はそうなっていた）
//   ・Gmail を見に行くのは「下書きが残っていて、商談から7日以内」だけで、答えは3分覚える（30人が何度開いても見に行きすぎない）
//   ・画面に新しい定期処理を足していない
//   node dev/mcapomail_seen_test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scanTimers } from "./mcperf.mjs";

const src = readFileSync(new URL("../server/mccall.js", import.meta.url), "utf8");
const count = (re) => (src.match(re) || []).length;
assert.equal(count(/async function apoMailState\(/g), 1, "apoMailState は1つだけ");
assert.equal(count(/async function apoMailSeen\(/g), 1, "apoMailSeen は1つだけ");
assert.match(src, /apoMailState\(o, email\)/, "やり直しは取った人と FS の Gmail を探す apoMailState を呼ぶ");
assert.match(src, /rows\.map\(\(g\) => apoMailSeen\(g\)/, "アポの一覧は apoMailSeen を呼ぶ");
console.log("ok 名前がぶつかっていない");

const body = src.slice(src.indexOf("async function apoMailSeen("), src.indexOf('app.get("/api/mccall/apos"'));
assert.match(body, /if \(m\.sent\) return \{ state: "sent"/, "自動で送ったものは Gmail を見に行かずに送信済み");
assert.match(body, /7 \* 86400e3\) return draft/, "商談から7日を過ぎたら見に行かない");
assert.match(body, /Date\.now\(\) - hit\.t < 3 \* 60e3\) return hit\.v/, "答えは3分覚える");
console.log("ok Gmail を見に行くのは下書きが残っている7日以内だけ・3分覚える");

const t = scanTimers().filter((x) => /public\/mccall\.js/.test(x.file) && /mail/i.test(x.code));
assert.equal(t.length, 0, "案内メールのために画面の定期処理を足していない");
console.log("ok 画面の定期処理は増えていない");

// ---- あとから送る・手で対応済みにする（2026-12-03 福井さん）----
//   ・「対応済み」にしたアポは Gmail を見に行かずに manual を返す（500件の一覧でも Gmail を呼ばない）
//   ・送るのは自動送信と同じ apoUrlSend・送る前に中身を見せる（dryRun）・2度押しで2通送らない・送ってあれば送らない・時刻を過ぎたら送らない
//   ・押せるのは取った本人・担当の FS・管理者
import { perf, rowsOf } from "./mcperf.mjs";
{
  const i = src.indexOf("async function apoMailSeen(");
  let d = 0, j = src.indexOf(") {", i) + 2;
  for (; j < src.length; j++) { if (src[j] === "{") d++; else if (src[j] === "}" && --d === 0) break; }
  let gmailCalls = 0;
  const gm = async () => { gmailCalls++; return true; };
  const seen = new Function("apoMailMemo", "gmailDraftExists", "gmailSearchThreads", "P", `return (${src.slice(i, j + 1)});`)(new Map(), gm, gm, () => ({ query: async () => ({}) }));
  const v = await seen({ id: 1, apo_at: new Date().toISOString(), apo_flow: { mail: { ok: false, err: "x", manual: { at: "2026-12-03T03:00:00Z", byName: "福井" } } } });
  assert.equal(v.state, "manual"); assert.equal(v.by, "福井");
  const ng = await seen({ id: 2, apo_at: new Date().toISOString(), apo_flow: { mail: { ok: false, err: "下書き", sendErr: "送れない" } } });
  assert.equal(ng.state, "ng"); assert.equal(ng.reason, "送れない", "送れなかった理由を先に出す");
  const rows = rowsOf(500, (k) => ({ id: k + 10, apo_at: new Date().toISOString(), apo_flow: { mail: { ok: k % 2 === 0, id: "d", owner: "a@x", to: "c@x", manual: { at: "", byName: "福井" } } } }));
  await perf("対応済みのアポ500件の案内メールの見え方", () => Promise.all(rows.map((g) => seen(g))), { ms: 100 });
  assert.equal(gmailCalls, 0, "対応済みは Gmail を見に行かない");
  console.log("ok 対応済みは Gmail を見に行かない（500件で測った）");
}
{
  const send = src.slice(src.indexOf('app.post("/api/mccall/logs/:id/apo-mail/send"'), src.indexOf('app.post("/api/mccall/logs/:id/apo-mail/done"'));
  assert.ok(send.length > 0, "送る API がある");
  assert.match(send, /apoUrlSend\(g, fs, o\)/, "自動送信と同じ apoUrlSend（取った人の Gmail・FS を CC）");
  assert.match(send, /req\.body && req\.body\.dryRun/, "送る前に中身を見せる");
  assert.match(send, /apoMailBusy\.has\(id\)[\s\S]{0,200}apoMailBusy\.add\(id\)/, "2度押しで2通送らない");
  assert.match(send, /m\.sent \|\| m\.sentAt/, "送ってあれば送らない");
  assert.match(send, /now\.m\.sent \|\| now\.m\.sentAt/, "送る直前にもう一度見る");
  assert.match(send, /start\.getTime\(\) <= Date\.now\(\)/, "商談の時刻を過ぎたら送らない");
  const load = src.slice(src.indexOf("async function apoMailLoad("), src.indexOf('app.post("/api/mccall/logs/:id/apo-mail/send"'));
  assert.match(load, /caller === u \|\| \(f\.fs && f\.fs\.email === u\) \|\| isAdmin\(req\)/, "押せるのは取った本人・担当の FS・管理者");
  const done = src.slice(src.indexOf('app.post("/api/mccall/logs/:id/apo-mail/done"'), src.indexOf('app.post("/api/mccall/logs/:id/apo-mail/done"') + 1500);
  assert.match(done, /apoMailLoad\(req, id\)/, "対応済みも同じ決まり");
  assert.doesNotMatch(done, /gmailSend|apoUrlSend/, "対応済みは先方へ何も送らない");
  console.log("ok あとから送る・対応済みの決まり");
}

// ---- FS の会議室 URL を管理者が代わりに入れる（2026-12-03 福井さん「送れるようにして」）----
//   ・管理者だけ・MOCHICA の FS だけ・Zoom の URL だけ（https で zoom.us）・カレンダーからコピーした Google の転送 URL は中身を取り出す
{
  const line = src.split("\n").find((l) => l.includes("const zoomUrlOf = "));
  const zoomUrlOf = new Function(`${line.trim()} return zoomUrlOf;`)();
  const real = "https://us02web.zoom.us/j/3621710421?pwd=abc";
  assert.equal(zoomUrlOf(real), real);
  assert.equal(zoomUrlOf(`https://www.google.com/url?q=${encodeURIComponent(real)}&sa=D&source=calendar`), real, "Google の転送 URL から中身を取り出す");
  assert.equal(zoomUrlOf("  " + real + " "), real);
  const put = src.slice(src.indexOf('app.put("/api/mccall/fs-room"'), src.indexOf('app.put("/api/mccall/fs-room"') + 1500);
  assert.match(put, /if \(!isAdmin\(req\)\) return res\.status\(403\)/, "管理者だけ");
  assert.match(put, /\(await fsRooms\(\)\)\.find\(\(c\) => c\.email === email\)/, "MOCHICA の FS だけ");
  assert.match(put, /x\.protocol === "https:" && \/\(\^\|\\.\)zoom\\.us\$\/\.test\(x\.hostname\)/, "Zoom の URL だけ");
  assert.match(put, /saveUserSettings\(email, \{ myZoomLink: url \}\)/, "設定 → 登録リンクと同じところに入れる");
  const get = src.slice(src.indexOf('app.get("/api/mccall/apo-mail-settings"'), src.indexOf('app.get("/api/mccall/apo-mail-settings"') + 400);
  assert.match(get, /rooms: isAdmin\(req\) \? await fsRooms\(\) : null/, "会議室 URL の一覧は管理者にだけ返す");
  await perf("Zoom の URL の取り出し 1000回", () => rowsOf(1000, (k) => zoomUrlOf(`https://www.google.com/url?q=${encodeURIComponent(real + k)}`)), { ms: 50 });
  console.log("ok FS の会議室 URL は管理者だけ・Zoom の URL だけ・転送 URL を直す");
}
