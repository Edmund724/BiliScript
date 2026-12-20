import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderUiIcon, UI_ICON_PATHS, UI_ICON_STROKE_WIDTH, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import { READING_HEADER_ICONS } from "@biliscript/reader/ui/reading-header-icons";
import {
  READING_CHECK_ICON,
  READING_CHEVRON_DOWN_ICON,
  READING_CLOSE_ICON,
  READING_DOWNLOAD_ICON,
  READING_NOTE_DOWNLOAD_ICON,
  READING_NOTE_OBSIDIAN_ICON,
  READING_PLAY_ICON,
  READING_RESET_ICON,
  READING_SHARE_ICON,
  READING_SPEAKER_ICON,
  READING_STOP_ICON
} from "@biliscript/reader/ui/reading-icons";

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.resolve(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("UI 统一图标注册表 (icon-registry)", () => {
  it("所有注册图标均通过 renderUiIcon 输出统一 24x24 网格与 1.75 线宽", () => {
    const names = Object.keys(UI_ICON_PATHS) as UiIconName[];
    expect(names.length).toBeGreaterThan(25);
    expect(UI_ICON_STROKE_WIDTH).toBe(1.75);

    for (const name of names) {
      const svg = renderUiIcon(name);
      expect(svg).toMatch(/^<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1\.75" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true">/);
      expect(svg).toMatch(/<\/svg>$/);
      expect(UI_ICON_PATHS[name].length).toBeGreaterThan(0);
    }
  });

  it("同页重复渲染图标时，每个蒙版引用都指向自身 SVG 内的唯一元素", () => {
    const container = document.createElement("div");
    const names = Object.keys(UI_ICON_PATHS) as UiIconName[];
    container.innerHTML = [...names, ...names].map((name) => renderUiIcon(name)).join("");
    const ids = Array.from(container.querySelectorAll("[id]"), (node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    const masked = Array.from(container.querySelectorAll<SVGElement>("[mask]"));
    expect(masked.every((node) => {
      const id = node.getAttribute("mask")?.match(/^url\(#(.+)\)$/)?.[1];
      return id && node.ownerSVGElement?.getElementById(id)?.localName === "mask";
    })).toBe(true);
  });

  it("reading-icons 与 reading-header-icons 均从统一图标注册表派生", () => {
    expect(READING_CHECK_ICON).toBe(renderUiIcon("check"));
    expect(READING_DOWNLOAD_ICON).toBe(renderUiIcon("download"));
    expect(READING_PLAY_ICON).toBe(renderUiIcon("play", { fill: "currentColor" }));
    expect(READING_SPEAKER_ICON).toBe(renderUiIcon("speaker"));
    expect(READING_STOP_ICON).toBe(renderUiIcon("stop"));
    expect(READING_RESET_ICON).toBe(renderUiIcon("reset"));
    expect(READING_SHARE_ICON).toBe(renderUiIcon("share"));
    expect(READING_CLOSE_ICON).toBe(renderUiIcon("close"));
    expect(READING_CHEVRON_DOWN_ICON).toBe(renderUiIcon("chevronDown"));
    expect(READING_NOTE_DOWNLOAD_ICON).toBe(renderUiIcon("fileDown"));
    expect(READING_NOTE_OBSIDIAN_ICON).toBe(renderUiIcon("bookMarked"));

    expect(READING_HEADER_ICONS.detach).toBe(renderUiIcon("externalLink"));
    expect(READING_HEADER_ICONS.redock).toBe(renderUiIcon("redock"));
    expect(READING_HEADER_ICONS.theme).toBe(renderUiIcon("sun"));
    expect(READING_HEADER_ICONS.themeDark).toBe(renderUiIcon("moon"));
    expect(READING_HEADER_ICONS.settings).toBe(renderUiIcon("settings"));
    expect(READING_HEADER_ICONS.close).toBe(renderUiIcon("close"));
    expect(READING_HEADER_ICONS.back).toBe(renderUiIcon("arrowLeft"));
  });

  it("UI / Reader / Chat / Live 模块除显式豁免外无散落手写 <svg>", () => {
    const root = process.cwd();
    const dirs = [
      "apps/extension/src/ui",
      "apps/extension/src/reader",
      "apps/extension/src/chat",
      "packages/reader/src/ui",
      "packages/reader/src/views",
      "packages/reader/src/chat",
      "apps/extension/src/live"
    ];
    const chatTemplate = "apps/extension/src/reader/chat/template.ts";
    const exemptMaxCounts = new Map<string, number>([
      ["packages/reader/src/ui/icon-svg.ts", 1],
      ["packages/reader/src/ui/source-site-icons.ts", 1],
      ["packages/reader/src/ui/icons.ts", 6],
      ["apps/extension/src/reader/chat/suggestions-slot.ts", 1],
      [chatTemplate, 1],
      ["packages/reader/src/views/chat-template.ts", 1],
      ["packages/reader/src/views/quote-share-export.ts", 6],
      ["packages/reader/src/ui/svg-render.ts", 2]
    ]);

    const violations: string[] = [];
    for (const relDir of dirs) {
      for (const file of collectTsFiles(path.resolve(root, relDir))) {
        const rel = file.slice(root.length + 1).replace(/\\/g, "/");
        const content = fs.readFileSync(file, "utf8");
        const iconSource = rel === chatTemplate
          ? content.replace(/<svg\b[^>]*\sclass="chat-dictation-wave"[^>]*>/, "")
          : content;
        const count = (iconSource.match(/<svg\b/g) || []).length;
        const allowed = exemptMaxCounts.get(rel) ?? 0;
        if (count > allowed) {
          violations.push(`${rel}: 发现 ${count} 处 <svg（允许上限 ${allowed}）`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
