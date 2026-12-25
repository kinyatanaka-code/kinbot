// MOCHICALL：架電画面で「いまかけるべき熱いリード」をひと目で分かるようにする（2026-12-01 福井さん「めちゃくちゃ熱いリードが来た時に熱いリードだってわかるような架電画面にして」）
//   前はホット度の小さな札（ホット／ウォーム／コールド）とアポ確率の札が左の欄に並ぶだけで、熱いリードも普段のリードも同じ見た目だった。
//   すでに持っている材料（検討時期・更新月・ホット度・インテント・アポ確率・日程調整メールの開封・前回の結果・流入元）に点を付けて足し、
//   5点以上を「激アツ」、3点以上を「アツい」として画面のいちばん上に帯で出す（どちらも時期の条件があるときだけ。2026-12-09）。普段のリードには何も出さない（出しすぎると熱いリードが埋もれるため）。
//   AI も外のサービスも使わない（開いたときに手元の値を足すだけ＝お金は増えない）。DB も通信も使わない純粋な関数にして、node で直接試せるようにしている。

export const HEAT_MAX = 5;   // 激アツ
export const HEAT_HOT = 3;   // アツい
// アツい・激アツに必ず要る「時期」の理由（検討開始が先月〜4か月後・更新が今月〜3か月後・時期が近いと聞いている）
export const TIMING = ["when", "renew", "soon"];

const DAY = 864e5;
// 自分から問い合わせ・資料請求してきた流入元（言い回しは Bales・SF・CSV でばらばらなので広めに見る）
const INBOUND = /問い?合わ?せ|問合|資料請求|資料DL|資料ダウンロード|ダウンロード|ホワイトペーパー|ウェビナー|セミナー|展示会|お申し?込み|無料トライアル|デモ依頼/i;
// 「すぐ」「今月」など、時期が差し迫っている言い方
const SOON = /今月|来月|今すぐ|すぐにでも|至急|急ぎ|早急|早めに|年内|今期中/;
// 困りごとがはっきりしている言い方
const URGENT_NEED = /急募|欠員|足りな|不足|集まらな|応募(が|は)?(少な|来な|こな|減)|人手不足|辞退|苦戦|難航/;

const jstYm = (ms) => { const d = new Date(ms + 9 * 3600e3); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
// seg の年月は「YYYY-MM」か、年の無い「4」（月だけ）。月だけのときは、先月〜11か月後のうちのその月とみなす（「4月から」は次に来る4月）
const ymNum = (s, nowYm) => {
  const v = String(s || ""); let m = /^(\d{4})-(\d{1,2})/.exec(v); if (m) return +m[1] * 12 + (+m[2] - 1);
  m = /^(\d{1,2})$/.exec(v); if (!m || +m[1] < 1 || +m[1] > 12) return null;
  let n = Math.floor(nowYm / 12) * 12 + (+m[1] - 1); if (n < nowYm - 1) n += 12; return n;
};
const ymText = (n) => `${Math.floor(n / 12)}年${(n % 12) + 1}月`;
const rel = (diff) => (diff < 0 ? "先月" : diff === 0 ? "今月" : diff === 1 ? "来月" : `${diff}か月後`);
const ms = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? t : null; };
const short = (s, n = 40) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };

