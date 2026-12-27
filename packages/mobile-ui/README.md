# 移动端共享界面

[Android 正式应用](../../apps/android/)、[iOS 离线应用](../../apps/ios/) 和 [HarmonyOS NEXT 样本](../../apps/harmony/) 从各自的 Gradle 工程编译同一份 Kotlin 源码。宿主保留各自的插件和依赖版本，源码目录不发布二进制包。

## 目录与职责

- 在 [theme](src/commonMain/kotlin/com/biliscript/mobile/theme/) 改色板、语义色、排版、间距、圆角、阴影、按钮、输入框与分段控件。阅读字体覆盖中文字符，显式指定字体的代码和公式保留原样。共享图标由 `pnpm icons:sync` 从仓库的 Material Symbols 资源生成，运行 `pnpm icons:check` 校验。
- 在 [reader](src/commonMain/kotlin/com/biliscript/mobile/reader/) 改阅读器。布局依据当前窗口的可用尺寸和宿主传入的竖直折痕计算。分栏比例、检索位置、选择与滚动随页面保存。字幕时间和正文由只读 `ReaderCue` 提供，列表沿用原始顺序和稳定键。
- [sampleMain](src/sampleMain/kotlin/com/biliscript/mobile/sample/) 提供离线样本页。宿主提供字幕轨、切轨回调和内容区。iOS 注入离线对话，鸿蒙注入所选字幕的摘录。Android 正式包只包含 `commonMain`。仪器测试从 [同一份双语样本](../../tests/fixtures/bilibili/bilingual-walkthrough/) 启动正式阅读器。

## 宿主接入

各端都从 `commonMain` 编译滚动条、滑块、开关与弹窗。Android 和 iOS 另编译 [materialMain](src/materialMain/kotlin/com/biliscript/mobile/theme/MaterialSlider.kt)。CPF 使用[鸿蒙的滑块适配](../../apps/harmony/src/commonMain/kotlin/com/biliscript/mobile/theme/MaterialSlider.kt)，把变更回调交给 SliderState，沿用共享的轨道、触控范围、刻度和触觉逻辑。

`MobileTheme` 接受系统明暗模式、色板、窗口宽度和字号比例。Android 主题入口补齐 Material 3 的扩展形状与字体层级，并提供系统动效偏好、MiSans、原生阴影和输入框暂停回调。胶囊位置、拖动、回弹和选择语义在共享层计算。Android 的 `PillEffects` 负责 AGSL 和模糊，其他宿主使用同一控件的普通绘制路径。

`ReaderWorkspace` 接收当前视频标识、活动页、栏宽和内容插槽。任务、会话、草稿及平台资源的寿命由宿主决定。切页和窗口调整只改变界面组合。将平台调用放在宿主回调中，保持共享目录不依赖 Android 资源、QuickJS、存储与网络实现。

## 回归

1. 在仓库根按 [Android 仪器测试](../../apps/android/README.md#仪器测试) 构建，运行 `BilingualReaderTest` 并传入 `--arg readerScreenshots=1`。分别保存改动前后的 `apps/android/native/app/build/reports/reader-screenshots/`。
2. 按 [iOS 构建说明](../../apps/ios/README.md) 运行 `desktopTest`。在 `apps/ios/build/reports/reader-screenshots/` 查看对应场景。对照色板、选中态、分栏位置、文本可读性与触控范围。Android 与桌面预览使用不同字体和像素密度。
3. Apple 验收需另行链接框架并运行 `bash apps/ios/verify-ios.sh`。Windows 交叉编译验证 KLIB，桌面离屏测试验证 JVM 上的 Compose 与 QuickJS。
4. 按 [鸿蒙构建说明](../../apps/harmony/README.md) 对 ARM64 和 x86-64 编译、链接，检查动态依赖。用 DevEco Studio 构建 HAP 后分别验证设备加载、检索、摘录、字体与系统返回。
