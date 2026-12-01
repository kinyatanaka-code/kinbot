// リードの状況（SF の Lead.Status）を、SF の入力規則で断られても動かせるようにする（2026-12-01 福井さん
//   「リードステージを変更できない。SF の仕様でステージ移動できないときに自動で埋めて移動できるように」）。
//
// ── 流れ ──
//   1. まず状況だけ書く。通ればそれで終わり（今までと同じ。SF を余計に呼ばない）
//   2. 入力規則（FIELD_CUSTOM_VALIDATION_EXCEPTION）・必須（REQUIRED_FIELD_MISSING）で断られたら、
//      どの項目が空で止まったかを、SF の返事の fields と、Lead の入力規則の式（ISBLANK(〇〇) など）から割り出す
//   3. 空の項目を、架電の記録（ヒアリング・断り理由・メモ）と会社の情報（担当者・電話・メール・Web）で埋める。
//      日付の項目は今日で埋める。状況と一緒に1回で書き直す（項目だけ先に書くと、状況が動かないまま SF の中身だけ変わるため）
//   4. それでも埋められない項目があれば、何も書かずに「入れてほしい項目」を返す。画面はその項目だけの小さな欄を出す。
//      SF に仮の値（「不明」など）は入れない（2026-12-01 福井さんが「小さな入力欄を出す」を選んだ）
//
// このファイルは DB を読まない。SF の読み書きは deps で受け取る（試しで SF なしに回せるように）。

const RULE_CODES = /FIELD_CUSTOM_VALIDATION_EXCEPTION|REQUIRED_FIELD_MISSING/;
// 埋めてはいけない項目（状況そのもの・持ち主・レコードタイプ・アプローチ禁止の印は、人が決めるもの）
const BLOCK = new Set(["Status", "OwnerId", "RecordTypeId", "IsConverted", "Ban_Type__c", "Id"]);
// 埋められる項目の型（参照・数式・住所のまとまりなどは触らない）
const OK_TYPES = new Set(["string", "textarea", "picklist", "multipicklist", "date", "datetime", "email", "phone", "url", "double", "int", "percent", "currency"]);
const MAX_ROUND = 3;   // 埋めたあとに別の入力規則が出ることがあるので、3回まで書き直す

const nfkc = (v) => String(v ?? "").normalize("NFKC");
const norm = (v) => nfkc(v).replace(/\s+/g, "").toLowerCase();

