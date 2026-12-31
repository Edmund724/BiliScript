// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OCR_MODEL_ID,
  OCR_MODEL_SPEC,
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC
} from "../../apps/extension/src/asr/offline-model-registry.js";
import type {
  OfflineAsrModelMessage,
  OfflineAsrModelResponse,
  OfflineModelStatusSnapshot
} from "../../apps/extension/src/asr/offline-model-protocol.js";
import { contentEventBus } from "../../apps/extension/src/shared/content-event-bus.js";
import { mountOfflineAsrModelPanel } from "../../apps/extension/src/ui/offline-asr-model-panel.js";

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
    ...overrides
  };
}

function createFakePort(options: { autoAck?: boolean } = {}) {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  let disconnected = false;
  const disconnect = vi.fn(() => {
    disconnected = true;
    disconnectListeners.forEach((fn) => fn());
  });
  const port = {
    name: "offline-asr-model-progress",
    postMessage: vi.fn(),
    disconnect,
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
      }
    },
    onDisconnect: {
      addListener: (fn: () => void) => {
        disconnectListeners.add(fn);
      },
      removeListener: (fn: () => void) => {
        disconnectListeners.delete(fn);
      }
    }
  } as unknown as chrome.runtime.Port;

  return {
    port,
    disconnect,
    get disconnected() {
      return disconnected;
    },
    emitRaw(message: unknown) {
      [...messageListeners].forEach((fn) => fn(message));
    },
    emit(status: OfflineModelStatusSnapshot) {
      [...messageListeners].forEach((fn) => fn({ type: "status", status }));
    },
    emitDisconnect() {
      disconnected = true;
      [...disconnectListeners].forEach((fn) => fn());
    }
  };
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

