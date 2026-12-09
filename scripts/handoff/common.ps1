# handoff.ps1 / resume.ps1 の共通の道具（Windows PowerShell 5.1 と pwsh 7 のどちらでも動く）
#
# なぜ自前の実行関数を持つか：
#   PowerShell 5.1 は、外部コマンド（git など）が標準エラーに文字を出すだけで「エラー」扱いになり、
#   `$ErrorActionPreference = 'Stop'` だと無人実行の途中で止まってしまう。
#   System.Diagnostics.Process で標準出力と標準エラーを別々に受け取れば、終了コードだけで成否を決められる。

function ConvertTo-ArgString {
    # Windows のコマンドライン規則（空白・ダブルクォートを含む引数を囲み、中のクォートを逃がす）
    param([string[]]$ArgList)
    $parts = foreach ($a in $ArgList) {
        if ($null -eq $a) { $a = '' }
        if ($a -ne '' -and $a -notmatch '[\s"]') { $a; continue }
        $s = $a -replace '(\\*)"', '$1$1\"'      # クォートの直前の \ は2倍にして、クォートを \" にする
        $s = $s -replace '(\\+)$', '$1$1'          # 末尾の \ は、閉じのクォートを逃がさないよう2倍にする
        '"' + $s + '"'
    }
    return ($parts -join ' ')
}

function Find-Exe {
    # コマンド名から実行ファイルの場所を探す。見つからなければ $null
    param([string]$Name)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue | Where-Object { $_.CommandType -eq 'Application' } | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    return $null
}

function Invoke-Native {
    # 外部コマンドを実行して、終了コード・標準出力・標準エラーを返す（時間切れなら子プロセスごと止める）
    param(
        [string]$File,
        [string[]]$ArgList = @(),
        [string]$WorkDir,
        [hashtable]$EnvSet,
        [string[]]$EnvRemove,
        [int]$TimeoutSec = 120,
        [string]$InputText
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $ext = [System.IO.Path]::GetExtension($File).ToLowerInvariant()
    if ($ext -eq '.cmd' -or $ext -eq '.bat') {
        $psi.FileName = $env:ComSpec
        $psi.Arguments = '/c "' + (ConvertTo-ArgString (@($File) + $ArgList)) + '"'
    } else {
        $psi.FileName = $File
        $psi.Arguments = ConvertTo-ArgString $ArgList
    }
    if ($WorkDir) { $psi.WorkingDirectory = $WorkDir }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = $true
    $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $psi.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
    if ($EnvSet) { foreach ($k in $EnvSet.Keys) { $psi.EnvironmentVariables[$k] = [string]$EnvSet[$k] } }
    if ($EnvRemove) { foreach ($k in $EnvRemove) { if ($psi.EnvironmentVariables.ContainsKey($k)) { $psi.EnvironmentVariables.Remove($k) } } }

    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    if ($InputText) {
        $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($InputText)
        try { $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length); $p.StandardInput.BaseStream.Flush() } catch { }
    }
    $p.StandardInput.Close()      # 入力待ちで止まらないように、すぐ閉じる
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    $timedOut = $false
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
        $timedOut = $true
        try {
            if ($env:OS -eq 'Windows_NT') { & taskkill.exe /PID $p.Id /T /F 2>$null | Out-Null } else { $p.Kill() }
        } catch { }
        [void]$p.WaitForExit(5000)
    } else {
        $p.WaitForExit()          # 非同期の読み取りが終わるのを待つ
    }
    $code = -1
    try { if ($p.HasExited) { $code = $p.ExitCode } } catch { }
    $outText = ''
    $errText = ''
    try { $outText = $outTask.Result } catch { }
    try { $errText = $errTask.Result } catch { }
    return [pscustomobject]@{ Code = $code; Out = $outText; Err = $errText; TimedOut = $timedOut }
}

function Invoke-Git {
    # git を実行する。-C で作業フォルダを指定。文字化け・認証の入力待ちが起きないようにしてある
    param(
        [string]$Dir,
        [string[]]$GitArgs,
        [hashtable]$EnvSet,
        [int]$TimeoutSec = 120,
        [string]$InputText
    )
    $git = Find-Exe 'git'
    if (-not $git) { throw 'git が見つかりません。Git をインストールしてください。' }
    $envAll = @{ GIT_TERMINAL_PROMPT = '0'; GCM_INTERACTIVE = 'never' }
    if ($EnvSet) { foreach ($k in $EnvSet.Keys) { $envAll[$k] = $EnvSet[$k] } }
    $all = @('-c', 'core.quotepath=false') + $GitArgs
    return Invoke-Native -File $git -ArgList $all -WorkDir $Dir -EnvSet $envAll -TimeoutSec $TimeoutSec -InputText $InputText
}

function Get-JsonObject {
    # JSON の文字列を読む。5.1 は大きな JSON で ConvertFrom-Json が詰まることがあるので、専用の読み取りを使う
    param([string]$Text)
    $i = $Text.IndexOf('{')
    if ($i -lt 0) { return $null }
    $Text = $Text.Substring($i)
    if ($PSVersionTable.PSVersion.Major -ge 6) { return ($Text | ConvertFrom-Json) }
    Add-Type -AssemblyName System.Web.Extensions
    $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength = [int]::MaxValue
    $ser.RecursionLimit = 200
    return $ser.DeserializeObject($Text)
}

