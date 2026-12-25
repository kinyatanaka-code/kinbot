// ===== kinbot MCP サーバー =====
// Claude.ai の「コネクタ」からkinbotのデータを直接読めるようにする。
// プロトコル: MCP Streamable HTTP transport（単一エンドポイントへのJSON-RPC 2.0 POST）。
// 認証: 既存のAPIトークン仕組みをそのまま使う（index.js の認証ミドルウェアで既に req.user が入っている前提）。
// 参考: https://modelcontextprotocol.io/

import {
  listDeals,
  listDealEvents,
  getDealWithEvents,
  listMeetings,
  getMeeting,
  listUsers,
  listMembers,
  getSettings,
  listRepTeams,
  listAccounts,
  getAccount,
  listActionItems,
  listDealStatuses,
  normCompanyKey,
  recentCallLogs,
  callStatsByDay,
  aposTakenInRange,
  callListOverview,
  listInterns,
  listInsideShifts,
  callSpansByDay,
} from "./db.js";
import { sfQuery, sfUpdateRecord, sfCreateRecord, isConnected as sfIsConnected } from "./salesforce.js";
import { registerUser } from "./auth.js";
import { mcMiitelList, mcMiitelGet, updateMeetingMeta, mcBalesLists, mcBalesRows, mcBalesRow } from "./db.js";
import { neoenGet, neoenOverview, neoenRecent, neoenCompare, neoenStats, neoenRequest } from "./db.js";
// index.js から MOCHICA の道具（文字起こしの読み方・SF の項目の中身など）を受け取る（2026-11-14）
import { auditMcpCall } from "./mcaudit.js";
import { countMcpTool, kbUsageReport } from "./kbusage.js";   // ツールごとの使われ方を数える（2026-12-16 田中さん）
import { getProposalLibrary } from "./proposal_library.js";
export const mcpHooks = {};
// 案件の状況は、kinbot の判定（進行中／失注）ではなく、SF の商談のステージで返す（2026-11-22 田中さん「失注か進行中かの判定はいらない。SFのステージのタグだけでいい」）。
//   会社名から SF のクロスの商談を探す（案件画面の札と同じ道具）。40社ずつ聞く
async function sfStagesFor(user, names) {
  const H = mcpHooks.sfStages; const out = new Map(); if (!H) return out;
  const list = [...new Set((names || []).filter(Boolean))].slice(0, 400);
  for (let i = 0; i < list.length; i += 40) {
    const by = await H(user, list.slice(i, i + 40)).catch(() => ({}));
    for (const v of Object.values(by || {})) if (v && v.company) out.set(v.company, { sf_stage: v.stage || v.lastStage || "", sf_opportunity: v.name || "" });
  }
  return out;
}
const DEAL_JUDGE_KEYS = ["status", "auto_lose_deadline", "manual_progress"];
const stripJudge = (d) => { const o = { ...d }; for (const k of DEAL_JUDGE_KEYS) delete o[k]; return o; };

const SERVER_INFO = { name: "kinbot", version: "1.0.0" };
const PROTOCOL_VERSION = "2025-03-26";

// 担当者名の表示補正（index.jsのnameAliasesと同じルール。要確認: 変更したら両方直す）
function nameAliases() {
  const map = { "江田": "江田有一郎" };
  const raw = process.env.NAME_ALIASES || "";
  for (const part of raw.split(",")) {
    const [k, v] = part.split("=").map((x) => (x || "").trim());
    if (k && v) map[k] = v;
  }
  return map;
}
async function buildNameMap() {
  const byEmail = {};
  for (const u of (await listUsers().catch(() => []))) {
    if (u.email) byEmail[u.email.toLowerCase()] = u.name || u.email;
  }
  return { byEmail, aliases: nameAliases() };
}
function resolveDisplayName(raw, nameMap) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (s.includes("@") && nameMap && nameMap.byEmail[s.toLowerCase()]) s = nameMap.byEmail[s.toLowerCase()];
  if (nameMap && nameMap.aliases[s]) s = nameMap.aliases[s];
  return s;
}
// 会社名から新プロセスの状態を返す（案件画面の表示用）と同じ発想で、
// team指定があれば担当者→チームのマッピングでJS側フィルタする（deals.teamカラムに依存しない）
async function filterByTeam(events, team) {
  if (!team) return events;
  const nameMap = await buildNameMap();
  const teamMap = {};
  for (const t of (await listRepTeams().catch(() => []))) teamMap[(t.rep_name || "").trim()] = (t.team_name || "").trim();
  const teamOf = (rawOwner) => {
    const disp = resolveDisplayName(rawOwner, nameMap);
    return teamMap[(disp || "").trim()] || teamMap[(rawOwner || "").trim()] || "(未割り当て)";
  };
  const teamFilter = String(team).trim();
  return events.filter((e) => teamOf(e.owner) === teamFilter);
}

