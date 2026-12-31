import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BAILIAN_API_KEY_URL,
  BAILIAN_ASR_BASE_URL,
  BAILIAN_ASR_PRESET_ID,
  BAILIAN_EXTRA_PERMISSION_ORIGINS,
  BAILIAN_FREE_QUOTA_URL,
  GROQ_API_KEY_URL,
  GROQ_ASR_PRESET_ID,
  MAGPIE_ASR_BASE_URL,
  MAGPIE_ASR_MODEL_ID,
  MAGPIE_ASR_PRESET_ID,
  OPENROUTER_API_KEY_URL,
  OPENROUTER_ASR_PRESET_ID,
  PRESETS,
  SILICONFLOW_ASR_PRESET_ID,
  TENCENT_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import { AI_PRESET_CREDENTIAL_META } from "@biliscript/reader/ui/preset-credentials";
import { KEY_GUIDE_PROVIDERS, resolveKeyGuideId } from "../../apps/extension/src/ui/onboarding-key-guide.js";
import { ASR_MSG_PROBE_RESULT, ASR_PROBE_ACTION } from "../../apps/extension/src/asr/protocol.js";
import { mountOnboardingPage } from "../../apps/extension/src/entry/onboarding.js";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";
import { resetUiState, waitForFast } from "../helpers/reset-ui-state.js";

const ONBOARDING_HTML = readFileSync(join(process.cwd(), "apps", "extension", "public", "onboarding.html"), "utf8");

