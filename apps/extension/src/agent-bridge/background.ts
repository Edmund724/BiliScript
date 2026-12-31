import { publicDmUrl } from "@biliscript/core/bilibili/bridge-public";
import { hasHostPermission } from "../core/host-permissions.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "@biliscript/core/settings/validators";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { serializeBridgeErrorFields, type AgentBridgeErrorCode } from "./error-meta.js";
import {
  createAgentBridgeHelloSession,
  createAgentBridgePairingSession,
  getStoredAgentBridgeToken,
  normalizeAgentBridgePairingCode,
  setAgentBridgeToken,
  type AgentBridgeHelloSession,
  type AgentBridgePairingChallengeStep
} from "./auth.js";
import { createPublicBiliTransport } from "./public-transport.js";
import { createAgentBridgeCommandRouter, type AgentBridgeCommandRouter } from "./command-router.js";
import type {
  AgentBridgeHostCallOptions,
  AgentBridgeHostCommand,
  AgentBridgeHostRequestOf,
  AgentBridgeHostResponseOf,
  AgentBridgeWireHostResponse
} from "./host-protocol.js";
import {
  AGENT_BRIDGE_ALARM,
  AGENT_BRIDGE_PROTOCOL,
  AGENT_BRIDGE_PROTOCOL_VERSION,
  buildAgentBridgeDiagnostics,
  redactAgentBridgeDiagnosticText,
  sanitizeAgentBridgeAsrDiagnostics,
  type AgentBridgeAsrDiagnostics,
  type AgentBridgeAsrProgress,
  type AgentBridgeConnectResult,
  type AgentBridgeDiagnosticCheck,
  type AgentBridgeDiagnosticContext,
  type AgentBridgePairErrorReason,
  type AgentBridgePairResult,
  type AgentBridgeWireAuthRequired,
  type AgentBridgeWireHelloAck,
  type AgentBridgeWirePairChallenge,
  type AgentBridgeWirePairComplete,
  type AgentBridgeWirePairError
} from "./protocol.js";

export {
  buildAgentBridgeDiagnostics,
  redactAgentBridgeDiagnosticText,
  type AgentBridgeDiagnosticContext
};

const RECONNECT_BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000] as const;
const CONNECTION_TIMEOUT_MS = 3000;
const PAIRING_TIMEOUT_MS = 8000;
const BRIDGE_OFFLINE_ERROR = "本地 Agent Bridge 未连接";
const HOST_CANCELLED_ERROR = "请求已取消";
const rejectBridgeOffline = () => Promise.reject(new Error(BRIDGE_OFFLINE_ERROR));

export interface AgentBridgeDeps {
  getConfig: () => Promise<{ enabled: boolean; url: string }>;
  getToken?: () => Promise<string | null>;
  saveToken?: (token: string) => Promise<string>;
  onPaired?: () => Promise<void>;
  hasPermission?: (url: string) => Promise<boolean>;
  getAsrDiagnostics?: () => Promise<AgentBridgeAsrDiagnostics | undefined>;
  router?: Pick<AgentBridgeCommandRouter, "execute">;
}

export interface TestAgentBridgeConnectionDeps {
  getToken?: () => Promise<string | null>;
  hasPermission?: (url: string) => Promise<boolean>;
}

export interface PairAgentBridgeDeps {
  saveToken?: (token: string) => Promise<string>;
  hasPermission?: (url: string) => Promise<boolean>;
}

export interface WireRequest {
  type: "request";
  id: string;
  command: string;
  options?: unknown;
  [key: string]: unknown;
}

export type WireResponse =
  | { type: "progress"; id: string; progress: AgentBridgeAsrProgress }
  | { type: "response"; id: string; ok: true; result: unknown }
  | {
      type: "response";
      id: string;
      ok: false;
      error: string;
      error_code?: AgentBridgeErrorCode;
      retryable?: boolean;
      repair_hint?: string;
    };

interface AuthenticatedBridgeSocketOptions {
  url: string;
  token: string | null;
  timeoutMs?: number;
  keepAlive: boolean;
  onAuthenticated?: (versionInfo: { bridgeVersion?: string; protocolVersion?: number }) => void;
  onRequest?: (request: WireRequest, reply: (payload: WireResponse) => void) => void;
  onClose?: (result: AgentBridgeConnectResult, wasAuthenticated: boolean) => void;
}

