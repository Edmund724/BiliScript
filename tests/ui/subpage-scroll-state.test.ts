import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyDetachedDocumentCleanup } from "../../packages/reader/src/shared/active-host.js";
import { bindSubpageScrollState } from "../../packages/reader/src/ui/subpage-scroll-state.js";

describe("共享子页滚动状态辅助器（subpage-scroll-state）", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-scrolled");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-scrolled");
  });

  it("监听元素 scrollTop 与自定义阈值，并以 passive 监听且跳过重复 DOM 属性写入", () => {
    const scroller = document.createElement("div");
    document.body.appendChild(scroller);

    const addSpy = vi.spyOn(scroller, "addEventListener");
    const removeSpy = vi.spyOn(scroller, "removeEventListener");
    const setAttrSpy = vi.spyOn(scroller, "setAttribute");
    const removeAttrSpy = vi.spyOn(scroller, "removeAttribute");

    const controller = bindSubpageScrollState(scroller, { threshold: 12 });

    expect(addSpy).toHaveBeenCalledWith("scroll", expect.any(Function), { passive: true });
    expect(scroller.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(setAttrSpy).toHaveBeenCalledTimes(0);
    expect(removeAttrSpy).toHaveBeenCalledTimes(0);

    scroller.scrollTop = 12;
    scroller.dispatchEvent(new Event("scroll"));
    expect(scroller.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(setAttrSpy).toHaveBeenCalledTimes(0);

    scroller.scrollTop = 13;
    scroller.dispatchEvent(new Event("scroll"));
    expect(scroller.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(setAttrSpy).toHaveBeenCalledTimes(1);

    scroller.scrollTop = 80;
    scroller.dispatchEvent(new Event("scroll"));
    controller.sync();
    expect(scroller.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(setAttrSpy).toHaveBeenCalledTimes(1);

    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    expect(scroller.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(removeAttrSpy).toHaveBeenCalledTimes(1);

    scroller.dispatchEvent(new Event("scroll"));
    controller.reset();
    expect(removeAttrSpy).toHaveBeenCalledTimes(1);

    controller.destroy();
    expect(removeSpy).toHaveBeenCalledWith("scroll", expect.any(Function), { passive: true });

    scroller.scrollTop = 40;
    scroller.dispatchEvent(new Event("scroll"));
    controller.sync();
    expect(scroller.hasAttribute("data-biliscript-scrolled")).toBe(false);
  });

  it("支持自定义 target、主属性与附加属性去重，并在 reset 与 destroy 时同步复位", () => {
    const body = document.createElement("div");
    const nav = document.createElement("header");
    document.body.append(nav, body);

    const controller = bindSubpageScrollState(body, {
      target: nav,
      attribute: "data-biliscript-settings-scrolled",
      extraAttributes: ["data-biliscript-scrolled", "data-biliscript-settings-scrolled", " "]
    });

    body.scrollTop = 24;
    controller.sync();
    expect(nav.getAttribute("data-biliscript-settings-scrolled")).toBe("1");
    expect(nav.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(body.hasAttribute("data-biliscript-scrolled")).toBe(false);

    controller.reset();
    expect(nav.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    expect(nav.hasAttribute("data-biliscript-scrolled")).toBe(false);

    controller.sync();
    expect(nav.getAttribute("data-biliscript-settings-scrolled")).toBe("1");
    expect(nav.getAttribute("data-biliscript-scrolled")).toBe("1");

    controller.destroy();
    expect(nav.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);
    expect(nav.hasAttribute("data-biliscript-scrolled")).toBe(false);

    controller.destroy();
  });

  it("支持 Window scrollY 滚动源并默认回写到 documentElement 或显式 target", () => {
    const customTarget = document.createElement("div");
    document.body.appendChild(customTarget);
    const originalScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");

    let currentScrollY = 0;
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => currentScrollY
    });

    const defaultCtrl = bindSubpageScrollState(window);
    const targetedCtrl = bindSubpageScrollState(window, { target: customTarget });

    try {
      expect(document.documentElement.hasAttribute("data-biliscript-scrolled")).toBe(false);
      expect(customTarget.hasAttribute("data-biliscript-scrolled")).toBe(false);

      currentScrollY = 36;
      window.dispatchEvent(new Event("scroll"));
      expect(document.documentElement.getAttribute("data-biliscript-scrolled")).toBe("1");
      expect(customTarget.getAttribute("data-biliscript-scrolled")).toBe("1");

      currentScrollY = 0;
      window.dispatchEvent(new Event("scroll"));
      expect(document.documentElement.hasAttribute("data-biliscript-scrolled")).toBe(false);
      expect(customTarget.hasAttribute("data-biliscript-scrolled")).toBe(false);
    } finally {
      defaultCtrl.destroy();
      targetedCtrl.destroy();
      if (originalScrollY) {
        Object.defineProperty(window, "scrollY", originalScrollY);
      } else {
        delete (window as { scrollY?: number }).scrollY;
      }
    }
  });

  it("跨文档独立窗口销毁时自动解绑释放引用，已迁回主文档的节点保持有效", () => {
    const detachedDoc = document.implementation.createHTMLDocument("detached-subpage");
    const transientPanel = detachedDoc.createElement("div");
    const migratedPanel = detachedDoc.createElement("div");
    detachedDoc.body.append(transientPanel, migratedPanel);

    const transientCtrl = bindSubpageScrollState(transientPanel);
    const migratedCtrl = bindSubpageScrollState(migratedPanel);

    transientPanel.scrollTop = 20;
    transientPanel.dispatchEvent(new Event("scroll"));
    migratedPanel.scrollTop = 20;
    migratedPanel.dispatchEvent(new Event("scroll"));
    expect(transientPanel.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(migratedPanel.getAttribute("data-biliscript-scrolled")).toBe("1");

    document.body.appendChild(document.adoptNode(migratedPanel));
    notifyDetachedDocumentCleanup(detachedDoc);

    expect(transientPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);
    transientPanel.scrollTop = 64;
    transientPanel.dispatchEvent(new Event("scroll"));
    expect(transientPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);

    expect(migratedPanel.getAttribute("data-biliscript-scrolled")).toBe("1");
    migratedPanel.scrollTop = 0;
    migratedPanel.dispatchEvent(new Event("scroll"));
    expect(migratedPanel.hasAttribute("data-biliscript-scrolled")).toBe(false);

    migratedPanel.scrollTop = 42;
    migratedPanel.dispatchEvent(new Event("scroll"));
    expect(migratedPanel.getAttribute("data-biliscript-scrolled")).toBe("1");

    transientCtrl.destroy();
    migratedCtrl.destroy();
  });
});
