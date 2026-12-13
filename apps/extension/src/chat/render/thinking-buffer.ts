import {
  resolveNodeDocument,
  scheduleMigratingFrame,
  type MigratingFrameHandle,
} from "@biliscript/reader/shared/cross-doc";
import { syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";

const THINKING_NEAR_BOTTOM_PX = 24;
export const THINKING_LINE_CLASS = "chat-thinking-line";

export interface ThinkingDisplayState {
  text: string;
  renderedText: string;
  lineNodes: HTMLDivElement[];
  scrollFrame: MigratingFrameHandle | null;
  pinned: boolean;
  lastTop: number;
  syncedHeight: number;
}

export interface ThinkingBufferDeps {
  scrollToBottom: (force?: boolean, opts?: { instant?: boolean; smoothFollow?: boolean }) => void;
}

export interface ThinkingBufferController {
  append: (textNode: Element | null, text: unknown) => void;
  flushNode: (textNode: Element | null) => void;
  cancelFrame: (textNode: Element | null) => void;
}

function rebuildThinkingLines(textNode: Element, nextText: string, lineNodes: HTMLDivElement[]): void {
  lineNodes.length = 0;
  if (nextText.length === 0) {
    textNode.replaceChildren();
    return;
  }
  const doc = resolveNodeDocument(textNode);
  const lines = nextText.split("\n");
  const frag = doc.createDocumentFragment();
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      frag.appendChild(doc.createTextNode("\n"));
    }
    const lineEl = doc.createElement("div");
    lineEl.className = THINKING_LINE_CLASS;
    lineEl.textContent = lines[i] ?? "";
    frag.appendChild(lineEl);
    lineNodes.push(lineEl);
  }
  textNode.replaceChildren(frag);
}

export function renderThinkingTextLines(textNode: Element, raw: string): HTMLDivElement[] {
  const lineNodes: HTMLDivElement[] = [];
  rebuildThinkingLines(textNode, raw, lineNodes);
  return lineNodes;
}

function flushThinkingText(textNode: Element, state: ThinkingDisplayState): void {
  if (state.renderedText === state.text) {
    return;
  }
  const prevText = state.renderedText;
  const nextText = state.text;
  const prevCount = state.lineNodes.length;

  if (
    prevText.length > 0 &&
    prevCount > 0 &&
    nextText.startsWith(prevText) &&
    state.lineNodes[prevCount - 1]?.parentElement === textNode
  ) {
    const lines = nextText.split("\n");
    if (lines.length >= prevCount) {
      const tailEl = state.lineNodes[prevCount - 1];
      const updatedTail = lines[prevCount - 1] ?? "";
      if (tailEl && tailEl.textContent !== updatedTail) {
        tailEl.textContent = updatedTail;
      }
      if (lines.length > prevCount) {
        const doc = resolveNodeDocument(textNode);
        const frag = doc.createDocumentFragment();
        for (let i = prevCount; i < lines.length; i += 1) {
          frag.appendChild(doc.createTextNode("\n"));
          const lineEl = doc.createElement("div");
          lineEl.className = THINKING_LINE_CLASS;
          lineEl.textContent = lines[i] ?? "";
          frag.appendChild(lineEl);
          state.lineNodes.push(lineEl);
        }
        textNode.appendChild(frag);
      }
      state.renderedText = nextText;
      return;
    }
  }

  rebuildThinkingLines(textNode, nextText, state.lineNodes);
  state.renderedText = nextText;
}

export function createThinkingBufferController(deps: ThinkingBufferDeps): ThinkingBufferController {
  const thinkingDisplayStates = new WeakMap<Element, ThinkingDisplayState>();

  function flushNode(textNode: Element | null): void {
    if (!textNode) {
      return;
    }
    cancelFrame(textNode);
    const state = thinkingDisplayStates.get(textNode);
    if (state) {
      flushThinkingText(textNode, state);
      syncScrollTopRecedeState(textNode);
    }
  }

  function cancelFrame(textNode: Element | null): void {
    if (!textNode) {
      return;
    }
    const state = thinkingDisplayStates.get(textNode);
    if (state?.scrollFrame) {
      const frame = state.scrollFrame;
      state.scrollFrame = null;
      frame.cancel();
    }
  }

  function scheduleThinkingScroll(textNode: Element, state: ThinkingDisplayState): void {
    if (state.scrollFrame) {
      return;
    }
    let fired = false;
    const frame = scheduleMigratingFrame(
      () => {
        fired = true;
        state.scrollFrame = null;
        flushThinkingText(textNode, state);
        if (state.pinned) {
          const height = textNode.scrollHeight;
          textNode.scrollTop = height;
          state.syncedHeight = height;
          state.lastTop = textNode.scrollTop;
        }
        syncScrollTopRecedeState(textNode);
        deps.scrollToBottom(false, { smoothFollow: true });
      },
      { targetNode: textNode }
    );
    if (!fired) {
      state.scrollFrame = frame;
    }
  }

  function append(textNode: Element | null, text: unknown): void {
    if (!textNode) {
      return;
    }
    let state = thinkingDisplayStates.get(textNode);
    if (!state) {
      state = {
        text: "",
        renderedText: "",
        lineNodes: [],
        scrollFrame: null,
        pinned: true,
        lastTop: 0,
        syncedHeight: 0
      };
      thinkingDisplayStates.set(textNode, state);
      syncScrollTopRecedeState(textNode);
      textNode.addEventListener("scroll", () => {
        syncScrollTopRecedeState(textNode);
        const st = thinkingDisplayStates.get(textNode);
        if (!st) {
          return;
        }
        const top = textNode.scrollTop;
        if (top < st.lastTop) {
          st.pinned = false;
        } else if (top > st.lastTop || textNode.scrollHeight === st.syncedHeight) {
          st.pinned = top + textNode.clientHeight >= textNode.scrollHeight - THINKING_NEAR_BOTTOM_PX;
        }
        st.lastTop = top;
      });
    }
    state.text += String(text || "");
    scheduleThinkingScroll(textNode, state);
  }

  return {
    append,
    flushNode,
    cancelFrame
  };
}
