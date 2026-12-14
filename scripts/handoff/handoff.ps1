<#
.SYNOPSIS
  退勤時の引き継ぎ。kinbot の全 worktree について、引き継ぎメモを書かせ、作業状態を別ブランチ handoff/<ブランチ名> に保存する。

.DESCRIPTION
  1. `git worktree list` で全 worktree を数え、変更（未コミット・未 push のコミット）の無いものは飛ばす
  2. エージェントが動いていない worktree では、その worktree のパスを含む直近の会話（.jsonl）を探して要点を抜き出し、
     新しい claude に .claude/skills/handoff の手順と一緒に渡して .handoff/HANDOFF.md を書かせる
     （書かずに返事だけ返したら、その返事をメモにする）
     （動いている最中の worktree は触らない：結果一覧に「手動で /handoff を」と出す）
  3. 作業状態を「WIP コミット」にして origin の handoff/<ブランチ名> へ push する
     - 一時的な索引（インデックス）で作るので、作業フォルダ・本物の索引・HEAD・元のブランチは1文字も変わらない
     - main / master・元のブランチには push しない。force push もしない（前回の handoff を親にして、毎回「追加」で積む）
     - .env・鍵・node_modules などは、除外の指定と、できあがりの確認の二重で入れない
  4. 結果一覧を画面とログファイルに出す

  使い方の例：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\handoff.ps1 -DryRun   # 何も変えず、予定だけ見る
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\handoff.ps1            # 本番（全 worktree）
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\handoff.ps1 -Only '*butterfish*'   # 1つだけ

  終了コード：0=すべて成功（飛ばしたものを含む）／1=NG が1つ以上／2=実行できなかった（多重起動・git が無い など）
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    # 何も変えずに「何をするか」だけ表示する（claude も push もコミットも実行しない）
    [switch]$DryRun,
    # 対象を絞る。worktree のパスかブランチ名に当てはまるワイルドカード（例: *butterfish*）。複数可
    [string[]]$Only,
    # push 先のリモート（名前でも URL でもよい）
    [string]$Remote = 'origin',
    # kinbot のリポ（どの worktree でもよい）。省略すると、このスクリプトのあるリポ
    [string]$RepoDir,
    # 1つの worktree でメモを書かせる最長の時間（秒）。超えたら止めて、次へ進む
    [int]$ClaudeTimeoutSec = 300,
    # 直近この分数以内に会話が動いていた worktree は「稼働中」とみなして触らない
    [int]$ActiveMinutes = 15,
    # 稼働中の判定を無視して、メモも書かせる（試験用。動いているエージェントの横で走るので、本番では使わない）
    [switch]$IgnoreActive,
    # claude を走らせない（git の状態から作る簡易メモだけで保存する）
    [switch]$NoMemo,
    # コミットまで作って push はしない（試験用）
    [switch]$NoPush,
    # メモを書かせるモデル（省略すると claude の既定）
    [string]$Model,
    # 1回のメモに使ってよい上限額（ドル）。会話が長いときの使いすぎ防止
    [double]$MaxBudgetUsd = 3,
    # ログの置き場（省略すると %LOCALAPPDATA%\kinbot-handoff\logs）
    [string]$LogDir,
    # claude の設定フォルダ（会話履歴の場所）を決め打ちする。省略すると自動で探す
    [string[]]$ConfigDir,
    # 1つのファイルがこれより大きいと、その worktree は保存しない（MB）
    [int]$MaxFileMB = 20,
    # 会話を探すのは、直近この日数以内に更新された会話だけ（古い会話まで読むと遅くなるため）
    [int]$SessionDays = 14,
    # worktree のパスがこの回数より少ない会話は「その worktree の会話」とみなさない（一覧で名前が出ただけの会話を拾わないため）
    [int]$MinMentions = 5,
    # 会話を探さないフォルダ（projects の下のフォルダ名のワイルドカード）。全 worktree の名前を並べるボットの会話を拾わないため
    [string[]]$ExcludeSessionDir = @('*orca-bots*'),
    # エージェントに読ませる会話の抜粋の上限（文字数）
    [int]$ExcerptChars = 60000
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Console

$script:Started = Get-Date
$script:LogFile = $null
$script:Results = New-Object System.Collections.ArrayList

function Write-Log {
    param([string]$Text = '')
    Write-Host $Text
    if ($script:LogFile) {
        try { Add-Content -LiteralPath $script:LogFile -Value $Text -Encoding UTF8 } catch { }
    }
}

# ---------------------------------------------------------------- 準備
if (-not $RepoDir) { $RepoDir = Join-Path $PSScriptRoot '..\..' }
$RepoDir = (Resolve-Path -LiteralPath $RepoDir).Path
$repoTop = Get-RepoRoot -StartDir $RepoDir

if (-not $LogDir) { $LogDir = Join-Path (Get-DefaultLogDir) 'logs' }
try {
    if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    $tag = if ($DryRun) { '-dryrun' } else { '' }
    $script:LogFile = Join-Path $LogDir ('handoff-' + $script:Started.ToString('yyyyMMdd-HHmmss') + $tag + '.log')
} catch {
    $script:LogFile = $null
}

# 多重起動の防止（20:00 の自動実行と、手で動かしたものがぶつからないように）
$lockFile = Join-Path (Split-Path -Parent $LogDir) 'handoff.lock'
$haveLock = $false
if (-not $DryRun) {
    try {
        if (Test-Path -LiteralPath $lockFile) {
            $age = (Get-Date) - (Get-Item -LiteralPath $lockFile).LastWriteTime
            $oldPid = 0
            try { $oldPid = [int](Get-Content -LiteralPath $lockFile -TotalCount 1) } catch { }
            $alive = $false
            if ($oldPid -gt 0) { $alive = [bool](Get-Process -Id $oldPid -ErrorAction SilentlyContinue) }
            if ($alive -and $age.TotalHours -lt 3) {
                Write-Log "別の handoff が実行中です（PID $oldPid）。重ねて動かさないので終了します。"
                exit 2
            }
        }
        Set-Content -LiteralPath $lockFile -Value $PID -Encoding ASCII
        $haveLock = $true
    } catch { }
}

Write-Log ('=== handoff 開始 ' + $script:Started.ToString('yyyy-MM-dd HH:mm:ss') + $(if ($DryRun) { '（DryRun：何も変えません）' } else { '' }) + ' ===')
Write-Log "リポ: $repoTop"
Write-Log "push先: $Remote（handoff/<ブランチ名>）"
Write-Log "ログ: $($script:LogFile)"

$claudeExe = Find-Exe 'claude'
if (-not $claudeExe -and -not $NoMemo) { Write-Log '注意: claude コマンドが見つかりません。メモは git の状態から作る簡易版だけになります。' }

