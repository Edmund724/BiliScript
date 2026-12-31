// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  BUILTIN_OFFLINE_ASR_PRESET_ID
} from "@biliscript/core/settings/presets";
import {
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC
} from "../../apps/extension/src/asr/offline-model-registry.js";
import type {
  OfflineAsrModelMessage,
  OfflineAsrModelPortEvent,
  OfflineAsrModelResponse,
  OfflineModelStatusSnapshot
} from "../../apps/extension/src/asr/offline-model-protocol.js";
import { createAsrFallback } from "../../apps/extension/src/asr/fallback.js";
import { clipState, state } from "@biliscript/reader/state/page-state";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import { projectSubtitleList } from "../../apps/extension/src/reader/subtitle/transcribe-banner.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  READING_OFFLINE_ASR_BANNER_ID,
  resetOfflineAsrBannerState,
  syncOfflineAsrBanner,
  type SyncOfflineAsrBannerDeps
} from "../../apps/extension/src/reader/subtitle/offline-asr-banner.js";
import { closeConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { closeProviderEditor, openProviderEditor } from "../../apps/extension/src/ui/provider-editor.js";
import { createProviderSettingsHost } from "../../apps/extension/src/ui/provider-settings-host.js";
import { SETTINGS_PANEL_DOM_IDS } from "../../apps/extension/src/ui/settings-panel-html.js";
import { resetModuleState } from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import { flushMicrotasks, resetProviderEditorState } from "../helpers/reset-provider-editor-state.js";

const mocks = vi.hoisted(() => ({
  testAsrConnection: vi.fn(async () => ({ ok: false, error: "请先下载离线语音模型后再测试" }))
}));

vi.mock("../../apps/extension/src/asr/provider-test.js", () => ({
  testAsrConnection: mocks.testAsrConnection
}));

vi.mock("../../apps/extension/src/asr/provider-models.js", () => ({
  listAsrModels: vi.fn(async () => ({ ok: true, models: [] }))
}));

interface FakePort {
  port: chrome.runtime.Port;
  emitMessage(event: OfflineAsrModelPortEvent): void;
  emitDisconnect(): void;
  disconnected: boolean;
}

function createFakePort(options: { autoAck?: boolean } = {}): FakePort {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const stateObj: FakePort = {
    disconnected: false,
    emitMessage(event) {
      for (const listener of [...messageListeners]) {
        listener(event);
      }
    },
    emitDisconnect() {
      stateObj.disconnected = true;
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    },
    port: {
      name: "offline-asr-model-progress",
      disconnect: () => {
        stateObj.disconnected = true;
      },
      postMessage: vi.fn(),
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => {
          messageListeners.add(fn);
          if (options.autoAck !== false) {
            queueMicrotask(() => {
              if (messageListeners.has(fn)) fn({ __offscreenAck: true });
            });
          }
        },
        removeListener: (fn: (msg: unknown) => void) => {
          messageListeners.delete(fn);
        },
        hasListener: (fn: (msg: unknown) => void) => messageListeners.has(fn),
        hasListeners: () => messageListeners.size > 0
      },
      onDisconnect: {
        addListener: (fn: () => void) => {
          disconnectListeners.add(fn);
        },
        removeListener: (fn: () => void) => {
          disconnectListeners.delete(fn);
        },
        hasListener: (fn: () => void) => disconnectListeners.has(fn),
        hasListeners: () => disconnectListeners.size > 0
      }
    } as unknown as chrome.runtime.Port
  };
  return stateObj;
}

function installProgressRuntime(
  connectImpl: (connectInfo: { name: string }) => chrome.runtime.Port
) {
  const runtime = chrome.runtime as unknown as {
    connect?: (connectInfo: { name: string }) => chrome.runtime.Port;
    sendMessage: (message: unknown, callback?: (response: unknown) => void) => unknown;
  };
  const originalSendMessage = runtime.sendMessage;
  vi.spyOn(runtime, "sendMessage").mockImplementation((message, callback) => {
    const payload = message as { type?: string } | null;
    if (payload?.type === "ensure-offscreen") {
      callback?.({ ok: true, ensured: true });
      return undefined;
    }
    return originalSendMessage(message, callback);
  });
  const connect = vi.fn(connectImpl);
  runtime.connect = connect;
  return { connect };
}

