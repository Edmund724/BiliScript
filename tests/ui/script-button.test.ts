import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, setLocationUrl, NORMAL_PAGE_URL } from "../setup.js";
import { TOOLBAR_HOST_SELECTOR } from "../../apps/extension/src/bilibili/host-selectors.js";

type ScriptButtonModule = typeof import("../../apps/extension/src/ui/script-button.js");

let loadedScriptButton: ScriptButtonModule | null = null;

async function loadModule(): Promise<ScriptButtonModule> {
  const lazy = await import("../../apps/extension/src/ui/lazy-script-button.js");
  loadedScriptButton = (await lazy.loadScriptButton()) as ScriptButtonModule;
  return loadedScriptButton;
}

function makeToolbarHtml({ withComplaint = true, withRight = true } = {}) {
  const complaint = withComplaint
    ? '<div class="video-complaint"><span>稿件举报</span></div>'
    : "";
  const right = withRight
    ? `<div class="video-toolbar-right">${complaint}<div class="video-note"></div></div>`
    : "<!---->";
  return `
    <div id="arc_toolbar_report">
      <div class="video-toolbar-left"><div class="video-toolbar-left-main"></div></div>
      ${right}
    </div>`;
}

function makePlayerHtml() {
  return `
    <div id="bilibili-player">
      <div class="bpx-player-primary-area"><div class="bpx-player-container"></div></div>
    </div>`;
}

beforeEach(() => {
  resetModuleState();
  vi.useFakeTimers();
  setLocationUrl(NORMAL_PAGE_URL);
  document.body.innerHTML = "";
});

