import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kubaiDir = path.join(rootDir, "node_modules", "kubai-icons-static");
const simpleIconsDir = path.join(rootDir, "node_modules", "simple-icons");
const androidDrawableDir = path.join(rootDir, "apps/android/native/app/src/main/res/drawable");
const uiDir = path.join(rootDir, "packages", "reader", "src", "ui");

const SOURCE_SITE_ICON_SOURCES = {
  github: { simpleIcon: "github" },
  wikipedia: { simpleIcon: "wikipedia" },
  mdn: { simpleIcon: "mdnwebdocs" },
  stackoverflow: { simpleIcon: "stackoverflow" },
  youtube: { simpleIcon: "youtube" },
  bilibili: { provider: "bilibili" },
  zhihu: { simpleIcon: "zhihu" },
  reddit: { simpleIcon: "reddit" },
  x: { simpleIcon: "x" },
  arxiv: { simpleIcon: "arxiv" },
  huggingface: { simpleIcon: "huggingface" },
  openai: { provider: "openai" },
  anthropic: { provider: "anthropic" },
  google: { simpleIcon: "google" },
  python: { simpleIcon: "python" },
  npm: { simpleIcon: "npm" },
  medium: { simpleIcon: "medium" },
  substack: { simpleIcon: "substack" },
  juejin: { simpleIcon: "juejin" },
  v2ex: { simpleIcon: "v2ex" }
};

const DOMAIN_ICON_RULES = [
  ["developer.mozilla.org", "mdn"],
  ["mdn.dev", "mdn"],
  ["mozilla.org", "mdn"],
  ["github.com", "github"],
  ["github.io", "github"],
  ["githubusercontent.com", "github"],
  ["wikipedia.org", "wikipedia"],
  ["wikimedia.org", "wikipedia"],
  ["stackoverflow.com", "stackoverflow"],
  ["stackexchange.com", "stackoverflow"],
  ["superuser.com", "stackoverflow"],
  ["serverfault.com", "stackoverflow"],
  ["youtube.com", "youtube"],
  ["youtu.be", "youtube"],
  ["bilibili.com", "bilibili"],
  ["b23.tv", "bilibili"],
  ["zhihu.com", "zhihu"],
  ["reddit.com", "reddit"],
  ["redd.it", "reddit"],
  ["x.com", "x"],
  ["twitter.com", "x"],
  ["arxiv.org", "arxiv"],
  ["huggingface.co", "huggingface"],
  ["hf.co", "huggingface"],
  ["openai.com", "openai"],
  ["chatgpt.com", "openai"],
  ["anthropic.com", "anthropic"],
  ["claude.ai", "anthropic"],
  ["google.com", "google"],
  ["web.dev", "google"],
  ["python.org", "python"],
  ["pypi.org", "python"],
  ["npmjs.com", "npm"],
  ["npmjs.org", "npm"],
  ["medium.com", "medium"],
  ["substack.com", "substack"],
  ["juejin.cn", "juejin"],
  ["juejin.im", "juejin"],
  ["v2ex.com", "v2ex"]
];

const PLAYER_ICON_SOURCES = {
  minimize: "minus",
  plus: "plus",
  trash: "trash"
};

const ICON_SOURCE_MAP = {
  copy: "copy",
  check: "check",
  download: "download",
  play: "play",
  lightbulb: "lightbulb",
  speaker: "volume-2",
  speakerOff: "volume-x",
  stop: "square",
  reset: "rotate-ccw",
  share: "share-2",
  close: "x",
  chevronDown: "chevron-down",
  panelLeftClose: "panel-left-close",
  panelLeftOpen: "panel-left-open",
  chevronLeft: "chevron-left",
  chevronRight: "chevron-right",
  arrowLeft: "arrow-left",
  arrowUp: "arrow-up",
  arrowUpRight: "arrow-up-right",
  externalLink: "external-link",
  redock: "minimize",
  sun: "sun",
  moon: "moon",
  settings: "settings",
  moreVertical: "more-vertical",
  gripVertical: "grip-vertical",
  generalChat: "message-square-ai",
  newChat: "message-square-plus",
  history: "history",
  batchSummary: "layers-ai",
  mic: "mic",
  micOff: "mic-off",
  expand: "maximize",
  lock: "lock",
  bridge: "arrow-left-right",
  sparkle: "sparkle",
  notebookPen: "notebook-pen",
  fileDown: "file-down",
  fileText: "file-text",
  paperclip: "paperclip",
  bookMarked: "book-marked",
  search: "search",
  pencil: "pencil",
  crop: "crop",
  annotateRect: "rectangle-horizontal",
  annotateEllipse: "circle",
  annotateArrow: "arrow-up-right",
  annotateMosaic: "grid-3x3",
  annotateText: "type",
  undo: "undo-2",
  cornerDownRight: "corner-down-right",
  audioLines: "audio-lines",
  palette: "palette",
  messageSquare: "message-square",
  subtitleRecognition: "subtitles-ai",
  captions: "closed-caption",
  slidersHorizontal: "sliders",
  compass: "compass",
  info: "info",
  image: "image",
  video: "video"
};

