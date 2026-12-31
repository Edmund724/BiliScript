import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { OFFSCREEN_CREATE_REASONS, OFFSCREEN_URL } from "../shared/offscreen-constants.js";
import type {
  MessageSender,
  OffloadTaskResponse,
  OffscreenRequestCloseResponse
} from "../shared/messaging-protocol.js";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import { createMediaSessionRuleManager } from "./media-session-rule-manager.js";

export const BILI_MEDIA_CDN_DOMAINS = ["bilivideo.com", "bilivideo.cn", "akamaized.net"] as const;
export const BILI_MEDIA_ORIGIN_PAGE = "https://www.bilibili.com" as const;
export const BILIBILI_TAB_URL_PATTERN = "*://*.bilibili.com/*" as const;
export const YOUTUBE_TAB_URL_PATTERN = "https://www.youtube.com/*" as const;
export const SUPPORTED_TAB_URL_PATTERNS = [
  BILIBILI_TAB_URL_PATTERN,
  YOUTUBE_TAB_URL_PATTERN
] as const;

export const INDEX_TRANSLATE_SESSION_RULE_ID = 9003;
export const INDEX_TRANSLATE_DOMAIN = "index-translate.bilibili.com" as const;
export const INDEX_TRANSLATE_ORIGIN_HEADER = "https://index-translate.bilibili.com" as const;
export const INDEX_TRANSLATE_USER_AGENT_VALUE = "Index-Translate-Client/1.0" as const;

export const OFFSCREEN_IFRAME_ID = "biliscript-offscreen-iframe";
export const OFFSCREEN_SENDER_REJECTION_MESSAGE = "仅接受 offscreen 文档发送" as const;
export const NON_TAB_DNR_TAB_ID = -1;

export type BiliMediaSessionRuleKind = "audio-xhr" | "video-media";

const OFFSCREEN_ALREADY_EXISTS_RE = /already exist|single offscreen/i;
const OFFSCREEN_JUSTIFICATION =
  "Run AI streams, ASR audio decoding, live companion sessions, and background video frame capture.";

type LifecycleOpKind = "ensure" | "close";

interface QueuedLifecycleOp {
  kind: LifecycleOpKind;
  promise: Promise<boolean>;
  run: () => Promise<boolean>;
  resolve: (value: boolean) => void;
  reject: (reason: unknown) => void;
}

const mediaSessionRuleManager = createMediaSessionRuleManager();

let inflightIframePromise: Promise<boolean> | null = null;
let cancelInflightIframe: ((reason: Error) => void) | null = null;

let activeLifecycleOp: LifecycleOpKind | null = null;
let activeEnsurePromise: Promise<boolean> | null = null;
let queuedEnsureEntry: QueuedLifecycleOp | null = null;
let ensureGeneration = 0;
const lifecycleQueue: QueuedLifecycleOp[] = [];

function hasNativeOffscreenCreate(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return typeof chrome !== "undefined" && typeof chrome.offscreen?.createDocument === "function";
}

function hasNativeOffscreenClose(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return typeof chrome !== "undefined" && typeof chrome.offscreen?.closeDocument === "function";
}

function hasDomBody(): boolean {
  return typeof document !== "undefined" && Boolean(document.body);
}

function getExistingOffscreenIframe(): HTMLIFrameElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const node = document.getElementById(OFFSCREEN_IFRAME_ID);
  if (typeof HTMLIFrameElement !== "undefined" && node instanceof HTMLIFrameElement) {
    return node;
  }
  return null;
}

function isLiveOffscreenIframe(iframe: HTMLIFrameElement | null): iframe is HTMLIFrameElement {
  return iframe !== null && iframe.contentWindow !== null;
}

async function hasExistingOffscreenDocument(url: string): Promise<boolean> {
  if (typeof chrome.runtime?.getContexts !== "function") {
    return false;
  }
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [url]
    });
    return Array.isArray(contexts) && contexts.length > 0;
  } catch (error) {
    logWarn("[BILISCRIPT] chrome.runtime.getContexts failed", {
      error: getErrorMessage(error)
    });
    return false;
  }
}

export async function hasOffscreenDocument(): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.getURL !== "function") {
    return false;
  }
  if (
    (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") ||
    (!hasNativeOffscreenCreate() && !hasNativeOffscreenClose())
  ) {
    return isLiveOffscreenIframe(getExistingOffscreenIframe());
  }
  return hasExistingOffscreenDocument(chrome.runtime.getURL(OFFSCREEN_URL));
}

