import { sleep } from "@biliscript/core/shared/utils";
import { logWarn } from "@biliscript/core/shared/logging";
import { buildReaderModeUrl, isSupportedPage } from "../bilibili/video-id-shared.js";
import { isToastEligibleHostPage } from "@biliscript/reader/shared/site";
import { DEFAULT_SHORTCUTS } from "@biliscript/core/shared/shortcut-defaults";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "@biliscript/core/settings/current-default-prompts";
import { normalizePlayerAiQuickPrompt } from "@biliscript/core/settings/validators";
import {
  DUPLICATE_CLASSIC_INJECTION_SENTINEL,
  RECEIVING_END_MISSING_SENTINEL,
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isTabHostPermissionError
} from "@biliscript/core/shared/content-error-sentinels";
import type { ContentScriptMessage } from "../shared/messaging-protocol.js";

const READER_TRIGGER_FAILED_TEXT = "阅读模式触发失败，请刷新浏览器网页重试";

const COMMAND_SPECS: Readonly<
  Record<string, { mode: "toggle" | "overview"; actionKey: "toggleReader" | "generateOverview" }>
> = {
  "toggle-reader": { mode: "toggle", actionKey: "toggleReader" },
  "generate-overview": { mode: "overview", actionKey: "generateOverview" }
};

function getErrorMessageText(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message ?? "");
  }
  return "";
}

export function isReceivingEndMissingError(error: unknown): boolean {
  const message = getErrorMessageText(error);
  return (
    message.includes(RECEIVING_END_MISSING_SENTINEL) ||
    /receiving end does not exist/i.test(message)
  );
}

export function isMessagePortClosedError(error: unknown): boolean {
  const message = getErrorMessageText(error);
  return (
    /message port closed/i.test(message) ||
    /message channel closed/i.test(message) ||
    /message manager disconnected/i.test(message) ||
    /disconnected port/i.test(message) ||
    /actor .* destroyed before query/i.test(message)
  );
}

export function isTransientTabMessagingError(error: unknown): boolean {
  return isReceivingEndMissingError(error) || isMessagePortClosedError(error);
}

export function isBenignTabUnavailableError(error: unknown): boolean {
  const message = getErrorMessageText(error);
  return (
    /\bno tab with id\b/i.test(message) ||
    /\binvalid tab id\b/i.test(message) ||
    /\bthe tab was closed\b/i.test(message) ||
    /\btab (?:not found|was closed|was removed)\b/i.test(message) ||
    /\bno frame with id\b/i.test(message) ||
    /\bframe with id \d+ was removed\b/i.test(message) ||
    /\bthe frame was removed\b/i.test(message)
  );
}

export function isTerminalTabError(error: unknown): boolean {
  if (isBenignTabUnavailableError(error) || isTabHostPermissionError(error)) {
    return true;
  }
  const message = getErrorMessageText(error);
  return /\bframe .* error page\b/i.test(message);
}

export interface ReaderEntryFeedbackAdapter {
  clearUnsupportedPageFeedback: (tabId: number) => Promise<void>;
  applyUnsupportedPageFeedback: (tabId: number) => Promise<void>;
  showUnsupportedPageToast: (tabId: number) => Promise<void>;
  showTriggerFailureBadge?: (tabId: number, error?: unknown) => Promise<void>;
  logWarnAlways?: (message: string, detail?: unknown) => void;
}

export type ReaderTriggerMode = "enter" | "toggle" | "overview";

export interface TriggerReaderInTabOptions {
  tabId: number;
  mode: ReaderTriggerMode;
  readerUrl?: string;
  chat?: Extract<ContentScriptMessage, { type: "reader-enter" }>["chat"];
  retries?: number;
  delayMs?: number;
}

export interface ReaderEntryTriggerOptions {
  mode: ReaderTriggerMode;
  tabId: number;
  url?: string;
}

export type ReaderEntryTriggerOutcome = "triggered" | "trigger-failed" | "unsupported";

