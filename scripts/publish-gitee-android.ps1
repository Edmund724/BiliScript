#Requires -Version 7.0

[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidatePattern('^v[0-9]+\.[0-9]+\.[0-9]+$')][string]$Tag,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Title,
    [Parameter(Mandatory)][string]$NotesFile
)

$ErrorActionPreference = 'Stop'
$giteeRepo = [uri]'https://gitee.com/edmund724/BiliScript'
$giteeApi = 'https://gitee.com/api/v5'
$repoApi = "/repos$($giteeRepo.AbsolutePath)"
$tagRef = "refs/tags/$Tag"

function Get-RemoteTagObject([string]$Remote) {
    $remoteRef = git ls-remote --refs $Remote $tagRef
    if ($LASTEXITCODE -ne 0) {
        throw "无法读取 $Remote 的标签 $Tag。"
    }
    if ($remoteRef) {
        ($remoteRef -split '\s+')[0]
    }
}

function Invoke-GiteeApi([string]$Path, [hashtable]$Options = @{}, [switch]$AllowMissing) {
    $response = Invoke-RestMethod -Uri "$giteeApi$Path" -Authentication Bearer -Token $giteeToken `
        -MaximumRedirection 0 -TimeoutSec 120 -SkipHttpErrorCheck -StatusCodeVariable status @Options
    if ($AllowMissing -and $status -eq 404) {
        return
    }
    if ($status -lt 200 -or $status -ge 300) {
        throw "Gitee API $Path 返回 HTTP $status。"
    }
    $response
}

$notes = ([string](Get-Content -LiteralPath $NotesFile -Raw -Encoding UTF8)).Trim()
if ([string]::IsNullOrWhiteSpace($notes)) {
    throw 'Gitee Android 发行说明为空。'
}

$apk = Get-Item -LiteralPath "release/BiliScript-$Tag-Android.apk"
$apkHash = (Get-FileHash -LiteralPath $apk.FullName -Algorithm SHA256).Hash
$githubReleaseJson = gh api "repos/{owner}/{repo}/releases/tags/$Tag"
if ($LASTEXITCODE -ne 0) {
    throw "无法读取 GitHub Release $Tag。请先发布 GitHub Release 并上传签名 APK。"
}
$githubRelease = $githubReleaseJson | ConvertFrom-Json
$githubAsset = $githubRelease.assets | Where-Object name -CEQ $apk.Name
if ($githubRelease.draft -or !$githubAsset) {
    throw "GitHub Release $Tag 尚未公开发布 $($apk.Name)。请先在 GitHub 完成该附件的发布。"
}
if ($githubAsset.digest -ne "sha256:$apkHash") {
    throw "本地 APK 与 GitHub Release $Tag 的附件摘要不一致。请核对 GitHub 附件和本地 APK。"
}

$localTagObject = git rev-parse --verify $tagRef
if ($LASTEXITCODE -ne 0 -or (Get-RemoteTagObject origin) -ne $localTagObject) {
    throw "本地标签 $Tag 与 GitHub origin 不一致。"
}
$releaseCommit = git rev-parse --verify "$tagRef^{commit}"
if ($LASTEXITCODE -ne 0) {
    throw "无法解析标签 $Tag 指向的提交。"
}

$giteeGitUrl = "$giteeRepo.git"
$giteeTagObject = Get-RemoteTagObject $giteeGitUrl
if ($giteeTagObject -and $giteeTagObject -ne $localTagObject) {
    throw "Gitee 标签 $Tag 已指向不同对象。请核对两端标签。"
}

$tokenPath = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'BiliScript/gitee-release-token.dpapi'
$encryptedToken = (Get-Content -LiteralPath $tokenPath -Raw).Trim()
$giteeToken = ConvertTo-SecureString -String $encryptedToken

try {
    $account = (Invoke-GiteeApi '/user').login
    $role = (Invoke-GiteeApi "$repoApi/collaborators/$account/permission").permission
    if ($role -notin 'admin', 'write') {
        throw "Gitee 账号 $account 对目标仓库缺少写入权限（当前角色：$role）。"
    }

    $releasePath = "$repoApi/releases/tags/$Tag"
    $release = Invoke-GiteeApi $releasePath -AllowMissing
    if ($release -and ($release.name -cne $Title -or
        ([string]$release.body).Replace("`r`n", "`n").Trim() -cne $notes.Replace("`r`n", "`n") -or
        $release.prerelease)) {
        throw "Gitee Release $Tag 已存在，内容或发布状态与获批稿不一致。请先核对发行版。"
    }

    if (!$PSCmdlet.ShouldProcess("$giteeRepo/releases/tag/$Tag", "同步标签并发布 $($apk.Name)")) {
        return
    }

    if (!$giteeTagObject) {
        $previousAuth = $env:BILISCRIPT_GITEE_GIT_AUTH
        $previousPrompt = $env:GIT_TERMINAL_PROMPT
        try {
            $credential = [Net.NetworkCredential]::new($account, $giteeToken)
            $pair = "$account`:$($credential.Password)"
            $env:BILISCRIPT_GITEE_GIT_AUTH = 'Authorization: Basic ' +
                [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pair))
            $env:GIT_TERMINAL_PROMPT = '0'
            git --config-env=http.https://gitee.com/.extraHeader=BILISCRIPT_GITEE_GIT_AUTH `
                -c http.followRedirects=false -c credential.helper= push --no-follow-tags $giteeGitUrl "$tagRef`:$tagRef"
            if ($LASTEXITCODE -ne 0) {
                throw "Gitee 标签 $Tag 推送失败。"
            }
        } finally {
            $env:BILISCRIPT_GITEE_GIT_AUTH = $previousAuth
            $env:GIT_TERMINAL_PROMPT = $previousPrompt
        }
    }

    if ((Get-RemoteTagObject $giteeGitUrl) -ne $localTagObject) {
        throw "Gitee 标签 $Tag 与 GitHub 标签不一致。"
    }

    if (!$release) {
        $release = Invoke-GiteeApi "$repoApi/releases" @{
            Method = 'Post'
            ContentType = 'application/json; charset=utf-8'
            Body = @{
                tag_name = $Tag
                target_commitish = $releaseCommit
                name = $Title
                body = $notes
                prerelease = $false
            } | ConvertTo-Json -Compress
        }
    }

    $asset = $release.assets | Where-Object name -CEQ $apk.Name
    if (!$asset) {
        $null = Invoke-GiteeApi "$repoApi/releases/$($release.id)/attach_files" @{
            Method = 'Post'
            Form = @{ file = $apk }
        }
        $release = Invoke-GiteeApi $releasePath
        $asset = $release.assets | Where-Object name -CEQ $apk.Name
    }

    if (@($asset).Count -ne 1 -or !$asset.browser_download_url) {
        throw "Gitee Release $Tag 未返回唯一的 APK 下载地址。"
    }
    $downloadUri = [uri]$asset.browser_download_url
    if ($downloadUri.Scheme -ne 'https' -or $downloadUri.Host -ne 'gitee.com') {
        throw 'Gitee 返回的 APK 下载地址无效。'
    }

    $download = New-TemporaryFile
    try {
        Invoke-WebRequest -Uri $downloadUri -OutFile $download.FullName -TimeoutSec 120
        if ((Get-FileHash -LiteralPath $download.FullName -Algorithm SHA256).Hash -ne $apkHash) {
            throw "Gitee Release $Tag 的 APK 与 GitHub 附件摘要不一致。请核对附件。"
        }
    } finally {
        Remove-Item -LiteralPath $download.FullName
    }
    Write-Output "$giteeRepo/releases/tag/$Tag"
} finally {
    $giteeToken.Dispose()
}
