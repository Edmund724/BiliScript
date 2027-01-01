import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import {
  applyConversationIdentity,
  applyLiveContextSnapshot,
  applyLiveContextToMain,
  chatSessionState,
  noteLiveTabUrl,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import {
  listConversationSummaries,
  readConversationById,
  saveConversationEntry
} from "../../apps/extension/src/chat/conversation-storage.js";
import { createConversationStore } from "../../apps/extension/src/chat/conversation-store.js";
import type { OrdinaryConversation } from "@biliscript/reader/chat/conversation-types";
import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  saveCustomSlashSkills,
  type CustomSlashSkill
} from "../../apps/extension/src/chat/slash-skills.js";
import { state } from "@biliscript/reader/state/page-state";
import { loadVideoHighlights } from "../../apps/extension/src/notes/highlights-store.js";
import {
  appendToVideoNoteDraft,
  loadVideoNoteDraft,
  saveVideoNoteDraft,
  type VideoNoteDraftTarget
} from "../../apps/extension/src/notes/note-draft-store.js";
import {
  bindCapturedFramesToMessage,
  clearTurnCapturedFrameCache
} from "@biliscript/reader/notes/turn-frame-cache";
import { createHistoryDeletion, createReaderChatLists } from "../../apps/extension/src/reader/chat/lists.js";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat/note-draft-drawer.js";
import {
  addSubtitleItemHighlight,
  getCachedHighlightedSubtitleIndexes,
  refreshSubtitleHighlightsFromStore,
  removeSubtitleItemHighlight,
  resetSubtitleHighlightsUiForTests,
  SUBTITLE_HIGHLIGHT_BADGE_CLASS,
  SUBTITLE_HIGHLIGHT_CLASS
} from "../../apps/extension/src/reader/subtitle/highlights-ui.js";
import { projectReaderFollowUi } from "../../apps/extension/src/reader/subtitle/scroll-follow.js";
import {
  ensureReaderUndoCapsule,
  getReaderUndoCapsule,
  resetReaderUndoControllerForTests
} from "../../apps/extension/src/reader/undo-controller.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { bindSlashSkillsSettings } from "../../apps/extension/src/ui/settings/slash-skills-settings.js";
import { UNDO_CAPSULE_BOTTOM_OFFSET_VAR } from "@biliscript/reader/ui/undo-capsule";

function createMemoryStorage(): {
  area: StorageArea;
  data: Record<string, unknown>;
} {
  const data: Record<string, unknown> = {};
  const area: StorageArea = {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in data) out[key] = data[key];
        }
        return out;
      }
      if (typeof keys === "string") {
        return keys in data ? { [keys]: data[keys] } : {};
      }
      return { ...data };
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        delete data[key];
      }
    }
  };
  return { area, data };
}

function mountReadingViewHost(): HTMLElement {
  const view = document.createElement("div");
  view.id = ids.readingView;
  view.classList.add("open");
  view.innerHTML = `
    <div id="${ids.readingTabBodySubtitle}" class="is-active">
      <div id="${ids.readingSubtitleList}">
        <div class="biliscript-reading-item" data-index="0"><span>第一句字幕</span></div>
        <div class="biliscript-reading-item" data-index="1"><span>第二句字幕</span></div>
        <div class="biliscript-reading-item" data-index="2"><span>第三句字幕</span></div>
      </div>
      <button id="${ids.readingFollowBtn}" type="button">回到当前</button>
    </div>
    <div id="${ids.readingTabBodyChat}" class="is-active">
      <div id="${ids.readingChatHistoryPopover}">
        <button id="history-clear-btn" type="button">清空全部</button>
        <div id="history-list"></div>
      </div>
      <div class="biliscript-reading-tabs-tools">
        <button id="${ids.readingChatNoteDraftBtn}" type="button" hidden>
          <span id="${ids.readingChatNoteDraftBadge}" hidden></span>
        </button>
        <button id="more-btn" type="button"></button>
      </div>
      <section id="${ids.readingChatNoteDraftDrawer}" class="chat-note-draft-drawer" hidden>
        <div class="chat-note-draft-head">
          <button id="draft-back" type="button"></button>
          <span id="draft-count"></span>
          <button id="draft-mode-preview" type="button" class="is-active" aria-selected="true">预览</button>
          <button id="draft-mode-edit" type="button" aria-selected="false">编辑</button>
        </div>
        <div id="draft-preview" class="chat-note-draft-preview"></div>
        <textarea id="draft-editor" class="chat-note-draft-editor" hidden></textarea>
        <div class="chat-note-draft-footer">
          <button id="draft-clear" type="button" disabled>清空</button>
          <button id="draft-copy" type="button" disabled>复制</button>
          <button id="draft-export" type="button" disabled>导出 .md</button>
        </div>
      </section>
      <footer class="chat-footer"></footer>
    </div>
    <div id="${ids.readingSettingsPanel}" hidden>
      <button id="addSlashSkillBtn" type="button">+ 添加</button>
      <div id="slashSkillsEmpty" hidden></div>
      <div id="slashSkillsList"></div>
    </div>
  `;
  document.body.appendChild(view);
  ensureReaderUndoCapsule(view);
  return view;
}

