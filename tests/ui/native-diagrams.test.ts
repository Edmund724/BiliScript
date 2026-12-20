import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { applyLiveContextSnapshot, applyContextSnapshot, resetChatSessionState } from "@biliscript/reader/chat/chat-state";
import { installDesktopReaderWidgets } from "../../apps/extension/src/ui/desktop-widgets.js";
import { resetWidgetBridgeForTests } from "../../apps/extension/src/ui/widget-render.js";
import { hydrateMarkdownContent, renderMarkdown } from "@biliscript/reader/ui/markdown";
import { setWidgetHost, widgetHost } from "@biliscript/reader/ui/widget-player";

const chart = {
  title: "负载",
  x: ["甲", "乙", "丙"],
  unit: "次",
  series: [
    { type: "bar", name: "请求", values: [2, 4, 5] },
    { type: "line", name: "回复", values: [1, null, 3] },
    { type: "rule", name: "基准", value: 3 }
  ],
  timestamps: [0, 30, 60]
};
const flow = {
  title: "请求",
  nodes: ["浏览器", "服务器", "缓存"],
  steps: [
    { label: "发送", detail: "访问服务器", path: [0, 1] },
    { label: "命中", detail: "读取缓存", path: [1, 2], timestamp: 125 }
  ]
};
const previousHost = widgetHost;
const fence = (kind: string, data: unknown): string => `~~~biliscript-${kind}\n${JSON.stringify(data)}\n~~~`;
function root(): HTMLElement {
  const view = document.getElementById("biliscript-reading-view");
  assert.isNotNull(view);
  return view;
}
function display(raw: string): void {
  root().innerHTML = renderMarkdown(raw);
  hydrateMarkdownContent(root());
}
function press(target: Element, key: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="biliscript-reading-view"></div>';
  vi.stubGlobal("IntersectionObserver", undefined);
  setWidgetHost(undefined);
});

afterEach(() => {
  resetChatSessionState();
  resetWidgetBridgeForTests();
  setWidgetHost(previousHost);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("扩展仅在当前原片、可靠时间轴和视频时长内显示图表跳转", () => {
  installDesktopReaderWidgets();
  const clip = {
    bvid: "BV1Q9HE6SEYx", cid: "123", videoDuration: 45,
    subtitleBody: [{ from: 0, to: 40, content: "可靠时间轴" }]
  };
  applyLiveContextSnapshot(clip);
  applyContextSnapshot(clip);
  const visible = () => root().querySelectorAll(".biliscript-nw-ts-btn:not([hidden])");
  display(fence("chart", chart));
  expect(visible()).toHaveLength(1);
  press(root().querySelectorAll('[role="slider"]').item(0), "End");
  expect(visible()).toHaveLength(0);
  applyContextSnapshot({ ...clip, timestampsReliable: false });
  display(fence("chart", chart));
  expect(visible()).toHaveLength(0);
  applyContextSnapshot({ ...clip, cid: "456" });
  display(fence("chart", chart));
  expect(visible()).toHaveLength(0);
});

it("图表闭合即可选列，空项不连线，隐藏系列和步骤选择在流式结束后仍各自保留", async () => {
  const renderer = createChatStreamRenderer({ messages: root(), getTimestampNavDeps: () => ({}) });
  const turn = renderer.messageArea.appendAssistantMessage();
  turn.appendToken(fence("chart", chart));
  const plots = () => root().querySelectorAll<HTMLElement>('[role="slider"]');
  await vi.waitFor(() => expect(plots()).toHaveLength(1));
  press(plots().item(0), "ArrowRight");
  expect(plots().item(0).getAttribute("aria-valuetext")).toContain("回复 缺失");
  expect(plots().item(0).querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  root().querySelector<HTMLButtonElement>('button[aria-label="基准"]')?.click();
  turn.appendToken("\n" + fence("chart", chart) + "\n" + fence("flow", flow));
  await vi.waitFor(() => expect(root().querySelector(".biliscript-nw-next")).not.toBeNull());
  root().querySelector<HTMLButtonElement>(".biliscript-nw-next")?.click();
  turn.finish();
  expect(plots().item(0).getAttribute("aria-valuetext")).toBe("乙，请求 4次，回复 缺失");
  expect(plots().item(1).getAttribute("aria-valuetext")).toBe("甲，请求 2次，回复 1次，基准 3次");
  expect(root().querySelector('[aria-current="step"]')?.textContent).toBe("缓存");
  expect(root().querySelector(".biliscript-nw-detail")?.textContent).toBe("读取缓存");
});

it("隐藏堆叠系列后，正负柱都回到各自零基线，读数保持原始值", () => {
  display(fence("chart", {
    title: "收支", x: ["甲", "乙"], stacked: true,
    series: [
      { type: "bar", name: "固定", values: [2, -2] },
      { type: "bar", name: "浮动", values: [3, -3] }
    ]
  }));
  const bars = () => root().querySelectorAll<SVGRectElement>(".biliscript-nw-plot rect");
  const height = (index: number) => parseFloat(bars().item(index).getAttribute("height") ?? "");
  const top = (index: number) => parseFloat(bars().item(index).getAttribute("y") ?? "");
  const baseline = top(1);
  expect(top(2) + height(2)).toBeCloseTo(top(0));
  expect(top(3)).toBeCloseTo(top(1) + height(1));
  root().querySelector<HTMLButtonElement>('button[aria-label="固定"]')?.click();
  expect(bars()).toHaveLength(2);
  expect(top(0) + height(0)).toBeCloseTo(baseline);
  expect(top(1)).toBeCloseTo(baseline);
  expect(root().querySelector(".biliscript-nw-readout")?.textContent).toContain("浮动3");
});

it("切换预设不触发播放，时间轴失效后点击旧的时间按钮也不跳播", () => {
  const seek = vi.fn(() => true);
  setWidgetHost({ canSeekDiagram: () => true, seek });
  display(fence("chart", chart) + "\n" + fence("flow", { ...flow, parameter: "请求阶段" }));
  const slider = root().querySelector<HTMLInputElement>("input[type=range]");
  assert.isNotNull(slider);
  slider.value = "1";
  slider.dispatchEvent(new Event("input"));
  expect(slider.getAttribute("aria-valuetext")).toBe("命中");
  expect(seek).not.toHaveBeenCalled();
  const buttons = root().querySelectorAll<HTMLButtonElement>(".biliscript-nw-ts-btn");
  buttons.item(0).click();
  expect(seek).toHaveBeenCalledWith(0);
  expect(buttons.item(1).hidden).toBe(false);
  setWidgetHost({ canSeekDiagram: () => false, seek });
  buttons.item(1).click();
  expect(seek).toHaveBeenCalledTimes(1);
  expect(buttons.item(1).hidden).toBe(true);
});

it("没有视频宿主时保留图表阅读和键盘选择，隐藏跳转，并将标签按纯文本显示", () => {
  display(fence("chart", { ...chart, sample: true, title: "<img src=x>" }));
  expect(root().querySelector("img")).toBeNull();
  expect(root().querySelector(".biliscript-nw-title")?.textContent).toBe("<img src=x>");
  expect(root().querySelector(".biliscript-nw-caption")?.textContent).toContain("示例数据");
  const plot = root().querySelector('[role="slider"]');
  assert.isNotNull(plot);
  press(plot, "End");
  expect(plot.getAttribute("aria-valuetext")).toContain("丙，请求 5次");
  expect(root().querySelector(".biliscript-nw-ts-btn:not([hidden])")).toBeNull();
});
