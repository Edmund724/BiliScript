import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountOnboardingPage } from "../../extension/entry/onboarding.js";
import { resetUiState, waitForFast } from "../helpers/reset-ui-state.js";

const ONBOARDING_HTML = readFileSync(join(process.cwd(), "extension", "onboarding.html"), "utf8");

function installOnboardingRuntimeMock(initial: {
  settings?: Record<string, unknown>;
  aiProviders?: Array<Record<string, unknown>>;
  asrProviders?: Array<Record<string, unknown>>;
  aiKeys?: Record<string, string>;
  asrKeys?: Record<string, string>;
  fetchedModels?: string[];
} = {}) {
  let settings: Record<string, unknown> = {
    readerTheme: "light",
    readerThemeUserSet: false,
    readerPalette: "flyme",
    asrAutoFallback: true,
    webSearchEnabled: true,
    defaultModel: "",
    defaultAiModel: "",
    activeAsrProviderId: "",
    ...(initial.settings || {})
  };
  let aiProviders = [...(initial.aiProviders || [])];
  let asrProviders = [...(initial.asrProviders || [])];
  const aiKeys = { ...(initial.aiKeys || {}) };
  const asrKeys = { ...(initial.asrKeys || {}) };
  const sentMessages: Array<Record<string, unknown>> = [];

  const runtime = globalThis.chrome.runtime as unknown as {
    sendMessage: (msg: Record<string, unknown>, cb?: (resp: unknown) => void) => Promise<unknown> | void;
  };
  runtime.sendMessage = vi.fn((msg: Record<string, unknown>, cb?: (resp: unknown) => void) => {
    sentMessages.push(msg);
    let reply: unknown = { ok: false, error: "unknown" };
    if (msg.type === "get-settings") {
      reply = { ok: true, settings: { ...settings } };
    } else if (msg.type === "save-settings") {
      settings = { ...settings, ...((msg.settings as Record<string, unknown>) || {}) };
      reply = { ok: true };
    } else if (msg.type === "ai-providers-list") {
      reply = {
        ok: true,
        providers: aiProviders.map(({ apiKey: _k, ...p }) => ({
          ...p,
          hasSavedKey: Boolean(aiKeys[String(p.id)])
        }))
      };
    } else if (msg.type === "ai-providers-save") {
      const incoming = Array.isArray(msg.providers) ? (msg.providers as Array<Record<string, unknown>>) : [];
      aiProviders = incoming.map((p) => {
        const key = String(p.apiKey || "").trim();
        if (key) aiKeys[String(p.id)] = key;
        const { apiKey: _k, ...rest } = p;
        return { ...rest, hasSavedKey: Boolean(aiKeys[String(p.id)]) };
      });
      reply = { ok: true, providers: aiProviders };
    } else if (msg.type === "asr-providers-list") {
      reply = {
        ok: true,
        providers: asrProviders.map(({ apiKey: _k, ...p }) => ({
          ...p,
          hasSavedKey: Boolean(asrKeys[String(p.id)])
        }))
      };
    } else if (msg.type === "asr-providers-save") {
      const incoming = Array.isArray(msg.providers) ? (msg.providers as Array<Record<string, unknown>>) : [];
      asrProviders = incoming.map((p) => {
        const key = String(p.apiKey || "").trim();
        if (key) asrKeys[String(p.id)] = key;
        const { apiKey: _k, ...rest } = p;
        return { ...rest, hasSavedKey: Boolean(asrKeys[String(p.id)]) };
      });
      reply = { ok: true, providers: asrProviders };
    } else if (msg.type === "resolve-search-provider") {
      reply = { ok: true, chain: [{ provider: { id: "tavily", access: "keyless" } }] };
    } else if (msg.type === "provider-http") {
      const models = initial.fetchedModels ?? [];
      reply = {
        ok: true,
        status: 200,
        body: JSON.stringify({ data: models.map((id) => ({ id })) })
      };
    }

    if (typeof cb === "function") {
      cb(reply);
      return;
    }
    return Promise.resolve(reply);
  });

  (globalThis.chrome as unknown as { permissions: unknown }).permissions = {
    request: vi.fn(async () => true),
    contains: vi.fn(async () => true)
  };

  return {
    getSettings: () => settings,
    getAiProviders: () => aiProviders,
    getAiKeys: () => aiKeys,
    getAsrProviders: () => asrProviders,
    getAsrKeys: () => asrKeys,
    sentMessages
  };
}

