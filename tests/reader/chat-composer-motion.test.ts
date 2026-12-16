import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatInputTextAttachments } from "../../packages/reader/src/chat/chat-input-attachments.js";
import { createChatInputImages } from "../../packages/reader/src/chat/chat-input-images.js";
import type { CompressedImage } from "../../packages/reader/src/chat/image-compress.js";
import type { AtMentionItem } from "../../apps/extension/src/chat/at-mentions.js";
import { createChatAtMentionsUi } from "../../apps/extension/src/reader/chat-at-mentions-ui.js";
import {
  EDITOR_SHRINK_DURATION_MS,
  createReaderChatComposer
} from "../../packages/reader/src/reader/chat-tab-composer.js";
import { buildChatTabBodyHtml } from "../../apps/extension/src/reader/chat-template.js";
import { ids } from "../../packages/reader/src/reader/state.js";
import {
  resetActiveReaderHost,
  setActiveReaderHost
} from "../../packages/reader/src/shared/active-host.js";
import { cancelComposerStripMotion } from "../../packages/reader/src/ui/composer-strip-motion.js";

interface FakeAnimationCall {
  el: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  finished: boolean;
  finish: () => void;
  cancel: () => void;
}

function installAnimateMock(): {
  calls: FakeAnimationCall[];
  restore: () => void;
} {
  const calls: FakeAnimationCall[] = [];
  const original = Element.prototype.animate;

  Element.prototype.animate = function mockAnimate(
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const listeners = new Map<string, Set<EventListener>>();
    let resolveFinished!: () => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finishedPromise = new Promise<void>((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    finishedPromise.catch(() => {});

    const record: FakeAnimationCall = {
      el: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === "number" ? { duration: options } : options ?? {},
      cancelled: false,
      finished: false,
      finish: () => {
        if (record.cancelled || record.finished) return;
        record.finished = true;
        for (const fn of [...(listeners.get("finish") ?? [])]) {
          fn(new Event("finish"));
        }
        resolveFinished();
      },
      cancel: () => {
        if (record.cancelled || record.finished) return;
        record.cancelled = true;
        for (const fn of [...(listeners.get("cancel") ?? [])]) {
          fn(new Event("cancel"));
        }
        rejectFinished(new Error("cancelled"));
      }
    };
    calls.push(record);

    const fakeAnim = {
      finished: finishedPromise,
      addEventListener: (type: string, listener: EventListener) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener: (type: string, listener: EventListener) => {
        listeners.get(type)?.delete(listener);
      },
      cancel: record.cancel,
      finish: record.finish
    };
    return fakeAnim as unknown as Animation;
  };

  return {
    calls,
    restore: () => {
      Element.prototype.animate = original;
    }
  };
}

function mockElementRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number }
): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect
    })
  });
}

function mountComposerTemplate(): {
  view: HTMLElement;
  inputCard: HTMLElement;
  editor: HTMLElement;
  input: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  waitWrap: HTMLElement;
  waitCard: HTMLElement;
  mentionWrap: HTMLElement;
  mentionBar: HTMLElement;
  mentionMenu: HTMLElement;
  imageWrap: HTMLElement;
  imageStrip: HTMLElement;
  fileWrap: HTMLElement;
  fileStrip: HTMLElement;
} {
  const view = document.createElement("div");
  view.id = "biliscript-reading-view";
  view.innerHTML = buildChatTabBodyHtml();
  document.body.appendChild(view);

  const inputCard = view.querySelector<HTMLElement>(".chat-input-card")!;
  const editor = view.querySelector<HTMLElement>(".chat-input-editor")!;
  const input = view.querySelector<HTMLTextAreaElement>(`#${ids.readingChatInput}`)!;
  const sendBtn = view.querySelector<HTMLButtonElement>(`#${ids.readingChatSendBtn}`)!;
  const waitWrap = view.querySelector<HTMLElement>('[data-composer-strip="subtitle-wait"]')!;
  const waitCard = view.querySelector<HTMLElement>(".chat-subtitle-wait")!;
  const mentionWrap = view.querySelector<HTMLElement>('[data-composer-strip="mentions"]')!;
  const mentionBar = view.querySelector<HTMLElement>(`#${ids.readingChatMentionBar}`)!;
  const mentionMenu = view.querySelector<HTMLElement>(`#${ids.readingChatMentionMenu}`)!;
  const imageWrap = view.querySelector<HTMLElement>('[data-composer-strip="images"]')!;
  const imageStrip = view.querySelector<HTMLElement>(`#${ids.readingChatImageStrip}`)!;
  const fileWrap = view.querySelector<HTMLElement>('[data-composer-strip="files"]')!;
  const fileStrip = view.querySelector<HTMLElement>(`#${ids.readingChatFileStrip}`)!;

  return {
    view,
    inputCard,
    editor,
    input,
    sendBtn,
    waitWrap,
    waitCard,
    mentionWrap,
    mentionBar,
    mentionMenu,
    imageWrap,
    imageStrip,
    fileWrap,
    fileStrip
  };
}