export interface CommandTabRef {
  id?: number;
  url?: string;
}

export interface CommandSettingsSnapshot {
  shortcuts?: Partial<Record<"toggleReader" | "generateOverview", string>>;
}

export interface QuickActionSettings {
  enablePlayerAiQuickAction?: boolean;
  playerAiActionMode?: string;
  playerAiQuickPrompt?: string;
}

export interface TriggerQuickActionOptions {
  tabId: number;
  settings: QuickActionSettings;
  readerUrl?: string;
}

export interface BackgroundContentOrchestratorDeps {
  probeOnce: (tabId: number) => Promise<string>;
  injectAssets: (tabId: number) => Promise<void>;
  reloadTab: (tabId: number) => Promise<void>;
  waitForTabComplete: (tabId: number, options: { polls: number }) => Promise<boolean>;
  sendMessageToTab: (tabId: number, message: ContentScriptMessage) => Promise<{ ok?: boolean; error?: string }>;
  canInject: (tabId: number) => boolean;
  expectedVersion: string;
  entryFeedback?: ReaderEntryFeedbackAdapter;
  getCommandSettings?: () => Promise<CommandSettingsSnapshot | null>;
  getCommands?: () => Promise<Array<{ name?: string; shortcut?: string }>>;
  queryActiveTab?: () => Promise<CommandTabRef | undefined>;
  logWarn?: (message: string, detail?: unknown) => void;
  delay?: (ms: number) => Promise<void>;
  probeAttempts?: number;
  probeRetryDelayMs?: number;
  readyPolls?: number;
  readyPollIntervalMs?: number;
  reloadWaitPolls?: number;
  reloadSettleDelayMs?: number;
  triggerRetries?: number;
  triggerRetryDelayMs?: number;
}

export interface BackgroundContentOrchestrator {
  ensureReaderContentReady: (tabId: number) => Promise<void>;
  probeContentScriptVersion: (tabId: number) => Promise<string>;
  injectReaderContent: (tabId: number) => Promise<void>;
  triggerReaderInTab: (options: TriggerReaderInTabOptions) => Promise<boolean>;
  triggerReaderEntryInTab: (
    options: ReaderEntryTriggerOptions
  ) => Promise<ReaderEntryTriggerOutcome>;
  handleCommand: (
    command: string,
    commandTab?: CommandTabRef
  ) => Promise<ReaderEntryTriggerOutcome | "ignored">;
  triggerQuickAction: (options: TriggerQuickActionOptions) => Promise<{ ok: true }>;
}

