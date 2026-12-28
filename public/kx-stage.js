// ===== kinXs のフェーズ（会社がいまどの段にいるか）の決め方 =====
//   画面（kinxs.js）とサーバー（Claude のコネクタ・検索など）の両方が、このファイルを読む。
//   決め方を2か所に書くと、画面と Claude の答えでフェーズがずれるため、ここ1か所にまとめた（2026-12-28 田中さん
//   「企業カードのフェーズは全部、ホームにあるキックオフ未設定→掲載・利用中のフェーズに揃えてほしい」）。
//   画面の部品（document など）は使わない。
const KX_DOC_L = ["空間", "AI"], KX_SNS_L = ["SNS", "Instagram", "配信代行", "動画制作"];
const kxHasSns = (x) => (x.prodLabels || []).some((t) => KX_SNS_L.includes(t));
const kxHasDoc = (x) => (x.groupParent && !x.nonDoc) || (!x.nonDoc && (x.prodLabels || []).some((t) => KX_DOC_L.includes(t)));
const kxDelivDate = (x) => String((x && (x.delivManual || x.delivSheet || (x.delivered ? x.deliveredOn : ""))) || "").slice(0, 10);
const kxPubFut = (x) => { const d = kxDelivDate(x); return !!(d && d > new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)); };
const KX_NOPL_DAYS = 60;
const kxPubDone = (x) => { if (!(x && x.delivered && !kxPubFut(x))) return false; const d = kxDelivDate(x); if (!d) return true;
  const t = Date.parse(d + "T00:00:00+09:00"); return !Number.isFinite(t) || (Date.now() - t) / 86400000 >= KX_NOPL_DAYS; };
