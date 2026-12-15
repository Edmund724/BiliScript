export interface RuntimeCapabilities {
  readonly isFirefox: boolean;
  readonly hasEmbeddedPlayer: boolean;
  readonly supportsTts: boolean;
  readonly supportsLiveCompanion: boolean;
  readonly supportsBuiltinOfflineAsr: boolean;
  readonly supportsHoverExplain: boolean;
  readonly supportsPanelResize: boolean;
  readonly supportsPanelClose?: boolean;
  readonly supportsBrowserSidePanel: boolean;
  readonly supportsDetachedWindow: boolean;
  readonly supportsShortcuts: boolean;
  readonly supportsHostPermissionRecovery: boolean;
  readonly supportsAgentBridge: boolean;
  readonly supportsMcp: boolean;
  readonly supportsScreenshot: boolean;
  readonly supportsVideoFrames: boolean;
  readonly supportsBatchSummary?: boolean;
}

export function isExtensionContextInvalidated(): boolean {
  if (typeof chrome === "undefined" || !chrome.runtime) {
    return false;
  }
  try {
    if (typeof chrome.runtime.id === "string" && chrome.runtime.id.length > 0) {
      return false;
    }
    if (typeof chrome.runtime.getURL === "function") {
      const rootUrl = chrome.runtime.getURL("");
      if (
        !rootUrl ||
        rootUrl.startsWith("chrome-extension://invalid/") ||
        rootUrl.startsWith("moz-extension://invalid/")
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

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
    supportsBatchSummary: true,
    supportsTts: supportsTtsSpeech(),
    supportsLiveCompanion: !isFirefox,
    supportsBuiltinOfflineAsr: supportsBuiltinOfflineAsr()
  };
}
