## 7. 提交至三大浏览器商店

GitHub Release 页面创建后（三大商店提交仅依赖本地 `release/` 归档，无需等待 GitHub 附件补传完成），按 `docs/rules/release.md` 的 Firefox AMO 口径从 `<github-notes-file>` 自动派生纯文本 `<amo-notes-file>`（无需二次审批），随后依次执行：

```powershell
pnpm run publish:amo -- --notes-file "<amo-notes-file>"
pnpm run publish:edge -- --notes-file "<github-notes-file>"
```

Chrome 单独处理：

- `$chromeBaseVerified` 为真且 `$chromeRequiresJustification` 为假时，直接执行 `pnpm run publish:chrome`。仅在既有 `host_permissions` 上追加具体域名不触发补填，也不阻断自动上传。
- `$chromeRequiresJustification` 为真时，提醒维护者在 Chrome 开发者后台核对隐私权页面并补填理由。若需上传新包才能看到字段，使用本次 Chromium ZIP 手动上传草稿，补齐理由并保存，然后在后台提审。自动脚本上传后立即提审，不会填写理由，已手动上传时勿重复运行。若维护者确认理由已保存且尚未上传本次包，可执行 `pnpm run publish:chrome`。
