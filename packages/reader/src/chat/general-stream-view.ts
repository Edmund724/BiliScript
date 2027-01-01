import {
  buildGeneralSegmentCards,
  findLatestSegmentId,
  getMessageSegmentId,
  type GeneralSegmentCard
} from "@biliscript/core/ai/general-stream";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";

interface GeneralStreamViewDeps {
  activeSegmentId: string;
  parallel: boolean;
  onRequestReplay(): void;
  onSegmentChanged(id: string): void;
  onHistoryChanged(cards: readonly GeneralSegmentCard[], currentId: string | null, pending: boolean): void;
}

export type GeneralStreamViewController = ReturnType<typeof createGeneralStreamView>;

export function createGeneralStreamView(deps: GeneralStreamViewDeps) {
  let current = deps.activeSegmentId;
  let parallel = deps.parallel;
  let explicit = false;
  let pending = false;

  function activate(id: string) {
    if (current !== id || parallel) deps.onSegmentChanged(id);
    current = id;
    parallel = false;
    pending = false;
  }

  function refresh(history: readonly ChatSessionMessage[]) {
    const cards = buildGeneralSegmentCards(history).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!pending && !parallel && !cards.some(card => card.segmentId === current)) {
      explicit = false;
      activate(findLatestSegmentId(history) ?? "");
    }
    deps.onHistoryChanged(cards, pending || parallel ? null : current || null, pending);
  }

  return {
    refresh,
    get pending() { return pending; },
    get currentId() { return pending || parallel ? "" : current; },
    get selectedId() { return explicit ? current : null; },
    newSegment() {
      pending = true;
      explicit = false;
      deps.onRequestReplay();
    },
    selectSegment(id: string) {
      activate(id);
      explicit = true;
      deps.onRequestReplay();
    },
    beginTurn(id: string) {
      const changed = current !== id || pending || parallel;
      activate(id);
      return changed;
    },
    visibleIndices(history: readonly ChatSessionMessage[]) {
      refresh(history);
      const indices: number[] = [];
      if (!pending && !parallel && current) {
        history.forEach((message, index) => {
          if (getMessageSegmentId(message) === current) indices.push(index);
        });
      }
      return indices;
    }
  };
}
