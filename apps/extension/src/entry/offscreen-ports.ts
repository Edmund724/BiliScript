import { isSupportedBilibiliPage, isSupportedPage, parseLiveRoomId } from "@biliscript/core/bilibili/video-id-shared";
import { BACKGROUND_BATCH_PORT } from "../chat/background-batch-protocol.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { parseConversationId } from "@biliscript/core/shared/brand";
import {
  ASR_DECODE_ACTION,
  ASR_DECODE_PORT_NAME,
  ASR_MSG_ERROR,
  ASR_MSG_PROBE_RESULT,
  ASR_PROBE_ACTION,
  DICTATION_PORT
} from "../asr/protocol.js";
import { LIVE_CAPTION_PORT, type LiveCaptionGate } from "../asr/live-caption-protocol.js";
import { OFFLINE_ASR_MODEL_PORT_NAME } from "../asr/offline-model-protocol.js";
import type { OffscreenOfflineAsrRuntime } from "../asr/offscreen-offline-asr-runtime.js";
import type { SileroVadRunner } from "../asr/silero-vad.js";
import type { OnnxRuntimeManager } from "../asr/onnx-runtime-manager.js";
import { SAMBERT_PORT } from "../tts/sambert-protocol.js";
import { runSambertPort } from "../tts/sambert-offscreen.js";
import { OCR_PORT } from "../ocr/protocol.js";
import { PROVIDER_HTTP_OFFSCREEN_PORT_NAME, attachProviderHttpPort } from "../core/provider-http-offscreen.js";
import { MOSS_LIVE_PORT_NAME } from "../live/moss-live-protocol.js";
import type { MossLiveClientAction, MossLiveServerEvent } from "../live/moss-live-protocol.js";
import { attachMossLivePort, type MossLiveClientInstance } from "../live/offscreen-moss-port.js";
import { GENERAL_SESSION_PORT } from "../general/session-protocol.js";
import { WORKBENCH_PATH } from "../shared/general-panel.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../chat/protocol.js";
import {
  attachOffscreenChatPort,
  type AttachOffscreenChatPortDeps
} from "./offscreen-chat-port.js";
import {
  createChatSessionHost,
  type ChatSessionGate
} from "./offscreen-general-session.js";
import type { OffscreenLifetime } from "./offscreen-lifecycle.js";
import type {
  OffscreenPortContext,
  OffscreenPortDescriptor
} from "../core/offscreen-port-protocol.js";

type AsrTaskHandler = (task: unknown, port: chrome.runtime.Port) => Promise<void>;

export interface OffscreenAsrPortHandlers {
  readonly decode: AsrTaskHandler;
  readonly probe: AsrTaskHandler;
  readonly dictate: (task: unknown, ctx: OffscreenPortContext<unknown>) => Promise<void>;
}

type LiveClientClass = new (options: {
  onEvent: (event: MossLiveServerEvent) => void;
}) => MossLiveClientInstance<MossLiveClientAction>;

type LiveClientLoader = () => Promise<LiveClientClass>;