afterEach(async () => {
  if (loadedScriptButton) {
    loadedScriptButton.disposeScriptButton();
    const { disposeEnhancedSubtitleControl } = await import(
      "../../apps/extension/src/bilibili/enhanced-subtitle-control.js"
    );
    const { disposePlayerControlBar } = await import(
      "../../apps/extension/src/ui/player-control-bar.js"
    );
    disposeEnhancedSubtitleControl();
    disposePlayerControlBar();
  }
  loadedScriptButton = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("script-button 快路径（01）", () => {
  it("装载即注入：不等 settle 链，模块求值后按钮已在锚点①位", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("首次挂载打注入耗时日志（默认开启）", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    await loadModule();
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    const timingLog = infoSpy.mock.calls.find((args) =>
      args.join(" ").includes("装载→挂载耗时")
    );
    expect(timingLog).toBeDefined();
  });
});

describe("script-button 注入锚点层级（①举报左侧 / ②充电视频工具栏右侧槽位 / 不浮动）", () => {
  it("锚点①：命中「稿件举报」时按钮落在其左侧", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.nextElementSibling).toBe(complaint);
    expect(button.style.background).toBe("rgb(251, 114, 153)");
    expect(button.style.marginRight).toBe("16px");
  });

  it("锚点①：complaint 不在 #arc_toolbar_report 宿主内（稍后再看页形态）仍按多信号命中", async () => {
    document.body.innerHTML = `
      <div class="video-toolbar-container">
        <div class="video-toolbar-right">
          <div class="video-complaint video-toolbar-right-item"><span>稿件举报</span></div>
          <div class="video-note"></div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("锚点①多信号：类名改版但语义文本在场（aria-label）仍命中", async () => {
    document.body.innerHTML = `
      <div id="arc_toolbar_report">
        <div class="video-toolbar-right">
          <div class="toolbar-item-x8h2" aria-label="稿件举报"><span>举报</span></div>
          <div class="video-note"></div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    const complaint = document.querySelector('[aria-label="稿件举报"]');

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("锚点①多信号：文本改版但类名信号在场仍命中", async () => {
    document.body.innerHTML = `
      <div id="arc_toolbar_report">
        <div class="video-toolbar-right">
          <div class="video-complaint"><svg></svg></div>
          <div class="video-note"></div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("锚点②（未充电的充电专属视频）：.video-toolbar-right 缺席时按钮挂在 .video-toolbar-left 之后（工具栏右侧槽位）", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withRight: false })}${makePlayerHtml()}<video src="blob:test"></video>`;
    const host = document.getElementById("arc_toolbar_report")!;
    const left = host.querySelector(".video-toolbar-left")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.parentElement).toBe(host);
    expect(button.previousElementSibling).toBe(left);
    expect(button.style.background).toBe("rgb(251, 114, 153)");
    expect(button.style.marginLeft).toBe("auto");
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();
  });

  it("锚点①落空且 .video-toolbar-right 在场：不注入按钮，绝不降级播放器浮动层", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withComplaint: false, withRight: true })}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();
    expect(document.getElementById("biliscript-script-button")).toBeNull();
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();

    await vi.advanceTimersByTimeAsync(15000);
    expect(document.getElementById("biliscript-script-button")).toBeNull();
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();
  });

  it("工具栏宿主缺席：即使播放器容器在场也不挂浮动按钮", async () => {
    document.body.innerHTML = `${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();
    await vi.advanceTimersByTimeAsync(15000);

    expect(document.getElementById("biliscript-script-button")).toBeNull();
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();
  });
});

describe("script-button 失配宽限与升降级", () => {
  it("①命中后 complaint 被摘走且 .video-toolbar-right 仍在：宽限期内已挂载按钮留守，宽限耗尽后摘除（不挂浮动层）", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    document.body.innerHTML = `${makeToolbarHtml()}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    const right = document.querySelector(".video-toolbar-right")!;
    const button = document.getElementById("biliscript-script-button")!;
    expect(button.parentElement).toBe(right);

    document.querySelector(".video-complaint")!.remove();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById("biliscript-script-button")).toBe(button);

    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).toBe(button);

    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).toBeNull();
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();
    expect(infoSpy.mock.calls.some((args) => args.join(" ").includes("宽限耗尽"))).toBe(true);
  });

  it("工具栏先出壳、举报节点后渲染：按钮直接落①位", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withComplaint: false })}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    expect(document.getElementById("biliscript-script-button")).toBeNull();
    const right = document.querySelector(".video-toolbar-right")!;
    const complaint = document.createElement("div");
    complaint.className = "video-complaint";
    complaint.textContent = "稿件举报";
    right.insertBefore(complaint, right.firstElementChild);
    await vi.advanceTimersByTimeAsync(201);

    const button = document.getElementById("biliscript-script-button")!;
    expect(button.parentElement).toBe(right);
    expect(button.nextElementSibling).toBe(complaint);
    expect(document.getElementById("biliscript-script-overlay")).toBeNull();
  });

  it("宿主在位后「稿件举报」插入：观察器微任务落位，不等 200ms 节拍", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withComplaint: false })}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    expect(document.getElementById("biliscript-script-button")).toBeNull();
    const right = document.querySelector(".video-toolbar-right")!;
    const complaint = document.createElement("div");
    complaint.className = "video-complaint";
    complaint.textContent = "稿件举报";
    right.insertBefore(complaint, right.firstElementChild);

    await vi.advanceTimersByTimeAsync(0);

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.parentElement).toBe(right);
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("宽限期内 complaint 恢复：按钮留在工具栏①位", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    await loadModule();

    document.getElementById("biliscript-script-button")!.remove();
    document.querySelector(".video-complaint")!.remove();
    await vi.advanceTimersByTimeAsync(201);
    const complaint = document.createElement("div");
    complaint.className = "video-complaint";
    complaint.textContent = "稿件举报";
    const right = document.querySelector(".video-toolbar-right")!;
    right.insertBefore(complaint, right.firstElementChild);

    await vi.advanceTimersByTimeAsync(201);

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.parentElement).toBe(right);
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("先落锚点②（无 .video-toolbar-right）后 .video-toolbar-right 与举报节点挂载：0ms 升回①位", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withRight: false })}${makePlayerHtml()}<video src="blob:test"></video>`;
    const host = document.getElementById("arc_toolbar_report")!;
    const left = host.querySelector(".video-toolbar-left")!;

    await loadModule();

    let button = document.getElementById("biliscript-script-button")!;
    expect(button.previousElementSibling).toBe(left);
    expect(button.style.marginLeft).toBe("auto");

    const right = document.createElement("div");
    right.className = "video-toolbar-right";
    const complaint = document.createElement("div");
    complaint.className = "video-complaint";
    complaint.textContent = "稿件举报";
    right.appendChild(complaint);
    host.appendChild(right);

    await vi.advanceTimersByTimeAsync(0);

    button = document.getElementById("biliscript-script-button")!;
    expect(button.parentElement).toBe(right);
    expect(button.nextElementSibling).toBe(complaint);
    expect(button.style.marginRight).toBe("16px");
    expect(button.style.marginLeft).toBe("");
  });
});

describe("script-button 幂等与自查", () => {
  it("幂等：重复注入不重复插按钮（锚点①与锚点②均幂等）", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;

    const { injectScriptButton } = await loadModule();

    injectScriptButton();
    injectScriptButton();

    expect(document.querySelectorAll("#biliscript-script-button").length).toBe(1);
    expect(complaint.previousElementSibling!.id).toBe("biliscript-script-button");
  });

  it("幂等（锚点②）：充电视频工具栏右侧槽位重复注入不重建按钮", async () => {
    document.body.innerHTML = `${makeToolbarHtml({ withRight: false })}<video src="blob:test"></video>`;
    const left = document.querySelector(".video-toolbar-left")!;

    const { injectScriptButton } = await loadModule();
    const first = document.getElementById("biliscript-script-button")!;

    injectScriptButton();
    injectScriptButton();

    expect(document.querySelectorAll("#biliscript-script-button").length).toBe(1);
    expect(document.getElementById("biliscript-script-button")).toBe(first);
    expect(first.previousElementSibling).toBe(left);
  });

  it("自查周期：非 /video/ 页主动移除按钮；回到 /video/ 页补回", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    await loadModule();

    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    setLocationUrl("https://www.bilibili.com/");
    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    setLocationUrl(NORMAL_PAGE_URL);
    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();
  });

  it("自查周期：稍后再看页（/list/watchlater?bvid=）是视频播放页，不摘按钮", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    setLocationUrl("https://www.bilibili.com/list/watchlater?bvid=BV1test000000");

    await loadModule();

    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();
  });

  it("稍后再看页残留 biliscript_reader=1 且面板已关闭时，不触发 reader-restore 且按钮可点击打开", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const watchlaterUrl =
      "https://www.bilibili.com/list/watchlater?bvid=BV1test000001&oid=170001&biliscript_reader=1";
    setLocationUrl(watchlaterUrl);
    const { registerContentScriptDispatcher } = await import("../../apps/extension/src/shared/messaging.js");
    const dispatcher = vi.fn(() => true);
    registerContentScriptDispatcher(dispatcher);

    await loadModule();
    await vi.advanceTimersByTimeAsync(1200);

    expect(dispatcher).not.toHaveBeenCalled();

    const button = document.getElementById("biliscript-script-button") as HTMLButtonElement;
    expect(button).not.toBeNull();
    button.click();
    expect(dispatcher).toHaveBeenCalledWith(
      { type: "reader-enter", readerUrl: watchlaterUrl },
      expect.any(Function)
    );
  });

  it("自查周期：收藏夹播单页（/list/ml...?bvid=）挂载在 .video-complaint 左侧且不摘按钮", async () => {
    document.body.innerHTML = `
      <div id="playlistToolbar" class="video-toolbar-container">
        <div class="video-toolbar-left"><div class="video-toolbar-left-main"></div></div>
        <div class="video-toolbar-right">
          <div class="video-complaint video-toolbar-right-item"><span>稿件举报</span></div>
          <div class="video-note"></div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    setLocationUrl("https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay");
    const complaint = document.querySelector(".video-complaint")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button");
    expect(button).not.toBeNull();
    expect(button!.nextElementSibling).toBe(complaint);

    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).toBe(button);
  });

  it("自查周期：活动专题页（/festival/<slug>?bvid=）挂载在 .complaints 左侧且不摘按钮", async () => {
    document.body.innerHTML = `
      <div id="videoToolbar" class="video-toolbar">
        <div class="video-toobar_title">27考研数学最后一轮大冲刺1/4</div>
        <div class="video-toolbar-content">
          <div class="video-toolbar-content_left"><div class="video-toolbar-content_item">点赞</div></div>
          <div class="video-toolbar-content_right">
            <div class="complaints video-toolbar-hover">稿件投诉</div>
            <div class="open-note-btn">笔记</div>
          </div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    setLocationUrl("https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f");
    const complaint = document.querySelector(".complaints")!;

    await loadModule();

    const button = document.getElementById("biliscript-script-button");
    expect(button).not.toBeNull();
    expect(button!.nextElementSibling).toBe(complaint);

    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).toBe(button);
  });

  it("活动专题页缺少右区时挂在 .video-toolbar-content_left 之后；无 bvid 裸链接不挂载，切入 bvid 后自动补回", async () => {
    document.body.innerHTML = `
      <div id="videoToolbar" class="video-toolbar">
        <div class="video-toolbar-content">
          <div class="video-toolbar-content_left"><div class="video-toolbar-content_item">点赞</div></div>
        </div>
      </div>
      <video src="blob:test"></video>`;
    setLocationUrl("https://www.bilibili.com/festival/27kaoyanshangan");

    await loadModule();
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    setLocationUrl("https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&p=1");
    await vi.advanceTimersByTimeAsync(201);

    const button = document.getElementById("biliscript-script-button");
    const left = document.querySelector(".video-toolbar-content_left")!;
    expect(button).not.toBeNull();
    expect(button!.previousElementSibling).toBe(left);
    expect(button!.style.marginLeft).toBe("auto");
  });

  it("健康态自查零扫描：按钮就位时一拍只 getElementById 一次，不寻锚", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    const byId = vi.spyOn(document, "getElementById");
    const docAll = vi.spyOn(document, "querySelectorAll");
    const elementAll = vi.spyOn(Element.prototype, "querySelectorAll");
    await vi.advanceTimersByTimeAsync(201);

    expect(byId.mock.calls.map((args) => args[0])).toEqual(["biliscript-script-button"]);
    expect(docAll).not.toHaveBeenCalled();
    expect(elementAll).not.toHaveBeenCalled();
  });

  it("零扫描早退不豁免失同步：按钮被挪走或席位被换掉的那一拍仍补回①位", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    await loadModule();

    const right = document.querySelector(".video-toolbar-right")!;
    const button = document.getElementById("biliscript-script-button")!;
    right.appendChild(button);

    await vi.advanceTimersByTimeAsync(201);

    expect(button.nextElementSibling!.className).toBe("video-complaint");
  });
});

describe("script-button 失锚期事件化（02）", () => {
  it("失锚期 tick 只做轻探测：宿主缺席时一拍不跑全树扫描", async () => {
    document.body.innerHTML = `${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    const docAll = vi.spyOn(document, "querySelectorAll");
    const elementAll = vi.spyOn(Element.prototype, "querySelectorAll");
    const docQuery = vi.spyOn(document, "querySelector");
    await vi.advanceTimersByTimeAsync(3 * 201);

    expect(docAll).not.toHaveBeenCalled();
    expect(elementAll).not.toHaveBeenCalled();
    expect(
      docQuery.mock.calls.some((args) => args[0] === TOOLBAR_HOST_SELECTOR)
    ).toBe(true);
  });

  it("宿主晚出现时在下一帧落①位，不等 200ms 节拍", async () => {
    document.body.innerHTML = `${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    const right = document.createElement("div");
    right.className = "video-toolbar-right";
    const complaint = document.createElement("div");
    complaint.className = "video-complaint";
    complaint.textContent = "稿件举报";
    right.appendChild(complaint);
    const host = document.createElement("div");
    host.id = "arc_toolbar_report";
    host.appendChild(right);
    document.body.appendChild(host);

    vi.advanceTimersToNextFrame();

    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.parentElement).toBe(right);
    expect(button.nextElementSibling).toBe(complaint);
  });

  it("宿主整棵替换：目标失活后下一拍归位新宿主，观察器重挂新宿主子树", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}${makePlayerHtml()}<video src="blob:test"></video>`;

    await loadModule();

    const oldHost = document.getElementById("arc_toolbar_report")!;
    const oldRight = oldHost.querySelector(".video-toolbar-right");
    expect(document.getElementById("biliscript-script-button")!.parentElement).toBe(oldRight);

    const newHost = document.createElement("div");
    newHost.id = "arc_toolbar_report";
    newHost.innerHTML =
      '<div class="video-toolbar-right"><div class="video-complaint"><span>稿件举报</span></div><div class="video-note"></div></div>';
    oldHost.replaceWith(newHost);
    const newRight = newHost.querySelector(".video-toolbar-right");
    const firstComplaint = newHost.querySelector(".video-complaint");

    await vi.advanceTimersByTimeAsync(201);
    const button = document.getElementById("biliscript-script-button")!;
    expect(button).not.toBeNull();
    expect(button.parentElement).toBe(newRight);
    expect(button.nextElementSibling).toBe(firstComplaint);

    const secondComplaint = document.createElement("div");
    secondComplaint.className = "video-complaint";
    secondComplaint.textContent = "稿件举报";
    firstComplaint!.replaceWith(secondComplaint);

    await vi.advanceTimersByTimeAsync(0);
    expect(document.getElementById("biliscript-script-button")!.nextElementSibling).toBe(secondComplaint);
  });
});

