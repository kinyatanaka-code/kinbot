// SHOBO（kinbot for MOCHICA）のコネクタ（2026-11-29 田中さん「SHOBO は SHOBO で MCP を作ってほしい。MOCHICALL も分析できるように」）
//   Claude.ai から /shobo/mcp で読む。DOC の kinbot（/mcp）と混ざらないよう、MOCHICA の道具だけを出す。
//   すべて読み取り。AI も有料の外のサービスも呼ばない（データベースと、すでにある SHOBO の読み取りを使うだけ）
//   例外：mochica_industry_infer（業種の見立て）は AI を使い、SHOBO の表に書く（SF には書かない）。管理者だけ
import { dbPool, listUsers, mcMiitelGet, getSettings, caseSharePrefillLocal } from "./db.js";
import { callTool, mcpHooks } from "./mcp.js";
import { sfQuery } from "./salesforce.js";
import { KB_TOOLS, kbCall } from "./mckb.js";   // MOCHICA ナレッジ（vault を GitHub から読む。2026-12-14 福井さん）
import { INDUSTRY_INFER_TOOL, industryInferTool } from "./mcindustryinfer.js";   // 業種の見立て（2026-12-14 福井さん：市場ナレッジ。AI を使う・管理者だけ）
import { allocCheck, restoreConnect, restoreConnectOnce, gateSweep, gateUndo, noneAudit } from "./mcalloccheck.js";
import { relinkRun, relinkUndo } from "./mcrelink.js";   // 古いリードをいまの行につなぎ直す（2026-12-22）
import { roleDealPreview, roleDealRun, roleDealUndo } from "./mcroledeal.js";   // 役割で配り直す（2026-12-15）   // かけるリストの配り方の確かめ（2026-12-14）
import { DEAL_TOOLS, dealMcpCall } from "./mcdealmcp.js";   // 配る・グループ・記録（実績）を動かす（2026-12-21 福井さん。管理者だけ・既定は下見）
import { LEAD_IMPORT_TOOL, leadImportCall } from "./mcleadimpmcp.js";   // 元リードを取り込み、グループにして配れるところまで（2026-12-21 福井さん）

const P = () => dbPool();
const jstDay = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? `${m[1]}-${m[2]}-${m[3]}` : def; };
import { jstDay as today } from "./mcnormalize.js";   // 中身は server/mcnormalize.js（正規化の入口。決まりは前と同じ）
const monthStart = () => today().slice(0, 8) + "01";
// 「YYYY-MM-DD」（日本の日付）を、その日の 0 時（日本）の時刻に
const dayStartUtc = (d) => new Date(Date.parse(d + "T00:00:00+09:00"));
async function nameMap() {
  const m = new Map();
  for (const u of await listUsers().catch(() => [])) if (u && u.email) m.set(String(u.email).toLowerCase(), u.name || u.email);
  return m;
}

// はがされたコネクト情報の会社を1回だけ元の担当へ戻す（2026-12-14。本番の DB があるときだけ。mcalloccheck.js）
if (process.env.DATABASE_URL) restoreConnectOnce();

