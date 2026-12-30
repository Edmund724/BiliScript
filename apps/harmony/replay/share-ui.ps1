function Stop-SharePanel($instance, [string]$screenshot) {
    $appPid = $instance.appPid
    $null = Wait-Ready '等待系统分享面板' 60 {
        $log = Invoke-DeviceShell "hilog -x -P $appPid -T BiliScript -v epoch"
        $lines = @($log -split '\r*\n' | Where-Object {
            $_ -match "^(\d+)\.(\d{3})\s+$appPid\s+\d+ . A00000/BiliScript: Share " -and
                [long]($Matches[1] + $Matches[2]) -ge $instance.since
        })
        if ($lines -match 'Share (failed |end )') {
            $lines | Set-Content -LiteralPath "$reports\share-verify.log"
            throw '分享回放在系统取消前结束，请检查 share-verify.log。'
        }
        if ((Invoke-DeviceShell "pidof $bundle") -ne $appPid) { throw '系统分享面板弹出前应用已退出。' }
        return ($lines -match 'Share panel shown$').Count -gt 0
    }
    $file = "/data/local/tmp/biliscript-share-$run-$PID.jpeg"
    try {
        $snapshot = Invoke-DeviceShell "snapshot_display -f $file"
        if ($snapshot -notmatch 'success: snapshot display') { throw '系统分享面板截图失败。' }
        $null = Invoke-Hdc @('-t', $target, 'file', 'recv', $file, "$reports\$screenshot")
        if (!(Get-Item -LiteralPath "$reports\$screenshot").Length) { throw '系统分享面板截图为空。' }
        $null = Invoke-DeviceShell 'uitest uiInput keyEvent Back'
    } finally {
        $null = Invoke-DeviceShell "rm -f $file"
    }
    return @{ screenshot = $screenshot; action = 'Back' }
}

function Test-QuoteShare($instance, [string]$cue, [string]$name) {
    Press-Reader $cue
    Press-Reader '金句卡'
    # 鸿蒙布局树不提供预览图的描述，图片生成后才能调起系统分享面板。
    $preview = Save-Reader $name @('字幕金句卡', '系统分享', '另存为') -Visual
    $since = [long](Invoke-DeviceShell 'date +%s%3N')
    Press-Reader '系统分享'
    $panel = Stop-SharePanel @{ appPid = $instance.appPid; since = $since } "$name-panel.jpeg"
    $reader = Save-Reader "$name-return" @('P2/4', '搜索 51 条字幕', $cue, '已取消导出金句卡')
    if ((Invoke-DeviceShell "pidof $bundle") -ne $instance.appPid) { throw '金句卡分享返回后应用进程已切换。' }
    return @{ preview = $preview; panel = $panel; reader = $reader }
}

function Test-ShareWant {
    $fixture = Get-Content -Raw -LiteralPath "$PSScriptRoot\..\..\..\tests\fixtures\bilibili\bilingual-walkthrough\meta.json" | ConvertFrom-Json
    $url = "https://www.bilibili.com/video/$($fixture.sampleBvid)"
    $instance = Start-Sample "-A ohos.want.action.sendData --ps reader share --ps text '${url}?p=2'"
    $opened = Save-Reader 'share-p2' @('P2/4', '搜索 69 条字幕')
    Press-Reader 'English'
    $cue = 'EN-5 EN-6 AI EN-7 EN-8 hallucination'
    $english = Save-Reader 'share-english' @('P2/4', '搜索 51 条字幕', $cue)
    Set-ReaderOrientation 'portrait'
    $portrait = Test-QuoteShare $instance $cue 'share-quote'
    try {
        Set-ReaderOrientation 'landscape'
        $landscape = Test-QuoteShare $instance $cue 'share-quote-wide'
    } finally {
        Set-ReaderOrientation 'portrait'
    }
    $reply = Invoke-DeviceShell "aa start -b $bundle -a $ability -A ohos.want.action.sendData --ps text '${url}?p=0'"
    if ($reply -notmatch 'start ability successfully') { throw "分享非法分 P 启动失败。$reply" }
    $rejected = Save-Reader 'share-invalid' @('未识别到 B 站链接', '关闭')
    Press-Reader '关闭'
    $preserved = Save-Reader 'share-preserved' @('P2/4', '搜索 51 条字幕')
    if ((Invoke-DeviceShell "pidof $bundle") -ne $instance.appPid) { throw '收到非法分享时应用进程已切换。' }
    return @{
        instance = $instance; opened = $opened; english = $english
        portrait = $portrait; landscape = $landscape; rejected = $rejected; preserved = $preserved
    }
}
