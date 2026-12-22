// server/analyzer.js
// 要約・提案を生成。LLM_PROVIDER で gemini / anthropic / ollama を切替。
import { geminiErrorText, isShoboCall } from "./gemini_failover.js";
import { retrieve } from "./retrieval.js";
import { getSettings } from "./db.js";
import { readFileSync } from "fs";
const PROVIDER = (process.env.LLM_PROVIDER || "gemini").toLowerCase();

// 抜け漏れチェックの既定項目（設定で上書き可能）
export const DEFAULT_CHECK_ITEMS = [
  "課題・ニーズ",
  "予算",
  "決裁者・決裁プロセス",
  "導入時期",
  "現状・競合（既存の取り組み/比較対象）",
  "次のステップ（合意）",
];
// biz="mochica" のときは MOCHICA 用（checkItemsMochica）。DOC と MOCHICA でプロンプト設定を分ける（2026-11-17 田中さん）
export async function getCheckItems(biz = "") {
  try {
    const s = await getSettings();
    const a = s && (biz === "mochica" ? s.checkItemsMochica : s.checkItems);
    return Array.isArray(a) && a.length ? a.slice(0, 15) : DEFAULT_CHECK_ITEMS;
  } catch {
    return DEFAULT_CHECK_ITEMS;
  }
}

// 要約の追加指示（設定でユーザーが自由に指定。空なら無し）
export async function getSummaryPrompt() {
  try {
    const s = await getSettings();
    return s && typeof s.summaryPrompt === "string" ? s.summaryPrompt.trim() : "";
  } catch { return ""; }
}

// カスタム分析プロンプト（設定でユーザーが貼り付けた任意のプロンプト。空なら機能オフ）
export async function getCustomPrompt(biz = "") {
  try {
    const s = await getSettings();
    const k = biz === "mochica" ? "customPromptMochica" : "customPrompt";   // MOCHICA は MOCHICA 用だけを見る（DOC の指示は使わない）
    return s && typeof s[k] === "string" ? s[k].trim() : "";
  } catch { return ""; }
}

// ユーザー定義プロンプトを、その商談の文字起こしに対して実行する。
// プロンプト内の {transcript}/{文字起こし}/{ここに…挿入} を文字起こしに置換。無ければ末尾に添付。
export async function runCustomAnalysis(transcript, prompt) {
  const p = String(prompt || "").trim();
  if (!p) return "";
  const text = transcriptToText(transcript).slice(0, 45000);
  const ph = /\{\s*(transcript|文字起こし|ここに[^}]*挿入[^}]*)\s*\}/;
  let user;
  if (ph.test(p)) user = p.replace(ph, text);
  else user = `${p}\n\n# 対象の文字起こし\n"""\n${text}\n"""`;
  const sys = "あなたは与えられた指示に厳密に従って商談を分析するアシスタントです。指示に書かれたフォーマット・ルールをそのまま守って出力してください。"
    + "出力は、完成した本文だけにしてください。ルールの確認・点検・下書き・前置き・あとがきは書かないでください。";
  //   出力枠を広げる（2026-12-01 皆葉さん「要約が途中で切れる」：2500 では長い議事録が途中で切れていた）
  let out = String(await callLLM(sys, user, 8000, { json: false }) || "");
  //   AI が最後に付ける「ルール点検：…」などの自己点検を切り落とす（同「プロンプトらしき文章が出る」）
  out = out.replace(/\n+[ 　]*[#＃*【■]*[ 　]*(ルール点検|ルールの点検|ルール確認|ルールの確認|フォーマット確認|チェック結果|セルフチェック)[\s\S]*$/, "").trim();
  return out;
}
function summaryInstructionBlock(instr) {
  if (!instr) return "";
  return (
    `\n【要約の追加指示（設定で指定・要約作成時に最優先で反映）】\n"""\n${String(instr).slice(0, 4000)}\n"""\n` +
    `summary の各項目は、この追加指示のトーン・観点・粒度・書式に従って書くこと。ただし出力JSONの構造とキー名は変更しない。\n`
  );
}

// 商談内容に近い自社ナレッジだけを抽出してプロンプト用ブロックに整形（無ければ空）
async function knowledgeBlock(queryText) {
  try {
    const ctx = await retrieve(queryText, { topK: 6, maxChars: 4000 });
    if (!ctx) return "";
    return (
      `\n【自社ナレッジ（関連箇所のみ）】(提案・異議対応・御礼メールの根拠に使う。ここに無い事実は作らない)\n` +
      `"""\n${ctx}\n"""\n`
    );
  } catch {
    return "";
  }
}

// --- ライブ中の「要約＋次の一手」 ---
const LIVE_PROMPT = `あなたは B2B 商談に同席するベテランの営業コーチです。
発言は「話者名: 内容」の形で渡されます（話者分離は正確です）。
あなたが支援する自社の営業担当の名前は user メッセージ内で指定されます。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "summary": {
    "overview": "商談全体の状況を2〜3文で",
    "key_points": ["論点や重要発言"],
    "agreements": ["合意・確定事項"],
    "action_items": ["宿題・次アクション"],
    "customer_concerns": ["相手の懸念・不安・反対の兆候"]
  },
  "coverage": [
    { "item": "（userメッセージで与えられたチェック項目名をそのまま）", "status": "covered | partial | missing", "note": "聞けた内容、または『まだ何が不明か/何を聞くべきか』を短く" }
  ],
  "objections": [
    { "objection": "相手が示した懸念・不安・反対（要約。例: 価格が高い / 他社と比較中 / 今は不要 / 効果が不明）", "response": "その懸念に刺さる切り返しトークを1〜2文（自社ナレッジを根拠に）", "basis": "根拠（ナレッジの事実・数字など。無ければ空文字）" }
  ],
  "landed": [
    { "text": "営業の発言で相手に刺さった/響いたトークの要約", "why": "なぜ刺さったか（相手の反応など）を一言" }
  ],
  "suggestions": [
    { "type": "question | objection | closing | info", "title": "12文字程度", "detail": "今すぐ使える具体策を1〜2文" }
  ]
}
ルール:
- coverage は user メッセージの「チェック項目」を全て、その項目名のまま返す。確認できていれば covered、断片的なら partial、未確認なら missing。note は未確認なら「何を聞くべきか」を一言。
- objections は相手が懸念・不安・反対を示した場合に、それぞれ「懸念」と「刺さる言い返しトーク」をセットで最大3件。該当が無ければ空配列 []。切り返しは自社ナレッジを根拠に、無い情報は作らない。
- landed は営業の発言で明確に相手へ刺さった/前向きな反応を引き出したトークがあれば最大2件。無ければ空配列 []。
- suggestions は最大3件。直近を重視。
- 憶測で事実を作らない。日本語で簡潔に。`;

// --- 商談後の「要約＋営業フィードバック」 ---
const REVIEW_PROMPT = `あなたは B2B 営業のベテランマネージャーです。
商談の文字起こし（「話者名: 内容」形式、話者分離は正確）を読み、
自社の営業担当（user で指定）への振り返りを行います。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "summary": {
    "overview": "商談全体の状況を3〜4文で",
    "key_points": ["論点・重要発言"],
    "agreements": ["合意・確定事項"],
    "action_items": ["宿題・次アクション（誰が・いつまでに・何を、が分かるように）"],
    "customer_concerns": ["相手の懸念・反対の兆候"]
  },
  "feedback": {
    "overall": "営業担当のパフォーマンス総評を3〜4文で。良し悪しを率直に",
    "good_points": ["良かった点（具体的な発言や対応を引用気味に）"],
    "improvements": ["改善点（次はこうするとよい、を具体的に）"],
    "missed": ["見落とし・機会損失（拾えなかった購買シグナルや未確認事項）"],
    "next_steps": ["次回までにやるべきこと"]
  }
}
ルール: 実際に話された情報だけを使う。話題に出ていないことは推測で作らない。具体的に、率直に。日本語で。`;

export function analyzerInfo() {
  return { provider: PROVIDER, model: modelFor() };
}
function modelFor() {
  if (PROVIDER === "anthropic") return process.env.ANALYZER_MODEL || "claude-sonnet-4-6";
  if (PROVIDER === "ollama") return process.env.OLLAMA_MODEL || "qwen2.5";
  if (PROVIDER === "groq") return process.env.GROQ_MODEL || "llama-3.3-70b-versatile";   // 設定はresolveGroqModelで反映
  if (PROVIDER === "openai") return process.env.OPENAI_MODEL || "gpt-4o-mini";
  return process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
}

// ライブ：要約＋次の一手＋チェック＋異議対応
export async function analyze({ transcript, prevSummary, repName, extraItems }) {
  const know = await knowledgeBlock(String(transcript || "").slice(-2000));
  const teamItems = await getCheckItems();
  // この商談の重点（事前ブリーフの「今日詰めるべき点」）を🎯付きで加える
  const extra = (Array.isArray(extraItems) ? extraItems : [])
    .map((x) => "🎯 " + String(x || "").trim())
    .filter((x) => x.length > 3);
  // チーム項目＋商談ごとの重点をマージ（重複除去・上限15）
  const seen = new Set();
  const items = [];
  for (const it of [...teamItems, ...extra]) {
    const k = String(it).replace(/[\s🎯]/g, "");
    if (k && !seen.has(k)) { seen.add(k); items.push(String(it)); }
    if (items.length >= 15) break;
  }
  const user =
    `自社の営業担当（支援対象）: ${repName || "（未指定）"}\n` +
    `チェック項目（このリストの各項目を coverage で評価。項目名はそのまま使う。🎯 はこの商談の重点）: ${JSON.stringify(items)}\n` +
    know +
    summaryInstructionBlock(await getSummaryPrompt()) +
    (prevSummary ? `\nこれまでの要約(参考):\n${JSON.stringify(prevSummary)}\n` : "") +
    `\n商談の文字起こし(古い→新しい):\n"""\n${transcript}\n"""\n\n` +
    `最新状況の要約・チェック充足・異議対応・次の一手を JSON で返してください。異議対応/提案は自社ナレッジを根拠に。`;
  const text = await callLLM(LIVE_PROMPT, user, 1800);
  const o = parseJson(text);
  return {
    summary: o.summary || {},
    coverage: Array.isArray(o.coverage) ? o.coverage : [],
    objections: Array.isArray(o.objections) ? o.objections : [],
    landed: Array.isArray(o.landed) ? o.landed : [],
    suggestions: Array.isArray(o.suggestions) ? o.suggestions : [],
  };
}

// 商談後：要約＋営業フィードバック（履歴画面から）
// ユーザーフォロー（CS）の打ち合わせかどうか：題名で見分ける（商談履歴の「ユーザーフォロー」と同じ見分け方）
export function isFollowMeetingTitle(t) { return /【ユ[/／]フォ】|ユーザーフォロー|キックオフ|フォローMTG|定例/.test(String(t || "")); }
//   CS 用の要約の型（2026-11-30 皆葉さん「CS用プロンプトを追加してほしい」）。設定の summaryPromptCs があればそちらを使う
//   2026-12-01 皆葉さん「先方への依頼事項と弊社側の対応事項、NA、話した内容をメインで要約してほしい」「再実行のたびに内容が変わる」：
//   4つの見出しに絞り、毎回同じ並び・同じ書き方にする（温度も 0 にして、同じ商談なら同じ要約になるように）
export const CS_SUMMARY_PROMPT_DEFAULT = `この打ち合わせは、受注後のユーザーフォロー（CS）です。要約は、次の4つをメインにまとめてください。
【話した内容】今日の打ち合わせで話したこと・決まったこと・先方からの質問と弊社の回答（話の順に箇条書き）
【ご依頼事項】先方にお願いしたこと（だれが・いつまでに・何を）
【弊社対応事項】弊社がやること（だれが・いつまでに・何を）
【NA】次回アクション（次回の日時と内容。決まっていなければ「未定」）
書き方の決まり：
・key_points には【話した内容】を、action_items には【ご依頼事項】【弊社対応事項】【NA】を、それぞれ各行の頭に見出しを付けて入れる（例「【ご依頼事項】先方：FAQの確認（12/18まで）」）
・話に出なかったものは「なし」と書く。話していないことは書かない
・毎回同じ見出し・同じ並びで書く。言い回しを変えたり、項目を足したりしない`;
export async function getSummaryPromptCs() {
  try { const s = await getSettings(); const v = s && typeof s.summaryPromptCs === "string" ? s.summaryPromptCs.trim() : ""; return v || CS_SUMMARY_PROMPT_DEFAULT; } catch { return CS_SUMMARY_PROMPT_DEFAULT; }
}
export async function analyzeMeeting({ transcript, repName, dateStr, speakers, title }) {
  const isCs = isFollowMeetingTitle(title);
  const ctx = [];
  if (dateStr) ctx.push(`日時: ${dateStr}`);
  if (speakers && speakers.length) ctx.push(`参加者（話者名）: ${speakers.join("、")}`);
  ctx.push(`自社の営業担当: ${repName || "（未指定）"}`);
  const 全文 = String(transcript || "");
  // 長い商談は、そのまま渡すと出力が上限で切れてしまう。
  // 先に前半・後半…に分けて「話の要点」を作り、それをもとに最終の要約を作る。
  let 素材 = 全文;
  const 上限 = 24000;
  if (全文.length > 上限) {
    const 塊 = [];
    for (let i = 0; i < 全文.length; i += 12000) 塊.push(全文.slice(i, i + 12000));
    const 要点 = [];
    for (let i = 0; i < 塊.length && i < 6; i++) {
      const t = await callLLM(
        "あなたは商談の記録係です。渡された部分の内容を、後で要約に使えるように、話の流れが分かる箇条書きでまとめてください。JSONではなく文章で返してください。省略しすぎないこと。",
        `商談の文字起こし（${i + 1}/${Math.min(塊.length, 6)}）:\n"""\n${塊[i]}\n"""`,
        1200, { json: false }
      ).catch(() => "");
      if (t) 要点.push(`【${i + 1}つ目】\n${t}`);
    }
    if (要点.length) 素材 = 要点.join("\n\n") + `\n\n（※長い商談のため、上のまとめをもとに要約してください）`;
  }
  const know = await knowledgeBlock(素材.slice(-3000));
  const user =
    ctx.join("\n") +
    know +
    summaryInstructionBlock(isCs ? await getSummaryPromptCs() : await getSummaryPrompt()) +
    `\n\n商談の文字起こし:\n"""\n${素材}\n"""\n\n` +
    `この商談を、指定テンプレートの要約と営業フィードバックとして JSON で返してください。話された情報だけを使ってください。改善提案は自社ナレッジを踏まえて。`;
  // 要約＋フィードバックのJSONは項目が多く、テンプレ次第で4000では途中切れ(MAX_TOKENS)する。
  // Geminiで完了させて控え(Groq=小さいTPM)に落とさないよう、出力枠を広めに取る。
  const text = await callLLM(REVIEW_PROMPT, user, 8000);
  let o = parseJson(text);
  //   要約が途中で切れて JSON が読めなかったときは、出力枠を広げて1回だけやり直す（2026-11-30 皆葉さん「各商談の要約が途中で止まる」）
  if (!o.summary || !Object.keys(o.summary).length) {
    console.warn(`[要約] 読み取れなかったので、出力枠を広げてやり直します（${String(text || "").length}字で止まっていた）`);
    const t2 = await callLLM(REVIEW_PROMPT, user + "\n\n※前回は途中で切れました。各項目は短めの箇条書きにして、必ず最後まで JSON を閉じてください。", 16000).catch(() => "");
    const o2 = parseJson(t2); if (o2.summary && Object.keys(o2.summary).length) o = o2;
  }
  return { summary: o.summary || {}, feedback: o.feedback || {} };
}

// 商談後：深掘り分析（スコア・BANT・購買シグナル等）
const DEEP_PROMPT = `あなたは B2B 営業のアナリストです。商談の文字起こし（「話者名: 内容」形式、話者分離は正確）を読み、
自社の営業担当（user で指定）の商談を多角的に評価します。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "scores": { "hearing": 1, "proposal": 1, "closing": 1, "listening": 1 },
  "score_reasons": { "hearing": "そのスコアにした理由を、商談内の事実に基づき1〜2文で", "proposal": "...", "closing": "...", "listening": "..." },
  "bant": { "budget": "確認できた内容、無ければ『未確認』", "authority": "...", "need": "...", "timeline": "..." },
  "needs": ["把握できた相手の課題・ニーズ"],
  "buying_signals": ["前向きな発言・関心の兆候"],
  "objections": ["懸念や反論 → それへの対応の良し悪し を1行で"],
  "next_step": "次アクションが具体的に握れたか（日時・担当・宿題）。曖昧なら指摘",
  "competitors": ["言及された競合（無ければ空配列）"],
  "deal_status": "進行中 | 受注 | 失注 | 保留 のいずれか1つ（この商談時点での案件の状態を推定）",
  "deal_status_reason": "その判断の根拠を商談内の事実で1文",
  "rep_habits": ["営業担当の話し方の癖・口癖（例:『えーと』が多い、専門用語が多い、一方的になりがち 等）。具体的に"],
  "customer_reactions": ["顧客の反応の特徴（前向き／慎重／価格に敏感 など）。具体的な発言を踏まえて"],
  "coaching": ["実際の発言を引用しつつ、次はこうすると良いという助言"]
}
ルール: scores は各1〜5の整数（hearing=ヒアリング, proposal=提案, closing=クロージング, listening=傾聴）。
score_reasons は各スコアの根拠を必ず書く。事実に基づき、憶測で作らない。該当が無ければ空配列や『未確認』。
deal_status は: 受注=契約/発注が確定、失注=断られた/見送り/競合決定、保留=長期停滞や優先度低下が明確、それ以外は進行中。明確な根拠がなければ「進行中」。日本語で簡潔に。`;

export const PHASE_GUIDE = {
  "01": "フェーズ01（初回商談）。重視点: 関係構築、相手の課題/状況のヒアリング、自社の価値の初期提示、次回につなげるアポ設定。",
  "02": "フェーズ02（有効商談）。重視点: 課題・ニーズが本物かの見極め、予算/時期/必要性の確認、提案価値のすり合わせ、案件化の手応え。",
  "03": "フェーズ03（担当者合意）。重視点: 窓口担当者の合意形成、懸念・反論への対応、社内へ上げてもらうための材料提供、意思決定プロセスの把握。",
  "04": "フェーズ04（企画決定者合意）。重視点: 決裁者の合意・承認、最終条件の調整、不安の解消、契約・導入に向けた具体的な次アクションの確定。",
};

export async function analyzeDeep({ transcript, repName, phase, lostSignals }) {
  const phaseNote = phase && PHASE_GUIDE[phase]
    ? `\nこの商談の営業フェーズ: ${PHASE_GUIDE[phase]}\nコーチングと next_step は、このフェーズで特に重要な観点を優先して評価してください。\n`
    : "";
  const lostNote = Array.isArray(lostSignals) && lostSignals.length
    ? `\n【過去の失注に多かった予兆（参考）】これらに該当する発言・状況があれば deal_status の判定で重視してください:\n` +
      lostSignals.slice(0, 12).map((g) => `- ${g.phrase}${g.why ? "（" + g.why + "）" : ""}`).join("\n") + "\n"
    : "";
  const user =
    `自社の営業担当: ${repName || "（未指定）"}\n` +
    phaseNote + lostNote +
    `\n商談の文字起こし:\n"""\n${transcript}\n"""\n\n` +
    `この商談を多角的に分析し、JSON で返してください。`;
  const text = await callLLM(DEEP_PROMPT, user, 2500);
  return parseJson(text);
}

// 過去の失注商談から「失注の予兆フレーズ/状況」を抽出
const LOST_SIGNAL_PROMPT = `あなたは B2B 営業の失注分析の専門家です。
複数の「失注した商談」のデータ（要約・懸念・対応など）を読み、顧客側に現れた“失注につながる予兆”を、現場で見分けられる具体的な形で抽出します。
必ず次の JSON のみ出力（前置き・コードフェンス禁止）:
{ "signals": [ { "phrase": "顧客が言いがち/起きがちな失注の予兆（具体的な発言例や状況。例:『社内で持ち帰って検討します』が繰り返される / 予算が今期は取れない / 既に他社で進めている）", "why": "なぜ失注につながるかを一言" } ] }
signals は5〜10件。データに根ざし、汎用的すぎる一般論は避ける。日本語で簡潔に。`;
export async function extractLostSignals({ lostMaterial }) {
  const user = `失注した商談のデータ:\n"""\n${lostMaterial || "（データなし）"}\n"""\n\n失注の予兆を JSON で抽出してください。`;
  const text = await callLLM(LOST_SIGNAL_PROMPT, user, 1500);
  const o = parseJson(text);
  return Array.isArray(o.signals) ? o.signals : [];
}

// なんでも分析（自由な質問・指示に対して、対象商談データを根拠に回答）
const FREE_PROMPT = `あなたは B2B 営業データの分析アシスタントです。
渡された複数の商談データ（要約・懸念・スコア・ステータス等）を根拠に、ユーザーの質問や指示に日本語で答えます。
重要:
- 必ず渡されたデータに基づく。憶測で事実を作らない。データで判断できない場合はその旨を述べる。
- 他のAIツールにも貼り付けて使えるよう、見出し・箇条書きを使った読みやすい Markdown で出力する。
- 数字や傾向は可能な範囲で具体的に。最後に「次の打ち手」を簡潔に添える。
出力は本文のみ（コードフェンスや前置きは不要）。`;
export async function freeAnalyze({ question, material, filterDesc }) {
  const user =
    `対象範囲: ${filterDesc || "（指定なし）"}\n\n` +
    `ユーザーの質問・指示:\n"""\n${question}\n"""\n\n` +
    `対象の商談データ:\n"""\n${material || "（データなし）"}\n"""\n\n` +
    `上記データを根拠に、質問に答えてください。`;
  return await callLLM(FREE_PROMPT, user, 2600, { json: false });
}

// ===== 事前ブリーフ（商談前の準備メモ＋想定問答）=====
const BRIEF_PROMPT =
  "あなたはB2B営業の商談準備を支援するコーチです。ある会社との過去の商談記録をもとに、担当者が次回商談の直前に読む『事前ブリーフ』と『想定問答』を作成します。\n" +
  "ルール:\n" +
  "- 記録に書かれている事実だけを根拠にする。書かれていないことを推測で断定しない（自然な範囲の要約は可）。\n" +
  "- 各項目は短く具体的に（1〜2文）。冗長な前置きは書かない。\n" +
  "- recap / open_items / concerns / focus はそれぞれ最大5件。qa は3〜6組。\n" +
  "- open_items は『まだ解決していない宿題・約束・保留事項』。concerns は相手が示した懸念・不安・反対の兆候。focus は次回で必ず前進させるべき論点。\n" +
  "- qa は、この相手から出そうな質問(q)と、過去のやり取りを踏まえた良い回答の要点(a)。\n" +
  "- 記録が乏しく書けない項目は空配列でよい。\n" +
  "- 出力はJSONのみ。前置き・後置き・コードフェンスは不要。";

const BRIEF_SCHEMA = {
  type: "object",
  properties: {
    recap: { type: "array", items: { type: "string" }, description: "前回までの要点（最大5件）" },
    open_items: { type: "array", items: { type: "string" }, description: "未解決の宿題・約束・保留（最大5件）" },
    concerns: { type: "array", items: { type: "string" }, description: "相手の懸念・不安・反対の兆候（最大5件）" },
    focus: { type: "array", items: { type: "string" }, description: "今日詰めるべき点（最大5件）" },
    qa: {
      type: "array",
      items: { type: "object", properties: { q: { type: "string" }, a: { type: "string" } }, required: ["q", "a"] },
      description: "想定問答（3〜6組）",
    },
  },
  required: ["recap", "open_items", "concerns", "focus", "qa"],
};

export async function buildBrief({ company, meetings }) {
  const material = (meetings || []).map((m, i) => {
    const lines = [`# 商談${i + 1}（${m.date || "日付不明"}）${m.title || ""}`];
    if (m.overview) lines.push(`要約: ${m.overview}`);
    if (m.key_points && m.key_points.length) lines.push(`要点: ${m.key_points.join(" / ")}`);
    if (m.concerns && m.concerns.length) lines.push(`相手の懸念: ${m.concerns.join(" / ")}`);
    if (m.next_steps && m.next_steps.length) lines.push(`次回までの宿題: ${m.next_steps.join(" / ")}`);
    if (m.next_action) lines.push(`AI提案の次アクション: ${m.next_action}`);
    return lines.join("\n");
  }).join("\n\n");
  const user =
    `会社名: ${company}\n\n` +
    `この会社との過去の商談記録（古い順）:\n"""\n${material || "（記録なし）"}\n"""\n\n` +
    `次回商談に臨む営業担当者向けに、事前ブリーフと想定問答をJSONで作成してください。`;
  const text = await callLLM(BRIEF_PROMPT, user, 2200, { schema: BRIEF_SCHEMA });
  const o = parseJson(text) || {};
  return {
    recap: Array.isArray(o.recap) ? o.recap : [],
    open_items: Array.isArray(o.open_items) ? o.open_items : [],
    concerns: Array.isArray(o.concerns) ? o.concerns : [],
    focus: Array.isArray(o.focus) ? o.focus : [],
    qa: Array.isArray(o.qa) ? o.qa.filter((x) => x && x.q) : [],
  };
}

// 会社サイト等のHTMLを取ってきて、営業時間が載っていそうな本文テキストにする。
async function fetchSiteText(url, { max = 6000 } = {}) {
  try {
    const u = String(url || "").trim();
    if (!/^https?:\/\//i.test(u)) return "";
    const res = await fetchWithTimeout(u, { headers: { "user-agent": "Mozilla/5.0 (kinbot)" } }, "site").catch(() => null);
    if (!res || !res.ok) return "";
    const html = await res.text().catch(() => "");
    const txt = String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&amp;|&lt;|&gt;/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim();
    // 「営業時間・受付時間・定休日」の周辺を優先して抜く
    const m = txt.match(/(.{0,400}(?:営業時間|受付時間|定休日|OPEN|CLOSE|平日|土日).{0,400})/i);
    return (m ? m[1] + "\n" : "") + txt.slice(0, max);
  } catch { return ""; }
}

// 音声（mp3/m4a等）から文字起こしを作る。Recallの文字起こしが失敗したときの作り直し用。
// 返り値：[{ speaker:{name}, text }]（話者は「話者1/話者2」のように分ける）
export async function transcribeAudio(audioUrl, { mimeType = "audio/mpeg", model } = {}) {
  const 使うモデル = model || process.env.GEMINI_TRANSCRIBE_MODEL || process.env.GEMINI_READ_MODEL || "gemini-2.5-flash";
  const key = String(process.env.GEMINI_API_KEY || "").trim();
  if (!key) throw new Error("GEMINI_API_KEY が未設定です");
  const res0 = await fetch(audioUrl);
  if (!res0.ok) throw new Error(`メディアの取得に失敗 ${res0.status}`);
  const buf = Buffer.from(await res0.arrayBuffer());
  // 動画は大きいので、長さの目安をログに出しておく（詰まったときの手がかり）
  console.log(`[文字起こし] ${mimeType} ${Math.round(buf.length / 1024 / 1024)}MB を処理します`);
  const prompt =
    "この音声（または動画）は日本語の商談です。全部を文字起こししてください。\n" +
    "・話者が変わるごとに行を分け、行頭に「話者1：」「話者2：」のように付けてください。\n" +
    "・要約や省略はせず、話した内容をそのまま書いてください。\n" +
    "・聞き取れないところは（聞き取れず）と書いてください。";
  let part;
  if (buf.length <= 18 * 1024 * 1024) {
    part = { inline_data: { mime_type: mimeType, data: buf.toString("base64") } };
  } else {
    // 大きいファイルは、いったんGeminiにアップロードしてから渡す
    // 大きいファイルは、Googleのやり方（開始→本体送信）でアップロードする。
    // 一度に送る方法（raw）は、動画のような大きいファイルだと途中で切られやすい。
    const アップロード = async () => {
      // 1) 受け口をもらう
      const start = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${key}`, {
        method: "POST",
        headers: {
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(buf.length),
          "X-Goog-Upload-Header-Content-Type": mimeType,
          "content-type": "application/json",
        },
        body: JSON.stringify({ file: { display_name: "kinbot-meeting" } }),
      });
      if (!start.ok) {
        const t = await start.text().catch(() => "");
        throw new Error(`アップロードの準備に失敗 ${start.status}（${Math.round(buf.length / 1024 / 1024)}MB）${t.slice(0, 120)}`);
      }
      const putUrl = start.headers.get("x-goog-upload-url") || start.headers.get("X-Goog-Upload-URL");
      if (!putUrl) throw new Error("アップロード先が分かりませんでした");
      // 2) 本体を送る
      const put = await fetch(putUrl, {
        method: "POST",
        headers: {
          "Content-Length": String(buf.length),
          "X-Goog-Upload-Offset": "0",
          "X-Goog-Upload-Command": "upload, finalize",
        },
        body: buf,
      });
      if (!put.ok) {
        const t = await put.text().catch(() => "");
        throw new Error(`アップロードに失敗 ${put.status}（${Math.round(buf.length / 1024 / 1024)}MB）${t.slice(0, 120)}`);
      }
      return await put.json().catch(() => ({}));
    };
    let ud = null;
    for (let 回 = 0; 回 < 3; 回++) {
      try { ud = await アップロード(); break; }
      catch (e) {
        if (回 === 2) throw e;
        console.warn(`[文字起こし] アップロード再試行（${回 + 1}回目）：${e.message}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    const fileUri = ud?.file?.uri;
    const fileName = ud?.file?.name;   // 例：files/abc123
    if (!fileUri || !fileName) throw new Error("アップロード先が分かりませんでした");
    // 使える状態（ACTIVE）になるまで待つ。動画は変換に時間がかかる。
    let 状態 = ud?.file?.state || "";
    for (let i = 0; i < 60 && 状態 !== "ACTIVE"; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const st = await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${key}`).catch(() => null);
      if (!st || !st.ok) continue;
      const sd = await st.json().catch(() => ({}));
      状態 = sd?.state || 状態;
      if (状態 === "FAILED") throw new Error("メディアの処理に失敗しました（Gemini側）");
      if (i % 5 === 0) console.log(`[文字起こし] 準備中… ${状態 || "?"}（${(i + 1) * 3}秒）`);
    }
    if (状態 !== "ACTIVE") throw new Error("メディアの準備が終わりませんでした（時間切れ）");
    console.log(`[文字起こし] 準備できました（${fileName}）`);
    part = { file_data: { mime_type: mimeType, file_uri: fileUri } };
  }
  const 候補 = [...new Set([使うモデル, "gemini-2.5-flash", "gemini-flash-latest"])];
  let res = null, 最後 = "";
  for (const m of 候補) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`;
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, part] }],
        generationConfig: { temperature: 0, maxOutputTokens: 8192 },
      }),
    });
    if (res.ok) break;
    最後 = (await res.text().catch(() => "")).slice(0, 200);
    // まだ準備中だった場合は、少し待ってもう一度だけ試す
    if (/not in an ACTIVE state|FAILED_PRECONDITION/i.test(最後)) {
      console.warn("[文字起こし] メディアの準備待ちのため、10秒後にもう一度試します");
      await new Promise((r) => setTimeout(r, 10000));
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, part] }],
          generationConfig: { temperature: 0, maxOutputTokens: 8192 },
        }),
      });
      if (res.ok) break;
      最後 = (await res.text().catch(() => "")).slice(0, 200);
    }
    // モデルが無い/使えない場合だけ、次の候補を試す
    if (!(res.status === 404 || /not\s*found|no longer available|not supported/i.test(最後))) break;
    console.warn(`[文字起こし] ${m} が使えないので次のモデルを試します`);
  }
  if (!res || !res.ok) throw new Error(`文字起こしに失敗 ${res ? res.status : ""}: ${最後}`);
  const d = await res.json().catch(() => ({}));
  const text = (d?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    const m = s.match(/^([^：:]{1,20})[：:]\s*(.+)$/);
    if (m) out.push({ speaker: { name: m[1].trim() }, text: m[2].trim() });
    else out.push({ speaker: { name: "" }, text: s });
  }
  return out;
}

