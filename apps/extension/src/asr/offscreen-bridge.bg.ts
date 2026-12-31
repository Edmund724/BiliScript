import { ensureOffscreenDocument } from "../core/offscreen-host.js";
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
