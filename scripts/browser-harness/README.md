# browser-harness —— 真机验证薄层

零依赖 CDP：起一个隔离的 headless Edge，装上 `dist/` 里的未打包扩展，连页面 target 与扩展的 MV3 服务工作线程，各自求值。

```sh
pnpm harness:browser          # 自检（也是 API 用法示例）
pnpm harness:browser --headed # 带窗口
BILISCRIPT_EDGE=<路径> pnpm harness:browser
```

## 什么时候用它

判据是 **jsdom（`pnpm test`）够不着**：真实 DOM 几何（宽度 / 溢出 / 贴栏落点）、B 站真实接口与真实响应形状、MV3 SW 的真实生命周期与回收、offscreen 文档、CSP 与真实下载、控制台与网络失败。能用 vitest 表达成断言的留在 `tests/`。

## 管道与场景用法

管道层导出见 `scripts/browser-harness/harness.mjs`（`launchBrowser`、`attachPage`、`watchPage`、`createWorkerSession`、`screenshot`、`artifactDir`、`writeEvidence`、`waitFor`、`teardown`、`withBrowser`、`CDP`），场景脚本直接 import 复用：

```js
import { withBrowser, attachPage, screenshot, waitFor } from "../harness.mjs";

await withBrowser({}, async ({ browser }) => {
  const page = await attachPage(browser);
  await page.cdp.send("Page.navigate", { url: "https://www.bilibili.com/video/BV..." });
  await waitFor("阅读按钮", async () => page.cdp.evaluate("!!document.getElementById('biliscript-script-button')"));
  await screenshot(page.cdp, "out/01.png");
});
```

场景位于 `scripts/browser-harness/scenarios/`，由 `run-scenario.mjs` 按名分发并透传 `--` 之后的参数；工件落 `.scratch/browser-harness/scenarios/<name>/`（`evidence.json` + 逐场景 PNG），`evidence.checks` 任一 FAIL 即退出码 1：

```sh
pnpm harness:scenario --list                                  # 列出全部场景
pnpm harness:scenario bilingual-subtitles                     # 全流程（需要 bilibili.com）
pnpm harness:scenario bilingual-subtitles -- --fixture-only   # 不起浏览器，秒级
pnpm harness:scenario bilingual-subtitles -- --headed         # 带窗口
```

### 写场景的规矩

- **管道统一复用 `../harness.mjs`**，场景内不自建 CDP 客户端、浏览器启动参数或收摊逻辑，不引用 `.scratch/` 路径（CI 守卫强制检查）。
- **SW 一律经 `createWorkerSession`**（按 `dist/manifest.json` 的 `background.service_worker` 后缀挑 target，并等到 `typeof chrome === "object"`）。SW 被回收是常态：补丁这类副作用要挂在 `onReconnect` 上重打，别假设装一次就活到最后。
- **真输入用 `Input.dispatchMouseEvent`**（见「坑」里 `element.click()` 那条）。点击前确认目标当场有几何，且 `document.elementFromPoint(中心)` 就是它本身；0×0 / 被盖住 / 出视口一律**记 FAIL**，不要静默点空——真机上「副列被页面样式压成 0×0」这类缺陷正是靠这条变成红色的，而不是「点了没反应」。
- **媒体当场收干净**：进阅读模式后立刻 `pause()` 页面里的 `video/audio`，`finally` 里再来一次（见「坑」里「别在页里留还在播的媒体元素」那条）。
- **断言进 `checks`，退出码说话**：只把读数写进 `evidence.json` 不算回归资产，读数对了没人判就是绿的。
- **fixture 是数据不是代码**：写进 `tests/fixtures/`，场景只读，并在断言里自检形状（含按被测实现同一条规则**独立复算**期望值）。

### 场景层的已知限制（这些是判据的边界，不是待办）

- `element.click()` 是 `isTrusted: false`：**播放器控件、剪贴板、下载、全屏、真键击**在这一层都够不着（扩展自己挂的 DOM 能吃，这是场景里其余点击的理由）。要真输入就得算坐标发 CDP 指针事件；仍够不着的是**文本拖选**（用 `Range` + `selectionchange` 构造）。
- headless 里留一个**还在播的 `<video>`** 会让整个浏览器几秒后不再响应 CDP（「坑」里「别在页里留还在播的媒体元素」那条）。场景必须自己 `pause()`；注意这同时会改变「阅读列表跟着播放位置走」这类读数的取值——那种读数只记录、不判定。
- **真网是外部依赖**：页面结构、样式表、接口形状都可能变。`--fixture-only` 是能离线跑的底线（fixture 形状 + 期望值复算），全流程红了要先分辨是产品回归还是站点变更。
- **headless 无法结算交互式 `chrome.permissions.request`**：原生授权气泡在无头实例里不绘制，request 永久 pending（实测数秒仍未 settle，见 `provider-credential-editor-acceptance` 场景头注）。真机验收分两段：常驻 manifest 的 origin 走真实 request（已授权时 Chrome 直接放行、不弹窗）；未常驻 origin 的「拒绝」由 SW 单点替身结算（其余链路与真实 API 不变），「重新授权」用第二次装机把域名写进 `host_permissions` 建立真实授权态再由 `chrome.permissions.contains()` 复核。浏览器权限库（mic 等）不受影响，仍走 CDP `Browser.grantPermissions` / `resetPermissions` 真实结算。
- **临时 profile 里的 `chrome.storage.sync` 会被云端整包回放**：默认 `--disable-sync` 已关掉这条（见「坑」里「临时 profile 不等于干净环境」那条），场景另有一条「污染即失败」的判定，免得把回放造成的翻转当成绿色。

