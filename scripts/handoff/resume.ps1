<#
.SYNOPSIS
  家のPC（または別のPC）で、handoff.ps1 が保存した作業状態から worktree を作り、未コミットの状態まで再現する。

.DESCRIPTION
  1. リモートの handoff/* を取り込む（fetch）
  2. 引数なし（または -List）なら、保存されている引き継ぎの一覧を出す
  3. -Branch <元のブランチ名> を指定すると、そのブランチの worktree を作る
     - 保存（WIP コミット）の中身をいったん取り出し、元のブランチの位置（Handoff-Base）まで戻す
       → ブランチは「元のコミットのまま」、変更は「未コミットの変更」として手元に再現される
       → WIP コミットはブランチの履歴に入らないので、PR や main に混ざらない
     - Orca が使えるなら Orca の worktree として作る（Orca の画面にすぐ出る）。使えなければ git の worktree
  4. 依存の入れ直し（npm install）が要るか、.env があるかを表示し、Orca で /resume する手順を案内する

  使い方の例：
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\resume.ps1                 # 一覧
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\handoff\resume.ps1 -Branch shofukui-neo/refactor-lists
    ...-Branch <名前> -Update      # 同じブランチの worktree が既にあって、手元がきれいなときだけ更新する

  このスクリプトは、すでにある作業（未コミットの変更）を上書きしない。同じ名前の worktree・ブランチがあれば止まる。
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    # 再開したい元のブランチ名（handoff/ は付けても付けなくてもよい）。省略すると一覧だけ表示
    [string]$Branch,
    [switch]$List,
    # 取り込み元のリモート（名前でも URL でもよい）
    [string]$Remote = 'origin',
    # kinbot のリポ（どの worktree でもよい）。省略すると、このスクリプトのあるリポ
    [string]$RepoDir,
    # worktree を作る場所。省略すると「このリポのとなり」に、ブランチ名から作った名前で作る
    [string]$Path,
    # Orca を使わず git の worktree として作る
    [switch]$NoOrca,
    # 同じブランチの worktree が既にあるとき、きれいな状態なら保存の内容に更新する
    [switch]$Update,
    # 作ったあとに npm install も走らせる（package-lock.json が変わるので、そのファイルは上げないこと）
    [switch]$Install,
    # 何も作らず、やることだけ表示する
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
Set-Utf8Console

function Write-Step { param([string]$Text) Write-Host $Text }
function Stop-Resume { param([string]$Text, [int]$Code = 1) Write-Host $Text; exit $Code }

if (-not $RepoDir) { $RepoDir = Join-Path $PSScriptRoot '..\..' }
$RepoDir = (Resolve-Path -LiteralPath $RepoDir).Path
$repoTop = Get-RepoRoot -StartDir $RepoDir

# ---------------------------------------------------------------- 取り込み
Write-Step "== 最新を取り込んでいます（$Remote）"
$r = Invoke-Git -Dir $repoTop -GitArgs @('fetch', '--no-tags', '--quiet', $Remote, '+refs/heads/handoff/*:refs/handoff/*') -TimeoutSec 300
if ($r.Code -ne 0) { Stop-Resume ('handoff の取り込みに失敗しました。ネットワークと GitHub のログインを確かめてください。' + "`n" + $r.Err.Trim()) 2 }
$r2 = Invoke-Git -Dir $repoTop -GitArgs @('fetch', '--quiet', $Remote) -TimeoutSec 300
if ($r2.Code -ne 0) { Write-Step ('注意: 通常のブランチの取り込みに失敗（続けます）: ' + ($r2.Err.Trim() -replace '\s+', ' ')) }

# ---------------------------------------------------------------- 一覧
$fmt = '%(refname)%09%(objectname)%09%(committerdate:format:%Y-%m-%d %H:%M)'
$refs = (Invoke-Git -Dir $repoTop -GitArgs @('for-each-ref', "--format=$fmt", '--sort=-committerdate', 'refs/handoff/')).Out
$items = @()
foreach ($line in ($refs -split "`r?`n")) {
    if (-not $line.Trim()) { continue }
    $p = $line -split "`t"
    $body = (Invoke-Git -Dir $repoTop -GitArgs @('log', '-1', '--format=%B', $p[1])).Out
    $base = ''; $br = ''; $hostName = ''; $memo = ''
    if ($body -match '(?m)^Handoff-Base: ([0-9a-f]{40})') { $base = $Matches[1] }
    if ($body -match '(?m)^Handoff-Branch: (.+)$') { $br = $Matches[1].Trim() }
    if ($body -match '(?m)^Handoff-Host: (.+)$') { $hostName = $Matches[1].Trim() }
    if ($body -match '(?m)^Handoff-Memo: (.+)$') { $memo = $Matches[1].Trim() }
    $items += [pscustomobject]@{ Name = ($p[0] -replace '^refs/handoff/', ''); Tip = $p[1]; Date = $p[2]; Base = $base; Orig = $br; Host = $hostName; Memo = $memo }
}
if ($items.Count -eq 0) { Stop-Resume '保存された引き継ぎ（handoff/*）がありません。退勤側で handoff.ps1 が動いたか確かめてください。' }

if ($List -or -not $Branch) {
    Write-Step ''
    Write-Step '== 保存されている引き継ぎ（新しい順）'
    foreach ($i in $items) {
        Write-Step ("  {0}  {1}  [{2}]  {3}" -f $i.Date, $i.Name, $i.Host, $i.Memo)
    }
    Write-Step ''
    Write-Step '再開するには:  resume.ps1 -Branch <上の名前（handoff/ の後ろ）>'
    exit 0
}

# ---------------------------------------------------------------- 選ぶ
$want = $Branch -replace '^handoff/', ''
$hit = @($items | Where-Object { $_.Name -eq $want })
if ($hit.Count -eq 0) { $hit = @($items | Where-Object { $_.Name -like $want }) }
if ($hit.Count -eq 0) { Stop-Resume "handoff/$want は見つかりません。resume.ps1 -List で名前を確かめてください。" }
if ($hit.Count -gt 1) { Stop-Resume ("名前が複数に当てはまります。1つに絞ってください: " + (($hit | ForEach-Object { $_.Name }) -join ', ')) }
$it = $hit[0]
$tip = $it.Tip
$baseSha = $it.Base
if ($baseSha -notmatch '^[0-9a-f]{40}$') { $baseSha = (Invoke-Git -Dir $repoTop -GitArgs @('rev-parse', ($tip + '^1'))).Out.Trim() }
if ((Invoke-Git -Dir $repoTop -GitArgs @('cat-file', '-e', ($baseSha + '^{commit}'))).Code -ne 0) {
    Stop-Resume "元のコミット（$($baseSha.Substring(0,7))）が手元にありません。git fetch $Remote をしてから、もう一度実行してください。"
}
$origBranch = $it.Orig
if (-not $origBranch -or $origBranch -eq '(detached)') { $origBranch = 'resume/' + ($it.Name -replace '^detached-', '') }
$leaf = ($origBranch -replace '[^A-Za-z0-9._-]', '-').Trim('-')

Write-Step ''
Write-Step "== 再開するもの: $($it.Name)  （保存 $($it.Date)・$($it.Host)）"
Write-Step "   元のブランチ: $origBranch  元のコミット: $($baseSha.Substring(0,7))  保存のコミット: $($tip.Substring(0,7))"

# ---------------------------------------------------------------- すでに同じブランチの worktree があるか
$wl = (Invoke-Git -Dir $repoTop -GitArgs @('worktree', 'list', '--porcelain')).Out
$existing = $null
$curPath = $null
foreach ($line in ($wl -split "`r?`n")) {
    if ($line -like 'worktree *') { $curPath = $line.Substring(9) }
    elseif ($line -eq ('branch refs/heads/' + $origBranch)) { $existing = $curPath }
}

function Show-Environment {
    param([string]$Dir)
    Write-Step ''
    Write-Step '== 環境の確認（確かめるだけ。何も入れていません）'
    $nm = Join-Path $Dir 'node_modules'
    $pkg = Join-Path $Dir 'package.json'
    if (-not (Test-Path -LiteralPath $nm)) {
        Write-Step '  依存: node_modules がありません → npm install が必要です'
    } elseif ((Test-Path -LiteralPath $pkg) -and ((Get-Item -LiteralPath $pkg).LastWriteTime -gt (Get-Item -LiteralPath $nm).LastWriteTime)) {
        Write-Step '  依存: package.json のほうが新しい → npm install をやり直してください'
    } else {
        Write-Step '  依存: node_modules あり（入れ直しは不要そうです）'
    }
    if (Test-Path -LiteralPath (Join-Path $Dir '.env')) { Write-Step '  .env: あり（中身は見ていません。必要な名前は HANDOFF.md の「前提」を確認）' }
    else { Write-Step '  .env: なし → HANDOFF.md の「前提」にある環境変数の名前を、家のPCの .env に入れてください（値は人が入れる）' }
    $memo = Join-Path $Dir '.handoff\HANDOFF.md'
    $auto = Join-Path $Dir '.handoff\HANDOFF.auto.md'
    if (Test-Path -LiteralPath $memo) { Write-Step ('  メモ: .handoff/HANDOFF.md あり（' + (Get-Item -LiteralPath $memo).LastWriteTime.ToString('yyyy-MM-dd HH:mm') + ' 更新。時刻はこのPCでの取り出し時）') }
    elseif (Test-Path -LiteralPath $auto) { Write-Step '  メモ: エージェントのメモは無く、簡易メモ（.handoff/HANDOFF.auto.md）だけです。目的は人に聞いてください' }
    else { Write-Step '  メモ: .handoff にメモがありません' }
    $st = (Invoke-Git -Dir $Dir -GitArgs @('status', '--short', '--', '.', ':(exclude).handoff')).Out
    $cnt = @($st -split "`r?`n" | Where-Object { $_ -ne '' }).Count
    Write-Step "  未コミットの変更: $cnt 項目（退勤時の状態を再現）"
    Write-Step ''
    Write-Step '== 次にやること'
    Write-Step "  1. （必要なら）cd `"$Dir`" ; npm install    ※ package-lock.json が変わっても上げない（CLAUDE.md の決まり）"
    Write-Step '  2. Orca でこの worktree を開き、エージェントに  /resume  と入力'
    Write-Step '  3. 直したら CLAUDE.md の決まりどおり node dev/precheck.mjs → bash dev/safe-push.sh'
}

function Restore-State {
    # worktree の中で「保存の状態 → 元のコミットに戻す（変更は未コミットで残す）」
    param([string]$Dir, [string]$LocalBranch)
    $r = Invoke-Git -Dir $Dir -GitArgs @('reset', '--quiet', '--mixed', $baseSha)
    if ($r.Code -ne 0) { throw ('reset に失敗: ' + $r.Err.Trim()) }
    $r = Invoke-Git -Dir $Dir -GitArgs @('checkout', '--quiet', '-B', $LocalBranch)
    if ($r.Code -ne 0) { throw ('ブランチの切り替えに失敗: ' + $r.Err.Trim()) }
    # 取り込み元に同じ名前のブランチがあれば、push しやすいよう追跡先にする（失敗してもよい）
    if ($Remote -notmatch '[\\/:]') {
        $up = Invoke-Git -Dir $Dir -GitArgs @('rev-parse', '--verify', '--quiet', "refs/remotes/$Remote/$LocalBranch")
        if ($up.Code -eq 0) { [void](Invoke-Git -Dir $Dir -GitArgs @('branch', '--set-upstream-to', "$Remote/$LocalBranch", $LocalBranch)) }
    }
}

# ---------------------------------------------------------------- 既存 worktree の更新
if ($existing) {
    Write-Step "   同じブランチの worktree が既にあります: $existing"
    if (-not $Update) {
        Stop-Resume ("   そこは触りません。保存の内容に更新したいときは、手元に未コミットの変更が無いことを確かめて、-Update を付けて実行してください。`n   （手元に変更があるなら、先にコミットするか、別の場所に -Path で新しく作ってください）")
    }
    $st = (Invoke-Git -Dir $existing -GitArgs @('status', '--porcelain=v1', '--', '.', ':(exclude).handoff')).Out
    if ($st.Trim() -ne '') { Stop-Resume '   手元に未コミットの変更があるので、更新しません（上書きを防ぐため）。コミットするか、別の -Path に作ってください。' }
    $isAnc = (Invoke-Git -Dir $existing -GitArgs @('merge-base', '--is-ancestor', 'HEAD', $tip)).Code
    if ($isAnc -ne 0) { Stop-Resume '   手元のブランチに、保存の履歴に無いコミットがあります。手でマージするか、別の -Path に作ってください。' }
    if ($DryRun) { Stop-Resume "   [DryRun] $existing を保存の状態（$($tip.Substring(0,7))）に更新します。" 0 }
    $r = Invoke-Git -Dir $existing -GitArgs @('reset', '--quiet', '--hard', $tip)
    if ($r.Code -ne 0) { Stop-Resume ('更新に失敗: ' + $r.Err.Trim()) 2 }
    Restore-State -Dir $existing -LocalBranch $origBranch
    Write-Step "   更新しました: $existing"
    Show-Environment -Dir $existing
    exit 0
}

# ---------------------------------------------------------------- 新しい worktree
$localBranch = $origBranch
$lb = Invoke-Git -Dir $repoTop -GitArgs @('rev-parse', '--verify', '--quiet', "refs/heads/$origBranch")
if ($lb.Code -eq 0) {
    $localSha = $lb.Out.Trim()
    # 手元のブランチが「元のコミットの過去」なら、そのまま進めても何も失わない。それ以外は、名前を変えて作る
    $anc = (Invoke-Git -Dir $repoTop -GitArgs @('merge-base', '--is-ancestor', $localSha, $baseSha)).Code
    if ($anc -ne 0) {
        $localBranch = $origBranch + '-resume-' + (Get-Date).ToString('MMdd')
        Write-Step "   手元に同名のブランチがあり、履歴が食い違うので、別名で作ります: $localBranch"
    }
}
if (-not $Path) { $Path = Join-Path (Split-Path -Parent $repoTop) $leaf }
if (Test-Path -LiteralPath $Path) { Stop-Resume "作る場所にすでにフォルダがあります: $Path`n-Path で別の場所を指定してください。" }

$orcaExe = $null
if (-not $NoOrca) { $orcaExe = Find-Exe 'orca' }

if ($DryRun) {
    Write-Step ''
    Write-Step "[DryRun] 作る場所: $Path"
    Write-Step "[DryRun] ブランチ: $localBranch（元のコミット $($baseSha.Substring(0,7)) の位置）＋ 未コミットの変更を再現"
    Write-Step "[DryRun] 作り方: $(if ($orcaExe) { 'Orca（orca worktree create）' } else { 'git worktree add' })"
    exit 0
}

$newPath = $null
if ($orcaExe) {
    Write-Step '== Orca の worktree を作っています（場所は Orca が決めます）'
    # Orca は「名前」から場所を決めるので、-Path を指定したときは Orca を使わない
    $useOrca = $true
    if ($PSBoundParameters.ContainsKey('Path')) { $useOrca = $false; Write-Step '   -Path が指定されたので、git の worktree として作ります（Orca の画面には出ません）。' }
    if ($useOrca) {
        # Orca は、リポを「本体のフォルダ（git worktree list の最初）」で覚えている。worktree のパスでは見つからない
        $mainPath = $repoTop
        foreach ($line in ($wl -split "`r?`n")) { if ($line -like 'worktree *') { $mainPath = $line.Substring(9); break } }
        $o = $null
        foreach ($sel in @(('path:' + $mainPath), ('name:' + (Split-Path -Leaf $mainPath)))) {
            $o = Invoke-Native -File $orcaExe -ArgList @('worktree', 'create', '--repo', $sel, '--name', $leaf, '--branch', $localBranch, '--base-branch', $tip, '--setup', 'skip', '--json') -TimeoutSec 180
            if ($o.Code -eq 0 -or $o.Out -notmatch 'repo_not_found') { break }
        }
        if ($o.Code -eq 0) {
            try {
                $j = Get-JsonObject $o.Out
                $res = Get-Field $j 'result'
                $wtObj = Get-Field $res 'worktree'
                if ($wtObj) { $newPath = [string](Get-Field $wtObj 'path') }
                if (-not $newPath) { $newPath = [string](Get-Field $res 'path') }
            } catch { }
        }
        if (-not $newPath) {
            Write-Step ('   Orca での作成に失敗したので、git の worktree で作ります: ' + (($o.Out + ' ' + $o.Err).Trim() -replace '\s+', ' '))
        }
    }
}
if (-not $newPath) {
    Write-Step "== git の worktree を作っています: $Path"
    $r = Invoke-Git -Dir $repoTop -GitArgs @('worktree', 'add', '--quiet', '--detach', $Path, $tip) -TimeoutSec 300
    if ($r.Code -ne 0) { Stop-Resume ('worktree の作成に失敗: ' + $r.Err.Trim()) 2 }
    $newPath = $Path
}
try {
    Restore-State -Dir $newPath -LocalBranch $localBranch
} catch {
    Stop-Resume ("worktree は作りましたが、状態の再現に失敗しました: $newPath`n" + $_.Exception.Message + "`n（中身は保存のコミット $($tip.Substring(0,7)) のままです。git reset --mixed $($baseSha.Substring(0,7)) を手で実行できます）") 2
}
Write-Step "   作りました: $newPath（ブランチ $localBranch）"

if ($Install) {
    $npm = Find-Exe 'npm'
    if ($npm) {
        Write-Step '== npm install を実行しています（package-lock.json が変わっても上げないこと）'
        $n = Invoke-Native -File $npm -ArgList @('install', '--no-audit', '--no-fund') -WorkDir $newPath -TimeoutSec 900
        if ($n.Code -ne 0) { Write-Step ('   npm install に失敗: ' + ($n.Err.Trim() -replace '\s+', ' ')) }
    } else { Write-Step '   npm が見つかりません。Node.js を入れてから npm install をしてください。' }
}
Show-Environment -Dir $newPath
exit 0
