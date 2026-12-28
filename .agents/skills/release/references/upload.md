# 上传异常排查

归档或商店上传返回 HTTP 503、超时、`fetch failed` 或连接重置时，先排查代理节点。

## Windows 会话级临时代理（不改系统环境变量）

本机终端默认未设置 `HTTP_PROXY` / `HTTPS_PROXY` 时，仅在当前命令会话内读取 Windows 系统代理并注入环境变量；对 CNB 国内接口同步设置 `NO_PROXY` 保持直连：

```powershell
$proxy = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue).ProxyServer
if ($proxy) {
  if ($proxy -notmatch '^https?://') { $proxy = "http://$proxy" }
  $env:HTTP_PROXY = $proxy
  $env:HTTPS_PROXY = $proxy
}
$env:NO_PROXY = "cnb.cool,api.cnb.cool,.cnb.cool,localhost,127.0.0.1"
```

- GitHub Release 上传、`gh run download` 及 `gh api` 均在该会话变量下执行，命令结束自动失效，不修改系统或用户全局环境变量。
- 执行 `pnpm run publish:cnb` 时保留上述 `NO_PROXY`，确保其内部调用的 `gh api` 走代理而 CNB API 与附件直连上传。
- 若 PATH 优先命中的 `gh` 插件启动器因 shim 剥离代理环境变量导致首次下载返回 502，用 `curl.exe -x $proxy` 下载启动器脚本内对应的压缩包、按其中 SHA-256 校验后解压 `bin\gh.exe` 到 `$env:USERPROFILE\.gemini\antigravity\plugin_data\github\bin\gh-<version>.exe`；临时应急时也可前置系统已安装的 `C:\Program Files\GitHub CLI` 目录或直接调用 `& "C:\Program Files\GitHub CLI\gh.exe"`。

## 排查与重试

1. 核对失败命令实际使用的代理。浏览器商店脚本的代理选择见 `scripts/publish-proxy-bootstrap.mjs`。记录失败阶段、耗时、已发送字节数与总量、速率和状态码，隐藏凭据及预签名地址。公开接口可读只说明查询成功，单次 503 不足以判定商店故障。
2. 若上传缓慢、未发完就断开或多个渠道同时异常，提示维护者切换上传稳定的节点。切换后新建连接。
3. 每次重试前确认原请求已结束，回查目标版本的附件、草稿和审核状态。Chrome 核对 `submittedItemRevisionStatus` 和后台草稿，AMO 用认证接口核对版本、源码与中文说明。已上传的包只补缺失步骤，已提审的版本不重复提交。状态不明时暂停该渠道并说明待核实项。
4. 仅对确认未完成的上传使用同一份已核验归档串行重试，比较耗时与结果。若仍失败，结合响应头和错误正文定位失败环节，避免在同一条件下反复上传。
