// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_SKILLS } from "../../apps/extension/src/chat/slash-skills.js";
import type { AtMentionItem } from "../../apps/extension/src/chat/at-mentions.js";
import { createUserMessageEditController } from "../../apps/extension/src/chat/user-message-edit.js";
import {
  chatSessionStateForTests,
  resetChatSessionStateForTests
} from "../../apps/extension/src/chat/chat-state.js";
import { createChatAtMentionsUi } from "../../apps/extension/src/reader/chat-at-mentions-ui.js";
import { createChatMcpMenu } from "../../apps/extension/src/reader/chat-mcp-menu.js";
import { createChatNoteBar } from "../../apps/extension/src/reader/chat-note-bar.js";
import { createChatSlashSkillsUi } from "../../apps/extension/src/reader/chat-slash-skills-ui.js";
import {
  bindReadingExplainEvents,
  buildExplainCardHostHtml,
  buildExplainPopHtml,
  unbindReadingExplainEvents
} from "../../apps/extension/src/reader/explain-pop-ui.js";
import { ids } from "../../apps/extension/src/reader/state.js";
import {
  resetActiveReaderHost,
  setActiveReaderHost
} from "../../apps/extension/src/shared/active-host.js";
import {
  SUGGESTION_GLIDE_INDICATOR_CLASS,
  SUGGESTION_HEIGHT_DURATION_MS,
  SUGGESTION_HEIGHT_EASING
} from "../../apps/extension/src/ui/suggestion-menu-motion.js";
import { TRIGGER_ENTER_EASING } from "../../apps/extension/src/ui/trigger-motion.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";
import { resetModuleState } from "../setup.js";
import type { AgentBridgeHostClient } from "../../apps/extension/src/agent-bridge/host-client.js";
import type { StorageArea } from "../../apps/extension/src/shared/storage-area.js";

interface FakeAnimationRecord {
  target: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
  cancelled: boolean;
  finished: boolean;
}

function createAnimationHarness(defaultProgress?: number) {
  const records: FakeAnimationRecord[] = [];
  const origAnimate = HTMLElement.prototype.animate;

  const install = () => {
    HTMLElement.prototype.animate = vi.fn(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) {
      const frames = Array.isArray(keyframes) ? keyframes : [];
      const opts: KeyframeAnimationOptions =
        typeof options === "number" ? { duration: options } : (options ?? {});
      const listeners = new Map<string, Set<() => void>>();
      const record: FakeAnimationRecord = {
        target: this,
        keyframes: frames,
        options: opts,
        cancelled: false,
        finished: false,
        cancel: vi.fn(() => {
          if (record.cancelled || record.finished) return;
          record.cancelled = true;
          listeners.get("cancel")?.forEach((cb) => cb());
        }),
        finish: () => {
          if (record.cancelled || record.finished) return;
          record.finished = true;
          listeners.get("finish")?.forEach((cb) => cb());
        }
      };
      records.push(record);
      const anim = {
        effect:
          defaultProgress !== undefined
            ? {
                getComputedTiming: () => ({ progress: defaultProgress })
              }
            : null,
        cancel: record.cancel,
        addEventListener: vi.fn((type: string, cb: () => void) => {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(cb);
        })
      };
      return anim as unknown as Animation;
    }) as unknown as typeof HTMLElement.prototype.animate;
  };

  const restore = () => {
    HTMLElement.prototype.animate = origAnimate;
  };

  return { records, install, restore };
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return { left, top, width, height };
    }
  } as DOMRect;
}

function createRafQueue() {
  let nextId = 1;
  let now = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });
  const perfSpy = vi.spyOn(window.performance, "now").mockImplementation(() => now);

  const step = (dtMs: number) => {
    now += dtMs;
    const batch = [...callbacks.entries()];
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
  };

  const flush = (maxSteps = 40, dtMs = 16) => {
    let steps = 0;
    while (callbacks.size > 0 && steps < maxSteps) {
      step(dtMs);
      steps += 1;
    }
  };

  return {
    callbacks,
    rafSpy,
    cafSpy,
    perfSpy,
    step,
    flush
  };
}

function mockMatchMedia(matchingQueries: readonly string[] = []): void {
  window.matchMedia = vi.fn((query: string) => ({
    matches: matchingQueries.some((needle) => query.includes(needle)),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  })) as unknown as typeof window.matchMedia;
}