interface AuthenticatedBridgeSession {
  readonly url: string;
  readonly token: string | null;
  readonly ready: Promise<AgentBridgeConnectResult>;
  isAuthenticated: () => boolean;
  isClosed: () => boolean;
  getCapabilities: () => string[];
  sendHostRequest: <C extends AgentBridgeHostCommand>(
    command: C,
    options?: AgentBridgeHostRequestOf<C>,
    callOptions?: AgentBridgeHostCallOptions
  ) => Promise<AgentBridgeHostResponseOf<C>>;
  cancelHostRequest: (requestId: string) => boolean;
  dispose: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWireRequest(value: unknown): value is WireRequest {
  return (
    isRecord(value) &&
    value.type === "request" &&
    typeof value.id === "string" &&
    typeof value.command === "string" &&
    value.command.length > 0
  );
}

function isWireHelloAck(value: unknown): value is AgentBridgeWireHelloAck {
  return (
    isRecord(value) &&
    value.type === "hello-ack" &&
    typeof value.nonce === "string" &&
    typeof value.hmac === "string"
  );
}

interface ParsedHelloAckVersion {
  bridgeVersion?: string;
  protocolVersion?: number;
  outdated: boolean;
}

function evaluateHelloAckVersion(ack: AgentBridgeWireHelloAck): ParsedHelloAckVersion {
  const bridgeVersion = typeof ack.bridgeVersion === "string" && ack.bridgeVersion.trim()
    ? ack.bridgeVersion.trim()
    : undefined;
  const protocolVersion = typeof ack.protocolVersion === "number" && Number.isInteger(ack.protocolVersion)
    ? ack.protocolVersion
    : undefined;
  const outdated = protocolVersion === undefined || protocolVersion < AGENT_BRIDGE_PROTOCOL_VERSION;
  return {
    ...(bridgeVersion !== undefined ? { bridgeVersion } : {}),
    ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    outdated
  };
}

function isWireAuthRequired(value: unknown): value is AgentBridgeWireAuthRequired {
  return isRecord(value) && value.type === "auth-required";
}

function isWirePairChallenge(value: unknown): value is AgentBridgeWirePairChallenge {
  return (
    isRecord(value) &&
    value.type === "pair-challenge" &&
    typeof value.serverPub === "string" &&
    typeof value.serverNonce === "string"
  );
}

function isWirePairComplete(value: unknown): value is AgentBridgeWirePairComplete {
  return (
    isRecord(value) &&
    value.type === "pair-complete" &&
    typeof value.serverProof === "string" &&
    typeof value.iv === "string" &&
    typeof value.ciphertext === "string"
  );
}

function isWirePairError(value: unknown): value is AgentBridgeWirePairError {
  return isRecord(value) && value.type === "pair-error";
}

function defaultHasBridgePermission(url: string): Promise<boolean> {
  return hasHostPermission(url);
}

function tryCreateBridgeSocket(url: string): WebSocket | null {
  try {
    return new WebSocket(url, AGENT_BRIDGE_PROTOCOL);
  } catch {
    return null;
  }
}

function detachAndCloseSocket(socket: WebSocket): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
  try {
    socket.close();
  } catch {
  }
}