// ---- ツール定義（Claude に見せるスキーマ） ----
const TOOLS = [
  {
    name: "list_deals",
    description: "kinbotの案件一覧を取得する。会社名・担当者・チーム・SF の商談のステージ（sf_stage）・初回商談日を返す。各案件には会社プロフィール（company_profile：業界・従業員数(employees)・事業内容など。取得済みの会社のみ）も付与する。",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string", description: "担当者のメールアドレスで絞り込み（任意）" },
        team: { type: "string", description: "チーム名で絞り込み（任意）" },
        sf_stage: { type: "string", description: "SF の商談のステージの一部で絞り込み（任意）例: 03, 担当者合意, 受注, 失注" },
        from: { type: "string", description: "初回商談日の開始日 YYYY-MM-DD（任意）" },
        to: { type: "string", description: "初回商談日の終了日 YYYY-MM-DD（任意）" },
      },
    },
  },
  {
    name: "get_deal_events",
    description: "kinbotの新営業プロセスの抽出イベントログを取得する（初回商談の判定結果・再商談の実施結果など）。実績集計の元データ。担当者ごとの比較分析（商談数、初回/再商談比率、次回商談設定率、confidence傾向、失注パターン、deal_kind別の進み方など）に使う。ownerを省略すると全担当者分が返る（だれが接続していても）。",
    inputSchema: {
      type: "object",
      properties: {
        owner: { type: "string", description: "担当者のメールアドレスで絞り込み（任意。省略すると全担当者分）" },
        team: { type: "string", description: "チーム名で絞り込み（任意）" },
        from: { type: "string", description: "イベント日の開始日 YYYY-MM-DD（任意）" },
        to: { type: "string", description: "イベント日の終了日 YYYY-MM-DD（任意）" },
        kind: { type: "string", description: "商談種別で絞り込み（初回商談 / 再商談）（任意）" },
      },
    },
  },
  {
    name: "get_deal_detail",
    description: "1つの案件（deal_id指定）について、案件情報と紐づく全イベント（初回商談・再商談）を取得する。会社プロフィール（company_profile：業界・従業員数(employees)・事業内容など。取得済みの会社のみ）も含む。",
    inputSchema: {
      type: "object",
      properties: { deal_id: { type: "string", description: "案件ID（list_dealsやget_deal_eventsのdeal_idから取得）" } },
      required: ["deal_id"],
    },
  },
  {
    name: "get_proposal_library",
    description: "提案資料のライブラリ（読み取り）。商談に登録した Google スライドの提案資料（本文・会社・業界・規模・結果）と、お客様に送った PDF の提案資料（ページごとの本文と、お客様が各ページを見た秒数の合計・閲覧回数）を新しい順に返す。新しい提案資料を作るときのベース（よく使われるページの流れ・よく読まれるページ）を作るのに使う。q で会社名・業界・本文をしぼれる。",
    inputSchema: { type: "object", properties: { q: { type: "string", description: "会社名・業界・本文の一部（任意）" }, limit: { type: "number", description: "それぞれ何件まで（既定30・最大60）" } } },
  },
  {
    name: "list_meetings",
    description: "kinbotに記録された商談（Recall.aiで録音・文字起こしされた商談）の一覧を取得する。要約・分析結果を含む。文字起こし全文は含まない（長すぎるため）。全件はとても長いので、from・to（記録した日）や owner・q でしぼって呼ぶ。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "記録した日の開始 YYYY-MM-DD（日本時間・任意）" },
        to: { type: "string", description: "記録した日の終了 YYYY-MM-DD（日本時間・任意）" },
        owner: { type: "string", description: "担当者のメールアドレス（一部でもよい・任意）" },
        q: { type: "string", description: "題名（会社名など）の一部（任意）" },
        limit: { type: "number", description: "何件まで（任意。新しい順）" },
      },
    },
  },
  {
    name: "get_meeting_detail",
    description: "1つの商談（bot_id指定）の詳細を取得する。文字起こし全文・要約・分析結果を含む。",
    inputSchema: {
      type: "object",
      properties: { bot_id: { type: "string", description: "商談のbot_id（list_meetingsのbot_idから取得）" } },
      required: ["bot_id"],
    },
  },
  {
    name: "get_account_detail",
    description: "1つの会社（案件画面の「案件」タブに相当）について、会社プロフィール（業界・従業員数・事業内容など）、ネクストアクション（やることリスト）、相手の懸念（過去の商談から集約）、SF の商談のステージ（sf_stage）をまとめて取得する。会社名で指定する（部分一致でも検索する）。",
    inputSchema: {
      type: "object",
      properties: {
        company_name: { type: "string", description: "会社名（完全名でなくても、部分一致で近い会社を探す）" },
      },
      required: ["company_name"],
    },
  },

  {
    name: "sf_query",
    description: "SalesforceにSOQLで問い合わせてレコードを取得する（読み取り）。例: SELECT Id, Name, StageName FROM Opportunity WHERE CreatedDate = THIS_MONTH LIMIT 50。kinbotのSF接続（代理アカウント）を使う。許可ユーザー（管理者・クローザー等）のみ。",
    inputSchema: { type: "object", properties: { soql: { type: "string", description: "実行するSOQL（SELECT文）" } }, required: ["soql"] },
  },
  {
    name: "sf_update",
    description: "Salesforceのレコードを更新する（書き込み）。オブジェクトAPI名・レコードID・更新フィールドを指定。例: sobject=Opportunity, id=006xxx, fields={StageName:\"02 : 有効商談（3ヵ月以内検討）\"}。kinbot で Salesforce を連携している人は本人として、連携していない人（MOCHICAなど）は代理アカウントで書き込む。ステージの変更は sobject=Opportunity・fields={StageName: …}。対象は主要オブジェクト（Opportunity/Lead/Account/Contact/Task/Event/OpportunityLineItem/Case 等）に限定。業種（Industry）は必須：商談（Opportunity）を更新するときは、その取引先の業種が空なら kinbot がネットで調べて入れる（決められなければ止めて選択肢を返すので、取引先に Industry を入れてからやり直す）。リード・取引先の Industry は SF の選択肢の中だけ・空にできない。商談（Opportunity）を作る・更新するときは、その取引先の従業員数（NumberOfEmployees）も必須：空なら kinbot が kincall のリストや会社の情報から入れる（分からなければ止まるので、調べて先に Account に入れてからやり直す）。",
    inputSchema: { type: "object", properties: { sobject: { type: "string", description: "オブジェクトのAPI名" }, id: { type: "string", description: "レコードのSalesforce ID" }, fields: { type: "object", description: "更新するフィールド {API名: 値}" } }, required: ["sobject", "id", "fields"] },
  },
  {
    name: "mochica_miitel_imported_ids",
    description: "SHOBO に取り込み済みの MiiTel の会議（会議履歴）の ID の一覧を返す（読み取り）。MiiTel の過去の会議を取り込む前に呼び、ここにある ID は取り込まない（二重に入れない）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mochica_miitel_import",
    description: "MiiTel の会議（会議履歴）を SHOBO に取り込む（書き込み）。MiiTel の MCP で読んだ過去の会議を、1回に10件まで入れる。id は MiiTel の会議の ID（URL の /video/ のあと）。transcript は文字起こし（[{speaker, text, start}] の配列か文字列）、minutes は議事録の本文。同じ id はまとめて1件になる（後から議事録だけ足すのも可）。取り込む前に mochica_miitel_imported_ids で取り込み済みを確かめる。",
    inputSchema: { type: "object", properties: { meetings: { type: "array", maxItems: 10, items: { type: "object", properties: {
      id: { type: "string", description: "MiiTel の会議の ID" }, title: { type: "string" }, started_at: { type: "string", description: "開始日時（ISO 8601）" },
      host: { type: "string", description: "主催者の名前かメール" }, participants: { type: "string", description: "参加者（名前を読点でつなぐ）" },
      duration_sec: { type: "number" }, url: { type: "string", description: "MiiTel の会議のページの URL" },
      transcript: { description: "文字起こし：[{speaker, text, start}] の配列か文字列" }, minutes: { type: "string", description: "議事録の本文" } }, required: ["id"] } } }, required: ["meetings"] },
  },
  {
    name: "create_kinbot_accounts",
    description: "kinbot のログイン用アカウントをまとめて作る（書き込み・管理者だけ）。accounts に {name, email} を並べ、password は全員共通の最初のパスワード（8文字以上）。作るだけで、だれのログインも変えない。すでにあるメールは作らずにそう返す。",
    inputSchema: { type: "object", properties: { accounts: { type: "array", maxItems: 50, items: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } }, required: ["email"] } }, password: { type: "string", description: "最初のパスワード（8文字以上）" } }, required: ["accounts", "password"] },
  },
  {
    name: "mochica_bales_leads",
    description: "SHOBO に取り込んだ Bales のリスト（リード）を読む（読み取り）。list を省くとリストの一覧と項目名（よく埋まっている順）を返す。list と id でリード1件の全項目・元の形・詳しい中身（架電履歴・カスタム情報など）を返す。q で会社名などを探せる。",
    inputSchema: { type: "object", properties: { list: { type: "string", description: "リストの印（例 bales:すべてのリード）" }, id: { type: "string", description: "リードの id（任意）" }, q: { type: "string", description: "探す言葉（任意）" }, limit: { type: "number", description: "最大件数（既定5・最大50）" }, full: { type: "boolean", description: "id のとき、元の形と詳しい中身を省かず返す（既定 true）" } } },
  },
  {
    name: "mochica_list_meetings",
    description: "SHOBO の商談（MiiTel の会議）の一覧を返す（読み取り）。日付・会社名・担当で絞れる。各商談の id・題名（カレンダーの予定）・会社名・担当・日時・長さ・文字起こしの有無・SF の結びつきを返す。文字起こしや議事録は mochica_get_meeting で読む。",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "この日から YYYY-MM-DD（任意）" }, to: { type: "string", description: "この日まで YYYY-MM-DD（任意）" }, company: { type: "string", description: "会社名の一部（任意）" }, rep: { type: "string", description: "担当の名前の一部かメール（任意）" }, limit: { type: "number", description: "最大件数（既定50・最大200）" } } },
  },
  {
    name: "mochica_get_meeting",
    description: "SHOBO の商談（MiiTel の会議）を1件読む（読み取り）。文字起こし全文・MiiTel の議事録・kinbot の要約と営業フィードバック・AI分析・商談の段階・会社名・担当・参加者・SF のリード／取引先 ID を返す。id は mochica_list_meetings の id。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" }, transcript: { type: "boolean", description: "文字起こし全文を含めるか（既定 true）" } }, required: ["id"] },
  },
  {
    name: "set_meeting_title",
    description: "商談の題名を変える（書き込み）。SHOBO の商談（MiiTel の会議の id）と、kinbot（DOC）の商談（bot_id）のどちらにも使える。MOCHICA では題名から会社名を読み直し、SF のリード・取引先も探し直す（company を渡せば会社名はそれにする）。手で決めた題名は自動の決め直しで上書きされない。kinbot の商談は、自分の商談だけ変えられる（管理者は全部）。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MOCHICA の会議の id、または kinbot の商談の bot_id" }, title: { type: "string", description: "新しい題名" }, company: { type: "string", description: "会社名（任意。MOCHICA は空なら題名から読む、kinbot は空なら変えない）" } }, required: ["id", "title"] },
  },
  {
    name: "mochica_sf_form",
    description: "SHOBO の商談に結びついた SF の商談（_新規_）と、ステージごとに入れる項目・いまの値・必須（SF の入力規則から読んだもの）を返す（読み取り）。SF を直すときは、これで項目の API 名と必須を確かめてから sf_update（sobject=Opportunity）で書く。必須が空のままステージを進めると SF に止められる。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID" } }, required: ["id"] },
  },
  {
    name: "sf_create",
    description: "Salesforceにレコードを新規作成する（書き込み）。オブジェクトAPI名と作成フィールドを指定。kinbot で Salesforce を連携している人は本人として、連携していない人は代理アカウントで作る（活動の説明に記録した人を残す）。対象は主要オブジェクトに限定。リード（Lead）と取引先（Account）を作るとき、商談（Opportunity）を作るとき（その取引先）は業種（Industry）が必須：Industry を入れていなければ、kinbot がネットで事業内容を調べて SF の選択肢から入れる（分からなければ作らずに選択肢を返すので、その中から選んで Industry に入れてやり直す）。商談（Opportunity）を作る・更新するときは、その取引先の従業員数（NumberOfEmployees）も必須：空なら kinbot が kincall のリストや会社の情報から入れる（分からなければ止まるので、調べて先に Account に入れてからやり直す）。",
    inputSchema: { type: "object", properties: { sobject: { type: "string", description: "オブジェクトのAPI名" }, fields: { type: "object", description: "作成するフィールド {API名: 値}" } }, required: ["sobject", "fields"] },
  },
  {
    // 管理者が「どの機能がどれくらい・何人に使われているか」を読む（2026-12-16 田中さん）。MOCHICALL の分は mochicall_usage
    name: "kinbot_usage",
    description: "【管理者だけ】kinbot 本体（商談・Salesforce・MOCHICA）の使われ方の数え（読み取り）。コネクタ経由で Claude から呼ばれた MCP のツールごとの回数・使った人数・失敗の回数・よく使う人、一度も呼ばれていないツール、画面などから呼ばれた API の道ごとの回数・人数、区分ごと・人ごとのまとめ。数え始めた日（since）より前は 0。MOCHICALL のくわしい使われ方は mochicall_usage。",
    inputSchema: { type: "object", properties: {
      from: { type: "string", description: "期間の始め YYYY-MM-DD（省くと直近7日）" },
      to: { type: "string", description: "期間の終わり YYYY-MM-DD（両端を含む。省くと今日）" },
      scope: { type: "string", enum: ["kinbot", "all"], description: "kinbot＝商談・Salesforce・MOCHICA だけ（既定）／all＝kincall・kinXs・MOCHICALL（SHOBO）のコネクタと API も" },
      limit: { type: "number", description: "API の道を多い順に何件まで出すか（既定60）" },
    } },
  },

];