export async function hasOpenBilibiliTabs(): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
    return true;
  }
  try {
    const tabs = await chrome.tabs.query({ url: BILIBILI_TAB_URL_PATTERN });
    return Array.isArray(tabs) && tabs.length > 0;
  } catch {
    return true;
  }
}

export async function hasOpenSupportedTabs(): Promise<boolean> {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
    return true;
  }
  try {
    const tabs = await chrome.tabs.query({ url: [...SUPPORTED_TAB_URL_PATTERNS] });
    return Array.isArray(tabs) && tabs.length > 0;
  } catch {
    return true;
  }
}

function ensureOffscreenIframe(url: string): Promise<boolean> {
  if (inflightIframePromise) {
    return inflightIframePromise;
  }
  if (isLiveOffscreenIframe(getExistingOffscreenIframe())) {
    return Promise.resolve(true);
  }
  document.getElementById(OFFSCREEN_IFRAME_ID)?.remove();

  let settled = false;
  const promise = new Promise<boolean>((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.id = OFFSCREEN_IFRAME_ID;
    iframe.hidden = true;
    iframe.style.display = "none";

    const clearInflight = () => {
      iframe.removeEventListener("load", onLoad);
      iframe.removeEventListener("error", onError);
      if (cancelInflightIframe === onCancel) {
        cancelInflightIframe = null;
      }
      inflightIframePromise = null;
    };
    const onLoad = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearInflight();
      resolve(true);
    };
    const onError = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearInflight();
      iframe.remove();
      const error = new Error(`Failed to load offscreen iframe: ${url}`);
      logWarn("[BILISCRIPT] ensureOffscreenDocument iframe load failed", {
        error: error.message
      });
      reject(error);
    };
    const onCancel = (reason: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearInflight();
      reject(reason);
    };

    cancelInflightIframe = onCancel;
    iframe.addEventListener("load", onLoad);
    iframe.addEventListener("error", onError);
    try {
      iframe.src = url;
      document.body.appendChild(iframe);
    } catch (error) {
      settled = true;
      clearInflight();
      iframe.remove();
      reject(error);
    }
  });

  if (!settled) {
    inflightIframePromise = promise;
  }
  return promise;
}

async function performEnsureOffscreenDocument(): Promise<boolean> {
  const url = chrome.runtime.getURL(OFFSCREEN_URL);
  if (
    (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") ||
    !hasNativeOffscreenCreate()
  ) {
    if (hasDomBody()) {
      return ensureOffscreenIframe(url);
    }
    throw new Error("Offscreen document host is unavailable in this environment.");
  }
  if (await hasExistingOffscreenDocument(url)) {
    return true;
  }
  try {
    await chrome.offscreen.createDocument({
      url,
      reasons: [...OFFSCREEN_CREATE_REASONS],
      justification: OFFSCREEN_JUSTIFICATION
    });
    return true;
  } catch (error) {
    if (OFFSCREEN_ALREADY_EXISTS_RE.test(getErrorMessage(error))) {
      return true;
    }
    logWarn("[BILISCRIPT] ensureOffscreenDocument createDocument failed", {
      error: getErrorMessage(error)
    });
    throw error;
  }
}

async function performCloseOffscreenDocument(): Promise<void> {
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    hasNativeOffscreenClose()
  ) {
    await chrome.offscreen.closeDocument();
    return;
  }
  if (cancelInflightIframe) {
    cancelInflightIframe(new Error("Offscreen iframe closed before load completed."));
  }
  const existing = getExistingOffscreenIframe();
  if (existing) {
    existing.src = "about:blank";
    existing.remove();
  }
}

function drainLifecycleQueue(): void {
  if (activeLifecycleOp !== null) {
    return;
  }
  const next = lifecycleQueue.shift();
  if (!next) {
    return;
  }
  if (queuedEnsureEntry === next) {
    queuedEnsureEntry = null;
  }
  activeLifecycleOp = next.kind;
  if (next.kind === "ensure") {
    activeEnsurePromise = next.promise;
  }

  let taskPromise: Promise<boolean>;
  try {
    taskPromise = Promise.resolve(next.run());
  } catch (error) {
    taskPromise = Promise.reject(error);
  }

  void taskPromise.then(
    (value) => {
      next.resolve(value);
    },
    (reason) => {
      next.reject(reason);
    }
  ).finally(() => {
    activeLifecycleOp = null;
    if (activeEnsurePromise === next.promise) {
      activeEnsurePromise = null;
    }
    drainLifecycleQueue();
  });
}

