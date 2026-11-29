// MOCHICALL のインテント：採用ページの読み取りと前回比（ASUMO lib/signals/detect.ts の移植。2026-11-30）
// 中身は ASUMO と同じ（型を外しただけ）。AI は使わない。決まった言い回しと前回との差だけでシグナルを起こす

/**
 * 差分エンジン（Layer 1.5）。採用ページのスナップショットを取り、**前回と何が変わったか**から
 * トリガーを起こす。純関数だけを置く（DB・ネットワークに触れない）。
 *
 * ── なぜ差分なのか ──────────────────────────────────────
 * 「新しいことを検討している企業」を属性で探しても見つからない。企業は常時検討モードではないので、
 * 規模・業種・採用人数がどれだけ理想的でも、窓が閉じている期間の正直な回答は「今は考えていない」
 * になる。探すべきは「良い企業」ではなく「**今、窓が開いている企業**」で、それは属性ではなく
 * 出来事に表れる。
 *
 *   変化した企業 ＝ 何かが動いている企業。**企業属性は嘘をつくが、差分は嘘をつかない。**
 *
 * ── 取れるものしか書かない ─────────────────────────────────
 * ここが起こすのは「実際にページにそう書いてあった」か「こちらが持っている数字から計算できる」
 * ものだけ。前者は confidence="observed"（断定してよい）、後者は "inferred"（確認の形でしか
 * 言えない）と必ず分ける。この区別がトークの強気を決める——推定を断定で言って一度外すと、
 * 以後こちらの言う根拠が全部信用されなくなる。
 *
 * 取れないもの（PR TIMES の人事異動・資金調達・口コミの選考連絡遅延・女性活躍推進DBの
 * 新卒採用者数/離職率）は**ここに書かない**。取得元の調査結果と、なぜ今は入れないかは
 * docs/インテントシグナル_リスト設計_20260820.md §4。
 *
 * 求人媒体（マイナビ）の若者雇用促進法の開示欄から読む「昨年度の採用結果」は、採用ページの差分とは
 * 入力が違うので lib/signals/media-intent.ts が起こす（2026-09-24・poc の intent 層の合流）。
 * 語彙（SIGNAL_DEFS）と点の付け方はここと同じ1本を使う。poc の S番号との対応は lib/signals/intent-map.ts。
 */
import { htmlToText } from "./mcintent_html.js";
// findShortfallVoice（ASUMO lib/signals/failure.ts）は下に同じものを置いた
import { freshness } from "./mcintent_triggers.js";
/* ============================ シグナルの語彙 ============================ */
/**
 * どこで観測したか。
 *   page     … 自社採用ページ（月次巡回 lib/jobs/signal-sweep.ts）
 *   media    … 求人媒体の企業ページ（マイナビ等。lib/signals/media-intent.ts）
 *   internal … asumo が持っている数字からの算数
 *   calendar … 暦
 * ICP のタイミング軸へ渡すのは page だけ（icpTimingFlags）。media を足しても ICP の点は動かない。
 */