export interface OffscreenPortRuntimeDeps {
  readonly lifetime: OffscreenLifetime;
  readonly loadAsrHandlers: () => Promise<OffscreenAsrPortHandlers>;
  readonly loadOfflineRuntime: () => Promise<OffscreenOfflineAsrRuntime>;
  readonly loadSileroVad: () => Promise<SileroVadRunner>;
  readonly loadOnnxRuntimeManager: () => Promise<OnnxRuntimeManager>;
  readonly loadMossLiveClient: LiveClientLoader | null;
  readonly loadGeminiLiveClient: LiveClientLoader | null;
  readonly getChatPortDeps: () => AttachOffscreenChatPortDeps;
  readonly attachBatch: (ctx: OffscreenPortContext<unknown>) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseChatSessionGate(sender: chrome.runtime.MessageSender): ChatSessionGate | null {
  const url = sender.url;
  if (!url || sender.tab?.incognito) return null;
  if (url.split(/[?#]/, 1)[0] !== chrome.runtime.getURL("side-panel.html")) {
    return sender.tab && sender.frameId === 0 && isSupportedPage(url)
      ? { conversationId: null, history: false, url } : null;
  }
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return null;
  }
  if (!params.has("general") && (params.toString() === "" || params.get("workbench-video") === "1" || Number(params.get("tabId")) > 0)) {
    return { conversationId: null, history: false, url };
  }
  const conversationId = parseConversationId(params.get("sid"));
  if (params.get("general") !== "chat" || !conversationId) {
    return null;
  }
  return {
    conversationId,
    history: params.get("history") === "1",
    url
  };
}

function parseLiveCaptionGate(sender: chrome.runtime.MessageSender): LiveCaptionGate | null {
  const url = sender.url;
  if (!url?.startsWith("https://live.bilibili.com/")) {
    return null;
  }
  const roomId = parseLiveRoomId(url);
  if (!roomId) {
    return null;
  }
  return { url, roomId };
}

export function createOffscreenPortDescriptors(
  deps: OffscreenPortRuntimeDeps
): readonly OffscreenPortDescriptor<unknown>[] {
  let chatSessions: ReturnType<typeof createChatSessionHost> | undefined;

  async function dispatchAsrTask(
    kind: "decode" | "probe" | "dictate",
    task: unknown,
    ctx: OffscreenPortContext<unknown>
  ): Promise<void> {
    let handlers: OffscreenAsrPortHandlers | undefined;
    try {
      handlers = await ctx.lazyLoad(() => deps.loadAsrHandlers());
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logWarn(
        kind === "probe"
          ? "[BILISCRIPT] offscreen-asr.js load failed (probe)"
          : "[BILISCRIPT] offscreen-asr.js load failed",
        { error: errorMessage }
      );
      if (ctx.isConnected()) {
        ctx.post(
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
      }
      deps.lifetime.noteTaskTerminal(ctx.port);
      return;
    }
    if (!handlers || !ctx.isConnected()) {
      return;
    }
    try {
      await deps.lifetime.withTask(
        () => kind === "dictate"
          ? handlers.dictate(task, ctx)
          : handlers[kind](task, ctx.port),
        { keepalive: true }
      );
    } catch (error) {
      if (!ctx.signal.aborted) {
        ctx.onError(error);
      }
    }
  }

  const descriptors: OffscreenPortDescriptor<unknown>[] = [
    {
      name: SAMBERT_PORT,
      policy: "idempotent",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: false,
      handle(ctx) {
        return deps.lifetime.withTask(() => runSambertPort(ctx), { keepalive: true });
      }
    },
    {
      name: LIVE_CAPTION_PORT,
      policy: "stateful",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true,
      gate: (sender) => parseLiveCaptionGate(sender),
      handle(ctx) {
        return deps.lifetime.withTask(async () => {
          try {
            const mod = await ctx.lazyLoad(() => import("../asr/live-caption.js"));
            if (!mod || !ctx.isConnected()) {
              return;
            }
            await mod.runLiveCaption(ctx, deps.loadOfflineRuntime, deps.loadSileroVad);
          } catch (error) {
            if (!ctx.signal.aborted) {
              ctx.post({ kind: "failed", message: "直播语音识别中断，请重新开启字幕。" });
              ctx.onError(error);
            }
          } finally {
            deps.lifetime.noteTaskTerminal(ctx.port);
          }
        }, { keepalive: true });
      }
    },
    {
      name: OCR_PORT,
      policy: "idempotent",
      lifecycle: "heavy-media",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        void (async () => {
          try {
            const loaded = await ctx.lazyLoad(async () => {
              const [ocr, runtime] = await Promise.all([
                import("../ocr/offscreen.js"),
                deps.loadOnnxRuntimeManager()
              ]);
              return { ocr, runtime };
            });
            if (!loaded || !ctx.isConnected()) {
              return;
            }
            loaded.ocr.attachOcr(
              ctx,
              loaded.runtime,
              (run) => deps.lifetime.withTask(run, { keepalive: true }),
              deps.loadOfflineRuntime,
              {
                onHeavyResourceLoaded: (kind) => deps.lifetime.noteHeavyResourceLoaded(kind)
              }
            );
          } catch (error) {
            if (!ctx.signal.aborted) {
              ctx.post({ kind: "failed" });
              ctx.onError(error);
            }
          }
        })();
      }
    },
    {
      name: DICTATION_PORT,
      policy: "idempotent",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        const onRecording = (recording: unknown) => {
          ctx.port.onMessage.removeListener(onRecording);
          if (!ctx.isConnected()) {
            return;
          }
          void dispatchAsrTask("dictate", { recording, signal: ctx.signal }, ctx);
        };
        ctx.port.onMessage.addListener(onRecording);
        ctx.onCleanup(() => {
          try {
            ctx.port.onMessage.removeListener(onRecording);
          } catch {
          }
        });
      }
    },
    {
      name: ASR_DECODE_PORT_NAME,
      policy: "idempotent",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        const onMessage = (rawMsg: unknown) => {
          if (!isRecord(rawMsg) || !ctx.isConnected()) {
            return;
          }
          if (rawMsg.action === ASR_PROBE_ACTION) {
            void dispatchAsrTask("probe", rawMsg.task || {}, ctx);
            return;
          }
          if (rawMsg.action !== ASR_DECODE_ACTION) {
            return;
          }
          void dispatchAsrTask("decode", rawMsg.task || {}, ctx);
        };
        ctx.port.onMessage.addListener(onMessage);
        ctx.onCleanup(() => {
          try {
            ctx.port.onMessage.removeListener(onMessage);
          } catch {
          }
        });
      }
    },
    {
      name: PROVIDER_HTTP_OFFSCREEN_PORT_NAME,
      policy: "idempotent",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        attachProviderHttpPort(ctx);
      }
    },
    {
      name: MOSS_LIVE_PORT_NAME,
      policy: "stateful",
      lifecycle: "heavy-media",
      keepalive: false,
      acceptsTabs: true,
      gate: () =>
        deps.loadMossLiveClient && deps.loadGeminiLiveClient ? true : null,
      handle(ctx) {
        const loadMoss = deps.loadMossLiveClient;
        const loadGemini = deps.loadGeminiLiveClient;
        if (!loadMoss || !loadGemini) {
          ctx.close();
          return;
        }
        attachMossLivePort(ctx, {
          loadClient: async (providerType) => {
            if (providerType === "gemini-live") {
              const GeminiClientClass = await loadGemini();
              return (opts) => new GeminiClientClass(opts);
            }
            const MossClientClass = await loadMoss();
            return (opts) => new MossClientClass(opts);
          }
        });
      }
    },
    {
      name: OFFLINE_ASR_MODEL_PORT_NAME,
      policy: "idempotent",
      lifecycle: "offline-model-progress",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        void (async () => {
          try {
            const runtime = await ctx.lazyLoad(() => deps.loadOfflineRuntime());
            if (!runtime || !ctx.isConnected()) {
              return;
            }
            runtime.modelRuntime.attachProgressPort(ctx);
          } catch (error) {
            if (!ctx.signal.aborted) {
              ctx.onError(error);
            }
          }
        })();
      }
    },
    {
      name: BACKGROUND_BATCH_PORT,
      policy: "stateful",
      lifecycle: "light",
      keepalive: false,
      acceptsTabs: true,
      gate: sender => {
        const url = sender.url ?? "";
        const page = url.split(/[?#]/, 1)[0];
        if (page === chrome.runtime.getURL("side-panel.html")) return true;
        if (page === chrome.runtime.getURL(WORKBENCH_PATH) && sender.frameId === 0 && !sender.tab?.incognito) return true;
        return sender.tab && sender.frameId === 0 && isSupportedBilibiliPage(url) ? true : null;
      },
      handle: ctx => deps.attachBatch(ctx)
    },
    {
      name: GENERAL_SESSION_PORT,
      policy: "stateful",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true,
      gate: (sender) => parseChatSessionGate(sender),
      handle(ctx) {
        chatSessions ??= createChatSessionHost(deps.lifetime, deps.getChatPortDeps());
        chatSessions.attach(ctx);
      }
    },
    {
      name: OFFSCREEN_CHAT_PORT_NAME,
      policy: "stateful",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true,
      handle(ctx) {
        attachOffscreenChatPort(ctx, deps.getChatPortDeps());
      }
    }
  ];
  return descriptors;
}
