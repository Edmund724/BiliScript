import { hasHostPermission } from "../core/host-permissions.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "../core/validators.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import {
  AGENT_BRIDGE_NONCE_BYTES,
  computeAgentBridgeClientProof,
  computeAgentBridgePairingClientProof,
  createAgentBridgePairingKeyPair,
  decryptAgentBridgePairedToken,
  deriveAgentBridgePairingKeys,
  generateAgentBridgeHex,
  getStoredAgentBridgeToken,
  isValidAgentBridgePublicKeyHex,
  normalizeAgentBridgePairingCode,
  setAgentBridgeToken,
  verifyAgentBridgeHelloAck,
  verifyAgentBridgePairingServerProof
} from "./auth.js";
import { createAgentBridgeCommandRouter, type AgentBridgeCommandRouter } from "./command-router.js";
import {
  AGENT_BRIDGE_ALARM,
  AGENT_BRIDGE_PROTOCOL,
  type AgentBridgeConnectResult,
  type AgentBridgePairErrorReason,
  type AgentBridgePairResult,
  type AgentBridgeWireAuthRequired,
  type AgentBridgeWireHelloAck,
  type AgentBridgeWirePairChallenge,
  type AgentBridgeWirePairComplete,
  type AgentBridgeWirePairError
} from "./protocol.js";

const RECONNECT_BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000] as const;
const CONNECTION_TIMEOUT_MS = 3000;
const PAIRING_TIMEOUT_MS = 8000;

export interface AgentBridgeDeps {
  getConfig: () => Promise<{ enabled: boolean; url: string }>;
  getToken?: () => Promise<string | null>;
  saveToken?: (token: string) => Promise<string>;
  onPaired?: () => Promise<void>;
  hasPermission?: (url: string) => Promise<boolean>;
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

interface WireRequest {
  type: "request";
  id: string;
  command?: unknown;
  options?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWireRequest(value: unknown): value is WireRequest {
  return isRecord(value) && value.type === "request" && typeof value.id === "string";
}

function isWireHelloAck(value: unknown): value is AgentBridgeWireHelloAck {
  return (
    isRecord(value) &&
    value.type === "hello-ack" &&
    typeof value.nonce === "string" &&
    typeof value.hmac === "string"
  );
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

function mapPairErrorMessage(reason: AgentBridgePairErrorReason, attemptsLeft?: number): string {
  if (reason === "invalid-code") {
    if (typeof attemptsLeft === "number" && attemptsLeft > 0) {
      return `配对码不正确，还剩 ${attemptsLeft} 次机会`;
    }
    return "配对码错误次数过多已作废，请在客户端或终端重新获取";
  }
  if (reason === "expired") {
    return "配对码已过期，请在客户端或终端重新获取";
  }
  if (reason === "no-active-pairing") {
    return "本地 Bridge 尚未开启配对，请在 DSH / MCP 触发一次调用或运行 biliscript pair 获取 4 位配对码";
  }
  if (reason === "permission-denied") {
    return "尚未授予本地连接权限";
  }
  if (reason === "verification-failed") {
    return "配对安全校验失败，请确认本地 Bridge 服务正常后重试";
  }
  return "无法连接本地 Bridge，请确认服务已启动";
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

  let active: WebSocket;
  try {
    active = new WebSocket(url, AGENT_BRIDGE_PROTOCOL);
  } catch {
    return { connected: false };
  }

  return new Promise((resolve) => {
    let settled = false;
    let opened = false;
    let receivedMessage = false;
    let nonce = "";
    const finish = (result: AgentBridgeConnectResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      try {
        active.close();
      } catch {
      }
      resolve(result);
    };
    const timeout = setTimeout(() => finish({ connected: false }), CONNECTION_TIMEOUT_MS);

    const startHandshake = (): void => {
      opened = true;
      void (async () => {
        try {
          if (!token) {
            if (settled || active.readyState !== WebSocket.OPEN) return;
            active.send(JSON.stringify({ type: "pair-probe", role: "extension", version: 1 }));
            return;
          }
          nonce = generateAgentBridgeHex(AGENT_BRIDGE_NONCE_BYTES);
          const clientProof = await computeAgentBridgeClientProof(token, nonce);
          if (settled || active.readyState !== WebSocket.OPEN) return;
          active.send(
            JSON.stringify({
              type: "hello",
              role: "extension",
              version: 1,
              nonce,
              clientProof
            })
          );
        } catch {
          finish({ connected: false });
        }
      })();
    };

    active.onopen = startHandshake;
    active.onmessage = (event) => {
      receivedMessage = true;
      void (async () => {
        if (settled) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          finish({ connected: false });
          return;
        }
        if (isWireAuthRequired(parsed)) {
          finish({
            connected: false,
            needsPairing: true,
            pairingWindowOpen: parsed.pairingWindowOpen === true
          });
          return;
        }
        if (!token || !isWireHelloAck(parsed) || !nonce || parsed.nonce !== nonce) {
          finish({ connected: false });
          return;
        }
        const verified = await verifyAgentBridgeHelloAck(token, nonce, parsed.hmac);
        finish({ connected: verified });
      })();
    };
    active.onclose = () =>
      finish(opened && !receivedMessage ? { connected: false, bridgeOutdated: true } : { connected: false });
    active.onerror = () => finish({ connected: false });
    if (active.readyState === WebSocket.OPEN) startHandshake();
    if (active.readyState === WebSocket.CLOSED) finish({ connected: false });
  });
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
    return {
      connected: false,
      reason: "permission-denied",
      error: mapPairErrorMessage("permission-denied")
    };
  }