function startActiveLifecycleOp(kind: LifecycleOpKind, run: () => Promise<boolean>): Promise<boolean> {
  activeLifecycleOp = kind;
  let taskPromise: Promise<boolean>;
  try {
    taskPromise = Promise.resolve(run());
  } catch (error) {
    taskPromise = Promise.reject(error);
  }

  const tracked = new Promise<boolean>((resolve, reject) => {
    void taskPromise.then(resolve, reject).finally(() => {
      activeLifecycleOp = null;
      if (activeEnsurePromise === tracked) {
        activeEnsurePromise = null;
      }
      drainLifecycleQueue();
    });
  });

  if (kind === "ensure") {
    activeEnsurePromise = tracked;
  }
  return tracked;
}

function enqueueLifecycleOp(kind: LifecycleOpKind, run: () => Promise<boolean>): QueuedLifecycleOp {
  let resolveFn: ((value: boolean) => void) | null = null;
  let rejectFn: ((reason: unknown) => void) | null = null;
  const promise = new Promise<boolean>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  const entry: QueuedLifecycleOp = {
    kind,
    promise,
    run,
    resolve: (value) => resolveFn?.(value),
    reject: (reason) => rejectFn?.(reason)
  };
  lifecycleQueue.push(entry);
  return entry;
}

export function ensureOffscreenDocument(): Promise<boolean> {
  ensureGeneration += 1;

  if (activeLifecycleOp === "ensure" && lifecycleQueue.length === 0 && activeEnsurePromise) {
    return activeEnsurePromise;
  }
  if (
    lifecycleQueue.length > 0 &&
    queuedEnsureEntry !== null &&
    lifecycleQueue[lifecycleQueue.length - 1] === queuedEnsureEntry
  ) {
    return queuedEnsureEntry.promise;
  }
  if (activeLifecycleOp === null) {
    return startActiveLifecycleOp("ensure", performEnsureOffscreenDocument);
  }
  const entry = enqueueLifecycleOp("ensure", performEnsureOffscreenDocument);
  queuedEnsureEntry = entry;
  return entry.promise;
}

export function recreateOffscreenDocument(): Promise<boolean> {
  ensureGeneration += 1;
  const runRecreate = async (): Promise<boolean> => {
    try {
      await performCloseOffscreenDocument();
    } catch (error) {
      const missing = /no current offscreen document/i.test(getErrorMessage(error));
      if (!missing) {
        let stillExists = true;
        if (typeof chrome.runtime?.getContexts === "function") {
          try {
            const contexts = await chrome.runtime.getContexts({
              contextTypes: ["OFFSCREEN_DOCUMENT"],
              documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
            });
            stillExists = Array.isArray(contexts) && contexts.length > 0;
          } catch {
          }
        }
        if (stillExists) {
          throw error;
        }
      }
    }
    return performEnsureOffscreenDocument();
  };
  if (activeLifecycleOp === null) {
    return startActiveLifecycleOp("ensure", runRecreate);
  }
  const entry = enqueueLifecycleOp("ensure", runRecreate);
  queuedEnsureEntry = entry;
  return entry.promise;
}

export function tryCloseOffscreenDocument(): Promise<boolean> {
  const enqueuedGeneration = ensureGeneration;
  const runClose = async (): Promise<boolean> => {
    if (ensureGeneration > enqueuedGeneration) {
      return false;
    }
    await performCloseOffscreenDocument();
    return true;
  };

  if (activeLifecycleOp === null) {
    return startActiveLifecycleOp("close", runClose);
  }

  const entry = enqueueLifecycleOp("close", runClose);
  queuedEnsureEntry = null;

  if (activeLifecycleOp === "ensure" && !hasNativeOffscreenCreate() && cancelInflightIframe) {
    cancelInflightIframe(new Error("Offscreen iframe closed before load completed."));
  }

  return entry.promise;
}

export async function closeOffscreenDocument(): Promise<void> {
  await tryCloseOffscreenDocument();
}

