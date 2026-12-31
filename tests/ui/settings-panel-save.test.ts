import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { clickSegmentedOption, segmentedOptions, segmentedValue } from "../helpers/settings-segmented.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { DEFAULT_AI_SYSTEM_PROMPT } from "@biliscript/core/settings/default-prompts";

vi.mock("../../apps/extension/src/ai/provider-test.js", () => ({
  testAiProviderConnection: vi.fn(async () => ({ ok: true }))
}));

import { state } from "@biliscript/reader/state/page-state";
import { buildModelOptionValue } from "@biliscript/core/shared/selected-provider";
import { applyChatDisplaySettings } from "../../apps/extension/src/reader/chat/display-settings.js";
import { buildSettingsHtml } from "../../apps/extension/src/ui/settings-panel-html.js";
import { disposeReaderSettingsPanel, renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { flushMicrotasks, resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";

type SentMessage = { type: string; settings?: Record<string, unknown>; [key: string]: unknown };
type MessageResponder = (message: SentMessage) => Record<string, unknown>;
type SendMessageMock = Mock<(message: SentMessage, callback?: (response?: unknown) => void) => undefined>;

let sendMessageMock: SendMessageMock | null = null;

function installMessageBus(overrides: Record<string, MessageResponder> = {}): SentMessage[] {
  const host = installSettingsPanelBus<SentMessage>({
    "ai-providers-save": () => ({ ok: true, providers: [] }),
    "asr-providers-save": () => ({ ok: true, providers: [] }),
    "request-provider-origins": () => ({ ok: true }),
    ...overrides
  });
  sendMessageMock = host.sendMessage as SendMessageMock;
  return host.sent;
}

async function mountPanel(): Promise<HTMLElement> {
  document.body.innerHTML = '<div id="biliscript-reading-view"><div id="biliscript-reading-settings-host"></div></div>';
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  expect(sendMessageMock!.mock.calls.some(([message]) => message.type === "asr-providers-list")).toBe(true);
  return host;
}

function messageTypes(sent: SentMessage[]): string[] {
  return sent.map((message) => message.type);
}

function lastStatus(host: HTMLElement): HTMLElement {
  return host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!;
}

function fireClick(node: Element): void {
  node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeEach(() => {
  resetSettingsPanelState();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("设置分区渲染隔离与外点关闭委托（M15 INP）", () => {
  it("自定义下拉展开时按需挂载 document capture click 监听，外点收起下拉并立即卸载监听", async () => {
    installMessageBus();
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");

    const host = await mountPanel();
    expect(addSpy.mock.calls.filter(([type]) => type === "click")).toHaveLength(0);

    const wrapper = host.querySelector("#downloadFormat")!.closest<HTMLElement>(".custom-select-wrapper")!;
    const trigger = wrapper.querySelector(".custom-select-trigger")!;
    fireClick(trigger);

    const dropdown = wrapper.querySelector<HTMLElement>(".custom-select-dropdown")!;
    expect(dropdown.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const clickAddCalls = addSpy.mock.calls.filter(([type, , options]) => type === "click" && options === true);
    expect(clickAddCalls).toHaveLength(1);

    fireClick(document.body);
    expect(dropdown.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const clickRemoveCalls = removeSpy.mock.calls.filter(
      ([type, listener, options]) => type === "click" && listener === clickAddCalls[0][1] && options === true
    );
    expect(clickRemoveCalls).toHaveLength(1);
  });

  it("分区只隔离布局与样式，允许弹层溢出", () => {
    const css = readFileSync(join(process.cwd(), "packages/reader/src/styles/reader-settings-shell.css"), "utf8");
    const group = css.match(/\.biliscript-set-group\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(group).toMatch(/contain:\s*layout style;/);
    expect(group).not.toContain("content-visibility");
  });

  it("分区含展开中的下拉时整区抬升（:has 配对 layout containment 的堆叠上下文）", () => {
    const css = readFileSync(
      join(process.cwd(), "packages/reader/src/styles/reader-settings-rows.css"),
      "utf8"
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selector: match[1].replace(/\s+/g, " ").trim(),
      body: match[2]
    }));
    const lifting = rules.filter((rule) => rule.selector.includes(":has(.custom-select-dropdown:not([hidden]))"));

    expect(lifting.length, "缺少「分区含展开中的下拉即抬升」规则").toBeGreaterThan(0);
    lifting.forEach((rule) => {
      expect(rule.selector).toContain("#biliscript-reading-view");
      expect(rule.selector).toContain(".biliscript-reading-settings-host");
      expect(rule.selector).toContain(".biliscript-set-group");
      expect(rule.body).toMatch(/position:\s*relative/);
      expect(rule.body).toMatch(/z-index:\s*var\(--biliscript-z-raised\)\s*;/);
    });
    const semantic = readFileSync(join(process.cwd(), "packages/reader/src/styles/reader-gate.css"), "utf8");
    const primitive = readFileSync(join(process.cwd(), "packages/reader/src/styles/tokens-primitive.css"), "utf8");
    expect(semantic).toMatch(/--biliscript-z-raised:\s*var\(--biliscript-primitive-z-raised\)\s*;/);
    expect(primitive).toMatch(/--biliscript-primitive-z-raised:\s*[1-9]\d*\s*;/);
  });

  it("常态全关时 document 零 click 监听；宿主 bubble stopPropagation 下仍由 capture 监听收起下拉", async () => {
    installMessageBus();
    const addSpy = vi.spyOn(document, "addEventListener");
    const host = await mountPanel();

    expect(
      document.querySelector(
        '.ai-provider-model-dropdown:not([hidden]), .custom-select-dropdown:not([hidden])'
      )
    ).toBeNull();
    expect(addSpy.mock.calls.filter(([type]) => type === "click")).toHaveLength(0);

    host.addEventListener("click", (e) => e.stopPropagation());
    const wrapper = host.querySelector("#downloadFormat")!.closest<HTMLElement>(".custom-select-wrapper")!;
    const trigger = wrapper.querySelector(".custom-select-trigger")!;
    const dropdown = wrapper.querySelector<HTMLElement>(".custom-select-dropdown")!;

    fireClick(trigger);
    expect(dropdown.hidden).toBe(false);

    fireClick(host);
    expect(dropdown.hidden).toBe(true);
  });
});

describe("设置项即时保存与生效", () => {
  it("更改设置项：自动单路落盘，状态条提示已保存且无保存设置按钮", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();

    expect(host.querySelector("#biliscriptSettingsSaveBtn")).toBeNull();

    const debugLogsInput = host.querySelector<HTMLInputElement>("#enableDebugLogs")!;
    debugLogsInput.checked = true;
    debugLogsInput.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(sent.some((message) => message.type === "save-settings")).toBe(true);
    });

    const types = messageTypes(sent);
    expect(types).toContain("save-settings");
    expect(types).not.toContain("request-provider-origins");
    expect(types).not.toContain("ai-providers-save");
    expect(types).not.toContain("asr-providers-save");

    const saveMessage = sent.find((message) => message.type === "save-settings" && message.settings?.enableDebugLogs !== undefined)!;
    expect(saveMessage.settings).toMatchObject({
      enableDebugLogs: true
    });

    const status = lastStatus(host);
    expect(status.textContent).toBe("已保存");
    expect(status.dataset.error).toBe("false");
  });

  it("内容宽度分段控件：点击与方向键即时保存、重复点当前档不落盘并同步呈现 dataset", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openAppearanceBtn")!.click();
    const tablist = host.querySelector<HTMLElement>("#readerContentWidth")!;
    const standardBtn = tablist.querySelector<HTMLButtonElement>('[data-value="standard"]')!;
    const fillBtn = tablist.querySelector<HTMLButtonElement>('[data-value="fill"]')!;
    const readingView = document.getElementById("biliscript-reading-view")!;

    expect(standardBtn.getAttribute("aria-selected")).toBe("true");
    expect(standardBtn.tabIndex).toBe(0);
    expect(fillBtn.tabIndex).toBe(-1);

    fireClick(fillBtn);
    expect(fillBtn.getAttribute("aria-selected")).toBe("true");
    expect(fillBtn.tabIndex).toBe(0);
    expect(standardBtn.tabIndex).toBe(-1);
    expect(state.settings.readerContentWidth).toBe("fill");
    expect(readingView.dataset.biliscriptContentWidth).toBe("fill");

    await waitForFast(() => {
      expect(sent.some((m) => m.type === "save-settings" && m.settings?.readerContentWidth === "fill")).toBe(true);
    });

    const countAfterFill = sent.filter((m) => m.type === "save-settings").length;
    fireClick(fillBtn);
    await flushMicrotasks();
    expect(sent.filter((m) => m.type === "save-settings")).toHaveLength(countAfterFill);

    fillBtn.focus();
    tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    await waitForFast(() => {
      expect(sent.some((m) => m.type === "save-settings" && m.settings?.readerContentWidth === "standard")).toBe(true);
    });
    expect(standardBtn.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(standardBtn);
    expect(state.settings.readerContentWidth).toBe("standard");
    expect(readingView.dataset.biliscriptContentWidth).toBe("standard");
  });

  it("表格显示分段控件：点击换行与横滚即时保存并同步呈现 dataset", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();
    const tablist = host.querySelector<HTMLElement>("#readerTableDisplay")!;
    const autoBtn = tablist.querySelector<HTMLButtonElement>('[data-value="auto"]')!;
    const wrapBtn = tablist.querySelector<HTMLButtonElement>('[data-value="wrap"]')!;
    const scrollBtn = tablist.querySelector<HTMLButtonElement>('[data-value="scroll"]')!;
    const readingView = document.getElementById("biliscript-reading-view")!;

    expect(autoBtn.getAttribute("aria-selected")).toBe("true");

    fireClick(wrapBtn);
    expect(wrapBtn.getAttribute("aria-selected")).toBe("true");
    expect(state.settings.readerTableDisplay).toBe("wrap");
    expect(readingView.dataset.biliscriptTableDisplay).toBe("wrap");

    fireClick(scrollBtn);
    expect(scrollBtn.getAttribute("aria-selected")).toBe("true");
    expect(state.settings.readerTableDisplay).toBe("scroll");
    expect(readingView.dataset.biliscriptTableDisplay).toBe("scroll");

    await waitForFast(() => {
      expect(sent.some((m) => m.type === "save-settings" && m.settings?.readerTableDisplay === "wrap")).toBe(true);
      expect(sent.some((m) => m.type === "save-settings" && m.settings?.readerTableDisplay === "scroll")).toBe(true);
    });
  });

  it("内容宽度分段控件：落盘失败时回滚内存态、aria 选中态与呈现 dataset", async () => {
    installMessageBus({
      "get-settings": () => ({ ok: true, settings: { readerContentWidth: "standard" } }),
      "save-settings": () => ({ ok: false, error: "同步存储写入失败" })
    });
    const host = await mountPanel();
    const tablist = host.querySelector<HTMLElement>("#readerContentWidth")!;
    const standardBtn = tablist.querySelector<HTMLButtonElement>('[data-value="standard"]')!;
    const fillBtn = tablist.querySelector<HTMLButtonElement>('[data-value="fill"]')!;
    const readingView = document.getElementById("biliscript-reading-view")!;

    fireClick(fillBtn);
    expect(fillBtn.getAttribute("aria-selected")).toBe("true");

    await waitForFast(() => {
      expect(lastStatus(host).textContent).toBe("同步存储写入失败");
    });
    expect(state.settings.readerContentWidth).toBe("standard");
    expect(standardBtn.getAttribute("aria-selected")).toBe("true");
    expect(standardBtn.tabIndex).toBe(0);
    expect(fillBtn.getAttribute("aria-selected")).toBe("false");
    expect(fillBtn.tabIndex).toBe(-1);
    expect(readingView.dataset.biliscriptContentWidth).toBe("standard");
  });

  it("各设置项改动落盘载荷键面 ⊆ DEFAULT_SETTINGS 键面", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();

    const formatSelect = host.querySelector<HTMLSelectElement>("#downloadFormat")!;
    formatSelect.value = "txt";
    formatSelect.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(sent.some((message) => message.type === "save-settings")).toBe(true);
    });

    const saveMessage = sent.find((message) => message.type === "save-settings")!;
    expect(saveMessage.settings).toBeTruthy();
    const keyFace = new Set(Object.keys(DEFAULT_SETTINGS));
    const stray = Object.keys(saveMessage.settings!).filter((key) => !keyFace.has(key));
    expect(stray, `保存载荷含键面外键：${stray.join(", ")}`).toEqual([]);
  });

  it("save-settings 失败：状态条报错", async () => {
    installMessageBus({ "save-settings": () => ({ ok: false, error: "写入失败" }) });
    const host = await mountPanel();

    const debugLogsInput = host.querySelector<HTMLInputElement>("#enableDebugLogs")!;
    debugLogsInput.checked = true;
    debugLogsInput.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(lastStatus(host).textContent).toBe("写入失败");
    });

    expect(lastStatus(host).dataset.error).toBe("true");
  });

  it("storage.onChanged 仅同步变更项，直接采用传入的主题并保留未变更的转写策略", async () => {
    const addListenerCalls: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void> = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      addListenerCalls.push(fn);
    });
    installMessageBus({
      "get-settings": () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, asrAutoFallback: "always" } })
    });
    const host = await mountPanel();

    const paidToggle = host.querySelector<HTMLInputElement>("#allowPaidSearchProviders")!;
    const maxCallsSlider = host.querySelector<HTMLInputElement>("#webSearchMaxToolCalls")!;
    expect(segmentedValue(host, "asrAutoFallback")).toBe("always");
    expect(segmentedOptions(host, "asrAutoFallback").map(([value]) => value)).toEqual(["always", "on-demand", "manual"]);
    expect(paidToggle.checked).toBe(false);

    expect(() => {
      for (const listener of addListenerCalls) {
        listener(
          {
            allowPaidSearchProviders: { oldValue: false, newValue: true },
            readerTheme: { newValue: "dark" },
            webSearchMaxToolCalls: { oldValue: 2, newValue: 5 }
          },
          "sync"
        );
      }
    }).not.toThrow();

    expect(segmentedValue(host, "asrAutoFallback")).toBe("always");
    expect(paidToggle.checked).toBe(true);
    expect(host.querySelector<HTMLSelectElement>("#readerTheme")!.value).toBe("dark");
    expect(maxCallsSlider.value).toBe("5");
  });

  it("asrAutoFallback 三档选择器切换时保存对应策略并同步外部旧布尔值迁移", async () => {
    const saved: Array<Record<string, unknown>> = [];
    installMessageBus({
      "get-settings": () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, asrAutoFallback: false } }),
      "save-settings": (msg) => {
        saved.push((msg.settings as Record<string, unknown>) || {});
        return { ok: true };
      }
    });
    const host = await mountPanel();
    expect(segmentedValue(host, "asrAutoFallback")).toBe("on-demand");

    clickSegmentedOption(host, "asrAutoFallback", "manual");
    await waitForFast(() => {
      expect(saved).toContainEqual({ asrAutoFallback: "manual" });
    });

    clickSegmentedOption(host, "asrAutoFallback", "always");
    await waitForFast(() => {
      expect(saved).toContainEqual({ asrAutoFallback: "always" });
    });
  });

  it("画面字幕优先级选择器映射 ocrEnabled 布尔值并保存", async () => {
    const saved: Array<Record<string, unknown>> = [];
    installMessageBus({
      "get-settings": () => ({ ok: true, settings: { ...DEFAULT_SETTINGS, ocrEnabled: true } }),
      "save-settings": (msg) => {
        saved.push((msg.settings as Record<string, unknown>) || {});
        return { ok: true };
      }
    });
    const host = await mountPanel();
    expect(segmentedValue(host, "ocrEnabled")).toBe("true");
    expect(segmentedOptions(host, "ocrEnabled")).toEqual([
      ["true", "优先识别画面字幕"],
      ["false", "优先语音转写"]
    ]);

    clickSegmentedOption(host, "ocrEnabled", "false");
    await waitForFast(() => {
      expect(saved).toContainEqual({ ocrEnabled: false });
    });
  });
});

