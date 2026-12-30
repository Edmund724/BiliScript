function Resolve-ChatAction([string]$page, [string[]]$labels) {
    $path = "/data/local/tmp/biliscript-chat-$run-$PID"
    $trace = [Collections.Generic.HashSet[string]]::new()
    try {
        Wait-Ready "定位 $page 的 $($labels -join ' 或 ')" 15 {
            $nodes = @(Read-ReaderNodes $path)
            $visible = @($nodes | ForEach-Object { $_.text; $_.description } | Where-Object { $_ } | Sort-Object -Unique)
            $line = ConvertTo-Json -Compress -InputObject $visible
            if ($trace.Add($line)) { Add-Content -LiteralPath "$reports\$page-labels.jsonl" -Value $line }
            foreach ($label in $labels) {
                if ($label -in $visible) { return $label }
                foreach ($item in $visible) {
                    # ArkUI 可把图标、文字和状态合并到一个辅助功能描述中。
                    $parts = @($item -split '[,，]\s*' | Sort-Object -Unique)
                    if ($label -in $parts -and !($parts | Where-Object { $_ -notin @($label, '处理中') })) {
                        return $item
                    }
                }
            }
        }
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json"
    }
}

function Save-ChatStream([string]$page) {
    $stop = Resolve-ChatAction $page @('停止生成')
    Save-Reader $page @('窗口首块', '窗口草稿', $stop)
}

function Read-ComposerBounds([string]$path) {
    $nodes = @(Read-ReaderNodes $path)
    $root = $nodes | Where-Object type -eq 'root' | Select-Object -First 1
    $inputNode = $nodes | Where-Object { $_.type -eq 'TextInput' -and $_.text -eq '窗口提问' } | Select-Object -First 1
    $send = $nodes | Where-Object { $_.text -eq '发送提问' -or $_.description -eq '发送提问' } | Select-Object -First 1
    if ($root.bounds -notmatch '\[(\d+),(\d+)\]$') { return }
    $bottom = [int]$Matches[2]
    if ($inputNode.bounds -notmatch '^\[\d+,(\d+)\]\[\d+,(\d+)\]$') { return }
    $top = [int]$Matches[1]
    $inputBottom = [int]$Matches[2]
    if ($send.bounds -notmatch '\[\d+,(\d+)\]$') { return }
    return @{
        bottom = $bottom; top = $top; inputBottom = $inputBottom; sendBottom = [int]$Matches[1]
        focused = $inputNode.focused -eq 'true'
    }
}

function Test-ChatKeyboard {
    $path = "/data/local/tmp/biliscript-keyboard-$run-$PID"
    try {
        $before = Wait-Ready '定位输入框和发送按钮' 15 { Read-ComposerBounds $path }
        Press-Reader '窗口提问'
        $shown = Wait-Ready '等待软键盘弹出并避让，请确认模拟器已完成输入法设置' 20 {
            $current = Read-ComposerBounds $path
            if ($current.focused -and $current.bottom -lt $before.bottom -and $current.top -lt $before.top -and
                $current.inputBottom -le $current.bottom -and $current.sendBottom -le $current.bottom) { return $current }
        }
        $opened = Save-Reader 'chat-keyboard-open' @('窗口提问', '发送提问') -Visual
        $null = Invoke-DeviceShell 'uitest uiInput keyEvent Back'
        $hidden = Wait-Ready '等待键盘收起并恢复输入区' 15 {
            $current = Read-ComposerBounds $path
            if ($current.bottom -eq $before.bottom -and $current.top -eq $before.top) { return $current }
        }
        $closed = Save-Reader 'chat-keyboard-closed' @('窗口提问', '发送提问') -Visual
        return @{ before = $before; shown = $shown; hidden = $hidden; opened = $opened; closed = $closed }
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json"
    }
}

