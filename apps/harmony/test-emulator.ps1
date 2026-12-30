#Requires -Version 7.2
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if (!$IsWindows) { throw '请在 Windows 仓库根目录运行 pnpm test:harmony。' }

$scenarios = [ordered]@{
    transcription = { Invoke-Check '转写' { Invoke-ReaderScenario 'Transcription' @('seed', 'verify') 19284 } }
    continue = { Invoke-Check '自动转写续接' { Invoke-ReaderScenario 'Continue' @('verify') 19286 } }
    dictation = { Invoke-Check '对话听写' { Invoke-ReaderScenario 'Dictation' @('verify') 19288 } }
    chat = { Invoke-Check '对话' { Invoke-Chat } }
    analysis = { Invoke-Check '概览' { Invoke-ReaderScenario 'Analysis' @('verify') 19281 } }
    settings = { Invoke-Check '设置' { Invoke-ReaderScenario 'Settings' @('seed', 'verify') } }
    speech = { Invoke-Check '朗读' { Invoke-ReaderScenario 'Speech' @('seed', 'verify') 19285 } }
    media = { Invoke-Check '富媒体' { Invoke-RichMedia } }
    share = { Invoke-Check '分享' { Invoke-Share } }
    auth = { Invoke-Check '账号' { Invoke-Auth } }
    asr = { Invoke-Check '语音配置' { Invoke-Asr } }
    replay = {
        foreach ($count in 2, 10, 50) { Invoke-Replay $count }
        $summary.reader = Save-Reader 'reader' @('69 段', '字幕', '摘录', '英文') -Visual
    }
    reading = { Invoke-Check '阅读' { Invoke-Reading } }
    archive = { Invoke-Archive }
    network = { Invoke-Network }
    model = { Invoke-Model }
    formula = {
        foreach ($mode in 'light', 'dark') {
            $instance = Start-Sample "--ps formula $mode"
            $label = if ($mode -eq 'light') { '浅色' } else { '深色' }
            $view = Save-Reader "formula-$mode" @('等比数列', "KaTeX · $label", '\unknown{x+1}', '首项', '乘公比', '下一项', '矢量图') -Visual
            $view + $instance
        }
    }
}

$checkOnly = $args.Count -eq 1 -and $args[0] -eq '--check'
$stopEmulator = $args.Count -eq 1 -and $args[0] -eq '--stop-emulator'
$keepEmulator = $args -contains '--keep-emulator'
$options = @($args | Where-Object { $_ -ne '--keep-emulator' })
$only = !$checkOnly -and !$stopEmulator -and $options.Count -gt 0
$selected = @($scenarios.Keys)
$usage = "用法：pnpm test:harmony [--only chat,analysis] [--keep-emulator] 或 pnpm test:harmony --stop-emulator。可选场景：$($selected -join ', ')。"
if ($args.Count - $options.Count -gt 1) { throw $usage }
if ($only) {
    if ($options.Count -ne 2 -or $options[0] -ne '--only') { throw $usage }
    $requested = ($options[1] -split ',').Trim()
    foreach ($id in $requested) {
        if (!$scenarios.Contains($id)) { throw "未知场景「$id」。$usage" }
    }
    $selected = @($selected | Where-Object { $_ -in $requested })
}

$settings = Join-Path $PSScriptRoot 'local.properties'
if (!(Test-Path -LiteralPath $settings)) { throw '请按 apps/harmony/README.md 创建 local.properties，指定本地工具链和模拟器目录。' }
$config = ConvertFrom-StringData (Get-Content -LiteralPath $settings -Raw).Replace('\', '/')
function Get-LocalPath([string]$key) {
    $value = $config[$key]
    if (!$value -or ![IO.Path]::IsPathFullyQualified($value)) { throw "请在 $settings 中填写 $key 的绝对路径。" }
    return (Get-Item -LiteralPath $value).FullName
}

$root = Get-LocalPath 'harmony.home'
$env:JAVA_HOME = Get-LocalPath 'java.home'
$env:GRADLE_USER_HOME = Get-LocalPath 'gradle.user.home'
$env:KONAN_DATA_DIR = Get-LocalPath 'konan.data.dir'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
if (!$checkOnly) {
    $env:DEVECO_SDK_HOME = Get-LocalPath 'sdk.dir'
    $kit = Split-Path $env:DEVECO_SDK_HOME
    $emulator = (Get-Item -LiteralPath "$kit\emulator\Emulator.exe").FullName
    $tools = "$env:DEVECO_SDK_HOME\default\openharmony\toolchains"
    $hdc = (Get-Item -LiteralPath "$tools\hdc.exe").FullName
    $env:DEVECO_NODE_HOME = Split-Path (Get-Command node.exe).Source
    $env:PATH = "$kit\bin;$tools;$env:PATH"
    $ability = (Get-Content -Raw -LiteralPath "$PSScriptRoot\arkui\entry\src\main\module.json5" | ConvertFrom-Json).module.mainElement
}
$env:HVIGOR_USER_HOME = "$root\cache\hvigor"
$env:NODE_COMPILE_CACHE = "$root\cache\node"
$env:NPM_CONFIG_CACHE = "$root\cache\package-cache"
$env:HOME = $env:USERPROFILE = "$root\profile"
$env:APPDATA = "$env:HOME\AppData\Roaming"
$env:LOCALAPPDATA = "$env:HOME\AppData\Local"
$env:TEMP = $env:TMP = $env:TMPDIR = "$root\tmp"
$null = [IO.Directory]::CreateDirectory($env:TEMP)
$null = [IO.Directory]::CreateDirectory($env:HOME)

$name = 'BiliScript_API26'
$instances = "$root\emulator\instances"
$images = "$root\emulator\images"
$sessionFile = "$root\emulator\$name.session.json"
$gradle = "$PSScriptRoot\gradle\run.ps1"
$port = 15626
$target = "127.0.0.1:$port"
$server = '127.0.0.1:8710'
$run = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$category = if ($checkOnly) { 'check' } else { 'emulator' }
$reports = "$PSScriptRoot\build\reports\$category\$run-$PID"

function Set-Stage([string]$next) {
    $now = $clock.ElapsedMilliseconds
    if ($stage.name) {
        $elapsed = $now - $stage.start
        $timings[$stage.name] = $elapsed
        Write-Host "[harmony] $($stage.name) 耗时 $elapsed ms。"
    }
    $stage.name = $next
    $stage.start = $now
    if (!$next) { $timings.total = $now }
}

function Wait-Ready([string]$step, [int]$seconds, [scriptblock]$check, $buildJob) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($buildJob.State -eq 'Failed') { throw "构建失败，停止$step。" }
        $value = & $check
        if ($value) { return $value }
        if ($device -and $device.WaitForExit(300)) { throw "$step 时模拟器已退出。" }
    } while ($timer.Elapsed.TotalSeconds -lt $seconds)
    throw "$step 超时，请检查 $reports。"
}

