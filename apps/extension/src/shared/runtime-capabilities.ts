import type { RuntimeCapabilities } from "@biliscript/reader";

export type { RuntimeCapabilities } from "@biliscript/reader";

export function isFirefoxRuntime(): boolean {
  try {
    const url = typeof chrome !== "undefined" ? chrome.runtime?.getURL?.("") : "";
    return typeof url === "string" && url.startsWith("moz-extension://");
  } catch {
    return false;
  }
}

export function hasChromeTtsApi(): boolean {
  try {
    return typeof chrome !== "undefined" && typeof chrome.tts?.speak === "function";
  } catch {
    return false;
  }
}

export function hasWebSpeechApi(): boolean {
  try {
    return typeof window !== "undefined"
      && typeof window.speechSynthesis?.speak === "function"
      && typeof window.speechSynthesis?.getVoices === "function";
  } catch {
    return false;
  }
}

export function supportsTtsSpeech(): boolean {
  return !isFirefoxRuntime() || hasWebSpeechApi();
}

export function supportsLiveCompanion(): boolean {
  return !isFirefoxRuntime();
}

export function supportsBuiltinOfflineAsr(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return !isFirefoxRuntime();
}

export function supportsBrowserSidePanel(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return !isFirefoxRuntime();
}

export function isNativeSidePanelHost(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): boolean {
  try {
    return doc?.documentElement?.dataset?.biliscriptSidePanel === "1";
  } catch {
    return false;
  }
}

export function getRuntimeCapabilities(): RuntimeCapabilities {
  const isFirefox = isFirefoxRuntime();
  const nativeSidePanel = isNativeSidePanelHost();
  return {
    isFirefox,
    hasEmbeddedPlayer: true,
    supportsHoverExplain: true,
    supportsPanelResize: !nativeSidePanel,
    ...(nativeSidePanel ? { supportsPanelClose: false } : {}),
    supportsBrowserSidePanel: supportsBrowserSidePanel(),
    supportsDetachedWindow: !nativeSidePanel,
    supportsShortcuts: true,
    supportsHostPermissionRecovery: true,
    supportsAgentBridge: true,
    supportsMcp: true,
    supportsScreenshot: true,
    supportsVideoFrames: true,
    supportsBatchSummary: !nativeSidePanel,
    supportsTts: supportsTtsSpeech(),
    supportsLiveCompanion: !isFirefox,
    supportsBuiltinOfflineAsr: supportsBuiltinOfflineAsr()
  };
}
