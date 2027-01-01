// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";

const SHORTS_ID = "dQw4w9WgXcQ";
const SHORTS_URL = `https://www.youtube.com/shorts/${SHORTS_ID}`;
const SHORTS_SHARED_URL = `${SHORTS_URL}?feature=share`;
const WATCH_URL = `https://www.youtube.com/watch?v=${SHORTS_ID}`;

function setTestUrl(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
  };
}

function mockElementRect(el: Element, rect: DOMRect): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => rect
  });
}

function mockViewportSize(width: number, height = 900): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
}

function mountMultiReelShortsDom() {
  document.body.innerHTML = `
    <ytd-shorts>
      <div id="shorts-container">
        <ytd-reel-video-renderer id="reel-preload">
          <div id="player-container">
            <div id="shorts-player">
              <video id="preload-video" class="html5-main-video"></video>
            </div>
          </div>
          <div id="actions"></div>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="reel-active" is-active>
          <div id="player-container">
            <div id="shorts-player">
              <video id="active-video" class="html5-main-video"></video>
            </div>
          </div>
          <div id="actions"></div>
          <h2 class="title"><yt-formatted-string>Shorts Demo Title</yt-formatted-string></h2>
          <div id="channel-name"><a>Shorts Creator</a></div>
        </ytd-reel-video-renderer>
        <div id="anchored-panel" data-host-state="expanded" visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED">
          <div class="ytd-engagement-panel-content">Host Comments</div>
        </div>
      </div>
    </ytd-shorts>
  `;
  const activeReel = document.querySelector<HTMLElement>("#reel-active")!;
  const activePlayer = activeReel.querySelector<HTMLElement>("#shorts-player")!;
  const activeActions = activeReel.querySelector<HTMLElement>("#actions")!;
  const activeVideo = document.querySelector<HTMLVideoElement>("#active-video")!;
  const preloadVideo = document.querySelector<HTMLVideoElement>("#preload-video")!;
  const anchoredPanel = document.querySelector<HTMLElement>("#anchored-panel")!;
  mockElementRect(activePlayer, makeRect(420, 64, 420, 748));
  mockElementRect(activeActions, makeRect(852, 340, 56, 360));
  mockElementRect(activeVideo, makeRect(420, 64, 420, 748));
  mockElementRect(preloadVideo, makeRect(420, -800, 420, 748));
  return { activeReel, activePlayer, activeActions, activeVideo, preloadVideo, anchoredPanel };
}

