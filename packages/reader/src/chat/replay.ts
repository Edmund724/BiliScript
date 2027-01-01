import {
  scheduleMigratingFrame,
  yieldToActiveMainThread,
  type MigratingFrameHandle,
} from "../shared/cross-doc.js";
import { isGeneralMainStreamId } from "@biliscript/core/ai/conversation-types";
import { quizMessageId, type QuizProgress } from "@biliscript/core/ai/quiz-progress";
import { bindQuizProgress, readQuizProgress } from "../ui/native-widget-render.js";
import { showPanelToast } from "../ui/panel-toast.js";
import { chatSessionState } from "./chat-state.js";
import type { ChatSessionUserMessage } from "./conversation-types.js";
import { collectHistorySearchTurns } from "./search-sources.js";
import type { ChatMessageArea } from "./chat-stream-render.js";
import type { GeneralStreamViewController } from "./general-stream-view.js";

const REPLAY_FRAME_BUDGET_MS = 50;

export interface ConversationReplayRenderer {
  messageArea: ChatMessageArea;
  setAutoScroll: (value: boolean) => void;
  scrollToBottom: (force?: boolean, opts?: { instant?: boolean }) => void;
}

export interface CreateConversationReplayDeps {
  renderer: ConversationReplayRenderer;
  updateLayout: () => void;
  clearSuggestions: () => void;
  resetSuggestions?: () => void;
  generalStreamView?: GeneralStreamViewController;
}

export interface ConversationReplay {
  render: () => void;
  invalidate: () => void;
  readonly inFlight: Promise<void> | null;
}

export function createConversationReplay(deps: CreateConversationReplayDeps): ConversationReplay {
  let generation = 0;
  let inFlight: Promise<void> | null = null;
  let cancelPendingRafWait: (() => void) | null = null;
  let visibleTailCount = 40;
  let lastConversationId = "";

  async function renderConversationMessages(): Promise<void> {
    const task = runConversationReplay();
    inFlight = task;
    try {
      await task;
    } finally {
      if (inFlight === task) {
        inFlight = null;
      }
    }
  }

  function invalidateReplay(): void {
    generation += 1;
    cancelPendingRafWait?.();
    cancelPendingRafWait = null;
  }

  async function runConversationReplay(): Promise<void> {
    deps.updateLayout();
    deps.renderer.messageArea.clear();
    deps.clearSuggestions();
    invalidateReplay();
    const replayGeneration = generation;
    const history = chatSessionState.chatHistory;
    const convId = chatSessionState.currentConversationId;
    if (convId !== lastConversationId) {
      lastConversationId = convId;
      visibleTailCount = 40;
    }
    const searchTurnByAssistantIndex = new Map(
      collectHistorySearchTurns(history).map((turn) => [turn.assistantIndex, turn])
    );
    const total = history.length;
    const isMainStream = isGeneralMainStreamId(convId);
    let indicesToRender: number[];
    const container = deps.renderer.messageArea.getContainer?.();
    if (isMainStream && deps.generalStreamView && container) {
      indicesToRender = deps.generalStreamView.visibleIndices(history);
      if (!indicesToRender.length) {
        const welcome = container.ownerDocument.createElement("div");
        welcome.className = "chat-center-error";
        welcome.textContent = "有什么想聊的？";
        container.append(welcome);
        if (deps.generalStreamView.pending) deps.renderer.messageArea.setPendingSegmentDivider?.("新话题 · 独立上下文");
      }
    } else {
      let startIndex = isMainStream && total > visibleTailCount ? Math.max(0, total - visibleTailCount) : 0;
      while (startIndex > 0 && history[startIndex]?.role !== "user") {
        startIndex -= 1;
      }
      if (isMainStream && startIndex > 0) {
        deps.renderer.messageArea.prependLoadEarlierButton?.(startIndex, () => {
          visibleTailCount += 40;
          void renderConversationMessages();
        });
      }
      indicesToRender = [];
      for (let i = startIndex; i < total; i += 1) {
        indicesToRender.push(i);
      }
    }
    let question: ChatSessionUserMessage | undefined;
    let progress: QuizProgress[] | undefined;
    let deadline = performance.now() + REPLAY_FRAME_BUDGET_MS;
    for (const index of indicesToRender) {
      if (replayGeneration !== generation) {
        return;
      }
      const message = history[index];
      if (!message) {
        continue;
      }
      if (message.role === "user") {
        question = message;
        deps.renderer.messageArea.appendUserMessage(message.content, {
          source: "replay",
          historyIndex: index,
          ...(message.images?.length ? { images: message.images } : {}),
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
          ...(message.slashSkill ? { slashSkill: message.slashSkill } : {}),
          ...(message.userInput !== undefined ? { userInput: message.userInput } : {}),
          ...(message.quote ? { quote: message.quote } : {})
        });
      } else if (message.role === "tool" || (Array.isArray(message.tool_calls) && message.tool_calls.length && !String(message.content || "").trim())) {
        continue;
      } else {
        const quiz = message.role === "assistant" && /biliscript-quiz/i.test(message.content);
        if (quiz && convId && !progress) {
          progress = await readQuizProgress(convId).catch(() => {
            showPanelToast("自测进度读取失败，请重新打开对话。");
            return [];
          });
          if (replayGeneration !== generation) return;
        }
        const searchTurn = searchTurnByAssistantIndex.get(index);
        const streamTurn = deps.renderer.messageArea.appendAssistantMessage({ source: "replay" });
        if (quiz && streamTurn.node && progress) {
          bindQuizProgress(streamTurn.node, convId, quizMessageId(message, index), { replay: progress });
        }
        streamTurn.finish({
          raw: String(message.content || ""),
          userPrompt: question?.content ?? "",
          ...(question?.webSources ? { webSources: question.webSources } : {}),
          sources: searchTurn ? searchTurn.sources : [],
          ...(searchTurn?.browserSources ? { browserSources: searchTurn.browserSources } : {}),
          historyIndex: index,
          ...(message.thinking ? { thinking: message.thinking } : {}),
          ...(message.stopped ? { stopped: true } : {})
        });
        if (searchTurn) {
          streamTurn.attachSearchTimelineCard(searchTurn);
        }
        if (message.processElapsedMs !== undefined) {
          streamTurn.restoreElapsedMs?.(message.processElapsedMs);
        }
      }
      if (performance.now() >= deadline) {
        await yieldToActiveMainThread();
        if (replayGeneration !== generation) {
          return;
        }
        deadline = performance.now() + REPLAY_FRAME_BUDGET_MS;
      }
    }
    if (replayGeneration !== generation) {
      return;
    }
    await yieldToActiveMainThread();
    if (replayGeneration !== generation) {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      let frame: MigratingFrameHandle | null = null;

      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (cancelPendingRafWait === finish) {
          cancelPendingRafWait = null;
        }
        frame?.cancel();
        frame = null;
        resolve();
      };

      cancelPendingRafWait = finish;
      const scheduled = scheduleMigratingFrame(finish, { fallbackMs: 0 });
      if (!settled) {
        frame = scheduled;
      }
    });
    if (replayGeneration !== generation) {
      return;
    }
    deps.resetSuggestions?.();
    deps.renderer.setAutoScroll(true);
    deps.renderer.scrollToBottom(true, { instant: true });
  }

  return {
    render: () => {
      void renderConversationMessages();
    },
    invalidate: invalidateReplay,
    get inFlight() {
      return inFlight;
    }
  };
}