// 会社の営業時間を、複数ソース（Web検索→公式サイト読み取り）で調べる。
// Placesに載っていない会社の補完用。曜日ごとの開始・終了をJSONで返させ、Places形式 periods に変換。
export async function lookupBusinessHours(companyName, hint = "") {
  const name = String(companyName || "").trim();
  if (!name) return { found: false };
  // 1) Web検索（公式サイト・Googleビジネス・iタウンページ・エキテン等を照合。公式サイトURLも返させる）
  let research = "", site = "";
  try {
    research = await geminiGrounded(
      `「${name}」${hint ? "（" + hint + "）" : ""}の営業時間（曜日ごとの開始・終了時刻）と定休日を調べてください。` +
      `「${name} 営業時間」で検索し、公式サイト・Googleビジネス情報・iタウンページ・エキテン・求人ページなど複数のソースを照合してください。` +
      `わかれば公式サイトのURLも「公式サイト: https://...」の形で1つ挙げてください。` +
      `確認できたソースのURLを挙げ、確認できない曜日は空に。憶測で作らないこと。`,
      ""
    );
  } catch (e) { console.warn("[hours-lookup] grounding失敗", e.message); }
  // 2) 公式サイトのURLがあれば本文を読んで、営業時間の根拠を補強する
  const urlM = String(research).match(/https?:\/\/[^\s"'）)]+/);
  if (urlM) { site = await fetchSiteText(urlM[0]).catch(() => ""); }
  // 3) 検索結果＋サイト本文から、曜日ごとの時刻をJSON化する
  let obj = null;
  try {
    const sys = `次のテキスト（Web検索結果＋公式サイト本文）から会社の営業時間を抽出し、JSONのみを返す。分からない曜日は含めない。24時間営業はopen"00:00"close"24:00"。憶測禁止。
形式: {"found":true/false,"weekly":[{"day":"月","open":"09:00","close":"18:00"}...],"note":"定休日など","source":"確認したURL"}
day は 日 月 火 水 木 金 土 のいずれか。時刻は "HH:MM"。営業時間がどこにも無ければ found:false。定休日はweeklyに含めない（その曜日を書かない）。`;
    const material = `【Web検索結果】\n${String(research).slice(0, 5000)}\n\n【公式サイト本文】\n${String(site).slice(0, 4000)}`;
    const txt = await callLLM(sys, material, 800, { json: true }).catch(() => "");
    obj = JSON.parse(String(txt).replace(/```json|```/g, "").trim());
  } catch { obj = null; }
  if (!obj || !obj.found || !Array.isArray(obj.weekly) || !obj.weekly.length) return { found: false, note: (obj && obj.note) || "" };
  const dayNo = { "日": 0, "月": 1, "火": 2, "水": 3, "木": 4, "金": 5, "土": 6 };
  const hm = (s) => { const m = String(s || "").match(/(\d{1,2}):(\d{2})/); return m ? { hour: Math.min(24, parseInt(m[1], 10)), minute: parseInt(m[2], 10) } : null; };
  const periods = [];
  const desc = [];
  for (const w of obj.weekly) {
    const d = dayNo[String(w.day || "").trim()];
    const o = hm(w.open), c = hm(w.close);
    if (d === undefined || !o || !c) continue;
    periods.push({ open: { day: d, hour: o.hour, minute: o.minute }, close: { day: d, hour: c.hour === 24 ? 23 : c.hour, minute: c.hour === 24 ? 59 : c.minute } });
    desc.push(`${w.day}: ${w.open}〜${w.close}`);
  }
  if (!periods.length) return { found: false, note: obj.note || "" };
  return { found: true, periods, weekday_desc: desc, business_status: "OPERATIONAL", source: "ai", note: obj.note || "" };
}

// 会社サイト＋Web検索から会社概要を取得（A+B / 2段階で確実にJSON化）
// Brave検索の結果（タイトル・説明・URL）を「リサーチ結果テキスト」として返す（安い一次調査）。
// キー未設定・失敗時は空文字。circular import を避けるため analyzer 内に持つ。
async function braveResearch(query, count = 6) {
  const key = process.env.BRAVE_API_KEY;
  if (!key) return "";
  try {
    const u = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}&country=jp&search_lang=jp`;
    const r = await fetchWithTimeout(u, { headers: { "Accept": "application/json", "X-Subscription-Token": key } }, 12000);
    if (!r.ok) return "";
    const d = await r.json().catch(() => null);
    const items = (d && d.web && d.web.results) || [];
    return items.map((x) => `- ${x.title || ""}\n  ${x.description || ""}\n  ${x.url || ""}`).filter((s) => s.trim()).join("\n");
  } catch { return ""; }
}
async function geminiGrounded(question, siteText) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY 未設定");
  const user = `${question}\n\n企業サイト本文の抜粋:\n"""\n${(siteText || "").slice(0, 6000)}\n"""`;
  const body = {
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 1100 },
    tools: [{ google_search: {} }],
  };
  // 2.5系はグラウンディング無料枠が1日1,500件（≒月45,000件）と広く、この規模では実質無料。
  // （3.x系は月5,000件のみ無料。大量に回すなら GEMINI_WEB_MODEL で切替可）
  const primary = process.env.GEMINI_WEB_MODEL || "gemini-2.5-flash";
  const models = [...new Set([primary, "gemini-2.5-flash", "gemini-flash-latest"])];
  let lastErr = "";
  for (const model of models) {
    try {
      const res = await fetchWithTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (!res.ok) { lastErr = geminiErrorText(res.status, await res.text().catch(() => "")); continue; }
      const data = await res.json();
      return (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    } catch (e) { lastErr = e.message; }
  }
  throw new Error(lastErr || "Gemini grounding 失敗");
}

const COMPANY_EXTRACT_PROMPT = `あなたは情報抽出器です。渡されたテキスト（企業サイト抜粋・リサーチ結果）から会社概要を抽出します。
- 分からない項目は空文字 "" にする（推測やでっち上げは禁止）。
- 値は簡潔・日本語。
- 次のJSONのみを返す:
{"official_name":"正式社名","industry":"業界","employees":"従業員数(例: 約320名)","hiring":"採用予定人数(例: 15名/年)","founded":"設立(例: 1998年)","location":"本社所在地","phone":"代表電話番号(例: 03-1234-5678。分からなければ空)","website":"公式サイトURL(分かれば)","business":"事業内容(1〜2文)","note":"補足(任意)"}`;

// 従業員数だけをWeb検索で特定する。gBizINFOに従業員数が無いときの補完用。
// でっち上げを防ぐため「Webで確認できた場合のみ数値を返し、必ず出典URLを添える」ことを強制する。
// 見つからなければ found:false を返す（それっぽい数字を作らない）。
export async function lookupEmployeeCount(companyName, hint = "") {
  const name = String(companyName || "").trim();
  if (!name) return { found: false };
  let research = "";
  try {
    research = await geminiGrounded(
      `「${name}」${hint ? "（" + hint + "）" : ""}の従業員数を調べてください。` +
      `「${name} 従業員数」で検索し、公式サイトの会社概要、マイナビ・リクナビ等の採用ページ、gBizINFO、四季報などの複数ソースを照合してください。` +
      `数値が確認できたソースのURLを必ず挙げてください。確認できない場合は「不明」と明記してください。憶測で数値を作らないこと。`,
      ""
    );
  } catch (e) {
    console.warn("[employee-lookup] grounding失敗", e.message);
    return { found: false, error: "検索に失敗しました" };
  }
  const schema = {
    type: "object",
    properties: {
      found: { type: "boolean" },
      employees: { type: "string" },
      source_url: { type: "string" },
      source_name: { type: "string" },
      as_of: { type: "string" },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
    },
    required: ["found", "employees", "source_url", "confidence"],
  };
  const sys =
    "あなたは企業調査アシスタントです。与えられた検索リサーチ結果だけを根拠に、従業員数を厳密に判断します。" +
    "リサーチ結果に従業員数の記載と出典が無ければ found=false にします。決して推測で数値を作らないこと。" +
    "複数ソースで数値が食い違う場合は最も公式に近いものを採用し、confidence を medium 以下にします。出力は指定JSONのみ。";
  const user = `会社名: ${name}\n\n検索リサーチ結果:\n"""\n${(research || "(なし)").slice(0, 6000)}\n"""\n\n上記だけを根拠に、従業員数をJSONで出力してください。`;
  const o = parseJson(await callLLM(sys, user, 500, { schema, provider: "gemini", model: "gemini-2.5-flash-lite" })) || {};
  const emp = String(o.employees || "").trim();
  if (!o.found || !emp) return { found: false };
  return {
    found: true,
    employees: emp,
    source_url: String(o.source_url || "").trim(),
    source_name: String(o.source_name || "").trim(),
    as_of: String(o.as_of || "").trim(),
    confidence: ["high", "medium", "low"].includes(o.confidence) ? o.confidence : "low",
  };
}

// 採用人数：会社名でWeb検索し、確認できた年間採用予定人数/採用人数を返す（推測しない）。
export async function lookupHiringCount(companyName, hint = "") {
  const name = String(companyName || "").trim();
  if (!name) return { found: false };
  // ① Brave検索を先に（安い）。
  let research = "";
  try {
    research = await braveResearch(`${name} 採用予定人数 採用人数 新卒 中途 募集人数`, 8);
  } catch {}
  // ② Braveが薄いときだけ、Geminiグラウンディングで補う（保険）。
  if (!research || research.trim().length < 150) {
    try {
      const g = await geminiGrounded(
        `「${name}」${hint ? "（" + hint + "）" : ""}の採用予定人数（年間の採用人数）を調べてください。` +
        `「${name} 採用予定人数」「${name} 採用人数」「${name} 新卒 採用人数」「${name} 中途 募集人数」で検索し、` +
        `公式採用サイト、マイナビ・リクナビ等の募集要項、就職四季報などの複数ソースを照合してください。` +
        `数値が確認できたソースのURLを必ず挙げてください。確認できない場合は「不明」と明記し、憶測で数値を作らないこと。`,
        ""
      );
      research = [research, g].filter(Boolean).join("\n");
    } catch (e) { console.warn("[hiring-lookup] grounding失敗", e.message); }
  }
  if (!research || !research.trim()) return { found: false };
  const schema = {
    type: "object",
    properties: {
      found: { type: "boolean" },
      hires: { type: "string" },
      source_url: { type: "string" },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
    },
    required: ["found", "hires", "source_url", "confidence"],
  };
  const sys =
    "あなたは企業の採用調査アシスタントです。与えられた検索リサーチ結果だけを根拠に、年間の採用予定人数（採用人数）を厳密に判断します。" +
    "リサーチ結果に採用人数の記載と出典が無ければ found=false にします。決して推測で数値を作らないこと。" +
    "範囲（例: 3〜5名）の場合はその文字列のまま hires に入れてよい。出力は指定JSONのみ。";
  const user = `会社名: ${name}\n\n検索リサーチ結果:\n"""\n${(research || "(なし)").slice(0, 6000)}\n"""\n\n上記だけを根拠に、採用人数をJSONで出力してください。`;
  const o = parseJson(await callLLM(sys, user, 400, { schema, provider: "gemini", model: "gemini-2.5-flash-lite" })) || {};
  const h = String(o.hires || "").trim();
  if (!o.found || !h) return { found: false };
  return { found: true, hires: h, source_url: String(o.source_url || "").trim(), confidence: ["high", "medium", "low"].includes(o.confidence) ? o.confidence : "low" };
}

// 媒体掲載：会社名でWeb検索し、掲載が確認できた有料求人サイトをタグとして返す。
export const PAID_JOB_SITES = [
  // 中途
  "リクナビNEXT", "doda", "マイナビ転職", "エン転職", "type", "女の転職type", "Green", "Wantedly", "ビズリーチ", "リクルートダイレクトスカウト", "求人ボックス", "エンゲージ",
  // 新卒
  "リクナビ", "マイナビ", "キャリタス就活", "あさがくナビ", "ONE CAREER", "ダイヤモンド就活ナビ",
];
export async function lookupJobMedia(companyName) {
  const name = String(companyName || "").trim();
  if (!name) return { found: false, media: [] };
  // ① Brave検索を先に（安い）。中途と新卒でそれぞれ検索してスニペットを集める。
  let research = "";
  try {
    const [a, b] = await Promise.all([
      braveResearch(`${name} 求人 掲載 doda マイナビ転職 リクナビNEXT エン転職 Indeed`, 6),
      braveResearch(`${name} 新卒採用 マイナビ リクナビ キャリタス就活 ONE CAREER あさがくナビ`, 6),
    ]);
    research = [a, b].filter(Boolean).join("\n");
  } catch {}
  // ② Braveが薄い（掲載URLが拾えていない）ときだけ、Geminiグラウンディングで補う（保険）。
  if (!research || research.trim().length < 150) {
    try {
      const g = await geminiGrounded(
        `「${name}」が掲載している求人・就活サイトを、中途採用と新卒採用の両方調べてください。` +
        `【中途】「${name} 中途採用 求人」「${name} doda」「${name} マイナビ転職」「${name} リクナビNEXT」「${name} エン転職」等で検索。` +
        `【新卒】「${name} 新卒採用」「${name} マイナビ」「${name} リクナビ 就活」「${name} キャリタス就活」「${name} ONE CAREER」「${name} あさがくナビ」等で必ず検索すること（新卒ナビは見落としやすい）。` +
        `新卒サイトのURL目安: マイナビ(新卒)=job.mynavi.jp、リクナビ(新卒)=job.rikunabi.com、キャリタス=career-tasu.jp、ONE CAREER=onecareer.jp。` +
        `次の有料求人サイトのうち、${name} の掲載（企業ページ/求人ページ）が実在するものを、URLを挙げて特定してください: ${PAID_JOB_SITES.join("、")}。確認できないものは含めない・憶測しない。`,
        ""
      );
      research = [research, g].filter(Boolean).join("\n");
    } catch (e) { console.warn("[media-lookup] grounding失敗", e.message); }
  }
  if (!research || !research.trim()) return { found: false, media: [] };
  const schema = { type: "object", properties: { media: { type: "array", items: { type: "string" } } }, required: ["media"] };
  const sys =
    "あなたは求人媒体の調査アシスタントです。与えられた検索リサーチ結果だけを根拠に、会社が掲載している有料求人・就活サイトを判定します。中途と新卒の両方を必ず確認すること。" +
    "重要な区別：『マイナビ転職』=中途／『マイナビ』=新卒（job.mynavi.jp）、『リクナビNEXT』=中途／『リクナビ』=新卒（job.rikunabi.com）。混同しないこと。新卒サイト（リクナビ・マイナビ・キャリタス就活・あさがくナビ・ONE CAREER・ダイヤモンド就活ナビ）の掲載も、確認できれば必ず入れること。" +
    `出力する媒体名は必ず次のいずれかに正規化すること: ${PAID_JOB_SITES.join("、")}。` +
    "検索結果にその媒体の掲載ページ（URL）が確認できるものだけを media に入れます。確認できなければ空配列。推測で足さないこと。出力は指定JSONのみ。";
  const user = `会社名: ${name}\n\n検索リサーチ結果:\n"""\n${(research || "(なし)").slice(0, 6000)}\n"""\n\n上記だけを根拠に、掲載が確認できた有料求人サイトをJSONで出力してください。`;
  const o = parseJson(await callLLM(sys, user, 500, { schema, provider: "gemini", model: "gemini-2.5-flash-lite" })) || {};
  const allow = new Set(PAID_JOB_SITES.map((s) => s.toLowerCase()));
  const media = [...new Set((Array.isArray(o.media) ? o.media : []).map((x) => String(x).trim()).filter((x) => allow.has(x.toLowerCase())))];
  return { found: media.length > 0, media };
}

// マイナビ（新卒・job.mynavi.jp）の掲載の有無と中身（2026-11-18 福井さん「リードのマイナビ掲載有無及びマイナビ情報の反映」）。
//   MOCHICA は新卒採用の道具なので、中途の『マイナビ転職』ではなく新卒の『マイナビ』を見る。
//   job.mynavi.jp の企業ページの URL が検索で見つかったときだけ「掲載あり」。見つからないのは「見つからない」であって
//   「掲載なし」とは言い切らない（検索で漏れることがあるため。画面でもそう出す）。
//   ページが読めればページの本文、読めなければ検索の抜粋から、年度・職種・採用予定人数・勤務地・プレエントリー数を抜き出す
export async function lookupMynavi(companyName, fetchPage) {
  const name = String(companyName || "").trim();
  if (!name) return { status: "none" };
  const [a, b] = await Promise.all([
    braveResearch(`site:job.mynavi.jp ${name}`, 6),
    braveResearch(`${name} マイナビ 新卒 採用予定人数`, 6),
  ]);
  const research = [a, b].filter(Boolean).join("\n");
  const urls = [...new Set((research.match(/https?:\/\/job\.mynavi\.jp\/[^\s"'<>]+/g) || []))];
  if (!urls.length) return { status: "notfound", checkedAt: new Date().toISOString() };
  // 企業ページ（/corp…/outline.html など）を優先して1枚だけ読む
  const page = urls.find((u) => /\/corp\d+\/outline/.test(u)) || urls.find((u) => /\/corp\d+/.test(u)) || urls[0];
  let text = "";
  if (typeof fetchPage === "function") { try { text = String((await fetchPage(page)) || "").slice(0, 7000); } catch {} }
  const schema = { type: "object", properties: {
    same_company: { type: "boolean" }, url: { type: "string" }, years: { type: "array", items: { type: "string" } },
    jobs: { type: "array", items: { type: "string" } }, planned_hires: { type: "string" }, area: { type: "string" },
    pre_entry: { type: "string" }, industry: { type: "string" }, note: { type: "string" },
  }, required: ["same_company"] };
  const sys = "あなたは新卒採用サイト『マイナビ』（job.mynavi.jp）の掲載内容を読み取るアシスタントです。与えた検索結果とページ本文だけを根拠にし、推測で埋めないこと。" +
    "same_company：指定の会社と同じ会社のページか（社名が別会社・グループ会社なら false）。years：掲載年度（例『2027』『2026』。マイナビ2027 なら 2027）。" +
    "jobs：募集職種（最大5つ）。planned_hires：採用予定人数（例『10名』『11～15名』）。area：主な勤務地。pre_entry：プレエントリー候補リスト登録人数（ページに書いてあれば）。" +
    "industry：業種。note：採用で目立つこと1文（説明会の時期など）。分からない項目は空にする。出力は指定JSONのみ。";
  const user = `会社名: ${name}\n読んだページ: ${page}\n\n検索結果:\n"""\n${research.slice(0, 4000)}\n"""\n\nページ本文:\n"""\n${text || "(読めませんでした)"}\n"""`;
  const o = parseJson(await callLLM(sys, user, 700, { schema, provider: "gemini", model: "gemini-2.5-flash-lite" })) || {};
  if (o.same_company === false) return { status: "notfound", checkedAt: new Date().toISOString(), note: "マイナビで見つかったのは別の会社のページでした" };
  const s = (v, n = 80) => String(v || "").trim().slice(0, n);
  const url = /^https?:\/\/job\.mynavi\.jp\//.test(String(o.url || "")) ? s(o.url, 300) : page;
  return { status: "listed", url, years: (Array.isArray(o.years) ? o.years : []).map((y) => s(y, 8)).filter(Boolean).slice(0, 3),
    jobs: (Array.isArray(o.jobs) ? o.jobs : []).map((j) => s(j, 40)).filter(Boolean).slice(0, 5), plannedHires: s(o.planned_hires, 30), area: s(o.area, 60),
    preEntry: s(o.pre_entry, 30), industry: s(o.industry, 40), note: s(o.note, 120), checkedAt: new Date().toISOString() };
}

// 業界・設立日・本社所在地をまとめてWeb検索で調べる（gBizINFOに無い項目を補完するため）。
// 従業員数と同じく「Webで確認できた場合のみ返す。無ければ found:false」の厳格版。
// which: 求める項目名 ["industry","founded","location"] を指定。省略時は全部。
export async function lookupCompanyBasics(companyName, which = ["industry", "founded", "location"]) {
  const name = String(companyName || "").trim();
  if (!name) return { found: false };
  let research = "";
  try {
    const qs = which.map((w) => {
      if (w === "industry") return "業界・業種";
      if (w === "founded") return "設立日（○年○月○日）";
      if (w === "location") return "本社所在地（住所）";
      if (w === "phone") return "代表電話番号（例: 03-1234-5678）";
      return "";
    }).filter(Boolean).join("、");
    research = await geminiGrounded(
      `「${name}」の会社概要を調べてください。特に${qs}を、公式サイト・帝国データバンク・gBizINFO・Wikipedia・企業情報サイトなど複数のソースを照合して確認してください。` +
      `確認できたソースのURLを必ず挙げてください。確認できない項目は「不明」と明記してください。憶測で情報を作らないこと。`,
      ""
    );
  } catch (e) {
    console.warn("[basics-lookup] grounding失敗", e.message);
    return { found: false };
  }
  const schema = {
    type: "object",
    properties: {
      industry: { type: "string", description: "業界・業種。見つからなければ空文字" },
      founded: { type: "string", description: "設立日または設立年（例: 1998年、1998年4月1日）。見つからなければ空" },
      location: { type: "string", description: "本社所在地。見つからなければ空" },
      phone: { type: "string", description: "代表電話番号（例: 03-1234-5678）。見つからなければ空" },
      source_url: { type: "string", description: "最も信頼できたソースのURL" },
      source_name: { type: "string", description: "例: 公式サイト会社概要 / Wikipedia / 帝国データバンク" },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
    },
    required: ["confidence"],
  };
  const sys =
    "あなたは企業調査アシスタントです。与えられた検索リサーチ結果だけを根拠に判断します。" +
    "リサーチ結果に記載と出典が無い項目は空文字にします。決して推測で情報を作らないこと。出力は指定JSONのみ。";
  const user = `会社名: ${name}\n\n検索リサーチ結果:\n"""\n${(research || "(なし)").slice(0, 6000)}\n"""\n\n上記だけを根拠に、分かった項目（業界・設立・本社所在地・代表電話番号）をJSONで出力してください。`;
  const o = parseJson(await callLLM(sys, user, 500, { schema, provider: "anthropic" })) || {};
  const industry = String(o.industry || "").trim();
  const founded = String(o.founded || "").trim();
  const location = String(o.location || "").trim();
  const phone = String(o.phone || "").trim();
  if (!industry && !founded && !location && !phone) return { found: false };
  return {
    found: true,
    industry, founded, location, phone,
    source_url: String(o.source_url || "").trim(),
    source_name: String(o.source_name || "").trim(),
    confidence: ["high", "medium", "low"].includes(o.confidence) ? o.confidence : "low",
  };
}

export async function enrichCompany({ url, name, siteText }) {
  // Step1: Web検索＋サイト本文でリサーチ（失敗してもサイト本文だけで続行）。
  // サイト本文が無い/薄い場合は、Web検索の比重が自然と大きくなり、複数の検索結果ソースから補完される。
  let research = "";
  try {
    research = await geminiGrounded(
      `「${name || ""}」（${url ? "サイト: " + url : "公式サイトは不明"}）の会社概要を、複数のWeb検索結果を照合しながら調べてください。業界 / 従業員数 / 年間採用予定人数 / 設立年 / 本社所在地 / 代表電話番号 / 事業内容 を、分かる範囲で正確に。正式な会社名も。公式サイトが見つかればそのURLも。`,
      siteText
    );
  } catch (e) {
    console.warn("[enrich] grounding失敗→サイト本文のみで抽出", e.message);
  }
  // Step2: JSONで構造化抽出（response_format=json で確実に）
  const user =
    `会社名(推定): ${name || "不明"}\nサイトURL: ${url || "不明"}\n\n` +
    `企業サイト本文の抜粋（複数サイトを取得した場合は【URL】区切りで結合）:\n"""\n${(siteText || "(取得できず)").slice(0, 9000)}\n"""\n\n` +
    `リサーチ結果（Web検索の複数ソースを踏まえたもの）:\n"""\n${(research || "(なし)").slice(0, 4500)}\n"""\n\n` +
    `上記から会社概要をJSONで出力してください。`;
  const text = await callLLM(COMPANY_EXTRACT_PROMPT, user, 800);
  const o = parseJson(text) || {};
  return {
    official_name: o.official_name || "",
    industry: o.industry || "",
    employees: o.employees || "",
    hiring: o.hiring || "",
    founded: o.founded || "",
    location: o.location || "",
    phone: o.phone || "",
    website: o.website || "",
    business: o.business || "",
    note: o.note || "",
  };
}

// ===== 商談フェーズ自動判定 =====
// 既定のフェーズ定義（仕様書のプロンプトをそのまま使用）。
// 運用中にフェーズ定義が変わる可能性があるため、settings(DB)に保存されたカスタムプロンプトがあれば
// そちらを優先し、無ければこの既定値にフォールバックする（getPhasePrompt参照）。
export const PHASE_JUDGMENT_PROMPT = `以下は営業担当者と顧客の商談の文字起こしです。

この商談が以下のフェーズ1〜4のそれぞれに到達しているかを判定してください。

---

【フェーズ1：課題特定】
到達条件：顧客が自分の状況を具体的に描写した発言がある。数字が入っているか、「私が・うちが・今」という主語で語られた具体的な状況描写があること。

到達例：
- 「説明会への移行率が10%で困っている」
- 「カジュアル面談を担当できる人がうちにはいない」
- 「土日も私一人で対応している」
- 「エントリーが今年15件しか来ていない」

非到達例：
- 「採用が難しくなっている」（業界全体の一般論）
- 「母集団を増やしたい」（どの会社にも当てはまる）

【フェーズ2：カスタマイズデモ】
到達条件：担当者が顧客固有の課題・数字・状況をデモ中に使った発言がある。

到達例：
- 「竹内様が説明会移行率10%とおっしゃっていましたが、このサービスでここを改善できます」
- 「カジュアル面談担当がいないとおっしゃっていたので、AIがその代わりになります」

非到達例：
- 「このサービスは24時間365日候補者の質問に答えます」（顧客の状況に紐づいていない）
- 「他社でもエントリーが増えた実績があります」

【フェーズ3：顧客起点】
到達条件：デモ後に顧客が①期日が具体的、かつ②確定形（「します」「たい」）で次のアクションを述べた発言がある。

ただし、次のいずれかに当てはまる場合は「顧客起点に到達していない（reached=false, current_phaseは2以下）」と判定すること（前向きな発言があっても優先してこちらを適用する）：
- 顧客が「直近1〜2か月では検討できない」「今は時期ではない」など、近い時期での検討・導入を否定している
- 顧客が「他に優先したいことがある」「別の案件・施策を先にやりたい」など、別のことを優先する意向を示している
- 次回の商談（次アポ）が取れていない（日時が確定した次回打ち合わせ・面談の約束が文字起こしにない）

到達例：
- 「6月から使いたい」
- 「上司に上申します」
- 「見積をください」
- 「明日14時に打ち合わせできますか」（顧客からアポ設定）

非到達例：
- 「一応見積ください」（確定形が弱い）
- 「秋くらいから使えたら」（期日曖昧）
- 「いいと思います」（顧客が自分から動いていない）
- 「今は他の施策を優先したくて」（他に優先したいことがある）
- 「直近1〜2か月は動けない」「来期になってから」（近い時期の検討を否定）
- 前向きな発言はあるが、次回の商談日時が決まっていない

【フェーズ4：クロージング】
到達条件：申込書を送付した記録がある。

到達例：
- 担当者が申込書をメール送付した
- 担当者が「申込書をお送りします」と発言した

非到達例：
- 「検討します」で終わっている
- 見積のみ送付（申込書未送付）

---

【出力形式】
以下のJSON形式で返してください。他のテキストは一切含めないこと。

{
  "phase1": { "reached": true/false, "evidence": "根拠となった顧客の発言（該当なければnull）" },
  "phase2": { "reached": true/false, "evidence": "根拠となった担当者の発言（該当なければnull）" },
  "phase3": { "reached": true/false, "evidence": "根拠となった顧客の発言（該当なければnull）" },
  "phase4": { "reached": true/false, "evidence": "根拠となった記録（該当なければnull）" },
  "current_phase": 1〜4（到達した最後のフェーズ番号）,
  "next_action": "次に担当者がすべき具体的なアクション（1〜2文）",
  "risk": "このままだと失注するリスクがあれば記載（なければnull）"
}

---

【商談の文字起こし】
{TRANSCRIPT}`;

// settings(DB)にカスタムプロンプトがあればそれを、無ければ既定値を返す
export async function getPhasePrompt() {
  try {
    const s = await getSettings();
    const custom = s && typeof s.phaseJudgmentPrompt === "string" ? s.phaseJudgmentPrompt.trim() : "";
    return custom || PHASE_JUDGMENT_PROMPT;
  } catch {
    return PHASE_JUDGMENT_PROMPT;
  }
}

// フェーズ判定の出力スキーマ（必須項目つきで強制し、next_action/riskの省略や未到達理由の手抜きを防ぐ）
// reasoningをreached/evidenceより先に書かせることで、例と照らし合わせた検討を経てから結論を出させる。
const REASONING_DESC =
  "到達例・非到達例と文字起こしを具体的に照らし合わせた検討過程（2〜3文）。" +
  "到達の場合：どの発言がどの到達例に近いか。" +
  "未到達の場合：それらしい発言があれば実際に引用し、それが到達例ではなく非到達例（一般論／確定形が弱い／期日が曖昧 等）に当てはまる理由を具体的に説明する。該当する発言が文字起こし中に全く無ければその旨を書く。";
const PHASE_JSON_SCHEMA = {
  type: "object",
  properties: {
    phase1: {
      type: "object",
      properties: {
        reasoning: { type: "string", description: REASONING_DESC },
        reached: { type: "boolean" },
        evidence: { type: ["string", "null"] },
      },
      required: ["reasoning", "reached", "evidence"],
    },
    phase2: {
      type: "object",
      properties: {
        reasoning: { type: "string", description: REASONING_DESC },
        reached: { type: "boolean" },
        evidence: { type: ["string", "null"] },
      },
      required: ["reasoning", "reached", "evidence"],
    },
    phase3: {
      type: "object",
      properties: {
        reasoning: { type: "string", description: REASONING_DESC },
        reached: { type: "boolean" },
        evidence: { type: ["string", "null"] },
      },
      required: ["reasoning", "reached", "evidence"],
    },
    phase4: {
      type: "object",
      properties: {
        reasoning: { type: "string", description: REASONING_DESC },
        reached: { type: "boolean" },
        evidence: { type: ["string", "null"] },
      },
      required: ["reasoning", "reached", "evidence"],
    },
    current_phase: { type: "integer", minimum: 1, maximum: 4 },
    next_action: { type: "string", description: "次に担当者がすべき具体的なアクション（1〜2文）。空文字や省略は不可。" },
    risk: { type: ["string", "null"], description: "このままだと失注するリスクがあれば具体的に記載。無ければ明示的にnull（キー自体は省略しない）。" },
  },
  required: ["phase1", "phase2", "phase3", "phase4", "current_phase", "next_action", "risk"],
};

// 文字起こし全文を判定し、正規化したオブジェクトを返す
export async function judgePhase(transcript, opts = {}) {
  const tr = (transcript || "").toString().trim();
  if (!tr) throw new Error("文字起こしが空です");
  const repName = (opts && opts.repName) ? String(opts.repName).trim() : "";
  const template = await getPhasePrompt();
  const trClip = tr.slice(0, 50000);
  // プロンプトキャッシュのため、毎回変わらない「固定部分（cachePrefix）」と、
  // 商談ごとに変わる「可変部分（文字起こし＋担当者名の補足）」を分離する。
  // 担当者名はsystem側に入れず、ここ（可変部分）に入れることで、systemとuserの固定部分は
  // 全商談・全担当者で完全に同一の文字列になり、キャッシュが最大限効くようにしている。
  const repHint = repName ? `\n\n（補足：この商談の営業担当者は主に「${repName}」です。フェーズ1・3の根拠判定の際にご留意ください）` : "";
  let cachePrefix, dynamicSuffix;
  if (template.includes("{TRANSCRIPT}")) {
    const idx = template.indexOf("{TRANSCRIPT}");
    cachePrefix = template.slice(0, idx);
    const after = template.slice(idx + "{TRANSCRIPT}".length);
    dynamicSuffix = trClip + after + repHint;
  } else {
    // 設定で編集されたカスタムプロンプトに{TRANSCRIPT}が無い場合も壊れないよう、末尾に文字起こしを付与する
    cachePrefix = template;
    dynamicSuffix = `\n\n---\n\n【商談の文字起こし】\n${trClip}${repHint}`;
  }
  const user = cachePrefix + dynamicSuffix;
  // 顧客（相手）の発言を根拠にするよう明示。営業担当の発言はフェーズ1・3の根拠にしない。
  // ※担当者名などの可変情報は含めない（system文を完全に固定し、プロンプトキャッシュを最大限効かせるため）。
  const sys =
    "あなたは厳密なJSON出力器です。指定のJSONのみを返します。" +
    "【判定の進め方】各フェーズについて、いきなり到達/未到達を決めず、必ず先に「reasoning」へ検討過程を書いてください。" +
    "reasoningでは、上記プロンプトに示された到達例・非到達例を具体的に参照し、文字起こし中の該当発言がどちらに近いかを比較検討してください。" +
    "未到達と判定する場合は、それらしい発言があれば実際に引用したうえで「なぜ非到達例に当てはまるか（一般論／確定形が弱い／期日が曖昧／顧客本人の発言でない 等）」を具体的に書いてください。該当しそうな発言が全く無い場合は「該当する発言なし」と書いてください。一般的な定義の繰り返しだけで終わらせないこと。" +
    "話題が関連しているだけ・一般論・確定形が弱い・期日が曖昧、といった非到達例に近い発言を、安易に到達と判定しないでください。逆に、明確に条件を満たす発言があるのに見落として未到達にもしないでください。" +
    "【重要な判定ルール】フェーズ1とフェーズ3は『顧客（提案を受けている側）』の発言だけを根拠にしてください。" +
    "営業担当（サービスを提案・説明している側。発言量が多い側や、サービス説明・デモを行っている側であることが多い。文字起こしの末尾に担当者名の補足があれば参考にする）の発言は、フェーズ1・フェーズ3の根拠（evidence）にしないでください。" +
    "営業担当が顧客の状況を代弁・要約しただけの発言も、フェーズ1・3の根拠にはなりません（顧客本人がその場で語った発言が必要）。" +
    "フェーズ2は営業担当の発言、フェーズ4は申込書送付の記録が根拠です。" +
    "【フェーズ3の除外ルール】顧客が『直近1〜2か月では検討できない／今は時期ではない』と近い時期の検討を否定している場合、『他に優先したいことがある／別の案件を先にやりたい』と別を優先している場合、または『次回の商談（次アポ）の日時が確定していない』場合は、前向きな発言があってもフェーズ3は到達していない（phase3.reached=false）と判定してください。その場合はreasoningにどの発言・状況が除外条件に当たるかを書いてください。" +
    "evidenceには、根拠とした話者の実際の発言をそのまま引用してください（未到達でreasoningに参考発言を挙げた場合も、evidenceは到達根拠ではないのでnullのままにしてください）。" +
    "phase1〜phase4は到達していなくても必ずオブジェクトを省略せず返し、到達していない場合はreached:false, evidence:nullにしてください（reasoningは到達/未到達どちらでも必ず書いてください）。" +
    "next_actionは現在のフェーズに応じた次の一手を必ず1〜2文で具体的に書いてください（省略不可）。riskは無ければキーごと省略せず値をnullにしてください（キー自体を省くのは不可）。";
  // kinbot既存のLLM基盤（Gemini→Groqフォールバック）＋JSONモード。schemaで必須項目（next_action/risk含む）を強制。
  // reasoningを詳しく書かせる分、出力が伸びるためmaxTokensに大きめの余裕を持たせる（途中で切れてnext_action/riskが欠落するのを防ぐ）。
  // cachePrefixを渡すと、Anthropic利用時はsystemとこの固定部分がプロンプトキャッシュ対象になり、
  // 2回目以降の呼び出し（同じ担当者の別商談、まとめ判定の連続実行など）でその分のコストが約1/10になる。
  // フェーズ判定だけ、他のタスクと別のプロバイダ/モデルを使えるようにする（コスト最適化）。
  // 例：普段のLLM_PROVIDERはgemini（激安）にしておき、PHASE_PROVIDER=anthropic + PHASE_MODEL=claude-haiku... で
  // 「判定だけClaude、それ以外は全部Gemini」という構成にできる。未設定なら通常のLLM_PROVIDERを使う。
  const jsel = await getJudgeProviderSetting();
  const phaseProvider = jsel || (process.env.PHASE_PROVIDER || "").toLowerCase() || undefined;
  const phaseModel = jsel ? undefined : (process.env.PHASE_MODEL || undefined);
  const text = await callLLM(sys, user, 3500, { schema: PHASE_JSON_SCHEMA, cachePrefix, provider: phaseProvider, model: phaseModel });
  const o = parseJson(text) || {};
  const pick = (p) => (o && o[p] && typeof o[p] === "object" ? o[p] : {});
  const p1 = pick("phase1"), p2 = pick("phase2"), p3 = pick("phase3"), p4 = pick("phase4");
  const reached = [!!p1.reached, !!p2.reached, !!p3.reached, !!p4.reached];
  // current_phase: モデル値が無ければ到達した最後の番号から算出
  let cur = Number(o.current_phase);
  if (!Number.isFinite(cur) || cur < 1 || cur > 4) {
    cur = 0;
    for (let k = 0; k < 4; k++) if (reached[k]) cur = k + 1;
    if (!cur) cur = 1;
  }
  const cleanReasoning = (s) => (s && String(s).trim() && String(s).trim() !== "null" ? String(s).trim() : null);
  const NEXT_FALLBACK = {
    1: "次回の商談で、顧客自身の言葉で具体的な課題（数字や「うちは／私が／今」の状況描写）を引き出す質問をしてください。",
    2: "ヒアリングした顧客固有の課題・数字をデモの中で具体的に取り上げ、顧客の状況に紐づけて説明してください。",
    3: "デモ内容を踏まえ、具体的な期日と確定的な次のアクション（上申・見積依頼・導入時期など）を顧客から引き出してください。",
    4: "申込書を送付し、契約手続きを進めてください。",
  };
  let nextAction = o.next_action && String(o.next_action).trim() && String(o.next_action).trim() !== "null" ? String(o.next_action).trim() : null;
  if (!nextAction) nextAction = NEXT_FALLBACK[cur] || NEXT_FALLBACK[1];
  return {
    phase1_reached: reached[0], phase1_evidence: p1.evidence || null, phase1_reasoning: cleanReasoning(p1.reasoning),
    phase2_reached: reached[1], phase2_evidence: p2.evidence || null, phase2_reasoning: cleanReasoning(p2.reasoning),
    phase3_reached: reached[2], phase3_evidence: p3.evidence || null, phase3_reasoning: cleanReasoning(p3.reasoning),
    phase4_reached: reached[3], phase4_evidence: p4.evidence || null, phase4_reasoning: cleanReasoning(p4.reasoning),
    current_phase: cur,
    next_action: nextAction,
    risk: o.risk && String(o.risk).trim() && o.risk !== "null" ? o.risk : null,
  };
}

// 商談データを文脈にしたGeminiとのマルチターン会話
const CHAT_SYSTEM = `あなたは「kinbot」の営業アシスタントです。ユーザー（営業）の過去の商談データ（要約・懸念・スコア・ステータス等）を文脈として渡されます。
- そのデータに基づき、日本語で具体的に、会話形式で答えます。
- データで分からないことは「記録からは分かりません」と正直に伝える。憶測で事実を作らない。
- 必要に応じて箇条書きで簡潔に。長くなりすぎない。`;

export async function chatWithData({ messages, material, model, web }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY が未設定です（Google AI Studio で発行）");
  let primary = model || process.env.GEMINI_CHAT_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-flash";
  let standard = process.env.GEMINI_CHAT_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  // Web検索(グラウンディング)はLite非対応のことがあるのでFlashに引き上げ
  if (web) {
    if (/lite/i.test(primary)) primary = process.env.GEMINI_WEB_MODEL || "gemini-flash-latest";
    standard = process.env.GEMINI_WEB_MODEL || "gemini-flash-latest";
  }
  const system =
    CHAT_SYSTEM +
    (web ? `\n（必要に応じてWeb検索を使い、最新情報や社外情報も補ってよい。ただし商談データに関する事実はデータを優先する）` : "") +
    `\n\n【あなたが参照できる商談データ】\n"""\n${material || "（データなし）"}\n"""`;
  const contents = (messages || [])
    .filter((m) => m && m.content)
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content).slice(0, 4000) }] }));
  if (!contents.length) throw new Error("メッセージがありません");

  const callModel = async (mdl) => {
    const body = {
      system_instruction: { parts: [{ text: system }] },
      contents,
      generationConfig: { temperature: 0.5, maxOutputTokens: 2048 },
    };
    if (web) body.tools = [{ google_search: {} }];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${key}`;
    const res = await fetchWithTimeout(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, "Gemini");
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(geminiErrorText(res.status, t));
    }
    const data = await res.json();
    const cand = data.candidates?.[0];
    let text = (cand?.content?.parts || []).map((p) => p.text || "").join("");
    // Web検索の参照元を付ける
    const chunks = cand?.groundingMetadata?.groundingChunks || [];
    const sources = [];
    for (const c of chunks) {
      const w = c.web;
      if (w && w.uri && !sources.some((s) => s.uri === w.uri)) sources.push({ title: w.title || w.uri, uri: w.uri });
      if (sources.length >= 5) break;
    }
    if (sources.length) text += "\n\n参考(Web):\n" + sources.map((s) => `- ${s.title}: ${s.uri}`).join("\n");
    return text;
  };

  const models = primary === standard ? [primary] : [primary, standard];
  let lastErr;
  for (let mi = 0; mi < models.length; mi++) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await callModel(models[mi]);
      } catch (e) {
        lastErr = e;
        if (!isTransient(e.message)) {
          if (mi < models.length - 1) break;
          throw e;
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error("Gemini 応答に失敗しました");
}

// ---- プロバイダ振り分け ----
function isTransient(msg) {
  return /\b503\b|\b429\b|UNAVAILABLE|overloaded|high demand|temporarily|timeout|timed out|aborted|network|ECONN|ETIMEDOUT/i.test(msg || "");
}

// タイムアウト付きfetch。AI APIが応答せず固まると、Railwayが待ちきれず502を返す（原因不明の失敗になる）。
// これを防ぐため、一定時間で必ず中断し、分かりやすいエラーにする（→ 自動フォールバックにも繋がる）。
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 90000);
async function fetchWithTimeout(url, options = {}, label = "LLM") {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (e.name === "AbortError") throw new Error(`${label}: 応答がなく${Math.round(LLM_TIMEOUT_MS / 1000)}秒でタイムアウトしました`);
    throw new Error(`${label}: 通信エラー（${e.message}）`);
  } finally {
    clearTimeout(timer);
  }
}