  let keyPair: { privateKey: CryptoKey; publicKeyHex: string };
  try {
    keyPair = await createAgentBridgePairingKeyPair();
  } catch {
    return {
      connected: false,
      reason: "verification-failed",
      error: mapPairErrorMessage("verification-failed")
    };
  }
  const clientNonce = generateAgentBridgeHex(AGENT_BRIDGE_NONCE_BYTES);

  let active: WebSocket;
  try {
    active = new WebSocket(url, AGENT_BRIDGE_PROTOCOL);
  } catch {
    return {
      connected: false,
      reason: "unreachable",
      error: mapPairErrorMessage("unreachable")
    };
  }

  const saveToken = deps.saveToken ?? setAgentBridgeToken;

  return new Promise((resolve) => {
    let settled = false;
    let stage: "challenge" | "complete" = "challenge";
    let derivedKeys: { macKey: Uint8Array<ArrayBuffer>; encKey: Uint8Array<ArrayBuffer> } | null = null;
    let serverNonce = "";

    const finish = (result: AgentBridgePairResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      try {
        active.close();
      } catch {
      }
      resolve(result);
    };
    const timeout = setTimeout(
      () => finish({ connected: false, reason: "unreachable", error: mapPairErrorMessage("unreachable") }),
      PAIRING_TIMEOUT_MS
    );

    const startPairing = (): void => {
      if (settled || active.readyState !== WebSocket.OPEN) return;
      try {
        active.send(
          JSON.stringify({
            type: "pair-start",
            role: "extension",
            version: 1,
            clientPub: keyPair.publicKeyHex,
            clientNonce
          })
        );
      } catch {
        finish({ connected: false, reason: "unreachable", error: mapPairErrorMessage("unreachable") });
      }
    };

    active.onopen = startPairing;
    active.onmessage = (event) => {
      void (async () => {
        if (settled) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          finish({
            connected: false,
            reason: "verification-failed",
            error: mapPairErrorMessage("verification-failed")
          });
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
          finish({
            connected: false,
            reason,
            ...(attemptsLeft !== undefined ? { attemptsLeft } : {}),
            error: mapPairErrorMessage(reason, attemptsLeft)
          });
          return;
        }
        if (stage === "challenge") {
          if (
            !isWirePairChallenge(parsed) ||
            !isValidAgentBridgePublicKeyHex(parsed.serverPub) ||
            parsed.serverNonce.length < 16
          ) {
            finish({
              connected: false,
              reason: "verification-failed",
              error: mapPairErrorMessage("verification-failed")
            });
            return;
          }
          try {
            serverNonce = parsed.serverNonce;
            derivedKeys = await deriveAgentBridgePairingKeys(
              keyPair.privateKey,
              parsed.serverPub,
              clientNonce,
              serverNonce,
              code
            );
            const clientProof = await computeAgentBridgePairingClientProof(
              derivedKeys.macKey,
              clientNonce,
              serverNonce
            );
            if (settled || active.readyState !== WebSocket.OPEN) return;
            stage = "complete";
            active.send(JSON.stringify({ type: "pair-verify", clientProof }));
          } catch {
            finish({
              connected: false,
              reason: "verification-failed",
              error: mapPairErrorMessage("verification-failed")
            });
          }
          return;
        }
        if (!isWirePairComplete(parsed) || !derivedKeys) {
          finish({
            connected: false,
            reason: "verification-failed",
            error: mapPairErrorMessage("verification-failed")
          });
          return;
        }
        const verified = await verifyAgentBridgePairingServerProof(
          derivedKeys.macKey,
          clientNonce,
          serverNonce,
          parsed.serverProof
        );
        if (!verified) {
          finish({
            connected: false,
            reason: "verification-failed",
            error: mapPairErrorMessage("verification-failed")
          });
          return;
        }
        try {
          const token = await decryptAgentBridgePairedToken(
            derivedKeys.encKey,
            parsed.iv,
            parsed.ciphertext,
            clientNonce,
            serverNonce
          );
          await saveToken(token);
          finish({ connected: true });
        } catch {
          finish({
            connected: false,
            reason: "verification-failed",
            error: mapPairErrorMessage("verification-failed")
          });
        }
      })();
    };
    active.onclose = () =>
      finish({ connected: false, reason: "unreachable", error: mapPairErrorMessage("unreachable") });
    active.onerror = () =>
      finish({ connected: false, reason: "unreachable", error: mapPairErrorMessage("unreachable") });
    if (active.readyState === WebSocket.OPEN) startPairing();
    if (active.readyState === WebSocket.CLOSED) {
      finish({ connected: false, reason: "unreachable", error: mapPairErrorMessage("unreachable") });
    }
  });
}

