import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { wireModelPicker, buildModelPickerField, createModelCombobox, type ModelComboboxClasses } from "../../apps/extension/src/ui/model-picker.js";
import type { ProviderRowElement } from "../../packages/reader/src/ui/provider-row.js";

vi.mock("../../apps/extension/src/core/host-permissions.js", () => ({
  requestProviderOriginsViaBackground: vi.fn().mockResolvedValue({ ok: true })
}));

function createRow(): ProviderRowElement {
  const row = document.createElement("div") as unknown as ProviderRowElement;
  row.className = "test-provider-row";
  row.dataset.providerId = "test-provider";
  row.innerHTML = `
    <input class="test-base-url" value="https://api.example.com/v1" />
    <input class="test-api-key" value="sk-test" />
    <div class="test-status" hidden></div>
    ${buildModelPickerField({
      inputClass: "test-model-input",
      placeholder: "请选择或输入模型",
      value: "default-model"
    })}
  `;
  document.body.appendChild(row);
  return row;
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
});

describe("model-picker 搜索过滤功能", () => {
  it("拉取模型数 < 8 时不渲染搜索框", async () => {
    const row = createRow();
    const fetchModels = vi.fn().mockResolvedValue({
      ok: true,
      models: ["model-a", "model-b", "model-c"]
    });

    wireModelPicker(row, {
      inputClass: "test-model-input",
      baseUrlClass: "test-base-url",
      apiKeyClass: "test-api-key",
      statusClass: "test-status",
      showStatus: vi.fn(),
      fetchModels
    });

    const toggle = row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!;
    toggle.click();

    await vi.waitFor(() => {
      const options = row.querySelectorAll(".ai-provider-model-option");
      expect(options.length).toBe(3);
    });

    expect(row.querySelector(".ai-provider-model-search-input")).toBeNull();
  });

  it("拉取模型数 >= 8 时渲染吸顶搜索框并支持大小写不敏感过滤", async () => {
    const row = createRow();
    const modelList = [
      "deepseek-chat",
      "deepseek-reasoner",
      "gpt-4o",
      "gpt-4o-mini",
      "claude-3-5-sonnet",
      "claude-3-haiku",
      "qwen-plus",
      "qwen-turbo"
    ];
    const fetchModels = vi.fn().mockResolvedValue({
      ok: true,
      models: modelList
    });

    wireModelPicker(row, {
      inputClass: "test-model-input",
      baseUrlClass: "test-base-url",
      apiKeyClass: "test-api-key",
      statusClass: "test-status",
      showStatus: vi.fn(),
      fetchModels
    });

    const toggle = row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!;
    toggle.click();

    let searchInput: HTMLInputElement | null = null;
    await vi.waitFor(() => {
      searchInput = row.querySelector<HTMLInputElement>(".ai-provider-model-search-input");
      expect(searchInput).not.toBeNull();
    });

    const options = Array.from(row.querySelectorAll<HTMLElement>(".ai-provider-model-option"));
    const count = row.querySelector<HTMLElement>(".ai-provider-model-count")!;
    expect(count.textContent).toBe("已加载 8 个模型");

    searchInput!.value = "deep";
    searchInput!.dispatchEvent(new Event("input", { bubbles: true }));

    const visible = options.filter((o) => !o.hidden);
    expect(visible.map((o) => o.textContent)).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(count.textContent).toBe("匹配 2 / 8 个模型");
  });

  it("无匹配项时显示「无匹配选项」", async () => {
    const row = createRow();
    const modelList = [
      "model-1", "model-2", "model-3", "model-4", "model-5", "model-6", "model-7", "model-8"
    ];
    wireModelPicker(row, {
      inputClass: "test-model-input",
      baseUrlClass: "test-base-url",
      apiKeyClass: "test-api-key",
      statusClass: "test-status",
      showStatus: vi.fn(),
      fetchModels: vi.fn().mockResolvedValue({ ok: true, models: modelList })
    });

    row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!.click();

    await vi.waitFor(() => {
      expect(row.querySelector(".ai-provider-model-search-input")).not.toBeNull();
    });

    const searchInput = row.querySelector<HTMLInputElement>(".ai-provider-model-search-input")!;
    const emptyMsg = row.querySelector<HTMLElement>(".ai-provider-model-empty")!;
    expect(emptyMsg.hidden).toBe(true);

    searchInput.value = "unknown";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));

    expect(emptyMsg.hidden).toBe(false);
    expect(emptyMsg.textContent).toBe("无匹配选项");
  });

  it("在搜索框按 Enter 直接选中首个匹配项并填入主输入框", async () => {
    const row = createRow();
    const modelList = [
      "deepseek-chat", "deepseek-reasoner", "gpt-4o", "gpt-4o-mini",
      "claude-3-5-sonnet", "claude-3-haiku", "qwen-plus", "qwen-turbo"
    ];
    wireModelPicker(row, {
      inputClass: "test-model-input",
      baseUrlClass: "test-base-url",
      apiKeyClass: "test-api-key",
      statusClass: "test-status",
      showStatus: vi.fn(),
      fetchModels: vi.fn().mockResolvedValue({ ok: true, models: modelList })
    });

    row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!.click();

    let searchInput: HTMLInputElement | null = null;
    await vi.waitFor(() => {
      searchInput = row.querySelector<HTMLInputElement>(".ai-provider-model-search-input");
      expect(searchInput).not.toBeNull();
    });

    const modelInput = row.querySelector<HTMLInputElement>(".test-model-input")!;
    const dropdown = row.querySelector<HTMLElement>(".ai-provider-model-dropdown")!;

    searchInput!.value = "claude";
    searchInput!.dispatchEvent(new Event("input", { bubbles: true }));

    searchInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    expect(modelInput.value).toBe("claude-3-5-sonnet");
    expect(dropdown.hidden).toBe(true);
  });

  describe("API Key 守卫拦截", () => {
    it("平台要求 Key 且无输入且无已存 Key 时拦截，下拉提示「请先填写 API Key」并不发起拉取", async () => {
      const row = createRow();
      row.querySelector<HTMLInputElement>(".test-api-key")!.value = "";
      const fetchModels = vi.fn();

      wireModelPicker(row, {
        inputClass: "test-model-input",
        baseUrlClass: "test-base-url",
        apiKeyClass: "test-api-key",
        statusClass: "test-status",
        showStatus: vi.fn(),
        fetchModels,
        isKeyRequired: () => true,
        hasSavedKey: () => false
      });

      row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!.click();

      const dropdown = row.querySelector<HTMLElement>(".ai-provider-model-dropdown")!;
      expect(dropdown.hidden).toBe(false);
      expect(dropdown.querySelector(".ai-provider-model-message")?.textContent).toBe("请先填写 API Key");
      expect(fetchModels).not.toHaveBeenCalled();
    });

    it("平台无需 Key（如本地服务）时，即使 Key 为空也正常拉取", async () => {
      const row = createRow();
      row.querySelector<HTMLInputElement>(".test-api-key")!.value = "";
      const fetchModels = vi.fn().mockResolvedValue({ ok: true, models: ["local-model"] });

      wireModelPicker(row, {
        inputClass: "test-model-input",
        baseUrlClass: "test-base-url",
        apiKeyClass: "test-api-key",
        statusClass: "test-status",
        showStatus: vi.fn(),
        fetchModels,
        isKeyRequired: () => false,
        hasSavedKey: () => false
      });

      row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!.click();

      await vi.waitFor(() => {
        expect(fetchModels).toHaveBeenCalled();
      });
    });

    it("已有已存 Key 时，输入框为空也正常放行拉取", async () => {
      const row = createRow();
      row.querySelector<HTMLInputElement>(".test-api-key")!.value = "";
      const fetchModels = vi.fn().mockResolvedValue({ ok: true, models: ["saved-model"] });

      wireModelPicker(row, {
        inputClass: "test-model-input",
        baseUrlClass: "test-base-url",
        apiKeyClass: "test-api-key",
        statusClass: "test-status",
        showStatus: vi.fn(),
        fetchModels,
        isKeyRequired: () => true,
        hasSavedKey: () => true
      });

      row.querySelector<HTMLButtonElement>(".ai-provider-model-toggle")!.click();

      await vi.waitFor(() => {
        expect(fetchModels).toHaveBeenCalled();
      });
    });
  });
});

