import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  READER_PRESENTATION_FIELDS,
  READER_SYNCED_SETTING_KEYS,
  READER_APPLY_FIELDS,
  READER_CLOSE_ATTRS,
  READER_GUARD_CLEAR_ATTRS,
  READER_GUARD_FILTER,
  READER_SETTINGS_WATCH_KEYS,
  LOCAL_FLAG_ATTRIBUTES,
  READER_READY_ATTR,
  collectAttrsByTarget
} from "../../apps/extension/src/reader/presentation-fields.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { NORMAL_PAGE_URL, READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mockPlayerRects, mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";

vi.mock("../../apps/extension/src/subtitle/kick-subtitle-fetch.js", () => ({
  kickSubtitleFetch: async () => true
}));

const TARGETS = ["html", "body", "readingView"] as const;
const VALID_KINDS = new Set(["presentation", "enter-flag", "view-flag"]);

function attrToDatasetKey(attr: string) {
  return attr
    .slice("data-".length)
    .split("-")
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
}

type AttrFlag = "clearOnClose" | "clearOnGuard" | "watchedByGuard";
type AttrTarget = "html" | "body" | "readingView";

function deriveAttrs(flag: AttrFlag, target: AttrTarget) {
  return READER_PRESENTATION_FIELDS
    .filter((field) => field[flag] && field.targets[target])
    .filter((field) => target !== "readingView" || field.clearViewOnClose)
    .map((field) => field.targets[target] as string);
}

function allDeclaredAttrs() {
  return new Set(
    READER_PRESENTATION_FIELDS.flatMap((field) =>
      Object.values(field.targets).filter(Boolean)
    ) as string[]
  );
}

function targetNode(target: AttrTarget) {
  if (target === "html") return document.documentElement;
  if (target === "body") return document.body;
  return document.getElementById(ids.readingView) as HTMLElement;
}

let ids: typeof import("../../packages/reader/src/reader/state.js").ids;
let shell: typeof import("../../apps/extension/src/reader/index.js");
let presentation: typeof import("../../apps/extension/src/reader/presentation.js");
let state: TestState;

async function loadModules() {
  setLocationUrl(READER_MODE_URL);
  state = (await import("../../packages/reader/src/core/state.js")).state as TestState;
  shell = await import("../../apps/extension/src/reader/index.js");
  presentation = await import("../../apps/extension/src/reader/presentation.js");
  ids = (await import("../../packages/reader/src/reader/state.js")).ids;
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  await loadModules();
  mountReaderSkeleton(ids);
  mountPlayerChain();
  mockPlayerRects();
});

