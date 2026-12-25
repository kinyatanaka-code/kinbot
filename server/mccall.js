// SHOBO の架電（テレアポ）（2026-11-16 新しく作成。kincall の複製ではない）
//
// なぜ別に作ったか：
//   DOC の kincall の表（call_lists / call_targets / call_logs）は、SF 監査・コール進捗の通知・デイリー目標・
//   プロセスシートとつながっている。MOCHICA の架電を同じ表に入れると DOC の数字や SF の自動処理に混ざるので、
//   MOCHICA は mc_ で始まる自分の表だけに書く。DOC の表は「管理者がリードを持ってくるとき」に読むだけ。
//
// 部署をまたぐとき（田中さん 2026-11-16「管理者なら DOC からリストを持ってこられるように」）：
//   管理者だけが DOC のリストから MOCHICA の架電リストへリードを写せる。写したことは mc_cross_moves に
//   だれが・いつ・どこから・何件・なぜ を残し、写したリードには cross_from='DOC' の印を付ける。
//   DOC 側のリストは変えない（読むだけ）。
//
// 画面の考え方（ASUMO のレビューと kincall の評価から）：
//   結果は「どこまで届いたか → 中身」の2段。不在でも受付で聞けたこと（担当者名・在席時間・直通）を残す。
//   担当者に届かなかった不在は、自動では掛け直さない（2026-12-07 廃止）。いる時間を聞けたときだけその時間に掛け直し、8回続いたら一度休ませる（mccadence.js）。記録の取り消しは「元に戻す」で行う。
import { normPhone } from "./mcnorm.js";
import { jstDay, jstShift } from "./mcnormalize.js";   // 日本時間の日付・時刻の入口（前は式を直接書いていた。中身は同じ）
import { companyKeyOf } from "./mcmodel_company.js";
import { BLANK_SOURCE_LABEL } from "./mcmodel_leadsource.js";
import { Lead } from "./mcmodel_lead.js";
import { LeadRepository } from "./mcmodel_leadrepo.js";
import { phoneKeyOf } from "./mcmodel_phone.js";
import { setFairPeople, mcFairRepair1210, mcGrpPushMarks, mcGrpPushGroups } from "./db.js";
import { setRosterAll } from "./mcfair.js";   // 名簿の全員（2026-12-14）   // 補充は名簿の人だけ（2026-12-10）
import { rowOfLead, leadOfRow, listKeyOfLead, rowKeyOfLead } from "./mcrowlink.js";   // リードと行の結び方を1か所に寄せた式（前は SQL に直書き）
import { dbPool, normCompanyKey, memberRolesFor, listUsers, approachBanHit, approachBanHitSync as banHitSyncRaw, approachBanHitLead as banHitLeadRaw, approachBanHitLeadSync as banHitLeadSyncRaw, loadApproachBans as loadBansRaw, addApproachBans, applyApproachBansToTargets, listMembers, memberProfiles, getSettings, saveSettings, mcBalesToday, mcBalesTodayTopUp, TODAY_N, TODAY_CUT, TOPUP_LOW, mcBalesTodayPeek, mcBalesValues, mcBalesOwnerIndex, mcOwnedByOther, mcNurtureTargets, BALES_MCU, mcBalesUniEnsure, ensureMcFlowRows, FLOW_KAKERU } from "./db.js";
import { freeBusy, gmailSend as gmailSendRaw, gmailCreateDraft as gmailCreateDraftRaw, gmailDraftExists, isConnected as googleConnected, createCalendarEvent, deleteCalendarEvent, getCalendarEventState, patchCalendarEvent, listCalendarEvents, gmailSearchThreads, gmailGetThread, tokenScopes } from "./google.js";
import { getUserSettings, saveUserSettings, mcHoldCapUndo, mcBalesClearMember } from "./db.js";   // FS の会議室 URL（設定 → 登録リンク）。アポ後の案内メールに入れる（2026-11-30）。管理者が代わりに入れる（2026-12-03）
import { notifyPerson, registerMcChat, apoWarn } from "./mcchat.js";   // 1人あての Chat（メールでなく番号・名前で相手を探す。2026-12-22）
import { ensureSequences, registerSequences } from "./mcmailsequence.js";
import { mcSequenceOptedOut, mcSkippedSql, mcNurtureSql, mcHolderSql, mcGateRows, mcGateNote } from "./db.js";
import { gateOff as mcGateOff } from "./mccallable.js";   // 関所（2026-12-15 福井さん「絶対に混ざらない」）
import { teamKey, teamOf, teamLabel, teamShow, splitFree, slotScore, pickFs, isRandomSetter, pickFsRandom, docTeamCc } from "./mcteam.js";   // IS と FS のチーム（2026-11-23）
import { makeMailFail } from "./mcmailfail.js";   // メールが送れなかったらチームの FS に知らせる（2026-12-15）
import { custData, custId15 } from "./mccust.js";   // 顧客リストを CS のかけ先に入れる（2026-12-01）
import { registerMcTodayAll, shiftReceivers } from "./mctodayall.js";   // インターン生全員の今日の分をまとめて作る（2026-12-10）
import { loadBanOk, banLeft } from "./mcbanok.js";   // 禁止の「確認してOK」（2026-12-08）
import { matchRoomsAsync, groupFollow, docViewLine, docBookRows, pageDetail } from "./mcdocfollow.js";   // 資料の追いかけ（2026-12-14 福井さん。doc-room の閲覧を送った人に知らせる）
// 顧客リスト（CS）の会社は、新規営業のための「SF商談あり（進行中の商談がある会社にはかけない）」では止めない（2026-12-01 福井さん）。
//   今のお客様には必ず更新の商談が開いているので、これを禁止に数えると1社もかけられない（有効ユーザー344社がすべて当たった）。
//   SF のアプローチ禁止の種類・手で入れた禁止など、ほかの理由はこれまでどおり止める
const csBanSkip = (lead, h) => !!h && !!lead && lead.src === "cust" && /^SF商談あり/.test(String(h.reason || ""));
// 人が確かめて「禁止ではない」とした会社（server/mcbanok.js）は、MOCHICALL の中だけ止めない（2026-12-08 福井さん「確認してOKならリードを作れて、かけられるように」）。
//   効くのは確認したときに当たっていた禁止だけ。kincall などほかの判定は db.js をそのまま使うので変わらない
const leadPhones = (lead, extra) => { const I = (lead && lead.info) || {}; return [...(I.phones || []).map((p) => p && p.number), ...(I.contacts || []).map((p) => p && p.phone), ...(extra || [])].filter(Boolean); };
const leftLead = (lead, extra, h) => (!h || csBanSkip(lead, h)) ? null : !lead ? h
  : banLeft({ company: lead.company, phone: lead.phone, leadId: lead.sf_lead_id || lead.leadId || lead.lead_id }, h, leadPhones(lead, extra), (x) => csBanSkip(lead, x));
async function loadApproachBans(force) { const r = await loadBansRaw(force); await loadBanOk(force).catch((e) => console.warn("[mccall] 禁止の例外が読めません（例外なしで止めます）", e.message)); return r; }
function approachBanHitSync(x) { return banLeft(x, banHitSyncRaw(x)); }
async function approachBanHitLead(lead, extra) { await loadBanOk().catch(() => {}); return leftLead(lead, extra, await banHitLeadRaw(lead, extra)); }
function approachBanHitLeadSync(lead, extra) { return leftLead(lead, extra, banHitLeadSyncRaw(lead, extra)); }
import { fixMojibake } from "./docs.js";
import { randomBytes } from "node:crypto";   // 日程調整メールの URL の鍵（2026-11-27）
import { fileURLToPath } from "node:url";
import { callbackBoard, callbackTiming } from "./mccallback.js";
import { ensureZoomHistory, pastApproach, balesItems, dedupeTimeline, mergeZoomDup, startZoomSync, spokenText, spokenData } from "./mchist.js";   // リードの過去アプローチを BALES・SF・Zoom Phone・DOC から集める（2026-11-20）
import { createTask, deleteTask, sfQuery, sfQueryAll, sfUpdateRecord, sfUpdateMany, connectionInfo as sfConnInfo, describeObject, sfCreateRecord, sfUserIdByEmail,
  convertLead, convertedLeadStatuses, findLeadField, createAccount, createContact, ensureLeadApoDate, ensureLeadVisitDate, ensureLeadMeetingDate, ensureLeadFsNote, salesforceConfigured, isConnected as sfIsConnected, sfValidationRules } from "./salesforce.js";   // アポのあとの商談の立ち上げ（2026-11-26）
import { judgeHot } from "./mchot.js";
import { SCHED_SQL_SRC } from "./mccallana.js";   // レポートの「日程打診」を、インサイドの人別一覧と同じ言葉で数える（2026-12-07 福井さん）
import { heatOf } from "./mcheat.js";   // 熱いリードを架電画面のいちばん上に出す（2026-12-01 福井さん）
import { needDigest, looksTemplate } from "./mcneed.js";   // ひと目での採用ニーズを、失注理由と採用の数字だけにする（2026-11-26 福井さん）
import { lookupMynaviFree, gbizFor } from "./mcresearch.js";   // マイナビの調べも AI・有料の検索を使わない（2026-11-20 福井さん）
import { showableResearch, CHECK_V, STALE_DAYS } from "./mcfresh.js";   // 企業調査は今の募集と確かめた採用情報だけを画面に出す（2026-11-23）   // マイナビの調べも AI・有料の検索を使わない（2026-11-20 福井さん）

// BALES の次回アクション（予約とコメント）を mc_call_leads.next_why 用の短い理由文にまとめる
const balesNextWhy = (c, fb = "BALES で入れていた次のコールの予定") => (c?.next_comment ? `BALES 次回アクション：${c.next_comment}`.slice(0, 300) : c?.next_at ? fb : null);
import { fetchPageText } from "./companyenrich.js";
import { pickLeadStages, stageOf, stageCode, normCode, autoStage, LEAD_STAGES } from "./mcstage.js";   // リードの状況は基本の7つだけ出す（2026-11-24）
import { writeStatusWithFill } from "./mcstagefill.js";   // SF の入力規則で断られたら空の項目を埋めて状況を書き直す（2026-12-01 福井さん）
import { segOf, SEG_V, SF_LEAD_FIELDS, sfLeadRow, balesCarry, sfLeadWhere, ckeyOf, prefFromAddress, prefFromPhone } from "./mcseg.js";
import { ensurePlay, talkForLead, activeTalks, saveTalks, listsWithTalk, measures, researchGate, researchSoon, researchHeadN, researchState, inboundFor, inboundAllows, startPlayPumps, TALK_LABELS } from "./mcplay.js";
import { inNight, nightState, nightDeny, regNightJob, onNightTick } from "./mcnight.js";   // 重い裏の処理は夜の窓（21:00〜翌7:00）だけ（2026-12-02 福井さん Item 26）
import { ensureMcRec, registerMcRec } from "./mcrec.js";   // 過去の架電の録音と文字起こしを見る（2026-11-29 福井さん）
import { CADENCE, BENCH, WHY_HUMAN, jstDayStart, jstAt, nextMissAt, nextAfterTalk, nearerWhen, PAUSE_REASONS, AFTER, hourRates, slotNow, rankQueue, STALE_NEXT_DAYS, BLOCK, nextAfterBlock } from "./mccadence.js";
import { queueOut } from "./mcicp.js";
// 今日の分の枠の割合（選び方。mcprio.js）は 2026-12-10 にやめたので読み込まない   // 従業員数99名以下（2026-11-30）・今日かけるリストの人の SF アーカイブ（2026-12-02）を「かける」に出さない
import { PACE, gapStats, hourStats, overStreak, mmss, modeStats } from "./mcpace.js";   // 1時間17コール・間隔2分以内（2026-11-26 福井さん）
import { registerMcLinkFix } from "./mclinkfix.js";   // SF の紐づけの修復（2026-12-01 福井さん・第3段）
import { registerMcBookMe, ensureBookMe } from "./mcbookme.js";   // 人ごとの日程調整 URL（2026-12-24 福井さん）
import { registerMcLeadNew, MC_HAND_KEY } from "./mcleadnew.js";   // リスト管理からリードを1社ずつ作る（2026-12-08 福井さん）
import { registerMcSfReport } from "./mcsfreport.js";   // SF のレポートからリストを作る（2026-12-01 福井さん・第3段）
import { registerMcGoal, goalOf, planDay } from "./mcgoal.js";   // デイリー目標と朝の通知（2026-12-01 福井さん・第3段）
import { startMcWatch, watchQueue, watchState, watchRecipients, weeklySummary, checkSfFail, checkSfConn, checkPace, sendWatch } from "./mcwatch.js";   // 止まる前の見張り・週次のまとめ（2026-11-27 福井さん）
import { registerMcIntern } from "./mcintern.js";   // 左の並びの「インターン生」（進捗・毎月のコンテンツ。2026-12-25 福井さん）
import { registerMcAiUse } from "./mcaiuse.js";   // 左の並びの「AI利用状況」（MOCHICA のキーの Gemini を機能ごと・日ごと・記録ごとに。2026-12-22 福井さん）
import { registerMcUsage } from "./mcusage.js";   // 使われない機能を数える（2026-11-27 福井さん。消すかどうかはオーナーが決める）
import { ensureApo, startApo, registerMcApo } from "./mcapojob.js";   // アポ確率の予測と夜の学び直し（2026-11-27 オーナー「優先度の代わりにアポ確率で並べる」）
import { registerMcCuts, cutGroupOf, cutsLeads } from "./mccuts.js";
import { ensureMcBulk, registerMcBulk, bulkTimeline } from "./mcbulk.js";   // 左の並びの「メール一斉配信」「フォーム営業」（ASUMO から移した。実際に送るのはフラグ OFF の間は止めてある。2026-12-24 福井さん）
import { registerMcListAna } from "./mclistana.js";   // リスト管理の「リスト分析」（直近90日・リストの属性×メンバー。2026-12-09）
import { registerMcCallStats } from "./mccallstats.js";   // リスト管理の「リスト分析」タブの下の「コール分析」（月で選ぶ・組織／週／個人／個人×週のコール・接続・アポ。2026-12-18 餌取さん）
import { registerMcMeasAna } from "./mcmeasana.js";   // リスト管理の「施策分析」（取り込んだリストを今かけさせている／いないに分け、そのほかのリストと比べる。2026-12-21）
import { registerMcCallQual } from "./mccallqual.js";   // コール分析の「定性面」（Zoom Phone の文字起こしを MOCHICA の Gemini で読み、アポにならない行動を文章に。2026-12-18 餌取さん）
import { registerMcTodayAna } from "./mctodayana.js";
import { registerMcSkipAna } from "./mcskipana.js";
import { registerMcRowId } from "./mcrowid.js";   // 行の番号とリードの row_id（段階1。2026-12-13）
import { registerMcRebuild } from "./mcrebuild.js";   // リスト管理のデータの作り直しの調べ（管理者だけ・読むだけ。2026-12-13）
import { registerMcCompany, relatedOfLead } from "./mccompany.js";   // 会社の番号と関係（段階2。2026-12-14）
import { registerMcHoujin } from "./mchoujin.js";   // 国税庁の法人番号の全件データの取り込み（夜の窓・週1回。2026-12-14）
import { registerMcRenameFix } from "./mcrenamefix.js";   // 裏付けの取れた社名変更だけを、今の社名に直す・丸ごと戻す（2026-12-24）
import { registerMcRename } from "./mcrename.js";   // 社名変更の調べ（電話・メールが同じで社名の違う会社を、国税庁の変更履歴と突き合わせる。2026-12-24）
import { registerMcEdinet } from "./mcedinet.js";   // EDINET（有価証券報告書）の親会社・子会社・関連会社（キーがあるときだけ・管理者が手で動かす。2026-12-24）
import { registerMcEntity, phoneOpenOf, pickPhoneOwner, unpickPhoneOwner } from "./mcentity.js";   // 会社データの正規化（法人・事業所・電話の持ち主・関係。新旧を比べるまで。2026-12-14）
import { registerMcListOpen } from "./mclistopen.js";   // 自分のリスト（管理者が開いた人だけ、自分の担当の会社を全件見る。2026-12-09）
import { registerMcFocus } from "./mcfocus.js";   // 架電中に意識すること（2026-12-07 福井さん）
import { registerMcPrefs, blindPersonOf } from "./mcprefs.js";   // リスト管理の表示項目をログインした人ごとに覚える（2026-12-01 福井さん）
import { registerMcReviews } from "./mcreview.js";   // 口コミ（会社×職種。集めるのは Claude in Chrome。2026-12-14 福井さん）
import { registerMcNeoen } from "./mcneoen.js";   // ネオキャリアとの接点（NEOEN。kincall と同じ neoen_contacts を読むだけ。2026-12-21 福井さん）
import { ownerOne } from "./mcmodel_owner.js";   // 会社の所有者を1つにしたか（2026-12-22）
import { registerMcOwner } from "./mcowner.js";   // 会社の所有者を1つにする：正本 mc_owner・そろえるトリガー・下見と切り替え（2026-12-22 福井さん）
import { registerMcOwnAudit } from "./mcownaudit.js";   // 担当の印（BALES の所有者・割り振り・追加・配った記録）の食い違いを数える（読み取り専用・管理者だけ・2026-12-09 福井さん）
import { registerMcSeize } from "./mcseize.js";   // かけるリストと残りの架け先をそろえる・残りの架け先でない会社の没収（2026-12-07 福井さん）
import { ensureMcHearReply, registerMcHearReply } from "./mchearreply.js";   // ヒアリングのメールへの返信をヒアリング欄・アポの予定に書く（2026-12-15 福井さん）
import { registerMcRecycle, revivedRecently, reviveText, slotMissCount, pinnedRetryAt, ABSENT, RECYCLE } from "./mcrecycle.js";   // リサイクルの2週間ルール・担当者不在の回し（2026-12-01 第2段）
import { registerMcFill } from "./mcfill.js";   // リードのデータ充足率を100%にする仕組み（2026-11-30 福井さん Item 15）
import { registerMcEdit } from "./mcedit.js";         // 記録を後から直す（2026-12-01 第4段 Item 22）
import { readMemoHearing, applyMemoHearing, handKeys, logMemoFacts, backfillMemoFacts, undoMemoFactsRun, listMemoFacts, startMemoFactsBackfill } from "./mcmemofacts.js";   // 架電メモから会社の情報を最新に（2026-12-22 福井さん）
import { ensureMcBan, registerMcBan } from "./mcban.js";   // アポ禁の申請を、チームの社員に出して承認してもらう（2026-12-07 福井さん）
import { ensureMcApoReply, registerMcApoReply, markReplyDone } from "./mcaporeply.js";
import { registerMcApoRemind } from "./mcaporemind.js";   // 前日リマインド（2026-12-15 福井さん）   // アポの案内メールへの返信・リスケ失注（2026-12-03 福井さん）
import { makeSfMails } from "./mcbulksf.js";   // 一斉配信の送り先：SF の最新のアドレスと配信を断る印を読む（読むだけ。2026-12-26）
import { registerMcBulkFix } from "./mcbulkfix.js";   // CSV で項目をまとめて直す（同上）
import { registerMcTidy } from "./mctidy.js";         // リストの整理（同上）
import { registerMcSize, startSize } from "./mcsize.js";   // 従業員数・採用人数を出どころ付きで調べる（2026-12-08 福井さん「全件埋める」）
import { registerMcFacts, factsForLead } from "./mcfacts.js";   // 会社の項目を1か所にまとめる（2026-12-01 第5段。ASUMO の移植とまとめる）
import { registerMcHours, hoursForLead, fitToHours, ensureHours } from "./mchours.js";   // 営業時間を1つにまとめ、掛け直しの時間帯に使う（2026-12-01 第5段。まとめて取るのは既定で止めている）
import { registerMcImp, ensureImp, cleanImp, impText, latestImp } from "./mcimp.js";   // 担当者の印象をワンタップで残す（2026-12-01 第6段）
import { ensureBlind, blindOn, blindScope, recAllowed } from "./mcblind.js";   // 過去の履歴を見せないリストの決まり（2026-12-01 第6段）
import { registerMcApoRec } from "./mcaporec.js";   // アポの録音の一覧（2026-12-01 第6段 Item 23）
import { startIntentSweep, intentState, observeCompany, observeMedia, siteOfLead, ensureIntent } from "./mcintent.js";   // インテントを SHOBO の中で作る（ASUMO の移植。2026-11-30 福井さん）
import { parseMediaUrl } from "./mcintent_media.js";
import { registerMcCutWeb, startCutWeb } from "./mccutweb.js";   // 切り口に足りない情報を AI なしの Web 調べで埋める（2026-11-30 福井さん）
import { registerMcAts, startAts, atsOfCompany } from "./mcats.js";   // ASUMO の利用ATS推定を全リードで回す（2026-11-30 福井さん）
import { SF_ATS_NONE, SF_ATS_MEDIA } from "./mcats_sfpick.js";   // mcats.js は mccall.js を読むので、値は読み合いの無いこちらから読む
import { registerMcQuality, startQuality, qualityHoldSql } from "./mcquality.js";   // リードの精度・鮮度を保つ自動の精査（ASUMO から移植・2026-12-01 福井さん）
import { registerMcTodayMix } from "./mctodaymix.js";   // 今日の100件の配分（メンバーごとに、どのグループから何件）（2026-12-06 福井さん）
import { calledTodaySql, SLOT_REASONS, leadPassSql, RECENT_DAYS, OUT_DAYS } from "./mccallable.js";   // 「かけられる」の決まり（今日の分の判定・リスト管理の件数と同じ場所。2026-12-09）
import { registerMcTodayOut } from "./mctodayout.js";   // 今日かけるリストに入れない会社（90日以内に断られた・次にかける日が先・検討時期待ち）（2026-12-06 福井さん）
import { registerMcFlow } from "./mcflow.js";   // リードの流れ7段（ICP 該当・ICP スコア・アポ獲得条件）と割り振り（2026-11-29 福井さん）
import { registerMcMedia, startMediaJob, newgradOf } from "./mcmedia.js";   // 新卒媒体の掲載（106媒体の掲載企業を読んで全リードと突き合わせる）（2026-11-30 福井さん）
import { registerMcTransfer } from "./mctransfer.js";   // リードの移行申請・渡す（2026-11-27 福井さん）   // 18の切り口で全件をつかむ（2026-11-27 福井さん）
import { planFromBales, MAX_AGE_H, balesSyncOff } from "./mcbalessync.js";   // BALES でかけた結果で「かける」の順番を変える（2026-11-25）
import { FILL_APIS, FILL_SOQL_FIELDS, readMemo, readInputs, planFills, pickedFields, hiresBucket, isPlaceholderName, splitName, leadNameUpd } from "./mcsffill.js";
import { isJunkCompany } from "./mcjunk.js";   // 「テスト山田」「ロープレ練習」など会社名ではないリードを見分ける（2026-11-26 福井さん）
import { formRun } from "./mcform.js";   // 問い合わせフォームの自動送信（2026-11-20）
import { zoomGet } from "./zoomphone.js";   // アポの案内メールのパスコードを Zoom から読む（2026-12-10・既定オフ）
import { callbackShiftWindows, MCDASH_ROSTER } from "./mcdash.js";   // インサイド8名の名簿（「かける」の状態を管理者に見せるため）
import { rosterHit, startsWithSurname, rosterForms, foldPersonName, pickBalesOwner } from "./mcname.js";   // 名前の照合（異体字・姓名の順などをそろえる）
import { loadPeople, emailOf as rosterEmailOf, setPerson, rosterRows, PEOPLE_KINDS } from "./mcpeople.js";   // 名簿の人をメールで結びつける（2026-11-23）
import { leadMails, sfLeadIdOf } from "./mcmail.js";   // 1社のメールを1か所で集める（SF・BALES・DOC のメールが画面に出なかったため。2026-11-24）
import { MQL_V, MQL_WHY, MQL_OK_LABEL, MQL_NONE_LABEL, leadFields } from "./mcmql.js";   // 「かける」に出す条件（MQL）（2026-11-23）
import { ensureMql, computeMql, mqlGateOn, mqlPass, MQL_OK_SQL, untilPassed, startMql, registerMcMql, afterImport, MC_RT, mochicaRtId } from "./mcsfsync.js";
import { swapConverted, taskToConverted } from "./mcsfconv.js";   // コンバート済みの SF リードを、コンバートしていないリードへ付け替える（2026-12-21）
import { HEAR_ITEMS, cleanHearing, mergeHearing, hearingLines as hearLines, apoStatusText, hearingCalText, apoCheck, apoContact, valueText, mailDefaults, MAIL_ITEMS, HEAR_MAIL_SUBJECT, hearMailBody, realName } from "./mchearing.js";   // アポの必須ヒアリングとヒアリングのメール（2026-11-23）   // 問い合わせフォームの自動送信（2026-11-20）
import { apoMailText, apoWhenText, romajiName, bodyAboveSig, apoMailMissing, apoMailGaps, rosterSei, pickRomajiMobile, mcInternSig, zoomMeetingId, apoRemindText, apoRemindRange } from "./mcapomail.js";   // アポ後の当日の案内メールの文面と署名（2026-12-01）
export { hiresBucket };

const BIZ = "MOCHICA";
// 商材。いまは MOCHICA とキャリアミキサー（キャリミキ）の2つ。知らない値は MOCHICA にする
const PRODUCTS = ["mochica", "careermixer"];
const productOf = (v) => (PRODUCTS.includes(String(v || "")) ? String(v) : "mochica");
// キャリミキのリストの会社は MOCHICA の架電でかけない（2026-11-25 福井さん「MOCHICA 架電ではアプローチしない。キャリミキ商材のときだけ」）。
//   リードを MOCHICA のリスト（今日かけるリストも）へ移す UPDATE に付けて、キャリミキのリストにあるリードを動かさないための条件
const NOT_IN_CM = (col = "list_id") => `${col} NOT IN (SELECT id FROM mc_call_lists WHERE product = 'careermixer')`;

// 到達の段階と、その中身。key は画面とサーバーで同じものを使う。中身は server/mcconst.js（決まった言葉の一覧）に移した
import { REACH } from "./mcconst.js";
export { REACH };
const FORM_ST = { sent: "送信しました", unsure: "送信を押しましたが、届いたか分かりません", failed: "送れませんでした" };
export const REJECT_REASONS = ["今は必要ない", "他社を使っている", "時期が合わない", "予算が無い", "採用の予定が無い", "その他"];
// 受付で断られたときの断り文句（2026-11-23 福井さん「受付の断り文句をワンタップで選べるように」）。
//   候補は担当者の断り理由（上）・SF の「お断り理由」・DOC の kincall の受付NG の言い方から、受付で多いものを多い順に。
//   選んだ文句は mc_call_logs.reason に残し、レポートで担当者の断り理由と同じように数える。その他はメモに書く
export const GATE_REASONS = ["営業電話はお断り", "担当者名が分からないとつなげない", "資料をメールで送って", "本社・別部署で採用している", "今は採用していない", "必要ない・間に合っている", "その他"];
import { AUTO_RETRY, FINAL } from "./mcconst.js";   // 自動で掛け直す結果・これ以上かけない結果。中身は server/mcconst.js（決まった言葉の一覧）
// 不在のときに押す「いる時間」（mccadence.js の SLOT と同じ4つ＋聞けず）（2026-11-23 アポ施策①。11/30 入れ直し）
const HOURS_ASK = ["午前", "昼", "午後", "夕方", "聞けず", "指定"];
// レポート「不在でいる時間を聞けた」の分子。いまの画面は、時間帯のボタンを押す以外に「30分後」「明日の午前」・カレンダーで掛け直しの時刻を自分で選ぶ人が多く、
// その記録は hours_ask が空（11/30 21:49 より前は空のまま・以後は「指定」）で、ボタンだけ数えると 0 件になっていたため、時刻を自分で選んだ記録も数える。
// 「聞けず」（自動の掛け直し）は数えない
const ABS_HRS_SINCE = "2026-11-30 21:49:00+09";
const absHrsX = (a) => `(${a}.outcome='absent' AND (${a}.hours_ask IN ('午前','昼','午後','夕方','指定') OR (${a}.hours_ask IS NULL AND ${a}.created_at >= '${ABS_HRS_SINCE}')))`;
// 担当者に届かなかったあとの次の時刻（担当者不在の回し。2026-12-01 第2段・説明は server/mcrecycle.js）。
//   ①今回「いる時間」を聞けた → その時間 ②前に聞いた「いる時間」に2回かけても不在 → その時間を外して、前回と違う時間帯へ
//   ③相手が指定した時刻にかけて不在 → 次の平日の同じ時刻 ④それ以外は今までどおり（mccadence.js nextMissAt）。8回で休ませるのはどれも同じ
//   logs：このリードの記録（新しい順・今回の分は入っていない）
function absentNext({ lead, logs = [], heardHours = "", streak = 1, now = new Date(), rates = null, pinAt = null } = {}) {
  // 不在の「自動の掛け直し」は廃止（2026-12-07 福井さん「午前中かけた企業が午後かけるリストに出現したので、不在の時の自動追いかけ設定を廃止」）。
  //   人が何も選ばないまま自動で次の時刻を入れると、午前にかけた会社が同じ日の午後に「かける」へ戻ってきていたため。
  //   残すのは、相手から聞いた情報で決まるものと、かけすぎを止める休ませだけ：
  //   ①今回「いる時間」を聞けた ②相手が指定した時刻にかけて不在 ③8回続けて届かなかった（一度休ませる）。どれでもなければ null（次の時刻なし）
  if (!String(heardHours || "").trim() && !pinAt && streak < CADENCE.maxMiss) return null;
  const hrs =String(heardHours || ((lead && lead.gate) || {}).hours || "").trim();
  const miss = hrs && !heardHours ? slotMissCount(logs, { auto: AUTO_RETRY }) : 0;
  const drop = !!hrs && miss >= ABSENT.slotMissMax;
  const r = nextMissAt({ now, streak, gateHours: drop ? "" : hrs, rates });
  if (r.parked) return r;
  if (pinAt) { const p = pinnedRetryAt(pinAt, now); if (p) return { ...r, at: p.at, hour: p.hour, pinned: true, why: `${p.why}（${streak}/${CADENCE.maxMiss}回）` }; }
  if (drop) return { ...r, slotDropped: hrs, why: `受付で聞いた「${hrs}」に${miss}回かけても不在だったので、時間帯を変えます。${r.why}` };
  return r;
}
// 自動の掛け直しの時刻を、分かっている営業時間の中へ寄せる（2026-12-01 第5段・mchours.js fitToHours）。
//   休ませるとき・相手が指定した時刻（pinned）は動かさない。営業時間が分からない会社は今までどおり
function fitNext(r, hours, now = new Date()) {
  if (!r || r.parked || r.pinned || !r.at || !hours || !hours.win) return r;
  const f = fitToHours(r.at, hours.win, { now });
  return f.moved ? { ...r, at: f.at, hour: Math.floor((((f.at.getTime() + 9 * 3600e3) % 86400e3) + 86400e3) % 86400e3 / 3600e3), why: `${r.why}。${f.why}` } : r;
}

const P = () => dbPool();
// 架電画面に出す「取り込んだリスト」の名前（2026-12-18 福井さん「小賀坂さんが架電画面でマイナビ 12/22東京会場ということを認識できるように」）。
//   CSV で取り込んだリスト（展示会の出展企業リストなど）のうち、次のどれかに当たるもの：①リードの元の行がそのリストにある
//   ②そのリストの行がこのリードに結びついている（グループの mc_import_link）③管理者の例外でそのリストから入れた（mc_flow_force・会社名の鍵）。
//   同じ会社がもう MOCHICALL にあると、取り込んだ行とは別のリードでかけるので、②③も見ないと印が出ない。新しい取り込みから最大3つ
export async function importedListsOfLead(lead) {
  if (!lead) return [];
  const ids = [lead.id, lead.dup_of].map((x) => parseInt(x, 10)).filter((x) => x > 0);
  const ck = (lead.seg && lead.seg.ckey) || companyKeyOf(lead.company || "") || "";
  const lk = lead.src === "bales" ? String(lead.src_key || "").split("|")[0] : "";
  const r = await P().query(`SELECT l.list_key, l.name FROM mochica_bales_lists l
    WHERE l.src = 'csv' AND (l.list_key = $1
      OR EXISTS (SELECT 1 FROM mc_import_link k WHERE k.list_key = l.list_key AND k.lead_id = ANY($2::int[]))
      OR ($3 <> '' AND EXISTS (SELECT 1 FROM mc_flow_force f WHERE f.list_key = l.list_key AND f.ckey = $3)))
    ORDER BY l.run_at DESC NULLS LAST LIMIT 3`, [lk, ids, ck.length >= 2 ? ck : ""]);
  return r.rows.map((x) => ({ key: x.list_key, name: String(x.name || "").slice(0, 80) }));
}
// メンバー（メールの一覧）をそろえる：空・null を落とし、小文字・前後の空白なし・重複なし。
//   なぜ：前は String(null) の "null" が、そのままメンバーとして保存されていたため
const cleanEmails = (a, max = 200) => [...new Set((Array.isArray(a) ? a : []).map((x) => (x == null ? "" : String(x).toLowerCase().trim())).filter(Boolean))].slice(0, max);
import { digitsOnly as digits } from "./mcmodel_text.js";   // 数字だけにする入口は mcmodel_text.js
// インターン生が MOCHICALL から送るメールは、すべて福井さんを CC に入れる（2026-12-15 福井さん「インターン生のすべてのメールのCCに福井を入れる」）。
//   なぜ：インターン生がお客様に何を送ったかを、福井さんがその場で見て、まちがいに早く気づけるようにするため。
//   送る・下書きを作る入口（gmailSend / gmailCreateDraft）をここで包むので、この先にメールの種類が増えても漏れない。
//   CC 先は環境変数 MC_INTERN_CC（カンマ区切り）で変えられる。空文字にすると止まる。
const INTERN_CC = (process.env.MC_INTERN_CC ?? "sho.fukui@neo-career.co.jp").split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
let _ccIsIntern = async () => false;   // registerMcCall で index.js のインターン判定に差し替える
async function withInternCc(owner, o = {}) {
  const from = String(owner || "").toLowerCase();
  if (!INTERN_CC.length || !from || INTERN_CC.includes(from)) return o;
  if (!(await _ccIsIntern(from).catch(() => false))) return o;
  // 宛先（To・CC・BCC）にもう入っている人は足さない（同じ人に2通届かないように）
  const have = new Set(`${o.to || ""},${o.cc || ""},${o.bcc || ""}`.toLowerCase().match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || []);
  const add = INTERN_CC.filter((x) => !have.has(x));
  if (!add.length) return o;
  return { ...o, cc: [o.cc, ...add].map((x) => String(x || "").trim()).filter(Boolean).join(", ") };
}
// メールが送れなかったとき、送った人のチームの FS（社員）にメールで知らせる（2026-12-15 福井さん。決まりは server/mcmailfail.js）。
//   届け先は資料送付のチーム CC と同じ docTeamCc。知らせ自体は包む前の gmailSendRaw で送る（インターン生の CC を足さない・自分を呼び返さない）
const notifyMailFail = makeMailFail({ listMembers, listUsers, teamFs: docTeamCc, send: (o, x) => gmailSendRaw(o, x), isConnected: (u) => googleConnected(u) });
// Gmail で送れなかったら、上の知らせを出してから、いつもどおりエラーを返す（呼んだ側の動きは変えない）。
//   知らせは待たない（画面の返事を遅らせないため）。e.mcFailNotified で「もう知らせた」を呼んだ側に伝える（二重に知らせないため）
const gmailSend = async (owner, o = {}) => {
  try { return await gmailSendRaw(owner, await withInternCc(owner, o)); }
  catch (e) {
    const err = e.needScope ? "Gmail で送る許可がありません（設定 → 外部連携 → Google のつなぎ直しが必要）" : String(e.message || e).slice(0, 200);
    try { e.mcFailNotified = true; } catch {}
    notifyMailFail(owner, { to: o.to, subject: o.subject, err }).catch((x) => console.warn("[mccall] メールを送れなかった知らせ", x.message));
    throw e;
  }
};
const gmailCreateDraft = async (owner, o) => gmailCreateDraftRaw(owner, await withInternCc(owner, o));
const clip = (v, n = 400) => String(v ?? "").replace(/<[^>]*>/g, "").trim().slice(0, n);
// 画面が送る「この通話で手で入れた・直した欄」（架電メモで上書きしない欄。server/mcmemofacts.js）
const handSet = (b) => new Set((Array.isArray(b && b.hearHand) ? b.hearHand : []).slice(0, 60).map((k) => String(k).slice(0, 30)));
// リストの名前を、前の名前と一字一句同じときだけ付け替える（2026-12-11「今日かけるリスト（リスト管理）」→「かけるリスト」）。
//   管理者が画面で付けた別の名前は変えない。id・印（today_src）は触らないので、記録・集計はそのままつながる。戻すときは from と to を入れ替えて呼ぶ。
//   query(sql, params) を受け取る（試験で偽の DB を渡せるように）。付け替えたら true
export async function renameListIfOld(query, id, from, to) {
  if (!id || !from || !to || from === to) return false;
  const u = await query(`UPDATE mc_call_lists SET name=$2 WHERE id=$1 AND name=$3`, [id, to, from]);
  if (u && u.rowCount) { console.log(`[mccall] リスト ${id} の名前を「${from}」から「${to}」に変えました`); return true; }
  return false;
}

let _ready = null;
async function ensure() {
  if (!P()) throw new Error("データベースにつながっていません");
  if (_ready) return _ready;
  _ready = (async () => {
    const q = (s) => P().query(s);
    await q(`CREATE TABLE IF NOT EXISTS mc_call_lists (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, biz TEXT NOT NULL DEFAULT 'MOCHICA', note TEXT,
      members TEXT[] NOT NULL DEFAULT '{}', closed BOOLEAN NOT NULL DEFAULT false,
      created_by TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE TABLE IF NOT EXISTS mc_call_leads (
      id SERIAL PRIMARY KEY, list_id INT REFERENCES mc_call_lists(id) ON DELETE CASCADE,
      biz TEXT NOT NULL DEFAULT 'MOCHICA', src TEXT NOT NULL, src_key TEXT NOT NULL,
      company TEXT, phone TEXT, person TEXT, sf_lead_id TEXT, hot SMALLINT, data JSONB,
      gate JSONB, cross_from TEXT, cross_id INT,
      next_at TIMESTAMPTZ, next_why TEXT, last_at TIMESTAMPTZ, last_outcome TEXT, attempts INT NOT NULL DEFAULT 0,
      done BOOLEAN NOT NULL DEFAULT false, assigned_to TEXT, locked_by TEXT, locked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now(), UNIQUE (list_id, src, src_key))`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_leads_q ON mc_call_leads(list_id, done, next_at)`);
    // BALES の行から MOCHICALL のリードを引く（リスト管理の追いかけリスト・2026-11-27）。行ごとに引くので src_key だけの索引を置く
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_leads_srckey ON mc_call_leads(src_key)`);
    await ensureSequences(q);
    await q(`CREATE TABLE IF NOT EXISTS mc_call_logs (
      id SERIAL PRIMARY KEY, lead_id INT, list_id INT, biz TEXT NOT NULL DEFAULT 'MOCHICA', caller TEXT,
      phone TEXT, reach TEXT, outcome TEXT, reason TEXT, gate JSONB, memo TEXT, next_at TIMESTAMPTZ, apo_at TIMESTAMPTZ,
      cross_from TEXT, prev JSONB, sf_task_id TEXT, sf_err TEXT, undone BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_logs_lead ON mc_call_logs(lead_id, created_at DESC)`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_logs_day ON mc_call_logs(created_at)`);
    // アポのおすすめ日時で選んだ「その時間に空いていたクローザー」（2026-11-17）
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS apo_who TEXT`);
    // 担当者と話せたときに聞いたこと（検討時期・採用ニーズ・説明会/面接の参加人数・採用目標人数）（2026-11-18 福井さん）
    //   リードには最新の値、記録にはそのとき聞いた値を残す（元に戻すで前の値へ戻せるように）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS hearing JSONB`);
    // 人や自動の調べで足した値（server/mcfill.js が書く。列は mcxdata.js も作る）。属性の計算（refreshSeg）が人の直したリードソースを読むので、ここでも必ず作る（2026-12-01 第4段）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS fill JSONB`);
    // 新卒媒体の掲載（server/mcmedia.js が書く）。切り口・条件で割り振るが先に読むことがあるので、リード表の準備のときに列を作っておく（2026-12-01）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS newgrad JSONB`);
    // SF の検討開始時期が書かれた日（when_src_at）・何で決めたか（when_src_by：history＝項目履歴／activity＝最終活動日／created＝作成日）・調べた日（when_chk_at）。
    //   検討時期が先の会社を「かける」に出さない判定で、情報が1年以上前かどうかを見るため（2026-11-25 福井さん）
    for (const s of [`ADD COLUMN IF NOT EXISTS when_src_at TIMESTAMPTZ`, `ADD COLUMN IF NOT EXISTS when_src_by TEXT`, `ADD COLUMN IF NOT EXISTS when_chk_at TIMESTAMPTZ`]) await q(`ALTER TABLE mc_call_leads ${s}`);
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS hearing JSONB`);
    // 掛け直しの型（2026-11-19 福井さん「科学的にアポが取れる架電に」）：担当者に届かないまま続けた回数と、休ませた日時。
    //   列を足す最初の1回だけ、いまある記録から「直近の連続不通の回数」を数えて入れる（既存の会社が0回から数え直しにならないように）。
    //   入れる上限は「上限−1」にして、いきなり全部が休みに入らないようにする
    const hasStreak = (await q(`SELECT 1 FROM information_schema.columns WHERE table_name='mc_call_leads' AND column_name='miss_streak'`)).rowCount > 0;
    const addCols = [`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS miss_streak INT NOT NULL DEFAULT 0`, `ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS parked_at TIMESTAMPTZ`];
    if (hasStreak) { for (const s of addCols) await q(s); }
    else {
      const c = await P().connect();
      try {
        await c.query("BEGIN");
        for (const s of addCols) await c.query(s);
        await c.query(`UPDATE mc_call_leads c SET miss_streak = LEAST(x.n, ${CADENCE.maxMiss - 1}) FROM (
            SELECT g.lead_id, count(*) AS n FROM mc_call_logs g
            WHERE NOT g.undone AND g.outcome IN ('no_answer','busy','voicemail','absent')
              AND g.created_at > COALESCE((SELECT max(p.created_at) FROM mc_call_logs p WHERE p.lead_id=g.lead_id AND NOT p.undone AND p.reach='person'), 'epoch'::timestamptz)
            GROUP BY g.lead_id) x WHERE x.lead_id = c.id AND NOT c.done`);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
      finally { c.release(); }
    }
    // リサイクルの2週間ルールと復活（2026-12-01 第2段・server/mcrecycle.js）。「かける」の式が読むので、ここで必ず列を作る
    for (const s of [`recycle_at TIMESTAMPTZ`, `recycle_why TEXT`, `revived_at TIMESTAMPTZ`, `revive_why TEXT`]) await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS ${s}`);
    // SF のリードの項目（検討開始時期・採用人数・顧客の課題感）を書けなかったとき。黙って失敗しない（ルール5）
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS sf_lead_err TEXT`);
    // 架電の内容から SF のリードの項目を埋めた記録（2026-11-20 福井さん「アポが取れなくても、リストを埋めた・鮮度と精度を保った貢献を
    //   SF の項目をどれだけ埋めたかで評価できるように」）。1行＝1項目。kind：new（空を埋めた）・update（古い値を直した）・add（長文に足した）。
    //   SF と同じ値は書かないので行も作らない（何度かけても数が増えないように）。取り消した記録の分は undone で数えない。
    //   sf_pick：記録した人が画面で選んだ「書く・書かない」。sf_fill_done：この記録の分を SF に書き終えた
    await q(`CREATE TABLE IF NOT EXISTS mc_sf_fills (
      id SERIAL PRIMARY KEY, log_id INT, lead_id INT, sf_lead_id TEXT, caller TEXT, field TEXT, label TEXT, kind TEXT, src TEXT,
      old_val TEXT, new_val TEXT, undone BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_sf_fills_log ON mc_sf_fills(log_id)`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_sf_fills_day ON mc_sf_fills(created_at)`);
    // 「飛ばす」を押した記録（2026-11-25 福井さん「レポートで飛ばした企業数を出せるように」）。
    //   前は飛ばしたことをブラウザの中にしか残しておらず、あとから数えられなかった。架電ではないので mc_call_logs には入れない（コール数に数えないため）
    await q(`CREATE TABLE IF NOT EXISTS mc_call_skips (id SERIAL PRIMARY KEY, lead_id INT, list_id INT, caller TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_skips_day ON mc_call_skips(created_at)`);
    //   飛ばした会社を「かける」から外すときに、リードごと・人ごとに引く（2026-12-02 福井さん「飛ばした企業は今後出てこないように」）
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_call_skips_lead ON mc_call_skips(lead_id, caller)`);
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS sf_pick JSONB`);
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS sf_fill_done BOOLEAN NOT NULL DEFAULT false`);
    // 架電のあとにリードの状況を自動で進めた結果 { old, new } か { err }（2026-11-24）。取り消したときに戻すのに使う
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS sf_stage JSONB`);
    // リードの状況の表記をそろえた控え（2026-11-24）。1件ずつ前の値を残し、まとめて元に戻せるようにする
    await q(`CREATE TABLE IF NOT EXISTS mc_stage_runs (id SERIAL PRIMARY KEY, by_user TEXT, scope TEXT, total INT DEFAULT 0, done INT DEFAULT 0, ok INT DEFAULT 0, ng INT DEFAULT 0,
      state TEXT DEFAULT 'running', note TEXT, started_at TIMESTAMPTZ DEFAULT now(), ended_at TIMESTAMPTZ)`);
    await q(`CREATE TABLE IF NOT EXISTS mc_stage_norm (id SERIAL PRIMARY KEY, run_id INT, sf_lead_id TEXT, old_val TEXT, new_val TEXT, ok BOOLEAN, err TEXT, reverted BOOLEAN NOT NULL DEFAULT false, at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_stage_norm_run ON mc_stage_norm(run_id)`);
    // アポのあとの流れ（担当 FS・カレンダーの予定・FS への知らせ）の結果（2026-11-23）。取り消したときに予定を消すのにも使う
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS apo_flow JSONB`);
    // 「担当者が不在」のときに受付で聞けた「いる時間」（午前・昼・午後・夕方・聞けず）（2026-11-23 アポ施策①）。
    //   リードの gate.hours は前回までの値も引き継ぐので、「この1本で聞けたか」はこちらで数える（レポートの割合）
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS hours_ask TEXT`);
    // アポのあとの SF の商談の立ち上げ（コンバート）の結果（2026-11-26）。立ち上げ済みかどうか・できなかった理由を画面に出すため
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS sf_launch JSONB`);
    // 記録を後から直した印（2026-12-01 第4段。server/mcedit.js）。直した回数・最後に直した日時と人・SF の活動に書けなかった理由。
    //   だれがいつ何を直したかは mc_log_edits に1回ずつ残す。レポートの一覧が読むので、列はここで必ず作る
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS edit_n INT NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS edited_by TEXT, ADD COLUMN IF NOT EXISTS sf_edit_err TEXT`);
    await q(`CREATE TABLE IF NOT EXISTS mc_log_edits (id SERIAL PRIMARY KEY, log_id INT NOT NULL, lead_id INT, by_user TEXT, changes JSONB, before JSONB, note TEXT, at TIMESTAMPTZ DEFAULT now())`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_log_edits_log ON mc_log_edits(log_id)`);
    // マイナビ（新卒）の掲載の有無と中身。会社ごとに1回だけ調べて持っておく（同じ会社を何度も検索しないため）
    await q(`CREATE TABLE IF NOT EXISTS mc_mynavi (ckey TEXT PRIMARY KEY, company TEXT, data JSONB, at TIMESTAMPTZ DEFAULT now())`);
    // 切り口に足りない情報の Web 調べ（会社ごと。mccutweb.js）。切り口の式が読むので、調べを始める前から表だけは作っておく
    await q(`CREATE TABLE IF NOT EXISTS mc_cut_web (ckey TEXT PRIMARY KEY, company TEXT, data JSONB, steps JSONB, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    // 従業員数・採用人数の調べ（会社ごと・出どころ付き。mcsize.js）。採用人数の推定（HIRE_EST）が読むので、調べを始める前から表だけは作っておく（列は mcsize.js の ensureSize と同じ）
    await q(`CREATE TABLE IF NOT EXISTS mc_size (ckey TEXT PRIMARY KEY, company TEXT,
      emp INT, emp_text TEXT, emp_src TEXT, emp_url TEXT, emp_at TIMESTAMPTZ,
      hires INT, hires_text TEXT, hires_year TEXT, hires_kind TEXT, hires_src TEXT, hires_url TEXT, hires_at TIMESTAMPTZ,
      tried JSONB, tries INT DEFAULT 0, v INT, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    // 利用ATSの推定（会社ごと。mcats.js）。切り口の式が読むので、推定を始める前から表だけは作っておく（列は mcats.js の ensureAts と同じ）
    await q(`CREATE TABLE IF NOT EXISTS mc_ats (ckey TEXT PRIMARY KEY, company TEXT, site TEXT, value TEXT, vendor TEXT, reason TEXT, evidence TEXT,
      grade TEXT, entry TEXT, pages INT, v INT, at TIMESTAMPTZ DEFAULT now(), next_at TIMESTAMPTZ)`);
    // 資料送付の記録。架電の記録（mc_call_logs）に入れるとコール数に数えてしまうので別にする（2026-11-17）
    await q(`CREATE TABLE IF NOT EXISTS mc_doc_sends (
      id SERIAL PRIMARY KEY, lead_id INT, sender TEXT, to_addr TEXT, cc TEXT, subject TEXT, url TEXT, doc_name TEXT,
      sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    // 資料の追いかけ（2026-12-14 福井さん「資料送付後に追いかけができるように・見られたら MOCHICALL で知らせる」）。
    //   doc-room の閲覧の数字を、送った記録の横に控えておく（doc-room が止まっていても、最後に読めた状態で一覧を出せるように）。
    //   follow_off_at：本人が「追いかけ一覧から外す」を押した時刻（記録そのものは消さない）
    for (const s of [`room_id TEXT`, `first_view_at TIMESTAMPTZ`, `last_view_at TIMESTAMPTZ`, `view_count INT`, `viewer_count INT`, `total_sec INT`,
      `cta_clicks INT`, `shares INT`, `booked_at TIMESTAMPTZ`, `live_at TIMESTAMPTZ`, `live_page TEXT`, `top_page TEXT`, `view_synced_at TIMESTAMPTZ`, `follow_off_at TIMESTAMPTZ`,
      `last_cta_at TIMESTAMPTZ`])   // last_cta_at：資料の中の「予約する」を最後に押した時刻（2026-12-15 日程調整の検知に doc-room も入れる）
      await q(`ALTER TABLE mc_doc_sends ADD COLUMN IF NOT EXISTS ${s}`);
    await q(`CREATE INDEX IF NOT EXISTS mc_doc_sends_sender_at ON mc_doc_sends (sender, created_at DESC)`);
    // 会社ごとに読む（熱さの日程調整・資料のどこを見たか）ので、会社の番号でも引けるようにする（小さい表なので作るのは一瞬）
    await q(`CREATE INDEX IF NOT EXISTS mc_doc_sends_lead ON mc_doc_sends (lead_id)`);
    // ヒアリングのメールの送信の記録（2026-11-23）。資料送付と分けて、何を聞いたか（keys）を残す
    await q(`CREATE TABLE IF NOT EXISTS mc_hear_mails (
      id SERIAL PRIMARY KEY, lead_id INT, sender TEXT, to_addr TEXT, cc TEXT, subject TEXT, keys JSONB,
      sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    // 問い合わせフォームの送信の記録（2026-11-20）。送れなかった・送れたか分からないものも残す（黙って失敗しない）
    await q(`CREATE TABLE IF NOT EXISTS mc_form_sends (
      id SERIAL PRIMARY KEY, lead_id INT, sender TEXT, url TEXT, status TEXT, note TEXT, subject TEXT, body TEXT,
      sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    // 日程調整メールの URL（2026-11-27 福井さん「メール経由で空き日程がわかる URL を作って、メールアポを取れるように」）。
    //   1つの URL で予約は1回だけ（booked_at）。予約されたら、送った人のアポとして mc_call_logs に入れる（log_id）
    await q(`CREATE TABLE IF NOT EXISTS mc_book_links (
      id SERIAL PRIMARY KEY, slug TEXT UNIQUE, lead_id INT, sender TEXT, to_addr TEXT, cc TEXT, subject TEXT,
      sent_at TIMESTAMPTZ, opened_at TIMESTAMPTZ, open_n INT DEFAULT 0, booked_at TIMESTAMPTZ, apo_at TIMESTAMPTZ, log_id INT,
      guest JSONB, sf_task_id TEXT, sf_err TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
    // 担当 FS を1人に決めた URL（2026-12-14 福井さん「特定個人で作成できるように」）。空なら今までどおり FS 全員の空きから決める
    await q(`ALTER TABLE mc_book_links ADD COLUMN IF NOT EXISTS fs TEXT`);
    await ensureBookMe(q);   // 人ごとの日程調整 URL（2026-12-24）
    // どこから入った記録か（'mail'＝日程調整メールからお客様が予約）。電話の記録は空のまま
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS via TEXT`);
    // BALES CLOUD でできたことをMOCHICALL でも（2026-11-18 福井さん）：
    //   架電者が直した会社の情報（追加の番号・複数の担当者・メール）。元のデータ（Bales/CSV/DOC）は変えず、ここに重ねる
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS info JSONB`);
    //   リストごとのトークスクリプト（管理者が書き、架電中は右の列の上に折りたたんで出す）
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS script TEXT`);
    // リードの重複を絶対に起こさない（2026-11-18 福井さん）：電話番号・会社名・メールアドレスのどれか1つでも同じなら同じリード。
    //   終わったリード・閉じたリストも含め MOCHICA 全体で1件だけ。鍵（種類・値）を主キーにして、データベースが二重を断る。
    //   すでに入っていた重複は消さずに dup_of（先に入っていたリード）を付けて、かける順番から外す。
    //   管理者が「別の会社として残す」を押したもの（同じ代表番号のグループ会社など）は dup_ok で、重複の判定から外す
    await q(`CREATE TABLE IF NOT EXISTS mc_lead_keys (kind TEXT NOT NULL, k TEXT NOT NULL, lead_id INT NOT NULL, PRIMARY KEY (kind, k))`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_lead_keys_lead ON mc_lead_keys(lead_id)`);
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS dup_of INT`);
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS dup_ok BOOLEAN NOT NULL DEFAULT false`);
    // 条件で割り振るための属性（リードソース・都道府県・業界・業種・最終架電・ホットの条件・SF の過去失注）（2026-11-19 福井さん）。mcseg.js
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS seg JSONB`);
    // 保管のリスト（2026-11-19）：BALES から移したリストなど。管理者には見えるが、だれの「かける」にも出ない。
    //   ここから条件で今のリストへ持ってくる（SHOBO から足す）か、「かける対象にする」で出す。bales_key は移した元の BALES のリスト
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS stock BOOLEAN NOT NULL DEFAULT false`);
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS bales_key TEXT`);
    // 商材（2026-11-24 福井さん「架け先のリストでキャリアミキサー（キャリミキ）も選べるように」）。
    //   いまあるリストはすべて MOCHICA のまま。記録にも、かけたときの商材を残す（あとで商材ごとに数えられるように）
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS product TEXT NOT NULL DEFAULT 'mochica'`);
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS product TEXT`);
    // 「かける」を押した時刻（2026-11-26 福井さん「コールとコールの間隔は2分以内」）。前の記録からここまでを間隔として測る（server/mcpace.js）
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS dialed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS customer_quote TEXT, ADD COLUMN IF NOT EXISTS callback_owner TEXT, ADD COLUMN IF NOT EXISTS callback_for INT`);
    // その架電がコールモード中だったか（2026-12-05 福井さん「コールモード」。効き目をレポートで比べるため）。
    //   空＝この列ができる前の記録・古い画面／0＝オフ／1＝オンで、手で「かける」を押した／2＝オンで、自動で発信した
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS call_mode SMALLINT`);
    // アポを取った人が選んだ商談の長さ（分）（2026-12-24 福井さん）。空＝選んでいない（担当 FS の標準の長さ。fsApoMin）
    await q(`ALTER TABLE mc_call_logs ADD COLUMN IF NOT EXISTS apo_min SMALLINT`);
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS ix_mc_callback_attempt ON mc_call_logs(callback_for) WHERE callback_for IS NOT NULL AND NOT undone`);
    await q(`CREATE UNIQUE INDEX IF NOT EXISTS ix_mc_callback_slot ON mc_call_logs(lead_id,next_at) WHERE customer_quote IS NOT NULL AND NOT undone`);
    await q(`CREATE INDEX IF NOT EXISTS ix_mc_customer_due ON mc_call_logs(next_at) WHERE customer_quote IS NOT NULL AND NOT undone`);
    // 指定再架電の一覧から開かずにかけて、約束が閉じないまま「期限超過」に残っていた分を、そのあとの最初の記録に結びつける
    //   （2026-12-22 福井さん。11/27 からの約束が16件残っていた）。結びつける先が無い約束はそのまま。何度回っても同じ結果
    await q(`UPDATE mc_call_logs a SET callback_for=x.pid, dialed_at=COALESCE(a.dialed_at,a.created_at)
      FROM (SELECT DISTINCT ON (aid) pid, aid FROM (SELECT DISTINCT ON (g.id) g.id AS pid, a2.id AS aid
          FROM mc_call_logs g JOIN mc_call_logs a2 ON a2.lead_id=g.lead_id AND a2.id>g.id AND NOT a2.undone AND a2.callback_for IS NULL
          WHERE g.customer_quote IS NOT NULL AND NOT g.undone AND NOT EXISTS (SELECT 1 FROM mc_call_logs x WHERE x.callback_for=g.id AND NOT x.undone)
          ORDER BY g.id, a2.id) y ORDER BY aid, pid) x
      WHERE a.id=x.aid AND a.callback_for IS NULL`).catch(e => console.error("[mccall] 指定再架電の約束の結びつけ（過去分）", e.message));
    // リスト管理の「今日かけるリスト」から「かける」を出す（2026-11-23 福井さん）。today_src＝その入れ先のリスト（1本だけ。閉じると今までの出し方に戻る）、
    //   today_day＝そのリードがだれかの今日かけるリストに入った日（日本時間の YYYY-MM-DD）
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS today_src BOOLEAN NOT NULL DEFAULT false`);
    // 過去の架電履歴を伏せるリスト（リスト管理で切り替え。kincall の「履歴を見せないリスト」と同じ考え方）（2026-11-25 福井さん）。
    //   前の人の記録に引っぱられずにかけるため、架電画面の「これまで」は自分の記録だけにする。kincall の設定とは別に持つ
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS hide_history BOOLEAN NOT NULL DEFAULT false`);
    await ensureBlind(q);   // 伏せる相手（全員／インターンだけ）。決まりは mcblind.js（2026-12-01 第6段）
    await ensureImp(q);     // 担当者の印象（mc_call_logs.imp。2026-12-01 第6段）
    await ensureHours().catch((e) => console.warn("[mchours] 営業時間の表を作れませんでした（あとで作り直します）", e.message));   // 営業時間の控え（mc_biz_hours。架電画面が読む）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS today_day TEXT`);
    //   today_ord＝今日の分（かけるリスト）の中での並び（0から。小さいほど上）。「かける」はこの順に出す（2026-12-09 福井さん「上から順にかける」。アポ確率→接続率の順は今日の分を作るときに決める）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS today_ord INTEGER`);
    // 企業の優先度（リスト管理で付けたもの。3＝高・2＝中・1＝低・空＝未設定）（2026-11-25 福井さん）。
    //   2026-11-27 から読まない（並びはアポ確率で決める。オーナー「優先度という概念を削除」）。付けた値は消さずに残す
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS prio SMALLINT`);
    await ensureApo(P);   // アポ確率の列（apo_p など）と学ぶ材料の表（2026-11-27）
    // BALES でかけた結果をどこまで順番に入れたか（at＝BALES の最終架電日時・result・kind・why・prev＝入れる前の値）（2026-11-25 福井さん）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS bales_seen JSONB`);
    // BALES のナーチャリングを MOCHICALL へ引き継いだ印（2026-11-25 福井さん）。handover_at＝はじめて引き継いだ日時、
    //   handover_owner＝そのときの BALES の所有者（変わったら担当を付け直す）。handover_src＝引き継ぎの入れ先のリスト（1本だけ）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS handover_at TIMESTAMPTZ`);
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS handover_owner TEXT`);
    // はじめて引き継いだときの元の値（担当・リスト・掛け直し）。引き継ぎをやめて元に戻すときに使う
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS handover_prev JSONB`);
    await q(`ALTER TABLE mc_call_lists ADD COLUMN IF NOT EXISTS handover_src BOOLEAN NOT NULL DEFAULT false`);
    // 追いかけで先にやる印「高」（2026-12-07 福井さん）。付けた日時とだれが付けたか。NULL なら印なし。自動では消さない
    //   （11/27 に廃止した MOCHICALL の「優先度」とも、kinXs の要望の優先度とも別物）
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS fu_high_at TIMESTAMPTZ`);
    await q(`ALTER TABLE mc_call_leads ADD COLUMN IF NOT EXISTS fu_high_by TEXT`);
    await backfillLeadKeys();
    await q(`CREATE TABLE IF NOT EXISTS mc_cross_moves (
      id SERIAL PRIMARY KEY, from_biz TEXT, to_biz TEXT, from_ref TEXT, from_name TEXT, to_list_id INT,
      count INT, reason TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
    // 施策（リスト×トーク）・企業調査・録音の読み取り・折り返しの着信（2026-11-20 福井さん）。mcplay.js
    await ensurePlay(q);
    await ensureMcRec(q);
    await ensureMcApoReply(q);   // アポの案内メールへの先方の返信（2026-12-03）
    await ensureMcHearReply(q);   // ヒアリングのメールへの先方の返信（2026-12-15）
    await ensureMcBan(q);   // アポ禁の申請（2026-12-07）
    await ensureMcBulk(q);   // メール一斉配信・フォーム営業の配信・送った記録・配信停止の台帳（2026-12-24）
    // 受付ブロックで終わりにした会社を、一度だけ掛け直しに戻す（2026-12-09 福井さん「受付ブロックを定期的にアプローチ」「間隔が過ぎた分を戻す」）。
    //   11/26〜12/9 は受付ブロックを「もうかけない」にして、起動のたびに残った会社を終わりにしていた（その処理はここで置きかえた）。
    await reviveBlocked().catch((e) => console.warn("[mccall] 受付ブロックで終わりにした会社を戻せませんでした（次の起動でもう一度ためします）", e.message));
    // 「かける」に出す条件（MQL）の印と、判定に使う SF の項目（2026-11-23）。mcsfsync.js
    await ensureMql(q);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

// ---- 受付ブロックで終わりにした会社を、掛け直しに戻す（一度だけ。2026-12-09 福井さん「受付ブロックを定期的にアプローチ」） ----
//   戻すのは、最後が受付ブロックで終わった会社だけ：
//   ①MOCHICALL の最後の記録が受付ブロック（そのあと BALES でアポ・お断りになったものは除く）
//   ②BALES の最終架電結果が受付ブロックで終わりにしたもの（「受付ブロック：お断り」と、MOCHICALL の最後の記録がアポ・お断りなどのものは除く）
//   最後の受付ブロックから30日たっていない会社は、30日後（前回と違う時間帯）に掛け直しを入れる。
//   30日たった会社は次の時刻を入れず、ふつうの会社に戻す（今日の分の選び方に任せる）。
//   時刻を「いま」にすると、時刻が来た掛け直しとして「かける」の先頭に一度に並び、今日の分を押しのけてしまうため。
//   架電の記録は消さない。済んだ印（mc_lead_keys の _v・blk1）を付けるので、2回目からは何もしない
const BLOCK_SQL = "'受付(ブロック|NG|ＮＧ|拒否)'", FIN_SQL = "'(アポ獲得|お断り)'";
export async function reviveBlocked({ now = new Date() } = {}) {
  if ((await P().query(`SELECT 1 FROM mc_lead_keys WHERE kind='_v' AND k='blk1'`)).rows.length) return null;
  const br = "COALESCE(bales_seen->>'result','')", bk = "COALESCE(bales_seen->>'kind','')";
  const rows = (await P().query(`SELECT id, last_at FROM mc_call_leads WHERE done AND dup_of IS NULL AND (
      (last_outcome = 'blocked' AND NOT (${bk} = 'final' AND (${br} !~ ${BLOCK_SQL} OR ${br} ~ ${FIN_SQL})))
      OR (${bk} IN ('final', 'miss') AND ${br} ~ ${BLOCK_SQL} AND ${br} !~ ${FIN_SQL}
          AND COALESCE(last_outcome, '') NOT IN ('apo', 'reject', 'invalid', 'ban', 'single', 'doc_send', 'inquiry')))`)).rows;
  const ids = [], at = [], why = []; let later = 0;
  for (const r of rows) {
    const b = r.last_at ? nextAfterBlock(new Date(r.last_at)) : null;
    ids.push(r.id);
    if (b && b.at > now) { at.push(b.at); why.push(b.why); later++; } else { at.push(null); why.push(null); }
  }
  for (let i = 0; i < ids.length; i += 1000)
    await P().query(`UPDATE mc_call_leads c SET done = false, next_at = u.t, next_why = u.w
      FROM unnest($1::int[], $2::timestamptz[], $3::text[]) AS u(id, t, w) WHERE c.id = u.id AND c.done`, [ids.slice(i, i + 1000), at.slice(i, i + 1000), why.slice(i, i + 1000)]);
  await P().query(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ('_v', 'blk1', 0) ON CONFLICT DO NOTHING`);
  const out = { revived: ids.length, later, now: ids.length - later };
  console.log(`[mccall] 受付ブロックで終わりにした会社を戻しました：${ids.length}件（${BLOCK.days}日たっていない ${later}件は${BLOCK.days}日後に掛け直し・たった ${out.now}件はふつうの会社に戻す）`);
  return out;
}

// ---- お断り・アポで終わりにした会社を、日数がたったら戻す（2026-12-23 福井さん「アポ獲得かどうか・お断りを条件から外して」） ----
//   なぜ：かけるリストの条件からアポ獲得・お断りを外しても、MOCHICALL で終わりにした印（done）が残っていると「かける」には二度と出ない。
//   戻すのは：アポ＝最後の動きから RECENT_DAYS 日・お断り＝OUT_DAYS 日たち、今日以降の商談の予定が無いもの。
//   番号違い・アプローチ禁止・窓口一本化で終わった会社、顧客リスト（CS）、キャリミキは戻さない。記録・担当は変えない。
//   流れの数え直しのはじめに動く（新しい定期処理は足さない）。商談が進行中・受注の会社はアポ禁の名簿で外れる
export async function reviveEnded() {
  const br = "COALESCE(c.bales_seen->>'result','')", fin = "COALESCE(c.bales_seen->>'kind','') = 'final'", lo = "COALESCE(c.last_outcome,'')";
  const r = await P().query(`UPDATE mc_call_leads c SET done = false, next_at = NULL, next_why = NULL
    WHERE c.done AND c.dup_of IS NULL AND c.src <> 'cust' AND c.last_at IS NOT NULL AND ${lo} NOT IN ('invalid', 'ban', 'single')
      AND (((${lo} = 'apo' OR (${fin} AND ${br} ~ 'アポ獲得')) AND c.last_at < now() - interval '${RECENT_DAYS} days')
        OR ((${lo} = 'reject' OR (${fin} AND ${br} ~ 'お断り')) AND c.last_at < now() - interval '${OUT_DAYS} days'))
      AND NOT (${lo} = 'reject' AND c.last_at >= now() - interval '${OUT_DAYS} days')
      AND NOT EXISTS (SELECT 1 FROM mc_call_lists x WHERE x.id = c.list_id AND x.product = 'careermixer')
      AND NOT EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone AND g.apo_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'))`);
  if (r.rowCount) console.log(`[mccall] お断り・アポで終わりにした会社のうち、日数がたって商談の予定も無い ${r.rowCount}件を、かけられる会社に戻しました`);
  return r.rowCount;
}

// Bales の行から、会社名・電話・担当者を取り出す（camelCase と snake_case の両方がある）
export function fromBales(d = {}) {
  const g = (...ks) => { for (const k of ks) { const v = d[k]; if (v != null && String(v).trim()) return String(v).trim(); } return ""; };
  return { company: g("companyName", "company_name"), phone: g("companyTel1", "company_tel1", "personalTel", "personal_tel"), person: g("targetName", "target_name") };
}
// 1社にある電話番号を全部（代表・電話2・担当者直通・受付で聞いた直通）
function phonesOf(lead, data = {}) {
  const out = []; const seen = new Set();
  const add = (label, v) => { const n = digits(v); if (n.length < 9 || seen.has(n)) return; seen.add(n); out.push({ label, number: String(v).trim(), digits: n }); };
  add("代表", lead.phone);
  const NAMES = { companyTel1: "代表", company_tel1: "代表", companyTel2: "電話2", company_tel2: "電話2", personalTel: "担当者直通", personal_tel: "担当者直通" };
  for (const [k, v] of Object.entries(data || {})) if (/tel|phone/i.test(k) && typeof v !== "object") add(NAMES[k] || k, v);
  if (lead.gate && lead.gate.direct) add("受付で聞いた直通", lead.gate.direct);
  const info = lead.info || {};
  for (const p of info.phones || []) add(p.label || "追加の番号", p.number);
  for (const c of info.contacts || []) if (c.phone) add(`担当者 ${c.name || ""}${c.role ? `（${c.role}）` : ""}`.trim(), c.phone);
  return out;
}

async function nameMap() {
  const us = await listUsers().catch(() => []);
  return new Map(us.filter((u) => u && u.email).map((u) => [String(u.email).toLowerCase(), String(u.name || u.email)]));
}
// 履歴の行が、どの事業部の架電・活動か（2026-11-30 福井さん「過去架電履歴で MO 事業部なのか DOC 事業部なのか判別できる UI に」）。
//   MOCHICALL の記録と BALES は MO、kincall の記録は DOC。SF と Zoom の行は、した人のメンバー管理の事業で決める
//   （MOCHICA だけなら MO・DOC だけなら DOC。両方・どちらも無い・名簿に無い人は決めつけず空にする）
// 名前・メールから事業部を引く関数を返す（メンバー管理の事業で決める。MOCHICA だけなら MO・DOC だけなら DOC・両方や名簿に無い人は空）
async function bizByWho() {
  const norm = (v) => String(v || "").normalize("NFKC").replace(/[\s　]+/g, "").toLowerCase();
  const by = new Map();
  for (const m of await listMembers().catch(() => [])) {
    const b = Array.isArray(m.businesses) ? m.businesses : [], mo = b.includes("MOCHICA"), doc = b.includes("DOC");
    const v = mo && !doc ? "MO" : doc && !mo ? "DOC" : "";
    if (v) for (const k of [norm(m.name), norm(m.email)]) if (k) by.set(k, v);
  }
  return (who) => by.get(norm(who)) || "";
}
async function tagBiz(items) {
  for (const t of items) { if (t.src === "kinbot" || t.src === "Bales") t.biz = "MO"; else if (t.src === "DOC") t.biz = "DOC"; }
  const rest = items.filter((t) => !t.biz && t.who);
  if (!rest.length) return;
  const of = await bizByWho();
  for (const t of rest) t.biz = of(t.who);
}
function jstText(d) { if (!d) return ""; const j = new Date(new Date(d).getTime() + 9 * 3600e3); return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`; }
function outcomeLabel(o) { for (const r of Object.values(REACH)) if (r.outcomes[o]) return r.outcomes[o]; return o || ""; }

// 前回の架電を1行にまとめる（ASUMO 案3：「10/21 福井 受付NG → 担当は田中さん・午後なら在席 → 11月に再架電」）
function oneLine(log, gate, names) {
  if (!log) return "";
  const parts = [`${jstText(log.created_at).split(" ")[0]} ${names.get(String(log.caller || "").toLowerCase()) || log.caller || ""} ${outcomeLabel(log.outcome)}${log.reason ? `（${log.reason}）` : ""}`];
  const g = gate || {}; const gg = [g.name ? `担当は${g.name}さん` : "", g.hours ? `${g.hours}なら在席` : "", g.direct ? `直通あり` : ""].filter(Boolean);
  if (gg.length) parts.push(gg.join("・"));
  if (log.next_at) parts.push(`${jstText(log.next_at)} に再架電`);
  return parts.join(" → ");
}

// 会社名を比べるための形（全角半角・空白・株式会社などの違いをならす）。マイナビの調べ結果を会社ごとに持つのに使う
//   中身は server/mcmodel_*.jscompany.js（会社名の入口。結果は前と同じ）
export function companyKey(name) { return companyKeyOf(name); }

// ---- リードの重複の鍵（2026-11-18 福井さん「リードの重複が絶対に起こらないルール」） ----
//   同じリード＝「会社名が同じ」かつ「電話番号・メールアドレス・Web ページ・法人番号のどれか1つが同じ」（福井さん決定）。
//   会社名だけでは決めない（同じ名前の別の会社を止めてしまうため）。番号などだけでも決めない（グループ会社の代表番号など）。
//   なので鍵は「会社名｜値」の組み合わせ。会社名が無い・4つのどれも無いリードは、鍵が作れず判定できない（入れるが、件数を知らせる）。
//   電話は数字だけ（+81 は 0 に）で9桁以上、メールは小文字、Web はドメイン（www. を外す）、法人番号は13桁
const MAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
export function phoneKey(v) { return phoneKeyOf(v); }   // 中身は server/mcmodel_*.jsphone.js（電話の入口。結果は前と同じ）
// 元のデータ（Bales/CSV/DOC）は、項目の名前で読む。担当者・所有者・作成者などの項目と社内のドメインは、
// うちの人のメールや URL なので使わない（使うと関係ないリードどうしが同じ鍵になる）
const OWN_FIELD = /operator|owner|user|staff|creat|updat|setter|rep_|sender|担当|所有|作成|更新/i;
const OWN_DOMAIN = /(^|[@.])(neo-career|c-career|neocareer)\./i;
const SERVICE_HOST = /(^|\.)(balescloud|bales|salesforce|force|lightning|mynavi|rikunabi|doda|google|googleusercontent|zoom|vercel|railway|doc-room|miitel|linkedin|facebook|twitter|x|instagram|wantedly|indeed)\./i;
const WEB_FIELD = /url|web|hp$|homepage|site|ホームページ|サイト/i;
const CORP_FIELD = /法人番号|corporate_?number|houjin|corp_?no/i;
export function webKey(v) {
  let s = String(v || "").trim().toLowerCase(); if (!s || MAIL_RE.test(s)) return "";
  if (!/^https?:\/\//.test(s)) { if (!/^[a-z0-9.-]+\.[a-z]{2,}/.test(s)) return ""; s = "http://" + s; }
  try { const h = new URL(s).hostname.replace(/^www\./, ""); return /\./.test(h) && !OWN_DOMAIN.test(h) && !SERVICE_HOST.test(h) ? h : ""; } catch { return ""; }
}
export function corpKey(v) { const d = digits(v); return d.length === 13 ? d : ""; }
function fieldsIn(o, re) { const out = []; for (const [k, v] of Object.entries(o || {})) if ((typeof v === "string" || typeof v === "number") && re.test(k) && !OWN_FIELD.test(k)) out.push(String(v)); return out; }
export function leadKeys({ company, phone, info, data } = {}) {
  const co = companyKey(company); if (co.length < 2) return [];
  const I = info || {}; const m = new Map();
  const add = (kind, v) => { if (v) m.set(`${kind}\u0000${co}|${v}`, { kind, k: `${co}|${v}` }); };
  for (const p of [phone, ...(I.phones || []).map((x) => x.number), ...(I.contacts || []).map((x) => x.phone)]) add("tel", phoneKey(p));
  for (const e of [I.email, ...(I.contacts || []).map((x) => x.email), ...fieldsIn(data, /mail|メール/i)]) { const x = String(e || "").trim().toLowerCase(); if (MAIL_RE.test(x) && !OWN_DOMAIN.test(x)) add("mail", x); }
  for (const w of [I.web, ...fieldsIn(data, WEB_FIELD)]) add("web", webKey(w));
  for (const c of [I.corp, ...fieldsIn(data, CORP_FIELD)]) add("corp", corpKey(c));
  return [...m.values()];
}
// 使わないと決めた鍵（過去分の登録で21件以上のリードに出たもの）。kind を「ign:種類」にして同じ表に置く
async function dropIgnored(db, keys) {
  if (!keys.length) return keys;
  const ig = new Set((await db.query(`SELECT kind, k FROM mc_lead_keys WHERE kind = ANY($1) AND k = ANY($2)`, [[...new Set(keys.map((x) => `ign:${x.kind}`))], keys.map((x) => x.k)])).rows.map((r) => `${r.kind.slice(4)}\u0000${r.k}`));
  return ig.size ? keys.filter((x) => !ig.has(`${x.kind}\u0000${x.k}`)) : keys;
}
const KEY_LABEL = { tel: "会社名と電話番号", mail: "会社名とメールアドレス", web: "会社名と Web ページ", corp: "会社名と法人番号" };
// 鍵がほかのリードに使われていれば、その1件を返す（自分のものは除く）
async function keyHit(db, keys, selfId = 0) {
  if (!keys.length) return null;
  const r = (await db.query(`SELECT x.kind, x.k, x.lead_id, c.company, l.name AS list FROM mc_lead_keys x JOIN unnest($1::text[], $2::text[]) AS u(kind, k) ON u.kind=x.kind AND u.k=x.k
    LEFT JOIN mc_call_leads c ON c.id=x.lead_id LEFT JOIN mc_call_lists l ON l.id=c.list_id WHERE x.lead_id <> $3 LIMIT 1`, [keys.map((x) => x.kind), keys.map((x) => x.k), selfId])).rows[0];
  return r || null;
}
export function dupSamples() { const a = []; return { push(company, h) { if (a.length < 5 && h && h.company) a.push(`${company || "（名前なし）"}：${dupText(h)}`); }, list: a }; }
export function dupText(h) { return h ? `${KEY_LABEL[h.kind] || h.kind}が「${h.company || "（名前なし）"}」${h.list ? `（リスト「${h.list}」）` : ""}と同じ` : ""; }
// リードを1件入れる。鍵の確かめ・リードの追加・鍵の登録を1つのまとまり（トランザクション）で行うので、
// 同時に2人が取り込んでも二重には入らない（2人目は主キーで断られて、まるごと取り消される）
// アプローチ禁止の名簿を読む。読めないときは取り込みを止める（読めないまま入れると禁止の会社が混ざるため。2026-11-20）
async function banListOrStop() {
  try { await loadApproachBans(); }
  catch (e) { console.error("[mccall] アプローチ禁止の名簿が読めないため止めました", e.message); throw new Error("アプローチ禁止の名簿を確認できなかったため、念のため1件も入れていません。少し待ってからやり直してください"); }
}
// リードの出し入れの入口（server/mcmodel_leadrepo.js）。取り込み（CSV・DOC）は Lead を作ってここから入れる。ほかの取り込みも順にここへ移す
const leadRepo = new LeadRepository((cols, ctx) => addLeadUnique(cols, ctx));
export async function addLeadUnique(cols, ctx = {}) {
  // どの取り込みから呼ばれても、最後にここで必ずアプローチ禁止をはじく（呼ぶ側の確かめ忘れがあっても入らないように）。
  //   電話は代表・追加・担当者の番号すべてと、元のデータの電話らしい項目も見る
  const dataPhones = Object.entries(ctx.data || {}).filter(([k, v]) => /電話|tel|phone|携帯|mobile/i.test(k) && (typeof v === "string" || typeof v === "number")).map(([, v]) => String(v));
  //   ロープレ・動作確認用の会社名ではないリードも入れない（消しても取り込み直しで戻ってこないように。呼ぶ側では「入れなかった」として数える）
  if (isJunkCompany(cols.company)) return { added: false, banned: true, junk: true };
  if (await approachBanHitLead({ company: cols.company, phone: cols.phone, info: cols.info, sf_lead_id: cols.sf_lead_id }, dataPhones)) return { added: false, banned: true };
  let keys = leadKeys({ company: cols.company, phone: cols.phone, info: cols.info, data: ctx.data });
  const c = await P().connect();
  try {
    await c.query("BEGIN");
    keys = await dropIgnored(c, keys);
    const hit = await keyHit(c, keys);
    if (hit) { await c.query("ROLLBACK"); return { added: false, dup: hit }; }
    const names = Object.keys(cols);
    const row = (await c.query(`INSERT INTO mc_call_leads (${names.join(",")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(",")}) ON CONFLICT DO NOTHING RETURNING id`, names.map((n) => cols[n]))).rows[0];
    if (!row) { await c.query("ROLLBACK"); return { added: false, dup: { kind: "src" } }; }
    if (keys.length) await c.query(`INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT a, b, $3 FROM unnest($1::text[], $2::text[]) AS u(a, b)`, [keys.map((x) => x.kind), keys.map((x) => x.k), row.id]);
    await c.query("COMMIT");
    return { added: true, id: row.id, nokey: !keys.length };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    if (e.code === "23505") return { added: false, dup: { kind: "race" } };
    throw e;
  } finally { c.release(); }
}
// 鍵の表を作る前から入っていたリードの鍵を、古い順（id の小さい順）に登録する（1回だけ）。
// 後から入った重複には dup_of を付けて、かける順番から外す（消さない）
async function backfillLeadKeys() {
  const done = (await P().query(`SELECT 1 FROM mc_lead_keys WHERE kind='_v' AND k='2'`)).rows.length;
  if (done) return;
  if ((await P().query(`SELECT 1 FROM mc_lead_keys WHERE kind='_v' AND k='1'`)).rows.length) {
    await P().query(`DELETE FROM mc_lead_keys`);
    await P().query(`UPDATE mc_call_leads SET dup_of=NULL WHERE dup_of IS NOT NULL`);
  }
  const base = `SELECT c.id, c.company, c.phone, c.info, c.data, c.dup_ok FROM mc_call_leads c`;
  let rows;
  // Bales・DOC の元のデータのメールも鍵にする（表が無い環境では、kinbot に持っているものだけで登録する）
  try {
    rows = (await P().query(`SELECT c.id, c.company, c.phone, c.info, COALESCE(c.data, '{}'::jsonb) || COALESCE(r.data, '{}'::jsonb) || COALESCE(jsonb_build_object('email', t.email), '{}'::jsonb) AS data, c.dup_ok
      FROM mc_call_leads c
      LEFT JOIN mochica_bales_rows r ON ${rowOfLead("c", "r")}
      LEFT JOIN call_targets t ON c.src='doc' AND t.id::text=c.src_key ORDER BY c.id`)).rows;
  } catch (e) { console.error("[mccall] 重複の鍵：元のデータを読めなかったので kinbot の分だけで登録します", e.message); rows = (await P().query(`${base} ORDER BY c.id`)).rows; }
  // 同じ鍵が21件以上のリードに出るものは、社内のメール・コールセンターの番号などの見込みが高いので鍵にしない（ログに残す）
  const freq = new Map(); const keysOf = new Map();
  for (const r of rows) { const ks = leadKeys(r); keysOf.set(r.id, ks); for (const x of ks) { const kk = `${x.kind}\u0000${x.k}`; freq.set(kk, (freq.get(kk) || 0) + 1); } }
  const wide = [...freq.entries()].filter(([, n]) => n > 20);
  if (wide.length) console.error(`[mccall] 重複の鍵：21件以上のリードに出る鍵 ${wide.length}個は使いません`, wide.slice(0, 10).map(([kk, n]) => `${kk.replace("\u0000", ":")}=${n}`).join(", "));
  const wideSet = new Set(wide.map(([kk]) => kk));
  if (wide.length) { const sp = wide.map(([kk]) => kk.split("\u0000"));
    await P().query(`INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT 'ign:' || a, b, 0 FROM unnest($1::text[], $2::text[]) AS u(a, b) ON CONFLICT DO NOTHING`, [sp.map((x) => x[0]), sp.map((x) => x[1])]); }
  const owner = new Map(); const dups = [];
  for (const r of rows) {
    const keys = keysOf.get(r.id).filter((x) => !wideSet.has(`${x.kind}\u0000${x.k}`));
    const first = keys.map((x) => owner.get(`${x.kind}\u0000${x.k}`)).find(Boolean);
    if (first && !r.dup_ok) { dups.push([r.id, first]); continue; }
    for (const x of keys) { const kk = `${x.kind}\u0000${x.k}`; if (!owner.has(kk)) owner.set(kk, r.id); }
  }
  const ent = [...owner.entries()].map(([kk, id]) => { const [kind, k] = kk.split("\u0000"); return { kind, k, id }; });
  for (let i = 0; i < ent.length; i += 5000) {
    const s = ent.slice(i, i + 5000);
    await P().query(`INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT DO NOTHING`, [s.map((x) => x.kind), s.map((x) => x.k), s.map((x) => x.id)]);
  }
  if (dups.length) await P().query(`UPDATE mc_call_leads c SET dup_of=u.f FROM unnest($1::int[], $2::int[]) AS u(id, f) WHERE c.id=u.id`, [dups.map((d) => d[0]), dups.map((d) => d[1])]);
  await P().query(`INSERT INTO mc_lead_keys (kind, k, lead_id) VALUES ('_v','2',0) ON CONFLICT DO NOTHING`);
  console.log(`[mccall] 重複の鍵を登録しました（リード ${rows.length}件・鍵 ${ent.length}個・重複で止めたリード ${dups.length}件）`);
}

// ---- マイナビの調べ（2026-11-18 福井さん「リードのマイナビ掲載有無及びマイナビ情報の反映」。Web検索で自動・取込時にまとめて） ----
//   取り込んだ会社を順番に調べる（同時に2社まで。検索とAIの費用・速さを抑える）。
//   掲載ありは30日、見つからないは14日、失敗は1時間たったら調べ直す。
//   検索の鍵が無い・失敗したときは「失敗」として残して画面に出す（「見つからない」と取り違えない＝ルール5）
const MYNAVI_TTL = { listed: 30 * 86400e3, notfound: 14 * 86400e3, error: 3600e3 };
const _mnQueue = new Map(); let _mnRunning = 0;
// 人が開いて待っている会社（1社ずつ）は別の列にして、業務時間中もすぐ調べる。取り込み・夜の先回りでまとめて頼まれた分（_mnQueue）は
//   夜の窓（21:00〜翌7:00）まで持っておく（2026-12-02 福井さん「業務時間中に動かすには重すぎた」）。持つのは MN_HOLD_MAX 社まで（超えた分は、開いたとき・次の夜の先回りで調べる）
const _mnHot = new Map(); const MN_HOLD_MAX = 20000;
async function mynaviCheck(ckey, company) {
  try {
    //   リードの会社のメール・Web は、マイナビのページにメールがあったときだけ読む（同じ名前の別の会社を見分ける。server/mcmnid.js）
    let d = await lookupMynaviFree(company, { domains: () => import("./mcmnid.js").then((m) => m.leadDomains(ckey)) });
    if (d.status === "error") throw new Error(d.error || "Web 検索が使えませんでした");
    //   調べ直し（30日ごと）で、前に読んだ問合せ先のメールを消さない。前に「同じ名前の別の会社」と分かったページがまた見つかったら、掲載ありにしない
    //   （会社概要の面にはメールが無いことが多く、ここだけでは見分けられないため）
    const prev = (await P().query(`SELECT data FROM mc_mynavi WHERE ckey=$1`, [ckey]).catch(() => ({ rows: [] }))).rows[0];
    const pd = (prev && prev.data) || {};
    const corpOf = (u) => (String(u || "").match(/corp(?:Id=)?(\d+)/) || [])[1] || "";
    if (d.status === "listed" && pd.other && corpOf(pd.otherUrl) && corpOf(pd.otherUrl) === corpOf(d.url)) d = { ...pd, checkedAt: new Date().toISOString() };
    else if (d.status === "listed" && !d.mail && pd.mail && corpOf(pd.url) === corpOf(d.url)) d = { ...d, mail: pd.mail, mailDomains: pd.mailDomains, mailMatch: pd.mailMatch };
    await P().query(`INSERT INTO mc_mynavi (ckey, company, data, at) VALUES ($1,$2,$3,now()) ON CONFLICT (ckey) DO UPDATE SET company=$2, data=$3, at=now()`, [ckey, company, d]);
  } catch (e) {
    console.error("[mccall] マイナビを調べられませんでした", company, e.message);
    await P().query(`INSERT INTO mc_mynavi (ckey, company, data, at) VALUES ($1,$2,$3,now()) ON CONFLICT (ckey) DO UPDATE SET data=$3, at=now()`,
      [ckey, company, { status: "error", error: String(e.message).slice(0, 200), checkedAt: new Date().toISOString() }]).catch(() => {});
  }
}
function mynaviPump() {
  while (_mnRunning < 2) {
    const from = _mnHot.size ? _mnHot : (inNight() && _mnQueue.size ? _mnQueue : null);
    if (!from) return;
    const [ckey, company] = from.entries().next().value; from.delete(ckey); _mnRunning++;
    mynaviCheck(ckey, company).finally(() => { _mnRunning--; mynaviPump(); });
  }
}
export const mynaviQueueState = () => ({ running: _mnRunning, hot: _mnHot.size, held: _mnQueue.size });
// まだ調べていない・古くなった会社だけ順番に入れる。wait:true＝人が開いて待っている会社（すぐ調べる）
export async function mynaviEnqueue(companies, { wait = false } = {}) {
  const m = new Map(); for (const c of companies) { const k = companyKey(c); if (k && k.length >= 2 && !m.has(k)) m.set(k, String(c).trim()); }
  if (!m.size) return 0;
  const have = (await P().query(`SELECT ckey, data->>'status' AS st, at FROM mc_mynavi WHERE ckey = ANY($1)`, [[...m.keys()]])).rows;
  const fresh = new Set(have.filter((r) => Date.now() - new Date(r.at).getTime() < (MYNAVI_TTL[r.st] || 0)).map((r) => r.ckey));
  let n = 0;
  for (const [k, c] of m) {
    if (fresh.has(k)) continue;
    if (wait) { if (!_mnHot.has(k)) { _mnQueue.delete(k); _mnHot.set(k, c); n++; } }
    else if (!_mnHot.has(k) && !_mnQueue.has(k) && _mnQueue.size < MN_HOLD_MAX) { _mnQueue.set(k, c); n++; }
  }
  mynaviPump(); return n;
}
// ---- BALES でかけた結果を「かける」の順番に入れる（2026-11-25 福井さん「BALES架電履歴の更新を追跡してリストの優先度に反映」） ----
//   見張りで届いた架電は db.js の mcFeedApply が取り込んだリスト（mochica_bales_rows）に写す。ここでは、その行の最終架電が
//   まだ入れていないもので、24時間以内なら、MOCHICALL のリードの「終わり・次にかける時刻」を mcbalessync.js の決まりで変える。
//   新しい定期処理は足さず、見張りの行が届いたとき・リストを取り込み直したときだけ動く（自動で回る処理を増やさないため）。
//   今だれかが開いているリードは動かさない（その人がかけているところなので）。次に見張りの行が届いたときに入れ直す
let _balesRates = null, _balesRun = null;
export function applyBalesCalls() {
  // BALES からの書き込みを止めているあいだは何もしない（2026-12-15 福井さん「BALES のデータで MOCHICALL を上書きしない」。mcbalessync.js の balesSyncOff）。
  //   続けて動くナーチャリングの引き継ぎ（BALES の所有者で担当を付け替える）も、ここで一緒に止まる
  if (balesSyncOff()) return Promise.resolve({ off: true });
  if (_balesRun) return _balesRun;
  _balesRun = (async () => {
    await ensure();
    const now = new Date();
    const since = new Date(now.getTime() + 9 * 3600e3 - MAX_AGE_H * 3600e3).toISOString().slice(0, 19);   // BALES の日時は「…+09:00」の日本時間の文字なので、同じ形で比べる
    const rows = (await P().query(`SELECT c.id, c.last_at, c.miss_streak, c.gate, c.done, c.next_at, c.next_why, c.parked_at,
        (c.locked_by IS NOT NULL AND c.locked_at >= now() - interval '10 minutes') AS busy, b.data->>'lastCalledAt' AS bat,
        (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(b.data) e WHERE e.key IN ('lastCalledAt','lastCalledComment','callResult','lastActivityComment') OR e.key ~ '^nextActions\\.[0-9]+\\.') AS d
      FROM mc_call_leads c JOIN mochica_bales_rows b ON ${rowOfLead("c", "b")}
        JOIN mochica_bales_lists l ON l.list_key = b.list_key AND l.run_at = b.run_at
      WHERE c.biz = $1 AND NOT c.done AND c.dup_of IS NULL AND COALESCE(b.data->>'lastCalledAt', '') >= $2
        AND COALESCE(b.data->>'lastCalledAt', '') > COALESCE(c.bales_seen->>'at', '') LIMIT 2000`, [BIZ, since])).rows;
    const rates = _balesRates ? await _balesRates().catch(() => null) : null;
    const out = { seen: rows.length, final: 0, promise: 0, block: 0, miss: 0, other: 0, skip: 0, busy: 0 };
    for (const r of rows) {
      if (r.busy) { out.busy++; continue; }
      const p = planFromBales(r.d || {}, r, { now, rates });
      if (!p) {   // MOCHICALL の記録のほうが新しいなど：見たことだけ残して、次から見ない
        await P().query(`UPDATE mc_call_leads SET bales_seen = jsonb_build_object('at', $2::text, 'kind', 'skip', 'seen_at', now()) WHERE id = $1`, [r.id, r.bat]);
        out.skip++; continue;
      }
      const seen = { at: r.bat, result: String((r.d || {}).callResult || "").slice(0, 60), kind: p.kind, why: String(p.note || p.why || "").slice(0, 200), seen_at: now.toISOString(),
        prev: { done: r.done, next_at: r.next_at, next_why: r.next_why, miss_streak: r.miss_streak || 0, last_at: r.last_at } };
      // 終わったリード・ほかの人が開いたばかりのリードは、入れる直前にもう一度確かめて動かさない
      await P().query(`UPDATE mc_call_leads SET done = $2, next_at = $3, next_why = $4, miss_streak = $5, parked_at = CASE WHEN $6 THEN now() ELSE parked_at END,
          attempts = attempts + 1, last_at = GREATEST(COALESCE(last_at, $7::timestamptz), $7::timestamptz), bales_seen = $8
        WHERE id = $1 AND NOT done AND (locked_by IS NULL OR locked_at < now() - interval '10 minutes')`,
        [r.id, !!p.done, p.nextAt, p.nextAt ? p.why : null, Math.max(0, p.streak | 0), !!p.parked, new Date(Date.parse(r.bat)), seen]);
      out[p.kind]++;
    }
    if (out.seen) console.log(`[mccall] BALES の架電を順番に入れました：${JSON.stringify(out)}`);
    // 続けて、BALES のナーチャリングの引き継ぎも新しくする（同じきっかけで動かす。新しい定期処理は足さない）
    if (_handoverFn) _handoverFn().catch((e) => console.warn("[mccall] ナーチャリングを引き継げませんでした:", e.message));
    return out;
  })().finally(() => { _balesRun = null; });
  return _balesRun;
}
let _handoverFn = null;   // 下の app の中で入れる（balesMain などを使うため）
async function mynaviOf(company) {
  const k = companyKey(company); if (!k) return null;
  const r = (await P().query(`SELECT data, at FROM mc_mynavi WHERE ckey=$1`, [k]).catch(() => ({ rows: [] }))).rows[0];
  if (!r || Date.now() - new Date(r.at).getTime() >= (MYNAVI_TTL[(r.data || {}).status] || 0)) { await mynaviEnqueue([company], { wait: true }).catch(() => {}); }
  if (!r) return { status: "checking" };
  return (_mnHot.has(k) || _mnQueue.has(k)) && (r.data || {}).status === "error" ? { status: "checking" } : r.data;
}

// ---- ヒアリング（2026-11-18 福井さん「検討時期・採用ニーズの明記／接触人数・採用目標人数のヒヤリング」） ----
//   検討時期は SF の「検討開始時期」と同じ 1月〜12月（SF の選択肢に合わせる。未定も残せる）。
//   接触人数は「説明会・面接の参加人数」（福井さん決定）。人数は数字だけにして、あとで集計できるようにする
// 項目の定義・形のそろえ方・アポにしてよいかの判定は server/mchearing.js（28項目。画面にも /api/mccall/meta で渡す）
export const hearingLines = (h) => hearLines(h, NEED_CHOICES);
// 採用目標人数 → SF の「採用人数(選択リスト)」の選択肢は server/mcsffill.js の hiresBucket（上で読み込んで、ここからも出している）

// ---- 条件で割り振る（2026-11-19 福井さん「SHOBO のリスト管理を kinbot 準拠で」） ----
// まだ属性を計算していない（または計算のしかたが古い）リードの seg を埋める。リストを開いたときに、そのリストの分だけ。
//   Bales のリードは取り込んだ行（ホットの判定・SF のリード）、DOC のリードは kincall の行（ソース・業種・最後にかけた日時）も読む
export async function refreshSeg(listId, { budgetMs = 0 } = {}) {
  // 1つのリストでも、いくつかのリストでも（SHOBO のほかのリストから持ってくるとき）
  const ids = (Array.isArray(listId) ? listId : [listId]).map((x) => parseInt(x, 10)).filter((x) => x > 0);
  if (!ids.length) return 0;
  let n = 0; const t0 = Date.now();
  for (let round = 0; round < 80; round++) {
    // リード管理の画面（全リスト）は、BALES から移した2万件を一度に計算すると開くまで待たされるので、時間で区切って残りは次に回す
    if (budgetMs && round > 0 && Date.now() - t0 > budgetMs) break;
    // DOC の行との結びつけは CASE の中で数字にする。AND で並べるだけだと、Postgres が先に「k1|r1」のような BALES の鍵まで
    // 数字にしようとして全体が失敗することがある（実行計画しだい。2026-11-20 全リストを数えるリード管理で見つけた）
    const rows = (await P().query(`SELECT c.id, c.src, c.company, c.phone, c.person, c.data, c.hearing, c.fill->'source' AS fsrc,
        b.hot_d, b.sf->'lead' AS sf_lead, b.data AS b_data,
        t.source AS t_source, t.industry AS t_industry, t.status AS t_status, t.extra AS t_extra,
        (SELECT max(l.at) FROM call_logs l WHERE c.src='doc' AND l.target_id = t.id) AS t_last
      FROM mc_call_leads c
      LEFT JOIN mochica_bales_rows b ON ${rowOfLead("c", "b")}
      LEFT JOIN call_targets t ON c.src='doc' AND t.id = (CASE WHEN c.src_key ~ '^[0-9]{1,9}$' THEN c.src_key::int END)
      -- 9桁までに絞る：DOC 以外（BALES など）の12桁の番号も CASE は全行で評価されるため、int に入りきらず全体が止まった（2026-11-20）
      WHERE c.list_id = ANY($1::int[]) AND (c.seg IS NULL OR COALESCE((c.seg->>'v')::int,0) < $2) ORDER BY c.id LIMIT 1000`, [ids, SEG_V])).rows;
    if (!rows.length) break;
    // Bales のリードは中身を mc_call_leads に持たず、取り込んだ行（mochica_bales_rows）を読む（架電画面と同じ）
    const items = rows.map((r) => ({ id: r.id, seg: segOf({ src: r.src, data: r.src === "bales" ? r.b_data : r.data, company: r.company, phone: r.phone, person: r.person, hearing: r.hearing, hotD: r.hot_d, sfLead: r.sf_lead,
      doc: r.src === "doc" ? { source: r.t_source, industry: r.t_industry, status: r.t_status, extra: r.t_extra, last_at: r.t_last } : null }) }));
    // 人が直したリードソース（CSV でまとめて直した値。server/mcbulkfix.js）は、属性を計算し直しても元のデータの値に戻さない（2026-12-01 第4段）
    for (let i = 0; i < rows.length; i++) { const f = rows[i].fsrc; if (f && f.by === "human" && f.v) items[i].seg.source = String(f.v).slice(0, 60); }
    await P().query(`UPDATE mc_call_leads c SET seg = x.seg FROM jsonb_to_recordset($1::jsonb) AS x(id int, seg jsonb) WHERE c.id = x.id`, [JSON.stringify(items)]);
    n += rows.length;
    if (rows.length < 1000) break;
  }
  return n;
}
// ---- SF の検討開始時期が書かれた日を埋める（2026-11-25 福井さん「情報源が1年以上前なら古い可能性があるので架電可能に」） ----
//   SF のリードの項目履歴（LeadHistory）で、検討開始時期が最後に書かれた日を見る。履歴が無い（履歴を取り始める前に書かれた・作ったときから入っていた）ときは
//   SF の最終活動日、それも無ければリードを作った日（福井さん決定）。調べた日を when_chk_at に残し、30日たったら調べ直す（SF で書き直されることがあるため）。
//   「かける」を開いたときに裏で少しずつ（2分に1回・1000件まで）。SF の呼び出しは200件ごとに2回（履歴とリード）
let _whenFillAt = 0, _whenFilling = null;
export async function fillWhenSrc(owner, listIds) {
  const ids = (Array.isArray(listIds) ? listIds : [listIds]).map((x) => parseInt(x, 10)).filter((x) => x > 0);
  if (!owner || !ids.length || _whenFilling || Date.now() - _whenFillAt < 2 * 60e3) return 0;
  _whenFillAt = Date.now();
  _whenFilling = (async () => {
    const rows = (await P().query(`SELECT id, sf_lead_id FROM mc_call_leads WHERE list_id = ANY($1::int[]) AND NOT done AND dup_of IS NULL
        AND sf_lead_id ~ '^00Q[0-9A-Za-z]{12,15}$' AND NULLIF(seg->>'whenYm','') IS NOT NULL AND (when_chk_at IS NULL OR when_chk_at < now() - interval '30 days')
      ORDER BY id LIMIT 1000`, [ids])).rows;
    let n = 0;
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200);
      const inList = [...new Set(part.map((r) => r.sf_lead_id))].map((x) => `'${x}'`).join(",");
      const k15 = (x) => String(x || "").slice(0, 15);   // SF の Id は15けたと18けたがある（先頭15けたは同じ）
      const hist = new Map();
      try {
        for (const h of (await sfQueryAll(owner, `SELECT LeadId, CreatedDate FROM LeadHistory WHERE Field = 'Start_Considering_Date__c' AND LeadId IN (${inList}) ORDER BY CreatedDate DESC`, 5000)) || [])
          if (!hist.has(k15(h.LeadId))) hist.set(k15(h.LeadId), h.CreatedDate);
      } catch (e) { console.error("[mccall] SF の検討開始時期の項目履歴を読めませんでした（最終活動日・作成日で判定します）", e.message); }
      const lead = new Map(((await sfQueryAll(owner, `SELECT Id, LastActivityDate, CreatedDate FROM Lead WHERE Id IN (${inList})`, 5000)) || []).map((l) => [k15(l.Id), l]));
      const items = part.map((r) => {
        const h = hist.get(k15(r.sf_lead_id)), l = lead.get(k15(r.sf_lead_id)) || {};
        const [at, by] = h ? [h, "history"] : l.LastActivityDate ? [l.LastActivityDate, "activity"] : l.CreatedDate ? [l.CreatedDate, "created"] : [null, null];
        return { id: r.id, at: at && Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : null, by };
      });
      await P().query(`UPDATE mc_call_leads c SET when_src_at = x.at, when_src_by = x.by, when_chk_at = now() FROM jsonb_to_recordset($1::jsonb) AS x(id int, at timestamptz, by text) WHERE c.id = x.id`, [JSON.stringify(items)]);
      n += part.length;
    }
    if (n) console.log(`[mccall] SF の検討開始時期が書かれた日を ${n}件 調べました`);
    return n;
  })().catch((e) => { console.error("[mccall] SF の検討開始時期が書かれた日を調べられませんでした（次に「かける」を開いたときにやり直します）", e.message); return 0; })
    .finally(() => { _whenFilling = null; });
  return _whenFilling;
}
// 絞り込みの軸。値は SQL で出す（最終架電・期限・検討時期は日がたつと変わるので、保存せずにその場で数える）
//   2026-11-20 福井さん：ASUMO /teleapo の絞り込み条件にそろえた。ICP スコア・インテント・検証済み・タグ・メールのクリック・採用構成・
//   条件1〜3 は SHOBO に判定の元データが無いので、決め方を合意してから足す（第2段）
const LAST_TS = `GREATEST(c.last_at, NULLIF(c.seg->>'extLast','')::timestamptz)`;
const OUTCOME_SQL = `CASE c.last_outcome ${Object.values(REACH).flatMap((r) => Object.entries(r.outcomes)).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(" ")} ELSE c.last_outcome END`;
const sqlLit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const JST = `(now() AT TIME ZONE 'Asia/Tokyo')`;
const JST_TODAY = `(date_trunc('day', ${JST}) AT TIME ZONE 'Asia/Tokyo')`;
// マイナビの調べ（会社ごと。リードの seg.ckey で結ぶ）
const MN = `(SELECT m.data FROM mc_mynavi m WHERE m.ckey = c.seg->>'ckey')`;
// 切り口に足りない情報の Web 調べ（会社ごと。mccutweb.js）。元のデータ・架電で分からないときだけ使う（2026-11-30 福井さん）
const WB = (k) => `(SELECT NULLIF(w.data->>'${k}','') FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey')`;
// 利用ATSの推定（会社ごと。mcats.js）。SF の利用中ATS が無いときだけ使う。値は SF の選択肢（HRMOS・i-web…／無し／母集団形成の媒体で管理）
const ATSW = `(SELECT NULLIF(a.value,'') FROM mc_ats a WHERE a.ckey = c.seg->>'ckey')`;
const ATS_NO_SQL = [SF_ATS_NONE, SF_ATS_MEDIA].map((v) => `'${v.replace(/'/g, "''")}'`).join(",");
//   採用の情報は、Web で今の募集と確かめた日から STALE_DAYS 以内だけ（企業調査の RX と同じ決まり）
const WBR = (k) => `(SELECT NULLIF(w.data->>'${k}','') FROM mc_cut_web w WHERE w.ckey = c.seg->>'ckey' AND (w.data->>'recruitAt')::timestamptz > now() - interval '${STALE_DAYS} days')`;
// 全角の数字もそろえて、文の中の最初の数を取る（「6~10名」は 6＝下限で見る）
// 企業調査の採用の項目は、今の募集と確かめたもの（mcfresh.js の CHECK_V で確かめ、STALE_DAYS 以内）だけを使う（2026-11-23 福井さん）。
//   画面の showableResearch と同じ決まり。確かめる前の古い結果は、調べ直すまで「未取得」と同じに扱う
const RX = (k) => `(CASE WHEN c.research->'check'->>'v' = '${CHECK_V}' AND (c.research->'check'->>'at')::timestamptz > now() - interval '${STALE_DAYS} days' THEN c.research->>'${k}' END)`;
const firstNum = (x) => `NULLIF(substring(translate(COALESCE(${x},''), '０１２３４５６７８９', '0123456789') from '([0-9]+)'), '')::int`;
// 採用人数：架電で聞いた採用目標人数 → 企業調査の採用人数 → マイナビの採用予定人数
const HIRE_HEARD = `CASE WHEN COALESCE(c.hearing->>'target','') ~ '^[0-9]+$' THEN (c.hearing->>'target')::int END`;
//   最後に、従業員数・採用人数の調べ（mcsize.js：マイナビの募集人数・新卒採用実績・リクナビなどの採用予定人数。出どころと年度は mc_size に残す）（2026-12-08 福井さん）
export const HIRE_EST = `COALESCE(${firstNum(RX("headcount"))}, ${firstNum(`${MN}->>'plannedHires'`)}, ${firstNum(WBR("headcount"))}, (SELECT NULLIF(s.hires, 0) FROM mc_size s WHERE s.ckey = c.seg->>'ckey'))`;
const HIRE = `COALESCE(${HIRE_HEARD}, ${HIRE_EST})`;
// 年月（YYYY-MM）または月だけ（M）→ 今月から何か月先か（月だけのときは次に来るその月。過ぎたことにはしない）
const monthsAhead = (x) => `(CASE WHEN ${x} ~ '^[0-9]{4}-[0-9]{2}$' THEN (substr(${x},1,4)::int*12 + substr(${x},6,2)::int) - (EXTRACT(YEAR FROM ${JST})::int*12 + EXTRACT(MONTH FROM ${JST})::int)
  WHEN ${x} ~ '^[0-9]{1,2}$' THEN ((${x}::int - EXTRACT(MONTH FROM ${JST})::int + 12) % 12) END)`;
// 検討時期：架電で聞いた月（新しい）→ SF の検討開始時期。
//   架電で聞く月は ④選考開始時期（when）と ㉖予算検討時期（budgetWhen）の2つ。両方あれば、今から見て先に来るほうを使う
//   （2026-11-29 福井さん「予算検討時期を検討時期の軸に入れて、今月・来月・時期が過ぎたで当月アプローチできるように」）
const HM = (k) => `(CASE WHEN COALESCE(c.hearing->>'${k}','') ~ '^[0-9]{1,2}月$' THEN regexp_replace(c.hearing->>'${k}','月$','') END)`;
const HM_AHEAD = (k) => `((${HM(k)}::int - EXTRACT(MONTH FROM ${JST})::int + 12) % 12)`;
const HEARD_M = `(CASE WHEN ${HM("budgetWhen")} IS NOT NULL AND ${HM("when")} IS NOT NULL THEN (CASE WHEN ${HM_AHEAD("budgetWhen")} <= ${HM_AHEAD("when")} THEN ${HM("budgetWhen")} ELSE ${HM("when")} END)
  ELSE COALESCE(${HM("budgetWhen")}, ${HM("when")}) END)`;
const WHEN_SRC = `COALESCE(${HEARD_M}, NULLIF(c.seg->>'whenYm',''))`;
export const WHEN_M = monthsAhead(WHEN_SRC);   // 切り口（server/mccuts.js）でも同じ月の数え方を使う
// ---- 検討時期待ち（2026-11-25 福井さん「SF の検討開始時期が3月など、時期が違いすぎる会社は適切な時期以外かけない。
//   ただし情報源が1年以上前なら古い情報の可能性があるのでかけてよい」） ----
//   検討時期の WHEN_OPEN_M か月前になるまで「かける」に出さない（福井さん決定：2か月前から）。データは書き換えず毎回その場で判定する（月がたてば自然に出てくる）。
//   情報の日付：架電で聞いた検討時期は聞いた日（hearing.at。無ければ最後にかけた日）、SF などの検討開始時期は SF の項目履歴で書かれた日（when_src_at。
//   fillWhenSrc が埋める。履歴が無ければ最終活動日→作成日）。まだ調べていなければ seg の SF 最終活動日。どれも無ければ新しい情報とみなす。
//   月だけ（「3月」）は、情報の日付から見て次に来るその月と読む（2月に聞いた「3月」は、11月にはもう過ぎている）
export const WHEN_OPEN_M = 2, WHEN_STALE_DAYS = 365;
//   ref：何月から数えるか（年*12+月 の SQL）。無ければ今月。リスト分析の「時期一致」はかけた月から数える（server/mclistana.js）
function whenSql(t, ref) {
  const src = WHEN_SRC.replace(/\bc\./g, `${t}.`);
  const heard = `(COALESCE(${t}.hearing->>'when','') ~ '^[0-9]{1,2}月$' OR COALESCE(${t}.hearing->>'budgetWhen','') ~ '^[0-9]{1,2}月$')`, hAt = `${t}.hearing->>'at'`;
  const at = `(CASE WHEN ${heard} THEN COALESCE(CASE WHEN ${hAt} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' THEN (${hAt})::timestamptz END, ${t}.last_at)
    ELSE COALESCE(${t}.when_src_at, CASE WHEN COALESCE(${t}.seg->>'sfAct','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (${t}.seg->>'sfAct')::timestamptz END) END)`;
  const atJ = `(${at} AT TIME ZONE 'Asia/Tokyo')`, nowYm = ref || `(EXTRACT(YEAR FROM ${JST})::int*12 + EXTRACT(MONTH FROM ${JST})::int)`;
  const m = `(CASE WHEN ${src} ~ '^[0-9]{4}-[0-9]{2}$' THEN (substr(${src},1,4)::int*12 + substr(${src},6,2)::int) - ${nowYm}
    WHEN ${src} ~ '^[0-9]{1,2}$' AND ${at} IS NOT NULL THEN ((EXTRACT(YEAR FROM ${atJ})::int + CASE WHEN ${src}::int < EXTRACT(MONTH FROM ${atJ})::int THEN 1 ELSE 0 END)*12 + ${src}::int) - ${nowYm}
    WHEN ${src} ~ '^[0-9]{1,2}$' THEN ((${src}::int - ${ref ? `((${ref} - 1) % 12 + 1)` : `EXTRACT(MONTH FROM ${JST})::int`} + 12) % 12) END)`;
  return { at, m };
}
// 検討時期まで何か月か（聞いた日から見た月で数える。過ぎていればマイナス）。切り口（mccuts.js）の「今月・来月・時期が過ぎた」に使う
export const whenMonthsSql = (t = "c") => whenSql(t).m;
// ある時刻（ts＝timestamptz の SQL）の月から見て、検討時期まで何か月か（2026-12-14 リスト分析の時期一致率）
export const whenMonthsAtSql = (t, ts) => whenSql(t, `(EXTRACT(YEAR FROM (${ts}) AT TIME ZONE 'Asia/Tokyo')::int*12 + EXTRACT(MONTH FROM (${ts}) AT TIME ZONE 'Asia/Tokyo')::int)`).m;
// hold＝時期待ち（かけない）／stale＝時期は先だが情報が1年以上前（かける）／ok＝時期が近い・過ぎた・分からない。
//   架電で「未定」と聞けたら、SF の古い月より新しいので待たせない
export function whenStateSql(t = "c") {
  const { at, m } = whenSql(t);
  //   ㉖予算検討時期の「未定」も、聞いた月が無ければ同じ扱い（SF の古い月で待たせない）
  const undecided = `((COALESCE(${t}.hearing->>'when','') = '未定' AND COALESCE(${t}.hearing->>'budgetWhen','') !~ '^[0-9]{1,2}月$')
    OR (COALESCE(${t}.hearing->>'budgetWhen','') = '未定' AND COALESCE(${t}.hearing->>'when','') !~ '^[0-9]{1,2}月$'))`;
  return `(CASE WHEN ${undecided} OR ${m} IS NULL OR ${m} <= ${WHEN_OPEN_M} THEN 'ok'
    WHEN ${at} IS NOT NULL AND ${at} < now() - interval '${WHEN_STALE_DAYS} days' THEN 'stale' ELSE 'hold' END)`;
}
// 「かける」に出さないもの。人と約束した掛け直しの時刻は、時期待ちでも守る（本人と決めた時刻なので）
export const whenHoldSql = (t = "c") => `(${whenStateSql(t)} = 'hold' AND COALESCE(${t}.next_why,'') <> ${sqlLit(WHY_HUMAN)})`;
// 追いかけの超過（2026-11-30 福井さん「追いかけの超過は優先的に割り振るように」）：人が決めた次回の時刻（BALES の次回アクションで
//   予定日を過ぎたものも）が過ぎたのに、まだかけていないリード。割り振り・移す・手持ちの選び直しで、これを先頭にする（約束を待たせないため）。
//   90日より前に過ぎたものは「予定なし」と同じに数える（rankQueue・追いかけの一覧と同じ決まり）。並びに使うので NULL にならないよう COALESCE する
export const BALES_OVER_WHY = "BALES の次回アクション（予定日を過ぎています）";
export const fuOverSql = (t = "c") => `COALESCE(${t}.next_at <= now() AND ${t}.next_at > now() - interval '${STALE_NEXT_DAYS} days'
  AND ${t}.next_why IN (${sqlLit(WHY_HUMAN)}, ${sqlLit(BALES_OVER_WHY)}), false)`;
const RENEW_M = monthsAhead(`NULLIF(c.seg->>'renewYm','')`);
// 最後に断られた理由（SHOBO で記録したもの）
const LAST_REJECT = `(SELECT l.reason FROM mc_call_logs l WHERE l.lead_id = c.id AND l.outcome = 'reject' AND NOT l.undone ORDER BY l.created_at DESC LIMIT 1)`;
const DIGITS = `regexp_replace(translate(COALESCE(c.phone,''), '０１２３４５６７８９', '0123456789'), '[^0-9]', '', 'g')`;
// 採用区分・採用課題を読む文（企業調査・SF の課題感・架電で聞いたニーズ）
const HIRING_TXT = `concat_ws(' ', ${RX("hiring")}, ${RX("roles")}, ${RX("media")}, ${WBR("hiring")}, ${WBR("roles")})`;
const PAIN_TXT = `concat_ws(' ', ${RX("issue")}, c.seg->>'issue', c.hearing->>'need')`;
const arrOf = (cases) => `array_remove(ARRAY[${cases.map(([v, cond]) => `CASE WHEN ${cond} THEN ${sqlLit(v)} END`).join(", ")}]::text[], NULL)`;
export const PAINS = [
  ["母集団形成", "母集団|応募が(少|来)|応募者?が(少|集ま)|集まらな|人が来な|知名度|認知"],
  ["選考の歩留まり", "歩留|選考.{0,6}(離脱|落ち|来な)|面接に来な|説明会.{0,6}(来な|少な)"],
  ["内定辞退", "内定.{0,4}辞退|辞退"],
  ["工数・人手不足", "工数|手が回ら|マンパワー|人手|負担|時間が(ない|無い|足り)|兼任|ひとりで|1人で"],
  ["採用単価が高い", "単価|費用が|コストが|高い|高額"],
  ["応募者の質・ミスマッチ", "ミスマッチ|質が|定着|早期離職|すぐ辞め|合わない"],
  ["採用担当の不在・交代", "担当者?(が)?(不在|いない|居ない|交代|変わ)|採用担当.{0,4}(退職|異動)|採用担当の(不在|交代)"],
];
// ヒアリングの「採用ニーズ」の選択肢（2026-11-23 福井さん「採用ニーズを選択肢に」）。
//   困りごとは上の PAINS と同じ名前にする（選んだ値がそのまま「困りごと」の条件で絞れるように。そのため名前が自分の行の言葉に当たるようにしてある：採用担当の行に「採用担当の(不在|交代)」を足した）。
//   値は「困りごと：〜／ほしい人：〜」の文で持つ（前からの自由記入と同じ列・SF の顧客の課題感にもそのまま書けるように）
// 「その他」（2026-12-07 現場「課題にその他項目追加」）：選んだら自由記入（40字まで）を付けて「その他：〜」で記録する。SF には同じ文が「顧客の課題感」へ入る（テキスト欄なので選択リストの心配はない）
export const NEED_CHOICES = { pains: [...PAINS.map(([l]) => l), "その他", "特に困っていない"], who: ["新卒", "高卒", "中途", "パート・アルバイト"] }; // 高卒は 2026-11-25 福井さん「⑥採用対象で高卒を選べるように」（採用区分の絞り込みと同じ並び）
// multi：1社に値が複数ある軸（text[] を返す）。「どれか」が一致すれば残す。needs：その軸を選んでいるときだけ画面に出す
export const SEG_DIMS = {
  // どこから足したリードか（2026-11-19 福井さん「SF・BALES・SHOBO から」）。SHOBO＝CSV で SHOBO に直接入れたもの
  origin: { label: "取り込み元", sql: `CASE c.src WHEN 'sf' THEN 'SF' WHEN 'bales' THEN 'BALES' WHEN 'csv' THEN 'SHOBO（CSV）' WHEN 'doc' THEN 'DOC' WHEN 'cust' THEN '顧客リスト（CS）' ELSE c.src END`, order: ["SF", "BALES", "SHOBO（CSV）", "DOC", "顧客リスト（CS）"] },
  list: { label: "リスト", sql: `COALESCE((SELECT x.name FROM mc_call_lists x WHERE x.id = c.list_id), '（不明）')`, poolOnly: true },
  source: { label: "リード元", sql: `COALESCE(NULLIF(c.seg->>'source',''),'${BLANK_SOURCE_LABEL}')` },
  stage: { label: "ステージ（BALES・SF・DOC）", sql: `COALESCE(NULLIF(c.seg->>'stage',''),'なし')` },
  //   業界：元のデータの業種から当てたもの → Web 調べ（公式サイトの事業内容・gBizINFO）→ 会社名から当てたもの
  gyokai: { label: "業界（大分類）", sql: `COALESCE(CASE WHEN COALESCE(c.seg->>'gyoshu','') <> '' THEN NULLIF(c.seg->>'gyokai','') END, ${WB("gyokai")}, NULLIF(c.seg->>'gyokai',''),'不明')` },
  category: { label: "カテゴリ（マイナビの業種）", sql: `COALESCE(NULLIF(${MN}->>'industry',''), CASE WHEN ${MN}->>'status' = 'listed' THEN '業種の記載なし' ELSE 'マイナビ掲載なし・未確認' END)` },
  gyoshu: { label: "業種", sql: `COALESCE(NULLIF(c.seg->>'gyoshu',''), ${WB("gyoshu")}, '不明')` },
  roles: { label: "募集職種", multi: true, none: "（未取得）", sql: `ARRAY(SELECT DISTINCT left(btrim(x), 30) FROM unnest(regexp_split_to_array(COALESCE(${RX("roles")},''), '[、,，・/／]+')
      || ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(${MN}->'jobs') = 'array' THEN ${MN}->'jobs' ELSE '[]'::jsonb END))) AS x WHERE btrim(x) <> '')` },
  //   都道府県：元のデータの住所 → Web 調べの住所（公式サイト・gBizINFO・検索結果）→ 電話の市外局番から推定
  pref: { label: "所在地（都道府県）", sql: `COALESCE(CASE WHEN c.seg->>'prefBy' = '住所' THEN NULLIF(c.seg->>'pref','') END, ${WB("pref")}, NULLIF(c.seg->>'pref',''),'（未登録）')` },
  city: { label: "市区町村", sql: `COALESCE(NULLIF(c.seg->>'city',''), CASE WHEN COALESCE(c.seg->>'prefBy','') <> '住所' THEN ${WB("city")} END,'（未登録）')`, needs: "pref" },
  owner: { label: "自社担当", sql: `COALESCE(c.assigned_to,'（担当なし）')`, names: true },
  research: { label: "事前調査", sql: `CASE WHEN c.research_at IS NULL THEN '未調査' WHEN c.research->>'status' = 'error' THEN '調べられなかった' ELSE '調査済み' END`, order: ["調査済み", "調べられなかった", "未調査"] },
  // MQL 外の理由（2026-11-23）：「かける」に出ないリードが、なぜ出ないか。外れたリードは消さずに残すので、ここで理由ごとに見られる
  mql: { label: "MQL 外の理由（かけるに出ない理由）", multi: true, none: MQL_NONE_LABEL,
    sql: `CASE WHEN c.mql IS NULL THEN ARRAY[${sqlLit(MQL_NONE_LABEL)}]::text[] WHEN COALESCE((c.mql->>'ok')::boolean, false) OR ${untilPassed("c.mql")} THEN ARRAY[${sqlLit(MQL_OK_LABEL)}]::text[]
      ELSE ARRAY(SELECT CASE w ${Object.entries(MQL_WHY).map(([k, v]) => `WHEN ${sqlLit(k)} THEN ${sqlLit(v)}`).join(" ")} ELSE w END FROM jsonb_array_elements_text(COALESCE(c.mql->'why', '[]'::jsonb)) AS w) END`,
    order: [MQL_OK_LABEL, ...Object.values(MQL_WHY), MQL_NONE_LABEL] },
  phone: { label: "電話番号", sql: `CASE WHEN ${DIGITS} ~ '^0[0-9]{9,10}$' THEN '発信できる' WHEN ${DIGITS} = '' THEN '未登録' ELSE '番号の形が正しくない' END`, order: ["発信できる", "番号の形が正しくない", "未登録"] },
  competitor: { label: "競合バッティング", sql: `CASE WHEN COALESCE(c.seg->'lost'->>'rival','') <> '' THEN '競合に負けた（SF の失注）'
      WHEN COALESCE(c.seg->>'ats','') <> '' OR (c.last_outcome = 'reject' AND ${LAST_REJECT} = '他社を使っている') THEN '競合を利用中'
      WHEN ${ATSW} IS NOT NULL AND ${ATSW} NOT IN (${ATS_NO_SQL}, 'MOCHICA') THEN '競合 ATS を利用中（サイトで推定）'
      WHEN ${WB("atsOther")} IS NOT NULL AND COALESCE(${ATSW}, '') NOT IN (${ATS_NO_SQL}, 'MOCHICA') THEN '競合 ATS のリンクあり（Web・要確認）' ELSE '競合の印なし' END`,
    order: ["競合に負けた（SF の失注）", "競合を利用中", "競合 ATS を利用中（サイトで推定）", "競合 ATS のリンクあり（Web・要確認）", "競合の印なし"] },
  due: { label: "次アクション期限", sql: `CASE WHEN c.next_at IS NULL THEN '期限なし' WHEN c.next_at < ${JST_TODAY} THEN '期限切れ' WHEN c.next_at < ${JST_TODAY} + interval '1 day' THEN '本日' ELSE '明日以降' END`,
    order: ["期限切れ", "本日", "明日以降", "期限なし"] },
  followup: { label: "追いかけ", sql: `CASE WHEN c.next_why = ${sqlLit(WHY_HUMAN)} AND c.next_at <= now() THEN '予約の時刻が来た' WHEN c.next_why = ${sqlLit(WHY_HUMAN)} THEN '予約あり（まだ）'
      WHEN c.next_at IS NOT NULL THEN '自動の掛け直し' ELSE 'なし' END`, order: ["予約の時刻が来た", "予約あり（まだ）", "自動の掛け直し", "なし"] },
  hireSource: { label: "採用人数の確度", sql: `CASE WHEN ${HIRE_HEARD} IS NOT NULL THEN '確認済み（架電で聞いた）' WHEN ${HIRE_EST} IS NOT NULL THEN '推定（企業調査・マイナビ）' ELSE '不明' END`,
    order: ["確認済み（架電で聞いた）", "推定（企業調査・マイナビ）", "不明"] },
  lastResult: { label: "架電ステータス（前回の結果）", sql: `CASE WHEN c.last_at IS NOT NULL AND (NULLIF(c.seg->>'extLast','') IS NULL OR c.last_at >= (c.seg->>'extLast')::timestamptz) THEN ${OUTCOME_SQL}
    ELSE COALESCE(NULLIF(c.seg->>'extResult',''),'未架電') END` },
  decline: { label: "断り理由", sql: `CASE WHEN c.last_outcome = 'reject' THEN COALESCE(NULLIF(${LAST_REJECT},''),'理由なし') ELSE '断られていない' END`,
    order: [...REJECT_REASONS, "理由なし", "断られていない"] },
  last: { label: "最終架電", sql: `CASE WHEN ${LAST_TS} IS NULL THEN '未架電' WHEN ${LAST_TS} > now() - interval '7 days' THEN '7日以内'
    WHEN ${LAST_TS} > now() - interval '30 days' THEN '8〜30日前' WHEN ${LAST_TS} > now() - interval '90 days' THEN '31〜90日前' ELSE '91日以上前' END`, order: ["未架電", "91日以上前", "31〜90日前", "8〜30日前", "7日以内"] },
  hot: { label: "ホット度", sql: `CASE WHEN COALESCE(c.hot,0) >= 3 THEN 'ホット' WHEN COALESCE(c.hot,0) = 2 THEN 'ウォーム' ELSE 'コールド' END`, order: ["ホット", "ウォーム", "コールド"] },
  segments: { label: "採用区分", multi: true, none: "不明", sql: arrOf([["新卒", `(${HIRING_TXT} ~ '新卒|大卒|大学|卒業予定|[0-9]{2}卒' OR ${MN}->>'status' = 'listed' OR c.newgrad->>'st' = '有')`],
    ["高卒", `${HIRING_TXT} ~ '高卒|高校'`], ["中途", `${HIRING_TXT} ~ '中途|経験者|キャリア|転職'`], ["パート・アルバイト", `${HIRING_TXT} ~ 'パート|アルバイト'`]]), order: ["新卒", "高卒", "中途", "パート・アルバイト", "不明"] },
  pains: { label: "採用課題", multi: true, none: "分からない", sql: arrOf(PAINS.map(([v, re]) => [v, `${PAIN_TXT} ~ ${sqlLit(re)}`])), order: [...PAINS.map((x) => x[0]), "分からない"] },
  budget: { label: "検討時期", sql: `CASE WHEN ${WHEN_M} < 0 THEN '時期が過ぎた' WHEN ${WHEN_M} = 0 THEN '今月' WHEN ${WHEN_M} <= 3 THEN '3か月以内' WHEN ${WHEN_M} IS NOT NULL THEN '4か月以上先'
      WHEN c.hearing->>'when' = '未定' THEN '未定と言われた' ELSE '分からない' END`, order: ["今月", "3か月以内", "4か月以上先", "時期が過ぎた", "未定と言われた", "分からない"] },
  // 「かける」に出すかどうか（上の whenStateSql と同じ判定。どの会社が時期待ちで外れているかをリスト管理で見られるように）
  whenHold: { label: "検討時期待ち（かける時期か）", sql: `CASE ${whenStateSql("c")} WHEN 'hold' THEN '時期待ち（2か月前まで出さない）' WHEN 'stale' THEN '時期は先だが情報が1年以上前（かける）' ELSE 'かける時期' END`,
    order: ["かける時期", "時期は先だが情報が1年以上前（かける）", "時期待ち（2か月前まで出さない）"] },
  renewal: { label: "更新時期", sql: `CASE WHEN ${RENEW_M} < 0 THEN '更新月が過ぎた' WHEN ${RENEW_M} = 0 THEN '今月更新' WHEN ${RENEW_M} = 1 THEN '来月更新' WHEN ${RENEW_M} <= 3 THEN '3か月以内'
      WHEN ${RENEW_M} <= 6 THEN '6か月以内' WHEN ${RENEW_M} IS NOT NULL THEN '7か月以上先' WHEN COALESCE(c.seg->>'ats','') <> '' THEN '競合利用中で更新月が未確認' ELSE '分からない' END`,
    order: ["今月更新", "来月更新", "3か月以内", "6か月以内", "7か月以上先", "更新月が過ぎた", "競合利用中で更新月が未確認", "分からない"] },
  // 新卒媒体の掲載（2026-11-30 福井さん）。見つからないリードは「無」にしない（読める媒体に限りがあるため）ので「掲載の確認なし」と出す
  newgrad: { label: "新卒媒体の掲載", sql: `CASE WHEN c.newgrad->>'st' = '有' THEN '掲載あり' WHEN c.newgrad->>'note' LIKE '長期インターン%' THEN '長期インターンだけ掲載' WHEN c.newgrad->>'note' IS NOT NULL THEN '同名の別会社かもしれない' WHEN c.newgrad IS NULL THEN '未確認' ELSE '掲載の確認なし' END`,
    order: ["掲載あり", "同名の別会社かもしれない", "長期インターンだけ掲載", "掲載の確認なし", "未確認"] },
  newgradMedia: { label: "掲載している新卒媒体", multi: true, none: "掲載の確認なし", sql: `ARRAY(SELECT x->>'name' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.newgrad->'media') = 'array' THEN c.newgrad->'media' ELSE '[]'::jsonb END) AS x)` },
  lost: { label: "過去失注（SF の失注理由）", sql: `CASE WHEN jsonb_typeof(c.seg->'lost') = 'object' THEN COALESCE(NULLIF(c.seg->'lost'->>'reason',''),'理由なし') ELSE '失注なし' END` },
};
// ホットの条件（そろっているものだけに絞る）。SHOBO で聞いたこと（hearing）はその場で見る
export const SEG_CONDS = {
  name: { label: "採用担当者名が分かる", sql: `(c.seg->'conds' ? 'name')` },
  need: { label: "ニーズを聞けた", sql: `(c.seg->'conds' ? 'need' OR COALESCE(c.hearing->>'need','') <> '')` },
  when: { label: "検討時期を聞けた", sql: `(c.seg->'conds' ? 'when' OR COALESCE(c.hearing->>'when','') NOT IN ('','未定'))` },
};
// 並べ替え（ASUMO /teleapo の並べ替えに合わせる。ICP スコアの代わりはホット度）。default は今までどおり ホット → 最後にかけた日が古い順
export const SEG_SORTS = {
  default: { label: "既定（ホット → 最後にかけた日が古い順）" },
  hot: { label: "ホット度", sql: [`COALESCE(c.hot,0)`], dir: "desc" },
  company: { label: "会社名", sql: [`c.company`] },
  gyokai: { label: "業界 → 業種", sql: [`c.seg->>'gyokai'`, `c.seg->>'gyoshu'`] },
  gyoshu: { label: "業種", sql: [`c.seg->>'gyoshu'`] },
  owner: { label: "自社担当", sql: [`c.assigned_to`] },
  calls: { label: "架電回数", sql: [`c.attempts`] },
  updated: { label: "最終架電日時", sql: [LAST_TS], dir: "desc" },
  due: { label: "次アクション期限", sql: [`c.next_at`] },
  followup: { label: "追いかけ時刻", sql: [`CASE WHEN c.next_why = ${sqlLit(WHY_HUMAN)} THEN c.next_at END`] },
  renewal: { label: "更新時期が近い順", sql: [RENEW_M] },
  hire: { label: "採用人数", sql: [HIRE], dir: "desc" },
};
// 並び順の ORDER BY。どの並びでも、同じ値の中は ホット → 最後にかけた日が古い順
export function segOrder(filters = {}) {
  //   どの並べ替えでも、追いかけの超過を先頭にする（2026-11-30 福井さん）。件数を絞って配るときも、超過から先に配られる
  const head = `${fuOverSql("c")} DESC`;
  const tail = `COALESCE(c.hot,0) DESC, ${LAST_TS} ASC NULLS FIRST, c.id`;
  const s = filters.sort && filters.sort !== "default" ? SEG_SORTS[filters.sort] : null;
  if (!s) return `${head}, ${tail}`;
  const dir = filters.dir === "asc" || filters.dir === "desc" ? filters.dir : (s.dir || "asc");
  return `${head}, ${s.sql.map((x) => `${x} ${dir.toUpperCase()} NULLS LAST`).join(", ")}, ${tail}`;
}
const arrParam = (v) => (Array.isArray(v) ? v.map((x) => String(x).slice(0, 80)).filter(Boolean).slice(0, 200) : []);
const numOrNull = (v) => { if (v === "" || v == null) return null; const n = parseInt(v, 10); return Number.isFinite(n) && n >= 0 && n < 1e6 ? n : null; };
// filters：{ source:[…], pref:[…], …, conds:["name",…], mode:"all"|"any", q, callsMin, callsMax, hireMin, hireMax, hideDnc, hideTouched, hideSfTouched }
//   → WHERE の部分。同じ軸の中はいつも「どれか」。軸どうしは mode="all"（既定）なら「すべて」、"any" なら「どれか」。
//   キーワードと「隠す」は mode によらずいつもかける。hideDnc は呼ぶ側が withBans で _banned（禁止に当たるリードの id）を入れておく
export function segWhere(filters, p) {
  const f = filters || {}; const w = []; const dim = [];
  for (const [k, d] of Object.entries(SEG_DIMS)) {
    const v = arrParam(f[k]); if (!v.length) continue;
    p.push(v);
    dim.push(d.multi ? `(COALESCE(NULLIF(${d.sql}, '{}'), ARRAY[${sqlLit(d.none || "不明")}]) && $${p.length}::text[])` : `(${d.sql}) = ANY($${p.length}::text[])`);
  }
  for (const c of arrParam(f.conds)) if (SEG_CONDS[c]) dim.push(SEG_CONDS[c].sql);
  const range = (expr, lo, hi) => { const a = numOrNull(lo), b = numOrNull(hi); if (a == null && b == null) return;
    const o = [`${expr} IS NOT NULL`]; if (a != null) { p.push(a); o.push(`${expr} >= $${p.length}`); } if (b != null) { p.push(b); o.push(`${expr} <= $${p.length}`); } dim.push(`(${o.join(" AND ")})`); };
  range("c.attempts", f.callsMin, f.callsMax);
  range(HIRE, f.hireMin, f.hireMax);
  if (dim.length) w.push(f.mode === "any" ? `(${dim.join(" OR ")})` : dim.join(" AND "));
  // キーワード：会社名・担当者・電話・メール（直した情報）・業種・所在地・リード元・企業調査・聞いたこと・担当・元のデータ・架電メモ・断り理由
  const q = String(f.q || "").trim().slice(0, 60).replace(/[\\%_]/g, (m) => `\\${m}`);
  if (q) { p.push(`%${q}%`); const i = p.length;
    w.push(`(concat_ws(' ', c.company, c.person, c.phone, c.info::text, c.seg->>'gyoshu', c.seg->>'gyokai', c.seg->>'pref', c.seg->>'city', c.seg->>'source', c.seg->>'issue', c.seg->>'ats',
      c.research::text, c.hearing::text, c.assigned_to, c.data::text) ILIKE $${i}
      OR EXISTS (SELECT 1 FROM mc_call_logs l WHERE l.lead_id = c.id AND NOT l.undone AND concat_ws(' ', l.memo, l.reason) ILIKE $${i}))`); }
  if (f.hideDnc && Array.isArray(f._banned) && f._banned.length) { p.push(f._banned); w.push(`NOT (c.id = ANY($${p.length}::int[]))`); }
  if (f.hideTouched) w.push(`(COALESCE(c.attempts,0) = 0 AND c.last_at IS NULL AND NULLIF(c.seg->>'extLast','') IS NULL)`);
  // 直近14日に SF で活動があり、それが SHOBO でかけた日より新しい（＝SHOBO 以外のだれかが触った）
  if (f.hideSfTouched) w.push(`NOT (NULLIF(c.seg->>'sfAct','') IS NOT NULL AND (c.seg->>'sfAct')::timestamptz > now() - interval '14 days'
      AND (c.last_at IS NULL OR (c.last_at AT TIME ZONE 'Asia/Tokyo')::date < ((c.seg->>'sfAct')::timestamptz AT TIME ZONE 'Asia/Tokyo')::date))`);
  return w;
}
// アプローチ禁止（DNC）は名簿をメモリで照らすので SQL では書けない。隠すときだけ、対象のリードを読んで当たるものの id を入れる
export async function withBans(filters, listIds) {
  const f = { ...(filters || {}) }; delete f._banned;
  if (!f.hideDnc) return f;
  await loadApproachBans();
  const rows = (await P().query(`SELECT id, company, phone, info, sf_lead_id FROM mc_call_leads WHERE list_id = ANY($1::int[]) AND NOT done`, [listIds])).rows;
  f._banned = rows.filter((r) => approachBanHitLeadSync(r)).map((r) => r.id);
  return f;
}

let _whenBg = null, _whenBgAt = 0;
// 「かける」の受け口の関所（2026-12-15）。かけてはいけないリードの id の Set を返す。
//   BALES から入ったリードは src_key の行を mcGateRows で見る（リスト管理・今日の分・担当を渡すときと同じ判定）。
//   リスト管理の行につながらないリード（SF・CSV のリスト・古い鍵）は判定できないので出さない（nolink）。
//   出すもの（keep）：顧客リスト（CS）・人が約束した掛け直し・ナーチャリング（コネクト情報・ジャッジ・営業フォロー・資料送付）。
//   読めなかったときは全部止める（確かめられない会社にはかけない側。アプローチ禁止の名簿と同じ）
export async function queueGate(rows, u, { note = true } = {}) {
  const bad = new Set(); if (mcGateOff() || !rows.length) return bad;
  const keepOn = process.env.MC_GATE_KEEP_OFF !== "1";
  const tgt = rows.filter((r) => r.src !== "cust"), pk = new Map();
  for (const r of tgt) { const sk = String(r.src_key || ""), i = sk.indexOf("|"); if (r.src === "bales" && i > 0) pk.set(r.id, { l: sk.slice(0, i), k: sk.slice(i + 1) }); }
  const g = pk.size ? await mcGateRows([...pk.values()], { stage: "queue", member: u, log: false }) : { ok: [], ng: [] };
  const okSet = new Set(g.ok.map((x) => `${x.l}	${x.k}`)), ngBy = new Map(g.ng.map((x) => [`${x.l}	${x.k}`, x]));
  //   ナーチャリングの行（出す例外）を、弾いた行の中から探す
  const ngp = g.ng.filter((x) => x.why !== "none");
  const nur = keepOn && ngp.length ? new Set((await P().query(`SELECT r.list_key, r.row_key FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
      JOIN unnest($1::text[], $2::text[]) AS x(lk, rk) ON r.list_key = x.lk AND r.row_key = x.rk WHERE ${mcNurtureSql("r.")}`, [ngp.map((x) => x.l), ngp.map((x) => x.k)])
    .catch((e) => { console.warn("[mccall] 関所：ナーチャリングの行を読めませんでした（例外にせず止めます）", e.message); return { rows: [] }; })).rows.map((x) => `${x.list_key}	${x.row_key}`)) : new Set();
  const ng = [], keep = [];
  for (const r of tgt) {
    const p = pk.get(r.id), id = p ? `${p.l}	${p.k}` : "";
    if (p && okSet.has(id)) continue;
    const x = p ? ngBy.get(id) || { l: p.l, k: p.k, why: "none" } : { l: "", k: String(r.id), why: "nolink" };
    const one = { l: x.l, k: x.k, co: r.company || "", why: x.why, drop: x.drop || "" };
    if (keepOn && (r.next_why === WHY_HUMAN || (p && nur.has(id)))) { keep.push({ ...one, why: `keep:${x.why}` }); continue; }
    bad.add(r.id); ng.push(one);
  }
  if (note) mcGateNote([...ng, ...keep], { stage: "queue", member: u, rows: false }).catch(() => {});
  bad.ng = ng; bad.keep = keep;   // 数えるだけの呼び出し（alloc_check）が理由ごとに数えられるように
  return bad;
}

// 「かける」の候補を、足りるまで読み足す（2026-12-16 福井さん「かけるが止まって架電が詰まるなら、止まらず次の1件へ」）。
//   候補は並びの上から page 件ずつ読む。並びの上には時刻の来た掛け直しが来るが、古い取り込みの鍵のリード（関所の none）などは
//   関所で全部弾かれる。前は最初の300件だけを読んでいたので、弾かれる会社で300件が埋まると、かけてよい会社が枠の外に落ちて
//   「かける」が空（または数件）になった。ここでは弾いたあとに want 件に満たなければ、次の page 件を読んで足す（最大 max 回。重くしないため）。
//   first＝最初に読んだ行、more(seenIds)＝次の行を読む、filt(rows)＝出してよい行だけ返す。DB を持たないので試験で確かめられる
export async function queueFill(first, more, filt, { want = 60, max = 5, page = 300 } = {}) {
  const seen = first.map((r) => r.id), cand = await filt(first);
  let full = first.length >= page, pages = 1;
  while (full && cand.length < want && pages < max) {
    const nx = await more(seen); pages++;
    full = nx.length >= page; for (const r of nx) seen.push(r.id);
    if (!nx.length) break;
    cand.push(...(await filt(nx)));
  }
  return { cand, pages, read: seen.length };
}

export function registerMcCall(app, deps) {
  const { isAdmin, sfActor, mochicaSet } = deps;
  startPlayPumps();
  _balesRates = () => ratesNow();   // BALES の不在の掛け直しも、MOCHICA の時間帯ごとのつながりやすさで選ぶ
  startZoomSync();   // Zoom Phone の通話を DB に写して、番号で過去の通話を引けるようにする
  // MQL の印を付ける・夜に SF の項目を読み直す（2026-11-23）。SF は運用者のアカウントで読む
  const sfOwner = async () => (deps.sfOperator ? await deps.sfOperator().catch(() => "") : "");
  startMql({ getOwner: sfOwner, refreshSeg, ensure,
    listIds: async () => (await P().query(`SELECT id FROM mc_call_lists WHERE biz=$1 AND NOT closed`, [BIZ])).rows.map((r) => r.id) });
  const isMcIntern = deps.isMcIntern || (async () => false);
  _ccIsIntern = isMcIntern;   // インターン生のメールに福井さんを CC で入れる判定（上の withInternCc）
  const me = (req) => String(req.user || "").toLowerCase();
  const guard = (fn) => async (req, res) => {
    try { if (!req.user) return res.status(401).json({ error: "ログインしてください" }); await ensure(); await fn(req, res); }
    catch (e) { console.error("[mccall]", req.path, e.message); res.status(500).json({ error: `うまくいきませんでした：${e.message}` }); }
  };
  // SF の活動（Task）をタイムラインの形で返す。読めなくても空で返す（架電の邪魔をしない）
  // 1件の記録を SF の活動（Task）に書く。結果は mc_call_logs の sf_task_id / sf_err に残す。
  //   SF のリードと結びついていない会社は書けないので「nolead」と残す（黙って書かないままにしない＝ルール5）。
  //   書き直し（/api/mccall/sf-retry）でも同じものを使う
  // リードに活動（Task）を書く。コンバート済みのリードには SF が活動を付けさせない（CANNOT_UPDATE_CONVERTED_LEAD）。
  //   断られたときだけコンバート先（取引先責任者＋商談か取引先）に付け替えて書き直す。
  //   毎回先に調べると SF の呼び出しが増えるので、断られたときだけ調べる（2026-11-20）
  //   2026-12-21 福井さん（生活協同組合くまもと：5月に失注で終わった商談に 12月の架電が付いていた）：
  //   コンバート先の商談が終わっている（受注・失注）か商談が無いときは、商談・取引先には付けず、同じ会社のコンバートしていない
  //   Mochica のリードへ MOCHICALL のリードを付け替えて、そこへ書く（無ければ作る。server/mcsfconv.js）。
  //   商談が進んでいるとき（アポ直後の日程調整メールなど）だけ、今までどおりコンバート先の商談に付ける。
  //   返す活動には whoId（実際に書いた SF のリード）を足す。呼ぶ側はそれでリードの項目を書く
  async function leadTask(owner, data, by = "") {
    try { return await createTask(owner, data); }
    catch (e) {
      if (!/CANNOT_UPDATE_CONVERTED_LEAD/.test(String(e.message)) || !/^00Q/.test(String(data.WhoId || ""))) throw e;
      const sw = await swapConverted(owner, data.WhoId, { by });
      if (sw.how !== "open" && sw.how !== "same") {
        const t = await createTask(owner, { ...data, WhoId: sw.id });
        return t && { ...t, whoId: sw.id, swapped: sw.how };
      }
      return await taskToConverted(owner, data, createTask);
    }
  }
  // SF の活動の件名と本文。記録したとき（sfWrite）と、記録を後から直したとき（server/mcedit.js）で同じ形にする（2026-12-01 第4段）
  function taskFields(g, names, extra = "") {
    const gt = g.gate || {}; const who = String(g.caller || "").toLowerCase();
    return { Subject: `[MOCHICA 架電] ${outcomeLabel(g.outcome)}`,
      Description: [`記録した人：${names.get(who) || who}（SHOBO）`, `到達：${(REACH[g.reach] || {}).label || g.reach}`, `結果：${outcomeLabel(g.outcome)}${g.reason ? `（${g.reason}）` : ""}`,
        gt.name || gt.hours || gt.direct ? `受付で聞けたこと：${[gt.name && `担当 ${gt.name}`, gt.hours && `在席 ${gt.hours}`, gt.direct && `直通 ${gt.direct}`].filter(Boolean).join("・")}` : "",
        ...hearingLines(g.hearing),
        g.apo_at ? `アポ：${jstText(g.apo_at)}${g.apo_flow ? `（担当 FS：${g.apo_who || "未定"}）` : g.apo_who ? `（その時間に空いていたクローザー：${g.apo_who}）` : ""}` : "", g.next_at ? `次回：${jstText(g.next_at)}` : "", g.memo ? `メモ：${g.memo}` : "",
        g.apo_at && recLink(g.id) ? `通話の録音：${recLink(g.id)}` : "",
        g.cross_from ? `部署をまたいだ架電（${g.cross_from} のリード）` : "", extra].filter(Boolean).join("\n") };
  }
  async function sfWrite(req, logId) {
    const g = (await P().query(`SELECT g.*, c.sf_lead_id, c.src AS lead_src, c.sf_acct_id FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [logId])).rows[0];
    if (!g || g.undone || (g.sf_task_id && g.sf_fill_done)) return;
    // 顧客リスト（CS）の会社は SF のリードを作らない・書かない。活動だけ取引先に残す（2026-12-01 福井さん「SF のリードは作らない」）
    if (g.lead_src === "cust") {
      if (g.sf_task_id) return;
      if (!/^001[0-9A-Za-z]{12,15}$/.test(String(g.sf_acct_id || ""))) { await P().query(`UPDATE mc_call_logs SET sf_err='nolead' WHERE id=$1`, [logId]); return; }
      try {
        const owner = await sfActor(req);
        const d = new Date(new Date(g.created_at).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
        const t = await createTask(owner, { WhatId: g.sf_acct_id, Type: "Call", Status: "完了", ActivityDate: d, ...taskFields(g, await nameMap(), "顧客リスト（CS）からの架電") });
        if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
        await P().query(`UPDATE mc_call_logs SET sf_task_id=$2, sf_err=NULL, sf_fill_done=true WHERE id=$1`, [logId, t.id]);
      } catch (e) {
        console.error("[mccall] 顧客リストの活動を SF の取引先に書けませんでした", logId, e.message);
        await P().query(`UPDATE mc_call_logs SET sf_err=$2 WHERE id=$1`, [logId, String(e.message).slice(0, 300)]).catch(() => {});
      }
      return;
    }
    if (!g.sf_lead_id || !/^00Q[0-9A-Za-z]{12,15}$/.test(g.sf_lead_id)) {
      await P().query(`UPDATE mc_call_logs SET sf_err='nolead' WHERE id=$1`, [logId]); return;
    }
    let owner;
    try { owner = await sfActor(req); }
    catch (e) { await P().query(`UPDATE mc_call_logs SET ${g.sf_task_id ? "sf_lead_err" : "sf_err"}=$2 WHERE id=$1`, [logId, String(e.message).slice(0, 300)]).catch(() => {}); return; }
    const d = new Date(new Date(g.created_at).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
    // 活動（Task）を先に書く。書き終えていれば（リードの項目だけ書き直すとき）飛ばす
    if (!g.sf_task_id) try {
      const t = await leadTask(owner, { WhoId: g.sf_lead_id, Type: "Call", Status: "完了", ActivityDate: d, ...taskFields(g, await nameMap()) }, String(g.caller || "").toLowerCase());
      if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
      await P().query(`UPDATE mc_call_logs SET sf_task_id=$2, sf_err=NULL WHERE id=$1`, [logId, t.id]);
      //   コンバート済みのリードから付け替えたときは、聞いたことの項目も付け替え先のリードへ書く
      if (t.whoId) g.sf_lead_id = t.whoId;
    } catch (e) {
      console.error("[mccall] SF の活動を書けませんでした", logId, e.message);
      await P().query(`UPDATE mc_call_logs SET sf_err=$2 WHERE id=$1`, [logId, String(e.message).slice(0, 300)]).catch(() => {});
      return;
    }
    await sfLeadFill(owner, g, d);
  }
  // SF のリードの今の値（埋める項目だけ）。下書きを出すたびに読むと SF の呼び出しが増えるので2分だけ覚える。書いたら忘れる
  const _sfCur = new Map();
  async function sfCurrent(owner, leadId, fresh = false) {
    const c = _sfCur.get(leadId); if (!fresh && c && Date.now() - c.at < 120e3) return c.cur;
    // Status（リードの状況）も一緒に読む。架電中にリードの状況を変える欄で、今の値を出すため
    const cur = ((await sfQuery(owner, `SELECT ${[...new Set([...FILL_SOQL_FIELDS, "Status"])].join(", ")} FROM Lead WHERE Id='${leadId}'`)).records || [])[0];
    if (!cur) throw new Error("SF にこのリードが見つかりません（消されたか、統合された可能性があります）");
    _sfCur.set(leadId, { at: Date.now(), cur }); if (_sfCur.size > 500) _sfCur.delete(_sfCur.keys().next().value);
    return cur;
  }
  // SF のリードの今の Email（2026-11-24 浦田空調工業：SF にメールがあるのに画面に出なかった）。
  //   sfCurrent は2分覚えるので、開いたあとに読む「リードの状況」の欄と合わせても SF を読むのは1回。
  //   読めなかったときは理由を返して画面に出す（空のまま黙らない＝ルール5）
  async function sfMailOf(req, lead, sf) {
    const sfId = sfLeadIdOf(lead, sf); if (!sfId) return { email: "", err: "" };
    try {
      const cur = await Promise.race([sfCurrent(await sfActor(req), sfId), new Promise((_, ng) => setTimeout(() => ng(new Error("SF の返事が遅い")), 5000))]);
      // 担当者名も一緒に返す（2026-11-30 福井さん「担当者とメールアドレスが SF と違う場合がある」：ヒアリング欄で SF と違うと分かるように）
      const person = [cur.LastName, cur.FirstName].map((x) => String(x || "").trim()).filter(Boolean).join(" ");
      return { email: String(cur.Email || "").trim(), person: isPlaceholderName(cur.LastName, cur.Company) ? "" : person, err: "" };
    } catch (e) { return { email: "", person: "", err: `SF のリードのメールを読めませんでした（${String(e.message).slice(0, 60)}）` }; }
  }
  // 過去失注の会社の「当時の担当者」（2026-12-08 困ったボタン「失注リストをかける際に、その当時の担当者が分かるように」）。
  //   BALES 以外（SF から足したリード・過去失注の保管リスト）には、左の「過去の商談」に出す元の情報が無く、当時の担当が見えなかった。
  //   そこで SF のリードがもつ失注商談（LostOppID__c）かコンバート先の取引先から、商談を新しい順に5件まで読み、BALES と同じ形で返す。
  //   画面を開くたびに SF を読まないよう10分覚える。読めない・遅いときは null を返すだけで、画面は今までどおり開く
  const _pastOpps = new Map();
  // 失注理由の詳しい中身（2026-12-15 福井さん「全文読めるように・改行が無くて読みにくい」）。
  //   前は改行を空白につぶして 200 字で切っていた。改行は残し（読みやすく並べ直すのは画面の側）、長さは 2000 字までにする
  const lostDetail = (v) => { const s = String(v || "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(); return s.length > 2000 ? s.slice(0, 2000) + "…（以下略）" : s; };
  const looksSfId = (v) => /^[0-9a-zA-Z]{15}([0-9a-zA-Z]{3})?$/.test(String(v || "").trim()) && /\d/.test(v) && /[a-zA-Z]/.test(v);
  async function sfPastOppsOf(req, lead) {
    const sfId = sfLeadIdOf(lead, null); if (!sfId) return null;
    const c = _pastOpps.get(sfId); if (c && Date.now() - c.at < 600e3) return c.v;
    try {
      const run = async () => {
        const owner = await sfActor(req);
        const L = ((await sfQuery(owner, `SELECT Owner.Name, LostOppID__c, ConvertedAccountId FROM Lead WHERE Id='${sfId}'`)).records || [])[0];
        if (!L) return null;
        const lostId = /^006[0-9A-Za-z]{12,15}$/.test(String(L.LostOppID__c || "")) ? String(L.LostOppID__c) : "";
        let aid = /^001[0-9A-Za-z]{12,15}$/.test(String(L.ConvertedAccountId || "")) ? String(L.ConvertedAccountId) : "";
        if (!aid && lostId) aid = String((((await sfQuery(owner, `SELECT AccountId FROM Opportunity WHERE Id='${lostId}'`)).records || [])[0] || {}).AccountId || "");
        if (!/^001[0-9A-Za-z]{12,15}$/.test(aid) && !lostId) return { leadOwner: (L.Owner && L.Owner.Name) || "", opps: [] };
        const cols = "Id, Name, StageName, CreatedDate, CloseDate, appointment__c, order_date__c, owner_text__c, Owner.Name, Loss_Reason__c, Loss_Reason1__c, order_reason_detail__c";
        const recs = ((await sfQuery(owner, `SELECT ${cols} FROM Opportunity WHERE ${/^001/.test(aid) ? `AccountId='${aid}'` : `Id='${lostId}'`} ORDER BY CreatedDate DESC LIMIT 5`)).records || []);
        const d10 = (v) => (v ? String(v).slice(0, 10) : "");
        const biz = await bizByWho().catch(() => () => "");
        const opps = recs.map((o) => {
          // 所有者は、商談に書かれた名前（owner_text__c）が人の名前ならそれ、SF の ID のようなら SF の所有者の名前にする（ID は人が読めない）
          const who = !looksSfId(o.owner_text__c) && o.owner_text__c ? String(o.owner_text__c) : (o.Owner && o.Owner.Name) || "";
          return { id: o.Id || "", name: o.Name || "", stage: o.StageName || "", date: d10(o.appointment__c || o.CreatedDate), close: d10(o.order_date__c || o.CloseDate),
            lost: [o.Loss_Reason__c, o.Loss_Reason1__c].filter(Boolean).join("／"), detail: lostDetail(o.order_reason_detail__c), owner: who, biz: biz(who) };
        });
        return { leadOwner: (L.Owner && L.Owner.Name) || "", opps };
      };
      const v = await Promise.race([run(), new Promise((_, ng) => setTimeout(() => ng(new Error("SF の返事が遅い")), 6000))]);
      _pastOpps.set(sfId, { at: Date.now(), v }); if (_pastOpps.size > 500) _pastOpps.delete(_pastOpps.keys().next().value);
      return v;
    } catch (e) { console.error("[mccall] 過去の商談（当時の担当）を読めませんでした", e.message); return null; }
  }
  // 過去の商談で「そのとき打ち合わせした先方（企業側）の担当者」（2026-12-09 福井さん「過去失注の時の、その時打ち合わせした企業の担当者名を表示」）。
  //   「当時の担当」は当社側の所有者なので別もの。先方は SF の商談の「取引先責任者の役割」に入っている人で、主の担当者を先に並べる。
  //   BALES 経由（保存済みの商談）にも SF 経由にも同じように付けたいので、商談の ID だけ受け取って1回の問い合わせで読む。
  //   10分覚える（空だった商談も覚えて、開くたびに読み直さない）。読めない・遅いときは何も付けず、画面は今までどおり開く
  const _oppContacts = new Map();
  async function sfOppContacts(req, oppIds) {
    const ids = [...new Set((oppIds || []).map((x) => String(x || "").trim()).filter((x) => /^006[0-9A-Za-z]{12,15}$/.test(x)))].slice(0, 10);
    const out = {}; const need = [];
    for (const id of ids) { const c = _oppContacts.get(id); if (c && Date.now() - c.at < 600e3) out[id] = c.v; else need.push(id); }
    if (!need.length) return out;
    try {
      const owner = await sfActor(req);
      const q = sfQuery(owner, `SELECT OpportunityId, Contact.Name, Contact.Title, IsPrimary FROM OpportunityContactRole WHERE OpportunityId IN (${need.map((x) => `'${x}'`).join(",")}) ORDER BY IsPrimary DESC, CreatedDate ASC`);
      const recs = (await Promise.race([q, new Promise((_, ng) => setTimeout(() => ng(new Error("SF の返事が遅い")), 4000))])).records || [];
      const by = {};
      for (const r of recs) {
        const nm = String((r.Contact && r.Contact.Name) || "").replace(/\s+/g, " ").trim(); if (!nm) continue;
        const a = by[r.OpportunityId] || (by[r.OpportunityId] = []);
        if (a.length < 3 && !a.some((p) => p.name === nm)) a.push({ name: nm, title: String((r.Contact && r.Contact.Title) || "").trim() });
      }
      // SF が返す ID は15桁か18桁のどちらかなので、15桁で突き合わせる
      for (const id of need) { const v = by[id] || by[Object.keys(by).find((k) => k.slice(0, 15) === id.slice(0, 15))] || []; out[id] = v; _oppContacts.set(id, { at: Date.now(), v }); }
      if (_oppContacts.size > 1000) _oppContacts.delete(_oppContacts.keys().next().value);
    } catch (e) { console.error("[mccall] 過去の商談の先方の担当者を読めませんでした", e.message); }
    return out;
  }
  // 架電の内容（ヒアリング・受付で聞けたこと・断り理由・メモ）から埋める項目の候補。下書き（preview）と記録の両方で同じものを使う
  const fillCands = ({ hearing, gate, reason, outcome, memo }) => [...readInputs({ hearing, gate, reason, outcome }), ...readMemo(memo, { outcome })];
  // 架電の内容を SF のリードの項目に入れる（正本は SF。ルール3）。埋めた項目は1つずつ mc_sf_fills に残し、評価（レポート）に使う。
  //   書く値は記録のときに SF の今の値と比べ直して決める（下書きを出してから記録するまでに、ほかの人が直していることがあるため）。
  //   まとめて書けなければ1項目ずつ書き直し、書けなかった項目だけ sf_lead_err に残して画面に出す（黙って失敗しない＝ルール5）
  // SF の断りの文を、人が読める短い文にする（2026-11-30 茂永さんの困ったボタン：「書けていません」だけで理由が見えず、だれも直せなかった）。
  //   SF は「SF update 400: [{"message":"…","errorCode":"…","fields":[…]}]」の形で返す。前は頭の削り方を間違えていて（d+）、
  //   JSON のかっこから80文字で切れていたため、肝心の message まで届かなかった
  function sfErrText(e) {
    const raw = String((e && e.message) || e || "").replace(/^SF update \d+: /, "");
    try {
      const j = JSON.parse(raw);
      const msg = (Array.isArray(j) ? j : [j]).map((x) => [x.message, x.fields && x.fields.length ? `項目：${x.fields.join("・")}` : "", x.errorCode].filter(Boolean).join(" ")).filter(Boolean).join(" / ");
      if (msg) return msg.slice(0, 160);
    } catch { /* JSON でなければそのまま */ }
    return raw.slice(0, 160);
  }
  async function sfLeadFill(owner, g, day) {
    if (g.sf_fill_done) return;
    const done = (err) => P().query(`UPDATE mc_call_logs SET sf_fill_done=$2, sf_lead_err=$3 WHERE id=$1`, [g.id, !err, err ? String(err).slice(0, 300) : null]).catch(() => {});
    try {
      const cur = await sfCurrent(owner, g.sf_lead_id, true);
      if (cur.IsConverted) return done(null);   // コンバート済みのリードは SF が書き換えを断る。活動だけ残す
      await stageAfterCall(owner, g, cur);
      const plan = planFills(fillCands({ hearing: g.hearing, gate: g.gate, reason: g.reason, outcome: g.outcome, memo: g.memo }), cur, { day });
      const { fields, used } = pickedFields(plan, g.sf_pick || {});
      if (!used.length) return done(null);
      let ok = used, bad = [];
      try { await sfUpdateRecord(owner, "Lead", g.sf_lead_id, fields); }
      catch (e) {
        ok = []; for (const u of used) {
          try { await sfUpdateRecord(owner, "Lead", g.sf_lead_id, { [u.api]: u.send }); ok.push(u); }
          catch (e2) { bad.push(`${u.label}（${sfErrText(e2)}）`); }
        }
      }
      _sfCur.delete(g.sf_lead_id);
      for (const u of ok) await P().query(`INSERT INTO mc_sf_fills (log_id, lead_id, sf_lead_id, caller, field, label, kind, src, old_val, new_val) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [g.id, g.lead_id, g.sf_lead_id, g.caller, u.api, u.label, u.kind, u.src, cur[u.api] == null ? null : String(cur[u.api]), String(u.send)]);
      return done(bad.length ? `SF のリードの項目を書けませんでした：${bad.join("、")}` : null);
    } catch (e) {
      console.error("[mccall] SF のリードの項目を書けませんでした", g.id, e.message);
      return done(sfErrText(e));
    }
  }
  // リードの状況を SF に書く。SF の入力規則で断られたら、空の項目を埋めて書き直す（2026-12-01 福井さん「SF の仕様でステージ移動できないときに自動で埋めて移動」）。
  //   埋める値は、このリードの新しい架電の記録（ヒアリング・断り理由・メモ）と会社の情報。日付の項目は今日。中身は mcstagefill.js。
  //   項目の定義と入力規則は SF を何度も読まないよう控える（入力規則は1件ずつしか式を読めないので6時間、項目の定義は30分）。
  //   どちらも断られたときに初めて読むので、ふつうに通るときの SF の呼び出しは今までと同じ1回
  let _leadDesc = null, _leadRules = null;
  async function leadDesc(owner) {
    if (_leadDesc && Date.now() - _leadDesc.at < 30 * 60e3) return _leadDesc.v;
    const v = await describeObject(owner, "Lead"); _leadDesc = { at: Date.now(), v }; return v;
  }
  function leadRules(owner) {
    if (_leadRules && Date.now() - _leadRules.at < 6 * 3600e3) return _leadRules.p;
    const p = sfValidationRules(owner, "Lead").catch((e) => { _leadRules = null; throw e; });
    _leadRules = { at: Date.now(), p }; return p;
  }
  // 埋める値の候補。同じ項目は新しい架電の記録を使い、記録に無いものは会社の情報（担当者・電話・メール・Web など）から
  async function stageKnown(leadId) {
    const known = {};
    const logs = (await P().query(`SELECT hearing, gate, reason, outcome, memo, created_at FROM mc_call_logs WHERE lead_id=$1 AND NOT undone ORDER BY id DESC LIMIT 5`, [leadId])).rows;
    for (const g of logs) {
      const day = new Date(new Date(g.created_at).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
      for (const p of planFills(fillCands(g), {}, { day })) if (p.send != null && p.send !== "" && !known[p.api]) known[p.api] = { value: p.send, src: `${day.slice(5).replace("-", "/")} の架電の記録` };
    }
    const L = (await P().query(`SELECT company, person, phone, info FROM mc_call_leads WHERE id=$1`, [leadId])).rows[0];
    if (L) {
      const I = L.info || {};
      const b = leadFields({ company: L.company, person: L.person, phone: L.phone, email: I.email, web: I.web, title: I.title, industry: I.industry, address: I.address, pref: I.pref }, "");
      delete b.RecordTypeId; if (!String(L.person || "").trim()) delete b.LastName;   // 担当者が分からないときに「ご担当者」を入れない
      for (const [k, v] of Object.entries(b)) if (v && !known[k]) known[k] = { value: v, src: "会社の情報" };
    }
    return known;
  }
  async function writeLeadStatus(owner, leadId, sfId, status, { fills = {}, ask = true } = {}) {
    const today = jstDay();
    return writeStatusWithFill(status, {
      update: (f) => sfUpdateRecord(owner, "Lead", sfId, f),
      describe: () => leadDesc(owner),
      rules: () => leadRules(owner),
      // 項目名は SF の項目の定義にあるものだけが来る（mcstagefill.js で絞っている）
      readLead: async (apis) => ((await sfQuery(owner, `SELECT ${apis.join(", ")} FROM Lead WHERE Id='${sfId}'`)).records || [])[0] || {},
    }, { known: () => stageKnown(leadId), fills, ask, today });
  }
  // 架電の結果からリードの状況を自動で進める（2026-11-24 福井さん「架電後に自動でセールスステージも変更」）。
  //   どこまで進めるかは mcstage.js の autoStage（進めるだけで戻さない・99 は触らない）。
  //   コンバートでしか付けられない値（SF の LeadStatus で IsConverted）は書かない。失敗しても架電の記録と項目の書き込みは続ける
  async function stageAfterCall(owner, g, cur) {
    if (g.sf_stage) return;
    const to = autoStage({ reach: g.reach, outcome: g.outcome }, cur.Status);
    if (!to) return;
    try {
      const sv = await stageValues(owner); const val = sv.byCode.get(to);
      if (!val || sv.conv.has(val)) return;
      // SF の入力規則で断られたら、架電の記録・会社の情報で埋めて書き直す。埋められない項目があれば入力欄は出さずに理由を残す
      const w = await writeLeadStatus(owner, g.lead_id, g.sf_lead_id, val, { ask: false });
      const filled = (w.filled || []).map((x) => x.label);
      await P().query(`UPDATE mc_call_logs SET sf_stage=$2 WHERE id=$1`, [g.id, { old: cur.Status || "", new: val, ...(filled.length ? { filled } : {}) }]);
      console.log(`[mccall] 架電のあとリードの状況を進めた log=${g.id} ${cur.Status || "（空）"}→${val}${filled.length ? `（SF の決まりで要る項目を埋めた：${filled.join("・")}）` : ""}`);
      cur.Status = val; _sfCur.delete(g.sf_lead_id);
    } catch (e) {
      console.error("[mccall] リードの状況を進められませんでした", g.id, e.message);
      await P().query(`UPDATE mc_call_logs SET sf_stage=$2 WHERE id=$1`, [g.id, { err: String(e.message).slice(0, 200), want: to }]).catch(() => {});
    }
  }
  // 7つの番号 → SF に書く値。あわせて、コンバートでしか付けられない値（直接は書けない）を覚える。30分だけ覚える
  let _stVals = null;
  async function stageValues(owner) {
    if (_stVals && Date.now() - _stVals.at < 30 * 60e3) return _stVals.v;
    const opts = await statusPicklist(owner);
    const byCode = new Map(); for (const o of opts) { const c = stageCode(o.value) || stageCode(o.label); if (c && !byCode.has(c)) byCode.set(c, o.value); }
    const conv = new Set();
    try { for (const r of (await sfQuery(owner, `SELECT ApiName, MasterLabel FROM LeadStatus WHERE IsConverted = true`)).records || []) { if (r.ApiName) conv.add(r.ApiName); if (r.MasterLabel) conv.add(r.MasterLabel); } }
    catch (e) { throw new Error(`コンバート用のリードの状況を SF から読めませんでした（${String(e.message).slice(0, 80)}）`); }   // 読めないまま書くと、コンバートでしか付けられない値を書きに行くので止める（覚えもしない）
    _stVals = { at: Date.now(), v: { byCode, conv } }; return _stVals.v;
  }
  // SF に書けていない記録（書いている途中で止まった＝2分たっても結果が無いものも含む）。nolead は別に数える
  const SF_FAIL = `NOT g.undone AND g.sf_task_id IS NULL AND COALESCE(g.sf_err,'') <> 'nolead' AND (g.sf_err IS NOT NULL OR g.created_at < now() - interval '2 minutes')`;

  const adminOnly = (fn) => guard(async (req, res) => { if (!isAdmin(req)) return res.status(403).json({ error: "リストの管理は管理者だけができます" }); await fn(req, res); });
  // MQL の状態・今すぐ読み直す・SF 立ち上げの試し（と承認後の実行）（2026-11-23）
  registerMcMql(app, { adminOnly, sfActor, getOwner: sfOwner, me });
  // 夜の窓（重い裏の処理は 21:00〜翌7:00 だけ）のいまの様子：止まっているか・動いているか・次に動く時刻・処理ごとの様子（管理者だけ。画面は増やさない）
  app.get("/api/mccall/night", adminOnly(async (req, res) => { res.json({ ok: true, ...nightState() }); }));
  regNightJob("mynavi", "マイナビの調べ（取り込み・先回りでまとめて頼まれた分）", () => { const q = mynaviQueueState(); return { running: q.running > 0 && inNight() && q.hot === 0, note: `夜を待っている ${q.held}社・いま ${q.running}社。架電者が開いた会社はいつでもすぐ調べます` }; });
  onNightTick(() => mynaviPump());   // 夜まで持っておいた分を、窓が開いたら流し始める（DB は読まない）
  // SF の紐づけの修復（2026-12-01 福井さん・第3段）：切れている・ずれている・重複している結びつきを見つけて直す。中身は server/mclinkfix.js
  registerMcLinkFix(app, { adminOnly, sfActor, me });
  // SF のレポートからリストを作る（2026-12-01 第3段 Item 21）。重複は今の鍵（addLeadUnique）で防ぐ。中身は server/mcsfreport.js
  registerMcSfReport(app, { P, adminOnly, sfActor, me, addLeadUnique,
    dupHit: async (cols, data) => { const keys = await dropIgnored(P(), leadKeys({ company: cols.company, phone: cols.phone, data })); return keyHit(P(), keys); } });
  // リスト管理からリードを1社ずつ作り、選んだ人のかけるリストに入れる（2026-12-08 福井さん。MOCHICALL だけ・SF には作らない）。中身は server/mcleadnew.js
  //   toCall：作った行を、その場で MOCHICALL のリード（かけるリスト）にする（2026-12-15 福井さん「架電画面の検索画面で出てこない」）。
  //     前は担当の人が「かける」を開いて今日の分が移るまでリードが無く、探してかける・リスト管理の検索に出なかった。
  //     入れ方は syncToday と同じ（同じ src_key なので、あとで開いたときはこのリードをそのまま使う）
  const handToCall = async ({ listKey, rowKey, email = "" }) => {
    const tid = await todayList().catch(() => null); if (!tid) return null;
    const sk = `${listKey}|${rowKey}`;
    const ex = (await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE src='bales' AND src_key=$1 ORDER BY (dup_of IS NULL) DESC, id LIMIT 1`, [sk])).rows[0];
    if (ex) return ex.id;
    const r = (await P().query(`SELECT r.data, r.hot, r.sf->'lead'->>'id' AS lid FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at
      WHERE r.list_key=$1 AND r.row_key=$2`, [listKey, rowKey])).rows[0];
    if (!r) return null;
    const f = fromBales(r.data || {});
    const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: f.company, phone: f.phone, person: f.person, srcKey: sk, lid: r.lid,
      extra: { hot: r.hot, assigned_to: String(email || "").toLowerCase() || null }, ctxData: r.data }), tid);
    return x.added ? x.id : null;
  };
  registerMcLeadNew(app, { adminOnly, me, dupText, companyKey, toCall: handToCall,
    dupHit: async (cols, data) => { const keys = await dropIgnored(P(), leadKeys({ company: cols.company, phone: cols.phone, data })); return keyHit(P(), keys); } });
  //   前に作って、まだ MOCHICALL のリードになっていない手作りの行（12/15 のイーゲートなど）を、起動のあとに1回だけ入れる。
  //   手で作ったリストは数件なので軽い。もうあるものは handToCall が飛ばす
  setTimeout(async () => {
    try {
      const rows = (await P().query(`SELECT h.list_key, h.row_key, h.email FROM mochica_bales_handoff h
        WHERE h.list_key=$1 AND NOT EXISTS (SELECT 1 FROM mc_call_leads c WHERE c.src='bales' AND c.src_key = h.list_key || '|' || h.row_key)`, [MC_HAND_KEY])).rows;
      let n = 0; for (const h of rows) if (await handToCall({ listKey: h.list_key, rowKey: h.row_key, email: h.email }).catch((e) => { console.warn("[mcleadnew] 手作りのリードを入れられませんでした", h.row_key, e.message); return null; })) n++;
      if (rows.length) console.log(`[mcleadnew] 手で作ったリードのうち、まだ MOCHICALL に無かった ${rows.length}件を見て ${n}件を入れました`);
    } catch (e) { console.warn("[mcleadnew] 手作りのリードの入れ直しを見られませんでした", e.message); }
  }, 90e3).unref?.();

  // 時間帯ごとのつながりやすさ（MOCHICA の直近90日の記録から。掛け直しの時刻の選び方と、画面の「いま」に使う）。
  //   記録のたびに数え直すと重いので10分だけ覚えておく。数えられなかったときは資料の目安だけで進める（架電は止めない）
  let _rates = null;
  async function ratesNow() {
    if (_rates && Date.now() - _rates.at < 10 * 60e3) return _rates.v;
    let v;
    try {
      const rows = (await P().query(`SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'Asia/Tokyo')::int AS hour, count(*) AS calls,
          count(*) FILTER (WHERE reach='person') AS person, count(*) FILTER (WHERE outcome='apo') AS apo
        FROM mc_call_logs WHERE NOT undone AND biz=$1 AND created_at >= now() - interval '90 days' GROUP BY 1`, [BIZ])).rows;
      v = hourRates(rows);
    } catch (e) { console.error("[mccall] 時間帯ごとの数字を読めませんでした", e.message); v = hourRates([]); }
    _rates = { at: Date.now(), v }; return v;
  }

  // 自分がかけてよいリスト（メンバー指定なし＝MOCHICA のメンバー全員。管理者はすべて見える）
  // withStock：保管のリスト（BALES から移したものなど）も入れる。管理者のリスト管理の画面だけ。かける順番・一覧には出さない
  async function myListIds(req, withStock = false) {
    return listIdsFor(me(req), { admin: isAdmin(req), withStock: !!(withStock && isAdmin(req)) });
  }
  // 1件のリードを開いて記録してよいか：かけてよいリストにあるか、自分の担当になっているリード（閉じていないリストのもの）。
  //   リードの移行（server/mctransfer.js。2026-11-27 福井さん）で、メンバーでないリストのリードを受け取ることがあるため
  async function leadOk(req, listId, id) {
    if ((await myListIds(req)).includes(listId)) return true;
    return (await P().query(`SELECT 1 FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id=$1 AND lower(c.assigned_to)=$2 AND l.biz=$3 AND NOT l.closed`, [id, me(req), BIZ])).rowCount > 0;
  }
  // だれが・どのリストに入れるか（本人の画面と、管理者が見る「インサイドの『かける』の状態」で同じ判定を使う）
  async function listIdsFor(u, { admin = false, withStock = false } = {}) {
    const rows = (await P().query(`SELECT id, members FROM mc_call_lists WHERE biz=$1 AND NOT closed AND (NOT stock OR $2)`, [BIZ, !!withStock])).rows;
    if (admin) return rows.map((r) => r.id);
    // MOCHICA のインターン（インサイド8名など）も「MOCHICA 全員」のリストに入る（2026-11-18）
    const mc = await mochicaSet().catch(() => new Set());
    const all = mc.has(u) || (await isMcIntern(u).catch(() => false));
    return rows.filter((r) => (r.members && r.members.length ? r.members.map((x) => String(x).toLowerCase()).includes(u) : all)).map((r) => r.id);
  }

  // 過去の履歴を伏せるリストのリードは、かけた回数を自分がかけた回数にする（kincall の「履歴を見せないリスト」と同じ。前回の結果・日時はそのまま）
  //   伏せる相手かどうかは mcblind.js の決まり（管理者には見える・「インターンだけに伏せる」リストは社員には見える）
  async function blindAttempts(rows, u, req = null) {
    const lids = [...new Set(rows.map((r) => r.list_id).filter(Boolean))];
    if (!lids.length) return;
    const viewer = req ? await viewerOf(req) : { admin: false, intern: true, person: await blindPersonOf(u, P()).catch(() => false) };
    const hid = new Set((await P().query(`SELECT id, hide_history, hide_scope FROM mc_call_lists WHERE id = ANY($1)${viewer.person ? "" : " AND hide_history"}`, [lids])).rows.filter((r) => blindOn(r, viewer)).map((r) => r.id));
    const hit = rows.filter((r) => hid.has(r.list_id));
    if (!hit.length) return;
    const n = new Map((await P().query(`SELECT lead_id, count(*) AS n FROM mc_call_logs WHERE lead_id = ANY($1) AND caller=$2 AND NOT undone GROUP BY lead_id`, [hit.map((r) => r.id), u])).rows.map((r) => [r.lead_id, +r.n]));
    for (const r of hit) r.attempts = n.get(r.id) || 0;
    // 一覧に出す最後のメモも、自分の記録のメモにする（kincall の「最終コメントは空」と同じ。ほかの人のメモを出さないため。2026-12-09）
    const mh = hit.filter((r) => "memo" in r);
    if (mh.length) {
      const mm = new Map((await P().query(`SELECT DISTINCT ON (lead_id) lead_id, memo FROM mc_call_logs WHERE lead_id = ANY($1) AND caller=$2 AND NOT undone ORDER BY lead_id, created_at DESC`, [mh.map((r) => r.id), u])).rows.map((r) => [r.lead_id, r.memo]));
      for (const r of mh) r.memo = mm.get(r.id) || "";
    }
  }

  // ---- リスト ----
  app.get("/api/mccall/lists", guard(async (req, res) => {
    const ids = await myListIds(req, req.query.stock === "1");
    const rows = ids.length ? (await P().query(`SELECT l.id, l.name, l.note, l.members, l.created_at, l.stock, l.bales_key, l.product, COALESCE(l.today_src, false) AS today_src, l.hide_history, l.hide_scope, l.lead_source,
        count(c.id) AS total, count(c.id) FILTER (WHERE NOT c.done) AS open,
        count(c.id) FILTER (WHERE NOT c.done AND (c.next_at IS NULL OR c.next_at <= now())) AS now,
        count(c.id) FILTER (WHERE c.cross_from IS NOT NULL) AS cross,
        (SELECT count(*) FROM mc_call_talks t WHERE t.list_id=l.id AND t.active) AS talks
      FROM mc_call_lists l LEFT JOIN mc_call_leads c ON c.list_id=l.id AND c.dup_of IS NULL WHERE l.id = ANY($1) GROUP BY l.id ORDER BY l.created_at DESC`, [ids])).rows : [];
    res.json({ ok: true, admin: isAdmin(req), items: rows.map((r) => ({ ...r, total: +r.total, open: +r.open, now: +r.now, cross: +r.cross, talks: +r.talks })) });
  }));
  app.post("/api/mccall/lists", adminOnly(async (req, res) => {
    const name = clip(req.body && req.body.name, 80); if (!name) return res.status(400).json({ error: "リストの名前を入れてください" });
    const members = cleanEmails(req.body.members, 200);
    const r = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, product, lead_source) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [name, clip(req.body.note, 400), members, me(req), productOf(req.body.product), clip(req.body.leadSource, 80) || null])).rows[0];
    res.json({ ok: true, id: r.id });
  }));
  app.patch("/api/mccall/lists/:id", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    if (b.name != null) await P().query(`UPDATE mc_call_lists SET name=$2 WHERE id=$1`, [id, clip(b.name, 80) || "名前なし"]);
    if (Array.isArray(b.members)) await P().query(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [id, cleanEmails(b.members, 200)]);
    if (b.closed != null) await P().query(`UPDATE mc_call_lists SET closed=$2 WHERE id=$1`, [id, !!b.closed]);
    if (b.stock != null) await P().query(`UPDATE mc_call_lists SET stock=$2 WHERE id=$1`, [id, !!b.stock]);
    if (b.product != null) await P().query(`UPDATE mc_call_lists SET product=$2 WHERE id=$1`, [id, productOf(b.product)]);
    if (b.hide_history != null) { await P().query(`UPDATE mc_call_lists SET hide_history=$2 WHERE id=$1`, [id, !!b.hide_history]); console.log(`[mccall] リスト${id}の過去の履歴を${b.hide_history ? "伏せる" : "見せる"}ようにしました by ${me(req)}`); }
    //   伏せる相手（all＝全員・intern＝インターンだけ）。決まりは mcblind.js（2026-12-01 第6段）
    if (b.hide_scope != null) { await P().query(`UPDATE mc_call_lists SET hide_scope=$2 WHERE id=$1`, [id, blindScope(b.hide_scope)]); console.log(`[mccall] リスト${id}の履歴を伏せる相手を ${blindScope(b.hide_scope)} にしました by ${me(req)}`); }
    if (b.script != null) await P().query(`UPDATE mc_call_lists SET script=$2 WHERE id=$1`, [id, String(b.script).slice(0, 20000) || null]);
    // 保管から「かける」へ出したリストにトークが無ければ、いま使っているトークを写す（2026-11-25 福井さん「困った」：
    //   BALES から移したリストを出したら「トークが決まっていないリストはかけられません」で止まった。今日かけるリストを作るときと同じ考え方）
    let talkFrom = null;
    if (b.stock === false) talkFrom = await copyLatestTalk(id, me(req)).catch((e) => { console.error("[mccall] トークを写せませんでした", e.message); return null; });
    // リストに付けた SF のリード元（2026-11-23）。CSV・DOC のリードの MQL の判定が変わるので、このリストの印を付け直す
    if (b.leadSource != null) {
      const x = await P().query(`UPDATE mc_call_lists SET lead_source=$2 WHERE id=$1 AND COALESCE(lead_source,'') IS DISTINCT FROM $3`, [id, clip(b.leadSource, 80) || null, clip(b.leadSource, 80)]);
      if (x.rowCount) computeMql({ listIds: [id], force: true }).catch((e) => console.error("[mccall] リード元を変えたあとの MQL の付け直しができませんでした", e.message));
    }
    res.json({ ok: true, talkFrom });
  }));
  // トークスクリプト（架電者も読む。管理者は上の PATCH で書く）
  app.get("/api/mccall/lists/:id/script", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!(await myListIds(req)).includes(id)) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    const r = (await P().query(`SELECT name, script FROM mc_call_lists WHERE id=$1`, [id])).rows[0];
    res.json({ ok: true, name: r ? r.name : "", script: (r && r.script) || "" });
  }));

  // ---- トーク（売り方）。リストごとに A/B/C の3本まで。直すたびに版を残す（2026-11-20 福井さん） ----
  app.get("/api/mccall/lists/:id/talks", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const hist = (await P().query(`SELECT t.label, t.ver, t.active, t.created_by, t.created_at, count(g.id) AS calls
      FROM mc_call_talks t LEFT JOIN mc_call_logs g ON g.talk_id=t.id AND NOT g.undone WHERE t.list_id=$1 GROUP BY t.id ORDER BY t.label, t.ver DESC`, [id])).rows;
    res.json({ ok: true, labels: TALK_LABELS, talks: await activeTalks(id), history: hist.map((h) => ({ ...h, calls: +h.calls })) });
  }));
  // トークの無いリストに、同じ商材でいちばん最近トークを直したリストのトークを写す。写した元のリスト名を返す（写せなければ null）。
  //   すでにトークがあるリストには何もしない（書いたトークを上書きしない）
  async function copyLatestTalk(id, by) {
    if ((await listsWithTalk([id])).size) return null;
    const src = (await P().query(`SELECT l.id, l.name FROM mc_call_talks t JOIN mc_call_lists l ON l.id=t.list_id
      JOIN mc_call_lists d ON d.id=$1 AND COALESCE(d.product,'mochica') = COALESCE(l.product,'mochica')
      WHERE t.active AND NOT l.closed AND NOT l.stock AND l.biz=$2 AND l.id <> $1 GROUP BY l.id, l.name ORDER BY max(t.created_at) DESC LIMIT 1`, [id, BIZ])).rows[0];
    if (!src) return null;
    await saveTalks(id, (await activeTalks(src.id)).map((t) => ({ label: t.label, body: t.body })), by);
    console.log(`[mccall] リスト${id} にトークが無いので、リスト${src.id}（${src.name}）のトークを写しました by ${by}`);
    return src.name;
  }
  // 「かける」でトークが無くて止まったとき、管理者がその場で写せるように（2026-11-25 福井さん「困った」）
  app.post("/api/mccall/lists/:id/talks/copy", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if ((await listsWithTalk([id])).size) return res.status(409).json({ error: "このリストにはもうトークがあります。「もう一度読む」を押してください" });
    const from = await copyLatestTalk(id, me(req));
    if (!from) return res.status(404).json({ error: "写せるトークがほかのリストにありません。「トークを書く」から書いてください" });
    res.json({ ok: true, from });
  }));
  app.put("/api/mccall/lists/:id/talks", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const talks = await saveTalks(id, (req.body || {}).talks, me(req));
    res.json({ ok: true, talks });
  }));
  // リスト×トークの対応表（2026-11-25 福井さん「リストとトークスクリプトの対応関係を編集できるように」）
  //   トークはこれまでどおりリストごとに持つ（版と施策の数字をそのまま残すため）。ここでは、どのリストのどの欄に
  //   どのトークが入っているかを並べて見せ、ほかのリストのトークを写して差し替えられるようにする。
  //   中身が同じトークは同じ印（same）を付け、どのリストが同じトークを使っているかが分かるようにする。
  app.get("/api/mccall/talk-map", adminOnly(async (req, res) => {
    const ids = await myListIds(req, true);
    const lists = ids.length ? (await P().query(`SELECT id, name, stock FROM mc_call_lists WHERE id = ANY($1) ORDER BY stock, created_at DESC`, [ids])).rows : [];
    const talks = ids.length ? (await P().query(`SELECT id, list_id, label, ver, body, created_by, created_at FROM mc_call_talks WHERE active AND list_id = ANY($1) ORDER BY list_id, label`, [ids])).rows : [];
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const groups = new Map(); for (const t of talks) { const k = norm(t.body); if (!groups.has(k)) groups.set(k, groups.size + 1); }
    const count = new Map(); for (const t of talks) { const g = groups.get(norm(t.body)); count.set(g, (count.get(g) || 0) + 1); }
    res.json({ ok: true, labels: TALK_LABELS, lists: lists.map((l) => ({ id: l.id, name: l.name, stock: !!l.stock })),
      talks: talks.map((t) => { const g = groups.get(norm(t.body)); return { id: t.id, listId: t.list_id, label: t.label, ver: t.ver, head: norm(t.body).slice(0, 80), chars: t.body.length, by: t.created_by, at: t.created_at, same: count.get(g) > 1 ? g : 0 }; }) });
  }));
  // 対応を1つ変える：to のリストの label の欄に、from（トークの id）の中身を入れる。from が空ならその欄を外す
  app.put("/api/mccall/talk-map", adminOnly(async (req, res) => {
    const b = req.body || {}; const to = parseInt(b.to, 10); const label = String(b.label || "").toUpperCase();
    if (!TALK_LABELS.includes(label)) return res.status(400).json({ error: "トークの欄（A/B/C）が分かりません。画面を読み直してください" });
    if (!(await myListIds(req, true)).includes(to)) return res.status(404).json({ error: "入れ先のリストが見つかりません（閉じたリストには入れられません）" });
    const cur = await activeTalks(to); const want = new Map(cur.map((t) => [t.label, t.body]));
    if (b.from) {
      const src = (await P().query(`SELECT body FROM mc_call_talks WHERE id=$1 AND active`, [parseInt(b.from, 10)])).rows[0];
      if (!src) return res.status(404).json({ error: "写すトークが見つかりません（ほかの人が直したかもしれません）。画面を読み直してください" });
      want.set(label, src.body);
    } else want.delete(label);
    if (!want.size) return res.status(400).json({ error: "トークが1本も無いとこのリストはかけられません。ほかの欄にトークを入れてから外してください" });
    const talks = await saveTalks(to, [...want].map(([l, body]) => ({ label: l, body })), me(req));
    res.json({ ok: true, talks });
  }));
  // ---- 施策（リスト×トーク×版）の数字。管理者は全員分、ほかの人は自分の分 ----
  app.get("/api/mccall/measures", guard(async (req, res) => {
    const dayOf = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : def; };
    const from = dayOf(req.query.from, jstDayStart(new Date(Date.now() - 29 * 86400e3)));
    const to = new Date(dayOf(req.query.to, jstDayStart()).getTime() + 86400e3);
    if (to - from > 370 * 86400e3 || to <= from) return res.status(400).json({ error: "期間は1日から1年までで選んでください" });
    res.json({ ok: true, from, to, all: isAdmin(req), research: researchState(), items: await measures({ from, to, caller: isAdmin(req) ? null : me(req) }) });
  }));
  // ---- 折り返しの着信（画面が数秒おきに見る） ----
  app.get("/api/mccall/inbound", guard(async (req, res) => { res.json({ ok: true, item: await inboundFor(me(req)) }); }));
  app.post("/api/mccall/inbound/:id/seen", guard(async (req, res) => {
    await P().query(`UPDATE mc_inbound SET seen=true WHERE id=$1 AND email=$2`, [parseInt(req.params.id, 10), me(req)]); res.json({ ok: true });
  }));

  // ---- リストの一覧（BALES の一覧画面のかわり。2026-11-18 福井さん） ----
  //   架電者が会社名・電話・担当者で探し、状態・温度・前回の結果で絞って、好きなリードを開けるように。
  //   見えるのは自分がかけてよいリストのうち、担当が空か自分のもの（管理者はすべて）。かける順番（/queue）と同じ考え方
  const BROWSE_SORT = { hot: "COALESCE(c.hot,0) DESC, c.id", last: "c.last_at DESC NULLS LAST, c.id", attempts: "c.attempts DESC, c.id", fewest: "c.attempts, COALESCE(c.hot,0) DESC, c.id", company: "c.company, c.id", next: "c.next_at NULLS LAST, c.id" };
  app.get("/api/mccall/browse", guard(async (req, res) => {
    let ids = await myListIds(req); const listId = parseInt(req.query.list, 10);
    // prod を付けたら（架電画面の「探してかける」）その商材のリストだけ探す。MOCHICA でかけているときにキャリミキの会社が出ないように（2026-11-25）
    const prodQ = String(req.query.prod || "");
    if (PRODUCTS.includes(prodQ) && ids.length) { const pm = new Map((await P().query(`SELECT id, product FROM mc_call_lists WHERE id = ANY($1)`, [ids])).rows.map((r) => [r.id, r.product || "mochica"])); ids = ids.filter((x) => pm.get(x) === prodQ); }
    const use = listId ? ids.filter((x) => x === listId) : ids;
    if (!use.length) return res.json({ ok: true, items: [], total: 0 });
    const w = ["c.list_id = ANY($1)", "c.dup_of IS NULL"]; const p = [use];
    if (!isAdmin(req)) { p.push(me(req)); w.push(`(c.assigned_to IS NULL OR c.assigned_to=$${p.length})`); }
    const st = String(req.query.st || "open");
    if (st === "open") w.push("NOT c.done"); else if (st === "now") w.push("NOT c.done AND (c.next_at IS NULL OR c.next_at <= now())");
    else if (st === "later") w.push("NOT c.done AND c.next_at > now()"); else if (st === "never") w.push("NOT c.done AND c.attempts = 0");
    else if (st === "done") w.push("c.done");
    const hot = parseInt(req.query.hot, 10); if (hot >= 1 && hot <= 3) { p.push(hot); w.push(`COALESCE(c.hot,0) >= $${p.length}`); }
    const oc = String(req.query.outcome || ""); if (oc && outcomeLabel(oc) !== oc) { p.push(oc); w.push(`c.last_outcome = $${p.length}`); }
    const q = String(req.query.q || "").normalize("NFKC").trim().slice(0, 60);
    if (q) {
      const dq = digits(q);
      p.push(`%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`); const a = p.length;
      const ors = [`c.company ILIKE $${a}`, `c.person ILIKE $${a}`, `c.gate->>'name' ILIKE $${a}`, `c.info::text ILIKE $${a}`];
      if (dq.length >= 3) { p.push(`%${dq}%`); ors.push(`regexp_replace(COALESCE(c.phone,''),'[^0-9]','','g') LIKE $${p.length}`); }
      w.push(`(${ors.join(" OR ")})`);
    }
    const where = w.join(" AND ");
    const total = +(await P().query(`SELECT count(*) FROM mc_call_leads c WHERE ${where}`, p)).rows[0].count;
    const page = Math.max(parseInt(req.query.page, 10) || 0, 0);
    const rows = (await P().query(`SELECT c.id, c.list_id, l.name AS list, c.company, c.person, c.phone, c.hot, c.attempts, c.last_at, c.last_outcome, c.next_at, c.done, c.assigned_to, c.cross_from,
        c.gate->>'name' AS gate_name, (c.locked_by IS NOT NULL AND c.locked_by <> $${p.length + 1} AND c.locked_at > now() - interval '10 minutes') AS busy
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id WHERE ${where} ORDER BY ${BROWSE_SORT[req.query.sort] || BROWSE_SORT.hot} LIMIT 100 OFFSET ${page * 100}`, [...p, me(req)])).rows;
    const names = await nameMap();
    await blindAttempts(rows, me(req), req);
    res.json({ ok: true, total, page, items: rows.map((r) => ({ ...r, outcome: outcomeLabel(r.last_outcome), assigned: r.assigned_to ? names.get(r.assigned_to) || r.assigned_to : "" })) });
  }));

  // ---- コールのペース（2026-11-26 福井さん「1時間17コール・間隔2分以内を徹底。毎時間の進み具合をレポートで」） ----
  //   数え方は server/mcpace.js。間隔＝前の記録 → 次の「かける」（dialed_at）。同じ人・同じ日（日本時間）の中だけで測る
  const gapSql = (w) => `SELECT g.caller, to_char(g.created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day, g.created_at,
      EXTRACT(EPOCH FROM g.dialed_at - lag(g.created_at) OVER (PARTITION BY g.caller, (g.created_at AT TIME ZONE 'Asia/Tokyo')::date ORDER BY g.created_at, g.id)) AS gap
    FROM mc_call_logs g WHERE ${w}`;
  // レポートの「時間ごと」。リストの絞り込みはかけない（リストをまたいで続けてかけた間隔も、その人の間隔なので）。
  //   管理者は人ごと（2日以上なら1日あたりの平均）、ほかの人は自分の日ごと。間隔の数を全部返すので、長すぎる期間は出さない
  async function paceReport(req, from, to, names, who = "") {
    if (to - from > 31 * 86400e3) return { tooLong: true, target: PACE };
    const p = [from, to]; let w = "NOT g.undone AND g.created_at >= $1 AND g.created_at < $2";
    if (!isAdmin(req)) { p.push(me(req)); w += ` AND g.caller=$${p.length}`; }
    else if (who) { p.push(who); w += ` AND lower(g.caller)=$${p.length}`; }
    const cells = (await P().query(`SELECT g.caller, to_char(g.created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day, EXTRACT(HOUR FROM g.created_at AT TIME ZONE 'Asia/Tokyo')::int AS h, count(*)::int AS n
      FROM mc_call_logs g WHERE ${w} GROUP BY 1,2,3`, p)).rows;
    const gaps = (await P().query(`SELECT caller, day, array_agg(round(gap)::int) FILTER (WHERE gap IS NOT NULL) AS gaps FROM (${gapSql(w)}) x GROUP BY 1,2`, p)).rows;
    // 管理者が1人を選んで見ているときは、その人の日ごとにする（1行だけの人ごとでは進み具合が分からないため）
    const byPerson = isAdmin(req) && !who;
    const keyOf = (r) => (byPerson ? String(r.caller || "").toLowerCase() : r.day);
    const groups = new Map();
    const grp = (k) => { if (!groups.has(k)) groups.set(k, { cells: [], gaps: [] }); return groups.get(k); };
    for (const c of cells) grp(keyOf(c)).cells.push(c);
    for (const g of gaps) grp(keyOf(g)).gaps.push(...(g.gaps || []));
    const hours = cells.map((c) => c.h);
    const row = (k, G) => {
      // 1つの時に、何日ぶんの記録があるか（2日以上なら平均を出す）
      const per = new Map();
      for (const c of G.cells) { const x = per.get(c.h) || { n: 0, d: 0 }; x.n += c.n; x.d++; per.set(c.h, x); }
      const days = new Set(G.cells.map((c) => c.day)).size;
      return { key: k, label: byPerson ? names.get(k) || k : k, days, ...hourStats(G.cells), gap: gapStats(G.gaps),
        cells: Object.fromEntries([...per].map(([h, x]) => [h, { n: x.n, d: x.d, avg: Math.round(x.n / x.d * 10) / 10 }])) };
    };
    const rows = [...groups].map(([k, G]) => row(k, G)).sort((a, b) => (byPerson ? b.calls - a.calls : String(a.key).localeCompare(String(b.key))));
    const all = { cells: cells, gaps: gaps.flatMap((g) => g.gaps || []) };
    return { target: PACE, by: byPerson ? "user" : "day", hourFrom: hours.length ? Math.min(...hours) : 9, hourTo: hours.length ? Math.max(...hours) : 18,
      total: rows.length > 1 ? { ...hourStats(all.cells), gap: gapStats(all.gaps) } : null, rows };
  }
  // コールモードあり／なしの「1時間あたりのコール数」と「間隔」（2026-12-05 福井さん「効き目を測る」）。数え方は server/mcpace.js の modeStats。
  //   リストの絞り込みはかけない（上の paceReport と同じ理由）。who が空ならチーム全体。DB を2回読むだけ（AI・外のサービスは使わない）
  async function modeReport(from, to, who) {
    const p = [from, to]; let w = "NOT g.undone AND g.created_at >= $1 AND g.created_at < $2";
    if (Array.isArray(who)) { p.push(who); w += ` AND lower(g.caller)=ANY($${p.length}::text[])`; }   // チームで絞るときはメールの一覧（2026-12-07）
    else if (who) { p.push(String(who).toLowerCase()); w += ` AND lower(g.caller)=$${p.length}`; }
    const [cells, gaps] = await Promise.all([
      P().query(`SELECT count(*)::int AS n, (count(*) FILTER (WHERE g.call_mode >= 1))::int AS cm FROM mc_call_logs g WHERE ${w}
        GROUP BY g.caller, (g.created_at AT TIME ZONE 'Asia/Tokyo')::date, EXTRACT(HOUR FROM g.created_at AT TIME ZONE 'Asia/Tokyo')`, p).then((r) => r.rows),
      P().query(`SELECT gap, cm FROM (SELECT COALESCE(g.call_mode, 0) >= 1 AS cm,
          EXTRACT(EPOCH FROM g.dialed_at - lag(g.created_at) OVER (PARTITION BY g.caller, (g.created_at AT TIME ZONE 'Asia/Tokyo')::date ORDER BY g.created_at, g.id)) AS gap
        FROM mc_call_logs g WHERE ${w}) x WHERE gap IS NOT NULL`, p).then((r) => r.rows),
    ]);
    return modeStats(cells, gaps.map((g) => ({ gap: Number(g.gap), cm: !!g.cm })));
  }
  // 2分超えが続いた人を管理者に Chat で知らせる（2026-11-26 福井さん：画面で赤く出すのに加えて、管理者にも）。
  //   記録のたびに、その人の今日の直近の間隔を見るだけ（自動で回る処理は増やさない）。同じ人は PACE.alertEveryMin 分に1回まで。
  //   覚えはサーバーの中だけ（再起動で消える。そのときは1回多く届くことがあるだけ）
  const _paceAlerted = new Map();
  async function paceAlert(u) {
    const last = _paceAlerted.get(u); if (last && Date.now() - last < PACE.alertEveryMin * 60e3) return;
    const rows = (await P().query(`SELECT gap FROM (${gapSql("NOT g.undone AND g.caller=$1 AND g.created_at >= $2")}) x ORDER BY created_at DESC LIMIT $3`, [u, jstDayStart(), PACE.alertStreak + 1])).rows;
    const gaps = rows.map((r) => (r.gap == null ? null : +r.gap));
    const n = overStreak(gaps); if (n < PACE.alertStreak) return;
    _paceAlerted.set(u, Date.now());
    const hc = +(await P().query(`SELECT count(*) AS n FROM mc_call_logs WHERE NOT undone AND caller=$1 AND created_at >= date_trunc('hour', now())`, [u])).rows[0].n;
    const names = await nameMap(); const who = names.get(u) || u;
    const hour = jstShift().getUTCHours();
    const text = `⏱ *コールの間隔が${Math.round(PACE.gapSec / 60)}分を超えています（MOCHICALL）*\n${who}さん：記録してから次にかけるまでが ${mmss(PACE.gapSec)} を超えた間隔が ${n}回続いています（直近 ${gaps.slice(0, n).map(mmss).join("・")}）。\n${hour}時台のコール ${hc}／${PACE.perHour}\n手が止まっていないか、声をかけてください。`;
    const to = (deps.adminEmails ? await deps.adminEmails().catch(() => []) : []).map((x) => String(x).toLowerCase()).filter((x) => x.includes("@") && x !== u);
    for (const e of to) await notifyPerson(e, text).catch(() => {});
    console.log(`[mccall] 間隔の知らせ：${who} ${Math.round(PACE.gapSec / 60)}分超え${n}回 → 管理者${to.length}人`);
  }

  // ---- レポート（期間・人・リスト・日ごと）（2026-11-18 福井さん。BALES のレポートのかわり） ----
  //   数えるのは SHOBO で記録した架電だけ（Bales で記録した過去の架電は入らない）。取り消した記録は数えない。
  //   管理者は全員分、ほかの人は自分の分だけ
  const reportHandler = guard(async (req, res) => {
    const dayOf = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : def; };
    const from = dayOf(req.query.from, jstDayStart(new Date(Date.now() - 6 * 86400e3)));
    const to = new Date(dayOf(req.query.to, jstDayStart()).getTime() + 86400e3);
    if (to - from > 370 * 86400e3 || to <= from) return res.status(400).json({ error: "期間は1日から1年までで選んでください" });
    const by = ["user", "list", "day"].includes(req.query.by) ? req.query.by : "user";
    const key = { user: "g.caller", list: "g.list_id::text", day: "to_char(g.created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD')" }[by];
    const p = [from, to]; let w = "NOT g.undone AND g.created_at >= $1 AND g.created_at < $2";
    if (!isAdmin(req)) { p.push(me(req)); w += ` AND g.caller=$${p.length}`; }
    // 管理者は「全員」と「1人」を切り替えて見られる（2026-11-26 福井さん「レポート（全員）で全員の数字と個人の数字を変更できるように」）。
    //   ほかの人の分を見られるのは管理者だけなので、管理者でないときは user を読まない
    const who = isAdmin(req) ? String(req.query.user || "").toLowerCase().trim().slice(0, 200) : "";
    if (who) { p.push(who); w += ` AND lower(g.caller)=$${p.length}`; }
    const listId = parseInt(req.query.list, 10); if (listId) { p.push(listId); w += ` AND g.list_id=$${p.length}`; }
    const cols = `count(*) AS calls, count(*) FILTER (WHERE g.reach <> 'none') AS reached, count(*) FILTER (WHERE g.reach='person') AS person,
      count(*) FILTER (WHERE g.outcome='apo') AS apo, count(*) FILTER (WHERE g.outcome='doc_send') AS doc, count(*) FILTER (WHERE g.outcome='follow') AS follow,
      count(*) FILTER (WHERE g.outcome='reject') AS reject, count(*) FILTER (WHERE g.cross_from IS NOT NULL) AS cross, count(DISTINCT g.lead_id) AS leads,
      count(*) FILTER (WHERE g.outcome='absent') AS absent, count(*) FILTER (WHERE ${absHrsX('g')}) AS absent_hrs`;
    // absentHrs：不在の記録のうち、その1本で「いる時間」を聞けた数（アポ施策①の前後で見る）
    const num = (r) => { const o = {}; for (const k of ["calls", "reached", "person", "apo", "doc", "follow", "reject", "cross", "leads", "absent"]) o[k] = +r[k]; o.absentHrs = +r.absent_hrs; return o; };
    const rows = (await P().query(`SELECT ${key} AS k, ${cols} FROM mc_call_logs g WHERE ${w} GROUP BY 1 ORDER BY 1`, p)).rows;
    const tot = (await P().query(`SELECT ${cols} FROM mc_call_logs g WHERE ${w}`, p)).rows[0];
    // 前の同じ長さの期間（2026-11-23 福井さん：レポートは「ふり返る」画面なので、良くなったか悪くなったかが分かるように）。
    //   絞り込み（人・リスト）は同じで、日付の2つだけを入れ替える
    const span = to - from;
    const prev = (await P().query(`SELECT ${cols} FROM mc_call_logs g WHERE ${w}`, [new Date(from.getTime() - span), from, ...p.slice(2)])).rows[0];
    const reasons = (await P().query(`SELECT g.reason AS k, count(*) AS n FROM mc_call_logs g WHERE ${w} AND g.outcome='reject' GROUP BY 1 ORDER BY 2 DESC`, p)).rows.map((r) => ({ k: r.k || "（理由なし）", n: +r.n }));
    // 受付で断られた文句（担当者の断り理由と同じ形で数える）
    const gateReasons = (await P().query(`SELECT g.reason AS k, count(*) AS n FROM mc_call_logs g WHERE ${w} AND g.outcome='blocked' GROUP BY 1 ORDER BY 2 DESC`, p)).rows.map((r) => ({ k: r.k || "（文句なし）", n: +r.n }));
    // リストへの貢献（2026-11-20 福井さん「アポが取れなくても、ヒアリングでリストを埋めた・鮮度と精度を保った貢献を SF の項目をどれだけ埋めたかで」）
    //   埋めた＝空の項目を埋めた／直した＝古い値を新しくした・長文に足した／会社＝項目を1つでも埋めた会社の数／アポ以外＝アポにならなかった架電で埋めた数／
    //   使えない番号＝「番号が使えない」と記録した数（死んだ番号を見つけるのも精度の貢献）
    const fcols = `count(f.id) AS fill, count(f.id) FILTER (WHERE f.kind='new') AS fill_new, count(f.id) FILTER (WHERE f.kind IN ('update','add')) AS fill_fix,
      count(DISTINCT f.lead_id) AS fill_leads, count(f.id) FILTER (WHERE g.outcome <> 'apo') AS fill_noapo`;
    const fnum = (r) => ({ fill: +(r && r.fill) || 0, fillNew: +(r && r.fill_new) || 0, fillFix: +(r && r.fill_fix) || 0, fillLeads: +(r && r.fill_leads) || 0, fillNoApo: +(r && r.fill_noapo) || 0 });
    const fjoin = `FROM mc_sf_fills f JOIN mc_call_logs g ON g.id=f.log_id WHERE NOT f.undone AND ${w}`;
    const frows = new Map((await P().query(`SELECT ${key} AS k, ${fcols} ${fjoin} GROUP BY 1`, p)).rows.map((r) => [String(r.k), fnum(r)]));
    const ftot = fnum((await P().query(`SELECT ${fcols} ${fjoin}`, p)).rows[0]);
    const inv = new Map((await P().query(`SELECT ${key} AS k, count(*) AS n FROM mc_call_logs g WHERE ${w} AND g.outcome='invalid' GROUP BY 1`, p)).rows.map((r) => [String(r.k), +r.n]));
    const fields = (await P().query(`SELECT f.label AS k, count(*) AS n ${fjoin} GROUP BY 1 ORDER BY 2 DESC`, p)).rows.map((r) => ({ k: r.k, n: +r.n }));
    // 飛ばした会社の数（同じ会社を何度飛ばしても1社）。飛ばした表には取り消しが無いので undone の条件だけ外す
    const ws = w.replace("NOT g.undone AND ", "");
    const skips = new Map((await P().query(`SELECT ${key} AS k, count(DISTINCT g.lead_id) AS n FROM mc_call_skips g WHERE ${ws} GROUP BY 1`, p)).rows.map((r) => [String(r.k), +r.n]));
    const skipTot = +(await P().query(`SELECT count(DISTINCT g.lead_id) AS n FROM mc_call_skips g WHERE ${ws}`, p)).rows[0].n;
    const skipPrev = +(await P().query(`SELECT count(DISTINCT g.lead_id) AS n FROM mc_call_skips g WHERE ${ws}`, [new Date(from.getTime() - span), from, ...p.slice(2)])).rows[0].n;
    // 飛ばしただけで1本もかけていない人・日も、表に出す（飛ばしてばかりの日を見落とさないように）
    const zero = num({});
    for (const k of skips.keys()) if (!rows.some((r) => String(r.k) === k)) rows.push({ k, ...Object.fromEntries(Object.keys(zero).map((x) => [x, 0])) });
    if (by === "day") rows.sort((a, b) => String(a.k).localeCompare(String(b.k)));
    const fx = (k) => ({ ...(frows.get(String(k)) || fnum(null)), invalid: inv.get(String(k)) || 0, skipped: skips.get(String(k)) || 0 });
    const names = await nameMap();
    const lists = by === "list" ? new Map((await P().query(`SELECT id::text AS id, name FROM mc_call_lists`)).rows.map((r) => [r.id, r.name])) : null;
    const label = (k) => by === "user" ? names.get(String(k || "").toLowerCase()) || k : by === "list" ? lists.get(k) || `リスト ${k}` : k;
    const pace = await paceReport(req, from, to, names, who);
    // 人を選ぶ欄に出す人：この期間か直近60日にかけた人（期間に記録が無い人も選べるように少し広めに取る）
    const people = isAdmin(req) ? (await P().query(`SELECT DISTINCT lower(caller) AS k FROM mc_call_logs WHERE NOT undone AND caller IS NOT NULL AND caller <> ''
      AND created_at >= LEAST($1::timestamptz, now() - interval '60 days') AND created_at < GREATEST($2::timestamptz, now())`, [from, to])).rows
      .map((r) => ({ key: r.k, name: names.get(r.k) || r.k })).sort((a, b) => a.name.localeCompare(b.name, "ja")) : [];
    res.json({ ok: true, by, from, to, all: isAdmin(req), who, whoName: who ? names.get(who) || who : "", people, days: Math.round(span / 86400e3), pace, prev: { ...num(prev), skipped: skipPrev }, total: { ...num(tot), ...ftot, invalid: [...inv.values()].reduce((a, b) => a + b, 0), skipped: skipTot }, reasons, gateReasons, fields,
      rows: rows.map((r) => ({ key: r.k, label: label(r.k), ...num(r), ...fx(r.k) })).sort((a, b) => by === "day" ? 0 : b.calls - a.calls) });
  });
  app.get("/api/mccall/report", reportHandler);
  async function internReport(from, to, listId) {
    const [users, reg] = await Promise.all([listUsers(), loadPeople()]);
    const roster = await internRoster(users.filter(u => u && u.email), reg);
    const emails = roster.map(p => p.email).filter(Boolean);
    const params = [from, to, emails];
    const listFilter = listId ? " AND g.list_id=$4" : "";
    if (listId) params.push(listId);
    const [counts, promises] = await Promise.all([
      P().query(`SELECT lower(g.caller) AS email, count(*)::int AS calls FROM mc_call_logs g
        WHERE NOT g.undone AND g.created_at >= $1 AND g.created_at < $2
        AND lower(g.caller)=ANY($3::text[])${listFilter} GROUP BY lower(g.caller)`, params),
      P().query(`SELECT lower(g.caller) AS email,g.id,g.next_at,a.caller AS actual_caller,a.dialed_at,a.phone AS attempt_phone
        FROM mc_call_logs g LEFT JOIN mc_call_logs a ON a.callback_for=g.id AND NOT a.undone
        WHERE NOT g.undone AND g.customer_quote IS NOT NULL AND g.next_at >= $1 AND g.next_at < $2
        AND lower(g.caller)=ANY($3::text[])${listFilter}`, params),
    ]);
    const members = users.filter(u => u && u.email).map(u => {
      const email = String(u.email).toLowerCase();
      const p = MCDASH_ROSTER.is.find(r => rosterEmailOf(reg,"is",r.sf) === email) || rosterHit(u.name, MCDASH_ROSTER.is);
      return { email, p };
    });
    await matchCallbackCalls(promises.rows, members);
    const calls = new Map(counts.rows.map(r => [r.email, r.calls]));
    const rows = roster.map(p => ({ name: p.name, calls: calls.get(p.email) || 0, due: 0, completed: 0 }));
    const byEmail = new Map(roster.map((p, i) => [p.email, rows[i]]));
    const now = Date.now();
    for (const promise of promises.rows) {
      const { eligible, onTime } = callbackTiming(promise, now);
      if (!eligible) continue;
      const row = byEmail.get(promise.email);
      row.due++;
      if (onTime) row.completed++;
    }
    return rows;
  }
  // レポートの架電の一覧（2026-11-30 福井さん「インターン生が個人の架電を振り返るためのレポート。個人の架電内容の事実表示」）
  //   1本ずつ「いつ・どこに・どうなったか・何を聞けたか・メモ・録音」をそのまま並べる（目安との比較や評価は付けない）。
  //   かける人は自分の分だけ。管理者は人を選んで見る（選ばなければ自分）。取り消した記録は出さない
  app.get("/api/mccall/report/calls", guard(async (req, res) => {
    const dayOf = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : def; };
    const from = dayOf(req.query.from, jstDayStart());
    const to = new Date(dayOf(req.query.to, jstDayStart()).getTime() + 86400e3);
    if (to - from > 62 * 86400e3 || to <= from) return res.status(400).json({ error: "期間は1日から2か月までで選んでください（1本ずつ並べるため）" });
    // 管理者は「チーム全体」（user=all）も選べる（2026-12-01 福井さん「レポートの表示をチーム全体でも」）。
    //   かける人は今までどおり自分の分だけ（MOCHICA 全体を見るのは管理者だけ、の決まりに合わせる）
    const userQ = String(req.query.user || "").trim().toLowerCase();
    const team = isAdmin(req) && (userQ === "all" || userQ.startsWith("team:"));
    // チームで絞る（2026-12-07 福井さん「チームで分けられるように」）：user=team:餌取 → メンバー管理のチーム欄（無ければ名簿の既定）が
    //   そのチームの人だけにする。メンバーの一覧は1回だけ読んで、そのチームの人のメールをまとめて渡す（1人ずつ DB を読まない）
    const teamQ = team && userQ !== "all" ? teamKey(userQ.slice(5)) : "";
    const members = team ? await listMembers().catch(() => []) : [];
    const teamEmails = teamQ ? members.filter((m) => m.email && teamOf(m, members) === teamQ).map((m) => String(m.email).toLowerCase()) : [];
    const who = team ? (teamQ ? `team:${teamQ}` : "all") : (isAdmin(req) && userQ.slice(0, 200)) || me(req);
    const p = [from, to]; let cond = "";
    if (teamQ) { p.push(teamEmails); cond += ` AND lower(g.caller)=ANY($${p.length}::text[])`; }
    else if (!team) { p.push(who); cond += ` AND lower(g.caller)=$${p.length}`; }
    const listId = parseInt(req.query.list, 10); if (listId) { p.push(listId); cond += ` AND g.list_id=$${p.length}`; }
    const w = `NOT g.undone AND g.created_at >= $1 AND g.created_at < $2${cond}`, ws = `g.created_at >= $1 AND g.created_at < $2${cond}`;
    // 上の数の集計式。直前の期間（prevTotals）でも同じ式を使い回すため、1つの文字列にしてある（2026-12-07 福井さん）
    // 日程打診（2026-12-07 福井さん）：server/mccallana.js の classifyLog と同じ決まり。
    //   アポの記録は打診したことにする → 通話の文字起こしの判定（rec.sched.asked が true/false）があればそれ → 無い記録だけメモの言葉。
    //   AI は呼ばず、すでに残っている判定を読むだけ。メモの下ごしらえ（全角→半角・電話番号だけの行と決まった書き出しを落とす）も memoBody に合わせる
    const sn = p.length;
    const schedP = [SCHED_SQL_SRC.phone, SCHED_SQL_SRC.tmpl, SCHED_SQL_SRC.word];
    const SCHED_X = `(g.outcome='apo' OR g.apo_at IS NOT NULL OR CASE WHEN jsonb_typeof(g.rec->'sched'->'asked')='boolean' THEN (g.rec->'sched'->>'asked')='true'
        WHEN COALESCE(g.memo,'') = '' THEN false
        ELSE normalize(g.memo, NFKC) ~ $${sn + 3}
          AND (normalize(g.memo, NFKC) !~ '(名以上|リスト|初回コール|再コール|状況確認|日程調整)' OR regexp_replace(regexp_replace(replace(normalize(g.memo, NFKC), E'\\r', ''), $${sn + 1}, '', 'ng'), $${sn + 2}, '', 'ng') ~ $${sn + 3}) END)`;
    // ↑ 落とす行を取り除く処理は重いので、(1) 落とす前の文に言葉が1つも無い記録（ほとんど）を先に外し、(2) 落とす行の目印の言葉が無ければ落とす処理も省く。
    //   落とすと言葉が増えることは無いので、結果は省かないときと同じ（試験で classifyLog と突き合わせている）
    const TOT_SQL = `SELECT count(*) AS calls, count(DISTINCT NULLIF(c.company, '')) AS firms,
        count(*) FILTER (WHERE ${SCHED_X}) AS sched,
        count(*) FILTER (WHERE g.reach IS NOT NULL AND g.reach <> '' AND g.reach <> 'none') AS reached,
        count(*) FILTER (WHERE g.reach='person') AS person, count(*) FILTER (WHERE g.reach='gate') AS gate, count(*) FILTER (WHERE g.reach='none') AS none,
        count(*) FILTER (WHERE g.outcome='apo') AS apo, count(*) FILTER (WHERE g.outcome='reject') AS reject,
        count(*) FILTER (WHERE g.outcome='doc_send') AS doc_send, count(*) FILTER (WHERE g.outcome='follow') AS follow,
        count(*) FILTER (WHERE g.outcome='absent') AS absent, count(*) FILTER (WHERE ${absHrsX('g')}) AS "absentHrs"
        FROM mc_call_logs g LEFT JOIN mc_call_leads c ON c.id=g.lead_id WHERE ${w}`;
    const LIMIT = 1000;
    // 読み込みは互いに待つ必要がないので同時に読む（2026-11-30 表示を1秒以内に。順に待つと足し算で遅くなる）
    const [rows, skippedRows, skipRows, names, peopleRows, interns, totRows, callmode, prevRows, perCaller] = await Promise.all([
      P().query(`SELECT g.id, g.created_at, g.caller, g.reach, g.outcome, g.reason, g.memo, g.gate, g.hearing, g.next_at, g.apo_at, g.rec, g.cross_from, g.hours_ask, g.edit_n, g.edited_at, (${SCHED_X}) AS sched,
        c.company, c.person, l.name AS list FROM mc_call_logs g LEFT JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=g.list_id
      WHERE ${w} ORDER BY g.created_at DESC LIMIT ${LIMIT}`, [...p, ...schedP]).then((r) => r.rows),
      P().query(`SELECT count(DISTINCT g.lead_id) AS n FROM mc_call_skips g WHERE ${ws}`, p).then((r) => r.rows),
      // 飛ばした会社の一覧（2026-11-30 福井さん「架電履歴一覧で飛ばした企業も見られるように」）。
      //   上の「飛ばした N社」と数をそろえるため、同じ会社を何度飛ばしても1社＝いちばん最後に飛ばした時刻で1行にする
      P().query(`SELECT * FROM (SELECT DISTINCT ON (g.lead_id) g.lead_id, g.created_at, g.caller, c.company, c.person, l.name AS list
        FROM mc_call_skips g LEFT JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=g.list_id
        WHERE ${ws}
        ORDER BY g.lead_id, g.created_at DESC) s ORDER BY created_at DESC LIMIT ${LIMIT}`, p).then((r) => r.rows),
      nameMap(),
      // 管理者が選ぶ人：この期間か直近60日にかけた人（レポートと同じ）
      isAdmin(req) ? P().query(`SELECT DISTINCT lower(caller) AS k FROM mc_call_logs WHERE NOT undone AND caller IS NOT NULL AND caller <> ''
      AND created_at >= LEAST($1::timestamptz, now() - interval '60 days') AND created_at < GREATEST($2::timestamptz, now())`, [from, to]).then((r) => r.rows) : [],
      internReport(from, to, listId),
      // 上の数（コール・担当者と話せた・アポ…）は全件で数える。一覧は新しいほうから1,000本までなので、
      //   画面で一覧から数えると、チーム全体の1日（30人なら数千本）で数が足りなくなるため（2026-12-01）
      P().query(TOT_SQL, [...p, ...schedP]).then((r) => r.rows),
      // コールモードあり／なしの比べ（読めなくても、レポートのほかの部分は出す）
      modeReport(from, to, teamQ ? teamEmails : team ? "" : who).catch((e) => { console.error("[mccall] コールモードの比べ", e.message); return null; }),
      // 直前の同じ長さの期間（from−長さ 〜 from）を1本だけ数える。$1・$2 を前の期間にずらすだけで、人・リストの絞りは同じ（2026-12-07 福井さん「過去の自分と比べる」）
      //   読めなくても今の期間の表示は止めない
      P().query(TOT_SQL, [new Date(from.getTime() - (to - from)), from, ...p.slice(2), ...schedP]).then((r) => r.rows).catch((e) => { console.error("[mccall] 前の期間の集計", e.message); return []; }),
      // チーム別の表（2026-12-07）：チーム全体のときだけ、人ごとに1回で数えて、下でチームに足し合わせる（数え方は上の箱と同じ式）
      team && !teamQ ? P().query(`SELECT lower(g.caller) AS k, count(*) AS calls,
        count(*) FILTER (WHERE g.reach IS NOT NULL AND g.reach <> '' AND g.reach <> 'none') AS reached,
        count(*) FILTER (WHERE g.reach='person') AS person, count(*) FILTER (WHERE g.outcome='apo') AS apo,
        count(*) FILTER (WHERE ${SCHED_X}) AS sched
        FROM mc_call_logs g WHERE ${w} GROUP BY lower(g.caller)`, [...p, ...schedP]).then((r) => r.rows).catch((e) => { console.error("[mccall] チーム別の集計", e.message); return null; }) : null,
    ]);
    const skipped = +skippedRows[0].n;
    const totals = Object.fromEntries(Object.entries(totRows[0] || {}).map(([k, v]) => [k, +v || 0]));
    const prevTotals = prevRows[0] ? Object.fromEntries(Object.entries(prevRows[0]).map(([k, v]) => [k, +v || 0])) : null;
    const people = peopleRows.map((r) => ({ key: r.k, name: names.get(r.k) || r.k })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
    const gateText = (g) => (g && (g.name || g.hours || g.direct) ? [g.name && `担当 ${g.name}`, g.hours && `在席 ${g.hours}`, g.direct && `直通 ${g.direct}`].filter(Boolean).join("・") : "");
    // チーム全体のときは、1本ずつに「だれがかけたか」を付ける（1人のときは見出しで分かるので付けない）
    const byOf = (c) => (team ? names.get(String(c || "").toLowerCase()) || c || "" : undefined);
    // チーム別：行＝餌取・斎藤・チーム無し。チームは teamOf（メンバー管理のチーム欄→名簿の既定）で決める
    const teamTable = perCaller && (() => {
      const acc = new Map([["餌取", null], ["斎藤", null], ["", null]]);
      for (const k of acc.keys()) acc.set(k, { calls: 0, reached: 0, person: 0, apo: 0, sched: 0 });
      for (const r of perCaller) {
        let t = teamOf({ email: r.k, name: names.get(r.k) }, members);
        if (!acc.has(t)) t = "";   // 餌取・斎藤のほかのチームは「チーム無し」にまとめる（合計をチーム全体にそろえるため）
        const a = acc.get(t);
        for (const f of ["calls", "reached", "person", "apo", "sched"]) a[f] += +r[f] || 0;
      }
      return [...acc].map(([k, v]) => ({ key: k, name: k ? teamLabel(k) : "チーム無し", ...v }));
    })() || null;
    res.json({ ok: true, from, to, who, whoName: team ? (teamQ ? teamLabel(teamQ) : "チーム全体") : names.get(who) || who, team, teamTable, teams: ["餌取", "斎藤"].map((k) => ({ key: k, name: teamLabel(k) })), people, interns, skipped, totals, prevTotals, prevFrom: new Date(from.getTime() - (to - from)), callmode, more: rows.length >= LIMIT,
      skips: skipRows.map((s) => ({ id: s.lead_id, at: s.created_at, company: s.company || "", person: s.person || "", list: s.list || "", by: byOf(s.caller) })),
      items: rows.map((g) => ({ id: g.id, at: g.created_at, by: byOf(g.caller), company: g.company || "", person: g.person || "", list: g.list || "",
        reach: g.reach || "", reachLabel: (REACH[g.reach] || {}).label || "", outcome: g.outcome || "", outcomeLabel: outcomeLabel(g.outcome), reason: g.reason || "",
        memo: g.memo || "", gate: gateText(g.gate), hearing: hearingLines(g.hearing), next: g.next_at ? jstText(g.next_at) : "", apo: g.apo_at ? jstText(g.apo_at) : "",
        sched: !!g.sched, cross: !!g.cross_from, hoursAsk: g.hours_ask || "", rec: !!(g.rec && g.rec.recId), dur: g.rec && Number(g.rec.duration) > 0 ? Number(g.rec.duration) : null,
        // 後から直した記録の印（2026-12-01 第4段）。この一覧は本人の分か、管理者が選んだ人の分なので、出ている記録はどれも直せる
        edited: +g.edit_n || 0, editedAt: g.edited_at || null })) });
  }));
  // 週次のまとめは、このレポートの処理をそのまま呼ぶ（数え方を画面とずらさないため。管理者として全員分を読む）
  const runReport = (query, user) => new Promise((resolve, reject) => {
    const r = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { if (this.statusCode >= 400) reject(new Error((b && b.error) || `HTTP ${this.statusCode}`)); else resolve(b); return this; } };
    reportHandler({ user, mcCallAdmin: true, query, path: "/api/mccall/report" }, r).catch(reject);
  });
  globalThis.__mcRunReport = runReport;   // SHOBO のコネクタ（/shobo/mcp）から同じ数え方でレポートを読むため（2026-11-29 田中さん）
  // kinbot のコネクタ（MCP）の管理用の道具から、画面の API の処理をそのまま呼ぶ（2026-11-30 福井さん Item 17）。
  //   道具ごとに数え方を作り直すと画面とずれるので、登録済みの API（ルート）の処理に、呼んだ人のままの要求を渡す。
  //   管理者かどうかは画面と同じ決まり（isAdmin＝kinbot の管理者・オーナー・架電の管理者）で、呼んだ人の権限で見る
  //   params：「/api/mccall/logs/:id/sf-launch」のような :id 付きの API に渡す値（2026-12-06 SHOBO のコネクタから立ち上げを呼ぶため）
  globalThis.__mcCallApi = async (method, path, from, { query = {}, body = {}, params = {}, as = "" } = {}) => {
    const user = String((from && from.user) || "").trim().toLowerCase();
    if (!user) throw new Error("ログインしてから使ってください");
    const admins = (deps.adminEmails ? await deps.adminEmails().catch(() => []) : []).map((x) => String(x).toLowerCase());
    const m = String(method).toLowerCase();
    const rq = { user, isAdmin: !!(from && from.isAdmin), mcCallAdmin: admins.includes(user), viaMcp: true, method: m.toUpperCase(), path, url: path, originalUrl: path,
      query, body, params: { ...params }, headers: {}, ip: String((from && from.ip) || ""), get: () => "" };
    if (!isAdmin(rq)) throw new Error("この道具は MOCHICALL の管理者だけが使えます。管理者の方のアカウントでつないでください");
    //   管理者が MCP でほかの人の記録を代わりに足すとき（2026-12-21 福井さん「グループから配った会社の実績を追加」）：
    //   権限は呼んだ管理者のまま（上で確かめた）、記録する人（req.user）だけをその人にする。使うのは server/mcdealmcp.js の記録だけ
    if (as) rq.user = String(as).trim().toLowerCase();
    const layer = (((app._router || app.router) || {}).stack || []).find((l) => l.route && l.route.path === path && l.route.methods[m]);
    if (!layer) throw new Error(`API が見つかりません：${method} ${path}`);
    const hs = layer.route.stack.filter((x) => !x.method || x.method === m);
    return await new Promise((resolve, reject) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, setHeader() {}, set() { return this; },
        json(b) { if (this.statusCode >= 400) reject(new Error((b && b.error) || `うまくいきませんでした（${this.statusCode}）`)); else resolve(b); return this; },
        send(b) { return this.json(b); }, end(b) { resolve(b); return this; } };
      let i = 0;
      const next = (e) => { if (e) return reject(e); const h = hs[i++]; if (!h) return reject(new Error("API から返事がありません")); Promise.resolve().then(() => h.handle(rq, res, next)).catch(reject); };
      next();
    });
  };
  // ---- 見張り（2026-11-27 福井さん「止まる前に知らせる」）。中身は server/mcwatch.js ----
  startMcWatch({ P, nameMap, SF_FAIL, gapSql, runReport, isMcIntern, sfActor });
  // 過去の架電メモから会社の情報をまとめて更新（2026-12-22 福井さん「更新は17:00以降」）。17:00 を過ぎたら1回だけ回して止まる。DB だけでお金はかからない
  startMemoFactsBackfill(P, { pains: PAINS, choices: NEED_CHOICES, before: ensure });
  // ---- アポ確率（2026-11-27 オーナー）。毎晩3時台に学び直す。SF は見張りの送り先（管理者）の SF で集計だけ読む。中身は server/mcapojob.js ----
  startApo(P, { sfOwner: async () => { const to = await watchRecipients().catch(() => []); return to[0] ? await sfActor({ user: to[0] }) : ""; } });
  registerMcApo(app, { adminOnly, guard });
  // 管理者：いまの見張りの様子（送らずに数えるだけ）と、送った知らせの直近30件
  app.get("/api/mccall/watch", adminOnly(async (req, res) => {
    const [sf, conn, pace] = await Promise.all([checkSfFail({ dry: true }), checkSfConn({ dry: true }), checkPace({ dry: true })]);
    res.json({ ok: true, to: await watchRecipients(), ...watchState(), now: { sf, conn, pace } });
  }));
  // 管理者：週次のまとめの下見（send=1 で送り先に送る）。week＝その週の月曜（無ければ先週）
  app.post("/api/mccall/watch/weekly", adminOnly(async (req, res) => {
    const w = await weeklySummary(String((req.body && req.body.week) || req.query.week || ""), { owner: me(req) });
    let sent = false;
    if (req.body && req.body.send) sent = await sendWatch("weekly", w.text);
    res.json({ ok: true, sent, ...w });
  }));
  registerMcUsage(app, { adminOnly, guard, isAdmin });
  registerMcAiUse(app, { adminOnly, guard, isAdmin });
  registerMcCuts(app, { adminOnly, guard, isAdmin });
  // メール一斉配信・フォーム営業（2026-12-24 福井さん）。送り先は切り口のグループ・リスト・会社から。実際に送るのは MC_BULK_MAIL_SEND・MC_FORMSALES_SEND が "1" のときだけ。中身は server/mcbulk.js
  const bulkSf = makeSfMails({ sfQueryAll, describeObject, ownerOf: (u) => sfActor({ user: u }) });
  registerMcBulk(app, { guard, adminOnly, isAdmin, me, nameMap, getSettings, saveSettings, cutGroupOf, cutsLeads,
    banHitIds: (rows) => banHitIds(rows), publicUrl: () => String(process.env.PUBLIC_URL || "").replace(/\/+$/, ""), secret: () => process.env.SESSION_SECRET || "",
    sendMail: (owner, m) => gmailSend(owner, m), formRun,
    // 返信・不達の知らせを読む（送った Gmail のスレッドと、その不達の知らせだけ。server/mcbulkreply.js）
    gmailSearch: (owner, q, max) => gmailSearchThreads(owner, q, max), gmailThread: (owner, id) => gmailGetThread(owner, id),
    // SF の最新のメールアドレスと「メール配信を断る」印（読むだけ）
    sfMails: (rows, user) => bulkSf.lookup(rows, user), sfStatus: (user) => bulkSf.status(user),
    // 送る人の Google 連携と、付いている許可（送る・読む）。値は返さず、あるかないかだけ
    gmailStatus: async (owner) => {
      if (!(await googleConnected(owner).catch(() => false))) return { connected: false };
      const r = await tokenScopes(owner).catch(() => null); if (!r || !r.ok) return { connected: true, scopesKnown: false };
      const sc = r.scopes || [];
      return { connected: true, scopesKnown: true, canSend: sc.some((x) => /^gmail\.(send|compose|modify)$/.test(x)), canRead: sc.some((x) => /^gmail\.(readonly|modify)$/.test(x)) };
    },
    formProfile: async (u, lead, b) => { const fake = { user: u }; const r = await formProfile(fake, lead, b); return { ready: r.ready, P: r.P }; } });
  registerMcListAna(app, { adminOnly, nameMap });
  //   コール分析（2026-12-18 餌取さん。管理者だけ・読むだけ）。GET /api/mccall/callstats?from=YYYY-MM-DD&to=YYYY-MM-DD&group=番号（月の YYYY-MM でもよい）
  registerMcCallStats(app, { adminOnly, nameMap, whenAt: whenMonthsAtSql });
  registerMcMeasAna(app, { adminOnly, nameMap });
  //   コール分析の定性面（2026-12-18 餌取さん。管理者だけ。GET は読むだけ・POST /api/mccall/callqual/run を押したときだけ AI）
  registerMcCallQual(app, { adminOnly, nameMap, me });
  //   飛ばした会社の切り口ごとの傾向（2026-12-10 福井さん。管理者だけ・読むだけ）。GET /api/mccall/skip-ana
  registerMcSkipAna(app, { adminOnly });
  //   データの作り直し（2026-12-13 福井さん）：会社のまとめ方を変える前の調べ。GET /api/mccall/rebuild-check（管理者だけ・読むだけ・重い計算は夜の窓だけ）
  registerMcRebuild(app, { adminOnly });
  //   行に番号（mochica_bales_rows.id）・リードに row_id を付ける作業と、読み先のフラグ（段階1）。夜の窓だけ進む。GET /api/mccall/rowid
  registerMcRowId(app, { adminOnly });
  //   会社に番号を付ける作業・関係・読み先のフラグ（段階2）。夜の窓だけ進む。GET /api/mccall/company
  registerMcCompany(app, { adminOnly });
  registerMcHoujin(app, { adminOnly });
  registerMcEntity(app, { adminOnly, getOwner: sfOwner });
  registerMcEdinet(app, { adminOnly });
  registerMcRename(app, { adminOnly });
  registerMcRenameFix(app, { adminOnly, me });
  //   リスト管理のかけ先分析タブ（2026-12-01 福井さん）。whoOf＝かけた人のメールを、今日かけるリストの持ち主と同じ所有者の名前にする（リスト外でかけた会社をその人の行にまとめるため）
  registerMcTodayAna(app, { guard, whoOf: async (u) => { const bm = await balesMain(); return (bm && await todayOwnerOf(u, bm)) || (await nameMap()).get(u) || ""; } });
  //   自分のリスト（2026-12-09 福井さん）：本人の担当の会社を、今日かけるリストと同じ所有者の名前（todayOwnerOf）で絞る
  registerMcListOpen(app, { guard, adminOnly, blindAttempts, isAdmin, isMcIntern, nameMap, ownerOf: async (u) => { const bm = await balesMain(); return bm ? { listKey: bm.listKey, col: bm.col, name: await todayOwnerOf(u, bm) } : null; } });
  registerMcFocus(app, { guard, me, isAdmin, getSettings, saveSettings });   // 架電中に意識すること（真ん中の列の上の帯。GET/PUT /api/mccall/focus）
  registerMcPrefs(app, { guard, me, isAdmin });   // リスト管理の表示項目（その人ごと。GET/PUT /api/mccall/ui-prefs/bales-cols）
  registerMcReviews(app, { guard, adminOnly, leadOk, BIZ });   // 口コミ（架電画面 GET /api/mccall/leads/:id/reviews・集める側 /api/mccall/reviews/queue・import）
  registerMcNeoen(app, { guard, leadOk });   // ネオキャリアとの接点（架電画面 GET /api/mccall/leads/:id/neoen）
  registerMcOwnAudit(app, { adminOnly });
  registerMcOwner(app, { adminOnly, me, owners: async () => { const bm = await balesMain(); return bm ? handoverOwners(bm, { all: true }) : new Map(); } });   // GET/POST /api/mccall/owner-one・/undo（管理者だけ。既定は下見）
  registerMcSeize(app, { guard, adminOnly, isAdmin, me });   // メンバー別の残りの架け先・残りの架け先でない会社の没収（2026-12-07 福井さん）
  registerMcFill(app, { adminOnly, guard, isAdmin, me, leadOk, myListIds, sfActor });
  // リサイクルの2週間ルールと復活（2026-12-01 第2段。server/mcrecycle.js）
  const recycle = registerMcRecycle({ app, P, adminOnly, getSettings, saveSettings, whenMonthsSql, me });
  // デイリー目標と朝の通知（2026-12-01 福井さん・第3段）：シフト表の今日の時間から1人ずつの目標を出し、朝9:30に本人とチームへ Chat。中身は server/mcgoal.js
  registerMcGoal(app, { P, gapSql, readSheet: deps.readSheet, jpHolidays: deps.jpHolidays || {}, adminOnly, guard, isAdmin, me,
    people: async () => (await internRoster((await listUsers().catch(() => [])).filter((x) => x && x.email), await loadPeople(true)))
      .map((p) => ({ ...p, row: MCDASH_ROSTER.is.find((r) => r.sf === p.key) || rosterHit(p.name, MCDASH_ROSTER.is) || null })) });
  registerMcIntern(app, { P, guard, adminOnly, isAdmin, me, nameMap });   // インターン生の進捗と、毎月のコンテンツ（/api/mccall/intern/…）。目標は上の mcgoal.js と同じ決まり
  // インテント（2026-11-30 福井さん「ASUMO の URL を使わず、ASUMO の実装を SHOBO に移して」）：採用ページを1社月1回読む巡回と、管理者が様子を見る口
  startIntentSweep();
  app.get("/api/mccall/intent/state", adminOnly(async (req, res) => res.json({ ok: true, ...(await intentState()) })));
  //   1社だけ今すぐ読む（巡回を待たずに確かめたいとき。管理者だけ）。読んだらその会社のリードの印を作り直す
  app.post("/api/mccall/intent/check", adminOnly(async (req, res) => {
    const id = parseInt((req.body || {}).leadId, 10);
    const lead = id > 0 ? (await P().query(`SELECT id, company, seg, info, data, research->'sources' AS sources, research->>'site' AS rsite FROM mc_call_leads WHERE id=$1`, [id])).rows[0] : null;
    if (!lead) return res.status(404).json({ error: "そのリードが見つかりません" });
    const site = siteOfLead(lead), ckey = (lead.seg && lead.seg.ckey) || ckeyOf(lead.company || "");
    if (!ckey || ckey.length < 2) return res.status(400).json({ error: "会社名が短すぎて、ほかのリストの同じ会社と結べません" });
    //   求人媒体（マイナビ）の企業ページは、マイナビの調べ（mc_mynavi）で分かっているときだけ読む
    const mn = (await P().query(`SELECT data->>'url' AS url, data->>'industry' AS industry FROM mc_mynavi WHERE ckey=$1 AND data->>'status' = 'listed'`, [ckey]).catch(() => ({ rows: [] }))).rows[0];
    const mediaUrl = mn && parseMediaUrl(mn.url)?.kind === "マイナビ" ? mn.url : "";
    if (!site && !mediaUrl) return res.status(400).json({ error: "公式サイトもマイナビの企業ページも分かりません（企業調査・マイナビの調べで見つかると読めます）" });
    await ensureIntent();
    const r = site ? await observeCompany({ ckey, name: lead.company, site }) : { ok: false, reason: "公式サイトが分かりません" };
    const ids = [...new Set([id, ...(await P().query(`SELECT id FROM mc_call_leads WHERE seg->>'ckey' = $1 AND dup_of IS NULL`, [ckey])).rows.map((x) => x.id)])];
    const { refreshXd } = await import("./mcxdata.js"); await refreshXd({ leadIds: ids });
    //   マイナビは Crawl-delay 120秒（1社2枚で数分）なので、待たずに裏で読み、読めたらもう一度印を作り直す
    if (mediaUrl) observeMedia({ ckey, name: lead.company, mediaUrl, industry: mn.industry || "" }).then(() => refreshXd({ leadIds: ids })).catch((e) => console.error("[mcintent] 求人媒体（今すぐ読む）", e.message));
    const xd = (await P().query(`SELECT xd FROM mc_call_leads WHERE id=$1`, [id])).rows[0]?.xd || {};
    res.json({ ok: true, site, mediaUrl, media: mediaUrl ? "裏で読み始めました（マイナビは2分あけて読むので、数分で切り口に出ます）" : "", read: r, intent: { band: xd.intent || null, score: xd.intentScore ?? null, triggers: xd.intentTr || [], why: xd.intentWhy || "", talk: xd.intentTalk || "" } });
  }));
  registerMcCutWeb(app, { adminOnly, guard });   // 自動で回すのは管理者が画面で「始める」を押したときだけ
  startCutWeb();
  registerMcAts(app, { adminOnly });   // 利用ATSの推定（切り口タブの管理者パネルで止める・始める）
  startAts();
  registerMcQuality(app, { adminOnly });   // 要確認のリードを「かける」から外すのは、管理者パネルでオンのときだけ
  startQuality();
  //   探した会社（リスト管理の行）を MOCHICALL のリードにする（2026-12-22）。入れ方は handToCall・syncToday と同じ（同じ src_key。重複・禁止は addLeadUnique が確かめる）
  const rowToCall = async ({ tid, lead, hot, data }) => leadRepo.insertUnique(Lead.fromBalesParts({ company: lead.company, phone: lead.phone, person: lead.person, srcKey: lead.src_key, lid: lead.sf_lead_id,
    extra: { hot, assigned_to: lead.assigned_to }, ctxData: data }), tid);
  // リードの移行（全リードから探す・移行申請・渡す）（2026-11-27 福井さん）。中身は server/mctransfer.js
  registerMcTransfer(app, { guard, isAdmin, me, BIZ, PRODUCTS, balesMain, todayOwnerOf, handoverOwners, listIdsFor, nameMap, blindAttempts, mochicaSet, isMcIntern, adminEmails: deps.adminEmails, todayList, fromBales, leadKeys, rowToCall });   // リスト管理の「切り口」タブ（18の切り口・保存した絞り込み）（2026-11-27 福井さん）
  registerMcFlow(app, { adminOnly, guard, isAdmin, me, balesMain, todayOwnerOf });
  registerMcTodayOut(app, { adminOnly, whenHoldSql, balesMain, todayOwnerOf, internRoster, queueShownSql: (t) => queueShownSql(t), queueOutCols: (t) => queueOutColsOf(t), banHitIds: (rows) => banHitIds(rows), sfOwner });
  registerMcTodayMix(app, { adminOnly, me, balesMain, todayOwnerOf, internRoster, nameMap });
  registerMcMedia(app, { adminOnly, guard }); startMediaJob();   // 新卒媒体の掲載（2026-11-30 福井さん）。中身は server/mcmedia.js
  // 見ている人（管理者か・インターンか）。過去の履歴を伏せるリストの決まり（mcblind.js）が読む
  //   person＝管理者が人ごとに「過去の履歴を伏せる」と決めた人（2026-12-09・mcprefs.js）。どのリストでも伏せる
  const viewerOf = async (req) => ({ admin: isAdmin(req), intern: isAdmin(req) ? false : await isMcIntern(me(req)).catch(() => true),
    person: isAdmin(req) ? false : await blindPersonOf(me(req), P()).catch(() => false) });
  registerMcRec(app, { guard, isAdmin, me, viewerOf });   // 過去の架電の録音と文字起こし（2026-11-29 福井さん）。中身は server/mcrec.js   // リードの流れ7段・段4〜6の設定・割り振り（2026-11-29 福井さん）
  // 第5段・第6段（2026-12-01 福井さん）：会社の項目のまとめ・営業時間・担当者の印象・アポの録音の一覧。どれも AI・有料の API を既定では呼ばない
  registerMcFacts(app, { adminOnly });
  registerMcSize(app, { adminOnly }); startSize();   // 従業員数・採用人数の調べ（2026-12-08 福井さん。夜の窓だけ・AI なし）。中身は server/mcsize.js
  registerMcHours(app, { adminOnly, me });
  registerMcImp(app, { guard, isAdmin, me });
  registerMcApoRec(app, { guard, isAdmin, me, nameMap, closers: () => mcClosers(), viewerOf, hearingLines, apoContact: (g) => apoContact(g) });

  // ---- 1日のタイムライン（2026-11-26 福井さん「PC時間分析レポートの1日のタイムラインみたいな表示をレポートに」） ----
  //   その日の記録を時刻のまま返し、画面で「かける→記録」「記録→次のかける（間隔）」を横に並べて描く。
  //   PC の操作は見ていないので、分かるのは MOCHICALL を押した時刻だけ（通話の長さは「かける」から記録までに含まれる）。
  //   管理者は全員分、ほかの人は自分の分だけ。DB を読むだけ（AI・外のサービスは呼ばない）
  app.get("/api/mccall/report/timeline", guard(async (req, res) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(req.query.day || ""));
    const from = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 9 * 3600e3) : jstDayStart();
    const to = new Date(from.getTime() + 86400e3);
    const p = [from, to]; let w = "g.created_at >= $1 AND g.created_at < $2";
    if (!isAdmin(req)) { p.push(me(req)); w += ` AND g.caller=$${p.length}`; }
    const calls = (await P().query(`SELECT lower(g.caller) AS u, g.dialed_at, g.created_at, g.reach, g.outcome FROM mc_call_logs g
      WHERE NOT g.undone AND ${w} ORDER BY g.created_at, g.id LIMIT 5000`, p)).rows;
    const skips = (await P().query(`SELECT lower(g.caller) AS u, g.created_at FROM mc_call_skips g WHERE ${w} ORDER BY g.created_at LIMIT 5000`, p)).rows;
    const names = await nameMap();
    const people = new Map();
    const of = (u) => { if (!people.has(u)) people.set(u, { key: u, label: names.get(u) || u, calls: [], skips: [] }); return people.get(u); };
    // 時刻は数字（ミリ秒）で返す。並べ替えや差を画面で計算しやすいように
    for (const c of calls) of(c.u).calls.push({ d: c.dialed_at ? +new Date(c.dialed_at) : null, t: +new Date(c.created_at), r: c.reach || "", o: c.outcome || "" });
    for (const s of skips) of(s.u).skips.push(+new Date(s.created_at));
    const rows = [...people.values()].sort((a, b) => b.calls.length - a.calls.length);
    res.json({ ok: true, day: new Date(from.getTime() + 9 * 3600e3).toISOString().slice(0, 10), from: +from, gapSec: PACE.gapSec, breakSec: PACE.breakSec, rows });
  }));

  // ---- リードの割り振り・他のリストへ移す（2026-11-17 福井さん。kinbot の利用状況で kincall の
  //      「複数人に分ける／この人たちに割り振る」約830回・「他のリストへ移す」85回/30日 と多く使われていたため） ----
  // かける順番（/queue）は assigned_to が空か自分のものだけ出すので、ここで assigned_to を埋めれば担当ごとに分かれる。
  const leadIdsOf = (b) => (Array.isArray(b && b.leadIds) ? b.leadIds.map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 5000) : []);
  app.get("/api/mccall/lists/:id/leads", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const names = await nameMap();
    const rows = (await P().query(`SELECT id, company, person, hot, attempts, last_outcome, next_at, assigned_to FROM mc_call_leads
      WHERE list_id=$1 AND NOT done AND dup_of IS NULL ORDER BY COALESCE(hot,0) DESC, id LIMIT 3000`, [id])).rows;
    const total = +(await P().query(`SELECT count(*) FROM mc_call_leads WHERE list_id=$1 AND NOT done AND dup_of IS NULL`, [id])).rows[0].count;
    res.json({ ok: true, total, items: rows.map((r) => ({ ...r, outcome: outcomeLabel(r.last_outcome), assigned: r.assigned_to ? names.get(r.assigned_to) || r.assigned_to : "" })) });
  }));
  // 選んだリード（選ばなければ、このリストの終わっていないリード全部）を、選んだ人で均等に分ける。
  // ホットな順に1件ずつ交互に配る（先頭からまとめて配るとホットが1人に偏るため）。だれも選ばなければ担当を外す。
  app.post("/api/mccall/lists/:id/assign", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const l = (await P().query(`SELECT members FROM mc_call_lists WHERE id=$1`, [id])).rows[0];
    if (!l) return res.status(404).json({ error: "リストが見つかりません" });
    const members = cleanEmails(b.members, 100);
    // リストにメンバーが決まっているのに、その外の人に配ると、その人の「かける」にリストが出ず宙に浮く
    if (l.members && l.members.length) {
      const out = members.filter((m) => !l.members.map((x) => String(x).toLowerCase()).includes(m));
      if (out.length) return res.status(400).json({ error: "このリストのメンバーに入っていない人がいます。先に「メンバー」で足してください" });
    }
    const ids = leadIdsOf(b);
    // 条件で割り振る（filters）：kincall の「ソースから配る」「グループから配る」と同じく、条件に合うリードだけを、1人 per 件まで配る。
    //   onlyFree…まだだれにも割り振っていないものだけ。dryRun…配らずに件数だけ返す（画面の「試算」）。
    //   並びは ホット → 最後にかけた日が古い（かけていないものが先）→ 取り込んだ順。kincall の distributeGroupLeads と同じ「古いものから」
    const filters = b.filters && typeof b.filters === "object" ? await withBans(b.filters, [id]) : null;
    const per = Math.max(0, Math.min(5000, parseInt(b.per, 10) || 0));
    if (filters) await refreshSeg(id);
    const p = [id]; const w = ["c.list_id=$1", "NOT c.done", "c.dup_of IS NULL"];
    if (ids.length) { p.push(ids); w.push(`c.id = ANY($${p.length})`); }
    if (filters) w.push(...segWhere(filters, p));
    if (b.onlyFree) w.push("c.assigned_to IS NULL");
    const rows = (await P().query(`SELECT c.id FROM mc_call_leads c WHERE ${w.join(" AND ")}
      ORDER BY ${segOrder(filters || {})}`, p)).rows;
    if (!rows.length) {
      if (b.dryRun) return res.json({ ok: true, dryRun: true, matched: 0, assigned: 0, per: [] });
      return res.status(400).json({ error: filters ? "条件に合うリードがありません。条件をゆるめてください" : "分けるリードがありません（終わったリードは分けません）" });
    }
    const names = await nameMap();
    if (!members.length) {
      if (b.dryRun) return res.json({ ok: true, dryRun: true, matched: rows.length, cleared: rows.length, per: [] });
      const x = await P().query(`UPDATE mc_call_leads SET assigned_to=NULL WHERE id = ANY($1)`, [rows.map((r) => r.id)]);
      return res.json({ ok: true, cleared: x.rowCount, per: [] });
    }
    // ホットな順に1件ずつ交互に配る（先頭からまとめて配るとホットが1人に偏るため）。per があればそこで止める
    const take = per ? rows.slice(0, per * members.length) : rows;
    const buckets = members.map(() => []);
    take.forEach((r, i) => buckets[i % members.length].push(r.id));
    const plan = members.map((m, i) => ({ name: names.get(m) || m, n: buckets[i].length }));
    if (b.dryRun) return res.json({ ok: true, dryRun: true, matched: rows.length, assigned: take.length, per: plan });
    for (let i = 0; i < members.length; i++) if (buckets[i].length) await P().query(`UPDATE mc_call_leads SET assigned_to=$2 WHERE id = ANY($1)`, [buckets[i], members[i]]);
    if (filters) console.log(`[mccall] リスト${id}を条件で割り振り：${take.length}件（条件に合う${rows.length}件）→ ${plan.map((x) => `${x.name}${x.n}`).join("・")} 条件=${JSON.stringify(filters).slice(0, 300)} by ${me(req)}`);
    res.json({ ok: true, matched: rows.length, assigned: take.length, per: plan });
  }));
  // 条件で割り振るときの、軸ごとの件数（残り・そのうちまだ割り振っていない数）。filters を渡すと、その条件で絞った中での件数
  app.post("/api/mccall/lists/:id/segments", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    // pool：このリストではなく、SHOBO のほかのリスト（保管も含む）を数える＝「SHOBO から足す」の候補（2026-11-19）
    const scope = b.pool ? await poolIds(id, b.from) : [id];
    const filled = await refreshSeg(scope);
    const filters = await withBans(b.filters && typeof b.filters === "object" ? b.filters : {}, scope);
    const base = poolBase(!!b.pool);
    // CSV（2026-11-20）：いまの条件と並び順のまま、合うリードを全部（2万件まで）返す。画面で CSV にする
    if (b.csv) {
      const p = [scope]; const w = [...base, ...segWhere(filters, p)];
      const cols = ["origin", "list", "source", "stage", "gyokai", "gyoshu", "pref", "city", "owner", "research", "phone", "competitor", "due", "followup", "lastResult", "decline", "last", "hot", "budget", "renewal", "lost", "newgrad"];
      const rows = (await P().query(`SELECT c.id, c.company, c.person, c.phone, c.attempts, c.next_at, ${LAST_TS} AS last_ts, ${cols.map((k) => `${SEG_DIMS[k].sql} AS "${k}"`).join(", ")},
          array_to_string(${SEG_DIMS.roles.sql}, '・') AS roles, array_to_string(${SEG_DIMS.pains.sql}, '・') AS pains, array_to_string(${SEG_DIMS.segments.sql}, '・') AS segments, array_to_string(${SEG_DIMS.newgradMedia.sql}, '・') AS "newgradMedia"
        FROM mc_call_leads c WHERE ${w.join(" AND ")} ORDER BY ${segOrder(filters)} LIMIT 20000`, p)).rows;
      const names = await nameMap();
      for (const r of rows) if (r.owner && names.has(r.owner)) r.owner = names.get(r.owner);
      return res.json({ ok: true, rows, labels: Object.fromEntries([...cols, "roles", "pains", "segments", "newgradMedia"].map((k) => [k, SEG_DIMS[k].label])) });
    }
    // 軸ごとに「その軸以外の条件」で数える（同じ軸の中で選び足せるように。EC サイトの絞り込みと同じ考え方）。
    //   「どれか」（mode=any）のときは、ほかの軸を足すほど増える向きなので、キーワードと「隠す」だけをかけて数える
    const only = (k) => (filters.mode === "any" ? { q: filters.q, hideDnc: filters.hideDnc, _banned: filters._banned, hideTouched: filters.hideTouched, hideSfTouched: filters.hideSfTouched } : { ...filters, [k]: [] });
    const names = await nameMap();
    const dims = {};
    await Promise.all(Object.entries(SEG_DIMS).map(async ([k, d]) => {
      if (d.poolOnly && !b.pool) return;
      const p = [scope]; const w = [...base, ...segWhere(only(k), p)];
      const vx = d.multi ? `v` : d.sql;
      const from = d.multi ? `mc_call_leads c, LATERAL unnest(COALESCE(NULLIF(${d.sql}, '{}'), ARRAY[${sqlLit(d.none || "不明")}])) AS v` : `mc_call_leads c`;
      const rows = (await P().query(`SELECT ${vx} AS v, count(*) AS n, count(*) FILTER (WHERE c.assigned_to IS NULL) AS free
        FROM ${from} WHERE ${w.join(" AND ")} GROUP BY 1 ORDER BY 2 DESC LIMIT 120`, p)).rows.map((r) => ({ v: r.v, n: +r.n, free: +r.free, ...(d.names && names.has(r.v) ? { label: names.get(r.v) } : {}) }));
      if (d.order) rows.sort((a, c) => (d.order.indexOf(a.v) + 1 || 99) - (d.order.indexOf(c.v) + 1 || 99));
      dims[k] = { label: d.label, items: rows, ...(d.needs ? { needs: d.needs } : {}) };
    }));
    const p = [scope]; const w = [...base, ...segWhere(only("conds"), p)];
    const cr = (await P().query(`SELECT ${Object.entries(SEG_CONDS).map(([k, c]) => `count(*) FILTER (WHERE ${c.sql}) AS ${k}`).join(", ")} FROM mc_call_leads c WHERE ${w.join(" AND ")}`, p)).rows[0];
    const conds = Object.entries(SEG_CONDS).map(([k, c]) => ({ k, label: c.label, n: +cr[k] }));
    const p2 = [scope]; const w2 = [...base, ...segWhere(filters, p2)];
    const t = (await P().query(`SELECT count(*) AS n, count(*) FILTER (WHERE c.assigned_to IS NULL) AS free,
        count(*) FILTER (WHERE c.seg->>'prefBy' = '電話') AS pref_tel FROM mc_call_leads c WHERE ${w2.join(" AND ")}`, p2)).rows[0];
    res.json({ ok: true, filled, matched: +t.n, free: +t.free, prefByTel: +t.pref_tel, banned: filters.hideDnc ? (filters._banned || []).length : null, dims, conds,
      sorts: Object.entries(SEG_SORTS).map(([k, s]) => ({ k, label: s.label })) });
  }));
  // 「SHOBO から足す」の元：このリスト以外の、閉じていない MOCHICA のリスト（保管も含む）。from で絞れる
  async function poolIds(id, from) {
    const want = (Array.isArray(from) ? from : []).map((x) => parseInt(x, 10)).filter((x) => x > 0);
    // 入れ先が MOCHICA なら、キャリミキのリストは元にしない（キャリミキの会社を MOCHICA でかけないため。2026-11-25）
    const rows = (await P().query(`SELECT l.id FROM mc_call_lists l WHERE l.biz=$1 AND NOT l.closed AND l.id <> $2
      AND (COALESCE(l.product,'mochica') <> 'careermixer' OR (SELECT product FROM mc_call_lists WHERE id=$2) = 'careermixer')`, [BIZ, id])).rows.map((r) => r.id);
    return want.length ? rows.filter((x) => want.includes(x)) : rows;
  }
  // 数える・選ぶときの決まり。持ってくるときは、いま架電中（10分以内に開いた）のリードは動かさない
  const poolBase = (pool) => ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL", ...(pool ? ["(c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')"] : [])];

  // SHOBO から足す（2026-11-19 福井さん「SF・BALES・SHOBO からリードを追加できる形式」）：
  //   SHOBO のほかのリスト（BALES から移した保管のリストなど）から、条件に合うリードをこのリストへ移す。
  //   リードは MOCHICA 全体で1件だけ（重複させない決まり）なので、写すのではなく移す。担当は外す。架電の記録はそのまま
  app.post("/api/mccall/lists/:id/from-shobo", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const t = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE id=$1`, [id])).rows[0];
    if (!t || t.closed) return res.status(404).json({ error: "リストが見つからないか、閉じています" });
    const scope = await poolIds(id, b.from);
    if (!scope.length) return res.status(400).json({ error: "持ってくる元のリストがありません" });
    await refreshSeg(scope);
    const lim = Math.max(1, Math.min(20000, parseInt(b.limit, 10) || 300));
    const filters = await withBans(b.filters && typeof b.filters === "object" ? b.filters : {}, scope);
    const p = [scope]; const w = [...poolBase(true), ...segWhere(filters, p)];
    if (b.onlyFree) w.push("c.assigned_to IS NULL");
    const where = w.join(" AND ");
    const matched = +(await P().query(`SELECT count(*) FROM mc_call_leads c WHERE ${where}`, p)).rows[0].count;
    if (b.dryRun) return res.json({ ok: true, dryRun: true, matched, moving: Math.min(matched, lim) });
    if (!matched) return res.status(400).json({ error: "条件に合うリードがありません。条件をゆるめてください" });
    p.push(id); const to = p.length; p.push(lim); const L = p.length;
    const x = await P().query(`UPDATE mc_call_leads SET list_id=$${to}, assigned_to=NULL, locked_by=NULL, locked_at=NULL WHERE id IN (
        SELECT c.id FROM mc_call_leads c WHERE ${where}
          AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$${to} AND d.src=c.src AND d.src_key=c.src_key)
        ORDER BY ${segOrder(filters)} LIMIT $${L})`, p);
    console.log(`[mccall] SHOBO のほかのリストから リスト${id} へ ${x.rowCount}件（条件に合う${matched}件）条件=${JSON.stringify(b.filters || {}).slice(0, 300)} by ${me(req)}`);
    res.json({ ok: true, matched, moved: x.rowCount });
  }));
  // 選んだリードを他の開いているリストへ移す。移し先に同じリードがあるものは二重にしないため移さず、件数を返す。
  // 担当は外す（移し先のメンバーでない人に付いたままだと、だれの順番にも出なくなるため）。過去の架電記録はそのまま残す。
  app.post("/api/mccall/lists/:id/move", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const to = parseInt(b.toListId, 10); const ids = leadIdsOf(b);
    if (!ids.length) return res.status(400).json({ error: "移すリードを選んでください" });
    if (!to || to === id) return res.status(400).json({ error: "移し先のリストを選んでください" });
    const t = (await P().query(`SELECT id, closed, product FROM mc_call_lists WHERE id=$1`, [to])).rows[0];
    if (!t || t.closed) return res.status(400).json({ error: "移し先のリストが見つからないか、閉じています" });
    const fromP = ((await P().query(`SELECT product FROM mc_call_lists WHERE id=$1`, [id])).rows[0] || {}).product;
    if (fromP === "careermixer" && t.product !== "careermixer") return res.status(400).json({ error: "キャリミキのリストの会社は、MOCHICA のリストへは移せません（MOCHICA の架電ではかけない決まりです）。キャリミキのリストへ移してください" });
    const x = await P().query(`UPDATE mc_call_leads c SET list_id=$2, assigned_to=NULL, locked_by=NULL, locked_at=NULL
      WHERE c.list_id=$1 AND c.id = ANY($3) AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$2 AND d.src=c.src AND d.src_key=c.src_key)`, [id, to, ids]);
    res.json({ ok: true, moved: x.rowCount, skipped: ids.length - x.rowCount });
  }));

  // ---- リード管理（2026-11-20 福井さん「リードの種類がそれぞれ今何件あって、誰にどれだけ割り振っているのか分からない。kincall 準拠で」） ----
  //   kincall のリスト管理の「ソース」タブ（ソースごとの件数・担当別・アポ率・メンバーに配る）と「リスト」タブ（人ごとの残り）を MOCHICALL の形にしたもの。
  //   種類＝取り込み元（SF・BALES・SHOBO（CSV）・DOC）× リードソース。式は「条件で割り振る」（SEG_DIMS）と同じものを使う（画面ごとに数が食い違わないように）。
  //   数えるのは閉じていないリストの、終わっていない・重複で止めていないリード。保管のリストはだれの「かける」にも出ないので「保管」として別に数える。
  const T_ORIGIN = SEG_DIMS.origin.sql, T_SOURCE = SEG_DIMS.source.sql;
  // 画面から来た「どの種類か」→ WHERE。"all"／"o:取り込み元"／"s:取り込み元|リードソース" のどれか（いくつでも。どれかに当てはまるもの）。
  //   取り込み元には「|」が入らないので、最初の「|」で分ける（リードソースの側に「|」があっても崩れない）。
  //   全部を対象にするのは "all" をはっきり送ったときだけ。空や読めない指定は「どれにも当てはまらない」にする（うっかり全件を配らないため）
  function scopeWhere(keys, p) {
    const ks = (Array.isArray(keys) ? keys : [keys]).map((k) => String(k || "").slice(0, 200)).filter(Boolean).slice(0, 100);
    if (ks.includes("all")) return "true";
    const ors = [];
    for (const k of ks) {
      if (k.startsWith("o:")) { p.push(k.slice(2)); ors.push(`(${T_ORIGIN}) = $${p.length}`); }
      else if (k.startsWith("s:")) { const i = k.indexOf("|"); if (i < 0) continue; p.push(k.slice(2, i)); const a = p.length; p.push(k.slice(i + 1)); ors.push(`((${T_ORIGIN}) = $${a} AND (${T_SOURCE}) = $${p.length})`); }
    }
    return ors.length ? `(${ors.join(" OR ")})` : "false";
  }
  // 種類の計算（seg）が終わっていないリードを、画面を待たせない範囲で埋める。残りは裏で続ける（同時に2つは走らせない）
  let segFilling = null;
  async function fillSeg(ids) {
    await refreshSeg(ids, { budgetMs: 8000 });
    const pend = +(await P().query(`SELECT count(*) FROM mc_call_leads c WHERE c.list_id = ANY($1) AND NOT c.done AND c.dup_of IS NULL AND (c.seg IS NULL OR COALESCE((c.seg->>'v')::int,0) < $2)`, [ids, SEG_V])).rows[0].count;
    if (pend && !segFilling) segFilling = refreshSeg(ids).catch((e) => console.error("[mccall] 種類の計算を続けられませんでした", e.message)).finally(() => { segFilling = null; });
    return pend;
  }
  app.get("/api/mccall/sources", adminOnly(async (req, res) => {
    const lists = (await P().query(`SELECT id, name, stock, members FROM mc_call_lists WHERE biz=$1 AND NOT closed ORDER BY stock, created_at DESC`, [BIZ])).rows;
    const ids = lists.map((l) => l.id);
    const pending = ids.length ? await fillSeg(ids) : 0;
    const rows = ids.length ? (await P().query(`SELECT ${T_ORIGIN} AS origin, ${T_SOURCE} AS source, c.list_id, lower(COALESCE(c.assigned_to,'')) AS who,
        count(*) AS n,
        count(*) FILTER (WHERE ${LAST_TS} IS NULL) AS untouched,
        count(*) FILTER (WHERE c.next_at IS NULL OR c.next_at <= now()) AS nowc,
        count(*) FILTER (WHERE COALESCE(c.hot,0) >= 3) AS hot3, count(*) FILTER (WHERE COALESCE(c.hot,0) = 2) AS hot2,
        count(*) FILTER (WHERE c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes') AS unlocked
      FROM mc_call_leads c WHERE c.list_id = ANY($1) AND NOT c.done AND c.dup_of IS NULL GROUP BY 1, 2, 3, 4`, [ids])).rows : [];
    const lmap = new Map(lists.map((l) => [l.id, l]));
    const blank = () => ({ n: 0, stock: 0, untouched: 0, free: 0, dist: 0, now: 0, hot: [0, 0, 0], by: {} });
    // n・未架電・今かける・温度・担当別は「かける対象のリスト」の分だけ。保管は stock に件数だけ（配るときは入れるリストを選んで移す）
    const addTo = (o, r, st) => {
      const n = +r.n;
      if (st) { o.stock += n; return; }
      o.n += n; o.untouched += +r.untouched; o.now += +r.nowc;
      o.hot[0] += +r.hot3; o.hot[1] += +r.hot2; o.hot[2] += n - +r.hot3 - +r.hot2;
      if (!r.who) { o.free += n; o.dist += +r.unlocked; }
      o.by[r.who] = (o.by[r.who] || 0) + n;
    };
    const all = { key: "all", ...blank() }; const origins = new Map(), types = new Map(), tl = new Map(), members = new Map();
    for (const r of rows) {
      const l = lmap.get(r.list_id); if (!l) continue; const st = !!l.stock; const k = `${r.origin}|${r.source}`;
      if (!types.has(k)) types.set(k, { key: k, origin: r.origin, source: r.source, ...blank() });
      if (!origins.has(r.origin)) origins.set(r.origin, { key: r.origin, ...blank() });
      addTo(types.get(k), r, st); addTo(origins.get(r.origin), r, st); addTo(all, r, st);
      // 種類 × リスト（保管のリストも。dist は未割り当てで、いま開かれていないもの）
      const lk = `${k}#${l.id}`;
      if (!tl.has(lk)) tl.set(lk, { type: k, id: l.id, name: l.name, stock: st, n: 0, untouched: 0, dist: 0, by: {} });
      const x = tl.get(lk); x.n += +r.n; x.untouched += +r.untouched; if (!r.who) x.dist += +r.unlocked; x.by[r.who] = (x.by[r.who] || 0) + +r.n;
      if (!r.who) continue;
      // 人ごと。保管のリストの担当と、リストのメンバーに入っていない人の担当は、その人の「かける」に出ないので別に数えて知らせる
      if (!members.has(r.who)) members.set(r.who, { email: r.who, n: 0, now: 0, untouched: 0, stock: 0, hidden: 0, byType: {} });
      const m = members.get(r.who);
      if (st) { m.stock += +r.n; continue; }
      m.n += +r.n; m.now += +r.nowc; m.untouched += +r.untouched; m.byType[k] = (m.byType[k] || 0) + +r.n;
      const mem = (l.members || []).map((e) => String(e).toLowerCase());
      if (mem.length && !mem.includes(r.who)) m.hidden += +r.n;
    }
    // アポ率（直近3か月。MOCHICALL で記録した架電だけ）：種類・取り込み元・全体ごとに、人ごと・月ごとも。リストごとは「種類#リスト」
    const nowJ = jstShift();
    const months = [2, 1, 0].map((k) => { const d = new Date(Date.UTC(nowJ.getUTCFullYear(), nowJ.getUTCMonth() - k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; });
    const since = new Date(Date.UTC(+months[0].slice(0, 4), +months[0].slice(5) - 1, 1) - 9 * 3600e3);
    const lr = (await P().query(`SELECT ${T_ORIGIN} AS origin, ${T_SOURCE} AS source, g.list_id, lower(COALESCE(g.caller,'')) AS caller,
        to_char(g.created_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM') AS ym, count(*) AS calls, count(*) FILTER (WHERE g.outcome='apo') AS apos
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id
      WHERE NOT g.undone AND g.biz=$1 AND g.created_at >= $2 GROUP BY 1, 2, 3, 4, 5`, [BIZ, since])).rows;
    const mk = () => ({ calls: 0, apos: 0, m: {}, mem: {} });
    const add = (o, r) => {
      const c = +r.calls, a = +r.apos; o.calls += c; o.apos += a;
      const x = o.m[r.ym] || (o.m[r.ym] = { calls: 0, apos: 0 }); x.calls += c; x.apos += a;
      if (r.caller) { const y = o.mem[r.caller] || (o.mem[r.caller] = { calls: 0, apos: 0 }); y.calls += c; y.apos += a; }
    };
    const R = { months, byType: {}, byOrigin: {}, all: mk(), byList: {} };
    for (const r of lr) {
      const k = `${r.origin}|${r.source}`;
      add(R.byType[k] || (R.byType[k] = mk()), r); add(R.byOrigin[r.origin] || (R.byOrigin[r.origin] = mk()), r); add(R.all, r);
      const b = R.byList[`${k}#${r.list_id}`] || (R.byList[`${k}#${r.list_id}`] = { calls: 0, apos: 0 }); b.calls += +r.calls; b.apos += +r.apos;
    }
    const names = await nameMap(); const nm = {};
    for (const e of new Set([...members.keys(), ...lr.map((r) => r.caller)])) if (e) nm[e] = names.get(e) || e;
    const ORD = SEG_DIMS.origin.order; const oi = (k) => { const i = ORD.indexOf(k); return i < 0 ? 99 : i; };
    res.json({ ok: true, pending, all, names: nm, rates: R,
      origins: [...origins.values()].sort((a, b) => oi(a.key) - oi(b.key)),
      types: [...types.values()].sort((a, b) => (b.n + b.stock) - (a.n + a.stock)),
      typeLists: [...tl.values()].sort((a, b) => b.n - a.n),
      members: [...members.values()].sort((a, b) => b.n - a.n),
      lists: lists.map((l) => ({ id: l.id, name: l.name, stock: !!l.stock, members: (l.members || []).map((e) => String(e).toLowerCase()) })) });
  }));
  // 種類から配る・足す（kincall の「ソースからメンバーに配る」と同じ考え方。先に dryRun で配分を見せてから配る）。
  //   from：'' は未割り当てのもの、メールならその人の担当分。n 件まで。
  //   mode：equal（均等）／rate（この種類での直近60日のアポ率に応じて。20コール未満の人は平均扱い・アポ率0でも平均の3割は配る＝kincall と同じ重み）。
  //   toList なし：かける対象のリスト（保管でない）のリードの担当を書き換えるだけ（リストは動かさない＝kincall と同じ）。
  //   toList あり：pool='stock'（既定）は保管のリストから、pool='any' は保管も含むほかのリストの未割り当てから、そのリストへ移して担当を付ける。
  //     だれも選ばなければ担当なしで移す（「リードを足す」から種類を選んで足すとき）。
  //   リストにメンバーが決まっているときは、その外の人には配らない（配ってもその人の「かける」に出ないため。配れなかった分は試算で見せる）。
  //   いま架電中（10分以内に開いた）のリードは動かさない。並びは ホット → 最後にかけた日が古い順（条件で割り振る と同じ）
  app.post("/api/mccall/sources/distribute", adminOnly(async (req, res) => {
    const b = req.body || {};
    const members = cleanEmails(b.members, 100);
    const n = Math.max(0, Math.min(5000, parseInt(b.n, 10) || 0));
    const mode = b.mode === "rate" ? "rate" : "equal";
    const from = String(b.from || "").toLowerCase().trim();
    const toList = parseInt(b.toList, 10) || 0, onlyList = parseInt(b.list, 10) || 0;
    if (!n) return res.status(400).json({ error: "配る件数を入れてください" });
    if (!toList && !members.length) return res.status(400).json({ error: "配る人を選んでください" });
    const lists = (await P().query(`SELECT id, name, stock, members, product FROM mc_call_lists WHERE biz=$1 AND NOT closed`, [BIZ])).rows;
    const lmap = new Map(lists.map((l) => [l.id, l]));
    const dest = toList ? lmap.get(toList) : null;
    if (toList && !dest) return res.status(400).json({ error: "入れるリストが見つからないか、閉じています" });
    if (dest && dest.stock) return res.status(400).json({ error: "保管のリストには入れられません。かける対象のリストを選んでください" });
    let src = lists.filter((l) => (toList ? l.id !== toList && (from || b.pool === "any" || l.stock) : !l.stock)).map((l) => l.id);
    // 入れ先が MOCHICA のリストなら、キャリミキのリストからは持ってこない（2026-11-25）
    if (dest && dest.product !== "careermixer") src = src.filter((x) => (lmap.get(x) || {}).product !== "careermixer");
    if (onlyList) src = src.filter((x) => x === onlyList);
    if (!src.length) return res.status(400).json({ error: toList ? "持ってくる元のリストがありません（保管のリストが無いときは「ほかのリストの未割り当て」を選んでください）" : "配れるリードのあるリストがありません" });
    await refreshSeg(src, { budgetMs: 8000 });
    const p = [src];
    const w = ["c.list_id = ANY($1::int[])", "NOT c.done", "c.dup_of IS NULL", "(c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')", scopeWhere(b.keys, p)];
    if (from) { p.push(from); w.push(`lower(COALESCE(c.assigned_to,'')) = $${p.length}`); } else w.push("c.assigned_to IS NULL");
    if (toList) { p.push(toList); w.push(`NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$${p.length} AND d.src=c.src AND d.src_key=c.src_key)`); }
    const where = w.join(" AND ");
    const available = +(await P().query(`SELECT count(*) FROM mc_call_leads c WHERE ${where}`, p)).rows[0].count;
    // 候補は多めに読む（リストのメンバーの決まりで配れない人がいると、先頭の n 件だけでは足りないため）
    const cp = [...p, Math.min(20000, n * 4 + 200)];
    const raw = (await P().query(`SELECT c.id, c.list_id, c.src, c.src_key FROM mc_call_leads c WHERE ${where}
      ORDER BY ${fuOverSql("c")} DESC, COALESCE(c.hot,0) DESC, ${LAST_TS} NULLS FIRST, c.id LIMIT $${cp.length}`, cp)).rows;   // 追いかけの超過を先に配る（2026-11-30）
    // 移すときは、同じ元（src・src_key）のリードを2件同じリストへ入れない（入れると表の決まりで全部が失敗する）
    const seen = new Set(); const cands = toList ? raw.filter((c) => { const k = `${c.src}|${c.src_key}`; if (seen.has(k)) return false; seen.add(k); return true; }) : raw;
    // この種類での人ごとのアポ率（直近60日）
    const rp = [BIZ, members.length ? members : ["-"]];
    const rs = (await P().query(`SELECT lower(g.caller) AS caller, count(*) AS calls, count(*) FILTER (WHERE g.outcome='apo') AS apos
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id
      WHERE NOT g.undone AND g.biz=$1 AND lower(g.caller) = ANY($2::text[]) AND g.created_at > now() - interval '60 days' AND ${scopeWhere(b.keys, rp)} GROUP BY 1`, rp)).rows;
    const rates = Object.fromEntries(rs.map((r) => [r.caller, { calls: +r.calls, apos: +r.apos, rate: +r.calls ? +r.apos / +r.calls : 0 }]));
    let weights = members.map(() => 1);
    if (mode === "rate") {
      const rv = members.map((e) => (rates[e] && rates[e].calls >= 20 ? rates[e].rate : null));
      const known = rv.filter((x) => x != null); const avg = known.length ? known.reduce((a, x) => a + x, 0) / known.length : 0;
      weights = rv.map((x) => Math.max(avg * 0.3, x == null ? avg : x) || 1);
    }
    const total = Math.min(n, cands.length);
    const sumW = weights.reduce((a, x) => a + x, 0) || 1;
    const quota = weights.map((x) => Math.floor((total * x) / sumW));
    let rest = total - quota.reduce((a, x) => a + x, 0);
    const order = weights.map((x, i) => [x, i]).sort((a, c) => c[0] - a[0]).map((x) => x[1]);
    for (let k = 0; rest > 0 && order.length; k++, rest--) quota[order[k % order.length]]++;
    const okFor = (c, e) => { const l = lmap.get(toList || c.list_id); const mem = ((l && l.members) || []).map((x) => String(x).toLowerCase()); return !mem.length || mem.includes(e); };
    const got = members.map(() => []); const none = [];
    const left = (i) => quota[i] - got[i].length;
    if (members.length) {
      // 残りの枠の割合がいちばん大きい人へ1件ずつ（同じなら順番に）。ホットが1人に偏らず、メンバー外のリストのリードは配れる人へ回る
      let rr = 0; const wait = [];
      for (const c of cands) {
        if (members.every((_, i) => left(i) <= 0)) break;
        let best = -1, bestR = -1;
        for (let j = 0; j < members.length; j++) {
          const i = (rr + j) % members.length;
          if (left(i) <= 0 || !okFor(c, members[i])) continue;
          const ratio = left(i) / (quota[i] || 1); if (ratio > bestR) { best = i; bestR = ratio; }
        }
        if (best < 0) { if (wait.length < 500 && members.some((e) => okFor(c, e))) wait.push(c); continue; }
        got[best].push(c); rr = (best + 1) % members.length;
      }
      // 入れ替え：枠がいっぱいの人しか受け取れないリード（メンバー限定のリスト）があり、ほかの人の枠が残っているときは、
      //   いっぱいの人が持っている「だれでも受け取れるリード」を枠の残っている人へ回し、空いたところに入れる（配り残しを減らす）
      for (const c of wait) {
        const free = members.map((_, i) => i).filter((i) => left(i) > 0); if (!free.length) break;
        let moved = false;
        for (let i = 0; i < members.length && !moved; i++) {
          if (!okFor(c, members[i])) continue;
          for (const j of free) {
            const k = got[i].findIndex((x) => okFor(x, members[j])); if (k < 0) continue;
            got[j].push(got[i].splice(k, 1)[0]); got[i].push(c); moved = true; break;
          }
        }
      }
    } else for (const c of cands.slice(0, total)) none.push(c.id);
    const names = await nameMap();
    for (let i = 0; i < got.length; i++) got[i] = got[i].map((c) => c.id);
    const plan = members.map((e, i) => ({ email: e, name: names.get(e) || e, n: got[i].length, want: quota[i],
      rate: rates[e] ? Math.round(rates[e].rate * 1000) / 10 : null, calls: rates[e] ? rates[e].calls : 0, apos: rates[e] ? rates[e].apos : 0 }));
    const assigned = plan.reduce((a, x) => a + x.n, 0) + none.length;
    if (b.dryRun) return res.json({ ok: true, dryRun: true, available, total: assigned, plan, unassigned: none.length, toList: dest ? dest.name : "" });
    if (!assigned) return res.status(400).json({ error: "配れるリードがありません。種類・どこから・入れるリストを見直してください" });
    // 試算のあとに、ほかの人が開いた・配ったリードは動かさない（同じ条件をもう一度付けて書き換える）
    const upd = async (ids, who) => {
      if (!ids.length) return 0;
      // 元のリスト（保管に移された・閉じたリストのものは外す）と種類も、もう一度確かめる
      const q = [ids, who, from, src]; let set = "assigned_to=$2"; let more = ` AND c.list_id = ANY($4::int[]) AND ${scopeWhere(b.keys, q)}`;
      if (toList) { q.push(toList); const t = q.length; set += `, list_id=$${t}, locked_by=NULL, locked_at=NULL`; more += ` AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id=$${t} AND d.src=c.src AND d.src_key=c.src_key)`; }
      const x = await P().query(`UPDATE mc_call_leads c SET ${set} WHERE c.id = ANY($1::int[]) AND NOT c.done AND c.dup_of IS NULL AND lower(COALESCE(c.assigned_to,'')) = $3
        AND (c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')${more}`, q);
      return x.rowCount;
    };
    let done = 0;
    for (let i = 0; i < members.length; i++) { plan[i].done = await upd(got[i], members[i]); done += plan[i].done; }
    const loose = await upd(none, null); done += loose;
    console.log(`[mccall] 種類から配る：${done}件（${mode === "rate" ? "アポ率" : "均等"}・元：${from || (toList ? (b.pool === "any" ? "ほかのリストの未割り当て" : "保管") : "未割り当て")}${dest ? `・入れるリスト「${dest.name}」` : ""}）種類=${JSON.stringify(b.keys || []).slice(0, 200)} → ${[...plan.map((x) => `${x.name}${x.done}`), loose ? `担当なし${loose}` : ""].filter(Boolean).join("・")} by ${me(req)}`);
    res.json({ ok: true, done, plan, unassigned: loose, available, toList: dest ? dest.name : "" });
  }));

  // Bales のリストから写す（同じリードがほかの開いている MOCHICA のリストにあれば入れない＝二重にかけない）
  app.post("/api/mccall/lists/:id/from-bales", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const key = String(b.listKey || ""); if (!key) return res.status(400).json({ error: "Bales のリストを選んでください" });
    const l = (await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [key])).rows[0];
    if (!l) return res.status(404).json({ error: "Bales のリストが見つかりません。リスト（Bales Cloud）で取り込み直してください" });
    const HW = { hot: "AND hot >= 3", "warm+": "AND hot >= 2" }; const lim = Math.min(Math.max(parseInt(b.limit, 10) || 300, 1), 5000);
    const rows = (await P().query(`SELECT row_key, data, hot, sf->'lead'->>'id' AS lid FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 ${HW[b.hot] || ""}
      AND NOT EXISTS (SELECT 1 FROM mc_call_leads c JOIN mc_call_lists x ON x.id=c.list_id WHERE NOT x.closed AND NOT c.done AND ${leadOfRow("c", "mochica_bales_rows")})
      ORDER BY COALESCE(hot,0) DESC, seq LIMIT $3`, [key, l.run_at, lim])).rows;
    await banListOrStop();
    let added = 0, banned = 0, dup = 0, bad = 0, nokey = 0; const ex = dupSamples();
    for (const r of rows) {
      const f = fromBales(r.data || {});
      const c = balesCarry(r.data || {});
      const lead = Lead.fromBalesRow(r, { listKey: key, carry: c, nextWhy: balesNextWhy(c) });   // 取り出し方・鍵・cols は server/mcmodel_lead.js
      if (approachBanHitSync(lead.banArgs)) { banned++; continue; }
      const x = await leadRepo.insertUnique(lead, id);
      if (x.added) { added++; if (x.nokey) nokey++; } else if (x.banned) banned++; else if (x.bad) bad++; else { dup++; ex.push(f.company, x.dup); }
    }
    mynaviEnqueue(rows.map((r) => fromBales(r.data || {}).company)).catch((e) => console.error("[mccall] マイナビの調べを始められませんでした", e.message));
    res.json({ ok: true, added, banned, dup, bad, nokey, skipped: dup, examples: ex.list });
  }));

  // ===== SHOWIN のリスト管理から、選んだリードをメンバーに割り振る（2026-11-23 田中さん「各メンバーに割り振る機能を kincall みたいに」）=====
  //   割り振り先は MOCHICALL のかけるリスト（その人がかける）。すでにどこかの開いているリストにあるリードは、そのまま担当だけ付け替える。
  //   入れる・付け替えるときもアプローチ禁止は必ずはじく（addLeadUnique）。入れる候補：開いている（保管でない）リストと、そのメンバー
  app.get("/api/mccall/assign-targets", adminOnly(async (req, res) => {
    const names = await nameMap(); const users = await listUsers().catch(() => []);
    const intern = new Set(users.filter((u) => u && (u.mcIntern || u.mc_intern)).map((u) => String(u.email).toLowerCase()));
    const ls = (await P().query(`SELECT id, name, members FROM mc_call_lists WHERE NOT closed AND NOT COALESCE(stock,false) ORDER BY created_at DESC`)).rows;
    res.json({ ok: true, lists: ls.map((l) => ({ id: l.id, name: l.name, members: (l.members || []).map((e) => ({ email: e, name: names.get(String(e).toLowerCase()) || e, intern: intern.has(String(e).toLowerCase()) })) })) });
  }));
  app.post("/api/mccall/from-bales-assign", adminOnly(async (req, res) => {
    const b = req.body || {}; const id = parseInt(b.listId, 10); const key = String(b.listKey || "");
    const members = (Array.isArray(b.members) ? b.members : []).map((x) => String(x).toLowerCase()).filter(Boolean).slice(0, 50);
    const rowKeys = (Array.isArray(b.rowKeys) ? b.rowKeys : []).map(String).slice(0, 5000);
    if (!id || !key || !rowKeys.length || !members.length) return res.status(400).json({ error: "リード・入れるリスト・割り振る人を選んでください" });
    const lst = (await P().query(`SELECT id, name, members FROM mc_call_lists WHERE id=$1 AND NOT closed`, [id])).rows[0]; if (!lst) return res.status(404).json({ error: "入れるリストが見つかりません（閉じている・消えた）" });
    // 割り振った人がリストのメンバーでなければ足す（メンバーでないと、その人の「かける」にリストが出ないため）
    { const cur = (lst.members || []).map((x) => String(x).toLowerCase()); const add = members.filter((m) => !cur.includes(m));
      if (add.length) await P().query(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [id, [...cur, ...add].slice(0, 200)]); }
    const l = (await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [key])).rows[0]; if (!l) return res.status(404).json({ error: "SHOWIN のリストが見つかりません" });
    // ホットな順に1件ずつ交互に配る（偏らないように。MOCHICALL の「複数人に分ける」と同じ配り方）
    const rows = (await P().query(`SELECT row_key, data, hot, sf->'lead'->>'id' AS lid FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 AND row_key = ANY($3::text[]) ORDER BY COALESCE(hot,0) DESC, seq`, [key, l.run_at, rowKeys])).rows;
    await banListOrStop();
    const names = await nameMap(); const per = new Map(members.map((m) => [m, 0])); const done = [];
    let added = 0, moved = 0, banned = 0, dup = 0, bad = 0, i = 0;
    for (const r of rows) {
      const who = members[i % members.length]; const f = fromBales(r.data || {}); const sk = `${key}|${r.row_key}`;
      if (approachBanHitSync({ company: f.company, phone: f.phone, leadId: r.lid })) { banned++; continue; }
      // すでに開いているリストにあれば担当だけ付け替える（かけている最中のものは動かさない）
      const up = await P().query(`UPDATE mc_call_leads c SET assigned_to=$2 FROM mc_call_lists x WHERE x.id=c.list_id AND NOT x.closed AND c.src='bales' AND c.src_key=$1 AND NOT c.done AND c.dup_of IS NULL
        AND (c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')`, [sk, who]);
      if (up.rowCount) { moved++; per.set(who, per.get(who) + 1); done.push({ k: r.row_key, who }); i++; continue; }
      const c = balesCarry(r.data || {});
      const x = await leadRepo.insertUnique(Lead.fromBalesRow(r, { listKey: key, carry: c, nextWhy: balesNextWhy(c), assignedTo: who }), id);
      if (x.added) { added++; per.set(who, per.get(who) + 1); done.push({ k: r.row_key, who }); i++; } else if (x.banned) banned++; else if (x.bad) bad++; else dup++;
    }
    console.log(`[mccall] SHOWIN から割り振り：${added + moved}件（新しく入れた ${added}・付け替え ${moved}・禁止 ${banned}・重複 ${dup}）→「${lst.name}」`);
    res.json({ ok: true, list: lst.name, added, moved, banned, dup, bad, per: members.map((m) => ({ email: m, name: names.get(m) || m, n: per.get(m) })), done: done.map((d) => ({ ...d, name: names.get(d.who) || d.who })) });
  }));

  // CSV から足す（2026-11-18 福井さん「架電リストをcsvからアップロードできるように」）。
  //   CSV はブラウザで読んで、行ごとに { company, phone, person, sfLeadId, extra } にして送ってくる。
  //   同じ電話番号（無ければ会社名）が、ほかの開いている MOCHICA のリストでまだ終わっていなければ入れない＝二重にかけない。
  //   SF のリードIDが無い行は架電結果を SF に書けない（nolead）ので、件数を返して画面で知らせる（ルール5）。
  app.post("/api/mccall/lists/:id/from-csv", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const l = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE id=$1`, [id])).rows[0];
    if (!l || l.closed) return res.status(404).json({ error: "リストが見つからないか、閉じています" });
    const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 5000);
    if (!rows.length) return res.status(400).json({ error: "CSV に読める行がありません" });
    await banListOrStop();
    const fill = await csvFillFromSf(req, rows);
    let added = 0, banned = 0, dup = 0, bad = 0, nolead = 0, nokey = 0, nophone = 0; const companies = []; const ex = dupSamples(); const newIds = [];
    for (const r of rows) {
      const lead = Lead.fromCsv(r);   // 長さ・タグの落とし方・取り込みの鍵は server/mcmodel_lead.js
      const company = lead.company.raw;
      if (lead.isBad) { bad++; continue; }
      if (r._sfBan) { banned++; continue; }
      if (approachBanHitSync(lead.banArgs)) { banned++; continue; }
      const x = await leadRepo.insertUnique(lead, id);
      if (x.banned) { banned++; continue; }
      if (x.bad) { bad++; continue; }
      if (!x.added) { dup++; ex.push(company, x.dup); continue; }
      added++; if (!lead.sfLink.leadId) nolead++; if (x.nokey) nokey++; if (digits(lead.rawPhone).length < 9) nophone++; companies.push(company); newIds.push(x.id);
    }
    mynaviEnqueue(companies).catch((e) => console.error("[mccall] マイナビの調べを始められませんでした", e.message));
    // MQL の印（SF のリードが分かっているものは SF の項目も読む）。立ち上げが有効なら SF に無いリードを SF に立ち上げる（2026-11-23）
    sfActor(req).then((o) => afterImport(o, newIds, "CSV の取り込み")).catch(() => {});
    console.log(`[mccall] CSV から リスト${id} へ ${added}件（SFで電話を補った${fill.phone}・リードIDを補った${fill.lead}・電話なし${nophone}${fill.error ? `・SFエラー ${fill.error}` : ""}）by ${me(req)}`);
    res.json({ ok: true, added, banned, dup, bad, nolead, nokey, nophone, sfPhone: fill.phone, sfLead: fill.lead, sfError: fill.error || null, examples: ex.list });
  }));

  // CSV の電話番号が空の行は SF から補う（2026-11-20 福井さん「電話番号の無いリードリストを MOCHICALL で架けられるように」）。
  //   リードID（列、または詳細に入っている SF の URL の 00Q…）→ Lead.Phone。無ければ商談ID（006…）→ 取引先の電話。
  //   それも無ければ会社名が完全に同じ SF のリード（MOCHICA のものを優先）→ 取引先 の順で探す。
  //   MOCHICA のリードが会社名で1件だけ当たったら、そのリードIDも入れる（架電結果を SF に書けるように）。
  //   SF は読むだけ。SF に届かなかったときは error を返して画面で知らせる（ルール5）
  async function csvFillFromSf(req, rows) {
    const out = { phone: 0, lead: 0, error: "" };
    const idIn = (s, re) => { const m = String(s || "").match(re); return m ? m[0].slice(0, 18) : null; };
    const need = [];
    for (const r of rows) {
      if (digits(r.phone).length >= 9) continue;
      const ex = r.extra && typeof r.extra === "object" ? Object.values(r.extra).join(" ") : "";
      if (!/^00Q[0-9A-Za-z]{12,15}$/.test(String(r.sfLeadId || "").trim())) { const l = idIn(ex, /00Q[0-9A-Za-z]{12,15}/); if (l) { r.sfLeadId = l; out.lead++; } }
      r._opp = idIn(ex, /006[0-9A-Za-z]{12,15}/);
      need.push(r);
    }
    if (!need.length) return out;
    const q = (v) => `'${String(v).slice(0, 200).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    const chunks = (a, n = 100) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
    const coVariants = (c) => { const s = String(c || "").trim(); const t = s.replace(/[（(][^）)]*[）)]/g, "").trim(); return [...new Set([s, t].filter(Boolean))]; };
    try {
      const owner = await sfActor(req);
      const all = async (soql) => (await sfQueryAll(owner, soql, 2000)) || [];
      // 1) リードID
      const lids = [...new Set(need.map((r) => r.sfLeadId).filter(Boolean))];
      const byLead = new Map();
      for (const c of chunks(lids)) for (const l of await all(`SELECT Id, Phone, MobilePhone, Ban_Type__c FROM Lead WHERE Id IN (${c.map(q).join(",")})`)) byLead.set(String(l.Id).slice(0, 15), l);
      // 2) 商談ID → 取引先
      const opps = [...new Set(need.map((r) => r._opp).filter(Boolean))];
      const byOpp = new Map();
      for (const c of chunks(opps)) for (const o of await all(`SELECT Id, Account.Phone FROM Opportunity WHERE Id IN (${c.map(q).join(",")})`)) byOpp.set(String(o.Id).slice(0, 15), o.Account && o.Account.Phone);
      // 3) 会社名（完全一致）
      const names = [...new Set(need.flatMap((r) => coVariants(r.company)))];
      const leadByCo = new Map(), accByCo = new Map();
      for (const c of chunks(names)) {
        for (const l of await all(`SELECT Id, Company, Phone, MobilePhone, IsConverted, RecordType.Name, Ban_Type__c FROM Lead WHERE Company IN (${c.map(q).join(",")}) AND (Phone != null OR MobilePhone != null) ORDER BY LastActivityDate DESC NULLS LAST`)) {
          const k = String(l.Company).trim(); if (!leadByCo.has(k)) leadByCo.set(k, []); leadByCo.get(k).push(l);
        }
        for (const a of await all(`SELECT Name, Phone FROM Account WHERE Name IN (${c.map(q).join(",")}) AND Phone != null`)) { const k = String(a.Name).trim(); if (!accByCo.has(k)) accByCo.set(k, a.Phone); }
      }
      for (const r of need) {
        const L = r.sfLeadId && byLead.get(String(r.sfLeadId).slice(0, 15));
        if (L && L.Ban_Type__c) { r._sfBan = true; continue; }
        let ph = L ? (L.Phone || L.MobilePhone) : "";
        if (!ph && r._opp) ph = byOpp.get(r._opp.slice(0, 15)) || "";
        if (!ph) for (const v of coVariants(r.company)) {
          const ls = leadByCo.get(v) || [];
          const mc = ls.filter((l) => l.RecordType && l.RecordType.Name === "Mochica（リード）" && !l.IsConverted);
          if (mc.some((l) => l.Ban_Type__c)) { r._sfBan = true; break; }
          const pick = mc[0] || ls[0];
          if (pick) { ph = pick.Phone || pick.MobilePhone; if (!r.sfLeadId && mc.length === 1) { r.sfLeadId = String(mc[0].Id).slice(0, 18); out.lead++; } break; }
          if (accByCo.get(v)) { ph = accByCo.get(v); break; }
        }
        if (ph) { r.phone = String(ph).slice(0, 40); out.phone++; r.extra = { ...(r.extra || {}), 電話の出どころ: "SF から補った" }; }
      }
    } catch (e) {
      out.error = String(e && e.message || e).slice(0, 200);
      console.error("[mccall] CSV の電話を SF から補えませんでした", out.error);
    }
    return out;
  }

  // ---- SF から足す（2026-11-19 福井さん「リードソースに SF も。SF・BALES・SHOBO からリードを追加できる形式」） ----
  //   SF の MOCHICA のリード（コンバート前）を、ステータス・リードソース・失注の有無・最後の活動からの日数・会社名で絞って足す。
  //   重複させない決まり（電話・会社名・メールのどれかが同じなら同じリード）とアプローチ禁止はほかの取り込みと同じ。
  //   SF は読むだけ（書き換えない）。架電の結果は今までどおり sf_lead_id のリードへ活動として書く
  app.get("/api/mccall/sf/options", adminOnly(async (req, res) => {
    const owner = await sfActor(req);
    const base = sfLeadWhere({});
    const agg = async (f) => ((await sfQuery(owner, `SELECT ${f}, COUNT(Id) n FROM Lead WHERE ${base} GROUP BY ${f} ORDER BY COUNT(Id) DESC LIMIT 200`)).records || [])
      .map((r) => ({ v: r[f] == null || r[f] === "" ? "（なし）" : String(r[f]), n: +r.n || 0 }));
    const [status, source] = await Promise.all([agg("Status"), agg("LeadSource")]);
    res.json({ ok: true, status, source, total: status.reduce((a, x) => a + x.n, 0) });
  }));
  app.post("/api/mccall/lists/:id/from-sf", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const l = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE id=$1`, [id])).rows[0];
    if (!l || l.closed) return res.status(404).json({ error: "リストが見つからないか、閉じています" });
    const owner = await sfActor(req);
    const where = sfLeadWhere(b.filters || {});
    const total = +((await sfQuery(owner, `SELECT COUNT() FROM Lead WHERE ${where}`)).totalSize || 0);
    const lim = Math.max(1, Math.min(5000, parseInt(b.limit, 10) || 300));
    if (b.dryRun) return res.json({ ok: true, dryRun: true, total, taking: Math.min(total, lim) });
    if (!total) return res.status(400).json({ error: "条件に合う SF のリードがありません。条件をゆるめてください" });
    // 最後の活動が古いものから（kincall の「最後にかけた日が古い順」と同じ考え方）
    const recs = await sfQueryAll(owner, `SELECT ${SF_LEAD_FIELDS.join(", ")} FROM Lead WHERE ${where} ORDER BY LastActivityDate ASC NULLS FIRST, CreatedDate DESC LIMIT ${lim}`, lim);
    await banListOrStop();
    let added = 0, banned = 0, dup = 0, bad = 0, nokey = 0; const ex = dupSamples(); const companies = []; const newIds = [];
    for (const rec of recs) {
      const r = sfLeadRow(rec, judgeHot);
      if (r.ban || approachBanHitSync({ company: r.company, phone: r.phone, leadId: r.sf_lead_id })) { banned++; continue; }
      if (!r.company && digits(r.phone).length < 9) { bad++; continue; }
      const x = await leadRepo.insertUnique(Lead.fromSfRow(r, rec), id);   // cols・鍵は server/mcmodel_lead.js
      if (x.added) { added++; if (x.nokey) nokey++; companies.push(r.company); newIds.push(x.id); } else if (x.banned) banned++; else if (x.bad) bad++; else { dup++; ex.push(r.company, x.dup); }
    }
    mynaviEnqueue(companies).catch((e) => console.error("[mccall] マイナビの調べを始められませんでした", e.message));
    // MQL の判定に使う SF の項目（オプトアウト・電話の除外など）を、足したリードの分だけ読む（2026-11-23）
    afterImport(owner, newIds, "SF から足す").catch(() => {});
    console.log(`[mccall] SF から リスト${id} へ ${added}件（読んだ${recs.length}・重複${dup}・禁止${banned}）条件=${JSON.stringify(b.filters || {}).slice(0, 300)} by ${me(req)}`);
    res.json({ ok: true, total, read: recs.length, added, banned, dup, bad, nokey, examples: ex.list });
  }));

  // ---- 顧客リストを CS のかけ先に入れる（2026-12-01 福井さん「CS のかけ先に顧客リストを架けられるように」） ----
  //   ・入れ先：リスト「CS：顧客リスト」（無ければ作る）。かける人＝メンバー管理で MOCHICA の役割が CS の人（前から入っている人は外さない）
  //   ・選び方：顧客リストの画面で、SF と CSV の両方にある会社・SF だけの会社（今の有効ユーザー）・CSV だけの会社から、管理者が選ぶ
  //     （顧客リストがまだ正確でないので、まとめて入れずに1社ずつ外せるように）
  //   ・新規営業のリードとは別に持つ（src='cust'）。同じ会社が昔のリードとして MOCHICALL にいても入れる（重複の鍵には登録しない＝新規営業の取り込みを邪魔しない）
  //   ・SF にはリードを作らない（立ち上げ・自動の結びつけの対象から外す）。活動は取引先に書く（sfWrite）。アポは山田・山下の空いているほうへ（afterApo）
  //   ・アプローチ禁止の会社は入れない（「かける」でも毎回はじく）。電話は SF の取引先 → 無ければ MOCHICALL にいる同じ会社のリードの番号を使う
  //   ・入れたリードの企業調査は、今までのリードと同じく「かける」に出たときに無料の検索でする（AI・有料の API は増やさない）
  const CS_LIST = "CS：顧客リスト";
  async function csMembers() {
    const ms = await listMembers().catch(() => []);
    return ms.filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA") && memberRolesFor(m, "MOCHICA").includes("cs"))
      .map((m) => ({ email: String(m.email).toLowerCase(), name: m.name || m.email }));
  }
  async function csList() { return (await P().query(`SELECT id, name, members FROM mc_call_lists WHERE name=$1 AND NOT closed ORDER BY id LIMIT 1`, [CS_LIST])).rows[0] || null; }
  app.get("/api/mccall/cs-cust", adminOnly(async (req, res) => {
    const [l, cs, ap] = await Promise.all([csList(), csMembers(), csClosers()]);
    const have = l ? (await P().query(`SELECT src_key, company FROM mc_call_leads WHERE list_id=$1 AND src='cust'`, [l.id])).rows : [];
    res.json({ ok: true, list: l ? { id: l.id, name: l.name, n: have.length } : null, listName: CS_LIST, cs: cs.map((m) => m.name), apoTo: ap.map((m) => m.name),
      haveIds: have.filter((r) => r.src_key.startsWith("sf:")).map((r) => r.src_key.slice(3)), haveNames: have.filter((r) => r.src_key.startsWith("csv:")).map((r) => r.company) });
  }));
  app.post("/api/mccall/cs-cust", adminOnly(async (req, res) => {
    const b = req.body || {};
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => String(x || "").slice(0, 15)).filter((x) => /^001[0-9A-Za-z]{12}$/.test(x)));
    const csvNames = new Set((Array.isArray(b.names) ? b.names : []).map((x) => normCompanyKey(String(x || ""))).filter(Boolean));
    if (!ids.size && !csvNames.size) return res.status(400).json({ error: "入れる会社が選ばれていません。チェックを付けてからもう一度押してください" });
    if (ids.size + csvNames.size > 20000) return res.status(400).json({ error: "一度に入れられるのは2万社までです" });
    const data = await custData(req);
    if (!data) return res.status(503).json({ error: "顧客リストを読めませんでした。顧客リストの画面を開いてから、もう一度押してください" });
    // 選んだ会社を、サーバーの顧客リストで確かめてから入れる（画面から届いた名前・番号をそのまま使わない）
    const pick = [];
    for (const r of data.rows || []) {
      if (r.src === "csv") { const k = normCompanyKey(r.name); if (k && csvNames.has(k)) { pick.push({ r, key: `csv:${(r.csvRow && r.csvRow.sfid) || k}` }); csvNames.delete(k); } }
      else if (ids.has(custId15(r.id))) { pick.push({ r, key: `sf:${custId15(r.id)}` }); ids.delete(custId15(r.id)); }
    }
    if (!pick.length) return res.status(400).json({ error: "選んだ会社が顧客リストに見つかりませんでした。顧客リストを読み直してから選び直してください" });
    await banListOrStop();
    const cs = await csMembers();
    let l = await csList();
    if (!l) l = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by) VALUES ($1,$2,$3,$4) RETURNING id, name, members`,
      [CS_LIST, "顧客リスト（今の MOCHICA のお客様）から選んで入れた会社。CS の人がかける。アポは山田・山下の空いているほうへ。SF にはリードを作らず、取引先に活動を残す", cs.map((m) => m.email), me(req)])).rows[0];
    else { const mem = [...new Set([...(l.members || []).map((x) => String(x).toLowerCase()), ...cs.map((m) => m.email)])]; await P().query(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [l.id, mem.slice(0, 200)]); }
    // 電話の無い会社は、MOCHICALL にいる同じ会社（会社名の鍵が同じ）のリードの番号を使う
    const noTel = [...new Set(pick.filter((x) => !digits(x.r.phone)).map((x) => companyKey(x.r.name)).filter((k) => k.length >= 2))];
    const telOf = new Map(noTel.length ? (await P().query(`SELECT DISTINCT ON (split_part(x.k, '|', 1)) split_part(x.k, '|', 1) AS co, c.phone FROM mc_lead_keys x JOIN mc_call_leads c ON c.id = x.lead_id
      WHERE x.kind = 'tel' AND split_part(x.k, '|', 1) = ANY($1) AND COALESCE(c.phone, '') <> '' AND c.src <> 'cust' ORDER BY split_part(x.k, '|', 1), c.id DESC`, [noTel])).rows.map((x) => [x.co, x.phone]) : []);
    const ST = { active: "有効", overdue: "更新日を過ぎた", cancel: "解約（キャンセル）", churn: "解約（99：解約）", none: "1年以上受注・更新なし", csv: "CSV だけ（SF に無い）" };
    let added = 0, have = 0, banned = 0, notel = 0; const bannedEx = [];
    for (const { r, key } of pick) {
      const phone = clip(r.phone || telOf.get(companyKey(r.name)) || "", 40);
      if (await approachBanHitLead({ src: "cust", company: r.name, phone })) { banned++; if (bannedEx.length < 5) bannedEx.push(r.name); continue; }
      if (!digits(phone)) notel++;
      const d = { "顧客の状態": ST[r.state] || "", "SF の担当": r.owner || "", "業種": r.industry || "", "従業員数": r.emp != null ? String(r.emp) : "", "所在地": [r.pref, r.city].filter(Boolean).join(" "),
        "取引開始": r.since || "", "次の更新": r.renew || "", "直近の受注": r.won ? `${r.won}（${r.wonType || ""}）` : "", "Web": r.web || "", "CSV の状態": (r.csvRow && r.csvRow.status) || "" };
      //   入れ済みの会社は、電話が空のときだけ番号を足す（SF の取引先に電話を入れてから選び直した分。ほかの値・架電の記録は触らない）
      const x = await P().query(`INSERT INTO mc_call_leads (list_id, src, src_key, company, phone, sf_acct_id, data) VALUES ($1,'cust',$2,$3,$4,$5,$6)
        ON CONFLICT (list_id, src, src_key) DO UPDATE SET phone = COALESCE(NULLIF(mc_call_leads.phone, ''), EXCLUDED.phone) RETURNING (xmax = 0) AS fresh`,
        [l.id, key, clip(r.name, 200), phone || null, r.id && /^001/.test(r.id) ? String(r.id).slice(0, 18) : null, Object.fromEntries(Object.entries(d).filter(([, v]) => v))]);
      if (x.rows[0] && x.rows[0].fresh) added++; else have++;
    }
    console.log(`[mccall] 顧客リストを CS のかけ先（リスト${l.id}）へ：選んだ ${pick.length}・入れた ${added}・入れ済み ${have}・禁止 ${banned}・電話なし ${notel} by ${me(req)}`);
    res.json({ ok: true, listId: l.id, listName: CS_LIST, picked: pick.length, added, have, banned, bannedEx, notel, cs: cs.map((m) => m.name) });
  }));

  // ---- SF の過去失注（失注日が 2026年2月まで）を MOCHICALL に入れる（2026-12-01 福井さん 第2段 Item 20③） ----
  //   失注から9か月以上たった会社は、採用の時期が一巡して、また話を聞いてもらえる見込みがある（リード元「失注リサイクル」のアポ率 4.17% は平均の約4倍）。
  //   ・対象：SF の MOCHICA のリード（コンバート前・SF のアプローチ禁止なし。「SF から足す」と同じ sfLeadWhere）のうち、失注日（LostOpp_lostdate__c）が 2026-02-28 まで
  //   ・入れ先：保管のリスト「保管：SF 過去失注（〜2026/2）」。保管はだれの「かける」にも出ない（割り振り・今日の100件・「SHOBO から足す」で今のリストへ）
  //   ・重複：addLeadUnique（会社名の正規化・電話の末尾10けた・メールなどの鍵）。すでに MOCHICALL にある会社は入れず「すでにある」と数える
  //     （その会社は SF と結びついていれば夜の読み直しで失注の項目が入り、MQL・アポ確率の材料になっている）
  //   ・持ち主：SF のリードの所有者が MOCHICA の FS（メンバー管理で役割がクローザー）なら、FS の持ち物として入れない。
  //     BALES の所有者がほかの人の会社は、入れても「かける」の最後の段（mcOwnedByOther）でその人以外には出ない（今までの決まりのまま）
  //   ・入れたリードは afterImport で MQL の印・SF の項目・充足率の自動埋めまでする（アポ確率は夜の学び直しで全リードに付く）。SF には書かない
  //   ・デプロイのあと1回だけ自動で動く（代理アカウント sfProxyUser の SF で読む）。2回目からは管理者が POST（増えた分だけ入る）
  const PASTLOST_TO = "2026-02-28", PASTLOST_LIST = "保管：SF 過去失注（〜2026/2）";
  const pl = { running: false, cur: null };
  async function pastLostWhere(owner) {
    //   失注日の項目が日付の型なら日付で、文字の型なら文字で比べる（型で SOQL の書き方が変わるため）
    const f = ((await describeObject(owner, "Lead")).fields || []).find((x) => x.name === "LostOpp_lostdate__c");
    if (!f) throw new Error("SF のリードに失注日（LostOpp_lostdate__c）の項目がありません");
    const lit = f.type === "date" ? PASTLOST_TO : f.type === "datetime" ? `${PASTLOST_TO}T14:59:59Z` : `'${PASTLOST_TO}'`;
    return `${sfLeadWhere({})} AND LostOpp_lostdate__c != null AND LostOpp_lostdate__c <= ${lit}`;
  }
  async function importPastLost(by, owner) {
    const st = { by, at: new Date().toISOString(), to: PASTLOST_TO, phase: "数えています", total: 0, read: 0, added: 0, dup: 0, banned: 0, bad: 0, nokey: 0, fs: 0, fsBy: {}, list: PASTLOST_LIST };
    pl.cur = st;
    const where = await pastLostWhere(owner);
    st.total = +((await sfQuery(owner, `SELECT COUNT() FROM Lead WHERE ${where}`)).totalSize || 0);
    const fsMail = new Set((await mcClosers()).map((x) => x.email));
    await banListOrStop();
    let dst = (await P().query(`SELECT id FROM mc_call_lists WHERE name=$1 AND NOT closed ORDER BY id LIMIT 1`, [PASTLOST_LIST])).rows[0];
    if (!dst) dst = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, stock) VALUES ($1,$2,'{}',$3,true) RETURNING id`,
      [PASTLOST_LIST, `SF の失注日が ${PASTLOST_TO} までの MOCHICA のリード（保管）。割り振り・今日の100件・「SHOBO から足す」で今のリストへ持ってくる`, by])).rows[0];
    st.listId = dst.id; st.phase = "SF から読んでいます";
    //   失注の新しい順（最近の失注ほど、担当者・状況が今に近い）
    const recs = await sfQueryAll(owner, `SELECT ${SF_LEAD_FIELDS.join(", ")}, Owner.Email, Owner.Name FROM Lead WHERE ${where} ORDER BY LostOpp_lostdate__c DESC NULLS LAST`, 50000);
    st.read = recs.length; st.phase = "入れています";
    const newIds = [];
    for (const rec of recs) {
      const oMail = String((rec.Owner && rec.Owner.Email) || "").toLowerCase();
      if (oMail && fsMail.has(oMail)) { st.fs++; const n = (rec.Owner && rec.Owner.Name) || oMail; st.fsBy[n] = (st.fsBy[n] || 0) + 1; continue; }
      const r = sfLeadRow(rec, judgeHot);
      if (r.ban || approachBanHitSync({ company: r.company, phone: r.phone, leadId: r.sf_lead_id })) { st.banned++; continue; }
      if (!r.company && digits(r.phone).length < 9) { st.bad++; continue; }
      const x = await leadRepo.insertUnique(Lead.fromSfRow(r, rec), dst.id);
      if (x.added) { st.added++; if (x.nokey) st.nokey++; newIds.push(x.id); } else if (x.banned) st.banned++; else if (x.bad) st.bad++; else st.dup++;
    }
    st.phase = "MQL の印と SF の項目を付けています";
    for (let i = 0; i < newIds.length; i += 2000) await afterImport(owner, newIds.slice(i, i + 2000), "SF の過去失注の取り込み").catch(() => {});
    //   マイナビの調べは一度に何千社も外へ読みに行かないよう、ここでは始めない（架電画面で開いたときに調べる。今までどおり）
    st.phase = "終わりました"; st.end = new Date().toISOString();
    console.log(`[mccall] SF の過去失注（〜${PASTLOST_TO}）を MOCHICALL へ：対象 ${st.total}・読んだ ${st.read}・入れた ${st.added}・すでにある ${st.dup}・FS の持ち物 ${st.fs}・禁止 ${st.banned}・読めない ${st.bad} by ${by}`);
    return st;
  }
  function runPastLost(by, owner) {
    pl.running = true;
    return importPastLost(by, owner)
      .then((r) => saveSettings({ mcPastLostImport: r }).then(() => r))
      .catch((e) => { console.error("[mccall] SF の過去失注を入れられませんでした", e.message); if (pl.cur) pl.cur.error = e.message; return saveSettings({ mcPastLostImport: { ...(pl.cur || {}), at: new Date().toISOString(), by, error: e.message } }); })
      .finally(() => { pl.running = false; });
  }
  //   GET：数だけ（SF を数える。?count=0 なら前回の結果だけ）／POST：入れる（裏で動く。何度押しても増えない）
  app.get("/api/mccall/pastlost-import", adminOnly(async (req, res) => {
    const st = await getSettings().catch(() => ({}));
    let total = null, inList = null, err = "";
    if (req.query.count !== "0") { try { const o = await sfActor(req); total = +((await sfQuery(o, `SELECT COUNT() FROM Lead WHERE ${await pastLostWhere(o)}`)).totalSize || 0); } catch (e) { err = String(e.message).slice(0, 200); } }
    const l = (await P().query(`SELECT l.id, count(c.id) AS n, count(c.id) FILTER (WHERE c.mql IS NOT NULL) AS mql, count(c.id) FILTER (WHERE c.apo_p IS NOT NULL) AS apo
      FROM mc_call_lists l LEFT JOIN mc_call_leads c ON c.list_id = l.id WHERE l.name = $1 GROUP BY l.id ORDER BY l.id LIMIT 1`, [PASTLOST_LIST])).rows[0];
    if (l) inList = { listId: l.id, leads: +l.n, mql: +l.mql, apo: +l.apo };
    res.json({ ok: true, to: PASTLOST_TO, total, err, inList, running: pl.running, cur: pl.cur, last: st.mcPastLostImport || null });
  }));
  app.post("/api/mccall/pastlost-import", adminOnly(async (req, res) => {
    if (pl.running) return res.status(409).json({ error: "いま SF の過去失注を入れています。終わるまで待ってください" });
    if (nightDeny(req, res, "SF の過去失注の取り込み")) return;   // SF を何万件も読むので、業務時間中は始めない（force=1 で今すぐ）
    const owner = await sfActor(req);
    runPastLost(me(req), owner);
    res.json({ ok: true, started: true });
  }));
  //   デプロイのあと1回だけ、だれも押さなくても入れる（福井さん「取り込んで」）。SF の代理アカウントがつながっていなければ、次の起動でやり直す
  setTimeout(async () => {
    try {
      if (!P() || !salesforceConfigured() || !inNight()) return; await ensure();   // SF を何万件も読むので、夜の窓の中で起動したときだけ（外なら次の夜の起動で）
      const st = await getSettings().catch(() => null); if (!st || st.mcPastLostImport || pl.running) return;
      const owner = String(st.sfProxyUser || "").trim().toLowerCase(); if (!owner || !(await sfIsConnected(owner).catch(() => false))) return;
      console.log(`[mccall] SF の過去失注（〜${PASTLOST_TO}）を MOCHICALL へ入れます（初回・自動）`);
      runPastLost("自動（初回）", owner);
    } catch (e) { console.error("[mccall] SF の過去失注の取り込みを始められませんでした", e.message); }
  }, 180e3).unref?.();

  // ---- BALES のリストを SHOBO へ移す（2026-11-19 福井さん「ゆくゆくは BALES は解約するので、BALES リストはすべて移行しておいて」） ----
  //   BALES のリスト1つにつき SHOBO の「保管」のリストを1つ作り（名前は「BALES：元の名前」）、最新の取り込みの行をすべて入れる。
  //   小さいリストから先に入れる（「すべてのリード」のような大きいリストを先に入れると、ほかのリストの会社が全部そちらに入ってしまうため）。
  //   リードは MOCHICA 全体で1件だけなので、すでに SHOBO にある会社は入れない（重複として数える）。何度やり直しても増えない。
  //   BALES で入れていた次の掛け直しの予約（nextActions）とかけた回数は引き継ぐ。架電の履歴・カスタム情報は mochica_bales_rows に
  //   残っていて、架電画面のタイムラインはそこから読むので、BALES を解約しても見られる。
  //   保管のリストはだれの「かける」にも出ない（いきなり2万件が順番に入らないように）。「SHOBO から足す」で条件を付けて今のリストへ持ってくる
  let migrating = null;
  async function migrateBales(by, dryRun) {
    const lists = (await P().query(`SELECT b.list_key, b.name, b.run_at, b.status,
        (SELECT count(*) FROM mochica_bales_rows r WHERE r.list_key=b.list_key AND r.run_at=b.run_at) AS n
      FROM mochica_bales_lists b WHERE b.run_at IS NOT NULL ORDER BY 5, b.list_key`)).rows.map((r) => ({ ...r, n: +r.n }));
    const out = [];
    for (const bl of lists) {
      const name = `BALES：${String(bl.name || bl.list_key).replace(/^bales:/, "")}`.slice(0, 80);
      if (dryRun) { out.push({ list: name, rows: bl.n, status: bl.status }); continue; }
      let dst = (await P().query(`SELECT id FROM mc_call_lists WHERE bales_key=$1 ORDER BY id LIMIT 1`, [bl.list_key])).rows[0];
      if (!dst) dst = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, stock, bales_key) VALUES ($1,$2,'{}',$3,true,$4) RETURNING id`,
        [name, "BALES から移したリスト（保管）。「SHOBO から足す」で条件を付けて今のリストへ持ってくる", by, bl.list_key])).rows[0];
      await banListOrStop();
      let added = 0, banned = 0, dup = 0, bad = 0, nokey = 0, after = 0;
      for (;;) {
        const rows = (await P().query(`SELECT seq, row_key, data, hot, sf->'lead'->>'id' AS lid FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 AND seq > $3 ORDER BY seq LIMIT 500`, [bl.list_key, bl.run_at, after])).rows;
        if (!rows.length) break;
        for (const r of rows) {
          after = r.seq; const d = r.data || {}; const f = fromBales(d);
          if (approachBanHitSync({ company: f.company, phone: f.phone, leadId: r.lid })) { banned++; continue; }
          const c = balesCarry(d);
          const x = await leadRepo.insertUnique(Lead.fromBalesRow(r, { listKey: bl.list_key, carry: c, nextWhy: balesNextWhy(c) }), dst.id);
          if (x.added) { added++; if (x.nokey) nokey++; } else if (x.banned) banned++; else if (x.bad) bad++; else dup++;
        }
      }
      out.push({ list: name, listId: dst.id, rows: bl.n, added, dup, banned, bad, nokey });
      console.log(`[mccall] BALES「${bl.name}」→ SHOBO「${name}」：${added}件（行${bl.n}・重複${dup}・禁止${banned}・読めない${bad}）`);
    }
    // 黙った失敗を作らない（ルール5）：行が0件の BALES のリストは知らせる
    const empty = out.filter((x) => !x.rows).map((x) => x.list);
    return { at: new Date().toISOString(), by, lists: out, empty, added: out.reduce((a, x) => a + (x.added || 0), 0) };
  }
  app.get("/api/mccall/bales/migrate", adminOnly(async (req, res) => {
    const st = await getSettings().catch(() => ({}));
    res.json({ ok: true, running: !!migrating, last: st.mcBalesMigrate || null, plan: await migrateBales(me(req), true) });
  }));
  app.post("/api/mccall/bales/migrate", adminOnly(async (req, res) => {
    if (migrating) return res.status(409).json({ error: "いま移しています。終わるまで待ってください" });
    migrating = migrateBales(me(req), false)
      .then((r) => saveSettings({ mcBalesMigrate: r }).then(() => r))
      .catch((e) => { console.error("[mccall] BALES の移行で失敗しました", e.message); return saveSettings({ mcBalesMigrate: { at: new Date().toISOString(), by: me(req), error: e.message } }); })
      .finally(() => { migrating = null; });
    res.json({ ok: true, started: true });
  }));
  // デプロイのあと1回だけ、だれも押さなくても移す（福井さん「移行しておいて」）。2回目からは画面の「もう一度移す」で（増えた分だけ入る）
  setTimeout(async () => {
    try {
      if (!P()) return; await ensure();
      const st = await getSettings().catch(() => null); if (!st || st.mcBalesMigrate) return;
      if (migrating) return;
      console.log("[mccall] BALES のリストを SHOBO へ移します（初回・自動）");
      migrating = migrateBales("自動（初回）", false).then((r) => saveSettings({ mcBalesMigrate: r }))
        .catch((e) => { console.error("[mccall] BALES の移行で失敗しました", e.message); return saveSettings({ mcBalesMigrate: { at: new Date().toISOString(), by: "自動（初回）", error: e.message } }); })
        .finally(() => { migrating = null; });
    } catch (e) { console.error("[mccall] BALES の移行を始められませんでした", e.message); }
  }, 120e3).unref?.();

  // ---- かけられるリストを MOCHICALL に入れる（2026-11-30 福井さん「かけられるリスト 51,837件のうち MOCHICALL に無い約3万件を入れて」） ----
  //   上の BALES の移行は初回に1回だけ動いたので、あとから取り込んだ CSV（全リード統合）・SF のリストの行は MOCHICALL に入っていなかった。
  //   全部（30万行）ではなく、段で見るの「架けるリスト」（統合リードのうち流れで架けるリストまで進んだ行。2026-11-30 に MQL・かけられる・ICP 該当をまとめた）だけを入れる。
  //   入れ先は元のリストごとの「保管」のリスト（移行と同じ bales_key のリストを使い回す）。保管はだれの「かける」にも出ないので、
  //   いきなり数万件が順番に入ることはない（割り振り・今日の100件・「SHOBO から足す」で今のリストへ持ってくる）。
  //   重複の決まり・アプローチ禁止は addLeadUnique に任せる（同じ会社がもう MOCHICALL にあれば入れず「すでにある」と数える）。何度押しても増えない
  const imp = { running: false, cur: null, stop: false };
  async function callableMissing({ countOnly = false, after = null, limit = 500 } = {}) {
    await mcBalesUniEnsure(); await ensureMcFlowRows();
    //   同じ会社がもう MOCHICALL にある・アプローチ禁止で入れなかった行はここに覚えておき、「入っていない」の数から外す（何度押しても同じ行を数え直さない）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_callable_skip (list_key TEXT, row_key TEXT, why TEXT, lead_id INT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`);
    const base = `FROM mochica_bales_uni u JOIN mc_flow_rows fr ON fr.list_key = u.list_key AND fr.row_key = u.row_key AND fr.st >= ${FLOW_KAKERU}
      JOIN mochica_bales_rows r ON r.list_key = u.list_key AND r.row_key = u.row_key
      JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
      WHERE NOT EXISTS (SELECT 1 FROM mc_call_leads c WHERE ${leadOfRow("c", "r")})
        AND NOT EXISTS (SELECT 1 FROM mc_callable_skip s WHERE s.list_key = r.list_key AND s.row_key = r.row_key)`;
    if (countOnly) return (await P().query(`SELECT l.list_key, l.name, count(*) AS n ${base} GROUP BY 1, 2 ORDER BY 3 DESC`)).rows.map((x) => ({ list_key: x.list_key, name: x.name, n: +x.n }));
    // 続きは (list_key, seq) の順で読む（入れられなかった行が残っても、同じ行を何度も読まないように）
    const p = [limit]; let w = "";
    if (after) { p.push(after.l, after.s); w = ` AND (r.list_key, r.seq) > ($2, $3)`; }
    return (await P().query(`SELECT r.list_key, r.row_key, r.seq, r.data, r.hot, l.name,
        COALESCE(NULLIF(r.sf->'lead'->>'id', ''), NULLIF(r.data->>'sfLeadId', ''), NULLIF(r.data->>'システム管理情報：Salesforce：リードID', '')) AS lid
      ${base}${w} ORDER BY r.list_key, r.seq LIMIT $1`, p)).rows;
  }
  async function importCallable(by, owner) {
    const st = { by, at: new Date().toISOString(), phase: "数えています", total: 0, done: 0, added: 0, dup: 0, banned: 0, bad: 0, nokey: 0, lists: {}, stopped: false };
    imp.cur = st;
    st.total = (await callableMissing({ countOnly: true })).reduce((a, x) => a + x.n, 0);
    await banListOrStop();
    st.phase = "入れています";
    const dst = new Map(); const newIds = [];
    let after = null;
    for (;;) {
      if (imp.stop) { st.stopped = true; break; }
      const rows = await callableMissing({ after }); if (!rows.length) break;
      for (const r of rows) {
        after = { l: r.list_key, s: r.seq }; st.done++;
        if (!dst.has(r.list_key)) {
          let d = (await P().query(`SELECT id FROM mc_call_lists WHERE bales_key=$1 AND NOT closed ORDER BY id LIMIT 1`, [r.list_key])).rows[0];
          if (!d) d = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, stock, bales_key) VALUES ($1,$2,'{}',$3,true,$4) RETURNING id`,
            [`保管：${String(r.name || r.list_key).replace(/^bales:/, "")}`.slice(0, 80), "かけられるリストから入れたリード（保管）。割り振り・「SHOBO から足す」で今のリストへ持ってくる", by, r.list_key])).rows[0];
          dst.set(r.list_key, d.id);
        }
        const d = r.data || {}; const f = fromBales(d);
        const ls = st.lists[r.name || r.list_key] || (st.lists[r.name || r.list_key] = { added: 0, dup: 0, banned: 0 });
        const skip = (why, id = null) => P().query(`INSERT INTO mc_callable_skip (list_key, row_key, why, lead_id) VALUES ($1,$2,$3,$4) ON CONFLICT (list_key, row_key) DO UPDATE SET why=$3, lead_id=$4, at=now()`, [r.list_key, r.row_key, why, id]);
        if (approachBanHitSync({ company: f.company, phone: f.phone, leadId: r.lid })) { st.banned++; ls.banned++; await skip("ban"); continue; }
        const c = balesCarry(d);
        const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: f.company, phone: f.phone, person: f.person, srcKey: `${r.list_key}|${r.row_key}`, lid: r.lid, strictLid: true,
          extra: { hot: r.hot, next_at: c.next_at, next_why: balesNextWhy(c), attempts: c.attempts }, ctxData: d }), dst.get(r.list_key));
        if (x.added) { st.added++; ls.added++; newIds.push(x.id); if (x.nokey) st.nokey++; } else if (x.banned) { st.banned++; ls.banned++; await skip(x.junk ? "junk" : "ban"); }
        else if (x.bad) st.bad++; else { st.dup++; ls.dup++; await skip("dup", x.dup && x.dup.lead_id ? x.dup.lead_id : null); }
      }
    }
    // MQL の印・SF の項目・外から足した印を、入れた分だけ付ける（2,000件ずつ。読めなかった分は夜の読み直しで拾う）
    st.phase = "MQL の印と SF の項目を付けています";
    for (let i = 0; i < newIds.length; i += 2000) await afterImport(owner, newIds.slice(i, i + 2000), "かけられるリストの取り込み").catch(() => {});
    st.phase = st.stopped ? "途中で止めました" : "終わりました"; st.end = new Date().toISOString();
    console.log(`[mccall] かけられるリストを MOCHICALL へ：入れた ${st.added}・すでにある ${st.dup}・禁止 ${st.banned}・読めない ${st.bad}（対象 ${st.total}${st.stopped ? "・途中で止めた" : ""}）by ${by}`);
    return st;
  }
  app.get("/api/mccall/callable-import", adminOnly(async (req, res) => {
    const st = await getSettings().catch(() => ({}));
    //   段で見るを開くたびに数えると重いので、1分だけためておく（入れ終わったら捨てる）
    if (!imp.running && (!imp.memo || Date.now() - imp.memo.at > 60e3)) imp.memo = { at: Date.now(), v: await callableMissing({ countOnly: true }) };
    const missing = imp.running ? null : imp.memo.v;
    const skipped = Object.fromEntries((await P().query(`SELECT why, count(*) AS n FROM mc_callable_skip GROUP BY 1`).catch(() => ({ rows: [] }))).rows.map((x) => [x.why, +x.n]));
    res.json({ ok: true, running: imp.running, cur: imp.cur, last: st.mcCallableImport || null, missing, skipped, n: missing ? missing.reduce((a, x) => a + x.n, 0) : null });
  }));
  app.post("/api/mccall/callable-import", adminOnly(async (req, res) => {
    if ((req.body || {}).stop) { if (imp.running) imp.stop = true; return res.json({ ok: true, stopping: imp.running }); }
    if (imp.running || migrating) return res.status(409).json({ error: "いま MOCHICALL へ入れています。終わるまで待ってください" });
    const by = me(req); const owner = await sfActor(req).catch(() => null);
    imp.running = true; imp.stop = false;
    importCallable(by, owner)
      .then((r) => saveSettings({ mcCallableImport: r }))
      .catch((e) => { console.error("[mccall] かけられるリストを入れられませんでした", e.message); if (imp.cur) imp.cur.error = e.message; return saveSettings({ mcCallableImport: { ...(imp.cur || {}), at: new Date().toISOString(), by, error: e.message } }); })
      .finally(() => { imp.running = false; imp.memo = null; });
    res.json({ ok: true, started: true });
  }));

  // DOC の kincall のリスト一覧（読むだけ）。管理者がリードを持ってくるときに選ぶ
  app.get("/api/mccall/doc/lists", adminOnly(async (req, res) => {
    const rows = (await P().query(`SELECT l.id, l.name, l.owner, count(t.id) FILTER (WHERE NOT t.done) AS open
      FROM call_lists l LEFT JOIN call_targets t ON t.list_id=l.id WHERE NOT l.closed GROUP BY l.id ORDER BY l.id DESC LIMIT 300`)).rows;
    res.json({ ok: true, items: rows.map((r) => ({ ...r, open: +r.open })) });
  }));
  // DOC のリストから写す（部署をまたぐ）。理由は必ず。DOC 側は変えない
  app.post("/api/mccall/lists/:id/from-doc", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const docId = parseInt(b.docListId, 10); const reason = clip(b.reason, 300);
    if (!docId) return res.status(400).json({ error: "DOC のリストを選んでください" });
    if (!reason) return res.status(400).json({ error: "部署をまたぐ理由を入れてください（あとで一覧に残ります）" });
    const dl = (await P().query(`SELECT id, name FROM call_lists WHERE id=$1`, [docId])).rows[0]; if (!dl) return res.status(404).json({ error: "DOC のリストが見つかりません" });
    const ts = (await P().query(`SELECT id, company, person, phone, email, lead_id FROM call_targets WHERE list_id=$1 AND NOT done ORDER BY sort_order, id LIMIT 5000`, [docId])).rows;
    await banListOrStop();
    const mv = (await P().query(`INSERT INTO mc_cross_moves (from_biz, to_biz, from_ref, from_name, to_list_id, count, reason, by_user) VALUES ('DOC',$1,$2,$3,$4,0,$5,$6) RETURNING id`,
      [BIZ, String(docId), dl.name, id, reason, me(req)])).rows[0];
    let added = 0, banned = 0, dup = 0, bad = 0, nokey = 0; const ex = dupSamples(); const newIds = [];
    for (const t of ts) {
      if (approachBanHitSync({ company: t.company, phone: t.phone, leadId: t.lead_id })) { banned++; continue; }
      const x = await leadRepo.insertUnique(Lead.fromDoc(t, { moveId: mv.id }), id);
      if (x.added) { added++; if (x.nokey) nokey++; newIds.push(x.id); } else if (x.banned) banned++; else if (x.bad) bad++; else { dup++; ex.push(t.company, x.dup); }
    }
    await P().query(`UPDATE mc_cross_moves SET count=$2 WHERE id=$1`, [mv.id, added]);
    sfActor(req).then((o) => afterImport(o, newIds, "DOC から写す")).catch(() => {});
    mynaviEnqueue(ts.map((t) => t.company)).catch((e) => console.error("[mccall] マイナビの調べを始められませんでした", e.message));
    res.json({ ok: true, added, banned, dup, bad, nokey, skipped: dup, examples: ex.list, moveId: mv.id, truncated: ts.length >= 5000 });   // 5000 件で切っているので、切ったときは画面に知らせられるように返す
  }));

  // 部署をまたいだ記録（持ってきた履歴と、そのリードへの架電の数）
  app.get("/api/mccall/cross", adminOnly(async (req, res) => {
    const names = await nameMap();
    const moves = (await P().query(`SELECT m.*, l.name AS to_name,
        (SELECT count(*) FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE c.cross_id=m.id AND NOT g.undone) AS calls,
        (SELECT count(*) FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE c.cross_id=m.id AND NOT g.undone AND g.outcome='apo') AS apo
      FROM mc_cross_moves m LEFT JOIN mc_call_lists l ON l.id=m.to_list_id ORDER BY m.at DESC LIMIT 200`)).rows;
    const calls = (await P().query(`SELECT g.id, g.caller, g.outcome, g.created_at, c.company, m.from_name FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id
      LEFT JOIN mc_cross_moves m ON m.id=c.cross_id WHERE g.cross_from IS NOT NULL AND NOT g.undone ORDER BY g.created_at DESC LIMIT 100`)).rows;
    res.json({ ok: true, moves: moves.map((m) => ({ ...m, by: names.get(String(m.by_user || "").toLowerCase()) || m.by_user, calls: +m.calls, apo: +m.apo })),
      calls: calls.map((c) => ({ ...c, caller: names.get(String(c.caller || "").toLowerCase()) || c.caller, outcome: outcomeLabel(c.outcome) })) });
  }));

  // ---- かける順番 ----
  // 掛け直しの時刻が来たもの → まだかけていないホットな順 → 回数の少ない順。ほかの人が開いている（10分以内）ものは飛ばす
  // ===== 「かける」はリスト管理の今日かけるリストから（2026-11-23 福井さん「架電先リストはリスト管理の今日架けるリストからかけるように」）=====
  //   リスト管理（SHOWIN の Bales のリスト）で、その人が所有者のリードから毎日作る150件（db.js mcBalesToday）を、
  //   MOCHICALL のリスト「今日かけるリスト（リスト管理）」（today_src）に担当付きで入れ、「かける」はそれ（＋本人の掛け直し）だけにする。
  //   ・所有者に名前が当たらない人（管理者など）は今までどおり（担当のリストすべて）
  //   ・入れ先のリストを管理者が閉じると、全員が今までの出し方に戻る（止めたいときの切り替え）
  //   ・すでに MOCHICALL にあるリード（保管の BALES のリストなど）は移して担当を付け替える。無いものは重複・アプローチ禁止を確かめてから入れる
  // 名前は 2026-12-11 に「今日かけるリスト（リスト管理）」から「かけるリスト」へ変えた（福井さん。12/9 に毎朝の切り出しをやめ、1人1つの「かけるリスト」になったため）。
  //   リストは名前でなく today_src の印と id で探すので、名前を変えても記録・集計はそのままつながる。
  //   戻すときは TODAY_LIST_NAME と TODAY_LIST_OLD を入れ替える（下の todayList() が、前の名前のままのリストを1回だけ付け替える）
  const TODAY_LIST_NAME = "かけるリスト";
  const TODAY_LIST_OLD = "今日かけるリスト（リスト管理）";
  let _todayRenamed = false;
  const todayDay = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  // リスト管理で使っている Bales のリスト（画面の mainList と同じ：取り込み中でない、いちばん新しいもの）と、所有者の列（画面の ownerCol と同じ）
  let _mainKey = "";
  async function balesMain() {
    const ls = (await P().query(`SELECT list_key, src, status, cols, view FROM mochica_bales_lists ORDER BY run_at DESC NULLS LAST`).catch(() => ({ rows: [] }))).rows;
    //   CSV・SF から足したリストは主にしない（画面の mainList と同じ。新しく CSV を足すと、今日かけるリストがその CSV だけで作られ「かける」が空になっていたため）（2026-11-25）
    const l = ls.find((x) => x.src !== "csv" && x.src !== "sf" && x.status !== "running") || ls.find((x) => x.status !== "running") || ls[0]; if (!l) return null;
    // 主のリストが変わったらログに残す（今日かけるリストは主のリストで作るので、変わると全員の今日の分が作り直しになる。黙って切り替わると原因が追えないため）
    if (_mainKey && _mainKey !== l.list_key) console.warn(`[mccall] かけるリストの主のリストが変わりました：${_mainKey} → ${l.list_key}（${l.src || "bales"}）`);
    _mainKey = l.list_key;
    const keys = new Set((Array.isArray(l.cols) ? l.cols : []).map((c) => c && c.key));
    if (keys.has("companyName") || keys.has("company_name") || String(l.list_key).startsWith("bales:")) return { listKey: l.list_key, col: !keys.has("operatorName") && keys.has("operator_name") ? "operator_name" : "operatorName" };
    const v = (Array.isArray(l.view) ? l.view : []).find((x) => /所有者|オーナー/.test(String((x && x.label) || "")));
    const c = v ? v.key : ((Array.isArray(l.cols) ? l.cols : []).find((x) => /(^|\.)owner(\.name|Name|\.fullName)?$/i.test(String((x && x.key) || ""))) || {}).key;
    return c ? { listKey: l.list_key, col: c } : null;
  }
  // その人が、リスト管理のどの所有者か（名簿にメールで登録されていれば名簿の SF 氏名・Zoom 名、無ければ kinbot の名前で照らす）。10分覚える
  const _ownerMemo = new Map();
  // kinbot の人と名簿のインサイドのフルネーム（そろえたもの）。名字だけの所有者に当てるとき、同じ名字の人がほかにいないかを見るため
  async function everyoneNames() {
    const out = new Set([...(await nameMap()).values()].map(foldPersonName).filter(Boolean));
    for (const p of MCDASH_ROSTER.is) { const f = foldPersonName(p.sf); if (f) out.add(f); }
    return out;
  }
  async function todayOwnerOf(u, bm) {
    const ck = `${u}|${bm.listKey}|${bm.col}`, c = _ownerMemo.get(ck); if (c && Date.now() - c.at < 10 * 60 * 1000) return c.v;
    const forms = new Set();
    const kname = (await nameMap()).get(u) || "";
    const reg = await loadPeople().catch(() => new Map());
    for (const p of MCDASH_ROSTER.is) if (rosterEmailOf(reg, "is", p.sf) === u || (kname && rosterHit(kname, [p]))) for (const f of rosterForms(p)) forms.add(f);
    if (foldPersonName(kname)) forms.add(foldPersonName(kname));
    const vals = forms.size ? await mcBalesValues(bm.listKey, bm.col).catch(() => []) : [];
    const v = forms.size ? pickBalesOwner(forms, vals, await everyoneNames()) : "";
    _ownerMemo.set(ck, { at: Date.now(), v }); return v;
  }
  // 入れ先のリスト（無ければ作る。作るときは、いま使っているリストのトークを写す＝初日から「トークが無い」で止めないため）。閉じていれば null
  let _todayListP = null;
  async function todayList() {
    const r = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE today_src AND biz=$1 ORDER BY id LIMIT 1`, [BIZ])).rows[0];
    if (r && !_todayRenamed) {   // 前の名前のままなら付け替える（名前が前の名前と一字一句同じときだけ。管理者が自分で付けた名前は変えない）
      _todayRenamed = true;
      await renameListIfOld((s, p) => P().query(s, p), r.id, TODAY_LIST_OLD, TODAY_LIST_NAME)
        .catch((e) => { _todayRenamed = false; console.warn("[mccall] リストの名前を変えられませんでした（次に開いたときにやり直します）", e.message); });
    }
    if (r) return r.closed ? null : r.id;
    if (!_todayListP) _todayListP = (async () => {
      const id = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, today_src) VALUES ($1,$2,'{}',$3,true) RETURNING id`,
        [TODAY_LIST_NAME, "リスト管理のかけるリストを、所有者ごとに毎日入れます（自動）。閉じると「かける」は今までの出し方に戻ります", "自動（かけるリスト）"])).rows[0].id;
      const src = (await P().query(`SELECT t.list_id FROM mc_call_talks t JOIN mc_call_lists l ON l.id=t.list_id WHERE t.active AND NOT l.closed AND NOT l.stock AND l.biz=$1 AND l.id <> $2 GROUP BY t.list_id ORDER BY max(t.created_at) DESC LIMIT 1`, [BIZ, id])).rows[0];
      if (src) await saveTalks(id, (await activeTalks(src.list_id)).map((t) => ({ label: t.label, body: t.body })), "自動（かけるリスト）");
      console.log(`[mccall] 「${TODAY_LIST_NAME}」を作りました（id ${id}${src ? `・トークはリスト ${src.list_id} から写した` : "・トークなし"}）`);
      return id;
    })().finally(() => { _todayListP = null; });
    return _todayListP;
  }
  // ---- BALES のナーチャリングを MOCHICALL へ引き継ぐ（2026-11-25 福井さん） ----
  //   「BALES のナーチャリングのうち、ジャッジ・コネクト情報・営業フォロー・次回アクション設定のリードは、すべて MOCHICALL でも引き継ぐ」。
  //   調べたところ、2,833件のうち 2,370件がトークの無い「BALES：すべてのリード」に担当なしで置かれ、だれの「かける」にも出ていなかった。
  //   決めごと（福井さん）：
  //   ・担当は BALES の所有者（kinbot で割り振り直していればそちら）。所有者が MOCHICALL を使い始めるまでは引き継がない
  //     （＝MOCHICALL で60日以内にかけた、または14日以内に今日かけるリストを受け取った人だけ。未割り振りの分は引き継がない）
  //   ・引き継いだ分は全部すぐ「かける」に出す（今日かけるリストの人も、今日の分と並べて出す）
  //   ・BALES の次回アクションは MOCHICALL の掛け直しに写す。先の予定はその時刻に、過ぎた予定は最近過ぎた順に出す。
  //     90日より前に過ぎた予定は「予定なし」と同じ扱いにする（何年も前の予定が毎日先頭に来ないように）
  //   ・お断り・アポ獲得も含める。MOCHICALL で終わったリード・キャリミキのリストのリード・アプローチ禁止は動かさない
  //   入れ先は、トークを写した「BALES 引き継ぎ（ナーチャリング）」のリスト（今日かけるリストにあるものは、そのまま置く）。
  //   2026-11-30 福井さん「BALES のナーチャリングは全件 SHOBO のリストに移行。300件を超えても所有者のまま」：
  //   MOCHICALL をまだ使っていない MOCHICA の人にも所有者の担当で引き継ぐ。当たる人がいない所有者・未割り振りの分も、
  //   担当は変えずにトークのあるリストへ移す
  //   1人の手持ちの上限（2026-11-30 に300件にしていた）は 2026-12-10 にやめた（福井さん「網羅的に上限撤廃」）。件数を見ずに所有者へ渡す。
  //   新しい定期処理は足さず、BALES の見張り・取り込みが届いたとき（applyBalesCalls の続き）と、起動のあと1回だけ動く。AI・有料 API は使わない
  const HANDOVER_LIST_NAME = "BALES 引き継ぎ（ナーチャリング）";
  const HANDOVER_STALE_DAYS = 90;
  let _handoverListP = null;
  async function handoverList() {
    const r = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE handover_src AND biz=$1 ORDER BY id LIMIT 1`, [BIZ])).rows[0];
    if (r) return r.closed ? null : r.id;   // 閉じたら引き継ぎを止める（止めたいときの切り替え）
    if (!_handoverListP) _handoverListP = (async () => {
      const id = (await P().query(`INSERT INTO mc_call_lists (name, note, members, created_by, handover_src) VALUES ($1,$2,'{}',$3,true) RETURNING id`,
        [HANDOVER_LIST_NAME, "BALES のジャッジ・コネクト情報・営業フォロー・次回アクションのあるリードを、所有者の担当で自動で引き継ぎます。閉じると引き継ぎを止めます", "自動（BALES 引き継ぎ）"])).rows[0].id;
      const from = await copyLatestTalk(id, "自動（BALES 引き継ぎ）").catch(() => null);
      console.log(`[mccall] 「${HANDOVER_LIST_NAME}」を作りました（id ${id}・トーク：${from ? `「${from}」から写した` : "なし"}）`);
      return id;
    })().finally(() => { _handoverListP = null; });
    return _handoverListP;
  }
  // BALES の所有者 → 引き継ぐ人（メール）。MOCHICALL を使っている人だけ。同じ所有者に2人当たるときは引き継がない
  //   all（2026-11-30 福井さん「BALES のナーチャリングは全件 SHOBO のリストに。300件を超えても所有者のまま」）：
  //   MOCHICALL をまだ使っていない MOCHICA の人（名簿・インターン）にも当てる。同じ所有者に2人当たるときは、使っている人が1人ならその人
  async function handoverOwners(bm, { all = false } = {}) {
    const vals = await mcBalesValues(bm.listKey, bm.col).catch(() => []);
    const every = await everyoneNames();
    const reg = await loadPeople().catch(() => new Map());
    //   使っている＝60日以内に MOCHICALL でかけた、または14日以内に今日かけるリストを受け取った（＝「かける」を開いた）人。
    //   かけた記録だけで見ると、開いて今日の分を受け取ったばかりの人（趙さん・小賀坂さん）が外れていたため
    const since = new Date(Date.now() + 9 * 3600e3 - 14 * 86400e3).toISOString().slice(0, 10);
    const active = new Set((await P().query(`SELECT DISTINCT lower(caller) AS e FROM mc_call_logs WHERE caller IS NOT NULL AND created_at >= now() - interval '60 days'
      UNION SELECT DISTINCT lower(assigned_to) FROM mc_call_leads WHERE assigned_to IS NOT NULL AND today_day >= $1`, [since])).rows.map((r) => r.e));
    const mc = all ? await mochicaSet().catch(() => new Set()) : new Set();
    const claim = new Map();
    for (const x of await listUsers().catch(() => [])) {
      const e = String((x && x.email) || "").toLowerCase(); if (!e) continue;
      if (!active.has(e) && !(all && (mc.has(e) || (await isMcIntern(e).catch(() => false))))) continue;
      const forms = new Set([foldPersonName(x.name)].filter(Boolean));
      for (const p of MCDASH_ROSTER.is) if (rosterEmailOf(reg, "is", p.sf) === e || rosterHit(x.name, [p])) for (const f of rosterForms(p)) forms.add(f);
      const o = pickBalesOwner(forms, vals, every); if (o) claim.set(o, [...(claim.get(o) || []), e]);
    }
    const one = (es) => { if (es.length === 1) return es[0]; const a = es.filter((e) => active.has(e)); return a.length === 1 ? a[0] : null; };
    //   管理者が担当を全部外した人（mcHoldStop）には引き継がない（2026-12-01）
    const stop = new Set((await getSettings().catch(() => ({}))).mcHoldStop || []);
    return new Map([...claim].filter(([o]) => !stop.has(o)).map(([o, es]) => [o, one(es)]).filter(([, e]) => e));
  }
  // 1人の手持ち（メール → 件数）。図の「手持ち」と引き継ぎの上限で同じ数え方にする
  async function mcHoldCounts() {
    return new Map((await P().query(`SELECT lower(c.assigned_to) AS e, count(*)::int AS n FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
      WHERE c.biz = $1 AND c.assigned_to IS NOT NULL AND NOT c.done AND NOT l.closed AND l.product IS DISTINCT FROM 'careermixer' GROUP BY 1`, [BIZ])).rows.map((r) => [r.e, r.n]));
  }
  // 引き継ぐ順（いっぱいの人に、先に渡す・最後まで残すもの）：種類 → BALES の予定が近い → ホット
  //   2026-11-30 福井さん「リスト割り振りの各種優先順位を編集できるUI」：種類の順と、そのあとの並べ方の順を管理者が直せる（settings.mcAllocPrio.handover）。
  //   種類の見分け方は今までと同じ（コネクト情報 → ジャッジ → 営業フォロー・資料送付 → そのほか の順に当てはめる）。直せるのは「どの種類を先に渡すか」だけ
  const HO_KINDS = [
    { k: "cx", label: "コネクト情報獲得", hit: (r) => /コネクト情報/.test(r.stage || "") },
    { k: "judge", label: "ジャッジ", hit: (r) => /ジャッジ/.test(r.stage || "") },
    { k: "follow", label: "営業フォロー・資料送付", hit: (r) => /(営業フォロー|資料送付)/.test(r.cres || "") },
    { k: "next", label: "次回アクションだけ（そのほか）", hit: () => true },
  ];
  const HO_THEN = [{ k: "near", label: "BALES の予定が近い順" }, { k: "hot", label: "ホット度が高い順" }];
  const HO_DEF = { kinds: HO_KINDS.map((x) => x.k), then: HO_THEN.map((x) => x.k) };
  //   並びの指定を整える：知らない鍵・重なりは捨て、抜けた鍵は既定の順で後ろに足す（どの種類も必ずどこかに並ぶように）
  const cleanOrder = (a, all) => { const s = new Set(all), out = []; for (const k of Array.isArray(a) ? a : []) if (s.has(k) && !out.includes(k)) out.push(k); for (const k of all) if (!out.includes(k)) out.push(k); return out; };
  const handoverOrderOf = (st) => { const h = (st && st.mcAllocPrio && st.mcAllocPrio.handover) || {}; return { kinds: cleanOrder(h.kinds, HO_DEF.kinds), then: cleanOrder(h.then, HO_DEF.then) }; };
  const nurtureKind = (r) => HO_KINDS.find((x) => x.hit(r)).k;
  // dry＝数えるだけ（管理者の下見）。戻り値は所有者ごとの件数と、どう扱ったかの内訳
  let _handoverAt = 0, _handoverRun = null;
  async function nurtureHandover({ dry = false, force = false } = {}) {
    // BALES からの書き込みを止めているあいだは、管理者が押しても引き継がない（BALES の所有者・予約で MOCHICALL の担当・掛け直しを書き換えるため）。下見（dry）は数えるだけなので出す
    if (!dry && balesSyncOff()) return { skipped: "BALES はもう使っていないので、BALES からの引き継ぎは止めています（MOCHICALL のデータを上書きしないため）" };
    if (!dry && _handoverRun) return _handoverRun;
    if (!dry && !force && Date.now() - _handoverAt < 5 * 60e3) return { skipped: "5分以内に動かしたばかり" };   // 見張りは10分ごとに何度も届くので、間を空ける
    // 自動で動くのは、管理者が下見を見て1回目を動かしたあとだけ（mcHandoverOn）。いきなり2千件の担当を書き換えないため
    if (!dry && !force && !(await getSettings().catch(() => ({}))).mcHandoverOn) return { skipped: "まだ1回目を動かしていません（管理者が /api/mccall/nurture-handover を POST）" };
    const run = (async () => {
      const bm = await balesMain(); if (!bm) return { error: "BALES の主のリストがありません" };
      const hid = dry ? ((await P().query(`SELECT id FROM mc_call_lists WHERE handover_src AND NOT closed AND biz=$1 LIMIT 1`, [BIZ])).rows[0] || {}).id || 0 : await handoverList();
      if (hid == null) return { error: `「${HANDOVER_LIST_NAME}」が閉じているので引き継いでいません` };
      const tid = await todayList().catch(() => null);
      const owners = await handoverOwners(bm, { all: true });
      const rows = await mcNurtureTargets(bm.listKey, bm.col);
      await banListOrStop();
      const now = Date.now(), staleMs = HANDOVER_STALE_DAYS * 86400e3, day = todayDay();
      //   優先の高い順に並べる（手持ちがいっぱいに近い人には、この順で渡す）
      const nearOf = (r) => { const t = r.next_at ? new Date(r.next_at).getTime() : NaN; return Number.isFinite(t) && now - t <= staleMs ? Math.abs(t - now) : Infinity; };
      const ho = handoverOrderOf(await getSettings().catch(() => ({})));
      const kRank = new Map(ho.kinds.map((k, i) => [k, i])), rank = new Map(rows.map((r) => [r, kRank.get(nurtureKind(r))]));
      const then = { near: (a, b) => nearOf(a) - nearOf(b), hot: (a, b) => (b.hot || 0) - (a.hot || 0) };
      rows.sort((a, b) => rank.get(a) - rank.get(b) || ho.then.reduce((d, k) => d || then[k](a, b) || 0, 0));   // 予定なし同士（Infinity−Infinity＝NaN）は同じ扱い
      // いま MOCHICALL にあるリード（重複でまとめたものは、まとめ先）
      const sks = rows.map((r) => `${bm.listKey}|${r.row_key}`);
      const map = new Map((await P().query(`SELECT src_key, COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE src='bales' AND src_key = ANY($1) ORDER BY (dup_of IS NULL) DESC, id`, [sks])).rows.reverse().map((r) => [r.src_key, r.id]));
      const ids = [...new Set(map.values())];
      const cur = new Map((ids.length ? (await P().query(`SELECT c.id, c.src, c.src_key, c.done, c.list_id, c.assigned_to, c.today_day, c.next_at, c.handover_at, c.handover_owner,
          (c.locked_by IS NOT NULL AND c.locked_at >= now() - interval '10 minutes') AS busy, c.locked_by, l.product, l.stock, l.closed
        FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id = ANY($1)`, [ids])).rows : []).map((r) => [r.id, r]));
      const callable = await listsWithTalk([...new Set([...cur.values()].map((c) => c.list_id))]);
      const per = new Map(); const tally = (o, k) => { const x = per.get(o) || { owner: o, n: 0 }; x.n++; x[k] = (x[k] || 0) + 1; per.set(o, x); };
      const up = [], add = [], seenKey = new Set();
      // BALES の次回アクション → MOCHICALL の掛け直し（先の予定は約束として、最近過ぎた予定は時刻が来た掛け直しとして。90日より前は写さない）
      const nextOf = (r) => { const t = r.next_at ? new Date(r.next_at).getTime() : NaN; if (!Number.isFinite(t) || now - t > staleMs) return [null, null];
        return t > now ? [new Date(t), WHY_HUMAN] : [new Date(t), BALES_OVER_WHY]; };
      // MOCHICALL にあるリード c をどうするか決めて up に積む（BALES の行から見つけたものと、重複で別の形で入っていたものの両方で使う）
      const decide = (c, o, u, nAt, nWhy, cl) => {
        if (c.done) return tally(o, "done");
        if (c.product === "careermixer") return tally(o, "careermixer");
        const k = `${c.src}\u0000${c.src_key}`; if (seenKey.has(k)) return tally(o, "same"); seenKey.add(k);
        const needMove = c.list_id !== tid && (c.stock || c.closed || !cl.has(c.list_id));
        //   当たる人がいない所有者（kinbot に居ない人・未割り振り）の分（2026-11-30 全件移行）：担当は今のまま、
        //   トークの無いリスト（BALES：すべてのリード）・閉じたリストにあるものだけ引き継ぎのリストへ移す（＝SHOBO のリストからかけられる・配れる）
        if (!u) {
          if (!needMove && c.handover_at && c.handover_owner === o) return tally(o, "kept");
          if (c.busy) return tally(o, "busy");
          up.push({ id: c.id, a: c.assigned_to || null, l: needMove ? hid : null, n: !c.handover_at ? nAt : null, w: !c.handover_at ? nWhy : null, o });
          return tally(o, needMove ? "movedNoOwner" : "markedNoOwner");
        }
        const ownerChanged = c.handover_at && c.handover_owner !== o;
        const takeOver = !c.handover_at || ownerChanged || !c.assigned_to;
        const busyOther = (c.busy && String(c.locked_by || "").toLowerCase() !== u) || (c.assigned_to && c.assigned_to !== u && c.today_day === day);
        if (!takeOver && !needMove) return tally(o, c.assigned_to === u ? "kept" : "keptOther");
        if (busyOther) return tally(o, "busy");   // ほかの人が開いている・今日の分でかけている：次の回にする
        up.push({ id: c.id, a: takeOver ? u : c.assigned_to, l: needMove ? hid : null, n: !c.handover_at ? nAt : null, w: !c.handover_at ? nWhy : null, o });
        tally(o, takeOver ? (c.assigned_to && c.assigned_to !== u ? "reassigned" : "assigned") : "moved");
      };
      rows.forEach((r, i) => {
        const o = String(r.owner || "").trim() || "（未割り振り）", u = owners.get(o);
        if (approachBanHitSync({ company: r.company, phone: r.phone, leadId: r.lid })) return tally(o, "banned");
        const id = map.get(`${bm.listKey}|${r.row_key}`), c = id ? cur.get(id) : null;
        const [nAt, nWhy] = nextOf(r);
        if (!c) {
          add.push({ r, o, u, nAt, nWhy, i }); return tally(o, "add");
        }
        decide(c, o, u, nAt, nWhy, callable);
      });
      const out = { dry, list: hid, targets: rows.length, owners: [...per.values()].sort((a, b) => b.n - a.n), updated: 0, added: 0, dupTaken: 0 };
      if (dry) {
        out.plan = { update: up.length, add: add.length };
        return out;
      }
      // 新しく入れる。同じ会社が別の形ですでに MOCHICALL にあって入れられないときは、そのリードを引き継ぐ（2026-11-25：1回目で40件中34件がこれだった）
      const dupOf = [];
      for (const a of add) {
        const { r, u, o, nAt, nWhy } = a;
        const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: r.company, phone: r.phone, person: r.person, srcKey: `${bm.listKey}|${r.row_key}`, lid: r.lid,
          extra: { hot: r.hot, assigned_to: u, next_at: nAt, next_why: nWhy, handover_at: new Date(), handover_owner: o } }), hid).catch((e) => ({ error: e.message }));
        if (x.added) out.added++;
        else if (x.dup && x.dup.lead_id) dupOf.push({ ...a, lead: x.dup.lead_id });
      }
      if (dupOf.length) {
        const did = (await P().query(`SELECT id, COALESCE(dup_of, id) AS c FROM mc_call_leads WHERE id = ANY($1)`, [dupOf.map((x) => x.lead)])).rows;
        const canon = new Map(did.map((r) => [r.id, r.c]));
        const rowsD = new Map((await P().query(`SELECT c.id, c.src, c.src_key, c.done, c.list_id, c.assigned_to, c.today_day, c.next_at, c.handover_at, c.handover_owner,
            (c.locked_by IS NOT NULL AND c.locked_at >= now() - interval '10 minutes') AS busy, c.locked_by, l.product, l.stock, l.closed
          FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id = ANY($1)`, [[...new Set(canon.values())]])).rows.map((r) => [r.id, r]));
        const clD = await listsWithTalk([...new Set([...rowsD.values()].map((c) => c.list_id))]);
        const n0 = up.length;
        for (const a of dupOf) { const c = rowsD.get(canon.get(a.lead)); if (c) { decide(c, a.o, a.u, a.nAt, a.nWhy, clD); } }
        out.dupTaken = up.length - n0;
      }
      // まとめて書く。終わったリード・ほかの人が開いたばかりのリード・キャリミキのリストのリードは、書く直前にもう一度確かめて動かさない
      for (let i = 0; i < up.length; i += 500) {
        const s = up.slice(i, i + 500);
        const x = await P().query(`UPDATE mc_call_leads c SET assigned_to = u.a,
            list_id = CASE WHEN u.l IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id = u.l AND d.src = c.src AND d.src_key = c.src_key AND d.id <> c.id) THEN u.l ELSE c.list_id END,
            talk_label = CASE WHEN u.l IS NOT NULL AND u.l <> c.list_id THEN NULL ELSE c.talk_label END,
            next_at = CASE WHEN c.handover_at IS NULL AND c.next_at IS NULL AND u.n IS NOT NULL THEN u.n ELSE c.next_at END,
            next_why = CASE WHEN c.handover_at IS NULL AND c.next_at IS NULL AND u.n IS NOT NULL THEN u.w ELSE c.next_why END,
            handover_at = COALESCE(c.handover_at, now()), handover_owner = u.o,
            handover_prev = COALESCE(c.handover_prev, jsonb_build_object('assigned_to', c.assigned_to, 'list_id', c.list_id, 'next_at', c.next_at, 'next_why', c.next_why))
          FROM unnest($1::int[], $2::text[], $3::int[], $4::timestamptz[], $5::text[], $6::text[]) AS u(id, a, l, n, w, o)
          WHERE c.id = u.id AND NOT c.done AND (c.locked_by IS NULL OR c.locked_by = u.a OR c.locked_at < now() - interval '10 minutes') AND ${NOT_IN_CM("c.list_id")}`,
          [s.map((x) => x.id), s.map((x) => x.a), s.map((x) => x.l), s.map((x) => x.n), s.map((x) => x.w), s.map((x) => x.o)]);
        out.updated += x.rowCount;
      }
      // 引き継いだ人を入れ先のリストのメンバーにする（その人の「かける」にリストが出るように）。ほかの人には出さない
      const mem =(await P().query(`SELECT DISTINCT assigned_to AS e FROM mc_call_leads WHERE list_id=$1 AND assigned_to IS NOT NULL`, [hid])).rows.map((r) => r.e);
      await P().query(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [hid, mem.length ? mem : ["-"]]);
      _handoverAt = Date.now();
      console.log(`[mccall] BALES のナーチャリングを引き継ぎました：対象 ${rows.length}件・書き換え ${out.updated}件（うち重複で別の形にあったもの ${out.dupTaken}件）・新しく入れた ${out.added}件 ${JSON.stringify(out.owners.map((x) => `${x.owner}:${x.n}`))}`);
      return out;
    })();
    if (dry) return run;
    _handoverRun = run.finally(() => { _handoverRun = null; });
    return _handoverRun;
  }
  // 1人の担当を300件までにそろえる処理は 2026-12-10 にやめた（福井さん「300件上限は撤廃してください」「網羅的に上限撤廃」）。
  //   引き継ぎのあとに毎時動かしていたのもやめた。前にそろえて外した担当を戻す（POST {undo:true}）だけ残す
  _handoverFn = () => nurtureHandover();
  setTimeout(() => { nurtureHandover().catch((e) => console.warn("[mccall] ナーチャリングを引き継げませんでした:", e.message)); }, 90e3).unref?.();
  app.get("/api/mccall/hold-cap", adminOnly(async (req, res) => { res.json({ ok: true, off: true, note: "手持ちの上限はなくなりました（2026-12-10）" }); }));
  app.post("/api/mccall/hold-cap", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (!b.undo) return res.status(410).json({ error: "手持ちの上限（300件）はなくなりました。そろえる処理はもう動きません（前に外した担当を戻すときは undo を送ってください）" });
    const r = await mcHoldCapUndo();
    console.log(`[mccall] 前に300件にそろえて外した担当を戻しました by ${me(req)}`);
    res.json({ ok: true, ...r });
  }));
  // 管理者：その人の担当を全部外して未割り振りへ戻し、メンバー別からも外す（2026-12-01 福井さん）。
  //   GET ?name=＝数えるだけ、POST {name}＝外す、POST {name, undo:true}＝この処理で外した担当を戻す
  app.get("/api/mccall/member-clear", adminOnly(async (req, res) => { res.json({ ok: true, ...(await mcBalesClearMember(String(req.query.name || ""), { dry: true })) }); }));
  app.post("/api/mccall/member-clear", adminOnly(async (req, res) => {
    const b = req.body || {};
    const r = await mcBalesClearMember(String(b.name || ""), { undo: !!b.undo });
    console.log(`[mccall] ${r.name} の担当を全部${b.undo ? "戻しました" : "外しました"}（${r.undo ? r.n : r.released}件）by ${me(req)}`);
    res.json({ ok: true, ...r });
  }));
  // 管理者の下見と、すぐ動かす（GET＝数えるだけ、POST＝引き継ぐ。POST したあとは自動でも動く）
  app.get("/api/mccall/nurture-handover", adminOnly(async (req, res) => { res.json({ ok: true, on: !!(await getSettings().catch(() => ({}))).mcHandoverOn, ...(await nurtureHandover({ dry: true })) }); }));
  app.post("/api/mccall/nurture-handover", adminOnly(async (req, res) => {
    const r = await nurtureHandover({ force: true });
    if (!r.error && !r.skipped) await saveSettings({ mcHandoverOn: true });
    console.log(`[mccall] ナーチャリングの引き継ぎを動かしました by ${me(req)}`);
    res.json({ ok: true, ...r });
  }));
  // 移行の把握図（2026-11-30 福井さん「BALES からの移行把握図解を今回も」）：BALES のナーチャリング1件ずつが MOCHICALL でどこにあるかを数える（読むだけ）。
  //   行＝「BALES の所有者|行き先|件数|今かけられる|掛け直し待ち|終わった|引き継ぎのリスト|今日かけるリスト|コネクト|ジャッジ|営業フォロー・資料送付|次回アクションだけ」
  //   行き先＝担当者の名前／担当なし（SHOBO のリスト）／担当なし・トークなし（止まっている）／キャリミキ／アプローチ禁止／MOCHICALL に無い
  async function nurtureMap() {
    const bm = await balesMain(); if (!bm) return { error: "BALES の主のリストがありません" };
    const rows = await mcNurtureTargets(bm.listKey, bm.col);
    await banListOrStop();
    const sks = rows.map((r) => `${bm.listKey}|${r.row_key}`);
    const leads = new Map((sks.length ? (await P().query(`SELECT c.src_key, d.done, d.assigned_to, d.next_at, d.list_id, l.product, l.stock, l.closed, l.handover_src, l.today_src
        FROM mc_call_leads c JOIN mc_call_leads d ON d.id = COALESCE(c.dup_of, c.id) JOIN mc_call_lists l ON l.id = d.list_id
        WHERE c.src = 'bales' AND c.src_key = ANY($1) ORDER BY (c.dup_of IS NULL)`, [sks])).rows : []).map((r) => [r.src_key, r]));
    const callable = await listsWithTalk([...new Set([...leads.values()].map((c) => c.list_id))]);
    const names = await nameMap(), now = Date.now();
    const agg = new Map(), eg = new Map();
    for (const r of rows) {
      const o = String(r.owner || "").trim() || "未割り振り", c = leads.get(`${bm.listKey}|${r.row_key}`);
      const stg = /コネクト情報/.test(r.stage || "") ? 0 : /ジャッジ/.test(r.stage || "") ? 1 : /(営業フォロー|資料送付)/.test(r.cres || "") ? 2 : 3;
      let d;
      if (approachBanHitSync({ company: r.company, phone: r.phone, leadId: r.lid })) d = "アプローチ禁止";
      else if (!c) d = "MOCHICALL に無い";
      else if (c.product === "careermixer") d = "キャリミキ";
      else if (c.assigned_to) d = names.get(String(c.assigned_to).toLowerCase()) || "kinbot外の人";
      else d = !c.closed && !c.stock && callable.has(c.list_id) ? "担当なし（SHOBO のリスト）" : "担当なし・トークなし（止まっている）";
      const k = `${o}|${d}`, x = agg.get(k) || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      x[0]++;
      if (c) { if (c.done) x[3]++; else if (c.next_at && new Date(c.next_at).getTime() > now) x[2]++; else x[1]++; if (c.handover_src) x[4]++; if (c.today_src) x[5]++; }
      x[6 + stg]++; agg.set(k, x);
      const e = eg.get(k) || []; if (e.length < 5 && r.company) { e.push(r.company); eg.set(k, e); }
    }
    const hold = [...(await mcHoldCounts())].map(([e, n]) => `${names.get(e) || "kinbot外の人"}|${n}`);
    return { at: new Date().toISOString(), list: bm.listKey, targets: rows.length, on: !!(await getSettings().catch(() => ({}))).mcHandoverOn,
      rows: [...agg].sort((a, b) => b[1][0] - a[1][0]).map(([k, x]) => `${k}|${x.join("|")}`), eg: Object.fromEntries(eg), mcHold: hold };
  }
  app.get("/api/mccall/nurture-map", adminOnly(async (req, res) => { res.json({ ok: true, ...(await nurtureMap()) }); }));
  // ---- 今日かける分の選び方（全力でアポ・バランス・コールド育成）は 2026-12-10 にやめた（福井さん「割り振り枠の概念はなくしてほしい」） ----
  //   いまは全員が同じ1本の並び（約束の日 → アポ確率 → 接続率）で、補充は人の間で交互に配る（db.js mcTodayHold・server/mcfair.js）。
  //   古い画面が読みに来ても壊れないように、GET は「選び方なし」を返す。前に決めた settings.mcTodayMode は消さずに残す（読まないだけ）
  app.get("/api/mccall/today-mode", guard(async (req, res) => {
    res.json({ ok: true, admin: isAdmin(req), off: true, modes: {}, map: {} });
  }));
  // ---- 割り振りの優先順位（2026-11-30 福井さん「リスト管理でリスト割り振りの各種優先順位を編集できるUI」。直せるのは管理者だけ） ----
  //   BALES からの引き継ぎで渡す順（種類の順・そのあとの並べ方の順）。
  //   （前は「① 今日かける分の枠の割合（選び方ごと）」もここで直していたが、2026-12-10 に枠をやめた。前に保存した割合は settings に残るが読まない）
  //   settings.mcAllocPrio に残し、直す前の中身を mcAllocPrioPrev に1つだけ残す（間違えたときに戻せるように）。
  //   次の引き継ぎ（5分に1回まで）から効く。数え直しや作り直しはここではしない
  const allocPrioView = (st, req) => ({ ok: true, admin: isAdmin(req),
    handover: handoverOrderOf(st), handoverDef: HO_DEF, kinds: HO_KINDS.map(({ k, label }) => ({ k, label })), then: HO_THEN,
    by: (st.mcAllocPrio || {}).by || "", at: (st.mcAllocPrio || {}).at || null, hasPrev: !!st.mcAllocPrioPrev });
  app.get("/api/mccall/alloc-prio", guard(async (req, res) => { res.json(allocPrioView(await getSettings().catch(() => ({})), req)); }));
  app.put("/api/mccall/alloc-prio", adminOnly(async (req, res) => {
    const b = req.body || {}, st = await getSettings().catch(() => ({}));
    const h = b.handover || {};
    const handover = { kinds: cleanOrder(h.kinds, HO_DEF.kinds), then: cleanOrder(h.then, HO_DEF.then) };
    //   割合（ratios）は 2026-12-10 にやめたので受け取らない。前に保存した値はそのまま持ち越す（戻すときのため）
    await saveSettings({ mcAllocPrio: { ratios: (st.mcAllocPrio || {}).ratios || {}, handover, by: me(req), at: new Date().toISOString() }, mcAllocPrioPrev: st.mcAllocPrio || { ratios: {}, handover: HO_DEF } });
    console.log(`[mccall] 割り振りの優先順位を変えました：引き継ぎ ${handover.kinds.join(">")}・${handover.then.join(">")} by ${me(req)}`);
    res.json(allocPrioView(await getSettings().catch(() => ({})), req));
  }));
  //   1つ前に戻す（戻したあとの「1つ前」は、戻す前の中身＝もう一度押すと元に戻る）
  app.post("/api/mccall/alloc-prio/undo", adminOnly(async (req, res) => {
    const st = await getSettings().catch(() => ({}));
    if (!st.mcAllocPrioPrev) return res.status(400).json({ error: "戻せる前の設定がありません" });
    await saveSettings({ mcAllocPrio: { ...st.mcAllocPrioPrev, by: me(req), at: new Date().toISOString() }, mcAllocPrioPrev: st.mcAllocPrio || null });
    console.log(`[mccall] 割り振りの優先順位を1つ前に戻しました by ${me(req)}`);
    res.json(allocPrioView(await getSettings().catch(() => ({})), req));
  }));
  //   選び方を変える（2026-12-10 にやめた）：古い画面から送られても何も変えず、やめたことを伝える
  app.post("/api/mccall/today-mode", adminOnly(async (req, res) => {
    res.status(410).json({ error: "選び方（全力でアポ・バランス・コールド育成）はなくなりました。全員が同じ並び（アポ確率→接続率）で、補充は人の間で交互に配ります。画面を読み込み直してください" });
  }));
  // ---- 今週（移行期間）の切り替え：昨日引き継いだうち、コネクト情報獲得・ジャッジ以外を元に戻す（2026-11-26 福井さん） ----
  //   「今週は BALES から持ってくるリストを精査する週。MOCHICALL で配るのは未割り振り・SF リード・過去失注から。
  //    週末に BALES のコネクト情報獲得とジャッジを丸ごと所有者の担当で移す」。そのため、
  //   ・コネクト情報獲得・ジャッジの分は残す（週末にどのみち所有者へ移すため）
  //   ・それ以外（営業フォロー・次回アクションだけで入った分）は、引き継ぐ前の担当・リスト・掛け直しに戻す（handover_prev）
  //   ・引き継いだあとにかけ始めた（その人が記録した）リードは、その人の約束を消さないよう戻さない
  //   ・BALES の行が見つからないもの（重複で別の形にあったものなど）は、決めきれないので戻さない（件数は出す）
  //   ・自動の引き継ぎは週末まで止める（mcHandoverOn を外す。週末に管理者が POST /api/mccall/nurture-handover で、コネクト情報獲得・ジャッジだけを移す）
  //   GET＝数えるだけ、POST＝戻す
  async function handoverRevert(dry) {
    const rows = (await P().query(`SELECT c.id, c.done, c.handover_prev, c.list_id, c.last_at, c.handover_at,
        (c.locked_by IS NOT NULL AND c.locked_at >= now() - interval '10 minutes') AS busy,
        b.row_key IS NOT NULL AS found, COALESCE(b.data->>'lastLeadStageName', '') AS stage
      FROM mc_call_leads c
      LEFT JOIN mochica_bales_lists l ON c.src = 'bales' AND l.list_key = ${listKeyOfLead("c")}
      LEFT JOIN mochica_bales_rows b ON b.list_key = l.list_key AND b.run_at = l.run_at AND b.row_key = ${rowKeyOfLead("c")}
      WHERE c.biz = $1 AND c.handover_at IS NOT NULL`, [BIZ])).rows;
    const bm = await balesMain();
    const home = bm ? ((await P().query(`SELECT id FROM mc_call_lists WHERE bales_key = $1 ORDER BY id LIMIT 1`, [bm.listKey])).rows[0] || {}).id || null : null;
    const out = { handed: rows.length, keep: 0, revert: 0, called: 0, unknown: 0, done: 0, busy: 0, reverted: 0 };
    const back = [];
    for (const r of rows) {
      if (/(ジャッジ|コネクト情報)/.test(r.stage)) { out.keep++; continue; }
      if (!r.found) { out.unknown++; continue; }
      if (r.done) { out.done++; continue; }
      if (r.last_at && new Date(r.last_at) >= new Date(r.handover_at)) { out.called++; continue; }
      if (r.busy) { out.busy++; continue; }
      const p = r.handover_prev || null;
      back.push({ id: r.id, a: p ? p.assigned_to || null : null, l: p && p.list_id ? Number(p.list_id) : home, n: p ? p.next_at || null : null, w: p ? p.next_why || null : null });
      out.revert++;
    }
    out.home = home;
    if (dry) return out;
    for (let i = 0; i < back.length; i += 500) {
      const s = back.slice(i, i + 500);
      const x = await P().query(`UPDATE mc_call_leads c SET assigned_to = u.a,
          list_id = CASE WHEN u.l IS NOT NULL AND EXISTS (SELECT 1 FROM mc_call_lists ll WHERE ll.id = u.l)
            AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id = u.l AND d.src = c.src AND d.src_key = c.src_key AND d.id <> c.id) THEN u.l ELSE c.list_id END,
          talk_label = CASE WHEN u.l IS NOT NULL AND u.l <> c.list_id THEN NULL ELSE c.talk_label END,
          next_at = u.n, next_why = u.w, handover_at = NULL, handover_owner = NULL, handover_prev = NULL
        FROM unnest($1::int[], $2::text[], $3::int[], $4::timestamptz[], $5::text[]) AS u(id, a, l, n, w)
        WHERE c.id = u.id AND NOT c.done AND (c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')
          AND (c.last_at IS NULL OR c.last_at < c.handover_at)`,
        [s.map((x) => x.id), s.map((x) => x.a), s.map((x) => x.l), s.map((x) => x.n), s.map((x) => x.w)]);
      out.reverted += x.rowCount;
    }
    await saveSettings({ mcHandoverOn: false });   // 週末まで自動の引き継ぎを止める
    const hid = ((await P().query(`SELECT id FROM mc_call_lists WHERE handover_src AND biz=$1 LIMIT 1`, [BIZ])).rows[0] || {}).id;
    if (hid) { const mem = (await P().query(`SELECT DISTINCT assigned_to AS e FROM mc_call_leads WHERE list_id=$1 AND assigned_to IS NOT NULL`, [hid])).rows.map((r) => r.e);
      await P().query(`UPDATE mc_call_lists SET members=$2 WHERE id=$1`, [hid, mem.length ? mem : ["-"]]); }
    console.log(`[mccall] 引き継ぎのうちコネクト情報獲得・ジャッジ以外を元に戻しました：${JSON.stringify(out)}`);
    return out;
  }
  app.get("/api/mccall/nurture-handover/revert", adminOnly(async (req, res) => { res.json({ ok: true, ...(await handoverRevert(true)) }); }));
  app.post("/api/mccall/nurture-handover/revert", adminOnly(async (req, res) => {
    const r = await handoverRevert(false); console.log(`[mccall] 引き継ぎを戻しました by ${me(req)}`); res.json({ ok: true, ...r });
  }));
  // はがされた追いかけを、約束した人へ戻す（2026-12-10 福井さん「松村物産が足立の追いかけリストなのに岩浪に割り振られていました。修正してください」）。
  //   対象：終わっていない BALES のリードで、人が決めた掛け直し（追いかけ）が残っていて、
  //     ①その約束を決めた記録がいちばん新しい（あとでだれもかけていない）②約束した人と今の担当が違う ③約束のあとで別のリストへ移されている（今日の分の写しで付け替わった形）
  //   戻すのは担当と、約束したときのリスト（開いていて、同じ会社がまだ入っていないときだけ）。今日の印は外す。架電の記録・約束の時刻は変えない。
  //   GET＝下見（何も変えない）。POST { expect }＝下見と同じ件数のときだけ戻す（下見のあとに変わった分まで黙って戻さないため）。管理者だけ
  const PEELED_SQL = `SELECT c.id, c.company, c.assigned_to AS now_to, g.caller AS back_to, c.list_id, g.list_id AS back_list, c.next_at,
        (bl.id IS NOT NULL AND NOT bl.closed AND NOT EXISTS (SELECT 1 FROM mc_call_leads d WHERE d.list_id = g.list_id AND d.src = c.src AND d.src_key = c.src_key)) AS list_ok
      FROM mc_call_leads c
      JOIN LATERAL (SELECT g.caller, g.list_id, g.next_at FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC, g.id DESC LIMIT 1) g ON true
      LEFT JOIN mc_call_lists bl ON bl.id = g.list_id
      WHERE c.biz = $1 AND c.src = 'bales' AND NOT c.done AND c.dup_of IS NULL AND c.assigned_to IS NOT NULL
        AND c.next_at IS NOT NULL AND c.next_why = $2 AND g.next_at IS NOT NULL AND abs(extract(epoch FROM c.next_at - g.next_at)) < 60
        AND g.caller IS NOT NULL AND lower(g.caller) <> lower(c.assigned_to) AND g.list_id IS NOT NULL AND g.list_id <> c.list_id
        AND c.last_at > now() - interval '30 days' AND (c.locked_by IS NULL OR c.locked_at < now() - interval '10 minutes')
      ORDER BY c.id`;
  app.get("/api/mccall/nurture-peeled", adminOnly(async (req, res) => {
    const rows = (await P().query(PEELED_SQL, [BIZ, WHY_HUMAN])).rows;
    const names = await nameMap();
    res.json({ ok: true, n: rows.length, items: rows.map((r) => ({ id: r.id, company: r.company, now: names.get(r.now_to) || r.now_to, back: names.get(String(r.back_to).toLowerCase()) || r.back_to,
      next_at: r.next_at, list: r.list_id, backList: r.list_ok ? r.back_list : null })) });
  }));
  app.post("/api/mccall/nurture-peeled", adminOnly(async (req, res) => {
    const expect = parseInt((req.body || {}).expect, 10);
    if (!Number.isInteger(expect)) return res.status(400).json({ error: "先に下見（GET）をして、その件数を expect に入れてください" });
    const rows = (await P().query(PEELED_SQL, [BIZ, WHY_HUMAN])).rows;
    if (rows.length !== expect) return res.status(409).json({ error: `下見のあとで件数が変わりました（下見 ${expect}件 → いま ${rows.length}件）。もう一度下見してください`, n: rows.length });
    let n = 0;
    for (const r of rows) {
      const toList = r.list_ok ? r.back_list : r.list_id;
      const u = await P().query(`UPDATE mc_call_leads SET assigned_to = $2, list_id = $3, talk_label = CASE WHEN list_id = $3 THEN talk_label ELSE NULL END, today_day = NULL, today_ord = NULL
          WHERE id = $1 AND NOT done AND lower(assigned_to) = lower($4)`, [r.id, String(r.back_to).toLowerCase(), toList, r.now_to]);
      n += u.rowCount;
    }
    console.log(`[mccall] はがされた追いかけを約束した人へ戻しました：${n}件（${rows.map((r) => `${r.company}→${r.back_to}`).slice(0, 20).join("・")}）by ${me(req)}`);
    res.json({ ok: true, n });
  }));

  // その人の今日の分を MOCHICALL に入れる（担当を付け、today_day に今日の日付）。同じ日の同じ中身なら10分に1回だけ（ほかの人が開いていて移せなかった分を拾い直す）
  const _todayMeas = new Map();   // メール → { day, map: リードの id → { name, at }, grps: グループの番号 → { id, name, at, ids } }（施策の会社。返事に載せないので res とは別に持つ）
  const _todaySync = new Map(), NEW_PER_SYNC = Math.max(1, parseInt(process.env.MC_NEW_PER_SYNC, 10) || 150);
  async function syncToday(u, owner, bm, tid) {
    const day = todayDay();
    const t = await mcBalesToday(bm.listKey, { col: bm.col, val: owner }); if (!t) return null;
    const ck = `${day}|${bm.listKey}|${owner}|${tid}|${t.made_at ? new Date(t.made_at).getTime() : ""}`, prev = _todaySync.get(u);
    if (prev && prev.ck === ck && Date.now() - prev.at < 10 * 60 * 1000) return prev.res;
    //   主のリストの分（keys）と、人に足したリストの分（ext＝[[list_key, row_key]]・2026-11-25）を同じ形（[list_key, row_key]）にそろえて入れる
    const pairs0 = [...(t.keys || []).map((k) => [bm.listKey, k]), ...(Array.isArray(t.ext) ? t.ext : []).map((x) => [String(x[0]), String(x[1])])];
    //   受け口の関所（2026-12-15）：今日の分は保存のときに関所を通しているが、前に作った分・そのあと条件外になった会社もここで止める（MOCHICALL に移さない）
    const gk = pairs0.length && !mcGateOff() ? await mcGateRows(pairs0.map(([l, k]) => ({ l, k })), { stage: "sync", member: owner, log: "tally" }) : null;
    const gBad = new Set(gk ? gk.ng.map((x) => `${x.l}	${x.k}`) : []);
    //   今日もうかけた会社は外さない（「かける」にはもう出ないが、外すと今日かけた数・かけ先分析の数が消えるため。今日の分の保存と同じ決まり）
    if (gBad.size) {
      const ngk = gk.ng.map((x) => `${x.l}|${x.k}`);
      const done = await P().query(`SELECT src_key AS sk FROM mc_call_leads WHERE src = 'bales' AND src_key = ANY($1::text[]) AND last_at >= $2
          UNION SELECT r.list_key || '|' || r.row_key FROM mochica_bales_rows r JOIN unnest($3::text[], $4::text[]) AS x(lk, rk) ON r.list_key = x.lk AND r.row_key = x.rk
          WHERE left(COALESCE(r.data->>'lastCalledAt',''), 10) = $5`, [ngk, jstDayStart(), gk.ng.map((x) => x.l), gk.ng.map((x) => x.k), day])
        .catch((e) => { console.warn("[mccall] 関所：今日かけた会社を読めませんでした（条件外は移しません）", e.message); return { rows: [] }; });
      for (const r of done.rows) { const i = String(r.sk).indexOf("|"); gBad.delete(`${String(r.sk).slice(0, i)}\t${String(r.sk).slice(i + 1)}`); }
    }
    const pairs = pairs0.filter(([l, k]) => !gBad.has(`${l}	${k}`));
    const sks = pairs.map(([l, k]) => `${l}|${k}`);
    // 今日の分が0件で作られたときは、今日かけるリストの出し方をやめて今までの出し方（担当のリストすべて）に戻す（2026-11-25 福井さん「今かける企業はありません」で架電が止まった）。
    //   0件のまま今日かけるリストの出し方を続けると「かける」が空になり、インターンが1社もかけられず止まる。
    //   このとき今日の印も消さない（主のリストの判定が一時的にずれただけなら、直ったときにそのまま戻れるように）。人に足したリストの分があれば0件ではない
    if (!pairs.length) {
      console.warn(`[mccall] かけるリスト ${u}（${owner}）が0件で作られました（リスト ${bm.listKey}）。今までの出し方で出します`);
      _todaySync.set(u, { ck, at: Date.now(), res: null }); return null;
    }
    const ex = sks.length ? (await P().query(`SELECT id, src_key, dup_of FROM mc_call_leads WHERE src='bales' AND src_key = ANY($1) ORDER BY (dup_of IS NULL) DESC, id`, [sks])).rows : [];
    const found = new Map(); for (const r of ex) if (!found.has(r.src_key)) found.set(r.src_key, r.dup_of || r.id);
    const ids = [...found.values()]; let added = 0, banned = 0;
    //   まだ MOCHICALL にいない会社は、1回に NEW_PER_SYNC 件まで（並びの上から）入れる。かけるリストは切り出さず全部なので、初めて開く朝に300件を一度に入れて「かける」を待たせないため。
    //   残りは1分後の次の読み込みで続きを入れる（上のほうの会社からかけるので、先に入れた分で足りる）
    const missAll = pairs.filter(([l, k]) => !found.has(`${l}|${k}`)), miss = missAll.slice(0, NEW_PER_SYNC), partial = missAll.length > miss.length;
    if (miss.length) {
      await banListOrStop();
      const rows = (await P().query(`SELECT list_key, row_key, data, hot, sf->'lead'->>'id' AS lid FROM mochica_bales_rows
        WHERE (list_key, row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b))`, [miss.map((x) => x[0]), miss.map((x) => x[1])])).rows;
      for (const r of rows) {
        const f = fromBales(r.data || {});
        const c = balesCarry(r.data || {}), due = c.next_at && Date.parse(c.next_at) <= Date.now() ? c.next_at : null;
        const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: f.company, phone: f.phone, person: f.person, srcKey: `${r.list_key}|${r.row_key}`, lid: r.lid,
          extra: { hot: r.hot, assigned_to: u, next_at: due, next_why: c.next_comment || due ? balesNextWhy(c) : null, attempts: c.attempts }, ctxData: r.data }), tid);
        const sk = `${r.list_key}|${r.row_key}`;
        if (x.added) { added++; ids.push(x.id); found.set(sk, x.id); } else if (x.banned) banned++;
        else if (x.dup && x.dup.lead_id) { const d = (await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE id=$1`, [x.dup.lead_id])).rows[0]; if (d) { ids.push(d.id); found.set(sk, d.id); } }   // 別の取り込みで入っている同じ会社
      }
      if (added) mynaviEnqueue(rows.map((r) => fromBales(r.data || {}).company)).catch((e) => console.error("[mccall] マイナビの調べを始められませんでした", e.message));
    }
    // 今日の分を作り直した（リスト管理の作り直し・担当の付け替え）ときは、外れたリードの今日の印を外す（前の中身が「かける」に残らないように）。
    //   外すのは同じ主のリストから入れたリードだけ（2026-11-25：CSV を足したとき主のリストがそれに切り替わり、朝からの今日の分の印が全部外れて「かける」が空になった。
    //   別のリストで作られた今日の分では、ほかのリストから入れた印を消さない）
    await P().query(`UPDATE mc_call_leads SET today_day=NULL WHERE list_id=$1 AND assigned_to=$2 AND today_day=$3 AND NOT (id = ANY($4::int[]))
      AND src='bales' AND left(src_key, length($5::text) + 1) = $5::text || '|'`, [tid, u, day, [...new Set(ids)], bm.listKey]);
    // 終わったリード（アポ・NG など）と、ほかの人が今開いているリードは動かさない。トークはリストごとなので、移したリードは選び直す
    //   今日の分の並び（today_ord）も一緒に付ける（前の切り出す作り方のときは付けない＝並びは今までどおり）：作ったときの並び（アポ確率→接続率）のまま「かける」が上から出せるように。並びに無い id（重複で別のリードに寄った分）は後ろに付ける
    //   並びは、作ったときの1本の並び（t.order）。無ければ（前の作り方で作った分）主のリスト→足したリストの順
    //   ナーチャリング（追いかけを含む）でほかの人が MOCHICALL で持っている会社は、この人へ付け替えない（2026-12-10 福井さん
    //   「松村物産が足立の追いかけリストなのに岩浪に割り振られていた。リストシャッフル時にナーチャリングのものははがさない」）。
    //   今日の分の作り方（配る・補充）でも外しているが、前に配った分や読み違いがあっても、ここで最後に止める。読めなければ付け替えない側に倒す
    //   持っている人＝担当。担当が空でも人が決めた掛け直しの約束があれば最後にかけた人（mcHolderSql）
    const heldIds = ids.length ? await P().query(`SELECT c.id FROM mc_call_leads c JOIN mochica_bales_rows r ON ${leadOfRow("c", "r")}
        CROSS JOIN LATERAL (SELECT ${mcHolderSql("c")} AS e) h
        WHERE c.id = ANY($1::int[]) AND c.src = 'bales' AND NOT c.done AND h.e IS NOT NULL AND h.e <> lower($2)
          AND ((c.next_at IS NOT NULL AND c.next_why = $3) OR ${mcNurtureSql("r.")})`, [[...new Set(ids)], u, WHY_HUMAN])
      .then((x) => new Set(x.rows.map((r) => r.id))).catch((e) => { console.warn("[mccall] ナーチャリングの持ち主を読めませんでした（ほかの人の担当の会社は付け替えません）", e.message); return null; }) : new Set();
    const held = heldIds || new Set((await P().query(`SELECT id FROM mc_call_leads WHERE id = ANY($1::int[]) AND assigned_to IS NOT NULL AND lower(assigned_to) <> lower($2)`, [[...new Set(ids)], u])).rows.map((r) => r.id));
    if (held.size) console.log(`[mccall] かけるリスト ${u}（${owner}）：ほかの人が持っているナーチャリング・追いかけ ${held.size}件は付け替えませんでした`);
    const ordIds = [], seenO = new Set();
    for (const sk of [...(Array.isArray(t.order) ? t.order : []), ...sks]) { const id = found.get(sk); if (id && !seenO.has(id)) { seenO.add(id); ordIds.push(id); } }
    for (const id of new Set(ids)) if (!seenO.has(id)) { seenO.add(id); ordIds.push(id); }
    if (held.size) for (let i = ordIds.length - 1; i >= 0; i--) if (held.has(ordIds[i])) ordIds.splice(i, 1);
    const mv = ordIds.length ? await P().query(`UPDATE mc_call_leads c SET talk_label = CASE WHEN c.list_id = $2 THEN c.talk_label ELSE NULL END, list_id=$2, assigned_to=$3, today_day=$4, today_ord=${TODAY_CUT ? "NULL" : "u.o::int - 1"}
      FROM unnest($1::int[]) WITH ORDINALITY AS u(id, o)
      WHERE c.id = u.id AND NOT c.done AND c.dup_of IS NULL AND (c.locked_by IS NULL OR c.locked_by=$3 OR c.locked_at < now() - interval '10 minutes') AND ${NOT_IN_CM("c.list_id")}`, [ordIds, tid, u, day]) : { rowCount: 0 };
    // 追いかけ（2026-11-27 福井さん）：今日の分に入れた BALES の次回アクションの会社は、その予定日時を MOCHICALL の掛け直しにする。
    //   時刻がまだ先なら約束（WHY_HUMAN）としてその時刻から「かける」に出し、過ぎていれば時刻が来た掛け直しとして出す（nurtureHandover と同じ決まり）。
    //   MOCHICALL で掛け直しを決めてあるもの（next_at あり）・予定日のあとにかけたもの・本人の担当でないものは触らない
    const fa = t.fu_at && typeof t.fu_at === "object" ? t.fu_at : {}, fuIds = [], fuAt = [];
    for (const [k, at] of Object.entries(fa)) { const id = found.get(`${bm.listKey}|${k}`); if (id && at && !fuIds.includes(id)) { fuIds.push(id); fuAt.push(at); } }
    const fu = fuIds.length ? await P().query(`UPDATE mc_call_leads c SET next_at = u.t, next_why = CASE WHEN u.t > now() THEN $3 ELSE $4 END
        FROM unnest($1::int[], $2::timestamptz[]) AS u(id, t)
        WHERE c.id = u.id AND NOT c.done AND c.next_at IS NULL AND (c.last_at IS NULL OR c.last_at < u.t) AND c.assigned_to = $5`,
      [fuIds, fuAt, WHY_HUMAN, BALES_OVER_WHY, u]).catch((e) => { console.warn("[mccall] 追いかけの時刻を付けられませんでした", e.message); return { rowCount: 0 }; }) : { rowCount: 0 };
    if (fu.rowCount) console.log(`[mccall] かけるリスト ${u}（${owner}）：追いかけ ${fu.rowCount}件に BALES の次回アクションの時刻を付けました`);
    //   施策（管理者が「今日に入れる」で入れたグループ）の会社を覚える：「かける」で先に出し、名前を見せる（2026-12-23）。読めなければ印なし＝今までの並び
    const marks = await mcGrpPushMarks(owner, sks).catch((e) => { console.warn("[mccall] 施策の会社を読めませんでした（いつもの並びで出します）", e.message); return new Map(); });
    const meas = new Map(); for (const [sk, m] of marks) { const id = found.get(sk); if (id && !held.has(id)) meas.set(Number(id), m); }
    //   施策ごとの会社（リストの欄で施策を1つ選んだとき用）。読めなければ前に読んだ分を使う（選んでいる人の「かける」を、施策が終わったと取り違えて戻さないため）
    const grps = await mcGrpPushGroups(owner).catch((e) => { console.warn("[mccall] 施策ごとの会社を読めませんでした（前に読んだ分を使います）", e.message); return (_todayMeas.get(u) || {}).grps || new Map(); });
    _todayMeas.set(u, { day, map: meas, grps });
    const res = { owner, n: pairs.length, ready: mv.rowCount, added, banned, fu_n: t.fu_n || 0, exp: t.exp || 0, due_nurture: t.due_nurture || 0, due_other: t.due_other || 0, pastlost: t.pastlost || 0, newlist: t.newlist || 0, prio_hi: t.prio_hi || 0, ext_n: t.ext_n || 0, made_at: t.made_at };
    if (added || mv.rowCount < res.n) console.log(`[mccall] かけるリスト ${u}（${owner}）：${res.n}件中 ${mv.rowCount}件を「かける」へ（新しく入れた ${added}・禁止 ${banned}）`);
    _todaySync.set(u, { ck, at: partial ? Date.now() - 9 * 60e3 : Date.now(), res }); return res;   // 入れ切れていないときは1分後にまた読む（同じ中身は10分は読み直さないが、続きを早く入れるため）
  }
  // 日中の補充（2026-12-07 福井さん「日中に補充しなおす仕組みを構築して」）：「かける」を開いたとき、今かけられる残りが TOPUP_LOW 件を切っていたら、
  //   今日の分を TODAY_N 件になるまで足す（db.js mcBalesTodayTopUp。入れた会社は動かさず、足すだけ）。
  //   なぜ開いたときか：時計で回す処理を増やさず、実際にかけている人の分だけ数えるため。裏で走らせるので「かける」は待たせない（足した分は次の読み込みで出る）。
  //   同じ人は3分に1回だけ残りを数え、足せなかったときは30分あける（手持ちが尽きた人を何度も数え直さないため）。DB だけ読む（AI・SF・有料の API は呼ばない）
  const _topupAt = new Map(), _topupBusy = new Set(), TOPUP_GAP = Math.max(0, parseInt(process.env.MC_TOPUP_GAP_MS, 10) || 3 * 60e3);   // 試験では MC_TOPUP_GAP_MS で短くする
  function maybeTopUp(u, owner, bm, tid) {
    if (_topupBusy.has(u) || Date.now() < (_topupAt.get(u) || 0)) return;
    _topupBusy.add(u); _topupAt.set(u, Date.now() + TOPUP_GAP);
    (async () => {
      const a = await slotAudit({ email: u, tid, day: todayDay() });
      if (a.callable >= TOPUP_LOW) return;
      const t = await mcBalesTodayTopUp(bm.listKey, { col: bm.col, val: owner, want: Math.max(1, TODAY_N - a.callable) });
      if (t && !t.added) _topupAt.set(u, Date.now() + TOPUP_GAP * 10);
    })().catch((e) => console.warn(`[mccall] ${u} のかけるリストの日中の補充ができませんでした`, e.message)).finally(() => _topupBusy.delete(u));
  }
  // 「かける」を今日かけるリストから出す人なら { tid, day, info }。そうでなければ null（今までどおり）
  const _todayFlight = new Map();
  async function todayModeFor(u) {
    const bm = await balesMain(); if (!bm) return null;
    const owner = await todayOwnerOf(u, bm); if (!owner) return null;
    const tid = await todayList(); if (!tid) return null;
    if (!_todayFlight.has(u)) _todayFlight.set(u, syncToday(u, owner, bm, tid).finally(() => _todayFlight.delete(u)));   // 同じ人の読み込みが重なっても1回だけ作る
    const info = await _todayFlight.get(u); if (!info) return null;
    maybeTopUp(u, owner, bm, tid);   // 今日の分を移し終えてから（作る途中の人に重ならないように）
    return { tid, day: todayDay(), info };
  }
  // 自分のかけるリストを作り直す（2026-12-10 福井さん「かけるリストの割り振り直しをインターン生の MOCHICALL 画面からできるように」）。
  //   前は「管理者に作り直しを頼んで」と出すだけで、頼む相手が席にいないとインターンの手が止まっていた。
  //   作り直せるのは本人の分だけ（ほかの人の分は管理者がリスト管理から）。中身はリスト管理の「かけるリスト」の作り直しの印と同じ（mcBalesToday rebuild）で、
  //   今日もうかけた会社は残り、まだかけていない会社を今のデータで選び直して並べ直す。DB だけ読む（AI・SF・有料の API は呼ばない）。
  //   何度も押して配りの順番を独り占めしないよう、同じ人は REBUILD_GAP に1回まで
  const _rebuildAt = new Map(), REBUILD_GAP = Math.max(0, parseInt(process.env.MC_SELF_REBUILD_GAP_MS, 10) || 10 * 60e3);   // 試験では環境変数で短くする
  app.post("/api/mccall/today/rebuild", guard(async (req, res) => {
    const u = me(req);
    const wait = (_rebuildAt.get(u) || 0) + REBUILD_GAP - Date.now();
    if (wait > 0) return res.status(429).json({ error: `さっき作り直したばかりです。あと${Math.ceil(wait / 60e3)}分たってからもう一度押してください` });
    const bm = await balesMain(); if (!bm) return res.status(409).json({ error: "リスト管理にまだリストがありません。管理者に、BALES からの取り込みを頼んでください" });
    const owner = await todayOwnerOf(u, bm);
    if (!owner) return res.status(409).json({ error: "リスト管理の所有者の名前と、あなたのアカウントが結びついていません。管理者に、名簿へのメールの登録を頼んでください" });
    const tid = await todayList(); if (!tid) return res.status(409).json({ error: `「${TODAY_LIST_NAME}」が閉じているので作り直せません。管理者に聞いてください` });
    _rebuildAt.set(u, Date.now());
    //   いま「かける」の読み込みで今日の分を移している途中なら、それが終わってから作り直す（同じ人の分を2つ同時に書かないため）
    await (_todayFlight.get(u) || Promise.resolve()).catch(() => {});
    const t0 = Date.now();
    try {
      await mcBalesToday(bm.listKey, { col: bm.col, val: owner, rebuild: true });
      _todaySync.delete(u);   // 作り直した中身を、すぐ「かける」に写す（10分待たない）
      const p = syncToday(u, owner, bm, tid); _todayFlight.set(u, p.finally(() => _todayFlight.delete(u)));
      const info = await p;
      console.log(`[mccall] ${u}（${owner}）が自分のかけるリストを作り直しました：${info ? info.n : 0}件（${Date.now() - t0}ms）`);
      res.json({ ok: true, n: info ? info.n : 0, ready: info ? info.ready : 0 });
    } catch (e) {
      _rebuildAt.delete(u);   // 失敗したときは待たせずにもう一度押せるように
      console.warn(`[mccall] ${u} のかけるリストを作り直せませんでした`, e.message);
      res.status(500).json({ error: `かけるリストを作り直せませんでした（${e.message}）。少し待ってからもう一度押してください` });
    }
  }));

  // インターン生全員の今日の分を、まとめて同時に作る（2026-12-10 福井さん「すべてのインターン生に割り振られたリストのリードの均等化」）。
  //   本人が開いたときに1人ずつ作る今までの作り方では、開いていない人に配られなかった。決まりは server/mctodayall.js
  // 補充を受け取れる人＝インターン生の名簿の人の、リスト管理の持ち主の名前（2026-12-10。db.js setFairPeople）。
  //   名簿にない名前（BALES の所有者の別の書き方・インターン生でない所有者）で今日の分が作られても、その名前には配らない
  // 新しく配る（補充する）人を絞る（2026-12-14 福井さん「小賀坂・内藤・足立が最もアポが取れて接続できるように、ナーチャリング以外の割り振りを最適化」
  //   →「3人だけに配る」を選んだ）。ここに入っていない人は、今の手持ちとナーチャリングの引き継ぎはそのままで、未割り振りからの補充だけ止まる。
  //   毎朝の配り直し（手付かずを未割り振りへ戻す）でほかの人の手付かずも戻るので、良い会社が3人に回る。
  //   設定 mcFairOnly（メールの並び）で変えられる。空の並び [] にすると、前と同じく名簿の全員に配る
  //   3人の既定は 2026-12-14 の1日だけ（福井さん「今日だけ小賀坂・内藤・足立の3人だけ」）。12/15 からは既定で絞らず、その日出勤の人に配る（下の fairGets）
  const FAIR_ONLY_DEFAULT = ["kazuya.kogasaka@neo-career.co.jp", "r_naito@neo-career.co.jp", "shunya.adachi@neo-career.co.jp"], FAIR_ONLY_DAY = "2026-12-14";
  const fairOnly = async () => {
    const st = await getSettings().catch(() => ({}));
    const a = Array.isArray(st.mcFairOnly) ? st.mcFairOnly : todayDay() === FAIR_ONLY_DAY ? FAIR_ONLY_DEFAULT : [];
    return a.length ? new Set(a.map((x) => String(x).trim().toLowerCase())) : null;   // null＝絞らない
  };
  // 新しく配る相手＝その日出勤の人（2026-12-14 福井さん「毎朝、その日出勤の人にアポ率・接続率が均一になるように配って」）。
  //   シフト表（目標の Chat と同じ読み方・mcgoal.js planDay）で今日シフトに入っていて、インサイド画面で休み（inside_shifts の absent）にしていない人。
  //   上の絞り（mcFairOnly）があれば、その中の出勤の人だけ。シフト表を読めない・今日の行が1人も無いときは出勤で絞らない（mctodayall.js shiftReceivers）。
  //   シフト表は10分覚えるので（mcgoal.js）、ここも同じ日のうちは10分ごとに読み直すだけ。全員そろえる（mctodayall.js）と、本人が開いたときの補充（setFairPeople）の両方で使う
  let _fairGetsMemo = null, _fairNote = "";
  const fairGets = async () => {
    const day = todayDay();
    if (_fairGetsMemo && _fairGetsMemo.day === day && Date.now() - _fairGetsMemo.at < 10 * 60e3) return _fairGetsMemo.v;
    const only = await fairOnly();
    const ro = (await internRoster((await listUsers().catch(() => [])).filter((x) => x && x.email), await loadPeople(true))).filter((p) => p.email);
    let sh = null;
    try {
      const v = await planDay(day);
      const ab = (await P().query(`SELECT DISTINCT lower(email) AS e FROM inside_shifts WHERE absent AND day = $1::date`, [day]).catch(() => ({ rows: [] }))).rows;
      sh = { err: v.shErr || "", of: new Map(v.rows.map((r) => [String(r.email).toLowerCase(), r.shift])), absent: new Set(ab.map((r) => r.e)) };
    } catch (e) { sh = { err: String(e.message).slice(0, 80) }; }
    const w = shiftReceivers(ro, sh);
    const v = w.set && only ? new Set([...w.set].filter((e) => only.has(e))) : (w.set || only);
    _fairNote = only ? `${w.note}（配る人の絞り ${only.size}人の中だけ）` : w.note;
    _fairGetsMemo = { day, at: Date.now(), v };
    return v;
  };
  app.get("/api/mccall/fair-only", adminOnly(async (req, res) => {
    const s = await fairOnly(); res.json({ ok: true, emails: s ? [...s] : [], all: !s });
  }));
  //   変える（管理者）：{ emails: [...] }。[] で名簿の全員へ戻す
  app.post("/api/mccall/fair-only", adminOnly(async (req, res) => {
    const e = (req.body || {}).emails;
    if (!Array.isArray(e)) return res.status(400).json({ error: "emails にメールの並びを入れてください（全員に戻すときは []）" });
    const emails = [...new Set(e.map((x) => String(x || "").trim().toLowerCase()).filter((x) => x.includes("@")))];
    await saveSettings({ mcFairOnly: emails });
    _fairGetsMemo = null;
    setFairPeople(fairPeopleFn);   // 10分の覚えを捨てて、すぐ効かせる
    res.json({ ok: true, emails, all: !emails.length });
  }));
  const fairPeopleFn = async () => {
    const bm = await balesMain(); if (!bm) return [];
    const ro = await internRoster((await listUsers().catch(() => [])).filter((x) => x && x.email), await loadPeople(true));
    //   2026-12-15 朝：シフト表の読み込み（fairGets）は、ここ（今日の分を1人ずつ作る順番待ちの中）では使わない。
    //   Google への問い合わせが返ってこないと全員の今日の分づくりが止まり、朝のかけるリストが配られなかったため。出勤で絞るのは止め、配る人の絞り（mcFairOnly）だけにした
    const only = await fairOnly();
    const out = [];
    for (const p of ro) { if (!p.email || (only && !only.has(String(p.email).toLowerCase()))) continue; const o = await todayOwnerOf(p.email, bm).catch(() => ""); if (o) out.push(o); }
    if (!out.length) throw new Error("名簿の人の持ち主の名前が1人も見つかりません");
    return out;
  };
  setFairPeople(fairPeopleFn);
  //   インターン生の名簿の全員（新しく配る人に絞らない）。書き方違いの名前をそろえる・コネクト情報の戻し・配り直しの下見で使う（2026-12-14 mcfair.js setRosterAll）
  setRosterAll(async () => {
    const bm = await balesMain(); if (!bm) return [];
    const ro = await internRoster((await listUsers().catch(() => [])).filter((x) => x && x.email), await loadPeople(true));
    const out = [];
    for (const p of ro) { if (!p.email) continue; const o = await todayOwnerOf(p.email, bm).catch(() => ""); out.push({ name: String(p.name || "").trim() || o, owner: o, email: String(p.email).toLowerCase() }); }
    return out;
  });
  //   12/10 に名簿にない名前へ配った分の後始末（起動の2分後に1回だけ。済んだら設定に印）
  setTimeout(() => { mcFairRepair1210().then((r) => r && !r.skipped && console.log("[mccall] 12/10 の後始末", JSON.stringify(r))).catch((e) => console.warn("[mccall] 12/10 の後始末ができませんでした", e.message)); }, 120e3).unref?.();
  registerMcTodayAll(app, { adminOnly, me, getSettings, saveSettings, mcBalesToday, balesMain, todayList, todayOwnerOf, syncToday, todayDay,
    roster: async () => internRoster((await listUsers().catch(() => [])).filter((x) => x && x.email), await loadPeople(true)),
    flight: _todayFlight, syncMemo: _todaySync, offDay: bookOffDays, fairOnly, fairNote: () => "" });   // 出勤で絞るのは 2026-12-15 に止めた（上の fairPeopleFn と同じ理由）

  // Bales の追いかけ中のリードを、Bales の今の所有者のまま MOCHICALL の本人へ引き継ぐ（2026-11-24 福井さん
  //   「リードステージがコネクト情報やジャッジでリサイクルではない、かつ最終架電が営業フォローのリストを、そのまま MOCHICALL のインターン生個人リードに追加して引き継ぐ」）。
  //   対象＝主リストの、ステージにコネクト情報かジャッジ（リサイクル・アーカイブは除く）で、最終架電結果が営業フォローのもの（MOCHICA ユーザー・まとめた重複は除く）。
  //   所有者は Bales の所有者の列そのもの（kinbot の中の割り振り・未割り振りは見ない）。所有者の名前が当たる MOCHICA のインターンだけに渡す。
  //   入れ先は今日かけるリスト（today_src）で、担当＝本人・掛け直し＝Bales の次の予定（無い・過ぎていれば今）。今日かけるリストの人の「かける」は
  //   今日の分＋本人の掛け直しだけなので、掛け直しの時刻を付けないと出ない。すでに MOCHICALL にあるリードは移して担当と時刻だけ付ける（終わったもの・開いているものは動かさない）。
  //   既定は下見（件数と中身だけ）。?run=1 で入れる。何度呼んでも同じリードは増えない
  app.post("/api/mccall/bales-handover", adminOnly(async (req, res) => {
    //   所有者を1つにしたあと（server/mcowner.js）は、BALES の所有者で引き継ぐこの道具は使わない（2026-12-22 福井さん）
    if (ownerOne()) return res.status(409).json({ error: "BALES の所有者は使わなくなりました。担当を変えるときはリスト管理の「割り振る」を使ってください" });
    const run = req.query.run === "1";
    const bm = await balesMain(); if (!bm) return res.status(404).json({ error: "Bales の主リストがありません" });
    const tid = await todayList(); if (!tid) return res.status(409).json({ error: `「${TODAY_LIST_NAME}」が閉じています` });
    const lst = (await P().query(`SELECT run_at, name FROM mochica_bales_lists WHERE list_key=$1`, [bm.listKey])).rows[0];
    const rows = (await P().query(`SELECT row_key, data, hot, sf->'lead'->>'id' AS lid, data->>$3 AS owner FROM mochica_bales_rows
      WHERE list_key=$1 AND run_at=$2 AND dup_of IS NULL AND NOT ${BALES_MCU}
        AND COALESCE(data->>'lastLeadStageName','') ~ '(コネクト情報|ジャッジ)' AND COALESCE(data->>'lastLeadStageName','') !~ '(リサイクル|アーカイブ)'
        AND COALESCE(data->>'callResult','') ~ '営業フォロー' ORDER BY COALESCE(hot,0) DESC, row_key`, [bm.listKey, lst.run_at, bm.col])).rows;
    // MOCHICA のインターン（名簿のインサイドと、インターンと判定された kinbot の人）→ Bales の所有者の書き方
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email);
    const reg = await loadPeople(true).catch(() => new Map());
    const cand = new Set();
    for (const p of MCDASH_ROSTER.is) { const e = rosterEmailOf(reg, "is", p.sf); if (e) cand.add(String(e).toLowerCase()); }
    for (const x of users) cand.add(String(x.email).toLowerCase());
    const byOwner = new Map();   // 所有者（そろえた名前）→ [メール]
    for (const e of cand) {
      if (!(await isMcIntern(e).catch(() => false))) continue;
      const v = foldPersonName(await todayOwnerOf(e, bm)); if (!v) continue;
      byOwner.set(v, [...(byOwner.get(v) || []), e]);
    }
    // まだ kinbot にログインしていないインターン（2026-11-24 朝の時点で8名とも未ログイン・名簿のメール未登録）にも渡せるよう、
    //   Bales の行にある所有者本人のメール（次の予定の担当者の欄）でも引く。名簿のインサイドに名前が当たる所有者だけ。
    //   本人がそのメールでログインすれば、担当が本人のまま「かける」に出る
    const mailCnt = new Map(), mailWho = new Map();
    // Bales の名前が名字だけの人（足立・趙・小賀坂）は、名簿の名字と1人だけ当たればその人にする
    const rosterOf = (n) => { const full = MCDASH_ROSTER.is.filter((p) => rosterHit(n, [p])); if (full.length === 1) return full[0];
      const sur = MCDASH_ROSTER.is.filter((p) => foldPersonName(p.name) === foldPersonName(n)); return sur.length === 1 ? sur[0] : null; };
    for (const x of (await P().query(`SELECT d->>('nextActions.' || i || '.owner.name') AS n, lower(d->>('nextActions.' || i || '.owner.email')) AS e, count(*)::int AS c
        FROM (SELECT data AS d FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2) t, generate_series(0, 9) i
        WHERE d->>('nextActions.' || i || '.owner.email') LIKE '%@%' GROUP BY 1, 2`, [bm.listKey, lst.run_at])).rows) {
      const k = foldPersonName(x.n), p = rosterOf(x.n); if (!k || !p) continue;
      const m = mailCnt.get(k) || new Map(); m.set(x.e, (m.get(x.e) || 0) + x.c); mailCnt.set(k, m); mailWho.set(k, p.sf);
    }
    for (const [k, m] of mailCnt) if (!byOwner.has(k)) byOwner.set(k, [...m.keys()]);
    const names = await nameMap();
    for (const [k, m] of mailCnt) for (const e of m.keys()) if (!names.has(e)) names.set(e, `${mailWho.get(k) || k}（未ログイン）`);
    const now = Date.now();



    if (run) await banListOrStop();
    const per = new Map(), skip = { noOwner: [], notIntern: new Map(), twoPeople: new Map(), banned: [], done: [], busy: [] }, items = [];
    let added = 0, moved = 0;
    for (const r of rows) {
      const d = r.data || {}, f = fromBales(d), o = String(r.owner || "").trim();
      const c = balesCarry(d), it = { company: f.company, owner: o, stage: d.lastLeadStageName || "", lastCalled: String(d.lastCalledAt || "").slice(0, 10), comment: String(d.lastCalledComment || d.lastActivityComment || "").slice(0, 80), nextComment: c.next_comment.slice(0, 120) };
      if (!o) { skip.noOwner.push(it.company); continue; }
      const who = byOwner.get(foldPersonName(o)) || [];
      if (!who.length) { skip.notIntern.set(o, (skip.notIntern.get(o) || 0) + 1); continue; }
      if (who.length > 1) { skip.twoPeople.set(o, who); continue; }
      const nt = c.next_at ? Date.parse(c.next_at) : NaN, u = who[0], next = Number.isFinite(nt) && nt > now ? new Date(nt) : new Date(now), nextWhy = balesNextWhy(c, "BALES の営業フォローの予定"), sk = `${bm.listKey}|${r.row_key}`;
      it.to = names.get(u) || u; it.next = next.toISOString();
      if (approachBanHitSync({ company: f.company, phone: f.phone, leadId: r.lid })) { skip.banned.push(it.company); continue; }
      // すでに MOCHICALL にある（同じ行から入れた・同じ会社の別の取り込み）なら、それを本人の掛け直しにする
      let id = ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE src='bales' AND src_key=$1 ORDER BY (dup_of IS NULL) DESC, id LIMIT 1`, [sk])).rows[0] || {}).id || null;
      if (!id && run) {
        const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: f.company, phone: f.phone, person: f.person, srcKey: sk, lid: r.lid,
          extra: { hot: r.hot, assigned_to: u, next_at: next, next_why: nextWhy, attempts: c.attempts }, ctxData: d }), tid);
        if (x.added) { added++; per.set(u, (per.get(u) || 0) + 1); it.how = "新しく入れた"; items.push(it); continue; }
        if (x.banned) { skip.banned.push(it.company); continue; }
        if (x.dup && x.dup.lead_id) id = ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE id=$1`, [x.dup.lead_id])).rows[0] || {}).id || null;
        if (!id) { skip.done.push(`${it.company}（入れられない：${(x.dup && x.dup.kind) || "形"}）`); continue; }
      }
      if (!id) { per.set(u, (per.get(u) || 0) + 1); it.how = "新しく入れる"; items.push(it); added++; continue; }   // 下見
      const cur = (await P().query(`SELECT done, locked_by, locked_at, assigned_to, next_at FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
      if (!cur || cur.done) { skip.done.push(it.company); continue; }
      if (cur.locked_by && cur.locked_by !== u && Date.parse(cur.locked_at) > now - 10 * 60e3) { skip.busy.push(it.company); continue; }
      // MOCHICALL でもう掛け直しの時刻が決まっていれば、そちらを使う（本人が決めた約束を上書きしない）
      if (cur.next_at) it.next = new Date(cur.next_at).toISOString();
      if (run) await P().query(`UPDATE mc_call_leads SET talk_label = CASE WHEN list_id = $2 THEN talk_label ELSE NULL END, list_id=$2, assigned_to=$3, next_at=COALESCE(next_at, $4), next_why=COALESCE(NULLIF(next_why,''), $5)
        WHERE id=$1 AND NOT done AND ${NOT_IN_CM()}`, [id, tid, u, next, nextWhy]);
      moved++; per.set(u, (per.get(u) || 0) + 1); it.how = run ? "移して担当にした" : "移して担当にする"; items.push(it);
    }
    const out = { ok: true, run, list: { key: bm.listKey, name: lst.name, at: lst.run_at }, into: TODAY_LIST_NAME, target: rows.length, added, moved,
      per: [...per.entries()].map(([e, n]) => ({ email: e, name: names.get(e) || e, n })).sort((a, b) => b.n - a.n),
      skip: { noOwner: skip.noOwner.length, notIntern: [...skip.notIntern.entries()].map(([o, n]) => ({ owner: o, n })).sort((a, b) => b.n - a.n),
        twoPeople: [...skip.twoPeople.entries()].map(([o, e]) => ({ owner: o, emails: e })), banned: skip.banned.length, done: skip.done, busy: skip.busy },
      owners: [...byOwner.entries()].map(([o, e]) => ({ owner: o, emails: e })), items };
    if (run) console.log(`[mccall] Bales の営業フォローを引き継いだ：${added + moved}件（新しく ${added}・移した ${moved}）by ${me(req)}`);
    res.json(out);
  }));

  // BALES から書き出した CSV（次回アクションのリスト）を、1人の MOCHICALL の「追いかけ」に入れる（2026-11-30 福井さん
  //   「202611251327_leadList_utf-8_full は全件趙さんの BALES での次回アクションリスト。BALES の次回アクション日時を読み取って趙の追いかけリストにすべて追加」）。
  //   追いかけ＝本人が担当で、人が決めた掛け直し（WHY_HUMAN）の時刻が付いているリード（/api/mccall/followups・SHOBO の追いかけリストと同じ決まり）。
  //   CSV の列は「次のアクションN：予定日時／完了日時」（BALES の画面の書き出し）で、主のリストの nextActions.N とは名前が違うため、ここで読む。
  //   日時：終わっていない予定のいちばん早いもの。全部終わっていれば、いちばん新しい予定（＝最後に決めた次回）。
  //   90日より前の日時は追いかけの一覧に出ないので、今にする（すぐ「期限切れ」として目に入るように）。
  //   MOCHICALL のリードは、主のリストの同じ会社（BALES の ID で照らす）→ CSV の行 → 新しく入れる、の順で探す。
  //   CSV より後に MOCHICALL で本人が決めた追いかけがあれば、そちらが新しいので上書きしない。
  //   GET＝下見（何も変えない）、POST＝入れる。何度押しても同じリードは増えない
  async function csvFollowup(req, run) {
    const listKey = String(req.query.list || ""), to = String(req.query.to || "").trim().toLowerCase();
    if (!listKey || !/@/.test(to)) return { status: 400, body: { error: "list（CSV のリストの印）と to（入れる人のメール）を付けてください" } };
    const lst = (await P().query(`SELECT list_key, name, run_at, src FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0];
    if (!lst) return { status: 404, body: { error: "そのリストがありません" } };
    const bm = await balesMain();
    const mainAt = bm ? ((await P().query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [bm.listKey])).rows[0] || {}).run_at : null;
    const rows = (await P().query(`SELECT row_key, data, hot, sf->'lead'->>'id' AS lid FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 ORDER BY row_key`, [listKey, lst.run_at])).rows;
    const hid = run ? await handoverList() : (((await P().query(`SELECT id FROM mc_call_lists WHERE handover_src AND NOT closed AND biz=$1 LIMIT 1`, [BIZ])).rows[0] || {}).id || 0);
    if (hid == null) return { status: 409, body: { error: `「${HANDOVER_LIST_NAME}」が閉じています` } };
    await banListOrStop();   // 下見でもアプローチ禁止を数えられるように読む
    const csvAt = lst.run_at ? new Date(lst.run_at).getTime() : Date.now();
    const now = Date.now(), staleMs = STALE_NEXT_DAYS * 86400e3;
    const jst = (s) => { const m = String(s || "").match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})/); if (!m) return NaN;
      return Date.parse(`${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}T${m[4].padStart(2, "0")}:${m[5]}:00+09:00`); };
    const pickNext = (d) => {
      const acts = [];
      for (let i = 1; i <= 30; i++) { const t = jst(d[`次のアクション${i}：予定日時`]); if (!Number.isFinite(t)) continue;
        acts.push({ t, done: String(d[`次のアクション${i}：完了日時`] || "").trim() !== "", name: String(d[`次のアクション${i}：アクション名`] || "") }); }
      const open = acts.filter((a) => !a.done).sort((a, b) => a.t - b.t);
      if (open.length) return { ...open[0], how: "未完了の予定" };
      const last = acts.sort((a, b) => b.t - a.t)[0];
      return last ? { ...last, how: "全部完了（最後の予定）" } : null;
    };
    const tally = {}, items = []; const tick = (k) => { tally[k] = (tally[k] || 0) + 1; };
    const lids = new Set();
    for (const r of rows) {
      const d = r.data || {}, f = fromBales(d), bid = String(d["システム管理情報：ID"] || d.callTargetId || "").trim();
      const it = { company: f.company, bid, owner: String(d["リード関連情報：リード所有者"] || d.operatorName || "") };
      const nx = pickNext(d);
      if (!nx) { it.how = "次のアクションの日時が無い"; tick("noDate"); items.push(it); continue; }
      let at = nx.t; it.balesAt = new Date(nx.t).toISOString(); it.action = nx.name; it.from = nx.how;
      if (now - at > staleMs) { at = now; it.clamped = true; tick("clamped"); }
      if (approachBanHitSync({ company: f.company, phone: f.phone, leadId: r.lid })) { it.how = "アプローチ禁止のため入れない"; tick("banned"); items.push(it); continue; }
      // MOCHICALL のリードを探す：主のリストの同じ BALES の ID の行 → CSV の行
      const sks = [];
      if (bm && mainAt && bid) for (const m of (await P().query(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 AND data->>'callTargetId'=$3`, [bm.listKey, mainAt, bid])).rows) sks.push(`${bm.listKey}|${m.row_key}`);
      sks.push(`${listKey}|${r.row_key}`);
      let id = ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE src='bales' AND src_key = ANY($1) ORDER BY (dup_of IS NULL) DESC, id LIMIT 1`, [sks])).rows[0] || {}).id || null;
      if (!id && run) {
        const x = await leadRepo.insertUnique(Lead.fromBalesParts({ company: f.company, phone: f.phone, person: f.person, srcKey: sks[sks.length - 1], lid: r.lid,
          extra: { hot: r.hot, assigned_to: to, next_at: new Date(at), next_why: WHY_HUMAN }, ctxData: d }), hid);
        if (x.added) { lids.add(x.id); it.how = "新しく入れた"; tick("added"); it.next = new Date(at).toISOString(); items.push(it); continue; }
        if (x.banned) { it.how = "アプローチ禁止のため入れない"; tick("banned"); items.push(it); continue; }
        if (x.dup && x.dup.lead_id) id = ((await P().query(`SELECT COALESCE(dup_of, id) AS id FROM mc_call_leads WHERE id=$1`, [x.dup.lead_id])).rows[0] || {}).id || null;
        if (!id) { it.how = `入れられない（${(x.dup && x.dup.kind) || "形"}）`; tick("fail"); items.push(it); continue; }
      }
      if (!id) { it.how = "新しく入れる"; tick("added"); it.next = new Date(at).toISOString(); items.push(it); continue; }   // 下見
      if (lids.has(id)) { it.how = "同じ会社がほかの行で入った"; tick("same"); items.push(it); continue; }
      lids.add(id);
      const c = (await P().query(`SELECT c.done, c.assigned_to, c.next_at, c.next_why, c.last_at, c.list_id, l.stock, l.closed, l.product
        FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id WHERE c.id=$1`, [id])).rows[0];
      it.leadId = id; it.prevTo = c ? c.assigned_to || "" : ""; it.prevNext = c && c.next_at ? new Date(c.next_at).toISOString() : "";
      if (!c) { it.how = "リードが見つからない"; tick("fail"); items.push(it); continue; }
      if (c.done) { it.how = "MOCHICALL で終わっている（アポ・お断りなど）"; tick("done"); items.push(it); continue; }
      if (c.product === "careermixer") { it.how = "キャリミキのリスト"; tick("careermixer"); items.push(it); continue; }
      const mine = String(c.assigned_to || "").toLowerCase() === to;
      if (mine && c.next_why === WHY_HUMAN && c.next_at && c.last_at && new Date(c.last_at).getTime() > csvAt) {
        it.how = "CSV より後に MOCHICALL で決めた追いかけを残す"; it.next = it.prevNext; tick("keptNewer"); items.push(it); continue; }
      //   トークの無いリスト（保管・BALES：すべてのリード）・閉じたリストにあると「かける」から出せないので、引き継ぎのリストへ移す
      const cl = await listsWithTalk([c.list_id]);
      const move = !!(c.stock || c.closed || !cl.has(c.list_id));
      if (run) await P().query(`UPDATE mc_call_leads SET assigned_to=$2, next_at=$3, next_why=$4,
          talk_label = CASE WHEN $5::int IS NULL THEN talk_label ELSE NULL END, list_id = COALESCE($5::int, list_id)
        WHERE id=$1 AND NOT done AND ${NOT_IN_CM()}`, [id, to, new Date(at), WHY_HUMAN, move && hid ? hid : null]);
      it.next = new Date(at).toISOString(); it.how = `${run ? "追いかけにした" : "追いかけにする"}${mine ? "" : "（担当を付け替え）"}${move ? "・引き継ぎのリストへ移す" : ""}`;
      tick(mine ? "set" : "reassigned"); items.push(it);
    }
    if (run) console.log(`[mccall] CSV の次回アクションを追いかけに入れた：${lst.name} → ${to}（${JSON.stringify(tally)}）by ${me(req)}`);
    return { status: 200, body: { ok: true, run, list: { key: listKey, name: lst.name, at: lst.run_at }, to, rows: rows.length, tally, items } };
  }
  app.get("/api/mccall/csv-followup", adminOnly(async (req, res) => { const x = await csvFollowup(req, false); res.status(x.status).json(x.body); }));
  app.post("/api/mccall/csv-followup", adminOnly(async (req, res) => { const x = await csvFollowup(req, true); res.status(x.status).json(x.body); }));

  let shiftCache;
  function shiftWindows() {
    if (!shiftCache || Date.now()-shiftCache.at >= 60000) {
      shiftCache = { at: Date.now(), data: callbackShiftWindows(deps.readSheet).catch(e => { shiftCache=null; throw e; }) };
    }
    return shiftCache.data;
  }
  async function matchCallbackCalls(promises, members) {
    const attempts = promises.filter(p => p.dialed_at && phoneKey(p.attempt_phone));
    if (attempts.length) {
      await ensureZoomHistory();
      //   一覧から開かずにかけた記録は「かける」を押した時刻が無く、記録した時刻（電話を切ったあと）しか無いことがあるので、20分前まで探す（近いものから当てる）
      const calls = (await P().query(`SELECT t.id AS promise,z.id,z.at,z.owner_email,z.owner_name FROM
        unnest($1::int[],$2::text[],$3::timestamptz[]) t(id,phone,dial)
        JOIN mc_zoom_calls z ON z.peer=t.phone AND lower(z.direction) IN ('outbound','outgoing')
        AND z.at BETWEEN t.dial - interval '20 minutes' AND t.dial + interval '2 minutes'
        ORDER BY abs(extract(epoch FROM z.at-t.dial)),t.id,z.id`,
        [attempts.map(p=>p.id),attempts.map(p=>phoneKey(p.attempt_phone)),attempts.map(p=>p.dialed_at)])).rows;
      const byId = new Map(attempts.map(p=>[p.id,p])), used = new Set();
      for (const z of calls) {
        const p = byId.get(z.promise), m = members.find(x=>x.email === p.actual_caller);
        if (p.actual_at || used.has(z.id)) continue;
        if (z.owner_email ? z.owner_email.toLowerCase() !== p.actual_caller :
          !(m?.p && rosterHit(z.owner_name,[m.p]))) continue;
        p.actual_at = z.at; used.add(z.id);
      }
    }
  }
  async function callbacks(at = Date.now()) {
    const promises = (await P().query(`SELECT g.id,g.lead_id,l.company,g.caller,g.next_at,g.customer_quote,g.callback_owner,
        a.id AS attempt,a.caller AS actual_caller,a.dialed_at,a.created_at AS attempt_at,a.phone AS attempt_phone
      FROM mc_call_logs g LEFT JOIN mc_call_leads l ON l.id=g.lead_id
      LEFT JOIN mc_call_logs a ON a.callback_for=g.id AND NOT a.undone
      WHERE g.customer_quote IS NOT NULL AND NOT g.undone ORDER BY g.next_at,g.id`)).rows;
    if (!promises.length) return [];
    const [users, reg] = await Promise.all([listUsers(),loadPeople()]);
    const members = [];
    for (const u of users) {
      const email = String(u.email || "").toLowerCase();
      if (!email || !(await isMcIntern(email))) continue;
      const p = MCDASH_ROSTER.is.find(r => rosterEmailOf(reg,"is",r.sf) === email) || rosterHit(u.name, MCDASH_ROSTER.is);
      members.push({email, name:u.name || p?.sf || email, p});
    }
    const absences = (await P().query(`SELECT lower(email) email,name,to_char(day,'YYYY-MM-DD') AS day,start_min,end_min,absent
      FROM inside_shifts WHERE absent AND day >= (now() AT TIME ZONE 'Asia/Tokyo')::date - 1`)).rows;
    let sheetError = false;
    const windows = await shiftWindows().catch(e => {
      console.error("[mccall] 再架電シフトを取得できません", e.message);
      sheetError = true;
      return [];
    });
    const shifts = [...windows, ...absences];
    await matchCallbackCalls(promises, members);
    const board = callbackBoard(promises,shifts,members,at);
    // Persist the working list, retaining eligible owners on refresh. A historical validation
    // at the dial time may authorize a log but must never overwrite today's assignments.
    if (!sheetError && Math.abs(Date.now()-at)<5000) {
      const changed = board.filter(p=>!p.attempt && (p.callback_owner || "")!==p.owner);
      if (changed.length) await P().query(`UPDATE mc_call_logs g SET callback_owner=u.owner
        FROM unnest($1::int[],$2::text[],$3::text[]) u(id,previous,owner)
        WHERE g.id=u.id AND g.callback_owner IS NOT DISTINCT FROM u.previous AND NOT g.undone`,
        [changed.map(p=>p.id),changed.map(p=>p.callback_owner),changed.map(p=>p.owner || null)]);
    }
    return board.map(row => ({...row,sheetError}));
  }
  async function callbackAllows(req,id) {
    const key = Number(req.body?.callbackId || req.query.callbackId);
    if (!key) return false;
    const dial = Number(req.body?.dialAt);
    const at = Number.isFinite(dial) && dial <= Date.now() && dial >= Date.now()-7200000 ? dial : Date.now();
    return (await callbacks(at)).some(p=>p.id===key && p.lead_id===id && !p.attempt && p.owner===me(req) && Date.parse(p.next_at)<=at);
  }
  app.get("/api/mccall/callbacks", guard(async(req,res)=>{
    const rows = (await callbacks()).filter(p=>isAdmin(req) || p.owner===me(req));
    res.json({ items: rows.map(({attempt_phone,...p})=>({...p,mine:p.owner===me(req)})) });
  }));
  // 「かける」に出す会社の条件（$1＝リスト、$2＝本人）。管理者の「かけるの状態」でも同じ式で数える（数え方がずれて「出るはずなのに出ない」にならないように）
  //   BALES から引き継いだ本人のリード（handover_at）は、11-25 は全部出していたが、11-26 から「手持ち300件から選び方で選んだ今日の100件」に入ったときと、
  //   掛け直しの時刻が来たときだけ出す（2026-11-26 福井さん「300件から最もアポが取れるものを今日かける100件に」）
  //   tid は数・day は日付の形なので、そのまま SQL に書く（ほかの問い合わせと $ の数を変えないため）
  //   相手が日時を指定した掛け直し（再架電リストで引き継ぐもの）は、まだかけていなければ出さない（callbacks と同じ・2026-11-27）
  // 「かける」に出してよい会社の条件のうち、リードの行だけで決まるもの（お客さまの引用が付いて掛け直しが済んでいない・リサイクル待ち・MQL 外・精査で要確認）。
  //   「かける」の並び（queueBaseSql）と、今日の分に入れない会社の判定（mctodayout.js）が同じ式を使う（2026-12-07 福井さん。
  //   今日の分に入れたのに「かける」には出ない会社が、今日の分の枠を取って「すぐなくなる」原因だったため、ずれないように1か所にした）。t＝テーブルの別名
  const queueShownSql = (t) => ` AND NOT EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id=${t}.id AND NOT g.undone AND g.customer_quote IS NOT NULL AND NOT EXISTS (SELECT 1 FROM mc_call_logs a WHERE a.callback_for=g.id AND NOT a.undone))${recycle.holdWhere(t)}${mqlGateOn() ? ` AND ${MQL_OK_SQL}` : ""}${qualityHoldSql(t)}`;
  //   アプローチ禁止（アポ禁）に当たるリードの id → 名簿の理由（今日の分に入れない会社の判定用）。名簿が読めなければ判定しない（空を返す＝今までどおり入れる）。
  //   理由も返すのは、SF で商談が立った会社（名簿の理由「SF商談あり」）を「SF でアポ獲得済み」として分けて数えるため（2026-12-09）。Map なので has() は前と同じに使える
  const banHitIds = async (rows) => {
    try { await banListOrStop(); } catch { return new Map(); }
    const out = new Map(); for (const r of rows) { const h = approachBanHitLeadSync(r); if (h) out.set(r.id, String(h.reason || "アプローチ禁止")); }
    return out;
  };
  function queueBaseSql(tm) {
    const HOLD_Q = whenHoldSql("mc_call_leads");
    const todayW = tm && /^\d{4}-\d{2}-\d{2}$/.test(tm.day) ? ` AND ((list_id = ${Number(tm.tid)} AND assigned_to = $2 AND today_day = '${tm.day}')
        OR (next_at IS NOT NULL AND (assigned_to = $2 OR (assigned_to IS NULL AND (SELECT g.caller FROM mc_call_logs g WHERE g.lead_id = mc_call_leads.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) = $2))))` : "";
    // 今日もうかけた会社で、次の時刻が無いものは今日は出さない（2026-12-07 福井さん）。不在の自動の掛け直しをやめたので、
    //   次の時刻が空のまま残るため、これが無いと、かけた直後にまた「かける」へ戻ってしまう。翌日（日本時間0時）からは並びに戻る
    //   一度もかけていない会社は last_at が空（NULL）。「NULL >= 日時」は NULL になり、NOT (… AND NULL) も NULL＝偽扱いで、新しい会社まで全部外れてしまう
    //   （2026-12-07 午後の版で起きた：今日の分の残り115件なのに今かけられるのは7件）。IS NOT NULL を必ず付ける
    //   式は mccallable.js calledTodaySql（今日の分に入れない会社の判定 mctodayout.js の done と同じ式）
    const calledToday = ` AND NOT ${calledTodaySql("", `'${jstDayStart().toISOString()}'::timestamptz`)}`;
    return `list_id = ANY($1) AND NOT done AND dup_of IS NULL AND (next_at IS NULL OR next_at <= now())${calledToday}
        AND (assigned_to IS NULL OR assigned_to=$2) AND (locked_by IS NULL OR locked_by=$2 OR locked_at < now() - interval '10 minutes')${todayW}
        AND NOT ${mcSkippedSql("mc_call_leads.id", "$2")}
        AND NOT ${HOLD_Q}${queueShownSql("mc_call_leads")}`;   // 精査で要確認になったリード（かけられる番号が無い・会社名が無い）も出さない（2026-12-01）。MQL 外は出さない（「かける」と「かけるの状態」で同じ数え方にする・2026-11-27）
  }
  // 「かける」が会社を外すときに読む項目（従業員数・SF のリードの状況）。queueOut に渡す形。「かける」と「かけるの状態」で同じ項目を読む（2026-12-07）
  const queueOutColsOf = (t) => `COALESCE(NULLIF(${t}.data->>'numberOfEmployees',''), NULLIF(${t}.data->>'従業員数',''), NULLIF(${t}.data->>'NumberOfEmployees',''),
        CASE WHEN ${t}.src = 'bales' THEN (SELECT COALESCE(NULLIF(b.data->>'numberOfEmployees',''), b.data->>'従業員数') FROM mochica_bales_rows b
          WHERE ${rowOfLead(t, "b")} LIMIT 1) END) AS emp_t,
      ${t}.research->>'employees' AS emp_r,
      CASE WHEN ${t}.sfx IS NOT NULL AND NOT (${t}.sfx ? '_missing') THEN NULLIF(${t}.sfx->>'Status', '') END AS st_sf,
      CASE WHEN ${t}.src = 'bales' THEN (SELECT NULLIF(b.sf->'sum'->>'status', '') FROM mochica_bales_rows b
        WHERE ${rowOfLead(t, "b")} LIMIT 1) END AS st_b,
      ${leadPassSql(t)} AS fpass`;   // 売れる形がはっきりしていて、アーカイブでもかける会社（2026-12-15。mcicp.js queueOut が見る）
  //   頼みのたびに作る（mc_flow_pass ができたかどうかで、アーカイブでも出す印 fpass の式が変わるため。2026-12-15）
  const queueOutColsNow = () => queueOutColsOf("mc_call_leads");
  // 今日、本人が同じ会社名の別の行でかけていたら出さない（「かける」と「かけるの状態」で同じ決まり。2026-12-07 福井さん「午前中かけた企業が午後かけるリストに出現」）。
  //   読めないときは外さず今までどおり出す。本人が決めた掛け直しの約束（WHY_HUMAN）は外さない
  async function calledSameCoOf(u) {
    let calledCo = null;
    try {
      const cr = (await P().query(`SELECT DISTINCT l.company FROM mc_call_logs g JOIN mc_call_leads l ON l.id = g.lead_id WHERE g.caller = $1 AND NOT g.undone AND g.created_at >= $2`, [u, jstDayStart()])).rows;
      calledCo = new Set(cr.map((x) => companyKey(x.company)).filter(Boolean));
    } catch (e) { console.warn("[mccall] 今日かけた会社名を読めませんでした（同じ会社の別の行も出します）", e.message); }
    return (r) => !!calledCo && calledCo.size > 0 && r.next_why !== WHY_HUMAN && calledCo.has(companyKey(r.company));
  }
  // 「いま本人が『かける』を開いたら出る会社は何件か」をこの1か所で数える（2026-12-07 福井さん「数字がぐちゃぐちゃ。今かけられる企業がどれだけあるのか、この一点で精緻な数を」）。
  //   なぜ：「今日の分 残り」と「今かけられる」と手持ちの「今日かけられる」が別々の式で、残り115件なのに今かけられるのは7件、のようにずれていた。
  //   今日の分（本人の担当・今日の印）の1件ずつを、「かける」の並びと同じ式で、最初に当てはまった理由に振り分ける。理由が無ければ callable＝いま出る会社。
  //   理由の順：done（今日かけて次の時刻なし）→ wait（今日かけて掛け直し待ち）→ later（次にかける日が先）→ skip（本人が飛ばした）→ when（検討時期待ち）→ hide（引用・リサイクル待ち・MQL 外・要確認）
  //   → locked（ほかの人が開いている）→ ban（アポ禁）→ owner（BALES の所有者がほかの人）→ same（今日同じ会社名をかけた）→ out（従業員99名以下・SF アーカイブ）
  //   ここで数えた callable は、「かける」の並び（queue）が出す会社と同じ（並びの上限300・企業調査待ちの後ろ回しは数に影響しない）。DB を読むだけ・AI も SF も呼ばない
  const SLOT_WHY = SLOT_REASONS;   // 理由の名前と説明は mccallable.js の1か所（2026-12-09）
  async function slotAudit({ email, tid, day, ownIdx = null, owner = "", useOwn = false, withIds = false }) {
    const out = { n: 0, callable: 0, why: {} }; for (const k of Object.keys(SLOT_WHY)) out.why[k] = 0;
    if (!tid) return out;
    const HOLD = whenHoldSql("mc_call_leads"), dayStart = jstDayStart(new Date());
    const rows = (await P().query(`SELECT id, company, phone, sf_lead_id, src, src_key, next_at, next_why, last_at, locked_by, locked_at,
        jsonb_build_object('phones', info->'phones', 'contacts', info->'contacts') AS info, ${queueOutColsNow()},
        (${HOLD}) AS f_when, (${mcSkippedSql("mc_call_leads.id", "$2")}) AS f_skip, (NOT (TRUE${queueShownSql("mc_call_leads")})) AS f_hide
      FROM mc_call_leads WHERE list_id = $1 AND assigned_to = $2 AND today_day = $3 AND NOT done AND dup_of IS NULL`, [tid, email, day])).rows;
    const same = await calledSameCoOf(email);
    const now = Date.now(), ids = [];
    for (const r of rows) {
      const la = r.last_at ? new Date(r.last_at).getTime() : 0, nx = r.next_at ? new Date(r.next_at).getTime() : 0;
      const calledToday = la >= dayStart.getTime();
      let w = "";
      if (calledToday && !nx) w = "done";
      else if (nx > now) w = calledToday ? "wait" : "later";
      else if (r.f_skip) w = "skip";
      else if (r.f_when) w = "when";
      else if (r.f_hide) w = "hide";
      else if (r.locked_by && r.locked_by !== email && r.locked_at && new Date(r.locked_at).getTime() >= now - 10 * 60e3) w = "locked";
      else if (approachBanHitLeadSync(r)) w = "ban";
      else if (r.src !== "cust" && useOwn && mcOwnedByOther(ownIdx, owner, r)) w = "owner";
      else if (same(r)) w = "same";
      else if (queueOut(r, { today: true, human: WHY_HUMAN })) w = "out";
      out.n++; if (w) out.why[w]++; else { out.callable++; if (withIds) ids.push(r.id); }
    }
    if (withIds) out.ids = ids;
    return out;
  }
  // 自分の追いかけ（人が決めた次回の予定）のうち、期限を過ぎたものと1週間以内のもの（2026-11-30 福井さん
  //   「追いかけを早めにかけられるように・1週間前にアラート・赤字で目立たせる・追いかけ日が過ぎているのに追いかけられていないものは緊急でアラート」）。
  //   かけると次回の予定が書き換わるか消えるので、next_at が過ぎたまま残っている＝まだ追いかけていない、とみなす。
  //   「かける」の並びは時刻が来るまで出さない（今までどおり）。ここは早めに状況を確かめたい人が、先に開けるようにするための一覧
  //   読むのは DB だけ（SF・AI・有料の API は呼ばない）。画面は再架電の見張りと同じ60秒ごとに読む
  //   キャリミキ（別の商材）の追いかけは出さない（2026-11-30 福井さん「キャリミキの架電の追いかけが追いかけ未実施に入ってしまう。すべて消したい」）。
  //   キャリミキのリストにある会社と、最後にキャリミキとしてかけた会社を外す。次回の予定そのものは消さない（キャリミキのリストでかけるときの掛け直しには残す）
  app.get("/api/mccall/followups", guard(async (req, res) => {
    const u = me(req);
    const rows = (await P().query(`SELECT c.id, c.list_id, c.company, c.person, c.phone, c.next_at, c.last_at, c.last_outcome, c.attempts, c.fu_high_at, l.name AS list_name,
        (SELECT g.memo FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) AS memo
      FROM mc_call_leads c LEFT JOIN mc_call_lists l ON l.id = c.list_id
      WHERE NOT c.done AND c.dup_of IS NULL AND c.next_why = $2 AND c.next_at IS NOT NULL
        AND c.next_at <= now() + interval '7 days' AND c.next_at >= now() - ($3 || ' days')::interval
        AND COALESCE(l.product, 'mochica') <> 'careermixer'
        AND COALESCE((SELECT g.product FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1), '') <> 'careermixer'
        AND (c.assigned_to = $1 OR (c.assigned_to IS NULL AND (SELECT g.caller FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) = $1))
        AND NOT ${mcSkippedSql("c.id", "$1")}
      ORDER BY c.next_at LIMIT 200`, [u, WHY_HUMAN, String(STALE_NEXT_DAYS)])).rows;
    await blindAttempts(rows, u, req);   // 履歴を伏せるリストは、回数も自分がかけた分だけにそろえる（左の画面と同じ）
    const now = Date.now();
    const items = rows.map((r) => {
      const at = new Date(r.next_at).getTime();
      return { leadId: r.id, listId: r.list_id, list: r.list_name || "", company: r.company || "", person: r.person || "", phone: r.phone || "",
        nextAt: r.next_at, lastAt: r.last_at, attempts: r.attempts || 0, high: !!r.fu_high_at, lastOutcome: r.last_outcome || "", memo: clip(String(r.memo || "").replace(/\s+/g, " "), 80),
        overdue: at <= now, days: Math.ceil((at - now) / 86400e3) };
    });
    res.json({ items, overdue: items.filter((x) => x.overdue).length, week: items.filter((x) => !x.overdue).length });
  }));
  // 「かける」の関所で止まる古いリード（none）の一覧（2026-12-16 福井さん「会社名の一覧を人ごと・分類つきで」）。管理者だけ・読むだけ（mcalloccheck.js noneAudit）
  app.get("/api/mccall/gate/none-audit", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが見られます" });
    const { noneAudit } = await import("./mcalloccheck.js");
    res.json(await noneAudit({ rows: req.query.rows === "1", offset: Number(req.query.offset) || 0, limit: Number(req.query.limit) || 10000, cap: 10000 }));
  }));
  app.get("/api/mccall/queue", guard(async (req, res) => {
    let ids = await myListIds(req); const listId = parseInt(req.query.list, 10);
    const u = me(req);
    // 見張り：「かける」が空で返ったら、理由を管理者に知らせる（2026-11-27）。インターン生が「担当のリストすべて」で開いたときだけ。返す中身は変えない
    //   施策を1つ選んでいるとき（gp）も知らせない：空になっても「かけるリスト」に戻せばかけられるので、詰まりではない
    let gp = null;
    { const j0 = res.json.bind(res); res.json = (b) => { if (b && Array.isArray(b.items) && !b.items.length && !req.query.list && !gp) isMcIntern(u).then((it) => watchQueue(u, b, { intern: it })).catch(() => {}); return j0(b); }; }
    // 商材で分ける（2026-11-24 福井さん）。list=-1 は「キャリミキのリストすべて」。
    //   「担当のリストすべて」（list なし）は MOCHICA のリストだけにする（キャリミキの会社が MOCHICA のトークの流れに混ざらないように）
    const prod = ids.length ? new Map((await P().query(`SELECT id, product FROM mc_call_lists WHERE id = ANY($1)`, [ids])).rows.map((r) => [r.id, r.product || "mochica"])) : new Map();
    // リストを1本（またはキャリミキすべて）選んだときは、今日かけるリストの人でも選んだリストからかける（2026-11-24 福井さん「リスト選択が止まっていて選べない」）
    const cmPick = listId === -1 || listId > 0;
    if (listId === -1) ids = ids.filter((x) => prod.get(x) === "careermixer");
    else if (!(listId > 0)) ids = ids.filter((x) => prod.get(x) !== "careermixer");
    // 今日かけるリストの人は、入れ先のリスト（と本人の掛け直しのあるリスト）だけ。画面のリストの選び方は使わない（2026-11-23 福井さん）。
    //   ただしキャリミキを選んだときは、今日かけるリスト（MOCHICA）ではなく選んだキャリミキのリストからかける
    let tm = null;
    try { if (!cmPick) tm = await todayModeFor(u); }
    catch (e) { if (/禁止/.test(String(e && e.message))) return res.json({ ok: true, items: [], later: 0, noTalk: [], researching: 0, stop: "ban" }); console.error("[mccall] かけるリストを読めませんでした（今までの出し方で出します）", e.message); }
    if (tm && !ids.includes(tm.tid)) ids.push(tm.tid);
    // 施策を1つだけ選んでかける（2026-12-24 福井さん「かけるリストに入ると混ざって見れないから、施策のグループ別にリスト選択で別に出したい」）。grp＝グループの番号。
    //   かけてよい会社の決まり（今日の分・関所・禁止・所有者）は「かけるリスト」と同じで、そこから選んだ施策の会社だけを残す。
    //   選んだ施策がもう無い（かけ終わった・止めた）ときは、いつもの「かけるリスト」を返して grpGone で画面に知らせる（空の画面で止めないため）
    const grpAsk = cmPick ? 0 : parseInt(req.query.grp, 10) || 0;
    const mz = tm ? _todayMeas.get(u) : null, mzOk = !!mz && mz.day === tm.day, grps = mzOk && mz.grps ? mz.grps : new Map();
    if (grpAsk) gp = grps.get(grpAsk) || null;
    const grpInfo = grpAsk ? (gp ? { grp: { id: gp.id, name: gp.name } } : { grpGone: true }) : {};
    // 担当のリストが1本も無いときは、なぜかを返す（インターンと判定されていない／リストのメンバーに入っていない／リストが無い）。
    //   画面に「何をすればよいか」まで出して、本人も管理者も迷わないようにする（2026-11-23 福井さん「初週を止めずに回す」）
    if (!ids.length) return res.json({ ok: true, items: [], later: 0, noTalk: [], researching: 0, why: await whyNoList(req) });
    const asked = tm ? ids : listId > 0 ? ids.filter((x) => x === listId) : ids;
    // 売り先（リスト）と売り方（トーク）はセット。トークの無いリストは「かける」に出さない（2026-11-20 福井さん）
    const withTalk = await listsWithTalk(asked);
    const use = asked.filter((x) => withTalk.has(x));
    // noTalkLists は id も付ける（管理者が「かける」の画面からそのリストにトークを写す・書くため。2026-11-25）。noTalk は名前だけ（今までの画面のため残す）
    const noTalkLists = tm ? (withTalk.has(tm.tid) ? [] : [{ id: tm.tid, name: TODAY_LIST_NAME }])   // 今日かけるリストの人は、入れ先のリストのトークだけが要る
      : asked.length > use.length ? (await P().query(`SELECT id, name FROM mc_call_lists WHERE id = ANY($1) AND NOT closed AND NOT stock ORDER BY id`, [asked.filter((x) => !withTalk.has(x))])).rows : [];
    const noTalk = noTalkLists.map((r) => r.name);
    const today = tm ? { ...tm.info, list: tm.tid } : null;
    if (!use.length) return res.json({ ok: true, items: [], later: 0, noTalk, noTalkLists, researching: 0, today, ...grpInfo });
    // アプローチ禁止の名簿が読めないときは順番を出さない（禁止の会社に架けないための安全側）。
    //   ただし「エラー」ではなく、なぜ止まっているか・どうすればよいかを画面に出し、画面は少しずつ読み直す
    try { await banListOrStop(); }
    catch { return res.json({ ok: true, items: [], later: 0, noTalk, researching: 0, stop: "ban", today }); }
    // MQL（2026-11-23）：「かけてはいけない・かけても無駄」なリードは出さない（印は mcsfsync.js が付ける。外れたリードは消さない）。
    //   環境変数 MCCALL_MQL_GATE=0 で外すのをやめられる
    const mqlGate = mqlGateOn();
    // 今日かけるリストの人：今日の分（入れ先のリストで本人の担当・today_day が今日）＋時刻が来た本人の掛け直し（担当が本人か、担当なしで最後にかけたのが本人）。
    //   tid は数・day は日付の形なので、そのまま SQL に書く（ほかの問い合わせと $ の数を変えないため）
    // 検討時期待ちの会社（検討時期の2か月前まで）は出さない。ただし情報が1年以上前なら出す（whenHoldSql・2026-11-25 福井さん）
    const HOLD_Q = whenHoldSql("mc_call_leads");
    //   施策を選んだときは、入れている施策の会社をまとめて読み（ほかの施策の残りの件数も欄に出すため）、並べる前に選んだ施策だけに絞る
    const idList = (xs) => [...xs].filter(Number.isInteger).join(",");
    const base = queueBaseSql(tm) + (gp ? ` AND id = ANY('{${idList(new Set([...grps.values()].flatMap((g) => [...g.ids])))}}'::bigint[])` : "");
    const order = `(next_at IS NOT NULL) DESC, next_at, COALESCE(hot,0) DESC, attempts, id`;
    // 順番は mccadence.js の rankQueue で決める（約束の掛け直し → 時刻が来た掛け直し → ホット度・検討時期・在席時間の順）。SQL では候補を多め（300件）に絞るだけ
    //   候補の300件には、アポ確率の高い会社を先に入れる（2026-11-27 オーナー。前は人が付けた優先度で選んでいた）
    //   候補を選ぶときも、90日より前に過ぎた予定は「予定なし」と同じに数え、過ぎた予定は最近過ぎたものから選ぶ（rankQueue と同じ決まり。2026-11-25 福井さん）
    //   今日の分に入っている会社は、今日の分の並び（today_ord）の順に候補へ入れる（候補の300件に、並びの上のほうが必ず入るように。画面の並びも rankQueue で同じ順）
    const ordSql = tm && /^\d{4}-\d{2}-\d{2}$/.test(tm.day) ? ` (CASE WHEN today_day = '${tm.day}' THEN today_ord END) ASC NULLS LAST,` : "";
    //   施策の会社は、約束の掛け直しの次に候補へ入れる（掛け直しだけで300件が埋まっても漏れないように。画面の並びも rankQueue で同じ順。2026-12-23）
    //   施策を選んだときは、その会社の施策の名前と入れた時刻を、選んだ施策のものにする（2つの施策に入っている会社があるため）
    const meas0 = mzOk && mz.map.size ? mz.map : null;
    const meas = gp ? new Map([...(meas0 || []), ...[...gp.ids].map((id) => [id, { name: gp.name, at: gp.at }])]) : meas0;
    const measIds = meas ? idList(meas.keys()) : "";
    const measSql = meas ? `COALESCE(next_why = $3 AND next_at > now() - interval '${STALE_NEXT_DAYS} days', false) DESC, (id = ANY('{${measIds}}'::bigint[])) DESC, ` : "";
    const pickSql = gp ? `(id = ANY('{${idList(gp.ids)}}'::bigint[])) DESC, ` : "";   // 選んだ施策を候補の先頭に（300件ずつ読むので、ほかの施策で埋まらないように）
    const rankOrder = `${pickSql}${measSql}(next_at IS NOT NULL AND next_at > now() - interval '${STALE_NEXT_DAYS} days') DESC, COALESCE(next_why = $3, false) DESC,${ordSql} apo_p DESC NULLS LAST, next_at DESC NULLS LAST, COALESCE(hot,0) DESC, attempts, id`;
    // emp_t＝リードの元の行に書いてある従業員数（CSV・SF の列、BALES の行）、emp_r＝企業調査で分かった従業員数（下の queueOut で使う）
    // st_sf＝夜に SF から読み直したリードの状況（sfx）、st_b＝BALES の行に控えた SF のリードの状況（今日かけるリストの人のアーカイブを外すのに使う。2026-12-02）
    //   today_ord は今日の分の並び（今日の分に入っている会社だけ。前の日の並びは使わない）
    const cols = `id, list_id, company, person, hot, attempts, last_at, next_at, next_why, last_outcome, cross_from, miss_streak, hearing, gate, phone, info, sf_lead_id, apo_p, apo_why, src, src_key, mql, (research_at IS NOT NULL) AS researched, revived_at, revive_why,
      ${tm && /^\d{4}-\d{2}-\d{2}$/.test(tm.day) ? `CASE WHEN today_day = '${tm.day}' THEN today_ord END AS today_ord,` : ""}
      ${queueOutColsNow()}`;
    // 企業調査が終わった会社を先に出す（架電者が調べなくてよいように）。
    //   調べ終わった会社が足りないときは、まだの会社も後ろに足して出す（「調査中」と出すだけで、かけてよい）。
    //   以前は調べ終わるまで出さなかったので、8人が同時にかけると調べが追いつかず「かける」が空になって待つことがあった（2026-11-23）
    const gate = researchGate();
    //   施策の会社は、企業調査がまだでも候補に入れる（「調査中」と出してかけられる）。取り込んだばかりで調査が済んでいないため、
    //   調べ終わった掛け直しが60件以上ある人では、並べる前にここで落ちて1件も出なかった（2026-12-23 本番の足立さん）
    const doneSql = !gate || gp ? "" : meas ? ` AND (research_at IS NOT NULL OR id = ANY('{${measIds}}'::bigint[]))` : " AND research_at IS NOT NULL";
    let cand0 = (await P().query(`SELECT ${cols} FROM mc_call_leads
      WHERE ${base}${doneSql} ORDER BY ${rankOrder} LIMIT 300`, [use, u, WHY_HUMAN])).rows;
    let researching = 0;
    if (gate) {
      const wait = (await P().query(`SELECT ${cols} FROM mc_call_leads WHERE ${base} AND research_at IS NULL ORDER BY ${rankOrder} LIMIT 60`, [use, u, WHY_HUMAN])).rows;
      researchSoon(wait.slice(0, researchHeadN()).map((r) => r.id), { wait: true });   // すぐ次にかける数社だけ（業務時間中は3社。先回りは夜）
      if (wait.length) {
        researching = +(await P().query(`SELECT count(*) FROM mc_call_leads WHERE ${base} AND research_at IS NULL`, [use, u])).rows[0].count;
        if (cand0.length < 60) { const has = new Set(cand0.map((r) => r.id)); cand0.push(...wait.filter((r) => !has.has(r.id))); }
      }
    }
    // まだ MQL の印の無い（取り込んだばかり・計算のしかたが新しくなった）リードは、出す前にその場で判定する（2026-11-23）
    const mqlFix = async (rs) => {
      const stale = rs.filter((r) => !r.mql || (r.mql.v || 0) < MQL_V).map((r) => r.id);
      if (!stale.length) return rs;
      try { const { map } = await computeMql({ leadIds: stale }); rs = rs.map((r) => (map.has(r.id) ? { ...r, mql: map.get(r.id) } : r)); }
      catch (e) { console.error("[mccall] MQL をその場で判定できませんでした（夜に付け直します）", e.message); }
      return mqlGate ? rs.filter((r) => mqlPass(r.mql)) : rs;
    };
    // アプローチ禁止の会社は順番に出さない（取り込んだあとで禁止になった会社も、ここで毎回はじく）
    // BALES の所有者（kinbot で割り振った担当があればそちら）がほかの人の会社は出さない（2026-11-26 福井さん「所有者が大沢 瑛太の 親和電機株式会社 が
    //   福井の架電リストに出てきた。BALES の所有者をそのまま MOCHICALL に」）。掛け直し・リストを選んだときの担当なしのリードも、ここで毎回はじく。
    //   BALES に名前の当たらない管理者は見ない（リストの確かめ・代わりにかけることがあるため）。所有者を読めないときは今までどおり出す（「かける」を止めないため）
    let ownIdx = null, ownMe = "";
    try {
      const bm = await balesMain();
      if (bm) { ownMe = await todayOwnerOf(u, bm); if (ownMe || !isAdmin(req)) ownIdx = await mcBalesOwnerIndex(bm.listKey, bm.col); }
    } catch (e) { console.warn("[mccall] BALES の所有者を読めませんでした（所有者で外さずに出します）", e.message); }
    //   顧客リスト（CS）の会社は、BALES の新規営業の持ち主ではなく CS がかけるので、持ち主では外さない（2026-12-01 福井さん）
    // 従業員数99名以下の会社は出さない（2026-11-30 困ったボタン「従業員が少ない企業が入っている」→ 福井さん「99名以下を外す」＝リスト管理の対象外と同じ線）。
    // 今日かけるリストの人には、SF のリードの状況がアーカイブの会社も出さない（2026-12-02 困ったボタン「リード状況アーカイブが出てくる」）。
    //   決まりの中身（外さないもの：キャリミキ・顧客リスト・本人が決めた掛け直しの従業員数）は mcicp.js の queueOut
    // 今日、本人が同じ会社名の別の行でかけていたら出さない（2026-12-07 福井さん「午前中かけた企業が午後かけるリストに出現」。例：株式会社せんどう）。
    //   同じ会社でも、CSV の行と SF の行で電話番号などが違うと重複として止まらず、別のリードとして2回かかってしまう。
    //   会社名は companyKey（株式会社・空白・全角半角をならす）で比べる。本人が決めた掛け直しの約束（WHY_HUMAN）は、約束の時刻にかけるので外さない。
    //   読むのは今日の自分の記録だけ（SF・AI は呼ばない）。読めないときは外さず今までどおり出す（「かける」を止めないため）
    const calledSameCo = await calledSameCoOf(u);
    //   関所（2026-12-15 福井さん「絶対に混ざらない。各メンバーの受け口でも」）：「かける」に出す前に、かけるリストの条件（流れの判定・アポ・お断り・アーカイブ）を
    //   リスト管理と同じ1か所（db.js mcGateRows）で見る。今日の分の外の掛け直し・リストを選んだとき・今日の分が0件で「担当のリストすべて」に戻ったときも同じ。
    //   キャリミキ・顧客リスト（CS）は別の商材なので見ない。人が約束した掛け直し・ナーチャリング（コネクト情報など）は 12/8 の決め
    //   「コネクト情報を獲得したリードは入れ替えで外さない」があるので出す（件数は keep として残す。MC_GATE_KEEP_OFF=1 で止める＝福井さんの判断待ち）
    //   弾いた会社で候補が足りなくなったら、次の300件を読んで足す（queueFill。弾かれる会社が並びの上に固まっても「かける」を空にしない）。
    //   関所の記録（件数）は、読み足した分も合わせて最後に1回だけ残す
    const gNg = [], gKeep = [];
    const filt = async (rows0) => {
      const rows = await mqlFix(rows0);
      const gb = await queueGate(rows.filter((r) => prod.get(r.list_id) !== "careermixer"), u, { note: false });
      gNg.push(...(gb.ng || [])); gKeep.push(...(gb.keep || []));
      return rows.filter((r) => !gb.has(r.id) && !calledSameCo(r) && !approachBanHitLeadSync(r) && (r.src === "cust" || !mcOwnedByOther(ownIdx, ownMe, r))
        && !queueOut(r, { careermixer: prod.get(r.list_id) === "careermixer", today: !!tm, human: WHY_HUMAN }));
    };
    const more = async (seen) => (await P().query(`SELECT ${cols} FROM mc_call_leads
      WHERE ${base}${doneSql} AND NOT (id = ANY($4::bigint[])) ORDER BY ${rankOrder} LIMIT 300`, [use, u, WHY_HUMAN, seen])).rows;
    let cand;
    try { cand = (await queueFill(cand0, more, filt, { page: 300 })).cand; }
    catch (e) { console.error("[mccall] 候補を読み足せませんでした（最初の300件だけで出します）", e.message); gNg.length = 0; gKeep.length = 0; cand = await filt(cand0); }
    if (gNg.length || gKeep.length) mcGateNote([...gNg, ...gKeep], { stage: "queue", member: u, rows: false }).catch(() => {});
    //   入れている施策ごとの、いま出せる会社の数（リストの欄に出す）。n＝まだかけていない・redo＝1回かけたあとの掛け直し（施策を選んだときだけ数える。ふだんは候補の300件に入りきらないため）
    //   more＝候補の1ページが施策の会社だけで埋まった（まだ先がある）
    const measures = [...grps.values()].map((g) => { let n = 0, redo = 0;
      for (const r of cand) if (g.ids.has(Number(r.id))) { if (r.last_at && new Date(r.last_at).getTime() >= g.at) redo++; else n++; }
      return { id: g.id, name: g.name, n, ...(gp && gp.id === g.id ? { redo } : {}), more: cand0.length >= 300 && g.ids.has(Number(cand0[cand0.length - 1].id)) && n > 0 }; }).sort((a, b) => b.n - a.n);
    if (gp) cand = cand.filter((r) => gp.ids.has(Number(r.id)));
    // 掛け直しの約束・時刻が来た掛け直し（tier 0・1）と調べ終わった会社を前に、まだ調べていない会社を後ろに
    //   掛け直し（tier 0・1）より後ろは、アポ確率の高い順（rankQueue の中で並べる。2026-11-27 オーナー「優先度を外し、並びはアポ確率で」）
    const ranked = rankQueue(cand, new Date(), meas);
    //   リサイクルから復活した会社は、7日の間「なぜこの順か」の先頭にそう出す（前回と時期・状況が変わっている前提で話すため。2026-12-01 第2段）
    for (const r of ranked) if (revivedRecently(r.revived_at)) r.reasons = [reviveText(r.revive_why, r.revived_at), ...(r.reasons || [])].slice(0, 3);
    const front = (r) => r.tier < 2 || r.measure || r.researched;
    // 画面に渡すのは必要な項目だけ（受付で聞いた直通などを、順番の一覧に載せない）
    const items = [...ranked.filter(front), ...ranked.filter((r) => !front(r))].slice(0, 60).map(({ hearing, gate: _g, phone: _p, info: _i, sf_lead_id: _s, src: _sr, src_key: _sk, mql: _m, revived_at: _ra, revive_why: _rw, last_at: _la,
      emp_t: _et, emp_r: _er, st_sf: _ss, st_b: _sb, ...x }) => x);
    //   本人が飛ばした会社は「あとで出る」にも数えない（出ないのに数だけ残らないように。2026-12-02）
    const later = (await P().query(`SELECT count(*) FROM mc_call_leads WHERE list_id = ANY($1) AND NOT done AND dup_of IS NULL AND next_at > now() AND next_at < $2${mqlGate ? ` AND ${MQL_OK_SQL}` : ""}${tm ? " AND assigned_to = $3" : ""}
      AND NOT ${mcSkippedSql("mc_call_leads.id", "$3")}${gp ? ` AND id = ANY('{${idList(gp.ids)}}'::bigint[])` : ""}`, [use, jstAt(new Date(), 23, 59), u])).rows[0].count;
    // 出せる会社が無いときは、残りがどこにあるか（ほかの人の担当・ほかの人が開いている）を返す
    let why = null;
    if (!items.length) {
      // todayOthers：ほかの人の今日かけるリストの今日の分（その人がかけるので、付け直しを勧めない。2026-11-25 福井さん「困った」：
      //   管理者の画面で「残りの214件はほかの人の担当です。担当を付け直してください」と出たが、中身はインターンの今日の分だった）
      const tidNow = ((await P().query(`SELECT id FROM mc_call_lists WHERE today_src AND biz=$1 ORDER BY id LIMIT 1`, [BIZ])).rows[0] || {}).id;   // todayList() は無いと作るので、ここでは読むだけ
      const r = (await P().query(`SELECT count(*) FILTER (WHERE assigned_to IS NOT NULL AND assigned_to <> $2) AS others,
          count(*) FILTER (WHERE assigned_to IS NOT NULL AND assigned_to <> $2 AND list_id = $3 AND today_day = $4) AS today_others,
          count(*) FILTER (WHERE (assigned_to IS NULL OR assigned_to = $2) AND locked_by IS NOT NULL AND locked_by <> $2 AND locked_at >= now() - interval '10 minutes') AS locked,
          count(*) FILTER (WHERE next_at > now()) AS waiting,
          count(*) FILTER (WHERE (assigned_to IS NULL OR assigned_to = $2) AND ${HOLD_Q}) AS held,
          count(*) FILTER (WHERE (assigned_to IS NULL OR assigned_to = $2) AND NOT ${MQL_OK_SQL}) AS not_mql
        FROM mc_call_leads WHERE list_id = ANY($1) AND NOT done AND dup_of IS NULL`, [use, u, tidNow || 0, todayDay()])).rows[0];
      // notMql：「かける」に出す条件（MQL）で外れている会社（2026-11-23）。理由は /api/mccall/mql/out で見られる
      why = { others: +r.others, todayOthers: +r.today_others, locked: +r.locked, waiting: +r.waiting, held: +r.held, notMql: mqlGate ? +r.not_mql : 0 };
    }
    // 今日かけるリストの人は、今日の分のうち残り（今日まだ1回もかけていない会社）も返す
    //   前は「終わっていない会社」を数えていて、不在・受付で掛け直しになった会社も残りに入ったままだった。
    //   そのため、かけても数字が減らなかった（2026-11-25 福井さん）。今日かけて掛け直し待ちの会社は wait で別に返す
    //   検討時期待ちの分は残りに数えず、別に held で返す（「残り○件なのに出ない」と迷わないように）
    //   本人が飛ばした会社も残りに数えない（もう出さないので。2026-12-02 福井さん）
    //   掛け直しの時刻がまだ来ていない会社も残りに数えない（「かける」には時刻まで出ないので「残り○件なのに出ない」になっていた。このあとの数は later に入る。2026-12-07）
    if (today) { const r = (await P().query(`SELECT count(*) FILTER (WHERE NOT ${HOLD_Q} AND (last_at IS NULL OR last_at < $4) AND (next_at IS NULL OR next_at <= now())) AS left,
          count(*) FILTER (WHERE NOT ${HOLD_Q} AND last_at >= $4) AS wait, count(*) FILTER (WHERE ${HOLD_Q}) AS held FROM mc_call_leads
        WHERE list_id=$1 AND assigned_to=$2 AND today_day=$3 AND NOT done AND dup_of IS NULL AND NOT ${mcSkippedSql("mc_call_leads.id", "$2")}`, [tm.tid, u, tm.day, jstDayStart(new Date())])).rows[0];
      today.left = +r.left; today.wait = +r.wait; today.held = +r.held;
      //   いま出せる施策の会社を、施策の名前ごとに数える（「かける」のリストの欄に出す。姜さんが入れたリストが本人の画面で見つからなかったため。2026-12-23）
      //   0件の施策も返す（「入れたのに見えない」と迷わないよう、欄に「今かける会社なし」と出す。2026-12-24）
      if (measures.length) today.measures = measures; }
    await blindAttempts(items, u, req);
    res.json({ ok: true, items: items.map((x) => ({ ...x, outcome: outcomeLabel(x.last_outcome), streak: x.miss_streak || 0, why: x.reasons })), later: +later, noTalk, researching, why, today, ...grpInfo });
    // 裏で：検討時期を読むための属性（seg）を計算し、SF の検討開始時期が書かれた日を埋める（次に開いたときの判定に効く。かける人を待たせない）
    //   画面は数十秒ごとに読み直すので、1分に1回まで
    if (!_whenBg && Date.now() - _whenBgAt > 60e3) _whenBgAt = Date.now(), _whenBg = (async () => { await refreshSeg(use, { budgetMs: 5000 }); await fillWhenSrc(await sfActor(req), use); })()
      .catch((e) => console.error("[mccall] 検討時期待ちの下準備ができませんでした（次に「かける」を開いたときにやり直します）", e.message)).finally(() => { _whenBg = null; });
  }));
  async function internRoster(users, reg) {
    const uName = new Map(users.map((x) => [String(x.email).toLowerCase(), x.name]));
    // 名簿の人は、メールで登録されていればその人。未登録なら名前で補う（その場合は「メール未登録」と出す）
    const people = [];
    const seen = new Set();
    for (const p of MCDASH_ROSTER.is) {
      const e = rosterEmailOf(reg, "is", p.sf);
      if (e) { seen.add(e); people.push({ name: uName.get(e) || p.sf, email: e, roster: true, key: p.sf, noEmail: false }); continue; }
      const hit = users.filter((x) => !(reg.get(String(x.email).toLowerCase()) || {}).is && rosterHit(x.name, [p]));
      if (!hit.length) { people.push({ name: p.sf || p.name, email: "", roster: true, key: p.sf, noEmail: true }); continue; }
      // 名簿の1人に当たるアカウントが複数あっても、1人は1行にする（先に見つけた1つを本人とし、残りは別名のメールとして持つ）。
      //   これまでは当たった全部を並べていたので、同じ人が増えて見えた（2026-12-08 福井さん「メンバーが増殖。インターンは8人」）
      const fresh = hit.map((x) => ({ x, e2: String(x.email).toLowerCase() })).filter((h) => !seen.has(h.e2));
      if (!fresh.length) continue;
      for (const h of fresh) seen.add(h.e2);
      people.push({ name: fresh[0].x.name || fresh[0].e2, email: fresh[0].e2, roster: true, key: p.sf, noEmail: true, aliases: fresh.slice(1).map((h) => h.e2) });
    }
    // 名簿の外のインターンも、同じ名前（旧字・順番・添え書きの違いをそろえて比べる）は1人にまとめる。
    //   名簿の人と同じ名前なら、その人の別アカウントなので並べない
    const foldSeen = new Set(people.map((p) => foldPersonName(p.name)).filter(Boolean));
    for (const x of users) {
      const e = String(x.email).toLowerCase(); if (seen.has(e)) continue;
      if (!(await isMcIntern(e).catch(() => false))) continue;
      seen.add(e);
      const f = foldPersonName(x.name);
      if ((f && foldSeen.has(f)) || rosterHit(x.name, MCDASH_ROSTER.is)) continue;
      if (f) foldSeen.add(f);
      people.push({ name: x.name || e, email: e, roster: false });
    }
    return people;
  }

  // ---- 管理者：インサイドの「かける」の状態（2026-11-23 福井さん「初週を止めずに回す」）----
  //   ダッシュボードの名簿のインサイド8名と、MOCHICA のインターンと判定された人について、
  //   「かける」に会社が出るか・出ないなら何が足りないか（アカウント・インターン判定・リスト・トーク・担当・企業調査）を1行ずつ返す。
  //   朝いちばんに管理者がこれを見れば、8人に1人ずつログインしてもらわなくても詰まりが分かる
  app.get("/api/mccall/readiness", adminOnly(async (req, res) => {
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email);
    const people = await internRoster(users, await loadPeople(true));
    let banOk = true; try { await banListOrStop(); } catch { banOk = false; }
    const gate = researchGate();
    const items = [];
    // 今日かけるリストの本人の判定（BALES の所有者の名前と合うか）も見る（2026-11-25：名字だけの所有者と合わず、今日かけるリストが出ない人がいた）
    const bm = await balesMain().catch(() => null);
    const claimed = new Set();
    // ここからは「かける」（/api/mccall/queue）と同じ決まりで数える（2026-11-27 福井さん「SHOWIN に移す。理由の表示が今の作りと合っているか」）。
    //   11/23 に作ったときの数え方は「担当のリストの、担当なしか本人の会社」だけで、そのあとに入った
    //   今日かけるリスト（手持ち300件→今日の100件）・検討時期待ち・BALES の所有者がほかの人の会社を見ておらず、
    //   「かけられる 1,200件」と出ても本人の「かける」は今日の分だけ、ということが起きていた。
    //   今日かけるリストの入れ先は読むだけ（todayList() は無ければ作るので呼ばない）。様子を見る画面から今日の分を作ったり担当を付けたりしない
    const tRow = (await P().query(`SELECT id, closed FROM mc_call_lists WHERE today_src AND biz=$1 ORDER BY id LIMIT 1`, [BIZ])).rows[0];
    const tid = tRow && !tRow.closed ? tRow.id : 0;
    const day = todayDay(), dayStart = jstDayStart(new Date());
    const admins = new Set((deps.adminEmails ? await deps.adminEmails().catch(() => []) : []).map((x) => String(x).toLowerCase()));
    let ownIdx = null; try { if (bm) ownIdx = await mcBalesOwnerIndex(bm.listKey, bm.col); } catch { ownIdx = null; }
    const HOLD_Q = whenHoldSql("mc_call_leads");
    for (const p of people) {
      if (!p.email) { items.push({ ...p, level: "stop", msg: "kinbot のアカウントが見つかりません（メール未登録）。本人に kinbot へログインしてもらい、下の「名簿とメール」でそのメールを登録してください" }); continue; }
      const intern = await isMcIntern(p.email).catch(() => false);
      let ids = await listIdsFor(p.email, {});
      // 「かける」でリストを選ばないときと同じく、キャリミキのリストは数えない
      if (ids.length) { const cm = new Set((await P().query(`SELECT id FROM mc_call_lists WHERE id = ANY($1) AND product = 'careermixer'`, [ids])).rows.map((r) => r.id)); ids = ids.filter((x) => !cm.has(x)); }
      const owner = bm ? await todayOwnerOf(p.email, bm).catch(() => "") : "";
      if (owner) claimed.add(owner);
      // 今日かけるリストから出す人か（todayModeFor と同じ決まり）。今日の分をまだ作っていなくても、本人が開けば作られて今日かけるリストから出る。
      //   今日の分が0件で作られたときだけ、今までの出し方（担当のリストすべて）に戻る（syncToday と同じ）
      const tOn = !!(owner && bm && (tid || !tRow));
      const peek = tOn ? await mcBalesTodayPeek(bm.listKey, { col: bm.col, val: owner }).catch(() => null) : null;
      const made = !!(peek && !peek.old);
      const zero = made && !peek.n;
      const tm = tOn && !zero ? { tid, day } : null;
      if (tm && tid && !ids.includes(tid)) ids.push(tid);
      const talk = await listsWithTalk(ids);
      const use = ids.filter((x) => talk.has(x));
      const todayNoTalk = !!(tm && tid && !talk.has(tid));
      // 今かけられる会社：queue と同じ条件の候補から、アプローチ禁止と BALES の所有者がほかの人の会社を外した数（多すぎるときは3,000件で止める）
      //   「かける」と同じ外し方（アポ禁・BALES の所有者・今日同じ会社名をかけた・従業員99名以下／SF アーカイブ）まで当てて数える（2026-12-07）
      const cand = use.length ? (await P().query(`SELECT id, company, phone, sf_lead_id, src, src_key, next_at, next_why, (research_at IS NULL) AS unr,
          jsonb_build_object('phones', info->'phones', 'contacts', info->'contacts') AS info, ${queueOutColsNow()}
        FROM mc_call_leads WHERE ${queueBaseSql(tm)} LIMIT 3000`, [use, p.email])).rows : [];
      const useOwn = !!ownIdx && (!!owner || !admins.has(p.email));
      const sameCo = use.length ? await calledSameCoOf(p.email) : () => false;
      const ok = cand.filter((r) => !approachBanHitLeadSync(r) && (r.src === "cust" || !(useOwn && mcOwnedByOther(ownIdx, owner, r))) && !sameCo(r) && !queueOut(r, { today: !!tm, human: WHY_HUMAN }));
      const c = use.length ? (await P().query(`SELECT count(*) FILTER (WHERE assigned_to IS NOT NULL AND assigned_to <> $2) AS others,
          count(*) FILTER (WHERE (assigned_to IS NULL OR assigned_to = $2) AND ${HOLD_Q}) AS held
        FROM mc_call_leads WHERE list_id = ANY($1) AND NOT done AND dup_of IS NULL`, [use, p.email])).rows[0] : { others: 0, held: 0 };
      let today = null;
      if (tm) {
        //   残り（left）は本人の画面と同じ数え方（掛け直しの時刻がまだの会社は数えない。2026-12-07）
        const r = tid ? (await P().query(`SELECT count(*) AS n, count(*) FILTER (WHERE NOT done AND NOT ${HOLD_Q} AND (last_at IS NULL OR last_at < $4) AND (next_at IS NULL OR next_at <= now())) AS left,
            count(*) FILTER (WHERE NOT done AND NOT ${HOLD_Q} AND last_at >= $4) AS wait, count(*) FILTER (WHERE NOT done AND ${HOLD_Q}) AS held
          FROM mc_call_leads WHERE list_id=$1 AND assigned_to=$2 AND today_day=$3 AND dup_of IS NULL`, [tid, p.email, day, dayStart])).rows[0] : { n: 0, left: 0, wait: 0, held: 0 };
        const I = (peek && peek.info) || {};
        //   audit＝今日の分1件ずつを「かける」と同じ式で振り分けた数（callable＝いま出る会社。理由別の数つき）。残り（left）は callable に合わせる（2026-12-07 福井さん）
        const audit = tid ? await slotAudit({ email: p.email, tid, day, ownIdx, owner, useOwn }).catch((e) => { console.warn("[mccall] かけるリストの内訳を数えられませんでした", e.message); return null; }) : null;
        today = { made, n: made ? peek.n : 0, inCall: +r.n, left: audit ? audit.callable : +r.left, wait: +r.wait, held: +r.held, audit,
          //   手持ちは今日かけられない会社を除いた数（枠に数えるもの。2026-12-07）。usable＝今日の分に入れられる会社の数（古い今日の分には無いので null）
          hold: made && I.hold != null ? Number(I.hold_use != null ? I.hold_use : I.hold) : null, usable: made && I.usable != null ? Number(I.usable) : null, mode: String(I.mode_label || ""), srcs: made && peek && Array.isArray(peek.srcs) ? peek.srcs : [] };
      }
      const n = { lists: ids.length, talkLists: use.length, now: ok.length, nowMore: cand.length >= 3000, unresearched: ok.filter((r) => r.unr).length, others: +c.others, held: today ? today.held : +c.held, mode: tm ? "today" : "all", today };
      let level = "ok", msg;
      if (today && !today.made) msg = `かけるリストはまだ作っていません（本人が「かける」を開くと、手持ちからかけるリストを作ります）。今かけられる掛け直し ${n.now}件`;
      else if (today && !today.inCall) msg = `かけるリスト ${today.n}件（まだ「かける」に入っていません。本人が開くと入ります）`;
      else if (today) msg = `かけるリスト 残り ${today.left}件／${today.inCall}件${today.wait ? `（掛け直し待ち ${today.wait}件）` : ""}・今かけられる ${n.now}件`;
      else msg = `今かけられる会社 ${n.now}件${n.nowMore ? "以上" : ""}${n.unresearched && gate ? `（うち企業調査中 ${n.unresearched}件。調査中でもかけられます）` : ""}`;
      //   今日の分のうち、いまかけられない会社の理由別の数（残りが多いのに出ない、を人が見て分かるように。2026-12-07）
      if (today && today.audit) { const w = Object.entries(today.audit.why).filter(([k, v]) => v > 0 && k !== "callable").map(([k, v]) => `${SLOT_WHY[k]} ${v}`); if (w.length) msg += `（出ない内訳：${w.join("・")}）`; }
      if (today && today.hold != null) msg += `。手持ち ${today.hold}件${today.usable != null ? `（今日かけられる ${today.usable}件）` : ""}${today.mode ? `（選び方：${today.mode}）` : ""}`;
      //   今日の分のリードソース別（多い順に3つ。過去失注も）（2026-12-08 福井さん「かけるの状態から見れるように」）。全部は today.srcs で画面に出す
      if (today && today.srcs && today.srcs.length) { const pl = today.srcs.reduce((t, x) => t + Number(x.pl || 0), 0); msg += `。リードソース別：${today.srcs.slice(0, 4).map((x) => `${x.s} ${x.n}`).join("・")}${today.srcs.length > 4 ? `ほか${today.srcs.length - 4}` : ""}${pl ? `（過去失注 ${pl}）` : ""}`; }
      if (n.held) msg += `。検討時期待ち ${n.held}件は時期が来るまで出しません`;
      if (!intern && !ids.length) { level = "stop"; msg = `MOCHICA のインターンと判定されていません（kinbot の名前「${p.name}」が名簿と合いません）。下の「名簿とメール」で、この人の行に kinbot のメールを登録してください`; }
      else if (!ids.length) { level = "stop"; msg = "入れるリストがありません。リストのメンバーに入れるか、メンバーを空（MOCHICA 全員）にしてください"; }
      else if (todayNoTalk) { level = "stop"; msg = "かけるリストにトークがありません。管理者のアカウントで「かける」を開くと出る案内から、トークを書いてください"; }
      else if (!use.length) { level = "stop"; msg = "入れるリストのどれにもトークがありません。管理者のアカウントで「かける」を開くと出る案内から、トークを書いてください"; }
      else if (!banOk) { level = "stop"; msg = "アプローチ禁止の名簿が読めないため、全員の「かける」を止めています。少し待って直らなければ、データベースと SF のつながりを確かめてください"; }
      else if (today) {
        // 今日かけるリストの人：残りがあるのに1社も出せないときだけ止まっている。かけ終わった・掛け直し待ちは止まっていない
        if (today.inCall && today.left && !n.now) { level = "stop"; msg += "。残りがあるのに出せません（ほかの人が開いている・BALES の所有者がほかの人の会社など）。リスト管理で担当を確かめてください"; }
        // かけるリストが少ないときは手持ちが足りない（未割り振り・SF リードの補充も尽きている）。切り出していた頃（TODAY_CUT）は今日の分の件数の半分を目安にした
        else if (today.made && today.n < (TODAY_CUT ? TODAY_N / 2 : TOPUP_LOW)) { level = "warn"; msg += TODAY_CUT ? `。かけるリストが少なめです（${TODAY_N}件の予定）。リスト管理で、この人に会社を割り振ってください` : `。かけるリストが少なめです（${today.n}件）。リスト管理で、この人に会社を割り振ってください`; }
      }
      else if (!n.now) { level = "stop"; msg = n.others ? `今かけられる会社がありません（残り ${n.others}件はほかの人の担当）。担当を付け直すか、リードを足してください` : `今かけられる会社がありません${n.held ? `（検討時期待ち ${n.held}件だけ）` : ""}。リードを足してください`; }
      else if (n.now < 20) { level = "warn"; msg += "。今日のうちに無くなりそうです。リードを足してください"; }
      if (zero) { msg += "（かけるリストが0件で作られたため、担当のリストすべてから出しています。リスト管理でこの人に会社を割り振ってください）"; if (level === "ok") level = "warn"; }
      // 名前で判定している人は「メール未登録」と添える（名前が変わると外れるので、メールで登録してもらう）
      if (p.noEmail) { msg += "（メール未登録：名前で判定しています。下の「名簿とメール」で登録してください）"; if (level === "ok") level = "warn"; }
      if (!owner && bm) { msg += "（かけるリスト：BALES の所有者の名前と合わないため出ません。下の「名簿とメール」でこの人の行にメールを登録するか、BALES の所有者の名前をそろえてください）"; if (level === "ok") level = "warn"; }
      items.push({ ...p, intern, ...n, owner, level, msg });
    }
    // 今日の分の内訳（リードソース別）（2026-12-07 福井さん「各メンバーの今日の200が、どこからのリードが何件か、帯で比率が一目で分かるように」）。
    //   式は切り口「リードソース」（mccuts.js の srcSql）と同じ（元のデータのリードソース → 取り込んだリストのリード元 → 取り込み元）。画面ごとに名前が食い違わないように。
    //   かけ終わった会社も含めて数える（「今日の200の顔ぶれ」を見るため。残りだけにすると、かけるほど比率が変わってしまう）。
    //   人ごとに数えると重いので、全員分を1回で読む。名前が多い人は上位12個と「そのほか」にまとめる（帯は小さいので、細かすぎると読めない）
    const inToday = items.filter((x) => x.today && x.today.inCall && x.email);
    if (tid && inToday.length) {
      const srcQ = `COALESCE(NULLIF(c.seg->>'source',''), (SELECT NULLIF(x.lead_source,'') FROM mc_call_lists x WHERE x.id = c.list_id), '取り込み元：' || (${SEG_DIMS.origin.sql}))`;
      const sr = (await P().query(`SELECT c.assigned_to AS e, ${srcQ} AS v, count(*) AS n FROM mc_call_leads c
        WHERE c.list_id = $1 AND c.assigned_to = ANY($2) AND c.today_day = $3 AND c.dup_of IS NULL GROUP BY 1, 2 ORDER BY 3 DESC, 2`, [tid, inToday.map((x) => x.email), day]).catch(() => ({ rows: [] }))).rows;
      const by = new Map();
      for (const r of sr) { const a = by.get(r.e) || []; a.push({ v: String(r.v || "（不明）"), n: +r.n }); by.set(r.e, a); }
      for (const x of inToday) {
        const a = by.get(x.email) || [];
        const top = a.slice(0, 12), rest = a.slice(12).reduce((t, y) => t + y.n, 0);
        x.today.srcs = rest ? [...top, { v: "そのほか", n: rest }] : top;
      }
    }
    // BALES の所有者のうち、だれにも結びつかない名前（今日かけるリストを作っても、だれの「かける」にも出ない）
    let orphans = [];
    if (bm) {
      const vals = await mcBalesValues(bm.listKey, bm.col).catch(() => []);
      const every = await everyoneNames();   // 全員分は所有者の値を1回だけ読み、手元で照合する（1人ずつ読むと重いため）
      for (const x of users) { const fm = new Set([foldPersonName(x.name)].filter(Boolean)); for (const p of MCDASH_ROSTER.is) if (rosterHit(x.name, [p])) for (const g of rosterForms(p)) fm.add(g); const o = pickBalesOwner(fm, vals, every); if (o) claimed.add(o); }
      orphans = vals.filter((x) => x.v && !claimed.has(x.v)).map((x) => ({ name: x.v, n: x.n }));
    }
    res.json({ ok: true, items, banOk, orphans, research: researchState() });
  }));

  // ---- 管理者：名簿とメール（2026-11-23 福井さん決定「本人をメールで登録する」）----
  //   名簿（インサイド・営業・架電の管理者）の1行ずつに、kinbot のログインのメールを結びつける。
  //   未登録の行には、名前で当たった人を「候補」として出す（押せば登録できるように）
  app.get("/api/mccall/people", adminOnly(async (req, res) => {
    const users = (await listUsers().catch(() => [])).filter((x) => x && x.email).map((x) => ({ email: String(x.email).toLowerCase(), name: String(x.name || x.email) }));
    const reg = await loadPeople(true);
    const rows = rosterRows().map((r) => {
      const email = rosterEmailOf(reg, r.kind, r.key);
      //   guessN＝名前で当たった人の数（コネクタの道具は1人だけ当たった行しか登録しない。画面はこれまでどおり最初の1人を候補に出す）
      const hits = email ? [] : users.filter((u) => !(reg.get(u.email) || {})[r.kind] && (r.kind === "admin" ? startsWithSurname(u.name, r.key) : rosterHit(u.name, [r.p])));
      const guess = (hits[0] || {}).email || "";
      return { kind: r.kind, kindLabel: PEOPLE_KINDS[r.kind], key: r.key, label: r.label, email, guess, guessN: hits.length };
    });
    res.json({ ok: true, rows, users: users.sort((a, b) => a.name.localeCompare(b.name, "ja")) });
  }));
  app.put("/api/mccall/people", adminOnly(async (req, res) => {
    const b = req.body || {};
    const row = rosterRows().find((r) => r.kind === b.kind && r.key === b.key);
    if (!row) return res.status(400).json({ error: "名簿の人が見つかりません。画面を読み直してください" });
    const email = String(b.email || "").trim().toLowerCase();
    if (email && !(await listUsers().catch(() => [])).some((x) => String(x.email || "").toLowerCase() === email)) return res.status(400).json({ error: "そのメールの kinbot のアカウントがありません。先に本人に kinbot へログインしてもらってください" });
    await setPerson(row.kind, row.key, email, me(req));
    if (deps.peopleChanged) deps.peopleChanged();   // 判定の覚えを捨てて、すぐ効くようにする
    _ownerMemo.clear();   // 今日かけるリストの本人の判定（BALES の所有者）も、登録したメールですぐ合うように
    res.json({ ok: true });
  }));

  // 担当のリストが無い理由（本人の画面に出す）
  async function whyNoList(req) {
    const u = me(req);
    if (isAdmin(req)) return { kind: "noList" };
    const name = (await nameMap()).get(u) || u;
    const intern = await isMcIntern(u).catch(() => false);
    const member = (await mochicaSet().catch(() => new Set())).has(u);
    const open = +(await P().query(`SELECT count(*) FROM mc_call_lists WHERE biz=$1 AND NOT closed AND NOT stock`, [BIZ])).rows[0].count;
    // MOCHICA の人と判定されていない（名前が名簿と合わない・メンバー設定が無い）と、「MOCHICA 全員」のリストが見えない
    if (!intern && !member) return { kind: "notIntern", name, open };
    return { kind: open ? "notMember" : "noList", name, open };
  }

  // 企業調査だけを読み直す（調査中で開いた会社に、調べ終わったら画面で出すため。1社の中身を全部読み直すと SF なども読みにいくので分ける）
  app.get("/api/mccall/leads/:id/research", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = (await P().query(`SELECT list_id, research, research_at FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!r || !(await leadOk(req, r.list_id, id))) return res.status(404).json({ error: "このリードは見つかりません" });
    res.json({ ok: true, research: r.research_at ? showableResearch(r.research) : null });
  }));
  // ---- 1社の中身（開くとほかの人の順番から外す） ----
  app.get("/api/mccall/leads/:id", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const u = me(req);
    const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません（リストから外された可能性があります）" });
    const viaInbound = await inboundAllows(u, id, req.query.inbound).catch(() => false);
    if (!viaInbound && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req,id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    if (req.query.callbackId) {
      if (!(await callbackAllows(req,id))) return res.status(409).json({error:"担当が変更されました。指定再架電を更新してください"});
      if (lead.dup_of || (await approachBanHitLead(lead))) return res.status(403).json({error:"この企業は架電できません。管理者が対象を確認してください"});
    }
    if (req.query.lock === "1") await P().query(`UPDATE mc_call_leads SET locked_by=$2, locked_at=now() WHERE id=$1`, [id, u]);
    // まだ企業調査が済んでいない会社を開いたら、先に調べるよう頼む（画面は「調査中」と出し、かけるのは止めない）
    // 前に調べられなかった会社（1日以上前）も、開いたときに先に調べ直す。いまの企業調査は AI を使わない無料の検索なので、お金は増えない
    const oldErr = lead.research && lead.research.status === "error" && lead.research_at && Date.now() - new Date(lead.research_at) > 86400e3;
    if (!lead.research_at || oldErr) researchSoon([id], { wait: true });   // 人が開いて待っている1社は、業務時間中もすぐ調べる
    const names = await nameMap();
    // 元のデータ（Bales は最新の取り込みを読む。DOC は call_targets を読むだけ）
    let data = {}, sf = null, detail = null;
    if (lead.src === "bales") {
      const [lk, rk] = String(lead.src_key).split("|");
      const r = (await P().query(`SELECT data, sf, detail FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [lk, rk]).catch(() => ({ rows: [] }))).rows[0];
      if (r) { data = r.data || {}; sf = r.sf || null; detail = r.detail || null; }
    } else if (lead.src === "doc") {
      const t = (await P().query(`SELECT t.company, t.person, t.phone, t.email, t.industry, t.stage, t.status, t.memo, t.assigned_to, l.name AS list_name
        FROM call_targets t LEFT JOIN call_lists l ON l.id=t.list_id WHERE t.id=$1`, [parseInt(lead.src_key, 10)]).catch(() => ({ rows: [] }))).rows[0];
      if (t) data = { ...t, assigned_to: names.get(String(t.assigned_to || "").toLowerCase()) || t.assigned_to };
    } else if (lead.src === "csv" || lead.src === "sf" || lead.src === "cust") {
      // SF から足したリードは、足したときの SF の中身を data に持っている（_ で始まる中の項目は画面に出さない）
      data = Object.fromEntries(Object.entries(lead.data || {}).filter(([k]) => !k.startsWith("_")));
    }
    const sfMailP = sfMailOf(req, lead, sf);   // ほかを読むあいだに SF のメールを読んでおく
    // BALES 以外で、過去の商談がまだ無い会社は、SF から当時の担当者つきで読んでおく（履歴を伏せるリストでは使わない）
    const oppsP = !(sf && sf.lead) && lead.sf_lead_id ? sfPastOppsOf(req, lead) : null;
    const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
    // 過去の履歴を伏せるリスト：自分の記録だけを出し、ほかの人・ほかの元データの記録は読まない（前の記録に引っぱられずにかけるため）
    //   伏せる相手の決まりは mcblind.js（管理者には見える・「インターンだけに伏せる」も選べる。2026-12-01 第6段）
    const blindList = (await P().query(`SELECT hide_history, hide_scope FROM mc_call_lists WHERE id=$1`, [lead.list_id])).rows[0] || {};
    const blind = blindOn(blindList, await viewerOf(req));
    // 過去の商談の事業部は、右の履歴と同じく所有者のメンバー管理の事業で決める（決まらなければ空＝札を出さない）。商談があるときだけ名簿を読む
    const bizOf = sf && Array.isArray(sf.opps) && sf.opps.length && !blind ? await bizByWho() : () => "";
    const blindSeen = !blind && !!blindList.hide_history;   // 伏せたリストだが、この人（管理者・社員）には見えている
    const logs = (await P().query(`SELECT * FROM mc_call_logs WHERE lead_id=$1 AND NOT undone${blind ? " AND caller=$2" : ""} ORDER BY created_at DESC LIMIT 50`, blind ? [id, u] : [id])).rows;
    // 番号ごとの「つながった実績」（MOCHICA の記録すべてから。リードが変わっても番号で数える）
    const phones = phonesOf(lead, data);
    if (phones.length) {
      const st = (await P().query(`SELECT regexp_replace(COALESCE(phone,''),'[^0-9]','','g') AS d, count(*) AS n,
          count(*) FILTER (WHERE reach <> 'none') AS reached, count(*) FILTER (WHERE outcome='invalid') AS invalid,
          (array_agg(outcome ORDER BY created_at DESC))[1] AS last, max(created_at) AS last_at
        FROM mc_call_logs WHERE NOT undone AND regexp_replace(COALESCE(phone,''),'[^0-9]','','g') = ANY($1) GROUP BY 1`, [phones.map((p) => p.digits)])).rows;
      const m = new Map(st.map((s) => [s.d, s]));
      for (const p of phones) { const s = m.get(p.digits); p.n = s ? +s.n : 0; p.reached = s ? +s.reached : 0; p.invalid = s ? +s.invalid > 0 : false; p.last = s ? outcomeLabel(s.last) : ""; p.lastAt = s ? jstText(s.last_at) : ""; }
    }
    // DOC でも同じ番号を持っているか（知らせるだけ。止めない）
    let docAlso = [];
    if (lead.src !== "doc" && phones.length) {
      docAlso = (await P().query(`SELECT l.name AS list, t.assigned_to, t.status FROM call_targets t JOIN call_lists l ON l.id=t.list_id
        WHERE NOT l.closed AND regexp_replace(COALESCE(t.phone,''),'[^0-9]','','g') = ANY($1) LIMIT 3`, [phones.map((p) => p.digits)]).catch(() => ({ rows: [] }))).rows
        .map((r) => ({ ...r, assigned_to: names.get(String(r.assigned_to || "").toLowerCase()) || r.assigned_to || "" }));
    }
    // これまで：MOCHICA の架電・Bales の活動・SF の商談を1本の時系列に
    const tl = logs.map((g) => ({ at: g.created_at, src: "kinbot", who: names.get(String(g.caller || "").toLowerCase()) || g.caller, title: outcomeLabel(g.outcome) + (g.reason ? `（${g.reason}）` : ""),
      text: [g.memo, g.gate && (g.gate.name || g.gate.hours || g.gate.direct || g.gate.biz) ? `受付で聞けたこと：${[g.gate.name && `担当 ${g.gate.name}`, g.gate.hours && `在席 ${g.gate.hours}`, g.gate.direct && `直通 ${g.gate.direct}`, g.gate.biz && `営業時間 ${g.gate.biz}`].filter(Boolean).join("・")}` : "",
        g.imp ? `担当者の印象：${impText(g.imp)}` : "", g.next_at ? `次回 ${jstText(g.next_at)}` : "", g.apo_at ? `アポ ${jstText(g.apo_at)}${g.apo_who ? `（空いていたクローザー：${g.apo_who}）` : ""}` : ""].filter(Boolean).join("\n"),
      memo: g.memo || "", reach: g.reach, cross: !!g.cross_from, logId: g.id, mine: String(g.caller || "").toLowerCase() === u && Date.now() - new Date(g.created_at).getTime() < 15 * 60e3,
      // kinbot が作ったアポの予定があり、直せる人（取った本人・担当 FS・管理者）にだけ「予定を直す」を出す（/api/mccall/logs/:id/apo-event）
      rec: !!(g.rec && g.rec.recId),   // 録音が結びついていれば「録音・文字起こし」を出す（/api/mccall/logs/:id/audio・transcript）
      // 担当者と話せた自分の記録には、あとからでも印象を付けられる（/api/mccall/logs/:id/imp）
      impOk: g.reach === "person" && (String(g.caller || "").toLowerCase() === u || isAdmin(req)), imp: g.imp || null,
      _ph: String(g.phone || "").normalize("NFKC").replace(/[^0-9]/g, "").replace(/^81(\d{9,10})$/, "0$1"), _by: String(g.caller || "").toLowerCase(),   // Zoom の同じ通話を1行にまとめる印（mergeZoomDup）
      apoEv: g.outcome === "apo" && !!g.apo_flow && !!((g.apo_flow.isEv && g.apo_flow.isEv.ok) || (g.apo_flow.fsEv && g.apo_flow.fsEv.ok))
        && (String(g.caller || "").toLowerCase() === u || (g.apo_flow.fs && g.apo_flow.fs.email === u) || isAdmin(req)),
      // 記録を後から直せる人（本人は自分の記録、管理者は全員分。15分を過ぎても直せる。2026-12-01 第4段・server/mcedit.js と同じ決まり）
      canEdit: String(g.caller || "").toLowerCase() === u || isAdmin(req), edited: +g.edit_n || 0 }));
    // このリード自身の BALES の行（BALES から入れたリードだけ）
    if (!blind) tl.push(...balesItems(detail, data, sf));
    // 資料送付も同じ時系列に出す（SF に書いた活動は下の SF の読み込みで二重にならないよう外す）
    const sends = (await P().query(`SELECT * FROM mc_doc_sends WHERE lead_id=$1${blind ? " AND sender=$2" : ""} ORDER BY created_at DESC LIMIT 20`, blind ? [id, u] : [id]).catch(() => ({ rows: [] }))).rows;
    for (const s of sends) tl.push({ at: s.created_at, src: "kinbot", who: names.get(String(s.sender || "").toLowerCase()) || s.sender, title: "資料送付",
      text: [`${s.to_addr} に送付${s.cc ? `（CC ${s.cc}）` : ""}`, s.doc_name ? `資料：${s.doc_name}` : "", docViewLine(s), s.sf_err ? "SF の活動には書けませんでした" : ""].filter(Boolean).join("\n") });
    // ヒアリングのメールも同じ時系列に（何を聞いたかが分かるように）
    const hmails = (await P().query(`SELECT * FROM mc_hear_mails WHERE lead_id=$1${blind ? " AND sender=$2" : ""} ORDER BY created_at DESC LIMIT 20`, blind ? [id, u] : [id]).catch(() => ({ rows: [] }))).rows;
    const hlabel = new Map(HEAR_ITEMS.map((x) => [x.k, x.label]));
    for (const s of hmails) tl.push({ at: s.created_at, src: "kinbot", who: names.get(String(s.sender || "").toLowerCase()) || s.sender, title: "ヒアリングのメール",
      text: [`${s.to_addr} に送付${s.cc ? `（CC ${s.cc}）` : ""}`, (s.keys || []).length ? `聞いたこと：${s.keys.map((k) => hlabel.get(k) || k).join("・")}` : "", s.sf_err ? "SF の活動には書けませんでした" : ""].filter(Boolean).join("\n") });
    // 日程調整メールも同じ時系列に（開かれたか・予約されたかが分かるように）
    const bmails = (await P().query(`SELECT * FROM mc_book_links WHERE lead_id=$1${blind ? " AND sender=$2" : ""} ORDER BY created_at DESC LIMIT 20`, blind ? [id, u] : [id]).catch(() => ({ rows: [] }))).rows;
    for (const s of bmails) tl.push({ at: s.sent_at || s.created_at, src: "kinbot", who: names.get(String(s.sender || "").toLowerCase()) || s.sender, title: s.sent_at ? "日程調整メール" : "日程調整の URL",
      text: [s.sent_at ? `${s.to_addr} に送付${s.cc ? `（CC ${s.cc}）` : ""}` : "URL を作成（ほかの方法で送る用）",
        s.booked_at ? `予約されました：${s.apo_at ? dayText(s.apo_at) : ""}${s.guest && s.guest.name ? `（${s.guest.name}様）` : ""}` : s.opened_at ? `開かれました（${s.open_n || 1}回）・まだ予約はありません` : "まだ開かれていません",
        s.sf_err ? "SF の活動には書けませんでした" : ""].filter(Boolean).join("\n") });
    // 問い合わせフォームの送信も同じ時系列に（送れなかったものも、なぜかが分かるように出す）
    const forms = (await P().query(`SELECT * FROM mc_form_sends WHERE lead_id=$1${blind ? " AND sender=$2" : ""} ORDER BY created_at DESC LIMIT 20`, blind ? [id, u] : [id]).catch(() => ({ rows: [] }))).rows;
    for (const s of forms) tl.push({ at: s.created_at, src: "kinbot", who: names.get(String(s.sender || "").toLowerCase()) || s.sender, title: "問い合わせフォーム",
      text: [FORM_ST[s.status] || s.status, s.url, s.note, s.sf_err ? "SF の活動には書けませんでした" : ""].filter(Boolean).join("\n") });
    // メール一斉配信・フォーム営業で送った記録（「いつ何を送ったか」を架電の前に見えるように。2026-12-24）。実際には送っていない「送ったことにした」記録もそう分かる言葉で出る
    tl.push(...await bulkTimeline(id, names, blind ? u : null).catch(() => []));
    // ほかの元データ（MOCHICA の別リスト・DOC・BALES の別の行・Zoom Phone・SF）を、由来に関係なく電話番号と会社名で集める（mchist.js）。
    //   SHOBO から書いた SF の活動は kinbot の記録と同じものなので、二重に出さないよう外す
    const past = blind ? { items: [], status: {} } : await pastApproach({ lead: { ...lead, sf_lead_id: lead.sf_lead_id || (sf && sf.lead && sf.lead.id) || null }, phones: phones.map((p) => p.digits), names,
      sfOwner: () => sfActor(req), coKey: companyKey, outcomeLabel, ownBalesKey: lead.src === "bales" ? String(lead.src_key) : "",
      skipTaskIds: [...logs.map((g) => g.sf_task_id), ...sends.map((s) => s.sf_task_id), ...hmails.map((s) => s.sf_task_id), ...forms.map((s) => s.sf_task_id)].filter(Boolean) });
    tl.push(...past.items);
    tl.sort((a, b) => new Date(b.at) - new Date(a.at));
    const tlAll = dedupeTimeline(mergeZoomDup(tl)); tl.length = 0; tl.push(...tlAll);
    // ひと目で（2026-11-18 福井さん「検討時期・採用ニーズ・過去架電内容が架電時に調べなくても一目でわかるように」）
    //   SF の決まった項目はそのまま出し、言葉は新しい記録から順に読んで最初に当たった1文を出す（いちばん新しい状況を見せるため）。
    //   kinbot の記録は自動で足した「次回 〇/〇」などで時期と取り違えないよう、メモだけを読む。
    //   根拠は相手の発言（架電の記録）だけ。送ったメール・MA の文面は読まない（2026-11-23 福井さん。mchist.js の spokenText）
    const glance = (() => {
      const L = (sf && sf.lead) || {};
      const sfv = (labels) => labels.map((k) => [k, String(L[k] ?? "").trim()]).filter(([, v]) => v);
      const hit = (key) => {
        for (const t of tl) { const s = spokenText(t); if (!s) continue; const j = judgeHot({ comment: s }, null)[key]; if (j.st) return { st: j.st, why: j.why, at: t.at, src: t.src, who: t.who || "", ...(key === "need" ? { full: s } : {}) }; }
        const d0 = blind ? null : spokenData(lead.src, data); if (!d0) return null;
        const j = judgeHot(d0, null)[key]; return j.st ? { st: j.st, why: j.why, at: null, src: lead.src === "doc" ? "DOC" : "Bales", who: "" } : null;
      };
      // 架電で聞いたヒアリングをいちばん上に（いちばん新しく、本人から聞いた値なので）
      const H = lead.hearing || {}; const kv = (arr) => arr.filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]);
      const by = H.at ? { at: H.at, who: names.get(String(H.by || "").toLowerCase()) || H.by || "" } : null;
      // 採用ニーズ：SF の「顧客の現状」をそのまま出すと連絡先・日程まで入って読めないので、失注理由と採用の数字だけを抜き出す（mcneed.js）。
      //   根拠の1文が商談メモの型を切ったもの（「■…・採用目標人数:20…」）なら、その元の本文からも同じように抜き出して、切れた文は出さない
      const nh = hit("need"); const tmpl = nh && looksTemplate(nh.why);
      const dig = needDigest(L, tmpl ? nh.full : "");
      const needHit = nh && !(tmpl && dig.length) ? { st: nh.st, why: nh.why, at: nh.at, src: nh.src, who: nh.who } : null;
      return { need: { kb: kv([["採用ニーズ", H.need], ["採用目標人数", H.target != null ? `${H.target}名` : ""], ["接触人数", H.contact != null ? `${H.contact}名` : ""]]), by, sf: dig, dig: true, hit: needHit },
        when: { kb: kv([["次卒の選考開始", H.when]]), by, sf: sfv(["検討開始時期", "現利用サービス更新予定月"]), hit: hit("when") } };
    })();
    for (const t of tl) delete t.memo;
    await tagBiz(tl).catch(() => {});
    const mynavi = await mynaviOf(lead.company).catch(() => null);
    // 利用ATS：SF の利用中ATS が無い会社だけ、公式サイトからの推定（mcats.js）を「ひと目で」に出す
    const sfAts = String(((sf && sf.lead) || {})["利用中ATS"] || (lead.seg || {}).ats || "").trim();
    const ats = sfAts ? { value: sfAts, sf: true } : await atsOfCompany(lead.company).catch(() => null);
    const newgrad = await newgradOf({ ...lead, pref: (lead.seg || {}).pref || "" }).catch(() => null);   // 新卒媒体の掲載（表の値より新しい掲載で見る）
    // トーク（リストごと・A/B は会社ごとに決まった1本）。記録にどの版で話したかを残す（2026-11-20 福井さん）
    const talk = await talkForLead(lead).catch(() => null);
    const script = talk ? talk.body : "";
    // 掛け直しの型：何回続けて届かなかったか／次に不在だった場合にいつ掛け直しになるか（記録の前に画面で見せる）
    const streak = lead.miss_streak || 0;
    //   受付で聞いた「いる時間」に2回かけても不在なら、その時間は外して見せる（記録のときの absentNext と同じ決まり。2026-12-01 第2段）
    //   営業時間（聞いた値・Google・公式サイトを1つにまとめたもの。mchours.js）が分かっていれば、自動の掛け直しをその中へ寄せる（記録のときと同じ決まり）
    const hours = await hoursForLead(lead).catch(() => null);
    const cadence = { streak, max: CADENCE.maxMiss, parked: !!lead.parked_at, next: fitNext(absentNext({ lead, logs, streak: streak + 1, now: new Date(), rates: await ratesNow() }), hours) };
    // リサイクル（寝かせ中・復活した）の印。架電画面の「この1本で確定させること」の欄に出す（2026-12-01 第2段）
    cadence.recycle = lead.recycle_at && new Date(lead.recycle_at).getTime() > Date.now() - RECYCLE.holdDays * 864e5 ? { holding: true, since: lead.recycle_at, why: lead.recycle_why || "" }
      : revivedRecently(lead.revived_at) ? { revived: true, text: reviveText(lead.revive_why, lead.revived_at) } : null;
    // メールは左の欄・ヒアリング欄・資料送付で同じものを使う（mcmail.js）
    const sm = await sfMailP;
    // SF から読んだ過去の商談（当時の担当者つき）。あれば BALES の商談と同じ形で画面に渡す（なければ今までどおり）
    const pastX = oppsP && !blind ? await oppsP : null;
    const pastSf = pastX && pastX.opps.length ? { lead: { owner: pastX.leadOwner }, opps: pastX.opps,
      sum: { n: pastX.opps.length, lastDate: pastX.opps[0].date, won: pastX.opps.some((o) => /受注/.test(o.stage) || /^0[6-8]/.test(o.stage)), lost: pastX.opps.some((o) => /失注/.test(o.stage)) } } : null;
    // 画面に出す過去の商談。履歴を伏せるリストでは出さない。先方の担当者（そのとき打ち合わせした人）を商談ごとに付ける
    //   （2026-11-30 困ったボタン「今年の6月や9月にアポを取った企業が出る」→ 福井さん「過去失注は出したまま、失注理由を見やすい画面に」）
    const sfOut = sf && sf.lead ? { lead: sf.lead, sum: sf.sum || null, opps: blind || !Array.isArray(sf.opps) ? [] : sf.opps.slice(0, 5).map((o) => ({ id: o.id || "", name: o.name || "", stage: o.stage || "", date: o.date || "", close: o.close || "", lost: o.lost || "", detail: o.detail || "", owner: o.owner || "", biz: bizOf(o.owner) })) } : pastSf;
    if (sfOut && Array.isArray(sfOut.opps) && sfOut.opps.length) {
      const cm = await sfOppContacts(req, sfOut.opps.slice(0, 3).map((o) => o.id)).catch(() => ({}));   // 画面に出すのは新しい3件まで
      // 10分の覚え（_pastOpps）と同じ入れ物を書き換えないよう、写しを作って付ける
      sfOut.opps = sfOut.opps.map(({ id, ...o }) => ({ ...o, contacts: cm[id] || cm[Object.keys(cm).find((k) => id && k.slice(0, 15) === id.slice(0, 15))] || [] }));
    }
    // 熱さ（激アツ・アツい）。手元の値を足すだけなので、AI もお金も使わない（mcheat.js）
    //   日程調整は MOCHICALL の URL と資料（doc-room）の予約画面の両方を見る（2026-12-15）
    let heat = null; try { heat = heatOf({ lead, glance, logs, books: [...bmails, ...docBookRows(sends)], ban }); } catch (e) { console.error("[mcheat]", e.message); }
    // 会社の項目（従業員数・業種・所在地・採用人数・採用区分・電話の種類。どこで分かった値かも付ける。mcfacts.js）と、担当者の印象（mcimp.js）
    const facts = await factsForLead(lead, { data, sfLead: sf && sf.lead, research: showableResearch(lead.research) }).catch((e) => { console.error("[mcfacts]", e.message); return null; });
    const imp = await latestImp(id, { onlyBy: blind ? u : "" }).catch(() => null);
    if (imp) imp.who = names.get(imp.by) || imp.by;
    // 関係のある会社（親会社・子会社・支店・グループと、電話が同じ別の会社。段階2の会社の番号から。押すと移れる会社だけ。無ければ空＝画面に何も出さない）
    const rel = await relatedOfLead(lead).catch(() => ({ items: [], more: 0, phone: [], phoneMore: 0 }));
    // 取り込んだリスト（展示会の出展企業など）から来た会社の印（2026-12-18 福井さん「小賀坂さんが架電画面でマイナビ 12/22東京会場ということを認識できるように」）。読めなくても会社は開く
    const fromLists = await importedListsOfLead(lead).catch((e) => { console.warn("[mccall] 取り込んだリストの印を読めませんでした", e.message); return []; });
    // 持ち主を決めきれない番号と候補の会社（つながったときに、画面で1タップして決める。2026-12-24 オーナー）。読めなくても会社は開く
    const phoneOpen = await phoneOpenOf(phones.map((p) => p.number), lead.company, u).catch((e) => { console.warn("[mccall] 決めきれない番号を読めませんでした", e.message); return []; });
    // docRooms：資料のルームがある送付の数。あれば画面が「資料のどこを見たか」を別に読みに行く（doc-room を待って会社を開くのを遅くしない）
    res.json({ ok: true, fromLists, phoneOpen, lead: { ...lead, research: showableResearch(lead.research), data }, script, talk, ban, phones, docAlso, docRooms: sends.filter((s) => s.room_id).length, glance, heat, mynavi, newgrad, ats, cadence, facts, hours: hours ? { text: hours.text, by: hours.by, src: hours.src, iru: hours.iru } : null, imp, rel,
      timeline: tl.slice(0, 120), hist: past.status, blind, blindSeen, blindMe: blind && !blindList.hide_history, summary: oneLine(logs[0], lead.gate, names),
      mails: leadMails({ lead, data, sf, sfEmail: sm.email }), mailErr: sm.err, sfNow: sm.err ? null : { person: sm.person || "", email: sm.email || "" },
      // opps：過去の商談（アポの日・フェーズ・失注の日・失注理由）。過去失注の会社を、なぜかけるのか・何で失注したのかが分かるように左に出す
      //   （2026-11-30 困ったボタン「今年の6月や9月にアポを取った企業が出る」→ 福井さん「過去失注は出したまま、失注理由を見やすい画面に」）。履歴を伏せるリストでは出さない
      sf: sfOut, cross: lead.cross_id ? (await P().query(`SELECT from_name, reason, at FROM mc_cross_moves WHERE id=$1`, [lead.cross_id])).rows[0] || null : null });
  }));
  // 開いたまま次へ行かなかったときに順番へ戻す
  // 飛ばした記録を残して、開いていた印を外す（レポートの「飛ばした」に数える。2026-11-25 福井さん）。
  //   この記録がある会社は、飛ばした本人の「かける」にもう出さない（db.js mcSkippedSql。2026-12-02 福井さん）
  app.post("/api/mccall/leads/:id/skip", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const u = me(req);
    await P().query(`INSERT INTO mc_call_skips (lead_id, list_id, caller) SELECT id, list_id, $2 FROM mc_call_leads WHERE id=$1`, [id, u]);
    await P().query(`UPDATE mc_call_leads SET locked_by=NULL WHERE id=$1 AND locked_by=$2`, [id, u]); res.json({ ok: true });
  }));
  app.post("/api/mccall/leads/:id/release", guard(async (req, res) => {
    await P().query(`UPDATE mc_call_leads SET locked_by=NULL WHERE id=$1 AND locked_by=$2`, [parseInt(req.params.id, 10), me(req)]); res.json({ ok: true });
  }));
  // 受付で聞けたことだけを残す（入力欄を離れたら自動で保存）
  app.post("/api/mccall/leads/:id/gate", guard(async (req, res) => {
    //   営業時間（biz）も残す。前はここで落としていて、欄に入れても保存されていなかった（2026-12-01 第5段で直した）
    const g = req.body || {}; const gate = { name: clip(g.name, 40), hours: clip(g.hours, 30), direct: clip(g.direct, 30), ...(clip(g.biz, 60) ? { biz: clip(g.biz, 60) } : {}), at: new Date().toISOString(), by: me(req) };
    await P().query(`UPDATE mc_call_leads SET gate=$2 WHERE id=$1`, [parseInt(req.params.id, 10), gate]); res.json({ ok: true, gate });
  }));
  // つながった番号が、候補のどの会社のものかを決める・取り消す（2026-12-24 オーナー「1タップで確かめて決める」）
  app.post("/api/mccall/leads/:id/phone-owner", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10), b = req.body || {}, u = me(req);
    const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await inboundAllows(u, id, b.inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req,id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    //   決められるのは、この会社の番号だけ（担当の会社を開いた形で、ほかの会社の番号を決められないように）
    const [lk, rk] = String(lead.src_key || "").split("|");
    const data = lead.src === "bales" ? ((await P().query(`SELECT data FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [lk, rk]).catch(() => ({ rows: [] }))).rows[0] || {}).data : ["csv", "sf", "cust"].includes(lead.src) ? Object.fromEntries(Object.entries(lead.data || {}).filter(([k]) => !k.startsWith("_")))
      : lead.src === "doc" ? (await P().query(`SELECT phone FROM call_targets WHERE id=$1`, [parseInt(lk, 10)]).catch(() => ({ rows: [] }))).rows[0] : null;
    if (!phonesOf(lead, data || {}).some((p) => normPhone(p.number).key === String(b.tel || ""))) return res.status(400).json({ error: "この会社の番号ではありません。会社を開き直して、もう一度選んでください" });
    const r = b.undo ? await unpickPhoneOwner({ tel: b.tel, by: u, admin: isAdmin(req) }) : await pickPhoneOwner({ tel: b.tel, corp: b.corp, by: u, leadId: id });
    res.status(r.ok ? 200 : r.status || 400).json(r);
  }));
  // ヒアリングで聞けたことだけを残す（欄を離れたら自動で保存。SF へは「記録して次へ」のときに書く）
  app.post("/api/mccall/leads/:id/hearing", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const lead = (await P().query(`SELECT list_id, hearing FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await inboundAllows(me(req), id, (req.body || {}).inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req,id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    const h = mergeHearing(lead.hearing, cleanHearing(req.body || {}));
    if (h) { h.at = new Date().toISOString(); h.by = me(req); }
    await P().query(`UPDATE mc_call_leads SET hearing=$2 WHERE id=$1`, [id, h]); res.json({ ok: true, hearing: h });
  }));
  // 架電メモから変わる会社の情報の下書き（2026-12-22 福井さん）。書くのは記録したときだけで、ここでは読んで比べるだけ（AI もお金も使わない）。
  //   画面のメモの下に「記録すると更新：検討時期 4月→6月」と出して、記録する前に確かめられるようにする
  app.post("/api/mccall/leads/:id/memo-facts/preview", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const lead = (await P().query(`SELECT list_id, hearing FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await inboundAllows(me(req), id, b.inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req, id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    // いま保存されている値と比べる（ヒアリング欄は欄を離れるたびに保存されるので、手で直した値もここに入っている）
    const r = applyMemoHearing(lead.hearing, readMemoHearing(clip(b.memo, 2000), { at: new Date(), pains: PAINS, choices: NEED_CHOICES }),
      { keep: handSet(b), choices: NEED_CHOICES });
    res.json({ ok: true, changes: r.changes });
  }));
  // 過去の架電メモからのまとめての更新（管理者）。status＝回した結果／backfill＝下見（dry=1・既定）か実行（17:00 以降だけ）／undo＝その回を戻す
  app.get("/api/mccall/memo-facts/status", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが見られます" });
    const s = (await getSettings()).memoFactsBackfill || null;
    const runs = await P().query(`SELECT run, count(*)::int AS n, count(DISTINCT lead_id)::int AS leads, count(*) FILTER (WHERE undone)::int AS undone, min(at) AS first_at, max(at) AS last_at
      FROM mc_memo_facts_log GROUP BY run ORDER BY max(at) DESC LIMIT 20`).then((r) => r.rows).catch(() => []);
    // rows=1 で変えた値の一覧（会社名・前の値・読み取ったもとの言葉）。run・k で絞れる（2026-12-22 一括更新の確かめ）
    const rows = req.query.rows === "1" ? await listMemoFacts(P, { run: clip(req.query.run, 80), k: clip(req.query.k, 30), limit: parseInt(req.query.limit, 10) || 500 }).catch(() => []) : undefined;
    res.json({ ok: true, backfill: s, runs, after: "2026-12-22T17:00:00+09:00", ...(rows ? { rows } : {}) });
  }));
  app.post("/api/mccall/memo-facts/backfill", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが回せます" });
    const dry = String(req.query.dry ?? (req.body || {}).dry ?? "1") !== "0";
    if (!dry && Date.now() < Date.parse("2026-12-22T17:00:00+09:00")) return res.status(400).json({ error: "まとめての更新は 17:00 以降に回します（福井さんの決定）。いまは dry=1 で下見だけできます" });
    const run = dry ? "dry" : `backfill-${new Date().toISOString().slice(0, 16)}-${me(req).split("@")[0]}`;
    const r = await backfillMemoFacts(P, { dry, run, pains: PAINS, choices: NEED_CHOICES, maxLeads: Math.max(0, parseInt(req.query.max, 10) || 0) });
    if (!dry) await saveSettings({ memoFactsBackfill: { ...r, done: true, sample: r.sample.slice(0, 10) } });
    res.json({ ok: true, ...r });
  }));
  app.post("/api/mccall/memo-facts/undo", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが戻せます" });
    const run = clip((req.body || {}).run, 80); if (!run) return res.status(400).json({ error: "戻す回（run）を指定してください" });
    const k = clip((req.body || {}).k, 30);   // k を付けると、その項目だけ戻す（例：line）
    res.json({ ok: true, run, k, ...(await undoMemoFactsRun(P, run, { k })) });
  }));
  // SF に入る項目の下書き（記録する前に画面に出す）。記録の本文と同じもの（ヒアリング・受付・断り理由・メモ）を送ってもらい、
  //   SF の今の値と比べて「新規・更新・追記・同じ」を返す。書くのは記録したとき（/log → sfWrite）だけで、ここでは書かない
  app.post("/api/mccall/leads/:id/sf-fill/preview", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const lead = (await P().query(`SELECT list_id, sf_lead_id, hearing, gate FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await leadOk(req, lead.list_id, id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    if (!lead.sf_lead_id || !/^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) return res.json({ ok: true, plan: [], note: "SF のリードと結びついていない会社なので、SF の項目には入りません" });
    const reach = String(b.reach || ""); const outcome = String(b.outcome || "");
    const hearing = reach === "person" ? mergeHearing(lead.hearing, cleanHearing(b.hearing || {})) : null;
    const g = b.gate || {}; const gate = g.name || g.direct ? { name: clip(g.name, 40), direct: clip(g.direct, 30) } : null;
    const cands = fillCands({ hearing, gate, reason: outcome === "reject" ? clip(b.reason, 60) : "", outcome, memo: clip(b.memo, 2000) });
    const day = jstDay();
    if (!cands.length) return res.json({ ok: true, plan: [] });
    let cur = null, note = "";
    try { cur = await Promise.race([sfCurrent(await sfActor(req), lead.sf_lead_id), new Promise((_, ng) => setTimeout(() => ng(new Error("SF の返事が遅い")), 5000))]); }
    catch (e) { note = `SF の今の値を読めませんでした（${String(e.message).slice(0, 60)}）。記録したときに比べ直します`; }
    if (cur && cur.IsConverted) return res.json({ ok: true, plan: [], note: "このリードは SF でコンバート済みなので、リードの項目には入りません（活動は残ります）" });
    res.json({ ok: true, plan: planFills(cands, cur || {}, { day }), note, known: !!cur });
  }));
  // リードの状況（SF の Lead.Status）を架電中に変える（2026-11-23 福井さん「リードのリードステージを変更できるように」）。
  //   選択肢は SF の選択リストをそのまま使う（kincall と同じ。組織の値と食い違って書けない、をなくすため）。30分だけ覚える
  let _stPick = null;
  async function statusPicklist(owner) {
    if (_stPick && Date.now() - _stPick.at < 30 * 60e3) return _stPick.v;
    const f = ((await describeObject(owner, "Lead")).fields || []).find((x) => x.name === "Status");
    const all = ((f && f.picklistValues) || []).filter((x) => x.active).map((x) => ({ value: x.value, label: x.label || x.value }));
    // 基本の7つ（01〜05・89・99）だけに絞る（2026-11-24 福井さん）。番号付きの値が1つも無い組織では、元どおり全部出す
    const picked = pickLeadStages(all); const v = picked.length ? picked : all;
    _stPick = { at: Date.now(), v }; return v;
  }
  async function statusLead(req, id) {
    const lead = (await P().query(`SELECT list_id, sf_lead_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return { code: 404, error: "このリードは見つかりません" };
    if (!(await inboundAllows(me(req), id, (req.body || {}).inbound || req.query.inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id))) return { code: 403, error: "このリストはあなたの担当ではありません" };
    if (!lead.sf_lead_id || !/^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) return { code: 200, none: "SF のリードと結びついていないので変えられません" };
    return { lead };
  }
  // いま SF で見えた・書いたリードの状況を、夜の読み直しを待たずに控え（sfx.Status）へ写す（DB だけ・SF は読まない）。
  //   「かける」で今日かけるリストの人にアーカイブを出さない判定（mcicp.js queueOut）が、SF で後からアーカイブになった会社にもすぐ効くように（2026-12-02）。
  //   まだ一度も SF を読み直していない（sfx が無い）リードには写さない（ほかの項目が空のまま「読んだ」ことにしないため）
  const noteSfStatus = (id, st) => (!st ? Promise.resolve() : P().query(`UPDATE mc_call_leads SET sfx = jsonb_set(sfx, '{Status}', to_jsonb($2::text))
      WHERE id=$1 AND sfx IS NOT NULL AND NOT (sfx ? '_missing') AND sfx->>'Status' IS DISTINCT FROM $2`, [id, String(st)])
    .catch((e) => console.warn("[mccall] リードの状況を控えに写せませんでした（夜の読み直しで直ります）", e.message)));
  app.get("/api/mccall/leads/:id/sf-status", guard(async (req, res) => {
    const r = await statusLead(req, parseInt(req.params.id, 10));
    if (r.error) return res.status(r.code).json({ error: r.error }); if (r.none) return res.json({ ok: true, options: [], note: r.none, unlinked: true });
    const owner = await sfActor(req);
    const [options, cur] = await Promise.all([statusPicklist(owner), sfCurrent(owner, r.lead.sf_lead_id)]);
    noteSfStatus(parseInt(req.params.id, 10), cur && cur.Status);
    // 今の値が7つ以外の古い名前（「NEW」「LS:89　リサイクル」など）なら、どの段階にあたるかも返す（画面で「旧の値」と分かるように）
    const st = stageOf(cur.Status); const inList = options.some((o) => o.value === cur.Status);
    res.json({ ok: true, options, current: cur.Status || "", converted: !!cur.IsConverted, legacy: cur.Status && !inList ? { label: st ? `${st.code}：${st.name}` : "", desc: st ? st.desc : "" } : null });
  }));
  app.post("/api/mccall/leads/:id/sf-status", guard(async (req, res) => {
    const r = await statusLead(req, parseInt(req.params.id, 10));
    if (r.error) return res.status(r.code).json({ error: r.error }); if (r.none) return res.status(400).json({ error: r.none });
    const owner = await sfActor(req); const st = String((req.body || {}).status || "");
    if (!(await statusPicklist(owner)).some((x) => x.value === st)) return res.status(400).json({ error: "SF のリードの状況にない値です。選び直してください" });
    let cur = await sfCurrent(owner, r.lead.sf_lead_id, true);
    //   コンバート済みなら、商談が終わっていれば同じ会社のコンバートしていないリードへ付け替えて、そちらの状況を変える（2026-12-21 福井さん）
    if (cur.IsConverted) {
      let sw;
      try { sw = await swapConverted(owner, r.lead.sf_lead_id, { by: me(req) }); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      if (sw.how === "open") return res.status(400).json({ error: `このリードは SF でコンバート済みで、商談が進行中${sw.stage ? `（${sw.stage}）` : ""}なので、リードの状況は変えられません。商談の側で進めてください` });
      r.lead.sf_lead_id = sw.id; cur = await sfCurrent(owner, sw.id, true);
    }
    // 05：コンバートが SF で「取引の開始で付く値」になっていると、直接は書けずに断られる。そのときは理由が分かる言い方で返す
    //   入力規則で断られたときは、空の項目を埋めて書き直す。埋められない項目が残れば何も書かずに need を返し、画面が入力欄を出す（2026-12-01 福井さん）
    const leadId = parseInt(req.params.id, 10);
    let w;
    try { w = await writeLeadStatus(owner, leadId, r.lead.sf_lead_id, st, { fills: (req.body || {}).fills || {} }); }
    catch (e) {
      if (e.rule) return res.status(400).json({ error: e.message });
      if (stageOf(st)?.code === "05") return res.status(400).json({ error: `SF が「${st}」への変更を受け付けませんでした。コンバートは SF の「取引の開始」で行ってください（${String(e.message).slice(0, 80)}）` }); throw e;
    }
    if (!w.ok) return res.json({ ok: false, need: w.need, why: w.why, status: st });
    _sfCur.delete(r.lead.sf_lead_id);
    await noteSfStatus(leadId, st);
    if (w.filled.length) console.log(`[mccall] リードの状況のために SF の決まりで要る項目を埋めた lead=${leadId} ${w.filled.map((x) => `${x.api}（${x.src}）`).join("・")} by ${me(req)}`);
    // リサイクル（89）にしたら今日から14日寝かせる。89 から外したら寝かせるのをやめる（2026-12-01 第2段）。失敗しても SF の変更は済んでいるので止めない
    await recycle.onStageSet(parseInt(req.params.id, 10), st, me(req)).catch((e) => console.error("[mcrecycle] リサイクルの印を付けられませんでした", e.message));
    console.log(`[mccall] リードの状況を変えた lead=${parseInt(req.params.id, 10)} ${cur.Status || "（空）"}→${st} by ${me(req)}`);
    res.json({ ok: true, current: st, prev: cur.Status || "", filled: w.filled });
  }));
  // ---- SF のリードと結びついていない会社を、架電画面から SF につなぐ（2026-11-24 福井さん「架電画面から SF リード新規作成」） ----
  //   リードの状況を変えられない・活動が SF に残らない、をその場でなくすため。
  //   重複リードを作らないよう、先に SF の MOCHICA のリードを会社名・電話で探し、あれば「結びつける」を勧める。
  //   新しく作るときのレコードタイプは必ず「Mochica（リード）」（DOC のリードと混ざらないように）。業種は画面で候補を自動推定し、SF の選択肢から確定する。
  //   レコードタイプの探し方と作る中身は、まとめての SF 立ち上げ（mcsfsync.js・mcmql.js leadFields）と同じものを使う（作り方を2通りにしない・2026-11-27）
  const phDigits = (p) => String(p || "").replace(/[^0-9]/g, "");
  // 会社名のゆれ（株式会社の前後・かっこ書き）を落とした芯の部分。SOQL の LIKE で探すのに使う
  const coCore = (c) => String(c || "").replace(/[（(][^）)]*[）)]/g, "").replace(/株式会社|有限会社|合同会社|一般社団法人|一般財団法人|医療法人|社会福祉法人|学校法人|\s/g, "").trim();
  async function linkLead(req, id) {
    const lead = (await P().query(`SELECT list_id, company, person, phone, info, sf_lead_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return { code: 404, error: "このリードは見つかりません" };
    if (!(await inboundAllows(me(req), id, (req.body || {}).inbound || req.query.inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id))) return { code: 403, error: "このリストはあなたの担当ではありません" };
    if (lead.sf_lead_id && /^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) return { code: 400, error: "この会社はもう SF のリードと結びついています。画面を読み直してください" };
    return { lead };
  }
  app.get("/api/mccall/leads/:id/sf-create", guard(async (req, res) => {
    const r = await linkLead(req, parseInt(req.params.id, 10)); if (r.error) return res.status(r.code).json({ error: r.error });
    const L = r.lead; const I = L.info || {}; const owner = await sfActor(req);
    const core = coCore(L.company); const dg = phDigits(L.phone);
    const ors = [];
    if (core.length >= 2) ors.push(`Company LIKE '%${soqlStr(core).replace(/[%_]/g, "")}%'`);
    if (L.phone) for (const p of new Set([String(L.phone).trim(), dg].filter((x) => x.length >= 8))) ors.push(`Phone = '${soqlStr(p)}'`, `MobilePhone = '${soqlStr(p)}'`);
    let cands = [], candErr = "";
    if (ors.length) {
      try {
        const recs = (await sfQuery(owner, `SELECT Id, Company, LastName, FirstName, Phone, MobilePhone, Status, IsConverted, Ban_Type__c, Owner.Name, LastActivityDate FROM Lead WHERE RecordType.Name LIKE '%Mochica%' AND (${ors.join(" OR ")}) ORDER BY IsConverted ASC, LastActivityDate DESC NULLS LAST LIMIT 10`)).records || [];
        cands = recs.map((x) => ({ id: x.Id, company: x.Company || "", person: [x.LastName, x.FirstName].filter(Boolean).join(" "), phone: x.Phone || x.MobilePhone || "", status: x.Status || "",
          converted: !!x.IsConverted, ban: x.Ban_Type__c || "", owner: (x.Owner && x.Owner.Name) || "", last: x.LastActivityDate || "",
          samePhone: !!dg && [x.Phone, x.MobilePhone].some((p) => phDigits(p) === dg) }));
      } catch (e) { candErr = `SF の同じ会社を探せませんでした（${String(e.message).slice(0, 80)}）`; }
    }
    const industries = globalThis.kbIndustry ? await globalThis.kbIndustry.options(owner).catch(() => []) : [];
    res.json({ ok: true, cands, candErr, industries,
      fields: { company: L.company || "", person: L.person || "", phone: L.phone || "", email: I.email || "", web: I.web || "" } });
  }));
  app.post("/api/mccall/leads/:id/sf-create", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const r = await linkLead(req, id); if (r.error) return res.status(r.code).json({ error: r.error });
    const owner = await sfActor(req); let sfId = "", made = false;
    if (b.link) {
      // 既にある SF のリードに結びつける。コンバート済み・アプローチ禁止のものは結びつけない（あとで書けない・かけてはいけないため）
      sfId = String(b.link).replace(/[^0-9A-Za-z]/g, "");
      if (!/^00Q[0-9A-Za-z]{12,15}$/.test(sfId)) return res.status(400).json({ error: "SF のリードの ID ではありません" });
      const x = ((await sfQuery(owner, `SELECT Id, IsConverted, Ban_Type__c, RecordType.Name FROM Lead WHERE Id = '${sfId}'`)).records || [])[0];
      if (!x) return res.status(400).json({ error: "SF にそのリードが見つかりませんでした" });
      if (x.IsConverted) return res.status(400).json({ error: "そのリードは SF でコンバート済みなので結びつけられません" });
      if (x.Ban_Type__c) return res.status(400).json({ error: `そのリードはアプローチ禁止（${x.Ban_Type__c}）になっています。かける前に確かめてください` });
      sfId = x.Id;
    } else {
      const f = b.fields || {}; const s = (v, n) => clip(String(v || "").trim(), n);
      const company = s(f.company, 255); if (!company) return res.status(400).json({ error: "会社名を入れてください" });
      const industry = s(f.industry, 80); if (!industry) return res.status(400).json({ error: "業種を選んでください（SF で必須です）" });
      const opts = globalThis.kbIndustry ? (await globalThis.kbIndustry.options(owner).catch(() => [])).map((o) => o.value) : [];
      if (opts.length && !opts.includes(industry)) return res.status(400).json({ error: "業種は SF の選択肢から選んでください" });
      const rt = await mochicaRtId(owner);
      if (!rt) return res.status(400).json({ error: `SF に「${MC_RT}」のレコードタイプが見つからないので作れません。管理者に確かめてください` });
      const email = s(f.email, 80);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "メールアドレスの形が正しくありません" });
      const fields = leadFields({ company, person: s(f.person, 80), phone: s(f.phone, 40), email, web: s(f.web, 255), industry }, rt);
      // 持ち主はかけた本人にする（代理アカウントのままだと、だれのリードか分からなくなるため）。見つからなければ SF の決まりに任せる
      const uid = await sfUserIdByEmail(owner, me(req)).catch(() => ""); if (uid) fields.OwnerId = uid;
      try { sfId = (await sfCreateRecord(owner, "Lead", fields)).id; }
      catch (e) { return res.status(400).json({ error: `SF にリードを作れませんでした：${String(e.message).slice(0, 200)}` }); }
      made = true;
    }
    // 作ったのに結びつけ損ねる、をなくすため、条件付きで書く（同時に別の人がつないでいたら上書きしない）
    const u = await P().query(`UPDATE mc_call_leads SET sf_lead_id=$2 WHERE id=$1 AND (sf_lead_id IS NULL OR sf_lead_id !~ '^00Q') RETURNING id`, [id, sfId.slice(0, 18)]);
    if (!u.rowCount) return res.status(409).json({ error: `ほかの人が先に SF のリードと結びつけていました${made ? `（いま作ったリード ${sfId} は SF に残っています。重複なら SF で消してください）` : ""}` });
    console.log(`[mccall] SF のリードと結びつけた lead=${id} sf=${sfId} ${made ? "新しく作った" : "既存"} by ${me(req)}`);
    //   結びつけた SF のリードの項目（オプトアウトなど）を読んで MQL の印を付け直す（夜を待たない。SF の呼び出しは1回）（2026-11-27）
    afterImport(owner, [id], "SF のリードと結びつけたあと").catch(() => {});
    res.json({ ok: true, sfId, made });
  }));
  // ---- リードの状況の表記をそろえる（2026-11-24 福井さん「全て表記ゆれも7つの表記に統合および正規化」） ----
  //   SF の未コンバートのリードで、7つの表記（statusPicklist で選んだ値）になっていないものを、番号の値へまとめて書き換える。
  //   管理者だけ。開くと下見（値ごとの件数と行き先）だけを返し、「そろえる」で動かす。1件ずつ前の値を mc_stage_norm に残し、元に戻せる。
  //   範囲は MOCHICA のリード（レコードタイプに Mochica を含む）か、すべてのリード
  const soqlStr = (v) => String(v ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const rtWhere = (scope) => scope === "all" ? "" : ` AND RecordType.Name LIKE '%Mochica%'`;
  async function normPlan(owner, scope) {
    const sv = await stageValues(owner); const keep = new Set(sv.byCode.values());
    const rows = (await sfQuery(owner, `SELECT Status, RecordType.Name rt, COUNT(Id) n FROM Lead WHERE IsConverted = false${rtWhere(scope)} GROUP BY Status, RecordType.Name`)).records || [];
    const m = new Map();
    for (const r of rows) {
      const st = r.Status || ""; if (keep.has(st)) continue;
      const code = st ? normCode(st) : null; const to = code ? sv.byCode.get(code) || null : null;
      const x = m.get(st) || { from: st, to: to && !sv.conv.has(to) ? to : null, why: !st ? "空の値" : !code ? "7つのどれにあたるか決められない" : !to ? "SF に行き先の値が無い" : sv.conv.has(to) ? "コンバートでしか付けられない値" : "", n: 0, rts: {} };
      x.n += r.n; x.rts[r.rt || "（なし）"] = (x.rts[r.rt || "（なし）"] || 0) + r.n; m.set(st, x);
    }
    const items = [...m.values()].sort((a, b) => b.n - a.n);
    return { stages: LEAD_STAGES.map((s) => ({ ...s, value: sv.byCode.get(s.code) || null })), items, move: items.filter((x) => x.to).reduce((a, x) => a + x.n, 0), stay: items.filter((x) => !x.to).reduce((a, x) => a + x.n, 0) };
  }
  const _normJob = { id: null };
  async function normRun(owner, runId, plan, scope) {
    let done = 0, ok = 0, ng = 0;
    const tick = () => P().query(`UPDATE mc_stage_runs SET done=$2, ok=$3, ng=$4 WHERE id=$1`, [runId, done, ok, ng]).catch(() => {});
    try {
      for (const it of plan.items.filter((x) => x.to)) {
        // Status も読む：SOQL の = は大文字小文字を区別しないので、控えには SF の実際の値を残す
        const recs = await sfQueryAll(owner, `SELECT Id, Status FROM Lead WHERE IsConverted = false AND Status = '${soqlStr(it.from)}'${rtWhere(scope)}`, 400000);
        for (let i = 0; i < recs.length; i += 200) {
          const part = recs.slice(i, i + 200);
          // 控えを SF を書き換える前に残す（書き換えたのに前の値が分からない、をなくすため）。結果はあとで書き足す
          const ids = (await P().query(`INSERT INTO mc_stage_norm (run_id, sf_lead_id, old_val, new_val, ok, err) SELECT $1, a, b, $2, false, 'これから' FROM unnest($3::text[], $4::text[]) AS t(a,b) RETURNING id, sf_lead_id`,
            [runId, it.to, part.map((r) => r.Id), part.map((r) => r.Status || it.from)])).rows;
          const byId = new Map(ids.map((r) => [r.sf_lead_id, r.id]));
          const res = await sfUpdateMany(owner, "Lead", part.map((r) => ({ Id: r.Id, Status: it.to })));
          await P().query(`UPDATE mc_stage_norm m SET ok=t.b, err=NULLIF(t.c,'') FROM unnest($1::int[], $2::bool[], $3::text[]) AS t(a,b,c) WHERE m.id=t.a`,
            [part.map((r) => byId.get(r.Id)), res.map((r) => r.ok), res.map((r) => r.error)]);
          done += res.length; ok += res.filter((r) => r.ok).length; ng += res.filter((r) => !r.ok).length; await tick();
        }
      }
      await P().query(`UPDATE mc_stage_runs SET state='done', done=$2, ok=$3, ng=$4, ended_at=now() WHERE id=$1`, [runId, done, ok, ng]);
    } catch (e) {
      console.error("[mccall] リードの状況をそろえる途中で止まりました", runId, e.message);
      await P().query(`UPDATE mc_stage_runs SET state='error', note=$2, done=$3, ok=$4, ng=$5, ended_at=now() WHERE id=$1`, [runId, String(e.message).slice(0, 300), done, ok, ng]).catch(() => {});
    } finally { _normJob.id = null; _stVals = null; _sfCur.clear(); }
  }
  // 元に戻す：その回で書き換えたリードのうち、SF の値がこちらの書いたままのものだけ前の値へ（ほかの人が変えたものは触らない）
  async function normRevert(owner, runId, revId) {
    let done = 0, ok = 0, ng = 0;
    try {
      const rows = (await P().query(`SELECT id, sf_lead_id, old_val, new_val FROM mc_stage_norm WHERE run_id=$1 AND ok AND NOT reverted ORDER BY id`, [runId])).rows;
      for (let i = 0; i < rows.length; i += 200) {
        const part = rows.slice(i, i + 200);
        const now = new Map(((await sfQuery(owner, `SELECT Id, Status FROM Lead WHERE Id IN (${part.map((r) => `'${soqlStr(r.sf_lead_id)}'`).join(",")})`)).records || []).map((r) => [r.Id, r.Status]));
        const back = part.filter((r) => now.get(String(r.sf_lead_id)) === r.new_val);   // 控えの ID は SF から読んだ18桁のままなので、そのまま比べる
        const res = back.length ? await sfUpdateMany(owner, "Lead", back.map((r) => ({ Id: r.sf_lead_id, Status: r.old_val }))) : [];
        const okIds = back.filter((r, j) => res[j] && res[j].ok).map((r) => r.id);
        if (okIds.length) await P().query(`UPDATE mc_stage_norm SET reverted=true WHERE id = ANY($1::int[])`, [okIds]);
        done += part.length; ok += okIds.length; ng += back.length - okIds.length;
        await P().query(`UPDATE mc_stage_runs SET done=$2, ok=$3, ng=$4 WHERE id=$1`, [revId, done, ok, ng]).catch(() => {});
      }
      await P().query(`UPDATE mc_stage_runs SET state='done', done=$2, ok=$3, ng=$4, ended_at=now() WHERE id=$1`, [revId, done, ok, ng]);
    } catch (e) {
      await P().query(`UPDATE mc_stage_runs SET state='error', note=$2, ended_at=now() WHERE id=$1`, [revId, String(e.message).slice(0, 300)]).catch(() => {});
    } finally { _normJob.id = null; _stVals = null; _sfCur.clear(); }
  }
  const runsNow = async () => (await P().query(`SELECT id, by_user, scope, total, done, ok, ng, state, note, started_at, ended_at FROM mc_stage_runs ORDER BY id DESC LIMIT 10`)).rows
    .map((r) => ({ ...r, state: r.state === "running" && _normJob.id !== r.id ? "stopped" : r.state }));   // サーバーが入れ替わって止まった回は「止まった」と出す（もう一度押せば残りを続ける）
  app.get("/api/mccall/stage-norm", adminOnly(async (req, res) => {
    const scope = req.query.scope === "all" ? "all" : "mochica";
    res.json({ ok: true, scope, ...(await normPlan(await sfActor(req), scope)), running: _normJob.id, runs: await runsNow() });
  }));
  app.post("/api/mccall/stage-norm/run", adminOnly(async (req, res) => {
    // 確かめたらすぐ（await の前に）札を取る。二度押しや2人の同時操作で2つ走ると、2回目の控えに1回目の値が入って戻せなくなるため
    if (_normJob.id) return res.status(409).json({ error: "いま、そろえている途中です。終わってからもう一度押してください" });
    _normJob.id = "準備中";
    let id;
    try {
      const scope0 = (req.body || {}).scope === "all" ? "all" : "mochica"; const owner0 = await sfActor(req);
      const plan0 = await normPlan(owner0, scope0);
      if (!plan0.move) { _normJob.id = null; return res.json({ ok: true, nothing: true, runs: await runsNow() }); }
      id = (await P().query(`INSERT INTO mc_stage_runs (by_user, scope, total) VALUES ($1,$2,$3) RETURNING id`, [me(req), scope0, plan0.move])).rows[0].id;
      req._norm = { owner: owner0, plan: plan0, scope: scope0 };
    } catch (e) { _normJob.id = null; throw e; }
    const { owner, plan, scope } = req._norm;
    _normJob.id = id; console.log(`[mccall] リードの状況をそろえ始めた run=${id} scope=${scope} ${plan.move}件 by ${me(req)}`);
    normRun(owner, id, plan, scope);
    res.json({ ok: true, run: id, total: plan.move });
  }));
  app.post("/api/mccall/stage-norm/revert/:id", adminOnly(async (req, res) => {
    if (_normJob.id) return res.status(409).json({ error: "いま、ほかの処理の途中です。終わってからもう一度押してください" });
    _normJob.id = "準備中";   // 実行と同じく、確かめたらすぐ札を取る
    const runId = parseInt(req.params.id, 10); let owner, id, n;
    try {
      n = +(await P().query(`SELECT count(*) n FROM mc_stage_norm WHERE run_id=$1 AND ok AND NOT reverted`, [runId])).rows[0].n;
      if (!n) { _normJob.id = null; return res.status(400).json({ error: "この回で戻せるリードはありません" }); }
      owner = await sfActor(req);
      id = (await P().query(`INSERT INTO mc_stage_runs (by_user, scope, total, note) VALUES ($1,'revert',$2,$3) RETURNING id`, [me(req), n, `${runId} 回目を元に戻す`])).rows[0].id;
    } catch (e) { _normJob.id = null; throw e; }
    _normJob.id = id; normRevert(owner, runId, id);
    res.json({ ok: true, run: id, total: n });
  }));
  // 自動の掛け直しを解除する
  // 追いかけの「高」の印を付ける・外す（2026-12-07 福井さん）。付けられるのは、その会社の担当本人と管理者だけ。
  //   担当本人＝追いかけの一覧に出す条件と同じ（担当が自分、担当が空なら最後にかけた人が自分）。印は自動では消さない
  app.post("/api/mccall/leads/:id/fu-high", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10), u = me(req), on = !!(req.body && req.body.on);
    if (!id) return res.status(400).json({ error: "リードが正しくありません。画面を開き直してください" });
    const c = (await P().query(`SELECT c.assigned_to, (SELECT g.caller FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) AS last_caller
      FROM mc_call_leads c WHERE c.id=$1`, [id])).rows[0];
    if (!c) return res.status(404).json({ error: "このリードは見つかりません（リストから外された可能性があります）" });
    const owner = String(c.assigned_to || c.last_caller || "").toLowerCase();
    if (!isAdmin(req) && owner !== u) return res.status(403).json({ error: "「高」の印を付けられるのは、この会社の担当の人と管理者だけです" });
    await P().query(`UPDATE mc_call_leads SET fu_high_at = ${on ? "now()" : "NULL"}, fu_high_by = ${on ? "$2" : "NULL"} WHERE id=$1`, on ? [id, u] : [id]);
    res.json({ ok: true, on });
  }));
  app.post("/api/mccall/leads/:id/clear-next", guard(async (req, res) => {
    await P().query(`UPDATE mc_call_leads SET next_at=NULL, next_why=NULL WHERE id=$1`, [parseInt(req.params.id, 10)]); res.json({ ok: true });
  }));
  // 重複していた元のリード（from）を、いま直しているリード（to）へまとめて、SHOBO から消す（2026-11-25 福井さん
  //   「保存できません：会社名と電話番号が〜と同じ」のとき、SF のつなぎ先を変えて元リードを消すのを直す画面でできるように）。
  //   ・SF のつなぎ先は元のリードのものに変える（元のリードが SF とつながっていないときは、こちらのつなぎ先のまま）
  //   ・架電の記録・資料送付・ヒアリングのメール・フォーム送信・着信の記録はこちらへ移す（消すのは SHOBO のリードの行だけ。SF のリードは消さない）
  //   ・本当に同じ会社の鍵でぶつかっているリードだけ消せる（ID を書きかえてほかのリードを消されないように）。いまだれかがかけているリードは消さない
  //   PATCH のトランザクションの中で呼ぶので、途中で失敗したら何も変わらない
  const isSfLead = (v) => /^00Q[0-9A-Za-z]{12,15}$/.test(String(v || ""));
  async function mergeDupInto(c, toId, fromId, keys, user) {
    if (!fromId || fromId === toId) return { error: "消すリードが正しくありません。画面を開き直してください" };
    const f = (await c.query(`SELECT id, company, sf_lead_id, locked_by, locked_at, attempts, last_at, last_outcome, gate, hearing FROM mc_call_leads WHERE id=$1 FOR UPDATE`, [fromId])).rows[0];
    if (!f) return { error: "元のリードはもう見つかりません（ほかの人が消したかもしれません）。もう一度保存してください" };
    const same = keys.length && (await c.query(`SELECT 1 FROM mc_lead_keys x JOIN unnest($1::text[], $2::text[]) AS u(kind, k) ON u.kind=x.kind AND u.k=x.k WHERE x.lead_id=$3 LIMIT 1`, [keys.map((x) => x.kind), keys.map((x) => x.k), fromId])).rowCount;
    if (!same) return { error: "そのリードとはもう重複していません。画面を開き直してください" };
    if (f.locked_by && f.locked_by !== user && f.locked_at && Date.now() - new Date(f.locked_at).getTime() < 10 * 60e3) return { error: `元のリードはいま ${f.locked_by} さんがかけているので消せません。終わってからやり直してください` };
    const t = (await c.query(`SELECT sf_lead_id FROM mc_call_leads WHERE id=$1 FOR UPDATE`, [toId])).rows[0];
    const sf = isSfLead(f.sf_lead_id) ? f.sf_lead_id : (t && t.sf_lead_id) || null;
    for (const tb of ["mc_call_logs", "mc_sf_fills", "mc_doc_sends", "mc_hear_mails", "mc_form_sends", "mc_inbound"]) {
      // 表がまだ無いとき（着信の記録）は飛ばす。トランザクションの中で失敗させると全部が止まるので、先に有無を確かめる
      if (!(await c.query(`SELECT to_regclass($1) AS t`, [tb])).rows[0].t) continue;
      await c.query(`UPDATE ${tb} SET lead_id=$1 WHERE lead_id=$2`, [toId, fromId]);
    }
    await c.query(`UPDATE mc_call_leads SET dup_of=$1 WHERE dup_of=$2 AND id <> $1`, [toId, fromId]);
    await c.query(`UPDATE mc_call_leads SET dup_of=NULL WHERE id=$1 AND dup_of=$2`, [toId, fromId]);
    // 架電の回数は足し、最後の結果は新しい方。受付・ヒアリングはこちらが空のときだけ元のリードの値を使う
    await c.query(`UPDATE mc_call_leads SET sf_lead_id=$2, attempts=attempts+$3,
        last_outcome=CASE WHEN $4::timestamptz IS NOT NULL AND (last_at IS NULL OR last_at < $4::timestamptz) THEN $5 ELSE last_outcome END,
        last_at=GREATEST(last_at, $4::timestamptz), gate=COALESCE(gate, $6::jsonb), hearing=COALESCE(hearing, $7::jsonb) WHERE id=$1`,
      [toId, sf, f.attempts || 0, f.last_at, f.last_outcome, f.gate ? JSON.stringify(f.gate) : null, f.hearing ? JSON.stringify(f.hearing) : null]);
    await c.query(`DELETE FROM mc_lead_keys WHERE lead_id=$1`, [fromId]);
    await c.query(`DELETE FROM mc_call_leads WHERE id=$1`, [fromId]);
    console.log(`[mccall] 重複していたリード ${fromId}（${f.company}）を ${toId} にまとめて消しました sf=${sf || "なし"} by ${user}`);
    return { ok: true };
  }
  // 会社・担当者の情報を直す（2026-11-18 福井さん。BALES のように MOCHICALL で直せるように）。
  //   会社名・担当者名・代表電話は kinbot のリードを直接直す（Bales/CSV/DOC の元のデータは変えない）。
  //   追加の番号・ほかの担当者・メールは info に持つ。番号は数字が9桁以上のものだけ残す（押して発信できない番号を増やさない）
  app.patch("/api/mccall/leads/:id", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {};
    const lead = (await P().query(`SELECT list_id, company, person, phone, info, dup_of, sf_lead_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await leadOk(req, lead.list_id, id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    const company = b.company != null ? clip(b.company, 200) : lead.company;
    if (!company) return res.status(400).json({ error: "会社名は空にできません" });
    const phone = b.phone != null ? clip(b.phone, 40) : lead.phone;
    if (phone && digits(phone).length < 9) return res.status(400).json({ error: "代表電話は数字9桁以上で入れてください" });
    const isMail = (v) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v);
    const email = clip(b.email, 120); if (email && !isMail(email)) return res.status(400).json({ error: "メールアドレスの形が正しくありません" });
    const phones = (Array.isArray(b.phones) ? b.phones : []).slice(0, 10).map((x) => ({ label: clip(x && x.label, 30), number: clip(x && x.number, 40) })).filter((x) => digits(x.number).length >= 9);
    const contacts = (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 10).map((x) => ({ name: clip(x && x.name, 60), role: clip(x && x.role, 60), phone: clip(x && x.phone, 40), email: clip(x && x.email, 120) }))
      .filter((x) => x.name || x.phone || x.email);
    const bad = contacts.find((x) => (x.phone && digits(x.phone).length < 9) || (x.email && !isMail(x.email)));
    if (bad) return res.status(400).json({ error: `担当者「${bad.name || "名前なし"}」の電話（数字9桁以上）かメールの形が正しくありません` });
    const web = clip(b.web, 300); if (web && !webKey(web)) return res.status(400).json({ error: "Web ページは https://〜 の形で入れてください（Bales や SF などのサービスのページは入れられません）" });
    const corp = clip(b.corp, 20); if (corp && !corpKey(corp)) return res.status(400).json({ error: "法人番号は13桁の数字で入れてください" });
    const info = { email, web, corp, phones, contacts, at: new Date().toISOString(), by: me(req) };
    // 重複の鍵も直す：新しい会社名＋（電話・メール・Web・法人番号）がほかのリードのものなら断る（重複を作らない）。
    //   鍵は元のデータ（Bales/CSV/DOC）も含めて作り直す（会社名を直したら、元のデータのメールなどの鍵も新しい会社名で付け直すため）
    const orig = await leadFor(req, id).catch(() => ({ data: {} }));
    let neu = leadKeys({ company, phone, info, data: orig.data });
    const c = await P().connect();
    try {
      await c.query("BEGIN");
      if (!lead.dup_of) {
        neu = await dropIgnored(c, neu);
        // 「SF のつなぎ先を変えて、元のリードを消す」を選んだとき（2026-11-25 福井さん）：先にそちらのリードをこのリードへまとめてから確かめ直す
        //   ほかにも重複があれば画面がもう一度聞くので、それまでに選んだ分もまとめて送られてくる（1件ずつだと、2件目で全部取り消されて堂々めぐりになるため）
        for (const fromId of [...new Set([].concat(b.replaceDup || []).map((x) => parseInt(x, 10)).filter((x) => x > 0))].slice(0, 5)) {
          const m = await mergeDupInto(c, id, fromId, neu, me(req));
          if (m.error) { await c.query("ROLLBACK"); return res.status(400).json({ error: m.error }); }
        }
        const hit = await keyHit(c, neu, id);
        if (hit) {
          await c.query("ROLLBACK");
          // 画面が「つなぎ先を変えて元のリードを消す」を出せるよう、相手のリードと SF のつなぎ先も返す
          const o = (await P().query(`SELECT sf_lead_id FROM mc_call_leads WHERE id=$1`, [hit.lead_id])).rows[0] || {};
          return res.status(400).json({ error: `保存できません：${dupText(hit)}です（リードの重複は作れません）。同じ会社なら、そちらのリードを使ってください`,
            dup: { id: hit.lead_id, company: hit.company || "", list: hit.list || "", sf: isSfLead(o.sf_lead_id) ? o.sf_lead_id : "", mySf: isSfLead(lead.sf_lead_id) ? lead.sf_lead_id : "" } });
        }
        await c.query(`DELETE FROM mc_lead_keys WHERE lead_id=$1 AND kind NOT LIKE 'ign:%' AND kind <> '_v'`, [id]);
        if (neu.length) await c.query(`INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT a, b, $3 FROM unnest($1::text[], $2::text[]) AS u(a, b) ON CONFLICT DO NOTHING`, [neu.map((x) => x.kind), neu.map((x) => x.k), id]);
      }
      await c.query(`UPDATE mc_call_leads SET company=$2, person=$3, phone=$4, info=$5,
        research=CASE WHEN company IS DISTINCT FROM $2 OR COALESCE(info->>'corp','') <> $6 OR COALESCE(info->>'web','') <> $7 THEN NULL ELSE research END,
        research_at=CASE WHEN company IS DISTINCT FROM $2 OR COALESCE(info->>'corp','') <> $6 OR COALESCE(info->>'web','') <> $7 THEN NULL ELSE research_at END
        WHERE id=$1`, [id, company, b.person != null ? clip(b.person, 100) : lead.person, phone, info, corp, web]);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      if (e.code === "23505") return res.status(409).json({ error: "同じときにほかの人が同じ会社・番号を入れたので保存できませんでした。もう一度開き直してください" });
      throw e;
    } finally { c.release(); }
    res.json({ ok: true });
  }));

  // ---- 重複で止めたリード（管理者）（2026-11-18） ----
  //   鍵の表を作る前から入っていた重複。消さずに止めてあるので、管理者が見て決める
  app.get("/api/mccall/dups", adminOnly(async (req, res) => {
    const rows = (await P().query(`SELECT c.id, c.company, c.phone, c.attempts, c.last_outcome, l.name AS list, o.id AS oid, o.company AS ocompany, o.phone AS ophone, ol.name AS olist, o.done AS odone, o.last_outcome AS oout
      FROM mc_call_leads c JOIN mc_call_lists l ON l.id=c.list_id LEFT JOIN mc_call_leads o ON o.id=c.dup_of LEFT JOIN mc_call_lists ol ON ol.id=o.list_id
      WHERE c.dup_of IS NOT NULL ORDER BY c.id DESC LIMIT 500`)).rows;
    res.json({ ok: true, items: rows.map((r) => ({ ...r, outcome: outcomeLabel(r.last_outcome), oout: outcomeLabel(r.oout) })) });
  }));
  // 会社名ではないリード（2026-11-26 福井さん「テスト山田・ロープレ練習のような企業名ではないものをリードから消して」）。
  //   GET＝一覧を見るだけ。POST＝管理者が一覧で確かめて選んだ id だけ消す（判定に当たらない id は消さない）。
  //   消すのは MOCHICALL のリードの行と重複を見る鍵だけ。架電の記録・SF・BALES のデータは残す（あとから調べられるように）。
  //   いまだれかがかけている（10分以内に開いた）リードは消さない
  const junkRows = async () => (await P().query(`SELECT c.id, c.company, c.phone, c.person, c.attempts, c.last_at, c.done, c.assigned_to, c.locked_by, c.locked_at, c.src, l.name AS list
      FROM mc_call_leads c LEFT JOIN mc_call_lists l ON l.id=c.list_id
      WHERE c.company ~* '(テスト|ﾃｽﾄ|てすと|ロープレ|ﾛｰﾌﾟﾚ|ろーぷれ|ロールプレイ|練習|ダミー|ﾀﾞﾐｰ|サンプル|ｻﾝﾌﾟﾙ|試験用|検証用|test|dummy|sample|ｔｅｓｔ)'
      ORDER BY c.id`)).rows.filter((r) => isJunkCompany(r.company));
  app.get("/api/mccall/junk-leads", adminOnly(async (req, res) => {
    const rows = await junkRows();
    res.json({ ok: true, items: rows.map((r) => ({ id: r.id, company: r.company, phone: r.phone, person: r.person, list: r.list, src: r.src, attempts: r.attempts, last_at: r.last_at, done: r.done, assigned_to: r.assigned_to })) });
  }));
  app.post("/api/mccall/junk-leads/delete", adminOnly(async (req, res) => {
    const want = new Set((Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0));
    if (!want.size) return res.status(400).json({ error: "消すリードが選ばれていません。一覧で選んでから押してください" });
    const busy = (r) => r.locked_by && r.locked_by !== me(req) && r.locked_at && Date.now() - new Date(r.locked_at).getTime() < 10 * 60e3;
    const rows = (await junkRows()).filter((r) => want.has(r.id));
    const skip = rows.filter(busy), ids = rows.filter((r) => !busy(r)).map((r) => r.id);
    if (ids.length) {
      const c = await P().connect();
      try {
        await c.query("BEGIN");
        await c.query(`UPDATE mc_call_leads SET dup_of=NULL WHERE dup_of = ANY($1::int[])`, [ids]);
        await c.query(`DELETE FROM mc_lead_keys WHERE lead_id = ANY($1::int[])`, [ids]);
        await c.query(`DELETE FROM mc_call_leads WHERE id = ANY($1::int[])`, [ids]);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    }
    console.log(`[mccall] 会社名ではないリードを ${ids.length}件消しました（${rows.filter((r) => ids.includes(r.id)).map((r) => `${r.id}:${r.company}`).join("、").slice(0, 400)}） by ${me(req)}`);
    res.json({ ok: true, deleted: ids.length, skipped: skip.map((r) => ({ id: r.id, company: r.company, by: r.locked_by })), notFound: want.size - rows.length });
  }));
  // 「別の会社として残す」：同じ代表番号のグループ会社などで、本当に別の会社だったとき。
  //   空いている鍵だけをこのリードに付ける（先のリードの鍵は取らない）。かける順番に戻る
  app.post("/api/mccall/leads/:id/not-dup", adminOnly(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const l = (await P().query(`SELECT company, phone, info, data FROM mc_call_leads WHERE id=$1 AND dup_of IS NOT NULL`, [id])).rows[0];
    if (!l) return res.status(404).json({ error: "このリードは重複で止めたものではありません" });
    const keys = leadKeys(l);
    await P().query(`INSERT INTO mc_lead_keys (kind, k, lead_id) SELECT a, b, $3 FROM unnest($1::text[], $2::text[]) AS u(a, b) ON CONFLICT DO NOTHING`, [keys.map((x) => x.kind), keys.map((x) => x.k), id]);
    await P().query(`UPDATE mc_call_leads SET dup_of=NULL, dup_ok=true WHERE id=$1`, [id]);
    console.log(`[mccall] 重複で止めたリード ${id} を別の会社として残しました（${me(req)}）`);
    res.json({ ok: true });
  }));

  // ヒアリング欄の担当者の名前・メール・電話が空のときに使う値（受付で聞いた名前・直した会社の情報・かけた番号）は
  //   apoContact（server/mchearing.js）の name・mail・tel。前はここと下に同じ名前の関数が2つあり、下のほうだけが効いていた（2026-12-01 Item 24）
  // ---- 記録する ----
  app.post("/api/mccall/leads/:id/log", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const b = req.body || {}; const u = me(req);
    const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    if (!(await inboundAllows(u, id, b.inbound).catch(() => false)) && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req,id))) return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    if (lead.dup_of) return res.status(403).json({ error: "重複で止めたリードなので記録できません（ほかのリードと会社名が同じで、電話・メール・Web ページ・法人番号のどれかも同じ）。管理者に知らせてください" });
    const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
    // ban を付けて返すのは、画面がその場で「禁止ではないと確認を頼む」を出せるようにするため（2026-12-15 福井さん
    //   「管理者の OK が出たら突破できるように」。許可されると mc_ban_ok に入り、approachBanHitLead が通すので記録できる）
    if (ban) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため記録できません（理由：${ban.reason || "アプローチ禁止"}）`, ban: { reason: ban.reason || "" } });
    const reach = String(b.reach || ""); const outcome = String(b.outcome || "");
    if (!REACH[reach] || !REACH[reach].outcomes[outcome]) return res.status(400).json({ error: "結果を選んでください" });
    // 断られた理由（担当者）・断り文句（受付）。受付の文句は前の画面からは来ないので、無くても記録する
    const reason = outcome === "reject" || outcome === "blocked" ? clip(b.reason, 60) : "";
    if (outcome === "reject" && !reason) return res.status(400).json({ error: "断られた理由を選んでください" });
    const apoAt = b.apoAt ? new Date(b.apoAt) : null;
    if (outcome === "apo" && (!apoAt || isNaN(apoAt) || apoAt.getTime() < Date.now() - 3600e3)) return res.status(400).json({ error: "アポの日時を入れてください（過去の日時は入れられません）" });
    // 不在のときに押した「いる時間」。聞けた時間は受付で聞けたことと同じ所（gate.hours）に入れ、掛け直しをその時間に寄せる（アポ施策①）
    const hoursAsk = outcome === "absent" && HOURS_ASK.includes(String(b.hoursAsk || "")) ? String(b.hoursAsk) : null;
    const g0 = { ...(b.gate && typeof b.gate === "object" ? b.gate : {}) }; if (hoursAsk && !["聞けず", "指定"].includes(hoursAsk)) g0.hours = hoursAsk;
    //   営業時間（結果「営業時間外」のときに入れる欄）も同じ所に残す。前は画面から送っていたのにここで落としていて、保存されていなかった（2026-12-01 第5段で直した）
    const gate = g0.name || g0.hours || g0.direct || g0.biz ? { name: clip(g0.name, 40), hours: clip(g0.hours, 30), direct: clip(g0.direct, 30), ...(clip(g0.biz, 60) ? { biz: clip(g0.biz, 60) } : {}), at: new Date().toISOString(), by: u } : null;
    const now = new Date();
    // 次にかける時刻：人が選んだもの（相手が指定した日時も） → 自動の掛け直し → 担当者と話せたあとの既定（アポ施策③） → なし
    let nextAt = b.nextAt ? new Date(b.nextAt) : null, why = nextAt ? WHY_HUMAN : null;
    if (nextAt && isNaN(nextAt)) { nextAt = null; why = null; }
    // 担当者に届かないまま続けた回数（担当者と話せたら 0 に戻る。受付で断られた・掛け直しの指定は数えない）
    let streak = lead.miss_streak || 0, parkedAt = null;
    if (reach === "person") streak = 0; else if (AUTO_RETRY.has(outcome)) streak += 1;
    if (!nextAt && AUTO_RETRY.has(outcome) && !b.noRetry) {
      // 担当者不在の回し（2026-12-01 第2段）：聞いた「いる時間」に2回かけても不在なら別の時間帯へ／相手指定の時刻にかけて不在なら次の平日の同じ時刻へ
      const lg = (await P().query(`SELECT outcome, reach, gate, undone FROM mc_call_logs WHERE lead_id=$1 ORDER BY created_at DESC LIMIT 30`, [id])).rows;
      const cbId = Number(b.callbackId) || 0;
      const pinAt = cbId && ["absent", "no_answer"].includes(outcome) ? ((await P().query(`SELECT next_at FROM mc_call_logs WHERE id=$1 AND lead_id=$2 AND customer_quote IS NOT NULL`, [cbId, id])).rows[0] || {}).next_at : null;
      //   営業時間が分かっていれば（今回聞いた値も含む）、その中へ寄せる（2026-12-01 第5段）
      const hrs = await hoursForLead({ ...lead, gate: gate || lead.gate }).catch(() => null);
      const r = fitNext(absentNext({ lead, logs: lg, heardHours: (gate && gate.hours) || "", streak, now, rates: await ratesNow(), pinAt }), hrs, now);
      if (r) {   // r が null＝自動の掛け直しなし（上の absentNext の説明）。次の時刻は空のまま
        nextAt = r.at; why = r.why;
        if (r.parked) { streak = 0; parkedAt = now; }   // 上限まで届かなかった会社は一度休ませ、次の周回を0から数える
      }
    }
    if (outcome === "callback_req" && !nextAt) return res.status(400).json({ error: "掛け直す時刻を選んでください" });
    // ヒアリングは担当者と話せたときだけ記録に付ける（受付・不在で前の値が SF に二重に書かれないように）
    const hNew = reach === "person" ? cleanHearing(b.hearing || {}) : null;
    // 電話でヒアリングできず、メールで聞くことにしたアポ（2026-12-15 福井さん）。必須の7項目は問わず、予定に「メールで確認中」と出す印（byMail）を付ける。
    //   返信を読んだら mchearreply.js が答えを入れて、印を外す
    const byMail = outcome === "apo" && reach === "person" && b.hearByMail === true;
    let hearing = hNew || byMail ? { ...mergeHearing(lead.hearing, hNew), at: now.toISOString(), by: u, ...(byMail ? { byMail: true } : {}) } : null;
    if (hearing && !byMail && outcome === "apo") delete hearing.byMail;   // 前のアポの印を、電話で聞けた次のアポに持ち越さない
    // 架電メモから会社の情報（検討時期・採用目標人数・採用ニーズ など）を最新にする（2026-12-22 福井さん。server/mcmemofacts.js）。
    //   受付・不在の記録でもメモに書いた値は会社の情報に入れる（記録の hearing には付けない＝SF に二重に書かない今までの決まりのまま）。
    //   この通話で手で直した欄はメモより先
    const memoFx = applyMemoHearing(hearing || lead.hearing, readMemoHearing(clip(b.memo, 2000), { at: now, pains: PAINS, choices: NEED_CHOICES }),
      { at: now, by: u, keep: new Set([...handKeys(lead.hearing, hNew), ...handSet(b)]), choices: NEED_CHOICES });
    if (memoFx.changes.length && hearing) hearing = memoFx.hearing;
    const leadHearing = memoFx.changes.length ? memoFx.hearing : hearing;
    // 担当者と話せたのに時刻を選んでいないときは、既定の日時を入れる（アポ施策③。すぐ「かける」に戻さない・宙に浮かせない）。
    //   また話す・資料を送る＝2営業日後の話せた時間帯／「時期が合わない」「今は必要ない」＝検討時期の前月か90日後に休ませて再開
    const pause = outcome === "reject" && PAUSE_REASONS.includes(reason);
    if (!nextAt && !b.noRetry && reach === "person") {
      const hh = hearing || lead.hearing || {};
      const r = nextAfterTalk({ now, outcome, reason, when: nearerWhen(hh.when, hh.budgetWhen, now) });
      if (r) { nextAt = r.at; why = r.why; if (r.parked) { parkedAt = now; streak = 0; } }
    }
    // 受付ブロックは、人が時刻を選ばなければ30日後に前回と違う時間帯で掛け直す（2026-12-09 福井さん「受付ブロックを定期的にアプローチするようにして」。上限なし）。
    //   11/26〜12/9 は「もうかけない（お断りと同じ）」にしていた。そのさらに前は終わりにも掛け直しにもならず、
    //   今日の分に残ったまま「かける」にまた出ていた（11/26 の不具合）。次の時刻を必ず入れるので、30日たつまでは「かける」にも今日の分にも出ない
    if (outcome === "blocked" && !nextAt && !b.noRetry) { const r = nextAfterBlock(now); nextAt = r.at; why = r.why; }
    // 資料送付・問い合わせフォームは「送って終わり」。掛け直しの時刻を選んだときだけ残す（資料送付は、担当者と話せたなら既定で2営業日後が入る）
    //   「時期が合わない」「今は必要ない」の断りは終わりにせず、休ませて再開する（アポ施策③）
    //   受付ブロックは上で30日後が入るので、終わりになるのは「掛け直さない」を選んだときだけ
    const done = (FINAL.has(outcome) && !(pause && nextAt)) || ((outcome === "doc_send" || outcome === "inquiry" || outcome === "blocked") && !nextAt);
    const prev = { next_at: lead.next_at, next_why: lead.next_why, last_at: lead.last_at, last_outcome: lead.last_outcome, attempts: lead.attempts, done: lead.done, gate: lead.gate, hearing: lead.hearing, miss_streak: lead.miss_streak || 0, parked_at: lead.parked_at || null, ...(memoFx.changes.length ? { memoHear: true } : {}) };
    // アポは必須のヒアリング（担当者の基本3・必須7）がそろうまで記録しない（2026-11-23 福井さん）。
    //   画面でも記録のボタンを止めているが、古い画面や直接の呼び出しでも抜けないよう、ここで必ず確かめる
    if (outcome === "apo") {
      const ck = apoCheck(hearing || lead.hearing, apoContact(lead, gate, b.phone), NEED_CHOICES, { byMail });
      if (ck.block.length) return res.status(400).json({ error: `アポにするには、ヒアリングの${byMail ? "担当者の基本（メールを送る先）" : "必須項目"}を埋めてください：${ck.block.join("、")}`, missing: ck.block });
    }
    // 担当者不在のときは相手の言葉を入れない（2026-12-01 福井さん「不在の時の架電履歴の、日時を指定した相手の言葉の入力を削除」）。
    //   「相手が日時を指定した約束」の印は customer_quote が空でないことなので、決まった文を入れて約束の一覧・達成の数え方はそのまま効かせる
    const quote = b.callbackSource === "customer" ? (clip(b.customerQuote,400).trim() || (outcome === "absent" ? "（担当者不在・受付で聞いた日時）" : "")) : "";
    if (b.callbackSource === "customer" && (!quote || !b.nextAt || !nextAt || nextAt <= now || !["gate","person"].includes(reach) || done))
      return res.status(400).json({error:"相手が指定した未来の再架電日時と、その発言を記録してください"});
    const callbackId = Number(b.callbackId) || null;
    if (callbackId && (!(await callbackAllows(req,id)) || !Number.isFinite(b.dialAt) || b.dialAt < Date.now()-7200000 || b.dialAt > Date.now()+60000))
      return res.status(409).json({error:"担当・発信を確認してください。指定再架電の一覧を更新してください"});
    const log = (await P().query(`INSERT INTO mc_call_logs (customer_quote,callback_for,dialed_at,lead_id, list_id, caller, phone, reach, outcome, reason, gate, memo, next_at, apo_at, cross_from, prev, product)
      VALUES ($14,$15,$16,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,(SELECT COALESCE(product,'mochica') FROM mc_call_lists WHERE id=$2)) RETURNING id, created_at`,
      [id, lead.list_id, u, clip(b.phone || lead.phone, 40), reach, outcome, reason || null, gate, clip(b.memo, 2000) || null, nextAt, apoAt, lead.cross_from, prev, quote || null, callbackId, callbackId ? new Date(b.dialAt) : null])).rows[0];
    // 指定再架電の一覧から開かずにかけた（検索・かける・折り返しなど）ときも、その会社のまだかけていない約束をこの記録で閉じる
    //   （2026-12-22 福井さん「指定再架電をちゃんと動く仕組みに」。以前は一覧の「架電画面へ」以外では閉じず、かけたあとも「期限超過」に残り続けていた）。
    //   いちばん古い約束から1件だけ。結びつけに失敗しても記録は止めない
    if (!callbackId) await P().query(`UPDATE mc_call_logs a SET callback_for=g.id, dialed_at=COALESCE(a.dialed_at,$2::timestamptz)
        FROM (SELECT g.id FROM mc_call_logs g WHERE g.lead_id=$3 AND g.id<$1 AND g.customer_quote IS NOT NULL AND NOT g.undone
          AND NOT EXISTS (SELECT 1 FROM mc_call_logs x WHERE x.callback_for=g.id AND NOT x.undone) ORDER BY g.id LIMIT 1) g
        WHERE a.id=$1 AND a.callback_for IS NULL`,
      [log.id, Number.isFinite(b.dialAt) && b.dialAt >= Date.now()-7200000 && b.dialAt <= Date.now()+60000 ? new Date(b.dialAt) : log.created_at, id])
      .catch(e => console.error("[mccall] 指定再架電の約束に結びつけられませんでした", e.message));
    if (quote) await callbacks().catch(e => console.error("[mccall] 次回の一覧更新で再割当します",e.message));
    if (outcome === "apo" && b.apoWho) await P().query(`UPDATE mc_call_logs SET apo_who=$2 WHERE id=$1`, [log.id, clip(b.apoWho, 80)]);
    if (outcome === "apo" && apoMinIn(b.apoMin)) await P().query(`UPDATE mc_call_logs SET apo_min=$2 WHERE id=$1`, [log.id, apoMinIn(b.apoMin)]);
    if (hoursAsk) await P().query(`UPDATE mc_call_logs SET hours_ask=$2 WHERE id=$1`, [log.id, hoursAsk]);
    // 「かける」を押した時刻（間隔を測るため）。パソコンの時計のずれや古い画面の値で変な間隔にならないよう、直近2時間の中だけ受け取る
    { const t = Number(b.dialAt); if (Number.isFinite(t) && t <= Date.now() + 60e3 && t >= Date.now() - 2 * 3600e3) await P().query(`UPDATE mc_call_logs SET dialed_at=$2 WHERE id=$1`, [log.id, new Date(Math.min(t, Date.now()))]); }
    if (hearing) await P().query(`UPDATE mc_call_logs SET hearing=$2 WHERE id=$1`, [log.id, hearing]);
    // コールモード中の架電だったか（画面が送る 0・1・2 だけ受け取る。送ってこない古い画面の記録は空のまま）
    { const cm = Number(b.callMode); if (b.callMode != null && [0, 1, 2].includes(cm)) await P().query(`UPDATE mc_call_logs SET call_mode=$2 WHERE id=$1`, [log.id, cm]); }
    // 担当者の印象（担当者と話せたときだけ・任意。押していなければ何も付けない）。アポのあとの流れ（予定の説明・FS への知らせ）が読むので、その前に付ける
    const imp = reach === "person" ? cleanImp(b.imp, { person: (hearing && hearing.name) || (gate && gate.name) || (lead.gate && lead.gate.name) || lead.person || "" }) : null;
    if (imp) await P().query(`UPDATE mc_call_logs SET imp=$2 WHERE id=$1`, [log.id, imp]);
    // どのトーク（版）で話したか。そのリストのトークのときだけ残す（別のリストのトークと取り違えないため）
    const talkId = parseInt(b.talkId, 10);
    if (talkId) await P().query(`UPDATE mc_call_logs g SET talk_id=t.id FROM mc_call_talks t WHERE g.id=$1 AND t.id=$2 AND t.list_id=$3`, [log.id, talkId, lead.list_id]);
    // SF に入る項目のうち、記録した人が画面で「書く・書かない」を選んだもの（選んでいない項目は最初のチェックのまま書く）
    const pick = {}; for (const [k, v] of Object.entries((b.sfPick && typeof b.sfPick === "object") ? b.sfPick : {})) if (FILL_APIS.includes(k)) pick[k] = !!v;
    if (Object.keys(pick).length) await P().query(`UPDATE mc_call_logs SET sf_pick=$2 WHERE id=$1`, [log.id, pick]);
    await P().query(`UPDATE mc_call_leads SET last_at=now(), last_outcome=$2, attempts=attempts+1, next_at=$3, next_why=$4, done=$5, gate=COALESCE($6, gate), hearing=COALESCE($7, hearing), miss_streak=$8, parked_at=$9, locked_by=NULL WHERE id=$1`,
      [id, outcome, nextAt, why, done, gate, leadHearing, streak, parkedAt]);
    // メモから変えた値は、前の値と一緒に控える（あとで確かめる・戻すため）。失敗しても記録は止めない
    if (memoFx.changes.length) logMemoFacts(P, memoFx.changes.map((c) => ({ leadId: id, logId: log.id, run: "call", k: c.k, from: c.from, to: c.to, why: c.why })))
      .catch((e) => console.warn("[memo-facts] 控えを残せませんでした", e.message));
    // アポなら、担当 FS・予定・知らせまで済ませてから返す（kincall と同じく、画面にその結果を出す）。失敗しても記録は残す
    let apo = null;
    if (outcome === "apo") { try { apo = await afterApo(req, log.id); } catch (e) { console.error("[mccall] アポのあとの流れ", log.id, e.message); apo = { warn: [`担当 FS・予定・知らせの途中で止まりました（${String(e.message).slice(0, 120)}）。管理者に伝えてください`] }; } }
    // SF の商談の立ち上げは、取り消せる時間をおいて30分後に（launchLater のコメント参照）
    if (outcome === "apo") launchLater(log.id);
    res.json({ ok: true, logId: log.id, nextAt, why, done, parked: !!parkedAt, apo });
    // SF の活動（リードに付ける）。代理アカウントでも書ける。失敗しても架電の記録は残り、画面の知らせから書き直せる
    sfWrite(req, log.id).catch(() => {});
    paceAlert(u).catch((e) => console.error("[mccall] 間隔の知らせ", e.message));
  }));

  // 取り消し・記録の直し（server/mcedit.js）で同じ戻し方を使うため、2つに分けて置く（2026-12-01 第4段。中身は前のまま）
  // この記録で埋めた SF のリードの項目：評価から外し、SF の値がこちらの書いたままなら前の値へ戻す（ほかの人が直したあとなら触らない）
  async function undoFills(req, g) {
    const fills = (await P().query(`UPDATE mc_sf_fills SET undone=true WHERE log_id=$1 AND NOT undone RETURNING *`, [g.id])).rows;
    if (!fills.length) return "";
    try {
      const owner = await sfActor(req); const cur = await sfCurrent(owner, fills[0].sf_lead_id, true); const back = {};
      for (const f of fills) if (cur[f.field] != null && String(cur[f.field]) === f.new_val) back[f.field] = f.field === "Retire_check__c" ? f.old_val === "true" : f.old_val == null || f.old_val === "" ? null : f.old_val;
      if (Object.keys(back).length) { await sfUpdateRecord(owner, "Lead", fills[0].sf_lead_id, back); _sfCur.delete(fills[0].sf_lead_id); }
      return `SF のリードの項目 ${Object.keys(back).length} 件を前の値に戻しました`;
    } catch (e) { return `SF のリードの項目は戻せませんでした（${String(e.message).slice(0, 80)}）`; }
  }
  // この記録で自動で進めたリードの状況：SF の値が進めたままなら前の値へ戻す（ほかの人が変えたあとなら触らない）
  async function undoStage(req, g) {
    if (g.sf_stage && g.sf_stage.new && !g.sf_stage.old) return `リードの状況は前が空だったので戻していません（いまは「${g.sf_stage.new}」。必要なら選び直してください）`;
    if (!(g.sf_stage && g.sf_stage.new && g.sf_stage.old)) return "";
    try {
      const sid = ((await P().query(`SELECT sf_lead_id FROM mc_call_leads WHERE id=$1`, [g.lead_id])).rows[0] || {}).sf_lead_id;
      const owner = await sfActor(req); const cur = sid ? await sfCurrent(owner, sid, true) : null;
      if (cur && !cur.IsConverted && cur.Status === g.sf_stage.new) { await sfUpdateRecord(owner, "Lead", sid, { Status: g.sf_stage.old }); _sfCur.delete(sid); return `リードの状況を「${g.sf_stage.old}」に戻しました`; }
      return "";
    } catch (e) { return `リードの状況は戻せませんでした（${String(e.message).slice(0, 80)}）`; }
  }
  // 元に戻す（記録した本人が15分以内。管理者はいつでも）
  app.post("/api/mccall/logs/:id/undo", guard(async (req, res) => {
    const g = (await P().query(`SELECT * FROM mc_call_logs WHERE id=$1`, [parseInt(req.params.id, 10)])).rows[0];
    if (!g || g.undone) return res.status(404).json({ error: "この記録は見つからないか、もう取り消してあります" });
    const mine = String(g.caller || "").toLowerCase() === me(req) && Date.now() - new Date(g.created_at).getTime() < 15 * 60e3;
    if (!mine && !isAdmin(req)) return res.status(403).json({ error: "記録してから15分を過ぎたので取り消せません。管理者に頼んでください" });
    const p = g.prev || {};
    await P().query(`UPDATE mc_call_logs SET undone=true WHERE id=$1`, [g.id]);
    // 架電メモから会社の情報を変えた記録（prev.memoHear）は、受付・不在でも会社の情報を元に戻す
    const backHear = g.hearing || p.memoHear;
    await P().query(`UPDATE mc_call_leads SET next_at=$2, next_why=$3, last_at=$4, last_outcome=$5, attempts=GREATEST(COALESCE($6,0),0), done=COALESCE($7,false), gate=$8, miss_streak=COALESCE($9,0), parked_at=$10${backHear ? ", hearing=$11" : ""} WHERE id=$1`,
      [g.lead_id, p.next_at || null, p.next_why || null, p.last_at || null, p.last_outcome || null, p.attempts, p.done, p.gate || null, p.miss_streak, p.parked_at || null, ...(backHear ? [p.hearing || null] : [])]);
    if (p.memoHear) await P().query(`UPDATE mc_memo_facts_log SET undone=true WHERE log_id=$1`, [g.id]).catch(() => {});
    let sf = "";
    if (g.sf_task_id) { try { await deleteTask(await sfActor(req), g.sf_task_id); sf = "SF の活動も消しました"; } catch (e) { sf = `SF の活動は消せませんでした（${String(e.message).slice(0, 80)}）`; } }
    for (const t of [await undoFills(req, g), await undoStage(req, g)]) if (t) sf += `${sf ? "。" : ""}${t}`;
    // アポの取り消し：ここで作った予定を消し、FS に知らせる
    if (g.outcome === "apo" && g.apo_flow) { const u2 = await undoApo(g).catch((e) => `予定の片付けが途中で止まりました（${String(e.message).slice(0, 80)}）`); if (u2) sf += `${sf ? "。" : ""}${u2}`; }
    // SF はコンバートを取り消せない。立ち上げ済みなら、SF で片付けてもらうよう伝える（立ち上げ前なら、30分後の立ち上げは取り消しを見て止まる）
    if (g.outcome === "apo" && g.sf_launch && g.sf_launch.ok && !g.sf_launch.already) sf += `${sf ? "。" : ""}SF の商談はもう立ち上げてあるので戻せません。SF で商談を失注にするか、消してください`;
    res.json({ ok: true, leadId: g.lead_id, sf });
  }));

  // ---- 今日の数字（自分。管理者には全員） ----
  app.get("/api/mccall/stats", guard(async (req, res) => {
    const names = await nameMap();
    const rows = (await P().query(`SELECT caller, count(*) AS calls, count(*) FILTER (WHERE reach='person') AS person, count(*) FILTER (WHERE outcome='apo') AS apo,
        count(*) FILTER (WHERE cross_from IS NOT NULL) AS cross FROM mc_call_logs WHERE NOT undone AND created_at >= $1 GROUP BY caller`, [jstDayStart()])).rows
      .map((r) => ({ email: r.caller, name: names.get(String(r.caller || "").toLowerCase()) || r.caller, calls: +r.calls, person: +r.person, apo: +r.apo, cross: +r.cross }));
    // 今日 SF の項目を埋めた数（アポ以外の貢献。評価は /report）
    const fl = new Map((await P().query(`SELECT caller, count(*) AS n FROM mc_sf_fills WHERE NOT undone AND created_at >= $1 GROUP BY caller`, [jstDayStart()])).rows.map((r) => [String(r.caller || "").toLowerCase(), +r.n]));
    for (const r of rows) r.fills = fl.get(String(r.email || "").toLowerCase()) || 0;
    const mine = rows.find((r) => String(r.email || "").toLowerCase() === me(req)) || { calls: 0, person: 0, apo: 0, cross: 0, fills: fl.get(me(req)) || 0 };
    // 今日の自分の記録のうち SF に書けていない数（画面の上の知らせに出す）
    const sf = (await P().query(`SELECT count(*) FILTER (WHERE ${SF_FAIL}) AS fail, count(*) FILTER (WHERE NOT g.undone AND g.sf_err='nolead') AS nolead, count(*) FILTER (WHERE NOT g.undone AND g.sf_lead_err IS NOT NULL) AS leaderr,
        (array_agg(g.sf_err ORDER BY g.created_at DESC) FILTER (WHERE ${SF_FAIL} AND g.sf_err IS NOT NULL))[1] AS last_err,
        (array_agg(g.sf_lead_err ORDER BY g.created_at DESC) FILTER (WHERE NOT g.undone AND g.sf_lead_err IS NOT NULL))[1] AS last_lead_err
      FROM mc_call_logs g WHERE g.caller=$1 AND g.created_at >= $2`, [me(req), jstDayStart()])).rows[0];
    // 1時間17コール・間隔2分以内（2026-11-26 福井さん）：この時（14時台など）の自分のコール数と、最後に記録した時刻・今日の間隔。
    //   画面はここから「前の記録から何分たったか」を数え続ける。date_trunc('hour') は日本時間とずれが無い（時差が1時間単位のため）
    const pz = (await P().query(`SELECT count(*) FILTER (WHERE created_at >= date_trunc('hour', now())) AS hour_calls, max(created_at) AS last_at FROM mc_call_logs WHERE NOT undone AND caller=$1 AND created_at >= $2`, [me(req), jstDayStart()])).rows[0];
    const tg = gapStats((await P().query(`SELECT gap FROM (${gapSql("NOT g.undone AND g.caller=$1 AND g.created_at >= $2")}) x`, [me(req), jstDayStart()])).rows.map((r) => (r.gap == null ? null : +r.gap)));
    const pace = { target: PACE.perHour, gapSec: PACE.gapSec, breakSec: PACE.breakSec, hourCalls: +pz.hour_calls, lastAt: pz.last_at, today: tg };
    //   今日の目標（2026-12-01 第3段）：シフトの時間 × 1時間17本など。シフトが無い・読めない人は null（画面は今までどおり数字だけ）
    const goal = await goalOf(me(req)).catch(() => null);
    res.json({ ok: true, me: mine, pace, goal, all: isAdmin(req) ? rows.sort((a, b) => b.calls - a.calls) : null, sf: { fail: +sf.fail, nolead: +sf.nolead, leadErr: +sf.leaderr, lastErr: sf.last_err || "", lastLeadErr: String(sf.last_lead_err || "").slice(0, 200) }, slot: slotNow(await ratesNow()) });
  }));

  // ---- 数字の見方（科学的に確かめる道具）：時間帯ごとのつながりやすさ・直近14日と目安・何回目の架電でアポが取れたか ----
  //   「6回以上掛けると取れる」という資料の主張が、自分たちの記録でも成り立つかを確かめるための表（何回目か × アポ）。
  //   何回目かの数え方：その会社への記録を古い順に並べた順番。直近90日の記録だけを出すが、順番は元に戻した記録を除く全期間で数える
  let _att = null;
  async function byAttempt() {
    if (_att && Date.now() - _att.at < 5 * 60e3) return _att.v;
    const v = (await P().query(`SELECT LEAST(n, 10) AS n, count(*) AS calls, count(*) FILTER (WHERE reach='person') AS person, count(*) FILTER (WHERE outcome='apo') AS apo FROM (
        SELECT reach, outcome, created_at, row_number() OVER (PARTITION BY lead_id ORDER BY created_at, id) AS n FROM mc_call_logs WHERE NOT undone AND biz=$1) x
      WHERE created_at >= now() - interval '90 days' GROUP BY 1 ORDER BY 1`, [BIZ])).rows.map((r) => ({ n: +r.n, calls: +r.calls, person: +r.person, apo: +r.apo }));
    _att = { at: Date.now(), v }; return v;
  }
  const rateOf = (r) => ({ calls: +r.calls || 0, person: +r.person || 0, apo: +r.apo || 0 });
  app.get("/api/mccall/insight", guard(async (req, res) => {
    const names = await nameMap(); const admin = isAdmin(req);
    const per = (await P().query(`SELECT caller, count(*) AS calls, count(*) FILTER (WHERE reach='person') AS person, count(*) FILTER (WHERE outcome='apo') AS apo
      FROM mc_call_logs WHERE NOT undone AND biz=$1 AND created_at >= now() - interval '14 days' GROUP BY caller`, [BIZ])).rows;
    const mineRow = per.find((r) => String(r.caller || "").toLowerCase() === me(req));
    const sum = (rows) => rows.reduce((a, r) => ({ calls: a.calls + +r.calls, person: a.person + +r.person, apo: a.apo + +r.apo }), { calls: 0, person: 0, apo: 0 });
    // 休ませている会社・3回以上続けて届いていない会社（自分がかけられるリストの中で）
    const ids = await myListIds(req);
    const st = ids.length ? (await P().query(`SELECT count(*) FILTER (WHERE parked_at IS NOT NULL AND next_at > now()) AS parked, count(*) FILTER (WHERE miss_streak >= 3) AS streak3
      FROM mc_call_leads WHERE list_id = ANY($1) AND NOT done`, [ids])).rows[0] : { parked: 0, streak3: 0 };
    const rates = await ratesNow();
    // 不在の記録のうち、その1本で「いる時間」を聞けた割合（直近14日。管理者は全員、ほかは自分）（アポ施策①）
    const ah = (await P().query(`SELECT count(*) AS absent, count(*) FILTER (WHERE ${absHrsX('mc_call_logs')}) AS hrs FROM mc_call_logs
      WHERE NOT undone AND biz=$1 AND outcome='absent' AND created_at >= now() - interval '14 days'${admin ? "" : " AND caller=$2"}`, admin ? [BIZ] : [BIZ, me(req)])).rows[0];
    res.json({ ok: true, slot: slotNow(rates), hours: rates.hours, base: rates.base, baseCalls: rates.calls, absentHours: { absent: +ah.absent, hrs: +ah.hrs }, after: AFTER,
      me: rateOf(mineRow || {}), team: admin ? sum(per) : null,
      people: admin ? per.map((r) => ({ name: names.get(String(r.caller || "").toLowerCase()) || r.caller, ...rateOf(r) })).sort((a, b) => b.calls - a.calls) : null,
      byAttempt: await byAttempt(), parked: +st.parked, streak3: +st.streak3,
      cadence: { max: CADENCE.maxMiss, gapDays: CADENCE.gapDays, parkDays: CADENCE.parkDays }, bench: BENCH });
  }));
  // SF に書けなかった今日の自分の記録を書き直す（画面の知らせのボタンから）
  app.post("/api/mccall/sf-retry", guard(async (req, res) => {
    const ids = (await P().query(`SELECT g.id FROM mc_call_logs g WHERE g.caller=$1 AND g.created_at >= $2 AND (${SF_FAIL} OR (NOT g.undone AND g.sf_task_id IS NOT NULL AND g.sf_lead_err IS NOT NULL AND NOT g.sf_fill_done)) ORDER BY g.id LIMIT 30`, [me(req), jstDayStart()])).rows.map((r) => r.id);
    for (const id of ids) await sfWrite(req, id);
    // 残りは「活動を書けていない」と「リードの項目を書けていない」の両方で数える（前は活動だけで、項目が書けないままでも「書きました」と出ていた）
    const lr = ids.length ? (await P().query(`SELECT count(*) AS n, (array_agg(g.sf_lead_err ORDER BY g.id DESC) FILTER (WHERE g.sf_lead_err IS NOT NULL))[1] AS e
      FROM mc_call_logs g WHERE g.id = ANY($1) AND (${SF_FAIL} OR (NOT g.undone AND g.sf_lead_err IS NOT NULL AND NOT g.sf_fill_done))`, [ids])).rows[0] : { n: 0 };
    res.json({ ok: true, tried: ids.length, left: +lr.n, err: String(lr.e || "").slice(0, 200) });
  }));
  // SF に書けていない今日の自分の記録を1件ずつ出す（知らせの文を押したときの画面）。
  //   2026-11-30 福井さん「アラートを押すと、この問題を解決できる画面に移るように」：件数と最後の理由だけでは、
  //   どの会社のどの項目かが分からず直せなかった。会社・時刻・何が書けなかったか・理由・SF のリードの URL を返す
  app.get("/api/mccall/sf-fails", guard(async (req, res) => {
    const rows = (await P().query(`SELECT g.id, g.lead_id, g.created_at, g.outcome, g.sf_err, g.sf_lead_err, g.sf_task_id, c.company, c.sf_lead_id,
        (${SF_FAIL}) AS act_fail
      FROM mc_call_logs g LEFT JOIN mc_call_leads c ON c.id=g.lead_id
      WHERE g.caller=$1 AND g.created_at >= $2 AND NOT g.undone AND ((${SF_FAIL}) OR g.sf_lead_err IS NOT NULL)
      ORDER BY g.created_at DESC LIMIT 50`, [me(req), jstDayStart()])).rows;
    let base = "";
    if (rows.some((r) => r.sf_lead_id)) try { const info = await sfConnInfo(await sfActor(req)); if (info && info.instanceUrl) base = String(info.instanceUrl).replace(/\/+$/, ""); } catch {}
    res.json({ ok: true, items: rows.map((r) => ({ id: r.id, leadId: r.lead_id, at: r.created_at, outcome: r.outcome, company: r.company || "会社名なし",
      kind: r.act_fail ? "activity" : "lead", err: String((r.act_fail ? r.sf_err : r.sf_lead_err) || "").slice(0, 300),
      sfUrl: base && r.sf_lead_id ? `${base}/lightning/r/Lead/${r.sf_lead_id}/view` : "" })) });
  }));
  // ===== 資料送付（2026-11-17 福井さん）=====
  //   DOC の kincall と同じく「確かめてから送る」の2段。資料は資料トラッキングの URL（だれがいつ開いたか分かる）。
  //   本人の Gmail でチーム社員を CC に入れて送り、SF のリードに活動（メール）を残す。
  //   ひな形・既定の資料は MOCHICA 専用の設定（mcDocSend…）にして、DOC の資料送付の設定は変えない。
  const MC_DOC_SUBJECT = "資料のご送付（{資料名}）";
  const MC_DOC_BODY = "{担当者}様\n\nお世話になっております。{名乗り}です。\n先ほどお電話にてご案内した資料をお送りいたします。\n下記の URL よりご確認ください。\n\n{URL}\n\nご不明な点がございましたら、お気軽にご連絡ください。\n何卒よろしくお願いいたします。";
  const isMail = (v) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(String(v || "").trim());
  // 宛先は画面と同じ探し方（mcmail.js の leadMails）の先頭。前はここだけ別の探し方で、SF のリードの今の Email を見ていなかった
  async function leadFor(req, id, { withMails = false } = {}) {
    const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) { const e = new Error("このリードは見つかりません"); e.status = 404; throw e; }
    if (!(await leadOk(req, lead.list_id, id))) { const e = new Error("このリストはあなたの担当ではありません"); e.status = 403; throw e; }
    let data = {}, sf = null;
    if (lead.src === "bales") {
      const [lk, rk] = String(lead.src_key).split("|");
      const r = (await P().query(`SELECT data, sf FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [lk, rk]).catch(() => ({ rows: [] }))).rows[0];
      if (r) { data = r.data || {}; sf = r.sf || null; }
    } else if (lead.src === "doc") {
      const t = (await P().query(`SELECT email FROM call_targets WHERE id=$1`, [parseInt(lead.src_key, 10)]).catch(() => ({ rows: [] }))).rows[0];
      if (t) data = t;
    } else if (lead.src === "sf" || lead.src === "cust") data = lead.data || {};
    if (!withMails) return { lead, data, sf };
    // CSV の中身は data に入れない（重複の鍵の作り直しなど、ほかの使い道の動きを変えないため）。メールを探すときだけ見る
    const sm = await sfMailOf(req, lead, sf);
    return { lead, data, sf, mails: leadMails({ lead, data: lead.src === "csv" ? lead.data || {} : data, sf, sfEmail: sm.email }), mailErr: sm.err };
  }
  async function requiredDocCc(req) {
    // 管理者が送るときは、チームのクローザーを CC に入れなくてよい（2026-12-15 福井さん「管理者はいらない」）。
    //   管理者はチームに入っていないことが多く、前は「チーム社員のCCを確認できません」で資料も送れなかったため。
    //   CC に入れたい人がいれば、画面の「追加CC」で足せる
    if (isAdmin(req)) return [];
    const email = me(req);
    const [members, users] = await Promise.all([listMembers(), listUsers()]);
    const sender = users.find((u) => String(u.email).toLowerCase() === email);
    return docTeamCc({ email, name: sender?.name }, members);
  }
  async function docSettings() {
    const st = await getSettings().catch(() => ({}));
    return { subject: st.mcDocSendSubject || MC_DOC_SUBJECT, body: st.mcDocSendBody || MC_DOC_BODY, defaultDocId: st.mcDocDefaultId || "", cc: st.mcDocSendCc || "" };
  }
  // メールの署名（2026-11-24 福井さん「署名と企業名とメールアドレスが自動で埋まるように」）
  //   会社名・部署・電話は問い合わせフォームのひな形（MOCHICA 共通・管理者が入れる）、名前とメールは送る本人のもの。
  //   毎回手で書くと抜けや書き間違いが出るので、資料送付・ヒアリングのメールの両方で同じ署名を使う
  //   本人の署名（「自分の署名・名乗り」で入れたもの）があれば、それをそのまま使う（2026-11-25 福井さん）
  async function mailSig(req) {
    const s = await senderOf(req);
    if (s.sig) return s.sig;
    const line = "――――――――――――――――――";
    return [line, s.company, s.dept || "MOCHICA", s.name, s.tel ? `TEL：${s.tel}` : "", `Mail：${s.u}`, line].filter(Boolean).join("\n");
  }
  // ---- 送る人ごとの名乗り・署名（2026-11-25 福井さん「株式会社ネオキャリアの福井です、のように名乗りが適切になるように」）----
  //   メールもフォームも「会社名＋名字」で名乗る（前は「MOCHICA の福井聖です」で、会社名が無く、下の名前まで入っていた）。
  //   署名は本人ごとに設定に持つ（mcSenders）。会社名・部署・電話・住所が管理者のひな形に無いときは、署名から読み取る
  //   （ひな形が空のままだとフォームから送れなかったため）。
  //   はじめから入れておく署名：福井さんが「福井聖の署名は以下を設定」と渡したもの。画面で直せば、そちらが優先される。
  //   名前（空白を除く）で引く。メールアドレスはコードに書かず、{メール} に送る本人のアドレスを入れる
  const SENDER_SEED = {
    "福井聖": { sei: "福井", kana: "フクイ ショウ", sig: [
      "■━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■", "株式会社ネオキャリア", "事業開発本部　事業開発部", "福井聖／Sho Fukui", "",
      "携帯電話：080-6813-0780", "E-mail：{メール}", "", "◆新宿本社", "〒160-0023 東京都新宿区西新宿1丁目22-2",
      "電話：03-5908-8405", "FAX ：03-5908-8158", "URL：http://www.neo-career.co.jp", "■━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━■"].join("\n") },
  };
  // 署名の文から、フォームに入れる会社名・部署・電話・住所などを読み取る（書き方が人によって違うので、見つかったものだけ）
  function sigParts(sig) {
    const L = String(sig || "").split(/\r?\n/).map((s) => s.replace(/[　\s]+/g, " ").trim()).filter((s) => /[\p{L}\p{N}]/u.test(s.replace(/[■━―─◆]/g, "")));
    const num = (s) => (s || "").replace(/[－ー‐]/g, "-").replace(/[^\d-]/g, "");
    const pick = (re) => { for (const s of L) { const m = s.match(re); if (m) return m; } return null; };
    const ci = L.findIndex((s) => s.length <= 40 && /株式会社|有限会社|合同会社|一般社団法人|（株）|\(株\)/.test(s) && !/[:：]/.test(s));
    const company = ci >= 0 ? L[ci] : "";
    const dept = ci >= 0 && L[ci + 1] && L[ci + 1].length <= 40 && /本部|部|課|室|グループ|チーム|事業/.test(L[ci + 1]) && !/[:：]/.test(L[ci + 1]) ? L[ci + 1] : "";
    const mobile = num((pick(/(?:携帯|モバイル|mobile)[^0-9]*([0-9０-９][0-9０-９\-－ー‐ ]{8,})/i) || [])[1]);
    const tel = num((pick(/^(?:電話|TEL|Tel|tel|代表)[^0-9a-zA-Z]*([0-9][0-9\-－ー‐ ]{8,})/) || [])[1]);
    const zm = pick(/〒\s*(\d{3}-?\d{4})\s*(.*)$/);
    const site = ((pick(/(https?:\/\/[^\s\]）)]+)/) || [])[1] || "").replace(/\/$/, "");
    return { company, dept, mobile, tel, zip: zm ? zm[1] : "", addr: zm ? zm[2].trim() : "", site };
  }
  const seedOf = (name) => SENDER_SEED[String(name || "").replace(/[\s　]+/g, "")] || {};
  // pre：何人分もまとめて作るときに、設定と名前を1回だけ読んで渡す（mailPeople。人数ぶん DB を読まないように）
  // メンバー管理のローマ字・電話（読むだけ）。メールを送るたびに全員分を読み直さないよう60秒だけ覚える。
  //   まとめて作る mailPeople は、読んだ一覧から作って渡す（pre.mem）
  let memProfCache = { at: 0, map: null };
  async function memProfMap() {
    if (memProfCache.map && Date.now() - memProfCache.at < 60e3) return memProfCache.map;
    const o = await memberProfiles().catch(() => ({}));
    const map = new Map(Object.entries(o || {}).map(([k, v]) => [String(k).toLowerCase(), v]));
    memProfCache = { at: Date.now(), map };
    return map;
  }
  async function senderOf(req, pre = null) {
    const u = me(req); const c = pre ? pre.c : await formSettings(); const st = pre ? pre.st : await getSettings().catch(() => ({}));
    const name = (pre ? pre.names : await nameMap()).get(u) || "";
    const mem = ((pre && pre.mem) || await memProfMap()).get(u) || {};
    const own = { ...seedOf(name), ...(((st.mcSenders || {})[u]) || {}) };
    own.sig = String(own.sig || "").replace(/\{メール\}/g, u);
    // インターン生（名簿のインサイド）の署名は、送るとき・画面に出すときに MOCHICA 事業部・部署の電話に直す（2026-12-10 福井さん。mcInternSig）
    const intern = !!(name && rosterHit(name, MCDASH_ROSTER.is));
    if (intern) own.sig = mcInternSig(own.sig);
    const sp = sigParts(own.sig);
    // 名字：本人が入れたもの → 名前の空白より前。空白の無い名前（「福井聖」など）は分けられないので、名前のまま（画面で直せる）
    //   2026-12-10：空白の無い名前でも、名簿（MCDASH_ROSTER）に苗字があればそれを使う（岩浪大己 → 岩浪）
    const rSei = String(own.sei || "").trim() ? "" : rosterSei(name, [...MCDASH_ROSTER.is, ...MCDASH_ROSTER.sales]);
    const sei = String(own.sei || rSei || String(name).trim().split(/[\s　]+/)[0] || "").trim();
    const company = c.company || sp.company || "株式会社ネオキャリア";
    const kana = c.kana[u] || own.kana || "";
    // アポの案内メールの署名に使うローマ字と携帯（2026-12-01 福井さん）。ローマ字は本人が入れたもの → フリガナから作る。
    //   携帯は本人が入れたもの → 本人の署名の「携帯」の行
    // seiSure：姓が確か（本人・管理者が入れた／名前に空白がある）。空白の無い名前は名前のままなので、アポの案内メールでは送らない（2026-12-03）
    //   2026-12-07：①本人・管理者の入力 → ②メンバー管理の値 → ③自動、の順（pickRomajiMobile）。①が入っている人の結果は変わらない
    const pk = pickRomajiMobile({ own, mem: { nameRoman: mem.nameRoman, phone: mem.phone }, kana, sigMobile: sp.mobile });
    return { u, name, sei, seiSure: !!String(own.sei || "").trim() || !!rSei || /[\s　]/.test(String(name).trim()), sig: String(own.sig || ""), kana, company,
      romaji: pk.romaji, romajiOwn: pk.romajiOwn, mobile: pk.mobile, src: pk,
      companyKana: c.companyKana || (company === "株式会社ネオキャリア" ? "カブシキガイシャネオキャリア" : ""),
      dept: intern ? mcInternSig(c.dept || sp.dept) : (c.dept || sp.dept), tel: intern ? mcInternSig(c.tel || sp.mobile || sp.tel) : (c.tel || sp.mobile || sp.tel), zip: c.zip || sp.zip, addr: c.addr || sp.addr, site: c.site || sp.site,
      nanori: sei ? `${company}の${sei}` : company };
  }
  // 前に保存されたひな形の「MOCHICA の{差出人}です」なども、名乗りに置き換えてから差し込む（保存し直さなくても直るように）
  const nanoriFix = (t) => String(t || "").replace(/MOCHICA\s*の\s*\{差出人\}\s*です/g, "{名乗り}です").replace(/\{差出人の会社名\}\s*の\s*\{差出人\}\s*と申します/g, "{名乗り}と申します");
  app.get("/api/mccall/my-sender", guard(async (req, res) => {
    const s = await senderOf(req);
    res.json({ ok: true, name: s.name, sei: s.sei, kana: s.kana, sig: s.sig || (await mailSig(req)), own: !!s.sig, nanori: s.nanori, company: s.company, tel: s.tel,
      romaji: s.romajiOwn ? s.romaji : "", romajiAuto: romajiName(s.kana), mobile: s.mobile,
      dept: s.dept || "" });   // アプローチ禁止の申請の「あなたの事業部」の初期値に使う（2026-11-26）
  }));
  app.put("/api/mccall/my-sender", guard(async (req, res) => {
    const u = me(req); const b = req.body || {}; const st = await getSettings().catch(() => ({}));
    const all = { ...(st.mcSenders || {}) }; const cur = { ...seedOf((await nameMap()).get(u)), ...(all[u] || {}) };
    if (b.sei !== undefined) cur.sei = clip(b.sei, 20);
    if (b.sig !== undefined) cur.sig = String(b.sig || "").replace(/\r\n/g, "\n").slice(0, 2000);
    // ローマ字（空ならフリガナから作る）と携帯は、アポの案内メールの署名に入る。署名に出るので、名前と番号に使う字だけ残す
    if (b.romaji !== undefined) cur.romaji = String(b.romaji || "").normalize("NFKC").replace(/[^A-Za-z\s'-]/g, "").replace(/\s+/g, "　").trim().slice(0, 40);
    if (b.mobile !== undefined) cur.mobile = String(b.mobile || "").normalize("NFKC").replace(/[^\d-]/g, "").slice(0, 20);
    all[u] = { sei: cur.sei || "", sig: cur.sig || "", ...(cur.romaji ? { romaji: cur.romaji } : {}), ...(cur.mobile ? { mobile: cur.mobile } : {}) };
    const patch = { mcSenders: all };
    // フリガナはフォームの画面で覚えているもの（mcFormKana）と同じ所に置く（2か所に分かれて食い違わないように）
    if (b.kana !== undefined) patch.mcFormKana = { ...(st.mcFormKana || {}), [u]: clip(b.kana, 60) };
    await saveSettings(patch);
    const s = await senderOf(req); res.json({ ok: true, nanori: s.nanori });
  }));
  // 本文に {署名} があればそこへ、なければ最後に付ける。宛先の会社名が本文の頭に無ければ、宛名の上に足す
  function withSig(body, { company, sig }) {
    let t = String(body || "");
    if (company && !t.slice(0, 200).includes(company)) t = `${company}\n${t}`;
    return /\{署名\}/.test(t) ? t.replace(/\{署名\}/g, sig) : `${t.replace(/\s+$/, "")}\n\n${sig}`;
  }
  // ---- doc-room（2026-11-17 福井さん）：MOCHICA の資料は doc-room の「会社ごとのルーム」で送る ----
  //   kinbot の資料トラッキングではなく doc-room（https://doc-room.vercel.app/console/）にそろえる。
  //   閲覧の通知・分析も doc-room 側で見る。管理キーは Railway の環境変数 DOC_ROOM_KEY（コードに書かない）。
  //   ルームは「送る」を押したときだけ作る（確かめるだけ・資料を切り替えただけで空のルームが増えないように）。
  const DOC_ROOM = String(process.env.DOC_ROOM_URL || "https://doc-room.vercel.app").replace(/\/+$/, "");
  async function docRoom(method, path, body) {
    const key = process.env.DOC_ROOM_KEY;
    if (!key) { const e = new Error("doc-room の管理キー（DOC_ROOM_KEY）がサーバーに設定されていません。管理者に設定を頼んでください"); e.status = 500; throw e; }
    const r = await fetch(DOC_ROOM + path, { method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(`doc-room：${j.message || j.error || `エラー（${r.status}）`}`); e.status = r.status === 401 ? 500 : 502; throw e; }
    return j;
  }
  let roomDocsCache = { at: 0, docs: [] };
  async function roomDocs() {
    if (Date.now() - roomDocsCache.at < 60e3 && roomDocsCache.docs.length) return roomDocsCache.docs;
    const docs = ((await docRoom("GET", "/admin/documents")).documents || []).map((d) => ({ id: String(d.id), name: String(d.title || d.id), kind: d.kind || "" }));
    roomDocsCache = { at: Date.now(), docs };
    return docs;
  }
  // ルームの番号も返す（資料の追いかけで、閲覧の数字をどの送付に当てるかに使う。2026-12-14）。番号が返ってこなくても URL で当てられる
  async function makeDocRoom(lead, sender, doc) { return (await makeDocRoomFull(lead, sender, doc)).url; }
  async function makeDocRoomFull(lead, sender, doc) {
    const room = await docRoom("POST", "/admin/rooms", {
      company_name: String(lead.company || "").trim(), contact_name: lead.gate?.name || lead.person || null,
      owner: sender, message: null, cta_url: null, expires_days: 30, sf_opportunity_id: null, sf_account_id: null,
      items: [{ document_id: doc.id, downloadable: doc.kind === "summary" }]
    });
    const url = URL.canParse(room?.url) && new URL(room.url);
    if (!url || !["https:", "http:"].includes(url.protocol)) throw new Error("DocRoomから有効なURLを取得できませんでした");
    const rid = room.room_id ?? room.id ?? room.room?.id ?? room.room?.room_id;
    return { url: url.href, roomId: rid != null ? String(rid).slice(0, 80) : null };
  }

  // ---- 資料の追いかけ（2026-12-14 福井さん「資料送付後に追いかけができる機能・見られたら MOCHICALL で通知・自分が送った企業を追いかけたい」）----
  //   doc-room の閲覧の一覧を読み、送った記録（mc_doc_sends）に控える。計算は server/mcdocfollow.js。
  //   読むのは「だれかが MOCHICALL を開いていて、一覧を頼んだとき」だけ・全員で2分に1回まで（自動で回り続ける処理は足さない）。
  //   AI・有料の API は使わない。doc-room に読めなくても、最後に控えた数字で一覧は出す（架電の邪魔をしない）
  const DF_DAYS = 45;              // 一覧に出す期間（ルームは30日で閉じる。延ばしたルームの分も少し見る）
  const DF_EVERY = 120e3;
  const dfSync = { at: 0, fullAt: 0, gen: "", running: null, err: "", okAt: 0 };
  function syncDocViews() {
    if (!process.env.DOC_ROOM_KEY) { dfSync.err = "doc-room の管理キー（DOC_ROOM_KEY）がサーバーに無いので、閲覧の数字を読めません。管理者に設定を頼んでください"; return Promise.resolve(); }
    if (dfSync.running) return dfSync.running;
    if (Date.now() - dfSync.at < DF_EVERY) return Promise.resolve();
    dfSync.at = Date.now();
    dfSync.running = (async () => {
      // 10分に1回は全部、あいだは「前に読んでから動いたルームだけ」（doc-room の画面と同じ読み方。数千ルームでも重くしない）
      const full = !dfSync.gen || Date.now() - dfSync.fullAt > 10 * 60e3;
      const since = full ? "" : `&since=${encodeURIComponent(new Date(Date.parse(dfSync.gen) - 90e3).toISOString())}`;
      const j = await docRoom("GET", `/admin/summary?view=list&days=${DF_DAYS}${since}`);
      const rooms = Array.isArray(j.rooms) ? j.rooms : [];
      if (rooms.length) {
        const sends = (await P().query(`SELECT id, url, room_id, view_count, viewer_count, total_sec, cta_clicks, shares, first_view_at, last_view_at, booked_at, last_cta_at, live_at, live_page, top_page
          FROM mc_doc_sends WHERE created_at > now() - ($1 || ' days')::interval AND url IS NOT NULL`, [String(DF_DAYS + 5)])).rows;
        const ups = await matchRoomsAsync(rooms, sends, new Date().toISOString());
        // 変わった送付だけまとめて書く（1回の SQL。人数が増えても書く回数は増えない）
        if (ups.length) await P().query(`UPDATE mc_doc_sends s SET room_id = x.room_id, view_count = x.view_count, viewer_count = x.viewer_count, total_sec = x.total_sec,
            cta_clicks = x.cta_clicks, shares = x.shares, first_view_at = x.first_view_at, last_view_at = x.last_view_at, booked_at = x.booked_at, last_cta_at = x.last_cta_at,
            live_at = x.live_at, live_page = x.live_page, top_page = x.top_page, view_synced_at = now()
          FROM jsonb_to_recordset($1::jsonb) AS x(id int, room_id text, view_count int, viewer_count int, total_sec int, cta_clicks int, shares int,
            first_view_at timestamptz, last_view_at timestamptz, booked_at timestamptz, last_cta_at timestamptz, live_at timestamptz, live_page text, top_page text)
          WHERE s.id = x.id`, [JSON.stringify(ups)]);
      }
      if (full) dfSync.fullAt = Date.now();
      dfSync.gen = j.generated_at || new Date(dfSync.at).toISOString();
      dfSync.err = ""; dfSync.okAt = Date.now();
    })().catch((e) => {
      dfSync.err = `doc-room の閲覧の数字を読めませんでした（${String(e.message || e).slice(0, 160)}）。前に読めた数字で出しています`;
      console.error("[mccall] 資料の追いかけ：doc-room を読めませんでした", e.message);
    }).finally(() => { dfSync.running = null; });
    return dfSync.running;
  }
  // 自分が送った会社の一覧（会社ごとに1行）。画面は「追いかけ」と同じ60秒ごとに読む（見えていないタブでは読まない）
  app.get("/api/mccall/doc-follow", guard(async (req, res) => {
    const u = me(req);
    // doc-room を待つのは4秒まで。間に合わなければ控えの数字で返し、読み終わった分は次の読み込みで出る
    await Promise.race([syncDocViews(), new Promise((r) => setTimeout(r, 4000))]);
    const rows = (await P().query(`SELECT s.id, s.lead_id, s.to_addr, s.doc_name, s.created_at, s.view_count, s.viewer_count, s.total_sec, s.cta_clicks, s.shares,
        s.first_view_at, s.last_view_at, s.booked_at, s.live_at, s.live_page, s.top_page,
        c.company, c.person, c.last_at, c.attempts, c.done, c.dup_of, c.last_outcome, c.list_id, l.name AS list_name
      FROM mc_doc_sends s LEFT JOIN mc_call_leads c ON c.id = s.lead_id LEFT JOIN mc_call_lists l ON l.id = c.list_id
      WHERE s.sender = $1 AND s.follow_off_at IS NULL AND s.lead_id IS NOT NULL AND s.created_at > now() - ($2 || ' days')::interval
      ORDER BY s.created_at DESC LIMIT 500`, [u, String(DF_DAYS)])).rows;
    // 履歴を伏せるリストは、回数も自分がかけた分だけにそろえる（追いかけの一覧と同じ。blindAttempts はリードの番号を id で読む）
    const bl = rows.map((r) => ({ id: r.lead_id, list_id: r.list_id, attempts: r.attempts }));
    await blindAttempts(bl, u, req); bl.forEach((b, i) => { rows[i].attempts = b.attempts; });
    const items = groupFollow(rows).map(({ sendIds, ...x }) => x);
    const cnt = (st) => items.filter((x) => x.stage === st).length;
    res.json({ ok: true, items, live: cnt("live"), hot: cnt("hot"), wait: cnt("wait"), done: cnt("done"),
      syncedAt: dfSync.okAt ? new Date(dfSync.okAt).toISOString() : null, err: dfSync.err || "" });
  }));
  // ---- 資料のどこを見たか（2026-12-15 福井さん「調布白雲福祉会でどのページを見たのかを取得できてなかった。MOCHICALL 上でも資料のどこを見ているか分かるように」）----
  //   一覧（summary?view=list）は「いちばん長く見た1ページ」しか返さないので、会社を開いたときだけルームの詳細を読んでページごとの秒数を出す。
  //   読むのは画面がその会社を開いたときだけ・ルームごとに2分は控えを使う（自動で回る処理は足さない。AI・有料の API は使わない）
  const DP_EVERY = 120e3;
  const dpCache = new Map();   // room_id → { at, v }
  async function roomDetail(roomId) {
    const c = dpCache.get(roomId);
    if (c && Date.now() - c.at < DP_EVERY) return c.v;
    const v = pageDetail(await docRoom("GET", `/admin/rooms/${encodeURIComponent(roomId)}`));
    dpCache.set(roomId, { at: Date.now(), v });
    // 控えが増え続けないよう、古いものから捨てる（1ルームは数 KB。500 で止める）
    if (dpCache.size > 500) for (const k of [...dpCache.keys()].slice(0, 100)) dpCache.delete(k);
    return v;
  }
  app.get("/api/mccall/leads/:id/doc-pages", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10); const u = me(req);
    const lead = (await P().query(`SELECT list_id FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
    // 見られる人は会社の中身と同じ（担当のリスト・折り返し・指定再架電）。資料を送った本人も見られる
    const mine = (await P().query(`SELECT 1 FROM mc_doc_sends WHERE lead_id=$1 AND sender=$2 LIMIT 1`, [id, u])).rows.length > 0;
    if (!mine && !(await leadOk(req, lead.list_id, id)) && !(await callbackAllows(req, id)) && !(await inboundAllows(u, id, req.query.inbound).catch(() => false)))
      return res.status(403).json({ error: "このリストはあなたの担当ではありません" });
    // 履歴を伏せるリストは、自分が送った資料だけ（会社の履歴と同じ）
    const blindList = (await P().query(`SELECT hide_history, hide_scope FROM mc_call_lists WHERE id=$1`, [lead.list_id])).rows[0] || {};
    const blind = blindOn(blindList, await viewerOf(req));
    const names = await nameMap();
    const sends = (await P().query(`SELECT id, room_id, doc_name, sender, created_at, top_page FROM mc_doc_sends WHERE lead_id=$1 AND room_id IS NOT NULL${blind ? " AND sender=$2" : ""}
      ORDER BY created_at DESC LIMIT 3`, blind ? [id, u] : [id])).rows.filter((s) => /^[A-Za-z0-9_-]{1,80}$/.test(String(s.room_id)));
    if (!sends.length) return res.json({ ok: true, items: [] });
    if (!process.env.DOC_ROOM_KEY) return res.json({ ok: true, items: [], err: "doc-room の管理キー（DOC_ROOM_KEY）がサーバーに無いので、資料のどこを見たかを読めません。管理者に設定を頼んでください" });
    let err = "";
    const items = await Promise.all(sends.map(async (s) => {
      // 1ルームを待つのは6秒まで（doc-room が遅くても、架電の画面を待たせない）
      const v = await Promise.race([roomDetail(String(s.room_id)), new Promise((_, rej) => setTimeout(() => rej(new Error("doc-room の返事が遅いです")), 6000))])
        .catch((e) => { err = `doc-room から読めませんでした（${String(e.message || e).slice(0, 120)}）。少しおいて開き直してください`; return null; });
      if (!v) return null;
      // 一覧から「いちばん見たところ」が取れていなかった送付は、ここで分かった分を控えておく（追いかけの一覧・履歴にも出るように）
      if (!s.top_page && v.top) await P().query(`UPDATE mc_doc_sends SET top_page=$2 WHERE id=$1 AND COALESCE(top_page,'')=''`, [s.id, v.top.slice(0, 120)]).catch(() => {});
      return { sendId: s.id, docName: s.doc_name || "", sentAt: s.created_at, who: names.get(String(s.sender || "").toLowerCase()) || s.sender, ...v };
    }));
    res.json({ ok: true, items: items.filter(Boolean), err });
  }));
  // 一覧から外す・戻す（本人の分だけ。送った記録は消さない）
  app.post("/api/mccall/doc-follow/:leadId/off", guard(async (req, res) => {
    const id = parseInt(req.params.leadId, 10); if (!(id > 0)) return res.status(400).json({ error: "会社の番号が正しくありません" });
    const off = !(req.body && req.body.off === false);
    const r = await P().query(`UPDATE mc_doc_sends SET follow_off_at = ${off ? "now()" : "NULL"} WHERE lead_id = $1 AND sender = $2`, [id, me(req)]);
    res.json({ ok: true, n: r.rowCount, off });
  }));

  registerSequences(app, {
    send: gmailSend,   // 追いメールもインターン生のときは福井さんを CC に入れる（withInternCc）
    P, ensure, guard, me, publicUrl: (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "")).replace(/\/$/, ""),
    async recipientFor(req, id) {
      const {lead, mails} = await leadFor(req, id, {withMails:true});
      if (lead.done || lead.dup_of || (lead.assigned_to && lead.assigned_to.toLowerCase() !== me(req)))
        throw new Error("対象外または他の担当者のリードです");
      req.sequenceOwners ??= (async () => {
        const bm = await balesMain();
        if (!bm) return {};
        const [name, index] = await Promise.all([todayOwnerOf(me(req), bm), mcBalesOwnerIndex(bm.listKey, bm.col)]);
        return {name, index};
      })();
      const owners = await req.sequenceOwners;
      if (mcOwnedByOther(owners.index, owners.name, lead)) throw new Error("BALESでは他の担当者のリードです");
      if (await approachBanHitLead(lead)) throw new Error("アプローチ禁止です");
      const to = String(mails[0]?.addr || "").trim().toLowerCase();
      if (!isMail(to)) throw new Error("有効な宛先がありません");
      if (await mcSequenceOptedOut(to)) throw new Error("配信停止済みの宛先です");
      return {lead,to};
    },
    async identity(req) {
      if (req.impersonatorFrom || !await googleConnected(me(req))) throw new Error("本人としてログインし、Googleを連携してください");
      const [sender, sig, cc] = await Promise.all([senderOf(req),mailSig(req),requiredDocCc(req)]);
      return {...sender,sig,cc};
    },
    async documentFor(id) {
      const doc = (await roomDocs()).find(d => d.id === id);
      if (!doc) throw new Error("選択したDocRoom資料が見つかりません");
      return doc;
    },
    createRoom: (lead,who,doc) => makeDocRoom(lead,who.name || who.u,doc),
    render(step,lead,who,doc) {
      const values = {担当者:lead.gate?.name || lead.person || "ご担当者",会社名:lead.company || "",名乗り:who.nanori,
        名字:who.sei, 差出人の会社名:who.company, 差出人:who.name, 資料名:doc?.name || ""};
      const fill = t => nanoriFix(t).replace(/\{(担当者|会社名|名乗り|名字|差出人の会社名|差出人|資料名)\}/g,(_,key)=>values[key]);
      return {...step,subject:fill(step.subject),body:withSig(fill(step.body),{company:lead.company,sig:who.sig})};
    }
  });
  app.get("/api/mccall/doc-settings", guard(async (req, res) => {
    let docs = [], docErr = "";
    try { docs = await roomDocs(); } catch (e) { docErr = e.message; }
    res.json({ ok: true, ...(await docSettings()), admin: isAdmin(req), docs: docs.map((d) => ({ id: d.id, name: d.name })), docErr });
  }));
  app.put("/api/mccall/doc-settings", adminOnly(async (req, res) => {
    const b = req.body || {}; const patch = {};
    if (b.subject !== undefined) patch.mcDocSendSubject = clip(b.subject, 300);
    if (b.body !== undefined) patch.mcDocSendBody = String(b.body || "").slice(0, 4000);
    if (b.defaultDocId !== undefined) patch.mcDocDefaultId = String(b.defaultDocId || "");
    if (b.cc !== undefined) patch.mcDocSendCc = String(b.cc || "").split(/[,\s、]+/).filter(isMail).join(", ");
    await saveSettings(patch); res.json({ ok: true });
  }));
  // ===== アポの当日の案内メール（2026-12-01 福井さん「アポ獲得者の Gmail から自動送信」）=====
  //   送り方はいつも「取った人の Gmail から自動で送る」（2026-12-03 福井さん。FS の下書きにする切り替えはなくした）。
  //   見本と自分あてのテスト送信はだれでも使える（自分の名前・ローマ字・携帯が署名に正しく入るかを確かめられるように）。
  //   見本は、架空の会社「テスト株式会社」に、自分が取ったアポとして作る。担当 FS は選んだ人（無ければ自分以外の MOCHICA の FS）
  async function apoMailSample(req, fsEmail) {
    const u = me(req);
    const closers = await mcClosers().catch(() => []);
    const fs = closers.find((c) => c.email === fsEmail) || closers.find((c) => c.email !== u) || { email: u, name: "（担当 FS）" };
    const room = (await roomOf(fs.email)) || "（担当 FS の会議室 URL）";
    const start = new Date(jstDayStart(new Date(Date.now() + 86400e3)).getTime() + 10 * 3600e3);   // 明日の10時
    const t = await apoMailParts({ company: "テスト株式会社", via: "" }, fs, { person: "テスト", start, end: new Date(start.getTime() + fsApoMin(fs) * 60e3), setter: u, from: u, who: "setter", room });
    return { ...t, fs: { name: fs.name, email: fs.email }, noMochica: !/MOCHICA/i.test(bodyAboveSig(t.bodyText)), fsList: closers.map((c) => ({ name: c.name, email: c.email })) };
  }
  app.get("/api/mccall/apo-mail-settings", guard(async (req, res) => {
    res.json({ ok: true, mode: "send", admin: isAdmin(req),
      google: await googleConnected(me(req)).catch(() => false), sample: await apoMailSample(req, String(req.query.fs || "")),
      rooms: isAdmin(req) ? await fsRooms() : null, people: isAdmin(req) ? await mailPeople() : null });
  }));
  // ---- メンバーごとの名乗り（姓・ローマ字・携帯）を管理者が入れる（2026-12-03 福井さん「以下フォーマット厳守するようにして」）----
  //   案内メールは型どおりに作れないと送らない（apoMailMissing）。kinbot の名前に空白が無い人は姓が分からないので、
  //   本人の「自分の署名・名乗り」か、ここで管理者が入れる。入れる先は本人の画面と同じ mcSenders（2か所に分かれて食い違わないように）
  async function mailPeople() {
    const [ms, closers, c, st, names] = await Promise.all([listMembers().catch(() => []), fsRooms(), formSettings(), getSettings().catch(() => ({})), nameMap()]);
    // 人数ぶん読み直さないよう、読んだ一覧からローマ字・電話の対応を1回だけ作る
    const mem = new Map(ms.filter((m) => m.email).map((m) => [String(m.email).toLowerCase(), m.profile || {}]));
    const fsSet = new Set(closers.map((c) => c.email));
    const mc = ms.filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA"));
    const out = [];
    for (const m of mc) {
      const email = String(m.email).toLowerCase(), s = await senderOf({ user: email, headers: {} }, { c, st, names, mem }).catch(() => null);
      if (!s) continue;
      const fs = fsSet.has(email);
      // FS は「担当 FS」としての足りないもの（姓・社用携帯）も見るので、自分が取って自分が担当になったときと同じ形で確かめる
      const miss = apoMailGaps({ sender: s, fs: s, sameAsFs: true });
      out.push({ email, name: s.name || email, fs, sei: s.seiSure ? s.sei : "", romaji: s.romaji || "", mobile: s.mobile || "", miss,
        // 値の取得元（mochicall／member／auto）と、MOCHICALL とメンバー管理の食い違い（2026-12-07）
        from: { romaji: s.src.romajiFrom, mobile: s.src.mobileFrom }, memberRomaji: s.src.memRomaji, memberMobile: s.src.memMobile,
        conflict: { romaji: s.src.romajiConflict, mobile: s.src.mobileConflict } });
    }
    return out.sort((a, b) => (b.miss.length ? 1 : 0) - (a.miss.length ? 1 : 0) || (b.fs ? 1 : 0) - (a.fs ? 1 : 0));
  }
  app.put("/api/mccall/mail-person", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "ほかの人の名乗りを入れられるのは管理者だけです。本人が「自分の署名・名乗り」で入れてください" });
    const b = req.body || {}, email = String(b.email || "").trim().toLowerCase();
    const ms = await listMembers().catch(() => []);
    const m = ms.find((x) => String(x.email || "").toLowerCase() === email && (x.businesses || []).includes("MOCHICA"));
    if (!m) return res.status(400).json({ error: "MOCHICA のメンバーではありません。メンバー管理で事業を確かめてください" });
    const sei = clip(String(b.sei || "").replace(/[\s　]+/g, ""), 20);
    const name = String(m.name || "").replace(/[\s　]+/g, "");
    // 姓は名前の頭と合っていないと、署名の「姓　名」に分けられない（打ち間違いをここで止める）
    if (sei && name && !(name.startsWith(sei) && name.length > sei.length)) return res.status(400).json({ error: `姓は名前（${m.name}）の頭の部分を入れてください` });
    const st = await getSettings().catch(() => ({}));
    const all = { ...(st.mcSenders || {}) }; const cur = { ...seedOf(m.name), ...(all[email] || {}) };
    cur.sei = sei;
    cur.romaji = String(b.romaji || "").normalize("NFKC").replace(/[^A-Za-z\s'-]/g, "").replace(/\s+/g, "　").trim().slice(0, 40);
    cur.mobile = String(b.mobile || "").normalize("NFKC").replace(/[^\d-]/g, "").slice(0, 20);
    all[email] = { sei: cur.sei || "", sig: cur.sig || "", ...(cur.romaji ? { romaji: cur.romaji } : {}), ...(cur.mobile ? { mobile: cur.mobile } : {}) };
    await saveSettings({ mcSenders: all });
    console.log(`[mccall] 案内メールの名乗りを管理者が入れた：${m.name}（${me(req)}）`);
    const s = await senderOf({ user: email, headers: {} });
    res.json({ ok: true, miss: apoMailGaps({ sender: s, fs: s, sameAsFs: true }) });
  }));
  // ---- FS の会議室 URL を管理者が代わりに入れる（2026-12-03 福井さん「送れるようにして」）----
  //   案内メールは担当 FS の会議室 URL（設定 → 登録リンク＝myZoomLink）が無いと送らない（URL の無い案内を先方に出さないため）。
  //   FS が自分で入れていないと、その FS のアポはいつも止まるので、管理者が FS から聞いた URL を代わりに入れられるようにする。
  //   入れられるのは MOCHICA の FS（クローザー）と顧客リストの担当だけ。kinbot のほかの画面（スマートリンクなど）も同じ URL を使う
  async function fsRooms() {
    const all = [...await mcClosers().catch(() => []), ...await csClosers().catch(() => [])];
    const seen = new Set(), out = [];
    for (const c of all) { if (!c.email || seen.has(c.email)) continue; seen.add(c.email); out.push({ email: c.email, name: c.name, url: await roomOf(c.email) }); }
    return out;
  }
  // カレンダーの招待からコピーすると Google の転送の URL（google.com/url?q=…）になっていることがあるので、中の Zoom の URL を取り出す
  const zoomUrlOf = (s) => { let u = String(s || "").trim(); try { const x = new URL(u); if (/(^|\.)google\.[a-z.]+$/.test(x.hostname) && x.searchParams.get("q")) u = x.searchParams.get("q").trim(); } catch {} return u; };
  app.put("/api/mccall/fs-room", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "FS の会議室 URL を代わりに入れられるのは管理者だけです。本人が 設定 → 登録リンク で入れてください" });
    const email = String((req.body && req.body.email) || "").trim().toLowerCase(), url = zoomUrlOf(req.body && req.body.url).slice(0, 500);
    const fs = (await fsRooms()).find((c) => c.email === email);
    if (!fs) return res.status(400).json({ error: "MOCHICA の FS（クローザー）ではありません。メンバー管理で役割を確かめてください" });
    let ok = false; try { const x = new URL(url); ok = x.protocol === "https:" && /(^|\.)zoom\.us$/.test(x.hostname); } catch {}
    if (!ok) return res.status(400).json({ error: "Zoom の URL（https://〜zoom.us/j/〜）を入れてください" });
    await saveUserSettings(email, { myZoomLink: url });
    console.log(`[mccall] FS の会議室 URL を管理者が入れた：${fs.name}（${me(req)}）${fs.url ? " ※前の URL を置きかえ" : ""}`);
    res.json({ ok: true, email, url, replaced: !!fs.url });
  }));
  // 自分あてにだけ送る（先方には送らない）。件名の頭に【テスト】
  app.post("/api/mccall/apo-mail-test", guard(async (req, res) => {
    const u = me(req);
    if (!(await googleConnected(u).catch(() => false))) return res.status(400).json({ error: "Google 連携がありません。設定 → 外部連携 → Google をつないでから試してください" });
    const s = await apoMailSample(req, String((req.body || {}).fs || ""));
    try { await gmailSend(u, { to: u, subject: `【テスト】${s.subject}`, bodyText: s.bodyText }); }
    catch (e) { return res.status(502).json({ error: e.needScope ? "Gmail で送る許可がありません（設定 → 外部連携 → Google をつなぎ直して Gmail を許可）" : `送れませんでした：${String(e.message || e).slice(0, 160)}` }); }
    res.json({ ok: true, to: u });
  }));
  // 送る前の中身（宛先・件名・本文）。本文の {URL} は残しておき、「送る」で doc-room のルームを作ってから差し替える
  app.post("/api/mccall/leads/:id/doc/preview", guard(async (req, res) => {
    try {
      const { lead, mails, mailErr } = await leadFor(req, parseInt(req.params.id, 10), { withMails: true });
      const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
      if (ban) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、資料は送れません` });
      const docs = await roomDocs();
      if (!docs.length) return res.status(400).json({ error: "送れる資料がまだ doc-room に登録されていません。doc-room の管理画面（/console/）で資料を登録してください" });
      const conf = await docSettings();
      const want = String((req.body && req.body.docId) || conf.defaultDocId || "");
      const doc = docs.find((d) => d.id === want) || (!req.body?.docId && docs[0]);
      if (!doc) return res.status(400).json({ error: "選択した資料が見つかりません。資料一覧を開き直してください。" });
      const company = String(lead.company || "").trim(); const person = String((lead.gate && lead.gate.name) || lead.person || "").trim();
      // ヒアリングで聞いたメール → MOCHICALL で直したメール → SF → 元のデータ、の順（mcmail.js）
      const to = mails.length ? mails[0].addr : "";
      const s = await senderOf(req); const sender = s.name;
      const fill = (t) => nanoriFix(t).replace(/\{担当者\}/g, person || "ご担当者").replace(/\{会社名\}/g, company).replace(/\{名乗り\}/g, s.nanori).replace(/\{名字\}/g, s.sei)
        .replace(/\{差出人の会社名\}/g, s.company).replace(/\{差出人\}/g, sender).replace(/\{資料名\}/g, doc.name || "ご案内資料");
      res.json({ ok: true, to, teamCc: await requiredDocCc(req), cc: conf.cc, company, person, nanori: s.nanori, subject: fill(conf.subject), body: withSig(fill(conf.body), { company, sig: await mailSig(req) }), docId: doc.id, docName: doc.name,
        docs: docs.map((d) => ({ id: d.id, name: d.name })), google: await googleConnected(me(req)).catch(() => false),
        warn: to ? "" : `この会社のメールアドレスが見つかりませんでした。宛先を入れてください${mailErr ? `（${mailErr}）` : ""}` });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  app.post("/api/mccall/leads/:id/doc/send", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const { lead } = await leadFor(req, id); const b = req.body || {}; const u = me(req);
      const to = String(b.to || "").trim(); const subject = clip(b.subject, 300); let body = String(b.body || "").slice(0, 8000);
      const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
      if (ban) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、資料は送れません` });
      if (!isMail(to)) return res.status(400).json({ error: "宛先のメールアドレスを正しく入れてください" });
      if (!subject || !body) return res.status(400).json({ error: "件名と本文を入れてください" });
      if (!(await googleConnected(u).catch(() => false))) return res.status(400).json({ error: "あなたの Google 連携がまだです。設定 → 外部連携 → Google でつないでから、もう一度送ってください" });
      const teamCc = await requiredDocCc(req);
      if (teamCc.includes(to.toLowerCase())) return res.status(400).json({ error: "宛先がチーム社員のCCと重複しています。送付先を確認してください。" });
      const extra = String(b.cc || "").toLowerCase().split(/[,\s、]+/).filter(Boolean);
      if (extra.some((email) => !isMail(email))) return res.status(400).json({ error: "追加CCのメールアドレスを確認してください。" });
      const cc = [...new Set([...teamCc, ...extra])].filter((email) => email !== to.toLowerCase() && email !== u).join(", ");
      // doc-room にこの会社のルームを作る。作れなければメールは送らない（URL の無いメールを出さない）
      const doc = (await roomDocs()).find((d) => d.id === String(b.docId || ""));
      if (!doc) return res.status(400).json({ error: "選んだ資料が doc-room に見つかりません。画面を開き直して、資料を選び直してください" });
      const sender = (await nameMap()).get(u) || u;
      const { url, roomId } = await makeDocRoomFull(lead, sender, doc);
      const docName = doc.name;
      // {URL} を消してしまっていても、URL の無いメールにならないよう末尾に足す
      body = /\{URL\}/.test(body) ? body.replace(/\{URL\}/g, url) : `${body}\n\n${url}`;
      try { await gmailSend(u, { to, subject, bodyText: body, cc }); }
      catch (e) { return res.status(500).json({ error: e.needScope ? "Gmail で送る許可がありません。設定 → 外部連携 → Google を一度外して、もう一度つなぎ、Gmail の項目を許可してください" : `送れませんでした：${String(e.message).slice(0, 120)}` }); }
      const row = (await P().query(`INSERT INTO mc_doc_sends (lead_id, sender, to_addr, cc, subject, url, doc_name, room_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [id, u, to, cc || null, subject, clip(url, 300), clip(docName, 200), roomId]).catch(() => ({ rows: [] }))).rows[0];
      if (!row) return res.json({ ok: true, to, sf: "送信は完了しました。送付履歴とSFへの記録に失敗したため、再送せず管理者に連絡してください" });
      // SF のリードに「資料送付」の活動を残す。書けなかったら sf_err に残し、画面にも返す（黙って失敗しない＝ルール5）
      let sfNote = "";
      if (lead.sf_lead_id && /^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) {
        try {
          const t = await leadTask(await sfActor(req), { WhoId: lead.sf_lead_id, Subject: "[MOCHICA] 資料送付", Type: "Email", Status: "完了",
            ActivityDate: jstDay(),
            Description: [`送った人：${(await nameMap()).get(u) || u}（SHOBO）`, `宛先：${to}`, cc ? `CC：${cc}` : "", `件名：${subject}`, `資料：${docName}（doc-room）${url}`].filter(Boolean).join("\n") }, u);
          if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
          await P().query(`UPDATE mc_doc_sends SET sf_task_id=$2 WHERE id=$1`, [row.id, t.id]);
        } catch (e) { sfNote = "メールは送りましたが、SF の活動には書けませんでした"; await P().query(`UPDATE mc_doc_sends SET sf_err=$2 WHERE id=$1`, [row.id, String(e.message).slice(0, 300)]).catch(() => {}); }
      } else sfNote = "SF のリードと結びついていないので、SF には残していません（kinbot にだけ残ります）";
      res.json({ ok: true, to, sf: sfNote });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));

  // ===== ヒアリングのメール（2026-11-23 福井さん「メールでヒアリングできるように」）=====
  //   電話で聞ききれなかった項目を、担当者にメールで聞く。送るのは本人の Gmail から（資料送付と同じ）。
  //   聞く項目は画面で選ぶ（最初は、必須でまだ聞けていない項目にチェック）。返ってきた答えは、架電者がヒアリング欄に入れる
  async function hearMailBase(req, id, keys0) {
    const { lead, mails, mailErr } = await leadFor(req, id, { withMails: true });
    const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
    if (ban) { const e = new Error(`「${lead.company}」はアプローチ禁止のため、メールは送れません`); e.status = 403; throw e; }
    const h = lead.hearing || {};
    const okKeys = new Set(MAIL_ITEMS.map((x) => x.k));
    const keys = Array.isArray(keys0) ? keys0.map(String).filter((k) => okKeys.has(k)) : mailDefaults(h, NEED_CHOICES);
    const company = String(lead.company || "").trim();
    const person = realName(h.name) || realName(lead.gate && lead.gate.name) || realName(lead.person);
    const to = mails.length ? mails[0].addr : "";   // 資料送付と同じ順（mcmail.js）
    return { lead, h, keys, company, person, to, mailErr };
  }
  app.post("/api/mccall/leads/:id/hear-mail/preview", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const b = req.body || {};
      const { h, keys, company, person, to, mailErr } = await hearMailBase(req, id, b.keys);
      const s = await senderOf(req); const sender = s.name;
      const last = (await P().query(`SELECT created_at FROM mc_hear_mails WHERE lead_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] || null;
      res.json({ ok: true, to, company, person, keys,
        items: MAIL_ITEMS.map((it) => ({ k: it.k, no: it.no || "", label: it.label, group: it.group, heard: !!valueText(it, h, NEED_CHOICES) })),
        subject: HEAR_MAIL_SUBJECT.replace(/\{会社名\}/g, company), body: withSig(hearMailBody({ company, person, sender, nanori: s.nanori, keys }), { company, sig: await mailSig(req) }),
        google: await googleConnected(me(req)).catch(() => false), last: last ? last.created_at : null,
        warn: to ? "" : `担当者のメールアドレスが見つかりませんでした。宛先を入れてください${mailErr ? `（${mailErr}）` : ""}` });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  app.post("/api/mccall/leads/:id/hear-mail/send", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const b = req.body || {}; const u = me(req);
      const { lead, keys } = await hearMailBase(req, id, b.keys);
      const to = String(b.to || "").trim(); const subject = clip(b.subject, 300); const body = String(b.body || "").slice(0, 8000);
      if (!isMail(to)) return res.status(400).json({ error: "宛先のメールアドレスを正しく入れてください" });
      if (!subject || !body.trim()) return res.status(400).json({ error: "件名と本文を入れてください" });
      if (!(await googleConnected(u).catch(() => false))) return res.status(400).json({ error: "あなたの Google 連携がまだです。設定 → 外部連携 → Google でつないでから、もう一度送ってください" });
      const cc = [...new Set(String(b.cc || "").split(/[,\s、]+/).filter(isMail).map((x) => x.toLowerCase()))].filter((x) => x !== to.toLowerCase() && x !== u).join(", ");
      try { await gmailSend(u, { to, subject, bodyText: body, cc }); }
      catch (e) { return res.status(500).json({ error: e.needScope ? "Gmail で送る許可がありません。設定 → 外部連携 → Google を一度外して、もう一度つなぎ、Gmail の項目を許可してください" : `送れませんでした：${String(e.message).slice(0, 120)}` }); }
      const row = (await P().query(`INSERT INTO mc_hear_mails (lead_id, sender, to_addr, cc, subject, keys) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [id, u, to, cc || null, subject, JSON.stringify(keys)])).rows[0];
      // 聞いた担当者のメールは、ヒアリング欄にも残す（次に資料やアポの案内を送るときの宛先になる）
      if (!(lead.hearing && lead.hearing.mail)) await P().query(`UPDATE mc_call_leads SET hearing=COALESCE(hearing,'{}'::jsonb) || jsonb_build_object('mail', $2::text) WHERE id=$1`, [id, to]).catch(() => {});
      // SF のリードに「ヒアリングのメール」の活動を残す。書けなかったら sf_err に残し、画面にも返す（黙って失敗しない）
      let sfNote = "";
      if (lead.sf_lead_id && /^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) {
        try {
          const lab = new Map(HEAR_ITEMS.map((x) => [x.k, x.label]));
          const t = await leadTask(await sfActor(req), { WhoId: lead.sf_lead_id, Subject: "[MOCHICA] ヒアリングのメール", Type: "Email", Status: "完了",
            ActivityDate: jstDay(),
            Description: [`送った人：${(await nameMap()).get(u) || u}（SHOBO）`, `宛先：${to}`, cc ? `CC：${cc}` : "", `件名：${subject}`, `聞いたこと：${keys.map((k) => lab.get(k) || k).join("・")}`].filter(Boolean).join("\n") }, u);
          if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
          await P().query(`UPDATE mc_hear_mails SET sf_task_id=$2 WHERE id=$1`, [row.id, t.id]);
        } catch (e) { sfNote = "メールは送りましたが、SF の活動には書けませんでした"; await P().query(`UPDATE mc_hear_mails SET sf_err=$2 WHERE id=$1`, [row.id, String(e.message).slice(0, 300)]).catch(() => {}); }
      } else sfNote = "SF のリードと結びついていないので、SF には残していません（kinbot にだけ残ります）";
      res.json({ ok: true, to, sf: sfNote });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));

  // ===== 問い合わせフォームの送信（2026-11-20 福井さん）=====
  //   受付・担当者に「HP のフォームから」と言われた会社へ、見えないブラウザで入力して送る（server/mcform.js）。
  //   差出人の会社名・電話などは MOCHICA 共通のひな形（管理者が入れる）、名前とメールは送る本人のもの。
  //   流れ：preview（探して当てはめるだけ・送らない）→ 人が中身を確かめる → send（入力して送る）
  const MC_FORM_SUBJECT = "新卒採用のご支援についてのご案内";
  const MC_FORM_BODY = "{会社名}\n{担当者}様\n\n突然のご連絡失礼いたします。{名乗り}と申します。\n先ほどお電話にてご案内した件で、こちらのフォームよりご連絡いたしました。\n\n新卒採用の母集団づくりや選考の歩留まりの改善にお役立ていただける「MOCHICA」をご案内しております。\nご興味がございましたら、オンラインで15分ほどご説明の機会をいただけますと幸いです。\n\nご連絡先：{電話}／{メール}\n何卒よろしくお願いいたします。";
  async function formSettings() {
    const st = await getSettings().catch(() => ({}));
    return { subject: st.mcFormSubject || MC_FORM_SUBJECT, body: st.mcFormBody || MC_FORM_BODY, company: st.mcFormCompany || "", companyKana: st.mcFormCompanyKana || "",
      dept: st.mcFormDept || "", tel: st.mcFormTel || "", zip: st.mcFormZip || "", addr: st.mcFormAddr || "", site: st.mcFormSite || "", kana: st.mcFormKana || {} };
  }
  app.get("/api/mccall/form-settings", guard(async (req, res) => {
    const c = await formSettings(); res.json({ ok: true, ...c, kana: undefined, myKana: c.kana[me(req)] || "", admin: isAdmin(req) });
  }));
  app.put("/api/mccall/form-settings", adminOnly(async (req, res) => {
    const b = req.body || {}; const patch = {};
    const map = { subject: "mcFormSubject", company: "mcFormCompany", companyKana: "mcFormCompanyKana", dept: "mcFormDept", tel: "mcFormTel", zip: "mcFormZip", addr: "mcFormAddr", site: "mcFormSite" };
    for (const [k, sk] of Object.entries(map)) if (b[k] !== undefined) patch[sk] = clip(b[k], 300);
    if (b.body !== undefined) patch.mcFormBody = String(b.body || "").slice(0, 4000);
    await saveSettings(patch); res.json({ ok: true });
  }));
  // 送る本人の情報と本文（差し込み済み）。本文・件名は画面で直したものを優先する
  //   会社名・電話などは管理者のひな形 → 空なら本人の署名から（senderOf）。名乗りは「株式会社ネオキャリアの福井」の形
  //   answers：フォームの中で何を入れるか分からなかった必須の欄に、画面で人が入れた答え（{欄の name: 値}）
  async function formProfile(req, lead, b = {}) {
    const c = await formSettings(); const s = await senderOf(req); const u = s.u;
    const sender = s.name;
    const company = String(lead.company || "").trim(); const person = String((lead.gate && lead.gate.name) || lead.person || "").trim();
    const fill = (t) => nanoriFix(t).replace(/\{担当者\}/g, person || "ご担当者").replace(/\{会社名\}/g, company).replace(/\{名乗り\}/g, s.nanori).replace(/\{名字\}/g, s.sei)
      .replace(/\{差出人の会社名\}/g, s.company).replace(/\{差出人\}/g, sender).replace(/\{電話\}/g, s.tel).replace(/\{メール\}/g, u);
    const kana = b.kana != null ? clip(b.kana, 60) : s.kana;
    const answers = {};
    if (b.answers && typeof b.answers === "object") for (const [k, v] of Object.entries(b.answers).slice(0, 20)) if (String(v || "").trim()) answers[clip(k, 100)] = clip(v, 200);
    return { c, s, sender, ready: !!(s.company && s.tel), P: { company: s.company, companyKana: s.companyKana, dept: s.dept, name: sender, sei: s.sei, kana, email: u, tel: s.tel, zip: s.zip, addr: s.addr, site: s.site, answers,
      subject: b.subject != null ? clip(b.subject, 300) : fill(c.subject), body: b.body != null ? String(b.body).slice(0, 4000) : fill(c.body) } };
  }
  const formStart = (lead, b) => { const inf = lead.info || {}; return String((b && b.url) || inf.web || "").trim(); };
  async function formGuard(req, res, lead) {
    const ban = await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
    if (ban) { res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、問い合わせフォームからも送れません` }); return false; }
    return true;
  }
  app.post("/api/mccall/leads/:id/form/preview", guard(async (req, res) => {
    try {
      const { lead, data } = await leadFor(req, parseInt(req.params.id, 10)); const b = req.body || {};
      if (!(await formGuard(req, res, lead))) return;
      const { s, ready, P: prof } = await formProfile(req, lead, b);
      const web = formStart(lead, b) || fieldsIn(data, WEB_FIELD).find((w) => webKey(w)) || "";
      const last = (await P().query(`SELECT status, created_at FROM mc_form_sends WHERE lead_id=$1 AND status IN ('sent','unsure') ORDER BY created_at DESC LIMIT 1`, [lead.id])).rows[0] || null;
      const base = { company: lead.company, subject: prof.subject, body: prof.body, kana: prof.kana, ready, nanori: s.nanori, from: { company: s.company, tel: s.tel }, last };
      if (b.scan === false) return res.json({ ok: true, ...base, url: web });   // 本文だけ先に見せる（フォームを調べるのは時間がかかるので別に呼ぶ）
      const r = await formRun({ web, mode: "inspect", P: prof });
      res.json({ ...base, ...r, ok: true, found: r.ok, url: r.url || web });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  app.post("/api/mccall/leads/:id/form/send", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const { lead, data } = await leadFor(req, id); const b = req.body || {}; const u = me(req);
      if (!(await formGuard(req, res, lead))) return;
      const { c, sender, ready, P: prof } = await formProfile(req, lead, b);
      if (!ready) return res.status(400).json({ error: "あなたの電話番号が分からないので送れません。この画面の「自分の署名・名乗り」で、電話番号の入った署名を入れてください" });
      if (!prof.body.trim()) return res.status(400).json({ error: "本文を入れてください" });
      const url = formStart(lead, b) || fieldsIn(data, WEB_FIELD).find((w) => webKey(w)) || "";
      // 同じ会社に30日のうちに2回送らない（相手に迷惑をかけないため。もう一度送るときは画面で「それでも送る」を押す）
      const dup = (await P().query(`SELECT created_at FROM mc_form_sends WHERE lead_id=$1 AND status IN ('sent','unsure') AND created_at > now() - interval '30 days' ORDER BY created_at DESC LIMIT 1`, [id])).rows[0];
      if (dup && !b.again) return res.status(409).json({ error: `この会社には ${new Date(dup.created_at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })} に問い合わせフォームから送っています`, dup: true });
      // ふりがなは本人ごとに覚えておく（次から入れなくてよいように）
      if (b.kana != null && prof.kana !== (c.kana[u] || "")) await saveSettings({ mcFormKana: { ...c.kana, [u]: prof.kana } }).catch(() => {});
      const r = await formRun({ web: url, url, mode: "send", P: prof });
      const status = r.status || "failed";
      const row = (await P().query(`INSERT INTO mc_form_sends (lead_id, sender, url, status, note, subject, body) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, u, clip(r.url || url, 300), status, clip(r.error || r.note || "", 500), prof.subject, prof.body])).rows[0];
      if (status === "failed") return res.status(422).json({ error: r.error || "送れませんでした", log: r.log || [] });
      // SF のリードに活動を残す。書けなかったら sf_err に残して画面にも返す（黙って失敗しない）
      let sfNote = "";
      if (lead.sf_lead_id && /^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) {
        try {
          const t = await leadTask(await sfActor(req), { WhoId: lead.sf_lead_id, Subject: "[MOCHICA] 問い合わせフォーム送信", Status: "完了",
            ActivityDate: jstDay(),
            Description: [`送った人：${sender || u}（SHOBO）`, `フォーム：${r.url || url}`, FORM_ST[status], r.note || "", `件名：${prof.subject}`, "", prof.body].filter((x) => x != null).join("\n").slice(0, 30000) }, u);
          if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
          await P().query(`UPDATE mc_form_sends SET sf_task_id=$2 WHERE id=$1`, [row.id, t.id]);
        } catch (e) { sfNote = "SF の活動には書けませんでした"; await P().query(`UPDATE mc_form_sends SET sf_err=$2 WHERE id=$1`, [row.id, String(e.message).slice(0, 300)]).catch(() => {}); }
      } else sfNote = "SF のリードと結びついていないので、SF には残していません（kinbot にだけ残ります）";
      res.json({ ok: true, status, note: r.note || "", url: r.url || url, sf: sfNote });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));

  // ===== アポのおすすめ日時（2026-11-17 福井さん）=====
  //   MOCHICA のクローザー（メンバー管理で事業が MOCHICA・役割がクローザー）のカレンダーの空きから選ぶ。
  //   DOC の kincall の候補日（DOC のクローザー）は使わない（DOC の人が出ないように）。
  //   空きの見方は DOC とそろえる：終日・参加しない予定・「リスケ」「キャンセル」は空きとみなす。
  //   チーム制（2026-11-23 福井さん）：同じチームの IS が取ったアポは同じチームの FS へ。FS にもチームを付けて返す（server/mcteam.js）
  async function mcClosers() {
    const ms = await listMembers().catch(() => []);
    return ms.filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA") && (m.roles || []).includes("closer"))
      .map((m) => ({ email: String(m.email).toLowerCase(), name: m.name || m.email, team: teamOf(m, ms) }));
  }
  // 顧客リスト（CS）でとったアポの担当（2026-12-01 福井さん「採ったアポは山田か山下のカレンダーの空きを参照」）。
  //   FS（クローザー）ではなく、この2人の空きで日程を出し、空いているほうに入れる（両方空いていれば、くじでどちらか）。
  //   名前は設定 mcCsApoNames で変えられる。メンバー管理の名前（空白を除く）がフルネームで合う人を先に、いなければ苗字で合う人を使う
  const CS_APO_NAMES = ["山田光治", "山下彩"];
  async function csClosers() {
    const [ms, st] = await Promise.all([listMembers().catch(() => []), getSettings().catch(() => ({}))]);
    const want = Array.isArray(st.mcCsApoNames) && st.mcCsApoNames.length ? st.mcCsApoNames : CS_APO_NAMES;
    const live = ms.filter((m) => m.email && m.active !== false);
    const nk = (v) => String(v || "").replace(/[\s　]+/g, "");
    const out = [];
    for (const w of want.map(nk).filter(Boolean)) {
      const full = live.filter((m) => nk(m.name) === w);
      const fam = full.length ? full : live.filter((m) => nk(m.name).startsWith(w.slice(0, 2)) && (m.businesses || []).includes("MOCHICA"));
      for (const m of fam.slice(0, 1)) if (!out.some((x) => x.email === String(m.email).toLowerCase())) out.push({ email: String(m.email).toLowerCase(), name: m.name || m.email, team: "" });
    }
    return out;
  }
  //   リードが顧客リスト（CS）のものか。日程の候補・アポのあとの流れで、担当の候補を切り替えるのに使う
  async function isCustLead(id) {
    const n = parseInt(id, 10); if (!(n > 0)) return false;
    return ((await P().query(`SELECT src FROM mc_call_leads WHERE id=$1`, [n])).rows[0] || {}).src === "cust";
  }
  //   空いている人から1人（空いている人がいなければ予定が重なる印を付けて先頭の人。アポを落とさない）
  function pickCs(closers, okMap, rnd = Math.random) {
    const free = closers.filter((c) => okMap.get(c.email) === true);
    if (free.length) return { ...free[Math.min(free.length - 1, Math.floor(rnd() * free.length))] };
    return closers.length ? { ...closers[0], conflict: true } : null;
  }
  // 架電している人（IS）のチーム。分からない人は ""（今までどおり FS 全員から選ぶ）
  //   福井さんは餌取・斎藤のどちらかへランダムに振るので、日程の候補は両チームの FS を出す（チーム ""）（2026-11-27）
  async function mySetterOf(req) {
    const [ms, us] = await Promise.all([listMembers().catch(() => []), listUsers().catch(() => [])]);
    const u = (us || []).find((x) => String(x.email || "").toLowerCase() === me(req));
    const p = { email: me(req), name: (u && u.name) || "" };
    const random = isRandomSetter(p, ms);
    return { team: random ? "" : teamOf(p, ms), random };
  }
  async function myTeamOf(req) { return (await mySetterOf(req)).team; }
  // クローザーの Google カレンダーの「埋まっている時間」を読む（2026-11-18 福井さん「クローザーのグーグルカレンダーの空き日程に」）
  //   1) クローザー本人が Google 連携していれば、本人の権限で本人のカレンダーを読む（非公開の予定も漏れない）
  //   2) まだの人は、連携済みの人（自分・アポを読む係・ほかのクローザー）の権限で FreeBusy を読む
  //      FreeBusy は予定の中身を見ないので、詳細を非公開にしているカレンダーでも空きだけは分かる
  //   予定の「辞退」「予定なし（空き）」扱いは Google 側で除かれる。読めなかった人は「空き」と数えない
  async function busyOf(req, members, timeMin, timeMax) {
    const busy = new Map();
    const take = (m, cal) => { if (!cal || (cal.errors && cal.errors.length)) return false;
      busy.set(m.email, cal.busy.map((x) => [Date.parse(x.start), Date.parse(x.end)]).filter(([s0, e0]) => !isNaN(s0) && !isNaN(e0) && e0 > s0)); return true; };
    await Promise.all(members.map(async (m) => {
      try { take(m, (await freeBusy(m.email, [m.email], timeMin, timeMax))[m.email]); } catch {}
    }));
    let rest = members.filter((m) => !busy.has(m.email));
    if (rest.length) {
      const st = await getSettings().catch(() => ({}));
      const readers = [...new Set([me(req), String(st.apoScanOwner || "").toLowerCase(), String(st.calendarOwner || "").toLowerCase(), ...members.map((m) => m.email)].filter(Boolean))];
      for (const r of readers) {
        if (!rest.length) break;
        try { const fb = await freeBusy(r, rest.map((m) => m.email), timeMin, timeMax); rest = rest.filter((m) => !take(m, fb[m.email])); } catch {}
      }
    }
    for (const m of rest) busy.set(m.email, null);
    return members.some((m) => Array.isArray(busy.get(m.email))) ? busy : null;
  }
  // FS ごとのアポの長さ（分）。ここに無い人は、今までどおり呼び出し側の長さ（1時間）
  //   齊藤玲耶さんは45分（2026-11-30 福井さん）。名前の空白・齊/斎/齋の違いで外れないよう、下の名前で見る
  const FS_APO_MIN = [{ re: /玲耶/, min: 45 }];
  const fsApoMin = (m, def = 60) => { const n = String((m && m.name) || "").replace(/\s/g, ""); const r = FS_APO_MIN.find((x) => x.re.test(n)); return r ? r.min : def; };
  // アポを取った人が商談の長さを選んだら、FS の標準よりそちらを先に使う（お客様と「30分で」と約束したのに、予定も案内メールも1時間で出るのを防ぐため。2026-12-24 福井さん）
  //   画面の選択肢（public/mccall.js の APO_MINS）と同じもの。それ以外の値は「選んでいない」とみなす
  const APO_MINS = [30, 45, 60, 90, 120];
  const apoMinIn = (v) => (APO_MINS.includes(Number(v)) ? Number(v) : 0);
  const apoMinOf = (g, fs) => Number(g && g.apo_min) || (fs ? fsApoMin(fs) : 60);
  // 空き判定も、その FS の長さで見る（45分の人は、後ろ15分に別の予定があっても空きに数える）。exact＝選んだ長さがあるときは、だれでもその長さで見る
  const freeAt = (busy, members, t, mins, exact = false) => members.filter((m) => { const b = busy.get(m.email); const mm = exact ? mins : fsApoMin(m, mins); return Array.isArray(b) && !b.some(([bs, be]) => bs < t + mm * 60e3 && be > t); });
  // 枠に出す「空いている FS」：自分のチームの FS を出し、自分のチームがだれも空いていないときだけ他チームを otherTeam の印つきで出す
  const slotOut = (t, free0, total, team) => { const j = new Date(t + 9 * 3600e3); const sp = splitFree(free0, team); const free = (sp.useOther ? sp.other : sp.mine).map((m) => m.name);
    return { at: new Date(t).toISOString(), md: `${j.getUTCMonth() + 1}/${j.getUTCDate()}`, dow: "日月火水木金土"[j.getUTCDay()], time: `${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`, band: j.getUTCHours() < 12 ? "午前" : "午後", free, freeN: free.length, total, otherTeam: sp.useOther }; };
  // 画面の「対象」に出すもの：自分のチームと、そのチームの FS（チームが分からない人は FS 全員）
  const teamInfo = (members, team) => ({ team: teamLabel(team), members: (team && members.some((m) => m.team === team) ? members.filter((m) => m.team === team) : members).map((m) => m.name) });
  // おすすめ：翌営業日から2週間、平日 10〜18時の1時間枠。空いている人の多い日を週ごとに3日、その日の午前・午後で一番空いている枠を1つずつ
  //   lead＝いま開いている会社。顧客リスト（CS）の会社なら、山田・山下の空きで出す（チーム分けはしない）
  async function slotPeople(req) {
    if (await isCustLead(req.query.lead).catch(() => false)) return { members: await csClosers(), team: "", cs: true };
    const [members, team] = await Promise.all([mcClosers(), myTeamOf(req)]);
    return { members, team, cs: false };
  }
  const noPeople = (cs) => (cs ? "顧客リストのアポを入れる人（山田さん・山下さん）がメンバー管理に見つかりません。設定 → メンバー管理で名前とメールを確かめてください"
    : "MOCHICA のクローザーが決まっていません。設定 → メンバー管理で、事業 MOCHICA・役割 クローザーを付けてください");
  app.get("/api/mccall/slots", guard(async (req, res) => {
    const { members, team, cs } = await slotPeople(req);
    if (!members.length) return res.json({ ok: true, slots: [], members: [], cs, reason: noPeople(cs) });
    const want = apoMinIn(req.query.minutes);   // 選んだ商談の長さ（0＝標準）
    const now = Date.now(); const busy = await busyOf(req, members, new Date(now).toISOString(), new Date(now + 16 * 86400e3).toISOString());
    if (!busy) return res.json({ ok: true, slots: [], ...teamInfo(members, team), reason: "カレンダーの空きを読めませんでした。自分かクローザーの Google 連携を確かめてください" });
    const today = jstDayStart(new Date(now)).getTime(); const days = [];
    for (let d = 1; d <= 15; d++) {
      const day = today + d * 86400e3; const wd = new Date(day + 9 * 3600e3).getUTCDay(); if (wd === 0 || wd === 6) continue;
      const slots = []; for (let h = 10; h < 18; h++) { const t = day + h * 3600e3; slots.push({ t, h, free: freeAt(busy, members, t, want || 60, !!want) }); }
      days.push({ day, week: d <= 7 ? 1 : 2, best: Math.max(...slots.map((s) => slotScore(s.free, team))), slots });   // 自分のチームの FS が空いている日を先に
    }
    const pick = (w) => days.filter((x) => x.week === w && x.best > 0).sort((a, b) => (b.best - a.best) || (a.day - b.day)).slice(0, 3);
    const out = [];
    for (const d of [...pick(1), ...pick(2)]) for (const cond of [(h) => h < 12, (h) => h >= 13]) {
      const s = d.slots.filter((x) => cond(x.h) && x.free.length).sort((a, b) => (slotScore(b.free, team) - slotScore(a.free, team)) || (a.h - b.h))[0];
      if (s) out.push({ ...slotOut(s.t, s.free, members.length, team), week: d.week });   // 画面で「1週目・2週目」に分けて出すため
    }
    out.sort((a, b) => new Date(a.at) - new Date(b.at));
    // 2週間の空きの一覧表（2026-12-01 福井さん「空き日程をもう少し俯瞰で大きく見やすく」）。
    //   おすすめの数枠だけでは、お客様に「ほかの日は？」と聞かれたときに答えられないため、同じ読み取り結果から全部の枠を返す（カレンダーを読み直さない）
    const grid = days.map((d) => { const j = new Date(d.day + 9 * 3600e3);
      return { md: `${j.getUTCMonth() + 1}/${j.getUTCDate()}`, dow: "日月火水木金土"[j.getUTCDay()], week: d.week,
        cells: d.slots.map((s) => (s.free.length ? slotOut(s.t, s.free, members.length, team) : { at: new Date(s.t).toISOString(), freeN: 0 })) }; });
    res.json({ ok: true, slots: out.slice(0, 12), grid, ...teamInfo(members, team), cs, unread: members.filter((m) => busy.get(m.email) === null).map((m) => m.name) });
  }));
  // 選んだ1日の空き（30分きざみ・9〜19時・商談の長さ分まるごと空いている人）
  app.get("/api/mccall/slots/day", guard(async (req, res) => {
    const date = String(req.query.date || ""); if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "日付が正しくありません" });
    const want = apoMinIn(req.query.minutes), mins = want || 60;
    const { members, team, cs } = await slotPeople(req);
    if (!members.length) return res.json({ ok: true, slots: [], cs, reason: noPeople(cs) });
    const day = Date.parse(`${date}T00:00:00+09:00`);
    const busy = await busyOf(req, members, new Date(day).toISOString(), new Date(day + 86400e3).toISOString());
    if (!busy) return res.json({ ok: true, slots: [], reason: "カレンダーの空きを読めませんでした" });
    const out = [];
    for (let t = day + 9 * 3600e3; t + mins * 60e3 <= day + 19 * 3600e3; t += 30 * 60e3) {
      if (t < Date.now() + 30 * 60e3) continue; const free = freeAt(busy, members, t, mins, !!want); if (free.length) out.push(slotOut(t, free, members.length, team));
    }
    res.json({ ok: true, slots: out, ...teamInfo(members, team), cs, unread: members.filter((m) => busy.get(m.email) === null).map((m) => m.name) });
  }));
  // ===== アポ獲得のあとの流れ（2026-11-23 福井さん「kincall のアポ後の流れを MOCHICALL にも・チーム制で FS に渡す」）=====
  //   kincall（server/index.js の createApoFromKincall → autoAssignOne → createApoInvite）と同じ順で、MOCHICA の表と人だけで回す：
  //     1) 担当の FS を決める：同じチームで空いている FS → いなければ他チームで空いている FS（「他チーム」と明示）
  //        → だれも空いていない・読めないときは自分のチームの FS を担当にして「予定が重なる」と知らせる（アポを落とさない）
  //     2) 獲得した IS のカレンダーに【新/ヒ】会社名/○○様 の予定（kincall と同じ。本人の Google → 無ければ予定作成の運用者が IS のカレンダーに書く）
  //     3) FS のカレンダーに商談予定（kincall の createApoInvite と同じ。FS 本人の Google ならゲストなし・通知なしで本人の予定に、
  //        無ければ運用者の予定に FS をゲストで招待）。FS が自分で取ったアポは 2) が本人の予定なので作らない（kincall と同じ）
  //     4) FS に Google Chat で1対1の知らせ（kincall の notifyPerson と同じ仕組み）
  //     SF の活動（Task）は記録のあとの sfWrite で、担当 FS と録音の場所も入れて書く。
  //   入れないもの：DOC の割り振り（closer_rotation・smart_links・アポの自動スキャン）。MOCHICA の人を DOC のアポ振り分けに入れない決まり（2026-11-14）。
  //     5) 先方への確定メール（当日の Zoom の URL 入り）を、担当 FS の Gmail に下書きで作る（2026-11-30 福井さん「DOC 準拠のアポ後のメール」）。
  //        DOC の apomail.js と同じ文の流れで、送るのは FS 本人（DOC も担当セールスの Gmail・既定は下書き）。
  //        自動で送らず下書きにするのは、宛先や名前を取り違えても先方に届かないようにするため。前日のリマインドはまだ無い（自動で回る処理が増えるので田中さんの許可待ち）。
  //     SF の商談の立ち上げ（コンバート）は、記録から30分後に sfLaunch でする（2026-11-26 福井さん）。
  //   先方（お客様）には kinbot から直接は何も送らない（5 は下書きまで）。どこかで失敗しても記録は止めない。結果は mc_call_logs.apo_flow に残して画面に出す（黙って失敗しない）
  const pickCol = (o, re) => { for (const [k, v] of Object.entries((o && typeof o === "object") ? o : {})) if (re.test(k) && v != null && typeof v !== "object" && String(v).trim()) return clip(v, 200); return ""; };
  const pubBase = () => String(process.env.PUBLIC_URL || "").replace(/\/+$/, "");
  const recLink = (logId) => (pubBase() ? `${pubBase()}/api/mccall/logs/${logId}/rec` : "");
  // カレンダーに予定を作る。上から順に試し、作れたところで止める（kincall の createApoFromKincall と同じ考え方）
  async function calPut(tries, ev) {
    let err = "";
    for (const t of tries.filter(Boolean)) {
      try {
        if (!(await googleConnected(t.owner).catch(() => false))) { err = err || `${t.owner} の Google 連携がありません`; continue; }
        const guests = t.guests || [];
        const r = await createCalendarEvent(t.owner, { ...ev, calendarId: t.cal, guests, guestsCanModify: true, sendUpdates: guests.length ? "all" : "none" });
        if (r && r.id) return { ok: true, id: r.id, owner: t.owner, cal: t.cal, guest: guests.length > 0 };
      } catch (e) { err = String(e.message || e).slice(0, 160); }
    }
    return { ok: false, err: err || "Google 連携がありません" };
  }
  const hhmm = (d) => { const j = new Date(new Date(d).getTime() + 9 * 3600e3); return `${String(j.getUTCHours()).padStart(2, "0")}:${String(j.getUTCMinutes()).padStart(2, "0")}`; };
  const dayText = (d) => { const j = new Date(new Date(d).getTime() + 9 * 3600e3); return `${j.getUTCMonth() + 1}/${j.getUTCDate()}（${"日月火水木金土"[j.getUTCDay()]}）${hhmm(d)}`; };
  // ---- アポ後の先方への確定メール（2026-11-30 福井さん「DOC 準拠のアポ後のメールを作成して送るように」）----
  //   文面・署名は server/mcapomail.js（2026-12-01 福井さん：本文に MOCHICA を書かない・署名は MOCHICA 事業部の型）。
  //   いつもアポを取った人（インターン生）の Gmail から自動で送る（担当 FS を CC）。2026-12-01 福井さん「アポ獲得者の Gmail から自動送信」
  //   2026-12-03 福井さん「アポ獲得者の Gmail から送信なので FS に下書きを作成する必要はありません」：
  //     前は設定（mcApoMailMode）が「自動で送る」でないと FS の Gmail に下書きを作っていて、FS の Gmail の許可が無いとアポのたびに警告が出ていた。
  //     設定には関係なく、取った人の Gmail から送る。FS の Gmail には触らない。
  //   自動で送れないとき（FS の会議室 URL が無い・宛先が無い・送る許可が無いなど）は送らずに、取った人の Gmail に下書きを作る
  //   （URL の無いメールや、宛先の分からないメールを先方に出さないため。取った人が直して送る）
  // 会議室 URL が無いときに本文へ入れる目印。下書きなので、開いたときに一目で気づけるようにする
  const NO_ROOM = "【ここに Zoom の URL を入れてください（設定 → 登録リンク に会議室 URL が登録されていません）】";
  // 宛先：アポのヒアリングで本人に確かめたメール（apoContact）を先に。無ければ資料送付・日程調整メールと同じ順
  //   （ヒアリング欄のメール → MOCHICALL で直したもの → SF → 元のデータ）。日程調整メールからのアポはお客様が入れたアドレスがヒアリング欄に入っている
  async function apoMailTo(g, email, setter) {
    let to = String(email || "").trim(), why = "";
    if (!to) try { const r = await leadFor({ user: setter, headers: {} }, g.lead_id, { withMails: true }); to = (r.mails && r.mails[0] && r.mails[0].addr) || ""; why = r.mailErr || ""; }
    catch (e) { why = String(e.message || e).slice(0, 80); }
    return { to, why };
  }
  const roomOf = async (email) => String(((await getUserSettings(email).catch(() => ({}))) || {}).myZoomLink || "").trim();
  // 件名と本文。from＝送る人のメール、who＝"setter"（取った人が送る）／"fs"（FS が送る）
  // 会議室のパスコードを Zoom から読む（2026-12-10 福井さん「zoom の ID とパスワードをデフォルトで」）。
  //   Zoom の API を呼ぶ回数が増えるので、田中さんの許可が出るまで既定はオフ（環境変数 MC_ZOOM_PASS=1 でオン）。
  //   同じ会議室は1日覚えて、アポのたびに Zoom を呼ばない。読めないとき（権限が無い・他のアカウントの会議室など）はパスコードの行を出さないだけ
  const _zoomPass = new Map();
  async function zoomPassOf(room) {
    if (process.env.MC_ZOOM_PASS !== "1") return "";
    const id = zoomMeetingId(room).replace(/\s/g, ""); if (!id) return "";
    const c = _zoomPass.get(id); if (c && Date.now() - c.at < 86400e3) return c.v;
    let v = "";
    try { const d = await zoomGet(`/meetings/${id}`); v = String((d && d.password) || "").trim(); }
    catch (e) { console.warn(`[mccall] 会議室のパスコードを Zoom から読めませんでした（${String(e.message || e).slice(0, 120)}）`); }
    _zoomPass.set(id, { at: Date.now(), v }); return v;
  }
  async function apoMailParts(g, fs, { person, start, end, setter, from, who, room }) {
    const [s, other, zoomPass] = await Promise.all([senderOf({ user: from, headers: {} }),
      who === "fs" ? (setter === fs.email ? null : senderOf({ user: setter, headers: {} }).catch(() => null)) : senderOf({ user: fs.email, headers: {} }).catch(() => null),
      zoomPassOf(room).catch(() => "")]);
    // Zoom の URL の下に担当 FS の社用携帯（「自分の署名・名乗り」の携帯）を書く（2026-12-01 福井さんのテンプレート）。FS が送るときは送る本人の携帯
    const fsMobile = who === "fs" ? s.mobile : other ? other.mobile : "";
    const t = apoMailText({ company: g.company || "", person, sender: { ...s, email: from }, who, byMail: g.via === "mail", sameAsFs: setter === fs.email,
      fsSei: who === "setter" && other ? other.sei : "", setterSei: who === "fs" && other ? other.sei : "", when: apoWhenText(start, end), room, fsMobile, zoomPass });
    // 送れないもの（会議室 URL が無い）。apoUrlSend はこれがあれば送らない。姓・ローマ字が無いだけでは止めない（2026-12-10 福井さん）
    t.missing = who === "setter" ? apoMailMissing({ sender: s, fs: setter === fs.email ? s : other, fsName: fs.name, sameAsFs: setter === fs.email, room }) : [];
    return t;
  }
  // Gmail が返した英語のエラーを、何が起きたか・どうすればいいかの言葉に直す（2026-12-10 福井さん「アポメールが送られていないときに何が原因か分からない」）。
  //   元のエラーも後ろに残す（言葉に直せなかったときや、管理者が詳しく調べるときに使う）。直したものをもう一度通しても二重にならないようにする
  const MAIL_ERR = [
    [/invalid_grant|Token has been expired|revoked|Gmail送信 401/i, "Google 連携の期限が切れています。送る人が 設定 → 外部連携 → Google をつなぎ直してください"],
    [/Invalid To header|Invalid (to|cc|bcc)\b|invalid.*(address|recipient)|Recipient address required/i, "宛先のメールアドレスの形が正しくありません。アポのヒアリングの「担当者メール」を確かめてください"],
    [/Gmail送信 429|rateLimitExceeded|userRateLimit|quota|limit exceeded/i, "Gmail の送信の上限に達していました。少し時間をおいてから送ってください"],
    [/Gmail送信 5\d\d|backendError|internal error/i, "Gmail 側の一時的なエラーでした。もう一度送れば送れることが多いです"],
    [/fetch failed|ETIMEDOUT|ECONNRESET|ENOTFOUND|socket hang up/i, "Gmail につながりませんでした（一時的な通信のエラー）。もう一度送れば送れることが多いです"],
    [/Gmail送信 403/i, "Gmail に送るのを断られました（送る人のアカウントの制限かもしれません）。管理者に伝えてください"],
  ];
  function mailErrText(s) {
    const t = String(s || "").trim();
    if (!t || t.includes("（元のエラー：")) return t;
    const h = MAIL_ERR.find(([re]) => re.test(t));
    return h ? `${h[1]}（元のエラー：${t.slice(0, 120)}）` : t;
  }
  // 案内メールが下書きのまま（送られていない）になっている理由。apo_flow.mail に残した記録から分かる範囲で返す
  function apoMailWhy(m, caller) {
    if (m.sendErr) return `自動で送れなかった理由：${mailErrText(m.sendErr)}`;
    if (m.found) return "途中で止まったアポのやり直しで、前の回が作った下書きを見つけました（やり直しでは先方へ送りません）";
    if (m.owner && caller && m.owner !== caller) return "前の決まり（12/3 まで）で、担当 FS の Gmail に下書きを作っていました（自動では送らない設定でした）";
    return "自動で送れなかった理由が記録に残っていません";
  }
  // 自動で送れなかったときの下書き。取った人の Gmail に、送るはずだった中身（取った人が送る文面）で作る（FS の Gmail には作らない）
  async function apoGuideDraft(g, fs, { person, email, start, end, setter }) {
    if (!(await googleConnected(setter).catch(() => false))) return { ok: false, err: "Google 連携がありません（設定 → 外部連携 → Google をつなぐ）" };
    const { to, why } = await apoMailTo(g, email, setter);
    if (!to) return { ok: false, err: `お客様のメールアドレスが見つかりません${why ? `（${why}）` : ""}` };
    const room = await roomOf(fs.email);
    const { subject, bodyText } = await apoMailParts(g, fs, { person, start, end, setter, from: setter, who: "setter", room: room || NO_ROOM });
    try {
      const r = await gmailCreateDraft(setter, { to, subject, bodyText });
      console.log(`[mccall] アポの案内メールを下書き：${g.company || ""} → ${to}（${setter} の Gmail）${room ? "" : " ※会議室 URL なし"}`);
      // owner＝下書きを作った Gmail（送ったかは、ここを見て確かめる）
      return { ok: true, draft: true, to, subject, id: (r && r.id) || null, owner: setter, noRoom: !room, at: new Date().toISOString() };
    } catch (e) {
      return { ok: false, err: e.needScope ? "Gmail の許可がありません（設定 → 外部連携 → Google をつなぎ直して Gmail を許可）" : mailErrText(String(e.message || e).slice(0, 160)) };
    }
  }
  // アポを取った人の Gmail から先方へ送る（担当 FS を CC）。送れない理由があれば送らずに { ok:false, err } を返す（呼んだ側が取った人の下書きに回す）
  async function apoUrlSend(g, fs, { person, email, start, end, setter }) {
    if (!(await googleConnected(setter).catch(() => false))) return { ok: false, err: "あなたの Google 連携がありません（設定 → 外部連携 → Google をつなぐ）" };
    const room = await roomOf(fs.email);
    if (!room) return { ok: false, err: `${fs.name}さんの会議室 URL（設定 → 登録リンク）が登録されていません` };
    const { to, why } = await apoMailTo(g, email, setter);
    if (!to) return { ok: false, err: `お客様のメールアドレスが見つかりません${why ? `（${why}）` : ""}` };
    const { subject, bodyText, missing } = await apoMailParts(g, fs, { person, start, end, setter, from: setter, who: "setter", room });
    // 型から外れたメール（フルネームの名乗り・携帯の無い署名など）を先方に出さない（2026-12-03 福井さん「フォーマット厳守」）
    if (missing && missing.length) return { ok: false, err: `型どおりに作るための情報が足りないので送りませんでした：${missing.join("・")}（MOCHICA の「アポの案内メール」の画面で管理者が入れられます）` };
    const cc = fs.email !== setter ? fs.email : "";
    try {
      const sr = await gmailSend(setter, { to, subject, bodyText, cc });
      console.log(`[mccall] アポの案内メールを送信：${g.company || ""} → ${to}（${setter} の Gmail${cc ? `・CC ${cc}` : ""}）`);
      // threadId は前日リマインドをこのメールへの返信として送るために残す（2026-12-15）
      return { ok: true, sent: true, from: setter, to, cc, subject, at: new Date().toISOString(), ...(sr && sr.threadId ? { threadId: sr.threadId } : {}) };
    } catch (e) {
      return { ok: false, notified: !!e.mcFailNotified, err: e.needScope ? "あなたの Gmail で送る許可がありません（設定 → 外部連携 → Google をつなぎ直して Gmail を許可）" : mailErrText(String(e.message || e).slice(0, 160)) };
    }
  }
  // アポの先方の担当者とメール（2026-11-30 福井さん「アポとるときに担当者とメールアドレスが SF と違う場合があるので修正して」）。
  //   アポのヒアリングで本人に確かめた「担当者氏名」「担当者メール」を先に使う。前は受付で聞いた名前・元のデータ（BALES・CSV）の
  //   担当者とメールを使っていて、SF とも本人とも違う名前・メールが予定や FS への知らせ・商談名に出ていた。
  //   g は mc_call_logs に mc_call_leads の person・data・gate（lead_gate）・hearing（lead_hearing）を足した行。
  //   中身は apoContact（server/mchearing.js）の person・email。必須確認で補う値（name・mail・tel）と同じ関数にまとめた（2026-12-01 Item 24）
  // 途中で止まったアポのやり直し（fix）で、止まった回が作った予定を探す（2026-12-01 福井さん「エーシーエ設計のカレンダーにヒアリングが入っていない」）。
  //   同じ時刻に始まり、kinbot の目印があり、題名に会社名がある予定。見つかれば作り直さず（予定が2つにならないように）本文だけ書き直す
  async function findApoEv(owner, cal, g, start) {
    try {
      if (!owner || !(await googleConnected(owner).catch(() => false))) return null;
      const evs = await listCalendarEvents(owner, cal, { timeMin: new Date(start.getTime() - 60e3).toISOString(), timeMax: new Date(start.getTime() + 60e3).toISOString() });
      const e = evs.find((x) => String(x.description || "").includes(APO_MARK) && (!g.company || String(x.title || "").includes(g.company)) && new Date(x.start).getTime() === start.getTime());
      return e ? { ok: true, id: e.id, owner, cal, found: true, attendees: (e.attendees || []).map((a) => String(a.email || "").toLowerCase()) } : null;
    } catch { return null; }
  }
  // やり直しで、案内メールがもう送られているか・下書きがあるかを、その人の Gmail で確かめる（下書きを2通にしないため）
  async function apoMailState(fsEmail, to) {
    if (!to) return "";
    const q = (w) => gmailSearchThreads(fsEmail, `${w} to:${to} newer_than:14d`, 1).then((r) => r.length > 0).catch(() => false);
    return (await q("in:sent")) ? "sent" : (await q("in:drafts")) ? "draft" : "";
  }
  //   fsEmail：管理者の代理記録（/api/mccall/leads/:id/apo-proxy）で、担当 FS が先に決まっているときに使う。空いている人を選び直さない
  async function afterApo(req, logId, { fix = false, fsEmail = "" } = {}) {
    const g = (await P().query(`SELECT g.*, c.company, c.person, c.phone AS lead_phone, c.sf_lead_id, c.data, c.gate AS lead_gate, c.hearing AS lead_hearing, c.src AS lead_src, l.name AS list_name
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=g.list_id WHERE g.id=$1`, [logId])).rows[0];
    if (!g || !g.apo_at || g.outcome !== "apo" || (fix && (g.undone || g.apo_flow))) return null;
    const setter = String(g.caller || "").toLowerCase();
    // 長さは、アポを取った人が選んだもの（apo_min）→ 無ければ担当 FS の標準（fsApoMin）。空きを読む範囲は、長い商談の後ろまで見えるように選んだ長さまで広げる
    const start = new Date(g.apo_at), busyEnd = new Date(start.getTime() + Math.max(60, apoMinOf(g, null)) * 60e3);
    //   顧客リスト（CS）のアポは FS ではなく山田・山下のどちらか（空いているほう）へ（2026-12-01 福井さん）
    const cs = g.lead_src === "cust";
    let [names, closers, mySetter, st] = await Promise.all([nameMap(), cs ? csClosers() : mcClosers(), cs ? { team: "", random: false } : mySetterOf(req), getSettings().catch(() => ({}))]);
    // 日程調整メールの URL が担当 FS を1人に決めていたら、その人だけを候補にする（やり直しでも同じ人。空いていなくても予定が重なる印つきでその人に入れる）
    const bookFs = cs ? "" : String(((await P().query(`SELECT fs FROM mc_book_links WHERE log_id=$1 LIMIT 1`, [logId]).catch(() => ({ rows: [] }))).rows[0] || {}).fs || "");
    if (bookFs) closers = closers.filter((c) => c.email === bookFs);
    const myTeam = mySetter.team;
    const setterName = names.get(setter) || setter;
    const flow = { at: new Date().toISOString(), team: cs ? "顧客リスト（CS）" : teamLabel(myTeam), warn: [], ...(cs ? { cs: true } : {}), ...(fix ? { fixed: true } : {}) };
    // やり直し：止まった回が FS の予定まで作っていれば、その FS を担当のままにする
    //   （いま選び直すと、その予定で FS が埋まって見えて、別の FS に予定がもう1つできてしまうため）
    let fixFs = null, fixFsEv = null;
    if (fix) {
      for (const c of closers) { const e = c.email !== setter ? await findApoEv(c.email, "primary", g, start) : null; if (e) { fixFs = c; fixFsEv = e; break; } }
      const io = String(st.apoInviteOwner || st.apoScanOwner || "").trim().toLowerCase();
      if (!fixFs && io) { const e = await findApoEv(io, String(st.apoInviteCalendarId || "").trim() || "primary", g, start); const c = e && closers.find((x) => e.attendees.includes(x.email)); if (c) { fixFs = c; fixFsEv = e; } }
    }
    if (!fixFs && fsEmail) fixFs = closers.find((c) => c.email === String(fsEmail).toLowerCase()) || null;
    // 1) 担当の FS
    let busy = null; try { busy = closers.length && !fixFs ? await busyOf(req, closers, start.toISOString(), busyEnd.toISOString()) : null; } catch {}
    const okMap = new Map(closers.map((c) => { const b = busy && busy.get(c.email); const ce = start.getTime() + apoMinOf(g, c) * 60e3; return [c.email, Array.isArray(b) ? !b.some(([bs, be]) => bs < ce && be > start.getTime()) : null]; }));
    const fs = fixFs || (cs || bookFs ? pickCs(closers, okMap) : mySetter.random ? pickFsRandom(closers, okMap) : pickFs(closers, okMap, myTeam));
    const end = new Date(start.getTime() + apoMinOf(g, fs) * 60e3);   // 予定・知らせ・案内メールは同じ長さで
    if (fs) flow.fs = { email: fs.email, name: fs.name, team: teamLabel(fs.team), other: !!fs.other, conflict: !!fs.conflict, random: !!fs.random };
    if (fs && fs.random) flow.team = `ランダム→${teamLabel(fs.team) || "チームなし"}`;   // 予定の【アポ獲得】に、くじで決めたチームを出す
    //   担当が決まらなかったときだけ知らせる（前は担当が決まっても、くじでなければこの知らせが出ていた。2026-12-01 直す）
    if (!fs) flow.warn.push(cs ? noPeople(true) : closers.length ? "担当の FS を決められませんでした（あなたのチームが決まっておらず、この時間に空いている FS もいません）。管理者に伝えてください"
      : "MOCHICA の FS（クローザー）が決まっていません。設定 → メンバー管理で、事業 MOCHICA・役割 クローザーを付けてください");
    if (fs && fs.other) flow.warn.push(`あなたのチームの FS がこの時間に空いていないため、他チームの ${fs.name}さんにお願いしました`);
    if (fs && fs.conflict) flow.warn.push(`${fs.name}さんはこの時間に予定があります（またはカレンダーを読めませんでした）。${fs.name}さんに日程の調整を頼んでください`);
    // 予定と SF に載せる中身（FS が予定を開いただけで、だれに・何を話すか分かるように）
    //   担当者とメールは、アポのヒアリングで本人に確かめた値を先に使う（apoContact。元のデータの古い担当者・メールが出ていた）
    const { person, email } = apoContact(g);
    const web = pickCol(g.data, /^(web|url|hp|ホームページ|サイト|会社url|webサイト)/i);
    // ヒアリングは、いつもの商談メモの型（■基本情報〜■担当者情報）で書く（2026-12-01 福井さん）。
    //   担当者名・メール・電話もこの型の■基本情報に入るので、【先方】には会社と Web だけを書く（同じことを2回書かない）
    const tel = clip((g.hearing || g.lead_hearing || {}).tel || g.phone || g.lead_phone, 40);
    const hearing = hearingCalText(g.hearing || g.lead_hearing, NEED_CHOICES, { name: person, mail: email, tel }, `${dayText(start)}〜${hhmm(end)}`, g.created_at);
    const gt = g.gate || g.lead_gate || {};
    let sfUrl = "";
    if (g.sf_lead_id) try { const info = await sfConnInfo(await sfActor(req)); if (info && info.instanceUrl) sfUrl = `${String(info.instanceUrl).replace(/\/+$/, "")}/lightning/r/Lead/${g.sf_lead_id}/view`; } catch {}
    const rec = recLink(logId);
    // 予定名の頭は【新/ヒ】（2026-12-08 福井さん）。FS・集計・SF の立ち上げは【新/ヒ】も【初回】と同じように拾う
    const label = `【新/ヒ】${g.company || "会社名なし"}${person ? `/${person}様` : ""}`;
    // 先頭の目印は server/index.js の KINBOT_INVITE_MARK と同じ文。DOC のアポの自動スキャン（collectApoAppointments）は
    //   この目印のある予定を「kinbot が作った予定」として拾わない。FS や運用者が DOC のクローザーにも入っているとき、
    //   この予定が DOC のアポとして取り込まれ、DOC の割り振り・SF の立ち上げが走るのを防ぐ
    const desc = [
      "kinbotが自動作成した商談予定です（MOCHICALL のアポ獲得から）", "",
      g.list_name ? `【リスト】${g.list_name}` : "",
      "【先方】", `会社：${g.company || "（なし）"}`, web ? `Web：${web}` : "",
      "", `【アポ獲得】${setterName}${flow.team ? `（${flow.team}）` : ""}`,
      flow.fs ? `【担当 FS】${flow.fs.name}${flow.fs.team ? `（${flow.fs.team}）` : ""}${flow.fs.other ? "　※ 他チーム（アポ獲得者のチームの FS が空いていなかったため）" : ""}` : "【担当 FS】未定",
      `\n${hearing}\n`,
      gt.name || gt.hours || gt.direct ? `\n【受付で聞けたこと】${[gt.name && `担当 ${gt.name}`, gt.hours && `在席 ${gt.hours}`, gt.direct && `直通 ${gt.direct}`].filter(Boolean).join("・")}` : "",
      g.imp ? `\n【担当者の印象】${impText(g.imp)}` : "",
      g.memo ? `\n【メモ】\n${g.memo}` : "",
      rec ? `\n【通話の録音】${rec}\n（記録してから5分ほどで聞けるようになります。kinbot にログインして開きます。アポイントの「録音の一覧」からも聞けます）` : "",
      sfUrl ? `【SF のリード】${sfUrl}` : "",
    ].filter(Boolean).join("\n");
    const ev = { summary: label, description: desc.slice(0, 7000), start: start.toISOString(), end: end.toISOString() };
    const ops = String(st.apoScanOwner || st.apoInviteOwner || "").trim().toLowerCase();
    const inviteOps = String(st.apoInviteOwner || st.apoScanOwner || "").trim().toLowerCase();
    // やり直しで見つけた予定は、作り直さずに予定名と本文（ヒアリング入り）だけ書き直す
    const reuse = async (e) => {
      try { await patchCalendarEvent(e.owner, e.id, { summary: ev.summary, description: ev.description }, e.cal); }
      catch (err) { flow.warn.push(`予定の本文を書き直せませんでした（${String(err.message || err).slice(0, 80)}）`); }
      const { attendees, ...rest } = e; return rest;
    };
    // 2) IS のカレンダー
    const isFound = fix ? (await findApoEv(setter, "primary", g, start)) || (ops && ops !== setter ? await findApoEv(ops, setter, g, start) : null) : null;
    flow.isEv = isFound ? await reuse(isFound) : await calPut([{ owner: setter, cal: "primary" }, ops && ops !== setter ? { owner: ops, cal: setter } : null], ev);
    if (!flow.isEv.ok) flow.warn.push(`あなたのカレンダーに予定を作れませんでした（${flow.isEv.err}）`);
    // 5) 先方への当日の案内メール（FS への知らせに送った・下書きがあると書くので、知らせより先に）
    //   いつも取った人の Gmail から送る（FS を CC）。送れなければ、送らずに取った人の Gmail に下書き（FS の Gmail には作らない。2026-12-03）。
    //   やり直しでは送らない。もう送ってある・下書きがあるなら作らない（止まった回が下書きまで作っていることがあるため）。
    //   見るのは取った人の Gmail と、前の作り（12/3 まで）で下書きを作っていた FS の Gmail
    if (fs) {
      let ms = "", msOwner = "";
      if (fix) for (const o of [...new Set([setter, fs.email])]) { if (!ms) { ms = await apoMailState(o, email); if (ms) msOwner = o; } }
      const err = (e) => ({ ok: false, err: String(e.message || e).slice(0, 160) });
      let sendErr = "";
      if (!ms && !fix) {
        const r = await apoUrlSend(g, fs, { person, email, start, end, setter }).catch(err);
        if (r.ok) flow.mail = r; else sendErr = mailErrText(r.err);
        // 送れなかった理由を Railway のログにも残す（画面の表示だけでは、あとから管理者が追えないため）
        if (sendErr) console.warn(`[mccall] アポの案内メールを自動で送れず下書きへ：${g.company || ""} → ${email || "（宛先なし）"}（${setter}）：${sendErr}`);
        // Gmail に届く前に止まった（会議室 URL が無い・連携が無いなど）ときも、チームの FS にメールで知らせる（2026-12-15 福井さん）。
        //   Gmail で落ちたときは gmailSend の包みがもう知らせているので、二重にしない（r.notified）
        if (sendErr && !r.notified) notifyMailFail(setter, { kind: "アポの当日の案内メール（自動）", to: email || "（お客様のメールが分からない）", subject: `${g.company || ""} 様への当日のご案内`, err: `${sendErr}（${setterName}さんの Gmail に下書きを作ります）` }).catch(() => {});
      }
      if (!flow.mail) flow.mail = ms ? { ok: true, to: email, [ms]: true, found: true, owner: msOwner, at: new Date().toISOString() }
        : await apoGuideDraft(g, fs, { person, email, start, end, setter }).catch(err);
      // 画面に出す相手はアポを記録した本人。やり直しは本人以外（自動の見回り・管理者）が動かすので名前で書く
      const you = fix ? `${setterName}さん` : "あなた";
      const roomHint = flow.mail.noRoom ? `${fs.name}さんの会議室 URL（設定 → 登録リンク）が無いので、下書きの URL が空です。${fs.name}さんに聞いて入れてから送ってください` : "";
      if (sendErr) { flow.mail.sendErr = sendErr; flow.warn.push(`先方への案内メールを自動で送れませんでした（${sendErr}）。${flow.mail.ok ? `${you}の Gmail に下書きを作ったので、確かめて送ってください。${roomHint}` : `${you}の Gmail から手で案内を送ってください`}`); }
      else if (!flow.mail.ok) flow.warn.push(`先方への案内メールを作れませんでした（${flow.mail.err}）。${you}の Gmail から手で案内を送ってください`);
      else if (roomHint) flow.warn.push(roomHint);
    }
    // 3) FS のカレンダー（FS が自分で取ったアポは 2) が本人の予定なので作らない）
    if (fs && fs.email !== setter) {
      flow.fsEv = fixFsEv ? await reuse(fixFsEv) : await calPut([{ owner: fs.email, cal: "primary" }, inviteOps && inviteOps !== fs.email ? { owner: inviteOps, cal: String(st.apoInviteCalendarId || "").trim() || "primary", guests: [fs.email] } : null], ev);
      if (!flow.fsEv.ok) flow.warn.push(`${fs.name}さんのカレンダーに予定を作れませんでした（${flow.fsEv.err}）。${fs.name}さんに直接伝えてください`);
      // 4) FS への知らせ。ヒアリングは Chat では1行ずつの短い形（予定の本文は hearingCalText の長い型なので、別に作る）
      //   （2026-12-01 10時の変更で hearing が文字列になったのに、ここで .join していて落ち、知らせ・記録の保存・SF の立ち上げが止まっていた）
      const hearShort = hearingLines(g.hearing || g.lead_hearing);
      const text = [
        fix ? "📅 *アポが入りました（MOCHICALL）※ kinbot の不具合で、お知らせが遅れました*" : "📅 *アポが入りました（MOCHICALL）*", `　${label}`, `🕐 ${dayText(start)}〜${hhmm(end)}`,
        `🙋 アポ獲得：${setterName}${flow.team ? `（${flow.team}）` : ""}`,
        fs.other ? `※ ${flow.team || "アポ獲得者のチーム"}の FS がこの時間に空いていなかったため、他チームのアポとしてお願いします` : "",
        fs.conflict ? "⚠️ この時間はあなたのカレンダーに予定があります（または読めませんでした）。日程の調整をお願いします" : "",
        person ? `担当：${person}様　電話：${clip(g.phone || g.lead_phone, 40) || "（未登録）"}` : "",
        g.imp ? `担当者の印象：${impText(g.imp)}` : "",
        hearShort.length ? `ヒアリング：${hearShort.join("／")}` : "", g.memo ? `メモ：${clip(g.memo, 300)}` : "",
        rec ? `🎧 通話の録音：${rec}（アポイントの「録音の一覧」からも聞けます）` : "", sfUrl ? `SF：${sfUrl}` : "",
        !flow.fsEv.ok ? "カレンダーには入れられませんでした。予定を手で入れてください。"
          : flow.fsEv.found ? "カレンダーの商談予定に、ヒアリングの内容を入れ直しました。" : "カレンダーに商談予定を入れました。",
        flow.mail && flow.mail.sent && flow.mail.from ? `✉️ ${setterName}さんの Gmail から、先方（${flow.mail.to}）へ当日の案内（あなたの Zoom の URL）を送りました。あなたも CC に入っています。`
          : flow.mail && flow.mail.sent ? `✉️ 先方（${flow.mail.to}）への案内メールは、もう送られています。`
          // 下書きは取った人の Gmail（12/3 より前のやり直しで見つけたものは FS の Gmail のことがある）。送るのは下書きのある人
          : flow.mail && flow.mail.ok ? `✉️ ${flow.mail.sendErr ? `自動で送れなかったため（${flow.mail.sendErr}）、` : ""}${flow.mail.owner === fs.email ? "あなた" : `${setterName}さん`}の Gmail に、先方（${flow.mail.to}）への案内メールの下書き${flow.mail.found ? "があります（まだ送られていません）" : "を作りました"}。${flow.mail.owner === fs.email ? "中身を確かめて送ってください。" : `${setterName}さんが確かめて送ります。`}${flow.mail.noRoom ? `あなたの会議室 URL（設定 → 登録リンク）が未登録です。登録して、URL を${setterName}さんに伝えてください。` : ""}`
          : `✉️ 先方への案内メールを自動で送れませんでした${flow.mail && (flow.mail.sendErr || flow.mail.err) ? `（${flow.mail.sendErr || flow.mail.err}）` : ""}。${setterName}さんが手で送ります。`,
      ].filter(Boolean).join("\n");
      const n = await notifyPerson(fs.email, text).catch((e) => ({ ok: false, reason: e.message }));
      flow.notify = { ok: !!(n && n.ok), reason: n ? [n.reason, n.hint].filter(Boolean).join("。") : "" };
      // 同じ中身をメールでも FS に届ける（2026-12-10 福井さん「アポ取ったときのカレンダー通知が、セールスにメールで届くように」）。
      //   FS 本人のカレンダーに直接書く予定は Google から招待のメールが出ないので、取った人の Gmail から FS あてに送る（社内あて・先方には送らない）。
      //   予定の作り方は変えない（予定が二重にならず、取り消し・日時変更・FS の付け替えの動きも今までどおり）。一度送れたら、やり直しでは送らない
      if (!(flow.fsMail && flow.fsMail.ok)) {
        try {
          await gmailSend(setter, { to: fs.email, subject: `【アポ】${dayText(start)}〜${hhmm(end)} ${label}（MOCHICALL）`,
            bodyText: `${fs.name}さん\n\n${text.replace(/\*/g, "")}\n\n（MOCHICALL から ${setterName}さんの Gmail で自動で送っています）` });
          flow.fsMail = { ok: true, at: new Date().toISOString() };
        } catch (e) {
          flow.fsMail = { ok: false, err: mailErrText(String(e.message || e).slice(0, 200)) };
        }
      }
      // Chat が届かないだけでは画面に出さない（同じ中身がメールで届くため。決まりは mcchat.js の apoWarn）。理由はログにだけ残す
      if (!flow.notify.ok) console.warn(`[mccall] アポの知らせ：${fs.name} に Chat は届かず（${flow.notify.reason || "理由不明"}）・メールは${flow.fsMail && flow.fsMail.ok ? "送信済み" : "送れず"}`);
      const nw = apoWarn(fs.name, flow.notify, flow.fsMail); if (nw) flow.warn.push(nw);
    }
    await P().query(`UPDATE mc_call_logs SET apo_flow=$2, apo_who=COALESCE($3, apo_who) WHERE id=$1`, [logId, flow, flow.fs ? `${flow.fs.name}${flow.fs.team ? `（${flow.fs.team}）` : ""}${flow.fs.other ? "・他チーム" : ""}` : null]).catch(() => {});
    console.log(`[mccall] アポのあと${fix ? "（止まった分のやり直し）" : ""}：${label} ${dayText(start)} 獲得 ${setterName}${flow.team ? `（${flow.team}）` : ""} → FS ${flow.fs ? flow.fs.name : "未定"}${flow.fs && flow.fs.other ? "（他チーム）" : ""}` +
      ` 予定 IS:${flow.isEv.ok ? "○" : "×"} FS:${flow.fsEv ? (flow.fsEv.ok ? "○" : "×") : "-"} 知らせ:${flow.notify ? (flow.notify.ok ? "○" : "×") : "-"}` +
      ` 案内メール:${!flow.mail ? "-" : flow.mail.sent && flow.mail.from ? "自動で送信" : flow.mail.sent ? "送信済み" : flow.mail.found ? "下書きあり" : flow.mail.ok ? "下書きを作成" : "×"}${flow.mail && flow.mail.sendErr ? `（自動で送れず：${flow.mail.sendErr}）` : ""}`);
    return { fs: flow.fs ? { name: flow.fs.name, team: flow.fs.team, other: flow.fs.other, conflict: flow.fs.conflict } : null, team: flow.team,
      isCal: flow.isEv.ok, fsCal: flow.fsEv ? flow.fsEv.ok : null, notified: flow.notify ? flow.notify.ok : null,
      mail: flow.mail ? { ok: !!flow.mail.ok, to: flow.mail.to || "", noRoom: !!flow.mail.noRoom, sent: !!(flow.mail.sent && flow.mail.from) } : null, warn: flow.warn };
  }
  // アポを取り消したら、作った予定を消して FS に知らせる（ここで作った予定だけ。ほかの予定には触らない）
  async function undoApo(g) {
    const f = g.apo_flow; if (!f) return "";
    const out = [];
    for (const k of ["isEv", "fsEv"]) {
      const e = f[k]; if (!e || !e.ok || !e.id) continue;
      const who = k === "isEv" ? "あなた" : `${(f.fs && f.fs.name) || "FS"}さん`;
      const ok = await deleteCalendarEvent(e.owner, e.id, e.cal).catch(() => false);
      out.push(ok ? `${who}の予定を消しました` : `${who}の予定は消せませんでした（カレンダーで消してください）`);
    }
    // 自動で送った案内メールは取り消せないので、先方へのおわびの連絡を頼む（取り消した本人に返す文と、FS への知らせの両方に書く）
    const sent = !!(f.mail && f.mail.sent);
    if (f.fs && f.fs.email && f.notify && f.notify.ok) {
      const lead = (await P().query(`SELECT company FROM mc_call_leads WHERE id=$1`, [g.lead_id])).rows[0] || {};
      await notifyPerson(f.fs.email, `↩️ *アポが取り消されました（MOCHICALL）*\n　${lead.company || ""}　${g.apo_at ? dayText(g.apo_at) : ""}\n記録の間違いで取り消されました。カレンダーの予定も消しています。${sent ? "\n✉️ 先方への案内メールはもう送られています（あなたも CC）。先方への取り消しのご連絡を、アポを取った人と相談してお願いします。" : f.mail && f.mail.ok ? "\n✉️ 先方への案内メールの下書きは、送らずに Gmail で消してください（送ってしまっていたら、取り消しのご連絡をお願いします）。" : ""}`).catch(() => {});
      out.push(`${f.fs.name}さんに取り消しを知らせました`);
    } else if (f.fs && f.fs.email && f.fsMail && f.fsMail.ok) {
      // アポはメールで知らせてあるが、取り消しは Chat でしか送れない。黙っていると FS がアポのままだと思うので、伝えてもらう
      out.push(`${f.fs.name}さんには取り消しを自動で知らせられません。直接伝えてください`);
    }
    if (sent) out.push(`先方（${f.mail.to}）への案内メールはもう送っています。先方に取り消しのご連絡をしてください`);
    return out.join("。");
  }
  // ===== 日程調整メール（2026-11-27 福井さん「メール経由で空き日程がわかる URL を作成して、メールアポとれるように」）=====
  //   架電者が本人の Gmail で URL を送る → お客様が開くと、MOCHICA の FS のカレンダーの空き（アポのおすすめと同じ読み方）が出る
  //   → 時間を選ぶと、送った人のアポとして記録し、電話のアポ獲得と同じ流れ（afterApo：担当 FS・予定・FS への知らせ、
  //   30分後の SF の立ち上げ、SF の活動）に乗せる（福井さんの決定「自動でアポにする」）。
  //   kinbot の日程調整ページ（/b/・DOC 用。担当者1人のカレンダーに【初回】を作り、DOC のアポ振り分けに乗る）は使わない。
  //   ヒアリングの必須項目は確かめない（お客様が自分で選んだ予約を止めないため）。先方への会議 URL の案内は、
  //   電話のアポと同じくまだ自動では送らない（文面が決まっていないため）ので、送った人に Chat で頼む。
  //   AI・有料 API は使わない（Google のカレンダー・Gmail と Chat だけ）。お客様が開くたびにカレンダーを読まないよう、空きは2分覚えておく
  const BOOK_MIN = 60, BOOK_DAYS = 14, BOOK_LIFE_DAYS = 30;   // 商談の長さ（アポのおすすめ・afterApo と同じ1時間）・出す日数・URL の使える日数
  const BOOK_SUBJECT = "オンラインでのお打ち合わせ日程のご相談（MOCHICA）";
  const BOOK_BODY = "{担当者}様\n\nお世話になっております。{名乗り}です。\n\n新卒採用の母集団づくりや選考の歩留まりの改善にお役立ていただける「MOCHICA」について、オンラインで1時間ほどご説明の機会をいただけますと幸いです。\n\n下記の URL に、弊社の空いている日時を載せております。ご都合のよい日時をお選びいただくと、その日時で確定いたします。\n{URL}\n\n確定後、担当より改めてオンライン会議のご案内をお送りいたします。\n何卒よろしくお願いいたします。";
  const BOOK_PAGE = fileURLToPath(new URL("../public/mcbook.html", import.meta.url));
  const bookUrl = (slug) => `${pubBase()}/mb/${slug}`;
  const newBookSlug = () => randomBytes(12).toString("base64url");   // 16文字。推測されにくい長さ
  const bookExpired = (b) => !b.booked_at && Date.now() - new Date(b.created_at).getTime() > BOOK_LIFE_DAYS * 86400e3;
  // 出さない日：土日・祝日（index.js の祝日表）・休業日（設定の closedDays）・年末年始
  async function bookOffDays() {
    const st = await getSettings().catch(() => ({}));
    const closed = new Set(Array.isArray(st.closedDays) ? st.closedDays : []); const hol = deps.jpHolidays || {};
    return (key, wd) => wd === 0 || wd === 6 || !!hol[key] || closed.has(key) || /-(12-(29|30|31)|01-0[1-3])$/.test(key);
  }
  let bookBusyMemo = { at: 0, v: null };
  async function bookBusy(sender, closers) {
    if (bookBusyMemo.v && Date.now() - bookBusyMemo.at < 120e3) return bookBusyMemo.v;
    const now = Date.now();
    const v = await busyOf({ user: sender }, closers, new Date(now).toISOString(), new Date(now + (BOOK_DAYS + 2) * 86400e3).toISOString());
    if (v) bookBusyMemo = { at: Date.now(), v };
    return v;
  }
  // お昼（12〜13時）にかかる枠は出さない（アポのおすすめも午前は12時まで・午後は13時からにしている）
  const bookLunch = (m) => m < 780 && m + BOOK_MIN > 720;
  // お客様に出す枠：明日から2週間の平日 10〜18時（お昼を除く）、30分きざみで始まる1時間。MOCHICA の FS がだれか1人でも空いていれば出す
  //   （どの FS になるかは予約のあと afterApo が決める。同じチームの FS → 他チームの FS の順）
  //   only＝担当 FS を1人に決めた URL のとき、その人のメール。空きの読み取りは全員分を覚えたまま、数えるのだけその人にする
  async function bookDays(sender, only = "") {
    const all = await mcClosers();
    if (!all.length) return { days: [], why: "MOCHICA の FS（クローザー）が決まっていません" };
    const busy = await bookBusy(sender, all);
    const closers = only ? all.filter((c) => c.email === only) : all;
    if (!closers.length) return { days: [], why: "指定された担当 FS が、MOCHICA の FS（クローザー）に見つかりません" };
    if (!busy) return { days: [], why: "FS のカレンダーを読めませんでした" };
    const off = await bookOffDays(); const today = jstDayStart(new Date()).getTime(); const days = [];
    for (let d = 1; d <= BOOK_DAYS; d++) {
      const day = today + d * 86400e3; const j = new Date(day + 9 * 3600e3); const key = j.toISOString().slice(0, 10);
      if (off(key, j.getUTCDay())) continue;
      const slots = [];
      for (let t = day + 10 * 3600e3; t + BOOK_MIN * 60e3 <= day + 18 * 3600e3; t += 30 * 60e3) {
        if (bookLunch((t - day) / 60e3) || !freeAt(busy, closers, t, BOOK_MIN).length) continue;
        slots.push({ at: new Date(t).toISOString(), time: hhmm(t) });
      }
      if (slots.length) days.push({ date: key, label: `${j.getUTCMonth() + 1}月${j.getUTCDate()}日（${"日月火水木金土"[j.getUTCDay()]}）`, slots });
    }
    return { days, why: days.length ? "" : "2週間のうちに空いている時間がありません" };
  }
  // 送られてきた時刻が、画面に出した枠の形か（古い画面や手で作った値で、営業時間外・土日のアポを作らないため）
  async function bookSlotOk(t) {
    const j = new Date(t + 9 * 3600e3); const m = j.getUTCHours() * 60 + j.getUTCMinutes(); const today = jstDayStart(new Date()).getTime();
    if (j.getUTCSeconds() || j.getUTCMilliseconds() || m % 30 || m < 600 || m + BOOK_MIN > 1080 || bookLunch(m)) return false;
    if (t < today + 86400e3 || t >= today + (BOOK_DAYS + 1) * 86400e3) return false;
    return !(await bookOffDays())(j.toISOString().slice(0, 10), j.getUTCDay());
  }
  async function bookLink(slug) {
    if (!/^[A-Za-z0-9_-]{10,40}$/.test(slug)) return null;
    return (await P().query(`SELECT b.*, c.company AS lead_company, c.person AS lead_person FROM mc_book_links b JOIN mc_call_leads c ON c.id=b.lead_id WHERE b.slug=$1`, [slug])).rows[0] || null;
  }
  // 画面から来た「担当 FS の指定」を確かめる。空なら指定なし。MOCHICA の FS にいない人は断る（空きを読めない人の URL を作らないため）
  async function bookFsOf(v) {
    const e = String(v || "").trim().toLowerCase(); if (!e) return "";
    const c = (await mcClosers()).find((x) => x.email === e);
    if (!c) { const err = new Error("指定された担当 FS が、MOCHICA の FS（クローザー）に見つかりません。メンバー管理で、事業 MOCHICA・役割 クローザーを確かめてください"); err.status = 400; throw err; }
    return c.email;
  }
  async function bookBanned(lead) {
    return await approachBanHitLead(lead).catch(() => ({ reason: "アプローチ禁止の名簿を確認できなかったため、念のため止めています" }));
  }

  // 架電者が使う：送る前の中身（宛先・件名・本文）。本文の {URL} は「送る」で URL を作ってから差し替える（資料送付と同じ）
  app.post("/api/mccall/leads/:id/book-mail/preview", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const { lead, mails, mailErr } = await leadFor(req, id, { withMails: true });
      if (await bookBanned(lead)) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、日程調整のメールは送れません` });
      const company = String(lead.company || "").trim();
      const person = realName(lead.hearing && lead.hearing.name) || realName(lead.gate && lead.gate.name) || realName(lead.person);
      const to = mails.length ? mails[0].addr : "";   // 資料送付と同じ順（mcmail.js）
      const s = await senderOf(req);
      const fill = (t) => t.replace(/\{担当者\}/g, person || "ご担当者").replace(/\{会社名\}/g, company).replace(/\{名乗り\}/g, s.nanori);
      const last = (await P().query(`SELECT sent_at, opened_at, booked_at FROM mc_book_links WHERE lead_id=$1 AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 1`, [id])).rows[0] || null;
      let n = null, why = "";
      const only = await bookFsOf((req.body || {}).fs);
      try { const r = await bookDays(me(req), only); n = r.days.reduce((a, d) => a + d.slots.length, 0); why = r.why; } catch (e) { why = `空きを読めませんでした（${String(e.message).slice(0, 80)}）`; }
      res.json({ ok: true, to, company, person, subject: fill(BOOK_SUBJECT), body: withSig(fill(BOOK_BODY), { company, sig: await mailSig(req) }),
        google: await googleConnected(me(req)).catch(() => false), last, slots: n, why, fs: only, closers: (await mcClosers()).map((c) => ({ email: c.email, name: c.name, team: teamLabel(c.team) })),
        warn: to ? "" : `この会社のメールアドレスが見つかりませんでした。宛先を入れてください${mailErr ? `（${mailErr}）` : ""}` });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  // 架電者が使う：URL を作って、本人の Gmail で送る。SF のリードに「日程調整メール」の活動を残す
  app.post("/api/mccall/leads/:id/book-mail/send", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const { lead } = await leadFor(req, id); const b = req.body || {}; const u = me(req);
      if (await bookBanned(lead)) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、日程調整のメールは送れません` });
      const to = String(b.to || "").trim(); const subject = clip(b.subject, 300); let body = String(b.body || "").slice(0, 8000);
      if (!isMail(to)) return res.status(400).json({ error: "宛先のメールアドレスを正しく入れてください" });
      if (!subject || !body.trim()) return res.status(400).json({ error: "件名と本文を入れてください" });
      if (!pubBase()) return res.status(500).json({ error: "サーバーの公開 URL（PUBLIC_URL）が設定されていないので、URL を作れません。管理者に伝えてください" });
      if (!(await googleConnected(u).catch(() => false))) return res.status(400).json({ error: "あなたの Google 連携がまだです。設定 → 外部連携 → Google でつないでから、もう一度送ってください" });
      const cc = [...new Set(String(b.cc || "").split(/[,\s、]+/).filter(isMail).map((x) => x.toLowerCase()))].filter((x) => x !== to.toLowerCase() && x !== u).join(", ");
      const only = await bookFsOf(b.fs);
      const slug = newBookSlug(); const url = bookUrl(slug);
      // {URL} を消してしまっていても、URL の無いメールにならないよう末尾に足す
      body = /\{URL\}/.test(body) ? body.replace(/\{URL\}/g, url) : `${body}\n\n${url}`;
      const row = (await P().query(`INSERT INTO mc_book_links (slug, lead_id, sender, to_addr, cc, subject, fs) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [slug, id, u, to, cc || null, subject, only || null])).rows[0];
      try { await gmailSend(u, { to, subject, bodyText: body, cc }); }
      catch (e) {
        await P().query(`DELETE FROM mc_book_links WHERE id=$1`, [row.id]).catch(() => {});   // 送れなかった URL は残さない
        return res.status(500).json({ error: e.needScope ? "Gmail で送る許可がありません。設定 → 外部連携 → Google を一度外して、もう一度つなぎ、Gmail の項目を許可してください" : `送れませんでした：${String(e.message).slice(0, 120)}` });
      }
      await P().query(`UPDATE mc_book_links SET sent_at=now() WHERE id=$1`, [row.id]);
      // 宛先は、ヒアリング欄のメールにも残す（次に資料やアポの案内を送るときの宛先になる。ヒアリングのメールと同じ）
      if (!(lead.hearing && lead.hearing.mail)) await P().query(`UPDATE mc_call_leads SET hearing=COALESCE(hearing,'{}'::jsonb) || jsonb_build_object('mail', $2::text) WHERE id=$1`, [id, to]).catch(() => {});
      let sfNote = "";
      if (lead.sf_lead_id && /^00Q[0-9A-Za-z]{12,15}$/.test(lead.sf_lead_id)) {
        try {
          const t = await leadTask(await sfActor(req), { WhoId: lead.sf_lead_id, Subject: "[MOCHICA] 日程調整メール", Type: "Email", Status: "完了",
            ActivityDate: jstDay(),
            Description: [`送った人：${(await nameMap()).get(u) || u}（SHOBO）`, `宛先：${to}`, cc ? `CC：${cc}` : "", `件名：${subject}`, `日程調整の URL：${url}`].filter(Boolean).join("\n") }, u);
          if (!t || !t.id) throw new Error("SF から活動の番号が返ってきませんでした");
          await P().query(`UPDATE mc_book_links SET sf_task_id=$2 WHERE id=$1`, [row.id, t.id]);
        } catch (e) { sfNote = "メールは送りましたが、SF の活動には書けませんでした"; await P().query(`UPDATE mc_book_links SET sf_err=$2 WHERE id=$1`, [row.id, String(e.message).slice(0, 300)]).catch(() => {}); }
      } else sfNote = "SF のリードと結びついていないので、SF には残していません（kinbot にだけ残ります）";
      console.log(`[mccall] 日程調整メールを送った：${lead.company} → ${to} by ${u}`);
      res.json({ ok: true, to, url, sf: sfNote });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));
  // 管理者だけ：ほかの人が取ったアポを代わりに記録する（2026-12-15 福井さん「管理者に限り代理を許可する」）。
  //   架電画面の記録は「自分のアポ」「1時間より前の日時は不可」なので、URL や別の道で入ったアポを、取った人のアポとして数えられなかった。
  //   取った人（caller）・担当 FS・日時（過去7日まで）を指定して、あとは電話のアポと同じ流れ（予定・FS への知らせ・案内メール・30分後の SF 立ち上げ）に乗せる。
  //   via='proxy' で代理の記録だと分かるようにし、メモにだれが代理で記録したかを残す
  app.post("/api/mccall/leads/:id/apo-proxy", guard(async (req, res) => {
    try {
      if (!isAdmin(req)) return res.status(403).json({ error: "代理でアポを記録できるのは管理者だけです" });
      const id = parseInt(req.params.id, 10); const b = req.body || {};
      const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
      if (!lead) return res.status(404).json({ error: "このリードは見つかりません" });
      if (await bookBanned(lead)) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため記録できません` });
      const names = await nameMap();
      const setter = String(b.setter || "").trim().toLowerCase();
      if (!names.has(setter)) return res.status(400).json({ error: "アポを取った人（kinbot のアカウントのメール）を指定してください" });
      const fs = (await mcClosers()).find((c) => c.email === String(b.fsEmail || "").trim().toLowerCase());
      if (!fs) return res.status(400).json({ error: "担当 FS を MOCHICA の FS の中から指定してください" });
      const at = new Date(String(b.apoAt || ""));
      if (isNaN(at) || at.getTime() < Date.now() - 7 * 86400e3 || at.getTime() > Date.now() + 120 * 86400e3) return res.status(400).json({ error: "アポの日時を入れてください（7日前から120日後まで）" });
      // 同じ会社に取り消していないアポがすでにあれば二重にしない（電話と URL の両方で入った、など）
      const dup = (await P().query(`SELECT id, apo_at FROM mc_call_logs WHERE lead_id=$1 AND outcome='apo' AND NOT undone AND apo_at >= now() - interval '7 days' LIMIT 1`, [id])).rows[0];
      if (dup && !b.force) return res.status(409).json({ error: `この会社には ${dayText(dup.apo_at)} のアポの記録（${dup.id}）がもうあります`, dupId: dup.id });
      const hearing = { ...(lead.hearing || {}), ...(clip(b.person, 40) ? { name: clip(b.person, 40) } : {}), ...(isMail(String(b.email || "").trim()) ? { mail: String(b.email).trim().toLowerCase() } : {}), at: new Date().toISOString(), by: me(req) };
      const memo = [`管理者（${names.get(me(req)) || me(req)}）が代理で記録しました（${names.get(setter) || setter}さんのアポ）`, clip(b.memo, 1000)].filter(Boolean).join("\n");
      const prev = { next_at: lead.next_at, next_why: lead.next_why, last_at: lead.last_at, last_outcome: lead.last_outcome, attempts: lead.attempts, done: lead.done, gate: lead.gate, hearing: lead.hearing, miss_streak: lead.miss_streak || 0, parked_at: lead.parked_at || null };
      const log = (await P().query(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, memo, apo_at, cross_from, prev, product, via, hearing)
        VALUES ($1,$2,$3,$4,'person','apo',$5,$6,$7,$8,(SELECT COALESCE(product,'mochica') FROM mc_call_lists WHERE id=$2),'proxy',$9) RETURNING id`,
        [lead.id, lead.list_id, setter, clip(lead.phone, 40), memo, at.toISOString(), lead.cross_from, prev, hearing])).rows[0];
      await P().query(`UPDATE mc_call_leads SET last_at=now(), last_outcome='apo', attempts=attempts+1, next_at=NULL, next_why=NULL, done=true, locked_by=NULL, hearing=$2 WHERE id=$1`, [lead.id, hearing]);
      console.log(`[mccall] 代理のアポ：${lead.company} ${dayText(at)} 獲得 ${setter} FS ${fs.email}（記録 ${log.id}・${me(req)}）`);
      // 案内メール・予定・知らせは取った人の名前で動かす（電話のアポと同じ）。SF の立ち上げは30分後（すぐ要るときはアポイントの「立ち上げる」）
      const fake = { user: setter, headers: {} };
      let apo = null;
      try { apo = await afterApo(fake, log.id, { fsEmail: fs.email }); } catch (e) { console.error("[mccall] 代理のアポのあとの流れ", log.id, e.message); apo = { warn: [`担当 FS・予定・知らせの途中で止まりました（${String(e.message).slice(0, 120)}）`] }; }
      launchLater(log.id);
      sfWrite(fake, log.id).catch(() => {});
      res.json({ ok: true, logId: log.id, apo });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));

  // 架電者が使う：URL だけ作る（ほかのメールやチャットに貼って送るとき）。予約されたときの扱いは送ったときと同じ
  app.post("/api/mccall/leads/:id/book-link", guard(async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); const { lead } = await leadFor(req, id);
      if (await bookBanned(lead)) return res.status(403).json({ error: `「${lead.company}」はアプローチ禁止のため、日程調整の URL は作れません` });
      if (!pubBase()) return res.status(500).json({ error: "サーバーの公開 URL（PUBLIC_URL）が設定されていないので、URL を作れません。管理者に伝えてください" });
      const only = await bookFsOf((req.body || {}).fs);
      const slug = newBookSlug();
      await P().query(`INSERT INTO mc_book_links (slug, lead_id, sender, fs) VALUES ($1,$2,$3,$4)`, [slug, id, me(req), only || null]);
      res.json({ ok: true, url: bookUrl(slug) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  }));

  // 人ごとの日程調整 URL（server/mcbookme.js）。同じ道を使うので、下の会社ごとの処理より先に置く（人ごとの URL でなければ下へ渡る）
  registerMcBookMe(app, { P, ensure, guard, isAdmin, me, listMembers, nameMap, senderOf, roomOf, busyOf, offDays: bookOffDays, pubBase, isMail, dayText, googleConnected, createCalendarEvent, notifyPerson, gmailSend, mailErrText });
  // お客様が開くページ（ログイン不要。index.js のログインの例外に /mb/ と /api/mccall/pub/book/ を入れている）
  app.get("/mb/:slug", (req, res) => { res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }); res.sendFile(BOOK_PAGE); });
  const BOOK_GONE = "この URL は使えません。お手数ですが、メールの送り主にご連絡ください";
  app.get("/api/mccall/pub/book/:slug", async (req, res) => {
    try {
      await ensure();
      const b = await bookLink(String(req.params.slug || ""));
      if (!b) return res.status(404).json({ error: BOOK_GONE });
      const s = await senderOf({ user: b.sender }).catch(() => ({ nanori: "株式会社ネオキャリア" }));
      const base = { ok: true, company: b.lead_company || "", person: realName(b.lead_person) || "", from: s.nanori, minutes: BOOK_MIN };
      if (b.booked_at) return res.json({ ...base, booked: b.apo_at });
      if (bookExpired(b)) return res.json({ ...base, expired: true });
      // 開いた記録。最初に開かれたときだけ送った人に知らせる（電話をかけ直すきっかけにする。何度も鳴らさない）
      const first = (await P().query(`UPDATE mc_book_links SET open_n=open_n+1, opened_at=COALESCE(opened_at, now()) WHERE id=$1 RETURNING (open_n=1) AS first`, [b.id])).rows[0];
      if (first && first.first) notifyPerson(b.sender, `👀 *日程調整の URL が開かれました（MOCHICALL）*\n　${b.lead_company || ""}\n予約が入ったら、またお知らせします。`).catch(() => {});
      const r = await bookDays(b.sender, b.fs || "");
      if (!r.days.length) console.warn(`[mccall] 日程調整のページに出せる枠がありません（${b.lead_company}）：${r.why}`);
      res.json({ ...base, days: r.days });
    } catch (e) {
      console.error("[mccall] 日程調整のページ", e.message);
      res.status(500).json({ error: "いま空いている時間を読み込めませんでした。少し時間をおいて、もう一度お開きください" });
    }
  });
  app.post("/api/mccall/pub/book/:slug", async (req, res) => {
    let b = null, held = false;
    const release = () => (held ? P().query(`UPDATE mc_book_links SET booked_at=NULL, apo_at=NULL, guest=NULL WHERE id=$1 AND log_id IS NULL`, [b.id]).catch(() => {}) : null);
    try {
      await ensure();
      b = await bookLink(String(req.params.slug || ""));
      if (!b) return res.status(404).json({ error: BOOK_GONE });
      if (b.booked_at) return res.status(409).json({ error: "この URL からは、すでにご予約をいただいています", booked: b.apo_at });
      if (bookExpired(b)) return res.status(410).json({ error: "この URL の使える期間が過ぎました。お手数ですが、メールの送り主にご連絡ください" });
      const q0 = req.body || {}; const at = new Date(String(q0.at || ""));
      const name = clip(q0.name, 40), email = clip(q0.email, 120).toLowerCase(), note = clip(q0.note, 500);
      if (isNaN(at) || !(await bookSlotOk(at.getTime()))) return res.status(400).json({ error: "時間をお選びください" });
      if (!name) return res.status(400).json({ error: "お名前を入れてください" });
      if (!isMail(email)) return res.status(400).json({ error: "メールアドレスの形をご確認ください" });
      // 先にこの URL を押さえる（ボタンの2回押し・同時の予約で、アポを二重に作らないため）
      held = !!(await P().query(`UPDATE mc_book_links SET booked_at=now(), apo_at=$2, guest=$3 WHERE id=$1 AND booked_at IS NULL RETURNING id`, [b.id, at.toISOString(), { name, email, note }])).rows[0];
      if (!held) return res.status(409).json({ error: "この URL からは、すでにご予約をいただいています" });
      // その時間に空いている FS がいるか、カレンダーを読み直して確かめる（ページを開いてから埋まることがあるため）
      const closers = (await mcClosers()).filter((c) => !b.fs || c.email === b.fs); const end = new Date(at.getTime() + BOOK_MIN * 60e3);
      const busy = closers.length ? await busyOf({ user: b.sender }, closers, at.toISOString(), end.toISOString()).catch(() => null) : null;
      if (!busy || !freeAt(busy, closers, at.getTime(), BOOK_MIN).length) {
        await release(); bookBusyMemo.at = 0;
        return res.status(409).json({ error: "その時間は、ちょうど埋まってしまいました。お手数ですが、別の時間をお選びください" });
      }
      const lead = (await P().query(`SELECT * FROM mc_call_leads WHERE id=$1`, [b.lead_id])).rows[0];
      if (!lead || (await bookBanned(lead))) {
        await release(); console.warn(`[mccall] 日程調整の予約を止めた（リードが無い・アプローチ禁止）：${b.lead_company}`);
        return res.status(409).json({ error: "恐れ入りますが、この URL からはご予約いただけません。お手数ですが、メールの送り主にご連絡ください" });
      }
      // 電話などで、もう先の日のアポが入っていれば二重にしない（送った人に知らせて、人が調整する）
      const dup = (await P().query(`SELECT apo_at FROM mc_call_logs WHERE lead_id=$1 AND outcome='apo' AND NOT undone AND apo_at > now() ORDER BY apo_at LIMIT 1`, [lead.id])).rows[0];
      if (dup) {
        await release();
        notifyPerson(b.sender, `⚠️ *日程調整の URL から予約しようとされましたが、止めました（MOCHICALL）*\n　${lead.company || ""}\nもう ${dayText(dup.apo_at)} のアポが入っているためです。お客様（${name}様・${email}）が選んだのは ${dayText(at)} です。ご連絡して調整してください。`).catch(() => {});
        return res.status(409).json({ error: "すでに商談のご予定をいただいております。担当より改めてご連絡いたします" });
      }
      // 送った人のアポとして記録する（電話の記録と同じ表。via='mail' で、メールからの予約だと分かるようにする）
      const prev = { next_at: lead.next_at, next_why: lead.next_why, last_at: lead.last_at, last_outcome: lead.last_outcome, attempts: lead.attempts, done: lead.done, gate: lead.gate, hearing: lead.hearing, miss_streak: lead.miss_streak || 0, parked_at: lead.parked_at || null };
      const memo = [`日程調整メールから、お客様が予約しました（${name}様・${email}）`, note ? `お客様から：${note}` : ""].filter(Boolean).join("\n");
      const log = (await P().query(`INSERT INTO mc_call_logs (lead_id, list_id, caller, phone, reach, outcome, memo, apo_at, cross_from, prev, product, via)
        VALUES ($1,$2,$3,$4,'person','apo',$5,$6,$7,$8,(SELECT COALESCE(product,'mochica') FROM mc_call_lists WHERE id=$2),'mail') RETURNING id`,
        [lead.id, lead.list_id, b.sender, clip(lead.phone, 40), memo, at.toISOString(), lead.cross_from, prev])).rows[0];
      await P().query(`UPDATE mc_book_links SET log_id=$2 WHERE id=$1`, [b.id, log.id]);
      await P().query(`UPDATE mc_call_leads SET last_at=now(), last_outcome='apo', attempts=attempts+1, next_at=NULL, next_why=NULL, done=true, locked_by=NULL,
        hearing=CASE WHEN COALESCE(hearing->>'mail','')='' THEN COALESCE(hearing,'{}'::jsonb) || jsonb_build_object('mail', $2::text) ELSE hearing END WHERE id=$1`, [lead.id, email]);
      console.log(`[mccall] 日程調整メールから予約：${lead.company} ${dayText(at)} 送った人 ${b.sender}`);
      res.json({ ok: true, at: at.toISOString(), minutes: BOOK_MIN });
      // ここからはお客様を待たせない。担当 FS・予定・知らせ（電話のアポと同じ）→ 送った人への知らせ → SF
      const fake = { user: b.sender, headers: {} };
      let apo = null;
      try { apo = await afterApo(fake, log.id); } catch (e) { console.error("[mccall] 日程調整のアポのあとの流れ", log.id, e.message); apo = { warn: [`担当 FS・予定・知らせの途中で止まりました（${String(e.message).slice(0, 120)}）。管理者に伝えてください`] }; }
      launchLater(log.id);
      sfWrite(fake, log.id).catch(() => {});
      const person = realName(lead.person);
      await notifyPerson(b.sender, [
        "📅 *日程調整メールから予約が入りました（MOCHICALL）*", `　${lead.company || ""}${person ? `／${person}様` : ""}`,
        `🕐 ${dayText(at)}〜${hhmm(end)}`, `お客様：${name}様（${email}）`, note ? `お客様から：${note}` : "",
        apo && apo.fs ? `担当 FS：${apo.fs.name}${apo.fs.team ? `（${apo.fs.team}）` : ""}${apo.fs.other ? "・他チーム" : ""}` : "担当 FS：未定",
        ...((apo && apo.warn) || []).map((w) => `⚠️ ${w}`),
        "あなたのアポとして記録しました。お客様へのオンライン会議のご案内は、まだ届いていません。FS と相談して送ってください。",
      ].filter(Boolean).join("\n")).catch(() => {});
    } catch (e) {
      console.error("[mccall] 日程調整の予約", e.message);
      if (!res.headersSent) { await release(); res.status(500).json({ error: "いまご予約できませんでした。少し時間をおいて、もう一度お試しください" }); }
    }
  });
  // ===== アポのあと SF の商談を自動で立ち上げる（2026-11-26 福井さん「アポとったら自動で商談立ち上げるようにして」）=====
  //   記録から30分たってから立ち上げる。SF はコンバートを取り消せないので、記録の間違いに気づいて取り消せる時間をおく
  //   （本人が取り消せるのは15分以内なので、それより長く）。取り消したアポ・SF ですでにコンバート済みのリードは立ち上げない。
  //   決まり（福井さん）：商談の所有者は担当の FS。主キャンペーンソースは、インターン生（名簿 MCDASH_ROSTER.is の8名）が取ったら
  //   「インターンアルバイト」にして、リードの「インターン」の項目でそのインターン生を選ぶ。社員（福井さん・本炭さんなど）が取ったら「BDRアウトバウンド」。
  //   コンバートの前に、kincall と同じく空なら入れる：アポ獲得日（記録した日）・初回訪問予定日などの商談日（アポの日）・FS への案件パス情報（ヒアリング）。
  //   コンバートのあと、商談の「初回商談対応者」が空なら担当 FS を入れる（空だと SS02 に上げるときに SF の入力規則で止まるため）。
  //   タイマーは記録のたびに1つ（30分後に1回だけ）。再起動で消えた分は、起動の2分後に1回だけ拾い直す（ずっと回る処理は増やさない）。
  //   AI・有料 API は使わない（SF の呼び出しだけ）。結果は mc_call_logs.sf_launch に残し、アポイントの画面に出す（黙って失敗しない）
  const LAUNCH_WAIT = 30 * 60e3;
  // この時刻より前に記録したアポは、自動では立ち上げない（昔のアポがまとめて立ち上がらないように）。画面の「立ち上げる」で1件ずつはできる
  const LAUNCH_FROM = "2026-11-26T00:00:00+09:00";
  const SRC_INTERN = "インターンアルバイト", SRC_STAFF = "BDRアウトバウンド";
  const launching = new Set();
  const jstDate = (d) => new Date(new Date(d).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  const idOnly = (v) => String(v || "").replace(/[^a-zA-Z0-9]/g, "");
  const fold = (v) => String(v || "").normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();
  // アポを取った人がインターン生か。名簿の8名なら、その人の SF の氏名も返す（リードの「インターン」の項目で選ぶため）
  async function internOf(email, name) {
    const reg = await loadPeople().catch(() => new Map());
    for (const p of MCDASH_ROSTER.is) if (rosterEmailOf(reg, "is", p.sf) === email || (name && rosterHit(name, [p]))) return { p, name: p.sf };
    if (await isMcIntern(email).catch(() => false)) return { p: null, name };
    return null;
  }
  // 主キャンペーンソースを、決まりの値にする（キャンペーンの参照でも選択リストでも。すでに同じ値なら書かない）。
  //   kincall の ensureLeadCampaignSource は「空のときだけ」入れるが、MOCHICALL はだれが取ったかで決まる値なので、入っていても書き換える（前の値は控える）
  async function setCampaign(owner, leadId, value, dryRun) {
    const f = await findLeadField(owner, { key: "campaignSource", apis: ["Primary_Campaign_Source__c", "CampaignSource__c"], re: /主?キャンペーン(ソース|元)/ });
    if (!f) return { ok: false, reason: "リードに「主キャンペーンソース」の項目が見つかりません" };
    let put = value;
    if (f.type === "reference") {
      const obj = idOnly((f.referenceTo || [])[0] || "Campaign") || "Campaign";
      let hit = ((await sfQuery(owner, `SELECT Id, Name FROM ${obj} WHERE Name = '${soqlStr(value)}' LIMIT 1`)).records || [])[0];
      if (!hit) {
        // 名前に前後の文字が付いているとき（例：「【MOCHICA】インターンアルバイト」）。MOCHICA の名前が付いたものを先に
        const like = String(value).replace(/['\\%_]/g, "");
        const recs = (await sfQuery(owner, `SELECT Id, Name FROM ${obj} WHERE Name LIKE '%${like}%' ORDER BY CreatedDate DESC LIMIT 10`)).records || [];
        hit = recs.find((r) => /mochica/i.test(r.Name)) || recs[0];
      }
      if (!hit) return { ok: false, field: f.name, reason: `「${value}」というキャンペーンが SF にありません` };
      put = hit.Id;
    } else if (f.type === "picklist") {
      const opts = (f.picklistValues || []).filter((o) => o.active);
      const hit = opts.find((o) => o.value === value || o.label === value) || opts.find((o) => fold(o.label).includes(fold(value)) || fold(o.value).includes(fold(value)));
      if (!hit) return { ok: false, field: f.name, reason: `「${value}」は主キャンペーンソースの選択肢にありません（候補：${opts.slice(0, 8).map((o) => o.label).join("、")}）` };
      put = hit.value;
    }
    const cur = ((((await sfQuery(owner, `SELECT ${f.name} FROM Lead WHERE Id='${idOnly(leadId)}'`)).records || [])[0]) || {})[f.name];
    if (String(cur || "") === String(put)) return { ok: true, same: true, field: f.name };
    if (!dryRun) await sfUpdateRecord(owner, "Lead", leadId, { [f.name]: put });
    return { ok: true, field: f.name, old: cur || "", value };
  }
  // リードの「インターン」の項目でインターン生を選ぶ。項目の名前（API 名）が分からないので、ラベルに「インターン」が入る項目を探す
  //   （選択リスト・参照・文字のどれでも）。名前は名簿の書き方（姓名の順・異体字）をそろえて照らし合わせる
  async function setIntern(owner, leadId, who, dryRun) {
    const d = await describeObject(owner, "Lead");
    const rank = (f) => (/インターン生/.test(f.label) ? 0 : 1) + (f.type === "string" ? 2 : 0);
    const f = (d.fields || []).filter((x) => x.updateable && /インターン/.test(String(x.label || "")) && !/キャンペーン/.test(String(x.label || "")) && ["picklist", "reference", "string"].includes(x.type)).sort((a, b) => rank(a) - rank(b))[0];
    if (!f) return { ok: false, reason: "リードに「インターン」の項目が見つからないので、インターン生は SF で選んでください" };
    const forms = who.p ? rosterForms(who.p) : new Set([foldPersonName(who.name)].filter(Boolean));
    const sur = who.p ? who.p.name : "";
    const pick = (list, nameOf) => list.find((x) => forms.has(foldPersonName(nameOf(x)))) || (sur ? (() => { const h = list.filter((x) => startsWithSurname(nameOf(x), sur)); return h.length === 1 ? h[0] : null; })() : null);
    let put = "";
    if (f.type === "picklist") {
      const hit = pick((f.picklistValues || []).filter((o) => o.active), (o) => o.label || o.value);
      if (!hit) return { ok: false, field: f.name, reason: `「${f.label}」の選択肢に ${who.name}さんが見つからないので、SF で選んでください` };
      put = hit.value;
    } else if (f.type === "reference") {
      const obj = idOnly((f.referenceTo || [])[0] || "");
      const key = String(sur || who.name || "").replace(/['\\%_]/g, "").slice(0, 20);
      const recs = obj && key ? (await sfQuery(owner, `SELECT Id, Name FROM ${obj} WHERE Name LIKE '%${key}%' LIMIT 20`)).records || [] : [];
      const hit = pick(recs, (r) => r.Name);
      if (!hit) return { ok: false, field: f.name, reason: `「${f.label}」で ${who.name}さんが見つからないので、SF で選んでください` };
      put = hit.Id;
    } else put = String(who.name || "").slice(0, Math.max(1, f.length || 80));
    if (!dryRun) await sfUpdateRecord(owner, "Lead", leadId, { [f.name]: put });
    return { ok: true, field: f.name };
  }
  // 商談の「初回商談対応者」が空なら、担当 FS を入れる（ユーザーの参照・選択リスト・文字のどれでも）
  //   force：アポイント画面で担当 FS を変えたときは、入っている前の FS を書き換える（2026-11-30）
  async function setFirstFs(owner, oppId, fsName, fsUserId, force = false) {
    const d = await describeObject(owner, "Opportunity");
    const f = (d.fields || []).find((x) => x.updateable && /^初回商談対応者/.test(String(x.label || "").normalize("NFKC")));
    if (!f) return { ok: false, skipped: true };
    const cur = ((((await sfQuery(owner, `SELECT ${f.name} FROM Opportunity WHERE Id='${idOnly(oppId)}'`)).records || [])[0]) || {})[f.name];
    if (!force && cur != null && String(cur).trim() !== "") return { ok: true, already: true };
    let put = "";
    if (f.type === "reference") put = (f.referenceTo || []).includes("User") ? fsUserId : "";
    else if (f.type === "picklist") {
      const a = foldPersonName(fsName);
      const hit = (f.picklistValues || []).filter((o) => o.active).find((o) => { const b = foldPersonName(o.label || o.value); return a && b && (a === b || a.startsWith(b) || b.startsWith(a)); });
      put = hit ? hit.value : "";
    } else if (f.type === "string") put = String(fsName || "").slice(0, Math.max(1, f.length || 80));
    if (!put) return { ok: false, reason: `商談の「初回商談対応者」に ${fsName}さんを入れられませんでした。SF で選んでください` };
    await sfUpdateRecord(owner, "Opportunity", oppId, { [f.name]: put });
    return { ok: true, filled: true };
  }
  // 商談化の入力規則「会社名・電話・Webサイト・住所の都道府県・初回訪問予定日が要る」で断られないよう、
  //   SF のリードの空欄を MOCHICALL にある値で埋める（2026-11-30 福井さん「自動で埋めるように」）。入っている値は書き換えない。
  //   お金のかかる AI の調べは使わない：取り込んだ元の行・企業調査の結果・gBizINFO（国の無料の API）・メールのドメイン・電話の市外局番だけ。
  //   初回訪問予定日は、この後の ensureLeadVisitDate / ensureLeadMeetingDate がアポの日で埋める
  const FREE_MAIL = /^(gmail\.com|googlemail\.com|yahoo\.co\.jp|ymail\.ne\.jp|icloud\.com|me\.com|mac\.com|hotmail\.(com|co\.jp)|outlook\.(com|jp)|live\.(com|jp)|msn\.com|aol\.com|nifty\.com|biglobe\.ne\.jp|ocn\.ne\.jp|so-net\.ne\.jp|docomo\.ne\.jp|ezweb\.ne\.jp|au\.com|softbank\.ne\.jp|i\.softbank\.jp|ybb\.ne\.jp|excite\.co\.jp|zoho\.com|proton\.me|protonmail\.com)$/i;
  async function fillLeadBasics(owner, lead, g) {
    const id = idOnly(lead.Id);
    const cur = ((await sfQuery(owner, `SELECT Company, Phone, Website, State, City, Street, Email FROM Lead WHERE Id='${id}'`)).records || [])[0] || {};
    const empty = (v) => v == null || String(v).trim() === "";
    const d = g.data || {}, I = g.info || {}, seg = g.seg || {};
    const col = (re, ok = () => true) => { for (const [k, v] of Object.entries(d)) if (v != null && typeof v !== "object" && re.test(k) && String(v).trim() && ok(String(v).trim())) return String(v).trim(); return ""; };
    // gBizINFO は、サイトか都道府県が手元に無いときだけ1回引く（同じ名前の会社が1つに決まらなければ使わない）
    let gb; const gbiz = async () => (gb !== undefined ? gb : (gb = await gbizFor(g.company || lead.Company || "").catch(() => null) || null));
    const upd = {}, by = {};
    if (empty(cur.Company)) { const v = clip(g.company || "", 255); if (v) { upd.Company = v; by.Company = "MOCHICALL の会社名"; } }
    if (empty(cur.Phone)) {
      const v = [g.phone, I.phone, col(/電話|tel|phone/i, (x) => /\d{2,}.*\d{2,}/.test(x) && !/@/.test(x))].map((x) => clip(String(x || "").normalize("NFKC"), 40)).find((x) => x.replace(/\D/g, "").length >= 10);
      if (v) { upd.Phone = v; by.Phone = "MOCHICALL の電話番号"; }
    }
    if (empty(cur.Website)) {
      // 公式サイト：企業調査・元の行（siteOfLead）→ gBizINFO → 会社のメールのドメイン（フリーメール・うちのドメインは使わない）
      let v = siteOfLead(g), why = v ? "元の行・企業調査" : "";
      if (!v) { const u = String(((await gbiz()) || {}).company_url || "").trim(); if (webKey(u)) { v = /^https?:\/\//i.test(u) ? u : `https://${u}`; why = "gBizINFO"; } }
      if (!v) {
        const mails = [apoContact(g).email, cur.Email, I.email, col(/mail|メール/i, (x) => MAIL_RE.test(x))].map((x) => String(x || "").trim().toLowerCase()).filter((x) => MAIL_RE.test(x));
        const dom = mails.map((m) => m.split("@")[1]).find((h) => h && !FREE_MAIL.test(h) && webKey(h));
        if (dom) { v = `https://${dom}`; why = "メールのドメイン"; }
      }
      if (v) { upd.Website = clip(v, 255); by.Website = why; }
    }
    if (empty(cur.State)) {
      // 都道府県：住所（元の行・企業調査・SF の住所）→ gBizINFO の所在地 → 固定電話の市外局番
      const addr = col(/^(companyAddress|address|住所|所在地|本社所在地|会社住所|prefecture|都道府県)$/i);
      let v = prefFromAddress(addr) || prefFromAddress(g.rloc) || prefFromAddress(`${cur.Street || ""}${cur.City || ""}`) || (seg.prefBy === "住所" ? seg.pref || "" : ""), why = v ? "住所" : "";
      if (!v) { v = prefFromAddress(((await gbiz()) || {}).location || ""); why = v ? "gBizINFO の所在地" : ""; }
      if (!v) { v = prefFromPhone(upd.Phone || cur.Phone || g.phone) || seg.pref || ""; why = v ? "電話の市外局番" : ""; }
      if (v) { upd.State = v; by.State = why; }
    }
    const LABEL = { Company: "会社名", Phone: "電話", Website: "Webサイト", State: "都道府県" };
    if (Object.keys(upd).length) {
      try { await sfUpdateRecord(owner, "Lead", id, upd); }
      catch (e) {
        // 都道府県が選択リストで断られたときは、ほかの項目だけ入れ直す（全部を入れそこねないように）
        if (!upd.State) throw e;
        delete upd.State; delete by.State;
        if (Object.keys(upd).length) await sfUpdateRecord(owner, "Lead", id, upd);
      }
      console.log(`[mccall] SF のリード ${id} の空欄を埋めた：${Object.keys(upd).map((k) => `${LABEL[k]}=${upd[k]}（${by[k]}）`).join("・")}`);
    }
    const missing = Object.keys(LABEL).filter((k) => empty(cur[k]) && !upd[k]).map((k) => LABEL[k]);
    return missing.length ? { ok: false, reason: `${missing.join("・")}が MOCHICALL にも無く、入れられませんでした。SF のリードに入れてから「立ち上げる」を押してください` } : { ok: true, filled: Object.keys(upd) };
  }
  // 立ち上げの前に、リードの姓名をアポで確かめた採用担当者に直す（2026-11-30 福井さん「アポとった人が取引先責任者に入ってほしい。リードの名前を修正して、SF 立ち上げる」）。
  //   コンバートでは、リードの姓名・メールがそのまま取引先責任者になる。リードの名前が受付の人や元のデータの古い担当者のままだと、
  //   取引先責任者もその人になってしまうため。メールはヒアリングで本人に聞いた値があるときだけ直す（元のデータのメールは確かでないため）
  async function fixLeadName(owner, lead, g) {
    const id = idOnly(lead.Id);
    const { person } = apoContact(g);
    const nm = person && !isPlaceholderName(person, g.company) ? splitName(person) : null;
    const h = { ...((g && g.lead_hearing) || {}), ...((g && g.hearing) || {}) };
    const mail = String(h.mail || "").normalize("NFKC").trim();
    if (!nm && !MAIL_RE.test(mail)) return { ok: true, skipped: true };
    const cur = ((await sfQuery(owner, `SELECT LastName, FirstName, Email FROM Lead WHERE Id='${id}'`)).records || [])[0] || {};
    const nu = leadNameUpd(cur, nm);   // SF の名前とヒアリングの名前が違うときだけ（姓だけ聞けて姓が同じなら、SF の下の名前を残す）
    const upd = { ...(nu || {}) };
    if (MAIL_RE.test(mail) && String(cur.Email || "").trim().toLowerCase() !== mail.toLowerCase()) upd.Email = clip(mail, 80);
    if (!Object.keys(upd).length) return { ok: true, skipped: true };
    const was = `${cur.LastName || ""} ${cur.FirstName || ""}`.trim();
    try { await sfUpdateRecord(owner, "Lead", id, upd); }
    catch (e) {
      // 名前とメールを一緒に書いて断られたら（メールが SF の別の人と重なって重複ルールに止められる、など）、名前だけで書き直す。
      //   メールのせいで名前まで古いままになり、取引先責任者が SF に入っていた前の担当者でできてしまうのを防ぐため（2026-12-01 福井さん）
      if (!nu || !upd.Email) throw e;
      await sfUpdateRecord(owner, "Lead", id, nu);
      console.log(`[mccall] 立ち上げの前にリード ${id} の担当者名だけ直した（メールは断られた）：${was} → ${nu.LastName} ${nu.FirstName}`);
      return { ok: false, reason: `担当者名は ${was || "（空）"} → ${`${nu.LastName} ${nu.FirstName}`.trim()} に直しましたが、メール（${upd.Email}）は書けませんでした（${sfWhy(e)}）`, fixed: ["LastName", "FirstName"] };
    }
    console.log(`[mccall] 立ち上げの前にリード ${id} の担当者を直した：${nu ? `${was} → ${nu.LastName} ${nu.FirstName}` : ""}${upd.Email ? ` メール → ${upd.Email}` : ""}`);
    return { ok: true, fixed: Object.keys(upd) };
  }
  // コンバートでできた取引先責任者の名前を、ヒアリングで確かめた採用担当者に合わせる（2026-12-01 福井さん「ヒヤリングで SF の情報との相違があった場合は
  //   採用担当者名を変更して立ち上げて」）。立ち上げ前にリードの名前を直せなかったとき（SF に断られた等）でも、取引先責任者が前の担当者の名前で残らないように。
  //   SF に前からあった取引先責任者に付けたとき（重複で既存の人に付けた）は、別の人の記録を書き換えてしまうかもしれないので直さず、FS に確かめてもらう
  async function fixContactName(owner, conId, reused, g) {
    const { person } = apoContact(g);
    const nm = person && !isPlaceholderName(person, g.company) ? splitName(person) : null;
    if (!conId || !nm) return { ok: true, skipped: true };
    const cur = ((await sfQuery(owner, `SELECT LastName, FirstName FROM Contact WHERE Id='${idOnly(conId)}'`)).records || [])[0];
    const nu = cur ? leadNameUpd(cur, nm) : null;
    if (!nu) return { ok: true, skipped: true };
    const was = `${cur.LastName || ""} ${cur.FirstName || ""}`.trim();
    if (reused) return { ok: false, reason: `SF に前からある取引先責任者（${was}）に付けました。ヒアリングの採用担当者は ${person} 様なので、SF で確かめてください` };
    await sfUpdateRecord(owner, "Contact", conId, nu);
    console.log(`[mccall] 立ち上げでできた取引先責任者 ${idOnly(conId)} の名前を直した：${was} → ${nu.LastName} ${nu.FirstName}`);
    return { ok: true, fixed: ["LastName", "FirstName"] };
  }
  // 商談の「顧客の現状」に入れるヒアリング（2026-12-01 福井さん「顧客の現状が不適切なデータで埋められている」「ヒアリングを埋めるように」
  //   「（■基本情報・■検討時期・■27卒採用状況（Must）…の）フォーマットに従って」）。書く形は mchearing.js の apoStatusText で決める。
  //   ヒアリングは、このアポで聞いたものを使う（無いときだけ会社に残っている分。hearingLines と同じ考え方で、ほかの電話の古い答えをまぜない）。
  //   担当者名・メールは apoContact（アポで本人に確かめた値を先に使う）、商談の長さは選んだ長さ（無ければ担当 FS の標準。apoMinOf）
  function apoHearingText(g, fs) {
    const h = (g && (g.hearing || g.lead_hearing)) || {};
    const { person, email } = apoContact(g);
    return apoStatusText({ h, person, email, tel: clip(h.tel || g.phone || "", 40), start: g.apo_at, mins: apoMinOf(g, fs), at: g.created_at }, NEED_CHOICES);
  }
  // 「顧客の現状」の前にヒアリングを足す（2026-11-30 福井さん「前に足す」。入っている内容は消さない。同じ文が先頭にあれば足さない。
  //   聞けた項目が1つも無ければ何も書かない）
  async function prependOppStatus(owner, oppId, text) {
    if (!text) return { ok: true, skipped: true };
    const id = idOnly(oppId);
    const cur = String((((await sfQuery(owner, `SELECT Client_Current_Status__c FROM Opportunity WHERE Id='${id}'`)).records || [])[0] || {}).Client_Current_Status__c || "");
    if (cur.startsWith(text)) return { ok: true, skipped: true };
    await sfUpdateRecord(owner, "Opportunity", id, { Client_Current_Status__c: cur.trim() ? `${text}\n\n${cur}` : text });
    return { ok: true };
  }
  // SF のエラーの文を短く（「FIELD_CUSTOM_VALIDATION_EXCEPTION: 〜」の〜の部分が、SF の入力規則で決めた日本語の理由）
  //   SOAP（XML）の応答は「'」が「&apos;」のまま来るので、記号に戻してから出す（「You&apos;re creating〜」と出ていた。2026-11-30）
  //   重複で止めたときの理由（dupStop）は、どうすればいいかまで書いてあるので切らない
  const unXml = (s) => String(s || "").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const sfWhy = (e) => { const m = unXml((e && e.message) || e || ""); if (e && e.dupStop) return m.slice(0, 500); const j = m.match(/(?:FIELD_CUSTOM_VALIDATION_EXCEPTION|REQUIRED_FIELD_MISSING|INVALID_[A-Z_]+)[:：]\s*([^\/\]"]+)/); return (j ? j[1] : m.replace(/^SF lead convert:\s*/, "")).trim().slice(0, 200); };
  // 重複ルールで止められたときのコンバート（2026-11-30 福井さん「一光電機の立ち上げが重複で止まった」）。
  //   SF の重複ルールが「ブロック」だと、重複を許す指定（allowSave）を付けても通らない。
  //   コンバートが新しい取引先・取引先責任者を作ろうとして止められるので、先に入れ先（MOCHICA の取引先と責任者）を決めてから、そこへコンバートする。
  //   ① 同じ名前の MOCHICA の取引先があれば、そこへ。責任者もメール（メールが無ければ姓）で同じ人がいれば、その人へ付ける
  //   ② 無ければ、MOCHICA の取引先と責任者をこちらで作ってから、そこへ付ける（途中で止まっても、やり直したときに ① で使い回すので増えていかない）
  //   ③ それでもだめなら、これまでどおり重複を許して作る
  //   DOC の取引先には付けない（MOCHICA の商談が DOC の取引先にぶら下がらないように。これまでと同じ）
  async function convertDup(owner, args, leadId) {
    const ld = ((await sfQuery(owner, `SELECT Company, LastName, FirstName, Email, Phone, Title, Website, Street, City, State, PostalCode FROM Lead WHERE Id='${idOnly(leadId)}'`)).records || [])[0] || {};
    const steps = [];   // どこで止められたか（全部だめだったとき、理由に添える）
    const tryConv = async (label, a) => { try { return await convertLead(owner, a); } catch (e) { if (!e.duplicate) throw e; steps.push(label); return null; } };
    const made = {};
    let accId = ((((await sfQuery(owner, `SELECT Id FROM Account WHERE Name='${soqlStr(ld.Company)}' AND RecordType.Name='Mochica' ORDER BY LastModifiedDate DESC LIMIT 1`).catch(() => ({}))).records || [])[0]) || {}).Id || "";
    if (!accId && ld.Company) {
      try {
        const rt = ((((await sfQuery(owner, `SELECT Id FROM RecordType WHERE SobjectType='Account' AND Name='Mochica' AND IsActive=true LIMIT 1`)).records || [])[0]) || {}).Id;
        if (!rt) throw new Error("MOCHICA の取引先の種類（レコードタイプ）が見つかりません");
        const r = await createAccount(owner, { Name: ld.Company, RecordTypeId: rt, Phone: ld.Phone, Website: ld.Website,
          BillingStreet: ld.Street, BillingCity: ld.City, BillingState: ld.State, BillingPostalCode: ld.PostalCode }, { allowDuplicate: true });
        accId = (r && (r.id || r.Id)) || "";
        if (accId) { made.accountId = accId; console.log(`[mccall] 重複のため、MOCHICA の取引先を先に作った：${ld.Company} ${accId}`); }
      } catch (e) { steps.push(`MOCHICA の取引先を作れない（${sfWhy(e).slice(0, 120)}）`); }
    }
    if (accId) {
      const mail = String(ld.Email || "").trim().toLowerCase();
      const cs = (await sfQuery(owner, `SELECT Id, Email, LastName FROM Contact WHERE AccountId='${idOnly(accId)}' ORDER BY LastModifiedDate DESC LIMIT 200`).catch(() => ({}))).records || [];
      // メールがあるときはメールだけで同じ人と決める（姓だけだと、同じ姓の別の人に付けてしまうため）
      const hit = mail ? cs.find((c) => String(c.Email || "").trim().toLowerCase() === mail) : (ld.LastName ? cs.find((c) => String(c.LastName || "").trim() === String(ld.LastName).trim()) : null);
      let conId = (hit && hit.Id) || "";
      if (!conId && ld.LastName) {
        try {
          const r = await createContact(owner, { accountId: accId, lastName: ld.LastName, firstName: ld.FirstName, title: ld.Title, email: ld.Email, phone: ld.Phone, allowDuplicate: true });
          conId = (r && (r.id || r.Id)) || "";
          if (conId) made.contactId = conId;
        } catch (e) { steps.push(`取引先責任者を作れない（${sfWhy(e).slice(0, 120)}）`); }
      }
      const r = await tryConv("MOCHICA の取引先へ付けても重複", { ...args, accountId: accId, ...(conId ? { contactId: conId } : {}) });
      if (r) return { ...r, made, reused: conId && !made.contactId ? conId : "" };   // reused＝SF に前からあった取引先責任者に付けた（名前を勝手に書き換えない印）
    }
    const r = await tryConv("重複を許しても重複（SF の重複ルールが「ブロック」）", { ...args, allowDuplicate: true });
    if (r) return { ...r, made };
    const err = new Error(`SF に同じ会社か担当者（${[ld.Company, ld.Email].filter(Boolean).join("・")}）がすでにあり、SF の重複ルールで止められました。DOC の取引先・取引先責任者かもしれません。SF でリードを開いて「コンバート」から既存の取引先・取引先責任者を選んで立ち上げるか、SF の管理者に重複ルールを確かめてもらってください（${steps.join("／")}）`);
    err.dupStop = true;
    throw err;
  }
  async function sfLaunch(logId, opt = {}) {
    if (launching.has(logId)) return { ok: false, reason: "いま立ち上げているところです。少し待ってから開き直してください" };
    launching.add(logId);
    try { return await sfLaunchRun(logId, opt); } finally { launching.delete(logId); }
  }
  async function sfLaunchRun(logId, { dryRun = false, by = "" } = {}) {
    const g = (await P().query(`SELECT g.id, g.caller, g.outcome, g.undone, g.apo_at, g.apo_min, g.apo_flow, g.sf_launch, g.hearing, g.gate, g.memo, g.created_at,
        c.company, c.person, c.sf_lead_id, c.hearing AS lead_hearing, c.gate AS lead_gate, c.src AS lead_src,
        c.phone, c.data, c.info, c.seg, c.research->'sources' AS sources, c.research->>'site' AS rsite, c.research->>'location' AS rloc
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [logId])).rows[0];
    if (!g || g.undone || g.outcome !== "apo") return { ok: false, skip: true, reason: "このアポの記録は見つからないか、取り消されています" };
    //   顧客リスト（CS）のアポは今のお客様との打ち合わせなので、新規の商談を立ち上げない（2026-12-01 福井さん）。知らせも送らない
    if (g.lead_src === "cust") return { ok: false, skip: true, reason: "顧客リスト（CS）のアポは SF の商談を立ち上げません（取引先に活動だけ残します）" };
    if (g.sf_launch && g.sf_launch.ok) return { ...g.sf_launch, done: true };
    const f = g.apo_flow || {};
    const auto = !by;
    // リスケ失注にしたアポは、30分後の自動の立ち上げをしない（失注にしたあとで、進んでいる商談ができてしまうため。2026-12-03）
    if (auto && f.lost) return { ok: false, skip: true, reason: "リスケ失注にしたアポなので、自動では立ち上げません" };
    const save = async (r) => {
      if (!dryRun) await P().query(`UPDATE mc_call_logs SET sf_launch=$2 WHERE id=$1`, [logId, { ...r, at: new Date().toISOString(), by: by || "auto", tries: ((g.sf_launch && g.sf_launch.tries) || 0) + 1 }]).catch(() => {});
      return r;
    };
    const ng = async (reason, extra = {}) => {
      const r = await save({ ok: false, reason, ...extra });
      // 自動で立ち上げられなかったら、担当 FS に知らせる（商談の持ち主になる人。画面の「立ち上げる」か SF で手で立ち上げられる）
      if (auto && !dryRun && f.fs && f.fs.email) notifyPerson(f.fs.email, `⚠️ *SF の商談を自動で立ち上げられませんでした（MOCHICALL）*\n　${g.company || ""}${g.apo_at ? `　${dayText(g.apo_at)}` : ""}\n理由：${reason}\nkinbot のアポイントの画面の「立ち上げる」で、もう一度試せます。SF で手で立ち上げても大丈夫です。`).catch(() => {});
      console.warn(`[mccall] SF の立ち上げ（記録 ${logId} ${g.company || ""}）できず：${reason}`);
      return r;
    };
    if (!g.sf_lead_id) return ng("SF のリードと結びついていません。リードの画面で SF のリードを結びつけてから「立ち上げる」を押してください");
    if (!f.fs || !f.fs.email) return ng("担当の FS が決まっていません。FS が決まってから「立ち上げる」を押してください");
    const warn = [];   // try の外に置く：SF に断られたとき、自動で埋められなかった項目も理由に添えるため
    try {
      const setter = String(g.caller || "").toLowerCase();
      const owner = await sfActor({ user: setter });   // アポを取った人が SF を連携していれば本人、無ければ代理のアカウント（インターン生は SF が無い）
      const lead = ((await sfQuery(owner, `SELECT Id, Company, LastName, IsConverted, ConvertedOpportunityId, ConvertedAccountId FROM Lead WHERE Id='${idOnly(g.sf_lead_id)}'`)).records || [])[0];
      if (!lead) return ng("SF のリードが見つかりません（消されたか、結びつけ先が違います）");
      // だれかが SF で先に立ち上げていたら、二重に作らない
      if (lead.IsConverted) return dryRun ? { ok: false, reason: "SF ですでにコンバート済みです" } : save({ ok: true, already: true, oppId: lead.ConvertedOpportunityId || "", accountId: lead.ConvertedAccountId || "", note: "SF ですでに立ち上げ済みでした" });
      const fsUserId = await sfUserIdByEmail(owner, f.fs.email).catch(() => "");
      if (!fsUserId) return ng(`担当 FS（${f.fs.name}さん）の SF のユーザーが見つかりません`);
      const setterName = (await nameMap().catch(() => new Map())).get(setter) || setter;
      const intern = await internOf(setter, setterName);
      const src = intern ? SRC_INTERN : SRC_STAFF;
      // 商談名の担当者も、アポのヒアリングで確かめた名前を先に使う（apoContact。リードの古い担当者名で商談ができていた）
      const person = apoContact(g).person || clip(lead.LastName || "", 40).replace(/\s*様$/, "");
      const oppName = `${g.company || lead.Company || "会社名なし"}_${person || "ご担当者"}`.slice(0, 120);
      const c1 = await setCampaign(owner, lead.Id, src, dryRun);
      if (!c1.ok) return ng(c1.reason, { src });
      if (intern) { const c2 = await setIntern(owner, lead.Id, intern, dryRun); if (!c2.ok) warn.push(c2.reason); }
      const plan = { src, intern: intern ? intern.name : "", fs: f.fs.name, oppName };
      if (dryRun) return { ok: true, dryRun: true, ...plan, warn };
      // コンバートで必須になっている項目を、空なら入れる（kincall の tryAutoLaunch と同じ）。入れられなくても、コンバートは試す（SF が理由を返す）
      const fill = async (label, fn) => { try { const r = await fn(); if (r && r.ok === false && r.reason && !r.skipped) warn.push(`${label}：${r.reason}`); } catch (e) { warn.push(`${label}：${sfWhy(e)}`); } };
      await fill("リードの基本の項目", () => fillLeadBasics(owner, lead, g));
      await fill("リードの担当者名", () => fixLeadName(owner, lead, g));   // コンバートで、この姓名・メールが取引先責任者になる
      await fill("アポ獲得日", () => ensureLeadApoDate(owner, lead.Id, jstDate(g.created_at)));
      if (g.apo_at) { await fill("初回訪問予定日", () => ensureLeadVisitDate(owner, lead.Id, jstDate(g.apo_at))); await fill("商談日", () => ensureLeadMeetingDate(owner, lead.Id, jstDate(g.apo_at))); }
      const hear = hearingLines(g.hearing || g.lead_hearing);
      await fill("FS への案件パス情報", () => ensureLeadFsNote(owner, lead.Id, clip([`MOCHICALL でアポ獲得（${setterName}）`, ...hear, g.memo ? `メモ：${g.memo}` : ""].filter(Boolean).join("\n"), 250)));
      // ここから先は取り消せない
      const sts = await convertedLeadStatuses(owner).catch(() => []);
      const st = sts.find((s) => /コンバート/.test(s.label)) || sts[0] || {};
      const args = { leadId: lead.Id, convertedStatus: st.value || "", opportunityName: oppName, ownerId: fsUserId };
      let conv;
      try { conv = await convertLead(owner, args); }
      catch (e) {
        if (!e.duplicate) throw e;
        conv = await convertDup(owner, args, lead.Id);   // 重複ルールで止められたら、MOCHICA の取引先・責任者を決めてからそこへ付ける
      }
      // 「立ち上げた」と言う前に、SF に商談ができたかをリードから確かめる（商談の番号が返らないことがあるため）
      const after = ((await sfQuery(owner, `SELECT ConvertedOpportunityId, ConvertedAccountId, ConvertedContactId FROM Lead WHERE Id='${idOnly(lead.Id)}'`)).records || [])[0] || {};
      const oppId = after.ConvertedOpportunityId || (conv && conv.opportunityId) || "";
      const opp = oppId ? ((await sfQuery(owner, `SELECT Id, Name, StageName, Owner.Name FROM Opportunity WHERE Id='${idOnly(oppId)}'`)).records || [])[0] : null;
      if (!opp) return ng("リードはコンバートされましたが、商談が見つかりません。SF で取引先を確かめてください", { converted: true, accountId: after.ConvertedAccountId || "" });
      // 重複のためにこちらで先に作った取引先・責任者は、作った人（代理のアカウントのこともある）が持ち主になっている。
      //   ふつうのコンバートと同じく担当 FS を持ち主にする（作るときに FS にすると、作った人が触れなくなりコンバートできないことがあるため、あとで変える）
      const made = (conv && conv.made) || {};
      if (made.accountId) await fill("取引先の所有者", () => sfUpdateRecord(owner, "Account", made.accountId, { OwnerId: fsUserId }));
      if (made.contactId) await fill("取引先責任者の所有者", () => sfUpdateRecord(owner, "Contact", made.contactId, { OwnerId: fsUserId }));
      await fill("取引先責任者の名前", () => fixContactName(owner, after.ConvertedContactId || (conv && conv.contactId) || "", !!(conv && conv.reused), g));
      await fill("初回商談対応者", () => setFirstFs(owner, opp.Id, f.fs.name, fsUserId));
      await fill("顧客の現状", () => prependOppStatus(owner, opp.Id, apoHearingText(g, f.fs)));
      const inst = String((conv && conv.instanceUrl) || "").replace(/\/+$/, "");
      const url = inst ? `${inst}/lightning/r/Opportunity/${opp.Id}/view` : "";
      const r = await save({ ok: true, oppId: opp.Id, oppName: opp.Name || oppName, stage: opp.StageName || "", accountId: after.ConvertedAccountId || "", url, ...plan, warn });
      console.log(`[mccall] SF の商談を立ち上げた：記録 ${logId} ${opp.Name} ${opp.StageName || ""} 所有者 ${f.fs.name} 主キャンペーンソース ${src}${warn.length ? ` 注意 ${warn.join("／")}` : ""}`);
      notifyPerson(f.fs.email, [`🚀 *SF の商談を立ち上げました（MOCHICALL）*`, `　${opp.Name || oppName}`, `　${opp.StageName || ""}・所有者 ${f.fs.name}`,
        `🙋 アポ獲得：${setterName}（主キャンペーンソース：${src}）`, warn.length ? `⚠️ SF で確かめてください：${warn.join("／")}` : "", url].filter(Boolean).join("\n")).catch(() => {});
      return r;
    } catch (e) { return ng((sfWhy(e) || "SF の立ち上げの途中で止まりました") + (warn.length ? `（自動で埋められなかったもの：${warn.join("／")}）` : "")); }
  }
  // 記録から30分後に1回だけ立ち上げる（その時に取り消されていれば sfLaunchRun が止める）
  function launchLater(logId, ms = LAUNCH_WAIT) {
    const t = setTimeout(() => { sfLaunch(logId).catch((e) => console.error("[mccall] SF の立ち上げ", logId, e.message)); }, Math.max(1000, ms));
    if (t.unref) t.unref();
  }
  // 2026-12-01 10時〜の不具合（FS への知らせを作るところで落ちていた）で、アポのあとの流れが途中で止まったアポを、起動のときに1回だけやり直す。
  //   apo_flow が無い＝途中で止まった印（やり直したら入るので、次の起動では拾わない）。商談の日が過ぎたもの・起動のあとに取ったもの
  //   （いま流れている最中）は触らない。止まったせいで「担当の FS が決まっていません」で止まった SF の立ち上げも、FS が決まってからやり直す
  const BOOT_AT = new Date();
  async function fixStoppedApos() {
    const rows = (await P().query(`SELECT id, caller, sf_launch FROM mc_call_logs WHERE outcome='apo' AND NOT undone AND apo_flow IS NULL
      AND created_at >= '2026-12-01T01:00:00Z'::timestamptz AND created_at < $1 AND apo_at > now() ORDER BY created_at`, [BOOT_AT])).rows;
    let n = 0;
    for (const r of rows) {
      try {
        const out = await afterApo({ user: String(r.caller || "").toLowerCase(), headers: {} }, r.id, { fix: true });
        if (out) n++;
        if (out && out.fs && r.sf_launch && !r.sf_launch.ok) launchLater(r.id, 5000 * n);
      } catch (e) {
        console.error("[mccall] 止まったアポのやり直し", r.id, e.message);
        // 落ちても印を残す（起動のたびに同じアポで FS に知らせが何度も飛ばないように）
        await P().query(`UPDATE mc_call_logs SET apo_flow=$2 WHERE id=$1 AND apo_flow IS NULL`, [r.id, { at: new Date().toISOString(), fixed: true, fixErr: String(e.message).slice(0, 160), warn: [] }]).catch(() => {});
      }
    }
    if (rows.length) console.log(`[mccall] 止まっていたアポのあとの流れをやり直しました：${n}/${rows.length}件`);
  }
  // 2026-12-08 福井さん「すでにとったものもすべて変更」：予定名の頭を【初回】→【新/ヒ】に変えたので、これまでに作った予定も書き換える。
  //   kinbot が作った予定（apo_flow に残した IS・FS の予定の番号）だけを見て、いまの名前が「【初回】」で始まるものだけ直す。
  //   【初回/過去失注】など種別が入っているものや、手で別の名前にしたものは触らない。先方・ゲストには通知しない（patchCalendarEvent は sendUpdates=none）。
  //   直したアポには apo_flow.retitled を残し、次の起動では見ない（force なら残っていても見直す）。1件ずつ間をあけて Google を叩きすぎない
  let retitling = false;
  async function retitleApoEvents({ force = false } = {}) {
    if (retitling) return { running: true };
    retitling = true;
    const out = { logs: 0, events: 0, changed: 0, skipped: 0, gone: 0, errors: [] };
    try {
      const rows = (await P().query(`SELECT id, apo_flow FROM mc_call_logs WHERE outcome='apo' AND NOT undone AND apo_flow IS NOT NULL
        ${force ? "" : "AND NOT (apo_flow ? 'retitled')"} ORDER BY id`)).rows;
      for (const r of rows) {
        const evs = ["isEv", "fsEv"].map((k) => r.apo_flow[k]).filter((e) => e && e.ok && e.id && e.owner);
        if (!evs.length) continue;
        out.logs++;
        let bad = 0;
        for (const e of evs) {
          out.events++;
          try {
            const cur = await getCalendarEventState(e.owner, e.id, e.cal || "primary");
            if (!cur || cur.status === "cancelled") { out.gone++; continue; }
            if (!/^\s*【初回】/.test(cur.title)) { out.skipped++; continue; }
            await patchCalendarEvent(e.owner, e.id, { summary: cur.title.replace(/^\s*【初回】/, "【新/ヒ】") }, e.cal || "primary");
            out.changed++;
          } catch (err) { bad++; if (out.errors.length < 20) out.errors.push(`${r.id}（${e.owner}）：${String(err.message || err).slice(0, 80)}`); }
          await new Promise((ok) => setTimeout(ok, 250));
        }
        // 読めなかった予定（Google 連携が切れた人など）があるアポには印を付けない（連携し直したあとの再実行で拾えるように）
        if (!bad) await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(apo_flow, '{retitled}', 'true'::jsonb) WHERE id=$1`, [r.id]).catch(() => {});
      }
      console.log(`[mccall] アポの予定名を【新/ヒ】に直しました：${out.changed}件（予定${out.events}件・すでに別の名前${out.skipped}件・予定なし${out.gone}件・失敗${out.errors.length}件）`);
    } finally { retitling = false; }
    return out;
  }
  // 管理者が手で回す（起動のときの自動で読めなかった予定を、連携し直したあとに拾い直す用）。force=1 で、印があるアポも見直す
  app.post("/api/mccall/apo-retitle", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "予定名の一括変更は管理者だけができます" });
    res.json({ ok: true, ...(await retitleApoEvents({ force: !!(req.body && req.body.force) })) });
  }));
  // 再起動（デプロイ）でタイマーが消えた分を、起動の2分後に1回だけ拾い直す。古いアポ（LAUNCH_FROM より前・7日より前）は拾わない
  //   その前に止まったアポをやり直す（担当 FS が決まっていないと立ち上げが止まるため、先に FS を決める）
  setTimeout(async () => {
    try {
      await ensure();
      await fixStoppedApos().catch((e) => console.error("[mccall] 止まったアポのやり直しを読めませんでした", e.message));
      retitleApoEvents().catch((e) => console.error("[mccall] アポの予定名の書き換えを読めませんでした", e.message));   // 待たずに裏で回す（SF の立ち上げ待ちを遅らせない）
      const rows = (await P().query(`SELECT id, created_at FROM mc_call_logs WHERE outcome='apo' AND NOT undone AND sf_launch IS NULL
        AND created_at >= $1::timestamptz AND created_at >= now() - interval '7 days' ORDER BY created_at`, [LAUNCH_FROM])).rows;
      rows.forEach((r, i) => launchLater(r.id, new Date(r.created_at).getTime() + LAUNCH_WAIT - Date.now() + i * 5000));   // 同時に SF を叩かないよう5秒ずつずらす
      if (rows.length) console.log(`[mccall] SF の立ち上げ待ちのアポ：${rows.length}件`);
    } catch (e) { console.error("[mccall] SF の立ち上げ待ちを読めませんでした", e.message); }
  }, 120e3).unref?.();
  // 画面の「立ち上げる」（自動で立ち上げられなかった・自動の対象より前のアポ）。押せるのは、アポを取った本人・担当の FS・管理者だけ。
  //   dryRun なら、何を入れるか（主キャンペーンソース・インターン生・所有者・商談名）だけを返し、SF には書かない
  app.post("/api/mccall/logs/:id/sf-launch", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const g = (await P().query(`SELECT caller, apo_flow, outcome, undone FROM mc_call_logs WHERE id=$1`, [id])).rows[0];
    if (!g || g.undone || g.outcome !== "apo") return res.status(404).json({ error: "このアポの記録は見つからないか、取り消されています" });
    const u = me(req);
    if (!(String(g.caller || "").toLowerCase() === u || (g.apo_flow && g.apo_flow.fs && g.apo_flow.fs.email === u) || isAdmin(req))) return res.status(403).json({ error: "立ち上げられるのは、アポを取った本人・担当の FS・管理者だけです" });
    const r = await sfLaunch(id, { dryRun: !!(req.body && req.body.dryRun), by: u });
    res.json(r);
  }));
  // ===== アポの予定をあとから直す（2026-11-26 福井さん「アポとった後のカレンダーをあとから編集できるようにしたい」）=====
  //   afterApo で作った IS と FS の予定は別々の予定なので、カレンダーで片方だけ直すと中身がずれる。
  //   kinbot から直したときは、apo_flow に残した予定の番号を使って両方を同じ中身に書き換える（ほかの予定には触らない）。
  //   直せるのは、アポを取った本人・担当の FS・管理者だけ。先方（お客様）には何も送らない（sendUpdates=none）
  const APO_MARK = "kinbotが自動作成した商談予定です";
  // カレンダーの本文は、カレンダーの画面で直されると HTML（改行が <br>・リンクが <a>）になる。編集の窓には文字だけで出す
  const calText = (s) => String(s || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
  async function apoEvLoad(req, id) {
    const g = (await P().query(`SELECT * FROM mc_call_logs WHERE id=$1`, [id])).rows[0];
    if (!g || g.undone || g.outcome !== "apo") return { status: 404, error: "このアポの記録は見つからないか、取り消されています" };
    const f = g.apo_flow || {};
    const evs = ["isEv", "fsEv"].map((k) => f[k] && f[k].ok && f[k].id ? { k, ...f[k] } : null).filter(Boolean);
    if (!evs.length) return { status: 404, error: "このアポには kinbot が作った予定がありません（予定を作れなかったアポです）。カレンダーで直接直してください" };
    const u = me(req);
    if (!(String(g.caller || "").toLowerCase() === u || (f.fs && f.fs.email === u) || isAdmin(req))) return { status: 403, error: "このアポの予定を直せるのは、アポを取った本人・担当の FS・管理者だけです" };
    return { g, f, evs };
  }
  // MOCHICALL で取ったアポの一覧（サイドバーの「アポイント」）（2026-11-26 福井さん「MOCHICALL でアポとった企業をアポイントに表示」）。
  //   取り消した記録は出さない。管理者は全員分、ほかの人は自分が取ったアポと、自分が担当 FS のアポだけ（架電の数字の見え方＝/api/mccall/report と同じ考え方）。
  //   商談の日が「今日より前の days 日」から先のものを出す（古いものまで全部読むと重くなるため。上限 1年）
  // 先方への案内メールを送ったか（2026-11-30 福井さん「案内メールの送信有無をアポイントのサイドバーから見れるように」）。
  //   ふつうは取った人の Gmail から送ってある（apo_flow.mail.sent）。送れなかったときは取った人の Gmail に下書き（12/3 より前は FS の Gmail）。下書きのある Gmail は mail.owner。
  //   Gmail は下書きを送るとその下書きが消えるので、下書きが残っていれば「まだ送っていない」。
  //   消えていたら、送ったメールに先方あての物があるかで「送った」「送らずに消した」を分ける。
  //   送った・消したと分かったら apo_flow.mail に残して、次からは Gmail を見に行かない（見に行くのは下書きが残っているものだけ）。
  //   終わってから 7 日を過ぎたアポは、もう送らないので見に行かない。同じ画面を何度開いても見に行きすぎないよう、結果は 3 分だけ覚える。
  //   名前は apoMailSeen（上の apoMailState はやり直しのときに FS の Gmail を探す別の関数。同じ名前にすると後ろの定義で上書きされる）
  const apoMailMemo = new Map();
  async function apoMailSeen(g, names = new Map()) {
    const f = g.apo_flow || {}, m = f.mail;
    if (!m) return null; // 案内メールの下書きを作るようになる前のアポ
    // 人が「手で対応済み」にしたもの（2026-12-03）。Gmail は見に行かない
    if (m.manual) return { state: "manual", at: m.manual.at || "", by: m.manual.byName || "", to: m.to || "" };
    // 送れなかった理由を先に（下書きの理由は送れない理由と同じことが多い）。下書きも作れなかったときは、その理由も並べる
    if (!m.ok) return { state: "ng", reason: [m.sendErr && `自動で送れなかった理由：${mailErrText(m.sendErr)}`, m.err && `下書きも作れなかった理由：${mailErrText(m.err)}`].filter(Boolean).join("／") };
    if (m.sentAt) return { state: "sent", at: m.sentAt, to: m.to || "" };
    if (m.sent) return { state: "sent", at: m.at || "", to: m.to || "" };   // 自動で送った・やり直しで送ってあると分かった
    const owner = m.owner || (Array.isArray(f.fsHist) && f.fsHist[0] && f.fsHist[0].from) || (f.fs && f.fs.email) || "";
    // 下書きのまま・消された・確かめられないときに、なぜ送られていないか（why）と、下書きがだれの Gmail にあるか（where）を添える（2026-12-10 福井さん）
    const why = apoMailWhy(m, String(g.caller || "").toLowerCase()), where = owner ? names.get(owner) || owner : "";
    if (m.gone) return { state: "gone", to: m.to || "", why, where };
    const draft = { state: "draft", to: m.to || "", why, where };
    if (!m.id || !owner || new Date(g.apo_at).getTime() < Date.now() - 7 * 86400e3) return draft;
    const hit = apoMailMemo.get(g.id); if (hit && Date.now() - hit.t < 3 * 60e3) return hit.v;
    let v = draft;
    const has = await gmailDraftExists(owner, m.id);
    if (has === null) v = { state: "unknown", to: m.to || "", why, where }; // Google 連携が切れているなど
    else if (has === false) {
      // 下書きが無い：作ったあとに先方あてに送ったメールを探す（件名は FS が直すことがあるので、宛先と時刻で見る）
      const after = Math.floor((new Date(m.at || g.created_at).getTime() - 60e3) / 1000);
      let sent = null;
      try { const t = await gmailSearchThreads(owner, `in:sent to:${m.to} after:${after}`, 1); if (t && t[0]) sent = t[0]; } catch { sent = undefined; }
      if (sent) {
        const d = new Date(sent.date); const at = isNaN(d) ? new Date().toISOString() : d.toISOString();
        v = { state: "sent", at, to: m.to || "" };
        await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(apo_flow, '{mail,sentAt}', to_jsonb($2::text)) WHERE id=$1 AND apo_flow ? 'mail'`, [g.id, at]).catch(() => {});
      } else if (sent === null) {
        v = { state: "gone", to: m.to || "", why, where };
        await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(apo_flow, '{mail,gone}', 'true'::jsonb) WHERE id=$1 AND apo_flow ? 'mail'`, [g.id]).catch(() => {});
      } else v = { state: "unknown", to: m.to || "", why, where }; // 送ったメールを読む許可が無い
    }
    apoMailMemo.set(g.id, { t: Date.now(), v });
    return v;
  }
  app.get("/api/mccall/apos", guard(async (req, res) => {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const p = [jstDayStart(new Date(Date.now() - days * 86400e3))]; let w = "NOT g.undone AND g.outcome='apo' AND g.apo_at >= $1";
    if (!isAdmin(req)) { p.push(me(req)); w += ` AND (lower(g.caller)=$${p.length} OR g.apo_flow->'fs'->>'email'=$${p.length})`; }
    const viewer = await viewerOf(req);
    const [rows, names] = await Promise.all([
      P().query(`SELECT g.id, g.lead_id, g.caller, g.apo_at, g.apo_who, g.apo_flow, g.sf_launch, g.memo, g.created_at, g.hearing, g.gate, g.rec, g.imp, c.company, c.person, c.phone, c.sf_lead_id,
          c.hearing AS lead_hearing, c.gate AS lead_gate, l.name AS list_name, l.hide_history, l.hide_scope
        FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=g.list_id
        WHERE ${w} ORDER BY g.apo_at LIMIT 500`, p).then((r) => r.rows),
      nameMap().catch(() => new Map())]);
    const u = me(req);
    // 担当 FS を変えられる人（アポを取った本人・担当の FS・管理者。/api/mccall/logs/:id/apo-fs と同じ決まり）がいるときだけ、FS の候補を返す
    const canFs = (g) => { const f = g.apo_flow || {}; return String(g.caller || "").toLowerCase() === u || !!(f.fs && f.fs.email === u) || isAdmin(req); };
    const fsList = rows.some(canFs) ? (await mcClosers().catch(() => [])).map((c) => ({ email: c.email, name: c.name, team: teamLabel(c.team) })) : [];
    // SF の商談の立ち上げの様子：済み（商談へのリンク）／待ち（自動で立ち上げる時刻）／できなかった（理由）／自動の対象外（昔のアポ）
    const from = Date.parse(LAUNCH_FROM);
    const sfOf = (g) => {
      const s = g.sf_launch;
      if (s && s.ok) return { state: "ok", url: s.url || "", name: s.oppName || "", note: s.note || "", warn: (s.warn || []).join("／") };
      if (s) return { state: "ng", reason: s.reason || "" };
      if (!g.sf_lead_id) return { state: "ng", reason: "SF のリードと結びついていません" };
      const at = new Date(g.created_at).getTime();
      return at >= from ? { state: "wait", at: new Date(at + LAUNCH_WAIT).toISOString() } : { state: "manual" };
    };
    const mails = await Promise.all(rows.map((g) => apoMailSeen(g, names).catch(() => null)));
    res.json({ ok: true, days, fsList, items: rows.map((g, i) => {
      const f = g.apo_flow || {}; const caller = String(g.caller || "").toLowerCase();
      // 担当者・メールは、アポのヒアリングで確かめた値を先に出す（予定・FS への知らせと同じ apoContact）
      const ct = apoContact(g);
      return { id: g.id, leadId: g.lead_id, company: g.company || "", person: ct.person, email: ct.email, phone: g.phone || "", sfLeadId: g.sf_lead_id || "",
        list: g.list_name || "", at: g.apo_at, gotAt: g.created_at, setter: names.get(caller) || caller, mine: caller === u,
        fs: (f.fs && f.fs.name) || g.apo_who || "", fsEmail: (f.fs && f.fs.email) || "", fsMine: !!(f.fs && f.fs.email === u), team: teamShow(f.team), canFs: canFs(g),
        memo: String(g.memo || "").slice(0, 400),
        // 通話の録音（FS が商談の前に聞けるように、札から開く）と担当者の印象（2026-12-01 第6段）。伏せたリストでも、取った本人と担当 FS は聞ける（mcblind.js）
        rec: !!(g.rec && g.rec.recId) && recAllowed({ blind: blindOn(g, viewer), caller, fsEmail: (f.fs && f.fs.email) || "", u }), imp: impText(g.imp),
        // 予定を直せるのは、kinbot が予定を作れたアポで、アポを取った本人・担当の FS・管理者だけ（apoEvLoad と同じ決まり）
        canEdit: !f.lost && !!((f.isEv && f.isEv.ok) || (f.fsEv && f.fsEv.ok)) && (caller === u || !!(f.fs && f.fs.email === u) || isAdmin(req)),
        // リスケ失注（2026-12-03 福井さん。server/mcaporeply.js）。押せる人は予定を直せる人と同じ
        lost: f.lost ? { at: f.lost.at, by: names.get(f.lost.by) || f.lost.by || "", why: f.lost.why || "リスケ失注", sf: !!(f.lost.sf && f.lost.sf.ok) } : null,
        canLose: !f.lost && (caller === u || !!(f.fs && f.fs.email === u) || isAdmin(req)),
        // 「立ち上げる」を押せるのは、アポを取った本人・担当の FS・管理者だけ（/api/mccall/logs/:id/sf-launch と同じ決まり）
        sf: sfOf(g), canLaunch: caller === u || !!(f.fs && f.fs.email === u) || isAdmin(req), mail: mails[i],
        // 前日リマインド（2026-12-15）：送った・送れなかった・いつ送る予定か
        remind: apoRemindView(g) };
    }) });
  }));
  // ---- 案内メールを、あとから送る・手で対応済みにする（2026-12-03 福井さん「一宮高知県自動車学校・日本企画株式会社は案内メールを送って。
  //   ほかはこちらで対処済みなので、そのようなアポは手動で対応済にできるように」）----
  //   FS の Gmail に下書きを作れなかった（＝先方へ何も出ていない）アポのカードから使う。
  //   送るのは、アポを記録したときの自動送信と同じ apoUrlSend（取った人の Gmail から・担当 FS を CC・FS の会議室 URL）。
  //   押せるのは、アポを取った本人・担当の FS・管理者（「立ち上げる」と同じ決まり）。送ってあるアポ・商談の時刻を過ぎたアポには送らない
  const apoMailBusy = new Set();   // 2度押しで先方に2通送らないため
  async function apoMailLoad(req, id) {
    const g = (await P().query(`SELECT g.*, c.company, c.person, c.phone AS lead_phone, c.sf_lead_id, c.data, c.gate AS lead_gate, c.hearing AS lead_hearing, c.src AS lead_src
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [id])).rows[0];
    if (!g || g.undone || g.outcome !== "apo" || !g.apo_at) return { status: 404, error: "アポが見つかりません（取り消されたかもしれません）。画面を開き直してください" };
    const f = g.apo_flow || {}, u = me(req), caller = String(g.caller || "").toLowerCase();
    if (!(caller === u || (f.fs && f.fs.email === u) || isAdmin(req))) return { status: 403, error: "アポを取った人・担当の FS・管理者だけが使えます" };
    return { g, f, m: f.mail || {}, caller };
  }
  app.post("/api/mccall/logs/:id/apo-mail/send", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = await apoMailLoad(req, id); if (r.error) return res.status(r.status).json({ error: r.error });
    const { g, f, m, caller } = r;
    if (m.sent || m.sentAt) return res.status(409).json({ error: "この案内メールは、もう送ってあります" });
    if (!f.fs || !f.fs.email) return res.status(400).json({ error: "担当 FS が決まっていないので送れません。先に担当 FS を決めてください" });
    const start = new Date(g.apo_at);
    if (start.getTime() <= Date.now()) return res.status(400).json({ error: "商談の時刻を過ぎているので送りません" });
    const closers = await (g.lead_src === "cust" ? csClosers() : mcClosers()).catch(() => []);
    const fs = closers.find((c) => c.email === f.fs.email) || { email: f.fs.email, name: f.fs.name || f.fs.email };
    const { person, email } = apoContact(g);
    const o = { person, email, start, end: new Date(start.getTime() + apoMinOf(g, fs) * 60e3), setter: caller };
    if (req.body && req.body.dryRun) {
      // 送る前に、送る人・宛先・件名・本文を見せる（先方へ出るメールで取り消せないので、押す人が中身を確かめてから送る）
      const [{ to, why }, room, names, google] = await Promise.all([apoMailTo(g, email, caller), roomOf(fs.email), nameMap().catch(() => new Map()), googleConnected(caller).catch(() => false)]);
      const t = await apoMailParts(g, fs, { ...o, from: caller, who: "setter", room: room || NO_ROOM });
      return res.json({ ok: true, dryRun: true, from: names.get(caller) || caller, fromEmail: caller, to, why, cc: fs.email !== caller ? fs.email : "", fsName: fs.name,
        noRoom: !room, google, subject: t.subject, bodyText: t.bodyText, missing: t.missing || [] });
    }
    if (apoMailBusy.has(id)) return res.status(409).json({ error: "いま送っています。少し待ってから画面を開き直してください" });
    apoMailBusy.add(id);
    try {
      // 読んでから送るまでの間に、ほかの人が送っていないかをもう一度見る
      const now = (await P().query(`SELECT apo_flow->'mail' AS m FROM mc_call_logs WHERE id=$1`, [id])).rows[0];
      if (now && now.m && (now.m.sent || now.m.sentAt)) return res.status(409).json({ error: "この案内メールは、もう送ってあります" });
      const s = await apoUrlSend(g, fs, o).catch((e) => ({ ok: false, err: String(e.message || e).slice(0, 160) }));
      if (!s.ok) return res.status(400).json({ error: `送れませんでした：${mailErrText(s.err)}` });
      const mail = { ...s, late: true, by: me(req), ...(m.ok === false ? { prevErr: m.sendErr || m.err || "" } : {}) };
      await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(COALESCE(apo_flow, '{}'::jsonb), '{mail}', $2::jsonb) WHERE id=$1`, [id, JSON.stringify(mail)]);
      apoMailMemo.delete(id);
      console.log(`[mccall] アポの案内メールをあとから送信：${g.company || ""} → ${s.to}（${caller} の Gmail・押した人 ${me(req)}）`);
      res.json({ ok: true, to: s.to, cc: s.cc });
    } finally { apoMailBusy.delete(id); }
  }));
  // 手で案内を送った・電話で伝えたなどで、もう要らないアポを「対応済み」にする（done:false で戻す）。先方へは何も送らない
  app.post("/api/mccall/logs/:id/apo-mail/done", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const r = await apoMailLoad(req, id); if (r.error) return res.status(r.status).json({ error: r.error });
    if (!r.g.apo_flow || !r.g.apo_flow.mail) return res.status(400).json({ error: "このアポには案内メールの記録がありません" });
    if (r.m.sent || r.m.sentAt) return res.status(409).json({ error: "この案内メールは、もう送ってあります" });
    const done = !(req.body && req.body.done === false);
    if (done) {
      const names = await nameMap().catch(() => new Map());
      const manual = { at: new Date().toISOString(), by: me(req), byName: names.get(me(req)) || me(req) };
      await P().query(`UPDATE mc_call_logs SET apo_flow = jsonb_set(apo_flow, '{mail,manual}', $2::jsonb) WHERE id=$1 AND apo_flow ? 'mail'`, [id, JSON.stringify(manual)]);
    } else await P().query(`UPDATE mc_call_logs SET apo_flow = apo_flow #- '{mail,manual}' WHERE id=$1`, [id]);
    apoMailMemo.delete(id);
    console.log(`[mccall] アポの案内メールを${done ? "手で対応済みに" : "対応済みから戻す"}：${r.g.company || ""}（${me(req)}）`);
    res.json({ ok: true, done });
  }));
  // ---- 前日リマインド（2026-12-15 福井さん）：中身は server/mcaporemind.js ----
  const { apoRemindView } = registerMcApoRemind(app, { guard, isAdmin, me, nameMap, dayText, apoMailLoad, apoContact, apoMailTo, roomOf, senderOf, zoomPassOf, mailErrText, fsApoMin,
    gmailSend, notifyMailFail, getSettings, saveSettings, closersOf: (g) => (g.lead_src === "cust" ? csClosers() : mcClosers()) });
  app.get("/api/mccall/logs/:id/apo-event", guard(async (req, res) => {
    const r = await apoEvLoad(req, parseInt(req.params.id, 10)); if (r.error) return res.status(r.status).json({ error: r.error });
    // 今の中身は、読めた予定から取る（だれかがカレンダーで直していれば、その中身から直せるように）
    let cur = null;
    for (const e of r.evs) { try { const s = await getCalendarEventState(e.owner, e.id, e.cal); if (s && s.status !== "cancelled") { cur = s; break; } } catch {} }
    if (!cur) return res.status(404).json({ error: "予定を読めませんでした（カレンダーで消されたか、Google 連携が切れています）" });
    res.json({ ok: true, summary: cur.title, description: calText(cur.description), start: cur.start, end: cur.end,
      where: r.evs.map((e) => e.k === "isEv" ? "アポ獲得者" : `${(r.f.fs && r.f.fs.name) || "FS"}さん`) });
  }));
  app.post("/api/mccall/logs/:id/apo-event", guard(async (req, res) => {
    const r = await apoEvLoad(req, parseInt(req.params.id, 10)); if (r.error) return res.status(r.status).json({ error: r.error });
    const b = req.body || {};
    const summary = String(b.summary || "").trim().slice(0, 300);
    let description = String(b.description || "").replace(/\r\n/g, "\n").trim().slice(0, 7000);
    const start = new Date(b.start), mins = Math.max(15, Math.min(240, parseInt(b.minutes, 10) || 60));
    if (!summary) return res.status(400).json({ error: "予定名を入れてください" });
    if (isNaN(start)) return res.status(400).json({ error: "日時が正しくありません。選び直してください" });
    // 先頭の目印は消さない（消えると DOC のアポの自動スキャンが、この予定を新しいアポとして拾ってしまう。afterApo のコメント参照）
    if (!description.includes(APO_MARK)) description = `${APO_MARK}（MOCHICALL のアポ獲得から）\n\n${description}`;
    const end = new Date(start.getTime() + mins * 60e3);
    const patch = { summary, description, start: { dateTime: start.toISOString(), timeZone: "Asia/Tokyo" }, end: { dateTime: end.toISOString(), timeZone: "Asia/Tokyo" } };
    const done = [], fail = [];
    for (const e of r.evs) {
      const who = e.k === "isEv" ? "アポ獲得者" : `${(r.f.fs && r.f.fs.name) || "FS"}さん`;
      try { await patchCalendarEvent(e.owner, e.id, patch, e.cal); done.push(who); }
      catch (err) { fail.push(`${who}（${String(err.message || err).slice(0, 80)}）`); }
    }
    if (!done.length) return res.status(502).json({ error: `予定を書き換えられませんでした：${fail.join("・")}。カレンダーで直接直してください` });
    // 予定の長さを直したら記録の長さも合わせる（前日リマインドなど、あとから出すメールの終わりの時刻がずれないように）
    await P().query(`UPDATE mc_call_logs SET apo_min=$2 WHERE id=$1`, [r.g.id, mins]).catch((e) => console.warn("[mccall] 商談の長さを記録に合わせられませんでした", e.message));
    const moved = !r.g.apo_at || new Date(r.g.apo_at).getTime() !== start.getTime();
    // 日時を変えたら記録の日時も合わせる（レポート・SF に出す「アポ：〇/〇」がずれないように）
    //   日時を変えたことも残す（2026-11-29 福井さん：リードの「リスケ（新しい日程あり）」の印に使う。apo_flow.moved に前と後の日時）
    if (moved) await P().query(`UPDATE mc_call_logs SET apo_at=$2, apo_flow = jsonb_set(COALESCE(apo_flow,'{}'::jsonb), '{moved}',
        COALESCE(CASE WHEN jsonb_typeof(apo_flow->'moved') = 'array' THEN apo_flow->'moved' END, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('from', $3::text, 'to', $2::text, 'at', now(), 'by', $4::text)))
      WHERE id=$1`, [r.g.id, start.toISOString(), r.g.apo_at ? new Date(r.g.apo_at).toISOString() : null, me(req)]).catch(() => {});
    // アポイントのタブで、先方の返信（日程変更のご連絡）から開いて直したとき（2026-12-03 福井さん「日程変更の場合はアポイントの日程を変更して、FS に通知」）。
    //   返信を「日程を変更した」にして、知らせの文に先方からのご連絡で変えたことを書く
    const viaReply = moved && b.replyId ? await markReplyDone(b.replyId, r.g.id, "change", me(req)) : false;
    // 日時を変えたら担当の FS に知らせる（直したのが FS 本人なら送らない）
    let told = "";
    if (moved && r.f.fs && r.f.fs.email && r.f.fs.email !== me(req)) {
      const mailNote = viaReply && r.f.mail && r.f.mail.sent ? "\n✉️ 新しい日時は先方からのご提案です。案内メールの Zoom の URL はそのまま使えます（先方の返信はアポを取った人の Gmail に届いています。確定のご返信がまだなら、お願いします）。"
        : r.f.mail && r.f.mail.sent ? "\n✉️ 先方への案内メールは前の日時で送っています。新しい日時を先方にご連絡ください。" : r.f.mail && r.f.mail.ok ? "\n✉️ 先方への案内メール（下書き）は前の日時のままです。送る前に日時を直してください（送ったあとなら、新しい日時をご連絡ください）。" : "";
      const n = await notifyPerson(r.f.fs.email, `🔁 *アポの日時が変わりました（MOCHICALL）*${viaReply ? "\n📩 先方からメールで日程変更のご連絡があり、日時を変えました" : ""}\n　${summary}\n🕐 ${r.g.apo_at ? `${dayText(r.g.apo_at)} → ` : ""}${dayText(start)}〜${hhmm(end)}\nカレンダーの予定も書き換えています。${mailNote}`).catch(() => null);
      told = n && n.ok ? `${r.f.fs.name}さんに日時の変更を知らせました` : `${r.f.fs.name}さんに Chat で知らせられませんでした。直接伝えてください`;
    }
    // 案内メールを送ったあとに日時を変えたら、直した本人にも先方への連絡を頼む（先方の手元のメールは前の日時のままなので）
    if (moved && r.f.mail && r.f.mail.sent) told = [told, viaReply ? "先方へ新しい日時の確定のご返信をお願いします（案内メールの URL はそのまま使えます）" : "先方への案内メールは前の日時で送っています。新しい日時を先方にご連絡ください"].filter(Boolean).join("。");
    console.log(`[mccall] アポの予定を直した：記録 ${r.g.id} ${dayText(start)} by ${me(req)} 書けた ${done.join("・")}${fail.length ? ` 書けない ${fail.join("・")}` : ""}`);
    res.json({ ok: true, done, fail, moved, told });
  }));
  // ===== アポの担当 FS をあとから変える（2026-11-30 福井さん「アポイント画面で担当 FS を編集できるようにして」）=====
  //   afterApo は空いている FS を自動で選ぶので、実際に行く人と違うことがある。変えたら、ずれが残らないように次をそろえる：
  //     記録（apo_flow.fs・apo_who）／カレンダー（前の FS の予定を消し、新しい FS に同じ中身の予定を作り、アポ獲得者の予定の【担当 FS】を書き換える）／
  //     Chat（新しい FS と前の FS に知らせる。自分には送らない）／SF（立ち上げ済みなら商談の所有者と初回商談対応者。まだなら立ち上げのときに新しい FS が入る）
  //   変えられるのは、アポを取った本人・担当の FS・管理者だけ。候補は MOCHICA のクローザー（mcClosers）。お客様には何も送らない
  const fsLine = (fs) => fs ? `【担当 FS】${fs.name}${fs.team ? `（${fs.team}）` : ""}` : "【担当 FS】未定";
  app.post("/api/mccall/logs/:id/apo-fs", guard(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const g = (await P().query(`SELECT g.*, c.company, c.person, c.phone AS lead_phone, c.gate AS lead_gate, c.hearing AS lead_hearing
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id=g.lead_id WHERE g.id=$1`, [id])).rows[0];
    if (!g || g.undone || g.outcome !== "apo") return res.status(404).json({ error: "このアポの記録は見つからないか、取り消されています" });
    const u = me(req); const f = g.apo_flow || {}; const setter = String(g.caller || "").toLowerCase();
    if (!(setter === u || (f.fs && f.fs.email === u) || isAdmin(req))) return res.status(403).json({ error: "担当 FS を変えられるのは、アポを取った本人・担当の FS・管理者だけです" });
    const to = String((req.body && req.body.email) || "").trim().toLowerCase();
    const c = (await mcClosers()).find((x) => x.email === to);
    if (!c) return res.status(400).json({ error: "選んだ人は MOCHICA の FS（クローザー）に入っていません。設定 → メンバー管理で、事業 MOCHICA・役割 クローザーを付けてください" });
    const old = f.fs && f.fs.email ? f.fs : null;
    if (old && old.email === to) return res.json({ ok: true, same: true, note: `${c.name}さんはもう担当 FS です` });
    const fs = { email: c.email, name: c.name, team: teamLabel(c.team), manual: true };
    const warn = [];
    // 1) カレンダー：今の中身（だれかがカレンダーで直していればその中身）を読み、【担当 FS】の行だけ書き換える
    let cur = null;
    for (const k of ["isEv", "fsEv"]) { const e = f[k]; if (!e || !e.ok || !e.id) continue; try { const s = await getCalendarEventState(e.owner, e.id, e.cal); if (s && s.status !== "cancelled") { cur = s; break; } } catch {} }
    const start = new Date((cur && cur.start) || g.apo_at); const end = cur && cur.end ? new Date(cur.end) : new Date(start.getTime() + apoMinOf(g, c) * 60e3);   // 予定が読めないときは、選んだ長さか新しい FS の標準
    const { person } = apoContact(g);
    let desc = cur ? calText(cur.description) : `${APO_MARK}（MOCHICALL のアポ獲得から）\n\n会社：${g.company || "（なし）"}${person ? `\n担当：${person}様` : ""}`;
    desc = /【担当 FS】[^\n]*/.test(desc) ? desc.replace(/【担当 FS】[^\n]*/, fsLine(fs)) : `${desc}\n${fsLine(fs)}`;
    if (!desc.includes(APO_MARK)) desc = `${APO_MARK}（MOCHICALL のアポ獲得から）\n\n${desc}`;   // 目印は消さない（apo-event と同じ理由）
    const ev = { summary: (cur && cur.title) || `【新/ヒ】${g.company || "会社名なし"}${person ? `/${person}様` : ""}`, description: desc.slice(0, 7000), start: start.toISOString(), end: end.toISOString() };
    const flow = { ...f, fs, fsHist: [...(Array.isArray(f.fsHist) ? f.fsHist : []), { from: old ? old.email : "", fromName: old ? old.name : "", to: fs.email, at: new Date().toISOString(), by: u }] };
    //   新しい FS の予定を先に作る（作れなかったときに、前の予定まで消えて誰の予定にも無い、を防ぐ）。FS がアポを取った本人なら、本人の予定（isEv）があるので作らない
    if (fs.email !== setter) {
      const st = await getSettings().catch(() => ({}));
      const inviteOps = String(st.apoInviteOwner || st.apoScanOwner || "").trim().toLowerCase();
      flow.fsEv = await calPut([{ owner: fs.email, cal: "primary" }, inviteOps && inviteOps !== fs.email ? { owner: inviteOps, cal: String(st.apoInviteCalendarId || "").trim() || "primary", guests: [fs.email] } : null], ev);
      if (!flow.fsEv.ok) warn.push(`${fs.name}さんのカレンダーに予定を作れませんでした（${flow.fsEv.err}）。${fs.name}さんに直接伝えてください`);
    } else delete flow.fsEv;
    const oldEv = f.fsEv && f.fsEv.ok && f.fsEv.id ? f.fsEv : null;
    if (oldEv && !(flow.fsEv && flow.fsEv.ok && !flow.fsEv.guest && oldEv.owner === flow.fsEv.owner && oldEv.id === flow.fsEv.id)) {
      const ok = await deleteCalendarEvent(oldEv.owner, oldEv.id, oldEv.cal).catch(() => false);
      if (!ok) warn.push(`${old ? `${old.name}さん` : "前の FS"}の予定を消せませんでした。カレンダーで消してください`);
    }
    if (f.isEv && f.isEv.ok && f.isEv.id) {
      try { await patchCalendarEvent(f.isEv.owner, f.isEv.id, { description: ev.description }, f.isEv.cal); }
      catch (e) { warn.push(`アポ獲得者の予定の【担当 FS】を書き換えられませんでした（${String(e.message || e).slice(0, 80)}）`); }
    }
    // 2) 記録
    await P().query(`UPDATE mc_call_logs SET apo_flow=$2, apo_who=$3 WHERE id=$1`, [id, flow, `${fs.name}${fs.team ? `（${fs.team}）` : ""}`]);
    // 3) SF：立ち上げ済みなら、商談の所有者と初回商談対応者を新しい FS に（まだなら、立ち上げのときに apo_flow.fs が使われる）
    let sfNote = "";
    const L = g.sf_launch || {};
    if (L.ok && L.oppId) {
      try {
        const owner = await sfActor({ user: setter });
        const uid = await sfUserIdByEmail(owner, fs.email).catch(() => "");
        if (!uid) warn.push(`SF に ${fs.name}さんのユーザーが見つからないので、商談の所有者は変えていません。SF で直してください`);
        else {
          await sfUpdateRecord(owner, "Opportunity", L.oppId, { OwnerId: uid });
          const r = await setFirstFs(owner, L.oppId, fs.name, uid, true).catch((e) => ({ ok: false, reason: sfWhy(e) }));
          if (r && r.ok === false && r.reason) warn.push(r.reason);
          sfNote = "SF の商談の所有者も変えました";
          await P().query(`UPDATE mc_call_logs SET sf_launch = sf_launch || jsonb_build_object('fs', $2::text) WHERE id=$1`, [id, fs.name]).catch(() => {});
        }
      } catch (e) { warn.push(`SF の商談の所有者を変えられませんでした（${sfWhy(e)}）。SF で直してください`); }
    }
    //   前の FS の Gmail に作った先方への案内メールの下書きは、中身が前の FS の名乗りなので、新しい FS が送り直す
    if (f.mail && f.mail.ok && old) warn.push(`先方への案内メールの下書きは ${old.name}さんの Gmail に残っています。${fs.name}さんから案内を送り直してください`);
    // 4) Chat
    const names = await nameMap().catch(() => new Map()); const byName = names.get(u) || u;
    const when = `${dayText(start)}〜${hhmm(end)}`;
    if (fs.email !== u) {
      const n = await notifyPerson(fs.email, [`📅 *アポの担当 FS になりました（MOCHICALL）*`, `　${ev.summary}`, `🕐 ${when}`,
        `🙋 アポ獲得：${names.get(setter) || setter}`, `変えた人：${byName}${old ? `（前の担当：${old.name}さん）` : ""}`,
        flow.fsEv && flow.fsEv.ok ? "カレンダーに商談予定を入れました。" : "", f.mail && f.mail.ok ? "先方への案内メールは、まだあなたからは送られていません。案内を送ってください。" : ""].filter(Boolean).join("\n")).catch(() => null);
      if (!(n && n.ok)) warn.push(`${fs.name}さんに Chat で知らせられませんでした。直接伝えてください`);
    }
    if (old && old.email !== u && old.email !== fs.email) notifyPerson(old.email, `↪️ *アポの担当 FS が変わりました（MOCHICALL）*\n　${ev.summary}\n🕐 ${when}\n${fs.name}さんが担当になりました（変えた人：${byName}）。あなたのカレンダーの予定は消しています。`).catch(() => {});
    console.log(`[mccall] アポの担当 FS を変えた：記録 ${id} ${g.company || ""} ${old ? old.name : "未定"} → ${fs.name} by ${u}${warn.length ? ` 注意 ${warn.join("／")}` : ""}`);
    res.json({ ok: true, fs: fs.name, note: [`担当 FS を ${fs.name}さんに変えました`, sfNote].filter(Boolean).join("。"), warn });
  }));
  // 通話の録音（予定・SF・知らせに載せるリンク）。録音は記録の数分後に結びつくので、リンクは記録の番号で作っておき、開いたときに探す
  app.get("/api/mccall/logs/:id/rec", guard(async (req, res) => {
    const g = (await P().query(`SELECT g.rec, g.caller, g.apo_flow->'fs'->>'email' AS fs_email, l.hide_history, l.hide_scope FROM mc_call_logs g
      LEFT JOIN mc_call_leads c ON c.id=g.lead_id LEFT JOIN mc_call_lists l ON l.id=COALESCE(c.list_id, g.list_id) WHERE g.id=$1 AND NOT g.undone`, [parseInt(req.params.id, 10) || 0])).rows[0];
    const recId = g && g.rec && g.rec.recId;
    //   過去の履歴を伏せるリストは、ここからも同じ決まりで（かけた本人・担当 FS・伏せる相手でない人だけ。mcblind.js）
    const shut = !!g && !recAllowed({ blind: blindOn(g, await viewerOf(req)), caller: g.caller, fsEmail: g.fs_email, u: me(req) });
    if (recId && !shut) return res.redirect(`/api/calls/zoom-rec/${encodeURIComponent(recId)}/audio`);
    const why = shut ? "このリストは過去の履歴を見せない設定なので、ほかの人の録音は開けません（かけた本人と担当の FS は開けます）" : !g ? "この記録は見つからないか、取り消されています" : g.rec && g.rec.status === "none" ? "この通話の録音は見つかりませんでした（Zoom Phone の録音が無い通話です）" : "録音はまだ結びついていません。記録してから5分ほどで聞けるようになります。少し待ってから開き直してください";
    res.status(404).type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>通話の録音</title><body style="font:15px/1.7 system-ui,sans-serif;margin:24px;color:#1f2d28"><h1 style="font-size:18px;color:#0d5b47">通話の録音</h1><p>${why}</p></body>`);
  }));
  app.get("/api/mccall/meta", guard(async (req, res) => {
    // 管理者の画面には、いま管理者として扱っている人の名前も返す（苗字で照合しているので、漏れや取り違えを見えるように）
    // 管理者の名前はインターンにも返す（「かける」が止まったときに、だれに知らせればよいかを画面に出すため）
    //   環境変数で足した管理者は名前が分からずメールアドレスのままなので、管理者以外には出さない
    const admins = (deps.adminNames ? await deps.adminNames().catch(() => []) : []).filter((x) => isAdmin(req) || !String(x).includes("@"));
    res.json({ ok: true, reach: REACH, autoRetry: [...AUTO_RETRY], rejectReasons: REJECT_REASONS, gateReasons: GATE_REASONS, pauseReasons: PAUSE_REASONS, after: AFTER, needChoices: NEED_CHOICES, hearItems: HEAR_ITEMS, admin: isAdmin(req), admins, me: me(req) });
  }));

  // ===== 第4段（2026-12-01 福井さん Item 22）：記録を後から直す・CSV で項目をまとめて直す・リストの整理 =====
  //   中身は server/mcedit.js・mcbulkfix.js・mctidy.js。ここでは、この中の決まり（次の日時の選び方・SF への書き方・アポの流れ）を渡すだけ。
  //   上で作った値（dayText など）を使うので、いちばん最後に登録する
  // 結果を直したときの「次にかける日時」の既定。記録のとき（/log）と同じ決まりで選ぶ（この記録より前の記録だけを見る）
  async function nextDefault({ lead, logId, reach, outcome, reason, hearing, streak, now = new Date() }) {
    if (AUTO_RETRY.has(outcome)) {
      const lg = (await P().query(`SELECT outcome, reach, gate, undone FROM mc_call_logs WHERE lead_id=$1 AND id <> $2 ORDER BY created_at DESC LIMIT 30`, [lead.id, logId])).rows;
      return absentNext({ lead, logs: lg, heardHours: "", streak, now, rates: await ratesNow() });
    }
    if (reach === "person") { const hh = hearing || lead.hearing || {}; return nextAfterTalk({ now, outcome, reason, when: nearerWhen(hh.when, hh.budgetWhen, now) }) || null; }
    return null;
  }
  registerMcEdit(app, { P, guard, isAdmin, me, sfActor, nameMap, REACH, outcomeLabel, AUTO_RETRY, FINAL, NEED_CHOICES, REJECT_REASONS, GATE_REASONS,
    afterApo, undoApo, launchLater, sfWrite, sfLeadFill, taskFields, undoFills, undoStage, nextDefault, dayText, hhmm });
  // アポの案内メールへの先方の返信をアポイントのタブに出す・リスケ失注（2026-12-03 福井さん）。中身は server/mcaporeply.js
  registerMcApoReply(app, { guard, isAdmin, me, sfActor, sfLaunch, nameMap, dayText });
  registerMcHearReply(app, { guard, isAdmin, me, choices: NEED_CHOICES });
  // アポ禁の申請（2026-12-07 福井さん「アポ禁申請依頼を社員に出せるように」）。承認したときだけ、いまあるアポ禁の名簿の登録（設定のアプローチ禁止と同じ）を呼ぶ。中身は server/mcban.js
  registerMcBan(app, { guard, isAdmin, me, nameMap, listMembers, teamOf, watchTo: watchRecipients, publicUrl: pubBase,
    banHit: (lead) => approachBanHitLead({ company: lead.company, phone: lead.phone, sf_lead_id: lead.sf_lead_id }),
    banAdd: async (items, by) => { const r = await addApproachBans(items, by); await applyApproachBansToTargets().catch(() => {}); return r; } });
  registerMcBulkFix(app, { adminOnly, me, sfActor, nameMap, balesMain, todayOwnerOf, mochicaSet, isMcIntern, statusPicklist, stageValues, recycle, sfForget: (id) => _sfCur.delete(id) });
  registerMcTidy(app, { adminOnly, me, nameMap });
  // Chat の1人あての知らせが届く人・届かない人を、送らずに確かめる（2026-12-22。管理者だけ）
  registerMcChat(app, { guard, isAdmin, people: async () => (await listMembers()).filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA")).map((m) => ({ name: m.name || m.email, email: m.email })) });
}
