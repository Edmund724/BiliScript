import { SUPPORTED_MCP_PROTOCOL_VERSIONS } from "./constants.mjs";

const DEFAULT_CONNECT_TIMEOUT_MS = 15000;
const DEFAULT_CALL_TIMEOUT_MS = 60000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TOOL_LIST_PAGES = 20;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createAbortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) {
    reason.aborted = true;
    return reason;
  }
  const error = new Error(typeof reason === "string" && reason ? reason : "请求已取消");
  error.name = "AbortError";
  error.aborted = true;
  return error;
}

function createLinkedSignal(timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => {
    controller.abort(createAbortError(externalSignal));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(createAbortError(externalSignal));
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`MCP HTTP 请求超时（${timeoutMs}ms）`));
      }, timeoutMs)
    : null;
  timer?.unref?.();
  return {
    signal: controller.signal,
    controller,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    }
  };
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("MCP HTTP 响应体积超过上限");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("MCP HTTP 响应体积超过上限");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let eventName = "message";
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : "";
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") {
      eventName = value || "message";
    } else if (field === "data") {
      dataLines.push(value);
    }
  }
  if (dataLines.length === 0) return null;
  return { event: eventName, data: dataLines.join("\n") };
}

async function consumeSseStream(response, onEvent, { maxBytes = MAX_RESPONSE_BYTES, unbounded = false } = {}) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (!unbounded) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          throw new Error("MCP SSE 响应体积超过上限");
        }
      }
      buffer += decoder.decode(value, { stream: true });
      let separatorMatch = buffer.match(/\r?\n\r?\n/);
      while (separatorMatch && separatorMatch.index !== undefined) {
        const block = buffer.slice(0, separatorMatch.index);
        buffer = buffer.slice(separatorMatch.index + separatorMatch[0].length);
        const parsed = parseSseBlock(block);
        if (parsed) {
          const stop = onEvent(parsed);
          if (stop === true) {
            await reader.cancel().catch(() => {});
            return;
          }
        }
        separatorMatch = buffer.match(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const parsed = parseSseBlock(buffer);
      if (parsed) onEvent(parsed);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function extractMatchingJsonRpc(parsed, expectedId) {
  if (Array.isArray(parsed)) {
    return parsed.find((item) => isPlainObject(item) && item.id === expectedId) || null;
  }
  if (isPlainObject(parsed) && parsed.id === expectedId) {
    return parsed;
  }
  return null;
}

function unwrapJsonRpcResponse(message) {
  if (message.error) {
    const error = new Error(String(message.error?.message || "MCP 服务端返回错误"));
    if (typeof message.error?.code === "number") error.code = message.error.code;
    throw error;
  }
  return message.result;
}

export function createHttpMcpClient(
  serverConfig,
  {
    fetchImpl = globalThis.fetch,
    clientInfo = { name: "biliscript-bridge", version: "1.0.0" },
    onClose
  } = {}
) {
  let mode = serverConfig.transport === "sse" ? "sse" : "streamable";
  let connected = false;
  let closed = false;
  let connectingPromise = null;
  let nextId = 1;
  let sessionId = null;
  let protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
  let serverInfo = null;
  let capabilities = {};
  let sseEndpointUrl = null;
  let sseStreamController = null;
  const ssePending = new Map();
  const activeControllers = new Set();

  const buildHeaders = (extra = {}) => {
    const headers = {};
    if (serverConfig.headers) {
      for (const [key, value] of Object.entries(serverConfig.headers)) {
        headers[key] = value;
      }
    }
    if (sessionId) {
      headers["mcp-session-id"] = sessionId;
    }
    if (connected && protocolVersion) {
      headers["mcp-protocol-version"] = protocolVersion;
    }
    for (const [key, value] of Object.entries(extra)) {
      headers[key] = value;
    }
    return headers;
  };

  const rejectSsePending = (message) => {
    for (const [id, entry] of ssePending) {
      ssePending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(new Error(message));
    }
  };

  const postCancellationBestEffort = (targetUrl, requestId, reason) => {
    const cancelController = new AbortController();
    const timer = setTimeout(() => cancelController.abort(), 1500);
    timer.unref?.();
    void fetchImpl(targetUrl, {
      method: "POST",
      headers: buildHeaders({
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId, reason }
      }),
      signal: cancelController.signal
    })
      .then((res) => res.body?.cancel?.().catch(() => {}))
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  };

  const postStreamable = async (payload, { expectResponse = true, timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, signal } = {}) => {
    if (signal?.aborted) throw createAbortError(signal);
    const linked = createLinkedSignal(timeoutMs, signal);
    activeControllers.add(linked.controller);
    try {
      const response = await fetchImpl(serverConfig.url, {
        method: "POST",
        headers: buildHeaders({
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        }),
        body: JSON.stringify(payload),
        signal: linked.signal
      });
      const returnedSessionId = response.headers.get("mcp-session-id");
      if (returnedSessionId && returnedSessionId.trim()) {
        sessionId = returnedSessionId.trim();
      }
      if (!expectResponse && (response.status === 202 || response.status === 204 || response.status === 200)) {
        await response.body?.cancel?.().catch(() => {});
        return null;
      }
      if (!response.ok) {
        const errBody = await readBoundedText(response, 4096).catch(() => "");
        const error = new Error(
          `MCP HTTP 请求失败（HTTP ${response.status}）${errBody ? `: ${errBody.slice(0, 200)}` : ""}`
        );
        error.httpStatus = response.status;
        throw error;
      }
      const contentType = String(response.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("text/event-stream")) {
        let matched = null;
        await consumeSseStream(response, (event) => {
          let parsed;
          try {
            parsed = JSON.parse(event.data);
          } catch {
            return false;
          }
          const hit = extractMatchingJsonRpc(parsed, payload.id);
          if (hit) {
            matched = hit;
            return true;
          }
          return false;
        });
        if (!matched) {
          throw new Error("MCP SSE 响应流未返回对应请求的 JSON-RPC 结果");
        }
        return unwrapJsonRpcResponse(matched);
      }
      const bodyText = await readBoundedText(response);
      if (!bodyText.trim()) {
        if (!expectResponse) return null;
        throw new Error("MCP HTTP 响应为空");
      }
      let parsed;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        throw new Error("MCP HTTP 响应不是有效的 JSON");
      }
      const matched = extractMatchingJsonRpc(parsed, payload.id);
      if (!matched) {
        throw new Error("MCP HTTP 响应缺少匹配的 JSON-RPC id");
      }
      return unwrapJsonRpcResponse(matched);
    } catch (error) {
      if (expectResponse && (signal?.aborted || linked.didTimeout())) {
        postCancellationBestEffort(
          serverConfig.url,
          payload.id,
          signal?.aborted ? "cancelled" : "timeout"
        );
      }
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
      if (linked.didTimeout()) {
        throw new Error(`MCP HTTP 请求超时（${payload.method}，${timeoutMs}ms）`);
      }
      throw error;
    } finally {
      activeControllers.delete(linked.controller);
      linked.cleanup();
    }
  };

  const openLegacySseStream = async ({ timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, signal } = {}) => {
    if (signal?.aborted) throw createAbortError(signal);
    const baseOrigin = new URL(serverConfig.url).origin;
    const streamController = new AbortController();
    sseStreamController = streamController;
    const response = await fetchImpl(serverConfig.url, {
      method: "GET",
      headers: buildHeaders({ accept: "text/event-stream" }),
      signal: streamController.signal
    });
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new Error(`MCP SSE 连接失败（HTTP ${response.status}）`);
    }
    let resolveEndpoint;
    let rejectEndpoint;
    let endpointResolved = false;
    const endpointPromise = new Promise((resolve, reject) => {
      resolveEndpoint = resolve;
      rejectEndpoint = reject;
    });

    const onAbort = () => {
      if (!endpointResolved) {
        streamController.abort();
        rejectEndpoint(createAbortError(signal));
      }
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      if (!endpointResolved) {
        streamController.abort();
        rejectEndpoint(new Error(`等待 MCP SSE endpoint 事件超时（${timeoutMs}ms）`));
      }
    }, timeoutMs);
    timer.unref?.();

    const finishEndpointWait = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    void consumeSseStream(
      response,
      (event) => {
        if (event.event === "endpoint") {
          const rawEndpoint = event.data.trim();
          let resolvedUrl;
          try {
            resolvedUrl = new URL(rawEndpoint, serverConfig.url);
          } catch {
            if (!endpointResolved) {
              endpointResolved = true;
              finishEndpointWait();
              rejectEndpoint(new Error("MCP SSE endpoint 地址无效"));
            }
            return true;
          }
          if (resolvedUrl.protocol !== "http:" && resolvedUrl.protocol !== "https:") {
            streamController.abort();
            if (!endpointResolved) {
              endpointResolved = true;
              finishEndpointWait();
              rejectEndpoint(new Error("MCP SSE endpoint 协议无效"));
            }
            return true;
          }
          if (resolvedUrl.origin !== baseOrigin) {
            streamController.abort();
            if (!endpointResolved) {
              endpointResolved = true;
              finishEndpointWait();
              rejectEndpoint(new Error(`MCP SSE endpoint 必须与服务地址同源（拒绝异源 ${resolvedUrl.origin}）`));
            }
            return true;
          }
          sseEndpointUrl = resolvedUrl.toString();
          if (!endpointResolved) {
            endpointResolved = true;
            finishEndpointWait();
            resolveEndpoint(sseEndpointUrl);
          }
          return false;
        }
        let parsed;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return false;
        }
        const messages = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of messages) {
          if (!isPlainObject(item) || !Object.prototype.hasOwnProperty.call(item, "id")) continue;
          const entry = ssePending.get(item.id);
          if (!entry) continue;
          try {
            entry.resolve(unwrapJsonRpcResponse(item));
          } catch (error) {
            entry.reject(error);
          }
        }
        return false;
      },
      { unbounded: true }
    )
      .catch(() => {})
      .finally(() => {
        if (!endpointResolved) {
          endpointResolved = true;
          finishEndpointWait();
          rejectEndpoint(new Error("MCP SSE 连接在收到 endpoint 前已断开"));
        }
        if (sseStreamController === streamController) {
          sseStreamController = null;
          sseEndpointUrl = null;
          connected = false;
          rejectSsePending("MCP SSE 连接已断开");
          onClose?.();
        }
      });

    return endpointPromise;
  };

  const sendLegacySseRequest = async (
    method,
    params,
    { expectResponse = true, timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, signal } = {}
  ) => {
    if (signal?.aborted) throw createAbortError(signal);
    if (!sseEndpointUrl) throw new Error("MCP SSE 通道尚未就绪");
    const id = expectResponse ? nextId++ : undefined;
    const payload = {
      jsonrpc: "2.0",
      ...(expectResponse ? { id } : {}),
      method,
      ...(params !== undefined ? { params } : {})
    };
    if (!expectResponse) {
      const linked = createLinkedSignal(Math.min(timeoutMs, 5000), signal);
      try {
        const res = await fetchImpl(sseEndpointUrl, {
          method: "POST",
          headers: buildHeaders({ "content-type": "application/json" }),
          body: JSON.stringify(payload),
          signal: linked.signal
        });
        await res.body?.cancel?.().catch(() => {});
      } finally {
        linked.cleanup();
      }
      return null;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        ssePending.delete(id);
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const finishResolve = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const finishReject = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onAbort = () => {
        if (settled) return;
        postCancellationBestEffort(sseEndpointUrl, id, "cancelled");
        finishReject(createAbortError(signal));
      };
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            postCancellationBestEffort(sseEndpointUrl, id, "timeout");
            finishReject(new Error(`MCP SSE 请求超时（${method}，${timeoutMs}ms）`));
          }, timeoutMs)
        : null;
      timer?.unref?.();
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      ssePending.set(id, {
        resolve: finishResolve,
        reject: finishReject,
        timer,
        signal,
        onAbort
      });

      const postLinked = createLinkedSignal(timeoutMs, signal);
      activeControllers.add(postLinked.controller);
      void fetchImpl(sseEndpointUrl, {
        method: "POST",
        headers: buildHeaders({
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        }),
        body: JSON.stringify(payload),
        signal: postLinked.signal
      })
        .then(async (res) => {
          if (!res.ok) {
            const errBody = await readBoundedText(res, 2048).catch(() => "");
            finishReject(new Error(`MCP SSE POST 失败（HTTP ${res.status}）${errBody ? `: ${errBody.slice(0, 200)}` : ""}`));
            return;
          }
          if (res.status === 202 || res.status === 204) {
            await res.body?.cancel?.().catch(() => {});
            return;
          }
          const contentType = String(res.headers.get("content-type") || "").toLowerCase();
          if (contentType.includes("application/json")) {
            const text = await readBoundedText(res);
            if (!text.trim()) return;
            const parsed = JSON.parse(text);
            const matched = extractMatchingJsonRpc(parsed, id);
            if (matched) {
              try {
                finishResolve(unwrapJsonRpcResponse(matched));
              } catch (error) {
                finishReject(error);
              }
            }
          } else {
            await res.body?.cancel?.().catch(() => {});
          }
        })
        .catch((error) => {
          if (!settled) {
            finishReject(signal?.aborted ? createAbortError(signal) : error);
          }
        })
        .finally(() => {
          activeControllers.delete(postLinked.controller);
          postLinked.cleanup();
        });
    });
  };

  const applyInitResult = (initResult) => {
    if (isPlainObject(initResult)) {
      if (typeof initResult.protocolVersion === "string" && initResult.protocolVersion.trim()) {
        protocolVersion = initResult.protocolVersion.trim();
      }
      serverInfo = isPlainObject(initResult.serverInfo) ? initResult.serverInfo : null;
      capabilities = isPlainObject(initResult.capabilities) ? initResult.capabilities : {};
    }
  };

  const initializeStreamable = async ({ timeoutMs, signal }) => {
    const id = nextId++;
    const initResult = await postStreamable(
      {
        jsonrpc: "2.0",
        id,
        method: "initialize",
        params: {
          protocolVersion: SUPPORTED_MCP_PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo
        }
      },
      { expectResponse: true, timeoutMs, signal }
    );
    applyInitResult(initResult);
    connected = true;
    await postStreamable(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { expectResponse: false, timeoutMs: Math.min(timeoutMs, 5000), signal }
    ).catch(() => {});
    return { protocolVersion, serverInfo, capabilities, mode: "streamable" };
  };

  const initializeLegacySse = async ({ timeoutMs, signal }) => {
    await openLegacySseStream({ timeoutMs, signal });
    try {
      const initResult = await sendLegacySseRequest(
        "initialize",
        {
          protocolVersion: SUPPORTED_MCP_PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo
        },
        { expectResponse: true, timeoutMs, signal }
      );
      applyInitResult(initResult);
      connected = true;
      await sendLegacySseRequest("notifications/initialized", undefined, {
        expectResponse: false,
        timeoutMs: Math.min(timeoutMs, 5000),
        signal
      }).catch(() => {});
      return { protocolVersion, serverInfo, capabilities, mode: "sse" };
    } catch (error) {
      await close();
      throw error;
    }
  };

  const connect = async ({ timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, signal } = {}) => {
    if (closed) closed = false;
    if (connected) {
      return { protocolVersion, serverInfo, capabilities, mode };
    }
    if (connectingPromise) return connectingPromise;
    connectingPromise = (async () => {
      if (mode === "sse") {
        return initializeLegacySse({ timeoutMs, signal });
      }
      try {
        return await initializeStreamable({ timeoutMs, signal });
      } catch (error) {
        const status = error?.httpStatus;
        if (serverConfig.transport !== "sse" && (status === 404 || status === 405 || status === 400)) {
          mode = "sse";
          return initializeLegacySse({ timeoutMs, signal });
        }
        throw error;
      }
    })().finally(() => {
      connectingPromise = null;
    });
    return connectingPromise;
  };

  const sendRpc = async (method, params, options) => {
    await connect(options);
    if (mode === "sse") {
      return sendLegacySseRequest(method, params, { expectResponse: true, ...options });
    }
    const id = nextId++;
    return postStreamable(
      {
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {})
      },
      { expectResponse: true, ...options }
    );
  };

  const ping = async ({ timeoutMs = 5000, signal } = {}) => {
    try {
      await sendRpc("ping", {}, { timeoutMs, signal });
      return true;
    } catch (error) {
      if (error?.code === -32601) {
        await sendRpc("tools/list", {}, { timeoutMs, signal });
        return true;
      }
      throw error;
    }
  };

  const listTools = async ({ timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, signal } = {}) => {
    const tools = [];
    let cursor;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await sendRpc("tools/list", cursor ? { cursor } : {}, { timeoutMs, signal });
      if (Array.isArray(result?.tools)) {
        tools.push(...result.tools);
      }
      const nextCursor = typeof result?.nextCursor === "string" && result.nextCursor.trim()
        ? result.nextCursor.trim()
        : "";
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return tools;
  };

  const callTool = async (name, args = {}, { timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, signal } = {}) =>
    sendRpc(
      "tools/call",
      {
        name,
        arguments: isPlainObject(args) ? args : {}
      },
      { timeoutMs, signal }
    );

  const close = async () => {
    closed = true;
    connected = false;
    for (const controller of activeControllers) {
      controller.abort();
    }
    activeControllers.clear();
    if (sseStreamController) {
      const activeSse = sseStreamController;
      sseStreamController = null;
      sseEndpointUrl = null;
      activeSse.abort();
    }
    rejectSsePending("MCP HTTP 连接已关闭");
    if (mode === "streamable" && sessionId) {
      const closingSessionId = sessionId;
      sessionId = null;
      const deleteController = new AbortController();
      const timer = setTimeout(() => deleteController.abort(), 1500);
      timer.unref?.();
      try {
        const res = await fetchImpl(serverConfig.url, {
          method: "DELETE",
          headers: buildHeaders({ "mcp-session-id": closingSessionId }),
          signal: deleteController.signal
        });
        await res.body?.cancel?.().catch(() => {});
      } catch {
      } finally {
        clearTimeout(timer);
      }
    }
  };

  return {
    get transport() {
      return mode;
    },
    connect,
    ping,
    listTools,
    callTool,
    close,
    isConnected: () => connected,
    getSessionId: () => sessionId,
    getServerInfo: () => serverInfo
  };
}
