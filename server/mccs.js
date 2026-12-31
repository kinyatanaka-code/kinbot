// SHOBO の CS管理（2026-12-10 福井さん「kinXs の機能で MOCHICA に使えるものはすべて持ってきたい」「第1段階を中心に実装」）
//   kinXs（DOC の CS 管理）と同じ考え方を、MOCHICA のお客様（顧客リストの会社）に当てたもの。kinXs の本体は直さず、ここに作り直している。
//   第1段階：ホーム・顧客一覧・会社の詳細・タスク・活動記録・フェーズ別・要望/問い合わせ・CSV の取り込み。
//   会社の一覧は顧客リスト（server/mccust.js。SF の取引先＋取り込んだ CSV）をそのまま使い、SF を読む回数は増やさない。
//   CS が手で入れるもの（担当・フェーズ・確度・次回アクション・メモ・タスク・要望）だけを、新しい表 mc_cs_… に持つ。
//   手で入れた内容は自動の処理で書きかえない（取り込みも、選ばないかぎり空欄を埋めるだけ）。消す操作は作らず、「完了」「取り消し」の印で残す。
//   AI を使うのは「議事録から要望を拾う」だけ。押したときにだけ動き、SHOBO 用の Gemini（月の上限つき・gemini_failover.js）で呼ぶ。
//   既定では止めてある（MCCS_VOICE_AI=1 で動く）。AI を呼ぶ回数が増えるので、動かす前に田中さんの許可をもらう決まり。
import { dbPool, normCompanyKey, listMembers, memberRolesFor, mcMiitelGet } from "./db.js";
import { custData, custId15, likeWords, custCsvAccounts, custVer } from "./mccust.js";
import { registerMcCsCall, telText } from "./mccscall.js";
import { registerMcCsPeople, LEFT_REASONS } from "./mccspeople.js";
import { registerMcCsDeliver } from "./mccsdeliver.js";
import { registerMcCsPlus } from "./mccsplus.js";
import { registerMcCsSfFix } from "./mccssffix.js";
import { registerMcCsFace } from "./mccsface.js";
import { registerMcCsMail } from "./mccsmail.js";
import { SHEET_ID, SHEET_NAME, SHEET_RANGE, TRUTH_COLS, sheetParse, sheetMatch, sheetPatch, manualEdits, lostIndex, lostBefore } from "./mccssheet.js";
import { readSheet } from "./google.js";

export const PHASES_DEFAULT = ["導入準備", "初期設定", "運用開始", "定着", "更新前"];
export const RANKS = ["S", "A", "B", "C"];
export const VOICE_KINDS = ["要望", "問い合わせ"];
// 契約更新の段階（2026-12-14 福井さん。いまの更新管理の流れをそのまま）。順番に意味があるので並べかえない
export const RENEW_STAGES = ["未アプローチ", "アプローチ中", "日程調整メール", "日程調整済み", "見積もり送付依頼", "見積もり送付済み", "サーカス未回収", "サーカス回収"];
export const RENEW_AHEAD = 3;   // 有料終了月の何か月前から更新管理に出すか（福井さん「3か月前」）
// CS管理シート「ユーザー更新進捗一覧」と同じ選択肢（2026-12-14 福井さん「今のシートとほとんど変わらない使用感で」）。シートの入力規則をそのまま写した
export const RN_PLANS = ["スタンダード", "ミドルプラン", "ミニマムプラン", "データ利用プラン"];
export const RN_KAKUDO = ["-", "〇", "△", "✕"];
export const RN_JOUKYOU = ["稟議OK", "企画決定者OK", "担当者合意", "ー", "懸念点あり"];
export const RN_WF = ["不要", "済み"];
export const RN_LOST = ["母集団不足", "採用手法が合致しない", "工数懸念", "機能不足", "OB接触で効果不明", "効果が想定できない", "担当者変更", "ニーズ乖離", "競合負け", "先方都合",
  "リプレイス（sonar）", "リプレイス（HERP Hire）", "リプレイス（HRMOS）", "リプレイス（スキマ時間系サービス）", "リプレイス（NEXT）", "リプレイス（i-web）", "リプレイス（らくるーと）", "リプレイス（AOL）",
  "リプレイス（LINE WORKS）", "リプレイス（LINE公式）", "リプレイス（その他）", "リプレイス（かんりくん）", "リプレイス（キャリタスContact）", "リプレイス（ジョブカン）", "採用縮小・ストップ"];
export const RN_WON = ["コミュニケーション・管理ともに未活用（レベル1）", "コミュニケーションのみ活用（レベル2）", "（リッチメッセージ、選考機能、自動アクション）の機能を1つ使っている（レベル3）",
  "（リッチメッセージ、選考機能、自動アクション）の機能を2つ使っている（レベル4）", "（リッチメッセージ、選考機能、自動アクション）の機能を3つ使っている（レベル5）"];
// 年間の売上（シートの「年間受注粗利」の式と同じ値・同じ順で当てる。「ライト」だけのときは最後の行）
export function planPrice(name) {
  const n = String(name || "");
  const T = [[/スタンダード/, 720000], [/ライトプラン500/, 360000], [/ライトプラン700/, 480000], [/ライトプラン900/, 600000], [/ライト$/, 240000], [/ミニマム/, 360000], [/ミドル/, 540000], [/データ/, 60000]];
  for (const [re, v] of T) if (re.test(n)) return v;
  return 0;
}
// 年間受注粗利＝年間の売上×（1−内部取引率）。目標は更新前のプラン、着地は更新後のプラン（空なら更新前）で計算する（シートと同じ）
export const rnGross = (plan, rate) => Math.round(planPrice(plan) * (rate == null || rate === "" ? 1 : 1 - Number(rate)));
const IMP_MAX = 5000;          // 1回に取り込める行
const VOICE_PER_PRESS = 2;     // 1回押して読む議事録の数（AI を呼ぶ回数をおさえる）
const aiVoiceOn = () => process.env.MCCS_VOICE_AI === "1";
const aiVoiceDaily = () => Math.max(0, Math.min(200, parseInt(process.env.MCCS_VOICE_AI_DAILY || "20", 10) || 0));   // 1日に AI が読む議事録の上限

const DDL = [
  `CREATE TABLE IF NOT EXISTS mc_cs_accounts (aid TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', cs_owner TEXT NOT NULL DEFAULT '', phase TEXT NOT NULL DEFAULT '',
     rank TEXT NOT NULL DEFAULT '', next_action TEXT NOT NULL DEFAULT '', next_due DATE, memo TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS mc_cs_tasks (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, title TEXT NOT NULL, due DATE, assignee TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
     created_by TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_by TEXT NOT NULL DEFAULT '', done_at TIMESTAMPTZ)`,
  `CREATE INDEX IF NOT EXISTS mc_cs_tasks_open ON mc_cs_tasks (status, aid)`,
  `CREATE TABLE IF NOT EXISTS mc_cs_history (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), by_user TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'memo', body TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS mc_cs_history_aid ON mc_cs_history (aid, id DESC)`,
  `CREATE TABLE IF NOT EXISTS mc_cs_voices (id BIGSERIAL PRIMARY KEY, aid TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '要望', title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'open', manual BOOLEAN NOT NULL DEFAULT true, src_id TEXT NOT NULL DEFAULT '', src_title TEXT NOT NULL DEFAULT '', src_at TIMESTAMPTZ, ukey TEXT UNIQUE,
     created_by TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_by TEXT NOT NULL DEFAULT '', done_at TIMESTAMPTZ)`,
  `CREATE INDEX IF NOT EXISTS mc_cs_voices_open ON mc_cs_voices (status, aid)`,
  `CREATE TABLE IF NOT EXISTS mc_cs_voice_scans (meeting_id TEXT PRIMARY KEY, aid TEXT NOT NULL, n INT NOT NULL DEFAULT 0, at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS mc_cs_conf (key TEXT PRIMARY KEY, val JSONB, updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  // 更新の段階は「会社×更新月（CSV の有料終了月）」で持つ。CSV を取り込み直して終了月が来年に進めば、新しい更新は未アプローチから始まり、前の年の記録は残る
  // CS管理シートの更新月（会社 → YYYY-MM）。SF の更新の商談の日付がずれている・無い会社も、シートの月で正しく出すため（2026-12-15 福井さん）
  `CREATE TABLE IF NOT EXISTS mc_cs_endfix (aid TEXT PRIMARY KEY, ym TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', src TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS mc_cs_renew (aid TEXT NOT NULL, cycle TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (aid, cycle))`,
  // シートの手入力の列（プラン_更新後・内部取引率・確度・状況・Sarcus回収・計上・WF進捗・サーカスNo.・他社検討状況・受失注項目・メモ）
  `ALTER TABLE mc_cs_renew ADD COLUMN IF NOT EXISTS plan_after TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS rate NUMERIC, ADD COLUMN IF NOT EXISTS kakudo TEXT NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS joukyou TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS sarcus BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS keijo BOOLEAN NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS wf TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS sarcus_no TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS rival TEXT NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS result TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS memo TEXT NOT NULL DEFAULT ''`,
  // 更新進捗シートから取り込んだ「会社×更新月」（2026-12-15 福井さん「今期の分をこのシートをもとにすべて埋めて」）。
  //   今期の更新管理に出す会社の元。顧客リストに無い会社（in_list=false）も、ここにある名前・プランで出す。中身の列は mc_cs_renew に入る
  `CREATE TABLE IF NOT EXISTS mc_cs_sheet (aid TEXT NOT NULL, cycle TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', coid TEXT NOT NULL DEFAULT '', plan_before TEXT NOT NULL DEFAULT '',
     in_list BOOLEAN NOT NULL DEFAULT false, src TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (aid, cycle))`,
  // シートの取り込み1回ごとの控え（2026-12-25 オーナー「変わる前の値を控えて戻せるように」）。
  //   items＝[{ aid, cycle, prev（書く前の mc_cs_renew の値。行が無ければ null）, wrote（書いた値）, sheetPrev（書く前の mc_cs_sheet の行。無ければ null） }]
  `CREATE TABLE IF NOT EXISTS mc_cs_sheet_runs (id TEXT PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), by_user TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT '',
     sheet_id TEXT NOT NULL DEFAULT '', n INT NOT NULL DEFAULT 0, items JSONB NOT NULL DEFAULT '[]', undone_at TIMESTAMPTZ, undone_by TEXT NOT NULL DEFAULT '')`,
];

// ---- 文字のそろえ方（画面から届いたものは、長さと制御文字をそろえてから DB に入れる）----
const line = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const para = (v, n) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, n);
const ymd = (v) => { const s = String(v ?? "").trim().slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : ""; };
const yieldNow = () => new Promise((r) => setImmediate(r));   // ほかの人の頼みを先に通すため、ひと区切りごとに手を放す

// 会社の鍵：SF の取引先は ID の頭15文字。CSV にだけある会社は顧客リストの鍵（会社名キー）に n: を付ける
export const aidOk = (v) => /^(001[0-9A-Za-z]{12}|n:[^\u0000-\u001f]{1,80})$/.test(String(v || ""));
export const aidOf = (r) => (r && r.id ? custId15(r.id) : r && r.key ? ("n:" + String(r.key)).slice(0, 82) : "");