describe("设置抽屉模板：笔记导出区块已删除", () => {
  it("不含三个笔记属性区块，对应的 id 与行控点全部消失", async () => {
    installMessageBus();
    const host = await mountPanel();

    for (const label of ["笔记属性", "自定义属性", "正文附加段落"]) {
      expect(host.textContent, `仍渲染「${label}」区块`).not.toContain(label);
    }
    for (const id of [
      "tags",
      "includeHotCommentsInNote",
      "includePlayerEmbedInNote",
      "fixedPropertiesList",
      "fixedPropertiesEmpty",
      "addFixedPropertyBtn",
      "noteSectionsList",
      "noteSectionsEmpty",
      "addNoteSectionBtn"
    ]) {
      expect(host.querySelector(`#${id}`), `#${id} 应随笔记导出一并删除`).toBeNull();
    }
    expect(host.querySelectorAll('input[name="frontmatterField"]')).toHaveLength(0);
    expect(host.querySelector(".fixed-properties-list")).toBeNull();
    expect(host.querySelector(".note-sections-list")).toBeNull();
  });

  it("导出区保留下载格式 / 文件名日期 / 保留时间戳 / 调试日志四项", async () => {
    installMessageBus();
    const host = await mountPanel();

    for (const id of ["downloadFormat", "includeDateInFilename", "includeTimestampInBody", "enableDebugLogs"]) {
      expect(host.querySelector(`#${id}`), `#${id} 应保留`).toBeTruthy();
    }
    const formatSelect = host.querySelector<HTMLSelectElement>("#downloadFormat");
    expect(Array.from(formatSelect?.options ?? []).map((opt) => [opt.value, opt.textContent])).toEqual([
      ["srt", "SRT（仅主轨）"],
      ["srt-bilingual", "SRT（双语）"],
      ["vtt", "VTT（仅主轨）"],
      ["vtt-bilingual", "VTT（双语）"],
      ["vtt-secondary", "VTT（仅副轨）"],
      ["txt", "TXT（仅主轨）"],
      ["txt-bilingual", "TXT（双语）"]
    ]);
    expect(host.textContent).toContain("下载格式");
    expect(host.textContent).toContain("导出文件名包含日期");
    expect(host.textContent).toContain("导出与复制纯文本字幕保留时间戳");
    const tsInput = host.querySelector<HTMLInputElement>("#includeTimestampInBody");
    const tsRow = tsInput?.closest(".biliscript-toggle-row");
    expect(tsInput?.getAttribute("aria-label")).toBe("导出与复制纯文本字幕保留时间戳");
    expect(tsRow?.getAttribute("title")).toContain("仅影响导出纯文本字幕与复制字幕");
    expect(tsRow?.getAttribute("title")).toContain("不影响视频笔记");
    expect(tsRow?.querySelector(".biliscript-set-hint, .biliscript-set-row-sub")).toBeNull();
  });
});

