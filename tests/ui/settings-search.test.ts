import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_SEARCH_INDEX } from "@biliscript/core/settings/search";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";
import { disposeReaderSettingsPanel, renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

beforeEach(() => {
  resetSettingsPanelState();
});

afterEach(() => {
  disposeReaderSettingsPanel();
  vi.useRealTimers();
});

async function mountPanel(overrides: Record<string, BusResponder> = {}): Promise<HTMLElement> {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </section>
    </div>
  `;
  installSettingsPanelBus(overrides);
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  expect(host.dataset.biliscriptSettingsRendered).toBe("1");
  return host;
}

function searchInput(host: HTMLElement): HTMLInputElement {
  return host.querySelector<HTMLInputElement>("#biliscriptSettingsSearchInput")!;
}

function searchButton(host: HTMLElement): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>("#biliscriptSettingsSearchBtn")!;
}

function resultIds(host: HTMLElement): string[] {
  return Array.from(
    host.querySelectorAll<HTMLElement>("#biliscriptSettingsSearchResults [data-search-result-id]"),
    (el) => el.dataset.searchResultId ?? ""
  );
}

function typeQuery(host: HTMLElement, value: string): void {
  const input = searchInput(host);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function pressKey(target: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("设置搜索框交互", () => {
  it("点击搜索按钮进入搜索视图并聚焦输入框，空查询只保留搜索框", async () => {
    const host = await mountPanel();
    searchButton(host).click();

    const searchView = host.querySelector<HTMLElement>("#biliscriptSettingsSearchView")!;
    const root = host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!;
    const results = host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults")!;
    const empty = host.querySelector<HTMLElement>("#biliscriptSettingsSearchEmpty")!;
    expect(searchView.hidden).toBe(false);
    expect(root.hidden).toBe(true);
    expect(document.activeElement).toBe(searchInput(host));
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!.textContent).toBe("搜索设置");
    expect(results.hidden).toBe(true);
    expect(empty.hidden).toBe(true);

    typeQuery(host, "伴看");
    expect(results.hidden).toBe(false);
    typeQuery(host, "");
    expect(searchView.hidden).toBe(false);
    expect(results.hidden).toBe(true);
    expect(empty.hidden).toBe(true);
  });

  it("输入时实时更新并重排结果，无结果与命中片段高亮正确", async () => {
    const host = await mountPanel();
    searchButton(host).click();
    typeQuery(host, "伴看");
    const first = resultIds(host);
    expect(first.length).toBeGreaterThan(1);
    expect(first).toContain("live.voiceVolume");

    typeQuery(host, "伴看音量");
    expect(resultIds(host)).toEqual(["live.voiceVolume"]);
    const title = host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults .biliscript-settings-search-result-title")!;
    expect(title.textContent).toBe("伴看音量");
    expect(Array.from(title.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual(["伴看音量"]);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults")!.hidden).toBe(false);

    typeQuery(host, "不存在的设置项");
    expect(resultIds(host)).toEqual([]);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults")!.hidden).toBe(true);
    const empty = host.querySelector<HTMLElement>("#biliscriptSettingsSearchEmpty")!;
    expect(empty.hidden).toBe(false);
    expect(empty.textContent).toContain("不存在的设置项");
    expect(empty.textContent).toContain("缩短关键词");
  });

  it("点击结果跳转子页并定位高亮，不进入输入控件", async () => {
    const host = await mountPanel();
    const panel = document.getElementById("biliscript-reading-settings-panel")!;
    searchButton(host).click();
    typeQuery(host, "字号 排版");
    expect(resultIds(host)).toEqual(["appearance.fontSizeScale"]);

    const result = host.querySelector<HTMLButtonElement>("#biliscriptSettingsSearchResults [data-search-result-id]")!;
    result.click();

    const searchView = host.querySelector<HTMLElement>("#biliscriptSettingsSearchView")!;
    const appearance = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!;
    const anchor = host.querySelector<HTMLElement>('[data-setting-key="appearance.fontSizeScale"]')!;
    expect(searchView.hidden).toBe(true);
    expect(appearance.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!.textContent).toBe("外观、朗读与播放器");
    expect(searchInput(host).value).toBe("");
    expect(anchor.classList.contains("is-search-highlight")).toBe(true);
    expect(anchor.getAttribute("data-search-highlight")).toBe("true");
    expect(document.activeElement).toBe(anchor);
    expect(panel.scrollTop).toBe(0);
  });

  it("跳转到新归属设置页会打开对应子页并定位高亮，折叠分组自动展开", async () => {
    const host = await mountPanel();
    searchButton(host).click();
    typeQuery(host, "伴看音量");
    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="live.voiceVolume"]')!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageLive")!.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!.textContent).toBe("实时伴看");
    const liveAnchor = host.querySelector<HTMLElement>('[data-setting-key="live.voiceVolume"]')!;
    expect(liveAnchor.classList.contains("is-search-highlight")).toBe(true);

    searchButton(host).click();
    typeQuery(host, "添加搜索平台");
    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="search.addProvider"]')!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!.textContent).toBe("概览、对话与快捷指令");
    const searchAnchor = host.querySelector<HTMLElement>('[data-setting-key="search.addProvider"]')!;
    expect(searchAnchor.classList.contains("is-search-highlight")).toBe(true);

    searchButton(host).click();
    typeQuery(host, "自定义系统提示词");
    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="ai.customSystemPrompt"]')!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAiPrompt")!.hidden).toBe(false);
    expect(host.querySelector<HTMLButtonElement>("#aiSystemPromptToggle")!.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector<HTMLElement>("#aiSystemPromptBody")!.getAttribute("data-expanded")).toBe("true");
    expect(host.querySelector<HTMLElement>('[data-setting-key="ai.customSystemPrompt"]')!.classList.contains("is-search-highlight")).toBe(true);

    searchButton(host).click();
    typeQuery(host, "朗读平台");
    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="tts.platform"]')!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")!.textContent).toBe("外观、朗读与播放器");
    const ttsAnchor = host.querySelector<HTMLElement>('[data-setting-key="tts.platform"]')!;
    expect(ttsAnchor.closest("#ttsSettingsHost")).not.toBeNull();
    expect(ttsAnchor.classList.contains("is-search-highlight")).toBe(true);
  });

  it("支持方向键选择、回车打开与 Escape/取消退出并恢复原视图和滚动位置", async () => {
    const host = await mountPanel();
    const panel = document.getElementById("biliscript-reading-settings-panel")!;
    host.querySelector<HTMLButtonElement>("#openAppearanceBtn")!.click();
    panel.scrollTop = 64;

    searchButton(host).click();
    const input = searchInput(host);
    typeQuery(host, "主题");
    const ids = resultIds(host);
    expect(ids.length).toBeGreaterThan(1);
    const firstActive = input.getAttribute("aria-activedescendant");
    expect(firstActive).toBe(`${host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults")!.id}-result-0`);

    const down = pressKey(input, "ArrowDown");
    expect(down.defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toContain("-result-1");

    pressKey(input, "Escape");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSearchView")!.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAppearance")!.hidden).toBe(false);
    expect(panel.scrollTop).toBe(64);
    expect(document.activeElement).toBe(searchButton(host));
    expect(searchInput(host).value).toBe("");

    searchButton(host).click();
    typeQuery(host, "检查更新");
    const opened = pressKey(input, "Enter");
    expect(opened.defaultPrevented).toBe(true);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAbout")!.hidden).toBe(false);

    searchButton(host).click();
    host.querySelector<HTMLButtonElement>("#biliscriptSettingsSearchCancelBtn")!.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSearchView")!.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAbout")!.hidden).toBe(false);
  });

  it("搜索跳转后再次搜索会清空上次关键词", async () => {
    const host = await mountPanel();
    searchButton(host).click();
    typeQuery(host, "缓存");
    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="storage.cacheMax"]')!.click();
    expect(searchInput(host).value).toBe("");
    searchButton(host).click();
    expect(searchInput(host).value).toBe("");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSearchResults")!.hidden).toBe(true);
  });

  it("顶栏 S0/S1 随搜索态切换、Combobox ARIA 完整且三级搜索跳转维护规范返回栈", async () => {
    const host = await mountPanel();
    const panel = document.getElementById("biliscript-reading-settings-panel")!;
    const navBar = host.querySelector<HTMLElement>(".biliscript-settings-nav-bar")!;
    const btn = searchButton(host);
    const input = searchInput(host);

    expect(btn.classList.contains("biliscript-subpage-nav-btn")).toBe(true);
    expect(navBar.classList.contains("biliscript-subpage-nav-bar--s0")).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");

    panel.scrollTop = 96;
    panel.dispatchEvent(new Event("scroll"));
    expect(panel.getAttribute("data-biliscript-settings-scrolled")).toBe("1");

    btn.click();
    expect(navBar.classList.contains("biliscript-subpage-nav-bar--s0")).toBe(true);
    expect(panel.scrollTop).toBe(0);
    expect(panel.hasAttribute("data-biliscript-settings-scrolled")).toBe(false);

    typeQuery(host, "命令面板");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const resultBtns = Array.from(
      host.querySelectorAll<HTMLButtonElement>("#biliscriptSettingsSearchResults [role='option']")
    );
    expect(resultBtns.length).toBeGreaterThan(0);
    expect(resultBtns.every((item) => item.tabIndex === -1)).toBe(true);

    host.querySelector<HTMLButtonElement>('#biliscriptSettingsSearchResults [data-search-result-id="shortcuts.commandPalette"]')!.click();
    expect(navBar.classList.contains("biliscript-subpage-nav-bar--s0")).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageShortcuts")!.hidden).toBe(false);

    const backBtn = host.querySelector<HTMLButtonElement>("#biliscript-reading-settings-back-btn")!;
    backBtn.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsSubpageSystemHub")!.hidden).toBe(false);
    backBtn.click();
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsRootView")!.hidden).toBe(false);
  });
});

