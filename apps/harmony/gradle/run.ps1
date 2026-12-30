param(
    [ValidateSet('check', 'emulator', 'full', 'stop')] [string]$mode,
    [string]$sessionFile,
    [string]$reports,
    [bool]$startSession
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$project = Split-Path $PSScriptRoot
$wrapper = "$project\gradlew.bat"
# 只隔离开发会话的 Daemon 注册目录，依赖仍使用原来的 GRADLE_USER_HOME。
$registry = [IO.Path]::ChangeExtension($sessionFile, 'gradle')
$base = "-Dorg.gradle.daemon.registry.base=$registry"
$env:JAVA_TOOL_OPTIONS = '-Dfile.encoding=UTF-8 -Dsun.stdout.encoding=UTF-8 -Dsun.stderr.encoding=UTF-8 -Djava.io.tmpdir="' + $env:TEMP + '" -Duser.home="' + $env:HOME + '"'

# 快速检查不排设备队列。停止会话时要等正在使用同一 Daemon 的检查退出。
$lock = [Threading.Mutex]::new($false, 'Local\BiliScript-Harmony-Gradle')
try {
    try { $null = $lock.WaitOne() } catch [Threading.AbandonedMutexException] { Write-Warning '上次鸿蒙构建意外退出。' }
    try {
        if ($mode -eq 'stop') {
            if (Test-Path -LiteralPath $registry) {
                & $wrapper -p $project $base --stop 2>&1 | Where-Object { $_ -notmatch 'Picked up .*OPTIONS' } | Out-Host
                if ($LASTEXITCODE) { throw '停止鸿蒙开发会话的 Gradle Daemon 失败。' }
            }
            return
        }

        $reuse = $startSession
        if (!$reuse -and $mode -ne 'full' -and (Test-Path -LiteralPath $sessionFile)) {
            $record = (Get-Content -Raw -LiteralPath $sessionFile | ConvertFrom-Json).device
            $process = Get-Process -Id $record.id -ErrorAction SilentlyContinue
            $reuse = $process -and $process.StartTime.ToUniversalTime().Ticks -eq $record.start
        }
        $daemon = @(if ($reuse) { '--daemon', $base } else { '--no-daemon' })
        $task = if ($mode -eq 'check') { 'compileKotlinOhosX64' } else { 'assembleUnsignedHap' }
        $only = $mode -ne 'full'
        $options = @('--console=plain', '--max-workers=3', '-Pkotlin.compiler.execution.strategy=in-process',
            "-PharmonyEmulatorOnly=$($only.ToString().ToLowerInvariant())", '--init-script', "$PSScriptRoot\task-timings.gradle",
            "-PharmonyTaskReport=$reports\gradle-tasks.jsonl")
        & $wrapper -p $project @daemon @options $task 2>&1 |
            Where-Object { $_ -notmatch 'Picked up .*OPTIONS' } | Set-Content -LiteralPath "$reports\build.log"
        if ($LASTEXITCODE) { throw "构建失败，请检查 $reports\build.log。" }
        if ($mode -eq 'check') { return }

        $report = if ($only) { 'emulator-hap.json' } else { 'unsigned-hap.json' }
        $abis = if ($only) { 'x86_64' } else { 'arm64-v8a,x86_64' }
        $build = Get-Content -Raw -LiteralPath "$project\build\reports\$report" | ConvertFrom-Json
        if (($build.abis -join ',') -ne $abis) { throw "本次 HAP 应包含 $abis，请检查 $reports\build.log。" }
        if (!$build.sha256 -or (Get-FileHash -LiteralPath $build.hap).Hash -ne $build.sha256) { throw '实际 HAP 与本次构建输出不一致。' }
        return $build
    } finally { $lock.ReleaseMutex() }
} finally { $lock.Dispose() }