describe("对话与伴看偏好同源读写", () => {
  it("外观与实时伴看区按既有默认值渲染七项，音频开关只有帮助提示", async () => {
    installMessageBus();
    const host = await mountPanel();

    for (const key of [
      "chatLineHeight",
      "chatParagraphSpacing",
      "speechVoiceVolume",
      "liveVoiceVolume",
      "liveVoiceSpeed"
    ] as const) {
      expect(host.querySelector<HTMLInputElement>(`#${key}`)?.value).toBe(String(DEFAULT_SETTINGS[key]));
      expect(host.querySelector<HTMLButtonElement>(`#${key}ResetBtn`)?.disabled).toBe(true);
    }
    expect(host.querySelector<HTMLInputElement>("#liveShareVideoAudio")?.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>("#liveVoicePriority")?.checked).toBe(true);
    expect(host.querySelector('label[for="speechVoiceVolume"]')?.textContent).toBe("朗读音量");
    expect(host.querySelector('label[for="liveVoiceVolume"]')?.textContent).toBe("伴看音量");
    const liveSubpage = host.querySelector("#biliscriptSettingsSubpageLive");
    for (const id of ["liveVoiceVolume", "liveVoiceSpeed", "liveShareVideoAudio", "liveVoicePriority"]) {
      expect(liveSubpage?.querySelector(`#${id}`)).not.toBeNull();
    }
    expect(host.querySelector('[data-settings-subgroup="chat"] #speechVoiceVolume')).not.toBeNull();
    for (const id of ["liveShareVideoAudio", "liveVoicePriority"]) {
      const row = host.querySelector(`#${id}`)?.closest(".biliscript-toggle-row");
      expect(row?.querySelector(".biliscript-set-hint, .biliscript-set-row-sub")).toBeNull();
      expect(row?.getAttribute("title")).toBeTruthy();
    }
  });

  it("五个滑块即时预览、提交原键并能单项恢复默认，两个开关立即保存", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();
    const cases = [
      ["chatLineHeight", 185],
      ["chatParagraphSpacing", 18],
      ["speechVoiceVolume", 45],
      ["liveVoiceVolume", 65],
      ["liveVoiceSpeed", 1.25]
    ] as const;

    for (const [key, value] of cases) {
      const input = host.querySelector<HTMLInputElement>(`#${key}`)!;
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      expect(input.value).toBe(String(value));
      expect(state.settings?.[key]).toBe(value);
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await waitForFast(() => {
        expect(sent.some((message) => message.type === "save-settings" && message.settings?.[key] === value)).toBe(true);
      });

      host.querySelector<HTMLButtonElement>(`#${key}ResetBtn`)!.click();
      expect(input.value).toBe(String(DEFAULT_SETTINGS[key]));
      expect(state.settings?.[key]).toBe(DEFAULT_SETTINGS[key]);
      await waitForFast(() => {
        expect(sent.some((message) => message.type === "save-settings" && message.settings?.[key] === DEFAULT_SETTINGS[key])).toBe(true);
      });
    }

    for (const [key, value] of [["liveShareVideoAudio", true], ["liveVoicePriority", false]] as const) {
      const input = host.querySelector<HTMLInputElement>(`#${key}`)!;
      input.checked = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      expect(state.settings?.[key]).toBe(value);
      await waitForFast(() => {
        expect(sent.some((message) => message.type === "save-settings" && message.settings?.[key] === value)).toBe(true);
      });
    }
  });

  it("跨标签页外部变更即时刷新七项控件", async () => {
    const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void> = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((listener) => {
      listeners.push(listener);
    });
    installMessageBus();
    const host = await mountPanel();
    const changes = {
      chatLineHeight: { oldValue: 160, newValue: 200 },
      chatParagraphSpacing: { oldValue: 12, newValue: 20 },
      speechVoiceVolume: { oldValue: 100, newValue: 30 },
      liveVoiceVolume: { oldValue: 100, newValue: 150 },
      liveVoiceSpeed: { oldValue: 1, newValue: 0.75 },
      liveShareVideoAudio: { oldValue: false, newValue: true },
      liveVoicePriority: { oldValue: true, newValue: false }
    };

    for (const listener of listeners) listener(changes, "sync");

    for (const [key, change] of Object.entries(changes)) {
      const input = host.querySelector<HTMLInputElement>(`#${key}`)!;
      if (input.type === "checkbox") expect(input.checked).toBe(change.newValue);
      else expect(input.value).toBe(String(change.newValue));
    }
  });
});

