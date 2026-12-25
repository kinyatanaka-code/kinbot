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
//
// 2026-12-14 福井さん「かけるリストをすべて一つの定義で数字をそろえて」：
//   「かけるリスト」の定義は、流れの条件（server/mcicp.js KAKE_RULES・管理者が「条件を直す」で変えるもの）だけにした。
//   流れが1社ずつ判定した結果（mc_flow_rows.st）が FLOW_KAKERU 以上の会社＝かけるリスト。
//   リスト管理の件数（db.js bCanCall）・今日の分・配る候補は、この結果で「かけるリストの条件外」と判定された会社を入れない（flowInSql）。
//   それまでは「直近」の日数が今日の分14日・流れと配る180日で別だったので、RECENT_DAYS 1つ（90日）にそろえた（福井さんが90日を選んだ）。
//   流れの「最近かけた」（mcicp.js recentOut）もこの数を使う。管理者が画面で日数を変えることはできない（変えると数字がまたずれるため）。

// 直近かけた会社は、この日数のあいだは「かけるリスト」に入れない（2026-12-14 福井さん「90日にする」。前は今日の分14日・流れと配る180日で別だった）
//   2026-12-22 福井さん「断り以外は30日に」：不在・営業フォローなどで終わった会社は30日あけば入れる。断られた会社（担当者のお断り・受付ブロック）は OUT_DAYS（90日）のまま。
//   なぜ：前回から31〜90日の会社のアポ率（7/662）が、未架電（7/1,753）や91日以上（4/643）より高めなのに、90日で外していたため
export const RECENT_DAYS = 30;
// 管理者の例外（mc_flow_force）で入れた会社だけは、「最近かけた」をこの日数で見る（2026-12-22 福井さん「お断りの決まりは越えて載せて、直近14日は外したままで」）。
//   管理者が「いま検討時期が来ている」と会社を指定しても、90日以内に一度でも動きがあると今日の分に載らず、指定した25件のうち10件しか出なかったため。
//   例外の会社かどうかは、流れの数え直しが作る表 mc_flow_forced で見分ける（もともと条件に合っていた会社も、例外に登録してあれば入る）
export const FORCE_RECENT_DAYS = 14;

// かけるリストに入っているか（SQL）。流れがまだ判定していない行（取り込んだばかりの行）は外さない（次の数え直しで判定される。6時間ごと）。
//   判定済みで条件外（st が kakeru より小さい）の行だけを外す。切り口の callableSql（mccuts.js）と同じ形。
//   p＝行の表の別名（"r." など）、kakeru＝かけるリストの段の番号（db.js FLOW_KAKERU。このファイルは何も読み込まないので渡してもらう）
//   2026-12-15 福井さん「絶対に混ざらない仕組み」：判定の無い行も通さない（関所。gateStrict）。
//   前は「判定前は外さない」だったので、取り込んだばかりの会社・手で作ったリード・数え直しの間に入った会社が、条件を見られないまま
//   持ち・今日の分に入っていた。いまは流れが「かけるリストに入る（st が kakeru 以上）」と判定した行だけを通す。
//   ただし流れを一度も数えていない DB（立ち上げたばかり・試験）では、全部が止まらないように前の式のまま（数えたと分かったら厳しくする）。
//   止めるスイッチ：MC_GATE_OFF=1 で前の式（判定前は通す）に戻す
export const flowInSql = (p, kakeru) => (gateStrict()
  ? `EXISTS (SELECT 1 FROM mc_flow_rows fx WHERE fx.list_key = ${p}list_key AND fx.row_key = ${p}row_key AND fx.st >= ${Number(kakeru)})`
  : `NOT EXISTS (SELECT 1 FROM mc_flow_rows fx WHERE fx.list_key = ${p}list_key AND fx.row_key = ${p}row_key AND fx.st < ${Number(kakeru)})`);
