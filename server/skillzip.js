// Claude のスキル（kinbot につなぐ）を zip にする（2026-11-18 田中さん「コネクタを使わずに kinbot とつなぎたい。マネージャーの Claude はカスタムコネクタが制限されている」）。
//   新しいライブラリを足さないため、zip は「圧縮しない形（store）」で自分で組み立てる。中身は数KBなので圧縮しなくて困らない
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// files: [{ name: "kinbot/SKILL.md", data: Buffer|string }]
export function makeZip(files) {
  const locals = [], centrals = []; let off = 0;
  const now = new Date(); const dtime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const ddate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"); const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8"); const crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dtime, 10); lh.writeUInt16LE(ddate, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dtime, 12); ch.writeUInt16LE(ddate, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38); ch.writeUInt32LE(off, 42);
    centrals.push(ch, name);
    off += lh.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, end]);
}

// その人専用の合言葉を入れたスキルの zip を作る
export function buildKinbotSkillZip({ base, token, who }) {
  const skill = fs.readFileSync(path.join(HERE, "skill", "SKILL.md"), "utf8");
  const py = fs.readFileSync(path.join(HERE, "skill", "kinbot.py"), "utf8");
  const cfg = JSON.stringify({ base, token, who, note: "この合言葉はあなた専用です。人に渡さないでください。無効にするときは kinbot の設定 → 連携 → Claude から" }, null, 2);
  return makeZip([
    { name: "kinbot/SKILL.md", data: skill },
    { name: "kinbot/config.json", data: cfg },
    { name: "kinbot/scripts/kinbot.py", data: py },
  ]);
}

// Claude Code にスキルを入れるためのスクリプト（2026-12-08 田中さん「Claudeコードからスキル設定できるようにして」）。
//   ~/.claude/skills/kinbot に SKILL.md・config.json（合言葉）・scripts/kinbot.py を書く。
//   Mac・Linux は sh（ヒアドキュメント）、Windows は PowerShell（base64 で書く。改行や記号の取りちがえを防ぐため）
export function buildKinbotSkillInstaller({ base, token, who, win }) {
  const skill = fs.readFileSync(path.join(HERE, "skill", "SKILL.md"), "utf8");
  const py = fs.readFileSync(path.join(HERE, "skill", "kinbot.py"), "utf8");
  const cfg = JSON.stringify({ base, token, who, note: "この合言葉はあなた専用です（Claude Code 用）。人に渡さないでください。無効にするときは kinbot の設定 → 連携 → Claude から" }, null, 2);
  const files = [["SKILL.md", skill], ["config.json", cfg], ["scripts/kinbot.py", py]];
  if (win) {
    const b64 = (t) => Buffer.from(t, "utf8").toString("base64");
    return [
      "$ErrorActionPreference = 'Stop'",
      "$D = Join-Path $HOME '.claude\\skills\\kinbot'",
      "New-Item -ItemType Directory -Force -Path (Join-Path $D 'scripts') | Out-Null",
      "$enc = New-Object System.Text.UTF8Encoding $false",
      ...files.map(([n, t]) => `[IO.File]::WriteAllText((Join-Path $D '${n.replace("/", "\\")}'), [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(t)}')), $enc)`),
      "Write-Host \"kinbot のスキルを入れました：$D\"",
      "Write-Host 'Claude Code を開き直して「kinbot で今月の受注を教えて」のように話しかけてください（python が要ります）'",
    ].join("\r\n") + "\r\n";
  }
  const out = ["#!/bin/sh", "set -e", 'D="$HOME/.claude/skills/kinbot"', 'mkdir -p "$D/scripts"'];
  files.forEach(([n, t], i) => {
    const tag = `KINBOT_SKILL_EOF_${i}`;
    out.push(`cat > "$D/${n}" <<'${tag}'`, t.replace(/\n?$/, ""), tag);
  });
  out.push('chmod 600 "$D/config.json"', 'echo "kinbot のスキルを入れました：$D"', 'echo "Claude Code を開き直して「kinbot で今月の受注を教えて」のように話しかけてください"');
  return out.join("\n") + "\n";
}

// Claude チャットで読む（読み取り専用）スキル（2026-12-09 田中さん「組織の通信の許可に引っかからないウェブを読む道具で、合言葉入りの URL から kinbot の数字を読ませるスキルを作って。許可はもらった」）。
//   チャットのスキルのコードは組織の通信許可で止まるので、Claude の「ウェブを読む」道具で、その人専用の読み取り URL（/r/<鍵>/…）を読ませる。
//   読む道具だけ（書き換えはできない）・1人1つ・作り直すと前の URL は止まる・読んだ記録はサーバーに残る
export function buildKinbotChatSkillZip({ base, key, who }) {
  const u = `${base}/r/${key}`;
  const md = `---
name: kinbot-read
description: ネオキャリアの kinbot・kincall・kinXs・SHOBO（MOCHICA の商談・MOCHICALL の架電）と Salesforce の最新の数字を読む。架電数・アポ・接続率・お断り理由・商談・議事録・導入企業などを分析するときに使う。読むだけで、書き換えはできない。
---

# kinbot を読む（Claude チャット用・読み取り専用）

このスキルは、コードを動かさずに **ウェブを読む道具（web fetch / ウェブ取得）** で kinbot の最新の数字を読みます。

## 使い方

1. まず、次の URL をウェブを読む道具で開いて、使える道具と引数を見る。
   ${u}/
2. 道具は次の形の URL を開いて呼ぶ。引数はクエリ（?名前=値&…）で渡す。日付は YYYY-MM-DD。
   ${u}/<つなぎ先>/<道具の名前>?引数=値
   - つなぎ先：shobo（MOCHICA・MOCHICALL）、kincall（DOC の架電・アポ）、kinbot（DOC の商談・SF）、kinxs（DOC の導入企業）
   - 例：${u}/shobo/mochicall_report?from=2026-12-01&to=2026-12-08&by=user
   - 例：${u}/shobo/mochicall_call_logs?from=2026-12-08&to=2026-12-08&limit=300
   - 例：${u}/kincall/list_call_stats?from=2026-12-01&to=2026-12-08
3. 返ってくるのは JSON。数字はそのまま使い、自分で作らない。足りなければ別の道具・期間で読み直す。

## 決まり

- 読むだけ。書き換え・SF の更新・リストの変更はできない（頼まれたら、kinbot の画面か Claude Code でと伝える）。
- この URL には ${who} さん専用の鍵が入っている。答えや作ったファイルに URL を書かない。人に渡さない。
- ウェブを読む道具で「この URL は開けない」と断られたら、kinbot の 設定 → 連携 →「Claude チャットで読む」に出ている URL を、チャットに一度貼ってもらうよう頼む。
- 鍵を止めたいときは、kinbot の同じ場所で「無効にする」を押す（作り直しても前の URL は使えなくなる）。
`;
  return makeZip([{ name: "kinbot-read/SKILL.md", data: md }]);
}
