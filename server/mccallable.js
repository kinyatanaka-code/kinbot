// 「かけられる会社」の決まり（1か所）（2026-12-09 福井さん「今日かけるリストと、かけるリストを1つにする」）
//
// なぜ1か所にしたか：
//   「かけられる」の判定が3か所に分かれていて、条件が少しずつ違った。そのせいで
//   「残りの架け先 300」なのに今かけられるのは8件、のように数字が合わなかった。
//     ① db.js bCanCall            … リスト管理の件数（BALES の行を SQL で見る）
//     ② mctodayout.js todayOutWhy  … 今日の分に入れない会社の判定（JS で見る）
//     ③ mccall.js queueBaseSql     … 「かける」に出す会社の判定（MOCHICALL のリードを SQL で見る）
//   見る場所（BALES の行・MOCHICALL のリード）が違うので式そのものは同じにできないが、
//   「何をかけられないとするか」「その理由の名前」「直近の日数」はここ1か所に置き、3か所ともここから借りる。
//   決まりを足す・変えるときは、このファイルだけを直す。
//
// このファイルは何も読み込まない（db.js・mccall.js・mctodayout.js のどれからも借りられるように）。

// 直近かけた会社は、この日数のあいだは「かけるリスト」に入れない（2026-12-08 福井さん「直近かけていないは14日」）
export const RECENT_DAYS = 14;
// 断られた会社を、この日数のあいだは入れない（受付ブロックも同じ）
export const OUT_DAYS = 90;

// かけられない理由の名前と説明（画面・報告に出す）。先に当てはまったものが理由になる
export const CALLABLE_WHY = {
  callable: "いまかけられる",
  reject: "担当者のお断り（90日以内）",
  gate: "受付での断り（90日以内）",
  later: "次にかける日が明日以降",
  when: "検討時期待ち",
  wait: "自動の掛け直しの時刻がまだ（時刻が来たら「かける」に出ます）",
  hide: "「かける」には出さない会社（お客さまの引用・リサイクル待ち・MQL 外・要確認）",
  ban: "アプローチ禁止（アポ禁）",
  done: "今日もうかけた（次の時刻なし）",
  out: "対象外（従業員99名以下・SF のリードがアーカイブ）",
  sfapo: "SF でアポ獲得済み（商談が進行中・受注／SF のリードの前回の結果がアポ獲得）",
  fin: "MOCHICALL で終わりにした会社（アポ・お断りなど）",
  recent: `直近${RECENT_DAYS}日以内にかけた`,
  // ここから下は、いま今日の分に入っている会社を「かける」の並びと同じ式で見たときだけ出る理由（mccall.js slotAudit）
  skip: "本人が飛ばした",
  locked: "ほかの人が開いている",
  owner: "BALES の所有者がほかの人",
  same: "今日同じ会社名の別の行をかけた",
};
const pick = (...ks) => Object.fromEntries(ks.map((k) => [k, CALLABLE_WHY[k]]));
// 今日の分を選ぶときに外す理由（mctodayout.js・今日の分の info.today_out の内訳）
export const TODAY_OUT_REASONS = pick("reject", "gate", "later", "when", "wait", "hide", "ban", "sfapo", "done", "fin", "out", "recent");
// 今日の分の1件ずつを振り分ける理由（mccall.js slotAudit。callable＝いま出る会社）
export const SLOT_REASONS = pick("callable", "done", "wait", "later", "skip", "when", "hide", "locked", "ban", "owner", "same", "out");
// 理由ごとの数を入れる入れ物（n＝外した合計）
export const emptyOutCount = () => ({ n: 0, reject: 0, gate: 0, later: 0, when: 0, recent: 0, sfapo: 0, hide: 0, ban: 0, done: 0, fin: 0, out: 0 });

