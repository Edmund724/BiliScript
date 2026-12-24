import { resolveCreationDocument } from "@biliscript/reader/shared/cross-doc";
import { GRAPHIC_TOOLS_CLASS } from "@biliscript/reader/ui/graphic-card-shell";
import type { WidgetParameters } from "./widget-protocol.js";

type WidgetFollowUp = (block: Element, quote: string, repair: boolean) => void;
let followUp: WidgetFollowUp | undefined;

const parameters = new WeakMap<Element, WidgetParameters>();

export function setWidgetFollowUpHandler(handler: WidgetFollowUp): void {
  followUp = handler;
}

export function getWidgetParameters(block: Element): WidgetParameters {
  return parameters.get(block) ?? {};
}

function quoteData(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function setWidgetParameters(block: Element, state: WidgetParameters): void {
  parameters.set(block, state);
  const tools = block.querySelector(`:scope > .${GRAPHIC_TOOLS_CLASS}`);
  if (!tools || !followUp) return;
  const existing = tools.querySelector(".biliscript-widget-quote");
  if (!Object.keys(state).length) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const quote = resolveCreationDocument(block).createElement("button");
  quote.type = "button";
  quote.className = "biliscript-widget-quote";
  quote.textContent = "引用当前参数";
  quote.addEventListener("click", () => {
    followUp?.(block, "交互工具当前参数\n" + quoteData(getWidgetParameters(block)), false);
  });
  tools.prepend(quote);
}

export function addWidgetRepair(block: Element, notice: HTMLElement, reason: string): void {
  if (!followUp) return;
  const button = resolveCreationDocument(block).createElement("button");
  button.type = "button";
  button.className = "biliscript-widget-repair";
  button.textContent = "请 AI 修复";
  button.addEventListener("click", () => {
    followUp?.(block, "交互工具诊断信息\n" + quoteData(reason), true);
  });
  notice.append(button);
}

export function updateWidgetLayoutNotice(block: Element, overflowX: boolean, tooTall: boolean): void {
  const existing = block.querySelector<HTMLElement>(":scope > .biliscript-widget-layout");
  const reason = overflowX ? "内容超出可用宽度" : tooTall ? "内容超出工具显示高度" : "";
  if (!reason) {
    existing?.remove();
    return;
  }
  if (existing?.dataset.reason === reason) return;
  const notice = existing ?? resolveCreationDocument(block).createElement("div");
  notice.className = "biliscript-widget-layout";
  notice.dataset.reason = reason;
  notice.setAttribute("role", "status");
  notice.textContent = reason + (overflowX ? "，可放大查看。" : "，可在工具内滚动查看。");
  addWidgetRepair(block, notice, reason);
  if (!existing) block.append(notice);
}