function loadOnboardingDom(): void {
  const bodyMatch = ONBOARDING_HTML.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : "";
}

beforeEach(() => {
  resetUiState();
  loadOnboardingDom();
});

describe("onboarding.html 与引导页配置读写同步", () => {
  it("包含三部分引导结构、GitHub Pages 外链与默认 ModelScope / XingChenASR-V3.2 预设", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    expect(document.getElementById("aiPresetSelect") instanceof HTMLSelectElement).toBe(true);
    expect((document.getElementById("aiPresetSelect") as HTMLSelectElement).value).toBe("modelscope");
    expect((document.getElementById("aiBaseUrlInput") as HTMLInputElement).value).toBe(
      "https://api-inference.modelscope.cn/v1"
    );
    expect((document.getElementById("asrPresetSelect") as HTMLSelectElement).value).toBe(
      "siliconflow-sensevoice"
    );
    expect((document.getElementById("asrModelInput") as HTMLInputElement).value).toBe(
      "XingChenAGI/XingChenASR-V3.2"
    );
    expect((document.getElementById("aiCredentialLink") as HTMLAnchorElement).getAttribute("href")).toBe(
      "https://modelscope.cn/my/settings/token"
    );
    expect((document.getElementById("asrCredentialLink") as HTMLAnchorElement).getAttribute("href")).toBe(
      "https://cloud.siliconflow.cn/me/account/ak"
    );
    const asrWebsiteLink = document.getElementById("asrWebsiteLink") as HTMLAnchorElement;
    expect(asrWebsiteLink).not.toBeNull();
    expect(asrWebsiteLink.hidden).toBe(false);
    expect(asrWebsiteLink.getAttribute("href")).toBe("https://cloud.siliconflow.cn/models");
    expect(asrWebsiteLink.getAttribute("target")).toBe("_blank");
    expect(asrWebsiteLink.getAttribute("rel")).toBe("noopener noreferrer");

    const asrPresetSelect = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    asrPresetSelect.value = "local-whisper";
    asrPresetSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrWebsiteLink.hidden).toBe(true);
    asrPresetSelect.value = "siliconflow-sensevoice";
    asrPresetSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrWebsiteLink.hidden).toBe(false);

    const footerLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>(".onboarding-footer a"));
    expect(footerLinks.map((a) => a.getAttribute("href"))).toEqual([
      "https://edmund724.github.io/BiliScript/docs/guide.html",
      "https://edmund724.github.io/BiliScript/docs/agent-bridge.html",
      "https://edmund724.github.io/BiliScript/privacy.html"
    ]);
    for (const link of footerLinks) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }

    ctrl.dispose();
  });

  it("在引导页保存 ModelScope 与硅基流动配置后同步落盘并展示就绪状态", async () => {
    const store = installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const aiModel = document.getElementById("aiModelInput") as HTMLInputElement;
    const aiForm = document.getElementById("onboardingAiForm") as HTMLFormElement;

    aiKey.value = "ms-test-token-123";
    aiModel.value = "Qwen/Qwen3-235B-A22B-Instruct-2507";
    aiForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getAiProviders()).toHaveLength(1);
      expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("true");
    });
    expect(store.getAiProviders()[0].presetId).toBe("modelscope");
    expect(store.getAiKeys()[String(store.getAiProviders()[0].id)]).toBe("ms-test-token-123");
    expect(store.getSettings().defaultModel).toBe(store.getAiProviders()[0].id);
    expect(store.getSettings().defaultAiModel).toBe("Qwen/Qwen3-235B-A22B-Instruct-2507");
    expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("true");

    const asrKey = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    const asrForm = document.getElementById("onboardingAsrForm") as HTMLFormElement;
    asrKey.value = "sf-test-key-456";
    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getAsrProviders()).toHaveLength(1);
      expect(document.getElementById("asrReadyBadge")?.getAttribute("data-ready")).toBe("true");
    });
    expect(store.getAsrProviders()[0].model).toBe("XingChenAGI/XingChenASR-V3.2");
    expect(store.getAsrKeys()[String(store.getAsrProviders()[0].id)]).toBe("sf-test-key-456");
    expect(store.getSettings().activeAsrProviderId).toBe(store.getAsrProviders()[0].id);
    expect(document.getElementById("asrReadyBadge")?.getAttribute("data-ready")).toBe("true");

    ctrl.dispose();
  });

  it("引导页不展示联网搜索开关卡片（联网搜索改为默认开启）", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    expect(document.getElementById("webSearchToggle")).toBeNull();
    expect(document.getElementById("searchReadyBadge")).toBeNull();

    ctrl.dispose();
  });

  it("DeepSeek 预设默认使用最新模型，拉取模型后以实时列表替换静态预设且不混入过时模型", async () => {
    installOnboardingRuntimeMock({
      aiProviders: [
        {
          id: "p_ds",
          presetId: "deepseek",
          name: "DeepSeek",
          baseUrl: "https://api.deepseek.com/anthropic",
          models: ["deepseek-chat"],
          requiresKey: true,
          enabled: true,
          protocol: "anthropic"
        }
      ],
      aiKeys: { p_ds: "sk-ds-saved" },
      fetchedModels: ["deepseek-flash", "deepseek-v4-pro"]
    });
    const ctrl = await mountOnboardingPage(document);

    const modelInput = document.getElementById("aiModelInput") as HTMLInputElement;
    const dropdown = document.getElementById("aiModelDropdown") as HTMLElement;
    const toggle = document.getElementById("aiModelDropdownToggle") as HTMLButtonElement;

    await waitForFast(() => {
      if (dropdown.hidden) toggle.click();
      const options = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-picker-option")).map(
        (el) => el.dataset.model
      );
      expect(options).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    });

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    aiPreset.value = "modelscope";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect((document.getElementById("aiCredentialLink") as HTMLAnchorElement).getAttribute("href")).toBe(
      "https://modelscope.cn/my/settings/token"
    );
    aiPreset.value = "deepseek";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect((document.getElementById("aiCredentialLink") as HTMLAnchorElement).getAttribute("href")).toBe(
      "https://platform.deepseek.com/api_keys"
    );
    expect(modelInput.value).toBe("deepseek-flash");

    await waitForFast(() => {
      if (dropdown.hidden) toggle.click();
      const options = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-picker-option")).map(
        (el) => el.dataset.model
      );
      expect(options).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
      expect(options).not.toContain("deepseek-chat");
      expect(options).not.toContain("deepseek-reasoner");
    });

    ctrl.dispose();
  });

  it("步骤 1 固定图标图示按运行时切换：Chromium 显示图钉，Firefox 显示齿轮菜单指引", async () => {
    installOnboardingRuntimeMock();
    const runtime = globalThis.chrome.runtime as unknown as { getURL: (p: string) => string };
    runtime.getURL = (p: string) => `chrome-extension://test-id/${p}`;

    const chromeCtrl = await mountOnboardingPage(document);
    expect(document.getElementById("onboardingExtMenuTitle")?.textContent).toBe("扩展程序");
    expect(document.getElementById("onboardingPinCaption")?.textContent).toBe("点击图钉固定到工具栏");
    expect(document.getElementById("onboardingPinIconChromium")?.getAttribute("display")).toBeNull();
    expect(document.getElementById("onboardingPinIconFirefox")?.getAttribute("display")).toBe("none");
    chromeCtrl.dispose();

    loadOnboardingDom();
    runtime.getURL = (p: string) => `moz-extension://test-uuid/${p}`;
    const ffCtrl = await mountOnboardingPage(document);
    expect(document.getElementById("onboardingExtMenuTitle")?.textContent).toBe("扩展");
    expect(document.getElementById("onboardingPinCaption")?.textContent).toBe("点齿轮选择固定到工具栏");
    expect(document.getElementById("onboardingPinIconChromium")?.getAttribute("display")).toBe("none");
    expect(document.getElementById("onboardingPinIconFirefox")?.getAttribute("display")).toBeNull();
    ffCtrl.dispose();
  });

  it("表单校验未通过时不提前触发域名权限申请（拉取/测试/保存五处一致）", async () => {
    installOnboardingRuntimeMock();
    const requestMock = (globalThis.chrome as unknown as { permissions: { request: ReturnType<typeof vi.fn> } })
      .permissions.request;
    const ctrl = await mountOnboardingPage(document);

    (document.getElementById("aiFetchModelsBtn") as HTMLButtonElement).click();
    (document.getElementById("aiTestBtn") as HTMLButtonElement).click();
    (document.getElementById("onboardingAiForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );
    (document.getElementById("asrTestBtn") as HTMLButtonElement).click();
    (document.getElementById("onboardingAsrForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    expect(requestMock).not.toHaveBeenCalled();
    expect(document.getElementById("aiApiKeyInput")?.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("asrApiKeyInput")?.getAttribute("aria-invalid")).toBe("true");

    ctrl.dispose();
  });

  it("模型输入框接入 createModelCombobox：拉取模型后可展开搜索并回填选中项", async () => {
    const fetchedModels = Array.from({ length: 12 }, (_, i) =>
      i === 0 ? "Qwen/Qwen3-235B-A22B-Instruct-2507" : `vendor/model-${i + 1}`
    );
    installOnboardingRuntimeMock({ fetchedModels });
    const ctrl = await mountOnboardingPage(document);

    const toggle = document.getElementById("aiModelDropdownToggle") as HTMLButtonElement;
    const dropdown = document.getElementById("aiModelDropdown") as HTMLElement;
    const modelInput = document.getElementById("aiModelInput") as HTMLInputElement;
    const apiKeyInput = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const fetchBtn = document.getElementById("aiFetchModelsBtn") as HTMLButtonElement;

    toggle.click();
    expect(dropdown.hidden).toBe(false);
    expect(dropdown.querySelectorAll(".model-picker-option").length).toBeGreaterThanOrEqual(3);
    toggle.click();
    expect(dropdown.hidden).toBe(true);

    apiKeyInput.value = "ms-test-key";
    fetchBtn.click();
    await waitForFast(() => {
      expect(document.getElementById("aiStatus")?.textContent).toBe("已获取 12 个可用模型");
    });

    toggle.click();
    const searchInput = dropdown.querySelector<HTMLInputElement>(".model-picker-search-input")!;
    expect(searchInput).not.toBeNull();
    searchInput.value = "model-9";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    const matched = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-picker-option")).filter(
      (el) => !el.hidden
    );
    expect(matched.map((el) => el.dataset.model)).toEqual(["vendor/model-9"]);

    matched[0].click();
    expect(modelInput.value).toBe("vendor/model-9");
    expect(dropdown.hidden).toBe(true);

    ctrl.dispose();
  });

  it("更新已有 AI 平台配置时经 provider-transaction 保留既有扩展字段", async () => {
    const store = installOnboardingRuntimeMock({
      aiProviders: [
        {
          id: "p_existing",
          presetId: "modelscope",
          name: "我的 ModelScope",
          baseUrl: "https://api-inference.modelscope.cn/v1",
          models: ["ZhipuAI/GLM-4.6"],
          requiresKey: true,
          enabled: true,
          protocol: "openai",
          extraSetting: "preserved-from-settings"
        }
      ],
      aiKeys: { p_existing: "ms-saved-key" },
      settings: { defaultModel: "p_existing", defaultAiModel: "ZhipuAI/GLM-4.6" }
    });
    const ctrl = await mountOnboardingPage(document);

    const aiModel = document.getElementById("aiModelInput") as HTMLInputElement;
    const aiForm = document.getElementById("onboardingAiForm") as HTMLFormElement;
    aiModel.value = "Qwen/Qwen3-235B-A22B-Instruct-2507";
    aiForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getSettings().defaultAiModel).toBe("Qwen/Qwen3-235B-A22B-Instruct-2507");
    });
    expect(store.getAiProviders()).toHaveLength(1);
    expect(store.getAiProviders()[0]).toMatchObject({
      id: "p_existing",
      name: "我的 ModelScope",
      extraSetting: "preserved-from-settings"
    });
    expect(store.getAiProviders()[0].models).toEqual([
      "Qwen/Qwen3-235B-A22B-Instruct-2507",
      "ZhipuAI/GLM-4.6"
    ]);

    ctrl.dispose();
  });

  it("平台预设 / 接口协议 / 转写平台接入 custom-select，全页下拉箭头与设置回退样式统一为 14px chevron", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const modelArrowPath = document
      .querySelector("#aiModelDropdownToggle svg path")
      ?.getAttribute("d");
    expect(modelArrowPath).toBe("m6 9 6 6 6-6");

    for (const selectId of ["aiPresetSelect", "aiProtocolSelect", "asrPresetSelect"]) {
      const select = document.getElementById(selectId) as HTMLSelectElement;
      const wrapper = select.closest(".custom-select-wrapper");
      expect(wrapper, `${selectId} 应接入 custom-select-wrapper`).not.toBeNull();
      expect(select.style.display).toBe("none");
      const arrowPath = wrapper?.querySelector(".custom-select-arrow svg path")?.getAttribute("d");
      expect(arrowPath).toBe(modelArrowPath);
    }

    const presetWrapper = document.getElementById("aiPresetSelect")!.closest(".custom-select-wrapper")!;
    const presetTrigger = presetWrapper.querySelector<HTMLButtonElement>(".custom-select-trigger")!;
    const presetDropdown = presetWrapper.querySelector<HTMLElement>(".custom-select-dropdown")!;
    presetTrigger.click();
    expect(presetDropdown.hidden).toBe(false);
    const searchInput = presetDropdown.querySelector<HTMLInputElement>(".custom-select-search-input");
    expect(searchInput).not.toBeNull();

    const deepseekOption = presetDropdown.querySelector<HTMLElement>(
      '.custom-select-option[data-value="deepseek"]'
    )!;
    deepseekOption.click();
    expect(presetDropdown.hidden).toBe(true);
    expect((document.getElementById("aiPresetSelect") as HTMLSelectElement).value).toBe("deepseek");
    expect(presetTrigger.querySelector(".custom-select-value")?.textContent).toBe("DeepSeek");
    expect((document.getElementById("aiProtocolSelect") as HTMLSelectElement).value).toBe("anthropic");
    expect(
      document
        .getElementById("aiProtocolSelect")!
        .closest(".custom-select-wrapper")!
        .querySelector(".custom-select-value")?.textContent
    ).toContain("Anthropic");
    expect((document.getElementById("aiBaseUrlInput") as HTMLInputElement).value).toBe(
      "https://api.deepseek.com/anthropic"
    );

    const onboardingCss = readFileSync(join(process.cwd(), "extension", "entry", "styles", "onboarding.css"), "utf8");
    const shellCss = readFileSync(
      join(process.cwd(), "extension", "entry", "styles", "reader-settings-shell.css"),
      "utf8"
    );
    expect(onboardingCss).not.toMatch(/linear-gradient\(45deg,/);
    expect(shellCss).not.toMatch(/linear-gradient\(45deg,/);

    ctrl.dispose();
  });

  it("选择官方 DeepSeek AI 时展示按秒付费提示与一键配置按钮，点击后配置并选用 DeepSeek ASR", async () => {
    const store = installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const shortcut = document.getElementById("aiDeepSeekAsrShortcut") as HTMLElement;
    const hint = document.getElementById("aiDeepSeekAsrHint") as HTMLElement;
    const btn = document.getElementById("aiDeepSeekAsrBtn") as HTMLButtonElement;
    expect(shortcut.hidden).toBe(true);

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    aiPreset.value = "deepseek";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));

    expect(shortcut.hidden).toBe(false);
    expect(hint.textContent).toContain("按秒付费");
    expect(hint.textContent).toContain("$0.116/小时");
    expect(btn.disabled).toBe(false);

    btn.click();
    await waitForFast(() => {
      expect(hint.textContent).toContain("已配置并选用 DeepSeek 语音转写");
      expect(btn.disabled).toBe(true);
    });
    expect(store.getAsrProviders()).toHaveLength(1);
    expect(store.getAsrProviders()[0]).toMatchObject({
      presetId: "deepseek-asr",
      type: "deepseek-asr",
      supportsTimestamps: false
    });
    expect(store.getSettings().activeAsrProviderId).toBe(store.getAsrProviders()[0].id);
    expect((document.getElementById("asrPresetSelect") as HTMLSelectElement).value).toBe("deepseek-asr");
    expect(document.getElementById("aiStatus")?.textContent).toBe("请点击「保存 AI 配置」使 DeepSeek API Key 生效");

    ctrl.dispose();
  });
});