// ---- ① BALES の行で見る決まり（SQL）----
//   リスト管理の「かけるリスト」の中で、アポ獲得でなく、SF のリードがアーカイブ／リサイクルでなく、最終架電結果がお断りでない行。
//   call＝かけるリストにあたるステージの式（r.data->>… の形）、apo＝アポ獲得の式。どちらも db.js が持っているので渡してもらう
export function balesCallableSql({ call, apo }) {
  return `${call} AND NOT ${apo}
      AND COALESCE(r.sf->'sum'->>'status','') !~ '(アーカイブ|リサイクル)' AND COALESCE(r.data->>'callResult','') !~ 'お断り'`;
}

// ---- ③ MOCHICALL のリードで見る決まり（SQL）----
//   今日もうかけて、次にかける時刻が無い会社（「かける」は今日はもう出さない。翌日の日本時間0時から並びに戻る）。
//   一度もかけていない会社は last_at が空（NULL）。「NULL >= 日時」は NULL になり、NOT (… AND NULL) も偽扱いになって新しい会社まで全部外れてしまうので、
//   IS NOT NULL を必ず付ける（2026-12-07 の午後の版で起きた不具合）。t＝テーブルの別名（無ければ空）、from＝今日の始まりの式
export const calledTodaySql = (t, from) => `(${t}next_at IS NULL AND ${t}last_at IS NOT NULL AND ${t}last_at >= ${from})`;

// ---- ② 1社の判定（JS。DB を使わない。試験で決まりだけを確かめられるように）----
const ms = (v) => { if (v == null || v === "") return 0; const t = typeof v === "number" ? v : v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? t : 0; };   // 数（ミリ秒）・Date・日時の文字列のどれでも
// 「最後に動きがあった日時」は4か所に控えがある（BALES の最終活動＝商談・メールなども入る・BALES の最終架電日・MOCHICALL のリードの last_at・MOCHICALL の架電記録）。いちばん新しいものを使う
export const lastTouchMs = (it = {}, m = {}) => Math.max(ms(it.la), ms(it.lc), ms(m.last_at), ms(m.lg));
// 日本時間のその日の0時（ミリ秒）
const dayStartMs = (day, now) => (day ? Date.parse(`${day}T00:00:00+09:00`) : Math.floor((now + 9 * 3600e3) / 86400e3) * 86400e3 - 9 * 3600e3);

