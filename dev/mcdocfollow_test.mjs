// 資料の追いかけ（server/mcdocfollow.js）の確かめ。node dev/mcdocfollow_test.mjs
//   ①doc-room の一覧を送付の記録に当てる ②会社ごとにまとめて追いかけの順に並べる ③履歴の1行 ④本番の量での重さ
import assert from "node:assert/strict";
import { roomKey, matchRooms, matchRoomsAsync, groupFollow, docViewLine, topPage, LIVE_MS, pageDetail, docBookRows } from "../server/mcdocfollow.js";
import { perf, rowsOf, SCALE } from "./mcperf.mjs";

const NOW = Date.parse("2026-12-14T05:00:00Z"), iso = (ms) => new Date(ms).toISOString();

// ① URL の鍵：? や末尾の / や大文字が違っても同じ
assert.equal(roomKey("https://doc-room.vercel.app/r/AbC/?x=1"), roomKey("https://DOC-ROOM.vercel.app/r/abc"));
assert.equal(roomKey("壊れた URL"), "");

const sends = [
  { id: 1, url: "https://doc-room.vercel.app/r/aaa", room_id: null, view_count: 0 },
  { id: 2, url: "https://doc-room.vercel.app/r/bbb", room_id: "r2", view_count: 2, viewer_count: 1, total_sec: 30, cta_clicks: 0, shares: 0,
    first_view_at: iso(NOW - 3600e3), last_view_at: iso(NOW - 600e3), booked_at: null, top_page: "" },
];
const rooms = [
  { room_id: "r1", url: "https://doc-room.vercel.app/r/aaa?preview=1", view_count: 1, viewer_count: 1, total_sec: 75, first_view_at: iso(NOW - 60e3), last_view_at: iso(NOW - 60e3),
    documents: [{ title: "MOCHICA ご案内", page_sec: { 1: 10, 4: 50 } }] },
  // 変わっていない（書かない）
  { room_id: "r2", url: "https://doc-room.vercel.app/r/bbb", view_count: 2, viewer_count: 1, total_sec: 30, first_view_at: iso(NOW - 3600e3), last_view_at: iso(NOW - 600e3) },
  // MOCHICALL から送っていないルームは無視
  { room_id: "zz", url: "https://doc-room.vercel.app/r/zzz", view_count: 9 },
];
const ups = matchRooms(rooms, sends, iso(NOW));
assert.equal(ups.length, 1, "変わったものだけ書く");
assert.equal(ups[0].id, 1); assert.equal(ups[0].room_id, "r1", "URL で当たったらルームの番号を控える");
assert.equal(ups[0].view_count, 1); assert.equal(ups[0].top_page, "MOCHICA ご案内 4ページ");
// いま見ている間は毎回書く（見えた時刻を新しくする）
assert.equal(matchRooms([{ ...rooms[1], live: { at: iso(NOW), page_label: "p.3" } }], sends, iso(NOW)).length, 1);
assert.equal(topPage({ top: { label: "料金", sec: 3 } }), "料金");

// ② 会社ごとにまとめて並べる
const row = (o) => ({ company: "社", person: "", list_name: "L", attempts: 1, last_at: null, done: false, dup_of: null, doc_name: "資料", to_addr: "a@x.jp",
  view_count: 0, viewer_count: 0, total_sec: 0, cta_clicks: 0, shares: 0, first_view_at: null, last_view_at: null, booked_at: null, live_at: null, live_page: "", top_page: "", ...o });