describe("script-button 独立窗口态挂载与聚焦路由", () => {
  it("独立窗口打开时保留文摘按钮、不触发误恢复，点击聚焦独立窗口，归位后摘除", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { setActiveReaderHost, resetActiveReaderHost } = await import(
      "../../packages/reader/src/shared/active-host.js"
    );
    const { registerContentScriptDispatcher } = await import("../../apps/extension/src/shared/messaging.js");
    const { READER_READY_ATTR } = await import("../../apps/extension/src/reader/presentation-fields.js");

    const dispatcher = vi.fn(() => true);
    registerContentScriptDispatcher(dispatcher);

    const childDoc = document.implementation.createHTMLDocument("Detached");
    childDoc.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    childDoc.body.setAttribute("data-biliscript-reader-mode", "1");
    const view = childDoc.createElement("section");
    view.id = "biliscript-reading-view";
    view.classList.add("open");
    view.setAttribute(READER_READY_ATTR, "1");
    childDoc.body.appendChild(view);

    const childWin = new EventTarget() as unknown as Window & { closed: boolean };
    childWin.closed = false;

    transitionReaderShell("open");
    setActiveReaderHost(childDoc, childWin);

    await loadModule();

    const btn = document.getElementById("biliscript-script-button") as HTMLButtonElement;
    expect(btn).not.toBeNull();

    dispatcher.mockClear();

    await vi.advanceTimersByTimeAsync(10000);
    expect(dispatcher).not.toHaveBeenCalled();

    btn.click();
    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({ type: "reader-enter" }),
      expect.any(Function)
    );

    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
    const openerView = document.createElement("section");
    openerView.id = "biliscript-reading-view";
    openerView.classList.add("open");
    openerView.setAttribute(READER_READY_ATTR, "1");
    document.body.appendChild(openerView);

    resetActiveReaderHost();
    expect(document.getElementById("biliscript-script-button")).toBeNull();
  });
});

