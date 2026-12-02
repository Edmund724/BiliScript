import { spawn } from "node:child_process";
import { SUPPORTED_MCP_PROTOCOL_VERSIONS } from "./constants.mjs";

const DEFAULT_CONNECT_TIMEOUT_MS = 15000;
const DEFAULT_CALL_TIMEOUT_MS = 60000;
const DEFAULT_KILL_GRACE_MS = 1200;
const MAX_STDOUT_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_TAIL_BYTES = 4096;
const MAX_TOOL_LIST_PAGES = 20;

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

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function forceKillProcessTree(child) {
  const pid = child?.pid;
  if (!pid) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        try {
          child.kill("SIGKILL");
        } catch {
        }
        resolve();
      };
      const guard = setTimeout(done, 2000);
      guard.unref?.();
      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true
        });
        killer.once("exit", done);
        killer.once("error", done);
      } catch {
        done();
      }
    });
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }
  return Promise.resolve();
}

function terminateChildProcess(child, killGraceMs = DEFAULT_KILL_GRACE_MS) {
  if (!child) return Promise.resolve();
  const alreadyExited = child.exitCode !== null || child.signalCode !== null;
  try {
    child.stdin?.end();
  } catch {
  }
  if (alreadyExited) {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      child.off("exit", finish);
      child.off("close", finish);
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve();
    };
    child.once("exit", finish);
    child.once("close", finish);
    if (process.platform !== "win32" && child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          child.kill("SIGTERM");
        } catch {
        }
      }
    } else {
      try {
        child.kill("SIGTERM");
      } catch {
      }
    }
    const graceTimer = setTimeout(() => {
      void forceKillProcessTree(child).finally(() => {
        const finalTimer = setTimeout(finish, 300);
        finalTimer.unref?.();
      });
    }, Math.max(50, killGraceMs));
    graceTimer.unref?.();
  });
}

