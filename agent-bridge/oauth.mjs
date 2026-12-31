import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { validHostname } from "./mcp-http-config.mjs";
import { isRemoteBinding } from "./remote-binding.mjs";

const LOOPBACK = new Set(["localhost", "127.0.0.1"]);
const CHATGPT_REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const RESPONSE_PARAMS = ["code", "state", "error", "error_description", "error_uri"];
const CODE_SECONDS = 90;
const ACCESS_SECONDS = 3600;
const REFRESH_SECONDS = 30 * 86400;
const now = () => Math.floor(Date.now() / 1000);
const nonce = () => randomBytes(18).toString("base64url");

export class OAuthError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}

function equal(value, expected) {
  if (typeof value !== "string" || !expected) return false;
  const left = Buffer.from(value);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function signature(key, payload) {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

function sign(config, baseUrl, type, claims, lifetime) {
  const payload = Buffer.from(JSON.stringify({
    ...claims, type, client: config.client_id, aud: baseUrl + "/mcp", exp: now() + lifetime, jti: nonce()
  })).toString("base64url");
  return payload + "." + signature(config.signing_secret, payload);
}

function verify(config, baseUrl, type, token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !equal(parts[1], signature(config.signing_secret, parts[0]))) return null;
  const claims = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  if (claims.type !== type || claims.client !== config.client_id || claims.aud !== baseUrl + "/mcp" ||
      !(claims.exp > now())) return null;
  return claims;
}

export function doctorAuthorization(config, local) {
  return "Bearer doctor." + sign(config, local, "doctor", {}, 15);
}

export function verifyDoctor(config, local, authorization) {
  return Boolean(verify(config, local, "doctor", authorization.slice("Bearer doctor.".length)));
}

export function validRedirectUri(raw) {
  if (typeof raw !== "string" || raw.length > 2048 || /[\\#*]|[^\x21-\x7e]|%(?![\da-f]{2})/i.test(raw)) return false;
  const host = /^https?:\/\/([a-z0-9.-]+)(?::\d{1,5})?(?=[/?]|$)/i.exec(raw)?.[1].toLowerCase();
  if (!validHostname(host) || host === "claude.ai" || host.endsWith(".claude.ai")) return false;
  const url = URL.parse(raw);
  if (!url || url.hostname !== host || url.port === "0") return false;
  if (url.protocol === "http:" && !LOOPBACK.has(host)) return false;
  return !RESPONSE_PARAMS.some(name => url.searchParams.has(name));
}

function authenticateClient(config, params, authorization) {
  let id = params.get("client_id");
  let secret = params.get("client_secret");
  if (authorization !== undefined) {
    const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(authorization);
    if (!basic || secret !== null) throw new OAuthError("invalid_client", 401);
    const [basicId, password, extra] = Buffer.from(basic[1], "base64").toString("utf8").split(":");
    if (extra !== undefined || (id !== null && id !== basicId)) throw new OAuthError("invalid_client", 401);
    id = basicId;
    secret = password;
  }
  if (id !== config.client_id || !equal(secret, config.client_secret)) throw new OAuthError("invalid_client", 401);
}

function checkResource(params, baseUrl) {
  if (params.has("resource") && params.get("resource") !== baseUrl + "/mcp") {
    throw new OAuthError("invalid_target");
  }
}

function bindingKey(config, baseUrl) {
  return createHmac("sha256", config.signing_secret).update("profile-binding-v1:" + baseUrl).digest();
}

function sealBinding(config, baseUrl, { instanceId, mid }, consent) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", bindingKey(config, baseUrl), iv);
  const data = cipher.update(JSON.stringify({ instanceId, mid, consent }));
  return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function readBinding(config, baseUrl, sealed, consent) {
  if (typeof sealed !== "string" || sealed.length > 512) return null;
  try {
    const bytes = Buffer.from(sealed, "base64url");
    if (bytes.toString("base64url") !== sealed) return null;
    const cipher = createDecipheriv("aes-256-gcm", bindingKey(config, baseUrl), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(-16));
    const data = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
    const parsed = JSON.parse(data.toString("utf8"));
    if (consent !== undefined && parsed.consent !== consent) return null;
    return { instanceId: parsed.instanceId, mid: parsed.mid };
  } catch {
    return null;
  }
}

function escapeText(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function consentPage(redirect, ticket, scopes, choices) {
  const callback = escapeText(redirect);
  const controls = choices === undefined
    ? `<label>本机确认码<small>从运行 mcp-http 的终端或凭据文件中复制 approval_code。</small>
<input name="approval_code" type="password" autocomplete="off" required></label>
<button name="decision" value="select">选择浏览器</button>`
    : choices.length
      ? `<fieldset><legend>仅授权以下浏览器与 B 站账号</legend>${choices.join("")}</fieldset>
<button name="decision" value="allow">允许访问</button>`
      : "<p>没有可绑定的浏览器。请确认已配对并更新扩展，核对 B 站登录状态和启动参数，然后重新连接。</p>";
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>授权访问 BiliScript</title>
<style>
:root{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}
body{margin:0 auto;max-width:30rem;padding:clamp(1rem,8vh,6rem) 1.25rem;overflow-wrap:anywhere}
h1{font-size:1.5rem}ul{padding-left:1.25rem}small{display:block;opacity:.8}
input,button{font:inherit;border-radius:.5rem;padding:.6rem .9rem;border:1px solid GrayText}
input[type=password]{box-sizing:border-box;width:100%;margin:.4rem 0 1rem}button{cursor:pointer;background:transparent}
fieldset{border:1px solid GrayText;border-radius:.5rem;margin:1rem 0}fieldset label{display:block;padding:.6rem 0;cursor:pointer}
button:first-of-type{background:#0759ad;color:white;border-color:transparent;margin-right:.5rem}
</style></head><body><main>
<h1>允许访问 BiliScript？</h1>
<p>授权结果将发往 <strong>${callback}</strong>。请核对完整回调地址，只批准你刚刚发起的连接。</p>
<ul><li>读取指定视频的元信息、已有字幕、转写缓存、评论和分 P，搜索分 P 字幕。</li>
<li>按指定时间截取视频画面，或自动选取画面生成拼图。</li>
${scopes.includes("mcp:private") ? "<li>读取已打开的视频标签页和登录账号的片单，截取当前画面。</li>" : ""}
${scopes.includes("mcp:transcribe") ? "<li>允许主动转写、查询本次授权的后台转写任务，也允许按扩展设置自动转写无字幕视频。两种转写方式都可能消耗额度。</li>" : ""}
${scopes.includes("offline_access") ? "<li>允许后台刷新授权，最长 30 天。</li>" : ""}</ul>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="ticket" value="${ticket}">
${controls}<button name="decision" value="deny" formnovalidate>拒绝</button>
</form></main></body></html>`;
}

export function createOAuth({ allowPrivate, allowTranscribe, allowStaticBearer, bindInstance, bindMid, redirectUris = [] }) {
  if (allowStaticBearer && !isRemoteBinding({ instanceId: bindInstance, mid: bindMid })) {
    throw new TypeError("静态凭据必须绑定浏览器实例和账号。");
  }
  const allowed = binding => isRemoteBinding(binding) &&
    (bindInstance === undefined || binding.instanceId === bindInstance) &&
    (bindMid === undefined || binding.mid === bindMid);
  if (!redirectUris.every(validRedirectUri)) throw new TypeError("无效的 OAuth redirect_uri");
  const callbacks = new Set([CHATGPT_REDIRECT, ...redirectUris]);
  const supported = ["mcp:read", "offline_access"];
  if (allowPrivate) supported.push("mcp:private");
  if (allowTranscribe) supported.push("mcp:transcribe");
  const instance = nonce();
  const consumed = new Map();

  function consume(ticket) {
    if (ticket.exp <= now() || consumed.has(ticket.jti)) throw new OAuthError("invalid_grant");
    for (const [id, expiry] of consumed) {
      if (expiry <= now()) consumed.delete(id);
    }
    consumed.set(ticket.jti, ticket.exp);
  }

  function discovery(path, baseUrl) {
    if (path === "/.well-known/oauth-authorization-server") {
      return {
        issuer: baseUrl,
        authorization_endpoint: baseUrl + "/oauth/authorize",
        token_endpoint: baseUrl + "/oauth/token",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: supported
      };
    }
    if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
      return {
        resource: baseUrl + "/mcp", authorization_servers: [baseUrl],
        bearer_methods_supported: ["header"], scopes_supported: supported
      };
    }
    return null;
  }

  function authorize(config, baseUrl, params) {
    checkResource(params, baseUrl);
    const redirect = params.get("redirect_uri");
    const state = params.get("state");
    const challenge = params.get("code_challenge");
    if (!callbacks.has(redirect) || params.get("client_id") !== config.client_id || params.get("response_type") !== "code" ||
        params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge ?? "") ||
        state?.length > 2048) throw new OAuthError("invalid_request");
    const scopes = params.has("scope") ? [...new Set(params.get("scope").split(" "))] : supported;
    if (!scopes.includes("mcp:read") || scopes.some(s => !supported.includes(s))) throw new OAuthError("invalid_scope");
    const ticket = sign(config, baseUrl, "consent", { instance, redirect, state, challenge, scopes }, 300);
    return consentPage(redirect, ticket, scopes);
  }

  async function approve(config, baseUrl, params, listInstances) {
    const raw = params.get("ticket");
    const ticket = verify(config, baseUrl, "consent", raw);
    if (!ticket || ticket.instance !== instance || consumed.has(ticket.jti)) throw new OAuthError("invalid_request");
    const { redirect, state, challenge, scopes } = ticket;
    const response = new URLSearchParams();
    const decision = params.get("decision");
    if (decision === "deny") {
      consume(ticket);
      response.set("error", "access_denied");
    } else {
      const sealed = params.get("selection");
      const binding = readBinding(config, baseUrl, sealed, ticket.jti);
      const selecting = decision === "select";
      if (selecting ? !equal(params.get("approval_code"), config.approval_code) : decision !== "allow" || !allowed(binding)) {
        throw new OAuthError("access_denied", 403);
      }
      const instances = await listInstances();
      const eligible = instances.filter(item => allowed(item) &&
        instances.filter(entry => entry.instanceId === item.instanceId).length === 1);
      if (selecting) {
        const choices = eligible.map(item => {
          const value = sealBinding(config, baseUrl, item, ticket.jti);
          const account = item.mid ? `${escapeText(item.uname)} · UID ${item.mid}` : "B 站未登录";
          return `<label><input type="radio" name="selection" value="${value}" required${eligible.length === 1 ? " checked" : ""}>
<bdi>${escapeText(item.browser)}</bdi> · ${item.instanceId.slice(0, 8)}<small><bdi>${account}</bdi></small></label>`;
        });
        return { html: consentPage(redirect, raw, scopes, choices) };
      }
      if (!eligible.some(item => item.instanceId === binding.instanceId && item.mid === binding.mid)) {
        throw new OAuthError("access_denied", 403);
      }
      consume(ticket);
      const code = sign(config, baseUrl, "code", { instance, redirect, challenge, scopes, sealed }, CODE_SECONDS);
      response.set("code", code);
    }
    if (state !== null) response.set("state", state);
    return { location: redirect + (redirect.includes("?") ? "&" : "?") + response };
  }

  function exchange(config, baseUrl, params, authorization) {
    authenticateClient(config, params, authorization);
    checkResource(params, baseUrl);
    const grant = params.get("grant_type");
    let scopes;
    let grantId;
    let sealed;
    let refreshLife = REFRESH_SECONDS;
    if (grant === "authorization_code") {
      const code = verify(config, baseUrl, "code", params.get("code"));
      const verifier = params.get("code_verifier");
      if (!code || code.instance !== instance || code.redirect !== params.get("redirect_uri") ||
          !/^[\w.~-]{43,128}$/.test(verifier ?? "") ||
          !equal(createHash("sha256").update(verifier).digest("base64url"), code.challenge) ||
          !allowed(readBinding(config, baseUrl, code.sealed))) throw new OAuthError("invalid_grant");
      consume(code);
      sealed = code.sealed;
      scopes = code.scopes;
      grantId = code.jti;
    } else if (grant === "refresh_token") {
      const refresh = verify(config, baseUrl, "refresh", params.get("refresh_token"));
      if (!refresh || !allowed(readBinding(config, baseUrl, refresh.sealed))) throw new OAuthError("invalid_grant");
      sealed = refresh.sealed;
      grantId = refresh.grantId ?? refresh.jti;
      refreshLife = refresh.exp - now();
      scopes = refresh.scopes.filter(scope => supported.includes(scope));
      if (params.has("scope")) {
        const requested = params.get("scope").split(" ");
        if (!requested.includes("mcp:read") || requested.some(s => !scopes.includes(s))) throw new OAuthError("invalid_scope");
        scopes = requested;
      }
    } else {
      throw new OAuthError("unsupported_grant_type");
    }
    const lifetime = Math.min(ACCESS_SECONDS, refreshLife);
    return {
      access_token: sign(config, baseUrl, "access", { scopes, grantId, sealed }, lifetime),
      token_type: "Bearer", expires_in: lifetime, scope: scopes.join(" "),
      ...(scopes.includes("offline_access") ? { refresh_token: sign(config, baseUrl, "refresh", { scopes, grantId, sealed }, refreshLife) } : {})
    };
  }

  function permissions(config, baseUrl, authorization) {
    const token = /^Bearer ([\w.-]+)$/i.exec(authorization ?? "")?.[1];
    if (!token) return null;
    const access = allowStaticBearer && equal(token, config.static_bearer)
      ? { scopes: supported, grantId: "static:" + token, binding: config.static_binding }
      : verify(config, baseUrl, "access", token);
    if (!access) return null;
    const binding = access.binding ?? readBinding(config, baseUrl, access.sealed);
    if (!allowed(binding)) return null;
    const scopes = access.scopes.filter(scope => supported.includes(scope));
    const allowTranscribe = scopes.includes("mcp:transcribe");
    const taskOwner = allowTranscribe && access.grantId
      ? createHmac("sha256", config.signing_secret)
        .update(JSON.stringify(["task-owner", config.client_id, baseUrl + "/mcp", access.grantId])).digest("hex")
      : undefined;
    return { allowPrivate: scopes.includes("mcp:private"), allowTranscribe, taskOwner, binding };
  }

  return { discovery, authorize, approve, exchange, permissions, extraRedirects: callbacks.size - 1 };
}
