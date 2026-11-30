// mcats_vendor.js — 利用ATSの推定（ASUMO lib/ats → kinbot-for-mochica src/core/ats/vendor.ts を型だけ外して JS にしたもの。判定規則は変えていない。2026-11-30）
/**
 * エントリーページURL → 利用ATS（採用管理システム）判定（純ロジック・ネットワーク無し）。
 *
 * 移植元: saiyo_tantousha_poc `src/ats.js`（eb2a6401・2026-09-24 同期）。判定規則は変えていない。
 * cheerio は元から使っていない（本文マーカー・埋め込みリソースは生HTMLへの正規表現）ので、
 * lib/fetchx/extract.ts と同じ「正規表現で読む」作法のまま移せる。
 *
 * 用途: MOCHICA の営業前に「その企業がどのATSを使っているか」を機械判定する。
 *   - 競合ATS導入済み（sonar/i-web/AOL…）→ リプレイス提案・切替時期の見極め
 *   - ナビ媒体のみ / 自作フォーム（ATS未導入疑い）→ 新規導入の最有力
 *   - MOCHICA自身 → 既存顧客（除外）
 *
 * 判定は3系統。上ほど確度が高い:
 *   1) エントリーURLのホスト（例 career-cloud.asia → 採用一括かんりくん）
 *   2) リダイレクト後の最終URL（自社ドメイン → ATSへ飛ばす構成が多い）
 *   3) ページHTML内の埋め込み（iframe/script/form action のホスト、本文マーカー）
 *      → 自社サイトにフォームを埋め込む構成はホスト判定では取れないため必須。
 *
 * ★ ここで出るのは「ATSの**候補**」まで。**新卒で使っているか**の採否は lib/ats/scope.ts の
 *   gradeEvidence() が唯一の基準（旧ロジック「ホスト検出＝導入済み」は適合率45.7%だった）。
 *
 * poc との差分: poc は `data/ats-registry.json`（任意）で定義を足せたが、asumo ではファイルを読まない
 * （純関数にI/Oを持ち込まない）。ベンダーの追加は REGISTRY へのコード変更＝レビューを通す。
 */

// ---- 種別 ---------------------------------------------------------------
//  ats   : 採用管理システム（＝競合。リプレイス商談の対象）
//  media : 就職ナビ媒体（ATSではない。媒体経由エントリーのみ＝ATS未導入の可能性）
//  form  : 汎用フォーム／自作フォーム（ATS未導入の最有力シグナル）
//  sns   : SNS/スカウト媒体

export const KIND_LABEL = {
  ats: "採用管理システム",
  media: "ナビ媒体",
  form: "汎用フォーム",
  sns: "SNS/スカウト",
};

/**
 * ベンダー定義（poc の REGISTRY に、asumo 2026-10-07 の応募画面の実測で分かったホストを足したもの）。
 */
