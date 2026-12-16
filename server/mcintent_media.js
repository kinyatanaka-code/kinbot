// MOCHICALL のインテント：求人媒体（マイナビ）の企業ページから、シグナルを起こす（2026-11-30 福井さん
//   「ASUMO のリポジトリを参照して該当機能を移植して」Item 14）。
//
// なぜ要るか：ASUMO のインテントの材料は「自社の採用ページの前回比」（mcintent.js で移植済み）と、
//   この「求人媒体の企業ページ」の2本。媒体のほうからしか取れないシグナルが6つある
//   （前年の計画に届かなかった・計画と実績の差・新卒の早期離職・採用数が減っている＝トリガー1「前年の採用が失敗した」、
//    卒年面の募集人数が増えた＝トリガー3「採用計画が急拡大」、初任給を上げた＝トリガー5「採用に新規投資」）。
//   トリガー1 は MOCHICA でいちばん強い理由なので、自社の採用ページだけでは一番大事なところが空になる。
//
// どこから読むか：マイナビの企業ページの URL は、既にあるマイナビの調べ（mc_mynavi.data.url）を使う。
//   ここで探し直さない（探すのは Web 検索と AI を使う既存の処理の仕事で、回数を増やさない）。
//   読むのは1社2枚（会社概要・採用データ）だけ。robots.txt を守り、Crawl-delay（マイナビは120秒）を必ず待つ。
//   クエリ付きの URL は組み立てない（マイナビの robots.txt が禁じている）。AI は使わない（決まった表の読み取りだけ）。
//
// 中身は ASUMO の lib/research/outline.ts・media.ts、lib/signals/evidence.ts・failure.ts・face.ts・media-intent.ts を、
//   型だけ外して写したもの（判定の式・言葉・数字は変えていない。ASUMO と同じ結果になることを dev/mcintent_asumo_check.mjs で比べる）。
//   ASUMO で点に入れていない「採用構成（mix.ts）」「資金の状態（budget.ts）」と、担当者名の読み取りは、使う画面が無いので移していない。
import { createHash } from "node:crypto";
import { extractAnchors } from "./mcintent_html.js";
import { hitFromFinding, findShortfallVoice } from "./mcintent_detect.js";
import { politeGet } from "./mcintent_fetch.js";
import { mailsIn } from "./mcmnid.js";   // 問合せ先のメール（同じ名前の別の会社を見分ける印。2026-12-15）

// ICP の「年6名以上」ライン（ASUMO lib/icp の ICP.HIRE_MIN の既定値。卒年面の募集人数の増加の強さを決める）
const HIRE_MIN = 6;


/* ################################ 会社概要の表（ASUMO lib/research/outline.ts） ################################ */
/**
 * 会社概要ページの読み取り（純関数・ネットワーク非依存）。
 *
 * ── なぜ要るか ────────────────────────────────────────
 * これまでの事前調査は「基本情報」を **会社IDのハッシュから作っていた**（旧 moneyRange）。
 * 資本金 1,000〜2,000万円・売上 3〜6億円といった数字は、その会社を一切見ずに出した
 * 作り物で、画面には「推定資本金」と書いて出ていた。担当者がそれを信じて電話口で口に
 * すれば、その1本で信用が終わる。**調査の質を上げる唯一の道は、実際の出典を読むこと**。
 *
 * 日本企業の公式サイトはほぼ例外なく「会社概要 / 企業情報 / About」ページを持ち、そこには
 * `<th>設立</th><td>1985年4月</td>` の形で設立・資本金・従業員数・売上高・事業内容・
 * 代表者・所在地が並んでいる。ここを読めば **推定ではなく事実** が手に入る。
 *
 * ── 設計 ───────────────────────────────────────────
 *  - **ラベル→値の組で読む**。本文を平坦なテキストにしてから正規表現を当てると、
 *    「資本金」の語と無関係な数字が結びつく。表(th/td・td/td)と定義リスト(dt/dd)を
 *    構造のまま取り出し、ラベルの隣にある値だけを見る。
 *  - **必ず引用(quote)を持つ**。抽出した値には、ページ上の元の表記をそのまま添える。
 *    画面と AI プロンプトの両方でこれが根拠になり、人が出典を検証できる。
 *  - **読めなければ null**。埋めるための推測はここでは一切しない（推測は上位層の仕事で、
 *    しかも「推定」と明示される）。ここが嘘をつくと下流のすべてが汚れる。
 *  - ネットワークにもDBにも触れない（取得は lib/research/fetch.ts）。
 */
/** 空の会社概要（読めなかったとき）。 */
export function emptyOutline(sourceUrl = "") {
    return {
        founded: null,
        capitalManYen: null,
        employees: null,
        revenueManYen: null,
        business: null,
        representative: null,
        address: null,
        offices: null,
        clients: null,
        licenses: null,
        sourceUrl,
    };
}
/** script/style/コメントを落とす（lib/fetchx/extract.ts と同じ規則）。 */
function stripNonContent(html) {
    return String(html ?? "")
        .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ");
}
const ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", yen: "¥", middot: "・",
};
function decodeEntities(s) {
    return s
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[String(name).toLowerCase()] ?? m);
}
/** セル1つぶんのHTML → 表示テキスト。
 *  `<br>` と `<li>` は「・」で繋ぐ——事業内容は箇条書きで書かれることが多く、
 *  素で潰すと「不動産の売買賃貸管理コンサルティング」のように語が融合して読めなくなる。 */