function createMemoryStorage(initial: Record<string, unknown> = {}): StorageArea {
  const bag: Record<string, unknown> = { ...initial };
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (typeof keys === "string") {
        return keys in bag ? { [keys]: bag[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in bag) out[k] = bag[k];
        }
        return out;
      }
      return { ...bag };
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(bag, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        delete bag[k];
      }
    })
  } as unknown as StorageArea;
}

describe("Phase 4.3: / 与 @ 联想菜单、划词胶囊与工具内嵌手风琴动效", () => {
  const origMatchMedia = window.matchMedia;
  let animHarness: ReturnType<typeof createAnimationHarness>;

  beforeEach(() => {
    resetModuleState();
    resetActiveReaderHost();
    resetChatSessionStateForTests();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    mockMatchMedia([]);
    animHarness = createAnimationHarness(0.5);
    animHarness.install();
  });

  afterEach(() => {
    unbindReadingExplainEvents();
    resetActiveReaderHost();
    animHarness.restore();
    window.matchMedia = origMatchMedia;
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("/ 技能菜单接入触发源锚定入退场、可打断复开、键盘滑行与即时悬停及 140ms 过滤高度平滑", () => {
    const raf = createRafQueue();

    document.body.innerHTML = `
      <div id="biliscript-reading-view" data-palette="flyme">
        <div class="chat-input-card">
          <div id="slash-menu" class="chat-slash-menu" role="listbox" hidden></div>
          <div class="chat-input-editor">
            <div class="chat-input-backdrop" aria-hidden="true"></div>
            <textarea id="chat-input"></textarea>
          </div>
        </div>
      </div>
    `;

    const menu = document.getElementById("slash-menu") as HTMLElement;
    const input = document.getElementById("chat-input") as HTMLTextAreaElement;
    let simulatedMenuHeight = 240;

    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(makeRect(20, 300, 320, 40));
    vi.spyOn(menu, "getBoundingClientRect").mockImplementation(() =>
      makeRect(20, 300 - simulatedMenuHeight - 8, 320, simulatedMenuHeight)
    );

    const slashUi = createChatSlashSkillsUi({ input, menu });
    const unbind = slashUi.bind();
    input.addEventListener("keydown", (event) => {
      slashUi.handleInputKeyDown(event);
    });

    input.value = "/";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));

    expect(menu.hidden).toBe(false);
    expect(animHarness.records.length).toBe(1);
    const enterAnim = animHarness.records[0]!;
    expect(enterAnim.target).toBe(menu);
    expect(enterAnim.options.easing).toBe(TRIGGER_ENTER_EASING);
    expect(enterAnim.keyframes[0]).toMatchObject({
      opacity: 0,
      scale: "0.95",
      translate: "0px 5px"
    });
    expect(enterAnim.keyframes[0]?.filter).toMatch(/^blur\(\d+px\)$/);
    expect(enterAnim.keyframes[1]).toMatchObject({
      opacity: 1,
      scale: "1",
      translate: "0px 0px",
      filter: "blur(0px)"
    });

    const items = [...menu.querySelectorAll<HTMLButtonElement>(".chat-slash-item")];
    items.forEach((item, idx) => {
      vi.spyOn(item, "getBoundingClientRect").mockImplementation(() =>
        makeRect(28, 300 - simulatedMenuHeight - 8 + 8 + idx * 42, 304, 40)
      );
    });

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const indicator = menu.querySelector<HTMLElement>(`.${SUGGESTION_GLIDE_INDICATOR_CLASS}`)!;
    expect(indicator).not.toBeNull();
    expect(menu.dataset.glideIndicator).toBe("ready");
    expect(indicator.dataset.glideSource).toBe("keyboard");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(indicator.dataset.glideState).toBe("gliding");
    expect(raf.callbacks.size).toBeGreaterThan(0);

    raf.step(16);
    const midTransform = indicator.style.transform;
    expect(midTransform).toContain("translate3d(8px,");
    expect(midTransform).not.toBe("translate3d(8px, 92px, 0)");

    raf.flush(60, 16);
    expect(indicator.dataset.glideState).toBe("idle");
    expect(indicator.style.transform).toBe("translate3d(8px, 92px, 0)");

    items[0]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(indicator.dataset.glideSource).toBe("pointer");
    expect(indicator.dataset.glideState).toBe("idle");
    expect(raf.callbacks.size).toBe(0);
    expect(indicator.style.transform).toBe("translate3d(8px, 8px, 0)");

    simulatedMenuHeight = 96;
    vi.spyOn(menu, "getBoundingClientRect").mockImplementation(() => {
      const count = menu.querySelectorAll(".chat-slash-item").length;
      const h = count > 2 ? 240 : 96;
      return makeRect(20, 300 - h - 8, 320, h);
    });
    input.value = "/co";
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event("input", { bubbles: true }));

    const heightAnim = animHarness.records.at(-1)!;
    expect(heightAnim.keyframes).toEqual([{ height: "240px" }, { height: "96px" }]);
    expect(heightAnim.options.duration).toBe(SUGGESTION_HEIGHT_DURATION_MS);
    expect(heightAnim.options.easing).toBe(SUGGESTION_HEIGHT_EASING);
    expect(menu.style.overflowY).toBe("hidden");
    heightAnim.finish();
    expect(menu.style.overflowY).toBe("");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(menu.getAttribute("data-biliscript-closing")).toBe("1");
    expect(menu.querySelectorAll(".chat-slash-item").length).toBeGreaterThan(0);

    const exitAnim = animHarness.records.at(-1)!;
    expect(exitAnim.keyframes[1]).toMatchObject({
      opacity: 0,
      scale: "0.95",
      translate: "0px 5px"
    });

    input.value = "/n";
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);
    expect(menu.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(exitAnim.cancel).toHaveBeenCalled();
    expect(menu.querySelectorAll(".chat-slash-item").length).toBeGreaterThan(0);

    slashUi.closeMenu();
    const finalExitAnim = animHarness.records.at(-1)!;
    expect(menu.getAttribute("data-biliscript-closing")).toBe("1");
    finalExitAnim.finish();
    expect(menu.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(menu.innerHTML).toBe("");

    unbind();
  });

  it("@ 引用菜单接入触发源浮层、键盘滑行与异步候选加载后的 140ms 高度平滑", async () => {
    const raf = createRafQueue();

    document.body.innerHTML = `
      <div id="biliscript-reading-view" data-palette="flyme">
        <div class="chat-input-card">
          <div id="mention-menu" class="chat-slash-menu chat-mention-menu" role="listbox" hidden></div>
          <div id="mention-bar" hidden></div>
          <textarea id="chat-input"></textarea>
        </div>
      </div>
    `;

    const menu = document.getElementById("mention-menu") as HTMLElement;
    const mentionBar = document.getElementById("mention-bar") as HTMLElement;
    const input = document.getElementById("chat-input") as HTMLTextAreaElement;

    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(makeRect(20, 320, 320, 40));
    vi.spyOn(menu, "getBoundingClientRect").mockImplementation(() => {
      const h = menu.querySelectorAll(".chat-mention-item").length > 0 ? 160 : 56;
      return makeRect(20, 320 - h - 8, 320, h);
    });

    const candidates: AtMentionItem[] = [
      { id: "tab:1", category: "open-tab", categoryLabel: "已开标签页", label: "视频 A", target: "tab:1", searchText: "视频 A" },
      { id: "tab:2", category: "open-tab", categoryLabel: "已开标签页", label: "视频 B", target: "tab:2", searchText: "视频 B" }
    ];
    let resolveCandidates!: (items: AtMentionItem[]) => void;
    const loadCandidates = vi.fn(
      () =>
        new Promise<AtMentionItem[]>((resolve) => {
          resolveCandidates = resolve;
        })
    );

    const mentionsUi = createChatAtMentionsUi({ input, menu, mentionBar, loadCandidates });
    const unbind = mentionsUi.bind();
    input.addEventListener("keydown", (event) => {
      mentionsUi.handleInputKeyDown(event);
    });

    input.value = "@";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(menu.hidden).toBe(false);
    expect(animHarness.records.length).toBe(1);
    expect(animHarness.records[0]!.keyframes[0]?.translate).toBe("0px 5px");

    resolveCandidates(candidates);
    await Promise.resolve();
    await Promise.resolve();

    const heightAnim = animHarness.records.at(-1)!;
    expect(heightAnim.keyframes).toEqual([{ height: "56px" }, { height: "160px" }]);
    expect(heightAnim.options.duration).toBe(SUGGESTION_HEIGHT_DURATION_MS);

    const items = [...menu.querySelectorAll<HTMLButtonElement>(".chat-mention-item")];
    items.forEach((item, idx) => {
      vi.spyOn(item, "getBoundingClientRect").mockImplementation(() =>
        makeRect(28, 320 - 160 - 8 + 28 + idx * 42, 304, 40)
      );
    });

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    const indicator = menu.querySelector<HTMLElement>(`.${SUGGESTION_GLIDE_INDICATOR_CLASS}`)!;
    expect(indicator.dataset.glideSource).toBe("keyboard");

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(indicator.dataset.glideState).toBe("gliding");
    raf.flush(60, 16);
    expect(indicator.dataset.glideState).toBe("idle");

    items[1]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(indicator.dataset.glideSource).toBe("pointer");
    expect(raf.callbacks.size).toBe(0);

    unbind();
    expect(menu.hidden).toBe(true);
    expect(menu.hasAttribute("data-biliscript-closing")).toBe(false);
  });

  it("内联消息编辑中的 / 菜单按上下方向定位对称锚定，取消编辑立即清理无残留", () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view" data-palette="flyme">
        <div class="chat-messages">
          <div class="chat-msg-user"><div class="chat-msg-user-body">原问题</div></div>
        </div>
      </div>
    `;
    const messages = document.querySelector<HTMLElement>(".chat-messages")!;
    const userNode = document.querySelector<HTMLDivElement>(".chat-msg-user")!;
    vi.spyOn(messages, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 400, 600));

    const controller = createUserMessageEditController({
      getHistoryMessage: () => ({ role: "user", content: "原问题" }),
      getAvailableSkills: () => BUILTIN_SLASH_SKILLS.slice(),
      onSubmit: () => true
    });

    expect(controller.open(0, userNode)).toBe(true);
    animHarness.records.length = 0;
    const bubble = userNode.querySelector<HTMLElement>(".chat-msg-edit-bubble")!;
    const textarea = userNode.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    const menu = userNode.querySelector<HTMLElement>(".chat-msg-edit-slash-menu")!;

    vi.spyOn(bubble, "getBoundingClientRect").mockReturnValue(makeRect(20, 40, 360, 40));
    vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue(makeRect(24, 44, 352, 32));
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue(makeRect(20, 88, 360, 160));

    textarea.value = "/co";
    textarea.setSelectionRange(3, 3);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));

    expect(menu.classList.contains("is-below")).toBe(true);
    expect(animHarness.records.length).toBe(1);
    expect(animHarness.records[0]!.target).toBe(menu);
    expect(animHarness.records[0]!.keyframes[0]).toMatchObject({
      opacity: 0,
      scale: "0.95",
      translate: "0px -5px"
    });

    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(menu.hidden).toBe(true);
    expect(menu.getAttribute("data-biliscript-closing")).toBe("1");

    const exitAnim = animHarness.records.at(-1)!;
    controller.cancel();
    expect(exitAnim.cancel).toHaveBeenCalled();
    expect(menu.hasAttribute("data-biliscript-closing")).toBe(false);
  });

  it("划词工具胶囊接入对称触发源入退场，并在快速重新划词时可打断退场无闪烁", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    document.body.innerHTML = `
      <section id="${ids.readingView}" data-palette="flyme">
        <aside id="${ids.readingScriptPanel}">
          <div id="${ids.readingTabBodySubtitle}">
            <div id="${ids.readingSubtitleList}">
              <button type="button" class="biliscript-reading-item" data-index="0" data-seconds="10">
                <span class="biliscript-reading-text">这是用于测试划词对称动效的字幕内容</span>
              </button>
            </div>
          </div>
          <div id="${ids.readingTabBodyOverview}">
            <div id="${ids.readingOverviewBody}"></div>
          </div>
          ${buildExplainPopHtml()}
          ${buildExplainCardHostHtml()}
        </aside>
      </section>
    `;

    const panel = document.getElementById(ids.readingScriptPanel)!;
    const pop = document.getElementById(ids.readingExplainPop)!;
    const subtitleItem = document.querySelector<HTMLElement>(".biliscript-reading-item")!;
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, 420, 600));
    vi.spyOn(subtitleItem, "getBoundingClientRect").mockReturnValue(makeRect(80, 200, 120, 20));
    vi.spyOn(pop, "getBoundingClientRect").mockReturnValue(makeRect(40, 160, 260, 34));

    bindReadingExplainEvents();

    const textNode = document.querySelector(".biliscript-reading-text")!.firstChild as Text;
    const select = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    };

    select(0, 6);
    expect(pop.hidden).toBe(false);
    expect(pop.dataset.placement).toBe("above");
    expect(animHarness.records.length).toBe(1);
    expect(animHarness.records[0]!.keyframes[0]).toMatchObject({
      opacity: 0,
      scale: "0.95",
      translate: "0px 5px"
    });
    expect(animHarness.records[0]!.keyframes[0]?.filter).toMatch(/^blur\(\d+px\)$/);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(pop.hidden).toBe(true);
    expect(pop.getAttribute("data-biliscript-closing")).toBe("1");
    expect(animHarness.records.length).toBe(2);
    const exitAnim = animHarness.records[1]!;
    expect(exitAnim.keyframes[1]).toMatchObject({
      opacity: 0,
      scale: "0.95",
      translate: "0px 5px"
    });

    select(2, 10);
    expect(pop.hidden).toBe(false);
    expect(pop.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(exitAnim.cancel).toHaveBeenCalled();
    expect(animHarness.records.length).toBe(3);
  });

  it("工具菜单内视频笔记预设手风琴与 MCP 折叠区均采用 Grid 0fr<->1fr 双向折展与 inert 守卫", async () => {
    chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
    chatSessionStateForTests.contextData = {
      isVideoContext: true,
      title: "测试视频",
      url: "https://www.bilibili.com/video/BV1"
    };

    const noteHost = document.createElement("div");
    noteHost.id = "tools-note-host";
    const mcpHost = document.createElement("div");
    mcpHost.id = "tools-mcp-host";
    mcpHost.hidden = true;
    document.body.append(noteHost, mcpHost);

    const noteBar = createChatNoteBar({
      host: noteHost,
      hasSelectableModels: () => true,
      onPickVideoNote: vi.fn()
    });
    noteBar.refresh();

    const noteToggle = noteHost.querySelector<HTMLButtonElement>(".chat-tools-note-toggle")!;
    const presetsPanel = noteHost.querySelector<HTMLElement>(".chat-tools-note-presets")!;
    expect(presetsPanel.dataset.expanded).toBe("false");
    expect(presetsPanel.dataset.collapsibleState).toBe("collapsed");
    expect(presetsPanel.inert).toBe(true);
    expect(presetsPanel.querySelector(".chat-tools-note-presets-inner")).not.toBeNull();

    noteToggle.click();
    expect(presetsPanel.dataset.expanded).toBe("true");
    expect(presetsPanel.dataset.collapsibleState).toBe("expanding");
    expect(presetsPanel.inert).toBe(false);
    presetsPanel.dispatchEvent(new Event("transitionend"));
    expect(presetsPanel.dataset.collapsibleState).toBe("expanded");

    noteToggle.click();
    expect(presetsPanel.dataset.expanded).toBe("false");
    expect(presetsPanel.dataset.collapsibleState).toBe("collapsing");
    expect(presetsPanel.inert).toBe(true);
    presetsPanel.dispatchEvent(new Event("transitionend"));
    expect(presetsPanel.dataset.collapsibleState).toBe("collapsed");

    const hostClient: AgentBridgeHostClient = {
      getCapabilities: vi.fn(),
      getMcpConfig: vi.fn(async () => ({
        version: 1,
        path: "C:/mock/mcp.json",
        exists: true,
        secretMask: "••••",
        mcpServers: {},
        servers: [
          {
            name: "obsidian",
            transport: "stdio" as const,
            enabled: true,
            command: "npx",
            args: [],
            maskedEnvKeys: [],
            maskedHeaderKeys: []
          }
        ],
        statuses: [
          { name: "obsidian", transport: "stdio" as const, enabled: true, status: "connected" as const, toolCount: 3 }
        ]
      })),
      importMcpConfig: vi.fn(),
      upsertMcpServer: vi.fn(),
      deleteMcpServer: vi.fn(),
      toggleMcpServer: vi.fn(),
      checkMcpHealth: vi.fn(),
      listMcpTools: vi.fn(async () => ({
        tools: [],
        servers: [{ name: "obsidian", transport: "stdio" as const, status: "connected" as const, toolCount: 3 }]
      })),
      callMcpTool: vi.fn(),
      fetchExternalWebPage: vi.fn(),
      fetchPublicVideoSubtitles: vi.fn()
    };

    const mcpMenu = createChatMcpMenu({
      container: mcpHost,
      storage: createMemoryStorage(),
      syncStorage: createMemoryStorage({ enableAgentBridge: true }),
      hostClient,
      checkBridgeStatus: async () => true,
      onOpenSettings: vi.fn()
    });
    await mcpMenu.refresh({ discoverTools: true });

    const mcpBody = mcpHost.querySelector<HTMLElement>(".chat-mcp-body")!;
    const mcpExpandBtn = mcpHost.querySelector<HTMLButtonElement>('[data-mcp-menu-action="toggle-expand"]')!;
    expect(mcpBody).not.toBeNull();
    expect(mcpBody.dataset.expanded).toBe("true");
    expect(mcpBody.dataset.collapsibleState).toBe("expanding");
    expect(mcpBody.inert).toBe(false);
    mcpBody.dispatchEvent(new Event("transitionend"));
    expect(mcpBody.dataset.collapsibleState).toBe("expanded");

    mcpExpandBtn.click();
    expect(mcpBody.dataset.expanded).toBe("false");
    expect(mcpBody.dataset.collapsibleState).toBe("collapsing");
    expect(mcpBody.inert).toBe(true);
    mcpBody.dispatchEvent(new Event("transitionend"));
    expect(mcpBody.dataset.collapsibleState).toBe("collapsed");

    mcpExpandBtn.click();
    expect(mcpBody.dataset.expanded).toBe("true");
    expect(mcpBody.inert).toBe(false);
    mcpMenu.dispose();
  });

  it("遵循全局降级纪律（editorial/减少透明/强制配色零模糊；减少动效与面板缩放禁滑行/高度/位移）及跨文档零残留清理", () => {
    const raf = createRafQueue();

    document.body.innerHTML = `
      <div id="biliscript-reading-view" data-palette="editorial">
        <div class="chat-input-card">
          <div id="slash-menu" class="chat-slash-menu" role="listbox" hidden></div>
          <textarea id="chat-input"></textarea>
        </div>
      </div>
    `;
    const readingView = document.getElementById("biliscript-reading-view")!;
    const menu = document.getElementById("slash-menu") as HTMLElement;
    const input = document.getElementById("chat-input") as HTMLTextAreaElement;

    vi.spyOn(input, "getBoundingClientRect").mockReturnValue(makeRect(20, 300, 300, 40));
    vi.spyOn(menu, "getBoundingClientRect").mockImplementation(() => {
      const h = menu.querySelectorAll(".chat-slash-item").length > 2 ? 200 : 80;
      return makeRect(20, 300 - h - 8, 300, h);
    });

    const slashUi = createChatSlashSkillsUi({ input, menu });
    const unbind = slashUi.bind();
    input.addEventListener("keydown", (event) => {
      slashUi.handleInputKeyDown(event);
    });

    input.value = "/";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.at(-1)?.keyframes[0]?.filter).toBe("blur(3px)");
    slashUi.closeMenu({ immediate: true });

    readingView.setAttribute("data-palette", "flyme");
    readingView.setAttribute("data-biliscript-reduce-transparency", "1");
    animHarness.records.length = 0;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.at(-1)?.keyframes[0]?.filter).toBe("blur(3px)");
    slashUi.closeMenu({ immediate: true });

    readingView.removeAttribute("data-biliscript-reduce-transparency");
    mockMatchMedia(["forced-colors"]);
    animHarness.records.length = 0;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.at(-1)?.keyframes[0]?.filter).toBeUndefined();
    slashUi.closeMenu({ immediate: true });

    mockMatchMedia([]);
    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    animHarness.records.length = 0;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.length).toBe(0);

    const items = [...menu.querySelectorAll<HTMLButtonElement>(".chat-slash-item")];
    items.forEach((item, idx) => {
      vi.spyOn(item, "getBoundingClientRect").mockImplementation(() => makeRect(28, 100 + idx * 42, 284, 40));
    });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(raf.callbacks.size).toBe(0);

    input.value = "/co";
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.length).toBe(0);

    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    slashUi.closeMenu({ immediate: true });

    mockMatchMedia(["prefers-reduced-motion"]);
    animHarness.records.length = 0;
    input.value = "/";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.length).toBe(0);
    input.value = "/co";
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animHarness.records.length).toBe(0);
    mockMatchMedia([]);
    slashUi.closeMenu({ immediate: true });

    input.value = "/";
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    slashUi.closeMenu();
    const pendingExit = animHarness.records.at(-1)!;
    expect(menu.getAttribute("data-biliscript-closing")).toBe("1");

    const realm = createDetachedRealm();
    try {
      setActiveReaderHost(realm.doc, realm.win);
      expect(pendingExit.cancel).toHaveBeenCalled();
      expect(menu.hasAttribute("data-biliscript-closing")).toBe(false);
      expect(menu.innerHTML).toBe("");
      expect(raf.callbacks.size).toBe(0);
    } finally {
      resetActiveReaderHost();
      realm.close();
    }

    unbind();
  });
});
