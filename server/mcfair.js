// 手持ちの補充を、人の間で公平にする部品（2026-12-10 福井さん「リストの均等化と接続率・アポ率の最大化」「全力・バランス・コールドの割り振り枠の概念はなくして」）。
//
// なぜ要るか：
//   毎朝の今日の分は、本人が「かける」を開いた順に1人ずつ作る（db.js mcTodayHold）。補充（前は手持ち300件に足りない分を、未割り振りの会社から配る）は
//   そのたびに「アポ確率の高い順に上から」取っていたので、先に開いた人ほどよい会社を持っていき、あとの人には残りが回っていた。
//   ここでは、まだ今日の分を作っていない人数（k）おきに上から取る。k 人が順に開けば、ちょうど1件ずつ交互に配ったのと同じになる
//   （1人目は1・k+1・2k+1 番目…、2人目は残りから k−1 おきで 2・k+2…）。だれが何時に開いても、受け取る会社の質がそろう。
//
// 並び（fairOrd）：割合の枠（全力でアポ・バランス・コールド育成）はやめ、1本の並びにした。
//   約束の日が来ている会社 → アポ確率（0.1% きざみ）→ 接続率 → アポ確率 → 最後にかけたのが古い順。
//   アポ確率は「1回かけてアポになる確率」なので、つながりやすさも中に入っている。同じきざみの中だけ接続率で並べる（今日の分の並び・配る処理 mcflow.js と同じ決まり）。
//
// DB も通信も使わない（dev/mcfair_test.mjs で直接試せる）。MOCHICALL だけで使う部品なので、みんなで使う db.js の外に置く。

// 補充の候補の並び。x.due＝約束の日（次回アクション）が今日以前・x.p＝アポ確率・x.cn＝接続率（無ければ null）・x.lc＝最後にかけた時刻
export const fairOrd = (a, b) => (b.due ? 1 : 0) - (a.due ? 1 : 0)
  || Math.round(b.p * 1000) - Math.round(a.p * 1000)
  || (b.cn ?? -1) - (a.cn ?? -1)
  || b.p - a.p
  || (a.lc || 0) - (b.lc || 0);

// 何人おきに取るか。上限は50（人数の読み違いで、上位をほとんど取れなくなるのを防ぐ）
export const fairK = (k) => Math.max(1, Math.min(50, Math.floor(Number(k)) || 1));

// 並べた候補（sorted）から need 件を、k 件おきに取る。used に入っている会社は飛ばす（ほかの決まりですでに選んだもの）。
//   k おきで足りないとき（候補が「人数×足りない件数」より少ない）は、取り分（およそ候補の k 分の1）だけで止める。
//   残りを上から足すと、先に開いた人が結局上位をまとめて取ってしまうため。残った会社はあとの人に回り、
//   最後の人（k＝1）は残りを全部取れる。足りなかった人は、日中の足し（今日動いている人数おき）や翌朝に補われる
export function strideTake(sorted, need, k, used = null) {
  const n = Math.max(0, Math.floor(Number(need)) || 0), K = fairK(k), got = [];
  if (!n) return got;
  const rest = used && used.size ? sorted.filter((x) => !used.has(x.id)) : sorted;
  for (let i = 0; i < rest.length && got.length < n; i += K) got.push(rest[i]);
  return got;
}

// リードソースと過去失注をメンバー間でそろえて取る（2026-12-14 福井さん 12/9 の決まり「リードソースと過去失注が均等になるように配る」）。
//   strideTake は1本の並びで k おきに取るだけなので、ソースの割合は並びのたまたまの位置で人ごとにぶれる
//   （上位にあるソースが固まっていると、先に開いた人だけがそのソースを多く持つ）。
//   ここでは「リードソース×過去失注かどうか」の組ごとに、その組の中で k おきに取る。どの人も、各組のおよそ k 分の1（差は1件まで）を受け取る。
//   組の中は sorted の順のまま（アポ確率→接続率）なので、質の公平さも同じ。取ったあと元の並びに戻して返す
export const balKey = (x) => `${x.s || "-"}|${x.pl ? 1 : 0}`;
export function strideTakeBal(sorted, need, k, used = null, keyOf = balKey) {
  const n = Math.max(0, Math.floor(Number(need)) || 0), K = fairK(k);
  if (!n) return [];
  const rest = used && used.size ? sorted.filter((x) => !used.has(x.id)) : sorted;
  const pos = new Map(), groups = new Map();
  rest.forEach((x, i) => { pos.set(x, i); const g = keyOf(x); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(x); });
  const got = [];
  for (const arr of groups.values()) for (let i = 0; i < arr.length; i += K) got.push(arr[i]);
  got.sort((a, b) => pos.get(a) - pos.get(b));
  return got.length > n ? got.slice(0, n) : got;
}

