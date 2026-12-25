# AMO 审核构建复现说明

本文档说明如何从源码归档包（`BiliScript-v<version>-Source.zip`）离线复现提交至 Mozilla Add-ons（AMO）的 Firefox 扩展构建产物（`dist-firefox/`）。

## 1. 环境要求

- **操作系统**：Linux（Ubuntu 22.04+）、macOS（13+）或 Windows（10/11）
- **Node.js**：`26.x` LTS，运行构建脚本时使用 pnpm 为项目安装的版本。
- **包管理器**：`pnpm 12.x`。项目在 `package.json` 的 `devEngines` 中声明 Node.js 和 pnpm 版本范围，具体版本见 `pnpm-lock.yaml`。
- **Python**：`3.10+`（仅在本地重新打包全部三份发布压缩包时需要）

## 2. 源码包工作区结构

源码归档包（`BiliScript-v<version>-Source.zip`）按 pnpm monorepo 工作区组织，收录根目录配置与构建脚本（`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig.json`、`scripts/`）、浏览器扩展宿主 `apps/extension/`、共享核心包 `@biliscript/core`（`packages/core/`）与伴读视图包 `@biliscript/reader`（`packages/reader/`）。排除独立插件包 `packages/dsh-plugin/` 等非扩展构建目录。

源码包还包含 Silero VAD 模型 `vendor/silero_vad.onnx` 和记录来源、校验值与许可的 `vendor/silero_vad.LICENSE.md`。构建脚本将两者与锁文件指定的 `onnxruntime-web` 提供的 JavaScript 和 WebAssembly 文件一起复制到 `dist-firefox/entry/ort/`。扩展页允许 `wasm-unsafe-eval` 以运行随包提供的 WebAssembly。SenseVoice 权重由用户按需下载并在本机校验，构建时无需下载。

## 3. 复现 Firefox 构建

解压源码包后，在仓库根目录执行：

```bash
pnpm install --frozen-lockfile && pnpm build:firefox
```

## 4. 产物目录与核验

- **输出目录**：`dist-firefox/`（包含 `manifest.json`、`onboarding.html`、`entry/`、`icons/` 与 `_locales/`）。
- **源码映射说明**：`dist-firefox/` 中生成的 `.map` 文件仅用于本地调试，不包含在提交至 AMO 的扩展包（`BiliScript-v<version>-Firefox.zip`）中。
- **静态校验（可选）**：

```bash
pnpm dlx web-ext lint -s dist-firefox
```