/** LINE 導線の観測の文言（ページに見えた事実だけ）。lib/units/collect.ts の旧文言の読み替えと共用。 */
export const LINE_FLOW_EVIDENCE = "採用ページにLINE公式アカウントへの導線を設けられている";
export const SIGNAL_DEFS = {
    autumnHiring: {
        key: "autumnHiring", kind: "recruitFailed", source: "page", confidence: "observed",
        label: "秋採用・追加募集の掲載", from: "自社採用ページ",
    },
    // 「通年採用」「随時募集」は**方針の表明**であって、採り切れなかった自白ではない。
    // 同じ痛点の家族ではあるが、満点で扱うと「通年採用」と書いてあるだけの会社が上位を埋める。
    // 断定もできない（そう書いてあるだけで、実際に困っているかは分からない）ので inferred。
    yearRoundHiring: {
        key: "yearRoundHiring", kind: "recruitFailed", source: "page", confidence: "inferred",
        label: "通年採用・随時募集の掲載", from: "自社採用ページ", weight: 0.45,
    },
    headcountUp: {
        key: "headcountUp", kind: "planExpanded", source: "page", confidence: "observed",
        label: "募集人数の増加", from: "自社採用ページの前回比",
    },
    newBase: {
        key: "newBase", kind: "planExpanded", source: "page", confidence: "observed",
        label: "新拠点・新店舗の記載", from: "自社採用ページの前回比",
    },
    mediaAdded: {
        key: "mediaAdded", kind: "newInvestment", source: "page", confidence: "observed",
        label: "前回に無かった媒体への出稿", from: "自社採用ページの外部リンク",
    },
    internAdded: {
        key: "internAdded", kind: "newInvestment", source: "page", confidence: "observed",
        label: "インターンの新規掲載", from: "自社採用ページの前回比",
    },
    // ── ここから下は 2026-08-27 追加（「最新の採用状況」を取りに行く5つ）──────────
    //  実測（手元のキャッシュ214社）で「取れる」ことを確かめたものだけを入れている。
    //  取れなかったもの（本文の卒年表記＝17/214社しか無い）は、単独では使わず媒体リンクと束ねた。
    cycleOpened: {
        key: "cycleOpened", kind: "cycleStarted", source: "page", confidence: "observed",
        label: "新しい卒年の採用開始", from: "採用ページの媒体リンク・卒年表記の前回比",
    },
    // 「多数開催している」は出来事ではなく**状態**（載っている限り続く）。掲載が下ろされた
    // 瞬間から腐り始めるので、autumnHiring と同じく毎回起こして観測日を今にする。
    seminarMany: {
        key: "seminarMany", kind: "planExpanded", source: "page", confidence: "observed",
        label: "説明会を多数開催している", from: "自社採用ページの日程", weight: 0.8,
    },
    seminarUp: {
        key: "seminarUp", kind: "planExpanded", source: "page", confidence: "observed",
        label: "説明会の日程が増えた", from: "自社採用ページの前回比",
    },
    midCareerPush: {
        key: "midCareerPush", kind: "planExpanded", source: "page", confidence: "observed",
        label: "中途採用の急募・増員の掲載", from: "自社採用ページ", weight: 0.6,
    },
    // 中途の募集口が増えたこと自体は observed だが、**それが新卒の窓を開けるかは推定**。
    // 事業拡大の傍証にはなっても、新卒の予算が動いた証拠ではないので言い切らせない。
    midCareerUp: {
        key: "midCareerUp", kind: "planExpanded", source: "page", confidence: "inferred",
        label: "中途採用の募集口が増えた", from: "自社採用ページの前回比", weight: 0.45,
    },
    siteRenewed: {
        key: "siteRenewed", kind: "newInvestment", source: "page", confidence: "observed",
        label: "採用サイトのリニューアル", from: "自社採用ページの前回比",
    },
    hrPersonChanged: {
        key: "hrPersonChanged", kind: "ownerChanged", source: "page", confidence: "observed",
        label: "採用担当者名の変更", from: "自社採用ページの前回比",
    },
    hrWanted: {
        key: "hrWanted", kind: "thinHrTeam", source: "page", confidence: "observed",
        label: "採用・人事担当の中途募集", from: "自社採用ページ",
    },
    lineFlow: {
        key: "lineFlow", kind: "thinHrTeam", source: "page", confidence: "inferred",
        label: "採用ページのLINE導線", from: "自社採用ページ",
    },
    pageChanged: {
        key: "pageChanged", kind: "movement", source: "page", confidence: "observed",
        label: "採用ページが変わった（内容は未分類）", from: "自社採用ページの前回比",
    },
    atsRenewal: {
        key: "atsRenewal", kind: "renewalWindow", source: "calendar", confidence: "observed",
        label: "競合ATSの更改期が近い", from: "ヒアリング済みの利用中ATS＋暦",
    },
    hrMathThin: {
        key: "hrMathThin", kind: "thinHrTeam", source: "internal", confidence: "inferred",
        label: "採用人数に対して規模が小さい", from: "asumo の従業員数・採用人数",
    },
    // 先回り。**去年の観測を、今年の窓が開く前に呼び戻す**（下の preemptiveHits を参照）。
    autumnLastYear: {
        key: "autumnLastYear", kind: "recruitFailed", source: "calendar", confidence: "observed",
        label: "昨年に秋採用・追加募集をしていた", from: "1年前の自社採用ページの観測", weight: 0.7,
    },
    // ── ここから下は 2026-09-24 追加（poc の intent 層の合流・計画書 R4）──────────
    //  poc の S番号との対応・移さなかったものとその理由は lib/signals/intent-map.ts（写像表は1枚だけ）。
    //  **新しいトリガーは足していない**——どれも既存の9トリガーの「窓が開く理由」で言える。
    //  重みは poc の重みの比（秋採用に当たる poc S2＝28 を autumnHiring の1.0に合わせ、上限1.0）。
    //  観測ごとの確からしさ（定着率62%か88%か等）は重みではなく strength で持つ（SignalHit.strength）。
    shortfallVoice: {
        key: "shortfallVoice", kind: "recruitFailed", source: "page", confidence: "observed",
        label: "採用難・計画未達の自社記載", from: "自社採用ページの本文（否定文は除く）",
    },
    lastYearShortfall: {
        key: "lastYearShortfall", kind: "recruitFailed", source: "media", confidence: "observed",
        label: "昨年度の採用計画が未充足（計画と入社実績の差）",
        from: "求人媒体の掲載（前回観測の募集人数＋若者雇用促進法の開示欄）",
    },
    // 今年度の募集人数が昨年度の実績を上回る＝積み残しの傍証。**増員なのか積み残しなのかは分からない**ので推定。
    planOverActual: {
        key: "planOverActual", kind: "recruitFailed", source: "media", confidence: "inferred",
        label: "今年度の募集人数が昨年度の入社実績を上回る", from: "求人媒体の掲載（募集人数＋開示欄の採用者数）",
    },
    earlyTurnover: {
        key: "earlyTurnover", kind: "recruitFailed", source: "media", confidence: "observed",
        label: "直近入社の定着率が低い（早期離職）", from: "求人媒体の掲載（若者雇用促進法の開示欄）",
    },
    // 入社数が減った——採りきれなかったのか計画を絞ったのかは公開情報では分からない。だから推定。
    hireDowntrend: {
        key: "hireDowntrend", kind: "recruitFailed", source: "media", confidence: "inferred",
        label: "新卒入社数が前年から減った", from: "求人媒体の掲載（開示欄の採用者数）", weight: 0.8,
    },
    faceHeadcountUp: {
        key: "faceHeadcountUp", kind: "planExpanded", source: "media", confidence: "observed",
        label: "募集人数が前の卒年から増えた（卒年面の比較）", from: "求人媒体の卒年面どうしの募集人数",
    },
    payRaise: {
        key: "payRaise", kind: "newInvestment", source: "media", confidence: "observed",
        label: "初任給の引き上げ", from: "求人媒体の初任給欄の前回比",
    },
};
export const SIGNAL_KEYS = Object.keys(SIGNAL_DEFS);
function hit(key, observedAt, evidence, extra = {}) {
    const def = SIGNAL_DEFS[key];
    // 観測ごとの強度があれば、効き目は「定義の重み × 強度」。強度そのものも残す
    // （保存したイベントから読み直すとき、重みは今の定義から・強度は観測から取り直すため）。
    const { strength, ...rest } = extra;
    const s = strength == null || !Number.isFinite(strength) ? null : Math.max(0, Math.min(1, strength));
    return {
        signal: key,
        kind: def.kind,
        confidence: def.confidence,
        weight: (def.weight ?? 1) * (s ?? 1),
        observedAt,
        evidence,
        ...rest,
        ...(s != null ? { strength: s } : {}),
    };
}
/**
 * 判定1件（lib/signals/evidence.ts の Finding）をシグナルにする。
 * **SIGNAL_DEFS に無い判定は載せない**（null）——資金の加点・採用構成・入力の揃わない卒年面の判定は、
 * 判定はしてもインテントの点には入れない（lib/signals/intent-map.ts）。
 */
