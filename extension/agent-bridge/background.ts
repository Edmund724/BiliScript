import { hasHostPermission } from "../core/host-permissions.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "../core/validators.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import {
  AGENT_BRIDGE_NONCE_BYTES,
  computeAgentBridgeClientProof,
  generateAgentBridgeHex,
  getOrCreateAgentBridgeToken,
  verifyAgentBridgeHelloAck
} from "./auth.js";
import { createAgentBridgeCommandRouter, type AgentBridgeCommandRouter } from "./command-router.js";
import {
  AGENT_BRIDGE_ALARM,
  AGENT_BRIDGE_PROTOCOL,
  type AgentBridgeWireHelloAck
} from "./protocol.js";

const RECONNECT_BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000] as const;
const CONNECTION_TIMEOUT_MS = 3000;

export interface AgentBridgeDeps {
  getConfig: () => Promise<{ enabled: boolean; url: string }>;
  getToken?: () => Promise<string>;
  hasPermission?: (url: string) => Promise<boolean>;
  router?: Pick<AgentBridgeCommandRouter, "execute">;
}

export interface TestAgentBridgeConnectionDeps {
  getToken?: () => Promise<string>;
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

function defaultHasBridgePermission(url: string): Promise<boolean> {
  return hasHostPermission(url);
}

export async function testAgentBridgeConnection(
  rawUrl: unknown,
  deps: TestAgentBridgeConnectionDeps = {}
): Promise<boolean> {
  const url = parseAgentBridgeUrl(rawUrl);
  if (!url) return false;
  const checkPermission = deps.hasPermission ?? defaultHasBridgePermission;
  if (!(await checkPermission(url))) {
    return false;
  }
  const token = await (deps.getToken ?? getOrCreateAgentBridgeToken)();
  if (!token) return false;

  let active: WebSocket;
  try {
    active = new WebSocket(url, AGENT_BRIDGE_PROTOCOL);
  } catch {
    return false;
  }

  return new Promise((resolve) => {
    let settled = false;
    let nonce = "";
    const finish = (ok: boolean): void => {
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
      resolve(ok);
    };
    const timeout = setTimeout(() => finish(false), CONNECTION_TIMEOUT_MS);

    const startHandshake = (): void => {
      void (async () => {
        try {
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
          finish(false);
        }
      })();
    };

    active.onopen = startHandshake;
    active.onmessage = (event) => {
      void (async () => {
        if (settled) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          finish(false);
          return;
        }
        if (!isWireHelloAck(parsed) || !nonce || parsed.nonce !== nonce) {
          finish(false);
          return;
        }
        const verified = await verifyAgentBridgeHelloAck(token, nonce, parsed.hmac);
        finish(verified);
      })();
    };
    active.onclose = () => finish(false);
    active.onerror = () => finish(false);
    if (active.readyState === WebSocket.OPEN) startHandshake();
    if (active.readyState === WebSocket.CLOSED) finish(false);
  });
}

export function createAgentBridge({
  getConfig,
  getToken = getOrCreateAgentBridgeToken,
  hasPermission = defaultHasBridgePermission,
  router = createAgentBridgeCommandRouter()
}: AgentBridgeDeps) {
  let socket: WebSocket | null = null;
  let socketUrl = "";
  let socketToken = "";
  let authenticated = false;
  let pendingNonce = "";
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let handshakeWaiters: Array<(ok: boolean) => void> = [];
  let reconnectEnabled = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let alarmEnsured = false;
  let syncTask: Promise<void> | null = null;
  let syncRequested = false;
  let syncResetRequested = false;

  const send = (message: unknown): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const clearHandshakeTimer = (): void => {
    if (handshakeTimer) clearTimeout(handshakeTimer);
    handshakeTimer = null;
  };

  const settleHandshake = (ok: boolean): void => {
    clearHandshakeTimer();
    if (handshakeWaiters.length === 0) return;
    const waiters = handshakeWaiters;
    handshakeWaiters = [];
    for (const resolve of waiters) {
      resolve(ok);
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
    settleHandshake(false);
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
    if (!reconnectEnabled || reconnectTimer) return;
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
    clearHandshakeTimer();

    const failActive = (): void => {
      if (socket !== active) return;
      authenticated = false;
      pendingNonce = "";
      settleHandshake(false);
      try {
        active.close();
      } catch {
      }
    };

    const startHandshake = (): void => {
      if (socket !== active) return;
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
      void (async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(event.data));
        } catch {
          if (!authenticated) failActive();
          return;
        }
        if (!authenticated) {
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
          reconnectAttempt = 0;
          settleHandshake(true);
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
      socket = null;
      socketUrl = "";
      socketToken = "";
      authenticated = false;
      pendingNonce = "";
      settleHandshake(false);
      scheduleReconnect();
    };
    active.onerror = () => {
      if (socket === active) failActive();
    };
    if (active.readyState === WebSocket.OPEN) {
      startHandshake();
    }
  };

  const waitForAuthenticated = (active: WebSocket): Promise<boolean> => {
    if (socket !== active) return Promise.resolve(false);
    if (authenticated && active.readyState === WebSocket.OPEN) return Promise.resolve(true);
    if (active.readyState === WebSocket.CLOSED || active.readyState === WebSocket.CLOSING) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        const idx = handshakeWaiters.indexOf(done);
        if (idx >= 0) handshakeWaiters.splice(idx, 1);
        resolve(ok);
      };
      const timeout = setTimeout(() => {
        if (socket === active && !authenticated) {
          try {
            active.close();
          } catch {
          }
        }
        done(false);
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
          stop();
          continue;
        }
        if (!(await hasPermission(url))) {
          reconnectEnabled = false;
          stop();
          continue;
        }
        const token = await getToken();
        if (!alarmEnsured) {
          alarmEnsured = true;
          void Promise.resolve(chrome.alarms?.create(AGENT_BRIDGE_ALARM, { periodInMinutes: 0.5 })).catch(() => {});
        }
        if (shouldReset) {
          clearReconnectTimer();
          reconnectAttempt = 0;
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

  return {
    sync,
    stop,
    getStatus: () => ({ connected: socket?.readyState === WebSocket.OPEN && authenticated }),
    connect: async (): Promise<boolean> => {
      if (syncTask) await syncTask;
      clearReconnectTimer();
      reconnectAttempt = 0;
      const config = await getConfig();
      const enabled = config.enabled;
      const url = normalizeAgentBridgeUrl(config.url);
      reconnectEnabled = enabled;
      if (!(await hasPermission(url))) {
        reconnectEnabled = false;
        stop();
        return false;
      }
      const token = await getToken();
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
          return false;
        }
      }
      const active = socket;
      const connected = active ? await waitForAuthenticated(active) : false;
      if (!connected && !(await getConfig()).enabled) {
        stop();
      }
      return connected;
    }
  };
}