// 流れを一度でも数えた DB か（db.js ensureMcFlowRows が mc_flow_meta を見て、mcflow.js flowRun が数え終わったときに立てる）
let _flowJudged = false;
export const setFlowJudged = (v) => { _flowJudged = !!v; };
export const gateOff = () => process.env.MC_GATE_OFF === "1";
export const gateStrict = () => _flowJudged && !gateOff();
// 関所（server/mcgate.js・db.js mcGateRows）で受け取らなかった理由。画面には「条件外のため追加できません：理由」と出す
export const GATE_WHY = {
  none: "リスト管理に行が見つからない",
  hidden: "重複・NG・取り込み中で見えない行",
  unjudged: "かけるリストの判定がまだ（取り込んだばかり。次の数え直しのあとで入れられます）",
  flow: "かけるリストの条件外",
  dead: "商談の予定がある・SF のアーカイブ／リサイクル",
  nolink: "MOCHICALL のリードがリスト管理の行とつながらない",
};
// 流れが「お断り・アーカイブ／リサイクルの印はあるが、売れる形がはっきりしているので架けるリストに入れた」と判定した行か（2026-12-15 福井さん。mcicp.js strongOk）。
//   印は mc_flow_pass（db.js ensureMcFlowRows が作る）。表を作れたと分かるまでは「偽」にして、表の無い DB で問い合わせが落ちないようにする
let _passReady = false;
export const setFlowPassReady = (v) => { _passReady = !!v; };
export const flowPassReady = () => _passReady && process.env.MC_STRONG_OFF !== "1";
export const flowPassSql = (p) => (flowPassReady() ? `EXISTS (SELECT 1 FROM mc_flow_pass fp WHERE fp.list_key = ${p}list_key AND fp.row_key = ${p}row_key)` : "FALSE");
// MOCHICALL のリード（別名 t）が、pass の付いた行から入ったものか。BALES から入ったリード（src_key＝「リストの鍵|行の鍵」）だけ見る
export const leadPassSql = (t) => (flowPassReady() ? `(${t}.src = 'bales' AND EXISTS (SELECT 1 FROM mc_flow_pass fp WHERE fp.list_key = split_part(${t}.src_key, '|', 1)
      AND fp.row_key = substr(${t}.src_key, length(split_part(${t}.src_key, '|', 1)) + 2)))` : "FALSE");
// 断られた会社を、この日数のあいだは入れない（受付ブロックも同じ）
export const OUT_DAYS = 90;
// 番号が使われていない・違うと分かった架電結果の書き方（mcapo.js prevBucket の「使われていない番号」と同じ）。30日で戻してもつながらないので、断りと同じ90日あける（2026-12-22 福井さん）
export const DEAD_TEL_RE = /使われて|現在使用|番号.*(?:違|誤)/;
// 断りと見なす架電結果の書き方（BALES の最終架電結果）。担当者のお断り・受付ブロックの両方
export const REFUSED_RE = /お断り|受付(?:ブロック|NG|ＮＧ|拒否)/;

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
  sfapo: "商談が進行中・受注／SF のリードの初回商談日が今日以降",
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
//   リサイクル・アーカイブのステージでなく、今日以降の商談の予定がなく、SF のリードがアーカイブ／リサイクルでない行。
//   2026-12-23 福井さん：最終架電結果の「アポ獲得」「お断り」では外さない（昔の結果が残っているだけの会社を戻すため）。断られてからの日数は流れと callableWhy で見る
//   call＝ステージの式（r.data->>… の形）、meet＝商談の予定がある式（db.js BMEET）。どちらも db.js が持っているので渡してもらう。
//   kakeru を渡すと、流れでかけるリストの条件外と判定された行も外す（＝かけるリスト。2026-12-14）。
//   渡さないのは、没収（担当を外す）と追いかけ（約束の掛け直し）だけ。定義を広げると、没収で外す会社が黙って増える・約束した会社に電話できなくなるため
export function balesCallableSql({ call, meet, kakeru = null }) {
  const alive = `${call} AND COALESCE(r.sf->'sum'->>'status','') !~ '(アーカイブ|リサイクル)'`;
  if (kakeru == null) return `${alive} AND NOT ${meet}`;
  //   かけるリスト：流れが pass を付けた行（売れる形がはっきりした会社）は、ステージ・SF のアーカイブ／リサイクルで外さない（2026-12-15）。商談の予定がある会社はいつも外す
  return `NOT ${meet} AND (${flowPassSql("r.")} OR (${alive})) AND ${flowInSql("r.", kakeru)}`;
}

// ---- ③ MOCHICALL のリードで見る決まり（SQL）----
//   今日もうかけて、次にかける時刻が無い会社（「かける」は今日はもう出さない。翌日の日本時間0時から並びに戻る）。
//   一度もかけていない会社は last_at が空（NULL）。「NULL >= 日時」は NULL になり、NOT (… AND NULL) も偽扱いになって新しい会社まで全部外れてしまうので、
//   IS NOT NULL を必ず付ける（2026-12-07 の午後の版で起きた不具合）。t＝テーブルの別名（無ければ空）、from＝今日の始まりの式
export const calledTodaySql = (t, from) => `(${t}next_at IS NULL AND ${t}last_at IS NOT NULL AND ${t}last_at >= ${from})`;

