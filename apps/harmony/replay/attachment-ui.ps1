function Stop-AttachmentPicker([string]$action, [string]$kind) {
    $appPid = Invoke-DeviceShell "pidof $bundle"
    $since = [long](Invoke-DeviceShell 'date +%s%3N')
    Press-Reader '对话工具'
    Press-Reader $action
    $path = "/data/local/tmp/biliscript-pick-$run-$PID"
    try {
        $null = Wait-Ready "等待$action 选择器" 25 {
            $null = Invoke-DeviceShell "uitest dumpLayout -p $path.json"
            $layout = Invoke-DeviceShell "cat $path.json"
            $layout -match 'photopicker|photoaccesshelper|photoservice|filepicker|filemanager|docs\.picker|com\.huawei\.photos|最近项目|所有照片|最近使用|相册|下载与接收|我的手机'
        }
        $null = Invoke-DeviceShell "snapshot_display -f $path.jpeg"
        $null = Invoke-Hdc @('-t', $target, 'file', 'recv', "$path.jpeg", "$reports\pick-$kind.jpeg")
        $null = Invoke-DeviceShell 'uitest uiInput keyEvent Back'
        $null = Wait-Ready "核对$action 取消回调" 15 {
            $log = Invoke-DeviceShell "hilog -x -P $appPid -T BiliScript -v epoch"
            $log -split '\r*\n' | Where-Object {
                $_ -match "^(\d+)\.(\d{3})\s+$appPid\s+\d+ . A00000/BiliScript: Attachment cancelled $kind$" -and
                    [long]($Matches[1] + $Matches[2]) -ge $since
            }
        }
        $null = Save-Reader "pick-$kind-return" @('窗口提问', '发送提问')
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json $path.jpeg"
    }
}

function Test-AttachmentCancellation {
    Stop-AttachmentPicker '添加图片' 'image'
    Stop-AttachmentPicker '添加文件' 'text'
    Write-Host '[harmony] 已核对系统图片、文件选择器取消后保留原草稿。'
}
