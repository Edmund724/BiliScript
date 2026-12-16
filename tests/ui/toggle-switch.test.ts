import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { resetActiveReaderHost, setActiveReaderHost } from "../../packages/reader/src/shared/active-host.js";
import { buildSettingsHtml } from "../../apps/extension/src/ui/settings-panel-html.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { initToggleSwitch, syncToggleSwitch } from "../../packages/reader/src/ui/toggle-switch.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

const TOGGLE_IDS = [
  "enableCostGuard",
  "allowPaidSearchProviders",
  "autoGenerateOverview",
  "overviewAiSummary",
  "overviewAiChapters",
  "overviewAiQuotes",
  "summaryIncludeComments",
  "summaryIncludeDanmaku",
  "enablePlayerAiQuickAction",
  "playerAiAutoExportNote",
  "noteIncludeKeyframes",
  "noteIncludeDateInFilename",
  "autoOpenReader",
  "showVideoPageReaderButton",
  "timestampSeekAutoPlay",
  "enableExtraPlaybackRates",
  "enableWatchLaterRemoveButton",
  "enableEnhancedPlayerSubtitles",
  "includeDateInFilename",
  "includeTimestampInBody",
  "enableDebugLogs",
  "enableAgentBridge",
  "chatInputGlow",
  "reduceTransparency",
  "readerSplitLayout",
  "showReaderThemeButton",
  "showReaderDetachButton",
  "liveShareVideoAudio",
  "liveVoicePriority",
  "liveLowBandwidth",
  "enablePlayerLiveQuickAction",
  "configBackupIncludeSecrets"
] as const;

function mountToggle(checked = false): { root: HTMLElement; input: HTMLInputElement; track: HTMLElement; thumb: HTMLElement; text: HTMLElement } {
  document.body.innerHTML = `
    <div class="biliscript-set-check biliscript-toggle-row">
      <span class="biliscript-toggle-text">测试开关</span>
      <label class="biliscript-toggle-switch">
        <input id="testToggle" type="checkbox" class="biliscript-toggle-input"${checked ? " checked" : ""} />
        <span class="biliscript-toggle-track" aria-hidden="true"><span class="biliscript-toggle-thumb"></span></span>
      </label>
    </div>`;
  const root = document.querySelector<HTMLElement>(".biliscript-toggle-row")!;
  const input = root.querySelector<HTMLInputElement>("input")!;
  const track = root.querySelector<HTMLElement>(".biliscript-toggle-track")!;
  const thumb = root.querySelector<HTMLElement>(".biliscript-toggle-thumb")!;
  const text = root.querySelector<HTMLElement>(".biliscript-toggle-text")!;
  return { root, input, track, thumb, text };
}

function pointerEvent(type: string, clientX: number): PointerEvent {
  return new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1 });
}

function fireClick(node: Element): void {
  node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function stubReducedMotion(): void {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  resetActiveReaderHost();
  resetSettingsPanelState();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  resetActiveReaderHost();
});

describe("模板壳结构契约", () => {
  it("所有开关行都有 text/input/track/thumb，input 与 track 相邻兄弟", () => {
    const host = document.createElement("div");
    host.innerHTML = buildSettingsHtml();
    const rows = host.querySelectorAll<HTMLElement>(".biliscript-toggle-row");

    expect(rows).toHaveLength(TOGGLE_IDS.length);
    rows.forEach((row) => {
      const input = row.querySelector<HTMLInputElement>("input.biliscript-toggle-input");
      const track = row.querySelector<HTMLElement>(".biliscript-toggle-track");
      const thumb = row.querySelector<HTMLElement>(".biliscript-toggle-thumb");
      const text = row.querySelector<HTMLElement>(".biliscript-toggle-text");
      expect(input, "行内必须有原生 input").toBeTruthy();
      expect(track, "行内必须有轨道").toBeTruthy();
      expect(thumb, "轨道内必须有滑块").toBeTruthy();
      expect(thumb!.parentElement).toBe(track);
      expect(text?.textContent?.trim(), "文字列非空").toBeTruthy();
      expect(row.querySelector(".biliscript-toggle-switch"), "开关本体外壳").toBeTruthy();
      expect(input!.nextElementSibling).toBe(track);
      expect(input!.checked).toBe(false);
    });
    rows.forEach((row) => {
      expect(TOGGLE_IDS).toContain(row.querySelector("input")!.id as (typeof TOGGLE_IDS)[number]);
    });
  });
});