function setTestPageUrl(url: string): void {
  if (new URL(url).origin !== location.origin) {
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url
    });
  } else {
    setLocationUrl(url);
  }
}

function createBiliPlayerControlBarHtml(): string {
  return `
    <div class="bpx-player-container">
      <div class="bpx-player-video-wrap"><video src="blob:test"></video></div>
      <div class="bpx-player-control-wrap">
        <div class="bpx-player-control-bottom-right">
          <div class="bpx-player-ctrl-btn bpx-player-ctrl-playbackrate">倍速</div>
          <div class="bpx-player-ctrl-btn bpx-player-ctrl-subtitle">
            <div class="bpx-player-ctrl-subtitle-result">字幕</div>
            <div class="bpx-player-ctrl-subtitle-menu"></div>
          </div>
          <div class="bpx-player-ctrl-btn bpx-player-ctrl-volume"></div>
        </div>
      </div>
    </div>`;
}

function makeYoutubeActionsHtml(surface: "watch" | "shorts"): string {
  if (surface === "shorts") {
    return `
      <ytd-reel-video-renderer is-active>
        <div id="shorts-player"><video src="blob:yt"></video></div>
        <div id="actions"></div>
      </ytd-reel-video-renderer>`;
  }
  return `
    <ytd-watch-flexy>
      <div id="movie_player"><video src="blob:yt"></video></div>
      <div id="above-the-fold">
        <div id="actions">
          <div id="actions-inner">
            <ytd-menu-renderer><div id="top-level-buttons-computed"></div></ytd-menu-renderer>
          </div>
        </div>
      </div>
    </ytd-watch-flexy>`;
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function emitSyncStorageChange(
  listeners: Array<(changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void>,
  changes: Record<string, chrome.storage.StorageChange>
): void {
  listeners.forEach((listener) => listener(changes, "sync"));
}

describe("showVideoPageReaderButton 同步开关：首屏零闪现、全场景隐藏与能力解耦", () => {
  afterEach(() => {
    setTestPageUrl(NORMAL_PAGE_URL);
  });

  it("首屏偏好未读回前绝不挂载按钮，读回为 false 时全程零闪现，读回为 true 时挂载", async () => {
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const prefDeferred = createDeferred<Record<string, unknown>>();
    const origSyncGet = chrome.storage.sync.get;
    chrome.storage.sync.get = vi.fn(() => prefDeferred.promise) as typeof chrome.storage.sync.get;
    try {
      await loadModule();
      expect(document.getElementById("biliscript-script-button")).toBeNull();
      await vi.advanceTimersByTimeAsync(1000);
      expect(document.getElementById("biliscript-script-button")).toBeNull();

      prefDeferred.resolve({ showVideoPageReaderButton: false });
      await vi.advanceTimersByTimeAsync(201);
      expect(document.getElementById("biliscript-script-button")).toBeNull();
    } finally {
      chrome.storage.sync.get = origSyncGet;
    }
  });

  it("首屏延迟读回为 true 时立即挂载按钮，且运行期响应 sync 变更即时移除与恢复", async () => {
    const listeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void
    > = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });
    const prefDeferred = createDeferred<Record<string, unknown>>();
    const origSyncGet = chrome.storage.sync.get;
    chrome.storage.sync.get = vi.fn(() => prefDeferred.promise) as typeof chrome.storage.sync.get;
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    try {
      await loadModule();
      expect(document.getElementById("biliscript-script-button")).toBeNull();

      prefDeferred.resolve({ showVideoPageReaderButton: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(document.getElementById("biliscript-script-button")).not.toBeNull();

      emitSyncStorageChange(listeners, {
        showVideoPageReaderButton: { oldValue: true, newValue: false }
      });
      expect(document.getElementById("biliscript-script-button")).toBeNull();

      emitSyncStorageChange(listeners, {
        showVideoPageReaderButton: { oldValue: false, newValue: true }
      });
      expect(document.getElementById("biliscript-script-button")).not.toBeNull();
    } finally {
      chrome.storage.sync.get = origSyncGet;
    }
  });

  it.each([
    {
      name: "B 站普通视频页",
      url: "https://www.bilibili.com/video/BV1test000001/",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    },
    {
      name: "B 站稍后再看列表页",
      url: "https://www.bilibili.com/list/watchlater?bvid=BV1test000002",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    },
    {
      name: "B 站收藏夹播单页",
      url: "https://www.bilibili.com/list/ml4110522184?oid=1&bvid=BV1test000003",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    },
    {
      name: "B 站活动专题页",
      url: "https://www.bilibili.com/festival/demo?bvid=BV1test000004",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    },
    {
      name: "B 站番剧播放页",
      url: "https://www.bilibili.com/bangumi/play/ep123456",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    },
    {
      name: "B 站课堂播放页",
      url: "https://www.bilibili.com/cheese/play/ep654321",
      html: `${makeToolbarHtml()}<video src="blob:test"></video>`
    }
  ])("关闭开关时 $name 不挂载页内文摘按钮", async ({ url, html }) => {
    await chrome.storage.sync.set({ showVideoPageReaderButton: false });
    setTestPageUrl(url);
    document.body.innerHTML = html;

    await loadModule();
    await vi.advanceTimersByTimeAsync(400);
    expect(document.getElementById("biliscript-script-button")).toBeNull();
  });

  it("独立窗口弹出期间关闭开关亦不回显文摘按钮，重新开启后即时回显并可再次隐藏", async () => {
    const listeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void
    > = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });
    await chrome.storage.sync.set({ showVideoPageReaderButton: false });
    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;

    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { setActiveReaderHost, resetActiveReaderHost } = await import(
      "../../packages/reader/src/shared/active-host.js"
    );
    const { READER_READY_ATTR } = await import("../../apps/extension/src/reader/presentation-fields.js");

    const childDoc = document.implementation.createHTMLDocument("Detached");
    childDoc.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    childDoc.body.setAttribute("data-biliscript-reader-mode", "1");
    const view = childDoc.createElement("section");
    view.id = "biliscript-reading-view";
    view.classList.add("open");
    view.setAttribute(READER_READY_ATTR, "1");
    childDoc.body.appendChild(view);

    const childWin = new EventTarget() as unknown as Window & { closed: boolean };
    childWin.closed = false;

    transitionReaderShell("open");
    setActiveReaderHost(childDoc, childWin);

    await loadModule();
    await vi.advanceTimersByTimeAsync(400);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    emitSyncStorageChange(listeners, {
      showVideoPageReaderButton: { oldValue: false, newValue: true }
    });
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    emitSyncStorageChange(listeners, {
      showVideoPageReaderButton: { oldValue: true, newValue: false }
    });
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    resetActiveReaderHost();
    transitionReaderShell("closed");
  });

  it.each([
    {
      name: "YouTube 普通播放页",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      surface: "watch" as const
    },
    {
      name: "YouTube 直播页",
      url: "https://www.youtube.com/live/dQw4w9WgXcQ",
      surface: "watch" as const
    },
    {
      name: "YouTube Shorts",
      url: "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      surface: "shorts" as const
    }
  ])("$name 关闭时不挂载文摘按钮，开启时即时恢复、再关闭时即时移除", async ({ url, surface }) => {
    const listeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void
    > = [];
    vi.spyOn(chrome.storage.onChanged, "addListener").mockImplementation((fn) => {
      listeners.push(fn);
    });
    await chrome.storage.sync.set({ showVideoPageReaderButton: false });
    setTestPageUrl(url);
    document.body.innerHTML = makeYoutubeActionsHtml(surface);

    await loadModule();
    await vi.advanceTimersByTimeAsync(400);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    emitSyncStorageChange(listeners, {
      showVideoPageReaderButton: { oldValue: false, newValue: true }
    });
    await vi.advanceTimersByTimeAsync(201);
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    emitSyncStorageChange(listeners, {
      showVideoPageReaderButton: { oldValue: true, newValue: false }
    });
    expect(document.getElementById("biliscript-script-button")).toBeNull();
  });

  it("关闭页内文摘按钮时，页面快捷键、增强播放器字幕与播放器伴看快捷按钮均独立正常工作", async () => {
    await chrome.storage.sync.set({
      showVideoPageReaderButton: false,
      enableEnhancedPlayerSubtitles: true,
      enablePlayerLiveQuickAction: true,
      liveProviders: [
        {
          id: "live-moss",
          presetId: "moss-live",
          name: "MOSS",
          type: "moss-live",
          baseUrl: "https://api.mosi.cn",
          model: "moss-live-1.0",
          enabled: true
        }
      ]
    });
    await chrome.storage.local.set({
      liveProviderKeys: { "live-moss": "sk-live-ready" }
    });

    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { registerContentScriptDispatcher } = await import("../../apps/extension/src/shared/messaging.js");
    state.setSettings({
      ...DEFAULT_SETTINGS,
      showVideoPageReaderButton: false,
      enableEnhancedPlayerSubtitles: true,
      enablePlayerLiveQuickAction: true
    });
    const dispatcher = vi.fn(() => true);
    registerContentScriptDispatcher(dispatcher);

    document.body.innerHTML = `${makeToolbarHtml()}${createBiliPlayerControlBarHtml()}`;

    await loadModule();
    await vi.advanceTimersByTimeAsync(400);

    expect(document.getElementById("biliscript-script-button")).toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", altKey: true, bubbles: true }));
    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({ type: "reader-toggle" }),
      expect.any(Function)
    );

    const enhancedSubtitleHost = document.querySelector('[data-biliscript-subtitle-enhanced="true"]');
    expect(enhancedSubtitleHost).not.toBeNull();

    const playerLiveBtn = document.getElementById("biliscript-player-live-quick-action");
    expect(playerLiveBtn).not.toBeNull();
  });
});