// 顧客リストの行に、CS が入れたもの（担当・フェーズ・確度・次回アクション）と、未完了のタスク・未対応の要望の数を重ねる
//   live＝いまのお客様。顧客リスト（取り込んだ CSV＋手で足した−手で外した）があれば、その会社だけ（2026-12-10 福井さん「この CSV の企業が正しい顧客リスト」）。
//   無いときは、SF で有効な会社。解約した会社も行は返し、画面で絞る
//   2026-12-14 福井さん「ユーザー CSV の企業を正しいユーザーとして、それ以外の企業は入れないで」：顧客リストがあるときは、CSV に無い会社の行は返さない。
//   renew＝「会社|更新月」→ 更新の段階、users＝会社 → CSV のアカウントの数
export function csMerge(custRows, accts = new Map(), taskN = new Map(), voiceN = new Map(), hasList = false, renew = new Map(), users = new Map()) {
  const out = [];
  for (const r of custRows || []) {
    if (hasList && !r.inCsv) continue;
    const aid = aidOf(r); if (!aid) continue;
    const a = accts.get(aid) || {};
    const c = r.csvRow || {};
    const end = rowEnd(r);
    const rn = end ? renew.get(aid + "|" + end) : null;
    out.push({ aid, id: r.id || "", name: r.name || "", sfOwner: r.owner || "", industry: r.industry || "", emp: r.emp ?? null, pref: r.pref || "", phone: r.phone || "", web: r.web || "",
      since: r.since || "", renew: r.renew || "", renewStage: r.renewStage || "", won: r.won || "", wonType: r.wonType || "", state: r.state || "", live: hasList ? !!r.inCsv : !!(r.active || r.inCsv),
      owner: a.cs_owner || "", phase: a.phase || "", rank: a.rank || "", next: a.next_action || "", due: a.next_due || "", memo: a.memo || "",
      tasks: taskN.get(aid) || 0, voices: voiceN.get(aid) || 0,
      plan: c.plan || "", start: c.start || "", end, rnStage: (rn && rn.stage) || "", rnBy: (rn && rn.updated_by) || "", rnAt: (rn && rn.updated_at) || null, users: users.get(aid) || 0,
      mcid: c.mcid || "", made: c.since || "", rn: rnOut(rn, end ? renew.get(aid + "|*rate") : null, end) });
  }
  return out;
}

// 更新進捗シートの「会社×更新月」を、更新管理の行に重ねる（2026-12-15 福井さん）
//   ・会社のいまの更新月と同じ月の行：その行に sheet の印を付け、プラン_更新前はシートの値にする（目標の粗利をシートと合わせるため）
//   ・ちがう月の行（今期にもう更新を済ませて有料終了月が進んだ会社・顧客リストに無い会社）：その月の行を別に作って返す（rnExtra）。
//     rnExtra は更新管理の表にだけ出す（live=false にして、顧客一覧・ホームの数には入れない）
//   ・どの行にも lostPrev（前の更新で確度✕だった月）を付ける。画面は lostPrev のある行を来期の表に出さない
export function sheetOverlay(rows, sheetRows, rnM, lost) {
  const byAid = new Map(rows.map((r) => [r.aid, r]));
  const sk = new Map((sheetRows || []).map((s) => [s.aid + "|" + s.cycle, s]));
  for (const r of rows) {
    const s = r.end ? sk.get(r.aid + "|" + r.end) : null;
    if (s) { r.sheet = true; if (s.plan_before) r.plan = s.plan_before; }
    r.lostPrev = lostBefore(lost, r.aid, r.end);
  }
  const extra = [];
  for (const s of sheetRows || []) {
    const base = byAid.get(s.aid);
    if (base && base.end === s.cycle) continue;
    const rn = rnM.get(s.aid + "|" + s.cycle);
    extra.push({ ...(base || { aid: s.aid, id: "", name: s.name, owner: "", users: 0, made: "", mcid: "", tasks: 0, voices: 0 }),
      live: false, sheet: true, off: !base, end: s.cycle, plan: s.plan_before || (base && base.plan) || "", mcid: (base && base.mcid) || s.coid || "",
      rnStage: (rn && rn.stage) || "", rnBy: (rn && rn.updated_by) || "", rnAt: (rn && rn.updated_at) || null, rn: rnOut(rn, rnM.get(s.aid + "|*rate"), s.cycle),
      lostPrev: lostBefore(lost, s.aid, s.cycle) });
  }
  return extra;
}

const YM = /^\d{4}-\d{2}$/;
// 会社の有料終了月。CSV が無いとき（SF で有効な会社を出しているとき）は、SF の次の更新（更新の商談の完了予定日）の「前の月」を使う。
//   SF の完了予定日は新しい契約の始まる日（＝CS管理シートの「計上月」）なので、月をそのまま使うと更新月が1か月後ろにずれる
//   （2026-12-15 福井さん「更新月がひと月づつずれている」。シートと46社比べて42社がちょうど1か月後ろだった）
//   CS管理シートの更新月が入っている会社は、シートの月を正とする（SF の日付は閉じ忘れ・入れ違いがあるので）。
//   年は SF の次の更新に合わせ（シートは今期の分なので、次の更新の年とは限らない）、SF の更新が無い・過ぎているときはシートの年月そのまま
export const rowEnd = (r) => {
  const c = (r && r.csvRow) || {};
  if (YM.test(c.end || "")) return c.end;
  if (c.mcid) return "";
  const sf = r && r.renew ? prevMon(String(r.renew).slice(0, 7)) : "";
  const fix = END_FIX.get(aidOf(r));
  if (!fix) return sf;
  return fitEnd(fix, String(r.renew || "").slice(0, 10) >= todayJst() ? sf : "");
};
export function prevMon(ym) { if (!YM.test(ym || "")) return ""; const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; }
const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const ymN = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
// シートの月を、SF から出した更新月にいちばん近い年に置く（SF が無ければシートの年月そのまま）
export function fitEnd(sheet, sf) {
  if (!YM.test(sheet || "")) return sf || "";
  if (!YM.test(sf || "")) return sheet;
  const mm = sheet.slice(5), y = Number(sf.slice(0, 4)), s = ymN(sf);
  return [y - 1, y, y + 1].map((yy) => `${yy}-${mm}`).sort((a, b) => Math.abs(ymN(a) - s) - Math.abs(ymN(b) - s) || (a < b ? 1 : -1))[0];
}
// 会社 → シートの更新月。表は小さい（数百社）ので、1分ごとに読み直してここに置く
const END_FIX = new Map();
export function setEndFix(rows) { END_FIX.clear(); for (const x of rows || []) if (x && x.aid && YM.test(x.ym || "")) END_FIX.set(x.aid, x.ym); }

