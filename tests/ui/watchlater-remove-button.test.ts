import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILI_WATCHLATER_DELETE_API } from "@biliscript/core/bilibili/watchlater-api";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const WATCHLATER_V1_URL = "https://www.bilibili.com/list/watchlater?bvid=BV17x411w7KC&oid=170001";
const WATCHLATER_V2_URL = "https://www.bilibili.com/list/watchlater?bvid=BV1oi4y1x7j3&oid=540580868";
const MEDIALIST_WATCHLATER_URL = "https://www.bilibili.com/medialist/play/watchlater?oid=170001";

type StateModule = typeof import("@biliscript/reader/state/page-state");
type WatchLaterRemoveModule = typeof import("../../apps/extension/src/bilibili/watchlater-remove.js");
type WatchLaterRouteSyncModule = typeof import("../../apps/extension/src/entry/watchlater-route-sync.js");

let stateMod: StateModule;
let removeMod: WatchLaterRemoveModule;
let routeSyncMod: WatchLaterRouteSyncModule;

function setWatchLaterSetting(enabled: boolean): void {
  stateMod.state.patchSettings({ enableWatchLaterRemoveButton: enabled });
}

function setFullscreenElement(el: Element | null): void {
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: el
  });
}

function createFetchJsonResponse(payload: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    url: BILI_WATCHLATER_DELETE_API,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => new ArrayBuffer(0),
    body: null
  } as unknown as Response;
}

function mountWatchLaterPlayerDom(options: {
  includeNextBtn?: boolean;
  nextBtnDisabled?: boolean;
  activeIndex?: number;
  includePlaylist?: boolean;
} = {}): {
  playerContainer: HTMLElement;
  videoArea: HTMLElement;
  nextBtn: HTMLButtonElement | null;
  playlistItems: HTMLElement[];
} {
  const includeNextBtn = options.includeNextBtn ?? true;
  const nextBtnDisabled = options.nextBtnDisabled ?? false;
  const activeIndex = options.activeIndex ?? 0;
  const includePlaylist = options.includePlaylist ?? true;

  const nextBtnHtml = includeNextBtn
    ? `<button type="button" class="bpx-player-ctrl-btn bpx-player-ctrl-next${nextBtnDisabled ? " bpx-state-disabled" : ""}" ${nextBtnDisabled ? "disabled" : ""}>下一集</button>`
    : "";
  const playlistHtml = includePlaylist
    ? `<aside class="playlist-container--right">
        <div class="action-list-item-wrap${activeIndex === 0 ? " action-list-item-active" : ""}" data-aid="170001">
          <a class="action-list-item-link" href="/list/watchlater?bvid=BV17x411w7KC&oid=170001">视频一</a>
          <button type="button" class="delete-btn" aria-label="移除">删除</button>
        </div>
        <div class="action-list-item-wrap${activeIndex === 1 ? " action-list-item-active" : ""}" data-aid="540580868">
          <a class="action-list-item-link" href="/list/watchlater?bvid=BV1oi4y1x7j3&oid=540580868">视频二</a>
          <button type="button" class="delete-btn" aria-label="移除">删除</button>
        </div>
      </aside>`
    : "";

  document.body.innerHTML = `
    <div id="bilibili-player">
      <div class="bpx-player-container">
        <div class="bpx-player-video-area">
          <video></video>
          <div class="bpx-player-control-wrap">
            <div class="bpx-player-control-bottom-left">${nextBtnHtml}</div>
          </div>
        </div>
        <div class="biliscript-player-ai-wrap" data-biliscript-extension-node="ai-quick-action">
          <button id="biliscript-player-ai-quick-action" type="button">AI</button>
        </div>
      </div>
    </div>
    ${playlistHtml}
  `;

  return {
    playerContainer: document.querySelector<HTMLElement>(".bpx-player-container")!,
    videoArea: document.querySelector<HTMLElement>(".bpx-player-video-area")!,
    nextBtn: document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next"),
    playlistItems: Array.from(document.querySelectorAll<HTMLElement>(".action-list-item-wrap"))
  };
}