// 一次プロバイダが落ちた時の切替先（明示指定 → Groq → Gemini の順で使えるものを選ぶ）
// 予備の順番（2026-10-19）：上から順に試し、1つでも返れば成功。Groq は無料の段だと1日の上限があるので最後。
function fallbackChain(current = PROVIDER) {
  const cur = (current || PROVIDER).toLowerCase();
  const out = [];
  const explicit = (process.env.FALLBACK_PROVIDER || "").toLowerCase();
  if (explicit && explicit !== cur) out.push(explicit);
  if (cur === "gemini") out.push("gemini-alt");                                  // 予備のキー・別のモデルのGemini
  if (cur !== "anthropic" && process.env.ANTHROPIC_API_KEY) out.push("anthropic");
  if (cur !== "openai" && process.env.OPENAI_API_KEY) out.push("openai");
  if (cur !== "gemini" && process.env.GEMINI_API_KEY) out.push("gemini");
  if (cur !== "groq" && process.env.GROQ_API_KEY) out.push("groq");
  return [...new Set(out)];
}
function fallbackProvider(current = PROVIDER) {
  // 明示指定（FALLBACK_PROVIDER）があれば最優先。無ければ Gemini → Groq の順で、使えるものを選ぶ。
  const cur = (current || PROVIDER).toLowerCase();
  const explicit = (process.env.FALLBACK_PROVIDER || "").toLowerCase();
  if (explicit && explicit !== cur) return explicit;
  if (cur !== "gemini" && process.env.GEMINI_API_KEY) return "gemini";
  if (cur !== "groq" && process.env.GROQ_API_KEY) return "groq";
  return "";
}

