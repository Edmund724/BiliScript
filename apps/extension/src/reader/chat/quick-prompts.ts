import { buildContextKey } from "@biliscript/core/ai/conversation";
import { resolveActiveProvider } from "../../ai/active-provider.js";
import { state } from "@biliscript/reader/state/page-state";
import { isAbortedMarkerError, isAbortNamedError } from "@biliscript/core/shared/error-helpers";
import { logInfo, logWarn } from "@biliscript/core/shared/logging";
import { normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import {
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import {
  QUICK_PROMPT_MAX_TOKENS,
  buildQuickPromptExcerpt,
  buildQuickPromptMessages,
  parseQuickPrompts
} from "@biliscript/reader/chat/quick-prompts";
import { readCachedQuickPrompts, writeCachedQuickPrompts } from "@biliscript/reader/chat/quick-prompt-cache";

export interface QuickPromptSource {
  site?: SiteId;
  bvid?: unknown;
  cid?: unknown;
  aid?: unknown;
  title?: unknown;
  subtitleBody?: unknown;
}

export interface WarmUpQuickPromptsOptions {
  signal?: AbortSignal | null;
}

interface InflightQuickPromptTask {
  promise: Promise<void>;
  controller: AbortController;
}

const inflight = new Map<string, InflightQuickPromptTask>();

function parseQuickPromptVideoRef(source: QuickPromptSource): VideoRef | null {
  const bvid = typeof source?.bvid === "string" ? source.bvid : undefined;
  const cid =
    typeof source?.cid === "string" || typeof source?.cid === "number"
      ? source.cid
      : undefined;
  return fromLegacyVideoStoragePair({
    ...(source?.site !== undefined ? { site: normalizeSiteId(source.site) } : {}),
    ...(bvid !== undefined ? { bvid } : {}),
    ...(cid !== undefined ? { cid } : {})
  });
}

function resolveQuickPromptSite(source: QuickPromptSource, ref: VideoRef | null): SiteId {
  if (ref) {
    switch (ref.site) {
      case "bilibili":
        return "bilibili";
      case "youtube":
        return "youtube";
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  if (source?.site !== undefined) {
    return normalizeSiteId(source.site);
  }
  const sourceBvid = String(source?.bvid ?? "").trim();
  if (sourceBvid && sourceBvid === String(state.clip.bvid || "").trim()) {
    return normalizeSiteId(state.clip.site);
  }
  return "bilibili";
}

export function cancelQuickPromptsWarmUp(exceptKey?: string): void {
  for (const [key, entry] of [...inflight.entries()]) {
    if (exceptKey !== undefined && key === exceptKey) {
      continue;
    }
    inflight.delete(key);
    if (!entry.controller.signal.aborted) {
      entry.controller.abort();
    }
  }
}

export function warmUpInitialQuickPrompts(
  source: QuickPromptSource,
  options?: WarmUpQuickPromptsOptions
): Promise<void> {
  if (options?.signal?.aborted) {
    return Promise.resolve();
  }
  const ref = parseQuickPromptVideoRef(source);
  const site = resolveQuickPromptSite(source, ref);
  const pair = ref ? toLegacyVideoStoragePair(ref) : null;
  const keyInput = {
    site,
    bvid: pair ? pair.bvid : source?.bvid,
    cid: pair ? pair.cid : source?.cid,
    aid: source?.aid
  };
  const key = buildContextKey(keyInput);
  const body = Array.isArray(source?.subtitleBody) ? source.subtitleBody : [];
  if (!key || !body.length) {
    return Promise.resolve();
  }
  if (readCachedQuickPrompts(key)) {
    return Promise.resolve();
  }
  const running = inflight.get(key);
  if (running) {
    return running.promise;
  }
  const controller = new AbortController();
  const externalSignal = options?.signal;
  const onExternalAbort = (): void => {
    if (!controller.signal.aborted) {
      controller.abort();
    }
  };
  if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  let entry!: InflightQuickPromptTask;
  const promise = generate(key, site, String(source?.title || ""), body, controller.signal)
    .catch(() => null)
    .then(() => {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      if (inflight.get(key) === entry) {
        inflight.delete(key);
      }
    });
  entry = { promise, controller };
  inflight.set(key, entry);
  return promise;
}

async function generate(
  key: string,
  site: SiteId,
  title: string,
  body: unknown[],
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) {
    return;
  }
  let cancelRequestedAt: number | null = null;
  const onAbort = (): void => {
    if (cancelRequestedAt === null) {
      cancelRequestedAt = Date.now();
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const provider = await resolveActiveProvider();
    if (signal.aborted) {
      return;
    }
    const [{ chatCompletion }, { offscreenProviderHttp }] = await Promise.all([
      import("../../ai/completion.js"),
      import("../../core/provider-http-offscreen.js")
    ]);
    if (signal.aborted) {
      return;
    }
    let text = "";
    await chatCompletion({
      provider,
      messages: buildQuickPromptMessages({ site, title, excerpt: buildQuickPromptExcerpt(body) }),
      stream: true,
      signal,
      thinkingLevel: "off",
      maxTokens: QUICK_PROMPT_MAX_TOKENS,
      retries: 0,
      onEvent: (event) => {
        if (event.type === "token") {
          text += event.data;
        }
      },
      onStreamReset: () => {
        text = "";
      },
      http: offscreenProviderHttp
    });
    if (signal.aborted) {
      return;
    }
    const prompts = parseQuickPrompts(text);
    if (prompts.length) {
      writeCachedQuickPrompts(key, prompts);
    }
  } catch (error) {
    if (signal.aborted || isAbortedMarkerError(error) || isAbortNamedError(error)) {
      return;
    }
    logWarn("[BILISCRIPT] quick prompt generation failed", { error });
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (cancelRequestedAt !== null) {
      const upstreamEndedAt = Date.now();
      logInfo("[BILISCRIPT] cancel stop-loss", {
        channel: "quick-prompts",
        cancelRequestedAt,
        upstreamEndedAt,
        stopLatencyMs: Math.max(0, upstreamEndedAt - cancelRequestedAt)
      });
    }
  }
}