# ---------------------------------------------------------------- Orca で動いているエージェント
$orcaMap = @{}
$orcaOk = $false
$orcaExe = Find-Exe 'orca'
if ($orcaExe) {
    try {
        $r = Invoke-Native -File $orcaExe -ArgList @('worktree', 'ps', '--since', '2d', '--json') -TimeoutSec 60
        if ($r.Code -eq 0) {
            $j = Get-JsonObject $r.Out
            $list = Get-Field (Get-Field $j 'result') 'worktrees'
            foreach ($w in $list) {
                $p = Get-NormPath ([string](Get-Field $w 'path'))
                $agents = @()
                foreach ($a in @(Get-Field $w 'agents')) {
                    if ($null -eq $a) { continue }
                    $agents += [pscustomobject]@{ Type = [string](Get-Field $a 'agentType'); State = [string](Get-Field $a 'state') }
                }
                $orcaMap[$p] = [pscustomobject]@{ Status = [string](Get-Field $w 'status'); Agents = $agents }
            }
            $orcaOk = $true
        }
    } catch {
        Write-Log ("注意: Orca の稼働状況を読めませんでした（会話ファイルの更新時刻だけで判定します）: " + $_.Exception.Message)
    }
} else {
    Write-Log '注意: orca コマンドが無いので、稼働中かどうかは会話ファイルの更新時刻だけで判定します。'
}

# ---------------------------------------------------------------- claude の会話履歴の置き場
function Get-ClaudeConfigDirs {
    $dirs = New-Object System.Collections.ArrayList
    $cands = @()
    if ($ConfigDir) { $cands += $ConfigDir }
    $cands += $env:CLAUDE_CONFIG_DIR
    $cands += $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR
    # Orca は、アカウントごとに専用の設定フォルダ（claude-profiles\<id>\home）を使う
    foreach ($base in @($env:APPDATA, (Join-Path $HOME 'Library/Application Support'), (Join-Path $HOME '.config'))) {
        if (-not $base) { continue }
        $pr = Join-Path $base 'orca/claude-profiles'
        if (Test-Path -LiteralPath $pr) {
            foreach ($d in Get-ChildItem -LiteralPath $pr -Directory -ErrorAction SilentlyContinue) {
                $cands += (Join-Path $d.FullName 'home')
            }
        }
    }
    $cands += (Join-Path $HOME '.claude')
    foreach ($c in $cands) {
        if (-not $c) { continue }
        if (-not (Test-Path -LiteralPath (Join-Path $c 'projects'))) { continue }
        $n = Get-NormPath $c
        if (-not ($dirs | Where-Object { (Get-NormPath $_) -eq $n })) { [void]$dirs.Add($c) }
    }
    return @($dirs)
}
$cfgDirs = Get-ClaudeConfigDirs

# なぜ「パスを含む会話」を探すのか：
#   エージェントは worktree の中で起動されるとは限らない。kinbot 本体のフォルダで起動した会話が、
#   絶対パスで別の worktree（wt-xxx など）を直していることが多い（12/9・12/11 の本番で、そういう worktree は全部「会話履歴なし」になった）。
#   そこで、直近の会話ファイルのうち、その worktree のパスがいちばん多く出てくるものを「その worktree の会話」とみなす。
#   Orca のプロファイルの projects は ~/.claude/projects へのリンクのことがあるので、同じ中身を二度読まないよう実体で重複を外す。
$script:SessionFiles = $null
function Get-SessionFiles {
    if ($null -ne $script:SessionFiles) { return $script:SessionFiles }
    $since = (Get-Date).AddDays(-$SessionDays)
    $list = New-Object System.Collections.ArrayList
    $seen = @{}
    foreach ($c in $cfgDirs) {
        $proj = Join-Path $c 'projects'
        $real = $proj
        try { $it = Get-Item -LiteralPath $proj -Force; if ($it.Target) { $real = [string](@($it.Target)[0]) } } catch { }
        $key = Get-NormPath $real
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        foreach ($d in Get-ChildItem -LiteralPath $proj -Directory -ErrorAction SilentlyContinue) {
            if ($ExcludeSessionDir -and (Test-GlobAny -Patterns $ExcludeSessionDir -Values @($d.Name))) { continue }
            # 直下の .jsonl だけ（subagents の下の会話は、親の会話に要点が戻っているので読まない）
            foreach ($f in Get-ChildItem -LiteralPath $d.FullName -Filter '*.jsonl' -File -ErrorAction SilentlyContinue) {
                if ($f.LastWriteTime -lt $since) { continue }
                [void]$list.Add([pscustomobject]@{ ConfigDir = $c; Dir = $d.Name; File = $f.FullName; LastWrite = $f.LastWriteTime })
            }
        }
    }
    $script:SessionFiles = @($list)
    return $script:SessionFiles
}

function Read-SharedText {
    # 動いているエージェントが書き込み中の会話ファイルも読めるよう、書き込みを許したまま開く
    param([string]$Path)
    $fs = $null
    try {
        $fs = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, ([System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete))
        $sr = New-Object System.IO.StreamReader($fs, (New-Object System.Text.UTF8Encoding($false)))
        return $sr.ReadToEnd()
    } catch {
        return $null
    } finally {
        if ($fs) { $fs.Dispose() }
    }
}