describe("设置页离线模型管理面板（ui/offline-asr-model-panel）", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.head.innerHTML = "";
    delete (chrome.runtime as unknown as { connect?: unknown }).connect;
    vi.restoreAllMocks();
  });

  it("点击下载前先按需申请域名权限；权限被拒绝时提示错误且不发起下载请求", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const requestOrigins = vi.fn(async () => ({ ok: false, error: "未授权模型下载域名" }));
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot()
    }));
    const onStatus = vi.fn();

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      requestOrigins,
      sendModelOp
    });

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    expect(primaryBtn.textContent).toBe("下载模型");

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(requestOrigins).toHaveBeenCalledWith([
        "https://www.modelscope.cn/*",
        "https://*.modelscope.cn/*"
      ]);
    });
    expect(sendModelOp).not.toHaveBeenCalled();
    expect(controller.element.querySelector(".offline-asr-err")?.textContent).toBe("未授权模型下载域名");
    expect(onStatus).toHaveBeenCalledWith("未授权模型下载域名", true);

    controller.dispose();
  });

  it("画面字幕模型与语音模型共用卡片结构，按钮文案统一为下载模型且授权域名随下载源变化", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const sentOps: OfflineAsrModelMessage[] = [];
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      sentOps.push(msg);
      return {
        ok: true,
        status: makeSnapshot({
          modelId: OCR_MODEL_ID,
          totalBytes: OCR_MODEL_SPEC.totalBytes,
          sourceId: msg.sourceId ?? "modelscope"
        })
      };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      modelId: OCR_MODEL_ID,
      requestOrigins,
      sendModelOp
    });

    expect(controller.element.classList.contains("offline-ocr-model")).toBe(true);
    expect(controller.element.classList.contains("biliscript-set-card")).toBe(true);
    const statusBadge = controller.element.querySelector<HTMLElement>(".offline-asr-status")!;
    expect(statusBadge.textContent).toBe("未下载（约 6.3 MB）");
    expect(controller.element.querySelector(".offline-asr-backend")).not.toBeNull();
    const sourceSelect = controller.element.querySelector<HTMLSelectElement>("select")!;
    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    expect([...sourceSelect.options].map((option) => option.value)).toEqual([
      "modelscope",
      "hf-mirror",
      "huggingface"
    ]);
    expect(primaryBtn.textContent).toBe("下载模型");

    sourceSelect.value = "huggingface";
    sourceSelect.dispatchEvent(new Event("change"));
    expect(primaryBtn.textContent).toBe("下载模型");

    sourceSelect.value = "hf-mirror";
    sourceSelect.dispatchEvent(new Event("change"));
    expect(primaryBtn.textContent).toBe("下载模型");

    sourceSelect.value = "huggingface";
    sourceSelect.dispatchEvent(new Event("change"));
    primaryBtn.click();
    await vi.waitFor(() => {
      expect(requestOrigins).toHaveBeenCalledWith([
        "https://huggingface.co/*",
        "https://*.hf.co/*",
        "https://*.huggingface.co/*"
      ]);
    });
    expect(sentOps[0]).toMatchObject({
      type: "offline-asr-model",
      op: "download",
      modelId: OCR_MODEL_ID,
      sourceId: "huggingface"
    });

    controller.dispose();
  });

  it("完整驱动未下载 -> 下载中进度 -> 校验中 -> 已就绪 -> 删除，以及失败后切换备用源重试", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const fakePort = createFakePort();
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const sentOps: OfflineAsrModelMessage[] = [];
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      sentOps.push(msg);
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            sourceId: msg.sourceId ?? "modelscope",
            downloadedBytes: 0,
            progress: 0
          })
        };
      }
      if (msg.op === "cancel" || msg.op === "delete") {
        return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
      }
      return { ok: true, status: makeSnapshot({ phase: "not-installed" }) };
    });

    installProgressRuntime(() => fakePort.port);
    const controller = mountOfflineAsrModelPanel({
      container,
      requestOrigins,
      sendModelOp
    });

    const buttons = controller.element.querySelectorAll<HTMLButtonElement>("button.add-property-btn");
    const primaryBtn = buttons[0]!;
    const secondaryBtn = buttons[1]!;
    const statusBadge = controller.element.querySelector<HTMLElement>(".offline-asr-status")!;
    const progressBar = controller.element.querySelector<HTMLElement>(".offline-asr-bar")!;
    const sourceSelect = controller.element.querySelector<HTMLSelectElement>("select")!;
    expect([...sourceSelect.options].map((option) => option.value)).toEqual([
      "modelscope",
      "hf-mirror",
      "huggingface"
    ]);

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(statusBadge.textContent).toBe("下载中");
    });
    expect(primaryBtn.textContent).toBe("取消下载");

    fakePort.emit(
      makeSnapshot({
        phase: "downloading",
        downloadedBytes: Math.round(SENSEVOICE_SMALL_INT8_SPEC.totalBytes / 2),
        progress: 0.5,
        speedBytesPerSec: 5 * 1024 * 1024
      })
    );
    expect(progressBar.getAttribute("aria-valuenow")).toBe("50");
    expect(controller.element.querySelector(".offline-asr-meta")?.textContent).toContain("50%");
    expect(controller.element.querySelector(".offline-asr-meta")?.textContent).toContain("5.0 MB/s");

    fakePort.emit(
      makeSnapshot({
        phase: "verifying",
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    );
    expect(statusBadge.textContent).toBe("校验中");
    expect(primaryBtn.disabled).toBe(true);

    fakePort.emit(
      makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    );
    expect(statusBadge.textContent).toContain("已就绪");
    expect(primaryBtn.textContent).toBe("删除本地模型");
    expect(primaryBtn.dataset.tone).toBe("danger");

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("重新下载");
    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sentOps.some((m) => m.op === "delete")).toBe(false);
    expect(statusBadge.textContent).toContain("已就绪");

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
    await vi.waitFor(() => {
      expect(statusBadge.textContent).toContain("未下载");
    });
    expect(sentOps.some((m) => m.op === "delete")).toBe(true);

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(statusBadge.textContent).toBe("下载中");
    });
    fakePort.emit(
      makeSnapshot({
        phase: "error",
        sourceId: "modelscope",
        error: "网络超时"
      })
    );
    expect(statusBadge.textContent).toBe("下载失败");
    expect(primaryBtn.textContent).toBe("重试下载");
    expect(secondaryBtn.hidden).toBe(false);
    expect(secondaryBtn.textContent).toContain("HF 镜像");

    secondaryBtn.click();
    await vi.waitFor(() => {
      expect(requestOrigins).toHaveBeenLastCalledWith([
        "https://hf-mirror.com/*",
        "https://*.hf.co/*"
      ]);
    });
    const lastDownload = sentOps[sentOps.length - 1];
    expect(lastDownload).toMatchObject({
      type: "offline-asr-model",
      op: "download",
      sourceId: "hf-mirror"
    });
    await vi.waitFor(() => {
      expect(secondaryBtn.disabled).toBe(false);
    });

    fakePort.emit(
      makeSnapshot({
        phase: "error",
        sourceId: "hf-mirror",
        error: "镜像超时"
      })
    );
    expect(secondaryBtn.textContent).toContain("HuggingFace");
    secondaryBtn.click();
    await vi.waitFor(() => {
      expect(requestOrigins).toHaveBeenLastCalledWith([
        "https://huggingface.co/*",
        "https://*.hf.co/*",
        "https://*.huggingface.co/*"
      ]);
    });
    expect(sentOps[sentOps.length - 1]).toMatchObject({
      type: "offline-asr-model",
      op: "download",
      sourceId: "huggingface"
    });

    controller.dispose();
  });

  it("下载源使用有圆角的自定义下拉而非原生 select，改选后同步选中值与后续下载源", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const sentOps: OfflineAsrModelMessage[] = [];
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      sentOps.push(msg);
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            sourceId: msg.sourceId ?? "modelscope",
            downloadedBytes: 0,
            progress: 0
          })
        };
      }
      return { ok: true, status: makeSnapshot() };
    });

    const progressPort = createFakePort();
    installProgressRuntime(() => progressPort.port);
    const controller = mountOfflineAsrModelPanel({
      container,
      requestOrigins,
      sendModelOp
    });

    const select = controller.element.querySelector<HTMLSelectElement>("select")!;
    const wrapper = select.closest<HTMLElement>(".custom-select-wrapper")!;
    expect(wrapper).not.toBeNull();
    expect(select.dataset.customSelectInitialized).toBe("1");
    expect(select.style.display).toBe("none");
    const trigger = wrapper.querySelector<HTMLButtonElement>(".custom-select-trigger")!;
    const dropdown = wrapper.querySelector<HTMLElement>(".custom-select-dropdown")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("ModelScope（国内直连）");
    expect(dropdown.hidden).toBe(true);

    trigger.click();
    expect(dropdown.hidden).toBe(false);
    const options = [...dropdown.querySelectorAll<HTMLElement>(".custom-select-option")];
    expect(options.map((option) => option.dataset.value)).toEqual(["modelscope", "hf-mirror", "huggingface"]);
    options[1]!.click();
    expect(select.value).toBe("hf-mirror");
    expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("HF 镜像（hf-mirror.com）");
    expect(dropdown.hidden).toBe(true);

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    primaryBtn.click();
    await vi.waitFor(() => {
      expect(sentOps.some((msg) => msg.op === "download" && msg.sourceId === "hf-mirror")).toBe(true);
    });
    expect(trigger.disabled).toBe(true);

    await vi.waitFor(() => {
      const insertedFiles = vi
        .mocked(chrome.runtime.sendMessage)
        .mock.calls.flatMap(([message]) => {
          const payload = message as { type?: string; files?: string[] };
          return payload?.type === "content-style-insert" && Array.isArray(payload.files)
            ? payload.files
            : [];
        });
      expect(insertedFiles).toContain("entry/styles/custom-select.css");
    });
    const customSelectCss = readFileSync(
      join(process.cwd(), "packages/reader/src/styles/custom-select.css"),
      "utf8"
    );
    const scope = customSelectCss.match(
      /^@scope\s*\(#biliscript-reading-view,\s*\.onboarding-page\)\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/m
    )?.[1] ?? "";
    expect(scope).toMatch(/^\s*\.custom-select-trigger\s*\{[^}]*border-radius:\s*var\(--select-trigger-radius\)\s*;/m);

    controller.dispose();
  });

  it("展示实际 WASM 线程运行态且不渲染已废弃的强制 WASM 开关", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onStatus = vi.fn();
    let currentThreads: number | undefined = 8;
    let currentBackend: "wasm" | null = "wasm";

    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        activeBackend: currentBackend,
        ...(currentThreads !== undefined ? { wasmThreads: currentThreads } : {})
      })
    }));

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      sendModelOp
    });

    const backendBadge = controller.element.querySelector<HTMLElement>(".offline-asr-backend")!;
    expect(controller.element.querySelector(".offline-asr-force-wasm")).toBeNull();
    expect(backendBadge.textContent).toBe("待运行检测");

    await controller.refresh();
    expect(backendBadge.textContent).toBe("WASM 多线程 (CPU · 8 线程)");
    expect(backendBadge.dataset.backend).toBe("wasm");

    currentThreads = 1;
    currentBackend = null;
    await controller.refresh();
    expect(backendBadge.textContent).toBe("WASM 单线程 (CPU)");
    expect(backendBadge.dataset.backend).toBe("wasm");

    controller.dispose();
  });

  it("收到测试探活事件后自动刷新运行后端，且 dispose 后解绑监听", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let currentThreads: number | undefined;
    let currentBackend: "wasm" | null = null;
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        activeBackend: currentBackend,
        ...(currentThreads !== undefined ? { wasmThreads: currentThreads } : {})
      })
    }));

    const controller = mountOfflineAsrModelPanel({
      container,
      sendModelOp
    });

    const backendBadge = controller.element.querySelector<HTMLElement>(".offline-asr-backend")!;
    expect(backendBadge.textContent).toBe("待运行检测");

    currentBackend = "wasm";
    currentThreads = 8;
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      source: "probe"
    });
    await vi.waitFor(() => {
      expect(backendBadge.textContent).toBe("WASM 多线程 (CPU · 8 线程)");
    });
    expect(backendBadge.dataset.backend).toBe("wasm");

    const callsBeforeDispose = sendModelOp.mock.calls.length;
    controller.dispose();
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      source: "probe"
    });
    await Promise.resolve();
    expect(sendModelOp).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it("进度端口活性确认前断连时重连一次，成功后继续接收进度", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const firstPort = createFakePort({ autoAck: false });
    const secondPort = createFakePort();
    const { connect } = installProgressRuntime(() => {
      throw new Error("unexpected connect");
    });
    connect.mockReturnValueOnce(firstPort.port).mockReturnValueOnce(secondPort.port);
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "download") {
        return { ok: true, status: makeSnapshot({ phase: "downloading", progress: 0.1 }) };
      }
      return { ok: true, status: makeSnapshot() };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      requestOrigins,
      sendModelOp
    });

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    const statusBadge = controller.element.querySelector<HTMLElement>(".offline-asr-status")!;
    primaryBtn.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    firstPort.emitDisconnect();

    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(firstPort.disconnected).toBe(true);
    secondPort.emitRaw({ __offscreenAck: true });
    expect(statusBadge.textContent).toBe("下载中");
    await vi.waitFor(() => {
      secondPort.emit(
        makeSnapshot({
          phase: "verifying",
          downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
          progress: 1
        })
      );
      expect(statusBadge.textContent).toBe("校验中");
    });

    controller.dispose();
  });

  it("进度端口两次活性确认均失败时展示可读错误；dispose 后关闭端口且不再回调", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const firstPort = createFakePort({ autoAck: false });
    const secondPort = createFakePort({ autoAck: false });
    const { connect } = installProgressRuntime(() => {
      throw new Error("unexpected connect");
    });
    connect.mockReturnValueOnce(firstPort.port).mockReturnValueOnce(secondPort.port);
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const onStatus = vi.fn();
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "download") {
        return { ok: true, status: makeSnapshot({ phase: "downloading", progress: 0.1 }) };
      }
      return { ok: true, status: makeSnapshot() };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      requestOrigins,
      sendModelOp
    });

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    const errorNode = controller.element.querySelector<HTMLElement>(".offline-asr-err")!;
    primaryBtn.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    firstPort.emitDisconnect();

    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    secondPort.emitDisconnect();

    await vi.waitFor(() => {
      expect(errorNode.textContent).toContain("下载连接已中断，请重试");
    });
    expect(onStatus).toHaveBeenCalledWith("下载连接已中断，请重试", true);
    expect(firstPort.disconnected).toBe(true);
    expect(secondPort.disconnected).toBe(true);
    controller.dispose();
  });

  it("dispose 关闭已建立的进度端口，之后端口消息不再回调", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const fakePort = createFakePort();
    const { connect } = installProgressRuntime(() => fakePort.port);
    const onStatus = vi.fn();
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "download") {
        return { ok: true, status: makeSnapshot({ phase: "downloading", progress: 0.1 }) };
      }
      return { ok: true, status: makeSnapshot() };
    });

    const controller = mountOfflineAsrModelPanel({ container, onStatus, requestOrigins, sendModelOp });
    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    const meta = controller.element.querySelector<HTMLElement>(".offline-asr-meta")!;
    primaryBtn.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      fakePort.emit(makeSnapshot({ phase: "downloading", progress: 0.5 }));
      expect(meta.textContent).toContain("50%");
    });
    controller.dispose();
    expect(fakePort.disconnected).toBe(true);
    const callsAfterDispose = onStatus.mock.calls.length;
    fakePort.emit(
      makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    );
    fakePort.emitDisconnect();
    await Promise.resolve();
    expect(onStatus).toHaveBeenCalledTimes(callsAfterDispose);
    expect(meta.textContent).toContain("50%");
  });

  it("verifying 阶段进度端口意外断开后重查状态并恢复可重试，绝不永久禁用按钮", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const fakePort = createFakePort();
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const onStatus = vi.fn();
    let statusAfterDisconnect: OfflineAsrModelResponse = {
      ok: true,
      status: makeSnapshot({ phase: "not-installed" })
    };
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "download") {
        return {
          ok: true,
          status: makeSnapshot({
            phase: "downloading",
            downloadedBytes: 10 * 1024 * 1024,
            progress: 0.1
          })
        };
      }
      if (msg.op === "status") {
        return statusAfterDisconnect;
      }
      return { ok: true, status: makeSnapshot() };
    });

    installProgressRuntime(() => fakePort.port);
    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      requestOrigins,
      sendModelOp
    });

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    const statusBadge = controller.element.querySelector<HTMLElement>(".offline-asr-status")!;
    const errorNode = controller.element.querySelector<HTMLElement>(".offline-asr-err")!;

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(statusBadge.textContent).toBe("下载中");
    });

    fakePort.emit(
      makeSnapshot({
        phase: "verifying",
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    );
    expect(statusBadge.textContent).toBe("校验中");
    expect(primaryBtn.disabled).toBe(true);

    fakePort.emitDisconnect();
    await vi.waitFor(() => {
      expect(primaryBtn.disabled).toBe(false);
    });
    expect(statusBadge.textContent).toContain("未下载");
    expect(primaryBtn.textContent).toBe("下载模型");
    expect(errorNode.textContent).toContain("下载连接已中断");
    expect(onStatus).toHaveBeenCalledWith("下载连接已中断，请重试", true);

    statusAfterDisconnect = { ok: false, error: "offscreen restarted" };
    primaryBtn.click();
    await vi.waitFor(() => {
      expect(statusBadge.textContent).toBe("下载中");
    });
    fakePort.emit(
      makeSnapshot({
        phase: "verifying",
        downloadedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        progress: 1
      })
    );
    expect(primaryBtn.disabled).toBe(true);

    fakePort.emitDisconnect();
    await vi.waitFor(() => {
      expect(primaryBtn.disabled).toBe(false);
    });
    expect(statusBadge.textContent).toBe("下载失败");
    expect(primaryBtn.textContent).toBe("重试下载");
    expect(errorNode.textContent).toContain("下载连接已中断");

    controller.dispose();
  });

  it("已就绪状态展示检测运行按钮，检测后刷新运行后端并在失败时展示错误", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let currentBackend: "wasm" | null = null;
    let currentThreads: number | undefined;
    const onStatus = vi.fn();
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        activeBackend: currentBackend,
        ...(currentThreads !== undefined ? { wasmThreads: currentThreads } : {})
      })
    }));
    const probeModel = vi
      .fn()
      .mockImplementationOnce(async () => {
        currentBackend = "wasm";
        currentThreads = 8;
        return { ok: true, message: "本地自检通过（后端：WASM 多线程 · 8 线程）" };
      })
      .mockImplementationOnce(async () => ({
        ok: false,
        error: "ONNX Runtime 初始化失败"
      }));

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      sendModelOp,
      probeModel
    });

    await controller.refresh();
    const buttons = controller.element.querySelectorAll<HTMLButtonElement>("button.add-property-btn");
    const primaryBtn = buttons[0]!;
    const secondaryBtn = buttons[1]!;
    const backendBadge = controller.element.querySelector<HTMLElement>(".offline-asr-backend")!;
    const noticeNode = controller.element.querySelector<HTMLElement>(".offline-asr-ok")!;
    const errorNode = controller.element.querySelector<HTMLElement>(".offline-asr-err")!;

    expect(primaryBtn.textContent).toBe("删除本地模型");
    expect(secondaryBtn.hidden).toBe(false);
    expect(secondaryBtn.textContent).toBe("检测运行");
    expect(backendBadge.textContent).toBe("待运行检测");

    secondaryBtn.click();
    await vi.waitFor(() => {
      expect(backendBadge.textContent).toBe("WASM 多线程 (CPU · 8 线程)");
    });
    expect(probeModel).toHaveBeenCalledWith(SENSEVOICE_SMALL_INT8_MODEL_ID);
    expect(onStatus).toHaveBeenCalledWith("本地自检通过（后端：WASM 多线程 · 8 线程）");
    expect(noticeNode.textContent).toBe("本地自检通过（后端：WASM 多线程 · 8 线程）");
    expect(noticeNode.hidden).toBe(false);
    expect(noticeNode.parentElement?.classList.contains("offline-asr-act")).toBe(true);
    expect(errorNode.textContent).toBe("");

    secondaryBtn.click();
    await vi.waitFor(() => {
      expect(errorNode.textContent).toBe("ONNX Runtime 初始化失败");
    });
    expect(noticeNode.textContent).toBe("");
    expect(noticeNode.hidden).toBe(true);
    expect(onStatus).toHaveBeenCalledWith("ONNX Runtime 初始化失败", true);

    controller.dispose();
  });

  it("失败态点击备源切换仅给备源按钮挂 aria-busy，主按钮不误标繁忙", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let resolveOrigins: ((res: { ok: boolean }) => void) | undefined;
    const requestOrigins = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { resolveOrigins = resolve; }));
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "status") {
        return {
          ok: true,
          status: makeSnapshot({ phase: "error", sourceId: "modelscope", error: "网络超时" })
        };
      }
      return {
        ok: true,
        status: makeSnapshot({ phase: "downloading", sourceId: msg.sourceId ?? "hf-mirror" })
      };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      requestOrigins,
      sendModelOp
    });

    await controller.refresh();
    const [primaryBtn, secondaryBtn] = Array.from(
      controller.element.querySelectorAll<HTMLButtonElement>("button.add-property-btn")
    );
    expect(primaryBtn?.textContent).toBe("重试下载");
    expect(secondaryBtn?.hidden).toBe(false);

    secondaryBtn!.click();
    expect(secondaryBtn!.getAttribute("aria-busy")).toBe("true");
    expect(primaryBtn!.getAttribute("aria-busy")).toBeNull();
    expect(primaryBtn!.disabled).toBe(true);
    expect(primaryBtn!.textContent).toBe("重试下载");

    resolveOrigins?.({ ok: true });
    await vi.waitFor(() => {
      expect(secondaryBtn!.getAttribute("aria-busy")).toBeNull();
    });
    controller.dispose();
  });

  it("删除 OCR 画面字幕本地模型前弹出危险二次确认，取消不删除、确认才执行", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "delete") {
        return {
          ok: true,
          status: makeSnapshot({
            modelId: OCR_MODEL_ID,
            phase: "not-installed",
            totalBytes: OCR_MODEL_SPEC.totalBytes
          })
        };
      }
      return {
        ok: true,
        status: makeSnapshot({
          modelId: OCR_MODEL_ID,
          phase: "ready",
          installedBytes: OCR_MODEL_SPEC.totalBytes,
          totalBytes: OCR_MODEL_SPEC.totalBytes
        })
      };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      modelId: OCR_MODEL_ID,
      sendModelOp
    });
    await controller.refresh();

    const primaryBtn = controller.element.querySelector<HTMLButtonElement>("button.add-property-btn")!;
    expect(primaryBtn.textContent).toBe("删除本地模型");

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("6.3 MB");
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("重新下载");

    document.querySelector<HTMLButtonElement>(".confirm-dialog-cancel")!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sendModelOp).not.toHaveBeenCalledWith(expect.objectContaining({ op: "delete" }));

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(document.querySelector(".confirm-dialog-confirm-danger")).not.toBeNull();
    });
    document.querySelector<HTMLButtonElement>(".confirm-dialog-confirm-danger")!.click();
    await vi.waitFor(() => {
      expect(sendModelOp).toHaveBeenCalledWith(
        expect.objectContaining({ op: "delete", modelId: OCR_MODEL_ID })
      );
    });

    controller.dispose();
  });

  it("compact 模式渲染同行选源与「下载并识别」，下载完成后自动触发 onDownloadReady 且不暴露删除按钮", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const fakePort = createFakePort();
    const onDownloadReady = vi.fn();
    const onReadyAction = vi.fn();
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    let currentPhase: OfflineModelStatusSnapshot["phase"] = "not-installed";
    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      if (msg.op === "download") {
        currentPhase = "downloading";
        return {
          ok: true,
          status: makeSnapshot({
            modelId: OCR_MODEL_ID,
            phase: currentPhase,
            sourceId: msg.sourceId ?? "modelscope",
            totalBytes: OCR_MODEL_SPEC.totalBytes,
            downloadedBytes: 0,
            progress: 0
          })
        };
      }
      return {
        ok: true,
        status: makeSnapshot({
          modelId: OCR_MODEL_ID,
          phase: currentPhase,
          totalBytes: OCR_MODEL_SPEC.totalBytes
        })
      };
    });

    installProgressRuntime(() => fakePort.port);
    const controller = mountOfflineAsrModelPanel({
      container,
      modelId: OCR_MODEL_ID,
      layout: "compact",
      primaryActionLabel: "下载并识别",
      readyActionLabel: "开始识别",
      onReadyAction,
      onDownloadReady,
      requestOrigins,
      sendModelOp
    });

    expect(controller.element.dataset.layout).toBe("compact");
    expect(controller.element.querySelector(".biliscript-set-row")).toBeNull();
    expect(controller.element.querySelector(".offline-asr-backend")).toBeNull();
    const sourceHost = controller.element.querySelector<HTMLElement>(".offline-model-compact-source")!;
    const primaryBtn = controller.element.querySelector<HTMLButtonElement>(".offline-model-compact-primary")!;
    expect(sourceHost.hidden).toBe(false);
    expect(primaryBtn.textContent).toBe("下载并识别");
    expect(primaryBtn.classList.contains("is-primary")).toBe(true);

    primaryBtn.click();
    await vi.waitFor(() => {
      expect(controller.element.dataset.phase).toBe("downloading");
    });
    expect(sourceHost.hidden).toBe(true);
    expect(primaryBtn.textContent).toBe("取消下载");
    expect(primaryBtn.classList.contains("is-primary")).toBe(false);

    fakePort.emit(
      makeSnapshot({
        modelId: OCR_MODEL_ID,
        phase: "ready",
        installedBytes: OCR_MODEL_SPEC.totalBytes,
        totalBytes: OCR_MODEL_SPEC.totalBytes,
        downloadedBytes: OCR_MODEL_SPEC.totalBytes,
        progress: 1
      })
    );

    expect(onDownloadReady).toHaveBeenCalledTimes(1);
    expect(primaryBtn.textContent).toBe("开始识别");
    expect(primaryBtn.dataset.tone).toBeUndefined();

    primaryBtn.click();
    expect(onReadyAction).toHaveBeenCalledTimes(1);

    controller.dispose();
  });
});
