import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import type {
  PlayerTarget, ReaderClient, ReaderEvent, ReaderExport, ReaderSnapshot, ReaderTask, ReaderTaskId
} from "@biliscript/reader";

export function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export function snapshot(video: string): ReaderSnapshot {
  return {
    clip: {
      title: `视频 ${video}`,
      site: "bilibili",
      pageIndex: 3,
      subtitleBody: [{ from: 8.5, to: 12, content: `${video} 的字幕` }]
    },
    overview: {
      summary: `${video} 的概览`,
      chapters: [{ title: `${video} 的章节`, from: 4, to: 25, summary: "章节摘要" }],
      quotes: [{ from: 9, content: "精选金句" }]
    },
    noteDraft: `${video} 的笔记`,
    highlights: [],
    activeTasks: []
  };
}

export function memoryClient() {
  const videos: Record<string, ReaderSnapshot> = { A: snapshot("A"), B: snapshot("B") };
  const subscribers = new Set<(event: ReaderEvent) => void>();
  const tasks: ReaderTask[] = [];
  const cancelled: ReaderTaskId[] = [];
  const targets: PlayerTarget[] = [];
  const exports: ReaderExport[] = [];
  const settings = { ...DEFAULT_SETTINGS };
  const client: ReaderClient = {
    capabilities: {
      isFirefox: false, hasEmbeddedPlayer: false, supportsTts: false, supportsLiveCompanion: false,
      supportsBuiltinOfflineAsr: false, supportsHoverExplain: false, supportsPanelResize: false,
      supportsBrowserSidePanel: false, supportsDetachedWindow: false, supportsShortcuts: false,
      supportsHostPermissionRecovery: false, supportsAgentBridge: false, supportsMcp: false,
      supportsScreenshot: false, supportsVideoFrames: false
    },
    subscribe(clipKey, listener) {
      subscribers.add(listener);
      listener(roundTrip({ type: "snapshot", clipKey, snapshot: videos[clipKey]! }));
      return () => subscribers.delete(listener);
    },
    player: { async seek(target) { targets.push(roundTrip(target)); } },
    host: {
      async getSettings() { return roundTrip(settings); },
      async saveSettings(patch) { Object.assign(settings, roundTrip(patch)); },
      async listProviders() { return []; },
      async saveProviders(_kind, items) { return roundTrip(items); },
      async deleteProvider() { return []; },
      async testProvider() { return { ok: true }; },
      async listModels() { return []; },
      async loadSubtitles(clipKey) { return roundTrip({ body: videos[clipKey]!.clip.subtitleBody ?? [] }); },
      async loadCommunity() {
        return { comments: { comments: [], status: "empty" }, danmaku: { digest: null, status: "empty" } };
      },
      async loadOverview(clipKey) { return roundTrip(videos[clipKey]!.overview); },
      async startTask(task) { tasks.push(roundTrip(task)); },
      async cancelTask(task) { cancelled.push(roundTrip(task)); },
      async listConversations() { return []; },
      async loadConversation() { return null; },
      async saveConversation() {},
      async deleteConversation() {},
      async saveNoteDraft(clipKey, markdown) { videos[clipKey]!.noteDraft = roundTrip(markdown); },
      async saveHighlights(clipKey, items) { videos[clipKey]!.highlights = roundTrip(items); },
      async exportArtifact(file) {
        exports.push(roundTrip(file));
        return { ok: true, mode: file.mode };
      }
    }
  };
  function emit(event: ReaderEvent): void {
    subscribers.forEach(listener => listener(roundTrip(event)));
  }
  return { client, tasks, targets, exports, videos, settings, cancelled, subscribers, emit };
}