// 期は3月はじまり（画面の fyOf と同じ。シートの「FY27」＝2026年3月〜2027年2月）
export const fyOfYm = (ym) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return m >= 3 ? y : y - 1; };
// 来期以降（今の期の次の期から先）の更新か
export const isNextTerm = (cycle, today = todayJst()) => YM.test(cycle || "") && fyOfYm(cycle) > fyOfYm(today.slice(0, 7));
// 来期以降の更新は、確度が空なら △ とみなす（2026-12-16 福井さん「来期以降の企業はすべて確度△をデフォルトに」）。
//   DB には書かない（空のまま）。手で「-」など別の値を選んだ行は、その値を出す。kakudoDef は「既定の △」の印
export const KAKUDO_NEXT = "△";
// 更新の手入力の列を画面の形にする。内部取引率がまだ無ければ、前の更新で入れた率を「前回」として出す（同じ会社で毎年同じことが多いので、打ち直さなくてよいように）
//   cycle（更新月）を渡したときだけ、来期以降の確度の既定を当てる
export function rnOut(rn, prevRate, cycle) {
  const r = rn || {};
  const rate = r.rate == null ? null : Number(r.rate);
  const kakudoDef = !r.kakudo && !!cycle && isNextTerm(cycle);
  return { planAfter: r.plan_after || "", rate, ratePrev: rate == null && prevRate != null ? Number(prevRate) : null, kakudo: kakudoDef ? KAKUDO_NEXT : r.kakudo || "", kakudoDef, joukyou: r.joukyou || "",
    sarcus: !!r.sarcus, keijo: !!r.keijo, wf: r.wf || "", sarcusNo: r.sarcus_no || "", rival: r.rival || "", result: r.result || "", memo: r.memo || "" };
}
// 「会社|更新月」→ 更新の行。あわせて「会社|*rate」に、いちばん新しい更新で入れた内部取引率を入れる（rnOut の前回）
export function renewMap(rows) {
  const m = new Map();
  for (const r of rows || []) {
    m.set(r.aid + "|" + r.cycle, r);
    if (r.rate != null) { const k = r.aid + "|*rate", cur = m.get(r.aid + "|*rateAt"); if (!cur || r.cycle > cur) { m.set(k, r.rate); m.set(r.aid + "|*rateAt", r.cycle); } }
  }
  return m;
}
// 画面から届いた更新の直しを、決まった形にそろえる。知らない項目は捨て、選択肢にない値は断る
const RN_FIELDS = { stage: "進捗", planAfter: "プラン_更新後", rate: "内部取引率", kakudo: "確度", joukyou: "状況", sarcus: "Sarcus回収", keijo: "計上", wf: "WF進捗", sarcusNo: "サーカスNo.", rival: "他社検討状況", result: "受失注項目", memo: "メモ" };
const RN_COL = { stage: "stage", planAfter: "plan_after", rate: "rate", kakudo: "kakudo", joukyou: "joukyou", sarcus: "sarcus", keijo: "keijo", wf: "wf", sarcusNo: "sarcus_no", rival: "rival", result: "result", memo: "memo" };
export function rnPatch(b) {
  const p = {}; b = b || {};
  const pick = (k, list, label) => { if (b[k] === undefined) return null; const v = line(b[k], 120); if (v && !list.includes(v)) return `${label}は一覧から選んでください。`; p[k] = v; return null; };
  const err = pick("stage", RENEW_STAGES, "進捗") || pick("planAfter", RN_PLANS, "プラン_更新後") || pick("kakudo", RN_KAKUDO, "確度") || pick("joukyou", RN_JOUKYOU, "状況")
    || pick("wf", RN_WF, "WF進捗") || pick("result", [...RN_LOST, ...RN_WON], "受失注項目");
  if (err) return { error: err };
  if (p.stage === "") return { error: "進捗は一覧から選んでください。" };
  if (b.rate !== undefined) {
    const t = String(b.rate ?? "").normalize("NFKC").trim().replace(/%$/, "");
    if (t === "") p.rate = null;
    else { let n = Number(t); if (!Number.isFinite(n)) return { error: "内部取引率は 0.3 や 30% のように入れてください。" }; if (n > 1) n = n / 100; if (n < 0 || n > 1) return { error: "内部取引率は 0〜1（0%〜100%）で入れてください。" }; p.rate = Math.round(n * 1000) / 1000; }
  }
  for (const k of ["sarcus", "keijo"]) if (b[k] !== undefined) p[k] = b[k] === true || b[k] === "true" || b[k] === 1;
  if (b.sarcusNo !== undefined) { const v = line(b.sarcusNo, 300); if (v && !/^(https?:\/\/[^\s<>"]+|[\w-]{1,40})$/.test(v)) return { error: "サーカスNo. は番号か、サーカスの画面の URL を入れてください。" }; p.sarcusNo = v; }
  if (b.rival !== undefined) p.rival = line(b.rival, 200);
  if (b.memo !== undefined) p.memo = para(b.memo, 2000);
  // Sarcus回収と進捗の最後の段はつながっている：回収にチェック→進捗も「サーカス回収」、進捗を「サーカス回収」に→回収にもチェック
  if (p.sarcus === true && p.stage === undefined) p.stage = RENEW_STAGES[RENEW_STAGES.length - 1];
  if (p.stage === RENEW_STAGES[RENEW_STAGES.length - 1] && p.sarcus === undefined) p.sarcus = true;
  return { p };
}

// CSV のアカウント（1行＝1アカウント）を、顧客リストの会社（aid）に当てる。当て方は顧客リストの重ね方と同じ（SF の取引先ID → 会社名キー）
export function acctIndex(custRows, accounts) {
  const byKey = new Map();
  for (const r of custRows || []) {
    if (!r.inCsv) continue;
    const aid = aidOf(r); if (!aid) continue;
    const v = { aid, name: r.name || "" };
    const c = r.csvRow || {};
    for (const k of [c.sfid, r.id ? custId15(r.id) : "", normCompanyKey(c.name || ""), normCompanyKey(r.name || "")]) if (k && !byKey.has(k)) byKey.set(k, v);
  }
  const rows = [], count = new Map();
  for (const a of accounts || []) {
    const hit = (a.sfid && byKey.get(a.sfid)) || byKey.get(normCompanyKey(a.name || "")) || null;
    if (!hit) continue;
    count.set(hit.aid, (count.get(hit.aid) || 0) + 1);
    rows.push({ aid: hit.aid, company: hit.name, corp: a.name || "", mcid: a.mcid || "", coid: a.coid || "", account: a.account || "", plan: a.plan || "", pay: a.pay || "",
      start: a.start || "", end: a.end || "", since: a.since || "", status: a.status || "" });
  }
  return { rows, count };
}

// 会社の項目の直し。知らない項目は捨て、決まった形にそろえる
const ACCT_LABEL = { cs_owner: "担当", phase: "フェーズ", rank: "確度", next_action: "次回アクション", next_due: "期限", memo: "メモ" };
export function cleanPatch(b) {
  const p = {}; b = b || {};
  if (b.owner !== undefined) p.cs_owner = line(b.owner, 60);
  if (b.phase !== undefined) p.phase = line(b.phase, 30);
  if (b.rank !== undefined) { const r = line(b.rank, 2).normalize("NFKC").toUpperCase(); if (r && !RANKS.includes(r)) return { error: "確度は S・A・B・C のどれかにしてください。" }; p.rank = r; }
  if (b.next !== undefined) p.next_action = line(b.next, 200);
  if (b.due !== undefined) { const d = b.due ? ymd(b.due) : ""; if (b.due && !d) return { error: "期限の日付を読めませんでした。カレンダーから選び直してください。" }; p.next_due = d || null; }
  if (b.memo !== undefined) p.memo = para(b.memo, 2000);
  return { p };
}
export function cleanPhases(v) {
  const list = (Array.isArray(v) ? v : String(v || "").split(/[、,，\n]/)).map((x) => line(x, 30)).filter(Boolean);
  return [...new Set(list)].slice(0, 10);
}

// ---- CSV の取り込み（CS がいま使っている管理シートを、CSV にして入れる）----
//   見出しの名前で列を当てる。会社は SF の取引先 ID → 会社名の順で、顧客リストの会社に当てる（当たらない行は入れずに、画面に出す）
const IMP_COLS = [
  ["sfid", /取引先\s*id|アカウント\s*id|account\s*id|sf\s*id|salesforce\s*id/i],
  ["name", /会社名|企業名|取引先名|顧客名|法人名|社名|^会社$|^企業$|^取引先$|company|account\s*name/i],
  // 「次回アクション日」は期限。「次回アクション」より先に見る
  ["due", /期限|期日|次回.*日|アクション日|^due$/i],
  ["next", /次回アクション|ネクスト|next\s*action|次にやること|^次回$/i],
  // 「担当者」は先方の人のことが多いので当てない（CS の担当とはっきり分かる名前だけ）
  ["owner", /cs\s*担当|担当\s*cs|^担当$|フォロー担当|サクセス担当/i],
  ["phase", /フェーズ|段階|^phase$/i],
  ["rank", /確度|ランク|^rank$/i],
  ["memo", /メモ|備考|^note/i],
];
function impDate(v) {
  const s = line(v, 40).normalize("NFKC"); if (!s) return "";
  const m = s.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  if (m) return ymd(`${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`);
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 864e5).toISOString().slice(0, 10);   // Excel の通し番号
  return "";
}
export function impMap(head) {
  const map = {};
  (head || []).forEach((h, i) => {
    const t = line(h, 60).normalize("NFKC"); if (!t) return;
    for (const [k, re] of IMP_COLS) { if (re.test(t)) { if (map[k] == null) map[k] = i; break; } }
  });
  return map;
}
export function impRows(head, rows) {
  const map = impMap(head);
  if (map.name == null && map.sfid == null) return { map, rows: [], error: "会社名の列が見つかりません。1行目（見出し）に「会社名」「企業名」「取引先名」のどれかを入れてください。" };
  if (!["owner", "phase", "rank", "next", "due", "memo"].some((k) => map[k] != null)) return { map, rows: [], error: "取り込める列がありません。見出しに「担当」「フェーズ」「確度」「次回アクション」「期限」「メモ」のどれかを入れてください。" };
  const out = [];
  for (const r of rows || []) {
    if (!Array.isArray(r)) continue;
    const g = (k, n) => (map[k] == null ? "" : line(r[map[k]], n));
    const sf = g("sfid", 18), name = g("name", 200);
    const sfid = /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(sf) ? sf.slice(0, 15) : "";
    if (!name && !sfid) continue;
    const rank = g("rank", 4).normalize("NFKC").toUpperCase().slice(0, 1);
    out.push({ sfid, name, cs_owner: g("owner", 60), phase: g("phase", 30), rank: RANKS.includes(rank) ? rank : "", next_action: g("next", 200), next_due: impDate(g("due", 40)),
      memo: map.memo == null ? "" : para(r[map.memo], 2000) });
    if (out.length >= IMP_MAX) break;
  }
  return { map, rows: out };
}
// 取り込む行を、顧客リストの会社に当てる。同じ会社が2行あれば上の行を使う
//   会社名キーを全社ぶん作るので、2万社だと続けて100ms以上かかる。2000社ごとに手を放して、ほかの人の頼みを先に通す
export async function impPlan(parsed, custRows) {
  const byId = new Map(), byName = new Map(); let i = 0;
  for (const r of custRows || []) {
    if (++i % 2000 === 0) await yieldNow();
    const aid = aidOf(r); if (!aid) continue;
    const v = { aid, name: r.name || "" };
    if (r.id) byId.set(custId15(r.id), v);
    const k = normCompanyKey(r.name || ""); if (k && !byName.has(k)) byName.set(k, v);
  }
  const hit = [], miss = [], seen = new Set(); let dup = 0;
  for (const c of parsed) {
    const k = normCompanyKey(c.name || "");
    const t = (c.sfid && byId.get(c.sfid)) || (k && byName.get(k)) || null;
    if (!t) { miss.push(c.name || c.sfid); continue; }
    if (seen.has(t.aid)) { dup++; continue; } seen.add(t.aid);
    hit.push({ ...c, aid: t.aid, name: t.name });
  }
  return { hit, miss, dup };
}

// ---- 議事録の文字（MiiTel から届いた形がいくつかあるので、中をたどって文だけ取り出す）----
export function meetingText(payload) {
  const p = payload || {}; const v = p.video || p.meeting || p.data || p;
  let minutes = String(v.minutes || (typeof v.summary === "string" ? v.summary : "") || "").trim();
  if (!minutes && p.mt_summary != null) {
    const parts = [];
    const walk = (o, d) => {
      if (d > 6 || o == null) return;
      if (typeof o === "string") { if (o.trim()) parts.push(o.trim()); return; }
      if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
      if (typeof o === "object") { const h = o.title || o.heading || o.name; const c = o.content || o.text || o.body || o.summary;
        if (h || c) { parts.push([h, c].filter((x) => typeof x === "string" && x.trim()).join("\n")); return; } Object.values(o).forEach((x) => walk(x, d + 1)); }
    };
    walk(p.mt_summary, 0); minutes = parts.join("\n\n");
  }
  const out = [];
  const walkT = (o, d) => {
    if (d > 6 || o == null) return;
    if (Array.isArray(o)) { for (const x of o) { if (x && typeof x === "object") { const t = x.text || x.phrase || x.content || x.sentence;
      const sp = x.speaker_name || (x.speaker && (x.speaker.name || x.speaker)) || x.name || ""; if (t) out.push(`${typeof sp === "string" && sp ? sp + "：" : ""}${t}`); else walkT(x, d + 1); } } return; }
    if (typeof o === "object") for (const x of Object.values(o)) walkT(x, d + 1);
  };
  walkT(p.mt_phrases || (p.video && p.video.transcript) || [], 0);
  return { minutes, transcript: out.join("\n") };
}
// 会議の題名が、その会社のものか。会社名が題名に「ひとかたまり」で入っているときだけ当たりにする
//   （含むだけで当てると「あおば工業」が「あおば工業所」の会議にも当たり、別の会社の話を AI に読ませてしまう）。
//   前後が文字（漢字・かな・英数字）で続いていたら別の名前とみなす。後ろの「様」「さま」「御中」は続きに数えない
export const HOJIN = /株式会社|（株）|\(株\)|㈱|有限会社|（有）|\(有\)|合同会社|合資会社|一般社団法人|公益社団法人|一般財団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人|学校法人/g;
export const WORD_CH = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}A-Za-z0-9ー]/u;
export function titleHasCompany(title, name) {
  const t = String(title || "").normalize("NFKC").replace(HOJIN, " ");
  for (const w of likeWords(name).map((x) => x.normalize("NFKC"))) {
    for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) {
      const prev = t[i - 1] || "", rest = t.slice(i + w.length).replace(/^(様|さま|御中)/, " ");
      if (!WORD_CH.test(prev) && !WORD_CH.test(rest[0] || "")) return true;
    }
  }
  return false;
}
// AI の返事から、要望・問い合わせだけを決まった形で取り出す（長さをそろえ、形がちがうものは捨てる）
export function voiceParse(ans) {
  let j = ans;
  if (typeof ans === "string") { try { j = JSON.parse(ans.replace(/```json|```/g, "").trim()); } catch { return []; } }
  const items = j && Array.isArray(j.items) ? j.items : [];
  return items.filter((v) => v && typeof v === "object" && line(v.title, 80)).slice(0, 8)
    .map((v) => ({ kind: VOICE_KINDS.includes(v.kind) ? v.kind : "要望", title: line(v.title, 80), detail: line(v.detail, 300), quote: line(v.quote, 200) }));
}
const VOICE_SYS = "あなたは MOCHICA（採用管理のサービス）のカスタマーサクセスです。お客様との打ち合わせの記録から、サービスそのものに対する「要望」と「問い合わせ」だけを拾います。推測で作らず、記録にあることだけ。必ず JSON だけを返します。";
const voiceUser = (name, title, day, minutes, transcript) => `会社：${name}\n打ち合わせ：${title}（${day}）\n\n【議事録】\n${minutes.slice(0, 3000)}\n\n【文字起こし】\n${transcript.slice(0, 12000)}\n\n次の形で返してください（無ければ items は空）：
{"items":[{"kind":"要望 か 問い合わせ","title":"何をしてほしい／何ができるか聞かれたか（40字まで・言い切り）","detail":"背景や条件（100字まで）","quote":"お客様の発言をそのまま（60字まで）"}]}
入れるもの：
・要望＝サービスの機能・画面・仕様について「こうしてほしい」「こういう機能がほしい」
・問い合わせ＝サービスで「これってできるの？」「こういう機能はある？」という確認
入れないもの：日程や運用開始の時期、契約・料金・請求、担当者や連絡のこと、当社からの提案、雑談・感想。
8件まで。当てはまるものが無ければ items は空。`;

