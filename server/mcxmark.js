// MOCHICALL：SF・アポ・企業調査・ASUMO から足す「外の印」の決まり（2026-11-29 福井さん「切り口の足りないデータを埋める」）
//
// なぜ作ったか：
//   「切り口で見る」の 失注の次回アクション日・リスケ・公式 LINE・採用イベント・インテント は、本番に材料が無くて「まだ無い」だった。
//   材料は SF の項目の読み直し（夜1回・mcsfsync.js）・MOCHICALL のアポの記録・企業調査（mcresearch.js）・ASUMO にあるので、
//   それを1件ずつ「切り口の値」にそろえて mc_call_leads.xd に持つ（DB に書くのは mcxdata.js）。
//   切り口（mccuts.js）とアポ確率（mcapo.js）が同じ値を使うように、決まりはここ1か所にまとめる。
// DB も通信も使わない関数だけにして、node で直接試せるようにしている（mcapo.js と同じ作り）。

const nk = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const DAY = 86400e3;
const ym = (t) => { const d = new Date(t + 9 * 3600e3); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
const jstDay = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);

// 値の名前（画面の切り口にそのまま出す）
export const XV = {
  unknownSf: "分からない（SF 未連携）",
  none: "なし",
};

// ---- 失注の次回アクション日（SF Lostopp_nextaction__c）----
//   入力ミス（2030〜2124年など）は「入力ミスの疑い」に分ける。3年より先・2000年より前を入力ミスとみなす
//   （FS が追う失注は「今日〜2年以内」なので、3年より先に置く理由が無いため）
export const LOST_NEXT_ORDER = ["過ぎた", "今月", "1〜3か月後", "4〜12か月後", "1〜2年後", "2〜3年後", "入力ミスの疑い", XV.none, XV.unknownSf];
export function lostNextOf(v, now = Date.now()) {
  const s = String(v || "").slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00+09:00`); if (!Number.isFinite(t)) return null;
  if (t > now + 3 * 365 * DAY || t < Date.UTC(2000, 0, 1)) return { st: "入力ミスの疑い", d: s };
  if (s < jstDay(now)) return { st: "過ぎた", d: s };
  const m = ym(t) - ym(now);
  return { st: m <= 0 ? "今月" : m <= 3 ? "1〜3か月後" : m <= 12 ? "4〜12か月後" : m <= 24 ? "1〜2年後" : "2〜3年後", d: s };
}

// ---- 採用イベントの参加（SF のキャンペーンメンバー。sfx._cm）----
//   参加状況の言葉はキャンペーンごとに違うので、言葉で分ける。「参加」「出席」「来場」などは参加、
//   「欠席」「不参加」「キャンセル」「申込」などは申込のみ。言葉で決まらないときは SF の「応答済み」の印で決める
export const EVENT_ORDER = ["参加（半年以内）", "参加（半年より前）", "申込のみ", "参加の記録なし", XV.unknownSf];
const ATTEND = /参加|出席|来場|来訪|視聴|attend|responded|応答/i, NOT_ATTEND = /不参加|欠席|未参加|キャンセル|辞退|申込|申し込|登録|招待|送信|no.?show|cancel|sent|invited|registered/i;
export function attendedOf(m) {
  const s = nk(m && m.st);
  if (s && NOT_ATTEND.test(s)) return false;
  if (s && ATTEND.test(s)) return true;
  return !!(m && m.r);
}
export function eventOf(cm, now = Date.now()) {
  if (!Array.isArray(cm)) return null;
  if (!cm.length) return { st: "参加の記録なし" };
  const xs = cm.map((m) => ({ ...m, a: attendedOf(m), t: Date.parse(String(m.d || "")) || 0 })).sort((a, b) => b.t - a.t);
  const hit = xs.find((m) => m.a) || xs[0];
  const st = hit.a ? (hit.t && now - hit.t <= 183 * DAY ? "参加（半年以内）" : "参加（半年より前）") : "申込のみ";
  return { st, n: nk(hit.n).slice(0, 80), d: String(hit.d || "").slice(0, 10), k: cm.length };
}

// ---- リスケの印 ----
//   apos：MOCHICALL のアポの記録（新しい順）[{ at: アポの日時, moved: 日程を直した回数, c: 記録した日時 }]
//   rmemo：最後のアポより後に「リスケ」「日程の変更」などと書いた記録の日時（アポではない記録）
//   smart：kinbot のアポ（MOCHICA）で「リスケ」で外れたもの { st: "新しい日程あり"|"日程未確定", at }
//   lost：SF の失注理由（大・中）の言葉
export const RESCH_ORDER = ["新しい日程あり", "日程未確定", "リスケで未商談", "リスケなし"];
export const RESCH_MEMO_RE = "リスケ|日程(の|を)?(変更|再調整|調整し直|延期)|延期|日程未定";
export function reschOf({ apos = [], rmemo = null, smart = null, lost = [], now = Date.now() } = {}) {
  const a = (apos || [])[0];
  const aAt = a && a.at ? Date.parse(a.at) : NaN, aC = a && a.c ? Date.parse(a.c) : NaN;
  const mAt = rmemo ? Date.parse(rmemo) : NaN;
  // アポのあとで「リスケ」と記録し、そのあと新しいアポが無い＝日程が決まっていない
  if (Number.isFinite(mAt) && (!Number.isFinite(aC) || mAt > aC) && a) return { st: "日程未確定", at: new Date(mAt).toISOString(), by: "MOCHICALL の記録" };
  if (a && Number(a.moved) > 0 && Number.isFinite(aAt) && aAt > now) return { st: "新しい日程あり", at: new Date(aAt).toISOString(), by: "MOCHICALL のアポ" };
  if (smart && smart.st) return { st: smart.st, at: smart.at || null, by: "kinbot のアポ" };
  if ((lost || []).some((x) => /リスケ/.test(nk(x)))) return { st: "リスケで未商談", by: "SF の失注理由" };
  return null;
}
// kinbot のアポの予定名（「初回 株式会社〇〇 様」「【MO】〇〇／△△」）から会社名を取り出す（db.js の apoCoKeyOfLabel と同じ切り方）
export function companyOfApoLabel(label) {
  let t = nk(label).replace(/【[^】]*】/g, "").replace(/^\s*(初回|再商談)\s*/, "");
  t = t.split(/[/／]/)[0].replace(/\s+\S*(様|さん)\s*$/, "").replace(/(様|さん)\s*$/, "").trim();
  return t;
}

// ---- 公式 LINE の利用（企業調査で見つけたもの。research.line）----
//   架電で聞いた答え（ヒアリング⑪⑫）は聞いたその日から効くよう、切り口の式の側で先に見る（mccuts.js）
export const LINE_ORDER = ["LINE を使っている（聞いた）", "公式 LINE あり（企業調査）", "使っていない（聞いた）", "見つからない（企業調査）", "分からない"];
export function lineOf(research, hearing) {
  const h = hearing || {}, r = (research && research.line) || null;
  if (h.line === "利用している" || h.atsLine === "連携している") return "LINE を使っている（聞いた）";
  if (r && r.st === "あり") return "公式 LINE あり（企業調査）";
  if (h.line === "利用していない" || h.atsLine === "連携していない") return "使っていない（聞いた）";
  if (r && r.st === "なし") return "見つからない（企業調査）";
  return null;
}
// 公式サイトの HTML・検索結果から、LINE 公式アカウントのリンクを探す（AI は使わない。言葉とリンクの形だけ）
const LINE_URL = /https?:\/\/(?:lin\.ee|page\.line\.me|line\.me\/R\/ti\/p|line\.me\/ti\/p)\/[^\s"'<>)]+/i;
export function lineInHtml(html) {
  const s = String(html || ""); const m = s.match(LINE_URL);
  if (m) return m[0].slice(0, 200);
  // リンクが画像やボタンの裏にあって URL が拾えなくても、「LINE公式アカウント」「LINE で友だち追加」の言葉があればあり
  if (/LINE\s*公式\s*アカウント|LINE\s*@|LINEで?\s*友だち追加|LINE\s*友だち登録/i.test(s.replace(/<[^>]+>/g, " "))) return "（公式サイトに LINE の友だち追加の案内）";
  return "";
}

// ---- 採用人数（架電で聞いた目標 → SF の採用人数 Number_of_hires__c）----
export const HIRES_ORDER = ["1〜2名", "3〜5名", "6〜10名", "11〜20名", "21名以上", "分からない"];
export function hiresBucket(n) { const v = Number(n); if (!(v > 0)) return null; return v <= 2 ? "1〜2名" : v <= 5 ? "3〜5名" : v <= 10 ? "6〜10名" : v <= 20 ? "11〜20名" : "21名以上"; }
export function hiresOf(hearing, sfx) {
  const h = parseInt(String((hearing || {}).target ?? "").replace(/[^0-9]/g, ""), 10);
  if (h > 0) return { st: hiresBucket(h), by: "架電" };
  const s = parseFloat(String((sfx || {}).Number_of_hires__c ?? "").replace(/[^0-9.]/g, ""));
  if (s > 0) return { st: hiresBucket(s), by: "SF" };
  return null;
}

// ---- ASUMO のインテント（1社ぶん）----
//   ASUMO（lib/signals/triggers.ts）と同じ帯：70点以上「窓が開いている」・40点以上「予兆あり」・それ未満「静か」
export const INTENT_ORDER = ["窓が開いている", "予兆あり", "静か", "ASUMO に無い会社"];
export const intentBand = (score) => (score >= 70 ? "窓が開いている" : score >= 40 ? "予兆あり" : "静か");
// ASUMO から来た1件 → { name, score, band, triggers:[名前], at }。名前の無いものは null
export function intentNorm(it) {
  if (!it || typeof it !== "object") return null;
  const name = nk(it.name || it.company || it.companyName || it.company_name || "").slice(0, 200); if (!name) return null;
  const score = Math.max(0, Math.min(100, Number(it.score ?? it.intentScore ?? 0) || 0));
  const bands = ["窓が開いている", "予兆あり", "静か"]; const b = nk(it.band || it.intentBand || "");
  const tr = (Array.isArray(it.triggers) ? it.triggers : Array.isArray(it.kinds) ? it.kinds : Array.isArray(it.hits) ? it.hits : [])
    .map((x) => nk(typeof x === "string" ? x : x && (x.label || x.name || x.kind)).slice(0, 40)).filter(Boolean);
  const at = String(it.at || it.latestAt || it.observedAt || "").slice(0, 30);
  return { name, score, band: bands.includes(b) ? b : intentBand(score), triggers: [...new Set(tr)].slice(0, 9), at: Date.parse(at) ? new Date(Date.parse(at)).toISOString() : null };
}