//   it＝BALES の行から分かること { cr: 最終架電結果, lc: 最終架電日時（ミリ秒）, nd: 次回アクション日（YYYY-MM-DD・無ければ空）, fu: BALES の追いかけ（予定日が今日以前） }
//   it.la＝BALES の最終活動（商談・メールなども入る。ミリ秒）
//   m＝MOCHICALL のリード（無ければ null）{ rej, blk, pos, lg: それぞれいちばん新しい記録の日時, next_at, next_why, last_at, whold, mine, ban, hide, done, qout }
//   humanWhy＝人が決めた掛け直しの印（mccadence.js WHY_HUMAN。自動の掛け直しと見分ける）
//   opts＝{ humanWhy: 人が決めた掛け直しの印（mccadence.js WHY_HUMAN。自動の掛け直しと見分ける）, gateDays: 受付ブロックで外す日数（mccadence.js BLOCK.days）, blockRe: BALES の受付ブロックの書き方（mccadence.js BLOCK_RE） }
//   it.ban・m.ban＝アプローチ禁止の名簿の理由（無ければ偽）、it.sfprev・m.sfprev＝SF のリードの前回の結果がアポ獲得、m.fin＝MOCHICALL で終わりにした
//   入れない理由（CALLABLE_WHY のキー）か、入れてよければ ""
//   アポ禁の名簿で、SF の商談（進行中・受注）から入った行の理由の書き出し（server/index.js syncSfApproachBans の「SF商談あり（…）」）
const SF_APO_RE = /^SF商談あり/;
export function callableWhy(it = {}, mc = null, day = "", now = Date.now(), { humanWhy = "", gateDays = OUT_DAYS, blockRe = /受付ブロック/ } = {}) {
  const since = now - OUT_DAYS * 86400e3, gsince = now - gateDays * 86400e3, m = mc || {};
  const rej = ms(m.rej), blk = ms(m.blk), pos = ms(m.pos);
  //   「かける」の並びが出さない会社は、ほかの理由より先に外す（枠を取らせない）。アポ禁・今日もうかけた会社も同じ
  //   SF で商談が立った会社（アポ獲得済み：進行中・受注）は、名簿の理由が「SF商談あり」。ほかの禁止と分けて sfapo に数える（2026-12-09 福井さん）
  const bh = m.ban || it.ban;
  if (bh) return SF_APO_RE.test(String(bh)) ? "sfapo" : "ban";
  //   SF の Mochica リードの「前回の結果」がアポ獲得（コンバート前）の会社も同じく外す（2026-12-09 福井さん）
  if (m.sfprev || it.sfprev) return "sfapo";
  if (m.hide) return "hide";
  if (m.done) return "done";
  if (m.qout) return "out";   // 従業員99名以下・SF アーカイブ（「かける」の queueOut と同じ。2026-12-07）
  if (rej >= since && rej > pos && rej >= blk) return "reject";
  if (blk >= gsince && blk > pos) return "gate";
  //   BALES で受付ブロックのまま、MOCHICALL ではまだ前向きに話せていない会社
  if (blockRe.test(String(it.cr || "")) && Number(it.lc || 0) >= gsince && Number(it.lc || 0) > pos) return "gate";
  //   MOCHICALL で終わりにした会社（2026-12-09）。「かける」には二度と出ないので、枠を取らせない（アポ・番号違い・90日より前のお断りなど）
  if (m.fin) return "fin";
  //   明日の0時（日本時間）以降の掛け直し。今日のうちの時刻は外さない
  const tomorrow = dayStartMs(day, now) + 86400e3;
  if (ms(m.next_at) >= tomorrow) return "later";
  //   BALES の次回アクション日は、MOCHICALL でまだかけていない会社だけで見る（MOCHICALL でかけたあとは、MOCHICALL の掛け直しが新しい）
  if (it.nd && day && String(it.nd) > day && !ms(m.last_at)) return "later";
  if (m.whold) return "when";
  //   自動の掛け直しで時刻がまだ（本人の担当で今日かけるリストにある会社だけ。人の約束・BALES の追いかけは入れる）（2026-12-07）
  if (m.mine && ms(m.next_at) > now && m.next_why !== humanWhy && !it.fu) return "wait";
  //   直近かけた・動きがあった会社（2026-12-09 福井さん「直近かけていないは14日」）。今日の動きは数えない（今日かけた会社は今日の分に残す＝かけた数が消えない）。
  //   約束の掛け直し（MOCHICALL の次の時刻・BALES の次回アクションが今日以前・追いかけ）がある会社は、14日以内でも出す（約束の日にかけるため）
  if (isRecent(lastTouchMs(it, m), { day, now, nd: it.nd, fu: it.fu, nextAt: m.next_at })) return "recent";
  return "";
}
// 直近（RECENT_DAYS 日以内）にかけた会社か。last＝最後にかけた日時（ミリ秒）、nd＝BALES の次回アクション日（YYYY-MM-DD）、fu＝BALES の追いかけ、nextAt＝MOCHICALL の次にかける時刻。
//   今日かけた会社・約束の掛け直しがある会社は直近とみなさない（上の callableWhy の説明のとおり）。補充の候補を先に絞るときにも同じ式を使う
export function isRecent(last, { day = "", now = Date.now(), nd = "", fu = false, nextAt = null } = {}) {
  const d0 = dayStartMs(day, now);
  return !!last && last < d0 && last >= d0 - RECENT_DAYS * 86400e3 && !ms(nextAt) && !fu && !(nd && day && String(nd) <= day);   // 今日の0時から数えて14日前の0時から、昨日の終わりまで（今日の動きは数えない）
}