// SF の返事（"SF update 400: [{"message":"…","errorCode":"…","fields":[…]}]"）を1件ずつに分ける。
//   sfUpdateRecord は返事を300字で切るので、JSON として読めないときは1件ずつ正規表現で拾う
export function parseSfErrors(msg) {
  const s = String(msg || ""); const i = s.indexOf("[");
  if (i >= 0) {
    try {
      const a = JSON.parse(s.slice(i));
      if (Array.isArray(a)) return a.map((e) => ({ code: String(e.errorCode || ""), message: String(e.message || ""), fields: Array.isArray(e.fields) ? e.fields.map(String) : [] }));
    } catch { /* 切れているときは下で拾う */ }
  }
  const out = [];
  for (const m of s.matchAll(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"?\s*(?:,\s*"errorCode"\s*:\s*"([A-Z_]+)")?(?:\s*,\s*"fields"\s*:\s*\[([^\]]*)\])?/g)) {
    out.push({ code: m[2] || (s.match(/([A-Z_]{8,})/) || [])[1] || "", message: m[1].replace(/\\"/g, '"'), fields: (m[3] || "").split(",").map((x) => x.replace(/["\s]/g, "")).filter(Boolean) });
  }
  if (!out.length && RULE_CODES.test(s)) out.push({ code: (s.match(RULE_CODES) || [])[0], message: s.replace(/^.*?(FIELD_CUSTOM_VALIDATION_EXCEPTION|REQUIRED_FIELD_MISSING)[":,\s]*/, "").slice(0, 200), fields: [] });
  return out;
}
export const isRuleError = (errs) => (errs || []).some((e) => RULE_CODES.test(e.code));

// 入力規則の式で「空なら止める」と見ている項目。ISBLANK(x)・ISNULL(x)・ISBLANK(TEXT(x))・LEN(x)=0・ISPICKVAL(x,"")・TEXT(x)="" を読む
//   （商談の入力規則を読む mcRequiredFromRules と同じ読み方に、選択リストの書き方を足した）
export function blankFieldsOf(formula) {
  const f = String(formula || ""); const out = new Set();
  const pats = [
    /(?:ISBLANK|ISNULL)\(\s*(?:TEXT\(\s*)?([A-Za-z0-9_]+)\s*\)?\s*\)/gi,
    /LEN\(\s*(?:TEXT\(\s*)?([A-Za-z0-9_]+)\s*\)?\s*\)\s*(?:=\s*0|<\s*1)/gi,
    /ISPICKVAL\(\s*([A-Za-z0-9_]+)\s*,\s*["']{2}\s*\)/gi,
    /TEXT\(\s*([A-Za-z0-9_]+)\s*\)\s*=\s*["']{2}/gi,
  ];
  for (const p of pats) for (const m of f.matchAll(p)) if (m[1] && !BLOCK.has(m[1])) out.add(m[1]);
  return [...out];
}

// 断られた返事から、空で止まった項目の候補を集める（返事の fields ＋ 文言が同じ入力規則の式・エラーを出す項目）
export function neededFields(errs, rules = []) {
  const out = new Map();   // api → 止めた入力規則の文言
  for (const e of errs || []) {
    if (!RULE_CODES.test(e.code)) continue;
    for (const f of e.fields || []) if (!BLOCK.has(f)) out.set(f, out.get(f) || e.message);
    const em = norm(e.message);
    if (!em) continue;
    for (const r of rules) {
      const rm = norm(r.message); if (!rm) continue;
      // 返事は300字で切れることがあるので、どちらかが頭から一致すればその入力規則とみなす
      if (!(rm === em || (em.length >= 6 && (rm.startsWith(em) || em.startsWith(rm))))) continue;
      for (const f of [...blankFieldsOf(r.formula), r.displayField].filter(Boolean)) if (!BLOCK.has(f)) out.set(f, out.get(f) || r.message);
    }
  }
  return out;
}

// SF の今の値が空か（選択リストの空・空白だけの文字も空とみなす）
const blank = (v) => v == null || (typeof v === "string" && !v.trim());

// 1つの項目に入れる値を決める。SF の項目の定義（describe）に合う値だけを返す。合わなければ null
export function fitValue(field, v, { today = "" } = {}) {
  if (!field) return null;
  const t = field.type;
  if (t === "date") return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : today || null;
  if (t === "datetime") return v ? String(v) : today ? `${today}T09:00:00+09:00` : null;
  if (v == null || v === "") return null;
  if (t === "picklist") {
    const ok = (field.picklistValues || []).filter((x) => x.active !== false).map((x) => x.value);
    return ok.includes(String(v)) ? String(v) : null;
  }
  if (t === "multipicklist") {
    const ok = new Set((field.picklistValues || []).filter((x) => x.active !== false).map((x) => x.value));
    const parts = String(v).split(";").map((x) => x.trim()).filter((x) => ok.has(x));
    return parts.length ? parts.join(";") : null;
  }
  if (["double", "int", "percent", "currency"].includes(t)) { const n = Number(nfkc(v).replace(/[,，人名]/g, "")); return Number.isFinite(n) ? (t === "int" ? Math.round(n) : n) : null; }
  const s = String(v).trim(); if (!s) return null;
  if (t === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return null;
  return field.length ? s.slice(0, field.length) : s;
}

// 画面から来た「入れた値」を、書いてよい項目・型に合う値だけにする（項目名は SF の定義にあるものだけ）
//   日付は今日で埋めない（人が空のまま送ったら、空のまま＝もう一度聞く）
export function cleanFills(fills, fieldsByName) {
  const out = {};
  for (const [k, v] of Object.entries(fills || {})) {
    const f = fieldsByName.get(String(k)); if (!f || BLOCK.has(f.name) || !f.updateable || !OK_TYPES.has(f.type)) continue;
    const val = fitValue(f, v); if (val != null) out[f.name] = val;
  }
  return out;
}

// 画面に出す1項目（入力欄を作るのに要るもの）
export function askItem(f, why, auto) {
  return { api: f.name, label: f.label || f.name, type: f.type, length: f.length || 0, why: String(why || "").slice(0, 160),
    options: ["picklist", "multipicklist"].includes(f.type) ? (f.picklistValues || []).filter((x) => x.active !== false).map((x) => ({ value: x.value, label: x.label || x.value })) : [],
    value: auto ? auto.value : "", src: auto ? auto.src : "" };
}

// 状況を書く。断られたら空の項目を埋めて書き直す。
//   deps: update(fields) → SF に書く / readLead(apis) → その項目の SF の今の値 / describe() → Lead の項目の定義 / rules() → Lead の入力規則
//   known: { api: { value, src } } 架電の記録・会社の情報から分かっている値（関数なら、断られたときに初めて呼ぶ＝通るときは DB を読まない） / fills: 画面で入れた値 / ask: 足りないときに入力欄を返すか（自動の変更では false）
//   返すのは { ok:true, filled:[{api,label,value,src}] } か { ok:false, need:[…], why } 。入力規則以外で断られたら投げる
export async function writeStatusWithFill(status, deps, { known = {}, fills = {}, ask = true, today = "" } = {}) {
  let extra = {}; const srcOf = {};
  let defs = null; const byName = async () => { if (!defs) defs = new Map(((await deps.describe()).fields || []).map((f) => [f.name, f])); return defs; };
  if (fills && Object.keys(fills).length) { extra = cleanFills(fills, await byName()); for (const k of Object.keys(extra)) srcOf[k] = "入力"; }
  let rules = null, kn = null;
  const getKnown = async () => kn || (kn = (typeof known === "function" ? await known() : known) || {});
  for (let round = 0; round < MAX_ROUND; round++) {
    try {
      await deps.update({ ...extra, Status: status });
      const d = Object.keys(extra).length ? await byName() : new Map();
      return { ok: true, filled: Object.entries(extra).map(([api, value]) => ({ api, label: (d.get(api) || {}).label || api, value: String(value), src: srcOf[api] || "" })) };
    } catch (e) {
      const errs = parseSfErrors(e.message);
      if (!isRuleError(errs)) throw e;
      // 入力規則の式は、返事に項目が無いとき（画面の上に出すエラー）に要る。読めなくても返事の fields だけで進める
      if (!rules && errs.some((x) => RULE_CODES.test(x.code))) rules = await deps.rules().catch(() => []);
      const want = neededFields(errs, rules || []);
      const d = await byName();
      const apis = [...want.keys()].filter((a) => { const f = d.get(a); return f && f.updateable && OK_TYPES.has(f.type) && !(a in extra); });
      const why = errs.filter((x) => RULE_CODES.test(x.code)).map((x) => x.message).filter(Boolean).join(" ／ ").slice(0, 300);
      if (!apis.length) {
        const tried = [...want.keys()].some((a) => a in extra);
        const err = new Error(tried ? `入れた値でも SF の決まり（入力規則）で断られました：${why}` : `SF の決まり（入力規則）で断られました：${why || "理由が読めませんでした"}。埋める項目を特定できなかったので、SF の画面で足りない項目を入れてから変えてください`);
        err.rule = true; throw err;
      }
      const cur = await deps.readLead(apis).catch(() => ({}));
      const empty = apis.filter((a) => blank(cur[a]));
      // 空でないのに止められた＝空かどうかでは無い決まり（値の組み合わせなど）。埋めても通らないので理由を返す
      if (!empty.length) { const err = new Error(`SF の決まり（入力規則）で断られました：${why}`); err.rule = true; throw err; }
      const need = []; const K = await getKnown();
      for (const a of empty) {
        const f = d.get(a); const k = K[a];
        const v = fitValue(f, k ? k.value : null, { today });
        if (v != null) { extra[a] = v; srcOf[a] = k && k.value != null && k.value !== "" ? k.src : "今日の日付"; }
        else need.push(askItem(f, want.get(a)));
      }
      if (need.length) {
        if (!ask) { const err = new Error(`SF の決まりで要る項目が空です：${need.map((n) => n.label).join("・")}（${why}）`); err.rule = true; throw err; }
        // 自動で決めた値も一緒に見せて、直せるようにする（何も書かないまま返す）
        const auto = Object.keys(extra).filter((a) => srcOf[a] !== "入力").map((a) => askItem(d.get(a), want.get(a), { value: String(extra[a]), src: srcOf[a] }));
        return { ok: false, need: [...need, ...auto], why };
      }
    }
  }
  const err = new Error("SF の決まりで何度か断られました。SF の画面で足りない項目を確かめてください"); err.rule = true; throw err;
}
