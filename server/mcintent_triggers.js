// MOCHICALL のインテント：トリガー・鮮度・点数・帯（ASUMO lib/signals/triggers.ts の移植。2026-11-30 福井さん「インテントを ASUMO の URL を使わず、ASUMO の実装を SHOBO に移して」）
// 中身は ASUMO と同じ（型を外しただけ）。点・帯・言葉をそろえるため、ここだけ直さない。直すときは ASUMO と両方を直す

/**
 * インテント（＝「今、窓が開いているか」）の語彙・強度・鮮度減衰・トーク燃料。純関数だけを置く。
 *
 * ── なぜ ICP適合とは別の軸なのか ────────────────────────────────
 * ICP適合（lib/icp）は「**誰が良い客か**」を静的な属性（規模・業種・採用人数）で採点する。
 * これは正しく効くが、**「今その会社が動いているか」には一切答えない**。企業は常時検討モードでは
 * なく、トリガーイベントの後の数週間〜数か月だけ意思決定の窓が開く。それ以外の期間は、どれだけ
 * 良い企業でも「今は考えていない」が正直な回答になる。属性でいくら絞っても、窓の開閉は当たらない。
 *
 * だからここは **別軸**として持つ。掛け算にも足し算にもしない（ICP に混ぜ込むと、
 * 「点が高いのは良い企業だからか、今動いているからか」が二度と分けられなくなる）。
 *   ICP適合   … 誰に売れるか（静的・年単位で動かない）
 *   インテント … いつ話が通るか（動的・数週間で腐る）
 * 画面は2軸で出し、リストの並べ方（どちらを主キーにするか）は担当者が選ぶ。
 *
 * ── 鮮度は必ず減衰させる ──────────────────────────────────
 * シグナルは腐る。3か月前の資金調達はもうニュースではないし、去年の秋採用は今年の話ではない。
 * 減衰を入れないと、一度検知した企業が永久に上位へ居座り、リストが「古いニュースの博物館」になる。
 * トリガーごとに半減期を持たせ、経過日数で必ず割り引く（freshness）。
 *
 * ── ただし構造シグナルは腐らせない ─────────────────────────────
 * 「人事2名で採用20名」のような**構造的欠陥**は出来事ではなく状態なので腐らない。暦（ATS更改期）も
 * 毎年同じ時期に戻ってくる。この2種類は halfLifeDays=0 として減衰から外す。出来事と状態を同じ
 * 減衰に掛けると、どちらかが必ず嘘になる。
 */
/* ============================ トリガー（窓が開く理由） ============================ */
/** トリガーの種類。順序＝MOCHICA 文脈での優先度（1が最強）。 */
export const TRIGGER_KINDS = [
    "recruitFailed", // 1 前年の採用が失敗した
    "ownerChanged", // 2 採用担当者が新任・異動した
    "planExpanded", // 3 採用計画が急拡大した
    "cycleStarted", // 4 新しい卒年の採用を開始した
    "newInvestment", // 5 採用に新規投資した直後
    "renewalWindow", // 6 既存ツールの契約更新期が近い
    "thinHrTeam", // 7 人事が薄いのに採用人数が多い
    "toolFriendly", // 8 他SaaS・補助金を入れている
    "movement", // − 分類できないが「変わった」
];
/**
 * トリガー定義。
 *
 * ★ **強度と半減期は仮置きの初期値**である。実測（トリガー別のアポ率）が溜まったら差し替える
 *   前提で、決め打ちの数字を「事実」として画面に出さないこと。効果検証の入口は
 *   docs/インテントシグナル_リスト設計_20260820.md §7。
 */