describe("扩展设置搜索覆盖", () => {
  it("清单内可搜索项跳转后焦点不落入输入控件且目标高亮", async () => {
    const host = await mountPanel();
    const extensionItems = SETTINGS_SEARCH_INDEX.items.filter((item) => item.platforms.extension !== undefined);
    let jumped = 0;
    const focusFailures: string[] = [];
    const hiddenAnchors: string[] = [];
    for (const item of extensionItems) {
      if (!searchButton(host).hidden) searchButton(host).click();
      typeQuery(host, item.title);
      const result = host.querySelector<HTMLButtonElement>(
        `#biliscriptSettingsSearchResults [data-search-result-id="${item.id}"]`
      );
      if (!result) continue;
      result.click();
      const anchor = host.querySelector<HTMLElement>(`[data-setting-key="${item.id}"]`);
      expect(anchor, `${item.id} 应有锚点`).not.toBeNull();
      expect(anchor!.classList.contains("is-search-highlight"), `${item.id} 应高亮`).toBe(true);
      if (anchor!.closest("[hidden]")) hiddenAnchors.push(item.id);
      const active = document.activeElement;
      if (active instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(active.tagName)) {
        focusFailures.push(
          `${item.id} -> ${active.tagName}${active.id ? `#${active.id}` : ""} (anchorHidden=${Boolean(anchor!.closest("[hidden]"))})`
        );
      }
      jumped += 1;
    }
    expect(focusFailures).toEqual([]);
    expect(hiddenAnchors).toEqual([]);
    expect(jumped).toBeGreaterThan(20);
  });

  it("所有可交互设置控件都带清单锚点或被显式忽略，清单项均有锚点", async () => {
    const host = await mountPanel();
    host.querySelector<HTMLButtonElement>("#openSubtitleRecognitionBtn")!.click();

    const searchView = host.querySelector<HTMLElement>("#biliscriptSettingsSearchView")!;
    const interactiveSelector = [
      "button",
      "input:not([type='hidden'])",
      "select",
      "textarea",
      "summary",
      "a[href]"
    ].join(",");
    const allInteractive = Array.from(host.querySelectorAll<HTMLElement>(interactiveSelector)).filter((el) => {
      if (searchView.contains(el)) return false;
      if (el.id === "biliscriptSettingsSearchBtn") return false;
      return el.closest(".biliscript-settings-view") !== null;
    });
    const uncovered = allInteractive.filter(
      (el) => el.closest("[data-search-ignore]") === null && el.closest("[data-setting-key]") === null
    );
    expect(
      uncovered.map((el) => `${el.tagName.toLowerCase()}#${el.id}[${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 20) ?? ""}]`)
    ).toEqual([]);

    const manifestIds = new Set(
      SETTINGS_SEARCH_INDEX.items
        .filter((item) => item.platforms.extension !== undefined)
        .map((item) => item.id)
    );
    const domKeys = new Set(
      Array.from(host.querySelectorAll<HTMLElement>("[data-setting-key]"), (el) => el.dataset.settingKey ?? "")
    );
    expect([...domKeys].filter((key) => !manifestIds.has(key))).toEqual([]);
    expect([...manifestIds].filter((id) => !domKeys.has(id))).toEqual([]);
  });
});
