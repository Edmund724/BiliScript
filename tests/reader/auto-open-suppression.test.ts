import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, clearSharedSlots, setLocationUrl } from "../setup.js";

const mocks = vi.hoisted(() => ({
  ensureUiReady: vi.fn(async () => {}),
  ensureReaderDomain: vi.fn(),
  replaceReaderModeUrl: vi.fn(),
  enterReaderShellOnUrlNavigation: vi.fn(async () => {}),
  sendRuntimeMessage: vi.fn()
}));

vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: mocks.ensureUiReady
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: mocks.ensureReaderDomain
}));
vi.mock("../../apps/extension/src/bilibili/reader-url.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/reader-url.js")>();
  return {
    ...actual,
    replaceReaderModeUrl: mocks.replaceReaderModeUrl
  };
});
vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    enterReaderShellOnUrlNavigation: mocks.enterReaderShellOnUrlNavigation
  }))
}));
vi.mock("../../apps/extension/src/shared/messaging.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/shared/messaging.js")>();
  return {
    ...actual,
    sendRuntimeMessage: mocks.sendRuntimeMessage
  };
});

import {
  clearAutoOpenSuppression,
  isAutoOpenSuppressedForUrl,
  reconcileAutoOpenSuppressionForUrl
} from "../../apps/extension/src/reader/auto-open-suppression.js";
import { rememberClosedCollection } from "../../apps/extension/src/reader/auto-open-collection.js";
import { enterReaderShell, exitReaderShell } from "../../apps/extension/src/reader/shell.js";
import { createClipSwitchTransaction } from "../../apps/extension/src/entry/clip-switch-transaction.js";
import {
  avToBvid,
  computeCurrentClipSignature,
  isAutoOpenEligible,
  isSupportedVideoPage
} from "../../apps/extension/src/bilibili/video-id-shared.js";
import { state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { handleYoutubeLiveRoute } from "../../apps/extension/src/subtitle/fetcher.js";

function makeReaderStub() {
  return {
    enterReaderMode: vi.fn(async () => {
      transitionReaderShell("open");
    }),
    focusReadingView: vi.fn(),
    beginClosingReadingView: vi.fn(() => false),
    closeReadingView: vi.fn(() => {
      transitionReaderShell("closed");
      state.reader.setViewReady(false);
    }),
    restoreReadingViewFocus: vi.fn()
  };
}

function reconfigureUrl(url: string): void {
  const jsdom = Reflect.get(globalThis, "jsdom");
  if (jsdom && typeof jsdom === "object" && "reconfigure" in jsdom) {
    const reconfigure = Reflect.get(jsdom, "reconfigure");
    if (typeof reconfigure === "function") {
      reconfigure.call(jsdom, { url });
      return;
    }
  }
  setLocationUrl(url);
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
  transitionReaderShell("closed");
  reconfigureUrl(NORMAL_PAGE_URL);
  mocks.ensureReaderDomain.mockResolvedValue(makeReaderStub());
  state.patchSettings({ autoOpenReader: true });
});

afterEach(() => {
  reconfigureUrl(NORMAL_PAGE_URL);
});

