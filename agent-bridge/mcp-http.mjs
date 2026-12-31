import http from "node:http";
import { configuredPort } from "./auth.mjs";
import { HOST, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "./constants.mjs";
import { publicOrigin, readHttpConfig } from "./mcp-http-config.mjs";
import { createRemoteMcpHandler } from "./mcp-rpc.mjs";
import { createOAuth, OAuthError, verifyDoctor } from "./oauth.mjs";

const MAX_BODY_BYTES = 64 * 1024;

function originFor(req, local, publicUrl, trustProxy) {
  if (publicUrl) return publicUrl;
  if (!trustProxy) return local;
  const proto = req.headers["x-forwarded-proto"];
  const host = req.headers["x-forwarded-host"];
  if (proto === undefined && host === undefined) return local;
  const origin = proto === "https" && host && !host.includes("/") && publicOrigin("https://" + host);
  if (!origin) throw new OAuthError("invalid_proxy_headers");
  return origin;
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function consent(res, html) {
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function methodNotAllowed(res, allow) {
  res.writeHead(405, { Allow: allow });
  res.end();
}

function parameters(raw) {
  const params = new URLSearchParams(raw);
  if (new Set(params.keys()).size !== params.size) throw new OAuthError("invalid_request");
  return params;
}

async function body(req, expected) {
  const type = req.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== expected) throw new OAuthError("unsupported_media_type", 415);
  if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) throw new OAuthError("payload_too_large", 413);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw new OAuthError("payload_too_large", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function startMcpHttpServer({ port, file, publicUrl, trustProxy, executeDaemon, initializeConfig, ...policy }) {
  const daemonPort = configuredPort();
  const oauth = createOAuth(policy);
  const route = async (req, res) => {
    const local = "http://" + HOST + ":" + req.socket.localPort;
    const baseUrl = originFor(req, local, publicUrl, trustProxy);
    if (req.headers.origin !== undefined && req.headers.origin !== baseUrl) throw new OAuthError("invalid_origin", 403);
    const path = req.url.split("?", 1)[0];
    const metadata = oauth.discovery(path, baseUrl);
    if (metadata) {
      if (req.method !== "GET") return methodNotAllowed(res, "GET");
      return json(res, 200, metadata);
    }
    if (path === "/mcp") {
      if (req.method !== "POST") return methodNotAllowed(res, "POST");
      const authorization = req.headers.authorization;
      const unauthorized = () => {
        res.setHeader("WWW-Authenticate", 'Bearer resource_metadata="' + baseUrl + '/.well-known/oauth-protected-resource"');
        json(res, 401, { error: "invalid_token" });
      };
      if (!authorization) return unauthorized();
      if (authorization.startsWith("Bearer doctor.")) {
        if (req.socket.remoteAddress !== HOST || req.headers.host !== HOST + ":" + req.socket.localPort ||
            req.headers.forwarded || req.headers["x-forwarded-host"] || req.headers["x-forwarded-proto"] ||
            !verifyDoctor(readHttpConfig(file), local, authorization)) return unauthorized();
        const text = await body(req, "application/json");
        let request;
        try {
          request = JSON.parse(text);
        } catch {
          return unauthorized();
        }
        if ((request?.method !== "initialize" && request?.method !== "tools/list") ||
            request.jsonrpc !== "2.0" || request.id !== 1 || !verifyDoctor(readHttpConfig(file), local, authorization)) {
          return unauthorized();
        }
        const inspect = createRemoteMcpHandler({
          allowPrivate: policy.allowPrivate, allowTranscribe: policy.allowTranscribe,
          executeDaemon: () => { throw new OAuthError("invalid_request"); }
        });
        res.setHeader("X-BiliScript-Static", policy.allowStaticBearer ? "1" : "0");
        res.setHeader("X-BiliScript-Redirects", String(oauth.extraRedirects));
        res.setHeader("X-BiliScript-Daemon-Port", String(daemonPort));
        return json(res, 200, await inspect(text));
      }
      if (!oauth.permissions(readHttpConfig(file), baseUrl, authorization)) return unauthorized();
      const version = req.headers["mcp-protocol-version"];
      if (version && !SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(version)) throw new OAuthError("unsupported_protocol_version");
      const text = await body(req, "application/json");
      const permissions = oauth.permissions(readHttpConfig(file), baseUrl, authorization);
      if (!permissions) return unauthorized();
      const { binding, ...scopes } = permissions;
      const reply = await createRemoteMcpHandler({
        ...scopes,
        executeDaemon: (command, options) => executeDaemon("remote-bound", { binding, command, options })
      })(text);
      if (reply === null) {
        res.writeHead(202);
        return res.end();
      }
      return json(res, 200, reply);
    }
    if (path === "/oauth/authorize" && req.method === "GET") {
      const params = parameters(req.url.slice(path.length));
      const html = oauth.authorize(readHttpConfig(file), baseUrl, params);
      return consent(res, html);
    }
    if (path !== "/oauth/authorize" && path !== "/oauth/token") return json(res, 404, { error: "not_found" });
    if (req.method !== "POST") return methodNotAllowed(res, path === "/oauth/token" ? "POST" : "GET, POST");
    const params = parameters(await body(req, "application/x-www-form-urlencoded"));
    const config = readHttpConfig(file);
    if (path === "/oauth/authorize") {
      const { location, html } = await oauth.approve(config, baseUrl, params, async () => {
        try {
          const { instances, incomplete } = await executeDaemon("remote-instances");
          return incomplete ? [] : instances;
        } catch {
          throw new OAuthError("temporarily_unavailable", 503);
        }
      });
      if (config.signing_secret !== readHttpConfig(file).signing_secret) throw new OAuthError("invalid_request");
      if (html) return consent(res, html);
      res.writeHead(303, { Location: location });
      return res.end();
    }
    return json(res, 200, oauth.exchange(config, baseUrl, params, req.headers.authorization));
  };

  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return;
      if (!req.complete) res.setHeader("Connection", "close");
      if (error instanceof OAuthError) {
        if (error.status === 401) res.setHeader("WWW-Authenticate", 'Basic realm="BiliScript"');
        return json(res, error.status, { error: error.message });
      }
      json(res, 500, { error: "server_error" });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  if (initializeConfig) {
    try {
      const config = initializeConfig();
      file = config.file;
      publicUrl = config.data.public_url;
    } catch (error) {
      server.close();
      throw error;
    }
  }
  return server;
}