describe("恢复默认偏好按钮", () => {
  async function openResetDialog() {
    const button = await waitForFast(() => {
      const node = document.querySelector(".confirm-dialog-confirm");
      if (!node) throw new Error("确认弹层未打开");
      return node;
    });
    return button;
  }

  it("面板内确认弹层：点「恢复默认」豁免用户创作资产与外部路径配额，重置偏好并立即刷新当前页外观", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();
    const readingView = document.getElementById("biliscript-reading-view")!;
    state.reader.setThemeMode("dark");
    state.reader.setTheme("dark");
    state.reader.setPalette("editorial");
    readingView.dataset.theme = "dark";
    readingView.dataset.palette = "editorial";
    readingView.dataset.chatInputGlow = "0";
    readingView.dataset.biliscriptReduceTransparency = "1";

    state.patchSettings({
      readerTheme: "dark",
      readerThemeUserSet: true,
      readerPalette: "editorial",
      readerContentWidth: "fill",
      chatInputGlow: false,
      reduceTransparency: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 680,
      readerFontSizeScale: 120,
      chatLineHeight: 190,
      chatParagraphSpacing: 20,
      speechVoiceVolume: 45,
      liveVoiceVolume: 65,
      liveVoiceSpeed: 1.25,
      liveShareVideoAudio: true,
      liveVoicePriority: false,
      liveInterpretDisplayMode: "translation",
      liveInterpretFontScale: 130,
      liveInterpretBlurSecondary: true,
      liveInterpretTextColor: "#ffe135",
      liveInterpretStrokeStyle: "heavy",
      liveInterpretBgOpacity: 40,
      liveInterpretPositionPreset: "top-center",
      liveInterpretProportionalScale: false,
      liveInterpretFadeTransition: true,
      aiSystemPrompt: "我的专属系统提示词",
      noteExportTemplate: "# 自定义模板 {{title}}",
      noteCustomPrompt: "自定义笔记指令",
      playerAiQuickPrompt: "我的快捷总结提示词",
      subtitleTranslateGlossary: "LLM -> 大语言模型",
      obsidianVaultName: "MyVault",
      obsidianFolder: "BiliNotes",
      noteDownloadSubdir: "Videos/Notes",
      shortcuts: { openSettings: "Alt+Shift+R" },
      enableAgentBridge: true,
      chatHistoryMaxCount: 200,
      videoCacheMaxMb: 1024
    });

    fireClick(host.querySelector("#biliscriptSettingsResetBtn")!);
    const confirmBtn = await openResetDialog();
    expect(document.querySelector(".confirm-dialog-confirm-danger")).toBeTruthy();
    fireClick(confirmBtn);

    await waitForFast(() => {
      const payloads = sent
        .filter((message) => message.type === "save-settings")
        .map((message) => message.settings);
      expect(payloads.some((settings) => settings?.readerTheme === DEFAULT_SETTINGS.readerTheme)).toBe(true);
    });
    const resetPayload = sent
      .filter((message) => message.type === "save-settings")
      .map((message) => message.settings)
      .find((settings) => settings?.readerTheme === DEFAULT_SETTINGS.readerTheme)!;
    expect(resetPayload).toBeDefined();
    expect(resetPayload).toMatchObject({
      readerTheme: DEFAULT_SETTINGS.readerTheme,
      readerThemeUserSet: DEFAULT_SETTINGS.readerThemeUserSet,
      readerPalette: DEFAULT_SETTINGS.readerPalette,
      readerContentWidth: DEFAULT_SETTINGS.readerContentWidth,
      chatInputGlow: DEFAULT_SETTINGS.chatInputGlow,
      reduceTransparency: DEFAULT_SETTINGS.reduceTransparency,
      customPanelWidthEnabled: DEFAULT_SETTINGS.customPanelWidthEnabled,
      customPanelWidth: DEFAULT_SETTINGS.customPanelWidth,
      enablePlayerAiQuickAction: DEFAULT_SETTINGS.enablePlayerAiQuickAction,
      enableWatchLaterRemoveButton: DEFAULT_SETTINGS.enableWatchLaterRemoveButton,
      chatLineHeight: DEFAULT_SETTINGS.chatLineHeight,
      chatParagraphSpacing: DEFAULT_SETTINGS.chatParagraphSpacing,
      speechVoiceVolume: DEFAULT_SETTINGS.speechVoiceVolume,
      liveVoiceVolume: DEFAULT_SETTINGS.liveVoiceVolume,
      liveVoiceSpeed: DEFAULT_SETTINGS.liveVoiceSpeed,
      liveShareVideoAudio: DEFAULT_SETTINGS.liveShareVideoAudio,
      liveVoicePriority: DEFAULT_SETTINGS.liveVoicePriority,
      liveInterpretDisplayMode: DEFAULT_SETTINGS.liveInterpretDisplayMode,
      liveInterpretFontScale: DEFAULT_SETTINGS.liveInterpretFontScale,
      liveInterpretBlurSecondary: DEFAULT_SETTINGS.liveInterpretBlurSecondary,
      liveInterpretTextColor: DEFAULT_SETTINGS.liveInterpretTextColor,
      liveInterpretStrokeStyle: DEFAULT_SETTINGS.liveInterpretStrokeStyle,
      liveInterpretBgOpacity: DEFAULT_SETTINGS.liveInterpretBgOpacity,
      liveInterpretPositionPreset: DEFAULT_SETTINGS.liveInterpretPositionPreset,
      liveInterpretProportionalScale: DEFAULT_SETTINGS.liveInterpretProportionalScale,
      liveInterpretFadeTransition: DEFAULT_SETTINGS.liveInterpretFadeTransition
    });

    expect(resetPayload).not.toHaveProperty("aiSystemPrompt");
    expect(resetPayload).not.toHaveProperty("noteExportTemplate");
    expect(resetPayload).not.toHaveProperty("noteCustomPrompt");
    expect(resetPayload).not.toHaveProperty("playerAiQuickPrompt");
    expect(resetPayload).not.toHaveProperty("subtitleTranslateGlossary");
    expect(resetPayload).not.toHaveProperty("obsidianVaultName");
    expect(resetPayload).not.toHaveProperty("obsidianFolder");
    expect(resetPayload).not.toHaveProperty("noteDownloadSubdir");
    expect(resetPayload).not.toHaveProperty("shortcuts");
    expect(resetPayload).not.toHaveProperty("enableAgentBridge");
    expect(resetPayload).not.toHaveProperty("chatHistoryMaxCount");
    expect(resetPayload).not.toHaveProperty("videoCacheMaxMb");
    expect(resetPayload).not.toHaveProperty("liveLowBandwidth");
    expect(resetPayload).not.toHaveProperty("defaultModel");
    expect(resetPayload).not.toHaveProperty("activeAsrProviderId");
    expect(resetPayload).not.toHaveProperty("asrAutoFallback");
    expect(resetPayload).not.toHaveProperty("liveGeminiNativeSearch");
    expect(resetPayload).not.toHaveProperty("asrLanguage");
    expect(resetPayload).not.toHaveProperty("aiBtnDefaultOnMigrated");

    await waitForFast(() => {
      expect(lastStatus(host).textContent).toContain("已恢复默认设置");
    });

    expect(state.reader.readingPalette).toBe(DEFAULT_SETTINGS.readerPalette);
    expect(state.reader.readingThemeMode).toBe(DEFAULT_SETTINGS.readerTheme);
    expect(state.reader.readingTheme).toBe("light");
    expect(readingView.dataset.theme).toBe("light");
    expect(readingView.dataset.palette).toBe(DEFAULT_SETTINGS.readerPalette);
    expect(readingView.dataset.chatInputGlow).toBeUndefined();
    expect(readingView.dataset.biliscriptReduceTransparency).toBeUndefined();
    expect(readingView.style.getPropertyValue("--biliscript-reader-font-scale")).toBe("1");
    expect(readingView.style.getPropertyValue("--biliscript-chat-line-height")).toBe(
      String(DEFAULT_SETTINGS.chatLineHeight / 100)
    );
    expect(state.settings?.customPanelWidthEnabled).toBe(false);
    expect(state.settings?.customPanelWidth).toBe(DEFAULT_SETTINGS.customPanelWidth);
    expect(state.settings?.aiSystemPrompt).toBe("我的专属系统提示词");
    expect(state.settings?.noteExportTemplate).toBe("# 自定义模板 {{title}}");
    expect(state.settings?.noteCustomPrompt).toBe("自定义笔记指令");
    expect(state.settings?.playerAiQuickPrompt).toBe("我的快捷总结提示词");
    expect(state.settings?.subtitleTranslateGlossary).toBe("LLM -> 大语言模型");
    expect(state.settings?.obsidianVaultName).toBe("MyVault");
    expect(state.settings?.obsidianFolder).toBe("BiliNotes");
    expect(state.settings?.noteDownloadSubdir).toBe("Videos/Notes");
    expect(state.settings?.shortcuts).toEqual({ openSettings: "Alt+Shift+R" });
    expect(state.settings?.enableAgentBridge).toBe(true);
    expect(state.settings?.chatHistoryMaxCount).toBe(200);
    expect(state.settings?.videoCacheMaxMb).toBe(1024);
  });

  it("重置载荷键面 ⊆ DEFAULT_SETTINGS 键面（readerTheme 在内）", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();

    fireClick(host.querySelector("#biliscriptSettingsResetBtn")!);
    const confirmBtn = await openResetDialog();
    fireClick(confirmBtn);

    await waitForFast(() => {
      expect(sent.some((message) => message.type === "save-settings")).toBe(true);
    });
    const payload = sent
      .filter((message) => message.type === "save-settings")
      .map((message) => message.settings)
      .find((settings) => settings?.readerTheme !== undefined)!;
    expect(payload).toBeTruthy();
    const keyFace = new Set(Object.keys(DEFAULT_SETTINGS));
    const stray = Object.keys(payload).filter((key) => !keyFace.has(key));
    expect(stray, `重置载荷含键面外键：${stray.join(", ")}`).toEqual([]);
    expect(keyFace.has("readerTheme")).toBe(true);
  });

  it("确认弹层点「取消」时不发任何保存消息", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();

    fireClick(host.querySelector("#biliscriptSettingsResetBtn")!);
    const cancelBtn = await waitForFast(() => {
      const node = document.querySelector(".confirm-dialog-cancel");
      if (!node) throw new Error("确认弹层未打开");
      return node;
    });
    fireClick(cancelBtn);
    await flushMicrotasks();

    expect(sent.some((message) => message.type === "save-settings")).toBe(false);
    expect(lastStatus(host).textContent).not.toContain("已恢复默认设置");
  });
});