describe("script-button 浏览器侧边栏模式联动（#220-B）", () => {
  it("侧边栏模式下点击「文摘」按钮零异步同步发 side-panel-open-request，不触发页内 reader-enter", async () => {
    const { syncSidePanelModePreference } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { registerContentScriptDispatcher } = await import(
      "../../apps/extension/src/shared/messaging.js"
    );
    const dispatcher = vi.fn(() => true);
    registerContentScriptDispatcher(dispatcher);
    syncSidePanelModePreference(true);

    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    await loadModule();
    await vi.advanceTimersByTimeAsync(200);

    const button = document.getElementById("biliscript-script-button") as HTMLButtonElement;
    expect(button).not.toBeNull();

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockClear();

    button.click();

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-open-request",
        intent: { action: "open", readerUrl: NORMAL_PAGE_URL }
      },
      expect.any(Function)
    );
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it("侧边栏开启时隐藏「文摘」按钮，关闭后按 showVideoPageReaderButton 恢复，期间播放器快捷按钮常驻", async () => {
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { startPlayerAiQuickAction, stopPlayerAiQuickAction } = await import(
      "../../apps/extension/src/ai/player-ai.js"
    );

    syncSidePanelModePreference(true);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      enablePlayerAiQuickAction: true,
      showVideoPageReaderButton: true
    });

    document.body.innerHTML = `${makeToolbarHtml()}${makePlayerHtml()}<video src="blob:test"></video>`;
    await loadModule();
    startPlayerAiQuickAction();
    await vi.advanceTimersByTimeAsync(300);

    expect(document.getElementById("biliscript-script-button")).not.toBeNull();
    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();

    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    await vi.advanceTimersByTimeAsync(250);

    expect(document.getElementById("biliscript-script-button")).toBeNull();
    expect(document.getElementById("biliscript-player-ai-quick-action")).not.toBeNull();

    setSidePanelOpenForTab(false);
    contentEventBus.emit("side-panel:state-changed", { open: false });
    await vi.advanceTimersByTimeAsync(250);

    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    await chrome.storage.sync.set({ showVideoPageReaderButton: false });
    const onChangedSpy = vi.mocked(chrome.storage.onChanged.addListener);
    for (const [listener] of onChangedSpy.mock.calls) {
      listener(
        { showVideoPageReaderButton: { oldValue: true, newValue: false } },
        "sync"
      );
    }
    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    setSidePanelOpenForTab(false);
    contentEventBus.emit("side-panel:state-changed", { open: false });
    await vi.advanceTimersByTimeAsync(250);

    expect(document.getElementById("biliscript-script-button")).toBeNull();
    stopPlayerAiQuickAction();
  });

  it("侧边栏模式下页内快捷键 toggleReader / generateOverview 同步发后台消息", async () => {
    const { syncSidePanelModePreference } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");

    syncSidePanelModePreference(true);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true
    });

    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    await loadModule();

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockClear();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", altKey: true, bubbles: true }));
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-toggle-request",
        intent: { action: "open", readerUrl: NORMAL_PAGE_URL }
      },
      expect.any(Function)
    );

    sendSpy.mockClear();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "g", code: "KeyG", altKey: true, bubbles: true }));
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-open-request",
        intent: { action: "overview", readerUrl: NORMAL_PAGE_URL, manual: true }
      },
      expect.any(Function)
    );
  });

  it("bfcache pageshow 恢复时向后台重查侧边栏状态，已关闭则重新显示「文摘」按钮", async () => {
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");

    syncSidePanelModePreference(true);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      showVideoPageReaderButton: true
    });

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockImplementation(((_message: unknown, callback?: (resp?: unknown) => void) => {
      callback?.({ ok: true, enabled: true, open: false });
    }) as typeof chrome.runtime.sendMessage);

    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    await loadModule();
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    sendSpy.mockClear();
    const pageShowEvent = new Event("pageshow");
    Object.defineProperty(pageShowEvent, "persisted", { value: true });
    window.dispatchEvent(pageShowEvent);
    await vi.advanceTimersByTimeAsync(250);

    expect(sendSpy).toHaveBeenCalledWith(
      { type: "side-panel-query-state" },
      expect.any(Function)
    );
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();
  });

  it("侧栏状态滞留为开启时，focus / resize / visibilitychange 经防抖向后台对账并恢复「文摘」按钮；关闭态不触发无效查询", async () => {
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");

    syncSidePanelModePreference(true);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      showVideoPageReaderButton: true
    });

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockImplementation(((_message: unknown, callback?: (resp?: unknown) => void) => {
      callback?.({ ok: true, enabled: true, open: false });
    }) as typeof chrome.runtime.sendMessage);

    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    await loadModule();
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    sendSpy.mockClear();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(600);
    expect(sendSpy).not.toHaveBeenCalled();

    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    sendSpy.mockClear();
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(200);
    expect(sendSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(sendSpy).toHaveBeenCalledWith(
      { type: "side-panel-query-state" },
      expect.any(Function)
    );
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();

    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    sendSpy.mockClear();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(500);
    expect(sendSpy).toHaveBeenCalledWith(
      { type: "side-panel-query-state" },
      expect.any(Function)
    );
    expect(document.getElementById("biliscript-script-button")).not.toBeNull();
  });

  it("扩展上下文失效时旧脚本停机且不删新实例按钮，新实例会替换旧世界遗留的无绑定按钮", async () => {
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { state } = await import("../../packages/reader/src/core/state.js");

    syncSidePanelModePreference(true);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      readerSplitLayout: true,
      showVideoPageReaderButton: true
    });

    const staleButton = document.createElement("button");
    staleButton.id = "biliscript-script-button";
    staleButton.textContent = "旧文摘";

    document.body.innerHTML = `${makeToolbarHtml()}<video src="blob:test"></video>`;
    const complaint = document.querySelector(".video-complaint")!;
    complaint.parentElement!.insertBefore(staleButton, complaint);

    await loadModule();
    await vi.advanceTimersByTimeAsync(250);

    const freshButton = document.getElementById("biliscript-script-button");
    expect(freshButton).not.toBeNull();
    expect(freshButton).not.toBe(staleButton);
    expect(freshButton?.textContent).toBe("文摘");

    setSidePanelOpenForTab(true);
    contentEventBus.emit("side-panel:state-changed", { open: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(document.getElementById("biliscript-script-button")).toBeNull();

    const newerWorldButton = document.createElement("button");
    newerWorldButton.id = "biliscript-script-button";
    newerWorldButton.textContent = "新世界文摘";
    complaint.parentElement!.insertBefore(newerWorldButton, complaint);

    const getUrlSpy = vi.mocked(chrome.runtime.getURL);
    getUrlSpy.mockImplementation(() => {
      throw new Error("Extension context invalidated.");
    });

    await vi.advanceTimersByTimeAsync(2500);
    expect(document.getElementById("biliscript-script-button")).toBe(newerWorldButton);
  });
});