export function isOffscreenDocumentSender(sender: MessageSender): boolean {
  return !sender?.tab && sender?.url === chrome.runtime.getURL(OFFSCREEN_URL);
}

function taskOwnerKey(sender: MessageSender): string {
  const tabId = sender?.tab?.id;
  return tabId != null ? "t" + String(tabId) : "o";
}

function toHandlerErrorText(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error && error.message) {
    return String(error.message);
  }
  return String(error);
}

export async function handleMediaSessionRulePrepare(
  kind: BiliMediaSessionRuleKind,
  sender: MessageSender,
  sendResponse: (response: OffloadTaskResponse) => void
): Promise<void> {
  try {
    const ruleId = await acquireBiliMediaSessionRule(kind, taskOwnerKey(sender));
    sendResponse({ ok: true, ruleId });
  } catch (error) {
    sendResponse({ ok: false, error: toHandlerErrorText(error) });
  }
}

export async function handleMediaSessionRuleCleanup(
  message: unknown,
  sender: MessageSender,
  sendResponse: (response: OffloadTaskResponse) => void
): Promise<void> {
  try {
    const ruleId =
      typeof message === "object" && message !== null && "ruleId" in message ? Number(message.ruleId) || 0 : 0;
    if (ruleId > 0) {
      await releaseBiliMediaSessionRule(ruleId, taskOwnerKey(sender));
    }
    sendResponse({ ok: true });
  } catch (error) {
    sendResponse({ ok: false, error: toHandlerErrorText(error) });
  }
}

export async function handleOffscreenRequestClose(
  message: unknown,
  sender: MessageSender,
  sendResponse: (response: OffscreenRequestCloseResponse) => void
): Promise<void> {
  if (!isOffscreenDocumentSender(sender)) {
    sendResponse({ ok: false, error: OFFSCREEN_SENDER_REJECTION_MESSAGE });
    return;
  }
  const onlyIfNoBilibiliTabs = Boolean(
    typeof message === "object" &&
      message !== null &&
      "onlyIfNoBilibiliTabs" in message &&
      message.onlyIfNoBilibiliTabs
  );
  try {
    if (onlyIfNoBilibiliTabs && (await hasOpenSupportedTabs())) {
      sendResponse({ ok: true, closed: false });
      return;
    }
    const closed = await tryCloseOffscreenDocument();
    sendResponse(closed ? { ok: true } : { ok: true, closed: false });
  } catch (error) {
    sendResponse({ ok: false, error: toHandlerErrorText(error) });
  }
}

function resolveExtensionInitiatorDomain(): string | null {
  if (typeof chrome === "undefined") {
    return null;
  }
  const getHostnameFromRuntimeUrl = (): string | null => {
    let baseUrl: unknown;
    try {
      baseUrl = chrome.runtime?.getURL?.("");
    } catch (error) {
      logWarn("[BILISCRIPT] resolveExtensionInitiatorDomain chrome.runtime.getURL failed", {
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
    if (typeof baseUrl !== "string" || !baseUrl) {
      return null;
    }
    try {
      const hostname = new URL(baseUrl).hostname.trim();
      if (hostname) {
        return hostname;
      }
    } catch (error) {
      logWarn("[BILISCRIPT] resolveExtensionInitiatorDomain failed to parse runtime URL", {
        baseUrl,
        error: error instanceof Error ? error.message : String(error)
      });
    }
    return null;
  };
  if (isFirefoxRuntime()) {
    return getHostnameFromRuntimeUrl();
  }
  const runtimeId = typeof chrome.runtime?.id === "string" ? chrome.runtime.id.trim() : "";
  if (runtimeId && !runtimeId.includes("@")) {
    return runtimeId;
  }
  return getHostnameFromRuntimeUrl();
}

export async function updateExtensionScopedSessionRule(
  ruleId: number,
  action: chrome.declarativeNetRequest.RuleAction,
  baseCondition: chrome.declarativeNetRequest.RuleCondition
): Promise<void> {
  const initiatorDomain = resolveExtensionInitiatorDomain();
  const normalizedBaseCondition: chrome.declarativeNetRequest.RuleCondition = {
    ...baseCondition,
    tabIds: baseCondition.tabIds ?? [NON_TAB_DNR_TAB_ID]
  };
  const scopedCondition: chrome.declarativeNetRequest.RuleCondition = initiatorDomain
    ? {
        ...normalizedBaseCondition,
        initiatorDomains: [initiatorDomain]
      }
    : normalizedBaseCondition;

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action,
          condition: scopedCondition
        }
      ]
    });
  } catch (error) {
    if (!isFirefoxRuntime() || !initiatorDomain) {
      throw error;
    }
    logWarn("[BILISCRIPT] Firefox DNR initiatorDomains rejected, falling back to tabIds-only isolation", {
      error: getErrorMessage(error)
    });
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action,
          condition: normalizedBaseCondition
        }
      ]
    });
  }
}

