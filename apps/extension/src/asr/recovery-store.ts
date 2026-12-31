import { parseAsrChunkResult, type TranscriptionResult } from "@biliscript/core/asr/protocol";
import type { SubtitleIdbStore } from "../subtitle/idb-leaf.js";
import {
  ASR_RECOVERY_KEY, RECOVERY_RETENTION_MS, type AsrRecoveryReply, type AsrRecoveryRequest,
  type AsrRecoverySource, type AsrRecoveryTask
} from "./recovery-protocol.js";

interface Entry extends AsrRecoverySource {
  id: string;
  bucket: string;
  updatedAt: number;
  configHash: string;
  chunks: Record<number, { hash: string; saved: boolean }>;
}

function summary(entry: Entry, busy: boolean): AsrRecoveryTask {
  const { site, bvid, cid, title, pageIndex, id, updatedAt } = entry;
  return { site, bvid, cid, title, pageIndex, id, updatedAt, busy,
    completedChunks: Object.values(entry.chunks).filter(chunk => chunk.saved).length };
}

function cleanResult(raw: unknown): TranscriptionResult {
  const result = parseAsrChunkResult(raw);
  if (result?.text === undefined) throw new Error("转写片段损坏，请删除进度后重新转写。");
  return {
    text: result.text,
    ...(result.segments ? { segments: result.segments } : {}),
    ...(result.words ? { words: result.words } : {})
  };
}

const chunkKey = (entry: Entry, index: number) => ASR_RECOVERY_KEY + ":" + entry.bucket + ":" + index;

export function createAsrRecoveryStore(
  store: Pick<SubtitleIdbStore, "getStoreMeta" | "putStoreMeta" | "deleteStoreMeta">,
  notify: () => Promise<void>, now: () => number = Date.now
) {
  let serial = Promise.resolve();
  const active = new Map<string, number>();

  function busy(id: string) {
    return (active.get(id) ?? 0) > now();
  }

  async function remove(entries: Entry[], entry: Entry) {
    for (const index of Object.keys(entry.chunks)) await store.deleteStoreMeta(chunkKey(entry, Number(index)));
    entries.splice(entries.indexOf(entry), 1);
    active.delete(entry.id);
  }

  async function handle(request: AsrRecoveryRequest): Promise<AsrRecoveryReply> {
    if (request.action === "heartbeat") {
      active.set(request.id, now() + 90000);
      return {};
    }
    const entries = await store.getStoreMeta<Entry[]>(ASR_RECOVERY_KEY) ?? [];
    const commit = async () => {
      if (entries.length) await store.putStoreMeta(ASR_RECOVERY_KEY, entries);
      else await store.deleteStoreMeta(ASR_RECOVERY_KEY);
      await notify().catch(() => {});
    };
    const expired = entries.filter(entry => !busy(entry.id) && now() - entry.updatedAt >= RECOVERY_RETENTION_MS);
    for (const entry of expired) await remove(entries, entry);
    if (expired.length) await commit();

    if (request.action === "list") {
      const visible = request.pagesOnly ? entries.filter(entry => !entry.origin) : entries;
      return { tasks: visible.map(entry => summary(entry, busy(entry.id))).sort((a, b) => b.updatedAt - a.updatedAt) };
    }
    if (request.action === "begin") {
      const { site, bvid, cid, title, pageIndex, durationSec, audioTrackId, origin } = request.source;
      if ((site !== "bilibili" && site !== "youtube") || !bvid || !cid) throw new Error("无法识别当前视频。");
      const previous = entries.find(item => item.site === site && item.bvid === bvid && item.cid === cid);
      if (request.resumeId !== undefined && previous?.id !== request.resumeId) {
        throw new Error("这条转写进度已更新或过期，请重新查看。");
      }
      if (previous) {
        if (busy(previous.id)) throw new Error("该视频正在转写，请等待当前任务完成。");
        if (origin && previous.origin !== origin) {
          throw new Error("此视频有其他来源的转写进度，请在字幕页手动继续或删除进度。");
        }
        if (!request.resumeId && !request.retry) throw new Error("有未完成的转写，请在字幕页手动继续或删除进度。");
        if (previous.audioTrackId !== audioTrackId || (durationSec && previous.durationSec && Math.abs(previous.durationSec - durationSec) > 1)) {
          throw new Error("音轨或时长已变化，请切回原音轨或删除进度后重新转写。");
        }
        active.delete(previous.id);
      }
      const id = crypto.randomUUID();
      if (previous) {
        previous.id = id;
        if (!origin) delete previous.origin;
      } else entries.push({
        ...(origin ? { origin } : {}),
        id, bucket: id, site, bvid, cid, title: title.slice(0, 200), pageIndex, audioTrackId, durationSec,
        chunks: {}, configHash: "", updatedAt: now()
      });
      active.set(id, now() + 90000);
      await commit();
      return { id };
    }

    const entry = entries.find(item => item.id === request.id);
    if (!entry) {
      if (request.action === "finish") return {};
      throw new Error("转写任务已变更，请重新查看进度。");
    }
    switch (request.action) {
      case "discard":
        if (busy(entry.id)) throw new Error("该视频正在转写，请先取消转写。");
        await remove(entries, entry);
        await commit();
        return {};
      case "finish":
        active.delete(entry.id);
        if (request.completed || !entry.configHash) await remove(entries, entry);
        await commit();
        return {};
      case "save": case "lookup": {
        const { index, configHash, chunkHash } = request;
        if (!Number.isSafeInteger(index) || index < 0 || !/^[a-f0-9]{64}$/.test(configHash) || !/^[a-f0-9]{64}$/.test(chunkHash)) {
          throw new Error("转写片段标识无效。");
        }
        if (entry.configHash && entry.configHash !== configHash) {
          throw new Error("转写平台、模型或语言已变化，请恢复原配置或删除进度后重新转写。");
        }
        const previous = entry.chunks[index];
        if (previous && previous.hash !== chunkHash) throw new Error("音频片段与原任务不符，请删除进度后重新转写。");
        if (request.action === "lookup") {
          if (!previous) {
            entry.configHash = configHash;
            entry.chunks[index] = { hash: chunkHash, saved: false };
            entry.updatedAt = now();
            await store.putStoreMeta(ASR_RECOVERY_KEY, entries);
            return { result: null };
          }
          const cached = await store.getStoreMeta(chunkKey(entry, index));
          if (!cached && !previous.saved) return { result: null };
          return { result: cleanResult(cached) };
        }
        if (!previous) throw new Error("该片段尚未核对，无法保存。");
        await store.putStoreMeta(chunkKey(entry, index), cleanResult(request.result));
        previous.saved = true;
        entry.updatedAt = now();
        await store.putStoreMeta(ASR_RECOVERY_KEY, entries);
        return {};
      }
      default:
        request satisfies never;
        throw new Error("不支持的转写恢复操作。");
    }
  }

  return (request: AsrRecoveryRequest) => {
    const result = serial.then(() => handle(request));
    serial = result.then(() => {}, () => {});
    return result;
  };
}
