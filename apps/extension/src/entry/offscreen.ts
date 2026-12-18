import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn, registerDebugGate } from "@biliscript/core/shared/logging";
import { consumeRuntimeLastError, safePostMessage, sendRuntimeMessage } from "../shared/messaging.js";
import { createOffscreenLifetime, type OffscreenCloseRequest } from "./offscreen-lifecycle.js";
import { ASR_DECODE_PORT_NAME, ASR_DECODE_ACTION, ASR_PROBE_ACTION, ASR_MSG_ERROR, ASR_MSG_PROBE_RESULT } from "../asr/protocol.js";
import { createSubtitleBodySlot } from "./offscreen-subtitle-slot.js";
import { attachOffscreenChatPort } from "./offscreen-chat-port.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { OFFSCREEN_CHAT_PORT_NAME } from "../chat/protocol.js";
import { MOSS_LIVE_PORT_NAME } from "../live/moss-live-protocol.js";
import { attachMossLivePort } from "../live/offscreen-moss-port.js";
import { PROVIDER_HTTP_OFFSCREEN_PORT_NAME, attachProviderHttpPort } from "../core/provider-http-offscreen.js";
import { isPlayurlRestrictedError } from "../asr/audio-source.js";
import { OCR_PORT } from "../ocr/protocol.js";
import {
  OFFLINE_ASR_MODEL_PORT_NAME,
  isOffscreenOfflineAsrModelMessage
} from "../asr/offline-model-protocol.js";
import type { BiliContentKind } from "@biliscript/reader/shared/site";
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
          const { captureAgentBridgeFrames } = await import("../agent-bridge/offscreen-frame.js");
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
              ...(message.detail !== undefined ? { detail: message.detail } : {})
            })
          });
        } catch (error) {
          sendResponse({ ok: false, error: getErrorMessage(error) });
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
          const items = await runAgentBridgeOffscreenAsr(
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
          );
          sendResponse({ ok: true, items });
        } catch (error) {
          const reason = isPlayurlRestrictedError(error)
            ? error.noSubtitleReason
            : isRecord(error) && typeof error.reason === "string"
              ? error.reason
              : undefined;
          sendResponse({
            ok: false,
            error: getErrorMessage(error),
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
        sendResponse({ ok: false, error: getErrorMessage(error) });
      }
    });
    return true;
  }
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    offlineAsrRuntimeLoader &&
    isOffscreenOfflineAsrModelMessage(rawMessage)
  ) {
    const message = rawMessage;
    const loader = offlineAsrRuntimeLoader;
    void lifetime.withTask(async () => {
      try {
        const runtime = await loader.load();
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

const asrHandlerLoader = createLazyLoader(async () => {
  const { createAsrDecodeHandler, createAsrProbeHandler } = await import("./offscreen-asr.js");
  const offlineLoader =
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    offlineAsrRuntimeLoader
      ? offlineAsrRuntimeLoader
      : null;
  const vadLoader =
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    sileroVadRunnerLoader
      ? sileroVadRunnerLoader
      : null;
  const deps = {
    onTaskTerminal: lifetime.noteAsrTerminal,
    ...(offlineLoader ? { loadOfflineRuntime: () => offlineLoader.load() } : {}),
    ...(vadLoader ? { loadSileroVadRunner: () => vadLoader.load() } : {})
  };
  return {
    decode: createAsrDecodeHandler(deps),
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

const onnxRuntimeManagerLoader =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? null
    : createLazyLoader(async () => {
        const { createOnnxRuntimeManager } = await import("../asr/onnx-runtime-manager.js");
        return createOnnxRuntimeManager({
          onActiveSessionsChanged: (active) => lifetime.setIdleHold(active)
        });
      });

const sileroVadRunnerLoader =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? null
    : createLazyLoader(async () => {
        if (!onnxRuntimeManagerLoader) {
          throw new Error("当前浏览器不支持 Silero VAD 运行时");
        }
        const [{ createSileroVadRunner }, runtimeManager] = await Promise.all([
          import("../asr/silero-vad.js"),
          onnxRuntimeManagerLoader.load()
        ]);
        return createSileroVadRunner({ runtimeManager });
      });

const offlineAsrRuntimeLoader =
  typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? null
    : createLazyLoader(async () => {
        const [{ createOffscreenOfflineAsrRuntime }, runtimeManager] = await Promise.all([
          import("../asr/offscreen-offline-asr-runtime.js"),
          onnxRuntimeManagerLoader ? onnxRuntimeManagerLoader.load() : Promise.resolve(undefined)
        ]);
        return createOffscreenOfflineAsrRuntime({
          withTask: (run, options) => lifetime.withTask(run, options),
          onIdleHoldChanged: (active) => lifetime.setIdleHold(active),
          ...(runtimeManager ? { runtimeManager } : {})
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

chrome.runtime.onConnect.addListener((port) => {
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    port.name === OCR_PORT && onnxRuntimeManagerLoader) {
    lifetime.trackPort(port);
    const task = new AbortController();
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      task.abort();
    });
    const manager = onnxRuntimeManagerLoader;
    void (async () => {
      try {
        const [ocr, runtime] = await Promise.all([import("../ocr/offscreen.js"), manager.load()]);
        if (!task.signal.aborted) ocr.attachOcr(port, runtime, task.signal);
      } catch {
        safePostMessage(port, { kind: "failed" });
      }
    })();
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

  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    port &&
    port.name === OFFLINE_ASR_MODEL_PORT_NAME &&
    offlineAsrRuntimeLoader
  ) {
    let disconnected = false;
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      disconnected = true;
    });
    const loader = offlineAsrRuntimeLoader;
    void loader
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

  if (!port || port.name !== OFFSCREEN_CHAT_PORT_NAME) {
    return;
  }
  lifetime.trackPort(port);
  attachOffscreenChatPort(port, {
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
        selection,
        bridgeEnabled,
        signal,
        ...(onNotice ? { onNotice } : {})
      });
      return [...descriptors, ...resolved.descriptors];
    },
    resolveCrossVideoTools: async ({ msg, provider, signal }) => {
      const build = await crossVideoLoader.load();
      return build({ msg, provider, signal });
    }
  });
});

async function dispatchAsrTask(
  kind: "decode" | "probe",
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
  handlers[kind](task, port);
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
