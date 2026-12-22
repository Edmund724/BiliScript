import {
  ASR_STREAMING_PROBE_WS_RULE_ID,
  clearStreamingWsAuthRule,
  setStreamingWsAuthRule
} from "./streaming-auth-rule.js";
import { createStreamingAttempt, type StreamingFailure } from "./streaming-client.js";
import { createDriverForStreamingTarget, type StreamingTarget } from "./streaming-target.js";

function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error("已取消"));
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason ?? new Error("已取消")), { once: true });
  });
}

function readStreamingErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message) return message;
  }
  return "流式连接测试失败";
}

export async function testStreamingTargetConnection(
  target: StreamingTarget,
  signal: AbortSignal
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  let ruleInstalled = false;
  let attempt: ReturnType<typeof createStreamingAttempt> | null = null;
  try {
    const driver = await createDriverForStreamingTarget(target);
    if (driver.authHeaderValue && driver.authHeaderName === "Authorization") {
      await setStreamingWsAuthRule(ASR_STREAMING_PROBE_WS_RULE_ID, driver.url, driver.authHeaderValue);
      ruleInstalled = true;
    }
    attempt = createStreamingAttempt(driver, { onCaption: () => {} });
    await Promise.race([attempt.ready, abortPromise(signal)]);
    attempt.connection.close(false);
    return { ok: true, message: "流式连接成功" };
  } catch (error) {
    attempt?.connection.close(false);
    return { ok: false, error: readStreamingErrorMessage(error) };
  } finally {
    if (ruleInstalled) {
      await clearStreamingWsAuthRule(ASR_STREAMING_PROBE_WS_RULE_ID).catch(() => {});
    }
  }
}
