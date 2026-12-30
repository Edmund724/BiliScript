import { resolveCreationDocument } from "@biliscript/reader/shared/cross-doc";
import { GRAPHIC_TOOLS_CLASS } from "@biliscript/reader/ui/graphic-card-shell";
import type { WidgetParameters } from "./widget-protocol.js";

type WidgetFollowUp = (block: Element, quote: string, repair: boolean) => void;
let followUp: WidgetFollowUp | undefined;

const parameters = new WeakMap<Element, WidgetParameters>();

export function setWidgetFollowUpHandler(handler: WidgetFollowUp | undefined): void {
  followUp = handler;
}

export function hasWidgetFollowUpHandler(): boolean {
  return Boolean(followUp);
}

export function getWidgetParameters(block: Element): WidgetParameters {
  return parameters.get(block) ?? {};
}

function quoteData(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function quoteWidgetStateParameters(block: Element, state: WidgetParameters): boolean {
  if (!followUp || !Object.keys(state).length) return false;
  followUp(block, "交互工具当前参数\n" + quoteData(state), false);
  return true;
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

export interface WidgetLayoutNoticeOptions {
  inlineClamped?: boolean;
  onExpand?: (trigger: HTMLButtonElement) => void;
}

export function updateWidgetLayoutNotice(
  block: Element,
  overflowX: boolean,
  tooTall: boolean,
  options: WidgetLayoutNoticeOptions = {}
): void {
  const inlineClamped = options.inlineClamped === true;
  const onExpand = options.onExpand;
  const existing = block.querySelector<HTMLElement>(":scope > .biliscript-widget-layout");
  const reason = overflowX
    ? (inlineClamped ? "内容超出可用宽度与内联高度" : "内容超出可用宽度")
    : tooTall
      ? "内容超出工具显示高度"
      : inlineClamped
        ? "内容超出内联显示高度"
        : "";
  if (!reason) {
    existing?.remove();
    return;
  }
  const showExpand = Boolean(onExpand && (inlineClamped || overflowX));
  const stateKey = `${reason}|${showExpand ? "1" : "0"}`;
  if (existing?.dataset.reason === reason && existing.dataset.stateKey === stateKey) return;
  const doc = resolveCreationDocument(block);
  const notice = existing ?? doc.createElement("div");
  notice.className = "biliscript-widget-layout";
  notice.dataset.reason = reason;
  notice.dataset.stateKey = stateKey;
  notice.setAttribute("role", "status");
  const label = doc.createElement("span");
  label.className = "biliscript-widget-layout-text";
  label.textContent = inlineClamped
    ? (overflowX ? "内容超出可用宽度且较高，已收起。" : "内容较高，已收起显示。")
    : tooTall
      ? "内容超出工具显示高度，可在工具内滚动查看。"
      : "内容超出可用宽度，可放大查看。";
  notice.replaceChildren(label);
  const actions = doc.createElement("div");
  actions.className = "biliscript-widget-layout-actions";
  if (showExpand && onExpand) {
    const expandBtn = doc.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "biliscript-widget-expand-cta";
    expandBtn.textContent = "放大查看";
    expandBtn.setAttribute("aria-haspopup", "dialog");
    expandBtn.addEventListener("click", () => onExpand(expandBtn));
    actions.append(expandBtn);
  }
  addWidgetRepair(block, actions, reason);
  if (actions.childNodes.length) notice.append(actions);
  if (!existing) block.append(notice);
}