export function hitFromFinding(f, observedAt, url) {
    if (!SIGNAL_DEFS[f.signal])
        return null;
    return hit(f.signal, observedAt, f.evidence, {
        strength: f.strength,
        quote: f.quote,
        detail: { ...f.detail, level: f.level },
        ...(url ? { url } : {}),
    });
}
/** v2 の観測項目を持っているスナップショットか（古い保存は持っていない）。 */
export function hasV2Fields(e) {
    return !!e && e.mediaGradYear !== undefined && Array.isArray(e.seminarDates);
}
export const EMPTY_EXTRACT = {
    newGrad: false, gradYears: [], autumn: [], yearRound: [], intern: false, media: [], line: false,
    headcount: null, hrPerson: "", hrWanted: false, newBase: false, textLength: 0,
    mediaGradYear: 0, seminarDates: [], midCareerLinks: 0, midCareerPush: false, renewalWord: false, pages: 1,
};
/** 媒体の見分け（リンク先ホスト・本文の表記の両方から拾う）。 */
const MEDIA_PATTERNS = [
    { key: "マイナビ", re: /mynavi|マイナビ/i },
    { key: "リクナビ", re: /rikunabi|リクナビ/i },
    { key: "キャリタス", re: /careertasu|job\.career-tasu|キャリタス/i },
    { key: "あさがくナビ", re: /gakujo|あさがくナビ/i },
    { key: "ONE CAREER", re: /onecareer|ワンキャリア/i },
    { key: "Wantedly", re: /wantedly/i },
    { key: "dodaキャンパス", re: /doda|デューダ/i },
    { key: "type就活", re: /type\.jp|type就活/i },
    { key: "en-japan", re: /en-japan|エン転職/i },
    { key: "Green", re: /green-japan/i },
];
/** **採り切れなかった自白**。ここに入る語だけが満点のトリガーになる。 */
const AUTUMN_RE = /(秋採用|冬採用|追加募集|二次募集|２次募集|第二次募集|欠員募集|再募集|追加選考)/g;
/** 方針の表明。同じ痛点の家族だが弱い（weight 0.45・確認の形でしか言えない）。 */
const YEAR_ROUND_RE = /(通年採用|随時募集|随時受付|エントリー随時)/g;
/* ── 否定・留保の打ち消し（2026-09-24・poc の intent/signals.js から移植）──────────
   それまでは語が本文にあるだけで立てていたので、「二次募集は行っておりません」
   「既卒可 現在、応募受付を停止しています」まで“採り切れなかった自白”として数えていた。
   キーワードの**直後**（26字）に否定・停止があれば打ち消す。直前を見ないのは、
   前の文の無関係な否定（「残業はありません。二次募集を開始しました」）で落とさないため。 */
const NEGATION_RE = /(あり?ません|ございません|行っており?ません|行っていません|実施(?:して)?おり?ません|予定は(?:あり|ござい)ません|受付(?:を)?終了|受付(?:を)?停止|募集(?:を|は)?停止|募集(?:は)?終了|選考(?:を)?終了|締め切り|中止|見送り|未定です)/;
/** 留保。「追加募集は状況により検討します」＝まだ動いていない。落としはしないが強度を半分にする。 */
const HEDGE_RE = /(状況により|場合(?:が)?(?:あり|ござい)ます|検討(?:し(?:ます|ています|中)|する場合)|予定です|可能性(?:が)?(?:あり|ござい)|次第で)/;
const NEG_WINDOW = 26;
/** キーワード近傍の引用（架電でそのまま読める根拠。poc の snippet と同じ幅）。 */
function snippetAt(text, idx, before = 16, after = 44) {
    const from = Math.max(0, idx - before);
    return (from > 0 ? "…" : "") + text.slice(from, idx + after).trim() + "…";
}
/**
 * 語群のうち**否定されていない**出現だけを集める。引用は留保の無い出現を優先して1つ。
 * hedged は「否定されていない出現が1つ以上あり、そのすべてが留保つき」のときだけ true
 * （1か所でも言い切っていれば、それは実施の告知）。
 */
export function affirmedPhrases(text, re) {
    const phrases = new Set();
    let quote = "";
    let quoteHedged = true;
    let anyPlain = false;
    for (const m of text.matchAll(re)) {
        const kw = m[0];
        const i = m.index ?? 0;
        const after = text.slice(i + kw.length, i + kw.length + NEG_WINDOW);
        if (NEGATION_RE.test(after))
            continue;
        const hedged = HEDGE_RE.test(after);
        phrases.add(kw.trim());
        if (!hedged)
            anyPlain = true;
        if (!quote || (quoteHedged && !hedged)) {
            quote = snippetAt(text, i);
            quoteHedged = hedged;
        }
    }
    return { phrases: [...phrases].sort(), quote, hedged: phrases.size > 0 && !anyPlain };
}
const INTERN_RE = /(インターン|インターンシップ|internship|1day仕事体験|仕事体験)/i;
const LINE_RE = /(line\.me|lin\.ee|LINE公式アカウント|LINEで友だち|友だち追加|LINEエントリー|LINEでエントリー)/i;
const NEWBASE_RE = /(新拠点|新工場|新店舗|新オフィス|新事業所|新社屋|新設|開設予定|移転|増床)/;
/** 卒年。「28卒」も「2028年卒」も同じ事実なので、拾ったら "28卒" に揃える
 *  （揃えないと、表記を変えただけのページが毎回「変化した」ことになる）。 */
const GRAD_RE = /(?:20)?(2[5-9]|3[0-9])\s*年?\s*卒/g;
const HR_PERSON_RE = /(?:採用担当|人事担当|採用責任者|人事責任者)[\s:：|/／]*([一-龥ぁ-んァ-ヶA-Za-z]{2,12})/;
const HR_WANTED_RE = /(採用担当|人事担当|人事労務|採用企画|リクルーター|人事アシスタント)[^。\n]{0,24}(募集|求人|採用中|急募|中途採用|キャリア採用)/;
/** 「10名程度」「5〜10名」「若干名」。**「若干名」は数ではない**ので拾わない。 */
const HEADCOUNT_RE = /(?:採用予定|募集人数|採用人数|募集予定|採用予定人数)[^0-9]{0,12}(\d{1,4})\s*(?:〜|～|-)?\s*(\d{1,4})?\s*名/g;
/* ── v2 の観測（2026-08-27 追加）──────────────────────────────
   どれも「1枚のページから確実に読めるか」を手元のキャッシュ214社で実測してから入れている。
   取れなかったもの・誤検知が多かったものは、しきい値を上げるのではなく**入れない**。 */
/** 説明会・セミナーの見出し語。**この語の近くにある日付だけ**を日程として数える。 */
const SEMINAR_RE = /(会社説明会|企業説明会|採用説明会|合同企業説明会|合同説明会|説明会|セミナー|オープンカンパニー|職場見学会)/g;
/**
 * 日程らしさの裏取り。「開催」「予約」等が近くに無い日付は、沿革・ニュースの日付でしかない。
 * これを入れる前は「説明会」の周辺300字の日付を全部拾っていて、実測で19社中の数社が
 * 会社沿革の日付を掴んでいた。**しきい値を上げるのではなく、条件を足して精度を上げる。**
 */
