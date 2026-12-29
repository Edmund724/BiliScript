import http from "node:http";
import https from "node:https";
import tls from "node:tls";

const CONNECTION_ERRORS = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "EPIPE"]);
const PROXY_HINT = "请检查系统代理和 BILISCRIPT_BILI_PROXY，或设为 direct 仅使用直连。";

function skipsProxy({ parsed, hostname }, env) {
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  return (env.no_proxy ?? env.NO_PROXY ?? "").split(",").some(entry => {
    const [host, matchPort] = entry.trim().toLowerCase().split(":");
    if (!host || (matchPort && matchPort !== port)) return false;
    const suffix = host.replace(/^\*?\./, "");
    return host === "*" || hostname === suffix || hostname.endsWith("." + suffix);
  });
}

function parseProxy(raw) {
  try {
    const proxy = new URL(raw);
    if (["http:", "https:"].includes(proxy.protocol) && proxy.pathname === "/" && !proxy.search && !proxy.hash) {
      const auth = proxy.username || proxy.password
        ? decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)
        : "";
      return { proxy, auth };
    }
  } catch {
  }
  throw new Error("B 站代理配置无效。请将 BILISCRIPT_BILI_PROXY 设为 direct、system 或 HTTP(S) 代理地址。");
}

export async function requestBili(resolved, options, request) {
  const env = process.env;
  const mode = env.BILISCRIPT_BILI_PROXY?.trim() || "auto";
  const isSystem = mode === "system" || mode === "auto";
  const bypass = mode === "direct" || (isSystem && skipsProxy(resolved, env));
  const configured = resolved.parsed.protocol === "https:" ? env.https_proxy || env.HTTPS_PROXY : undefined;
  const endpoint = isSystem ? configured || env.http_proxy || env.HTTP_PROXY : mode;
  const fallback = !bypass && mode === "auto" && !!endpoint;
  const started = Date.now();
  if (bypass || mode === "auto") {
    try {
      return await request(resolved, {
        ...options,
        direct: true,
        timeoutMs: fallback ? Math.ceil(options.timeoutMs / 2) : options.timeoutMs
      });
    } catch (error) {
      if (options.signal?.aborted || !CONNECTION_ERRORS.has(error.code)) throw error;
      if (!fallback) {
        throw new Error("B 站直连失败（" + error.code + "）。请检查网络或用 BILISCRIPT_BILI_PROXY 指定代理。");
      }
    }
  }
  if (!endpoint) throw new Error("未找到系统代理，请设置 HTTPS_PROXY 或 BILISCRIPT_BILI_PROXY。");
  const { proxy, auth } = parseProxy(endpoint);
  try {
    return await request(resolved, {
      ...options,
      proxy,
      proxyAuth: auth,
      timeoutMs: Math.max(1, options.timeoutMs - (Date.now() - started))
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const reason = error.proxyStatus ? "（HTTP " + error.proxyStatus + "）" : "";
    throw new Error((fallback ? "B 站直连和系统代理均失败" : "B 站代理请求失败") + reason + "。" + PROXY_HINT);
  }
}

export function proxyAgent(resolved, proxy, auth, signal) {
  const secure = resolved.parsed.protocol === "https:";
  const client = secure ? https : http;
  const agent = new client.Agent();
  const address = resolved.family === 6 ? "[" + resolved.address + "]" : resolved.address;
  const target = address + ":" + (resolved.parsed.port || (secure ? "443" : "80"));
  const connector = proxy.protocol === "https:" ? https : http;
  const headers = { host: target };
  if (auth) {
    headers["proxy-authorization"] = "Basic " + Buffer.from(auth).toString("base64");
  }
  agent.createConnection = (_options, done) => {
    const tunnel = connector.request({
      hostname: proxy.hostname.replace(/^\[|\]$/g, ""),
      port: proxy.port || undefined,
      path: target,
      method: "CONNECT",
      headers,
      agent: new connector.Agent(),
      signal
    });
    tunnel.once("error", done);
    tunnel.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200 || head.length || signal.aborted) {
        socket.destroy();
        done(Object.assign(new Error("代理拒绝连接"), { proxyStatus: response.statusCode }));
        return;
      }
      done(null, secure ? tls.connect({ socket, servername: resolved.hostname }) : socket);
    });
    tunnel.end();
  };
  return agent;
}
