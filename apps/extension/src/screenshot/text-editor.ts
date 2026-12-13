import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { BILISCRIPT_FONT_SANS } from "@biliscript/core/shared/font-tokens";
import {
  TEXT_FONT_SIZE,
  TEXT_FONT_WEIGHT,
  TEXT_LINE_HEIGHT_RATIO,
  type AnnotationColorId,
  type TextAnnotation
} from "./annotation-types.js";
import type { Point, Rect, ViewportSize } from "./types.js";

export const TEXT_EDITOR_CLASS = "biliscript-screenshot-text-editor";

const EDITOR_PADDING_X = 4;
const EDITOR_PADDING_Y = 2;
const EDITOR_BORDER_WIDTH = 1;
const EDITOR_OFFSET_X = EDITOR_PADDING_X + EDITOR_BORDER_WIDTH;
const EDITOR_OFFSET_Y = EDITOR_PADDING_Y + EDITOR_BORDER_WIDTH;
const EDITOR_HORIZONTAL_CHROME = EDITOR_OFFSET_X * 2;
const EDITOR_VERTICAL_CHROME = EDITOR_OFFSET_Y * 2;
const EDITOR_MIN_WIDTH = 28;
const EDITOR_CARET_EXTRA_PX = 12;

export interface TextEditorHost {
  doc: Document;
  overlayRoot: HTMLElement;
  getViewport: () => ViewportSize;
  getColor: () => AnnotationColorId;
  commit: (item: TextAnnotation) => void;
}

export interface TextEditor {
  isOpen: () => boolean;
  openAt: (position: Point) => void;
  commit: () => void;
  setColor: (color: AnnotationColorId) => void;
  handleSelectionChange: (selection: Rect | null) => void;
  handleKeyDown: (event: KeyboardEvent) => boolean;
  dispose: () => void;
}

interface ActiveTextEditor {
  readonly textarea: HTMLTextAreaElement;
  readonly position: Point;
  color: AnnotationColorId;
  readonly cleanup: () => void;
}

function isTextEntryElement(element: Element | null, root: HTMLElement): boolean {
  return Boolean(
    element && root.contains(element) && (element.tagName === "TEXTAREA" || element.tagName === "INPUT")
  );
}

export function isOverlayTextEntryFocused(
  root: HTMLElement,
  doc: Document,
  target?: EventTarget | null
): boolean {
  return (
    isTextEntryElement(doc.activeElement, root) ||
    isTextEntryElement(isElementNode(target) ? target : null, root)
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

export function createTextEditor(host: TextEditorHost): TextEditor {
  let activeEditor: ActiveTextEditor | null = null;
  let measureCtx: CanvasRenderingContext2D | null = null;
  let closingEditor = false;

  function measureLineWidth(line: string, fontSize: number): number {
    if (!line) {
      return 0;
    }
    if (!measureCtx) {
      try {
        measureCtx = host.doc.createElement("canvas").getContext("2d");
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
    const { textarea, position } = editor;
    const lineHeight = TEXT_FONT_SIZE * TEXT_LINE_HEIGHT_RATIO;
    const lines = textarea.value.replace(/\r\n?/g, "\n").split("\n");
    let widest = 0;
    for (const line of lines) {
      const w = measureLineWidth(line, TEXT_FONT_SIZE);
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

  function applyColor(editor: ActiveTextEditor, color: AnnotationColorId): void {
    editor.color = color;
    editor.textarea.dataset.color = color;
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

  function commit(): void {
    const editor = destroyActiveEditor();
    if (!editor) {
      return;
    }
    const normalized = editor.textarea.value.replace(/\r\n?/g, "\n");
    if (normalized.trim().length === 0) {
      return;
    }
    host.commit({
      kind: "text",
      color: editor.color,
      position: editor.position,
      text: normalized
    });
  }

  function focusOverlayRoot(): void {
    host.overlayRoot.focus({ preventScroll: true });
  }

  function openAt(position: Point): void {
    commit();

    const textarea = host.doc.createElement("textarea");
    textarea.className = TEXT_EDITOR_CLASS;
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
      commit();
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
    applyColor(editor, editor.color);
    host.overlayRoot.appendChild(textarea);
    resizeEditor(editor);
    textarea.focus({ preventScroll: true });
  }

  function setColor(color: AnnotationColorId): void {
    if (!activeEditor) {
      return;
    }
    applyColor(activeEditor, color);
    if (host.doc.activeElement !== activeEditor.textarea) {
      activeEditor.textarea.focus({ preventScroll: true });
    }
  }

  function handleSelectionChange(selection: Rect | null): void {
    if (!selection) {
      destroyActiveEditor();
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
      destroyActiveEditor();
      focusOverlayRoot();
      return true;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      commit();
      focusOverlayRoot();
      return true;
    }
    return true;
  }

  function dispose(): void {
    destroyActiveEditor();
    measureCtx = null;
  }

  return {
    isOpen: () => activeEditor !== null,
    openAt,
    commit,
    setColor,
    handleSelectionChange,
    handleKeyDown,
    dispose
  };
}