function cellText(html) {
    return decodeEntities(stripNonContent(html)
        .replace(/<br\s*\/?>/gi, "・")
        .replace(/<\/(li|p|div|tr)\s*>/gi, "・")
        .replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .replace(/(?:\s*・\s*)+/g, "・")
        .replace(/^[・\s]+|[・\s]+$/g, "")
        .trim();
}
/** ラベルとして短すぎ/長すぎるものは組にしない（本文が紛れ込む）。 */
const LABEL_MAX = 24;
const VALUE_MAX = 400;
/**
 * 会社概要ページの構造から「ラベル → 値」の組を取り出す。
 *
 * 実データの会社概要は次の3通りでほぼ尽きる:
 *   `<tr><th>資本金</th><td>3,000万円</td></tr>` … 最頻
 *   `<tr><td>資本金</td><td>3,000万円</td></tr>` … th を使わないサイト
 *   `<dl><dt>資本金</dt><dd>3,000万円</dd></dl>` … 近年のサイト
 * どれにも当たらないページ向けに、最後に「資本金：3,000万円」形の平文も拾う。
 */
export function extractLabelValues(html) {
    const src = stripNonContent(html);
    const out = [];
    const push = (labelHtml, valueHtml) => {
        const label = cellText(labelHtml).replace(/[:：]\s*$/, "").trim();
        const value = cellText(valueHtml);
        if (!label || !value)
            return;
        if (label.length > LABEL_MAX || value.length > VALUE_MAX)
            return;
        // ラベルと値が同一＝見出し行（「会社概要 / 会社概要」）。組にしない。
        if (label === value)
            return;
        out.push({ label, value });
    };
    // ① 表（th/td・td/td）。行のなかの最初の2セルだけを見る（3列目以降は注記が多い）。
    for (const row of src.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
        const cells = [...row[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map((m) => m[2]);
        if (cells.length >= 2)
            push(cells[0], cells[1]);
    }
    // ② 定義リスト（dt/dd）。dt の直後の dd を組にする。
    for (const m of src.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt\s*>\s*<dd\b[^>]*>([\s\S]*?)<\/dd\s*>/gi)) {
        push(m[1], m[2]);
    }
    // ③ 平文（「資本金：3,000万円」）。表でも定義リストでもないページのための最後の受け皿。
    //    行の途中から拾うと文章を切り出してしまうので、**行頭のラベル**だけに限る。
    const text = cellText(src);
    for (const m of text.matchAll(/(?:^|・)\s*([^\s・:：]{2,12})\s*[:：]\s*([^・]{1,120})/g)) {
        push(m[1], m[2]);
    }
    return out;
}
/* ============================ 値の正規化 ============================ */
/** 全角英数を半角へ（長音符は潰さない——「インターン」が壊れる）。 */
function norm(s) {
    return String(s ?? "")
        .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/，/g, ",")
        .trim();
}
/** 和暦の元号 → 西暦の開始年（元年 = 開始年）。 */
const ERA_BASE = { 明治: 1867, 大正: 1911, 昭和: 1925, 平成: 1988, 令和: 2018 };
/**
 * 設立年を読む。"1985年4月" / "昭和60年4月" / "創業 1953" のいずれも西暦にする。
 * 未来の年・1800年より前は捨てる（誤読の可能性が高い）。
 */
export function parseFoundedYear(raw, thisYear = new Date().getFullYear()) {
    const s = norm(raw);
    const era = /(明治|大正|昭和|平成|令和)\s*(元|\d{1,2})\s*年/.exec(s);
    if (era) {
        const n = era[2] === "元" ? 1 : Number(era[2]);
        const y = ERA_BASE[era[1]] + n;
        return y >= 1800 && y <= thisYear ? y : null;
    }
    const m = /(1[89]\d{2}|20\d{2})\s*年?/.exec(s);
    if (!m)
        return null;
    const y = Number(m[1]);
    return y >= 1800 && y <= thisYear ? y : null;
}
/** 金額の単位 → 万円での倍率。**上から大きい順**（連なりはこの順にしか並ばない）。 */
const MONEY_UNIT_MAN = [
    ["兆", 100_000_000],
    ["億", 10_000],
    ["千万", 1_000],
    ["百万", 100],
    ["万", 1],
    ["千", 0.1],
];
/**
 * 「数字＋単位」の連なり（例 `16兆9920億87百万`・`88億 700万`・`586 億`）。数字と単位・単位と次の数字の間の
 * 空白は許す（実データの「88億 700万円」「586 億円」）。千は「千円」のときだけ単位として読む
 * （「千万」は千万の単位として先に当たる。「3千5百万」のような混ぜ書きは連なりが途中で切れ、下で捨てる）。
 */
const MONEY_CHAIN_RE = /(?:\d+(?:\.\d+)?\s*(?:兆|億|千万|百万|万|千(?=\s*円))\s*)+/;
const MONEY_PAIR_RE = /(\d+(?:\.\d+)?)\s*(兆|億|千万|百万|万|千)/g;
/** 連なりの前後に残った漢数字の単位（「1億2千5百万円」の「2千5百万」、「3千5百万円」の「3千」）。 */
const MONEY_LEFTOVER_AFTER_RE = /^\s*\d+(?:\.\d+)?\s*[千百十]/;
const MONEY_LEFTOVER_BEFORE_RE = /\d\s*[千百十]\s*$/;
/**
 * 金額を万円に直す。"1億円" → 10000 / "3,000万円" → 3000 / "1億5,000万円" → 15000 /
 * "500百万円" → 50000 / "35,000千円" → 3500 / "18億10百万円" → 181000 / "1千万円" → 1000 /
 * "16兆9,920億87百万円" → 1699208700。
 * 単位のない裸の数字は**捨てる**（"資本金 3000" が 3000円なのか万円なのか決められない）。
 *
 * ── 単位の連なりを1つとして読む（2026-09-29 に直した誤り） ─────────────────
 * 以前は「億」と「万」を別々に探していたので、「百万」「兆」「千万」を連なりの中で読めなかった。
 * 実ページで踏んだもの（自社の会社概要・マイナビの会社データ）:
 *   「18億10百万円」→ 18億（1,000万円を落とす）/「125億89百万円」→ 125億 /
 *   「16兆9,920億87百万円」→ 9,920億（兆を落とす）/「1千万円」→ null /
 *   「10憶4,620万円」（億の誤字）→ 4,620万（22分の1）。
 * いまは最初に現れた「数字＋単位」の連なりを、単位が大きい順に並んでいるときだけ合計する。
 * 並びが崩れている・連なりの前後に読み切れない漢数字の単位が残る（「1億2千5百万円」「3千5百万円」）なら
 * **null**（読み違えた数を書くより、書かないほうがよい）。
 * 「憶」は「億」の誤字として、数字の直後かつ数字・万・円の直前にあるときだけ読む（「記憶」は読まない）。
 */
export function parseMoneyManYen(raw) {
    const s = norm(raw)
        .replace(/,/g, "")
        .replace(/(\d\s*)憶(?=\s*(?:\d|万|円))/g, "$1億");
    const chain = MONEY_CHAIN_RE.exec(s);
    if (!chain)
        return null;
    // 連なりの前後に漢数字の単位が残る＝単位の混ぜ書きを途中までしか読めていない。
    if (MONEY_LEFTOVER_BEFORE_RE.test(s.slice(0, chain.index)))
        return null;
    if (MONEY_LEFTOVER_AFTER_RE.test(s.slice(chain.index + chain[0].length)))
        return null;
    let total = 0;
    let lastRank = -1;
    for (const m of chain[0].matchAll(MONEY_PAIR_RE)) {
        const rank = MONEY_UNIT_MAN.findIndex(([u]) => u === m[2]);
        // 単位は大きい順にしか並ばない（「5万3億」のような並びは読み違いの元なので捨てる）
        if (rank <= lastRank)
            return null;
        lastRank = rank;
        total += Number(m[1]) * MONEY_UNIT_MAN[rank][1];
    }
    const v = Math.round(total);
    // 1万円未満・100兆円超は読み違い（"資本金 0.5万円" のような値は出典側の誤記も含めて捨てる）。
    // 上限は以前1兆円だったが、兆の単位を読むようにしたので実在する規模（連結で数十兆円）まで広げた。
    return v >= 1 && v <= 10_000_000_000 ? v : null;
}
/**
 * 従業員数を読む。"約250名（2025年4月現在）" → 250 / "1,200人（連結）" → 1200 /
 * "120名（パート含む）" → 120。**「連結」と「単体」が並記されていたら大きい方**を採らない——
 * グループ全体の数を単体の規模として扱うと規模帯がひとつ上にずれる。先に出た方を採る。
 */
export function parseEmployees(raw) {
    const s = norm(raw);
    const m = /(\d[\d,]*)\s*(?:名|人)/.exec(s);
    if (!m)
        return null;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isFinite(n) && n >= 1 && n <= 1_000_000 ? n : null;
}
/* ============================ ラベルの対応表 ============================ */
/** 会社概要のラベル表記のゆれ。**先に書いたものが優先**（同じ意味で複数当たったとき）。 */
const LABEL_PATTERNS = [
    { key: "founded", re: /^(設立|創立|創業|会社設立|設立年月日?|創業年)/ },
    { key: "capitalManYen", re: /^(資本金|資本金額|資本金・出資金|出資金)/ },
    { key: "employees", re: /^(従業員数?|社員数|従業員|職員数|スタッフ数|従業員数\(.*\))/ },
    { key: "revenueManYen", re: /^(売上高?|年商|売上実績|業績|売上高\(.*\))/ },
    { key: "business", re: /^(事業内容|業務内容|事業概要|主な事業|営業品目|取扱品目|業種)/ },
    { key: "representative", re: /^(代表者|代表取締役|代表|社長|代表者名|理事長|会長)/ },
    { key: "address", re: /^(所在地|本社所在地|本社|住所|本店所在地|本社住所)/ },
    { key: "offices", re: /^(事業所|拠点|支店|営業所|事業所一覧|拠点一覧|支社|工場)/ },
    { key: "clients", re: /^(主要取引先|取引先|主な取引先|得意先|主要顧客)/ },
    { key: "licenses", re: /^(許認可|登録・?許可|建設業許可|資格|認証|免許|登録番号|加盟団体)/ },
];
/** そのラベルがどの項目か（当たらなければ null）。 */
export function classifyLabel(label) {
    const s = norm(label).replace(/\s/g, "");
    for (const p of LABEL_PATTERNS)
        if (p.re.test(s))
            return p.key;
    return null;
}
/* ============================ 本体 ============================ */
/** 文字列項目の最大長（画面とプロンプトの両方に出るので、長い事業内容は切る）。 */
const TEXT_MAX = 200;
function textField(label, value) {
    const v = value.slice(0, TEXT_MAX);
    return { value: v, quote: v, label };
}
/**
 * 会社概要ページのHTMLから事実を読み取る。
 *
 * 同じ項目が複数見つかったら**最初のものを採る**。会社概要は本文が先で、フッタや
 * 別会社（グループ会社一覧）の記載が後ろに来るのが普通なので、後勝ちにすると
 * 「グループ会社の資本金」を自社の資本金として出してしまう。
 */
export function extractCompanyOutline(html, sourceUrl = "", now = new Date()) {
    const out = emptyOutline(sourceUrl);
    const thisYear = now.getFullYear();
    for (const { label, value } of extractLabelValues(html)) {
        const key = classifyLabel(label);
        if (!key)
            continue;
        switch (key) {
            case "founded": {
                if (out.founded)
                    break;
                const y = parseFoundedYear(value, thisYear);
                if (y !== null)
                    out.founded = { value: y, quote: value, label };
                break;
            }
            case "capitalManYen": {
                if (out.capitalManYen)
                    break;
                const v = parseMoneyManYen(value);
                if (v !== null)
                    out.capitalManYen = { value: v, quote: value, label };
                break;
            }
            case "employees": {
                if (out.employees)
                    break;
                const v = parseEmployees(value);
                if (v !== null)
                    out.employees = { value: v, quote: value, label };
                break;
            }
            case "revenueManYen": {
                if (out.revenueManYen)
                    break;
                const v = parseMoneyManYen(value);
                if (v !== null)
                    out.revenueManYen = { value: v, quote: value, label };
                break;
            }
            case "business":
                if (!out.business)
                    out.business = textField(label, value);
                break;
            case "representative":
                if (!out.representative)
                    out.representative = textField(label, value);
                break;
            case "address":
                if (!out.address)
                    out.address = textField(label, value);
                break;
            case "offices":
                if (!out.offices)
                    out.offices = textField(label, value);
                break;
            case "clients":
                if (!out.clients)
                    out.clients = textField(label, value);
                break;
            case "licenses":
                if (!out.licenses)
                    out.licenses = textField(label, value);
                break;
            default:
                break;
        }
    }
    return out;
}
/** 1項目でも読めたか（＝このページを会社概要として採用してよいか）。 */
export function outlineHasAny(o) {
    return !!(o.founded ||
        o.capitalManYen ||
        o.employees ||
        o.revenueManYen ||
        o.business ||
        o.representative ||
        o.address ||
        o.offices ||
        o.clients ||
        o.licenses);
}
/** 読めた項目数（証拠の厚みの指標）。 */
export function outlineFieldCount(o) {
    const fields = [
        o.founded, o.capitalManYen, o.employees, o.revenueManYen, o.business,
        o.representative, o.address, o.offices, o.clients, o.licenses,
    ];
    return fields.filter(Boolean).length;
}

/* ################################ 求人媒体の企業ページ（ASUMO lib/research/media.ts） ################################ */
/**
 * 求人媒体の企業ページを読む（純関数・DB非依存・AI非依存）。
 *
 * ── なぜ媒体を読むと決めたのか ────────────────────────────
 * [事前準備の深さ計画](../docs/事前準備の深さ_AI調査_見直し計画_20260825.md) §6 は当初
 * 「求人媒体のクロールはしない」としていた。しかし実測すると、**会社概要に到達できた60社は
 * 全部マイナビの企業ページ由来で、自社サイト437社からは1社も読めていない**
 * （[ICP定義と企業情報調査_洗練_20260825.md](../docs/ICP定義と企業情報調査_洗練_20260825.md) §5-1）。
 * つまり方針が禁じていたのは、**唯一機能していた経路**だった。2026-08-25 に方針を変更し、
 * 媒体ページを一次資料として正面から扱う。
 *
 * ── 守ること（方針変更＝無法化ではない） ──────────────────────
 *   ① robots.txt に従う。job.mynavi.jp の `User-agent: *` は企業ページを禁じていない
 *      （禁止は画像・PDF・**クエリ付きURL全部**(`/*?`)・`/conts/kigyo/*` など）。
 *   ② `Crawl-delay: 120` を守る。lib/fetchx/polite.ts が robots の指定と既定値の
 *      大きいほうを採るようにした。**速くするために無視しない。**
 *   ③ **クエリ付きURLを組み立てない**（robots で全面禁止）。ここが返すURLはパス形式だけ。
 *   ④ **母集団は増やさない**。検索結果ページ・企業一覧ページは読まない。asumo が既に
 *      持っている企業の、その企業のページだけを見に行く
 *      （一覧ページからの発掘は撤去済みの経路。再開しない）。
 *
 * ── 何が取れるのか ────────────────────────────────
 * 媒体の企業ページは、自社サイトと違って**全社が同じ様式**で書かれている。だから
 * 「ラベル → 値」で確実に取れる。しかも若者雇用促進法の開示項目が表で載っている:
 *
 *   会社概要ページ  … 設立・資本金・従業員数・売上高・事業所（＝outline.ts が処理）
 *                     ＋ **過去3年間の新卒採用者数／離職者数／定着率**（本モジュール）
 *   採用データページ… **募集人数**・募集内訳・エントリー方法・選考フロー・会社説明会の形式・
 *                     次回案内方法（電話/メール/媒体）・締切日・募集対象の卒年
 *
 * `募集人数` と `過去3年間の新卒採用者数` は **ICP の第2軸（年間新卒21名以上）の直接の入力**。
 * エントリー方法・説明会の形式・連絡手段は **「詰まり」の名指し材料**（同計画 §3 条件C）。
 *
 * ── 年度のズレに注意（誠実さの条件） ──────────────────────
 * 前年サイクルの内容かどうかは**ページ自身の印で決める**（URLの年度や媒体名で一律に決めない）。
 * 実測（2026-09-29・キャッシュ62枚）で、マイナビの面は3種類あった:
 *
 *   `/27/` 本掲載（今期）      … `form#displayOutlineForm`、タイトル「…の新卒採用・会社概要 | マイナビ2027」
 *   `/28/` 自前版（来期の内容） … `form#displayOutlineForm`、タイトル「…の会社概要 | マイナビ2028」
 *   `/28/` 転載版（前年の内容） … `form#displayPrevOutlineForm`、タイトル「…の2027年度会社概要 | マイナビ2028」
 *
 * 以前は「マイナビなら全部前年」としていたため、**今期の `/27/` を前年扱いし**、9社の
 * research_evidence に「（前年サイクルの掲載）」を書いていた。前年扱いが正しいのは転載版と、
 * `/28/` の採用データタブ（タブ名が**「前年の採用データ」**）だけ。
 * `/28/` の注意文「…2028年卒向けの採用情報ではありません」は**自前版にも転載版にも出る**媒体共通の定型文なので、
 * 印には使わない。抽出結果には必ず `sourceGradYear`（掲載年度）と `isPreviousCycle` を添え、
 * 引用文にも年を残す（電話口で「今年の」と言うと外す）。
 */
/** マイナビ: https://job.mynavi.jp/28/pc/search/corp88852/outline.html */
const MYNAVI_RE = /^https?:\/\/job\.mynavi\.jp\/(\d{2})\/pc\/search\/corp(\d+)(?:\/|$)/i;
/** リクナビ: https://job.rikunabi.com/2028/company/r123456789/ */
const RIKUNABI_RE = /^https?:\/\/job\.rikunabi\.com\/(\d{4})\/company\/(r?\d+)(?:\/|$)/i;
/**
 * URLが求人媒体の企業ページなら、読むべき2枚のURLを組み立てて返す。媒体でなければ null。
 *
 * **クエリ文字列は一切付けない**——job.mynavi.jp の robots.txt は `Disallow: /*?` で
 * クエリ付きURLを全面的に禁じている。パス形式のページだけを対象にする。
 */
export function parseMediaUrl(url) {
    const u = String(url ?? "").trim();
    if (!u)
        return null;
    const my = MYNAVI_RE.exec(u);
    if (my) {
        const yy = Number(my[1]);
        const base = `https://job.mynavi.jp/${my[1]}/pc/search/corp${my[2]}`;
        return {
            kind: "マイナビ",
            corpId: my[2],
            gradYear: Number.isFinite(yy) ? 2000 + yy : null,
            outlineUrl: `${base}/outline.html`,
            employmentUrl: `${base}/employment.html`,
        };
    }
    const ri = RIKUNABI_RE.exec(u);
    if (ri) {
        const yr = Number(ri[1]);
        const base = `https://job.rikunabi.com/${ri[1]}/company/${ri[2]}`;
        return {
            kind: "リクナビ",
            corpId: ri[2],
            gradYear: Number.isFinite(yr) ? yr : null,
            outlineUrl: `${base}/`,
            // リクナビは募集要項を会社ページ内に持つ様式で、別URLが安定しない。無理に組み立てない。
            employmentUrl: "",
        };
    }
    return null;
}
/**
 * マイナビの `employment.html`（採用データ）が転送してきた先から、**同じ面のパス形式URL**を組み立てる。
 *
 * ── なぜ要るか（実測 2026-10-29 新武雄病院 corp90439） ─────────────────
 * `…/corp90439/employment.html` は 302 で `/27/pc/corpinfo/displayEmployment/index?corpId=90439&recruitingCourseId=27043137`
 * へ飛ばす。クエリ付きURLは robots が `/*?` で禁じているので politeGet は**取りに行かない**——正しい。
 * ところが同じ面はパス形式 `…/corp90439/recruiting_course27043137/recruiting_course.html` でも公開されていて、
 * こちらは禁止されていない。**問合せ先（担当者名）が載っているのはこの面だけ**（会社概要には無い）。
 * 転送先の Location は**読むだけで、取りには行かない**（ID を拾うのに禁止URLを開く必要はない）。
 *
 * 組み立てられなければ空文字。
 */
export function mynaviCourseUrlFromRedirect(ref, redirectTo) {
    if (ref.kind !== "マイナビ" || ref.gradYear == null)
        return "";
    const s = String(redirectTo ?? "");
    const course = /[?&]recruitingCourseId=(\d+)/.exec(s)?.[1];
    const corp = /[?&]corpId=(\d+)/.exec(s)?.[1];
    // 別の企業の面へ飛ばされたなら組み立てない（年度・企業の付け違いになる）。
    if (!course || (corp && corp !== ref.corpId))
        return "";
    const yy = String(ref.gradYear % 100).padStart(2, "0");
    return `https://job.mynavi.jp/${yy}/pc/search/corp${ref.corpId}/recruiting_course${course}/recruiting_course.html`;
}
/** そのURLが求人媒体のページか（自社サイトと区別する用途）。 */
export function isMediaUrl(url) {
    return parseMediaUrl(url) !== null;
}
/** 企業ページの形（`parseMediaUrl`）を持つ媒体のホスト。ここでは企業ページ以外は「会社のページ」ではない。 */
const MEDIA_PAGE_HOST = /^(job\.mynavi\.jp|job\.rikunabi\.com)$/i;
/**
 * 取りに行ったURL（requested）と着いたURL（final）から、**読んではいけない着地**かを判定する。
 * 読んでよければ null、だめなら理由を返す（純関数）。
 *
 * ── なぜ要るか（実測 2026-09-29） ─────────────────────────────
 * HTTP 200 でも、着いた先が会社のページとは限らない。
 *   - `/26/…/corp67448/outline.html` → `https://job.mynavi.jp/finish/2026/finish26.html`（卒年サイトの終了ページ）
 *   - `/28/…/bookmark_list/entry_reserve_all.html` → `…/displayRelayScreen/displayForLogin?__u=…`（ログイン中継）
 *   - リクナビ `/2026/company/r962182030/` → `https://job.rikunabi.com/?mode=intern`（媒体のトップ）
 * これらを「読めた」扱いにすると、媒体トップの「秋採用」「説明会の日付」から会社のシグナルが立ち
 * （K000490 で5件）、`recruit.newGrad=有` が中継画面を出所に書かれる（53行）。
 *
 * 規則:
 *   ① 着地が媒体ホスト（job.mynavi.jp / job.rikunabi.com）なら、**企業ページの形でなければ不可**
 *      （終了ページ・ログイン中継・トップ・特集記事など）。クエリ付きも不可（robots が `/*?` を禁止）。
 *   ② 媒体の企業ページを取りに行ったなら、着地は**同じ媒体・同じ企業ID・同じ卒年**でなければ不可
 *      （別の卒年の面に転送されたら、年度の付け違いになる）。
 * 会社のサイトから会社の媒体ページへ転送される場合（採用ページ → マイナビ企業ページ）は①を満たせば可。
 * 媒体以外の着地（会社のサイトどうしの転送）はここでは判定しない（従来どおり）。
 */
export function mediaLandingProblem(requestedUrl, finalUrl) {
    const final = String(finalUrl || requestedUrl || "").trim();
    let host = "";
    try {
        host = new URL(final).hostname;
    }
    catch {
        return null; // URLとして読めない着地は判定しない（politeGet 側が失敗にしている）
    }
    const req = parseMediaUrl(requestedUrl);
    if (!MEDIA_PAGE_HOST.test(host)) {
        // 媒体の企業ページを頼んで、媒体の外に出された（媒体側の転送先が会社のページだとは言えない）。
        return req ? `媒体の企業ページが媒体の外(${host})へ転送された` : null;
    }
    if (final.includes("?"))
        return `媒体のクエリ付きURLに着地した（ログイン中継・会員画面など）: ${final}`;
    const got = parseMediaUrl(final);
    if (!got)
        return `媒体の企業ページではない所に着地した（終了ページ・トップ・中継画面など）: ${final}`;
    if (req && (req.kind !== got.kind || req.corpId !== got.corpId || req.gradYear !== got.gradYear)) {
        return `別の企業・別の卒年の面に転送された（${requestedUrl} → ${final}）`;
    }
    return null;
}
/**
 * そのマイナビのページが**前年サイクルの内容を表示している版**か（ページ自身の印で決める・純関数）。
 *
 *   ① `<form id="displayPrevOutlineForm">` がある（`/28/` 転載版。実測 30/30、他の32枚は 0）
 *   ② `<title>` に「年度会社概要」がある（同上。例「…の2027年度会社概要 | マイナビ2028」）
 *   ③ 表示中のタブが「前年の採用データ」（`<li class="is-current preemployment">`）。
 *      `/27/` の採用データページは `is-current employment`、`/28/` のタブは `class="preemployment"`
 *      （全ページで「前年の採用データ」）という実物からの類推。`/28/` の採用データページそのものは未取得。
 *   ④ 読んだページが採用データページ（`/employment.html`）で、その面がそのタブを「前年の採用データ」
 *      （`preemployment`）と名乗っている。③の印の書き方が類推と違っても前年扱いを落とさないための保険。
 *
 * **使わないもの**: `/28/` の注意文「2028年卒向けの採用情報ではありません」（自前版にも出る定型文）、
 * URLの年度だけ、媒体名だけ。
 */
export function isPreviousCyclePage(html, pageUrl = "") {
    // 画面に出ていない部分（コメントアウトされた旧マークアップ・script 内の文字列）は印に使わない。
    const h = String(html ?? "")
        .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ");
    if (/<form\b[^>]*\bid\s*=\s*["']?displayPrevOutlineForm["'\s>]/i.test(h))
        return true;
    const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(h)?.[1] ?? "";
    if (title.includes("年度会社概要"))
        return true;
    // タブ（<li class="…">）の class を語に分けて見る（並び順に依存しない）。
    const tabs = [...h.matchAll(/<li\b[^>]*\bclass\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1].toLowerCase().split(/\s+/));
    const hasPrevTab = tabs.some((c) => c.includes("preemployment"));
    if (tabs.some((c) => c.includes("preemployment") && c.includes("is-current")))
        return true;
    let path = "";
    try {
        path = pageUrl ? new URL(pageUrl).pathname : "";
    }
    catch {
        path = "";
    }
    return hasPrevTab && /\/employment\.html$/i.test(path);
}
/** `<li class="recruitDataItem">` 1ブロック（見出し＋表）を切り出す。 */
function recruitDataBlocks(html) {
    const out = [];
    for (const m of html.matchAll(/<li class="recruitDataItem">([\s\S]*?)<\/li>/gi)) {
        const body = m[1];
        const t = /<div class="row">([\s\S]*?)<\/div>/i.exec(body);
        if (!t)
            continue;
        out.push({ title: t[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, "").trim(), body });
    }
    return out;
}
/** 「2025年 | 4名 | 0名 | 100%」の行を数値の並びとして読む。 */
function tableRows(body) {
    const rows = [];
    for (const r of body.matchAll(/<tr class="recruitText">([\s\S]*?)<\/tr>/gi)) {
        const cells = [...r[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1].replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim());
        if (cells.length < 2)
            continue;
        const ym = /(\d{4})年/.exec(cells[0]);
        if (!ym)
            continue;
        const nums = cells.slice(1).map((c) => {
            const n = /(-?\d+(?:\.\d+)?)/.exec(c);
            // 「ー」「-」「非公開」は 0 ではなく「読めなかった」。ここを 0 にすると
            // 「採用実績0名の会社」を捏造することになる。
            return n ? Number(n[1]) : null;
        });
        rows.push({ year: Number(ym[1]), nums });
    }
    return rows;
}
/**
 * 過去3年間の新卒採用実績（採用者・離職者・定着率）を読む。
 * 若者雇用促進法の開示表なので、掲載している企業では全社同じ様式で載っている。
 */
export function extractHiringHistory(html) {
    const byYear = new Map();
    const put = (year) => {
        let y = byYear.get(year);
        if (!y) {
            y = { year, hired: null, left: null, retention: null };
            byYear.set(year, y);
        }
        return y;
    };
    for (const b of recruitDataBlocks(html)) {
        // ① 「過去3年間の新卒採用者数・離職者数・定着率」= 採用者 / 離職者 / 定着率
        if (b.title.includes("離職者数") || b.title.includes("定着率")) {
            for (const r of tableRows(b.body)) {
                const y = put(r.year);
                if (r.nums[0] != null)
                    y.hired = r.nums[0];
                if (r.nums[1] != null)
                    y.left = r.nums[1];
                if (r.nums[2] != null)
                    y.retention = r.nums[2];
            }
            continue;
        }
        // ② 「過去3年間の新卒採用者数（男女別）」= 男 / 女 / 合計。合計だけを採用者数として使う。
        if (b.title.includes("男女別")) {
            for (const r of tableRows(b.body)) {
                const y = put(r.year);
                const total = r.nums.length >= 3 ? r.nums[2] : null;
                if (total != null && y.hired == null)
                    y.hired = total;
            }
        }
    }
    return [...byYear.values()].sort((a, b) => b.year - a.year);
}
/** 「10～15名」→ 10 /「若干名」→ null /「5名」→ 5。0名は 0 として返す（不明ではない）。 */
export function parsePlannedHeadcount(raw) {
    const text = String(raw ?? "").trim();
    if (!text)
        return { value: null, text: "" };
    // 「若干名」「未定」「非公開」は人数ではない。推測で数を作らない。
    if (/(若干|未定|非公開|不明)/.test(text))
        return { value: null, text };
    const m = /(\d[\d,]*)/.exec(text);
    if (!m)
        return { value: null, text };
    return { value: Number(m[1].replace(/,/g, "")), text };
}
const CHANNEL_RE = [
    ["LINE", /LINE|ライン/i],
    ["電話", /電話|TEL/i],
    ["メール", /メール|E-?mail/i],
    ["媒体メッセージ", /お返事箱|マイナビメッセージ|リクナビ.*メッセージ|マイページ/],
    ["郵送", /郵送|郵便/],
];
/** 文字列から連絡手段を拾う（複数可・順不同）。 */
export function contactChannelsOf(text) {
    const s = String(text ?? "");
    const out = [];
    for (const [ch, re] of CHANNEL_RE)
        if (re.test(s) && !out.includes(ch))
            out.push(ch);
    return out;
}
/** ドメイン判定表。**上から順ではなく、当たったものの最大点を採る**（表の規定どおり）。 */
const ROUTE_RULES = [
    // MOCHICA を既に使っている＝新規の相手ではない。他の何に当たっても最優先で外す。
    { kind: "MOCHICA既存", product: "MOCHICA", score: 0, host: /(^|\.)mochica\.jp$/i, label: "MOCHICA の導線あり" },
    // 分散運用（20）… 一元化の痛みが顕在
    { kind: "分散運用", product: "", score: 20, host: /(^|\.)(forms\.gle|docs\.google\.com|tayori\.com|formrun\.com|formzu\.net|shinseiweb\.com)$/i, label: "汎用フォーム（Google/Tayori等）でエントリーを受けている" },
    { kind: "分散運用", product: "", score: 20, text: /(履歴書.{0,6}(郵送|送付)|郵送.{0,10}(受付|提出)|お電話.{0,6}(にて|で).{0,6}(申込|受付))/, label: "郵送・電話でエントリーを受けている（アナログ）" },
    // 競合ATS（15）… 必要性を既に理解している層。乗り換え・併用の角度
    { kind: "競合ATS", product: "採用一括かんりくん", score: 15, host: /(^|\.)career-cloud\.asia$/i, label: "採用一括かんりくんの導線" },
    { kind: "競合ATS", product: "sonar ATS", score: 15, host: /(^|\.)snar\.jp$/i, label: "sonar ATS の導線" },
    { kind: "競合ATS", product: "i-web", score: 15, host: /(^|\.)i-web\.jp$/i, label: "i-web の導線" },
    { kind: "競合ATS", product: "HRMOS", score: 15, host: /(^|\.)hrmos\.co$/i, label: "HRMOS の導線" },
    { kind: "競合ATS", product: "ジョブスイート", score: 15, host: /(^|\.)jobsuite\.jp$/i, label: "ジョブスイートの導線" },
    { kind: "競合ATS", product: "キャリタスContact", score: 15, text: /キャリタス\s?(Contact|コンタクト)/i, label: "キャリタスContact の記載" },
    // 採用LINE（12）… 「公式LINEで足りてる」の温床。配信と選考管理の差分を出す相手
    { kind: "採用LINE", product: "LINE公式アカウント", score: 12, host: /(^|\.)(lin\.ee|page\.line\.me|liff\.line\.me)$/i, label: "採用LINE公式アカウントの導線（配信）" },
    // ナビ標準のみ（10）… 痛みがまだ出ていない
    { kind: "ナビ標準のみ", product: "", score: 10, host: /(^|\.)(job\.mynavi\.jp|job\.rikunabi\.com)$/i, label: "ナビ経由のエントリーのみ" },
    { kind: "ナビ標準のみ", product: "", score: 10, text: /My\s?CareerBox|マイキャリアボックス/i, label: "My CareerBox でのES提出" },
];
/** 中途・パート専用の導線。**新卒の判定には使わない**（混ぜると運用を読み違える）。 */
const NON_NEWGRAD_HOST = /(^|\.)(en-gage\.net|baitoru\.com|townwork\.net|indeed\.com|doda\.jp|rikunabi-next\.yahoo\.co\.jp)$/i;
/**
 * リンク先ホストとページ本文から採用運用を判定する。
 *
 * @param hosts ページ内リンクのホスト（`extractAnchors` から作る。呼び出し側が持っていれば渡す）
 * @param text  ページの本文テキスト
 */
export function classifyEntryRoute(hosts, text) {
    const evidence = [];
    const hit = [];
    const clean = hosts.filter((h) => !NON_NEWGRAD_HOST.test(h));
    for (const r of ROUTE_RULES) {
        const byHost = r.host ? clean.some((h) => r.host.test(h)) : false;
        const byText = r.text ? r.text.test(text) : false;
        if (!byHost && !byText)
            continue;
        hit.push(r);
        evidence.push(r.label);
    }
    if (!hit.length)
        return { kind: "不明", product: "", opsScore: 5, evidence: ["エントリー導線を特定できなかった"] };
    // MOCHICA が見えたら他に何が当たっていても既存顧客扱い（新規の相手ではない）。
    const mochica = hit.find((r) => r.kind === "MOCHICA既存");
    if (mochica)
        return { kind: "MOCHICA既存", product: "MOCHICA", opsScore: 0, evidence };
    // 「採点は最大値を採る」——痛みは一番強いところに出る。
    const best = hit.reduce((a, b) => (b.score > a.score ? b : a));
    return { kind: best.kind, product: best.product, opsScore: best.score, evidence };
}
/** 引用として残すラベル（ここに無いものは持ち出さない＝本文の言い換えを作らない）。 */
const QUOTE_LABELS = [
    "募集人数", "募集内訳", "募集対象", "募集学部・学科", "募集の特徴",
    "選考方法", "選考の特徴", "提出書類", "採用実績（人数）", "採用実績（学校）",
    "勤務地", "初任給", "年間休日数", "採用情報提供方法の特徴",
];
function pick(lvs, label) {
    return lvs.find((x) => x.label === label)?.value ?? "";
}
/**
 * 媒体の企業ページ（会社概要／採用データのどちらでも）から採用の事実を読む。
 *
 * 会社概要側の設立・資本金・従業員数は `extractCompanyOutline` が既に処理できるので
 * ここでは扱わない（同じ事実を2か所で作らない）。
 */
export function extractMediaRecruit(html, ref, baseUrl = "") {
    const lvs = extractLabelValues(html);
    const plannedRaw = pick(lvs, "募集人数");
    // エントリー導線はリンク先ホストで決まる。媒体ページには「自社の応募フォームへ」の
    // 外部リンクが載っているので、媒体経由でも自社側の運用が読める。
    const hosts = new Set();
    for (const a of extractAnchors(html)) {
        try {
            hosts.add(new URL(a.href, baseUrl || ref.outlineUrl).host.toLowerCase());
        }
        catch {
            // mailto: / tel: / javascript: は無視
        }
    }
    const bodyText = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    // 「次回案内方法/合否連絡方法」は選考フローの各段に繰り返し現れる。全部を1つの文にまとめて拾う。
    const flowText = [...html.matchAll(/次回案内方法[^<]{0,20}\/?[^<]{0,20}合否連絡方法([\s\S]{0,200}?)<\/(?:dd|td|div|p)>/gi)]
        .map((m) => m[1].replace(/<[^>]+>/g, " "))
        .join(" ");
    return {
        kind: ref.kind,
        sourceGradYear: ref.gradYear,
        // 前年ぶんかどうかはページの印で決める（`/27/` は今期。以前の「マイナビなら一律 true」は
        // 今期の面を前年扱いにしていた）。読んだページのURL（baseUrl）は採用データタブの判定に使う。
        isPreviousCycle: ref.kind === "マイナビ" && isPreviousCyclePage(html, baseUrl),
        hiring: extractHiringHistory(html),
        planned: plannedRaw ? parsePlannedHeadcount(plannedRaw) : null,
        plannedBreakdown: pick(lvs, "募集内訳"),
        target: pick(lvs, "募集対象"),
        selection: pick(lvs, "選考方法"),
        documents: pick(lvs, "提出書類"),
        contactChannels: contactChannelsOf(flowText + " " + pick(lvs, "採用情報提供方法の特徴")),
        briefing: pick(lvs, "会社説明会") || pick(lvs, "採用情報提供方法の特徴"),
        entryRoute: classifyEntryRoute([...hosts], bodyText),
        quotes: lvs.filter((x) => QUOTE_LABELS.includes(x.label)),
        // 媒体に載っている社名（h1。末尾の「NEW」の札や【】の飾りは外す。mcmediaads.js の一覧と同じ読み方）。60字まで
        corpName: (/<h1[^>]*>([\s\S]{0,300}?)<\/h1>/i.exec(html)?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s*NEW\s*$/i, "").replace(/[【\[].*?[】\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 60),
        // 問合せ先のメール（マイナビは採用データの面にだけ載る）。社名と組にして、同じ名前の別の会社と見分ける（server/mcmnid.js）。
        //   ページのほかの所（媒体の窓口など）を拾わないよう、問合せ先・連絡先の欄と mailto のリンクだけを見る
        contactMails: mailsIn([...lvs.filter((x) => /問合せ|問い合わせ|問合わせ|連絡先/.test(x.label)).map((x) => x.value),
            ...extractAnchors(html).map((x) => String(x.href || "")).filter((h) => /^mailto:/i.test(h)),
            //   欄が長すぎて表として読めなかったとき（住所・電話・担当が並ぶ）のための受け皿：「問合せ先」の後ろ600字
            ...[...bodyText.matchAll(/(?:問合せ先|問い合わせ先|問合わせ先)([\s\S]{0,600})/g)].slice(0, 3).map((m) => m[1])].join(" ")),
    };
}
/**
 * 媒体から読めた採用人数の「いちばん確からしい1つ」。
 *
 * 優先順は **募集人数（今期の枠）＞ 直近年の採用実績**。前者は会社が自分で出した計画値、
 * 後者は結果。ICP の第2軸（年間新卒21名以上）はどちらでも判定できるが、出所は必ず添える。
 */
export function bestHeadcount(e) {
    if (e.planned?.value != null) {
        return { value: e.planned.value, basis: `${e.kind}の募集人数「${e.planned.text}」` };
    }
    const latest = e.hiring.find((h) => h.hired != null);
    if (latest) {
        return { value: latest.hired, basis: `${e.kind}掲載の${latest.year}年新卒採用実績 ${latest.hired}名` };
    }
    return null;
}

/* ################################ 媒体の事実をインテントの形に（ASUMO lib/signals/evidence.ts） ################################ */
/**
 * インテント判定の入力（掲載面から読めた事実の束）。純関数だけを置く（DB・ネットワークに触れない）。
 *
 * ── なぜ poc の `ev` と同じ形（日本語キー）なのか ──────────────────────
 * 2026-09 の第3次統合（R4）で、poc（saiyo_tantousha_poc）の intent 層のうち
 * 「昨年度の採用失敗」「資金」「卒年面」「採用構成」の判定を lib/signals に持ち込んだ
 * （lib/signals/failure.ts・budget.ts・face.ts・mix.ts）。判定そのものは poc と同じ入力・同じ出力で
 * 凍結したい（tests/intent-*.test.ts）ので、入力の形も poc の `ev` に合わせてある。
 * lib/icp の `IcpEvidence`（resolveIcpInputs の入力）も同じ形で、**同じ束を ICP にもそのまま渡せる**
 * ——掲載面の募集人数を「リストに載る条件」と「刺す順」で別々に読み直さないため。
 *
 * ── 取得はここでしない（poc の intent/collect.js は移さない）──────────────
 * 媒体の企業ページは asumo が既に lib/research/media.ts で読んでいる（MediaExtract）。
 * ここはそれを `ev` の形に並べ替えるだけ。collect.js の求人検索エンジン経路（jobs / midjobs）は
 * DC-IP から静かに0件になる層なので移していない（計画書 §4・§8）。だから
 * `中途求人`（中途の公開求人件数）は今の asumo では**誰も埋めない**——採用構成が「不明」のまま
 * になるのは仕様で、推測で埋めない（lib/signals/mix.ts）。
 *
 * ── 年度のズレ（lib/research/media.ts の注記） ─────────────────────────
 * マイナビの `/28/` の会社概要・採用データは「マイナビ2027の内容の抜粋」で、**1サイクル前の事実**。
 * poc の卒年面キーは URL の卒年そのものだが、asumo の MediaExtract は `isPreviousCycle` を持つので、
 * 卒年面のキーは**実際のサイクル**（/28/ なら 27）にする。ここを URL の年のまま置くと、
 * 「27卒の募集人数」を「28卒の募集人数」として前年比を取り、存在しない増員を言うことになる。
 */
export function finding(signal, v) {
    const s = Math.max(0, Math.min(1, Number.isFinite(v.strength) ? v.strength : 0));
    return {
        signal,
        strength: Math.round(s * 100) / 100,
        level: v.level,
        quote: String(v.quote ?? "").slice(0, 300),
        evidence: v.evidence,
        detail: v.detail ?? {},
    };
}
/* ============================ 共通の小道具 ============================ */
/** 卒年の2桁キー（2027 → "27"）。卒年面のキーと定着率の表（入社年）を行き来するのに使う。 */
export function gradKeyOf(year) {
    return String(year % 100).padStart(2, "0");
}
/** 卒年面を「卒年の新しい順」に並べる（28卒面 → 27卒面）。 */
export function sortedFaces(faces) {
    return Object.entries(faces ?? {})
        .filter(([, f]) => f && typeof f === "object")
        .map(([gy, f]) => ({ gy: parseInt(gy, 10), ...f }))
        .filter((f) => Number.isFinite(f.gy))
        .sort((a, b) => b.gy - a.gy);
}
/** 比較に使う募集人数の代表値。範囲は**下限**（上振れ表記で増加を作らないため）。 */
export function headcountValue(h) {
    return h && Number.isFinite(h.下限) ? h.下限 : null;
}
/* ============================ 事業所欄 → 広がり ============================ */
import { PREF_STEMS as PREFS } from "./mcconst.js";   // 「県」を外した47の形。中身は server/mcconst.js（決まった言葉の一覧。前は同じ並びの写し）
const SITE_WORD_RE = /支社|支店|営業所|出張所|事業所|工場|センター|ステーション|店(?![舗長員])/g;
/**
 * 事業所欄の文面から「どれだけ広く構えているか」を数える（poc の mynavi-face.js parseOffices の数え方）。
 *
 * 拠点の書き方は「支店・営業所」を並べる社と、地名だけを並べる社に分かれる。語数だけで数えると
 * 後者が1拠点になる（poc 実測: 28都市を並べる社が拠点1になった）ので、列挙の数とも比べて大きいほうを採る。
 * asumo の会社概要の値は `<br>` が「・」に置き換わっている（lib/research/outline.ts の cellText）ので、
 * 列挙の区切りに「・」も入れる。
 */
export function officeFootprint(text) {
    const sec = String(text ?? "").normalize("NFKC").trim();
    if (!sec)
        return null;
    const 拠点語数 = (sec.match(SITE_WORD_RE) ?? []).length;
    const 都道府県数 = PREFS.filter((p) => sec.includes(p)).length;
    const 店舗数 = (sec.match(/店(?![舗長員])/g) ?? []).length;
    const 列挙数 = sec
        .split(/[、,／・]/)
        .map((x) => x.trim())
        .filter((x) => x.length >= 2 && x.length <= 14).length;
    return {
        拠点規模: Math.max(拠点語数, 列挙数),
        店舗数,
        都道府県数,
        海外: /海外|＜海外＞|【海外】/.test(sec),
        引用: sec.replace(/\n/g, " ").slice(0, 160),
    };
}
/* ============================ 初任給 ============================ */
/**
 * 初任給欄の文面から「大卒の月額（円）」を読む。**最大値ではなく大卒の額**を代表にする
 * （院卒・高専卒が並ぶ欄で最大値を採ると、年ごとに載せる学歴が変わっただけで「引き上げ」になる）。
 * poc の parseStartingPay と同じ範囲（12万〜90万円）の外は読み違いとして捨てる。
 * asumo の媒体ページには「22万円」表記もあるので、万円表記も読む。
 */
export function startingPayOf(raw) {
    const s = String(raw ?? "").normalize("NFKC").replace(/,/g, "");
    if (!s.trim())
        return null;
    const yen = (re) => {
        const m = re.exec(s);
        return m ? Number(m[1]) : null;
    };
    const man = (re) => {
        const m = re.exec(s);
        return m ? Math.round(Number(m[1]) * 10000) : null;
    };
    const 額 = yen(/(?:大卒|大学卒|学部卒)[^0-9]{0,40}?(\d{5,7})\s*円/) ??
        man(/(?:大卒|大学卒|学部卒)[^0-9]{0,40}?(\d{2}(?:\.\d{1,2})?)\s*万円/) ??
        yen(/(\d{5,7})\s*円/) ??
        man(/(\d{2}(?:\.\d{1,2})?)\s*万円/);
    if (!額 || 額 < 120000 || 額 > 900000)
        return null;
    const 実績年 = /(20\d{2})年\s*0?(\d{1,2})月(?:実績|予定)/.exec(s)?.[1] ?? "";
    return { 大卒月額: 額, 実績年, 引用: s.slice(0, 120) };
}
/* ============================ MediaExtract → ev ============================ */
/**
 * 媒体の掲載内容が**実際にどの卒年のサイクルのものか**。
 * マイナビは会社概要・採用データとも前年サイクルの内容を載せる（lib/research/media.ts の isPreviousCycle）。
 */
export function cycleYearOf(m) {
    if (m.sourceGradYear == null || !Number.isFinite(m.sourceGradYear))
        return null;
    return m.isPreviousCycle ? m.sourceGradYear - 1 : m.sourceGradYear;
}
/** 「10～15名」の上限。範囲でなければ下限と同じ。 */
function upperOf(text, lower) {
    const m = /(\d{1,4})\s*[~〜～-]\s*(\d{1,4})\s*名/.exec(String(text ?? "").normalize("NFKC").replace(/,/g, ""));
    return m ? Math.max(lower, Number(m[2])) : lower;
}
/** lib/research/outline.ts の CompanyOutline（値＋原文）から、ここで使う数字だけを取り出す。 */
export function outlineFactsOf(o) {
    if (!o)
        return null;
    return {
        revenueManYen: o.revenueManYen?.value ?? null,
        capitalManYen: o.capitalManYen?.value ?? null,
        employees: o.employees?.value ?? null,
        offices: o.offices?.value ?? null,
        business: o.business?.value ?? null,
    };
}
/**
 * asumo が読んだ媒体の企業ページ（MediaExtract）を、判定の入力（ev の形）に並べ替える。
 *
 * **読めなかったものは入れない**（null / 空）。ここで空欄を推測で埋めると、判定の側が
 * 「欠測」と「検知なし」を区別できなくなる。卒年面は1つだけ（asumo は1社につき媒体URLを1本
 * しか持たない）——2面の比較（前年比・次年度面の始動）は、過去の観測と合わせて初めて言える
 * （lib/signals/media-intent.ts が company_snapshots の履歴と合流させる）。
 */
export function evidenceFromMedia(media, opts = {}) {
    const ev = {};
    const cycle = cycleYearOf(media);
    if (cycle != null) {
        const planned = media.planned;
        const face = {
            卒年: gradKeyOf(cycle),
            url: opts.url ?? "",
            募集人数: planned && planned.value != null
                ? { 下限: planned.value, 上限: upperOf(planned.text, planned.value), 表記: planned.text, 確度: "強" }
                : null,
            初任給: startingPayOf(media.quotes.find((q) => q.label === "初任給")?.value),
        };
        if (face.募集人数 || face.初任給)
            ev.卒年面 = { [gradKeyOf(cycle)]: face };
    }
    // 若者雇用促進法の開示欄。3つとも読めた年だけを定着率の系列にする（「ー」を0にしない）。
    const retention = media.hiring
        .filter((h) => h.hired != null && h.left != null && h.retention != null)
        .map((h) => ({ 年: h.year, 採用者: h.hired, 離職者: h.left, 定着率: h.retention }));
    if (retention.length)
        ev.定着 = { 系列: retention };
    const hires = media.hiring.filter((h) => h.hired != null).map((h) => ({ 年: h.year, 人数: h.hired }));
    if (hires.length)
        ev.採用実績系列 = hires;
    // 本文として持つのは、ラベルつきで読めた引用だけ（ページ全体の本文は持っていない・持ち出さない）。
    const text = media.quotes.map((q) => `${q.label}：${q.value}`).join("\n");
    if (text)
        ev.掲載本文 = text;
    const o = opts.outline ?? null;
    if (o) {
        const 売上高 = o.revenueManYen != null && o.revenueManYen > 0 ? o.revenueManYen * 10000 : null;
        const 従業員数 = o.employees != null && o.employees > 0 ? o.employees : null;
        const 資本金 = o.capitalManYen != null && o.capitalManYen > 0 ? o.capitalManYen * 10000 : null;
        if (売上高 || 従業員数 || 資本金) {
            ev.会社データ = {
                売上高,
                資本金,
                従業員数,
                一人当たり売上: 売上高 && 従業員数 ? Math.round(売上高 / 従業員数) : null,
            };
        }
        const fp = officeFootprint(o.offices);
        if (fp)
            ev.拠点 = fp;
        if (o.business)
            ev.事業内容 = o.business;
    }
    if (opts.industry)
        ev.業種 = String(opts.industry);
    return ev;
}


/* ################################ 前年の採用の失敗（ASUMO lib/signals/failure.ts） ################################ */
/**
 * 昨年度の採用失敗シグナル（poc の S22〜S25 / intent/failure-signals.js の移植）。純関数だけ。
 *
 * ── なぜ「昨年度の失敗」を独立に見るのか（poc・ユーザー確定 2026-09-18） ─────────
 * 「昨年度の採用がうまくいかなかった」ことが、いま動く理由としていちばん強い。
 * 秋採用・追加募集（asumo の autumnHiring）や採用数増（headcountUp）は**その結果**であって、
 * 原因そのものではない。ここは原因を直接名指しする層。
 *
 * asumo の recruitFailed は採用ページの**差分**から立てていて、掲載面の**開示数値**
 * （若者雇用促進法の「過去3年間の新卒採用者数・離職者数・定着率」）は見ていなかった。
 * 開示は poc の実測（2026-09・無作為6社）で6社とも掲載されていた＝「何人採れて何人辞めたか」が
 * 数字で出る唯一の欄。だから同じトリガー（recruitFailed）に、別の入口として足す。
 *
 * ── 設計の肝（poc から引き継ぐ） ─────────────────────────────
 *   - 「採れなかった」と「絞った」は公開情報では見分けられない。数字が下がっただけのときは
 *     強度を上げず、トークで確認しに行く（引用にもその旨を書く・asumo では inferred にする）。
 *   - 定着率の開示は年に1回しか更新されない。開示年が古い社は強度を割り引く。
 *   - 重みは営業仮説であり受注確率ではない。
 *
 * どのシグナルがどのトリガーに載るかは lib/signals/intent-map.ts（写像表は1枚だけ）。
 */
/**
 * 担当者に出たあとの最初の1問（poc の FAILURE_TALK）。lib/signals/talk.ts の probeFor が
 * トリガー共通の問いより先にこちらを使う（根拠の形がトリガーの定型に合わないため）。
 */
export const FAILURE_TALK = {
    lastYearShortfall: "昨年度の新卒採用は、当初の計画に対してどのくらい充足されましたか。" +
        "足りなかった分を今年の母集団でどう取り返すかというところで、お話しできる事例があります。",
    planOverActual: "昨年度の新卒採用は、当初の計画に対してどのくらい充足されましたか。" +
        "足りなかった分を今年の母集団でどう取り返すかというところで、お話しできる事例があります。",
    earlyTurnover: "入社後の早期離職について、いま何か手を打たれていますか。" +
        "内定から入社までの接触量で歩留まりが変わった事例をご紹介できます。",
    shortfallVoice: "昨年度の採用で、いちばん苦しかった工程はどこでしたか。" +
        "母集団か、選考中の離脱か、内定辞退かで打ち手が変わるので、そこから伺えればと思います。",
    hireDowntrend: "新卒の入社人数が前年から変わっていますが、これは計画を絞られたのでしょうか、" +
        "それとも採りきれなかった側でしょうか。",
};
/* ============================ 材料 ============================ */
/**
 * 掲載面から取れた「新卒入社の実数」の年系列（新しい順）。定着率の開示欄を第一とし、
 * 無ければ採用実績の年系列（"2026年26名/2025年33名" または配列）を使う。
 */
export function hireActuals(ev = {}) {
    const ret = ev.定着?.系列;
    if (ret && ret.length) {
        return {
            出所: "定着率開示",
            系列: [...ret].sort((a, b) => b.年 - a.年).map((r) => ({ 年: r.年, 人数: r.採用者 })),
        };
    }
    const src = ev.採用実績系列;
    const out = [];
    const seen = new Set();
    if (Array.isArray(src)) {
        for (const r of src) {
            if (!Number.isFinite(r?.年) || !Number.isFinite(r?.人数) || seen.has(r.年))
                continue;
            seen.add(r.年);
            out.push({ 年: r.年, 人数: r.人数 });
        }
    }
    else {
        for (const m of String(src ?? "").matchAll(/(20\d{2})\s*年\D{0,4}?(\d{1,4})\s*名/g)) {
            if (seen.has(+m[1]))
                continue;
            seen.add(+m[1]);
            out.push({ 年: +m[1], 人数: +m[2] });
        }
    }
    out.sort((a, b) => b.年 - a.年);
    return out.length ? { 出所: "採用実績", 系列: out } : null;
}
/** 今年度の募集人数（下限）。卒年面 → 掲載の採用予定人数の順に見る。 */
export function currentPlan(ev = {}) {
    const faces = sortedFaces(ev.卒年面).filter((f) => f.募集人数 && Number.isFinite(f.募集人数.下限));
    if (faces.length)
        return { 人数: faces[0].募集人数.下限, 表記: faces[0].募集人数.表記, 卒年: faces[0].gy };
    const n = /^(\d{1,4})\s*(?:名|人)?$/.exec(String(ev.採用予定人数 ?? "").normalize("NFKC").replace(/,/g, "").trim());
    return n ? { 人数: +n[1], 表記: `${n[1]}名`, 卒年: null } : null;
}
/* ============================ S22 昨年度の採用計画が未充足 ============================ */
/**
 * 一番言いたいこと。**計画（募集人数）と結果（入社実数）の差**で言う。
 * 前年の募集人数が前回観測に残っている社だけが「確定」になる（1周目は傍証止まり＝仕様）。
 *
 * asumo では2つに分けて返す（確からしさの言い方が違うため）:
 *   lastYearShortfall … 前年の計画と実績が両方数字で出た（observed・言い切ってよい）
 *   planOverActual    … 今年度の募集人数が昨年度の実績を上回るだけ（inferred・積み残しか増員かは確認）
 */
export function detectShortfall(ev, prev) {
    const act = hireActuals(ev);
    if (!act)
        return null;
    const 昨年 = act.系列[0];
    if (!昨年 || !Number.isFinite(昨年.人数))
        return null;
    const 前年計画面 = prev?.卒年面?.[gradKeyOf(昨年.年)];
    const 前年計画 = 前年計画面?.募集人数 && Number.isFinite(前年計画面.募集人数.下限) ? 前年計画面.募集人数.下限 : null;
    if (前年計画 != null && 前年計画 > 0 && 昨年.人数 < 前年計画) {
        const 充足率 = 昨年.人数 / 前年計画;
        let strength;
        let level;
        if (充足率 <= 0.6) {
            strength = 1;
            level = "確定(昨年度の入社が計画の6割以下)";
        }
        else if (充足率 <= 0.85) {
            strength = 0.8;
            level = "確定(昨年度の採用計画が未充足)";
        }
        else {
            strength = 0.6;
            level = "強(昨年度の採用計画にわずかに届かず)";
        }
        return finding("lastYearShortfall", {
            strength,
            level,
            quote: `${昨年.年}年入社の募集人数${前年計画}名に対し実績${昨年.人数}名` +
                `（充足率${Math.round(充足率 * 100)}%／出所:${act.出所}・前回観測の掲載面）`,
            evidence: `募集${前年計画}名に対して${昨年.年}年の入社が${昨年.人数}名だった`,
            detail: { year: 昨年.年, plan: 前年計画, actual: 昨年.人数, fillRate: Math.round(充足率 * 100), source: act.出所 },
        });
    }
    // 前年の計画が手元に無い社（1周目）: 今年度の募集人数と昨年度の実績を並べる。
    // 「今年これだけ採ると言っているのに、昨年はこれしか採れていない」＝積み残しの傍証。
    // 増員計画そのものは別のシグナル（採用数増）が採るので、ここは“差がついている”ことだけを弱く言う。
    const plan = currentPlan(ev);
    if (!plan || !Number.isFinite(plan.人数) || plan.人数 <= 昨年.人数)
        return null;
    const 差 = plan.人数 - 昨年.人数;
    const 倍率 = 昨年.人数 > 0 ? plan.人数 / 昨年.人数 : Infinity;
    let strength;
    let level;
    if ((倍率 >= 1.5 || 昨年.人数 === 0) && 差 >= 3) {
        strength = 0.65;
        level = "中(今年度の募集人数が昨年度実績を大きく上回る)";
    }
    else if (差 >= 2) {
        strength = 0.45;
        level = "弱(今年度の募集人数が昨年度実績を上回る)";
    }
    else
        return null;
    const planLabel = plan.卒年 != null ? `${gradKeyOf(plan.卒年)}卒` : "今年度";
    return finding("planOverActual", {
        strength,
        level,
        quote: `今年度の募集人数${plan.表記}に対し、${昨年.年}年入社の実績は${昨年.人数}名（+${差}名／出所:${act.出所}）` +
            "＝昨年度の積み残しか増員かは架電で確認",
        evidence: `${planLabel}の募集人数（${plan.表記}）が${昨年.年}年の入社実績（${昨年.人数}名）を上回っている`,
        detail: { year: 昨年.年, plan: plan.人数, actual: 昨年.人数, diff: 差, source: act.出所, planUnknown: 1 },
    });
}
/* ============================ S23 直近入社の早期離職 ============================ */
/**
 * 若者雇用促進法の開示欄。「採ったのに残らなかった」＝昨年度の採用の失敗そのもの。
 *
 * ★ asumo で足した守り: **採用0名の年の定着率は読まない**。開示欄は採用0名の年を
 *   「0名 0名 0%」と書く会社がある（tests/research-media.test.ts の実ページ断片）。
 *   これを定着率0%と読むと「全員辞めた会社」を捏造する。
 */
export function detectTurnover(ev, now) {
    const rows = (ev.定着?.系列 ?? []).filter((r) => r.採用者 > 0).sort((a, b) => b.年 - a.年);
    if (!rows.length)
        return null;
    const 最新 = rows[0];
    const 平均 = rows.reduce((a, x) => a + x.定着率, 0) / rows.length;
    // 開示は年1回。古い開示は“今の状態”とは限らないので割り引く。
    const 古さ = now.getFullYear() - 最新.年;
    const 鮮度 = 古さ <= 1 ? 1 : 古さ === 2 ? 0.8 : 0.6;
    // 「100%未満なら立てる」にすると、57名採って2名辞めた社（96.5%）まで拾う。
    // 定着率96%は良い方の数字で、これを失敗として架電すると最初の一言で外す。
    // poc 実測8社では 96.5% と 87.5% が混ざっていた。92%を境にして良い側は採らない。
    let strength;
    let level;
    let evidence = `${最新.年}年入社の方の定着率が${最新.定着率}%（${最新.採用者}名中${最新.離職者}名が離職）と開示されている`;
    if (最新.定着率 <= 70) {
        strength = 1;
        level = `確定(${最新.年}年入社の定着率${最新.定着率}%)`;
    }
    else if (最新.定着率 <= 85) {
        strength = 0.8;
        level = `強(${最新.年}年入社の定着率${最新.定着率}%)`;
    }
    else if (最新.定着率 <= 92) {
        strength = 0.45;
        level = `中(${最新.年}年入社の定着率${最新.定着率}%)`;
    }
    else if (平均 <= 85) {
        strength = 0.4;
        level = `弱(過去3年平均の定着率${Math.round(平均)}%)`;
        evidence = `過去${rows.length}年の新卒の定着率が平均${Math.round(平均)}%と開示されている`;
    }
    else
        return null;
    return finding("earlyTurnover", {
        strength: strength * 鮮度,
        level: 古さ >= 2 ? `${level}／${古さ}年前の開示` : level,
        quote: "新卒入社の定着率: " +
            rows.map((r) => `${r.年}年 採用${r.採用者}名・離職${r.離職者}名・定着${r.定着率}%`).join(" ／ ") +
            "（マイナビ掲載面の開示欄）",
        evidence,
        detail: {
            year: 最新.年,
            retention: 最新.定着率,
            hired: 最新.採用者,
            left: 最新.離職者,
            average: Math.round(平均),
            disclosureAge: 古さ,
        },
    });
}
/** 掲載本文と根拠資料から S24 を探す（poc の detectVoice）。 */
export function detectVoice(ev) {
    for (const raw of [String(ev.掲載本文 ?? ""), ...(ev.インテント資料 ?? []).map((d) => String(d?.text ?? ""))]) {
        const f = findShortfallVoice(raw);
        if (f)
            return f;
    }
    return null;
}
/* ============================ S25 新卒入社数の減少 ============================ */
/** 「採れなかった」のか「絞った」のかは公開情報では分からない。強く採らず、架電で確認する。 */
export function detectDowntrend(ev) {
    const act = hireActuals(ev);
    if (!act || act.系列.length < 2)
        return null;
    const [cur, prev] = act.系列;
    if (!(prev.人数 > 0) || cur.人数 >= prev.人数)
        return null;
    const 減 = prev.人数 - cur.人数;
    const 減率 = 減 / prev.人数;
    // 16名→15名のような揺れまで拾うと、poc 実測8社中5社が「入社数減」で立つ。
    // 毎年ぴったり同じ人数を採る会社の方が珍しいので、そこはシグナルではなくノイズ。
    if (cur.人数 > 0 && 減率 < 0.15 && 減 < 3)
        return null;
    let strength;
    let level;
    if (cur.人数 === 0) {
        strength = 0.9;
        level = `確定(${cur.年}年の新卒入社が0名)`;
    }
    else if (減率 >= 0.5) {
        strength = 0.75;
        level = `強(${cur.年}年の入社が前年から半減)`;
    }
    else if (減率 >= 0.25) {
        strength = 0.5;
        level = "中(入社数が前年から25%以上減)";
    }
    else {
        strength = 0.3;
        level = "弱(入社数が前年から減少)";
    }
    return finding("hireDowntrend", {
        strength,
        level,
        quote: `新卒入社数 ${prev.年}年${prev.人数}名 → ${cur.年}年${cur.人数}名（−${減}名／出所:${act.出所}）` +
            "＝採りきれなかったのか計画を絞ったのかは架電で確認",
        evidence: `新卒の入社が${prev.年}年の${prev.人数}名から${cur.年}年の${cur.人数}名に減っている`,
        detail: { current: cur.人数, previous: prev.人数, diff: -減, dropRate: Math.round(減率 * 100), year: cur.年, source: act.出所 },
    });
}
/**
 * 昨年度の採用失敗シグナル（S22〜S25）をまとめて判定する。
 * prev は前回観測の卒年面（前年の募集人数が残っている社だけ「計画に対して何人足りなかったか」が確定になる）。
 */
export function detectFailureSignals(ev = {}, opts) {
    return [
        detectShortfall(ev, opts.prev ?? null),
        detectTurnover(ev, opts.now),
        detectVoice(ev),
        detectDowntrend(ev),
    ].filter((x) => !!x);
}


/* ################################ 卒年面（ASUMO lib/signals/face.ts） ################################ */
/**
 * 卒年面シグナル（poc の S17〜S21 / intent/face-signals.js の移植）＋卒年面どうしの前年比。純関数だけ。
 *
 * ── ここで初めて言えるようになること（poc） ────────────────────────
 * マイナビは企業IDが卒年をまたいで安定しているので、同じ会社の「27卒面」と「28卒面」を並べられる。
 *   - **履歴ゼロでも前年比が言える**（2面の募集人数を並べるだけ。asumo の差分エンジンは1周待たないと言えない）
 *   - 応募の受け口が手作業かどうか・選考が何段あるか（＝応募者の状態管理コスト）
 *
 * ── asumo で実際に効かせているもの ─────────────────────────────
 * 判定は5本とも移したが、**入力が揃っているものだけ**をトリガーに載せる（lib/signals/intent-map.ts）:
 *   faceHeadcountUp（卒年面どうしの募集人数の増加 → planExpanded）… 媒体の募集人数から言える
 *   payRaise（初任給の引き上げ → newInvestment）… 媒体の初任給欄を前回観測と比べて言える
 * それ以外（手作業動線・次年度面の始動・多段選考・コース複線）は、asumo の媒体パーサ
 * （lib/research/media.ts）がまだ「エントリー方法」「最終更新日」「募集コース」を構造として持っていない。
 * 入力が無いときは**立てない**（欠測を「検知なし」と混同しない）。パーサに項目が増えたら
 * evidenceFromMedia（lib/signals/evidence.ts）で埋めるだけで動く。
 * 手作業動線・多段選考・コース複線は**状態（構造）**であって出来事ではない——トリガーに載せるなら
 * 腐らない thinHrTeam 側になるが、状態が解消しても古いイベントが残り続ける（repo の読み出しは
 * 「最新の1件」を採るだけで取り消しが無い）。載せる前にその扱いを決める必要がある（人の判断）。
 *
 * 重みは営業仮説であり受注確率ではない（poc と同じ方針）。
 */
/** 担当者に出たあとの最初の1問（poc の FACE_TALK）。 */
export const FACE_TALK = {
    manualEntry: "応募の受け付けから面接のご案内まで、いまはどなたが手で対応されていますか。",
    nextFaceLive: "次の卒年の準備で、いちばん手が足りなくなりそうな工程はどこでしょうか。",
    selectionLoad: "選考の各段階で、学生の状況はどのように追われていますか。",
    payRaise: "採用の条件を見直された背景と、今年の目標人数を伺えますか。",
    courseMulti: "コースごとの応募者を、いまはどのように分けて管理されていますか。",
};
function daysSince(dateStr, now) {
    const m = /(20\d{2})[/\-年](\d{1,2})[/\-月](\d{1,2})/.exec(String(dateStr ?? ""));
    if (!m)
        return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (!Number.isFinite(d.getTime()))
        return null;
    return Math.max(0, Math.round((now.getTime() - d.getTime()) / 86400000));
}
/* ---- S17 応募受付が手作業動線 ----
   マイナビ経由だけの社は応募データが媒体側に揃う。そこにメール/電話/郵送が混じると
   応募者が担当者の受信箱に散る＝MOCHICA が解く問題そのもの。poc 実測では25社中1社と稀で、
   稀であることがそのままシグナルの価値になる。 */
export function detectManualEntry(faces) {
    const f = faces.find((x) => x.エントリー && x.エントリー.手作業.length);
    if (!f || !f.エントリー)
        return null;
    const routes = f.エントリー.手作業;
    const 重い = routes.filter((r) => r === "メール" || r === "郵送" || r === "FAX");
    const strength = 重い.length >= 2 ? 1 : 重い.length === 1 ? 0.8 : 0.5;
    return finding("manualEntry", {
        strength,
        level: 重い.length >= 2
            ? "確定(複数の手作業経路で応募を受けている)"
            : 重い.length === 1
                ? "強(手作業経路で応募を受けている)"
                : "中(自社フォーム・電話での受付)",
        quote: `${f.gy}卒面のエントリー方法に「${routes.join("・")}」の記載` +
            (f.エントリー.媒体経由 ? "（マイナビ経由と併用）" : "") +
            `: ${f.エントリー.引用.slice(0, 80)}`,
        evidence: `エントリーを${routes.join("・")}で受け付けている`,
        detail: { gradYear: f.gy, routes: routes.join("・"), viaMedia: f.エントリー.媒体経由 ? 1 : 0, url: f.url ?? "" },
    });
}
/* ---- S18 次年度卒面の始動・先行更新 ----
   次の卒年の面を現行面より新しく触っている＝来期の採用設計を今まさに作っている（asumo の cycleStarted）。
   poc 実測（200社・2026-09）: 「次年度面が直近21日以内に更新」だけなら40%が該当し、しかも
   「掲載面を直近更新」と同じことを二度数えるだけになる。そこで「次年度面のほうが現行面より新しい」
   ＝卒年の主戦場が移ったケースだけを採る。 */
const 先行余裕日 = 14;
export function detectNextFaceLive(faces, now) {
    if (faces.length < 2)
        return null;
    const [next, cur] = faces;
    const dNext = daysSince(next.更新日, now);
    const dCur = daysSince(cur.更新日, now);
    if (dNext == null || dCur == null)
        return null;
    const 先行日数 = dCur - dNext; // 次年度面が何日ぶん新しいか
    if (先行日数 <= 0)
        return null; // 現行面のほうが新しい＝まだ移っていない
    let strength;
    let level;
    if (先行日数 >= 先行余裕日 && dNext <= 14) {
        strength = 1;
        level = `確定(${next.gy}卒面を直近${dNext}日で更新・現行面より${先行日数}日新しい)`;
    }
    else if (先行日数 >= 先行余裕日) {
        strength = 0.7;
        level = `強(${next.gy}卒面が現行面より${先行日数}日新しい)`;
    }
    else {
        strength = 0.4;
        level = `中(${next.gy}卒面をわずかに先行更新)`;
    }
    return finding("nextFaceLive", {
        strength,
        level,
        quote: `${next.gy}卒面の最終更新日 ${next.更新日}（${dNext}日前）` +
            `／${cur.gy}卒面は ${cur.更新日}（${dCur}日前）` +
            "＝次の卒年の採用設計を今つくっている",
        evidence: `${next.gy}卒の掲載を${dNext}日前に更新されている`,
        detail: { nextYear: next.gy, nextDays: dNext, currentDays: dCur, gradYear: `${next.gy}卒`, url: next.url ?? "" },
    });
}
/* ---- S19 選考プロセスの多段化 ----
   段数＝応募者の状態が何回変わるか。多いほど「誰がどこにいるか」の管理が破綻しやすい。 */
export function detectSelectionLoad(faces) {
    const f = faces.find((x) => x.選考フロー && x.選考フロー.選考段数);
    if (!f || !f.選考フロー)
        return null;
    const { 選考段数, 面接回数, 段 } = f.選考フロー;
    // poc 実測（200社・2026-09）の分布: 選考段数は4段が最頻（56社/28%）、5段以上は18社。
    // 最頻値をシグナルにすると順位が作れないので、4段は採らず5段以上・面接3回以上だけを採る。
    if (選考段数 < 5 && 面接回数 < 3)
        return null;
    let strength;
    let level;
    if (選考段数 >= 5 && 面接回数 >= 3) {
        strength = 1;
        level = "確定(5段以上かつ面接3回以上)";
    }
    else if (選考段数 >= 6 || 面接回数 >= 4) {
        strength = 0.8;
        level = "強(選考が際立って長い)";
    }
    else {
        strength = 0.55;
        level = 選考段数 >= 5 ? "中(5段の選考)" : "中(面接3回)";
    }
    return finding("selectionLoad", {
        strength,
        level,
        quote: `${f.gy}卒面の選考フローが${選考段数}段（面接${面接回数}回）: ${段.join("→")}`,
        evidence: `選考を${選考段数}段（面接${面接回数}回）で組まれている`,
        detail: { gradYear: f.gy, stages: 選考段数, interviews: 面接回数, url: f.url ?? "" },
    });
}
/* ---- S20 初任給の引き上げ ----
   初任給は「2025年04月実績」のように“前年の実績”として書かれる欄で、マイナビは次年度面にも
   同じ数字をそのまま載せる。poc 実測（両面で金額が取れた19社）では卒年面どうしの差は全社ゼロ
   ＝2面の比較では原理的に検知できない。だから比較相手は**前回観測**（同じ卒年面の金額）。
   初回観測では立たない（仕様）。 */
export function detectPayRaise(faces, prevFaces) {
    const cur = faces.find((f) => f.初任給 && f.初任給.大卒月額);
    if (!cur || !cur.初任給)
        return null;
    const 今回 = cur.初任給.大卒月額;
    // 同じ卒年面の前回額と比べる（卒年が違うと実績年も違うため比較しない）
    const 前回 = prevFaces?.[String(cur.gy)]?.初任給;
    if (前回 == null || !Number.isFinite(前回))
        return null;
    const 差 = 今回 - 前回;
    if (差 <= 0)
        return null;
    const 率 = 差 / 前回;
    let strength;
    let level;
    if (率 >= 0.05) {
        strength = 1;
        level = "確定(初任給を5%以上引き上げ)";
    }
    else if (率 >= 0.02) {
        strength = 0.75;
        level = "強(初任給を2%以上引き上げ)";
    }
    else {
        strength = 0.4;
        level = "弱(初任給を微増)";
    }
    return finding("payRaise", {
        strength,
        level,
        quote: `${cur.gy}卒面の初任給が前回観測 ${前回.toLocaleString()}円 → 今回 ${今回.toLocaleString()}円` +
            `（+${差.toLocaleString()}円 / +${Math.round(率 * 1000) / 10}%）＝採用への投資判断`,
        evidence: `初任給を${前回.toLocaleString()}円から${今回.toLocaleString()}円に引き上げられている`,
        detail: { gradYear: cur.gy, current: 今回, previous: 前回, diff: 差, rate: Math.round(率 * 1000) / 10, url: cur.url ?? "" },
    });
}
/* ---- S21 募集コースの複線化 ---- */
export function detectCourseMulti(faces) {
    const f = faces.find((x) => x.募集コース && x.募集コース.コース数);
    if (!f || !f.募集コース)
        return null;
    const n = f.募集コース.コース数;
    if (n < 3)
        return null; // 1〜2コースは普通
    const prev = faces.find((x) => x.gy !== f.gy && x.募集コース && x.募集コース.コース数);
    const 増 = prev?.募集コース ? n - prev.募集コース.コース数 : 0;
    let strength;
    let level;
    if (増 > 0) {
        strength = 1;
        level = `確定(コースを${増}本増やした)`;
    }
    else if (n >= 5) {
        strength = 0.7;
        level = "強(5コース以上の並行募集)";
    }
    else {
        strength = 0.45;
        level = "中(3〜4コースの並行募集)";
    }
    return finding("courseMulti", {
        strength,
        level,
        quote: `${f.gy}卒面の募集コースが${n}本` +
            (prev?.募集コース ? `（${prev.gy}卒面は${prev.募集コース.コース数}本）` : "") +
            "＝コース別に応募者を分けて追う必要がある",
        evidence: `${n}つのコースで並行して募集されている`,
        detail: { gradYear: f.gy, courses: n, previousCourses: prev?.募集コース?.コース数 ?? 0, added: 増, url: f.url ?? "" },
    });
}
/** 卒年面から S17〜S21 を判定する（poc の detectFaceSignals）。卒年面が無ければ空。 */
export function detectFaceSignals(ev = {}, opts) {
    const faces = sortedFaces(ev.卒年面);
    if (!faces.length)
        return [];
    return [
        detectManualEntry(faces),
        detectNextFaceLive(faces, opts.now),
        detectSelectionLoad(faces),
        detectPayRaise(faces, opts.prev?.卒年面 ?? null),
        detectCourseMulti(faces),
    ].filter((x) => !!x);
}
/* ============================ 卒年面どうしの募集人数（前年比） ============================ */
/**
 * 卒年面から「前年比の募集人数」を取り出す。**1面だけなら言わない**。
 * 採用“実績”の年系列があるならそちらが優先される（poc の detectAll の順）——ここは
 * 実績が取れない社に、履歴なしで前年値を与えるためのもの。
 */
export function crossYearHeadcount(ev = {}) {
    const faces = sortedFaces(ev.卒年面).filter((f) => headcountValue(f.募集人数) != null);
    if (faces.length < 2)
        return null;
    const [next, cur] = faces;
    return {
        plan: headcountValue(next.募集人数),
        prevPlan: headcountValue(cur.募集人数),
        卒年: next.gy,
        前年: cur.gy,
        表記: `${cur.gy}卒 ${cur.募集人数.表記} → ${next.gy}卒 ${next.募集人数.表記}`,
    };
}
/**
 * 卒年面どうしの募集人数の増加（poc の S4「採用予定数の前年比増」を卒年面で言う形）。
 *
 * 強度の決め方は poc と同じ: ICP の「年6名以上」ライン（lib/icp の ICP.HIRE_MIN）をまたいだら確定、
 * 5割以上かつ+3名で強、2割以上かつ+2名で中、それ以外の増加は弱。減少・横ばいはシグナルにしない
 * （減少は資金リスク側の「採用縮小」が拾う＝加点と減点を同じ土俵に置かない）。
 */
export function detectFaceHeadcountUp(ev = {}) {
    const cross = crossYearHeadcount(ev);
    if (!cross)
        return null;
    const cur = cross.plan;
    const prev = cross.prevPlan;
    if (!(prev >= 0) || !(cur > 0))
        return null;
    const delta = cur - prev;
    if (delta <= 0)
        return null;
    const floor = HIRE_MIN;
    const ratio = prev > 0 ? cur / prev : Infinity;
    const ライン跨ぎ = prev < floor && cur >= floor;
    let strength;
    let level;
    if (ライン跨ぎ) {
        strength = 1;
        level = `確定(ICPの年${floor}名ラインをまたいだ)`;
    }
    else if (ratio >= 1.5 && delta >= 3) {
        strength = 0.85;
        level = "強(5割以上の増員)";
    }
    else if (ratio >= 1.2 && delta >= 2) {
        strength = 0.65;
        level = "中(2割以上の増員)";
    }
    else {
        strength = 0.4;
        level = "弱(微増)";
    }
    return finding("faceHeadcountUp", {
        strength,
        level,
        quote: `募集人数(${cross.前年}卒→${cross.卒年}卒)が前年比+${delta}名（${cross.表記}）` +
            (ライン跨ぎ ? `／年${floor}名ラインをまたいだ` : ""),
        evidence: `募集人数が${cross.前年}卒の${prev}名から${cross.卒年}卒の${cur}名に増えている`,
        // from/to/gradYear は lib/signals/talk.ts の planExpanded の問いがそのまま使う
        detail: { from: prev, to: cur, gradYear: `${cross.卒年}卒`, previousYear: `${cross.前年}卒`, crossesFloor: ライン跨ぎ ? 1 : 0 },
    });
}


/* ################################ 媒体からシグナルを起こす（ASUMO lib/signals/media-intent.ts の純関数の部分） ################################ */
// 卒年面は「卒年 → 募集人数・初任給」の履歴を持ち越す（1回に読めるのは1つの卒年の面だけなので、
//   前の卒年の値を残しておかないと「前年比」「初任給を上げた」が言えない）
function toPrevFace(f) {
    if (!f) return null;
    const 募集人数 = f.募集人数 ? { 下限: f.募集人数.下限, 上限: f.募集人数.上限, 表記: f.募集人数.表記 } : null;
    const 初任給 = f.初任給?.大卒月額 ?? null;
    return 募集人数 || 初任給 != null ? { 募集人数, 初任給 } : null;
}
function toGradFace(key, f) {
    return { 卒年: key, 募集人数: f.募集人数 ?? null, 初任給: f.初任給 != null ? { 大卒月額: f.初任給 } : null };
}
/** 履歴の卒年面と今回の卒年面を合わせる（同じ卒年は今回が勝つ）。 */
function mergedFaces(prev, cur) {
    const out = {};
    for (const [k, f] of Object.entries(prev)) out[k] = toGradFace(k, f);
    for (const [k, f] of Object.entries(cur ?? {})) if (f) out[k] = f;
    return out;
}
/**
 * 1社ぶんの媒体の観測から、シグナルと次回の比較相手を作る（純関数）。
 * 採用難の自社記載（shortfallVoice）はここでは起こさない（ASUMO と同じ。採用ページの巡回が拾う）。
 */
export function mediaIntent(v) {
    const prevFaces = v.prev?.faces ?? {};
    const full = { ...v.evidence, 卒年面: mergedFaces(prevFaces, v.evidence.卒年面) };
    const prevEv = { 卒年面: prevFaces };
    const findings = [
        ...detectFailureSignals(full, { now: v.now, prev: prevEv }).filter((f) => f.signal !== "shortfallVoice"),
        ...[detectFaceHeadcountUp(full)].filter((x) => !!x),
        // 初任給は今回読めた卒年面を前回の同じ卒年と比べる（履歴どうしを比べない）
        ...detectFaceSignals(v.evidence, { now: v.now, prev: prevEv }),
    ];
    const hits = findings.map((f) => hitFromFinding(f, v.observedAt, v.url)).filter((h) => !!h);
    const faces = { ...prevFaces };
    for (const [k, f] of Object.entries(v.evidence.卒年面 ?? {})) {
        const p = toPrevFace(f);
        if (p) faces[k] = p;
    }
    return { hits, findings, state: { v: 1, faces, evidence: v.evidence } };
}
/** 保存した媒体の控えを読む（壊れていたら null＝前回なし）。DB の JSONB はそのまま、文字列なら読み直す */
export function parseMediaState(j) {
    try {
        const s = typeof j === "string" ? JSON.parse(j || "{}") : j;
        return s && s.v === 1 && s.faces && s.evidence ? s : null;
    } catch { return null; }
}
/** 指紋。中身が同じなら「変わっていない」 */
export function mediaFingerprint(s) {
    return `media-v1|${createHash("sha1").update(JSON.stringify(s)).digest("hex").slice(0, 20)}`;
}

/* ################################ 1社ぶん読む（ASUMO lib/research/fetch.ts collectCompanyEvidence の ⓪ 求人媒体） ################################ */
/** 媒体の2枚（会社概要／採用データ）を1つにまとめる。空で上書きしない（採用実績は会社概要、募集人数は採用データにしか無い） */
function mergeMedia(a, b) {
    return {
        ...a,
        hiring: a.hiring.length ? a.hiring : b.hiring,
        planned: a.planned?.text ? a.planned : b.planned,
        plannedBreakdown: a.plannedBreakdown || b.plannedBreakdown,
        target: a.target || b.target,
        selection: a.selection || b.selection,
        documents: a.documents || b.documents,
        briefing: a.briefing || b.briefing,
        contactChannels: [...new Set([...a.contactChannels, ...b.contactChannels])],
        entryRoute: b.entryRoute.opsScore > a.entryRoute.opsScore ? b.entryRoute : a.entryRoute,
        quotes: [...a.quotes, ...b.quotes.filter((q) => !a.quotes.some((x) => x.label === q.label))],
        contactMails: [...new Set([...(a.contactMails || []), ...(b.contactMails || [])])].slice(0, 5),
        corpName: a.corpName || b.corpName || "",
    };
}
// マイナビは Crawl-delay 120秒。これより長いサイトは読まない（待ち時間がほかの会社を止めるため）
export const MEDIA_MAX_CRAWL_DELAY_MS = 180e3;
/**
 * 媒体の企業ページ（1社2枚）を読んで { media, url, outline } を返す。読めなければ { error }（例外は投げない）。
 * HTTP 200 でも、着いた先が終了ページ・ログイン中継・別の卒年の面なら読めなかったのと同じに扱う（mediaLandingProblem）。
 */
export async function fetchMediaSnapshot(mediaUrl, signal, { get = politeGet } = {}) {
    const ref = parseMediaUrl(mediaUrl);
    if (!ref) return { error: "求人媒体の企業ページの URL ではありません" };
    const queue = [ref.outlineUrl, ref.employmentUrl];
    let media = null, url = "", outline = null;
    const notes = [];
    for (let i = 0; i < queue.length; i++) {
        const u = queue[i];
        if (!u || signal?.aborted) continue;
        const r = (await get(u, { signal, maxCrawlDelayMs: MEDIA_MAX_CRAWL_DELAY_MS })) || {};
        const finalUrl = r.finalUrl || u;
        if (!r.html || r.blocked || r.error || mediaLandingProblem(u, finalUrl)) {
            // 採用データ（employment.html）はクエリ付きの URL へ転送される（robots で禁止＝取りに行かない）。
            //   同じ面はパス形式でも公開されているので、転送先の ID からそちらを組み立てて読む（ASUMO と同じ）
            const course = u === ref.employmentUrl && r.blocked && finalUrl !== u ? mynaviCourseUrlFromRedirect(ref, finalUrl) : "";
            if (course && !queue.includes(course)) { queue.push(course); continue; }
            notes.push(`${ref.kind}の企業ページ(${u})を読めませんでした${r.error ? `（${r.error}）` : ""}`);
            continue;
        }
        const e = extractMediaRecruit(r.html, ref, finalUrl);
        media = media ? mergeMedia(media, e) : e;
        if (!url) url = finalUrl;
        if (!outline) {
            const o = extractCompanyOutline(r.html, finalUrl);
            if (outlineHasAny(o)) outline = o;
        }
    }
    if (!media) return { error: notes.join(" / ").slice(0, 200) || `${ref.kind}の企業ページから読み取れる項目がありませんでした` };
    return { media, url, outline, kind: ref.kind };
}