function mapPairErrorMessage(reason: AgentBridgePairErrorReason, attemptsLeft?: number): string {
  switch (reason) {
    case "invalid-code":
      if (typeof attemptsLeft === "number" && attemptsLeft > 0) {
        return `配对码不正确，还剩 ${attemptsLeft} 次机会`;
      }
      return "配对码错误次数过多已作废，请在客户端或终端重新获取";
    case "expired":
      return "配对码已过期，请在客户端或终端重新获取";
    case "no-active-pairing":
      return "本地 Bridge 尚未开启配对，请在 DSH / MCP 触发一次调用或运行 biliscript pair 获取 4 位配对码";
    case "permission-denied":
      return "尚未授予本地连接权限";
    case "verification-failed":
      return "配对安全校验失败，请确认本地 Bridge 服务正常后重试";
    case "unreachable":
      return "无法连接本地 Bridge，请确认服务已启动";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

function pairFailure(reason: AgentBridgePairErrorReason, attemptsLeft?: number): AgentBridgePairResult {
  return {
    connected: false,
    reason,
    ...(attemptsLeft !== undefined ? { attemptsLeft } : {}),
    error: mapPairErrorMessage(reason, attemptsLeft)
  };
}

function connectAuthenticatedBridgeSocket(options: AuthenticatedBridgeSocketOptions): AuthenticatedBridgeSession {
  const { url, token, timeoutMs = CONNECTION_TIMEOUT_MS, keepAlive, onAuthenticated, onRequest, onClose } = options;
  const active = tryCreateBridgeSocket(url);
  if (!active) {
    return {
      url,
      token,
      ready: Promise.resolve({ connected: false }),
      isAuthenticated: () => false,
      isClosed: () => true,
      getCapabilities: () => [],
      sendHostRequest: rejectBridgeOffline,
      cancelHostRequest: () => false,
      dispose: () => {}
    };
  }

  let closed = false;
  let disposed = false;
  let authenticated = false;
  let opened = false;
  let receivedMessage = false;
  let verifyingAck = false;
  let helloSession: AgentBridgeHelloSession | null = null;
  let hostCapabilities: string[] = [];
  let hostRequestSeq = 0;
  const pendingHostRequests = new Map<
    string,
    [
      (value: unknown) => void,
      (error: Error) => void,
      ReturnType<typeof setTimeout>,
      AbortSignal | undefined,
      () => void
    ]
  >();
  let readySettled = false;
  let settleReady!: (result: AgentBridgeConnectResult) => void;
  const ready = new Promise<AgentBridgeConnectResult>((resolve) => {
    settleReady = resolve;
  });

  const resolveReady = (result: AgentBridgeConnectResult): void => {
    if (readySettled) return;
    readySettled = true;
    settleReady(result);
  };

  const takePendingHost = (id: string) => {
    const entry = pendingHostRequests.get(id);
    if (!entry) return null;
    pendingHostRequests.delete(id);
    clearTimeout(entry[2]);
    entry[3]?.removeEventListener("abort", entry[4]);
    return entry;
  };

  let timeout: ReturnType<typeof setTimeout> | null = setTimeout(
    () => closeWithResult({ connected: false }),
    timeoutMs
  );

  const clearTimer = (): void => {
    if (!timeout) return;
    clearTimeout(timeout);
    timeout = null;
  };

  const sendJson = (payload: unknown): void => {
    if (!closed && active.readyState === WebSocket.OPEN) {
      active.send(JSON.stringify(payload));
    }
  };

  const closeWithResult = (result: AgentBridgeConnectResult): void => {
    if (closed) return;
    closed = true;
    const wasAuthenticated = authenticated;
    authenticated = false;
    clearTimer();
    for (const id of pendingHostRequests.keys()) {
      takePendingHost(id)?.[1](new Error("本地 Agent Bridge 连接已断开"));
    }
    detachAndCloseSocket(active);
    if (!disposed) {
      onClose?.(result, wasAuthenticated);
      resolveReady(result);
      return;
    }
    resolveReady({ connected: false });
  };

  const startHandshake = (): void => {
    if (closed || opened) return;
    opened = true;
    if (!token) {
      try {
        sendJson({ type: "pair-probe", role: "extension", version: 1 });
      } catch {
        closeWithResult({ connected: false });
      }
      return;
    }
    void (async () => {
      try {
        const nextHello = await createAgentBridgeHelloSession(token);
        if (closed || active.readyState !== WebSocket.OPEN) return;
        helloSession = nextHello;
        sendJson(nextHello.helloMessage);
      } catch {
        closeWithResult({ connected: false });
      }
    })();
  };

  active.onopen = startHandshake;
  active.onmessage = (event) => {
    if (closed) return;
    receivedMessage = true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(event.data));
    } catch {
      if (!authenticated) closeWithResult({ connected: false });
      return;
    }

    if (!authenticated) {
      if (verifyingAck) {
        closeWithResult({ connected: false });
        return;
      }
      if (isWireAuthRequired(parsed)) {
        closeWithResult({
          connected: false,
          needsPairing: true,
          pairingWindowOpen: parsed.pairingWindowOpen === true
        });
        return;
      }
      if (!token || !helloSession || !isWireHelloAck(parsed)) {
        closeWithResult({ connected: false });
        return;
      }
      const pendingHello = helloSession;
      verifyingAck = true;
      void (async () => {
        const verified = await pendingHello.verifyAck(parsed.nonce, parsed.hmac);
        if (closed) return;
        verifyingAck = false;
        if (!verified) {
          closeWithResult({ connected: false });
          return;
        }
        clearTimer();
        const versionInfo = evaluateHelloAckVersion(parsed);
        const versionFields = {
          ...(versionInfo.bridgeVersion !== undefined ? { bridgeVersion: versionInfo.bridgeVersion } : {}),
          ...(versionInfo.protocolVersion !== undefined ? { protocolVersion: versionInfo.protocolVersion } : {})
        };
        if (versionInfo.outdated) {
          closeWithResult({
            connected: false,
            bridgeOutdated: true,
            ...versionFields
          });
          return;
        }
        authenticated = true;
        hostCapabilities = Array.isArray(parsed.capabilities)
          ? parsed.capabilities.filter((item): item is string => typeof item === "string")
          : [];
        if (!keepAlive) {
          closed = true;
          detachAndCloseSocket(active);
          resolveReady({ connected: true, ...versionFields });
          return;
        }
        onAuthenticated?.(versionFields);
        resolveReady({ connected: true, ...versionFields });
      })();
      return;
    }

    if (isRecord(parsed) && parsed.type === "host-response" && typeof parsed.id === "string" && typeof parsed.ok === "boolean") {
      const pending = takePendingHost(parsed.id);
      if (!pending) return;
      const resp = parsed as AgentBridgeWireHostResponse;
      if (resp.ok) {
        pending[0](resp.result);
      } else {
        const err: Error & { code?: string; aborted?: boolean } = new Error(resp.error || "Bridge host error");
        if (typeof resp.code === "string") err.code = resp.code;
        if (resp.aborted) err.aborted = true;
        pending[1](err);
      }
      return;
    }

    if (!isWireRequest(parsed)) return;
    onRequest?.(parsed, (payload) => {
      if (!closed && authenticated) {
        sendJson(payload);
      }
    });
  };
  active.onclose = () => {
    if (closed) return;
    const outdated = opened && !receivedMessage && !authenticated;
    closeWithResult(outdated ? { connected: false, bridgeOutdated: true } : { connected: false });
  };
  active.onerror = () => {
    if (closed) return;
    closeWithResult({ connected: false });
  };

  if (active.readyState === WebSocket.OPEN) {
    startHandshake();
  } else if (active.readyState === WebSocket.CLOSED) {
    closeWithResult({ connected: false });
  }

  const isReady = () => !closed && authenticated && active.readyState === WebSocket.OPEN;

  const cancelHostRequest = (id: string): boolean => {
    const entry = takePendingHost(id);
    if (!entry) return false;
    sendJson({ type: "host-cancel", id });
    const err: Error & { aborted?: boolean } = new Error(HOST_CANCELLED_ERROR);
    err.aborted = true;
    entry[1](err);
    return true;
  };

  const sendHostRequest = <C extends AgentBridgeHostCommand>(
    command: C,
    opts?: AgentBridgeHostRequestOf<C>,
    call?: AgentBridgeHostCallOptions
  ): Promise<AgentBridgeHostResponseOf<C>> => {
    if (!isReady()) return rejectBridgeOffline();
    const signal = call?.signal;
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error(HOST_CANCELLED_ERROR));
    }
    const id = call?.requestId || `h-${Date.now()}-${++hostRequestSeq}`;
    const ms = call?.timeoutMs && call.timeoutMs > 0 ? call.timeoutMs : 60000;
    return new Promise<AgentBridgeHostResponseOf<C>>((resolve, reject) => {
      const onAbort = () => cancelHostRequest(id);
      const timer = setTimeout(() => {
        if (!takePendingHost(id)) return;
        sendJson({ type: "host-cancel", id });
        reject(new Error(`Bridge timeout: ${command} (${ms}ms)`));
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
      pendingHostRequests.set(id, [resolve as (v: unknown) => void, reject, timer, signal, onAbort]);
      sendJson({ type: "host-request", id, command, options: opts });
    });
  };

  return {
    url,
    token,
    ready,
    isAuthenticated: isReady,
    isClosed: () => closed || active.readyState === WebSocket.CLOSED,
    getCapabilities: () => hostCapabilities.slice(),
    sendHostRequest,
    cancelHostRequest,
    dispose: () => {
      disposed = true;
      closeWithResult({ connected: false });
    }
  };
}