function Get-PathNeedles {
    # 会話の中でのパスの書かれ方：C:/a/b、C:\\a\\b（JSON の中では \ が2つになる）、/c/a/b（Git Bash）
    param([string]$WtPath)
    $fw = $WtPath.Replace('\', '/').TrimEnd('/')
    $n = @($fw, $fw.Replace('/', '\\'))
    if ($fw -match '^([A-Za-z]):(/.*)$') { $n += ('/' + $matches[1].ToLowerInvariant() + $matches[2]) }
    return $n
}

function Measure-Mentions {
    # パスが何回出てくるか。kinbot と kinbot-apomail を取り違えないよう、直後が英数字・-・_ のものは数えない
    param([string]$Text, [string[]]$Needles)
    $count = 0
    foreach ($nd in $Needles) {
        $i = 0
        while (($i = $Text.IndexOf($nd, $i, [System.StringComparison]::OrdinalIgnoreCase)) -ge 0) {
            $e = $i + $nd.Length
            if ($e -ge $Text.Length -or -not ([char]::IsLetterOrDigit($Text[$e]) -or $Text[$e] -eq '-' -or $Text[$e] -eq '_')) { $count++ }
            $i = $e
        }
    }
    return $count
}

$script:SessionIndex = @{}
function Build-SessionIndex {
    # 会話ファイルを1つずつ1回だけ読み、変更のある worktree それぞれのパスが何回出てくるかを数える
    param([string[]]$WtPaths)
    $hits = @{}
    $needles = @{}
    foreach ($p in $WtPaths) { $hits[$p] = @(); $needles[$p] = Get-PathNeedles $p }
    foreach ($s in Get-SessionFiles) {
        $t = Read-SharedText $s.File
        if (-not $t) { continue }
        foreach ($p in $WtPaths) {
            $n = Measure-Mentions $t $needles[$p]
            if ($n -lt $MinMentions) { continue }
            $enc = [regex]::Replace($p, '[^A-Za-z0-9]', '-')
            $hits[$p] += [pscustomobject]@{ ConfigDir = $s.ConfigDir; File = $s.File; LastWrite = $s.LastWrite; Mentions = $n; Exact = ($s.Dir -ieq $enc) }
        }
    }
    # パスの出てくる回数が多いものの中から、いちばん新しいものを選ぶ
    #  （いちばん多いものの 2 割以上出てくる会話は「その worktree を触った会話」とみなし、その中で新しい方が続きに近い）
    foreach ($p in $WtPaths) {
        $h = @($hits[$p])
        if ($h.Count -eq 0) { continue }
        $top = ($h | Measure-Object -Property Mentions -Maximum).Maximum
        $script:SessionIndex[(Get-NormPath $p)] = ($h | Where-Object { $_.Mentions -ge [Math]::Max($MinMentions, $top * 0.2) } | Sort-Object LastWrite -Descending | Select-Object -First 1)
    }
}
function Get-SessionInfo {
    param([string]$WtPath)
    return $script:SessionIndex[(Get-NormPath $WtPath)]
}

function Limit-Text {
    param([string]$Text, [int]$Max)
    if (-not $Text) { return '' }
    $Text = $Text.Trim()
    if ($Text.Length -le $Max) { return $Text }
    return $Text.Substring(0, $Max) + ' …（略）'
}

function Format-SessionLine {
    # 会話ファイルの1行（JSON）を、読みやすい1かたまりの文にする。考え中（thinking）や大きな結果は省く
    param([string]$Line)
    if ($Line.Length -gt 1500000) { return $null }
    $o = $null
    try { $o = Get-JsonObject $Line } catch { return $null }
    $type = [string](Get-Field $o 'type')
    if ($type -ne 'user' -and $type -ne 'assistant') { return $null }
    if (Get-Field $o 'isMeta') { return $null }
    $content = Get-Field (Get-Field $o 'message') 'content'
    $who = $(if ($type -eq 'user') { '[人]' } else { '[AI]' })
    $parts = @()
    if ($content -is [string]) {
        $parts += ($who + ' ' + (Limit-Text $content 2500))
    } else {
        foreach ($b in @($content)) {
            if ($null -eq $b) { continue }
            switch ([string](Get-Field $b 'type')) {
                'text' { $parts += ($who + ' ' + (Limit-Text ([string](Get-Field $b 'text')) 2500)) }
                'tool_use' {
                    $inp = Get-Field $b 'input'
                    $js = ''
                    try { $js = ConvertTo-Json -InputObject $inp -Compress -Depth 4 } catch { }
                    $parts += ('[操作] ' + [string](Get-Field $b 'name') + ' ' + (Limit-Text $js 400))
                }
                'tool_result' {
                    $c = Get-Field $b 'content'
                    $txt = ''
                    if ($c -is [string]) { $txt = $c } else { $txt = (@($c) | ForEach-Object { [string](Get-Field $_ 'text') }) -join ' ' }
                    $parts += ('[結果] ' + (Limit-Text $txt 400))
                }
            }
        }
    }
    if ($parts.Count -eq 0) { return $null }
    return ($parts -join "`n")
}

function New-ConversationExcerpt {
    # 会話のうち、この worktree に関係するところ（パスが出てくる前後）と、最初の依頼を抜き出す。
    # worktree の中で起動した会話なら、終わりのほうをそのまま使う。新しいほうを優先して上限の文字数におさめる
    param($Session, [string]$WtPath)
    $text = Read-SharedText $Session.File
    if (-not $text) { return '' }
    $lines = $text -split "`n"
    $needles = Get-PathNeedles $WtPath
    $keep = New-Object 'System.Collections.Generic.SortedSet[int]'
    if ($Session.Exact) {
        for ($i = [Math]::Max(0, $lines.Count - 800); $i -lt $lines.Count; $i++) { [void]$keep.Add($i) }
    } else {
        for ($i = 0; $i -lt $lines.Count; $i++) {
            foreach ($nd in $needles) {
                if ($lines[$i].IndexOf($nd, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    for ($k = [Math]::Max(0, $i - 6); $k -le [Math]::Min($lines.Count - 1, $i + 6); $k++) { [void]$keep.Add($k) }
                    break
                }
            }
        }
    }
    # 最初の依頼（人の最初の発言）は、目的が分かるように必ず入れる
    $first = ''
    for ($i = 0; $i -lt [Math]::Min($lines.Count, 50); $i++) {
        if ($lines[$i] -notmatch '"type"\s*:\s*"user"') { continue }
        $f = Format-SessionLine $lines[$i]
        if ($f) { $first = Limit-Text $f 3000; break }
    }
    $chunks = New-Object System.Collections.ArrayList
    $total = 0
    foreach ($i in $keep.Reverse()) {
        $f = Format-SessionLine $lines[$i]
        if (-not $f) { continue }
        $total += $f.Length
        if ($total -gt $ExcerptChars) { break }
        [void]$chunks.Insert(0, $f)
    }
    return ("## 最初の依頼`n`n" + $first + "`n`n## この worktree に関係するやりとり（古い順・新しいほうを優先して抜粋）`n`n" + ($chunks -join "`n`n"))
}

# ---------------------------------------------------------------- worktree の一覧
$wl = Invoke-Git -Dir $repoTop -GitArgs @('worktree', 'list', '--porcelain')
if ($wl.Code -ne 0) { Write-Log ('git worktree list に失敗: ' + $wl.Err); exit 2 }
$worktrees = New-Object System.Collections.ArrayList
$cur = $null
foreach ($line in ($wl.Out -split "`r?`n")) {
    if ($line -like 'worktree *') {
        if ($cur) { [void]$worktrees.Add($cur) }
        $cur = @{ Path = $line.Substring(9); Branch = ''; Head = ''; Detached = $false; Bare = $false; Prunable = $false }
    } elseif ($cur) {
        if ($line -like 'HEAD *') { $cur.Head = $line.Substring(5) }
        elseif ($line -like 'branch *') { $cur.Branch = ($line.Substring(7) -replace '^refs/heads/', '') }
        elseif ($line -eq 'detached') { $cur.Detached = $true }
        elseif ($line -eq 'bare') { $cur.Bare = $true }
        elseif ($line -like 'prunable*') { $cur.Prunable = $true }
    }
}
if ($cur) { [void]$worktrees.Add($cur) }
Write-Log ("worktree: " + $worktrees.Count + " 件")

function Add-Result {
    param($Wt, [string]$Status, [string]$Kind, [string]$Memo, [string]$Push, [string]$Note)
    $label = $Wt.Branch
    if (-not $label) { $label = '(detached ' + $Wt.Head.Substring(0, [Math]::Min(7, $Wt.Head.Length)) + ')' }
    [void]$script:Results.Add([pscustomobject]@{ Path = $Wt.Path; Label = $label; Status = $Status; Kind = $Kind; Memo = $Memo; Push = $Push; Note = $Note })
}

# ---------------------------------------------------------------- 1つの worktree を処理する
# .handoff は除外指定に入れない：.gitignore に .handoff/ がある（このしくみを入れた後の）ブランチでは、
# 無視されているものを除外指定で名指しすると git add が「ignored」で失敗するため。add の後に索引から外す
$excludeSpecs = $script:SecretPathspecs

function Get-AutoMemo {
    # 会話の無い（または触れない）ときの簡易メモ。git の事実だけ。秘密の値は入れない
    param($Wt, [string]$Branch, [string]$StatusText, [string]$Why, [string]$LogText, [string]$StatText, [int]$Unpushed)
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine('# 引き継ぎメモ（自動作成の簡易版）')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('- 作成: ' + (Get-Date).ToString('yyyy-MM-dd'))   # 時刻は入れない（同じ日に変更が無ければ「更新なし」と判定できるように）
    [void]$sb.AppendLine('- ブランチ: ' + $(if ($Branch) { $Branch } else { 'detached @ ' + $Wt.Head }))
    [void]$sb.AppendLine('- 元の場所: ' + $Wt.Path)
    [void]$sb.AppendLine('- 未 push のコミット: ' + $Unpushed + ' 件')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('> このメモは scripts/handoff/handoff.ps1 が git の状態だけから作りました。')
    [void]$sb.AppendLine('> 理由: ' + $Why)
    [void]$sb.AppendLine('> 会話の中身（目的・進捗・次の一手）は入っていません。再開したら、まず人に目的を聞いてください。')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('## 直近のコミット')
    [void]$sb.AppendLine('```')
    [void]$sb.AppendLine($LogText.TrimEnd())
    [void]$sb.AppendLine('```')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('## 作業中のファイル（git status）')
    [void]$sb.AppendLine('```')
    [void]$sb.AppendLine($StatusText.TrimEnd())
    [void]$sb.AppendLine('```')
    if ($StatText) {
        [void]$sb.AppendLine('')
        [void]$sb.AppendLine('## 変更の大きさ（git diff --stat 末尾）')
        [void]$sb.AppendLine('```')
        [void]$sb.AppendLine($StatText.TrimEnd())
        [void]$sb.AppendLine('```')
    }
    return $sb.ToString()
}

function Invoke-Memo {
    # claude に /handoff を実行させる。戻り値: @{ State = 'OK'|'NG'|'SKIP'; Text = 説明 }
    param($Wt, $Session, [string]$WtPathWin)
    $memoPath = Join-Path (Join-Path $WtPathWin '.handoff') 'HANDOFF.md'
    $before = $null
    if (Test-Path -LiteralPath $memoPath) { $before = (Get-Item -LiteralPath $memoPath).LastWriteTime }

    # なぜ「/handoff」を頼まず、手順と会話の抜粋をファイルで渡すのか：
    #  - /handoff スキルはこのブランチにしか無く、ほかの worktree で「/handoff」と頼んでも通じない
    #    （12/9・12/11 の deploy-forgotten は、それで要約を返すだけになった）
    #  - 会話は worktree の外で起動されたものが多く、--continue では続きにならない
    #  - 元の会話に触らない（続きを作らない）ので、動いている会話の横でも安全で、長い会話を丸ごと読み直すお金もかからない
    $work = Join-Path $script:TmpDir ('handoff-in-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    $emptyMcp = Join-Path $work 'empty-mcp.json'
    Set-Content -LiteralPath $emptyMcp -Value '{"mcpServers":{}}' -Encoding ASCII
    $inFile = Join-Path $work 'handoff-input.md'
    $skillFile = Join-Path $PSScriptRoot '..\..\.claude\skills\handoff\SKILL.md'
    $skill = ''
    if (Test-Path -LiteralPath $skillFile) { $skill = [System.IO.File]::ReadAllText($skillFile) -replace '(?s)^﻿?---.*?\r?\n---\r?\n', '' }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine('# 引き継ぎメモを書く依頼（scripts/handoff/handoff.ps1 から）')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('いまの作業フォルダ（' + $Wt.Path + '）の引き継ぎメモ `.handoff/HANDOFF.md` を、下の「手順」どおりに **Write でファイルに書いてください**。')
    [void]$sb.AppendLine('あなたはこの作業をしていたエージェントの代わりです。作業の中身は、下の「会話の抜粋」から読み取ってください（抜粋はこの worktree に関係する部分だけ）。')
    [void]$sb.AppendLine('抜粋にほかの worktree の話が混ざっていたら、この worktree（ブランチ ' + $(if ($Wt.Branch) { $Wt.Branch } else { 'detached' }) + '）の分だけを書きます。')
    [void]$sb.AppendLine('いまの実際の状態は、下の「いまの git の状態」を正として使います（手順にある git コマンドは、この表で代わりにしてよい。差分の中身を見たいときだけ `git diff` を単独で使う）。')
    [void]$sb.AppendLine('返事で要約するだけでは足りません。必ず Write で `.handoff/HANDOFF.md` に書いてから、最後に `HANDOFF_WRITTEN: .handoff/HANDOFF.md` と1行出して終わります。')
    [void]$sb.AppendLine('どうしてもファイルに書けなかったときだけ、メモの本文（`# 引き継ぎメモ` の行から最後まで、型のとおり）をそのまま返事に出してください（スクリプトがそれをファイルにします）。')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('---')
    [void]$sb.AppendLine('# 手順')
    [void]$sb.AppendLine($skill)
    # git の状態は、ここで調べて渡す（無人の claude はシェルの許可が通らないことがあり、12/14 の試験で git を確かめられなかったため）
    [void]$sb.AppendLine('---')
    [void]$sb.AppendLine('# いまの git の状態（' + (Get-Date).ToString('yyyy-MM-dd HH:mm') + ' に handoff.ps1 が調べたもの。これを正として書く）')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('- ブランチ: ' + $(if ($Wt.Branch) { $Wt.Branch } else { 'detached @ ' + $Wt.Head.Substring(0, [Math]::Min(9, $Wt.Head.Length)) }))
    [void]$sb.AppendLine('- 上げていないコミット（どのリモートにも無いもの）: ' + [int]$Wt.Unpushed + ' 件')
    foreach ($g in @(
            @{ T = 'git log --oneline -8'; A = @('log', '--oneline', '-8') },
            @{ T = 'git status --short'; A = @('status', '--short', '--', '.', ':(exclude,glob).handoff/**') },
            @{ T = 'git diff --stat HEAD'; A = @('diff', '--stat', 'HEAD') })) {
        $gr = Invoke-Git -Dir $WtPathWin -GitArgs $g.A -TimeoutSec 120
        $out = (($gr.Out -split "`r?`n" | Select-Object -Last 40) -join "`n").TrimEnd()
        [void]$sb.AppendLine('')
        [void]$sb.AppendLine('`' + $g.T + '`')
        [void]$sb.AppendLine('```')
        [void]$sb.AppendLine($out)
        [void]$sb.AppendLine('```')
    }
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine('---')
    [void]$sb.AppendLine('# 会話の抜粋（' + $Session.LastWrite.ToString('yyyy-MM-dd HH:mm') + ' 更新の会話から）')
    [void]$sb.AppendLine('')
    [void]$sb.AppendLine((New-ConversationExcerpt -Session $Session -WtPath $Wt.Path))
    [System.IO.File]::WriteAllText($inFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
    try {
        # 「読む・調べる」と「.handoff の中に書く」だけ許す（Edit の許可は Write も含む）。それ以外は聞かずに拒否（dontAsk）＝無人でも止まらない
        $allowed = 'Read,Glob,Grep,Edit(.handoff/**),Write(.handoff/**),PowerShell(git status:*),PowerShell(git log:*),PowerShell(git diff:*),Bash(git status:*),Bash(git log:*),Bash(git diff:*),Bash(git branch:*),Bash(git rev-parse:*),Bash(git show:*),Bash(git remote:*),Bash(git config --get:*)'
        $prompt = 'Read the file ' + $inFile.Replace('\', '/') + ' and follow it: write .handoff/HANDOFF.md in this folder (in Japanese), then print HANDOFF_WRITTEN.'
        $cargs = @('-p', $prompt,
            '--add-dir', $work,
            '--permission-mode', 'dontAsk',
            '--allowedTools', $allowed,
            '--strict-mcp-config', '--mcp-config', $emptyMcp,
            # メモを書くための会話は残さない（残すと、翌日この会話が「その worktree の会話」として選ばれてしまう）
            '--no-session-persistence',
            '--max-budget-usd', [string]$MaxBudgetUsd)
        if ($Model) { $cargs += @('--model', $Model) }
        # 親のエージェント（Orca・Claude Code）の目印を引き継ぐと、子の claude が親の一部と誤解されるので外す
        $remove = @('CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'ORCA_STRUCTURED_SESSION', 'ORCA_TERMINAL_HANDLE', 'ORCA_AGENT_SESSION_ID', 'ORCA_AGENT_SESSION_SPAWN_TOKEN')
        foreach ($k in [System.Environment]::GetEnvironmentVariables().Keys) {
            if ($k -like 'CLAUDE_CODE_*' -or $k -like 'CLAUDE_AGENT_SDK_*') { $remove += $k }
        }
        $envSet = @{ CLAUDE_CONFIG_DIR = $Session.ConfigDir }
        $r = Invoke-Native -File $claudeExe -ArgList $cargs -WorkDir $WtPathWin -EnvSet $envSet -EnvRemove $remove -TimeoutSec $ClaudeTimeoutSec
    } finally {
        # 抜粋には会話の中身が入っているので、終わったらすぐ消す
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    $tail = ($r.Out + "`n" + $r.Err).Trim()
    if ($tail.Length -gt 400) { $tail = $tail.Substring($tail.Length - 400) }
    $tail = ($tail -replace '\s+', ' ')
    $after = $null
    if (Test-Path -LiteralPath $memoPath) { $after = (Get-Item -LiteralPath $memoPath).LastWriteTime }
    if ($r.TimedOut) { return @{ State = 'NG'; Text = "時間切れ（${ClaudeTimeoutSec}秒）で止めました" } }
    $written = ($after -and ((-not $before) -or $after -gt $before))
    if ($r.Code -eq 0 -and $written) { return @{ State = 'OK'; Text = 'エージェントがメモを書きました（' + $after.ToString('HH:mm') + '）' } }
    if ($written) { return @{ State = 'OK'; Text = "メモは書かれました（終了コード $($r.Code)）" } }
    # ファイルは書かず、返事にメモを書いて終わったとき（12/11 の deploy-forgotten）は、その返事をメモとして保存する
    #  メモの型（# 引き継ぎメモ）で始まる部分があるときだけ。言い訳や質問の返事をメモとして保存しないため
    $body = (($r.Out -replace '(?m)^\s*HANDOFF_WRITTEN:.*$', '')).Trim()
    $mi = $body.IndexOf('# 引き継ぎメモ')
    if ($mi -ge 0) { $body = $body.Substring($mi) } else { $body = '' }
    if ($r.Code -eq 0 -and $body.Length -ge 200 -and $body -match '(?m)^## (目的|次の一手)') {
        $dir = Split-Path -Parent $memoPath
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $head = "<!-- エージェントがファイルを書かず返事だけ返したので、handoff.ps1 がその返事をそのまま保存しました -->`n`n"
        [System.IO.File]::WriteAllText($memoPath, $head + $body + "`n", (New-Object System.Text.UTF8Encoding($false)))
        return @{ State = 'OK'; Text = 'エージェントの返事をメモとして保存しました（ファイルは書かれなかったため）' }
    }
    return @{ State = 'NG'; Text = "メモが書かれませんでした（終了コード $($r.Code)）: $tail" }
}

function Save-Snapshot {
    # 一時的な索引で「作業状態まるごと」のコミットを作り、handoff/<ブランチ> へ push する。作業フォルダには触らない
    param($Wt, [string]$Branch, [string]$WtPathWin, [string]$AutoMemo, [string]$MemoNote)
    $dir = $WtPathWin
    $head = (Invoke-Git -Dir $dir -GitArgs @('rev-parse', 'HEAD')).Out.Trim()
    if ($head -notmatch '^[0-9a-f]{40}$') { return @{ State = 'NG'; Text = 'HEAD を読めません（まだコミットが無い？）' } }

    # push 先の名前。detached のときはフォルダ名から作る
    $leaf = $Branch
    if (-not $leaf) { $leaf = 'detached-' + (Split-Path -Leaf $dir) }
    $leaf = ($leaf -replace '[\s~^:?*\[\\]', '-')
    $target = 'refs/heads/handoff/' + $leaf
    if ($target -match '^refs/heads/(main|master)$' -or $target -notlike 'refs/heads/handoff/*') {
        return @{ State = 'NG'; Text = "push 先が不正です（$target）。main/master には上げません" }
    }
    $chk = Invoke-Git -Dir $dir -GitArgs @('check-ref-format', $target)
    if ($chk.Code -ne 0) { return @{ State = 'NG'; Text = "ブランチ名が git の名前として使えません（$target）" } }

    $idx = Join-Path $script:TmpDir ('handoff-index-' + [guid]::NewGuid().ToString('N'))
    $tmpFiles = @($idx)
    $genv = @{ GIT_INDEX_FILE = $idx }
    try {
        $r = Invoke-Git -Dir $dir -GitArgs @('read-tree', 'HEAD') -EnvSet $genv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('read-tree に失敗: ' + $r.Err.Trim()) } }
        $addArgs = @('add', '-A', '--', '.') + $excludeSpecs
        $r = Invoke-Git -Dir $dir -GitArgs $addArgs -EnvSet $genv -TimeoutSec 600
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('git add に失敗: ' + $r.Err.Trim()) } }
        # .gitignore に .handoff/ が無い古いブランチでは、上の add で .handoff の中身（下書きなど）まで入るので、いったん外す
        $r = Invoke-Git -Dir $dir -GitArgs @('rm', '-r', '--cached', '--ignore-unmatch', '-q', '--', '.handoff') -EnvSet $genv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('.handoff を外すのに失敗: ' + $r.Err.Trim()) } }

        # メモ（.handoff）は .gitignore に頼らず、明示で入れる。ただし鍵・トークンの値らしい文字列があれば、メモは保存しない
        $memoFile = Join-Path (Join-Path $dir '.handoff') 'HANDOFF.md'
        $warn = ''
        if ((Test-Path -LiteralPath $memoFile) -and (Test-SecretText ([System.IO.File]::ReadAllText($memoFile)))) {
            $warn = 'HANDOFF.md に鍵・トークンの値らしい文字列があったので、メモは保存から外しました（手元のファイルを確認して値を消してください）'
        } elseif (Test-Path -LiteralPath $memoFile) {
            $r = Invoke-Git -Dir $dir -GitArgs @('add', '-f', '--', '.handoff/HANDOFF.md') -EnvSet $genv
            if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('メモの追加に失敗: ' + $r.Err.Trim()) } }
        }
        $autoTmp = Join-Path $script:TmpDir ('handoff-auto-' + [guid]::NewGuid().ToString('N') + '.md')
        $tmpFiles += $autoTmp
        [System.IO.File]::WriteAllText($autoTmp, $AutoMemo, (New-Object System.Text.UTF8Encoding($false)))
        $r = Invoke-Git -Dir $dir -GitArgs @('hash-object', '-w', $autoTmp)
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('簡易メモの保存に失敗: ' + $r.Err.Trim()) } }
        $autoSha = $r.Out.Trim()
        $r = Invoke-Git -Dir $dir -GitArgs @('update-index', '--add', '--cacheinfo', "100644,$autoSha,.handoff/HANDOFF.auto.md") -EnvSet $genv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('簡易メモの追加に失敗: ' + $r.Err.Trim()) } }

        # できあがりの確認：HEAD から変わるファイルに、秘密っぽい名前・大きすぎるファイルが無いか
        $r = Invoke-Git -Dir $dir -GitArgs @('diff-index', '--cached', '--raw', '--no-renames', 'HEAD') -EnvSet $genv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('差分の確認に失敗: ' + $r.Err.Trim()) } }
        $changed = @()
        foreach ($l in ($r.Out -split "`r?`n")) {
            if ($l -match '^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) \w\t(.+)$') { $changed += [pscustomobject]@{ Sha = $Matches[1]; Path = $Matches[2] } }
        }
        if ($changed.Count -gt 5000) { return @{ State = 'NG'; Text = "変わったファイルが多すぎます（$($changed.Count) 件）。node_modules の取り込みなどを疑って止めました" } }
        $bad = @($changed | Where-Object { $_.Path -ne '.handoff/HANDOFF.md' -and $_.Path -ne '.handoff/HANDOFF.auto.md' -and (Test-SecretPath $_.Path) })
        if ($bad.Count -gt 0) { return @{ State = 'NG'; Text = ('秘密情報・不要物の名前のファイルが入りそうなので止めました: ' + (($bad | Select-Object -First 3 | ForEach-Object { $_.Path }) -join ', ')) } }
        $shas = @($changed | Where-Object { $_.Sha -notmatch '^0+$' } | ForEach-Object { $_.Sha })
        if ($shas.Count -gt 0) {
            $sizes = Invoke-Git -Dir $dir -GitArgs @('cat-file', '--batch-check=%(objectsize)') -TimeoutSec 120 -InputText (($shas -join "`n") + "`n")
            if ($sizes.Code -eq 0) {
                $max = 0
                foreach ($s in ($sizes.Out -split "`r?`n")) { $n = 0; if ([long]::TryParse($s.Trim(), [ref]$n) -and $n -gt $max) { $max = $n } }
                if ($max -gt ($MaxFileMB * 1MB)) { return @{ State = 'NG'; Text = ("${MaxFileMB}MB を超えるファイルが入りそうなので止めました（最大 " + [int]($max / 1MB) + 'MB）') } }
            }
        }

        $r = Invoke-Git -Dir $dir -GitArgs @('write-tree') -EnvSet $genv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('write-tree に失敗: ' + $r.Err.Trim()) } }
        $tree = $r.Out.Trim()

        # 前回の handoff（あれば）を親にして、force push なしで「追加」にする
        $prev = ''
        $r = Invoke-Git -Dir $dir -GitArgs @('ls-remote', '--heads', $Remote, $target) -TimeoutSec 90
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('リモートに接続できません: ' + $r.Err.Trim()) } }
        if ($r.Out -match '^([0-9a-f]{40})\s') { $prev = $Matches[1] }
        if ($prev) {
            $r = Invoke-Git -Dir $dir -GitArgs @('cat-file', '-e', ($prev + '^{commit}'))
            if ($r.Code -ne 0) {
                $r = Invoke-Git -Dir $dir -GitArgs @('fetch', '--no-tags', '--quiet', $Remote, $target) -TimeoutSec 180
                if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('前回の handoff を取得できません: ' + $r.Err.Trim()) } }
            }
            $r = Invoke-Git -Dir $dir -GitArgs @('rev-parse', ($prev + '^{tree}'))
            if ($r.Code -eq 0 -and $r.Out.Trim() -eq $tree) {
                return @{ State = 'OK'; Text = '更新なし（前回の保存と同じ内容）'; Target = $target; Sha = $prev; Warn = $warn }
            }
        }

        $msg = @(
            ('chore(handoff): WIP ' + $leaf + ' ' + (Get-Date).ToString('yyyy-MM-dd HH:mm')),
            '',
            '退勤時の引き継ぎ用の自動保存（scripts/handoff/handoff.ps1）。main には入れない。',
            '',
            ('Handoff-Base: ' + $head),
            ('Handoff-Branch: ' + $(if ($Branch) { $Branch } else { '(detached)' })),
            ('Handoff-Host: ' + $env:COMPUTERNAME),
            ('Handoff-Memo: ' + $MemoNote)
        ) -join "`n"
        $msgFile = Join-Path $script:TmpDir ('handoff-msg-' + [guid]::NewGuid().ToString('N') + '.txt')
        $tmpFiles += $msgFile
        [System.IO.File]::WriteAllText($msgFile, $msg + "`n", (New-Object System.Text.UTF8Encoding($false)))
        $ct = @('commit-tree', $tree, '-p', $head)
        if ($prev) { $ct += @('-p', $prev) }
        $ct += @('-F', $msgFile)
        # 作者が未設定のPC（家のPCなど）でも止まらないように、無いときだけ仮の名前を使う
        $cenv = @{}
        $nm = Invoke-Git -Dir $dir -GitArgs @('config', 'user.name')
        if ($nm.Out.Trim() -eq '') { $cenv['GIT_AUTHOR_NAME'] = 'kinbot-handoff'; $cenv['GIT_COMMITTER_NAME'] = 'kinbot-handoff' }
        $em = Invoke-Git -Dir $dir -GitArgs @('config', 'user.email')
        if ($em.Out.Trim() -eq '') { $cenv['GIT_AUTHOR_EMAIL'] = 'kinbot-handoff@localhost'; $cenv['GIT_COMMITTER_EMAIL'] = 'kinbot-handoff@localhost' }
        $r = Invoke-Git -Dir $dir -GitArgs $ct -EnvSet $cenv
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('コミットの作成に失敗: ' + $r.Err.Trim()) } }
        $commit = $r.Out.Trim()

        if ($NoPush) { return @{ State = 'OK'; Text = "コミットのみ作成（-NoPush）: $($commit.Substring(0, 7))"; Target = $target; Sha = $commit; Warn = $warn } }

        # force は使わない。「追加」で積んであるので、普通の push で通る。拒否されたら NG にする
        $r = Invoke-Git -Dir $dir -GitArgs @('push', '--quiet', $Remote, ($commit + ':' + $target)) -TimeoutSec 300
        if ($r.Code -ne 0) { return @{ State = 'NG'; Text = ('push に失敗: ' + ($r.Err.Trim() -replace '\s+', ' ')) } }
        return @{ State = 'OK'; Text = 'push しました'; Target = $target; Sha = $commit; Warn = $warn }
    } finally {
        foreach ($f in $tmpFiles) { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }
    }
}

