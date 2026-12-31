import http from "node:http";
import { DEFAULT_PORT, HOST, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "./constants.mjs";
import { defaultRawHttpRequest, validateAndResolvePublicUrl } from "./host-fetch.mjs";
import { httpConfigPath, readHttpConfig } from "./mcp-http-config.mjs";
import { createRemoteToolPolicy } from "./mcp-remote-tools.mjs";
import { doctorAuthorization } from "./oauth.mjs";

export const HTTP_GROUP = "远程 MCP HTTP";
const RESOURCE = "/.well-known/oauth-protected-resource";
const MAX_BYTES = 64 * 1024;

function localRequest(port, signal, path, method, authorization) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: HOST, port, path, method: method ? "POST" : "GET", agent: false, signal,
      headers: {
        ...(method ? { "content-type": "application/json" } : {}),
        ...(authorization ? { authorization } : {})
      }
    }, async res => {
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of res) {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) throw new Error("MCP HTTP 响应过大");
          chunks.push(chunk);
        }
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode, headers: res.headers, body: text ? JSON.parse(text) : null });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(method ? JSON.stringify({ jsonrpc: "2.0", id: 1, method }) : undefined);
  });
}

function matchesResource(data, origin) {
  return data?.resource === origin + "/mcp" && Array.isArray(data.authorization_servers) &&
    data.authorization_servers.length === 1 && data.authorization_servers[0] === origin;
}

async function discover(request, origin) {
  const resource = await request(RESOURCE);
  if (resource.status !== 200 || !matchesResource(resource.body, origin)) throw new Error();
  const nested = await request(RESOURCE + "/mcp");
  const { status, body } = await request("/.well-known/oauth-authorization-server");
  if (nested.status !== 200 || !matchesResource(nested.body, origin) || status !== 200 ||
      body?.issuer !== origin || body.authorization_endpoint !== origin + "/oauth/authorize" ||
      body.token_endpoint !== origin + "/oauth/token" || !Array.isArray(body.code_challenge_methods_supported) ||
      !body.code_challenge_methods_supported.includes("S256") || !Array.isArray(body.scopes_supported) ||
      !body.scopes_supported.includes("mcp:read")) throw new Error();
  return {
    allowPrivate: body.scopes_supported.includes("mcp:private"),
    allowTranscribe: body.scopes_supported.includes("mcp:transcribe")
  };
}

async function inspect(request, authorization, policy) {
  const init = await request("/mcp", "initialize", authorization);
  if (init.status !== 200 || init.body?.id !== 1 || init.body.jsonrpc !== "2.0" ||
      init.body.result?.serverInfo?.name !== "biliscript" ||
      !SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(init.body.result?.protocolVersion)) throw new Error();
  const { status, body, headers } = await request("/mcp", "tools/list", authorization);
  const tools = body?.result?.tools;
  const expected = createRemoteToolPolicy(policy).tools.map(t => t.name);
  const extraRedirects = Number(headers["x-biliscript-redirects"]);
  const daemonPort = Number(headers["x-biliscript-daemon-port"]);
  const flag = headers["x-biliscript-static"];
  if (status !== 200 || body?.id !== 1 || body.jsonrpc !== "2.0" || !Array.isArray(tools) ||
      tools.length !== expected.length || !expected.every(name => tools.some(t => t?.name === name)) ||
      !Number.isInteger(daemonPort) || daemonPort < 1 || daemonPort > 65535 ||
      !Number.isSafeInteger(extraRedirects) || extraRedirects < 0 || !["0", "1"].includes(flag)) throw new Error();
  return { toolCount: tools.length, ...policy, allowStatic: flag === "1", extraRedirects, daemonPort };
}

async function publicDiscovery(origin, timeoutMs, signal, { dnsLookup, rawRequest = defaultRawHttpRequest } = {}) {
  const resolved = await Promise.race([
    validateAndResolvePublicUrl(origin + RESOURCE, { dnsLookup }),
    new Promise((_, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })
  ]);
  const response = await rawRequest(resolved, {
    direct: true, timeoutMs, signal, headers: { accept: "application/json" },
    maxRawBytes: MAX_BYTES, maxDecompressedBytes: MAX_BYTES
  });
  try {
    return response.status === 200 && matchesResource(JSON.parse(response.body), origin);
  } catch {
    return false;
  }
}