const items = groupFollow([
  row({ id: 10, lead_id: 100, company: "見られた社", created_at: iso(NOW - 2 * 86400e3), view_count: 2, first_view_at: iso(NOW - 3600e3), last_view_at: iso(NOW - 1800e3), last_at: iso(NOW - 86400e3) }),
  row({ id: 11, lead_id: 100, company: "見られた社", created_at: iso(NOW - 5 * 86400e3), view_count: 1, first_view_at: iso(NOW - 4 * 86400e3), last_view_at: iso(NOW - 4 * 86400e3) }),
  row({ id: 20, lead_id: 200, company: "まだ社", created_at: iso(NOW - 3 * 86400e3) }),
  row({ id: 21, lead_id: 210, company: "新しいまだ社", created_at: iso(NOW - 3600e3) }),
  row({ id: 30, lead_id: 300, company: "かけた社", created_at: iso(NOW - 3 * 86400e3), view_count: 1, first_view_at: iso(NOW - 7200e3), last_view_at: iso(NOW - 7200e3), last_at: iso(NOW - 3600e3) }),
  row({ id: 40, lead_id: 400, company: "いま社", created_at: iso(NOW - 86400e3), live_at: iso(NOW - 60e3), live_page: "p.2" }),
  row({ id: 50, lead_id: 500, company: "前に見ていた社", created_at: iso(NOW - 86400e3), view_count: 1, first_view_at: iso(NOW - LIVE_MS - 600e3), last_view_at: iso(NOW - LIVE_MS - 600e3), live_at: iso(NOW - LIVE_MS - 60e3) }),
  row({ id: 60, lead_id: 600, company: "終わった社", created_at: iso(NOW - 86400e3), view_count: 1, first_view_at: iso(NOW - 600e3), last_view_at: iso(NOW - 600e3), done: true }),
], NOW);
assert.deepEqual(items.map((x) => x.company), ["いま社", "前に見ていた社", "見られた社", "まだ社", "新しいまだ社", "終わった社", "かけた社"]);
const by = Object.fromEntries(items.map((x) => [x.company, x]));
assert.equal(by["見られた社"].stage, "hot", "見られた後にまだかけていない");
assert.equal(by["見られた社"].views, 3); assert.equal(by["見られた社"].sends, 2, "2回送った分をまとめる");
assert.equal(by["見られた社"].lastView, iso(NOW - 1800e3));
assert.equal(by["いま社"].stage, "live"); assert.equal(by["いま社"].livePage, "p.2");
assert.equal(by["前に見ていた社"].stage, "hot", "見ていた時刻が古ければ、いま見ているとは言わない");
assert.equal(by["かけた社"].stage, "done", "見られた後にかけたら済み");
assert.equal(by["終わった社"].stage, "done");
assert.equal(by["まだ社"].stage, "wait"); assert.equal(by["まだ社"].daysSent, 3);
// 結果を「資料送付」で記録して終わり（done）になった会社は、追いかける会社のまま（本番で全部「終わった」に入っていた）
const ds = groupFollow([
  row({ id: 70, lead_id: 700, company: "送って未閲覧", created_at: iso(NOW - 86400e3), done: true, last_outcome: "doc_send", last_at: iso(NOW - 86400e3) }),
  row({ id: 71, lead_id: 710, company: "送って閲覧", created_at: iso(NOW - 86400e3), done: true, last_outcome: "doc_send", last_at: iso(NOW - 86400e3), view_count: 1, first_view_at: iso(NOW - 600e3), last_view_at: iso(NOW - 600e3) }),
  row({ id: 72, lead_id: 720, company: "お断り", created_at: iso(NOW - 86400e3), done: true, last_outcome: "reject", last_at: iso(NOW - 86400e3) }),
], NOW);
assert.deepEqual(ds.map((x) => [x.company, x.stage]), [["送って閲覧", "hot"], ["送って未閲覧", "wait"], ["お断り", "done"]]);

// ③ 履歴の1行
assert.match(docViewLine({ url: "u", view_count: 3, first_view_at: iso(NOW), last_view_at: iso(NOW), total_sec: 130, cta_clicks: 1 }), /閲覧：3回.*合計 2分10秒.*予約画面を開いた/);
assert.equal(docViewLine({ url: "u", room_id: "r" }), "閲覧：まだ見られていません");
assert.equal(docViewLine({ url: "u" }), "", "まだ doc-room を読めていない古い送付には何も足さない");

// ④ 重さ：doc-room の一覧（チーム全体で多めに 8,000 ルーム）を、45日分の送付（8,000件）に当てる＝2分に1回・サーバーで1回だけ
const N = 8000;
const bigSends = rowsOf(N, (i) => ({ id: i + 1, url: `https://doc-room.vercel.app/r/t${i}`, room_id: i % 2 ? `id${i}` : null, view_count: i % 3 }));
const bigRooms = rowsOf(N, (i) => ({ room_id: `id${i}`, url: `https://doc-room.vercel.app/r/t${i}`, view_count: i % 5, last_view_at: iso(NOW - i * 1000),
  documents: [{ title: "資料", page_sec: { 1: i % 7, 2: i % 11 } }] }));
const big = await perf(`doc-room の一覧 ${N} ルームを送付 ${N} 件に当てる（1,000 ルームごとに譲る）`, () => matchRoomsAsync(bigRooms, bigSends, iso(NOW)), { ms: 300 });
assert.equal(big.length, matchRooms(bigRooms, bigSends, iso(NOW)).length, "分けて当てても結果は同じ");
// 1人分の一覧（上限 500 行）をまとめる × 同時に開いている人数（1分に1回ずつ）
const mine = rowsOf(500, (i) => row({ id: i, lead_id: i % 300, company: `社${i}`, created_at: iso(NOW - (i % 40) * 86400e3), view_count: i % 4,
  first_view_at: i % 4 ? iso(NOW - 86400e3) : null, last_view_at: i % 4 ? iso(NOW - 3600e3) : null }));
// 1回の頼み（1人分）で止まるのは 20ms まで（測る道具の刻みが5msなので少し余裕）。${SCALE.users}人がそれぞれ1分に1回なので、別々の頼みとして届く（まとめて止まることはない）
await perf(`1人の資料の追いかけ 500 行をまとめる（${SCALE.users}人が1分に1回ずつ）`, async () => { for (let k = 0; k < SCALE.users; k++) { groupFollow(mine, NOW); await new Promise((r) => setImmediate(r)); } }, { ms: 300, block: 20 });


