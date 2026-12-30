function Set-MediaOrientation([string]$orientation) {
    Set-ReaderWindow "--ps orientation $orientation"
    $file = "/data/local/tmp/biliscript-media-$run-$PID"
    try {
        $null = Wait-Ready "等待图表窗口 $orientation" 20 {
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

function Test-MediaZoom([string]$name, [string]$label) {
    Press-Reader "全屏查看$label"
    $null = Save-Reader "media-$name-full" @('100%', '关闭全屏预览')
    $file = "/data/local/tmp/biliscript-media-$run-$PID"
    try {
        $surface = Read-ReaderNodes $file | Where-Object type -eq 'XComponent' | Select-Object -Last 1
        if ($surface.bounds -notmatch '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') { throw '无法定位图表全屏窗口。' }
        $x = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
        $y = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
        if ($x -le [int]$Matches[1] -or $y -le [int]$Matches[2]) { throw '图表全屏窗口没有可用区域。' }
        $null = Invoke-DeviceShell "uitest uiInput doubleClick $x $y"
    } finally {
        $null = Invoke-DeviceShell "rm -f $file.json"
    }
    $zoom = Save-Reader "media-$name-zoom" @('250%', '重置缩放')
    Press-Reader '重置缩放'
    $null = Save-Reader "media-$name-reset" @('100%', '关闭全屏预览')
    Press-Reader '关闭全屏预览'
    return $zoom
}

function Test-MediaSource([string]$name, [string]$format, [string]$scene, [string]$status) {
    $null = Save-Reader "media-$name" @("$scene · 导航 0", $status, "复制 $format 源码")
    Press-Reader "复制 $format 源码"
    Press-Reader '核对'
    return Save-Reader "media-$name-copy" @("$scene · 导航 0 · 复制一致")
}

function Invoke-RichMedia {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $route = $null
    try {
        $pair = @('tcp:19287', "tcp:$($listener.LocalEndpoint.Port)")
        $reply = Invoke-Hdc (@('-t', $target, 'rport') + $pair)
        if ($reply -notmatch 'OK') { throw "图表请求观测端口转发失败。$reply" }
        $route = $pair
        $instance = Start-Sample '--ps reader media'
        $flow = @('概览 1 · 导航 0', '公式 a+b=c', '读入', '处理', '全屏查看流程图')
        $narrow = Save-Reader 'media-narrow' $flow
        $zoom = Test-MediaZoom 'mermaid' '流程图'
        Press-Reader '深色'
        Set-MediaOrientation 'landscape'
        $width = Measure-ReaderWidth $instance 601
        $wide = Save-Reader 'media-wide' ($flow + '浅色')
        Set-ReaderWindow '--pi readerWidth 0'
        Set-MediaOrientation 'portrait'
        Press-Reader '下一例'
        $svg = Save-Reader 'media-overview-svg' @('概览 2 · 导航 0', '公式 a+b=c', '矢量图')
        Press-Reader '对话'
        $answer = Save-Reader 'media-chat-svg' @('对话 2 · 导航 0', '原草稿', '公式 a+b=c', '矢量图')
        $vector = Test-MediaZoom 'svg' '矢量图'
        Press-Reader '下一例'
        $partial = Test-MediaSource 'stream' 'Mermaid' '对话 3' 'Mermaid 生成中'
        Press-Reader '暖色'
        Press-Reader '浅色'
        Set-MediaOrientation 'landscape'
        $stream = Save-Reader 'media-stream-wide' @('对话 3 · 导航 0 · 复制一致', '蓝色', '深色', '原草稿')
        Set-MediaOrientation 'portrait'
        Press-Reader '下一例'
        $complete = Save-Reader 'media-finished' @('对话 4 · 导航 0', '完成', '全屏查看流程图', '原草稿')
        Press-Reader '下一例'
        $blocked = Test-MediaSource 'blocked' 'SVG' '对话 5' 'SVG 无法渲染，已显示源码'
        Press-Reader '概览'
        $fallback = Test-MediaSource 'overview-blocked' 'SVG' '概览 5' 'SVG 无法渲染，已显示源码'
        Press-Reader '对话'
        Press-Reader '下一例'
        $oversize = Test-MediaSource 'oversize' 'Mermaid' '对话 6' 'Mermaid 无法渲染，已显示源码'
        Press-Reader '下一例'
        Press-Reader '回看片段'
        $clips = Save-Reader 'media-clips' @('对话 7 · 导航 0', '已选 0:09')
        Press-Reader '下一例'
        Press-Reader '五'
        Press-Reader '检查答案'
        Press-Reader '深色'
        $quiz = Save-Reader 'media-quiz' @('对话 8 · 导航 0', '回答正确', '浅色', '蓝色')
        Press-Reader '下一例'
        Press-Reader '翻看背面'
        $cards = Save-Reader 'media-cards' @('对话 9 · 导航 0', '公比恒定', '原草稿')
        if ($listener.Pending()) { throw '图表尝试连接外链样本地址。' }
        if ((Invoke-DeviceShell "pidof $bundle") -ne $instance.appPid) { throw '图表回放中应用进程发生变化。' }
        $log = Invoke-DeviceShell "hilog -x -P $($instance.appPid) -T BiliScript -v epoch"
        $log -split '\r?\n' | Where-Object { $_ -match 'Reader (vp|target)=' } | Set-Content -LiteralPath "$reports\media-vp.log"
        return @{
            instance = $instance; width = $width; narrow = $narrow; wide = $wide
            zoom = $zoom; svg = $svg; answer = $answer; vector = $vector
            partial = $partial; stream = $stream; complete = $complete
            blocked = $blocked; fallback = $fallback; oversize = $oversize
            clips = $clips; quiz = $quiz; cards = $cards; externalConnections = 0
        }
    } finally {
        $listener.Stop()
        if ($route) { $null = Invoke-Hdc (@('-t', $target, 'fport', 'rm') + $route) }
    }
}