function makeConversation(
  id: string,
  options: {
    title?: string;
    contextKey?: string;
    updatedAt?: number;
    withImage?: boolean;
  } = {}
): OrdinaryConversation {
  const updatedAt = options.updatedAt ?? 1000;
  const contextKey = options.contextKey ?? "video:BV1alpha0001|1";
  return {
    id: mustConversationId(id),
    kind: "chat",
    title: options.title ?? `会话 ${id}`,
    contextKey,
    contextTitle: options.title ?? `视频 ${id}`,
    contextUrl: "https://www.bilibili.com/video/BV1alpha0001",
    isVideoContext: true,
    createdAt: updatedAt - 100,
    updatedAt,
    contextRef: {
      site: "bilibili",
      bvid: "BV1alpha0001",
      cid: "1",
      title: options.title ?? `视频 ${id}`,
      url: "https://www.bilibili.com/video/BV1alpha0001",
      isVideoContext: true
    },
    messages: [
      {
        role: "user",
        content: `提问 ${id}`,
        ...(options.withImage
          ? { images: [{ mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF9sAAAAASUVORK5CYII=" }] }
          : {})
      },
      {
        role: "assistant",
        content: `回答 ${id}`
      }
    ]
  };
}

describe("Stage 2 (#169): 4 处可逆删除统一接入撤销胶囊、即时持久化、冲突失效与 SPA 保护", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    resetReaderUndoControllerForTests();
    resetSubtitleHighlightsUiForTests();
    resetChatSessionStateForTests();
    clearTurnCapturedFrameCache();
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-undo-stage2-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);
    state.clip.setSite("bilibili");
    state.clip.setBvid("BV1alpha0001");
    state.clip.setCid("1");
    state.clip.setCurrentUrl("https://www.bilibili.com/video/BV1alpha0001");
    state.clip.setTitle("测试视频 A");
  });

  afterEach(() => {
    resetReaderUndoControllerForTests();
    resetSubtitleHighlightsUiForTests();
    resetChatSessionStateForTests();
    clearTurnCapturedFrameCache();
    resetSubtitleStoreClientForTests();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("视频页删除普通话题后可撤销，保留附件和期间新增的其他话题", async () => {
    mountReadingViewHost();
    const live = makeConversation("video-active");
    applyConversationIdentity({ id: live.id, history: live.messages });
    const base = makeConversation("general-main-stream", { contextKey: "general", withImage: true });
    const first = base.messages.map((message, index) => ({ ...message, segmentId: "a", id: "a" + index }));
    const second = { role: "user" as const, content: "另一段", segmentId: "b", id: "b1" };
    const third = { ...second, segmentId: "c", id: "c1" };
    const chat = { ...base, contextRef: null, isVideoContext: false, contextUrl: "", messages: [...first, second] };
    await saveConversationEntry(chat, { maxCount: 0 });
    const deletion = createHistoryDeletion({
      deleteById: async () => null, isTurnActive: () => false, confirmDeleteCurrent: () => false
    });
    await deletion.deleteSegment("a");
    expect(await readConversationById(base.id)).toMatchObject({ messages: [second] });
    expect(getReaderUndoCapsule()?.getActiveAction()?.targetKey).toBe("segment:a");
    await saveConversationEntry({ ...chat, messages: [second, third] }, { maxCount: 0 });
    await getReaderUndoCapsule()?.triggerUndo();
    expect(await readConversationById(base.id)).toMatchObject({ messages: [second, third, ...first] });
    expect(chatSessionState.currentConversationId).toBe(live.id);
    expect(chatSessionState.chatHistory).toEqual(live.messages);
  });

  it("1a. 对话历史非流式单条删除：即时删库 + 撤销原子写回含附件图片与原排序 + 保留高风险清空确认", async () => {
    const view = mountReadingViewHost();
    const storage = createMemoryStorage();
    const conv1 = makeConversation("c-top", { updatedAt: 3000 });
    const conv2 = makeConversation("c-mid", { updatedAt: 2000, withImage: true });
    const conv3 = makeConversation("c-bot", { updatedAt: 1000 });

    await saveConversationEntry(conv1, { storage: storage.area, maxCount: 20 });
    await saveConversationEntry(conv2, { storage: storage.area, maxCount: 20 });
    await saveConversationEntry(conv3, { storage: storage.area, maxCount: 20 });

    const confirmClearAll = vi.fn(async () => false);
    const store = createConversationStore({
      loadContextState: async () => true,
      resolveAiConversationRef: async (ref) => ref,
      onConversationChanged: () => {},
      onStreamInterrupted: () => {},
      onContextNotice: () => {},
      storage: storage.area,
      confirmClearAll
    });
    await store.loadAll();
    expect(chatSessionState.savedConversations.map((item) => item.id)).toEqual(["c-top", "c-mid", "c-bot"]);

    const historyList = view.querySelector<HTMLElement>("#history-list")!;
    const historyClearBtn = view.querySelector<HTMLButtonElement>("#history-clear-btn")!;
    const lists = createReaderChatLists({
      historyList,
      historyClearBtn,
      applyById: (id) => store.applyById(id),
      deleteById: (id) => store.deleteById(id),
      isTurnActive: () => false,
      confirmDeleteCurrent: vi.fn(async () => true),
      startNewConversation: vi.fn(async () => true),
      hideHistoryPopover: vi.fn()
    });
    lists.renderHistoryList();

    historyList.querySelector<HTMLButtonElement>('.chat-history-remove[data-id="c-mid"]')!.click();
    await vi.waitFor(async () => {
      expect(await readConversationById("c-mid", storage.area)).toBeNull();
    });

    expect(historyList.querySelector(".chat-history-undo")).toBeNull();
    expect(chatSessionState.savedConversations.map((item) => item.id)).toEqual(["c-top", "c-bot"]);
    const undoCtrl = getReaderUndoCapsule()!;
    expect(undoCtrl.isActive()).toBe(true);
    expect(undoCtrl.getActiveAction()?.kind).toBe("chat-session");
    expect(undoCtrl.getActiveAction()?.targetKey).toBe("c-mid");

    await undoCtrl.triggerUndo();
    const restoredRecord = await readConversationById("c-mid", storage.area);
    expect(restoredRecord).not.toBeNull();
    expect(restoredRecord?.kind).toBe("chat");
    if (restoredRecord?.kind === "chat") {
      expect(restoredRecord.messages[0]?.role).toBe("user");
      if (restoredRecord.messages[0]?.role === "user") {
        expect(restoredRecord.messages[0].images).toHaveLength(1);
        expect(restoredRecord.messages[0].images?.[0]?.mime).toBe("image/png");
      }
      expect(restoredRecord.updatedAt).toBe(2000);
    }
    expect(chatSessionState.savedConversations.map((item) => item.id)).toEqual(["c-top", "c-mid", "c-bot"]);
    const persistedSummaries = await listConversationSummaries(storage.area);
    expect(persistedSummaries.map((item) => item.id)).toEqual(["c-top", "c-mid", "c-bot"]);

    await store.clearAll();
    expect(confirmClearAll).toHaveBeenCalledTimes(1);
    expect(chatSessionState.savedConversations).toHaveLength(3);

    lists.dispose();
  });

  it("1b. 对话历史流式生成态保留模态确认且不弹撤销胶囊；SPA 切视频后撤销静默写回原存储不污染新视频当前对话", async () => {
    const view = mountReadingViewHost();
    const storage = createMemoryStorage();
    const convA = makeConversation("c-video-a", {
      title: "视频 A 对话",
      contextKey: "video:BV1alpha0001|1",
      updatedAt: 5000,
      withImage: true
    });
    const convB = makeConversation("c-video-b", {
      title: "视频 B 对话",
      contextKey: "video:BV1beta00002|2",
      updatedAt: 4000
    });
    await saveConversationEntry(convA, { storage: storage.area, maxCount: 20 });
    await saveConversationEntry(convB, { storage: storage.area, maxCount: 20 });

    applyLiveContextSnapshot({
      site: "bilibili",
      bvid: "BV1alpha0001",
      cid: "1",
      title: "视频 A",
      url: "https://www.bilibili.com/video/BV1alpha0001",
      isVideoContext: true
    });
    noteLiveTabUrl("https://www.bilibili.com/video/BV1alpha0001");
    applyLiveContextToMain();

    const store = createConversationStore({
      loadContextState: async () => true,
      resolveAiConversationRef: async (ref) => ref,
      onConversationChanged: () => {},
      onStreamInterrupted: () => {},
      onContextNotice: () => {},
      storage: storage.area
    });
    await store.loadAll();
    await store.applyById("c-video-a");
    expect(chatSessionState.currentConversationId).toBe("c-video-a");

    let turnActive = true;
    const confirmDeleteCurrent = vi.fn(async () => false);
    const historyList = view.querySelector<HTMLElement>("#history-list")!;
    const lists = createReaderChatLists({
      historyList,
      historyClearBtn: view.querySelector<HTMLButtonElement>("#history-clear-btn")!,
      applyById: (id) => store.applyById(id),
      deleteById: (id) => store.deleteById(id),
      isTurnActive: () => turnActive,
      confirmDeleteCurrent,
      startNewConversation: vi.fn(async () => true),
      hideHistoryPopover: vi.fn()
    });
    lists.renderHistoryList();

    historyList.querySelector<HTMLButtonElement>('.chat-history-remove[data-id="c-video-a"]')!.click();
    await vi.waitFor(() => {
      expect(confirmDeleteCurrent).toHaveBeenCalledTimes(1);
    });
    expect(await readConversationById("c-video-a", storage.area)).not.toBeNull();
    expect(getReaderUndoCapsule()?.isActive()).toBe(false);

    turnActive = false;
    historyList.querySelector<HTMLButtonElement>('.chat-history-remove[data-id="c-video-a"]')!.click();
    await vi.waitFor(async () => {
      expect(await readConversationById("c-video-a", storage.area)).toBeNull();
    });
    expect(getReaderUndoCapsule()?.isActive()).toBe(true);

    applyLiveContextSnapshot({
      site: "bilibili",
      bvid: "BV1beta00002",
      cid: "2",
      title: "视频 B",
      url: "https://www.bilibili.com/video/BV1beta00002",
      isVideoContext: true
    });
    noteLiveTabUrl("https://www.bilibili.com/video/BV1beta00002");
    applyLiveContextToMain();
    applyConversationIdentity({
      id: mustConversationId("c-video-b"),
      history: [{ role: "user", content: "视频 B 的活跃对话" }]
    });

    await getReaderUndoCapsule()!.triggerUndo();

    const restoredA = await readConversationById("c-video-a", storage.area);
    expect(restoredA).not.toBeNull();
    expect(chatSessionState.currentConversationId).toBe("c-video-b");
    expect(chatSessionState.chatHistory).toEqual([{ role: "user", content: "视频 B 的活跃对话" }]);

    lists.dispose();
  });

  it("2. 字幕单句高亮取消：即时删库 + 撤销原位恢复 + 写冲突作废 + SPA 切视频静默恢复不串片", async () => {
    const view = mountReadingViewHost();
    const listEl = view.querySelector<HTMLElement>(`#${ids.readingSubtitleList}`)!;
    const item0 = listEl.querySelector<HTMLElement>('[data-index="0"]')!;
    const item1 = listEl.querySelector<HTMLElement>('[data-index="1"]')!;
    const item2 = listEl.querySelector<HTMLElement>('[data-index="2"]')!;

    await addSubtitleItemHighlight({ text: "第一句字幕", from: 10, source: "subtitle", subtitleIndex: 0 });
    await addSubtitleItemHighlight({ text: "第二句字幕", from: 25, source: "subtitle", subtitleIndex: 1 });
    await addSubtitleItemHighlight({ text: "第三句字幕", from: 40, source: "subtitle", subtitleIndex: 2 });

    const beforeRemove = await loadVideoHighlights("BV1alpha0001");
    expect(beforeRemove.map((h) => h.subtitleIndex)).toEqual([0, 1, 2]);
    const originalMidId = beforeRemove[1]?.id;

    expect(await removeSubtitleItemHighlight(1)).toBe(true);
    expect(item1.classList.contains(SUBTITLE_HIGHLIGHT_CLASS)).toBe(false);
    expect(item1.querySelector(`.${SUBTITLE_HIGHLIGHT_BADGE_CLASS}`)).toBeNull();
    expect((await loadVideoHighlights("BV1alpha0001")).map((h) => h.subtitleIndex)).toEqual([0, 2]);

    const undoCtrl = getReaderUndoCapsule()!;
    expect(undoCtrl.isActive()).toBe(true);
    expect(undoCtrl.getActiveAction()?.kind).toBe("subtitle-highlight");
    expect(undoCtrl.getActiveAction()?.targetKey).toBe("1");

    await undoCtrl.triggerUndo();
    const afterUndo = await loadVideoHighlights("BV1alpha0001");
    expect(afterUndo.map((h) => h.subtitleIndex)).toEqual([0, 1, 2]);
    expect(afterUndo[1]?.id).toBe(originalMidId);
    expect(item1.classList.contains(SUBTITLE_HIGHLIGHT_CLASS)).toBe(true);
    expect(item1.querySelector(`.${SUBTITLE_HIGHLIGHT_BADGE_CLASS}`)).not.toBeNull();

    expect(await removeSubtitleItemHighlight(0)).toBe(true);
    expect(undoCtrl.isActive()).toBe(true);
    await addSubtitleItemHighlight({ text: "第一句新笔记", from: 10, source: "subtitle", subtitleIndex: 0 });
    expect(undoCtrl.isActive()).toBe(false);
    expect((await loadVideoHighlights("BV1alpha0001")).find((h) => h.subtitleIndex === 0)?.text).toBe("第一句新笔记");
    expect(item0.classList.contains(SUBTITLE_HIGHLIGHT_CLASS)).toBe(true);

    expect(await removeSubtitleItemHighlight(2)).toBe(true);
    expect(undoCtrl.isActive()).toBe(true);

    state.clip.setSite("bilibili");
    state.clip.setBvid("BV1beta00002");
    state.clip.setCid("2");
    state.clip.setCurrentUrl("https://www.bilibili.com/video/BV1beta00002");
    state.clip.setTitle("测试视频 B");
    await refreshSubtitleHighlightsFromStore();
    expect(getCachedHighlightedSubtitleIndexes().size).toBe(0);
    expect(item2.classList.contains(SUBTITLE_HIGHLIGHT_CLASS)).toBe(false);

    await undoCtrl.triggerUndo();

    expect((await loadVideoHighlights("BV1alpha0001")).some((h) => h.subtitleIndex === 2)).toBe(true);
    expect(await loadVideoHighlights("BV1beta00002")).toEqual([]);
    expect(getCachedHighlightedSubtitleIndexes().size).toBe(0);
    expect(item2.classList.contains(SUBTITLE_HIGHLIGHT_CLASS)).toBe(false);
  });

  it("3. 笔记草稿抽屉清空：无模态确认 + 即时清空含关键帧快照 + 撤销恢复 + 用户输入/AI追加冲突作废 + SPA 防串片", async () => {
    const view = mountReadingViewHost();
    const videoA: VideoNoteDraftTarget = {
      site: "bilibili",
      bvid: "BV1alpha0001",
      cid: "1",
      url: "https://www.bilibili.com/video/BV1alpha0001"
    };
    const videoB: VideoNoteDraftTarget = {
      site: "bilibili",
      bvid: "BV1beta00002",
      cid: "2",
      url: "https://www.bilibili.com/video/BV1beta00002"
    };
    let activeTarget: VideoNoteDraftTarget = videoA;
    const exportedPayloads: Array<{ markdown?: string | undefined; frameCount: number }> = [];

    const els = {
      triggerBtn: view.querySelector<HTMLButtonElement>(`#${ids.readingChatNoteDraftBtn}`)!,
      triggerBadge: view.querySelector<HTMLElement>(`#${ids.readingChatNoteDraftBadge}`)!,
      moreBtn: view.querySelector<HTMLButtonElement>("#more-btn")!,
      drawer: view.querySelector<HTMLElement>(`#${ids.readingChatNoteDraftDrawer}`)!,
      backBtn: view.querySelector<HTMLButtonElement>("#draft-back")!,
      countEl: view.querySelector<HTMLElement>("#draft-count")!,
      previewModeBtn: view.querySelector<HTMLButtonElement>("#draft-mode-preview")!,
      editModeBtn: view.querySelector<HTMLButtonElement>("#draft-mode-edit")!,
      previewEl: view.querySelector<HTMLElement>("#draft-preview")!,
      editorEl: view.querySelector<HTMLTextAreaElement>("#draft-editor")!,
      clearBtn: view.querySelector<HTMLButtonElement>("#draft-clear")!,
      copyBtn: view.querySelector<HTMLButtonElement>("#draft-copy")!,
      exportBtn: view.querySelector<HTMLButtonElement>("#draft-export")!
    };

    const drawer = createChatNoteDraftDrawer({
      els,
      getDraftTarget: () => activeTarget,
      getTimestampNavDeps: () => ({
        contextUrl: String(activeTarget.url),
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: view
      }),
      dispatchExport: async (options) => {
        exportedPayloads.push({
          markdown: options?.aiNoteMarkdown,
          frameCount: options?.capturedFrames?.length ?? 0
        });
        return { ok: true, target: "download", method: "background-download", fileName: "note.md" };
      }
    });

    const msg = { role: "assistant" as const, content: "视频 A 关键总结" };
    bindCapturedFramesToMessage(msg, [{ seconds: 12, dataUrl: "data:image/jpeg;base64,AAA" }], 0);
    await drawer.appendReply(0, "## 视频 A 笔记\n\n核心结论");
    await drawer.open({ mode: "preview" });
    expect(els.countEl.textContent).toMatch(/\d+ 字/);

    els.clearBtn.click();
    expect(els.countEl.textContent).toBe("空");
    expect(view.querySelector(".confirm-dialog-host")).toBeNull();
    await vi.waitFor(async () => {
      expect(await loadVideoNoteDraft(videoA)).toBeNull();
    });

    const undoCtrl = getReaderUndoCapsule()!;
    expect(undoCtrl.isActive()).toBe(true);
    expect(undoCtrl.getActiveAction()?.kind).toBe("note-draft");

    await undoCtrl.triggerUndo();
    expect((await loadVideoNoteDraft(videoA))?.markdown).toContain("视频 A 笔记");
    expect(els.countEl.textContent).toMatch(/\d+ 字/);
    expect(els.previewEl.textContent).toContain("核心结论");

    els.clearBtn.click();
    await vi.waitFor(() => {
      expect(undoCtrl.isActive()).toBe(true);
    });
    els.editModeBtn.click();
    els.editorEl.value = "用户刚输入的新笔记";
    els.editorEl.dispatchEvent(new Event("input"));
    expect(undoCtrl.isActive()).toBe(false);
    await drawer.flushPendingSave();
    expect((await loadVideoNoteDraft(videoA))?.markdown).toBe("用户刚输入的新笔记");

    els.clearBtn.click();
    await vi.waitFor(() => {
      expect(undoCtrl.isActive()).toBe(true);
    });
    await appendToVideoNoteDraft(videoA, "AI 自动追加的新内容");
    expect(undoCtrl.isActive()).toBe(false);
    expect((await loadVideoNoteDraft(videoA))?.markdown).toBe("AI 自动追加的新内容");

    await saveVideoNoteDraft(videoB, "视频 B 原本草稿");
    const spaMsg = { role: "assistant" as const, content: "SPA 测试关键帧" };
    bindCapturedFramesToMessage(spaMsg, [{ seconds: 42, dataUrl: "data:image/jpeg;base64,BBB" }], 1);
    await drawer.appendReply(1, "附带关键帧的新段");
    els.clearBtn.click();
    await vi.waitFor(async () => {
      expect(await loadVideoNoteDraft(videoA)).toBeNull();
      expect(undoCtrl.isActive()).toBe(true);
    });

    activeTarget = videoB;
    await drawer.handleVideoContextChanged();
    await drawer.open({ mode: "preview" });
    expect(els.previewEl.textContent).toContain("视频 B 原本草稿");

    await undoCtrl.triggerUndo();

    expect((await loadVideoNoteDraft(videoA))?.markdown).toContain("附带关键帧的新段");
    expect((await loadVideoNoteDraft(videoB))?.markdown).toBe("视频 B 原本草稿");
    expect(els.previewEl.textContent).toContain("视频 B 原本草稿");

    activeTarget = videoA;
    await drawer.handleVideoContextChanged();
    await drawer.open({ mode: "preview" });
    clearTurnCapturedFrameCache();
    els.exportBtn.click();
    await vi.waitFor(() => {
      expect(exportedPayloads).toHaveLength(1);
    });
    expect(exportedPayloads[0]?.frameCount).toBe(1);

    drawer.dispose();
  });

  it("4. 设置页自定义快捷指令删除：即时删库 + 撤销原位插回 + 同名新建与外部覆盖冲突作废", async () => {
    const view = mountReadingViewHost();
    const settingsPanel = view.querySelector<HTMLElement>(`#${ids.readingSettingsPanel}`)!;
    settingsPanel.hidden = false;
    const local = createMemoryStorage();
    const initial: CustomSlashSkill[] = [
      { id: "custom:s1", command: "alpha", name: "Alpha", description: "d1", template: "t1" },
      { id: "custom:s2", command: "beta", name: "Beta", description: "d2", template: "t2" },
      { id: "custom:s3", command: "gamma", name: "Gamma", description: "d3", template: "t3" }
    ];
    await saveCustomSlashSkills(initial, local.area);

    const slashSkillsList = settingsPanel.querySelector<HTMLElement>("#slashSkillsList")!;
    const slashSkillsEmpty = settingsPanel.querySelector<HTMLElement>("#slashSkillsEmpty")!;
    const addSlashSkillBtn = settingsPanel.querySelector<HTMLButtonElement>("#addSlashSkillBtn")!;
    const ctrl = bindSlashSkillsSettings(
      { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn },
      { storage: local.area, onStatus: vi.fn() }
    );
    await ctrl.load();
    expect(ctrl.getSkills().map((s) => s.command)).toEqual(["alpha", "beta", "gamma"]);

    const rows = slashSkillsList.querySelectorAll<HTMLElement>(".biliscript-slash-skill-row");
    rows[1]!.querySelector<HTMLButtonElement>('[data-slash-skill-action="delete"]')!.click();
    await vi.waitFor(() => {
      expect(local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY]).toHaveLength(2);
    });
    expect(ctrl.getSkills().map((s) => s.command)).toEqual(["alpha", "gamma"]);

    const undoCtrl = getReaderUndoCapsule()!;
    expect(undoCtrl.isActive()).toBe(true);
    expect(undoCtrl.getActiveAction()?.kind).toBe("slash-skill");
    expect(undoCtrl.getActiveAction()?.scopeKey).toBe("beta");

    await undoCtrl.triggerUndo();
    expect(ctrl.getSkills().map((s) => s.command)).toEqual(["alpha", "beta", "gamma"]);
    expect(
      (local.data[CUSTOM_SLASH_SKILLS_STORAGE_KEY] as CustomSlashSkill[]).map((s) => s.command)
    ).toEqual(["alpha", "beta", "gamma"]);

    slashSkillsList
      .querySelectorAll<HTMLElement>(".biliscript-slash-skill-row")[1]!
      .querySelector<HTMLButtonElement>('[data-slash-skill-action="delete"]')!
      .click();
    await vi.waitFor(() => {
      expect(undoCtrl.isActive()).toBe(true);
    });

    addSlashSkillBtn.click();
    const cmdInput = slashSkillsList.querySelector<HTMLInputElement>(".biliscript-slash-skill-cmd-input")!;
    const tplInput = slashSkillsList.querySelector<HTMLTextAreaElement>(".biliscript-slash-skill-tpl-input")!;
    cmdInput.value = "beta";
    cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
    tplInput.value = "全新的 beta 模板";
    tplInput.dispatchEvent(new Event("input", { bubbles: true }));
    slashSkillsList.querySelector<HTMLButtonElement>(".biliscript-slash-skill-save-btn")!.click();

    await vi.waitFor(() => {
      expect(undoCtrl.isActive()).toBe(false);
    });
    expect(ctrl.getSkills().find((s) => s.command === "beta")?.template).toBe("全新的 beta 模板");

    slashSkillsList
      .querySelectorAll<HTMLElement>(".biliscript-slash-skill-row")[0]!
      .querySelector<HTMLButtonElement>('[data-slash-skill-action="delete"]')!
      .click();
    await vi.waitFor(() => {
      expect(undoCtrl.isActive()).toBe(true);
    });

    ctrl.applyStorageChanges({
      [CUSTOM_SLASH_SKILLS_STORAGE_KEY]: {
        newValue: [{ id: "custom:imported", command: "imported", name: "Imported", description: "", template: "imp" }]
      }
    });
    expect(undoCtrl.isActive()).toBe(false);

    ctrl.dispose();
  });

  it("4b. 设置页自定义快捷指令删除期间同步触发 storage.onChanged 仍保留撤销胶囊与 FLIP 动效", async () => {
    const view = mountReadingViewHost();
    const settingsPanel = view.querySelector<HTMLElement>(`#${ids.readingSettingsPanel}`)!;
    settingsPanel.hidden = false;
    const data: Record<string, unknown> = {};
    let notifyStorageChange: ((changes: Record<string, chrome.storage.StorageChange>) => void) | null = null;
    const reactiveArea: StorageArea = {
      async get(keys) {
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (key in data) out[key] = data[key];
          }
          return out;
        }
        if (typeof keys === "string") {
          return keys in data ? { [keys]: data[keys] } : {};
        }
        return { ...data };
      },
      async set(items) {
        const changes: Record<string, chrome.storage.StorageChange> = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: data[key], newValue: value };
          data[key] = value;
        }
        notifyStorageChange?.(changes);
      }
    };

    const initial: CustomSlashSkill[] = [
      { id: "custom:s1", command: "alpha", name: "Alpha", description: "d1", template: "t1" },
      { id: "custom:s2", command: "beta", name: "Beta", description: "d2", template: "t2" },
      { id: "custom:s3", command: "gamma", name: "Gamma", description: "d3", template: "t3" }
    ];
    await saveCustomSlashSkills(initial, reactiveArea);

    const slashSkillsList = settingsPanel.querySelector<HTMLElement>("#slashSkillsList")!;
    const slashSkillsEmpty = settingsPanel.querySelector<HTMLElement>("#slashSkillsEmpty")!;
    const addSlashSkillBtn = settingsPanel.querySelector<HTMLButtonElement>("#addSlashSkillBtn")!;
    const ctrl = bindSlashSkillsSettings(
      { slashSkillsList, slashSkillsEmpty, addSlashSkillBtn },
      { storage: reactiveArea, onStatus: vi.fn() }
    );
    notifyStorageChange = (changes) => ctrl.applyStorageChanges(changes);
    await ctrl.load();

    const animateTargets: Element[] = [];
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function mockAnimate(this: Element) {
      animateTargets.push(this);
      return {
        onfinish: null,
        oncancel: null,
        addEventListener: vi.fn(),
        cancel: vi.fn(),
        finish: vi.fn()
      } as unknown as Animation;
    };

    let rowTop = 0;
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("biliscript-slash-skill-row")) {
        const idx = Array.from(this.parentElement?.children ?? []).indexOf(this);
        rowTop = Math.max(0, idx) * 48;
        return new DOMRect(0, rowTop, 320, 44);
      }
      return origGetRect.call(this);
    });

    try {
      const rows = slashSkillsList.querySelectorAll<HTMLElement>(".biliscript-slash-skill-row");
      rows[1]!.querySelector<HTMLButtonElement>('[data-slash-skill-action="delete"]')!.click();
      await vi.waitFor(() => {
        expect(ctrl.getSkills().map((s) => s.command)).toEqual(["alpha", "gamma"]);
      });

      const undoCtrl = getReaderUndoCapsule()!;
      expect(undoCtrl.isActive()).toBe(true);
      expect(undoCtrl.getActiveAction()?.kind).toBe("slash-skill");
      expect(undoCtrl.getActiveAction()?.scopeKey).toBe("beta");
      expect(
        animateTargets.some((el) => el.classList.contains("biliscript-slash-skill-row"))
      ).toBe(true);

      await undoCtrl.triggerUndo();
      expect(ctrl.getSkills().map((s) => s.command)).toEqual(["alpha", "beta", "gamma"]);
    } finally {
      Element.prototype.animate = origAnimate;
      ctrl.dispose();
    }
  });

  it("5. 底部控件显隐变化同步避让偏移：字幕回到当前胶囊与笔记草稿底栏切换时即时更新偏移", async () => {
    const view = mountReadingViewHost();
    const followBtn = view.querySelector<HTMLElement>(`#${ids.readingFollowBtn}`)!;
    const chatBody = view.querySelector<HTMLElement>(`#${ids.readingTabBodyChat}`)!;
    chatBody.classList.remove("is-active");
    chatBody.hidden = true;

    vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 420, 720));
    vi.spyOn(followBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 660, 140, 36));

    await addSubtitleItemHighlight({ text: "测试避让", from: 5, source: "subtitle", subtitleIndex: 0 });
    expect(await removeSubtitleItemHighlight(0)).toBe(true);

    const undoCtrl = getReaderUndoCapsule()!;
    expect(undoCtrl.isActive()).toBe(true);
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("16px");

    projectReaderFollowUi("manual", 5);
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("72px");

    projectReaderFollowUi("auto");
    expect(undoCtrl.element.style.getPropertyValue(UNDO_CAPSULE_BOTTOM_OFFSET_VAR)).toBe("16px");
  });
});