// 架電（kincall）専用ツール。別コネクタ /kincall/mcp で出す（商談ツールと混ざらないように）。
const CALL_TOOLS = [
  {
    name: "list_call_logs",   // 各記録に ソース・リスト・枠（新規リスト/過去リスト）・はじめてナーチャリング（その記録ではじめてジャッジ/営業フォローになったか）も付く
    description: "kincall（架電ツール）の架電記録を新しい順で取得する。1件ずつ、会社名・担当者・結果（お断り/担当者不在/アポ獲得 等）・メモ（架電時のトーク内容メモ）・かけた人・ステージ・日時を返す。架電の傾向分析（お断り理由、接触できない時間帯、アポにつながる会話の共通点、担当者ごとのメモの質など）に使う。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "開始日 YYYY-MM-DD（任意・省略で今月1日）" },
        to: { type: "string", description: "終了日 YYYY-MM-DD（任意・省略で今日）" },
        caller: { type: "string", description: "かけた人のメールアドレスで絞り込み（任意・省略すると全員分）" },
        limit: { type: "number", description: "最大件数（任意・既定500・最大2000）" },
      },
    },
  },
  {
    name: "list_call_stats",
    description: "kincallの架電実績を、日×かけた人×結果 の件数で取得する。期間内のコール数・接触・アポ獲得などを、人ごと日ごとに集計するのに使う（コール数、接触率、アポ率、担当者比較など）。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "開始日 YYYY-MM-DD（任意・省略で今月1日）" },
        to: { type: "string", description: "終了日 YYYY-MM-DD（任意・省略で今日）" },
      },
    },
  },
  {
    name: "list_apo_appointments",
    description: "kincall/カレンダー由来のアポ予定（初回商談）を期間で取得する。獲得者(setter)・現担当・会社名・商談予定日・取得日を返す。アポの獲得傾向・担当者別のアポ数などの分析に使う。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "取得日の開始 YYYY-MM-DD（任意・省略で今月1日）" },
        to: { type: "string", description: "取得日の終了 YYYY-MM-DD（任意・省略で今日）" },
      },
    },
  },
  {
    name: "list_work_hours",
    description: "インターン生などの稼働時間を、週ごと（月曜はじまり）・人ごとに返す（読み取り）。予定＝kinbot の出勤管理（シフト）の予定時間と日数、実績＝その日の最初と最後の架電から出した実働時間（30分に丸め・12〜13時の休憩を引く。出勤管理の『実働時間』と同じ計算。架電以外の作業は入らない）。days:true で日ごとの中身も付く。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "開始日 YYYY-MM-DD（任意・省略で今月1日）" },
        to: { type: "string", description: "終了日 YYYY-MM-DD（任意・省略で今月の末日。予定は先の日も出る）" },
        who: { type: "string", description: "名前の一部かメールでしぼる（任意）" },
        interns: { type: "boolean", description: "true でインターン生（インサイド）だけ（既定 true）" },
        days: { type: "boolean", description: "日ごとの予定・実績も付ける" },
      },
    },
  },
  {
    name: "list_call_lists_overview",
    description: "kincallの全リスト（架電リスト）の現状をまとめて取得する。リストごとに、件数・架電済み・未架電・進捗率・アポ獲得数・お断り/不在の件数・アーカイブ/リサイクル件数・担当人数、さらに担当別の件数と架電済み数、ステージ内訳を返す。どのリストが進んでいないか、どのリストがアポにつながっているか、担当ごとの偏りなど『リストの現状分析』に使う。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "取得するリスト数（任意・既定60・最大200）" },
      },
    },
  },
  //   NEOEN 連携もコネクタで読めるように（2026-12-07 田中さん「kinxsのps管理やNEOEN連携もClaudeでコネクタようにして欲しい」）。読むだけ
  {
    name: "neoen_overview",
    description: "kincall の NEOEN 連携（全社の接点ナビ NEOEN から取り込んだ、ネオキャリアとお客様の接点）のまとめ（読み取り）。kincall と NEOEN の照らし合わせ（kincall の会社数・両方にある・kincall だけ・同じ名前が複数・まだ確かめていない）、NEOEN の全社数、読んだ状態ごとの数、リストごとに何社読めたかを返す。",
    inputSchema: { type: "object", properties: { lists: { type: "boolean", description: "リストごとの数も付ける（既定 true）" } } },
  },
  {
    name: "neoen_company",
    description: "1社の NEOEN の接点（読み取り）。会社名を入れると、NEOEN での接点の数・事業部・会っている人・最後の接点・業種・先方担当者・取引履歴・優先度と、読めていれば人や履歴の中身を返す。まだ読めていない会社は、拡張機能に読みにいってもらう順番に入れる（refresh: true で読み直しも頼める）。",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "会社名（株式会社などはあってもなくてもよい）" }, refresh: { type: "boolean", description: "true で NEOEN を読み直してもらう" } }, required: ["name"] },
  },
  {
    name: "neoen_search",
    description: "NEOEN から取り込んだ会社を、新しく読んだ順に探す（読み取り）。会社名の一部・状態（ok=接点あり／none=NEOEN に無い／many=同じ名前が複数／queued=読み待ち／err=読めなかった）で絞る。それぞれ接点の数・最後の接点・事業部の数を返す。",
    inputSchema: { type: "object", properties: { q: { type: "string", description: "会社名の一部（任意）" }, status: { type: "string", description: "ok / none / many / queued / err（任意）" }, limit: { type: "number", description: "件数（既定60・最大300）" } } },
  },
];

// 会社プロフィール（accountsテーブル）を会社名で引くためのマップ。
// 案件（deals）側のツールからも従業員数などを返せるようにするため。
async function buildProfileMap() {
  const accounts = await listAccounts().catch(() => []);
  const map = {};
  for (const a of accounts) {
    const k = normCompanyKey(a.key || a.official_name || "");
    if (k && a.profile) map[k] = a.profile;
  }
  return map;
}
function profileFromMap(map, companyName) {
  const k = normCompanyKey(companyName || "");
  if (!k) return null;
  if (map[k]) return map[k];
  for (const mk of Object.keys(map)) {
    if (mk.includes(k) || k.includes(mk)) return map[mk];
  }
  return null;
}