function Test-GlobAny {
    param([string[]]$Patterns, [string[]]$Values)
    foreach ($p in $Patterns) { foreach ($v in $Values) { if ($v -like $p) { return $true } } }
    return $false
}

# --- 下見：変更のある worktree を先に数える（会話ファイルを、変更のある worktree の分まとめて1回だけ読むため）
$targetPaths = @()
foreach ($wt in $worktrees) {
    $pathWin = $wt.Path -replace '/', [System.IO.Path]::DirectorySeparatorChar
    $wt.StatusLines = @(); $wt.Unpushed = 0; $wt.PreErr = ''
    if ($wt.Bare -or $wt.Prunable -or -not (Test-Path -LiteralPath $pathWin)) { continue }
    if ($Only -and -not (Test-GlobAny -Patterns $Only -Values @($wt.Path, $pathWin, $wt.Branch))) { continue }
    try {
        # .handoff は数えない
        $st = Invoke-Git -Dir $pathWin -GitArgs (@('status', '--porcelain=v1', '--', '.', ':(exclude).handoff')) -TimeoutSec 180
        if ($st.Code -ne 0) { $wt.PreErr = 'git status に失敗: ' + $st.Err.Trim(); continue }
        $wt.StatusLines = @($st.Out -split "`r?`n" | Where-Object { $_ -ne '' })
        $ur = Invoke-Git -Dir $pathWin -GitArgs @('rev-list', '--count', 'HEAD', '--not', '--exclude=refs/remotes/*/handoff/*', '--remotes') -TimeoutSec 60
        $u = 0
        if ($ur.Code -eq 0) { [void][int]::TryParse($ur.Out.Trim(), [ref]$u) }
        $wt.Unpushed = $u
        if ($wt.StatusLines.Count -gt 0 -or $u -gt 0) { $targetPaths += $wt.Path }
    } catch {
        $wt.PreErr = '例外: ' + $_.Exception.Message
    }
}
if (-not $NoMemo -and $claudeExe -and $targetPaths.Count -gt 0) { Build-SessionIndex -WtPaths $targetPaths }

