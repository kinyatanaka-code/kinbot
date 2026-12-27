// kinbot（DOC・kincall・kinXs）の AI（Gemini）を、1か月の上限の中におさめる
//   （2026-12-22 田中さん「あまりにもお金かかりすぎている気がする。２００００を超えない設定にしたい」）
//
// 決め：
//   ・月の上限は 20,000円（消費税こみ。画面「AI の使用量」で変えられる）。使った額は、Google の値段表 × トークン数に、消費税と1割の余裕を足した目安で数える
//   ・いきなり全部止まると現場が困るので、段階で節約する
//       1 ふだん … 裏で自動で回る処理は安いモデル。人が待っている処理（商談中の答え・要約・お礼メールなど）は今までのモデル
//       2 7割   … 全部を安いモデルに
//       3 9割   … 裏で自動で回る処理を止める（人が待っている処理だけ動かす）
//       4 上限   … 全部止める（翌月1日に自動で戻る）
//   ・同じ処理が回り続ける事故に気づけるよう、1日で上限の1割を使ったら、その日は 3 にする
//       （2026-12-11〜18 に、立ち上げのやり直しで同じ会社を何千回も調べて、これが12月の費用のいちばん大きな原因だった）
//   ・Google 検索つきは、無料の枠（月5,000回）の手前で止める。Gemini 3 は「検索した回数」で数えられ、1回の頼みで何回も検索することがある
//   ・止めはじめは 2027-01 から。12月はもう上限をこえているので、いま止めると月末まで AI が全部使えなくなるため（節約だけは効かせる）
//   ・SHOBO（MOCHICA）は別の契約のキー・別の上限なので、ここでは数えない
const jst = () => new Date(Date.now() + 9 * 3600000).toISOString();
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d);
const cfg = { limitJpy: num(process.env.GEMINI_MONTHLY_LIMIT_JPY, 20000), from: process.env.GEMINI_CAP_FROM || "2027-01", rate: num(process.env.AI_USD_JPY, 150), tax: 1.1, margin: 1.1,
  searchFree: num(process.env.GEMINI_SEARCH_FREE, 5000), searchMax: num(process.env.GEMINI_SEARCH_MONTHLY, 4500), searchUsd: 0.014, saveModel: process.env.GEMINI_SAVE_MODEL || "gemini-3.5-flash-lite" };

// 1M トークンあたり USD ［入力, 音声の入力, 出力（思考を含む）］。2026-12-22 に Google の値段表で確かめた。3.6 / 3.8 flash は 2027-01-01 から2倍になる
export function geminiPrice(model, day = jst().slice(0, 10)) {
  const m = String(model || ""), y27 = String(day) >= "2027-01-01";
  if (/tts/.test(m)) return [0.5, 0.5, 10];
  if (/embedding/.test(m)) return [0.15, 0.15, 0];
  if (/3\.1-flash-lite/.test(m)) return [0.25, 0.5, 1.5];
  if (/2\.5-flash-lite|2\.0-flash-lite/.test(m)) return [0.1, 0.3, 0.4];
  if (/flash-lite/.test(m)) return [0.3, 0.3, 2.5];
  if (/gemini-3-flash/.test(m)) return [0.5, 1, 3];
  if (/2\.5-flash/.test(m)) return [0.3, 1, 2.5];
  if (/2\.0-flash/.test(m)) return [0.1, 0.7, 0.4];
  if (/2\.5-pro/.test(m)) return [1.25, 1.25, 10];
  if (/pro/.test(m)) return [2, 2, 12];
  return y27 ? [1.5, 1.5, 7.5] : [0.75, 0.75, 3.75];   // 3.x flash・flash-latest
}
const usdOf = (model, day, inText, inAudio, out) => { const p = geminiPrice(model, day); return (inText * p[0] + inAudio * p[1] + out * p[2]) / 1e6; };

