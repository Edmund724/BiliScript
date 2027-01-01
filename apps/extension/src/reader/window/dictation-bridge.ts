import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import { DICTATION_MAX_SECONDS } from "@biliscript/core/asr/dictation";
import { isLiveCompanionActive } from "../../live/live-companion-session.js";
import { consumeRuntimeLastError } from "../../shared/messaging.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { clipState } from "@biliscript/reader/state/page-state";
import { computeCurrentClipSignature } from "../../bilibili/video-id-shared.js";
import { SIDE_PANEL_PAGE_PATH } from "../../shared/side-panel-protocol.js";
import { getSidePanelBridgeRuntime } from "../../shared/side-panel-runtime-hooks.js";
import { isSidePanelOpenForTab } from "../../shared/side-panel-page-state.js";
import { MIC_LOST, recordOnVideoPage, type CaptureUpdate } from "../chat/dictation-capture.js";

const PORT = "biliscript-dictation";

export function bindSidePanelMicrophone(signal: AbortSignal, hasPageReader: () => boolean): void {
  if (typeof chrome === "undefined" || !chrome.runtime?.onConnect) return;
  const onConnect = (port: chrome.runtime.Port) => {
    if (port.name !== PORT) return;
    if (port.sender?.id !== chrome.runtime.id ||
        port.sender?.url?.split(/[?#]/)[0] !== chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH) ||
        !(isSidePanelOpenForTab() || hasPageReader())) {
      port.disconnect();
      return;
    }
    const controller = new AbortController();
    const close = () => {
      controller.abort();
      signal.removeEventListener("abort", close);
      port.disconnect();
    };
    port.onDisconnect.addListener(close);
    signal.addEventListener("abort", close, { once: true });
    let finish: (() => void) | undefined;
    const post = (payload: unknown) => {
      if (controller.signal.aborted) return;
      try {
        port.postMessage(payload);
      } catch {
        close();
      }
    };
    port.onMessage.addListener(message => {
      if (message === "finish" && finish) {
        finish();
        return;
      }
      if (finish || !isRecord(message) || message.kind !== "record" ||
          !message.clip || message.clip !== (clipState.currentClipSignature || computeCurrentClipSignature()) ||
          typeof message.maxSeconds !== "number" || !Number.isInteger(message.maxSeconds) ||
          message.maxSeconds <= 0 || message.maxSeconds > DICTATION_MAX_SECONDS) {
        close();
        return;
      }
      try {
        finish = recordOnVideoPage(message.maxSeconds, controller.signal, isLiveCompanionActive, update => {
          if (update.kind !== "clip") {
            post(update);
            return;
          }
          void update.audio.arrayBuffer().then(buffer =>
            post({ kind: "clip", audio: bytesToBase64(new Uint8Array(buffer)) })
          ).catch(close);
        });
      } catch (error) {
        post({ kind: "error", message: getErrorMessage(error, MIC_LOST) });
      }
    });
  };
  chrome.runtime.onConnect.addListener(onConnect);
  signal.addEventListener("abort", () => chrome.runtime.onConnect.removeListener(onConnect), { once: true });
}

export function recordDictation(
  maxSeconds: number,
  signal: AbortSignal,
  notify: (update: CaptureUpdate) => void
): () => void {
  const bridge = getSidePanelBridgeRuntime();
  if (!bridge) return recordOnVideoPage(maxSeconds, signal, isLiveCompanionActive, notify);
  const port = chrome.tabs.connect(bridge.tabId, { name: PORT, frameId: 0 });
  const close = () => {
    signal.removeEventListener("abort", close);
    port.disconnect();
  };
  signal.addEventListener("abort", close, { once: true });
  port.onDisconnect.addListener(() => {
    consumeRuntimeLastError();
    signal.removeEventListener("abort", close);
    if (!signal.aborted) notify({ kind: "error", message: "视频页连接已中断，请刷新视频页后重试" });
  });
  port.onMessage.addListener(message => {
    if (signal.aborted || !isRecord(message)) return;
    if (message.kind === "sample" && typeof message.elapsed === "number" && typeof message.level === "number") {
      notify({ kind: "sample", elapsed: message.elapsed, level: message.level });
      return;
    }
    close();
    if (message.kind === "clip" && typeof message.audio === "string") {
      notify({ kind: "clip", audio: new Blob([base64ToBytes(message.audio)]) });
    } else {
      notify({ kind: "error", message: typeof message.message === "string" ? message.message : MIC_LOST });
    }
  });
  port.postMessage({ kind: "record", clip: clipState.currentClipSignature, maxSeconds });
  return () => port.postMessage("finish");
}
