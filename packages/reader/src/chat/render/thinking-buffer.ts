import {
  isTextNode,
  resolveNodeDocument,
  scheduleMigratingFrame,
  type MigratingFrameHandle,
} from "../../shared/cross-doc.js";
import { syncScrollTopRecedeState } from "../../ui/spring-motion.js";

const THINKING_NEAR_BOTTOM_PX = 24;
export const THINKING_LINE_CLASS = "chat-thinking-line";

export interface ThinkingDisplayState {
  text: string;
  pendingText: string;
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

function appendThinkingLines(textNode: Element, delta: string, lineNodes: HTMLDivElement[]): void {
  const doc = resolveNodeDocument(textNode);
  const lines = delta.split("\n");
  const tail = lineNodes.at(-1);
  const continuation = lines[0];
  if (tail && continuation) {
    if (isTextNode(tail.lastChild)) {
      tail.lastChild.appendData(continuation);
    } else {
      tail.appendChild(doc.createTextNode(continuation));
    }
  }
  if (tail && lines.length === 1) {
    return;
  }
  const frag = doc.createDocumentFragment();
  for (let i = tail ? 1 : 0; i < lines.length; i += 1) {
    if (i > 0) {
      frag.appendChild(doc.createTextNode("\n"));
    }
    const lineEl = doc.createElement("div");
    lineEl.className = THINKING_LINE_CLASS;
    lineEl.textContent = lines[i] ?? "";
    frag.appendChild(lineEl);
    lineNodes.push(lineEl);
  }
  if (tail) {
    textNode.appendChild(frag);
  } else {
    textNode.replaceChildren(frag);
  }
}

export function renderThinkingTextLines(textNode: Element, raw: string): HTMLDivElement[] {
  const lineNodes: HTMLDivElement[] = [];
  if (raw) {
    appendThinkingLines(textNode, raw, lineNodes);
  } else {
    textNode.replaceChildren();
  }
  return lineNodes;
}

function flushThinkingText(textNode: Element, state: ThinkingDisplayState): void {
  const delta = state.pendingText;
  if (!delta) {
    return;
  }
  state.text += delta;
  state.pendingText = "";
  if (state.lineNodes.at(-1)?.parentElement !== textNode) {
    state.lineNodes = renderThinkingTextLines(textNode, state.text);
  } else {
    appendThinkingLines(textNode, delta, state.lineNodes);
  }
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
        pendingText: "",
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
      }, { passive: true });
    }
    state.pendingText += String(text || "");
    scheduleThinkingScroll(textNode, state);
  }

  return {
    append,
    flushNode,
    cancelFrame
  };
}
