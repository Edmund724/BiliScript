# 验证、真机边界与依赖处置

命令清单见根目录 `AGENTS.md`，脚本参数与实现逻辑以源码为准。

## 验证节奏与用例归属

- **高频迭代**：执行类型检查与对应单文件单测（禁用关联测试模式，避免模块耦合拉起近似全量测试）。
- **里程碑节点**：执行全部单元测试。
- **Android 设备验证**：按[设备验证计划](../../apps/android/README.md#设备验证)选择系统版本。各会话按[仪器测试指南](../../apps/android/README.md#仪器测试)统一通过 `test:instrument` 安装和运行，默认按名启动或复用 `test_phone_37`，同设备排队，不回退到 `medium_phone_37`。其他设备核对后显式传 `--serial`。
- **合入前**：执行全量测试、双目标构建、Firefox 静态清单校验与真机验证；改动本地安装脚本或桥接状态输出时，须在沙箱外补跑安装脚本测试。
- **环境与归属**：非界面/阅读器/端到端单测仅在真实依赖 DOM、窗口或路由全局对象时启用 DOM 环境；同模块用例收拢在同一分组内，跨模块组合矩阵归入端到端测试。

## 桌面扩展交互性能

构建两端后依次执行 `pnpm harness:performance chromium 5` 和 `pnpm harness:performance firefox 5`。采样次数后可追加同一浏览器的独立产物目录。两次测量之间保持机器负载一致，避开并发构建和测试。

每端使用独立临时配置，固定视频、字幕与本地模拟对话响应，在同一配置里反复导航。结果保存在 `.scratch/browser-harness/performance/<浏览器>/evidence.json`。保留各轮数据和中位数，单位为毫秒。首轮包含当前会话内的首次加载，后续复用缓存。

- `button`、`workbench` 从导航开始计时，到首次观察到视频页入口或工作台设置按钮可点击。
- `reader`、`settings`、`chat`、`library` 从真实点击开始，到阅读器就绪且「全部对话」按钮、平台设置入口、对话输入框或资料范围控件可命中。控件位置用 `elementFromPoint` 核验。
- `reply` 从点击发送到显示本轮模拟回复。该指标只覆盖本地链路，不代表外部模型速度。
- `appearance` 记录首轮控件尺寸、颜色、字体和间距。与同浏览器基线对比，并单独执行工作台截图与字幕对比度检查。

在扩展目录后追加 `cold` 或 `reader`，单独测量阅读器。两种模式均加载本地 WebM 的元数据，明确设置恢复标签。例子中的次数可替换为 1 至 99。

```powershell
pnpm harness:performance chromium 30 dist cold
pnpm harness:performance firefox 30 dist-firefox cold
pnpm harness:performance chromium 5 dist reader
pnpm harness:performance firefox 5 dist-firefox reader
```

- `cold` 每次启动新浏览器和临时配置，打开扩展引导页写入字幕标签后导航到首个视频。计时从文摘按钮点击开始，不含进程启动和导航。
- `reader` 先测一次首开，再在同一配置内重复访问另一视频、原页关闭重开、恢复 2 条和 200 条历史消息。分别测关闭设置后切回对话、连续往返和长对话往返。检查末条历史和真实输入。Firefox 用 WebDriver 指针动作点击设置和标签，以便覆盖转场重叠。浏览器驱动耗时计入获得焦点和输入事件的时间。
- 结果在同一浏览器目录的 `cold/evidence.json` 或 `reader/evidence.json`。各场景保留原始样本、中位数、最近秩 P95 和最大值。少于 20 次时 P95 等于样本最大值。
- `dom`、`styles`、`open` 分别记录观察到壳节点、阅读模式属性和打开状态的时间。多个变更可能在同一轮观察到。`visible` 检查面板进入视口且透明度大于零，`interactive` 检查设置可命中，`content` 检查选中标签、正文和对话输入框。切换时记录选中、首帧、输入框布局、中心命中、焦点和输入事件。以 `settingsMotion`、`reversing` 区分实际重叠与已结束的动画。

## 通用对话检索基准

在已安装依赖的独立工作区执行。先结束并行构建和测试，确保 Git 对象库包含基线 `0a07e331e` 和目标提交。脚本从 Git 读取两个版本的共享检索代码，按相同顺序为 1 万、5 万和 10 万条合成消息构建索引。

```powershell
node --max-old-space-size=8192 scripts/general-index-benchmark.mjs HEAD
pnpm build
pnpm harness:scenario general-index-storage
node scripts/general-index-android-assets.mjs
pnpm --dir apps/android build:instrument
pnpm --dir apps/android test:instrument -- --install --classes GeneralIndexStorageTest --arg generalIndexProbe=true --idle-timeout 300
```

- `.scratch/p19-results/benchmark.json` 保存 Node 内存 KV 计时、索引读取量、消息 ID、分值和桌面 SQLite 文件大小。基线开启 `exhaustive`，遍历查询词对应的全部命中块。两版分别校验前五名的 ID、顺序、未取整分值和检索工具返回的 ID。三档共用 24 个查询，高频词、多词、来源过滤与稀有词各 6 个，每个查询指定一条早期消息，统计进入前五的比例。
- 冷建计一次，其余项目预热 2 次后取 9 次中位数。Node 计时含候选原文回读与工具格式化，记录每类首个查询及全部多词查询。两端在临时数据库中重放相同索引快照和预分词权重，逐个校验 24 个查询，跨引擎分值允许相对误差 1e-12。每类首个查询计时含索引读取、排序与核对。Edge 从扩展页直接读取 IndexedDB，Android 通过 QuickJS 调用原生 SQLite 接口。两端计时均不含分词、原文回读或模型调用。
- 追加一条、编辑第 511 条正文编号、删除第 531 条各自计时。每轮计入索引更新和存储提交，另行验证变更、还原并复查排名，最后再跑 24 个查询。Edge 和 Android 重放文档分词结果。Android 对同一份新版索引分别计时 QuickJS 和原生筛选，核对多词查询的 `scoreCalls`。
- 比较 `edge-*.json` 和仪器日志 `generalIndexProbe` 中的 `allocatedBytes` 前，先核对键数和索引值字节数。空库开销单列，磁盘分配量含数据库自身开销。Edge 关闭并重开数据库核对快照，在关闭数据库、执行变更前记录占用，`afterWrites` 记录全部还原并正常退出浏览器后的占用。LevelDB 整理时机会影响结果。Android 在导入后、变更前统计 SQLite 文件，`importMs` 含解压与批量入库。
- 验证后保留报告与采样，清理本次在 `apps/android/native/app/src/androidTest/assets/general-index/` 生成的六个测试资产及结果目录中的六对 JSONL 快照和 JS 查询脚本。只加载本地可信提交生成的脚本。

## Web 字幕高亮与播放位置

1. 在仓库根目录依次运行 `pnpm build` 和 `pnpm harness:scenario subtitle-contrast`。
2. 查看 `.scratch/browser-harness/scenarios/subtitle-contrast/evidence.json`。四套配色下分别检查播放行与当前搜索结果同处一行、分处两行的情况。按浏览器合成后的背景检查原文、译文、笔记行中的搜索命中和播放时间戳，文字对比度均须达到 4.5∶1。
3. 对照同目录的彩色截图和 `-gray.png` 灰度截图。在灰度下定位播放图标、当前命中、同句其他命中和笔记标记。播放位置与当前命中重合时，两者仍须能分别辨认。

## 移动端共享界面

仅在显式同步或直接改动 `apps/ios`、`apps/harmony` 或 `apps/mobile-preview` 时按需执行以下验收，不作为桌面扩展与 Android 主线合入的必选项。

- 在仓库根执行 `sh apps/ios/gradlew -p apps/mobile-preview desktopTest`（Windows 使用 `.\apps\ios\gradlew.bat`）。[桌面预览](../../apps/mobile-preview/README.md)用真实 QuickJS worker、固定 HTTP 字节块和共享 Compose 组件回放。保留进程退出码、`apps/mobile-preview/build/reports/replay.json` 及截图，按平台分别记录。JSVM 和系统交互仍需鸿蒙设备证据。
- 对照[共享组件验收说明](../../packages/mobile-ui/README.md#验收)，用同一份双语样本检查窄屏、599／600／601 dp、平板与可拖动双栏。比较四种配色、字号缩放、焦点、选段、检索和跨页草稿。记录流式输出、停止和重试的实际结果。
- [Apple 验收](../../apps/ios/README.md#在-apple-silicon-mac-上验收)：macOS 首选 `ssh -i ~/.ssh/id_ed25519_devin_biliscript devin-7e48414cebfa4f99be159edb65c1f6b9@ssh.devin.ai`，查 Xcode，独立目录验收。分别记录源码检查、KLIB 编译、框架链接、iPhone 和 iPad 模拟器、真机。桌面截图用于 Compose 对照。模拟器查看 xcresult、附件、Kotlin/Native 报告和主应用及分享扩展打包结果。
- [HarmonyOS NEXT](../../apps/harmony/README.md)：用 `pnpm test:harmony`，日常优先加 `--only <场景>`；连续调试首次加 `--keep-emulator` 复用模拟器，结束后单独传入 `--stop-emulator`；同步鸿蒙并合入前无参跑全量。分别记录双架构编译和动态库依赖、HAP 构建、模拟器和真机运行结果。

## 智能体上下文

在仓库根运行 `node scripts/check-agent-context.mjs`。根级指令（`AGENTS.md`、`CLAUDE.md` 等）、未限定 `paths` 的 `.claude/rules/**/*.md` 与根级 `MEMORY.md` 计入 `rules`；仓库技能 frontmatter 中的 `name` 与 `description` 计入 `skills`。统计统一按 LF 换行计算 UTF-8 字节数；技能按需正文、嵌套指南与限定路径的规则不计入预算。

任一指标缩小时须同步下调 `scripts/agent-context-budget.json`，严禁上调基线或跨项抵消。PR 对照目标分支基线，本地默认对照 `HEAD`；CI 仅校验仓库预算。

本机核对全局上下文时，可追加从当前仓库根启动的 Codex 新会话 JSONL 路径（`node scripts/check-agent-context.mjs <session.jsonl>`，会话文件不入库）：脚本提取会话开头注入的 `<skills_instructions>` 清单，按 `~/.agents/skills/context-budget.json` 分别校验个人 `rules`、`skills` 与实际注入清单 `catalog`。

## 测试资源

每轮测试前先记录已有模拟器与后台进程。测试结束、失败或中断后，关闭本轮启动且无人共用的模拟器、测试浏览器和本地服务，检查本轮启动的 Gradle、Kotlin 编译守护进程并在确认空闲且独占后停止，最后复查并报告本轮遗留资源及原因。

保留测试前已运行、用户指定保留或归属不明的资源，禁止按进程名批量终止 Java、模拟器或浏览器进程。Android 设备释放条件遵循 [仪器测试与设备释放](../../.agents/skills/android-testing/references/instrument.md)。

## 真机验证边界与编写纪律

- **适用判据**：仅覆盖单测环境无法表达的真实运行时行为——真实渲染几何（宽度、溢出、贴栏落点）、真实站点接口与响应形态、后台工作线程生命周期与回收、离屏文档、内容安全策略与真实下载、控制台与网络异常。能用单测稳定断言的行为留在单测中。
- **管道复用**：真机场景统一复用仓库内置真机管道，禁止在场景内自建连接客户端、启动参数或清理逻辑，禁止引用临时工作目录。
- **工作线程重连与精准匹配**：后台工作线程被回收是常态，注入类副作用必须挂在重连回调中重打；定位工作线程须按构建清单声明精确匹配，避免误连浏览器内置组件扩展。
- **真实输入与几何命中**：播放器控件、剪贴板、下载、全屏、真键击等依赖受信任用户手势的交互不得使用合成点击；点击前须确认目标具备非零几何且中心命中自身，0×0、被遮挡或出视口一律判失败。
- **无头实例隔离与媒体清理**：进入场景后须及时暂停并彻底清理页面媒体元素，防止无头浏览器因持续播放失去响应；无头实例默认静音、关闭自动播放与云端同步，且清理进程时须同时校验进程名与精确路径包含，避免误伤宿主会话或污染本机同步配置。
- **断言与资产归属**：所有关键核验必须写入可判定检查项并通过退出码反馈；外部接口样本与基准数据放测试夹具目录只读自检；真机确认的回归稳定后尽量下沉为单测。
- **已知无头限制**：无头模式下交互式扩展权限弹窗不会结算，验收须区分常驻权限真实请求与非常驻权限替身/预授权；真实站点页面结构与接口属外部依赖，失败时须先区分产品回归与站点变更。

## 构建、密钥与语音转写评测边界

- **构建产物边界**：自动生成的扩展常驻脚本、分块与派生清单严禁手工编辑。
- **密钥隔离**：扩展运行凭据仅通过设置界面填写，本地评测脚本密钥仅通过环境变量传入，严禁将私钥、令牌或本地评测音频/报告提交进版本库。
- **语音转写评测原则**：评测直调真实适配器与调度引擎，对比单请求耗时、整次墙钟耗时、实时率与双通道时间戳（结构化分段与文本内嵌时间戳）；重跑不覆盖历史报告。并发上限扫描以首次限流或加速比低于有效阈值为拐点，执行前注意全量上传流量与费用成本。

## 传递依赖安全公告处置与浏览器地板

扫描器按锁文件判定，而实际运行风险取决于代码是否进入扩展产物：

- **处置判据**：只处理进入扩展产物或随产物分发的传递依赖公告；未进入产物的公告记录核查理由，禁止永久静音以免吞掉后续新公告。
- **可达性核验**：在构建产物与源码映射中检索包名与涉事符号，并沿调用面确认可达性（符号出现不等于可达）；以实际产物与上游源码为准，不盲信公告别名或未验证建议。
- **修复与移除条件**：进产物且命中的依赖优先通过工作区覆写升级至修复版本，实测核验产物行为或一致性，并在覆写旁写明移除条件。
- **浏览器地板守卫**：升级进入产物的运行时依赖时，须主动对照目标浏览器最低版本核验是否引入超前内建能力；重估浏览器版本地板时以实际平台能力需求为准，而非版本计数。