export function createStdioMcpClient(
  serverConfig,
  {
    killGraceMs = DEFAULT_KILL_GRACE_MS,
    clientInfo = { name: "biliscript-bridge", version: "1.0.0" },
    onClose
  } = {}
) {
  let child = null;
  let connected = false;
  let connectingPromise = null;
  let closingPromise = null;
  let nextId = 1;
  let stdoutBuffer = "";
  let stderrTail = "";
  let serverInfo = null;
  let protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
  let capabilities = {};
  const pending = new Map();

  const rejectAllPending = (message) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(new Error(message));
    }
  };

  const writeMessage = (payload) => {
    if (!child || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new Error("MCP stdio 子进程输入流不可用");
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  const sendNotification = (method, params) => {
    try {
      writeMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {})
      });
    } catch {
    }
  };

  const sendRequest = (method, params, { timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, signal } = {}) => {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.reject(new Error("MCP stdio 子进程未运行"));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        pending.delete(id);
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        sendNotification("notifications/cancelled", { requestId: id, reason: "cancelled" });
        reject(createAbortError(signal));
      };
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            sendNotification("notifications/cancelled", { requestId: id, reason: "timeout" });
            reject(new Error(`MCP 请求超时（${method}，${timeoutMs}ms）`));
          }, timeoutMs)
        : null;
      timer?.unref?.();
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      pending.set(id, {
        resolve: (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
        timer,
        signal,
        onAbort
      });
      try {
        writeMessage({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {})
        });
      } catch (error) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(error);
        }
      }
    });
  };

  const handleStdoutLine = (rawLine) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isPlainObject(parsed)) return;
    if (!Object.prototype.hasOwnProperty.call(parsed, "id") || parsed.id === null || parsed.id === undefined) {
      return;
    }
    const entry = pending.get(parsed.id);
    if (!entry) return;
    if (parsed.error) {
      const errMessage = String(parsed.error?.message || "MCP 服务端返回错误");
      const error = new Error(errMessage);
      if (typeof parsed.error?.code === "number") error.code = parsed.error.code;
      entry.reject(error);
      return;
    }
    entry.resolve(parsed.result);
  };

  const spawnAndInitialize = async ({ timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, signal } = {}) => {
    if (signal?.aborted) throw createAbortError(signal);
    const mergedEnv = serverConfig.env ? { ...process.env, ...serverConfig.env } : { ...process.env };
    const spawned = spawn(serverConfig.command, serverConfig.args || [], {
      cwd: serverConfig.cwd,
      env: mergedEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32"
    });
    child = spawned;
    stdoutBuffer = "";
    stderrTail = "";

    spawned.stdout.setEncoding("utf8");
    spawned.stdout.on("data", (chunk) => {
      if (child !== spawned) return;
      stdoutBuffer += chunk;
      if (Buffer.byteLength(stdoutBuffer, "utf8") > MAX_STDOUT_BUFFER_BYTES) {
        stdoutBuffer = "";
        void close();
        return;
      }
      let newlineIndex = stdoutBuffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex);
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        handleStdoutLine(line);
        newlineIndex = stdoutBuffer.indexOf("\n");
      }
    });

    spawned.stderr.setEncoding("utf8");
    spawned.stderr.on("data", (chunk) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL_BYTES);
    });

    spawned.on("error", (error) => {
      if (child !== spawned) return;
      connected = false;
      const suffix = stderrTail.trim() ? `（stderr: ${stderrTail.trim().slice(-200)}）` : "";
      rejectAllPending(`MCP stdio 启动失败: ${error.message}${suffix}`);
    });

    spawned.on("exit", (code, exitSignal) => {
      if (child !== spawned) return;
      connected = false;
      child = null;
      const reason = exitSignal ? `signal ${exitSignal}` : `code ${code ?? "unknown"}`;
      const suffix = stderrTail.trim() ? `（stderr: ${stderrTail.trim().slice(-200)}）` : "";
      rejectAllPending(`MCP stdio 子进程已退出（${reason}）${suffix}`);
      onClose?.();
    });

    try {
      const initResult = await sendRequest(
        "initialize",
        {
          protocolVersion: SUPPORTED_MCP_PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo
        },
        { timeoutMs, signal }
      );
      if (isPlainObject(initResult)) {
        if (typeof initResult.protocolVersion === "string" && initResult.protocolVersion.trim()) {
          protocolVersion = initResult.protocolVersion.trim();
        }
        serverInfo = isPlainObject(initResult.serverInfo) ? initResult.serverInfo : null;
        capabilities = isPlainObject(initResult.capabilities) ? initResult.capabilities : {};
      }
      sendNotification("notifications/initialized");
      connected = true;
      return {
        protocolVersion,
        serverInfo,
        capabilities
      };
    } catch (error) {
      await close();
      throw error;
    }
  };

  const connect = async (options = {}) => {
    if (connected && child && child.exitCode === null && child.signalCode === null) {
      return { protocolVersion, serverInfo, capabilities };
    }
    if (connectingPromise) return connectingPromise;
    connectingPromise = spawnAndInitialize(options).finally(() => {
      connectingPromise = null;
    });
    return connectingPromise;
  };

  const ping = async ({ timeoutMs = 5000, signal } = {}) => {
    await connect({ timeoutMs, signal });
    try {
      await sendRequest("ping", {}, { timeoutMs, signal });
      return true;
    } catch (error) {
      if (error?.code === -32601) {
        await sendRequest("tools/list", {}, { timeoutMs, signal });
        return true;
      }
      throw error;
    }
  };

  const listTools = async ({ timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, signal } = {}) => {
    await connect({ timeoutMs, signal });
    const tools = [];
    let cursor;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await sendRequest(
        "tools/list",
        cursor ? { cursor } : {},
        { timeoutMs, signal }
      );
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

  const callTool = async (name, args = {}, { timeoutMs = serverConfig.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, signal } = {}) => {
    await connect({ timeoutMs, signal });
    return sendRequest(
      "tools/call",
      {
        name,
        arguments: isPlainObject(args) ? args : {}
      },
      { timeoutMs, signal }
    );
  };

  const close = () => {
    if (closingPromise) return closingPromise;
    const activeChild = child;
    child = null;
    connected = false;
    rejectAllPending("MCP stdio 连接已关闭");
    closingPromise = terminateChildProcess(activeChild, killGraceMs).finally(() => {
      closingPromise = null;
    });
    return closingPromise;
  };

  return {
    transport: "stdio",
    connect,
    ping,
    listTools,
    callTool,
    close,
    isConnected: () => connected && child !== null && child.exitCode === null && child.signalCode === null,
    getPid: () => child?.pid ?? null,
    getServerInfo: () => serverInfo
  };
}