export const SHOBO_TOOLS = [
  // ---- 商談（MiiTel の会議）・Bales のリスト：kinbot のコネクタにあるものと同じ中身 ----
  { name: "mochica_list_meetings", description: "SHOBO の商談（MiiTel の会議）の一覧（読み取り）。日付・会社名・担当で絞れる。各商談の id・題名・会社名・担当・日時・長さ・文字起こしの有無・SF の結びつきを返す。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "この日から YYYY-MM-DD" }, to: { type: "string", description: "この日まで YYYY-MM-DD" }, company: { type: "string", description: "会社名の一部" }, owner: { type: "string", description: "担当（名前かメール）" }, limit: { type: "number" } } } },
  { name: "mochica_get_meeting", description: "SHOBO の商談を1件読む（読み取り）。文字起こし全文・MiiTel の議事録・要約・営業フィードバック・AI 分析・段階・参加者・SF のリード／商談。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" }, transcript: { type: "boolean", description: "文字起こし全文を含めるか（既定 true）" } }, required: ["id"] } },
  { name: "mochica_bales_leads", description: "SHOBO に取り込んだ Bales のリスト（リード）を読む（読み取り）。list を省くとリストの一覧と項目名。list と id でリード1件。q で探す。",
    inputSchema: { type: "object", properties: { list: { type: "string", description: "リストの印（例 bales:すべてのリード）" }, id: { type: "string" }, q: { type: "string" }, limit: { type: "number" } } } },
  { name: "mochica_sf_form", description: "SHOBO の商談に結びついた SF の商談と、ステージごとに入れる項目・いまの値・必須を返す（読み取り）。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" } }, required: ["id"] } },
  // ---- MOCHICALL（架電）の分析 ----
  { name: "mochicall_report", description: "MOCHICALL の架電レポート（読み取り）。期間の、人ごと（by=user）・リストごと（by=list）・日ごと（by=day）のコール数・つながった数・担当者と話せた数・アポ・資料送付・フォロー・お断り・クロス・リード数、前の同じ長さの期間、お断り理由・受付での断り文句、SF の項目を埋めた数、ペース（1時間のコール数・間隔）。MOCHICALL の画面のレポートと同じ数え方。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "開始日 YYYY-MM-DD（省略で7日前）" }, to: { type: "string", description: "終了日 YYYY-MM-DD（省略で今日）" }, by: { type: "string", enum: ["user", "list", "day"], description: "分け方（既定 user）" }, user: { type: "string", description: "1人だけ見るときのメール" }, list: { type: "number", description: "1つのリストだけ見るときのリスト id" } } } },
  { name: "mochicall_call_logs", description: "MOCHICALL の架電記録を新しい順で返す（読み取り）。1件ずつ、日時・かけた人・会社名・担当者・リスト・つながり（reach）・結果（outcome：apo/doc_send/follow/reject/blocked/invalid など）・理由・メモ・次にかける日時・アポ日時・聞いたこと（hearing）。トーク内容や断り理由の傾向を読むのに使う。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "開始日 YYYY-MM-DD（省略で今月1日）" }, to: { type: "string", description: "終了日 YYYY-MM-DD（省略で今日）" }, caller: { type: "string", description: "かけた人のメール" }, outcome: { type: "string", description: "結果でしぼる（apo・reject など）" }, list: { type: "number", description: "リスト id" }, q: { type: "string", description: "会社名・メモの一部" }, limit: { type: "number", description: "最大件数（既定300・最大2000）" } } } },
  { name: "mochicall_lists", description: "MOCHICALL のリストの現状（読み取り）。リストごとに、リード数・済み・まだ・今日かける予定・アポ数・最後にかけた日・メンバー。",
    inputSchema: { type: "object", properties: { closed: { type: "boolean", description: "閉じたリストも含める" } } } },
  // ---- MOCHICALL の管理（2026-11-30 福井さん Item 17）：管理者だけ。画面の API と同じ処理を、呼んだ人の権限で呼ぶ。
  //   個人の電話・メールは返さない（会社名・件数・理由まで。社員のメールは名前に置き換える）
  { name: "mochicall_fill_stats", description: "【管理者だけ】MOCHICALL のリードのデータ充足率（読み取り）。画面の充足率と同じ数え方。全体・今日の100件・リストごと・メンバーごと・切り口（項目）ごとに、分かっている／確認済みで無し／自動で調べ中／自動では分からない の件数と率、直近14日の率の動き。night に、自動で埋める重い処理（夜の窓 21:00〜翌7:00 だけ動く）がいま止まっているか・動いているか・次に動く時刻が入る。数え直しは裏で行う（全件で約2分）ので、すぐ返る。building=true のときは前に数えた値（at の時刻）で、少し待ってもう一度呼ぶと新しい値になる。why に、マイナビ掲載・採用人数・従業員数・新卒媒体のまだ埋まっていない会社の理由ごとの件数（a＝自動で調べ中・u＝自動では分からない）が入る。",
    inputSchema: { type: "object", properties: { scope: { type: "string", enum: ["call", "all"], description: "call＝かけられるリードだけ（既定）／all＝全部" }, fresh: { type: "boolean", description: "覚えている数（10分）を使わずに数え直す" } } } },
  { name: "mochicall_mql", description: "【管理者だけ】MOCHICALL の MQL（かけてよいリード）の判定。action=status：判定の様子（全体・未判定・外れた件数・理由ごと・SF の読み込み・前回の読み直し）／action=out：外れた件数を理由ごと（list・member で絞れる。会社名の見本つき）／action=refresh：SF の項目の読み直しと判定をいま始める（夜の読み直しと同じ。終わったら status の last に出る。重いので業務時間中は始めない。どうしても今すぐなら force=true）。status の night に、夜の窓（21:00〜翌7:00）の重い裏の処理がいま止まっているか・動いているか・次に動く時刻・処理ごとの様子が入る。",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["status", "out", "refresh"], description: "既定 status" }, list: { type: "number", description: "out：MOCHICALL のリスト id" }, member: { type: "string", description: "out：担当のメール" }, limit: { type: "number", description: "out：返す会社の数（既定50・最大500。件数と理由はいつも全件）" }, force: { type: "boolean", description: "refresh：夜の窓（21:00〜翌7:00）の外でも今すぐ始める（重いので、オーナーが確かめたときだけ）" } } } },
  { name: "mochicall_sf_launch_trial", description: "【管理者だけ】「SF にリードを作る」の試し（読み取り。SF には書かない）。作る／既存に結びつける／要確認などの件数・リストの種類ごとの件数・要確認の業種の言葉ごとの件数・見本10件。試しは重いので裏で作る：呼ぶとすぐ返り、まだ無ければ「作成中（進み具合）」、前回の結果があればそれと進み具合を返す。数分おいてもう一度呼ぶと新しい結果。stop=true で作りかけを止める。SF を数十万件読むので、夜の窓（21:00〜翌7:00）の外では新しく作らず前回の結果だけ返す（今すぐ作るなら force=true）。実行はこの道具ではできません（mochicall_sf_launch_run を使う）。",
    inputSchema: { type: "object", properties: { fresh: { type: "boolean", description: "SF の索引から作り直す（重い。既定は10分以内の試しがあればそれを返し、古ければ裏で作り直す）" }, stop: { type: "boolean", description: "裏で作っている試しを止める" }, force: { type: "boolean", description: "夜の窓（21:00〜翌7:00）の外でも今すぐ作る（重いので、オーナーが確かめたときだけ）" } } } },
  //   実行（2026-12-06 福井さん「あんたがやって」：Railway の設定に触れない管理者がコネクタから動かせるように）
  { name: "mochicall_sf_launch_run", description: "【管理者だけ】「SF にリードを作る」の実行。既定は下見で、何も書かない：次に実行したら作る件数・結びつける件数（前回の試しから）・1回の件数（既定300・上限2000）・夜の窓（21:00〜翌7:00）が開いているか・いまの実行の様子（動いている・止めた・控え）・前回の結果（作った・結びつけた・失敗の件数と理由の上位・作った SF のリードの Id の見本10件）。confirm=true で実行を始める（取り消せない。必ず先に下見と mochicall_sf_launch_trial の中身を人に見せて「はい」をもらってから）。中身は画面の「実行する」と同じで、試しの「作る」「結びつける」だけを書く・夜の窓の中だけ 0.6秒に1件ずつ進む（窓の外で呼ぶと控えて、窓が開いたら始まる。窓が閉じたら止めて次の夜に続ける）。呼んだ人と時刻を実行の記録と「実行の許可」に残す（環境変数 MCCALL_SF_LAUNCH=1 が無くても、この許可で動く。MCCALL_SF_LAUNCH=0 のときは動かない）。stop=true で止める（いま作っている1件で止まる・控えも取り消す）。",
    inputSchema: { type: "object", properties: { confirm: { type: "boolean", description: "true で実行を始める（SF にリードを作る。取り消せない）。省くと下見だけ" }, limit: { type: "number", description: "confirm：この実行で作る件数の上限（既定300・最大2000）" }, stop: { type: "boolean", description: "true で、動いている実行と控えを止める" } } } },
  { name: "mochicall_usage", description: "【管理者だけ】MOCHICALL の使われ方の数え（読み取り）。画面の「使われ方」と同じ。機能（API）・ボタンごとの回数・使った人数、ほとんど使われていないもの。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "開始日 YYYY-MM-DD（既定は7日前）" }, to: { type: "string", description: "終了日 YYYY-MM-DD（既定は今日）" }, max: { type: "number", description: "これ以下の回数を「ほとんど使われていない」とする（既定3）" }, scope: { type: "string", enum: ["mccall", "all"], description: "mccall＝MOCHICALL だけ（既定）／all＝MOCHICA も" } } } },
  { name: "mochicall_people", description: "【管理者だけ】MOCHICALL の名簿（インサイド8名・FS・管理者）と kinbot のアカウントの結びつき。action=list：行ごとに登録済み／未登録・名前で当たった候補（人数）／action=register：rows で指定した行のうち、名前で1人だけに当たった行だけ、その人を登録する（候補が複数・無し・登録済みの行は登録しない）。",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "register"], description: "既定 list" },
      rows: { type: "array", description: "register：登録する行（list で出る kind と key）", items: { type: "object", properties: { kind: { type: "string" }, key: { type: "string" } }, required: ["kind", "key"] } } } } },
  // ---- 案件共有（2026-12-09 福井さん「MOCHICALL MCP で案件共有機能つけて」）----
  //   社内の案件共有_申請フォームは、その人の Google のログインでしか送れない。なので道具は「入力済みのフォームの URL」まで作り、
  //   送信の最後の1押しは人がする（中身を目で確かめる場にもなる）。AI も有料の外のサービスも呼ばない（中身は Claude が文字起こしから決める）
  { name: "mochicall_case_share", description: "案件共有（社内の案件共有_申請フォーム）の下書きを作り、入力済みのフォームの URL を返す（読み取り。フォームには送らない）。company（会社名）か lead（MOCHICALL のリード id）で指定。先方担当者・電話・メール・企業URL・勤務地は MOCHICALL のリード・アポ一覧・kincall・SF から自動で埋める。想定分野・募集職種・時期・人数・単価は、mochica_get_meeting の文字起こしを読んで values に入れる。共有先の営業担当（to）は既定を入れない：人に聞いて、名前・メール・『指定なし』のどれかを入れる。返った formUrl を人に渡し、フォームで確かめて送信してもらう。",
    inputSchema: { type: "object", properties: {
      company: { type: "string", description: "会社名（2文字以上）" }, lead: { type: "number", description: "MOCHICALL のリードの id（mochicall_call_logs などで分かる）" },
      values: { type: "object", description: "人や文字起こしから決めた値（自動で埋めた値より優先）。field は配列", properties: {
        url: { type: "string" }, person: { type: "string" }, phone: { type: "string" }, email: { type: "string" },
        field: { type: "array", items: { type: "string" }, description: "想定分野（複数可・選択肢から）" }, job: { type: "string", description: "募集職種" }, place: { type: "string", description: "募集勤務地（都道府県など）" },
        attr: { type: "string", description: "共有元企業の属性（ユーザー／今期ユーザー／新規）" }, to: { type: "string", description: "共有先となる営業担当：社員の名前かメール、または『指定なし』" },
        desk: { type: "string", description: "事務局対応（選択肢から）" }, date: { type: "string", description: "商談予定日時 YYYY-MM-DD か YYYY-MM-DD HH:MM" },
        when: { type: "string", description: "希望採用/稼働時期（選択肢から）" }, how: { type: "string", description: "希望採用/稼働人数（選択肢から）" }, price: { type: "string", description: "希望採用/稼働単価" } } } } } },
  // ---- SF の操作（2026-12-06 福井さん「SHOBO に SF 操作機能を。特定のリードの商談立ち上げと、商談ステージ移行の埋め作業を自動で。kinbot の実装の移植で」）
  //   立ち上げ・ステージの書き込みは、画面と同じ処理を呼ぶ（道具のために作り直すと画面とずれるため）。AI も有料の外のサービスも呼ばない
  //   （項目の値は、Claude が mochica_get_meeting の文字起こしを読んで決める）
  { name: "sf_query", description: "Salesforce を SOQL で読む（読み取り）。kinbot のコネクタの sf_query と同じ。リード・取引先・商談の ID やいまの値を確かめるのに使う。例：SELECT Id, Name, StageName FROM Opportunity WHERE Account.Name LIKE '%会社名%'",
    inputSchema: { type: "object", properties: { soql: { type: "string", description: "SOQL 文" } }, required: ["soql"] } },
  { name: "mochicall_sf_launch", description: "【管理者だけ】MOCHICALL でアポを取ったリードを、SF でコンバートして商談を立ち上げる。log（アポの記録の id）・lead（MOCHICALL のリードの id）・sfLeadId（SF のリードの Id）・company（会社名の一部）のどれかで1社を決める（そのリードのいちばん新しいアポの記録を使う。何社にも当たったら候補を返すだけで何もしない）。既定は試しで、SF には書かずに、商談名・所有者（担当 FS）・主キャンペーンソース・インターン生を返す。confirm=true で本当に立ち上げる。コンバートは取り消せないので、必ず先に試しの中身を人に見せて「はい」をもらってから confirm=true で呼ぶ。中身はアポの30分後の自動の立ち上げ・画面の「立ち上げる」と同じ（空の必須項目を埋める・重複のときは既存の取引先へ付ける・担当 FS に知らせる）。立ち上げ済みなら二重に作らずその商談を返す。アポの記録が無いリード・顧客リスト（CS）のアポ・担当 FS が決まっていないアポは立ち上げない。",
    inputSchema: { type: "object", properties: { log: { type: "number", description: "アポの記録の id（mochicall_call_logs の id）" }, lead: { type: "number", description: "MOCHICALL のリードの id" }, sfLeadId: { type: "string", description: "SF のリードの Id（00Q…）" }, company: { type: "string", description: "会社名の一部" }, confirm: { type: "boolean", description: "true で本当に立ち上げる（取り消せない）。省くと試しだけ" } } } },
  { name: "mochica_sf_stage_fill", description: "SHOBO の商談（MiiTel の会議）に結びついた SF の商談を、次のステージへ進め、そのステージで入れる項目を埋める（ステージ移行の埋め作業）。stage（移るステージ。02・SS02 など番号で）を渡し、values を省くと、そのステージの項目（API 名・型・選択肢・いまの値・必須か）と、まだ空の必須を返す（読み取り）。項目の値は mochica_get_meeting の文字起こし・議事録だけを根拠に決め、話に出ていないことは入れない（昇格日は商談の日）。values（{API名: 値}）を渡すと、入れたあとの姿と、まだ足りない必須を返す。confirm=true で SF に書く（画面の「SF に記録」と同じ処理：必須が空なら書かずに止め、SF に止められた項目は次から必須として覚える）。書く前に、入れる値を人に見せて確かめてもらう。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID（mochica_list_meetings の id）" }, stage: { type: "string", description: "移るステージ（01〜06・08・99。SS02 や「02：有効商談」でもよい）" }, values: { type: "object", description: "入れる値 {API名: 値}。選択肢の項目は選択肢の文字そのまま、日付は YYYY-MM-DD、複数選択は ; でつなぐ" }, confirm: { type: "boolean", description: "true で SF に書く。省くと書かずに確かめるだけ" } }, required: ["id", "stage"] } },
  { name: "mochicall_rebuild_check", description: "【管理者だけ】リスト管理のデータの作り直し（段階0）の調べ（読み取り。何も書かない）。①今の統合（会社名の鍵か電話が同じなら同じ会社）と、新しい決まり（会社名・電話・会社URLのドメイン・SFのリードIDのどれか1つでも合えば同じ会社。3社以上で共有の鍵は使わない・1回でつながる社数に上限）の両方で数えた会社の数と差、新しくつながった上位20組（会社名と、つないだ鍵の種類）、分かれた会社、除外した鍵、上限で止めた数。②持ち越し（hold）と渡し（handoff）が別の人を指している会社の数（0なら「1社1人」で確定）。重い計算は裏で作り、夜の窓（21:00〜翌7:00）に自動で作る。窓の外では前回の結果を返す（今すぐ作り直すなら fresh=true と force=true）。shareMax（共有の上限社数・既定3）と cap（1回でつながる社数の上限・既定5）を変えて試せる（試すときは fresh と同じ扱い）。段階1：check=row_id で「行に番号を付ける作業」の進み具合と、新旧（文字 src_key／番号 row_id）の結合の件数が一致しているか（rows_no_id・key_not_id・id_not_key・lead_to_row_old/new・row_to_lead_old/new）を1本で返す（番号は夜の窓に自動で付く）。rowLink=id または src_key と confirm=true で、行とリードの読み先のフラグを切り替える（これだけは書き込み。id にできるのは check が ok のときだけ・src_key（旧）にはいつでも戻せる）。段階2（2026-12-14 オーナー決定で①の新しい決まりは 会社名・電話・会社URLのドメインの3つ。SFのリードIDは使わない。求人サイト・ホームページの貸し場所のドメインは除外。支店・親会社・子会社・グループは1社にまとめず関係として残す）：check=company_id で「会社に番号を付ける作業」（夜の窓で自動）の新旧の確かめ（会社の数の新旧と差・分かれた会社の上位・関係として残した数と上位・除外した鍵・hold と handoff が別の人の会社と、その担当の決め）と、いまの表の様子（番号の無い行・なくなった会社を指す行）を返す。companyRead=company または uni と confirm=true で、統合リードを会社の番号で作るかのフラグを切り替える（company にできるのは check=company_id が ok のときだけ・uni（旧）にはいつでも戻せる）。ownerPrefer=handoff または hold と confirm=true で、hold と handoff が別の人を指す会社の担当の決めを変える（既定は handoff・hold の人は履歴として残す）。",
    inputSchema: { type: "object", properties: { check: { type: "string", enum: ["row_id", "company_id", "normalize", "edinet"], description: "row_id：行に番号を付ける作業の進み具合と、新旧の結合の件数の一致／company_id：会社に番号を付ける作業の新旧の確かめ／normalize：会社データの正規化（法人番号が付いた割合・1番号に複数社の番号の数の前後・電話の持ち主を決めた数と決めきれない数と例・事業所の数・関係の数〔種類別・出どころ別〕・会社数の前後・正規化ルールの要約）。fresh=true で法人番号の取り込み（合った法人と候補だけにしぼって置き直す）と組み立て（SF の取引先も読む。SF の API を約100回使う）を裏で始める（夜の窓の外は force=true が要る）／edinet：有価証券報告書の親会社・子会社の読み込みの様子。fresh=true で裏で読み始める（環境変数 EDINET_API_KEY が要る）" }, rowLink: { type: "string", enum: ["id", "src_key"], description: "行とリードを結ぶ読み先のフラグ（id＝番号／src_key＝文字。既定は src_key）" }, companyRead: { type: "string", enum: ["company", "uni"], description: "統合リードのまとめ方のフラグ（company＝会社の番号／uni＝今の統合。既定は uni）" }, ownerPrefer: { type: "string", enum: ["handoff", "hold"], description: "hold と handoff が別の人を指す会社の担当（既定は handoff）" }, sample: { type: "string", enum: ["sf", "rows", "area", "group", "closed", "rel", "open", "diff", "short"], description: "check=normalize のとき：組み立ての正しさを人の目で確かめる標本を返す（読むだけ）。sf・rows・area・group・closed＝番号の持ち主の決め方ごと／rel＝会社どうしの関係／open＝決めきれない番号／short＝社名が1字の会社が法人格や県の違いを越えてまとまっている数／diff＝読み先を正規化した会社に変えたときの見込みの件数" }, seed: { type: "string", description: "標本の種。同じ種なら同じ標本" }, n: { type: "number", description: "標本の数（1回50件まで）" }, offset: { type: "number", description: "標本の何件目から" }, ids: { type: "array", items: { type: "string" }, description: "前に返した標本の id。組み立て直したあとに同じ標本を見る（seed も同じにする）" }, confirm: { type: "boolean", description: "rowLink・companyRead・ownerPrefer を変えるときに true" }, fresh: { type: "boolean", description: "新しく作り直す（重い。夜の窓の中だけ。窓の外では前回の結果を返す）" }, force: { type: "boolean", description: "夜の窓の外でも今すぐ作る（重いので、オーナーが確かめたときだけ）" }, shareMax: { type: "number", description: "この社数以上で共有されている鍵は使わない（既定3）" }, cap: { type: "number", description: "1回のまとめでつながる社数の上限（既定5）" } } } },
  { name: "mochicall_alloc_check", description: "【管理者だけ】かけるリストの配り方の確かめ（読み取り。何も書かない・今日の分を作らない）。今日の分を作った人ごとに、件数・リードソース別・過去失注・コネクト情報獲得の件数、並び（上から順にアポ確率→同じきざみの中は接続率で下がっていくか。約束の日の会社は数えない）、何人おきに配ったか。spread に、リードソース・過去失注の割合のメンバー間の最小・最大・差（今日の分が20件以上の人）。connect に、コネクト情報を獲得した会社のうち担当あり・BALES の所有者あり・はがされた（担当を外した印があるのに担当も所有者も空）・はじめから担当なしの件数と、はがされた会社の内訳（外した処理 why・日・元の担当）・担当なしの内訳。alias に、書き方違いで2つに分かれた持ち主の名前。redeal=true で配り直しの下見。",
    inputSchema: { type: "object", properties: { redeal: { type: "boolean", description: "すでに持っている分を配り直したらどう動くかの下見（何も動かさない）。人ごとの前後の件数・だれからだれへ何件・ソースと過去失注の差の前後" },
      restoreConnect: { type: "boolean", description: "はがされたコネクト情報の会社を元の担当へ戻す。既定は下見（件数・人ごと・戻せない理由）。confirm=true のときだけ書く（これだけは書き込み）" },
      confirm: { type: "boolean", description: "restoreConnect で本当に戻す／roleDeal で本当に配り直す" },
      roleDeal: { type: "boolean", description: "役割で配り直す（足立＝過去失注・小賀坂＝担当者名なし・重永＝アポ確率の上から片寄らず・ほか＝均等・約500件）。既定は下見。confirm=true で実行（担当の付け替え。前の担当は控えて undo で戻せる）" },
      roleMode: { type: "string", description: "roleDeal と一緒に。top＝重永さんの分だけ、ソース×過去失注を母集団の割合に近づけ、その中でアポ確率の高い会社に入れ替える（ほかの人は触らない）" },
      roleUndo: { type: "string", description: "役割の配り直しを戻す：実行のときに返った runId" },
      gate: { type: "boolean", description: "関所（2026-12-15）：いま持ちに混ざっている条件外の会社を、関所と同じ判定で数える下見（人ごと・理由ごと・外さない会社＝keep）。confirm=true と expect（下見の n）で外す（19:30〜翌9:00 だけ。元の担当は控える）" },
      gateHard: { type: "boolean", description: "gate と一緒に。追いかけ・ナーチャリングも残さず抜く（アポ済み・今日かけた会社は残す）" },
      gateAnytime: { type: "boolean", description: "gate・confirm と一緒に。架電中（9:00〜19:30）でも外す。現場の画面がその場で変わるので、福井さんが決めたときだけ" },
      undoSince: { type: "string", description: "gateUndo と一緒に。この時刻（ISO）以降に外した会社だけ戻す" },
      undoUntil: { type: "string", description: "gateUndo と一緒に。この時刻（ISO）までに外した会社だけ戻す" },
      undoKeep: { type: "boolean", description: "gateUndo と一緒に。追いかけ・ナーチャリングの会社だけ戻す" },
      gateUndo: { type: "boolean", description: "関所で外した会社（没収の控え）を元の担当へ戻す。既定は下見・confirm=true で戻す" },
      expect: { type: "number", description: "gate を確定するときの下見の件数（n）" },
      relink: { type: "boolean", description: "古いリード（gateNone に出るもの。担当なし・保管のリストも）を、リスト管理のいまの行につなぎ直す。既定は下見（件数・つなぎ方・つながない理由・つないだら関所を通る数）。confirm=true と expect（下見の n）で実行。担当・履歴は変えない" },
      relinkUndo: { type: "string", description: "つなぎ直しを戻す：実行のときに返った runId（既定は下見・confirm=true で戻す）" },
      gateNone: { type: "boolean", description: "「かける」の関所で止まる古いリード（none＝リスト管理のいまの取り込みに行が無い）の調べ（読むだけ）。なぜ行が無いか・人ごと・リードソース・最後に触った日・守る印・いまの行につなぎ直せるか・選択肢ごとの件数" },
      noneRows: { type: "boolean", description: "gateNone と一緒に。1件ずつの一覧も返す（offset・limit で分けて読む）" },
      noneTsv: { type: "boolean", description: "gateNone と一緒に。一覧を短い形（タブ区切り・くり返す文字は dict の番号）で返す。offset・limit（最大1500）で分けて読む" },
      noneOnlyQ: { type: "boolean", description: "noneTsv と一緒に。いま「かける」に出うるリードだけ" },
      offset: { type: "number", description: "noneRows の読み始め" }, limit: { type: "number", description: "noneRows の件数（最大1000）" } } } },
  { name: "mochicall_flow", description: "【管理者だけ】リードの流れ7段（読み取り）。段ごとの件数・落ちた件数と理由の上位、ICP（点の付け方・帯）とアポ獲得条件のいまの設定、アポ確率の当たり具合（学び直しの結果・予測の帯ごとの実際のアポ率・これまでの学び直し）。",
    inputSchema: { type: "object", properties: { fresh: { type: "boolean", description: "覚えている数を使わずに数え直す" },
      where: { type: "string", description: "SF のリードの条件（SOQL の WHERE の中身。例：Status = 'アーカイブ' AND IsConverted = false）。入れると流れの件数の代わりに、そのリードを取り込まずにかけるリストの条件へ当て、何社かけられるか・条件ごとの落ちた会社数・1件ごとの落ちた理由を返す。5,000件まで" },
      offset: { type: "number", description: "where と一緒に。1件ごとの一覧の読み始め" }, limit: { type: "number", description: "where と一緒に。1件ごとの一覧の件数（既定0＝まとめだけ・最大1500）" } } } },
];

