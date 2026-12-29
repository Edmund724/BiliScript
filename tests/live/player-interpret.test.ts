// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  createInterpretSubtitleOverlay,
  resolveInterpretSubtitleLines,
  syncPlayerInterpretQuickActionState,
  type InterpretSubtitleMenuChoice,
  type InterpretSubtitleMenuDeps
} from "../../apps/extension/src/live/player-interpret.js";
import type {
  InterpretAvailability,
  InterpretSessionController,
  InterpretSessionState
} from "../../apps/extension/src/live/interpret-session-controller.js";
import type { LiveInterpretTargetLang } from "@biliscript/core/settings/interpret-subtitle-preferences";

let playerHost: HTMLElement;

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  playerHost = document.createElement("div");
  playerHost.className = "bpx-player-container";
  document.body.appendChild(playerHost);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("同声传译字幕分行", () => {
  it("自动模式按会话源语言与目标语言决定行数，拉丁目标始终双语", () => {
    expect(resolveInterpretSubtitleLines("en-US", "zh", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("zh-CN", "zh", "auto")).toEqual({
      showOriginal: false,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("en", "en", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("zh", "en", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("ja-JP", "en", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("ja", "zh", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("asr-ja", "zh", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("zh", "ja", "auto")).toEqual({
      showOriginal: false,
      showTranslation: true
    });

    ([
      ["ja", "ja"],
      ["ko", "ko"],
      ["ru", "ru"],
      ["el", "el"]
    ] as const).forEach(([sourceLan, target]) => {
      expect(resolveInterpretSubtitleLines(sourceLan, target, "auto")).toEqual({
        showOriginal: false,
        showTranslation: true
      });
    });

    expect(resolveInterpretSubtitleLines("en", "ru", "auto").showOriginal).toBe(true);
    expect(resolveInterpretSubtitleLines("ru", "el", "auto").showOriginal).toBe(true);
  });

  it("未知源语言稳定保留原文，不随单句文本波动", () => {
    expect(resolveInterpretSubtitleLines("", "zh", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines("asr-auto", "ja", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
    expect(resolveInterpretSubtitleLines(undefined, "ko", "auto")).toEqual({
      showOriginal: true,
      showTranslation: true
    });
  });

  it("仅译文始终一行，双语始终两行", () => {
    ([
      ["zh", "zh"],
      ["en", "en"]
    ] as const).forEach(([sourceLan, target]) => {
      expect(resolveInterpretSubtitleLines(sourceLan, target, "translation")).toEqual({
        showOriginal: false,
        showTranslation: true
      });
      expect(resolveInterpretSubtitleLines(sourceLan, target, "bilingual")).toEqual({
        showOriginal: true,
        showTranslation: true
      });
    });
  });
});

function createOverlay(
  displayMode: "auto" | "translation" | "bilingual" = "auto",
  targetLang: LiveInterpretTargetLang = "zh"
) {
  return createInterpretSubtitleOverlay({
    getPlayerHost: () => playerHost,
    getTargetLang: () => targetLang,
    getDisplayMode: () => displayMode
  });
}

describe("同声传译字幕浮层", () => {
  it("原文与译文快照即时覆盖，原文在上译文在下", () => {
    const overlay = createOverlay("bilingual");
    overlay.setSubtitle("Hello", "你");

    const root = overlay.getElement()!;
    const original = root.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation = root.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;
    expect(root.hidden).toBe(false);
    expect(playerHost.contains(root)).toBe(true);
    expect(original.textContent).toBe("Hello");
    expect(translation.textContent).toBe("你");
    expect(original.compareDocumentPosition(translation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    overlay.setSubtitle("Hello world", "你好，世界");
    expect(root.querySelectorAll(".biliscript-interpret-subtitle-original")).toHaveLength(1);
    expect(root.querySelectorAll(".biliscript-interpret-subtitle-translation")).toHaveLength(1);
    expect(original.textContent).toBe("Hello world");
    expect(translation.textContent).toBe("你好，世界");
    overlay.dispose();
  });

  it("不同显示模式下的显隐行为（仅译文 / 双语 / 自动）", () => {
    const overlayTranslationOnly = createOverlay("translation", "zh");
    overlayTranslationOnly.setSubtitle("Hello", "你好");
    const root1 = overlayTranslationOnly.getElement()!;
    const original1 = root1.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation1 = root1.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;
    expect(original1.hidden).toBe(true);
    expect(translation1.hidden).toBe(false);
    expect(translation1.textContent).toBe("你好");
    overlayTranslationOnly.dispose();

    const overlayBilingual = createOverlay("bilingual", "zh");
    overlayBilingual.setSubtitle("Hello", "你好");
    const root2 = overlayBilingual.getElement()!;
    const original2 = root2.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation2 = root2.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;
    expect(original2.hidden).toBe(false);
    expect(translation2.hidden).toBe(false);
    overlayBilingual.dispose();

    const overlayShortCircuitedAuto = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getTargetLang: () => "zh",
      getDisplayMode: () => "auto",
      getSessionKind: () => "asr",
      isTranslationSkipped: () => true
    });
    overlayShortCircuitedAuto.setSubtitle("这是一条中文语音转写原文。", "");
    const root3 = overlayShortCircuitedAuto.getElement()!;
    const original3 = root3.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation3 = root3.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;
    expect(root3.hidden).toBe(false);
    expect(original3.hidden).toBe(false);
    expect(original3.textContent).toBe("这是一条中文语音转写原文。");
    expect(original3.getAttribute("data-subtitle-role")).toBe("primary");
    expect(translation3.hidden).toBe(true);
    overlayShortCircuitedAuto.dispose();

    const overlayShortCircuitedTranslationMode = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getTargetLang: () => "zh",
      getDisplayMode: () => "translation",
      getSessionKind: () => "asr",
      isTranslationSkipped: () => true
    });
    overlayShortCircuitedTranslationMode.setSubtitle("仅译文设置下短路也只显示中文原文。", "");
    const root4 = overlayShortCircuitedTranslationMode.getElement()!;
    const original4 = root4.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    expect(root4.hidden).toBe(false);
    expect(original4.hidden).toBe(false);
    expect(original4.textContent).toBe("仅译文设置下短路也只显示中文原文。");
    overlayShortCircuitedTranslationMode.dispose();
  });

  it("clear 立即清空当前字幕浮层并隐藏", () => {
    const overlay = createOverlay("bilingual");
    overlay.setSubtitle("旧原文", "旧译文");
    const root = overlay.getElement()!;
    expect(root.hidden).toBe(false);

    overlay.clear();
    expect(root.hidden).toBe(true);
    expect(root.textContent).toBe("");

    overlay.setSubtitle("新原文", "新译文");
    expect(root.hidden).toBe(false);
    expect(root.textContent).toBe("新原文新译文");
    overlay.dispose();
  });

  it("clearForSeek 立即清空当前字幕浮层", () => {
    const overlay = createOverlay("bilingual");
    overlay.setSubtitle("seek 前原文", "seek 前译文");
    const root = overlay.getElement()!;

    overlay.clearForSeek();
    expect(root.hidden).toBe(true);

    overlay.setSubtitle("seek 后原文", "seek 后译文");
    expect(root.hidden).toBe(false);
    expect(root.textContent).toBe("seek 后原文seek 后译文");
    overlay.dispose();
  });

  it("轻量状态提示独立显示，支持自动定时隐藏", () => {
    vi.useFakeTimers();
    const overlay = createOverlay();
    overlay.showNotice("处理中...", 1000);

    let notice = playerHost.querySelector<HTMLElement>(".biliscript-interpret-notice");
    expect(notice?.textContent).toBe("处理中...");
    expect(notice?.getAttribute("role")).toBe("status");

    vi.advanceTimersByTime(1000);
    expect(playerHost.querySelector(".biliscript-interpret-notice")).toBeNull();

    overlay.showNotice("实时翻译已关闭", 0);
    notice = playerHost.querySelector<HTMLElement>(".biliscript-interpret-notice");
    expect(notice?.textContent).toBe("实时翻译已关闭");
    overlay.dispose();
    expect(playerHost.querySelector(".biliscript-interpret-notice")).toBeNull();
  });

  it("自动模式按会话源语言稳定原文显隐，日语假名/汉字交替及前缀增长不翻转", () => {
    const overlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getSourceLan: () => "ja-JP",
      getTargetLang: () => "zh",
      getDisplayMode: () => "auto"
    });
    const original = () => overlay.getElement()!.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation = () => overlay.getElement()!.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;

    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("こんにちは", "你好");
    expect(original().hidden).toBe(false);
    expect(translation().hidden).toBe(false);

    overlay.setSubtitleCue("cue-2");
    overlay.setSubtitle("日本語の字幕", "日语字幕");
    expect(original().hidden).toBe(false);
    expect(overlay.getElement()!.hidden).toBe(false);

    overlay.setSubtitleCue("cue-2");
    overlay.setSubtitle("日本語の字幕です", "日语字幕已完成");
    expect(original().hidden).toBe(false);
    expect(original().textContent).toBe("日本語の字幕です");
    overlay.dispose();

    const unknownSourceOverlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getSourceLan: () => "",
      getTargetLang: () => "zh",
      getDisplayMode: () => "auto"
    });
    unknownSourceOverlay.setSubtitleCue("cue-a");
    unknownSourceOverlay.setSubtitle("こんにちは", "你好");
    const unknownOriginal = unknownSourceOverlay
      .getElement()!
      .querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    expect(unknownOriginal.hidden).toBe(false);
    unknownSourceOverlay.setSubtitleCue("cue-b");
    unknownSourceOverlay.setSubtitle("日本語の字幕", "日语字幕");
    expect(unknownOriginal.hidden).toBe(false);
    unknownSourceOverlay.dispose();
  });

  it("淡入仅在 cue 边界重放，同 cue 文本更新与样式中枢同步不重启动画", () => {
    let fontScale = 100;
    const overlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getSourceLan: () => "en-US",
      getTargetLang: () => "zh",
      getDisplayMode: () => "bilingual",
      getFontScale: () => fontScale,
      getFadeTransition: () => true
    });
    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("Hello", "你好");
    const root = overlay.getElement()!;
    const original = root.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;
    const translation = root.querySelector<HTMLElement>(".biliscript-interpret-subtitle-translation")!;
    expect(root.classList.contains("is-fading-in")).toBe(true);

    let reflowReads = 0;
    Object.defineProperty(root, "offsetWidth", {
      configurable: true,
      get() {
        reflowReads += 1;
        return 320;
      }
    });

    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("Hello world", "你好，世界");
    expect(original.textContent).toBe("Hello world");
    expect(translation.textContent).toBe("你好，世界");
    expect(reflowReads).toBe(0);

    overlay.setSubtitleCue("cue-2");
    overlay.setSubtitle("Hello world", "你好，世界");
    expect(reflowReads).toBe(1);
    expect(root.classList.contains("is-fading-in")).toBe(true);

    fontScale = 120;
    overlay.syncAppearance();
    expect(reflowReads).toBe(1);
    expect(
      overlay.getContainerElement()!.style.getPropertyValue("--biliscript-interpret-font-scale")
    ).toBe("1.2");

    overlay.setSubtitleCue("cue-3");
    overlay.setSubtitle("Next line", "下一句");
    expect(reflowReads).toBe(2);
    overlay.dispose();
  });

  it("隐藏中的新 cue 在后续译文到达变为可见时淡入一次", () => {
    const overlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => playerHost,
      getSourceLan: () => "ja",
      getTargetLang: () => "zh",
      getDisplayMode: () => "translation",
      getFadeTransition: () => true
    });
    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("こんにちは", "");
    const root = overlay.getElement()!;
    expect(root.hidden).toBe(true);

    let reflowReads = 0;
    Object.defineProperty(root, "offsetWidth", {
      configurable: true,
      get() {
        reflowReads += 1;
        return 320;
      }
    });

    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("こんにちは", "你好");
    expect(root.hidden).toBe(false);
    expect(reflowReads).toBe(1);

    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("こんにちはです", "你好呀");
    expect(reflowReads).toBe(1);
    overlay.dispose();
  });

  it("displayMode 快捷切换与 syncAppearance 不消费或重放淡入", () => {
    const overlay = createOverlay("bilingual");
    overlay.setSubtitleCue("cue-1");
    overlay.setSubtitle("原文", "译文");
    const root = overlay.getElement()!;
    const original = root.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original")!;

    overlay.syncAppearance();
    expect(original.hidden).toBe(false);
    expect(root.classList.contains("is-fading-in")).toBe(false);
    overlay.dispose();
  });

  it("dispose 清理 DOM 节点与状态", () => {
    const overlay = createOverlay("bilingual");
    overlay.setSubtitle("原文", "译文");
    expect(playerHost.querySelector(".biliscript-interpret-subtitle-overlay")).not.toBeNull();

    overlay.dispose();
    expect(playerHost.querySelector(".biliscript-interpret-subtitle-overlay")).toBeNull();
    expect(overlay.getElement()).toBeNull();
  });
});

