// 「LINE友達採用アカウント」の調査表（CSV）から、公式 LINE を採用に使っている会社だけを取り出す。
//   使い方：node dev/mc_line_csv.mjs <CSVのパス> [出力JSONのパス]
//   出力は /api/mccall/cuts/line-import（管理者）にそのまま渡せる { rows: [{ company, names, url, why }] }。
// なぜ手で選ばず機械で選ぶか：調査表は ATS の列が「公式LINE」でも、メモに「企業の採用LINEではなく媒体」
//   「特定できず」と書いた行が混ざる。媒体のLINEを「その会社が使っている」と数えると切り口が嘘になるため、
//   落とした行は理由つきで必ず画面に出し、人が見て確かめられるようにする。
import fs from "node:fs";

// 引用符つきの CSV を読む（メモに改行・カンマが入る）
export function parseCsv(t) {
  const rows = []; let r = [], c = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { r.push(c); c = ""; }
    else if (ch === "\n") { r.push(c); rows.push(r); r = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows;
}

// 会社の LINE ではないと書いてある行（媒体・就活支援）、LINE と会社が同じ会社か未確認の行は、正式名があっても入れない
const NOT_COMPANY = /企業の採用LINEではなく|LINEではなく|就活支援サービス|同一性[^。/]*未確認|店舗(の)?LINEの可能性|通販ストアのLINEの可能性/;
// 「会社を特定できず」は、正式名が書いてあれば「公式サイトの URL を特定できず」の意味なので入れてよい。正式名が無いときだけ落とす
const NO_ID = /特定できず|会社を特定/;
// 「ATS」の列に出ない、メモに書かれた採用での LINE 利用（例：LINE公式(@xxxx)の応募フォーム）
const LINE_IN_MEMO = /LINE公式\s*[(（]@|公式LINE\s*[(（]@|公式LINE[^。/]{0,12}(?:からも)?エントリー可/;

// 会社名の候補：メモの「正式名: 〜 /」を最優先（調査表の企業名は「2028」「新卒採用」などの飾りが付く）
function namesOf(name, memo) {
  const out = [];
  const m = String(memo).match(/正式名\s*[:：]\s*([^/／\n]+?)\s*(?:[/／]|$)/);
  if (m) out.push(m[1].trim());
  const n = String(name).replace(/[（(][^）)]*[）)]/g, (s) => (/株|有/.test(s) ? s : "")).replace(/20\d{2}(?:年?卒)?|新卒採用|採用担当|採用|【.*?】|＠.*$/g, "").trim();
  if (n) out.push(n);
  return [...new Set(out)];
}

export function pickLineRows(rows) {
  const keep = [], skip = [];
  for (const x of rows.slice(1)) {
    const [name = "", ats = "", , memo = "", hp = ""] = x;
    if (!name.trim()) continue;
    const inAts = /LINE/i.test(ats), inMemo = LINE_IN_MEMO.test(memo);
    if (!inAts && !inMemo) continue;                       // LINE の話ではない行
    if (/^推定/.test(ats.trim())) { skip.push({ name, why: "ATS欄が「推定」（LINE応募かは未確認）" }); continue; }
    if (NOT_COMPANY.test(memo)) { skip.push({ name, why: "会社の採用LINEではない／同じ会社か未確認" }); continue; }
    if (!/正式名\s*[:：]/.test(memo) && NO_ID.test(memo)) { skip.push({ name, why: "会社を特定できていない（正式名なし）" }); continue; }
    const names = namesOf(name, memo);
    if (!names.length) { skip.push({ name, why: "会社名が読めない" }); continue; }
    keep.push({ company: name.trim(), names, url: /^https?:/.test(hp.trim()) ? hp.trim().slice(0, 200) : "", why: inAts ? ats.trim().slice(0, 60) : "メモに公式LINEの応募導線" });
  }
  return { keep, skip };
}

if (process.argv[1] && process.argv[1].endsWith("mc_line_csv.mjs")) {
  const [, , src, dst] = process.argv;
  if (!src) { console.error("使い方：node dev/mc_line_csv.mjs <CSVのパス> [出力JSONのパス]"); process.exit(1); }
  const { keep, skip } = pickLineRows(parseCsv(fs.readFileSync(src, "utf8")));
  console.log(`公式LINEを採用に使っている会社：${keep.length}社／除いた行：${skip.length}`);
  for (const s of skip) console.log(`  除外：${s.name}（${s.why}）`);
  if (dst) { fs.writeFileSync(dst, JSON.stringify({ rows: keep }, null, 1)); console.log(`書き出し：${dst}`); }
}
