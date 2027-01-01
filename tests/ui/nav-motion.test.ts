// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, setLocationUrl } from "../setup.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";
import { setActiveReaderHost, resetActiveReaderHost } from "@biliscript/reader/shared/active-host";
import { runDrawerTransition, runHorizontalLayerTransition } from "@biliscript/reader/ui/nav-motion";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import {
  closeReaderSettingsMode,
  openReaderSettingsMode,
  projectReaderSettingsMode,
  registerReaderSettingsCloseListener
} from "../../apps/extension/src/reader/settings-mode.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import * as settingsPanel from "../../apps/extension/src/ui/settings-panel.js";
import * as uiRenderer from "../../apps/extension/src/ui/ui-renderer.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

interface FakeAnimationRecord {
  target: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
}

function installFakeWaapi(): FakeAnimationRecord[] {
  const records: FakeAnimationRecord[] = [];
  HTMLElement.prototype.animate = vi.fn(function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ) {
    const listeners = new Map<string, Set<() => void>>();
    let done = false;
    const emit = (type: string) => {
      if (done) return;
      done = true;
      listeners.get(type)?.forEach((cb) => cb());
    };
    const cancel = vi.fn(() => emit("cancel"));
    const finish = () => emit("finish");
    const anim = {
      cancel,
      finish,
      addEventListener: vi.fn((type: string, cb: () => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      })
    };
    records.push({
      target: this,
      keyframes: Array.isArray(keyframes) ? keyframes : [],
      options: typeof options === "number" ? { duration: options } : (options ?? {}),
      cancel,
      finish
    });
    return anim as unknown as Animation;
  }) as unknown as typeof HTMLElement.prototype.animate;
  return records;
}

function mockReducedMotion(matches: boolean): void {
  window.matchMedia = vi.fn().mockReturnValue({
    matches,
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  }) as unknown as typeof window.matchMedia;
}

