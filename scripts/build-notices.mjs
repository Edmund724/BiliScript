import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const notices = "vendor/notices";
const icons = "apps/extension/public/icons";
const androidResources = "apps/android/native/app/src/main/resources/META-INF";
const mermaidPackages = [
  "@mermaid-js/core",
  "@mermaid-js/diagram-flowchart",
  "@mermaid-js/diagram-sequence",
  "@mermaid-js/shared"
];

function text(file) {
  const content = readFileSync(resolve(root, file), "utf8").replaceAll("\r\n", "\n").trim();
  if (!content) throw new Error(`许可材料 ${file} 为空，请补齐原文后重试。`);
  return content;
}

function packageInfo(workspace, name, expectedLicense) {
  const dir = `${workspace}/node_modules/${name}`;
  const { version, repository, license } = JSON.parse(text(`${dir}/package.json`));
  const url = repository.url
    .replace(/^git\+ssh:\/\/git@/, "https://")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "");
  if (license !== expectedLicense) {
    throw new Error(`${name} 的许可已变更为 ${license}，请核实并更新 scripts/build-notices.mjs。`);
  }
  return { dir, version, url, label: `${name} ${version}`, title: `${name} ${version}\n${url}` };
}

function verifyDependencies(platform) {
  const workspaces = { "packages/core": [] };
  if (platform === "extension") {
    workspaces["packages/reader"] = [...mermaidPackages, "katex"];
    workspaces["apps/extension"] = ["mediabunny", "onnxruntime-web", "qrcode-generator"];
  } else if (platform === "android") {
    workspaces["apps/android"] = [];
  }
  for (const [workspace, covered] of Object.entries(workspaces)) {
    const { dependencies } = JSON.parse(text(`${workspace}/package.json`));
    const installed = Object.entries(dependencies ?? {})
      .filter(([, spec]) => !spec.startsWith("workspace:"))
      .map(([name]) => name);
    if (installed.sort().join() !== covered.sort().join()) {
      throw new Error(`${workspace} 的运行依赖已变动，请核实分发范围并更新 scripts/build-notices.mjs。`);
    }
  }
}

function verifyModuleList(file, envName, configurationLabel) {
  const modules = text(file);
  const resolved = process.env[envName];
  if (resolved !== undefined) {
    const expected = modules.split("\n").filter((line) => line.includes(":")).sort();
    const actual = resolved.trim().split(/\r?\n/).filter(Boolean).sort();
    if (expected.join("\n") !== actual.join("\n")) {
      const changes = actual.filter((id) => !expected.includes(id)).concat(expected.filter((id) => !actual.includes(id)));
      throw new Error(`${configurationLabel} 运行依赖已变动，请核对许可并更新 ${file}。\n${changes.join("\n")}`);
    }
  }
  return modules;
}

function materialSymbols() {
  return [
    "Google Material Symbols Outlined · Apache-2.0\nhttps://github.com/google/material-design-icons\n图标着色与镜像已适配 BiliScript。",
    text("vendor/material-symbols.LICENSE.txt")
  ];
}

function skiko(host) {
  return "Skiko / Skia · Apache-2.0 / BSD-3-Clause\nhttps://github.com/JetBrains/skiko\n" +
    host + " 通过 Skiko（Apache-2.0）使用 Skia（BSD-3-Clause，Copyright (c) 2011 Google Inc.）。";
}

function harmonyNotices() {
  const modules = process.env.BILISCRIPT_HARMONY_MODULES?.trim();
  if (!modules) throw new Error("缺少鸿蒙双目标编译依赖，请通过 Gradle 执行 prepareHarmonyDebug。");
  return {
    mit: [],
    other: [
      "鸿蒙双目标编译依赖（含版本管理元数据）\n" + modules,
      text(`${androidResources}/compose_latex_license.txt`),
      skiko("鸿蒙阅读器样本"),
      ...materialSymbols()
    ]
  };
}

function androidNotices() {
  return {
    mit: [text(`${notices}/android-mit.txt`)],
    other: [
      text(`${androidResources}/compose_latex_license.txt`),
      "Android 运行依赖（含版本管理元数据）\n" +
        verifyModuleList(`${notices}/android-modules.txt`, "BILISCRIPT_ANDROID_MODULES", "Android releaseRuntimeClasspath"),
      "AndroidSVG · Apache-2.0\nhttps://github.com/BigBadaboom/androidsvg",
      "CameraX · libyuv (BSD-3-Clause)\n" + text(`${notices}/libyuv.LICENSE.txt`),
      text(`${notices}/jakarta.inject.NOTICE.md`),
      ...materialSymbols()
    ]
  };
}

function iosNotices() {
  return {
    mit: [text(`${notices}/ios-mit.txt`)],
    other: [
      text(`${androidResources}/compose_latex_license.txt`),
      "iOS 运行依赖（含版本管理元数据）\n" +
        verifyModuleList(`${notices}/ios-modules.txt`, "BILISCRIPT_IOS_MODULES", "iOS iosArm64CompileKlibraries"),
      skiko("Compose Multiplatform iOS"),
      ...materialSymbols(),
      "Apple 宿主工程（SwiftUI / UIKit / WebKit / AVFoundation）仅链接 Apple 系统框架与上述静态框架，不引入 CocoaPods 或 Swift Package Manager 外部依赖。"
    ]
  };
}

