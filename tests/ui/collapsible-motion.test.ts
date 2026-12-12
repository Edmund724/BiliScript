import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeReaderSettingsMode, openReaderSettingsMode } from "../../apps/extension/src/reader/settings-mode.js";
import { resetActiveReaderHost, setActiveReaderHost } from "../../apps/extension/src/shared/active-host.js";
import {
  createCollapsibleController,
  setCollapsibleInert,
  type CollapsiblePhase
} from "../../apps/extension/src/ui/collapsible-motion.js";
import { bindSettingsCollapsibles } from "../../apps/extension/src/ui/settings/collapsibles.js";
import { collectElements } from "../../apps/extension/src/ui/settings/elements.js";
import { buildSettingsHtml } from "../../apps/extension/src/ui/settings-panel-html.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

function dispatchTransitionEvent(
  target: EventTarget,
  type: "transitionend" | "transitioncancel",
  propertyName: string
): void {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: propertyName });
  target.dispatchEvent(event);
}

function mockWindowMatchMedia(
  win: Window,
  matchedQueries: ReadonlySet<string>
): void {
  Object.defineProperty(win, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: matchedQueries.has(query),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    })
  });
}

function createCollapsibleDom(doc: Document = document) {
  const view = doc.createElement("div");
  view.id = "biliscript-reading-view";
  const card = doc.createElement("div");
  card.className = "biliscript-set-card biliscript-set-collapsible";
  card.setAttribute("data-settings-collapsible", "demo");

  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.setAttribute("aria-expanded", "false");

  const body = doc.createElement("div");
  body.className = "biliscript-collapsible-body biliscript-collapsible-shell";
  const inner = doc.createElement("div");
  inner.className = "biliscript-collapsible-inner";
  const content = doc.createElement("div");
  content.className = "biliscript-collapsible-content";
  const textarea = doc.createElement("textarea");

  content.appendChild(textarea);
  inner.appendChild(content);
  body.appendChild(inner);
  card.append(trigger, body);
  view.appendChild(card);
  doc.body.appendChild(view);

  return { view, card, trigger, body, inner, content, textarea };
}

