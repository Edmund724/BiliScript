# ADR-0009：桌面端 Firefox（153+）兼容架构与双目标发布边界

> 状态：有效

仓库同时支持 **Chromium（最低 Chrome 120）** 与 **桌面端 Firefox（最低 Firefox 153，对齐 ESR 153，不含 Android）**，采用**源码单源、双目标构建产物分离、后台 Event Page 隐藏 `iframe` 承载 Offscreen、官方预设常驻域配自定义域弹窗授权**架构，在不放宽 Chromium 既有体积与权限守卫的前提下同仓演进。

## 已定决策

### 1. 目标基线、AMO 合规与三包发布

- Firefox 清单固定独立扩展 ID（绑定 `storage.sync` 与 MV3 签名）、限定桌面端最低 Firefox 153（省略移动端声明），并声明与 `PRIVACY.md` 对齐的数据收集权限。
- 发布构建依次产出 Chromium 扩展包、Firefox 扩展包，以及供 AMO 审核复现构建的独立源码包。

### 2. Manifest 纯函数派生与显式 `extension_pages` CSP

`extension/manifest.json` 保持为 Chromium 单一事实源；`scripts/firefox-manifest.js` 纯函数派生 Firefox 清单：

- 后台改为 Event Page，剔除 Firefox 不支持的 `offscreen`、`tts`、直播域与全部 `web_accessible_resources`。
- 从 `extension/core/presets.ts` 官方 HTTPS 预设自动派生常驻 `host_permissions`（不含本机与自定义域），消除预设接口在 Firefox 非手势链路下的授权失败。
- **显式声明 `extension_pages` CSP（`script-src 'self'`）**：Firefox MV3 默认策略隐含 `upgrade-insecure-requests`，不显式覆盖会把 Event Page 连往本机 Agent Bridge（`ws://127.0.0.1`）与本地服务（`http://localhost`）的明文连接强升为 `wss://` / `https://` 导致握手失败。

### 3. Event Page 隐藏 `iframe` 承载 Offscreen 与 DNR 源适配

- 在无 `chrome.offscreen` 但具备完整 DOM 的 Firefox Event Page 中，`extension/core/offscreen-host.ts` 于后台文档幂等挂载隐藏 `iframe` 承载离屏页，关闭时移除以释放解码内存。子帧内消息与端口原生触发父级 Event Page 监听并保活，零侵入复用跨帧协议、[ADR-0001](0001-background-no-runtime-lazy.md) 后台体积守卫与 [ADR-0010](0010-layered-storage-and-extension-idb.md) 存储拓扑。
- 注入 DNR 会话规则时，提取 `moz-extension` UUID 主机名作为 `initiatorDomains`（规避含 `@` 的扩展 ID 被 Firefox DNR 校验拒绝），异常时降级至非标签页规则。

### 4. 无端口 Match Pattern 与自定义域独立弹窗授权

- Firefox Match Pattern 禁止携带显式端口，`extension/core/host-permissions.ts` 统一剥离端口后再申请权限。
- Firefox 不将 Content Script 转发的消息视为合法扩展用户手势。权限处理保持入口同步调用 `permissions.request` 兼容 Chromium；Firefox 因手势缺失失败时先复核已授权状态（命中常驻预设域直接放行），确属未授权自定义反代或本地地址时打开独立扩展授权页（配保活端口防 Event Page 休眠）由用户单击完成原生授权。

### 5. `XrayWrapper`、CSS 滚动条隔离与功能门控边界

- **禁劫持原生 DOM 属性描述符**：Firefox Content Script 的 `XrayWrapper` 会使覆写原生属性描述符失效，组件显隐同步统一使用原生 `MutationObserver`。
- **Content Script 禁止构造 `new ReadableStream({...})`**：`XrayWrapper` 在构造 WebIDL `ReadableStream` 时跨 compartment 读取配置对象会触发权限错误，流式代发改为同 realm 纯 JS 队列合成响应。
- **滚动条样式隔离**：`scrollbar-width` 与 `scrollbar-color` 必须包裹在 `@supports (-moz-appearance: none)` 内，避免覆盖 Chromium 121+ 的 `::-webkit-scrollbar` 定制样式。
- **功能门控**：Firefox 无 `chrome.tts`（清单移除 `tts` 权限），对话朗读在具备 `window.speechSynthesis` 时通过 Web Speech API 放行（`extension/shared/runtime-capabilities.ts`）；实时伴看因媒体捕获前缀与 WSS DNR 差异，在 Firefox 下完整门控隐藏入口并在构建期裁剪后台 `live` 运行时。其余核心阅读、翻译、概览、对话、朗读、导出、Agent 桥接与无字幕 ASR 全量交付。

## 考虑过的方案

- **单份 `manifest.json` 混写双端字段或申请 `<all_urls>` 常驻权限**：前者触发未知字段警告并扩大 Chromium 权限提示，后者违背最小权限原则并引发 AMO 高风险人工审查。
- **将离屏逻辑直接并入 Event Page 主窗口**：同窗口 `runtime.sendMessage` 不自触发监听，需另造进程内回环总线并突破后台静态图体积上限。

## 后果

- **审查红线**：
  - 不得将 `<all_urls>` 或 `https://*/*` 移入任一端常驻 `host_permissions`；Firefox 常驻预设域必须由 `presets.ts` 官方 HTTPS 预设自动派生。
  - 不得在未包裹 `@supports (-moz-appearance: none)` 的选择器上裸写 `scrollbar-width` 或 `scrollbar-color`。
  - 未经专项验收前，不得在 Firefox 构建中暴露半成品 `live` 实时伴看入口。
- **重开条件**：Firefox 原生落地 `offscreen` API 或启动 Firefox 实时伴看专项适配时，重新评估隐藏 `iframe` 宿主与 `live` 门控边界。
