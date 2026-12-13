import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";

vi.mock("../../apps/extension/src/ai/provider-test.js", () => ({
  testAiProviderConnection: vi.fn(async () => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({
  testAsrConnection: vi.fn(async () => ({ ok: true }))
}));

vi.mock("../../apps/extension/src/asr/provider-models.js", () => ({
  listAsrModels: vi.fn(async () => ({ ok: false, error: "not used" }))
}));

vi.mock("../../apps/extension/src/subtitle/lazy.js", () => ({
  ensureSummarizeChain: vi.fn(async () => ({ refreshClip: vi.fn() }))
}));

type SentMessage = { type: string } & Record<string, unknown>;
type MessageResponder = (message: SentMessage) => unknown;

const ASR_PROVIDER = {
  id: "asr-1",
  presetId: "siliconflow-sensevoice",
  name: "硅基流动",
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "FunAudioLLM/SenseVoiceSmall",
  supportsTimestamps: true,
  enabled: true,
  hasSavedKey: true
};

const MISSING_KEY_PROVIDER = { ...ASR_PROVIDER, hasSavedKey: false };

function chromeStub(): { runtime: { sendMessage: Mock } } {
  return chrome as unknown as { runtime: { sendMessage: Mock } };
}

interface PanelHarness {
  panel: typeof import("../../apps/extension/src/ui/settings-panel.js");
  leaf: typeof import("../../apps/extension/src/reader/setup-resume.js");
  core: typeof import("../../packages/reader/src/core/state.js");
  host: HTMLElement;
  sent: SentMessage[];
  refresh: Mock;
}

async function mountPanel(overrides: Record<string, MessageResponder> = {}): Promise<PanelHarness> {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <div id="biliscript-reading-settings-host"></div>
      </section>
    </div>`;
  const sent = installSettingsPanelBus<SentMessage>({
    "asr-providers-save": () => ({ ok: true, providers: [] }),
    "request-provider-origins": () => ({ ok: true }),
    ...overrides
  }).sent;
  const [panel, leaf, state, readerBus] = await Promise.all([
    import("../../apps/extension/src/ui/settings-panel.js"),
    import("../../apps/extension/src/reader/setup-resume.js"),
    import("../../packages/reader/src/core/state.js"),
    import("../../apps/extension/src/reader/reader-bus.js")
  ]);
  const refresh = vi.fn(async () => undefined);
  readerBus.subscribeSubtitleRefresh(refresh as unknown as () => Promise<unknown>);
  panel.renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host") as HTMLElement;
  await vi.waitFor(() => {
    expect(sent.some((message) => message.type === "asr-providers-list")).toBe(true);
  });
  return { panel, leaf, core: state, host, sent, refresh };
}

function fireClick(node: Element | null): void {
  node?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function setFieldValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  setLocationUrl(READER_MODE_URL);
});

afterEach(async () => {
  const { closeProviderEditor } = await import("../../apps/extension/src/ui/provider-editor.js");
  closeProviderEditor(true);
});

describe("resolveAsrSetupPlan：配置类 ASR 阻塞的三态解析", () => {
  it("自动转写关闭时优先给启用路径（与运行时 asr-disabled 判定同序）", async () => {
    const { resolveAsrSetupPlan } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupPlan({
        asrAutoFallback: false,
        activeAsrProviderId: "",
        providers: [ASR_PROVIDER]
      })
    ).toEqual({ kind: "disabled", providerId: "" });
  });

  it("无 ASR 记录 → 新增编辑器（开关开启、列表为空）", async () => {
    const { resolveAsrSetupPlan } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupPlan({ asrAutoFallback: true, activeAsrProviderId: "", providers: [] })
    ).toEqual({ kind: "no-provider", providerId: "" });
  });

  it("激活记录缺 Key → 编辑该精确记录", async () => {
    const { resolveAsrSetupPlan } = await import("../../apps/extension/src/asr/asr-setup.js");
    const other = { ...ASR_PROVIDER, id: "asr-2", hasSavedKey: true };
    expect(
      resolveAsrSetupPlan({
        asrAutoFallback: true,
        activeAsrProviderId: "missing-id",
        providers: [MISSING_KEY_PROVIDER, other]
      })
    ).toEqual({ kind: "missing-key", providerId: "asr-1" });
  });

  it("记录与 Key 都在（域名未授权 / 模型不可用 / Key 失效）→ 编辑激活记录", async () => {
    const { resolveAsrSetupPlan } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupPlan({
        asrAutoFallback: true,
        activeAsrProviderId: "asr-1",
        providers: [ASR_PROVIDER]
      })
    ).toEqual({ kind: "provider-config", providerId: "asr-1" });
  });
});

describe("resolveAsrSetupState：缺平台/缺 Key 优先引导配平台，就绪且非全部自动时返回 disabled", () => {
  it("按需/手动策略 + 无 ASR 平台 → kind 直接为 no-provider（旧布尔 false 迁移为 on-demand）", async () => {
    const { resolveAsrSetupState } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupState({
        asrAutoFallback: false,
        activeAsrProviderId: "",
        providers: []
      })
    ).toEqual({
      kind: "no-provider",
      providerId: "",
      asrAutoFallback: "on-demand",
      providerStatus: "no-provider",
      targetProviderId: "",
      needsProviderSetup: true
    });
  });

  it("手动策略 + 激活平台缺 Key → kind 直接为 missing-key 且带 providerId", async () => {
    const { resolveAsrSetupState } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupState({
        asrAutoFallback: "manual",
        activeAsrProviderId: "asr-1",
        providers: [MISSING_KEY_PROVIDER]
      })
    ).toEqual({
      kind: "missing-key",
      providerId: "asr-1",
      asrAutoFallback: "manual",
      providerStatus: "missing-key",
      targetProviderId: "asr-1",
      needsProviderSetup: true
    });
  });

  it("按需或手动策略 + 平台与 Key 均就绪 → kind 为 disabled、needsProviderSetup=false", async () => {
    const { resolveAsrSetupState } = await import("../../apps/extension/src/asr/asr-setup.js");
    expect(
      resolveAsrSetupState({
        asrAutoFallback: "on-demand",
        activeAsrProviderId: "asr-1",
        providers: [ASR_PROVIDER]
      })
    ).toEqual({
      kind: "disabled",
      providerId: "",
      asrAutoFallback: "on-demand",
      providerStatus: "provider-config",
      targetProviderId: "asr-1",
      needsProviderSetup: false
    });
  });
});

describe("openReaderAsrSetup：未配置 → 直接打开 ASR 编辑器", () => {
  it("无记录时打开新增编辑器，并记录一次性续跑意图", async () => {
    const { panel, leaf } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [] })
    });
    await panel.openReaderAsrSetup();
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".provider-editor-title")?.textContent).toBe("添加语音转写平台");
    expect(document.activeElement).not.toBe(
      dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey")
    );
    expect(leaf.peekAsrSetupResumeToken()).toMatchObject({ kind: "no-provider" });
  });
});

describe("openReaderAsrSetup：缺 Key → 编辑精确记录并聚焦 Key", () => {
  it("编辑激活记录、聚焦 Key；保存成功后消费意图并重新进入抓取链", async () => {
    const { panel, leaf, core, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [MISSING_KEY_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: true, activeAsrProviderId: "asr-1" } })
    });
    await panel.openReaderAsrSetup();
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".provider-editor-title")?.textContent).toBe("编辑语音转写平台");
    const keyInput = dialog!.querySelector<HTMLInputElement>(".provider-editor-apikey");
    expect(document.activeElement).toBe(keyInput);
    expect(core.state.reader.readingSettingsExpanded).toBe(true);
    expect(refresh).not.toHaveBeenCalled();

    setFieldValue(keyInput!, "sk-test");
    fireClick(dialog!.querySelector(".provider-editor-save"));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(leaf.peekAsrSetupResumeToken()).toBeNull();
    expect(core.state.reader.readingSettingsExpanded).toBe(false);
  });

  it("取消编辑（会话结束）作废未消费的意图，不续跑", async () => {
    const { panel, leaf, core, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [MISSING_KEY_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: true, activeAsrProviderId: "asr-1" } })
    });
    await panel.openReaderAsrSetup();
    expect(leaf.peekAsrSetupResumeToken()).not.toBeNull();
    fireClick(document.querySelector(".provider-editor-mask"));
    await vi.waitFor(() => {
      expect(document.querySelector(".provider-editor-dialog")).toBeNull();
    });
    expect(leaf.peekAsrSetupResumeToken()).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(core.state.reader.readingSettingsExpanded).toBe(true);
  });
});

describe("openReaderAsrSetup：非全部自动 → 策略选择器定位路径", () => {
  it("不弹编辑器，定位到策略选择器；切换为「全部自动」并落盘成功后回到原任务续跑", async () => {
    const { panel, leaf, core, host, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [ASR_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: "manual", activeAsrProviderId: "asr-1" } })
    });
    await panel.openReaderAsrSetup();
    expect(document.querySelector(".provider-editor-dialog")).toBeNull();
    const select = host.querySelector<HTMLSelectElement>("#asrAutoFallback");
    expect(select).not.toBeNull();
    const trigger = select!.parentElement?.querySelector<HTMLButtonElement>(".custom-select-trigger");
    expect(document.activeElement).toBe(trigger ?? select);
    expect(leaf.peekAsrSetupResumeToken()).toMatchObject({ kind: "disabled" });

    select!.value = "always";
    select!.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(leaf.peekAsrSetupResumeToken()).toBeNull();
    expect(core.state.reader.readingSettingsExpanded).toBe(false);
  });

  it("策略落盘失败不续跑、保留意图与设置抽屉", async () => {
    const { panel, leaf, core, host, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [ASR_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings: { asrAutoFallback: "manual", activeAsrProviderId: "asr-1" } }),
      "save-settings": () => ({ ok: false, error: "写入失败" })
    });
    await panel.openReaderAsrSetup();
    const select = host.querySelector<HTMLSelectElement>("#asrAutoFallback")!;
    select.value = "always";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(core.state.reader.readingSettingsExpanded).toBe(true);
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(leaf.peekAsrSetupResumeToken()).not.toBeNull();
  });

  it("非全部自动 + 无 ASR 平台：直接进入新增 ASR 编辑器，保存后不强制切到全部自动并按手动转写续跑", async () => {
    let settings = { asrAutoFallback: "manual", activeAsrProviderId: "" };
    let providers: Array<Record<string, unknown>> = [];
    const savedSettingsPayloads: Array<Record<string, unknown>> = [];
    const { panel, leaf, core, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers }),
      "asr-providers-save": (msg) => {
        providers = Array.isArray(msg.providers) ? msg.providers : [];
        return { ok: true, providers };
      },
      "get-settings": () => ({ ok: true, settings }),
      "save-settings": (msg) => {
        const patch = (msg.settings as Record<string, unknown>) || {};
        savedSettingsPayloads.push(patch);
        settings = { ...settings, ...patch } as typeof settings;
        return { ok: true };
      }
    });

    await panel.openReaderAsrSetup();
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    expect(dialog).not.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(core.state.reader.readingSettingsExpanded).toBe(true);
    expect(leaf.peekAsrSetupResumeToken()).toMatchObject({ kind: "no-provider", manualAsr: true });
    expect(dialog.querySelector(".provider-editor-title")?.textContent).toBe("添加语音转写平台");
    expect(dialog.querySelector(".provider-editor-save")?.textContent).toBe("保存并继续");
    expect(dialog.querySelector<HTMLElement>(".provider-editor-context-banner")?.textContent).toBe(
      "保存可用语音转写平台后将自动返回继续"
    );

    setFieldValue(dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!, "sk-asr-new");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(refresh).toHaveBeenCalledWith({ manualAsr: true });
    expect(settings.asrAutoFallback).toBe("manual");
    expect(savedSettingsPayloads.some((patch) => patch.asrAutoFallback === "always")).toBe(false);
    expect(leaf.peekAsrSetupResumeToken()).toBeNull();
    expect(core.state.reader.readingSettingsExpanded).toBe(false);
  });

  it("非全部自动 + 激活平台缺 Key：直接进入编辑 ASR 并聚焦 Key，保存后不强制切到全部自动并按手动转写续跑", async () => {
    let settings = { asrAutoFallback: "manual", activeAsrProviderId: "asr-1" };
    const savedSettingsPayloads: Array<Record<string, unknown>> = [];
    const { panel, leaf, core, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [MISSING_KEY_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings }),
      "save-settings": (msg) => {
        const patch = (msg.settings as Record<string, unknown>) || {};
        savedSettingsPayloads.push(patch);
        settings = { ...settings, ...patch } as typeof settings;
        return { ok: true };
      }
    });

    await panel.openReaderAsrSetup();
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    expect(dialog).not.toBeNull();
    expect(leaf.peekAsrSetupResumeToken()).toMatchObject({ kind: "missing-key", manualAsr: true });
    expect(dialog.querySelector(".provider-editor-title")?.textContent).toBe("编辑语音转写平台");
    const keyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
    expect(document.activeElement).toBe(keyInput);
    expect(dialog.querySelector<HTMLElement>(".provider-editor-context-banner")?.textContent).toBe(
      "请补充语音转写 API Key 后保存继续"
    );

    setFieldValue(keyInput, "sk-asr-fixed");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(refresh).toHaveBeenCalledWith({ manualAsr: true });
    expect(settings.asrAutoFallback).toBe("manual");
    expect(savedSettingsPayloads.some((patch) => patch.asrAutoFallback === "always")).toBe(false);
    expect(core.state.reader.readingSettingsExpanded).toBe(false);
  });

  it("非全部自动 + 已有平台但因 asr-auth 鉴权失败：直接打开编辑框聚焦 Key，保存后按手动转写续跑且不切换策略", async () => {
    let settings = { asrAutoFallback: "manual", activeAsrProviderId: "asr-1" };
    const { panel, leaf, core, refresh } = await mountPanel({
      "asr-providers-list": () => ({ ok: true, providers: [ASR_PROVIDER] }),
      "get-settings": () => ({ ok: true, settings }),
      "save-settings": (msg) => {
        settings = { ...settings, ...(msg.settings as Record<string, unknown>) } as typeof settings;
        return { ok: true };
      }
    });
    core.clipState.setNoSubtitleReason("asr-auth");

    await panel.openReaderAsrSetup();
    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog")!;
    expect(dialog).not.toBeNull();
    expect(leaf.peekAsrSetupResumeToken()).toMatchObject({ kind: "provider-config", manualAsr: true });
    const keyInput = dialog.querySelector<HTMLInputElement>(".provider-editor-apikey")!;
    expect(document.activeElement).toBe(keyInput);

    setFieldValue(keyInput, "sk-asr-renewed");
    fireClick(dialog.querySelector(".provider-editor-save"));
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
    expect(refresh).toHaveBeenCalledWith({ manualAsr: true });
    expect(settings.asrAutoFallback).toBe("manual");
    expect(core.state.reader.readingSettingsExpanded).toBe(false);
  });
});

describe("字幕空态：配置类 ASR 补救投影为实际设置动作", () => {
  async function renderEmptySubtitleList(
    reason: "asr-disabled" | "asr-empty"
  ): Promise<PanelHarness> {
    document.body.innerHTML = "";
    const sent = installSettingsPanelBus<SentMessage>({
      "asr-providers-save": () => ({ ok: true, providers: [] }),
      "request-provider-origins": () => ({ ok: true }),
      "asr-providers-list": () => ({ ok: true, providers: [] })
    }).sent;
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.ensureUiReady({ forceRecreate: true });
    const [panel, leaf, core, readerBus, reader] = await Promise.all([
      import("../../apps/extension/src/ui/settings-panel.js"),
      import("../../apps/extension/src/reader/setup-resume.js"),
      import("../../packages/reader/src/core/state.js"),
      import("../../apps/extension/src/reader/reader-bus.js"),
      import("../../apps/extension/src/reader/index.js")
    ]);
    const refresh = vi.fn(async () => undefined);
    readerBus.subscribeSubtitleRefresh(refresh as unknown as () => Promise<unknown>);
    core.clipState.setBvid("BV1test000000");
    core.clipState.setSubtitleFetchState("empty");
    core.clipState.setNoSubtitleReason(reason);
    reader.renderReadingView();
    return {
      panel,
      leaf,
      core,
      host: document.getElementById("biliscript-reading-settings-host") as HTMLElement,
      sent,
      refresh
    };
  }

  it("配置类 empty → 渲染「前往设置」，点击直达 ASR 设置入口", async () => {
    await renderEmptySubtitleList("asr-disabled");
    const button = document.querySelector<HTMLElement>('[data-subtitle-action="asr-setup"]');
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe("前往设置");
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(document.querySelector(".provider-editor-dialog")).not.toBeNull();
    });
    expect(document.querySelector(".provider-editor-title")?.textContent).toBe("添加语音转写平台");
  });

  it("非配置类 empty（无人声）→ 不挂设置动作，空态文案照旧", async () => {
    await renderEmptySubtitleList("asr-empty");
    expect(document.querySelector('[data-subtitle-action="asr-setup"]')).toBeNull();
    expect(document.querySelector(".biliscript-reading-empty")?.textContent).toContain("未识别到语音内容");
  });
});

describe("对话拦截「前往设置」：带 ASR 目标经壳命令直达设置", () => {
  it("open-settings + target=asr → 直接进 ASR 编辑器（无记录 → 新增）", async () => {
    document.body.innerHTML = "";
    installSettingsPanelBus<SentMessage>({
      "asr-providers-save": () => ({ ok: true, providers: [] }),
      "request-provider-origins": () => ({ ok: true }),
      "asr-providers-list": () => ({ ok: true, providers: [] })
    });
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.ensureUiReady({ forceRecreate: true });
    const readerBus = await import("../../apps/extension/src/reader/reader-bus.js");
    readerBus.requestUiCommand("open-settings", { target: "asr" });
    await vi.waitFor(() => {
      expect(document.querySelector(".provider-editor-dialog")).not.toBeNull();
    });
    expect(document.querySelector(".provider-editor-title")?.textContent).toBe("添加语音转写平台");
  });
});

describe("resumeAsrSubtitleFetchAfterSetup：一次性、换视频失效、在飞去重", () => {
  it("重复续跑只起一轮抓取（意图一次性消费）", async () => {
    const { panel, leaf, refresh } = await mountPanel();
    leaf.setAsrSetupResumeToken({ videoKey: leaf.currentPageVideoKey(), kind: "missing-key" });
    expect(panel.resumeAsrSubtitleFetchAfterSetup()).toBe(true);
    expect(panel.resumeAsrSubtitleFetchAfterSetup()).toBe(false);
    await vi.waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it("视频身份快照不一致（换视频 / 换分 P）时不续跑", async () => {
    const { panel, leaf, refresh } = await mountPanel();
    leaf.setAsrSetupResumeToken({ videoKey: "BV1other00000|1", kind: "missing-key" });
    expect(panel.resumeAsrSubtitleFetchAfterSetup()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(leaf.peekAsrSetupResumeToken()).toBeNull();
  });

  it("同一视频已有抓取在飞时不另起一轮（在飞去重）", async () => {
    const { panel, leaf, core, refresh } = await mountPanel();
    core.clipState.setBvid("BV1test000000");
    core.clipState.setPageIndex(1);
    core.clipState.setSubtitleFetchState("loading");
    leaf.setAsrSetupResumeToken({ videoKey: leaf.currentPageVideoKey(), kind: "missing-key" });
    expect(panel.resumeAsrSubtitleFetchAfterSetup()).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });
});
