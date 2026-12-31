import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareHttpConfig } from "../../agent-bridge/mcp-http-config.mjs";
import { startMcpHttpServer } from "../../agent-bridge/mcp-http.mjs";
import { ensureToken } from "../../agent-bridge/auth.mjs";
import { computeAgentClientProof, connectWebSocket, createDaemon, parseCliArgs } from "../../skills/biliscript/scripts/biliscript.mjs";

const script = resolve("npm/biliscript/bin/biliscript.mjs");
const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const video = "BV1xx411c7mD";
const profile = { instanceId: "c".repeat(32), mid: 12385678, uname: "测试账号", browser: "Chrome" };
const otherProfile = { instanceId: "d".repeat(32), mid: 23456789, uname: "<img src=x>", browser: "Firefox" };
const fixed = ["--bind-instance", profile.instanceId, "--bind-mid", String(profile.mid)];
const staticFlags = ["--allow-static-bearer", ...fixed];
const ticketOf = (html: string) => /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? "";
const choicesOf = (html: string) => Array.from(html.matchAll(/name="selection" value="([^"]+)"/g), m => m[1] ?? "");
const taskId = "asr_" + "a".repeat(32);
const forwarded = { "x-forwarded-host": "bridge.example.org", "x-forwarded-proto": "https" };
const baseTools = ["biliscript_fetch", "biliscript_subtitles", "biliscript_comments", "biliscript_frame",
  "biliscript_parts", "biliscript_search_parts"];