afterEach(async () => {
  try {
    shell.stopReadingViewSync();
  } catch {
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("A. 表结构不变量", () => {
  it("id 在表内唯一", () => {
    const idsInTable = READER_PRESENTATION_FIELDS.map((field) => field.id);
    expect(new Set(idsInTable).size).toBe(idsInTable.length);
  });

  it("每个字段 targets/datasetKeys 三键齐全，且 dataset 键与属性名派生一致", () => {
    for (const field of READER_PRESENTATION_FIELDS) {
      for (const target of TARGETS) {
        expect(field.targets, `${field.id}.targets`).toHaveProperty(target);
        expect(field.datasetKeys, `${field.id}.datasetKeys`).toHaveProperty(target);
        expect(Boolean(field.targets[target])).toBe(Boolean(field.datasetKeys[target]));
        if (field.targets[target]) {
          expect(
            field.datasetKeys[target],
            `${field.id}.datasetKeys.${target} 应为 ${field.targets[target]} 的 dataset 形式`
          ).toBe(attrToDatasetKey(field.targets[target]));
        }
      }
    }
  });

  it("kind 取值合法；每个字段均具备真实 DOM 落位目标；writtenByApply ⇔ readValue", () => {
    for (const field of READER_PRESENTATION_FIELDS) {
      expect(VALID_KINDS.has(field.kind), `${field.id}.kind=${field.kind}`).toBe(true);
      const hasAnyTarget = Object.values(field.targets).some(Boolean);
      expect(hasAnyTarget, `${field.id} 必须声明至少一个 DOM 落位目标`).toBe(true);
      if (field.writtenByApply) {
        expect(typeof field.readValue, `${field.id} 声明 apply 写入则必须有 readValue`).toBe("function");
      } else {
        expect(field.readValue, `${field.id} 不经 apply 写入则 readValue 应为 null`).toBe(null);
      }
    }
  });

  it("watchedByGuard/clearOnGuard/clearOnClose/clearViewOnClose 布尔标志齐全", () => {
    for (const field of READER_PRESENTATION_FIELDS) {
      for (const flag of ["watchedByGuard", "clearOnGuard", "clearOnClose", "clearViewOnClose"] as const) {
        expect(typeof field[flag], `${field.id}.${flag}`).toBe("boolean");
      }
      if (!field.targets.readingView) {
        expect(field.clearViewOnClose, `${field.id} 无 readingView 落位，clearViewOnClose 应为 false`).toBe(false);
      }
    }
  });

  it("ready 字段进主表：目标 readingView，声明 attr 名义与清理责任", () => {
    const readyField = READER_PRESENTATION_FIELDS.find((field) => field.id === "ready");
    expect(readyField).toBeDefined();
    expect(readyField?.kind).toBe("view-flag");
    expect(readyField?.targets).toEqual({
      html: null,
      body: null,
      readingView: "data-biliscript-reader-ready"
    });
    expect(readyField?.datasetKeys).toEqual({
      html: null,
      body: null,
      readingView: "biliscriptReaderReady"
    });
    expect(readyField?.storageKey).toBe(null);
    expect(readyField?.legacyStorageKey).toBe(null);
    expect(readyField?.watchedByGuard).toBe(false);
    expect(readyField?.clearOnGuard).toBe(false);
    expect(readyField?.clearOnClose).toBe(false);
    expect(readyField?.clearViewOnClose).toBe(false);
    expect(readyField?.writtenByApply).toBe(false);
    expect(readyField?.readValue).toBe(null);
  });
});

describe("B. 派生清单与表标志一致（真实差异显式化）", () => {
  it("ready 派生常量与主表一致，且从 LOCAL_FLAG_ATTRIBUTES 例外清单移除", () => {
    expect(READER_READY_ATTR).toBe("data-biliscript-reader-ready");
    expect(LOCAL_FLAG_ATTRIBUTES.has("data-biliscript-reader-ready")).toBe(false);
    expect(LOCAL_FLAG_ATTRIBUTES).toEqual(new Set([
      "data-biliscript-reader-hide-sending-bar",
      "data-biliscript-reader-restore"
    ]));
    expect(collectAttrsByTarget().readingView).toContain("data-biliscript-reader-ready");
  });
  it("三份派生清单与按标志手工推导一致（含顺序）", () => {
    for (const target of TARGETS) {
      expect(READER_CLOSE_ATTRS[target]).toEqual(deriveAttrs("clearOnClose", target));
      expect(READER_GUARD_CLEAR_ATTRS[target]).toEqual(deriveAttrs("clearOnGuard", target));
      expect(READER_GUARD_FILTER[target]).toEqual(deriveAttrs("watchedByGuard", target));
    }
  });

  it("守卫 filter 与守卫清理覆盖同一属性集（filter 存在的意义就是触发收敛清理）", () => {
    for (const target of ["html", "body"] as const) {
      expect([...READER_GUARD_FILTER[target]].sort()).toEqual([...READER_GUARD_CLEAR_ATTRS[target]].sort());
    }
  });

  it("修正锚点：close 与守卫清理清单已无 subtitle-visible / chapter-visibility（三开关退役删除）", () => {
    for (const target of ["html", "body"] as const) {
      expect(READER_CLOSE_ATTRS[target]).not.toContain("data-biliscript-reader-subtitle-visible");
      expect(READER_CLOSE_ATTRS[target]).not.toContain("data-biliscript-reader-chapter-visibility");
      expect(READER_GUARD_CLEAR_ATTRS[target]).not.toContain("data-biliscript-reader-subtitle-visible");
      expect(READER_GUARD_CLEAR_ATTRS[target]).not.toContain("data-biliscript-reader-chapter-visibility");
    }
  });

  it("超集锚点：守卫 body 清单与 html 清单对称，仅差 reading-active（body 独有）", () => {
    const bodyOnly = READER_GUARD_CLEAR_ATTRS.body.filter((attr) => !READER_GUARD_CLEAR_ATTRS.html.includes(attr));
    expect(bodyOnly).toEqual(["data-biliscript-reading-active"]);
    const htmlOnly = READER_GUARD_CLEAR_ATTRS.html.filter((attr) => !READER_GUARD_CLEAR_ATTRS.body.includes(attr));
    expect(htmlOnly).toEqual([]);
  });

  it("close 与守卫的真实差异：close 额外清视图内标志 follow，守卫永不触碰视图", () => {
    expect(READER_CLOSE_ATTRS.readingView).toEqual(["data-biliscript-reader-follow"]);
    expect(READER_GUARD_CLEAR_ATTRS.readingView).toEqual([]);
    expect(READER_GUARD_FILTER.readingView).toEqual([]);
    expect(READER_CLOSE_ATTRS.html).toEqual(READER_GUARD_CLEAR_ATTRS.html);
    expect(READER_CLOSE_ATTRS.body).toEqual(READER_GUARD_CLEAR_ATTRS.body);
  });

  it("监听键集合只含存活读写键（readerChapterVisible/Visibility 已随开关删除）", () => {
    expect(READER_SETTINGS_WATCH_KEYS).toContain("readerTheme");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("readerPalette");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("enablePlayerAiQuickAction");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("playerAiQuickPrompt");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("bilingualSubtitles");
    expect(READER_SETTINGS_WATCH_KEYS).toContain("secondarySubtitleLang");
    expect(READER_SETTINGS_WATCH_KEYS).not.toContain("readerChapterVisible");
    expect(READER_SETTINGS_WATCH_KEYS).not.toContain("readerChapterVisibility");
    expect(READER_SETTINGS_WATCH_KEYS).not.toContain("readerTranscriptVisible");
    expect(new Set(READER_SETTINGS_WATCH_KEYS).size).toBe(READER_SETTINGS_WATCH_KEYS.length);
  });
});

describe("B2. palette（色板）字段契约", () => {
  it("palette 字段：三处落位、storage 键与标志齐全，与 theme 同形", () => {
    const paletteField = READER_PRESENTATION_FIELDS.find((field) => field.id === "palette");
    expect(paletteField).toBeDefined();
    expect(paletteField?.kind).toBe("presentation");
    expect(paletteField?.targets).toEqual({
      html: "data-biliscript-reader-palette",
      body: "data-biliscript-reader-palette",
      readingView: "data-palette"
    });
    expect(paletteField?.datasetKeys).toEqual({
      html: "biliscriptReaderPalette",
      body: "biliscriptReaderPalette",
      readingView: "palette"
    });
    expect(paletteField?.storageKey).toBe("readerPalette");
    expect(paletteField?.legacyStorageKey).toBe(null);
    expect(paletteField?.watchedByGuard).toBe(true);
    expect(paletteField?.clearOnGuard).toBe(true);
    expect(paletteField?.clearOnClose).toBe(true);
    expect(paletteField?.clearViewOnClose).toBe(false);
    expect(paletteField?.writtenByApply).toBe(true);
  });

  it("readValue 读 state.reader.readingPalette；apply 子表含 palette", () => {
    const paletteField = READER_PRESENTATION_FIELDS.find((field) => field.id === "palette")!;
    state.reader.setPalette("editorial");
    expect(paletteField.readValue!(state.reader)).toBe("editorial");
    expect(READER_APPLY_FIELDS.map((field) => field.id)).toContain("palette");
  });
});

describe("C. storage 键 ↔ 字段与同步键对应", () => {
  it("全部 storageKey/legacyStorageKey 与 READER_SYNCED_SETTING_KEYS 落在 DEFAULT_SETTINGS 键面内", () => {
    const settingsKeys = new Set(Object.keys(DEFAULT_SETTINGS));
    for (const field of READER_PRESENTATION_FIELDS) {
      if (field.storageKey) {
        expect(settingsKeys.has(field.storageKey), `${field.id}.storageKey=${field.storageKey}`).toBe(true);
      }
      if (field.legacyStorageKey) {
        expect(settingsKeys.has(field.legacyStorageKey), `${field.id}.legacyStorageKey=${field.legacyStorageKey}`).toBe(true);
      }
    }
    for (const key of READER_SYNCED_SETTING_KEYS) {
      expect(settingsKeys.has(key), `READER_SYNCED_SETTING_KEYS: ${key}`).toBe(true);
    }
  });

  it("呈现字段 storageKey 与 READER_SYNCED_SETTING_KEYS 全局唯一且共同构成 READER_SETTINGS_WATCH_KEYS", () => {
    const fieldKeys = READER_PRESENTATION_FIELDS.flatMap((field) =>
      [field.storageKey, field.legacyStorageKey].filter((k): k is NonNullable<typeof k> => Boolean(k))
    );
    const allKeys = [...fieldKeys, ...READER_SYNCED_SETTING_KEYS];
    expect(new Set(allKeys).size).toBe(allKeys.length);
    expect([...READER_SETTINGS_WATCH_KEYS].sort()).toEqual([...allKeys].sort());
  });

  it("presentation 字段必有 storageKey；所有呈现字段必有 DOM 落位目标", () => {
    for (const field of READER_PRESENTATION_FIELDS) {
      if (field.kind === "presentation") {
        expect(field.storageKey, `${field.id} 排版字段应绑定 storage 键`).toBeTruthy();
      }
      expect(
        Object.values(field.targets).some(Boolean),
        `${field.id} 呈现字段应有落位目标`
      ).toBe(true);
    }
  });
});

describe("E. 行为：表声明的职责与 DOM 真实读写一致", () => {
  it("E1. apply 写全 writtenByApply 字段的三处目标，且不触碰其他字段", () => {
    state.reader.setTheme("dark");

    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reading-active", "1");
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    readingView.setAttribute("data-biliscript-reader-follow", "manual");

    presentation.applyReadingViewPresentation();

    for (const field of READER_APPLY_FIELDS) {
      const expected = field.readValue!(state.reader);
      for (const target of TARGETS) {
        expect(
          targetNode(target).getAttribute(field.targets[target]!)!,
          `${field.id} @ ${target}`
        ).toBe(expected);
      }
    }
    expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBe("1");
    expect(document.body.getAttribute("data-biliscript-reading-active")).toBe("1");
    expect(readingView.getAttribute("data-biliscript-reader-follow")).toBe("manual");
  });

  it("E2. closeReadingView 清全 clearOnClose 字段（theme + palette + 页面级标志）", async () => {
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");

    await shell.enterReaderMode();
    expect(document.documentElement.getAttribute("data-biliscript-reader-theme")).toBeTruthy();
    expect(document.body.getAttribute("data-biliscript-reading-active")).toBe("1");

    shell.closeReadingView();
    await new Promise((resolve) => setTimeout(resolve, 150));

    for (const target of TARGETS) {
      for (const attr of READER_CLOSE_ATTRS[target]) {
        expect(
          targetNode(target).getAttribute(attr),
          `close 后 ${target} 的 ${attr} 应被清除`
        ).toBe(null);
      }
    }
  });

  it("E3. 守卫收敛：body 全集属性在非阅读页被清，视图内 follow 不受守卫管辖", async () => {
    setLocationUrl(NORMAL_PAGE_URL);
    const pageState = await import("../../apps/extension/src/reader/page-state.js");
    pageState.bindNormalPageStateGuard();

    document.body.setAttribute("data-biliscript-reader-theme", "dark");
    document.documentElement.setAttribute("data-biliscript-reader-theme", "dark");

    await vi.waitFor(() => {
      expect(document.body.getAttribute("data-biliscript-reader-theme")).toBe(null);
      expect(document.documentElement.getAttribute("data-biliscript-reader-theme")).toBe(null);
    });

    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    readingView.setAttribute("data-biliscript-reader-follow", "manual");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readingView.getAttribute("data-biliscript-reader-follow")).toBe("manual");
  });
});
