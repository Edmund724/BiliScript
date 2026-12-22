// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { installSettingsPanelBus, type BusMessage, type BusResponder } from "../helpers/settings-panel-bus.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { openSettingsSection, renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";

const TENCENT = {
  id: "asr_tx",
  presetId: "tencent-asr",
  name: "腾讯云实时语音识别",
  type: "tencent-asr",
  baseUrl: "https://asr.tencentcloudapi.com",
  model: "auto",
  streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
  streamingModel: "16k_zh",
  streamingLanguage: "zh",
  streamingProtocol: "tencent-realtime",
  supportsTimestamps: true,
  enabled: true,
  hasSavedKey: true,
  tencentAppId: "1250000000"
};

const BAILIAN = {
  id: "asr_bl",
  presetId: "dashscope-paraformer",
  name: "阿里云百炼",
  type: "dashscope-paraformer",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "paraformer-v2",
  streamingUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
  streamingModel: "paraformer-realtime-v2",
  streamingLanguage: "zh",
  streamingProtocol: "bailian-realtime",
  supportsTimestamps: true,
  enabled: true,
  hasSavedKey: true
};

const CUSTOM_STREAMING = {
  id: "asr_cs",
  presetId: "custom-streaming",
  name: "自建端点",
  type: "custom-streaming",
  baseUrl: "",
  model: "",
  streamingUrl: "wss://asr.example.com/realtime",
  streamingModel: "gpt-4o-transcribe",
  streamingLanguage: "zh",
  streamingProtocol: "openai-realtime",
  supportsTimestamps: true,
  enabled: true,
  hasSavedKey: false
};

const GROQ = {
  id: "asr_groq",
  presetId: "groq-whisper",
  name: "Groq Whisper",
  type: "groq-whisper",
  baseUrl: "https://api.groq.com/openai/v1",
  model: "whisper-large-v3",
  supportsTimestamps: false,
  enabled: true,
  hasSavedKey: true
};