export async function checkMcpHttp({ port, daemonPort, asrGuard, asrTasks, remoteBinding, readOnlySubtitles, customAgentTokenPath, timeoutMs, network, signal }) {
  const checks = [];
  const add = (key, label, status, summary, repairHint, details) =>
    checks.push({ id: "mcp-http-" + key, label, status, summary, repairHint, details });
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === DEFAULT_PORT || port === daemonPort) {
    add("port", "独立端口", "error", "MCP HTTP 端口无效或与 Daemon 冲突。", "请核对 --mcp-http-port。");
    return checks;
  }
  let config;
  try {
    config = readHttpConfig(httpConfigPath(customAgentTokenPath));
    add("config", "本机凭据", "ok", process.platform === "win32"
      ? "配置有效，请另行确认 Windows 目录访问权限。" : "配置有效，文件属主与访问权限通过检查。");
  } catch {
    add("config", "本机凭据", "error", "未找到有效的 mcp-http.json 或文件权限不安全。",
      "请先运行 biliscript mcp-http，确认当前用户可读配置且 POSIX 文件权限为 0600。");
    return checks;
  }

  const local = "http://" + HOST + ":" + port;
  const origin = config.public_url ?? local;
  const deadline = () => AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  const request = localRequest.bind(null, port, deadline());
  let policy;
  try {
    policy = await discover(request, origin);
    add("discovery", "OAuth 发现", "ok", "回环端口 " + port + " 的资源、授权端点和 PKCE S256 匹配。");
  } catch {
    add("discovery", "OAuth 发现", "error", "回环端口 " + port + " 不可达或元数据与配置不匹配。",
      "检查 mcp-http 进程、--public-url 和 --mcp-http-port 后重试。");
    return checks;
  }
  try {
    const get = await request("/mcp");
    const post = await request("/mcp", "initialize");
    if (get.status !== 405 || get.headers.allow !== "POST" || post.status !== 401 ||
        post.headers["www-authenticate"] !== 'Bearer resource_metadata="' + origin + RESOURCE + '"') throw new Error();
    add("auth", "访问控制", "ok", "GET 返回 405，未授权 POST 返回 401 并指向正确的资源元数据。");
  } catch {
    add("auth", "访问控制", "error", "GET 或匿名 POST 的拒绝响应不正确。", "暂停公网转发并检查 HTTP 服务。");
    return checks;
  }
  try {
    const details = await inspect(request, doctorAuthorization(config, local), policy);
    if (details.daemonPort !== daemonPort) {
      add("tools", "握手与权限", "error",
        `HTTP 服务指向 Daemon 端口 ${details.daemonPort}，本次检查的端口是 ${daemonPort}。`,
        "请核对 mcp-http 的 BILISCRIPT_BRIDGE_PORT 并用对应的 --port 重新体检。", details);
      return checks;
    }
    const { toolCount, allowPrivate, allowTranscribe, allowStatic, extraRedirects } = details;
    if (allowTranscribe && (asrGuard === false || asrTasks === false)) {
      const reason = asrGuard === false
        ? "当前 Daemon 不支持防重派，转写请求会被拒绝。"
        : "当前 Daemon 不支持异步转写，后台任务与进度查询会被拒绝。";
      add("tools", "握手与权限", "error", reason,
        "请等待原有任务结束，再更新并重启 Daemon 和扩展。", details);
      return checks;
    }
    if (remoteBinding === false) {
      add("tools", "握手与权限", "error", "当前 Daemon 不支持浏览器实例绑定，远程工具无法使用。",
        "请等待现有任务结束，更新并重启 Daemon、扩展和 mcp-http，再重新授权。", details);
      return checks;
    }
    if (allowTranscribe && readOnlySubtitles === false) {
      add("tools", "握手与权限", "error", "当前 Daemon 不支持只读字幕，带转写授权的字幕读取请求会被拒绝。",
        "请等待原有任务结束，再更新并重启 Daemon 和扩展。", details);
      return checks;
    }
    const status = allowPrivate || allowTranscribe || allowStatic ? "warn" : "ok";
    add("tools", "握手与权限", status, "已发现 " + toolCount + " 个工具，个人数据" + (allowPrivate ? "开启" : "关闭") +
      "，转写" + (allowTranscribe ? "开启" : "关闭") + "，静态凭据" + (allowStatic ? "开启" : "关闭") +
      "，额外回调 " + extraRedirects + " 个。", status === "warn" ? "确认仅启用必需的权限。" : undefined, details);
  } catch {
    add("tools", "握手与权限", "error", "本机 MCP 初始化或工具清单校验失败。", "确认服务与 CLI 版本、配置目录一致并重启服务。");
    return checks;
  }
  if (!config.public_url) {
    add("public", "公网 HTTPS", "skip", "未配置 --public-url，未探测公网。");
    return checks;
  }
  try {
    const ok = await publicDiscovery(origin, timeoutMs, deadline(), network);
    if (ok) add("public", "公网 HTTPS", "ok", "已通过 HTTPS 获取匹配的公开资源元数据。");
    else add("public", "公网 HTTPS", "error", "公网返回重定向、错误状态或不匹配的元数据。",
      "检查 Funnel 或反向代理是否仅转发到 MCP HTTP 端口 " + port + "。");
  } catch {
    add("public", "公网 HTTPS", "warn", "无法从本机验证公网元数据。私网解析会被跳过。",
      "核对 DNS、证书与 Funnel 设置，再从外部网络验证资源元数据。");
  }
  return checks;
}