function Test-ChatWindow($endpoint) {
    $window = Start-Sample '--ps reader chat'
    Press-Reader '对话'
    $ready = Save-Reader 'chat-window-ready' @('窗口提问', '发送提问')
    . "$PSScriptRoot\attachment-ui.ps1"
    $preview = Test-AttachmentPreview
    $attachments = Test-AttachmentCancellation
    $keyboard = Test-ChatKeyboard
    Press-Reader '发送提问'
    $first = Save-ChatStream 'chat-window-first'
    Press-Reader '伴读'
    $homePage = Save-Reader 'chat-window-home' @('打开伴读', '最近')
    Press-Reader '对话'
    $resumed = Save-ChatStream 'chat-window-resume'
    Set-ReaderOrientation 'landscape'
    $wide = Measure-ReaderWidth $window 601
    $expanded = Save-ChatStream 'chat-window-601'
    $narrow = Measure-ReaderWidth $window 599
    $compact = Save-ChatStream 'chat-window-599'
    Set-ReaderWindow '--pi readerWidth 0'
    Set-ReaderOrientation 'portrait'
    $background = @{ appPid = $window.appPid; since = [long](Invoke-DeviceShell 'date +%s%3N') }
    $null = Invoke-DeviceShell 'uitest uiInput keyEvent Home'
    Wait-SampleLog $background 'ChatBackground' "$reports\chat-background.log" 15
    Set-ReaderWindow '--ps reader chat'
    $stop = Resolve-ChatAction 'chat-window-foreground' @('停止生成')
    $foreground = Save-Reader 'chat-window-foreground' @('窗口首块', '窗口草稿', $stop)
    if ((Invoke-DeviceShell "pidof $bundle") -ne $window.appPid) { throw '对话前后台切换期间进程发生改变。' }
    Press-Reader $stop
    $retry = Resolve-ChatAction 'chat-window-stopped' @('重试', '重新生成')
    $stopped = Save-Reader 'chat-window-stopped' @('窗口首块', '窗口草稿', '已停止生成', $retry)
    $endpoint.StandardInput.WriteLine('retry')
    $ack = $endpoint.StandardOutput.ReadLineAsync()
    if (!$ack.Wait(5000) -or !($ack.Result | ConvertFrom-Json).retryAllowed) {
        throw '手动重试前请求未关闭或已自行重发，请检查 chat.json。'
    }
    Press-Reader $retry
    $retried = Save-Reader 'chat-window-retry' @('窗口完成', '窗口草稿', '发送提问')
    return @{
        instance = $window; ready = $ready; attachments = $attachments; first = $first; home = $homePage; resumed = $resumed
        preview = $preview; keyboard = $keyboard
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
        $pattern = 'Chat end ok seed first=([\da-f-]+) retry=([\da-f-]+) stopped=1 completed=4 video_messages=4 general_messages=2 article_messages=2$'
        if ((Get-Content -Raw -LiteralPath $log).Trim() -notmatch $pattern -or $Matches[1] -eq $Matches[2]) {
            throw '对话首块停止、重试或隔离失败，请检查 chat-seed.log。'
        }
        $verify = Start-Sample '--ps chat verify'
        if ($seed.appPid -eq $verify.appPid) { throw '对话恢复回放未取得新进程。' }
        $log = "$reports\chat-verify.log"
        Wait-SampleLog $verify 'Chat' $log
        if (!(Select-String -Quiet -LiteralPath $log -Pattern 'Chat end ok verify video_messages=4 general_messages=2 article_messages=4 isolated=1 deleted=1$')) {
            throw '对话恢复或删除校验失败，请检查 chat-verify.log。'
        }
        $window = Test-ChatWindow $endpoint
        $endpoint.StandardInput.WriteLine('verify')
        if (!$endpoint.WaitForExit(10000)) { throw '对话测试端点未正常结束。' }
        $raw = $endpoint.StandardOutput.ReadToEnd()
        $raw | Set-Content -LiteralPath "$reports\chat.json"
        $result = $raw | ConvertFrom-Json
        if ($endpoint.ExitCode -or !$result.ok) { throw '对话请求次数、内容或取消验证失败，请检查 chat.json。' }
        Write-Host '[harmony] 已核对视频和普通对话、图文附件与追问、引用、切换模型、首块停止、重试、冷启动、删除、旋转及前后台切换。'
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
