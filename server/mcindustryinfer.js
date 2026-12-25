// SF の取引先で業種（Industry）が空の会社の業種を見立てて、SHOBO の DB に残す（SF には書かない）（2026-12-14 福井さん：MOCHICA 市場ナレッジ）
//   なぜ：MOCHICA の実績を「業種×エリア」で集計したいが、商談のある取引先の業種が約 8,000 件空いている。
//     SF は他部署も使う共有の CRM なので、AI の見立てを本物の業種のように混ぜない。見立ては別の表（mc_industry_infer）に、確かさ・根拠と一緒に持つ。
//   決め方（安い順）：
//     ① gBizINFO の業種（日本標準産業分類）を、mcindustry の決まりで SF の選択肢に寄せる（AI を使わない・お金がかからない）
//     ② 決まらなければ analyzer の lookupIndustryPick（ネット検索＋AI。kinbot の業種の見立てと同じ道具）
//   SHOBO の Gemini は月の上限がある。見立てで食いつぶすと SHOBO の AI 全部が止まるので、残りが reserve を切ったら止める。
//   mode：eval＝業種の入っている取引先で当てさせて正解率（完全一致・業界一致）を出す／run＝空の取引先を順に埋める（止まっても続きから）
import { dbPool } from "./db.js";
import { sfQueryAll } from "./salesforce.js";
import { searchCompanies, getCompanyDetail, gbizConfigured } from "./gbizinfo.js";
import { fetchPageText } from "./companyenrich.js";
import { lookupIndustryPick } from "./analyzer.js";
import { pickIndustry } from "./mcindustry.js";
import { gyokaiOf } from "./mcseg.js";
import { runAsShobo, shoboGeminiStatus } from "./gemini_failover.js";

const P = () => dbPool();
let _init = false;
async function ensureTable() {
  if (!P() || _init) return; _init = true;
  await P().query(`CREATE TABLE IF NOT EXISTS mc_industry_infer (
    account_id TEXT NOT NULL, mode TEXT NOT NULL, name TEXT, website TEXT, pref TEXT, truth TEXT,
    pred TEXT, tier TEXT, confidence TEXT, reason TEXT, status TEXT DEFAULT 'pending', error TEXT,
    updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (account_id, mode))`);
}

// 動いている見立ての状態（サーバーに1つだけ。再起動で消えるが、表の pending から続きをやり直せる）
const job = { running: false, mode: "", owner: "", startedAt: null, startJpy: 0, maxJpy: 0, reserveJpy: 0, stopReq: false, stopReason: "", processed: 0 };

const OPP_ACCOUNTS = "Id IN (SELECT AccountId FROM Opportunity)";

// 見立てに使う業種の選択肢を、SF の取引先で人が実際によく付けている値に絞る（2026-12-14 福井さん：eval の完全一致が 0% だったため）
//   なぜ：SF の選択肢には日本標準産業分類の名前（情報サービス業など）と大まかな分類（ソフトウエア・情報処理など）が混ざっている。
//     人が付けているのはほとんど大まかな分類なのに、AI は「○○業」を優先して選ぶので、意味は合っていても値が一致しなかった。
//   残すのは、日本語の値で、業種の入った取引先のうち 0.8% 以上で使われているもの（人材サービス（派遣）が 0.9% なので、それが残る線）。英語の値（Computer Software など）は別の取り込み由来なので外す。
//   「メーカー （素材…）」と「メーカー（素材…)」のような書き方の揺れは、いちばん多く使われている書き方にまとめる。
const normInd = (s) => String(s || "").replace(/[\s　]/g, "").replace(/（/g, "(").replace(/）/g, ")");
async function mainValues(owner, opts) {
  const valid = new Set(opts.map((o) => o.value));
  const rows = (await sfQueryAll(owner, `SELECT Id, Name, Website, Industry, BillingState FROM Account WHERE Industry != null AND ${OPP_ACCOUNTS}`, 20000))
    .filter((r) => valid.has(r.Industry) && /[^\x00-\x7f]/.test(r.Industry));
  const byNorm = new Map();   // 書き方をそろえた値 → { 値ごとの件数 }
  for (const r of rows) { const k = normInd(r.Industry); const g = byNorm.get(k) || new Map(); g.set(r.Industry, (g.get(r.Industry) || 0) + 1); byNorm.set(k, g); }
  const alias = new Map(), values = [];
  for (const g of byNorm.values()) {
    const sum = [...g.values()].reduce((a, b) => a + b, 0);
    if (sum < rows.length * 0.008) continue;
    const rep = [...g].sort((a, b) => b[1] - a[1])[0][0];
    values.push(rep); for (const v of g.keys()) alias.set(v, rep);
  }
  return { values, alias, rows };
}