foreach ($wt in $worktrees) {
    $pathWin = $wt.Path -replace '/', [System.IO.Path]::DirectorySeparatorChar
    try {
        if ($wt.Bare) { continue }
        if ($Only -and -not (Test-GlobAny -Patterns $Only -Values @($wt.Path, $pathWin, $wt.Branch))) { continue }
        if ($wt.Prunable -or -not (Test-Path -LiteralPath $pathWin)) {
            Add-Result $wt 'SKIP' '' '' '' 'フォルダが無い（git worktree prune の対象）'
            continue
        }

        # --- 変更があるか（先に下見で数えたもの）
        if ($wt.PreErr) { Add-Result $wt 'NG' '' '' '' $wt.PreErr; continue }
        $statusLines = @($wt.StatusLines)
        $unpushed = [int]$wt.Unpushed

        if ($statusLines.Count -eq 0 -and $unpushed -eq 0) {
            Add-Result $wt 'SKIP' '' '' '' '変更なし（未コミットも未 push のコミットも無い）'
            continue
        }
        $kind = "未コミットの項目 $($statusLines.Count) 件・未 push のコミット $unpushed 件"

        # --- Orca / 会話ファイルから「いま動いているか」
        $o = $orcaMap[(Get-NormPath $wt.Path)]
        $orcaWorking = $false
        $otherAgents = @()
        if ($o) {
            if ($o.Status -eq 'working') { $orcaWorking = $true }
            foreach ($a in $o.Agents) {
                if ($a.State -and $a.State -notin @('done', 'idle', 'stopped', 'exited')) { $orcaWorking = $true }
                if ($a.Type -and $a.Type -ne 'claude') { $otherAgents += $a.Type }
            }
        }
        $session = Get-SessionInfo -WtPath $wt.Path
        $recent = $false
        # 「直近に会話が動いている」で稼働中とみなすのは、その worktree の中で起動した会話だけ。
        # 本体フォルダの会話はいろいろな worktree を触るので、それが動いているだけで全部を飛ばすと、メモが1つも書けなくなる
        if ($session -and $session.Exact -and ((Get-Date) - $session.LastWrite).TotalMinutes -lt $ActiveMinutes) { $recent = $true }
        $active = (($orcaWorking -or $recent) -and -not $IgnoreActive)
        $activeWhy = ''
        if ($orcaWorking) { $activeWhy = 'Orca でエージェントが作業中' } elseif ($recent) { $activeWhy = "直近 $ActiveMinutes 分以内に会話が動いている" }

        $manual = @()
        if ($otherAgents.Count -gt 0) { $manual += ('Codex など Claude 以外のエージェント（' + (($otherAgents | Select-Object -Unique) -join ', ') + '）は自動化できません。手動で /handoff を') }

        # --- 予定だけ表示（DryRun）
        $leaf = $wt.Branch
        if (-not $leaf) { $leaf = 'detached-' + (Split-Path -Leaf $pathWin) }
        $targetName = 'handoff/' + ($leaf -replace '[\s~^:?*\[\\]', '-')
        $secretHits = @($statusLines | ForEach-Object { $_.Substring([Math]::Min(3, $_.Length)) } | Where-Object { Test-SecretPath $_ })

        $memoPlan = ''
        if ($active) { $memoPlan = "飛ばす（$activeWhy）→ 簡易メモだけで保存" }
        elseif ($NoMemo) { $memoPlan = '飛ばす（-NoMemo）→ 簡易メモだけで保存' }
        elseif (-not $claudeExe) { $memoPlan = 'claude が無い → 簡易メモだけで保存' }
        elseif (-not $session) { $memoPlan = "この worktree のパスを含む会話が直近 $SessionDays 日に無い → 簡易メモだけで保存" }
        else { $memoPlan = '会話の抜粋から claude にメモを書かせる（会話: ' + $session.File + '・パス ' + $session.Mentions + ' 回・' + $session.LastWrite.ToString('MM-dd HH:mm') + ' 更新）' }

        if ($DryRun) {
            $note = ''
            if ($secretHits.Count -gt 0) { $note = '秘密情報らしい名前のファイル ' + $secretHits.Count + ' 件は保存から除外されます。' }
            if ($active) { $manual += '稼働中のため自動ではメモを書けません。退勤前に、そのエージェントで /handoff を' }
            Add-Result $wt 'PLAN' $kind $memoPlan ("$Remote $targetName") (($note + ' ' + ($manual -join ' / ')).Trim())
            continue
        }

        # --- メモ
        $memoState = ''
        $memoNote = ''
        if ($active) {
            $memoState = "スキップ（$activeWhy）"
            $memoNote = '簡易メモのみ（稼働中）'
            $manual += '稼働中だったのでエージェントによるメモは無し。退勤前に、そのエージェントで /handoff を'
        } elseif ($NoMemo -or -not $claudeExe) {
            $memoState = '簡易メモのみ'
            $memoNote = '簡易メモのみ'
        } elseif (-not $session) {
            $memoState = '会話履歴なし → 簡易メモのみ'
            $memoNote = '簡易メモのみ（会話履歴なし）'
        } else {
            $m = Invoke-Memo -Wt $wt -Session $session -WtPathWin $pathWin
            $memoState = $m.State + ': ' + $m.Text
            $memoNote = $(if ($m.State -eq 'OK') { 'エージェントのメモあり' } else { '簡易メモのみ（メモ作成NG）' })
            if ($m.State -ne 'OK') { $manual += 'メモ作成に失敗。そのエージェントで手動で /handoff を' }
        }

        # --- 古いメモが残っているとき（今回は書けなかったのに HANDOFF.md がある）は、そう知らせる
        $oldMemo = Join-Path (Join-Path $pathWin '.handoff') 'HANDOFF.md'
        if ((Test-Path -LiteralPath $oldMemo) -and ($memoState -notlike 'OK:*')) {
            $manual += ('既存の .handoff/HANDOFF.md は ' + (Get-Item -LiteralPath $oldMemo).LastWriteTime.ToString('yyyy-MM-dd HH:mm') + ' のもの（古い可能性）')
        }

        # --- 保存（WIP コミット + push）
        $statusNow = (Invoke-Git -Dir $pathWin -GitArgs @('status', '--short', '--', '.', ':(exclude).handoff')).Out
        $logNow = (Invoke-Git -Dir $pathWin -GitArgs @('log', '--oneline', '-8')).Out
        $statNow = (Invoke-Git -Dir $pathWin -GitArgs @('diff', '--stat', 'HEAD', '--', '.', ':(exclude).handoff')).Out
        $statTail = (($statNow -split "`r?`n" | Where-Object { $_ -ne '' } | Select-Object -Last 15) -join "`n")
        $why = $memoNote
        $auto = Get-AutoMemo -Wt $wt -Branch $wt.Branch -StatusText $statusNow -Why $why -LogText $logNow -StatText $statTail -Unpushed $unpushed

        $beforeHead = (Invoke-Git -Dir $pathWin -GitArgs @('rev-parse', 'HEAD')).Out.Trim()
        $beforeStatus = (Invoke-Git -Dir $pathWin -GitArgs @('status', '--porcelain=v1')).Out
        $snap = Save-Snapshot -Wt $wt -Branch $wt.Branch -WtPathWin $pathWin -AutoMemo $auto -MemoNote $memoNote
        $afterHead = (Invoke-Git -Dir $pathWin -GitArgs @('rev-parse', 'HEAD')).Out.Trim()
        $afterStatus = (Invoke-Git -Dir $pathWin -GitArgs @('status', '--porcelain=v1')).Out
        $intact = ($beforeHead -eq $afterHead -and $beforeStatus -eq $afterStatus)

        $pushText = ''
        if ($snap.State -eq 'OK') { $pushText = $Remote + ' ' + ($snap.Target -replace '^refs/heads/', '') + ' (' + $snap.Sha.Substring(0, 7) + ') ' + $snap.Text } else { $pushText = '保存NG: ' + $snap.Text }
        $note2 = @()
        if (-not $intact) { $note2 += '警告: 保存の前後で作業フォルダの状態が変わりました。確認してください' }
        if ($secretHits.Count -gt 0) { $note2 += ('秘密情報らしい名前のファイル ' + $secretHits.Count + ' 件は保存から除外') }
        if ($snap.Warn) { $note2 += ('警告: ' + $snap.Warn) }
        $note2 += $manual
        $overall = 'OK'
        if ($snap.State -ne 'OK') { $overall = 'NG' }
        if ($memoState -like 'NG:*') { $overall = 'NG' }
        Add-Result $wt $overall $kind $memoState $pushText ($note2 -join ' / ')
    } catch {
        Add-Result $wt 'NG' '' '' '' ('例外: ' + $_.Exception.Message)
    }
}