// 今日の分を作った記録（人ごと・日ごと）から、何人おきに取るかを決める。
//   rows＝[{ m: 名前, today: 今日もう作ったか }]（直近7日に今日の分を作った人。管理者が担当を全部外した人は呼ぶ側で外す）
//   朝（topup でない）：自分＋まだ今日の分を作っていない人。もう作った人は自分の分を取り終えているので数えない
//   日中の作り直し・足し（topup）：ふだん動いている人みんな（直近7日に作った人）＋自分。
//     「今日作った人」だけで数えると、朝いちばんに作った人がすぐ作り直したとき1人おき＝残りを全部取ってしまい、
//     まだ開いていない人の取り分まで持っていくため（2026-12-10）。残りは、まだ開いていない人が朝の取り分として取る
export function fairKOf(rows, self, { topup = false } = {}) {
  const s = new Set([String(self)]);
  for (const r of rows || []) { const m = String(r.m || ""); if (!m) continue; if (topup || !r.today) s.add(m); }
  return fairK(s.size);
}

// 持ち主の名前の書き方違いを、名簿の名前（todayOwnerOf が返す正式な名前）1つにまとめる（2026-12-14 福井さん）。
//   なぜ：リスト管理の表で BALES の所有者の別の書き方（「岩浪大己」「足立」「小賀坂和也」など）を開くと、その名前で今日の分がもう1つ作られ、
//   同じ人の今日の分が2つになっていた（00:20台と05:55台）。名前を一字一句で比べる決まり（12/10）は、配りすぎを防ぐためのものなので、
//   ここでは「名簿のだれか1人にだけ当たる別の書き方」だけを、その人の正式な名前に置き換える。2人以上に当たる・だれにも当たらないときは変えない。
//   当たり：空白・全角半角を除いて同じ／片方がもう片方の頭と同じ（名字だけ・名字＋名前）。1文字の名字（「趙」）も、名簿でその頭の人が1人だけなら当てる（2026-12-14）
const foldName = (v) => String(v ?? "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
export function canonName(val, names) {
  const v = String(val ?? "").trim(); if (!v || !names) return v;
  const list = [...names]; if (list.includes(v)) return v;
  const fv = foldName(v); if (!fv) return v;
  const hit = list.filter((n) => { const fn = foldName(n); if (!fn) return false; return fn === fv || fn.startsWith(fv) || fv.startsWith(fn); });
  return hit.length === 1 ? hit[0] : v;
}

// インターン生の名簿の全員（2026-12-14）。setFairPeople の名簿は「新しく配る人」（mcFairOnly で3人に絞ることがある）なので、
//   書き方違いの名前をそろえる・はがされた会社を戻す・配り直しの下見の相手には使えない（12/14 に「趙」が名簿にいないとされ、重永さんも下見から消えた）。
//   mccall.js が起動時に渡す（setRosterAll）。1人＝{ name：名簿の名前（フルネーム）, owner：リスト管理の持ち主の名前（todayOwnerOf。担当や今日の分はこの名前）, email }
let _rosterAll = null, _rosterMemo = null;
export function setRosterAll(fn) { _rosterAll = fn; _rosterMemo = null; }
export async function rosterAllNow() {
  if (!_rosterAll) return null;
  if (_rosterMemo && Date.now() - _rosterMemo.at < 10 * 60e3) return _rosterMemo.v;
  try { const v = (await _rosterAll()).filter((p) => p && (p.owner || p.name)); _rosterMemo = { at: Date.now(), v }; return v; }
  catch (e) { console.warn("[mcfair] インターン生の名簿の全員を読めませんでした", e.message); return null; }
}
// 名前（どの書き方でも）から名簿の1人を引く。名簿の名前と持ち主の名前のどちらかに canonName と同じ当て方で当たる人が、ちょうど1人のときだけ返す
export function personOf(val, roster) {
  const v = String(val ?? "").trim(); if (!v || !Array.isArray(roster)) return null;
  const exact = roster.filter((p) => p.owner === v || p.name === v); if (exact.length === 1) return exact[0];
  const hit = roster.filter((p) => [p.owner, p.name].filter(Boolean).some((f) => canonName(v, new Set([f])) === f));
  return hit.length === 1 ? hit[0] : null;
}
