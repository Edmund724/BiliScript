import { extractYoutubeVideoId } from "../shared/site.js";
import { withTimeout } from "../shared/error-helpers.js";
import type { AgentBridgeContentSubtitlesResult } from "../agent-bridge/protocol.js";
import type { AgentBridgeSubtitlesResponse } from "../shared/messaging-protocol.js";

const KEY = "biliscript_yt_temp_tabs_v1";
const DEFAULT_TIMEOUT_MS = 22_000;

export interface YoutubeTempTabDeps {
  createTab: (props: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
  updateTab: (tabId: number, props: chrome.tabs.UpdateProperties) => Promise<chrome.tabs.Tab | undefined>;
  removeTab: (tabId: number) => Promise<void>;
  waitForTabComplete: (tabId: number, opts?: { timeoutMs?: number }) => Promise<boolean>;
  ensureContentReady: (tabId: number) => Promise<void>;
  requestSubtitles: (tabId: number) => Promise<AgentBridgeSubtitlesResponse | undefined>;
  storage?: {
    get: (keys: string[]) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
  };
}

export interface YoutubeTempTabCollectOptions {
  timeoutMs?: number;
  requestId?: string;
}

export interface YoutubeTempTabCollector {
  collect: (url: string, options?: YoutubeTempTabCollectOptions) => Promise<AgentBridgeContentSubtitlesResult>;
  cancel: (requestId: string) => boolean;
  reapZombieTabs: () => Promise<number>;
  getActiveTabIds: () => number[];
}

export function createYoutubeTempTabCollector(deps: YoutubeTempTabDeps): YoutubeTempTabCollector {
  const active = new Set<number>();
  const inflight = new Map<string, Promise<AgentBridgeContentSubtitlesResult>>();
  const cancels = new Map<string, () => void>();
  let queue: Promise<void> = Promise.resolve();

  const save = () => deps.storage?.set({ [KEY]: [...active] }).catch(() => {});
  const close = async (id: number) => {
    active.delete(id);
    await deps.removeTab(id).catch(() => {});
    await save();
  };

  const runSingle = async (url: string, timeoutMs: number, reqId?: string): Promise<AgentBridgeContentSubtitlesResult> => {
    let tabId = 0;
    let cancelled = false;
    let rejectCancel!: (err: Error) => void;
    const cancelRace = new Promise<never>((_, rej) => {
      rejectCancel = rej;
    });
    const onCancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (tabId > 0) void close(tabId);
      rejectCancel(new Error("临时标签页采集已取消"));
    };
    if (reqId) cancels.set(reqId, onCancel);

    const work = async (): Promise<AgentBridgeContentSubtitlesResult> => {
      const tab = await deps.createTab({ url, active: false });
      tabId = Number(tab?.id || 0);
      if (!tabId) throw new Error("创建临时标签页失败");
      active.add(tabId);
      await save();
      if (cancelled) throw new Error("临时标签页采集已取消");
      await deps.updateTab(tabId, { muted: true }).catch(() => {});
      await deps.waitForTabComplete(tabId, { timeoutMs });
      if (cancelled) throw new Error("临时标签页采集已取消");
      await deps.ensureContentReady(tabId);
      const resp = await deps.requestSubtitles(tabId);
      if (!resp?.ok || !resp.result) {
        throw new Error((resp && !resp.ok && resp.error) || "临时标签页未采集到字幕");
      }
      return resp.result;
    };

    const workPromise = work();
    workPromise.catch(() => {});
    try {
      const res = await withTimeout(Promise.race([workPromise, cancelRace]), timeoutMs);
      if (!res) throw new Error("YouTube 临时标签页采集超时");
      return res;
    } finally {
      if (reqId && cancels.get(reqId) === onCancel) cancels.delete(reqId);
      if (tabId > 0) await close(tabId);
    }
  };

  return {
    collect(rawUrl, options = {}) {
      const videoId = extractYoutubeVideoId(String(rawUrl || "").trim());
      if (!videoId) return Promise.reject(new Error("无效的 YouTube 视频链接"));
      const existing = inflight.get(videoId);
      if (existing) return existing;
      const timeoutMs =
        typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      const run = () => runSingle(url, timeoutMs, options.requestId);
      const task = queue.then(run, run);
      const clear = () => {
        if (inflight.get(videoId) === task) inflight.delete(videoId);
      };
      queue = task.then(clear, clear);
      inflight.set(videoId, task);
      return task;
    },
    cancel(reqId) {
      const fn = cancels.get(reqId);
      if (!fn) return false;
      fn();
      return true;
    },
    async reapZombieTabs() {
      if (!deps.storage) return 0;
      const raw = await deps.storage.get([KEY]).catch(() => ({} as Record<string, unknown>));
      const list = Array.isArray(raw?.[KEY]) ? raw[KEY] : [];
      const ids = list.filter((id): id is number => typeof id === "number" && id > 0 && !active.has(id));
      if (!ids.length) return 0;
      await Promise.allSettled(ids.map((id) => deps.removeTab(id)));
      await save();
      return ids.length;
    },
    getActiveTabIds: () => [...active]
  };
}
