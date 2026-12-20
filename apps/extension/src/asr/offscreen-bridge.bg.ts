import {
  BILI_MEDIA_CDN_DOMAINS,
  BILI_MEDIA_ORIGIN_PAGE,
  OFFSCREEN_SENDER_REJECTION_MESSAGE,
  acquireBiliMediaSessionRule,
  ensureOffscreenDocument,
  hasOpenSupportedTabs,
  isOffscreenDocumentSender,
  reapAllBiliMediaSessionRules,
  releaseBiliMediaSessionRule,
  tryCloseOffscreenDocument
} from "../core/offscreen-host.js";
import type {
  MessageSender,
  OffloadTaskResponse,
  OffscreenRequestCloseResponse
} from "../shared/messaging-protocol.js";
import {
  ASR_AUDIO_SESSION_RULE_ID_BASE,
  ASR_AUDIO_SESSION_RULE_ID_MAX,
  createAsrSessionRuleManager
} from "./session-rule-manager.js";
import {
  OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE,
  isOfflineAsrModelResponse,
  type OfflineAsrModelMessage,
  type OfflineAsrModelResponse
} from "./offline-model-protocol.js";

export async function requestOfflineAsrModel(message: OfflineAsrModelMessage): Promise<OfflineAsrModelResponse> {
  await ensureOffscreenDocument();
  const raw: unknown = await chrome.runtime.sendMessage({
    type: OFFSCREEN_OFFLINE_ASR_MODEL_MESSAGE_TYPE,
    op: message.op,
    ...(message.modelId !== undefined ? { modelId: message.modelId } : {}),
    ...(message.sourceId !== undefined ? { sourceId: message.sourceId } : {}),
    ...(message.allowFallback !== undefined ? { allowFallback: message.allowFallback } : {})
  });
  return isOfflineAsrModelResponse(raw) ? raw : { ok: false, error: "离线语音模型服务响应异常" };
}

export const ASR_AUDIO_CDN_DOMAINS = BILI_MEDIA_CDN_DOMAINS;
export const ASR_AUDIO_CDN_DOMAIN = BILI_MEDIA_CDN_DOMAINS[0];
export const ASR_AUDIO_ORIGIN_PAGE = BILI_MEDIA_ORIGIN_PAGE;

export {
  ASR_AUDIO_SESSION_RULE_ID_BASE,
  ASR_AUDIO_SESSION_RULE_ID_MAX,
  createAsrSessionRuleManager,
  isOffscreenDocumentSender
};

function taskOwnerKey(sender: MessageSender): string {
  const tabId = sender?.tab?.id;
  return tabId != null ? "t" + String(tabId) : "o";
}

function toErrorText(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error && error.message) {
    return String(error.message);
  }
  return String(error);
}

export async function reapAllSessionRules(): Promise<void> {
  await reapAllBiliMediaSessionRules();
}

async function prepareOffscreenMediaTask(
  sender: MessageSender,
  sendResponse: (response: OffloadTaskResponse) => void,
  kind: "audio-xhr" | "video-media"
): Promise<void> {
  try {
    const ruleId = await acquireBiliMediaSessionRule(kind, taskOwnerKey(sender));
    sendResponse({ ok: true, ruleId });
  } catch (error) {
    sendResponse({ ok: false, error: toErrorText(error) });
  }
}

export async function handleAsrDecodePrepare(
  _message: unknown,
  sender: MessageSender,
  sendResponse: (response: OffloadTaskResponse) => void
): Promise<void> {
  await prepareOffscreenMediaTask(sender, sendResponse, "audio-xhr");
}

export async function handleVideoFramePrepare(
  _message: unknown,
  sender: MessageSender,
  sendResponse: (response: OffloadTaskResponse) => void
): Promise<void> {
  await prepareOffscreenMediaTask(sender, sendResponse, "video-media");
}

export async function handleAsrDecodeCleanup(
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
    sendResponse({ ok: false, error: toErrorText(error) });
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
    sendResponse({ ok: false, error: toErrorText(error) });
  }
}