// lead：mc_call_leads の1行（seg・xd・hot・apo_p・hearing を見る）
// glance：架電画面の「ひと目で」と同じもの（ニーズ・時期の根拠の1文）
// logs：このリードの架電の記録（新しい順）／books：日程調整メール（mc_book_links）と、
//   資料（doc-room）の中の「予約する」を押した記録（mcdocfollow.js の docBookRows。src:"doc"。2026-12-15 両方で検知する）
// 戻り値：{ lv: "max"|"hot"|null, pts, why: [{ k, label, pt }], tip }
export function heatOf({ lead, glance = null, logs = [], books = [], ban = null, now = Date.now() } = {}) {
  const L = lead || {};
  const out = { lv: null, pts: 0, why: [], tip: "" };
  // かけてはいけない・もう決まった・重複のリードは熱さを出さない（帯を見てかけてしまわないように）
  if (ban || L.dup_of || L.done) return out;
  const last = logs[0] || null;
  // 最近はっきり断られたリードは、ほかの材料があっても出さない（30日以内のお断り・アプローチ禁止）
  if (last && ["reject", "ban"].includes(last.outcome) && now - (ms(last.created_at) || 0) < 30 * DAY) return out;

  const seg = L.seg || {}; const xd = L.xd || {}; const H = L.hearing || {};
  const add = (k, label, pt, tip) => { out.why.push({ k, label, pt }); if (tip) out._tips.push({ pt, tip }); };
  out._tips = [];
  const nowYm = jstYm(now);

  // ① 相手が動いている：日程調整メールを開いたのに、まだ予約していない（14日以内）。いちばん強い合図
  const opened = (books || []).filter((b) => b && !b.booked_at && ms(b.opened_at) && now - ms(b.opened_at) < 14 * DAY)
    .sort((a, b) => ms(b.opened_at) - ms(a.opened_at))[0];
  // どこから開いたかを言葉に出す（MOCHICALL の日程調整 URL か、送った資料の中の予約か）。点は同じ（どちらも日程を決めようとしている合図）
  if (opened) {
    const fromDoc = opened.src === "doc";
    const both = (books || []).some((b) => b && !b.booked_at && ms(b.opened_at) && now - ms(b.opened_at) < 14 * DAY && (b.src === "doc") !== fromDoc);
    const n = opened.open_n > 1 ? `${opened.open_n}回・` : "";
    add("book", both ? "日程調整の URL と資料の予約画面の両方を開いている（まだ予約なし）"
      : fromDoc ? `送った資料から予約画面を開いている（${n}まだ予約なし）` : `日程調整メールを開いている（${n}まだ予約なし）`,
    4, fromDoc && !both ? "資料から予約画面まで開いています。見ていたページの話から入り、候補日を2つ出して決めてもらう" : "日程調整メールを開いています。候補日を2つ出して、その場で決めてもらう");
  }

  // ② 検討時期・更新月が近い（SF・取り込んだ列から。seg に「YYYY-MM」で持っている）
  const w = ymNum(seg.whenYm, nowYm);
  if (w != null) {
    const d = w - nowYm;
    if (d >= -1 && d <= 2) add("when", `検討開始が${rel(d)}（${ymText(w)}）`, 3, `検討開始が${rel(d)}です。いま話を聞いて、${d <= 0 ? "今月中" : "来月の頭まで"}に商談を入れる`);
    else if (d >= 3 && d <= 4) add("when", `検討開始が${d}か月後（${ymText(w)}）`, 1);
  }
  const r = ymNum(seg.renewYm, nowYm);
  if (r != null) {
    const d = r - nowYm;
    if (d >= 0 && d <= 3) add("renew", `いまのサービスの更新が${rel(d)}（${ymText(r)}）`, 2, `更新が${rel(d)}です。更新を決める前に比べてもらうよう提案する`);
  }
  // 架電で聞いた時期・根拠の1文が「今月・来月・至急」（60日以内に聞いたもの）
  const wh = glance && glance.when && glance.when.hit;
  const whenTxt = [H.when, wh && wh.st === "あり" && (!wh.at || now - ms(wh.at) < 60 * DAY) ? wh.why : ""].filter(Boolean).join(" ");
  if (!out.why.some((x) => x.k === "when" && x.pt >= 3) && SOON.test(whenTxt)) add("soon", `時期が近いと聞いている「${short(whenTxt.match(SOON)[0], 10)}」`, 2, "時期が近いと聞いています。前に聞いた時期の話から入る");

  // ③ 担当者・ニーズ・時期がそろっている（ホット度。mchot.js）
  const hot = Number(L.hot || 0);
  if (hot >= 3) add("hot", "担当者・ニーズ・時期がそろっている", 2);
  else if (hot === 2) add("hot", "担当者・ニーズ・時期のうち2つが分かっている", 1);
  // 困りごとがはっきりしている（急募・欠員・応募が来ない など）
  const nh = glance && glance.need && glance.need.hit;
  const needTxt = [H.need, nh && nh.st === "あり" ? nh.why : "", seg.issue].filter(Boolean).join(" ");
  if (URGENT_NEED.test(needTxt)) add("need", `採用で困っている「${short(needTxt.match(URGENT_NEED)[0], 10)}」`, 1, `前に聞いた困りごと「${short(H.need || (nh && nh.why) || seg.issue, 30)}」から入る`);

  // ④ インテント：採用ページの動き（mcintent.js。「窓が開いている」＝いま採用を強めている）
  const tr = Array.isArray(xd.intentTr) ? xd.intentTr.slice(0, 2).join("・") : "";
  if (xd.intent === "窓が開いている") add("intent", `採用を強めている${tr ? `（${tr}）` : ""}`, 2, xd.intentTalk ? short(xd.intentTalk, 80) : "");
  else if (xd.intent === "予兆あり") add("intent", `採用の動きがある${tr ? `（${tr}）` : ""}`, 1);

  // ⑤ アポ確率（毎晩学び直した値。mcapojob.js）
  const p = L.apo_p == null ? null : Number(L.apo_p);
  if (p != null && p >= 0.1) add("apo", `アポ確率 ${Math.round(p * 100)}%`, 2);
  else if (p != null && p >= 0.05) add("apo", `アポ確率 ${(p * 100).toFixed(1)}%`, 1);

  // ⑥ 前回、担当者と話せて続きがある（45日以内の営業フォロー・資料送付・相手からの掛け直しの指定）
  if (last && now - (ms(last.created_at) || 0) < 45 * DAY) {
    if (last.outcome === "follow") add("last", "前回、担当者と話せて追いかけ中", 2, "前回の続きです。前回話したことを1つ言ってから入る");
    else if (last.outcome === "doc_send") add("last", "前回、資料を送っている", 1, "送った資料を見たかを聞いてから入る");
    else if (last.outcome === "callback_req") add("last", "相手から掛け直しを指定された", 1);
  }

  // ⑦ 自分から問い合わせ・資料請求してきたリード
  if (INBOUND.test(seg.source || "")) add("inbound", `自分から来たリード（${short(seg.source, 16)}）`, 1);

  out.pts = out.why.reduce((s, x) => s + x.pt, 0);
  // 時期の条件（検討開始・更新月が近い／時期が近いと聞いている）が1つも無ければ、点が高くても出さない（2026-12-09 福井さん「アツい企業、激熱企業を時期条件を必須項目に」）
  //   メールの開封やアポ確率だけで点が積み上がっても、時期が分からない会社は「いまかける」理由にならないため。
  //   ホット度（担当者・ニーズ・時期がそろう）は「時期が分かっている」だけで近いとは限らないので、時期の条件には数えない。
  const hasWhen = out.why.some((x) => TIMING.includes(x.k));
  out.lv = !hasWhen ? null : out.pts >= HEAT_MAX ? "max" : out.pts >= HEAT_HOT ? "hot" : null;
  out.why.sort((a, b) => b.pt - a.pt);
  // 話し方のヒントは、いちばん点の高い理由のものを1つだけ（たくさん並べると読まれない）
  out.tip = (out._tips.sort((a, b) => b.pt - a.pt)[0] || {}).tip || "";
  delete out._tips;
  return out;
}
