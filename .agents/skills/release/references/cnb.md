# 发布 CNB Android Release

仅在包含 Android APK 且维护者已显式批准 CNB 发行说明后执行。发布目标为公开仓库 `https://cnb.cool/Edmund724/BiliScript`，附件为同一个 `release/BiliScript-v<version>-Android.apk`。将审批时确认的 CNB 标题与 Android 发行说明（包含 APK 文件名与 SHA-256）写入仓库外临时文件 `<cnb-notes-file>`，Windows 下按[上传异常排查](upload.md#windows-会话级临时代理不改系统环境变量)为内部 `gh` 核验注入会话代理并为 CNB 域名设置 `NO_PROXY` 直连，然后执行：

```powershell
pnpm run publish:cnb -- --tag "v<version>" --title "<CNB 标题>" --notes-file "<cnb-notes-file>"
# 本次发版同时附带 HarmonyOS 未签名 HAP 时追加 --hap（也可单独传 --hap / --ipa）：
pnpm run publish:cnb -- --tag "v<version>" --title "<CNB 标题>" --notes-file "<cnb-notes-file>" --hap "release/BiliScript-v<version>-HarmonyOS-unsigned.hap"
```

脚本默认通过 `gh api` 核对 GitHub Release APK 附件的 `digest` 与本地 SHA-256；若维护者明确批准在 CNB 单独发布预览版，追加 `--prerelease --skip-github-check`，使用审批时核验的本地 APK SHA-256。脚本从 `CNB_TOKEN` 环境变量或 `%LOCALAPPDATA%\BiliScript\cnb-release-token.dpapi` 读取访问令牌（创建 Release 和上传附件需 `repo-release:rw`，补齐 CNB 标签需 `repo-code:rw`），核对并补齐标签，幂等创建或复用内容一致的发行版，上传并确认附件，公开后以 Android 浏览器 User-Agent 无凭据下载校验直链。脚本不输出令牌与预签名地址，并拒绝缺少 APK 文件名或 SHA-256 的发行说明。

**完成条件**：回报脚本输出的 CNB 发布页 `https://cnb.cool/Edmund724/BiliScript/-/releases/tag/<tag>` 和已通过匿名下载校验的 APK 直链；若缺令牌、标签推送权限或发布校验失败，单独报告 CNB 待办和原因，继续其他商店提交流程。
