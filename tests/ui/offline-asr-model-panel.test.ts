// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC
} from "../../extension/asr/offline-model-registry.js";
import type {
  OfflineAsrModelMessage,
  OfflineAsrModelResponse,
  OfflineModelStatusSnapshot
} from "../../extension/asr/offline-model-protocol.js";
import { contentEventBus } from "../../extension/shared/content-event-bus.js";
import { mountOfflineAsrModelPanel } from "../../extension/ui/offline-asr-model-panel.js";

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

function createFakePort() {
  const messageListeners: Array<(msg: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const disconnect = vi.fn(() => {
    disconnectListeners.forEach((fn) => fn());
  });
  const port = {
    name: "offline-asr-model-progress",
    postMessage: vi.fn(),
    disconnect,
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => messageListeners.push(fn)
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.push(fn)
    }
  } as unknown as chrome.runtime.Port;

  return {
    port,
    disconnect,
    emit(status: OfflineModelStatusSnapshot) {
      messageListeners.forEach((fn) => fn({ type: "status", status }));
    },
    emitDisconnect() {
      disconnectListeners.forEach((fn) => fn());
    }
  };
}

describe("设置页离线模型管理面板（ui/offline-asr-model-panel）", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.head.innerHTML = "";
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
      sendModelOp,
      connectProgressPort: () => null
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

    const controller = mountOfflineAsrModelPanel({
      container,
      requestOrigins,
      sendModelOp,
      connectProgressPort: () => fakePort.port
    });

    const buttons = controller.element.querySelectorAll<HTMLButtonElement>("button.add-property-btn");
    const primaryBtn = buttons[0]!;
    const secondaryBtn = buttons[1]!;
    const statusBadge = controller.element.querySelector<HTMLElement>(".offline-asr-status")!;
    const progressBar = controller.element.querySelector<HTMLElement>(".offline-asr-bar")!;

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
    expect(secondaryBtn.textContent).toContain("HuggingFace");

    secondaryBtn.click();
    await vi.waitFor(() => {
      expect(requestOrigins).toHaveBeenLastCalledWith([
        "https://huggingface.co/*",
        "https://*.hf.co/*",
        "https://*.huggingface.co/*"
      ]);
    });
    const lastDownload = sentOps[sentOps.length - 1];
    expect(lastDownload).toMatchObject({
      type: "offline-asr-model",
      op: "download",
      sourceId: "huggingface"
    });

    controller.dispose();
  });

  it("展示实际运行后端并在切换强制 WASM 开关时发送 set-force-wasm 消息", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const sentOps: OfflineAsrModelMessage[] = [];
    const onStatus = vi.fn();
    let currentForceWasm = false;
    let currentBackend: "webgpu" | "wasm" | null = "webgpu";

    const sendModelOp = vi.fn(async (msg: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> => {
      sentOps.push(msg);
      if (msg.op === "set-force-wasm") {
        currentForceWasm = Boolean(msg.forceWasm);
        currentBackend = null;
      }
      return {
        ok: true,
        status: makeSnapshot({
          phase: "ready",
          installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
          activeBackend: currentBackend,
          forceWasm: currentForceWasm
        })
      };
    });

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      sendModelOp,
      connectProgressPort: () => null
    });

    const backendBadge = controller.element.querySelector<HTMLElement>(".offline-asr-backend")!;
    const forceToggle = controller.element.querySelector<HTMLInputElement>(".offline-asr-force-wasm")!;
    const forceThumb = controller.element.querySelector<HTMLElement>(".offline-asr-force-wasm ~ .biliscript-toggle-track .biliscript-toggle-thumb")!;
    expect(backendBadge.textContent).toBe("待运行检测");
    expect(forceToggle.checked).toBe(false);
    expect(forceToggle.dataset.toggleSwitchInitialized).toBe("1");
    expect(forceThumb.style.transform).toBe("none");

    await controller.refresh();
    expect(backendBadge.textContent).toBe("WebGPU");
    expect(backendBadge.dataset.backend).toBe("webgpu");

    forceToggle.checked = true;
    forceToggle.dispatchEvent(new Event("change"));
    await vi.waitFor(() => {
      expect(backendBadge.textContent).toBe("待运行检测");
    });
    expect(sentOps.some((m) => m.op === "set-force-wasm" && m.forceWasm === true)).toBe(true);
    expect(forceToggle.checked).toBe(true);
    expect(onStatus).toHaveBeenCalledWith("已切换为强制 WASM（CPU）后端");

    currentBackend = "wasm";
    await controller.refresh();
    expect(backendBadge.textContent).toBe("WASM (CPU)");
    expect(backendBadge.dataset.backend).toBe("wasm");
    await vi.waitFor(() => {
      expect(forceThumb.style.transform).toBe("translateX(16px)");
    });

    controller.dispose();
  });

  it("收到测试探活事件后自动刷新运行后端，且 dispose 后解绑监听", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    let currentBackend: "webgpu" | "wasm" | null = null;
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        activeBackend: currentBackend
      })
    }));

    const controller = mountOfflineAsrModelPanel({
      container,
      sendModelOp,
      connectProgressPort: () => null
    });

    const backendBadge = controller.element.querySelector<HTMLElement>(".offline-asr-backend")!;
    expect(backendBadge.textContent).toBe("待运行检测");

    currentBackend = "webgpu";
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      source: "probe"
    });
    await vi.waitFor(() => {
      expect(backendBadge.textContent).toBe("WebGPU");
    });
    expect(backendBadge.dataset.backend).toBe("webgpu");

    const callsBeforeDispose = sendModelOp.mock.calls.length;
    controller.dispose();
    contentEventBus.emit("offline-asr:status-changed", {
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      source: "probe"
    });
    await Promise.resolve();
    expect(sendModelOp).toHaveBeenCalledTimes(callsBeforeDispose);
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

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      requestOrigins,
      sendModelOp,
      connectProgressPort: () => fakePort.port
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
    let currentBackend: "webgpu" | "wasm" | null = null;
    const onStatus = vi.fn();
    const sendModelOp = vi.fn(async (): Promise<OfflineAsrModelResponse> => ({
      ok: true,
      status: makeSnapshot({
        phase: "ready",
        installedBytes: SENSEVOICE_SMALL_INT8_SPEC.totalBytes,
        activeBackend: currentBackend
      })
    }));
    const probeModel = vi
      .fn()
      .mockImplementationOnce(async () => {
        currentBackend = "webgpu";
        return { ok: true, message: "离线模型就绪（WebGPU）" };
      })
      .mockImplementationOnce(async () => ({
        ok: false,
        error: "ONNX Runtime 初始化失败"
      }));

    const controller = mountOfflineAsrModelPanel({
      container,
      onStatus,
      sendModelOp,
      probeModel,
      connectProgressPort: () => null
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
      expect(backendBadge.textContent).toBe("WebGPU");
    });
    expect(probeModel).toHaveBeenCalledWith(SENSEVOICE_SMALL_INT8_MODEL_ID);
    expect(onStatus).toHaveBeenCalledWith("离线模型就绪（WebGPU）");
    expect(noticeNode.textContent).toBe("离线模型就绪（WebGPU）");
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
});
