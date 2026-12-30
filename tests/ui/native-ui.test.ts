import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDesktopReaderWidgets } from "../../apps/extension/src/ui/desktop-widgets.js";
import { setWidgetFollowUpHandler } from "../../apps/extension/src/ui/widget-actions.js";
import { resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import {
  createMarkdownStreamSession,
  hydrateMarkdownContent,
  NATIVE_WIDGET_BLOCK_ATTR,
  NATIVE_WIDGET_KIND_ATTR,
  renderMarkdown
} from "@biliscript/reader/ui/markdown";
import { resetNativeWidgetsForTests } from "@biliscript/reader/ui/native-widget-render";
import { setWidgetHost } from "@biliscript/reader/ui/widget-player";
import { resetModuleState } from "../setup.js";

function makeBudgetUiMarkdown(extraMetric = false): string {
  const body: unknown[] = [
    {
      type: "section",
      title: "参数设置",
      subtitle: "实时联动",
      children: [
        { type: "slider", id: "total", bind: "total", label: "月预算", min: 1000, max: 10000, step: 500, unit: "元" },
        { type: "toggle", id: "tax", bind: "includeTax", label: "包含税费", description: "按 10% 估算" },
        {
          type: "select",
          id: "mode",
          bind: "mode",
          label: "策略",
          options: [
            { value: "steady", label: "稳健" },
            { value: "fast", label: "进取" }
          ]
        },
        {
          type: "checklist",
          id: "checks",
          bind: "checks",
          label: "核对清单",
          items: [
            { id: "c1", label: "核对房租", detail: "固定支出" },
            { id: "c2", label: "核对餐费" }
          ]
        }
      ]
    },
    {
      type: "grid",
      columns: 2,
      children: [
        {
          type: "metric",
          label: "税后总额",
          expr: "includeTax ? round(total * 1.1) : total",
          unit: "元",
          tone: "accent"
        },
        {
          type: "metric",
          label: "异常降级",
          expr: "total / 0"
        },
        ...(extraMetric
          ? [{ type: "metric", label: "策略加成", expr: 'mode == "fast" ? total * 2 : total', unit: "元" }]
          : [])
      ]
    },
    {
      type: "progress",
      label: "清单进度",
      expr: "checks",
      max: 2
    },
    {
      type: "row",
      justify: "between",
      children: [
        { type: "badge", label: "模式", expr: 'mode == "fast" ? "进取型" : "稳健型"', tone: "success" },
        { type: "timestamp", seconds: 90, label: "原片说明" },
        { type: "timestamp", seconds: 900, label: "超长时刻" }
      ]
    },
    {
      type: "stack",
      children: [
        { type: "text", content: "当前策略：{{mode}}，已勾 {{checks}} 项" },
        {
          type: "table",
          columns: ["项目", "金额"],
          rows: [
            ["基础预算", { expr: "total" }],
            ["含税估算", { expr: "includeTax ? round(total * 1.1) : total" }]
          ]
        }
      ]
    }
  ];

  const payload = {
    title: "月度预算工具",
    state: {
      total: { type: "number", value: 4000, min: 1000, max: 10000, step: 500 },
      includeTax: { type: "boolean", value: false },
      mode: { type: "string", value: "steady", options: ["steady", "fast"] },
      checks: { type: "checklist", value: ["c1"], options: ["c1", "c2"] }
    },
    body
  };
  return `结论：拖动下方滑块可实时测算。\n\n\`\`\`biliscript-ui\n${JSON.stringify(payload)}\n\`\`\``;
}

beforeEach(() => {
  installDesktopReaderWidgets();
  resetModuleState();
  resetChatSessionStateForTests();
  resetNativeWidgetsForTests();
  setWidgetFollowUpHandler(undefined);
  document.body.innerHTML = "";
});

afterEach(() => {
  setWidgetFollowUpHandler(undefined);
  resetNativeWidgetsForTests();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("biliscript-ui Web 渲染、交互联动与追问引用", () => {
  it("渲染 14 类原语并支持滑块、开关、下拉、清单联动重算与重置", () => {
    const container = document.createElement("div");
    container.className = "chat-msg-assistant";
    container.innerHTML = renderMarkdown(makeBudgetUiMarkdown(true));
    document.body.appendChild(container);
    hydrateMarkdownContent(container);

    const block = container.querySelector(`[${NATIVE_WIDGET_KIND_ATTR}="ui"]`);
    expect(block?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(container.querySelector(".biliscript-nw-ui-section")).not.toBeNull();
    expect(container.querySelector(".biliscript-nw-ui-grid")).not.toBeNull();
    expect(container.querySelector(".biliscript-nw-ui-row")).not.toBeNull();
    expect(container.querySelector(".biliscript-nw-ui-stack")).not.toBeNull();

    const metricValues = (): string[] =>
      Array.from(container.querySelectorAll(".biliscript-nw-ui-metric-value")).map((el) => el.textContent ?? "");
    expect(metricValues()).toEqual(["4000 元", "--", "4000 元"]);
    expect(container.querySelector(".biliscript-nw-ui-progress-value")?.textContent).toBe("50%");
    expect(container.querySelector(".biliscript-nw-ui-badge")?.textContent).toBe("稳健型");
    expect(container.querySelector(".biliscript-nw-ui-text")?.textContent).toBe("当前策略：steady，已勾 1 项");
    expect(container.querySelectorAll(".biliscript-nw-ui-table tbody tr")).toHaveLength(2);

    const slider = container.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]');
    const toggle = container.querySelector<HTMLButtonElement>('button[role="switch"][data-ui-id="tax"]');
    const trigger = container.querySelector<HTMLButtonElement>(".biliscript-nw-ui-select-field .custom-select-trigger");
    const fastOption = container.querySelector<HTMLElement>('[role="option"][data-value="fast"]');
    const secondCheck = container.querySelector<HTMLInputElement>('input[type="checkbox"][data-ui-item-id="c2"]');
    const resetBtn = container.querySelector<HTMLButtonElement>(".biliscript-nw-ui-reset");

    expect(resetBtn?.hidden).toBe(true);
    if (!slider || !toggle || !trigger || !fastOption || !secondCheck || !resetBtn) {
      throw new Error("missing interactive controls");
    }

    slider.value = "6000";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    toggle.click();
    expect(trigger.textContent).toContain("稳健");
    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fastOption.click();
    expect(trigger.textContent).toContain("进取");
    secondCheck.checked = true;
    secondCheck.dispatchEvent(new Event("change", { bubbles: true }));

    expect(metricValues()).toEqual(["6600 元", "--", "12000 元"]);
    expect(container.querySelector(".biliscript-nw-ui-progress-value")?.textContent).toBe("100%");
    expect(container.querySelector(".biliscript-nw-ui-badge")?.textContent).toBe("进取型");
    expect(container.querySelector(".biliscript-nw-ui-text")?.textContent).toBe("当前策略：fast，已勾 2 项");
    expect(container.querySelectorAll(".biliscript-nw-ui-table tbody td")[3]?.textContent).toBe("6600");
    expect(resetBtn.hidden).toBe(false);

    resetBtn.click();
    expect(trigger.textContent).toContain("稳健");
    expect(fastOption.getAttribute("aria-selected")).toBe("false");
    expect(metricValues()).toEqual(["4000 元", "--", "4000 元"]);
    expect(container.querySelector(".biliscript-nw-ui-progress-value")?.textContent).toBe("50%");
    expect(resetBtn.hidden).toBe(true);
  });

  it("timestamp 节点遵循时长越界置灰与点击跳转逻辑", async () => {
    const seekSpy = vi.fn().mockResolvedValue(true);
    setWidgetHost({
      getDiagramSeekLimit: () => 300,
      seek: seekSpy
    });
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown(makeBudgetUiMarkdown(false));
    document.body.appendChild(container);
    hydrateMarkdownContent(container);

    const tsBtns = Array.from(container.querySelectorAll<HTMLButtonElement>(".biliscript-nw-ui-ts"));
    expect(tsBtns).toHaveLength(2);
    const validBtn = tsBtns[0];
    const overBtn = tsBtns[1];
    expect(validBtn?.disabled).toBe(false);
    expect(overBtn?.disabled).toBe(true);
    expect(overBtn?.classList.contains("is-out-of-range")).toBe(true);
    expect(overBtn?.title).toContain("05:00");

    validBtn?.click();
    await Promise.resolve();
    expect(seekSpy).toHaveBeenCalledWith(90);

    overBtn?.click();
    await Promise.resolve();
    expect(seekSpy).toHaveBeenCalledTimes(1);
  });

  it("引用当前参数将修改后的快照安全回填到追问回调", () => {
    const followUpSpy = vi.fn();
    setWidgetFollowUpHandler(followUpSpy);

    const container = document.createElement("div");
    container.className = "chat-msg-assistant";
    container.innerHTML = renderMarkdown(makeBudgetUiMarkdown(false));
    document.body.appendChild(container);
    hydrateMarkdownContent(container);

    const slider = container.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]');
    if (!slider) throw new Error("missing slider");
    slider.value = "7500";
    slider.dispatchEvent(new Event("input", { bubbles: true }));

    const quoteBtn = container.querySelector<HTMLButtonElement>(".biliscript-nw-ui-quote");
    expect(quoteBtn?.textContent).toBe("引用当前参数");
    quoteBtn?.click();

    expect(followUpSpy).toHaveBeenCalledTimes(1);
    const [blockArg, quoteText, repairFlag] = followUpSpy.mock.calls[0] ?? [];
    expect(blockArg).toBe(container.querySelector(`[${NATIVE_WIDGET_KIND_ATTR}="ui"]`));
    expect(repairFlag).toBe(false);
    expect(quoteText).toContain('"total":7500');
    expect(quoteText).toContain('"checks":"c1"');
  });

  it("流式增量追加与闭合保态，replace 清空且 discard 可恢复", () => {
    const msg = document.createElement("div");
    msg.className = "chat-msg-assistant";
    const body = document.createElement("div");
    body.className = "chat-msg-assistant-body";
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    body.append(stableEl, tailEl);
    msg.appendChild(body);
    document.body.appendChild(msg);

    const session = createMarkdownStreamSession(stableEl, tailEl);
    const part1 =
      '预算测算：\n\n```biliscript-ui\n{"title":"预算","state":{"total":{"type":"number","value":3000,"min":1000,"max":10000,"step":500}},' +
      '"body":[{"type":"slider","id":"total","bind":"total","label":"月预算","min":1000,"max":10000,"step":500},';
    session.flush(`${part1}{"type":"metric","label":"未`);

    const streamSlider = body.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]');
    expect(streamSlider).not.toBeNull();
    if (!streamSlider) throw new Error("expected hydrated streaming slider");
    streamSlider.value = "8500";
    streamSlider.dispatchEvent(new Event("input", { bubbles: true }));

    const part2Delta = '完成","expr":"total * 12","unit":"元"},{"type":"text","content":"待';
    session.flush(part2Delta);

    expect(body.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("8500");
    expect(body.querySelector(".biliscript-nw-ui-metric-value")?.textContent).toBe("102000 元");

    const finalDelta = '补全"}]}\n```';
    session.flush(`${finalDelta}\n\n`);
    hydrateMarkdownContent(body);

    expect(body.querySelector(`[${NATIVE_WIDGET_KIND_ATTR}="ui"]`)?.getAttribute(NATIVE_WIDGET_BLOCK_ATTR)).toBe("done");
    expect(body.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("8500");
    expect(body.querySelector(".biliscript-nw-ui-metric-value")?.textContent).toBe("102000 元");

    const closed = `${part1}{"type":"metric","label":"未${part2Delta}${finalDelta}`;

    const messagesRoot = document.createElement("div");
    messagesRoot.appendChild(msg);
    document.body.appendChild(messagesRoot);
    const { messageArea } = createChatStreamRenderer({
      messages: messagesRoot,
      getTimestampNavDeps: () => ({})
    });

    const continued = messageArea.beginInPlaceTurn(msg, { mode: "continue", initialRaw: closed });
    continued.turn.finish({ raw: `${closed}\n\n补充说明。` });
    continued.commit();
    expect(msg.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("8500");
    expect(msg.querySelector(".biliscript-nw-ui-metric-value")?.textContent).toBe("102000 元");

    const abortedReplace = messageArea.beginInPlaceTurn(msg, { mode: "replace" });
    abortedReplace.turn.discard();
    expect(msg.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("8500");

    const failedReplace = messageArea.beginInPlaceTurn(msg, { mode: "replace" });
    failedReplace.turn.fail("network error");
    expect(msg.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("8500");

    const committedReplace = messageArea.beginInPlaceTurn(msg, { mode: "replace" });
    committedReplace.turn.finish({ raw: closed });
    committedReplace.commit();
    expect(msg.querySelector<HTMLInputElement>('input[type="range"][data-ui-id="total"]')?.value).toBe("3000");
    expect(msg.querySelector(".biliscript-nw-ui-metric-value")?.textContent).toBe("36000 元");
  });
});