function coordinates(values) {
  return values.map((n) => n / 10).join(" ").replace(/ -/g, "-").replace(/\b0\./g, ".");
}

function pathData(node) {
  const d = node.getAttribute("d");
  if (!d?.startsWith("M") || /[^MHVLACZ0-9. -]/.test(d)) throw new Error(`Unexpected SVG path: ${d}`);
  let x = 0;
  let y = 0;
  return d.replace(/([A-Z])([^A-Z]*)/g, (_, op, args) => {
    if (op === "Z") return op;
    const values = args.trim().split(/\s+/).map((n) => Math.round(Number(n) * 10));
    const startX = x;
    const startY = y;
    if (op !== "V") x = values.at(op === "H" ? -1 : -2);
    if (op !== "H") y = values.at(-1);
    if (op === "L" && x === startX && y === startY) return "";
    if (op === "L" && x === startX) return "V" + coordinates([y]);
    if (op === "L" && y === startY) return "H" + coordinates([x]);
    const absolute = op + coordinates(values);
    if (op !== "C") return absolute;
    const relative = "c" + coordinates(values.map((v, i) => v - (i % 2 ? startY : startX)));
    return relative.length < absolute.length ? relative : absolute;
  });
}

function iconSource(name, player) {
  const file = path.join(kubaiDir, "svg-line", `${name}.svg`);
  const svg = JSDOM.fragment(fs.readFileSync(file, "utf8")).querySelector("svg");
  if (svg?.getAttribute("viewBox") !== "0 0 24 24") {
    throw new Error(`Unexpected Kubai Line grid: ${file}`);
  }
  const masks = new Map();
  let outline = "";
  let solid = "";
  for (const node of svg.querySelectorAll("path")) {
    if (node.closest("defs")) continue;
    const d = pathData(node);
    const mask = node.parentElement.getAttribute("mask");
    if (mask) {
      const definition = svg.querySelector(mask.slice(4, -1));
      const cutout = [...definition.querySelectorAll("path")].map((path) => {
        path.setAttribute("d", pathData(path));
        return path.outerHTML;
      }).join("");
      masks.set(cutout, (masks.get(cutout) ?? "") + d);
    } else if (node.getAttribute("fill") === "currentColor") {
      solid += d;
    } else if (node.getAttribute("stroke") === "currentColor") {
      outline += d;
    } else {
      throw new Error(`Unexpected Kubai Line paint: ${file}`);
    }
  }
  if (!outline && !solid) throw new Error(`Empty icon: ${name}`);
  if (player) {
    if (masks.size || solid) throw new Error(`Expected an outline for player icon: ${name}`);
    return JSON.stringify(`<path d="${outline}"></path>`);
  }
  const parts = [...masks].map(([cutout, d], i) => `masked(${i}, ${JSON.stringify(cutout)}, "${d}")`);
  if (outline) parts.push(`line("${outline}")`);
  if (solid) parts.push(`solid("${solid}")`);
  return parts.join(" + ");
}

const checkOnly = process.argv.includes("--check");

