// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UNDO_CAPSULE_BOTTOM_OFFSET_VAR,
  UNDO_CAPSULE_DEFAULT_BOTTOM_PX,
  UNDO_CAPSULE_DURATION_MS,
  createUndoCapsuleController,
  getPanelUndoController,
  invalidatePanelUndoAction,
  pushPanelUndoAction
} from "@biliscript/reader/ui/undo-capsule";
import {
  clearReaderUndoCapsule,
  computeReaderUndoBottomOffsetPx,
  ensureReaderUndoCapsule,
  invalidateReaderUndoAction,
  pushReaderUndoAction,
  resetReaderUndoControllerForTests,
  syncReaderUndoCapsuleHost,
  syncReaderUndoCapsuleLayout
} from "../../apps/extension/src/reader/undo-controller.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { transitionReaderShell } from "@biliscript/reader/state/page-state";
import {
  resetActiveReaderHost,
  setActiveReaderHost
} from "@biliscript/reader/shared/active-host";

function mockRect(
  el: HTMLElement,
  rect: { top: number; bottom: number; left?: number; right?: number; width?: number; height?: number }
): void {
  const height = rect.height ?? rect.bottom - rect.top;
  const left = rect.left ?? 0;
  const width = rect.width ?? 360;
  const right = rect.right ?? left + width;
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: left,
    y: rect.top,
    top: rect.top,
    bottom: rect.bottom,
    left,
    right,
    width,
    height,
    toJSON: () => ({})
  });
}

function buildReaderShellFixture(): {
  readingView: HTMLElement;
  settingsPanel: HTMLElement;
  subtitleBody: HTMLElement;
  followBtn: HTMLButtonElement;
  chatBody: HTMLElement;
  chatFooter: HTMLElement;
  noteDraftDrawer: HTMLElement;
  noteDraftFooter: HTMLElement;
} {
  const readingView = document.createElement("section");
  readingView.id = ids.readingView;
  readingView.className = "open reader-page";
  readingView.hidden = false;
  readingView.setAttribute("data-biliscript-reader-ready", "1");

  const panel = document.createElement("aside");
  panel.id = ids.readingScriptPanel;
  panel.className = "biliscript-reading-script-panel";

  const settingsPanel = document.createElement("section");
  settingsPanel.id = ids.readingSettingsPanel;
  settingsPanel.hidden = true;

  const subtitleBody = document.createElement("div");
  subtitleBody.id = ids.readingTabBodySubtitle;
  subtitleBody.className = "biliscript-reading-tab-body is-active";

  const followBtn = document.createElement("button");
  followBtn.id = ids.readingFollowBtn;
  followBtn.className = "biliscript-reading-follow-btn";
  subtitleBody.appendChild(followBtn);

  const chatBody = document.createElement("div");
  chatBody.id = ids.readingTabBodyChat;
  chatBody.className = "biliscript-reading-tab-body";

  const chatRoot = document.createElement("div");
  chatRoot.id = ids.readingChatRoot;
  chatRoot.className = "biliscript-reading-chat";

  const noteDraftDrawer = document.createElement("section");
  noteDraftDrawer.id = ids.readingChatNoteDraftDrawer;
  noteDraftDrawer.className = "chat-note-draft-drawer";
  noteDraftDrawer.hidden = true;

  const noteDraftFooter = document.createElement("div");
  noteDraftFooter.className = "chat-note-draft-footer";
  noteDraftDrawer.appendChild(noteDraftFooter);

  const chatFooter = document.createElement("footer");
  chatFooter.className = "chat-footer";

  chatRoot.appendChild(noteDraftDrawer);
  chatRoot.appendChild(chatFooter);
  chatBody.appendChild(chatRoot);

  panel.appendChild(settingsPanel);
  panel.appendChild(subtitleBody);
  panel.appendChild(chatBody);
  readingView.appendChild(panel);
  document.body.appendChild(readingView);

  return {
    readingView,
    settingsPanel,
    subtitleBody,
    followBtn,
    chatBody,
    chatFooter,
    noteDraftDrawer,
    noteDraftFooter
  };
}

