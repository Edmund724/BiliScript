import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resetModuleState, setLocationUrl } from "../setup.js";
import { READER_MODE_URL } from "../setup.js";

const exitReaderShellMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    exitReaderShell: exitReaderShellMock
  }))
}));

type ScriptHost = typeof import("../../apps/extension/src/reader/script-host.js");
type CoreState = typeof import("@biliscript/reader/state/page-state");

let scriptHost: ScriptHost;
let coreState: CoreState;

const ANCHOR_SELECTORS = [
  ".right-container-inner",
  ".right-container",
  ".playlist-container--right",
  "#reco_list",
  "#viewbox_report",
  ".up-info-container",
  ".grid-right",
  ".video-sections"
];

function makeRect(left: number, top: number, width: number, height: number) {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({})
  };
}

function mountAnchor(selector: string, rect: ReturnType<typeof makeRect>): HTMLElement {
  const node = document.createElement("div");
  if (selector.startsWith("#")) {
    node.id = selector.slice(1);
  } else {
    node.className = selector.slice(1);
  }
  node.getBoundingClientRect = () => rect as DOMRect;
  document.body.appendChild(node);
  return node;
}

function mountPlayerChain(playerRect: ReturnType<typeof makeRect>) {
  const host = document.createElement("div");
  host.className = "bpx-player-container";
  host.getBoundingClientRect = () => playerRect as DOMRect;
  const video = document.createElement("video");
  host.appendChild(video);
  document.body.appendChild(host);
  return { host, video };
}

function readingView(): HTMLElement {
  const node = document.getElementById("biliscript-reading-view");
  if (!node) {
    throw new Error("missing #biliscript-reading-view");
  }
  return node as HTMLElement;
}

function vars(el: HTMLElement): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ["left", "top", "width", "height"]) {
    result[name] = el.style.getPropertyValue(`--biliscript-script-${name}`);
  }
  return result;
}

function dockMode(el: HTMLElement): string | null {
  return el.getAttribute("data-biliscript-script-dock");
}

async function loadModules() {
  setLocationUrl(READER_MODE_URL);
  coreState = await import("@biliscript/reader/state/page-state");
  scriptHost = await import("../../apps/extension/src/reader/script-host.js");
}

class TestResizeObserver {
  static instances: TestResizeObserver[] = [];

  readonly callback: ResizeObserverCallback;
  observed: Element[] = [];
  readonly observeCalls: Element[] = [];
  readonly unobserveCalls: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    if (!this.observed.includes(target)) {
      this.observed.push(target);
    }
    this.observeCalls.push(target);
  }

  unobserve(target: Element): void {
    this.unobserveCalls.push(target);
    this.observed = this.observed.filter((observed) => observed !== target);
  }

  disconnect(): void {
    this.disconnected = true;
    this.observed = [];
  }

  emit(): void {
    this.callback([], {} as ResizeObserver);
  }
}

function installTestResizeObserver(): typeof TestResizeObserver {
  TestResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  return TestResizeObserver;
}

beforeEach(() => {
  resetModuleState();
  installTestResizeObserver();
  document.body.innerHTML = "";
  window.innerWidth = 1920;
  const view = document.createElement("div");
  view.id = "biliscript-reading-view";
  document.body.appendChild(view);
});

function runRafSynchronously() {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 0;
  });
}

afterEach(async () => {
  scriptHost?.closeScriptHost();
  document.body.innerHTML = "";
  window.innerWidth = 1024;
  window.innerHeight = 768;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("script-host 锚点命中", () => {
  it.each([
    [".right-container-inner", "新版播放页"],
    [".right-container", "外层兜底"],
    [".playlist-container--right", "合集/列表态"],
    ["#reco_list", "旧版播放页"],
    ["#viewbox_report", "旧版无推荐列表"],
    [".up-info-container", "旧版无推荐列表兜底"],
    [".grid-right", "活动专题页右栏"],
    [".video-sections", "活动专题页节目单兜底"]
  ])("优先级锚点 %s（%s）命中时写入四个变量", async (selector) => {
    await loadModules();
    const rect = makeRect(1520, 80, 360, 2000);
    mountAnchor(selector, rect);

    scriptHost.openScriptHost();

    const el = readingView();
    expect(dockMode(el)).toBe(null);
    expect(vars(el)).toEqual({
      left: "1520px",
      top: "80px",
      width: "400px",
      height: "688px"
    });
  });

  it("优先级：高优先锚点存在时跳过低优先锚点", async () => {
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    mountAnchor("#reco_list", makeRect(1500, 100, 340, 1500));

    scriptHost.openScriptHost();

    expect(vars(readingView()).width).toBe("400px");
  });

  it("可填宽度不足下限 400：左缘左移补足", async () => {
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1640, 80, 280, 2000));

    scriptHost.openScriptHost();
    expect(vars(readingView())).toEqual({
      left: "1520px",
      top: "80px",
      width: "400px",
      height: "688px"
    });
  });

  it("视口右界用 clientWidth（不含经典滚动条）：页面滚动条带不被覆盖", async () => {
    await loadModules();
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1900);
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));

    scriptHost.openScriptHost();
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "80px",
      width: "400px",
      height: "688px"
    });
  });

  it("锚点滚出视口顶（top 为负）：面板顶钳到 0、高度撑满一屏", async () => {
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, -300, 360, 2000));

    scriptHost.openScriptHost();
    expect(vars(readingView())).toEqual({
      left: "1520px",
      top: "0px",
      width: "400px",
      height: "768px"
    });
    expect(anchor).toBeTruthy();
  });

  it("锚点可见宽不足 120px（滚出/偏出视口右侧）的候选被跳过，落到下一个有效候选", async () => {
    await loadModules();
    const outOfViewport = mountAnchor(".right-container-inner", makeRect(1840, 80, 360, 2000));
    document.body.appendChild(outOfViewport);
    mountAnchor(".right-container", makeRect(1520, 80, 360, 2000));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe(null);
    expect(vars(readingView())).toMatchObject({ left: "1520px", top: "80px", width: "400px" });
  });

  it("方案 A：带横向滚动条时右栏轻度溢出视口右缘仍命中贴栏，且不向左覆盖播放器", async () => {
    await loadModules();
    window.innerWidth = 1050;
    mountPlayerChain(makeRect(16, 94, 668, 376));
    mountAnchor(".playlist-container--right", makeRect(708, 94, 350, 2000));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe(null);
    expect(vars(readingView())).toEqual({
      left: "696px",
      top: "94px",
      width: "354px",
      height: "674px"
    });
  });

  it("页面已滚过播放器时，首次发现的下沉右栏仍停靠在播放器下方", async () => {
    await loadModules();
    window.innerWidth = 1280;
    window.innerHeight = 900;
    vi.spyOn(window, "scrollY", "get").mockReturnValue(640);
    mountPlayerChain(makeRect(16, -560, 1200, 480));
    mountAnchor(".right-container", makeRect(860, -60, 350, 1200));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe("below");
  });

  it("宽屏下沉至播放器下方的右栏锚点被跳过，进入组合降级", async () => {
    await loadModules();
    window.innerWidth = 1280;
    window.innerHeight = 900;
    mountPlayerChain(makeRect(16, 80, 1200, 480));
    mountAnchor(".right-container-inner", makeRect(860, 580, 350, 1200));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe("below");
    expect(vars(readingView())).toEqual({
      left: "12px",
      top: "568px",
      width: "1256px",
      height: "320px"
    });
  });
});

