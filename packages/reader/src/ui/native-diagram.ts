import type { NativeChartData, NativeFlowData } from "@biliscript/core/ai/native-widget-schema";
import { formatPlayerClock } from "@biliscript/core/shared/video-player-control";
import { onActiveHostChange } from "../shared/active-host.js";
import { setInnerHtmlPreservingOpenerRealm } from "../shared/cross-doc.js";
import { createFocusScope } from "./focus-scope.js";
import { renderUiIcon } from "./icon-registry.js";
import { renderNativeChart } from "./native-chart.js";
import { widgetHost } from "./widget-player.js";

function expandDiagram(content: HTMLElement, title: string, trigger: HTMLButtonElement): void {
  const doc = trigger.ownerDocument;
  const host = trigger.closest("#biliscript-reading-view");
  if (!host) return;
  const dialog = doc.createElement("dialog");
  dialog.className = "biliscript-md-svg-dialog biliscript-nw-dialog";
  dialog.setAttribute("aria-label", title);
  const header = doc.createElement("header");
  header.className = "biliscript-md-svg-dialog-header";
  const heading = doc.createElement("strong");
  heading.className = "biliscript-md-svg-dialog-title";
  heading.textContent = title;
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "biliscript-md-svg-dialog-close";
  close.setAttribute("aria-label", "关闭放大视图");
  setInnerHtmlPreservingOpenerRealm(close, renderUiIcon("close"));
  header.append(heading, close);
  const body = doc.createElement("div");
  body.className = "biliscript-md-svg-dialog-body";
  dialog.append(header, body);
  host.appendChild(dialog);

  const spacer = doc.createElement("div");
  spacer.style.height = `${content.offsetHeight}px`;
  content.replaceWith(spacer);
  body.append(content);
  trigger.setAttribute("aria-expanded", "true");
  dialog.showModal();
  const scope = createFocusScope(dialog, { initialFocus: close, returnFocus: trigger, onEscape: dismiss });
  const stopWatching = onActiveHostChange(dismiss);
  const observer = new MutationObserver(() => {
    if (!spacer.isConnected || !dialog.isConnected) dismiss();
  });
  observer.observe(host, { childList: true, subtree: true });

  function dismiss(): void {
    observer.disconnect();
    stopWatching();
    dialog.removeEventListener("close", dismiss);
    spacer.replaceWith(content);
    trigger.setAttribute("aria-expanded", "false");
    if (dialog.open) dialog.close();
    dialog.remove();
    scope.dispose();
  }
  close.addEventListener("click", dismiss);
  dialog.addEventListener("close", dismiss, { once: true });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dismiss();
  });
}

function renderFlow(
  content: HTMLElement,
  data: NativeFlowData,
  readout: HTMLElement,
  select: (label: string, timestamp?: number) => void
): void {
  const doc = content.ownerDocument;
  const diagram = doc.createElement("div");
  diagram.className = "biliscript-nw-flow";
  const nodes = data.nodes.map((name) => {
    const node = doc.createElement("div");
    node.className = "biliscript-nw-node";
    node.textContent = name;
    diagram.append(node);
    return node;
  });
  const links = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  links.setAttribute("viewBox", `0 0 56 ${nodes.length * 36}`);
  links.setAttribute("preserveAspectRatio", "none");
  links.setAttribute("aria-hidden", "true");
  diagram.append(links);
  const detail = doc.createElement("div");
  detail.className = "biliscript-nw-detail";
  const controls = doc.createElement("div");
  controls.className = "biliscript-nw-actions";
  const position = doc.createElement("span");
  position.className = "biliscript-nw-count";
  const slider = doc.createElement("input");
  const previous = doc.createElement("button");
  const next = doc.createElement("button");
  let current = 0;

  function show(index: number): void {
    const step = data.steps[index];
    if (!step) return;
    current = index;
    select(step.label, step.timestamp);
    detail.textContent = step.detail;
    position.textContent = `${index + 1} / ${data.steps.length}`;
    previous.disabled = index === 0;
    next.disabled = index === data.steps.length - 1;
    slider.setAttribute("aria-valuetext", step.label);
    nodes.forEach((node, i) => {
      node.classList.toggle("is-active", step.path.includes(i));
      if (i === step.path.at(-1)) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });

    links.replaceChildren();
    const routes: string[] = [];
    step.path.slice(1).forEach((to, edge) => {
      const from = step.path[edge];
      if (from === undefined) return;
      const y = from * 36 + 18;
      const end = to * 36 + 18;
      const lane = Math.abs(to - from) === 1 ? 39 : 33 - (edge % 7) * 4;
      routes.push(`M53 ${y}H${lane}V${end}H52m-5 -4l5 4 -5 4`);
    });
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", routes.join(" "));
    path.setAttribute("vector-effect", "non-scaling-stroke");
    links.append(path);
  }

  if (data.parameter) {
    const label = doc.createElement("label");
    label.className = "biliscript-nw-parameter";
    label.append(data.parameter, slider);
    slider.type = "range";
    slider.min = "0";
    slider.max = String(data.steps.length - 1);
    slider.value = "0";
    slider.addEventListener("input", () => show(slider.valueAsNumber));
    controls.append(label);
  } else {
    previous.type = next.type = "button";
    previous.className = "biliscript-nw-btn biliscript-nw-prev";
    next.className = "biliscript-nw-btn biliscript-nw-next";
    previous.textContent = "上一步";
    next.textContent = "下一步";
    previous.addEventListener("click", () => show(current - 1));
    next.addEventListener("click", () => show(current + 1));
    controls.append(previous, position, next);
  }

  readout.append(detail);
  content.append(diagram, readout, controls);
  show(0);
}