## 坑

- **挑 SW target 必须按 `dist/manifest.json` 的 `background.service_worker` 后缀**，别按 `chrome-extension://` 泛匹配：同一个 profile 里还有 Edge 自带组件扩展的 `background.rollup.js`，连错 worker 会让 SW 里的补丁**静默失效**。`attachExtensionWorker` 已按这份声明挑。
- **SW 里的 `fetch` 补丁只在 MV3 SW 存活期间有效**。SW 被回收后重启，补丁就没了。要跨回收保活，得在 `onReconnect` 里重打。
- **`element.click()` 是 `isTrusted: false`**。扩展自己挂的 DOM（文摘面板、选轨弹层）能吃；B 站播放器控件、剪贴板、autoplay、全屏、真键击不一定。要真输入得自己发 `Input.dispatchMouseEvent` + 算坐标。
- **`/json/list` 里组件扩展的 target 一直会有**。断言只看自己的。
- **静音默认开，而且必须开**。无头实例没有窗口、没有标签静音入口：一出声就只能杀进程。出声来源是产品自己的两条路——扩展 `seekReadingTarget` 会 `video.play()`（阅读视图点时间戳＝暂停即播放），B 站页面本身也会自动播放。要听声音（极少）传 `muted: false`。CDP 读不回静音状态，所以只有这个开关是可靠手段。
- **autoplay 默认关**。新 headless 就是真 Chrome，默认要用户手势：`video.play()` 抛 `NotAllowedError`，`AudioContext` 停在 `suspended`，此时 `ctx.resume()` **不 reject 也不 resolve**（吊死到超时）。需要「像用户已经点过一下」的场景传 `autoplay: true`；默认不动它是因为那是产品行为。
- **临时 profile 不等于干净环境，所以默认关同步**。本机 Edge 会用 Windows 账户自动登录：起跑之后云端会给**同一个扩展 ID** 回放一份 `chrome.storage.sync`（实测一次 13 个键，含 `bilingualSubtitles: true→false` 与 `secondarySubtitleLang: ai-ja→ai-en`），落在场景中途就把读数翻掉——随机，而且看起来完全像产品 bug。所以 `launchBrowser` 默认加 `--disable-sync`：关的是**同步机制**，不是 storage 能力，`chrome.storage.sync` 照常读写、只是不出本机（自检的 `sw-storage-sync-works` 在真机上钉这一点）。要真同步行为传 `sync: true`。**但也别为了看这条回放去跑 `sync: true` 的对照**：那个 profile 会把空的扩展存储推上云端，可能盖掉本机真实的已同步设置。
- **别在页里留还在播的媒体元素**。实测：headless 里留一个在播的 `<video>`，几秒后**整个浏览器不再响应 CDP**——`/json/list` 的 ws 连不上、`Target.getTargets` 超时、连页面连接的求值都吊死，排查看起来像扩展坏了。测完当场 `pause()` + `removeAttribute("src")` + `load()` + `remove()`。
- **连上 SW 之后要等执行上下文**。刚连上时 `Runtime.enable` 会立刻返回，但 `typeof chrome` 还是 `"undefined"`（上下文没建起来）；SW 在跑自己的模块图时，发给它的 CDP 命令是**排队**而不是报错，这一窗口里 `Runtime.enable` / `Runtime.evaluate` 会超时不返回，几秒后自己就好。`createWorkerSession` 因此按「短超时轮询、不判死」处理，别把这段时间当死连接去反复重连。
- **只碰自己的进程与自己的临时 profile**。这是真机上有用户会话的机器。要按命令行里的 profile 路径捞漏网的浏览器时，两条约束缺一不可：**exe 名**要一起比（否则这段挑选脚本本身也出现在命令行里，会连坐把宿主进程一起杀掉——真踩过，宿主当场退出），**命令行的路径匹配要用 `.Contains()` 而不是 `-like`**（路径里的反斜杠在 `-like` 里是字面量，多转义一层就永远匹配不到，兜底静默失效）。`teardown` 的补杀就是按这两条写的。

## 边界：什么进 git，什么不进

- **管道与复用场景进本目录**：通用 CDP 管道留在 `harness.mjs`；需要长期回归的真机场景放 `scenarios/`，一次性验收产物留 `.scratch/tickets/<票>/walkthrough/`（不入库）。
- **接口事实与 fixture 进 `tests/fixtures/`**：真实接口形状与样本数据落 `tests/fixtures/` 供场景只读自检，不放易消失的 `.scratch/`。
- **发现落定后下沉单测**：真机反向发现的问题稳定后，尽量补 jsdom 断言进 `tests/` 锁住回归。