describe("script-host 隐藏副本跳过", () => {
  it("width 0 的隐藏高优先锚点被跳过，落到次优先有效锚点", async () => {
    await loadModules();
    const hidden = mountAnchor(".right-container-inner", makeRect(0, 0, 0, 0));
    document.body.appendChild(hidden);
    mountAnchor(".right-container", makeRect(1520, 80, 360, 2000));

    scriptHost.openScriptHost();

    expect(vars(readingView()).top).toBe("80px");
  });

  it("全部锚点均为隐藏副本（width 0）→ 降级贴播放器右缘", async () => {
    await loadModules();
    const hidden = [];
    for (const selector of ANCHOR_SELECTORS) {
      hidden.push(mountAnchor(selector, makeRect(0, 0, 0, 0)));
    }
    hidden.forEach((node) => document.body.appendChild(node));
    mountPlayerChain(makeRect(0, 80, 1000, 560));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1012px",
      top: "80px",
      width: "908px",
      height: "688px"
    });
  });
});

describe("script-host 降级链", () => {
  it("锚点全落空但有播放器：面板占「播放器右缘 + 12 → 视口右界」，纵向钳进一屏", async () => {
    await loadModules();
    mountPlayerChain(makeRect(0, 80, 1000, 560));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1012px",
      top: "80px",
      width: "908px",
      height: "688px"
    });
  });

  it("播放器右缘太靠右且下方高度不足 260 → 降级为右贴边窄抽屉", async () => {
    await loadModules();
    mountPlayerChain(makeRect(0, 80, 1700, 560));

    scriptHost.openScriptHost();

    const el = readingView();
    expect(dockMode(el)).toBe("drawer");
    expect(vars(el)).toEqual({ left: "1540px", top: "0px", width: "380px", height: "768px" });
  });

  it("锚点与播放器都没有 → 降级为右贴边窄抽屉", async () => {
    await loadModules();

    scriptHost.openScriptHost();

    const el = readingView();
    expect(dockMode(el)).toBe("drawer");
    expect(vars(el)).toEqual({ left: "1540px", top: "0px", width: "380px", height: "768px" });
  });

  it("innerWidth < 1000 且无播放器：降级为右贴边窄抽屉（即使锚点存在）", async () => {
    await loadModules();
    window.innerWidth = 900;
    mountAnchor(".right-container-inner", makeRect(520, 80, 360, 2000));

    scriptHost.openScriptHost();

    const el = readingView();
    expect(dockMode(el)).toBe("drawer");
    expect(vars(el)).toEqual({ left: "540px", top: "0px", width: "360px", height: "768px" });
  });

  it("组合策略：窄视口偏矮（播放器下方静止高度 < 260）走右贴边窄抽屉，避让顶栏且滚动不跳变", async () => {
    await loadModules();
    window.innerWidth = 900;
    window.innerHeight = 680;
    mountAnchor(".bili-header__bar", makeRect(0, 0, 900, 64));
    const { host } = mountPlayerChain(makeRect(16, 94, 668, 376));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe("drawer");
    expect(vars(readingView())).toEqual({
      left: "540px",
      top: "72px",
      width: "360px",
      height: "608px"
    });

    vi.spyOn(window, "scrollY", "get").mockReturnValue(200);
    host.getBoundingClientRect = () => makeRect(16, -106, 668, 376) as DOMRect;
    runRafSynchronously();
    window.dispatchEvent(new Event("scroll"));

    expect(dockMode(readingView())).toBe("drawer");
  });

  it("组合策略：窄视口较高（播放器下方静止高度 >= 260）停靠播放器下方，滚动平滑跟随不横跳", async () => {
    await loadModules();
    window.innerWidth = 780;
    window.innerHeight = 920;
    const { host } = mountPlayerChain(makeRect(16, 94, 668, 376));

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe("below");
    expect(vars(readingView())).toEqual({
      left: "12px",
      top: "478px",
      width: "756px",
      height: "430px"
    });

    vi.spyOn(window, "scrollY", "get").mockReturnValue(120);
    host.getBoundingClientRect = () => makeRect(16, -26, 668, 376) as DOMRect;
    runRafSynchronously();
    window.dispatchEvent(new Event("scroll"));

    expect(dockMode(readingView())).toBe("below");
    expect(vars(readingView())).toEqual({
      left: "12px",
      top: "358px",
      width: "756px",
      height: "550px"
    });
  });

  it("窄抽屉 → 贴栏双向切换：resize 到宽视口后清 dock 属性并写贴栏变量", async () => {
    await loadModules();
    window.innerWidth = 900;
    const anchor = mountAnchor(".right-container-inner", makeRect(520, 80, 360, 2000));

    scriptHost.openScriptHost();
    expect(dockMode(readingView())).toBe("drawer");

    window.innerWidth = 1920;
    anchor.getBoundingClientRect = () => makeRect(1520, 80, 360, 2000) as DOMRect;
    runRafSynchronously();
    window.dispatchEvent(new Event("resize"));
    vi.restoreAllMocks();

    const el = readingView();
    expect(dockMode(el)).toBe(null);
    expect(vars(el).width).toBe("400px");
  });
});

