import type { ReaderClient, ReaderEvent, ReaderHost } from "@biliscript/reader";
import { dispatch, native, type Preferences } from "../plugins/reader.js";

const host: ReaderHost = {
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
  startTask: task => dispatch("startTask", task),
  cancelTask: task => dispatch("cancelTask", task),
  listConversations: () => dispatch("listConversations"),
  loadConversation: id => dispatch("loadConversation", id),
  saveConversation: conversation => dispatch("saveConversation", conversation),
  deleteConversation: id => dispatch("deleteConversation", id),
  saveNoteDraft: (clipKey, markdown) => dispatch("saveNoteDraft", clipKey, markdown),
  saveHighlights: (clipKey, highlights) => dispatch("saveHighlights", clipKey, highlights),
  exportArtifact: artifact => dispatch("exportArtifact", artifact)
};

export async function createReaderClient(preferences: Preferences, report: (error: unknown) => void) {
  let active: { clipKey: string; listener(event: ReaderEvent): void } | undefined;
  function updateTheme() {
    active?.listener({
      type: "settings", clipKey: active.clipKey,
      changes: { readerTheme: preferences.mode ?? "system", readerPalette: preferences.palette ?? "flyme" }
    });
  }
  await native.addListener("readerEvent", event => {
    active?.listener(event);
    if (event.type === "snapshot" && event.clipKey === active?.clipKey) updateTheme();
  });

  const client: ReaderClient = {
    host,
    player: {
      async seek() {
        throw new Error("当前无法跳播，请在 B 站打开视频。");
      }
    },
    capabilities: {
      isFirefox: false,
      hasEmbeddedPlayer: false,
      supportsTts: false,
      supportsLiveCompanion: false,
      supportsBuiltinOfflineAsr: false,
      supportsHoverExplain: false,
      supportsPanelResize: false,
      supportsSplitLayout: false,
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
        active = undefined;
        void native.bind({ clipKey: "" }).catch(report);
      };
    }
  };
  return { client, updateTheme };
}