describe("多 P 与播放列表连播的手动收起抑制记忆", () => {
  it("B 站同一稿件多 P 分集（含 av/BV 归一）保持收起，跳入独立视频清除抑制", () => {
    const bvid = avToBvid("170001");
    const p1Url = `https://www.bilibili.com/video/${bvid}/?p=1`;
    const p2Url = `https://www.bilibili.com/video/${bvid}/?p=2`;
    const avP3Url = "https://www.bilibili.com/video/av170001?p=3";
    const otherUrl = "https://www.bilibili.com/video/BV1otherVideo1/";

    rememberClosedCollection(p1Url);

    expect(isAutoOpenSuppressedForUrl(p2Url)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(p2Url)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(avP3Url)).toBe(true);

    expect(reconcileAutoOpenSuppressionForUrl(otherUrl)).toBe(false);
    expect(isAutoOpenSuppressedForUrl(otherUrl)).toBe(false);
    expect(isAutoOpenSuppressedForUrl(p2Url)).toBe(false);
  });

  it("B 站 medialist 播单、带 season_id 参数合集与页面 DOM 合集同系列连播均保持收起", () => {
    const mlA = "https://www.bilibili.com/medialist/play/ml12345678/BV1alpha00001";
    const mlB = "https://www.bilibili.com/medialist/play/ml12345678/BV1beta000002";
    const mlOther = "https://www.bilibili.com/medialist/play/ml99999999/BV1gamma00003";

    rememberClosedCollection(mlA);
    expect(reconcileAutoOpenSuppressionForUrl(mlB)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(mlOther)).toBe(false);

    const seasonA = "https://www.bilibili.com/video/BV1alpha00001/?season_id=888";
    const seasonB = "https://www.bilibili.com/video/BV1beta000002/?season_id=888";
    const standalone = "https://www.bilibili.com/video/BV1gamma00003/";

    rememberClosedCollection(seasonA);
    expect(reconcileAutoOpenSuppressionForUrl(seasonB)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(standalone)).toBe(false);

    document.body.innerHTML = `
      <div class="video-pod">
        <div class="pod-item" data-key="BV1pod0000001"></div>
        <div class="pod-item" data-key="BV1pod0000002"></div>
      </div>
    `;
    const podA = "https://www.bilibili.com/video/BV1pod0000001/";
    const podB = "https://www.bilibili.com/video/BV1pod0000002/";
    rememberClosedCollection(podA);
    expect(reconcileAutoOpenSuppressionForUrl(podB)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(standalone)).toBe(false);
  });

  it("B 站课堂同季与 YouTube 同一 list 播放列表保持收起，切出后清除", () => {
    document.body.innerHTML = `
      <a href="/cheese/play/ep1001">第1集</a>
      <a href="/cheese/play/ep1002">第2集</a>
    `;
    rememberClosedCollection("https://www.bilibili.com/cheese/play/ep1001");
    expect(reconcileAutoOpenSuppressionForUrl("https://www.bilibili.com/cheese/play/ep1002")).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl("https://www.bilibili.com/cheese/play/ep9999")).toBe(false);

    const ytList1 = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123";
    const ytList2 = "https://www.youtube.com/watch?v=9bZkp7q19f0&list=PLabc123";
    const ytOtherList = "https://www.youtube.com/watch?v=3JZ_D3ELwOQ&list=PLxyz999";
    const ytStandalone = "https://www.youtube.com/watch?v=3JZ_D3ELwOQ";

    rememberClosedCollection(ytList1);
    expect(reconcileAutoOpenSuppressionForUrl(ytList2)).toBe(true);
    expect(reconcileAutoOpenSuppressionForUrl(ytOtherList)).toBe(false);

    rememberClosedCollection(ytList1);
    expect(reconcileAutoOpenSuppressionForUrl(ytStandalone)).toBe(false);
    expect(isAutoOpenSuppressedForUrl(ytList2)).toBe(false);
  });

  it("整页刷新（内存槽重置）会清除抑制上下文", () => {
    const p1 = "https://www.bilibili.com/video/BV1reload0001/?p=1";
    const p2 = "https://www.bilibili.com/video/BV1reload0001/?p=2";

    rememberClosedCollection(p1);
    expect(isAutoOpenSuppressedForUrl(p2)).toBe(true);

    clearSharedSlots();
    expect(isAutoOpenSuppressedForUrl(p2)).toBe(false);
  });

  it("shell 手动退出记录抑制、导航退出不记录、手动重开清除抑制", async () => {
    const p1 = "https://www.bilibili.com/video/BV1shell00001/?p=1";
    const p2 = "https://www.bilibili.com/video/BV1shell00001/?p=2";
    setLocationUrl(p1);
    transitionReaderShell("open");

    await exitReaderShell({ reason: "navigation", skipTransition: true });
    expect(isAutoOpenSuppressedForUrl(p2)).toBe(false);

    transitionReaderShell("open");
    await exitReaderShell({ reason: "manual", skipTransition: true });
    expect(isAutoOpenSuppressedForUrl(p2)).toBe(true);

    await enterReaderShell({ readerUrl: p1, intent: "open" });
    expect(isAutoOpenSuppressedForUrl(p2)).toBe(false);
  });

  it("SPA 切集事务：多 P 连播保持收起，切入新独立视频与手动重开后恢复自动展开", async () => {
    let currentUrl = "https://www.bilibili.com/video/BV1multi00001/?p=1";
    let currentSig = computeCurrentClipSignature(currentUrl);
    let runId = 0;
    const enterCalls: string[] = [];

    const tx = createClipSwitchTransaction({
      readUrl: () => currentUrl,
      computeSignature: () => computeCurrentClipSignature(currentUrl),
      readSignature: () => currentSig,
      writeIdentity: (url, sig) => {
        currentUrl = url;
        currentSig = sig;
      },
      onClipSwitch: ({ nextUrl }) => {
        reconcileAutoOpenSuppressionForUrl(nextUrl);
      },
      readRunId: () => runId,
      writeRunId: (next) => {
        runId = next;
      },
      enforceNormalPageStateIfNeeded: () => {},
      isReaderViewOpen: () => false,
      isReaderMode: () => false,
      isSupportedVideoPage,
      shouldAutoOpen: (url) =>
        Boolean(state.settings.autoOpenReader && isAutoOpenEligible(url) && !isAutoOpenSuppressedForUrl(url)),
      isPlayerAiLoaded: () => false,
      ensureUiReady: async () => {},
      resetClipState: () => {},
      syncPlayerAiQuickAction: () => {},
      enterReaderShellOnUrlNavigation: (url) => {
        enterCalls.push(url);
      },
      refreshReaderClip: () => {},
      exitReaderShell: () => {},
      startSubtitlePrefetch: () => {},
      logWarn: () => {}
    });

    rememberClosedCollection(currentUrl);

    currentUrl = "https://www.bilibili.com/video/BV1multi00001/?p=2";
    tx.handleUrlChange();
    await new Promise((r) => setTimeout(r, 0));
    expect(enterCalls).toEqual([]);

    currentUrl = "https://www.bilibili.com/video/BV1other00009/";
    tx.handleUrlChange();
    await new Promise((r) => setTimeout(r, 0));
    expect(enterCalls).toEqual(["https://www.bilibili.com/video/BV1other00009/"]);

    rememberClosedCollection(currentUrl);
    clearAutoOpenSuppression();
    currentUrl = "https://www.bilibili.com/video/BV1other00009/?p=2";
    tx.handleUrlChange();
    await new Promise((r) => setTimeout(r, 0));
    expect(enterCalls).toEqual([
      "https://www.bilibili.com/video/BV1other00009/",
      "https://www.bilibili.com/video/BV1other00009/?p=2"
    ]);
  });

  it("YouTube 延迟路由探测 handleYoutubeLiveRoute 遵循自动展开抑制标记", async () => {
    const liveUrl = "https://www.youtube.com/live/dQw4w9WgXcQ?list=PLlive001";
    reconfigureUrl(liveUrl);
    state.clip.setSite("youtube");
    state.clip.setCurrentClipSignature(computeCurrentClipSignature(liveUrl));
    mocks.sendRuntimeMessage.mockResolvedValue({
      ok: true,
      snapshot: {
        videoId: "dQw4w9WgXcQ",
        isLiveContent: true,
        isLiveNow: false,
        isUpcoming: false
      }
    });

    rememberClosedCollection("https://www.youtube.com/watch?v=9bZkp7q19f0&list=PLlive001");
    await handleYoutubeLiveRoute("nav");
    expect(mocks.enterReaderShellOnUrlNavigation).not.toHaveBeenCalled();

    const standaloneLiveUrl = "https://www.youtube.com/live/dQw4w9WgXcQ";
    reconfigureUrl(standaloneLiveUrl);
    state.clip.setCurrentClipSignature(computeCurrentClipSignature(standaloneLiveUrl));
    reconcileAutoOpenSuppressionForUrl(standaloneLiveUrl);
    await handleYoutubeLiveRoute("nav");
    expect(mocks.enterReaderShellOnUrlNavigation).toHaveBeenCalledWith({
      readerUrl: standaloneLiveUrl
    });
  });
});