describe("设置抽屉保存行：末行贴底 + 状态提示同排", () => {
  it("保存行是 host 内最后一个内容块，其下不得再有节点", async () => {
    installMessageBus();
    const host = await mountPanel();

    const actions = host.querySelector(".biliscript-set-actions");
    expect(actions).toBeTruthy();
    expect(host.lastElementChild).toBe(actions);
  });

  it("状态提示挂在保存行内（与按钮同排），提示在左、动作按钮在右", async () => {
    installMessageBus();
    const host = await mountPanel();

    const status = lastStatus(host);
    expect(status.closest(".biliscript-set-actions")).toBe(host.querySelector(".biliscript-set-actions"));
    expect(status.nextElementSibling?.id).toBe("biliscriptSettingsResetBtn");
    expect(host.querySelector("#biliscriptSettingsSaveBtn")).toBeNull();
  });
});

describe("设置抽屉外部同步分发、占位摘要与 dispose 清理", () => {
  it("一级入口摘要精简展示核心状态，模型名与对话输入框口径一致", async () => {
    const initialHtml = buildSettingsHtml();
    expect(initialHtml).not.toContain("540px");
    expect(initialHtml).not.toContain("配置向导");

    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          defaultModel: "p-ms",
          defaultAiModel: "deepseek-ai/DeepSeek-V4.1-Terminus",
          readerTheme: "light",
          readerThemeUserSet: true,
          readerPalette: "flyme",
          readerFontSizeScale: 110,
          asrAutoFallback: "always",
          webSearchMaxToolCalls: 5
        }
      }),
      "ai-providers-list": () => ({
        ok: true,
        providers: [
          {
            id: "p-ms",
            name: "ModelScope",
            enabled: true,
            hasSavedKey: true,
            models: ["deepseek-ai/DeepSeek-V4.1-Terminus"]
          },
          {
            id: "p-ds",
            name: "DeepSeek",
            enabled: true,
            hasSavedKey: true,
            models: ["deepseek-chat"]
          }
        ]
      }),
      "asr-providers-list": () => ({
        ok: true,
        providers: [
          { id: "asr-sf", name: "SiliconFlow 硅基流动（免费）", enabled: true, hasSavedKey: true }
        ]
      }),
      "search-providers-list": () => ({
        ok: true,
        providers: [{ id: "s1", name: "Tavily", enabled: true, hasSavedKey: true }]
      })
    });
    const host = await mountPanel();
    await waitForFast(() => {
      expect(host.querySelector("#aiProvidersSummary")?.textContent).toBe("已配置");
    });
    expect(host.querySelector("#subtitleRecognitionSummary")?.textContent).toBe("已开启");
    expect(host.querySelector("#liveSettingsSummary")?.textContent).toBe("未开启");
    expect(host.querySelector("#shortcutsSettingsSummary")?.textContent).toBe("");
    expect(host.querySelector("#openAppearanceBtn .biliscript-entry-summary-text")).toBeNull();
    expect(host.querySelector("#openSystemHubBtn .biliscript-entry-summary-text")).toBeNull();
  });

  it("单次 sync 存储事件跨标量、Agent Bridge 与概览总结默认分发并刷新界面", async () => {
    const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void> = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });

    let currentSettings: Record<string, unknown> = {
      overviewSummaryMode: "fast",
      agentBridgeUrl: "ws://127.0.0.1:18492",
      enableAgentBridge: false
    };
    let bridgeConnected = false;
    const sent = installMessageBus({
      "get-settings": () => ({ ok: true, settings: currentSettings }),
      "agent-bridge-status": () => ({ ok: true, connected: bridgeConnected })
    });
    const host = await mountPanel();

    await waitForFast(() => {
      expect(segmentedValue(host, "overviewSummaryMode")).toBe("fast");
    });
    host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    const statusCallsBefore = sent.filter((m) => m.type === "agent-bridge-status").length;

    currentSettings = { ...currentSettings, overviewSummaryMode: "deep" };
    bridgeConnected = true;
    for (const listener of listeners) {
      listener(
        {
          agentBridgeUrl: { oldValue: "ws://127.0.0.1:18492", newValue: "ws://127.0.0.1:19999" },
          enableAgentBridge: { oldValue: false, newValue: true },
          allowPaidSearchProviders: { oldValue: false, newValue: true },
          overviewSummaryMode: { oldValue: "fast", newValue: "deep" }
        },
        "sync"
      );
    }

    expect(host.querySelector<HTMLElement>("#agentBridgeAddressSummary")?.textContent).toBe("ws://127.0.0.1:19999");
    expect(host.querySelector<HTMLInputElement>("#enableAgentBridge")?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#allowPaidSearchProviders")?.checked).toBe(true);
    await waitForFast(() => {
      expect(sent.filter((m) => m.type === "agent-bridge-status").length).toBeGreaterThan(statusCallsBefore);
      expect(host.querySelector<HTMLElement>("#agentSettingsSummary")?.textContent).toBe("已连接");
      expect(segmentedValue(host, "overviewSummaryMode")).toBe("deep");
    });
  });

  it("disposeReaderSettingsPanel 清空缓存并卸载外部同步，后续变更不再写旧宿主也不发 IPC", async () => {
    const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void> = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });
    const sent = installMessageBus({
      "ai-providers-list": () => ({
        ok: true,
        providers: [{ id: "p1", name: "DeepSeek", enabled: true, hasSavedKey: true, models: ["deepseek-chat"] }]
      })
    });
    const host = await mountPanel();
    const paidToggle = host.querySelector<HTMLInputElement>("#allowPaidSearchProviders")!;
    const lineHeightSlider = host.querySelector<HTMLInputElement>("#chatLineHeight")!;

    disposeReaderSettingsPanel();
    const sentCountAfterDispose = sent.length;

    for (const listener of listeners) {
      listener(
        {
          allowPaidSearchProviders: { oldValue: false, newValue: true },
          agentBridgeUrl: { oldValue: "ws://127.0.0.1:18492", newValue: "ws://127.0.0.1:19111" },
          enableAgentBridge: { oldValue: false, newValue: true },
          defaultAiModel: { oldValue: "deepseek-chat", newValue: "deepseek-reasoner" }
        },
        "sync"
      );
    }
    applyChatDisplaySettings({ chatLineHeight: 195 });
    await flushMicrotasks();

    expect(paidToggle.checked).toBe(false);
    expect(lineHeightSlider.value).toBe(String(DEFAULT_SETTINGS.chatLineHeight));
    expect(sent.length).toBe(sentCountAfterDispose);
  });
});

