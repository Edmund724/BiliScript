import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn, registerDebugGate } from "@biliscript/core/shared/logging";
import { consumeRuntimeLastError, safePostMessage, sendRuntimeMessage } from "../shared/messaging.js";
import { createOffscreenLifetime, type OffscreenCloseRequest } from "./offscreen-lifecycle.js";
import {
  ASR_DECODE_PORT_NAME, ASR_DECODE_ACTION, ASR_PROBE_ACTION, ASR_MSG_ERROR, ASR_MSG_PROBE_RESULT, DICTATION_PORT
} from "../asr/protocol.js";
import { createSubtitleBodySlot } from "./offscreen-subtitle-slot.js";
import { attachOffscreenChatPort, type AttachOffscreenChatPortDeps } from "./offscreen-chat-port.js";
import { createGeneralSessionHost } from "./offscreen-general-session.js";
import { GENERAL_SESSION_PORT } from "../general/session-protocol.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { OFFSCREEN_CHAT_PORT_NAME } from "../chat/protocol.js";
import { MOSS_LIVE_PORT_NAME } from "../live/moss-live-protocol.js";
import { attachMossLivePort } from "../live/offscreen-moss-port.js";
import { PROVIDER_HTTP_OFFSCREEN_PORT_NAME, attachProviderHttpPort } from "../core/provider-http-offscreen.js";
import { isPlayurlRestrictedError } from "../asr/audio-source.js";
import { LIVE_CAPTION_PORT } from "../asr/live-caption-protocol.js";
import { OCR_PORT } from "../ocr/protocol.js";
import { SAMBERT_PORT } from "../tts/sambert-protocol.js";
import { runSambertPort } from "../tts/sambert-offscreen.js";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOffscreenOfflineAsrModelMessage
} from "../asr/offline-model-protocol.js";
import type { BiliContentKind } from "@biliscript/reader/shared/site";
import { serializeBridgeErrorFields } from "../agent-bridge/error-meta.js";
import type {
  AgentBridgeOffscreenAsrMessage,
  AgentBridgeOffscreenCollectionsMessage,
  AgentBridgeOffscreenFrameMessage
} from "../agent-bridge/protocol.js";
import type { AgentBridgeEnabledChangedBroadcast } from "../shared/messaging-protocol.js";

type AgentBridgeOffscreenAsrRequest = AgentBridgeOffscreenAsrMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBiliContentKind(value: unknown): value is BiliContentKind {
  return value === "ugc" || value === "bangumi" || value === "cheese";
}

function isAgentBridgeOffscreenFrameMessage(value: unknown): value is AgentBridgeOffscreenFrameMessage {
  if (!isRecord(value) || value.type !== "agent-bridge-offscreen-frame") {
    return false;
  }
  if (typeof value.bvid !== "string" || typeof value.cid !== "string") {
    return false;
  }
  if (value.contentKind !== undefined && !isBiliContentKind(value.contentKind)) {
    return false;
  }
  if (value.aid !== undefined && typeof value.aid !== "string") {
    return false;
  }
  if (value.epId !== undefined && typeof value.epId !== "string") {
    return false;
  }
  if (value.targetTime !== undefined && typeof value.targetTime !== "number") {
    return false;
  }
  if (value.spanSeconds !== undefined && typeof value.spanSeconds !== "number") {
    return false;
  }
  if (
    value.times !== undefined &&
    (!Array.isArray(value.times) || !value.times.every((item) => typeof item === "number"))
  ) {
    return false;
  }
  if (value.detail !== undefined && value.detail !== "low" && value.detail !== "high") {
    return false;
  }
  if (
    value.mode !== undefined &&
    value.mode !== "single" &&
    value.mode !== "storyboard" &&
    value.mode !== "slides" &&
    value.mode !== "peaks"
  ) {
    return false;
  }
  if (value.durationSec !== undefined && typeof value.durationSec !== "number") {
    return false;
  }
  return true;
}

function isOptionalVideoMeta(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    (value.title === undefined || typeof value.title === "string") &&
    (value.description === undefined || typeof value.description === "string")
  );
}

