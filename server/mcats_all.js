// mcats_all.js — 利用ATSの推定の公開口（kinbot-for-mochica src/core/ats/index.ts を JS にしたもの）
// 利用ATS特定（ats）の公開API。呼び出し側はこのファイルから import する（内部のファイルを直接読まない）。
//
// 使い方の流れ（Salesforce の「利用中ATS」(ATS__c) を埋める CSV を作る場合）:
//   1. 取得係（PageFetcher）は呼び出し側（src/adapters）が用意する。robots・間隔・キャッシュはそちらの責任
//   2. const o = await scanCompanyAts({ name, url, recruitUrl, now }, fetcher)
//        … 採用ページ→応募画面まで読んで、新卒ATS（新卒証拠ゲート後）とエントリー動線を判定する
//      既に読んだページだけで判定するなら observeAts({ pages, now })（追加取得なし）
//   3. const d = toSfAtsValue(o.observation) … { value: 選択肢 | null(書かない), reason, evidenceUrl }
//   「今年」（now）は必ず引数で渡す。この層は時計・通信・DB に触らない。

export { DEFAULT_MAX_FETCH, scanCompanyAts, startOf } from "./mcats_company.js";

export { SCAN_HEADERS, SCAN_SCHEMA, collectAtsRefs, crmCompare, landedAtsRef, linksOf, scanCompany, scanFromPages, toScanRow, worthDescending } from "./mcats_scan.js";

export { FINGERPRINTS, entryShippable, observeAts } from "./mcats_observe.js";

export {
  SF_ATS_BY_VENDOR_ID,
  SF_ATS_MEDIA,
  SF_ATS_NONE,
  SF_ATS_OTHER,
  SF_ATS_PICKLIST,
  toSfAtsValue } from "./mcats_sfpick.js";

export {
  ARTICLE_WORDS,
  CHUTO_WORDS,
  GRADE,
  SCOPE,
  SHINSOTSU_WORDS,
  cycleScore,
  extractGradYears,
  gradeEvidence,
  isArticleContext,
  isPlausibleGradYear,
  maskJobTitleNoise,
  scopeOf,
  scopeOfUrl,
  scoreUrl,
  scoreWords } from "./mcats_scope.js";

export {
  KIND_LABEL,
  REGISTRY,
  atsKey,
  atsPageUrl,
  contextAround,
  detectAts,
  detectAtsByHtml,
  detectAtsByUrl,
  detectAtsPlatform,
  hostMatches,
  hostOfUrl,
  isNewGradProductHost,
  isRegisteredAtsHost,
  isVendorOwnPage,
  normalizeAtsName,
  registry,
  salesHint,
  stripTags,
  toUrl } from "./mcats_vendor.js";

export {
  ENTRY_RE,
  ES_PDF_RE,
  SEVERITY,
  TYPE_LABEL,
  TYPE_RANK,
  atsTalkGuide,
  classifyEntryLink,
  detectEntryOnPage,
  isInfraHost,
  isMediaHost,
  isSocialHost,
  matchFingerprint,
  mediaHosts,
  pageText,
  registrableDomain,
  rootDomain,
  sameCompanyHost,
  summarizeAts } from "./mcats_detect.js";

export { attr, bodyText, closest, elementsByTag, findFirst, parseHtml, textOf } from "./mcats_html.js";