function Get-Field {
    # 辞書（5.1 の JSON）でもオブジェクト（pwsh の JSON）でも、同じ書き方で値を取る
    param($Obj, [string]$Name)
    if ($null -eq $Obj) { return $null }
    if ($Obj -is [System.Collections.IDictionary]) {
        # 5.1 の辞書は、無いキーを引くと例外になるので、キーの一覧から探す
        foreach ($k in $Obj.Keys) { if ([string]$k -eq $Name) { return $Obj[$k] } }
        return $null
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($prop) { return $prop.Value }
    return $null
}

function Get-NormPath {
    # パスの比較用（大文字小文字・\ と / の違いを無くす）
    param([string]$Path)
    if (-not $Path) { return '' }
    return $Path.Replace('\', '/').TrimEnd('/').ToLowerInvariant()
}

# 秘密情報・重いものの目印。git の除外指定（パスの書き方）と、あとから結果を確かめる正規表現の両方を持つ。
#   .gitignore だけに頼らない（古いブランチは .gitignore が古いことがあるため）。
$script:SecretPathspecs = @(
    ':(exclude,glob)**/node_modules/**',
    ':(exclude,glob)**/.env',
    ':(exclude,glob)**/.env.*',
    ':(exclude,glob)**/*.pem',
    ':(exclude,glob)**/*.key',
    ':(exclude,glob)**/*.p12',
    ':(exclude,glob)**/*.pfx',
    ':(exclude,glob)**/*.jks',
    ':(exclude,glob)**/*.keystore',
    ':(exclude,glob)**/*.log',
    ':(exclude,glob)**/credentials*.json',
    ':(exclude,glob)**/service-account*.json',
    ':(exclude,glob)**/id_rsa',
    ':(exclude,glob)**/id_dsa',
    ':(exclude,glob)**/id_ecdsa',
    ':(exclude,glob)**/id_ed25519',
    ':(exclude,glob)**/.npmrc',
    ':(exclude,glob)**/.netrc',
    ':(exclude,glob)**/.pgpass',
    ':(exclude,glob)**/.claude/settings.local.json',
    ':(exclude,glob)dev/demo/.data/**',
    ':(exclude,glob)dev/demo/.data-sf.json'
)
$script:SecretPathRegex = '(?i)(^|/)(node_modules/|\.env($|\.)|[^/]*\.(pem|key|p12|pfx|jks|keystore|log)$|credentials[^/]*\.json$|service-account[^/]*\.json$|id_(rsa|dsa|ecdsa|ed25519)$|\.npmrc$|\.netrc$|\.pgpass$|\.claude/settings\.local\.json$|dev/demo/\.data)'

function Test-SecretPath {
    param([string]$RelPath)
    return ($RelPath.Replace('\', '/') -match $script:SecretPathRegex)
}

function Test-SecretText {
    # メモの本文に、鍵・トークンの値らしい文字列が混ざっていないか（スキルで「値は書かない」と指示してあるが、念のため）
    param([string]$Text)
    if (-not $Text) { return $false }
    $pats = @(
        '-----BEGIN [A-Z ]*PRIVATE KEY-----',
        '\b(sk|rk)-[A-Za-z0-9_-]{20,}',
        '\bgh[pousr]_[A-Za-z0-9]{30,}',
        '\bgithub_pat_[A-Za-z0-9_]{30,}',
        '\bxox[abprs]-[A-Za-z0-9-]{10,}',
        '\bAKIA[0-9A-Z]{16}\b',
        '\bAIza[0-9A-Za-z_-]{30,}',
        '(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{24,}',
        '(?i)(api[_-]?key|secret|token|password|passwd|database_url|connection[_-]?string)\w*\s*[=:]\s*["'']?[^\s"''`]{16,}',
        '(?i)postgres(ql)?://[^\s:]+:[^\s@]+@'
    )
    foreach ($p in $pats) { if ($Text -match $p) { return $true } }
    return $false
}

function Get-RepoRoot {
    # このスクリプトのあるリポの worktree の根
    param([string]$StartDir)
    $r = Invoke-Git -Dir $StartDir -GitArgs @('rev-parse', '--show-toplevel')
    if ($r.Code -ne 0) { throw "git のリポジトリではありません: $StartDir" }
    return $r.Out.Trim()
}

function Get-DefaultLogDir {
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = $env:XDG_STATE_HOME }
    if (-not $base) { $base = Join-Path $HOME '.local/state' }
    return (Join-Path $base 'kinbot-handoff')
}

# 一時ファイルの置き場（Windows 以外では $env:TEMP が無いので、.NET に聞く）
$script:TmpDir = [System.IO.Path]::GetTempPath()

function Set-Utf8Console {
    try {
        $enc = New-Object System.Text.UTF8Encoding($false)
        [Console]::OutputEncoding = $enc
        $global:OutputEncoding = $enc
    } catch { }
}
