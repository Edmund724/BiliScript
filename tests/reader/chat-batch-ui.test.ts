// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBatchSummaryStateMachine } from "@biliscript/core/ai/batch-summary";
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
    onStart: vi.fn(),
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
    ...callbacks,
    ...overrides
  });
  ui.bind();
  return { triggerBtn, popoverEl, barEl, surfaceStack, callbacks, ui };
}

describe("chat-batch-ui 配置浮层、进度条与可点击汇总清单", () => {
  const video = { bvid: "BV1one000001", pageIndex: 2, cid: "102", mid: "41", url: "https://www.bilibili.com/video/BV1one000001?p=2" };
  const parts = ["原理", "示例", "原理进阶", "练习", "受限"].map((title, index) => ({
    bvid: video.bvid, aid: "10", cid: String(index + 101), duration: 90, title,
    index: index + 1, pageIndex: index + 1, blocked: index === 4,
    ...(index === 2 ? { existingSummaryId: "saved" } : {})
  }));

  it("前台回复中可按标题筛选并批选，保留未命中的当前分 P，按目录顺序提交后台", async () => {
    const onStartBackground = vi.fn(async () => {});
    const { triggerBtn, popoverEl, callbacks, ui } = mountBatchUi({
      isBusy: () => true,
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
      expect.objectContaining({ maxCount: null, stopBvid: null, existingSummaryPolicy: "skip" }),
      parts.slice(0, 3)
    );
    expect(callbacks.onStart).not.toHaveBeenCalled();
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
    const machine = createBatchSummaryStateMachine({
      prompt: "总结", maxCount: null, stopBvid: null, existingSummaryPolicy: "skip", skipNoSubtitle: true
    });
    machine.beginVideo({ ...video, title: "示例" });
    machine.recordOutcome({ outcome: "skipped", reason: "没有字幕" });
    machine.pause();
    ui.render({
      ...machine.getSnapshot(),
      background: { id: "queue", total: 2, confirmation: "继续可能计费", waiting: ["原理进阶"] }
    });
    expect(barEl.textContent).toContain("继续可能计费");
    expect(barEl.textContent).not.toContain("原理进阶");
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="details"]')!.click();
    expect(barEl.textContent).toContain("原理进阶");
    barEl.querySelector<HTMLButtonElement>("[data-batch-item-index]")!.click();
    expect(callbacks.onSelectItem).not.toHaveBeenCalled();
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="resume"]')!.click();
    expect(callbacks.onResume).toHaveBeenCalledOnce();
    ui.dispose();
  });

  it("打开浮层预填默认提示词，校验非法截止 BV 与次数上限，提交回传配置且不改写默认提示词源", () => {
    const defaultPrompt = "全局一键总结提示词";
    const { triggerBtn, popoverEl, callbacks, ui } = mountBatchUi({
      getDefaultPrompt: () => defaultPrompt
    });

    triggerBtn.click();
    expect(popoverEl.hidden).toBe(false);
    const policyEl = popoverEl.querySelector<HTMLSelectElement>('[data-batch-field="existingSummaryPolicy"]')!;
    expect([...policyEl.options].map((option) => [option.value, option.textContent])).toEqual([
      ["skip", "跳过"],
      ["regenerate", "重新生成（保留旧对话）"],
      ["overwrite", "覆盖旧总结（保留追问对话）"]
    ]);
    expect(policyEl.value).toBe("skip");
    const promptEl = popoverEl.querySelector<HTMLTextAreaElement>('[data-batch-field="prompt"]')!;
    const maxCountEl = popoverEl.querySelector<HTMLInputElement>('[data-batch-field="maxCount"]')!;
    const stopBvidEl = popoverEl.querySelector<HTMLInputElement>('[data-batch-field="stopBvid"]')!;
    const skipNoSubEl = popoverEl.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!;
    const form = popoverEl.querySelector<HTMLFormElement>(".chat-batch-form")!;
    const errorEl = popoverEl.querySelector<HTMLElement>(".chat-batch-error")!;

    expect(promptEl.value).toBe(defaultPrompt);
    expect(skipNoSubEl.checked).toBe(false);

    stopBvidEl.value = "invalid-bv";
    form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    expect(callbacks.onStart).not.toHaveBeenCalled();
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toContain("BV");

    promptEl.value = "当次临时改写提示词";
    promptEl.dispatchEvent(new Event("input", { bubbles: true }));
    maxCountEl.value = "5";
    stopBvidEl.value = "BV1Target0001";
    policyEl.value = "overwrite";
    skipNoSubEl.checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));

    expect(popoverEl.hidden).toBe(true);
    expect(callbacks.onStart).toHaveBeenCalledWith({
      prompt: "当次临时改写提示词",
      maxCount: 5,
      stopBvid: "BV1Target0001",
      existingSummaryPolicy: "overwrite",
      skipNoSubtitle: true
    });

    triggerBtn.click();
    popoverEl.querySelector<HTMLButtonElement>('[data-batch-form-action="reset"]')!.click();
    expect(promptEl.value).toBe(defaultPrompt);
    expect(maxCountEl.value).toBe("");
    expect(stopBvidEl.value).toBe("");
    expect(policyEl.value).toBe("skip");
    expect(skipNoSubEl.checked).toBe(false);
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

  it("运行和暂停时只显示进度与阶段，结束后在可跳转的汇总清单中显示片名", () => {
    const { triggerBtn, barEl, callbacks, ui } = mountBatchUi();
    const status = () => barEl.querySelector<HTMLElement>('[role="status"]')!;
    const machine = createBatchSummaryStateMachine({
      prompt: "总结",
      maxCount: 3,
      stopBvid: null,
      existingSummaryPolicy: "skip",
      skipNoSubtitle: false
    });

    machine.beginVideo(
      { bvid: "BV1one000001", pageIndex: 1, title: "第一期视频", url: "https://www.bilibili.com/video/BV1one000001/" },
      "summarizing"
    );
    ui.render(machine.getSnapshot());
    expect(barEl.hidden).toBe(false);
    expect(barEl.dataset.stage).toBe("summarizing");
    expect(triggerBtn.classList.contains("is-batch-active")).toBe(true);
    expect(status().textContent.trim()).toBe("已完成 0/3 · 总结中");

    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="pause"]')!.click();
    expect(callbacks.onPause).toHaveBeenCalledTimes(1);

    machine.pause();
    ui.render(machine.getSnapshot());
    expect(status().textContent.trim()).toBe("已完成 0/3 · 已暂停");
    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="resume"]')!.click();
    expect(callbacks.onResume).toHaveBeenCalledTimes(1);

    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="stop"]')!.click();
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);

    machine.resume();
    machine.recordOutcome({ outcome: "failed", reason: "语音转写失败" });
    machine.beginVideo(
      {
        bvid: "BV1two000002",
        pageIndex: 2,
        title: "第二期视频",
        url: "https://www.bilibili.com/video/BV1two000002/?p=2"
      },
      "summarizing"
    );
    ui.render(machine.getSnapshot());
    expect(status().textContent.trim()).toBe("已完成 1/3 · 总结中");
    expect(status().title).toBe("已完成 1/3 · 成功 0 · 失败 1");

    machine.recordOutcome({ outcome: "skipped", reason: "已有总结已跳过" });
    machine.beginVideo(
      {
        bvid: "BV1thr000003",
        pageIndex: 1,
        title: "第三期视频",
        url: "https://www.bilibili.com/video/BV1thr000003/"
      },
      "summarizing"
    );
    ui.render(machine.getSnapshot());
    expect(status().title).toBe("已完成 1/3 · 成功 0 · 跳过 1 · 失败 1");

    machine.recordOutcome({ outcome: "success", conversationId: "conv-3" });
    machine.setStage("advancing");
    ui.render(machine.getSnapshot());
    expect(status().textContent.trim()).toBe("已完成 2/3 · 切换下一集");
    expect(barEl.querySelector('[title*="第三期视频"]')).toBeNull();
    expect(barEl.querySelector('[data-batch-bar-action="pause"]')).not.toBeNull();
    expect(barEl.querySelector('[data-batch-bar-action="stop"]')).not.toBeNull();

    ui.render(machine.finish("no-next-video"));

    expect(triggerBtn.classList.contains("is-batch-active")).toBe(false);
    expect(barEl.dataset.stage).toBeUndefined();
    expect(barEl.textContent).toContain("已到列表末尾（无下一集）");
    expect(barEl.textContent).toContain("成功 1 · 跳过 1 · 失败 1");
    const items = barEl.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item");
    expect(items).toHaveLength(3);
    expect(items[1]!.textContent).toContain("第二期视频 · P2");
    expect(items[0]!.textContent).toContain("语音转写失败");
    barEl.querySelector<HTMLButtonElement>('[data-batch-retry="0"]')!.click();
    expect(callbacks.onRetry).toHaveBeenCalledWith([0]);
    expect(callbacks.onSelectItem).not.toHaveBeenCalled();

    items[1]!.click();
    expect(callbacks.onSelectItem).toHaveBeenCalledWith(
      expect.objectContaining({
        bvid: "BV1two000002",
        pageIndex: 2,
        outcome: "skipped"
      })
    );

    barEl.querySelector<HTMLButtonElement>('[data-batch-bar-action="dismiss"]')!.click();
    expect(callbacks.onDismissSummary).toHaveBeenCalledTimes(1);
    ui.dispose();
  });
});
