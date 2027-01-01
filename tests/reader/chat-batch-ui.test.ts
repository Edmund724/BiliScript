// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import {
  buildChatBatchBarHtml,
  buildChatBatchMenuItemHtml,
  buildChatBatchPopoverHtml,
  createChatBatchUi
} from "@biliscript/reader/views/chat-batch-ui";
import { createChatSurfaceStack } from "@biliscript/reader/views/chat-popovers";
import { ids } from "@biliscript/reader/shared/dom-ids";

afterEach(() => {
  document.body.innerHTML = "";
});

function mountBatchUi(overrides: Partial<Parameters<typeof createChatBatchUi>[0]> = {}) {
  document.body.innerHTML = `
    <div id="host">
      ${buildChatBatchMenuItemHtml()}
      ${buildChatBatchPopoverHtml()}
      ${buildChatBatchBarHtml()}
    </div>
  `;
  const triggerBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
  const popoverEl = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
  const barEl = document.getElementById(ids.readingChatBatchBar) as HTMLElement;
  const surfaceStack = createChatSurfaceStack();
  const callbacks = {
    onRetry: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onStop: vi.fn(),
    onDismissSummary: vi.fn(),
    onSelectItem: vi.fn()
  };
  const ui = createChatBatchUi({
    triggerBtn,
    popoverEl,
    barEl,
    surfaceStack,
    getDefaultPrompt: () => "默认一键总结提示词",
    background: { getBatchVideo: () => video, loadDirectory: async () => parts, onStartBackground: vi.fn() },
    ...callbacks,
    ...overrides
  });
  ui.bind();
  return { triggerBtn, popoverEl, barEl, surfaceStack, callbacks, ui };
}

const video = { bvid: "BV1one000001", pageIndex: 2, cid: "102", mid: "41", url: "https://www.bilibili.com/video/BV1one000001?p=2" };
const parts = ["原理", "示例", "原理进阶", "练习", "受限"].map((title, index) => ({
  bvid: video.bvid, aid: "10", cid: String(index + 101), duration: 90, title,
  index: index + 1, pageIndex: index + 1, blocked: index === 4,
  ...(index === 2 ? { existingSummaryId: "saved" } : {})
}));

const snapshot: BatchSummarySnapshot = {
  background: { id: "queue", total: 2, waiting: [] }, currentItem: null, status: "paused",
  items: [], processedCount: 0, successCount: 0, failedCount: 0, skippedCount: 0, stopReason: null
};

