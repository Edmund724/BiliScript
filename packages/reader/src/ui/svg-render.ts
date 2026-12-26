import { onActiveHostChange } from "../shared/active-host.js";
import { isElementNode, resolveNodeDocument } from "../shared/cross-doc.js";
import { ensureGraphicCardToolbar } from "./graphic-card-shell.js";
import { renderUiIcon } from "./icon-registry.js";
import {
  SVG_BLOCK_ATTR,
  SVG_BLOCK_SELECTOR,
  SVG_SOURCE_SELECTOR
} from "./markdown-block-constants.js";
import { parseNumericDimension, sanitizeSvgMarkup } from "./svg-sanitize.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "./trigger-motion.js";

const SVG_STAGE_CLASS = "biliscript-md-svg-stage";
const SVG_TITLE = "矢量图";
const SVG_FALLBACK_CLASS = "biliscript-md-svg-fallback";
const SVG_DIALOG_CLASS = "biliscript-md-svg-dialog";
const SVG_FALLBACK_MESSAGE = "SVG 渲染失败，已显示源码";

let activeSvgDialog: HTMLDialogElement | null = null;

onActiveHostChange(() => {
  if (!activeSvgDialog) {
    return;
  }
  const dialog = activeSvgDialog;
  activeSvgDialog = null;
  cancelTriggerExit(dialog);
  try {
    if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
  } catch {
  }
  try {
    dialog.remove();
  } catch {
  }
});

function parseViewBox(raw: string | null): { x: number; y: number; width: number; height: number } | null {
  if (!raw) {
    return null;
  }
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const x = parts[0];
  const y = parts[1];
  const width = parts[2];
  const height = parts[3];
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

function tightenSvgViewBox(svgElement: SVGSVGElement): void {
  if (typeof svgElement.getBBox !== "function") {
    return;
  }
  let bbox: DOMRect;
  try {
    bbox = svgElement.getBBox();
  } catch {
    return;
  }
  if (
    !bbox ||
    !Number.isFinite(bbox.x) ||
    !Number.isFinite(bbox.y) ||
    !Number.isFinite(bbox.width) ||
    !Number.isFinite(bbox.height) ||
    bbox.width <= 0 ||
    bbox.height <= 0
  ) {
    return;
  }
  const pad = Math.max(8, Math.min(16, Math.round(Math.max(bbox.width, bbox.height) * 0.025)));
  const currentVb = parseViewBox(svgElement.getAttribute("viewBox"));
  let x1: number;
  let y1: number;
  let nextW: number;
  let nextH: number;
  if (currentVb) {
    x1 = Math.max(currentVb.x, Math.floor(bbox.x - pad));
    y1 = Math.max(currentVb.y, Math.floor(bbox.y - pad));
    const x2 = Math.min(currentVb.x + currentVb.width, Math.ceil(bbox.x + bbox.width + pad));
    const y2 = Math.min(currentVb.y + currentVb.height, Math.ceil(bbox.y + bbox.height + pad));
    nextW = x2 - x1;
    nextH = y2 - y1;
    if (nextW <= 0 || nextH <= 0) {
      return;
    }
    const savedW = currentVb.width - nextW;
    const savedH = currentVb.height - nextH;
    if (savedW < 16 && savedH < 16 && nextW >= currentVb.width * 0.92 && nextH >= currentVb.height * 0.92) {
      return;
    }
  } else {
    x1 = Math.floor(bbox.x - pad);
    y1 = Math.floor(bbox.y - pad);
    nextW = Math.ceil(bbox.width + pad * 2);
    nextH = Math.ceil(bbox.height + pad * 2);
  }
  svgElement.setAttribute("viewBox", `${x1} ${y1} ${nextW} ${nextH}`);
  if (parseNumericDimension(svgElement.getAttribute("width")) !== null) {
    svgElement.setAttribute("width", String(nextW));
  }
  if (parseNumericDimension(svgElement.getAttribute("height")) !== null) {
    svgElement.setAttribute("height", String(nextH));
  }
}

function closeSvgDialog(
  dialog: HTMLDialogElement,
  trigger?: HTMLElement,
  restoreFocus = true
): void {
  if (dialog.hasAttribute("data-biliscript-closing")) {
    return;
  }
  const isCurrent = activeSvgDialog === dialog;
  if (isCurrent) {
    activeSvgDialog = null;
  }
  animateTriggerExit({
    target: dialog,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "top right",
    toScale: 0.94,
    durationMs: 140,
    onFinish: () => {
      if (typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove();
      if (isCurrent && activeSvgDialog === null && restoreFocus && trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    }
  });
}

function openSvgDialog(block: Element, trigger?: HTMLElement): void {
  const source = readSvgSource(block);
  if (!source.trim()) {
    return;
  }
  const doc = resolveNodeDocument(block);
  const sanitized = sanitizeSvgMarkup(source, doc);
  if (!sanitized) {
    return;
  }

  const inlineSvg = block.querySelector<SVGSVGElement>(`:scope > .${SVG_STAGE_CLASS} svg`);
  const inlineViewBox = inlineSvg?.getAttribute("viewBox");
  if (inlineViewBox && parseViewBox(inlineViewBox)) {
    sanitized.element.setAttribute("viewBox", inlineViewBox);
  }
  sanitized.element.removeAttribute("width");
  sanitized.element.removeAttribute("height");

  const previousDialog = activeSvgDialog;
  activeSvgDialog = null;
  if (previousDialog) {
    cancelTriggerExit(previousDialog);
    if (previousDialog.open && typeof previousDialog.close === "function") {
      previousDialog.close();
    }
    previousDialog.remove();
  }

  const dialog = doc.createElement("dialog");
  dialog.className = SVG_DIALOG_CLASS;
  dialog.setAttribute("closedby", "any");

  const titleId = `${sanitized.rootId}-dialog-title`;
  dialog.setAttribute("aria-labelledby", titleId);

  const header = doc.createElement("header");
  header.className = "biliscript-md-svg-dialog-header";
  const title = doc.createElement("h1");
  title.id = titleId;
  title.className = "biliscript-md-svg-dialog-title";
  title.textContent = SVG_TITLE;

  const close = doc.createElement("button");
  close.type = "button";
  close.className = "biliscript-md-svg-dialog-close";
  close.setAttribute("aria-label", "关闭矢量图");
  close.setAttribute("title", "关闭");
  close.innerHTML = renderUiIcon("close");
  close.autofocus = true;
  close.addEventListener("click", () => closeSvgDialog(dialog, trigger, true));
  header.append(title, close);

  const body = doc.createElement("div");
  body.className = "biliscript-md-svg-dialog-body";
  const stage = doc.createElement("div");
  stage.className = `${SVG_STAGE_CLASS} biliscript-md-svg-dialog-stage`;
  stage.appendChild(sanitized.element);
  body.appendChild(stage);

  dialog.append(header, body);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeSvgDialog(dialog, trigger, true);
  });

  if (!Reflect.has(dialog, "closedBy")) {
    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e)) {
        pressedOutside = false;
        closeSvgDialog(dialog, trigger, true);
      }
    });
  }

  dialog.addEventListener("close", () => {
    const isCurrent = activeSvgDialog === dialog;
    if (isCurrent) {
      activeSvgDialog = null;
    }
    dialog.remove();
    if (isCurrent && trigger?.isConnected) {
      trigger.focus();
    }
  });

  activeSvgDialog = dialog;
  const host = block.closest("#biliscript-reading-view") || doc.body;
  host.querySelectorAll<HTMLElement>(`.${SVG_DIALOG_CLASS}[data-biliscript-closing="1"]`).forEach((el) => {
    cancelTriggerExit(el);
  });
  host.appendChild(dialog);
  dialog.showModal();
  animateTriggerEnter({
    target: dialog,
    ...(trigger !== undefined ? { trigger } : {}),
    fallbackOrigin: "top right",
    fromScale: 0.93,
    durationMs: 190
  });
}

