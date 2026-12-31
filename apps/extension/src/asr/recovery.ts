import type { TranscriptionResult } from "@biliscript/core/asr/protocol";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import {
  ASR_RECOVERY_KEY, type AsrRecoveryRequest, type AsrRecoverySource, type AsrRecoveryTask
} from "./recovery-protocol.js";

export type { AsrRecoveryTask };

async function call(request: AsrRecoveryRequest) {
  const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "asr-recovery", request });
  if (!response.ok || !("recovery" in response)) {
    throw new Error(("error" in response && response.error) || "无法读取转写进度，请检查扩展连接和本机存储。");
  }
  return response.recovery;
}

export async function listAsrRecoveries(options?: { pagesOnly: boolean }): Promise<AsrRecoveryTask[]> {
  return (await call({ action: "list", ...options })).tasks ?? [];
}

export function watchAsrRecoveries(onChange: () => void) {
  return watchStorageKeys(onChange, { local: [ASR_RECOVERY_KEY] });
}

export async function discardAsrRecovery(id: string) {
  await call({ action: "discard", id });
}

export async function beginAsrRecovery(source: AsrRecoverySource, retry: boolean, resumeId?: string, recover = call) {
  const { id } = await recover({ action: "begin", source, retry, ...(resumeId !== undefined ? { resumeId } : {}) });
  if (!id) throw new Error("创建转写进度失败，请检查本机存储。");
  const timer = setInterval(() => {
    void recover({ action: "heartbeat", id }).catch(() => {});
  }, 30000);
  return {
    id,
    async finish(completed: boolean) {
      clearInterval(timer);
      await recover({ action: "finish", id, completed });
    }
  };
}

export const chunkRecovery = {
  async lookup(id: string, configHash: string, index: number, chunkHash: string) {
    return (await call({ action: "lookup", id, configHash, index, chunkHash })).result ?? null;
  },
  async save(id: string, configHash: string, index: number, chunkHash: string, result: TranscriptionResult) {
    await call({ action: "save", id, configHash, index, chunkHash, result });
  }
};