type Fields = Record<string, string>;
type Config = ReturnType<typeof prepareHttpConfig>["data"];
let dir: string;
const servers: http.Server[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "biliscript-http-"));
  vi.stubEnv("BILISCRIPT_AGENT_TOKEN_PATH", join(dir, "agent-token"));
  vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(dir, "daemon-token"));
  vi.stubEnv("BILISCRIPT_BRIDGE_PORT", "18492");
  vi.stubEnv("BILISCRIPT_MCP_HTTP_PORT", undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map(close));
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function rpc(url: string, token: string, method: string, params?: unknown) {
  return fetch(url + "/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
}

function form(url: string, fields: Fields, headers: Fields = {}) {
  return fetch(url, { method: "POST", body: new URLSearchParams(fields), redirect: "manual", headers });
}

function freePort(server: http.Server) {
  return (server.address() as { port: number }).port;
}

function close(server: http.Server) {
  return new Promise<void>(resolveClose => server.close(resolveClose));
}

async function start(flags: string[] = [], redirectUris: string[] = [], instances = [profile]) {
  const parsed = parseCliArgs(["mcp-http", ...flags]);
  const options = { redirectUris, ...parsed?.options as { publicUrl?: string } };
  const { file, data } = prepareHttpConfig(options);
  const executeDaemon = vi.fn<Parameters<typeof startMcpHttpServer>[0]["executeDaemon"]>(
    async (command, args) => ({ command, video: { bvid: args?.bvid }, subtitle: { items: [] } })
  );
  const bindings: unknown[] = [];
  const probe = vi.fn(async () => ({ instances }));
  const server = await startMcpHttpServer({ ...options, file, port: 0, executeDaemon(command, args) {
    if (command === "remote-instances") return probe();
    if (command !== "remote-bound") throw new Error("未绑定的派发");
    bindings.push(args?.binding);
    return executeDaemon(String(args?.command), args?.options as Record<string, unknown>);
  } });
  servers.push(server);
  const url = "http://127.0.0.1:" + freePort(server);
  const authParams = {
    response_type: "code", client_id: data.client_id, redirect_uri: redirect,
    code_challenge_method: "S256", code_challenge: challenge, state: "hello+&=世界"
  };
  const authorize = (extra: Fields = {}) =>
    fetch(url + "/oauth/authorize?" + new URLSearchParams({ ...authParams, ...extra }), { redirect: "manual" });
  const select = (ticket: string, extra: Fields = {}) =>
    form(url + "/oauth/authorize", { ticket, decision: "select", approval_code: data.approval_code, ...extra });
  const confirm = (ticket: string, selection: string) =>
    form(url + "/oauth/authorize", { ticket, decision: "allow", selection });
  const approve = async (ticket: string, extra: Fields = {}) => {
    const page = await select(ticket, extra);
    if (page.status !== 200) return page;
    return confirm(ticket, choicesOf(await page.text())[0] ?? "");
  };
  const issueCode = async (extra: Fields = {}) => {
    const page = await authorize(extra);
    expect(page.status).toBe(200);
    const html = await page.text();
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const response = await approve(ticket);
    expect(response.status).toBe(303);
    const callback = new URL(response.headers.get("location") ?? "");
    expect(callback.searchParams.get("state")).toBe(authParams.state);
    return callback.searchParams.get("code") ?? "";
  };
  const client = { client_id: data.client_id, client_secret: data.client_secret };
  const exchange = (code: string, extra: Fields = {}) => form(url + "/oauth/token", {
    ...client, grant_type: "authorization_code", redirect_uri: redirect, code_verifier: verifier, code, ...extra
  });
  const refresh = (token: string, extra: Fields = {}) => form(url + "/oauth/token", {
    ...client, grant_type: "refresh_token", refresh_token: token, ...extra
  });
  const tokens = async (extra: Fields = {}) => {
    const response = await exchange(await issueCode(extra));
    expect(response.status).toBe(200);
    return await response.json() as { access_token: string; refresh_token: string };
  };
  return { url, file, data, authorize, approve, issueCode, exchange, refresh, tokens, executeDaemon, select, confirm, probe, bindings };
}

describe("远程 Profile 与账号绑定", () => {
  it("未确认时不探测账号，选择只对当前授权有效，刷新保留实例与 UID", async () => {
    const app = await start(["--allow-private"], [], [profile, otherProfile]);
    const first = await (await app.authorize()).text();
    expect(first).not.toContain(profile.uname);
    const ticket = ticketOf(first);
    expect((await app.select(ticket, { approval_code: "invalid" })).status).toBe(403);
    expect(app.probe).not.toHaveBeenCalled();
    const page = await app.select(ticket);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain(profile.uname);
    expect(html).not.toContain("<img");
    expect(html).toContain("Firefox");
    expect(html).not.toContain(" checked");
    const choices = choicesOf(html);
    expect(choices).toHaveLength(2);
    const selection = choices[1] ?? "";
    const otherTicket = ticketOf(await (await app.authorize()).text());
    expect((await app.confirm(otherTicket, selection)).status).toBe(403);
    expect((await app.confirm(ticket, selection + "x")).status).toBe(403);
    const grant = await app.confirm(ticket, selection);
    expect(grant.status).toBe(303);
    const code = new URL(grant.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const pair = await (await app.exchange(code)).json();
    const refreshed = await (await app.refresh(pair.refresh_token)).json();
    await rpc(app.url, pair.access_token, "tools/call", { name: "biliscript_tabs", arguments: {} });
    await rpc(app.url, refreshed.access_token, "tools/call", { name: "biliscript_fetch", arguments: { video } });
    expect(app.bindings).toEqual(Array(2).fill({ instanceId: otherProfile.instanceId, mid: otherProfile.mid }));
    const claims = atob((String(pair.access_token).split(".")[0] ?? "").replaceAll("-", "+").replaceAll("_", "/"));
    expect(claims.includes(otherProfile.instanceId) || claims.includes(String(otherProfile.mid))).toBe(false);
  });

  it("CLI 限定唯一实例时勾选，确认前账号切换不能签发授权码", async () => {
    const instances = [profile, otherProfile];
    const app = await start(fixed, [], instances);
    const ticket = ticketOf(await (await app.authorize()).text());
    const page = await (await app.select(ticket)).text();
    expect(page).toContain(" checked");
    expect(page).not.toContain("Firefox");
    instances[0] = { ...profile, mid: 0 };
    expect((await app.confirm(ticket, choicesOf(page)[0] ?? "")).status).toBe(403);
    expect(choicesOf(await (await app.select(ticket)).text())).toEqual([]);
  });

  it("同一 URL 收紧实例限制后，旧访问和刷新凭据不可越界", async () => {
    const url = ["--public-url", "https://bridge.example.org"];
    const app = await start(url, [], [otherProfile]);
    const pair = await app.tokens();
    const restricted = await start([...url, ...fixed]);
    expect((await rpc(restricted.url, pair.access_token, "ping")).status).toBe(401);
    expect((await restricted.refresh(pair.refresh_token)).status).toBe(400);
  });

  it("指定端口被占用时不更改运行中服务的静态凭据", async () => {
    const app = await start(staticFlags);
    const child = spawnSync(process.execPath, [script, "mcp-http", "--port", new URL(app.url).port,
      "--allow-static-bearer", "--bind-instance", otherProfile.instanceId, "--bind-mid", "0"], {
      env: process.env, encoding: "utf8", windowsHide: true
    });
    expect(child.status).toBe(1);
    expect((await rpc(app.url, app.data.static_bearer, "ping")).status).toBe(200);
  });

  it("静态凭据强制固定目标，改绑不会让旧凭据读取另一个账号", async () => {
    expect(parseCliArgs(["mcp-http", "--allow-static-bearer"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--bind-mid", "1e2"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--list-instances"])).toMatchObject({ options: { listInstances: true } });
    const app = await start(staticFlags);
    const other = await start(["--allow-static-bearer", "--bind-instance", otherProfile.instanceId, "--bind-mid", "0"]);
    expect((await rpc(other.url, app.data.static_bearer, "ping")).status).toBe(401);
    expect((await rpc(app.url, other.data.static_bearer, "ping")).status).toBe(401);
    await rpc(other.url, other.data.static_bearer, "tools/call", { name: "biliscript_fetch", arguments: { video } });
    expect(other.bindings).toEqual([{ instanceId: otherProfile.instanceId, mid: 0 }]);
  });
});

describe("MCP HTTP 端口、发现与鉴权", () => {
  it("CLI 与守护端口分离，拒绝端口冲突和不安全的公网地址", () => {
    expect(parseCliArgs(["mcp-http"])).toMatchObject({ port: 18493 });
    vi.stubEnv("BILISCRIPT_MCP_HTTP_PORT", "20101");
    vi.stubEnv("BILISCRIPT_BRIDGE_PORT", "20102");
    expect(parseCliArgs(["mcp-http"])).toMatchObject({ port: 20101 });
    expect(parseCliArgs(["mcp-http", "--port", "20103"])).toMatchObject({ port: 20103 });
    expect(parseCliArgs(["mcp-http", "--port", "18492"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--port", "20102"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--public-url", "http://example.org"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--public-url", "https://safe.example@evil.org"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--allow-redirect-host", "claude.ai"])).toHaveProperty("error");
  });

  it("拒绝伪造 Origin，默认忽略 Host 和转发头，不提供 SSE、配对、关机或 WebSocket 路由", async () => {
    const app = await start();
    const info = await fetch(app.url + "/.well-known/oauth-protected-resource", {
      headers: { ...forwarded, host: "evil.example" }
    });
    expect(await info.json()).toMatchObject({ resource: app.url + "/mcp", authorization_servers: [app.url] });
    const get = await fetch(app.url + "/mcp");
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    const noAuth = await fetch(app.url + "/mcp", { method: "POST" });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toBe('Bearer resource_metadata="' + app.url + '/.well-known/oauth-protected-resource"');
    expect((await rpc(app.url, app.data.static_bearer, "ping")).status).toBe(401);
    expect((await fetch(app.url + "/mcp", { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(app.url + "/shutdown", { method: "POST" })).status).toBe(404);
    expect((await fetch(app.url + "/pair")).status).toBe(404);
    expect((await fetch(app.url + "/extension")).status).toBe(404);
  });

  it("信任代理仅接受单个 HTTPS 地址，显式公网 URL 优先并持久化", async () => {
    const proxy = await start(["--trust-proxy"]);
    const path = "/.well-known/oauth-protected-resource/mcp";
    const info = await fetch(proxy.url + path, { headers: forwarded });
    expect(await info.json()).toMatchObject({ resource: "https://bridge.example.org/mcp" });
    const bad = await fetch(proxy.url + path, { headers: { ...forwarded, "x-forwarded-host": "evil.org, safe.org" } });
    expect(bad.status).toBe(400);
    const explicit = await start(["--trust-proxy", "--public-url", "https://site.ts.net/"]);
    const meta = await fetch(explicit.url + "/.well-known/oauth-authorization-server", { headers: forwarded });
    expect(await meta.json()).toMatchObject({
      issuer: "https://site.ts.net", authorization_endpoint: "https://site.ts.net/oauth/authorize",
      token_endpoint: "https://site.ts.net/oauth/token", code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"]
    });
    expect(prepareHttpConfig({}).data.public_url).toBe("https://site.ts.net");
  });
});

describe("MCP OAuth 授权码与刷新", () => {
  it.each([
    redirect + "/", redirect + "?app=other", redirect.replace(".com/", ".com:443/"),
    redirect.replace(".com/", ".com:8443/"), redirect.replace("/connector", "/%63onnector"),
    "https://chatgpt.com/cb", "https://gemini.google.com/cb", "https://chat.openai.com/cb",
    "https://a.google.com/cb", "https://a.googleapis.com/cb", "https://a.googleusercontent.com/r/other",
    "http://localhost:7777/cb", "http://127.0.0.1/cb", "https://claude.ai/cb", "https://chatgpt.com.evil.org",
    "https://evilgoogle.com", "http://chatgpt.com/cb", "https://user@chatgpt.com", redirect + "#fragment", "https://evil.org"
  ])("默认拒绝未注册回调 %s", async redirect_uri => {
    const app = await start();
    const response = await app.authorize({ redirect_uri });
    expect(response.status).toBe(400);
    expect(response.headers.has("location")).toBe(false);
  });

  it.each([
    ["https://a.googleusercontent.com/r/app", "https://a.googleusercontent.com/r/other"],
    ["https://a.googleusercontent.com/a/app", "https://b.googleusercontent.com/a/app"],
    ["http://localhost:7777/cb", "http://localhost:7778/cb"],
    ["http://127.0.0.1/cb", "http://127.0.0.1/cb?other"],
    ["https://my.example/cb", "https://my.example/other"]
  ])("追加回调 %s 仅允许原文匹配", async (redirect_uri, other) => {
    const app = await start([], [redirect_uri]);
    expect((await app.authorize()).status).toBe(200);
    expect((await app.authorize({ redirect_uri })).status).toBe(200);
    expect((await app.authorize({ redirect_uri: other })).status).toBe(400);
  });

  it.each([
    "https://claude.ai/cb", "https://app.Claude.ai/cb", "http://my.example/cb", "http://127.1/cb",
    "https://user:pass@my.example/cb", "https://my.example/cb#", "https://*.example/cb", "https://my.example/*",
    "https://my.example/cb?code=other", "https://my.example/cb?%73tate=other", "https://my.example/cb?error=other"
  ])("拒绝注册非法回调 %s", async redirect_uri => {
    await expect(start([], [redirect_uri]).then(() => null)).rejects.toThrow("redirect_uri");
  });

  it("确认页转义完整回调，跳转保留原查询串，兑换绑定签发时的 URI", async () => {
    const redirect_uri = "https://my.example/cb?name=a%20b&copy=1";
    const other = "https://my.example/cb?name=a+b&copy=1";
    const app = await start(["--allow-redirect-uri", other, "--allow-redirect-uri", redirect_uri]);
    const html = await (await app.authorize({ redirect_uri })).text();
    expect(html.includes("https://my.example/cb?name=a%20b&amp;copy=1")).toBe(true);
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const response = await app.approve(ticket);
    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    expect(location.startsWith(redirect_uri + "&")).toBe(true);
    const code = new URL(location).searchParams.get("code") ?? "";
    expect((await app.exchange(code, { redirect_uri: other })).status).toBe(400);
    expect((await app.exchange(code, { redirect_uri })).status).toBe(200);
  });

  it("确认页显示完整回调和权限，绑定原始请求并验证本机确认码", async () => {
    const app = await start();
    expect((await app.authorize({ code_challenge_method: "plain" })).status).toBe(400);
    expect((await app.authorize({ resource: "https://other.example.org/mcp" })).status).toBe(400);
    expect((await app.authorize({ client_id: "other" })).status).toBe(400);
    const page = await app.authorize();
    const html = await page.text();
    expect(html.includes(redirect)).toBe(true);
    expect(html.includes("分 P")).toBe(true);
    expect(html.includes("指定时间")).toBe(true);
    expect(html.includes("转写缓存")).toBe(true);
    expect(html.includes("当前画面")).toBe(false);
    expect(html.includes("消耗额度")).toBe(false);
    expect(html.includes(app.data.approval_code) || html.includes(app.data.client_secret)).toBe(false);
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1] ?? "";
    expect((await app.approve(ticket, { approval_code: "" })).status).toBe(403);
    expect((await app.approve(ticket + "x")).status).toBe(400);
    const denied = await app.approve(ticket, { decision: "deny" });
    expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe("access_denied");
  });

  it("确认页仅在请求转写权限时提示主动和自动转写的费用", async () => {
    const app = await start(["--allow-transcribe"]);
    const read = await (await app.authorize({ scope: "mcp:read" })).text();
    expect(read.includes("消耗额度")).toBe(false);
    const transcribe = await (await app.authorize({ scope: "mcp:read mcp:transcribe" })).text();
    expect(transcribe.includes("主动转写")).toBe(true);
    expect(transcribe.includes("自动转写")).toBe(true);
    expect(transcribe.includes("消耗额度")).toBe(true);
  });

  it("确认页仅在请求私有权限时列出当前画面", async () => {
    const app = await start(["--allow-private"]);
    const read = await (await app.authorize({ scope: "mcp:read" })).text();
    expect(read.includes("当前画面")).toBe(false);
    const privatePage = await (await app.authorize({ scope: "mcp:read mcp:private" })).text();
    expect(privatePage.includes("截取当前画面")).toBe(true);
  });

  it("校验客户端、回调、PKCE、资源及授权码单次消费，支持 Basic 与表单凭据", async () => {
    const app = await start();
    const code = await app.issueCode({ resource: app.url + "/mcp" });
    expect((await app.exchange(code, { client_id: "wrong" })).status).toBe(401);
    expect((await app.exchange(code, { client_secret: "wrong" })).status).toBe(401);
    expect((await app.exchange(code, { redirect_uri: redirect + "/other" })).status).toBe(400);
    expect((await app.exchange(code, { code_verifier: "x".repeat(43) })).status).toBe(400);
    expect((await app.exchange(code + "x")).status).toBe(400);
    expect((await app.exchange(code, { resource: "https://other.example/mcp" })).status).toBe(400);
    const ok = await form(app.url + "/oauth/token", {
      grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect
    }, { authorization: "Basic " + btoa(app.data.client_id + ":" + app.data.client_secret) });
    expect(ok.status).toBe(200);
    expect((await app.exchange(code)).status).toBe(400);
  });

  it("拒绝过期或篡改的凭据、跨资源使用及令牌类型混用，刷新后能调用工具", async () => {
    const app = await start(["--trust-proxy"]);
    vi.useFakeTimers({ toFake: ["Date"] });
    const code = await app.issueCode();
    vi.setSystemTime(Date.now() + 91000);
    expect((await app.exchange(code)).status).toBe(400);
    const pair = await app.tokens();
    expect((await rpc(app.url, pair.refresh_token, "ping")).status).toBe(401);
    expect((await rpc(app.url, pair.access_token + "x", "ping")).status).toBe(401);
    expect((await app.refresh(pair.access_token)).status).toBe(400);
    expect((await app.refresh(pair.refresh_token + "x")).status).toBe(400);
    expect((await app.refresh(pair.refresh_token, { client_secret: "wrong" })).status).toBe(401);
    expect((await fetch(app.url + "/mcp", { method: "POST", headers: {
      ...forwarded, authorization: "Bearer " + pair.access_token
    } })).status).toBe(401);
    vi.setSystemTime(Date.now() + 3600_000);
    expect((await rpc(app.url, pair.access_token, "ping")).status).toBe(401);
    const fresh = await app.refresh(pair.refresh_token);
    expect(fresh.status).toBe(200);
    const token = (await fresh.json()).access_token;
    const result = await rpc(app.url, token, "tools/call", { name: "biliscript_fetch", arguments: { video } });
    expect(result.status).toBe(200);
    expect((await result.json()).result.content[0].text).toContain(video);
    vi.setSystemTime(Date.now() + 30 * 86400_000);
    expect((await app.refresh(pair.refresh_token)).status).toBe(400);
  });

  it("相同公网资源的新实例可验证访问和刷新令牌，不能兑换旧实例的授权码", async () => {
    const flags = ["--public-url", "https://video.example.org"];
    const original = await start(flags);
    const tokens = await original.tokens();
    const code = await original.issueCode();
    const another = await start(flags);
    expect((await rpc(another.url, tokens.access_token, "ping")).status).toBe(200);
    expect((await another.refresh(tokens.refresh_token)).status).toBe(200);
    expect((await another.exchange(code)).status).toBe(400);
  });

  it("轮换让正在监听的服务立即拒绝旧访问、刷新、授权码与静态凭据，日志不含密钥", async () => {
    const app = await start(staticFlags);
    const old = await app.tokens();
    const code = await app.issueCode();
    expect((await rpc(app.url, app.data.static_bearer, "ping")).status).toBe(200);
    const rotation = spawnSync(process.execPath, [script, "mcp-http", "--rotate-secret"], {
      env: process.env, encoding: "utf8", windowsHide: true
    });
    expect(rotation.status).toBe(0);
    const next = JSON.parse(readFileSync(app.file, "utf8")) as Config;
    const output = rotation.stdout + rotation.stderr;
    expect([next.client_secret, next.approval_code, next.static_bearer, next.signing_secret].some(secret => output.includes(secret))).toBe(false);
    expect((await rpc(app.url, old.access_token, "ping")).status).toBe(401);
    expect((await rpc(app.url, app.data.static_bearer, "ping")).status).toBe(401);
    expect((await app.exchange(code, { client_secret: next.client_secret })).status).toBe(400);
    expect((await app.refresh(old.refresh_token, { client_secret: next.client_secret })).status).toBe(400);
    expect((await rpc(app.url, next.static_bearer, "ping")).status).toBe(200);
  });

  it.skipIf(/^[a-z]:/i.test(process.execPath))("POSIX 凭据文件只允许所有者读写", async () => {
    const app = await start();
    expect(lstatSync(app.file).mode & 0o777).toBe(0o600);
  });
});

describe("远程工具授权范围", () => {
  it("分发 CLI 只访问绑定浏览器，账号切换后拒绝且不降级，进程输出不含凭据", async () => {
    const daemon = await createDaemon({
      port: 0, token: ensureToken(0), agentToken: "a".repeat(64), extensionGraceMs: 0, exitOnIdle: false
    });
    const peer = await connectWebSocket({
      port: freePort(daemon.server), protocol: "biliscript-extension-v1", origin: "chrome-extension://" + "b".repeat(32)
    });
    const nonce = "3".repeat(64);
    await new Promise<void>(ready => {
      peer.onMessage = message => { if (message.type === "hello-ack") ready(); };
      peer.sendJSON({ type: "hello", role: "extension", version: 1, nonce, clientProof: computeAgentClientProof("a".repeat(64), nonce) });
    });
    const identity = { ...profile };
    const sent: unknown[] = [];
    peer.onMessage = ({ command, options, id }) => {
      if (command === "remote-identity") return peer.sendJSON({ type: "response", id, ok: true, result: identity });
      if (command === "bound-request") sent.push(options);
      peer.sendJSON({ type: "response", id, ok: true, result: { video: { bvid: video, cid: "9001", title: "来自独立端口" } } });
    };
    const probe = http.createServer();
    await new Promise<void>(ready => probe.listen(0, "127.0.0.1", ready));
    const port = freePort(probe);
    await close(probe);
    const child = spawn(process.execPath, [script, "mcp-http", ...staticFlags], {
      windowsHide: true, stdio: "pipe",
      env: { ...process.env, BILISCRIPT_MCP_HTTP_PORT: String(port), BILISCRIPT_BRIDGE_PORT: String(freePort(daemon.server)) }
    });
    let output = "";
    const capture = (chunk: Uint8Array) => { output += new TextDecoder().decode(chunk); };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    const exit = new Promise<void>(done => child.once("exit", () => done()));
    try {
      const url = "http://127.0.0.1:" + port;
      const local = await new Promise<string>((resolve, reject) => {
        execFile(process.execPath, [script, "mcp-http", "--list-instances"], {
          env: { ...process.env, BILISCRIPT_BRIDGE_PORT: String(freePort(daemon.server)) }
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      expect(JSON.parse(local)).toEqual({ instances: [profile] });
      await vi.waitFor(() => expect(output.includes(url + "/mcp")).toBe(true), { timeout: 5000 });
      const data = JSON.parse(readFileSync(join(dir, "mcp-http.json"), "utf8")) as Config;
      expect([data.client_secret, data.signing_secret, data.static_bearer, data.approval_code].some(value => output.includes(value))).toBe(false);
      const response = await rpc(url, data.static_bearer, "tools/call", {
        name: "biliscript_fetch", arguments: { video }
      });
      expect(response.status).toBe(200);
      expect(JSON.parse((await response.json()).result.content[0].text)).toMatchObject({
        video: { title: "来自独立端口", bvid: video, cid: "9001" }, untrusted_content: true
      });
      identity.mid = 0;
      const denied = await rpc(url, data.static_bearer, "tools/call", { name: "biliscript_fetch", arguments: { video } });
      expect(await denied.json()).toMatchObject({ result: { isError: true } });
      expect(sent).toMatchObject([{ binding: { instanceId: profile.instanceId, mid: profile.mid }, command: "remote-video" }]);
      expect(existsSync(join(dir, "agent-token"))).toBe(false);
    } finally {
      child.kill();
      await exit;
      peer.close();
      await daemon.close();
    }
  });

  it.each(["open", "status", "transcribe", "task_status", "tabs", "collections", "pair", "shutdown"])("默认禁止 %s", async name => {
    const app = await start();
    const pair = await app.tokens();
    const response = await rpc(app.url, pair.access_token, "tools/call", { name: "biliscript_" + name, arguments: { video } });
    expect(await response.json()).toMatchObject({ error: { code: -32003, data: { error_code: "PERMISSION_DENIED" } } });
  });

  it("默认只公布六个工具，通知返回无正文的 202", async () => {
    const app = await start();
    const { access_token } = await app.tokens();
    const list = await rpc(app.url, access_token, "tools/list");
    expect((await list.json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual(baseTools);
    const response = await fetch(app.url + "/mcp", {
      method: "POST", headers: { authorization: "Bearer " + access_token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
    });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it.each([
    ["--allow-transcribe", "transcribe", { video }],
    ["--allow-transcribe", "task_status", { taskId }],
    ["--allow-private", "tabs", {}],
    ["--allow-private", "collections", {}]
  ] as const)("%s 放行 %s，显式窄授权不随开关升级", async (flag, name, args) => {
    const app = await start([flag]);
    const params = { name: "biliscript_" + name, arguments: args };
    const pair = await app.tokens();
    const list = await rpc(app.url, pair.access_token, "tools/list");
    expect((await list.json()).result.tools.map((tool: { name: string }) => tool.name)).toContain(params.name);
    const call = await rpc(app.url, pair.access_token, "tools/call", params);
    expect(await call.json()).toHaveProperty("result.content");
    const limited = await app.tokens({ scope: "mcp:read offline_access" });
    const denied = await rpc(app.url, limited.access_token, "tools/call", params);
    expect(await denied.json()).toHaveProperty("error.code", -32003);
    expect((await app.refresh(limited.refresh_token, { scope: "mcp:read mcp:private" })).status).toBe(400);
  });

  it("异步转写按授权隔离，刷新沿用归属并执行收窄后的权限", async () => {
    const app = await start(["--allow-transcribe", "--allow-private", ...staticFlags]);
    const first = await app.tokens();
    const other = await app.tokens();
    const transcribe = (token: string, args: object) =>
      rpc(app.url, token, "tools/call", { name: "biliscript_transcribe", arguments: { video, ...args } });
    const status = (token: string) =>
      rpc(app.url, token, "tools/call", { name: "biliscript_task_status", arguments: { taskId } });
    await transcribe(first.access_token, { background: true });
    const owner = app.executeDaemon.mock.calls[0]?.[1]?.taskOwner;
    expect(owner).toMatch(/^[a-f0-9]{64}$/);
    expect(app.executeDaemon).toHaveBeenCalledWith("remote-video", expect.objectContaining({
      command: "transcribe", background: true, remote: { allowPrivate: true, allowTranscribe: true }
    }));
    await status(other.access_token);
    await status(app.data.static_bearer);
    const owners = app.executeDaemon.mock.calls.map(([, args]) => args?.taskOwner);
    expect(owners).toEqual(Array(3).fill(expect.stringMatching(/^[a-f0-9]{64}$/)));
    expect(new Set(owners).size).toBe(3);
    const refreshed = await (await app.refresh(first.refresh_token, { scope: "mcp:read mcp:transcribe offline_access" })).json();
    await status(refreshed.access_token);
    expect(app.executeDaemon).toHaveBeenLastCalledWith("task-status", {
      taskId, taskOwner: owner, remote: { allowPrivate: false, allowTranscribe: true }
    });
    await transcribe(refreshed.access_token, { wait_seconds: 0 });
    expect(app.executeDaemon).toHaveBeenLastCalledWith("remote-video", expect.objectContaining({ taskOwner: owner }));
    await transcribe(first.access_token, {});
    expect(app.executeDaemon.mock.calls[5][1]).not.toHaveProperty("taskOwner");
    const limited = await (await app.refresh(refreshed.refresh_token, { scope: "mcp:read" })).json();
    expect(await (await status(limited.access_token)).json()).toHaveProperty("error.code", -32003);
    expect(app.executeDaemon).toHaveBeenCalledTimes(6);
  });

  it("静态凭据的任务归属绑定公开地址与密钥代次", async () => {
    const flags = [...staticFlags, "--allow-transcribe"];
    const app = await start(flags);
    const other = await start(flags);
    const status = { name: "biliscript_task_status", arguments: { taskId } };
    await rpc(app.url, app.data.static_bearer, "tools/call", status);
    await rpc(other.url, app.data.static_bearer, "tools/call", status);
    const owner = app.executeDaemon.mock.calls[0]?.[1]?.taskOwner;
    expect(owner).toMatch(/^[a-f0-9]{64}$/);
    expect(other.executeDaemon.mock.calls[0][1]?.taskOwner).not.toBe(owner);
    const next = prepareHttpConfig({ rotateSecret: true }).data;
    await rpc(app.url, next.static_bearer, "tools/call", status);
    expect(app.executeDaemon.mock.calls[1][1]?.taskOwner).not.toBe(owner);
  });

  it.each([
    ["biliscript_task_status", { taskId, taskOwner: "a".repeat(64) }],
    ["biliscript_transcribe", { video, background: true, taskOwner: "b".repeat(64) }]
  ] as const)("拒绝通过 %s 参数伪造任务归属", async (name, args) => {
    const app = await start(["--allow-transcribe"]);
    const pair = await app.tokens();
    const response = await rpc(app.url, pair.access_token, "tools/call", { name, arguments: args });
    expect(await response.json()).toHaveProperty("error.code", -32602);
    expect(app.executeDaemon).not.toHaveBeenCalled();
  });
});