// 対象を表に入れる。eval は業種の入っている取引先から n 件を無作為に、run は業種が空の取引先を全部（入っているものは入れ直さない）
async function seed(mode, owner, main, { n = 300, reset = false } = {}) {
  if (reset) await P().query(`DELETE FROM mc_industry_infer WHERE mode = $1`, [mode]);   // 消すのは自分の表の、この mode の行だけ
  let rows;
  if (mode === "eval") {
    // reset なしの start は「続きから」。前に選んだ会社が残っていれば、新しく足さない（足すと件数とお金が頼んだ分より増えるため）
    const { rows: had } = await P().query(`SELECT count(*)::int AS n FROM mc_industry_infer WHERE mode = 'eval'`);
    if (had[0].n > 0) return { candidates: had[0].n, added: 0, note: "前の eval の続きから（新しい会社は足していません。やり直すときは reset）" };
    // 正解にできるのは、絞った選択肢のどれかが付いている会社だけ（ほかの値は見立てが当たりようがないため）。正解は書き方をそろえた値で持つ
    const all = main.rows.filter((r) => main.alias.has(r.Industry)).map((r) => ({ ...r, Industry: main.alias.get(r.Industry) }));
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    rows = all.slice(0, Math.max(1, Math.min(1000, n)));
  } else {
    rows = await sfQueryAll(owner, `SELECT Id, Name, Website, BillingState FROM Account WHERE Industry = null AND ${OPP_ACCOUNTS}`, 20000);
  }
  let added = 0;
  for (const r of rows) {
    const q = await P().query(`INSERT INTO mc_industry_infer (account_id, mode, name, website, pref, truth) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [r.Id, mode, r.Name || "", r.Website || "", r.BillingState || "", mode === "eval" ? r.Industry : null]);
    added += q.rowCount;
  }
  return { candidates: rows.length, added };
}

// 1社の見立て。返すのは { pred, tier, confidence, reason }（決められなければ pred は空）
async function inferOne(row, opts, values) {
  let hint = "", site = String(row.website || "").trim();
  if (gbizConfigured()) {
    try {
      const hits = await searchCompanies(row.name, 1);
      const d = hits && hits[0] ? await getCompanyDetail(hits[0].corporate_number).catch(() => null) : null;
      if (d) {
        if (!site && d.company_url) site = d.company_url;
        hint = [d.industry ? `gBizINFO の業種（日本標準産業分類）：${d.industry}` : "", d.business ? `事業内容：${d.business}` : ""].filter(Boolean).join("／");
        // ① gBizINFO の業種の言葉が決まりで1つに寄るなら、AI を使わずに決める。会社名だけからの見立ては ① では採らない（当てずっぽうになるため）
        if (d.industry) {
          // 寄せた先が絞った選択肢に無ければ採らず、gBizINFO の業種を材料にして AI に選ばせる
          const p = pickIndustry(opts, { id: 0, words: [d.industry], company: "", biz: d.business || "" }, {}, { restricted: true });
          if (p.value && values.includes(p.value)) return { pred: p.value, tier: "gbiz", confidence: "high", reason: `gBizINFO「${d.industry}」→ ${p.by || "決まり"}` };
        }
      }
    } catch {}
  }
  // ② AI（ネット検索＋公式サイトの本文＋gBizINFO の事業内容）。SHOBO の上限の残りを先に確かめる
  const st = shoboGeminiStatus();
  // SHOBO の Gemini を止めているとき（SHOBO_GEMINI_ENABLED=0）は、AI の段に進まず見立てごと止める
  if (st.off) { job.stopReq = true; job.stopReason = "SHOBO の Gemini を止めている（SHOBO_GEMINI_ENABLED=0）"; return null; }
  if (!st.configured) { job.stopReq = true; job.stopReason = "SHOBO の Gemini のキーが設定されていない"; return null; }
  if (st.limitJpy - st.spentJpy < job.reserveJpy) { job.stopReq = true; job.stopReason = `SHOBO の月の上限の残りが ${job.reserveJpy} 円を切った（使用 ${st.spentJpy}/${st.limitJpy} 円）`; return null; }
  if (job.maxJpy && st.spentJpy - job.startJpy >= job.maxJpy) { job.stopReq = true; job.stopReason = `この見立てで使える額 ${job.maxJpy} 円に達した`; return null; }
  const siteText = /^https?:\/\//i.test(site) ? await fetchPageText(site).catch(() => "") : "";
  const r = await lookupIndustryPick(row.name, site, values, { siteText, hint });
  return { pred: r.industry || "", tier: "ai", confidence: r.industry ? (r.confidence || "low") : "", reason: String(r.reason || "").slice(0, 300) };
}

async function worker(mode, opts, values) {
  while (!job.stopReq) {
    // 取る行に印を付けてから処理する（ほかの worker と同じ行を取らない）
    const { rows } = await P().query(`UPDATE mc_industry_infer SET status = 'working', updated_at = now()
      WHERE (account_id, mode) = (SELECT account_id, mode FROM mc_industry_infer WHERE mode = $1 AND status = 'pending' ORDER BY account_id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING account_id, name, website`, [mode]);
    const row = rows[0]; if (!row) return;
    try {
      const r = await inferOne(row, opts, values);
      if (!r) { await P().query(`UPDATE mc_industry_infer SET status = 'pending' WHERE account_id = $1 AND mode = $2`, [row.account_id, mode]); return; }
      await P().query(`UPDATE mc_industry_infer SET pred = $3, tier = $4, confidence = $5, reason = $6, status = $7, error = NULL, updated_at = now() WHERE account_id = $1 AND mode = $2`,
        [row.account_id, mode, r.pred, r.tier, r.confidence, r.reason, r.pred ? "done" : "undecided"]);
    } catch (e) {
      await P().query(`UPDATE mc_industry_infer SET status = 'error', error = $3, updated_at = now() WHERE account_id = $1 AND mode = $2`, [row.account_id, mode, String(e.message || e).slice(0, 300)]);
    }
    job.processed++;
  }
}

async function start(a, owner) {
  if (job.running) throw new Error(`いま ${job.mode} の見立てが動いています。status で進み具合を見るか、stop で止めてから始めてください`);
  if (!globalThis.kbIndustry || !globalThis.kbIndustry.options) throw new Error("業種の選択肢を読む準備ができていません。少し待ってからもう一度お試しください");
  const mode = a.mode === "run" ? "run" : "eval";
  await ensureTable();
  const opts = await globalThis.kbIndustry.options(owner);
  if (!opts.length) throw new Error("SF の業種（Industry）の選択肢を読めませんでした");
  const main = await mainValues(owner, opts);
  if (main.values.length < 5) throw new Error(`SF でよく使われている業種が ${main.values.length} 個しか見つかりませんでした。取引先の業種の入り方を確かめてください`);
  const values = main.values;
  // reset は eval だけ（お金をかけた run の結果は消せない。止まっても reset なしの start で続きから）
  const s = await seed(mode, owner, main, { n: parseInt(a.n, 10) || 300, reset: mode === "eval" && !!a.reset });
  // 前回サーバーが途中で落ちたときに「見立て中」のまま残った行を、やり直しに戻す
  await P().query(`UPDATE mc_industry_infer SET status = 'pending' WHERE mode = $1 AND status = 'working'`, [mode]);
  // 仕事は返事のあとに裏で回す（8,000 件は数時間かかる）。止まったら表の pending から再開できる
  Object.assign(job, { running: true, mode, owner, startedAt: new Date(), startJpy: shoboGeminiStatus().spentJpy || 0,
    maxJpy: Math.max(0, parseInt(a.max_jpy, 10) || 0), reserveJpy: Math.max(0, a.reserve_jpy == null ? 1500 : parseInt(a.reserve_jpy, 10) || 0), stopReq: false, stopReason: "", processed: 0 });
  const conc = Math.min(5, Math.max(1, parseInt(a.concurrency, 10) || 3));
  runAsShobo(() => Promise.all(Array.from({ length: conc }, () => worker(mode, opts, values))))
    .catch((e) => { job.stopReason = `止まった：${e.message}`; })
    .finally(() => { job.running = false; if (!job.stopReason) job.stopReason = job.stopReq ? "止めた" : "全部終わった"; });
  return { started: mode, seeded: s, choices: values, concurrency: conc, reserve_jpy: job.reserveJpy, max_jpy: job.maxJpy || "なし", note: "status で進み具合、summary で結果を見られます" };
}

async function status() {
  await ensureTable();
  const { rows } = await P().query(`SELECT mode, status, count(*)::int AS n FROM mc_industry_infer GROUP BY mode, status ORDER BY mode, status`);
  const st = shoboGeminiStatus();
  return { job: { ...job, owner: undefined, spentJpyThisJob: job.startedAt ? (st.spentJpy || 0) - job.startJpy : 0 },
    shobo_gemini: { spentJpy: st.spentJpy, limitJpy: st.limitJpy, stopped: st.stopped }, counts: rows };
}

// 結果のまとめ。eval は正解率（完全一致・業界一致）と、取り違えの多い組み合わせ。run は見立ての分布。どちらも会社名は出さない
async function summary(a) {
  await ensureTable();
  const mode = a.mode === "run" ? "run" : "eval";
  const { rows } = await P().query(`SELECT truth, pred, tier, confidence, status FROM mc_industry_infer WHERE mode = $1 AND status IN ('done','undecided')`, [mode]);
  const pct = (x, n) => (n ? Math.round((x / n) * 1000) / 10 : null);
  const group = (key) => { const m = new Map(); for (const r of rows) { const k = r[key] || "（なし）"; m.set(k, [...(m.get(k) || []), r]); } return m; };
  if (mode === "eval") {
    const score = (rs) => { const dec = rs.filter((r) => r.pred); const exact = dec.filter((r) => r.pred === r.truth).length;
      const hub = dec.filter((r) => { const g1 = gyokaiOf(r.truth, ""), g2 = gyokaiOf(r.pred, ""); return g1 && g1 === g2; }).length;
      const unmapped = dec.filter((r) => !gyokaiOf(r.truth, "")).length;   // 正解側の業種が業界に寄らない行（業界一致の分母には入るが、一致にはならない）
      return { n: rs.length, decided: dec.length, coverage_pct: pct(dec.length, rs.length), exact_pct: pct(exact, dec.length), gyokai_pct: pct(hub, dec.length), gyokai_unmapped: unmapped }; };
    const conf = new Map();
    for (const r of rows) if (r.pred && r.pred !== r.truth) { const k = `${r.truth} → ${r.pred}`; conf.set(k, (conf.get(k) || 0) + 1); }
    return { mode, overall: score(rows),
      by_tier: Object.fromEntries([...group("tier")].map(([k, v]) => [k, score(v)])),
      by_confidence: Object.fromEntries([...group("confidence")].map(([k, v]) => [k, score(v)])),
      top_mismatches: [...conf].sort((x, y) => y[1] - x[1]).slice(0, 15).map(([k, n]) => ({ pair: k, n })),
      note: "exact＝SF の選択肢が完全一致／gyokai＝日本標準産業分類の大分類（mcseg の業界）が一致。正解側の業種の付け方が人によって粗いので、業界一致も見る" };
  }
  const cnt = (key) => Object.fromEntries([...group(key)].map(([k, v]) => [k, v.length]).sort((x, y) => y[1] - x[1]));
  return { mode, total: rows.length, by_confidence: cnt("confidence"), by_tier: cnt("tier"), by_pred: Object.fromEntries(Object.entries(cnt("pred")).slice(0, 40)) };
}

export const INDUSTRY_INFER_TOOL = {
  name: "mochica_industry_infer",
  description: "SF の取引先で業種（Industry）が空の会社の業種を見立てて、SHOBO の表に残す（SF には書かない）。action=start（mode=eval：業種の入っている取引先 n 件で正解率を測る／mode=run：商談のある取引先で業種が空のものを全部見立てる。裏で動き、止まっても続きから）・status（進み具合と SHOBO の Gemini の使用額）・stop・summary（eval は正解率と取り違えの多い組み合わせ、run は見立ての分布。会社名は出さない）。決め方は gBizINFO の業種を決まりで寄せる→決まらなければネット検索＋AI。SHOBO の月の上限の残りが reserve_jpy（既定 1500 円）を切ったら止まる。",
  inputSchema: { type: "object", properties: {
    action: { type: "string", enum: ["start", "status", "stop", "summary"] },
    mode: { type: "string", enum: ["eval", "run"], description: "start・summary のとき。既定 eval" },
    n: { type: "number", description: "eval の件数（既定 300・最大 1000）" },
    reset: { type: "boolean", description: "mode=eval の start のときだけ。前の eval の結果を消してから測り直す（run の結果は消せない）" },
    max_jpy: { type: "number", description: "この見立てで使ってよい SHOBO の Gemini の額（円）。既定は上限なし（reserve_jpy だけ）" },
    reserve_jpy: { type: "number", description: "SHOBO の月の上限のうち、ほかの機能のために残す額（円）。既定 1500" },
    concurrency: { type: "number", description: "同時に見立てる数（既定 3・最大 5）" },
  }, required: ["action"] },
};

export async function industryInferTool(a, req, owner) {
  // 使える人を絞らない（2026-12-14 福井さん「要らない」）：守りたかったのは①SHOBO の AI 予算 ②同時に何本も ③お金をかけた結果を消すこと。
  //   ①は reserve_jpy で止まる・②は1本しか動かない・③は run の reset を無くした。結果は会社名なしの件数だけなので、SHOBO の人なら誰が見てもよい
  if (!req.user) throw new Error("ログインが必要です（SHOBO のコネクタをつなぎ直してください）");
  if (!P()) throw new Error("データベースにつながっていません");
  const act = String(a.action || "status");
  if (act === "start") return start(a, owner);
  if (act === "stop") { job.stopReq = true; job.stopReason = "止めた"; return { stopping: job.running, note: "いま見立て中の数件が終わったら止まります。続きは start（reset なし）で再開できます" }; }
  if (act === "summary") return summary(a);
  return status();
}