// Groqのモデルは入れ替わりが早いので、画面から設定(groqModel)で変えられるようにする。
// 設定 → 環境変数 GROQ_MODEL → 既定 の順。設定は少しの間だけキャッシュする。
let _groqModelCache = { at: 0, val: "" };
async function groqModelSetting() {
  if (Date.now() - _groqModelCache.at < 20000) return _groqModelCache.val;
  let val = "";
  try { const s = await getSettings(); val = String((s && s.groqModel) || "").trim(); } catch {}
  _groqModelCache = { at: Date.now(), val };
  return val;
}
export function clearGroqModelCache() { _groqModelCache = { at: 0, val: "" }; }
export async function resolveGroqModel(explicit) {
  const 選択 = String(explicit || "").trim() || (await groqModelSetting()) || process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
  // whisper系は文字起こし専用なので、要約・分析には使えない（選ばれていても別のモデルにする）
  if (/whisper|orpheus|prompt-guard|tts/i.test(選択)) {
    console.warn(`[groq] ${選択} は文章づくりに使えないので、別のモデルを使います`);
    return process.env.GROQ_MODEL && !/whisper|orpheus|prompt-guard|tts/i.test(process.env.GROQ_MODEL)
      ? process.env.GROQ_MODEL : "llama-3.3-70b-versatile";
  }
  return 選択;
}

// 他のモジュールからも同じ設定でAIを呼べるようにする（かささぎ等）
export async function callLLMPublic(system, user, maxTokens = 800, opts = {}) {
  return callLLM(system, user, maxTokens, opts);
}

async function callLLM(system, user, maxTokens = 1400, opts = {}) {
  const json = opts.json !== false;
  const schema = opts.schema || null;
  const cachePrefix = opts.cachePrefix || null;
  // タスク単位でプロバイダ/モデルを上書きできる（例：普段はGeminiで安く、フェーズ判定だけClaude）。
  //   MOCHICA の分は、Claude などの指定があっても MOCHICA の契約の Gemini だけで動かす（2026-12-22 福井さん「全件 MOCHICA 負担に」）。
  //   ほかの会社のモデル名は Gemini に渡せないので外す（モデルは SHOBO_GEMINI_MODEL に揃う）
  const shobo = isShoboCall();
  const provider = shobo ? "gemini" : (opts.provider || PROVIDER).toLowerCase();
  const model = shobo && !/^gemini/i.test(opts.model || "") ? null : opts.model || null;
  try {
    return await withRetry(() => callOnce(provider, system, user, maxTokens, json, schema, cachePrefix, model));
  } catch (e) {
    // opts.fallback で明示指定があればそれを最優先（例：抽出はClaude→必ずGemini）。
    // ただし現プロバイダと同じ指定は無意味なので、その場合は通常の自動選択にフォールスルー。
    if (shobo) throw e;   // 失敗しても DOC の契約（Claude・Groq など）には回さず、理由を画面に出す
    let chain = fallbackChain(provider);
    const fb0 = (opts.fallback || "").toLowerCase();
    if (fb0 && fb0 !== provider) chain = [fb0, ...chain.filter((x) => x !== fb0)];
    // JSON構造化出力が必要な呼び出しは、理由を問わず予備に切り替える（自由記述の生成は、一時的な混雑のときだけ）
    const shouldFallback = chain.length && (json || provider === "anthropic" || isTransient(e.message) || /MAX_TOKENS|429|quota|rate limit/i.test(e.message));
    if (!shouldFallback) throw e;
    const errs = [`${provider}: ${e.message}`];
    for (const fb of chain) {
      console.warn(`[llm] ${errs.length === 1 ? provider : "予備"} が失敗 → ${fb} に切り替え`);
      try {
        // 予備ではモデル指定を持ち越さない（別のプロバイダのモデル名は無効なため）
        return await withRetry(() => callOnce(fb, system, user, maxTokens, json, schema, cachePrefix, null), 2);
      } catch (e2) {
        console.error(`[llm] 予備(${fb})も失敗（${e2.message}）`);
        errs.push(`予備(${fb}): ${e2.message}`);
      }
    }
    throw new Error(errs.join(" ／ "));
  }
}

// 503/UNAVAILABLE/overloaded など一時的な混雑は自動リトライ
// 待ち時間を決める。429等でAPIが「約N秒後に再試行」を示していれば、その秒数だけ待つ（上限20秒）。
// 指示が無ければ従来どおり 1.5秒×(回数+1) の漸増。1.5秒固定だと Groq 等の分単位レート制限を待ちきれず失敗するため。
function retryDelayMs(msg, i) {
  const base = 1500 * (i + 1);
  const m = String(msg || "").match(/try again in\s+([\d.]+)\s*(ms|s)?|retry[-\s]?after[:\s]+([\d.]+)/i);
  if (m) {
    const num = parseFloat(m[1] || m[3] || "");
    if (isFinite(num) && num > 0) {
      const ms = /ms/i.test(m[2] || "") ? num : num * 1000;
      // 指示どおり待つ（少し余裕を足す）。ただし待ちすぎないよう20秒でキャップ。
      return Math.min(20000, Math.max(base, Math.ceil(ms) + 500));
    }
  }
  return base;
}

async function withRetry(fn, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries - 1 && isTransient(e.message)) {
        await new Promise((r) => setTimeout(r, retryDelayMs(e.message, i)));
        continue;
      }
      throw e;
    }
  }
  throw last;
}

async function callOnce(provider, system, user, maxTokens, json = true, schema = null, cachePrefix = null, model = null) {
  if (provider === "anthropic") return callAnthropic(system, user, maxTokens, json, schema, cachePrefix, model);
  if (provider === "ollama") return callOllama(system, user, json);
  if (provider === "groq") {
    const gm = await resolveGroqModel(model);
    try {
      return await callOpenAICompat(system, user, maxTokens, { base: "https://api.groq.com/openai/v1", key: process.env.GROQ_API_KEY, model: gm, name: "Groq" }, json);
    } catch (e) {
      // 1日（TPD）・1分（TPM）の上限はモデルごと。上限に当たったら、別のモデルでもう一度
      if (!/429/.test(String(e.message || "")) || !/tokens per (day|minute)|TPD|TPM|rate limit/i.test(String(e.message || ""))) throw e;
      const alts = String(process.env.GROQ_FALLBACK_MODELS || "llama-3.3-70b-versatile,openai/gpt-oss-20b,meta-llama/llama-4-scout-17b-16e-instruct")
        .split(",").map((x) => x.trim()).filter((x) => x && x !== gm);
      let last = e;
      for (const alt of alts) {
        try {
          console.warn(`[analyzer] Groq ${gm} が上限に当たったので ${alt} で頼み直します`);
          return await callOpenAICompat(system, user, maxTokens, { base: "https://api.groq.com/openai/v1", key: process.env.GROQ_API_KEY, model: alt, name: `Groq(${alt})` }, json);
        } catch (e2) { last = e2; if (!/429|rate limit/i.test(String(e2.message || ""))) break; }
      }
      throw last;
    }
  }
  if (provider === "openai")
    return callOpenAICompat(system, user, maxTokens, {
      base: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      key: process.env.OPENAI_API_KEY,
      model: model || process.env.OPENAI_MODEL || "gpt-4o-mini",
      name: "OpenAI互換",
    }, json);
  if (provider === "gemini-alt") {
    const base = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
    const alt = process.env.GEMINI_FALLBACK_MODEL || (/flash-lite/.test(base) ? "gemini-2.5-flash" : "gemini-2.5-flash-lite");
    return callGemini(system, user, maxTokens, json, schema, alt, process.env.GEMINI_API_KEY_BACKUP || null);
  }
  return callGemini(system, user, maxTokens, json, schema, model);
}

// Groq / Cerebras / OpenRouter / OpenAI など OpenAI互換エンドポイント共通
async function callOpenAICompat(system, user, maxTokens, { base, key, model, name }, json = true) {
  key = String(key || "").trim();   // 貼り付け時の前後空白・改行を落とす（混入すると401になる）
  if (!key) throw new Error(`${name} のAPIキーが未設定です`);
  const res = await fetchWithTimeout(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: json ? 0 : 0.4,
      ...(json ? { response_format: { type: "json_object" } } : {}),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`${name} ${res.status}: ${t.slice(0, 300)}`);
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  if (json && choice?.finish_reason === "length") {
    // 出力上限で打ち切られ、JSONが不完全な可能性が高い。不完全データを黙って使わず例外にする。
    throw new Error(`${name}の応答が出力上限で途中で切れました（length）`);
  }
  return choice?.message?.content || "";
}

// JSON Schemaの type:[X,"null"] をGeminiの type:X + nullable:true に変換（その他はそのまま通す）
function toGeminiSchema(node) {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (node && typeof node === "object") {
    const out = {};
    for (const k of Object.keys(node)) {
      if (k === "type" && Array.isArray(node.type)) {
        const types = node.type.filter((t) => t !== "null");
        out.type = types[0] || "string";
        if (node.type.includes("null")) out.nullable = true;
        continue;
      }
      out[k] = toGeminiSchema(node[k]);
    }
    return out;
  }
  return node;
}