function readSvgSource(block: Element): string {
  return block.querySelector(`${SVG_SOURCE_SELECTOR} code`)?.textContent ?? "";
}

function mountSvg(block: Element, svgElement: SVGSVGElement): void {
  const doc = resolveNodeDocument(block);
  const stage = doc.createElement("div");
  stage.className = SVG_STAGE_CLASS;
  stage.appendChild(svgElement);
  block.querySelector(`:scope > .${SVG_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${SVG_FALLBACK_CLASS}`)?.remove();
  block.appendChild(stage);
  tightenSvgViewBox(svgElement);
  block.setAttribute(SVG_BLOCK_ATTR, "done");
  ensureGraphicCardToolbar(block, {
    title: SVG_TITLE,
    getSource: () => readSvgSource(block),
    expandLabel: "展开矢量图",
    onExpand: (trigger) => openSvgDialog(block, trigger)
  });
}

function markSvgError(block: Element): void {
  const doc = resolveNodeDocument(block);
  block.querySelector(`:scope > .${SVG_STAGE_CLASS}`)?.remove();
  block.querySelector(`:scope > .${SVG_FALLBACK_CLASS}`)?.remove();
  const note = doc.createElement("div");
  note.className = SVG_FALLBACK_CLASS;
  note.textContent = SVG_FALLBACK_MESSAGE;
  block.appendChild(note);
  block.setAttribute(SVG_BLOCK_ATTR, "error");
  ensureGraphicCardToolbar(block, {
    title: SVG_TITLE,
    getSource: () => readSvgSource(block)
  });
}

export function hydrateSvgPlaceholders(root: ParentNode): void {
  const blocks = Array.from(
    isElementNode(root) && root.matches(SVG_BLOCK_SELECTOR)
      ? [root, ...root.querySelectorAll(SVG_BLOCK_SELECTOR)]
      : root.querySelectorAll(SVG_BLOCK_SELECTOR)
  ).filter((block) => block.getAttribute(SVG_BLOCK_ATTR) === "pending");

  for (const block of blocks) {
    const source = readSvgSource(block);
    if (!source.trim()) {
      markSvgError(block);
      continue;
    }
    const sanitized = sanitizeSvgMarkup(source, resolveNodeDocument(block));
    if (!sanitized) {
      markSvgError(block);
      continue;
    }
    mountSvg(block, sanitized.element);
  }
}