function isAgentBridgeOffscreenAsrMessage(value: unknown): value is AgentBridgeOffscreenAsrRequest {
  return (
    isRecord(value) &&
    value.type === "agent-bridge-offscreen-asr" &&
    typeof value.bvid === "string" &&
    (value.realBvid === undefined || typeof value.realBvid === "string") &&
    typeof value.cid === "string" &&
    (value.trigger === undefined || value.trigger === "auto" || value.trigger === "manual") &&
    (value.contentKind === undefined || isBiliContentKind(value.contentKind)) &&
    (value.aid === undefined || typeof value.aid === "string") &&
    (value.epId === undefined || typeof value.epId === "string") &&
    (value.expectedDurationSec === undefined || typeof value.expectedDurationSec === "number") &&
    (value.isPreviewHint === undefined || typeof value.isPreviewHint === "boolean") &&
    isOptionalVideoMeta(value.videoMeta)
  );
}

function isAgentBridgeOffscreenCollectionsMessage(
  value: unknown
): value is AgentBridgeOffscreenCollectionsMessage {
  return (
    isRecord(value) &&
    value.type === "agent-bridge-offscreen-collections" &&
    isRecord(value.options)
  );
}

function isAgentBridgeEnabledChangedBroadcast(
  value: unknown
): value is AgentBridgeEnabledChangedBroadcast {
  return (
    isRecord(value) &&
    value.type === "agent-bridge-enabled-changed" &&
    typeof value.enabled === "boolean"
  );
}

let debugGateEnabled = false;
let agentBridgeEnabledHint: boolean | null = null;
registerDebugGate(() => debugGateEnabled);

chrome.runtime.onMessage.addListener((rawMessage: unknown) => {
  if (!isRecord(rawMessage)) return false;
  if (rawMessage.type === "debug-log-gate-changed") {
    debugGateEnabled = Boolean(rawMessage.enabled);
  } else if (isAgentBridgeEnabledChangedBroadcast(rawMessage)) {
    const enabled = rawMessage.enabled;
    agentBridgeEnabledHint = enabled;
    if (!enabled && mcpGatewayLoader.isLoaded()) {
      void mcpGatewayLoader
        .load()
        .then((gateway) => gateway.clear())
        .catch(() => {});
    }
  } else if (rawMessage.type === "offscreen-bilibili-tabs-empty") {
    lifetime.notifyAllBilibiliTabsClosed();
  }
  return false;
});

chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
  if (isAgentBridgeOffscreenFrameMessage(rawMessage)) {
    const message = rawMessage;
    void lifetime.withTask(
      async () => {
        try {
          const { captureAgentBridgeFrames } = await import("../agent-bridge/offscreen-frame-runtime.js");
          sendResponse({
            ok: true,
            result: await captureAgentBridgeFrames({
              bvid: message.bvid,
              cid: message.cid,
              ...(message.contentKind !== undefined ? { contentKind: message.contentKind } : {}),
              ...(message.aid !== undefined ? { aid: message.aid } : {}),
              ...(message.epId !== undefined ? { epId: message.epId } : {}),
              ...(message.targetTime !== undefined ? { targetTime: message.targetTime } : {}),
              ...(message.times !== undefined ? { times: message.times } : {}),
              ...(message.spanSeconds !== undefined ? { spanSeconds: message.spanSeconds } : {}),
              ...(message.detail !== undefined ? { detail: message.detail } : {}),
              ...(message.mode !== undefined ? { mode: message.mode } : {}),
              ...(message.durationSec !== undefined ? { durationSec: message.durationSec } : {}),
              ...(message.peakItems !== undefined ? { peakItems: message.peakItems } : {})
            })
          });
        } catch (error) {
          sendResponse({ ok: false, ...serializeBridgeErrorFields(error) });
        }
      },
      { heavy: true }
    );
    return true;
  }
  if (isAgentBridgeOffscreenAsrMessage(rawMessage)) {
    const message = rawMessage;
    void lifetime.withTask(
      async () => {
        try {
          const [handlers, { runAgentBridgeOffscreenAsr }] = await Promise.all([
            asrHandlerLoader.load(),
            import("../agent-bridge/offscreen-asr.js")
          ]);
          const items = await withRecognitionActivity(() => runAgentBridgeOffscreenAsr(
            {
              bvid: message.bvid,
              ...(message.realBvid !== undefined ? { realBvid: message.realBvid } : {}),
              cid: message.cid,
              ...(message.trigger ? { trigger: message.trigger } : {}),
              ...(message.contentKind !== undefined ? { contentKind: message.contentKind } : {}),
              ...(message.aid !== undefined ? { aid: message.aid } : {}),
              ...(message.epId !== undefined ? { epId: message.epId } : {}),
              ...(message.expectedDurationSec !== undefined
                ? { expectedDurationSec: message.expectedDurationSec }
                : {}),
              ...(message.isPreviewHint !== undefined ? { isPreviewHint: message.isPreviewHint } : {}),
              ...(message.videoMeta !== undefined ? { videoMeta: message.videoMeta } : {})
            },
            handlers.decode
          ));
          sendResponse({ ok: true, items });
        } catch (error) {
          const reason = isPlayurlRestrictedError(error)
            ? error.noSubtitleReason
            : isRecord(error) && typeof error.reason === "string"
              ? error.reason
              : undefined;
          sendResponse({
            ok: false,
            ...serializeBridgeErrorFields(error),
            ...(reason ? { reason } : {})
          });
        }
      },
      { heavy: true }
    );
    return true;
  }
  if (isAgentBridgeOffscreenCollectionsMessage(rawMessage)) {
    const message = rawMessage;
    void lifetime.withTask(async () => {
      try {
        const [{ queryBiliCollections }, { bgFetchJson }] = await Promise.all([
          import("@biliscript/core/bilibili/collections-api"),
          import("../bilibili/bg-transport.js")
        ]);
        sendResponse({
          ok: true,
          result: await queryBiliCollections(bgFetchJson, message.options)
        });
      } catch (error) {
        sendResponse({ ok: false, ...serializeBridgeErrorFields(error) });
      }
    });
    return true;
  }
  if (isOffscreenOfflineAsrModelMessage(rawMessage)) {
    const message = rawMessage;
    void lifetime.withTask(async () => {
      try {
        const runtime = await offlineAsrRuntimeLoader.load();
        sendResponse(await runtime.modelRuntime.handleMessage(message));
      } catch (error) {
        sendResponse({ ok: false, error: getErrorMessage(error) });
      }
    });
    return true;
  }
  return false;
});

void (async () => {
  try {
    const resp = await sendRuntimeMessage({ type: "get-debug-log-gate" });
    if (resp?.ok) {
      debugGateEnabled = Boolean(resp.enabled);
    }
  } catch {
  }
})();

const subtitleSlot = createSubtitleBodySlot({
  onEvict: () => {
    if (!ladderLoader.isLoaded()) {
      return;
    }
    void ladderLoader
      .load()
      .then((mod) => {
        mod.clearL0Bm25Cache?.();
      })
      .catch(() => {});
  }
});

const lifetime = createOffscreenLifetime({
  closeSelf: (request) => {
    void requestSelfClose(request);
  }
});

