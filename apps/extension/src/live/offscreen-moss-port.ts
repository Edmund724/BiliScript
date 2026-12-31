import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "../core/offscreen-port-context.js";
import {
  isMossLiveClientAction,
  type LiveProviderType,
  type MossLiveClientAction,
  type MossLiveServerEvent,
  type MossLiveSessionContext
} from "./moss-live-protocol.js";

export interface MossLiveClientInstance<TAction = MossLiveClientAction> {
  handleAction(action: TAction): void;
  close(): void;
}

export type MossLiveClientFactory<
  TAction = MossLiveClientAction,
  TEvent = MossLiveServerEvent
> = (options: {
  onEvent: (event: TEvent) => void;
}) => MossLiveClientInstance<TAction>;

export type LiveClientProviderType = LiveProviderType;

export interface AttachMossLivePortOptions<
  TAction = MossLiveClientAction,
  TEvent = MossLiveServerEvent
> {
  loadClient: (providerType?: LiveClientProviderType) => Promise<MossLiveClientFactory<TAction, TEvent>>;
  postMessage?: (port: chrome.runtime.Port, message: unknown) => void;
}

interface ActiveLivePortSession {
  port: chrome.runtime.Port;
  client: { close(): void };
  post: (message: unknown) => void;
}

let activeLiveSession: ActiveLivePortSession | null = null;

export function resetActiveLiveSessionForTests(): void {
  activeLiveSession = null;
}

export function attachMossLivePort<
  TEvent = MossLiveServerEvent
>(
  input: OffscreenPortContextInput,
  options: AttachMossLivePortOptions<MossLiveClientAction, TEvent>
): { dispose: () => void } {
  const ctx = resolveOffscreenPortContext(input);
  const { port } = ctx;
  const { loadClient, postMessage } = options;
  const post = (message: unknown): void => {
    if (postMessage) {
      postMessage(port, message);
      return;
    }
    ctx.post(message);
  };

  let disposed = false;
  let currentGeneration = 0;
  let liveClient: MossLiveClientInstance<MossLiveClientAction> | null = null;
  let latestVideoContext: MossLiveSessionContext | null = null;

  function cleanup(): void {
    disposed = true;
    currentGeneration += 1;
    if (activeLiveSession?.port === port) {
      activeLiveSession = null;
    }
    if (liveClient) {
      try {
        liveClient.close();
      } catch {
      }
      liveClient = null;
    }
  }

  async function handleMessage(rawMsg: unknown): Promise<void> {
    if (disposed || !isMossLiveClientAction(rawMsg)) return;
    const msg = rawMsg;

    if (msg.action === "start") {
      if (activeLiveSession && activeLiveSession.port !== port) {
        const prev = activeLiveSession;
        activeLiveSession = null;
        try {
          prev.post({ type: "closed", reason: "takeover" });
        } catch {}
        try {
          prev.client.close();
        } catch {}
      }
      if (liveClient) {
        const previous = liveClient;
        liveClient = null;
        previous.close();
      }
      currentGeneration += 1;
      const generation = currentGeneration;
      latestVideoContext = msg.videoContext || null;
      const providerType: LiveClientProviderType =
        msg.providerType === "gemini-live" ? "gemini-live" : "moss-live";

      try {
        const createClient = await loadClient(providerType);
        if (disposed || generation !== currentGeneration) {
          return;
        }

        const client = createClient({
          onEvent: (event) => {
            if (!disposed && generation === currentGeneration) {
              post(event);
            }
          }
        });

        if (disposed || generation !== currentGeneration) {
          client.close();
          return;
        }

        liveClient = client;
        activeLiveSession = { port, client, post };
        client.handleAction({
          ...msg,
          videoContext: latestVideoContext
        });
      } catch (error) {
        if (!disposed && generation === currentGeneration) {
          post({
            type: "error",
            error: getErrorMessage(error)
          });
        }
      }
      return;
    }

    if (msg.action === "context_update") {
      latestVideoContext = msg.videoContext;
    }

    if (msg.action === "stop") {
      if (activeLiveSession?.port === port) {
        activeLiveSession = null;
      }
      if (liveClient) {
        const active = liveClient;
        liveClient = null;
        active.handleAction(msg);
        currentGeneration += 1;
      } else {
        currentGeneration += 1;
        post({ type: "closed" });
      }
      return;
    }

    liveClient?.handleAction(msg);
  }

  const onMessage = (rawMsg: unknown): void => {
    void handleMessage(rawMsg).catch((error) => {
      if (!disposed) {
        ctx.onError(error);
      }
    });
  };
  port.onMessage.addListener(onMessage);
  ctx.onCleanup(() => {
    try {
      port.onMessage.removeListener(onMessage);
    } catch {
    }
    cleanup();
  });

  return { dispose: cleanup };
}
