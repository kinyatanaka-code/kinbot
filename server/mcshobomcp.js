// SHOBO（kinbot for MOCHICA）のコネクタ（2026-11-29 田中さん「SHOBO は SHOBO で MCP を作ってほしい。MOCHICALL も分析できるように」）
//   Claude.ai から /shobo/mcp で読む。DOC の kinbot（/mcp）と混ざらないよう、MOCHICA の道具だけを出す。
//   すべて読み取り。AI も有料の外のサービスも呼ばない（データベースと、すでにある SHOBO の読み取りを使うだけ）
import { dbPool, listUsers, mcMiitelGet } from "./db.js";
import { callTool, mcpHooks } from "./mcp.js";
import { sfQuery } from "./salesforce.js";

const P = () => dbPool();
const jstDay = (s, def) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? `${m[1]}-${m[2]}-${m[3]}` : def; };
const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + "01";
// 「YYYY-MM-DD」（日本の日付）を、その日の 0 時（日本）の時刻に
const dayStartUtc = (d) => new Date(Date.parse(d + "T00:00:00+09:00"));
async function nameMap() {
  const m = new Map();
  for (const u of await listUsers().catch(() => [])) if (u && u.email) m.set(String(u.email).toLowerCase(), u.name || u.email);
  return m;
}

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
  { name: "mochicall_fill_stats", description: "【管理者だけ】MOCHICALL のリードのデータ充足率（読み取り）。画面の充足率と同じ数え方。全体・今日の100件・リストごと・メンバーごと・切り口（項目）ごとに、分かっている／確認済みで無し／自動で調べ中／自動では分からない の件数と率、直近14日の率の動き。night に、自動で埋める重い処理（夜の窓 21:00〜翌7:00 だけ動く）がいま止まっているか・動いているか・次に動く時刻が入る。",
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
  // ---- SF の操作（2026-12-06 福井さん「SHOBO に SF 操作機能を。特定のリードの商談立ち上げと、商談ステージ移行の埋め作業を自動で。kinbot の実装の移植で」）
  //   立ち上げ・ステージの書き込みは、画面と同じ処理を呼ぶ（道具のために作り直すと画面とずれるため）。AI も有料の外のサービスも呼ばない
  //   （項目の値は、Claude が mochica_get_meeting の文字起こしを読んで決める）
  { name: "sf_query", description: "Salesforce を SOQL で読む（読み取り）。kinbot のコネクタの sf_query と同じ。リード・取引先・商談の ID やいまの値を確かめるのに使う。例：SELECT Id, Name, StageName FROM Opportunity WHERE Account.Name LIKE '%会社名%'",
    inputSchema: { type: "object", properties: { soql: { type: "string", description: "SOQL 文" } }, required: ["soql"] } },
  { name: "mochicall_sf_launch", description: "【管理者だけ】MOCHICALL でアポを取ったリードを、SF でコンバートして商談を立ち上げる。log（アポの記録の id）・lead（MOCHICALL のリードの id）・sfLeadId（SF のリードの Id）・company（会社名の一部）のどれかで1社を決める（そのリードのいちばん新しいアポの記録を使う。何社にも当たったら候補を返すだけで何もしない）。既定は試しで、SF には書かずに、商談名・所有者（担当 FS）・主キャンペーンソース・インターン生を返す。confirm=true で本当に立ち上げる。コンバートは取り消せないので、必ず先に試しの中身を人に見せて「はい」をもらってから confirm=true で呼ぶ。中身はアポの30分後の自動の立ち上げ・画面の「立ち上げる」と同じ（空の必須項目を埋める・重複のときは既存の取引先へ付ける・担当 FS に知らせる）。立ち上げ済みなら二重に作らずその商談を返す。アポの記録が無いリード・顧客リスト（CS）のアポ・担当 FS が決まっていないアポは立ち上げない。",
    inputSchema: { type: "object", properties: { log: { type: "number", description: "アポの記録の id（mochicall_call_logs の id）" }, lead: { type: "number", description: "MOCHICALL のリードの id" }, sfLeadId: { type: "string", description: "SF のリードの Id（00Q…）" }, company: { type: "string", description: "会社名の一部" }, confirm: { type: "boolean", description: "true で本当に立ち上げる（取り消せない）。省くと試しだけ" } } } },
  { name: "mochica_sf_stage_fill", description: "SHOBO の商談（MiiTel の会議）に結びついた SF の商談を、次のステージへ進め、そのステージで入れる項目を埋める（ステージ移行の埋め作業）。stage（移るステージ。02・SS02 など番号で）を渡し、values を省くと、そのステージの項目（API 名・型・選択肢・いまの値・必須か）と、まだ空の必須を返す（読み取り）。項目の値は mochica_get_meeting の文字起こし・議事録だけを根拠に決め、話に出ていないことは入れない（昇格日は商談の日）。values（{API名: 値}）を渡すと、入れたあとの姿と、まだ足りない必須を返す。confirm=true で SF に書く（画面の「SF に記録」と同じ処理：必須が空なら書かずに止め、SF に止められた項目は次から必須として覚える）。書く前に、入れる値を人に見せて確かめてもらう。",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "MiiTel の会議の ID（mochica_list_meetings の id）" }, stage: { type: "string", description: "移るステージ（01〜06・08・99。SS02 や「02：有効商談」でもよい）" }, values: { type: "object", description: "入れる値 {API名: 値}。選択肢の項目は選択肢の文字そのまま、日付は YYYY-MM-DD、複数選択は ; でつなぐ" }, confirm: { type: "boolean", description: "true で SF に書く。省くと書かずに確かめるだけ" } }, required: ["id", "stage"] } },
  { name: "mochicall_flow", description: "【管理者だけ】リードの流れ7段（読み取り）。段ごとの件数・落ちた件数と理由の上位、ICP（点の付け方・帯）とアポ獲得条件のいまの設定、アポ確率の当たり具合（学び直しの結果・予測の帯ごとの実際のアポ率・これまでの学び直し）。",
    inputSchema: { type: "object", properties: { fresh: { type: "boolean", description: "覚えている数を使わずに数え直す" } } } },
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

export async function shoboMcpCall(name, args, req) {
  const a = args || {};
  if (["mochica_list_meetings", "mochica_get_meeting", "mochica_bales_leads", "mochica_sf_form", "sf_query"].includes(name)) return callTool(name, a, req);
  if (name === "mochicall_sf_launch") return sfLaunchTool(a, req);
  if (name === "mochica_sf_stage_fill") return stageFillTool(a, req);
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