describe("系统提示词留空与恢复默认按钮", () => {
  it("清空系统提示词后失焦保存为空串，编辑中恢复默认并失焦只保存一次默认值", async () => {
    let currentSettings: Record<string, unknown> = { aiSystemPrompt: "自定义系统提示词" };
    const sent = installMessageBus({
      "get-settings": () => ({ ok: true, settings: currentSettings }),
      "save-settings": (message) => {
        currentSettings = { ...currentSettings, ...(message.settings || {}) };
        return { ok: true };
      }
    });
    const host = await mountPanel();

    const textarea = host.querySelector<HTMLTextAreaElement>("#aiSystemPrompt")!;
    const resetPromptBtn = host.querySelector<HTMLButtonElement>("#aiSystemPromptResetBtn")!;
    expect(textarea.value).toBe("自定义系统提示词");
    expect(resetPromptBtn.textContent?.trim()).toBe("恢复默认");

    textarea.value = "   ";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("blur", { bubbles: true }));

    await waitForFast(() => {
      expect(sent).toContainEqual({ type: "save-settings", settings: { aiSystemPrompt: "" } });
    });
    expect(state.settings?.aiSystemPrompt).toBe("");

    await renderReaderSettingsPanel();
    expect(textarea.value).toBe("");

    const beforeReset = sent.length;
    textarea.value = "未保存的提示词";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    fireClick(resetPromptBtn);
    textarea.dispatchEvent(new Event("blur", { bubbles: true }));
    await waitForFast(() => {
      expect(sent.slice(beforeReset).filter((message) => message.type === "save-settings")).toEqual([
        { type: "save-settings", settings: { aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT } }
      ]);
    });
    expect(textarea.value).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(state.settings?.aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(lastStatus(host).textContent).toBe("已保存");
  });
});

