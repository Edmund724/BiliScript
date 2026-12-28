import {
  countConversationHistory,
  pruneConversationHistoryToLimit
} from "../../chat/conversation-storage.js";
import type { ChatHistoryMaxCount, VideoCacheMaxMb } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import {
  normalizeChatHistoryMaxCount,
  normalizeVideoCacheMaxMb,
  videoCacheMaxMbToBytes
} from "@biliscript/core/settings/validators";
import type { VideoCacheUsage } from "../../subtitle/idb-store.js";
import { clearAllVideoCache } from "../../subtitle/cache.js";
import { resolveActiveSubtitleStore } from "../../subtitle/store-client.js";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { initCustomSelect, setCustomSelectValue } from "@biliscript/reader/ui/custom-select";
import { scheduleStatusAutoClear, setStatus, type SettingsElements } from "./elements.js";
import {
  createOptimisticSettingChannel,
  type KnownSettingsPatch
} from "./scalar-engine.js";

const MB = 1024 * 1024;
const GB = 1024 * MB;

export function formatCacheLimitMb(mb: VideoCacheMaxMb): string {
  return mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`;
}

export function formatCacheBytes(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe === 0) {
    return "0 MB";
  }
  if (safe < MB) {
    const kb = safe / 1024;
    return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  }
  if (safe < GB) {
    const mb = safe / MB;
    return mb < 100 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
  }
  return `${(safe / GB).toFixed(2)} GB`;
}

export function formatVideoCacheUsageText(usage: VideoCacheUsage, limitMb: VideoCacheMaxMb): string {
  return `${formatCacheBytes(usage.totalBytes)} / ${formatCacheLimitMb(limitMb)}`;
}

export interface DataRetentionSettingsController {
  sync(settings: KnownSettingsPatch): void;
  applyStorageChanges(changes: Record<string, chrome.storage.StorageChange>): void;
  refreshUsage(): Promise<void>;
  dispose(): void;
}

export function bindDataRetentionSettings(
  elements: SettingsElements,
  deps: { syncSummaries: () => void }
): DataRetentionSettingsController {
  const chatChannel = createOptimisticSettingChannel<ChatHistoryMaxCount>();
  chatChannel.hydrate(0);
  const cacheChannel = createOptimisticSettingChannel<VideoCacheMaxMb>();
  cacheChannel.hydrate(150);
  let disposed = false;
  let usageRequestSeq = 0;
  let chatUsageSeq = 0;
  let clearingCache = false;
  let pendingChatChange = false;

  const chatSelect = elements.chatHistoryMaxCount;
  const cacheSelect = elements.videoCacheMaxMb;
  const usageEl = elements.videoCacheUsage;
  const clearBtn = elements.clearVideoCacheBtn;

  const getCommittedChatLimit = (): ChatHistoryMaxCount => chatChannel.getCommitted(() => 0);
  const getCommittedCacheLimit = (): VideoCacheMaxMb => cacheChannel.getCommitted(() => 150);

  function renderSelectValues(): void {
    setCustomSelectValue(chatSelect, String(getCommittedChatLimit()));
    initCustomSelect(chatSelect, "custom-select-wrapper");
    setCustomSelectValue(cacheSelect, String(getCommittedCacheLimit()));
    initCustomSelect(cacheSelect, "custom-select-wrapper");
  }

  function renderUsage(usage: VideoCacheUsage): void {
    if (disposed) return;
    usageEl.textContent = formatVideoCacheUsageText(usage, getCommittedCacheLimit());
  }

  async function refreshChatUsage(): Promise<void> {
    const reqId = ++chatUsageSeq;
    const store = resolveActiveSubtitleStore();
    const [history, attachments] = await Promise.allSettled([
      store.getConversationBytes(),
      store.getChatAttachmentsUsage()
    ]);
    if (disposed || reqId !== chatUsageSeq) return;
    elements.conversationUsage.textContent = history.status === "fulfilled" ? formatCacheBytes(history.value) : "—";
    elements.chatAttachmentsUsage.textContent = attachments.status === "fulfilled"
      ? formatCacheBytes(attachments.value.totalBytes) : "—";
  }

  async function refreshUsage(): Promise<void> {
    await Promise.all([refreshVideoUsage(), refreshChatUsage()]);
  }

  async function refreshVideoUsage(): Promise<void> {
    const reqId = ++usageRequestSeq;
    try {
      const usage = await resolveActiveSubtitleStore().getVideoCacheUsage();
      if (disposed || reqId !== usageRequestSeq) return;
      renderUsage(usage);
    } catch {
      if (disposed || reqId !== usageRequestSeq) return;
      usageEl.textContent = `— / ${formatCacheLimitMb(getCommittedCacheLimit())}`;
    }
  }

  async function onClearCache(): Promise<void> {
    if (disposed || clearingCache) return;
    clearingCache = true;
    try {
      const confirmed = await confirmDialog({
        title: "清空视频缓存？",
        message: "将删除缓存的字幕、译文、概览和分段小结。保留导入的 SRT、手动校对的字幕、会话与附件、笔记和高亮。",
        confirmText: "清空缓存",
        danger: true
      });
      if (!confirmed || disposed) return;
      clearBtn.disabled = true;
      await clearAllVideoCache();
      if (disposed) return;
      const status = "视频缓存已清空";
      setStatus(elements, status);
      scheduleStatusAutoClear(elements, status, 3000);
      await refreshVideoUsage();
    } catch {
      if (!disposed) setStatus(elements, "未能清空视频缓存，请重试。", true);
    } finally {
      clearingCache = false;
      if (!disposed) clearBtn.disabled = false;
    }
  }

  const onChatHistoryChange = async (): Promise<void> => {
    if (disposed || pendingChatChange) {
      setCustomSelectValue(chatSelect, String(getCommittedChatLimit()));
      return;
    }
    const nextValue = normalizeChatHistoryMaxCount(chatSelect.value);
    const prevValue = getCommittedChatLimit();
    if (!chatChannel.hasInFlight() && nextValue === prevValue) {
      return;
    }

    pendingChatChange = true;
    try {
      let existingCount = 0;
      if (nextValue > 0) {
        try {
          existingCount = await countConversationHistory();
        } catch {
          existingCount = 0;
        }
      }

      if (disposed) return;

      if (nextValue > 0 && existingCount > nextValue) {
        const dropCount = existingCount - nextValue;
        const confirmed = await confirmDialog({
          message: `当前共有 ${existingCount} 条历史记录，改为保留最近 ${nextValue} 条将立即删除最早的 ${dropCount} 条记录（含对应图片），确定继续吗？`,
          confirmText: "继续裁剪",
          danger: true
        });
        if (disposed) return;
        if (!confirmed) {
          setCustomSelectValue(chatSelect, String(getCommittedChatLimit()));
          return;
        }
      }

      const ok = await chatChannel.commit({
        elements,
        readBaseline: getCommittedChatLimit,
        next: nextValue,
        patch: { chatHistoryMaxCount: nextValue },
        applyOptimistic: () => {
          state.patchSettings({ chatHistoryMaxCount: nextValue });
          deps.syncSummaries();
        },
        applyRollback: (baseline) => {
          if (disposed) return;
          state.patchSettings({ chatHistoryMaxCount: baseline });
          setCustomSelectValue(chatSelect, String(baseline));
          deps.syncSummaries();
        }
      });
      if (disposed || !ok) return;

      if (nextValue > 0) {
        try {
          await pruneConversationHistoryToLimit(nextValue);
          if (!disposed) await refreshChatUsage();
        } catch {
          if (!disposed) {
            setStatus(elements, "保存成功，但历史记录裁剪失败", true);
          }
        }
      }
    } finally {
      pendingChatChange = false;
    }
  };

  const onVideoCacheChange = async (): Promise<void> => {
    if (disposed) return;
    const nextValue = normalizeVideoCacheMaxMb(cacheSelect.value);
    if (!cacheChannel.hasInFlight() && nextValue === getCommittedCacheLimit()) {
      return;
    }

    const ok = await cacheChannel.commit({
      elements,
      readBaseline: getCommittedCacheLimit,
      next: nextValue,
      patch: { videoCacheMaxMb: nextValue },
      applyOptimistic: () => {
        state.patchSettings({ videoCacheMaxMb: nextValue });
        deps.syncSummaries();
      },
      applyRollback: (baseline) => {
        if (disposed) return;
        state.patchSettings({ videoCacheMaxMb: baseline });
        setCustomSelectValue(cacheSelect, String(baseline));
        deps.syncSummaries();
      }
    });
    if (disposed || !ok) return;

    const reqId = ++usageRequestSeq;
    try {
      const res = await resolveActiveSubtitleStore().setVideoCacheMaxBytes(
        videoCacheMaxMbToBytes(nextValue)
      );
      if (disposed || reqId !== usageRequestSeq) return;
      renderUsage(res.usage);
    } catch {
      if (disposed || reqId !== usageRequestSeq) return;
      void refreshVideoUsage();
    }
  };

  const chatChangeListener = (): void => {
    void onChatHistoryChange();
  };
  const cacheChangeListener = (): void => {
    void onVideoCacheChange();
  };

  clearBtn.addEventListener("click", onClearCache);
  chatSelect.addEventListener("change", chatChangeListener);
  cacheSelect.addEventListener("change", cacheChangeListener);

  return {
    sync(settings) {
      chatChannel.hydrate(normalizeChatHistoryMaxCount(settings.chatHistoryMaxCount));
      cacheChannel.hydrate(normalizeVideoCacheMaxMb(settings.videoCacheMaxMb));
      renderSelectValues();
      void refreshUsage();
    },
    applyStorageChanges(changes) {
      let changed = false;
      if (changes.chatHistoryMaxCount) {
        const nextChat = normalizeChatHistoryMaxCount(changes.chatHistoryMaxCount.newValue);
        chatChannel.hydrate(nextChat);
        setCustomSelectValue(chatSelect, String(nextChat));
        changed = true;
      }
      if (changes.videoCacheMaxMb) {
        const nextCache = normalizeVideoCacheMaxMb(changes.videoCacheMaxMb.newValue);
        cacheChannel.hydrate(nextCache);
        setCustomSelectValue(cacheSelect, String(nextCache));
        void refreshVideoUsage();
        changed = true;
      }
      if (changed) {
        deps.syncSummaries();
      }
    },
    refreshUsage,
    dispose() {
      disposed = true;
      chatChannel.invalidateInFlight();
      cacheChannel.invalidateInFlight();
      clearBtn.removeEventListener("click", onClearCache);
      chatSelect.removeEventListener("change", chatChangeListener);
      cacheSelect.removeEventListener("change", cacheChangeListener);
    }
  };
}