function Invoke-Hdc([string[]]$command, [int]$timeout = 15) {
    $info = [Diagnostics.ProcessStartInfo]::new($hdc)
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardOutput = $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    foreach ($arg in @('-p', '-s', $server) + $command) { $info.ArgumentList.Add($arg) }
    $child = [Diagnostics.Process]::Start($info)
    try {
        $out = $child.StandardOutput.ReadToEndAsync()
        $err = $child.StandardError.ReadToEndAsync()
        if (!$child.WaitForExit($timeout * 1000)) {
            $child.Kill()
            throw "HDC $($command[0]) 超时。"
        }
        $result = ($out.Result + $err.Result).Trim()
        if ($child.ExitCode -or $result -match '^\[Fail\]') { throw "HDC 命令失败。$result" }
        return $result
    } finally { $child.Dispose() }
}

function Invoke-DeviceShell([string]$line) {
    # 只有紧接着可见性断言的点击才能复用布局。旋转、重启、按键等设备操作都会使它失效。
    $script:pressNodes = $null
    Invoke-Hdc @('-t', $target, 'shell', $line)
}

function Get-Listener([int]$number) {
    $ids = @(Get-NetTCPConnection -LocalPort $number -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
    if ($ids.Count -gt 1) { throw "端口 $number 有多个监听进程，请先核实占用。" }
    return $ids[0]
}

function Assert-Instance([switch]$Stopping) {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($device.Id)"
    $line = "$($process.CommandLine)".Replace('"', '') + ' '
    $owner = Get-Listener $port
    if ($device.HasExited -or (($owner -or !$Stopping) -and $owner -ne $device.Id) -or $process.ExecutablePath -ne $emulator -or
        !$line.Contains("-start $name ") -or !$line.Contains("-instancePath $instances ") -or !$line.Contains("-hdcPort $port ")) {
        throw "端口 $port 未指向指定的 $name，停止操作。"
    }
}

function Read-GradleTimings {
    $file = "$reports\gradle-tasks.jsonl"
    if (!(Test-Path -LiteralPath $file)) { return }
    foreach ($row in (Get-Content -LiteralPath $file | ConvertFrom-Json)) {
        $phase = if ($row.task.StartsWith('compile')) { 'compile' } else { 'link' }
        $timings[$phase] += $row.ms
        Write-Host "[harmony] $($row.task) $($row.outcome) $($row.ms) ms，Gradle PID $($row.pid)。"
    }
}

function Start-Sample([string]$parameters) {
    Assert-Instance
    $stop = Invoke-DeviceShell "aa force-stop $bundle"
    if ($stop -notmatch 'force stop process successfully') { throw "停止样本失败。$stop" }
    $null = Wait-Ready '等待样本停止' 15 { !(Invoke-DeviceShell "pidof $bundle") }
    $since = [long](Invoke-DeviceShell 'date +%s%3N')
    if ($since -le 0) { throw '无法获取模拟器时间，停止采集以免误读之前的回放。' }
    $start = "aa start -b $bundle -a $ability $parameters"
    $null = Wait-Ready '等待模拟器解锁并启动样本' 30 {
        $reply = Invoke-DeviceShell $start
        if ($reply -match 'start ability successfully') { return $true }
        if ($reply -notmatch 'Error Code:\s*10106102') { throw "启动样本失败。$reply" }
    }
    $appPid = Wait-Ready '获取新进程号' 15 { Invoke-DeviceShell "pidof $bundle" }
    if ($appPid -notmatch '^\d+$') { throw '未能唯一确定样本进程。' }
    return @{ since = $since; appPid = $appPid }
}

function Wait-SampleLog($instance, [string]$prefix, [string]$log, [int]$timeout = 120) {
    $appPid = $instance.appPid
    # HiLog 的旧行会被覆盖。按完整日志行去重，保留本次进程先前已采集的记录。
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $null = Wait-Ready "等待 $prefix 回放" $timeout {
        $raw = Invoke-DeviceShell "hilog -x -P $appPid -T BiliScript -v epoch"
        $lines = @($raw -split '\r*\n' | Where-Object {
            $_ -match "^(\d+)\.(\d{3})\s+$appPid\s+\d+ . A00000/BiliScript: $prefix " -and
                [long]($Matches[1] + $Matches[2]) -ge $instance.since
        })
        $fresh = @($lines | Where-Object { $seen.Add($_) })
        if ($fresh.Count) { $fresh | Add-Content -LiteralPath $log }
        if ($lines -match "$prefix (end |failed |round=\d+ failed:)") { return $true }
        if ((Invoke-DeviceShell "pidof $bundle") -ne $appPid) { throw "回放中途退出，请检查 $log。" }
    }
}

function Invoke-Replay([int]$rounds) {
    $instance = Start-Sample "--pi rounds $rounds"
    $log = "$reports\$rounds.log"
    Wait-SampleLog $instance 'JSVM' $log
    $json = & node "$PSScriptRoot\verify-replay.mjs" $build.hap $log "Windows 本地模拟器 $name"
    if ($LASTEXITCODE) { throw "JSVM 校验失败，请检查 $log。" }
    $result = $json | ConvertFrom-Json
    if ($result.rounds -ne $rounds -or $result.api -ne 26 -or $result.abi -ne 'x86_64' -or $result.sha256 -ne $build.sha256) {
        throw "轮次、系统、架构或包哈希与本次请求不一致，请检查 $log。"
    }
    $json | Set-Content -LiteralPath "$reports\$rounds.json"
    Write-Host "[harmony] JSVM $rounds 轮通过，batch=$($result.batch)。"
    return $result
}

function Get-ReaderNodes($node, $inside = $false) {
    $attributes = $node.attributes
    if ($attributes.bundleName) { $inside = $attributes.bundleName -eq $bundle }
    if ($inside -and $attributes.visible -eq 'true') { $attributes }
    foreach ($child in $node.children) { Get-ReaderNodes $child $inside }
}

function Read-DeviceLayout([string]$file) {
    $layout = Invoke-DeviceShell "uitest dumpLayout -p $file.json >/dev/null && cat $file.json"
    if (!$layout) { throw '无法读取模拟器布局树。' }
    return $layout
}

function Read-ReaderNodes([string]$file) {
    Get-ReaderNodes (Read-DeviceLayout $file | ConvertFrom-Json -AsHashtable)
}

function Get-ReaderPoint($layout, [string]$label) {
    $nodes = @($layout | Where-Object { $_.text -eq $label -or $_.description -eq $label })
    $controls = @($nodes | Where-Object { $_.type -ne 'Text' })
    if ($controls.Count) { $nodes = $controls }
    if ($nodes.Count -ne 1 -or $nodes[0].bounds -notmatch '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') { return }
    if ([int]$Matches[3] -le [int]$Matches[1] -or [int]$Matches[4] -le [int]$Matches[2]) { return }
    $x = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
    $y = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
    return "$x $y"
}

function Press-Reader([string]$label) {
    $point = Get-ReaderPoint $script:pressNodes $label
    if (!$point) {
        $file = "/data/local/tmp/biliscript-$run-$PID"
        try {
            $point = Wait-Ready "定位 $label" 15 { Get-ReaderPoint @(Read-ReaderNodes $file) $label }
        } finally {
            $null = Invoke-DeviceShell "rm -f $file.json"
        }
    }
    $null = Invoke-DeviceShell "uitest uiInput click $point"
}

function Set-ReaderWindow([string]$parameters) {
    $reply = Invoke-DeviceShell "aa start -b $bundle -a $ability $parameters"
    if ($reply -notmatch 'start ability successfully') { throw "无法调整阅读窗口。$reply" }
}

function Set-ReaderOrientation([string]$orientation) {
    Set-ReaderWindow "--ps orientation $orientation"
    $file = "/data/local/tmp/biliscript-rotation-$run-$PID"
    try {
        $null = Wait-Ready "等待阅读器窗口 $orientation" 20 {
            $surface = Read-ReaderNodes $file | Where-Object type -eq 'XComponent' | Select-Object -First 1
            if ($surface.bounds -match '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') {
                $wide = ([int]$Matches[3] - [int]$Matches[1]) -gt ([int]$Matches[4] - [int]$Matches[2])
                return $wide -eq ($orientation -eq 'landscape')
            }
        }
    } finally {
        $null = Invoke-DeviceShell "rm -f $file.json"
    }
}

function Read-ReaderBounds {
    $file = "/data/local/tmp/biliscript-$run-$PID"
    try {
        $nodes = @(Read-ReaderNodes $file)
        $surface = $nodes | Where-Object type -eq 'XComponent' | Select-Object -First 1
        if (!$surface -or $surface.bounds -notmatch '^\[0,0\]\[(\d+),(\d+)\]$') {
            throw '无法确定横屏 Compose 容器的像素宽度。'
        }
        $outer = [int]$Matches[1]
        $height = [int]$Matches[2]
        # 横屏时 Compose 安全区和系统避让区可能不同，取内容外层占满高度的最大矩形。
        $content = $nodes | Where-Object type -eq 'CustomFrameNode' | ForEach-Object {
            if ($_.bounds -ne $surface.bounds -and $_.bounds -match "^\[(\d+),0\]\[(\d+),$height\]$") {
                [int]$Matches[2] - [int]$Matches[1]
            }
        } | Measure-Object -Maximum
        $inner = if ($content.Count) { $content.Maximum } else { $outer }
        return @{ outer = $outer; inner = $inner; inset = $outer - $inner }
    } finally {
        $null = Invoke-DeviceShell "rm -f $file.json"
    }
}

function Measure-ReaderWidth($instance, [int]$width) {
    $inset = (Read-ReaderBounds).inset
    $since = [long](Invoke-DeviceShell 'date +%s%3N')
    Set-ReaderWindow "--pi readerWidth $width --pi readerInset $inset"
    Wait-Ready "检查阅读可用宽度 $width vp" 15 {
        $raw = Invoke-DeviceShell "hilog -x -P $($instance.appPid) -T BiliScript -v epoch"
        $records = ($raw -split '\r*\n' | Where-Object {
            $_ -match '^(\d+)\.(\d{3})\s+' -and [long]($Matches[1] + $Matches[2]) -ge $since
        }) -join " "
        if ($records -notmatch "Reader target=$width inset=(\d+(\.\d+)?)") { return }
        $padding = [double]$Matches[1]
        if ($records -notmatch 'Reader vp=(\d+(\.\d+)?) x (\d+(\.\d+)?)') { return }
        $container = [double]$Matches[1]
        $bounds = Read-ReaderBounds
        $available = $container * $bounds.inner / $bounds.outer
        if ($bounds.inset -eq $inset -and [Math]::Abs($available - $width) -le 0.25) {
            return @{ requested = $width; container = $container; inset = $padding; available = $available; pixels = $bounds }
        }
    }
}

function Invoke-Reading {
    $seed = Start-Sample '--ps reader fixture'
    $homePage = Save-Reader 'home' @('打开伴读', '最近', '收藏', '暂无伴读记录', '打开离线双语样本')
    Press-Reader '打开伴读'
    $first = Save-Reader 'search-first' @('20/69 条匹配', '1/20')
    Press-Reader '下一条匹配字幕'
    $match = 'AI与幻觉的讨论中文第12段'
    $second = Save-Reader 'search-second' @('2/20', '0:24', $match)
    Set-ReaderWindow '--ps orientation landscape'
    $wide = Save-Reader 'search-landscape' @('2/20', '69 段', $match, '已选 0:00', '第一集草稿')
    $compactWidth = Measure-ReaderWidth $seed 599
    $narrow = Save-Reader 'search-599' @('2/20', '字幕', '摘录', $match) -Visual
    $boundaryWidth = Measure-ReaderWidth $seed 600
    $boundary = Save-Reader 'search-600' @('2/20', '69 段', '已选 0:00', $match, '第一集草稿') -Visual
    $expandedWidth = Measure-ReaderWidth $seed 601
    $expanded = Save-Reader 'search-601' @('2/20', '69 段', '已选 0:00', $match) -Visual
    Set-ReaderWindow '--pi readerWidth 0'
    Set-ReaderWindow '--ps orientation portrait'
    $portrait = Save-Reader 'search-portrait' @('2/20', '字幕', '摘录', $match)
    $sizes = Invoke-DeviceShell "hilog -x -P $($seed.appPid) -T BiliScript -v epoch"
    $sizes -split '\r*\n' | Where-Object { $_ -match 'Reader (vp|target)=' } | Set-Content -LiteralPath "$reports\reader-vp.log"
    if ((Invoke-DeviceShell "pidof $bundle") -ne $seed.appPid) { throw '调整窗口后应用进程已切换。' }
    Press-Reader '清空字幕搜索'
    Press-Reader 'English'
    $cue = 'EN-5 EN-6 AI EN-7 EN-8 hallucination'
    $english = Save-Reader 'english' @('搜索 51 条字幕', '0:09', $cue)
    Press-Reader $cue
    Press-Reader '高亮'
    Press-Reader $cue
    $highlighted = Save-Reader 'highlight' @('取消高亮', '引用', $cue)
    Press-Reader '引用'
    $quote = Save-Reader 'quote' @('已引用', "[0:09] $cue", '写下问题')
    Press-Reader '中文'
    Press-Reader '摘录'
    $draft = Save-Reader 'draft' @('第一集草稿', '已选 0:00')
    Press-Reader 'English'
    $restoredQuote = Save-Reader 'quote-again' @('已引用', "[0:09] $cue", '写下问题')
    Press-Reader '返回'
    $title = 'AI 与幻觉的讨论 · P1'
    $shelf = Save-Reader 'shelf' @($title, '最近', '收藏')
    $restore = Start-Sample '--ps reader restore'
    if ($restore.appPid -eq $seed.appPid) { throw '阅读回放未取得新进程。' }
    Press-Reader $title
    Press-Reader '摘录'
    $resumed = Save-Reader 'resume' @('网络不可用，正在阅读已保存的字幕', '已选 0:09', $cue)
    Press-Reader '字幕'
    Press-Reader $cue
    $marks = Save-Reader 'resume-marks' @('取消高亮', $cue)
    Press-Reader '取消'
    Press-Reader 'P1/4'
    Press-Reader '第二集'
    $part = Save-Reader 'part' @('P2/4', '搜索 69 条字幕')
    Press-Reader 'P2/4'
    Press-Reader '无字幕'
    $empty = Save-Reader 'empty' @('当前视频暂无可用字幕', '配置语音识别', 'AI 与幻觉的讨论 · P2')
    Press-Reader '配置语音识别'
    $setup = Save-Reader 'asr-setup' @('字幕识别', '无字幕时按需上传音频到所选平台，转写与听写共用，可能产生费用。')
    Press-Reader '返回'
    $null = Save-Reader 'settings-directory' @('设置', '字幕识别')
    Press-Reader '返回'
    $null = Save-Reader 'asr-back' @('配置语音识别', $title)
    Press-Reader $title
    Press-Reader 'P1/4'
    Press-Reader '请求失败'
    $failed = Save-Reader 'failed' @('字幕获取失败，请检查网络后重试。')
    Press-Reader '打开伴读'
    $preview = Save-Reader 'preview' @('当前视频仅可试看')
    Write-Host '[harmony] 已核对书架、检索定位、旋转、分栏、切轨、选段引用、高亮、重启和分 P。'
    return @{
        seed = $seed; restore = $restore; home = $homePage; shelf = $shelf; search = @($first, $second)
        window = @($wide, $narrow, $boundary, $expanded, $portrait)
        widths = @($compactWidth, $boundaryWidth, $expandedWidth)
        english = $english; highlight = $highlighted; quote = $quote; resume = $resumed; marks = $marks
        part = $part; empty = $empty; setup = $setup; failed = $failed; draft = $draft; restoredQuote = $restoredQuote
        preview = $preview
    }
}

function Save-Reader([string]$page, [string[]]$expected, [switch]$Visual) {
    $file = "/data/local/tmp/biliscript-$run-$PID"
    $lastSeen = [Collections.Generic.List[string]]::new()
    try {
        try {
            $view = Wait-Ready "检查 $page 的可见文本 $($expected -join '、')" 25 {
                $nodes = @(Read-ReaderNodes $file)
                $current = @($nodes | ForEach-Object { $_.text; $_.description } | Where-Object { $_ } | Sort-Object -Unique)
                $lastSeen.Clear()
                foreach ($item in $current) { $lastSeen.Add($item) }
                $labels = @($current | Where-Object { $_ -in $expected })
                if ($labels.Count -eq $expected.Count) { return @{ labels = $($labels); nodes = $nodes } }
            }
        } catch {
            $missing = @($expected | Where-Object { $_ -notin $lastSeen })
            $null = Invoke-DeviceShell "snapshot_display -f $file.jpeg"
            try { $null = Invoke-Hdc @('-t', $target, 'file', 'recv', "$file.jpeg", "$reports\$page-timeout.jpeg") } catch {}
            throw "$($_.Exception.Message) 缺失：$($missing -join '、')；已见：$($lastSeen -join ' | ')"
        }
        $result = @{ visible = $view.labels }
        if (!$only -or $Visual) {
            $snapshot = Invoke-DeviceShell "snapshot_display -f $file.jpeg"
            if ($snapshot -notmatch 'success: snapshot display') { throw '阅读器截图失败。' }
            $null = Invoke-Hdc @('-t', $target, 'file', 'recv', "$file.jpeg", "$reports\$page.jpeg")
            if (!(Get-Item -LiteralPath "$reports\$page.jpeg").Length) { throw '阅读器截图为空。' }
            $result.screenshot = "$page.jpeg"
        }
        Write-Host "[harmony] 已核对 $page 的 $($view.labels -join '、')。"
    } finally {
        $null = Invoke-DeviceShell "rm -f $file.json $file.jpeg"
    }
    $script:pressNodes = $view.nodes
    return $result
}

function Invoke-ArchiveStep([string]$phase) {
    $instance = Start-Sample "--ps archive $phase"
    $log = "$reports\archive-$phase.log"
    Wait-SampleLog $instance 'Archive' $log
    if (!(Select-String -Quiet -LiteralPath $log -Pattern "Archive end ok $phase$")) {
        throw "书架回放失败，请检查 $log。"
    }
    return $instance
}

function Invoke-Archive {
    $seed = Invoke-ArchiveStep 'seed'
    $delete = Invoke-ArchiveStep 'delete'
    $verify = Invoke-ArchiveStep 'verify'
    if (@($seed.appPid, $delete.appPid, $verify.appPid | Sort-Object -Unique).Count -ne 3) {
        throw '书架回放未取得三个独立进程。'
    }
    Write-Host '[harmony] 已核对书架冷启动恢复、彻底删除、迟到写入和普通对话隔离。'
    return @{ seed = $seed; delete = $delete; verify = $verify }
}

function Invoke-Network {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
    $info.ArgumentList.Add("$PSScriptRoot\replay\server.mjs")
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
    $endpoint = [Diagnostics.Process]::Start($info)
    $routes = @()
    try {
        $ready = $endpoint.StandardOutput.ReadLineAsync()
        if (!$ready.Wait(10000) -or !$ready.Result) { throw '本机测试端点启动失败。' }
        $ports = $ready.Result | ConvertFrom-Json
        foreach ($pair in @(@(19271, $ports.source), @(19272, $ports.target))) {
            $remote = "tcp:$($pair[0])"
            $local = "tcp:$($pair[1])"
            $reply = Invoke-Hdc @('-t', $target, 'rport', $remote, $local)
            if ($reply -notmatch 'OK') { throw "建立 $remote 反向转发失败。$reply" }
            $routes += ,@($remote, $local)
        }
        $seed = Start-Sample '--ps network seed'
        Wait-SampleLog $seed 'Network' "$reports\network-seed.log"
        if (!(Select-String -Quiet -LiteralPath "$reports\network-seed.log" -Pattern 'Network end ok seed$')) {
            throw 'Asset 保存失败，请检查 network-seed.log。'
        }
        $verify = Start-Sample '--ps network verify'
        if ($verify.appPid -eq $seed.appPid) { throw '网络回放未获取新进程。' }
        $log = "$reports\network-verify.log"
        Wait-SampleLog $verify 'Network' $log
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '本机测试端点未正常结束。' }
        $json = $endpoint.StandardOutput.ReadToEnd()
        $json | Set-Content -LiteralPath "$reports\network.json"
        $network = $json | ConvertFrom-Json
        $success = 'Network end ok verify restored=1 revoked=1 cancelled=1 retry=1 timeout=1 late_dropped=2 live=0$'
        if ($endpoint.ExitCode -or !$network.ok -or !(Select-String -Quiet -LiteralPath $log -Pattern $success)) {
            throw '网络回放失败，请检查 network-verify.log 与 network.json。'
        }
        Write-Host '[harmony] 已核对重启恢复、凭据隔离、跨块解析、取消、超时和迟到回调。'
        return @{ seed = $seed; verify = $verify; endpoint = $network }
    } finally {
        if (!$endpoint.HasExited) { $endpoint.Kill(); $endpoint.WaitForExit() }
        $endpoint.Dispose()
        $failures = foreach ($route in $routes) {
            try { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
            catch { $_.Exception.Message }
        }
        if ($failures) { throw ($failures -join '，') }
    }
}

function Invoke-Model {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
    $info.ArgumentList.Add("$PSScriptRoot\replay\model-server.mjs")
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
    $endpoint = [Diagnostics.Process]::Start($info)
    $routes = @()
    try {
        $ready = $endpoint.StandardOutput.ReadLineAsync()
        if (!$ready.Wait(10000) -or !$ready.Result) { throw '模型测试端点启动失败。' }
        $ports = $ready.Result | ConvertFrom-Json
        foreach ($pair in @(@(19271, $ports.source), @(19272, $ports.target))) {
            $remote = "tcp:$($pair[0])"
            $local = "tcp:$($pair[1])"
            $reply = Invoke-Hdc @('-t', $target, 'rport', $remote, $local)
            if ($reply -notmatch 'OK') { throw "建立 $remote 反向转发失败。$reply" }
            $routes += ,@($remote, $local)
        }
        $seed = Start-Sample '--ps model seed'
        Wait-SampleLog $seed 'Model' "$reports\model-seed.log"
        if (!(Select-String -Quiet -LiteralPath "$reports\model-seed.log" -Pattern 'Model end ok seed ')) {
            throw '模型 seed 失败，请检查 model-seed.log。'
        }
        $verify = Start-Sample '--ps model verify'
        if ($verify.appPid -eq $seed.appPid) { throw '模型回放未获取新进程。' }
        $log = "$reports\model-verify.log"
        Wait-SampleLog $verify 'Model' $log
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '模型测试端点未正常结束。' }
        $json = $endpoint.StandardOutput.ReadToEnd()
        $json | Set-Content -LiteralPath "$reports\model.json"
        $model = $json | ConvertFrom-Json
        $success = 'Model end ok verify restored=1 isolated_probe=1 switched=1 revoked_on_url_change=1 disabled_excluded=1 deleted=1$'
        if ($endpoint.ExitCode -or !$model.ok -or !(Select-String -Quiet -LiteralPath $log -Pattern $success)) {
            throw '模型 L2 回放失败，请检查 model-verify.log 与 model.json。'
        }
        Write-Host '[harmony] 已核对多平台编辑、重启恢复、并发连接测试隔离、模型切换、改地址吊销旧凭据与禁用删除。'
        return @{ seed = $seed; verify = $verify; endpoint = $model }
    } finally {
        if (!$endpoint.HasExited) { $endpoint.Kill(); $endpoint.WaitForExit() }
        $endpoint.Dispose()
        $failures = foreach ($route in $routes) {
            try { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
            catch { $_.Exception.Message }
        }
        if ($failures) { throw ($failures -join '，') }
    }
}

function Invoke-Share {
    $verify = Start-Sample '--ps share verify'
    $log = "$reports\share-verify.log"
    $cancel = Stop-SharePanel $verify 'share-panel.jpeg'
    Wait-SampleLog $verify 'Share' $log
    $success = 'Share end ok verify links=1 invalid_rejected=13 no_model_required=1 formats=srt,vtt,txt date_toggle=1 ts_toggle=1 quote_png=1 temp_cleaned=1 reads=[1-9]\d* uploads=0 cancelled=1$'
    if (!(Select-String -Quiet -LiteralPath $log -Pattern $success)) {
        throw '分享与导出 L2 回放失败，请检查 share-verify.log。'
    }
    Write-Host '[harmony] 已核对分 P 解析、非法链接拒绝、无模型复制分享、全轨 SRT/VTT/TXT 导出、日期时间戳开关、金句卡 PNG 与临时文件清理。'
    $incoming = Test-ShareWant
    return $verify + @{ cancelled = $cancel; incoming = $incoming }
}

function Invoke-Auth {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
    $info.ArgumentList.Add("$PSScriptRoot\replay\bili-auth-server.mjs")
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
    $endpoint = [Diagnostics.Process]::Start($info)
    $routes = @()
    try {
        $ready = $endpoint.StandardOutput.ReadLineAsync()
        if (!$ready.Wait(10000) -or !$ready.Result) { throw '账号测试端点启动失败。' }
        $ports = $ready.Result | ConvertFrom-Json
        $remote = 'tcp:19271'
        $local = "tcp:$($ports.port)"
        $reply = Invoke-Hdc @('-t', $target, 'rport', $remote, $local)
        if ($reply -notmatch 'OK') { throw "建立 $remote 反向转发失败。$reply" }
        $routes += ,@($remote, $local)

        $seed = Start-Sample '--ps auth seed'
        Wait-SampleLog $seed 'Auth' "$reports\auth-seed.log"
        if (!(Select-String -Quiet -LiteralPath "$reports\auth-seed.log" -Pattern 'Auth end ok seed ')) {
            throw '账号 seed 失败，请检查 auth-seed.log。'
        }
        $verify = Start-Sample '--ps auth verify'
        if ($verify.appPid -eq $seed.appPid) { throw '账号回放未获取新进程。' }
        $log = "$reports\auth-verify.log"
        Wait-SampleLog $verify 'Auth' $log
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '账号测试端点未正常结束。' }
        $json = $endpoint.StandardOutput.ReadToEnd()
        $json | Set-Content -LiteralPath "$reports\auth.json"
        $auth = $json | ConvertFrom-Json
        $success = 'Auth end ok verify restored=1 qr_rendered=1 library=1 video_part=1 expired=1 risk=1 late_dropped=1 switched=1 logout_cleared=1 anonymous_isolated=1$'
        if ($endpoint.ExitCode -or !$auth.ok -or !(Select-String -Quiet -LiteralPath $log -Pattern $success)) {
            throw '账号与个人库 L2 回放失败，请检查 auth-verify.log 与 auth.json。'
        }
        Write-Host '[harmony] 已核对扫码轮询、二维码渲染、个人库、分 P 打开、过期、风控、换号/退出迟到丢弃与匿名请求隔离。'
        return @{ seed = $seed; verify = $verify; endpoint = $auth }
    } finally {
        if (!$endpoint.HasExited) { $endpoint.Kill(); $endpoint.WaitForExit() }
        $endpoint.Dispose()
        $failures = foreach ($route in $routes) {
            try { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
            catch { $_.Exception.Message }
        }
        if ($failures) { throw ($failures -join '，') }
    }
}

function Invoke-Asr {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
    $info.ArgumentList.Add("$PSScriptRoot\replay\asr-guard-server.mjs")
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
    $endpoint = [Diagnostics.Process]::Start($info)
    $routes = @()
    try {
        $ready = $endpoint.StandardOutput.ReadLineAsync()
        if (!$ready.Wait(10000) -or !$ready.Result) { throw '语音识别守卫端点启动失败。' }
        $ports = $ready.Result | ConvertFrom-Json
        $remote = 'tcp:19271'
        $local = "tcp:$($ports.port)"
        $reply = Invoke-Hdc @('-t', $target, 'rport', $remote, $local)
        if ($reply -notmatch 'OK') { throw "建立 $remote 反向转发失败。$reply" }
        $routes += ,@($remote, $local)

        $seed = Start-Sample '--ps asr seed'
        Wait-SampleLog $seed 'Asr' "$reports\asr-seed.log"
        if (!(Select-String -Quiet -LiteralPath "$reports\asr-seed.log" -Pattern 'Asr end ok seed ')) {
            throw '语音识别配置 seed 失败，请检查 asr-seed.log。'
        }
        $verify = Start-Sample '--ps asr verify'
        if ($verify.appPid -eq $seed.appPid) { throw '语音识别配置回放未获取新进程。' }
        $log = "$reports\asr-verify.log"
        Wait-SampleLog $verify 'Asr' $log
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '语音识别守卫端点未正常结束。' }
        $json = $endpoint.StandardOutput.ReadToEnd()
        $json | Set-Content -LiteralPath "$reports\asr.json"
        $asr = $json | ConvertFrom-Json
        $success = 'Asr end ok verify restored=1 billing_guard=1 shared_config=1 fallback=1 deleted=1 zero_upload=1$'
        if ($endpoint.ExitCode -or !$asr.ok -or $asr.audioTrackRequests -ne 0 -or $asr.recognitionRequests -ne 0 -or
            !(Select-String -Quiet -LiteralPath $log -Pattern $success)) {
            throw '语音识别配置 L2 回放失败，请检查 asr-verify.log 与 asr.json。'
        }
        Write-Host '[harmony] 已核对语音识别配置、硅基流动计费限制、转写听写共用、自动选择回落、删除重启一致及零音轨/零识别上传。'
        return @{ seed = $seed; verify = $verify; endpoint = $asr }
    } finally {
        if (!$endpoint.HasExited) { $endpoint.Kill(); $endpoint.WaitForExit() }
        $endpoint.Dispose()
        $failures = foreach ($route in $routes) {
            try { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
            catch { $_.Exception.Message }
        }
        if ($failures) { throw ($failures -join '，') }
    }
}

function Invoke-ReaderScenario([string]$scenario, [string[]]$phases, [int]$portNumber = 0) {
    $id = $scenario.ToLowerInvariant()
    $endpoint = $route = $null
    $result = [ordered]@{}
    try {
        if ($portNumber) {
            $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
            $info.ArgumentList.Add("$PSScriptRoot\replay\$id-server.mjs")
            $info.CreateNoWindow = $true
            $info.UseShellExecute = $false
            $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
            $endpoint = [Diagnostics.Process]::Start($info)
            $ready = $endpoint.StandardOutput.ReadLineAsync()
            if (!$ready.Wait(15000) -or !$ready.Result) { throw "$scenario 测试端点启动失败。" }
            $local = ($ready.Result | ConvertFrom-Json).port
            $pair = @("tcp:$portNumber", "tcp:$local")
            $reply = Invoke-Hdc (@('-t', $target, 'rport') + $pair)
            if ($reply -notmatch 'OK') { throw "建立 $scenario 反向转发失败。$reply" }
            $route = $pair
        }
        foreach ($phase in $phases) {
            $process = Start-Sample "--ps $id $phase"
            if ($process.appPid -eq $result.seed.appPid) { throw "$scenario 回放没有重启。" }
            $log = "$reports\$id-$phase.log"
            Wait-SampleLog $process $scenario $log 240
            $expected = if ($scenario -eq 'Analysis') { 'ok ' } else { "ok $phase " }
            if (!(Select-String -LiteralPath $log -SimpleMatch "$scenario end $expected" -Quiet)) {
                throw "$scenario 回放未通过，请检查 $log。"
            }
            $result[$phase] = $process
        }
        if ($endpoint) {
            $json = $endpoint.StandardOutput.ReadToEndAsync()
            $endpoint.StandardInput.WriteLine('verify')
            if (!$endpoint.WaitForExit(15000)) { throw "$scenario 测试端点未正常结束。" }
            $json.Result | Set-Content -LiteralPath "$reports\$id.json"
            $result.endpoint = $json.Result | ConvertFrom-Json
            if ($endpoint.ExitCode -or $result.endpoint.ok -ne $true) { throw "$scenario 请求校验失败，请检查 $id.json。" }
        }
        Write-Host "[harmony] $scenario 回放通过。"
        return $result
    } finally {
        if ($endpoint) {
            if (!$endpoint.HasExited) {
                $endpoint.StandardInput.WriteLine('verify')
                if (!$endpoint.WaitForExit(5000)) { $endpoint.Kill(); $endpoint.WaitForExit() }
                $endpoint.StandardOutput.ReadToEnd() | Set-Content -LiteralPath "$reports\$id.json"
            }
            $endpoint.Dispose()
        }
        if ($route) { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
    }
}

function Invoke-Check([string]$scenarioLabel, [scriptblock]$check) {
    try {
        return & $check
    } catch {
        $message = "[$scenarioLabel] $($_.Exception.Message)"
        $failures.Add($message)
        Write-Warning $message
    }
}

function Stop-OwnedProcesses($device, $hdcProcess) {
    try {
        if ($device -and !$device.HasExited) {
            Assert-Instance -Stopping
            & $emulator -stop $name -instancePath $instances
            if ($LASTEXITCODE -or !$device.WaitForExit(30000)) { throw "请检查本轮模拟器进程 $($device.Id) 是否退出。" }
        }
    } finally {
        if ($hdcProcess -and !$hdcProcess.HasExited -and (Get-Listener 8710) -eq $hdcProcess.Id) {
            if ((Invoke-Hdc @('list', 'targets')) -eq '[Empty]') {
                $null = Invoke-Hdc @('kill')
                if (!$hdcProcess.WaitForExit(10000)) { throw '本轮 HDC 服务未退出。' }
            } else { Write-Warning 'HDC 仍有连接，保留服务。' }
        }
    }
}

function Get-SessionProcess($record, [string]$path) {
    if (!$record) { return }
    $process = Get-Process -Id $record.id -ErrorAction SilentlyContinue
    if ($process -and $process.Path -eq $path -and $process.StartTime.ToUniversalTime().Ticks -eq $record.start) {
        return $process
    }
}

function Stop-EmulatorSession {
    if (!(Test-Path -LiteralPath $sessionFile)) {
        Write-Host "[harmony] 没有脚本保留的 $name。"
        return
    }
    $session = Get-Content -LiteralPath $sessionFile -Raw | ConvertFrom-Json
    $device = Get-SessionProcess $session.device $emulator
    $hdcProcess = Get-SessionProcess $session.hdc $hdc
    if ($device) { Assert-Instance }
    Stop-OwnedProcesses $device $hdcProcess
    & $gradle stop $sessionFile
    Remove-Item -LiteralPath $sessionFile
    Write-Host "[harmony] 已结束 $name 的开发会话。"
}

function Invoke-Acceptance {
    Set-Stage 'prepare'
    Write-Host "[harmony] 报告目录 $reports"
    # 排队结束后随构建加载断言，避免回放途中读到新样本的脚本。
    if ('chat' -in $selected) {
        . "$PSScriptRoot\replay\chat-ui.ps1"
        . "$PSScriptRoot\replay\attachment-ui.ps1"
    }
    if ('media' -in $selected) { . "$PSScriptRoot\replay\rich-media.ps1" }
    if ('share' -in $selected) { . "$PSScriptRoot\replay\share-ui.ps1" }
    $info = & $emulator -list -details -instancePath $instances | ConvertFrom-Json | Where-Object name -eq $name
    if ($LASTEXITCODE -or $info.'os.apiVersion' -notlike '26.*' -or $info.'hw.cpu.arch' -ne 'x86_64' -or
        $info.imageRoot -ne $images -or [IO.Path]::GetFullPath($info.instancePath) -ne "$instances\$name") {
        throw "请按 apps/harmony/README.md 检查 $name、镜像和实例目录。"
    }
    $device = $null
    $owner = Get-Listener $port
    if ($owner) {
        $device = Get-Process -Id $owner
        Assert-Instance
        Write-Host "[harmony] 复用已启动的 $name。"
    } elseif ($info.isRunning -ne 'false') { throw "$name 已启动，但端口与 $target 不符。" }

    $revision = git -C $PSScriptRoot rev-parse HEAD
    $dirty = [bool](git -C $PSScriptRoot status --porcelain)
    $started = $hdcProcess = $null
    $startSession = $keepEmulator -and !$device
    $retained = $false
    $failures = [Collections.Generic.List[string]]::new()
    try {
        $hdcOwner = Get-Listener 8710
        if ($hdcOwner -and (Get-Process -Id $hdcOwner).Path -ne $hdc) { throw '端口 8710 已被其他程序占用，请先核实 HDC 服务。' }
        Set-Stage 'startup'
        Write-Host '[harmony] 并行构建未签名 HAP 和准备模拟器。'
        $mode = if ($only) { 'emulator' } else { 'full' }
        $job = Start-Job -ScriptBlock { param($runner) & $runner @args } -ArgumentList $gradle, $mode, $sessionFile, $reports, $startSession
        try {
            if (!$hdcOwner) {
                $hdcProcess = Start-Process -FilePath $hdc -ArgumentList '-m', '-s', $server -WindowStyle Hidden -PassThru
                $null = Wait-Ready '启动 HDC' 15 { (Get-Listener 8710) -eq $hdcProcess.Id }
            }
            if (!$device) {
                if (Get-Listener $port) { throw "端口 $port 已被占用。" }
                Write-Host "[harmony] 无窗口启动 $name。"
                $params = @('-start', $name, '-instancePath', ('"' + $instances + '"'), '-imageRoot', ('"' + $images + '"'),
                    '-hdcPort', $port, '-bootMode', 'coldboot', '-noWindow')
                $started = $device = Start-Process -FilePath $emulator -WorkingDirectory (Split-Path $emulator) -ArgumentList $params -WindowStyle Hidden -PassThru
                $null = Wait-Ready '等待模拟器端口' 90 { (Get-Listener $port) -eq $device.Id }
            }
            Assert-Instance
            $null = Wait-Ready '连接指定模拟器' 120 {
                if (((Invoke-Hdc @('list', 'targets')) -split '\r*\n') -contains $target) { return $true }
                $null = Invoke-Hdc @('tconn', $target)
            } $job
            $null = Wait-Ready '等待系统启动' 150 { (Invoke-DeviceShell 'param get bootevent.boot.completed') -eq 'true' } $job
            $api = Invoke-DeviceShell 'param get const.ohos.apiversion'
            $arch = Invoke-DeviceShell 'uname -m'
            $version = Invoke-DeviceShell 'param get const.product.software.version'
            if ($api -ne '26' -or $arch -ne 'x86_64' -or $version -notlike "emulator $($info.'os.softwareVersion')*") {
                throw "设备与 API 26 x86_64 镜像不符，取消安装。"
            }
        } finally {
            $timings.emulator = $clock.ElapsedMilliseconds - $stage.start
            # 即使设备准备失败，也要等构建释放共享输出目录后再交出设备锁。
            try {
                $build = Receive-Job $job -Wait -AutoRemoveJob
            } finally {
                $timings.build = [long]($job.PSEndTime - $job.PSBeginTime).TotalMilliseconds
                Read-GradleTimings
                Write-Host "[harmony] 构建 $($timings.build) ms，模拟器 $($timings.emulator) ms。"
            }
        }
        $bundle = $build.bundleName
        Assert-Instance
        Set-Stage 'install'
        Write-Host "[harmony] $version API $api $arch，安装 $bundle。"
        $install = Invoke-Hdc @('-t', $target, 'install', '-r', $build.hap) 120
        if ($install -notmatch 'install bundle successfully') { throw "安装失败。$install" }
        if ($startSession) {
            $session = @{ device = @{ id = $started.Id; start = $started.StartTime.ToUniversalTime().Ticks } }
            if ($hdcProcess) {
                $session.hdc = @{ id = $hdcProcess.Id; start = $hdcProcess.StartTime.ToUniversalTime().Ticks }
            }
            $session | ConvertTo-Json | Set-Content -LiteralPath $sessionFile
            $retained = $true
            Write-Host "[harmony] 保留 $name。开发结束后运行 pnpm test:harmony --stop-emulator。"
        }
        $summary = [ordered]@{
            revision = $revision
            dirty = $dirty
            system = $version
            emulator = @{ pid = $device.Id; reused = !$started }
            build = $build | Select-Object bundleName, versionName, versionCode, sha256, abis, compileSdk, minAPIVersion, cpf
            full = !$only
            scenarios = $selected
            failures = $failures
        }
        foreach ($id in $selected) {
            Set-Stage $id
            $summary[$id] = & $scenarios[$id]
        }
    } finally {
        Set-Stage 'cleanup'
        if (!$retained) {
            try { Stop-OwnedProcesses $started $hdcProcess }
            finally { if ($startSession) { & $gradle stop $sessionFile } }
        }
    }
    Set-Stage
    $summary.timingsMs = $timings
    $summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$reports\summary.json"
    if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
}

$encoding = [Console]::OutputEncoding
$timings = [ordered]@{}
$stage = @{ name = 'queue'; start = 0 }
$clock = [Diagnostics.Stopwatch]::StartNew()
if ($checkOnly) {
    $null = New-Item -ItemType Directory -Path $reports
    Write-Host "[harmony] 检查 x86_64 Kotlin 编译。$reports"
    try {
        & $gradle check $sessionFile $reports
    } finally {
        $timings.total = $clock.ElapsedMilliseconds
        Read-GradleTimings
        $timings | ConvertTo-Json | Set-Content -LiteralPath "$reports\timings.json"
        Write-Host "[harmony] 总耗时 $($timings.total) ms。"
    }
    return
}
$lock = [Threading.Mutex]::new($false, "Local\BiliScript-$name")
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    if (!$stopEmulator) { Write-Host "[harmony] 本次场景：$($selected -join ', ')。" }
    try {
        if (!$lock.WaitOne(0)) {
            Write-Host "[harmony] $name 正在验收，排队等待。"
            $null = $lock.WaitOne()
        }
    } catch [Threading.AbandonedMutexException] { Write-Warning '上次任务意外退出，重新核对实例归属。' }
    try {
        if ($stopEmulator) {
            Stop-EmulatorSession
            return
        }
        $null = New-Item -ItemType Directory -Path $reports
        try { Invoke-Acceptance } finally {
            if ($stage.name) { Set-Stage }
            $timings | ConvertTo-Json | Set-Content -LiteralPath "$reports\timings.json"
            Write-Host "[harmony] 总耗时 $($timings.total) ms。"
        }
    } finally { $lock.ReleaseMutex() }
    Write-Host "[harmony] 验收通过。$reports\summary.json"
} catch {
    [Console]::Error.WriteLine("[harmony] $($_.Exception.Message)")
    exit 1
} finally {
    $lock.Dispose()
    [Console]::OutputEncoding = $encoding
}