// ⑤ 資料のどこを見たか（2026-12-15）：ルームの詳細（GET /admin/rooms/:id）→ ページごとの秒数
{
  const det = pageDetail({ view_count: 4, total_sec: 133, first_view_at: iso(NOW - 3600e3), last_view_at: iso(NOW - 60e3), cta_clicks: 1, last_cta_at: iso(NOW - 120e3),
    documents: [
      { title: "MOCHICA提案書", kind: "pdf", total_sec: 70, page_count: 20, max_page: 5, reach_pct: 25, page_sec: { 5: 40, 1: 10, 3: 20 }, page_titles: { 3: "料金" }, page_tags: '{"5":"事例"}' },
      { title: "紹介動画", kind: "video", watched_sec: 30, reach_pct: 60 },
    ],
    links: [{ kind: "recipient", views: 3, total_sec: 100, pv_sec: 33, last_view_at: iso(NOW - 60e3) }, { parent_token: "x", label: "人事部長", views: 1, total_sec: 33 }, { views: 0 }],
    live: { at: iso(NOW - 30e3), page_label: "p.3 料金" } });
  assert.deepEqual(det.docs[0].pages.map((p) => [p.page, p.sec, p.label]), [[1, 10, "1ページ"], [3, 20, "p.3 料金"], [5, 40, "p.5（事例）"]], "ページ順・名前・タグ（文字の JSON も読む）");
  assert.equal(det.top, "MOCHICA提案書 p.5（事例）", "いちばん長く見たページ");
  assert.equal(det.pvSec, 33, "冒頭の紹介動画の秒数（ページに入らない分）");
  assert.deepEqual(det.people.map((p) => p.who), ["送った相手", "共有先（人事部長）"], "見ていないリンクは出さない");
  assert.equal(det.docs[1].kind, "video"); assert.equal(det.live.label, "p.3 料金"); assert.equal(det.cta, 1);
  // 調布白雲福祉会の形：合計の秒数はあるのに、ページの記録が無い（冒頭の動画だけ）→ top は空・pvSec で分かる
  const pvOnly = pageDetail({ view_count: 4, total_sec: 133, documents: [{ title: "提案書", kind: "pdf", page_sec: {} }], links: [{ views: 4, pv_sec: 133 }] });
  assert.equal(pvOnly.top, ""); assert.equal(pvOnly.pvSec, 133); assert.equal(pvOnly.docs[0].pages.length, 0);
  assert.equal(pageDetail(null), null);
}
// ⑥ 日程調整の動き：資料の「予約する」を押した送付だけ、日程調整の URL と同じ形にする
{
  const rows = docBookRows([{ lead_id: 1, cta_clicks: 2, last_cta_at: iso(NOW - 60e3) }, { lead_id: 2, cta_clicks: 0 }, { lead_id: 3, cta_clicks: 0, booked_at: iso(NOW) }, { lead_id: 4, cta_clicks: 1, last_view_at: iso(NOW - 5e3) }]);
  assert.deepEqual(rows.map((r) => [r.lead_id, r.src, r.open_n, !!r.opened_at, !!r.booked_at]), [[1, "doc", 2, true, false], [3, "doc", 1, false, true], [4, "doc", 1, true, false]]);
  // 一覧の1行に last_cta_at があれば控える（変わったら書く）
  const up = matchRooms([{ room_id: "r9", url: "https://doc-room.vercel.app/r/z", view_count: 1, cta_clicks: 1, last_cta_at: iso(NOW - 1000) }],
    [{ id: 9, url: "https://doc-room.vercel.app/r/z", room_id: "r9", view_count: 1, cta_clicks: 1, last_cta_at: null }], iso(NOW));
  assert.equal(up.length, 1); assert.equal(up[0].last_cta_at, iso(NOW - 1000));
  assert.match(docViewLine({ url: "u", view_count: 1, first_view_at: iso(NOW), cta_clicks: 1, last_cta_at: iso(NOW) }), /予約画面を開いた（/);
}
// ⑦ 重さ：大きな資料（300ページ・全ページ見た）を 3 ルーム分（1社を開いたときに読む上限）× 同時に開く人数
{
  const bigRoom = { view_count: 50, total_sec: 9000, documents: [{ title: "大きな資料", kind: "pdf", page_sec: Object.fromEntries(rowsOf(300, (i) => [i + 1, (i * 7) % 30 + 1])), page_titles: {} }],
    links: rowsOf(10, (i) => ({ views: i + 1, total_sec: 100, pv_sec: 3 })) };
  await perf(`資料のどこを見たか 300ページ×3ルーム（${SCALE.users}人がそれぞれ会社を開く）`, async () => { for (let k = 0; k < SCALE.users; k++) { for (let j = 0; j < 3; j++) pageDetail(bigRoom); await new Promise((r) => setImmediate(r)); } }, { ms: 300, block: 20 });
}
console.log("OK mcdocfollow");