// ---- ツール実行 ----
// ChatGPT Custom GPT Actions 用の REST ラッパー(gpt_actions.js)からも再利用する。
// SF連携ツール（許可ユーザーのみ）。更新できるオブジェクトは主要なものに限定。
const SF_WRITE_OBJECTS = new Set(["Opportunity", "Lead", "Account", "Contact", "Task", "Event", "OpportunityLineItem", "Case", "Campaign", "CampaignMember"]);
async function canUseSf(req) {
  if (req.isAdmin) return true;
  const u = String(req.user || "").toLowerCase();
  const allow = String(process.env.KINBOT_SF_MCP || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (allow.includes(u) || u === "kinya.tanaka@neo-career.co.jp") return true;
  // kinbot で自分の Salesforce を連携している人は、だれでも使える（2026-11-06 田中さん「SF連携している人は全員書き込めるようにしたらいい」）
  try { if (u && (await sfIsConnected(u))) return true; } catch {}
  // SFを連携していない人（MOCHICAなど、SFで記録や商談の立ち上げができない人）も、kinbot のメンバーなら代理アカウントで書ける（2026-11-10 田中さん）。インターン（kincall だけの人）は除く
  try {
    if (!u) return false;
    const interns = new Set((await listInterns().catch(() => [])).map((x) => String(x.email || "").toLowerCase()));
    if (interns.has(u)) return false;
    if ((await listMembers().catch(() => [])).some((m) => String(m.email || "").toLowerCase() === u)) return true;
    return (await listUsers().catch(() => [])).some((x) => String(x.email || "").toLowerCase() === u);
  } catch { return false; }
}
// 代理アカウントで書いたときは、だれが書いたかを残す（活動の説明に「記録した人」）
async function sfByNameMcp(req, owner) {
  const u = String(req.user || "").toLowerCase(); if (!owner || String(owner).toLowerCase() === u) return "";
  const x = (await listUsers().catch(() => [])).find((y) => String(y.email || "").toLowerCase() === u);
  return (x && x.name) || u;
}
async function sfOwnerFor(req) {
  const u = String(req.user || "").trim();
  try { if (u && (await sfIsConnected(u))) return u; } catch {}   // 自分で連携している人は本人として（SFの更新履歴に本人が残る）
  const st = await getSettings().catch(() => ({}));
  return String(st.sfProxyUser || u || "").trim();
}

// ソース → 大きな枠（新規リスト／過去リスト）
const _NEW_SRC = ["インターン最新版", "フロッグ", "6月直販コールド", "ベールズ", "エキスポ", "メルマガ", "ディーラー", "LINE", "ホテル", "販売・接客", "不動産"];
const _PAST_SRC = ["DOC過去失注", "MO過去失注", "過去失注（〜2026/2）", "クロス失注（2026/3〜）"];
function frameOfSourceMcp(src) { return _NEW_SRC.includes(src) ? "新規リスト" : _PAST_SRC.includes(src) ? "過去リスト" : (src ? "その他" : ""); }

// ほかのファイルの道具を kinbot のコネクタ（/mcp）にも足す（2026-11-29 田中さん「kinbot でも SHOBO（MOCHICALL）を分析できるように」）
const _extraCalls = new Map();
export function addKinbotTools(tools, call) {
  for (const t of tools || []) { if (TOOLS.some((x) => x.name === t.name)) continue; TOOLS.push(t); _extraCalls.set(t.name, call); }
}
export async function callTool(name, args, req) {
  if (_extraCalls.has(name)) return _extraCalls.get(name)(name, args, req);
  const isAdmin = !!req.isAdmin;
  const owner = isAdmin ? (args && args.owner) || null : req.user;
  switch (name) {
    case "kinbot_usage": {
      // 人ごとの使い方が見えるので管理者だけ
      if (!isAdmin && String(req.user || "").toLowerCase() !== String(process.env.AI_OWNER_EMAIL || "kinya.tanaka@neo-career.co.jp").toLowerCase()) throw new Error("使われ方は管理者だけが見られます");
      return kbUsageReport({ from: args && args.from, to: args && args.to, scope: args && args.scope, limit: args && args.limit,
        registered: [{ server: "kinbot", tools: TOOLS }, { server: "kincall", tools: CALL_TOOLS }] });
    }
    case "list_deals": {
      const rows = await listDeals({
        owner: (args && args.owner) || undefined,
        team: args && args.team,
        from: args && args.from,
        to: args && args.to,
      });
      // 会社プロフィール（業界・従業員数・事業内容など）を各案件に付与。判定（進行中／失注）は外し、SF のステージを付ける
      const pmap = await buildProfileMap();
      const st = await sfStagesFor(req.user, rows.map((d) => d.company_name));
      let out = rows.map((d) => ({ ...stripJudge(d), ...(st.get(d.company_name) || { sf_stage: "", sf_opportunity: "" }), company_profile: profileFromMap(pmap, d.company_name) }));
      if (args && args.sf_stage) { const q = String(args.sf_stage); out = out.filter((d) => String(d.sf_stage || "").includes(q)); }
      return out;
    }
    case "get_deal_events": {
      // 管理者でなくても、だれでも全員分を見られる（owner を渡したときだけその人に絞る）。
      //   list_deals・list_meetings はもとから全員分なのに、ここだけ自分の分しか出ず、
      //   チームの商談を分析できなかったため（2026-11-22 田中さん「管理者じゃなくってもだれでも見れるようにしてほしい」）
      let rows = await listDealEvents({
        owner: (args && args.owner) || undefined,
        from: args && args.from,
        to: args && args.to,
        kind: args && args.kind,
      });
      if (args && args.team) rows = await filterByTeam(rows, args.team);
      // raw_extraction は容量が大きいので、チャット向けには軽量化する
      return rows.map((r) => ({ ...r, raw_extraction: undefined }));
    }
    case "get_deal_detail": {
      if (!args || !args.deal_id) throw new Error("deal_id が必要です");
      const d = await getDealWithEvents(args.deal_id);
      if (!d) throw new Error("案件が見つかりません");
      // 案件詳細に会社プロフィール（業界・従業員数・事業内容など）を付与
      const pmap = await buildProfileMap();
      d.company_profile = profileFromMap(pmap, d.company_name);
      const st = (await sfStagesFor(req.user, [d.company_name])).get(d.company_name) || { sf_stage: "", sf_opportunity: "" };
      return { ...stripJudge(d), ...st };
    }
    case "get_proposal_library": {
      return await getProposalLibrary({ q: args && args.q, limit: args && args.limit });
    }
    case "list_meetings": {
      // UIの商談履歴と同じく全件を対象にする（画面で見える商談はMCPでも見える）
      let rows = await listMeetings({ isAdmin: true });
      // 全件だと40万字を超えてAIが読み切れないので、期間・担当・題名でしぼれるようにした（2026-11-22 田中さん。何も渡さなければ今までどおり全件）
      const jd = (t) => new Date(new Date(t).getTime() + 9 * 3600000).toISOString().slice(0, 10);
      if (args && args.from) rows = rows.filter((m) => m.created_at && jd(m.created_at) >= String(args.from));
      if (args && args.to) rows = rows.filter((m) => m.created_at && jd(m.created_at) <= String(args.to));
      if (args && args.owner) { const o = String(args.owner).toLowerCase(); rows = rows.filter((m) => String(m.owner || "").toLowerCase().includes(o)); }
      if (args && args.q) { const q = String(args.q); rows = rows.filter((m) => String(m.title || "").includes(q)); }
      if (args && Number(args.limit) > 0) rows = [...rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, Number(args.limit));
      // 文字起こし全文は除外（軽量化）。要約・分析は残す。
      return rows.map((m) => ({ ...m, transcript: undefined }));
    }
    case "get_meeting_detail": {
      if (!args || !args.bot_id) throw new Error("bot_id が必要です");
      const m = await getMeeting(args.bot_id);
      if (!m) throw new Error("商談が見つかりません");
      return m;
    }
    case "get_account_detail": {
      if (!args || !args.company_name) throw new Error("company_name が必要です");
      const key = normCompanyKey(args.company_name);
      // 自分の商談（管理者は全件）から、会社名が一致する商談を集める
      const allMeetings = await listMeetings({ isAdmin: true });
      let matched = allMeetings.filter((m) => m.account && normCompanyKey(m.account) === key);
      if (!matched.length) {
        // 完全一致が無ければ部分一致で探す
        matched = allMeetings.filter((m) => {
          const k2 = normCompanyKey(m.account || "");
          return k2 && (k2.includes(key) || key.includes(k2));
        });
      }
      // 会社プロフィール（従業員数など）と案件は、商談マッチに依存せず引く。
      // ※商談の account が未設定でも、プロフィール／案件があれば返せるようにする。
      const pmap = await buildProfileMap();
      const profile = profileFromMap(pmap, args.company_name);
      const allDeals = await listDeals({}).catch(() => []);
      const deal = allDeals.find((d) => normCompanyKey(d.company_name) === key)
        || allDeals.find((d) => { const k2 = normCompanyKey(d.company_name || ""); return k2 && (k2.includes(key) || key.includes(k2)); });
      // 商談・案件・プロフィールのどれも無いときだけ「該当なし」
      if (!matched.length && !deal && !profile) {
        throw new Error(`「${args.company_name}」に該当する会社が見つかりません`);
      }
      const accountName = (matched.length ? matched[matched.length - 1].account : null) || (deal && deal.company_name) || args.company_name;

      // ネクストアクション（やることリスト）
      const actionItems = await listActionItems(accountName).catch(() => []);

      // 相手の懸念（過去の商談から集約・重複除去）
      const concernsSeen = new Set();
      const concerns = [];
      for (const m of matched) {
        const cs = (m.summary && m.summary.customer_concerns) || [];
        for (const c of cs) {
          const k = String(c).replace(/\s+/g, "");
          if (k && !concernsSeen.has(k)) { concernsSeen.add(k); concerns.push(String(c)); }
        }
      }

      // 状況は SF の商談のステージで返す（kinbot の判定は返さない）
      const sfSt = (await sfStagesFor(req.user, [accountName])).get(accountName) || { sf_stage: "", sf_opportunity: "" };

      return {
        company_name: accountName,
        meeting_count: matched.length,
        ...sfSt,
        profile: profile || null,
        next_actions: actionItems.map((a) => ({ text: a.text, done: a.done, due_date: a.due_date })),
        customer_concerns: concerns,
        meetings: matched.map((m) => ({ bot_id: m.bot_id, title: m.title, created_at: m.created_at, owner: m.owner })),
      };
    }
    case "list_call_logs": {
      const now = new Date(Date.now() + 9 * 3600 * 1000);
      const mFrom = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
      const mTo = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
      const rows = await recentCallLogs({
        from: (args && args.from) || mFrom,
        to: (args && args.to) || mTo,
        caller: (args && args.caller) || "",   // 誰でも全員分を見られる（callerを指定すればその人だけ）
        limit: (args && args.limit) || 500,
      });
      const nameMap = await buildNameMap();
      return rows.map((r) => ({
        日時: r.at, 会社: r.company || "", 担当者: r.person || "", ステージ: r.stage || "",
        結果: r.result || "", メモ: r.memo || "", かけた人: resolveDisplayName(r.caller, nameMap),
        ソース: r.source || "", リスト: r.list_name || "",
        枠: frameOfSourceMcp(r.source), はじめてナーチャリング: !!r.first_nurture,
      }));
    }
    case "list_call_stats": {
      const now = new Date(Date.now() + 9 * 3600 * 1000);
      const mFrom = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
      const mTo = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
      const rows = await callStatsByDay((args && args.from) || mFrom, (args && args.to) || mTo);
      const nameMap = await buildNameMap();
      return rows.map((r) => ({ 日: r["日"], かけた人: resolveDisplayName(r.caller, nameMap), 結果: r.result, 件数: r.n }));
    }
    case "list_work_hours": {
      // 週ごとの稼働時間（予定＝出勤管理・実績＝架電から推定）（2026-11-20 浦林さん「インターン生の週ごとの稼働時間（実績および予定）を見たい」）。
      //   Drive の「インターン生シフトGS」は 10/30 で止まっていたので、kinbot の中の出勤管理と架電記録から出す
      const a = args || {};
      const now = new Date(Date.now() + 9 * 3600 * 1000); const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1; const p2 = (n) => String(n).padStart(2, "0");
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(a.from || "")) ? a.from : `${y}-${p2(m)}-01`;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(a.to || "")) ? a.to : `${y}-${p2(m)}-${p2(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
      const nameMap = await buildNameMap();
      const interns = await listInterns().catch(() => []);
      const internSet = new Set((interns || []).map((i) => String(i.email || i || "").toLowerCase()).filter(Boolean));
      const norm = (x) => String(x || "").normalize("NFKC").replace(/[\s　]/g, "");
      // 実働時間：出勤管理の「実働時間（架電記録から推定）」と同じ計算
      const workH = (st, en) => { if (st == null || en == null || en <= st) return 0; const lunch = Math.max(0, Math.min(en, 780) - Math.max(st, 720)); const h = (en - st - lunch) / 60; return h < 1 ? 0 : Math.round(h * 100) / 100; };
      const hm2m = (v) => { const mm = /^(\d{1,2}):(\d{2})$/.exec(String(v || "")); return mm ? Number(mm[1]) * 60 + Number(mm[2]) : null; };
      const r30 = (x) => Math.round(x / 30) * 30;
      const weekOf = (day) => { const d = new Date(`${day}T00:00:00Z`); const w = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - w); return d.toISOString().slice(0, 10); };
      // 人の鍵：メールが分かればメール、分からなければ空白を抜いた名前。名前は表示名にそろえる
      const people = new Map();   // key → { name, email, days: Map(day → {plan, planSpan, absent, actual, first, last, calls}) }
      const keyOf = (email, name) => { const em = String(email || "").toLowerCase(); if (em && em.includes("@")) return em; const n = norm(name); for (const [k, v] of people) if (n && (norm(v.name) === n || norm(v.name).startsWith(n) || n.startsWith(norm(v.name)))) return k; return `name:${n}`; };
      const get = (k, name, email) => { if (!people.has(k)) people.set(k, { name, email, days: new Map() }); const p = people.get(k); if (!p.name && name) p.name = name; return p; };
      const dayOf = (p, day) => { if (!p.days.has(day)) p.days.set(day, { plan: 0, planSpan: "", absent: false, actual: 0, first: "", last: "", calls: 0 }); return p.days.get(day); };
      for (const c of await callSpansByDay(from, to).catch(() => [])) {
        const em = String(c.caller || "").toLowerCase(); const nm = resolveDisplayName(em, nameMap);
        const p = get(keyOf(em, nm), nm, em); const d = dayOf(p, c.day);
        const fm = hm2m(c.first_hm), lm = hm2m(c.last_hm);
        d.actual = fm == null || lm == null ? 0 : workH(Math.max(0, r30(fm)), Math.min(1440, r30(lm))); d.first = c.first_hm; d.last = c.last_hm; d.calls = c.cnt;
      }
      for (const sft of await listInsideShifts(from, to).catch(() => [])) {
        const em = /@/.test(String(sft.email || "")) ? String(sft.email).toLowerCase() : "";
        const nm = em ? resolveDisplayName(em, nameMap) : String(sft.name || "");
        const p = get(keyOf(em, nm || sft.name), nm || sft.name, em); const d = dayOf(p, sft.day);
        if (sft.absent) { d.absent = true; continue; }
        if (sft.start_min != null && sft.end_min != null) { d.plan = workH(Number(sft.start_min), Number(sft.end_min)); d.planSpan = `${p2(Math.floor(sft.start_min / 60))}:${p2(sft.start_min % 60)}〜${p2(Math.floor(sft.end_min / 60))}:${p2(sft.end_min % 60)}`; }
      }
      const onlyInterns = a.interns !== false;
      const who = String(a.who || "").trim();
      const out = [];
      for (const [k, p] of people) {
        if (onlyInterns && internSet.size && !(p.email && internSet.has(p.email)) && !k.startsWith("name:")) continue;
        if (who && !(`${p.name} ${p.email}`.includes(who) || norm(p.name).includes(norm(who)))) continue;
        const weeks = new Map();
        for (const [day, d] of [...p.days.entries()].sort()) {
          const w = weeks.get(weekOf(day)) || { 週: weekOf(day), 予定時間: 0, 予定日数: 0, 休み: 0, 実績時間: 0, 実績日数: 0, コール数: 0, 日ごと: [] };
          w.予定時間 += d.plan; if (d.plan > 0) w.予定日数++; if (d.absent) w.休み++;
          w.実績時間 += d.actual; if (d.actual > 0) w.実績日数++; w.コール数 += d.calls;
          if (a.days) w.日ごと.push({ 日: day, 予定: d.absent ? "休み" : d.planSpan, 予定時間: d.plan, 実績: d.first ? `${d.first}〜${d.last}` : "", 実績時間: d.actual, コール数: d.calls });
          weeks.set(w.週, w);
        }
        const ws = [...weeks.values()].map((w) => ({ ...w, 予定時間: Math.round(w.予定時間 * 10) / 10, 実績時間: Math.round(w.実績時間 * 10) / 10, ...(a.days ? {} : { 日ごと: undefined }) }));
        out.push({ 人: p.name || k, メール: p.email || "", 予定時間の合計: Math.round(ws.reduce((x, w) => x + w.予定時間, 0) * 10) / 10, 実績時間の合計: Math.round(ws.reduce((x, w) => x + w.実績時間, 0) * 10) / 10, 週ごと: ws });
      }
      out.sort((x, y2) => String(x.人).localeCompare(String(y2.人), "ja"));
      return { 期間: `${from}〜${to}`, 予定の出どころ: "kinbot の出勤管理（シフト）", 実績の出どころ: "kincall の架電記録（その日の最初〜最後の架電。架電以外の作業は入らない）", 人: out };
    }
    case "list_call_lists_overview": {
      const rows = await callListOverview({ limit: (args && args.limit) || 60 });
      const nameMap = await buildNameMap();
      return rows.map((r) => ({
        ...r,
        作成者: resolveDisplayName(r.作成者, nameMap),
        担当別: (r.担当別 || []).map((o) => ({ ...o, 担当: resolveDisplayName(o.担当, nameMap) })),
      }));
    }
    case "neoen_overview": {
      const [stats, cmp, ov, st] = await Promise.all([neoenStats(), neoenCompare(), args && args.lists === false ? Promise.resolve({ lists: [] }) : neoenOverview(), getSettings().catch(() => ({}))]);
      return {
        照らし合わせ: cmp ? { kincallの会社: cmp.kc, 両方にある: cmp.both, kincallだけ: cmp.kc_only, 同じ名前が複数: cmp.many, まだ確かめていない: cmp.unread, NEOENの会社として当たった数: cmp.nkeys } : null,
        NEOENの全社数: (st.neoenMeta && st.neoenMeta.total) || null, NEOENの全社数を数えた日: (st.neoenMeta && st.neoenMeta.at) || null,
        読んだ状態ごと: stats,
        リストごと: (ov.lists || []).map((l) => ({ リスト: l.name, 会社数: l.n, 接点あり: l.ok, NEOENに無い_複数: l.miss, 読み待ち: l.queued, 読めなかった: l.err, 最後の架電: l.last_call })),
      };
    }
    case "neoen_company": {
      const name = String((args && args.name) || "").trim(); if (!name) throw new Error("name（会社名）を入れてください");
      if (args && args.refresh) await neoenRequest(name, true).catch(() => {});
      const r = await neoenGet(name);
      if (!r) { await neoenRequest(name).catch(() => {}); return { 会社: name, 状態: "まだ読んでいません。拡張機能（kinbot-ext）に読みにいく順番に入れました。しばらくしてもう一度聞いてください。" }; }
      const d = r.data || {};
      //   中身が大きい会社があるので、人や履歴は長さを切って返す
      const cut = (v, n) => { try { if (v && typeof v === "object" && !Array.isArray(v)) { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = Array.isArray(x) ? x.slice(0, 40) : x; v = o; } else if (Array.isArray(v)) v = v.slice(0, 40);
        const t = JSON.stringify(v); return t.length > n ? { 長すぎるので一部だけ: t.slice(0, n) } : v; } catch { return null; } };
      return { 会社: r.name, 状態: r.status, 読んだ日時: r.fetched_at, 頼んだ日時: r.requested_at, NEOENのまとめ: d.pick || null, 人や履歴: d.parts ? cut(d.parts, 60000) : null, 候補: Array.isArray(d.cands) ? d.cands.slice(0, 10) : undefined, エラー: d.error || undefined };
    }
    case "neoen_search": {
      const rows = await neoenRecent({ q: (args && args.q) || "", status: (args && args.status) || "", limit: (args && args.limit) || 60 });
      return rows.map((x) => ({ 会社: x.name, 状態: x.status, NEOENの名前: x.nname || undefined, 接点の数: x.total != null ? Number(x.total) : undefined, 最後の接点: x.last || undefined,
        事業部の数: Array.isArray(x.units) ? x.units.length : undefined, 読んだ日時: x.fetched_at, エラー: x.error || undefined }));
    }
    case "list_apo_appointments": {
      const now = new Date(Date.now() + 9 * 3600 * 1000);
      const mFrom = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
      const mTo = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
      const rows = await aposTakenInRange({ from: (args && args.from) || mFrom, to: (args && args.to) || mTo, limit: 3000 });
      const nameMap = await buildNameMap();
      return rows.map((a) => ({
        商談名: a.label || "", 会社: (a.label || "").replace(/^【[^】]*】/, "").split("/")[0] || "",
        獲得者: resolveDisplayName(a.setter_email || a.setter, nameMap), 現担当: resolveDisplayName(a.current_owner, nameMap),
        商談予定日: a.start_time, 取得日: a.taken_at,
      }));
    }
    case "sf_query": {
      if (!(await canUseSf(req))) throw new Error("Salesforceの操作は許可されていません（kinbot のメンバーなら使えます。うまくいかないときは管理者に聞いてください）");
      const owner = await sfOwnerFor(req);
      const d = await sfQuery(owner, String(args && args.soql || ""));
      return { records: (d && d.records) || [], totalSize: d && d.totalSize, done: d && d.done };
    }
    case "sf_update": {
      if (!(await canUseSf(req))) throw new Error("Salesforceの更新は許可されていません（kinbot のメンバーなら使えます。うまくいかないときは管理者に聞いてください）");
      const so = String(args && args.sobject || "");
      if (!SF_WRITE_OBJECTS.has(so)) throw new Error(`このオブジェクトは更新できません（許可: ${[...SF_WRITE_OBJECTS].join(", ")}）`);
      const owner = await sfOwnerFor(req);
      if ((so === "Lead" || so === "Account") && args && args.fields && "Industry" in args.fields && globalThis.kbIndustry) {
        const opts = (await globalThis.kbIndustry.options(owner).catch(() => [])).map((o) => o.value);
        if (!String(args.fields.Industry || "").trim()) throw new Error("業種（Industry）は空にできません（必須）");
        if (opts.length && !opts.includes(String(args.fields.Industry))) throw new Error(`業種（Industry）は SF の選択肢から選んでください：${opts.join("／")}`);
      }
      let indNoteU = "";
      if (so === "Opportunity") indNoteU = await ensureAccountIndustry(owner, (args.fields && args.fields.AccountId) || await oppAccountId(owner, args.id));
      const r0u = await sfUpdateRecord(owner, so, String(args.id || ""), (args && args.fields) || {});
      const r = indNoteU ? { ...(r0u || {}), 業種: indNoteU } : r0u;
      const by = await sfByNameMcp(req, owner);
      if (by) console.log(`[sf_update] 代理で更新：${so} ${args.id} by ${req.user}`);
      return by ? { ...(r || {}), 代理: `代理アカウントで更新しました（依頼した人：${by}）` } : r;
    }
    // 管理者が kinbot のアカウントを作る（2026-11-14 田中さん「4人のアカウントを作ってほしい」「ブラウザなしで」）。パスワードはログに出さない
    case "create_kinbot_accounts": {
      const u = String(req.user || "").toLowerCase();
      if (!req.isAdmin && u !== String(process.env.AI_OWNER_EMAIL || "kinya.tanaka@neo-career.co.jp").toLowerCase()) throw new Error("管理者だけが作れます");
      const pw = String((args && args.password) || "");
      if (pw.length < 8) throw new Error("パスワードは8文字以上にしてください");
      const list = Array.isArray(args && args.accounts) ? args.accounts.slice(0, 50) : [];
      const out = [];
      for (const a of list) {
        const email = String(a.email || "").trim().toLowerCase();
        const name = String(a.name || "").trim().slice(0, 60);
        const r = await registerUser({ email, password: pw, displayName: name, code: process.env.SIGNUP_CODE || "" }).catch((e) => ({ error: e.message }));
        out.push({ name, email, 結果: r.ok ? "作りました" : r.error });
      }
      console.log(`[accounts] ${u} が MCP からアカウントを作りました：${out.filter((x) => x.結果 === "作りました").map((x) => x.email).join("・") || "なし"}`);
      return { 件数: out.filter((x) => x.結果 === "作りました").length, 結果: out };
    }
    // ===== MOCHICA の商談を Claude から読む・SF を直す（2026-11-14 田中さん）=====
    case "mochica_bales_leads": {
      // Bales のリードを Claude から読む（項目の名前を確かめて、kinbot の表を Bales の一覧に合わせるため）（2026-11-15）
      if (!req.user) throw new Error("ログインが必要です");
      const cut = (v, n) => { const t = JSON.stringify(v); return t && t.length > n ? JSON.parse(JSON.stringify(t.slice(0, n) + "…（長いので切りました）")) : v; };
      // 拡張機能の様子（取り込み・Bales への書き込み方の覚え）も返す（2026-11-16：書き込めない原因を Claude からも見られるように）
      if (!args || !args.list) { const ls = await mcBalesLists(); const st = await getSettings().catch(() => ({})); return { リスト: ls.map((l) => ({ 印: l.list_key, 名前: l.name, 件数: l.count, 詳しい中身: l.detail_n, 状態: l.status, 項目: (l.cols || []).slice(0, 400).map((c) => `${c.key}(${c.n})`) })), 書き込みの様子: st.mcBalesWriteDiag || null, 取り込みの様子: st.mcBalesDiag ? JSON.stringify(st.mcBalesDiag).slice(0, 4000) : null }; }
      if (args.id) { const r = await mcBalesRow(String(args.list), String(args.id)); if (!r) throw new Error("見つかりません"); return args.full === false ? { 項目: r.data, 詳しい中身の名前: Object.keys(r.detail || {}) } : { 項目: r.data, 元の形: cut(r.raw, 40000), 詳しい中身: cut(r.detail, 80000), 取り込み日時: r.detail_at }; }
      const r = await mcBalesRows(String(args.list), { q: String(args.q || ""), limit: Math.min(50, Math.max(1, Number(args.limit) || 5)) });
      return { 件数: r.total, リード: r.rows };
    }
    case "mochica_list_meetings": {
      if (!req.user) throw new Error("ログインが必要です");
      const H = mcpHooks.mochica || {}; const repOf = H.repIndex ? await H.repIndex().catch(() => null) : null;
      const coSf = H.settings ? (((await H.settings().catch(() => ({}))).mcCoSf) || {}) : {};
      const jst = (v) => v ? new Date(new Date(v).getTime() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
      const lim = Math.min(200, Math.max(1, Number(args && args.limit) || 50));
      const f = String((args && args.from) || ""), t = String((args && args.to) || "");
      const co = String((args && args.company) || "").trim(), rp = String((args && args.rep) || "").trim().toLowerCase();
      const rows = await mcMiitelList(3000);
      const out = [];
      for (const r of rows) {
        const cal = r.cal && !r.cal.none ? r.cal : null; const d = jst(r.started_at || r.received_at).slice(0, 10);
        if (f && d < f) continue; if (t && d > t) continue;
        const company = (cal && cal.company) || "";
        if (co && !String(company + " " + ((cal && cal.title) || r.title || "")).includes(co)) continue;
        const reps = r.mrep && r.mrep.email ? [r.mrep] : (repOf ? repOf(r.participants) : []);
        const repName = reps.map((x) => x.name).join("・") || (cal && cal.ownerName) || (r.host && r.host !== "オーナー" ? r.host : "");
        if (rp && !String(repName + " " + reps.map((x) => x.email).join(" ")).toLowerCase().includes(rp)) continue;
        const lk = H.coKey && coSf[H.coKey(company)];
        out.push({ id: r.id, 題名: (cal && cal.title) || r.title || "", 会社名: company, 担当: repName, 日時: jst(r.started_at || r.received_at), 長さ_分: r.duration_sec ? Math.round(r.duration_sec / 60) : null, 文字起こし: !!(r.has_tr || r.transcript_len), 参加者: r.participants || "", SF: { リードID: (cal && cal.sf && cal.sf.leadId) || "", 取引先ID: (cal && cal.sf && cal.sf.accountId) || "", 会社で結びつけた商談: lk ? `${lk.oppName}（${lk.oppId}）` : "" } });
        if (out.length >= lim) break;
      }
      return { 件数: out.length, 商談: out };
    }
    case "mochica_get_meeting": {
      if (!req.user) throw new Error("ログインが必要です");
      const id = String((args && args.id) || ""); const r = await mcMiitelGet(id); if (!r) throw new Error("その会議は SHOBO に入っていません");
      const H = mcpHooks.mochica || {}; const p = r.payload || {}; const v = p.video || p.meeting || p.data || p;
      const cal = p.mt_cal && !p.mt_cal.none ? p.mt_cal : null;
      const repOf = H.repIndex ? await H.repIndex().catch(() => null) : null;
      const reps = p.mt_rep && p.mt_rep.email ? [p.mt_rep] : (repOf ? repOf(r.participants) : []);
      // 議事録：MiiTel から届いた本文、なければ拡張機能が写した議事録（見出しと中身をつなぐ）
      let minutes = String(v.minutes || (typeof v.summary === "string" ? v.summary : "") || "").trim();
      if (!minutes && p.mt_summary != null) { const parts = []; const walk = (o, d) => { if (d > 6 || o == null) return; if (typeof o === "string") { if (o.trim()) parts.push(o.trim()); return; } if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; } if (typeof o === "object") { const h = o.title || o.heading || o.name; const c = o.content || o.text || o.body || o.summary; if (h || c) { parts.push([h, c].filter((x) => typeof x === "string" && x.trim()).join("\n")); return; } Object.values(o).forEach((x) => walk(x, d + 1)); } }; walk(p.mt_summary, 0); minutes = parts.join("\n\n"); }
      let tr = H.transcriptText ? H.transcriptText(p) : "";
      if (!tr && Array.isArray(v.transcript)) tr = v.transcript.map((u) => `${(u.speaker && (u.speaker.name || u.speaker)) || ""}: ${u.text || ""}`).join("\n");
      const want = !(args && args.transcript === false);
      const jst = (x) => x ? new Date(new Date(x).getTime() + 9 * 3600000).toISOString().slice(0, 16).replace("T", " ") : "";
      return { id, 題名: (cal && cal.title) || r.title || "", 会社名: (cal && cal.company) || "", 担当: reps.map((x) => `${x.name}（${x.email}）`).join("・") || (cal && cal.ownerName) || r.host || "", 日時: jst(r.started_at || r.received_at), 長さ_分: r.duration_sec ? Math.round(r.duration_sec / 60) : null, 参加者: r.participants || "",
        MiiTel: r.url || `https://mochica.app.miitel.com/app/video/${id}`, SF: { リードID: (cal && cal.sf && cal.sf.leadId) || "", 取引先ID: (cal && cal.sf && cal.sf.accountId) || "", 商談ごとに結びつけた商談ID: (p.mt_sfopp && p.mt_sfopp.id) || "" },
        議事録: minutes ? minutes.slice(0, 30000) : "（MiiTel の議事録はまだありません）",
        要約: (p.mt_review && p.mt_review.summary) || null, 営業フィードバック: (p.mt_review && p.mt_review.feedback) || null, AI分析: p.mt_deep || null,
        商談の段階: (p.mt_chapters && p.mt_chapters.chapters) || null,
        カレンダーの照合: p.mt_cal ? { 題名: p.mt_cal.title || "", 見つからなかった理由: p.mt_cal.none ? (p.mt_cal.reason || "") : "", 読んだ人: p.mt_cal.ownerName || p.mt_cal.owner || "", 予定の開始: p.mt_cal.start || "", 手で決めた: !!p.mt_cal.manual, 版: p.mt_cal.v || "" } : null,
        文字起こし: want ? (tr ? tr.slice(0, 120000) : "（文字起こしはまだありません）") : `（省略：${tr.length}文字）`, 文字起こし_文字数: tr.length };
    }
    case "set_meeting_title": {
      if (!req.user) throw new Error("ログインが必要です");
      const id = String((args && args.id) || "").trim(), title = String((args && args.title) || "").trim().slice(0, 200), company = String((args && args.company) || "").trim().slice(0, 120);
      if (!id || !title) throw new Error("id と title が必要です");
      // MOCHICA の会議か、kinbot の商談かを見分ける
      if (await mcMiitelGet(id)) {
        const H = mcpHooks.mochica || {}; if (!H.setTitle) throw new Error("いまは使えません（サーバーの準備中）");
        const cal = await H.setTitle(id, { title, company }, req.user);
        console.log(`[mcp] MOCHICA の題名を変えました：${id} →「${title}」 by ${req.user}`);
        return { 結果: "変えました", 種類: "MOCHICA", 題名: cal.title, 会社名: cal.company, SF: { リードID: (cal.sf && cal.sf.leadId) || "", 取引先ID: (cal.sf && cal.sf.accountId) || "" } };
      }
      const m = await getMeeting(id); if (!m) throw new Error("その id の商談は見つかりません（mochica_list_meetings の id か、list_meetings の bot_id を使ってください）");
      if (!req.isAdmin && String(m.owner || "").toLowerCase() !== String(req.user).toLowerCase()) throw new Error("自分の商談だけ題名を変えられます");
      // updateMeetingMeta は回数（round_no）も書き直すので、いまの回数を渡して消さないようにする
      const r0 = m.round_no ?? m.round ?? null;
      await updateMeetingMeta(id, { title, ...(r0 != null ? { round: r0 } : {}), ...(company ? { account: company } : {}) });
      console.log(`[mcp] kinbot の題名を変えました：${id} →「${title}」 by ${req.user}`);
      return { 結果: "変えました", 種類: "kinbot", 題名: title, 会社名: company || m.account || "" };
    }
    case "mochica_sf_form": {
      if (!req.user) throw new Error("ログインが必要です");
      const H = mcpHooks.mochica || {}; if (!H.sfFormData) throw new Error("いまは使えません（サーバーの準備中）");
      const r = await mcMiitelGet(String((args && args.id) || "")); if (!r) throw new Error("その会議は SHOBO に入っていません");
      const owner = await sfOwnerFor(req);
      const d = await H.sfFormData(owner, r);
      if (!d.opp) return { 結びついた商談: null, メモ: "この会議には SF の商談が結びついていません。会社名で sf_query（Opportunity）を探すか、SHOBO の画面で結びつけてください。" };
      return { 結びついた商談: { Id: d.opp.Id, 商談名: d.opp.Name, ステージ: d.opp.StageName, 取引先: d.opp.Account && d.opp.Account.Name, 完了予定日: d.opp.CloseDate },
        ステージの選択肢: d.stages, ステージごとの項目: (d.defs || []).map((x) => ({ 段階: x.label, ステージの値: x.stageValue, 項目: (x.fields || []).map((fl) => ({ 名前: fl.label, API名: fl.name, 型: fl.type, 選択肢: fl.options || undefined, いまの値: fl.name ? (d.current || {})[fl.name] ?? null : null, 必須: !!(fl.name && ((d.required || {})[x.key] || []).includes(fl.name)) })) })),
        書き方: "sf_update で sobject=Opportunity、id=上の Id、fields={API名: 値} を書く。ステージを進めるときは、その段階の必須の項目も一緒に入れる。" };
    }
    case "mochica_miitel_imported_ids": {
      if (!req.user) throw new Error("ログインが必要です");
      const rows = globalThis.mcMiitel ? await globalThis.mcMiitel.list(20000) : [];
      return { 件数: rows.length, ids: rows.map((r) => r.id) };
    }
    case "mochica_miitel_import": {
      if (!req.user) throw new Error("ログインが必要です");
      if (!globalThis.mcMiitel) throw new Error("取り込みの準備ができていません");
      const ms = Array.isArray(args && args.meetings) ? args.meetings.slice(0, 10) : [];
      const out = [];
      for (const m of ms) {
        const id = String(m.id || "").trim(); if (!id) { out.push({ ok: false, error: "id がありません" }); continue; }
        const tr = m.transcript; const trLen = Array.isArray(tr) ? tr.length : typeof tr === "string" ? tr.length : 0;
        const st = m.started_at && !isNaN(Date.parse(m.started_at)) ? new Date(m.started_at).toISOString() : null;
        const saved = await globalThis.mcMiitel.save({ id, kind: "Claude（MiiTel の MCP から取り込み）", title: String(m.title || ""), startedAt: st, host: String(m.host || ""), participants: String(m.participants || "").slice(0, 500),
          durationSec: Number(m.duration_sec) || null, transcriptLen: trLen, url: String(m.url || ""), payload: { source: "claude-mcp", by: req.user, video: { id, title: m.title || "", started_at: st, host: m.host || "", participants: m.participants || "", duration: m.duration_sec || null, url: m.url || "", transcript: tr || null, minutes: m.minutes || "" } } });
        out.push({ id, ok: !!saved, title: m.title || "" });
      }
      return { 取り込んだ: out.filter((o) => o.ok).length, 結果: out };
    }
    case "sf_create": {
      if (!(await canUseSf(req))) throw new Error("Salesforceの作成は許可されていません（kinbot のメンバーなら使えます。うまくいかないときは管理者に聞いてください）");
      const so = String(args && args.sobject || "");
      if (!SF_WRITE_OBJECTS.has(so)) throw new Error(`このオブジェクトは作成できません（許可: ${[...SF_WRITE_OBJECTS].join(", ")}）`);
      const owner = await sfOwnerFor(req);
      const fields = { ...((args && args.fields) || {}) };
      // 業種は必須（リード・取引先）（2026-11-12 田中さん：Claude で SF を書くときも業種を入れる）
      let indNote = "";
      if (so === "Opportunity" && fields.AccountId) indNote = await ensureAccountIndustry(owner, fields.AccountId);
      if ((so === "Lead" || so === "Account") && globalThis.kbIndustry) {
        const opts = (await globalThis.kbIndustry.options(owner).catch(() => [])).map((o) => o.value);
        if (fields.Industry && opts.length && !opts.includes(String(fields.Industry))) throw new Error(`業種（Industry）は SF の選択肢から選んでください：${opts.join("／")}`);
        if (!fields.Industry) {
          const co = String(fields.Company || fields.Name || "").trim();
          const g = co ? await globalThis.kbIndustry.guess(owner, co, { website: String(fields.Website || "") }).catch(() => "") : "";
          if (!g) throw new Error(`業種（Industry）が必須です。ネットで調べても決められませんでした。次の選択肢から選んで fields.Industry に入れてやり直してください：${opts.join("／")}`);
          fields.Industry = g; indNote = `業種は「${g}」を入れました（ネットで調べた事業内容から）。違っていれば sf_update で直してください。`;
        }
      }
      const by = await sfByNameMcp(req, owner);
      if (by && (so === "Task" || so === "Event")) fields.Description = `記録した人：${by}（kinbot から代理で記録）\n${fields.Description || ""}`.trim();
      const r0 = await sfCreateRecord(owner, so, fields);
      const r = indNote ? { ...(r0 || {}), 業種: indNote } : r0;
      return by ? { ...(r || {}), 代理: `代理アカウントで作成しました（記録した人：${by}）` } : r;
    }
    default:
      throw new Error(`不明なツール: ${name}`);
  }
}