function extensionNotices(credit) {
  const katex = packageInfo("packages/reader", "katex", "MIT");
  const kubai = packageInfo(".", "kubai-icons-static", "MIT");
  const qr = packageInfo("apps/extension", "qrcode-generator", "MIT");
  const ort = packageInfo("apps/extension", "onnxruntime-web", "MIT");
  const media = packageInfo("apps/extension", "mediabunny", "MPL-2.0");
  if (ort.version !== "1.31.1") {
    throw new Error("ONNX Runtime Web 已升级，请核对新版许可并同步 vendor/onnxruntime-web.THIRD_PARTY_NOTICES.txt。");
  }
  return {
    mit: [
      `${katex.title}\n${credit(`${katex.dir}/LICENSE`)}`,
      `${kubai.title}\n${credit(`${icons}/kubai-icons.LICENSE.txt`)}`,
      `${qr.title}\nCopyright (c) 2009 Kazuhiko Arase\nThe word 'QR Code' is registered trademark of DENSO WAVE INCORPORATED.`,
      "github-markdown-css v5.9.0\nhttps://github.com/sindresorhus/github-markdown-css/tree/v5.9.0\n" +
        "Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)",
      `${ort.title}\nCopyright (c) Microsoft Corporation\n` +
        "上游全平台第三方声明见扩展包内 entry/ort/onnxruntime-web.THIRD_PARTY_NOTICES.txt。\n" +
        `https://github.com/microsoft/onnxruntime/blob/v${ort.version}/ThirdPartyNotices.txt`,
      credit("vendor/silero_vad.LICENSE.md")
    ],
    other: [
      text(`${icons}/kubai-icons.THIRD-PARTY-NOTICES.txt`),
      `Mediabunny ${media.version} · MPL-2.0\nCopyright (c) 2026-present, Vanilagy and contributors\n` +
        `对应版本源码\n${media.url}/tree/v${media.version}/src`,
      text(`${media.dir}/LICENSE`)
    ]
  };
}

export async function buildNotices(platform, outputPath) {
  const hosts = {
    android: ["Android", androidNotices],
    ios: ["iOS", iosNotices],
    harmony: ["鸿蒙阅读器样本", harmonyNotices],
    extension: ["浏览器扩展", extensionNotices]
  };
  if (!Object.hasOwn(hosts, platform)) {
    throw new Error(`未知的许可清单平台 ${platform}`);
  }
  verifyDependencies(platform);
  const original = text(`${notices}/Bilibili-Obsidian-Clipper.LICENSE.txt`);
  const grant = original.indexOf("Permission is hereby granted");
  if (grant < 0) throw new Error("Bilibili-Obsidian-Clipper 缺少 MIT 授权条款，请恢复原始许可文件。");
  const terms = original.slice(grant);
  function credit(file) {
    const full = text(file);
    if (!full.endsWith(terms)) {
      throw new Error(`${file} 的 MIT 许可正文已变动，请核实后单独收录。`);
    }
    return full.slice(0, -terms.length).trimEnd();
  }

  const [platformLabel, extraNotices] = hosts[platform];
  const extra = extraNotices(credit);
  const simpleIcons = packageInfo(".", "simple-icons", "CC0-1.0");
  const mit = ["models.dev · 模型能力数据\nhttps://github.com/anomalyco/models.dev\nCopyright (c) 2025 models.dev"];
  const media = [];
  if (platform !== "extension") {
    media.push(
      "Maradona · https://github.com/rock3r/maradona/tree/v0.1.0",
      text("vendor/maradona/NOTICE"),
      text("vendor/maradona/LICENSE")
    );
  }
  if (platform !== "harmony") {
    const font = JSON.parse(text("packages/core/src/shared/reading-font.json"));
    media.push(
      "MiSans · 随包提供预览图和许可协议，字体按需下载。\n可在字体设置中查看随包协议。\n" + font.licenseUrl
    );
  }
  if (platform === "extension") {
    const mermaid = mermaidPackages.map((name) => packageInfo("packages/reader", name, "MIT"));
    mit.push("Mermaid\n" + mermaid.map((item) => item.label).join("\n") + `\n${mermaid[0].url}\n` +
      [...new Set(mermaid.map((item) => credit(`${item.dir}/LICENSE`)))].join("\n"));
    media.push(text("packages/reader/node_modules/@mermaid-js/core/THIRD_PARTY_NOTICES"));
  }
  mit.push(credit(platform === "extension" ? `${icons}/provider-icons.LICENSE.txt` : `${androidResources}/provider_icons_license.txt`));
  const sections = [
    `BiliScript · ${platformLabel} · 第三方许可与声明`,
    "Bilibili-Obsidian-Clipper\nhttps://github.com/haixiong1997/Bilibili-Obsidian-Clipper",
    original,
    "采用 MIT 许可的其他组件（下方共用许可正文）",
    ...mit,
    ...extra.mit,
    terms,
    ...media,
    `${simpleIcons.title}\n` +
      "来源站点图标中 openai、anthropic、bilibili 复用上方 @lobehub/icons-static-svg（MIT），其余 17 项取自 simple-icons（CC0-1.0）。\n" +
      "CC0 与 MIT 不涉及品牌商标权利；各品牌名称与图标商标归原权利人所有，品牌使用指引见：\n" +
      "https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md\n\n" +
      text(`${notices}/simple-icons.LICENSE.md`),
    ...extra.other
  ];
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, sections.join("\n\n") + "\n", "utf8");
}