function stubMatchMedia(reducedMotion: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes("prefers-reduced-motion: reduce"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  );
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let restoreAnimate: (() => void) | null = null;

beforeEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-panel-resizing");
  resetActiveReaderHost();
  stubMatchMedia(false);
});

afterEach(() => {
  restoreAnimate?.();
  restoreAnimate = null;
  document.documentElement.removeAttribute("data-biliscript-panel-resizing");
  resetActiveReaderHost();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Phase 4.2 输入区打字零延迟与多行程序化回缩", () => {
  it.each([true, false])("field-sizing 支持为 %s 时仅发送清空多行触发回缩，继续输入立即打断", async (supported) => {
    vi.stubGlobal("CSS", { supports: (property: string, value: string) =>
      supported && property === "field-sizing" && value === "content" });
    const animateMock = installAnimateMock();
    restoreAnimate = animateMock.restore;
    const { editor, input, sendBtn } = mountComposerTemplate();

    let currentEditorHeight = 28;
    Object.defineProperty(editor, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 320,
        height: currentEditorHeight,
        right: 320,
        bottom: currentEditorHeight,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    });

    let composer!: ReturnType<typeof createReaderChatComposer>;
    const sendTurn = vi.fn(async () => {
      input.value = "";
      currentEditorHeight = 28;
      composer.autosizeInput();
      return "accepted";
    });

    composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn,
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      }
    });
    composer.bind();

    input.value = "第一行\n第二行\n第三行";
    currentEditorHeight = 96;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animateMock.calls).toHaveLength(0);
    expect(editor.hasAttribute("data-biliscript-shrinking")).toBe(false);

    input.value = "第一行";
    currentEditorHeight = 28;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(animateMock.calls).toHaveLength(0);

    input.value = "第一行\n第二行\n第三行\n第四行";
    currentEditorHeight = 120;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("focus"));
    expect(animateMock.calls).toHaveLength(0);

    sendBtn.click();
    await flush();

    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(animateMock.calls).toHaveLength(1);
    const shrinkCall = animateMock.calls[0]!;
    expect(shrinkCall.el).toBe(editor);
    expect(shrinkCall.keyframes).toEqual([{ height: "120px" }, { height: "28px" }]);
    expect(shrinkCall.options.duration).toBe(EDITOR_SHRINK_DURATION_MS);
    expect(String(shrinkCall.options.easing)).toContain("linear(");
    expect(shrinkCall.options.fill).toBe("none");
    expect(editor.getAttribute("data-biliscript-shrinking")).toBe("1");

    composer.autosizeInput();
    expect(shrinkCall.cancelled).toBe(false);
    expect(animateMock.calls).toHaveLength(1);

    input.value = "立刻继续输入";
    currentEditorHeight = 28;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(shrinkCall.cancelled).toBe(true);
    expect(editor.hasAttribute("data-biliscript-shrinking")).toBe(false);
  });

  it("减少动效或面板拖拽缩放时禁用编辑器回缩动画并即时落位", async () => {
    const animateMock = installAnimateMock();
    restoreAnimate = animateMock.restore;
    const { view, editor, input, sendBtn } = mountComposerTemplate();

    let currentEditorHeight = 96;
    Object.defineProperty(editor, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        width: 320,
        height: currentEditorHeight,
        right: 320,
        bottom: currentEditorHeight,
        x: 0,
        y: 0,
        toJSON: () => ({})
      })
    });

    const composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn: vi.fn(async () => "accepted"),
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      }
    });
    composer.bind();

    input.value = "a\nb\nc";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    view.setAttribute("data-biliscript-script-resizing", "1");
    input.value = "";
    currentEditorHeight = 28;
    composer.autosizeInput();
    expect(animateMock.calls).toHaveLength(0);

    view.removeAttribute("data-biliscript-script-resizing");
    stubMatchMedia(true);
    input.value = "a\nb\nc";
    currentEditorHeight = 96;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.value = "";
    currentEditorHeight = 28;
    composer.autosizeInput();
    expect(animateMock.calls).toHaveLength(0);
  });
});