describe("设置标量控件与模型选择持久化失败回退及乱序守卫", () => {
  it("未手动设置的浅色主题按跟随站点加载，主题和色板保存失败后恢复原状态与呈现", async () => {
    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          readerTheme: "light",
          readerThemeUserSet: false,
          readerPalette: "flyme"
        }
      }),
      "save-settings": () => ({ ok: false, error: "写入限流，请稍后重试" })
    });
    const host = await mountPanel();

    const themeSelect = host.querySelector<HTMLSelectElement>("#readerTheme")!;
    const glowToggle = host.querySelector<HTMLInputElement>("#chatInputGlow")!;
    expect(themeSelect.value).toBe("bilibili");

    themeSelect.value = "dark";
    themeSelect.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(lastStatus(host).textContent).toBe("写入限流，请稍后重试");
    });
    expect(lastStatus(host).dataset.error).toBe("true");
    expect(state.settings.readerTheme).toBe("bilibili");
    expect(state.settings.readerThemeUserSet).toBe(false);
    expect(themeSelect.value).toBe("bilibili");
    expect(state.reader.readingThemeMode).toBe("bilibili");

    clickSegmentedOption(host, "readerPalette", "editorial");
    expect(glowToggle.disabled).toBe(true);

    await waitForFast(() => {
      expect(segmentedValue(host, "readerPalette")).toBe("flyme");
      expect(glowToggle.disabled).toBe(false);
    });
    expect(state.settings.readerPalette).toBe("flyme");
    expect(state.reader.readingPalette).toBe("flyme");
    expect(glowToggle.disabled).toBe(false);
    expect(lastStatus(host).dataset.error).toBe("true");
  });

  it("再次切换主题保存失败时，恢复上次成功保存的主题及手动设置标记", async () => {
    let reply = { ok: true, error: "" };
    installMessageBus({ "save-settings": () => reply });
    const host = await mountPanel();
    const theme = host.querySelector<HTMLSelectElement>("#readerTheme")!;

    theme.value = "dark";
    theme.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(lastStatus(host).textContent).toBe("已保存"));

    reply = { ok: false, error: "写入失败" };
    theme.value = "system";
    theme.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(lastStatus(host).textContent).toBe("写入失败"));
    expect(theme.value).toBe("dark");
    expect(state.settings.readerTheme).toBe("dark");
    expect(state.settings.readerThemeUserSet).toBe(true);
    expect(state.reader.readingThemeMode).toBe("dark");
  });

  it("toggle（chatInputGlow / liveShareVideoAudio）落盘失败时原子回退内存态、DOM 与运行副作用", async () => {
    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          chatInputGlow: true,
          liveShareVideoAudio: false
        }
      }),
      "save-settings": () => ({ ok: false, error: "同步存储写入失败" })
    });
    const host = await mountPanel();

    const glowToggle = host.querySelector<HTMLInputElement>("#chatInputGlow")!;
    const liveAudioToggle = host.querySelector<HTMLInputElement>("#liveShareVideoAudio")!;
    expect(glowToggle.checked).toBe(true);
    expect(liveAudioToggle.checked).toBe(false);

    glowToggle.checked = false;
    glowToggle.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(glowToggle.checked).toBe(true));
    expect(state.settings.chatInputGlow).toBe(true);
    expect(lastStatus(host).textContent).toBe("同步存储写入失败");
    expect(lastStatus(host).dataset.error).toBe("true");

    liveAudioToggle.checked = true;
    liveAudioToggle.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(liveAudioToggle.checked).toBe(false));
    expect(state.settings.liveShareVideoAudio).toBe(false);
    expect(lastStatus(host).dataset.error).toBe("true");
  });

  it("slider（readerFontSizeScale / chatLineHeight）拖动预览后提交失败时原子回退到旧值、徽标与排版", async () => {
    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          readerFontSizeScale: 100,
          chatLineHeight: DEFAULT_SETTINGS.chatLineHeight
        }
      }),
      "save-settings": () => ({ ok: false, error: "MAX_WRITE_OPERATIONS_PER_MINUTE" })
    });
    const host = await mountPanel();

    const fontSlider = host.querySelector<HTMLInputElement>("#readerFontSizeScale")!;
    const fontBadge = host.querySelector<HTMLElement>("#readerFontSizeScaleValue")!;
    const fontReset = host.querySelector<HTMLButtonElement>("#readerFontSizeScaleResetBtn")!;

    fontSlider.value = "120";
    fontSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(state.settings.readerFontSizeScale).toBe(120);
    expect(fontBadge.textContent).toBe("120%");

    fontSlider.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(fontSlider.value).toBe("100"));
    expect(state.settings.readerFontSizeScale).toBe(100);
    expect(fontBadge.textContent).toBe("100%");
    expect(fontReset.disabled).toBe(true);
    expect(lastStatus(host).textContent).toBe("MAX_WRITE_OPERATIONS_PER_MINUTE");
    expect(lastStatus(host).dataset.error).toBe("true");

    const lineHeightSlider = host.querySelector<HTMLInputElement>("#chatLineHeight")!;
    const lineHeightBadge = host.querySelector<HTMLElement>("#chatLineHeightValue")!;
    const lineHeightReset = host.querySelector<HTMLButtonElement>("#chatLineHeightResetBtn")!;

    lineHeightSlider.value = "185";
    lineHeightSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(state.settings.chatLineHeight).toBe(185);
    lineHeightSlider.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => expect(lineHeightSlider.value).toBe(String(DEFAULT_SETTINGS.chatLineHeight)));
    expect(state.settings.chatLineHeight).toBe(DEFAULT_SETTINGS.chatLineHeight);
    expect(lineHeightBadge.textContent).toBe(`${DEFAULT_SETTINGS.chatLineHeight}%`);
    expect(lineHeightReset.disabled).toBe(true);
  });

  it("debounced-text（aiSystemPrompt）落盘失败时原子回退输入框与内存态，恢复默认按钮失败同样回退", async () => {
    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          aiSystemPrompt: "原始提示词"
        }
      }),
      "save-settings": () => ({ ok: false, error: "QUOTA_BYTES_PER_ITEM quota exceeded" })
    });
    const host = await mountPanel();

    const textarea = host.querySelector<HTMLTextAreaElement>("#aiSystemPrompt")!;
    const resetBtn = host.querySelector<HTMLButtonElement>("#aiSystemPromptResetBtn")!;
    expect(textarea.value).toBe("原始提示词");

    textarea.value = "超长提示词内容";
    textarea.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => expect(textarea.value).toBe("原始提示词"));
    expect(state.settings.aiSystemPrompt).toBe("原始提示词");
    expect(lastStatus(host).textContent).toBe("QUOTA_BYTES_PER_ITEM quota exceeded");
    expect(lastStatus(host).dataset.error).toBe("true");

    fireClick(resetBtn);
    await waitForFast(() => expect(textarea.value).toBe("原始提示词"));
    expect(state.settings.aiSystemPrompt).toBe("原始提示词");
  });

  it("model-selects 字幕翻译模型快速 A -> B 切换时，前序请求 A 延迟失败不覆盖后序成功值 B", async () => {
    const providers = [
      { id: "p1", name: "Provider One", enabled: true, hasSavedKey: true, models: ["m1", "m2"] },
      { id: "p2", name: "Provider Two", enabled: true, hasSavedKey: true, models: ["m3"] }
    ];
    const pendingSaves: Array<{
      settings: Record<string, unknown>;
      resolve: (resp: Record<string, unknown>) => void;
    }> = [];

    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          subtitleTranslateProviderId: "p1",
          subtitleTranslateModel: "m1"
        }
      }),
      "ai-providers-list": () => ({ ok: true, providers })
    });
    const baseSend = chrome.runtime.sendMessage as unknown as (
      message: SentMessage,
      callback?: (response?: unknown) => void
    ) => undefined;
    (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = vi.fn(
      (message: SentMessage, callback?: (response?: unknown) => void) => {
        if (message.type === "save-settings") {
          pendingSaves.push({
            settings: (message.settings ?? {}) as Record<string, unknown>,
            resolve: (resp) => callback?.(resp)
          });
          return undefined;
        }
        return baseSend(message, callback);
      }
    );

    const host = await mountPanel();
    const translateSelect = host.querySelector<HTMLSelectElement>("#subtitleTranslateModel")!;

    const optA = buildModelOptionValue("p1", "m2");
    const optB = buildModelOptionValue("p2", "m3");

    translateSelect.value = optA;
    translateSelect.dispatchEvent(new Event("change", { bubbles: true }));
    translateSelect.value = optB;
    translateSelect.dispatchEvent(new Event("change", { bubbles: true }));

    expect(pendingSaves).toHaveLength(2);
    pendingSaves[1].resolve({ ok: true });
    await flushMicrotasks();
    pendingSaves[0].resolve({ ok: false, error: "过期的 A 请求失败" });
    await flushMicrotasks();

    expect(state.settings.subtitleTranslateProviderId).toBe("p2");
    expect(state.settings.subtitleTranslateModel).toBe("m3");
    expect(translateSelect.value).toBe(optB);
    expect(lastStatus(host).textContent).toBe("已保存");
    expect(lastStatus(host).dataset.error).toBe("false");
  });

  it("切换自定义翻译来源失败时，来源和模型一同回退到刚保存的翻译模型", async () => {
    installMessageBus({
      "ai-providers-list": () => ({
        ok: true,
        providers: [{ id: "p1", name: "Provider One", enabled: true, models: ["m1"] }]
      }),
      "save-settings": vi.fn()
        .mockReturnValueOnce({ ok: true })
        .mockReturnValue({ ok: false, error: "切换来源失败" })
    });
    const host = await mountPanel();
    const source = host.querySelector<HTMLSelectElement>("#subtitleTranslateSource")!;
    const model = host.querySelector<HTMLSelectElement>("#subtitleTranslateModel")!;
    const saved = buildModelOptionValue("bilibili-index-translate", "Index-Translate-9B");
    model.value = saved;
    model.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(lastStatus(host).textContent).toBe("已保存"));

    source.value = "custom";
    source.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => expect(lastStatus(host).textContent).toBe("切换来源失败"));
    expect(source.value).toBe("bilibili-index-translate");
    expect(model.value).toBe(saved);
    expect(state.settings.subtitleTranslateProviderId).toBe("bilibili-index-translate");
    expect(state.settings.subtitleTranslateModel).toBe("Index-Translate-9B");
  });

  it("data-retention（videoCacheMaxMb）快速 A -> B 切换时，前序请求 A 延迟失败不覆盖后序成功值 B", async () => {
    const pendingSaves: Array<{
      settings: Record<string, unknown>;
      resolve: (resp: Record<string, unknown>) => void;
    }> = [];

    installMessageBus({
      "get-settings": () => ({
        ok: true,
        settings: {
          videoCacheMaxMb: 150
        }
      })
    });
    const baseSend = chrome.runtime.sendMessage as unknown as (
      message: SentMessage,
      callback?: (response?: unknown) => void
    ) => undefined;
    (chrome as unknown as { runtime: { sendMessage: unknown } }).runtime.sendMessage = vi.fn(
      (message: SentMessage, callback?: (response?: unknown) => void) => {
        if (message.type === "save-settings") {
          pendingSaves.push({
            settings: (message.settings ?? {}) as Record<string, unknown>,
            resolve: (resp) => callback?.(resp)
          });
          return undefined;
        }
        return baseSend(message, callback);
      }
    );

    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openSystemHubBtn")!.click();
    const cacheSelect = host.querySelector<HTMLSelectElement>("#videoCacheMaxMb")!;
    expect(cacheSelect.value).toBe("150");

    cacheSelect.value = "300";
    cacheSelect.dispatchEvent(new Event("change", { bubbles: true }));
    cacheSelect.value = "500";
    cacheSelect.dispatchEvent(new Event("change", { bubbles: true }));

    expect(pendingSaves).toHaveLength(2);
    expect(pendingSaves[0].settings).toEqual({ videoCacheMaxMb: 300 });
    expect(pendingSaves[1].settings).toEqual({ videoCacheMaxMb: 500 });

    pendingSaves[1].resolve({ ok: true });
    await flushMicrotasks();
    pendingSaves[0].resolve({ ok: false, error: "过期的缓存上限请求失败" });
    await flushMicrotasks();

    expect(state.settings.videoCacheMaxMb).toBe(500);
    expect(cacheSelect.value).toBe("500");
    expect(lastStatus(host).textContent).toBe("已保存");
    expect(lastStatus(host).dataset.error).toBe("false");

    cacheSelect.value = "1024";
    cacheSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(pendingSaves).toHaveLength(3);
    pendingSaves[2].resolve({ ok: false, error: "写入限流" });
    await flushMicrotasks();

    expect(state.settings.videoCacheMaxMb).toBe(500);
    expect(cacheSelect.value).toBe("500");
    expect(lastStatus(host).textContent).toBe("写入限流");
    expect(lastStatus(host).dataset.error).toBe("true");
  });
});