const SEMINAR_NEAR_RE = /(開催|日程|予約|申込|申し込み|受付|エントリー|参加|満席|定員)/;
const SEMINAR_DATE_RE = /(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?/g;
/** 中途の「急に増やした」側。数ではなく**言い方**に出る（急募・増員・積極採用）。 */
const MID_PUSH_RE = /(中途採用|キャリア採用|経験者採用|中途)[^。\n]{0,30}(急募|増員|積極採用|積極的に採用|大量募集|拡大|強化)|(急募|増員|積極採用)[^。\n]{0,20}(中途|キャリア)/;
/** 中途の募集口。リンクの文言で数える（本文の語数だと「中途」の1語で何度も数える）。 */
const MID_LINK_RE = /(中途|キャリア採用|経験者採用)/;
const RENEWAL_WORD_RE = /(リニューアル|サイトを新しく|採用サイトを公開|新しくなりました)/;
/** 媒体URLに入っている卒年。**表記ゆれが無い**ので本文の「27卒」より確実に取れる。 */
const MEDIA_YEAR_PATTERNS = [
    /job\.mynavi\.jp\/(2\d)\//i, // マイナビ … 2桁（/28/）
    /job\.rikunabi\.com\/(2\d{3})\//i, // リクナビ … 4桁（/2027/）
    /job\.career-tasu\.jp\/(2\d{3})\//i, // キャリタス
    /gakujo\.ne\.jp\/(2\d{3})\//i, // あさがくナビ
];
/** 「多数開催している」と呼ぶ日程の数。**仮置き**（実測でアポ率が出るまで事実にしない）。 */
export const SEMINAR_MANY = 3;
/** 前回比で説明会の日程がこれ以上増えたら「増えた」。1件の増減は運用の揺れ。 */
export const SEMINAR_UP_DELTA = 2;
/** 前回比で中途の募集口がこれ以上増えたら「増やした」。 */
export const MIDCAREER_UP_DELTA = 2;
/** 改装を疑う本文量の変化率（±50%）。 */
export const RENEW_TEXT_RATIO = 0.5;
/** 改装の判定に使う最低本文量（これ未満のページは元々ゆらぐので判定しない）。 */
export const RENEW_MIN_TEXT = 500;
/** 説明会の日程（"M/D"）。**説明会の語の近く**にあり、かつ開催・予約等の裏取りがある日付だけ。 */
export function seminarDatesOf(text) {
    const out = new Set();
    SEMINAR_RE.lastIndex = 0;
    let m;
    while ((m = SEMINAR_RE.exec(text))) {
        const w = text.slice(Math.max(0, m.index - 120), m.index + 300);
        if (!SEMINAR_NEAR_RE.test(w))
            continue;
        SEMINAR_DATE_RE.lastIndex = 0;
        let d;
        while ((d = SEMINAR_DATE_RE.exec(w))) {
            const mo = Number(d[1]);
            const da = Number(d[2]);
            if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31)
                out.add(`${mo}/${da}`);
        }
    }
    return [...out].sort();
}
/** 媒体リンクから卒年（2027 = 27卒）。複数あれば**いちばん新しい年**（掲載を切り替えた側）。 */
export function mediaGradYearOf(links) {
    let best = 0;
    for (const l of links) {
        const href = String(l?.href ?? "");
        for (const re of MEDIA_YEAR_PATTERNS) {
            const m = re.exec(href);
            if (!m)
                continue;
            const raw = Number(m[1]);
            const year = raw < 100 ? 2000 + raw : raw;
            // 2020未満・2040超は媒体URLの別の数字を掴んでいる（年ではない）
            if (year >= 2020 && year <= 2040)
                best = Math.max(best, year);
        }
    }
    return best;
}
/** 採用ページのHTMLから、次回と比べられる構造を取り出す。 */
export function extractRecruit(html, linkHosts = [], 
/** ページ内のリンク（文言つき）。媒体の卒年・中途の募集口はここからしか取れない。 */
links = []) {
    // ★ lib/fetchx/extract.ts の toHalfWidth は**電話番号用**で、長音符「ー」をハイフンに潰す。
    //   採用ページの本文に掛けると「インターンシップ」が「インタ-ンシップ」になり、
    //   インターン系のシグナルが黙って1件も出なくなる。ここでは全角数字だけを揃える。
    const text = htmlToText(html).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const hay = `${text} ${linkHosts.join(" ")}`;
    // 否定（「二次募集は行っておりません」）は打ち消す。留保（「状況により検討」）は印を付けて残す。
    const autumnAff = affirmedPhrases(text, AUTUMN_RE);
    const yearRoundAff = affirmedPhrases(text, YEAR_ROUND_RE);
    const autumn = autumnAff.phrases;
    const yearRound = yearRoundAff.phrases;
    // 採用難・計画未達の自社記載。一般論（採用難・人手不足）は持たない（RecruitExtract.shortfallVoice）。
    const voice = findShortfallVoice(text);
    const gradYears = [...new Set([...text.matchAll(GRAD_RE)].map((m) => `${m[1]}卒`))].sort();
    const media = MEDIA_PATTERNS.filter((m) => m.re.test(hay)).map((m) => m.key).sort();
    let headcount = null;
    for (const m of text.matchAll(HEADCOUNT_RE)) {
        // 「5〜10名」は上限を採る（計画の大きさを見たいので、下限に潰すと拡大を見落とす）
        const n = Math.max(Number(m[1] ?? 0), Number(m[2] ?? 0));
        if (Number.isFinite(n) && n > 0 && n < 10000)
            headcount = Math.max(headcount ?? 0, n);
    }
    return {
        newGrad: /(新卒採用|新卒者|新卒|20\d{2}年卒|大学生|大学院生|既卒)/.test(text) || gradYears.length > 0,
        gradYears,
        autumn,
        yearRound,
        intern: INTERN_RE.test(text),
        media,
        line: LINE_RE.test(hay),
        headcount,
        hrPerson: (text.match(HR_PERSON_RE)?.[1] ?? "").trim(),
        hrWanted: HR_WANTED_RE.test(text),
        newBase: NEWBASE_RE.test(text),
        textLength: text.length,
        mediaGradYear: mediaGradYearOf(links),
        seminarDates: seminarDatesOf(text),
        midCareerLinks: links.filter((l) => MID_LINK_RE.test(String(l?.text ?? ""))).length,
        midCareerPush: MID_PUSH_RE.test(text),
        renewalWord: RENEWAL_WORD_RE.test(text),
        pages: 1,
        // 以下は「あるときだけ」持つ（無い会社の保存を太らせない・古い保存と形を揃える）
        ...(autumnAff.quote ? { autumnQuote: autumnAff.quote } : {}),
        ...(autumnAff.hedged ? { autumnHedged: true } : {}),
        ...(yearRoundAff.quote ? { yearRoundQuote: yearRoundAff.quote } : {}),
        ...(voice && voice.detail.strong
            ? { shortfallVoice: { quote: voice.quote, evidence: voice.evidence, strength: voice.strength, level: voice.level } }
            : {}),
    };
}
/**
 * 2枚ぶんの抽出を合成する（採用トップ＋募集要項などの2枚目）。
 *
 * ── 足すもの・足さないもの ─────────────────────────────
 * 集合（卒年・秋採用・媒体）は**和**を取る。どちらのページに書いてあっても事実は事実。
 * 一方、**数え上げは足さない**——中途の募集口はグローバルナビにも載っているので、
 * 2枚ぶんを足すと同じリンクを二度数えて「増えた」ことになる。大きいほうを採る。
 * 本文量だけは合計する（2枚読んだぶん増えるのは当然で、これは改装の判定に
 * 「3つのうち2つ」を課している理由でもある——枚数が変わっただけで改装にはならない）。
 */
