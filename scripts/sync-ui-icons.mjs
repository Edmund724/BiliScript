import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOMAIN_ICON_RULES, SOURCE_SITE_ICON_PATHS } from "@biliscript/reader/ui/source-site-icons";
import { JSDOM } from "jsdom";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kubaiDir = path.join(rootDir, "node_modules", "kubai-icons-static");
const uiDir = path.join(rootDir, "packages", "reader", "src", "ui");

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
  newChat: "message-square-plus",
  history: "history",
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

function entries(sources) {
  return Object.entries(sources).map(([key, name]) => `  ${key}: ${iconSource(name, sources === PLAYER_ICON_SOURCES)}`).join(",\n");
}

const checkOnly = process.argv.includes("--check");
function syncFile(file, expected) {
  if (!checkOnly) {
    fs.writeFileSync(file, expected, "utf8");
    return;
  }
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") !== expected) {
    throw new Error(`${path.relative(rootDir, file)} is out of sync. Run pnpm icons:sync.`);
  }
}

syncFile(path.join(uiDir, "player-icons.generated.ts"), `export const PLAYER_ICON_PATHS = {
${entries(PLAYER_ICON_SOURCES)}
} as const;
`);

syncFile(path.join(uiDir, "ui-icons.generated.ts"), `import { PLAYER_ICON_PATHS } from "./player-icons.generated.js";
import { line, masked, solid } from "./icon-svg.js";

export const UI_ICON_PATHS = {
  ...PLAYER_ICON_PATHS,
${entries(ICON_SOURCE_MAP)}
} as const;

export type UiIconName = keyof typeof UI_ICON_PATHS;
`);

syncFile(
  path.join(rootDir, "apps", "extension", "public", "icons", "kubai-icons.LICENSE.txt"),
  fs.readFileSync(path.join(kubaiDir, "LICENSE"), "utf8").replace(/\r\n/g, "\n")
);
syncFile(
  path.join(rootDir, "apps/android/native/app/src/main/java/com/biliscript/android/ui/chat/SourceSiteIcons.generated.kt"),
  `package com.biliscript.android.ui.chat

internal val sourceSiteDomains = mapOf(
${DOMAIN_ICON_RULES.map(([host, site]) => `    "${host}" to "${site}"`).join(",\n")}
)

internal val sourceSitePaths = mapOf(
${Object.entries(SOURCE_SITE_ICON_PATHS).map(([site, data]) => `    "${site}" to "${data}"`).join(",\n")}
)
`
);
console.log("UI icons are in sync.");