// 商談（Opportunity）を Claude から作る・更新するときは、取引先の業種（Industry）を必ず入れる（2026-11-12 田中さん：kinbot のコネクタを使う全員）
//   取引先の業種が空なら、ネットで事業内容を調べて SF の選択肢から入れる。決められなければ止めて、選択肢を返す（Claude が選んで取引先に入れてからやり直す）
// 従業員数（NumberOfEmployees）も同じく必須（2026-11-16 田中さん）：空なら kincall のリスト→SF・gBizINFO・ネットの順で調べて入れる。分からなければ止める
async function ensureAccountIndustry(owner, accountId) {
  const aid = String(accountId || "").replace(/[^a-zA-Z0-9]/g, ""); if (!aid || !globalThis.kbIndustry) return "";
  const a = await sfQuery(owner, `SELECT Id, Name, Industry, NumberOfEmployees, Website FROM Account WHERE Id = '${aid}'`).then((d) => d?.records?.[0]).catch(() => null);
  if (!a) return "";
  let empNote = "";
  if (!(Number(a.NumberOfEmployees) > 0) && globalThis.kbIndustry.employees) {
    const n = await globalThis.kbIndustry.employees(owner, a.Name, { website: a.Website || "" }).catch(() => 0);
    if (!n) throw new Error(`取引先「${a.Name}」（${a.Id}）の従業員数（NumberOfEmployees）が空です。従業員数は必須なので、会社のサイト・求人・会社データベースで調べて、先に sf_update（sobject=Account, id=${a.Id}, fields={NumberOfEmployees: 数字}）で入れてから、もう一度この操作をしてください。`);
    try { await sfUpdateRecord(owner, "Account", a.Id, { NumberOfEmployees: n }); empNote = `取引先「${a.Name}」の従業員数が空だったので「${n}」を入れました（kincall のリストや会社の情報から）。違っていれば sf_update で直してください。`; }
    catch (e) { empNote = `取引先「${a.Name}」の従業員数は「${n}」と調べましたが、権限が無くて入れられませんでした（${String(e.message || "").slice(0, 80)}）。`; }
  }
  if (a.Industry) return empNote;
  return [empNote, await ensureIndustryOnly(owner, a)].filter(Boolean).join(" ");
}
async function ensureIndustryOnly(owner, a) {
  const opts = (await globalThis.kbIndustry.options(owner).catch(() => [])).map((o) => o.value);
  const g = await globalThis.kbIndustry.guess(owner, a.Name, { website: a.Website || "" }).catch(() => "");
  if (!g) throw new Error(`取引先「${a.Name}」（${a.Id}）の業種（Industry）が空です。業種は必須なので、この会社の事業内容を調べて次の選択肢から1つ選び、先に sf_update（sobject=Account, id=${a.Id}, fields={Industry: …}）で入れてから、もう一度この操作をしてください。選択肢：${opts.join("／")}`);
  try { await sfUpdateRecord(owner, "Account", a.Id, { Industry: g }); return `取引先「${a.Name}」の業種が空だったので「${g}」を入れました（ネットで調べた事業内容から）。違っていれば sf_update で直してください。`; }
  catch (e) { return `取引先「${a.Name}」の業種は「${g}」と見立てましたが、権限が無くて入れられませんでした（${String(e.message || "").slice(0, 80)}）。取引先の所有者に頼んでください。`; }
}
async function oppAccountId(owner, oppId) {
  const id = String(oppId || "").replace(/[^a-zA-Z0-9]/g, ""); if (!id) return "";
  return sfQuery(owner, `SELECT AccountId FROM Opportunity WHERE Id = '${id}'`).then((d) => d?.records?.[0]?.AccountId || "").catch(() => "");
}