export function createBackgroundContentOrchestrator(deps: BackgroundContentOrchestratorDeps): BackgroundContentOrchestrator {
  const {
    probeOnce,
    injectAssets,
    reloadTab,
    waitForTabComplete,
    sendMessageToTab,
    canInject,
    expectedVersion,
    entryFeedback,
    getCommandSettings,
    getCommands,
    queryActiveTab,
    logWarn: depsLogWarn = logWarn,
    delay = sleep,
    probeAttempts = 3,
    probeRetryDelayMs = 100,
    readyPolls = 5,
    readyPollIntervalMs = 150,
    reloadWaitPolls = 40,
    reloadSettleDelayMs = 120,
    triggerRetries = 12,
    triggerRetryDelayMs = 300
  } = deps;

  async function probeContentScriptVersion(tabId: number): Promise<string> {
    for (let attempt = 0; attempt < probeAttempts; attempt++) {
      try {
        const version = await probeOnce(tabId);
        if (version) {
          return version;
        }
      } catch (error) {
        if (isTerminalTabError(error)) {
          throw error;
        }
        if (!isTransientTabMessagingError(error)) {
          depsLogWarn("[BILISCRIPT] probeContentScriptVersion failed", error);
        }
      }
      if (attempt < probeAttempts - 1) {
        await delay(probeRetryDelayMs);
      }
    }
    return "";
  }

  async function injectReaderContent(tabId: number): Promise<void> {
    try {
      await injectAssets(tabId);
    } catch (error) {
      const message =
        error && typeof error === "object" && "message" in error ? String(error.message || "") : "";
      if (!message.includes(DUPLICATE_CLASSIC_INJECTION_SENTINEL)) {
        throw error;
      }
    }
  }

  async function pollContentReady(tabId: number): Promise<boolean> {
    for (let attempt = 0; attempt < readyPolls; attempt++) {
      if (attempt > 0) {
        await delay(readyPollIntervalMs);
      }
      const version = await probeContentScriptVersion(tabId);
      if (version === expectedVersion) {
        return true;
      }
    }
    return false;
  }

  async function ensureReaderContentReady(tabId: number): Promise<void> {
    if (!canInject(tabId)) {
      return;
    }

    const loadedVersion = await probeContentScriptVersion(tabId);
    if (loadedVersion === expectedVersion) {
      return;
    }

    await injectReaderContent(tabId);
    if (await pollContentReady(tabId)) {
      return;
    }

    if (loadedVersion && loadedVersion !== expectedVersion) {
      await reloadTab(tabId);
      const ready = await waitForTabComplete(tabId, { polls: reloadWaitPolls });
      if (!ready) {
        throw new Error("扩展更新后页面未及时恢复，请刷新浏览器网页重试");
      }
      await delay(reloadSettleDelayMs);
      await injectReaderContent(tabId);
      if (await pollContentReady(tabId)) {
        return;
      }
    }

    throw new Error("扩展脚本未能和当前页面同步，请刷新浏览器网页重试");
  }

  async function triggerReaderMessageWithRecovery(
    tabId: number,
    payload: Extract<ContentScriptMessage, { type: "reader-enter" | "reader-toggle" }>,
    retries = triggerRetries,
    delayMs = triggerRetryDelayMs
  ): Promise<boolean> {
    for (let attempt = 0; attempt < retries; attempt += 1) {
      if (attempt > 0) {
        await delay(delayMs);
      }

      let response: { ok?: boolean; error?: string };
      try {
        response = await sendMessageToTab(tabId, payload);
      } catch (error) {
        if (isReceivingEndMissingError(error)) {
          await ensureReaderContentReady(tabId);
          continue;
        }
        if (isMessagePortClosedError(error)) {
          continue;
        }
        depsLogWarn(`[BILISCRIPT] ${payload.type} message failed`, error);
        throw error;
      }

      if (response?.ok || response?.error === YOUTUBE_BROADCAST_RESTRICTED_MESSAGE) {
        return true;
      }
      if (typeof response?.error === "string" && response.error.trim()) {
        const failure = new Error(response.error.trim());
        depsLogWarn(`[BILISCRIPT] ${payload.type} rejected`, failure);
        throw failure;
      }
    }

    return false;
  }

  async function triggerReaderInTab({
    tabId,
    mode,
    readerUrl = "",
    chat,
    retries = triggerRetries,
    delayMs = triggerRetryDelayMs
  }: TriggerReaderInTabOptions): Promise<boolean> {
    if (mode === "toggle") {
      return triggerReaderMessageWithRecovery(
        tabId,
        { type: "reader-toggle", readerUrl },
        retries,
        delayMs
      );
    }
    const payload: Extract<ContentScriptMessage, { type: "reader-enter" }> = {
      type: "reader-enter",
      readerUrl
    };
    if (mode === "overview") {
      payload.overview = { manual: true };
    } else if (chat) {
      payload.chat = chat;
    }
    return triggerReaderMessageWithRecovery(tabId, payload, retries, delayMs);
  }

  async function triggerReaderEntryInTab({
    mode,
    tabId,
    url
  }: ReaderEntryTriggerOptions): Promise<ReaderEntryTriggerOutcome> {
    if (!tabId) {
      return "unsupported";
    }
    if (isSupportedPage(url)) {
      let triggered = false;
      let triggerError: unknown = null;
      const readerUrl = buildReaderModeUrl(url || "");
      try {
        triggered = await triggerReaderInTab({ tabId, mode, readerUrl });
      } catch (error) {
        triggerError = error;
      }
      if (triggered) {
        await entryFeedback?.clearUnsupportedPageFeedback(tabId);
        return "triggered";
      }
      const label =
        mode === "toggle"
          ? "toggle-reader command: reader-toggle"
          : mode === "overview"
            ? "generate-overview command"
            : "toolbar action click: reader-enter";
      if (triggerError) {
        depsLogWarn(`[BILISCRIPT] ${label} 触发失败`, triggerError);
      } else {
        depsLogWarn(`[BILISCRIPT] ${label} 触发失败（重试耗尽）`);
      }
      if (mode === "enter") {
        await entryFeedback?.showTriggerFailureBadge?.(tabId, triggerError ?? undefined);
      }
      return "trigger-failed";
    }
    await entryFeedback?.applyUnsupportedPageFeedback(tabId);
    if (isToastEligibleHostPage(url)) {
      try {
        await entryFeedback?.showUnsupportedPageToast(tabId);
      } catch (error) {
        (entryFeedback?.logWarnAlways ?? depsLogWarn)(
          "[BILISCRIPT] unsupported-page toast injection failed",
          error
        );
      }
    }
    return "unsupported";
  }

  async function handleCommand(
    command: string,
    commandTab?: CommandTabRef
  ): Promise<ReaderEntryTriggerOutcome | "ignored"> {
    const spec = COMMAND_SPECS[command];
    if (!spec) {
      return "ignored";
    }
    const defaultCombo = DEFAULT_SHORTCUTS[spec.actionKey];
    const settings = getCommandSettings
      ? await getCommandSettings().catch(() => null)
      : null;
    const configured = settings?.shortcuts?.[spec.actionKey];
    if (configured === "") {
      return "ignored";
    }
    if (configured && configured !== defaultCombo) {
      const cmds = getCommands ? await getCommands().catch(() => []) : [];
      const current = (cmds.find((item) => item.name === command)?.shortcut || "").replace(
        /^(?:Ctrl|Command)\+/i,
        "Mod+"
      );
      if (current.toLowerCase() !== configured.toLowerCase()) {
        return "ignored";
      }
    }
    let targetTab = commandTab;
    if (!targetTab?.id || !targetTab?.url) {
      const queried = queryActiveTab ? await queryActiveTab().catch(() => undefined) : undefined;
      targetTab = queried ?? targetTab;
    }
    return triggerReaderEntryInTab({
      mode: spec.mode,
      tabId: targetTab?.id ?? 0,
      ...(targetTab?.url !== undefined ? { url: targetTab.url } : {})
    });
  }

  async function triggerQuickAction({
    tabId,
    settings,
    readerUrl = ""
  }: TriggerQuickActionOptions): Promise<{ ok: true }> {
    if (!settings.enablePlayerAiQuickAction) {
      throw new Error("AI 按钮未开启");
    }
    let url = readerUrl;
    if (url) {
      if (!isSupportedPage(url)) {
        throw new Error("当前网页不是受支持的视频页");
      }
      url = buildReaderModeUrl(url);
    }
    const triggered =
      settings.playerAiActionMode === "overview"
        ? await triggerReaderInTab({ tabId, mode: "overview", readerUrl: url })
        : await triggerReaderInTab({
            tabId,
            mode: "enter",
            readerUrl: url,
            chat:
              settings.playerAiActionMode === "note"
                ? { mode: "note", turnKind: "video-note" }
                : { prompt: normalizePlayerAiQuickPrompt(settings.playerAiQuickPrompt || DEFAULT_PLAYER_AI_QUICK_PROMPT) }
          });
    if (!triggered) {
      throw new Error(READER_TRIGGER_FAILED_TEXT);
    }
    return { ok: true };
  }

  return {
    ensureReaderContentReady,
    probeContentScriptVersion,
    injectReaderContent,
    triggerReaderInTab,
    triggerReaderEntryInTab,
    handleCommand,
    triggerQuickAction
  };
}