function mountNativePlaylist() {
  const { nextBtn } = mountWatchLaterPlayerDom({ includePlaylist: false });
  document.body.insertAdjacentHTML("beforeend", `
    <aside id="playlist-video-action-list">
      <div class="action-list-content">
        <div class="action-list-item-wrap" data-key="BV17x411w7KC">
          <div class="action-list-item"><div class="del-btn">删除</div></div>
        </div>
        <div class="action-list-item-wrap" data-key="BV1oi4y1x7j3">
          <div class="action-list-item"><div class="del-btn">删除</div></div>
        </div>
      </div>
    </aside>
  `);
  const items = document.querySelectorAll<HTMLElement>(".action-list-item-wrap");
  return { nextBtn: nextBtn!, first: items[0]!, second: items[1]! };
}

describe("B 站稍后再看播放器右侧移除当前视频快捷按钮", () => {
  beforeEach(async () => {
    resetModuleState();
    vi.useFakeTimers();
    setFullscreenElement(null);
    document.cookie = "bili_jct=test_csrf_token; path=/";
    stateMod = await import("@biliscript/reader/state/page-state");
    removeMod = await import("../../apps/extension/src/bilibili/watchlater-remove.js");
    routeSyncMod = await import("../../apps/extension/src/entry/watchlater-route-sync.js");
  });

  afterEach(() => {
    removeMod.stopWatchLaterRemoveButton();
    setFullscreenElement(null);
    document.body.innerHTML = "";
    document.cookie = "bili_jct=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    setLocationUrl(NORMAL_PAGE_URL);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("开关默认关闭时在稍后再看页不挂载按钮且不发起网络请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setLocationUrl(WATCHLATER_V1_URL);
    mountWatchLaterPlayerDom();

    await routeSyncMod.syncWatchLaterRemoveForCurrentRoute();
    await vi.advanceTimersByTimeAsync(32);

    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("开关开启但在普通视频页不挂载按钮且不发起额外探测请求", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl("https://www.bilibili.com/video/BV17x411w7KC/");
    mountWatchLaterPlayerDom();

    await routeSyncMod.syncWatchLaterRemoveForCurrentRoute();
    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([WATCHLATER_V1_URL, MEDIALIST_WATCHLATER_URL])(
    "开关开启后在稍后再看播放页独立挂载按钮并随鼠标活动自动显隐：%s",
    async (pageUrl) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      setWatchLaterSetting(true);
      setLocationUrl(pageUrl);
      const { playerContainer } = mountWatchLaterPlayerDom();

      removeMod.startWatchLaterRemoveButton();
      await vi.advanceTimersByTimeAsync(32);

      const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID);
      const wrap = btn?.closest(`.${removeMod.WATCHLATER_REMOVE_WRAP_CLASS}`);
      const aiWrap = document.querySelector(".biliscript-player-ai-wrap");

      expect(btn).not.toBeNull();
      expect(wrap).not.toBeNull();
      expect(wrap?.parentElement).toBe(playerContainer);
      expect(wrap).not.toBe(aiWrap);
      expect(aiWrap?.contains(btn)).toBe(false);
      expect(wrap?.classList.contains("is-active")).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();

      playerContainer.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      expect(wrap?.classList.contains("is-active")).toBe(true);

      await vi.advanceTimersByTimeAsync(1900);
      expect(wrap?.classList.contains("is-active")).toBe(false);

      playerContainer.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      expect(wrap?.classList.contains("is-active")).toBe(true);

      playerContainer.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      expect(wrap?.classList.contains("is-active")).toBe(false);
    }
  );

  it("播放器移除后原视频从网站列表消失，下一条保留并播放", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { nextBtn, first, second } = mountNativePlaylist();
    const advance = vi.fn(() => setLocationUrl(WATCHLATER_V2_URL));
    nextBtn.addEventListener("click", advance);
    first.querySelector(".del-btn")!.addEventListener("click", () => {
      first.remove();
      advance();
    });

    removeMod.startWatchLaterRemoveButton();
    vi.advanceTimersToNextFrame();
    const button = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)!;
    button.click();
    await vi.waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull());

    expect(location.href).toBe(WATCHLATER_V2_URL);
    expect(first.isConnected).toBe(false);
    expect(second.isConnected).toBe(true);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("按当前 BV 定位删除控件，原生删除未完成时不重复提交或自行切集", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V2_URL);
    const { nextBtn, first, second } = mountNativePlaylist();
    first.classList.add("action-list-item-active");
    const wrongTarget = vi.fn();
    const remove = vi.fn();
    first.querySelector(".del-btn")!.addEventListener("click", wrongTarget);
    second.querySelector(".del-btn")!.addEventListener("click", remove);
    nextBtn.addEventListener("click", wrongTarget);

    removeMod.startWatchLaterRemoveButton();
    vi.advanceTimersToNextFrame();
    const button = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)!;
    button.click();
    button.click();
    await vi.runAllTimersAsync();

    expect(remove).toHaveBeenCalledTimes(1);
    expect(wrongTarget).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-busy")).toBeNull();
    expect(button.dataset.watchlaterRemoved).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("无原生删除控件时调用移除接口并触发原生下一集切换，无确认弹窗或撤销提示", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { nextBtn } = mountWatchLaterPlayerDom({ activeIndex: 0 });
    const nextClickSpy = vi.fn(() => {
      setLocationUrl(WATCHLATER_V2_URL);
    });
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(nextClickSpy).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      BILI_WATCHLATER_DELETE_API,
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: "aid=170001&csrf=test_csrf_token"
      })
    );
    expect(document.body.textContent).not.toMatch(/撤销|确认/);

    removeMod.syncWatchLaterRemoveButton(0);
    await vi.advanceTimersByTimeAsync(32);
    expect(btn.disabled).toBe(false);
    expect(btn.dataset.watchlaterRemoved).toBeUndefined();
  });

  it("全屏模式下挂载在全屏播放器宿主内，单击移除切集保持全屏不退出", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { videoArea, nextBtn } = mountWatchLaterPlayerDom({ activeIndex: 0 });
    setFullscreenElement(videoArea);
    const exitFullscreenMock = vi.fn(async () => {});
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreenMock
    });
    const nextClickSpy = vi.fn(() => {
      setLocationUrl(WATCHLATER_V2_URL);
    });
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    expect(videoArea.contains(btn)).toBe(true);

    btn.click();
    await vi.waitFor(() => {
      expect(nextClickSpy).toHaveBeenCalledTimes(1);
    });

    expect(exitFullscreenMock).not.toHaveBeenCalled();
    expect(document.fullscreenElement).toBe(videoArea);
  });

  it("移除稍后再看列表最后一个视频时完成移除并干净停留在当前页，不循环切集且不报错", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V2_URL);
    const { nextBtn } = mountWatchLaterPlayerDom({ activeIndex: 1, includeNextBtn: true });
    const nextClickSpy = vi.fn();
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(btn.dataset.watchlaterRemoved).toBe("true");
    });

    expect(fetchMock).toHaveBeenCalledWith(
      BILI_WATCHLATER_DELETE_API,
      expect.objectContaining({ body: "aid=540580868&csrf=test_csrf_token" })
    );
    expect(nextClickSpy).not.toHaveBeenCalled();
    expect(location.href).toBe(WATCHLATER_V2_URL);
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("aria-busy")).toBeNull();
    expect(btn.classList.contains("is-error")).toBe(false);
  });

  it("无侧边列表 DOM 且播放器下一集按钮不可用时移除后干净停留在当前页", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V2_URL);
    const { nextBtn } = mountWatchLaterPlayerDom({
      includePlaylist: false,
      includeNextBtn: true,
      nextBtnDisabled: true
    });
    const nextClickSpy = vi.fn();
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(btn.dataset.watchlaterRemoved).toBe("true");
    });

    expect(nextClickSpy).not.toHaveBeenCalled();
    expect(btn.disabled).toBe(true);
    expect(btn.classList.contains("is-error")).toBe(false);
  });

  it("缺少原生下一集按钮但列表存在下一项时，回落点击下一项播放链接而非删除按钮", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { playlistItems } = mountWatchLaterPlayerDom({ activeIndex: 0, includeNextBtn: false });
    const nextLink = playlistItems[1]!.querySelector<HTMLAnchorElement>(".action-list-item-link")!;
    const nextDeleteBtn = playlistItems[1]!.querySelector<HTMLButtonElement>(".delete-btn")!;
    const linkClickSpy = vi.fn((event: Event) => event.preventDefault());
    const deleteClickSpy = vi.fn();
    nextLink.addEventListener("click", linkClickSpy);
    nextDeleteBtn.addEventListener("click", deleteClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(linkClickSpy).toHaveBeenCalledTimes(1);
    });

    expect(deleteClickSpy).not.toHaveBeenCalled();
  });

  it("移除接口返回错误时不切集并标记错误态，切到新视频后自动清除错误态", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: -101, message: "账号未登录" }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { nextBtn } = mountWatchLaterPlayerDom({ activeIndex: 0 });
    const nextClickSpy = vi.fn();
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(btn.classList.contains("is-error")).toBe(true);
    });

    expect(nextClickSpy).not.toHaveBeenCalled();
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-label")).toContain("未登录");

    setLocationUrl(WATCHLATER_V2_URL);
    removeMod.syncWatchLaterRemoveButton(0);
    await vi.advanceTimersByTimeAsync(32);

    expect(btn.classList.contains("is-error")).toBe(false);
    expect(btn.getAttribute("aria-label")).toBe("从稍后再看移除当前视频");
  });

  it("路由从稍后再看切换至同 BV 普通视频页时立即卸载按钮", async () => {
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    mountWatchLaterPlayerDom();

    await routeSyncMod.syncWatchLaterRemoveForCurrentRoute();
    await vi.advanceTimersByTimeAsync(32);
    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).not.toBeNull();

    setLocationUrl("https://www.bilibili.com/video/BV17x411w7KC/");
    await routeSyncMod.syncWatchLaterRemoveForCurrentRoute();
    await vi.advanceTimersByTimeAsync(32);

    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).toBeNull();
  });

  it("监听同步存储开关变更时在稍后再看页实时挂载与卸载按钮", async () => {
    setLocationUrl(WATCHLATER_V1_URL);
    mountWatchLaterPlayerDom();
    const listeners: Array<(changes: Record<string, { newValue: unknown }>, area: string) => void> = [];
    vi.mocked(chrome.storage.onChanged.addListener).mockImplementation((listener) => {
      listeners.push(listener as (changes: Record<string, { newValue: unknown }>, area: string) => void);
    });
    routeSyncMod.bindWatchLaterRemoveWatcher();

    listeners[0]?.({ [removeMod.WATCHLATER_REMOVE_SETTING_KEY]: { newValue: true } }, "sync");
    await vi.advanceTimersByTimeAsync(32);
    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).not.toBeNull();

    listeners[0]?.({ [removeMod.WATCHLATER_REMOVE_SETTING_KEY]: { newValue: false } }, "sync");
    await vi.advanceTimersByTimeAsync(32);
    expect(document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID)).toBeNull();
  });

  it("多 P 稍后再看 URL 同时含 bvid 与分 P oid 时，优先从 bvid 换算 aid 而非误发 oid", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl("https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD&oid=103");
    document.body.innerHTML = `
      <div id="bilibili-player">
        <div class="bpx-player-container">
          <div class="bpx-player-video-area">
            <video></video>
            <div class="bpx-player-control-wrap">
              <button type="button" class="bpx-player-ctrl-btn bpx-player-ctrl-next">下一集</button>
            </div>
          </div>
        </div>
      </div>
      <aside class="playlist-container--right">
        <div class="action-list-item-wrap action-list-item-active" data-oid="103" data-bvid="BV1xx411c7mD">
          <a href="/list/watchlater?bvid=BV1xx411c7mD&oid=103">多 P 视频一</a>
        </div>
        <div class="action-list-item-wrap" data-oid="204" data-bvid="BV17x411w7KC">
          <a href="/list/watchlater?bvid=BV17x411w7KC&oid=204">视频二</a>
        </div>
      </aside>
    `;
    const nextClickSpy = vi.fn();
    document.querySelector(".bpx-player-ctrl-next")!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(nextClickSpy).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      BILI_WATCHLATER_DELETE_API,
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: "aid=2&csrf=test_csrf_token"
      })
    );
  });

  it("控制栏自动隐藏且右侧播单收起隐藏时，仍识别非末集并触发原生下一集按钮", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    const { nextBtn } = mountWatchLaterPlayerDom({ activeIndex: 0, includeNextBtn: true, includePlaylist: true });
    const controlWrap = document.querySelector<HTMLElement>(".bpx-player-control-wrap")!;
    controlWrap.style.visibility = "hidden";
    controlWrap.style.opacity = "0";
    controlWrap.style.pointerEvents = "none";
    const sidebar = document.querySelector<HTMLElement>(".playlist-container--right")!;
    sidebar.style.display = "none";
    sidebar.style.visibility = "hidden";

    const nextClickSpy = vi.fn(() => {
      setLocationUrl(WATCHLATER_V2_URL);
    });
    nextBtn!.addEventListener("click", nextClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(nextClickSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("回落点击下一列表项时忽略 UP 主主页链接，优先点击卡片容器或视频链接", async () => {
    const fetchMock = vi.fn(async () => createFetchJsonResponse({ code: 0, message: "0", ttl: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    setWatchLaterSetting(true);
    setLocationUrl(WATCHLATER_V1_URL);
    document.body.innerHTML = `
      <div id="bilibili-player">
        <div class="bpx-player-container">
          <div class="bpx-player-video-area">
            <video></video>
            <div class="bpx-player-control-wrap"></div>
          </div>
        </div>
      </div>
      <aside class="playlist-container--right">
        <div class="action-list-item-wrap action-list-item-active" data-bvid="BV17x411w7KC">
          <a class="up-link" href="https://space.bilibili.com/10001">UP一</a>
          <div class="title">视频一</div>
        </div>
        <div class="action-list-item-wrap" data-bvid="BV1oi4y1x7j3">
          <a class="up-link" href="https://space.bilibili.com/10002">UP二</a>
          <div class="title">视频二</div>
          <button type="button" class="delete-btn" aria-label="移除">删除</button>
        </div>
      </aside>
    `;
    const items = Array.from(document.querySelectorAll<HTMLElement>(".action-list-item-wrap"));
    const secondItem = items[1]!;
    const upLink = secondItem.querySelector<HTMLAnchorElement>(".up-link")!;
    const deleteBtn = secondItem.querySelector<HTMLButtonElement>(".delete-btn")!;
    const itemClickSpy = vi.fn();
    const upLinkClickSpy = vi.fn((event: Event) => event.preventDefault());
    const deleteClickSpy = vi.fn();
    secondItem.addEventListener("click", itemClickSpy);
    upLink.addEventListener("click", upLinkClickSpy);
    deleteBtn.addEventListener("click", deleteClickSpy);

    removeMod.startWatchLaterRemoveButton();
    await vi.advanceTimersByTimeAsync(32);

    const btn = document.getElementById(removeMod.WATCHLATER_REMOVE_BUTTON_ID) as HTMLButtonElement;
    btn.click();
    await vi.waitFor(() => {
      expect(itemClickSpy).toHaveBeenCalledTimes(1);
    });

    expect(upLinkClickSpy).not.toHaveBeenCalled();
    expect(deleteClickSpy).not.toHaveBeenCalled();
  });
});
