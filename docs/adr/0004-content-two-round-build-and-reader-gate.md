# ADR-0004：Content 经典脚本粗粒度分组、ISOLATED 注册表与懒域宽类型门面

> 状态：有效

为消除 Content Script 在受 Service Worker 与 `Connection-Allowlist(-Report-Only)` 控制的宿主页面上发起 `chrome-extension://` / `moz-extension://` JS 子资源请求（`modulepreload` 与 ESM 动态 `import()`），同时守住首帧注入速度与双端包体预算，Content Script 采用**经典 IIFE 粗粒度分组 + `ISOLATED` world `globalThis` 注册表与单例槽 + 后台静态白名单 `executeScript` 按需注入（含按钮交互预注入）+ 懒域宽类型双通道门面**架构。

## 已定决策

### 1. 全经典 IIFE 交付、粗粒度分组与交互预注入（`scripts/build-content.js`）

- **零页面侧模块请求**：Content Script 全量产物以经典 IIFE 构建加载，不生成、不引用页面上下文的 ESM 动态 `import()` 或 `<link rel="modulepreload">`；扩展自有引导页由 `scripts/build.js` 独立打包，通过同源 `<script>` 按序加载共享层与入口，原生满足双端严格 CSP。
- **单文件常驻壳与显式具名注册表**：视频页静态注入单个常驻壳（Chromium 直播间获可选宿主权限后动态注册同一常驻壳），仅将核心有状态单例以显式具名导出注册到 `ISOLATED` world 的 `globalThis` 注册表，并注入幂等重入守卫与分块加载器。严禁全量 `import *` 导出或拆分为多文件常驻注入。
- **粗粒度按需分组与两层自动求交共享层**：全部按需业务分组与两层共享层（基础共享层与重域跨宿共享层）维持严格单向 DAG，共享模块由构建期自动求交归组（零手写模块清单），并将跨组导入重写为注册表读取或按需注入调用。构建与发布脚本强制执行常驻壳体积上限、后台体积上限、双端包体上限、基础共享层重模块禁区与跨分组重复字节上限守卫，以及 Firefox 直播死代码裁剪守卫。
- **交互触发预注入（`extension/ui/panel-preload.ts`）**：放弃 `requestIdleCallback` 空闲预注入，仅在用户与入口按钮交互（悬停或聚焦）时按依赖序幂等预注入重型分组。

### 2. 后台静态白名单 `executeScript` 与权限边界（`extension/core/content-chunk-handlers.ts`）

- **编译期静态白名单与发起方锁定**：后台按需注入处理器仅接受编译期静态文件白名单，并严格锁定消息发起方的标签页与帧；严禁接受任意路径或回传可执行代码文本（禁用 `eval`、`new Function`、`blob:` URL 及 DNR 篡改宿主 `Connection-Allowlist*` 头）。
- **直播宿主权限与热重载守卫**：`live.bilibili.com/*` 不声明于常驻 `host_permissions` 或静态 `content_scripts`，而是在 Chromium 用户授予可选宿主权限后由后台通过 `chrome.scripting.registerContentScripts`（`extension/live/live-room-script-registration.ts`）动态注册同一常驻壳并复用按需注入；Firefox 完整门控关闭。宿主权限被撤销时返回明确错误或引导授权，不降级为脚本文本回传；常驻入口保留热重载版本漂移检测能力。
- **独立窗口与 `web_accessible_resources` 收窄**：独立窗口（[ADR-0011](0011-detached-reader-window.md)）无独立 JS 环境，懒加载仍经宿主帧注入。`web_accessible_resources` 移除脚本分块通配，Chromium 仅精确暴露 B 站音频工作线程与双站（B 站 / YouTube）沙盒小组件页（`entry/widget-sandbox.html`），Firefox 清空。

### 3. `ISOLATED` world 单例槽与 `ReaderDomain` 宽类型门面

- 跨常驻壳、共享层与按需分组共享的可变状态必须挂载于 `ISOLATED` world `globalThis` 单例槽，跨包局部可变状态须受构建期白名单守卫约束。
- 常驻与壳侧经懒加载门面（`extension/reader/lazy-reader.ts`、`extension/ui/reader-gate.ts`）异步获取 reader 域入口，域内维持同步直 `import`；`ReaderDomain` 直接从域入口推导宽类型面，不手写窄接口、不改用字符串分发。

## 考虑过的方案

- **去掉 `ISOLATED` world 注册表、各分组各自打包核心模块**：仅微幅减少常驻壳体积，却使下游每包重复打包核心模块、放大运行时与发布包体积，并引发跨包单例与监听器状态分裂，否决。
- **维持 ESM 动态 `import()` 并用 DNR 篡改宿主策略头 / `blob:` 包装，或后台回传 JS 文本 `eval`**：违反安全最小干预原则且触发双端商店拒审，否决。
- **保留 `requestIdleCallback` 空闲预注入或静态堆叠重型业务包**：在未打开面板的普通浏览页强行解析重型脚本，否决。

## 后果

- **审查红线**：
  - 不得重新引入页面侧 `chrome-extension://` / `moz-extension://` 的 JS `import()` 或 `<link rel="modulepreload">`，不得在按需注入中接受动态路径或回传可执行代码字符串，不得将脚本分块通配或非白名单资源加回 `web_accessible_resources`。
  - 不得移除 `ISOLATED` world 注册表、将常驻包改为全量 `import *` 或拆分为多文件常驻注入、恢复空闲预注入，亦不得收窄 `ReaderDomain`、统一 reader 域双访问通道或改用字符串分发。
  - 真机与 CI 持续验证「Service Worker + 强制 `Connection-Allowlist`」场景全程零 `Unsafe attempt` 告警。
