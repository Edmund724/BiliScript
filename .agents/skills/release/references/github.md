# 打标签并发布 GitHub Release

仅在获显式批准后，将批准后的发行说明写入仓库外临时文件 `<github-notes-file>`，先创建 Release 页面再逐个上传归档（避免单文件超时导致整次创建回滚）。Windows 终端默认未配置代理环境变量时，按[上传异常排查](upload.md#windows-会话级临时代理不改系统环境变量)先在当前命令会话内注入 `HTTP_PROXY` / `HTTPS_PROXY`：

```powershell
git tag -a "v<version>" -m "<Release Title>"
git push origin "v<version>"
gh release create "v<version>" --title "<Release Title>" --notes-file "<github-notes-file>"
gh release upload "v<version>" "release/BiliScript-v<version>-Chromium.zip" --clobber
gh release upload "v<version>" "release/BiliScript-v<version>-Firefox.zip" --clobber
gh release upload "v<version>" "release/BiliScript-v<version>-Source.zip" --clobber
# 本次发版包含 Android 安装包时追加上传：
gh release upload "v<version>" "release/BiliScript-v<version>-Android.apk" --clobber
# 本次发版附带 HarmonyOS 实验版未签名 HAP 时追加上传：
gh release upload "v<version>" "release/BiliScript-v<version>-HarmonyOS-unsigned.hap" --clobber
gh release upload "v<version>" "release/BiliScript-v<version>-HarmonyOS-unsigned.hap.sha256" --clobber
```

通过 `gh release view "v<version>"` 核验发布链接与本次计划附件完整。上传超时先按[上传异常排查](upload.md)检查代理。若仍无法完成，可终止卡住的上传并提示维护者在 Release 编辑页手动拖拽补传，不阻断下一阶段。

**完成条件**：标签已推送，GitHub Release 页面已创建，且本次计划的全部归档附件已核验完整（或已向维护者明确列出待手动补传的归档路径）。
