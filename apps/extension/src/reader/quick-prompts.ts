import { buildContextKey } from "@biliscript/core/ai/conversation";
import { resolveActiveProvider } from "../ai/active-provider.js";
import { state } from "@biliscript/reader/core/state";
import { logWarn } from "@biliscript/core/shared/logging";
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

const inflight = new Map<string, Promise<void>>();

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

export function warmUpInitialQuickPrompts(source: QuickPromptSource): Promise<void> {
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
    return running;
  }
  let task: Promise<void>;
  task = generate(key, site, String(source?.title || ""), body)
    .catch(() => null)
    .then(() => {
      if (inflight.get(key) === task) {
        inflight.delete(key);
      }
    });
  inflight.set(key, task);
  return task;
}

async function generate(key: string, site: SiteId, title: string, body: unknown[]): Promise<void> {
  try {
    const provider = await resolveActiveProvider();
    const [{ chatCompletion }, { providerFetchViaOffscreen }] = await Promise.all([
      import("../ai/completion.js"),
      import("../core/provider-http-offscreen.js")
    ]);
    let text = "";
    await chatCompletion({
      provider,
      messages: buildQuickPromptMessages({ site, title, excerpt: buildQuickPromptExcerpt(body) }),
      stream: true,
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
      fetchImpl: providerFetchViaOffscreen
    });
    const prompts = parseQuickPrompts(text);
    if (prompts.length) {
      writeCachedQuickPrompts(key, prompts);
    }
  } catch (error) {
    logWarn("[BILISCRIPT] quick prompt generation failed", { error });
  }
}