describe("createModelCombobox：可搜索模型组合框", () => {
  const TEST_CLASSES: ModelComboboxClasses = {
    wrapperSelector: ".combo-wrapper",
    openDropdownSelector: ".combo-dropdown:not([hidden])",
    triggerSelector: ".combo-toggle",
    optionClass: "combo-option",
    searchItemClass: "combo-search-item",
    searchInputClass: "combo-search-input",
    emptyItemClass: "combo-message combo-empty",
    messageClass: "combo-message",
    errorMessageClass: "combo-message combo-error",
    loadingMessageClass: "combo-message combo-loading",
    countClass: "combo-count"
  };

  function createComboboxDom(initialValue = "") {
    const wrapper = document.createElement("div");
    wrapper.className = "combo-wrapper";
    wrapper.innerHTML = `
      <input class="combo-input" type="text" value="${initialValue}" />
      <button type="button" class="combo-toggle" aria-expanded="false">▼</button>
      <ul class="combo-dropdown" hidden></ul>
    `;
    document.body.appendChild(wrapper);
    return {
      wrapper,
      input: wrapper.querySelector<HTMLInputElement>(".combo-input")!,
      toggle: wrapper.querySelector<HTMLButtonElement>(".combo-toggle")!,
      dropdown: wrapper.querySelector<HTMLElement>(".combo-dropdown")!
    };
  }

  it("支持 ArrowDown 展开、ARIA 投影、Home/End/Arrow/Space 键控选中、外点与 Esc 归焦", () => {
    const { input, toggle, dropdown } = createComboboxDom("model-2");
    const onSelect = vi.fn();
    const combobox = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: TEST_CLASSES,
      emptyMessage: "暂无模型",
      focusInputOnSelect: true,
      onSelect
    });

    combobox.setOptions(["model-1", "model-2", "model-3"]);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));

    expect(combobox.isOpen()).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const options = Array.from(dropdown.querySelectorAll<HTMLLIElement>(".combo-option"));
    expect(options.map((el) => [el.getAttribute("role"), el.getAttribute("aria-selected")])).toEqual([
      ["option", "false"],
      ["option", "true"],
      ["option", "false"]
    ]);
    expect(document.activeElement).toBe(options[1]);

    dropdown.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(options[2]);
    dropdown.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.activeElement).toBe(options[0]);
    dropdown.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));

    expect(input.value).toBe("model-1");
    expect(onSelect).toHaveBeenCalledWith("model-1");
    expect(combobox.isOpen()).toBe(false);
    expect(document.activeElement).toBe(input);

    toggle.click();
    expect(combobox.isOpen()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(combobox.isOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle);

    toggle.click();
    expect(combobox.isOpen()).toBe(true);
    document.body.click();
    expect(combobox.isOpen()).toBe(false);

    combobox.dispose();
  });

  it("支持搜索过滤计数、空态提示、renderMessage 与 dispose 彻底卸载观察器及监听", () => {
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");
    const { input, toggle, dropdown } = createComboboxDom();
    const combobox = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: TEST_CLASSES,
      emptyMessage: "暂无推荐模型"
    });

    combobox.open();
    expect(dropdown.querySelector(".combo-message")?.textContent).toBe("暂无推荐模型");

    combobox.setOptions(Array.from({ length: 10 }, (_, i) => `vendor/model-${i + 1}`));
    const searchInput = dropdown.querySelector<HTMLInputElement>(".combo-search-input")!;
    expect(searchInput).not.toBeNull();
    expect(dropdown.querySelector(".combo-count")?.textContent).toBe("已加载 10 个模型");

    searchInput.value = "model-10";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dropdown.querySelector(".combo-count")?.textContent).toBe("匹配 1 / 10 个模型");

    searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(combobox.isOpen()).toBe(false);

    combobox.renderMessage("拉取失败", "error");
    expect(combobox.isOpen()).toBe(true);
    expect(dropdown.querySelector(".combo-error")?.textContent).toBe("拉取失败");

    combobox.dispose();
    expect(combobox.isOpen()).toBe(false);
    expect(disconnectSpy).toHaveBeenCalled();

    toggle.click();
    expect(combobox.isOpen()).toBe(false);
  });

  it("滚动容器底部空间不足时在拉取完成后向上翻转并按可用高度收敛 max-height", () => {
    const scrollHost = document.createElement("div");
    scrollHost.style.overflowY = "auto";
    document.body.appendChild(scrollHost);

    const wrapper = document.createElement("div");
    wrapper.className = "combo-wrapper";
    wrapper.innerHTML = `
      <input class="combo-input" type="text" value="whisper-large-v3-turbo" />
      <button type="button" class="combo-toggle" aria-expanded="false">▼</button>
      <ul class="combo-dropdown" hidden></ul>
    `;
    scrollHost.appendChild(wrapper);

    const input = wrapper.querySelector<HTMLInputElement>(".combo-input")!;
    const toggle = wrapper.querySelector<HTMLButtonElement>(".combo-toggle")!;
    const dropdown = wrapper.querySelector<HTMLElement>(".combo-dropdown")!;

    vi.spyOn(scrollHost, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 60, 400, 380)
    );
    const wrapperRectSpy = vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(16, 350, 368, 32)
    );
    Object.defineProperty(dropdown, "scrollHeight", {
      configurable: true,
      get: () => 360
    });

    const combobox = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: TEST_CLASSES
    });

    combobox.renderMessage("正在拉取模型列表...", "loading");
    combobox.setOptions(Array.from({ length: 10 }, (_, i) => `whisper-model-${i + 1}`));

    expect(dropdown.dataset.placement).toBe("top");
    expect(dropdown.style.maxHeight).toBe("276px");

    combobox.close();
    expect(dropdown.dataset.placement).toBeUndefined();
    expect(dropdown.style.maxHeight).toBe("");

    wrapperRectSpy.mockReturnValue(new DOMRect(16, 80, 368, 32));
    combobox.open();
    expect(dropdown.dataset.placement).toBe("bottom");
    expect(dropdown.style.maxHeight).toBe("314px");

    combobox.dispose();
  });

  it("支持原生 Popover 顶层浮层时越出滚动容器继续向下展开，仅在视口底部不足时才向上翻转", () => {
    const scrollHost = document.createElement("div");
    scrollHost.style.overflowY = "auto";
    document.body.appendChild(scrollHost);

    const wrapper = document.createElement("div");
    wrapper.className = "combo-wrapper";
    wrapper.innerHTML = `
      <input class="combo-input" type="text" value="whisper-large-v3-turbo" />
      <button type="button" class="combo-toggle" aria-expanded="false">▼</button>
      <ul class="combo-dropdown" hidden></ul>
    `;
    scrollHost.appendChild(wrapper);

    const input = wrapper.querySelector<HTMLInputElement>(".combo-input")!;
    const toggle = wrapper.querySelector<HTMLButtonElement>(".combo-toggle")!;
    const dropdown = wrapper.querySelector<HTMLElement>(".combo-dropdown")!;
    const showPopover = vi.fn();
    const hidePopover = vi.fn();
    Object.defineProperty(dropdown, "showPopover", { configurable: true, value: showPopover });
    Object.defineProperty(dropdown, "hidePopover", { configurable: true, value: hidePopover });

    vi.spyOn(scrollHost, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 60, 400, 380)
    );
    const wrapperRectSpy = vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(16, 350, 368, 32)
    );
    Object.defineProperty(dropdown, "scrollHeight", {
      configurable: true,
      get: () => 130
    });
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(768);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);

    const combobox = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: TEST_CLASSES
    });

    combobox.renderMessage("正在拉取模型列表...", "loading");
    combobox.setOptions(["whisper-large-v3-turbo", "whisper-large-v3"]);

    expect(dropdown.getAttribute("popover")).toBe("manual");
    expect(showPopover).toHaveBeenCalledTimes(1);
    expect(dropdown.dataset.floating).toBe("true");
    expect(dropdown.dataset.placement).toBe("bottom");
    expect(dropdown.style.top).toBe("388px");
    expect(dropdown.style.left).toBe("16px");
    expect(dropdown.style.width).toBe("368px");

    wrapperRectSpy.mockReturnValue(new DOMRect(16, 700, 368, 32));
    window.dispatchEvent(new Event("resize"));
    expect(dropdown.dataset.placement).toBe("top");
    expect(dropdown.style.bottom).toBe("74px");

    combobox.close();
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(dropdown.dataset.floating).toBeUndefined();
    expect(dropdown.style.top).toBe("");
    expect(dropdown.style.bottom).toBe("");

    combobox.dispose();
  });

  it("统一触发器动效：关闭时同步落 hidden/aria-expanded 并执行异步视觉退场，editorial 配色零模糊", () => {
    document.documentElement.setAttribute("data-palette", "editorial");
    const { input, toggle, dropdown } = createComboboxDom();
    const showPopover = vi.fn();
    const hidePopover = vi.fn();
    Object.defineProperty(dropdown, "showPopover", { configurable: true, value: showPopover });
    Object.defineProperty(dropdown, "hidePopover", { configurable: true, value: hidePopover });

    const created: Array<{ keyframes: Keyframe[]; finish: () => void }> = [];
    dropdown.animate = vi.fn((keyframes: Keyframe[]) => {
      const listeners = new Map<string, Set<() => void>>();
      const anim = {
        cancel: vi.fn(() => {
          listeners.get("cancel")?.forEach((cb) => cb());
        }),
        finish: () => {
          listeners.get("finish")?.forEach((cb) => cb());
        },
        addEventListener: vi.fn((type: string, cb: () => void) => {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(cb);
        })
      };
      created.push({ keyframes, finish: anim.finish });
      return anim as unknown as Animation;
    }) as unknown as HTMLElement["animate"];

    const combobox = createModelCombobox({
      input,
      toggle,
      dropdown,
      classes: TEST_CLASSES
    });
    combobox.setOptions(["gpt-4o", "claude-3-7"]);

    combobox.open();
    expect(dropdown.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(created.length).toBe(1);
    expect(created[0]!.keyframes[0]!.filter).toBe("blur(3px)");

    combobox.close(true);
    expect(dropdown.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    expect(dropdown.getAttribute("data-biliscript-closing")).toBe("1");
    expect(dropdown.inert).toBe(true);
    expect(hidePopover).not.toHaveBeenCalled();

    combobox.open();
    expect(dropdown.hidden).toBe(false);
    expect(dropdown.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(dropdown.inert).toBe(false);
    expect(hidePopover).not.toHaveBeenCalled();

    combobox.close(false);
    expect(dropdown.getAttribute("data-biliscript-closing")).toBe("1");
    created.at(-1)!.finish();
    expect(dropdown.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(dropdown.inert).toBe(false);
    expect(hidePopover).toHaveBeenCalledTimes(1);

    combobox.dispose();
    document.documentElement.removeAttribute("data-palette");
  });
});