describe("script-host 宽度偏好（05 号票：三种壳层形态）", () => {
  it("贴栏形态：显式自定义 400/960 生效，未自定义默认填满右侧，窄视口受动态留白上限钳制", async () => {
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));

    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 400 });
    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1520px", width: "400px" });

    runRafSynchronously();
    coreState.state.patchSettings({ customPanelWidth: 960 });
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "960px", width: "960px" });

    window.innerWidth = 1000;
    anchor.getBoundingClientRect = () => makeRect(640, 80, 360, 2000) as DOMRect;
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "320px", width: "680px" });

    window.innerWidth = 1920;
    anchor.getBoundingClientRect = () => makeRect(1420, 80, 360, 2000) as DOMRect;
    coreState.state.patchSettings({ customPanelWidthEnabled: false, customPanelWidth: 460 });
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });
    vi.restoreAllMocks();
  });

  it("播放器降级：未自定义占满右侧空隙，自定义宽度右对齐并按目标值渲染", async () => {
    await loadModules();
    mountPlayerChain(makeRect(0, 80, 1000, 560));

    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 400 });
    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1520px", top: "80px", width: "400px" });

    runRafSynchronously();
    coreState.state.patchSettings({ customPanelWidth: 650 });
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1270px", width: "650px" });

    coreState.state.patchSettings({ customPanelWidthEnabled: false });
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1012px", width: "908px" });
    vi.restoreAllMocks();
  });

  it("播放器降级：自定义宽度允许向左覆盖播放器，受视口动态上限约束", async () => {
    await loadModules();
    mountPlayerChain(makeRect(0, 80, 1500, 560));

    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 650 });
    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1270px", width: "650px" });

    runRafSynchronously();
    coreState.state.patchSettings({ customPanelWidth: 960 });
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "960px", width: "960px" });

    window.innerWidth = 1100;
    scriptHost.relayoutScriptHost();
    expect(dockMode(readingView())).toBe("drawer");
    vi.restoreAllMocks();
  });

  it("播放器降级：可用宽度 300px 下限——可用 300 成立、298 降右贴边窄抽屉", async () => {
    await loadModules();
    const { host } = mountPlayerChain(makeRect(0, 80, 1608, 560));
    coreState.state.patchSettings({ customPanelWidthEnabled: false });
    scriptHost.openScriptHost();
    expect(dockMode(readingView())).toBe(null);
    expect(vars(readingView())).toMatchObject({ left: "1620px", width: "300px" });

    runRafSynchronously();
    host.getBoundingClientRect = () => makeRect(0, 80, 1610, 560) as DOMRect;
    scriptHost.relayoutScriptHost();
    expect(dockMode(readingView())).toBe("drawer");
    expect(vars(readingView())).toMatchObject({ left: "1540px", width: "380px" });
    vi.restoreAllMocks();
  });

  it.each([[999, "drawer"], [1000, null]])(
    "视口 %ipx（PINNED_VIEWPORT_MIN_WIDTH=1000 边界）：dock 属性 %s",
    async (innerWidth, expectedDock) => {
      await loadModules();
      expect(scriptHost.PINNED_VIEWPORT_MIN_WIDTH).toBe(1000);
      window.innerWidth = innerWidth;
      mountAnchor(".right-container-inner", makeRect(520, 80, 360, 2000));

      scriptHost.openScriptHost();

      expect(dockMode(readingView())).toBe(expectedDock);
      if (expectedDock === null) {
        expect(vars(readingView()).width).toBe("480px");
      }
    }
  );

  it("窄抽屉形态：显式自定义宽度生效并受抽屉上限钳制，未自定义回落自适应窄宽", async () => {
    await loadModules();
    window.innerWidth = 900;

    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 460 });
    scriptHost.openScriptHost();
    const el = readingView();
    expect(dockMode(el)).toBe("drawer");
    expect(vars(el)).toMatchObject({ left: "440px", width: "460px" });

    runRafSynchronously();
    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 330 });
    scriptHost.relayoutScriptHost();
    expect(vars(el)).toMatchObject({ left: "570px", width: "330px" });

    coreState.state.patchSettings({ customPanelWidthEnabled: false });
    scriptHost.relayoutScriptHost();
    expect(vars(el)).toMatchObject({ left: "540px", width: "360px" });
    vi.restoreAllMocks();
  });

  it("贴栏 ↔ 窄抽屉双向切换：定位变量与 dock 属性随形态更新", async () => {
    await loadModules();
    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 500 });
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));

    scriptHost.openScriptHost();
    expect(vars(readingView()).width).toBe("500px");
    expect(dockMode(readingView())).toBe(null);

    runRafSynchronously();
    window.innerWidth = 900;
    anchor.getBoundingClientRect = () => makeRect(520, 80, 360, 2000) as DOMRect;
    window.dispatchEvent(new Event("resize"));
    expect(dockMode(readingView())).toBe("drawer");
    expect(vars(readingView())).toMatchObject({ left: "400px", width: "500px" });

    window.innerWidth = 1920;
    anchor.getBoundingClientRect = () => makeRect(1520, 80, 360, 2000) as DOMRect;
    window.dispatchEvent(new Event("resize"));
    expect(dockMode(readingView())).toBe(null);
    expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });
    vi.restoreAllMocks();
  });

  it("close 清除定位变量与 dock 属性", async () => {
    await loadModules();
    window.innerWidth = 900;
    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 460 });
    scriptHost.openScriptHost();
    expect(dockMode(readingView())).toBe("drawer");

    scriptHost.closeScriptHost();
    const el = readingView();
    expect(vars(el)).toEqual({ left: "", top: "", width: "", height: "" });
    expect(dockMode(el)).toBe(null);
  });
});