async function addBiliMediaSessionRule(ruleId: number, kind: BiliMediaSessionRuleKind): Promise<void> {
  const id = Number(ruleId) || 0;
  if (id <= 0) {
    throw new Error("缺少防盗链规则 id");
  }
  const isVideoMedia = kind === "video-media";
  const action: chrome.declarativeNetRequest.RuleAction = {
    type: "modifyHeaders",
    requestHeaders: [
      { header: "Referer", operation: "set", value: BILI_MEDIA_ORIGIN_PAGE },
      { header: "Origin", operation: "set", value: BILI_MEDIA_ORIGIN_PAGE }
    ],
    ...(isVideoMedia
      ? {
          responseHeaders: [
            { header: "Access-Control-Allow-Origin", operation: "set", value: "*" }
          ]
        }
      : {})
  };
  await updateExtensionScopedSessionRule(id, action, {
    requestDomains: [...BILI_MEDIA_CDN_DOMAINS],
    tabIds: [NON_TAB_DNR_TAB_ID],
    resourceTypes: [isVideoMedia ? "media" : "xmlhttprequest"]
  });
}

export async function acquireBiliMediaSessionRule(
  kind: BiliMediaSessionRuleKind,
  ownerKey = "o"
): Promise<number> {
  let ruleId = 0;
  try {
    await mediaSessionRuleManager.ensureReconciled();
    await mediaSessionRuleManager.reapOrphans();
    ruleId = await mediaSessionRuleManager.allocate(ownerKey);
    await ensureOffscreenDocument();
    await addBiliMediaSessionRule(ruleId, kind);
    return ruleId;
  } catch (error) {
    if (ruleId) {
      mediaSessionRuleManager.release(ruleId);
    }
    throw error;
  }
}

export async function releaseBiliMediaSessionRule(ruleId: number, ownerKey?: string): Promise<void> {
  const id = Number(ruleId) || 0;
  if (id <= 0) {
    return;
  }
  if (ownerKey !== undefined) {
    const recordedOwner = mediaSessionRuleManager.getOwner(id);
    if (recordedOwner && recordedOwner !== ownerKey) {
      throw new Error("防盗链规则不属于当前来源");
    }
  }
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id]
  });
  mediaSessionRuleManager.release(id);
}

export async function withBiliMediaSessionRule<T>(
  kind: BiliMediaSessionRuleKind,
  run: () => Promise<T>,
  ownerKey?: string
): Promise<T> {
  const ruleId = await acquireBiliMediaSessionRule(kind, ownerKey);
  try {
    return await run();
  } finally {
    await releaseBiliMediaSessionRule(ruleId, ownerKey);
  }
}

export async function reapAllBiliMediaSessionRules(): Promise<void> {
  await mediaSessionRuleManager.clearAll();
}

export function getBiliMediaSessionRuleOwner(ruleId: number): string {
  return mediaSessionRuleManager.getOwner(ruleId) ?? "";
}

export async function ensureIndexTranslateSessionRule(): Promise<void> {
  if (
    typeof chrome === "undefined" ||
    !chrome.declarativeNetRequest ||
    typeof chrome.declarativeNetRequest.updateSessionRules !== "function"
  ) {
    return;
  }
  await updateExtensionScopedSessionRule(
    INDEX_TRANSLATE_SESSION_RULE_ID,
    {
      type: "modifyHeaders",
      requestHeaders: [
        { header: "User-Agent", operation: "set", value: INDEX_TRANSLATE_USER_AGENT_VALUE },
        { header: "Origin", operation: "set", value: INDEX_TRANSLATE_ORIGIN_HEADER }
      ]
    },
    {
      requestDomains: [INDEX_TRANSLATE_DOMAIN],
      tabIds: [NON_TAB_DNR_TAB_ID],
      resourceTypes: ["xmlhttprequest"]
    }
  );
}
