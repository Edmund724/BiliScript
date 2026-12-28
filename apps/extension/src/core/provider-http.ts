import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { ProviderHttpMessage, ProviderHttpResponse } from "../shared/messaging-protocol.js";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { logInfo } from "@biliscript/core/shared/logging";
import {
  checkHostPermission,
  extractOriginFromBaseUrl,
  getHostPermissionGateStatus,
  hostPermissionErrorMessage,
  makeHostPermissionGateError
} from "./host-permissions.js";
import {
  buildProviderFetchInit,
  buildProviderRequestPayload,
  errorText,
  isRequestAborted,
  makeAbortError,
  normalizeResponseStatus,
  resolveRequestTarget
} from "@biliscript/core/settings/provider-http-shared";

export type ProviderHttpRequestMessage = Omit<ProviderHttpMessage, "type">;

export type ProviderHttpRequestResult = ProviderHttpResponse;

interface InflightProviderHttpEntry {
  controller: AbortController;
  cancelRequestedAt: number | null;
}

const inflightRequests = new Map<string, InflightProviderHttpEntry>();
let requestSeq = 0;

function nextProviderHttpRequestId(): string {
  requestSeq += 1;
  return `phttp-${Date.now()}-${requestSeq}`;
}

export function cancelProviderHttpRequest(requestId: string): boolean {
  const key = String(requestId || "").trim();
  if (!key) {
    return false;
  }
  const entry = inflightRequests.get(key);
  if (!entry) {
    return false;
  }
  if (entry.cancelRequestedAt === null) {
    entry.cancelRequestedAt = Date.now();
  }
  if (!entry.controller.signal.aborted) {
    entry.controller.abort(makeAbortError());
  }
  return true;
}

export async function handleProviderHttpRequest({
  requestId,
  url,
  method,
  headers,
  body
}: ProviderHttpRequestMessage): Promise<ProviderHttpRequestResult> {
  const target = resolveRequestTarget(url, extractOriginFromBaseUrl);
  if (!target) {
    return { ok: false, error: hostPermissionErrorMessage("invalid-origin") };
  }
  const normalizedRequestId = typeof requestId === "string" ? requestId.trim() : "";
  const controller = new AbortController();
  const entry: InflightProviderHttpEntry = {
    controller,
    cancelRequestedAt: null
  };
  if (normalizedRequestId) {
    const previous = inflightRequests.get(normalizedRequestId);
    if (previous && !previous.controller.signal.aborted) {
      previous.controller.abort(makeAbortError());
    }
    inflightRequests.set(normalizedRequestId, entry);
  }
  const timeoutError = new Error("请求超时，请检查 baseUrl 或稍后重试");
  try {
    const permission = await checkHostPermission(target);
    if (controller.signal.aborted) {
      return { ok: false, error: errorText(makeAbortError()) };
    }
    if (!permission.granted) {
      return { ok: false, error: hostPermissionErrorMessage(permission.status) };
    }
    const result = await withTimeout(
      (async () => {
        const resp = await fetch(target, buildProviderFetchInit({ method, headers, body }, controller.signal));
        if (controller.signal.aborted) {
          if (resp.body && typeof resp.body.cancel === "function") {
            void resp.body.cancel().catch(() => {});
          }
          throw makeAbortError();
        }
        const text = await raceWithAbort(resp.text(), controller.signal, () => {
          if (resp.body && typeof resp.body.cancel === "function") {
            void resp.body.cancel().catch(() => {});
          }
        });
        const retryAfter = resp.status === 429 ? resp.headers.get("retry-after") : null;
        return { status: resp.status, body: text, ...(retryAfter ? { retryAfter } : {}) };
      })(),
      15000,
      timeoutError
    );
    return { ok: true, ...result };
  } catch (error) {
    if (error === timeoutError) {
      controller.abort();
    }
    return { ok: false, error: errorText(error) };
  } finally {
    if (normalizedRequestId && inflightRequests.get(normalizedRequestId) === entry) {
      inflightRequests.delete(normalizedRequestId);
    }
    if (entry.cancelRequestedAt !== null) {
      const upstreamEndedAt = Date.now();
      logInfo("[BILISCRIPT] cancel stop-loss", {
        channel: "provider-http-bg",
        requestId: normalizedRequestId,
        cancelRequestedAt: entry.cancelRequestedAt,
        upstreamEndedAt,
        stopLatencyMs: Math.max(0, upstreamEndedAt - entry.cancelRequestedAt)
      });
    }
  }
}

export async function providerFetchViaBackground(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const payload = buildProviderRequestPayload(input, init);
  if (isRequestAborted(init?.signal)) {
    throw makeAbortError();
  }
  const requestId = init?.signal ? nextProviderHttpRequestId() : undefined;
  const message: ProviderHttpMessage = {
    type: "provider-http",
    ...(requestId ? { requestId } : {}),
    ...payload
  };
  const resp = await raceWithAbort(sendRuntimeMessage(message), init?.signal, () => {
    if (requestId) {
      void sendRuntimeMessage({ type: "provider-http-cancel", requestId }).catch(() => {});
    }
  });
  if (!resp?.ok) {
    const gateStatus = getHostPermissionGateStatus(resp?.error);
    if (gateStatus) {
      throw makeHostPermissionGateError(gateStatus);
    }
    throw new Error(resp?.error || "请求失败");
  }
  return new Response(resp.body ?? "", {
    status: normalizeResponseStatus(resp.status),
    ...(resp.retryAfter ? { headers: { "retry-after": resp.retryAfter } } : {})
  });
}

export const backgroundProviderHttp = createBrowserHttpStreamPort({
  fetchImpl: providerFetchViaBackground,
  supportsStreaming: false
});

function raceWithAbort<T>(
  pending: Promise<T>,
  signal?: AbortSignal | null,
  onAbortAction?: () => void
): Promise<T> {
  if (!signal) {
    return pending;
  }
  if (signal.aborted) {
    onAbortAction?.();
    return Promise.reject(makeAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      onAbortAction?.();
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending
      .then(
        (value) => {
          if (settled) {
            return;
          }
          settled = true;
          resolve(value);
        },
        (error) => {
          if (settled) {
            return;
          }
          settled = true;
          reject(error);
        }
      )
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