export function mergeExtract(a, b) {
    const uniq = (x, y) => [...new Set([...(x ?? []), ...(y ?? [])])].sort();
    return {
        newGrad: a.newGrad || b.newGrad,
        gradYears: uniq(a.gradYears, b.gradYears),
        autumn: uniq(a.autumn, b.autumn),
        yearRound: uniq(a.yearRound, b.yearRound),
        intern: a.intern || b.intern,
        media: uniq(a.media, b.media),
        line: a.line || b.line,
        headcount: a.headcount == null && b.headcount == null ? null : Math.max(a.headcount ?? 0, b.headcount ?? 0),
        // 担当者名は**主ページを優先**する（2枚目は「お問い合わせ先」の別人であることが多い）
        hrPerson: a.hrPerson || b.hrPerson,
        hrWanted: a.hrWanted || b.hrWanted,
        newBase: a.newBase || b.newBase,
        textLength: (a.textLength ?? 0) + (b.textLength ?? 0),
        mediaGradYear: Math.max(a.mediaGradYear ?? 0, b.mediaGradYear ?? 0),
        seminarDates: uniq(a.seminarDates, b.seminarDates),
        midCareerLinks: Math.max(a.midCareerLinks ?? 0, b.midCareerLinks ?? 0),
        midCareerPush: !!a.midCareerPush || !!b.midCareerPush,
        renewalWord: !!a.renewalWord || !!b.renewalWord,
        pages: (a.pages ?? 1) + (b.pages ?? 1),
        ...mergeQuotes(a, b),
    };
}
/**
 * 引用・留保・採用難の記載の合成。引用は**主ページを優先**（担当者名と同じ理由）。
 * 留保は「秋採用の記載があるページがすべて留保つき」のときだけ残す——片方のページで
 * 言い切っていれば、それは実施の告知。
 */
function mergeQuotes(a, b) {
    const out = {};
    const autumnQuote = a.autumnQuote || b.autumnQuote;
    if (autumnQuote)
        out.autumnQuote = autumnQuote;
    const hedges = [a, b].filter((x) => (x.autumn ?? []).length).map((x) => !!x.autumnHedged);
    if (hedges.length && hedges.every(Boolean))
        out.autumnHedged = true;
    const yearRoundQuote = a.yearRoundQuote || b.yearRoundQuote;
    if (yearRoundQuote)
        out.yearRoundQuote = yearRoundQuote;
    const voice = a.shortfallVoice ?? b.shortfallVoice;
    if (voice)
        out.shortfallVoice = voice;
    return out;
}
/**
 * 差分の指紋。**本文まるごとのハッシュは使わない**——日付・アクセス数・CSRFトークン・
 * 「本日の閲覧者」のような毎回変わる断片で全社が毎回「変化した」になり、差分が意味を失う。
 * 意味のある項目だけを並べて指紋にする。
 */
export function extractFingerprint(e) {
    return `v2|${JSON.stringify([
        fingerprintV1(e),
        e.mediaGradYear ?? 0,
        (e.seminarDates ?? []).length,
        e.midCareerLinks ?? 0,
        e.midCareerPush ? 1 : 0,
    ])}`;
}
/**
 * v1（2026-08-20 時点）の指紋。**捨てない**——観測項目を増やした回に、全社の指紋が
 * 一斉に変わる。そのまま「変わった」として扱うと、初回だけ全社がホットになるのと同じ壊れ方をする
 * （中身は1文字も変わっていないのに、こちらが見る項目を増やしただけ）。
 * 差分の判定は「前回が v1 なら v1 どうしで比べる」に落として、次の巡回で静かに作り直す。
 */
export function fingerprintV1(e) {
    return JSON.stringify([
        e.newGrad ? 1 : 0,
        e.gradYears,
        e.autumn,
        e.yearRound,
        e.intern ? 1 : 0,
        e.media,
        e.line ? 1 : 0,
        e.headcount,
        e.hrPerson,
        e.hrWanted ? 1 : 0,
        e.newBase ? 1 : 0,
    ]);
}
/**
 * 前回と今回を比べてシグナルを起こす。
 *
 * ── 「出現」と「掲載中」を分ける ────────────────────────────
 * 秋採用は**出来事ではなく状態**なので、前回にも今回にもあれば「掲載中」として起こす
 * （観測日は今回の日付＝ページに載っている限り鮮度が保たれ、下ろされた瞬間から腐り始める）。
 * 一方、媒体・インターン・人数・担当者名は**増えた／変わったことに意味がある**ので、
 * 前回との差でだけ起こす（前回が無い＝初回観測では起こさない。初回に全部を「変化」と
 * 呼ぶと、初回だけ全社がホットになる）。
 */