// ---- ② 1社の判定（JS。DB を使わない。試験で決まりだけを確かめられるように）----
const ms = (v) => { if (v == null || v === "") return 0; const t = typeof v === "number" ? v : v instanceof Date ? v.getTime() : Date.parse(v); return Number.isFinite(t) ? t : 0; };   // 数（ミリ秒）・Date・日時の文字列のどれでも
// 「最後に動きがあった日時」は4か所に控えがある（BALES の最終活動＝商談・メールなども入る・BALES の最終架電日・MOCHICALL のリードの last_at・MOCHICALL の架電記録）。いちばん新しいものを使う
//   2026-12-14：MOCHICALL の記録のうち、今日の分の判定ですでに読んでいる日時（お断り rej・受付ブロック blk・前向きな結果 pos）も「最後に動きがあった日時」に入れる。
//   直近が90日になり、リードの last_at が入っていない古い会社でも、記録があれば直近として見るため（読み込みは増えない）
export const lastTouchMs = (it = {}, m = {}) => Math.max(ms(it.la), ms(it.lc), ms(m.last_at), ms(m.lg), ms(m.rej), ms(m.blk), ms(m.pos));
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
  //   SF の Mochica リード（コンバート前）の初回商談日が今日以降の会社も同じく外す（2026-12-23 福井さん。前は「前回の結果がアポ獲得」なら何年前でも外していた）
  if (m.sfprev || it.sfprev) return "sfapo";
  if (m.hide) return "hide";
  if (m.done) return "done";
  //   it.pass＝流れが「売れる形がはっきりしているので、お断り・アーカイブ／リサイクルでもかける」と判定した会社（2026-12-15 福井さん）。
  //   SF のアーカイブと、90日以内のお断りでは外さない（30日以内の断りは流れの側で外している。従業員99名以下は外す）
  //   it.force＝管理者の例外の会社。同じくお断り・アーカイブでは外さず、「最近かけた」だけ14日で見る（2026-12-22）
  const pass = it.pass || it.force;
  if (m.qout && !(pass && m.qout === "arch")) return "out";   // 従業員99名以下・SF アーカイブ（「かける」の queueOut と同じ。2026-12-07）
  if (!pass && rej >= since && rej > pos && rej >= blk) return "reject";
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
  //   直近かけた・動きがあった会社（2026-12-09 福井さん「直近かけていないは14日」→ 2026-12-14 90日）。今日の動きは数えない（今日かけた会社は今日の分に残す＝かけた数が消えない）。
  //   約束の掛け直し（MOCHICALL の次の時刻・BALES の次回アクションが今日以前・追いかけ）がある会社は、RECENT_DAYS 日以内でも出す（約束の日にかけるため）
  if (isRecent(lastTouchMs(it, m), { day, now, nd: it.nd, fu: it.fu, nextAt: m.next_at, days: it.force ? FORCE_RECENT_DAYS : RECENT_DAYS })) return "recent";
  //   断られた会社は90日（2026-12-22）。上の reject・gate を通る会社（売れる形の例外 pass・BALES の最終架電結果だけがお断りの会社）も、
  //   「最近かけた」が90日だったときは90日止まっていた。30日に縮めたことで、断られて31日目に戻らないようにする。
  //   約束の掛け直しがある会社は「最近かけた」と同じく出す。管理者の例外（force）は14日の決まりのまま
  if (!it.force) {
    if (DEAD_TEL_RE.test(String(it.cr || "")) && ms(it.lc) >= ms(m.last_at) && isRecent(ms(it.lc), { day, now, nd: it.nd, fu: it.fu, nextAt: m.next_at, days: OUT_DAYS })) return "recent";
    const br = REFUSED_RE.test(String(it.cr || "")) ? ms(it.lc) : 0, ref = Math.max(rej, blk, br);
    if (ref > pos && isRecent(ref, { day, now, nd: it.nd, fu: it.fu, nextAt: m.next_at, days: OUT_DAYS })) return br === ref ? (blockRe.test(String(it.cr || "")) ? "gate" : "reject") : blk > rej ? "gate" : "reject";
  }
  return "";
}
// 直近（RECENT_DAYS 日以内）にかけた会社か。last＝最後にかけた日時（ミリ秒）、nd＝BALES の次回アクション日（YYYY-MM-DD）、fu＝BALES の追いかけ、nextAt＝MOCHICALL の次にかける時刻。
//   今日かけた会社・約束の掛け直しがある会社は直近とみなさない（上の callableWhy の説明のとおり）。補充の候補を先に絞るときにも同じ式を使う
export function isRecent(last, { day = "", now = Date.now(), nd = "", fu = false, nextAt = null, days = RECENT_DAYS } = {}) {
  const d0 = dayStartMs(day, now);
  return !!last && last < d0 && last >= d0 - days * 86400e3 && !ms(nextAt) && !fu && !(nd && day && String(nd) <= day);   // 今日の0時から数えて RECENT_DAYS 日前の0時から、昨日の終わりまで（今日の動きは数えない）
}