describe("initToggleSwitch：接线与值源语义", () => {
  it("幂等：重复 init 不重建 DOM、不重复登记", () => {
    const { input, track } = mountToggle();
    initToggleSwitch(input);
    const trackRef = track;
    initToggleSwitch(input);
    expect(input.dataset.toggleSwitchInitialized).toBe("1");
    expect(input.nextElementSibling).toBe(trackRef);
  });

  it("壳结构不符（input 后无轨道）时不接线也不抛错", () => {
    document.body.innerHTML = '<label><input id="lonely" type="checkbox" /></label>';
    const input = document.getElementById("lonely") as HTMLInputElement;
    expect(() => initToggleSwitch(input)).not.toThrow();
    expect(input.dataset.toggleSwitchInitialized).toBeUndefined();
    expect(() => syncToggleSwitch(input)).not.toThrow();
  });

  it("原生 input 留在原位：不内联 display:none（键盘/读屏可用性靠它）", () => {
    const { input } = mountToggle();
    initToggleSwitch(input);
    expect(input.isConnected).toBe(true);
    expect(input.style.display).not.toBe("none");
    expect(input.type).toBe("checkbox");
  });

  it("初始化时按现值摆滑块（reduced-motion 下同步到位）", () => {
    stubReducedMotion();
    const { input, thumb } = mountToggle(true);
    initToggleSwitch(input);
    expect(thumb.style.transform).toBe("translateX(16px)");
  });

  it("syncToggleSwitch：外部写 .checked 后视觉吸附现值，且不派发 change", () => {
    stubReducedMotion();
    const { input, thumb } = mountToggle();
    initToggleSwitch(input);
    const onChange = vi.fn();
    input.addEventListener("change", onChange);

    input.checked = true;
    syncToggleSwitch(input);
    expect(thumb.style.transform).toBe("translateX(16px)");
    expect(onChange).not.toHaveBeenCalled();

    input.checked = false;
    syncToggleSwitch(input);
    expect(thumb.style.transform).toBe("none");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("点击与键盘路径：change 驱动弹簧", () => {
  it("点击左侧描述文字不触发切换，仅点击开关本体切换", () => {
    stubReducedMotion();
    const { input, text, track } = mountToggle();
    initToggleSwitch(input);
    const onChange = vi.fn();
    input.addEventListener("change", onChange);

    fireClick(text);
    expect(input.checked).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    fireClick(track);
    expect(input.checked).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("reduced-motion：change 事件把滑块瞬时吸到对应侧", () => {
    stubReducedMotion();
    const { input, thumb } = mountToggle();
    initToggleSwitch(input);

    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(thumb.style.transform).toBe("translateX(16px)");

    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(thumb.style.transform).toBe("none");
  });

  it("普通模式：change 后经 RAF 弹簧最终到位", async () => {
    const { input, thumb } = mountToggle();
    initToggleSwitch(input);

    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(thumb.style.transform).toBe("translateX(16px)");
    });
  });
});

describe("拖拽：位置过半 + 松手速度决定吸附侧", () => {
  it("拖过中线松手：翻转 checked 并派发一次 change", () => {
    stubReducedMotion();
    const { input, track } = mountToggle();
    initToggleSwitch(input);
    const onChange = vi.fn();
    input.addEventListener("change", onChange);

    track.dispatchEvent(pointerEvent("pointerdown", 0));
    track.dispatchEvent(pointerEvent("pointermove", 12));
    track.dispatchEvent(pointerEvent("pointerup", 12));

    expect(input.checked).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("从开拖回关侧（未过中线）松手：翻转 checked 并派发一次 change", () => {
    stubReducedMotion();
    const { input, track, thumb } = mountToggle(true);
    initToggleSwitch(input);
    const onChange = vi.fn();
    input.addEventListener("change", onChange);

    track.dispatchEvent(pointerEvent("pointerdown", 16));
    track.dispatchEvent(pointerEvent("pointermove", 4));
    track.dispatchEvent(pointerEvent("pointerup", 4));

    expect(input.checked).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(thumb.style.transform).toBe("none");
  });

  it("拖拽松手后到达的 click 被抑制：不再二次翻转", () => {
    stubReducedMotion();
    const { input, track } = mountToggle();
    initToggleSwitch(input);

    track.dispatchEvent(pointerEvent("pointerdown", 0));
    track.dispatchEvent(pointerEvent("pointermove", 12));
    track.dispatchEvent(pointerEvent("pointerup", 12));
    expect(input.checked).toBe(true);

    fireClick(track);
    expect(input.checked).toBe(true);
  });

  it("拖拽松手后若未产生 click，兜底清理抑制监听不误伤后续正常点击", () => {
    vi.useFakeTimers();
    try {
      stubReducedMotion();
      const { input, track } = mountToggle();
      initToggleSwitch(input);

      track.dispatchEvent(pointerEvent("pointerdown", 0));
      track.dispatchEvent(pointerEvent("pointermove", 12));
      track.dispatchEvent(pointerEvent("pointerup", 12));
      expect(input.checked).toBe(true);

      vi.runAllTimers();
      fireClick(track);
      expect(input.checked).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("点击（位移不过阈值）组件不插手：不翻转 checked", () => {
    stubReducedMotion();
    const { input, track } = mountToggle();
    initToggleSwitch(input);

    track.dispatchEvent(pointerEvent("pointerdown", 8));
    track.dispatchEvent(pointerEvent("pointerup", 9));

    expect(input.checked).toBe(false);
  });

  it("拖拽周期缓存滑轨几何，move 阶段不重复触发强制布局，resize 时主动刷新", () => {
    stubReducedMotion();
    const { input, track, thumb } = mountToggle();
    let rectCalls = 0;
    thumb.getBoundingClientRect = () => {
      rectCalls++;
      return { width: 20.8 } as DOMRect;
    };
    Object.defineProperty(track, "clientWidth", { value: 40, configurable: true });

    initToggleSwitch(input);
    const initialCalls = rectCalls;

    track.dispatchEvent(pointerEvent("pointerdown", 0));
    const downCalls = rectCalls;

    for (let x = 4; x <= 8; x++) {
      track.dispatchEvent(pointerEvent("pointermove", x));
    }
    expect(rectCalls - downCalls).toBe(0);

    const beforeResizeCalls = rectCalls;
    window.dispatchEvent(new Event("resize"));
    expect(rectCalls).toBeGreaterThan(beforeResizeCalls);

    track.dispatchEvent(pointerEvent("pointerup", 8));
  });

  it("拖拽取消（pointercancel）恢复未吸附状态且不翻转 checked", () => {
    stubReducedMotion();
    const { input, track, thumb } = mountToggle();
    initToggleSwitch(input);
    const onChange = vi.fn();
    input.addEventListener("change", onChange);

    track.dispatchEvent(pointerEvent("pointerdown", 0));
    track.dispatchEvent(pointerEvent("pointermove", 15));
    expect(thumb.style.transform).not.toBe("none");

    track.dispatchEvent(pointerEvent("pointercancel", 15));
    expect(input.checked).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(thumb.style.transform).toBe("none");
  });

  it("pointerdown 调用 setPointerCapture，仅忽略 NotFoundError / InvalidStateError 而不吞非预期异常", () => {
    stubReducedMotion();
    const { input, track } = mountToggle();
    initToggleSwitch(input);

    track.dispatchEvent(pointerEvent("pointerdown", 0));
    expect(track.hasPointerCapture(1)).toBe(true);
    track.dispatchEvent(pointerEvent("pointerup", 0));

    for (const name of ["NotFoundError", "InvalidStateError"]) {
      track.setPointerCapture = () => {
        throw new DOMException("expected", name);
      };
      track.dispatchEvent(pointerEvent("pointerdown", 0));
      track.dispatchEvent(pointerEvent("pointermove", 12));
      track.dispatchEvent(pointerEvent("pointerup", 12));
    }
    expect(input.checked).toBe(true);

    const errors: unknown[] = [];
    const onWindowError = (event: ErrorEvent) => {
      event.preventDefault();
      errors.push(event.error);
    };
    window.addEventListener("error", onWindowError);
    try {
      track.setPointerCapture = () => {
        throw new TypeError("unexpected toggle capture failure");
      };
      track.dispatchEvent(pointerEvent("pointerdown", 0));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(TypeError);
    } finally {
      window.removeEventListener("error", onWindowError);
    }
  });
});

describe("设置面板集成：接线与水合", () => {
  it("进入系统设置时初始化备份开关，水合滑块吸附现值", async () => {
    stubReducedMotion();
    document.body.innerHTML = '<div id="biliscript-reading-settings-host"></div>';
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const sent: { type: string }[] = [];
    installSettingsPanelBus({
      "get-settings": () => ({ ok: true, settings: { includeDateInFilename: true, asrAutoFallback: "always" } })
    });
    const origSendMessage = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = ((message: { type: string }, callback?: (response?: unknown) => void) => {
      sent.push({ type: message.type });
      return origSendMessage(message, callback);
    }) as typeof chrome.runtime.sendMessage;

    await renderReaderSettingsPanel();
    expect(sent.some((m) => m.type === "asr-providers-list")).toBe(true);

    expect(host.querySelector<HTMLInputElement>("#configBackupIncludeSecrets")!.dataset.toggleSwitchInitialized).toBeUndefined();
    host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    TOGGLE_IDS.forEach((id) => {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
      expect(input.dataset.toggleSwitchInitialized, `${id} 已被 initToggleSwitch 接线`).toBe("1");
    });
    const onThumb = host.querySelector<HTMLElement>("#includeDateInFilename ~ .biliscript-toggle-track .biliscript-toggle-thumb")!;
    expect(onThumb.style.transform).toBe("translateX(16px)");
    const offThumb = host.querySelector<HTMLElement>("#enableDebugLogs ~ .biliscript-toggle-track .biliscript-toggle-thumb")!;
    expect(offThumb.style.transform).toBe("none");

    const autoInput = host.querySelector<HTMLInputElement>("#autoGenerateOverview")!;
    const autoRow = autoInput.closest<HTMLElement>(".biliscript-toggle-row")!;
    const summaryInput = host.querySelector<HTMLInputElement>("#overviewAiSummary")!;
    const chaptersInput = host.querySelector<HTMLInputElement>("#overviewAiChapters")!;
    const quotesInput = host.querySelector<HTMLInputElement>("#overviewAiQuotes")!;
    expect(autoInput.disabled).toBe(false);

    for (const input of [summaryInput, chaptersInput, quotesInput]) {
      input.checked = false;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    expect(autoInput.disabled).toBe(true);
    expect(autoRow.classList.contains("is-disabled")).toBe(true);

    summaryInput.checked = true;
    summaryInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(autoInput.disabled).toBe(false);
    expect(autoRow.classList.contains("is-disabled")).toBe(false);
  });
});

describe("解析弹簧微拉伸与面板拖拽缩放守卫", () => {
  it("按住开关时滑块横向微拉伸约 2-3px，松手按弹簧回弹至正圆", async () => {
    const { input, track, thumb } = mountToggle();
    initToggleSwitch(input);

    track.dispatchEvent(pointerEvent("pointerdown", 4));
    expect(track.dataset.pressed).toBe("1");

    await vi.waitFor(() => {
      const match = thumb.style.width.match(/\+\s*([\d.]+)px\)/);
      expect(match).not.toBeNull();
      const stretchPx = Number(match![1]);
      expect(stretchPx).toBeGreaterThanOrEqual(2);
      expect(stretchPx).toBeLessThanOrEqual(3);
    });
    expect(track.dataset.stretching).toBe("1");

    track.dispatchEvent(pointerEvent("pointerup", 4));
    expect(track.dataset.pressed).toBeUndefined();

    await vi.waitFor(() => {
      expect(thumb.style.width).toBe("");
      expect(thumb.style.marginLeft).toBe("");
      expect(track.dataset.stretching).toBeUndefined();
    });
  });

  it("开启态按住时滑块向左内延展并应用负 marginLeft 锚定右缘", async () => {
    const { input, track, thumb } = mountToggle(true);
    initToggleSwitch(input);

    track.dispatchEvent(pointerEvent("pointerdown", 16));
    await vi.waitFor(() => {
      const widthMatch = thumb.style.width.match(/\+\s*([\d.]+)px\)/);
      expect(widthMatch).not.toBeNull();
      expect(Number(widthMatch![1])).toBeGreaterThanOrEqual(2);
      expect(Number.parseFloat(thumb.style.marginLeft)).toBeLessThan(-1.5);
    });

    track.dispatchEvent(pointerEvent("pointerup", 16));
    await vi.waitFor(() => {
      expect(thumb.style.width).toBe("");
      expect(thumb.style.marginLeft).toBe("");
    });
  });

  it("reduced-motion 与面板拖拽缩放期间禁用按压微拉伸并瞬时落位", () => {
    stubReducedMotion();
    const { input: rmInput, track: rmTrack, thumb: rmThumb } = mountToggle();
    initToggleSwitch(rmInput);

    rmTrack.dispatchEvent(pointerEvent("pointerdown", 4));
    expect(rmTrack.dataset.pressed).toBeUndefined();
    expect(rmThumb.style.width).toBe("");
    rmTrack.dispatchEvent(pointerEvent("pointerup", 4));

    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;

    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    try {
      const { input, track, thumb } = mountToggle();
      initToggleSwitch(input);

      track.dispatchEvent(pointerEvent("pointerdown", 4));
      expect(track.dataset.pressed).toBeUndefined();
      expect(thumb.style.width).toBe("");
      track.dispatchEvent(pointerEvent("pointerup", 4));

      input.checked = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      expect(thumb.style.transform).toBe("translateX(16px)");
    } finally {
      document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    }
  });

  it("点击切换与松手回弹中途关闭独立窗并切回宿主文档时立即收敛状态且后续切换正常", async () => {
    const createMockDetachedHost = () => {
      const detachedDoc = document.implementation.createHTMLDocument("detached-toggle");
      const callbacks = new Map<number, FrameRequestCallback>();
      let now = 100;
      let nextId = 1;
      const cancelSpy = vi.fn((id: number) => {
        callbacks.delete(id);
      });
      const detachedWin = {
        document: detachedDoc,
        closed: false,
        performance: { now: () => now },
        requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
          const id = nextId++;
          callbacks.set(id, cb);
          return id;
        }),
        cancelAnimationFrame: cancelSpy,
        matchMedia: vi.fn((query: string) => ({
          matches: false,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          onchange: null,
          dispatchEvent: () => false
        })),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      } as unknown as Window & { closed: boolean };
      Object.defineProperty(detachedDoc, "defaultView", {
        value: detachedWin,
        configurable: true
      });
      return {
        doc: detachedDoc,
        win: detachedWin,
        cancelSpy,
        pendingCount: () => callbacks.size,
        step(dtMs = 16) {
          now += dtMs;
          const batch = Array.from(callbacks.entries());
          callbacks.clear();
          for (const [, cb] of batch) {
            cb(now);
          }
        }
      };
    };

    const clickHost = createMockDetachedHost();
    setActiveReaderHost(clickHost.doc, clickHost.win);
    const { root: clickRoot, input: clickInput, track: clickTrack, thumb: clickThumb } = mountToggle();
    clickHost.doc.body.appendChild(clickRoot);
    initToggleSwitch(clickInput);

    clickInput.checked = true;
    clickInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(clickHost.pendingCount()).toBeGreaterThan(0);
    clickHost.step(16);
    expect(clickThumb.style.transform).not.toBe("translateX(16px)");

    clickHost.win.closed = true;
    document.body.appendChild(clickRoot);
    resetActiveReaderHost();

    expect(clickHost.cancelSpy).toHaveBeenCalled();
    expect(clickHost.pendingCount()).toBe(0);
    expect(clickThumb.style.transform).toBe("translateX(16px)");
    expect(clickThumb.style.width).toBe("");
    expect(clickThumb.style.marginLeft).toBe("");
    expect(clickTrack.dataset.stretching).toBeUndefined();
    expect(clickTrack.dataset.pressed).toBeUndefined();

    clickInput.checked = false;
    clickInput.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(clickThumb.style.transform).toBe("none");
    });

    const releaseHost = createMockDetachedHost();
    setActiveReaderHost(releaseHost.doc, releaseHost.win);
    const { root: releaseRoot, input: releaseInput, track: releaseTrack, thumb: releaseThumb } = mountToggle();
    releaseHost.doc.body.appendChild(releaseRoot);
    initToggleSwitch(releaseInput);

    releaseTrack.dispatchEvent(pointerEvent("pointerdown", 0));
    releaseHost.step(16);
    releaseHost.step(16);
    expect(releaseTrack.dataset.stretching).toBe("1");

    releaseTrack.dispatchEvent(pointerEvent("pointermove", 12));
    releaseTrack.dispatchEvent(pointerEvent("pointerup", 12));
    expect(releaseInput.checked).toBe(true);
    expect(releaseHost.pendingCount()).toBeGreaterThan(0);
    releaseHost.step(16);
    expect(releaseTrack.dataset.stretching).toBe("1");

    releaseHost.win.closed = true;
    document.body.appendChild(releaseRoot);
    resetActiveReaderHost();

    expect(releaseHost.cancelSpy).toHaveBeenCalled();
    expect(releaseHost.pendingCount()).toBe(0);
    expect(releaseTrack.dataset.stretching).toBeUndefined();
    expect(releaseTrack.dataset.pressed).toBeUndefined();
    expect(releaseThumb.style.width).toBe("");
    expect(releaseThumb.style.marginLeft).toBe("");
    expect(releaseThumb.style.transform).toBe("translateX(16px)");

    releaseInput.checked = false;
    releaseInput.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(releaseThumb.style.transform).toBe("none");
    });
  });
});