async function withRecognitionActivity<T>(run: () => Promise<T>): Promise<T> {
  if (typeof __BILISCRIPT_TARGET__ !== "string" || __BILISCRIPT_TARGET__ !== "firefox") {
    return run();
  }
  const timer = setInterval(() => {
    void sendRuntimeMessage({ type: "offscreen-asr-active" }).catch(() => {});
  }, 5_000);
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

const asrHandlerDeps = {
  onTaskTerminal: lifetime.noteAsrTerminal,
  loadOfflineRuntime: () => offlineAsrRuntimeLoader.load(),
  loadSileroVadRunner: () => sileroVadRunnerLoader.load()
};

const asrHandlerLoader = createLazyLoader(async () => {
  const { createAsrDecodeHandler, createAsrProbeHandler, handleDictation } = await import("./offscreen-asr.js");
  const deps = asrHandlerDeps;
  return {
    decode: createAsrDecodeHandler(deps),
    async dictate(task: unknown, port: chrome.runtime.Port) {
      try {
        if (!isRecord(task) || !(task.signal instanceof AbortSignal)) return;
        const result = await handleDictation(task.recording, task.signal, deps.loadOfflineRuntime);
        if (!task.signal.aborted) safePostMessage(port, result);
      } finally {
        lifetime.noteAsrTerminal(port);
      }
    },
    probe: createAsrProbeHandler(deps)
  };
});

const mossLiveLoader =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? null
    : createLazyLoader(async () => {
        const { OffscreenMossLiveClient } = await import("../live/offscreen-moss-client.js");
        return OffscreenMossLiveClient;
      });

const geminiLiveLoader =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? null
    : createLazyLoader(async () => {
        const { OffscreenGeminiLiveClient } = await import("../live/offscreen-gemini-live-client.js");
        return OffscreenGeminiLiveClient;
      });

const onnxRuntimeManagerLoader = createLazyLoader(async () => {
  const { createOnnxRuntimeManager } = await import("../asr/onnx-runtime-manager.js");
  return createOnnxRuntimeManager({
    onActiveSessionsChanged: (active) => lifetime.setIdleHold(active)
  });
});

const sileroVadRunnerLoader = createLazyLoader(async () => {
  const [{ createSileroVadRunner }, runtimeManager] = await Promise.all([
    import("../asr/silero-vad.js"),
    onnxRuntimeManagerLoader.load()
  ]);
  return createSileroVadRunner({ runtimeManager });
});

const offlineAsrRuntimeLoader = createLazyLoader(async () => {
  const [{ createOffscreenOfflineAsrRuntime }, runtimeManager] = await Promise.all([
    import("../asr/offscreen-offline-asr-runtime.js"),
    onnxRuntimeManagerLoader.load()
  ]);
  return createOffscreenOfflineAsrRuntime({
    withTask: (run, options) => lifetime.withTask(() => withRecognitionActivity(run), options),
    runtimeManager
  });
});

const crossVideoLoader = createLazyLoader(async () => {
  const mod = await import("./offscreen-cross-video.js");
  return mod.buildOffscreenCrossVideoRuntime;
});

const ladderLoader = createLazyLoader(async () => {
  const mod = await import("../ai/ladder.js");
  return {
    runLadderChat: mod.runLadderChat,
    runConversationCompaction:
      Object.prototype.hasOwnProperty.call(mod, "runConversationCompaction") &&
      typeof mod.runConversationCompaction === "function"
        ? mod.runConversationCompaction
        : undefined,
    clearL0Bm25Cache:
      Object.prototype.hasOwnProperty.call(mod, "clearL0Bm25Cache") &&
      typeof mod.clearL0Bm25Cache === "function"
        ? mod.clearL0Bm25Cache
        : undefined
  };
});

const externalUrlToolLoader = createLazyLoader(async () => {
  const [toolMod, bridgeMod, searchMod] = await Promise.all([
    import("../ai/external-url-tool.js"),
    import("../agent-bridge/host-client.js"),
    import("../search/search-runtime.js")
  ]);
  return {
    createReadExternalUrlToolDescriptor: toolMod.createReadExternalUrlToolDescriptor,
    bridgeClient: bridgeMod.createRuntimeAgentBridgeHostClient(),
    resolveWebSearchRuntime: searchMod.resolveWebSearchRuntime
  };
});

const mcpGatewayLoader = createLazyLoader(async () => {
  const [{ createMcpToolsGatewayManager }, { createRuntimeAgentBridgeHostClient }] = await Promise.all([
    import("../ai/mcp-tools-gateway.js"),
    import("../agent-bridge/host-client.js")
  ]);
  return createMcpToolsGatewayManager({
    hostClient: createRuntimeAgentBridgeHostClient()
  });
});

let generalSessions: ReturnType<typeof createGeneralSessionHost> | undefined;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === SAMBERT_PORT) {
    if (port.sender?.id !== chrome.runtime.id || port.sender.tab) {
      port.disconnect();
      return;
    }
    lifetime.trackPort(port);
    void withRecognitionActivity(() => runSambertPort(port));
    return;
  }
  if (port.name === LIVE_CAPTION_PORT) {
    lifetime.trackAsrPort(port);
    const task = new AbortController();
    port.onDisconnect.addListener(() => task.abort());
    void withRecognitionActivity(async () => {
      try {
        const { runLiveCaption } = await import("../asr/live-caption.js");
        if (!task.signal.aborted) {
          await runLiveCaption(port, task.signal, () => offlineAsrRuntimeLoader.load(), () => sileroVadRunnerLoader.load());
        }
      } catch {
        if (!task.signal.aborted) {
          safePostMessage(port, { kind: "failed", message: "直播语音识别中断，请重新开启字幕。" });
        }
      } finally {
        lifetime.noteAsrTerminal(port);
      }
    });
    return;
  }
  if (port.name === OCR_PORT) {
    lifetime.trackPort(port);
    const task = new AbortController();
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      task.abort();
    });
    void (async () => {
      try {
        const [ocr, runtime] = await Promise.all([import("../ocr/offscreen.js"), onnxRuntimeManagerLoader.load()]);
        if (!task.signal.aborted) {
          ocr.attachOcr(port, runtime, task.signal, withRecognitionActivity, () => offlineAsrRuntimeLoader.load());
        }
      } catch {
        safePostMessage(port, { kind: "failed" });
      }
    })();
    return;
  }
  if (port.name === DICTATION_PORT) {
    lifetime.trackAsrPort(port);
    const task = new AbortController();
    port.onDisconnect.addListener(() => task.abort());
    const onRecording = (recording: unknown) => {
      port.onMessage.removeListener(onRecording);
      void dispatchAsrTask("dictate", { recording, signal: task.signal }, port);
    };
    port.onMessage.addListener(onRecording);
    return;
  }
  if (port.name === ASR_DECODE_PORT_NAME) {
    lifetime.trackAsrPort(port);
    port.onMessage.addListener((rawMsg) => {
      if (!isRecord(rawMsg)) return;
      if (rawMsg.action === ASR_PROBE_ACTION) {
        dispatchAsrTask("probe", rawMsg.task || {}, port);
        return;
      }
      if (rawMsg.action !== ASR_DECODE_ACTION) return;
      dispatchAsrTask("decode", rawMsg.task || {}, port);
    });
    return;
  }
  if (port && port.name === PROVIDER_HTTP_OFFSCREEN_PORT_NAME) {
    lifetime.trackPort(port);
    attachProviderHttpPort(port);
    return;
  }
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    port &&
    port.name === MOSS_LIVE_PORT_NAME &&
    mossLiveLoader &&
    geminiLiveLoader
  ) {
    const loadGemini = geminiLiveLoader;
    const loadMoss = mossLiveLoader;
    lifetime.trackMediaPort(port);
    attachMossLivePort(port, {
      loadClient: async (providerType) => {
        if (providerType === "gemini-live") {
          const GeminiClientClass = await loadGemini.load();
          return (opts) => new GeminiClientClass(opts);
        }
        const MossClientClass = await loadMoss.load();
        return (opts) => new MossClientClass(opts);
      },
      postMessage: safePostMessage
    });
    return;
  }

  if (port.name === OFFLINE_ASR_MODEL_PORT_NAME) {
    let disconnected = false;
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      disconnected = true;
    });
    void offlineAsrRuntimeLoader
      .load()
      .then((runtime) => {
        if (disconnected) return;
        runtime.modelRuntime.attachProgressPort(port);
      })
      .catch((error) => {
        logWarn("[BILISCRIPT] offscreen offline ASR progress port attach failed", {
          error: getErrorMessage(error)
        });
        try {
          port.disconnect();
        } catch {
        }
      });
    return;
  }

  if (port?.name === GENERAL_SESSION_PORT) {
    generalSessions ??= createGeneralSessionHost(lifetime, chatPortDeps());
    generalSessions.attach(port);
    return;
  }
  if (!port || port.name !== OFFSCREEN_CHAT_PORT_NAME) {
    return;
  }
  lifetime.trackPort(port);
  attachOffscreenChatPort(port, chatPortDeps());
});