let st = { month: "", usd: 0, queries: 0, day: "", dayUsd: 0, blocked: 0, saved: 0 };
function roll() { const n = jst(), m = n.slice(0, 7), d = n.slice(0, 10); if (st.month !== m) st = { month: m, usd: 0, queries: 0, day: d, dayUsd: 0, blocked: 0, saved: 0 }; if (st.day !== d) { st.day = d; st.dayUsd = 0; } }
// 起動したとき：今月の分を DB の行（ai_usage）から戻す
export function docCapLoad(rows) {
  roll();
  for (const r of rows || []) {
    if (!String(r.day).startsWith(st.month) || /^SHOBO:/.test(String(r.feature || "")) || /anthropic|^groq/.test(String(r.model || ""))) continue;
    const u = usdOf(r.model, r.day, Number(r.in_text) + Number(r.in_other), Number(r.in_audio), Number(r.out_tokens) + Number(r.thoughts));
    st.usd += u; st.queries += Number(r.search) || 0; if (r.day === st.day) st.dayUsd += u;
  }
}
export function docCapSetLimit(v) { const n = Math.round(Number(v)); if (n >= 1000 && n <= 1000000) cfg.limitJpy = n; return cfg.limitJpy; }
export function docCapAdd(model, { inText = 0, inAudio = 0, out = 0, queries = 0 }) { roll(); const u = usdOf(model, st.day, inText, inAudio, out); st.usd += u; st.dayUsd += u; st.queries += queries; }
const yen = (usd) => usd * cfg.rate * cfg.tax * cfg.margin;
export function docCapStatus() {
  roll(); const searchJpy = yen(Math.max(0, st.queries - cfg.searchFree) * cfg.searchUsd); const spent = yen(st.usd) + searchJpy, r = spent / cfg.limitJpy; const on = st.month >= cfg.from;
  const dayOver = yen(st.dayUsd) >= cfg.limitJpy * 0.1;
  const stage = !on ? 1 : r >= 1 ? 4 : r >= 0.9 || dayOver ? 3 : r >= 0.7 ? 2 : 1;
  return { on, from: cfg.from, month: st.month, limitJpy: cfg.limitJpy, spentJpy: Math.round(spent), dayJpy: Math.round(yen(st.dayUsd)), dayOver, stage, queries: st.queries, searchMax: cfg.searchMax, searchStopped: st.queries >= cfg.searchMax, blocked: st.blocked, saved: st.saved, saveModel: cfg.saveModel };
}
// 裏で自動で回る処理（人が画面の前で待っていないもの・件数の多い読み取り）
const BG = /^(kxAutoTasksFor|kcReviveRun|kinxsReadNextAction|kxProdBackfill|kxVoicesFromMeetings|kxVoiceClassify|kinxsHomeInboxRead|kinxsMakeSummary|kxHiringMake|classifyMeetingKind|extractFeatureCTags|generateFeatureCInsights|extractQaPairs|splitPhases|extractLostSignals|enrichCompany|enrichCompanyAttributes|lookup\w+|kbGuess\w+|pick|summarizeCallRecording|guessCall\w+|mcCoFromTranscript|judgeThanksType|embedBatch|indexKnowledge)$/;
export const isBackground = (feature) => BG.test(String(feature || "").replace(/^\w+\./, ""));
// 考える量（思考）をへらす（2026-12-27 田中さん「節約できるところは節約したい」）
//   gemini-3.6-flash などは、何も指定しないと「中くらい」考えてから答え、その分も出力の値段（いちばん高い）で請求される。
//   文字起こしから項目を抜き出して JSON で返す処理に長い思考は要らないので、いちばん少なくする（2.5 flash では前から止めていた）。
//   要約・深い分析・カスタムの分析は、中身の良し悪しに効くので「少し」だけ残す。最初から指定がある処理・検索つき・文章の返事（チャットなど）は触らない
const THINK_LOW = /^(analyzeMeeting|analyzeDeep|runCustomAnalysis|freeAnalyze|buildBrief|analyze(Tendency|Set|WinLoss|WinPatterns))$/;
const _noThink = new Set();   // この指定を受け付けなかったモデル（次からは付けない）
export const docThinkRefused = (model) => { _noThink.add(String(model)); };
export function docThinkBody({ feature, model, search }, body) {
  const m = String(model || ""); if (search || typeof body !== "string" || !/^gemini-(3\.[5-9]|flash-latest)/.test(m) || /lite|tts|image|pro/i.test(m) || _noThink.has(m)) return null;
  let b; try { b = JSON.parse(body); } catch { return null; }
  const gc = b.generationConfig; if (!gc || gc.thinkingConfig || !/json/i.test(String(gc.responseMimeType || ""))) return null;
  //   3.8 は「いちばん少ない（minimal）」が無いので low
  const low = THINK_LOW.test(String(feature || "")) || !/^gemini-3\.[56]-flash/.test(m);
  return JSON.stringify({ ...b, generationConfig: { ...gc, thinkingConfig: { thinkingLevel: low ? "low" : "minimal" } } });
}
const stop = (msg) => { st.blocked++; return { blocked: new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: msg } }), { status: 429, headers: { "content-type": "application/json" } }) }; };
// 送る前に見る。止めるなら { blocked }、安いモデルで送るなら { model }、そのままなら {}
export function docCapPlan({ feature, model, search }) {
  const s = docCapStatus(), yenL = s.limitJpy.toLocaleString();
  if (s.stage >= 4) return stop(`kinbot の AI は、今月の上限（${yenL}円）に達したため止めています。翌月1日に自動で戻ります。急ぎのときは管理者が「AI の使用量」の画面で上限を上げてください。`);
  if (s.stage >= 3 && isBackground(feature)) return stop(`kinbot の AI は、${s.dayOver && s.spentJpy < s.limitJpy * 0.9 ? "今日の使いすぎを防ぐため" : `今月の上限（${yenL}円）が近いため`}、自動の読み取りを止めています。`);
  if (search && s.searchStopped) return stop(`kinbot の AI は、Google 検索つきの調べものが今月の無料の枠に達したので、来月まで検索しません。`);
  if (/tts|embedding|image|lite/i.test(model || "")) return {};
  if (s.stage >= 2 || isBackground(feature)) { st.saved++; return { model: cfg.saveModel }; }
  return {};
}