async function callGemini(system, user, maxTokens, json = true, schema = null, modelOverride = null, keyOverride = null) {
  // 出力の上限で途中で切れた（MAX_TOKENS）ときは、上限を広げてもう一度だけ頼む（長い商談・項目の多いJSONで起きる）
  try { return await callGeminiOnce(system, user, maxTokens, json, schema, modelOverride, keyOverride); }
  catch (e) {
    if (!/MAX_TOKENS/.test(String(e.message || ""))) throw e;
    const bigger = Math.min(32768, Math.max(8192, Math.round((Number(maxTokens) || 2000) * 3)));
    console.warn(`[analyzer] Geminiの出力が上限（${maxTokens}）で切れたので、${bigger} に広げてやり直します`);
    return await callGeminiOnce(system, user, bigger, json, schema, modelOverride, keyOverride);
  }
}
async function callGeminiOnce(system, user, maxTokens, json = true, schema = null, modelOverride = null, keyOverride = null) {
  const key = keyOverride || process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY が未設定です（Google AI Studio で発行）");
  const model = modelOverride || process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  //   JSON で項目を抜き出すときは温度 0（同じ材料なら同じ答えに。2026-12-01 皆葉さん「再実行するたびに内容が変わる」）
  const genConfig = { temperature: json ? 0 : 0.4, maxOutputTokens: maxTokens };
  if (json) {
    genConfig.responseMimeType = "application/json";
    // スキーマが渡されていれば必須項目つきで強制（next_action/riskの省略などを防ぐ）
    if (schema) genConfig.responseSchema = toGeminiSchema(schema);
    // gemini-2.5-flash 系は「思考」が既定オンで、思考トークンが maxOutputTokens を消費し
    // 出力が途中で切れる(MAX_TOKENS)ことがある。要約・段階分け・フェーズ判定などの構造化JSON抽出では
    // 思考は不要なので、2.5-flash 系に限り思考を止めて出力枠を確保する。
    // （flash-lite は既定オフなので実質無変化、pro等は正規表現に該当せず対象外＝thinkingBudget:0非対応モデルを壊さない）
    if (/2\.5-flash/i.test(model)) {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    }
  }
  const res = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: genConfig,
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(geminiErrorText(res.status, t));
  }
  const data = await res.json();
  const cand = data.candidates?.[0];
  if (json && cand?.finishReason === "MAX_TOKENS") {
    // 出力上限で打ち切られ、JSONが不完全な可能性が高い。不完全データを黙って使わず例外にする。
    throw new Error("Geminiの応答が出力上限で途中で切れました（MAX_TOKENS）");
  }
  return (cand?.content?.parts || []).map((p) => p.text || "").join("");
}

async function callAnthropic(system, user, maxTokens, json = true, schema = null, cachePrefix = null, modelOverride = null) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY が未設定です");
  const model = modelOverride || process.env.ANALYZER_MODEL || "claude-sonnet-4-6";
  // プロンプトキャッシュ：system（指示文・全呼び出しで共通）と、
  // 渡された場合はuserの「固定部分（cachePrefix）」をキャッシュ対象としてマークする。
  // 1,024トークン未満の内容は自動的にキャッシュされないだけでエラーにはならないため、常に付けて安全。
  // 5分以内に同じ内容で再利用されると、その部分は約1/10の価格になる（Sonnet 4.6で約90%節約）。
  const body = {
    model,
    max_tokens: maxTokens,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
  };
  if (cachePrefix && typeof user === "string" && user.startsWith(cachePrefix) && cachePrefix.length > 0) {
    const rest = user.slice(cachePrefix.length);
    body.messages = [
      {
        role: "user",
        content: [
          { type: "text", text: cachePrefix, cache_control: { type: "ephemeral" } },
          { type: "text", text: rest },
        ],
      },
    ];
  } else {
    body.messages = [{ role: "user", content: user }];
  }
  if (json) {
    // Claude系モデルにはGeminiのような「強制JSONモード」が無く、新しいモデル（Sonnet 4.6等）は
    // 応答の先頭を指定するprefill手法も使えない。最も確実なのは、JSON専用のツールを定義して
    // tool_choiceで必ずそれを呼ばせる方法（前置き文・コードフェンスが原理的に入り込まない）。
    // スキーマ未指定の緩い定義だと、Claudeが中身を埋めずに空オブジェクトで呼んでしまうことがあるため、
    // 呼び出し元が具体的なスキーマを渡せる場合は必須項目つきでそれを使う（無ければ汎用の緩いスキーマ）。
    // ツール定義はsystemより前に評価されるため、system側のcache_controlだけで
    // 「ツール定義＋system」がまとめてキャッシュ対象になる（公式ドキュメント仕様）。
    // tools側に重ねて付けるのは冗長なため付けない。
    body.tools = [
      {
        name: "emit_json",
        description: "直前の指示で求められているJSON結果を、そのままこの関数の引数として返す。前置きや説明文、コードフェンスは一切含めない。全てのプロパティを省略せず必ず埋めること。",
        input_schema: schema || { type: "object" },
      },
    ];
    body.tool_choice = { type: "tool", name: "emit_json" };
  }
  const res = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Anthropic ${res.status}: ${t.slice(0, 300)}`);
  }
  const data = await res.json();
  // キャッシュの効き具合を確認できるよう、デバッグしやすい形でログに残す（任意・コストには影響しない）
  if (data.usage && (data.usage.cache_read_input_tokens || data.usage.cache_creation_input_tokens)) {
    console.log(
      `[anthropic cache] read=${data.usage.cache_read_input_tokens || 0} write=${data.usage.cache_creation_input_tokens || 0} input=${data.usage.input_tokens || 0}`
    );
  }
  if (json) {
    const toolBlock = (data.content || []).find((b) => b.type === "tool_use" && b.name === "emit_json");
    if (toolBlock && toolBlock.input !== undefined) {
      const inp = toolBlock.input;
      // 中身が空（{}）、または途中で切れて必須トップレベルキーが欠けている場合は実質失敗。
      // 黙って不完全なデータを使わず、ここで例外にして呼び出し元（callLLM）の自動フォールバックに任せる。
      const emptyObj = !inp || (typeof inp === "object" && Object.keys(inp).length === 0);
      const missingRequired = !emptyObj && schema && Array.isArray(schema.required)
        ? schema.required.some((k) => inp[k] === undefined)
        : false;
      if (emptyObj || missingRequired) {
        throw new Error(emptyObj ? "Anthropicから空のJSONが返されました" : "Anthropicの応答が途中で切れ、必須項目が欠けています");
      }
      return JSON.stringify(inp);
    }
    // 想定外でツール呼び出しが無かった場合は通常テキストにフォールバック（呼び出し元のparseJsonが処理）
  }
  return (data.content || []).map((b) => (b.type === "text" ? b.text : "")).join("");
}

async function callOllama(system, user, json = true) {
  const base = (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/$/, "");
  const model = process.env.OLLAMA_MODEL || "qwen2.5";
  const res = await fetchWithTimeout(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model, stream: false, ...(json ? { format: "json" } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Ollama ${res.status}: ${t.slice(0, 300)}`);
  }
  const data = await res.json();
  return data.message?.content || "";
}

function parseJson(text) {
  let s = (text || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start !== -1 && end !== -1) s = s.slice(start, end + 1);
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

// 担当者の「商談の傾向」を、過去商談の分析結果から合成する
const TENDENCY_PROMPT = `あなたは B2B 営業のコーチです。ある営業担当者の複数商談の分析データ（スコア・コーチング・口癖・顧客反応・懸念など）を渡します。
それらを横断して、その担当者の「傾向」をまとめてください。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "strengths": ["強み（繰り返し見られる良い点）"],
  "weaknesses": ["弱み・改善余地（繰り返し見られる課題）"],
  "habits": ["話し方の癖・口癖の傾向（具体的に）"],
  "customer_tendencies": ["相手（顧客）の反応に見られる傾向"],
  "advice": ["次に伸ばすための具体的アドバイス（優先度の高い順に）"]
}
事実ベースで、複数商談に共通する点を優先。該当が薄ければ空配列。日本語で簡潔に。`;

export async function analyzeTendency({ repName, items }) {
  const lines = items
    .map((it, i) => {
      const a = it.analysis || {};
      const parts = [];
      parts.push(`#${i + 1} 「${it.title || "無題"}」 フェーズ${it.phase || "-"}`);
      if (a.scores) parts.push(`スコア: ヒア${a.scores.hearing ?? "-"}/提案${a.scores.proposal ?? "-"}/クロ${a.scores.closing ?? "-"}/傾聴${a.scores.listening ?? "-"}`);
      if (a.rep_habits?.length) parts.push(`口癖: ${a.rep_habits.join(" / ")}`);
      if (a.customer_reactions?.length) parts.push(`顧客反応: ${a.customer_reactions.join(" / ")}`);
      if (a.objections?.length) parts.push(`懸念対応: ${a.objections.join(" / ")}`);
      if (a.coaching?.length) parts.push(`助言: ${a.coaching.join(" / ")}`);
      return parts.join("\n");
    })
    .join("\n\n");
  const user =
    `営業担当: ${repName || "（未指定）"}\n商談数: ${items.length}\n\n` +
    `各商談の分析データ:\n"""\n${lines.slice(-12000)}\n"""\n\n` +
    `この担当者の傾向を JSON でまとめてください。`;
  const text = await callLLM(TENDENCY_PROMPT, user, 1800);
  return parseJson(text);
}

// 絞り込んだ複数商談を横断して、傾向とスコアの理由をまとめて分析する
const SET_PROMPT = `あなたは B2B 営業のマネージャー兼コーチです。複数商談の内容（要約・分析データ）をまとめて渡します。
対象範囲を横断して、傾向と、平均スコアがその水準になっている理由を分析してください。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "overview": "対象範囲の全体所感（2〜3文）",
  "score_rationale": "ヒアリング/提案/クロージング/傾聴の平均が、その水準になっている理由を、具体的な傾向（何ができていて何が足りないか）から説明",
  "strengths": ["繰り返し見られる強み"],
  "weaknesses": ["繰り返し見られる弱み・改善余地"],
  "habits": ["話し方の癖・口癖の傾向（具体的に）"],
  "customer_tendencies": ["顧客の反応に見られる傾向"],
  "advice": ["優先度の高い改善アドバイス（順に）"]
}
事実ベースで、複数商談に共通する点を優先。該当が薄ければ空配列。日本語で簡潔に。`;

export async function analyzeSet({ material, filterDesc }) {
  const user =
    `対象範囲: ${filterDesc || "（指定なし）"}\n\n` +
    `各商談の内容:\n"""\n${material}\n"""\n\n` +
    `この範囲の傾向とスコアの理由を JSON でまとめてください。`;
  const text = await callLLM(SET_PROMPT, user, 2000);
  return parseJson(text);
}

// 勝ち負け分析：失注案件 vs 進行/受注案件 の傾向を比較
const WINLOSS_PROMPT = `あなたは B2B 営業の分析責任者です。
「失注した案件」と「進行中／受注の案件」それぞれに属する複数商談の特徴データ（要約・スコア・営業のトーク比率・購買/リスク兆候・懸念・口癖など）を比較し、
何が勝ち負けを分けているかを、事実に基づいて言語化します。憶測や一般論ではなく、渡されたデータに根ざした具体的な傾向を抽出してください。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{
  "lost_patterns": ["失注案件に共通して見られる傾向（行動・会話・状況の特徴）"],
  "active_patterns": ["進行中／受注案件に共通して見られる傾向"],
  "key_differences": ["勝ち負けを分けている決定的な違い（対比で）"],
  "recommendations": ["明日からの商談で実践できる具体的な打ち手"]
}
各配列は3〜6件、日本語で簡潔に。データが少ない場合は断定を避け、その旨を含める。`;

export async function analyzeWinLoss({ lostMaterial, activeMaterial, lostCount, activeCount, filterDesc }) {
  const user =
    `対象範囲: ${filterDesc || "（指定なし）"}\n` +
    `失注案件: ${lostCount}件 ／ 進行中・受注案件: ${activeCount}件\n\n` +
    `■ 失注した案件の商談データ:\n"""\n${lostMaterial || "（データなし）"}\n"""\n\n` +
    `■ 進行中・受注の案件の商談データ:\n"""\n${activeMaterial || "（データなし）"}\n"""\n\n` +
    `両者を比較し、勝ち負けの傾向と打ち手を JSON でまとめてください。`;
  const text = await callLLM(WINLOSS_PROMPT, user, 2200);
  return parseJson(text);
}

// 御礼メール生成（例文をほぼそのまま使い、商談の悩み＋マッチ訴求を3行ほど差し込む）
// 既定のプロンプト。settings(DB)に保存されたカスタムプロンプトがあればそちらを優先する（getThanksPrompt参照）。
// 使えるプレースホルダ: {round}=商談回数
export const THANKS_PROMPT = `あなたは法人営業の担当者です。商談後の「御礼メール」を作成します。
これは商談「{round}回目」へのお礼メールです。

最重要ルール:
- 渡された過去のお礼メール例（例文）を【ベースとしてほぼそのまま使う】。文面・構成・あいさつ・締めは極力変えない。
- 変更は最小限。本文の中ほどに、今回の商談に合わせた【3行程度】だけを差し込む:
  (1) 今回ヒアリングした相手の悩み・課題（実際に話に出たものだけ。具体的に）
  (2) その悩みに対して、当サービスが非常にマッチしている、という前向きな一文
- 例文に無い余計な段落を増やさない。長くしない。事実を捏造しない（話していない悩みは書かない）。
- 例文が無い場合のみ、標準的で丁寧な短いお礼メールを作り、その中に上記3行を入れる。
- 宛名・差出人など不明な箇所は [〇〇] のプレースホルダにする。

必ず次の JSON のみを出力（前置き・コードフェンス禁止）:
{ "subject": "件名", "body": "本文（改行は\\n）" }
日本語で。`;

export async function generateThanks({ round, examples, summaryText, repName, customer, prompt }) {
  const exBlock =
    examples && examples.length
      ? examples.map((e, i) => `【例${i + 1}】\n${e}`).join("\n\n")
      : "（例なし。標準的で丁寧な法人営業のお礼メールの体裁で作成）";
  const know = await knowledgeBlock(String(summaryText || "").slice(-2000));
  const user =
    `商談ラウンド: ${round || "不明"}回目\n` +
    `自社担当: ${repName || "[自社担当]"}\n` +
    `相手（顧客）: ${customer || "[相手担当者]"}\n` +
    know +
    `\n過去のお礼メール例（同ラウンド）:\n"""\n${exBlock}\n"""\n\n` +
    `今回の商談内容（要約）:\n"""\n${(summaryText || "").slice(-6000)}\n"""\n\n` +
    `上記の文体に合わせ、今回の商談内容に基づくお礼メールを JSON で作成してください。サービス適合の一文は自社ナレッジを根拠に。`;
  // 呼び出し元からカスタムプロンプトが渡されればそれを、無ければ既定のTHANKS_PROMPTを使う
  const template = (typeof prompt === "string" && prompt.trim()) ? prompt : THANKS_PROMPT;
  const text = await callLLM(template.replace(/\{round\}/g, String(round || "")), user, 1400);
  return parseJson(text);
}

// ===== 新・お礼メール生成（文字起こし→型/回数判定→<mail_body>/<warnings>） =====
// 仕様プロンプトは server/thanks_prompt.md にそのまま保存し、ここで読み込む。
export const THANKS_MAIL_PROMPT = (() => {
  try { return readFileSync(new URL("./thanks_prompt.md", import.meta.url), "utf8"); }
  catch (e) { console.warn("[thanks] プロンプト読込失敗", e.message); return THANKS_PROMPT; }
})();

function pickTag(text, tag) {
  const m = String(text || "").match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? m[1].trim() : "";
}

// 型（A〜F）と商談回数をAIで判定（プルダウンの初期値用）。担当者が修正して再生成できる。
export async function judgeThanksType(transcript) {
  const t = String(transcript || "");
  if (!t.trim()) return { meeting_type: "A", meeting_count: "初回" };
  const sys =
    "あなたは商談の文字起こしから、お礼メールの『型』と『商談回数』を判定します。\n" +
    "型の定義：\n" +
    "A=初回商談・案件化（今月/来月に申込可否を判断でき、再商談が設定済み）\n" +
    "B=初回商談・再商談未設定（時期は明確だが、その場で再商談が取れなかった）\n" +
    "C=再商談・上申準備（合意が進み、社内の上申・稟議に向かう）\n" +
    "D=受注後・キックオフ前\n" +
    "E=見送り・タイミング未達（反応は良いが今回は見送り／失注）\n" +
    "F=資料送付・約束履行（主目的が資料などの送付）\n" +
    "商談回数は『初回』『2回目』『3回目以降』のいずれか。\n" +
    "推測で決めず、文字起こしの根拠に基づいて判定してください。\n" +
    '出力はJSONのみ：{"meeting_type":"A|B|C|D|E|F","meeting_count":"初回|2回目|3回目以降"}';
  try {
    const o = parseJson(await callLLM(sys, `文字起こし:\n"""\n${t.slice(0, 16000)}\n"""`, 200)) || {};
    const mt = ["A", "B", "C", "D", "E", "F"].includes(o.meeting_type) ? o.meeting_type : "A";
    const mc = ["初回", "2回目", "3回目以降"].includes(o.meeting_count) ? o.meeting_count : "初回";
    return { meeting_type: mt, meeting_count: mc };
  } catch { return { meeting_type: "A", meeting_count: "初回" }; }
}

// お礼メール本体を生成。型・回数が未指定なら先に判定する。<mail_body>と<warnings>を分けて返す。
export async function generateThanksMail({ transcript, meetingType, meetingCount, staffName, zoomUrl, zoomId, docUrls, prompt }) {
  const t = String(transcript || "");
  let mtype = String(meetingType || "").trim();
  let mcount = String(meetingCount || "").trim();
  if (!mtype || !mcount) { const j = await judgeThanksType(t); mtype = mtype || j.meeting_type; mcount = mcount || j.meeting_count; }
  const tmpl = (typeof prompt === "string" && prompt.trim()) ? prompt : THANKS_MAIL_PROMPT;
  const sys = tmpl
    .replace(/\{\{staff_name\}\}/g, staffName || "[担当者名]")
    .replace(/\{\{zoom_url\}\}/g, zoomUrl || "")
    .replace(/\{\{zoom_id\}\}/g, zoomId || "")
    .replace(/\{\{doc_urls\}\}/g, docUrls || "")
    .replace(/\{\{meeting_type\}\}/g, mtype)
    .replace(/\{\{meeting_count\}\}/g, mcount);
  const user =
    `商談の文字起こし全文:\n"""\n${t.slice(0, 32000)}\n"""\n\n` +
    `型：${mtype} ／ 商談回数：${mcount}\n` +
    `上記のルールに厳密に従い、必ず <mail_body> と <warnings> の2ブロックで出力してください。議事録にない約束や固有名詞の書き換えは禁止です。`;
  const text = await callLLM(sys, user, 2600);
  let body = pickTag(text, "mail_body");
  const warns = pickTag(text, "warnings");
  // モデルがタグを付け忘れた場合：warningsブロックを除いた本文を採用（警告を本文に混ぜない）
  if (!body) body = String(text || "").replace(/<warnings>[\s\S]*?<\/warnings>/i, "").replace(/<\/?mail_body>/gi, "").trim();
  return {
    mail_body: body,
    warnings: warns,
    meeting_type: mtype,
    meeting_count: mcount,
    raw: text,
  };
}

// ===== Feature A: 新営業プロセスの抽出（種別判定＋初回/再商談 抽出） =====

// transcript(配列 or 文字列)を「話者: 発言」形式のテキストにする
// 抽出（種別判定・初回・再商談）に使うLLM。既定は Anthropic Claude。
// 判定に使うプロバイダを設定から取得（"anthropic"|"gemini"|""）。未設定は空＝環境変数にフォールバック。
async function getJudgeProviderSetting() {
  try {
    const s = await getSettings();
    if (s && ["anthropic", "gemini", "groq"].includes(s.judgeProvider)) return s.judgeProvider;
  } catch {}
  return "";
}

// Claudeが失敗したら必ず Gemini にフォールバックする（EXTRACT_FALLBACK で変更可、既定 gemini）。
// 既定はGemini。Claudeを使いたい場合は判定画面のモデル選択（judgeProvider）でClaudeを選ぶ。
async function extractLLMOpts(extra = {}, forceProvider) {
  // forceProvider が指定されれば最優先
  const forced = ["anthropic", "gemini", "groq"].includes(forceProvider) ? forceProvider : "";
  const sel = forced || (await getJudgeProviderSetting()); // "anthropic"|"gemini"|""
  const provider = sel || "gemini"; // 既定はGemini（Anthropicのクレジット不足でも動くように）
  const model = provider === "anthropic"
    ? (process.env.ANALYZER_MODEL || "claude-sonnet-4-6")
    : undefined; // Geminiは既定モデルを使う
  const fallback = (process.env.EXTRACT_FALLBACK || "gemini").toLowerCase();
  return { provider, model, fallback, ...extra };
}

// 判定共通のリトライ：自信度highが出るまで再試行し、最後まで低ければ上位モデル(Opus)にエスカレーション。
// buildResult(o) は生JSONを整形して返す（必ず confidence を持たせること）。
async function judgeWithRetry({ sys, user, schema, provider, maxTokens = 1400, retryNote, buildResult }) {
  //   やり直しは2回まで、上位モデル（Opus）には上げない（2026-12-02 田中さん「Claude の API がごりごり減ってる。安くしたい」）。
  //   前は自信度が high になるまで最大5回、最後は Opus 4.1（Haiku の15倍の値段）で読み直していて、1件の商談で長い文字起こしを何回も送っていた。
  //   上位モデルを使いたいときだけ、環境変数 EXTRACT_ESCALATE_MODEL を入れる
  const maxTries = Math.max(1, Math.min(8, Number(process.env.EXTRACT_MAX_TRIES || 2)));
  const escalateModel = process.env.EXTRACT_ESCALATE_MODEL || "";
  let best = null;
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    const lowBefore = best && best.confidence === "low";
    const isEscalation = attempt === maxTries && lowBefore && !!escalateModel;
    const note = attempt > 1 ? retryNote || "" : "";
    const escNote = isEscalation
      ? "\n\n（これは最終確認です。上位モデルとして、文字起こしを最初から丁寧に読み直し、reasoning に段階的な考察を書いてから、各項目を発言の根拠に基づいて慎重に確定してください。）"
      : "";
    const llm = ((base) => (isEscalation && base.provider === "anthropic")
      ? { ...base, model: escalateModel }
      : base)(await extractLLMOpts({ schema }, provider));
    const o = parseJson(await callLLM(sys, user + note + escNote, maxTokens, llm)) || {};
    best = buildResult(o, attempt, isEscalation);
    if (best.confidence === "high") break;
  }
  return best;
}