function makeSnapshot(overrides: Partial<OfflineModelStatusSnapshot> = {}): OfflineModelStatusSnapshot {
  return {
    modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
    phase: "not-installed",
    sourceId: "modelscope",
    installedBytes: 0,
    totalBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
    downloadedBytes: 0,
    currentFile: "",
    progress: 0,
    speedBytesPerSec: 0,
    activeBackend: null,
    ...overrides
  };
}

function buildActiveOfflineRuntime() {
  return {
    providers: [
      {
        id: "asr-offline-1",
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        name: "浏览器内置离线（SenseVoice · 免 Key）",
        type: "builtin-offline",
        baseUrl: "",
        model: SENSEVOICE_SMALL_INT8_MODEL_ID,
        enabled: true,
        hasSavedKey: false
      }
    ],
    activeId: "asr-offline-1",
    activeProvider: {
      id: "asr-offline-1",
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      name: "浏览器内置离线（SenseVoice · 免 Key）",
      type: "builtin-offline",
      baseUrl: "",
      model: SENSEVOICE_SMALL_INT8_MODEL_ID,
      enabled: true,
      hasSavedKey: false
    },
    asrLanguage: "auto",
    setupState: {
      kind: "provider-config" as const,
      providerId: "asr-offline-1",
      asrAutoFallback: "always" as const,
      providerStatus: "provider-config" as const,
      targetProviderId: "asr-offline-1",
      needsProviderSetup: false
    }
  };
}

function setRuntimeOrigin(url: string): void {
  const runtime = chrome.runtime as unknown as { getURL?: (path: string) => string };
  runtime.getURL = (path: string) => `${url}${path}`;
}