export function renderNativeDiagram(
  block: Element,
  data: NativeChartData | NativeFlowData,
  seek: (seconds: number) => Promise<string | null>
): void {
  const doc = block.ownerDocument;
  const stage = doc.createElement("div");
  stage.className = "biliscript-nw-stage biliscript-nw-diagram";
  const header = doc.createElement("div");
  header.className = "biliscript-nw-header";
  const title = doc.createElement("strong");
  title.className = "biliscript-nw-title";
  title.textContent = data.title;
  const expand = doc.createElement("button");
  expand.type = "button";
  expand.className = "biliscript-md-graphic-expand";
  expand.setAttribute("aria-label", "series" in data ? "展开图表" : "展开流程图");
  expand.setAttribute("aria-expanded", "false");
  expand.setAttribute("aria-haspopup", "dialog");
  setInnerHtmlPreservingOpenerRealm(expand, renderUiIcon("expand"));
  header.append(title, expand);

  const content = doc.createElement("div");
  content.className = "biliscript-nw-content";
  const readout = doc.createElement("div");
  readout.className = "biliscript-nw-readout";
  const row = doc.createElement("div");
  row.className = "biliscript-nw-selection";
  const label = doc.createElement("strong");
  const jump = doc.createElement("button");
  jump.type = "button";
  jump.className = "biliscript-nw-ts-btn";
  const error = doc.createElement("div");
  error.className = "biliscript-nw-alert";
  error.setAttribute("role", "alert");
  let seconds: number | null = null;
  const select = (text: string, timestamp?: number | null): void => {
    label.textContent = text;
    seconds = timestamp ?? null;
    error.hidden = true;
    jump.hidden = seconds === null || !widgetHost?.canSeekDiagram?.(seconds);
    if (jump.hidden || seconds === null) {
      jump.textContent = "";
      delete jump.dataset.timestampSeconds;
      jump.removeAttribute("aria-label");
      return;
    }
    jump.dataset.timestampSeconds = String(seconds);
    jump.textContent = formatPlayerClock(seconds);
    jump.setAttribute("aria-label", `回看 ${jump.textContent}`);
  };
  jump.addEventListener("click", async () => {
    const target = seconds;
    if (target === null || !widgetHost?.canSeekDiagram?.(target)) {
      jump.hidden = true;
      return;
    }
    error.hidden = true;
    const message = await seek(target).catch(() => "视频跳转失败，请检查播放器后重试。");
    if (target !== seconds || !message) return;
    error.hidden = false;
    error.textContent = message;
  });
  row.append(label, jump);
  readout.append(row);
  if ("series" in data) {
    renderNativeChart(content, data, readout, select);
  } else {
    readout.setAttribute("aria-live", "polite");
    renderFlow(content, data, readout, select);
  }
  content.append(error);
  expand.addEventListener("click", () => expandDiagram(content, data.title, expand));
  stage.append(header, content);
  block.appendChild(stage);
}