function providerColor(value) {
  if (!/^#[a-f\d]{6}([a-f\d]{2})?$/i.test(value)) throw new Error(`模型图标包含不支持的颜色 ${value}。`);
  return `Color(0x${value.length === 7 ? "FF" : ""}${value.slice(1)})`;
}

function providerPath(node) {
  const attr = (name) => node.getAttribute("android:" + name);
  const args = [`PathParser().parsePathString(${JSON.stringify(attr("pathData"))}).toNodes()`];
  const gradient = node.querySelector("gradient");
  if (gradient) {
    if (gradient.getAttribute("android:type") !== "linear") throw new Error("模型图标仅支持线性渐变。");
    const stops = [...gradient.querySelectorAll("item")].map(item =>
      `${item.getAttribute("android:offset")}f to ${providerColor(item.getAttribute("android:color"))}`
    );
    for (const point of ["start", "end"]) {
      const x = gradient.getAttribute(`android:${point}X`);
      const y = gradient.getAttribute(`android:${point}Y`);
      stops.push(`${point} = Offset(${x}f, ${y}f)`);
    }
    args.push(`fill = Brush.linearGradient(${stops.join(", ")})`);
  } else if (attr("fillColor")) {
    args.push(`fill = SolidColor(${providerColor(attr("fillColor"))})`);
  }
  if (attr("fillType") === "evenOdd") args.push("pathFillType = PathFillType.EvenOdd");
  if (attr("strokeColor")) {
    args.push(`stroke = SolidColor(${providerColor(attr("strokeColor"))})`, `strokeLineWidth = ${attr("strokeWidth")}f`);
    if (attr("strokeLineCap") === "round") args.push("strokeLineCap = StrokeCap.Round");
    if (attr("strokeLineJoin") === "round") args.push("strokeLineJoin = StrokeJoin.Round");
  }
  return `            .addPath(\n                ${args.join(",\n                ")}\n            )`;
}

function syncProviderIcons() {
  const drawable = path.join(rootDir, "apps/android/native/app/src/main/res/drawable");
  const { DOMParser } = new JSDOM().window;
  const parser = new DOMParser();
  const symbols = fs.globSync("provider_*.xml", { cwd: drawable }).sort().map(file => {
    const xml = fs.readFileSync(path.join(drawable, file), "utf8");
    const vector = parser.parseFromString(xml, "text/xml").documentElement;
    const paths = [...vector.children];
    if (vector.getAttribute("android:viewportWidth") !== "24" || vector.getAttribute("android:viewportHeight") !== "24" ||
        !paths.length || paths.some(node => node.tagName !== "path" || !node.getAttribute("android:pathData"))) {
      throw new Error(`请核对 ${file} 的图层和视口。`);
    }
    const name = file.slice("provider_".length, -4);
    const property = name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    return `    val ${property} by lazy {
        ImageVector.Builder("provider_${name}", 24.dp, 24.dp, 24f, 24f)
${paths.map(providerPath).join("\n")}
            .build()
    }`;
  });
  syncFile(path.join(rootDir, "packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/theme/ProviderIcons.generated.kt"),
    `package com.biliscript.mobile.theme

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

// @lobehub/icons-static-svg 1.107.0, MIT. See provider_icons_license.txt.
internal object ProviderIcons {
${symbols.join("\n\n")}
}
`);
}

async function syncMaterialSymbols() {
  const revision = "10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7";
  const { document, XMLSerializer } = new JSDOM().window;
  const notice = document.createComment(` Google Material Symbols ${revision}, Apache-2.0. Tint and mirroring adapted for BiliScript. `);
  const header = new XMLSerializer().serializeToString(notice);
  const main = path.join(rootDir, "apps/android/native/app/src/main");
  const drawable = path.join(main, "res/drawable");
  const names = new Set();
  for (const src of [path.join(main, "java"), path.join(rootDir, "packages/mobile-ui/src")]) {
    for (const file of fs.globSync("**/*.kt", { cwd: src })) {
      const source = fs.readFileSync(path.join(src, file), "utf8");
      for (const match of source.matchAll(/\bR\.drawable\.ms_(\w+)/g)) names.add(match[1]);
      for (const match of source.matchAll(/\bReaderIcons\.(\w+)/g)) {
        names.add(match[1].replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`));
      }
    }
  }
  for (const file of fs.globSync("ms_*.xml", { cwd: drawable })) {
    if (!names.has(file.slice(3, -4))) throw new Error(`Android 未引用 ${file}，请核对并移除多余的图标资源。`);
  }
  for (const name of names) {
    const file = path.join(drawable, `ms_${name}.xml`);
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8").startsWith(header)) continue;
    if (checkOnly) throw new Error(`Android 缺少当前版本的 ms_${name}.xml，请运行 pnpm icons:sync。`);
    const url = `https://raw.githubusercontent.com/google/material-design-icons/${revision}/symbols/android/${name}/materialsymbolsoutlined/${name}_24px.xml`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`无法下载 Material Symbol ${name} (HTTP ${response.status})，请核对图标名和网络。`);
    let xml = (await response.text()).replace(/\n    android:tint="\?attr\/colorControlNormal"/, "");
    if (["chevron_left", "chevron_right", "content_copy"].includes(name)) {
      xml = xml.replace(/\n    android:autoMirrored="true"/, "");
    }
    syncFile(file, `${header}\n${xml.trim()}\n`);
  }
  const parser = new document.defaultView.DOMParser();
  const vectors = [...names].sort().map((name) => {
    const xml = fs.readFileSync(path.join(drawable, `ms_${name}.xml`), "utf8");
    const vector = parser.parseFromString(xml, "text/xml").documentElement;
    const paths = vector.querySelectorAll("path");
    const data = paths[0]?.getAttribute("android:pathData");
    const size = Number(vector.getAttribute("android:viewportWidth"));
    const mirror = vector.getAttribute("android:autoMirrored") === "true";
    if (!data || paths.length !== 1 || ![24, 960].includes(size) ||
        Number(vector.getAttribute("android:viewportHeight")) !== size) {
      throw new Error(`请核对共享图标 ms_${name}.xml 的路径和视口。`);
    }
    const property = name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    return `    val ${property} by lazy { symbol("${name}", ${size}f, ${mirror}, "${data}") }`;
  });
  syncFile(path.join(rootDir, "packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/theme/ReaderIcons.generated.kt"),
    `package com.biliscript.mobile.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

// Google Material Symbols ${revision}, Apache-2.0
internal object ReaderIcons {
${vectors.join("\n")}

    private fun symbol(name: String, size: Float, mirror: Boolean, data: String) =
        ImageVector.Builder(name, 24.dp, 24.dp, size, size, autoMirror = mirror)
            .addPath(PathParser().parsePathString(data).toNodes(), fill = SolidColor(Color.Black))
            .build()
}
`);
}

function syncFile(file, expected) {
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") === expected) return;
  if (!checkOnly) {
    fs.writeFileSync(file, expected, "utf8");
    return;
  }
  throw new Error(`${path.relative(rootDir, file)} is out of sync. Run pnpm icons:sync.`);
}

const playerIcons = Object.entries(PLAYER_ICON_SOURCES).map(([key, name]) => `export const ${key} = ${iconSource(name, true)};`);
syncFile(path.join(uiDir, "player-icons.generated.ts"), `${playerIcons.join("\n")}

export const PLAYER_ICON_PATHS = { ${Object.keys(PLAYER_ICON_SOURCES).join(", ")} } as const;
`);

const workspaceSource = fs.readFileSync(path.join(rootDir, "apps/extension/src/workbench/workspace.ts"), "utf8");
const workspaceMatch = workspaceSource.match(/export const WORKSPACE_HTML = `([\s\S]*?)`;/);
if (!workspaceMatch) throw new Error("无法从 workspace.ts 提取 WORKSPACE_HTML。");
const workbench = JSDOM.fragment(workspaceMatch[1]);
const controlKeys = new Set(["chevronDown", ...Array.from(workbench.querySelectorAll("[data-icon]"), node => node.dataset.icon)]);
const playerControls = Object.keys(PLAYER_ICON_SOURCES).filter(key => controlKeys.has(key));
const controls = Array.from(controlKeys, key => {
  if (playerControls.includes(key)) return `  ${key}`;
  if (!Object.hasOwn(ICON_SOURCE_MAP, key)) throw new Error(`工作台引用了未注册的图标 ${key}。`);
  return `  ${key}: ${iconSource(ICON_SOURCE_MAP[key], false)}`;
}).join(",\n");

const controlHelpers = ["line", "masked", "solid"].filter(helper => controls.includes(`${helper}(`));
syncFile(path.join(uiDir, "control-icons.generated.ts"), `import { ${playerControls.join(", ")} } from "./player-icons.generated.js";
import { ${controlHelpers.join(", ")} } from "./icon-svg.js";

export const CONTROL_ICON_PATHS = {
${controls}
} as const;
`);

const uiIcons = Object.entries(ICON_SOURCE_MAP).map(([key, name]) => {
  const value = controlKeys.has(key) ? `CONTROL_ICON_PATHS.${key}` : iconSource(name, false);
  return `  ${key}: ${value}`;
});
syncFile(path.join(uiDir, "ui-icons.generated.ts"), `import { PLAYER_ICON_PATHS } from "./player-icons.generated.js";
import { CONTROL_ICON_PATHS } from "./control-icons.generated.js";
import { line, masked, solid } from "./icon-svg.js";

export const UI_ICON_PATHS = {
  ...PLAYER_ICON_PATHS,
${uiIcons.join(",\n")}
} as const;

export type UiIconName = keyof typeof UI_ICON_PATHS;
`);

for (const [source, target] of [
  ["LICENSE", "kubai-icons.LICENSE.txt"],
  ["THIRD-PARTY-NOTICES.txt", "kubai-icons.THIRD-PARTY-NOTICES.txt"]
]) {
  syncFile(
    path.join(rootDir, "apps", "extension", "public", "icons", target),
    fs.readFileSync(path.join(kubaiDir, source), "utf8").replace(/\r\n/g, "\n")
  );
}

function readSourceSiteIcons() {
  const { DOMParser } = new JSDOM().window;
  const parser = new DOMParser();
  const simpleIconsVersion = JSON.parse(fs.readFileSync(path.join(simpleIconsDir, "package.json"), "utf8")).version;
  const paths = [];
  const evenOddSites = [];
  for (const [site, source] of Object.entries(SOURCE_SITE_ICON_SOURCES)) {
    if (source.simpleIcon) {
      const file = path.join(simpleIconsDir, "icons", `${source.simpleIcon}.svg`);
      const svg = JSDOM.fragment(fs.readFileSync(file, "utf8")).querySelector("svg");
      const nodes = svg ? [...svg.querySelectorAll("path")] : [];
      const data = nodes[0]?.getAttribute("d");
      if (svg?.getAttribute("viewBox") !== "0 0 24 24" || nodes.length !== 1 || !data || svg.querySelector("[fill-rule]")) {
        throw new Error(`请核对 simple-icons/${source.simpleIcon}.svg 的视口、路径和填充规则。`);
      }
      paths.push([site, data]);
      continue;
    }
    const file = path.join(androidDrawableDir, `provider_${source.provider}.xml`);
    const vector = parser.parseFromString(fs.readFileSync(file, "utf8"), "text/xml").documentElement;
    const nodes = [...vector.children];
    const data = nodes[0]?.getAttribute("android:pathData");
    if (vector.getAttribute("android:viewportWidth") !== "24" || vector.getAttribute("android:viewportHeight") !== "24" ||
        nodes.length !== 1 || nodes[0]?.tagName !== "path" || !data) {
      throw new Error(`请核对 ${path.basename(file)} 的视口和单路径结构。`);
    }
    paths.push([site, data]);
    if (nodes[0].getAttribute("android:fillType") === "evenOdd") evenOddSites.push(site);
  }
  return { simpleIconsVersion, paths, evenOddSites };
}

function syncSourceSiteIcons() {
  const { simpleIconsVersion, paths, evenOddSites } = readSourceSiteIcons();
  syncFile(
    path.join(uiDir, "source-site-icons.generated.ts"),
    `export const SOURCE_SITE_ICON_PATHS = {\n${paths.map(([site, data]) => `  ${site}:\n    ${JSON.stringify(data)}`).join(",\n")}\n} as const;\n\nexport const SOURCE_SITE_EVEN_ODD_SITES: ReadonlySet<string> = new Set([\n${evenOddSites.map((site) => `  ${JSON.stringify(site)}`).join(",\n")}\n]);\n\nexport const DOMAIN_ICON_RULES: ReadonlyArray<readonly [string, keyof typeof SOURCE_SITE_ICON_PATHS]> = [\n${DOMAIN_ICON_RULES.map(([host, site]) => `  [${JSON.stringify(host)}, ${JSON.stringify(site)}]`).join(",\n")}\n];\n`
  );
  syncFile(
    path.join(rootDir, "vendor/notices/simple-icons.LICENSE.md"),
    fs.readFileSync(path.join(simpleIconsDir, "LICENSE.md"), "utf8").replace(/\r\n/g, "\n")
  );
  syncFile(
    path.join(rootDir, "packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/chat/SourceSiteIcons.generated.kt"),
    `package com.biliscript.mobile.chat

// simple-icons ${simpleIconsVersion} (CC0-1.0); bilibili, openai, anthropic from @lobehub/icons-static-svg 1.107.0 (MIT).
internal val sourceSiteDomains = mapOf(
${DOMAIN_ICON_RULES.map(([host, site]) => `    "${host}" to "${site}"`).join(",\n")}
)

internal val sourceSiteEvenOddSites = setOf(${evenOddSites.map((site) => `"${site}"`).join(", ")})

internal val sourceSitePaths = mapOf(
${paths.map(([site, data]) => `    "${site}" to "${data}"`).join(",\n")}
)
`
  );
}

syncSourceSiteIcons();
await syncMaterialSymbols();
syncProviderIcons();
console.log("UI icons are in sync.");
