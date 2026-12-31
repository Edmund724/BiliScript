import { fnv1a32 } from "../shared/text-primitives.js";

export interface QuizAnswer {
  question: string;
  selected: number[];
  submitted: boolean;
  revealedOnly: boolean;
}

export interface QuizProgress {
  messageId: string;
  card: string;
  answer: QuizAnswer;
}

export interface QuizPatch {
  messageId: string;
  card: string;
  answer: QuizAnswer | null;
}

export interface QuizProgressStore {
  getQuizProgress(id: string): Promise<QuizProgress[]>;
  patchQuizProgress(id: string, patch: QuizPatch): Promise<void>;
}

export function quizMessageId(message: { id?: string; content?: string }, index: number): string {
  return message.id || `legacy:${index}:${fnv1a32(message.content ?? "")}`;
}