function transcriptToText(transcript) {
  if (typeof transcript === "string") return transcript;
  if (!Array.isArray(transcript)) return "";
  return transcript.map((u) => `${(u.speaker && u.speaker.name) || u.speaker_name || "話者"}: ${u.text || ""}`).join("\n");
}

// 勝ち/負けパターン分析：商談を「進んだ群（再商談に進んだ）」と「止まった群」に分け、
// 文字起こしを比較して、企業タイプ・商談の特徴・トーク・勝ち/負けパターンを抽出する。
// won/lost は [{ company, transcript }] の配列（transcriptは整形済みテキスト）。
export async function analyzeWinPatterns(wonSamples, lostSamples, scopeLabel) {
  const clip = (arr, per) => arr.slice(0, 12).map((s, i) =>
    `【${i + 1}. ${s.company || "会社名なし"}】\n${transcriptToText(s.transcript).slice(0, per)}`
  ).join("\n\n---\n\n");
  // サンプル数に応じて1件あたりの長さを調整（全体を約40000字に収める）
  const perWon = Math.max(1200, Math.floor(22000 / Math.max(1, Math.min(12, wonSamples.length))));
  const perLost = Math.max(1200, Math.floor(22000 / Math.max(1, Math.min(12, lostSamples.length))));

  const sys =
    "あなたはBtoB採用サービス『どこでもオープンカンパニー（DOC）』の営業を分析するトップコンサルタントです。" +
    "『再商談に進んだ商談（＝次につながった商談）』と『進まなかった商談（＝その場で止まった商談）』の文字起こしを比較し、" +
    "営業メンバーが次の商談ですぐ実践できる示唆を出します。" +
    "必ず文字起こしの実際の発言・進め方を根拠にし、一般論や推測で埋めないこと。根拠が薄い項目は正直に『データ不足』と書くこと。" +
    "各配列は3〜6個、具体的で短く、現場で使える粒度にすること。出力は指定のJSONのみ。";

  const schema = {
    type: "object",
    properties: {
      company_types: {
        type: "object",
        properties: {
          progressed: { type: "array", items: { type: "string" } }, // 進んだ商談に多い企業タイプ
          stalled: { type: "array", items: { type: "string" } },     // 止まった商談に多い企業タイプ
        },
      },
      meeting_traits: {
        type: "object",
        properties: {
          progressed: { type: "array", items: { type: "string" } }, // 進んだ商談の進め方の特徴
          stalled: { type: "array", items: { type: "string" } },
        },
      },
      talk_tips: { type: "array", items: { type: "string" } },       // 効果的だったトーク/質問（具体的な言い回し）
      win_patterns: { type: "array", items: { type: "string" } },    // 勝ちパターン
      lose_patterns: { type: "array", items: { type: "string" } },   // 負けパターン
      actions: { type: "array", items: { type: "string" } },         // 次の商談での具体的アクション
    },
    required: ["company_types", "meeting_traits", "talk_tips", "win_patterns", "lose_patterns", "actions"],
  };

  const user =
    `分析対象: ${scopeLabel || "全体"}\n` +
    `# 再商談に進んだ商談（${wonSamples.length}件）\n${clip(wonSamples, perWon) || "(データなし)"}\n\n` +
    `# 進まなかった（止まった）商談（${lostSamples.length}件）\n${clip(lostSamples, perLost) || "(データなし)"}\n\n` +
    "上記を比較し、次のJSON形式で出力してください。各項目は実際の発言・進め方を根拠にすること。\n" +
    "company_types: 進んだ/止まった商談それぞれに多い企業タイプ（業界・規模感・温度感・体制など、会話から読み取れる範囲）\n" +
    "meeting_traits: 進んだ/止まった商談の進め方の特徴（ヒアリング量・決裁者関与・次アクション設定など）\n" +
    "talk_tips: 進んだ商談で効果的だった質問・言い回し（できるだけ具体的な言葉で）\n" +
    "win_patterns / lose_patterns: 勝ちパターン / 負けパターン\n" +
    "actions: 各メンバーが次の商談で実践すべき具体的アクション";

  const out = parseJson(await callLLM(sys, user, 2200, { schema, provider: "anthropic" })) || {};
  // 形を保証
  const arr = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === "string" && s.trim()) : []);
  const pair = (o) => ({ progressed: arr(o && o.progressed), stalled: arr(o && o.stalled) });
  return {
    company_types: pair(out.company_types),
    meeting_traits: pair(out.meeting_traits),
    talk_tips: arr(out.talk_tips),
    win_patterns: arr(out.win_patterns),
    lose_patterns: arr(out.lose_patterns),
    actions: arr(out.actions),
  };
}

// 商談種別を判定：初回商談 / 再商談 / 判定不能
export async function classifyMeetingKind(transcript, opts = {}) {
  const text = transcriptToText(transcript).slice(0, 40000);
  const sys =
    "あなたは営業商談の文字起こしを読み、商談の種別を分類するアシスタントです。次の3つから1つを選びます。" +
    "『初回商談』=概要紹介〜ヒアリング〜デモ〜利用開始スケジュールの確認など、初めての提案商談。" +
    "『再商談』=既に提案済みで、上申日・申込日・利用開始日など導入に向けた相談をしている商談（上申準備）。" +
    "『判定不能』=文字起こしが短すぎる/雑談のみ/どちらとも判断できない場合。" +
    "推測が難しければ判定不能にしてください。JSONのみ出力し、他の文章は書かないこと。";
  const user = `文字起こし:\n"""\n${text}\n"""`;
  const schema = {
    type: "object",
    properties: {
      meeting_kind: { type: "string", enum: ["初回商談", "再商談", "判定不能"] },
      confidence: { type: "string", enum: ["high", "low"] },
    },
    required: ["meeting_kind", "confidence"],
  };
  const out = parseJson(await callLLM(sys, user, 300, await extractLLMOpts({ schema }, opts.provider))) || {};
  const kind = ["初回商談", "再商談", "判定不能"].includes(out.meeting_kind) ? out.meeting_kind : "判定不能";
  return { meeting_kind: kind, confidence: out.confidence === "high" ? "high" : "low" };
}

// 初回商談の抽出（依頼書4.2 確定版プロンプト）
export async function extractFirstMeeting(transcript, meetingDate, opts = {}) {
  const text = transcriptToText(transcript).slice(0, 45000);
  const sys =
    "あなたは営業商談の文字起こしから、指定された項目のみを抽出するアシスタントです。" +
    "記載のない情報は絶対に推測せず、該当する区分がなければ\"不明\"としてください。\n" +
    "【抽出項目】\n" +
    "1. schedule_choice: 顧客が回答した『ご利用開始スケジュール』。\"来月開始\"/\"再来月開始\"/\"その他明確な時期\"/\"未定\"/\"不明\"。" +
    "その他明確な時期の場合、schedule_choice_detail に自由記述で内容を記載。\n" +
    "2. apply_timing: 『今月中に申込可否の判断ができるか』への回答。" +
    "schedule_choiceが\"未定\"の場合は質問自体が発生しないため\"該当なし\"。" +
    "schedule_choiceが\"不明\"の場合はこの項目も\"不明\"。" +
    "\"今月\"（今月中に判断できる）/\"来月\"（来月なら判断できる）/\"それ以外\"（再来月以降など今月来月以外の明確な回答）/\"不明\"（質問はされたが回答が読み取れない）/\"該当なし\"（未定のため質問自体が発生していない）。\n" +
    "3. next_meeting_scheduled: 再商談（上申準備）の日程が設定されたか（true/false）。\n" +
    "4. next_meeting_date: 設定された次回商談の日程（YYYY-MM-DD）。" +
    "「来週火曜」「7月10日」「再来週」など相対・部分的な表現でも、商談日を基準に具体的な日付へ変換して出力する。" +
    "年が省略されていれば商談日と同じ年（年をまたぐ場合は翌年）とする。日にちまで特定できず月だけ分かる場合はその月の1日。全く不明ならnull。\n" +
    "5. confidence: 抽出全体の自信度（\"high\"/\"low\"）。顧客の発言が曖昧・脱線して結論が不明確・複数解釈可能なら\"low\"。\n" +
    "6. judgment_basis: 判定根拠の要約（30字程度、発言の逐語引用はしない）。\n" +
    "7. reasoning: 上記を確定する前の段階的な考察。顧客の該当発言に触れながら、各区分をどう判断したかを検討する。\n" +
    "【重要】出力は必ず reasoning から書き始め、その考察の結論として schedule_choice などの項目を決めること。\n" +
    "JSONのみ出力し、他の文章は一切出力しないこと。";
  const user = `商談日: ${meetingDate || "不明"}\n文字起こし:\n"""\n${text}\n"""`;
  const schema = {
    type: "object",
    properties: {
      reasoning: { type: "string" },
      schedule_choice: { type: "string", enum: ["来月開始", "再来月開始", "その他明確な時期", "未定", "不明"] },
      schedule_choice_detail: { type: ["string", "null"] },
      apply_timing: { type: "string", enum: ["今月", "来月", "それ以外", "不明", "該当なし"] },
      next_meeting_scheduled: { type: "boolean" },
      next_meeting_date: { type: ["string", "null"] },
      confidence: { type: "string", enum: ["high", "low"] },
      judgment_basis: { type: "string" },
    },
    required: ["reasoning", "schedule_choice", "apply_timing", "next_meeting_scheduled", "confidence", "judgment_basis"],
  };
  // 自信度highが出るまで再試行し、最後まで低ければ上位モデル(Opus)にエスカレーション。
  return await judgeWithRetry({
    sys, user, schema, provider: opts.provider, maxTokens: 1400,
    retryNote: "\n\n（注意：前回の抽出は自信度lowでした。reasoning に根拠を段階的に書いた上で、文字起こしを丁寧に読み直し、各区分を厳密に判定してください。明確な根拠が本当に無い項目だけを不明としてください。）",
    buildResult: (o, attempt) => ({
      reasoning: o.reasoning || "",
      schedule_choice: o.schedule_choice || "不明",
      schedule_choice_detail: o.schedule_choice_detail || "",
      apply_timing: o.apply_timing || "不明",
      next_meeting_scheduled: !!o.next_meeting_scheduled,
      next_meeting_date: o.next_meeting_date || null,
      confidence: o.confidence === "high" ? "high" : "low",
      judgment_basis: o.judgment_basis || "",
      attempts: attempt,
    }),
  });
}

// 再商談（上申準備）の抽出（依頼書4.3）
export async function extractReMeeting(transcript, meetingDate, opts = {}) {
  const text = transcriptToText(transcript).slice(0, 45000);
  const sys =
    "あなたは営業商談（再商談・上申準備）の文字起こしから、指定された項目のみを抽出するアシスタントです。" +
    "記載のない情報は絶対に推測せず、不明なら null または\"未確定\"としてください。\n" +
    "【抽出項目】\n" +
    "1. reported_date: 上申予定日（YYYY-MM-DD、不明ならnull）\n" +
    "2. apply_date: 申込予定日（YYYY-MM-DD、不明ならnull）\n" +
    "3. usage_start_date: 利用開始予定日（YYYY-MM-DD、不明ならnull）\n" +
    "4. result: \"受注\"/\"失注\"/\"延期\"（さらに先送り）/\"未確定\"\n" +
    "5. confidence: \"high\"/\"low\"\n" +
    "6. judgment_basis: 判定根拠の要約（30字程度）\n" +
    "7. reasoning: result を確定する前の段階的な考察。顧客の該当発言に触れながら、受注/失注/延期/未確定のどれに当たるかを検討する。\n" +
    "【重要】出力は必ず reasoning から書き始め、その考察の結論として result を決めること。口頭の同意でも稟議・持ち帰りが残る場合は安易に受注とせず、根拠を吟味すること。\n" +
    "JSONのみ出力し、他の文章は一切出力しないこと。";
  const user = `商談日: ${meetingDate || "不明"}\n文字起こし:\n"""\n${text}\n"""`;
  const schema = {
    type: "object",
    properties: {
      reasoning: { type: "string" },
      reported_date: { type: ["string", "null"] },
      apply_date: { type: ["string", "null"] },
      usage_start_date: { type: ["string", "null"] },
      result: { type: "string", enum: ["受注", "失注", "延期", "未確定"] },
      confidence: { type: "string", enum: ["high", "low"] },
      judgment_basis: { type: "string" },
    },
    required: ["reasoning", "result", "confidence", "judgment_basis"],
  };
  return await judgeWithRetry({
    sys, user, schema, provider: opts.provider, maxTokens: 1400,
    retryNote: "\n\n（注意：前回の抽出は自信度lowでした。reasoning に根拠を段階的に書いた上で、受注/失注/延期/未確定を発言の根拠に基づき厳密に判定してください。明確な根拠が無い場合のみ未確定としてください。）",
    buildResult: (o, attempt) => ({
      reasoning: o.reasoning || "",
      reported_date: o.reported_date || null,
      apply_date: o.apply_date || null,
      usage_start_date: o.usage_start_date || null,
      result: ["受注", "失注", "延期", "未確定"].includes(o.result) ? o.result : "未確定",
      confidence: o.confidence === "high" ? "high" : "low",
      judgment_basis: o.judgment_basis || "",
      attempts: attempt,
    }),
  });
}
// ===== Feature C: 商談特徴タグ抽出 =====
// 依頼書 4.2〜4.4 に対応。初回商談の文字起こしから「売り先」「売り方」「商談状況」のタグを抽出。
// Feature A（extractFirstMeeting）とは別APIコール（依頼書4.3の実装方針）で、
// Feature C側のスキーマ不整合がFeature Aのコア判定に影響しないよう完全に分離する。
// customer_industry・target_job_typeはフェーズ3のエンリッチメントで別途付与するため、
// ここのプロンプト・出力対象には含めない。
export async function extractFeatureCTags(transcript, meetingDate) {
  const text = transcriptToText(transcript).slice(0, 45000);

  const sys = [
    "あなたは営業商談の文字起こしから、指定された項目のみを構造化して抽出するアシスタントです。",
    "記載のない情報は絶対に推測せず、該当する区分がなければ\"不明\"（配列項目は空配列）としてください。",
    "",
    "【売り先タグ（顧客属性）】",
    "1. customer_employee_size: 顧客企業の従業員規模。「〜50人」「51〜200人」「201〜500人」「501〜1000人」「1001人以上」「不明」のいずれか。",
    "2. target_hire_count: 今回の採用予定人数。「1〜2名」「3〜5名」「6〜10名」「11名以上」「未定」のいずれか。顧客側で人数が決まっていない場合、および文字起こしから特定できない場合の両方を「未定」に含める。",
    "3. hiring_type_need: 新卒／中途の採用ニーズ。「新卒中心」「中途中心」「新卒・中途両方」のいずれか。\"不明\"は選択肢に含めない。文脈から判断が難しい場合も、発言の端々（\"新卒\"\"既卒\"\"キャリア採用\"\"中途\"等の単語、内定者・入社時期の言及）から最も近いものを推測して選ぶこと。ただし本当に確信が持てなければtag_confidenceを\"low\"にする。",
    "4. customer_hq_region: 顧客企業の本社所在地（都道府県名。例：「東京都」「大阪府」「北海道」）。発言から特定できないなら「不明」。",
    "5. customer_industry: 顧客企業の業界・業種。商談中の発言（「うちは製造業で」「介護施設を運営しており」等）から読み取る。自由記述で簡潔に（例：「製造業」「介護・福祉」「IT・ソフトウェア」「飲食」「建設」「小売」「物流」「人材」「教育」「不動産」「医療」「金融」等）。特定できなければ「不明」。",
    "6. customer_response_status: 商談内での顧客の反応区分。「担当者合意」（相手が導入したい・上申したい旨の発言がある）／「案件化」（検討可能の旨だが担当者合意ほど明確な前向き発言ではない）／「不明」のいずれか。",
    "   ※「失注」は絶対に出力しないこと。失注の判定は別システムで行うため、AIが失注と判断してもここでは\"不明\"または実際に読み取れる区分を出す。",
    "6. decision_maker_present: 商談に決裁者・決裁権に近い人物が同席していたか。true / false / null（不明）。",
    "7. competitor_mentioned: 競合サービス（求人媒体、他社のVR/AI採用支援ツール等）への言及があったか。true / false。",
    "8. key_pain_points: 顧客が言及した採用課題・困りごと（配列、最大5件、各20字程度の要約。逐語引用しない。例：「応募前離脱」「ミスマッチ」「遠方拠点の説明会運営負担」）。",
    "",
    "【売り方タグ（訴求・進め方）】",
    "9. appeal_points_used: 営業側が使った訴求の内容（配列、複数選択可）。以下から該当するものを選ぶ：",
    "   「応募前離脱防止訴求」「ミスマッチ防止訴求」「3D仮想体験の差別化訴求」「採用工数削減訴求」「データ蓄積・分析訴求」「価格・初期費用訴求」「導入事例訴求」「緊急性訴求」「その他」",
    "10. talk_patterns: 営業側の話法の型（配列、複数選択可）。以下から該当するものを選ぶ：",
    "    「具体的な数値・実績の提示型」「類似業界の事例活用型」「競合比較型」「顧客の発言を要約・言い換えして返す型」「質問で顧客に考えさせる型」「畳み掛け型」「その他」",
    "11. talk_example: 上記の中で象徴的だった話法の要約（30〜50字。営業側の発言内容の要約であり逐語引用はしない）。",
    "12. meeting_stages: 商談を構成する各ステップを、実施した順番に配列で記載する。各要素は {\"step\":\"ステップ名\",\"emphasis\":\"厚め|普通|簡潔\"} のオブジェクト。",
    "    stepの固定語彙：「導入・アイスブレイク」「市況・トレンド説明」「ヒアリング」「サービス説明」「デモ・仮想体験提案」「クロージング（スケジュール確認）」",
    "    実施しなかったステップは配列に含めない（スキップされたことをそのまま表現）。emphasisは発話量・内容の厚みの目安。",
    "    例：[{\"step\":\"導入・アイスブレイク\",\"emphasis\":\"簡潔\"},{\"step\":\"ヒアリング\",\"emphasis\":\"厚め\"},{\"step\":\"デモ・仮想体験提案\",\"emphasis\":\"普通\"},{\"step\":\"クロージング（スケジュール確認）\",\"emphasis\":\"簡潔\"}]",
    "13. discovery_items_covered: ヒアリングで踏み込んで確認できていた項目（配列、複数選択可）。",
    "    「現状把握」（採用体制・人数など状況の確認）／「課題認識」（担当者が感じている課題の確認）／「危機感・影響確認」（課題を放置した影響・緊急度の確認）／「意思決定プロセス確認」（決裁者・決定フローの確認）。該当なしなら空配列。",
    "14. objection_handling_style: 顧客の懸念・抵抗が出た際の対応の型（1つだけ選ぶ）。",
    "    「即座に切り返す型」「一旦受け止めてから返す型」「数値・データで返す型」「類似事例で返す型」「明確な回答をせず次に進める型」「該当する懸念なし」",
    "",
    "【商談状況】",
    "15. objections_raised: 顧客側から出た懸念・抵抗（配列、複数選択可、該当なければ空配列）。",
    "    「価格」「導入負荷（採用担当の工数等）」「社内稟議・決裁プロセス」「効果への不安」「導入タイミング」「既存の採用手法との兼ね合い」「その他」",
    "16. tag_confidence: 上記全体の抽出自信度（\"high\"/\"low\"）。発言が少ない・各軸への言及がそもそもないなら\"low\"。無理に推測しない。",
    "",
    "JSONのみ出力し、他の文章は一切出力しないこと。",
  ].join("\n");

  const user = `商談日: ${meetingDate || "不明"}\n文字起こし:\n"""\n${text}\n"""`;

  const schema = {
    type: "object",
    properties: {
      customer_employee_size: { type: "string", enum: ["〜50人", "51〜200人", "201〜500人", "501〜1000人", "1001人以上", "不明"] },
      target_hire_count: { type: "string", enum: ["1〜2名", "3〜5名", "6〜10名", "11名以上", "未定"] },
      hiring_type_need: { type: "string", enum: ["新卒中心", "中途中心", "新卒・中途両方"] },
      customer_hq_region: { type: "string" },
      customer_industry: { type: "string" },
      customer_response_status: { type: "string", enum: ["担当者合意", "案件化", "不明"] },
      decision_maker_present: { type: ["boolean", "null"] },
      competitor_mentioned: { type: "boolean" },
      key_pain_points: { type: "array", items: { type: "string" }, maxItems: 5 },
      appeal_points_used: { type: "array", items: { type: "string" } },
      talk_patterns: { type: "array", items: { type: "string" } },
      talk_example: { type: "string" },
      meeting_stages: {
        type: "array",
        items: {
          type: "object",
          properties: {
            step: { type: "string", enum: ["導入・アイスブレイク", "市況・トレンド説明", "ヒアリング", "サービス説明", "デモ・仮想体験提案", "クロージング（スケジュール確認）"] },
            emphasis: { type: "string", enum: ["厚め", "普通", "簡潔"] },
          },
          required: ["step", "emphasis"],
        },
      },
      discovery_items_covered: { type: "array", items: { type: "string", enum: ["現状把握", "課題認識", "危機感・影響確認", "意思決定プロセス確認"] } },
      objection_handling_style: { type: "string", enum: ["即座に切り返す型", "一旦受け止めてから返す型", "数値・データで返す型", "類似事例で返す型", "明確な回答をせず次に進める型", "該当する懸念なし"] },
      objections_raised: { type: "array", items: { type: "string" } },
      tag_confidence: { type: "string", enum: ["high", "low"] },
    },
    required: [
      "customer_employee_size", "target_hire_count", "hiring_type_need",
      "customer_response_status", "competitor_mentioned",
      "meeting_stages", "discovery_items_covered", "objection_handling_style",
      "objections_raised", "tag_confidence",
    ],
  };

  const raw = parseJson(await callLLM(sys, user, 1400, { schema, provider: "gemini" })) || {};
  // 空配列や欠損項目を正規化して返す
  return {
    customer_employee_size: raw.customer_employee_size || "不明",
    target_hire_count: raw.target_hire_count || "未定",
    hiring_type_need: raw.hiring_type_need || "新卒・中途両方",
    customer_hq_region: raw.customer_hq_region || "不明",
    customer_industry: raw.customer_industry || "不明",
    customer_response_status: raw.customer_response_status || "不明",
    decision_maker_present: raw.decision_maker_present === true ? true : raw.decision_maker_present === false ? false : null,
    competitor_mentioned: !!raw.competitor_mentioned,
    key_pain_points: Array.isArray(raw.key_pain_points) ? raw.key_pain_points.slice(0, 5) : [],
    appeal_points_used: Array.isArray(raw.appeal_points_used) ? raw.appeal_points_used : [],
    talk_patterns: Array.isArray(raw.talk_patterns) ? raw.talk_patterns : [],
    talk_example: raw.talk_example || "",
    meeting_stages: Array.isArray(raw.meeting_stages) ? raw.meeting_stages : [],
    discovery_items_covered: Array.isArray(raw.discovery_items_covered) ? raw.discovery_items_covered : [],
    objection_handling_style: raw.objection_handling_style || "該当する懸念なし",
    objections_raised: Array.isArray(raw.objections_raised) ? raw.objections_raised : [],
    tag_confidence: raw.tag_confidence === "high" ? "high" : "low",
    raw_llm: raw,
  };
}

