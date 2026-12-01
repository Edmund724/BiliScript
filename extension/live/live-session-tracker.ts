import {
  ensureOffscreenDocument,
  NON_TAB_DNR_TAB_ID,
  updateExtensionScopedSessionRule
} from "../core/offscreen-host.js";
import {
  getAiCredentialStatusText,
  isOfficialAiCredentialEndpoint,
  resolveAiCredentialKey,
  type AiCredentialRecordLike
} from "../core/ai-credential-reference.js";
import { hasHostPermission } from "../core/host-permissions.js";
import { getProviderStore, getSettingsSnapshot } from "../core/settings-snapshot.js";
import {
  isGeminiLiveProvider,
  resolveActiveLiveProviderId,
  type LiveProvider
} from "./live-provider-store.js";
import {
  resolveMossLivePermissionOrigins,
  type LiveProviderType
} from "./live-protocol-constants.js";
import type { LiveSessionTakeoverMessage } from "../shared/messaging-protocol.js";

export const MOSS_LIVE_WS_RULE_ID = 9002;

function readErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" && error.message) {
    return error.message;
  }
  return String(error);
}

export function extractDomainFromUrl(url: string): string {
  try {
    return new URL(url).hostname || "api.mosi.cn";
  } catch {
    return "api.mosi.cn";
  }
}

export function extractOriginHeaderFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.host) {
      return "https://api.mosi.cn";
    }
    const protocol =
      parsed.protocol === "ws:"
        ? "http:"
        : parsed.protocol === "wss:"
          ? "https:"
          : parsed.protocol === "http:" || parsed.protocol === "https:"
            ? parsed.protocol
            : "https:";
    return `${protocol}//${parsed.host}`;
  } catch {
    return "https://api.mosi.cn";
  }
}

export async function setMossLiveWsAuthRule(
  apiKey: string,
  baseUrl?: string,
  providerType?: LiveProviderType
): Promise<void> {
  const trimmedKey = String(apiKey || "").trim();
  const isGemini = providerType === "gemini-live";
  const defaultUrl = isGemini ? "https://generativelanguage.googleapis.com" : "https://api.mosi.cn";
  const targetUrl = baseUrl || defaultUrl;
  const domain = extractDomainFromUrl(targetUrl);
  const origin = extractOriginHeaderFromUrl(targetUrl);
  const authHeader = isGemini
    ? {
        header: "x-goog-api-key",
        operation: "set" as const,
        value: trimmedKey
      }
    : {
        header: "Authorization",
        operation: "set" as const,
        value: `Bearer ${trimmedKey}`
      };
  await updateExtensionScopedSessionRule(
    MOSS_LIVE_WS_RULE_ID,
    {
      type: "modifyHeaders",
      requestHeaders: [
        authHeader,
        {
          header: "Origin",
          operation: "set",
          value: origin
        }
      ]
    },
    {
      requestDomains: [domain],
      tabIds: [NON_TAB_DNR_TAB_ID],
      resourceTypes: ["websocket"]
    }
  );
}

export async function clearMossLiveWsAuthRule(): Promise<void> {
  if (
    typeof chrome === "undefined" ||
    !chrome.declarativeNetRequest ||
    typeof chrome.declarativeNetRequest.updateSessionRules !== "function"
  ) {
    return;
  }
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [MOSS_LIVE_WS_RULE_ID]
  });
}

export type LiveProviderListEntry = LiveProvider & { hasSavedKey: boolean };
export type AiProviderCredentialCandidate = AiCredentialRecordLike;

export interface LiveSessionPrepareDeps {
  getSettings: () => Promise<{
    activeLiveProviderId?: string;
    liveGeminiNativeSearch?: boolean;
    liveLowBandwidth?: boolean;
  }>;
  loadProviders: () => Promise<LiveProviderListEntry[]>;
  loadKeys: () => Promise<Record<string, string>>;
  loadAiProviders?: () => Promise<readonly AiProviderCredentialCandidate[]>;
  loadAiKeys?: () => Promise<Record<string, string>>;
  hasPermission: (baseUrl: string) => Promise<boolean>;
  setAuthRule: (apiKey: string, baseUrl: string, providerType?: LiveProviderType) => Promise<void>;
  clearAuthRule: () => Promise<void>;
  ensureOffscreen: () => Promise<unknown>;
  resolveActiveId: (providers: LiveProvider[], activeId?: string) => string;
  isTabAlive?: (tabId: number) => Promise<boolean>;
  notifyTabTakeover?: (tabId: number, channel?: string) => Promise<void>;
}

export type LiveFailureKind =
  | "provider-unconfigured"
  | "key-missing"
  | "key-rejected"
  | "gemini-credential"
  | "permission-denied"
  | "microphone"
  | "network"
  | "unknown";

