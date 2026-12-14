import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

let createChatSurfaceStack: typeof import("../../packages/reader/src/reader/chat-popovers.js").createChatSurfaceStack;
let ids: typeof import("../../packages/reader/src/reader/state.js").ids;

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  const module = await import("../../packages/reader/src/reader/chat-popovers.js");
  createChatSurfaceStack = module.createChatSurfaceStack;
  ids = (await import("../../packages/reader/src/reader/state.js")).ids;
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function createFakeAnimation() {
  const listeners = new Map<string, Set<EventListener>>();
  const anim = {
    addEventListener: vi.fn((type: string, cb: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    cancel: vi.fn(() => {
      listeners.get("cancel")?.forEach((cb) => cb(new Event("cancel")));
      listeners.clear();
    }),
    finish: () => {
      listeners.get("finish")?.forEach((cb) => cb(new Event("finish")));
      listeners.clear();
    }
  };
  return anim;
}

function makeStackHarness() {
  const container = document.createElement("div");
  document.body.appendChild(container);

  const chatMessages = document.createElement("main");
  chatMessages.className = "chat-messages";

  const historyPopover = document.createElement("section");
  historyPopover.id = ids.readingChatHistoryPopover;
  historyPopover.className = "chat-history-popover";
  historyPopover.hidden = true;
  const historyTitle = document.createElement("span");
  historyTitle.className = "chat-history-popover-title";
  const historyBackBtn = document.createElement("button");
  historyBackBtn.id = ids.readingChatHistoryBackBtn;
  historyPopover.append(historyTitle, historyBackBtn);

  const noteDraftDrawer = document.createElement("section");
  noteDraftDrawer.id = ids.readingChatNoteDraftDrawer;
  noteDraftDrawer.className = "chat-note-draft-drawer";
  noteDraftDrawer.hidden = true;
  const noteDraftTitle = document.createElement("span");
  noteDraftTitle.className = "chat-note-draft-title";
  const noteDraftBackBtn = document.createElement("button");
  noteDraftBackBtn.id = ids.readingChatNoteDraftBackBtn;
  noteDraftDrawer.append(noteDraftTitle, noteDraftBackBtn);

  const historyBtn = document.createElement("button");
  historyBtn.id = ids.readingChatHistoryBtn;
  const noteDraftBtn = document.createElement("button");
  noteDraftBtn.id = ids.readingChatNoteDraftBtn;
  const modelChipBtn = document.createElement("button");
  modelChipBtn.id = ids.readingChatModelChip;
  const modelPanel = document.createElement("div");
  modelPanel.id = ids.readingChatModelPanel;
  modelPanel.hidden = true;
  const moreBtn = document.createElement("button");
  moreBtn.id = ids.readingChatMoreBtn;
  const moreMenu = document.createElement("div");
  moreMenu.id = ids.readingChatMoreMenu;
  moreMenu.hidden = true;
  const moreFirstItem = document.createElement("button");
  moreFirstItem.className = "biliscript-reading-chat-more-item";
  moreMenu.appendChild(moreFirstItem);

  const toolsBtn = document.createElement("button");
  toolsBtn.id = ids.readingChatToolsBtn;
  const toolsMenu = document.createElement("div");
  toolsMenu.id = ids.readingChatToolsMenu;
  toolsMenu.hidden = true;
  const noteBarAccordion = document.createElement("div");
  noteBarAccordion.className = "chat-tools-note-accordion";
  const noteBarToggle = document.createElement("button");
  noteBarAccordion.appendChild(noteBarToggle);
  toolsMenu.appendChild(noteBarAccordion);

  const input = document.createElement("textarea");
  input.id = ids.readingChatInput;
  const slashMenu = document.createElement("div");
  slashMenu.id = ids.readingChatSlashMenu;
  slashMenu.hidden = true;
  const mentionMenu = document.createElement("div");
  mentionMenu.id = ids.readingChatMentionMenu;
  mentionMenu.hidden = true;

  container.append(
    historyPopover,
    noteDraftDrawer,
    chatMessages,
    historyBtn,
    noteDraftBtn,
    modelChipBtn,
    modelPanel,
    moreBtn,
    moreMenu,
    toolsBtn,
    toolsMenu,
    input,
    slashMenu,
    mentionMenu
  );

  let noteBarOpen = false;
  let slashOpen = false;
  let mentionOpen = false;

  const hooks = {
    onHistoryOpen: vi.fn(),
    onHistoryClose: vi.fn(),
    onHistoryExitDone: vi.fn(),
    exitLiveHistoryDetail: vi.fn(() => false),
    onNoteDraftClose: vi.fn(),
    onModelOpen: vi.fn(),
    onToolsOpen: vi.fn(),
    onNoteBarClose: vi.fn(({ restoreFocus }: { restoreFocus?: boolean }) => {
      noteBarOpen = false;
      if (restoreFocus) noteBarToggle.focus({ preventScroll: true });
      return true;
    }),
    onSlashClose: vi.fn(() => {
      slashOpen = false;
      slashMenu.hidden = true;
      return true;
    }),
    onMentionClose: vi.fn(() => {
      mentionOpen = false;
      mentionMenu.hidden = true;
      return true;
    })
  };

  const stack = createChatSurfaceStack();
  stack.register({
    id: "note-draft",
    kind: "sheet",
    element: noteDraftDrawer,
    trigger: noteDraftBtn,
    triggerActiveClass: "is-active",
    escPriority: 60,
    sheetTitleSelector: ".chat-note-draft-title",
    dismissOnOutsideClick: false,
    openFocusTarget: noteDraftBackBtn,
    exitFocusTarget: noteDraftBtn,
    onClose: hooks.onNoteDraftClose
  });
  stack.register({
    id: "mention-menu",
    kind: "inline-menu",
    escPriority: 50,
    isOpen: () => mentionOpen,
    containsTarget: (target) => mentionMenu.contains(target) || input.contains(target),
    onOpen: () => {
      mentionOpen = true;
      mentionMenu.hidden = false;
    },
    onClose: hooks.onMentionClose
  });
  stack.register({
    id: "slash-menu",
    kind: "inline-menu",
    escPriority: 45,
    isOpen: () => slashOpen,
    containsTarget: (target) => slashMenu.contains(target) || input.contains(target),
    onOpen: () => {
      slashOpen = true;
      slashMenu.hidden = false;
    },
    onClose: hooks.onSlashClose
  });
  stack.register({
    id: "note-bar",
    kind: "inline-menu",
    parentId: "tools",
    escPriority: 35,
    isOpen: () => noteBarOpen,
    containsTarget: (target) => noteBarAccordion.contains(target),
    onOpen: () => {
      noteBarOpen = true;
    },
    onClose: hooks.onNoteBarClose
  });
  stack.register({
    id: "history",
    kind: "sheet",
    element: historyPopover,
    trigger: historyBtn,
    escPriority: 30,
    sheetTitleSelector: ".chat-history-popover-title",
    openFocusTarget: historyBackBtn,
    exitFocusTarget: moreBtn,
    inputFocusTarget: input,
    outsideClickFocus: "trigger",
    onOpen: hooks.onHistoryOpen,
    onClose: hooks.onHistoryClose,
    onExitAnimationDone: hooks.onHistoryExitDone,
    onEscape: () => hooks.exitLiveHistoryDetail()
  });
  stack.register({
    id: "model",
    kind: "popover",
    element: modelPanel,
    trigger: modelChipBtn,
    triggerActiveClass: "is-open",
    syncTriggerPopupAria: true,
    escPriority: 25,
    onOpen: hooks.onModelOpen
  });
  stack.register({
    id: "more",
    kind: "popover",
    element: moreMenu,
    trigger: moreBtn,
    triggerActiveClass: "is-active",
    escPriority: 20,
    openFocusTarget: () =>
      moreMenu.querySelector<HTMLElement>(
        ".biliscript-reading-chat-more-item:not([hidden]), button:not([hidden]), input:not([hidden])"
      )
  });
  stack.register({
    id: "tools",
    kind: "popover",
    element: toolsMenu,
    trigger: toolsBtn,
    triggerActiveClass: "is-open",
    escPriority: 15,
    onOpen: hooks.onToolsOpen
  });

  return {
    stack,
    hooks,
    els: {
      container,
      chatMessages,
      historyPopover,
      historyBackBtn,
      noteDraftDrawer,
      noteDraftBackBtn,
      historyBtn,
      noteDraftBtn,
      modelChipBtn,
      modelPanel,
      moreBtn,
      moreMenu,
      moreFirstItem,
      toolsBtn,
      toolsMenu,
      noteBarAccordion,
      noteBarToggle,
      input,
      slashMenu,
      mentionMenu
    }
  };
}

describe("createChatSurfaceStack：三类浮层互斥与父子级联", () => {
  it("打开任一 sheet / popover / inline-menu 自动互斥关闭其余非祖先浮层，不抢回旧浮层焦点", () => {
    const { stack, hooks, els } = makeStackHarness();

    stack.toggle("model");
    expect(stack.isOpen("model")).toBe(true);
    expect(hooks.onModelOpen).toHaveBeenCalledTimes(1);
    expect(els.modelChipBtn.classList.contains("is-open")).toBe(true);
    expect(els.modelChipBtn.getAttribute("aria-haspopup")).toBe("true");
    expect(els.modelChipBtn.getAttribute("aria-controls")).toBe(els.modelPanel.id);
    expect(els.modelChipBtn.getAttribute("aria-expanded")).toBe("true");

    stack.open("slash-menu");
    expect(stack.isOpen("slash-menu")).toBe(true);
    expect(stack.isOpen("model")).toBe(false);
    expect(els.modelChipBtn.classList.contains("is-open")).toBe(false);
    expect(document.activeElement).not.toBe(els.modelChipBtn);

    stack.open("note-draft");
    expect(stack.isOpen("note-draft")).toBe(true);
    expect(stack.isOpen("slash-menu")).toBe(false);
    expect(document.activeElement).toBe(els.noteDraftBackBtn);

    stack.open("history");
    expect(stack.isOpen("history")).toBe(true);
    expect(stack.isOpen("note-draft")).toBe(false);
    expect(hooks.onNoteDraftClose).toHaveBeenCalledTimes(1);
    expect(hooks.onHistoryOpen).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(els.historyBackBtn);

    stack.open("history");
    expect(hooks.onHistoryOpen).toHaveBeenCalledTimes(2);
  });

  it("父子浮层（tools -> note-bar）：打开子菜单保持父菜单开启，关闭父菜单级联收起子菜单", () => {
    const { stack, els } = makeStackHarness();

    stack.toggle("tools");
    expect(stack.isOpen("tools")).toBe(true);
    expect(els.toolsBtn.getAttribute("aria-expanded")).toBe("true");
    expect(els.toolsBtn.classList.contains("is-open")).toBe(true);

    stack.open("note-bar");
    expect(stack.isOpen("tools")).toBe(true);
    expect(stack.isOpen("note-bar")).toBe(true);

    stack.toggle("more");
    expect(stack.isOpen("more")).toBe(true);
    expect(stack.isOpen("tools")).toBe(false);
    expect(stack.isOpen("note-bar")).toBe(false);
    expect(document.activeElement).toBe(els.moreFirstItem);
  });

  it("重复关闭幂等：onClose 仅在由开转关时结算一次；toggle 传参事件被 stopPropagation", () => {
    const { stack, hooks } = makeStackHarness();
    const ev = new MouseEvent("click", { bubbles: true });
    const stopSpy = vi.spyOn(ev, "stopPropagation");

    expect(stack.toggle("history", ev)).toBe(true);
    expect(stopSpy).toHaveBeenCalledTimes(1);

    stack.close("history", { focus: "none" });
    stack.close("history", { focus: "none" });
    expect(hooks.onHistoryClose).toHaveBeenCalledTimes(1);
  });
});

describe("createChatSurfaceStack：共享水平 sheet 过渡与 inert 清理", () => {
  it("sheet 退场挂 data-biliscript-closing 与 inert，排除同类 sheet 仅推动可见兄弟，结束后彻底清理", () => {
    const { stack, hooks, els } = makeStackHarness();
    const anims: ReturnType<typeof createFakeAnimation>[] = [];
    const animatedEls: HTMLElement[] = [];

    for (const node of [els.historyPopover, els.noteDraftDrawer, els.chatMessages]) {
      node.animate = vi.fn(() => {
        const anim = createFakeAnimation();
        anims.push(anim);
        animatedEls.push(node);
        return anim as unknown as Animation;
      }) as unknown as HTMLElement["animate"];
    }

    stack.open("history");
    expect(els.historyPopover.hidden).toBe(false);
    expect(els.historyPopover.inert).toBe(false);
    expect(els.historyPopover.hasAttribute("data-biliscript-closing")).toBe(false);

    animatedEls.length = 0;
    anims.length = 0;
    stack.close("history", { focus: "input" });

    expect(els.historyPopover.hidden).toBe(true);
    expect(els.historyPopover.getAttribute("data-biliscript-closing")).toBe("1");
    expect(els.historyPopover.inert).toBe(true);
    expect(animatedEls).toContain(els.historyPopover);
    expect(animatedEls).toContain(els.chatMessages);
    expect(animatedEls).not.toContain(els.noteDraftDrawer);
    expect(document.activeElement).toBe(els.input);
    expect(hooks.onHistoryExitDone).not.toHaveBeenCalled();

    anims.forEach((anim) => anim.finish());
    expect(els.historyPopover.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(els.historyPopover.inert).toBe(false);
    expect(hooks.onHistoryExitDone).toHaveBeenCalledTimes(1);
  });

  it("sheet 退场动画途中立即打开另一 sheet：旧 sheet 的 closing 与 inert 被同步清理", () => {
    const { stack, hooks, els } = makeStackHarness();
    for (const node of [els.historyPopover, els.noteDraftDrawer, els.chatMessages]) {
      node.animate = vi.fn(() => createFakeAnimation() as unknown as Animation) as unknown as HTMLElement["animate"];
    }

    stack.open("history");
    stack.close("history", { focus: "none" });
    expect(els.historyPopover.inert).toBe(true);
    expect(els.historyPopover.getAttribute("data-biliscript-closing")).toBe("1");

    stack.open("note-draft");
    expect(els.historyPopover.inert).toBe(false);
    expect(els.historyPopover.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(hooks.onHistoryExitDone).toHaveBeenCalledTimes(1);
    expect(els.noteDraftDrawer.hidden).toBe(false);
  });
});

describe("createChatSurfaceStack：Esc 优先级链、外点关闭与作用域清理", () => {
  it("Esc 按优先级逐层结算，支持 history 伴看详情先回退，确认框 Esc 不穿透", async () => {
    document.body.innerHTML = `<div id="${ids.readingView}"><section id="${ids.readingSettingsPanel}"></section></div>`;
    const { stack, hooks, els } = makeStackHarness();

    stack.open("tools");
    stack.open("note-bar");
    expect(stack.handleEscapeKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(true);
    expect(stack.isOpen("note-bar")).toBe(false);
    expect(stack.isOpen("tools")).toBe(true);
    expect(document.activeElement).toBe(els.noteBarToggle);

    expect(stack.handleEscapeKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(true);
    expect(stack.isOpen("tools")).toBe(false);
    expect(document.activeElement).toBe(els.toolsBtn);

    hooks.exitLiveHistoryDetail.mockReturnValueOnce(true).mockReturnValueOnce(false);
    stack.open("history");
    expect(stack.handleEscapeKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(true);
    expect(stack.isOpen("history")).toBe(true);

    const winHandler = (event: KeyboardEvent) => {
      stack.handleEscapeKey(event);
    };
    window.addEventListener("keydown", winHandler);
    try {
      const { confirmDialog } = await import("../../packages/reader/src/ui/confirm-dialog.js");
      const pending = confirmDialog({ message: "确认清空" });
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await expect(pending).resolves.toBe(false);
      expect(stack.isOpen("history")).toBe(true);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(stack.isOpen("history")).toBe(false);
      expect(document.activeElement).toBe(els.moreBtn);
    } finally {
      window.removeEventListener("keydown", winHandler);
    }

    expect(stack.handleEscapeKey(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(false);
  });

  it("外点关闭：点内/触发键不关；点 tools 内部外于 note-bar 仅关 note-bar；点最外层同步收起父子；note-draft 不受外点影响", () => {
    const { stack, els } = makeStackHarness();
    const outside = document.createElement("div");
    document.body.appendChild(outside);

    stack.open("tools");
    stack.open("note-bar");
    stack.handleOutsideClick({ target: els.noteBarToggle } as unknown as MouseEvent);
    expect(stack.isOpen("note-bar")).toBe(true);
    expect(stack.isOpen("tools")).toBe(true);

    stack.handleOutsideClick({ target: els.toolsMenu } as unknown as MouseEvent);
    expect(stack.isOpen("note-bar")).toBe(false);
    expect(stack.isOpen("tools")).toBe(true);

    stack.open("note-bar");
    stack.handleOutsideClick({ target: outside } as unknown as MouseEvent);
    expect(stack.isOpen("note-bar")).toBe(false);
    expect(stack.isOpen("tools")).toBe(false);

    stack.open("history");
    stack.handleOutsideClick({ target: els.historyBtn } as unknown as MouseEvent);
    expect(stack.isOpen("history")).toBe(true);
    stack.handleOutsideClick({ target: document } as unknown as MouseEvent);
    expect(stack.isOpen("history")).toBe(false);
    expect(document.activeElement).toBe(els.moreBtn);

    stack.open("note-draft");
    stack.handleOutsideClick({ target: outside } as unknown as MouseEvent);
    expect(stack.isOpen("note-draft")).toBe(true);
  });

  it("closeAll 作用域：host-change 仅收起瞬态菜单与弹层保留 sheet；all / new-chat 全量收起且不抢焦", () => {
    const { stack, els } = makeStackHarness();
    const outsider = document.createElement("button");
    document.body.appendChild(outsider);
    outsider.focus();

    stack.open("tools");
    stack.open("note-bar");
    els.historyPopover.hidden = false;

    stack.closeAll("host-change");
    expect(stack.isOpen("tools")).toBe(false);
    expect(stack.isOpen("note-bar")).toBe(false);
    expect(stack.isOpen("history")).toBe(true);
    expect(document.activeElement).toBe(outsider);

    stack.open("slash-menu");
    els.noteDraftDrawer.hidden = false;
    stack.closeAll("new-chat");
    expect(stack.isOpen("slash-menu")).toBe(false);
    expect(stack.isOpen("note-draft")).toBe(false);
    expect(stack.isOpen("history")).toBe(false);
    expect(document.activeElement).toBe(outsider);
  });
});

describe("createChatSurfaceStack：菜单弹层触发动效与逻辑同步/视觉异步退场", () => {
  it("popover 关闭同步落 hidden/aria-expanded/焦点，视觉退场挂 data-biliscript-closing 与 inert 并在结束清理", () => {
    const { stack, els } = makeStackHarness();
    const anims: ReturnType<typeof createFakeAnimation>[] = [];
    for (const node of [els.modelPanel, els.toolsMenu, els.moreMenu]) {
      node.animate = vi.fn(() => {
        const anim = createFakeAnimation();
        anims.push(anim);
        return anim as unknown as Animation;
      }) as unknown as HTMLElement["animate"];
    }

    stack.toggle("model");
    expect(els.modelPanel.hidden).toBe(false);
    expect(els.modelChipBtn.getAttribute("aria-expanded")).toBe("true");
    expect(anims.length).toBe(1);

    stack.close("model", { restoreFocus: true, reason: "toggle" });
    expect(els.modelPanel.hidden).toBe(true);
    expect(els.modelChipBtn.getAttribute("aria-expanded")).toBe("false");
    expect(els.modelChipBtn.classList.contains("is-open")).toBe(false);
    expect(document.activeElement).toBe(els.modelChipBtn);
    expect(els.modelPanel.getAttribute("data-biliscript-closing")).toBe("1");
    expect(els.modelPanel.inert).toBe(true);
    expect(anims.length).toBe(2);

    anims[1]!.finish();
    expect(els.modelPanel.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(els.modelPanel.inert).toBe(false);
  });

  it("菜单弹层退场途中快速重开或互斥切换：无残留 closing/inert，互斥旧弹层快速让位", () => {
    const { stack, els } = makeStackHarness();
    const modelAnims: ReturnType<typeof createFakeAnimation>[] = [];
    const toolsAnims: ReturnType<typeof createFakeAnimation>[] = [];
    els.modelPanel.animate = vi.fn(() => {
      const anim = createFakeAnimation();
      modelAnims.push(anim);
      return anim as unknown as Animation;
    }) as unknown as HTMLElement["animate"];
    els.toolsMenu.animate = vi.fn(() => {
      const anim = createFakeAnimation();
      toolsAnims.push(anim);
      return anim as unknown as Animation;
    }) as unknown as HTMLElement["animate"];

    stack.open("model");
    stack.close("model", { focus: "none" });
    expect(els.modelPanel.getAttribute("data-biliscript-closing")).toBe("1");
    expect(els.modelPanel.inert).toBe(true);

    stack.open("model");
    expect(els.modelPanel.hidden).toBe(false);
    expect(els.modelPanel.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(els.modelPanel.inert).toBe(false);
    expect(els.modelChipBtn.getAttribute("aria-expanded")).toBe("true");

    stack.open("tools");
    expect(els.toolsMenu.hidden).toBe(false);
    expect(els.toolsBtn.getAttribute("aria-expanded")).toBe("true");
    expect(els.modelPanel.hidden).toBe(true);
    expect(els.modelChipBtn.getAttribute("aria-expanded")).toBe("false");
    expect(els.modelPanel.getAttribute("data-biliscript-closing")).toBe("1");
    expect(els.modelPanel.inert).toBe(true);

    modelAnims.at(-1)!.finish();
    expect(els.modelPanel.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(els.modelPanel.inert).toBe(false);
    expect(toolsAnims.length).toBe(1);
  });

  it("打开/切换/关闭 history 与 note-draft 抽屉同步维护显式状态属性，不误清已开互斥抽屉", () => {
    const { stack, els } = makeStackHarness();
    const scriptPanel = document.createElement("aside");
    scriptPanel.className = "biliscript-reading-script-panel";
    els.container.className = "biliscript-reading-chat";
    scriptPanel.appendChild(els.container);
    document.body.appendChild(scriptPanel);

    const sheetAnims: ReturnType<typeof createFakeAnimation>[] = [];
    for (const node of [els.historyPopover, els.noteDraftDrawer, els.chatMessages]) {
      node.animate = vi.fn(() => {
        const anim = createFakeAnimation();
        sheetAnims.push(anim);
        return anim as unknown as Animation;
      }) as unknown as HTMLElement["animate"];
    }

    expect(els.container.getAttribute("data-chat-active-sheet")).toBeNull();
    expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBeNull();

    stack.open("history");
    expect(els.container.getAttribute("data-chat-active-sheet")).toBe("history");
    expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBe("1");

    stack.close("note-draft", { focus: "none" });
    expect(els.container.getAttribute("data-chat-active-sheet")).toBe("history");
    expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBe("1");

    stack.open("note-draft");
    expect(els.container.getAttribute("data-chat-active-sheet")).toBe("note-draft");
    expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBe("1");

    stack.close("note-draft", { focus: "none" });
    expect(els.container.getAttribute("data-chat-active-sheet")).toBeNull();
    expect(scriptPanel.getAttribute("data-chat-sheet-open")).toBeNull();
    expect(els.noteDraftDrawer.getAttribute("data-biliscript-closing")).toBe("1");

    sheetAnims.forEach((anim) => anim.finish());
    expect(els.noteDraftDrawer.hasAttribute("data-biliscript-closing")).toBe(false);
  });
});