export function diffRecruit({ prev, next, observedAt, url, prevUrl }) {
    const out = [];
    const at = observedAt;
    const first = prev == null;
    /**
     * 前回の保存が v2 の観測項目を持っているか。**持っていない回は v2 の差分を一切起こさない。**
     * undefined を 0 と読むと、観測項目を増やした次の巡回で全社が「説明会が増えた」「中途を増やした」
     * になる——こちらが見る項目を増やしただけで、相手は何もしていない。1周ぶん黙って作り直す。
     */
    const v2 = !first && hasV2Fields(prev);
    /**
     * 前回と今回で**読んだ枚数が同じか**。違うなら「数が増えた」系の差分は起こさない
     * （増えたのは相手の募集ではなく、こちらが読んだページ）。状態の判定（多数開催している・
     * 急募で掲載している）は枚数に関係なく成り立つので、そちらは止めない。
     */
    const samePages = v2 && (prev.pages ?? 1) === (next.pages ?? 1);
    // ── T1 前年の採用が失敗した（掲載されている限り継続して効く） ──
    if (next.autumn.length) {
        const appeared = !first && !prev.autumn.length;
        out.push(hit("autumnHiring", at, `${next.autumn.join("・")}${appeared ? "を新たに掲載" : "を掲載"}`, {
            url,
            detail: {
                phrases: next.autumn.join("・"),
                appeared: appeared ? 1 : 0,
                ...(next.autumnHedged ? { hedged: 1 } : {}),
            },
            ...(next.autumnQuote ? { quote: next.autumnQuote } : {}),
            // 「状況により検討します」＝まだ動いていない。落とさず強度を半分に（poc と同じ）。
            ...(next.autumnHedged ? { strength: 0.5 } : {}),
        }));
    }
    else if (next.yearRound.length) {
        // 自白（秋採用）があるならそちらが主。両方は立てない（同じ話を二重に数えない）。
        out.push(hit("yearRoundHiring", at, `${next.yearRound.join("・")}をされている`, {
            url,
            detail: { phrases: next.yearRound.join("・") },
            ...(next.yearRoundQuote ? { quote: next.yearRoundQuote } : {}),
        }));
    }
    // 採用難・計画未達の自社記載。秋採用と同じく**状態**なので、載っている限り毎回起こす。
    // 秋採用と同じ窓（recruitFailed）だが別の事実なので両方立てる（合算はしない＝intentScore が
    // 最強の1件を主にし、2件目は逓減でしか足さない）。
    if (next.shortfallVoice) {
        const v = next.shortfallVoice;
        out.push(hit("shortfallVoice", at, v.evidence, {
            url,
            quote: v.quote,
            strength: v.strength,
            detail: { level: v.level },
        }));
    }
    // ── T3 採用計画が急拡大した ──
    if (!first && next.headcount != null && prev.headcount != null && next.headcount > prev.headcount) {
        out.push(hit("headcountUp", at, `募集人数の記載が${prev.headcount}名から${next.headcount}名に増えている`, {
            url,
            detail: { from: prev.headcount, to: next.headcount },
        }));
    }
    if (!first && next.newBase && !prev.newBase) {
        out.push(hit("newBase", at, "採用ページに新拠点・新店舗の記載が出ている", { url }));
    }
    // ── T4 採用に新規投資した直後 ──
    if (!first) {
        const added = next.media.filter((m) => !prev.media.includes(m));
        if (added.length) {
            out.push(hit("mediaAdded", at, `${added.join("・")}への出稿`, { url, detail: { media: added.join("・") } }));
        }
        if (next.intern && !prev.intern) {
            out.push(hit("internAdded", at, "インターンシップ", { url }));
        }
    }
    // ── T2 採用担当者が新任・異動した ──
    if (!first && next.hrPerson && prev.hrPerson && next.hrPerson !== prev.hrPerson) {
        out.push(hit("hrPersonChanged", at, `採用ページの担当者名が${prev.hrPerson}から${next.hrPerson}に変わっている`, {
            url,
            detail: { previous: prev.hrPerson, current: next.hrPerson },
        }));
    }
    // ── T6 人事が薄い（ページから読める分） ──
    if (next.hrWanted) {
        out.push(hit("hrWanted", at, "採用ページで採用・人事のご担当を中途募集されている", { url }));
    }
    if (next.line) {
        // MOCHICA はまさに LINE×新卒採用。導線があるなら公式LINEを人手で回している可能性が高い＝ど真ん中。
        // ただし**客先に書けるのはページに見えた事実だけ**（導線がある）。「手で運用されている」は
        // こちらの推測で、11-11 の一斉DMでは「…手で運用されているのを確認しております」と断定していた。
        out.push(hit("lineFlow", at, LINE_FLOW_EVIDENCE, { url }));
    }
    // ── T4 新しい卒年の採用を開始した ──
    // **媒体リンクの卒年が主**（本文の「27卒」表記は実測で8%しか無い）。媒体を持たない企業だけ
    // 本文の表記を見る。どちらも「前回にも観測できていた」ときしか比べない（前回0＝読めなかった、
    // であって「掲載していなかった」ではない）。
    if (v2) {
        const prevYear = prev.mediaGradYear ?? 0;
        const nextYear = next.mediaGradYear ?? 0;
        if (prevYear > 0 && nextYear > prevYear) {
            out.push(hit("cycleOpened", at, `媒体の掲載が${prevYear - 2000}卒から${nextYear - 2000}卒に切り替わっている`, {
                url,
                detail: { from: prevYear, to: nextYear, gradYear: `${nextYear - 2000}卒` },
            }));
        }
        else {
            const added = next.gradYears.filter((y) => !prev.gradYears.includes(y)).sort();
            const newest = added.length ? added[added.length - 1] : "";
            if (newest) {
                out.push(hit("cycleOpened", at, `採用ページに${newest}の記載が新しく出ている`, {
                    url,
                    detail: { gradYear: newest },
                }));
            }
        }
    }
    // ── T3 採用計画が急拡大した（説明会の量）──
    // 「増えた」と「多数出ている」は同じ話なので**両方は立てない**（同じ事実を二度数えない）。
    const seminars = next.seminarDates ?? [];
    const prevSeminars = v2 ? (prev.seminarDates ?? []).length : 0;
    if (samePages && seminars.length - prevSeminars >= SEMINAR_UP_DELTA) {
        out.push(hit("seminarUp", at, `説明会の日程が${prevSeminars}件から${seminars.length}件に増えている`, {
            url,
            detail: { from: prevSeminars, to: seminars.length, dates: seminars.slice(0, 6).join("・") },
        }));
    }
    else if (seminars.length >= SEMINAR_MANY) {
        out.push(hit("seminarMany", at, `説明会の日程を${seminars.length}件（${seminars.slice(0, 3).join("・")}…）出されている`, {
            url,
            detail: { count: seminars.length, dates: seminars.slice(0, 6).join("・") },
        }));
    }
    // ── T3 採用計画が急拡大した（中途）──
    // 「急に増やした」は数ではなく**言い方**に出る。数の増加は前回比でしか分からない。
    if (next.midCareerPush) {
        out.push(hit("midCareerPush", at, "中途採用を急募・増員の形で掲載されている", { url }));
    }
    else if (samePages && (next.midCareerLinks ?? 0) - (prev.midCareerLinks ?? 0) >= MIDCAREER_UP_DELTA) {
        out.push(hit("midCareerUp", at, `中途採用の募集口が${prev.midCareerLinks}件から${next.midCareerLinks}件に増えている`, {
            url,
            detail: { from: prev.midCareerLinks, to: next.midCareerLinks },
        }));
    }
    // ── T5 採用に新規投資した直後（サイトの改装）──
    // **1つの根拠では立てない**。本文量はページ内のニュース欄だけでも揺れるし、URLは
    // CMS の移行でも変わる。3つのうち2つ以上が同時に成り立ったときだけ「改装」と呼ぶ。
    if (v2) {
        const prevLen = prev.textLength ?? 0;
        const nextLen = next.textLength ?? 0;
        const bulk = samePages && // 枚数が違えば本文量は当然変わる。改装の根拠にならない
            prevLen >= RENEW_MIN_TEXT &&
            nextLen >= RENEW_MIN_TEXT &&
            Math.abs(nextLen - prevLen) / Math.max(prevLen, nextLen) >= RENEW_TEXT_RATIO;
        const moved = !!prevUrl && !!url && prevUrl !== url;
        const said = !!next.renewalWord && !prev.renewalWord;
        const votes = [bulk, moved, said].filter(Boolean).length;
        if (votes >= 2) {
            const why = [
                said ? "「リニューアル」の記載" : "",
                moved ? "採用ページのURLの変更" : "",
                bulk ? `本文量の変化（${prevLen}→${nextLen}字）` : "",
            ].filter(Boolean);
            out.push(hit("siteRenewed", at, `採用ページを作り直されている（${why.join("・")}）`, {
                url,
                detail: { previousUrl: prevUrl ?? "", textFrom: prevLen, textTo: nextLen },
            }));
        }
    }
    // ── 分類できないが変わった ──
    // 上のどれにも当たらず、指紋が変わったときだけ。「変化は変化」だが理由が言えないので弱い。
    // ★ 前回が v1 の保存なら **v1 どうしで比べる**。v2 の指紋と比べると、観測項目を増やした
    //   その回だけ全社が「変わった」になる（相手は何もしていないのに）。
    if (!first && out.length === 0) {
        const changed = v2
            ? extractFingerprint(prev) !== extractFingerprint(next)
            : fingerprintV1(prev) !== fingerprintV1(next);
        if (changed)
            out.push(hit("pageChanged", at, "採用ページの内容が前回から変わっている", { url }));
    }
    return out;
}
/* ============================ 暦・構造からのシグナル ============================ */
/**
 * ATS更改期の逆算。
 *
 * 新卒ATSの更改は年度切替（4〜6月）に集中する。だから断りの「今は考えてない」の**“今は”は本当**で、
 * 12月に何を言っても通らない。**2か月前（2〜4月）に触る**ためのシグナルなので、
 * 競合ATSを使っていると分かっている企業にだけ、その時期だけ立てる。
 * ATSが分からない企業に立てると、ただの季節加点になって全社が同時にホットになる。
 */
