# 鸿蒙离线公式样本

按[环境配置](README.md#首次配置)准备工具链，在仓库根运行 `pnpm test:harmony`。首次构建还需访问 [Maven Central](https://repo.maven.apache.org/maven2/io/github/huarangmeng/)。公式样本只读 HAP 内的资源。远程真机验收与 [#313](https://github.com/Edmund724/BiliScript/issues/313) 一起执行。

## 冷启动

普通启动保留双语字幕和摘录。公式入口通过启动参数选择明暗配色。先按[设备验收说明](README.md#云端验收)核对目标、API、ABI 与签名，指定已授权的 `$target`。每次停止后确认旧进程已退出，再启动同一个包。

```powershell
hdc -t $target shell aa force-stop com.biliscript.sample
hdc -t $target shell aa start -b com.biliscript.sample -a EntryAbility --ps formula light
# 完成浅色检查并保存截图后再执行下两行
hdc -t $target shell aa force-stop com.biliscript.sample
hdc -t $target shell aa start -b com.biliscript.sample -a EntryAbility --ps formula dark
```

两次都在[等比数列样本](src/ohosMain/kotlin/com/biliscript/harmony/FormulaSample.kt)检查下列内容。每次停止前保存一张截图，分别记录模拟器与远程真机的设备、系统、ABI、HAP 哈希和结果。

- 公比的行内分式与中文同处一行，分子、分母和上下文可辨认。样本核对第一行基线穿过公式占位区，截图复查字形相对位置。
- 前十项的和在至多 280 dp 宽的正文内换行。样本比较原宽和限宽后的测量结果，要求新高度增加且宽度不超过容器。截图检查等号、各项、末项和结果，不能截断或重叠。
- 未定义指令显示完整的 `\unknown{x+1}`，包括参数和花括号。
- 公式下方显示「KaTeX · 浅色」或「KaTeX · 深色」。仅在默认字体加载器交付随包字体、主字体和数学字体与测量字节配对、上述布局和回退检查通过时显示。检查正文、公式和源码都与底色有足够反差。
- 在同一页核对 Mermaid 的「首项 → 乘公比 → 下一项」和 SVG 的五根等比递减柱。点开两张图分别双击放大、拖动和重置，再关闭全屏。

## 依赖和更新

[Compose LaTeX](https://github.com/huarangmeng/latex) 1.9.1 与 Android、iOS 同版。[发布元数据](https://repo.maven.apache.org/maven2/io/github/huarangmeng/latex-renderer/1.9.1/latex-renderer-1.9.1.module)没有 OHOS 目标。[Gradle 任务](gradle/latex.gradle)校验四个归档的 SHA-256，在构建目录提取并适配源码。

- `latex-base`、`latex-parser` 和 `latex-renderer` 编译共用 Kotlin 源码。只取上游 Apple 源集的 Kotlin/Native 对象标识和 Skia 字形测量实现，将 Foundation 锁改为 CPF 的同步原语。排除图像导出、平台枚举和生成的资源访问器。
- 字体加载器通过 CPF 的 `OhosAssetReader` 读取 rawfile。CPF 隐藏了 `LoadedFont`，由[字体适配器](src/ohosMain/kotlin/com/hrm/latex/renderer/font/ByteArrayFont.ohos.kt)在创建字体时记录对应字节。解析诊断、颜色与布局使用共享的 [LatexRichMediaRenderer](../../packages/mobile-ui/src/richMediaMain/kotlin/com/biliscript/mobile/richmedia/LatexRichMediaRenderer.kt)。
- `latex-fonts-katex-iosarm64` 只提供通用 TTF 资源。20 款 KaTeX 字体共 513,664 字节，两种 ABI 共用一份。打包时逐文件比对。Compose LaTeX 和 KaTeX 字体的 [MIT 许可](../android/native/app/src/main/resources/META-INF/compose_latex_license.txt)随包写入 `rawfile/third-party-notices.txt`。

升级时逐项核对四份发布元数据、许可、字体清单以及字形测量和资源读取接口。复查 CPF 的内部资源读取器、同步原语和字体 API，重新运行双架构编译、链接、HAP 检查与两种配色的设备验收。样本无需维护独立上游分支，也不接入 ArkWeb。若上游提供兼容的 OHOS 变体，优先验证直接使用原生依赖。若升级需要长期维护分支或使用 ArkWeb，需单独评估中文混排、换行、字体、源码回退和离线隔离，保持纯文本阅读独立。
