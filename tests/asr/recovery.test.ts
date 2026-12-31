import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginAsrRecovery, chunkRecovery, discardAsrRecovery, listAsrRecoveries
} from "../../apps/extension/src/asr/recovery.js";
import { ASR_RECOVERY_KEY } from "../../apps/extension/src/asr/recovery-protocol.js";
import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

const source = {
  site: "bilibili", bvid: "BV1mAam6tEL8", cid: "128", title: "第三讲", durationSec: 260, pageIndex: 3, audioTrackId: ""
} as const;
const model = "a".repeat(64);
const audio = "b".repeat(64);
const changed = "c".repeat(64);
const start = Date.UTC(2026, 1, 1);

function setup() {
  const env = createFakeIdbEnvironment();
  const boot = () => {
    const store = createSubtitleIdbStore({ indexedDB: env.factory });
    const route = createSubtitleCacheHandler(store);
    installMinimalChromeHost({
      storage: true, replyStyle: "both",
      replies: {
        "subtitle-cache": (msg: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => route(msg, {}, resolve))
      }
    });
    return store;
  };
  vi.setSystemTime(start);
  const store = boot();
  return { boot, store };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("扩展转写进度跨会话恢复", () => {
  it("桥接异步转写不能接管字幕页保留的断点", async () => {
    setup();
    const page = await beginAsrRecovery(source, false);
    await chunkRecovery.lookup(page.id, model, 0, audio);
    await chunkRecovery.save(page.id, model, 0, audio, { text: "手动任务" });
    await page.finish(false);
    const bridge = { ...source, origin: "agent-bridge" } as const;
    await expect(beginAsrRecovery(bridge, true)).rejects.toThrow("字幕页");
    expect(await listAsrRecoveries()).toMatchObject([{ id: page.id, busy: false, completedChunks: 1 }]);
  });

  it("远程任务不能接管本地断点，字幕页手动继续后原桥接也不能再接管", async () => {
    setup();
    const local = { ...source, origin: "agent-bridge" } as const;
    const bridge = await beginAsrRecovery(local, true);
    await chunkRecovery.lookup(bridge.id, model, 0, audio);
    await bridge.finish(false);
    await expect(beginAsrRecovery({ ...source, origin: "agent-bridge-remote" }, true)).rejects.toThrow("字幕页");
    const page = await beginAsrRecovery(source, false, bridge.id);
    await page.finish(false);
    await expect(beginAsrRecovery(local, true)).rejects.toThrow("字幕页");
  });

  it("中断后手动取回匹配片段，丢弃过期写入，成功清理正文和进度", async () => {
    const { boot, store } = setup();
    const first = await beginAsrRecovery(source, false);
    await chunkRecovery.lookup(first.id, model, 0, audio);
    await chunkRecovery.lookup(first.id, model, 1, changed);
    await chunkRecovery.save(first.id, model, 0, audio, {
      text: "第一片", words: [{ word: "第一片", start: 0, end: 1 }], _asrDiag: { token: "do-not-store" }
    });
    expect(await listAsrRecoveries()).toMatchObject([{ busy: true, completedChunks: 1 }]);
    await expect(discardAsrRecovery(first.id)).rejects.toThrow("正在转写");
    const key = ASR_RECOVERY_KEY + ":" + first.id + ":0";
    expect(await store.getStoreMeta(key)).toEqual({ text: "第一片", words: [{ word: "第一片", start: 0, end: 1 }] });
    boot();
    expect(await listAsrRecoveries()).toMatchObject([{ id: first.id, busy: false, completedChunks: 1 }]);
    await expect(beginAsrRecovery(source, false)).rejects.toThrow("手动继续");
    await expect(beginAsrRecovery({ ...source, cid: "129" }, false, first.id)).rejects.toThrow("已更新或过期");
    const next = await beginAsrRecovery(source, false, first.id);
    await expect(chunkRecovery.save(first.id, model, 1, changed, { text: "迟到" })).rejects.toThrow("任务已变更");
    await first.finish(true);
    expect(await chunkRecovery.lookup(next.id, model, 0, audio)).toMatchObject({ text: "第一片" });
    expect(await chunkRecovery.lookup(next.id, model, 1, changed)).toBeNull();
    await chunkRecovery.save(next.id, model, 1, changed, { text: "第二片" });
    await next.finish(true);
    expect(await listAsrRecoveries()).toEqual([]);
    expect(await store.getStoreMeta(key)).toBeNull();
    expect(await store.getStoreMeta(ASR_RECOVERY_KEY + ":" + first.id + ":1")).toBeNull();
  });

  it("配置、音轨或音频变化时阻止复用，删除后允许从头开始", async () => {
    setup();
    const first = await beginAsrRecovery(source, false);
    await chunkRecovery.lookup(first.id, model, 0, audio);
    await first.finish(false);
    await expect(beginAsrRecovery({ ...source, audioTrackId: "new" }, false, first.id)).rejects.toThrow("音轨");
    const second = await beginAsrRecovery(source, false, first.id);
    await expect(chunkRecovery.lookup(second.id, changed, 0, audio)).rejects.toThrow("配置");
    await expect(chunkRecovery.lookup(second.id, model, 0, changed)).rejects.toThrow("音频片段");
    await second.finish(false);
    await discardAsrRecovery(second.id);
    const fresh = await beginAsrRecovery(source, false);
    await fresh.finish(false);
    expect(await listAsrRecoveries()).toEqual([]);
  });

  it("每条任务按最后进展独立保留 30 天，查看和重启不延长保存期", async () => {
    const { store, boot } = setup();
    const day = 86400000;
    const first = await beginAsrRecovery(source, false);
    await chunkRecovery.lookup(first.id, model, 0, audio);
    await chunkRecovery.save(first.id, model, 0, audio, { text: "之前的进度" });
    await first.finish(false);
    vi.setSystemTime(start + day);
    const other = await beginAsrRecovery({ ...source, cid: "129" }, false);
    await chunkRecovery.lookup(other.id, model, 0, audio);
    await other.finish(false);
    vi.setSystemTime(start + day * 30 - 1);
    expect(await listAsrRecoveries()).toHaveLength(2);
    vi.setSystemTime(start + day * 30);
    boot();
    expect(await listAsrRecoveries()).toMatchObject([{ id: other.id, completedChunks: 0 }]);
    expect(await store.getStoreMeta(ASR_RECOVERY_KEY + ":" + first.id + ":0")).toBeNull();
    await expect(beginAsrRecovery(source, false, first.id)).rejects.toThrow("过期");
  });
});