// ===== Feature C フェーズ3: 企業属性エンリッチメント（依頼書4.5） =====

// 企業名から「業界」「募集職種」をWeb検索で特定する。
// 依頼書4.5の精度設計：
//  - 複数クエリパターン（事業内容・会社概要・企業情報）→ geminiGroundedの1リサーチにまとめて指示
//  - 複数ソース一致でのみ confidence="high"
//  - 業界は固定マスタ（日本標準産業分類 大分類）から選択、自由記述禁止
//  - 求人媒体は site: 指定でノイズを削る
//  - 検索結果のタイトル・スニペット範囲のみ利用（本文の丸ごと保存はしない）
export async function enrichCompanyAttributes(companyName) {
  const name = String(companyName || "").trim();
  if (!name) return { found: false };

  // --- 業界特定 ---
  let industryResearch = "";
  try {
    industryResearch = await geminiGrounded(
      `「${name}」という日本の企業について、以下の複数の検索クエリの観点で調べてください：` +
      `「${name} 事業内容」「${name} 会社概要」「${name} 企業情報」。` +
      `この会社の主たる事業・業界が何かを、複数の情報ソース（公式サイト・企業情報サイト・ニュース等）を照合して特定してください。` +
      `各ソースのURL・サイト名を必ず挙げ、ソースごとに読み取れた業界を明記してください。見つからない場合は「不明」と明記。憶測は禁止。`,
      ""
    );
  } catch (e) {
    console.warn("[feature-c/enrich] 業界リサーチ失敗:", e.message);
  }

  // --- 募集職種特定 ---
  let jobResearch = "";
  try {
    jobResearch = await geminiGrounded(
      `「${name}」という日本の企業の採用・求人情報を調べてください。` +
      `検索クエリの例：「site:mynavi.jp ${name}」「site:rikunabi.com ${name}」「site:doda.jp ${name}」「${name} 採用 求人」。` +
      `この会社が現在どんな職種を募集しているかを、複数の求人媒体・採用ページを照合して特定してください。` +
      `媒体ごとに確認できた職種を明記してください。検索結果のタイトル・概要から読み取れる範囲でよい。見つからなければ「不明」。憶測は禁止。`,
      ""
    );
  } catch (e) {
    console.warn("[feature-c/enrich] 職種リサーチ失敗:", e.message);
  }

  if (!industryResearch && !jobResearch) return { found: false };

  // --- 構造化抽出（固定マスタから選択） ---
  const schema = {
    type: "object",
    properties: {
      industry: { type: "string", enum: ["農業，林業","漁業","鉱業，採石業，砂利採取業","建設業","製造業","電気・ガス・熱供給・水道業","情報通信業","運輸業，郵便業","卸売業，小売業","金融業，保険業","不動産業，物品賃貸業","学術研究，専門・技術サービス業","宿泊業，飲食サービス業","生活関連サービス業，娯楽業","教育，学習支援業","医療，福祉","複合サービス事業","サービス業（他に分類されないもの）","公務（他に分類されるものを除く）","分類不能の産業","不明"] },
      industry_source_count: { type: "integer", description: "業界を同一区分と判定できた独立ソースの数" },
      recruiting_job_types: { type: "array", items: { type: "string", enum: ["エンジニア","営業","事務・管理部門","マーケティング","企画","販売・サービス","医療・介護・福祉","製造・技能工","物流・ドライバー","建築・土木","教育","クリエイティブ","専門職（士業等）","その他"] } },
      job_type_source_count: { type: "integer", description: "職種を確認できた独立媒体の数" },
    },
    required: ["industry", "industry_source_count", "recruiting_job_types", "job_type_source_count"],
  };
  const sys =
    "あなたは企業調査アシスタントです。与えられたWeb検索リサーチ結果だけを根拠に判断します。" +
    "業界は指定された固定区分（日本標準産業分類 大分類）から必ず選ぶこと。複数事業がある場合は主たる事業の区分。" +
    "リサーチ結果に根拠が無ければ「不明」。職種も指定カテゴリから選ぶ。決して推測で情報を作らないこと。" +
    "industry_source_count / job_type_source_count は、同じ判定を支持する独立した情報ソースの数を正直に数えること。出力は指定JSONのみ。";
  const user =
    `会社名: ${name}\n\n` +
    `【業界に関するリサーチ結果】\n"""\n${(industryResearch || "(なし)").slice(0, 5000)}\n"""\n\n` +
    `【求人・職種に関するリサーチ結果】\n"""\n${(jobResearch || "(なし)").slice(0, 5000)}\n"""\n\n` +
    `上記だけを根拠に、業界（固定区分から選択）と募集職種（固定カテゴリから複数選択可）をJSONで出力してください。`;
  const o = parseJson(await callLLM(sys, user, 500, { schema, provider: "gemini" })) || {};

  const industry = o.industry && o.industry !== "不明" ? o.industry : "";
  const jobTypes = Array.isArray(o.recruiting_job_types) ? o.recruiting_job_types.filter(Boolean) : [];
  // 依頼書4.5：2つ以上のソースが一致した場合のみ high
  const industryConfidence = industry && Number(o.industry_source_count || 0) >= 2 ? "high" : "low";
  const jobConfidence = jobTypes.length && Number(o.job_type_source_count || 0) >= 2 ? "high" : "low";

  return {
    found: !!(industry || jobTypes.length),
    industry,
    industry_confidence: industryConfidence,
    recruiting_job_types: jobTypes,
    job_type_confidence: jobConfidence,
  };
}

// ===== Feature C フェーズ3: 傾向ハイライト自動コメント（依頼書7.2） =====
// 事前にサーバー側で集計した統計サマリーを受け取り、示唆コメントを生成する。
// ルール：
//  - 件数(n)を必ず併記
//  - 断定を避ける文体（「傾向がある」「示唆される」）
//  - 特定個人を名指しで評価・批判する表現は禁止
//  - n<5 のセグメントはそもそも入力に含めない（呼び出し側で除外済み）
export async function generateFeatureCInsights(statsText) {
  const sys =
    "あなたはBtoB営業チームのデータアナリストです。与えられた集計データだけを根拠に、営業チーム全体の改善に役立つ示唆を3〜6個、箇条書きで出力します。\n" +
    "【必須ルール】\n" +
    "1. 各示唆には必ず件数（n=◯件）を併記する。\n" +
    "2. 断定を避け、「〜の傾向がある」「〜が示唆される」という文体に統一する。\n" +
    "3. 特定個人を名指しで評価・批判する表現は絶対に禁止（「田中さんは下手」等はNG）。個人名は「同条件での比較で差が見られる」のような中立的な文脈でのみ言及可。\n" +
    "4. データに無い因果関係を作らない。相関と因果を混同しない（「〜だから受注率が高い」ではなく「〜の商談は受注率が高い傾向」）。\n" +
    "5. チームとして次に取れる具体的なアクション（例：ヒアリングで確認する項目を増やす）を1〜2個含める。\n" +
    "出力はJSONのみ。";
  const schema = {
    type: "object",
    properties: {
      insights: {
        type: "array",
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: "示唆コメント本文（n併記・断定回避）" },
            kind: { type: "string", enum: ["傾向", "アクション提案", "注意"] },
          },
          required: ["text", "kind"],
        },
        minItems: 3,
        maxItems: 6,
      },
    },
    required: ["insights"],
  };
  const user = `以下はBtoB営業チームの商談タグ×受注率の集計データです。n<5のセグメントは既に除外済みです。\n\n"""\n${String(statsText || "").slice(0, 8000)}\n"""`;
  const o = parseJson(await callLLM(sys, user, 1200, { schema, provider: "gemini" })) || {};
  return Array.isArray(o.insights) ? o.insights : [];
}

// ===== 商談中の即答（顧客の質問にその場で回答案を出す） =====
const ANSWER_PROMPT = `あなたはBtoB営業の即答アシスタントです。商談中に顧客から出た質問へ、営業がそのまま口に出せる回答案を作ります。
出力はJSONのみ。前置きやコードブロックは書かないでください。
{"answer":"そのまま話せる回答（80〜160字・丁寧語・断定しすぎない）","points":["補足に使える要点（15〜30字）"],"basis":"根拠にした自社ナレッジの見出し。無ければ空文字","caution":"確認が必要なこと・言ってはいけないことがあれば1文。無ければ空文字"}
ルール:
・自社ナレッジに書かれていることを最優先で使う。次に、過去の商談での回答例を参考にする。書かれていない数字や条件は断定しない。
・ナレッジに無い場合は「確認してご連絡します」の形にし、caution に「ナレッジに記載なし」と書く。
・顧客の呼称は「御社」。answer に箇条書きや記号は入れない（そのまま読み上げられる文章にする）。`;

export async function answerQuestion({ question, context, knowledge, pastQa, repName }) {
  const past = (Array.isArray(pastQa) ? pastQa : [])
    .map((p, i) => `${i + 1}. Q: ${p.question}\n   A: ${p.answer}`).join("\n");
  const user =
    `自社の営業担当: ${repName || "（未指定）"}\n` +
    (past ? `\n過去の商談で同じような質問に答えた内容（実績のある言い回し。使えるものは活かす）:\n"""\n${past}\n"""\n` : "") +
    (knowledge ? `\n自社ナレッジ:\n"""\n${knowledge}\n"""\n` : "") +
    `\n直前の会話:\n"""\n${context || ""}\n"""\n` +
    `\n顧客の質問:\n"""\n${question}\n"""\n\n回答案をJSONで返してください。`;
  const text = await callLLM(ANSWER_PROMPT, user, 700);
  const o = parseJson(text) || {};
  return {
    answer: o.answer || "",
    points: Array.isArray(o.points) ? o.points.slice(0, 3) : [],
    basis: o.basis || "",
    caution: o.caution || "",
  };
}


// ===== 商談から「顧客の質問」と「営業の回答」を取り出してナレッジに貯める =====
const QA_PROMPT = `あなたは商談の文字起こしから、顧客の質問と営業の回答のペアを抜き出す担当です。
出力はJSONのみ。前置きやコードブロックは書かないでください。
{"pairs":[{"question":"顧客が聞いたこと（そのままではなく、他の商談でも使える一般的な聞き方に言い換える。20〜40字）","answer":"営業が実際に答えた内容（要点を1〜2文にまとめる。40〜120字）","topic":"料金 / 機能 / セキュリティ / 導入 / サポート / 契約 / 実績 / その他 のいずれか"}]}
ルール:
・顧客が質問し、営業がきちんと答えている組だけを拾う。答えていない・はぐらかしている組は入れない。
・雑談、日程調整、あいさつは入れない。
・会社名や個人名は入れない（他の商談でも使えるようにする）。
・最大8組。無ければ pairs は空配列。`;

export async function extractQaPairs({ transcript, repName }) {
  const user =
    `自社の営業担当: ${repName || "（未指定）"}\n\n` +
    `商談の文字起こし:\n"""\n${String(transcript || "").slice(-12000)}\n"""\n\n` +
    `顧客の質問と営業の回答のペアをJSONで返してください。`;
  const text = await callLLM(QA_PROMPT, user, 1400);
  const o = parseJson(text) || {};
  return Array.isArray(o.pairs) ? o.pairs.slice(0, 8) : [];
}

// ===== 商談の段階（章）に分ける =====
const PHASE_PROMPT = `あなたは商談の文字起こしを、話の段階ごとに区切る担当です。
出力はJSONのみ。前置きやコードブロックは書かないでください。
{"chapters":[{"from":0,"to":12,"phase":"ヒアリング","note":"採用課題と母集団形成の悩みを確認"}]}
使える phase: アイスブレイク / ヒアリング / 提案・説明 / デモ / 質疑・懸念 / 価格・条件 / クロージング / 次回調整 / 雑談
ルール:
・from と to は、渡した発言の番号（0から始まる）。前の章の to+1 が次の章の from になるように、すき間なく最後まで区切る。
・全体で4〜7章にまとめる。章が細かくなりすぎないようにする（1章は最低でも全体の1割程度の長さ）。
・同じ phase を連続させない。似た話が続くなら1つの章にまとめる。
・note には、その章で何を話したかを20〜35字で書く。「（20〜35字）」のような文字数の指示を本文に書かない。会社名や個人名は入れない。
・話が戻ったら、同じ phase が再び出てもよい。`;

// 段階分けの文字起こしを、決めた文字数に入るように間引く（予備の Groq の小さい枠に入れるため）。
// 発言をかたまりに分け、かたまりごとにいちばん長い発言だけを残す（「はい」などの相づちより、話の中身が分かる発言を残したい）。
function compactPhaseLines(arr, budget) {
  if (!(budget >= 800)) return null;   // これより小さい枠では、段階を決められるだけの中身を送れない
  const rows = Math.max(1, Math.min(arr.length, Math.floor(budget / 40)));
  const cap = Math.max(12, Math.min(90, Math.floor(budget / rows) - 14));
  const out = [];
  for (let k = 0; k < rows; k++) {
    const a = Math.floor((k * arr.length) / rows), b = Math.max(a + 1, Math.floor(((k + 1) * arr.length) / rows));
    let best = a;
    for (let i = a + 1; i < b && i < arr.length; i++) if (String(arr[i].text || "").length > String(arr[best].text || "").length) best = i;
    const u = arr[best] || {};
    out.push(`${best}|${String((u.speaker && u.speaker.name) || "話者").slice(0, 6)}: ${String(u.text || "").replace(/\s+/g, " ").slice(0, cap)}`);
  }
  return { rows, text: out.join("\n") };
}

export async function splitPhases({ transcript, repName }) {
  const arr = Array.isArray(transcript) ? transcript : [];
  if (arr.length < 6) return [];
  // 長い商談はAIに渡しきれないので、発言を間引かずに要点だけ短くする
  const lines = arr.map((u, i) => {
    const who = (u.speaker && u.speaker.name) || "話者";
    const t = String(u.text || "").replace(/\s+/g, " ").slice(0, 90);
    return `${i}|${who}: ${t}`;
  });
  const user =
    `自社の営業担当: ${repName || "（未指定）"}\n全${arr.length}発言\n\n` +
    `"""\n${lines.join("\n").slice(-24000)}\n"""\n\n段階ごとに区切ってJSONで返してください。`;
  // 商談全体を段階配列(JSON)で返すため、1200では長い商談で途中切れ(MAX_TOKENS)しやすい。余裕を持たせる。
  let text;
  try { text = await callLLM(PHASE_PROMPT, user, 4000); }
  catch (e) {
    // Gemini が混んでいて予備の Groq に回ったのに、長い商談が Groq の1分の枠（無料の段は8,000）に入らず 413 で止まっていた（2026-11-23 福井さん）。
    // 413 は待っても通らないので、発言を間引いて枠に入る大きさにして、Groq にもう一度だけ頼む。区切りは粗くなるが、何も出ないよりよい（あとで「作り直す」で作り直せる）
    const msg = String(e.message || "");
    if (!/Groq[^／]*413|Request too large/i.test(msg) || !process.env.GROQ_API_KEY) throw e;
    const m = msg.match(/Limit\s+(\d+),\s*Requested\s+(\d+)/i);
    const limit = m ? Number(m[1]) : 6000;
    // 1文字あたりの量は、断られたときの数字から逆算する（分からなければ日本語の目安の1文字＝1）
    const perChar = m ? Math.min(1.5, Math.max(0.6, (Number(m[2]) - 4000) / (PHASE_PROMPT.length + user.length))) : 1;
    const small = compactPhaseLines(arr, Math.floor((limit * 0.85 - 2000) / perChar) - PHASE_PROMPT.length - 250);
    if (!small) throw e;
    console.warn(`[段階] Groq の枠に入らないので、${arr.length}発言を${small.rows}行に間引いて頼み直します`);
    const user2 =
      `自社の営業担当: ${repName || "（未指定）"}\n全${arr.length}発言（番号は 0〜${arr.length - 1}）。長いので一部の発言だけを抜き出しています（番号は飛びます）。from と to は元の番号で、0 から ${arr.length - 1} まで、すき間なく区切ってください。\n\n` +
      `"""\n${small.text}\n"""\n\n段階ごとに区切ってJSONで返してください。`;
    try { text = await callLLM(PHASE_PROMPT, user2, 2000, { provider: "groq" }); }
    catch (e2) { console.error(`[段階] 間引いても作れませんでした（${e2.message}）`); throw e; }
  }
  const o = parseJson(text) || {};
  const raw = Array.isArray(o.chapters) ? o.chapters : [];
  // 番号を整えて、範囲外や重なりを直す
  const out = [];
  let cursor = 0;
  for (const c of raw) {
    const from = Math.max(cursor, Math.min(arr.length - 1, Number(c.from) || 0));
    const to = Math.max(from, Math.min(arr.length - 1, Number(c.to) || from));
    if (to < from) continue;
    out.push({ from, to, phase: String(c.phase || "その他").slice(0, 12), note: String(c.note || "").slice(0, 60) });
    cursor = to + 1;
    if (cursor >= arr.length) break;
  }
  if (out.length && out[out.length - 1].to < arr.length - 1) out[out.length - 1].to = arr.length - 1;
  return out;
}

// 架電の録音（音声 or Zoomの文字起こし）から、kincall記録の「説明」に入れる要約と、結果の候補を作る。
// 返り値：{ summary: "・相手：…\n・要点：…", result: "選択肢のどれか" }（作れなければ summary は空）
const CALL_SUMMARY_PROMPT =
  "これは日本語の営業電話（テレアポ）の録音です。kincallの架電記録に入れる内容を作ってください。\n" +
  "summary：次の項目を1行ずつ「・項目：内容」で。該当しない項目は省く。推測で書かない。\n" +
  "  ・相手：誰が出たか（受付／担当者名・役職など）\n  ・要点：会話の内容\n  ・反応：相手の反応・断り理由・関心\n  ・次回：次のアクションや再架電の日時（言及があれば）\n" +
  "  会話がほぼ無い（留守電・無言・すぐ切れた）場合は「・会話なし（留守電/不在など）」の1行だけ。\n" +
  "result：架電の結果。";