describe("YouTube Shorts 宿主绑定、布局退化、字幕浮层隔离、循环重播与笔记导出", () => {
  beforeEach(() => {
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
    setTestUrl(SHORTS_URL);
    mockViewportSize(1440, 900);
  });

  afterEach(async () => {
    const { setShortsOverlaySessionEnabled } = await import("../../apps/extension/src/live/player-interpret.js");
    const { stopReadingViewSync } = await import("../../apps/extension/src/reader/sync.js");
    const { disposeScriptButton } = await import("../../apps/extension/src/ui/script-button.js");
    const { stopPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { stopPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");
    setShortsOverlaySessionEnabled(false);
    stopReadingViewSync();
    disposeScriptButton();
    stopPlayerControlBar();
    stopPlayerAiQuickAction();
    setTestUrl(NORMAL_PAGE_URL);
    resetModuleState();
  });

  it("多 Reel DOM 严格绑定 [is-active] #shorts-player、挂载 #actions 按钮、右停靠不碰 #anchored-panel 且窄视口退化为悬浮并抑制悬浮 AI 胶囊", async () => {
    const { activePlayer, activeActions, activeVideo, preloadVideo, anchoredPanel } = mountMultiReelShortsDom();
    const {
      findYoutubeActionHost,
      findYoutubePlayerHost,
      findYoutubeScriptAnchor,
      getYoutubeVideoElement,
      isIgnoredYoutubeVideoCandidate,
      readYoutubePageMetadata
    } = await import("../../apps/extension/src/youtube/host-adapter.js");
    const { injectScriptButton } = await import("../../apps/extension/src/ui/script-button.js");
    const { startPlayerAiQuickAction } = await import("../../apps/extension/src/ai/player-ai.js");
    const { startPlayerControlBar } = await import("../../apps/extension/src/ui/player-control-bar.js");
    const { state } = await import("@biliscript/reader/state/page-state");

    state.clip.setSite("youtube");
    state.settings.enablePlayerAiQuickAction = true;

    expect(findYoutubePlayerHost(document)).toBe(activePlayer);
    expect(findYoutubeActionHost(document)).toBe(activeActions);
    expect(getYoutubeVideoElement(document)).toBe(activeVideo);
    expect(isIgnoredYoutubeVideoCandidate(preloadVideo, document)).toBe(true);
    expect(isIgnoredYoutubeVideoCandidate(activeVideo, document)).toBe(false);
    expect(readYoutubePageMetadata(document)).toMatchObject({
      title: "Shorts Demo Title",
      author: "Shorts Creator"
    });

    injectScriptButton();
    const mountedBtn = document.getElementById("biliscript-script-button");
    expect(mountedBtn).not.toBeNull();
    expect(activeActions.contains(mountedBtn)).toBe(true);
    expect(mountedBtn?.dataset.biliscriptSurface).toBe("shorts");

    const wideAnchor = findYoutubeScriptAnchor(document, 1440);
    expect(wideAnchor.reason).toBe("ok");
    expect(wideAnchor.rect).not.toBeNull();
    expect(wideAnchor.rect!.left).toBeGreaterThanOrEqual(852 + 56);
    expect(anchoredPanel.getAttribute("data-host-state")).toBe("expanded");
    expect(anchoredPanel.getAttribute("visibility")).toBe("ENGAGEMENT_PANEL_VISIBILITY_EXPANDED");
    expect(anchoredPanel.hidden).toBe(false);
    expect(anchoredPanel.childElementCount).toBe(1);

    const narrowAnchor = findYoutubeScriptAnchor(document, 980);
    expect(narrowAnchor.reason).toBe("narrow");
    expect(narrowAnchor.anchor).toBeNull();

    startPlayerAiQuickAction();
    startPlayerControlBar();
    expect(document.getElementById("biliscript-player-interpret-quick-action-wrap")).toBeNull();
  });

  it("全局双语浮层开启时进入 /shorts/* 默认静默不渲染且不改写 chrome.storage；手动仅对当前 Shorts 会话开启时带底部避让类，切回 /watch 恢复全局行为", async () => {
    const { activePlayer } = mountMultiReelShortsDom();
    const storageSetSpy = chrome.storage.sync.set as unknown as ReturnType<typeof vi.fn>;
    const storageLocalSetSpy = chrome.storage.local.set as unknown as ReturnType<typeof vi.fn>;
    storageSetSpy.mockClear();
    storageLocalSetSpy.mockClear();

    const { state } = await import("@biliscript/reader/state/page-state");
    const {
      createInterpretSubtitleOverlay,
      getShortsOverlaySessionEnabled,
      isShortsOverlaySuppressed,
      setShortsOverlaySessionEnabled
    } = await import("../../apps/extension/src/live/player-interpret.js");

    state.clip.setSite("youtube");
    state.settings.bilingualSubtitles = true;

    expect(getShortsOverlaySessionEnabled()).toBe(false);
    expect(isShortsOverlaySuppressed(SHORTS_URL)).toBe(true);
    expect(storageSetSpy).not.toHaveBeenCalled();
    expect(storageLocalSetSpy).not.toHaveBeenCalled();

    const { isYoutubeShortsPage } = await import("../../apps/extension/src/youtube/broadcast-phase.js");
    const overlay = createInterpretSubtitleOverlay({
      getPlayerHost: () => activePlayer,
      getTargetLang: () => "zh",
      getDisplayMode: () => "bilingual",
      getSessionKind: () => "cc-translate",
      getDisplayOrder: () => "original-first",
      isShortsSurface: () => isYoutubeShortsPage(location.href),
      isSuppressed: () => isShortsOverlaySuppressed()
    });

    overlay.setSubtitle("Hello Shorts", "你好短视频");
    expect(activePlayer.querySelector(".biliscript-interpret-subtitle-overlay")).toBeNull();
    expect(state.settings.bilingualSubtitles).toBe(true);
    expect(storageSetSpy).not.toHaveBeenCalled();

    setShortsOverlaySessionEnabled(true);
    expect(isShortsOverlaySuppressed(SHORTS_URL)).toBe(false);
    overlay.setSubtitle("Hello Shorts", "你好短视频");

    const overlayEl = activePlayer.querySelector<HTMLElement>(".biliscript-interpret-subtitle-overlay");
    expect(overlayEl).not.toBeNull();
    expect(overlayEl?.classList.contains("biliscript-interpret-subtitle-overlay--shorts")).toBe(true);
    const computedBottomPx = Number.parseFloat(overlayEl?.style.bottom || "0");
    expect(computedBottomPx).toBeGreaterThanOrEqual(160);
    expect(storageSetSpy).not.toHaveBeenCalled();

    setShortsOverlaySessionEnabled(false);
    setTestUrl(WATCH_URL);
    expect(isShortsOverlaySuppressed(WATCH_URL)).toBe(false);
    overlay.dispose();
  });

  it("Shorts 字幕会话切换目标语言/显示模式仅在会话内生效，不改写 state.settings 与 chrome.storage", async () => {
    mountMultiReelShortsDom();
    const { state } = await import("@biliscript/reader/state/page-state");
    const { createInterpretSessionController } = await import(
      "../../apps/extension/src/live/interpret-session-controller.js"
    );
    const saveSettings = vi.fn(async () => {});
    state.clip.setSite("youtube");
    state.clip.setBvid(SHORTS_ID);
    state.clip.setCid("yt");
    state.settings.liveInterpretTargetLang = "zh";
    state.settings.liveInterpretDisplayMode = "bilingual";

    const controller = createInterpretSessionController({
      storage: { saveSettings },
      overlay: {
        setSubtitle: vi.fn(),
        clear: vi.fn(),
        showNotice: vi.fn(),
        syncAppearance: vi.fn()
      }
    });

    await controller.applyMode({ kind: "translate", targetLang: "en", displayMode: "translation" });
    expect(controller.getSnapshot().targetLang).toBe("en");
    expect(controller.getSnapshot().displayMode).toBe("translation");
    expect(state.settings.liveInterpretTargetLang).toBe("zh");
    expect(state.settings.liveInterpretDisplayMode).toBe("bilingual");
    expect(saveSettings).not.toHaveBeenCalled();

    controller.dispose();
  });

  it("Shorts 单曲循环从片尾回跳至 0s 时平滑回滚字幕高亮至首条且不重置片段状态", async () => {
    const { activeVideo } = mountMultiReelShortsDom();
    const { state, transitionReaderShell } = await import("@biliscript/reader/state/page-state");
    const { ids } = await import("@biliscript/reader/shared/dom-ids");
    const { bindReadingViewVideo } = await import("../../apps/extension/src/reader/video-bind.js");
    const { syncReadingViewPlayback } = await import("../../apps/extension/src/reader/sync.js");

    const subtitleBody = document.createElement("div");
    const subtitleList = document.createElement("div");
    subtitleList.id = ids.readingSubtitleList;
    subtitleList.innerHTML = `
      <div class="biliscript-reading-item" data-index="0">第一句</div>
      <div class="biliscript-reading-item" data-index="1">第二句</div>
      <div class="biliscript-reading-item" data-index="2">片尾句</div>
    `;
    subtitleBody.appendChild(subtitleList);
    document.body.appendChild(subtitleBody);
    const scrollToSpy = vi.fn();
    Object.defineProperty(subtitleBody, "scrollTo", { configurable: true, value: scrollToSpy });
    Object.defineProperty(subtitleList, "scrollTo", { configurable: true, value: scrollToSpy });

    state.clip.setSite("youtube");
    state.clip.setBvid(SHORTS_ID);
    state.clip.setCid("yt");
    state.clip.setCurrentClipSignature(`youtube:${SHORTS_ID}:yt`);
    state.clip.setSubtitleBody([
      { from: 0, to: 10, content: "第一句" },
      { from: 10, to: 30, content: "第二句" },
      { from: 30, to: 45, content: "片尾句" }
    ]);
    (await import("@biliscript/reader/state/tab-state")).setReaderActiveScriptTab("subtitle");
    transitionReaderShell("open");
    bindReadingViewVideo(activeVideo);

    Object.defineProperty(activeVideo, "currentTime", { configurable: true, writable: true, value: 42 });
    syncReadingViewPlayback();
    expect(state.reader.readingActiveSubtitleIndex).toBe(2);

    activeVideo.currentTime = 0.2;
    syncReadingViewPlayback();
    expect(state.reader.readingActiveSubtitleIndex).toBe(0);
    expect(state.reader.readingNextScrollBehavior).toBe("smooth");
    expect(state.clip.currentClipSignature).toBe(`youtube:${SHORTS_ID}:yt`);
  });

  it("Shorts 笔记导出页头保留 /shorts/<id> 原始链接，正文时间戳深链规范化为 /watch?v=<id>&t=<sec>s", async () => {
    setTestUrl(SHORTS_SHARED_URL);
    const { state } = await import("@biliscript/reader/state/page-state");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { renderCurrentVideoNote } = await import("../../apps/extension/src/notes/export-actions.js");

    const sendMessage = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    sendMessage.mockImplementation((message: { type?: string }, callback?: (resp: unknown) => void) => {
      if (message?.type === "get-settings") {
        callback?.({
          ok: true,
          settings: {
            ...DEFAULT_SETTINGS,
            noteExportTemplate: "# {{title}}\nURL: {{url}}\n\n{{ai_note}}"
          }
        });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    state.clip.setSite("youtube");
    state.clip.setBvid(SHORTS_ID);
    state.clip.setCid("yt");
    state.clip.setTitle("Shorts Note Demo");
    state.clip.setAuthor("Creator");
    state.clip.setCurrentUrl(SHORTS_SHARED_URL);

    const rendered = await renderCurrentVideoNote({
      aiNoteMarkdown: "关键片段在 [00:25] 处展开。",
      linkifyTimestamps: true
    });

    expect(rendered.pageUrl).toBe(SHORTS_URL);
    expect(rendered.markdown).toContain(`URL: ${SHORTS_URL}`);
    expect(rendered.markdown).toContain(`https://www.youtube.com/watch?v=${SHORTS_ID}&t=25s`);
  });
});