export type LiveSessionPrepareResult =
  | {
      ok: true;
      provider: LiveProviderListEntry;
      sessionId: string;
      liveGeminiNativeSearch?: boolean;
      liveLowBandwidth?: boolean;
    }
  | {
      ok: false;
      error?: string;
      failureKind?: LiveFailureKind;
    };

export type LiveSessionCleanupResult = { ok: true } | { ok: false; error?: string };

async function isTabAliveByChromeTabs(tabId: number): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.get !== "function") {
    return true;
  }
  try {
    const tab = await chrome.tabs.get(tabId);
    return Boolean(tab);
  } catch {
    return false;
  }
}

async function notifyTabTakeoverByChromeTabs(tabId: number, _channel = "companion"): Promise<void> {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.sendMessage !== "function") {
    return;
  }
  const message: LiveSessionTakeoverMessage = { type: "live-session-takeover" };
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
  }
}

function resolvePrepareDeps(overrides?: Partial<LiveSessionPrepareDeps>): Required<LiveSessionPrepareDeps> {
  return {
    getSettings: overrides?.getSettings ?? getSettingsSnapshot,
    loadProviders: overrides?.loadProviders ?? (async () => (await getProviderStore("live")).providers),
    loadKeys: overrides?.loadKeys ?? (async () => (await getProviderStore("live")).keys),
    loadAiProviders: overrides?.loadAiProviders ?? (async () => (await getProviderStore("ai")).providers),
    loadAiKeys: overrides?.loadAiKeys ?? (async () => (await getProviderStore("ai")).keys),
    hasPermission: overrides?.hasPermission ?? hasHostPermission,
    setAuthRule: overrides?.setAuthRule ?? setMossLiveWsAuthRule,
    clearAuthRule: overrides?.clearAuthRule ?? clearMossLiveWsAuthRule,
    ensureOffscreen: overrides?.ensureOffscreen ?? ensureOffscreenDocument,
    resolveActiveId: overrides?.resolveActiveId ?? resolveActiveLiveProviderId,
    isTabAlive: overrides?.isTabAlive ?? isTabAliveByChromeTabs,
    notifyTabTakeover: overrides?.notifyTabTakeover ?? notifyTabTakeoverByChromeTabs
  };
}

export class LiveSessionTracker {
  private latestRequestedOwner: string | null = null;
  private activeRuleOwner: string | null = null;
  private ownerTabId: number | null = null;

  getLatestOwner(): string | null {
    return this.latestRequestedOwner;
  }

  getActiveRuleOwner(): string | null {
    return this.activeRuleOwner;
  }

  getOwnerTabId(): number | null {
    return this.ownerTabId;
  }

  reset(): void {
    this.latestRequestedOwner = null;
    this.activeRuleOwner = null;
    this.ownerTabId = null;
  }