async function runBridgePairingSession(
  url: string,
  code: string,
  saveToken: (token: string) => Promise<string>,
  timeoutMs = PAIRING_TIMEOUT_MS
): Promise<AgentBridgePairResult> {
  let pairingCrypto;
  try {
    pairingCrypto = await createAgentBridgePairingSession(code);
  } catch {
    return pairFailure("verification-failed");
  }

  const active = tryCreateBridgeSocket(url);
  if (!active) {
    return pairFailure("unreachable");
  }

  return new Promise((resolve) => {
    let settled = false;
    let opened = false;
    let processing = false;
    let challengeStep: AgentBridgePairingChallengeStep | null = null;

    const finish = (result: AgentBridgePairResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      detachAndCloseSocket(active);
      resolve(result);
    };

    const timeout = setTimeout(() => finish(pairFailure("unreachable")), timeoutMs);

    const startPairing = (): void => {
      if (settled || opened || active.readyState !== WebSocket.OPEN) return;
      opened = true;
      try {
        active.send(JSON.stringify(pairingCrypto.startMessage));
      } catch {
        finish(pairFailure("unreachable"));
      }
    };

    active.onopen = startPairing;
    active.onmessage = (event) => {
      if (settled) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        finish(pairFailure("verification-failed"));
        return;
      }

      if (isWirePairError(parsed)) {
        const reason: AgentBridgePairErrorReason =
          parsed.reason === "invalid-code" ||
          parsed.reason === "expired" ||
          parsed.reason === "no-active-pairing"
            ? parsed.reason
            : "verification-failed";
        const attemptsLeft = typeof parsed.attemptsLeft === "number" ? parsed.attemptsLeft : undefined;
        finish(pairFailure(reason, attemptsLeft));
        return;
      }

      if (processing) {
        finish(pairFailure("verification-failed"));
        return;
      }

      if (!challengeStep) {
        if (!isWirePairChallenge(parsed)) {
          finish(pairFailure("verification-failed"));
          return;
        }
        processing = true;
        void (async () => {
          try {
            const step = await pairingCrypto.acceptChallenge(parsed.serverPub, parsed.serverNonce);
            if (settled || active.readyState !== WebSocket.OPEN) return;
            challengeStep = step;
            processing = false;
            active.send(JSON.stringify(step.verifyMessage));
          } catch {
            finish(pairFailure("verification-failed"));
          }
        })();
        return;
      }

      if (!isWirePairComplete(parsed)) {
        finish(pairFailure("verification-failed"));
        return;
      }
      const pendingStep = challengeStep;
      processing = true;
      void (async () => {
        try {
          const token = await pendingStep.complete(parsed.serverProof, parsed.iv, parsed.ciphertext);
          if (settled) return;
          await saveToken(token);
          finish({ connected: true });
        } catch {
          finish(pairFailure("verification-failed"));
        }
      })();
    };
    active.onclose = () => finish(pairFailure("unreachable"));
    active.onerror = () => finish(pairFailure("unreachable"));

    if (active.readyState === WebSocket.OPEN) {
      startPairing();
    } else if (active.readyState === WebSocket.CLOSED) {
      finish(pairFailure("unreachable"));
    }
  });
}

