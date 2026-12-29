# 移动端共享界面

[Android](../../apps/android/)、[iOS](../../apps/ios/) 和 [HarmonyOS NEXT 样本](../../apps/harmony/) 各自编译这里的 Compose 源码。设计以 Android 正式界面为准。共享目录没有独立的 Gradle 工程，宿主分别解析编译器与平台依赖。

## 源码入口

| 目录 | 调整内容 | 接入范围 |
| --- | --- | --- |
| [theme](src/commonMain/kotlin/com/biliscript/mobile/theme/) | Flyme 和 Editorial 色板、明暗模式、字号、间距、按钮、输入、分段、图标与滚动条 | 移动端通用 |
| [reader](src/commonMain/kotlin/com/biliscript/mobile/reader/) | 工作区、分栏、选集、字幕检索与选段、概览、章节、引用、导出和任务进度 | Android 与 iOS 共用主要组件。鸿蒙样本使用字幕与布局 |
| [chat](src/commonMain/kotlin/com/biliscript/mobile/chat/) | 消息列表、流式展示、思考过程、工具步骤、引用、输入栏、历史记录和模型入口 | Android 保留对话控制器与多模态操作，iOS 由视频和普通对话接入 |
| [markdown](src/commonMain/kotlin/com/biliscript/mobile/markdown/)、[richmedia](src/commonMain/kotlin/com/biliscript/mobile/richmedia/)、[widgets](src/commonMain/kotlin/com/biliscript/mobile/widgets/) | Markdown、公式与图表的展示、选择、回退和互动卡片 | 渲染、剪贴板、导出和文件操作由宿主提供 |
| [navigation](src/commonMain/kotlin/com/biliscript/mobile/navigation/)、[home](src/commonMain/kotlin/com/biliscript/mobile/home/)、[me](src/commonMain/kotlin/com/biliscript/mobile/me/)、[settings](src/commonMain/kotlin/com/biliscript/mobile/settings/) | 主标签、伴读、书架、个人中心、设置分栏与检索、模型表单 | 宿主提供可用设置、路由、账户与持久化 |
| [materialMain](src/materialMain/kotlin/com/biliscript/mobile/theme/) | Material 3 滑块和只读分组行 | Android、iOS 和桌面预览。鸿蒙的 [CPF 适配](../../apps/harmony/src/commonMain/kotlin/com/biliscript/mobile/theme/)用静态轮廓裁切只读账号行，保留无点击语义 |
| [richMediaMain](src/richMediaMain/kotlin/com/biliscript/mobile/richmedia/) | 原生 LaTeX 排版和富媒体界面参数转换，JSON 由 [mobile-core](../mobile-core/) 编码 | Android 正式包、iOS 原生目标 |
| [skiaMain](src/skiaMain/kotlin/com/biliscript/mobile/richmedia/) | 用 Skiko SVGDOM 记录矢量绘制命令 | iOS、鸿蒙与桌面预览。Android 使用 [AndroidSVG](../../apps/android/native/app/src/main/java/com/biliscript/mobile/richmedia/AndroidSvg.kt) |
| [sampleMain](src/sampleMain/kotlin/com/biliscript/mobile/sample/) | 以 `ReaderWorkspace` 组合字幕轨、顶栏与伴读内容 | iOS 正式阅读和离线回放、鸿蒙样本。Android 在自己的导航中组合工作区 |

## 宿主接入

`MobileTheme` 接收明暗模式、色板、窗口宽度和字号比例。胶囊的选择、拖动和回弹共用一套逻辑。Android 注入 AGSL、模糊、系统字体和触觉效果，其他宿主可走普通绘制路径。修改矢量源后运行 `pnpm icons:sync` 和 `pnpm icons:check`。

`ReaderWorkspace` 接收视频标识、选中页和内容插槽。布局以当前窗口可用宽度和宿主提供的竖直折痕为准。字幕行消费只读 `ReaderCue`，列表使用原始顺序与稳定键。切页或调整窗口不重建业务任务。草稿与会话由[宿主持有](../../docs/decisions/storage-and-state.md#移动端会话与存储)。共享组件通过参数、事件和渲染接口访问宿主能力，保持与 Activity、UIKit、QuickJS、网络和数据库解耦。

## Markdown 与图表

共享 Markdown 按原文顺序保留已完成的块。追加字符只需继续解析尚可变化的尾部。替换回答或切换消息时按新内容解析。

[图表卡片](src/commonMain/kotlin/com/biliscript/mobile/richmedia/RichMediaBlockCard.kt)在阅读器和对话内共用。Mermaid 使用 [Maradona](../../vendor/maradona/) 绘制流程图、时序图、思维导图和状态图。SVG 只接收[白名单](src/commonMain/kotlin/com/biliscript/mobile/richmedia/NativeSvg.kt)内的静态元素和本图渐变引用。两种图表共用预览与全屏缩放，未闭合或不支持的内容可复制完整源码。

## 验收

1. 按 [Android 仪器测试](../../apps/android/README.md#仪器测试)运行 `BilingualReaderTest` 并传入 `--arg readerScreenshots=1`。从[离线双语样本](../../tests/fixtures/bilibili/bilingual-walkthrough/)驱动正式阅读器，在 `apps/android/native/app/build/reports/reader-screenshots/` 查看结果。
2. 按[共享桌面预览](../../apps/mobile-preview/README.md)运行 `desktopTest`。在 `apps/mobile-preview/build/reports/reader-screenshots/` 对照同名场景，检查四种配色、字号、分栏、检索命中和触控范围。JVM 预览与设备存在字体和像素密度差异。
3. 在 Apple Silicon Mac 上运行 `bash apps/ios/verify-ios.sh`，检查 iPhone、iPad 两份 xcresult 和 Kotlin/Native 测试。另用真机验证签名、分享扩展和钥匙串访问组。
4. [鸿蒙构建说明](../../apps/harmony/README.md)区分 Kotlin 编译、双架构链接、HAP 打包和设备加载。每个目标单独记录结果。