# ---------------------------------------------------------------- 結果一覧
$ok = @($script:Results | Where-Object { $_.Status -eq 'OK' })
$ng = @($script:Results | Where-Object { $_.Status -eq 'NG' })
$skip = @($script:Results | Where-Object { $_.Status -eq 'SKIP' })
$plan = @($script:Results | Where-Object { $_.Status -eq 'PLAN' })

Write-Log ''
Write-Log '================ 結果一覧 ================'
if ($DryRun) {
    Write-Log ("DryRun：対象 $($plan.Count) 件（予定）／飛ばす $($skip.Count) 件（何も変えていません）")
} else {
    Write-Log ("保存OK $($ok.Count) 件／NG $($ng.Count) 件／飛ばす $($skip.Count) 件")
}
foreach ($x in ($script:Results | Where-Object { $_.Status -ne 'SKIP' })) {
    Write-Log ''
    Write-Log ("■ [$($x.Status)] $($x.Label)")
    Write-Log ("    場所: $($x.Path)")
    if ($x.Kind) { Write-Log ("    変更: $($x.Kind)") }
    if ($x.Memo) { Write-Log ("    メモ: $($x.Memo)") }
    if ($x.Push) { Write-Log ("    push: $($x.Push)") }
    if ($x.Note) { Write-Log ("    備考: $($x.Note)") }
}
if ($skip.Count -gt 0) {
    Write-Log ''
    Write-Log '--- 飛ばした worktree ---'
    foreach ($x in $skip) { Write-Log ("  - $($x.Label)  [$($x.Note)]") }
}
$manualList = @($script:Results | Where-Object { $_.Status -ne 'SKIP' -and $_.Note -match '手動で /handoff|退勤前に' })
if ($manualList.Count -gt 0) {
    Write-Log ''
    Write-Log '--- 手動で /handoff が要るもの ---'
    foreach ($x in $manualList) { Write-Log ("  - $($x.Label)  ($($x.Path))") }
}
Write-Log ''
Write-Log ('=== handoff 終了 ' + (Get-Date).ToString('HH:mm:ss') + '（' + [int]((Get-Date) - $script:Started).TotalSeconds + ' 秒）===')

if ($haveLock) { Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue }
if ($ng.Count -gt 0) { exit 1 }
exit 0