function installOnboardingRuntimeMock(initial: {
  settings?: Record<string, unknown>;
  aiProviders?: Array<Record<string, unknown>>;
  asrProviders?: Array<Record<string, unknown>>;
  aiKeys?: Record<string, string>;
  asrKeys?: Record<string, string>;
  fetchedModels?: string[];
  aiProbeResult?: { ok: true } | { ok: false; status?: number; body?: string; error?: string };
  asrProbeResult?: { ok: true } | { ok: false; error?: string };
  hostPermissionContains?: boolean | ((origins: string[]) => boolean);
  hostPermissionRequest?: boolean | ((origins: string[]) => boolean);
} = {}) {
  let settings: Record<string, unknown> = {
    readerTheme: "light",
    readerThemeUserSet: false,
    readerPalette: "flyme",
    asrAutoFallback: "on-demand",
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
  const asrProbeTasks: Array<Record<string, unknown>> = [];

  const runtime = globalThis.chrome.runtime as unknown as {
    sendMessage: (msg: Record<string, unknown>, cb?: (resp: unknown) => void) => Promise<unknown> | void;
    connect: (info?: { name?: string }) => unknown;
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
    } else if (msg.type === "get-ai-provider-key") {
      reply = { ok: true, apiKey: aiKeys[String(msg.providerId || "")] ?? "" };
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
    } else if (msg.type === "get-asr-provider-key") {
      reply = { ok: true, apiKey: asrKeys[String(msg.providerId || "")] ?? "" };
    } else if (msg.type === "asr-providers-save") {
      const incoming = Array.isArray(msg.providers) ? (msg.providers as Array<Record<string, unknown>>) : [];
      asrProviders = incoming.map((p) => {
        const key = String(p.apiKey || "").trim();
        if (key) asrKeys[String(p.id)] = key;
        const { apiKey: _k, ...rest } = p;
        return { ...rest, hasSavedKey: Boolean(asrKeys[String(p.id)]) };
      });
      reply = { ok: true, providers: asrProviders };
    } else if (msg.type === "ensure-offscreen") {
      reply = { ok: true, ensured: true };
    } else if (msg.type === "resolve-search-provider") {
      reply = { ok: true, chain: [{ provider: { id: "tavily", access: "keyless" } }] };
    } else if (msg.type === "provider-http") {
      const url = String(msg.url || "");
      if (/\/models(?:$|\?)/.test(url)) {
        const models = initial.fetchedModels ?? [];
        reply = {
          ok: true,
          status: 200,
          body: JSON.stringify({ data: models.map((id) => ({ id })) })
        };
      } else if (initial.aiProbeResult && !initial.aiProbeResult.ok) {
        reply = initial.aiProbeResult.error
          ? { ok: false, error: initial.aiProbeResult.error }
          : {
              ok: true,
              status: initial.aiProbeResult.status ?? 401,
              body: initial.aiProbeResult.body ?? JSON.stringify({ error: { message: "Invalid API Key" } })
            };
      } else if (/\/responses(?:$|\?)/.test(url)) {
        reply = {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: "resp_probe",
            status: "completed",
            output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "pong" }] }]
          })
        };
      } else if (/\/messages(?:$|\?)/.test(url)) {
        reply = {
          ok: true,
          status: 200,
          body: JSON.stringify({
            id: "msg_probe",
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: "pong" }]
          })
        };
      } else {
        reply = {
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [{ message: { role: "assistant", content: "pong" } }],
            candidates: [{ content: { parts: [{ text: "pong" }] } }]
          })
        };
      }
    }

    if (typeof cb === "function") {
      cb(reply);
      return;
    }
    return Promise.resolve(reply);
  });

  runtime.connect = vi.fn(() => {
    const messageListeners: Array<(msg: unknown) => void> = [];
    const disconnectListeners: Array<() => void> = [];
    queueMicrotask(() => {
      for (const listener of messageListeners) listener({ __offscreenAck: true });
    });
    return {
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => {
          messageListeners.push(fn);
        }
      },
      onDisconnect: {
        addListener: (fn: () => void) => {
          disconnectListeners.push(fn);
        }
      },
      postMessage: (msg: Record<string, unknown>) => {
        if (msg.action === ASR_PROBE_ACTION) {
          asrProbeTasks.push((msg.task as Record<string, unknown>) || {});
          const probeRes = initial.asrProbeResult ?? { ok: true };
          queueMicrotask(() => {
            const payload = probeRes.ok
              ? { type: ASR_MSG_PROBE_RESULT, ok: true }
              : { type: ASR_MSG_PROBE_RESULT, ok: false, error: probeRes.error || "转写探测失败" };
            for (const listener of messageListeners) listener(payload);
          });
        }
      },
      disconnect: vi.fn()
    };
  });

  const containsFn = vi.fn(async (query: { origins?: string[] }) => {
    const origins = query?.origins ?? [];
    if (typeof initial.hostPermissionContains === "function") {
      return initial.hostPermissionContains(origins);
    }
    return initial.hostPermissionContains ?? true;
  });

  const requestFn = vi.fn(async (query: { origins?: string[] }) => {
    const origins = query?.origins ?? [];
    if (typeof initial.hostPermissionRequest === "function") {
      return initial.hostPermissionRequest(origins);
    }
    return initial.hostPermissionRequest ?? true;
  });

  (globalThis.chrome as unknown as { permissions: unknown }).permissions = {
    request: requestFn,
    contains: containsFn
  };

  return {
    getSettings: () => settings,
    getAiProviders: () => aiProviders,
    getAiKeys: () => aiKeys,
    getAsrProviders: () => asrProviders,
    getAsrKeys: () => asrKeys,
    sentMessages,
    asrProbeTasks,
    containsFn,
    requestFn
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
  it("设置返回前可切换密钥可见性，首次填充保留已经编辑的平台和地址", async () => {
    installOnboardingRuntimeMock();
    const pending = mountOnboardingPage(document);
    const preset = document.querySelector<HTMLSelectElement>("#aiPresetSelect")!;
    const baseUrl = document.querySelector<HTMLInputElement>("#aiBaseUrlInput")!;
    const key = document.querySelector<HTMLInputElement>("#aiApiKeyInput")!;
    preset.value = "custom";
    preset.dispatchEvent(new Event("change", { bubbles: true }));
    baseUrl.value = "https://example.test/v1";
    baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("aiApiKeyToggle")!.click();
    const visible = key.type;
    const ctrl = await pending;
    ctrl.dispose();
    expect(visible).toBe("text");
    expect(preset.value).toBe("custom");
    expect(baseUrl.value).toBe("https://example.test/v1");
  });

  it("连续编辑地址只检查最后一个域名，同域变更路径不再检查", async () => {
    const store = installOnboardingRuntimeMock({ hostPermissionContains: false });
    const ctrl = await mountOnboardingPage(document);
    const baseUrl = document.querySelector<HTMLInputElement>("#aiBaseUrlInput")!;
    const hint = document.getElementById("aiPermissionHint")!;
    store.containsFn.mockClear();
    vi.useFakeTimers();
    try {
      baseUrl.value = "https://first.test/";
      baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
      baseUrl.value = "https://second.test/v1";
      baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
      expect(store.containsFn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(hint.textContent).toContain("second.test");
      baseUrl.value = "https://second.test/v2";
      baseUrl.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(store.containsFn).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.dispose();
      vi.useRealTimers();
    }
  });

  it("默认双卡均为免费平台且免费平台置顶，覆盖 YouTube 文案与各平台获取链接", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    const aiPresetIds = Array.from(aiPreset.options).map((option) => option.value);
    expect(aiPresetIds.slice(0, 3)).toEqual([
      "modelscope",
      "sensenova",
      "amd"
    ]);
    expect(aiPresetIds).not.toContain("intern");
    expect(aiPreset.value).toBe("modelscope");
    expect((document.getElementById("aiProtocolSelect") as HTMLSelectElement).value).toBe("openai");
    expect((document.getElementById("aiBaseUrlInput") as HTMLInputElement).value).toBe(
      "https://api-inference.modelscope.cn/v1"
    );
    expect((document.getElementById("aiModelInput") as HTMLInputElement).value).toBe(
      "deepseek-ai/DeepSeek-V4.1-Flash-1214"
    );
    expect((document.getElementById("aiAdvancedDetails") as HTMLDetailsElement).open).toBe(false);
    expect(asrPreset.value).toBe(BAILIAN_ASR_PRESET_ID);
    expect((document.getElementById("asrBaseUrlInput") as HTMLInputElement).value).toBe(BAILIAN_ASR_BASE_URL);
    expect((document.getElementById("asrModelInput") as HTMLInputElement).value).toBe("paraformer-v2");
    expect((document.getElementById("asrAdvancedDetails") as HTMLDetailsElement).hidden).toBe(false);
    expect(document.getElementById("aiFetchModelsBtn")).toBeNull();
    expect(document.getElementById("aiTestBtn")).toBeNull();
    expect(document.getElementById("asrTestBtn")).toBeNull();
    expect(ONBOARDING_HTML).not.toContain("硅基流动");
    expect(ONBOARDING_HTML).not.toContain("siliconflow");

    const modelscopeOptionText = Array.from(aiPreset.options).find((o) => o.value === "modelscope")?.textContent;
    expect(modelscopeOptionText).toContain("免费");
    expect(modelscopeOptionText).toContain("推荐");

    const bailianOptionText = Array.from(asrPreset.options).find((o) => o.value === BAILIAN_ASR_PRESET_ID)?.textContent;
    expect(bailianOptionText).toContain("推荐");
    expect(bailianOptionText).toContain("国内直连");
    expect(bailianOptionText).toContain("每月 10h 免费");

    const groqOptionText = Array.from(asrPreset.options).find((o) => o.value === GROQ_ASR_PRESET_ID)?.textContent;
    expect(groqOptionText).toContain("需国外网络");
    expect(groqOptionText).toContain("每日 8h 免费");

    const tencentOptionText = Array.from(asrPreset.options).find((o) => o.value === TENCENT_ASR_PRESET_ID)?.textContent;
    expect(tencentOptionText).toContain("国内直连");
    expect(tencentOptionText).toContain("每月 10h 免费");

    const openrouterOptionText = Array.from(asrPreset.options).find(
      (o) => o.value === OPENROUTER_ASR_PRESET_ID
    )?.textContent;
    expect(openrouterOptionText).toContain("需国外网络");
    expect(openrouterOptionText).toContain("免费模型");

    const siliconflowOptionText = Array.from(asrPreset.options).find(
      (o) => o.value === SILICONFLOW_ASR_PRESET_ID
    )?.textContent;
    expect(siliconflowOptionText).toContain("按量计费");
    expect(siliconflowOptionText).not.toContain("免费");

    expect(document.getElementById("onboardingHeroTitle")?.textContent).toContain("YouTube");
    expect(document.getElementById("onboardingTryTitle")?.textContent).toContain("YouTube");
    expect((document.getElementById("tryYoutubeBtn") as HTMLAnchorElement).getAttribute("href")).toBe(
      "https://www.youtube.com/"
    );

    const aiCredLink = document.getElementById("aiCredentialLink") as HTMLAnchorElement;
    for (const preset of PRESETS) {
      aiPreset.value = preset.id;
      aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
      const expected = AI_PRESET_CREDENTIAL_META[preset.id];
      if (expected) {
        expect(aiCredLink.hidden, `${preset.id} 应展示获取链接`).toBe(false);
        expect(aiCredLink.getAttribute("href")).toBe(expected.href);
      } else {
        expect(aiCredLink.hidden, `${preset.id} 不应展示获取链接`).toBe(true);
      }
      expect((document.getElementById("aiAdvancedDetails") as HTMLDetailsElement).open).toBe(preset.id === "custom");
    }

    const asrKeyLabel = document.getElementById("asrApiKeyLabel") as HTMLLabelElement;
    const asrKeyInput = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    const asrCredLink = document.getElementById("asrCredentialLink") as HTMLAnchorElement;
    const asrAdvanced = document.getElementById("asrAdvancedDetails") as HTMLDetailsElement;

    expect(asrKeyLabel.textContent).toBe("阿里云百炼 API Key");
    expect(asrCredLink.hidden).toBe(false);
    expect(asrCredLink.getAttribute("href")).toBe(BAILIAN_API_KEY_URL);
    expect(asrAdvanced.hidden).toBe(false);
    expect(asrAdvanced.open).toBe(false);

    asrPreset.value = GROQ_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyLabel.textContent).toBe("Groq API Key");
    expect(asrCredLink.hidden).toBe(false);
    expect(asrCredLink.getAttribute("href")).toBe(GROQ_API_KEY_URL);

    asrPreset.value = OPENROUTER_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyLabel.textContent).toBe("OpenRouter API Key");
    expect(asrKeyInput.placeholder).toBe("sk-or-v1-...");
    expect(asrCredLink.hidden).toBe(false);
    expect(asrCredLink.getAttribute("href")).toBe(OPENROUTER_API_KEY_URL);
    expect((document.getElementById("asrModelInput") as HTMLInputElement).value).toBe("fish-audio/transcribe-2-pro:free");

    asrPreset.value = SILICONFLOW_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyLabel.textContent).toBe("硅基流动 API Key");
    expect(asrCredLink.hidden).toBe(false);
    expect(asrCredLink.getAttribute("href")).toBe("https://cloud.siliconflow.cn/me/account/ak");
    expect(asrAdvanced.hidden).toBe(false);
    expect(asrAdvanced.open).toBe(false);

    asrPreset.value = "local-whisper";
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyLabel.textContent).toBe("API Key（可选）");
    expect(asrKeyInput.placeholder).toContain("本地服务可留空");
    expect(asrCredLink.hidden).toBe(true);
    expect(asrAdvanced.open).toBe(true);

    asrPreset.value = MAGPIE_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyInput.closest<HTMLElement>(".field-group")!.hidden).toBe(true);
    expect(asrCredLink.hidden).toBe(true);
    expect(asrAdvanced.hidden).toBe(true);
    expect((document.getElementById("asrBaseUrlInput") as HTMLInputElement).value).toBe(MAGPIE_ASR_BASE_URL);
    expect((document.getElementById("asrModelInput") as HTMLInputElement).value).toBe(MAGPIE_ASR_MODEL_ID);
    const magpieHint = document.getElementById("asrLinkedHint") as HTMLElement;
    expect(magpieHint.hidden).toBe(false);
    expect(magpieHint.textContent).toContain("未配置 AI 平台 Magpie");
    expect(magpieHint.textContent).toContain(MAGPIE_ASR_BASE_URL);

    asrPreset.value = "custom";
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(document.getElementById("asrLinkedHint")!.hidden).toBe(true);
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrKeyLabel.textContent).toBe("转写服务 API Key");
    expect(asrKeyInput.placeholder).toBe("填写 API Key");
    expect(asrCredLink.hidden).toBe(true);
    expect(asrAdvanced.open).toBe(true);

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

  it("选用 Magpie ASR 时复用 AI 平台 Magpie 的网关地址与 Key 状态，不再要求重复填写", async () => {
    installOnboardingRuntimeMock({
      aiProviders: [
        {
          id: "p_magpie",
          presetId: "magpie",
          name: "Magpie",
          baseUrl: "http://127.0.0.1:4100/v1",
          models: ["group/chat"],
          protocol: "openai",
          requiresKey: false,
          enabled: true
        }
      ],
      aiKeys: { p_magpie: "gateway-key" }
    });
    const ctrl = await mountOnboardingPage(document);

    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    asrPreset.value = MAGPIE_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));

    const hint = document.getElementById("asrLinkedHint") as HTMLElement;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain("http://127.0.0.1:4100/v1");
    expect(hint.textContent).toContain("已保存 Key");
    const apiKeyInput = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    expect(apiKeyInput.closest<HTMLElement>(".field-group")!.hidden).toBe(true);
    expect((document.getElementById("asrAdvancedDetails") as HTMLDetailsElement).hidden).toBe(true);

    ctrl.dispose();
  });

  it("验证并保存闭环：AI 与 ASR 探测通过后落盘；探测失败时露出跳过验证直接保存逃生舱", async () => {
    const store = installOnboardingRuntimeMock({
      aiProbeResult: { ok: false, status: 401, body: JSON.stringify({ error: { message: "bad key" } }) }
    });
    const ctrl = await mountOnboardingPage(document);

    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const aiForm = document.getElementById("onboardingAiForm") as HTMLFormElement;
    const aiSaveDirectBtn = document.getElementById("aiSaveDirectBtn") as HTMLButtonElement;

    aiKey.value = "ms-modelscope-invalid";
    aiForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(aiSaveDirectBtn.hidden).toBe(false);
    });
    expect(document.getElementById("aiStatus")?.textContent).toContain("检查 API Key");
    expect(document.getElementById("aiStatus")?.textContent).not.toContain("bad key");
    expect(store.getAiProviders()).toHaveLength(0);
    expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("false");

    aiSaveDirectBtn.click();
    await waitForFast(() => {
      expect(store.getAiProviders()).toHaveLength(1);
      expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("true");
    });
    expect(document.getElementById("aiReadyBadge")?.textContent).toBe("已就绪 · ModelScope（免费）");
    expect(store.getAiProviders()[0].presetId).toBe("modelscope");
    expect(store.getAiKeys()[String(store.getAiProviders()[0].id)]).toBe("ms-modelscope-invalid");

    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    asrPreset.value = "siliconflow-sensevoice";
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));

    const asrKey = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    const asrForm = document.getElementById("onboardingAsrForm") as HTMLFormElement;
    asrKey.value = "sk-sf-valid-456";
    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getAsrProviders()).toHaveLength(1);
      expect(document.getElementById("asrReadyBadge")?.getAttribute("data-ready")).toBe("true");
    });
    expect(store.asrProbeTasks).toHaveLength(1);
    expect(store.getAsrProviders()[0].model).toBe("XingChenAGI/XingChenASR-V3.2");
    expect(store.getAsrKeys()[String(store.getAsrProviders()[0].id)]).toBe("sk-sf-valid-456");

    ctrl.dispose();
  });

  it("点开模型下拉时自动拉取实时模型（无单独按钮），未填 Key 时不申请域名权限", async () => {
    const fetchedModels = Array.from({ length: 12 }, (_, i) =>
      i === 0 ? "deepseek-flash" : `deepseek-model-${i + 1}`
    );
    const store = installOnboardingRuntimeMock({ fetchedModels });
    const ctrl = await mountOnboardingPage(document);

    const toggle = document.getElementById("aiModelDropdownToggle") as HTMLButtonElement;
    const dropdown = document.getElementById("aiModelDropdown") as HTMLElement;
    const modelInput = document.getElementById("aiModelInput") as HTMLInputElement;
    const apiKeyInput = document.getElementById("aiApiKeyInput") as HTMLInputElement;

    toggle.click();
    expect(dropdown.hidden).toBe(false);
    expect(store.requestFn).not.toHaveBeenCalled();
    expect(dropdown.querySelectorAll(".model-picker-option").length).toBeGreaterThanOrEqual(2);
    toggle.click();
    expect(dropdown.hidden).toBe(true);

    apiKeyInput.value = "sk-ds-valid";
    apiKeyInput.dispatchEvent(new Event("input", { bubbles: true }));
    toggle.click();

    await waitForFast(() => {
      const searchInput = dropdown.querySelector<HTMLInputElement>(".model-picker-search-input");
      expect(searchInput).not.toBeNull();
    });
    expect(store.requestFn).toHaveBeenCalled();

    const searchInput = dropdown.querySelector<HTMLInputElement>(".model-picker-search-input")!;
    searchInput.value = "model-9";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    const matched = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-picker-option")).filter(
      (el) => !el.hidden
    );
    expect(matched.map((el) => el.dataset.model)).toEqual(["deepseek-model-9"]);

    matched[0].click();
    expect(modelInput.value).toBe("deepseek-model-9");
    expect(dropdown.hidden).toBe(true);

    ctrl.dispose();
  });

  it("远端没有模型时保留推荐项、手填值和中性提示", async () => {
    installOnboardingRuntimeMock({ fetchedModels: [] });
    const ctrl = await mountOnboardingPage(document);
    const input = document.querySelector<HTMLInputElement>("#aiModelInput")!;
    const key = document.querySelector<HTMLInputElement>("#aiApiKeyInput")!;
    key.value = "test-key";
    key.dispatchEvent(new Event("input", { bubbles: true }));
    input.value = "chosen-model";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("aiModelDropdownToggle")!.click();
    const status = document.getElementById("aiStatus")!;
    await waitForFast(() => expect(status.textContent).toContain("手动填写"));
    expect(status.dataset.error).toBe("false");
    expect(input.value).toBe("chosen-model");
    expect(document.querySelector("#aiModelDropdown .model-picker-option")).not.toBeNull();
    ctrl.dispose();
  });

  it("ASR 转写模型下拉支持推荐列表选择并在填写 Key 后自动拉取可选转写模型", async () => {
    const store = installOnboardingRuntimeMock({
      fetchedModels: [
        "XingChenAGI/XingChenASR-V3.2",
        "XingChenAGI/XingChenASR-Diarize-V3.0",
        "FunAudioLLM/SenseVoiceSmall"
      ]
    });
    const ctrl = await mountOnboardingPage(document);

    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    asrPreset.value = "siliconflow-sensevoice";
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));

    const toggle = document.getElementById("asrModelDropdownToggle") as HTMLButtonElement;
    const dropdown = document.getElementById("asrModelDropdown") as HTMLElement;
    const modelInput = document.getElementById("asrModelInput") as HTMLInputElement;
    const apiKeyInput = document.getElementById("asrApiKeyInput") as HTMLInputElement;

    expect(toggle.querySelector("svg")?.outerHTML).toBe(READING_CHEVRON_DOWN_ICON);

    toggle.click();
    expect(dropdown.hidden).toBe(false);
    expect(store.requestFn).not.toHaveBeenCalled();
    expect(dropdown.querySelectorAll(".model-picker-option").length).toBeGreaterThanOrEqual(3);
    toggle.click();
    expect(dropdown.hidden).toBe(true);

    apiKeyInput.value = "sk-sf-models-test";
    apiKeyInput.dispatchEvent(new Event("input", { bubbles: true }));
    toggle.click();

    await waitForFast(() => {
      const options = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-picker-option")).map(
        (el) => el.dataset.model
      );
      expect(options).toEqual([
        "XingChenAGI/XingChenASR-V3.2",
        "XingChenAGI/XingChenASR-Diarize-V3.0",
        "FunAudioLLM/SenseVoiceSmall"
      ]);
    });
    expect(store.requestFn).toHaveBeenCalled();
    expect(
      store.sentMessages.some(
        (m) => m.type === "provider-http" && String(m.url || "").includes("/models?sub_type=speech-to-text")
      )
    ).toBe(true);

    const secondOption = dropdown.querySelector<HTMLElement>(
      '.model-picker-option[data-model="XingChenAGI/XingChenASR-Diarize-V3.0"]'
    )!;
    secondOption.click();
    expect(modelInput.value).toBe("XingChenAGI/XingChenASR-Diarize-V3.0");
    expect(dropdown.hidden).toBe(true);

    ctrl.dispose();
  });

  it("Key 串填软提醒支持一键切平台并保留已填 Key，Base URL 误带路径后缀支持一键裁剪", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const aiKeyWarning = document.getElementById("aiApiKeyWarning") as HTMLElement;

    aiPreset.value = "deepseek";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));

    aiKey.value = "ms-user-token-999";
    aiKey.dispatchEvent(new Event("input", { bubbles: true }));
    expect(aiKeyWarning.hidden).toBe(false);
    expect(aiKeyWarning.textContent).toContain("ModelScope");

    const switchBtn = aiKeyWarning.querySelector<HTMLButtonElement>("button")!;
    switchBtn.click();
    expect(aiPreset.value).toBe("modelscope");
    expect(aiKey.value).toBe("ms-user-token-999");
    expect(aiKeyWarning.hidden).toBe(true);

    const aiBaseUrl = document.getElementById("aiBaseUrlInput") as HTMLInputElement;
    const aiBaseUrlHint = document.getElementById("aiBaseUrlHint") as HTMLElement;
    aiBaseUrl.value = "https://api.example.com/v1/chat/completions";
    aiBaseUrl.dispatchEvent(new Event("input", { bubbles: true }));
    expect(aiBaseUrlHint.hidden).toBe(false);

    aiBaseUrlHint.querySelector<HTMLButtonElement>("button")!.click();
    expect(aiBaseUrl.value).toBe("https://api.example.com/v1");
    expect(aiBaseUrlHint.hidden).toBe(true);

    ctrl.dispose();
  });

  it("DeepSeek 快捷按钮在上方已填 Key 时联动保存 AI 配置并启用转写；未填 Key 时聚焦输入框报错", async () => {
    const store = installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    aiPreset.value = "deepseek";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));

    const shortcut = document.getElementById("aiDeepSeekAsrShortcut") as HTMLElement;
    const btn = document.getElementById("aiDeepSeekAsrBtn") as HTMLButtonElement;
    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    expect(shortcut.hidden).toBe(false);

    btn.click();
    expect(aiKey.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("aiStatus")?.getAttribute("data-error")).toBe("true");
    expect(store.getAsrProviders()).toHaveLength(0);

    aiKey.value = "sk-ds-combo-key";
    aiKey.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();

    await waitForFast(() => {
      expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("true");
      expect(document.getElementById("asrReadyBadge")?.getAttribute("data-ready")).toBe("true");
      expect(btn.disabled).toBe(true);
    });
    expect(store.getAiProviders()).toHaveLength(1);
    expect(store.getAiKeys()[String(store.getAiProviders()[0].id)]).toBe("sk-ds-combo-key");
    expect(store.getAsrProviders()).toHaveLength(1);
    expect(store.getAsrProviders()[0].presetId).toBe("deepseek-asr");

    ctrl.dispose();
  });

  it("未预授权域名展示前置权限提示，拒绝授权后展示就地重新请求权限恢复入口", async () => {
    let allowRequest = false;
    const store = installOnboardingRuntimeMock({
      hostPermissionContains: (origins) => origins.some((o) => o.includes("deepseek.com")),
      hostPermissionRequest: () => allowRequest
    });
    const ctrl = await mountOnboardingPage(document);

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    const permHint = document.getElementById("aiPermissionHint") as HTMLElement;
    const retryBtn = document.getElementById("aiRetryPermissionBtn") as HTMLButtonElement;

    aiPreset.value = "openrouter";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => {
      expect(permHint.hidden).toBe(false);
      expect(permHint.textContent).toContain("openrouter.ai");
    });

    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    aiKey.value = "sk-or-test-123";
    (document.getElementById("onboardingAiForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await waitForFast(() => {
      expect(retryBtn.hidden).toBe(false);
    });
    expect(store.getAiProviders()).toHaveLength(0);

    allowRequest = true;
    retryBtn.click();
    await waitForFast(() => {
      expect(store.getAiProviders()).toHaveLength(1);
      expect(retryBtn.hidden).toBe(true);
    });

    ctrl.dispose();
  });

  it("存在未保存 Key 草稿时拦截离开与实测跳转链接", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    aiKey.value = "sk-unsaved-draft";

    const beforeUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const tryBtn = document.getElementById("tryBilibiliBtn") as HTMLAnchorElement;
    const clickEvt = new MouseEvent("click", { cancelable: true, bubbles: true });
    tryBtn.dispatchEvent(clickEvt);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(clickEvt.defaultPrevented).toBe(true);

    confirmSpy.mockRestore();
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

  it("表单校验未通过时不提前触发域名权限申请", async () => {
    const store = installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    (document.getElementById("onboardingAiForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );
    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    asrPreset.value = "siliconflow-sensevoice";
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    (document.getElementById("onboardingAsrForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    expect(store.requestFn).not.toHaveBeenCalled();
    expect(document.getElementById("aiApiKeyInput")?.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("asrApiKeyInput")?.getAttribute("aria-invalid")).toBe("true");

    ctrl.dispose();
  });

  it("同一预设和地址新增 Responses 时保留缺省协议的 Chat Completions 配置和密钥", async () => {
    const store = installOnboardingRuntimeMock({
      aiProviders: [{
        id: "chat",
        presetId: "openai",
        name: "Chat",
        baseUrl: "https://api.openai.com/v1",
        models: ["chat-model"]
      }],
      aiKeys: { chat: "chat-key" }
    });
    const ctrl = await mountOnboardingPage(document);
    const protocol = document.querySelector<HTMLSelectElement>("#aiProtocolSelect")!;
    const key = document.querySelector<HTMLInputElement>("#aiApiKeyInput")!;
    const form = document.querySelector<HTMLFormElement>("#onboardingAiForm")!;
    expect(protocol.value).toBe("openai");
    protocol.value = "openai-responses";
    protocol.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector<HTMLInputElement>("#aiModelInput")!.value = "responses-model";
    form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(key.getAttribute("aria-invalid")).toBe("true");

    key.value = "responses-key";
    key.dispatchEvent(new Event("input", { bubbles: true }));
    form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    await waitForFast(() => expect(store.getSettings().defaultAiModel).toBe("responses-model"));
    expect(store.sentMessages).toContainEqual(expect.objectContaining({
      type: "provider-http", url: "https://api.openai.com/v1/responses"
    }));
    expect(store.getAiProviders()).toMatchObject([
      { id: "chat", models: ["chat-model"] },
      { presetId: "openai", protocol: "openai-responses", models: ["responses-model"] }
    ]);
    expect(store.getAiKeys()).toEqual({
      chat: "chat-key",
      [String(store.getSettings().defaultModel)]: "responses-key"
    });
    ctrl.dispose();
  });

  it("引导页切换 OpenCode Go 协议时保留已保存的自定义地址", async () => {
    installOnboardingRuntimeMock({
      aiProviders: [{
        id: "go",
        presetId: "opencodego",
        protocol: "openai",
        baseUrl: "https://proxy.example.com/v1",
        models: ["custom-model"]
      }]
    });
    const ctrl = await mountOnboardingPage(document);
    const protocol = document.querySelector<HTMLSelectElement>("#aiProtocolSelect")!;
    protocol.value = "openai-responses";
    protocol.dispatchEvent(new Event("change", { bubbles: true }));
    expect(document.querySelector<HTMLInputElement>("#aiBaseUrlInput")!.value).toBe("https://proxy.example.com/v1");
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

  it("平台预设 / 接口协议 / 转写平台接入 custom-select，下拉箭头统一为 14px chevron", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    expect(document.querySelector("#aiModelDropdownToggle svg")?.outerHTML).toBe(READING_CHEVRON_DOWN_ICON);

    for (const selectId of ["aiPresetSelect", "aiProtocolSelect", "asrPresetSelect"]) {
      const select = document.getElementById(selectId) as HTMLSelectElement;
      const wrapper = select.closest(".custom-select-wrapper");
      expect(wrapper, `${selectId} 应接入 custom-select-wrapper`).not.toBeNull();
      expect(select.style.display).toBe("none");
      expect(wrapper?.querySelector(".custom-select-arrow svg")?.outerHTML).toBe(READING_CHEVRON_DOWN_ICON);
    }

    const onboardingCss = readFileSync(join(process.cwd(), "apps", "extension", "src", "entry", "styles", "onboarding.css"), "utf8");
    const shellCss = readFileSync(
      join(process.cwd(), "packages", "reader", "src", "styles", "reader-settings-shell.css"),
      "utf8"
    );
    expect(onboardingCss).not.toMatch(/linear-gradient\(45deg,/);
    expect(shellCss).not.toMatch(/linear-gradient\(45deg,/);

    ctrl.dispose();
  });

  it("ModelScope / 阿里云百炼 / Groq / DeepSeek 按所选平台显示申请教程入口并彻底移除硅基流动教程 Tab", async () => {
    installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    expect(KEY_GUIDE_PROVIDERS.map((provider) => provider.id)).toEqual([
      "modelscope",
      "bailian",
      "groq",
      "deepseek"
    ]);
    expect(resolveKeyGuideId(SILICONFLOW_ASR_PRESET_ID)).toBeNull();
    expect(resolveKeyGuideId("siliconflow")).toBeNull();
    expect(resolveKeyGuideId(BAILIAN_ASR_PRESET_ID)).toBe("bailian");
    expect(resolveKeyGuideId(GROQ_ASR_PRESET_ID)).toBe("groq");

    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    const aiGuideBtn = document.getElementById("aiKeyGuideBtn") as HTMLButtonElement;
    const asrGuideBtn = document.getElementById("asrKeyGuideBtn") as HTMLButtonElement;
    const dialog = document.getElementById("keyGuideDialog") as HTMLDialogElement;
    const closeBtn = document.getElementById("keyGuideCloseBtn") as HTMLButtonElement;

    expect(aiGuideBtn.hidden).toBe(false);
    expect(asrGuideBtn.hidden).toBe(false);
    expect(dialog.querySelector('.key-guide-tab[data-guide-provider="siliconflow"]')).toBeNull();

    aiPreset.value = "openrouter";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(aiGuideBtn.hidden).toBe(true);

    aiPreset.value = "modelscope";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(aiGuideBtn.hidden).toBe(false);

    aiGuideBtn.click();
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(
      dialog.querySelector('.key-guide-tab[data-guide-provider="modelscope"]')?.getAttribute("aria-selected")
    ).toBe("true");
    expect(dialog.querySelectorAll(".key-guide-img")).toHaveLength(2);
    expect(dialog.querySelectorAll(".key-guide-overlay")).toHaveLength(2);

    const deepseekTab = dialog.querySelector<HTMLButtonElement>('.key-guide-tab[data-guide-provider="deepseek"]')!;
    deepseekTab.click();
    expect(deepseekTab.getAttribute("aria-selected")).toBe("true");
    expect(dialog.querySelector<HTMLAnchorElement>(".key-guide-open-link")?.href).toBe(
      "https://platform.deepseek.com/api_keys"
    );

    closeBtn.click();
    expect(dialog.hasAttribute("open")).toBe(false);

    asrGuideBtn.click();
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(
      dialog.querySelector('.key-guide-tab[data-guide-provider="bailian"]')?.getAttribute("aria-selected")
    ).toBe("true");
    expect(dialog.querySelectorAll(".key-guide-img")).toHaveLength(2);
    expect(dialog.querySelectorAll(".key-guide-overlay")).toHaveLength(2);
    expect(dialog.querySelector<HTMLAnchorElement>(".key-guide-open-link")?.href).toBe(BAILIAN_API_KEY_URL);
    expect(dialog.querySelector<HTMLAnchorElement>(".key-guide-step-link")?.href).toBe(BAILIAN_FREE_QUOTA_URL);
    expect(dialog.querySelector("#keyGuideBody")?.textContent).toContain("华北2（北京）");
    expect(dialog.querySelector("#keyGuideBody")?.textContent).toContain("免费额度用完即停");
    closeBtn.click();

    asrPreset.value = GROQ_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrGuideBtn.hidden).toBe(false);
    asrGuideBtn.click();
    expect(
      dialog.querySelector('.key-guide-tab[data-guide-provider="groq"]')?.getAttribute("aria-selected")
    ).toBe("true");
    expect(dialog.querySelectorAll(".key-guide-img")).toHaveLength(0);
    expect(dialog.querySelector<HTMLAnchorElement>(".key-guide-open-link")?.href).toBe(GROQ_API_KEY_URL);
    expect(dialog.querySelector("#keyGuideBody")?.textContent).toContain("国外网络");
    expect(dialog.querySelector("#keyGuideBody")?.textContent).toContain("每日 8 小时");
    closeBtn.click();

    asrPreset.value = SILICONFLOW_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrGuideBtn.hidden).toBe(true);

    ctrl.dispose();
  });

  it("引导页保存百炼一次性申请 API 与临时 OSS 域名权限，选腾讯云时支持 SecretId + SecretKey 双凭据编码保存", async () => {
    const store = installOnboardingRuntimeMock();
    const ctrl = await mountOnboardingPage(document);

    const asrPreset = document.getElementById("asrPresetSelect") as HTMLSelectElement;
    const asrKey = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    const asrSecretIdGroup = document.getElementById("asrSecretIdGroup") as HTMLElement;
    const asrSecretIdInput = document.getElementById("asrSecretIdInput") as HTMLInputElement;
    const asrAppIdGroup = document.getElementById("asrAppIdGroup");
    const asrAppIdInput = document.getElementById("asrAppIdInput");
    const asrForm = document.getElementById("onboardingAsrForm") as HTMLFormElement;

    expect(asrPreset.value).toBe(BAILIAN_ASR_PRESET_ID);
    expect(asrSecretIdGroup.hidden).toBe(true);
    expect(asrAppIdGroup?.hidden).toBe(true);

    asrKey.value = "sk-bailian-test-key";
    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getAsrProviders()).toHaveLength(1);
    });
    expect(store.requestFn).toHaveBeenCalled();
    const firstOriginsCall = store.requestFn.mock.calls[0]?.[0]?.origins ?? [];
    expect(firstOriginsCall).toContain("https://dashscope.aliyuncs.com/*");
    for (const extraOrigin of BAILIAN_EXTRA_PERMISSION_ORIGINS) {
      expect(firstOriginsCall).toContain(extraOrigin);
    }
    expect(store.asrProbeTasks[0]).toMatchObject({
      presetId: BAILIAN_ASR_PRESET_ID,
      type: "dashscope-paraformer",
      model: "paraformer-v2"
    });

    asrPreset.value = TENCENT_ASR_PRESET_ID;
    asrPreset.dispatchEvent(new Event("change", { bubbles: true }));
    expect(asrSecretIdGroup.hidden).toBe(false);
    expect(asrAppIdGroup?.hidden).toBe(false);

    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(asrSecretIdInput.getAttribute("aria-invalid")).toBe("true");
    expect(asrKey.getAttribute("aria-invalid")).toBe("true");
    expect(asrAppIdInput?.getAttribute("aria-invalid")).toBeNull();

    asrSecretIdInput.value = "AKID-onboarding-1";
    asrKey.value = "SK-onboarding-2";
    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    await waitForFast(() => {
      expect(store.getAsrProviders().some((p) => p.presetId === TENCENT_ASR_PRESET_ID)).toBe(true);
    });
    const tencentSaved = store.getAsrProviders().find((p) => p.presetId === TENCENT_ASR_PRESET_ID);
    expect(tencentSaved?.model).toBe("auto");
    expect(store.getAsrKeys()[String(tencentSaved?.id)]).toBe(
      JSON.stringify({ secretId: "AKID-onboarding-1", secretKey: "SK-onboarding-2" })
    );
    const tencentOriginsCall = store.requestFn.mock.calls.at(-1)?.[0]?.origins ?? [];
    expect(tencentOriginsCall).toContain("https://asr.tencentcloudapi.com/*");
    expect(tencentOriginsCall).toContain("https://asr.cloud.tencent.com/*");

    if (asrAppIdInput instanceof HTMLInputElement) {
      asrSecretIdInput.value = "AKID-onboarding-1";
      asrKey.value = "SK-onboarding-2";
      asrAppIdInput.value = " 1250000009 ";
      asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
      await waitForFast(() => {
        expect(store.getAsrKeys()[String(tencentSaved?.id)]).toBe(
          JSON.stringify({ secretId: "AKID-onboarding-1", secretKey: "SK-onboarding-2", appId: "1250000009" })
        );
      });
    }

    ctrl.dispose();
  });

  it("onboarding.html 首屏加载 theme-init.js 且 mountOnboardingPage 同步 data-theme 与 data-palette", async () => {
    const errorMessage =
      "onboarding.html must load theme-init.js and sync readerTheme/readerPalette to documentElement (matching permission-grant.html).";
    expect(ONBOARDING_HTML, errorMessage).toMatch(/<script\s+src="\.\/entry\/theme-init\.js"\s*><\/script>/);

    installOnboardingRuntimeMock({
      settings: {
        readerTheme: "dark",
        readerThemeUserSet: true,
        readerPalette: "editorial"
      }
    });
    const darkCtrl = await mountOnboardingPage(document);
    expect(document.documentElement.getAttribute("data-biliscript-onboarding"), errorMessage).toBe("1");
    expect(document.documentElement.getAttribute("data-theme"), errorMessage).toBe("dark");
    expect(document.documentElement.getAttribute("data-palette"), errorMessage).toBe("editorial");
    darkCtrl.dispose();

    loadOnboardingDom();
    installOnboardingRuntimeMock({
      settings: {
        readerTheme: "light",
        readerThemeUserSet: true,
        readerPalette: "flyme"
      }
    });
    const lightCtrl = await mountOnboardingPage(document);
    expect(document.documentElement.getAttribute("data-theme"), errorMessage).toBe("light");
    expect(document.documentElement.getAttribute("data-palette"), errorMessage).toBe("flyme");
    lightCtrl.dispose();
  });

  it("顶栏蓝雾/刊物切换器同步 aria-pressed、data-palette 并持久化 readerPalette", async () => {
    const store = installOnboardingRuntimeMock({
      settings: {
        readerTheme: "light",
        readerThemeUserSet: true,
        readerPalette: "flyme"
      }
    });
    const ctrl = await mountOnboardingPage(document);

    const flymeBtn = document.querySelector<HTMLButtonElement>('[data-palette-option="flyme"]')!;
    const editorialBtn = document.querySelector<HTMLButtonElement>('[data-palette-option="editorial"]')!;
    expect(flymeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(editorialBtn.getAttribute("aria-pressed")).toBe("false");

    editorialBtn.click();
    expect(document.documentElement.getAttribute("data-palette")).toBe("editorial");
    expect(flymeBtn.getAttribute("aria-pressed")).toBe("false");
    expect(editorialBtn.getAttribute("aria-pressed")).toBe("true");
    expect(store.getSettings().readerPalette).toBe("editorial");

    flymeBtn.click();
    expect(document.documentElement.getAttribute("data-palette")).toBe("flyme");
    expect(flymeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(editorialBtn.getAttribute("aria-pressed")).toBe("false");
    expect(store.getSettings().readerPalette).toBe("flyme");

    ctrl.dispose();
  });

  it("无字幕自动语音转写策略默认按需自动（on-demand），支持三档选择与旧布尔值无损迁移", async () => {
    const rawSelect = document.getElementById("asrAutoFallbackSelect") as HTMLSelectElement;
    expect(rawSelect.value).toBe("on-demand");
    expect(Array.from(rawSelect.options).map((o) => o.value)).toEqual(["always", "on-demand", "manual"]);
    const asrSubtitle = document.querySelector("#onboardingAsrForm .card-subtitle")?.textContent ?? "";
    expect(asrSubtitle).toContain("按需自动转写");

    const store = installOnboardingRuntimeMock({ settings: { asrAutoFallback: undefined } });
    const ctrl = await mountOnboardingPage(document);
    const select = document.getElementById("asrAutoFallbackSelect") as HTMLSelectElement;
    expect(select.value).toBe("on-demand");

    const asrKey = document.getElementById("asrApiKeyInput") as HTMLInputElement;
    const asrForm = document.getElementById("onboardingAsrForm") as HTMLFormElement;
    asrKey.value = "sk-bailian-default-on-demand";
    asrForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    await waitForFast(() => {
      expect(store.getAsrProviders()).toHaveLength(1);
    });
    expect(store.getSettings().asrAutoFallback).toBe("on-demand");
    expect(select.value).toBe("on-demand");

    select.value = "manual";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForFast(() => {
      expect(store.getSettings().asrAutoFallback).toBe("manual");
    });
    ctrl.dispose();

    loadOnboardingDom();
    const deepseekStore = installOnboardingRuntimeMock({ settings: { asrAutoFallback: undefined } });
    const deepseekCtrl = await mountOnboardingPage(document);
    const aiPreset = document.getElementById("aiPresetSelect") as HTMLSelectElement;
    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const dsBtn = document.getElementById("aiDeepSeekAsrBtn") as HTMLButtonElement;
    aiPreset.value = "deepseek";
    aiPreset.dispatchEvent(new Event("change", { bubbles: true }));
    aiKey.value = "sk-ds-default-on-demand";
    aiKey.dispatchEvent(new Event("input", { bubbles: true }));
    dsBtn.click();
    await waitForFast(() => {
      expect(deepseekStore.getAsrProviders()).toHaveLength(1);
    });
    expect(deepseekStore.getSettings().asrAutoFallback).toBe("on-demand");
    deepseekCtrl.dispose();

    loadOnboardingDom();
    const legacyTrueStore = installOnboardingRuntimeMock({ settings: { asrAutoFallback: true } });
    const legacyTrueCtrl = await mountOnboardingPage(document);
    const legacyTrueSelect = document.getElementById("asrAutoFallbackSelect") as HTMLSelectElement;
    expect(legacyTrueSelect.value).toBe("always");
    (document.getElementById("asrApiKeyInput") as HTMLInputElement).value = "sk-bailian-legacy-on";
    (document.getElementById("onboardingAsrForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );
    await waitForFast(() => {
      expect(legacyTrueStore.getAsrProviders()).toHaveLength(1);
    });
    expect(legacyTrueStore.getSettings().asrAutoFallback).toBe("always");
    legacyTrueCtrl.dispose();

    loadOnboardingDom();
    const legacyFalseStore = installOnboardingRuntimeMock({ settings: { asrAutoFallback: false } });
    const legacyFalseCtrl = await mountOnboardingPage(document);
    const legacyFalseSelect = document.getElementById("asrAutoFallbackSelect") as HTMLSelectElement;
    expect(legacyFalseSelect.value).toBe("on-demand");
    legacyFalseCtrl.dispose();
  });

  it("区分真禁用态与异步校验繁忙态：在途提交带 aria-busy，已选用快捷按钮真禁用不带 aria-busy", async () => {
    const gate: { resolve: ((granted: boolean) => void) | null } = { resolve: null };
    const store = installOnboardingRuntimeMock({
      hostPermissionContains: false,
      hostPermissionRequest: () => {
        if (gate.resolve) return true;
        return new Promise<boolean>((resolve) => {
          gate.resolve = resolve;
        }) as unknown as boolean;
      }
    });
    const ctrl = await mountOnboardingPage(document);
    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    const aiSaveBtn = document.getElementById("aiSaveBtn") as HTMLButtonElement;
    const aiForm = document.getElementById("onboardingAiForm") as HTMLFormElement;

    aiKey.value = "ms-busy-check-key";
    aiForm.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    expect(aiSaveBtn.disabled).toBe(true);
    expect(aiSaveBtn.getAttribute("aria-busy")).toBe("true");

    await waitForFast(() => {
      expect(gate.resolve).not.toBeNull();
    });
    gate.resolve?.(true);
    await waitForFast(() => {
      expect(aiSaveBtn.disabled).toBe(false);
    });
    expect(aiSaveBtn.hasAttribute("aria-busy")).toBe(false);
    expect(store.getAiProviders()).toHaveLength(1);
    ctrl.dispose();

    loadOnboardingDom();
    installOnboardingRuntimeMock({
      settings: { activeAsrProviderId: "asr_ds" },
      aiProviders: [
        {
          id: "p_ds",
          presetId: "deepseek",
          name: "DeepSeek",
          baseUrl: "https://api.deepseek.com/v1",
          models: ["deepseek-chat"],
          protocol: "openai",
          requiresKey: true,
          enabled: true
        }
      ],
      aiKeys: { p_ds: "sk-ds-ready" },
      asrProviders: [
        {
          id: "asr_ds",
          presetId: "deepseek",
          name: "DeepSeek",
          type: "deepseek-asr",
          baseUrl: "https://api.deepseek.com",
          model: "",
          supportsTimestamps: false
        }
      ]
    });
    const activeCtrl = await mountOnboardingPage(document);
    const dsBtn = document.getElementById("aiDeepSeekAsrBtn") as HTMLButtonElement;
    expect(dsBtn.disabled).toBe(true);
    expect(dsBtn.hasAttribute("aria-busy")).toBe(false);
    activeCtrl.dispose();
  });

  it("主顶栏与 API Key 教程弹窗按滚动状态驱动无框渐隐幕布，切 Tab、关闭与销毁时可靠复位并解绑", async () => {
    installOnboardingRuntimeMock();
    const originalScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    let currentScrollY = 0;
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => currentScrollY
    });

    const ctrl = await mountOnboardingPage(document);
    try {
      const topbar = document.querySelector<HTMLElement>(".onboarding-topbar")!;
      expect(topbar.hasAttribute("data-biliscript-scrolled")).toBe(false);

      currentScrollY = 48;
      window.dispatchEvent(new Event("scroll"));
      expect(topbar.getAttribute("data-biliscript-scrolled")).toBe("1");

      currentScrollY = 0;
      window.dispatchEvent(new Event("scroll"));
      expect(topbar.hasAttribute("data-biliscript-scrolled")).toBe(false);

      const aiGuideBtn = document.getElementById("aiKeyGuideBtn") as HTMLButtonElement;
      const dialog = document.getElementById("keyGuideDialog") as HTMLDialogElement;
      const keyGuideTop = dialog.querySelector<HTMLElement>(".key-guide-top")!;
      const keyGuideBody = dialog.querySelector<HTMLElement>("#keyGuideBody")!;
      const closeBtn = dialog.querySelector<HTMLButtonElement>("#keyGuideCloseBtn")!;

      aiGuideBtn.click();
      expect(keyGuideTop.hasAttribute("data-biliscript-scrolled")).toBe(false);

      keyGuideBody.scrollTop = 36;
      keyGuideBody.dispatchEvent(new Event("scroll"));
      expect(keyGuideTop.getAttribute("data-biliscript-scrolled")).toBe("1");

      const deepseekTab = dialog.querySelector<HTMLButtonElement>('.key-guide-tab[data-guide-provider="deepseek"]')!;
      deepseekTab.click();
      expect(keyGuideBody.scrollTop).toBe(0);
      expect(keyGuideTop.hasAttribute("data-biliscript-scrolled")).toBe(false);

      keyGuideBody.scrollTop = 44;
      keyGuideBody.dispatchEvent(new Event("scroll"));
      expect(keyGuideTop.getAttribute("data-biliscript-scrolled")).toBe("1");

      closeBtn.click();
      expect(keyGuideTop.hasAttribute("data-biliscript-scrolled")).toBe(false);

      currentScrollY = 32;
      window.dispatchEvent(new Event("scroll"));
      expect(topbar.getAttribute("data-biliscript-scrolled")).toBe("1");

      ctrl.dispose();
      expect(topbar.hasAttribute("data-biliscript-scrolled")).toBe(false);

      currentScrollY = 64;
      window.dispatchEvent(new Event("scroll"));
      expect(topbar.hasAttribute("data-biliscript-scrolled")).toBe(false);

      keyGuideBody.scrollTop = 52;
      keyGuideBody.dispatchEvent(new Event("scroll"));
      expect(keyGuideTop.hasAttribute("data-biliscript-scrolled")).toBe(false);
    } finally {
      ctrl.dispose();
      if (originalScrollY) {
        Object.defineProperty(window, "scrollY", originalScrollY);
      } else {
        delete (window as { scrollY?: number }).scrollY;
      }
    }

    const onboardingCss = readFileSync(
      join(process.cwd(), "apps", "extension", "src", "entry", "styles", "onboarding.css"),
      "utf8"
    );
    const topbarBlock = onboardingCss.match(/\.onboarding-topbar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(topbarBlock).toContain("background: transparent;");
    expect(topbarBlock).not.toMatch(/backdrop-filter/i);
    expect(onboardingCss).not.toMatch(/:root\[data-biliscript-onboarding="1"\]\[data-palette="editorial"\]\s+\.onboarding-topbar\s*\{/);

    const topbarScrimBlock = onboardingCss.match(/\.onboarding-topbar::before\s*\{[^}]*\}/)?.[0] ?? "";
    expect(topbarScrimBlock).toContain("calc(-1 * var(--biliscript-subpage-nav-fade, 20px))");
    expect(topbarScrimBlock).toContain("--biliscript-subpage-nav-scrim-bg");
    expect(topbarScrimBlock).toContain("color-mix(in srgb,");
    expect(topbarScrimBlock).not.toMatch(/backdrop-filter/i);

    const iconBtnBlock = onboardingCss.match(/\.onboarding-icon-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(iconBtnBlock).toContain("border-radius: var(--biliscript-radius-circle);");
    expect(iconBtnBlock).toContain("corner-shape: round;");
    expect(iconBtnBlock).toContain("box-shadow: var(--biliscript-subpage-nav-btn-shadow, none);");

    const keyGuideDialogBlock = onboardingCss.match(/\.key-guide-dialog\s*\{[^}]*\}/)?.[0] ?? "";
    expect(keyGuideDialogBlock).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-popover-bg");
    const keyGuideHeaderBlock = onboardingCss.match(/\.key-guide-header\s*\{[^}]*\}/)?.[0] ?? "";
    expect(keyGuideHeaderBlock).toContain("grid-template-columns: 36px minmax(0, 1fr) 36px;");
    const keyGuideTabsBlock = onboardingCss.match(/\.key-guide-tabs\s*\{[^}]*\}/)?.[0] ?? "";
    expect(keyGuideTabsBlock).toContain("border-bottom: none;");
    const keyGuideBodyBlock = onboardingCss.match(/\.key-guide-body\s*\{[^}]*\}/)?.[0] ?? "";
    expect(keyGuideBodyBlock).toContain("scroll-padding-top:");
    expect(onboardingCss).toContain("scroll-padding-top: var(--biliscript-subpage-nav-scroll-pad, 80px);");
  });

  it("单一主强调色按钮收束：未配置 AI 仅 AI 保存为主按钮，AI 就绪后仅底部前往实测升格为主按钮", async () => {
    installOnboardingRuntimeMock({
      aiProbeResult: { ok: true }
    });
    const ctrl = await mountOnboardingPage(document);
    const aiSaveBtn = document.getElementById("aiSaveBtn") as HTMLButtonElement;
    const asrSaveBtn = document.getElementById("asrSaveBtn") as HTMLButtonElement;
    const tryBilibiliBtn = document.getElementById("tryBilibiliBtn") as HTMLAnchorElement;
    const primaryCount = () => document.querySelectorAll(".btn-primary").length;

    expect(primaryCount()).toBe(1);
    expect(aiSaveBtn.classList.contains("btn-primary")).toBe(true);
    expect(asrSaveBtn.classList.contains("btn-secondary")).toBe(true);
    expect(tryBilibiliBtn.classList.contains("btn-secondary")).toBe(true);

    const aiKey = document.getElementById("aiApiKeyInput") as HTMLInputElement;
    aiKey.value = "ms-valid-key";
    (document.getElementById("onboardingAiForm") as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await waitForFast(() => {
      expect(document.getElementById("aiReadyBadge")?.getAttribute("data-ready")).toBe("true");
    });

    expect(primaryCount()).toBe(1);
    expect(aiSaveBtn.classList.contains("btn-secondary")).toBe(true);
    expect(asrSaveBtn.classList.contains("btn-secondary")).toBe(true);
    expect(tryBilibiliBtn.classList.contains("btn-primary")).toBe(true);

    ctrl.dispose();
  });
});