describe("平滑折叠原语（collapsible-motion）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    document.documentElement.removeAttribute("data-palette");
    mockWindowMatchMedia(window, new Set());
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    document.documentElement.removeAttribute("data-biliscript-reduce-transparency");
    document.documentElement.removeAttribute("data-palette");
  });

  it("初始化与展开/收起严格同步 aria-expanded、inert/aria-hidden 与状态机，并忽略子元素无关 transitionend", () => {
    const { card, trigger, body, content, textarea } = createCollapsibleDom();
    const phases: Array<{ expanded: boolean; phase: CollapsiblePhase }> = [];

    const controller = createCollapsibleController({
      container: card,
      trigger,
      body,
      initialExpanded: false,
      fallbackDurationMs: 360,
      onStateChange: (expanded, phase) => phases.push({ expanded, phase })
    });

    expect(controller.isExpanded()).toBe(false);
    expect(controller.getPhase()).toBe("collapsed");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(body.hasAttribute("inert")).toBe(true);
    expect(body.inert).toBe(true);
    expect(body.getAttribute("aria-hidden")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(card.dataset.expanded).toBe("false");
    expect(body.dataset.collapsibleState).toBe("collapsed");

    controller.setExpanded(true);
    expect(controller.isExpanded()).toBe(true);
    expect(controller.getPhase()).toBe("expanding");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(body.hasAttribute("inert")).toBe(false);
    expect(body.inert).toBe(false);
    expect(body.getAttribute("aria-hidden")).toBeNull();
    expect(body.dataset.collapsibleState).toBe("expanding");

    dispatchTransitionEvent(content, "transitionend", "opacity");
    dispatchTransitionEvent(body, "transitionend", "opacity");
    expect(controller.getPhase()).toBe("expanding");

    dispatchTransitionEvent(body, "transitionend", "grid-template-rows");
    expect(controller.getPhase()).toBe("expanded");
    expect(card.dataset.collapsibleState).toBe("expanded");
    expect(body.dataset.collapsibleState).toBe("expanded");

    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    controller.setExpanded(false);
    expect(controller.isExpanded()).toBe(false);
    expect(controller.getPhase()).toBe("collapsing");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(body.hasAttribute("inert")).toBe(true);
    expect(body.inert).toBe(true);
    expect(body.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).not.toBe(textarea);

    vi.advanceTimersByTime(360);
    expect(controller.getPhase()).toBe("collapsed");
    expect(body.dataset.collapsibleState).toBe("collapsed");

    expect(phases).toEqual([
      { expanded: true, phase: "expanding" },
      { expanded: true, phase: "expanded" },
      { expanded: false, phase: "collapsing" },
      { expanded: false, phase: "collapsed" }
    ]);

    controller.destroy();
  });

  it("快速连点切换不会卡死或被陈旧过渡事件污染最终态", () => {
    const { card, trigger, body } = createCollapsibleDom();
    const controller = createCollapsibleController({
      container: card,
      trigger,
      body,
      fallbackDurationMs: 320
    });

    expect(controller.toggle()).toBe(true);
    expect(controller.getPhase()).toBe("expanding");
    vi.advanceTimersByTime(80);

    expect(controller.toggle()).toBe(false);
    expect(controller.getPhase()).toBe("collapsing");
    expect(body.hasAttribute("inert")).toBe(true);
    vi.advanceTimersByTime(60);

    expect(controller.toggle()).toBe(true);
    expect(controller.getPhase()).toBe("expanding");
    expect(body.hasAttribute("inert")).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    vi.advanceTimersByTime(320);
    expect(controller.isExpanded()).toBe(true);
    expect(controller.getPhase()).toBe("expanded");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(body.hasAttribute("inert")).toBe(false);

    controller.destroy();
  });

  it("在面板拖拽调宽与减少动态模式下立即收敛且不调度回退定时器", () => {
    const { card, trigger, body } = createCollapsibleDom();
    const controller = createCollapsibleController({
      container: card,
      trigger,
      body
    });

    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    controller.setExpanded(true);
    expect(controller.getPhase()).toBe("expanded");
    expect(vi.getTimerCount()).toBe(0);

    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    mockWindowMatchMedia(window, new Set(["(prefers-reduced-motion: reduce)"]));
    controller.setExpanded(false);
    expect(controller.getPhase()).toBe("collapsed");
    expect(vi.getTimerCount()).toBe(0);

    controller.destroy();
  });

  it("活跃过渡期间发生跨文档宿主切换时立即收敛并释放子窗定时器与监听", () => {
    const secondaryDoc = document.implementation.createHTMLDocument("detached-settings");
    const { card, trigger, body } = createCollapsibleDom(secondaryDoc);
    const phases: CollapsiblePhase[] = [];

    const controller = createCollapsibleController({
      container: card,
      trigger,
      body,
      fallbackDurationMs: 300,
      onStateChange: (_expanded, phase) => {
        phases.push(phase);
      }
    });

    controller.setExpanded(true);
    expect(controller.getPhase()).toBe("expanding");
    expect(vi.getTimerCount()).toBe(1);

    const secondaryWin = { closed: false } as unknown as Window;
    setActiveReaderHost(secondaryDoc, secondaryWin);
    expect(controller.getPhase()).toBe("expanded");
    expect(body.dataset.collapsibleState).toBe("expanded");
    expect(vi.getTimerCount()).toBe(0);
    expect(phases).toEqual(["expanding", "expanded"]);

    resetActiveReaderHost();
    controller.destroy();
  });

  it("支持跨文档节点绑定并在 destroy() 后完整解绑监听与定时器无泄漏", () => {
    const secondaryDoc = document.implementation.createHTMLDocument("detached-settings");
    const { card, trigger, body } = createCollapsibleDom(secondaryDoc);
    const onStateChange = vi.fn();

    const controller = createCollapsibleController({
      container: card,
      trigger,
      body,
      fallbackDurationMs: 300,
      onStateChange
    });

    controller.setExpanded(true);
    expect(controller.getPhase()).toBe("expanding");

    controller.destroy();
    expect(vi.getTimerCount()).toBe(0);

    dispatchTransitionEvent(body, "transitionend", "grid-template-rows");
    controller.setExpanded(false);
    controller.toggle();
    vi.advanceTimersByTime(500);

    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(controller.getPhase()).toBe("expanding");

    setCollapsibleInert(body, true);
    expect(body.hasAttribute("inert")).toBe(true);
    expect(body.inert).toBe(true);
  });
});