function chatPortDeps(): AttachOffscreenChatPortDeps {
  return {
    subtitleSlot,
    withTask: (run) => lifetime.withTask(run),
    loadLadder: async () => (await ladderLoader.load()).runLadderChat,
    loadCompaction: async () => {
      const fn = (await ladderLoader.load()).runConversationCompaction;
      if (!fn) {
        throw new Error("对话摘要压缩模块未加载");
      }
      return fn;
    },
    resolveExtraTools: async ({ msg, provider, signal, webSearchEnabled, webSearch, onNotice }) => {
      const { createReadExternalUrlToolDescriptor, bridgeClient, resolveWebSearchRuntime } =
        await externalUrlToolLoader.load();
      const descriptors = [
        createReadExternalUrlToolDescriptor({
          bridgeClient,
          resolveFallbackSearch: async () => {
            if (!webSearchEnabled || msg.webSearchEnabled !== true) {
              return null;
            }
            if (webSearch && !webSearch.nativeOnly) {
              return webSearch.executeSearch;
            }
            const resolved = await resolveWebSearchRuntime({ signal, provider });
            if (resolved.runtime && !resolved.runtime.nativeOnly) {
              return resolved.runtime.executeSearch;
            }
            return null;
          }
        })
      ];
      const isUserTurn = !msg.turnKind || msg.turnKind === "user";
      if (!isUserTurn) {
        return descriptors;
      }
      const selection = msg.mcpSelection;
      if (!selection?.enabled) {
        if (mcpGatewayLoader.isLoaded() && msg.conversationId) {
          const gateway = await mcpGatewayLoader.load();
          gateway.invalidateConversation(msg.conversationId);
        }
        return descriptors;
      }
      let bridgeEnabled = agentBridgeEnabledHint === true;
      try {
        const settingsResp = await sendRuntimeMessage({ type: "get-settings" });
        if (
          settingsResp?.ok === true &&
          settingsResp.settings &&
          typeof settingsResp.settings.enableAgentBridge === "boolean"
        ) {
          bridgeEnabled = settingsResp.settings.enableAgentBridge;
          agentBridgeEnabledHint = bridgeEnabled;
        }
      } catch {
      }
      if (!bridgeEnabled) {
        if (mcpGatewayLoader.isLoaded()) {
          const gateway = await mcpGatewayLoader.load();
          gateway.clear();
        }
        return descriptors;
      }
      const gateway = await mcpGatewayLoader.load();
      const resolved = await gateway.resolveTools({
        ...(msg.conversationId ? { conversationId: msg.conversationId } : {}),
        ...(webSearch?.mcpBindings ? { searchBindings: webSearch.mcpBindings } : {}),
        selection,
        bridgeEnabled,
        signal,
        ...(onNotice ? { onNotice } : {})
      });
      return [...descriptors, ...resolved.descriptors];
    },
    resolveCrossVideoTools: async (input) => {
      const build = await crossVideoLoader.load();
      return build({
        ...input,
        async transcribe(video) {
          const { transcribeLinkedBiliVideo } = await import("./offscreen-linked-asr.js");
          return withRecognitionActivity(() => transcribeLinkedBiliVideo(video, asrHandlerDeps));
        }
      });
    }
  };
}

