import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import { normalizeVideoQuestions, QUESTIONS_MARKER } from "@biliscript/core/ai/video-questions";
import { formatClock } from "@biliscript/core/shared/clock-text";
import type { ReaderStreamChatEvent } from "./host-contracts";

export function formatDisplayedOverview(value: OverviewAnalysis | undefined): string {
  if (!value) return "";
  const chapters = value.chapters.map(({ from, title, summary }, index) =>
    [`第${index + 1}段`, formatClock(from, { hours: "auto" }), title, summary].filter(Boolean).join(" ")
  );
  const content = [value.summary, ...chapters].filter(Boolean).join("\n");
  if (!content) return "";
  return "<video_overview>\n" + content.replaceAll("<", "&lt;") + "\n</video_overview>";
}

const CLOSING_MARKER = "</bs-questions>";

function tailStart(text: string, final: boolean): number {
  const start = text.lastIndexOf(QUESTIONS_MARKER);
  if (start >= 0) {
    const tail = text.slice(start + QUESTIONS_MARKER.length).trim();
    if (!tail && !final) return start;
    if (tail.startsWith("[")) {
      const array = /^\[(?:"(?:\\.|[^"\\])*"|[^\]"])*\]/s.exec(tail)?.[0];
      const rest = array ? tail.slice(array.length).trim() : "";
      if (!rest || rest === CLOSING_MARKER || (!final && CLOSING_MARKER.startsWith(rest))) return start;
    }
  }
  const partial = text.lastIndexOf("<");
  if (!final && partial >= 0 && QUESTIONS_MARKER.startsWith(text.slice(partial))) return partial;
  return text.length;
}

function parseQuestions(tail: string): string[] {
  const text = tail.slice(QUESTIONS_MARKER.length).trim();
  try {
    return normalizeVideoQuestions(JSON.parse(text.endsWith(CLOSING_MARKER) ? text.slice(0, -CLOSING_MARKER.length) : text));
  } catch {
    return [];
  }
}

export function createVideoAnswerFilter(emit: (event: ReaderStreamChatEvent) => void) {
  let pending = "";

  function consume(data: string, final: boolean) {
    const text = pending + data;
    const start = tailStart(text, final);
    pending = text.slice(start);
    if (start > 0) emit({ type: "token", data: text.slice(0, start) });
  }

  return (event: ReaderStreamChatEvent): void => {
    switch (event.type) {
      case "token":
        return consume(event.data, false);
      case "stream-reset":
        pending = "";
        return emit(event);
      case "tool-turn":
        consume("", true);
        pending = "";
        return emit({
          ...event,
          messages: event.messages.map(message => message.role === "assistant"
            ? { ...message, content: message.content.slice(0, tailStart(message.content, true)) }
            : message)
        });
      case "done": {
        consume("", true);
        const questions = pending ? parseQuestions(pending) : [];
        return emit(questions.length ? { type: "done", questions } : event);
      }
      default:
        return emit(event);
    }
  };
}