describe("实时伴看播放器开关未就绪防呆提示", () => {
  it("未配妥有效实时伴看凭证时保持默认勾选但置为禁用态并展示提示，配妥后自动恢复可交互", async () => {
    await chrome.storage.sync.set({ liveProviders: [], aiProviders: [] });
    await chrome.storage.local.set({ liveProviderKeys: {}, aiProviderKeys: {} });

    const listeners: Array<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void> = [];
    vi.mocked(chrome.storage.onChanged.addListener).mockImplementation((fn) => {
      listeners.push(fn as (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void);
    });

    installMessageBus();
    const host = await mountPanel();

    const toggle = host.querySelector<HTMLInputElement>("#enablePlayerLiveQuickAction")!;
    const row = toggle.closest<HTMLElement>(".biliscript-toggle-row")!;
    const hint = host.querySelector<HTMLElement>("#enablePlayerLiveQuickActionHint")!;

    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(true);
    expect(row.classList.contains("is-disabled")).toBe(true);
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain("配妥并启用实时伴看平台后生效");

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: true }]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "moss-1": "sk-moss-valid" }
    });
    for (const listener of listeners) {
      listener({ liveProviderKeys: { newValue: { "moss-1": "sk-moss-valid" } } }, "local");
    }

    await waitForFast(() => {
      expect(toggle.disabled).toBe(false);
    });
    expect(toggle.checked).toBe(true);
    expect(row.classList.contains("is-disabled")).toBe(false);
    expect(hint.hidden).toBe(true);

    await chrome.storage.sync.set({
      liveProviders: [{ id: "moss-1", type: "moss-live", enabled: false }]
    });
    for (const listener of listeners) {
      listener({ liveProviders: { newValue: [{ id: "moss-1", type: "moss-live", enabled: false }] } }, "sync");
    }

    await waitForFast(() => {
      expect(toggle.disabled).toBe(true);
    });
    expect(row.classList.contains("is-disabled")).toBe(true);
    expect(hint.hidden).toBe(false);
  });

  it("播放器交互中的稍后再看移除按钮开关默认关闭，切换时实时保存", async () => {
    const sent = installMessageBus();
    const host = await mountPanel();
    const toggle = host.querySelector<HTMLInputElement>("#enableWatchLaterRemoveButton")!;
    expect(toggle.checked).toBe(false);

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      const saved = sent
        .filter((message) => message.type === "save-settings")
        .map((message) => message.settings);
      expect(saved).toContainEqual({ enableWatchLaterRemoveButton: true });
    });
  });

  it("关闭显示时间线时禁用时间线样式与位置控件，重新开启后恢复可点击", async () => {
    installMessageBus();
    const host = await mountPanel();
    const toggle = host.querySelector<HTMLInputElement>("#showChatTimeline")!;
    const compact = host.querySelector<HTMLElement>("#chatTimelineCompact")!;
    const right = host.querySelector<HTMLElement>("#chatTimelineRight")!;
    const compactRow = compact.closest<HTMLElement>(".biliscript-set-row")!;
    const rightRow = right.closest<HTMLElement>(".biliscript-set-row")!;

    expect(toggle.checked).toBe(true);
    expect(compactRow.classList.contains("is-disabled")).toBe(false);
    expect(rightRow.classList.contains("is-disabled")).toBe(false);

    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(compact.getAttribute("data-disabled")).toBe("1");
      expect(right.getAttribute("data-disabled")).toBe("1");
    });
    expect(compact.getAttribute("aria-disabled")).toBe("true");
    expect(right.getAttribute("aria-disabled")).toBe("true");
    expect(compactRow.classList.contains("is-disabled")).toBe(true);
    expect(rightRow.classList.contains("is-disabled")).toBe(true);
    expect(compact.querySelectorAll("button")[0]?.disabled).toBe(true);
    expect(right.querySelectorAll("button")[0]?.disabled).toBe(true);

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(compact.hasAttribute("data-disabled")).toBe(false);
      expect(right.hasAttribute("data-disabled")).toBe(false);
    });
    expect(compactRow.classList.contains("is-disabled")).toBe(false);
    expect(rightRow.classList.contains("is-disabled")).toBe(false);
    expect(compact.querySelectorAll("button")[0]?.disabled).toBe(false);
    expect(right.querySelectorAll("button")[0]?.disabled).toBe(false);
  });
});