function createMenuDeps(overrides: {
  sessionState?: "idle" | "connecting" | "connected";
  targetLang?: string;
  displayMode?: string;
  sessionKind?: "idle" | "asr" | "native-pair" | "native-single" | "cc-translate";
  translationSkipped?: boolean;
  sourceLan?: string;
  asrTrackLabel?: string;
  youtubeOfficialAvailable?: boolean;
  youtubeOfficialKind?: "none" | "native" | "tlang";
  aiRefineMode?: "off" | "manual-refine" | "foreign-refine";
} = {}) {
  const choices: InterpretSubtitleMenuChoice[] = [];
  const prefs = {
    targetLang: overrides.targetLang ?? "zh",
    displayMode: overrides.displayMode ?? "translation",
    ...(overrides.sessionKind !== undefined ? { sessionKind: overrides.sessionKind } : {}),
    ...(overrides.translationSkipped !== undefined ? { translationSkipped: overrides.translationSkipped } : {}),
    ...(overrides.sourceLan !== undefined ? { sourceLan: overrides.sourceLan } : {}),
    ...(overrides.asrTrackLabel !== undefined ? { asrTrackLabel: overrides.asrTrackLabel } : {}),
    youtubeOfficialAvailable: overrides.youtubeOfficialAvailable ?? false,
    youtubeOfficialKind: overrides.youtubeOfficialKind ?? "none",
    aiRefineMode: overrides.aiRefineMode ?? "off"
  };
  const deps: InterpretSubtitleMenuDeps = {
    getSessionState: () => overrides.sessionState ?? "idle",
    getPreferences: async () => ({ ...prefs }),
    applyChoice: async (choice) => {
      choices.push(choice);
      if (choice.kind === "translation" || choice.kind === "bilingual") {
        prefs.targetLang = choice.targetLang;
        prefs.displayMode = choice.kind;
      } else if (choice.kind === "native-bilingual") {
        prefs.displayMode = "bilingual";
        prefs.aiRefineMode = "off";
      } else if (choice.kind === "ai-refine") {
        prefs.aiRefineMode = choice.refineMode;
      }
    }
  };
  return { deps, choices };
}

