import type { ReaderClient, ReaderEvent, ReaderHost } from "@biliscript/reader";
import { dispatch, native, type Preferences } from "../plugins/reader.js";

const commands: Omit<ReaderHost, "startTask"> = {
  getSettings: () => dispatch("getSettings"),
  saveSettings: changes => dispatch("saveSettings", changes),
  listProviders: kind => dispatch("listProviders", kind),
  saveProviders: (kind, providers) => dispatch("saveProviders", kind, providers),
  deleteProvider: (kind, id) => dispatch("deleteProvider", kind, id),
  testProvider: (kind, provider) => dispatch("testProvider", kind, provider),
  listModels: provider => dispatch("listModels", provider),
  loadSubtitles: (...args) => dispatch("loadSubtitles", ...args),
  loadCommunity: clipKey => dispatch("loadCommunity", clipKey),
  loadOverview: clipKey => dispatch("loadOverview", clipKey),
  cancelTask: task => dispatch("cancelTask", task),
  listConversations: () => dispatch("listConversations"),
  loadConversation: id => dispatch("loadConversation", id),
  saveConversation: conversation => dispatch("saveConversation", conversation),
  deleteConversation: id => dispatch("deleteConversation", id),
  saveNoteDraft: (clipKey, markdown) => dispatch("saveNoteDraft", clipKey, markdown),
  saveHighlights: (clipKey, highlights) => dispatch("saveHighlights", clipKey, highlights),
  async exportArtifact(artifact) {
    if (artifact.mode === "clipboard" && artifact.kind === "note") {
      await navigator.clipboard.writeText(artifact.markdown);
      return { ok: true, mode: "clipboard" };
    }
    return { ok: false, error: "手机端暂不支持文件导出，请复制文本。" };
  }
};

export async function createReaderClient(preferences: Preferences, report: (error: unknown) => () => void) {
  let active: { clipKey: string; listener(event: ReaderEvent): void } | undefined;
  let searchNotice: { requestId: string; hide(): void } | undefined;
  function clearSearchNotice() {
    searchNotice?.hide();
    searchNotice = undefined;
  }
  function updateTheme() {
    active?.listener({
      type: "settings", clipKey: active.clipKey,
      changes: { readerTheme: preferences.mode ?? "system", readerPalette: preferences.palette ?? "flyme" }
    });
  }
  await native.addListener("readerEvent", event => {
    if (!active || event.clipKey !== active.clipKey) return;
    if (event.type === "chat" && event.event.type === "notice" &&
        "code" in event.event && event.event.code === "LOCAL_NETWORK") {
      searchNotice = { requestId: event.requestId, hide: report(new Error(event.event.data)) };
      return;
    }
    if ((event.type === "cancelled" || event.type === "failed") && event.requestId === searchNotice?.requestId) {
      clearSearchNotice();
    }
    active.listener(event);
    if (event.type === "snapshot") updateTheme();
  });

  const client: ReaderClient = {
    host: {
      ...commands,
      startTask(task) {
        if (task.kind === "chat") clearSearchNotice();
        return dispatch("startTask", task);
      }
    },
    player: {
      seek: target => native.play(target)
    },
    capabilities: {
      persistsChatTurns: true,
      isFirefox: false,
      hasEmbeddedPlayer: false,
      supportsTts: false,
      supportsLiveCompanion: false,
      supportsBuiltinOfflineAsr: false,
      supportsHoverExplain: false,
      supportsPanelResize: false,
      supportsBrowserSidePanel: false,
      supportsDetachedWindow: false,
      supportsShortcuts: false,
      supportsHostPermissionRecovery: false,
      supportsAgentBridge: false,
      supportsMcp: false,
      supportsScreenshot: false,
      supportsVideoFrames: false
    },
    subscribe(clipKey, listener) {
      active = { clipKey, listener };
      void native.bind({ clipKey }).catch(error => {
        if (active?.listener === listener) report(error);
      });
      return () => {
        if (active?.listener !== listener) return;
        clearSearchNotice();
        active = undefined;
        void native.bind({ clipKey: "" }).catch(report);
      };
    }
  };
  async function refreshSettings() {
    const target = active;
    const [settings, providers] = await Promise.all([dispatch("getSettings"), dispatch("listProviders", "ai")]);
    if (target && target === active) {
      target.listener({ type: "settings", clipKey: target.clipKey, changes: settings });
      updateTheme();
    }
    return providers.some(provider =>
      provider.id === settings.defaultModel && provider.id !== "siliconflow-translate" &&
      provider.enabled !== false && (provider.hasSavedKey || provider.requiresKey === false) &&
      Boolean(settings.defaultAiModel?.trim() || provider.model?.trim())
    );
  }
  return { client, updateTheme, refreshSettings };
}