describe("批量总结选集和进度", () => {
  it("课程仅显示课时，默认选择当前课时，从当前开始时跳过受限项", async () => {
    const loadDirectory = vi.fn(async () => parts.map(part => ({ ...part, bvid: "cheese~" + part.index })));
    const start = vi.fn();
    const { triggerBtn, popoverEl, ui } = mountBatchUi({
      background: {
        getBatchVideo: () => ({ ...video, bvid: "cheese~2", url: "https://www.bilibili.com/cheese/play/ep2" }),
        loadDirectory, onStartBackground: start
      }
    });
    triggerBtn.click();
    await vi.waitFor(() => expect(popoverEl.querySelector<HTMLInputElement>('[data-batch-part="1"]')?.checked).toBe(true));
    expect(loadDirectory).toHaveBeenCalledWith({ kind: "cheese", epId: "2" }, expect.any(AbortSignal));
    expect(popoverEl.querySelector("[data-batch-source]")).toBeNull();
    expect(popoverEl.textContent).toContain("第 2 课");
    popoverEl.querySelector<HTMLButtonElement>("[data-batch-from]")!.click();
    const submit = popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="start"]')!;
    expect(submit.textContent).toBe("后台总结 2 课");
    submit.click();
    expect(start).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ index: 2 }), expect.objectContaining({ index: 3 }), expect.objectContaining({ index: 4 })
    ]);
    ui.dispose();
  });

  it("按标题筛选并批选，保留未命中的当前分 P，按目录顺序提交后台", async () => {
    const onStartBackground = vi.fn(async () => {});
    const { triggerBtn, popoverEl, ui } = mountBatchUi({
      background: { getBatchVideo: () => video, loadDirectory: async () => parts, onStartBackground }
    });
    triggerBtn.click();
    const query = <T extends HTMLElement>(selector: string) => popoverEl.querySelector<T>(selector)!;
    await vi.waitFor(() => expect(query<HTMLInputElement>('[data-batch-part="1"]').checked).toBe(true));
    expect(query<HTMLInputElement>('[data-batch-part="4"]').disabled).toBe(true);
    const search = query<HTMLInputElement>("[data-batch-search]");
    search.value = "原理";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    query("[data-batch-all]").click();
    expect(query("[data-batch-count]").textContent).toContain("已选 3/5 集 · 4:30");
    const start = query<HTMLButtonElement>('[data-batch-form-action="start"]');
    expect(start.textContent).toBe("后台总结 2 集");
    start.click();
    await vi.waitFor(() => expect(popoverEl.hidden).toBe(true));
    expect(onStartBackground).toHaveBeenCalledWith(
      expect.objectContaining({ existingSummaryPolicy: "skip" }),
      parts.slice(0, 3)
    );
    ui.dispose();
  });

  it("切换合集和系列后中止旧目录，拒绝迟到结果和错误的系列链接，换链接时清空旧选择", async () => {
    const stale = Promise.resolve(parts);
    const loadDirectory = vi.fn().mockResolvedValueOnce(parts).mockReturnValueOnce(stale).mockResolvedValueOnce(parts);
    const { triggerBtn, popoverEl, ui } = mountBatchUi({
      background: { getBatchVideo: () => video, loadDirectory, onStartBackground: vi.fn() }
    });
    triggerBtn.click();
    popoverEl.querySelector<HTMLButtonElement>('[data-batch-source="season"]')!.click();
    popoverEl.querySelector<HTMLButtonElement>('[data-batch-source="series"]')!.click();
    expect(loadDirectory.mock.calls[1]?.[1].aborted).toBe(true);
    await stale;
    expect(popoverEl.querySelector("[data-batch-part]")).toBeNull();
    const series = popoverEl.querySelector<HTMLInputElement>("[data-batch-series]")!;
    const read = popoverEl.querySelector<HTMLButtonElement>("[data-batch-read]")!;
    series.value = "https://space.bilibili.com/42/lists/54?type=season";
    read.click();
    expect(loadDirectory).toHaveBeenCalledTimes(2);
    series.value = "https://space.bilibili.com/42/lists/54?type=series";
    read.click();
    expect(loadDirectory).toHaveBeenLastCalledWith({ kind: "series", mid: "42", seriesId: "54" }, expect.any(AbortSignal));
    await vi.waitFor(() => expect(popoverEl.querySelectorAll("[data-batch-part]")).toHaveLength(5));
    series.value = "55";
    series.dispatchEvent(new Event("input", { bubbles: true }));
    expect(popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="start"]')!.disabled).toBe(true);
    ui.dispose();
  });

  it("后台进度可展开并确认继续，等待项与无对话项不触发跳转", () => {
    const { ui, callbacks, barEl } = mountBatchUi();
    ui.render({
      ...snapshot, processedCount: 1, skippedCount: 1,
      items: [{ title: "示例", url: video.url, outcome: "skipped", reason: "没有字幕" }],
      background: { id: "queue", total: 2, confirmation: "继续可能计费", waiting: ["原理进阶"] }
    });
    expect(barEl.textContent).toContain("继续可能计费");
    expect(barEl.textContent).not.toContain("后台 ");
    expect(barEl.textContent).toContain("1 / 2 · 等待确认");
    const details = barEl.querySelector<HTMLElement>(".chat-batch-bar-details")!;
    expect(details.dataset.expanded).toBe("false");
    expect(details.inert).toBe(true);
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="details"]')!.click();
    expect(details.dataset.expanded).toBe("true");
    expect(details.inert).toBe(false);
    expect(barEl.textContent).toContain("原理进阶");
    barEl.querySelector<HTMLButtonElement>("[data-batch-item-index]")!.click();
    expect(callbacks.onSelectItem).not.toHaveBeenCalled();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="resume"]')!.click();
    expect(callbacks.onResume).toHaveBeenCalledOnce();
    ui.dispose();
  });

  it("提交临时提示词、覆盖策略和跳过选项，重置后恢复默认", async () => {
    const start = vi.fn();
    const { triggerBtn, popoverEl, ui } = mountBatchUi({
      background: { getBatchVideo: () => video, loadDirectory: async () => parts, onStartBackground: start }
    });
    triggerBtn.click();
    const policy = popoverEl.querySelector<HTMLSelectElement>('[data-batch-field="existingSummaryPolicy"]')!;
    const prompt = popoverEl.querySelector<HTMLTextAreaElement>('[data-batch-field="prompt"]')!;
    const skip = popoverEl.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!;
    const submit = popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="start"]')!;
    await vi.waitFor(() => expect(submit.disabled).toBe(false));
    prompt.value = "临时提示词";
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    policy.value = "overwrite";
    skip.checked = true;
    submit.click();
    await vi.waitFor(() => expect(popoverEl.hidden).toBe(true));
    expect(start).toHaveBeenCalledWith({
      prompt: "临时提示词", existingSummaryPolicy: "overwrite", skipNoSubtitle: true
    }, [parts[1]]);
    triggerBtn.click();
    popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="reset"]')!.click();
    expect(prompt.value).toBe("默认一键总结提示词");
    expect(policy.value).toBe("skip");
    expect(skip.checked).toBe(false);
    ui.dispose();
  });

  it("已有总结时策略使用自定义下拉而非原生 select，选中与重置同步显示", () => {
    const { triggerBtn, popoverEl, ui } = mountBatchUi();
    triggerBtn.click();

    const policyEl = popoverEl.querySelector<HTMLSelectElement>('[data-batch-field="existingSummaryPolicy"]')!;
    const wrapper = policyEl.closest<HTMLElement>(".custom-select-wrapper")!;
    expect(wrapper).not.toBeNull();
    expect(policyEl.dataset.customSelectInitialized).toBe("1");
    expect(policyEl.style.display).toBe("none");
    const trigger = wrapper.querySelector<HTMLButtonElement>(".custom-select-trigger")!;
    expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("跳过");

    trigger.click();
    const option = wrapper.querySelector<HTMLElement>('.custom-select-option[data-value="regenerate"]')!;
    option.click();
    expect(policyEl.value).toBe("regenerate");
    expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("重新生成（保留旧对话）");

    popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="reset"]')!.click();
    expect(policyEl.value).toBe("skip");
    expect(trigger.querySelector(".custom-select-value")?.textContent).toBe("跳过");
    ui.dispose();
  });

  it("点击停止或重试时先在面板内确认，取消不执行，确认后才触发回调", () => {
    const { barEl, callbacks, ui } = mountBatchUi();
    ui.render({
      ...snapshot, status: "running", processedCount: 1,
      currentItem: { title: "第一课", url: video.url, stage: "transcribing" },
      background: { id: "queue", total: 2, waiting: ["第二课"] }
    });
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="stop"]')!.click();
    expect(callbacks.onStop).not.toHaveBeenCalled();
    expect(barEl.querySelector(".chat-batch-confirm")).not.toBeNull();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="confirm-cancel"]')!.click();
    expect(barEl.querySelector(".chat-batch-confirm")).toBeNull();
    expect(callbacks.onStop).not.toHaveBeenCalled();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="stop"]')!.click();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="confirm-ok"]')!.click();
    expect(callbacks.onStop).toHaveBeenCalledOnce();
    ui.dispose();
  });

  it("展开结果后可重试失败项（经面板内确认）、打开已保存的对话", () => {
    const { barEl, callbacks, ui } = mountBatchUi();
    ui.render({
      ...snapshot, status: "completed", stopReason: "queue-complete",
      processedCount: 2, successCount: 1, failedCount: 1,
      items: [
        { title: "第一课", url: video.url, outcome: "failed", reason: "语音转写失败" },
        { title: "第二课", url: video.url, outcome: "success", conversationId: "conv-2" }
      ]
    });
    expect(barEl.textContent).toContain("成功 1 · 跳过 0 · 失败 1");
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="details"]')!.click();
    expect(barEl.textContent).toContain("语音转写失败");
    barEl.querySelector<HTMLButtonElement>('[data-batch-retry="0"]')!.click();
    expect(callbacks.onRetry).not.toHaveBeenCalled();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="confirm-ok"]')!.click();
    expect(callbacks.onRetry).toHaveBeenCalledWith([0]);
    barEl.querySelector<HTMLButtonElement>('[data-batch-item-index="1"]')!.click();
    expect(callbacks.onSelectItem).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "conv-2" }));
    ui.dispose();
  });

  it("稍后再看页面打开批量总结时关闭更多菜单并直接进入稍后再看列表", () => {
    const onPickCollection = vi.fn();
    const { triggerBtn, popoverEl, surfaceStack, ui } = mountBatchUi({
      onPickCollection,
      background: {
        getBatchVideo: () => ({ ...video, url: "https://www.bilibili.com/list/watchlater?oid=123" }),
        loadDirectory: async () => parts,
        onStartBackground: vi.fn()
      }
    });
    const moreMenu = document.createElement("div");
    surfaceStack.register({ id: "more", kind: "popover", element: moreMenu, escPriority: 20 });
    surfaceStack.open("more");

    triggerBtn.click();
    expect(onPickCollection).toHaveBeenCalledWith("watchlater");
    expect(popoverEl.hidden).toBe(true);
    expect(moreMenu.hidden).toBe(true);
    ui.dispose();
  });

  it("批量总结浮层高度按锚点顶部到阅读区底部计算，不被全高锚点夹死为 120px", () => {
    const originalRO = window.ResizeObserver;
    window.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      const { triggerBtn, popoverEl, ui } = mountBatchUi();
      const reader = document.createElement("div");
      reader.id = ids.readingView;
      const anchor = document.createElement("div");
      anchor.append(popoverEl);
      reader.append(anchor);
      document.body.append(reader);
      vi.spyOn(reader, "getBoundingClientRect").mockReturnValue({
        top: 0, bottom: 720, left: 0, right: 400, width: 400, height: 720, x: 0, y: 0, toJSON() {}
      });
      vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue({
        top: 64, bottom: 704, left: 0, right: 400, width: 400, height: 640, x: 0, y: 64, toJSON() {}
      });

      triggerBtn.click();
      expect(popoverEl.style.getPropertyValue("--batch-available-height")).toBe("640px");
      ui.dispose();
    } finally {
      window.ResizeObserver = originalRO;
    }
  });
});