export const ATS_RENEWAL_MONTHS = [2, 3, 4];
export function atsRenewalSignal(atsName, now, observedAt) {
    const name = String(atsName ?? "").trim();
    if (!name || /無し|なし|未導入|無|none/i.test(name))
        return null;
    if (!ATS_RENEWAL_MONTHS.includes(now.getMonth() + 1))
        return null;
    return hit("atsRenewal", observedAt ?? now.toISOString(), name, { detail: { ats: name } });
}
/**
 * 「人事が薄いのに採用人数が多い」の算数。
 *
 * ★ 人事部の**人数そのものは asumo に無い**（ヒアリング項目にも無い）。ここは代理でしかないので
 *   confidence は必ず inferred で、トークも確認の形になる。人数を聞けたら本物に差し替える。
 *   代理の条件: 年間採用人数が多い（≥HIRE_MIN）のに従業員規模が小さく（≤EMP_MAX）、
 *   競合ATSが入っていない（＝人手で回しているはず）。
 */
export const HR_THIN_HIRE_MIN = 10;
export const HR_THIN_EMP_MAX = 400;
export function hrThinSignal(v, now, observedAt) {
    if (v.hasRivalAts)
        return null;
    if (v.hire == null || v.employees == null)
        return null;
    if (v.hire < HR_THIN_HIRE_MIN || v.employees > HR_THIN_EMP_MAX)
        return null;
    return hit("hrMathThin", observedAt ?? now.toISOString(), `従業員${v.employees}名の規模で年間${v.hire}名を採用されている`, { detail: { hire: v.hire, employees: v.employees } });
}
/* ============================ ICP採点への受け渡し ============================ */
/**
 * ICP適合（lib/icp）の「タイミング」次元へ渡すフラグ。
 *
 * ★ **採点コア(lib/icp/mochica-fit.js)は編集禁止**なので、コアが既に読んでいる入力キー
 *   （出稿増・採用ページ更新）に載せる形でしか渡せない。ここで気をつけるのは、
 *   コアが出す**理由の文言と実際の観測を食い違わせない**こと。たとえば「秋採用の掲載」を
 *   コアの `辞退シグナル` に載せると +点はするが、架電カードに「辞退発生直後=最刺さり」と
 *   いう**観測していない事実**が表示される。点のために嘘の根拠を出したら、以後こちらの
 *   出す根拠が全部信用されなくなるので、文言が合うキーにしか載せない。
 *   （どちらのキーも理由は「直近の採用アクション検知」で、観測と一致する。）
 *
 * インテントの本体はここではない。ICP適合の中でタイミングは重み0.10しかなく、これに
 * 埋め込むと「点が高いのは良い企業だからか、今動いているからか」が分けられなくなる。
 * 窓の開閉は別軸（IntentSummary）で持ち、ここは2つの軸が矛盾しないための最小限の連絡。
 */