async function mountPanel(overrides: Record<string, BusResponder> = {}) {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <div id="biliscript-reading-settings-host"></div>
      </section>
    </div>`;
  const bus = installSettingsPanelBus<BusMessage>({
    "asr-providers-list": () => ({ ok: true, providers: [TENCENT, BAILIAN, CUSTOM_STREAMING, GROQ] }),
    ...overrides
  });
  await renderReaderSettingsPanel();
  await openSettingsSection("asr");
  const host = document.getElementById("biliscript-reading-settings-host")!;
  const select = host.querySelector<HTMLSelectElement>("#liveCaptionPlatform")!;
  const hint = host.querySelector<HTMLElement>("#liveCaptionPlatformHint")!;
  await waitForFast(() => expect(select.querySelectorAll("option").length).toBeGreaterThan(1));
  return { host, select, hint, sent: bus.sent };
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function liveCaptionSaves(sent: BusMessage[]): BusMessage[] {
  return sent.filter((message) => {
    if (message.type !== "save-settings") return false;
    const settings = message.settings;
    return Boolean(
      settings &&
        typeof settings === "object" &&
        "liveCaptionPlatformId" in settings
    );
  });
}

beforeEach(() => {
  resetSettingsPanelState();
});

describe("直播字幕平台设置", () => {
  it("仅列出本地与流式平台，默认本地提示不上传音频", async () => {
    const { select, hint } = await mountPanel();
    const values = Array.from(select.querySelectorAll<HTMLOptionElement>("option")).map((o) => o.value);
    expect(values).toEqual(["local-sensevoice", "asr_tx", "asr_bl", "asr_cs"]);
    const labels = Array.from(select.querySelectorAll<HTMLOptionElement>("option")).map((o) => o.textContent);
    expect(labels).toEqual([
      "本地 SenseVoice（本机离线）",
      "腾讯云实时语音识别（云端流式）",
      "阿里云百炼（云端流式）",
      "自建端点（自定义流式）"
    ]);
    expect(select.value).toBe("local-sensevoice");
    expect(hint.textContent).toBe("音频仅在本机离线识别，不上传；首次使用需下载模型。");
  });

  it("选择腾讯云端平台需确认计费与额度，确认后申请流式域名权限并保存", async () => {
    const { select, hint, sent } = await mountPanel();
    choose(select, "asr_tx");
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).not.toBeNull());
    expect(document.querySelector(".confirm-dialog-title")?.textContent).toBe("确认使用云端直播字幕");
    const message = document.querySelector(".confirm-dialog-message")?.textContent ?? "";
    expect(message).toContain("腾讯云实时语音识别");
    expect(message).toContain("每月 5 小时免费额度");
    expect(message).toContain("超出按量计费");

    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm")!.click();
    await waitForFast(() => {
      expect(liveCaptionSaves(sent)).toHaveLength(1);
    });
    const originRequest = sent.find((message) => message.type === "request-provider-origins")!;
    expect(originRequest.baseUrls).toContain("https://asr.tencentcloudapi.com");
    expect(originRequest.baseUrls).toContain("https://asr.cloud.tencent.com/*");
    expect(originRequest.baseUrls).toContain("wss://asr.cloud.tencent.com/*");
    expect(liveCaptionSaves(sent)[0]).toEqual({
      type: "save-settings",
      settings: {
        liveCaptionPlatformId: "asr_tx",
        liveCaptionCloudConfirmedProviderId: "asr_tx"
      }
    });
    expect(select.value).toBe("asr_tx");
    expect(hint.textContent).toContain("每月 5 小时免费额度");
  });

  it("取消计费确认时回滚选择且不保存、不申请权限", async () => {
    const { select, sent } = await mountPanel();
    choose(select, "asr_bl");
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await waitForFast(() => expect(document.querySelector(".confirm-dialog")).toBeNull());
    expect(select.value).toBe("local-sensevoice");
    expect(sent.some((message) => message.type === "request-provider-origins")).toBe(false);
    expect(liveCaptionSaves(sent)).toHaveLength(0);
  });

  it("自定义流式端点不弹计费确认，直接申请端点权限并保存", async () => {
    const { select, hint, sent } = await mountPanel();
    choose(select, "asr_cs");
    await waitForFast(() => expect(liveCaptionSaves(sent)).toHaveLength(1));
    expect(document.querySelector(".confirm-dialog")).toBeNull();
    const originRequest = sent.find((message) => message.type === "request-provider-origins")!;
    expect(originRequest.baseUrls).toEqual([
      "https://asr.example.com/*",
      "wss://asr.example.com/*"
    ]);
    expect(liveCaptionSaves(sent)[0]).toEqual({
      type: "save-settings",
      settings: { liveCaptionPlatformId: "asr_cs" }
    });
    expect(select.value).toBe("asr_cs");
    expect(hint.textContent).toBe("音频将上传至该自定义流式端点，费用由端点决定。");
  });

  it("权限被拒时回滚选择并提示，不保存设置", async () => {
    const { select, host, sent } = await mountPanel({
      "request-provider-origins": () => ({ ok: false, error: "未授权 wss://asr.example.com/*" })
    });
    choose(select, "asr_cs");
    await waitForFast(() => {
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!.textContent).toContain(
        "未授权 wss://asr.example.com/*"
      );
    });
    expect(select.value).toBe("local-sensevoice");
    expect(liveCaptionSaves(sent)).toHaveLength(0);
  });

  it("保存设置失败时回滚平台选择并提示", async () => {
    const { select, host, sent } = await mountPanel({
      "save-settings": () => ({ ok: false, error: "写入失败" })
    });
    choose(select, "asr_cs");
    await waitForFast(() => expect(liveCaptionSaves(sent)).toHaveLength(1));
    await waitForFast(() => {
      expect(select.value).toBe("local-sensevoice");
      expect(host.querySelector<HTMLElement>("#biliscriptSettingsStatus")!.textContent).toContain("写入失败");
    });
  });

  it("原选平台已不支持流式时显示不可用占位与提示", async () => {
    const { select, hint } = await mountPanel({
      "get-settings": () => ({
        ok: true,
        settings: { liveCaptionPlatformId: "asr_groq" }
      })
    });
    await waitForFast(() => expect(select.value).toBe("asr_groq"));
    expect(Array.from(select.querySelectorAll<HTMLOptionElement>("option")).map((o) => o.textContent)).toContain(
      "原选平台（当前不可用）"
    );
    expect(hint.textContent).toBe("原选平台不存在或不支持流式识别，请重新选择。");
  });
});
