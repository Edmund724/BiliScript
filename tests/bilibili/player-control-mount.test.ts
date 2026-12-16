// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  applyControlBarPlacement,
  isControlBarItemMounted,
  observePlayerContainer,
  observePlayerControls,
  resolveControlBarPlacement
} from "../../apps/extension/src/bilibili/player-control-mount.js";

describe("bilibili/player-control-mount 控制栏锚点解析与两段式局部观察", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("优先级：直播扩展区 > 清晰度控件前 > 控制栏右侧容器首部 > host 末尾兜底", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    expect(resolveControlBarPlacement({ host, fallbackToHost: true })).toEqual({
      kind: "append",
      parent: host
    });
    expect(resolveControlBarPlacement({ host, fallbackToHost: false })).toBeNull();

    const bottomRight = document.createElement("div");
    bottomRight.className = "bpx-player-control-bottom-right";
    host.appendChild(bottomRight);
    expect(resolveControlBarPlacement({ host })).toBeNull();

    const extOnlyNode = document.createElement("div");
    extOnlyNode.className = "bpx-player-ctrl-btn biliscript-subtitle-fallback-host";
    extOnlyNode.setAttribute("data-biliscript-extension-node", "enhanced-subtitle-host");
    bottomRight.appendChild(extOnlyNode);
    const hiddenRate = document.createElement("div");
    hiddenRate.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";
    hiddenRate.style.display = "none";
    bottomRight.appendChild(hiddenRate);
    expect(resolveControlBarPlacement({ host })).toBeNull();

    const volumeBtn = document.createElement("div");
    volumeBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-volume";
    bottomRight.appendChild(volumeBtn);
    expect(resolveControlBarPlacement({ host })).toEqual({
      kind: "prepend",
      parent: bottomRight
    });

    const qualityBtn = document.createElement("div");
    qualityBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-quality";
    bottomRight.appendChild(qualityBtn);
    expect(resolveControlBarPlacement({ host })).toEqual({
      kind: "before",
      parent: bottomRight,
      reference: qualityBtn
    });

    const liveExt = document.createElement("div");
    liveExt.innerHTML = `<div class="live-web-player-controller"><div class="right-area"><div class="ext-nodes"></div></div></div>`;
    host.appendChild(liveExt);
    const extNodes = host.querySelector<HTMLElement>(".ext-nodes")!;
    expect(resolveControlBarPlacement({ host, preferLiveRoomExtNodes: true })).toEqual({
      kind: "prepend",
      parent: extNodes
    });
  });

  it("applyControlBarPlacement 具备幂等性：已在目标位置时零 DOM 写操作", () => {
    const parent = document.createElement("div");
    const quality = document.createElement("div");
    const item = document.createElement("button");
    parent.appendChild(quality);
    document.body.appendChild(parent);

    const placement = { kind: "before" as const, parent, reference: quality };
    expect(isControlBarItemMounted(item, placement)).toBe(false);

    const insertSpy = vi.spyOn(parent, "insertBefore");
    expect(applyControlBarPlacement(item, placement)).toBe(true);
    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(isControlBarItemMounted(item, placement)).toBe(true);

    expect(applyControlBarPlacement(item, placement)).toBe(false);
    expect(insertSpy).toHaveBeenCalledTimes(1);
  });

  it("忽略弹幕与进度条更新，响应屏幕切换和控制栏替换，解绑后停止响应", async () => {
    const player = document.createElement("div");
    player.className = "bpx-player-container";
    player.innerHTML = '<div class="danmaku"></div><div class="bpx-player-control-bottom-right"></div>';
    document.body.appendChild(player);
    const scope = new AbortController();
    const onMutations = vi.fn();
    observePlayerControls({ signal: scope.signal, onMutations });
    const danmaku = player.querySelector<HTMLElement>(".danmaku")!;
    danmaku.appendChild(document.createElement("span"));
    danmaku.classList.add("playing");
    danmaku.style.left = "10px";
    await Promise.resolve();
    expect(onMutations).not.toHaveBeenCalled();
    player.dataset.screen = "full";
    await Promise.resolve();
    expect(onMutations).toHaveBeenCalledTimes(1);
    const nextBar = document.createElement("div");
    nextBar.className = "bpx-player-control-bottom-right";
    player.lastElementChild!.replaceWith(nextBar);
    await Promise.resolve();
    expect(onMutations).toHaveBeenCalledTimes(2);
    nextBar.appendChild(document.createElement("button"));
    await Promise.resolve();
    expect(onMutations).toHaveBeenCalledTimes(3);
    scope.abort();
    nextBar.replaceChildren();
    await Promise.resolve();
    expect(onMutations).toHaveBeenCalledTimes(3);
  });

  it("observePlayerContainer：容器迟到时由 body 回退观察自动切换到局部容器观察", async () => {
    const observeSpy = vi.spyOn(MutationObserver.prototype, "observe");
    const onMutations = vi.fn();
    const activeObservers: Array<MutationObserver | null> = [];

    const handle = observePlayerContainer({
      containerSelector: ".bpx-player-container",
      onMutations,
      onObserverChange: (obs) => activeObservers.push(obs)
    });

    expect(observeSpy).toHaveBeenCalledTimes(1);
    expect(observeSpy.mock.calls[0]?.[0]).toBe(document.body);

    const container = document.createElement("div");
    container.className = "bpx-player-container";
    document.body.appendChild(container);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    expect(observeSpy).toHaveBeenCalledWith(container, expect.objectContaining({ childList: true }));
    expect(onMutations).toHaveBeenCalledTimes(1);

    const child = document.createElement("span");
    container.appendChild(child);
    await Promise.resolve();
    expect(onMutations).toHaveBeenCalledTimes(2);

    handle.disconnect();
    expect(activeObservers.at(-1)).toBeNull();
  });
});