describe("设置导航水平过渡（主视图 ↔ 设置面板 & 总览 ↔ 多级子页）", () => {
  const origAnimate = HTMLElement.prototype.animate;
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    resetSettingsPanelState();
    setLocationUrl(NORMAL_PAGE_URL);
    mockReducedMotion(false);
  });

  afterEach(() => {
    HTMLElement.prototype.animate = origAnimate;
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("独立窗导航用本窗时钟收尾，归位时未完成的过渡只结算一次", () => {
    const realm = createDetachedRealm();
    const records = installFakeWaapi();
    const scope = document.createElement("div");
    const outgoing = document.createElement("div");
    const incoming = document.createElement("div");
    scope.append(outgoing, incoming);
    realm.doc.body.append(scope);
    const onExitDone = vi.fn();
    const onAllDone = vi.fn();
    const timers: VoidFunction[] = [];
    realm.win.setTimeout = (callback: TimerHandler) => timers.push(callback as VoidFunction);
    try {
      setActiveReaderHost(realm.doc, realm.win);
      runHorizontalLayerTransition({
        scope, direction: "forward", outgoing: [{ el: outgoing }], incoming: [{ el: incoming }],
        onExitDone, onAllDone
      });
      expect(timers).toHaveLength(2);
      timers[0]!();
      expect(onExitDone).toHaveBeenCalledOnce();
      expect(onAllDone).not.toHaveBeenCalled();

      document.body.append(scope);
      resetActiveReaderHost();
      expect(onAllDone).toHaveBeenCalledOnce();
      timers[1]!();
      records[1]?.finish();
      expect(onAllDone).toHaveBeenCalledOnce();
      expect(onExitDone).toHaveBeenCalledOnce();
    } finally {
      resetActiveReaderHost();
      realm.close();
    }
  });

  it("主视图 ↔ 设置面板走双向水平推入/退回，关闭离场期间延迟复位子页并在收尾清理状态属性", async () => {
    const records = installFakeWaapi();

    uiRenderer.ensureUiReady({ forceRecreate: true });
    const scriptPanel = document.getElementById(ids.readingScriptPanel)!;
    const settingsPanelEl = document.getElementById(ids.readingSettingsPanel)!;
    const header = scriptPanel.querySelector<HTMLElement>(".biliscript-reading-header")!;
    const chatBody = document.getElementById(ids.readingTabBodyChat)!;

    const onClose = vi.fn();
    const unregister = registerReaderSettingsCloseListener(onClose);

    try {
      openReaderSettingsMode();
      expect(settingsPanelEl.hidden).toBe(false);
      expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBe("opening");

      const headerExit = records.find((r) => r.target === header);
      const bodyExit = records.find((r) => r.target === chatBody);
      const settingsEnter = records.find((r) => r.target === settingsPanelEl);

      expect(headerExit?.keyframes[1]?.transform).toBe("translate3d(-14px, 0px, 0)");
      expect(bodyExit?.keyframes[1]?.transform).toBe("translate3d(-14px, 0px, 0)");
      expect(settingsEnter?.keyframes[0]?.transform).toBe("translate3d(22px, 0, 0)");
      expect(settingsEnter?.keyframes[1]?.transform).toBe("translate3d(0, 0, 0)");

      const countBeforeSecondProject = records.length;
      projectReaderSettingsMode();
      expect(records.length).toBe(countBeforeSecondProject);

      headerExit!.finish();
      bodyExit!.finish();
      expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBeNull();
      settingsEnter!.finish();

      records.length = 0;
      closeReaderSettingsMode();
      expect(settingsPanelEl.hidden).toBe(true);
      expect(settingsPanelEl.getAttribute("data-biliscript-settings-leaving")).toBe("1");
      expect(settingsPanelEl.inert).toBe(true);
      expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBe("closing");
      expect(onClose).not.toHaveBeenCalled();

      const settingsExit = records.find((r) => r.target === settingsPanelEl);
      const headerEnter = records.find((r) => r.target === header);
      const bodyEnter = records.find((r) => r.target === chatBody);

      expect(settingsExit?.keyframes[1]?.transform).toBe("translate3d(22px, 0px, 0)");
      expect(headerEnter?.keyframes[0]?.transform).toBe("translate3d(-14px, 0, 0)");
      expect(bodyEnter?.keyframes[0]?.transform).toBe("translate3d(-14px, 0, 0)");

      settingsExit!.finish();
      expect(settingsPanelEl.getAttribute("data-biliscript-settings-leaving")).toBeNull();
      expect(settingsPanelEl.inert).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      headerEnter!.finish();
      bodyEnter!.finish();
      expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBeNull();
    } finally {
      unregister();
    }
  });

  it("关闭中途再次点击打开会立即中断并结算待执行复位，不残留离场标记", async () => {
    const records = installFakeWaapi();

    uiRenderer.ensureUiReady({ forceRecreate: true });
    const scriptPanel = document.getElementById(ids.readingScriptPanel)!;
    const settingsPanelEl = document.getElementById(ids.readingSettingsPanel)!;
    const onClose = vi.fn();
    const unregister = registerReaderSettingsCloseListener(onClose);

    try {
      openReaderSettingsMode();
      records.forEach((r) => r.finish());
      records.length = 0;

      closeReaderSettingsMode();
      expect(settingsPanelEl.getAttribute("data-biliscript-settings-leaving")).toBe("1");
      expect(settingsPanelEl.inert).toBe(true);
      expect(onClose).not.toHaveBeenCalled();

      openReaderSettingsMode();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(settingsPanelEl.getAttribute("data-biliscript-settings-leaving")).toBeNull();
      expect(settingsPanelEl.inert).toBe(false);
      expect(settingsPanelEl.hidden).toBe(false);
      expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBe("opening");
    } finally {
      unregister();
    }
  });

  it("设置总览 ↔ 二级子页 ↔ 三级地址页复用同向水平推入/退回与标题滑动，收尾清除 leaving 状态", async () => {
    const records = installFakeWaapi();
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <section id="biliscript-reading-settings-panel">
          <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
            <div id="biliscript-reading-settings-host"></div>
          </section>
        </section>
      </div>
    `;
    installSettingsPanelBus();
    await settingsPanel.renderReaderSettingsPanel();

    const host = document.getElementById("biliscript-reading-settings-host")!;
    const rootView = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const agentView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAgent")!;
    const addressView = host.querySelector<HTMLElement>("#agentBridgeAddressView")!;
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!;
    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;

    records.length = 0;
    host.querySelector<HTMLButtonElement>("#openAgentSettingsBtn")!.click();

    expect(rootView.hidden).toBe(true);
    expect(agentView.hidden).toBe(false);
    expect(rootView.getAttribute("data-settings-view-leaving")).toBe("forward");

    const rootOut = records.find((r) => r.target === rootView);
    const agentIn = records.find((r) => r.target === agentView);
    const titleForward = records.find((r) => r.target === title);

    expect(rootOut?.keyframes[1]?.transform).toBe("translate3d(-16px, 0px, 0)");
    expect(agentIn?.keyframes[0]?.transform).toBe("translate3d(20px, 0, 0)");
    expect(titleForward?.keyframes[0]?.transform).toBe("translate3d(10px, 0, 0)");

    rootOut!.finish();
    expect(rootView.getAttribute("data-settings-view-leaving")).toBeNull();
    agentIn!.finish();
    titleForward!.finish();

    records.length = 0;
    host.querySelector<HTMLButtonElement>("#agentBridgeAddressBtn")!.click();
    expect(agentView.getAttribute("data-settings-view-leaving")).toBe("forward");
    expect(records.find((r) => r.target === addressView)?.keyframes[0]?.transform).toBe("translate3d(20px, 0, 0)");
    records.forEach((r) => r.finish());

    records.length = 0;
    backBtn.click();
    expect(addressView.getAttribute("data-settings-view-leaving")).toBe("backward");

    const addrOut = records.find((r) => r.target === addressView);
    const agentBackIn = records.find((r) => r.target === agentView);
    const titleBackward = records.find((r) => r.target === title);

    expect(addrOut?.keyframes[1]?.transform).toBe("translate3d(20px, 0px, 0)");
    expect(agentBackIn?.keyframes[0]?.transform).toBe("translate3d(-16px, 0, 0)");
    expect(titleBackward?.keyframes[0]?.transform).toBe("translate3d(-10px, 0, 0)");

    addrOut!.finish();
    expect(addressView.getAttribute("data-settings-view-leaving")).toBeNull();
  });

  it("左侧抽屉整幅滑入滑出，遮罩单独渐隐，减少动态时只做透明度变化", () => {
    const records = installFakeWaapi();
    const scope = document.createElement("div");
    const drawer = document.createElement("section");
    const scrim = document.createElement("div");
    scope.append(scrim, drawer);
    document.body.append(scope);

    const openDone = vi.fn();
    runDrawerTransition({ scope, drawer, scrim, direction: "open", onDone: openDone });
    const openDrawer = records.find((r) => r.target === drawer);
    const openScrim = records.find((r) => r.target === scrim);
    expect(openDrawer?.keyframes).toEqual([
      { transform: "translate3d(-100%, 0, 0)" },
      { transform: "translate3d(0, 0, 0)" }
    ]);
    expect(openScrim?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    openDrawer!.finish();
    openScrim!.finish();
    expect(openDone).toHaveBeenCalledOnce();

    records.length = 0;
    const closeDone = vi.fn();
    runDrawerTransition({ scope, drawer, scrim, direction: "close", onDone: closeDone });
    const closeDrawer = records.find((r) => r.target === drawer);
    expect(closeDrawer?.keyframes).toEqual([
      { transform: "translate3d(0, 0, 0)" },
      { transform: "translate3d(-100%, 0, 0)" }
    ]);
    closeDrawer!.finish();
    records.find((r) => r.target === scrim)!.finish();
    expect(closeDone).toHaveBeenCalledOnce();

    records.length = 0;
    mockReducedMotion(true);
    runDrawerTransition({ scope, drawer, scrim, direction: "open" });
    const reducedDrawer = records.find((r) => r.target === drawer);
    expect(reducedDrawer?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    reducedDrawer!.finish();
    records.find((r) => r.target === scrim)!.finish();
    mockReducedMotion(false);
  });

  it("prefers-reduced-motion: reduce 退化为纯透明度淡入且不产生水平位移", async () => {
    mockReducedMotion(true);
    const records = installFakeWaapi();

    uiRenderer.ensureUiReady({ forceRecreate: true });
    const scriptPanel = document.getElementById(ids.readingScriptPanel)!;
    const settingsPanelEl = document.getElementById(ids.readingSettingsPanel)!;

    openReaderSettingsMode();
    expect(scriptPanel.getAttribute("data-biliscript-settings-motion")).toBeNull();
    const enterAnim = records.find((r) => r.target === settingsPanelEl);
    expect(enterAnim?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  });
});