// JSONで返ってきても、箇条書きの文字にそろえる
export function cleanCallSummary(v) {
  let s = String(v == null ? "" : v).trim();
  if (!s) return "";
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  if (/^[\[{]/.test(s)) {
    try {
      const j = JSON.parse(s);
      const lines = [];
      const walk = (x, k) => {
        if (x == null) return;
        if (Array.isArray(x)) return x.forEach((y) => walk(y, k));
        if (typeof x === "object") {
          if (typeof x.summary === "string") return walk(x.summary);
          return Object.entries(x).forEach(([kk, vv]) => (typeof vv === "object" ? walk(vv, kk) : walk(vv, kk)));
        }
        const t = String(x).trim(); if (!t) return;
        if (/^[・\-•]/.test(t) || t.includes("\n")) lines.push(...t.split(/\n+/).map((z) => z.trim()).filter(Boolean));
        else lines.push(k && !/^(説明|summary|text|内容|要約|result)$/i.test(k) ? `・${k}：${t}` : `・${t}`);
      };
      walk(j);
      s = lines.join("\n");
    } catch {
      // 途中で切れたJSON（{"summary":"・相手：… のように閉じていない）でも、summary の中身だけを取り出す（2026-11-07）
      const m = s.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)/);
      if (m) { let t = m[1]; try { t = JSON.parse(`"${t}"`); } catch { t = t.replace(/\\n/g, "\n").replace(/\\"/g, '"'); } s = t; }
      else s = s.replace(/^[\[{]\s*/, "").replace(/[\]}]\s*$/, "");
    }
  }
  // JSONのかけら（{"summary":" など）が残っていたら消す
  s = s.replace(/[{}\[\]]/g, " ").replace(/"?\b(summary|result)\b"?\s*:\s*"?/gi, " ").replace(/^[\s"・,:]+|[\s",]+$/g, "").trim();
  // 「・相手：…・要点：…」と1行につながっていたら、項目ごとに改行する
  s = s.replace(/\s*[・･]\s*(?=(相手|要点|反応|次回|会話なし)\s*[:：（(]?)/g, "\n・").trim();
  return s.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => (/^[・\-•]/.test(l) ? l.replace(/^[\-•]\s*/, "・") : "・" + l)).join("\n");
}
export async function summarizeCallRecording({ buf = null, mimeType = "audio/mpeg", transcriptText = "", options = [] } = {}) {
  const key = String(process.env.GEMINI_API_KEY || "").trim();
  if (!key) return { summary: "", result: "" };
  const t = String(transcriptText || "").trim();
  if (!t && (!buf || !buf.length || buf.length > 18 * 1024 * 1024)) return { summary: "", result: "" };
  const opts = (options || []).map((x) => String(x || "").trim()).filter(Boolean).slice(0, 40);
  const prompt = CALL_SUMMARY_PROMPT + (opts.length ? `次の選択肢から1つだけ、文字を変えずに選ぶ：${opts.join(" / ")}` : "「担当者不在」「受付ブロック」「担当者接触：お断り」「担当者接触：アポ獲得」「コールのみ」などから1つ。") ;
  const parts = t ? [{ text: `${prompt}\n\n文字起こし：\n"""\n${t.slice(0, 12000)}\n"""` }]
    : [{ text: prompt }, { inline_data: { mime_type: mimeType || "audio/mpeg", data: buf.toString("base64") } }];
  const schema = { type: "OBJECT", properties: { summary: { type: "STRING" }, result: { type: "STRING" } }, required: ["summary", "result"] };
  const models = t ? ["gemini-2.5-flash-lite", "gemini-2.5-flash"] : [process.env.GEMINI_CALL_MODEL || "gemini-2.5-flash", "gemini-flash-latest"];
  for (const m of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`, {
        method: "POST", headers: { "content-type": "application/json" },
        // 考える分に文字の枠を使い切って返事が途中で切れないよう、考える量を0にして、枠も広げる（2026-11-07）
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: "application/json", responseSchema: schema, thinkingConfig: { thinkingBudget: 0 } } }),
      });
      if (!res.ok) continue;
      const d = await res.json().catch(() => ({}));
      const txt = ((d.candidates || [])[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      if (!txt) continue;
      let o = null; try { o = JSON.parse(txt); } catch {}
      const summary = cleanCallSummary(o && o.summary != null ? o.summary : txt);
      let result = String((o && o.result) || "").trim();
      if (opts.length && !opts.includes(result)) result = opts.find((x) => result && (x.includes(result) || result.includes(x))) || "";
      if (summary) return { summary, result };
    } catch {}
  }
  return { summary: "", result: "" };
}
// ===== MOCHICALL：架電の前の企業調査（2026-11-20 福井さん「調べなくても情報がまとまっている状態をすべてのリードで」） =====
//   ASUMO の企業調査と同じ項目（事業概要・採用実態・推定採用課題・話の切り口・確かめたいこと）を1社1回だけ作る。
//   分からないことは空にする（それらしい作り話で架電者を間違わせないため）。Web 検索が使えないときは、サイト本文と元データだけで作る
const MC_RESEARCH_PROMPT = `あなたは新卒・中途の採用支援サービス（採用管理システム）のテレアポ担当のために、架電先の企業を下調べする係です。
渡された材料（Web 検索の結果・企業サイトの本文・リストにあった情報）だけを根拠にします。材料に無いことは空文字 "" にし、推測で作らない。
推定採用課題と話の切り口だけは材料からの推定でよいが、根拠の無いものは書かない。どれも短い日本語（1項目60字以内）。
次の JSON だけを返す：
{"biz":"事業概要","employees":"従業員数","location":"本社所在地","founded":"設立","hiring":"採用の実態（新卒/中途・募集の有無と時期）","roles":"募集職種","headcount":"採用人数（分かれば）","media":"使っている求人媒体・採用サイト","issue":"推定採用課題","hook":"話の切り口（最初の15秒で言う一言）","confirm":"電話で確かめたいこと","sources":["根拠にした URL"]}`;
export async function researchMcLead({ company = "", website = "", siteText = "", hint = "" } = {}) {
  const name = String(company || "").trim();
  if (!name) return { status: "error", error: "会社名がありません" };
  let web = "";
  try {
    web = await geminiGrounded(`「${name}」（${website ? `サイト: ${website}` : "公式サイトは不明"}）について、事業内容・従業員数・本社・設立と、採用の状況（新卒・中途の募集、募集職種、採用人数、使っている求人媒体）を、複数の Web 情報を照らし合わせて調べてください。出典 URL を必ず添え、分からないものは「不明」と書く。`, siteText);
  } catch (e) { web = ""; }
  const user = `会社名：${name}\nサイト：${website || "不明"}\n\nリストにあった情報：\n"""\n${String(hint || "").slice(0, 1500)}\n"""\n\n企業サイトの本文：\n"""\n${String(siteText || "（取れず）").slice(0, 6000)}\n"""\n\nWeb 検索の結果：\n"""\n${String(web || "（なし）").slice(0, 4500)}\n"""`;
  const o = parseJson(await callLLM(MC_RESEARCH_PROMPT, user, 900, { provider: "gemini", model: "gemini-2.5-flash-lite" })) || {};
  const s = (v) => String(v ?? "").replace(/^(不明|なし|-|null)$/i, "").trim().slice(0, 200);
  const out = { biz: s(o.biz), employees: s(o.employees), location: s(o.location), founded: s(o.founded), hiring: s(o.hiring), roles: s(o.roles), headcount: s(o.headcount),
    media: s(o.media), issue: s(o.issue), hook: s(o.hook), confirm: s(o.confirm), sources: (Array.isArray(o.sources) ? o.sources : []).map((x) => String(x || "").trim()).filter((x) => /^https?:\/\//.test(x)).slice(0, 5) };
  const filled = ["biz", "employees", "hiring", "roles", "issue", "hook"].filter((k) => out[k]).length;
  return { status: filled ? "ok" : "thin", web: !!web, ...out };
}

// ===== MOCHICALL：架電の録音から「自動音声の案内」と「トーク実施率」を読む（2026-11-20 福井さん） =====
//   ivr：自動音声で流れた選択肢（「採用のご担当は2」など）。次にかける人が押す番号に迷わないように、その会社の画面に出す。
//   adherence：担当者と話せた通話で、決めたトーク（施策）の流れのうち実際に話せた割合（0〜100）。担当者と話していない通話は null。
//   出せないもの（録音が無い・聞き取れない）は null にして、0 と取り違えない
export async function analyzeMcCallRecording({ buf = null, mimeType = "audio/mpeg", transcriptText = "", talk = "", reachedPerson = false } = {}) {
  const key = String(process.env.GEMINI_API_KEY || "").trim();
  if (!key) return null;
  const t = String(transcriptText || "").trim();
  if (!t && (!buf || !buf.length || buf.length > 18 * 1024 * 1024)) return null;
  const prompt = `これは採用支援サービスのテレアポの通話です。次の2つを JSON で答えてください。
1. ivr：通話の最初に自動音声のガイダンス（「〇〇の方は1を」など）が流れていれば、その選択肢をすべて [{"press":"押す番号","for":"何の窓口か"}] で。流れていなければ []。
2. adherence：${reachedPerson && talk ? `担当者と話せた通話です。下の「決めたトーク」の要素（名乗り・用件・切り口・質問・アポの打診など）のうち、実際に話した割合を 0〜100 の整数で。missed に話さなかった要素を短く。` : "null（担当者と話していない、またはトークが無い）。missed は []。"}
${reachedPerson && talk ? `\n決めたトーク：\n"""\n${String(talk).slice(0, 4000)}\n"""` : ""}`;
  const parts = t ? [{ text: `${prompt}\n\n文字起こし：\n"""\n${t.slice(0, 12000)}\n"""` }]
    : [{ text: prompt }, { inline_data: { mime_type: mimeType || "audio/mpeg", data: buf.toString("base64") } }];
  const schema = { type: "OBJECT", properties: {
    ivr: { type: "ARRAY", items: { type: "OBJECT", properties: { press: { type: "STRING" }, for: { type: "STRING" } }, required: ["press", "for"] } },
    adherence: { type: "INTEGER", nullable: true }, missed: { type: "ARRAY", items: { type: "STRING" } } }, required: ["ivr"] };
  const models = t ? ["gemini-2.5-flash-lite", "gemini-2.5-flash"] : [process.env.GEMINI_CALL_MODEL || "gemini-2.5-flash", "gemini-flash-latest"];
  for (const m of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${key}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: "application/json", responseSchema: schema, thinkingConfig: { thinkingBudget: 0 } } }),
      });
      if (!res.ok) continue;
      const d = await res.json().catch(() => ({}));
      const o = parseJson(((d.candidates || [])[0]?.content?.parts || []).map((p) => p.text || "").join(""));
      if (!o) continue;
      const ivr = (Array.isArray(o.ivr) ? o.ivr : []).map((x) => ({ press: String((x && x.press) || "").normalize("NFKC").trim().slice(0, 6), for: String((x && x.for) || "").trim().slice(0, 40) })).filter((x) => x.press && x.for).slice(0, 12);
      const a = Number.isFinite(+o.adherence) && o.adherence !== null && reachedPerson && talk ? Math.max(0, Math.min(100, Math.round(+o.adherence))) : null;
      return { ivr, adherence: a, missed: (Array.isArray(o.missed) ? o.missed : []).map((x) => String(x || "").slice(0, 60)).slice(0, 8) };
    } catch {}
  }
  return null;
}

// 要約の文から、結果の選択肢を1つ選ぶ（キャッシュの要約を使うとき用・安いモデル）
export async function guessCallResult(summary, options = []) {
  const opts = (options || []).map((x) => String(x || "").trim()).filter(Boolean).slice(0, 40);
  if (!summary || !opts.length) return "";
  const out = await callLLM("あなたは営業電話の記録係です。", `次の架電の要約から、結果を選択肢の中から1つだけ、文字を変えずに答えてください。答えだけを1行で。\n選択肢：${opts.join(" / ")}\n\n要約：\n${String(summary).slice(0, 2000)}`, 60,
    { provider: "gemini", model: "gemini-2.5-flash-lite" }).catch(() => "");
  const a = cleanCallSummary(out).replace(/^・/, "").trim();
  return opts.includes(a) ? a : (opts.find((x) => a && (a.includes(x) || x.includes(a))) || "");
}

// ===== DOC 回収MTG（キックオフ）の議事録から、CSへ渡す項目を読み取る =====
// 読み取れない項目は「未確認」。弊社の宿題は配列（無ければ空）。
export async function extractKickoff(transcript, { company = "", fsName = "", dateStr = "", summaryText = "" } = {}) {
  const text = transcriptToText(transcript).slice(0, 45000);
  const sys = "あなたは商談の議事録から決まった項目を正確に抜き出すアシスタントです。議事録に無いことは推測せず「未確認」と書きます。出力はJSONだけにします。";
  const user = `次は、DOC（どこでもオープンカンパニー）の回収MTG（キックオフ）の文字起こしです。
会社名の候補：${company || "不明"}／FS担当：${fsName || "不明"}／実施日：${dateStr || "不明"}

次のキーを持つJSONを1つだけ返してください（値はすべて日本語の短い文。読み取れないものは「未確認」）。
{
  "企業名": "",
  "先方ご担当者名": "（例：山田様。複数なら「山田様・佐藤様」）",
  "活用場所": "（説明会前・選考前・採用サイト掲載 など、話に出た使い方）",
  "公開予定時期": "（例：11月上旬）",
  "納品月": "（例：11月）",
  "次回MTGの日時": "（確認MTGの日時。例：11/5(水) 14:00〜）",
  "請求書着日スケジュール": "（ご納品月の翌月5営業日以内に請求書が届くことについて、先方が了承したなら「問題なし」、懸念や確認が必要なら「要確認：理由」、話に出ていなければ「未確認」）",
  "特記事項": "（イレギュラーな要望・注意点。無ければ「なし」）",
  "弊社の宿題": ["弊社（ネオキャリア）が持ち帰ってやること。無ければ空の配列"],
  "貴社の宿題": ["先方にお願いしたこと。無ければ空の配列"]
}
${summaryText ? `\n# 参考：要約\n"""\n${String(summaryText).slice(0, 4000)}\n"""\n` : ""}
# 文字起こし
"""
${text}
"""`;
  const out = await callLLM(sys, user, 1500, { json: true });
  let j = {};
  try { j = typeof out === "string" ? JSON.parse(String(out).replace(/^```(json)?|```$/g, "").trim()) : (out || {}); } catch { j = {}; }
  const s = (v) => { const t = String(v == null ? "" : v).trim(); return t || "未確認"; };
  const arr = (v) => (Array.isArray(v) ? v : String(v || "").split(/\n|・/)).map((x) => String(x || "").trim()).filter((x) => x && x !== "未確認" && x !== "なし");
  return {
    企業名: s(j["企業名"] || company), 先方ご担当者名: s(j["先方ご担当者名"]), 活用場所: s(j["活用場所"]),
    公開予定時期: s(j["公開予定時期"]), 納品月: s(j["納品月"]), 次回MTGの日時: s(j["次回MTGの日時"]),
    請求書着日スケジュール: s(j["請求書着日スケジュール"]), 特記事項: s(j["特記事項"]),
    弊社の宿題: arr(j["弊社の宿題"]), 貴社の宿題: arr(j["貴社の宿題"]),
  };
}

// 要約の文から、不在の状況・断り理由の文言（kincall の記録の窓のボタン）を1つ選ぶ。当てはまらなければ空（2026-11-07）
export async function guessCallReason(summary, reasons = []) {
  const opts = (reasons || []).map((x) => String(x || "").trim()).filter(Boolean).slice(0, 80);
  if (!summary || !opts.length) return "";
  const out = await callLLM("あなたは営業電話の記録係です。", `次の架電の要約について、相手（担当者）の状況や断り理由に、はっきり当てはまるものが選択肢にあれば1つだけ、文字を変えずに答えてください。当てはまるものが無ければ「なし」とだけ答えてください。答えだけを1行で。\n選択肢：${opts.join(" / ")}\n\n要約：\n${String(summary).slice(0, 2000)}`, 40,
    { provider: "gemini", model: "gemini-2.5-flash-lite" }).catch(() => "");
  const a = String(out || "").replace(/^[・\s「『"]+|[」』"\s。]+$/g, "").trim();
  if (!a || /^なし$/.test(a)) return "";
  return opts.includes(a) ? a : (opts.find((x) => a.includes(x)) || "");
}

// 人の名前の読み（カタカナ）を予測する（案件共有の先方担当者名のふりがな用）。読めなければ空（2026-11-08）
export async function guessKana(name) {
  const n = String(name || "").replace(/[（(].*?[）)]/g, "").replace(/様$/, "").trim();
  if (!n) return "";
  if (/^[\u30A0-\u30FF\s　]+$/.test(n)) return n;   // もうカタカナ
  const out = await callLLM("あなたは日本人の名前の読みに詳しい人です。", `次の名前の、いちばんよくある読みをカタカナで答えてください。姓と名があれば、間を半角スペースで区切ってください。答えだけを1行で。\n名前：${n}`, 30,
    { provider: "gemini", model: "gemini-2.5-flash-lite" }).catch(() => "");
  const k = String(out || "").replace(/[「」『』"。\s]+$/g, "").replace(/^[「『"\s]+/, "").trim();
  return /^[\u30A0-\u30FF\s　]+$/.test(k) ? k.replace(/[　]/g, " ") : "";
}

// 議事録から、募集職種（営業・事務・コールセンターなど）を取り出す。分からなければ空（2026-11-08）
export async function extractJobTypes(text) {
  const t = String(text || "").trim(); if (!t) return "";
  const out = await callLLM("あなたは採用支援の営業アシスタントです。", `次の商談の議事録から、先方が募集する予定の職種を、短い言葉を「、」でつないで答えてください（例：営業、事務、コールセンター）。議事録に職種がはっきり出ていなければ「なし」とだけ答えてください。答えだけを1行で。\n\n${t.slice(0, 12000)}`, 60,
    { provider: "gemini", model: "gemini-2.5-flash-lite" }).catch(() => "");
  const a = String(out || "").replace(/^[「『"\s]+|[」』"\s。]+$/g, "").trim();
  return !a || /^なし$/.test(a) || a.length > 60 ? "" : a;
}

// 会社の業種を、SF の業種の選択肢から1つ選ぶ（2026-11-12 田中さん：名前だけで当てると全然違った）
//   1) ネット検索（Gemini＋Google検索）で「主な事業・売上の中心」を調べる → 2) その結果だけを根拠に、日本標準産業分類の考え方で選択肢から1つ選ぶ
export async function lookupIndustryPick(companyName, website = "", options = [], { siteText = "", hint = "" } = {}) {
  // 2026-11-12 精度の見直し（田中さん「分からないものが多い」）：
  //   ① 公式サイトの本文・会社の補足（gBizINFOの事業内容など）も材料にする ② ネット検索の結果が薄くても、材料があれば選ぶ
  //   ③ まず「確かに言える業種」を選ばせ、決められなければ「いちばん近い業種」をもう一度選ばせる（不明は本当に材料が無いときだけ）
  const name = String(companyName || "").trim(); if (!name || !options.length) return { industry: "", reason: "", confidence: "" };
  let research = "";
  try {
    research = await geminiGrounded(
      `「${name}」${website ? `（公式サイト：${website}）` : ""}の事業内容を調べてください。主な事業（売上・従業員がいちばん多い事業）、ほかの事業、扱っている商品・サービス、お客さん（会社か個人か）、作っているのか・売っているのか・工事や修理をしているのか、を公式サイトの会社概要・事業紹介や企業情報サイトなどで確かめて、ソースのURLも挙げてください。分からないことは「不明」と書き、推測で作らないでください。`,
      String(siteText || "").slice(0, 6000)
    );
  } catch (e) { console.warn("[業種] 検索に失敗", e.message); }
  const material = [research ? `【ネットで調べた結果】\n${research.slice(0, 5000)}` : "", siteText ? `【公式サイトの本文】\n${String(siteText).slice(0, 3500)}` : "", hint ? `【会社の補足】\n${String(hint).slice(0, 1200)}` : ""].filter(Boolean).join("\n\n");
  const schema = { type: "object", properties: { industry: { type: "string", description: "選択肢の文字列そのまま。決められなければ空文字" }, main_business: { type: "string" }, reason: { type: "string" }, confidence: { type: "string", enum: ["high", "medium", "low"] } }, required: ["industry"] };
  const pick = async (sys, user) => { try { const o = parseJson(await callLLM(sys, user, 500, { schema, provider: "anthropic" })) || {}; const v = String(o.industry || "").trim(); return { industry: options.includes(v) ? v : "", reason: String(o.reason || o.main_business || "").slice(0, 200), confidence: o.confidence || "" }; } catch { return { industry: "", reason: "", confidence: "" }; } };
  const list = options.join("\n");
  // ① 材料から確かに言える業種
  if (material.length >= 40) {
    const r1 = await pick(
      "あなたは日本標準産業分類に詳しい企業調査の係です。与えられた材料を根拠に、その会社の主な事業（売上がいちばん大きい事業）に当てはまる業種を、決められた選択肢の中から1つだけ選びます。いくつも事業がある会社は主な事業で決めます。卸売（ほかの会社に売る）と小売（一般の人に売る）、製造と販売、工事と保守・サービスを取り違えないこと。日本標準産業分類の名前（○○業）の選択肢を優先し、無ければ大まかな分類（メーカー・商社など）から選びます。材料から決められなければ空文字。出力は指定のJSONだけ。",
      `会社名：${name}\nサイト：${website || "（不明）"}\n\n${material}\n\n選択肢（この中の文字列をそのまま1つ）：\n${list}`);
    if (r1.industry) return r1;
  }
  // ② いちばん近い業種（会社名・サイトのドメイン・材料から）。名前に業種が表れていることが多い（〇〇工業・〇〇建設・〇〇保育園・〇〇病院・〇〇商事 など）
  const r2 = await pick(
    "あなたは日本の会社の業種を見立てる係です。材料が少なくても、会社名（〇〇建設＝工事、〇〇工業・〇〇製作所＝製造、〇〇商事・〇〇商会＝卸売、〇〇病院・クリニック＝医療、保育園・こども園＝児童福祉（社会保険・社会福祉・介護事業）、学校法人＝学校教育、社会福祉法人＝社会保険・社会福祉・介護事業、ホテル・旅館＝宿泊業、〇〇運輸・物流＝道路貨物運送業 など）・サイトのドメイン・材料から、選択肢の中でいちばん近いものを1つ選びます。本当に何の会社か手がかりが無いときだけ空文字にします。確かさは confidence に入れます（名前だけで決めたときは low）。出力は指定のJSONだけ。",
    `会社名：${name}\nサイト：${website || "（不明）"}\n\n${material || "（調べた材料なし）"}\n\n選択肢（この中の文字列をそのまま1つ）：\n${list}`);
  return r2.industry ? { ...r2, confidence: r2.confidence || "low" } : r2;
}
