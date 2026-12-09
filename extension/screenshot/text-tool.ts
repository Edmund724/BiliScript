import { isElementNode } from "../shared/cross-doc.js";
import { BILISCRIPT_FONT_SANS } from "../shared/font-tokens.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import {
  resolveAnnotationStrokeColor,
  type AnnotationColorId,
  type AnnotationRenderTransform,
  type ScreenshotAnnotationSubTool,
  type ScreenshotAnnotationSubToolHost
} from "./annotation-types.js";
import type { Point, Rect, ViewportSize } from "./types.js";

export const TEXT_TOOL_ID = "text";
export const DEFAULT_TEXT_FONT_SIZE = 18;
export const TEXT_LINE_HEIGHT_RATIO = 1.4;
export const TEXT_FONT_WEIGHT = 600;

const EDITOR_PADDING_X = 4;
const EDITOR_PADDING_Y = 2;
const EDITOR_BORDER_WIDTH = 1;
const EDITOR_OFFSET_X = EDITOR_PADDING_X + EDITOR_BORDER_WIDTH;
const EDITOR_OFFSET_Y = EDITOR_PADDING_Y + EDITOR_BORDER_WIDTH;
const EDITOR_HORIZONTAL_CHROME = EDITOR_OFFSET_X * 2;
const EDITOR_VERTICAL_CHROME = EDITOR_OFFSET_Y * 2;
const EDITOR_MIN_WIDTH = 28;
const EDITOR_CARET_EXTRA_PX = 12;

export interface TextAnnotationRecord {
  readonly text: string;
  readonly color: AnnotationColorId;
  readonly position: Point;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontFamily: string;
}

interface ActiveTextEditor {
  readonly textarea: HTMLTextAreaElement;
  readonly position: Point;
  color: AnnotationColorId;
  readonly cleanup: () => void;
}

function clampPointToViewport(point: Point, viewport: ViewportSize): Point {
  return {
    x: Math.min(Math.max(0, point.x), Math.max(1, viewport.width)),
    y: Math.min(Math.max(0, point.y), Math.max(1, viewport.height))
  };
}

function isPointInsideRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function isComposingEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function estimateLineWidthFallback(line: string, fontSize: number): number {
  let width = 0;
  for (const ch of line) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0xff ? fontSize : fontSize * 0.62;
  }
  return width;
}

export function renderTextAnnotation(
  ctx: CanvasRenderingContext2D,
  record: TextAnnotationRecord,
  transform: AnnotationRenderTransform
): void {
  const lines = record.text.split("\n");
  if (lines.length === 0) {
    return;
  }
  const scale = (transform.scaleX + transform.scaleY) / 2;
  const scaledFontSize = Math.max(1, record.fontSize * scale);
  const scaledLineHeight = Math.max(1, record.lineHeight * scale);
  const halfLeading = (scaledLineHeight - scaledFontSize) / 2;
  const baseX = (record.position.x - transform.originX) * transform.scaleX;
  const baseY = (record.position.y - transform.originY) * transform.scaleY;

  ctx.font = `${TEXT_FONT_WEIGHT} ${scaledFontSize}px ${record.fontFamily}`;
  ctx.fillStyle = resolveAnnotationStrokeColor(record.color);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
  ctx.shadowBlur = Math.max(1, 2 * scale);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(0.5, 1 * scale);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      continue;
    }
    ctx.fillText(line, baseX, baseY + i * scaledLineHeight + halfLeading);
  }
}