function fireClick(node: Element | null): void {
  expect(node).not.toBeNull();
  node?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeEach(() => {
  resetModuleState();
  resetProviderEditorState();
  resetOfflineAsrBannerState();
  document.body.innerHTML = "";
  installChromeHost();
  setRuntimeOrigin("chrome-extension://test-ext/");
  mocks.testAsrConnection
    .mockReset()
    .mockResolvedValue({ ok: false, error: "请先下载离线语音模型后再测试" });
});

afterEach(() => {
  resetOfflineAsrBannerState();
  closeConfirmDialog();
  closeProviderEditor(true);
  document.body.innerHTML = "";
  delete (chrome.runtime as unknown as { connect?: unknown }).connect;
  vi.restoreAllMocks();
});

describe("builtin-offline 编辑器与 Firefox 预设", () => {
  it("编辑器选中 builtin-offline 时隐藏 API 地址与 API Key，保留名称/模型/说明与测试按钮，测试不申请域名权限也不触发下载", async () => {
    document.body.innerHTML = `<div id="biliscript-reading-view"></div>`;
    const sendMessageSpy = vi.spyOn(chrome.runtime, "sendMessage");
    const onSave = vi.fn(async () => ({ ok: true as const }));

    openProviderEditor({
      kind: "asr",
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      presets: ASR_PROVIDER_PRESETS,
      onSave
    });

    const dialog = document.querySelector<HTMLElement>(".provider-editor-dialog");
    expect(dialog).not.toBeNull();
    const baseUrlField = dialog?.querySelector<HTMLInputElement>(".provider-editor-baseurl")?.closest<HTMLElement>(".provider-editor-field");
    const apiKeyField = dialog?.querySelector<HTMLInputElement>(".provider-editor-apikey")?.closest<HTMLElement>(".provider-editor-field");
    const modelInput = dialog?.querySelector<HTMLInputElement>(".provider-editor-model");
    const modelToggle = dialog?.querySelector<HTMLElement>(".ai-provider-model-toggle");
    const noteNode = dialog?.querySelector<HTMLElement>(".provider-editor-preset-note");
    const testBtn = dialog?.querySelector<HTMLButtonElement>(".provider-editor-test");
    const saveBtn = dialog?.querySelector<HTMLButtonElement>(".provider-editor-save");

    expect(baseUrlField?.hidden).toBe(true);
    expect(apiKeyField?.hidden).toBe(true);
    expect(modelInput?.value).toBe("sensevoice-small-int8");
    expect(modelInput?.readOnly).toBe(true);
    expect(modelToggle?.hidden).toBe(true);
    expect(noteNode?.hidden).toBe(false);
    expect(noteNode?.textContent).toContain("230 MB");
    expect(noteNode?.textContent).toContain("本地 Whisper 服务");

    fireClick(testBtn ?? null);
    await flushMicrotasks();

    expect(mocks.testAsrConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline",
        baseUrl: "",
        model: "sensevoice-small-int8"
      })
    );
    const permissionRequests = sendMessageSpy.mock.calls.filter(
      ([msg]) => typeof msg === "object" && msg !== null && "type" in msg && msg.type === "request-provider-origins"
    );
    expect(permissionRequests).toHaveLength(0);
    const statusNode = dialog?.querySelector<HTMLElement>(".provider-editor-status");
    expect(statusNode?.textContent).toContain("请先下载离线语音模型后再测试");

    fireClick(saveBtn ?? null);
    await flushMicrotasks();

    expect(onSave).toHaveBeenCalledWith(
      "asr",
      expect.objectContaining({
        presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
        type: "builtin-offline",
        baseUrl: "",
        model: "sensevoice-small-int8",
        apiKey: "",
        hasSavedKey: false
      })
    );
  });

  it("Firefox 设置页提供 builtin-offline 预设选项", async () => {
    setRuntimeOrigin("moz-extension://firefox-ext/");
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <div id="host">
          <div id="${SETTINGS_PANEL_DOM_IDS.asrProvidersList}"></div>
          <div id="${SETTINGS_PANEL_DOM_IDS.asrProvidersEmpty}"></div>
          <button id="${SETTINGS_PANEL_DOM_IDS.addAsrProviderBtn}" type="button">添加</button>
        </div>
      </div>
    `;
    const hostEl = document.getElementById("host");
    expect(hostEl).not.toBeNull();
    if (!hostEl) return;

    const sendMock = vi.fn((msg: unknown, cb?: (resp: unknown) => void) => {
      const type = typeof msg === "object" && msg !== null && "type" in msg ? String(msg.type) : "";
      if (type === "asr-presets-list") {
        cb?.({ ok: true, presets: ASR_PROVIDER_PRESETS });
        return;
      }
      if (type === "asr-providers-list" || type === "ai-providers-list") {
        cb?.({ ok: true, providers: [] });
        return;
      }
      cb?.({ ok: true, settings: {} });
    });
    (chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = sendMock;

    const host = createProviderSettingsHost({
      host: hostEl,
      mountedFamilies: ["asr"],
      getEditorMountHost: () => document.getElementById("biliscript-reading-view"),
      onStatus: vi.fn()
    });

    await host.openEditor({ kind: "asr", providerId: "" });
    const presetSelect = document.querySelector<HTMLSelectElement>(".provider-editor-preset");
    expect(presetSelect).not.toBeNull();
    const values = Array.from(presetSelect?.options ?? []).map((opt) => opt.value);
    expect(values).toContain(BUILTIN_OFFLINE_ASR_PRESET_ID);
    host.dispose();
  });
});

describe("ASR 自动兜底与手动转写未下载拦截（严禁静默下载）", () => {
  it("激活 builtin-offline 且 OPFS 状态非 ready 时，打开无字幕视频不静默下载并记录 asr-offline-model-required", async () => {
    clipState.setSite("bilibili");
    clipState.setBvid("BV1offline001");
    clipState.setCid("202");
    clipState.setVideoDuration(120);
    clipState.setFetchRunId(1);
    state.patchSettings({ asrAutoFallback: "always", activeAsrProviderId: "asr-offline-1" });

    const runAsrPipeline = vi.fn(async () => []);
    const commitNoSubtitle = vi.fn(async () => {});
    const queryOfflineModelStatus = vi.fn(async () => makeSnapshot({ phase: "not-installed" }));

    const fallback = createAsrFallback({
      getSettings: async () => ({ asrAutoFallback: "always", activeAsrProviderId: "asr-offline-1" }),
      loadProviders: async () => [
        {
          id: "asr-offline-1",
          presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
          name: "浏览器内置离线",
          type: "builtin-offline",
          baseUrl: "",
          model: SENSEVOICE_SMALL_INT8_MODEL_ID
        }
      ],
      setStatus: vi.fn(),
      acceptSubtitle: vi.fn(async () => {}),
      commitNoSubtitle,
      runAsrPipeline,
      broadcastSubtitleStatus: vi.fn(),
      queryOfflineModelStatus
    });

    const autoOutcome = await fallback.maybeRunAsrFallback({ runId: 1 });
    expect(autoOutcome).toBe("skip");
    expect(queryOfflineModelStatus).toHaveBeenCalledWith(SENSEVOICE_SMALL_INT8_MODEL_ID);
    expect(runAsrPipeline).not.toHaveBeenCalled();
    expect(commitNoSubtitle).toHaveBeenCalledWith({ noSubtitleReason: "asr-offline-model-required" });
    expect(clipState.noSubtitleReason).toBe("asr-offline-model-required");

    const manualOutcome = await fallback.loadAsrTrack({ runId: 1, allowTranscribe: true });
    expect(manualOutcome).toBe("skip");
    expect(runAsrPipeline).not.toHaveBeenCalled();
  });
});

describe("视频页一键下载转写横幅全交互流程", () => {
  function mountBannerHost(): void {
    mountReaderSkeleton(ids);
    clipState.setSite("bilibili");
    clipState.setBvid("BV1banner001");
    clipState.setCid("303");
    clipState.setFetchRunId(7);
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason("asr-offline-model-required");
    clipState.setSubtitleBody([]);
  }

  function makeBannerDeps(overrides: Partial<SyncOfflineAsrBannerDeps> = {}): SyncOfflineAsrBannerDeps {
    return {
      resolveRuntime: async () => buildActiveOfflineRuntime(),
      readSettings: async () => ({ asrAutoFallback: "always", activeAsrProviderId: "asr-offline-1" }),
      sendModelOp: vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
        ok: true,
        status: makeSnapshot({ phase: "not-installed" })
      })),
      requestOrigins: vi.fn(async () => ({ ok: true })),
      startTranscribe: vi.fn(async () => {}),
      ...overrides
    };
  }

  it("未下载时展示提示与主按钮；域名权限被拒时清晰提示、绝不发起下载且可重试", async () => {
    mountBannerHost();
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
      }
      return { ok: true, status: makeSnapshot({ phase: "downloading" }) };
    });
    const requestOrigins = vi.fn(async () => ({
      ok: false,
      error: "未授权 https://www.modelscope.cn/*，操作已中止"
    }));

    const shown = await syncOfflineAsrBanner(
      makeBannerDeps({ sendModelOp, requestOrigins })
    );
    expect(shown).toBe(true);

    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    expect(banner?.hidden).toBe(false);
    expect(banner?.textContent).toContain("需先下载离线语音模型（约 230 MB）");
    const downloadBtn = banner?.querySelector<HTMLButtonElement>('[data-offline-asr-action="download"]');
    expect(downloadBtn?.textContent).toBe("立即下载并转写");

    fireClick(downloadBtn ?? null);
    await flushMicrotasks();

    expect(requestOrigins).toHaveBeenCalledWith([
      "https://www.modelscope.cn/*",
      "https://*.modelscope.cn/*"
    ]);
    expect(sendModelOp).not.toHaveBeenCalledWith(expect.objectContaining({ op: "download" }));
    expect(banner?.querySelector('[role="alert"]')?.textContent).toContain("未授权");
    const retryBtn = banner?.querySelector<HTMLButtonElement>('[data-offline-asr-action="download"]');
    expect(retryBtn?.disabled).toBe(false);
  });

  it("授权通过后发起下载、实时渲染内联进度条，下载就绪后自动触发当前视频转写", async () => {
    mountBannerHost();
    const fakePort = createFakePort();
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
      }
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            downloadedBytes: 24 * 1024 * 1024,
            progress: 0.1
          })
        };
      }
      return { ok: true, status: makeSnapshot() };
    });
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const startTranscribe = vi.fn(async () => {});
    installProgressRuntime(() => fakePort.port);

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        requestOrigins,
        startTranscribe
      })
    );

    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    fireClick(banner?.querySelector('[data-offline-asr-action="download"]') ?? null);
    await flushMicrotasks();

    expect(sendModelOp).toHaveBeenCalledWith({
      type: "offline-asr-model",
      op: "download",
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      sourceId: "modelscope",
      allowFallback: true
    });
    expect(banner?.dataset.phase).toBe("downloading");
    expect(banner?.textContent).toContain("10%");
    expect(banner?.querySelector('[data-offline-asr-action="cancel"]')).not.toBeNull();

    fakePort.emitMessage({
      type: "status",
      status: makeSnapshot({
        phase: "downloading",
        downloadedBytes: 120 * 1024 * 1024,
        progress: 0.52,
        speedBytesPerSec: 6 * 1024 * 1024
      })
    });
    expect(banner?.textContent).toContain("52%");
    expect(banner?.textContent).toContain("120.0 MB");

    fakePort.emitMessage({
      type: "status",
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    });
    await flushMicrotasks();

    expect(banner?.hidden).toBe(true);
    expect(fakePort.disconnected).toBe(true);
    expect(startTranscribe).toHaveBeenCalledTimes(1);
    expect(startTranscribe).toHaveBeenCalledWith({ runId: 7 });
  });

  it("点击取消发送 op: cancel 回退可重试，且不自动启动转写；网络失败可切换 HF 镜像备用源按需授权重试", async () => {
    mountBannerHost();
    const fakePort = createFakePort();
    const retryPort = createFakePort();
    const { connect } = installProgressRuntime(() => {
      throw new Error("unexpected connect");
    });
    connect.mockReturnValueOnce(fakePort.port).mockReturnValueOnce(retryPort.port);
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            downloadedBytes: 50 * 1024 * 1024,
            progress: 0.22
          })
        };
      }
      if (msg.op === "cancel") {
        return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
      }
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            sourceId: msg.sourceId ?? "modelscope",
            progress: 0.05
          })
        };
      }
      return { ok: true, status: makeSnapshot() };
    });
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const startTranscribe = vi.fn(async () => {});

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        requestOrigins,
        startTranscribe
      })
    );

    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    expect(banner?.hidden).toBe(false);
    expect(banner?.dataset.phase).toBe("downloading");
    expect(banner?.textContent).toContain("22%");

    fireClick(banner?.querySelector('[data-offline-asr-action="cancel"]') ?? null);
    await flushMicrotasks();

    expect(sendModelOp).toHaveBeenCalledWith({
      type: "offline-asr-model",
      op: "cancel",
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID
    });
    expect(fakePort.disconnected).toBe(true);
    expect(banner?.dataset.phase).toBe("not-installed");
    expect(banner?.querySelector('[data-offline-asr-action="download"]')).not.toBeNull();
    expect(startTranscribe).not.toHaveBeenCalled();

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        requestOrigins,
        startTranscribe
      })
    );
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    await flushMicrotasks();
    retryPort.emitMessage({
      type: "status",
      status: makeSnapshot({
        phase: "error",
        sourceId: "modelscope",
        error: "网络连接超时"
      })
    });

    expect(banner?.dataset.phase).toBe("error");
    expect(banner?.querySelector('[role="alert"]')?.textContent).toContain("网络连接超时");
    const switchBtn = banner?.querySelector<HTMLButtonElement>('[data-offline-asr-action="switch-source"]');
    expect(switchBtn?.textContent).toContain("HF 镜像");

    fireClick(switchBtn ?? null);
    await flushMicrotasks();

    expect(requestOrigins).toHaveBeenCalledWith([
      "https://hf-mirror.com/*",
      "https://*.hf.co/*"
    ]);
    expect(sendModelOp).toHaveBeenCalledWith({
      type: "offline-asr-model",
      op: "download",
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      sourceId: "hf-mirror",
      allowFallback: true
    });
  });

  it("进度端口活性确认前断连时重连一次，成功后继续接收进度", async () => {
    mountBannerHost();
    const firstPort = createFakePort({ autoAck: false });
    const secondPort = createFakePort();
    const { connect } = installProgressRuntime(() => {
      throw new Error("unexpected connect");
    });
    connect.mockReturnValueOnce(firstPort.port).mockReturnValueOnce(secondPort.port);
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "downloading",
        downloadedBytes: 50 * 1024 * 1024,
        progress: 0.22
      })
    }));
    const startTranscribe = vi.fn(async () => {});

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        startTranscribe
      })
    );
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    firstPort.emitDisconnect();

    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(firstPort.disconnected).toBe(true);
    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    await vi.waitFor(() => {
      secondPort.emitMessage({
        type: "status",
        status: makeSnapshot({
          phase: "error",
          sourceId: "modelscope",
          error: "网络连接超时"
        })
      });
      expect(banner?.dataset.phase).toBe("error");
    });
    expect(banner?.querySelector('[role="alert"]')?.textContent).toContain("网络连接超时");
  });

  it("下载完成前若用户已切走视频，不自动启动旧视频转写", async () => {
    mountBannerHost();
    const fakePort = createFakePort();
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
      }
      return { ok: true, status: makeSnapshot({ phase: "downloading", progress: 0.3 }) };
    });
    const startTranscribe = vi.fn(async () => {});
    installProgressRuntime(() => fakePort.port);

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        startTranscribe
      })
    );

    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    fireClick(banner?.querySelector('[data-offline-asr-action="download"]') ?? null);
    await flushMicrotasks();

    clipState.setBvid("BV1other999");
    clipState.setCid("999");
    clipState.setFetchRunId(8);

    fakePort.emitMessage({
      type: "status",
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    });
    await flushMicrotasks();

    expect(startTranscribe).not.toHaveBeenCalled();
  });

  it("verifying 阶段进度端口意外断开后重查状态并恢复可重试，绝不卡死在禁用按钮", async () => {
    mountBannerHost();
    const fakePort = createFakePort();
    let statusPhase: "not-installed" | "error" = "not-installed";
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return statusPhase === "not-installed"
          ? { ok: true, status: makeSnapshot({ phase: "not-installed" }) }
          : { ok: false, error: "offscreen unavailable" };
      }
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            progress: 0.4
          })
        };
      }
      return { ok: true, status: makeSnapshot() };
    });
    const startTranscribe = vi.fn(async () => {});
    installProgressRuntime(() => fakePort.port);

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        startTranscribe
      })
    );

    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    fireClick(banner?.querySelector('[data-offline-asr-action="download"]') ?? null);
    await flushMicrotasks();

    fakePort.emitMessage({
      type: "status",
      status: makeSnapshot({
        phase: "verifying",
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    });
    expect(banner?.dataset.phase).toBe("verifying");
    expect(banner?.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);

    statusPhase = "error";
    fakePort.emitDisconnect();
    await vi.waitFor(() => {
      expect(banner?.dataset.phase).toBe("error");
    });

    const retryBtn = banner?.querySelector<HTMLButtonElement>('[data-offline-asr-action="retry"]');
    expect(retryBtn).not.toBeNull();
    expect(retryBtn?.disabled).toBe(false);
    expect(banner?.querySelector('[role="alert"]')?.textContent).toContain("下载连接已中断");
    expect(startTranscribe).not.toHaveBeenCalled();

    fireClick(retryBtn ?? null);
    await flushMicrotasks();
    expect(sendModelOp).toHaveBeenLastCalledWith(expect.objectContaining({ op: "download" }));
  });

  it("在设置页下完模型后通过事件重同步隐藏横幅、清除过期 asr-offline-model-required 并恢复常规语音转写入口", async () => {
    mountBannerHost();
    let modelPhase: "not-installed" | "ready" = "not-installed";
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: modelPhase,
        installedBytes: modelPhase === "ready" ? SENSEVOICE_SMALL_INT8_SPEC.totalBytes : 0
      })
    }));
    const notifyHostRefresh = vi.fn(() => {
      projectSubtitleList();
    });

    projectSubtitleList();
    await flushMicrotasks();
    clipState.setNoSubtitleReason("asr-offline-model-required");

    await syncOfflineAsrBanner(
      makeBannerDeps({
        sendModelOp,
        notifyHostRefresh
      })
    );

    const banner = document.getElementById(READING_OFFLINE_ASR_BANNER_ID);
    const listEl = document.getElementById(ids.readingSubtitleList);
    expect(banner?.hidden).toBe(false);
    expect(clipState.noSubtitleReason).toBe("asr-offline-model-required");
    expect(listEl?.textContent).toContain("可在上方横幅点击");
    expect(listEl?.querySelector('[data-subtitle-action="manual-asr"]')).toBeNull();

    modelPhase = "ready";
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      source: "panel"
    });

    await vi.waitFor(() => {
      expect(notifyHostRefresh).toHaveBeenCalledTimes(1);
    });
    expect(clipState.noSubtitleReason).toBeNull();
    expect(banner?.hidden).toBe(true);
    expect(listEl?.textContent).not.toContain("可在上方横幅点击");
    const manualAsrBtn = listEl?.querySelector<HTMLButtonElement>('[data-subtitle-action="manual-asr"]');
    expect(manualAsrBtn).not.toBeNull();
    expect(manualAsrBtn?.textContent).toBe("使用语音转写");
  });
});
