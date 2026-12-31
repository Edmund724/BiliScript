// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCR_MODEL_ID } from "@biliscript/core/settings/ocr-model";
import { createFakeChromePort } from "../helpers/fake-chrome-port.js";
import { resetModuleState } from "../setup.js";

const CONNECT_FAILURE = "离屏端口 bili-picture-subtitles 在活性确认前断开，已重试 1 次仍失败，请稍后重试";

type SendMessageImpl = (message: unknown, callback?: (response?: unknown) => void) => unknown;

function modelStatus() {
  return {
    ok: true,
    status: {
      modelId: OCR_MODEL_ID,
      phase: "ready",
      sourceId: "modelscope",
      installedBytes: 0,
      totalBytes: 0,
      downloadedBytes: 0,
      currentFile: "",
      progress: 1,
      speedBytesPerSec: 0
    }
  };
}

function playurlData() {
  return {
    ok: true,
    data: {
      code: 0,
      data: {
        dash: {
          video: [{
            id: 64,
            baseUrl: "https://upos-sz-test.bilivideo.com/video.mp4",
            codecid: 7,
            width: 1280,
            height: 720
          }]
        }
      }
    }
  };
}

function runtimeReply(message: unknown): unknown {
  const type = (message as { type?: string } | null)?.type;
  if (type === "ensure-offscreen") return { ok: true, ensured: true };
  if (type === "offload-task") return { ok: true, ruleId: "rule-1" };
  if (type === "offline-asr-model") return modelStatus();
  if (type === "fetch-json") return playurlData();
  return { ok: true };
}

function installRuntime(connect?: (info: { name: string }) => chrome.runtime.Port): void {
  const sendMessage = vi.fn((message: unknown, callback?: (response?: unknown) => void) => {
    const reply = runtimeReply(message);
    callback?.(reply);
    return reply;
  });
  Object.assign(chrome.runtime, { sendMessage, connect: connect ?? vi.fn() });
}

function setupClip(clipState: import("@biliscript/reader/state/page-state").ClipState): void {
  clipState.setSite("bilibili");
  clipState.setContentKind("ugc");
  clipState.setIsPreview(false);
  clipState.setBvid("BV1failure001");
  clipState.setCid("4001");
  clipState.setFetchRunId(3);
  clipState.setVideoDuration(10);
  clipState.setSubtitleFetchState("empty");
  clipState.setSubtitles([]);
  clipState.setSelectedSubtitleId("");
  clipState.setRawSubtitleBody([]);
  clipState.setSubtitleBody([]);
}

async function loadOcr() {
  const [pageState, task, controls] = await Promise.all([
    import("@biliscript/reader/state/page-state"),
    import("../../apps/extension/src/ocr/task.js"),
    import("../../apps/extension/src/ocr/controls.js")
  ]);
  return { pageState, task, controls };
}

function renderTaskText(controls: Awaited<ReturnType<typeof loadOcr>>["controls"]): string {
  const container = document.createElement("div");
  controls.renderOcrTask(container);
  return container.querySelector('[role="status"]')?.textContent ?? "";
}

beforeEach(() => {
  resetModuleState();
});

afterEach(() => {
  vi.doUnmock("../../apps/extension/src/ocr/compare-speech.js");
});

describe("画面字幕识别失败时的可读原因", () => {
  it("离屏端口重试耗尽后，失败状态和控件文本保留连接器错误原因", async () => {
    let attempts = 0;
    installRuntime(info => {
      attempts += 1;
      const port = createFakeChromePort({ name: info.name });
      queueMicrotask(() => port.emitDisconnect());
      return port;
    });
    const { pageState, task, controls } = await loadOcr();
    setupClip(pageState.clipState);

    const outcome = await task.startOcr(true, "detect");

    expect(outcome).toBe("skip");
    expect(attempts).toBe(2);
    expect(task.ocrState().phase).toEqual({ kind: "failed", target: "detect", error: CONNECT_FAILURE });
    expect(renderTaskText(controls)).toBe("画面字幕识别失败：" + CONNECT_FAILURE);
  });
});

describe("语音评审失败时的可读原因", () => {
  it("语音模式失败状态和控件文本保留识别失败原因", async () => {
    installRuntime();
    vi.doMock("../../apps/extension/src/ocr/compare-speech.js", () => ({
      compareSpeech: async () => ({ kind: "failed", error: "本机语音模型初始化失败" }),
      modelReady: async () => true
    }));
    const { pageState, task, controls } = await loadOcr();
    setupClip(pageState.clipState);
    pageState.clipState.setSubtitleFetchState("ready");
    pageState.clipState.setSubtitles([{ id: "ocr-1", lan: "zh", subtitleUrl: "", origin: "ocr" }]);
    pageState.clipState.setSelectedSubtitleId("ocr-1");
    pageState.clipState.setRawSubtitleBody([{ from: 0, to: 2, content: "你" }]);

    const outcome = await task.startOcr(true, "gaps");

    expect(outcome).toBe("skip");
    expect(task.ocrState().phase).toEqual({
      kind: "speech",
      mode: "gaps",
      status: "failed",
      error: "本机语音模型初始化失败"
    });
    expect(renderTaskText(controls)).toBe("语音补缺失败：本机语音模型初始化失败");
  });
});