  async prepare(
    sessionId: string,
    depsOrTabId?: Partial<LiveSessionPrepareDeps> | number,
    maybeTabId?: number
  ): Promise<LiveSessionPrepareResult> {
    const overrides = typeof depsOrTabId === "object" && depsOrTabId !== null ? depsOrTabId : undefined;
    const tabId = typeof depsOrTabId === "number" ? depsOrTabId : maybeTabId;
    const deps = resolvePrepareDeps(overrides);

    if (this.ownerTabId !== null && typeof tabId === "number" && this.ownerTabId !== tabId) {
      const conflictingTabId = this.ownerTabId;
      const alive = await deps.isTabAlive(conflictingTabId);
      if (alive) {
        void deps.notifyTabTakeover(conflictingTabId, "companion").catch(() => {});
      }
      if (this.ownerTabId === conflictingTabId) {
        await this.cleanupByTab(conflictingTabId, deps.clearAuthRule);
      }
    }

    const targetSessionId = sessionId.trim() || `live-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.latestRequestedOwner = targetSessionId;
    if (typeof tabId === "number") {
      this.ownerTabId = tabId;
    }

    const clearCurrentTabOwnershipIfUnchanged = () => {
      if (this.latestRequestedOwner === targetSessionId) {
        this.ownerTabId = null;
      }
    };

    const releaseRuleHoldIfOwned = async () => {
      if (this.activeRuleOwner !== targetSessionId) return;
      this.activeRuleOwner = null;
      try {
        await deps.clearAuthRule();
      } catch {
      }
    };

    let ruleInstalledForSession = false;
    try {
      const settings = await deps.getSettings();
      const providers = await deps.loadProviders();
      const activeId = deps.resolveActiveId(providers, settings.activeLiveProviderId);
      const activeProvider = providers.find((p) => p.id === activeId);
      if (!activeProvider) {
        clearCurrentTabOwnershipIfUnchanged();
        return {
          ok: false,
          failureKind: "provider-unconfigured",
          error: "未配置 MOSS-LIVE 平台，请先在设置中添加平台并填写 API Key"
        };
      }

      const isGeminiLive = isGeminiLiveProvider(activeProvider);
      let apiKey = "";
      if (isGeminiLive) {
        if (!isOfficialAiCredentialEndpoint("gemini-live", activeProvider.baseUrl)) {
          clearCurrentTabOwnershipIfUnchanged();
          return {
            ok: false,
            failureKind: "gemini-credential",
            error: getAiCredentialStatusText("gemini-live", "unofficial")
          };
        }
        const [aiProviders, aiKeys] = await Promise.all([
          deps.loadAiProviders(),
          deps.loadAiKeys()
        ]);
        const cred = resolveAiCredentialKey("gemini-live", aiProviders, aiKeys);
        if (!cred.key) {
          clearCurrentTabOwnershipIfUnchanged();
          return {
            ok: false,
            failureKind: "gemini-credential",
            error: getAiCredentialStatusText("gemini-live", cred.status)
          };
        }
        apiKey = cred.key;
      } else {
        const keys = await deps.loadKeys();
        apiKey = String(keys[activeId] || "").trim();
        if (!apiKey) {
          clearCurrentTabOwnershipIfUnchanged();
          return {
            ok: false,
            failureKind: "key-missing",
            error: "未配置 MOSS-LIVE 密钥，请先在设置中填写 API Key"
          };
        }
      }

      const providerType: LiveProviderType = isGeminiLive ? "gemini-live" : "moss-live";
      const [baseUrl, wsUrl] = resolveMossLivePermissionOrigins(
        activeProvider.baseUrl,
        activeProvider.model,
        providerType
      );
      const [hasHttpPerm, hasWsPerm] = await Promise.all([
        deps.hasPermission(baseUrl),
        deps.hasPermission(wsUrl)
      ]);
      const hasPerm = hasHttpPerm && hasWsPerm;
      if (!hasPerm) {
        clearCurrentTabOwnershipIfUnchanged();
        return {
          ok: false,
          failureKind: "permission-denied",
          error: `未授予平台域名权限（${baseUrl}），请在设置中重新保存该平台以授予权限`
        };
      }

      if (this.latestRequestedOwner !== targetSessionId) {
        return { ok: false, error: "会话准备已过期" };
      }

      await deps.setAuthRule(apiKey, baseUrl, providerType);
      ruleInstalledForSession = true;
      this.activeRuleOwner = targetSessionId;

      await deps.ensureOffscreen();

      if (this.latestRequestedOwner !== targetSessionId) {
        await releaseRuleHoldIfOwned();
        return { ok: false, error: "会话准备已过期" };
      }

      return {
        ok: true,
        provider: activeProvider,
        sessionId: targetSessionId,
        ...(typeof activeProvider.liveGeminiNativeSearch === "boolean"
          ? { liveGeminiNativeSearch: activeProvider.liveGeminiNativeSearch }
          : typeof settings.liveGeminiNativeSearch === "boolean"
            ? { liveGeminiNativeSearch: settings.liveGeminiNativeSearch }
            : {}),
        ...(typeof settings.liveLowBandwidth === "boolean"
          ? { liveLowBandwidth: settings.liveLowBandwidth }
          : {})
      };
    } catch (error) {
      clearCurrentTabOwnershipIfUnchanged();
      if (ruleInstalledForSession) {
        await releaseRuleHoldIfOwned();
      }
      return { ok: false, error: readErrorMessage(error) };
    }
  }

  async cleanup(
    sessionId: string,
    clearAuthRule: () => Promise<void> = clearMossLiveWsAuthRule
  ): Promise<LiveSessionCleanupResult> {
    const targetSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!targetSessionId) {
      return { ok: true };
    }
    try {
      if (this.latestRequestedOwner && this.latestRequestedOwner !== targetSessionId) {
        return { ok: true };
      }
      if (this.activeRuleOwner && this.activeRuleOwner !== targetSessionId) {
        return { ok: true };
      }
      this.latestRequestedOwner = null;
      this.activeRuleOwner = null;
      this.ownerTabId = null;
      await clearAuthRule();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: readErrorMessage(error) };
    }
  }

  async cleanupByTab(
    tabId: number,
    clearAuthRule: () => Promise<void> = clearMossLiveWsAuthRule
  ): Promise<LiveSessionCleanupResult> {
    if (this.ownerTabId !== tabId) {
      return { ok: true };
    }
    this.latestRequestedOwner = null;
    this.activeRuleOwner = null;
    this.ownerTabId = null;
    try {
      await clearAuthRule();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: readErrorMessage(error) };
    }
  }
}

export const liveSessionTracker = new LiveSessionTracker();