describe("script-host 重算时机", () => {
  it("面板内滚动只降级滤镜，关闭时清除宿主让位状态", async () => {
    await loadModules();
    runRafSynchronously();
    document.body.insertAdjacentHTML("beforeend", '<div class="top-bar"><div class="logo activated"></div></div>');
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    await Promise.resolve();
    expect(document.body.dataset.biliscriptHostYield).toBe("topbar");
    const measure = vi.spyOn(anchor, "getBoundingClientRect");
    const scroller = document.createElement("div");
    readingView().append(scroller);
    scroller.dispatchEvent(new Event("scroll"));
    expect(readingView().dataset.biliscriptScriptScrolling).toBe("1");
    expect(measure).not.toHaveBeenCalled();
    scriptHost.closeScriptHost();
    expect(document.body.dataset.biliscriptHostYield).toBeUndefined();
  });

  it("贴栏吸顶后连续滚动跳过播放器测量和样式写入，回滚时恢复跟随", async () => {
    await loadModules();
    runRafSynchronously();
    vi.spyOn(window, "scrollY", "get").mockReturnValue(300);
    const { host } = mountPlayerChain(makeRect(0, -220, 1480, 800));
    const anchor = mountAnchor(".right-container-inner", makeRect(1540, -220, 360, 2000));
    scriptHost.openScriptHost();
    const measure = vi.spyOn(host, "getBoundingClientRect");
    const write = vi.spyOn(readingView().style, "setProperty");
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("scroll"));
    expect(measure).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    anchor.getBoundingClientRect = () => makeRect(1540, 30, 360, 2000);
    window.dispatchEvent(new Event("scroll"));
    expect(vars(readingView()).top).toBe("30px");
  });

  it("resize/scroll 触发 rAF 合帧重算，rect 变化后变量更新", async () => {
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();

    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("scroll"));
    expect(rafSpy).toHaveBeenCalledTimes(1);

    anchor.getBoundingClientRect = () => makeRect(1520, 20, 360, 2000) as DOMRect;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vars(readingView()).top).toBe("20px");
    expect(rafSpy).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("ResizeObserver 观察当前锚点并在下一动画帧贴合尺寸变化", async () => {
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();

    const observer = TestResizeObserver.instances[0];
    expect(observer).toBeTruthy();
    expect(observer.observeCalls).toEqual([anchor]);

    anchor.getBoundingClientRect = () => makeRect(1520, 20, 320, 1800) as DOMRect;
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    observer.emit();
    observer.emit();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vars(readingView()).top).toBe("20px");
    vi.restoreAllMocks();
  });

  it("ResizeObserver 观察的锚点随 2s 自查切换而迁移", async () => {
    vi.useFakeTimers();
    await loadModules();
    const old = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    const observer = TestResizeObserver.instances[0];

    old.remove();
    const next = mountAnchor(".right-container", makeRect(1500, 100, 360, 1800));
    runRafSynchronously();
    vi.advanceTimersByTime(2000);

    expect(observer.unobserveCalls).toContain(old);
    expect(observer.observeCalls).toContain(next);
    expect(observer.observed).toEqual([next]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("关闭 Script host 时解除 ResizeObserver 并取消待执行重排", async () => {
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    const observer = TestResizeObserver.instances[0];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");

    observer.emit();
    expect(rafSpy).toHaveBeenCalledTimes(1);
    scriptHost.closeScriptHost();
    expect(observer.disconnected).toBe(true);
    observer.emit();

    expect(rafSpy).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("没有 ResizeObserver 时 2s 自查仍会重锚", async () => {
    vi.useFakeTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, "ResizeObserver");
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    expect(TestResizeObserver.instances).toEqual([]);

    anchor.getBoundingClientRect = () => makeRect(1520, 20, 360, 2000) as DOMRect;
    runRafSynchronously();
    vi.advanceTimersByTime(2000);

    expect(vars(readingView()).top).toBe("20px");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("2s 自查：锚点节点被换掉后重锚到新节点", async () => {
    vi.useFakeTimers();
    await loadModules();
    const old = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    expect(vars(readingView()).width).toBe("400px");

    old.getBoundingClientRect = () => makeRect(0, 0, 0, 0) as DOMRect;
    mountAnchor(".right-container", makeRect(1500, 100, 360, 1800));

    runRafSynchronously();
    vi.advanceTimersByTime(801);
    expect(vars(readingView()).top).toBe("80px");
    vi.advanceTimersByTime(1200);

    expect(vars(readingView()).top).toBe("100px");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("2s 自查只量一次稳定锚点，不重新查询右栏或播放器", async () => {
    vi.useFakeTimers();
    await loadModules();
    const anchor = mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    expect(vars(readingView()).width).toBe("400px");

    const rectSpy = vi.spyOn(anchor, "getBoundingClientRect");
    const querySpy = vi.spyOn(document, "querySelector");
    runRafSynchronously();
    vi.advanceTimersByTime(2001);

    expect(querySpy).not.toHaveBeenCalledWith("video");
    expect(querySpy).not.toHaveBeenCalledWith(".right-container-inner");
    expect(rectSpy).toHaveBeenCalledTimes(1);
    expect(vars(readingView())).toEqual({
      left: "1520px",
      top: "80px",
      width: "400px",
      height: "688px"
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("open 幂等：重复 open 不叠加监听/定时器，rect 仍正确", async () => {
    vi.useFakeTimers();
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    scriptHost.openScriptHost();

    const setIntervalSpy = vi.spyOn(window, "setInterval");
    scriptHost.openScriptHost();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    expect(vars(readingView()).width).toBe("400px");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});

describe("script-host 滚动进行中材质降级（M19）", () => {
  const SCROLLING_ATTR = "data-biliscript-script-scrolling";

  it("scroll 事件挂标记，document 上的 scrollend（视口滚动）立即摘除", async () => {
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();

    window.dispatchEvent(new Event("scroll"));
    expect(readingView().getAttribute(SCROLLING_ATTR)).toBe("1");

    document.dispatchEvent(new Event("scrollend"));
    expect(readingView().getAttribute(SCROLLING_ATTR)).toBe(null);
  });

  it("无 scrollend 时 150ms 静默兜底摘除；滚动期间每拍续命不提前恢复", async () => {
    vi.useFakeTimers();
    await loadModules();
    scriptHost.openScriptHost();

    window.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(100);
    window.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(100);
    expect(readingView().getAttribute(SCROLLING_ATTR)).toBe("1");

    vi.advanceTimersByTime(60);
    expect(readingView().getAttribute(SCROLLING_ATTR)).toBe(null);
    vi.useRealTimers();
  });

  it("close 摘除标记并停摆收尾定时器（再推进时间也不复活）", async () => {
    vi.useFakeTimers();
    await loadModules();
    scriptHost.openScriptHost();
    window.dispatchEvent(new Event("scroll"));
    expect(readingView().getAttribute(SCROLLING_ATTR)).toBe("1");

    scriptHost.closeScriptHost();
    const el = readingView();
    expect(el.getAttribute(SCROLLING_ATTR)).toBe(null);

    window.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(500);
    expect(el.getAttribute(SCROLLING_ATTR)).toBe(null);
    vi.useRealTimers();
  });
});

describe("script-host close", () => {
  it("close 后清除四个变量与浮层属性，自查定时器停摆", async () => {
    vi.useFakeTimers();
    await loadModules();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    expect(vars(readingView()).width).toBe("400px");

    scriptHost.closeScriptHost();

    const el = readingView();
    expect(vars(el)).toEqual({ left: "", top: "", width: "", height: "" });
    expect(dockMode(el)).toBe(null);

    mountAnchor(".right-container", makeRect(1500, 100, 360, 1800));
    runRafSynchronously();
    vi.advanceTimersByTime(2000);
    expect(vars(el).width).toBe("");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("close → 再 open 正常工作", async () => {
    await loadModules();
    scriptHost.openScriptHost();
    scriptHost.closeScriptHost();

    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    scriptHost.openScriptHost();
    expect(vars(readingView()).width).toBe("400px");
  });

  it("未 open 时 close 是安全 no-op", async () => {
    await loadModules();
    expect(() => scriptHost.closeScriptHost()).not.toThrow();
  });

  it("open 时 #biliscript-reading-view 不存在：静默不炸，后续重算可恢复", async () => {
    await loadModules();
    document.body.innerHTML = "";
    expect(() => scriptHost.openScriptHost()).not.toThrow();

    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    document.body.appendChild(view);
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    runRafSynchronously();
    window.dispatchEvent(new Event("resize"));
    expect(vars(view).width).toBe("400px");
  });

  it("窄窗抽屉 → 贴栏切换：重算后清 dock 属性并写贴栏变量", async () => {
    await loadModules();
    window.innerWidth = 900;
    mountAnchor(".right-container-inner", makeRect(1640, 80, 280, 2000));

    scriptHost.openScriptHost();

    const el = readingView();
    expect(dockMode(el)).toBe("drawer");
    expect(vars(el)).toEqual({ left: "540px", top: "0px", width: "360px", height: "768px" });

    window.innerWidth = 1920;
    runRafSynchronously();
    window.dispatchEvent(new Event("resize"));
    expect(dockMode(el)).toBe(null);
    expect(vars(el)).toEqual({
      left: "1520px",
      top: "80px",
      width: "400px",
      height: "688px"
    });
  });
});

describe("script-host 活动专题页顶边上移", () => {
  const FESTIVAL_URL = "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&biliscript_reader=1";

  it("活动页存在顶栏 .bili-header__bar 与 .grid-right：顶边上移至顶栏底边 + 8px", async () => {
    await loadModules();
    setLocationUrl(FESTIVAL_URL);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1425, 64));
    mountAnchor(".grid-right", makeRect(1020, 324, 302, 2000));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1020px",
      top: "72px",
      width: "900px",
      height: "696px"
    });
  });

  it("活动页向下滚动顶栏滚出视口：顶边钳至 0px 并撑满视口高度", async () => {
    await loadModules();
    setLocationUrl(FESTIVAL_URL);
    mountAnchor(".bili-header__bar", makeRect(0, -300, 1425, 64));
    mountAnchor(".grid-right", makeRect(1020, 24, 302, 2000));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1020px",
      top: "0px",
      width: "900px",
      height: "768px"
    });
  });

  it("活动页无右栏锚点降级贴播放器右缘：顶边同样上移至顶栏底边 + 8px", async () => {
    await loadModules();
    setLocationUrl(FESTIVAL_URL);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1425, 64));
    mountPlayerChain(makeRect(102, 324, 906, 556));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1020px",
      top: "72px",
      width: "900px",
      height: "696px"
    });
  });

  it("活动页高优先顶栏 0x0 时顺延命中 #biliMainHeader，无顶栏时回退锚点 top", async () => {
    await loadModules();
    setLocationUrl(FESTIVAL_URL);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 0, 0));
    const mainHeader = mountAnchor("#biliMainHeader", makeRect(0, 0, 1425, 56));
    mountAnchor(".grid-right", makeRect(1020, 324, 302, 2000));

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({
      top: "64px",
      height: "704px"
    });

    mainHeader.remove();
    runRafSynchronously();
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({
      top: "324px",
      height: "444px"
    });
    vi.restoreAllMocks();
  });

  it("活动页锚点本就高于顶栏底边 + 8px 时取较靠上的锚点 top，不往下压", async () => {
    await loadModules();
    setLocationUrl(FESTIVAL_URL);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1425, 64));
    mountAnchor(".grid-right", makeRect(1020, 24, 302, 2000));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toMatchObject({
      top: "24px",
      height: "744px"
    });
  });

  it("非活动页即使存在 .bili-header__bar 也不上移顶边", async () => {
    await loadModules();
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1425, 64));
    mountAnchor(".right-container-inner", makeRect(1520, 324, 360, 2000));

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "1520px",
      top: "324px",
      width: "400px",
      height: "444px"
    });
  });
});