describe("设置页三处折叠卡片接入与静态 CSS 契约", () => {
  beforeEach(() => {
    resetSettingsPanelState();
    vi.useFakeTimers();
    mockWindowMatchMedia(window, new Set());
  });

  afterEach(() => {
    closeReaderSettingsMode({ restoreFocus: false });
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("三处折叠卡片支持多卡同时展开、收起态 inert 隔离、关闭抽屉即时复位且不锁死 textarea 高度", () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <section id="biliscript-reading-settings-panel">
          <div id="biliscript-reading-settings-host">${buildSettingsHtml()}</div>
        </section>
      </div>`;

    const host = document.getElementById("biliscript-reading-settings-host")!;
    const elements = collectElements(host);
    const controller = bindSettingsCollapsibles(elements);
    openReaderSettingsMode();
    const baselineTimers = vi.getTimerCount();

    const cards = [
      {
        id: "system-prompt" as const,
        trigger: elements.aiSystemPromptToggle,
        body: elements.aiSystemPromptBody,
        textarea: elements.aiSystemPrompt
      },
      {
        id: "subtitle-glossary" as const,
        trigger: elements.subtitleTranslateGlossaryToggle,
        body: elements.subtitleTranslateGlossaryBody,
        textarea: elements.subtitleTranslateGlossary
      },
      {
        id: "note-export-template" as const,
        trigger: elements.noteExportTemplateToggle,
        body: elements.noteExportTemplateBody,
        textarea: elements.noteExportTemplate
      }
    ];

    for (const item of cards) {
      expect(item.body.hidden).toBe(false);
      expect(item.body.classList.contains("biliscript-collapsible-shell")).toBe(true);
      expect(item.body.querySelector(":scope > .biliscript-collapsible-inner > .biliscript-collapsible-content")).toBeTruthy();
      expect(item.trigger.getAttribute("aria-expanded")).toBe("false");
      expect(item.body.hasAttribute("inert")).toBe(true);
      expect(item.body.inert).toBe(true);
      expect(item.body.getAttribute("aria-hidden")).toBe("true");
      expect(item.body.dataset.collapsibleState).toBe("collapsed");
    }

    for (const item of cards) {
      item.trigger.click();
    }
    expect(vi.getTimerCount()).toBe(baselineTimers + cards.length);

    for (const item of cards) {
      expect(controller.isExpanded(item.id)).toBe(true);
      expect(item.trigger.getAttribute("aria-expanded")).toBe("true");
      expect(item.body.hasAttribute("inert")).toBe(false);
      expect(item.body.inert).toBe(false);
      expect(item.body.getAttribute("aria-hidden")).toBeNull();
      dispatchTransitionEvent(item.body, "transitionend", "grid-template-rows");
      expect(item.body.dataset.collapsibleState).toBe("expanded");

      expect(item.body.style.height).toBe("");
      expect(item.body.style.maxHeight).toBe("");
      const inner = item.body.querySelector<HTMLElement>(":scope > .biliscript-collapsible-inner")!;
      expect(inner.style.height).toBe("");
      expect(inner.style.maxHeight).toBe("");
      item.textarea.style.height = "360px";
      expect(item.textarea.style.height).toBe("360px");
    }
    expect(vi.getTimerCount()).toBe(baselineTimers);

    elements.subtitleTranslateGlossaryToggle.click();
    elements.subtitleTranslateGlossaryToggle.click();
    expect(elements.subtitleTranslateGlossaryBody.dataset.collapsibleState).toBe("expanding");
    expect(vi.getTimerCount()).toBe(baselineTimers + 1);

    closeReaderSettingsMode({ restoreFocus: false });

    expect(vi.getTimerCount()).toBe(baselineTimers);
    for (const item of cards) {
      expect(controller.isExpanded(item.id)).toBe(false);
      expect(item.trigger.getAttribute("aria-expanded")).toBe("false");
      expect(item.body.hasAttribute("inert")).toBe(true);
      expect(item.body.inert).toBe(true);
      expect(item.body.getAttribute("aria-hidden")).toBe("true");
      expect(item.body.dataset.collapsibleState).toBe("collapsed");
    }

    controller.dispose();
    elements.aiSystemPromptToggle.click();
    expect(elements.aiSystemPromptToggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("reader-settings-shell.css 遵守 Grid 0fr->1fr 过渡、语义令牌消费、调宽直通、减少动态与 Editorial/减透零模糊契约", () => {
    const css = readFileSync(
      join(process.cwd(), "apps/extension/src/entry/styles/reader-settings-shell.css"),
      "utf8"
    );

    expect(css).toContain("grid-template-rows: 0fr;");
    expect(css).toContain("grid-template-rows: 1fr;");
    expect(css).toContain("min-height: 0;");
    expect(css).toContain("overflow: hidden;");
    expect(css).toMatch(/\.biliscript-collapsible-shell\[data-collapsible-state="expanded"\]\s*>\s*\.biliscript-collapsible-inner\s*\{\s*overflow:\s*visible;/);
    expect(css).not.toMatch(/transition\s*:\s*all\b/);
    expect(css).not.toContain(".biliscript-collapsible-body");
    expect(css).not.toContain("data-collapsible-blur");

    expect(css).toContain("--biliscript-motion-spring-crisp");
    expect(css).toContain("--biliscript-motion-duration-spring-crisp");
    expect(css).toContain("--biliscript-motion-blur-transient");

    expect(css).toContain('html[data-biliscript-panel-resizing="1"] #biliscript-reading-view .biliscript-collapsible-shell');
    expect(css).toContain('#biliscript-reading-view[data-biliscript-script-resizing="1"] .biliscript-collapsible-shell');

    expect(css).not.toContain('#biliscript-reading-view[data-palette="editorial"] .biliscript-collapsible-content');
    expect(css).not.toContain('#biliscript-reading-view[data-biliscript-reduce-transparency="1"] .biliscript-collapsible-content');
    expect(css).toContain('html[data-biliscript-panel-resizing="1"] #biliscript-reading-view .biliscript-collapsible-content');
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*#biliscript-reading-view\s+\.biliscript-collapsible-shell,[\s\S]*?transition:\s*none;[\s\S]*?#biliscript-reading-view\s+\.biliscript-collapsible-content\s*\{\s*transform:\s*none;\s*filter:\s*none;/
    );
  });
});
