import { FEEDBACK, prepareFeedbackEvent, type FeedbackEvent } from "@biliscript/core/shared/feedback";
import { classifyFailure } from "@biliscript/core/shared/fallback-policy";
import {
  isAbortedMarkerError, isAbortNamedError, isCancelledError, isStaleRunError
} from "@biliscript/core/shared/error-helpers";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { sendRuntimeMessage } from "./messaging.js";

const catalog = createLazyLoader(async () => {
  const response = await sendRuntimeMessage({ type: "feedback-catalog" });
  if (!response.ok) throw new Error("无法读取随包平台目录");
  return response.catalog;
});

async function submit(event: FeedbackEvent): Promise<void> {
  const at = Date.now();
  const record = prepareFeedbackEvent(event, event.provider ? await catalog.load() : {});
  if (record) await sendRuntimeMessage({ type: "record-diagnostic", record: { ...record, at } });
}

function diagnosticCode(error: unknown): string | number {
  if (typeof error === "string" && Object.hasOwn(FEEDBACK.codes, error)) return error;
  const status = error && typeof error === "object" && "status" in error ? error.status : error;
  if (typeof status === "number" && status >= 100 && status <= 599 && Number.isInteger(status)) return status;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const http = /\bHTTP\s+([1-5]\d\d)\b/i.exec(message);
  if (http?.[1]) return http[1];
  if (error && typeof error === "object" && "kind" in error && typeof error.kind === "string") {
    const kind = error.kind.replace(/^asr-/, "");
    if (kind === "no-asr-config") return "config";
    if (kind === "ratelimit") return "rate-limit";
    if (Object.hasOwn(FEEDBACK.codes, kind)) return kind;
  }
  const category = classifyFailure(error instanceof Error ? error : message);
  if (category === "balance") return "quota";
  if (category === "connection") return "network";
  if (category === "first-response") return "timeout";
  return category === "other" ? "unknown" : category;
}

type DiagnosticProvider = { presetId?: string | undefined; baseUrl?: string | undefined; model?: string | undefined };

export function trackDiagnostic(feature: FeedbackEvent["feature"], stage?: FeedbackEvent["stage"]) {
  let retries = 0;
  let retryCode: string | number = "unknown";
  let settled = false;
  let provider: FeedbackEvent["provider"];
  let retryProvider: FeedbackEvent["provider"];
  let retryStage: FeedbackEvent["stage"];
  return {
    setStage(value: NonNullable<FeedbackEvent["stage"]>) {
      stage = value;
    },
    useProvider(source: DiagnosticProvider) {
      const { presetId, baseUrl, model } = source;
      provider = { ...(presetId && { presetId }), ...(baseUrl !== undefined && { baseUrl }), ...(model && { model }) };
    },
    onRetry(error: unknown, count = 1) {
      retries += count;
      retryCode = diagnosticCode(error);
      retryProvider = provider;
      retryStage = stage;
    },
    finish(result: "done" | "failed" | "partial", error?: unknown) {
      if (settled) return;
      settled = true;
      if (result === "done" && !retries) return;
      if (isCancelledError(error) || isAbortedMarkerError(error) || isAbortNamedError(error) || isStaleRunError(error)) return;
      const outcome = result === "done" ? "recovered" : result;
      const code = error === undefined ? retryCode : diagnosticCode(error);
      const source = result === "done" ? retryProvider : provider;
      const failedAt = result === "done" ? retryStage : stage;
      void submit({
        feature, outcome, retries, code, ...(failedAt && { stage: failedAt }), ...(source && { provider: source })
      }).catch(() => {});
    }
  };
}