export function registerMcCs(app, deps = {}) {
  const { mochicaSet = async () => new Set(), isAdmin = () => false } = deps;
  const P = () => deps.pool || dbPool();
  const loadCust = deps.custData || custData;
  const csvAccounts = deps.csvAccounts || (() => custCsvAccounts().catch(() => []));
  const members = deps.listMembers || listMembers;
  const getMeeting = deps.getMeeting || mcMiitelGet;
  // AI は analyzer.js の入口を使う（SHOBO の画面から来た頼みなので、SHOBO 用の Gemini と月の上限が自動で当たる）。使うときにだけ読みこむ
  const llm = deps.llm || (async (...a) => (await import("./analyzer.js")).callLLMPublic(...a));

  let _ready = null;
  const ready = () => (_ready ||= (async () => { for (const q of DDL) await P().query(q); })().catch((e) => { _ready = null; throw e; }));
  // 見られる・直せるのは顧客リストと同じ人（MOCHICA のメンバーと管理者）。インターンはサーバーの入口（/api/mochica/）で止まる
  const allowed = async (req) => !!req.user && (isAdmin(req) || (await mochicaSet().catch(() => new Set())).has(String(req.user).toLowerCase()));
  const guard = (fn) => async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ error: "ログインしてください" });
      if (!(await allowed(req))) return res.status(403).json({ error: "CS管理は MOCHICA のメンバーだけが使えます" });
      if (!P()) return res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度試してください。" });
      await ready();
      await fn(req, res);
    } catch (e) {
      console.error("[mccs]", String(e && e.message || e).slice(0, 300));
      if (!res.headersSent) res.status(500).json({ error: "うまくいきませんでした（" + String(e && e.message || e).slice(0, 160) + "）。少し待ってから、もう一度試してください。" });
    }
  };

  // メンバー（5分は覚えておく）：担当の選択肢＝MOCHICA の役割が CS の人。名前の表示にも使う
  const mem = { at: 0, cs: [], nameOf: new Map() };
  async function memLoad() {
    if (Date.now() - mem.at < 5 * 60e3) return mem;
    const ms = await members().catch(() => []);
    mem.nameOf = new Map(ms.filter((m) => m.email).map((m) => [String(m.email).toLowerCase(), m.name || m.email]));
    mem.cs = ms.filter((m) => m.email && m.active !== false && (m.businesses || []).includes("MOCHICA") && memberRolesFor(m, "MOCHICA").includes("cs")).map((m) => m.name || m.email);
    mem.at = Date.now();
    return mem;
  }
  const who = async (req) => { const e = String(req.user || "").toLowerCase(); return (await memLoad()).nameOf.get(e) || e; };

  async function phases() {
    const r = (await P().query(`SELECT val FROM mc_cs_conf WHERE key='phases'`)).rows[0];
    const list = r && Array.isArray(r.val) ? cleanPhases(r.val) : [];
    return list.length ? list : PHASES_DEFAULT;
  }
  const hist = (aid, by, kind, body) => P().query(`INSERT INTO mc_cs_history (aid, by_user, kind, body) VALUES ($1,$2,$3,$4)`, [aid, by, kind, String(body).slice(0, 2000)]);
  const ACCT_SEL = `SELECT aid, name, cs_owner, phase, rank, next_action, to_char(next_due,'YYYY-MM-DD') AS next_due, memo, updated_by, updated_at FROM mc_cs_accounts`;

  // ---- 全体（ホーム・顧客一覧・フェーズ別が同じ1回の読み込みを使う）----
  //   会社を重ねて JSON にするのは社数に比例して重いので、1回作った文字列を覚えておく。
  //   だれかが書いたら（ver が進んだら）作り直す。何も変わらなくても1分たったら作り直す（顧客リストの読み直しを拾うため）
  const ov = { at: 0, ver: -1, cv: -1, body: "", building: null };
  let mailApi = null;   // お客様へのメール（server/mccsmail.js）が返す道具
  let callApi = null;   // 架電（server/mccscall.js）が返す道具。下で registerMcCsCall を呼んだあとに入る
  const cver = deps.custVer || custVer;   // 顧客リスト（CSV・手の直し）が変わったら、1分待たずに作り直す
  let ver = 0; const touch = () => { ver++; };
  async function overviewBody(req) {
    if (ov.body && ov.ver === ver && ov.cv === cver() && Date.now() - ov.at < 60e3) return ov.body;
    if (!ov.building) ov.building = (async () => {
      const v0 = ver, c0 = cver();
      await loadFix();
      const data = await loadCust(req);
      if (!data) throw new Error("顧客リストを読めませんでした");
      const [a, t, v, ph, m, rn, accs, sh, pic] = await Promise.all([
        P().query(ACCT_SEL), P().query(`SELECT aid, count(*)::int AS n FROM mc_cs_tasks WHERE status='open' GROUP BY aid`),
        P().query(`SELECT aid, count(*)::int AS n FROM mc_cs_voices WHERE status='open' GROUP BY aid`), phases(), memLoad(),
        P().query(`SELECT * FROM mc_cs_renew`), csvAccounts(), P().query(`SELECT aid, cycle, name, coid, plan_before FROM mc_cs_sheet`),
        ppl.states().catch((e) => { console.error("[mccspeople]", String(e && e.message || e).slice(0, 200)); return new Map(); }),   // 担当の印が読めなくても、一覧は出す
      ]);
      const ai = acctIndex(data.rows, accs);
      const rnM = renewMap(rn.rows);
      const rows = csMerge(data.rows, new Map(a.rows.map((r) => [r.aid, r])), new Map(t.rows.map((r) => [r.aid, r.n])), new Map(v.rows.map((r) => [r.aid, r.n])), !!data.csv,
        rnM, ai.count);
      for (const r of rows) { const x = pic.get(r.aid); if (x) r.pic = x; }   // 採用担当の交代の印（シートの行 rnExtra にも写るよう、重ねる前に付ける）
      const rnExtra = sheetOverlay(rows, sh.rows, rnM, lostIndex(rn.rows));
      await yieldNow();
      const body = JSON.stringify({ ok: true, rows, rnExtra, phases: ph, members: m.cs, leftReasons: LEFT_REASONS, ranks: RANKS, renewStages: RENEW_STAGES, renewAhead: RENEW_AHEAD, rnOpts: { plans: RN_PLANS, kakudo: RN_KAKUDO, joukyou: RN_JOUKYOU, wf: RN_WF, lost: RN_LOST, won: RN_WON }, noCsv: !!(data.csv && data.csv.noCsv),
        csv: data.csv ? { noCsv: !!data.csv.noCsv, file: data.csv.file || "", at: data.csv.at || null, n: data.csv.n || 0, prev: data.csv.prev || null } : null, sfBase: data.sfBase || "", notes: data.notes || [], ai: { voice: aiVoiceOn() }, at: new Date().toISOString() });
      Object.assign(ov, { at: Date.now(), ver: v0, cv: c0, body });
      return body;
    })().finally(() => { ov.building = null; });
    return ov.building;
  }
  // 開かれたついでに、来期の打ち合わせ予定から更新の段階を進める（カレンダーの控えと同じ30分おき・裏で動かし、待たせない）
  app.get("/api/mochica/cs/overview", guard(async (req, res) => { if (callApi) callApi.kickBook(req); res.type("json").send(await overviewBody(req)); }));
  app.get("/api/mochica/cs/me", guard(async (req, res) => { res.json({ ok: true, name: await who(req), admin: !!isAdmin(req), ...(await mailApi.me(req)) }); }));

  // 顧客リストにいる会社かを確かめる（画面から届いた鍵・名前をそのまま使わない）
  async function acctOf(req, aid) {
    if (!aidOk(aid)) return null;
    await loadFix();
    const data = await loadCust(req);
    const r = ((data && data.rows) || []).find((x) => aidOf(x) === aid);
    return r ? { aid, name: r.name || "", row: r } : null;
  }

  // ---- CS管理シートの更新月（2026-12-15 福井さん「SHOBO の CS管理側だけでもきれいな状態に」）----
  //   SF の更新の商談の日付は、ずれ・閉じ忘れ・入れ忘れがある。直るまでは、シートの更新月を SHOBO の正にする（rowEnd が使う）
  let fixAt = 0;
  async function loadFix(force) {
    if (!force && Date.now() - fixAt < 60e3) return;
    setEndFix((await P().query(`SELECT aid, ym FROM mc_cs_endfix`)).rows); fixAt = Date.now();
  }
  const sheetYm = (v) => { const m = String(v || "").normalize("NFKC").trim().match(/^(\d{4})[\/\-.年](\d{1,2})/); return m && +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${m[2].padStart(2, "0")}` : ""; };
  // シートの行（社名・更新月）を顧客リストの会社に当てて入れる。社名は「株式会社」などを外して比べる。dry なら入れずに当たり方だけ返す
  //   入れるだけで消さない（シートから消えた会社の月は残る。外したいときは ym を空で送る）
  app.post("/api/mochica/cs/endfix", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "シートの更新月を入れられるのは管理者だけです。" });
    const b = req.body || {}, items = Array.isArray(b.items) ? b.items.slice(0, 5000) : [];
    if (!items.length) return res.status(400).json({ error: "入れる行がありません（items に 社名 と 更新月 を入れてください）。" });
    const data = await loadCust(req);
    if (!data) throw new Error("顧客リストを読めませんでした");
    const byKey = new Map();
    for (const r of data.rows || []) { if (data.csv && !r.inCsv) continue; const k = normCompanyKey(r.name); const aid = aidOf(r); if (!k || !aid) continue; (byKey.get(k) || byKey.set(k, []).get(k)).push({ aid, name: r.name }); }
    const hit = [], miss = [], bad = [];
    for (const it of items) {
      const name = line(it && it.name, 120), raw = String((it && it.ym) || "").trim(), ym = sheetYm(raw);
      if (!name) continue;
      if (raw && !ym) { bad.push(name); continue; }
      const to = byKey.get(normCompanyKey(name)) || [];
      if (!to.length) { miss.push(name); continue; }
      for (const t of to) hit.push({ aid: t.aid, name: t.name, ym });
    }
    if (!b.dry && hit.length) {
      const by = await who(req), src = line(b.src, 80) || "CS管理シート";
      for (const h of hit) {
        if (h.ym) await P().query(`INSERT INTO mc_cs_endfix (aid, ym, name, src, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
          ON CONFLICT (aid) DO UPDATE SET ym=EXCLUDED.ym, name=EXCLUDED.name, src=EXCLUDED.src, updated_by=EXCLUDED.updated_by, updated_at=now()`, [h.aid, h.ym, h.name, src, by]);
        else await P().query(`DELETE FROM mc_cs_endfix WHERE aid=$1`, [h.aid]);
      }
      await loadFix(true); touch();
    }
    res.json({ ok: true, dry: !!b.dry, n: hit.length, miss, bad });
  }));
  // SF の更新の商談とシートの更新月の食い違いを1社1行で返す（SF を直すタスクの元。管理者だけ）
  //   kind：ok＝合っている／month＝SF の完了予定日の月がずれている／stale＝SF の更新の商談が過ぎたまま（閉じ忘れか次の更新が無い）／nosf＝SF に更新の商談が無い／nosheet＝シートに無い
  app.get("/api/mochica/cs/endfix", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "管理者だけが見られます。" });
    await loadFix(true);
    const data = await loadCust(req);
    if (!data) throw new Error("顧客リストを読めませんでした");
    const t = todayJst(), out = [];
    for (const r of data.rows || []) {
      if (data.csv ? !r.inCsv : !r.active) continue;
      const aid = aidOf(r); if (!aid) continue;
      const sheet = END_FIX.get(aid) || "", renew = String(r.renew || "").slice(0, 10), sfEnd = renew ? prevMon(renew.slice(0, 7)) : "";
      const kind = !sheet ? "nosheet" : !renew ? "nosf" : renew < t ? "stale" : sfEnd === fitEnd(sheet, sfEnd) ? "ok" : "month";
      out.push({ aid, sfid: r.id || "", name: r.name || "", sheet, renew, renewStage: r.renewStage || "", sfEnd, end: rowEnd(r), kind });
    }
    const n = {}; for (const x of out) n[x.kind] = (n[x.kind] || 0) + 1;
    res.json({ ok: true, n, rows: out, sfBase: data.sfBase || "" });
  }));

  // ---- 更新進捗シートの取り込み（2026-12-15 福井さん「今期の分をこのシートをもとにすべて埋めて」。管理者だけ・押したときだけ）----
  //   シートを読む（Google の権限は押した管理者のもの）→ 会社に当てる → dry なら当たり方だけ返す。dry でなければ mc_cs_sheet と mc_cs_renew に入れる
  //   mode：fill（既定）＝SHOBO で空いている項目だけ埋める／over＝シートに値がある項目は上書き。どちらも、だれが入れたかを活動記録に1行残す
  const sheetRead = deps.readSheet || readSheet;
  app.post("/api/mochica/cs/sheet-import", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "シートを取り込めるのは管理者だけです。" });
    const b = req.body || {}, mode = ["over", "truth"].includes(b.mode) ? b.mode : "fill";
    const sid = /^[\w-]{20,80}$/.test(String(b.sheetId || "")) ? String(b.sheetId) : SHEET_ID;
    // 人が最近直した値を守る日数（既定30日）。12/15 の取り込みのあとに画面で直したものは、ほぼこの中に入る
    const days = Math.min(Math.max(Math.round(Number(b.days)) || 30, 1), 365);
    let values;
    try { values = await sheetRead(req.user, sid, SHEET_RANGE); }
    catch (e) { return res.status(502).json({ error: "シートを読めませんでした（" + String(e.message || e).slice(0, 160) + "）。シートを見られる Google アカウントで kinbot に入っているか確かめてください。" }); }
    const parsed = sheetParse(values);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const data = await loadCust(req);
    if (!data) throw new Error("顧客リストを読めませんでした");
    const cust = data.csv ? (data.rows || []).filter((r) => r.inCsv) : (data.rows || []);
    const ai = acctIndex(data.rows, await csvAccounts());
    const m = await sheetMatch(parsed.rows, cust, ai.rows, aidOf);
    const keys = [m.rows.map((x) => x.aid), m.rows.map((x) => x.cycle)];
    const cur = new Map((await P().query(`SELECT * FROM mc_cs_renew WHERE (aid, cycle) IN (SELECT unnest($1::text[]), unnest($2::text[]))`, keys)).rows.map((r) => [r.aid + "|" + r.cycle, r]));
    const plan = m.rows.map((s) => ({ s, p: sheetPatch(cur.get(s.aid + "|" + s.cycle), s, mode) }));
    // truth：表と違う値を SHOBO の画面で人が最近直していたら、その列は上書きせずに残して一覧で返す（2026-12-25 オーナー）
    const kept = [], diffs = [];
    if (mode === "truth") {
      const hist = (await P().query(`SELECT aid, at, by_user, body FROM mc_cs_history WHERE kind='renew' AND at > now() - make_interval(days => $1::int) AND aid = ANY($2::text[])`, [days, keys[0]])).rows;
      const man = manualEdits(hist);
      for (const x of plan) {
        const c = cur.get(x.s.aid + "|" + x.s.cycle) || {};
        for (const col of TRUTH_COLS) {
          if (!(col in x.p)) continue;
          const e = man.get(`${x.s.aid}|${x.s.cycle}|${col}`);
          const one = { aid: x.s.aid, name: x.s.inList ? x.s.listName : x.s.name, cycle: x.s.cycle, col, shobo: c[col] ?? null, sheet: x.p[col] };
          if (e) { kept.push({ ...one, by: e.by, at: e.at, renewBy: c.updated_by || "", renewAt: c.updated_at || null }); delete x.p[col]; }
          else diffs.push(one);
        }
      }
    }
    const fyN = {}; for (const s of m.rows) fyN[s.cycle] = (fyN[s.cycle] || 0) + 1;
    const diffN = {}; for (const d of diffs) diffN[d.col] = (diffN[d.col] || 0) + 1;
    const out = { ok: true, dry: !!b.dry, mode, sheetId: sid, sheetName: sid === SHEET_ID ? SHEET_NAME : "", days, n: m.rows.length, match: m.n, months: fyN, odd: parsed.odd.slice(0, 40), oddN: parsed.odd.length,
      change: plan.filter((x) => Object.keys(x.p).length).length, cols: plan.reduce((a, x) => { for (const k of Object.keys(x.p)) a[k] = (a[k] || 0) + 1; return a; }, {}),
      diffs: diffs.slice(0, 600), diffN, kept,
      off: m.rows.filter((x) => !x.inList).slice(0, 80).map((x) => x.name), byName: m.rows.filter((x) => x.how === "name").slice(0, 40).map((x) => `${x.name} → ${x.listName}`) };
    if (b.dry) return res.json(out);
    const by = await who(req), src = "更新進捗シート";
    // 書く前に、変わる前の値を控える（戻すときは、この控えから戻す）
    const shPrev = new Map((await P().query(`SELECT * FROM mc_cs_sheet WHERE (aid, cycle) IN (SELECT unnest($1::text[]), unnest($2::text[]))`, keys)).rows.map((r) => [r.aid + "|" + r.cycle, r]));
    const pick = (r, cols) => (r ? Object.fromEntries(cols.map((c) => [c, r[c] ?? null])) : null);
    const items = plan.map(({ s, p }) => ({ aid: s.aid, cycle: s.cycle, prev: pick(cur.get(s.aid + "|" + s.cycle), Object.keys(p)), wrote: p,
      sheetPrev: pick(shPrev.get(s.aid + "|" + s.cycle), ["name", "coid", "plan_before", "in_list", "src"]) }));
    const run = `sheet-${new Date().toISOString().replace(/[:.]/g, "").slice(0, 15)}-${Math.random().toString(36).slice(2, 6)}`;
    await P().query(`INSERT INTO mc_cs_sheet_runs (id, by_user, mode, sheet_id, n, items) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [run, by, mode, sid, items.length, JSON.stringify(items)]);
    for (let i = 0; i < plan.length; i++) {
      const { s, p } = plan[i];
      await P().query(`INSERT INTO mc_cs_sheet (aid, cycle, name, coid, plan_before, in_list, src, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
        ON CONFLICT (aid, cycle) DO UPDATE SET name=EXCLUDED.name, coid=EXCLUDED.coid, plan_before=EXCLUDED.plan_before, in_list=EXCLUDED.in_list, src=EXCLUDED.src, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [s.aid, s.cycle, s.inList ? s.listName : s.name, s.coid, s.planBefore, s.inList, src, by]);
      const cols = Object.keys(p);
      if (cols.length) {
        await P().query(`INSERT INTO mc_cs_renew (aid, cycle, updated_by, updated_at${cols.map((c) => ", " + c).join("")}) VALUES ($1,$2,$3,now()${cols.map((_, j) => `,$${j + 4}`).join("")})
          ON CONFLICT (aid, cycle) DO UPDATE SET updated_by=EXCLUDED.updated_by, updated_at=now()${cols.map((c) => `, ${c}=EXCLUDED.${c}`).join("")}`, [s.aid, s.cycle, by, ...cols.map((c) => p[c])]);
        const MODE_TXT = { over: "シートの値で上書き", truth: "確度・状況・計上は表の値に・ほかは空いている項目だけ", fill: "空いている項目だけ" };
        await hist(s.aid, by, "renew", `更新（${s.cycle.replace("-", "/")} 終了分）：更新進捗シート（${sid === SHEET_ID ? SHEET_NAME : sid}）から ${cols.length} 項目を入れた（${MODE_TXT[mode]}・控え ${run}）`);
      }
      if (i % 50 === 49) await yieldNow();
    }
    await hist("*", by, "import", `更新進捗シート（${sid === SHEET_ID ? SHEET_NAME : sid}）から ${m.rows.length} 社を取り込んだ（顧客リスト外 ${m.n.off} 社・項目を入れた ${out.change} 社・人が直した値を残した ${kept.length} 件・控え ${run}）`);
    touch();
    console.log(`[mccs] 更新進捗シートの取り込み：${m.rows.length} 社（ID で当てた ${m.n.byId}・社名 ${m.n.byName}・リスト外 ${m.n.off}）・入れた ${out.change} 社・残した ${kept.length} 件・控え ${run}`);
    res.json({ ...out, applied: true, run });
  }));
  // 取り込みを戻す（2026-12-25）。控えの値に戻すのは、取り込みのあとだれも直していない列だけ（あとから人が直した値は消さない）。
  //   取り込みで新しくできた mc_cs_sheet の行は消し、もとからあった行は前の名前・プランに戻す。dry で何が戻るかだけ見られる
  const RN_DEF = { plan_after: "", rate: null, kakudo: "", joukyou: "", sarcus: false, keijo: false, wf: "", sarcus_no: "", rival: "", result: "", memo: "", stage: "" };
  // DB の値（NUMERIC は文字で返る）と控えの値を、文字にそろえて比べる
  const nv = (v) => (v == null ? "" : typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? String(Number(v)) : String(v));
  const same = (a, b) => nv(a) === nv(b);
  app.post("/api/mochica/cs/sheet-import/undo", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "取り込みを戻せるのは管理者だけです。" });
    const b = req.body || {}, id = String(b.run || "");
    const run = (await P().query(`SELECT * FROM mc_cs_sheet_runs WHERE id=$1`, [id])).rows[0];
    if (!run) return res.status(404).json({ error: "その取り込みの控えが見つかりません。" });
    if (run.undone_at) return res.status(409).json({ error: "その取り込みはもう戻してあります。" });
    const items = Array.isArray(run.items) ? run.items : JSON.parse(run.items || "[]");
    const keys = [items.map((x) => x.aid), items.map((x) => x.cycle)];
    const now = new Map((await P().query(`SELECT * FROM mc_cs_renew WHERE (aid, cycle) IN (SELECT unnest($1::text[]), unnest($2::text[]))`, keys)).rows.map((r) => [r.aid + "|" + r.cycle, r]));
    const plan = [], skipped = [];
    for (const it of items) {
      const r = now.get(it.aid + "|" + it.cycle) || {}, set = {};
      for (const [col, v] of Object.entries(it.wrote || {})) {
        if (!(col in RN_DEF)) continue;
        if (!same(r[col], v)) { skipped.push({ aid: it.aid, cycle: it.cycle, col, now: r[col] ?? null, wrote: v }); continue; }
        set[col] = it.prev ? it.prev[col] ?? RN_DEF[col] : RN_DEF[col];
      }
      plan.push({ it, set });
    }
    const out = { ok: true, dry: !!b.dry, run: id, renew: plan.filter((x) => Object.keys(x.set).length).length, sheetDel: items.filter((x) => !x.sheetPrev).length, skipped };
    if (b.dry) return res.json(out);
    const by = await who(req);
    for (let i = 0; i < plan.length; i++) {
      const { it, set } = plan[i], cols = Object.keys(set);
      if (cols.length) {
        await P().query(`UPDATE mc_cs_renew SET updated_by=$3, updated_at=now()${cols.map((c, j) => `, ${c}=$${j + 4}`).join("")} WHERE aid=$1 AND cycle=$2`, [it.aid, it.cycle, by, ...cols.map((c) => set[c])]);
        await hist(it.aid, by, "renew", `更新（${it.cycle.replace("-", "/")} 終了分）：更新進捗シートの取り込み（${id}）を戻した（${cols.length} 項目）`);
      }
      if (it.sheetPrev) await P().query(`UPDATE mc_cs_sheet SET name=$3, coid=$4, plan_before=$5, in_list=$6, src=$7, updated_by=$8, updated_at=now() WHERE aid=$1 AND cycle=$2`,
        [it.aid, it.cycle, it.sheetPrev.name ?? "", it.sheetPrev.coid ?? "", it.sheetPrev.plan_before ?? "", !!it.sheetPrev.in_list, it.sheetPrev.src ?? "", by]);
      else await P().query(`DELETE FROM mc_cs_sheet WHERE aid=$1 AND cycle=$2`, [it.aid, it.cycle]);
      if (i % 50 === 49) await yieldNow();
    }
    await P().query(`UPDATE mc_cs_sheet_runs SET undone_at=now(), undone_by=$2 WHERE id=$1`, [id, by]);
    await hist("*", by, "import", `更新進捗シートの取り込み（${id}）を戻した（${out.renew} 社・あとから直された ${skipped.length} 項目は残した）`);
    touch();
    res.json({ ...out, applied: true });
  }));
  app.get("/api/mochica/cs/sheet-import", guard(async (req, res) => {
    const r = (await P().query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE NOT in_list)::int AS off, max(updated_at) AS at, min(cycle) AS c0, max(cycle) AS c1 FROM mc_cs_sheet`)).rows[0];
    const runs = (await P().query(`SELECT id, at, by_user, mode, sheet_id, n, undone_at FROM mc_cs_sheet_runs ORDER BY at DESC LIMIT 10`)).rows;
    res.json({ ok: true, sheetId: SHEET_ID, sheetName: SHEET_NAME, ...r, runs });
  }));

  // ---- 更新管理：段階を進める・戻す（2026-12-14 福井さん）----
  //   更新月は画面から受け取らず、いまの CSV の有料終了月を使う（古い画面から別の年の更新を書きかえないよう、画面の月と違えば断る）
  //   更新進捗シートから取り込んだ「会社×更新月」は、その月を直せる（今期にもう更新を済ませた会社・顧客リストに無い会社の今期の行）
  app.put("/api/mochica/cs/renew/:aid", guard(async (req, res) => {
    const aid = String(req.params.aid || ""), b = req.body || {};
    const sheetRow = aidOk(aid) && /^\d{4}-\d{2}$/.test(String(b.cycle || "")) ? (await P().query(`SELECT name FROM mc_cs_sheet WHERE aid=$1 AND cycle=$2`, [aid, String(b.cycle)])).rows[0] : null;
    const acct = sheetRow ? { aid, name: sheetRow.name } : await acctOf(req, aid);
    if (!acct || (!sheetRow && !acct.row.inCsv)) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const end = sheetRow ? String(b.cycle) : rowEnd(acct.row);
    if (!end) return res.status(400).json({ error: "この会社は更新月が分からないので、更新を管理できません（CSV の有料終了月か、SF の更新の商談を確かめてください）。" });
    const cycle = end;
    if (b.cycle && String(b.cycle) !== cycle) return res.status(409).json({ error: `更新月が ${cycle.replace("-", "/")} に変わっています。画面を読み直してから、もう一度入れてください。` });
    const { p, error } = rnPatch(b);
    if (error) return res.status(400).json({ error });
    const keys = Object.keys(p); if (!keys.length) return res.status(400).json({ error: "直す項目がありませんでした。" });
    const by = await who(req);
    const prev = (await P().query(`SELECT * FROM mc_cs_renew WHERE aid=$1 AND cycle=$2`, [acct.aid, cycle])).rows[0] || {};
    const before = rnOut(prev); before.stage = prev.stage || RENEW_STAGES[0];
    const changed = keys.filter((k) => String(before[k] ?? "") !== String(p[k] ?? ""));
    if (!changed.length && prev.aid) return res.json({ ok: true, same: true, cycle });
    // 届いた項目だけを書く（ほかの人がほぼ同時に別の列を直しても、消し合わないように）
    const cols = changed.map((k) => RN_COL[k]), vals = changed.map((k) => p[k]);
    await P().query(`INSERT INTO mc_cs_renew (aid, cycle, updated_by, updated_at${cols.map((c) => ", " + c).join("")}) VALUES ($1,$2,$3,now()${cols.map((_, i) => `,$${i + 4}`).join("")})
      ON CONFLICT (aid, cycle) DO UPDATE SET updated_by=EXCLUDED.updated_by, updated_at=now()${cols.map((c) => `, ${c}=EXCLUDED.${c}`).join("")}`, [acct.aid, cycle, by, ...vals]);
    const show = (k, v) => (k === "sarcus" || k === "keijo" ? (v ? "済" : "未") : k === "rate" ? (v == null ? "空" : `${Math.round(v * 1000) / 10}%`) : k === "memo" ? "（直した）" : String(v || "空"));
    if (changed.length) await hist(acct.aid, by, "renew", `更新（${cycle.replace("-", "/")} 終了分）：` + changed.map((k) => `${RN_FIELDS[k]} ${show(k, before[k])} → ${show(k, p[k])}`).join("、"));
    touch();
    const now = rnOut({ ...prev, ...Object.fromEntries(changed.map((k) => [RN_COL[k], p[k]])) }, null, cycle);
    res.json({ ok: true, cycle, stage: p.stage ?? before.stage, from: before.stage, rn: now, by });
  }));

  // ---- ユーザー（MOCHICA のアカウント一覧。CSV の1行＝1アカウント）----
  //   正しい中身は MOCHICA の管理画面の書き出しなので、ここでは直さず見るだけ（直すと次の取り込みで食い違うため）
  app.get("/api/mochica/cs/users", guard(async (req, res) => {
    const data = await loadCust(req);
    if (!data) throw new Error("顧客リストを読めませんでした");
    const ai = acctIndex(data.rows, await csvAccounts());
    res.json({ ok: true, rows: ai.rows, noCsv: !!(data.csv && data.csv.noCsv), file: (data.csv && data.csv.file) || "", at: (data.csv && data.csv.at) || null });
  }));

  // ---- 会社の詳細（タスク・活動記録・要望）----
  app.get("/api/mochica/cs/accounts/:aid", guard(async (req, res) => {
    const aid = String(req.params.aid || "");
    if (!aidOk(aid)) return res.status(400).json({ error: "会社が分かりません。一覧から開き直してください。" });
    const [a, t, h, v] = await Promise.all([
      P().query(ACCT_SEL + ` WHERE aid=$1`, [aid]),
      P().query(`SELECT id, aid, title, to_char(due,'YYYY-MM-DD') AS due, assignee, status, created_by, created_at, done_by, done_at FROM mc_cs_tasks WHERE aid=$1 AND status<>'cancel' ORDER BY (status='open') DESC, due NULLS LAST, id DESC LIMIT 200`, [aid]),
      P().query(`SELECT id, at, by_user, kind, body FROM mc_cs_history WHERE aid=$1 ORDER BY id DESC LIMIT 200`, [aid]),
      P().query(`SELECT id, aid, kind, title, detail, quote, status, manual, src_title, src_at, created_by, created_at, done_by, done_at FROM mc_cs_voices WHERE aid=$1 AND status<>'cancel' ORDER BY (status='open') DESC, id DESC LIMIT 200`, [aid]),
    ]);
    res.json({ ok: true, cs: a.rows[0] || null, tasks: t.rows, history: h.rows, voices: v.rows });
  }));
  // 担当・フェーズ・確度・次回アクション・メモを直す。変えた項目は活動記録に残す（だれが・何を・どう変えたか）
  app.put("/api/mochica/cs/accounts/:aid", guard(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const { p, error } = cleanPatch(req.body);
    if (error) return res.status(400).json({ error });
    const cur = (await P().query(ACCT_SEL + ` WHERE aid=$1`, [acct.aid])).rows[0] || {};
    const cols = Object.keys(p).filter((c) => String(cur[c] ?? "") !== String(p[c] ?? ""));
    if (cols.length) {
      const by = await who(req);
      await P().query(`INSERT INTO mc_cs_accounts (aid, name, updated_by, ${cols.join(", ")}) VALUES ($1, $2, $3, ${cols.map((_, i) => `$${i + 4}`).join(", ")})
        ON CONFLICT (aid) DO UPDATE SET name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = now(), ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`,
        [acct.aid, acct.name, by, ...cols.map((c) => p[c])]);
      await hist(acct.aid, by, "edit", cols.map((c) => (c === "memo" ? "メモを直した" : `${ACCT_LABEL[c]}：${cur[c] || "（空）"} → ${p[c] || "（空）"}`)).join("／"));
      touch();
    }
    res.json({ ok: true, cs: (await P().query(ACCT_SEL + ` WHERE aid=$1`, [acct.aid])).rows[0] || null, changed: cols.length });
  }));
  // 活動記録にメモを足す
  app.post("/api/mochica/cs/accounts/:aid/memo", guard(async (req, res) => {
    const acct = await acctOf(req, String(req.params.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const body = para(req.body && req.body.body, 2000);
    if (!body) return res.status(400).json({ error: "記録の中身を書いてください。" });
    const r = await P().query(`INSERT INTO mc_cs_history (aid, by_user, kind, body) VALUES ($1,$2,'memo',$3) RETURNING id, at, by_user, kind, body`, [acct.aid, await who(req), body]);
    res.json({ ok: true, item: r.rows[0] });
  }));

  // ---- タスク（会社ごとの「やること」。ホームに集める）----
  const TASK_SEL = `SELECT id, aid, title, to_char(due,'YYYY-MM-DD') AS due, assignee, status, created_by, created_at, done_by, done_at FROM mc_cs_tasks`;
  app.get("/api/mochica/cs/tasks", guard(async (req, res) => {
    res.json({ ok: true, items: (await P().query(TASK_SEL + ` WHERE status='open' ORDER BY due NULLS LAST, id DESC LIMIT 1000`)).rows });
  }));
  app.post("/api/mochica/cs/tasks", guard(async (req, res) => {
    const b = req.body || {};
    const acct = await acctOf(req, String(b.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    const title = line(b.title, 200); if (!title) return res.status(400).json({ error: "やることを書いてください。" });
    const due = b.due ? ymd(b.due) : ""; if (b.due && !due) return res.status(400).json({ error: "期限の日付を読めませんでした。カレンダーから選び直してください。" });
    const by = await who(req);
    const r = await P().query(`INSERT INTO mc_cs_tasks (aid, title, due, assignee, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [acct.aid, title, due || null, line(b.assignee, 60) || by, by]);
    await hist(acct.aid, by, "task", `タスクを足した：${title}${due ? `（期限 ${due}）` : ""}`);
    touch();
    res.json({ ok: true, item: (await P().query(TASK_SEL + ` WHERE id=$1`, [r.rows[0].id])).rows[0] });
  }));
  // 完了にする・戻す・取り消す・中身を直す（行は消さない）
  app.put("/api/mochica/cs/tasks/:id", guard(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "タスクが分かりません。画面を読み直してください。" });
    const cur = (await P().query(TASK_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!cur) return res.status(404).json({ error: "そのタスクは見つかりませんでした。画面を読み直してください。" });
    const b = req.body || {}; const by = await who(req); const set = [], arg = [id];
    const put = (sql, v) => { arg.push(v); set.push(sql.replace("?", `$${arg.length}`)); };
    if (b.status !== undefined) {
      if (!["open", "done", "cancel"].includes(b.status)) return res.status(400).json({ error: "タスクの状態が分かりません。画面を読み直してください。" });
      put("status = ?", b.status); put("done_by = ?", b.status === "open" ? "" : by); set.push(b.status === "open" ? "done_at = NULL" : "done_at = now()");
    }
    if (b.title !== undefined) { const t = line(b.title, 200); if (!t) return res.status(400).json({ error: "やることを書いてください。" }); put("title = ?", t); }
    if (b.due !== undefined) { const d = b.due ? ymd(b.due) : ""; if (b.due && !d) return res.status(400).json({ error: "期限の日付を読めませんでした。カレンダーから選び直してください。" }); put("due = ?", d || null); }
    if (b.assignee !== undefined) put("assignee = ?", line(b.assignee, 60));
    if (!set.length) return res.json({ ok: true, item: cur });
    await P().query(`UPDATE mc_cs_tasks SET ${set.join(", ")} WHERE id=$1`, arg);
    if (b.status !== undefined && b.status !== cur.status) await hist(cur.aid, by, "task", `タスクを${b.status === "done" ? "完了にした" : b.status === "cancel" ? "取り消した" : "未完了に戻した"}：${cur.title}`);
    touch();
    res.json({ ok: true, item: (await P().query(TASK_SEL + ` WHERE id=$1`, [id])).rows[0] });
  }));

  // ---- 要望・問い合わせ ----
  const VOICE_SEL = `SELECT id, aid, kind, title, detail, quote, status, manual, src_title, src_at, created_by, created_at, done_by, done_at FROM mc_cs_voices`;
  app.get("/api/mochica/cs/voices", guard(async (req, res) => {
    res.json({ ok: true, kinds: VOICE_KINDS, items: (await P().query(VOICE_SEL + ` WHERE status<>'cancel' ORDER BY (status='open') DESC, id DESC LIMIT 1000`)).rows, ai: { on: aiVoiceOn() } });
  }));
  app.post("/api/mochica/cs/voices", guard(async (req, res) => {
    const b = req.body || {};
    const acct = await acctOf(req, String(b.aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。会社を選び直してください。" });
    const title = line(b.title, 120); if (!title) return res.status(400).json({ error: "中身を書いてください。" });
    const by = await who(req);
    const r = await P().query(`INSERT INTO mc_cs_voices (aid, kind, title, detail, manual, created_by) VALUES ($1,$2,$3,$4,true,$5) RETURNING id`,
      [acct.aid, VOICE_KINDS.includes(b.kind) ? b.kind : "要望", title, para(b.detail, 1000), by]);
    await hist(acct.aid, by, "voice", `${VOICE_KINDS.includes(b.kind) ? b.kind : "要望"}を足した：${title}`);
    touch();
    res.json({ ok: true, item: (await P().query(VOICE_SEL + ` WHERE id=$1`, [r.rows[0].id])).rows[0] });
  }));
  app.put("/api/mochica/cs/voices/:id", guard(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "どれを直すのかが分かりません。画面を読み直してください。" });
    const cur = (await P().query(VOICE_SEL + ` WHERE id=$1`, [id])).rows[0];
    if (!cur) return res.status(404).json({ error: "見つかりませんでした。画面を読み直してください。" });
    const b = req.body || {}; const by = await who(req); const set = [], arg = [id];
    const put = (sql, v) => { arg.push(v); set.push(sql.replace("?", `$${arg.length}`)); };
    if (b.status !== undefined) {
      if (!["open", "done", "cancel"].includes(b.status)) return res.status(400).json({ error: "状態が分かりません。画面を読み直してください。" });
      put("status = ?", b.status); put("done_by = ?", b.status === "open" ? "" : by); set.push(b.status === "open" ? "done_at = NULL" : "done_at = now()");
    }
    if (b.kind !== undefined && VOICE_KINDS.includes(b.kind)) put("kind = ?", b.kind);
    if (b.title !== undefined) { const t = line(b.title, 120); if (!t) return res.status(400).json({ error: "中身を書いてください。" }); put("title = ?", t); }
    if (b.detail !== undefined) put("detail = ?", para(b.detail, 1000));
    if (!set.length) return res.json({ ok: true, item: cur });
    await P().query(`UPDATE mc_cs_voices SET ${set.join(", ")} WHERE id=$1`, arg);
    touch();
    res.json({ ok: true, item: (await P().query(VOICE_SEL + ` WHERE id=$1`, [id])).rows[0] });
  }));
  // 議事録から AI が拾う（押したときだけ・1回に2件まで・同じ議事録は1回だけ読む）。既定では止めてある
  let scanning = false;
  app.post("/api/mochica/cs/voices/scan", guard(async (req, res) => {
    if (!aiVoiceOn()) return res.status(403).json({ error: "AI の読み取りはまだ止めてあります。動かすには管理者の設定（MCCS_VOICE_AI=1）が要ります。いまは手で足してください。" });
    if (scanning) return res.status(409).json({ error: "いま別の人が読み取っています。1分ほど待ってから、もう一度押してください。" });
    const acct = await acctOf(req, String((req.body || {}).aid || ""));
    if (!acct) return res.status(404).json({ error: "その会社は顧客リストに見つかりませんでした。画面を読み直してください。" });
    scanning = true;
    try {
      // 1日の上限は DB の数から数える（メモリで数えると、再起動のたびに 0 に戻って上限が効かなくなるため）
      //   n が -1 の行は、中身が空で AI を呼ばなかった議事録（上限には数えない）
      const used = (await P().query(`SELECT count(*)::int AS n FROM mc_cs_voice_scans WHERE n >= 0 AND at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'`)).rows[0].n;
      const left = aiVoiceDaily() - used;
      if (left <= 0) return res.status(429).json({ error: `今日 AI が読める議事録の上限（${aiVoiceDaily()}件）に達しました。明日もう一度押すか、手で足してください。` });
      // 題名に会社名が入っている会議を探す（文字起こしの入った大きな列は読まず、題名だけで探す）。会社名がひとかたまりで入っているものだけを当たりにする
      const words = likeWords(acct.name);
      if (!words.length) return res.json({ ok: true, read: 0, added: 0, rest: 0, note: "会社名が短すぎて、議事録を探せませんでした。" });
      const since = ymd(acct.row && acct.row.since);   // 取引を始める前（営業の商談）の記録は読まない
      const cand = (await P().query(`SELECT id, title, COALESCE(started_at, received_at) AS at FROM mochica_miitel_events
        WHERE COALESCE(started_at, received_at) > now() - interval '400 days' AND (${words.map((_, i) => `title ILIKE $${i + 1}`).join(" OR ")}) ORDER BY COALESCE(started_at, received_at) DESC LIMIT 40`,
        words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`)).catch(() => ({ rows: [] }))).rows
        .filter((m) => titleHasCompany(m.title, acct.name) && (!since || new Date(m.at).toISOString().slice(0, 10) >= since));
      if (!cand.length) return res.json({ ok: true, read: 0, added: 0, rest: 0, note: "この会社の、取引を始めてからの議事録がまだありません。" });
      const done = new Set((await P().query(`SELECT meeting_id FROM mc_cs_voice_scans WHERE meeting_id = ANY($1)`, [cand.map((m) => String(m.id))])).rows.map((r) => r.meeting_id));
      const todo = cand.filter((m) => !done.has(String(m.id)));
      const pick = todo.slice(0, Math.min(VOICE_PER_PRESS, left));
      let added = 0, read = 0;
      for (const m of pick) {
        const row = await getMeeting(m.id).catch(() => null);
        const { minutes, transcript } = meetingText(row && row.payload);
        let items = []; const empty = !minutes && !transcript;
        if (!empty) {
          // AI を呼べなかった議事録は「読んだ」印を付けない（次に押したときに読み直せるように）
          let ans; try { ans = await llm(VOICE_SYS, voiceUser(acct.name, line(m.title, 120), new Date(m.at).toISOString().slice(0, 10), minutes, transcript), 2000, { json: true }); }
          catch (e) { return res.status(502).json({ error: "AI が読み取れませんでした（" + String(e.message || e).slice(0, 160) + "）。" + (added ? `ここまでに ${added} 件拾っています。` : "") }); }
          items = voiceParse(ans);
        }
        for (const v of items) {
          const r = await P().query(`INSERT INTO mc_cs_voices (aid, kind, title, detail, quote, manual, src_id, src_title, src_at, ukey, created_by) VALUES ($1,$2,$3,$4,$5,false,$6,$7,$8,$9,'AI') ON CONFLICT (ukey) DO NOTHING RETURNING id`,
            // 同じ会社の同じ中身は、別の会議で出ても1件にまとめる
            [acct.aid, v.kind, v.title, v.detail, v.quote, String(m.id), line(m.title, 120), m.at, `ai:${acct.aid}:${v.title.normalize("NFKC").replace(/\s+/g, "").slice(0, 60)}`]);
          if (r.rows[0]) added++;
        }
        await P().query(`INSERT INTO mc_cs_voice_scans (meeting_id, aid, n) VALUES ($1,$2,$3) ON CONFLICT (meeting_id) DO NOTHING`, [String(m.id), acct.aid, empty ? -1 : items.length]);
        read++;
      }
      if (added) { await hist(acct.aid, await who(req), "voice", `議事録 ${read} 件から、AI が要望・問い合わせを ${added} 件拾った`); touch(); }
      console.log(`[mccs] 議事録から要望を拾いました：読んだ ${read} 件・足した ${added} 件`);
      res.json({ ok: true, read, added, rest: Math.max(0, todo.length - pick.length) });
    } finally { scanning = false; }
  }));

  // ---- フェーズの列（管理者が直す）----
  app.put("/api/mochica/cs/phases", guard(async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: "フェーズの列を直せるのは管理者だけです。" });
    const list = cleanPhases(req.body && req.body.phases);
    if (!list.length) return res.status(400).json({ error: "列の名前を1つ以上入れてください（「、」で区切ります）。" });
    await P().query(`INSERT INTO mc_cs_conf (key, val, updated_by) VALUES ('phases', $1::jsonb, $2) ON CONFLICT (key) DO UPDATE SET val = EXCLUDED.val, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(list), await who(req)]);
    touch();
    res.json({ ok: true, phases: list });
  }));

  // ---- CSV の取り込み。apply が無ければ下見だけ（何社に当たるか・当たらない会社）----
  //   mode＝fill：空いている項目だけ埋める（既定。手で入れた内容は変えない）／over：CSV に値がある項目は上書きする（CSV が空の項目は消さない）
  app.post("/api/mochica/cs/import", guard(async (req, res) => {
    const b = req.body || {};
    if (!Array.isArray(b.head) || !Array.isArray(b.rows)) return res.status(400).json({ error: "CSV の中身が届きませんでした。ファイルを選び直してください。" });
    if (b.rows.length > IMP_MAX) return res.status(400).json({ error: `行が多すぎます（${b.rows.length}行）。${IMP_MAX}行までに分けてください。` });
    const parsed = impRows(b.head, b.rows);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const data = await loadCust(req);
    if (!data) return res.status(503).json({ error: "顧客リストを読めませんでした。少し待ってから、もう一度試してください。" });
    const plan = await impPlan(parsed.rows, data.csv ? data.rows.filter((r) => r.inCsv) : data.rows);
    const cols = Object.fromEntries(Object.entries(parsed.map).map(([k, i]) => [k, line(b.head[i], 60)]));
    const ph = await phases();
    const offPhase = [...new Set(plan.hit.map((h) => h.phase).filter((p) => p && !ph.includes(p)))].slice(0, 20);
    const out = { ok: true, cols, n: parsed.rows.length, hit: plan.hit.length, miss: plan.miss.length, dup: plan.dup, missNames: plan.miss.slice(0, 50), offPhase,
      sample: plan.hit.slice(0, 8).map((h) => ({ name: h.name, owner: h.cs_owner, phase: h.phase, rank: h.rank, next: h.next_action, due: h.next_due })) };
    if (!b.apply) return res.json(out);
    if (!plan.hit.length) return res.status(400).json({ error: "顧客リストの会社に当たる行がありませんでした。会社名か SF の取引先 ID を確かめてください。" });
    const over = b.mode === "over"; const by = await who(req);
    const T = ["cs_owner", "phase", "rank", "next_action", "memo"];
    const setSql = T.map((c) => (over ? `${c} = COALESCE(NULLIF(EXCLUDED.${c}, ''), t.${c})` : `${c} = COALESCE(NULLIF(t.${c}, ''), EXCLUDED.${c})`)).join(", ") +
      (over ? ", next_due = COALESCE(EXCLUDED.next_due, t.next_due)" : ", next_due = COALESCE(t.next_due, EXCLUDED.next_due)");
    for (let i = 0; i < plan.hit.length; i += 200) {
      const chunk = plan.hit.slice(i, i + 200); const arg = []; const vals = [];
      for (const h of chunk) { const n = arg.length; arg.push(h.aid, h.name, h.cs_owner, h.phase, h.rank, h.next_action, h.next_due || null, h.memo, by);
        vals.push(`($${n + 1},$${n + 2},$${n + 3},$${n + 4},$${n + 5},$${n + 6},$${n + 7}::date,$${n + 8},$${n + 9})`); }
      await P().query(`INSERT INTO mc_cs_accounts AS t (aid, name, cs_owner, phase, rank, next_action, next_due, memo, updated_by) VALUES ${vals.join(",")}
        ON CONFLICT (aid) DO UPDATE SET name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = now(), ${setSql}`, arg);
      await yieldNow();
    }
    await hist("*", by, "import", `CSV「${line(b.file, 120)}」から ${plan.hit.length} 社を取り込んだ（${over ? "値がある項目は上書き" : "空いている項目だけ"}）`);
    touch();
    console.log(`[mccs] CSV の取り込み：${plan.hit.length} 社（当たらなかった ${plan.miss.length} 行）`);
    res.json({ ...out, applied: true });
  }));

  // ---- 架電（更新架電・その他の架電）。中身は server/mccscall.js（2026-12-14 福井さん）----
  //   会社の一覧は CS管理と同じもの（顧客リスト＋CS が入れた担当）を使う。JSON にはせず、行のまま渡す
  async function csRows(req) {
    await loadFix();
    const data = await loadCust(req);
    if (!data) throw new Error("顧客リストを読めませんでした");
    // 更新管理の段階（会社×有料終了月）も重ねる：「日程調整済み」から先の会社は、更新架電の「日程あり」に入れるため
    const [a, rn] = await Promise.all([P().query(ACCT_SEL), P().query(`SELECT aid, cycle, stage, updated_by, updated_at FROM mc_cs_renew`)]);
    return { rows: csMerge(data.rows, new Map(a.rows.map((r) => [r.aid, r])), new Map(), new Map(), !!data.csv, new Map(rn.rows.map((r) => [r.aid + "|" + r.cycle, r]))), sfBase: data.sfBase || "" };
  }
  // 架電の記録から、更新管理の段階を前へだけ進める（2026-12-14）。かけたら「アプローチ中」、日程が決まったら「日程調整済み」。
  //   手で先へ進めてある段階は戻さない。更新月は CSV の有料終了月（更新管理と同じ）。終了月が無い会社は何もしない
  //   opt.cycle で更新月を決めて進められる（来期の打ち合わせ予定から進めるとき。2026-12-16）。opt.why は活動記録に残す理由
  async function renewAdvance(acct, to, by, opt = {}) {
    const cycle = opt.cycle || rowEnd(acct.row);
    if (!/^\d{4}-\d{2}$/.test(cycle) || !RENEW_STAGES.includes(to)) return null;
    const prev = (await P().query(`SELECT stage FROM mc_cs_renew WHERE aid=$1 AND cycle=$2`, [acct.aid, cycle])).rows[0];
    const from = (prev && prev.stage) || RENEW_STAGES[0];
    if (RENEW_STAGES.indexOf(from) >= RENEW_STAGES.indexOf(to)) return null;
    await P().query(`INSERT INTO mc_cs_renew (aid, cycle, stage, updated_by, updated_at) VALUES ($1,$2,$3,$4,now())
      ON CONFLICT (aid, cycle) DO UPDATE SET stage=EXCLUDED.stage, updated_by=EXCLUDED.updated_by, updated_at=now()`, [acct.aid, cycle, to, by]);
    await hist(acct.aid, by, "renew", `更新（${cycle.replace("-", "/")} 終了分）：${from} → ${to}（${opt.why || "架電の記録から"}）`);
    return { from, to, cycle };
  }
  // ---- 先方の採用担当の交代。中身は server/mccspeople.js（2026-12-24 福井さん）----
  const ppl = registerMcCsPeople(app, { P, guard, who, acctOf, hist, touch, isAdmin, telText });
  callApi = registerMcCsCall(app, { P, peopleOf: ppl.listOf, guard, who, acctOf, hist, touch, csRows, renewAdvance, members, isAdmin, rolesFor: (m) => memberRolesFor(m, "MOCHICA"),
    sfQueryAll: deps.sfQueryAll, sfOperator: deps.sfOperator, sfActor: deps.sfActor,
    createTask: deps.createTask, updateTask: deps.updateTask, sfUserIdByEmail: deps.sfUserIdByEmail, listCalendarEvents: deps.listCalendarEvents,
    createCalendarEvent: deps.createCalendarEvent, deleteCalendarEvent: deps.deleteCalendarEvent });
  // ---- 納品管理（SF の新規受注とオンボーディング）。中身は server/mccsdeliver.js（2026-12-15 福井さん）----
  const dl = registerMcCsDeliver(app, { P, guard, who, hist, isAdmin, sfQueryAll: deps.sfQueryAll, sfOperator: deps.sfOperator, sfActor: deps.sfActor,
    sfUpdate: deps.sfUpdate, sfDescribe: deps.sfDescribe });
  // ---- 年間施策・営業からの引き継ぎ・営業に入力を頼む。中身は server/mccsplus.js（2027-01-01 福井さん）----
  //   引き継ぎは納品管理と同じ SF の読み込み（dl.load）を使う＝SF を読む回数は増えない
  registerMcCsPlus(app, { P, guard, who, acctOf, hist, isAdmin, csRows, members, deliverLoad: dl.load, notifyPerson: deps.notifyPerson, now: deps.plusNow });
  // ---- SF の直し（解約した会社の状態・期限切れの更新商談などをまとめて直す）。中身は server/mccssffix.js（2026-12-24 福井さん）----
  registerMcCsSfFix(app, { P, guard, who, isAdmin, sfQueryAll: deps.sfQueryAll, sfActor: deps.sfActor, sfUpdateMany: deps.sfUpdateMany, sfCreate: deps.sfCreate });
  // ---- ワンボタンの日程調整メール・更新見積もり。中身は server/mccsmail.js（2026-12-25 福井さん）----
  mailApi = registerMcCsMail(app, { P, guard, who, acctOf, rowEnd, stages: RENEW_STAGES, isAdmin, hist, touch, renewAdvance, peopleOf: ppl.listOf, sfQueryAll: deps.sfQueryAll, sfOperator: deps.sfOperator, sfActor: deps.sfActor,
    getSettings: deps.getSettings, isConnected: deps.isConnected, gmailSend: deps.gmailSend, fromOf: deps.fromOf, now: deps.now, pageOpen: deps.mailPageOpen, sfTimeoutMs: deps.mailSfTimeoutMs, createTask: deps.createTask, sfUserIdByEmail: deps.sfUserIdByEmail });
  // ---- 採用担当者の顔（MiiTel の録画から切り抜く）。中身は server/mccsface.js（2026-12-21 福井さん）----
  //   AI に「当社の人」の名前を渡して、先方の人の顔だけを選ばせる
  registerMcCsFace(app, { P, guard, who, acctOf, isAdmin, titleHasCompany, likeWords, askVision: deps.askVision, faceAccTtl: deps.faceAccTtl,
    staffNames: async () => [...new Set((await members().catch(() => [])).filter((m) => m.name && m.active !== false && (m.businesses || []).includes("MOCHICA")).map((m) => m.name))] });
}