export function createScreenshotTextSubTool(): ScreenshotAnnotationSubTool {
  let host: ScreenshotAnnotationSubToolHost | null = null;
  let toolBtn: HTMLButtonElement | null = null;
  let activeEditor: ActiveTextEditor | null = null;
  let measureCtx: CanvasRenderingContext2D | null = null;
  let closingEditor = false;
  const cleanups: Array<() => void> = [];

  function measureLineWidth(line: string, fontSize: number): number {
    if (!line) {
      return 0;
    }
    if (!measureCtx && host) {
      try {
        const canvas = host.doc.createElement("canvas");
        measureCtx = canvas.getContext("2d");
      } catch {
        measureCtx = null;
      }
    }
    if (measureCtx && typeof measureCtx.measureText === "function") {
      try {
        measureCtx.font = `${TEXT_FONT_WEIGHT} ${fontSize}px ${BILISCRIPT_FONT_SANS}`;
        const measured = measureCtx.measureText(line).width;
        if (Number.isFinite(measured) && measured > 0) {
          return measured;
        }
      } catch {
      }
    }
    return estimateLineWidthFallback(line, fontSize);
  }

  function resizeEditor(editor: ActiveTextEditor): void {
    if (!host) {
      return;
    }
    const { textarea, position } = editor;
    const fontSize = DEFAULT_TEXT_FONT_SIZE;
    const lineHeight = fontSize * TEXT_LINE_HEIGHT_RATIO;
    const lines = textarea.value.replace(/\r\n?/g, "\n").split("\n");
    let widest = 0;
    for (const line of lines) {
      const w = measureLineWidth(line, fontSize);
      if (w > widest) {
        widest = w;
      }
    }
    const viewport = host.getViewport();
    const maxWidth = Math.max(
      EDITOR_MIN_WIDTH,
      Math.floor(viewport.width - (position.x - EDITOR_OFFSET_X) - 4)
    );
    const desiredWidth = Math.min(
      maxWidth,
      Math.max(EDITOR_MIN_WIDTH, Math.ceil(widest + EDITOR_CARET_EXTRA_PX + EDITOR_HORIZONTAL_CHROME))
    );
    const desiredHeight = Math.ceil(Math.max(1, lines.length) * lineHeight + EDITOR_VERTICAL_CHROME);

    textarea.style.width = `${desiredWidth}px`;
    textarea.style.height = `${desiredHeight}px`;

    const scrollW = textarea.scrollWidth;
    if (scrollW > desiredWidth) {
      textarea.style.width = `${Math.min(maxWidth, Math.ceil(scrollW + 2))}px`;
    }
    const scrollH = textarea.scrollHeight;
    if (scrollH > desiredHeight) {
      textarea.style.height = `${Math.ceil(scrollH)}px`;
    }
  }

  function applyEditorColor(editor: ActiveTextEditor, color: AnnotationColorId): void {
    editor.color = color;
    editor.textarea.dataset.color = color;
    if (host) {
      editor.textarea.style.color = host.getStrokeColor(color);
    }
  }

  function destroyActiveEditor(): ActiveTextEditor | null {
    if (!activeEditor || closingEditor) {
      return null;
    }
    closingEditor = true;
    const editor = activeEditor;
    activeEditor = null;
    try {
      editor.cleanup();
      editor.textarea.remove();
    } finally {
      closingEditor = false;
    }
    return editor;
  }

  function cancelActiveEditor(): void {
    destroyActiveEditor();
  }

  function commitActiveEditor(): void {
    const editor = destroyActiveEditor();
    if (!editor || !host) {
      return;
    }
    const normalized = editor.textarea.value.replace(/\r\n?/g, "\n");
    if (normalized.trim().length === 0) {
      return;
    }
    const fontSize = DEFAULT_TEXT_FONT_SIZE;
    const record: TextAnnotationRecord = {
      text: normalized,
      color: editor.color,
      position: editor.position,
      fontSize,
      lineHeight: fontSize * TEXT_LINE_HEIGHT_RATIO,
      fontFamily: BILISCRIPT_FONT_SANS
    };
    host.pushAnnotation({
      kind: "custom",
      render: (ctx, transform) => renderTextAnnotation(ctx, record, transform)
    });
  }

  function openEditorAt(position: Point): void {
    if (!host) {
      return;
    }
    commitActiveEditor();

    const textarea = host.doc.createElement("textarea");
    textarea.className = "biliscript-screenshot-text-editor";
    textarea.rows = 1;
    textarea.wrap = "off";
    textarea.spellcheck = false;
    textarea.setAttribute("aria-label", "文字标注输入");
    textarea.style.left = `${Math.round(position.x - EDITOR_OFFSET_X)}px`;
    textarea.style.top = `${Math.round(position.y - EDITOR_OFFSET_Y)}px`;

    const onInput = (): void => {
      if (activeEditor?.textarea === textarea) {
        resizeEditor(activeEditor);
      }
    };

    const onBlur = (event: FocusEvent): void => {
      if (closingEditor || activeEditor?.textarea !== textarea) {
        return;
      }
      const related = isElementNode(event.relatedTarget) ? event.relatedTarget : null;
      if (
        related?.closest(".biliscript-screenshot-color-wrap") ||
        related?.closest("[data-handle]")
      ) {
        return;
      }
      commitActiveEditor();
    };

    textarea.addEventListener("input", onInput);
    textarea.addEventListener("blur", onBlur);

    const editor: ActiveTextEditor = {
      textarea,
      position,
      color: host.getColor(),
      cleanup: () => {
        textarea.removeEventListener("input", onInput);
        textarea.removeEventListener("blur", onBlur);
      }
    };

    activeEditor = editor;
    applyEditorColor(editor, editor.color);
    host.overlayRoot.appendChild(textarea);
    resizeEditor(editor);
    textarea.focus({ preventScroll: true });
  }

  function syncToolButton(activeToolId: string | null): void {
    if (!toolBtn) {
      return;
    }
    const active = activeToolId === TEXT_TOOL_ID;
    toolBtn.setAttribute("aria-pressed", active ? "true" : "false");
    toolBtn.classList.toggle("is-active", active);
  }

  function onOverlayPointerDown(event: PointerEvent): void {
    if (!host || event.button !== 0) {
      return;
    }
    const target = isElementNode(event.target) ? event.target : null;
    if (target?.closest(".biliscript-screenshot-text-editor")) {
      return;
    }
    if (target?.closest(".biliscript-screenshot-color-wrap") || target?.closest("[data-handle]")) {
      return;
    }

    const inToolbar = Boolean(target?.closest(".biliscript-screenshot-toolbar"));
    if (inToolbar) {
      if (activeEditor) {
        commitActiveEditor();
      }
      return;
    }

    const selection = host.getSelection();
    const viewport = host.getViewport();
    const clickPoint = clampPointToViewport({ x: event.clientX, y: event.clientY }, viewport);
    const insideSelection = Boolean(selection && isPointInsideRect(clickPoint, selection));

    if (host.getActiveToolId() === TEXT_TOOL_ID && insideSelection) {
      event.preventDefault();
      openEditorAt(clickPoint);
      return;
    }

    if (activeEditor) {
      event.preventDefault();
      commitActiveEditor();
      host.overlayRoot.focus({ preventScroll: true });
    }
  }

  function mount(subToolHost: ScreenshotAnnotationSubToolHost): void {
    host = subToolHost;

    toolBtn = host.doc.createElement("button");
    toolBtn.type = "button";
    toolBtn.className = "biliscript-screenshot-action-btn biliscript-screenshot-tool-btn";
    toolBtn.dataset.tool = TEXT_TOOL_ID;
    toolBtn.title = "文字";
    toolBtn.setAttribute("aria-label", "文字");
    toolBtn.setAttribute("aria-pressed", "false");
    toolBtn.innerHTML = renderUiIcon("annotateText");

    const onToolBtnClick = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (!host) {
        return;
      }
      host.setActiveToolId(host.getActiveToolId() === TEXT_TOOL_ID ? null : TEXT_TOOL_ID);
    };
    toolBtn.addEventListener("click", onToolBtnClick);
    cleanups.push(() => toolBtn?.removeEventListener("click", onToolBtnClick));
    host.extraToolsSlot.appendChild(toolBtn);

    host.overlayRoot.addEventListener("pointerdown", onOverlayPointerDown);
    cleanups.push(() => host?.overlayRoot.removeEventListener("pointerdown", onOverlayPointerDown));

    syncToolButton(host.getActiveToolId());
  }

  function onActiveToolChange(activeToolId: string | null): void {
    if (activeToolId !== TEXT_TOOL_ID && activeEditor) {
      commitActiveEditor();
    }
    syncToolButton(activeToolId);
  }

  function onColorChange(color: AnnotationColorId): void {
    if (!activeEditor) {
      return;
    }
    applyEditorColor(activeEditor, color);
    if (host && host.doc.activeElement !== activeEditor.textarea) {
      activeEditor.textarea.focus({ preventScroll: true });
    }
  }

  function onSelectionChange(selection: Rect | null): void {
    if (!selection) {
      cancelActiveEditor();
      return;
    }
    if (activeEditor) {
      resizeEditor(activeEditor);
    }
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!activeEditor) {
      return false;
    }
    if (isComposingEvent(event)) {
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      cancelActiveEditor();
      host?.overlayRoot.focus({ preventScroll: true });
      return true;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      commitActiveEditor();
      host?.overlayRoot.focus({ preventScroll: true });
      return true;
    }
    return true;
  }

  function onBeforeConfirm(): void {
    commitActiveEditor();
  }

  function dispose(): void {
    cancelActiveEditor();
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
    toolBtn?.remove();
    toolBtn = null;
    measureCtx = null;
    host = null;
  }

  return {
    id: TEXT_TOOL_ID,
    mount,
    onActiveToolChange,
    onColorChange,
    onSelectionChange,
    handleKeyDown,
    onBeforeConfirm,
    dispose
  };
}
