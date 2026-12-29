function Test-ChatWindow {
    $window = Start-Sample '--ps reader chat'
    Press-Reader '对话'
    $ready = Save-Reader 'chat-window-ready' @('窗口提问', '发送提问')
    Press-Reader '发送提问'
    $stream = @('窗口首块', '窗口草稿', '停止生成')
    $first = Save-Reader 'chat-window-first' $stream
    Press-Reader '伴读'
    $homePage = Save-Reader 'chat-window-home' @('打开伴读', '最近')
    Press-Reader '对话'
    $resumed = Save-Reader 'chat-window-resume' $stream
    Set-ReaderWindow '--ps orientation landscape'
    $path = "/data/local/tmp/biliscript-chat-$run-$PID"
    try {
        $null = Wait-Ready '等待对话窗口横屏' 15 {
            $surface = Read-ReaderNodes $path | Where-Object type -eq 'XComponent' | Select-Object -First 1
            $surface.bounds -match '^\[0,0\]\[(\d+),(\d+)\]$' -and [int]$Matches[1] -gt [int]$Matches[2]
        }
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json"
    }
    $wide = Measure-ReaderWidth $window 601
    $expanded = Save-Reader 'chat-window-601' $stream
    $narrow = Measure-ReaderWidth $window 599
    $compact = Save-Reader 'chat-window-599' $stream
    Set-ReaderWindow '--pi readerWidth 0'
    Set-ReaderWindow '--ps orientation portrait'
    $null = Invoke-DeviceShell 'uitest uiInput keyEvent Home'
    try {
        $null = Wait-Ready '等待对话进入后台' 15 { @(Read-ReaderNodes $path).Count -eq 0 }
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json"
    }
    Set-ReaderWindow '--ps reader chat'
    $foreground = Save-Reader 'chat-window-foreground' $stream
    if ((Invoke-DeviceShell "pidof $bundle") -ne $window.appPid) { throw '对话前后台切换期间进程发生改变。' }
    Press-Reader '停止生成'
    $stopped = Save-Reader 'chat-window-stopped' @('窗口首块', '窗口草稿', '已停止生成', '重试')
    Press-Reader '重试'
    $retried = Save-Reader 'chat-window-retry' @('窗口完成', '窗口草稿', '发送提问')
    return @{
        instance = $window; ready = $ready; first = $first; home = $homePage; resumed = $resumed
        widths = @($wide, $narrow); expanded = $expanded; compact = $compact
        foreground = $foreground; stopped = $stopped; retried = $retried
    }
}

function Invoke-Chat {
    $info = [Diagnostics.ProcessStartInfo]::new((Get-Command node.exe).Source)
    $info.ArgumentList.Add("$PSScriptRoot\chat-server.mjs")
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $true
    $endpoint = [Diagnostics.Process]::Start($info)
    $route = $null
    try {
        $ready = $endpoint.StandardOutput.ReadLineAsync()
        if (!$ready.Wait(10000) -or !$ready.Result) { throw '对话测试端点启动失败。' }
        $ports = $ready.Result | ConvertFrom-Json
        $forward = @('tcp:19282', "tcp:$($ports.source)")
        $reply = Invoke-Hdc (@('-t', $target, 'rport') + $forward)
        if ($reply -notmatch 'OK') { throw "建立对话反向转发失败。$reply" }
        $route = $forward
        $seed = Start-Sample '--ps chat seed'
        $log = "$reports\chat-seed.log"
        Wait-SampleLog $seed 'Chat' $log
        $pattern = 'Chat end ok seed first=([\da-f-]+) retry=([\da-f-]+) stopped=1 completed=3 video_messages=4 general_messages=2$'
        if ((Get-Content -Raw -LiteralPath $log).Trim() -notmatch $pattern -or $Matches[1] -eq $Matches[2]) {
            throw '对话首块停止、重试或隔离失败，请检查 chat-seed.log。'
        }
        $verify = Start-Sample '--ps chat verify'
        if ($seed.appPid -eq $verify.appPid) { throw '对话恢复回放未取得新进程。' }
        $log = "$reports\chat-verify.log"
        Wait-SampleLog $verify 'Chat' $log
        if (!(Select-String -Quiet -LiteralPath $log -Pattern 'Chat end ok verify video_messages=4 general_messages=2 isolated=1 deleted=1$')) {
            throw '对话恢复或删除校验失败，请检查 chat-verify.log。'
        }
        $window = Test-ChatWindow
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '对话测试端点未正常结束。' }
        $raw = $endpoint.StandardOutput.ReadToEnd()
        $raw | Set-Content -LiteralPath "$reports\chat.json"
        $result = $raw | ConvertFrom-Json
        if ($endpoint.ExitCode -or !$result.ok) { throw '对话请求次数、内容或取消验证失败，请检查 chat.json。' }
        Write-Host '[harmony] 已核对视频和普通对话、引用、切换模型、首块停止、重试、冷启动、删除、旋转及前后台切换。'
        return @{ seed = $seed; verify = $verify; window = $window; endpoint = $result }
    } finally {
        if (!$endpoint.HasExited) {
            $endpoint.StandardInput.WriteLine('verify')
            if (!$endpoint.WaitForExit(5000)) { $endpoint.Kill(); $endpoint.WaitForExit() }
            $endpoint.StandardOutput.ReadToEnd() | Set-Content -LiteralPath "$reports\chat.json"
        }
        $endpoint.Dispose()
        if ($route) { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
    }
}