export const REGISTRY = [
  // ── 新卒ATS（競合） ────────────────────────────────────────────────
  { id: "kanrikun", name: "採用一括かんりくん", vendor: "HRクラウド株式会社", kind: "ats",
    hosts: ["career-cloud.asia"], htmlMarkers: ["採用一括かんりくん", "career-cloud.asia"],
    aliases: ["管理くん", "かんりくん", "管理君", "採用管理くん", "一括かんりくん", "career-cloud"],
    note: "新卒中心。エントリーフォームは career-cloud.asia 配下" },
  { id: "aol", name: "アクセスオンライン（AOL/AOLC）", vendor: "マイナビ", kind: "ats",
    hosts: ["axol.jp"], htmlMarkers: ["axol.jp"],
    aliases: ["AOL", "AOLC", "アクセスオンライン", "axol", "アクセスオンラインキャリア"],
    note: "マイナビ運営。job.axol.jp がマイページ、mail.axol.jp が送信元" },
  // 求人一覧は hrmos.co/pages/{企業ID}/jobs。新卒の応募ページは public.n-ats.hrmos.co/{企業}/(pages|jobs|events)/{ID}
  // （asumo 2026-10 実測: 採用ページのエントリー導線 58ページ。旧 tenantPath は n-ats の形を「ベンダー本体」と誤っていた）。
  // n-ats へのリンク41社の周辺文脈は 新卒18・新卒と中途が並ぶナビ7・読めない16・**中途0**
  // （同じ測り方で hrmos.co/pages は中途37社）。n-ats の画面はJS描画で本文から新卒を確かめられないので、
  // ホスト自体を新卒の証拠にする（newGradHosts）。
  { id: "hrmos", name: "HRMOS採用（ハーモス）", vendor: "ビズリーチ", kind: "ats",
    hosts: ["hrmos.co"], htmlMarkers: ["hrmos.co"], tenantPath: /^\/(?:pages\/[^/]+|[^/]+\/(?:pages|jobs|events)(?:\/|$))/,
    newGradHosts: ["n-ats.hrmos.co"],
    aliases: ["HRMOS", "HARMOS", "ハーモス", "HRMOS採用", "ハーモス採用"],
    note: "求人一覧は hrmos.co/pages/{企業ID}/jobs・新卒の応募は public.n-ats.hrmos.co" },
  // 応募者のマイページは mypage.<番号>.i-webs.jp/<企業><卒年>/（252社）・旧形 mypage.<番号>.i-web.jpn.com（17社）
  { id: "iweb", name: "i-web", vendor: "ヒューマネージ", kind: "ats",
    hosts: ["i-web.jp", "i-webs.jp", "i-web.jpn.com"], htmlMarkers: ["i-web.jp", "i-webs.jp"], tenantHost: true,
    // マイページの共通テンプレート（i-webs.jp 86ページ＋独自ドメイン saiyo.jp 5ページにだけ出る）
    pageFingerprints: [/^(?=[\s\S]*css3-mediaqueries-js\.googlecode\.com)(?=[\s\S]*clientType\s*==\s*["']SP["'])/],
    aliases: ["i-web", "iweb", "アイウェブ", "i-web NEXT"],
    note: "大手・大量応募向け。大企業比率が高い。マイページは mypage.<番号>.i-webs.jp/<企業><卒年>/" },
  // 応募者側のページは <企業>.snar.jp（340社）。sonar-ats.jp は製品サイト
  { id: "sonar", name: "sonar ATS", vendor: "Thinkings（ソフトバンクG）", kind: "ats",
    hosts: ["sonar-ats.jp", "snar.jp"], htmlMarkers: ["sonar-ats.jp", "sonar ATS"], tenantHost: true,
    // 応募画面の画像・CSSの配信元（snar.jp の89ページにだけ出る）
    pageFingerprints: [/sonarclient\.blob\.core\.windows\.net/],
    aliases: ["sonar", "sonarATS", "sonar ATS", "SONAR", "ソナー"],
    note: "新卒・中途一元。導入社数が多い主要競合。応募ページは <企業>.snar.jp" },
  // FRESHERS（新卒）は jsf.jposting.net/<企業>/mypage、CAREER（中途）は js0N.jposting.net/<企業>/u/（23社）
  { id: "jobsuite", name: "JobSuite（FRESHERS/CAREER）", vendor: "株式会社ステラス", kind: "ats",
    hosts: ["jobsuite.jp", "jposting.net"], htmlMarkers: ["jobsuite.jp", "JobSuite"],
    aliases: ["JobSuite", "ジョブスイート", "JobSuite FRESHERS", "ジョブスイートフレッシャーズ"],
    note: "応募ページは jposting.net（jsf.＝新卒 FRESHERS／js0N.＝中途 CAREER）" },
  { id: "jobcan", name: "ジョブカン採用管理", vendor: "株式会社DONUTS", kind: "ats",
    hosts: ["jobcan.jp", "jobcan.ne.jp"], htmlMarkers: ["ats.jobcan.jp"], tenantHost: true,
    aliases: ["ジョブカン", "jobcan", "ジョブカン採用管理"],
    note: "中小・アルバイト併用が多い。エントリーは ats.jobcan.jp" },
  // 応募ページは herp.careers/v1/<企業>（asumo 2026-10 実測: 25社・63ページ全部がこの形。旧 /x/ の形しか知らず全部ベンダー本体扱いだった）
  { id: "herp", name: "HERP Hire", vendor: "株式会社HERP", kind: "ats",
    hosts: ["herp.careers", "herp.cloud"], htmlMarkers: ["herp.careers"], tenantPath: /^\/(?:x|v1)\/[^/]+/,
    aliases: ["HERP", "ハープ", "HERP Hire"], note: "中途・IT寄り" },
  { id: "talentio", name: "Talentio", vendor: "株式会社タレンティオ", kind: "ats",
    hosts: ["talentio.com"], htmlMarkers: ["talentio.com"], aliases: ["Talentio", "タレンティオ"], note: "" },
  { id: "saiyo-kakaricho", name: "採用係長", vendor: "株式会社ネットオン", kind: "ats",
    hosts: ["saiyo-kakaricho.com"], htmlMarkers: ["採用係長"], aliases: ["採用係長"], note: "中小・Indeed連携が主用途" },
  { id: "engage", name: "engage（エンゲージ）", vendor: "エン・ジャパン", kind: "ats",
    hosts: ["en-gage.net"], htmlMarkers: ["en-gage.net"], aliases: ["engage", "エンゲージ", "エン・ジャパンengage"],
    note: "無料ATS。ATS未導入層に近い" },
  { id: "mochica", name: "MOCHICA", vendor: "株式会社ネオキャリア", kind: "ats", own: true,
    hosts: ["mochica.jp"], htmlMarkers: ["MOCHICA"], aliases: ["MOCHICA", "モチカ", "もちか"],
    note: "自社サービス＝既存顧客。リストから除外する" },

  // ── 応募画面の実測で見つかったATS（asumo 2026-10-07 追加） ─────────────────────
  // poc の取得キャッシュ 32,551ページから「エントリー文脈のリンクが自社の外へ出る先」を数え、
  // 応募画面そのものを読んで提供元を確かめたもの（括弧内はリンクしていた会社の数）。
  // 提供元を画面から確かめられなかったものは vendor を空にする（推測で書かない）。
  { id: "airwork", name: "Airワーク 採用管理", vendor: "リクルート", kind: "ats",
    hosts: ["arwrk.net"], htmlMarkers: ["Airワーク 採用管理"], tenantPath: /^\/recruit\/[^/]+/,
    pageFingerprints: [/powered by Airワーク 採用管理/i],
    aliases: ["Airワーク", "エアワーク", "Airワーク採用管理"],
    note: "無料ATS。採用サイトと応募管理が一体（arwrk.net/recruit/<企業>・83社）。中途・アルバイト中心だが新卒の面もある" },
  { id: "e2r", name: "e2R PRO", vendor: "", kind: "ats",
    hosts: ["e2r.jp"], htmlMarkers: ["e2r_common/e2r_pro"], tenantPath: /^\/ja\/(?!e2r_common\/)[^/]+/,
    pageFingerprints: [/\/e2r_common\/e2r_pro\//],
    aliases: ["e2R", "e2R PRO", "e2RPRO", "イーツーアール"],
    note: "新卒マイページは www.e2r.jp/ja/<企業><卒年>/（33社）。画面に提供元の表記が無い" },
  { id: "talent-palette", name: "タレントパレット（採用）", vendor: "株式会社プラスアルファ・コンサルティング", kind: "ats",
    hosts: ["talent-p.net"], htmlMarkers: ["talent-p.net"], tenantHost: true,
    aliases: ["タレントパレット", "Talent Palette", "TalentPalette"],
    note: "タレントマネジメントの採用機能。応募フォームは <企業コード>.talent-p.net（19社）" },
  { id: "jobgear", name: "JOBGEAR（ジョブギア）", vendor: "株式会社アイデム", kind: "ats",
    hosts: ["job-gear.net", "job-gear.jp"], htmlMarkers: ["job-gear.net"],
    aliases: ["JOBGEAR", "ジョブギア"],
    note: "採用サイト＋応募管理（job-gear.net/<企業>/・29社）。中途・アルバイト中心" },
  { id: "hito-manager", name: "HITO-Manager", vendor: "", kind: "ats",
    hosts: ["hitomgr.jp", "saiyo-job.jp"], htmlMarkers: ["HITO-Manager"],
    pageFingerprints: [/powered by\s*<a\b[^>]*href=["']https?:\/\/hitomgr\.jp\/?["'][^>]*>\s*HITO-Manager/i],
    aliases: ["HITO-Manager", "ヒトマネ"],
    note: "応募は <企業>.saiyo-job.jp / hitomgr.jp/csaiyo/…（15社）。アルバイト・中途中心" },
  { id: "hito-link", name: "HITO-Link リクルーティング", vendor: "", kind: "ats",
    hosts: ["hito-link.jp"], htmlMarkers: ["ats-entry.hito-link.jp"], tenantPath: /^\/sites\/[^/]+/,
    aliases: ["HITO-Link", "ヒトリンク", "HITO-Linkリクルーティング"],
    note: "応募は ats-entry.hito-link.jp/sites/<企業>/（22社）" },

  // ── ドメインが未確認のATS（CRMの「利用中ATS」表記からの名寄せに使う） ──
  { id: "caritas-contact", name: "キャリタスContact", vendor: "株式会社ディスコ", kind: "ats",
    hosts: [], htmlMarkers: ["キャリタスContact"],
    aliases: ["キャリタスContact", "キャリタスコンタクト", "キャリタスcontact", "キャリタス"],
    note: "キャリタス就活（媒体）と対のエントリー管理" },
  { id: "line-saiyo-connect", name: "LINE採用コネクト", vendor: "LINEヤフー", kind: "ats",
    hosts: [], htmlMarkers: ["LINE採用コネクト"], aliases: ["LINE採用コネクト", "ラインさいようこねくと"],
    note: "LINE連携＝MOCHICAと訴求が正面衝突する競合" },

  // ── 外資ATS（日本法人・グローバル企業で稀に出る） ──────────────────
  { id: "greenhouse", name: "Greenhouse", vendor: "Greenhouse Software", kind: "ats",
    hosts: ["greenhouse.io"], htmlMarkers: ["boards.greenhouse.io"], note: "外資" },
  { id: "lever", name: "Lever", vendor: "Lever", kind: "ats",
    hosts: ["lever.co"], htmlMarkers: ["jobs.lever.co"], note: "外資" },
  { id: "workday", name: "Workday", vendor: "Workday", kind: "ats",
    hosts: ["myworkdayjobs.com", "workday.com"], htmlMarkers: ["myworkdayjobs.com"], note: "外資・大手" },
  { id: "smartrecruiters", name: "SmartRecruiters", vendor: "SmartRecruiters", kind: "ats",
    hosts: ["smartrecruiters.com"], htmlMarkers: ["smartrecruiters.com"], note: "外資" },
  { id: "workable", name: "Workable", vendor: "Workable", kind: "ats",
    hosts: ["workable.com"], htmlMarkers: ["apply.workable.com"], note: "外資" },
  { id: "successfactors", name: "SAP SuccessFactors", vendor: "SAP", kind: "ats",
    hosts: ["successfactors.com", "jobs.sap.com"], htmlMarkers: ["successfactors"], note: "外資・大手" },
  { id: "taleo", name: "Oracle Taleo", vendor: "Oracle", kind: "ats",
    hosts: ["taleo.net"], htmlMarkers: ["taleo.net"], note: "外資・大手" },

  // ── ナビ媒体（ATSではない。媒体だけ＝自社ATS未導入の可能性） ────────
  { id: "rikunabi", name: "リクナビ", vendor: "リクルート", kind: "media",
    hosts: ["rikunabi.com"], htmlMarkers: ["job.rikunabi.com"], aliases: ["リクナビ", "rikunabi"], note: "媒体エントリー" },
  { id: "mynavi", name: "マイナビ", vendor: "マイナビ", kind: "media",
    hosts: ["mynavi.jp"], htmlMarkers: ["job.mynavi.jp"], aliases: ["マイナビ", "mynavi"],
    note: "媒体エントリー（ATSはAOLが別）" },
  { id: "career-tasu", name: "キャリタス就活", vendor: "株式会社ディスコ", kind: "media",
    hosts: ["career-tasu.jp"], htmlMarkers: ["career-tasu.jp"], aliases: ["キャリタス就活"], note: "媒体エントリー" },
  { id: "gakujo", name: "あさがくナビ", vendor: "株式会社学情", kind: "media",
    hosts: ["gakujo.ne.jp"], htmlMarkers: ["gakujo.ne.jp"],
    aliases: ["あさがくナビ", "あさがくナビコミュニケーター", "学情", "Re就活"], note: "媒体エントリー" },
  { id: "onecareer", name: "ONE CAREER", vendor: "株式会社ワンキャリア", kind: "media",
    hosts: ["onecareer.jp"], htmlMarkers: ["onecareer.jp"], note: "媒体エントリー" },
  { id: "indeed", name: "Indeed", vendor: "Indeed", kind: "media",
    hosts: ["indeed.com"], htmlMarkers: ["jp.indeed.com"], note: "求人検索" },
  { id: "offerbox", name: "OfferBox", vendor: "株式会社i-plug", kind: "sns",
    hosts: ["offerbox.jp"], htmlMarkers: ["offerbox.jp"], note: "逆求人" },
  { id: "kimisuka", name: "キミスカ", vendor: "株式会社グローアップ", kind: "sns",
    hosts: ["kimisuka.com"], htmlMarkers: ["kimisuka.com"], note: "逆求人" },
  { id: "wantedly", name: "Wantedly", vendor: "ウォンテッドリー", kind: "sns",
    hosts: ["wantedly.com"], htmlMarkers: ["wantedly.com"], note: "中途・ベンチャー寄り" },

  // ── 汎用フォーム（ATS未導入シグナル＝MOCHICA新規導入の最有力） ──────
  { id: "google-forms", name: "Googleフォーム", vendor: "Google", kind: "form",
    hosts: ["forms.gle"], pathHosts: [{ host: "docs.google.com", path: "^/forms/" }],
    htmlMarkers: ["docs.google.com/forms", "forms.gle"], note: "ATS未導入の可能性が高い" },
  { id: "formrun", name: "formrun", vendor: "株式会社ベーシック", kind: "form",
    hosts: ["form.run"], htmlMarkers: ["form.run"], note: "ATS未導入の可能性が高い" },
  { id: "formzu", name: "フォームズ", vendor: "フォームズ株式会社", kind: "form",
    hosts: ["formzu.net", "formzu.com"], htmlMarkers: ["formzu.net"], note: "ATS未導入の可能性が高い" },
  { id: "form-mailer", name: "フォームメーラー", vendor: "株式会社フュージョン", kind: "form",
    hosts: ["form-mailer.jp"], htmlMarkers: ["form-mailer.jp"], note: "ATS未導入の可能性が高い" },
  { id: "hubspot-forms", name: "HubSpotフォーム", vendor: "HubSpot", kind: "form",
    hosts: ["hsforms.com", "hsforms.net"], htmlMarkers: ["js.hsforms.net"], note: "" },
  { id: "tayori", name: "Tayori", vendor: "PR TIMES", kind: "form",
    hosts: ["tayori.com"], htmlMarkers: ["tayori.com"], note: "" },
  // 以下2つは asumo 2026-10-07 追加（エントリー導線の飛び先の実測: Microsoftフォーム28社・kintone のフォーム13社）
  { id: "ms-forms", name: "Microsoftフォーム", vendor: "Microsoft", kind: "form",
    hosts: ["forms.office.com", "forms.microsoft.com"], htmlMarkers: ["forms.office.com"], note: "ATS未導入の可能性が高い" },
  { id: "kintone-form", name: "kintone のWebフォーム", vendor: "", kind: "form",
    hosts: ["form.kintoneapp.com"], htmlMarkers: ["form.kintoneapp.com"], note: "ATS未導入の可能性が高い（応募をkintoneで管理）" },
  { id: "wpcf7", name: "Contact Form 7（自作フォーム）", vendor: "WordPressプラグイン", kind: "form",
    hosts: [], htmlMarkers: ["wpcf7", "contact-form-7"], note: "自社サイト内の自作フォーム＝ATS未導入" },
];

/** 定義一覧（poc の registry() と同じ入口。asumo では追加ファイルを読まない）。 */
export function registry() {
  return REGISTRY;
}

// ---- URL/ホストの下ごしらえ ---------------------------------------------
/** 文字列をURLへ。`career-cloud.asia/27/form` のようなスキーム無しも救う。失敗時 null。 */
export function toUrl(url) {
  const s = String(url ?? "").trim();
  if (!s) return null;
  try {
    return new URL(/^https?:\/\//i.test(s) ? s : "https://" + s);
  } catch {
    return null;
  }
}

/** URL文字列 → ホスト名（www除去・小文字）。失敗時は空文字。 */
export function hostOfUrl(url) {
  const u = toUrl(url);
  return u ? u.hostname.replace(/^www\./i, "").toLowerCase() : "";
}

/**
 * 登録ドメイン一致（サブドメイン可・部分文字列は不可）。
 * `career-cloud.asia.evil.com` を誤検知しないよう `.` 境界を必須にする。
 */
export function hostMatches(host, registrable) {
  if (!host || !registrable) return false;
  const h = String(host).toLowerCase();
  const r = String(registrable).toLowerCase();
  return h === r || h.endsWith("." + r);
}

/** 判定1件。 */

function hit(v, confidence, evidence, source, url, context) {
  return {
    id: v.id, name: v.name, vendor: v.vendor, kind: v.kind, kindLabel: KIND_LABEL[v.kind] || v.kind,
    own: !!v.own, note: v.note || "", confidence, evidence, source,
    url: url || "", context: context || "",
  };
}

// ---- 1) URLだけで判定（ネットワーク不要） ------------------------------
/** @returns ヒット1件（無ければ null） */
export function detectAtsByUrl(url) {
  const u = toUrl(url);
  if (!u) return null;
  const host = u.hostname.replace(/^www\./i, "").toLowerCase();
  for (const v of registry()) {
    for (const h of v.hosts || []) {
      if (hostMatches(host, h)) return hit(v, 0.95, `URLホスト ${host}`, "url", u.toString());
    }
    // ホストだけでは決まらないもの（docs.google.com/forms/… 等）
    for (const p of v.pathHosts || []) {
      if (hostMatches(host, p.host) && new RegExp(p.path).test(u.pathname)) {
        return hit(v, 0.95, `URL ${host}${u.pathname}`, "url", u.toString());
      }
    }
  }
  return null;
}

// ---- 2) HTMLから判定（自社ドメインに埋め込むケース） --------------------
// src / href / action / data-src の絶対URLを拾う（iframe・script・formいずれも同じ属性名）
const RESOURCE_ATTR_RE = /\b(?:src|href|action|data-src)\s*=\s*["']([^"']+)["']/gi;

// ── ヒットの「周辺文脈」を取る ───────────────────────────────────
// 新卒か中途かは、そのリンクが**どの見出しの下にあるか**でほぼ決まる。
//   <h2>中途採用</h2> … <a href="https://hrmos.co/pages/x/jobs">応募する</a>
// を「中途のHRMOS」と読めるように、一致位置の前後テキストと直前の見出しを添える。
const HEADING_RE = /<(h[1-6]|dt|th|legend|summary|strong)\b[^>]*>([\s\S]{0,120}?)<\/\1>/gi;
// リンクを含みがちな「見出し代わり」のクラス名（新卒/中途のタブやカード）
const CLASS_HINT_RE = /class\s*=\s*["'][^"']*(shinsotsu|newgrad|new-grad|fresh|graduate|chuto|mid-?career|career)[^"']*["']/i;

const TAG_RE = /<[^>]*>/g;
/**
 * HTMLタグを落として空白を畳む（文脈判定用のラフなテキスト化）。
 *
 * ★ poc の正規表現をそのまま使う（lib/fetchx/extract.ts の htmlToText には寄せない）。
 *   htmlToText はコメントも落とし文字参照も全部戻す分だけ賢いが、poc の実ページで突き合わせると
 *   400ページ中248ページで結果が変わり、ATS参照の周辺文脈（新卒/中途・紹介記事の判定材料）が
 *   33ページで変わった。新卒証拠ゲートの入力が動くと精度検証（ats:eval）の前提が崩れるので、
 *   ここは poc と1文字も違わない方を採る。
 */
export function stripTags(html) {
  return String(html ?? "")
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(TAG_RE, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 一致位置の周辺文脈を作る。「直前の見出し」＋「前後 span 文字」。
 * @param index 一致位置
 * @param span  前後に見る生HTMLの文字数
 */
export function contextAround(html, index, span = 600) {
  const s = String(html ?? "");
  const from = Math.max(0, index - span);
  const near = stripTags(s.slice(from, Math.min(s.length, index + span)));
  // 直前の見出し（一致位置より手前で最後に閉じたもの）
  let heading = "";
  HEADING_RE.lastIndex = 0;
  let m;
  while ((m = HEADING_RE.exec(s))) {
    if (m.index > index) break;
    heading = stripTags(m[2]);
  }
  // 一致タグ自身のclass（<a class="btn-shinsotsu"> 等）も文脈として効く
  const tagStart = s.lastIndexOf("<", index);
  const tagHtml = tagStart >= 0 ? s.slice(tagStart, index + 200) : "";
  const cls = (tagHtml.match(CLASS_HINT_RE) || [""])[0];
  return [heading, cls, near].filter(Boolean).join(" | ").slice(0, 1600);
}

/**
 * ページHTMLから外部埋め込みとマーカー文字列を見て判定する。
 * 自社サイトにATSのフォームをiframe/scriptで埋め込む構成はURL判定に出ないため、この経路が要。
 *
 * 戻り値の各候補には `url`（ATSホスト上の実URL）と `context`（周辺テキスト）が付く。
 * この2つが無いと「新卒か中途か」を判定できず、scope.gradeEvidence() が確定を出さない。
 *
 * @param baseUrl 自ホスト判定用（自分自身への参照はノイズなので捨てる）
 * @returns 確度降順の候補（同一ベンダーは1件に畳む）
 */
export function detectAtsByHtml(html, baseUrl) {
  const s = String(html ?? "");
  if (!s) return [];
  const selfHost = hostOfUrl(baseUrl);
  const found = new Map(); // id -> 候補
  const add = (v, conf, ev, src, url, context) => {
    const cur = found.get(v.id);
    if (!cur || cur.confidence < conf) found.set(v.id, hit(v, conf, ev, src, url, context));
  };

  // 2-a) 埋め込みリソースのホスト（マーカーより確実）。URLと出現位置を保持する。
  const refs = [];
  RESOURCE_ATTR_RE.lastIndex = 0;
  let m;
  while ((m = RESOURCE_ATTR_RE.exec(s))) {
    const raw = m[1];
    if (!/^(https?:)?\/\//i.test(raw)) continue; // 相対・data:・mailto: は対象外
    const abs = raw.startsWith("//") ? "https:" + raw : raw;
    const h = hostOfUrl(abs);
    if (h && h !== selfHost) refs.push({ host: h, url: abs, index: m.index });
  }
  for (const v of registry()) {
    for (const r of refs) {
      const exact = (v.hosts || []).some((reg) => hostMatches(r.host, reg));
      const viaPath = !exact && (v.pathHosts || []).some((p) => hostMatches(r.host, p.host));
      if (!exact && !viaPath) continue;
      add(v, exact ? 0.85 : 0.75, `埋め込みリソース ${r.host}`, "embed", r.url, contextAround(s, r.index));
    }
  }

  // 2-b) 本文マーカー（クラス名・コピーライト等）。
  //      実URLが無いので **単独では確定にならない**（scope 側で要確認に落ちる）。
  //      HR系企業が記事内で製品名を書いているだけ、という誤爆がこの経路で起きていた。
  const lower = s.toLowerCase();
  for (const v of registry()) {
    if (found.has(v.id)) continue;
    for (const mk of v.htmlMarkers || []) {
      const i = lower.indexOf(String(mk).toLowerCase());
      if (i >= 0) {
        add(v, 0.6, `HTML内マーカー "${mk}"`, "marker", "", contextAround(s, i));
        break;
      }
    }
  }
  return [...found.values()].sort((a, b) => b.confidence - a.confidence);
}

// ---- 2') 応募画面そのものの作りから判定（企業独自ドメインで動くATS） ----------------
/**
 * そのページは**ATSが描いた応募画面そのもの**か（VendorDef.pageFingerprints）。当たれば source="page"・url＝そのページ。
 *
 * エントリーボタンの飛び先が登録済みのATSホストでなくても（orix-group.saiyo.jp の i-web 等）、
 * 画面の作りで基盤が分かる。新卒で使っているかは、この画面の本文を lib/ats/scope.ts の gradeEvidence() が
 * 別に確かめる（ここで分かるのは「どのATSの画面か」まで）。
 *
 * ★ 企業自身のサイトのページには使わない（lib/ats/scan.ts が自社ドメインの外に出た先にだけ当てる）。
 *   自社の採用ページがATSの画像を借りているだけで「この画面はATS」と読むと、自社ページの「新卒」の文字で確定してしまう。
 */
export function detectAtsPlatform(html, pageUrl) {
  const s = String(html ?? "");
  if (!s) return null;
  const head = s.slice(0, 400_000); // 巨大ページで先読み（lookahead）を回し続けない
  for (const v of registry()) {
    for (const re of v.pageFingerprints || []) {
      if (re.test(head)) return hit(v, 0.9, `応募画面の作り（${v.name}の基盤）`, "page", pageUrl, "");
    }
  }
  return null;
}

/** そのURLのホストは REGISTRY に登録済みか（独自ドメインの応募画面かどうかの切り分けに使う）。 */
export function isRegisteredAtsHost(url) {
  return !!detectAtsByUrl(url);
}

// ---- 3) 統合 ------------------------------------------------------------

const EMPTY = {
  found: false, id: "", name: "", vendor: "", kind: "ats", kindLabel: "", own: false,
  note: "", confidence: 0, evidence: "", source: "", url: "", context: "", others: [],
};

// ATS > フォーム > 媒体 > SNS。媒体タグが同居していても、入っているATSを主判定にする。
function kindRank(kind) {
  return ({ ats: 3, form: 2, media: 1, sns: 0 })[kind] || 0;
}

/**
 * URL（＋あればHTML・リダイレクト後URL）からATSを1つに決める。
 * @returns found=false のときは空の判定（kind は意味を持たない）
 */
export function detectAts(url, opts = {}) {
  const cands = [];
  const byUrl = detectAtsByUrl(url);
  if (byUrl) cands.push(byUrl);
  // リダイレクト後URL（自社ドメイン → ATS のパターン）。元URL一致より僅かに下げる
  if (opts.finalUrl && hostOfUrl(opts.finalUrl) !== hostOfUrl(url)) {
    const byFinal = detectAtsByUrl(opts.finalUrl);
    if (byFinal) {
      cands.push({
        ...byFinal, confidence: 0.9, source: "redirect", url: opts.finalUrl,
        evidence: `リダイレクト先 ${hostOfUrl(opts.finalUrl)}`,
      });
    }
  }
  if (opts.html) cands.push(...detectAtsByHtml(opts.html, opts.finalUrl || url));

  // 同一IDを畳んでランク付け
  const best = new Map();
  for (const c of cands) {
    const cur = best.get(c.id);
    if (!cur || cur.confidence < c.confidence) best.set(c.id, c);
  }
  const ranked = [...best.values()].sort(
    (a, b) => kindRank(b.kind) - kindRank(a.kind) || b.confidence - a.confidence
  );
  if (!ranked.length) return { ...EMPTY, others: [] };
  return { found: true, ...ranked[0], others: ranked.slice(1) };
}

// ---- ATSの「確認しに行けるページURL」を作る -----------------------------
// 埋め込みで拾えるのは `https://hrmos.co/pages/xxxx/embed.js` のような**アセット**のことが多い。
// これを取得しても新卒か中途かは読めないので、人が見る求人ページのURLへ寄せる。
const ASSET_RE = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|map|json)$/i;
// ベンダーごとの「一覧ページ」の作り方。ここに無いベンダーはディレクトリまで戻すだけ。
const PAGE_RULES = [
  { host: "hrmos.co", from: /^\/pages\/([^/]+)/, to: (m) => `/pages/${m[1]}/jobs` },
  { host: "herp.careers", from: /^\/(x|v1)\/([^/]+)/, to: (m) => `/${m[1]}/${m[2]}` },
  { host: "en-gage.net", from: /^\/([^/]+)/, to: (m) => `/${m[1]}` },
];

/** ATSのURL（アセットでも可）→ 中身を読める公開ページのURL（作れなければ元のURL）。 */
export function atsPageUrl(url) {
  const u = toUrl(url);
  if (!u) return String(url ?? "");
  const host = u.hostname.replace(/^www\./i, "").toLowerCase();
  for (const r of PAGE_RULES) {
    if (!hostMatches(host, r.host)) continue;
    const m = u.pathname.match(r.from);
    if (m) return u.origin + r.to(m);
  }
  if (ASSET_RE.test(u.pathname)) {
    const dir = u.pathname.replace(/\/[^/]*$/, "/");
    return u.origin + (dir === "/" ? "" : dir);
  }
  return u.origin + u.pathname + u.search;
}

// ---- ベンダー自身のサイト vs 顧客のテナントページ -----------------------
// `https://hrmos.co/ats/` は**HRMOSの製品紹介ページ**であって、どこかの企業の求人ページではない。
// HR系の会社が製品ページへリンクしているだけで「この会社はHRMOSを使っている」と誤判定していた
// （実測: 株式会社リクルートマネジメントソリューションズ）。
// 顧客のページは必ずテナント識別子を持つ（hrmos.co/pages/<企業ID>/、<企業>.sonar-ats.jp）ので、
// それが無いURLは証拠として使わない。
const VENDOR_SITE_SEG = new Set(["ats", "lp", "service", "services", "product", "products", "price",
  "pricing", "plan", "plans", "about", "company", "contact", "document", "documents", "download",
  "media", "column", "columns", "blog", "news", "case", "cases", "casestudy", "seminar", "event",
  "events", "support", "help", "faq", "terms", "privacy", "law", "feature", "features", "function"]);

// テナントがサブドメインで切られるベンダーでも、この名前のサブドメインはベンダー自身のサイト
const VENDOR_SUBDOMAIN = new Set(["blog", "help", "support", "lp", "info", "corp", "service", "news", "media", "docs", "faq", "status"]);

/** そのURLは「ベンダー自身のサイト」か（true ならATS利用の証拠として使ってはいけない）。 */
export function isVendorOwnPage(url) {
  const u = toUrl(url);
  if (!u) return true;
  const host = u.hostname.replace(/^www\./i, "").toLowerCase();
  const segs = u.pathname.split("/").filter(Boolean);
  for (const v of registry()) {
    const reg = (v.hosts || []).find((h) => hostMatches(host, h));
    if (!reg) continue;
    if (v.tenantHost) {
      // テナントがサブドメインで切られるベンダー（xxx.sonar-ats.jp）は、素のドメイン＝ベンダー本体
      if (host === reg) return true;
      // サブドメインはテナント＝顧客のページ。**ドメイン直下でも**（<企業>.snar.jp/ が応募画面そのもの。
      // asumo 2026-10 実測: 直下を本体扱いしていたため「【2027卒】新卒採用」の画面4社を証拠から落としていた）
      return VENDOR_SUBDOMAIN.has(host.slice(0, host.length - reg.length - 1).split(".")[0]);
    }
    // テナントのURL形が分かっているベンダーは、その形でなければベンダー本体とみなす
    if (v.tenantPath && !v.tenantPath.test(u.pathname)) return true;
    break;
  }
  if (!segs.length) return true; // ドメイン直下＝ベンダーのトップ
  return VENDOR_SITE_SEG.has(segs[0].toLowerCase()); // /ats/ /lp/ /column/ …
}

/** そのURLは新卒専用の製品のホストか（VendorDef.newGradHosts）。着地しただけで新卒の証拠になる。 */
export function isNewGradProductHost(url) {
  const host = hostOfUrl(url);
  if (!host) return false;
  return registry().some((v) => (v.newGradHosts || []).some((h) => hostMatches(host, h)));
}

// ---- CRMの手入力表記 → 正規ベンダー ------------------------------------
// BALESの「カスタム情報：利用中ATS」（asumo では recruit.ats のヒアリング値）は自由入力で、
// 同じ製品が「sonarATS / SONAR」「採用一括かんりくん / 管理くん」と割れている。名寄せが要る。
const NONE_RE = /^(無し|なし|無|未導入|導入なし|使っていない|特になし|none)$/i;

/** 比較キー: 全角→半角・小文字化・記号/空白除去（`i-web` と `iweb` を同一視）。 */
export function atsKey(s) {
  return String(s ?? "")
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[\s　・･\-ー―‐_.、,/／()（）]/g, "");
}

/**
 * CRM・ヒアリングの利用中ATS表記を正規化する。
 * unknown のとき name は原文のまま（**勝手にベンダーを推測しない**）。
 */
export function normalizeAtsName(raw) {
  const s = String(raw ?? "").trim();
  const base = { id: "", name: "", vendor: "", kind: "", own: false, raw: s };
  if (!s) return { ...base, status: "empty" };
  if (NONE_RE.test(s)) return { ...base, status: "none", id: "none", name: "無し（ATS未導入）" };
  const k = atsKey(s);
  for (const v of registry()) {
    const names = [v.id, v.name, ...(v.aliases || [])];
    if (names.some((n) => atsKey(n) === k)) {
      return { status: "known", id: v.id, name: v.name, vendor: v.vendor, kind: v.kind, own: !!v.own, raw: s };
    }
  }
  return { ...base, status: "unknown", id: "other:" + k, name: s };
}

/** 営業向けの一言（URL/HTMLだけの判定に付ける。新卒の採否はここでは見ない）。 */
export function salesHint(det) {
  if (!det || !det.found) return "判定不能（要目視）";
  if (det.own) return "既存顧客（MOCHICA導入済み）";
  if (det.kind === "ats") return `競合ATS導入済み（${det.vendor || det.name}）＝リプレイス提案`;
  if (det.kind === "form") return "ATS未導入の可能性大＝新規導入提案";
  if (det.kind === "media") return "媒体エントリーのみ＝ATS未導入の可能性";
  return "スカウト媒体のみ＝ATS未導入の可能性";
}