// ---- MOCHICALL の管理の道具で使う ----
//   画面の API の処理をそのまま呼ぶ（mccall.js の __mcCallApi。管理者かどうかもそこで呼んだ人の権限で見る）
async function mcApi(method, path, req, opt) {
  const f = globalThis.__mcCallApi;
  if (typeof f !== "function") throw new Error("MOCHICALL がまだ準備できていません。少し待ってからもう一度お試しください");
  return f(method, path, req, opt);
}
//   個人の電話・メールを返さない。社員のメール（kinbot のアカウント）は名前に、それ以外のメールと電話番号は伏せる
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![\w.:-])(?:\+81[-\s]?|0)\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}(?![\w.:-])/g;
//   電話・メール・担当者名の項目は、中身が文字のときだけ落とす（充足率の切り口「person」のように数を持つ項目は残す）
const PRIVATE_KEY = /^(phone|phones|tel|fax|mobile|email|emails|mail|mails|person|contact)$/i;
const isText = (x) => typeof x === "string" || (Array.isArray(x) && x.length > 0 && x.every((y) => typeof y === "string"));
export function hideAll(v, nm, depth = 0) {
  if (v == null || depth > 12) return v;
  if (typeof v === "string") return v.replace(EMAIL_RE, (e) => nm.get(e.toLowerCase()) || "（メールは伏せています）").replace(PHONE_RE, "（電話は伏せています）");
  if (typeof v !== "object" || v instanceof Date) return v;
  if (Array.isArray(v)) return v.map((x) => hideAll(x, nm, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) { if (PRIVATE_KEY.test(k) && isText(x)) continue; o[hideAll(k, nm, depth + 1)] = hideAll(x, nm, depth + 1); }
  return o;
}
async function safe(v) { return hideAll(v, await nameMap()); }

// 通話の文字起こしから、まだ分かっていない項目を埋める（2026-12-15 福井さん「トークの文字起こしから SF を自動で埋める。夕方に自動で」）。
//   読むのはこの道具を呼んだ Claude。kinbot のサーバーは AI を呼ばない。中身は server/mcfill.js（trFillList・trFillApply）
SHOBO_TOOLS.push({ name: "mochicall_transcript_fill", description: "【管理者だけ】MOCHICALL の通話の文字起こしから、リードのまだ分かっていない項目（選考開始時期・採用目標人数・採用区分・採用管理ツール・採用での LINE・採用担当者名）を埋め、SF のリードにも書く。"
  + "log を省くと一覧（読み取り）：days 日前から今までの、録音のある通話でまだ読んでいないもの。1件ずつ log・会社名・かけた人・ask（埋めてよい項目と、選べる値 opts／無いときの値 none）・transcript（文字起こし）。"
  + "log と values を渡すと書く：values は {項目の k: 値}。ask にある項目だけ・opts の文字そのまま（hires は数字、segments は配列）。文字起こしで相手がはっきり言ったことだけを入れ、推測はしない。分からない項目は入れない。"
  + "evidence に {k: 根拠になった発言の短い引用} を添える。既定は下見で何も書かない。confirm=true で書く。何も分からなかった通話も values={}・confirm=true で呼ぶと「読んだ」印が付き、次から一覧に出ない。"
  + "すでに分かっている項目・SF にすでに値がある項目は書き換えない。",
  inputSchema: { type: "object", properties: {
    days: { type: "number", description: "一覧：何日前からの通話を見るか（既定3・最大14）" },
    limit: { type: "number", description: "一覧：何件返すか（既定10・最大20）" },
    log: { type: "number", description: "書く：架電の記録の id（一覧の log）" },
    values: { type: "object", description: "書く：{k: 値}。例 {\"when\":\"6月\",\"hires\":3,\"segments\":[\"新卒\"],\"competitor\":\"利用している\"}" },
    evidence: { type: "object", description: "書く：{k: 根拠の発言の引用（200字まで）}" },
    confirm: { type: "boolean", description: "true のときだけ書く（既定は下見）" } } } });

// コール分析の「定性面」（2026-12-18 餌取さん「定性面の分析は自分の Claude で、Zoom Phone の分析内容のクオリティで出したい」）。
//   読むのはこの道具を呼んだ Claude。kinbot のサーバーは AI を呼ばない。中身は server/mccallqual.js（書いた分析は画面のコール分析→定性面に出る）
SHOBO_TOOLS.push({ name: "mochicall_callqual", description: "【管理者だけ】MOCHICALL のコール分析の「定性面」を作る道具。アポにならなかった通話の Zoom Phone の文字起こしを読み、人ごとに「①担当者につながるまで（phase=gate）」「②担当者につながったあと（phase=person）」で、アポにつながっていない行動を分析して書く。"
  + "期間は月（from・to は YYYY-MM。省くと今月）。使い方：(1) who を省くと一覧＝期間にかけた人（name・calls・段ごとの録音のある通話の数 recorded）。"
  + "(2) who（一覧の name）と phase を渡すと、その人・その段の、アポにならなかった通話の文字起こしを新しい順に返す（limit 既定15・最大30、chars は1通話の字数の上限 既定2500）。guide に見るところと書き方があるので、それに従って読む。"
  + "(3) who・phase・analysis を渡し confirm=true で書く。analysis は {overview: 全体のまとめ2〜3文, items: [{act: アポにつながっていない行動, why: なぜアポにつながらないか, fix: 次はこうする（言い方の例は「」で）, n: 当てはまった通話のおよその本数}]}（items は多いものから最大5つ）。n には読んだ通話の本数を入れる。"
  + "文字起こしに書かれていることだけを根拠にし、相手の会社名・人名は書かない。同じ人・段を書き直すと上書きされ、ほかの人・段はそのまま残る。全員分を作るときは、一覧の人ごとに gate と person の両方を読んで書く。",
  inputSchema: { type: "object", properties: {
    from: { type: "string", description: "開始月 YYYY-MM（省くと今月）" },
    to: { type: "string", description: "終了月 YYYY-MM（省くと開始月と同じ。12か月まで）" },
    who: { type: "string", description: "かけた人（一覧の name。メールでもよい）。省くと一覧" },
    phase: { type: "string", enum: ["gate", "person"], description: "gate＝①担当者につながるまで、person＝②担当者につながったあと" },
    limit: { type: "number", description: "読む：返す通話の数（既定15・最大30）" },
    chars: { type: "number", description: "読む：1通話の文字起こしの字数の上限（既定2500・500〜4000）" },
    analysis: { type: "object", description: "書く：{overview, items:[{act, why, fix, n}]}" },
    n: { type: "number", description: "書く：読んだ通話の本数" },
    confirm: { type: "boolean", description: "true のときだけ書く（既定は下見で何も書かない）" } } } });

SHOBO_TOOLS.push(INDUSTRY_INFER_TOOL);   // 例外：AI を使う（SHOBO の月の上限の残りを見て止まる）。管理者だけ

SHOBO_TOOLS.push(...KB_TOOLS);
SHOBO_TOOLS.push(...DEAL_TOOLS);   // リスト分配の変更・グループの追加・グループから配った会社の実績を読む／直す／足す（server/mcdealmcp.js）   // MOCHICA ナレッジ（vault を読むだけ・SF にも書かない）。SHOBO の人ならだれでも
SHOBO_TOOLS.push(LEAD_IMPORT_TOOL);

export async function shoboMcpCall(name, args, req) {
  const a = args || {};
  if (name.startsWith("kb_")) return kbCall(name, a);   // MOCHICA ナレッジ（2026-12-14 福井さん）
  if (["mochica_list_meetings", "mochica_get_meeting", "mochica_bales_leads", "mochica_sf_form", "sf_query"].includes(name)) return callTool(name, a, req);
  if (DEAL_TOOLS.some((t) => t.name === name)) return safe(await dealMcpCall(name, a, req));
  if (name === LEAD_IMPORT_TOOL.name) return safe(await leadImportCall(a, req));   // 電話・メールは伏せて返す
  if (name === "mochicall_sf_launch") return sfLaunchTool(a, req);
  if (name === "mochicall_case_share") return caseShareTool(a, req);
  if (name === "mochica_sf_stage_fill") return stageFillTool(a, req);
  if (name === "mochica_industry_infer") {
    // SF を読む人：MOCHICA の人は SF を連携していないことが多いので、SF の画面と同じ決め方（pickSfUser）→ 無ければ代理アカウント
    const H = mcpHooks.mochica || {};
    const owner = H.pickSfUser ? await H.pickSfUser(req.user) : String((await getSettings().catch(() => ({}))).sfProxyUser || req.user || "");
    return industryInferTool(a, req, owner);
  }
  if (name === "mochicall_report") {
    const run = globalThis.__mcRunReport;
    if (typeof run !== "function") throw new Error("MOCHICALL のレポートがまだ準備できていません。少し待ってからもう一度お試しください");
    const q = {};
    if (a.from) q.from = jstDay(a.from, ""); if (a.to) q.to = jstDay(a.to, "");
    if (a.by) q.by = String(a.by); if (a.user) q.user = String(a.user); if (a.list) q.list = String(a.list);
    return run(q, String(req.user || ""));
  }
  if (name === "mochicall_call_logs") {
    const from = dayStartUtc(jstDay(a.from, monthStart())), to = new Date(dayStartUtc(jstDay(a.to, today())).getTime() + 86400e3);
    const p = [from, to]; let w = "NOT g.undone AND g.created_at >= $1 AND g.created_at < $2";
    if (a.caller) { p.push(String(a.caller).toLowerCase()); w += ` AND lower(g.caller) = $${p.length}`; }
    if (a.outcome) { p.push(String(a.outcome)); w += ` AND g.outcome = $${p.length}`; }
    if (a.list) { p.push(parseInt(a.list, 10)); w += ` AND g.list_id = $${p.length}`; }
    if (a.q) { p.push(`%${String(a.q)}%`); w += ` AND (l.company ILIKE $${p.length} OR g.memo ILIKE $${p.length})`; }
    p.push(Math.min(2000, Math.max(1, parseInt(a.limit, 10) || 300)));
    const { rows } = await P().query(`SELECT g.id, g.created_at, g.caller, g.reach, g.outcome, g.reason, g.memo, g.next_at, g.apo_at, g.hearing, g.product,
        l.company, l.person, l.phone, l.sf_lead_id, g.list_id, c.name AS list_name
      FROM mc_call_logs g LEFT JOIN mc_call_leads l ON l.id = g.lead_id LEFT JOIN mc_call_lists c ON c.id = g.list_id
      WHERE ${w} ORDER BY g.created_at DESC LIMIT $${p.length}`, p);
    const nm = await nameMap();
    return { from: jstDay(a.from, monthStart()), to: jstDay(a.to, today()), count: rows.length, items: rows.map((r) => ({ ...r, caller_name: nm.get(String(r.caller || "").toLowerCase()) || r.caller })) };
  }
  if (name === "mochicall_lists") {
    const { rows } = await P().query(`SELECT c.id, c.name, c.biz, c.members, c.closed, c.created_at,
        count(l.id)::int AS leads, count(l.id) FILTER (WHERE l.done)::int AS done, count(l.id) FILTER (WHERE NOT l.done)::int AS remaining,
        count(l.id) FILTER (WHERE NOT l.done AND l.next_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') + interval '1 day') AT TIME ZONE 'Asia/Tokyo')::int AS due_today,
        count(l.id) FILTER (WHERE l.last_outcome = 'apo')::int AS apo, max(l.last_at) AS last_call_at
      FROM mc_call_lists c LEFT JOIN mc_call_leads l ON l.list_id = c.id
      ${a.closed ? "" : "WHERE NOT c.closed"} GROUP BY c.id ORDER BY c.id`);
    return { count: rows.length, items: rows };
  }
  if (name === "mochicall_transcript_fill") {
    if (a.log != null) return safe(await mcApi("POST", "/api/mccall/fill/transcript", req, { body: { log: a.log, values: a.values || {}, evidence: a.evidence || {}, confirm: a.confirm === true } }));
    return safe(await mcApi("GET", "/api/mccall/fill/transcript", req, { query: { days: String(a.days || 3), limit: String(a.limit || 10) } }));
  }
  if (name === "mochicall_callqual") {
    const from = String(a.from || "").trim(), to = String(a.to || a.from || "").trim();
    if (a.analysis != null) {
      if (a.confirm !== true) return { note: "下見です。まだ書いていません。confirm=true を付けて呼ぶと、画面のコール分析→定性面に出ます", who: a.who, phase: a.phase, analysis: a.analysis };
      return safe(await mcApi("PUT", "/api/mccall/callqual/member", req, { body: { from, to, who: a.who, phase: a.phase, analysis: a.analysis, n: a.n } }));
    }
    const q = { from, to };
    if (a.who) Object.assign(q, { who: String(a.who), phase: String(a.phase || ""), limit: String(a.limit || 15), chars: String(a.chars || 2500) });
    return safe(await mcApi("GET", "/api/mccall/callqual/source", req, { query: q }));
  }
  if (name === "mochicall_fill_stats") {
    return safe(await mcApi("GET", "/api/mccall/fill/stats", req, { query: { scope: a.scope === "all" ? "all" : "call", ...(a.fresh ? { fresh: "1" } : {}) } }));
  }
  if (name === "mochicall_mql") {
    const act = String(a.action || "status");
    if (act === "refresh") return mcApi("POST", "/api/mccall/mql/refresh", req, a.force ? { query: { force: "1" } } : {});
    if (act === "out") {
      const q = { limit: String(Math.min(500, Math.max(0, parseInt(a.limit, 10) || 50))) };
      if (a.list) q.list = String(parseInt(a.list, 10) || 0);
      if (a.member) q.member = String(a.member);
      const r = await mcApi("GET", "/api/mccall/mql/out", req, { query: q });
      return safe({ gate: r.gate, total: r.total, unjudged: r.unjudged, out: r.out, why: r.why, shown: (r.rows || []).length,
        rows: (r.rows || []).map((x) => ({ id: x.id, company: x.company, member: x.assigned_to, list_id: x.list_id, list: x.list, why: x.labels, until: x.until, at: x.at })) });
    }
    if (act !== "status") throw new Error("action は status・out・refresh のどれかにしてください");
    return safe(await mcApi("GET", "/api/mccall/mql/status", req, {}));
  }
  if (name === "mochicall_rebuild_check") {
    //   画面の API と同じ処理（管理者かどうかも mcApi で見る）。重い計算は裏で作り、夜の窓の外では前回の結果だけ返す
    //   行に番号を付ける作業（段階1）：check=row_id で進み具合と新旧の結合の件数の一致を見る。rowLink と confirm=true で読み先のフラグを変える（新にできるのは一致しているときだけ）
    if (a.rowLink) {
      if (a.confirm !== true) return { note: "読み先のフラグを変えます。confirm=true を付けて呼んでください（先に check=row_id で一致を確かめる）", rowLink: a.rowLink };
      return safe(await mcApi("PUT", "/api/mccall/rowid/mode", req, { body: { mode: a.rowLink } }));
    }
    if (a.check === "row_id") return safe(await mcApi("GET", "/api/mccall/rowid", req, { query: { check: "1" } }));
    //   段階2：会社の番号。companyRead・ownerPrefer は confirm=true のときだけ変える（company にできるのは check=company_id が ok のときだけ）
    if (a.companyRead) {
      if (a.confirm !== true) return { note: "統合リードのまとめ方のフラグを変えます。confirm=true を付けて呼んでください（先に check=company_id で ok を確かめる）", companyRead: a.companyRead };
      return safe(await mcApi("PUT", "/api/mccall/company/mode", req, { body: { mode: a.companyRead } }));
    }
    if (a.ownerPrefer) {
      if (a.confirm !== true) return { note: "hold と handoff が別の人を指す会社の担当の決めを変えます。confirm=true を付けて呼んでください", ownerPrefer: a.ownerPrefer };
      return safe(await mcApi("PUT", "/api/mccall/company/owner-prefer", req, { body: { prefer: a.ownerPrefer } }));
    }
    if (a.check === "company_id") return safe(await mcApi("GET", "/api/mccall/company", req, { query: { check: "1" } }));
    //   会社データの正規化（2026-12-14）：数字を返すだけ。fresh=true なら、法人番号の取り込み（今週まだなら）と組み立てを裏で始める
    if (a.check === "edinet") {
      const started = a.fresh ? await mcApi("POST", "/api/mccall/edinet/import", req, { query: a.force ? { force: "1" } : {}, body: {} }) : null;
      return safe({ ...(started ? { started } : {}), ...(await mcApi("GET", "/api/mccall/edinet", req, {})) });
    }
    if (a.check === "normalize") {
      if (a.sample) return safe(await mcApi("GET", "/api/mccall/normalize/sample", req, { query: { kind: String(a.sample), ...(a.seed != null ? { seed: String(a.seed) } : {}), ...(a.n != null ? { n: String(a.n) } : {}), ...(a.offset != null ? { offset: String(a.offset) } : {}), ...(Array.isArray(a.ids) && a.ids.length ? { ids: a.ids.join(",") } : {}) } }));
      if (a.fresh) {
        const q = a.force ? { force: "1" } : {};
        const h = await mcApi("GET", "/api/mccall/houjin", req, {});
        const started = (h && h.needImport) ? await mcApi("POST", "/api/mccall/houjin/import", req, { query: q, body: { thenNormalize: true } }) : await mcApi("POST", "/api/mccall/normalize/step", req, { query: q, body: {} });
        return safe({ started, check: await mcApi("GET", "/api/mccall/normalize", req, { query: { check: "1" } }) });
      }
      return safe(await mcApi("GET", "/api/mccall/normalize", req, { query: { check: "1" } }));
    }
    const q = {}; if (a.fresh) q.fresh = "1"; if (a.force) q.force = "1"; if (a.shareMax != null) q.shareMax = String(a.shareMax); if (a.cap != null) q.cap = String(a.cap);
    return safe(await mcApi("GET", "/api/mccall/rebuild-check", req, { query: q }));
  }
  if (name === "mochicall_sf_launch_trial") {
    //   重い試しは裏で作る（待つと時間切れ・502 になった 2026-12-01）。この道具はすぐ返す
    if (a.stop) return safe(await mcApi("POST", "/api/mccall/sf-launch/plan/stop", req, {}));
    const r = await mcApi("GET", "/api/mccall/sf-launch/plan", req, { query: { bg: "1", ...(a.fresh ? { fresh: "1" } : {}), ...(a.force ? { force: "1" } : {}) } });
    const j = r.job || {};
    const progress = { running: !!j.running, phase: j.phase || "", done: j.done || 0, total: j.total || 0, elapsedSec: j.elapsedSec, startedAt: j.startedAt, by: j.by, error: r.startError || j.error || "", stopped: !!j.stopped, resultAt: j.resultAt, resultAgeMin: j.resultAgeMin,
      ...(j.running && j.timing ? { phases: j.timing.phases } : {}) };   // 作っている途中：ここまでの段階ごとの秒
    if (!r.ready) {
      //   resume：作っている途中の再起動で消えて、自動の作り直しを待っているとき（夜の窓が開いたら始まる）
      return safe({ dryRun: true, state: j.running ? "作成中" : r.resume && r.resume.waiting ? "再起動で消えたので作り直しを待っています" : j.error ? "止まりました" : "まだありません", progress, server: r.server, resume: r.resume || null,
        note: j.running ? "試しを裏で作っています。数分おいて、もう一度この道具を呼ぶと結果が出ます" : r.startError ? r.startError : r.resume ? r.resume.note : j.error ? `前回は止まりました：${j.error}。もう一度呼ぶと作り直します` : "もう一度呼ぶと作り始めます" });
    }
    const L = r.labels || {}; const lab = (k) => (L[k] && (L[k].label || L[k])) || k;
    const samples = [];
    for (const [k, arr] of Object.entries(r.samples || {})) for (const x of arr || []) samples.push({ action: k, actionLabel: lab(k), company: x.company, why: x.why, list: x.list, src: x.src, word: x.word, gyokai: x.gyokai, hitType: x.hitType, hitCompany: x.hitCompany });
    //   見本は「作る」「結びつける」を先に、合わせて10件
    const order = (k) => (k === "create" ? 0 : k === "link" ? 1 : 2);
    samples.sort((x, y) => order(x.action) - order(y.action));
    return safe({ dryRun: true, state: j.running ? "前回の結果（新しい試しを作成中）" : r.restored ? `前回の結果（再起動の前に作って残したもの・${r.resultAgeMin}分前）` : r.stale ? `前回の結果（10分より古い・${r.resultAgeMin}分前）` : "最新", progress, server: r.server, at: r.at, targets: r.targets, count: Object.entries(r.count || {}).map(([k, n]) => ({ k, label: lab(k), n })).sort((x, y) => y.n - x.n),
      //   いつ作った結果か（何分前か）・再起動の前に作って DB から戻したものか・段階ごとにかかった秒・作りかけで消えて作り直しを待っているか（2026-12-02）
      resultAt: r.resultAt, resultAgeMin: r.resultAgeMin, restored: !!r.restored, timing: r.timing, resume: r.resume || null,
      bySrc: r.bySrc, indBy: r.indBy, indSamples: r.indSamples,
      //   業種の決め方の3つの分け（寄せた・そのまま書いた・空なので作らない）の件数と、言葉 → 書く値の見本（多い順に20種類）（2026-12-05）
      indHow: r.indHow,
      //   テスト・練習・確認用・見出しの行として作らないものの件数と見本（会社名と理由。多い順に20種類）（2026-12-05）
      testRows: r.testRows,
      //   リード元の決め方（BALES のリード元から／アウトバウンドにした など）の件数・見本・寄せられなかった言葉と、SF の選択肢（制限つきか・いま選べる値）（2026-12-02）
      source: r.source, sourceValues: r.sourceValues, industries: r.industries, needIndustry: (r.needIndustry || []).map((g) => ({ word: g.word, n: g.n, gyokai: g.gyokai, cands: (g.cands || []).slice(0, 5), examples: g.examples })),
      //   作れないので外した項目（SF の describe で見えない・createable でない。2026-12-06）
      dropFields: r.dropFields || [], fieldsChecked: r.fieldsChecked,
      samples: samples.slice(0, 10), sf: r.sf, dropped: r.dropped, launch: r.launch, note: "これは試しです。SF には何も書いていません。実行は mochicall_sf_launch_run（下見のあと confirm=true）" });
  }
  if (name === "mochicall_sf_launch_run") {
    //   画面の API と同じ処理（管理者かどうかも mcApi で見る）。下見・止める・実行のどれも、管理者でなければここで断られる
    if (a.stop) { const r = await mcApi("POST", "/api/mccall/sf-launch/stop", req, {}); return { stopping: !!r.stopping, cancelledQueue: !!r.cancelled, note: r.stopping || r.cancelled ? "止めました（いま作っている1件が終わったところで止まります。作ったリードはそのまま）" : "動いている実行も控えもありませんでした" }; }
    if (a.confirm === true) {
      const body = {}; if (a.limit != null) body.limit = a.limit;
      const r = await mcApi("POST", "/api/mccall/sf-launch/run/grant", req, { body });
      return safe({ ...r, note: r.running ? "いま実行中です（二重には始めません）。下見で様子を見てください" : r.queued ? `夜の窓の外なので控えました。${(r.window || {}).label || "夜の窓"}が開いたら自動で始まります` : "始めました。下見（confirm なし）で進み具合と結果を見られます" });
    }
    const r = await mcApi("GET", "/api/mccall/sf-launch/run/preview", req, {});
    return safe({ ...r, note: "これは下見です。SF にも DB にも何も書いていません。実行は confirm=true（limit で件数）、止めるのは stop=true" });
  }
  if (name === "mochicall_alloc_check") {
    await mcApi("GET", "/api/mccall/people", req, {});   // 管理者かどうかを画面の API と同じ決まりで確かめる（管理者でなければここで断られる）
    if (a.roleUndo) return safe(await roleDealUndo(String(a.roleUndo)));
    if (a.gateUndo) return safe(await gateUndo({ confirm: a.confirm === true, since: a.undoSince || null, until: a.undoUntil || null, keep: a.undoKeep === true, expect: a.expect }));
    //   道具の引数の一覧が古いと、一覧に無い引数は文字（"true"・"700"）で届くので、文字でも受ける（2026-12-16）
    const on = (v) => v === true || v === "true";
    if (on(a.gateNone)) return safe(await noneAudit({ rows: on(a.noneRows), offset: Number(a.offset) || 0, limit: Number(a.limit) || undefined, tsv: on(a.noneTsv), onlyQ: on(a.noneOnlyQ) }));
    if (a.relinkUndo) return safe(await relinkUndo({ runId: String(a.relinkUndo), confirm: a.confirm === true, by: String(req.user || "") }));
    if (on(a.relink)) return safe(await relinkRun({ confirm: a.confirm === true, expect: a.expect, by: String(req.user || "") }));
    if (a.gate) return safe(await gateSweep({ confirm: a.confirm === true, expect: a.expect, by: String(req.user || ""), hard: a.gateHard === true, anytime: a.gateAnytime === true }));
    if (a.roleDeal) { const opt = a.roleMode === "top" ? { mode: "top" } : {};   // roleMode=top：重永さんの分だけ、母集団の割合に近づけてアポ確率の高い会社に入れ替える（2026-12-15）
      return safe(a.confirm === true ? await roleDealRun({ by: String(req.user || ""), opt }) : await roleDealPreview(opt)); }
    if (a.restoreConnect) return safe(await restoreConnect({ confirm: a.confirm === true }));
    if (a.redeal === true) return safe({ ...(await allocCheck({ redeal: true })), roleDeal: await roleDealPreview().catch((e) => ({ error: e.message })) });   // 道具の引数の一覧が古くても役割の下見を読めるように
    return safe(await allocCheck({ redeal: a.redeal !== false }));
  }
  if (name === "mochicall_usage") {
    const q = {};
    if (a.from) q.from = jstDay(a.from, ""); if (a.to) q.to = jstDay(a.to, "");
    if (a.max != null) q.max = String(a.max); if (a.scope === "all") q.scope = "all";
    return safe(await mcApi("GET", "/api/mccall/usage", req, { query: q }));
  }
  if (name === "mochicall_people") {
    const r = await mcApi("GET", "/api/mccall/people", req, {});
    const nm = await nameMap();
    const nameOf = (e) => nm.get(String(e || "").toLowerCase()) || "（kinbot に名前の無いアカウント）";
    const view = (x) => ({ kind: x.kind, kindLabel: x.kindLabel, key: x.key, label: x.label, registered: !!x.email, user: x.email ? nameOf(x.email) : "",
      candidates: x.email ? 0 : Number(x.guessN) || 0, candidate: !x.email && x.guessN === 1 && x.guess ? nameOf(x.guess) : "" });
    const act = String(a.action || "list");
    if (act === "list") {
      const rows = (r.rows || []).map(view);
      return { count: rows.length, registered: rows.filter((x) => x.registered).length, oneCandidate: rows.filter((x) => !x.registered && x.candidates === 1).length, rows };
    }
    if (act !== "register") throw new Error("action は list・register のどちらかにしてください");
    const want = Array.isArray(a.rows) ? a.rows.slice(0, 50) : [];
    if (!want.length) throw new Error("登録する行（rows：kind と key）を指定してください。先に action=list で確かめてください");
    const out = [];
    for (const w of want) {
      const x = (r.rows || []).find((y) => y.kind === String((w && w.kind) || "") && y.key === String((w && w.key) || ""));
      if (!x) { out.push({ kind: w && w.kind, key: w && w.key, done: false, why: "名簿にその行がありません" }); continue; }
      if (x.email) { out.push({ ...view(x), done: false, why: "もう登録されています" }); continue; }
      //   名前で1人だけに当たったときだけ登録する（複数・無しは人が画面で選ぶ）
      if (x.guessN !== 1 || !x.guess) { out.push({ ...view(x), done: false, why: x.guessN > 1 ? `名前で ${x.guessN} 人に当たるので登録しません（画面で選んでください）` : "名前で当たる人がいないので登録しません" }); continue; }
      await mcApi("PUT", "/api/mccall/people", req, { body: { kind: x.kind, key: x.key, email: x.guess } });
      out.push({ ...view(x), registered: true, user: nameOf(x.guess), candidates: 0, candidate: "", done: true });
    }
    return { done: out.filter((x) => x.done).length, skipped: out.filter((x) => !x.done).length, rows: out };
  }
  if (name === "mochicall_flow" && String(a.where || "").trim()) return safe(await flowJudgeTool(a, req));
  if (name === "mochicall_flow") {
    const [f, m] = await Promise.all([
      mcApi("GET", "/api/mccall/flow", req, { query: a.fresh ? { fresh: "1" } : {} }),
      mcApi("GET", "/api/mccall/apo/model", req, {}).catch((e) => ({ error: e.message })),
    ]);
    const apo = m.error ? { error: m.error } : m.model === null ? { note: m.note } : { made_at: m.made_at, n: m.n, pos: m.pos, base: m.base, check: m.check,
      feats: (m.feats || []).map((x) => ({ k: x.k, label: x.label, w: x.w, wl: x.wl, wp: x.wp })), prior: m.prior || null, history: (m.history || []).slice(0, 10) };
    return safe({ at: f.at, total: f.total, uni: f.uni, steps: f.steps, defs: f.defs, cfgErr: f.cfgErr, cfg: f.cfg, cfgBy: f.cfgBy, cfgAt: f.cfgAt, apo });
  }
  throw new Error(`道具が見つかりません: ${name}`);
}

// ---- SF のリードをかけるリストの条件に当てる（mochicall_flow の where。2026-12-22 福井さん）----
//   読むだけ。SF を読む権限は sf_query と同じ道を通す。一覧は文字が多いので、理由を番号（dict）にした短い形で分けて返す
async function flowJudgeTool(a, req) {
  const where = String(a.where).trim();
  if (/\b(order\s+by|limit|offset|group\s+by)\b/i.test(where.replace(/'(?:[^'\\]|\\.)*'/g, "''"))) throw new Error("where には条件だけを入れてください（ORDER BY・LIMIT などは付けられません）");
  const leads = []; let last = "";
  for (let i = 0; i < 4; i++) {
    const q = await callTool("sf_query", { soql: `SELECT Id, Company FROM Lead WHERE (${where})${last ? ` AND Id > '${last}'` : ""} ORDER BY Id LIMIT 2000` }, req);
    const rs = q.records || []; if (!rs.length) break;
    for (const r of rs) leads.push({ id: r.Id, company: r.Company });
    last = rs[rs.length - 1].Id;
    if (rs.length < 2000) break;
  }
  if (!leads.length) return { leads: 0, note: "条件に当たるリードが SF にありません" };
  if (leads.length > 5000) throw new Error("条件に当たるリードが 5,000件を超えています。条件を足して絞ってください");
  const r = await mcApi("POST", "/api/mccall/flow/judge", req, { body: { leads } });
  if (r.waiting) return r;
  const { rows, ok, ...sum } = r;
  const lim = Math.min(Math.max(parseInt(a.limit, 10) || 0, 0), 1500), off = Math.max(parseInt(a.offset, 10) || 0, 0);
  if (!lim) return sum;
  const dict = [], no = (w) => { let i = dict.indexOf(w); if (i < 0) i = dict.push(w) - 1; return i; };
  const one = (s) => String(s || "").replace(/[\t\r\n]+/g, " ");
  return { ...sum, cols: "SFのリードID・会社名・判定した行の会社名（同じなら空）・かけられる=1／見つからない=?・最初の理由（dict の番号）・当たった条件の全部（dict の番号）", dict,
    rows: rows.slice(off, off + lim).map((x) => [x.id, one(x.company), x.cn && x.cn !== x.company ? one(x.cn) : "", !x.found ? "?" : x.callable ? 1 : 0, x.drop ? no(x.drop) : "", x.all.map(no).join(",")].join("\t")),
    next: off + lim < rows.length ? off + lim : null };
}

// ---- SF の商談の立ち上げ（mochicall_sf_launch）----
//   MOCHICALL の立ち上げ（アポの記録ごと）を、会社名やリードからでも呼べるようにする。中身は画面の「立ち上げる」の API をそのまま呼ぶ
//   （空の必須項目の埋め・重複のときの付け先・FS への知らせが画面と同じになるように）。コンバートは取り消せないので、既定は試し
async function sfLaunchTool(a, req) {
  const p = []; let w = "g.outcome = 'apo' AND NOT g.undone";
  if (a.log) { p.push(parseInt(a.log, 10) || 0); w += ` AND g.id = $${p.length}`; }
  else if (a.lead) { p.push(parseInt(a.lead, 10) || 0); w += ` AND l.id = $${p.length}`; }
  else if (a.sfLeadId) { p.push(String(a.sfLeadId).replace(/[^A-Za-z0-9]/g, "")); w += ` AND l.sf_lead_id = $${p.length}`; }
  else if (String(a.company || "").trim().length >= 2) { p.push(`%${String(a.company).trim()}%`); w += ` AND l.company ILIKE $${p.length}`; }
  else throw new Error("log・lead・sfLeadId・company（2文字以上）のどれかで、立ち上げるリードを指定してください");
  const { rows } = await P().query(`SELECT g.id, g.created_at, g.apo_at, g.caller, g.sf_launch, l.id AS lead_id, l.company, l.sf_lead_id
    FROM mc_call_logs g JOIN mc_call_leads l ON l.id = g.lead_id WHERE ${w} ORDER BY g.created_at DESC LIMIT 30`, p);
  if (!rows.length) throw new Error("その指定に当たるアポの記録が MOCHICALL にありません（取り消したアポは数えません）。立ち上げはアポを記録したリードだけできます。アポの記録が無い会社は SF の画面で立ち上げてください");
  //   何社にも当たったら、勝手に選ばない（取り消せないため）。会社ごとにいちばん新しいアポを候補として返す
  const leads = new Map(); for (const r of rows) if (!leads.has(r.lead_id)) leads.set(r.lead_id, r);
  const nm = await nameMap();
  const view = (r) => ({ log: r.id, lead: r.lead_id, company: r.company, sfLeadId: r.sf_lead_id || "", アポを取った日: r.created_at, 商談の日: r.apo_at, アポを取った人: nm.get(String(r.caller || "").toLowerCase()) || r.caller,
    立ち上げ: r.sf_launch ? (r.sf_launch.ok ? `済み${r.sf_launch.oppName ? `（${r.sf_launch.oppName}）` : ""}` : `できなかった：${r.sf_launch.reason || ""}`) : "まだ" });
  if (leads.size > 1) return { 立ち上げた: false, 候補: [...leads.values()].slice(0, 10).map(view), メモ: `${leads.size}社に当たりました。どの会社か決めて、log か lead を指定してもう一度呼んでください` };
  const g = rows[0];
  const r = await mcApi("POST", "/api/mccall/logs/:id/sf-launch", req, { params: { id: String(g.id) }, body: { dryRun: !a.confirm } });
  const base = { 対象: view(g) };
  if (r && r.done) return safe({ ...base, 立ち上げた: false, すでに立ち上げ済み: true, 商談: r.oppName || "", 商談のId: r.oppId || "", url: r.url || "" });
  if (!r || !r.ok) return safe({ ...base, 立ち上げた: false, 理由: (r && r.reason) || "立ち上げられませんでした" });
  if (r.dryRun) return safe({ ...base, 立ち上げた: false, 試し: true, 商談名: r.oppName, 所有者_担当FS: r.fs, 主キャンペーンソース: r.src, インターン生: r.intern || "（なし）", 注意: r.warn && r.warn.length ? r.warn : undefined,
    次にすること: "これは試しです（SF には書いていません）。中身を人に見せて「はい」をもらってから、confirm=true でもう一度呼ぶと立ち上げます。コンバートは取り消せません" });
  console.log(`[shobo-mcp] SF の商談を立ち上げました：記録 ${g.id} ${g.company} → ${r.oppName || ""}（${r.oppId || ""}）by ${req.user}`);
  return safe({ ...base, 立ち上げた: true, すでに立ち上げ済みだった: !!r.already, 商談: r.oppName || "", 商談のId: r.oppId || "", ステージ: r.stage || "", 所有者_担当FS: r.fs || "", url: r.url || "", 注意: r.warn && r.warn.length ? r.warn : undefined });
}

// ---- 案件共有（mochicall_case_share）----
//   選択肢・既定値・必須は、kinbot の案件共有の窓（public/caseshare.js）と同じにする（窓とずれると、フォームで選び直しになるため）
const CS_FORM = "https://docs.google.com/forms/d/e/1FAIpQLScangZkXBazmLi1Amc7RM-xPtsyhKLdhn3rWO8P225_9QeLYw/viewform";
//   設定（settings.caseShareEntries）が読めないときだけ使う、フォームの欄の番号（index.js の CASE_SHARE_ENTRIES_DEFAULT と同じ）
const CS_ENTRIES = {
  company: "entry.1241162822", url: "entry.1946171077", person: "entry.783636178", phone: "entry.97515935", email: "entry.1356576020",
  field: "entry.1254828682", job: "entry.1006096460", place: "entry.1148810111", attr: "entry.136992332", to: "entry.814516665",
  desk: "entry.1016291198", date: "entry.1929083812", when: "entry.1690898190", how: "entry.1954965802", price: "entry.114055248",
};
const CS_OPT = {
  field: ["新卒採用(媒体)", "新卒採用(紹介)", "中途採用(媒体)", "二次店希望(PS)", "中途採用(紹介)/未経験OK", "中途採用(紹介)/未経験OK （Bee）", "中途採用(紹介)/経験必須", "アルバイト採用", "派遣利用（オフィスワーク）", "派遣利用（介護）", "派遣利用（その他）", "業務委託", "ツール制作（Web、パンフレット、スライド、動画など）", "どこでもオープンカンパニー", "Bスポンサーズ（高卒採用）"],
  attr: ["ユーザー", "今期ユーザー", "新規"],
  desk: ["事務局対応不要（自身で共有先へ連携済み）", "事務局対応必要（共有先と事前に接続希望）", "事務局対応必要（事務局側で担当者調整次第、先方へ直接連絡でOK）"],
  when: ["すぐに", "1ヶ月以内", "3ヶ月以内", "半年以内", "常時", "27卒", "28卒", "不明"],
  how: ["1名", "2-5名", "6-10名", "11名以上", "不明"],
};
const CS_LABEL = { company: "クライアント企業名", url: "企業URL", person: "先方担当者名", phone: "先方の電話番号", email: "先方のメールアドレス", field: "想定分野", job: "募集職種", place: "募集勤務地",
  attr: "共有元企業の属性", to: "共有先となる営業担当", desk: "事務局対応", date: "商談予定日時", when: "希望採用/稼働時期", how: "希望採用/稼働人数", price: "希望採用/稼働単価" };
const CS_REQ = ["company", "url", "person", "phone", "email", "field", "job", "place", "attr", "to", "desk", "when"];
import { PREFS as CS_PREFS } from "./mcconst.js";   // 中身は server/mcconst.js（決まった言葉の一覧。前は同じ47の写し）
//   会社名の比べ方：法人の種類と空白を除く（「株式会社〇〇」と「〇〇」を同じ会社とみなす）
const csCo = (s) => String(s || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|\(株\)|\s/g, "").trim();
//   人目に出る値なので、長さに上限を付け、改行・タグを落とす
const csText = (v, max = 300) => String(v == null ? "" : v).replace(/<[^>]*>/g, " ").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
//   リードの data（Bales・SF などから取り込んだ項目）から、項目名で URL・メール・住所を探す（取り込み元ごとに名前が違うため）
function csFromData(data) {
  const o = {}; if (!data || typeof data !== "object") return o;
  for (const [k, v0] of Object.entries(data)) {
    if (typeof v0 !== "string" || !v0.trim() || v0.length > 300) continue;
    const v = v0.trim(), kk = String(k).toLowerCase();
    if (!o.email && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v) && /mail|メール/.test(kk)) o.email = v;
    else if (!o.url && /^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(v) && /url|website|hp|ホームページ|サイト/.test(kk)) o.url = v;
    else if (!o.address && /住所|所在地|address|street|都道府県|state/.test(kk) && CS_PREFS.some((p) => v.includes(p))) o.address = v;
  }
  return o;
}
async function caseShareTool(a, req) {
  if (!req.user) throw new Error("ログインが必要です");
  const v = a.values && typeof a.values === "object" ? a.values : {};
  const out = {}, src = {};
  const put = (k, val, from) => { val = csText(val); if (val && !out[k]) { out[k] = val; src[k] = from; } };
  // 1) MOCHICALL のリード（いちばん確か：その会社にかけたときの担当者・電話）
  let lead = null;
  if (a.lead) lead = (await P().query(`SELECT id, company, person, phone, sf_lead_id, data FROM mc_call_leads WHERE id = $1`, [parseInt(a.lead, 10) || 0])).rows[0] || null;
  else if (csCo(a.company).length >= 2) {
    //   同じ会社の行がいくつもあるときは、担当者名が入っている新しい行を使う
    const { rows } = await P().query(`SELECT id, company, person, phone, sf_lead_id, data FROM mc_call_leads
      WHERE replace(replace(replace(company,'株式会社',''),' ',''),'　','') ILIKE '%' || $1 || '%'
      ORDER BY (coalesce(person,'') <> '') DESC, id DESC LIMIT 5`, [csCo(a.company)]);
    lead = rows[0] || null;
  }
  const company = csText(a.company) || (lead && lead.company) || "";
  if (csCo(company).length < 2) throw new Error("company（会社名・2文字以上）か lead（MOCHICALL のリードの id）で、案件共有する会社を指定してください");
  put("company", company, a.company ? "指定" : "MOCHICALL");
  let address = "";
  if (lead) {
    const d = csFromData(lead.data);
    put("person", lead.person, "MOCHICALL"); put("phone", lead.phone, "MOCHICALL"); put("email", d.email, "MOCHICALL"); put("url", d.url, "MOCHICALL");
    if (d.address) { address = d.address; src.place = "MOCHICALL"; }
  }
  // 2) アポ一覧・kincall（kinbot の案件共有の窓と同じ探し方）
  const loc = await caseSharePrefillLocal(company, csText(v.email)).catch(() => ({}));
  if (loc.apo) { put("person", loc.apo.name, "アポ一覧"); put("email", loc.apo.email, "アポ一覧"); put("phone", loc.apo.phone, "アポ一覧"); }
  if (loc.lead) { put("person", loc.lead.name, "kincall"); put("phone", loc.lead.phone, "kincall"); put("email", loc.lead.email, "kincall"); put("url", loc.lead.url, "kincall");
    if (!address && loc.lead.address) { address = loc.lead.address; src.place = "kincall"; } }
  // 3) Salesforce（読むだけ）：まだ空の欄があるときだけ聞く
  let sfNote = "";
  if (!out.person || !out.phone || !out.email || !out.url || !address) {
    try {
      const H = mcpHooks.mochica || {};
      const sfU = H.pickSfUser ? await H.pickSfUser(req.user) : null;
      if (sfU) {
        const q = csCo(company).replace(/\\/g, "").replace(/'/g, "\\'").replace(/[%_]/g, "");
        if (lead && lead.sf_lead_id && /^00Q[A-Za-z0-9]{12,15}$/.test(lead.sf_lead_id)) {
          const ld = ((await sfQuery(sfU, `SELECT Name, Email, Phone, MobilePhone, Website, State, City, Street FROM Lead WHERE Id = '${lead.sf_lead_id}'`).catch(() => ({}))).records || [])[0];
          if (ld) { put("person", ld.Name, "SFリード"); put("email", ld.Email, "SFリード"); put("phone", ld.Phone || ld.MobilePhone, "SFリード"); put("url", ld.Website, "SFリード");
            if (!address) { address = [ld.State, ld.City, ld.Street].filter(Boolean).join(""); if (address) src.place = "SFリード"; } }
        }
        if (q.length >= 2 && (!out.person || !out.phone || !out.email || !out.url || !address)) {
          const acc = ((await sfQuery(sfU, `SELECT Id, Website, Phone, BillingState, BillingCity, BillingStreet FROM Account WHERE Name LIKE '%${q}%' ORDER BY LastModifiedDate DESC LIMIT 1`).catch(() => ({}))).records || [])[0];
          if (acc) {
            put("url", acc.Website, "SF取引先"); put("phone", acc.Phone, "SF取引先");
            if (!address) { address = [acc.BillingState, acc.BillingCity, acc.BillingStreet].filter(Boolean).join(""); if (address) src.place = "SF取引先"; }
            const ct = ((await sfQuery(sfU, `SELECT Name, Email, Phone, MobilePhone FROM Contact WHERE AccountId = '${String(acc.Id).replace(/[^A-Za-z0-9]/g, "")}' ORDER BY LastModifiedDate DESC LIMIT 1`).catch(() => ({}))).records || [])[0];
            if (ct) { put("person", ct.Name, "SF取引先責任者"); put("email", ct.Email, "SF取引先責任者"); put("phone", ct.Phone || ct.MobilePhone, "SF取引先責任者"); }
          }
        }
      }
    } catch (e) { sfNote = `SF は読めませんでした（${csText(e.message, 120)}）`; }
  }
  // 4) 人・文字起こしから決めた値は、自動で埋めた値より優先
  const bad = [];
  for (const k of ["company", "url", "person", "phone", "email", "job", "place", "price"]) if (csText(v[k])) { out[k] = csText(v[k], k === "job" ? 500 : 300); src[k] = "指定"; }
  if (!out.place && address) { const pf = CS_PREFS.find((p) => address.includes(p)); if (pf) out.place = pf; else delete src.place; } else if (!out.place) delete src.place;
  if (out.url && !/^https?:\/\//i.test(out.url)) out.url = "https://" + out.url;
  //   選ぶ欄：選択肢に無い値は入れない（フォームで「その他」扱いになり、事務局が読み違えるため）
  const fields = (Array.isArray(v.field) ? v.field : v.field ? [v.field] : []).map((x) => csText(x));
  const okF = fields.filter((x) => CS_OPT.field.includes(x)), ngF = fields.filter((x) => !CS_OPT.field.includes(x));
  if (ngF.length) bad.push(`想定分野「${ngF.join("・")}」は選択肢にありません`);
  for (const k of ["attr", "desk", "when", "how"]) {
    const x = csText(v[k]); if (!x) continue;
    if (CS_OPT[k].includes(x)) { out[k] = x; src[k] = "指定"; } else bad.push(`${CS_LABEL[k]}「${x}」は選択肢にありません`);
  }
  //   窓と同じ既定値（企業URL が分からないときは https://example.com/ と入れる決まりのフォーム）
  if (!out.url) { out.url = "https://example.com/"; src.url = "既定（URLが分からないとき）"; }
  if (!out.job) { out.job = "詳細不明"; src.job = "既定"; }
  for (const [k, d] of [["attr", "新規"], ["desk", CS_OPT.desk[2]], ["when", "不明"], ["how", "不明"]]) if (!out[k]) { out[k] = d; src[k] = "既定"; }
  if (csText(v.date)) {
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(csText(v.date));
    if (m) { out.date = `${m[1]}/${m[2].padStart(2, "0")}/${m[3].padStart(2, "0")}${m[4] ? ` ${m[4].padStart(2, "0")}:${m[5]}` : ""}`; src.date = "指定"; }
    else bad.push("商談予定日時は YYYY-MM-DD か YYYY-MM-DD HH:MM で入れてください");
  }
  //   共有先：既定は入れない（2026-11-14 田中さん「デフォで指定なしで入るのはやめたい」）。名前なら社員の名簿からメールにする
  let toCands;
  const to0 = csText(v.to);
  if (to0) {
    if (to0 === "指定なし" || /^[^@\s]+@[^@\s]+$/.test(to0)) out.to = to0;
    else {
      const n = to0.normalize("NFKC").replace(/\s/g, "");
      const hit = (await listUsers().catch(() => [])).filter((u) => u && u.email && String(u.name || "").normalize("NFKC").replace(/\s/g, "").includes(n));
      if (hit.length === 1) out.to = String(hit[0].email).toLowerCase();
      else if (hit.length > 1) toCands = hit.slice(0, 8).map((u) => ({ 名前: u.name, メール: String(u.email).toLowerCase() }));
      else bad.push(`共有先「${to0}」に当たる社員が名簿にいません。メールで入れてください`);
    }
    if (out.to) src.to = "指定";
  }
  // フォームの URL（入力済み）。欄の番号は設定が優先（田中さんがフォームを読み込み直したとき）
  const st = await getSettings().catch(() => ({}));
  const en = st.caseShareEntries && Object.keys(st.caseShareEntries).length >= 10 ? st.caseShareEntries : CS_ENTRIES;
  const base = String(st.caseShareFormUrl || CS_FORM).replace(/\?.*$/, "");
  const qs = new URLSearchParams(); qs.set("usp", "pp_url");
  for (const k of ["company", "url", "person", "phone", "email", "job", "place", "to", "date", "price", "attr", "desk", "when", "how"]) if (en[k] && out[k]) qs.append(en[k], out[k]);
  if (en.field) for (const x of okF) qs.append(en.field, x);
  const lack = CS_REQ.filter((k) => (k === "field" ? !okF.length : !out[k])).map((k) => CS_LABEL[k]);
  return {
    会社: out.company, 下書き: Object.fromEntries(Object.keys(CS_LABEL).map((k) => [CS_LABEL[k], k === "field" ? okF : (out[k] || "")])),
    出どころ: Object.fromEntries(Object.entries(src).map(([k, s]) => [CS_LABEL[k], s])),
    まだ空の必須: lack, 直すところ: bad.length ? bad : undefined, 共有先の候補: toCands, SF: sfNote || undefined,
    選択肢: { 想定分野: CS_OPT.field, 共有元企業の属性: CS_OPT.attr, 事務局対応: CS_OPT.desk, 希望採用_稼働時期: CS_OPT.when, 希望採用_稼働人数: CS_OPT.how },
    formUrl: `${base}?${qs.toString()}`,
    次にすること: bad.length || toCands ? "直すところ・共有先の候補を人に確かめて values を直し、もう一度呼んでください"
      : lack.length ? `まだ空の必須（${lack.join("・")}）を、文字起こし（mochica_get_meeting）か人に聞いて values に入れ、もう一度呼んでください。共有先は人に聞いてください（既定は入れません）`
      : "下書きを人に見せ、formUrl を開いてフォームで確かめてから送信してもらってください（送信はその人の Google のログインで、人が押します）",
  };
}

// ---- 商談ステージ移行の埋め作業（mochica_sf_stage_fill）----
//   項目の形・いまの値・必須は画面の「SF 連携」と同じもの（mcSfFormData）を読み、書くのも画面の「SF に記録」と同じ処理（mcSfSave）を通す
const stageKeyOf = (v) => { const m = String(v || "").normalize("NFKC").match(/(\d{2})/); return m ? m[1] : ""; };
async function stageFillTool(a, req) {
  if (!req.user) throw new Error("ログインが必要です");
  const H = mcpHooks.mochica || {};
  if (!H.sfFormData || !H.sfSave || !H.pickSfUser) throw new Error("いまは使えません（サーバーの準備中）。少し待ってからもう一度お試しください");
  const id = String(a.id || "").trim();
  const row = await mcMiitelGet(id); if (!row) throw new Error("その会議は SHOBO に入っていません（mochica_list_meetings の id を使ってください）");
  const owner = await H.pickSfUser(req.user);
  const d = await H.sfFormData(owner, row);
  if (!d.opp) return { 結びついた商談: null, メモ: "この会議には SF の商談が結びついていません。立ち上げがまだなら mochicall_sf_launch で立ち上げるか、SHOBO の画面で SF の商談を結びつけてください" };
  const key = stageKeyOf(a.stage);
  const def = (d.defs || []).find((x) => x.key === key);
  if (!def) throw new Error(`stage は次のどれかにしてください：${(d.defs || []).map((x) => `${x.key}（${x.stageValue || x.label}）`).join("／")}`);
  if (!def.stageValue) throw new Error(`「${def.label}」にあたるステージが SF の選択肢に見つかりません。SF のステージの選択肢を確かめてください`);
  //   書いてよいのは、ステージ移行で扱う項目と、SF の入力規則で必須とわかっている項目だけ（打ち間違いで別の項目を書き換えないように）
  const known = new Map(); for (const x of d.defs || []) for (const f of x.fields || []) if (f.name) known.set(f.name, f);
  const reqd = [...new Set((d.required || {})[key] || [])];
  const cur = { ...(d.current || {}) };
  //   必須なのに画面の項目に無いもの（入力規則から読んだ項目）は、いまの値をここで読む（空と見間違えて止めないように）
  const extra = reqd.filter((n) => !known.has(n) && /^[A-Za-z0-9_]+$/.test(n));
  if (extra.length) { try { Object.assign(cur, ((await sfQuery(owner, `SELECT ${extra.join(", ")} FROM Opportunity WHERE Id = '${String(d.opp.Id).replace(/[^A-Za-z0-9]/g, "")}'`)).records || [])[0] || {}); } catch {} }
  const vals = {}, bad = [];
  for (const [k, v] of Object.entries(a.values && typeof a.values === "object" ? a.values : {})) {
    const f = known.get(k);
    if (!f && !reqd.includes(k)) { bad.push(`${k}：ステージ移行で扱う項目ではありません（項目の一覧の API名 を使ってください）`); continue; }
    if (f && !f.updateable) { bad.push(`${f.label}（${k}）：SF で書き換えられない項目です`); continue; }
    if (v === "" || v == null) continue;
    if (f && f.options && f.options.length) {
      const parts = f.type === "multipicklist" ? String(v).split(";").map((s) => s.trim()).filter(Boolean) : [String(v)];
      const ng = parts.filter((x) => !f.options.includes(x));
      if (ng.length) { bad.push(`${f.label}（${k}）：「${ng.join("・")}」は選択肢にありません。選択肢：${f.options.join("／")}`); continue; }
    }
    vals[k] = v;
  }
  const has = (v) => v != null && v !== "";
  const labelOf = (n) => (known.get(n) || {}).label || n;
  const lack = reqd.filter((n) => !has(vals[n]) && !has(cur[n]));
  const head = { 商談: { Id: d.opp.Id, 商談名: d.opp.Name, 取引先: (d.opp.Account && d.opp.Account.Name) || "", いまのステージ: d.opp.StageName || "" }, 移るステージ: def.stageValue };
  if (bad.length || lack.length || !a.confirm) {
    return { ...head, 書いた: false,
      項目: def.fields.map((f) => ({ 名前: f.label, API名: f.name || "（SF に見つからない項目）", 型: f.type, 選択肢: f.options && f.options.length ? f.options : undefined,
        いまの値: f.name && has(cur[f.name]) ? cur[f.name] : null, 入れる値: f.name && vals[f.name] !== undefined ? vals[f.name] : undefined, 必須: !!(f.name && reqd.includes(f.name)) })),
      ほかの必須: extra.length ? extra.map((n) => ({ API名: n, いまの値: has(cur[n]) ? cur[n] : null, 入れる値: vals[n] })) : undefined,
      まだ空の必須: lack.map((n) => `${labelOf(n)}（${n}）`), 直すところ: bad.length ? bad : undefined,
      次にすること: bad.length ? "直すところを直して、もう一度呼んでください"
        : lack.length ? "まだ空の必須を、文字起こし・議事録から values に入れてください（話に出ていなければ、人に聞いてください）"
        : Object.keys(vals).length ? "入れる値を人に見せて確かめてもらってから、confirm=true でもう一度呼ぶと SF に書きます"
        : "文字起こし・議事録（mochica_get_meeting）から、このステージの項目の値を values に入れて、もう一度呼んでください" };
  }
  const r = await H.sfSave(owner, { oppId: d.opp.Id, stageKey: key, stageValue: def.stageValue, fields: vals, current: cur, vid: id }, req.user);
  if (r.status) throw new Error(r.error);
  if (!r.ok) return { ...head, 書いた: false, SFに止められた理由: (r.errors || []).map((e) => e.message).filter(Boolean), 足りない項目: (r.needs || []).map((n) => `${labelOf(n)}（${n}）`),
    次にすること: "足りない項目を values に足して、もう一度 confirm=true で呼んでください（止められた項目は、次からこのステージの必須として覚えました）" };
  console.log(`[shobo-mcp] SF の商談のステージを進めました：${d.opp.Name}（${d.opp.Id}）${d.opp.StageName || ""} → ${def.stageValue}・項目 ${Object.keys(vals).length} by ${req.user}`);
  return { ...head, 書いた: true, 前のステージ: d.opp.StageName || "", 新しいステージ: def.stageValue, 書いた項目: Object.keys(vals).map(labelOf), SF: `${d.sfBase || "https://ap10.lightning.force.com"}/lightning/r/Opportunity/${d.opp.Id}/view` };
}
