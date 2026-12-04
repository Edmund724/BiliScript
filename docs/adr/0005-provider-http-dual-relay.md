# ADR-0005：跨上下文 AI 请求双代发通道与宿主权限代查

> 状态：有效

在宿主页面源直接向第三方 AI 平台发起跨域 `fetch` 会受制于平台网关单方面固定的 CORS 预检白名单（如部分 Anthropic 兼容网关的预检头不含 `x-api-key` 与 `anthropic-version`，页面直发必败）。我们决定：**Content Script 发起的第三方平台 HTTP 请求一律由扩展上下文代发，严禁回落页面源直发**，并按请求时长与流式需求静态装配两条代发通道。

## 已定决策

### 1. 按请求形态静态分工的两条代发通道

通道选择在各业务链静态装配，不做运行时切换或失败回落：

- **SW 短请求代发**（`extension/core/provider-http.ts`）：承载非流式短请求（如探针、短文本与元数据拉取），设短时超时覆盖响应头与正文，受后台生命周期约束。
- **Offscreen 长流式代发**（`extension/core/provider-http-offscreen.ts`）：承载流式或分钟级长请求。一请求一端口、不设硬超时（由取消或端口断连中止），一律流式分块回吐并在 Content 侧合成同 realm 流式响应，避免非流式长请求触发平台网关无字节超时（输出上限治理见 [ADR-0006](0006-output-budget-wide-default-retreat-learned-cap.md)）。

### 2. Offscreen 代发端口活性确认（防死通道空挂）

- 当新请求与 Offscreen 闲置回收窗口撞车时，`runtime.connect` 建出的端口可能落到后台保活空监听上，既不回吐也不断连。
- Offscreen 收到请求后先于校验与 `fetch` 立即回传派发确认；Content 侧若在短时确认窗口内未收到确认或首包前即断连，立即断端口并重建 Offscreen 重连一次，仍失败则报可读错误，杜绝界面永久静默挂起。

### 3. 宿主权限统一经后台真门预检

- Content Script 与 Offscreen 文档均无 `chrome.permissions` 访问权（在该语境直调权限检查会退化为恒放行假门）。
- 所有跨上下文或 Offscreen 内部直发的平台请求统一在链入口经消息交由后台真门预检（`extension/core/host-permissions.ts`；SW 代发通道在后台本地校验），未授权立即返回可操作引导，不建无谓连接、不提前下载资源。

## 考虑过的方案

- **放宽 SW 代发超时承载分钟级请求**：破坏短探针语义，且将长请求正确性押在 MV3 Service Worker 事件保活上限上不可靠。
- **在 Content Script 配合 DNR 改写请求头直发**：`declarativeNetRequest` 无法绕过浏览器对网页源施加的 CORS 预检拦截。
- **为个别网关特判改写协议鉴权头**：只能修补单一端点，无法覆盖同类固定预检白名单网关，且污染协议适配器单源契约。
