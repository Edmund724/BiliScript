import { getSettings } from "../core/runtime.js";
import { setStatus } from "../core/ui-status.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { publishSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { acceptSubtitle, commitNoSubtitle } from "../subtitle/commit.js";
import { loadAsrProviderList } from "./asr-setup.js";
import { beginAsrRecovery } from "./recovery.js";
import type { AsrFallback } from "./fallback.js";

function broadcastSubtitleStatus(phase: string): void {
  publishSubtitleStatusPhase(phase);
  try {
    const promise = chrome.runtime.sendMessage({ type: "biliscript-subtitle-status", phase });
    if (promise && typeof promise.catch === "function") {
      promise.catch(() => {});
    }
  } catch {
  }
}

const asrFallbackLoader = createLazyLoader(async () => {
  const [{ runAsrPipeline }, { createAsrFallback }] = await Promise.all([
    import("./pipeline.js"),
    import("./fallback.js")
  ]);
  return createAsrFallback({
    getSettings,
    loadProviders: loadAsrProviderList,
    setStatus,
    acceptSubtitle,
    commitNoSubtitle,
    runAsrPipeline,
    beginAsrRecovery,
    broadcastSubtitleStatus
  });
});

export function loadActiveAsrFallback(): Promise<AsrFallback> {
  return asrFallbackLoader.load();
}