export function icpTimingFlags(hits, now) {
    let recruitAction = false;
    let postingUp = false;
    for (const h of hits) {
        const def = SIGNAL_DEFS[h.signal];
        if (!def || def.source !== "page")
            continue;
        if (freshness(h, now) <= 0)
            continue; // 期限切れの観測は「直近」ではない
        recruitAction = true;
        if (h.signal === "mediaAdded" || h.signal === "headcountUp")
            postingUp = true;
    }
    return { recruitAction, postingUp };
}
/* ============================ 先回り（窓が開く前に軒先に立つ） ============================ */
/**
 * 「今、窓が開いている企業」は競合も全員追っている（インテントデータの世界は消耗戦になる）。
 * 本当の勝ち筋は**まだ検討していないが、数か月後に検討せざるを得なくなる企業**に先回りすること——
 * 26卒で秋採用した企業に、27卒の母集団形成が始まる前に触っておく、という当て方。
 *
 * ここが素の減衰では表現できない。半減期150日で素直に腐らせると、去年10月の秋採用は
 * 今年8月には25点まで落ちて「静か」に沈む。**痛点は消えていないのに、記録だけが冷める**。
 * 一方で減衰を止めると、今度は一度検知した企業が永久に上位へ居座る。
 *
 * だから減衰はそのままにして、**周年で呼び戻す**。前年の同じ痛点の観測（240〜430日前）を持つ企業を、
 * 翌年の母集団形成が始まる前（5〜8月）にだけ引き上げる。呼び戻したぶんは観測日を「今」にするので、
 * 窓の時期を過ぎればまた静かに戻る。
 *
 * 重みは 0.7。今まさに秋採用を掲載している企業（1.0）より弱いのは当然で、
 * こちらは「去年そうだった」という話でしかないため。ただし**根拠は実観測**なので断定してよい。
 */
export const PREEMPT_MONTHS = [5, 6, 7, 8];
export const PREEMPT_MIN_DAYS = 240;
export const PREEMPT_MAX_DAYS = 430;
const PREEMPT_FROM = new Set(["autumnHiring", "yearRoundHiring"]);
function ageDays(observedAt, now) {
    const t = Date.parse(String(observedAt ?? "").replace(/\//g, "-"));
    if (Number.isNaN(t))
        return null;
    return (now.getTime() - t) / 86400000;
}
/**
 * 観測済みシグナルから先回りぶんを作り、**元になった観測は取り除いて**返す
 * （同じ事実を「去年の話」と「呼び戻し」の2件として数えない）。
 */
export function applyPreemptive(observed, now) {
    if (!PREEMPT_MONTHS.includes(now.getMonth() + 1))
        return observed;
    const out = [];
    let revived = false;
    for (const h of observed) {
        const age = PREEMPT_FROM.has(h.signal) ? ageDays(h.observedAt, now) : null;
        if (age != null && age >= PREEMPT_MIN_DAYS && age <= PREEMPT_MAX_DAYS) {
            const when = new Date(Date.parse(h.observedAt));
            out.push(hit("autumnLastYear", now.toISOString(), `昨年${when.getMonth() + 1}月に${h.evidence}`, {
                url: h.url,
                detail: { originalSignal: h.signal, observedAt: h.observedAt },
            }));
            revived = true;
            continue;
        }
        out.push(h);
    }
    return revived ? out : observed;
}

/* ============================ 採用難・計画未達の自社記載（ASUMO lib/signals/failure.ts・evidence.ts から必要な分だけ） ============================ */
function finding(signal, v) {
    const s = Math.max(0, Math.min(1, Number.isFinite(v.strength) ? v.strength : 0));
    return { signal, strength: Math.round(s * 100) / 100, level: v.level, quote: String(v.quote ?? "").slice(0, 300), evidence: v.evidence, detail: v.detail ?? {} };
}
const VOICE_STRONG = [
    "採用目標に届か", "採用計画に届か", "計画未達", "予定人数に満たな", "募集人数に達しな",
    "充足できな", "充足しなかった", "充足率", "採用計画を見直", "母集団形成に苦戦", "母集団が集まら",
    "応募が集まら", "採用に苦戦", "人材確保に苦戦", "採用が思うように", "欠員補充", "欠員募集",
    "内定辞退が増", "内定辞退が続", "内定辞退率",
];
const VOICE_MED = ["採用難", "人手不足", "人材不足", "採用競争の激化", "応募数の減少", "母集団の減少"];
const VOICE_NEG = /(あり?ません|ござい?ません|解消|解決しました|改善しました|課題では)/;
const VOICE_CONTEXT = /新卒|学生|内定|採用|募集/;
const LAST_YEAR = /(昨年度|前年度|昨年|前年|今年度|20\d{2}年度)/;
/**
 * 1本の文面から「採用がうまくいっていない」という自己申告を探す（最初に当たった1文）。
 * 文単位で見る——別の文のキーワードをつなげて企業の課題を作らない。
 * detail.strong=1 が「未充足そのものの記載」、0 が「採用難の一般論」（一般論はトークの根拠にしない）。
 */
export function findShortfallVoice(raw) {
    const text = String(raw ?? "");
    if (!text) return null;
    for (const sentence of text.normalize("NFKC").split(/[。！？\n]+/).map((x) => x.trim()).filter(Boolean)) {
        if (sentence.length > 200 || !VOICE_CONTEXT.test(sentence) || VOICE_NEG.test(sentence)) continue;
        const strong = VOICE_STRONG.find((k) => sentence.includes(k));
        const med = strong ? undefined : VOICE_MED.find((k) => sentence.includes(k));
        if (!strong && !med) continue;
        const lastYear = LAST_YEAR.test(sentence);
        const strength = strong ? (lastYear ? 0.95 : 0.75) : lastYear ? 0.5 : 0.35;
        return finding("shortfallVoice", {
            strength,
            level: strong ? (lastYear ? "確定(昨年度の未充足を自社で記載)" : "強(採用の未充足を自社で記載)") : "中(採用難の一般的な記載)",
            quote: `「${sentence.slice(0, 120)}」`,
            evidence: `「${sentence.slice(0, 60)}」と書かれている`,
            detail: { keyword: (strong ?? med), strong: strong ? 1 : 0, lastYear: lastYear ? 1 : 0 },
        });
    }
    return null;
}
