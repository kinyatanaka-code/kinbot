# 退勤時の引き継ぎ（/handoff・/resume）

会社のPCで作業途中のまま帰り、家のPCで続きをやるための道具。
Claude Code の会話履歴はPCをまたげないので、**メモ（`.handoff/HANDOFF.md`）と作業状態の保存**で橋渡しする。

| 道具 | 役割 | どこ |
|---|---|---|
| `/handoff`（スキル） | worktree のエージェントが、直前の会話から引き継ぎメモを書く | `.claude/skills/handoff/SKILL.md` |
| `/resume`（スキル） | 家のエージェントがメモを読み、環境を確かめ、要点と次の一手を示す | `.claude/skills/resume/SKILL.md` |
| `handoff.ps1` | 全 worktree のメモを書かせ、作業状態を `handoff/<ブランチ名>` に保存する（退勤側） | `scripts/handoff/handoff.ps1` |
| `resume.ps1` | 保存から worktree を作り、未コミットの状態まで再現する（家のPC側） | `scripts/handoff/resume.ps1` |

PowerShell 5.1（Windows 標準）で動く。pwsh 7 でも動く作りだが、Windows 以外では未確認。

## 退勤側（毎日 20:00 の自動実行）

```
powershell -NoProfile -ExecutionPolicy Bypass -File <kinbot のフォルダ>\scripts\handoff\handoff.ps1
```

- 先に `-DryRun` を付けて実行すると、何も変えずに「何をするか」だけ出る。
- 絞るときは `-Only '*refactor-lists*'`（パス・ブランチ名のワイルドカード）。
- 結果は画面と `%LOCALAPPDATA%\kinbot-handoff\logs\handoff-日時.log` に出る。終了コードは 0=すべて成功／1=NG あり／2=実行できず（多重起動など）。

やること（worktree ごと）：

1. `git worktree list` で全 worktree を数える。**未コミットの変更も未 push のコミットも無いものは飛ばす。**
2. エージェントが動いている worktree は**触らない**（Orca が working／その worktree の中で起動した会話が直近 15 分以内に動いた）。結果一覧に「手動で /handoff を」と出す。
   Codex など Claude 以外のエージェントがいる worktree も、同じく「手動で /handoff を」と出す（自動化できない）。
3. 動いていない worktree では、**その worktree の会話を探して**、新しい claude にメモを書かせる。
   - 会話の探し方：直近 14 日の会話（`~/.claude/projects/*/*.jsonl`、Orca のプロファイルの projects も）のうち、
     その worktree のパスがいちばん多く出てくるもの（その 2 割以上出てくる会話の中で、いちばん新しいもの）。
     エージェントは本体フォルダ（`Desktop/kinbot/kinbot` など）で起動して、絶対パスで別の worktree を直すことが多いので、
     「worktree のフォルダの会話」だけを見ると見つからない（12/9・12/11 の本番はそれで全部「会話履歴なし」になった）。
   - 書かせ方：会話のうち、その worktree に関係するところ（パスが出てくる前後）と最初の依頼を抜き出し、
     `.claude/skills/handoff/SKILL.md` の手順と、いまの git の状態と一緒に一時ファイルで渡す。
     元の会話には触らない（`--resume` も `--continue` もしない）ので、動いている会話の横でも安全。メモを書く会話は残さない（`--no-session-persistence`）。
   - 書かずに返事だけ返したときは、返事の中のメモ（`# 引き継ぎメモ` から）をスクリプトがファイルにする。
   - 権限は `dontAsk`：許可した操作（読む・調べる・`.handoff/` に書く・読み取りの git）以外は聞かずに拒否するので、無人でも止まらない。
   - MCP は読み込まない（起動を早く、余計な外部アクセスを避ける）。1回 300 秒・3 ドルまで。失敗しても次の worktree へ進む。
   - 会話が見つからない worktree では、git の状態だけから作る簡易メモ（`.handoff/HANDOFF.auto.md`）で保存する。
4. 作業状態を WIP コミットにして `origin` の **`handoff/<ブランチ名>`** に push する（下の「push 方式」）。

## push 方式と理由（決定済み）