export async function probeAgentBridgeConnection(
  rawUrl: unknown,
  deps: TestAgentBridgeConnectionDeps = {}
): Promise<AgentBridgeConnectResult> {
  const url = parseAgentBridgeUrl(rawUrl);
  if (!url) return { connected: false };
  const checkPermission = deps.hasPermission ?? defaultHasBridgePermission;
  if (!(await checkPermission(url))) {
    return { connected: false };
  }
  const token = await (deps.getToken ?? getStoredAgentBridgeToken)();
  return connectAuthenticatedBridgeSocket({
    url,
    token,
    timeoutMs: CONNECTION_TIMEOUT_MS,
    keepAlive: false
  }).ready;
}

export async function testAgentBridgeConnection(
  rawUrl: unknown,
  deps: TestAgentBridgeConnectionDeps = {}
): Promise<boolean> {
  const result = await probeAgentBridgeConnection(rawUrl, deps);
  return result.connected;
}

export async function pairAgentBridge(
  rawUrl: unknown,
  rawCode: unknown,
  deps: PairAgentBridgeDeps = {}
): Promise<AgentBridgePairResult> {
  const code = normalizeAgentBridgePairingCode(rawCode);
  if (!code) {
    return {
      connected: false,
      reason: "invalid-code",
      error: "请输入 4 位数字配对码"
    };
  }
  const url = parseAgentBridgeUrl(rawUrl);
  if (!url) {
    return {
      connected: false,
      reason: "unreachable",
      error: "连接地址无效"
    };
  }
  const checkPermission = deps.hasPermission ?? defaultHasBridgePermission;
  if (!(await checkPermission(url))) {
    return pairFailure("permission-denied");
  }
  const saveToken = deps.saveToken ?? setAgentBridgeToken;
  return runBridgePairingSession(url, code, saveToken, PAIRING_TIMEOUT_MS);
}