describe("Phase 4.2 附属条带 Grid 0fr <-> 1fr 折展与芯片 FLIP 重排", () => {
  it("字幕等待条通过 Grid 0fr <-> 1fr 双向折展且同步维护 hidden 与 inert 状态", () => {
    const { input, sendBtn, waitWrap, waitCard } = mountComposerTemplate();
    const composer = createReaderChatComposer({
      els: { input, sendBtn },
      chatRuntime: {
        sendTurn: vi.fn(async () => "accepted"),
        isTurnActive: () => false,
        stopActiveStream: vi.fn()
      }
    });

    expect(waitWrap.dataset.expanded).toBe("false");
    expect(waitWrap.dataset.collapsibleState).toBe("collapsed");
    expect(waitWrap.hasAttribute("inert")).toBe(true);

    composer.setSubtitleWaitUi(true);
    expect(waitCard.hidden).toBe(false);
    expect(waitWrap.dataset.expanded).toBe("true");
    expect(waitWrap.dataset.collapsibleState).toBe("expanding");
    expect(waitWrap.hasAttribute("inert")).toBe(false);

    const endExpand = new Event("transitionend");
    Object.defineProperty(endExpand, "propertyName", { value: "grid-template-rows" });
    waitWrap.dispatchEvent(endExpand);
    expect(waitWrap.dataset.collapsibleState).toBe("expanded");

    composer.setSubtitleWaitUi(false);
    expect(waitCard.hidden).toBe(true);
    expect(waitWrap.dataset.expanded).toBe("false");
    expect(waitWrap.dataset.collapsibleState).toBe("collapsing");
    expect(waitWrap.hasAttribute("inert")).toBe(true);

    const endCollapse = new Event("transitionend");
    Object.defineProperty(endCollapse, "propertyName", { value: "grid-template-rows" });
    waitWrap.dispatchEvent(endCollapse);
    expect(waitWrap.dataset.collapsibleState).toBe("collapsed");
  });

  it("图片附件增删执行 Grid 折展、入场弹簧、退场幽灵与兄弟芯片水平 FLIP 重排，连续快速增删无错乱", async () => {
    const animateMock = installAnimateMock();
    restoreAnimate = animateMock.restore;
    const { imageWrap, imageStrip } = mountComposerTemplate();
    mockElementRect(imageStrip, { left: 0, top: 0, width: 240, height: 52 });
    mockElementRect(imageStrip.parentElement!, { left: 0, top: 0, width: 240, height: 60 });

    const resolvers: Array<() => void> = [];
    const images = createChatInputImages({
      strip: imageStrip,
      compress: vi.fn(
        () =>
          new Promise<CompressedImage>((resolve) => {
            resolvers.push(() => resolve({ part: { mime: "image/webp", data: "QUJD" }, bytes: 128 }));
          })
      ),
      onReject: vi.fn()
    });

    const f1 = new File([new Uint8Array([1])], "1.png", { type: "image/png" });
    const f2 = new File([new Uint8Array([2])], "2.png", { type: "image/png" });
    const f3 = new File([new Uint8Array([3])], "3.png", { type: "image/png" });
    images.addFiles([f1, f2, f3]);

    expect(imageStrip.hidden).toBe(false);
    expect(imageWrap.dataset.expanded).toBe("true");
    const itemsAfterAdd = Array.from(imageStrip.querySelectorAll<HTMLElement>(".chat-image-item"));
    expect(itemsAfterAdd).toHaveLength(3);
    expect(animateMock.calls).toHaveLength(3);
    itemsAfterAdd.forEach((el, index) => {
      mockElementRect(el, { left: index * 64, top: 6, width: 52, height: 52 });
    });

    const originalQuerySelectorAll = imageStrip.querySelectorAll.bind(imageStrip);
    vi.spyOn(imageStrip, "querySelectorAll").mockImplementation((selector: string) => {
      const result = originalQuerySelectorAll(selector);
      if (selector === ".chat-image-item") {
        result.forEach((el, index) => {
          mockElementRect(el, { left: index * 64, top: 6, width: 52, height: 52 });
        });
      }
      return result;
    });

    const callsBeforeCompress = animateMock.calls.length;
    resolvers.forEach((fn) => fn());
    await flush();
    expect(animateMock.calls).toHaveLength(callsBeforeCompress);

    images.removeAt(0);

    const ghosts = imageStrip.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]');
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0]!.hasAttribute("inert")).toBe(true);
    expect(ghosts[0]!.getAttribute("aria-hidden")).toBe("true");

    const siblingFlipCalls = animateMock.calls.filter(
      (call) =>
        call.el.classList.contains("chat-image-item") &&
        typeof call.keyframes[0]?.transform === "string" &&
        call.keyframes[0].transform.includes("translate3d(64px")
    );
    expect(siblingFlipCalls.length).toBe(2);

    images.removeAt(0);
    images.removeAt(0);
    expect(imageStrip.hidden).toBe(true);
    expect(imageWrap.dataset.expanded).toBe("false");
    expect(imageWrap.dataset.collapsibleState).toBe("collapsing");
    expect(imageStrip.style.getPropertyValue("--biliscript-strip-collapse-height")).toBe("52px");

    images.addFiles([new File([new Uint8Array([4])], "4.png", { type: "image/png" })]);
    expect(imageStrip.hidden).toBe(false);
    expect(imageWrap.dataset.expanded).toBe("true");
    expect(imageStrip.style.getPropertyValue("--biliscript-strip-collapse-height")).toBe("");
    expect(imageStrip.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
  });

  it("文本文件芯片与 @ 引用胶囊支持入场、退场与水平兄弟 FLIP 重排，跨文档迁移与取消清理无残留", async () => {
    const animateMock = installAnimateMock();
    restoreAnimate = animateMock.restore;
    const { input, fileWrap, fileStrip, mentionWrap, mentionBar, mentionMenu } = mountComposerTemplate();
    mockElementRect(fileStrip, { left: 0, top: 0, width: 280, height: 34 });
    mockElementRect(fileStrip.parentElement!, { left: 0, top: 0, width: 280, height: 42 });
    mockElementRect(mentionBar, { left: 0, top: 0, width: 280, height: 30 });
    mockElementRect(mentionBar.parentElement!, { left: 0, top: 0, width: 280, height: 38 });

    const textFiles = createChatInputTextAttachments({
      strip: fileStrip,
      readFile: vi.fn(async (file: File) => ({
        name: file.name,
        mime: "text/plain",
        content: "hello",
        byteLength: 5
      })),
      onReject: vi.fn()
    });

    const origFileQsa = fileStrip.querySelectorAll.bind(fileStrip);
    vi.spyOn(fileStrip, "querySelectorAll").mockImplementation((selector: string) => {
      const result = origFileQsa(selector);
      if (selector === ".chat-file-chip") {
        result.forEach((chip, i) => mockElementRect(chip, { left: i * 110, top: 0, width: 100, height: 32 }));
      }
      return result;
    });

    textFiles.addFiles([
      new File(["a"], "a.ts", { type: "text/plain" }),
      new File(["b"], "b.ts", { type: "text/plain" })
    ]);
    await flush();
    expect(fileWrap.dataset.expanded).toBe("true");
    expect(fileStrip.querySelectorAll(".chat-file-chip")).toHaveLength(2);

    textFiles.removeAt(0);
    expect(fileStrip.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);
    const fileSiblingFlip = animateMock.calls.filter(
      (call) =>
        call.el.classList.contains("chat-file-chip") &&
        typeof call.keyframes[0]?.transform === "string" &&
        call.keyframes[0].transform.includes("translate3d(110px")
    );
    expect(fileSiblingFlip).toHaveLength(1);

    const mentionsUi = createChatAtMentionsUi({
      input,
      menu: mentionMenu,
      mentionBar,
      loadCandidates: vi.fn(async () => [])
    });
    const origMentionQsa = mentionBar.querySelectorAll.bind(mentionBar);
    vi.spyOn(mentionBar, "querySelectorAll").mockImplementation((selector: string) => {
      const result = origMentionQsa(selector);
      if (selector === ".chat-mention-pill") {
        result.forEach((pill, i) => mockElementRect(pill, { left: i * 120, top: 0, width: 110, height: 28 }));
      }
      return result;
    });
    const m1: AtMentionItem = {
      id: "tab:1",
      category: "open-tab",
      categoryLabel: "标签页",
      label: "视频一",
      target: "tab:1",
      searchText: "视频一"
    };
    const m2: AtMentionItem = {
      id: "tab:2",
      category: "open-tab",
      categoryLabel: "标签页",
      label: "视频二",
      target: "tab:2",
      searchText: "视频二"
    };

    mentionsUi.attachMention(m1);
    mentionsUi.attachMention(m2);
    expect(mentionWrap.dataset.expanded).toBe("true");
    expect(mentionBar.querySelectorAll(".chat-mention-pill")).toHaveLength(2);

    mentionBar.querySelector<HTMLButtonElement>(".chat-mention-pill-remove")!.click();
    expect(mentionBar.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(1);
    const mentionSiblingFlip = animateMock.calls.filter(
      (call) =>
        call.el.classList.contains("chat-mention-pill") &&
        typeof call.keyframes[0]?.transform === "string" &&
        call.keyframes[0].transform.includes("translate3d(120px")
    );
    expect(mentionSiblingFlip).toHaveLength(1);

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const fakeWin = { closed: false } as unknown as Window;
    setActiveReaderHost(detachedDoc, fakeWin);

    expect(fileStrip.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    expect(mentionBar.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    expect(fileWrap.dataset.collapsibleState).toBe("expanded");
    expect(mentionWrap.dataset.collapsibleState).toBe("expanded");

    textFiles.cancelAnimations();
    cancelComposerStripMotion(mentionBar);
    expect(animateMock.calls.every((call) => call.cancelled || call.finished || !call.el.isConnected)).toBe(true);
  });

  it("面板拖拽缩放或减少动效时附件与引用芯片瞬时落位且不产生 FLIP 位移与退场幽灵", () => {
    const animateMock = installAnimateMock();
    restoreAnimate = animateMock.restore;
    const { input, imageWrap, imageStrip, mentionWrap, mentionBar, mentionMenu } = mountComposerTemplate();
    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");

    const images = createChatInputImages({
      strip: imageStrip,
      compress: vi.fn(async () => ({ part: { mime: "image/webp", data: "QQ" }, bytes: 10 })),
      onReject: vi.fn()
    });
    images.addFiles([new File([new Uint8Array([1])], "a.png", { type: "image/png" })]);
    expect(imageWrap.dataset.expanded).toBe("true");
    expect(imageWrap.dataset.collapsibleState).toBe("expanded");
    expect(animateMock.calls).toHaveLength(0);

    images.removeAt(0);
    expect(imageWrap.dataset.expanded).toBe("false");
    expect(imageWrap.dataset.collapsibleState).toBe("collapsed");
    expect(imageStrip.parentElement!.querySelectorAll('[data-biliscript-flip-ghost="1"]')).toHaveLength(0);
    expect(animateMock.calls).toHaveLength(0);

    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    stubMatchMedia(true);

    const mentionsUi = createChatAtMentionsUi({
      input,
      menu: mentionMenu,
      mentionBar,
      loadCandidates: vi.fn(async () => [])
    });
    mentionsUi.attachMention({
      id: "tab:9",
      category: "open-tab",
      categoryLabel: "标签页",
      label: "降级测试",
      target: "tab:9",
      searchText: "降级测试"
    });
    expect(mentionWrap.dataset.collapsibleState).toBe("expanded");
    expect(animateMock.calls).toHaveLength(0);
  });

  it("reader-chat.css 对四类条带、零延迟打字与全量降级规则满足契约且不引入瞬态模糊", () => {
    const css = readFileSync(join(process.cwd(), "packages/reader/src/styles/reader-chat.css"), "utf8");
    expect(css).toMatch(/\.chat-composer-strip\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-rows:\s*0fr;/);
    expect(css).toMatch(/\.chat-composer-strip\[data-expanded="true"\]\s*\{[\s\S]*?grid-template-rows:\s*1fr;/);
    expect(css).toMatch(/\.chat-composer-strip\[data-collapsible-state="expanded"\]\s*>\s*\.chat-composer-strip-inner\s*\{[\s\S]*?overflow:\s*visible;/);
    expect(css).toMatch(/\.chat-input-editor\[data-biliscript-shrinking="1"\]\s*\{[\s\S]*?overflow:\s*hidden;/);
    expect(css).not.toMatch(/\.chat-input-editor\s*\{[^}]*transition\s*:/);
    expect(css).not.toMatch(/#biliscript-reading-chat-input\s*\{[^}]*transition\s*:/);
    expect(css).not.toMatch(/\.chat-input-backdrop\s*\{[^}]*transition\s*:/);
    expect(css).not.toMatch(/\.chat-composer-strip[^{]*\{[^}]*filter\s*:\s*blur/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.chat-composer-strip,\s*\n\s*\.chat-composer-strip-inner/);
    expect(css).toMatch(/\[data-biliscript-script-resizing="1"\][\s\S]*?\.chat-composer-strip[\s\S]*?transition:\s*none;/);
    expect(css).toMatch(/\[data-biliscript-panel-resizing="1"\][\s\S]*?\.chat-composer-strip[\s\S]*?transition:\s*none;/);
  });
});