- 保存先は**別ブランチ `handoff/<元のブランチ名>`**。`main`／`master`・元のブランチ・PR のブランチには**一切 push しない**（`refs/heads/handoff/` 以外には行けないよう、スクリプトで固定）。
- コミットは**一時的な索引（`GIT_INDEX_FILE`）**で作る。作業フォルダ・本物の索引・HEAD・元のブランチは1文字も変わらない（元どおりに戻すのではなく、そもそも触らない。実行の前後で `git status` と HEAD が同じことを毎回確かめて、違えば警告する）。
- **force push はしない。** 前回の `handoff/<ブランチ>` を親に入れて「追加」で積むので、普通の push で通る。同じ内容なら「更新なし」で何もしない。
- 保存の中身は、追跡中のファイル＋まだ追跡していないファイル＋`.handoff/HANDOFF.md`（エージェントのメモ）＋`.handoff/HANDOFF.auto.md`（簡易メモ）。
- 入れないもの（`.gitignore` に頼らず、スクリプト側でも除外し、できあがりをもう一度確かめる）：`.env`・`.env.*`・`*.pem`・`*.key`・`*.p12`・`*.pfx`・`credentials*.json`・`service-account*.json`・`id_rsa` 類・`.npmrc`・`.netrc`・`.claude/settings.local.json`・`node_modules`・`*.log`・`dev/demo/.data`。
  できあがりに上の名前が混ざる、または 20MB を超えるファイルがあるときは、その worktree は保存せず NG にする。
- **だから、家のPCには `.env` が無い。** `.env` に必要な環境変数の「名前」はメモの「前提」に書かれる。値は人が入れる。
- 1 回目は、未 push のコミットを持つ worktree の分だけ `handoff/*` が一度に増える。2 回目以降は、変化した worktree だけ増える。

## 家のPC側

最初にやること（1回だけ）：kinbot を clone して `origin` を確かめ、Orca にそのリポを追加する。`claude` と `node` を入れる。

毎回：

```
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\resume.ps1                         # 保存の一覧
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\resume.ps1 -Branch <元のブランチ名>   # 再開
```

1. 保存を取り込み、worktree を作る（Orca が使えれば Orca の worktree として。使えなければ git の worktree）。
   ブランチは**元のコミットの位置**、変更は**未コミットの変更**として再現される。
2. 画面の案内どおり：`npm install`（worktree には `node_modules` が無い。`package-lock.json` が変わっても上げない）→
   `.env` を作る（名前はメモの「前提」）→ Orca でその worktree を開いてエージェントに **`/resume`**。
3. 同じブランチの worktree が既にあるとき（翌朝、会社のPCに戻ったとき）は、手元がきれいなら `-Update` で更新できる。変更があるときは触らず止まる。

## WIP コミットとメモを main に混ぜない

- WIP コミットは `handoff/*` にしか無い。再開すると、作業ブランチは**元のコミットの位置に戻され**、WIP コミットはブランチの履歴に入らない。
  だから、普通に `git add`／`commit`／`bash dev/safe-push.sh` をしても、WIP コミットは混ざらない。
- **`handoff/*` ブランチからは PR を作らない・マージしない。** 間違って作りそうなら、PR の元ブランチ名が `handoff/` で始まっていないか見る。
- `.handoff/` は `.gitignore` に入っている（メモは普通のコミットに入らない）。`git add -f .handoff` はしない。
- PR の前に履歴を確かめる：`git log --oneline origin/main..HEAD` に `chore(handoff): WIP` が出たら混ざっている。
  出たら、その WIP コミットだけを外すか、`git rebase -i origin/main` で squash して消す（push する前に）。
- 不要になった `handoff/*` は、GitHub の Branches 画面か `git push origin --delete handoff/<名前>` で消してよい。

## 止まったとき

| 症状 | 見るところ |
|---|---|
| 結果が `NG: 時間切れ` | `-ClaudeTimeoutSec 600` |
| `NG: メモが書かれませんでした` | ログの末尾に claude の出力が出る。手動でそのエージェントに `/handoff` |
| `claude` が見つからない | `Get-Command claude`。PATH に `~/.local/bin` が入っているか |
| 会話履歴が見つからない | 直近 `-SessionDays`（既定 14）日の会話だけ探す。古い作業なら `-SessionDays 30`。設定フォルダは `-ConfigDir` で指定もできる |
| `リモートに接続できません` | `git ls-remote origin` が通るか（GitHub のログイン。無人実行では入力を求めず失敗する） |
| 別の handoff が実行中 | `%LOCALAPPDATA%\kinbot-handoff\handoff.lock`（3 時間で無効） |