export function createAgentBridge({
  getConfig,
  getToken = getStoredAgentBridgeToken,
  saveToken = setAgentBridgeToken,
  onPaired,
  hasPermission = defaultHasBridgePermission,
  router = createAgentBridgeCommandRouter()
}: AgentBridgeDeps) {
  let socket: WebSocket | null = null;
  let socketUrl = "";
  let socketToken = "";
  let authenticated = false;
  let needsPairing = false;
  let pairingWindowOpen = false;
  let pendingNonce = "";
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let handshakeWaiters: Array<(result: AgentBridgeConnectResult) => void> = [];
  let reconnectEnabled = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let alarmEnsured = false;
  let syncTask: Promise<void> | null = null;
  let syncRequested = false;
  let syncResetRequested = false;
  let explicitConnectCount = 0;

  const send = (message: unknown): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const clearHandshakeTimer = (): void => {
    if (handshakeTimer) clearTimeout(handshakeTimer);
    handshakeTimer = null;
  };

  const settleHandshake = (result: AgentBridgeConnectResult): void => {
    clearHandshakeTimer();
    if (handshakeWaiters.length === 0) return;
    const waiters = handshakeWaiters;
    handshakeWaiters = [];
    for (const resolve of waiters) {
      resolve(result);
    }
  };

  const clearReconnectTimer = (): void => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  const closeSocket = (): void => {
    const active = socket;
    socket = null;
    socketUrl = "";
    socketToken = "";
    authenticated = false;
    pendingNonce = "";
    settleHandshake({ connected: false });
    if (active) {
      active.onclose = null;
      active.onerror = null;
      active.onmessage = null;
      active.onopen = null;
      try {
        active.close();
      } catch {
      }
    }
  };

  const stop = (): void => {
    clearReconnectTimer();
    reconnectAttempt = 0;
    alarmEnsured = false;
    closeSocket();
    void Promise.resolve(chrome.alarms?.clear(AGENT_BRIDGE_ALARM)).catch(() => {});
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

  const openSocket = (url: string, token: string): void => {
    const active = new WebSocket(url, AGENT_BRIDGE_PROTOCOL);
    socket = active;
    socketUrl = url;
    socketToken = token;
    authenticated = false;
    pendingNonce = "";
    let opened = false;
    let receivedMessage = false;
    clearHandshakeTimer();

    const failActive = (result: AgentBridgeConnectResult = { connected: false }): void => {
      if (socket !== active) return;
      authenticated = false;
      pendingNonce = "";
      settleHandshake(result);
      try {
        active.close();
      } catch {
      }
    };

    const startHandshake = (): void => {
      if (socket !== active) return;
      opened = true;
      clearHandshakeTimer();
      handshakeTimer = setTimeout(() => {
        if (socket === active && !authenticated) {
          failActive();
        }
      }, CONNECTION_TIMEOUT_MS);
      void (async () => {
        try {
          const nonce = generateAgentBridgeHex(AGENT_BRIDGE_NONCE_BYTES);
          const clientProof = await computeAgentBridgeClientProof(token, nonce);
          if (socket !== active || active.readyState !== WebSocket.OPEN) return;
          pendingNonce = nonce;
          send({
            type: "hello",
            role: "extension",
            version: 1,
            nonce,
            clientProof
          });
        } catch {
          failActive();
        }
      })();
    };

    active.onopen = startHandshake;
    active.onmessage = (event) => {
      if (socket !== active) return;
      receivedMessage = true;
      void (async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          if (!authenticated) failActive();
          return;
        }
        if (!authenticated) {
          if (isWireAuthRequired(parsed)) {
            needsPairing = true;
            pairingWindowOpen = parsed.pairingWindowOpen === true;
            clearReconnectTimer();
            failActive({
              connected: false,
              needsPairing: true,
              pairingWindowOpen
            });
            return;
          }
          if (!isWireHelloAck(parsed) || !pendingNonce || parsed.nonce !== pendingNonce) {
            failActive();
            return;
          }
          const verified = await verifyAgentBridgeHelloAck(token, pendingNonce, parsed.hmac);
          if (socket !== active) return;
          if (!verified) {
            failActive();
            return;
          }
          authenticated = true;
          needsPairing = false;
          pairingWindowOpen = false;
          reconnectAttempt = 0;
          settleHandshake({ connected: true });
          return;
        }
        if (!isWireRequest(parsed)) return;
        try {
          const result = await router.execute(parsed.command, parsed.options);
          if (socket === active && authenticated) {
            send({ type: "response", id: parsed.id, ok: true, result });
          }
        } catch (error) {
          if (socket === active && authenticated) {
            send({ type: "response", id: parsed.id, ok: false, error: getErrorMessage(error) });
          }
        }
      })();
    };
    active.onclose = () => {
      if (socket !== active) return;
      const outdated = opened && !receivedMessage && !authenticated;
      socket = null;
      socketUrl = "";
      socketToken = "";
      authenticated = false;
      pendingNonce = "";
      settleHandshake(outdated ? { connected: false, bridgeOutdated: true } : { connected: false });
      scheduleReconnect();
    };
    active.onerror = () => {
      if (socket === active) failActive();
    };
    if (active.readyState === WebSocket.OPEN) {
      startHandshake();
    }
  };

  const waitForAuthenticated = (active: WebSocket): Promise<AgentBridgeConnectResult> => {
    if (socket !== active) return Promise.resolve({ connected: false });
    if (authenticated && active.readyState === WebSocket.OPEN) return Promise.resolve({ connected: true });
    if (active.readyState === WebSocket.CLOSED || active.readyState === WebSocket.CLOSING) {
      return Promise.resolve({ connected: false });
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: AgentBridgeConnectResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        const idx = handshakeWaiters.indexOf(done);
        if (idx >= 0) handshakeWaiters.splice(idx, 1);
        resolve(result);
      };
      const timeout = setTimeout(() => {
        if (socket === active && !authenticated) {
          try {
            active.close();
          } catch {
          }
        }
        done({ connected: false });
      }, CONNECTION_TIMEOUT_MS);
      handshakeWaiters.push(done);
    });
  };

  const runSync = (resetBackoff: boolean): Promise<void> => {
    if (syncTask) {
      syncRequested = true;
      if (resetBackoff) syncResetRequested = true;
      return syncTask;
    }
    let pendingReset = resetBackoff;
    syncTask = (async () => {
      do {
        const shouldReset = pendingReset || syncResetRequested;
        pendingReset = false;
        syncRequested = false;
        syncResetRequested = false;
        const config = await getConfig();
        const enabled = config.enabled;
        const url = normalizeAgentBridgeUrl(config.url);
        reconnectEnabled = enabled;
        if (!enabled) {
          if (explicitConnectCount > 0) {
            continue;
          }
          needsPairing = false;
          pairingWindowOpen = false;
          stop();
          continue;
        }
        if (!(await hasPermission(url))) {
          reconnectEnabled = false;
          stop();
          continue;
        }
        const token = await getToken();
        if (!token) {
          needsPairing = true;
          clearReconnectTimer();
          closeSocket();
          continue;
        }
        if (shouldReset) {
          needsPairing = false;
          pairingWindowOpen = false;
          clearReconnectTimer();
          reconnectAttempt = 0;
        } else if (needsPairing) {
          continue;
        }
        if (!alarmEnsured) {
          alarmEnsured = true;
          void Promise.resolve(chrome.alarms?.create(AGENT_BRIDGE_ALARM, { periodInMinutes: 0.5 })).catch(() => {});
        }
        if (socket && (socketUrl !== url || socketToken !== token)) {
          clearReconnectTimer();
          reconnectAttempt = 0;
          closeSocket();
        }
        if (socket?.readyState === WebSocket.CLOSED) {
          socket = null;
          socketUrl = "";
          socketToken = "";
          authenticated = false;
          pendingNonce = "";
        }
        if (!socket) {
          try {
            openSocket(url, token);
          } catch {
            scheduleReconnect();
          }
        }
      } while (syncRequested);
    })().finally(() => {
      syncTask = null;
    });
    return syncTask;
  };

  const sync = (): Promise<void> => runSync(true);

  const connect = async (): Promise<AgentBridgeConnectResult> => {
    explicitConnectCount += 1;
    try {
      if (syncTask) await syncTask;
      clearReconnectTimer();
      reconnectAttempt = 0;
      needsPairing = false;
      pairingWindowOpen = false;
      const config = await getConfig();
      const enabled = config.enabled;
      const url = normalizeAgentBridgeUrl(config.url);
      reconnectEnabled = enabled;
      if (!(await hasPermission(url))) {
        reconnectEnabled = false;
        stop();
        return { connected: false };
      }
      const token = await getToken();
      if (!token) {
        closeSocket();
        const probed = await probeAgentBridgeConnection(url, {
          getToken: async () => null,
          hasPermission
        });
        if (probed.needsPairing) {
          needsPairing = true;
          pairingWindowOpen = probed.pairingWindowOpen === true;
        }
        if (!enabled) stop();
        return probed;
      }
      if (socket && (socketUrl !== url || socketToken !== token)) closeSocket();
      if (socket?.readyState === WebSocket.CLOSED) {
        socket = null;
        socketUrl = "";
        socketToken = "";
        authenticated = false;
        pendingNonce = "";
      }
      if (!socket) {
        try {
          openSocket(url, token);
        } catch {
          return { connected: false };
        }
      }
      const active = socket;
      const result = active ? await waitForAuthenticated(active) : { connected: false };
      if (result.connected && !alarmEnsured) {
        alarmEnsured = true;
        void Promise.resolve(chrome.alarms?.create(AGENT_BRIDGE_ALARM, { periodInMinutes: 0.5 })).catch(() => {});
      }
      if (!result.connected && !(await getConfig()).enabled) {
        stop();
      }
      return result;
    } finally {
      explicitConnectCount -= 1;
    }
  };

  const pair = async (rawCode: unknown, customUrl?: unknown): Promise<AgentBridgePairResult> => {
    explicitConnectCount += 1;
    try {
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
      const connectResult = await connect();
      if (!connectResult.connected) {
        return {
          connected: false,
          reason: "unreachable",
          error: "配对已完成，但建立连接失败，请点击「去连接」重试"
        };
      }
      return { connected: true };
    } finally {
      explicitConnectCount -= 1;
    }
  };

  return {
    sync,
    stop,
    getStatus: () => ({
      connected: socket?.readyState === WebSocket.OPEN && authenticated,
      ...(needsPairing ? { needsPairing: true, pairingWindowOpen } : {})
    }),
    connect,
    pair
  };
}