describe("player-interpret: 仿原生字幕菜单与控制栏联动", () => {
  async function openMenu(deps: InterpretSubtitleMenuDeps) {
    const { openInterpretSubtitleMenu } = await import("../../apps/extension/src/live/player-interpret.js");
    const anchor = document.createElement("div");
    document.body.appendChild(anchor);
    await openInterpretSubtitleMenu(anchor, deps);
    return document.getElementById("biliscript-interpret-menu") as HTMLElement;
  }

  it("会话关闭时渲染关闭高亮 + 14 个带 AI 徽标的语言行 + 双语开关", async () => {
    const { deps, choices } = createMenuDeps();
    const menu = await openMenu(deps);

    expect(menu.querySelector(".biliscript-interpret-menu-title")?.textContent).toBe("字幕");
    expect(menu.querySelector('[data-action="off"]')?.classList.contains("is-selected")).toBe(true);
    expect(menu.querySelectorAll(".biliscript-interpret-menu-langs [data-lang]")).toHaveLength(14);
    expect(menu.querySelectorAll(".biliscript-interpret-menu-ai")).toHaveLength(14);
    expect(menu.querySelector('[data-lang="zh"] .biliscript-interpret-menu-item-label')?.textContent).toBe("中文");
    expect(menu.querySelector(".biliscript-interpret-menu-grid")).toBeNull();
    expect(menu.querySelector(".biliscript-interpret-menu-switch")?.classList.contains("is-on")).toBe(false);

    (menu.querySelector('[data-lang="ko"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices).toEqual([{ kind: "translation", targetLang: "ko" }]);
    expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();
  });

  it("仅译文模式：当前目标语言行高亮，关闭行不高亮", async () => {
    const { deps } = createMenuDeps({ sessionState: "connected", targetLang: "ja", displayMode: "translation" });
    const menu = await openMenu(deps);

    expect(menu.querySelector('[data-action="off"]')?.classList.contains("is-selected")).toBe(false);
    expect(menu.querySelector('[data-lang="ja"]')?.classList.contains("is-selected")).toBe(true);
    expect(menu.querySelector('[data-lang="zh"]')?.classList.contains("is-selected")).toBe(false);
  });

  it("双语模式：开关打开并渲染主/副字幕双列，副字幕固定原文", async () => {
    const { deps, choices } = createMenuDeps({ sessionState: "connected", targetLang: "en", displayMode: "bilingual" });
    const menu = await openMenu(deps);

    expect(menu.querySelector(".biliscript-interpret-menu-langs")).toBeNull();
    expect(menu.querySelector(".biliscript-interpret-menu-switch")?.classList.contains("is-on")).toBe(true);
    const titles = Array.from(menu.querySelectorAll(".biliscript-interpret-menu-grid-title")).map(
      (el) => el.textContent
    );
    expect(titles).toEqual(["主字幕", "副字幕"]);
    expect(menu.querySelector(".biliscript-interpret-menu-grid-col:first-child .biliscript-interpret-menu-grid-list [data-lang]")).not.toBeNull();
    expect(menu.querySelector(".biliscript-interpret-menu-grid-col:last-child [data-lang]")).toBeNull();
    const original = menu.querySelector(".biliscript-interpret-menu-grid-col:last-child .biliscript-interpret-menu-item");
    expect(original?.textContent).toContain("原文");
    expect(original?.classList.contains("is-selected")).toBe(true);

    (menu.querySelector('.biliscript-interpret-menu-grid-col [data-lang="fr"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices).toEqual([{ kind: "bilingual", targetLang: "fr" }]);
  });

  it("YouTube 官方翻译可用时将「改用 AI 重新精翻」置于「双语字幕」开关正下方", async () => {
    const { deps, choices } = createMenuDeps({
      sessionState: "idle",
      targetLang: "zh",
      displayMode: "bilingual",
      youtubeOfficialAvailable: true,
      youtubeOfficialKind: "tlang",
      aiRefineMode: "off"
    });
    const menu = await openMenu(deps);

    const children = Array.from(menu.children);
    const langsIdx = children.findIndex((el) => el.classList.contains("biliscript-interpret-menu-langs"));
    const bilingualIdx = children.findIndex(
      (el) =>
        el.classList.contains("biliscript-interpret-menu-bilingual-row") &&
        !el.classList.contains("biliscript-interpret-menu-blur-row")
    );
    const refineIdx = children.findIndex((el) => el.classList.contains("biliscript-interpret-menu-refine-item"));

    expect(langsIdx).toBeGreaterThan(-1);
    expect(bilingualIdx).toBeGreaterThan(langsIdx);
    expect(refineIdx).toBe(bilingualIdx + 1);
    expect(children[refineIdx].textContent).toContain("改用 AI 重新精翻");

    (children[refineIdx] as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices).toEqual([{ kind: "ai-refine", refineMode: "manual-refine" }]);
  });

  it("自动模式按双语呈现；从双语关开关回落仅译文并保持当前语言", async () => {
    const { deps, choices } = createMenuDeps({ sessionState: "connected", targetLang: "zh", displayMode: "auto" });
    const menu = await openMenu(deps);

    expect(menu.querySelector(".biliscript-interpret-menu-switch")?.classList.contains("is-on")).toBe(true);
    expect(menu.querySelector(".biliscript-interpret-menu-grid")).not.toBeNull();

    (menu.querySelector(".biliscript-interpret-menu-switch") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(choices).toEqual([{ kind: "translation", targetLang: "zh" }]));
    const rerendered = document.getElementById("biliscript-interpret-menu") as HTMLElement;
    await vi.waitFor(() => expect(rerendered.querySelector(".biliscript-interpret-menu-langs")).not.toBeNull());
    expect(rerendered.querySelector(".biliscript-interpret-menu-switch")?.classList.contains("is-on")).toBe(false);
  });

  it("点击关闭行向宿主请求停止会话", async () => {
    const { deps, choices } = createMenuDeps({ sessionState: "connected", targetLang: "zh", displayMode: "translation" });
    const menu = await openMenu(deps);

    (menu.querySelector('[data-action="off"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices).toEqual([{ kind: "off" }]);
  });

  it("字幕转写完成后菜单保留可点选的转写源轨，切回单语原稿不再依赖双语开关", async () => {
    const { deps, choices } = createMenuDeps({
      sessionState: "idle",
      sourceLan: "asr-zh",
      targetLang: "zh",
      asrTrackLabel: "语音转写（中文）"
    });
    const menu = await openMenu(deps);

    const asrItem = menu.querySelector<HTMLButtonElement>('[data-action="asr-single"]');
    expect(asrItem?.textContent).toBe("语音转写（中文）");
    expect(asrItem?.classList.contains("is-selected")).toBe(false);
    expect(menu.querySelector('[data-lang="zh"]')).toBeNull();
    expect(menu.querySelector('[data-action="off"]')?.classList.contains("is-selected")).toBe(true);

    asrItem!.click();
    await Promise.resolve();
    expect(choices).toEqual([{ kind: "asr-single" }]);

    const { deps: translationDeps, choices: translationChoices } = createMenuDeps({
      sessionState: "connected",
      sessionKind: "asr",
      sourceLan: "asr-zh",
      targetLang: "en",
      displayMode: "translation",
      asrTrackLabel: "语音转写（中文）"
    });
    const translationMenu = await openMenu(translationDeps);
    const switchItem = translationMenu.querySelector<HTMLButtonElement>('[data-action="asr-single"]');
    expect(switchItem?.classList.contains("is-selected")).toBe(false);
    switchItem!.click();
    await Promise.resolve();
    expect(translationChoices).toEqual([{ kind: "asr-single" }]);
  });

  it("同语种短路态下菜单过滤源语种「中文」、保持双语开关关闭，点选外语或开双语即切换跨语种翻译", async () => {
    const { deps, choices } = createMenuDeps({
      sessionState: "connected",
      sessionKind: "asr",
      sourceLan: "asr-zh",
      targetLang: "zh",
      displayMode: "auto",
      translationSkipped: true,
      asrTrackLabel: "语音转写（中文）"
    });
    const menu = await openMenu(deps);

    expect(menu.querySelector('[data-lang="zh"]')).toBeNull();
    expect(menu.querySelector('[data-lang="en"]')).not.toBeNull();
    expect(menu.querySelector('[data-lang="en"]')?.classList.contains("is-selected")).toBe(false);
    expect(menu.querySelector('[data-action="asr-single"]')?.classList.contains("is-selected")).toBe(true);
    expect(menu.querySelector(".biliscript-interpret-menu-switch")?.classList.contains("is-on")).toBe(false);

    (menu.querySelector('[data-lang="en"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices[0]).toEqual({ kind: "translation", targetLang: "en" });

    const { deps: deps2, choices: choices2 } = createMenuDeps({
      sessionState: "connected",
      sessionKind: "asr",
      sourceLan: "asr-zh",
      targetLang: "zh",
      displayMode: "auto",
      translationSkipped: true
    });
    const menu2 = await openMenu(deps2);
    (menu2.querySelector(".biliscript-interpret-menu-switch") as HTMLButtonElement).click();
    await Promise.resolve();
    expect(choices2[0]).toEqual({ kind: "bilingual", targetLang: "en" });
  });

  it("外部指针与 Escape 关闭菜单", async () => {
    const { deps } = createMenuDeps();
    await openMenu(deps);

    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();

    const menu = await openMenu(deps);
    expect(menu).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();
  });

  it("双语态右列原文为静态非交互节点，Escape 复位 aria-expanded 并回焦触发按钮", async () => {
    const anchor = document.createElement("div");
    const trigger = document.createElement("button");
    trigger.id = "biliscript-player-interpret-quick-action";
    trigger.setAttribute("aria-expanded", "false");
    anchor.appendChild(trigger);
    document.body.appendChild(anchor);

    const { openInterpretSubtitleMenu } = await import("../../apps/extension/src/live/player-interpret.js");
    const { deps } = createMenuDeps({ sessionState: "connected", targetLang: "zh", displayMode: "bilingual" });
    await openInterpretSubtitleMenu(anchor, deps);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const original = anchor.querySelector(".biliscript-interpret-menu-grid-col:last-child .biliscript-interpret-menu-item");
    expect(original?.tagName).toBe("DIV");
    expect(original?.classList.contains("is-static")).toBe(true);
    expect(original?.getAttribute("aria-current")).toBe("true");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("菜单内点击不触发外部关闭", async () => {
    const { deps } = createMenuDeps();
    const menu = await openMenu(deps);

    menu.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();
  });

  it("控制栏同传按钮同步显隐、连接状态与配置不可用原因", () => {
    const wrap = document.createElement("div");
    wrap.id = "biliscript-player-interpret-quick-action-wrap";
    const button = document.createElement("button");
    button.id = "biliscript-player-interpret-quick-action";
    wrap.appendChild(button);
    document.body.appendChild(wrap);
    let interpretState: InterpretSessionState = "idle";
    let availability: InterpretAvailability = { ok: false, error: "未配置 MOSS-LIVE 密钥" };
    const controller: InterpretSessionController = {
      getState: () => interpretState,
      getSnapshot: () => ({
        state: interpretState,
        sessionKind: interpretState === "idle" ? "idle" : "cc-translate",
        availability,
        aiRefineMode: "off",
        generation: 0,
        sourceLan: "",
        targetLang: "zh",
        displayMode: "bilingual",
        nativePairAvailable: false,
        foreignRefineAvailable: false,
        hasNativeTracks: false,
        activeNativePrimaryId: "",
        activeNativeSecondaryId: "",
        nativeTracks: [],
        versions: { acquisitionVersion: 0, processingVersion: 0 }
      }),
      applyMode: async () => true,
      refreshAvailability: async () => availability,
      flush: async () => {},
      dispose: () => {},
      start: async () => true,
      stop: async () => {}
    };

    syncPlayerInterpretQuickActionState(controller, false);
    expect(wrap.hidden).toBe(true);
    expect(button.hidden).toBe(true);

    syncPlayerInterpretQuickActionState(controller, true);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-description")).toBe("未配置 MOSS-LIVE 密钥");
    expect(button.title).toBe("未配置 MOSS-LIVE 密钥");
    expect(button.getAttribute("aria-label")).toBe("字幕");

    availability = { ok: true };
    interpretState = "idle";
    syncPlayerInterpretQuickActionState(controller, true);
    expect(button.title).toBe("字幕");
    expect(button.getAttribute("aria-label")).toBe("字幕");

    interpretState = "connecting";
    syncPlayerInterpretQuickActionState(controller, true);
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.classList.contains("is-connecting")).toBe(true);

    interpretState = "connected";
    syncPlayerInterpretQuickActionState(controller, true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("关闭字幕");
    expect(button.classList.contains("is-active")).toBe(true);
  });

  it("控制栏同传按钮跟随真实 CC 字幕状态且 togglePlayerInterpretMenu 可开关菜单", async () => {
    const interpret = await import("../../apps/extension/src/live/player-interpret.js");
    const { state } = await import("@biliscript/reader/state/page-state");
    const { notifyReaderPresenter } = await import("../../apps/extension/src/reader/event-bus.js");
    const wrap = document.createElement("div");
    wrap.id = "biliscript-player-interpret-quick-action-wrap";
    const button = document.createElement("button");
    button.id = "biliscript-player-interpret-quick-action";
    wrap.appendChild(button);
    document.body.appendChild(wrap);

    state.clip.setSubtitleFetchState("loading");
    interpret.syncPlayerInterpretQuickAction();
    expect(button.hidden).toBe(true);

    state.clip.setSubtitleFetchState("empty");
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(wrap.hidden).toBe(false);

    await interpret.togglePlayerInterpretMenu(wrap);
    expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();

    state.clip.setSubtitles([{ id: "cc-1", lan: "zh-CN", subtitleUrl: "https://example.com/cc.json" }]);
    state.clip.setSubtitleFetchState("ready");
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(wrap.hidden).toBe(false);
    expect(button.textContent).toBe("字幕");
    expect(button.getAttribute("aria-label")).toBe("字幕");
    expect(playerHost.hasAttribute("data-biliscript-subtitle-takeover")).toBe(false);
    interpret.closeInterpretSubtitleMenu();

    state.clip.setSubtitles([{ id: "asr-1", lan: "asr-zh", subtitleUrl: "" }]);
    notifyReaderPresenter({ kind: "subtitle-ready" });
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe("字幕");

    window.dispatchEvent(new Event("pagehide"));
  });

  it("主面板支持原生单轨点选、双语开关始终固定在底部、字幕设置原地切换返回", async () => {
    const choices: InterpretSubtitleMenuChoice[] = [];
    let stateVal: "idle" | "connected" = "idle";
    let sessionKind: "idle" | "native-single" | "native-pair" | "cc-translate" = "idle";
    let displayMode = "translation";
    let activeNativePrimaryId = "";
    const deps: InterpretSubtitleMenuDeps = {
      getSessionState: () => stateVal,
      getPreferences: async () => ({
        targetLang: "zh",
        displayMode,
        sessionKind,
        activeNativePrimaryId,
        nativeTracks: [
          { id: "cc-zh", lan: "zh-CN", label: "中文（简体）", isAuto: false },
          { id: "cc-en", lan: "en-US", label: "English", isAuto: false }
        ]
      }),
      applyChoice: async (choice) => {
        choices.push(choice);
        if (choice.kind === "native-single") {
          stateVal = "connected";
          sessionKind = "native-single";
          activeNativePrimaryId = choice.trackId;
        } else if (choice.kind === "bilingual") {
          stateVal = "connected";
          sessionKind = "cc-translate";
          displayMode = "bilingual";
        }
      }
    };

    const menu = await openMenu(deps);
    const nativeBtn = menu.querySelector<HTMLButtonElement>('[data-native-track-id="cc-zh"]')!;
    expect(nativeBtn).not.toBeNull();
    expect(nativeBtn.querySelector(".biliscript-interpret-menu-ai")).toBeNull();
    nativeBtn.click();
    await vi.waitFor(() => expect(choices).toEqual([{ kind: "native-single", trackId: "cc-zh" }]));

    (menu.querySelector(".biliscript-interpret-menu-switch") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(menu.querySelector(".biliscript-interpret-menu-grid")).not.toBeNull());

    const children = Array.from(menu.children);
    const gridIdx = children.findIndex((el) => el.classList.contains("biliscript-interpret-menu-grid"));
    const switchIdx = children.findIndex((el) =>
      el.classList.contains("biliscript-interpret-menu-bilingual-row")
    );
    const settingsEntryIdx = children.findIndex((el) =>
      el.classList.contains("biliscript-interpret-menu-settings-entry")
    );
    expect(gridIdx).toBeGreaterThan(-1);
    expect(switchIdx).toBeGreaterThan(gridIdx);
    expect(settingsEntryIdx).toBeGreaterThan(switchIdx);

    (menu.querySelector('[data-action="open-settings"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(menu.classList.contains("is-settings-view")).toBe(true));
    expect(menu.querySelector('[data-setting-dropdown="font-scale"]')).not.toBeNull();
    expect(menu.querySelector('[data-setting-dropdown="text-color"]')).not.toBeNull();
    expect(menu.querySelector('[data-setting-dropdown="stroke-style"]')).not.toBeNull();
    expect(menu.querySelector('[data-setting-dropdown="position-preset"]')).not.toBeNull();
    expect(menu.querySelector('[data-action="set-bg-opacity"]')).not.toBeNull();
    expect(menu.querySelector('[data-action="reset-style"]')).not.toBeNull();

    (menu.querySelector('[data-action="back-main"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(menu.classList.contains("is-settings-view")).toBe(false));
    expect(menu.querySelector('[data-action="off"]')).not.toBeNull();
  });

  it("字幕浮窗默认在按钮正上方居中，接近播放器右缘或切到设置视图变宽时自动向内修正防裁切", async () => {
    const { openInterpretSubtitleMenu, closeInterpretSubtitleMenu } = await import(
      "../../apps/extension/src/live/player-interpret.js"
    );
    const player = document.createElement("div");
    player.className = "bpx-player-container";
    const anchor = document.createElement("div");
    player.appendChild(anchor);
    document.body.appendChild(player);

    const makeRect = (left: number, width: number): DOMRect =>
      ({
        left,
        top: 0,
        right: left + width,
        bottom: 30,
        width,
        height: 30,
        x: left,
        y: 0,
        toJSON: () => ({})
      }) as DOMRect;

    let anchorLeft = 700;
    let menuWidth = 224;
    vi.spyOn(player, "getBoundingClientRect").mockImplementation(() => makeRect(0, 900));
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(() => makeRect(anchorLeft, 40));

    const { deps } = createMenuDeps();
    await openInterpretSubtitleMenu(anchor, deps);
    const menu = document.getElementById("biliscript-interpret-menu") as HTMLElement;
    vi.spyOn(menu, "getBoundingClientRect").mockImplementation(() => makeRect(0, menuWidth));

    window.dispatchEvent(new Event("resize"));
    expect(menu.style.getPropertyValue("--biliscript-interpret-menu-shift-x")).toBe("");

    anchorLeft = 820;
    window.dispatchEvent(new Event("resize"));
    expect(menu.style.getPropertyValue("--biliscript-interpret-menu-shift-x")).toBe("-60px");

    menuWidth = 272;
    (menu.querySelector('[data-action="open-settings"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(menu.classList.contains("is-settings-view")).toBe(true));
    expect(menu.style.getPropertyValue("--biliscript-interpret-menu-shift-x")).toBe("-84px");

    closeInterpretSubtitleMenu();
  });

  it("原生视频 PiP 协调器薄接线：开启原生双语进画中画挂载轨道，关闭会话后停用并还原宿主轨", async () => {
    const originalVttCue = (globalThis as Record<string, unknown>).VTTCue;
    class SmokeVTTCue {
      startTime: number;
      endTime: number;
      text: string;
      constructor(startTime: number, endTime: number, text: string) {
        this.startTime = startTime;
        this.endTime = endTime;
        this.text = text;
      }
    }
    (globalThis as Record<string, unknown>).VTTCue = SmokeVTTCue;

    const createTrack = (label: string, initialMode: TextTrackMode) => {
      const cues: SmokeVTTCue[] = [];
      const track = {
        kind: "subtitles" as TextTrackKind,
        label,
        language: "",
        mode: initialMode,
        get cues() {
          return track.mode === "disabled" ? null : cues;
        },
        addCue(cue: SmokeVTTCue) {
          cues.push(cue);
        },
        removeCue(cue: SmokeVTTCue) {
          const idx = cues.indexOf(cue);
          if (idx !== -1) cues.splice(idx, 1);
        },
        snapshot: () => cues.slice()
      };
      return track;
    };

    const hostTrack = createTrack("Native CC", "showing");
    const tracks = [hostTrack];
    const video = document.createElement("video");
    Object.defineProperty(video, "textTracks", { value: tracks, configurable: true });
    Object.defineProperty(video, "addTextTrack", {
      value: (_kind: TextTrackKind, label = "") => {
        const created = createTrack(label, "hidden");
        tracks.push(created);
        return created;
      },
      configurable: true
    });
    Object.defineProperty(video, "getBoundingClientRect", {
      value: () => ({ width: 800, height: 450, top: 0, left: 0, right: 800, bottom: 450 })
    });
    const videoWrap = document.createElement("div");
    videoWrap.className = "bpx-player-video-wrap";
    videoWrap.appendChild(video);
    playerHost.appendChild(videoWrap);

    Object.defineProperty(document, "pictureInPictureEnabled", { value: true, configurable: true });
    Object.defineProperty(document, "pictureInPictureElement", { value: null, configurable: true });

    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { acceptSubtitle, acceptSecondarySubtitle } = await import(
      "../../apps/extension/src/subtitle/commit.js"
    );
    const { applyInterpretMenuChoice, disposePlayerInterpret } = await import(
      "../../apps/extension/src/live/player-interpret.js"
    );

    try {
      state.setSettings({
        ...DEFAULT_SETTINGS,
        liveInterpretDisplayMode: "bilingual",
        bilingualDisplayOrder: "original-first",
        secondarySubtitleLang: "zh-CN"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1pipSmoke");
      clipState.setCid("101");
      clipState.setSubtitles([
        {
          id: "en",
          lan: "en-US",
          lanDoc: "English",
          subtitleUrl: "https://sub.test/en.json",
          source: "player"
        },
        {
          id: "zh",
          lan: "zh-CN",
          lanDoc: "中文",
          subtitleUrl: "https://sub.test/zh.json",
          source: "player"
        }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 4, content: "Welcome to BiliScript" }],
        selectedSubtitleId: "en",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });
      await acceptSecondarySubtitle({
        body: [{ from: 0, to: 4, content: "欢迎使用 BiliScript" }],
        subtitleId: "zh",
        subtitleUrl: "https://sub.test/zh.json"
      });

      await applyInterpretMenuChoice({
        kind: "native-bilingual",
        primaryTrackId: "en",
        secondaryTrackId: "zh"
      });

      Object.defineProperty(document, "pictureInPictureElement", {
        value: video,
        configurable: true
      });
      video.dispatchEvent(new Event("enterpictureinpicture"));

      expect(tracks).toHaveLength(2);
      expect(hostTrack.mode).toBe("hidden");
      expect(tracks[1]!.mode).toBe("showing");
      expect(tracks[1]!.snapshot().map((c) => c.text)).toEqual([
        "Welcome to BiliScript\n欢迎使用 BiliScript"
      ]);

      await applyInterpretMenuChoice({ kind: "off" });
      expect(tracks[1]!.mode).toBe("disabled");
      expect(tracks[1]!.snapshot()).toHaveLength(0);
      expect(hostTrack.mode).toBe("showing");
    } finally {
      disposePlayerInterpret();
      Object.defineProperty(document, "pictureInPictureElement", {
        value: null,
        configurable: true
      });
      if (originalVttCue === undefined) {
        delete (globalThis as Record<string, unknown>).VTTCue;
      } else {
        (globalThis as Record<string, unknown>).VTTCue = originalVttCue;
      }
    }
  });

  it("播放器控制栏挂载判据不耦合文摘面板 bilingualSubtitles 开关，仅依据播放器自身显示模式或活跃态同步", async () => {
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { shouldSyncPlayerInterpretOnMount } = await import(
      "../../apps/extension/src/ui/player-control-bar.js"
    );

    const button = document.createElement("button");
    clipState.setSubtitleFetchState("ready");

    state.setSettings({
      ...DEFAULT_SETTINGS,
      bilingualSubtitles: true,
      liveInterpretDisplayMode: "auto"
    });
    expect(shouldSyncPlayerInterpretOnMount(button)).toBe(false);

    state.setSettings({
      ...DEFAULT_SETTINGS,
      bilingualSubtitles: false,
      liveInterpretDisplayMode: "bilingual"
    });
    expect(shouldSyncPlayerInterpretOnMount(button)).toBe(true);
  });

  it("字幕菜单打开期间弹出宿主页轻 DOM 确认框时，Escape 仅取消确认框而不被菜单捕获吞掉", async () => {
    const { confirmDialog, isConfirmDialogOpen } = await import(
      "@biliscript/reader/ui/confirm-dialog"
    );
    const { closeInterpretSubtitleMenu } = await import("../../apps/extension/src/live/player-interpret.js");

    const { deps } = createMenuDeps();
    await openMenu(deps);

    const pending = confirmDialog({
      title: "确认使用硅基流动按量计费转写",
      message: "测试按量计费确认",
      confirmText: "确认继续转写",
      cancelText: "取消",
      danger: true,
      allowHostPortal: true
    });

    await vi.waitFor(() => {
      expect(document.getElementById("biliscript-host-confirm-portal")).not.toBeNull();
    });
    expect(isConfirmDialogOpen()).toBe(true);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    expect(await pending).toBe(false);
    expect(isConfirmDialogOpen()).toBe(false);
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();

    closeInterpretSubtitleMenu();
  });

  it("自定义 AI 翻译源下切换主对话 activeAiProviderId 不重启实时字幕，变更 aiProviders 才触发重启", async () => {
    const storageListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
    > = [];
    let resolveTranslateCount = 0;

    const chromeStub = globalThis.chrome as unknown as {
      runtime: { sendMessage: ReturnType<typeof vi.fn> };
      storage: {
        onChanged: {
          addListener: ReturnType<typeof vi.fn>;
          removeListener: ReturnType<typeof vi.fn>;
        };
      };
    };
    chromeStub.storage.onChanged.addListener = vi.fn((fn) => {
      storageListeners.push(fn);
    });
    chromeStub.storage.onChanged.removeListener = vi.fn((fn) => {
      const idx = storageListeners.indexOf(fn);
      if (idx >= 0) storageListeners.splice(idx, 1);
    });
    chromeStub.runtime.sendMessage = vi.fn(
      (message: { type?: string }, callback?: (resp: unknown) => void) => {
        const respond = (resp: unknown) => {
          callback?.(resp);
          return Promise.resolve(resp);
        };
        if (message?.type === "resolve-subtitle-translate-provider") {
          resolveTranslateCount += 1;
          return respond({
            ok: true,
            provider: {
              id: "ai_custom_translate",
              presetId: "custom",
              name: "Custom Translate AI",
              baseUrl: "https://translate-ai.example.com/v1",
              model: "gpt-4o-mini",
              enabled: true
            },
            apiKey: "sk-translate"
          });
        }
        if (message?.type === "check-provider-origin") {
          return respond({ ok: true, granted: true, status: "granted" });
        }
        if (message?.type === "subtitle-cache") {
          return respond({ handled: false });
        }
        if (message?.type === "get-settings") {
          return respond({
            ok: true,
            settings: { subtitleTranslateProviderId: "ai_custom_translate" }
          });
        }
        return respond({ ok: true });
      }
    );

    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 1, writable: true, configurable: true });
    Object.defineProperty(video, "getBoundingClientRect", {
      value: () => ({ width: 800, height: 450, top: 0, left: 0, right: 800, bottom: 450 })
    });
    const videoWrap = document.createElement("div");
    videoWrap.className = "bpx-player-video-wrap";
    videoWrap.appendChild(video);
    playerHost.appendChild(videoWrap);

    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { acceptSubtitle } = await import("../../apps/extension/src/subtitle/commit.js");
    const { applyInterpretMenuChoice, disposePlayerInterpret, getInterpretSessionState } =
      await import("../../apps/extension/src/live/player-interpret.js");

    const emitSyncChange = (changes: Record<string, chrome.storage.StorageChange>): void => {
      storageListeners.slice().forEach((listener) => listener(changes, "sync"));
    };

    try {
      state.setSettings({
        ...DEFAULT_SETTINGS,
        subtitleTranslateProviderId: "ai_custom_translate",
        activeAiProviderId: "ai_chat_1",
        liveInterpretDisplayMode: "bilingual",
        liveInterpretTargetLang: "zh"
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1customAiNoRestart");
      clipState.setCid("202");
      clipState.setSubtitles([
        {
          id: "en-1",
          lan: "en-US",
          lanDoc: "English",
          subtitleUrl: "https://sub.test/en.json",
          source: "player"
        }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 5, content: "Hello world" }],
        selectedSubtitleId: "en-1",
        selectedSubtitleUrl: "https://sub.test/en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      await applyInterpretMenuChoice({ kind: "bilingual", targetLang: "zh" });
      await vi.waitFor(() => {
        expect(getInterpretSessionState()).toBe("connected");
        expect(playerHost.hasAttribute("data-biliscript-subtitle-takeover")).toBe(true);
      });
      const afterStartResolveCount = resolveTranslateCount;
      const removeAttrSpy = vi.spyOn(playerHost, "removeAttribute");

      emitSyncChange({
        activeAiProviderId: { oldValue: "ai_chat_1", newValue: "ai_chat_2" }
      });
      await vi.waitFor(() => {
        expect(resolveTranslateCount).toBe(afterStartResolveCount + 1);
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(state.settings.activeAiProviderId).toBe("ai_chat_2");
      expect(getInterpretSessionState()).toBe("connected");
      expect(removeAttrSpy).not.toHaveBeenCalledWith("data-biliscript-subtitle-takeover");
      expect(resolveTranslateCount).toBe(afterStartResolveCount + 1);

      emitSyncChange({
        aiProviders: {
          oldValue: [],
          newValue: [{ id: "ai_custom_translate", model: "gpt-4.1-mini" }]
        }
      });

      await vi.waitFor(() => {
        expect(removeAttrSpy).toHaveBeenCalledWith("data-biliscript-subtitle-takeover");
        expect(resolveTranslateCount).toBeGreaterThanOrEqual(afterStartResolveCount + 3);
        expect(getInterpretSessionState()).toBe("connected");
      });
    } finally {
      disposePlayerInterpret();
    }
  });

  it("togglePlayerSubtitleFromShortcut 在 B 站与 YouTube 视频页一键开关增强字幕，关闭增强字幕设置时给提示", async () => {
    const video = document.createElement("video");
    Object.defineProperty(video, "currentTime", { value: 1, writable: true, configurable: true });
    Object.defineProperty(video, "getBoundingClientRect", {
      value: () => ({ width: 800, height: 450, top: 0, left: 0, right: 800, bottom: 450 })
    });
    const videoWrap = document.createElement("div");
    videoWrap.className = "bpx-player-video-wrap";
    videoWrap.appendChild(video);
    playerHost.appendChild(videoWrap);

    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { acceptSubtitle } = await import("../../apps/extension/src/subtitle/commit.js");
    const {
      disposePlayerInterpret,
      getInterpretSessionState,
      setPlayerInterpretNoticeConsumer,
      togglePlayerSubtitleFromShortcut
    } = await import("../../apps/extension/src/live/player-interpret.js");

    const notices: string[] = [];
    setPlayerInterpretNoticeConsumer((msg) => notices.push(msg));

    try {
      state.setSettings({
        ...DEFAULT_SETTINGS,
        enableEnhancedPlayerSubtitles: false
      });
      clipState.setSite("bilibili");
      clipState.setBvid("BV1subShortcut");
      clipState.setCid("303");

      const disabledRes = await togglePlayerSubtitleFromShortcut();
      expect(disabledRes).toEqual({ ok: true, active: false });
      expect(notices.some((text) => text.includes("视频内增强字幕"))).toBe(true);

      notices.length = 0;
      state.setSettings({
        ...DEFAULT_SETTINGS,
        enableEnhancedPlayerSubtitles: true
      });
      document.body.innerHTML = "";
      const ytPlayer = document.createElement("div");
      ytPlayer.id = "movie_player";
      ytPlayer.className = "html5-video-player";
      ytPlayer.appendChild(video);
      document.body.appendChild(ytPlayer);
      window.history.replaceState({}, "", "/watch?v=dQw4w9WgXcQ");
      vi.spyOn(window, "location", "get").mockReturnValue({
        ...window.location,
        hostname: "www.youtube.com",
        href: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        pathname: "/watch",
        search: "?v=dQw4w9WgXcQ"
      } as Location);

      clipState.setSite("youtube");
      clipState.setBvid("dQw4w9WgXcQ");
      clipState.setCid("yt");
      clipState.setSubtitles([
        {
          id: "yt-en-1",
          lan: "en",
          lanDoc: "English",
          subtitleUrl: "https://sub.test/yt-en.json",
          source: "player"
        }
      ]);
      await acceptSubtitle({
        body: [{ from: 0, to: 5, content: "Never gonna give you up" }],
        selectedSubtitleId: "yt-en-1",
        selectedSubtitleUrl: "https://sub.test/yt-en.json",
        selectedSubtitleLang: "English",
        skipHotComments: true
      });

      const onRes = await togglePlayerSubtitleFromShortcut();
      expect(onRes).toEqual({ ok: true, active: true });
      expect(getInterpretSessionState()).toBe("connected");

      const offRes = await togglePlayerSubtitleFromShortcut();
      expect(offRes).toEqual({ ok: true, active: false });
      expect(getInterpretSessionState()).toBe("idle");
    } finally {
      setPlayerInterpretNoticeConsumer(null);
      disposePlayerInterpret();
    }
  });
});