// ===== 会社のステージ（2026-11-25 田中さん「ステージをそろえたい」）=====
//   受注 → キックオフ設定 → キックオフ実施 → 検収書回収 → 納品メール回収 → オンボーディング中 → 未掲載 → 掲載・利用中
//   担当企業の流れ（ホーム・担当企業の画面）と、企業モーダルの「いまどこ？」の道のりは、どちらもこれを使う。
//   前の5つは「済んだら次へ」。納品メールのあとは、掲載・利用が確認できたら「掲載・利用中」、できていなければ
//   納品から2か月（60日）は「オンボーディング中」、2か月を過ぎたら「要確認」（2026-12-07 から掲載先一覧と同じ決め方）
const KX_STAGES = [
  // 箱は「まだ終わっていないこと」で呼ぶ（2026-11-27 久野さん「箱の数字がそのまま、今やるべき対応の量になるように」）。
  //   1社は必ず1つの箱だけ。上から順に、まだ済んでいない最初のことで決める。tag＝小さな見出し、cond＝入る条件、next＝次のアクション
  { k: "s0", l: "受注", c: "#0d5b47" },
  { k: "s1", done: "受注済み", l: "キックオフ未設定", c: "#E0A100", tag: "受注後", cond: "受注済み／キックオフ日程が未登録", next: "日程調整の連絡" },
  { k: "s2", done: "キックオフ設定済み", l: "キックオフ未実施", c: "#D9730D", tag: "キックオフ", cond: "キックオフ設定済み／実施日が未登録", next: "キックオフ実施・実施登録" },
  { k: "s3", done: "キックオフ実施済み", l: "利用スケジュール未確定", c: "#C43D3D", tag: "スケジュール", cond: "キックオフ実施済み／利用スケジュール（掲載予定日）が未確定", next: "利用時期のヒアリング" },
  { k: "s4", done: "利用スケジュール確定済み", l: "検収書未回収", c: "#2F6FD6", tag: "納品手続き", cond: "利用スケジュール確定済み／検収書が未回収", next: "検収書の回収" },
  { k: "s5", done: "検収書回収済み", l: "納品メール未送付", c: "#6B4FB8", tag: "納品手続き", cond: "検収書回収済み／納品メールが未送付", next: "納品メールの送付" },
  //   s6（前の「納品メール回収済」）は要確認にまとめた。手で s6 にしていた会社も要確認として扱う
  { k: "s6", l: "未掲載", c: "#B4441F", hide: true },
  { k: "s8", done: "掲載予定日決定済み", l: "オンボーディング中", c: "#1E7A8C", tag: "掲載準備", cond: "納品メール送付済み／掲載先一覧に掲載先がなく、納品から60日たっていない（納品日がまだ先も）", next: "掲載準備の支援" },
  //   並びは オンボーディング中 → 未掲載 → 掲載・利用中（2026-12-28 田中さん「要確認はいらない。オンボーディング中→未掲載→掲載・利用中に」）。
  //   印（s7・s8）は保存に使っているので、番号は前のまま。並びはこの表の順で決まる
  { k: "s7", done: "納品メール送付済み", l: "未掲載", c: "#B4441F", tag: "要フォロー", cond: "納品メール送付済み／掲載先一覧に掲載先がなく、納品から60日以上", next: "掲載時期の確認連絡" },
  { k: "s9", done: "掲載先登録済み", l: "掲載・利用中", c: "#1d9e75", tag: "ゴール", cond: "掲載先一覧に掲載先が1つ以上登録済み", next: "運用フォロー", goal: true },
];
const KX_STAGE_NO = (k) => KX_STAGES.find((g) => g.k === `s${k}`) || {};   // 番号（kxStageInfo の i）から段へ。表の並びと番号がちがうので、KX_STAGES[i] では引かない
const KX_STAGES_SHOW = KX_STAGES.filter((g) => !g.hide);   // 箱・選択肢に出す段（s6 は出さない）
//   来期の予定か：納品（予定）日が次の期の始まり（3月1日）以降。掲載先一覧の「来期」のスタンプと同じ決め方
function kxNextFy(x) {
  const nowJ = new Date(Date.now() + 9 * 3600000), fy = (nowJ.getUTCMonth() + 1 >= 3 ? nowJ.getUTCFullYear() : nowJ.getUTCFullYear() - 1) + 1;
  const dv = kxDelivDate(x); return !!dv && dv >= `${fy}-03-01`;
}
function kxStageInfo(x) {
  const pub = !!(x.published || x.publishedOn || (x.places || []).length) || /^活用：(公開掲載|限定公開)/.test(String(x.usage || ""));
  // キックオフの実施日が入っていて、その日が今日以前なら、実施済み（設定も済み）。道のりの「キックオフ」で実施日を入れたら、すぐ次の段へ進む（2026-11-25 田中さん「キックオフ実施済みにしたらすぐに反映させてほしい」）
  const today0 = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  //   今日の日付が入っているだけでは、まだ実施済みにしない（朝の時点で「利用スケジュール未確定」に進んでいた・2026-12-01 田中さん「まだキックオフ未実施なのに」）。
  //   今日のときは、その日に kinbot の記録（CS連携のキックオフ・ユーザーフォローの議事録）が入ったら実施済み（2026-12-01 田中さん。
  //   予定の時刻で決めると、キックオフの日を手で入れた会社は時刻が分からず翌日まで未実施のままだったため）。記録が無ければ明日から
  const koDay = String(x.kickoffOn || "").slice(0, 10);
  const koDoneDate = !!koDay && (koDay < today0 || (koDay === today0 && !!x.kickoffDone));
  const koNotDone = !koDoneDate && ((x.actions || []).some((a) => a.kind === "キックオフ未実施") || (x.label === "フォローMTG設定済" && !x.followDone));
  const koAct = (x.actions || []).find((a) => a.kind === "キックオフ未実施");
  const koSet = !koNotDone || !!x.kickoffClear || !!koDay || !!x.kickoffPlan || (koAct && koAct.ko && koAct.ko !== "未設定");   // キックオフの日が入っていれば「設定済み」（まだ実施前なら キックオフ未実施）
  // 初期費用なし（アチコチパースだけなど）は検収書が要らないので、検収書回収は飛ばして済みにする（2026-11-25 田中さん）
  const kenSkip = x.initFee === false;
  const kenReal = !!x.delivered || String(x.kenshuSt || x.kenshu || "").startsWith("回収済み") || x.kenshuSt === "対象外" || !!x.kenshuNa;
  const ken = kenSkip || !!x.delivered || String(x.kenshuSt || x.kenshu || "").startsWith("回収済み") || x.kenshuSt === "対象外" || !!x.kenshuNa;
  // 納品メール：送付済みのほか、2026年10月より前に受注して納品済みとみなす会社（delivered で ksMonth が空）は対象外＝済み（担当企業の前の数え方と同じ）
  const mail = String(x.mail || "").startsWith("送付済み") || (!!x.delivered && !x.ksMonth);
  //   利用スケジュール：納品の予定月が決まっているか。先の段（検収書・納品メール・掲載）が済んでいれば済み
  const planSet = !!(x.kenshuMonth || x.deliveryMonth) || kenReal || mail || pub;
  const done = [!!(x.booked || x.docBooked), koSet, !koNotDone, planSet, ken, mail];
  // 受注日が入っていなくても、先の段が済んでいれば受注は済み
  if (!done[0] && done.slice(1).some(Boolean)) done[0] = true;
  let i = done.findIndex((v) => !v);
  const mOn = x.mailOn || (mail ? x.deliveredOn : "");   // 送った日が分からないときは納品日をめやすに
  const mailDays = mOn ? Math.floor((Date.now() - Date.parse(String(mOn).slice(0, 10) + "T00:00:00+09:00")) / 86400000) : null;
  //   掲載の予定日が過ぎてもまだ掲載していない → 要確認。予定日がまだ先で、2か月（60日）以内に接点がある → オンボーディング中
  const planPast = !!x.usePlanOn && String(x.usePlanOn).slice(0, 10) < today0;
  const touch60 = !!x.lastTouch && x.sinceTouch != null && x.sinceTouch <= 60;
  //   （前は、掲載・利用中は掲載先一覧に URL がある会社だけだった〔2026-11-26〕。2026-12-06 から掲載先が1つでもあれば掲載・利用中）
  //   掲載した印・掲載先（URL なし）・活用の公開掲載だけの会社は、2か月以内に接点があればオンボーディング中、なければ要確認
  const pubUrl = (x.places || []).some((p) => /^https?:\/\//i.test(String((p && p.url) || "")));
  //   掲載先が1つでもあれば（URL が無くても・前の段が残っていても）掲載・利用中（2026-12-06 田中さん「掲載先が一つでもあればそのステージに移す」）。
  //   掲載先一覧の「掲載先あり」と同じ数え方にそろえる（前は URL がある会社だけで、掲載先一覧と数が合わなかった）
  const hasPlace = (x.places || []).some((p) => p && (p.where || p.url));
  if (hasPlace) { i = 9; done.fill(true); }
  //   納品メールまで済んで掲載先が無い会社は、掲載先一覧と同じ決め方で分ける（2026-12-07 田中さん「オンボーディング中の数も違う。掲載先一覧が正しい」）：
  //   納品から60日たっていない（納品日がまだ先も）→ オンボーディング中、60日以上 → 要確認（＝掲載先一覧の未掲載）
  const oldI = i < 0 ? (planPast ? 7 : pub ? (touch60 ? 8 : 7) : (x.usePlanOn && touch60) ? 8 : mailDays != null && mailDays >= 60 ? 7 : 6) : i;
  if (i < 0) i = kxPubDone(x) ? 7 : 8;
  //   要確認のうち、前の「要確認」の決まり（納品メールから2か月・予定日を過ぎた・URL なしで2か月接点なし）に当たる会社は alert（箱に「うち〇社」と赤で出す）
  const alert = i === 7 && oldI === 7;
  //   来期（次の3月1日から）に納品・利用の予定の会社は、まだ掲載していなければ「検収書未回収」に入れる（2026-12-28 田中さん「来期予定の3社は検収書未回収のステージ扱いで」。納品の時期は決まっているため。12-07 からは「利用スケジュール未確定」に入れていた）。
  //   箱には「うち来期予定 〇社」と出す
  const nextFy = kxNextFy(x) && !hasPlace && i >= 4 && i <= 8;
  if (nextFy) { i = 4; for (let j = 4; j < done.length; j++) done[j] = false; }
  if (i === 6) i = 7;   // 前の「納品メール回収済」は要確認にまとめる（2026-11-27 久野さん）
  // 手で決めた段階があれば、それを使う（下げることもできる）
  let mi = /^s[1-9]$/.test(String(x.stageManual || "")) ? Number(String(x.stageManual).slice(1)) : 0;
  if (mi === 6) mi = 7;
  if (mi) return { i: mi, auto: i, manual: true, done: done.map((v, j) => j < mi), pub, mailDays, kenSkip, planPast, touch60, alert: mi === 7 && alert, nextFy: mi === 4 && !hasPlace && kxNextFy(x) };   // 手で検収書未回収にした会社も、来期の予定なら「うち来期予定」に数える
  return { i, done, pub, pubUrl, hasPlace, mailDays, kenSkip, planPast, touch60, alert, nextFy };
}
const kxStageOf = (x) => kxStageInfo(x).i;
// 会社のフェーズの名前。ホームの8つの箱の名前に、契約が終わった会社の「解約済み」だけを足したもの。
//   SNS だけの会社は DOC の段が無いので、SNS のフェーズを出す
const KX_PH_CHURN = "解約済み";
const kxPhList = () => [...KX_STAGES_SHOW.slice(1).map((g) => g.l), KX_PH_CHURN];
function kxPh(x) {
  if (!x) return "";
  if (x.label === KX_PH_CHURN) return KX_PH_CHURN;
  if (!kxHasDoc(x) && kxHasSns(x)) return `SNS：${x.snsPhase || "計上"}`;
  return KX_STAGE_NO(Math.max(1, kxStageOf(x))).l || "";
}
const kxPhColor = (name) => { const g = KX_STAGES_SHOW.find((s) => s.l === name); return g ? g.c : name === KX_PH_CHURN ? "#5B6B63" : "#7C5CC4"; };
//   名前から、手で決めた段（stage_manual）の印へ。無い名前は ""
//   「納品メール未回収」は 2026-12-28 に「納品メール未送付」、「要確認」は「未掲載」へ呼び方を変えた。前に書き出したCSVでも読めるようにする
const kxPhKey = (name0) => { const name = ({ "納品メール未回収": "納品メール未送付", "要確認": "未掲載" })[name0] || name0; const g = KX_STAGES_SHOW.slice(1).find((s) => s.l === name); return g ? g.k : ""; };
//   その逆：印（s1〜s9）から名前へ
const kxPhName = (key) => (KX_STAGES.find((s) => s.k === key) || {}).l || "";