export function createAgentBridge({
  getConfig,
  getToken = getStoredAgentBridgeToken,
  saveToken = setAgentBridgeToken,
  onPaired,
  hasPermission = defaultHasBridgePermission,
  getAsrDiagnostics,
  router
}: AgentBridgeDeps) {
  let session: AuthenticatedBridgeSession | null = null;
  let needsPairing = false;
  let pairingWindowOpen = false;
  let bridgeOutdated = false;
  let bridgeVersion: string | undefined;
  let protocolVersion: number | undefined;
  let reconnectEnabled = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let alarmEnsured = false;

  let coordinatorQueue: Promise<void> = Promise.resolve();
  let activeCoordinatorOps = 0;
  let pendingSync: { resetBackoff: boolean; waiters: Array<() => void> } | null = null;

  const clearReconnectTimer = (): void => {
    if (!reconnectTimer) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const ensureAlarm = (): void => {
    if (alarmEnsured) return;
    alarmEnsured = true;
    void Promise.resolve(chrome.alarms?.create(AGENT_BRIDGE_ALARM, { periodInMinutes: 0.5 })).catch(() => {});
  };

  const closeSession = (): void => {
    const active = session;
    session = null;
    active?.dispose();
  };

  const stopConnection = (): void => {
    clearReconnectTimer();
    reconnectAttempt = 0;
    alarmEnsured = false;
    closeSession();
    void Promise.resolve(chrome.alarms?.clear(AGENT_BRIDGE_ALARM)).catch(() => {});
  };

  const cancelPendingSync = (): void => {
    if (!pendingSync) return;
    const waiters = pendingSync.waiters;
    pendingSync = null;
    for (const resolve of waiters) resolve();
  };

  const stop = (): void => {
    cancelPendingSync();
    stopConnection();
  };

  const scheduleReconnect = (): void => {
    if (!reconnectEnabled || needsPairing || reconnectTimer) return;
    if (reconnectAttempt >= RECONNECT_BACKOFF_DELAYS_MS.length) return;
    const delay = RECONNECT_BACKOFF_DELAYS_MS[reconnectAttempt];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void runSync(false);
    }, delay);
  };

  const openPersistentSession = (url: string, token: string): boolean => {
    let created!: AuthenticatedBridgeSession;
    let commands = router;
    created = connectAuthenticatedBridgeSocket({
      url,
      token,
      timeoutMs: CONNECTION_TIMEOUT_MS,
      keepAlive: true,
      onAuthenticated: (versionInfo) => {
        if (session !== created) return;
        needsPairing = false;
        pairingWindowOpen = false;
        bridgeOutdated = false;
        bridgeVersion = versionInfo.bridgeVersion;
        protocolVersion = versionInfo.protocolVersion;
        reconnectAttempt = 0;
        if (commands) return;
        if (!created.getCapabilities().includes("bili-public-json")) {
          commands = createAgentBridgeCommandRouter();
          return;
        }
        const transport = createPublicBiliTransport((url, options) =>
          created.sendHostRequest("bili.publicJson", {
            url,
            ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
          }, options)
        );
        commands = createAgentBridgeCommandRouter({
          transport,
          readPublicTrack: (aid, cid, trackPath) => created.sendHostRequest("bili.publicJson", {
            url: publicDmUrl(aid, cid),
            trackPath
          })
        });
      },
      onRequest: (request, reply) => {
        const activeCommands = commands;
        if (session !== created || !activeCommands) return;
        void (async () => {
          try {
            const { command, options } = request;
            const requestOptions = command === "bound-request" && isRecord(options) ? options.options : options;
            const result = isRecord(requestOptions) && requestOptions.trackProgress === true
              ? await activeCommands.execute(command, options, progress => {
                  if (session !== created) return;
                  try {
                    reply({ type: "progress", id: request.id, progress });
                  } catch {
                  }
                })
              : await activeCommands.execute(command, options);
            if (session === created) {
              reply({ type: "response", id: request.id, ok: true, result });
            }
          } catch (error) {
            if (session === created) {
              reply({ type: "response", id: request.id, ok: false, ...serializeBridgeErrorFields(error) });
            }
          }
        })();
      },
      onClose: (result) => {
        if (session !== created) return;
        session = null;
        if (!result.connected && result.needsPairing) {
          needsPairing = true;
          pairingWindowOpen = result.pairingWindowOpen === true;
          bridgeOutdated = false;
          bridgeVersion = undefined;
          protocolVersion = undefined;
          clearReconnectTimer();
          return;
        }
        if (!result.connected && result.bridgeOutdated) {
          bridgeOutdated = true;
          bridgeVersion = result.bridgeVersion;
          protocolVersion = result.protocolVersion;
        }
        scheduleReconnect();
      }
    });
    if (created.isClosed()) {
      return false;
    }
    session = created;
    return true;
  };

  const reconcileConnection = async (
    mode: "sync" | "connect",
    resetBackoff: boolean
  ): Promise<AgentBridgeConnectResult> => {
    const isConnect = mode === "connect";
    if (isConnect) {
      clearReconnectTimer();
      reconnectAttempt = 0;
      needsPairing = false;
      pairingWindowOpen = false;
      bridgeOutdated = false;
      bridgeVersion = undefined;
      protocolVersion = undefined;
    }

    const config = await getConfig();
    const enabled = config.enabled;
    const url = normalizeAgentBridgeUrl(config.url);
    reconnectEnabled = enabled;

    if (!enabled && !isConnect) {
      needsPairing = false;
      pairingWindowOpen = false;
      bridgeOutdated = false;
      bridgeVersion = undefined;
      protocolVersion = undefined;
      stopConnection();
      return { connected: false };
    }

    if (!(await hasPermission(url))) {
      reconnectEnabled = false;
      stopConnection();
      return { connected: false };
    }

    const token = await getToken();
    if (!token) {
      closeSession();
      if (!isConnect) {
        needsPairing = true;
        clearReconnectTimer();
        return { connected: false, needsPairing: true, pairingWindowOpen };
      }
      const probed = await connectAuthenticatedBridgeSocket({
        url,
        token: null,
        timeoutMs: CONNECTION_TIMEOUT_MS,
        keepAlive: false
      }).ready;
      if (!probed.connected && probed.needsPairing) {
        needsPairing = true;
        pairingWindowOpen = probed.pairingWindowOpen === true;
      }
      if (!enabled) stopConnection();
      return probed;
    }

    if (!isConnect) {
      if (resetBackoff) {
        needsPairing = false;
        pairingWindowOpen = false;
        clearReconnectTimer();
        reconnectAttempt = 0;
      } else if (needsPairing) {
        return { connected: false, needsPairing: true, pairingWindowOpen };
      }
      ensureAlarm();
    }

    if (session && (session.url !== url || session.token !== token)) {
      clearReconnectTimer();
      reconnectAttempt = 0;
      closeSession();
    }
    if (session?.isClosed()) {
      session = null;
    }

    if (!session) {
      const opened = openPersistentSession(url, token);
      if (!opened) {
        if (!isConnect) scheduleReconnect();
        return { connected: false };
      }
    }

    if (!isConnect) {
      return { connected: session?.isAuthenticated() === true };
    }

    const active = session;
    const result = active ? await active.ready : { connected: false };
    if (result.connected) {
      ensureAlarm();
    } else if (!(await getConfig()).enabled) {
      stopConnection();
    }
    return result;
  };

  const drainPendingSync = async (): Promise<void> => {
    while (pendingSync) {
      const next = pendingSync;
      pendingSync = null;
      try {
        await reconcileConnection("sync", next.resetBackoff);
      } finally {
        for (const resolve of next.waiters) resolve();
      }
    }
  };

  const enqueueExclusive = <T>(task: () => Promise<T>): Promise<T> => {
    activeCoordinatorOps += 1;
    const run = coordinatorQueue.then(async () => {
      try {
        return await task();
      } finally {
        activeCoordinatorOps -= 1;
        if (activeCoordinatorOps === 0 && pendingSync) {
          activeCoordinatorOps += 1;
          try {
            await drainPendingSync();
          } finally {
            activeCoordinatorOps -= 1;
          }
        }
      }
    });
    coordinatorQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const runSync = (resetBackoff: boolean): Promise<void> => {
    if (activeCoordinatorOps > 0) {
      return new Promise((resolve) => {
        if (!pendingSync) {
          pendingSync = { resetBackoff, waiters: [resolve] };
        } else {
          pendingSync.resetBackoff ||= resetBackoff;
          pendingSync.waiters.push(resolve);
        }
      });
    }
    return enqueueExclusive(async () => {
      await reconcileConnection("sync", resetBackoff);
    });
  };

  const sync = (): Promise<void> => runSync(true);

  const connect = (): Promise<AgentBridgeConnectResult> =>
    enqueueExclusive(() => reconcileConnection("connect", true));

  const pair = (rawCode: unknown, customUrl?: unknown): Promise<AgentBridgePairResult> =>
    enqueueExclusive(async () => {
      const config = await getConfig();
      const url = customUrl !== undefined ? parseAgentBridgeUrl(customUrl) : normalizeAgentBridgeUrl(config.url);
      if (!url) {
        return { connected: false, reason: "unreachable", error: "连接地址无效" };
      }
      const pairResult = await pairAgentBridge(url, rawCode, {
        saveToken,
        hasPermission
      });
      if (!pairResult.connected) {
        return pairResult;
      }
      needsPairing = false;
      pairingWindowOpen = false;
      if (customUrl !== undefined && url !== normalizeAgentBridgeUrl(config.url)) {
        return { connected: true };
      }
      if (onPaired) {
        try {
          await onPaired();
        } catch {
        }
      }
      const connectResult = await reconcileConnection("connect", true);
      if (!connectResult.connected) {
        return {
          connected: false,
          reason: "unreachable",
          error: "配对已完成，但建立连接失败，请点击「去连接」重试"
        };
      }
      return { connected: true };
    });

  const activeSession = () => (session?.isAuthenticated() ? session : null);

  const getStatus = (): AgentBridgeConnectResult => {
    const versionFields = {
      ...(bridgeVersion !== undefined ? { bridgeVersion } : {}),
      ...(protocolVersion !== undefined ? { protocolVersion } : {})
    };
    if (activeSession()) {
      return { connected: true, ...versionFields };
    }
    return {
      connected: false,
      ...(needsPairing ? { needsPairing: true, pairingWindowOpen } : {}),
      ...(bridgeOutdated ? { bridgeOutdated: true, ...versionFields } : {})
    };
  };

  const getStatusWithDiagnostics = async (): Promise<
    AgentBridgeConnectResult & {
      asr?: AgentBridgeAsrDiagnostics;
      diagnostics: AgentBridgeDiagnosticCheck[];
    }
  > => {
    const status = getStatus();
    const config = await getConfig().catch(() => ({ enabled: false, url: "" }));
    const url = config.url ? normalizeAgentBridgeUrl(config.url) : undefined;
    const [permissionGranted, token, rawAsr] = await Promise.all([
      url ? hasPermission(url).catch(() => false) : Promise.resolve(undefined),
      getToken().catch(() => null),
      getAsrDiagnostics ? getAsrDiagnostics().catch(() => undefined) : Promise.resolve(undefined)
    ]);
    const asr = rawAsr ? sanitizeAgentBridgeAsrDiagnostics(rawAsr) : undefined;
    const diagnostics = buildAgentBridgeDiagnostics(status, {
      ...(url ? { url } : {}),
      ...(permissionGranted !== undefined ? { permissionGranted } : {}),
      hasToken: Boolean(token),
      ...(asr ? { asr } : {})
    });
    return {
      ...status,
      ...(asr ? { asr } : {}),
      diagnostics
    };
  };

  return {
    sync,
    stop,
    getStatus,
    getStatusWithDiagnostics,
    connect,
    pair,
    invokeHost: <C extends AgentBridgeHostCommand>(
      command: C,
      options?: AgentBridgeHostRequestOf<C>,
      callOptions?: AgentBridgeHostCallOptions
    ): Promise<AgentBridgeHostResponseOf<C>> =>
      activeSession()?.sendHostRequest(command, options, callOptions) ?? rejectBridgeOffline(),
    cancelHostRequest: (requestId: string): boolean => activeSession()?.cancelHostRequest(requestId) ?? false,
    getHostCapabilities: (): string[] => activeSession()?.getCapabilities() ?? []
  };
}