function mountResizeHandle(): HTMLElement {
  const handle = document.createElement("div");
  handle.id = "biliscript-reading-resize-handle";
  handle.className = "biliscript-reading-resize-handle";
  readingView().appendChild(handle);
  return handle;
}

function makePointerEvent(
  type: string,
  init: { clientX?: number; button?: number; pointerId?: number } = {}
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    button: init.button ?? 0
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

describe("script-host 左边缘拖拽改宽", () => {
  it("贴栏形态默认填满右侧，向左拖动实时预览，松手后持久化", async () => {
    await loadModules();
    runRafSynchronously();

    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420, button: 0, pointerId: 7 }));
    expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe("1");
    expect(document.documentElement.getAttribute("data-biliscript-panel-resizing")).toBe("1");

    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1200, pointerId: 7 }));
    expect(vars(readingView())).toMatchObject({ left: "1200px", width: "720px" });
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(true);
    expect(coreState.state.settings.customPanelWidth).toBe(720);
    expect(sendMessage).not.toHaveBeenCalled();

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1200, pointerId: 7 }));
    expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe(null);
    expect(document.documentElement.getAttribute("data-biliscript-panel-resizing")).toBe(null);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidth: 720, customPanelWidthEnabled: true }
      },
      expect.any(Function)
    );
  });

  it("拖拽靠近默认右侧对齐线（±12px）时吸附，松手恢复默认填满右侧", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 720 });
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1200px", width: "720px" });

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1200 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1412 }));
    expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });
    expect(readingView().getAttribute("data-biliscript-script-snapped")).toBe("1");
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1412 }));
    expect(readingView().getAttribute("data-biliscript-script-snapped")).toBe(null);
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidthEnabled: false, customPanelWidth: 540 }
      },
      expect.any(Function)
    );

    sendMessage.mockClear();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1412 }));
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1412 }));
    expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("播放器降级模式：默认填满空隙起步零跳动，向左拖动允许覆盖播放器，拖回边缘吸附", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountPlayerChain(makeRect(0, 80, 1500, 560));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "1512px", width: "408px" });

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1512, button: 0 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1312 }));
    expect(vars(readingView())).toMatchObject({ left: "1312px", width: "608px" });

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1312 }));
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidth: 608, customPanelWidthEnabled: true }
      },
      expect.any(Function)
    );

    sendMessage.mockClear();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1312 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1502 }));
    expect(vars(readingView())).toMatchObject({ left: "1512px", width: "408px" });
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1502 }));
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidthEnabled: false, customPanelWidth: 540 }
      },
      expect.any(Function)
    );
  });

  it("拖拽宽度受 400 下限、960 上限与视口 320px 留白动态上限钳制", async () => {
    await loadModules();
    runRafSynchronously();
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true }) } });

    const anchor = mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1700 }));
    expect(vars(readingView())).toMatchObject({ left: "1520px", width: "400px" });

    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 400 }));
    expect(vars(readingView())).toMatchObject({ left: "960px", width: "960px" });
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 400 }));

    window.innerWidth = 1100;
    anchor.getBoundingClientRect = () => makeRect(740, 80, 360, 2000) as DOMRect;
    scriptHost.relayoutScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "320px", width: "780px" });
  });

  it("仅点击手柄未拖动：不改动设置也不持久化", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420 }));
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1420 }));

    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("pointercancel 回滚拖拽前状态，closeScriptHost 中途关闭清理全局属性", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1200 }));
    expect(vars(readingView()).width).toBe("720px");

    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 1200 }));
    expect(vars(readingView()).width).toBe("500px");
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(document.documentElement.getAttribute("data-biliscript-panel-resizing")).toBe(null);

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420 }));
    expect(document.documentElement.getAttribute("data-biliscript-panel-resizing")).toBe("1");
    scriptHost.closeScriptHost();
    expect(document.documentElement.getAttribute("data-biliscript-panel-resizing")).toBe(null);
  });

  it("底部停靠态与非主按键点击不启动水平拖拽，右贴边窄抽屉支持拖至 300px", async () => {
    await loadModules();
    runRafSynchronously();
    window.innerWidth = 780;
    window.innerHeight = 920;
    mountPlayerChain(makeRect(16, 94, 668, 376));
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(dockMode(readingView())).toBe("below");
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 200, button: 0 }));
    expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe(null);

    window.innerWidth = 900;
    window.innerHeight = 680;
    scriptHost.relayoutScriptHost();
    expect(dockMode(readingView())).toBe("drawer");
    expect(vars(readingView())).toMatchObject({ left: "540px", width: "360px" });
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 540, button: 0, pointerId: 5 }));
    expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe("1");
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 600, pointerId: 5 }));
    expect(vars(readingView())).toMatchObject({ left: "600px", width: "300px" });
    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 600, pointerId: 5 }));

    window.innerWidth = 1920;
    window.innerHeight = 768;
    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    scriptHost.relayoutScriptHost();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420, button: 2 }));
    expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe(null);
  });

  it("阻尼预告区卡住 400px，拖过 160px 触发收起预览，松手关闭且不污染已保存宽度", async () => {
    vi.useFakeTimers();
    try {
      exitReaderShellMock.mockClear();
      await loadModules();
      runRafSynchronously();
      const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
      vi.stubGlobal("chrome", { runtime: { sendMessage } });

      mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
      coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 640 });
      const handle = mountResizeHandle();
      readingView().classList.add("open");

      scriptHost.openScriptHost();
      expect(vars(readingView())).toMatchObject({ left: "1280px", width: "640px" });

      handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1280, pointerId: 3 }));
      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1700, pointerId: 3 }));
      expect(vars(readingView())).toMatchObject({ left: "1520px", width: "400px" });
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
      expect(readingView().style.getPropertyValue("--biliscript-script-drag-shift")).not.toBe("");
      expect(readingView().style.getPropertyValue("--biliscript-script-drag-content-opacity")).not.toBe("");
      expect(readingView().getAttribute("data-biliscript-script-drag-close-armed")).toBe("1");

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1770, pointerId: 3 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
      expect(readingView().style.getPropertyValue("--biliscript-script-drag-shift")).toBe("");
      expect(exitReaderShellMock).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1770, pointerId: 3 }));
      expect(readingView().getAttribute("data-biliscript-script-resizing")).toBe(null);
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
      expect(sendMessage).not.toHaveBeenCalled();
      expect(exitReaderShellMock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(220);
      expect(exitReaderShellMock).toHaveBeenCalledTimes(1);
      expect(exitReaderShellMock).toHaveBeenCalledWith({ skipTransition: true, reason: "manual" });
      expect(coreState.state.settings.customPanelWidthEnabled).toBe(true);
      expect(coreState.state.settings.customPanelWidth).toBe(640);
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("收起预览未松手时遵守 220px 迟滞回拉展开，并按当前指针落位持久化", async () => {
    vi.useFakeTimers();
    try {
      exitReaderShellMock.mockClear();
      await loadModules();
      runRafSynchronously();
      const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
      vi.stubGlobal("chrome", { runtime: { sendMessage } });

      mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
      const handle = mountResizeHandle();
      readingView().classList.add("open");

      scriptHost.openScriptHost();
      expect(vars(readingView())).toMatchObject({ left: "1420px", width: "500px" });

      handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1420, pointerId: 9 }));
      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1770, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1720, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1690, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe("1");
      expect(vars(readingView())).toMatchObject({ left: "1520px", width: "400px" });

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1300, pointerId: 9 }));
      expect(vars(readingView())).toMatchObject({ left: "1300px", width: "620px" });
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe("1");

      window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1300, pointerId: 9 }));
      expect(exitReaderShellMock).not.toHaveBeenCalled();
      expect(sendMessage).toHaveBeenCalledWith(
        {
          type: "save-settings",
          settings: { customPanelWidth: 620, customPanelWidthEnabled: true }
        },
        expect.any(Function)
      );

      await vi.advanceTimersByTimeAsync(220);
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("收起预览态中途 pointercancel 回滚拖拽前宽度且不关闭面板", async () => {
    exitReaderShellMock.mockClear();
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".right-container-inner", makeRect(1420, 80, 360, 2000));
    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 680 });
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1240, pointerId: 11 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1780, pointerId: 11 }));
    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");

    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 1780, pointerId: 11 }));
    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
    expect(vars(readingView())).toMatchObject({ left: "1240px", width: "680px" });
    expect(coreState.state.settings.customPanelWidth).toBe(680);
    expect(exitReaderShellMock).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("script-host B 站宽屏模式适配与吸顶顶栏避让", () => {
  it("宽屏下写入左对齐可用宽变量、面板固定避让吸顶顶栏且滚动后顶边不上顶进顶栏", async () => {
    await loadModules();
    window.innerWidth = 1536;
    window.innerHeight = 864;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1521);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1521, 64));
    const anchor = mountAnchor(".right-container-inner", makeRect(1032, 64, 350, 2000));
    const { host } = mountPlayerChain(makeRect(139, 168, 1243, 742));
    host.setAttribute("data-screen", "wide");

    scriptHost.openScriptHost();

    expect(dockMode(readingView())).toBe(null);
    expect(vars(readingView())).toEqual({
      left: "1101px",
      top: "72px",
      width: "420px",
      height: "792px"
    });
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe(
      "1101px"
    );

    vi.spyOn(window, "scrollY", "get").mockReturnValue(1300);
    anchor.getBoundingClientRect = () => makeRect(741, -1236, 350, 2000) as DOMRect;
    runRafSynchronously();
    host.setAttribute("data-screen", "mini");
    await Promise.resolve();
    window.dispatchEvent(new Event("scroll"));

    expect(vars(readingView())).toEqual({
      left: "1101px",
      top: "72px",
      width: "420px",
      height: "792px"
    });
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe(
      "1101px"
    );
  });

  it("宽屏下拖拽调宽实时同步左侧视频宽，收起预览与关闭/退出宽屏立即清理根属性", async () => {
    await loadModules();
    runRafSynchronously();
    window.innerWidth = 1536;
    window.innerHeight = 864;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1521);
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    mountAnchor(".bili-header__bar", makeRect(0, 0, 1521, 64));
    mountAnchor(".right-container-inner", makeRect(1032, 64, 350, 2000));
    const { host } = mountPlayerChain(makeRect(139, 168, 1243, 742));
    host.setAttribute("data-screen", "wide");
    const handle = mountResizeHandle();
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe(
      "1101px"
    );

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1101, pointerId: 21 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1001, pointerId: 21 }));
    expect(vars(readingView())).toMatchObject({ left: "1001px", width: "520px", top: "72px" });
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe(
      "1001px"
    );

    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1420, pointerId: 21 }));
    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);

    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 1420, pointerId: 21 }));
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe(
      "1101px"
    );

    host.setAttribute("data-screen", "normal");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe("");

    host.setAttribute("data-screen", "wide");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");

    scriptHost.closeScriptHost();
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(scriptHost.BILI_WIDE_AREA_WIDTH_VAR)).toBe("");
  });

  it("B 站网页全屏与全屏即时同步 HOST_FULLSCREEN_ATTR 并撤除宽屏根属性，退出后恢复", async () => {
    await loadModules();
    runRafSynchronously();
    window.innerWidth = 1536;
    window.innerHeight = 864;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1521);
    mountAnchor(".bili-header__bar", makeRect(0, 0, 1521, 64));
    mountAnchor(".right-container-inner", makeRect(1032, 64, 350, 2000));
    const { host } = mountPlayerChain(makeRect(139, 168, 1243, 742));
    host.setAttribute("data-screen", "wide");

    scriptHost.openScriptHost();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");

    host.setAttribute("data-screen", "web");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);

    host.setAttribute("data-screen", "wide");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");

    document.body.classList.add("player-mode-webfullscreen");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);

    document.body.classList.remove("player-mode-webfullscreen");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");

    scriptHost.closeScriptHost();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);
  });

  it("BewlyCat 宽屏切换即时响应 body.bewly-widescreen-active 且顶栏 .hide 切换不伸缩面板高度", async () => {
    await loadModules();
    runRafSynchronously();
    window.innerWidth = 1536;
    window.innerHeight = 864;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1521);
    const bewly = document.createElement("div");
    bewly.id = "bewly";
    const shadow = bewly.attachShadow({ mode: "open" });
    shadow.innerHTML = '<div class="top-bar-layer"><header class="top-bar"></header></div>';
    const topBar = shadow.querySelector<HTMLElement>(".top-bar")!;
    Object.defineProperty(topBar, "offsetHeight", { value: 64, configurable: true });
    document.body.append(bewly);
    mountAnchor(".right-container-inner", makeRect(1032, 64, 350, 2000));
    mountPlayerChain(makeRect(139, 168, 860, 500));

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ top: "64px", height: "800px" });
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);

    topBar.classList.add("hide");
    await Promise.resolve();
    await Promise.resolve();
    expect(vars(readingView())).toMatchObject({ top: "64px", height: "800px" });

    document.body.classList.add("bewly-widescreen-active");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe("1");
    expect(vars(readingView())).toMatchObject({ top: "64px", height: "800px" });

    document.body.classList.remove("bewly-widescreen-active");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.documentElement.getAttribute(scriptHost.BILI_WIDE_DOCK_ROOT_ATTR)).toBe(null);
  });

  it("YouTube ytd-watch-flexy[fullscreen] 与 #movie_player.ytp-fullscreen 同步 HOST_FULLSCREEN_ATTR", async () => {
    await loadModules();
    runRafSynchronously();
    coreState.clipState.setSite("youtube");
    window.innerWidth = 1536;
    window.innerHeight = 864;
    const flexy = document.createElement("ytd-watch-flexy");
    const player = document.createElement("div");
    player.id = "movie_player";
    player.className = "html5-video-player";
    flexy.append(player);
    document.body.append(flexy);

    scriptHost.openScriptHost();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);

    flexy.setAttribute("fullscreen", "");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe("1");

    flexy.removeAttribute("fullscreen");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);

    player.classList.add("ytp-fullscreen");
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe("1");

    scriptHost.closeScriptHost();
    expect(document.body.getAttribute(scriptHost.HOST_FULLSCREEN_ATTR)).toBe(null);
  });
});
