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
            if ($kind -eq 'text' -and $layout -match '安全访问文件管理') {
                $prompt = ($layout | ConvertFrom-Json -AsHashtable)
                $ok = Find-PickerNotice $prompt
                if ($ok -match '^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$') {
                    $x = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
                    $y = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
                    $null = Invoke-DeviceShell "uitest uiInput click $x $y"
                }
                return $false
            }
            if ($kind -eq 'image') { return $layout -match 'photopicker|photoaccesshelper|photoservice|com\.huawei\.photos|所有图片|所有照片|相册' }
            $layout -match 'filepicker|filemanager|docs\.picker|仅可访问所选项目|下载与接收|我的手机' -or
                ($layout -match '浏览' -and $layout -match '已选')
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
        return Save-Reader "pick-$kind-return" @('窗口提问', '发送提问')
    } catch {
        $null = Invoke-DeviceShell "snapshot_display -f $path.jpeg"
        $null = Invoke-Hdc @('-t', $target, 'file', 'recv', "$path.jpeg", "$reports\pick-$kind-timeout.jpeg")
        throw
    } finally {
        $null = Invoke-DeviceShell "rm -f $path.json $path.jpeg"
    }
}

function Find-PickerNotice($node) {
    if ($node.attributes.text -eq '知道了') { return $node.attributes.bounds }
    foreach ($child in $node.children) {
        $bounds = Find-PickerNotice $child
        if ($bounds) { return $bounds }
    }
}

function Test-AttachmentCancellation {
    $image = Stop-AttachmentPicker '添加图片' 'image'
    $file = Stop-AttachmentPicker '添加文件' 'text'
    Write-Host '[harmony] 已核对系统图片、文件选择器取消后保留原草稿。'
    return @{ image = $image; text = $file }
}

function Test-AttachmentPreview {
    $null = Save-Reader 'pick-draft' @('窗口提问', '移除图片 图片.jpg', '移除文件 说明.txt')
    Press-Reader '图片.jpg'
    $image = Save-Reader 'pick-preview-image' @('关闭图片预览', '图片.jpg')
    Press-Reader '关闭图片预览'
    Press-Reader '移除图片 图片.jpg'
    Press-Reader '说明.txt'
    $file = Save-Reader 'pick-preview-text' @('附件回放文本', '复制文本')
    Press-Reader '关闭'
    Press-Reader '移除文件 说明.txt'
    $null = Save-Reader 'pick-removed' @('窗口提问', '发送提问')
    return @{ image = $image; text = $file }
}