describe("Undo capsule primitive and reader controller (#169 stage 1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    resetActiveReaderHost();
    resetReaderUndoControllerForTests();
    transitionReaderShell("open");
  });

  afterEach(() => {
    resetReaderUndoControllerForTests();
    resetActiveReaderHost();
    transitionReaderShell("closed");
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("mounts without stealing focus, announces via polite status region, and renders undo icon", () => {
    const host = document.createElement("div");
    const openerBtn = document.createElement("button");
    openerBtn.textContent = "Keep Focus";
    document.body.appendChild(openerBtn);
    document.body.appendChild(host);
    openerBtn.focus();

    const controller = createUndoCapsuleController({ mountHost: host });
    const onUndo = vi.fn();
    controller.push({ label: "已删除高亮", onUndo });

    expect(document.activeElement).toBe(openerBtn);
    expect(controller.isActive()).toBe(true);
    expect(controller.element.hidden).toBe(false);

    const status = controller.element.querySelector(".bs-undo-msg");
    expect(status?.getAttribute("role")).toBe("status");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toBe("已删除高亮");

    const svg = controller.element.querySelector(".bs-undo-ico svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("aria-hidden")).toBe("true");

    controller.destroy();
  });

  it("preempts active slot in place without DOM teardown and resets countdown", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const controller = createUndoCapsuleController({ mountHost: host });

    const finalizeFirst = vi.fn();
    const finalizeSecond = vi.fn();
    controller.push({
      label: "已删除会话 A",
      kind: "chat-session",
      targetKey: "a",
      onUndo: vi.fn(),
      onFinalize: finalizeFirst
    });

    const capsuleNode = controller.element;
    const firstCycle = capsuleNode.dataset.cd;

    vi.advanceTimersByTime(4500);
    expect(finalizeFirst).not.toHaveBeenCalled();

    controller.push({
      label: "已删除会话 B",
      kind: "chat-session",
      targetKey: "b",
      onUndo: vi.fn(),
      onFinalize: finalizeSecond
    });

    expect(finalizeFirst).toHaveBeenCalledTimes(1);
    expect(finalizeFirst).toHaveBeenCalledWith("preempted");
    expect(controller.element).toBe(capsuleNode);
    expect(capsuleNode.dataset.cd).not.toBe(firstCycle);
    expect(capsuleNode.querySelector(".bs-undo-msg")?.textContent).toBe(
      "已删除会话 B"
    );

    vi.advanceTimersByTime(5000);
    expect(controller.isActive()).toBe(true);
    expect(finalizeSecond).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(controller.isActive()).toBe(false);
    expect(finalizeSecond).toHaveBeenCalledTimes(1);
    expect(finalizeSecond).toHaveBeenCalledWith("timeout");

    controller.destroy();
  });

  it("pauses 6000ms countdown on hover and focusin, resuming only when both leave", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const controller = createUndoCapsuleController({ mountHost: host });
    const onFinalize = vi.fn();

    controller.push({
      label: "已清空笔记草稿",
      kind: "note-draft",
      onUndo: vi.fn(),
      onFinalize
    });

    vi.advanceTimersByTime(2000);
    controller.element.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false }));
    expect(controller.isPaused()).toBe(true);
    expect(controller.element.dataset.paused).toBe("1");

    vi.advanceTimersByTime(10000);
    expect(controller.isActive()).toBe(true);
    expect(onFinalize).not.toHaveBeenCalled();

    const actionBtn = controller.element.querySelector<HTMLButtonElement>(
      ".bs-undo-btn"
    );
    actionBtn?.focus();
    controller.element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));

    controller.element.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false }));
    expect(controller.isPaused()).toBe(true);

    vi.advanceTimersByTime(10000);
    expect(controller.isActive()).toBe(true);
    expect(onFinalize).not.toHaveBeenCalled();

    actionBtn?.blur();
    controller.element.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body })
    );
    expect(controller.isPaused()).toBe(false);
    expect(controller.element.dataset.paused).toBeUndefined();

    vi.advanceTimersByTime(3900);
    expect(controller.isActive()).toBe(true);

    vi.advanceTimersByTime(100);
    expect(controller.isActive()).toBe(false);
    expect(onFinalize).toHaveBeenCalledWith("timeout");

    controller.destroy();
  });

  it("executes undo atomically and blocks double-click re-entry", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const controller = createUndoCapsuleController({ mountHost: host });

    let resolveUndo: () => void = () => {};
    const onUndo = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveUndo = resolve;
        })
    );
    const onFinalize = vi.fn();

    controller.push({
      label: "已删除技能",
      kind: "slash-skill",
      onUndo,
      onFinalize
    });

    const actionBtn = controller.element.querySelector<HTMLButtonElement>(".bs-undo-btn")!;
    const firstCall = controller.triggerUndo();
    const secondCall = controller.triggerUndo();

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(true);
    expect(controller.element.hidden).toBe(false);
    expect(actionBtn.getAttribute("aria-busy")).toBe("true");
    expect(onFinalize).not.toHaveBeenCalled();

    resolveUndo();
    const [firstResult, secondResult] = await Promise.all([firstCall, secondCall]);
    expect(firstResult).toBe(true);
    expect(secondResult).toBe(false);
    expect(controller.isActive()).toBe(false);
    expect(actionBtn.getAttribute("aria-busy")).toBeNull();

    vi.advanceTimersByTime(UNDO_CAPSULE_DURATION_MS + 1000);
    expect(onFinalize).not.toHaveBeenCalled();

    controller.destroy();
  });

  it("keeps capsule visible with failure feedback on async undo error and allows retry", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onUndoError = vi.fn();
    const controller = createUndoCapsuleController({ mountHost: host, onUndoError });

    let shouldFail = true;
    const onUndo = vi.fn(async () => {
      if (shouldFail) throw new Error("storage busy");
    });

    controller.push({ label: "已删除技能", kind: "slash-skill", onUndo });
    const actionBtn = controller.element.querySelector<HTMLButtonElement>(".bs-undo-btn")!;
    const statusEl = controller.element.querySelector<HTMLElement>(".bs-undo-msg")!;

    expect(await controller.triggerUndo()).toBe(false);
    expect(onUndoError).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(true);
    expect(controller.element.hidden).toBe(false);
    expect(actionBtn.disabled).toBe(false);
    expect(actionBtn.getAttribute("aria-busy")).toBeNull();
    expect(statusEl.textContent).toBe("撤销失败，请重试");

    shouldFail = false;
    expect(await controller.triggerUndo()).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(2);
    expect(controller.isActive()).toBe(false);

    controller.destroy();
  });

  it("supports conflict invalidation by metadata filter and custom predicate", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const controller = createUndoCapsuleController({ mountHost: host });

    const onFinalize = vi.fn();
    controller.push({
      label: "已清空笔记草稿",
      kind: "note-draft",
      videoKey: "bv1abc",
      targetKey: "draft-1",
      onUndo: vi.fn(),
      onFinalize
    });

    expect(controller.invalidate({ kind: "subtitle-highlight" })).toBe(false);
    expect(controller.invalidate({ kind: "note-draft", videoKey: "bv1other" })).toBe(false);
    expect(controller.isActive()).toBe(true);

    expect(controller.invalidate({ kind: "note-draft", videoKey: "bv1abc" })).toBe(true);
    expect(controller.isActive()).toBe(false);
    expect(onFinalize).toHaveBeenCalledWith("invalidated");

    const onFinalizePred = vi.fn();
    controller.push({
      label: "已删除高亮",
      kind: "subtitle-highlight",
      scopeKey: "sub:12",
      onUndo: vi.fn(),
      onFinalize: onFinalizePred
    });
    expect(controller.invalidate((action) => action.scopeKey === "sub:12")).toBe(true);
    expect(onFinalizePred).toHaveBeenCalledWith("invalidated");

    controller.destroy();
  });

  it("enforces Ctrl/Cmd+Z shortcut guards and never intercepts Escape", async () => {
    const fixture = buildReaderShellFixture();
    ensureReaderUndoCapsule(fixture.readingView);

    const onUndo = vi.fn();
    pushReaderUndoAction({ label: "已删除高亮", kind: "subtitle-highlight", onUndo });

    const escapeEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    document.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const inputUndo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    input.dispatchEvent(inputUndo);
    expect(inputUndo.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    const select = document.createElement("select");
    document.body.appendChild(select);
    select.focus();
    const selectUndo = new KeyboardEvent("keydown", {
      key: "z",
      metaKey: true,
      bubbles: true,
      cancelable: true
    });
    select.dispatchEvent(selectUndo);
    expect(selectUndo.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const editableChild = document.createElement("span");
    editable.appendChild(editableChild);
    document.body.appendChild(editable);
    const editableUndo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    editableChild.dispatchEvent(editableUndo);
    expect(editableUndo.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    select.blur();
    const modalHost = document.createElement("div");
    modalHost.className = "confirm-dialog-host";
    fixture.readingView.appendChild(modalHost);
    const modalBlocked = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(modalBlocked);
    expect(modalBlocked.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();
    modalHost.remove();

    const shiftUndo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(shiftUndo);
    expect(shiftUndo.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    const validUndo = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(validUndo);
    expect(validUndo.defaultPrevented).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("computes dynamic bottom offset above chat composer, note draft footer, and subtitle follow pill", () => {
    const fixture = buildReaderShellFixture();
    mockRect(fixture.readingView, { top: 0, bottom: 700, height: 700 });
    mockRect(fixture.chatFooter, { top: 560, bottom: 684, height: 124 });
    mockRect(fixture.noteDraftFooter, { top: 632, bottom: 684, height: 52 });
    mockRect(fixture.followBtn, { top: 646, bottom: 686, height: 40 });

    expect(computeReaderUndoBottomOffsetPx(fixture.readingView)).toBe(
      UNDO_CAPSULE_DEFAULT_BOTTOM_PX
    );

    fixture.readingView.setAttribute("data-biliscript-reader-follow", "manual");
    expect(computeReaderUndoBottomOffsetPx(fixture.readingView)).toBe(66);

    fixture.subtitleBody.classList.remove("is-active");
    fixture.chatBody.classList.add("is-active");
    expect(computeReaderUndoBottomOffsetPx(fixture.readingView)).toBe(152);

    fixture.noteDraftDrawer.hidden = false;
    expect(computeReaderUndoBottomOffsetPx(fixture.readingView)).toBe(80);

    fixture.settingsPanel.hidden = false;
    expect(computeReaderUndoBottomOffsetPx(fixture.readingView)).toBe(
      UNDO_CAPSULE_DEFAULT_BOTTOM_PX
    );

    fixture.settingsPanel.hidden = true;
    fixture.noteDraftDrawer.hidden = true;
    const ctrl = ensureReaderUndoCapsule(fixture.readingView);
    pushPanelUndoAction({ label: "已删除对话", onUndo: vi.fn() });
    syncReaderUndoCapsuleLayout();
    expect(ctrl?.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("152px");
    expect(getPanelUndoController()).toBe(ctrl);
    expect(invalidatePanelUndoAction()).toBe(true);
  });

  it("survives cross-document detached window reparenting and clears only on shell exit", () => {
    const fixture = buildReaderShellFixture();
    const ctrl = ensureReaderUndoCapsule(fixture.readingView);
    const onUndo = vi.fn();
    const onFinalize = vi.fn();

    pushReaderUndoAction({
      label: "已删除历史会话",
      kind: "chat-session",
      videoKey: "bv1videoA",
      onUndo,
      onFinalize
    });

    vi.advanceTimersByTime(2000);

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = {
      closed: false,
      document: detachedDoc,
      requestAnimationFrame: (cb: FrameRequestCallback) => window.requestAnimationFrame(cb),
      cancelAnimationFrame: (id: number) => window.cancelAnimationFrame(id),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      getComputedStyle: (el: Element) => window.getComputedStyle(el)
    };
    Object.defineProperty(detachedDoc, "defaultView", {
      value: detachedWin,
      configurable: true
    });

    const adoptedView = detachedDoc.adoptNode(fixture.readingView);
    detachedDoc.body.appendChild(adoptedView);
    setActiveReaderHost(detachedDoc, detachedWin as unknown as Window);
    syncReaderUndoCapsuleHost();

    expect(ctrl?.isActive()).toBe(true);
    expect(ctrl?.element.ownerDocument).toBe(detachedDoc);
    expect(ctrl?.element.style.getPropertyValue("--u-o")).toBe("-2000ms");

    const openerKeydown = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    document.dispatchEvent(openerKeydown);
    expect(openerKeydown.defaultPrevented).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();

    const detachedKeydown = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    });
    detachedDoc.dispatchEvent(detachedKeydown);
    expect(detachedKeydown.defaultPrevented).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onFinalize).not.toHaveBeenCalled();

    const finalizeOnExit = vi.fn();
    pushReaderUndoAction({
      label: "待退出清理",
      onUndo: vi.fn(),
      onFinalize: finalizeOnExit
    });
    clearReaderUndoCapsule();
    expect(ctrl?.isActive()).toBe(false);
    expect(finalizeOnExit).toHaveBeenCalledWith("dismissed");

    expect(invalidateReaderUndoAction()).toBe(false);
  });
});