// ---- JSON-RPC ハンドラ ----
async function handleRpc(body, req, opts = {}) {
  const tools = opts.tools || TOOLS;
  const serverInfo = opts.serverInfo || SERVER_INFO;
  const { id, method, params } = body || {};
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  try {
    if (method === "initialize") {
      return ok({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo,
      });
    }
    if (method === "notifications/initialized") {
      return null; // 通知には応答不要
    }
    if (method === "tools/list") {
      return ok({ tools });
    }
    if (method === "tools/call") {
      const name = params && params.name;
      const args = (params && params.arguments) || {};
      const t0 = Date.now();
      try {
        const data = await (opts.call ? opts.call(name, args, req) : callTool(name, args, req));
        auditMcpCall(name, args, req, { ok: true, ms: Date.now() - t0 });   // MOCHICA の監査ログ（書き込みツールだけ残る）
        countMcpTool(serverInfo.name, name, req, true);   // どのツールがよく呼ばれているか（kinbot_usage で読む）
        return ok({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
      } catch (e) {
        auditMcpCall(name, args, req, { ok: false, error: e.message, ms: Date.now() - t0 });
        countMcpTool(serverInfo.name, name, req, false);
        // ツール実行エラーはプロトコルエラーではなく、isError付きの結果として返すのがMCP流
        return ok({ content: [{ type: "text", text: `エラー: ${e.message}` }], isError: true });
      }
    }
    if (method === "ping") {
      return ok({});
    }
    return err(-32601, `メソッドが見つかりません: ${method}`);
  } catch (e) {
    return err(-32603, e.message || "内部エラー");
  }
}

// ほかのファイルで作った道具（kinXs など）を、別のコネクタとして出す
export function mountMcpEndpoint(app, path, { tools, serverInfo, call }) {
  const opts = { tools, serverInfo, call };
  app.post(path, async (req, res) => {
    const body = req.body;
    try {
      if (Array.isArray(body)) {
        const results = [];
        for (const item of body) { const r = await handleRpc(item, req, opts); if (r) results.push(r); }
        if (!results.length) return res.status(202).end();
        return res.json(results.length === 1 ? results[0] : results);
      }
      const result = await handleRpc(body, req, opts);
      if (!result) return res.status(202).end();
      res.json(result);
    } catch (e) { res.status(500).json({ jsonrpc: "2.0", id: body && body.id, error: { code: -32603, message: e.message } }); }
  });
  app.get(path, (req, res) => res.status(200).json({ name: serverInfo.name, protocol: "mcp", transport: "streamable-http" }));
}
// Expressにマウントする関数
// Claude チャットで読む（/r/…）から、道具の一覧を引くため（2026-12-09）
export function mcpToolsOf(server) { return server === "kincall" ? CALL_TOOLS : TOOLS; }
export function mountMcpServer(app) {
  const KINCALL_INFO = { name: "kincall", version: "1.0.0" };
  // 1つのMCPエンドポイントを作る（tools＝出すツール、serverInfo＝名前）
  const mount = (path, opts) => {
    app.post(path, async (req, res) => {
      const body = req.body;
      try {
        if (Array.isArray(body)) {
          const results = [];
          for (const item of body) {
            const r = await handleRpc(item, req, opts);
            if (r) results.push(r);
          }
          if (!results.length) return res.status(202).end();
          return res.json(results.length === 1 ? results[0] : results);
        }
        const result = await handleRpc(body, req, opts);
        if (!result) return res.status(202).end(); // 通知
        res.json(result);
      } catch (e) {
        console.error("[mcp]", e.message);
        res.status(500).json({ jsonrpc: "2.0", id: body && body.id, error: { code: -32603, message: e.message } });
      }
    });
    app.get(path, (req, res) => {
      try {
        res.status(200).json({ name: (opts.serverInfo || SERVER_INFO).name, protocol: "mcp", transport: "streamable-http" });
      } catch (e) {
        console.error("[mcp] GET failed", e && e.stack ? e.stack : e);
        res.status(500).end();
      }
    });
  };
  // kinbot（商談・案件）＝これまでどおり /mcp
  mount("/mcp", { tools: TOOLS, serverInfo: SERVER_INFO });
  // kincall（架電）＝架電ツールだけの別コネクタ /kincall/mcp
  mount("/kincall/mcp", { tools: CALL_TOOLS, serverInfo: KINCALL_INFO });
}