export const TRIGGERS = {
    recruitFailed: {
        kind: "recruitFailed",
        rank: 1,
        stars: 3,
        label: "前年の採用が失敗した",
        why: "秋採用・追加募集＝春に採り切れなかったという自白。母集団ではなく歩留まりが痛点として顕在化している。" +
            "「母集団が足りない」企業は媒体を買い、「歩留まりが悪い」企業が MOCHICA を買う。ここの見極めがリストの生命線。",
        base: 100,
        halfLifeDays: 150,
        expireDays: 400,
    },
    ownerChanged: {
        kind: "ownerChanged",
        rank: 2,
        stars: 3,
        label: "採用担当者が新任・異動した",
        why: "新任は前任のやり方を否定して自分の実績を作りたい。着任3〜6か月がゴールデンタイム。",
        base: 94,
        halfLifeDays: 120,
        expireDays: 300,
    },
    planExpanded: {
        kind: "planExpanded",
        rank: 3,
        stars: 3,
        label: "採用計画が急拡大した",
        why: "募集人数の増加・新拠点。既存の人力運用が物理的に壊れるので、入れざるを得なくなる。",
        base: 92,
        halfLifeDays: 120,
        expireDays: 400,
    },
    /**
     * 新しい卒年の採用を開始した。
     *
     * ★ **これは「動いた」ではなく「これから動く」のシグナル**である。他のトリガーが
     *   「もう困っている企業」を指すのに対し、ここは**まだ困っていないが、これから必ず
     *   忙しくなる企業**を指す。窓が開いている企業は競合も全員追っているので、本当に効くのは
     *   母集団形成が始まる前に軒先へ立つこの当て方（applyPreemptive と同じ思想）。
     *   だから強度は planExpanded より少し下、しかし newInvestment より上に置く。
     */
    cycleStarted: {
        kind: "cycleStarted",
        rank: 4,
        stars: 3,
        label: "新しい卒年の採用を開始した",
        why: "卒年が切り替わった直後は、媒体・ツール・スケジュールを一度に決め直す。ここを過ぎると" +
            "「今年はもう決めてしまった」になり、次の窓は1年後になる。逆に言えば、開始直後の数か月だけ" +
            "は前年と違うやり方を検討する余地がある。",
        base: 88,
        halfLifeDays: 100,
        expireDays: 300,
    },
    newInvestment: {
        kind: "newInvestment",
        rank: 5,
        stars: 2,
        label: "採用に新規投資した直後",
        why: "新しい媒体への出稿・インターン新設＝予算の蛇口がもう開いている証拠。稟議の前例がある。",
        base: 78,
        halfLifeDays: 90,
        expireDays: 270,
    },
    renewalWindow: {
        kind: "renewalWindow",
        rank: 6,
        stars: 2,
        label: "既存ツールの契約更新期が近い",
        why: "新卒ATSの更改は年度切替（4〜6月）に集中する。だから「今は考えてない」の“今は”は本当。逆算して2か月前に触る。",
        base: 74,
        halfLifeDays: 0, // 暦。毎年戻ってくるので腐らせない
        expireDays: 0,
    },
    thinHrTeam: {
        kind: "thinHrTeam",
        rank: 7,
        stars: 2,
        label: "人事が薄いのに採用人数が多い",
        why: "手が回らない構造的欠陥。感情ではなく算数で困っている（＝説得ではなく計算を見せれば通る）。",
        // ★ しきい値(INTENT_OPEN=70)を**わざと下回らせている**。構造は「窓が開いた」ではなく
        //   「ずっとそうである」で、それ単独を『窓が開いている』と呼ぶと言葉が意味を失う。
        //   実データでも、これを70にした瞬間に55社が一斉に『窓が開いている』になった
        //   （＝出来事を1つも観測していない企業が、最上位の帯を埋めた）。
        //   出来事（秋採用・媒体追加）と重なったときだけ窓が開く、という扱いが正しい。
        base: 62,
        halfLifeDays: 0, // 構造。出来事ではないので腐らない
        expireDays: 0,
    },
    toolFriendly: {
        kind: "toolFriendly",
        rank: 8,
        stars: 1,
        label: "他SaaS・補助金を入れている",
        why: "「新しいものを入れる」ことへの組織的アレルギーが低い。文化スクリーニングにしかならないので単独では弱い。",
        base: 52,
        halfLifeDays: 0,
        expireDays: 0,
    },
    movement: {
        kind: "movement",
        rank: 9,
        stars: 1,
        label: "採用まわりが動いた（内容は未分類）",
        why: "7トリガーのどれにも分類できないが、採用ページが前回と変わった。変化した企業＝何かが動いている企業で、" +
            "属性より正直な代理変数。ただし**理由が言えない**ので、これだけでは強気に入らない。",
        base: 48,
        halfLifeDays: 45,
        expireDays: 120,
    },
};
/** 優先度順のトリガー一覧（画面の凡例・絞り込みの選択肢）。 */
export const TRIGGER_LIST = Object.values(TRIGGERS).sort((a, b) => a.rank - b.rank);
export function triggerLabel(kind) {
    return TRIGGERS[kind]?.label ?? kind;
}
export function isTriggerKind(v) {
    return Object.prototype.hasOwnProperty.call(TRIGGERS, v);
}
/* ============================ 鮮度減衰 ============================ */
export function daysBetween(observedAt, now) {
    const t = Date.parse(String(observedAt ?? "").replace(/\//g, "-"));
    if (Number.isNaN(t))
        return null;
    return Math.max(0, (now.getTime() - t) / 86400000);
}
/**
 * 鮮度係数（0..1）。半減期0＝腐らない（常に1）。
 * 期限切れ（expireDays 超過）は 0 ——「もう誰も覚えていない出来事」を根拠に電話させない。
 */
export function freshness(hit, now) {
    const def = TRIGGERS[hit.kind];
    if (!def)
        return 0;
    if (def.halfLifeDays <= 0)
        return 1;
    const d = daysBetween(hit.observedAt, now);
    if (d == null)
        return 0;
    if (def.expireDays > 0 && d > def.expireDays)
        return 0;
    return Math.pow(0.5, d / def.halfLifeDays);
}
/** 鮮度の言葉。日数だけでは「それは熱いのか」が伝わらない。 */
export function freshnessLabel(hit, now) {
    const def = TRIGGERS[hit.kind];
    if (def && def.halfLifeDays <= 0)
        return "継続";
    const d = daysBetween(hit.observedAt, now);
    if (d == null)
        return "";
    const n = Math.floor(d);
    if (n <= 30)
        return `${n}日前（ホット）`;
    if (n <= 90)
        return `${n}日前`;
    return `${Math.floor(n / 30)}か月前（冷めかけ）`;
}
export const INTENT_BANDS = ["窓が開いている", "予兆あり", "静か"];
/** 帯のしきい値。env で動かさない（画面・保存・操作ログで同じ言葉を使うため）。 */
export const INTENT_OPEN = 70;
export const INTENT_WARM = 40;
export function intentBand(score) {
    if (score >= INTENT_OPEN)
        return "窓が開いている";
    if (score >= INTENT_WARM)
        return "予兆あり";
    return "静か";
}
/** 減衰後の寄与が大きい順に並べる（同点はトリガー優先度）。 */
export function rankHits(hits, now) {
    return hits
        .map((hit) => ({
        hit,
        value: (TRIGGERS[hit.kind]?.base ?? 0) * freshness(hit, now) * (hit.weight ?? 1),
    }))
        .filter((h) => h.value > 0)
        .sort((a, b) => b.value - a.value || (TRIGGERS[a.hit.kind]?.rank ?? 99) - (TRIGGERS[b.hit.kind]?.rank ?? 99));
}
/**
 * インテントスコア（0-100）。
 *
 * **合算しない。** 弱いシグナルを10個集めた企業が、秋採用1件の企業を追い抜くのは間違い
 * （窓を開けるのは出来事1つであって、その数ではない）。最強の1件を主とし、2件目以降は
 * 逓減する補正としてだけ足す（重なり＝確からしさの補強、という意味づけ）。
 */
export function intentScore(hits, now) {
    const ranked = rankHits(hits, now);
    if (!ranked.length)
        return 0;
    let score = ranked[0].value;
    for (let i = 1; i < ranked.length; i++)
        score += ranked[i].value * (i === 1 ? 0.25 : 0.1);
    return Math.max(0, Math.min(100, Math.round(score)));
}
/** 一番効いているシグナル（＝トークの根拠になる1件）。 */
export function topHit(hits, now) {
    return rankHits(hits, now)[0]?.hit ?? null;
}
/* ============================ トーク燃料 ============================ */
/**
 * シグナル個別の開口一番（トリガーの定型文に根拠が嵌まらないものだけ）。
 *
 * 2026-09 に poc の「昨年度の採用失敗」「卒年面」系（lib/signals/failure.ts・face.ts）を
 * 取り込んだとき、根拠が**数字の開示**（定着率・募集人数と入社実績）になった。これを
 * recruitFailed の定型「御社、${根拠}をされていましたよね」に入れると
 * 「御社、定着率62%をされていましたよね」になり、担当者が読み上げる文が壊れる。
 * トリガーの中で根拠の形が違うものだけ、ここで個別に持つ（トリガーを分けて語彙を薄めるよりよい）。
 *
 * 推定（inferred）のものは**必ず確認の形**で終える（openerFor の方針と同じ）。
 */
const SIGNAL_OPENERS = {
    // 昨年度の計画（前回観測の募集人数）と入社実績の差。数字で出ているので言い切ってよいが、
    // 「採れなかった」と決めつけず「どう取り返すか」の段階として話す。
    lastYearShortfall: (h) => `御社、${h.evidence}と拝見しまして。昨年度の計画に届かなかった分を今年どう取り返すか、という段階の会社さんに続けてお会いしています。`,
    // 1周目（前年の計画が手元に無い）の傍証。積み残しか増員かは分からないので確認で入る。
    planOverActual: (h) => `御社、${h.evidence}ようにお見受けしたのですが、昨年度は予定どおり採れていらっしゃいましたか。`,
    earlyTurnover: (h) => `御社、${h.evidence}のを拝見しまして。内定から入社までの接点の持ち方で定着が変わった会社さんの事例があり、お電話しました。`,
    shortfallVoice: (h) => `御社、${h.evidence}のを拝見しまして。昨年度どの工程がいちばん苦しかったかで打ち手が変わるので、そこだけ伺えればと思いお電話しました。`,
    // 「採れなかった」のか「絞った」のかは公開情報では分からない（poc の注記どおり）。
    hireDowntrend: (h) => `御社、${h.evidence}ようにお見受けしたのですが、これは計画を絞られたのでしょうか、それとも採りきれなかった側でしょうか。`,
    payRaise: (h) => `御社、${h.evidence}のを拝見しまして。採用に投資されるタイミングかと思い、応募が増えたあとの対応の話を1つだけお持ちしました。`,
};
/**
 * 開口一番。**シグナルリストの本当の価値はここにある。**
 *
 * 汎用リストだと開口一番が「新卒採用のご担当者様いらっしゃいますか」になる。相手にとっては
 * 今日100件目の同じ電話なので、脳が自動で「新しいことは考えてない」を返す——これは拒絶ではなく
 * 反射で、トークの技術では超えられない。**リストに理由が入っていないから理由が言えない**という
 * 上流の問題だからだ。シグナルを持って初めて「あなたの去年の話」として入れる。
 *
 * 強気で入れてよいのは根拠を持っているときだけなので、observed（実際にそう書いてあった）と
 * inferred（こちらの数字からの推定）で**言い切りと確認を必ず分ける**。推定を断定で言うと、
 * 一度の外しで以後の全部が信用されなくなる。
 *
 * evidence は「随時募集をされている」「募集人数が5名から12名に増えている」のように
 * **動詞で終わる文**なので、後ろに「のように」は付けない（「されているのように」になる）。
 * 実データで担当者が読み上げる文がそのまま壊れていたため 2026-08-27 に直した。
 */
export function openerFor(hit) {
    if (!hit)
        return "";
    const d = hit.detail ?? {};
    const sure = hit.confidence === "observed";
    // 同じトリガーでも、根拠の形がトリガーの定型文に嵌まらないシグナルがある
    // （「定着率62%」は「〜をされていましたよね」に入らない）。そういうものだけ個別の文を持つ。
    const own = SIGNAL_OPENERS[hit.signal];
    if (own)
        return own(hit);
    switch (hit.kind) {
        case "recruitFailed":
            return sure
                ? `御社、${hit.evidence}をされていましたよね。春の母集団は取れていたのに最後まで残らなかった、という会社さんに立て続けにお会いしていまして。`
                : `御社、${hit.evidence}ようにお見受けしたのですが、合っていますでしょうか。春に母集団は取れていたのに最後まで残らなかった、という会社さんが続いていて。`;
        case "ownerChanged":
            return sure
                ? `採用のご担当が最近替わられたとお見受けしまして。前任の方の進め方を引き継ぐか、作り直すかを決める時期かと思いお電話しました。`
                : `採用のご担当は今も${String(d.previous ?? "以前の方")}でいらっしゃいますか。替わられたばかりの会社さんからのご相談が続いていまして。`;
        case "planExpanded":
            return sure
                ? `${hit.evidence}とのことで、採用人数を増やされるタイミングかと思いお電話しました。今の進め方のままだと選考のご連絡だけで手が足りなくなる会社さんが多くて。`
                : `採用人数を増やされるご予定はありますでしょうか。${hit.evidence}ようにお見受けしていまして。`;
        case "cycleStarted":
            // 「もう困っていますよね」ではなく「これから決めますよね」で入る。開始直後の企業に
            // 痛点を断定すると外す（まだ痛んでいない）。決める前に材料を置きに行くのが正しい当て方。
            return sure
                ? `御社、${hit.evidence}とお見受けしまして。媒体や進め方をこれから決められる時期かと思い、決める前に1つだけ材料をお持ちしました。`
                : `${d.gradYear ?? "来年卒"}の採用はもう動かれていますか。${hit.evidence}ようにお見受けしていまして。`;
        case "newInvestment":
            return sure
                ? `${hit.evidence}を新しく始められたとお見受けしました。母集団は増える一方で、そのあとのご連絡が追いつかなくなる時期かと思いまして。`
                : `${hit.evidence}を始められたようにお見受けしたのですが、合っていますでしょうか。`;
        case "renewalWindow":
            return `${hit.evidence}をお使いと伺っていまして。年度切替でご更改を決める時期かと思い、比較の材料として1つだけお持ちしました。`;
        case "thinHrTeam":
            return sure
                ? `${hit.evidence}とお見受けしまして。どこかで必ず手が足りなくなる計算だと思いお電話しました。感覚の話ではなく、単純に件数の話でして。`
                : `${hit.evidence}と伺っているのですが、採用のご担当は何名で回されていますか。件数的にどこかで詰まるはずだと思いまして。`;
        case "toolFriendly":
            return `${hit.evidence}とお見受けしまして。新しい仕組みを入れることに慣れていらっしゃる会社さんかと思い、ご連絡しました。`;
        case "movement":
            // 分類できていないので、根拠を装わせない。ここで強気に入ると外す。
            return `御社の採用ページが最近更新されていたのを拝見しまして。27卒・28卒のご準備はもう動かれていますか。`;
        default:
            return "";
    }
}
/** 一覧に出す一行（「なぜ今この会社なのか」）。トークではなく担当者向けの説明。 */
export function whyNow(hit, now) {
    if (!hit)
        return "";
    const def = TRIGGERS[hit.kind];
    const fresh = freshnessLabel(hit, now);
    const mark = hit.confidence === "inferred" ? "（推定）" : "";
    return `${def?.label ?? hit.kind}${mark}: ${hit.evidence}${fresh ? ` / ${fresh}` : ""}`;
}
export const EMPTY_INTENT = {
    score: 0,
    band: "静か",
    hits: [],
    top: null,
    kinds: [],
    latestAt: "",
    daysSince: null,
    whyNow: "",
    opener: "",
};
/** シグナルの束を1社ぶんのインテントにまとめる。画面・リスト・トークはすべてこれを読む。 */
export function summarizeIntent(hits, now) {
    const ranked = rankHits(hits, now);
    if (!ranked.length)
        return EMPTY_INTENT;
    const live = ranked.map((r) => r.hit);
    const top = live[0];
    const latestAt = live.reduce((acc, h) => (h.observedAt > acc ? h.observedAt : acc), "");
    const score = intentScore(hits, now);
    return {
        score,
        band: intentBand(score),
        hits: live,
        top,
        kinds: [...new Set(live.map((h) => h.kind))],
        latestAt,
        daysSince: latestAt ? Math.floor(daysBetween(latestAt, now) ?? 0) : null,
        whyNow: whyNow(top, now),
        opener: openerFor(top),
    };
}
