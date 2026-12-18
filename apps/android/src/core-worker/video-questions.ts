import { isOverviewShape } from "@biliscript/core/ai/l1-chapter-index";
import { normalizeVideoQuestions, QUESTIONS_MARKER } from "@biliscript/core/ai/video-questions";
import { formatClock } from "@biliscript/core/shared/clock-text";
import type { ReaderStreamChatEvent } from "./host-contracts";

export function formatDisplayedOverview(value: unknown): string {
  if (!isOverviewShape(value)) return "";
  const chapters = value.chapters.map(({ from, title, summary }, index) =>
    [`第${index + 1}段`, formatClock(from, { hours: "auto" }), title, summary].filter(Boolean).join(" ")
  );
  const content = [value.summary, ...chapters].filter(Boolean).join("\n");
  if (!content) return "";
  return "<video_overview>\n" + content.replaceAll("<", "&lt;") + "\n</video_overview>";
}

function parseQuestions(text: string): string[] {
  try {
    return normalizeVideoQuestions(JSON.parse(text.trim().replace(/<\/bs-questions>$/, "")));
  } catch {
    return [];
  }
}

export function createVideoAnswerFilter() {
  let pending = "";
  let metadata: string | undefined;

  function consume(data: string): string {
    if (metadata !== undefined) {
      metadata += data;
      return "";
    }
    const text = pending + data;
    pending = "";
    const marker = text.indexOf(QUESTIONS_MARKER);
    if (marker >= 0) {
      metadata = text.slice(marker + QUESTIONS_MARKER.length);
      return text.slice(0, marker);
    }
    // Never publish a partial delimiter, even when generation stops mid-token.
    const start = text.lastIndexOf("<");
    if (start >= 0 && QUESTIONS_MARKER.startsWith(text.slice(start))) {
      pending = text.slice(start);
      return text.slice(0, start);
    }
    return text;
  }

  return (event: ReaderStreamChatEvent): ReaderStreamChatEvent | undefined => {
    switch (event.type) {
      case "token": {
        const data = consume(event.data);
        return data ? { type: "token", data } : undefined;
      }
      case "stream-reset":
      case "tool-turn":
        pending = "";
        metadata = undefined;
        if (event.type === "stream-reset") return event;
        return {
          ...event,
          messages: event.messages.map(message => message.role === "assistant"
            ? { ...message, content: message.content.split(QUESTIONS_MARKER, 1)[0] ?? "" }
            : message)
        };
      case "done": {
        const questions = metadata ? parseQuestions(metadata) : [];
        return questions.length ? { type: "done", questions } : event;
      }
      default:
        return event;
    }
  };
}