async function dispatchAsrTask(
  kind: "decode" | "probe" | "dictate",
  task: unknown,
  port: chrome.runtime.Port
) {
  let handlers;
  try {
    handlers = await asrHandlerLoader.load();
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    logWarn(
      kind === "probe"
        ? "[BILISCRIPT] offscreen-asr.js load failed (probe)"
        : "[BILISCRIPT] offscreen-asr.js load failed",
      { error: errorMessage }
    );
    safePostMessage(
      port,
      kind === "probe"
        ? {
            type: ASR_MSG_PROBE_RESULT,
            ok: false,
            error: "ASR 模块加载失败：" + errorMessage
          }
        : {
            type: ASR_MSG_ERROR,
            error: "ASR 模块加载失败：" + errorMessage
          }
    );
    lifetime.noteAsrTerminal(port);
    return;
  }
  await withRecognitionActivity(() => handlers[kind](task, port));
}

async function requestSelfClose(request: OffscreenCloseRequest): Promise<void> {
  try {
    const resp = await sendRuntimeMessage({
      type: "offscreen-request-close",
      reason: request.reason,
      ...(request.onlyIfNoBilibiliTabs ? { onlyIfNoBilibiliTabs: true } : {})
    });
    if (resp && !resp.ok) {
      logWarn("[BILISCRIPT] offscreen closeDocument after asr task failed", {
        error: resp.error || "offscreen-request-close 被拒绝"
      });
    }
  } catch {
  }
}
